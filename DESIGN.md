# Janus design

Janus reads PDFs and extracts typed values with evidence. Each value comes with the place where it
is printed, so a person or a program can check it against the page. Janus has three parts:

- `janus-pdf`, a Python library with no web framework. Other programs, Kittum among them, import
  it.
- `janus`, a command-line program in the same package.
- The workbench, a small web app on top of the library. It writes specs and shows evidence.

The core is deterministic. A language model, a vision model or Docling can propose a value for a
field that the deterministic layer cannot find. Janus accepts a proposal only when it finds the
proposed text on the page and that text parses to the proposed value.

```mermaid
flowchart LR
    PDF --> R[read] --> L[Layer]
    S[Spec] --> X[extract]
    L --> X
    P[Proposer, optional] -.-> X
    X --> E[Extraction: values, statuses, anchors]
    E --> C[compare]
    Ref[Reference data and rules] --> C
    L --> I[inspect]
```

## Package layout

```text
packages/janus/                 distribution janus-pdf, import name janus_pdf
  src/janus_pdf/
    __init__.py                 the public interface below, and nothing else
    document/                   PDF to Layer: the document model, engines, anchors
      model.py                  Layer, Page, Word, Line, Table, TableCell, Box, Anchor
      engines.py                PyMuPDFParser, PdfiumParser
      layout.py                 words to lines, blocks and reading order
      tables.py                 ruled-table detection and cell text
      triage.py                 which pages have usable text (pdf-inspector, optional)
      docling.py                DoclingParser (optional extra)
      ocr.py                    OcrMyPdfParser (needs the ocrmypdf command)
      anchors.py, quotes.py     anchors, quote search, re-anchoring
      render.py                 page images that boxes fit over
    values.py                   value types and strict parsing
    spec.py                     the spec format: load and validate
    _index.py                   per-layer index: label matching, headings, suggestions
    _locate.py                  the five locators, records included
    extract.py                  the extracted rule, the proposer seam, extract()
    compare.py                  the comparator
    inspect.py                  the inspect view, as data
    pick.py                     what a box on a page holds, and the locators that find it again
    output.py                   text and JSON output for the CLI
    cli.py                      janus inspect | extract | compare
    canonical.py                RFC 8785 canonical JSON for hashes
  tests/                        fixtures/make_fixtures.py builds the test PDFs
  scripts/benchmark.py          timings on a generated 100-page document
apps/workbench/
  server/                       distribution janus-workbench: the API, and the built client
    src/janus_workbench/
      app.py                    the endpoints; each answers from one janus_pdf function
      store.py                  documents, layers, specs and runs as files named by hash
      reading.py, jobs.py       reading in worker processes, with a deadline
      runs.py                   working through runs; comparing two; writing one out
      reference.py              reference data and rules for a run, through `janus_pdf.compare`
      fields.py                 an extraction as the API gives it
      work.py                   what a worker process runs
      settings.py, cli.py       limits from the environment; janus-workbench serve | openapi
  web/                          the React client
    src/api/                    API types generated from the server's OpenAPI document
    src/lib/                    state logic without React: live runs, page windowing, routes,
                                drafts, writing a locator into a spec's text
    src/ui/                     the page view with boxes, the page scroller, the editor
    src/screens/                Documents, Inspect, SpecEditor, Runs, Run, Compare, and the
                                locate panel that Inspect and the spec editor share
    e2e/                        Playwright tests against the real server
examples/                       three invented PDFs, each with a spec and reference data
  make_examples.py              builds the PDFs and their reference data from the same values
  fonts/                        Liberation Sans, so the PDFs are the same on any machine
  check_readme.py               runs the commands a README shows and compares their output
  test_check_readme.py          the checker's tests
assets/branding/                the logo
```

The workbench depends on `janus-pdf` only, and `janus-pdf` never imports the workbench.

The library depends on pydantic, PyMuPDF, pypdfium2, rapidfuzz and PyYAML. Docling,
pdf-inspector and OCR are optional. Janus never imports Kittum.

## Public interface

```python
import janus_pdf

layer = janus_pdf.read(path_or_bytes, parser=janus_pdf.PyMuPDFParser())  # open
view = janus_pdf.inspect(layer, page=None, find=None, rows=3)              # inspect
spec = janus_pdf.load_spec(path_or_text_or_dict)                           # raises SpecError
ex = janus_pdf.extract(layer, spec, proposer=None)                         # extract
checks = janus_pdf.compare(ex, reference, rules={})                        # compare
found = janus_pdf.pick(layer, page=1, box=(430, 325, 470, 340))            # pick
```

- `read` returns a `Layer`. A layer is immutable and content-addressed: its `id` is a hash of
  the PDF's hash, the parser's recipe and everything the parser read. The same PDF and the same
  parser always give the same layer, and two files that read alike, or one file read by two
  recipes, never share an id. Anchors, extractions and inspections name their layer by this id.
- `read` refuses a file it cannot read completely, with an `UnreadablePdf`: `NotAPdf` for bytes
  that are not a PDF or will not open, `EncryptedPdf` for a PDF that needs a password, and
  `EmptyPdf` for a PDF with no pages. A PDF encrypted only against editing opens without a
  password and reads normally.
- `inspect` returns an `Inspection`: pages, tables with their first rows, headings, and every
  place a phrase is printed. It tells a spec author what each locator will see.
- `extract` returns an `Extraction`. `ex.data` is the nested output: a field that is not
  extracted is `None`. `ex.fields` holds one `FieldResult` per field, with its status, value,
  type, printed text, anchors, method, message, candidates and suggestions. `ex.result(path)`
  returns one result. A value printed in one run of words has one anchor; a value whose words
  have other words between them, such as a description wrapped under a quantity, has one
  anchor for each run.
- `compare` returns a list of `Check`. Each check has a path, a status, the expected and actual
  values, a message and an anchor.
- `janus_pdf.resolve(anchor, layer)` finds an anchor again in another layer of the same document.
  `janus_pdf.render_png(pdf, page, scale)` renders a page image; boxes times `scale` fit over it.
- `janus_pdf.page_count(pdf)` gives the number of pages without reading them, so a caller can
  refuse a long file first.
- `PyMuPDFParser(cache=directory)` writes each page into the directory as it is read. A read
  that was stopped starts again at the first page not yet written, and the layer is the same as
  one read in a single pass. A page's file is named by the SHA-256 of the document's SHA-256 and
  the parser's recipe, so it is never taken for other bytes or another recipe. Each file is
  written under a name of its own and then moved into place, so two processes that write the
  same page leave one whole file. A file that is not a whole page is read again and written
  over. A writer that is killed in the middle of a write leaves the file it was writing, a
  `.part` file named by the same key. The next writer of that key deletes its `.part` files that
  are older than ten minutes; a younger one may belong to a writer still at work. The parser
  deletes nothing else; removing the directory is the caller's job.
- `pick` returns a `Pick`: the text of the words whose centres lie inside a box on a page,
  their boxes, and an `Offer` for each locator that finds exactly those words again. See
  "Picking from the page" below.
- A `SpecError` has a `line`, counted from 1, when the spec was given as text and the error
  belongs to one line. An editor marks the error there. The line is always a line of the text
  that holds something. The YAML parser reports an error at the end of the text, such as a
  bracket left open, at a place after the last line break; `SpecError` gives the last line that
  is not blank. The message is one line and names no line of its own, so the two cannot differ.
- An `Inspection` gives each page's size in points and each heading's box, so that a caller can
  lay pages out before any image loads and draw headings on them.

The library writes no files except into a page cache it is given. It starts no threads and keeps
no global state, except caches of the most recent layer's lookups and index. Each cache is one
immutable value replaced in a single assignment, so threads that read different layers at worst
rebuild it. It needs no reference data and no server.

## The document model

A `Layer` holds the whole document as one string, `text`, and typed views into that string:

- `pages`, `words`, `lines`, `blocks`, `tables` and `cells`. Each has `start` and `end` offsets
  into `text`, and words, lines and cells also have boxes in PDF points. Boxes are on the page
  as displayed, after its `/Rotate`, measured from the top-left corner, so they lie over the
  image `render_png` draws. `Page.width` and `Page.height` are the displayed size. Words read in
  the direction the text runs, which `Page.frame` gives as the turn from the displayed page.
