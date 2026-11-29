"""Picking from the page: the text inside a box and the locators that find exactly it."""

import importlib
from pathlib import Path

import pytest
import yaml

import janus_pdf
from janus_pdf import Layer, load_spec, pick
from janus_pdf._index import index_of

EXAMPLES = Path(__file__).parents[3] / "examples"


@pytest.fixture(scope="module")
def invoice() -> Layer:
    return janus_pdf.read(EXAMPLES / "invoice" / "document.pdf")


@pytest.fixture(scope="module")
def order() -> Layer:
    return janus_pdf.read(EXAMPLES / "purchase-order" / "document.pdf")


@pytest.fixture(scope="module")
def parts() -> Layer:
    return janus_pdf.read(EXAMPLES / "parts-list" / "document.pdf")


def box_of(layer: Layer, text: str, kind: str = "words", page: int = 1):
    """The box of the first word, line or cell on `page` that prints exactly `text`."""
    for item in getattr(layer, kind):
        if item.box.page == page and layer.text[item.start : item.end] == text:
            b = item.box
            return (b.x0, b.y0, b.x1, b.y1)
    raise AssertionError(f"no {kind} prints {text!r} on page {page}")


def said(found) -> list[str]:
    return [offer.yaml for offer in found.offers]


def test_a_value_after_a_label_is_offered_by_its_label_and_by_its_box(invoice):
    found = pick(invoice, 1, box_of(invoice, "£391.20"))
    assert found.text == "£391.20" and found.page == 1
    assert found.box is not None and found.boxes == (found.box,)
    assert said(found) == [
        "{ label: Total due }",
        "{ region: {page: 1, box: [433.9, 328.4, 468.3, 339.0]} }",
    ]
    assert found.offers[0].locator == "label"
    assert found.offers[0].says == "the value after the label 'Total due'"
    assert found.offers[0].field == {"label": "Total due"}
    assert found.offers[0].entries == (("label", "Total due"),)
    assert found.offers[1].entries == (("region", "{page: 1, box: [433.9, 328.4, 468.3, 339.0]}"),)
    assert found.offers[1].says == "the words inside this box on page 1"


def test_a_label_printed_to_the_left_as_a_line_of_its_own_is_found(invoice):
    assert said(pick(invoice, 1, box_of(invoice, "LC-2026-0318")))[0] == "{ label: Invoice No. }"
    assert said(pick(invoice, 1, box_of(invoice, "14 May 2026", "lines")))[0] == "{ label: Date }"


def test_a_word_inside_a_value_gets_no_label_but_names_the_value_it_is_part_of(invoice):
    found = pick(invoice, 1, box_of(invoice, "Street"))
    assert [offer.locator for offer in found.offers] == ["region"]
    (value,) = found.related
    assert value.what == "the value after the label 'Customer'"
    assert value.text == "Tern Street Riders"
    # Picking the related box selects that value, and then its label is offered.
    b = value.box
    again = pick(invoice, 1, (b.x0, b.y0, b.x1, b.y1))
    assert again.text == "Tern Street Riders" and said(again)[0] == "{ label: Customer }"


def test_a_whole_line_with_its_label_names_the_value_inside_it(invoice):
    found = pick(invoice, 1, box_of(invoice, "Customer: Tern Street Riders", "lines"))
    assert [offer.locator for offer in found.offers] == ["region"]
    assert [(r.what, r.text) for r in found.related] == [
        ("the value after the label 'Customer'", "Tern Street Riders")
    ]
    # A value that only looks like label and value has no label inside it.
    assert pick(invoice, 1, box_of(invoice, "14 May 2026", "lines")).related == ()


def test_a_cell_is_offered_by_row_and_column_in_names_and_in_numbers(order):
    found = pick(order, 1, box_of(order, "2", "cells"))
    assert said(found) == [
        "{ label: SV-FIT, column: Qty }",
        "{ cell: {table: p1t0, row: SV-FIT, column: Qty} }",
        "{ cell: {table: p1t0, row: 5, column: 2} }",
        "{ region: {page: 1, box: [296.0, 250.0, 341.0, 266.0]} }",
    ]
    assert [offer.says for offer in found.offers[:3]] == [
        "the cell under 'Qty' on the row labelled 'SV-FIT'",
        "row 'SV-FIT', column 'Qty' of table p1t0",
        "row 5, column 2 of table p1t0, both counted from 0",
    ]


