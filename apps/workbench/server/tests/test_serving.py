"""The worker processes, the command, the host check, what a request may send and the
client's files."""

import json
import os
import signal
import socket
import threading
import time
from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

from conftest import INVOICE, PDF, serve, upload
from janus_workbench import cli
from janus_workbench.app import api, create_app
from janus_workbench.jobs import JobCancelled, JobFailed, Jobs
from janus_workbench.store import Store


def test_a_job_gives_its_result():
    assert Jobs().run(max, 2, 7, deadline=10) == 7


def test_a_worker_that_dies_costs_only_itself():
    jobs = Jobs()
    with pytest.raises(JobFailed, match="stopped"):
        jobs.run(os._exit, 3, deadline=10)
    with pytest.raises(JobFailed, match="stopped"):
        jobs.run(signal.raise_signal, signal.SIGKILL, deadline=10)
    assert jobs.run(max, 1, 2, deadline=10) == 2  # the next job runs as if nothing happened


def test_an_answer_after_the_deadline_does_not_count():
    with pytest.raises(JobFailed, match="longer than the limit of 0 seconds"):
        Jobs().run(max, 1, 2, deadline=0)


def test_a_worker_that_hangs_is_killed_at_the_deadline():
    started = time.monotonic()
    with pytest.raises(JobFailed, match=r"longer than the limit of 0\.2 seconds"):
        Jobs().run(time.sleep, 60, deadline=0.2)
    assert time.monotonic() - started < 5


def test_a_job_can_be_cancelled():
    cancel = threading.Event()
    threading.Timer(0.1, cancel.set).start()
    with pytest.raises(JobCancelled):
        Jobs().run(time.sleep, 60, deadline=30, cancel=cancel)


def test_a_failure_inside_the_job_is_reported_without_its_details():
    with pytest.raises(JobFailed, match=r"Janus failed on this file \(FileNotFoundError\)"):
        Jobs().run(os.stat, "/nonexistent/secret/path", deadline=10)


def resolver(names: dict[str, list[str]]):
    """A resolver that knows `names` and resolves a literal address as the system does."""

    def resolve(host, port, **_):
        if host in names:
            return [
                (socket.AF_INET6 if ":" in a else socket.AF_INET, 1, 6, "", (a, port))
                for a in names[host]
            ]
        return socket.getaddrinfo(host, port, type=socket.SOCK_STREAM, flags=socket.AI_NUMERICHOST)

    return resolve


def test_serve_listens_only_on_loopback_addresses_without_the_flag(monkeypatch, capsys, tmp_path):
    import uvicorn

    from janus_workbench import app

    calls, hosts = [], []
    monkeypatch.setattr(uvicorn, "run", lambda _, **options: calls.append(options))
    create_app = app.create_app
    monkeypatch.setattr(
        app, "create_app", lambda *a, **kw: hosts.append(kw["hosts"]) or create_app(*a, **kw)
    )
    monkeypatch.setenv("JANUS_DATA_DIR", str(tmp_path))
    resolve = resolver(
        {
            "localhost": ["127.0.0.1", "::1"],
            "dev.example": ["127.0.0.1"],
            "mixed.example": ["127.0.0.1", "192.0.2.7"],  # one of its addresses is another machine
            "far.example": ["192.0.2.7"],
        }
    )

    def serve(*args: str) -> int:
        return cli.main(["serve", *args], resolve=resolve)

    for host in ("0.0.0.0", "::", "192.0.2.7", "mixed.example", "far.example"):
        assert serve("--host", host) == 2, host
    assert calls == []
    assert "--listen-without-auth" in capsys.readouterr().err

    assert serve() == 0
    assert serve("--host", "localhost") == 0
    assert serve("--host", "::1", "--port", "9000") == 0
    assert serve("--host", "dev.example") == 0
    assert serve("--host", "0.0.0.0", "--listen-without-auth") == 0
    assert serve("--host", "::", "--listen-without-auth") == 0
    # It listens on the address it checked, never on a name looked up again.
    assert [(c["host"], c["port"]) for c in calls] == [
        ("127.0.0.1", 8440),
        ("127.0.0.1", 8440),
        ("::1", 9000),
        ("127.0.0.1", 8440),
        ("0.0.0.0", 8440),
        ("::", 8440),
    ]
    assert "dev.example" in hosts[3] and hosts[4] is None and hosts[5] is None