- Separators in `text` show the structure: a space between words, `\n` between lines, `\n\n`
  between blocks, `\t` between cells, `\n` between table rows and `\n\f\n` between pages.
- A `Line` has `size`, the largest font size on the line in points, and `bold`, which is true when
  every word on the line is bold. Janus finds headings with these two values. Box heights do not
  track font size closely enough.
- A `TableCell` has its row, column, spans, a `role` and `header_path`: the header cells above
  it, from the top. Nested headers give paths like `("Site B", "n = 355")`. The role is `title`,
  `header` or `body`. A title is a leading row whose one cell spans the whole table, such as
  "Purchase order PO-7731" over the column headers; it heads no column. The header starts at the
  first row after any titles. So `cell`, `label` with `column`, and `records` all see the same
  header row.

### Table cells

In a fully ruled table the rules decide the cells. PyMuPDF's `find_tables` gives the cell boxes
the rules enclose, and Janus takes the grid from them, merged cells included; the words only fill
the cells. A ruled table with a caption is still read from its rules.

A three-rule table, found from its "Table N" caption and the rules under it, gets its grid from
its words. Columns are the x-ranges that most rows leave empty, and each boundary sits where the
fewest words reach into that range. In the body every word belongs to the column under its
centre, so a row label wider than its column, like "Taxa per sample, mean (SD)", stays one cell
beside its value. A header phrase spans the columns it crosses up to the column where the next
phrase in its row starts.

An `Anchor` points at a stretch of text. It holds the offsets, a quote with context, one box per
printed line, the table cells, the document hash and the layer id. `resolve` re-finds the quote in
a new layer by exact match, then by context, then by a fuzzy match of at least 90 for quotes of
20 characters or more. It reports `exact`, `candidate`, `ambiguous` or `unresolved`.

### Engines

An engine turns one PDF page into words, boxes, font sizes and ruled tables. The layout code
turns those into lines, blocks and reading order. The engines are:

| Engine           | Use                                     | Font sizes                   | Tables           |
| ---------------- | --------------------------------------- | ---------------------------- | ---------------- |
| `PyMuPDFParser`  | Default for documents with a text layer | Yes                          | Ruled tables     |
| `PdfiumParser`   | Second opinion; about twice as fast     | Yes                          | No               |
| `DoclingParser`  | Tables without rules, complex layouts   | From PyMuPDF                 | Docling's tables |
| `OcrMyPdfParser` | Scanned pages                           | From PyMuPDF on the OCR text | Ruled tables     |

Docling and OCR plug in at the page level. `DoclingParser` keeps PyMuPDF's words and replaces
the tables with Docling's table regions and grids. `OcrMyPdfParser` runs `ocrmypdf` to add a text
layer and then reads the result with PyMuPDF. `triage` decides per page whether the text layer is
usable. A parser's recipe records its name, version, settings and model weights hash, so layers
from different engines never share a hash.

PyMuPDF gives each span's size and flags. PDFium gives each character's `Tf` size, which Janus
scales by the character's text matrix, because many producers set `Tf 1` and scale with the
matrix. Bold comes from the font weight, the ForceBold flag or the font name, in that order, as
PyMuPDF decides it. On the test report and on a 10-page article the two engines agree on
every heading's size and weight.

`ASSEMBLY_VERSION` names the layout algorithm and is part of every recipe. Bump it when layout
output changes. The current version, `janus.layout.v4`, gives boxes on the page as displayed and
cell roles; `layout.v3` added font size and weight to lines. `TABLES_VERSION` names the table
grid rules the same way. Layer ids change with either. The recipe also names what triage ran: with the `triage` extra it records
the pdf-inspector version, and without it only the PyMuPDF check, so the two never share a hash.

## The spec format

A spec is YAML or JSON. It names fields, says where each field is printed, and says what type
each value has. A person can read and write it by hand.

```yaml
name: Supplier invoice
fields:
  number: { label: Invoice number }
  issued: { label: Invoice date, type: date }
  due: { label: Due date, type: date DD/MM/YYYY }
  total: { label: Amount due, type: "money EUR 1.234,56" }
  shipping:
    fields:
      method: { label: Ship via }
      weight: { label: Gross weight, type: decimal }
  items:
    records:
      header: { code: Code, qty: Qty, amount: Amount }
      stop: [Subtotal]
    columns: { qty: integer, amount: "money EUR 1.234,56" }
  terms: { section: Payment terms, under: Conditions }
  stamp: { region: { page: 1, box: [400, 40, 560, 90] } }
  rate_b: { cell: { table: p2t0, row: 4, column: 2 }, type: percent }
```

Quote a type that contains a comma inside `{…}`, because YAML splits a flow mapping at commas.
A group holds its own `fields:`, and its fields get paths like `shipping/method`. Record cells
have paths like `items/2/qty`.

The spec is checked when it loads, against a pydantic model of every key, so a malformed spec
cannot reach a locator. Every failure is a `SpecError` that names the field and the key:
`items: records.header: expected a mapping of keys to printed headers, not ['Qty']`. It is raised
for an unknown key, a field with no locator or two, a value of the wrong kind for any key
(`cell: 3`, `fields: null`, `label: 123`), a bad type, and a spec that contradicts itself, such
as a `region` page or a numbered `cell` table outside the field's `pages`, or a `filled` key that
is not one of the header's keys. Text the spec compares with the page (`label`, `column`,
`section`, `under`, a `cell` row or column name, a `records` header, `stop:` and `skip:`) must
keep some text once it is normalised as the page is, so `label: ":"` fails as it loads:
`x: label: ":" is empty once spaces and a trailing colon are dropped, so it would match no printed
text`. Two headers of one table may not normalise to the same text, and a header key is letters,
digits, `_` and `-`, so it can stand in a path.

### Locators

Each field has exactly one locator:

- `label: Text` reads the value printed after a label. `label: [Text, Other text]` accepts several
  names. In a table, add `column: Header` to read the cell in that column on the label's row. The
  column must equal one of the headers in the cell's header path.
- `cell: {table, row, column}` reads one cell. `table` is a table ID from `inspect` or a number
  counting the tables on the field's pages from 1. `row` is a row number or a row label, and
  `column` a column number or a header. A merged cell is read where it covers the row and the
  column; an empty cell is `missing` with "is empty".
- `records: {header, stop, skip, continues, filled}` reads a table as a list of objects. See "Records" below.
- `section: Heading` reads the text under a heading up to the next heading of the same or higher
  rank, or to the end of the field's pages. When text goes on past the field's last page before
  the next such heading, the value is extracted with a note that the section may go on there.
  When the section runs over a page break, its running heads and feet are left out and listed in
  a note; a section on one page keeps every line. `under: Parent` picks one heading when the document uses the same heading twice. When the
  same heading is printed twice under the same parent, `under:` cannot tell them apart, and the
  message says to narrow the field with `pages:` or to take the text with a `region`.
- `region: {page, box}` reads exactly the words inside a box, in PDF points from the top left of
  the page as displayed, in reading order. A word is inside when the centre of its box is: a word
  that straddles the edge belongs to the region that holds more than half of it, so two regions
  that share an edge never both take it, and a box drawn past the edge of the page takes what is
  printed up to the edge.

`pages: 3` or `pages: 3-5` limits a field to those pages. It applies in one place: every
locator, and the confirmation of a proposal, reads the layer through a view of the field's pages,
so words, tables, headings, label matches and suggestions on other pages do not exist for that
field.

### Records

`header` maps output keys to printed headers. The header can be any row of a ruled table, or a
printed row of words when the table has no rules; in a table without rules each column spans its
header's width. Each row becomes an object whose cells are the exact words in each column, and
each record keeps the page it is printed on.

In a table without rules, vertical spacing and the wording of a row never decide anything.
Column alignment, the header's own text and set, the columns' types and the keys the spec
declares do.

