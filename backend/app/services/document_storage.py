import hashlib
from pathlib import Path
from uuid import uuid4

import pymupdf
from fastapi import HTTPException, UploadFile

PDF_SIGNATURE = b"%PDF-"
CHUNK_SIZE = 1024 * 1024


def resolve_storage_dir(configured_path: Path) -> Path:
    if configured_path.is_absolute():
        return configured_path
    backend_root = Path(__file__).resolve().parents[2]
    return backend_root / configured_path


async def store_pdf(
    upload: UploadFile,
    configured_path: Path,
    max_size_bytes: int,
    max_pages: int,
) -> dict[str, str | int]:
    original_filename = Path(upload.filename or "").name.strip()
    if not original_filename or Path(original_filename).suffix.lower() != ".pdf":
        raise HTTPException(status_code=415, detail="Please choose a PDF file.")

    storage_dir = resolve_storage_dir(configured_path)
    storage_dir.mkdir(parents=True, exist_ok=True)
    key = f"{uuid4().hex}.pdf"
    temp_path = storage_dir / f".{key}.part"
    final_path = storage_dir / key
    digest = hashlib.sha256()
    size = 0

    try:
        first_bytes = await upload.read(1024)
        if PDF_SIGNATURE not in first_bytes:
            raise HTTPException(status_code=415, detail="The uploaded file is not a valid PDF.")

        with temp_path.open("wb") as destination:
            destination.write(first_bytes)
            digest.update(first_bytes)
            size += len(first_bytes)
            if size > max_size_bytes:
                raise HTTPException(status_code=413, detail="The PDF exceeds the upload size limit.")

            while chunk := await upload.read(CHUNK_SIZE):
                size += len(chunk)
                if size > max_size_bytes:
                    raise HTTPException(status_code=413, detail="The PDF exceeds the upload size limit.")
                destination.write(chunk)
                digest.update(chunk)

        if size == 0:
            raise HTTPException(status_code=400, detail="The uploaded file is empty.")

        try:
            with pymupdf.open(temp_path) as pdf:
                if pdf.needs_pass:
                    raise HTTPException(status_code=422, detail="Password-protected PDFs are not supported yet.")
                page_count = pdf.page_count
                if page_count < 1:
                    raise HTTPException(status_code=422, detail="The PDF contains no pages.")
                if page_count > max_pages:
                    raise HTTPException(status_code=413, detail=f"The PDF exceeds the {max_pages:,}-page limit.")
        except HTTPException:
            raise
        except (pymupdf.FileDataError, ValueError, RuntimeError) as exc:
            raise HTTPException(status_code=415, detail="The file could not be opened as a PDF.") from exc

        temp_path.replace(final_path)
        return {
            "stored_file_key": key,
            "original_filename": original_filename,
            "file_size_bytes": size,
            "page_count": page_count,
            "sha256": digest.hexdigest(),
        }
    except Exception:
        temp_path.unlink(missing_ok=True)
        final_path.unlink(missing_ok=True)
        raise
