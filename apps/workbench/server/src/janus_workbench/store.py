"""Everything the workbench keeps, as files under one directory. There is no database.

    order                                      the next order key, a number
    documents/<document hash>/document.pdf     the upload
    documents/<document hash>/row.json         its row in the documents list
    documents/<document hash>/pages/           pages read so far (janus_pdf writes these)
    documents/<document hash>/layer.json       the layer, once read
    documents/<document hash>/images/<key>.png
    specs/<hash of the text>.yaml              a spec's text: a saved spec, or the spec of a run
    specs/index.json                           spec names and the hash each one points to
    runs/<run hash>/run.json                   a run: its spec, its documents, how far it is
    runs/<run hash>/<document hash>.json       what the run read from one document
    runs/<run hash>/reference.json             reference data and rules for the run, when set

Every file name is a SHA-256 the server computed. `_checked` refuses anything else before a path
is built, so no text from a request reaches the file system. A spec's name is a key in the
index and never part of a path.

The rows are the reading queue too: a row with status `queued` waits to be read, and `claim`
hands out the one sent first. The runs are a queue in the same way.

A run is kept until it is removed. It holds its spec by the hash of the text, and a spec's text
stays on disk while a name or a run points to it. A run's results name each document by its
hash and hold the values, pages and boxes themselves, so they outlive the document.
"""

import hashlib
import json
import re
import shutil
import threading
from datetime import UTC, datetime
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel

from janus_pdf import Layer

_HASH = re.compile(r"[0-9a-f]{64}")
HASH_PATTERN = "^[0-9a-f]{64}$"
SPEC_NAME_PATTERN = r"^[^\x00-\x1f\x7f/\\]{1,80}$"


def _canonical_engine(engine: str | None) -> str:
    return "pdfium" if engine in ("pdfium", "pypdfium2") else "pymupdf"


class Unknown(LookupError):
    """Nothing is kept under that hash or name."""


def _checked(value: str) -> str:
    """`value` if it is a SHA-256 in lower-case hex. Nothing else may name a file."""
    if not isinstance(value, str) or not _HASH.fullmatch(value):
        raise Unknown("not a SHA-256 hash")
    return value


def key(*parts: object) -> str:
    """A file name for something identified by several values: the SHA-256 of them all."""
    return hashlib.sha256("\x00".join(str(p) for p in parts).encode()).hexdigest()


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def _write(path: Path, data: bytes) -> None:
    """Write a whole file or nothing: a reader never sees half of it. Callers hold the lock."""
    partial = path.with_name(path.name + ".part")
    partial.write_bytes(data)
    partial.replace(path)


class DocumentRow(BaseModel):
    """One document in the list, and how far reading it has come."""

    id: str  # the SHA-256 of the PDF
    order: int  # larger for a later upload; the list is sorted by it, the queue too
    name: str  # the file name it was sent with; shown, never used as a path
    size: int  # bytes
    added: str
    status: Literal["queued", "reading", "ready", "failed"] = "queued"
    pages: int | None = None
    pages_read: int = 0
    engine: str | None = None
    tables: int | None = None
    read_seconds: float | None = None
    error: str | None = None
    layer: str | None = None  # the layer's ID, once read


class SpecRow(BaseModel):
    name: str
    hash: str
    saved: str


class RunDocument(BaseModel):
    """One document of a run, and how far the run is with it."""

    id: str  # the SHA-256 of the PDF
    name: str  # as the document was named when the run started
    status: Literal["waiting", "running", "done", "failed"] = "waiting"
    error: str | None = None  # why it failed
    layer: str | None = None  # the layer the values were read from
    seconds: float | None = None  # how long the extraction took
    counts: dict[str, int] = {}  # the spec's fields by status
    rev: int = 0  # the run's `rev` when this document last changed


class StoredRun(BaseModel):
    """One run of one spec over one or more documents, as it is kept."""

    id: str
    order: int  # larger for a later run; the list is sorted by it, the queue too
    started: str
    spec: str  # the SHA-256 of the spec's text
    spec_name: str
    status: Literal["queued", "running", "done", "stopped"] = "queued"
    fields: list[str] = []  # the spec's fields, in the spec's order
    documents: list[RunDocument]
    seconds: float = 0.0  # the extraction time of the documents done, added up
    counts: dict[str, int] = {}  # the spec's fields by status, over the documents done
    rev: int = 0  # one more for each change to a document, so a client can ask for what is new


class StoredReference(BaseModel):
    """Reference data and comparison rules kept for a run, keyed by document hash."""

    documents: dict[str, dict[str, Any]] = {}
    rules: dict[str, dict[str, Any]] = {}
    rules_text: str = ""


