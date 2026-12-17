"""Provider-neutral AI entry points: Google Gemini (cloud) or Ollama (local)."""

from contextlib import asynccontextmanager

from app.core.settings import Settings
from app.services.gemini import GeminiServiceError, gemini_client
from app.services.gemini import generate_json as gemini_generate_json
from app.services.local_ai import generate_json_local, local_client


def ai_is_configured(settings: Settings) -> bool:
    return settings.ai_configured


def ai_not_configured_message(settings: Settings) -> str:
    if settings.ai_provider == "ollama":
        return "Local AI is not configured. Check OLLAMA_CHAT_MODEL and OLLAMA_EMBEDDING_MODEL in backend/.env."
    return "AI is not configured. Set GEMINI_API_KEY in backend/.env or set AI_PROVIDER=ollama."


def local_fallback_settings(settings: Settings) -> Settings:
    return settings.model_copy(update={"ai_provider": "ollama"})


def should_fallback_to_local(settings: Settings, error: GeminiServiceError) -> bool:
    if settings.ai_provider != "gemini" or not settings.ai_fallback_enabled:
        return False
    if not settings.ollama_chat_model.strip() or not settings.ollama_embedding_model.strip():
        return False
    # Do not hide invalid credentials, malformed requests, or context-limit errors.
    return error.status_code in {429, 503} or (
        error.status_code == 502 and "model is unavailable" in error.detail.lower()
    )


@asynccontextmanager
async def ai_client(settings: Settings):
    if not settings.ai_configured:
        raise GeminiServiceError(503, ai_not_configured_message(settings))
    if settings.ai_provider == "ollama":
        async with local_client(settings) as client:
            yield client
    else:
        async with gemini_client(settings) as client:
            yield client


async def generate_text_json(
    client,
    settings: Settings,
    *,
    instructions: str,
    content: str,
    schema: dict,
    max_output_tokens: int,
) -> dict:
    if settings.ai_provider == "ollama":
        return await generate_json_local(
            client,
            settings,
            instructions=instructions,
            content=content,
            schema=schema,
            max_output_tokens=max_output_tokens,
        )
    return await gemini_generate_json(
        client,
        model=settings.gemini_chat_model,
        instructions=instructions,
        content=content,
        schema=schema,
        max_output_tokens=max_output_tokens,
        api_key=settings.gemini_api_key.get_secret_value() if settings.gemini_api_key else None,
    )
