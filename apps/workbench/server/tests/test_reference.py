"""Reference data and rules for a run: upload, validation, `janus_pdf.compare` checks with
anchors, exports and deletion."""

import csv
import io
import json

import pytest

from conftest import EXAMPLES, INVOICE, serve
from test_runs import ORDER, SPEC, ended, start

INVOICE_REF = (EXAMPLES / "invoice" / "reference.json").read_text()


def test_single_document_reference_json_and_yaml_and_anchors(client, read, settings):
    invoice = read(client, INVOICE, "invoice.pdf")
    run = ended(client, start(client, SPEC, [invoice["id"]], "Workshop invoice")["id"])["run"]

    # Initially no reference data.
    empty = client.get(f"/api/runs/{run['id']}/reference")
    assert empty.status_code == 200
    assert empty.json()["has_reference"] is False
    assert empty.json()["counts"] == {"match": 0, "mismatch": 0, "not_extracted": 0}

    # Upload JSON reference directly for a 1-document run without specifying `document`.
    res = client.put(f"/api/runs/{run['id']}/reference", json={"reference": INVOICE_REF})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["has_reference"] is True
    assert body["counts"] == {"match": 34, "mismatch": 0, "not_extracted": 0}
    doc = body["documents"][0]
    assert doc["has_reference"] is True and doc["counts"]["match"] == 34
    total_amount = next(c for c in doc["checks"] if c["path"] == "total/amount")
    assert total_amount["status"] == "match"
    assert total_amount["expected"] == "391.20" and total_amount["actual"] == "391.20"
    assert total_amount["page"] == 1 and len(total_amount["boxes"]) >= 1
    assert (settings.data_dir / "runs" / run["id"] / "reference.json").is_file()

    # Upload YAML reference with a date, a mismatch, a casefold match, and a missing path.
    yaml_ref = (
        "number: LC-2026-0318\n"
        "date: 2026-05-14\n"
        "customer: tern street riders\n"
        "total:\n"
        "  amount: '391.25'\n"
        "  currency: GBP\n"
        "not_in_spec: 42\n"
    )
    res2 = client.put(
        f"/api/runs/{run['id']}/reference",
        json={"document": invoice["id"], "reference": yaml_ref},
    )
    assert res2.status_code == 200, res2.text
    b2 = res2.json()
    assert b2["counts"] == {"match": 3, "mismatch": 2, "not_extracted": 1}
    by_path = {c["path"]: c for c in b2["documents"][0]["checks"]}
    assert by_path["date"]["status"] == "match"
    assert by_path["customer"]["status"] == "mismatch"
    assert by_path["total/amount"]["status"] == "mismatch"
    assert by_path["not_in_spec"]["status"] == "not_extracted"
    assert by_path["not_in_spec"]["page"] is None and by_path["not_in_spec"]["boxes"] == []

    # Apply rules: tolerance on total/amount and casefold on customer.
    rules_yaml = "customer: { casefold: true }\ntotal/amount: { tolerance: 0.10 }\n"
    res3 = client.put(f"/api/runs/{run['id']}/reference", json={"rules": rules_yaml})
    assert res3.status_code == 200, res3.text
    b3 = res3.json()
    assert b3["rules_text"] == rules_yaml
    assert b3["counts"] == {"match": 5, "mismatch": 0, "not_extracted": 1}

    # Persists across server restart.
    with serve(settings) as fresh:
        reloaded = fresh.get(f"/api/runs/{run['id']}/reference").json()
        assert reloaded["counts"] == {"match": 5, "mismatch": 0, "not_extracted": 1}
        assert reloaded["rules_text"] == rules_yaml


def test_multi_document_reference_keyed_by_name_and_per_document_removal(client, read):
    invoice = read(client, INVOICE, "invoice.pdf")
    order = read(client, ORDER, "order.pdf")
    run = ended(client, start(client, SPEC, [invoice["id"], order["id"]], "Invoice spec")["id"])[
        "run"
    ]

    # Keyed by document name.
    multi = json.dumps(
        {
            "invoice.pdf": {"number": "LC-2026-0318"},
            "order.pdf": {"number": "PO-9999"},
        }
    )
    res = client.put(f"/api/runs/{run['id']}/reference", json={"reference": multi})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["counts"] == {"match": 1, "mismatch": 0, "not_extracted": 1}
    assert [d["has_reference"] for d in body["documents"]] == [True, True]

    # Remove reference for one document.
    after_one = client.delete(f"/api/runs/{run['id']}/reference/{order['id']}")
    assert after_one.status_code == 200
    assert after_one.json()["counts"] == {"match": 1, "mismatch": 0, "not_extracted": 0}
    assert [d["has_reference"] for d in after_one.json()["documents"]] == [True, False]

    # Clear all reference data.
    cleared = client.delete(f"/api/runs/{run['id']}/reference")
    assert cleared.status_code == 204
    assert client.get(f"/api/runs/{run['id']}/reference").json()["has_reference"] is False


