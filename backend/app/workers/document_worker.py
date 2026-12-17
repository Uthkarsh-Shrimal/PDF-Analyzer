import asyncio
import logging
from datetime import datetime, timedelta, timezone

import pymupdf
from bson import ObjectId
from pymongo import AsyncMongoClient

from app.core.settings import get_settings
from app.services.document_jobs import claim_text_extraction_job
from app.services.page_text_extraction import extract_page_text, get_native_text, page_needs_ocr
from app.services.document_storage import resolve_storage_dir

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
logger = logging.getLogger("pagewise.document_worker")


async def process_job(database, job: dict) -> None:
    document_id: ObjectId = job["document_id"]
    migration = await database.auth_migrations.find_one({"_id": "legacy-owner-claim", "status": "running"}, {"_id": 1})
    if migration is not None:
        await database.jobs.update_one(
            {"_id": job["_id"]},
            {"$set": {"status": "queued", "updated_at": datetime.now(timezone.utc)}, "$unset": {"locked_until": ""}},
        )
        return
    document = await database.documents.find_one({"_id": document_id})
    if document is None or document.get("status") == "deleting":
        await database.jobs.update_one(
            {"_id": job["_id"]},
            {"$set": {"status": "cancelled", "updated_at": datetime.now(timezone.utc)}, "$unset": {"locked_until": ""}},
        )
        return

    settings = get_settings()
    path = resolve_storage_dir(settings.storage_dir) / document["stored_file_key"]
    total_pages = int(document["page_count"])
    now = datetime.now(timezone.utc)
    processing_start = await database.documents.update_one(
        {"_id": document_id, "status": {"$in": ["queued", "processing"]}},
        {
            "$set": {
                "status": "processing",
                "processing_progress": 0,
                "processing_stage": "extracting",
                "pages_with_text": 0,
                "ocr_status": "pending",
                "ocr_pages_total": 0,
                "ocr_pages_processed": 0,
                "ocr_pages_failed": 0,
                "processing_error": None,
            }
        },
    )
    if processing_start.matched_count == 0:
        await database.jobs.update_one(
            {"_id": job["_id"]},
            {"$set": {"status": "cancelled", "updated_at": datetime.now(timezone.utc)}, "$unset": {"locked_until": ""}},
        )
        return
    await database.pages.delete_many({"document_id": document_id})

    try:
        with pymupdf.open(path) as pdf:
            if pdf.needs_pass:
                raise ValueError("The PDF is password protected.")
            if pdf.page_count != total_pages:
                raise ValueError("The PDF page count changed after upload.")

            for index, page in enumerate(pdf, start=1):
                native_text = get_native_text(page)
                should_ocr = page_needs_ocr(page, native_text, settings.ocr_min_native_characters)
                current_document = await database.documents.find_one(
                    {"_id": document_id, "status": "processing"}, {"_id": 1}
                )
                if current_document is None:
                    await database.jobs.update_one(
                        {"_id": job["_id"]},
                        {"$set": {"status": "cancelled", "updated_at": datetime.now(timezone.utc)}, "$unset": {"locked_until": ""}},
                    )
                    return
                if should_ocr:
                    await database.documents.update_one(
                        {"_id": document_id, "status": "processing"},
                        {
                            "$set": {"processing_stage": "ocr", "ocr_status": "processing"},
                            "$inc": {"ocr_pages_total": 1},
                        },
                    )
                extracted = extract_page_text(
                    page,
                    native_text=native_text,
                    should_ocr=should_ocr,
                    language=settings.ocr_language,
                    dpi=settings.ocr_dpi,
                    tessdata_dir=settings.ocr_tessdata_dir,
                )
                await database.pages.replace_one(
                    {"document_id": document_id, "page_number": index},
                    {
                        "document_id": document_id,
                        "owner_id": document["owner_id"],
                        "page_number": index,
                        "text": extracted.text,
                        "text_source": extracted.text_source,
                        "has_text": extracted.has_text,
                        "character_count": len(extracted.text),
                        "ocr_attempted": extracted.ocr_attempted,
                        "ocr_error": extracted.ocr_error,
                        "created_at": now,
                    },
                    upsert=True,
                )
                completed_at = datetime.now(timezone.utc)
                progress_update = await database.documents.update_one(
                    {"_id": document_id, "status": "processing"},
                    {
                        "$set": {
                            "processing_progress": index,
                            "processing_stage": "extracting",
                            "processed_at": completed_at if index == total_pages else None,
                        },
                        **(
                            {
                                "$inc": {
                                    "ocr_pages_processed": 1,
                                    "ocr_pages_failed": 1 if extracted.ocr_error else 0,
                                }
                            }
                            if extracted.ocr_attempted
                            else {}
                        ),
                    },
                )
                if progress_update.modified_count == 0:
                    await database.jobs.update_one(
                        {"_id": job["_id"]},
                        {"$set": {"status": "cancelled", "updated_at": completed_at}, "$unset": {"locked_until": ""}},
                    )
                    return
                await database.jobs.update_one(
                    {"_id": job["_id"]},
                    {
                        "$set": {
                            "locked_until": completed_at + timedelta(minutes=5),
                            "updated_at": completed_at,
                        }
                    },
                )

        extracted_pages = await database.pages.count_documents({"document_id": document_id, "has_text": True})
        current_document = await database.documents.find_one(
            {"_id": document_id, "status": "processing"},
            {"ocr_pages_total": 1, "ocr_pages_processed": 1, "ocr_pages_failed": 1},
        )
        if current_document is None:
            return
        ocr_pages_total = current_document.get("ocr_pages_total", 0)
        ocr_pages_failed = current_document.get("ocr_pages_failed", 0)
        ocr_status = (
            "not_needed" if ocr_pages_total == 0 else "partial" if ocr_pages_failed else "complete"
        )
        completed_update = await database.documents.update_one(
            {"_id": document_id, "status": "processing"},
            {
                "$set": {
                    "status": "ready",
                    "processing_progress": total_pages,
                    "processing_stage": "complete",
                    "ocr_status": ocr_status,
                    "pages_with_text": extracted_pages,
                    "processed_at": datetime.now(timezone.utc),
                },
                "$unset": {"processing_error": ""},
            },
        )
        if completed_update.modified_count == 0:
            await database.jobs.update_one(
                {"_id": job["_id"]},
                {"$set": {"status": "cancelled", "updated_at": datetime.now(timezone.utc)}, "$unset": {"locked_until": ""}},
            )
            return
        await database.jobs.update_one(
            {"_id": job["_id"]},
            {
                "$set": {"status": "completed", "updated_at": datetime.now(timezone.utc)},
                "$unset": {"locked_until": ""},
            },
        )
        logger.info(
            "Extracted text for document %s (%s pages; OCR %s/%s, %s failed)",
            document_id,
            total_pages,
            current_document.get("ocr_pages_processed", 0),
            ocr_pages_total,
            ocr_pages_failed,
        )
    except Exception as exc:
        logger.exception("Text extraction failed for document %s", document_id)
        await database.documents.update_one(
            {"_id": document_id, "status": {"$ne": "deleting"}},
            {
                "$set": {
                    "status": "failed",
                    "processing_stage": "failed",
                    "ocr_status": "failed",
                    "processing_error": str(exc)[:500],
                }
            },
        )
        await database.jobs.update_one(
            {"_id": job["_id"]},
            {
                "$set": {"status": "failed", "error": str(exc)[:500], "updated_at": datetime.now(timezone.utc)},
                "$unset": {"locked_until": ""},
            },
        )


async def run_worker() -> None:
    settings = get_settings()
    client = AsyncMongoClient(settings.mongodb_uri, serverSelectionTimeoutMS=5000, tz_aware=True)
    database = client[settings.mongodb_database]
    await client.admin.command("ping")
    logger.info("Document worker started")
    try:
        while True:
            job = await claim_text_extraction_job(database.jobs)
            if job is None:
                await asyncio.sleep(1)
                continue
            await process_job(database, job)
    finally:
        await client.close()


if __name__ == "__main__":
    try:
        asyncio.run(run_worker())
    except KeyboardInterrupt:
        logger.info("Document worker stopped")
