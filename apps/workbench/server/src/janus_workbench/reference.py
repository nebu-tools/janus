"""Comparing a run against reference data and rules, using `janus_pdf.compare`.

Reference data is shaped like a document's extraction data: plain JSON or YAML mapping field names
to expected values. For a run of one document, the reference may be that document's mapping
directly; for several documents, it may be set per document or as one mapping keyed by document
name or hash. Rules map `fnmatch` path patterns to `tolerance`, `relative` and `casefold`.

Validation errors never echo untrusted request text.
"""

import csv
import datetime
import io
import json
from decimal import Decimal, InvalidOperation
from typing import Any, Literal

import yaml
from pydantic import BaseModel

import janus_pdf
from janus_pdf import Anchor, Box, Extraction, FieldResult, Spec
from janus_pdf.compare import CheckStatus
from janus_pdf.compare import rule as validate_rule
from janus_pdf.document.model import TextQuote
from janus_pdf.output import plain
from janus_pdf.spec import Records
from janus_pdf.values import ValueType
from janus_workbench.fields import FieldOut, is_cell
from janus_workbench.runs import results
from janus_workbench.store import RunDocument, Store, StoredReference, Unknown


class ReferenceProblem(ValueError):
    """Reference data or rules are not valid. The message never echoes untrusted input."""


class CheckOut(BaseModel):
    """One reference leaf compared with the extracted value at the same path."""

    path: str
    status: CheckStatus
    expected: Any = None
    actual: Any = None
    message: str = ""
    page: int | None = None
    boxes: list[Box] = []


class DocumentChecks(BaseModel):
    """Comparison checks for one document of a run."""

    id: str
    name: str
    status: Literal["waiting", "running", "done", "failed"]
    has_reference: bool
    checks: list[CheckOut]
    counts: dict[CheckStatus, int]


class RunReferenceOut(BaseModel):
    """Reference data, rules and comparison checks for a run."""

    has_reference: bool
    rules_text: str
    documents: list[DocumentChecks]
    counts: dict[CheckStatus, int]


def _empty_counts() -> dict[CheckStatus, int]:
    return {"match": 0, "mismatch": 0, "not_extracted": 0}


_MAX_DEPTH = 32
_MAX_NODES = 20_000


class _StrictYamlLoader(yaml.SafeLoader):
    """YAML safe loader that forbids aliases and bounds nesting depth and node count."""

    def __init__(self, stream: str, *, label: str) -> None:
        super().__init__(stream)
        self._label = label
        self._depth = 0
        self._nodes = 0

    def compose_node(self, parent: yaml.Node | None, index: Any) -> yaml.Node | None:
        if self.check_event(yaml.AliasEvent):
            raise ReferenceProblem(f"{self._label} may not use YAML aliases")
        self._nodes += 1
        if self._nodes > _MAX_NODES:
            raise ReferenceProblem(f"{self._label} has too many values")
        self._depth += 1
        if self._depth > _MAX_DEPTH + 1:
            raise ReferenceProblem(f"{self._label} is nested too deeply")
        try:
            return super().compose_node(parent, index)
        finally:
            self._depth -= 1


def _plain_yaml(value: Any, *, depth: int = 0, budget: list[int] | None = None) -> Any:
    """Convert YAML-loaded values to plain JSON-safe structures, rejecting unexpected types."""
    if budget is None:
        budget = [_MAX_NODES]
    budget[0] -= 1
    if budget[0] < 0:
        raise ReferenceProblem("reference data has too many values")
    if depth > _MAX_DEPTH:
        raise ReferenceProblem("reference data is nested too deeply")
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, float):
        if not Decimal(str(value)).is_finite():
            raise ReferenceProblem("reference data may not contain infinite or NaN numbers")
        return value
    if isinstance(value, (datetime.date, datetime.datetime)):
        return value.isoformat()
    if isinstance(value, list):
        return [_plain_yaml(item, depth=depth + 1, budget=budget) for item in value]
    if isinstance(value, dict):
        out: dict[str, Any] = {}
        for k, v in value.items():
            if not isinstance(k, str):
                raise ReferenceProblem("reference data keys must be text")
            out[k] = _plain_yaml(v, depth=depth + 1, budget=budget)
        return out
    raise ReferenceProblem("reference data contains an unsupported value type")


