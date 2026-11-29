"""Picking from the page: what is printed inside a box, and the locators that find it again.

`pick` is the other direction of `extract`. A spec author points at a word, a line, a cell or a
drawn box, and `pick` answers with the text there and with each locator a spec could use for
exactly that text: "the value after the label Total due", "row 3, column Qty of table p1t0",
"the words inside this box".

Every offer is checked before it is given. `pick` writes the field as a spec would hold it,
loads that text with `load_spec`, runs it with `extract`, and keeps the offer only when the field
is extracted from exactly the words that were picked. A locator that finds more, less, another
place or nothing is never offered. When a locator finds text that holds the picked words, or is
held by them, that text is listed as `related`: something close by that can be picked instead.
"""

import re
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any

import yaml

from janus_pdf._index import View, index_of
from janus_pdf._locate import _parent
from janus_pdf.document import Box, Layer, TableCell, Word, make_anchor
from janus_pdf.extract import extracted_from
from janus_pdf.spec import SpecError, load, value_type
from janus_pdf.values import ParseError, clean, parse

_PREFIX_WORDS = 6  # a label is tried from the first word of a line up to this many words
_LABEL_ABOVE_WORDS = 4  # a line this short, right above the picked text, may be its label
_TYPES = ("date", "integer", "decimal", "percent")  # tried when a label gives no text value
_SEPARATORS = " \t:-\u2013\u2014"


@dataclass(frozen=True, slots=True)
class Offer:
    """One locator that finds the picked text again.

    `field` is the field's body as a spec holds it, `yaml` the same on one line, and `says` the
    locator in words. `locator` names its kind: "label", "cell", "records", "section" or
    "region". `entries` gives each key of the body with its value as YAML, for an editor that
    writes the locator into a field that has other keys.
    """

    locator: str
    says: str
    field: dict[str, Any]
    yaml: str
    entries: tuple[tuple[str, str], ...]


@dataclass(frozen=True, slots=True)
class Related:
    """Text close to what was picked that a locator finds. Picking `box` selects it."""

    what: str
    text: str
    box: Box


@dataclass(frozen=True, slots=True)
class Pick:
    """What a box on a page holds. `box` is None, and there are no offers, when it holds no
    word. `boxes` has one box for each printed line of the text."""

    page: int
    box: Box | None
    boxes: tuple[Box, ...]
    text: str
    offers: tuple[Offer, ...]
    related: tuple[Related, ...]


Words = frozenset[int]  # words by their start offsets in the layer text


def _entries(body: dict[str, Any]) -> tuple[tuple[str, str], ...]:
    """Each key of a field's body with its value as it is written in a YAML flow mapping."""

    def written(value: Any) -> str:
        # Dumped inside a mapping, so text is quoted where a flow mapping needs it.
        text = yaml.safe_dump(
            {"k": value}, default_flow_style=True, width=10**9, allow_unicode=True, sort_keys=False
        ).strip()
        return text[len("{k: ") : -1]

    return tuple((key, written(value)) for key, value in body.items())


def flow(body: dict[str, Any]) -> str:
    """A field's body on one line of YAML: `{ label: Total due }`."""
    return "{ " + ", ".join(f"{key}: {value}" for key, value in _entries(body)) + " }"


def _offer(locator: str, says: str, body: dict[str, Any]) -> Offer:
    return Offer(locator, says, body, flow(body), _entries(body))


def _bound(boxes: list[Box]) -> Box:
    return Box(
        page=boxes[0].page,
        x0=min(b.x0 for b in boxes),
        y0=min(b.y0 for b in boxes),
        x1=max(b.x1 for b in boxes),
        y1=max(b.y1 for b in boxes),
    )


def _inside(view: View, page: int, box: tuple[float, float, float, float]) -> list[Word]:
    """The words of `page` whose centres are inside `box`: the rule of the `region` locator."""
    x0, y0, x1, y1 = box
    return [
        w
        for w in view.words_on(page)
        if x0 <= (w.box.x0 + w.box.x1) / 2 <= x1 and y0 <= (w.box.y0 + w.box.y1) / 2 <= y1
    ]