def test_serve_says_so_when_a_name_does_not_resolve(capsys):
    def resolve(*_, **__):
        raise socket.gaierror("Name or service not known")

    assert cli.main(["serve", "--host", "nowhere.example"], resolve=resolve) == 2
    assert "cannot resolve nowhere.example" in capsys.readouterr().err


def test_openapi_prints_the_api(capsys, monkeypatch, tmp_path):
    monkeypatch.setenv("JANUS_DATA_DIR", str(tmp_path / "unused"))
    assert cli.main(["openapi"]) == 0
    paths = json.loads(capsys.readouterr().out)["paths"]
    assert "/api/documents/{document}/extract" in paths
    assert not (tmp_path / "unused").exists()


def test_a_request_under_another_host_name_is_refused(client, settings):
    assert client.get("/api/documents", headers={"host": "example.org"}).status_code == 400
    assert client.get("/api/documents", headers={"host": "localhost:8440"}).status_code == 200
    assert client.get("/api/documents", headers={"host": "[::1]:8440"}).status_code == 200
    with serve(settings, hosts=None) as open_client:
        assert open_client.get("/api/documents", headers={"host": "example.org"}).status_code == 200


FOREIGN = {"origin": "https://elsewhere.example"}


def test_a_request_from_a_page_on_another_site_is_refused(client, read):
    row = read(client, INVOICE)
    image = f"/api/documents/{row['id']}/pages/1/image"
    assert client.get(image).status_code == 200
    assert client.get(image, headers={"origin": "http://127.0.0.1"}).status_code == 200
    assert client.get(image, headers=FOREIGN).status_code == 403
    assert client.get(image, headers={"origin": "null"}).status_code == 403
    form = client.post(
        "/api/documents",
        content=b"name=x",
        headers={**FOREIGN, "content-type": "application/x-www-form-urlencoded"},
    )
    assert form.status_code == 403
    plain = client.post(
        f"/api/documents/{row['id']}/extract",
        content='{"spec": "fields: {}"}',
        headers={**FOREIGN, "content-type": "text/plain"},
    )
    assert plain.status_code == 403
    assert plain.json() == {"detail": "the workbench answers only its own pages"}
    delete = client.delete(f"/api/documents/{row['id']}", headers=FOREIGN)
    assert delete.status_code == 403
    assert len(client.get("/api/documents").json()) == 1


def test_every_answer_may_be_used_only_by_the_workbench_s_own_pages(client):
    row = upload(client, INVOICE.read_bytes())
    answers = [
        client.get("/api/documents"),
        client.get(f"/api/documents/{row['id']}/pages/1/image"),
        client.get("/api/nothing"),
        client.get("/api/documents", headers={"host": "example.org"}),
        client.get("/api/documents", headers=FOREIGN),
        client.get("/"),
    ]
    for answer in answers:
        assert answer.headers["cross-origin-resource-policy"] == "same-origin", answer.url
        assert answer.headers["x-content-type-options"] == "nosniff", answer.url


def safe(answer) -> bool:
    return (
        answer.headers.get("cross-origin-resource-policy") == "same-origin"
        and answer.headers.get("x-content-type-options") == "nosniff"
    )


def test_an_unhandled_error_is_answered_500_with_the_same_headers(settings, monkeypatch):
    def broken(_):
        raise OSError("the disk failed")

    monkeypatch.setattr(Store, "rows", broken)
    app = create_app(settings, static=None)
    with TestClient(app, base_url="http://127.0.0.1", raise_server_exceptions=False) as client:
        answer = client.get("/api/documents")
        assert answer.status_code == 500 and safe(answer), dict(answer.headers)
        assert "disk" not in answer.text
        refused = client.get("/api/documents", headers=FOREIGN)
        assert refused.status_code == 403 and safe(refused)


def test_a_client_file_and_an_unknown_path_carry_the_headers(settings, tmp_path):
    static = tmp_path / "static"
    (static / "assets").mkdir(parents=True)
    (static / "index.html").write_text("<title>Janus</title>")
    (static / "assets" / "app-1a2b.js").write_text("console.log(1)")
    with TestClient(create_app(settings, static=static), base_url="http://127.0.0.1") as client:
        script = client.get("/assets/app-1a2b.js")
        assert script.status_code == 200 and safe(script)
        page = client.get("/nothing/here")  # the page fallback
        assert page.status_code == 200 and safe(page)
        unknown = client.get("/api/nothing/here")
        assert unknown.status_code == 404 and safe(unknown)
        wrong = client.post("/api/specs")
        assert wrong.status_code == 405 and safe(wrong)