def _load_yaml(text: str, label: str) -> Any:
    loader = _StrictYamlLoader(text, label=label)
    try:
        return loader.get_single_data()
    except ReferenceProblem:
        raise
    except (yaml.YAMLError, RecursionError, ValueError):
        raise ReferenceProblem(f"{label} could not be parsed as YAML or JSON") from None
    finally:
        loader.dispose()


def parse_reference(
    text: str, run_docs: list[RunDocument], document: str | None = None
) -> dict[str, dict[str, Any]]:
    """Parse reference YAML/JSON for one document or a mapping of documents in the run."""
    raw = _load_yaml(text, "reference data")
    if not isinstance(raw, dict):
        raise ReferenceProblem("reference data must be a mapping of field names to values")
    parsed = _plain_yaml(raw)
    if not isinstance(parsed, dict):
        raise ReferenceProblem("reference data must be a mapping of field names to values")

    by_id = {d.id: d for d in run_docs}
    if document is not None:
        if document not in by_id:
            raise Unknown("the document is not in this run")
        return {document: parsed}

    # Check whether top-level keys address documents in this run by hash or by unique name.
    name_counts: dict[str, int] = {}
    by_name: dict[str, str] = {}
    for d in run_docs:
        name_counts[d.name] = name_counts.get(d.name, 0) + 1
        by_name[d.name] = d.id

    def resolve_key(k: str) -> str | None:
        if k in by_id:
            return k
        if k in by_name:
            if name_counts[k] > 1:
                raise ReferenceProblem(
                    "two documents in this run share a name; choose one document or key by hash"
                )
            return by_name[k]
        return None

    if parsed:
        resolved = {k: resolve_key(k) for k in parsed}
        if all(doc_id is not None for doc_id in resolved.values()):
            mapped: dict[str, dict[str, Any]] = {}
            for k, doc_id in resolved.items():
                assert doc_id is not None
                entry = parsed[k]
                if not isinstance(entry, dict):
                    raise ReferenceProblem(
                        "each document's reference data must be a mapping of field names to values"
                    )
                mapped[doc_id] = entry
            return mapped

    if len(run_docs) == 1:
        return {run_docs[0].id: parsed}

    raise ReferenceProblem(
        "for a run of several documents, choose one document or map each document's name or hash "
        "to its expected values"
    )


def parse_rules(text: str) -> tuple[dict[str, dict[str, Any]], str]:
    """Parse and strictly validate comparison rules YAML/JSON without echoing untrusted input."""
    if text.strip() == "":
        return {}, ""
    raw = _load_yaml(text, "rules")
    if raw is None:
        return {}, ""
    if not isinstance(raw, dict):
        raise ReferenceProblem("rules must map path patterns to rule options")
    cleaned: dict[str, dict[str, Any]] = {}
    allowed = {"tolerance", "relative", "casefold"}
    for pattern, options in raw.items():
        if not isinstance(pattern, str) or pattern == "":
            raise ReferenceProblem("each rule key must be a non-empty path pattern")
        if not isinstance(options, dict):
            raise ReferenceProblem("each rule must be a mapping of options")
        if any(not isinstance(k, str) or k not in allowed for k in options):
            raise ReferenceProblem("rules may only set tolerance, relative and casefold")
        entry: dict[str, Any] = {}
        if "tolerance" in options:
            tol = options["tolerance"]
            if isinstance(tol, bool) or not isinstance(tol, (int, float, str)):
                raise ReferenceProblem("rule tolerance must be a number of 0 or more")
            try:
                amount = Decimal(str(tol))
            except InvalidOperation:
                raise ReferenceProblem("rule tolerance must be a number of 0 or more") from None
            if not amount.is_finite() or amount < 0:
                raise ReferenceProblem("rule tolerance must be a number of 0 or more")
            entry["tolerance"] = str(amount)
        for flag in ("relative", "casefold"):
            if flag in options:
                val = options[flag]
                if not isinstance(val, bool):
                    raise ReferenceProblem(f"rule {flag} must be true or false")
                entry[flag] = val
        try:
            validate_rule(entry)
        except ValueError:
            raise ReferenceProblem("rules contain an invalid option") from None
        cleaned[pattern] = entry
    return cleaned, text