def _key(text: str, taken: set[str]) -> str:
    """A key for a printed header: its letters and digits, made unique."""
    base = re.sub(r"[^a-z0-9]+", "_", clean(text).casefold()).strip("_")
    if not base or not re.match(r"[a-z_]", base):
        base = f"c_{base}".rstrip("_")
    key, n = base, 2
    while key in taken:
        key, n = f"{base}_{n}", n + 1
    taken.add(key)
    return key


# What each candidate read on the most recent layer, by the spec text it was run as. A layer is
# immutable, so a candidate reads the same words whenever it is run: the next pick on the page
# does not run it again. The pair is replaced in one assignment, as the index of a layer is.
_RAN_KEPT = 2000
_RAN: tuple[Layer, dict[str, Words | None]] | None = None


def _ran_on(layer: Layer) -> dict[str, Words | None]:
    global _RAN
    last = _RAN
    if last is not None and last[0] is layer:
        return last[1]
    ran: dict[str, Words | None] = {}
    _RAN = (layer, ran)
    return ran


class _Picker:
    """One pick: the words wanted, and every candidate locator run against them."""

    def __init__(self, layer: Layer, page: int, words: list[Word]) -> None:
        self.layer = layer
        self.view = index_of(layer).view(None)
        self.page = page
        self.words = sorted(words, key=lambda w: w.start)
        self.want: Words = frozenset(w.start for w in words)
        self.offers: list[Offer] = []
        self.related: dict[Words, Related] = {}
        self._ran = _ran_on(layer)

    # --- Running a candidate ---------------------------------------------------------------------

    def run(self, body: dict[str, Any]) -> Words | None:
        """The words the field `body` is extracted from, or None when it is not extracted."""
        text = f"fields:\n  picked: {flow(body)}\n"
        if text not in self._ran:
            if len(self._ran) >= _RAN_KEPT:
                self._ran.clear()
            self._ran[text] = self._run(text)
        return self._ran[text]

    def _run(self, text: str) -> Words | None:
        try:
            spec = load(text)
        except SpecError:
            return None
        anchors = extracted_from(self.layer, spec)
        if anchors is None:
            return None
        between = self.view.index.words_between
        return frozenset(w.start for a in anchors for w in between(a.start, a.end))

    def variants(self, body: dict[str, Any], says: str) -> Iterator[tuple[dict[str, Any], str]]:
        """`body` as it is, and kept to the page picked on when the document has more pages."""
        yield body, says
        if len(self.layer.pages) > 1:
            yield {**body, "pages": self.page}, f"{says}, on page {self.page} only"

    def take(self, locator: str, body: dict[str, Any], says: str, what: str = "") -> bool:
        """Run `body`. Offer it when it reads exactly the words wanted; list what it reads as
        related when that holds them or is held by them. True when it was offered."""
        for candidate, words in self.variants(body, says):
            got = self.run(candidate)
            if got is None:
                continue
            if got == self.want:
                if all(o.field != candidate for o in self.offers):
                    self.offers.append(_offer(locator, words, candidate))
                return True
            if what and (got < self.want or got > self.want):
                self.relate(got, what)
            return False
        return False

    def relate(self, got: Words, what: str) -> None:
        """List the words `got` as related, when picking the box around them selects them."""
        if got == self.want or got in self.related:
            return
        words = [w for w in self.view.words_on(self.page) if w.start in got]
        if len(words) != len(got):
            return  # some of it is on another page
        box = _bound([w.box for w in words])
        if {
            w.start for w in _inside(self.view, self.page, (box.x0, box.y0, box.x1, box.y1))
        } != got:
            return
        place = self.view.place(words)
        text = clean(" ".join(self.view.text(s.start, s.end) for s in place))
        self.related[got] = Related(what, text, box)

    # --- The candidates --------------------------------------------------------------------------

    def text_of(self, start: int, end: int) -> str:
        return clean(self.view.text(start, end))

    def typed(self, text: str) -> Iterator[dict[str, Any]]:
        """No type, then each simple type the picked text reads as."""
        yield {}
        for name in _TYPES:
            try:
                parse(text, value_type(name))
            except (ParseError, ValueError):
                continue
            yield {"type": name}

    def label(self, name: str, picked: str) -> None:
        name = name.rstrip(_SEPARATORS).strip()
        if not name:
            return
        for extra in self.typed(picked):
            as_type = f", read as {extra['type']}" if extra else ""
            says = f"the value after the label {name!r}{as_type}"
            if self.take("label", {"label": name, **extra}, says, says) or self.run(
                {"label": name, **extra}
            ):
                return

    def labels_outside_tables(self, picked: str) -> None:
        view, first = self.view, self.words[0]
        line = view.line_at(first.start)
        if line is None:
            return
        in_line = list(view.words_between(line.start, line.end))
        # Each opening of the line, the longest first: "Total due" before "Total". An opening
        # that reaches into the picked text is a label only where a separator ends it, so a
        # picked "Customer: Tern Street Riders" has the label "Customer" and a picked
        # "14 May 2026" has none.
        for count in range(min(len(in_line) - 1, _PREFIX_WORDS), 0, -1):
            last = in_line[count - 1]
            ends = view.text(last.start, in_line[count].start)
            if last.start < first.start or ends.strip(" \t")[-1:] in (":", "-", "\u2013", "\u2014"):
                self.label(view.text(line.start, last.end), picked)
        if in_line[0].start != first.start:
            return
        # The picked text opens its line: its label may be the line to its left, or above it.
        height = first.box.y1 - first.box.y0
        middle = (first.box.y0 + first.box.y1) / 2
        lines = [ln for ln in view.lines_on(self.page) if view.cell_at(ln.start) is None]
        left = [
            ln for ln in lines if ln.box.y0 <= middle <= ln.box.y1 and ln.box.x1 <= first.box.x0
        ]
        above = [
            ln
            for ln in lines
            if 0 <= first.box.y0 - ln.box.y1 < 1.5 * height
            and min(ln.box.x1, first.box.x1) > max(ln.box.x0, first.box.x0)
            # A label over its value is short. A longer line above is a line of its own.
            and len(view.text(ln.start, ln.end).split()) <= _LABEL_ABOVE_WORDS
        ]
        for ln in (max(left, key=lambda ln: ln.box.x1, default=None), *above[-1:]):
            if ln is not None:
                self.label(view.text(ln.start, ln.end), picked)

    def cell(self, cell: TableCell, picked: str) -> None:
        view = self.view
        cells = view.by_table[cell.table_id]
        inside = frozenset(w.start for w in view.words_between(cell.start, cell.end))
        if self.want < inside:
            self.relate(inside, f"the cell it is in, in table {cell.table_id}")
        first = next(
            (c for c in cells if c.col == 0 and c.row <= cell.row < c.row + c.row_span), None
        )
        row = self.text_of(first.start, first.end) if first and first is not cell else ""
        header = cell.header_path[-1] if cell.header_path else ""
        table = cell.table_id
        if row and header:
            for extra in self.typed(picked):
                as_type = f", read as {extra['type']}" if extra else ""
                says = f"the cell under {header!r} on the row labelled {row!r}{as_type}"
                if self.take("label", {"label": row, "column": header, **extra}, says):
                    break
        if row:
            for extra in self.typed(picked):
                as_type = f", read as {extra['type']}" if extra else ""
                says = f"the first cell with text after the row label {row!r}{as_type}"
                if self.take("label", {"label": row, **extra}, says):
                    break
        if row and header:
            says = f"row {row!r}, column {header!r} of table {table}"
            self.take("cell", {"cell": {"table": table, "row": row, "column": header}}, says)
        says = f"row {cell.row}, column {cell.col} of table {table}, both counted from 0"
        self.take("cell", {"cell": {"table": table, "row": cell.row, "column": cell.col}}, says)

    def records(self, header: list[tuple[str, Words]], where: str) -> None:
        """The table under a header row, when the picked words are in that row."""
        every = frozenset().union(*(words for _, words in header))
        if not self.want <= every:
            return
        taken: set[str] = set()
        keys = {_key(text, taken): text for text, _ in header}
        base = {"header": keys}
        # A header printed again on a later page has two readings, and each is an offer: the
        # table over those pages, and the table of this page alone.
        candidates: list[tuple[dict[str, Any], str, bool]] = [
            ({"records": base}, "", False),
            (
                {"records": {**base, "continues": "header"}},
                ", over the pages that print the header again",
                True,
            ),
            (
                {"records": {**base, "continues": "rows"}},
                ", over the pages that open with its rows",
                True,
            ),
            ({"records": base, "pages": self.page}, f", on page {self.page} only", False),
        ]
        over_pages = False
        for body, tail, continues in candidates:
            got = None if over_pages and continues else self.run(body)
            if got is None:
                continue
            over_pages = over_pages or continues
            if got == self.want:
                says = f"the rows under the header of {where}{tail}"
                self.offers.append(_offer("records", says, body))
            else:
                self.relate(got, f"the header row of {where}")
            if not tail:
                return

    def header_rows(self) -> None:
        view, first = self.view, self.words[0]
        cell = view.cell_at(first.start)
        if cell is not None:
            if cell.role != "header":
                return
            row = sorted(
                (c for c in view.by_table[cell.table_id] if c.row == cell.row and c.end > c.start),
                key=lambda c: c.col,
            )
            header = [
                (
                    self.text_of(c.start, c.end),
                    frozenset(w.start for w in view.words_between(c.start, c.end)),
                )
                for c in row
            ]
            self.records(header, f"table {cell.table_id}")
            return
        # Without rules, a header is a printed row of three or more lines side by side.
        line = view.line_at(first.start)
        if line is None:
            return
        middle = (line.box.y0 + line.box.y1) / 2
        row_lines = sorted(
            (
                ln
                for ln in view.lines_on(self.page)
                if ln.box.y0 <= middle <= ln.box.y1 and view.cell_at(ln.start) is None
            ),
            key=lambda ln: ln.box.x0,
        )
        if len(row_lines) >= 3:
            header = [
                (
                    self.text_of(ln.start, ln.end),
                    frozenset(w.start for w in view.words_between(ln.start, ln.end)),
                )
                for ln in row_lines
            ]
            self.records(header, f"the printed row on page {self.page}")

    def section(self) -> None:
        view, first = self.view, self.words[0]
        before = [i for i, h in enumerate(view.headings) if h.end <= first.start]
        if not before:
            return
        at = before[-1]
        heading = view.headings[at]
        name = self.text_of(heading.start, heading.end)
        says = f"the text under the heading {name!r}"
        if self.take("section", {"section": name}, says) or self.run({"section": name}):
            return
        parent = _parent(view, view.headings, at)
        if parent:
            self.take("section", {"section": name, "under": parent}, f"{says}, under {parent!r}")

    def region(self, drawn: tuple[float, float, float, float]) -> None:
        tight = _bound([w.box for w in self.words])
        for x0, y0, x1, y1 in (
            drawn,
            (tight.x0 - 1, tight.y0 - 1, tight.x1 + 1, tight.y1 + 1),
            (tight.x0, tight.y0, tight.x1, tight.y1),
        ):
            # Rounded outwards, so a word on the edge stays inside.
            box = [_floor(x0), _floor(y0), _ceil(x1), _ceil(y1)]
            body = {"region": {"page": self.page, "box": box}}
            if self.run(body) == self.want:
                says = f"the words inside this box on page {self.page}"
                self.offers.append(_offer("region", says, body))
                return


