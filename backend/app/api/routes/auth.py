import secrets
from datetime import datetime, timezone

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pymongo.errors import DuplicateKeyError

from app.api.dependencies import SESSION_COOKIE, get_current_user
from app.core.settings import get_settings
from app.schemas.auth import (
    LegacyClaimRequest,
    LegacyClaimResponse,
    LoginRequest,
    ProfileUpdateRequest,
    RegisterRequest,
    UserResponse,
)
from app.services.auth import AuthConfigurationError, create_access_token, hash_password, verify_password

router = APIRouter(prefix="/auth", tags=["authentication"])
_DUMMY_PASSWORD_HASH = hash_password("dummy-password-for-timing-equalization")


def _public_user(user: dict) -> UserResponse:
    return UserResponse(
        id=str(user["_id"]),
        name=user["name"],
        email=user["email"],
        created_at=user["created_at"],
    )


def _set_session_cookie(response: Response, token: str, expires_at: datetime) -> None:
    settings = get_settings()
    max_age = max(0, int((expires_at - datetime.now(timezone.utc)).total_seconds()))
    response.set_cookie(
        SESSION_COOKIE,
        token,
        max_age=max_age,
        expires=expires_at,
        path=settings.api_v1_prefix,
        secure=settings.app_env.lower() == "production",
        httponly=True,
        samesite="lax",
    )


def _ensure_auth_configured() -> None:
    settings = get_settings()
    if not settings.jwt_secret_key:
        raise HTTPException(status_code=503, detail="Authentication is not configured. Set JWT_SECRET_KEY in backend/.env.")


@router.post("/register", response_model=UserResponse, status_code=status.HTTP_201_CREATED)
async def register(payload: RegisterRequest, request: Request, response: Response) -> UserResponse:
    _ensure_auth_configured()
    user = {
        "name": payload.name,
        "email": payload.email,
        "password_hash": hash_password(payload.password),
        "token_version": 0,
        "is_active": True,
        "created_at": datetime.now(timezone.utc),
        "updated_at": datetime.now(timezone.utc),
    }
    try:
        inserted = await request.app.state.users.insert_one(user)
    except DuplicateKeyError as error:
        raise HTTPException(status_code=409, detail="An account with this email already exists.") from error
    user["_id"] = inserted.inserted_id
    try:
        token, expires_at = create_access_token(user, get_settings())
    except AuthConfigurationError as error:
        await request.app.state.users.delete_one({"_id": inserted.inserted_id})
        raise HTTPException(status_code=503, detail=str(error)) from error
    _set_session_cookie(response, token, expires_at)
    return _public_user(user)


@router.post("/login", response_model=UserResponse)
async def login(payload: LoginRequest, request: Request, response: Response) -> UserResponse:
    _ensure_auth_configured()
    user = await request.app.state.users.find_one({"email": payload.email, "is_active": True})
    password_hash = user["password_hash"] if user else _DUMMY_PASSWORD_HASH
    valid_password = verify_password(payload.password, password_hash)
    if user is None or not valid_password:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Email or password is incorrect.")
    token, expires_at = create_access_token(user, get_settings())
    _set_session_cookie(response, token, expires_at)
    return _public_user(user)


@router.get("/me", response_model=UserResponse)
async def get_profile(user: dict = Depends(get_current_user)) -> UserResponse:
    return _public_user(user)


@router.patch("/me", response_model=UserResponse)
async def update_profile(payload: ProfileUpdateRequest, request: Request, response: Response, user: dict = Depends(get_current_user)) -> UserResponse:
    update = {"name": payload.name, "email": payload.email, "updated_at": datetime.now(timezone.utc)}
    try:
        await request.app.state.users.update_one({"_id": user["_id"]}, {"$set": update})
    except DuplicateKeyError as error:
        raise HTTPException(status_code=409, detail="An account with this email already exists.") from error
    updated_user = {**user, **update}
    # Re-issue the cookie so its token version remains aligned with the account.
    token, expires_at = create_access_token(updated_user, get_settings())
    _set_session_cookie(response, token, expires_at)
    return _public_user(updated_user)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(request: Request, response: Response, user: dict = Depends(get_current_user)) -> None:
    await request.app.state.users.update_one({"_id": user["_id"]}, {"$inc": {"token_version": 1}})
    response.delete_cookie(
        SESSION_COOKIE,
        path=get_settings().api_v1_prefix,
        secure=get_settings().app_env.lower() == "production",
        httponly=True,
        samesite="lax",
    )


@router.post("/claim-legacy-data", response_model=LegacyClaimResponse)
async def claim_legacy_data(
    payload: LegacyClaimRequest,
    request: Request,
    user: dict = Depends(get_current_user),
) -> LegacyClaimResponse:
    settings = get_settings()
    expected_token = settings.legacy_data_claim_token.get_secret_value() if settings.legacy_data_claim_token else ""
    if not expected_token or not secrets.compare_digest(payload.token, expected_token):
        raise HTTPException(status_code=403, detail="Legacy data claim token is invalid.")

    migrations = request.app.state.auth_migrations
    migration_id = "legacy-owner-claim"
    owner_id = str(user["_id"])
    try:
        claim = await migrations.update_one(
            {
                "_id": migration_id,
                "$or": [
                    {"status": {"$exists": False}},
                    {"status": "failed"},
                    {"status": "running", "claimed_by": owner_id},
                ],
            },
            {"$set": {"status": "running", "claimed_by": owner_id, "updated_at": datetime.now(timezone.utc)}, "$setOnInsert": {"legacy_owner_id": settings.default_owner_id}},
            upsert=True,
        )
    except DuplicateKeyError as error:
        migration = await migrations.find_one({"_id": migration_id})
        message = "Legacy data has already been claimed." if migration and migration.get("status") == "completed" else "Another account is completing the legacy data claim."
        raise HTTPException(status_code=409, detail=message) from error
    if not claim.matched_count and not claim.upserted_id:
        raise HTTPException(status_code=409, detail="Another account is completing the legacy data claim.")

    running_job = await request.app.state.jobs.find_one({"status": "running"}, {"_id": 1})
    if running_job is not None:
        await migrations.update_one(
            {"_id": migration_id, "claimed_by": owner_id, "status": "running"},
            {"$set": {"status": "failed", "updated_at": datetime.now(timezone.utc)}},
        )
        raise HTTPException(status_code=409, detail="A document is still processing. Wait for processing to finish, then retry the legacy import.")

    old_owner = settings.default_owner_id
    documents = request.app.state.documents
    legacy_document_filter = {"owner_id": old_owner}
    try:
        doc_result = await documents.update_many(legacy_document_filter, {"$set": {"owner_id": owner_id}})
        related_count = 0
        for collection in (
            request.app.state.pages,
            request.app.state.document_chunks,
            request.app.state.generated_artifacts,
            request.app.state.conversations,
            request.app.state.annotations,
        ):
            result = await collection.update_many({"owner_id": old_owner}, {"$set": {"owner_id": owner_id}})
            related_count += result.modified_count
        await migrations.update_one(
            {"_id": migration_id, "claimed_by": owner_id},
            {"$set": {"status": "completed", "completed_at": datetime.now(timezone.utc), "documents_migrated": doc_result.modified_count, "related_records_migrated": related_count}},
        )
    except Exception:
        await migrations.update_one(
            {"_id": migration_id, "claimed_by": owner_id},
            {"$set": {"status": "failed", "updated_at": datetime.now(timezone.utc)}},
        )
        raise
    return LegacyClaimResponse(
        message="Your existing local library is now attached to this account.",
        documents_migrated=doc_result.modified_count,
        related_records_migrated=related_count,
    )
