import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import httpx
from google.genai.errors import APIError

from app.core.settings import Settings
from app.services.gemini import GeminiServiceError, generate_json, gemini_client, map_gemini_error, run_gemini


class FakeAioContext:
    def __init__(self, client):
        self.client = client

    async def __aenter__(self):
        return self.client

    async def __aexit__(self, *_args):
        return None


class GeminiServiceTests(unittest.IsolatedAsyncioTestCase):
    async def test_client_uses_configured_secret_without_logging_it(self):
        secret = "not-for-logs-test-secret"
        async_client = object()
        aio = FakeAioContext(async_client)
        root = SimpleNamespace(aio=aio, close=Mock())
        with patch("app.services.gemini.genai.Client", return_value=root) as constructor:
            async with gemini_client(Settings(gemini_api_key=secret)) as client:
                self.assertIs(client, async_client)
        constructor.assert_called_once()
        self.assertEqual(constructor.call_args.kwargs["api_key"], secret)
        self.assertEqual(constructor.call_args.kwargs["http_options"].retry_options.attempts, 1)
        root.close.assert_called_once()

    async def test_structured_generation_uses_configurable_model_and_parses_json(self):
        response = SimpleNamespace(text='{"answer":"grounded","pages":[2]}')
        generate_content = AsyncMock(return_value=response)
        client = SimpleNamespace(models=SimpleNamespace(generate_content=generate_content))
        parsed = await generate_json(
            client,
            model="configured-chat-model",
            instructions="Use evidence only.",
            content="Evidence text",
            schema={
                "type": "object",
                "properties": {"answer": {"type": "string"}},
                "required": ["answer"],
                "additionalProperties": False,
            },
            max_output_tokens=400,
        )
        self.assertEqual(parsed, {"answer": "grounded", "pages": [2]})
        kwargs = generate_content.await_args.kwargs
        self.assertEqual(kwargs["model"], "configured-chat-model")
        self.assertEqual(kwargs["contents"], "Evidence text")
        self.assertEqual(kwargs["config"].response_mime_type, "application/json")
        self.assertNotIn("additionalProperties", str(kwargs["config"].response_schema))

    async def test_api_rate_limit_is_explained_without_provider_details(self):
        error = APIError(code=429, response_json={"error": {"message": "requests per minute rate limit reached"}})
        mapped = map_gemini_error(error)
        self.assertEqual(mapped.status_code, 429)
        self.assertIn("rate limit", mapped.detail)
        self.assertNotIn("requests per minute", mapped.detail)

    async def test_permanent_model_permission_and_not_found_errors_are_actionable(self):
        forbidden = map_gemini_error(APIError(code=403, response_json={"error": {"message": "permission denied", "status": "PERMISSION_DENIED"}}))
        missing = map_gemini_error(APIError(code=404, response_json={"error": {"message": "model not found", "status": "NOT_FOUND"}}))
        self.assertEqual(forbidden.status_code, 502)
        self.assertIn("denied access", forbidden.detail)
        self.assertEqual(missing.status_code, 502)
        self.assertIn("model is unavailable", missing.detail)

    async def test_missing_key_fails_before_constructing_client(self):
        with patch("app.services.gemini.genai.Client") as constructor:
            with self.assertRaises(GeminiServiceError) as caught:
                async with gemini_client(Settings(gemini_api_key=None)):
                    pass
        self.assertEqual(caught.exception.status_code, 503)
        self.assertIn("GEMINI_API_KEY", caught.exception.detail)
        constructor.assert_not_called()

    async def test_temporary_503_gets_one_bounded_backoff_retry(self):
        service_error = APIError(code=503, response_json={"error": {"message": "service unavailable", "status": "UNAVAILABLE"}})
        operation = AsyncMock(side_effect=[service_error, "success"])
        with patch("app.services.gemini.asyncio.sleep", new=AsyncMock()) as sleep:
            result = await run_gemini(operation, model="test-model", operation="text_generation")
        self.assertEqual(result, "success")
        self.assertEqual(operation.await_count, 2)
        sleep.assert_awaited_once()

    async def test_network_timeout_gets_a_bounded_retry(self):
        operation = AsyncMock(side_effect=[httpx.ReadTimeout("network timeout"), "success"])
        with patch("app.services.gemini.asyncio.sleep", new=AsyncMock()) as sleep:
            result = await run_gemini(operation, model="test-model", operation="embedding")
        self.assertEqual(result, "success")
        self.assertEqual(operation.await_count, 2)
        sleep.assert_awaited_once()

    async def test_daily_quota_429_is_not_retried(self):
        error = APIError(code=429, response_json={"error": {"message": "You exceeded your current quota"}})
        operation = AsyncMock(side_effect=error)
        with patch("app.services.gemini.asyncio.sleep", new=AsyncMock()) as sleep:
            with self.assertRaises(GeminiServiceError) as caught:
                await run_gemini(operation, model="test-model", operation="text_generation")
        self.assertIn("quota is exhausted", caught.exception.detail)
        operation.assert_awaited_once()
        sleep.assert_not_awaited()

    async def test_permanent_400_is_not_retried(self):
        error = APIError(code=400, response_json={"error": {"message": "invalid request", "status": "INVALID_ARGUMENT"}})
        operation = AsyncMock(side_effect=error)
        with patch("app.services.gemini.asyncio.sleep", new=AsyncMock()) as sleep:
            with self.assertRaises(GeminiServiceError) as caught:
                await run_gemini(operation, model="bad-model", operation="embedding")
        self.assertEqual(caught.exception.status_code, 502)
        self.assertEqual(operation.await_count, 1)
        sleep.assert_not_awaited()

    async def test_provider_error_log_contains_diagnostics_but_redacts_key(self):
        secret = "AIza" + "x" * 32
        error = APIError(code=403, response_json={"error": {"message": f"Denied at ?key={secret}", "status": "PERMISSION_DENIED"}})
        with self.assertLogs("pagewise.gemini", level="WARNING") as captured:
            with self.assertRaises(GeminiServiceError):
                await run_gemini(AsyncMock(side_effect=error), model="test-model", operation="embedding", api_key=secret)
        log_text = "\n".join(captured.output)
        self.assertNotIn(secret, log_text)
        self.assertIn("http_status=403", log_text)
        self.assertIn("gemini_status=PERMISSION_DENIED", log_text)
        self.assertIn("model=test-model", log_text)
        self.assertIn("operation=embedding", log_text)
        self.assertIn("temporary=False", log_text)


if __name__ == "__main__":
    unittest.main()