@pytest.mark.parametrize(
    ("payload", "secret"),
    [
        ({"reference": ": [bad: yaml: SECRET_TOKEN_1"}, "SECRET_TOKEN_1"),
        ({"reference": '["SECRET_TOKEN_2"]'}, "SECRET_TOKEN_2"),
        ({"rules": "a: [SECRET_TOKEN_3"}, "SECRET_TOKEN_3"),
        ({"rules": "total: { tolerance: SECRET_TOKEN_4 }"}, "SECRET_TOKEN_4"),
        ({"rules": "total: { tolerance: -5 }"}, "-5"),
        ({"rules": "total: { casefold: SECRET_TOKEN_5 }"}, "SECRET_TOKEN_5"),
        ({"rules": "total: { SECRET_TOKEN_6: true }"}, "SECRET_TOKEN_6"),
    ],
)
def test_validation_errors_are_quiet_and_never_echo_untrusted_input(client, read, payload, secret):
    invoice = read(client, INVOICE, "invoice.pdf")
    run = ended(client, start(client, SPEC, [invoice["id"]])["id"])["run"]
    response = client.put(f"/api/runs/{run['id']}/reference", json=payload)
    assert response.status_code == 422
    assert secret not in response.text


def test_export_reference_checks_csv_and_json(client, read):
    invoice = read(client, INVOICE, "invoice.pdf")
    run = ended(client, start(client, SPEC, [invoice["id"]])["id"])["run"]
    # Include a formula-leading expected value to test CSV formula safety.
    ref = json.dumps({"number": "LC-2026-0318", "customer": "=cmd|'/C calc'!A0"})
    client.put(f"/api/runs/{run['id']}/reference", json={"reference": ref})

    as_json = client.get(f"/api/runs/{run['id']}/reference/export?format=json")
    assert as_json.status_code == 200
    assert (
        f'filename="janus-checks-{run["id"][:12]}.json"' in as_json.headers["content-disposition"]
    )
    parsed = as_json.json()
    assert parsed["counts"] == {"match": 1, "mismatch": 1, "not_extracted": 0}

    as_csv = client.get(f"/api/runs/{run['id']}/reference/export?format=csv")
    assert as_csv.status_code == 200
    assert as_csv.content.startswith(b"\xef\xbb\xbf")
    rows = list(csv.DictReader(io.StringIO(as_csv.content.decode("utf-8-sig"))))
    assert len(rows) == 2
    assert {r["path"]: r["status"] for r in rows} == {"number": "match", "customer": "mismatch"}
    assert json.loads(rows[0]["boxes"])[0][0] == 1


def test_yaml_aliases_deep_nesting_huge_ints_and_csv_formula_paths(client, read):
    invoice = read(client, INVOICE, "invoice.pdf")
    run = ended(client, start(client, SPEC, [invoice["id"]])["id"])["run"]

    # YAML alias expansion bomb is rejected quietly with 422.
    alias_bomb = (
        "a: &a [1, 1, 1, 1, 1, 1, 1, 1, 1, 1]\n"
        "b: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a, *a]\n"
        "c: [*b, *b, *b, *b, *b, *b, *b, *b, *b, *b]\n"
    )
    r_alias = client.put(f"/api/runs/{run['id']}/reference", json={"reference": alias_bomb})
    assert r_alias.status_code == 422
    assert "alias" in r_alias.json()["detail"].lower()

    # Deep nesting (600 levels) returns quiet 422 instead of 500 RecursionError.
    deep = '{"x":' + "[" * 600 + "0" + "]" * 600 + "}"
    r_deep = client.put(f"/api/runs/{run['id']}/reference", json={"reference": deep})
    assert r_deep.status_code == 422

    # 4,400-digit integer returns quiet 422 instead of 500 ValueError.
    huge_int = "x: " + "9" * 4400
    r_int = client.put(f"/api/runs/{run['id']}/reference", json={"reference": huge_int})
    assert r_int.status_code == 422
    assert "9" * 20 not in r_int.text

    # Formula-leading path is escaped in CSV export.
    r_formula = client.put(
        f"/api/runs/{run['id']}/reference",
        json={"reference": json.dumps({"=1+1": "secret"})},
    )
    assert r_formula.status_code == 200
    as_csv = client.get(f"/api/runs/{run['id']}/reference/export?format=csv")
    assert as_csv.status_code == 200
    rows = list(csv.DictReader(io.StringIO(as_csv.content.decode("utf-8-sig"))))
    assert rows[0]["path"] == "'=1+1"
