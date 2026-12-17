from datetime import datetime, timezone

from bson import ObjectId
from pymongo import ReturnDocument


async def queue_text_extraction(jobs, document_id: ObjectId) -> None:
    now = datetime.now(timezone.utc)
    await jobs.update_one(
        {"document_id": document_id, "job_type": "extract_text"},
        {
            "$setOnInsert": {
                "document_id": document_id,
                "job_type": "extract_text",
                "status": "queued",
                "attempts": 0,
                "created_at": now,
            },
            "$set": {"updated_at": now},
        },
        upsert=True,
    )


async def claim_text_extraction_job(jobs, lease_seconds: int = 300) -> dict | None:
    now = datetime.now(timezone.utc)
    return await jobs.find_one_and_update(
        {
            "job_type": "extract_text",
            "$or": [
                {"status": "queued"},
                {"status": "running", "locked_until": {"$lte": now}},
            ],
        },
        {
            "$set": {
                "status": "running",
                "locked_until": datetime.fromtimestamp(now.timestamp() + lease_seconds, timezone.utc),
                "updated_at": now,
            },
            "$inc": {"attempts": 1},
        },
        sort=[("created_at", 1)],
        return_document=ReturnDocument.AFTER,
    )
