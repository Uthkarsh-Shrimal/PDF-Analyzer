import asyncio
import hashlib
import json
import logging
import re
from datetime import datetime, timezone
from urllib.parse import quote

from bson import ObjectId
from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile, status
from fastapi.responses import FileResponse
from pymongo.errors import DuplicateKeyError

from app.core.settings import Settings, get_settings
from app.api.dependencies import get_current_user
from app.schemas.documents import (
    DocumentListResponse,
    DocumentPageResponse,
    DocumentChatRequest,
    DocumentChatResponse,
    ConversationDetail,
    ConversationSummary,
    ConversationUpdateRequest,
    DocumentResponse,
    DocumentStatusResponse,
    DocumentMetadataUpdate,
    BulkDocumentUpdate,
)
from app.schemas.annotations import AnnotationCreateRequest, AnnotationResponse, AnnotationUpdateRequest
from app.services.document_jobs import queue_text_extraction
from app.services.document_storage import resolve_storage_dir, store_pdf
from app.services.document_rag import (
    DocumentHasNoTextError,
    DocumentIndexTooLargeError,
    RagResponseError,
    answer_document_question,
)
from app.services.ai import (
    ai_client as gemini_client,
    ai_is_configured,
    ai_not_configured_message,
    local_fallback_settings,
    should_fallback_to_local,
)
from app.services.local_ai import local_client
from app.services.gemini import GeminiServiceError

router = APIRouter(prefix="/documents", tags=["documents"], dependencies=[Depends(get_current_user)])
logger = logging.getLogger("pagewise.documents")


def _response(record: dict) -> DocumentResponse:
    return DocumentResponse(
        id=str(record["_id"]),
        original_filename=record["original_filename"],
        file_size_bytes=record["file_size_bytes"],
        page_count=record["page_count"],
        sha256=record["sha256"],
        status=record.get("status", "uploaded"),
        processing_progress=record.get("processing_progress", 0),
        processing_stage=record.get("processing_stage", "extracting"),
        pages_with_text=record.get("pages_with_text", 0),
        ocr_status=record.get("ocr_status", "pending"),
        ocr_pages_total=record.get("ocr_pages_total", 0),
        ocr_pages_processed=record.get("ocr_pages_processed", 0),
        ocr_pages_failed=record.get("ocr_pages_failed", 0),
        processing_error=record.get("processing_error"),
        created_at=record["created_at"],
        folder_id=str(record["folder_id"]) if record.get("folder_id") else None,
        tags=record.get("tags", []),
        category=record.get("category"),
        is_favorite=record.get("is_favorite", False),
        last_viewed_at=record.get("last_viewed_at"),
    )


def _owned_document_id(value: str) -> ObjectId:
    if not ObjectId.is_valid(value):
        raise HTTPException(status_code=404, detail="Document not found.")
    return ObjectId(value)


def _conversation_title(message: str) -> str:
    title = " ".join(message.split())
    if len(title) <= 80:
        return title
    shortened = title[:77].rsplit(" ", 1)[0].rstrip(" ,.;:-")
    return f"{shortened or title[:77].rstrip()}…"


async def _record_chat_usage(
    request: Request, *, owner_id: str, document_id: ObjectId, conversation_id: ObjectId | None,
    provider: str, mode: str, page_start: int | None, page_end: int | None,
    outcome: str, result: dict | None = None, status_code: int | None = None,
) -> None:
    """Store privacy-safe usage counters; never persist prompts or PDF excerpts."""
    usage = (result or {}).get("usage", {})
    try:
        await request.app.state.ai_usage.insert_one({
            "owner_id": owner_id,
            "document_id": document_id,
            "conversation_id": conversation_id,
            "provider": usage.get("provider", provider),
            "model": usage.get("model") or provider,
            "mode": mode,
            "page_start": page_start,
            "page_end": page_end,
            "retrieved_chunks": usage.get("retrieved_chunks", 0),
            "prompt_characters": usage.get("prompt_characters", 0),
            "answer_characters": len((result or {}).get("answer", "")),
            "outcome": outcome,
            "status_code": status_code,
            "created_at": datetime.now(timezone.utc),
        })
    except Exception:
        logger.warning("Could not record AI usage for document %s", document_id, exc_info=True)