def test_a_word_in_a_cell_names_the_cell(order):
    found = pick(order, 1, box_of(order, "vent"))
    assert [offer.locator for offer in found.offers] == ["region"]
    assert [(r.what, r.text) for r in found.related] == [
        ("the cell it is in, in table p1t0", "Roof vent opener")
    ]


def test_a_header_cell_names_its_row_and_the_row_offers_the_records(order):
    cell = pick(order, 1, box_of(order, "Qty", "cells"))
    (row,) = cell.related
    assert row.what == "the header row of table p1t0"
    assert row.text == "Code Description Qty Unit price Amount"
    b = row.box
    found = pick(order, 1, (b.x0, b.y0, b.x1, b.y1))
    records = next(offer for offer in found.offers if offer.locator == "records")
    assert records.says == "the rows under the header of table p1t0"
    assert records.field == {
        "records": {
            "header": {
                "code": "Code",
                "description": "Description",
                "qty": "Qty",
                "unit_price": "Unit price",
                "amount": "Amount",
            }
        }
    }


def test_a_table_over_pages_is_offered_with_the_key_that_makes_it_whole(parts):
    cell = pick(parts, 1, box_of(parts, "Qty", "cells"))
    b = cell.related[0].box
    found = pick(parts, 1, (b.x0, b.y0, b.x1, b.y1))
    whole, alone = [offer for offer in found.offers if offer.locator == "records"]
    assert whole.field["records"]["continues"] == "header" and "pages" not in whole.field
    # A header with a comma is quoted, in the whole and in each entry.
    assert "weight_g: 'Weight, g'" in whole.yaml and whole.entries[0][0] == "records"
    assert alone.entries[1] == ("pages", "1")
    assert whole.field["records"]["header"]["weight_g"] == "Weight, g"
    assert whole.says == (
        "the rows under the header of table p1t0, over the pages that print the header again"
    )
    assert alone.field["pages"] == 1 and "continues" not in alone.field["records"]
    assert alone.says == "the rows under the header of table p1t0, on page 1 only"


def test_a_pick_on_a_later_page_names_that_page(parts):
    found = pick(parts, 2, box_of(parts, "BR-1040", "cells", page=2))
    assert found.page == 2 and found.box is not None and found.box.page == 2
    assert said(found) == [
        "{ cell: {table: p2t0, row: 1, column: 0} }",
        "{ region: {page: 2, box: [56.0, 76.0, 136.0, 92.0]} }",
    ]
    # A drawn box around a value on page 1: its label is printed once, so no page is named.
    issued = pick(parts, 1, (88, 103, 160, 115))
    assert issued.text == "2 February 2026" and said(issued)[0] == "{ label: Issued }"


def test_a_drawn_box_gives_the_words_whose_centres_it_holds(invoice):
    found = pick(invoice, 1, (380, 300, 545, 342))
    assert found.text == "Subtotal £326.00 VAT (20%) £65.20 Total due: £391.20"
    assert len(found.boxes) == 5
    assert said(found) == ["{ region: {page: 1, box: [380.0, 300.0, 545.0, 342.0]} }"]
    # The corners may come in any order.
    assert pick(invoice, 1, (545, 342, 380, 300)).text == found.text


def test_a_box_that_holds_no_word_offers_nothing(invoice):
    found = pick(invoice, 1, (10, 400, 40, 420))
    assert found.box is None and found.text == "" and found.offers == () and found.related == ()
    assert pick(invoice, 7, (0, 0, 600, 800)).box is None