class Store:
    """The files, and the rows in memory. Every change to a row holds one lock."""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.documents = root / "documents"
        self._specs = root / "specs"
        self._runs_dir = root / "runs"
        self.incoming = root / "incoming"
        for directory in (self.documents, self._specs, self._runs_dir):
            directory.mkdir(parents=True, exist_ok=True)
        shutil.rmtree(self.incoming, ignore_errors=True)  # uploads cut off by a stop
        self.incoming.mkdir()
        self._lock = threading.RLock()
        self._rows: dict[str, DocumentRow] = {}
        for directory in self.documents.iterdir():
            row = self._load_row(directory)
            if row is None:
                shutil.rmtree(directory, ignore_errors=True)  # an upload cut off by a stop
                continue
            if row.status == "reading":
                row = row.model_copy(update={"status": "queued"})  # cut off; it goes on
                self._save(row)
            if row.status != "queued":
                shutil.rmtree(self.page_cache(row.id), ignore_errors=True)
            self._rows[row.id] = row
        try:
            stored = int((root / "order").read_text())
        except (OSError, ValueError):
            stored = 0
        self._runs: dict[str, StoredRun] = {}
        for directory in self._runs_dir.iterdir():
            run = self._load_run(directory)
            if run is None:
                shutil.rmtree(directory, ignore_errors=True)  # a run cut off as it was made
                continue
            if run.status == "running":
                # Cut off by a stop of the server. It goes on with the documents not yet done.
                rev = run.rev + 1
                waiting = [
                    d.model_copy(update={"status": "waiting", "rev": rev})
                    if d.status == "running"
                    else d
                    for d in run.documents
                ]
                run = run.model_copy(update={"status": "queued", "documents": waiting, "rev": rev})
                self._save_run(run)
            self._runs[run.id] = run
        self._next = max(
            [
                stored,
                *(r.order + 1 for r in self._rows.values()),
                *(r.order + 1 for r in self._runs.values()),
            ]
        )
        self.layer = lru_cache(maxsize=3)(self._load_layer)

    @staticmethod
    def _load_row(directory: Path) -> DocumentRow | None:
        try:
            row = DocumentRow.model_validate_json((directory / "row.json").read_bytes())
        except (OSError, ValueError):
            return None
        return row if row.id == directory.name and _HASH.fullmatch(row.id) else None

    # --- Paths, each from a checked hash ---------------------------------------------------------

    def _dir(self, document: str) -> Path:
        return self.documents / _checked(document)

    def pdf(self, document: str) -> Path:
        return self._dir(document) / "document.pdf"

    def page_cache(self, document: str) -> Path:
        return self._dir(document) / "pages"

    def layer_path(self, document: str) -> Path:
        return self._dir(document) / "layer.json"

    def image(self, document: str, page: int, scale: int, renderer: str) -> Path:
        return self._dir(document) / "images" / f"{key(document, page, scale, renderer)}.png"

    # --- Documents -------------------------------------------------------------------------------

    def rows(self) -> list[DocumentRow]:
        """Every document, the last one sent first. A document being read says how many pages
        are done. A row and its page cache are read under the lock that `finish` holds, so a
        row is never `ready` while its cache is still there."""
        with self._lock:
            rows = sorted(self._rows.values(), key=lambda r: r.order, reverse=True)
            return [self._with_progress(r) for r in rows]

    def row(self, document: str) -> DocumentRow:
        with self._lock:
            row = self._rows.get(_checked(document))
            if row is None:
                raise Unknown("no such document")
            return self._with_progress(row)

    def _with_progress(self, row: DocumentRow) -> DocumentRow:
        if row.status == "ready":
            return row.model_copy(update={"pages_read": row.pages or 0})
        if row.status != "reading":
            return row
        cache = self.page_cache(row.id)
        done = sum(1 for _ in cache.glob("*.json")) if cache.is_dir() else 0
        return row.model_copy(update={"pages_read": min(done, row.pages or done)})

    def existing(self, document: str) -> DocumentRow | None:
        with self._lock:
            row = self._rows.get(_checked(document))
            return self._with_progress(row) if row is not None else None

    def add(
        self,
        upload: Path,
        document: str,
        name: str,
        size: int,
        engine: Literal["pymupdf", "pdfium"] = "pymupdf",
    ) -> DocumentRow:
        """Keep an uploaded file under its hash, queued to be read, and return its row.

        Bytes that are kept already with the same engine change nothing: the upload is deleted and
        the row stays as it is, in its place. Bytes of a document that failed, or uploaded again
        with a different engine, are queued again with a new order key and their cached layer is
        cleared so the requested engine reads them fresh."""
        with self._lock:
            row = self._rows.get(_checked(document))
            if (
                row is not None
                and row.status != "failed"
                and _canonical_engine(row.engine) == _canonical_engine(engine)
            ):
                upload.unlink()
                return row
            directory = self._dir(document)
            directory.mkdir(exist_ok=True)
            shutil.rmtree(self.page_cache(document), ignore_errors=True)
            self.layer_path(document).unlink(missing_ok=True)
            self.layer.cache_clear()
            upload.replace(self.pdf(document))
            row = DocumentRow(
                id=document,
                order=self._order(),
                name=name,
                size=size,
                added=_now(),
                engine=engine,
            )
            self._save(row)
            return row

    def _order(self) -> int:
        """The next order key. It is written down before it is used, so none is given twice."""
        order = self._next
        self._next += 1
        _write(self.root / "order", str(self._next).encode())
        return order

    def claim(self) -> str | None:
        """Mark the queued document sent first as `reading` and return it, or None."""
        with self._lock:
            queued = [r for r in self._rows.values() if r.status == "queued"]
            if not queued:
                return None
            row = min(queued, key=lambda r: r.order)
            self._save(row.model_copy(update={"status": "reading"}))
            return row.id

    def update(self, document: str, **changes: object) -> bool:
        """Change a row. A document removed in the meantime stays removed: False."""
        with self._lock:
            row = self._rows.get(document)
            if row is not None:
                self._save(row.model_copy(update=changes))
            return row is not None

    def finish(self, document: str, **changes: object) -> bool:
        """End a read: delete the page cache, then change the row, so no one ever sees a row
        that is no longer `reading` beside a cache. False when the document was removed."""
        with self._lock:
            if document not in self._rows:
                return False
            shutil.rmtree(self.page_cache(document), ignore_errors=True)
            self.layer.cache_clear()
            return self.update(document, **changes)

    def _save(self, row: DocumentRow) -> None:
        self._rows[row.id] = row
        _write(self._dir(row.id) / "row.json", row.model_dump_json().encode())

    def take(self, document: str) -> DocumentRow:
        """Take a row out of the list and the queue. Its files stay until `delete`."""
        with self._lock:
            row = self._rows.pop(_checked(document), None)
            if row is None:
                raise Unknown("no such document")
            (self._dir(document) / "row.json").unlink(missing_ok=True)
            return row

    def delete(self, document: str) -> None:
        """Delete the files of a document that `take` took. When the same bytes were sent again
        in the meantime, the files belong to that upload and stay."""
        with self._lock:
            if document not in self._rows:
                shutil.rmtree(self._dir(document), ignore_errors=True)
            self.layer.cache_clear()

    def _load_layer(self, document: str) -> Layer:
        try:
            return Layer.model_validate_json(self.layer_path(document).read_bytes())
        except OSError:
            raise Unknown("no such layer") from None

    # --- Specs -----------------------------------------------------------------------------------

    def _index(self) -> dict[str, SpecRow]:
        try:
            raw = json.loads((self._specs / "index.json").read_bytes())
        except (OSError, ValueError):
            return {}
        return {name: SpecRow(name=name, **body) for name, body in raw.items()}

    def specs(self) -> list[SpecRow]:
        with self._lock:
            return sorted(self._index().values(), key=lambda s: s.name.casefold())

    def spec_text(self, name: str) -> str:
        with self._lock:
            row = self._index().get(name)
            if row is None:
                raise Unknown("no such spec")
            return (self._specs / f"{_checked(row.hash)}.yaml").read_text()

    def save_spec(self, name: str, text: str) -> SpecRow:
        digest = hashlib.sha256(text.encode()).hexdigest()
        with self._lock:
            index = self._index()
            _write(self._specs / f"{digest}.yaml", text.encode())
            index[name] = SpecRow(name=name, hash=digest, saved=_now())
            self._save_index(index)
            return index[name]

    def delete_spec(self, name: str) -> None:
        with self._lock:
            index = self._index()
            if index.pop(name, None) is None:
                raise Unknown("no such spec")
            self._save_index(index)

    def _save_index(self, index: dict[str, SpecRow]) -> None:
        """Write the index, then delete spec texts no name points to any more."""
        body = {name: {"hash": s.hash, "saved": s.saved} for name, s in index.items()}
        _write(self._specs / "index.json", json.dumps(body, indent=2).encode())
        self._sweep_specs(index)

    def _sweep_specs(self, index: dict[str, SpecRow]) -> None:
        """Delete the spec texts that no name and no run points to."""
        kept = {s.hash for s in index.values()} | {r.spec for r in self._runs.values()}
        for path in self._specs.glob("*.yaml"):
            if path.stem not in kept:
                path.unlink()

    def text_of_spec(self, digest: str) -> str:
        """The spec text with this hash."""
        try:
            return (self._specs / f"{_checked(digest)}.yaml").read_text()
        except OSError:
            raise Unknown("no such spec text") from None

    # --- Runs ------------------------------------------------------------------------------------

    @staticmethod
    def _load_run(directory: Path) -> StoredRun | None:
        try:
            run = StoredRun.model_validate_json((directory / "run.json").read_bytes())
        except (OSError, ValueError):
            return None
        return run if run.id == directory.name and _HASH.fullmatch(run.id) else None

    def _run_dir(self, run: str) -> Path:
        return self._runs_dir / _checked(run)

    def _save_run(self, run: StoredRun) -> None:
        self._runs[run.id] = run
        _write(self._run_dir(run.id) / "run.json", run.model_dump_json().encode())

    def add_run(
        self, text: str, name: str, documents: list[DocumentRow], fields: list[str] | None = None
    ) -> StoredRun:
        """Keep a new run of the spec `text` over `documents`, queued. `fields` are the paths
        of the spec's fields."""
        digest = hashlib.sha256(text.encode()).hexdigest()
        with self._lock:
            order, started = self._order(), _now()
            run = StoredRun(
                id=key("run", order, started, digest),
                order=order,
                started=started,
                spec=digest,
                spec_name=name,
                fields=fields or [],
                documents=[RunDocument(id=d.id, name=d.name) for d in documents],
            )
            _write(self._specs / f"{digest}.yaml", text.encode())
            self._run_dir(run.id).mkdir()
            self._save_run(run)
            return run

    def runs(self) -> list[StoredRun]:
        """Every run, the last one started first."""
        with self._lock:
            return sorted(self._runs.values(), key=lambda r: r.order, reverse=True)

    def run(self, run: str) -> StoredRun:
        with self._lock:
            row = self._runs.get(_checked(run))
            if row is None:
                raise Unknown("no such run")
            return row

    def claim_run(self) -> str | None:
        """Mark the queued run started first as `running` and return it, or None."""
        with self._lock:
            queued = [r for r in self._runs.values() if r.status == "queued"]
            if not queued:
                return None
            run = min(queued, key=lambda r: r.order)
            self._save_run(run.model_copy(update={"status": "running"}))
            return run.id

    def update_run(self, run: str, **changes: object) -> StoredRun | None:
        """Change a run. A run removed in the meantime stays removed: None."""
        with self._lock:
            row = self._runs.get(run)
            if row is None:
                return None
            self._save_run(row.model_copy(update=changes))
            return self._runs[run]

    def update_run_document(self, run: str, document: str, **changes: object) -> StoredRun | None:
        """Change one document of a run, and add the run's time and counts up again. The run's
        `rev` goes up by one and the document takes it."""
        with self._lock:
            row = self._runs.get(run)
            if row is None:
                return None
            rev = row.rev + 1
            documents = [
                d.model_copy(update={**changes, "rev": rev}) if d.id == document else d
                for d in row.documents
            ]
            counts: dict[str, int] = {}
            for d in documents:
                for status, n in d.counts.items():
                    counts[status] = counts.get(status, 0) + n
            seconds = round(sum(d.seconds or 0.0 for d in documents), 3)
            return self.update_run(
                run, documents=documents, counts=counts, seconds=seconds, rev=rev
            )

    def save_result(self, run: str, document: str, data: bytes) -> None:
        """Keep what a run read from one document. Nothing is kept for a run that was removed."""
        with self._lock:
            if run in self._runs:
                _write(self._run_dir(run) / f"{_checked(document)}.json", data)

    def result(self, run: str, document: str) -> bytes | None:
        """What a run read from one document, or None when it has not read it."""
        try:
            return (self._run_dir(run) / f"{_checked(document)}.json").read_bytes()
        except OSError:
            return None

    def reference(self, run: str) -> StoredReference:
        """Reference data and rules kept for a run, or an empty one when none is set."""
        with self._lock:
            self.run(run)
            path = self._run_dir(run) / "reference.json"
            try:
                return StoredReference.model_validate_json(path.read_bytes())
            except (OSError, ValueError):
                return StoredReference()

    def save_reference(self, run: str, reference: StoredReference) -> None:
        """Keep reference data and rules for a run."""
        with self._lock:
            self.run(run)
            _write(
                self._run_dir(run) / "reference.json",
                reference.model_dump_json().encode(),
            )

    def delete_reference(self, run: str) -> None:
        """Remove all reference data and rules kept for a run."""
        with self._lock:
            self.run(run)
            (self._run_dir(run) / "reference.json").unlink(missing_ok=True)

    def delete_run(self, run: str) -> None:
        """Remove a run and what it read. Its spec text goes when nothing else points to it."""
        with self._lock:
            if self._runs.pop(_checked(run), None) is None:
                raise Unknown("no such run")
            shutil.rmtree(self._run_dir(run), ignore_errors=True)
            self._sweep_specs(self._index())