def _conversation_summary(document_id: str, record: dict) -> ConversationSummary:
    messages = record.get("messages", [])
    last_user_message = next((item.get("content", "") for item in reversed(messages) if item.get("role") == "user"), "")
    preview_source = last_user_message or (messages[-1].get("content", "") if messages else "")
    preview = " ".join(preview_source.split())
    if len(preview) > 180:
        preview = f"{preview[:177].rstrip()}…"
    return ConversationSummary(
        id=str(record["_id"]), document_id=document_id,
        title=record.get("title") or (_conversation_title(last_user_message) if last_user_message else "New conversation"),
        preview=preview, message_count=len(messages), created_at=record["created_at"],
        updated_at=record["updated_at"], archived_at=record.get("archived_at"),
    )


def _annotation_response(record: dict, document_id: str) -> AnnotationResponse:
    return AnnotationResponse(
        id=str(record["_id"]), document_id=document_id, page_number=record["page_number"],
        kind=record["kind"], color=record["color"], rects=record.get("rects", []),
        points=record.get("points", []), selected_text=record.get("selected_text"), note=record.get("note"),
        created_at=record["created_at"], updated_at=record["updated_at"],
    )


def _annotation_dedupe_key(fields: dict) -> str:
    normalized = dict(fields)
    for name in ("rects", "points"):
        normalized[name] = [
            {key: round(value, 4) if isinstance(value, float) else value for key, value in item.items()}
            for item in fields.get(name, [])
        ]
    packed = json.dumps(normalized, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(packed.encode("utf-8")).hexdigest()


@router.post("", response_model=DocumentResponse, status_code=status.HTTP_201_CREATED)
async def upload_document(request: Request, file: UploadFile = File(...)) -> DocumentResponse:
    settings = get_settings()
    stored = await store_pdf(
        file,
        settings.storage_dir,
        settings.max_pdf_size_mb * 1024 * 1024,
        settings.max_pdf_pages,
    )
    documents = request.app.state.documents
    record = {
        **stored,
        "owner_id": request.state.owner_id,
        "status": "queued",
        "processing_progress": 0,
        "processing_stage": "extracting",
        "pages_with_text": 0,
        "ocr_status": "pending",
        "ocr_pages_total": 0,
        "ocr_pages_processed": 0,
        "ocr_pages_failed": 0,
        "created_at": datetime.now(timezone.utc),
    }
    try:
        result = await documents.insert_one(record)
        record["_id"] = result.inserted_id
        await queue_text_extraction(request.app.state.jobs, result.inserted_id)
    except Exception:
        if "_id" in record:
            await documents.delete_one({"_id": record["_id"]})
        (resolve_storage_dir(settings.storage_dir) / str(stored["stored_file_key"])).unlink(missing_ok=True)
        raise
    return _response(record)


@router.get("", response_model=DocumentListResponse)
async def list_documents(
    request: Request,
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    q: str | None = Query(default=None, max_length=200),
    folder_id: str | None = Query(default=None, max_length=24),
    favorite: bool | None = None,
    recently_viewed: bool = False,
    category: str | None = Query(default=None, max_length=60),
    sort: str = Query(default="newest", pattern="^(newest|oldest|name|recent)$"),
) -> DocumentListResponse:
    documents = request.app.state.documents
    query = {"owner_id": request.state.owner_id}
    if folder_id is not None:
        if folder_id == "none":
            query["$or"] = [{"folder_id": None}, {"folder_id": {"$exists": False}}]
        else:
            folder_oid = _owned_document_id(folder_id)
            if await request.app.state.folders.find_one({"_id": folder_oid, "owner_id": request.state.owner_id}) is None:
                raise HTTPException(status_code=404, detail="Folder not found.")
            query["folder_id"] = folder_id
    if favorite is not None:
        query["is_favorite"] = favorite
    if recently_viewed:
        query["last_viewed_at"] = {"$exists": True}
    if category:
        query["category"] = category
    if q and q.strip():
        term = q.strip()
        regex_ids = [record["_id"] async for record in documents.find(
            {"owner_id": request.state.owner_id, "original_filename": {"$regex": re.escape(term), "$options": "i"}},
            {"_id": 1},
        )]
        page_cursor = request.app.state.pages.find(
            {"owner_id": request.state.owner_id, "$text": {"$search": term}},
            {"document_id": 1},
        )
        text_ids: list[ObjectId] = []
        async for page in page_cursor:
            if page.get("document_id") is not None:
                text_ids.append(page["document_id"])
        matching_ids = list({*regex_ids, *text_ids})
        query["_id"] = {"$in": matching_ids}
    total = await documents.count_documents(query)
    sort_field, sort_direction = {"newest": ("created_at", -1), "oldest": ("created_at", 1), "name": ("original_filename", 1), "recent": ("last_viewed_at", -1)}[sort]
    cursor = documents.find(query).sort(sort_field, sort_direction).skip(offset).limit(limit)
    records = [_response(record) async for record in cursor]
    return DocumentListResponse(items=records, total=total, limit=limit, offset=offset)


@router.patch("/{document_id}/metadata", response_model=DocumentResponse)
async def update_document_metadata(document_id: str, payload: DocumentMetadataUpdate, request: Request) -> DocumentResponse:
    owner = request.state.owner_id
    object_id = _owned_document_id(document_id)
    fields = payload.model_dump(exclude_unset=True)
    if "folder_id" in fields and fields["folder_id"] is not None:
        folder_id = _owned_document_id(fields["folder_id"])
        if await request.app.state.folders.find_one({"_id": folder_id, "owner_id": owner}) is None:
            raise HTTPException(status_code=404, detail="Folder not found.")
    if "tags" in fields and fields["tags"] is not None:
        fields["tags"] = list(dict.fromkeys(" ".join(tag.split()).strip().lower() for tag in fields["tags"] if tag.strip()))[:30]
    if "category" in fields and fields["category"] is not None:
        fields["category"] = fields["category"].strip() or None
    updated = await request.app.state.documents.find_one_and_update(
        {"_id": object_id, "owner_id": owner}, {"$set": fields}, return_document=True,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    return _response(updated)


@router.post("/{document_id}/viewed", status_code=status.HTTP_204_NO_CONTENT)
async def mark_document_viewed(document_id: str, request: Request) -> None:
    result = await request.app.state.documents.update_one(
        {"_id": _owned_document_id(document_id), "owner_id": request.state.owner_id},
        {"$set": {"last_viewed_at": datetime.now(timezone.utc)}},
    )
    if result.matched_count == 0:
        raise HTTPException(status_code=404, detail="Document not found.")


@router.patch("/bulk-metadata", status_code=status.HTTP_204_NO_CONTENT)
async def bulk_update_document_metadata(payload: BulkDocumentUpdate, request: Request) -> None:
    owner = request.state.owner_id
    ids = [_owned_document_id(value) for value in dict.fromkeys(payload.document_ids)]
    owned_count = await request.app.state.documents.count_documents({"_id": {"$in": ids}, "owner_id": owner})
    if owned_count != len(ids):
        raise HTTPException(status_code=404, detail="One or more documents were not found in your library.")
    if payload.folder_id is not None:
        folder_id = _owned_document_id(payload.folder_id)
        if await request.app.state.folders.find_one({"_id": folder_id, "owner_id": owner}) is None:
            raise HTTPException(status_code=404, detail="Folder not found.")
    fields = payload.model_dump(exclude={"document_ids"}, exclude_unset=True)
    if not fields:
        return
    if fields.get("tags") is not None:
        fields["tags"] = list(dict.fromkeys(" ".join(tag.split()).strip().lower() for tag in fields["tags"] if tag.strip()))[:30]
    if fields.get("category") is not None:
        fields["category"] = fields["category"].strip() or None
    await request.app.state.documents.update_many({"_id": {"$in": ids}, "owner_id": owner}, {"$set": fields})


@router.get("/{document_id}/status", response_model=DocumentStatusResponse)
async def get_document_status(document_id: str, request: Request) -> DocumentStatusResponse:
    settings = get_settings()
    record = await request.app.state.documents.find_one(
        {"_id": _owned_document_id(document_id), "owner_id": request.state.owner_id},
        {
            "status": 1,
            "processing_progress": 1,
            "processing_stage": 1,
            "page_count": 1,
            "pages_with_text": 1,
            "ocr_status": 1,
            "ocr_pages_total": 1,
            "ocr_pages_processed": 1,
            "ocr_pages_failed": 1,
            "processing_error": 1,
        },
    )
    if record is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    current_status = record.get("status", "uploaded")
    stage = {
        "uploaded": "stored",
        "queued": "queued",
        "processing": "extracting",
        "ready": "ready",
        "failed": "failed",
        "deleting": "deleting",
    }[current_status]
    message = {
        "uploaded": "PDF stored; text extraction has not been queued yet.",
        "queued": "PDF is waiting for the text extraction worker.",
        "processing": "Extracting text page by page.",
        "ready": "Text extraction is complete.",
        "failed": "Text extraction could not be completed.",
        "deleting": "Removing the PDF and its extracted page text.",
    }[current_status]
    processing_stage = record.get("processing_stage", "extracting")
    if current_status == "processing" and processing_stage == "ocr":
        stage = "ocr"
        message = "Recognizing text on scanned pages."
    return DocumentStatusResponse(
        id=document_id,
        status=current_status,
        stage=stage,
        completed_pages=record.get("processing_progress", 0),
        total_pages=record["page_count"],
        pages_with_text=record.get("pages_with_text", 0),
        ocr_status=record.get("ocr_status", "pending"),
        ocr_pages_total=record.get("ocr_pages_total", 0),
        ocr_pages_processed=record.get("ocr_pages_processed", 0),
        ocr_pages_failed=record.get("ocr_pages_failed", 0),
        message=message,
        error=record.get("processing_error"),
    )


@router.get("/{document_id}", response_model=DocumentResponse)
async def get_document(document_id: str, request: Request) -> DocumentResponse:
    settings = get_settings()
    record = await request.app.state.documents.find_one(
        {"_id": _owned_document_id(document_id), "owner_id": request.state.owner_id}
    )
    if record is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    return _response(record)


@router.get("/{document_id}/file", response_class=FileResponse)
async def get_document_file(document_id: str, request: Request) -> FileResponse:
    settings = get_settings()
    record = await request.app.state.documents.find_one(
        {"_id": _owned_document_id(document_id), "owner_id": request.state.owner_id},
        {"stored_file_key": 1, "original_filename": 1},
    )
    if record is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    path = resolve_storage_dir(settings.storage_dir) / record["stored_file_key"]
    if not path.is_file():
        raise HTTPException(status_code=404, detail="The stored PDF file is missing.")
    filename = quote(record["original_filename"], safe="")
    return FileResponse(
        path,
        media_type="application/pdf",
        headers={"Content-Disposition": f"inline; filename*=UTF-8''{filename}"},
    )


@router.get("/{document_id}/pages/{page_number}", response_model=DocumentPageResponse)
async def get_document_page(document_id: str, page_number: int, request: Request) -> DocumentPageResponse:
    settings = get_settings()
    document = await request.app.state.documents.find_one(
        {"_id": _owned_document_id(document_id), "owner_id": request.state.owner_id},
        {"page_count": 1, "status": 1},
    )
    if document is None or page_number < 1 or page_number > document["page_count"]:
        raise HTTPException(status_code=404, detail="Document page not found.")
    if document.get("status") != "ready":
        raise HTTPException(status_code=409, detail="Page text is not ready yet.")
    page = await request.app.state.pages.find_one(
        {"document_id": ObjectId(document_id), "owner_id": request.state.owner_id, "page_number": page_number},
        {"text": 1, "text_source": 1, "has_text": 1, "ocr_attempted": 1, "ocr_error": 1},
    )
    if page is None:
        raise HTTPException(status_code=404, detail="Extracted page text is not available.")
    return DocumentPageResponse(
        document_id=document_id,
        page_number=page_number,
        text=page["text"],
        text_source=page["text_source"],
        has_text=page["has_text"],
        ocr_attempted=page.get("ocr_attempted", False),
        ocr_error=page.get("ocr_error"),
    )


@router.get("/{document_id}/conversations", response_model=list[ConversationSummary])
async def list_document_conversations(document_id: str, request: Request) -> list[ConversationSummary]:
    owner_id = request.state.owner_id
    document = await request.app.state.documents.find_one(
        {"_id": _owned_document_id(document_id), "owner_id": owner_id}, {"_id": 1}
    )
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    records = await request.app.state.conversations.find(
        {"document_id": document["_id"], "owner_id": owner_id},
        {"title": 1, "messages": 1, "created_at": 1, "updated_at": 1, "archived_at": 1},
    ).sort("updated_at", -1).limit(200).to_list(length=200)
    return [_conversation_summary(document_id, item) for item in records]


@router.get("/{document_id}/annotations", response_model=list[AnnotationResponse])
async def list_document_annotations(document_id: str, request: Request) -> list[AnnotationResponse]:
    owner_id = request.state.owner_id
    object_document_id = _owned_document_id(document_id)
    document = await request.app.state.documents.find_one({"_id": object_document_id, "owner_id": owner_id}, {"_id": 1})
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    records = await request.app.state.annotations.find(
        {"document_id": object_document_id, "owner_id": owner_id},
    ).sort([("page_number", 1), ("created_at", 1)]).limit(2000).to_list(length=2000)
    return [_annotation_response(item, document_id) for item in records]


@router.post("/{document_id}/annotations", response_model=AnnotationResponse, status_code=status.HTTP_201_CREATED)
async def create_document_annotation(
    document_id: str, payload: AnnotationCreateRequest, request: Request,
) -> AnnotationResponse:
    owner_id = request.state.owner_id
    object_document_id = _owned_document_id(document_id)
    document = await request.app.state.documents.find_one({"_id": object_document_id, "owner_id": owner_id}, {"_id": 1, "page_count": 1})
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    if payload.page_number > document.get("page_count", 0):
        raise HTTPException(status_code=422, detail="Annotation page is outside this PDF.")
    annotation_id = str(payload.id)
    fields = payload.model_dump(exclude={"id"})
    annotations = request.app.state.annotations
    dedupe_key = _annotation_dedupe_key(fields)
    duplicate = await annotations.find_one({"document_id": object_document_id, "owner_id": owner_id, "dedupe_key": dedupe_key})
    if duplicate is not None:
        return _annotation_response(duplicate, document_id)
    existing = await annotations.find_one({"_id": annotation_id, "document_id": object_document_id, "owner_id": owner_id})
    if existing is not None:
        current = {key: existing.get(key) for key in fields}
        if current == fields:
            return _annotation_response(existing, document_id)
        raise HTTPException(status_code=409, detail="This annotation ID is already used by a different annotation.")
    now = datetime.now(timezone.utc)
    record = {
        "_id": annotation_id, "document_id": object_document_id, "owner_id": owner_id,
        **fields, "dedupe_key": dedupe_key, "created_at": now, "updated_at": now,
    }
    try:
        await annotations.insert_one(record)
    except DuplicateKeyError as error:
        existing = await annotations.find_one({"_id": annotation_id, "document_id": object_document_id, "owner_id": owner_id})
        if existing is None:
            duplicate = await annotations.find_one({"document_id": object_document_id, "owner_id": owner_id, "dedupe_key": dedupe_key})
            if duplicate is not None:
                return _annotation_response(duplicate, document_id)
            raise HTTPException(status_code=409, detail="This annotation ID is already in use.") from error
        current = {key: existing.get(key) for key in fields}
        if current != fields:
            raise HTTPException(status_code=409, detail="This annotation ID is already used by a different annotation.") from error
        record = existing
    return _annotation_response(record, document_id)


@router.patch("/{document_id}/annotations/{annotation_id}", response_model=AnnotationResponse)
async def update_document_annotation(
    document_id: str, annotation_id: str, payload: AnnotationUpdateRequest, request: Request,
) -> AnnotationResponse:
    owner_id = request.state.owner_id
    object_document_id = _owned_document_id(document_id)
    annotations = request.app.state.annotations
    key = {"_id": annotation_id, "document_id": object_document_id, "owner_id": owner_id}
    record = await annotations.find_one(key)
    if record is None:
        raise HTTPException(status_code=404, detail="Annotation not found.")
    updates = payload.model_dump(exclude_unset=True)
    if "note" in updates:
        note = updates["note"]
        if note is not None:
            note = note.strip()
            if record["kind"] == "note" and not note:
                raise HTTPException(status_code=422, detail="A sticky note cannot be empty.")
            updates["note"] = note or None
    merged_fields = {key: record.get(key) for key in ("page_number", "kind", "color", "rects", "points", "selected_text", "note")}
    merged_fields.update({key: value for key, value in updates.items() if key in merged_fields})
    dedupe_key = _annotation_dedupe_key(merged_fields)
    duplicate = await annotations.find_one({
        "document_id": object_document_id, "owner_id": owner_id, "dedupe_key": dedupe_key,
        "_id": {"$ne": annotation_id},
    })
    if duplicate is not None:
        raise HTTPException(status_code=409, detail="An identical annotation already exists on this page.")
    updates["dedupe_key"] = dedupe_key
    updates["updated_at"] = datetime.now(timezone.utc)
    await annotations.update_one(key, {"$set": updates})
    updated = await annotations.find_one(key)
    return _annotation_response(updated, document_id)


@router.delete("/{document_id}/annotations/{annotation_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_document_annotation(document_id: str, annotation_id: str, request: Request) -> None:
    owner_id = request.state.owner_id
    object_document_id = _owned_document_id(document_id)
    result = await request.app.state.annotations.delete_one({
        "_id": annotation_id, "document_id": object_document_id, "owner_id": owner_id,
    })
    if not result.deleted_count:
        raise HTTPException(status_code=404, detail="Annotation not found.")


@router.get("/{document_id}/conversations/{conversation_id}", response_model=ConversationDetail)
async def get_document_conversation(document_id: str, conversation_id: str, request: Request) -> ConversationDetail:
    owner_id = request.state.owner_id
    object_document_id = _owned_document_id(document_id)
    if not ObjectId.is_valid(conversation_id):
        raise HTTPException(status_code=404, detail="Conversation not found.")
    conversation = await request.app.state.conversations.find_one({
        "_id": ObjectId(conversation_id), "document_id": object_document_id, "owner_id": owner_id,
    })
    if conversation is None:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    return ConversationDetail(
        **_conversation_summary(document_id, conversation).model_dump(), messages=conversation.get("messages", []),
    )


@router.patch("/{document_id}/conversations/{conversation_id}", response_model=ConversationSummary)
async def update_document_conversation(
    document_id: str, conversation_id: str, payload: ConversationUpdateRequest, request: Request,
) -> ConversationSummary:
    owner_id = request.state.owner_id
    object_document_id = _owned_document_id(document_id)
    if not ObjectId.is_valid(conversation_id):
        raise HTTPException(status_code=404, detail="Conversation not found.")
    updates: dict[str, object] = {"updated_at": datetime.now(timezone.utc)}
    if payload.title is not None:
        title = " ".join(payload.title.split())
        if not title:
            raise HTTPException(status_code=422, detail="Conversation title cannot be empty.")
        updates["title"] = title[:120]
    if payload.archived is not None:
        updates["archived_at"] = datetime.now(timezone.utc) if payload.archived else None
    if len(updates) == 1:
        raise HTTPException(status_code=422, detail="Provide a title or archive state to update.")
    result = await request.app.state.conversations.update_one(
        {"_id": ObjectId(conversation_id), "document_id": object_document_id, "owner_id": owner_id},
        {"$set": updates},
    )
    if not result.matched_count:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    conversation = await request.app.state.conversations.find_one({
        "_id": ObjectId(conversation_id), "document_id": object_document_id, "owner_id": owner_id,
    })
    if conversation is None:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    return _conversation_summary(document_id, conversation)


@router.delete("/{document_id}/conversations/{conversation_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_document_conversation(document_id: str, conversation_id: str, request: Request) -> None:
    owner_id = request.state.owner_id
    object_document_id = _owned_document_id(document_id)
    if not ObjectId.is_valid(conversation_id):
        raise HTTPException(status_code=404, detail="Conversation not found.")
    result = await request.app.state.conversations.delete_one({
        "_id": ObjectId(conversation_id), "document_id": object_document_id, "owner_id": owner_id,
    })
    if not result.deleted_count:
        raise HTTPException(status_code=404, detail="Conversation not found.")


@router.delete("/{document_id}/conversations", status_code=status.HTTP_204_NO_CONTENT)
async def clear_document_conversations(document_id: str, request: Request) -> None:
    owner_id = request.state.owner_id
    object_document_id = _owned_document_id(document_id)
    document = await request.app.state.documents.find_one(
        {"_id": object_document_id, "owner_id": owner_id}, {"_id": 1}
    )
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    await request.app.state.conversations.delete_many({"document_id": object_document_id, "owner_id": owner_id})


@router.post("/{document_id}/chat", response_model=DocumentChatResponse)
async def chat_with_document(
    document_id: str,
    payload: DocumentChatRequest,
    request: Request,
) -> DocumentChatResponse:
    settings = get_settings()
    owner_id = request.state.owner_id
    record = await request.app.state.documents.find_one(
        {"_id": _owned_document_id(document_id), "owner_id": owner_id}
    )
    if record is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    if record.get("status") != "ready":
        raise HTTPException(status_code=409, detail="Wait for document text processing to finish before asking questions.")
    if any(page and page > record.get("page_count", 0) for page in (payload.page_start, payload.page_end)):
        raise HTTPException(status_code=422, detail=f"The page range must be within this PDF’s {record.get('page_count', 0)} pages.")
    if not ai_is_configured(settings):
        raise HTTPException(status_code=503, detail=ai_not_configured_message(settings))

    conversation = None
    if payload.conversation_id:
        conversation = await request.app.state.conversations.find_one({
            "_id": ObjectId(payload.conversation_id),
            "document_id": record["_id"],
            "owner_id": owner_id,
        })
        if conversation is None:
            raise HTTPException(status_code=404, detail="Conversation not found.")
    history = (
        [{"role": turn["role"], "content": turn["content"]} for turn in conversation.get("messages", [])[-8:]]
        if conversation else [turn.model_dump() for turn in payload.history]
    )

    async def answer_with_provider(provider_settings: Settings, *, local: bool) -> dict:
        client_context = local_client(provider_settings) if local else gemini_client(provider_settings)
        async with client_context as client:
            result = await answer_document_question(
                request.app.state.database,
                record,
                owner_id=owner_id,
                question=payload.question.strip(),
                history=history,
                mode=payload.mode,
                page_start=payload.page_start,
                page_end=payload.page_end,
                selected_text=payload.selected_text.strip() if payload.selected_text else None,
                client=client,
                settings=provider_settings,
            )
        return result

    try:
        if settings.ai_provider == "gemini" and not settings.gemini_api_key and settings.ai_fallback_enabled:
            logger.info("Gemini API key is not configured; using configured Ollama fallback for document %s", document_id)
            result = await answer_with_provider(local_fallback_settings(settings), local=True)
        else:
            try:
                result = await answer_with_provider(settings, local=settings.ai_provider == "ollama")
            except GeminiServiceError as error:
                if not should_fallback_to_local(settings, error):
                    raise
                logger.warning("Gemini unavailable for document %s (HTTP %s); retrying with Ollama", document_id, error.status_code)
                result = await answer_with_provider(local_fallback_settings(settings), local=True)
    except DocumentHasNoTextError as error:
        await _record_chat_usage(request, owner_id=owner_id, document_id=record["_id"], conversation_id=conversation["_id"] if conversation else None, provider=settings.ai_provider_name, mode=payload.mode, page_start=payload.page_start, page_end=payload.page_end, outcome="failed", status_code=422)
        raise HTTPException(status_code=422, detail=str(error)) from error
    except DocumentIndexTooLargeError as error:
        await _record_chat_usage(request, owner_id=owner_id, document_id=record["_id"], conversation_id=conversation["_id"] if conversation else None, provider=settings.ai_provider_name, mode=payload.mode, page_start=payload.page_start, page_end=payload.page_end, outcome="failed", status_code=413)
        raise HTTPException(status_code=413, detail=str(error)) from error
    except RagResponseError as error:
        await _record_chat_usage(request, owner_id=owner_id, document_id=record["_id"], conversation_id=conversation["_id"] if conversation else None, provider=settings.ai_provider_name, mode=payload.mode, page_start=payload.page_start, page_end=payload.page_end, outcome="failed", status_code=502)
        raise HTTPException(status_code=502, detail=str(error)) from error
    except GeminiServiceError as error:
        logger.warning("AI request failed for document %s (HTTP %s)", document_id, error.status_code)
        await _record_chat_usage(request, owner_id=owner_id, document_id=record["_id"], conversation_id=conversation["_id"] if conversation else None, provider=settings.ai_provider_name, mode=payload.mode, page_start=payload.page_start, page_end=payload.page_end, outcome="failed", status_code=error.status_code)
        raise HTTPException(status_code=error.status_code, detail=error.detail) from error
    now = datetime.now(timezone.utc)
    conversation_id = conversation["_id"] if conversation else ObjectId()
    await _record_chat_usage(request, owner_id=owner_id, document_id=record["_id"], conversation_id=conversation_id, provider=settings.ai_provider_name, mode=payload.mode, page_start=payload.page_start, page_end=payload.page_end, outcome="success", result=result)
    messages = [
        {"role": "user", "content": payload.question.strip(), "sources": [], "created_at": now},
        {"role": "assistant", "content": result["answer"], "sources": result["sources"], "created_at": now},
    ]
    if conversation:
        await request.app.state.conversations.update_one(
            {"_id": conversation_id, "document_id": record["_id"], "owner_id": owner_id},
            {"$push": {"messages": {"$each": messages, "$slice": -400}}, "$set": {"updated_at": now}},
        )
    else:
        await request.app.state.conversations.insert_one({
            "_id": conversation_id,
            "owner_id": owner_id,
            "document_id": record["_id"],
            "title": _conversation_title(payload.question.strip()),
            "messages": messages,
            "created_at": now,
            "updated_at": now,
        })
    return DocumentChatResponse(answer=result["answer"], sources=result["sources"], conversation_id=str(conversation_id))


@router.delete("/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_document(document_id: str, request: Request) -> None:
    settings = get_settings()
    documents = request.app.state.documents
    object_id = _owned_document_id(document_id)
    owner_filter = {"_id": object_id, "owner_id": request.state.owner_id}
    record = await documents.find_one(owner_filter)
    if record is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    await documents.update_one(owner_filter, {"$set": {"status": "deleting"}})
    await request.app.state.jobs.update_many(
        {"document_id": object_id, "status": "queued"},
        {"$set": {"status": "cancelled", "updated_at": datetime.now(timezone.utc)}},
    )
    for _ in range(100):
        running_job = await request.app.state.jobs.find_one({"document_id": object_id, "status": "running"}, {"_id": 1})
        if running_job is None:
            break
        await asyncio.sleep(0.1)
    else:
        raise HTTPException(status_code=409, detail="Document processing is still stopping. Retry deletion in a moment.")

    await request.app.state.pages.delete_many({"document_id": object_id, "owner_id": owner_filter["owner_id"]})
    await request.app.state.document_chunks.delete_many({"document_id": object_id, "owner_id": owner_filter["owner_id"]})
    await request.app.state.generated_artifacts.delete_many({"document_id": object_id, "owner_id": owner_filter["owner_id"]})
    await request.app.state.conversations.delete_many({"document_id": object_id, "owner_id": owner_filter["owner_id"]})
    await request.app.state.annotations.delete_many({"document_id": object_id, "owner_id": owner_filter["owner_id"]})
    await request.app.state.ai_usage.delete_many({"document_id": object_id, "owner_id": owner_filter["owner_id"]})
    await request.app.state.jobs.delete_many({"document_id": object_id})
    await documents.delete_one(owner_filter)
    storage_dir = resolve_storage_dir(settings.storage_dir)
    (storage_dir / record["stored_file_key"]).unlink(missing_ok=True)
