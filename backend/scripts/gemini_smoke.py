"""Make small live Gemini generation and embedding requests, without printing secrets."""

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.settings import get_settings
from app.services.gemini import GeminiServiceError, gemini_client, run_gemini


async def main() -> int:
    settings = get_settings()
    if not settings.gemini_api_key:
        print("Text generation: FAILED (GEMINI_API_KEY is not configured)")
        print("Embedding generation: FAILED (GEMINI_API_KEY is not configured)")
        return 1

    generation_ok = False
    embedding_ok = False
    async with gemini_client(settings) as client:
        try:
            generated = await run_gemini(
                lambda: client.models.generate_content(
                    model=settings.gemini_chat_model,
                    contents="Reply with the single word READY.",
                    config={"max_output_tokens": 8, "temperature": 0},
                ),
                model=settings.gemini_chat_model,
                operation="text_generation_diagnostic",
                api_key=settings.gemini_api_key.get_secret_value(),
            )
            if not (getattr(generated, "text", None) or "").strip():
                raise RuntimeError("Generation returned no text.")
            print("Text generation: SUCCESS")
            generation_ok = True
        except GeminiServiceError as error:
            print(f"Text generation: FAILED (HTTP {error.status_code}) — {error.detail}")
        except Exception as error:
            print(f"Text generation: FAILED ({type(error).__name__})")

        try:
            embedded = await run_gemini(
                lambda: client.models.embed_content(
                    model=settings.gemini_embedding_model,
                    contents=["Gemini embedding smoke test."],
                    config={
                        "task_type": "RETRIEVAL_QUERY",
                        "output_dimensionality": settings.gemini_embedding_dimensions,
                    },
                ),
                model=settings.gemini_embedding_model,
                operation="embedding_diagnostic",
                api_key=settings.gemini_api_key.get_secret_value(),
            )
            vectors = getattr(embedded, "embeddings", None) or []
            if len(vectors) != 1 or len(vectors[0].values or []) != settings.gemini_embedding_dimensions:
                raise RuntimeError("Embedding returned an unexpected vector shape.")
            print(f"Embedding generation: SUCCESS (dimension={settings.gemini_embedding_dimensions})")
            embedding_ok = True
        except GeminiServiceError as error:
            print(f"Embedding generation: FAILED (HTTP {error.status_code}) — {error.detail}")
        except Exception as error:
            print(f"Embedding generation: FAILED ({type(error).__name__})")
    return 0 if generation_ok and embedding_ok else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
