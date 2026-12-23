"""Older versions of a document. Autosave writes every second, so the saves of one person are joined."""
from datetime import timedelta

from sqlalchemy import delete, func, insert, select, update

from .db import now, versions

JOIN_FOR = timedelta(minutes=5)
MAX_VERSIONS = 30  # for each document
MAX_CHARS = 1_000_000  # of all the versions of one document


def visible(document: dict):
    """The owner sees everything, a guest only what was saved since the document was shared with them."""
    return (versions.c.document_id == document["id"]) & (versions.c.version >= document["since"])


def remember(conn, before: dict, user: dict, content: str, version: int, restored: bool) -> None:
    moment = now()
    mine = versions.c.document_id == before["id"]
    last = conn.execute(select(versions.c.id, func.length(versions.c.content).label("size")).where(mine).order_by(versions.c.id.desc()).limit(1)).mappings().first()
    if last is None and before["content"]:
        # the text as it was before the first change, for example an imported file
        conn.execute(insert(versions).values(
            document_id=before["id"], version=before["version"], content=before["content"],
            saved_by=before["updated_by"], saved_at=before["updated_at"], open_until=moment,
        ))
    values = {"version": version, "content": content, "saved_at": moment}
    joined = None
    # deleting a large part starts a new entry, so what was there can come back
    if last and not restored and len(content) * 2 >= last["size"]:
        joined = conn.execute(update(versions).values(values).where(
            versions.c.id == last["id"], versions.c.saved_by == user["id"], versions.c.open_until > moment,
        )).rowcount
    if not joined:
        conn.execute(insert(versions).values(
            document_id=before["id"], saved_by=user["id"], open_until=moment + JOIN_FOR, **values,
        ))

    # the newest one always stays
    kept = 0
    rows = conn.execute(select(versions.c.id, func.length(versions.c.content)).where(mine).order_by(versions.c.id.desc())).all()
    for index, row in enumerate(rows):
        kept += row[1]
        if index and (index >= MAX_VERSIONS or kept > MAX_CHARS):
            conn.execute(delete(versions).where(mine, versions.c.id <= row.id))
            break
