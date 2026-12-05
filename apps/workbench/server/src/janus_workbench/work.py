"""What runs in a worker process. Each function calls one `janus_pdf` function on one PDF.

The arguments are paths the server built from hashes, and plain numbers.
"""

import time
from pathlib import Path

from pydantic import TypeAdapter

import janus_pdf
from janus_workbench.fields import FieldOut, fields_of

_FIELDS = TypeAdapter(list[FieldOut])


def count_pages(pdf: str) -> int:
    return janus_pdf.page_count(Path(pdf))


def read_layer(pdf: str, cache: str, out: str, engine: str = "pymupdf") -> dict:
    """Read the PDF and write its layer to `out`. With PyMuPDF, pages are kept in `cache` as they
    are read, so a read that was stopped goes on from there."""
    parser = (
        janus_pdf.PdfiumParser()
        if engine in ("pdfium", "pypdfium2")
        else janus_pdf.PyMuPDFParser(cache=cache)
    )
    layer = janus_pdf.read(Path(pdf), parser)
    path = Path(out)
    partial = path.with_suffix(".part")
    partial.write_text(layer.model_dump_json())
    partial.replace(path)
    return {"layer": layer.id, "engine": layer.recipe.engine, "tables": len(layer.tables)}


def render_page(pdf: str, page: int, scale: int) -> bytes:
    return janus_pdf.render_png(Path(pdf).read_bytes(), page, scale)


def extract_fields(layer: str, spec: str) -> dict:
    """Run the spec `spec`, given as text, over the layer kept in the file `layer`. The answer
    has the layer's ID, the fields as the JSON a run keeps, and the seconds it took."""
    started = time.monotonic()
    read = janus_pdf.Layer.model_validate_json(Path(layer).read_bytes())
    # The line break makes it text and never the name of a file.
    fields = fields_of(janus_pdf.extract(read, janus_pdf.load_spec(spec + "\n")))
    return {
        "layer": read.id,
        "fields": _FIELDS.dump_json(fields),
        "seconds": round(time.monotonic() - started, 3),
    }
