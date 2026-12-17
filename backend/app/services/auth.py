from datetime import datetime, timedelta, timezone

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError

from app.core.settings import Settings

password_hasher = PasswordHasher()
JWT_ALGORITHM = "HS256"
JWT_ISSUER = "pagewise"


class AuthConfigurationError(RuntimeError):
    pass


def _jwt_secret(settings: Settings) -> str:
    if not settings.jwt_secret_key:
        raise AuthConfigurationError("Authentication is not configured. Set JWT_SECRET_KEY in backend/.env.")
    return settings.jwt_secret_key.get_secret_value()


def hash_password(password: str) -> str:
    return password_hasher.hash(password)


def verify_password(password: str, encoded: str) -> bool:
    try:
        return password_hasher.verify(encoded, password)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def create_access_token(user: dict, settings: Settings) -> tuple[str, datetime]:
    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(minutes=settings.jwt_expire_minutes)
    payload = {
        "sub": str(user["_id"]),
        "ver": int(user.get("token_version", 0)),
        "iat": now,
        "exp": expires_at,
        "iss": JWT_ISSUER,
    }
    return jwt.encode(payload, _jwt_secret(settings), algorithm=JWT_ALGORITHM), expires_at


def decode_access_token(token: str, settings: Settings) -> dict:
    return jwt.decode(
        token,
        _jwt_secret(settings),
        algorithms=[JWT_ALGORITHM],
        issuer=JWT_ISSUER,
        options={"require": ["sub", "ver", "exp", "iss"]},
        leeway=5,
    )
