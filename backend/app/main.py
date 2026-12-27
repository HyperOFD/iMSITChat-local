import asyncio
import os
from pathlib import Path
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.api.routes import router
from app.core.config import allowed_origins, lan_host, lan_port
from app.core.db import engine
from app.core.discovery import discovery
from app.core.http import install_http
from app.realtime.hub import Hub


@asynccontextmanager
async def lifespan(app):
    try:
        async with discovery(app):
            yield
    finally:
        await engine.dispose()


def create_app():
    app = FastAPI(
        title="iMSITChat",
        version="1.3.0",
        openapi_url="/api/openapi.json",
        docs_url=None,
        redoc_url=None,
        lifespan=lifespan,
    )
    app.state.hub = Hub()
    app.state.media_dir = Path(os.getenv("MEDIA_DIR", Path.home() / ".imsitchat" / "media"))
    app.state.upload_slots = asyncio.Semaphore(2)
    app.state.origins = allowed_origins()
    app.state.lan_port = lan_port()
    app.state.lan_host = lan_host()
    app.state.discovery_dir = os.getenv("LAN_DISCOVERY_DIR")
    app.state.identity = None
    app.include_router(router)
    install_http(app)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=app.state.origins,
        allow_credentials=True,
        allow_methods=["GET", "POST"],
        allow_headers=["Content-Type", "X-Imsit-Request"],
    )
    return app


app = create_app()
