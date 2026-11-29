"""Runs: a spec over documents, kept with what it read; stopping, removing, exporting and
comparing them."""

import csv
import hashlib
import io
import json
import threading

import janus_pdf
from conftest import EXAMPLES, INVOICE, PARTS, serve, wait_until
from janus_workbench.runs import Runner
from janus_workbench.store import Store

SPEC = (EXAMPLES / "invoice" / "spec.yaml").read_text()
ORDER = EXAMPLES / "purchase-order" / "document.pdf"
ONE = "fields:\n  number: { label: Invoice No. }\n"


def start(client, spec: str, documents: list[str], name: str = "A spec") -> dict:
    response = client.post("/api/runs", json={"spec": spec, "name": name, "documents": documents})
    assert response.status_code == 200, response.text
    started = response.json()
    assert started["problem"] is None, started
    return started["run"]


def ended(client, run: str) -> dict:
    """The run once it reads no more."""
    wait_until(
        lambda: client.get(f"/api/runs/{run}").json()["run"]["status"] in ("done", "stopped"),
        "ended",
    )
    return client.get(f"/api/runs/{run}").json()


def stop_reaches_the_runner(monkeypatch) -> threading.Event:
    """An event that is set once a stop or a removal has told the runner to leave its run, so
    a test can let the document in hand end only after that."""
    asked = threading.Event()
    leave = Runner._leave

    def told(self, run):
        self._halt.set()
        asked.set()
        leave(self, run)

    monkeypatch.setattr(Runner, "_leave", told)
    return asked


def test_a_run_keeps_when_which_spec_which_documents_and_every_field(client, read, settings):
    invoice, order = read(client, INVOICE, "invoice.pdf"), read(client, ORDER, "order.pdf")
    run = start(client, SPEC, [invoice["id"], order["id"]], "Workshop invoice")
    assert run["status"] in ("queued", "running", "done")
    assert run["spec"] == hashlib.sha256(SPEC.encode()).hexdigest()
    assert [(d["id"], d["name"]) for d in run["documents"]] == [
        (invoice["id"], "invoice.pdf"),
        (order["id"], "order.pdf"),
    ]

    out = ended(client, run["id"])
    row = out["run"]
    assert row["status"] == "done" and row["spec_name"] == "Workshop invoice"
    assert row["started"].endswith("+00:00")
    assert out["spec_text"] == SPEC
    assert out["fields"] == [
        "number",
        "date",
        "customer",
        "due",
        "lines",
        "subtotal",
        "vat",
        "total",
    ]
    first, second = row["documents"]
    assert first["status"] == "done" and first["counts"] == {"extracted": 8}
    assert first["layer"] == invoice["layer"] and first["seconds"] >= 0
    # The order form prints other labels, so the same spec finds little on it.
    assert second["status"] == "done" and second["counts"].get("missing", 0) >= 5
    assert row["counts"]["extracted"] == 8 + second["counts"].get("extracted", 0)
    assert row["seconds"] == round(first["seconds"] + second["seconds"], 3)

    total = next(f for f in out["results"][invoice["id"]] if f["path"] == "total")
    assert total["status"] == "extracted" and total["page"] == 1
    assert total["value"] == {"amount": "391.20", "currency": "GBP"}
    assert total["boxes"][0]["page"] == 1
    assert any(f["path"] == "lines/0/qty" for f in out["results"][invoice["id"]])

    # On disk: the run, each document's fields, and the spec's text under its hash.
    directory = settings.data_dir / "runs" / row["id"]
    assert sorted(p.name for p in directory.iterdir()) == sorted(
        ["run.json", f"{invoice['id']}.json", f"{order['id']}.json"]
    )
    assert (settings.data_dir / "specs" / f"{row['spec']}.yaml").read_text() == SPEC