| Question                                      | Settled by                                                                   |
| --------------------------------------------- | ---------------------------------------------------------------------------- |
| where the table starts                        | the page: the first row, in reading order, that is the header                |
| what the header printed again means           | the spec: `continues:`, `skip:`, `stop:` or `pages:`                         |
| where it ends on a page                       | the page: the grid's end, a line that does not fit, the page's end; `stop:`  |
| which rows are left out                       | the spec: `skip:`; over pages, running heads and feet                        |
| whether it runs over pages                    | the spec: `continues: header`, `continues: rows` or `continues: none`        |
| which lines of a borderless table are records | the page if each line fills every column; else `filled:`                     |
| whether a line is another table's header      | the page: a line set like the header, or a cell that fails its column's type |

Rows end at a row whose first printed text begins with a `stop` label, on a word boundary. A row
whose first printed text begins with a `skip` label is left out, and the message lists it with
its page: "left out by `skip:`: 'Carried forward 1' on page 1". A row's words decide nothing
else: "Carried forward", "Continued education" and a total row are records unless `stop:` or
`skip:` names them. One label cannot be in both lists.

A table without rules runs while its lines fit its columns. A line fits when each cell it prints
starts, ends or is centred within 1.5 points of where that column's header, or a cell already
read in it, does. The first line that does not fit ends the table, and the message quotes it. A
gap between lines ends nothing.

#### The header

A row is the header when each declared header is the whole text of a cell of its own. In a ruled
table a cell is a cell of the grid. Without rules, a cell is the run of a printed row's words that
one line of the layer holds: where one line ends and the next begins is the PDF's own text, and
Janus measures no gap. Text is compared after `normalize_label`. A header's words inside a longer
cell never match, so the body row "Item Qty adapter | 2" under `header: {item: Item, qty: Qty}`
is a record, and two headers cannot come from one cell. One function, `_header_in`, makes this
test for every kind of table and every place the header may be printed.

The first match in reading order sets the columns: each header's extent, and one for each other
cell of the row. Every later row, on the same page, on a page the table continues onto under
`continues: header` or `continues: rows`, or in a table of the other kind, is the header printed
again only when it passes the same test and each header's cell is centred in that header's
column. So "Qty | Item" under "Item | Qty" is a record, and so is "Qty | 3", where `Qty` stands
in the Item column. Such a row is read like any other: a cell that fails its column's type makes
the field `invalid`.

A header printed over two lines, such as "Item" with "description" under it, is two printed
rows, and neither holds the whole text "Item description": the field is `missing`. Declare the
texts of one line as the header and leave the other line out with `skip:`, or end the table
before it with `stop:`. Janus does not join lines by their spacing, here or anywhere.

#### The header printed again

Every row that is the header is a match: a row of a ruled table, or a printed row outside the
ruled tables. The first match in reading order is the table read, whatever its kind. Every
other match ends that table where it stands, and the page does not say whether it goes on with
the same table or heads another. That is the question a label printed twice with two values
raises, so the answer is the same: the field is `ambiguous`, with no value, until a key settles
it. The message gives the page of the match and the keys that settle it either way:

| The match                                    | Only the first table           | One table                                |
| -------------------------------------------- | ------------------------------ | ---------------------------------------- |
| in the table read, of the same kind          | `continues: none`, or `stop:`  | `skip:` leaves the line out              |
| on a later page                              | `continues: none` or `pages:`  | `continues: header` or `continues: rows` |
| outside the table read, or of the other kind | `continues: none`, or `pages:` | none: declare a field for each           |

A match is settled when `continues: none` is declared, when a `stop:` or `skip:` row holds it,
or when it opens a page the table continues onto. `continues: none` says that every other match
heads another table; the field is the first table, on its own page, and a note gives the pages of
the others. A header that opens a continued page under `continues: header` or `continues: rows`
is left out with a note, as before. The other table's rows are never read into the field: a
ruled table's rows end at its grid, and a table without rules ends at the matched line.

#### Another table's header, set like the header

A line inside the table may be another table's header: on a continued page, or further down the
same page. Janus takes two kinds of evidence from the page. Where the header is set differently
from the first record (bold against regular, or another size), a later line set like the header
makes the field `incomplete`: "the line 'Product Price' on page 2 is set like the header (bold,
11 pt), not like the rows (regular, 11 pt), so it may be another table's header; end the table
before it with `stop:`, or keep the field to the table's pages with `pages:`". A cell that does
not read as its column's declared type makes the field `invalid`, with the row quoted and
`stop:`, `skip:` and `pages:` named; one bad cell is enough, so no record with a failed cell is
extracted. Where header and rows are set alike and the columns are untyped text, the page gives
no evidence, and the other header reads as a record. The README lists this among its limits.

#### Over pages

A records field reads one table on one page unless the spec says `continues:`.

Without it, Janus looks at the field's other pages. A page that prints the header again is a
match (above), so the field is `ambiguous`. Two one-page forms in one file are such a case, and
so is a table that a blank page separates from its twin. A page that opens with rows on the same
column edges makes the field `incomplete`, with no value, and the message names that page and
the remedies: `continues: rows`, `continues: none` or `pages: 1`.

`continues: header` runs the table on over each following page of the field that opens, after
running heads, with the same header text, and ends it at the first page that does not.
`continues: rows` runs it on over each following page that opens with the header or with rows on
the same column edges: for a ruled table, a table whose column edges match within 1.5 points;
without rules, a line that fills at least two columns and fits them. A header that opens such a
page is left out and noted. This form asserts that what is aligned at the top of the next page belongs
to the table, so another table there is read as rows unless its header gives the evidence above.

On a continued page, a line above the table that is neither a running head nor a row `skip:`
names, such as "Table 3 (continued)", makes the field `incomplete`; the message quotes it and
names `skip:` and `pages:`. When the header is printed again after the table has ended, the field
is `ambiguous`; when rows on its column edges open a page after it has ended, it is
`incomplete`. Either message says where the table ended and to keep the field to its pages with
`pages:`. When the table runs to the field's last page and the document goes
on, the value is extracted with a note that the table may go on there.

Only where a table runs over pages are running heads and feet left out of it. A candidate is a
line in the top or bottom eighth of a page that an adjacent page prints at the same height with
the same text, digits aside, outside a table cell. In a table without rules, a printed row made
only of such lines is left out when it leaves a column empty; a row that fills every column is a
record wherever it stands, unless `skip:` names it. Every line left out is listed in the message
with its pages: "left out as running heads and feet: 'Acme Ltd stock ledger' on pages 2, 3, 'Page
2 of 3' on page 2". On a table that stays on one page, nothing is left out on these grounds, so
"Statement 2" at the top of a second form is ordinary text.

#### Wrapped rows

A ruled table's rows follow its grid and never wrap. In a table without rules, a line that leaves
a column empty can wrap the record above or the record below, or be a record with an empty cell,
and the page does not say which. Without a declaration such a line makes the field `ambiguous`,
and the message quotes it: "the line 'Long beta' on page 1 prints only description, not qty, so
it may continue a record or be one of its own; say which columns every record fills on its first
line with `filled: {first: [qty]}` (or on its last line with `filled: {last: [...]}`)".

`filled: {first: [qty]}` says that every record fills `qty` on its first line: a line that fills
it starts a record, and any other line joins the record above. `filled: {last: [qty]}` says every
record fills `qty` on its last line: a line that fills it ends a record, and the lines before it
join it. A joined line's words join the record's cells, and their boxes join those cells'
anchors. A line before the first record (with `first`) or after the last (with `last`) belongs to
no record, and the field is `ambiguous`; the message names `filled:`, `stop:` and `skip:`. With
`continues:`, records run across the page break as lines do, so a partial line at the top of a
continued page joins the last record of the page before; without it there is no page before.
Since spacing ends nothing, a later line that prints in one column, such as a footer, joins the
last record unless `stop:` or `skip:` names it.

`filled` applies only to tables without rules. Whether a table is ruled is known only when the
page is read, so a spec cannot be refused for it at load: on a ruled table `filled` is ignored,
and the message says so.

#### Pages that turn

A table without rules on a page the viewer turns is read in the page's reading frame, so its rows
run along the text, as they do for ruled tables.

