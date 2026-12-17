from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, model_validator


AnnotationKind = Literal["highlight", "underline", "strikethrough", "note", "freehand", "rectangle", "line"]
AnnotationColor = Literal["yellow", "green", "blue", "pink", "violet"]


class NormalizedRect(BaseModel):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    width: float = Field(gt=0, le=1)
    height: float = Field(gt=0, le=1)

    @model_validator(mode="after")
    def stays_inside_page(self):
        if self.x + self.width > 1.001 or self.y + self.height > 1.001:
            raise ValueError("Annotation rectangles must stay within the PDF page.")
        return self


class NormalizedPoint(BaseModel):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)


class AnnotationCreateRequest(BaseModel):
    id: UUID
    page_number: int = Field(ge=1)
    kind: AnnotationKind
    color: AnnotationColor = "yellow"
    rects: list[NormalizedRect] = Field(default_factory=list, max_length=120)
    points: list[NormalizedPoint] = Field(default_factory=list, max_length=500)
    selected_text: str | None = Field(default=None, max_length=1000)
    note: str | None = Field(default=None, max_length=4000)

    @model_validator(mode="after")
    def validate_geometry(self):
        if self.kind in {"highlight", "underline", "strikethrough", "note"} and not self.rects:
            raise ValueError("Text annotations need a selected text region.")
        if self.kind in {"freehand", "rectangle", "line"} and len(self.points) < 2:
            raise ValueError("Drawn annotations need at least two points.")
        if self.kind == "note" and not (self.note or "").strip():
            raise ValueError("Add a note before saving this annotation.")
        return self


class AnnotationUpdateRequest(BaseModel):
    color: AnnotationColor | None = None
    note: str | None = Field(default=None, max_length=4000)

    @model_validator(mode="after")
    def require_update(self):
        if self.color is None and self.note is None:
            raise ValueError("Provide an annotation color or note to update.")
        return self


class AnnotationResponse(BaseModel):
    id: str
    document_id: str
    page_number: int
    kind: AnnotationKind
    color: AnnotationColor
    rects: list[NormalizedRect]
    points: list[NormalizedPoint]
    selected_text: str | None = None
    note: str | None = None
    created_at: datetime
    updated_at: datetime