def test_runs_are_listed_newest_first_with_counts(client, read):
    invoice = read(client, INVOICE)
    first = start(client, ONE, [invoice["id"]], "one")
    second = start(client, SPEC, [invoice["id"]], "all")
    ended(client, first["id"])
    ended(client, second["id"])
    listed = client.get("/api/runs").json()
    assert [r["id"] for r in listed] == [second["id"], first["id"]]
    assert [r["counts"] for r in listed] == [{"extracted": 8}, {"extracted": 1}]
    assert listed[0]["order"] > listed[1]["order"]


def test_a_spec_that_does_not_load_starts_no_run(client, read):
    invoice = read(client, INVOICE)
    body = {"spec": "fields:\n  a: [", "name": "", "documents": [invoice["id"]]}
    assert client.post("/api/runs", json=body).json() == {
        "problem": {
            "message": "the spec is not YAML or JSON: while parsing a flow node, expected the "
            "node content, but found the end of the text",
            "line": 2,
        },
        "run": None,
    }
    assert client.get("/api/runs").json() == []


def test_a_run_is_refused_for_documents_that_are_not_there_or_not_ready(client, read):
    invoice = read(client, INVOICE)
    missing = "0" * 64
    for documents, status in (([missing], 404), ([], 422), (["not-a-hash"], 422)):
        body = {"spec": ONE, "name": "", "documents": documents}
        assert client.post("/api/runs", json=body).status_code == status
    body = {"spec": "#" * 200_001, "name": "", "documents": [invoice["id"]]}
    assert client.post("/api/runs", json=body).status_code == 422
    assert client.get("/api/runs").json() == []
    # A document named twice is read once.
    run = start(client, ONE, [invoice["id"], invoice["id"]])
    assert len(run["documents"]) == 1
    assert client.get(f"/api/runs/{missing}").status_code == 404
    assert client.get("/api/runs/short").status_code == 422


def test_a_run_shows_each_document_as_it_ends_and_stops_between_two(client, read, monkeypatch):
    documents = [read(client, pdf)["id"] for pdf in (INVOICE, ORDER, PARTS)]
    entered, release = threading.Event(), threading.Event()
    real = janus_pdf.extract

    def slow(layer, spec):
        if layer.document_hash == documents[1]:
            entered.set()
            assert release.wait(30)
        return real(layer, spec)

    monkeypatch.setattr(janus_pdf, "extract", slow)
    run = start(client, ONE, documents)
    assert entered.wait(30)
    going = client.get(f"/api/runs/{run['id']}").json()
    assert going["run"]["status"] == "running"
    assert [d["status"] for d in going["run"]["documents"]] == ["done", "running", "waiting"]
    assert list(going["results"]) == documents and going["results"][documents[2]] == []
    assert going["results"][documents[0]][0]["status"] == "extracted"

    # The stop is answered once the document in hand is done. The third is never read.
    asked = stop_reaches_the_runner(monkeypatch)
    answer: dict = {}
    stopper = threading.Thread(
        target=lambda: answer.update(client.post(f"/api/runs/{run['id']}/stop").json())
    )
    stopper.start()
    assert asked.wait(30)
    release.set()
    stopper.join(30)
    assert answer["status"] == "stopped"
    assert [d["status"] for d in answer["documents"]] == ["done", "done", "waiting"]
    after = client.get(f"/api/runs/{run['id']}").json()
    assert after["run"] == answer and after["results"][documents[2]] == []
    # Stopping a run that has ended changes nothing.
    assert client.post(f"/api/runs/{run['id']}/stop").json() == answer
    assert client.post(f"/api/runs/{'0' * 64}/stop").status_code == 404


def test_a_run_cut_off_by_a_stop_of_the_server_goes_on_at_the_next_start(settings, read):
    with serve(settings) as client:
        documents = [read(client, pdf)["id"] for pdf in (INVOICE, ORDER)]
    # A run as a stop of the server leaves it: running, its first document done.
    store = Store(settings.data_dir)
    run = store.add_run(ONE, "cut off", [store.row(d) for d in documents])
    store.claim_run()
    store.save_result(run.id, documents[0], b"[]")
    store.update_run_document(run.id, documents[0], status="done", counts={"extracted": 1})
    store.update_run_document(run.id, documents[1], status="running")

    with serve(settings) as client:
        out = ended(client, run.id)
        assert out["run"]["status"] == "done"
        assert [d["status"] for d in out["run"]["documents"]] == ["done", "done"]
        # The document done before the stop was not read again.
        assert out["results"][documents[0]] == []
        assert out["results"][documents[1]][0]["path"] == "number"


