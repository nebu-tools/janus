"""Every malformed spec fails as it loads, with a SpecError naming the field and the key."""

import copy

import pytest

from janus_pdf import SpecError, load_spec

# A valid field for each locator, using every key it takes.
VALID = {
    "label": {"label": "Total", "column": "Site A", "type": "decimal", "pages": 1},
    "cell": {"cell": {"table": 1, "row": 0, "column": "Qty"}, "type": "integer", "pages": "1-2"},
    "records": {
        "records": {
            "header": {"qty": "Qty", "d": "Description"},
            "stop": "Total",
            "skip": ["Carried forward"],
            "continues": "header",
            "filled": {"first": "qty"},
        },
        "columns": {"qty": "integer"},
        "pages": 2,
    },
    "section": {"section": "Findings", "under": "North", "pages": 1},
    "region": {"region": {"page": 1, "box": [0, 0, 10, 10]}, "type": "text", "pages": 1},
    "typed": {
        "label": "Date",
        "type": {
            "kind": "date",
            "numbers": "1,234.56",
            "formats": "D MMMM YYYY",
            "locale": "en",
            "currency": "EUR",
            "pick": "amount",
            "absent": ["n/a"],
            "bounds": "share",
        },
    },
}

# A value of the wrong kind for each key: (path of keys, value, key as the message names it).
WRONG = [
    ("label", ("label",), 123, "label"),
    ("label", ("label",), [], "label"),
    ("label", ("column",), 5, "column"),
    ("label", ("type",), 5, "type"),
    ("label", ("pages",), [1], "pages"),
    ("label", ("pages",), 0, "pages"),
    ("cell", ("cell",), 3, "cell"),
    ("cell", ("cell", "table"), [1], "cell.table"),
    ("cell", ("cell", "table"), "table one", "cell.table"),
    ("cell", ("cell", "table"), 0, "cell.table"),
    ("cell", ("cell", "row"), 1.5, "cell.row"),
    ("cell", ("cell", "row"), -1, "cell.row"),
    ("cell", ("cell", "column"), True, "cell.column"),
    ("cell", ("type",), [], "type"),
    ("cell", ("pages",), {}, "pages"),
    ("records", ("records",), "Qty", "records"),
    ("records", ("records", "header"), ["Qty"], "records.header"),
    ("records", ("records", "header"), {}, "records.header"),
    ("records", ("records", "header", "qty"), 7, "records.header.qty"),
    ("records", ("records", "stop"), 5, "records.stop"),
    ("records", ("records", "skip"), 5, "records.skip"),
    ("records", ("records", "continues"), True, "records.continues"),
    ("records", ("records", "filled"), 5, "records.filled"),
    ("records", ("records", "filled", "first"), 5, "records.filled.first"),
    ("records", ("columns",), ["integer"], "columns"),
    ("records", ("columns", "qty"), 5, "columns.qty"),
    ("records", ("pages",), 2.5, "pages"),
    ("section", ("section",), {"a": 1}, "section"),
    ("section", ("under",), 9, "under"),
    ("section", ("pages",), "two", "pages"),
    ("region", ("region",), [1, 2], "region"),
    ("region", ("region", "page"), "two", "region.page"),
    ("region", ("region", "page"), 0, "region.page"),
    ("region", ("region", "box"), "0 0 10 10", "region.box"),
    ("region", ("region", "box"), [0, 0, 10], "region.box"),
    ("region", ("region", "box"), [0, 0, "10", 10], "region.box"),
    ("region", ("type",), True, "type"),
    ("region", ("pages",), None, "pages"),
    ("typed", ("label",), {"x": 1}, "label"),
    ("typed", ("type",), 1.5, "type"),
    ("typed", ("type", "kind"), 5, "type.kind"),
    ("typed", ("type", "numbers"), 1234.56, "type.numbers"),
    ("typed", ("type", "formats"), 5, "type.formats"),
    ("typed", ("type", "locale"), ["en"], "type.locale"),
    ("typed", ("type", "currency"), 978, "type.currency"),
    ("typed", ("type", "pick"), 1, "type.pick"),
    ("typed", ("type", "absent"), "n/a", "type.absent"),
    ("typed", ("type", "bounds"), "all", "type.bounds"),
]