### How a label matches

Janus normalizes labels and page text in the same way: NFKC, case folding, single spaces, one
kind of dash, and no trailing colon. Then:

1. The label must begin a printed line or a table cell and end at a word boundary. "Total" does
   not match the middle of "Grand total".
2. In a table, the label must equal the whole cell. A label that is only the start of a cell, like
   "Length" for "Length, mm, mean ± SD", gives a suggestion, not a value.
3. Outside a table, the value is the rest of the line. If the rest of the line is empty, the value
   is the words to the right on the same visual row, then the next line.
4. A value on the label's own line must be set off from the label by a separator or by a gap
   wider than 0.8 times the line height. Without one, a text field gets a suggestion and no
   value. "Due" in "Due date 11 April 2026" therefore never returns "date 11 April 2026". The
   separator is a colon, or a hyphen, en dash or em dash with a space or the line end after it.
   The label locator drops the separator and nothing else, so "Amount: -123" and "Amount -123"
   read -123 and "Amount - 8" reads 8. No other locator drops anything: a cell or a region that
   prints "-12" reads -12.
5. Janus uses fuzzy matching only when nothing matches. It scores the opening words of each line
   and cell with rapidfuzz and returns up to three suggestions of 75 or more. A suggestion is
   never a value.

### Value types

A type is a short string or a mapping:

```yaml
type: date DD/MM/YYYY
type: money EUR 1.234,56
type: count_percent count # read "12 (34.5%)", keep 12
type: { kind: date, formats: ["D. MMMM YYYY"], locale: de }
type: { kind: integer, absent: ["NR", "n/a", "—"] }
```

| Kind                | Printed                                            | Value                                                    |
| ------------------- | -------------------------------------------------- | -------------------------------------------------------- |
| `text`              | `Blue Fern Studio`                                 | `"Blue Fern Studio"`                                     |
| `integer`           | `1,234`                                            | `1234`                                                   |
| `decimal`           | `1.234,56` with `1.234,56`                         | `"1234.56"`                                              |
| `percent`           | `41.1%`                                            | `"41.1"`                                                 |
| `percent any`       | `-2.5%` or `150%`                                  | `"-2.5"` or `"150"`                                      |
| `date`              | `12 March 2026`, or `11/04/2026` with `DD/MM/YYYY` | `"2026-03-12"`                                           |
| `money`             | `£627.00`                                          | `{"amount": "627.00", "currency": "GBP"}`                |
| `count_percent`     | `12 (34.5%)`                                       | `{"count": 12, "percent": "34.5"}`                       |
| `mean_sd`           | `46.2 ± 14.7` or `46.2 (14.7)`                     | `{"mean": "46.2", "sd": "14.7"}`                         |
| `estimate_interval` | `1.42 (1.10 to 1.83)`                              | `{"estimate": "1.42", "lower": "1.10", "upper": "1.83"}` |
| `p_value`           | `P < 0.001`                                        | `{"comparator": "<", "value": "0.001"}`                  |

A compound kind followed by a part name keeps only that part.

Parsing is strict. The whole printed text must parse, or the field is `invalid`. Decimals are
strings, so `"627.00"` keeps its printed precision and no float rounding can occur. Dates are ISO
strings. Other rules:

- The number format is a sample: `1,234.56`, `1.234,56`, `1 234,56` or `1234.56`.
- A numeric date needs a declared format, because the page does not say whether `11/04/2026` is
  in April or November.
- `$` needs a declared currency, because many currencies use it. A printed currency that differs
  from the declared one is an error.
- A number may carry a sign: a hyphen-minus, the minus sign U+2212 or a plus. A number in
  parentheses, such as `(123)` or `(£40.00)`, is negative, and the result says so in a note.
- `percent` is a share: a number from 0 to 100, as in "41.1% of households".
  `percent any` is a change or a rate that can take a sign and any size, as in "-2.5%" or
  "+150%". A share outside 0 to 100 is `invalid`, and the message suggests `percent any`. In a
  mapping, `bounds: share` or `bounds: any` says the same.
- Janus checks what it can: an estimate must lie inside its interval, a p-value must lie between
  0 and 1, and a standard deviation must not be negative.
- `absent` lists printed markers that mean "no value". The default is `NR`, `N/A`, `not reported`
  and a lone dash. A marker gives an extracted `None` with a note.

## Picking from the page

`pick(layer, page, box)` is the other direction of `extract`. A spec author points at a word, a
line, a cell or a drawn box, and `pick` says what is printed there and which locators a spec
could use for it. A word is inside the box when the centre of its box is, the rule of the
`region` locator.

Each `Offer` has the locator's kind, the field's body as a spec holds it (`field`), the same on
one line of YAML (`yaml`), each key with its value as YAML (`entries`), and the locator in
words (`says`): "the value after the label 'Total due'", "row 'SV-FIT', column 'Qty' of table
p1t0", "the rows under the header of table p1t0", "the words inside this box on page 1".

The rule: an offer is given only when it was run. `pick` writes the field into a spec of one
field, loads that text with `load_spec`, runs `extract`, and keeps the offer only when the
field is `extracted` from exactly the words that were picked. A locator that reads more, less,
another place or nothing is not offered. So every offer can be pasted into a spec as it is.

The candidates that are run, in the order of the offers:

- `label`: each opening of the line the picked text stands on, the longest first; where the
  picked text opens its line, the line to its left on the same row and a short line right above
  it. In a table, the row's first cell, alone and with `column:`. A label that gives no value
  as text is tried with `date`, `integer`, `decimal` and `percent` where the picked text reads
  as that type.
- `cell`: the cell by its row label and column header, and by its row and column numbers.
- `records`: when the picked words lie in a header row, the table under it. A header printed
  again on a later page has two readings, and each is offered: `continues: header`, or
  `continues: rows`, for the table over those pages, and `pages:` for the table of this page.
  Without rules, a header is a printed row of three or more lines side by side.
- `section`: the nearest heading above, alone and with `under:`.
- `region`: the box itself, rounded outwards to a tenth of a point. It is offered last and is
  always there when the box holds a word.

Any of these is tried a second time with `pages:` set to the page picked on, when the document
has more pages and the first try was not extracted.

When a label, a cell or a header row reads text that holds the picked words, or is held by
them, that text is listed as `related`, with a box that picks it: a word inside "Tern Street
Riders" names "the value after the label 'Customer'". A related text is listed only when
picking its box selects exactly its words. `pick` proposes no type beyond the four above, no
`stop:` or `skip:` for a table, and no locator it could not run.

## Statuses and evidence

Each field result has one status:

| Status        | Meaning                                                              |
| ------------- | -------------------------------------------------------------------- |
| `extracted`   | The value meets the extracted rule.                                  |
| `missing`     | The locator found nothing. Suggestions may follow.                   |
| `ambiguous`   | The locator found several places that disagree. Each is a candidate. |
| `incomplete`  | Records that may go on, or may hold another table's header.          |
| `invalid`     | The locator found text, and the text does not parse as the type.     |
| `unconfirmed` | A proposer gave a value, and Janus could not confirm it on the page. |

The extracted rule: a field is `extracted` only when all three of these are true:

1. The locator found one place, or several places that print the same value.
2. The whole printed text at that place parses as the field's type.
3. Janus can make anchors, with at least one box, for exactly the words of that text.

"The same value" is decided by the field's type. Numbers are the same when they are equal as
numbers, so "4.60" and "4.6" agree in a decimal field. Text is the same only when it is equal
after spacing, so a text field printed `Code: 001` in one place and `Code: 1` in another is
`ambiguous`. Dates, money and compound values compare part by part in the same way.

`ambiguous` also covers a printed line that could belong to two records, and the header of a
records field printed again where no key says whether it is the same table. A records field that is
`ambiguous` or `incomplete` keeps no rows: a partial list is never presented as the whole.

Every other result has a value of `None`. `ex.data` therefore contains only values that meet the
rule. A program that reads `ex.data` cannot get an unchecked value by mistake.