def test_a_document_removed_before_its_turn_fails_alone(client, read, monkeypatch):
    invoice, order = read(client, INVOICE)["id"], read(client, ORDER)["id"]
    entered, release = threading.Event(), threading.Event()
    real = janus_pdf.extract

    def slow(layer, spec):
        entered.set()
        assert release.wait(30)
        return real(layer, spec)

    monkeypatch.setattr(janus_pdf, "extract", slow)
    run = start(client, ONE, [invoice, order])
    assert entered.wait(30)
    assert client.delete(f"/api/documents/{order}").status_code == 204
    release.set()
    out = ended(client, run["id"])
    first, second = out["run"]["documents"]
    assert first["status"] == "done" and out["run"]["status"] == "done"
    assert (second["status"], second["error"]) == ("failed", "the document was removed")
    # What the run read stays when its document goes.
    assert client.delete(f"/api/documents/{invoice}").status_code == 204
    kept = client.get(f"/api/runs/{run['id']}").json()
    assert kept["results"][invoice][0]["value"] == "LC-2026-0318"


def test_a_run_is_removed_with_what_it_read_and_its_spec_text(client, read, settings):
    invoice = read(client, INVOICE)["id"]
    client.put("/api/specs/kept", json={"text": SPEC})
    named = ended(client, start(client, SPEC, [invoice])["id"])["run"]
    other = ended(client, start(client, ONE, [invoice])["id"])["run"]
    texts = settings.data_dir / "specs"
    assert (texts / f"{other['spec']}.yaml").exists()

    # Saving and deleting specs leaves a run's text alone.
    client.put("/api/specs/kept", json={"text": SPEC + "# changed\n"})
    assert (texts / f"{named['spec']}.yaml").read_text() == SPEC

    assert client.delete(f"/api/runs/{other['id']}").status_code == 204
    assert client.delete(f"/api/runs/{other['id']}").status_code == 404
    assert not (settings.data_dir / "runs" / other["id"]).exists()
    assert not (texts / f"{other['spec']}.yaml").exists()
    assert [r["id"] for r in client.get("/api/runs").json()] == [named["id"]]
    assert client.get(f"/api/runs/{named['id']}").json()["spec_text"] == SPEC


def test_a_run_in_progress_is_stopped_before_it_is_removed(client, read, monkeypatch):
    documents = [read(client, pdf)["id"] for pdf in (INVOICE, ORDER)]
    entered, release = threading.Event(), threading.Event()
    real = janus_pdf.extract

    def slow(layer, spec):
        entered.set()
        assert release.wait(30)
        return real(layer, spec)

    monkeypatch.setattr(janus_pdf, "extract", slow)
    run = start(client, ONE, documents)
    assert entered.wait(30)
    asked = stop_reaches_the_runner(monkeypatch)
    status: list[int] = []
    remover = threading.Thread(
        target=lambda: status.append(client.delete(f"/api/runs/{run['id']}").status_code)
    )
    remover.start()
    assert asked.wait(30)
    release.set()
    remover.join(30)
    assert status == [204] and client.get("/api/runs").json() == []
    # The runner is free again.
    monkeypatch.setattr(janus_pdf, "extract", real)
    assert ended(client, start(client, ONE, documents)["id"])["run"]["status"] == "done"


