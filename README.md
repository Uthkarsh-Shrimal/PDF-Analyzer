# Pagewise

A full-stack AI PDF analyzer built with React, TypeScript, Vite, Tailwind CSS, FastAPI, PyMuPDF, Tesseract OCR, Google Gemini, and MongoDB. The project includes grounded AI chat, OCR document processing, summaries, smart notes, and question generation.

## Requirements

- Node.js 22.13+
- Python 3.11+
- Chrome 125+ or a current version of another major browser for the PDF viewer

## Run the frontend

```powershell
cd frontend
npm install
npm run dev
```

Vite prints the local URL (normally `http://localhost:5173`). To create and inspect a production build, run `npm run build`.

## Run the backend

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
Copy-Item .env.example .env
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload
```

The API is available at `http://localhost:8000`; interactive API docs are at `/docs`. The health endpoint is `GET /api/v1/health`. MongoDB must be running locally or configured with an Atlas URI in `backend/.env`.

## Accounts and private data

All document, chat, viewer, and generated-artifact routes require an account. Register through `/register`; sign in at `/login`. Passwords use Argon2. The API issues a short-lived JWT in an HttpOnly, SameSite=Lax cookie (never local storage); logout revokes the account's current token version. State-changing requests are checked against `FRONTEND_ORIGINS`. In production, use HTTPS and set `APP_ENV=production` so the cookie is Secure.

Configure `JWT_SECRET_KEY` (at least 32 random characters), `JWT_EXPIRE_MINUTES` (default 60), and a separate `LEGACY_DATA_CLAIM_TOKEN` in `backend/.env`. Generate secrets from PowerShell using `python -c "import secrets; print(secrets.token_urlsafe(48))"` and `python -c "import secrets; print(secrets.token_urlsafe(32))"`. The `.env` file is ignored by Git.

The first account owns new uploads. To retain records previously assigned to `DEFAULT_OWNER_ID`, sign in, open **Settings → Import your existing library**, and enter `LEGACY_DATA_CLAIM_TOKEN`. The one-time operation claims documents, extracted pages, vector chunks, saved artifacts, and MongoDB conversations; it does not delete records. Any earlier chat that existed only in browser page state was never stored and cannot be migrated. User and owner indexes are created at API startup. Each protected request validates the active account and token version, and every document, PDF, page, chat, and artifact query filters by that user's owner ID. Another user's IDs return not found.

In a third terminal, run the document worker so uploaded PDFs are extracted page by page:

```powershell
cd backend
.\.venv\Scripts\python.exe -m app.workers.document_worker
```

Run these commands from the `backend` directory so Python resolves the `app` package and uses the dependencies installed in that environment. If PowerShell reports that an activation script is missing, skip activation and invoke `.\.venv\Scripts\python.exe` directly as shown. To diagnose a missing PyMuPDF import, run `.\.venv\Scripts\python.exe -c "import pymupdf; print(pymupdf.VersionBind)"` and install `requirements.txt` with that same interpreter.

## Project structure

```text
frontend/          React application and design system
backend/app/       FastAPI app, versioned routes, settings, and error handling
```

See `frontend/src` for page features, shared layout, reusable UI components, and theme styles. Backend configuration is in `backend/app/core` and routes are in `backend/app/api`.

## Configuration

Frontend: copy `frontend/.env.example` to `frontend/.env.local` if you need to change `VITE_API_BASE_URL` (defaults to `http://localhost:8000/api/v1`).

Backend: copy `backend/.env.example` to `backend/.env`. Configure `MONGODB_URI`, `MONGODB_DATABASE`, `STORAGE_DIR`, and upload limits there. Original PDFs are stored under `backend/storage` by default and document metadata is stored in MongoDB.

### OCR configuration

Install Tesseract OCR and its language data on the host running the document worker. PyMuPDF calls the Tesseract OCR engine through `Page.get_textpage_ocr`; no separate Python OCR wrapper is required. The worker uses `OCR_LANGUAGE=eng`, `OCR_DPI=180`, and OCRs pages with fewer than `OCR_MIN_NATIVE_CHARACTERS=40` meaningful native characters only when the page contains images or drawings. It processes pages incrementally and caps OCR rendering at eight megapixels to limit memory use. Set `OCR_TESSDATA_DIR` in `backend/.env` if PyMuPDF cannot find the Tesseract language data automatically, for example:

```dotenv
OCR_LANGUAGE=eng
OCR_DPI=180
OCR_MIN_NATIVE_CHARACTERS=40
OCR_TESSDATA_DIR=C:/Program Files/Tesseract-OCR/tessdata
```

Tesseract accepts `+`-separated language codes, such as `eng+hin`; install the corresponding `.traineddata` files with Tesseract. The worker handles OCR errors per page, keeps any available native text, and continues the document job. Run one document worker process to keep large-document processing sequential on memory-constrained computers.

## Current scope

- Login, registration, personal dashboard, My Documents, AI Chat, Summaries, Notes, Question Generator, and account Settings pages
- Responsive navigation, light/dark theme, reusable UI primitives, and document history from the API
- PDF upload validation, local file storage, MongoDB document and page records, page-by-page native extraction and OCR fallback, OCR progress and page provenance, PDF viewing, and deletion
- FastAPI health check, configurable CORS, cookie-based authentication, grounded chat, and structured summary, note, and question generation with per-user persistence

The PDF viewer is lazy-loaded so the PDF.js engine is downloaded only when a user opens a document.

### Grounded AI chat

