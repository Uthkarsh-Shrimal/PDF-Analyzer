from bson import ObjectId
from fastapi import HTTPException, Request, status
from jwt import InvalidTokenError

from app.core.settings import get_settings
from app.services.auth import AuthConfigurationError, decode_access_token

SESSION_COOKIE = "pagewise_session"


async def get_current_user(request: Request) -> dict:
    settings = get_settings()
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Sign in to continue.")
    try:
        claims = decode_access_token(token, settings)
        user_id = ObjectId(claims["sub"])
    except AuthConfigurationError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except (InvalidTokenError, KeyError, TypeError, ValueError):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Your session is invalid or expired. Sign in again.") from None

    if request.method not in {"GET", "HEAD", "OPTIONS"}:
        origin = request.headers.get("origin")
        if origin and origin not in settings.frontend_origins:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Request origin is not allowed.")

    user = await request.app.state.users.find_one({"_id": user_id, "is_active": True})
    if user is None or int(user.get("token_version", 0)) != int(claims["ver"]):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Your session is invalid or expired. Sign in again.")
    request.state.current_user = user
    request.state.owner_id = str(user["_id"])
    return user
