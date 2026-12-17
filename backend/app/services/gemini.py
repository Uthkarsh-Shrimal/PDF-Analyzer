"""Shared Google Gemini client, structured generation, and safe error mapping."""

import json
import logging
import random
import re
import asyncio
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import AsyncIterator

from google import genai
from google.genai import errors, types
import httpx

from app.core.settings import Settings

logger = logging.getLogger("pagewise.gemini")
MAX_GEMINI_ATTEMPTS = 3
GEMINI_RETRY_BASE_SECONDS = 1.0
GEMINI_RETRY_MAX_SECONDS = 4.0


@dataclass
class GeminiServiceError(Exception):
    status_code: int
    detail: str


@asynccontextmanager
async def gemini_client(settings: Settings) -> AsyncIterator:
    if not settings.gemini_api_key:
        raise GeminiServiceError(503, "Gemini is not configured. Set GEMINI_API_KEY in backend/.env.")
    root_client = genai.Client(
        api_key=settings.gemini_api_key.get_secret_value(),
        http_options=types.HttpOptions(retry_options=types.HttpRetryOptions(attempts=1)),
    )
    try:
        async with root_client.aio as client:
            yield client
    finally:
        root_client.close()


def map_gemini_error(error: Exception) -> GeminiServiceError:
    """Translate provider failures into actionable, secret-safe API errors."""
    if isinstance(error, errors.APIError):
        status = int(getattr(error, "code", 0) or getattr(error, "status_code", 0) or 0)
        if status == 401:
            return GeminiServiceError(502, "Gemini rejected the API key. Check GEMINI_API_KEY in backend/.env.")
        if status == 403:
            return GeminiServiceError(502, "Gemini denied access to this model or API. Check the key's Google AI Studio project permissions.")
        if status == 400:
            return GeminiServiceError(502, "Gemini rejected the request. It may exceed the model context or output limit; verify the model and reduce the document section limits if needed.")
        if status == 404:
            return GeminiServiceError(502, "The configured Gemini model is unavailable. Check GEMINI_CHAT_MODEL and GEMINI_EMBEDDING_MODEL.")
        if status == 429:
            if _is_daily_quota_error(error):
                return GeminiServiceError(429, "Gemini quota is exhausted for this period. Review the project quota in Google AI Studio and retry after it resets.")
            return GeminiServiceError(429, "Gemini rate limit reached. The request was retried briefly; wait and try again or review the Google AI Studio rate limits.")
        if status == 500 and _is_context_limit_error(_provider_message(error)):
            return GeminiServiceError(413, "Gemini rejected the request because it exceeded a context or token limit. Reduce the document section or output size and retry.")
        if status in (408, 500, 502, 503, 504):
            return GeminiServiceError(503, "Gemini is temporarily unavailable. Please retry shortly.")
        return GeminiServiceError(502, "Gemini could not complete this request. Check the model configuration and retry.")
    # Network/timeout errors from the SDK are deliberately kept generic; provider
    # exception strings can contain request metadata and must not reach clients.
    if isinstance(error, (TimeoutError, ConnectionError, OSError, httpx.HTTPError)):
        return GeminiServiceError(503, "Could not connect to Gemini. Check the network and retry.")
    return GeminiServiceError(502, "Gemini could not complete this request. Please retry.")


def _provider_message(error: Exception) -> str:
    return str(getattr(error, "message", None) or error)


def _is_daily_quota_error(error: Exception) -> bool:
    message = _provider_message(error).lower()
    daily_quota_phrases = (
        "daily quota", "per day", "per-day", "quota resets", "quota is exhausted",
        "exceeded your current quota", "quota has been exceeded", "free tier quota",
    )
    return any(phrase in message for phrase in daily_quota_phrases)


def _is_context_limit_error(message: str) -> bool:
    text = message.lower()
    return any(term in text for term in ("context length", "context window", "input token", "token limit", "too many tokens", "maximum context"))


