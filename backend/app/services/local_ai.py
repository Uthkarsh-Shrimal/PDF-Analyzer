"""Local AI provider backed by an Ollama server (no API key required)."""

import json
import logging
import math
from contextlib import asynccontextmanager

import httpx

from app.core.settings import Settings
from app.services.gemini import GeminiServiceError

logger = logging.getLogger("pagewise.local_ai")


class LocalAIClient:
    def __init__(self, http: httpx.AsyncClient, settings: Settings):
        self.http = http
        self.settings = settings


@asynccontextmanager
async def local_client(settings: Settings):
    timeout = httpx.Timeout(settings.ollama_timeout_seconds, connect=5.0)
    async with httpx.AsyncClient(base_url=settings.ollama_base_url.rstrip("/"), timeout=timeout) as http:
        yield LocalAIClient(http, settings)


def _map_local_error(error: Exception, settings: Settings) -> GeminiServiceError:
    if isinstance(error, httpx.HTTPStatusError):
        status = error.response.status_code
        try:
            body = error.response.text
        except Exception:
            body = ""
        logger.warning("Local AI request failed status=%s body=%s", status, body[:300])
        if status == 404:
            return GeminiServiceError(
                502,
                "The configured local model is not available in Ollama. Check OLLAMA_CHAT_MODEL and "
                "OLLAMA_EMBEDDING_MODEL, then run 'ollama list'.",
            )
        if status == 400:
            return GeminiServiceError(
                502,
                "Ollama rejected the request. The model may not support structured output or the input "
                "may exceed its context window; try a smaller document or increase OLLAMA_NUM_CTX.",
            )
        if status == 500:
            lowered = body.lower()
            if "context" in lowered or "too large" in lowered or "exceeds" in lowered:
                return GeminiServiceError(
                    413,
                    "The request exceeds the local model's context window. Increase OLLAMA_NUM_CTX or reduce "
                    "generation section limits in backend/.env.",
                )
            return GeminiServiceError(503, "The local model failed to process this request. Check the Ollama server logs.")
        return GeminiServiceError(502, f"Ollama returned HTTP {status}.")
    if isinstance(error, (httpx.HTTPError, TimeoutError, ConnectionError, OSError)):
        return GeminiServiceError(
            503,
            "Could not connect to the local AI server at "
            f"{settings.ollama_base_url}. Make sure Ollama is running ('ollama serve').",
        )
    return GeminiServiceError(502, "The local AI request could not be completed.")


async def _post_json(client: LocalAIClient, path: str, payload: dict, settings: Settings) -> dict:
    try:
        response = await client.http.post(path, json=payload)
        response.raise_for_status()
        return response.json()
    except httpx.HTTPStatusError as error:
        raise _map_local_error(error, settings) from error
    except (httpx.HTTPError, TimeoutError, ConnectionError, OSError) as error:
        raise _map_local_error(error, settings) from error


def _parse_json_object(raw_text: str | None) -> dict:
    if not isinstance(raw_text, str) or not raw_text.strip():
        raise ValueError("The local model returned an empty structured response.")
    text = raw_text.strip()
    if text.startswith("```"):
        text = text.strip("`")
        if text.lower().startswith("json"):
            text = text[4:]
        text = text.strip()
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError as error:
        raise ValueError("The local model returned an unreadable structured response.") from error
    if not isinstance(parsed, dict):
        raise ValueError("The local model returned an invalid structured response.")
    return parsed


async def generate_json_local(
    client: LocalAIClient,
    settings: Settings,
    *,
    instructions: str,
    content: str,
    schema: dict,
    max_output_tokens: int,
) -> dict:
    schema_text = json.dumps(schema, ensure_ascii=False)
    system_prompt = (
        f"{instructions}\n\nRespond with a single valid JSON object only, matching this JSON schema exactly:\n{schema_text}"
    )
    base_payload = {
        "model": settings.ollama_chat_model,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": content},
        ],
        "stream": False,
        "options": {
            "temperature": 0.2,
            "num_predict": max_output_tokens,
            "num_ctx": settings.ollama_num_ctx,
        },
    }
    model_label = settings.ollama_chat_model
    try:
        data = await _post_json(
            client,
            "/api/chat",
            {**base_payload, "format": schema},
            settings,
        )
    except GeminiServiceError as error:
        # Some local models/templates reject JSON-schema grammars; fall back to plain JSON mode.
        if error.status_code == 502 and "rejected the request" in error.detail:
            logger.info("Schema format rejected by Ollama model=%s; retrying with json mode", model_label)
            data = await _post_json(client, "/api/chat", {**base_payload, "format": "json"}, settings)
        else:
            raise
    message = data.get("message") if isinstance(data, dict) else None
    raw_text = message.get("content") if isinstance(message, dict) else None
    return _parse_json_object(raw_text)


async def embed_texts_local(
    client: LocalAIClient,
    settings: Settings,
    texts: list[str],
    *,
    task_type: str,
) -> list[list[float]]:
    model = settings.ollama_embedding_model
    expected_dimensions = settings.ollama_embedding_dimensions
    vectors: list[list[float]] = []
    try:
        data = await _post_json(
            client,
            "/api/embed",
            {"model": model, "input": texts, "truncate": True},
            settings,
        )
        embeddings = data.get("embeddings") if isinstance(data, dict) else None
        if isinstance(embeddings, list):
            vectors = [list(map(float, vector)) for vector in embeddings]
    except GeminiServiceError as error:
        # Older Ollama versions lack /api/embed; fall back to /api/embeddings one text at a time.
        if error.status_code != 502:
            raise
        for text in texts:
            legacy = await _post_json(client, "/api/embeddings", {"model": model, "prompt": text}, settings)
            vectors.append(list(map(float, legacy.get("embedding") or [])))

    normalized: list[list[float]] = []
    for vector in vectors:
        norm = math.sqrt(math.fsum(value * value for value in vector))
        normalized.append([value / norm for value in vector] if norm else vector)
    if len(normalized) != len(texts) or any(len(vector) != expected_dimensions for vector in normalized):
        found = {len(vector) for vector in normalized}
        raise ValueError(
            f"The embedding model '{model}' returned unexpected vector dimensions {sorted(found) or 'none'}; "
            f"expected {expected_dimensions}. Set OLLAMA_EMBEDDING_DIMENSIONS to match the model."
        )
    return normalized