def _with(body, keys, value):
    body = copy.deepcopy(body)
    node = body
    for key in keys[:-1]:
        node = node[key]
    node[keys[-1]] = value
    return body


def test_the_valid_fields_load():
    valid = {k: v for k, v in VALID.items() if k != "typed"}
    assert len(load_spec({"fields": valid}).fields) == 5


def test_every_key_of_every_locator_is_covered():
    def keys(node, prefix=()):
        for k, v in node.items():
            yield (*prefix, k)
            if isinstance(v, dict) and k not in ("header", "columns"):
                yield from keys(v, (*prefix, k))

    covered = {(locator, keys) for locator, keys, _, _ in WRONG}
    for locator, body in VALID.items():
        for path in keys(body):
            assert (locator, path) in covered, (locator, path)


@pytest.mark.parametrize(("locator", "keys", "value", "named"), WRONG)
def test_a_wrong_value_names_the_field_and_the_key(locator, keys, value, named):
    body = _with(VALID[locator], keys, value)
    with pytest.raises(SpecError) as info:
        load_spec({"fields": {"x": body}})
    message = str(info.value)
    assert message.startswith("x: ")
    assert named in message, message


@pytest.mark.parametrize(
    ("body", "message"),
    [
        ({"cell": 3}, "bad: cell: expected a mapping with table, row and column, not 3"),
        ({"fields": None}, "bad: fields: no value given"),
        ({"label": 123}, "bad: label: expected a label or a list of labels, not 123"),
        ({"label": "X", "colum": "Y"}, "bad: unknown key colum"),
        ({"cell": {"table": 1, "row": 0}}, "bad: cell needs column"),
        ({"region": {"page": 1, "box": [0, 0, 1]}}, "bad: region.box: expected four numbers"),
        ({"label": "X", "type": {"kind": "date", "lokale": "de"}}, "bad: unknown key type.lokale"),
        ({"label": "X", "pages": "3-1"}, "bad: pages: '3-1' is not a range of pages from 1"),
        ({"label": "X", "type": "percent all"}, "bad: type: cannot read 'all'"),
        (
            {"label": "X", "type": {"kind": "integer", "bounds": "any"}},
            "bad: type: bounds goes with percent",
        ),
    ],
)
def test_malformed_specs(body, message):
    with pytest.raises(SpecError) as info:
        load_spec({"fields": {"bad": body}})
    assert str(info.value).startswith(message), str(info.value)


@pytest.mark.parametrize(
    ("source", "message"),
    [
        (None, "the spec: expected a mapping, not null"),
        ({"name": 5, "fields": {"x": {"label": "X"}}}, "the spec: name: expected text, not 5"),
        ({"fields": []}, "the spec: fields: expected a mapping of fields"),
        ("fields: [", "the spec is not YAML or JSON"),
        ({"fields": {"g": {"fields": {"x": {"label": 1}}}}}, "g/x: label: expected"),
    ],
)
def test_malformed_spec_documents(source, message):
    with pytest.raises(SpecError) as info:
        load_spec(source)
    assert str(info.value).startswith(message), str(info.value)


EMPTY = "is empty once spaces and a trailing colon are dropped, so it would match no printed text"


@pytest.mark.parametrize("text", [":", " : ", "::", "   "])
@pytest.mark.parametrize(
    ("body", "key"),
    [
        (lambda t: {"label": t}, "label"),
        (lambda t: {"label": ["Total", t]}, "label"),
        (lambda t: {"label": "Total", "column": t}, "column"),
        (lambda t: {"section": t}, "section"),
        (lambda t: {"section": "Findings", "under": t}, "under"),
        (lambda t: {"cell": {"table": 1, "row": t, "column": 0}}, "cell.row"),
        (lambda t: {"cell": {"table": 1, "row": 0, "column": t}}, "cell.column"),
        (lambda t: {"records": {"header": {"a": t}}}, "records.header.a"),
        (lambda t: {"records": {"header": {"a": "A"}, "stop": [t]}}, "records.stop"),
        (lambda t: {"records": {"header": {"a": "A"}, "skip": t}}, "records.skip"),
    ],
)
def test_text_that_normalises_to_nothing_is_refused_by_name(body, key, text):
    with pytest.raises(SpecError) as info:
        load_spec({"fields": {"x": body(text)}})
    assert str(info.value).startswith(f"x: {key}"), str(info.value)
    assert EMPTY in str(info.value)


