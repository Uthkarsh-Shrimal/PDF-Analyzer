from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.routes.documents import router as documents_router
from app.api.routes.artifacts import router as artifacts_router
from app.api.routes.health import router as health_router
from app.api.routes.auth import router as auth_router
from app.api.routes.folders import router as folders_router
from app.core.errors import register_exception_handlers
from app.core.settings import get_settings
from app.db.mongo import connect_to_mongo, close_mongo_connection

settings = get_settings()


@asynccontextmanager
async def lifespan(_: FastAPI):
    await connect_to_mongo(app, settings)
    yield
    await close_mongo_connection(app)


app = FastAPI(
    title=settings.app_name,
    version="0.1.0",
    description="Pagewise PDF library, grounded document chat, and study artifact API.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.frontend_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Range", "If-Range"],
    expose_headers=["Accept-Ranges", "Content-Range", "Content-Length", "ETag"],
)

register_exception_handlers(app)
app.include_router(health_router, prefix=settings.api_v1_prefix)
app.include_router(auth_router, prefix=settings.api_v1_prefix)
app.include_router(documents_router, prefix=settings.api_v1_prefix)
app.include_router(folders_router, prefix=settings.api_v1_prefix)
app.include_router(artifacts_router, prefix=settings.api_v1_prefix)