def test_a_run_exports_as_json_with_the_provenance_of_every_value(client, read):
    invoice = read(client, INVOICE, "invoice.pdf")
    run = ended(client, start(client, SPEC, [invoice["id"]], "Workshop invoice")["id"])["run"]
    response = client.get(f"/api/runs/{run['id']}/export", params={"format": "json"})
    assert response.headers["content-type"] == "application/json"
    assert response.headers["content-disposition"] == (
        f'attachment; filename="janus-run-{run["id"][:12]}.json"'
    )
    out = response.json()
    assert out["run"] == run["id"] and out["started"] == run["started"]
    assert out["spec"] == {"hash": run["spec"], "name": "Workshop invoice", "text": SPEC}
    (document,) = out["documents"]
    assert document["document"] == invoice["id"] and document["layer"] == invoice["layer"]
    assert document["name"] == "invoice.pdf" and document["status"] == "done"
    total = next(f for f in document["fields"] if f["path"] == "total")
    assert total["value"] == {"amount": "391.20", "currency": "GBP"}
    assert total["printed"] == "£391.20" and total["page"] == 1
    assert set(total["boxes"][0]) == {"page", "x0", "y0", "x1", "y1"}


def test_a_run_exports_as_csv_with_one_row_for_each_value(client, read):
    invoice = read(client, INVOICE, "=invoice.pdf")
    run = ended(client, start(client, SPEC, [invoice["id"]], "Workshop invoice")["id"])["run"]
    response = client.get(f"/api/runs/{run['id']}/export")
    assert response.headers["content-type"] == "text/csv; charset=utf-8"
    assert "janus-run-" in response.headers["content-disposition"]
    rows = list(csv.DictReader(io.StringIO(response.content.decode("utf-8-sig"))))
    assert list(rows[0]) == [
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
    ]
    by_field = {row["field"]: row for row in rows}
    assert len(rows) == 8 + 16  # eight fields, and four records of four cells
    total = by_field["total"]
    assert json.loads(total["value"]) == {"amount": "391.20", "currency": "GBP"}
    assert total["printed"] == "£391.20" and total["page"] == "1" and total["status"] == "extracted"
    assert total["document"] == invoice["id"] and total["layer"] == invoice["layer"]
    assert total["run"] == run["id"] and total["spec"] == run["spec"]
    ((page, *box),) = json.loads(total["boxes"])
    assert page == 1 and len(box) == 4
    # Text is JSON in `value`, so it starts with a quote. A name that starts like a formula
    # gets an apostrophe.
    assert by_field["number"]["value"] == '"LC-2026-0318"'
    assert by_field["lines/0/qty"]["value"] == "4"
    assert total["document_name"] == "'=invoice.pdf"
    assert client.get(f"/api/runs/{run['id']}/export", params={"format": "xml"}).status_code == 422
    assert client.get(f"/api/runs/{'0' * 64}/export").status_code == 404


def test_two_runs_compare_cell_by_cell(client, read):
    invoice, order = read(client, INVOICE, "invoice.pdf")["id"], read(client, ORDER)["id"]
    a_spec = (
        "fields:\n"
        "  number: { label: Invoice No. }\n"
        "  date: { label: Date, type: date }\n"
        "  customer: { label: Customer }\n"
        "  total: { label: Total due, type: money GBP }\n"
        "  only_in_a: { label: Subtotal }\n"
    )
    b_spec = (
        "fields:\n"
        "  number: { label: Invoice No. }\n"  # the same
        "  date: { label: Date }\n"  # another value: text, not a date
        "  customer: { label: Custmer }\n"  # another status
        "  total: { region: { page: 1, box: [433, 328, 469, 339] }, type: money GBP }\n"
        "  only_in_b: { label: VAT (20%) }\n"
    )
    a = ended(client, start(client, a_spec, [invoice, order], "A")["id"])["run"]
    b = ended(client, start(client, b_spec, [invoice], "B")["id"])["run"]
    out = client.get(f"/api/compare/{a['id']}/{b['id']}").json()
    assert out["a"] == a and out["b"] == b
    assert out["fields"] == ["number", "date", "customer", "total"]
    assert out["only_a"] == ["only_in_a"] and out["only_b"] == ["only_in_b"]
    (document,) = out["documents"]
    assert document["id"] == invoice and document["name"] == "invoice.pdf"
    assert [(c["path"], c["change"]) for c in document["cells"]] == [
        ("number", "same"),
        ("date", "value"),
        ("customer", "status"),
        ("total", "same"),
    ]
    assert out["counts"] == {"same": 2, "value": 1, "status": 1, "place": 0}
    date = document["cells"][1]
    assert (date["a"]["value"], date["b"]["value"]) == ("2026-05-14", "14 May 2026")
    assert date["a"]["boxes"] == date["b"]["boxes"]
    customer = document["cells"][2]
    assert (customer["a"]["status"], customer["b"]["status"]) == ("extracted", "missing")
    assert out["left_out"] == [{"id": order, "name": "document.pdf", "why": "it is not in run B"}]
    # The other way round, the sides and the fields only one has change places.
    back = client.get(f"/api/compare/{b['id']}/{a['id']}").json()
    assert back["only_a"] == ["only_in_b"] and back["only_b"] == ["only_in_a"]
    assert back["left_out"][0]["why"] == "it is not in run A"
    assert client.get(f"/api/compare/{a['id']}/{'0' * 64}").status_code == 404


