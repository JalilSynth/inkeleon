"""Who is asking, and what they may do. Every document route goes through this file."""
from fastapi import HTTPException, Request
from itsdangerous import BadSignature, URLSafeTimedSerializer
from sqlalchemy import select

from .db import documents, shares, users


SESSION_SECONDS = 7 * 24 * 60 * 60


def make_token(secret_key: str, user_id: int) -> str:
    """A signed token instead of a cookie, so every browser tab can be a different person."""
    return URLSafeTimedSerializer(secret_key).dumps(user_id)


def current_user(request: Request) -> dict:
    """The user comes from the signed token, never from the request body."""
    token = request.headers.get("authorization", "").removeprefix("Bearer ")
    try:
        user_id = URLSafeTimedSerializer(request.app.state.secret_key).loads(token, max_age=SESSION_SECONDS)
    except BadSignature:
        raise HTTPException(401, "Choose a user first") from None
    with request.app.state.engine.connect() as conn:
        row = conn.execute(select(users).where(users.c.id == user_id)).mappings().first()
    if row is None:
        raise HTTPException(401, "Choose a user first")
    return dict(row)


def load_document(conn, document_id: int, user: dict, to: str = "read", with_text: bool = True) -> dict:
    """Return the document with the role of this user, or stop the request. It is opened to read, edit or manage."""
    columns = [column for column in documents.c if with_text or column.name != "content"]
    row = conn.execute(select(*columns).where(documents.c.id == document_id)).mappings().first()
    if row and row["owner_id"] == user["id"]:
        return {**row, "role": "owner", "since": 0}

    shared = row and conn.execute(
        select(shares).where(shares.c.document_id == document_id, shares.c.user_id == user["id"])
    ).first()
    if not shared:
        # same answer for missing and forbidden, so a stranger cannot learn which documents exist
        raise HTTPException(404, "Document not found, or you do not have access to it")
    if to == "manage":
        raise HTTPException(403, "Only the owner can do this")
    if to == "edit" and not shared.can_edit:
        raise HTTPException(403, "You can only view this document")
    return {**row, "role": "editor" if shared.can_edit else "viewer", "since": shared.since}