def _field_types(spec: Spec) -> tuple[dict[str, ValueType | None], dict[str, dict[str, ValueType]]]:
    """Value types from `spec`: each field's type (None for records) and each records field's
    column types."""
    fields: dict[str, ValueType | None] = {}
    columns: dict[str, dict[str, ValueType]] = {}
    for f in spec.fields:
        if isinstance(f.locator, Records):
            declared = dict(f.columns)
            fields[f.path] = None
            columns[f.path] = {k: declared.get(k, ValueType()) for k, _ in f.locator.header}
        else:
            fields[f.path] = f.type
    return fields, columns


def _type_for(
    path: str,
    fields: dict[str, ValueType | None],
    columns: dict[str, dict[str, ValueType]],
) -> ValueType | None:
    if not is_cell(path):
        return fields.get(path)
    parts = path.split("/")
    for i, part in enumerate(parts):
        if part.isdigit():
            parent = "/".join(parts[:i])
            col = "/".join(parts[i + 1 :])
            return columns.get(parent, {}).get(col)
    return None


def _extraction_of(
    spec_hash: str,
    doc: RunDocument,
    stored: list[FieldOut],
    spec: Spec,
) -> Extraction:
    """Reconstruct a `janus_pdf.Extraction` from a run's stored fields and spec."""
    field_types, col_types = _field_types(spec)
    items: list[FieldResult] = []
    for f in stored:
        anchors: tuple[Anchor, ...] = ()
        if f.boxes:
            anchors = (
                Anchor(
                    document=doc.id,
                    layer=doc.layer or ("0" * 64),
                    start=0,
                    end=0,
                    quote=TextQuote(exact=f.printed or ""),
                    boxes=tuple(f.boxes),
                ),
            )
        items.append(
            FieldResult(
                path=f.path,
                status=f.status,
                value=f.value,
                printed=f.printed,
                anchors=anchors,
                message=f.message,
                suggestions=tuple(f.suggestions),
                type=_type_for(f.path, field_types, col_types),
            )
        )
    return Extraction(
        spec=spec_hash,
        document=doc.id,
        layer=doc.layer or "",
        fields=tuple(items),
    )