def _floor(value: float) -> float:
    return int(value * 10 // 1) / 10


def _ceil(value: float) -> float:
    return -int(-value * 10 // 1) / 10


def pick(layer: Layer, page: int, box: tuple[float, float, float, float]) -> Pick:
    """What `layer` prints inside `box` on `page`, and every locator that finds exactly it.

    `box` is `(x0, y0, x1, y1)` in points from the top left of the page as displayed. A word is
    inside when the centre of its box is, as for the `region` locator. Offers come in the order
    a spec author would try them: `label`, `cell`, `records`, `section`, and `region` last.
    """
    x0, y0, x1, y1 = box
    drawn = (min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1))
    view = index_of(layer).view(None)
    words = _inside(view, page, drawn)
    if not words:
        return Pick(page, None, (), "", (), ())
    picker = _Picker(layer, page, words)
    place = view.place(words)
    text = clean(" ".join(view.text(s.start, s.end) for s in place))
    boxes = tuple(b for s in place for b in make_anchor(layer, s).boxes)

    cell = view.cell_at(picker.words[0].start)
    if cell is None:
        picker.labels_outside_tables(text)
    else:
        picker.cell(cell, text)
    picker.header_rows()
    picker.section()
    picker.region(drawn)
    return Pick(
        page,
        _bound(list(boxes) or [w.box for w in words]),
        boxes,
        text,
        tuple(picker.offers),
        tuple(picker.related.values()),
    )