@pytest.mark.parametrize("name", ["invoice", "purchase-order", "parts-list"])
def test_every_offer_for_every_word_line_and_cell_reads_exactly_what_was_picked(name):
    """The rule of `pick`, checked from outside it: each offer, written into a spec and run, is
    extracted from the picked words and no others."""
    layer = janus_pdf.read(EXAMPLES / name / "document.pdf")
    index = index_of(layer)
    things = [*layer.lines, *layer.cells, *layer.words[::7]]
    offers = 0
    for thing in [t for t in things if t.box.page == 1 and t.end > t.start]:
        b = thing.box
        found = pick(layer, 1, (b.x0, b.y0, b.x1, b.y1))
        want = {
            w.start
            for w in index.page_words[1]
            if b.x0 <= (w.box.x0 + w.box.x1) / 2 <= b.x1
            and b.y0 <= (w.box.y0 + w.box.y1) / 2 <= b.y1
        }
        assert found.offers, "a region is always offered"
        assert found.offers[-1].locator == "region"
        for offer in found.offers:
            spec = load_spec(f"fields:\n  picked: {offer.yaml}\n")
            result = janus_pdf.extract(layer, spec).fields[0]
            assert result.status == "extracted", (found.text, offer.yaml, result.message)
            got = {w.start for a in result.anchors for w in index.words_between(a.start, a.end)}
            assert got == want, (found.text, offer.yaml)
            assert load_spec({"fields": {"picked": offer.field}}).hash == spec.hash
            offers += 1
    assert offers > len(things) / 2


# --- What a pick costs ---------------------------------------------------------------------------


def dense() -> Layer:
    """One page of 400 short words in 20 rows of 20, with no rules."""
    import pymupdf

    doc = pymupdf.open()
    page = doc.new_page(width=1000, height=500)
    for y in range(20):
        for x in range(20):
            page.insert_text((x * 49 + 1, y * 19 + 12), f"w{y * 20 + x}", fontsize=7)
    data = doc.tobytes()
    doc.close()
    return janus_pdf.read(data)


def test_a_pick_on_a_dense_page_builds_no_result_for_the_cells_under_its_row(monkeypatch):
    extract = importlib.import_module("janus_pdf.extract")
    layer = dense()
    anchors, located = [], []
    make_anchor, locate_records = extract.make_anchor, extract.locate_records

    def counting_anchor(layer, span):
        anchors.append(span)
        return make_anchor(layer, span)

    def counting_records(view, loc):
        located.append(loc)
        return locate_records(view, loc)

    monkeypatch.setattr(extract, "make_anchor", counting_anchor)
    monkeypatch.setattr(extract, "locate_records", counting_records)
    b = layer.words[0].box
    found = pick(layer, 1, (b.x0, b.y0, b.x1, b.y1))
    assert found.text == "w0" and said(found)[-1].startswith("{ region:")
    # The row is a header of 20 columns over 19 rows. Its 380 cells are checked, not built.
    assert [r.what for r in found.related] == ["the header row of the printed row on page 1"]
    assert len(located) == 1 and len(anchors) < 20
    # Another word of the same row asks for the same table. It is not read a second time.
    b = layer.words[5].box
    again = pick(layer, 1, (b.x0, b.y0, b.x1, b.y1))
    assert [r.what for r in again.related] == ["the header row of the printed row on page 1"]
    assert len(located) == 1


@pytest.mark.parametrize("example", ["invoice", "purchase-order", "parts-list"])
def test_the_check_a_pick_runs_decides_as_extract_does(example):
    from janus_pdf.extract import extract, extracted_from

    layer = janus_pdf.read(EXAMPLES / example / "document.pdf")
    spec = load_spec(EXAMPLES / example / "spec.yaml")
    raw = yaml.safe_load((EXAMPLES / example / "spec.yaml").read_text())
    bodies = dict(raw["fields"])
    # Each field of the example alone, and each records field with a column no cell reads as.
    for body in list(bodies.values()):
        if isinstance(body, dict) and "records" in body:
            key = next(iter(body["records"]["header"]))
            bodies[f"broken-{len(bodies)}"] = {**body, "columns": {key: "date"}}
    assert any(isinstance(f.locator, janus_pdf.spec.Records) for f in spec.fields)
    for body in bodies.values():
        if not isinstance(body, dict) or not set(body) & {"label", "cell", "records", "section"}:
            continue  # a group of fields
        one = load_spec({"fields": {"picked": body}})
        full = extract(layer, one).fields[0]
        quick = extracted_from(layer, one)
        assert (quick is not None) == (full.status == "extracted"), body
        if quick is not None:
            assert quick == full.anchors
