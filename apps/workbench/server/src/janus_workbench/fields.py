"""An extraction as the API gives it: one row for each field, and for each cell of a record."""

from typing import Any, Literal

from pydantic import BaseModel

from janus_pdf import Box, Extraction
from janus_pdf.output import plain

Status = Literal["extracted", "missing", "ambiguous", "incomplete", "invalid", "unconfirmed"]
STATUSES: tuple[Status, ...] = (
    "extracted",
    "missing",
    "ambiguous",
    "incomplete",
    "invalid",
    "unconfirmed",
)


class CandidateOut(BaseModel):
    page: int
    printed: str
    boxes: list[Box]


class FieldOut(BaseModel):
    """One field's outcome. A record's cells follow it as `lines/0/qty` and so on."""

    path: str
    status: Status
    value: Any = None
    printed: str | None = None
    message: str = ""
    suggestions: list[str] = []
    page: int | None = None
    boxes: list[Box] = []
    candidates: list[CandidateOut] = []


def _boxes(anchors: Any) -> list[Box]:
    return [box for anchor in anchors for box in anchor.boxes]


def fields_of(extraction: Extraction) -> list[FieldOut]:
    return [
        FieldOut(
            path=r.path,
            status=r.status,
            value=plain(r.value),
            printed=r.printed,
            message=r.message,
            suggestions=list(r.suggestions),
            page=r.page,
            boxes=_boxes(r.anchors),
            candidates=[
                CandidateOut(page=c.page, printed=c.printed, boxes=_boxes(c.anchors))
                for c in r.candidates
            ],
        )
        for r in extraction.fields
    ]


def is_cell(path: str) -> bool:
    """Whether `path` is a cell of a record, such as `lines/0/qty`, and not a field of the spec."""
    return any(part.isdigit() for part in path.split("/"))


def count(fields: list[FieldOut]) -> dict[str, int]:
    """How many of the spec's fields have each status. Cells of records are not counted."""
    counts: dict[str, int] = {}
    for field in fields:
        if not is_cell(field.path):
            counts[field.status] = counts.get(field.status, 0) + 1
    return counts
