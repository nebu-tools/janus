"""Runs: one spec over one or more documents, kept with what it read.

A run is made queued. One thread takes the queued run started first and reads its documents in
order. Each document is one `janus_pdf.extract` in a worker process of its own, with a deadline,
and its fields are written as it ends. So a run shows how far it is, a stop kills the worker and
takes effect at once, a document that takes too long fails alone, and a run cut off by a stop
of the server goes on with the documents it had not done.

`progress` answers a client that asks how far a run is: the run in short, and only the
documents that changed since the client last asked, with what was read from them.

This module also tells two runs apart (`compare`) and writes a run out (`export_json`,
`export_csv`).
"""

import csv
import io
import json
import logging
import threading
from typing import Any, Literal

from pydantic import BaseModel, TypeAdapter

from janus_workbench import work
from janus_workbench.fields import FieldOut, count, is_cell
from janus_workbench.jobs import JobCancelled, JobFailed, Jobs
from janus_workbench.settings import Settings
from janus_workbench.store import RunDocument, Store, StoredRun, Unknown

log = logging.getLogger(__name__)

_FIELDS = TypeAdapter(list[FieldOut])


def results(store: Store, run: str, document: str) -> list[FieldOut]:
    """What a run read from one document. Empty when it has not read it."""
    data = store.result(run, document)
    return [] if data is None else _FIELDS.validate_json(data)


class RunRow(BaseModel):
    """A run in short, as the list of runs shows it. Its documents are counted, not listed."""

    id: str
    order: int  # larger for a later run
    started: str
    spec: str  # the SHA-256 of the spec's text
    spec_name: str
    status: Literal["queued", "running", "done", "stopped"]
    total: int  # how many documents the run has
    ended: int  # how many of them are read or failed
    seconds: float  # the extraction time of the documents done, added up
    counts: dict[str, int]  # the spec's fields by status, over the documents done
    rev: int  # one more for each change to a document


def row_of(run: StoredRun) -> RunRow:
    return RunRow(
        id=run.id,
        order=run.order,
        started=run.started,
        spec=run.spec,
        spec_name=run.spec_name,
        status=run.status,
        total=len(run.documents),
        ended=sum(d.status in ("done", "failed") for d in run.documents),
        seconds=run.seconds,
        counts=run.counts,
        rev=run.rev,
    )


class RunOut(BaseModel):
    """A run, and what changed in it after the `rev` the client named.

    `documents` are the documents that changed since then, in the run's order, and `results`
    what was read from those of them that are done, by the document's hash. A client that
    names no `rev` gets every document and the spec's text. One that names the `rev` of its
    last answer gets only what is new, and merges it by the documents' hashes."""

    run: RunRow
    fields: list[str]  # the spec's fields, in the spec's order
    spec_text: str | None  # None when the client has it already
    documents: list[RunDocument]
    results: dict[str, list[FieldOut]]


def progress(store: Store, run: str, since: int = 0) -> RunOut:
    """The run, with the documents that changed after `since` and what was read from them."""
    kept = store.run(run)
    changed = [d for d in kept.documents if since == 0 or d.rev > since]
    return RunOut(
        run=row_of(kept),
        fields=kept.fields,
        spec_text=store.text_of_spec(kept.spec) if since == 0 else None,
        documents=changed,
        results={d.id: results(store, run, d.id) for d in changed if d.status == "done"},
    )