def _is_temporary_failure(error: Exception) -> bool:
    if isinstance(error, (httpx.HTTPError, TimeoutError, ConnectionError, OSError)):
        return True
    if not isinstance(error, errors.APIError):
        return False
    status = int(getattr(error, "code", 0) or getattr(error, "status_code", 0) or 0)
    if status in (408, 500, 502, 503, 504):
        return not (status == 500 and _is_context_limit_error(_provider_message(error)))
    if status == 429:
        message = _provider_message(error).lower()
        if _is_daily_quota_error(error) or "quota exceeded" in message or "quota is exhausted" in message:
            return False
        return any(term in message for term in ("rate limit", "requests per minute", "tokens per minute", "too many requests", "retry in", "retry after", "per second"))
    return False


def _redact_provider_message(message: str, api_key: str | None) -> str:
    redacted = message
    if api_key:
        redacted = redacted.replace(api_key, "[REDACTED]")
    redacted = re.sub(r"(?i)([?&]?(?:key|api_key|gemini_api_key)=)[^&\s]+", r"\1[REDACTED]", redacted)
    redacted = re.sub(r"AIza[\w-]{20,}", "[REDACTED]", redacted)
    return redacted[:1200]


async def run_gemini(request_factory, *, model: str, operation: str, api_key: str | None = None):
    """Call Gemini with at most two short, exponential-backoff retries."""
    for attempt in range(1, MAX_GEMINI_ATTEMPTS + 1):
        try:
            return await request_factory()
        except (errors.APIError, httpx.HTTPError, TimeoutError, ConnectionError, OSError) as error:
            retryable = _is_temporary_failure(error)
            status = int(getattr(error, "code", 0) or getattr(error, "status_code", 0) or 0) or None
            provider_status = getattr(error, "status", None)
            message = _redact_provider_message(_provider_message(error), api_key)
            will_retry = retryable and attempt < MAX_GEMINI_ATTEMPTS
            logger.warning(
                "Gemini request failed operation=%s model=%s http_status=%s gemini_status=%s temporary=%s attempt=%s/%s message=%s",
                operation, model, status, provider_status, retryable, attempt, MAX_GEMINI_ATTEMPTS, message,
            )
            if not will_retry:
                raise map_gemini_error(error) from error
            delay = min(GEMINI_RETRY_BASE_SECONDS * (2 ** (attempt - 1)), GEMINI_RETRY_MAX_SECONDS)
            response = getattr(error, "response", None)
            retry_after = getattr(response, "headers", {}).get("retry-after") if response is not None else None
            if retry_after:
                try:
                    delay = min(max(float(retry_after), delay), GEMINI_RETRY_MAX_SECONDS)
                except (TypeError, ValueError):
                    pass
            await asyncio.sleep(delay + random.uniform(0, min(0.1, delay / 4)))


def _supported_schema(schema: dict) -> dict:
    """Keep to the JSON Schema subset supported by Gemini structured output."""
    unsupported = {"additionalProperties", "minItems", "maxItems", "minimum", "maximum"}
    if isinstance(schema, dict):
        return {
            key: _supported_schema(value) if isinstance(value, (dict, list)) else value
            for key, value in schema.items()
            if key not in unsupported
        }
    if isinstance(schema, list):
        return [_supported_schema(value) for value in schema]
    return schema


async def generate_json(
    client,
    *,
    model: str,
    instructions: str,
    content: str,
    schema: dict,
    max_output_tokens: int,
    api_key: str | None = None,
) -> dict:
    response = await run_gemini(
        lambda: client.models.generate_content(
            model=model,
            contents=content,
            config=types.GenerateContentConfig(
                system_instruction=instructions,
                response_mime_type="application/json",
                response_schema=_supported_schema(schema),
                max_output_tokens=max_output_tokens,
                temperature=0.2,
            ),
        ),
        model=model,
        operation="structured_generation",
        api_key=api_key,
    )
    response_text = getattr(response, "text", None)
    try:
        parsed = json.loads(response_text)
    except (json.JSONDecodeError, TypeError) as error:
        raise ValueError("Gemini returned an unreadable structured response.") from error
    if not isinstance(parsed, dict):
        raise ValueError("Gemini returned an invalid structured response.")
    return parsed
