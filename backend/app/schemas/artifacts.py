from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator


ArtifactType = Literal["summary", "notes", "questions"]
QuestionKind = Literal["multiple_choice", "short_answer", "long_answer"]


class SummaryRequest(BaseModel):
    summary_type: Literal["short", "detailed", "sections"] = "short"
    length: Literal["concise", "balanced", "comprehensive"] = "balanced"


class NotesRequest(BaseModel):
    style: Literal["study", "exam"] = "study"
    length: Literal["concise", "balanced", "comprehensive"] = "balanced"


class QuestionsRequest(BaseModel):
    count: int = Field(default=8, ge=1, le=20)
    difficulty: Literal["easy", "medium", "hard"] = "medium"
    question_types: list[QuestionKind] = Field(
        default_factory=lambda: ["multiple_choice", "short_answer", "long_answer"],
        min_length=1,
        max_length=3,
    )

    @field_validator("question_types")
    @classmethod
    def validate_unique_question_types(cls, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise ValueError("Question types must not contain duplicates.")
        return value


class GenerationArtifactResponse(BaseModel):
    id: str
    document_id: str
    type: ArtifactType
    config: dict
    result: dict
    created_at: datetime
    cached: bool = False


class GenerationArtifactListResponse(BaseModel):
    items: list[GenerationArtifactResponse]
    total: int
    limit: int
    offset: int
