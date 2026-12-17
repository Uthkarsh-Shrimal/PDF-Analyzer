import logging
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pymongo.errors import DuplicateKeyError
from bson import ObjectId

from app.core.settings import get_settings
from app.api.dependencies import get_current_user
from app.schemas.artifacts import (
    GenerationArtifactListResponse,
    GenerationArtifactResponse,
    NotesRequest,
    QuestionsRequest,
    SummaryRequest,
)
from app.services.document_generation import (
    DocumentHasNoTextError,
    DocumentTooLargeError,
    GenerationOutputError,
    cache_key,
    generate_artifact,
)
from app.services.ai import ai_client as gemini_client, ai_is_configured, ai_not_configured_message
from app.services.gemini import GeminiServiceError

router = APIRouter(prefix="/documents", tags=["document artifacts"], dependencies=[Depends(get_current_user)])
logger = logging.getLogger("pagewise.document_generation")


def _document_id(value: str) -> ObjectId:
    if not ObjectId.is_valid(value):
        raise HTTPException(status_code=404, detail="Document not found.")
    return ObjectId(value)


def _artifact_response(record: dict, *, cached: bool = False) -> GenerationArtifactResponse:
    return GenerationArtifactResponse(
        id=str(record["_id"]),
        document_id=str(record["document_id"]),
        type=record["type"],
        config=record["config"],
        result=record["result"],
        created_at=record["created_at"],
        cached=cached,
    )


async def _ready_document(request: Request, document_id: str) -> dict:
    settings = get_settings()
    document = await request.app.state.documents.find_one(
        {"_id": _document_id(document_id), "owner_id": request.state.owner_id}
    )
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found.")
    if document.get("status") != "ready":
        raise HTTPException(status_code=409, detail="Wait for document text processing to finish before generating content.")
    return document


async def _create_artifact(request: Request, document_id: str, kind: str, config: dict) -> GenerationArtifactResponse:
    settings = get_settings()
    document = await _ready_document(request, document_id)
    if not ai_is_configured(settings):
        raise HTTPException(status_code=503, detail=ai_not_configured_message(settings))

    artifacts = request.app.state.generated_artifacts
    query = {
        "document_id": document["_id"],
        "owner_id": request.state.owner_id,
        "document_sha256": document["sha256"],
        "type": kind,
        "config_key": cache_key(kind, config, settings),
    }
    existing = await artifacts.find_one(query)
    if existing:
        return _artifact_response(existing, cached=True)

    try:
        async with gemini_client(settings) as client:
            result = await generate_artifact(
                request.app.state.pages,
                document,
                owner_id=request.state.owner_id,
                kind=kind,
                config=config,
                client=client,
                settings=settings,
            )
    except DocumentHasNoTextError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except DocumentTooLargeError as error:
        raise HTTPException(status_code=413, detail=str(error)) from error
    except GenerationOutputError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    except GeminiServiceError as error:
        logger.warning("AI generation failed for document %s (%s), HTTP %s", document_id, kind, error.status_code)
        raise HTTPException(status_code=error.status_code, detail=error.detail) from error

    record = {
        **query,
        "config": config,
        "result": result,
        "created_at": datetime.now(timezone.utc),
    }
    try:
        inserted = await artifacts.insert_one(record)
        record["_id"] = inserted.inserted_id
    except DuplicateKeyError:
        existing = await artifacts.find_one(query)
        if existing:
            return _artifact_response(existing, cached=True)
        raise
    return _artifact_response(record)


@router.post("/{document_id}/summaries", response_model=GenerationArtifactResponse)
async def create_summary(document_id: str, payload: SummaryRequest, request: Request) -> GenerationArtifactResponse:
    return await _create_artifact(request, document_id, "summary", payload.model_dump())


@router.post("/{document_id}/notes", response_model=GenerationArtifactResponse)
async def create_notes(document_id: str, payload: NotesRequest, request: Request) -> GenerationArtifactResponse:
    return await _create_artifact(request, document_id, "notes", payload.model_dump())


@router.post("/{document_id}/questions", response_model=GenerationArtifactResponse)
async def create_questions(document_id: str, payload: QuestionsRequest, request: Request) -> GenerationArtifactResponse:
    return await _create_artifact(request, document_id, "questions", payload.model_dump())


@router.get("/{document_id}/artifacts", response_model=GenerationArtifactListResponse)
async def list_artifacts(
    document_id: str,
    request: Request,
    type: str | None = Query(default=None, pattern="^(summary|notes|questions)$"),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> GenerationArtifactListResponse:
    settings = get_settings()
    document = await _ready_document(request, document_id)
    query = {
        "document_id": document["_id"],
        "owner_id": request.state.owner_id,
        "document_sha256": document["sha256"],
    }
    if type:
        query["type"] = type
    collection = request.app.state.generated_artifacts
    total = await collection.count_documents(query)
    cursor = collection.find(query).sort("created_at", -1).skip(offset).limit(limit)
    return GenerationArtifactListResponse(
        items=[_artifact_response(item) async for item in cursor],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get("/{document_id}/artifacts/{artifact_id}", response_model=GenerationArtifactResponse)
async def get_artifact(document_id: str, artifact_id: str, request: Request) -> GenerationArtifactResponse:
    settings = get_settings()
    document = await _ready_document(request, document_id)
    if not ObjectId.is_valid(artifact_id):
        raise HTTPException(status_code=404, detail="Generated content not found.")
    record = await request.app.state.generated_artifacts.find_one({
        "_id": ObjectId(artifact_id),
        "document_id": document["_id"],
        "owner_id": request.state.owner_id,
        "document_sha256": document["sha256"],
    })
    if record is None:
        raise HTTPException(status_code=404, detail="Generated content not found.")
    return _artifact_response(record)