Gemini is the default AI provider. Set `AI_PROVIDER=gemini` and `GEMINI_API_KEY` in `backend/.env`; text generation defaults to `gemini-3.5-flash-lite` and embeddings to `gemini-embedding-001` (768 dimensions). Configure these with `GEMINI_CHAT_MODEL` and `GEMINI_EMBEDDING_MODEL`. By default, document chat can use Ollama when Gemini is rate limited or temporarily unavailable. Set `AI_FALLBACK_ENABLED=false` to disable this behavior.

To use Ollama as the only provider, set `AI_PROVIDER=ollama`. The default local chat model is `llama3.1:8b`, with `nomic-embed-text` for embeddings. Pull both with `ollama pull llama3.1:8b` and `ollama pull nomic-embed-text`. Gemini credentials stay in the backend environment and are never sent to the frontend.

The first chat request with a provider rebuilds that document's vector index from its extracted page text using that provider's embeddings. Vector chunks carry provider, model, model version, and dimension metadata; queries never mix embeddings from different providers. Switching providers preserves PDFs, extracted pages, OCR data, and chat history. Previously generated artifacts remain available; new generation uses provider-specific cache keys. Chat retrieves relevant excerpts, returns validated page citations, and declines to answer when evidence is insufficient. The API requires an authenticated account; legacy documents remain available for explicit one-time claiming as described above.

Create or obtain an API key in [Google AI Studio](https://aistudio.google.com/apikey), then set these backend-only entries in `backend/.env`:

```dotenv
GEMINI_API_KEY=your_google_ai_studio_key
GEMINI_CHAT_MODEL=gemini-3.5-flash-lite
GEMINI_EMBEDDING_MODEL=gemini-embedding-001
```

Google's current model catalog lists Gemini 3.5 Flash-Lite and `gemini-embedding-001`; free-tier availability and quota depend on the Google AI Studio account and region. Review the current [model catalog](https://ai.google.dev/gemini-api/docs/models), [pricing and free-tier limits](https://ai.google.dev/gemini-api/docs/pricing), and [embedding API guide](https://ai.google.dev/gemini-api/docs/embeddings). A configured model can still be denied by account quota or access; API errors are surfaced with a specific explanation and are never replaced by mock output.

## Document API

- `POST /api/v1/auth/register` — create an account
- `POST /api/v1/auth/login` — sign in and set an HttpOnly session cookie
- `POST /api/v1/auth/logout` — revoke the session
- `GET/PATCH /api/v1/auth/me` — read or update the authenticated profile
- `POST /api/v1/auth/claim-legacy-data` — one-time migration of the existing local library
- `POST /api/v1/documents` — upload a PDF as multipart form field `file` (authenticated)
- `GET /api/v1/documents?limit=50&offset=0` — list the authenticated user's documents
- `GET /api/v1/documents/{id}/status` — poll extraction status and per-page progress
- `GET /api/v1/documents/{id}/file` — stream the authorized PDF with byte-range support for the viewer
- `GET /api/v1/documents/{id}` — fetch document details
- `GET /api/v1/documents/{id}/pages/{page_number}` — fetch extracted text for one page
- `POST /api/v1/documents/{id}/chat` — ask a grounded question with source page references
- `GET /api/v1/documents/{id}/conversations` and `GET /api/v1/documents/{id}/conversations/{conversation_id}` — access the authenticated user's saved chat history
- `POST /api/v1/documents/{id}/summaries` — generate short, detailed, or section-wise summaries
- `POST /api/v1/documents/{id}/notes` — generate structured study or exam notes
- `POST /api/v1/documents/{id}/questions` — generate MCQ, short-answer, and descriptive questions
- `GET /api/v1/documents/{id}/artifacts?type=summary|notes|questions` — list saved generated results
- `GET /api/v1/documents/{id}/artifacts/{artifact_id}` — fetch a saved result
- `DELETE /api/v1/documents/{id}` — delete the record and stored file

Uploads are limited to 50 MB and 1,000 pages by default. Adjust these values in `backend/.env`.
New uploads enter `queued` status until the worker starts. Processing status reports page progress, OCR state, OCR pages attempted, and OCR failures. Page records preserve one-based PDF page numbers and identify text as `native`, `ocr`, or `none`; failed OCR attempts also include an error and retain any available native text.

Run the backend regression tests from `backend` with `.\.venv\Scripts\python.exe -m unittest discover -s tests -v`. OCR fixtures cover native, scanned, mixed, blank, and low-resolution PDFs. Automated Gemini regression tests mock SDK response objects and make no API calls. After configuring a key, run `\.venv\Scripts\python.exe scripts\gemini_smoke.py` to make real generation and embedding requests; the script prints only status and vector dimensions, never the key or content.




### Generated study content

Summary, note, and question generation uses the extracted native/OCR page text, splits it into bounded page-labeled sections, and merges intermediate evidence when needed. Structured AI outputs carry original PDF page references; the backend removes citations outside the cited evidence and does not retain provider-side responses. Results are saved in MongoDB by document version and generation settings so repeating the same request reuses the saved result. The default limit is 240 source sections; unusually large files return a clear 413 response instead of silently omitting content. Configure section limits with `GENERATION_SECTION_CHARACTERS`, `GENERATION_REDUCE_CHARS`, `GENERATION_FINAL_CONTEXT_CHARS`, and `GENERATION_MAX_SECTIONS` in `backend/.env`.

Run backend tests from `backend` with `.\.venv\Scripts\python.exe -m unittest discover -s tests -v`. Generation tests use valid PDFs with a mocked Gemini SDK client so they incur no API calls; separate local PDF integration checks exercised both native text and OCR extraction.