@pytest.mark.parametrize(
    ("header", "message"),
    [
        ({"a": "Qty", "b": "qty:"}, "x: records.header: a and b both name 'qty:'"),
        ({"a/b": "Qty"}, "x: records.header: keys are letters, digits, _ and -, not 'a/b'"),
    ],
)
def test_records_headers_name_one_column_each(header, message):
    with pytest.raises(SpecError) as info:
        load_spec({"fields": {"x": {"records": {"header": header}}}})
    assert str(info.value) == message


def test_continues_takes_header_rows_or_none():
    for form in ("header", "rows", "none"):
        load_spec({"fields": {"x": {"records": {"header": {"a": "A"}, "continues": form}}}})
    with pytest.raises(SpecError, match=r"records\.continues: expected header, rows or none"):
        load_spec({"fields": {"x": {"records": {"header": {"a": "A"}, "continues": "never"}}}})


SPEC_TEXT = """\
name: Supplier invoice
fields:
  number: { label: "Invoice No." }
  total:
    label: Total due
    typ: money GBP
  lines:
    records:
      header: { qty: Qty }
      continues: never
  group:
    fields:
      inner: { label: X, type: nonsense }
"""


def test_a_spec_error_carries_the_line_of_the_key_it_names():
    with pytest.raises(SpecError, match="total: unknown key typ") as caught:
        load_spec(SPEC_TEXT)
    assert caught.value.line == 6
    with pytest.raises(SpecError, match=r"lines: records\.continues") as caught:
        load_spec(SPEC_TEXT.replace("typ:", "type:"))
    assert caught.value.line == 10


def test_spec_error_lines_for_a_group_broken_yaml_and_a_mapping():
    text = SPEC_TEXT.replace("typ:", "type:").replace("never", "header")
    with pytest.raises(SpecError, match="group/inner") as caught:
        load_spec(text)
    assert caught.value.line == 13
    with pytest.raises(SpecError, match="not YAML") as caught:
        load_spec("fields:\n  a: { label: A }\n  b: { label: [ }\n")
    assert caught.value.line == 3
    with pytest.raises(SpecError) as caught:
        load_spec({"fields": {"a": {"labl": "A"}}})
    assert caught.value.line is None
    with pytest.raises(SpecError, match="no fields") as caught:
        load_spec("name: Empty\nfields: {}\n")
    assert caught.value.line is None


@pytest.mark.parametrize(
    ("text", "line"),
    [
        ("\tname: x\nfields:\n  a: { label: A }\n", 1),  # the first line
        ("fields:\n  a: { label: A }\n  b: { label: [ }", 3),  # the last line
        ("fields:\n  a: { label: A }\n  b: { label: [ }\n", 3),
        ("fields:\n  a: { label: A }\n  b: [", 3),  # the end of the text
        ("fields:\n  a: { label: A }\n  b: [\n", 3),
        ("fields:\n  a: { label: A }\n  b: [\n\n\n", 3),  # blank lines after it
        ("fields:\n  a: { label: A }\n  b: { label: 'B }\n", 3),  # a quote left open
        ("fields: [", 1),
    ],
)
def test_broken_yaml_names_a_line_that_the_text_has(text, line):
    with pytest.raises(SpecError, match="not YAML") as caught:
        load_spec(text)
    assert caught.value.line == line
    assert line <= len(text.rstrip().split("\n"))
    # The column is in that line, or one past its end.
    column = caught.value.column
    assert column is not None and 1 <= column <= len(text.rstrip().split("\n")[line - 1]) + 1
    # The message is one line and gives no line number of its own.
    assert "\n" not in str(caught.value) and "line " not in str(caught.value)


def test_an_error_at_the_end_of_the_text_says_so_in_plain_words():
    with pytest.raises(SpecError) as caught:
        load_spec("fields: [\n")
    assert str(caught.value) == (
        "the spec is not YAML or JSON: while parsing a flow node, expected the node content, "
        "but found the end of the text"
    )
