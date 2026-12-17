from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class DocumentResponse(BaseModel):
    id: str
    original_filename: str
    file_size_bytes: int
    page_count: int
    sha256: str
    status: Literal["uploaded", "queued", "processing", "ready", "failed", "deleting"]
    processing_progress: int = 0
    processing_stage: Literal["extracting", "ocr", "complete", "failed"] = "extracting"
    pages_with_text: int = 0
    ocr_status: Literal["pending", "processing", "complete", "partial", "not_needed", "failed"] = "pending"
    ocr_pages_total: int = 0
    ocr_pages_processed: int = 0
    ocr_pages_failed: int = 0
    processing_error: str | None = None
    created_at: datetime
    folder_id: str | None = None
    tags: list[str] = Field(default_factory=list)
    category: str | None = None
    is_favorite: bool = False
    last_viewed_at: datetime | None = None

    model_config = ConfigDict(extra="ignore")


class DocumentListResponse(BaseModel):
    items: list[DocumentResponse]
    total: int
    limit: int
    offset: int


class DocumentMetadataUpdate(BaseModel):
    folder_id: str | None = Field(default=None, max_length=24)
    tags: list[str] | None = Field(default=None, max_length=30)
    category: str | None = Field(default=None, max_length=60)
    is_favorite: bool | None = None


class BulkDocumentUpdate(BaseModel):
    document_ids: list[str] = Field(min_length=1, max_length=100)
    folder_id: str | None = Field(default=None, max_length=24)
    tags: list[str] | None = Field(default=None, max_length=30)
    category: str | None = Field(default=None, max_length=60)


class FolderCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    parent_id: str | None = Field(default=None, max_length=24)


class FolderUpdate(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class FolderResponse(BaseModel):
    id: str
    name: str
    parent_id: str | None = None
    created_at: datetime
    updated_at: datetime


class DocumentStatusResponse(BaseModel):
    id: str
    status: Literal["uploaded", "queued", "processing", "ready", "failed", "deleting"]
    stage: Literal["stored", "queued", "extracting", "ocr", "ready", "failed", "deleting"]
    completed_pages: int = 0
    total_pages: int = 0
    pages_with_text: int = 0
    ocr_status: Literal["pending", "processing", "complete", "partial", "not_needed", "failed"] = "pending"
    ocr_pages_total: int = 0
    ocr_pages_processed: int = 0
    ocr_pages_failed: int = 0
    message: str
    error: str | None = None


class DocumentPageResponse(BaseModel):
    document_id: str
    page_number: int
    text: str
    text_source: Literal["native", "ocr", "none"]
    has_text: bool
    ocr_attempted: bool = False
    ocr_error: str | None = None


class ChatTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=2000)


class DocumentChatRequest(BaseModel):
    question: str = Field(min_length=1, max_length=1000)
    history: list[ChatTurn] = Field(default_factory=list, max_length=8)
    conversation_id: str | None = Field(default=None, pattern=r"^[a-fA-F0-9]{24}$")
    mode: Literal["answer", "compare", "explain", "summarize"] = "answer"
    page_start: int | None = Field(default=None, ge=1)
    page_end: int | None = Field(default=None, ge=1)
    selected_text: str | None = Field(default=None, max_length=6000)

    @model_validator(mode="after")
    def validate_page_range(self):
        if self.page_start is not None and self.page_end is not None and self.page_end < self.page_start:
            raise ValueError("The last page must be greater than or equal to the first page.")
        return self


class ChatSource(BaseModel):
    page_number: int = Field(ge=1)
    excerpt: str = Field(max_length=360)
    section_title: str | None = Field(default=None, max_length=120)


class DocumentChatResponse(BaseModel):
    answer: str
    sources: list[ChatSource] = Field(default_factory=list)
    conversation_id: str


class ConversationMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str
    sources: list[ChatSource] = Field(default_factory=list)
    created_at: datetime


class ConversationSummary(BaseModel):
    id: str
    document_id: str
    title: str
    preview: str = ""
    message_count: int
    created_at: datetime
    updated_at: datetime
    archived_at: datetime | None = None


class ConversationUpdateRequest(BaseModel):
    title: str | None = Field(default=None, max_length=120)
    archived: bool | None = None


class ConversationDetail(ConversationSummary):
    messages: list[ConversationMessage]