class Runner:
    """The thread that works through the queued runs."""

    def __init__(self, store: Store, jobs: Jobs, settings: Settings) -> None:
        self._store = store
        self._jobs = jobs
        self._deadline = settings.run_deadline
        self._lock = threading.Condition()
        self._current: str | None = None  # the run being worked on
        self._halt = threading.Event()  # leave the current run now; its worker is killed
        self._closing = False
        self._thread = threading.Thread(target=self._work, name="runs", daemon=True)

    def start(self) -> None:
        """Start the thread. Runs a stop cut off are queued already, so they go on first."""
        self._thread.start()

    def wake(self) -> None:
        """A run was queued."""
        with self._lock:
            self._lock.notify_all()

    def stop(self, run: str) -> StoredRun:
        """Stop a run. The document being read is given up and waits again, and no further
        document is read. The documents done stay as they are. Returns once the run is no
        longer being worked on."""
        with self._lock:
            row = self._store.run(run)
            self._leave(run)
            if row.status in ("queued", "running"):
                self._store.update_run(run, status="stopped")
            return self._store.run(run)

    def resume(self, run: str) -> StoredRun:
        """Continue a stopped run with the documents it has not read yet. Already-finished
        documents stay as they are."""
        with self._lock:
            row = self._store.run(run)
            if row.status == "stopped":
                if any(d.status not in ("done", "failed") for d in row.documents):
                    self._store.update_run(run, status="queued")
                    self._lock.notify_all()
                else:
                    self._store.update_run(run, status="done")
            return self._store.run(run)

    def remove(self, run: str) -> None:
        """Remove a run and what it read. A run in progress is stopped first."""
        with self._lock:
            self._store.run(run)
            self._leave(run)
            self._store.delete_run(run)

    def _leave(self, run: str) -> None:
        """Wait until the thread is not on `run`. The caller holds the lock."""
        while self._current == run:
            self._halt.set()
            self._lock.wait()

    def close(self) -> None:
        """Stop working and wait for the thread. A run in progress stays `running` on disk, so
        the next start goes on with it."""
        with self._lock:
            self._closing = True
            self._halt.set()
            self._lock.notify_all()
        if self._thread.is_alive():
            self._thread.join()

    def _work(self) -> None:
        while True:
            with self._lock:
                run = None
                while not self._closing and (run := self._store.claim_run()) is None:
                    self._lock.wait()
                if run is None:
                    return
                self._current = run
                self._halt.clear()
            try:
                self._read(run)
            except Exception:
                log.exception("run %s failed", run)
                self._store.update_run(run, status="stopped")
            finally:
                with self._lock:
                    self._current = None
                    self._lock.notify_all()

    def _read(self, run: str) -> None:
        store = self._store
        row = store.run(run)
        try:
            spec = store.text_of_spec(row.spec)
        except Unknown as error:
            for document in row.documents:
                store.update_run_document(run, document.id, status="failed", error=str(error))
            store.update_run(run, status="done")
            return
        for document in row.documents:
            if document.status in ("done", "failed"):
                continue
            if self._halt.is_set():
                return  # stopped, removed, or the server stops; the caller of the halt says which
            layer = store.layer_path(document.id)
            if not layer.is_file():
                store.update_run_document(
                    run, document.id, status="failed", error="the document was removed"
                )
                continue
            store.update_run_document(run, document.id, status="running")
            try:
                read = self._jobs.run(
                    work.extract_fields,
                    str(layer),
                    spec,
                    deadline=self._deadline,
                    cancel=self._halt,
                )
            except JobCancelled:
                # The worker is gone. A stop or a removal leaves the document to be read
                # another time; a stop of the server leaves it `running`, for the next start.
                if not self._closing:
                    store.update_run_document(run, document.id, status="waiting")
                return
            except JobFailed as failure:
                message = str(failure)
                if message.startswith("it took longer"):
                    message = f"reading it took longer than the limit of {self._deadline:g} seconds"
                elif not layer.is_file():
                    message = "the document was removed"
                else:
                    message = message.replace("this file", "this document")
                store.update_run_document(run, document.id, status="failed", error=message)
                continue
            fields = _FIELDS.validate_json(read["fields"])
            store.save_result(run, document.id, read["fields"])
            store.update_run_document(
                run,
                document.id,
                status="done",
                layer=read["layer"],
                seconds=read["seconds"],
                counts=count(fields),
            )
        store.update_run(run, status="done")


# --- Comparing two runs ---------------------------------------------------------------------------

Change = Literal["same", "value", "status", "place"]


class ComparedCell(BaseModel):
    """One field of one document as two runs read it, and how the readings differ.

    `status` when the statuses differ; else `value` when the values do; else `place` when only
    the page or a box does; else `same`."""

    path: str
    change: Change
    a: FieldOut
    b: FieldOut


class ComparedDocument(BaseModel):
    id: str
    name: str
    cells: list[ComparedCell]


class LeftOut(BaseModel):
    """A document the two runs cannot be compared on, and why."""

    id: str
    name: str
    why: str


class CompareOut(BaseModel):
    """Two runs side by side: every field both specs have, on every document both runs read."""

    a: RunRow
    b: RunRow
    fields: list[str]  # the fields both runs have, in the order of run A
    only_a: list[str]  # the fields only run A has
    only_b: list[str]
    documents: list[ComparedDocument]
    left_out: list[LeftOut]
    counts: dict[Change, int]


def _places(path: str, fields: list[FieldOut]) -> list[Any]:
    """Where a field is printed: its page and boxes, and for a records field those of each of
    its cells, so a cell that moved is a change of place of its field."""
    return [
        (f.path, f.page, [box.model_dump() for box in f.boxes])
        for f in fields
        if f.path == path or (f.path.startswith(f"{path}/") and is_cell(f.path))
    ]


def _change(path: str, a: list[FieldOut], b: list[FieldOut]) -> Change:
    one = next(f for f in a if f.path == path)
    other = next(f for f in b if f.path == path)
    if one.status != other.status:
        return "status"
    if one.value != other.value:
        return "value"
    return "same" if _places(path, a) == _places(path, b) else "place"


