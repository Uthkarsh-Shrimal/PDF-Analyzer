import re
from functools import lru_cache
from pathlib import Path

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    app_name: str = "Pagewise API"
    app_env: str = "development"
    api_v1_prefix: str = "/api/v1"
    frontend_origins: list[str] = Field(default_factory=lambda: ["http://localhost:5173"])
    mongodb_uri: str = "mongodb://localhost:27017"
    mongodb_database: str = "pagewise"
    storage_dir: Path = Path("storage")
    max_pdf_size_mb: int = 50
    max_pdf_pages: int = 1000
    default_owner_id: str = "local-user"
    jwt_secret_key: SecretStr | None = None
    jwt_expire_minutes: int = Field(default=60, ge=5, le=10080)
    legacy_data_claim_token: SecretStr | None = None
    ocr_language: str = "eng"
    ocr_dpi: int = Field(default=180, ge=120, le=300)
    ocr_min_native_characters: int = Field(default=40, ge=1, le=1000)
    ocr_tessdata_dir: Path | None = None
    # AI_PROVIDER selects the primary provider. Ollama can serve as a local fallback.
    ai_provider: str = "gemini"
    ai_fallback_enabled: bool = True
    gemini_api_key: SecretStr | None = None
    gemini_chat_model: str = "gemini-3.5-flash-lite"
    gemini_embedding_model: str = "gemini-embedding-001"
    gemini_embedding_dimensions: int = Field(default=768, ge=128, le=3072)
    ollama_base_url: str = "http://127.0.0.1:11434"
    ollama_chat_model: str = "llama3.1:8b"
    ollama_embedding_model: str = "nomic-embed-text"
    ollama_embedding_dimensions: int = Field(default=768, ge=128, le=4096)
    ollama_num_ctx: int = Field(default=16384, ge=2048, le=131072)
    ollama_timeout_seconds: float = Field(default=600.0, ge=10, le=3600)
    rag_chunk_characters: int = Field(default=1400, ge=400, le=4000)
    rag_chunk_overlap_characters: int = Field(default=200, ge=0, le=1000)
    rag_top_k: int = Field(default=5, ge=1, le=8)
    rag_min_similarity: float = Field(default=0.12, ge=0, le=1)
    generation_section_characters: int = Field(default=12000, ge=4000, le=20000)
    generation_reduce_chars: int = Field(default=18000, ge=8000, le=30000)
    generation_final_context_chars: int = Field(default=42000, ge=16000, le=100000)
    generation_max_sections: int = Field(default=240, ge=1, le=1000)

    @field_validator("ai_provider")
    @classmethod
    def validate_ai_provider(cls, value: str) -> str:
        provider = value.strip().lower()
        if provider not in {"gemini", "ollama"}:
            raise ValueError("AI_PROVIDER must be either 'gemini' or 'ollama'.")
        return provider

    @field_validator("ocr_language")
    @classmethod
    def validate_ocr_language(cls, value: str) -> str:
        language = value.strip()
        if not re.fullmatch(r"[A-Za-z0-9_]+(?:\+[A-Za-z0-9_]+)*", language):
            raise ValueError("OCR_LANGUAGE must be a Tesseract language code or a + separated list.")
        return language

    @field_validator("gemini_api_key", mode="before")
    @classmethod
    def normalize_gemini_api_key(cls, value: SecretStr | str | None) -> str | None:
        if value is None:
            return None
        raw_value = value.get_secret_value() if isinstance(value, SecretStr) else str(value)
        normalized = raw_value.strip()
        return normalized or None

    @field_validator("jwt_secret_key", "legacy_data_claim_token", mode="before")
    @classmethod
    def normalize_auth_secrets(cls, value: SecretStr | str | None) -> str | None:
        if value is None:
            return None
        raw_value = value.get_secret_value() if isinstance(value, SecretStr) else str(value)
        normalized = raw_value.strip()
        return normalized or None

    @field_validator("jwt_secret_key")
    @classmethod
    def validate_jwt_secret(cls, value: SecretStr | None) -> SecretStr | None:
        if value is not None and len(value.get_secret_value()) < 32:
            raise ValueError("JWT_SECRET_KEY must contain at least 32 characters.")
        return value

    @property
    def ai_configured(self) -> bool:
        if self.ai_provider == "ollama":
            return bool(self.ollama_chat_model.strip() and self.ollama_embedding_model.strip())
        gemini_configured = bool(self.gemini_api_key and self.gemini_api_key.get_secret_value().strip())
        local_fallback_configured = bool(
            self.ai_fallback_enabled and self.ollama_chat_model.strip() and self.ollama_embedding_model.strip()
        )
        return gemini_configured or local_fallback_configured

    @property
    def ai_provider_name(self) -> str:
        return "ollama" if self.ai_provider == "ollama" else "google"

    @property
    def ai_chat_model_name(self) -> str:
        return self.ollama_chat_model if self.ai_provider == "ollama" else self.gemini_chat_model

    @property
    def ai_embedding_model_name(self) -> str:
        return self.ollama_embedding_model if self.ai_provider == "ollama" else self.gemini_embedding_model

    @property
    def ai_embedding_dimensions(self) -> int:
        return self.ollama_embedding_dimensions if self.ai_provider == "ollama" else self.gemini_embedding_dimensions

    model_config = SettingsConfigDict(
        env_file=BACKEND_DIR / ".env",
        env_file_encoding="utf-8",
        env_ignore_empty=True,
        case_sensitive=False,
        extra="ignore",
    )


@lru_cache
def get_settings() -> Settings:
    return Settings()