def test_the_same_words_through_another_locator_are_the_same_reading(client, read):
    invoice = read(client, INVOICE)["id"]
    by_label = "fields:\n  amount: { label: Total due, type: money GBP }\n"
    by_box = (
        "fields:\n  amount: { region: { page: 1, box: [433, 328, 469, 339] }, type: money GBP }\n"
    )
    other = "fields:\n  amount: { label: Subtotal, type: money GBP }\n"
    a, b, c = (
        ended(client, start(client, spec, [invoice])["id"])["run"]["id"]
        for spec in (by_label, by_box, other)
    )
    same = {"same": 1, "value": 0, "status": 0, "place": 0}
    assert client.get(f"/api/compare/{a}/{b}").json()["counts"] == same
    assert client.get(f"/api/compare/{a}/{c}").json()["counts"] == {**same, "same": 0, "value": 1}
    # A run beside itself is the same throughout.
    assert client.get(f"/api/compare/{a}/{a}").json()["counts"] == same


def test_records_whose_rows_moved_differ_in_place(client, read, settings):
    """Two readings with the same values where one cell sits in another box. No spec of the
    examples gives that, so the second run's kept fields are changed on disk."""
    invoice = read(client, INVOICE)["id"]
    a = ended(client, start(client, SPEC, [invoice])["id"])["run"]["id"]
    b = ended(client, start(client, SPEC + "# again\n", [invoice])["id"])["run"]["id"]
    assert client.get(f"/api/compare/{a}/{b}").json()["counts"] == {
        "same": 8,
        "value": 0,
        "status": 0,
        "place": 0,
    }
    path = settings.data_dir / "runs" / b / f"{invoice}.json"
    fields = json.loads(path.read_text())
    for field in fields:
        if field["path"] in ("total", "lines/1/qty"):
            field["boxes"][0]["x0"] += 3.0
    path.write_text(json.dumps(fields))
    out = client.get(f"/api/compare/{a}/{b}").json()
    changes = {c["path"]: c["change"] for c in out["documents"][0]["cells"]}
    assert changes["total"] == "place" and changes["lines"] == "place"
    assert out["counts"] == {"same": 6, "value": 0, "status": 0, "place": 2}


def test_documents_one_run_did_not_finish_are_left_out_with_the_reason(client, read):
    invoice, order = read(client, INVOICE, "i.pdf")["id"], read(client, ORDER, "o.pdf")["id"]
    a = ended(client, start(client, ONE, [invoice, order])["id"])["run"]["id"]
    client.delete(f"/api/documents/{order}")
    b = ended(client, start(client, ONE, [invoice])["id"])["run"]["id"]
    out = client.get(f"/api/compare/{b}/{a}").json()
    assert [d["name"] for d in out["documents"]] == ["i.pdf"]
    assert out["left_out"] == [{"id": order, "name": "o.pdf", "why": "it is not in run A"}]