Messages tell the author what to change: "2 places disagree: p3 …, p4 …; say which with
`under:` 'Methods' or 'Results'", or "'11/04/2026' is a numeric date; declare its format, such as
DD/MM/YYYY or MM/DD/YYYY".

## The proposer seam

```python
class Proposer(Protocol):
    name: str
    def propose(self, layer: Layer, field: Field, result: FieldResult) -> Proposal | None: ...

@dataclass(frozen=True)
class Proposal:
    value: Any               # what the proposer thinks the value is
    quote: str               # the printed text it read the value from
    context: str = ""        # nearby printed text, to choose between repeated quotes
    page: int | None = None
    note: str = ""
```

`extract` asks the proposer only about fields that are not extracted, and passes it the failed
result. Janus confirms a proposal in this order:

1. It searches for `quote` on the field's pages, by whole tokens. The search must give exactly
   one place. If the quote is printed more than once, `context` and `page` must narrow it to one.
2. The quote must parse, whole, as the field's type.
3. The parsed value must be the same value as the proposal, by the type's equality. For a text
   field that means the printed text itself: a proposal of "1" with the quote "001" is
   unconfirmed.

A confirmed proposal is `extracted`, with method `proposed:<name>` and an anchor. Any other
proposal is `unconfirmed`. Its value stays out of `ex.data`, and the message gives the reason
and the status before the proposal. In the tests, a proposal for a VAT amount under a wrong label
is confirmed. A numeric date with no declared format, an invented order number and a misquoted
customer name stay unconfirmed.

A proposer needs three things from Janus: the layer text or page images, the field's path, type
and locator, and the failed result with its suggestions. It must return the printed quote, not
only the value. A proposer can be a language model given the page text, a vision model given
`render_png` images, or Docling's key-value output. Janus ships no proposer. The workbench and
Kittum supply their own.

## The comparator

`compare(extraction, reference, rules)` checks reference data against an extraction. It does not
read the PDF.

- The comparator walks every leaf of the reference and looks at the same path in `ex.data`.
  Reference data can leave out fields.
- `rules` maps path patterns (`fnmatch`, like `items/*/amount`) to `tolerance` (absolute),
  `relative`, or `casefold: true` for text.
- Values compare by the type of the field that holds them, with the type's own equality, the
  one the extracted rule uses: text equal after spacing, so "a b" matches "a b". A rule only
  loosens it. A numeric part compares as a number, with the rule's tolerance, and a reference that is
  not a number is a mismatch. A text field compares as text, so one that prints `0451` is never
  equal to the number 451.
- Statuses: `match`, `mismatch` and `not_extracted`. A reference path that the spec does not
  have, or a field whose status is not `extracted`, gives `not_extracted`, and the message says
  which field and its status. It is never a match. Each check carries the field's anchors.

## What Kittum imports

Kittum will depend on `janus-pdf` and import from `janus_pdf` and `janus_pdf.document`:

- The model: `Layer`, `Page`, `Word`, `Line`, `Table`, `TableCell`, `Box`, `Anchor`, `CellRef`,
  `RawLayer`, `ParserRecipe`.
- Parsing: `PyMuPDFParser`, `PdfiumParser`, `DoclingParser`, `OcrMyPdfParser`, `triage`,
  `recipe_hash`, `document_hash`, `layer_id`, `UnreadablePdf`, `NotAPdf`, `EncryptedPdf`,
  `EmptyPdf`.
- Anchors: `make_anchor`, `quote_spans`, `resolve`, `compare_layers`, `page_words`, `boxes_for`.
- Pages: `render_png`.
- Extraction: `load_spec`, `extract`, `Proposal`, `Proposer`, `compare`.

Kittum keeps what needs its database or the network: `store.py` (`ingest`, `derive`,
`get_document`, `get_layer`, `get_anchor`, `save_anchor`) and `acquisition.py`. Both call Janus
for the PDF work. Kittum's language-model extraction becomes a `Proposer`, so every value it
reports is confirmed against the page.

A layer's id includes its recipe, so when `ASSEMBLY_VERSION` or `TABLES_VERSION` changes, the
same PDF gives a layer with another id.

### Order of work

1. Done: `janus-pdf` holds the document layer, values, spec, extract, compare and the CLI, with
   the document tests. This repository holds nothing else that reads PDFs.
2. To do: a Kittum pull request adds the dependency, deletes `src/kittum/documents/` except
   `store.py` and `acquisition.py`, deletes `extraction/janus_path.py`, and changes imports.
   Kittum's document tests then run against Janus. Until it merges, Kittum pins the commit of
   this repository it was built against, so nothing on `main` has to serve it.
3. Done: the workbench, on `janus-pdf`, with Documents (PyMuPDF and PDFium), Inspect, the spec
   editor, click to locate, runs (started from the editor or from Runs with a saved spec, and
   resumed after a stop), reference data and rules comparison, and the comparison of two runs.

## The workbench

The workbench is a FastAPI server and a React client in `apps/workbench`. It has no extraction
logic of its own: each endpoint answers from one library function or from the files it keeps.
`janus-workbench serve` serves the API and the built client on one port.

### The server

Everything is a file under `JANUS_DATA_DIR`. There is no database. A document is kept in a
directory named by the SHA-256 of its bytes, with its row, its layer, its page cache and its page
images, each image under a hash of the document, page, scale and renderer. A spec's text is
kept under its own hash, so removing a document leaves every spec as it is. A run is kept in a
directory named by a hash of its order key, its start time and its spec. A path on disk is never built from
text a request sent. It is built only from a hash the server computed, checked against
`[0-9a-f]{64}` first. A spec's name is a key in an index file and never part of a path. The
client's files are listed once at start, and a request is looked up in that list.

