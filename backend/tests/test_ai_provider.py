import unittest
from unittest.mock import AsyncMock, patch

from app.core.settings import Settings
from app.services.ai import generate_text_json, local_fallback_settings, should_fallback_to_local
from app.services.gemini import GeminiServiceError


class AIProviderFallbackTests(unittest.TestCase):
    def test_fallback_keeps_gemini_primary_settings_unchanged(self):
        settings = Settings(_env_file=None, ai_provider="gemini")
        fallback = local_fallback_settings(settings)
        self.assertEqual(settings.ai_provider, "gemini")
        self.assertEqual(fallback.ai_provider, "ollama")
        self.assertEqual(fallback.ai_chat_model_name, settings.ollama_chat_model)

    def test_falls_back_for_rate_limits_and_temporary_outages(self):
        settings = Settings(_env_file=None, ai_provider="gemini", ai_fallback_enabled=True)
        self.assertTrue(should_fallback_to_local(settings, GeminiServiceError(429, "rate limited")))
        self.assertTrue(should_fallback_to_local(settings, GeminiServiceError(503, "unavailable")))
        self.assertTrue(should_fallback_to_local(settings, GeminiServiceError(502, "configured model is unavailable")))

    def test_does_not_hide_auth_bad_request_or_context_errors(self):
        settings = Settings(_env_file=None, ai_provider="gemini", ai_fallback_enabled=True)
        for error in (
            GeminiServiceError(401, "invalid key"),
            GeminiServiceError(502, "invalid request"),
            GeminiServiceError(413, "context limit"),
        ):
            self.assertFalse(should_fallback_to_local(settings, error))

    def test_fallback_can_be_disabled_or_primary_provider_can_be_local(self):
        disabled = Settings(_env_file=None, ai_provider="gemini", ai_fallback_enabled=False)
        local = Settings(_env_file=None, ai_provider="ollama", ai_fallback_enabled=True)
        error = GeminiServiceError(429, "rate limited")
        self.assertFalse(should_fallback_to_local(disabled, error))
        self.assertFalse(should_fallback_to_local(local, error))


class AIProviderDispatchTests(unittest.IsolatedAsyncioTestCase):
    async def test_gemini_is_used_for_chat_generation_by_default(self):
        settings = Settings(_env_file=None, ai_provider="gemini", gemini_api_key="test-key")
        gemini = AsyncMock(return_value={"answer": "Gemini"})
        local = AsyncMock(return_value={"answer": "Ollama"})
        with patch("app.services.ai.gemini_generate_json", gemini), patch(
            "app.services.ai.generate_json_local", local
        ):
            result = await generate_text_json(
                object(), settings, instructions="answer", content="question",
                schema={"type": "object"}, max_output_tokens=100,
            )
        self.assertEqual(result["answer"], "Gemini")
        gemini.assert_awaited_once()
        local.assert_not_awaited()

    async def test_ollama_is_used_when_selected_explicitly(self):
        settings = Settings(_env_file=None, ai_provider="ollama")
        gemini = AsyncMock(return_value={"answer": "Gemini"})
        local = AsyncMock(return_value={"answer": "Ollama"})
        with patch("app.services.ai.gemini_generate_json", gemini), patch(
            "app.services.ai.generate_json_local", local
        ):
            result = await generate_text_json(
                object(), settings, instructions="answer", content="question",
                schema={"type": "object"}, max_output_tokens=100,
            )
        self.assertEqual(result["answer"], "Ollama")
        local.assert_awaited_once()
        gemini.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