def compare_run(store: Store, run: str) -> RunReferenceOut:
    """Compare a run's extracted documents with its stored reference data and rules."""
    row = store.run(run)
    stored_ref = store.reference(run)
    spec = janus_pdf.load_spec(store.text_of_spec(row.spec) + "\n")
    total_counts = _empty_counts()
    docs_out: list[DocumentChecks] = []

    for doc in row.documents:
        ref_data = stored_ref.documents.get(doc.id)
        counts = _empty_counts()
        if ref_data is None:
            docs_out.append(
                DocumentChecks(
                    id=doc.id,
                    name=doc.name,
                    status=doc.status,
                    has_reference=False,
                    checks=[],
                    counts=counts,
                )
            )
            continue
        if doc.status != "done":
            docs_out.append(
                DocumentChecks(
                    id=doc.id,
                    name=doc.name,
                    status=doc.status,
                    has_reference=True,
                    checks=[],
                    counts=counts,
                )
            )
            continue
        extraction = _extraction_of(row.spec, doc, results(store, run, doc.id), spec)
        raw_checks = janus_pdf.compare(extraction, ref_data, stored_ref.rules)
        checks: list[CheckOut] = []
        for c in raw_checks:
            counts[c.status] += 1
            total_counts[c.status] += 1
            boxes = list(c.anchor.boxes) if c.anchor is not None else []
            page = boxes[0].page if boxes else None
            checks.append(
                CheckOut(
                    path=c.path,
                    status=c.status,
                    expected=plain(c.expected),
                    actual=plain(c.actual),
                    message=c.message,
                    page=page,
                    boxes=boxes,
                )
            )
        docs_out.append(
            DocumentChecks(
                id=doc.id,
                name=doc.name,
                status=doc.status,
                has_reference=True,
                checks=checks,
                counts=counts,
            )
        )

    return RunReferenceOut(
        has_reference=bool(stored_ref.documents),
        rules_text=stored_ref.rules_text,
        documents=docs_out,
        counts=total_counts,
    )


def update_reference(
    store: Store,
    run: str,
    *,
    document: str | None = None,
    reference_text: str | None = None,
    rules_text: str | None = None,
) -> RunReferenceOut:
    """Validate and save reference data and/or rules for a run, then return the comparison."""
    row = store.run(run)
    current = store.reference(run)
    documents = dict(current.documents)
    rules = dict(current.rules)
    kept_rules_text = current.rules_text

    if reference_text is not None:
        parsed_docs = parse_reference(reference_text, row.documents, document)
        documents.update(parsed_docs)
    if rules_text is not None:
        rules, kept_rules_text = parse_rules(rules_text)

    store.save_reference(
        run,
        StoredReference(documents=documents, rules=rules, rules_text=kept_rules_text),
    )
    return compare_run(store, run)


def remove_document_reference(store: Store, run: str, document: str) -> RunReferenceOut:
    """Remove reference data for one document of a run."""
    row = store.run(run)
    if not any(d.id == document for d in row.documents):
        raise Unknown("the document is not in this run")
    current = store.reference(run)
    documents = {k: v for k, v in current.documents.items() if k != document}
    if not documents and not current.rules:
        store.delete_reference(run)
    else:
        store.save_reference(
            run,
            StoredReference(
                documents=documents,
                rules=current.rules,
                rules_text=current.rules_text,
            ),
        )
    return compare_run(store, run)


# --- Exporting reference checks -------------------------------------------------------------------

CHECK_CSV_COLUMNS = (
    "run",
    "document",
    "document_name",
    "path",
    "status",
    "expected",
    "actual",
    "page",
    "boxes",
    "message",
)


def _text(value: str | None) -> str:
    text = value or ""
    return f"'{text}" if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


def export_checks_json(store: Store, run: str) -> bytes:
    """Export the run's reference checks as JSON."""
    out = compare_run(store, run)
    body = {"run": run, **out.model_dump(mode="json")}
    return json.dumps(body, indent=2, ensure_ascii=False).encode()


def export_checks_csv(store: Store, run: str) -> bytes:
    """Export the run's reference checks as formula-safe UTF-8 CSV."""
    out = compare_run(store, run)
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow(CHECK_CSV_COLUMNS)
    for doc in out.documents:
        for check in doc.checks:
            boxes = [[b.page, b.x0, b.y0, b.x1, b.y1] for b in check.boxes]
            writer.writerow(
                [
                    run,
                    doc.id,
                    _text(doc.name),
                    _text(check.path),
                    check.status,
                    ""
                    if check.expected is None
                    else json.dumps(check.expected, ensure_ascii=False),
                    "" if check.actual is None else json.dumps(check.actual, ensure_ascii=False),
                    "" if check.page is None else check.page,
                    json.dumps(boxes),
                    _text(check.message),
                ]
            )
    return buf.getvalue().encode("utf-8-sig")
