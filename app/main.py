"""Build the application: database, API, page and the guard around them."""
import os
import secrets
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from .content import ContentProblem
from .db import make_engine, prepare_database
from .guard import Guard
from .routes import router

STATIC = Path(__file__).parent / "static"


def create_app(database_url: str | None = None) -> Guard:
    @asynccontextmanager
    async def lifespan(app: FastAPI):
        # without SECRET_KEY a new key is made at start, which only signs everyone out on restart
        app.state.secret_key = os.environ.get("SECRET_KEY") or secrets.token_hex(32)
        app.state.engine = make_engine(database_url)
        app.state.here = {}  # who has each document open, only in memory
        prepare_database(app.state.engine)
        yield
        app.state.engine.dispose()

    app = FastAPI(title="Inkeleon", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    @app.exception_handler(RequestValidationError)
    def invalid_request(_: Request, error: RequestValidationError):
        # the default answer repeats everything the client sent, this one only says what is wrong
        problems = [{"loc": item["loc"], "msg": item["msg"]} for item in error.errors()]
        return JSONResponse({"detail": problems}, status_code=422)

    @app.exception_handler(ContentProblem)
    def rejected_content(_: Request, problem: ContentProblem):
        return JSONResponse({"detail": str(problem)}, status_code=422)

    @app.api_route("/health", methods=["GET", "HEAD"])  # does not touch the database, a monitor can call it often
    def health():
        return {"status": "ok"}

    app.include_router(router)
    app.mount("/", StaticFiles(directory=STATIC, html=True), name="static")
    return Guard(app)


app = create_app()