def test_the_client_is_served_from_a_list_of_its_own_files(settings, tmp_path):
    static = tmp_path / "static"
    (static / "assets").mkdir(parents=True)
    (static / "index.html").write_text("<title>Janus</title>")
    (static / "assets" / "app-1a2b.js").write_text("console.log(1)")
    (tmp_path / "outside.txt").write_text("not the client's")
    app = create_app(settings, static=static)
    with TestClient(app, base_url="http://127.0.0.1") as client:
        assert client.get("/").text == "<title>Janus</title>"
        assert client.get("/d/" + "0" * 64).text == "<title>Janus</title>"  # a client route
        script = client.get("/assets/app-1a2b.js")
        assert script.text == "console.log(1)" and "javascript" in script.headers["content-type"]
        assert "immutable" in script.headers["cache-control"]
        for path in ("/../outside.txt", "/%2e%2e/outside.txt", "/assets/..%2F..%2Foutside.txt"):
            assert "not the client's" not in client.get(path).text
        assert client.get("/api/nothing").status_code == 404


def test_without_a_built_client_the_page_says_how_to_build_it(client):
    response = client.get("/")
    assert response.status_code == 503 and "pnpm build" in response.text


# --- What a request may send -----------------------------------------------------------------

HASH = "0" * 64
JSON = {"content-type": "application/json"}
# Every route that reads no file from its body, each with a path that passes its checks.
ROUTES = [
    ("GET", "/api/documents"),
    ("DELETE", f"/api/documents/{HASH}"),
    ("GET", f"/api/documents/{HASH}/inspect"),
    ("GET", f"/api/documents/{HASH}/pages/1"),
    ("GET", f"/api/documents/{HASH}/pages/1/image"),
    ("POST", f"/api/documents/{HASH}/extract"),
    ("POST", f"/api/documents/{HASH}/pick"),
    ("GET", "/api/runs"),
    ("POST", "/api/runs"),
    ("GET", f"/api/runs/{HASH}"),
    ("POST", f"/api/runs/{HASH}/stop"),
    ("POST", f"/api/runs/{HASH}/resume"),
    ("GET", f"/api/runs/{HASH}/reference"),
    ("PUT", f"/api/runs/{HASH}/reference"),
    ("DELETE", f"/api/runs/{HASH}/reference"),
    ("DELETE", f"/api/runs/{HASH}/reference/{HASH}"),
    ("GET", f"/api/runs/{HASH}/reference/export"),
    ("DELETE", f"/api/runs/{HASH}"),
    ("GET", f"/api/runs/{HASH}/export"),
    ("GET", f"/api/compare/{HASH}/{HASH}"),
    ("GET", "/api/specs"),
    ("GET", "/api/specs/a"),
    ("PUT", "/api/specs/a"),
    ("DELETE", "/api/specs/a"),
    ("GET", "/"),
]


def test_the_routes_listed_here_are_all_the_routes(settings):
    described = api(settings, start=False).openapi()["paths"]
    count = sum(len(methods) for methods in described.values())
    # The upload is the one route left out, and the client's files the one not described.
    assert count == len(ROUTES) - 1 + 1


@pytest.mark.parametrize(("method", "path"), ROUTES)
def test_a_body_over_the_limit_is_refused_on_every_route(settings, method, path):
    limit = settings.max_json_bytes
    assert limit == 1024 * 1024
    refusal = {"detail": f"the request body is larger than the limit of {limit} bytes"}
    with serve(settings) as client:
        large = b'{"spec": "' + b"x" * limit + b'"}'
        answer = client.request(method, path, content=large, headers=JSON)
        assert (answer.status_code, answer.json()) == (413, refusal)
        assert answer.headers["x-content-type-options"] == "nosniff"
        # A body sent in pieces, with no length named, is counted as it comes.
        pieces = client.request(method, path, content=iter([large[:1000], large[1000:]]))
        assert (pieces.status_code, pieces.json()) == (413, refusal)
        # A body of exactly the limit is read. What it holds is another matter.
        fits = client.request(method, path, content=b" " * limit, headers=JSON)
        assert fits.status_code != 413


def test_a_spec_as_long_as_a_spec_may_be_fits_the_limit(settings):
    with serve(settings) as client:
        text = "fields:\n  number: { label: Invoice No. }\n" + "# é\n" * 49_000
        assert 190_000 < len(text) <= 200_000
        saved = client.put("/api/specs/long", json={"text": text})
        assert saved.status_code == 200
        assert client.get("/api/specs/long").json()["text"] == text


