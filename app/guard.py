"""The outermost layer: security headers on every answer, a real size limit and a simple rate limit."""
import os
import time
from collections import defaultdict

from fastapi import HTTPException
from fastapi.responses import JSONResponse
from starlette.datastructures import Headers, MutableHeaders

MAX_REQUEST_BYTES = 3 * 1024 * 1024
WRITES_PER_MINUTE = 120  # autosave sends at most one save per second, so this leaves room for two tabs
TOTAL_WRITES_PER_MINUTE = 600
HEADERS = {
    "Content-Security-Policy": "default-src 'self'; img-src 'self' blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    "Strict-Transport-Security": "max-age=31536000",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
}


class Guard:
    def __init__(self, app):
        self.app = app
        self.window = 0
        self.writes = defaultdict(int)

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers.update(HEADERS)
                headers["Cache-Control"] = "no-store" if scope["path"].startswith("/api") else "no-cache"
            await send(message)

        if scope["method"] not in ("GET", "HEAD") and self.too_many_writes(scope):
            answer = JSONResponse({"detail": "Too many changes in a short time. Wait a minute."}, 429)
            return await answer(scope, receive, send_with_headers)

        received = 0

        async def receive_with_limit():
            # bytes are counted as they arrive, because a client can hide the size of what it sends
            nonlocal received
            message = await receive()
            received += len(message.get("body", b""))
            if received > MAX_REQUEST_BYTES:
                raise HTTPException(413, "The file is larger than 2 MB")
            return message

        await self.app(scope, receive_with_limit, send_with_headers)

    def too_many_writes(self, scope) -> bool:
        window = int(time.monotonic() // 60)
        if window != self.window:
            self.window = window
            self.writes.clear()  # memory stays small, only one minute is remembered
        address = scope["client"][0] if scope.get("client") else "unknown"
        if "RENDER" in os.environ:
            # Render receives traffic through Cloudflare, which writes this header itself
            address = Headers(scope=scope).get("cf-connecting-ip", address)
        if self.writes["total"] >= TOTAL_WRITES_PER_MINUTE or self.writes[address] >= WRITES_PER_MINUTE:
            return True
        self.writes["total"] += 1
        self.writes[address] += 1
        return False
