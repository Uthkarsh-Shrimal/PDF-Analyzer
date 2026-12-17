from datetime import datetime, timezone
from typing import Any

from fastapi import FastAPI
from pymongo import ASCENDING, DESCENDING, AsyncMongoClient

from app.core.settings import Settings
from app.services.document_jobs import queue_text_extraction


async def connect_to_mongo(app: FastAPI, settings: Settings) -> None:
    client = AsyncMongoClient(settings.mongodb_uri, serverSelectionTimeoutMS=5000, tz_aware=True)
    await client.admin.command("ping")
    database = client[settings.mongodb_database]
    await database.users.create_index([("email", ASCENDING)], unique=True)
    await database.users.create_index([("is_active", ASCENDING), ("created_at", DESCENDING)])
    await database.documents.create_index([("owner_id", ASCENDING), ("created_at", DESCENDING)])
    await database.documents.create_index([("owner_id", ASCENDING), ("sha256", ASCENDING)])
    await database.documents.create_index([("owner_id", ASCENDING), ("folder_id", ASCENDING), ("created_at", DESCENDING)])
    await database.documents.create_index([("owner_id", ASCENDING), ("is_favorite", ASCENDING), ("last_viewed_at", DESCENDING)])
    await database.folders.create_index([("owner_id", ASCENDING), ("parent_id", ASCENDING), ("name", ASCENDING)], unique=True)
    await database.folders.create_index([("owner_id", ASCENDING), ("updated_at", DESCENDING)])
    await database.pages.create_index([("document_id", ASCENDING), ("page_number", ASCENDING)], unique=True)
    await database.pages.create_index([("owner_id", ASCENDING), ("document_id", ASCENDING)])
    await database.pages.create_index([("text", "text")], name="page_text_search")
    await database.jobs.create_index([("document_id", ASCENDING), ("job_type", ASCENDING)], unique=True)
    await database.jobs.create_index([("status", ASCENDING), ("created_at", ASCENDING)])
    chunk_indexes = await database.document_chunks.list_indexes()
    legacy_chunk_keys = [
        ("document_id", ASCENDING),
        ("owner_id", ASCENDING),
        ("document_sha256", ASCENDING),
        ("embedding_model", ASCENDING),
        ("chunk_index", ASCENDING),
    ]
    previous_chunk_keys = [
        ("document_id", ASCENDING),
        ("owner_id", ASCENDING),
        ("document_sha256", ASCENDING),
        ("embedding_provider", ASCENDING),
        ("embedding_model", ASCENDING),
        ("embedding_model_version", ASCENDING),
        ("embedding_dimension", ASCENDING),
        ("chunk_index", ASCENDING),
    ]
    async for index in chunk_indexes:
        if index.get("unique") and list(index.get("key", {}).items()) in (legacy_chunk_keys, previous_chunk_keys):
            await database.document_chunks.drop_index(index["name"])
    await database.document_chunks.create_index(
        [
            ("document_id", ASCENDING),
            ("owner_id", ASCENDING),
            ("document_sha256", ASCENDING),
            ("embedding_provider", ASCENDING),
            ("embedding_model", ASCENDING),
            ("embedding_model_version", ASCENDING),
            ("embedding_dimension", ASCENDING),
            ("rag_version", ASCENDING),
            ("chunk_index", ASCENDING),
        ],
        unique=True,
    )
    await database.document_chunks.create_index([("owner_id", ASCENDING), ("document_id", ASCENDING)])
    await database.document_chunks.create_index([
        ("document_id", ASCENDING), ("owner_id", ASCENDING), ("document_sha256", ASCENDING),
        ("embedding_provider", ASCENDING), ("embedding_model", ASCENDING),
        ("embedding_model_version", ASCENDING), ("embedding_dimension", ASCENDING),
        ("rag_version", ASCENDING), ("page_number", ASCENDING),
    ])
    await database.generated_artifacts.create_index(
        [
            ("owner_id", ASCENDING),
            ("document_id", ASCENDING),
            ("document_sha256", ASCENDING),
            ("type", ASCENDING),
            ("config_key", ASCENDING),
        ],
        unique=True,
    )
    await database.generated_artifacts.create_index([("owner_id", ASCENDING), ("document_id", ASCENDING), ("created_at", DESCENDING)])
    await database.conversations.create_index([("owner_id", ASCENDING), ("document_id", ASCENDING), ("updated_at", DESCENDING)])
    await database.ai_usage.create_index([("owner_id", ASCENDING), ("document_id", ASCENDING), ("created_at", DESCENDING)])
    await database.annotations.create_index([("owner_id", ASCENDING), ("document_id", ASCENDING), ("page_number", ASCENDING), ("created_at", ASCENDING)])
    await database.annotations.create_index([("owner_id", ASCENDING), ("document_id", ASCENDING), ("dedupe_key", ASCENDING)], unique=True)
    await database.auth_migrations.create_index([("status", ASCENDING), ("updated_at", DESCENDING)])
    app.state.mongo_client = client
    app.state.database = database
    app.state.documents = database.documents
    app.state.folders = database.folders
    app.state.pages = database.pages
    app.state.jobs = database.jobs
    app.state.document_chunks = database.document_chunks
    app.state.generated_artifacts = database.generated_artifacts
    app.state.users = database.users
    app.state.conversations = database.conversations
    app.state.ai_usage = database.ai_usage
    app.state.annotations = database.annotations
    app.state.auth_migrations = database.auth_migrations

    # Queue records created by the previous phase, whose status was `uploaded`.
    legacy_filter = {"status": "uploaded"}
    async for document in database.documents.find(legacy_filter):
        await database.documents.update_one(
            {"_id": document["_id"], "status": "uploaded"},
            {"$set": {"status": "queued", "processing_progress": 0}},
        )
        await queue_text_extraction(database.jobs, document["_id"])


async def close_mongo_connection(app: FastAPI) -> None:
    client: Any = getattr(app.state, "mongo_client", None)
    if client is not None:
        await client.close()