def test_the_upload_keeps_its_own_limit(settings):
    with serve(replace(settings, max_json_bytes=100)) as client:
        pdf = INVOICE.read_bytes()
        assert len(pdf) > 100
        sent = client.post("/api/documents", content=pdf, headers=PDF)
        assert sent.status_code == 201


def test_many_small_streamed_chunks_count_in_linear_time():
    import asyncio
    import time

    from janus_workbench.app import _BodyLimit

    seen = b""

    async def inner(_scope, receive, _send):
        nonlocal seen
        seen = (await receive())["body"]

    async def run(count: int) -> float:
        remaining = count

        async def receive():
            nonlocal remaining
            remaining -= 1
            return {"type": "http.request", "body": b"x", "more_body": remaining > 0}

        async def send(_message):
            pass

        start = time.monotonic()
        await _BodyLimit(inner, 1024 * 1024)(
            {"type": "http", "method": "PUT", "path": "/api/specs/a", "headers": []},
            receive,
            send,
        )
        return time.monotonic() - start

    elapsed = asyncio.run(run(40_000))
    assert len(seen) == 40_000
    assert elapsed < 1.0, f"expected linear-time chunk accounting, took {elapsed:.3f}s"


SECRET = "s3cret-" + "z" * 300


@pytest.mark.parametrize(
    ("method", "path", "body", "where"),
    [
        ("POST", f"/api/documents/{HASH}/extract", {"spec": 5, SECRET: SECRET}, ["body", "spec"]),
        ("POST", f"/api/documents/{HASH}/extract", {"other": SECRET}, ["body", "spec"]),
        ("POST", f"/api/documents/{HASH}/pick", {"page": SECRET, "box": [0, 0, 1, 1]}, ["body", "page"]),
        ("POST", f"/api/documents/{HASH}/pick", {"page": 1, "box": [0, SECRET, 1, 1]}, ["body", "box", 1]),
        ("POST", "/api/runs", {"spec": "a", "documents": [SECRET]}, ["body", "documents", 0]),
        ("POST", "/api/runs", {"spec": "a", "name": SECRET, "documents": [HASH]}, ["body", "name"]),
        ("PUT", "/api/specs/a", {"text": [SECRET]}, ["body", "text"]),
        ("PUT", f"/api/specs/{SECRET}", {"text": "a"}, ["path", "name"]),
        ("GET", f"/api/runs/{SECRET}", None, ["path", "run"]),
        ("GET", f"/api/runs/{HASH}?since={SECRET}", None, ["query", "since"]),
        ("POST", f"/api/runs/{SECRET}/stop", None, ["path", "run"]),
        ("DELETE", f"/api/runs/{SECRET}", None, ["path", "run"]),
        ("GET", f"/api/runs/{HASH}/export?format={SECRET}", None, ["query", "format"]),
        ("GET", f"/api/compare/{HASH}/{SECRET}", None, ["path", "b"]),
        ("GET", f"/api/documents/{SECRET}/inspect", None, ["path", "document"]),
        ("GET", f"/api/documents/{HASH}/inspect?find={'f' * 501}", None, ["query", "find"]),
    ],
)  # fmt: skip
def test_a_validation_error_names_the_place_and_the_problem_and_echoes_nothing(
    client, method, path, body, where
):
    answer = client.request(method, path, json=body)
    assert answer.status_code == 422, answer.text
    assert "s3cret" not in answer.text and "f" * 20 not in answer.text
    detail = answer.json()["detail"]
    assert where in [problem["loc"] for problem in detail]
    for problem in detail:
        assert set(problem) == {"loc", "msg", "type"} and problem["msg"]


def test_json_that_does_not_parse_is_answered_without_its_text(client):
    broken = '{"spec": "' + SECRET
    answer = client.post(f"/api/documents/{HASH}/extract", content=broken, headers=JSON)
    assert answer.status_code == 422 and "s3cret" not in answer.text
    (problem,) = answer.json()["detail"]
    assert problem["type"] == "json_invalid" and problem["loc"][0] == "body"


def test_an_invalid_body_of_a_megabyte_is_answered_in_a_few_hundred_bytes(client):
    large = {"x" * 500_000: 1, "y": "z" * 500_000}
    for method, path in (("POST", f"/api/documents/{HASH}/extract"), ("POST", "/api/runs")):
        answer = client.request(method, path, json=large)
        assert answer.status_code == 422 and len(answer.content) < 500, len(answer.content)