Reading and rendering run in worker processes, one process for each job. A job has a deadline,
and a process that passes it is killed. An upload is refused above `JANUS_MAX_UPLOAD_MB` as soon
as that many bytes have arrived, and a file that does not start with `%PDF-` is refused too. The
partial file is deleted on every refusal and when the client hangs up. A PDF that cannot be read
becomes a row that says why it failed, and a document above `JANUS_MAX_PAGES` is not read. The
name sent with a file is only shown: the part after the last `/` or `\`, without control
characters, at most 200 characters.

Each upload gets an order key, one more than the last key given out. The last key is kept in a
file, so a key is never given out twice, also across restarts. The list shows the highest key
first. The same bytes sent again make no second row: the row keeps its key, its place and its
name. Only a document that failed is read again, and then it gets a new key and moves to the
top.

The queue is the rows on disk with status `queued`. `JANUS_READ_WORKERS` threads (two by default)
each take the queued row with the lowest key, so documents are read in the order they came.
Nothing else is held for a document that waits. Removing a queued document takes it out of the
queue; removing one being read kills its worker process and waits until it is gone. When the
server starts, a read that was cut off is queued again.

A read writes each page to the document's page cache (`PyMuPDFParser(cache=...)`). The documents
list counts the files there, so the client shows progress by polling that one endpoint while a
document is being read. A read cut off by a stop goes on from the pages already written. The
cache is deleted before the row says `ready` or `failed`, under the lock the list is read with,
so a finished row never has a cache beside it. The whole directory goes, with any `.part` file a
killed writer left in it. At start the server deletes the cache of every
row that is not queued.

The server has no sign-in. It listens on 127.0.0.1 by default. `--host` takes a loopback
address, or a name whose every address is loopback; anything else needs
`--listen-without-auth`. The name is resolved once, and the server listens on the address that
was checked. On a loopback address it also refuses a request whose `Host` header names anything
but this machine, so a page on another site cannot reach it through a name of its own.

A page on another site can still make the browser send requests to the workbench. Every such
request that could change something carries an `Origin` header, and the server answers 403 to
any `Origin` other than its own, on every route. A plain image or script tag sends no `Origin`,
so every answer also carries `Cross-Origin-Resource-Policy: same-origin`, and the browser then
refuses to hand the answer to the other page; `X-Content-Type-Options: nosniff` keeps the browser
from reading an answer as a script or style sheet. The other page can learn only that a request
failed. One layer does the `Origin` check and adds the two headers. It is wrapped around the
whole application, outside the part that answers 500 to an unhandled error, so no answer leaves
without them.

A spec that does not load is an answer, with the message and the line, and is no HTTP error.
The server adds a line break to a spec's text before it loads it, so that the text can never be
taken for the name of a file. No error is ever reported on that added line.

A request body other than an uploaded PDF may be at most 1 MiB. A larger one is answered with
413 and `{"detail": "the request body is larger than the limit of 1048576 bytes"}`, the shape
of every other error, and no endpoint sees a byte of it. The body is counted as it arrives, so
nothing larger is held or parsed. A request that does not fit an endpoint is answered with 422
and a list of problems, each with where it is (`loc`), what it is (`msg`) and its kind
(`type`). What the request sent is never sent back.

`POST /api/documents/{document}/pick` takes a page and a box and answers with `janus_pdf.pick`:
the text there and the locators that were run and found to read it.

#### Runs

A run is one spec over one or more documents. It is started with the spec's text, a name and
the documents' hashes. A spec that does not load starts no run and is answered like any other.
Every document must be read already.

What a run keeps:

| Kept                 | Where                                                             |
| -------------------- | ----------------------------------------------------------------- |
| when it started      | `runs/<run>/run.json`, with its order key                         |
| which spec           | the SHA-256 of the text; the text itself in `specs/<hash>.yaml`   |
| which documents      | each by its hash, with the name it had and the layer it was read from |
| how far it is        | the run's status, and each document's: waiting, running, done, failed |
| how long it took     | the extraction time of each document, and their sum               |
| each field           | `runs/<run>/<document>.json`: path, status, value, printed text, message, page and boxes, for every field and every cell of a record |
| reference data       | `runs/<run>/reference.json`: expected values by document hash and comparison rules, when set |

A run is kept until a person removes it. Nothing expires and nothing is trimmed. Removing a
run deletes its directory, and its spec's text when no name and no other run points to that
text. Saving or deleting a spec under a name leaves a run's text alone. Removing a document
leaves the runs that read it: a run holds the values, pages and boxes itself. Its cells can
then no longer open the page, and the page view says that the document is gone.

One thread works through the runs. It takes the queued run started first and reads its
documents in order, one `janus_pdf.extract` each, in a worker process of its own with a
deadline, `JANUS_RUN_DEADLINE` (120 seconds by default). A document that passes it fails alone.
Each document's fields are written as it ends. A stop kills the worker: the document in hand
is given up and is `waiting` again with the rest, and the run is `stopped`, within a second
whatever the document. The stop is answered once the thread has left the run. `POST /api/runs/{run}/resume`
queues a stopped run again so it goes on with the documents it had not done, leaving already-finished
documents untouched. A run that a
stop of the server cut off is `queued` again at the next start and goes on with the documents
it had not done. A document that was removed before its turn fails alone, and the run goes on.

A run counts its changes: `rev` is one more for each change to one of its documents, and each
document carries the `rev` of its last change. `GET /api/runs/{run}?since=<rev>` answers with
the run's row, which has the counts (`total`, `ended`, the fields by status), and with only
the documents that changed after `since` and what was read from those that are done. Without
`since` it answers with every document and the spec's text. The client names the `rev` of its
last answer each time it asks, and merges the answer by the documents' hashes, so each
document's fields cross the wire once: over a run of 200 documents, all the answers together
are less than one and a half times the size of one whole answer. The list of runs carries the counts and no
documents.

The preview in the spec editor is no run and keeps nothing.

A run is written out in two forms, both with the provenance of every value:

- JSON: the run, the spec's hash, name and text, and for each document its hash, name, layer,
  status, time and every field with its value, printed text, page and boxes.
- CSV: one row for each value, each field of each document and each cell of a record, with the
  run, the start time, the spec's hash and name, the document's hash and name, the layer, the
  field's path, status, value, printed text, page, boxes and message. `value` is JSON, so text
  stands in quotes and a number stays a number. `boxes` is a JSON list of
  `[page, x0, y0, x1, y1]`. A name, a printed text or a message that begins with `=`, `+`, `-`,
  `@`, a tab or a carriage return gets a leading apostrophe, so a spreadsheet does not read it
  as a formula. The file starts with a byte order mark and is UTF-8.

#### Reference data for a run

`PUT /api/runs/{run}/reference` takes YAML or JSON reference data (for one document, or for
several documents keyed by document name or hash) and optional comparison rules (`tolerance`,
`relative`, `casefold`), validates them strictly without echoing untrusted input, and keeps them
in `runs/<run>/reference.json`. `GET /api/runs/{run}/reference` reconstructs each finished
document's extraction from its stored fields and spec, runs `janus_pdf.compare`, and returns
every check (`match`, `mismatch`, `not_extracted`, expected, actual, message, page and boxes)
with summary counts. `DELETE /api/runs/{run}/reference` and
`DELETE /api/runs/{run}/reference/{document}` clear reference data, and
`GET /api/runs/{run}/reference/export` writes the checks out as CSV or JSON.

#### Comparing two runs

`GET /api/compare/{a}/{b}` puts run A beside run B. It compares the documents that both runs
read to the end, and on each the fields that both have. A field of a spec is compared, not each
cell of its records: a records field is one cell of the comparison. Each cell has one of four
outcomes, the first that applies:

| Outcome  | Meaning                                                                   |
| -------- | ------------------------------------------------------------------------- |
| `status` | the two statuses differ                                                   |
| `value`  | the statuses are the same and the values differ                           |
| `place`  | status and value are the same, and a page or a box differs, of the field or of a cell of its records |
| `same`   | none of these                                                             |

Values are compared as the runs keep them, as JSON. A date read as text and the same date read
as a date differ in value. The answer lists the fields only one run has, and the documents left
out with the reason: not in the other run, failed, or not read. Two runs of different specs
are compared in the same way; the fields are matched by their paths.

### The client

The client is React, TypeScript and Vite. Its API types are generated from the server's OpenAPI
document by `pnpm generate`, and CI fails when the committed types differ from what the server
describes.

The bar at the top has the workbench's two lists, Documents and Runs. An open document adds
its two views, Inspect and the spec editor.

Documents lists the PDFs. Drop files on the page or choose them. Each row shows pages, tables,
engine and read time, and a bar with the pages read so far while the document is being read.

Inspect shows the page images with words, lines, headings, tables and table cells drawn on
them. Each layer can be switched on and off. Each table shows its ID and first rows. A search
box shows every place a phrase is printed, and whether it begins its line or cell, because a
label must. The search runs 200 ms after the last key.

The spec editor has the YAML on the left, the results in the middle and the page on the right.
Each edit runs `extract` on the open document after 300 ms without typing. The library reuses
the layer and its index, so a spec on 100 pages takes under 100 ms. An edit aborts the run in
flight at once, and from then on no answer to older text is shown, also while the edit waits
its 300 ms. Opening another document stops every run. Each field shows its status, value and
message. Selecting a field scrolls to its page and draws its boxes, and hovering a box names its
field. A load error is marked on its line: a mark in the gutter, a bar at the line's edge and
an underline. The editor brings that line into view when the error appears or moves to another
line, unless the keyboard is in the editor. While a person types, the view stays where they
type, and the message beside the results has a button that goes to the line. A line number is
never past the editor's last line.

#### Click to locate

On Inspect and on the page of the spec editor, a word, a line, a cell or any other box is
picked with a click, or with Enter on the active box. A region is picked by dragging over the
page, or with the keyboard: Shift with an arrow key keeps the box the move started on as one
corner, a band shows the region up to the active box, and Enter picks it. The first Escape lets
the region go. Inspect draws its layers as before, and every box of a layer can be picked. The
spec editor has three checkboxes above its page, Words, Lines and Table cells, that draw those
boxes over the fields' boxes for picking. A drag needs none of them.

The panel, named Locate, shows what was picked: its text, its page, its box in points, and each
locator the server offers, in words and as YAML. The server offers a locator only after it ran
it; see "Picking from the page". One button copies a locator. Where the page has no clipboard,
as on an address that is not this machine's own and not HTTPS, the text is copied the way a
selection is, and when that fails too the panel says so beside the locator. While a newer pick
is out or has failed, the locators of the earlier pick stay, dimmed, and their buttons do
nothing: a locator is never copied or inserted for a pick it does not belong to. In the spec editor a second
button inserts it into the field under the cursor. "Close to it" lists text that holds the pick
or lies inside it, such as the whole value a word belongs to; choosing one picks it. When no
label, cell or heading finds exactly the text, the panel says so beside the region. A box that
holds no word says "No word is printed inside the box".

Inserting changes the spec's text line by line and never parses and writes it out again, so
comments and layout stay. The field under the cursor is the key right under a `fields:` key
that the cursor's line belongs to. Its locator keys (`label`, `column`, `cell`, `records`,
`section`, `under`, `region`) are replaced, with the lines under them when the field is written
as a block. Keys the locator sets itself, such as `pages` or `type`, are replaced too. Every
other key stays. A field that has only its name gets the locator in braces. On an empty line
under `fields:` a new field is written, named after the label or the picked text. In an empty
editor a spec is started. Anywhere else nothing is changed, and the panel says where to put the
cursor. An insert is undone like typing, and the preview runs on the new text.

#### Runs and Compare

"Run on documents" in the spec editor starts a run of the text in the editor, saved or not,
over the documents chosen in its dialog. The open document is chosen to begin with. "New run"
on Runs opens the same dialog to start a run from a saved spec over chosen documents.

Runs lists the runs, the last one started first: when it started, its spec by name and hash,
its documents, its fields counted by status, its time and its state. A run that is going shows
a bar with the documents read and can be stopped. A stopped run with unread documents can be
continued, picking up where it left off. A run is removed after a second press. Two
runs are chosen with their checkboxes and compared; the earlier one is run A.

A run opens as a table with a row for each document and a column for each field of the spec.
A cell shows the value and carries a mark when the field is not extracted. The column beside
the name says what became of the document: read and in what time, reading, waiting, failed and why, or
not read because the run was stopped. The screen asks for what changed while the run is going,
so progress goes on after a reload. A run that has ended is asked for once. A cell opens the document beside the table at the page and
the box, and shows the field under the table as the spec editor does; a cell of a record opens
from there. The Reference view on a run uploads or pastes YAML/JSON reference data and optional
rules, shows every check of `janus_pdf.compare` with summary counts and a filter for mismatches
and missing paths, opens each check's anchor on the page, and exports checks as CSV or JSON.
The spec's text as it was run can be unfolded. The run exports as CSV and as JSON,
through a request whose failure is shown like any other.

Compare shows two runs as one table of the documents and fields they share. A cell that is the
same shows its value once. A cell that differs shows both values with the letters A and B and a
mark that says how: `status`, `value` or `place`. Each mark has its word and its own border as
well as its colour, and the mark of `place` is dashed. A line above the table counts the
differences, and "Changed only" leaves out every cell, field and document where nothing
differs. A cell opens both readings on the page: run A with a single border and the letter A
above its left corner, run B with a double border and the letter B under its right corner, so the two can be
told apart where they lie on each other and without colour. Under the table the two readings
stand side by side, and the fields only one run has and the documents left out are listed with
the reason.

A table that is wider than its place scrolls sideways: the list of runs, a run and a
comparison. Its first column stays, the start of a run or the name of a document, and the rest
moves under it. A shadow at the right edge says that more lies beyond it, and a shadow beside
the first column says that something lies under it.

In a window up to 900 pixels wide the pages lie under the table. Opening a cell there brings
the pages into view and gives the keyboard to the boxes of the page the value is on, as Tab
would, so the arrow keys, Page Up and Page Down work at once. A cell whose value has no place
on a page stays where it is, with its field under the table. "Back to the cell in the table",
above the pages, brings the cell back into view and gives it the keyboard. In a wider window
the table and the pages are side by side, and the keyboard stays on the cell.

The address holds what a person may want to hand on: `/runs/<run>?doc=…&field=…` for the open
cell of a run, and `/compare/<a>/<b>?changed=1&doc=…&field=…` for the two runs, the filter and
the open cell. Choosing a cell replaces the address and adds no step to the history.

One module, `liveRun`, pairs an input with its answer, for the search and for the editor. It
holds the newest input, whether its run is out, why it failed, and the last answer worth
showing with the input that answer belongs to. That answer is stale from the moment a newer
input comes until the newer input is answered, and it stays stale when the newer run fails or
the spec does not load. Whatever is drawn from a stale answer is dimmed and says what it
belongs to: the hit list, its count and the hit boxes on the pages name the earlier phrase, and
the results and their boxes on the pages say "for the earlier text". The boxes are dashed as
well, so the state does not rest on opacity alone.

Failures follow one rule on every screen. A request that fails shows its message beside the
control that made it, in an element with `role="alert"`, and the next answer removes it.
Whatever is still on screen from before the failure is dimmed and has a line that says it is
old. Every list a screen loads goes through `liveRun`, so the rule is worked out in one place:
the documents, the inspection, the layers of a page, the search, the preview, the saved specs,
a pick and its locators, the documents offered for a run, the runs, a run, and a comparison.
An action on one row (remove, open, delete, stop) shows its failure in that row. Starting a
run shows its failure in the dialog, beside its button. Stopping, removing and exporting an
open run show theirs under those buttons, and the pages of a document that do not load say so
where the pages would be. A request has a
deadline, 30 seconds and 300 for an upload, and passing it is a failure like any other. A page
image that does not load is replaced by a box that names the page, says why, and has a button
that loads it again. The boxes Janus read on that page stay.

A spec is saved on the server under a name. What is typed and not saved is a draft.

The draft rule: nothing a person typed is lost without a choice, and while the page is open
no text depends on the browser's storage.

One module, `drafts`, owns every draft. It is made once for the page, above the screens. For
each document it holds the text in the editor, whether that text is stored, the texts set
aside, and an open conflict with another tab, with both texts. The editor, the dialog of saved
specs and the list of drafts read and write through it and keep no text of their own. So going
to another screen or another document and coming back changes nothing: not the text, not an
open conflict, not a text that could not be stored.

The browser's storage is where the owner writes a draft down, so that a reload finds it. It is
read once for a document, when the document is first opened, and after that the owner is the
truth. The text of a document is stored under the document's hash. It is dropped once it is
saved or equals the spec it was opened from. Removing a document leaves the saved specs as
they are, and its stored text comes back when the same file is sent again.

Opening a saved spec replaces the text in the editor. When the editor holds text that is saved
nowhere and differs from the spec to open, the dialog asks first, with three answers: "Keep
editing" changes nothing; "Open, and keep my text as a draft" sets the text aside and opens
the spec; "Open, and discard my text" opens it and drops the text. Closing the dialog is "Keep
editing". Text that was set aside is kept in a list for the document, stored under a key of
its own, with its name and the time. The list is shown under the saved specs. The workbench
never replaces or drops an entry: it leaves the list when a person opens it, which puts it
back into the editor as unsaved text, or deletes it after a second press. Opening a draft over
unsaved text asks the same question. Two tabs share the list, and each change is made to what
storage holds at that moment, so neither tab overwrites what the other set aside. A draft that
one tab deletes or opens leaves the list in the other tab at once.

Two tabs can hold the same document, and storage has one place for its text. Each tab listens
for the `storage` event. When another tab stores a text for the open document that differs
from this tab's text, this is a conflict, and this tab shows a bar with two buttons: "Load the
other tab's text" and "Keep this text". Until the person chooses, both texts are kept and both
are stored: the other tab's stays the document's text, and this tab's goes into the document's
list under the tab's name, which the session's storage keeps over a reload. So a reload of
either tab shows the same two texts and the same question. The first button takes the other
text. The second stores this tab's text as the document's, and then the other tab is the one
that is asked. Typing the same text in both ends the question too. A tab that is closed before
the choice leaves its text in the list, as a draft like any other. With three tabs each one
that holds a text of its own is asked, and all three texts are stored. A tab whose text
another tab saves or drops writes its own down again.

Storage can refuse: it is full, or the browser does not let the page use it. The text then
stays in the owner while the page is open. The editor says so in one line, with the reason:
"This text is not stored: the browser's storage is full. It stays here while this page is
open, and the browser asks before the page is closed or loaded again." While any document has
unsaved text that is not stored, the page asks through `beforeunload` before it is closed,
loaded again or left. It asks nothing when everything is stored. The line goes once a later
change is stored.

The page view is one component that knows nothing about the workbench. It imports React and its
own style sheet. It takes a page image, the page's size, the page's name, and a list of boxes
with a colour and a label. Every screen that draws on a page uses it: Inspect, the spec editor,
a run and a comparison. A box can carry a letter at a corner and can be drawn with a double
border, which is how two readings of one value are told apart. A box can also be only drawn:
it is then no option of the page's list and takes no click. A picked region and the words it
holds are drawn so. A pick that is a box of the list is that box, marked as chosen and named
"Picked: …", so the list never holds one thing twice.

The label of a box is shown while the pointer is over it or the keyboard is on it. The page
view can be told where something is printed on the page, and every screen tells it the words.
The label is measured and then put in the first place that lies on the page and covers nothing
printed: above the box, below it, to its right, to its left, and then further above and below,
up to four heights of the label away, which is past a line or two of text. When none is free it
goes above the box, or below it at the top of the page.

The boxes of a page are a listbox with one tab stop, and each box is an option named by its
label. The listbox has the focus and points at the active box with `aria-activedescendant`.
Tab enters a page at the box last active there, or at the first in reading order. Left and
Right move in reading order: row after row from the top, each row from the left. Up and Down
go to the nearest box in that direction, where a step to the side counts three times a step up
or down. Home and End go to the first and the last box. Page Up and Page Down go to the
neighbouring page. Enter or Space does what a click does. Escape leaves the boxes and keeps the
focus on the page. The active box has a ring and is scrolled into view, and the label that
hover shows is shown for it too. The page view reports two things, "the active box changed" and
"a box was chosen", and the pointer and the keyboard report them through the same two
callbacks, so no screen has an action that only the pointer can do. A third callback reports
"a region was chosen", and it too has both ways in: a drag with the pointer, and Shift with the
arrow keys followed by Enter. A drag starts after five pixels, so a click that slips is still
a click. A label says what a box is
and holds: "Word: Invoice", "Cell, row 2, column 3 of p1t0: 14.00", "Field total: 391.20 GBP,
extracted". A page that scrolls far away is unmounted and forgets its active box.

`listbox` with `option` is the role because both Chromium and Firefox expose the active
descendant of a listbox and the name and selected state of each option. `grid` would promise
rows and columns the boxes do not have, and `application` would switch off a screen reader's
own keys without telling it what the boxes are.

Each screen has one polite live region, owned by one module. A screen speaks when something a
person asked for has ended: the page a jump reached, the number of places a search found, the
outcome of a run ("7 fields extracted, 1 missing"), a document that is ready, a spec that was
saved, opened or deleted, the number of locators for a pick, a locator that was copied or
inserted, a run that ended or was stopped, the cell that was opened with its value and status,
and what a comparison found. It never speaks while the pages scroll. The words for a status are
the library's own, in the live region, in the field rows and in the cells of a records table,
where the status is part of the accessible name and has a mark beside the colour.

The keyboard shortcuts are registered with one module, which has the one rule for when a key is
a shortcut. A plain key (`/`, `n`, `p`, `[`, `]`, `?`) is a shortcut only while no text field
has the focus and no dialog is open. `x` clears a pick. On a run `n` and `p` go to the next and
the previous field that is not extracted; on a comparison they go through the cells that
differ, and `c` switches "Changed only". On the list of runs `c` compares the two chosen. A chord with Ctrl or Command (save, run) types nothing, so
it works in a text field too. `?` opens a sheet that lists the shortcuts of the screen. Dialogs
are the browser's `<dialog>`: Escape closes one and the focus returns to the control that
opened it. In the editor Tab indents, and Escape followed by Tab leaves it.

Text from an input method, a dictation tool or an on-screen keyboard arrives as a composition.
In Firefox the editor lost composed text that replaced a selection of more than one line: the
lines went and nothing stood in their place. The editor now notes its text and cursor as a
composition starts, and puts the composed text in at the cursor when the composition has ended
and the text is still unchanged. A paste over a selection never had the fault.

Page images are white in both themes, so the colours drawn on a page are one palette measured
against white. A unit test reads the colour tokens from the style sheets and computes the
contrast ratios: at least 3:1 for every stroke and 4.5:1 for every text on the background it is
painted on, in both themes, and 3:1 for dimmed text, which always has its label. The dark theme
shows the page view at nine tenths of its brightness, and the test measures the colours that
way too. A token the
test does not measure fails the test. The thin rules between rows are the one named exception:
they are decoration, and nothing is told by them alone.

Pages are drawn only near the viewport. Each page's size comes from the inspection, so every
page has its place before its image loads and nothing moves when it does.

### To do

- Optional engines (OCR through `ocrmypdf` and Docling). The workbench supports PyMuPDF and
  PDFium, which are core dependencies of `janus-pdf`; Docling and `ocrmypdf` are optional extras
  and are not bundled in the workbench.

## The CLI

```bash
janus inspect FILE.pdf [--page N] [--find TEXT] [--rows N]
janus extract SPEC FILE.pdf [--cells]
janus compare SPEC FILE.pdf REFERENCE [--rules RULES]
```

`--engine pymupdf|pdfium` chooses the engine. `--json` prints JSON. `extract` exits with 0 when
every field is extracted. `compare` exits with 0 when every check matches. Both exit with 1
otherwise, and with 2 for bad input: a spec that does not load, a file that is not a whole PDF
(including one whose pages MuPDF cannot load whole), or reference data or rules that do not
parse, such as a tolerance that is not a number or a `casefold` that is not true or false. A
fault in Janus itself exits with 3. The error is printed as one line on stderr, never as a
traceback. A spec error that has a place is printed the way a compiler prints one, with the
file, the line and the column, each counted from 1: `spec.yaml:12:3: message`. An error at the
end of the input names the last line that holds text. The text output gives one line per field: status, path,
page, value, then the message and suggestions on the next lines.

## Performance

| Step                                     | Target            | Measured                                                     |
| ---------------------------------------- | ----------------- | ------------------------------------------------------------ |
| Read, PyMuPDF, born-digital              | ≤ 0.25 s per page | 0.15–0.19 s per page (10 pages); 0.20 s per page (100 pages) |
| Read, PDFium                             | ≤ 0.1 s per page  | 0.07 s per page                                              |
| Build the index, 100 pages               | ≤ 0.5 s           | 0.39 s                                                       |
| Extract one spec, 100 pages, first spec  | ≤ 0.5 s           | 0.34 s                                                       |
| Extract one spec, 100 pages, later specs | ≤ 100 ms          | 46 ms                                                        |
| Extract one spec, 1–10 pages             | ≤ 200 ms          | 7–165 ms                                                     |
| Pick a word, a page of 1,000 words       | ≤ 100 ms          | 16 ms on average; 58–64 ms for the slowest and the first     |

`scripts/benchmark.py` measures these steps on a generated 100-page document, and the pick on
a generated page of 1,000 words in 50 rows, and prints them beside the targets. `pytest -m benchmark` runs the same steps as tests that fail at twice the
target. The default suite deselects them, because wall-clock times on a shared CI runner or a
busy laptop say little. The default suite guards against algorithmic regressions instead: it
asserts that several extractions on one layer build its index once. Read time depends mostly on
PyMuPDF. Layout assembly and hashing take about 40% of it, and that share is the place to
optimize first.

## Out of scope

- Writing to PDFs, filling forms and redaction.
- Handwriting recognition, and OCR other than through `ocrmypdf`.
- A built-in language-model proposer, prompts or model routing.
- Learning specs from examples. Click to locate proposes locators, and a person chooses them.
- Review workflows, reviewer decisions and comparison reviews.
- A database. The library keeps nothing, and the workbench uses files.
- Identity of records across runs. `items/2` is the third row in document order, nothing more.
- Kittum-specific storage, acquisition and schemas.
