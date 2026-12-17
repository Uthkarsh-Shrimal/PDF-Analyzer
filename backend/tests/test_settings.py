import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from app.core.settings import BACKEND_DIR, Settings


class SettingsEnvironmentTests(unittest.TestCase):
    def test_environment_file_uses_absolute_backend_path(self):
        configured_path = Path(Settings.model_config["env_file"])
        self.assertTrue(configured_path.is_absolute())
        self.assertEqual(configured_path, BACKEND_DIR / ".env")

    def test_empty_system_variable_does_not_override_dotenv_value(self):
        with TemporaryDirectory() as directory:
            env_file = Path(directory) / ".env"
            env_file.write_text("GEMINI_API_KEY=unit-test-key\n", encoding="utf-8")
            with patch.dict(os.environ, {"GEMINI_API_KEY": ""}):
                settings = Settings(_env_file=env_file)
        self.assertEqual(settings.gemini_api_key.get_secret_value(), "unit-test-key")

    def test_whitespace_only_key_is_normalized_to_missing(self):
        settings = Settings(_env_file=None, gemini_api_key="   ")
        self.assertIsNone(settings.gemini_api_key)

    def test_gemini_is_the_default_and_ollama_is_the_configured_fallback(self):
        settings = Settings(_env_file=None)
        self.assertEqual(settings.ai_provider, "gemini")
        self.assertTrue(settings.ai_fallback_enabled)
        self.assertNotIn("coder", settings.ollama_chat_model.lower())

    def test_ollama_can_be_selected_explicitly(self):
        settings = Settings(_env_file=None, ai_provider=" OLLAMA ")
        self.assertEqual(settings.ai_provider, "ollama")
        self.assertEqual(settings.ai_provider_name, "ollama")


if __name__ == "__main__":
    unittest.main()