def _why(run: str, document: RunDocument | None) -> str | None:
    """Why a run has no reading of a document, or None when it has one."""
    if document is None:
        return f"it is not in run {run}"
    if document.status == "failed":
        return f"run {run} failed on it: {document.error}"
    if document.status != "done":
        return f"run {run} has not read it"
    return None


def compare(store: Store, a: str, b: str) -> CompareOut:
    """Run `a` beside run `b`. Values are compared as the runs keep them, as JSON."""
    run_a, run_b = store.run(a), store.run(b)
    in_a = {d.id: d for d in run_a.documents}
    in_b = {d.id: d for d in run_b.documents}
    documents: list[ComparedDocument] = []
    left_out: list[LeftOut] = []
    counts: dict[Change, int] = {"same": 0, "value": 0, "status": 0, "place": 0}
    fields: dict[str, None] = {}
    only_a: dict[str, None] = {}
    only_b: dict[str, None] = {}
    for document in [*run_a.documents, *(d for d in run_b.documents if d.id not in in_a)]:
        why = _why("A", in_a.get(document.id)) or _why("B", in_b.get(document.id))
        if why is not None:
            left_out.append(LeftOut(id=document.id, name=document.name, why=why))
            continue
        read_a, read_b = results(store, a, document.id), results(store, b, document.id)
        paths_a = [f.path for f in read_a if not is_cell(f.path)]
        paths_b = {f.path for f in read_b if not is_cell(f.path)}
        cells = []
        for path in paths_a:
            if path not in paths_b:
                only_a[path] = None
                continue
            fields[path] = None
            change = _change(path, read_a, read_b)
            counts[change] += 1
            cells.append(
                ComparedCell(
                    path=path,
                    change=change,
                    a=next(f for f in read_a if f.path == path),
                    b=next(f for f in read_b if f.path == path),
                )
            )
        only_b.update(dict.fromkeys(f.path for f in read_b if f.path in paths_b - set(paths_a)))
        documents.append(ComparedDocument(id=document.id, name=document.name, cells=cells))
    return CompareOut(
        a=row_of(run_a),
        b=row_of(run_b),
        fields=list(fields),
        only_a=list(only_a),
        only_b=list(only_b),
        documents=documents,
        left_out=left_out,
        counts=counts,
    )


# --- Writing a run out ----------------------------------------------------------------------------


def export_json(store: Store, run: str) -> bytes:
    """A run with everything it kept: the spec's text, and for every value the document, the
    layer, the page, the boxes and the printed text."""
    row = store.run(run)
    body = {
        "run": row.id,
        "started": row.started,
        "status": row.status,
        "seconds": row.seconds,
        "spec": {"hash": row.spec, "name": row.spec_name, "text": store.text_of_spec(row.spec)},
        "documents": [
            {
                "document": d.id,
                "name": d.name,
                "layer": d.layer,
                "status": d.status,
                "error": d.error,
                "seconds": d.seconds,
                "fields": [f.model_dump(mode="json") for f in results(store, run, d.id)],
            }
            for d in row.documents
        ],
    }
    return json.dumps(body, indent=2, ensure_ascii=False).encode()


CSV_COLUMNS = (
    "run",
    "started",
    "spec",
    "spec_name",
    "document",
    "document_name",
    "layer",
    "field",
    "status",
    "value",
    "printed",
    "page",
    "boxes",
    "message",
)


def _text(value: str | None) -> str:
    """Text from a PDF or a person, safe in a spreadsheet: a cell that would start a formula
    gets a leading apostrophe."""
    text = value or ""
    return f"'{text}" if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


def export_csv(store: Store, run: str) -> bytes:
    """A run as one row for each value: each field of each document, and each cell of a record.

    `value` is JSON, so text is in quotes and never read as a formula, and a number stays a
    number. `boxes` is a JSON list of `[page, x0, y0, x1, y1]`. The other text columns go
    through `_text`."""
    row = store.run(run)
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\r\n")
    writer.writerow(CSV_COLUMNS)
    for d in row.documents:
        for f in results(store, run, d.id):
            boxes = [[b.page, b.x0, b.y0, b.x1, b.y1] for b in f.boxes]
            writer.writerow(
                [
                    row.id,
                    row.started,
                    row.spec,
                    _text(row.spec_name),
                    d.id,
                    _text(d.name),
                    d.layer or "",
                    f.path,
                    f.status,
                    "" if f.value is None else json.dumps(f.value, ensure_ascii=False),
                    _text(f.printed),
                    "" if f.page is None else f.page,
                    json.dumps(boxes),
                    _text(f.message),
                ]
            )
    return out.getvalue().encode("utf-8-sig")
