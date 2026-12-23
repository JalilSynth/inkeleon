"""The HTTP API."""
import threading
import time
from datetime import timezone
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Request, Response, UploadFile
from pydantic import AfterValidator, BaseModel, ConfigDict, Field
from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.exc import IntegrityError

from .access import current_user, load_document, make_token
from .content import MAX_CONTENT_CHARS, MAX_FILE_BYTES, clean_html, clean_title, file_to_html, preview
from .db import comments, documents, images, now, shares, templates, users, versions
from .export import to_markdown
from .history import remember, visible
from .pictures import MAX_ALL_IMAGES, MAX_IMAGES, copy_images, read_picture, remove_unused, visible_image
from .samples import SAMPLES

router = APIRouter(prefix="/api")
one_file = threading.Lock()  # reading a file is the heaviest work here, so files wait for their turn
User = Annotated[dict, Depends(current_user)]
MAX_DOCUMENTS = 500  # keeps a public demo inside the free database
HERE_SECONDS = 15  # an open page asks every five
MAX_COMMENTS = 200  # for each document
MAX_TEMPLATES = 20  # for each user
MAX_INTEGER = 2**31 - 2  # what an integer column in Postgres can hold, with room to add one
Number = Annotated[int, Field(ge=1, le=MAX_INTEGER)]
PathId = Annotated[int, Path(ge=1, le=MAX_INTEGER)]


def _valid_title(value: str) -> str:
    title = clean_title(value)
    if not title:
        raise ValueError("The title cannot be empty")
    return title


def _valid_comment(value: str) -> str:
    # line breaks stay, other control characters do not
    lines = ["".join(" " if ch.isspace() else ch for ch in line if ch.isspace() or ch.isprintable() or ch in "\u200c\u200d") for line in value.splitlines()]
    if not "".join(lines).strip():
        raise ValueError("Write a comment first")
    return "\n".join(lines).strip()


Title = Annotated[str, Field(max_length=200), AfterValidator(_valid_title)]
# the editor sends more than what is stored, for example extra link attributes
Content = Annotated[str, Field(max_length=2 * MAX_CONTENT_CHARS)]


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class UserChoice(Body):
    user_id: Number


class Share(UserChoice):
    can_edit: bool = True


class Restore(Body):
    version: Number


class NewComment(Body):
    text: Annotated[str, Field(max_length=2000), AfterValidator(_valid_comment)]
    quote: Annotated[str, Field(max_length=200), AfterValidator(clean_title)] = ""


class NewDocument(Body):
    title: Title = "Untitled document"
    content: Content = ""
    template: Number | str | None = None  # the number of my own template, or the name of an included one
    copy_of: Number | None = None  # the document whose images are copied with the text


class Rename(Body):
    title: Title


class Save(Body):
    content: Content
    version: Number


def _time(value) -> str:
    # SQLite forgets the time zone, all times are stored in UTC
    return (value if value.tzinfo else value.replace(tzinfo=timezone.utc)).isoformat()


def _name(conn, user_id: int) -> str:
    return conn.execute(select(users.c.name).where(users.c.id == user_id)).scalar_one()


def _read_file(file: UploadFile, read):
    data = file.file.read(MAX_FILE_BYTES + 1)
    if not one_file.acquire(timeout=5):
        raise HTTPException(503, "The server is busy with other files. Try again in a moment.")
    try:
        return read(data)
    finally:
        one_file.release()


def _create(conn, user: dict, title: str, content: str) -> dict:
    if conn.execute(select(func.count()).select_from(documents)).scalar_one() >= MAX_DOCUMENTS:
        raise HTTPException(409, "This demo is full, no more documents can be created")
    document_id = conn.execute(
        insert(documents)
        .values(owner_id=user["id"], title=title, content=content, version=1, updated_at=now(), updated_by=user["id"])
        .returning(documents.c.id)
    ).scalar_one()
    return {"id": document_id}


# Session

@router.get("/users")
def list_users(request: Request):
    with request.app.state.engine.connect() as conn:
        return [dict(row) for row in conn.execute(select(users).order_by(users.c.id)).mappings()]


@router.get("/session")
def read_session(user: User):
    return user


@router.post("/session")
def choose_user(body: UserChoice, request: Request):
    with request.app.state.engine.connect() as conn:
        row = conn.execute(select(users).where(users.c.id == body.user_id)).mappings().first()
    if row is None:
        raise HTTPException(404, "Unknown user")
    return {"token": make_token(request.app.state.secret_key, row["id"])}


# Documents

@router.get("/documents")
def list_documents(request: Request, user: User):
    owner = users.alias("owner")
    editor = users.alias("editor")
    guests = select(func.count()).where(shares.c.document_id == documents.c.id).scalar_subquery()
    mine = select(shares.c.document_id).where(shares.c.user_id == user["id"])
    can_edit = select(shares.c.can_edit).where(
        shares.c.document_id == documents.c.id, shares.c.user_id == user["id"]).scalar_subquery()
    query = (
        select(documents.c.id, documents.c.title, documents.c.owner_id, documents.c.updated_at,
               owner.c.name.label("owner_name"), editor.c.name.label("updated_by_name"), guests.label("guests"),
               can_edit.label("can_edit"))
        .join(owner, owner.c.id == documents.c.owner_id)
        .join(editor, editor.c.id == documents.c.updated_by)
        .where((documents.c.owner_id == user["id"]) | documents.c.id.in_(mine))
        .order_by(documents.c.updated_at.desc())
    )
    with request.app.state.engine.connect() as conn:
        rows = [{**row, "updated_at": _time(row["updated_at"])} for row in conn.execute(query).mappings()]
    return {
        "owned": [row for row in rows if row["owner_id"] == user["id"]],
        "shared": [row for row in rows if row["owner_id"] != user["id"]],
    }


@router.post("/documents", status_code=201)
def create_document(body: NewDocument, request: Request, user: User):
    with request.app.state.engine.begin() as conn:
        title, content = body.title, clean_html(body.content)
        if body.template is not None:
            title, content = _template(conn, user, body.template)
        document = _create(conn, user, title, content)
        if body.copy_of:
            content = copy_images(conn, user, body.copy_of, document["id"], content)
            conn.execute(update(documents).where(documents.c.id == document["id"]).values(content=content))
        return document


@router.post("/documents/import", status_code=201)
def import_document(file: UploadFile, request: Request, user: User):
    title, content = _read_file(file, lambda data: file_to_html(file.filename or "", data))
    with request.app.state.engine.begin() as conn:
        return _create(conn, user, title, content)


@router.get("/documents/{document_id}")
def read_document(document_id: PathId, request: Request, user: User):
    with request.app.state.engine.connect() as conn:
        document = load_document(conn, document_id, user)
        guests = conn.execute(
            select(users, shares.c.can_edit).join(shares, shares.c.user_id == users.c.id)
            .where(shares.c.document_id == document_id).order_by(users.c.id)
        ).mappings()
        return {
            **document,
            "updated_at": _time(document["updated_at"]),
            "owner_name": _name(conn, document["owner_id"]),
            "updated_by_name": _name(conn, document["updated_by"]),
            "guests": [dict(row) for row in guests],
        }


@router.get("/documents/{document_id}/now")
def read_now(document_id: PathId, request: Request, user: User):
    """What an open page asks every few seconds, much lighter than the whole document.

    Asking is also what says that this person is here. It is kept in memory, because it is worth a few seconds.
    """
    with request.app.state.engine.connect() as conn:
        document = load_document(conn, document_id, user, with_text=False)
        guests = conn.execute(select(shares.c.user_id).where(shares.c.document_id == document_id)).scalars()
        allowed = {document["owner_id"], *guests}
        last_comment = conn.execute(
            select(func.count(), func.count(comments.c.resolved_by)).where(_open_comments(document))
        ).one()
    here, moment = request.app.state.here.setdefault(document_id, {}), time.monotonic()
    here[user["id"]] = moment
    return {
        "version": document["version"],
        "role": document["role"],
        "comments": list(last_comment),
        "here": [person for person, seen in list(here.items()) if person in allowed and moment - seen < HERE_SECONDS],
    }


@router.post("/documents/{document_id}/leave", status_code=204)
def leave(document_id: PathId, request: Request, user: User):
    """The page says that this person closed the document. Without it, the others know after a few seconds."""
    request.app.state.here.get(document_id, {}).pop(user["id"], None)


@router.get("/documents/{document_id}/markdown")
def read_markdown(document_id: PathId, request: Request, user: User):
    with request.app.state.engine.connect() as conn:
        return Response(to_markdown(load_document(conn, document_id, user)["content"]), media_type="text/markdown")


@router.delete("/documents/{document_id}", status_code=204)
def delete_document(document_id: PathId, request: Request, user: User):
    with request.app.state.engine.begin() as conn:
        load_document(conn, document_id, user, to="manage")
        for table in (images, shares, versions, comments):
            conn.execute(delete(table).where(table.c.document_id == document_id))
        conn.execute(delete(documents).where(documents.c.id == document_id))


@router.patch("/documents/{document_id}")
def rename_document(document_id: PathId, body: Rename, request: Request, user: User):
    with request.app.state.engine.begin() as conn:
        load_document(conn, document_id, user, to="manage")
        conn.execute(update(documents).where(documents.c.id == document_id).values(title=body.title))
    return {"title": body.title}


@router.put("/documents/{document_id}/content")
def save_content(document_id: PathId, body: Save, request: Request, user: User):
    with request.app.state.engine.begin() as conn:
        before = load_document(conn, document_id, user, to="edit")  # first, so a stranger cannot make the server clean text
        return _write(conn, before, user, clean_html(body.content), body.version)


def _write(conn, before: dict, user: dict, content: str, version: int, restored: bool = False) -> dict:
    """Save only on top of the version that the person was looking at."""
    document_id = before["id"]
    # one statement compares and writes, so two people saving at once cannot both win
    saved = conn.execute(
        update(documents)
        .where(documents.c.id == document_id, documents.c.version == version)
        .values(content=content, version=version + 1, updated_at=now(), updated_by=user["id"])
    )
    if saved.rowcount == 1:
        load_document(conn, document_id, user, to="edit", with_text=False)  # the access can end while the text is cleaned
        remember(conn, before, user, content, version + 1, restored)
        return {"version": version + 1}

    latest = load_document(conn, document_id, user)
    if latest["content"] == content:
        # a retry of a save whose answer was lost on the way, nothing to fix
        return {"version": latest["version"]}
    raise HTTPException(409, f"{_name(conn, latest['updated_by'])} saved a newer version")


# Images

@router.post("/documents/{document_id}/images", status_code=201)
def add_image(document_id: PathId, file: UploadFile, request: Request, user: User):
    engine = request.app.state.engine
    with engine.connect() as conn:
        load_document(conn, document_id, user, to="edit")  # first, so a stranger cannot make the server open pictures
    data = _read_file(file, read_picture)
    with engine.begin() as conn:
        document = load_document(conn, document_id, user, to="edit")
        count = select(func.count()).where(images.c.document_id == document_id)
        if conn.execute(count).scalar_one() >= MAX_IMAGES:
            older = conn.execute(select(versions.c.content).where(versions.c.document_id == document_id)).scalars()
            remove_unused(conn, document_id, [document["content"], *older])
        if conn.execute(count).scalar_one() >= MAX_IMAGES:
            raise HTTPException(409, f"A document can hold {MAX_IMAGES} images")
        if conn.execute(select(func.count()).select_from(images)).scalar_one() >= MAX_ALL_IMAGES:
            raise HTTPException(409, "This demo is full, no more images can be added")
        return {"id": conn.execute(
            insert(images).values(document_id=document_id, data=data, added_by=user["id"]).returning(images.c.id)
        ).scalar_one()}


@router.get("/documents/{document_id}/images/{image_id}")
def read_image(document_id: PathId, image_id: PathId, request: Request, user: User):
    with request.app.state.engine.connect() as conn:
        document = load_document(conn, document_id, user, with_text=False)
        data = conn.execute(select(images.c.data).where(visible_image(document, user, image_id))).scalar()
    if data is None:
        raise HTTPException(404, "Image not found")
    return Response(bytes(data), media_type="image/webp")


# History

@router.get("/documents/{document_id}/history")
def list_history(document_id: PathId, request: Request, user: User):
    with request.app.state.engine.connect() as conn:
        document = load_document(conn, document_id, user)
        query = (
            select(versions.c.id, versions.c.version, versions.c.saved_at, users.c.name.label("saved_by_name"))
            .join(users, users.c.id == versions.c.saved_by)
            .where(visible(document)).order_by(versions.c.id.desc())
        )
        return [
            {**row, "saved_at": _time(row["saved_at"]), "current": row["version"] == document["version"]}
            for row in conn.execute(query).mappings()
        ]


def _version(conn, document: dict, version_id: int) -> str:
    content = conn.execute(select(versions.c.content).where(versions.c.id == version_id, visible(document))).scalar()
    if content is None:
        raise HTTPException(404, "This version is no longer available")
    return content


@router.get("/documents/{document_id}/history/{version_id}")
def read_history(document_id: PathId, version_id: PathId, request: Request, user: User):
    with request.app.state.engine.connect() as conn:
        return {"content": _version(conn, load_document(conn, document_id, user), version_id)}


@router.post("/documents/{document_id}/history/{version_id}/restore")
def restore(document_id: PathId, version_id: PathId, body: Restore, request: Request, user: User):
    """An old version comes back as a new one, with the same rules as any other save."""
    with request.app.state.engine.begin() as conn:
        document = load_document(conn, document_id, user, to="edit")
        return _write(conn, document, user, _version(conn, document, version_id), body.version, restored=True)


# Comments

def _open_comments(document: dict):
    """A guest does not see comments about a text from before the document was shared with them."""
    return (comments.c.document_id == document["id"]) & (comments.c.version >= document["since"])


@router.get("/documents/{document_id}/comments")
def list_comments(document_id: PathId, request: Request, user: User):
    query = (
        select(comments.c.id, comments.c.text, comments.c.quote, comments.c.created_at, comments.c.user_id,
               users.c.name, comments.c.resolved_by)
        .join(users, users.c.id == comments.c.user_id)
        .order_by(comments.c.id)
    )
    with request.app.state.engine.connect() as conn:
        query = query.where(_open_comments(load_document(conn, document_id, user, with_text=False)))
        return [{**row, "created_at": _time(row["created_at"])} for row in conn.execute(query).mappings()]


@router.post("/documents/{document_id}/comments", status_code=201)
def add_comment(document_id: PathId, body: NewComment, request: Request, user: User):
    with request.app.state.engine.begin() as conn:
        document = load_document(conn, document_id, user, to="edit", with_text=False)
        count = select(func.count()).where(comments.c.document_id == document_id)
        if conn.execute(count).scalar_one() >= MAX_COMMENTS:
            raise HTTPException(409, f"A document can hold {MAX_COMMENTS} comments")
        return {"id": conn.execute(
            insert(comments)
            .values(
                document_id=document_id, user_id=user["id"], version=document["version"],
                quote=body.quote, text=body.text, created_at=now(),
            )
            .returning(comments.c.id)
        ).scalar_one()}


@router.post("/documents/{document_id}/comments/{comment_id}/resolve", status_code=204)
def resolve_comment(document_id: PathId, comment_id: PathId, request: Request, user: User):
    with request.app.state.engine.begin() as conn:
        document = load_document(conn, document_id, user, to="edit", with_text=False)
        found = conn.execute(
            update(comments).where(comments.c.id == comment_id, _open_comments(document))
            .values(resolved_by=user["id"])
        )
        if found.rowcount == 0:
            raise HTTPException(404, "Comment not found")


# Templates

def _template(conn, user: dict, template: int | str) -> tuple[str, str]:
    if isinstance(template, str):
        if template not in SAMPLES:
            raise HTTPException(404, "Template not found")
        return SAMPLES[template]["title"], SAMPLES[template]["content"]
    row = conn.execute(
        select(templates).where(templates.c.id == template, templates.c.owner_id == user["id"])
    ).mappings().first()
    if row is None:
        raise HTTPException(404, "Template not found")
    return row["title"], row["content"]


@router.get("/templates")
def list_templates(request: Request, user: User):
    query = select(templates).where(templates.c.owner_id == user["id"]).order_by(templates.c.id)
    with request.app.state.engine.connect() as conn:
        mine = [
            {"id": row["id"], "title": row["title"], "about": preview(row["content"])}
            for row in conn.execute(query).mappings()
        ]
    return {
        "included": [{"id": key, "title": item["title"], "about": item["about"]} for key, item in SAMPLES.items()],
        "mine": mine,
    }


@router.post("/templates/import", status_code=201)
def import_template(file: UploadFile, request: Request, user: User):
    title, content = _read_file(file, lambda data: file_to_html(file.filename or "", data))
    with request.app.state.engine.begin() as conn:
        count = select(func.count()).where(templates.c.owner_id == user["id"])
        if conn.execute(count).scalar_one() >= MAX_TEMPLATES:
            raise HTTPException(409, f"You already have {MAX_TEMPLATES} templates, remove one first")
        return {"id": conn.execute(
            insert(templates).values(owner_id=user["id"], title=title, content=content).returning(templates.c.id)
        ).scalar_one()}


@router.delete("/templates/{template_id}", status_code=204)
def remove_template(template_id: PathId, request: Request, user: User):
    with request.app.state.engine.begin() as conn:
        removed = conn.execute(
            delete(templates).where(templates.c.id == template_id, templates.c.owner_id == user["id"])
        )
        if removed.rowcount == 0:
            raise HTTPException(404, "Template not found")


# Sharing

@router.post("/documents/{document_id}/shares", status_code=204)
def share_document(document_id: PathId, body: Share, request: Request, user: User):
    """Give access, or change what a guest can do."""
    with request.app.state.engine.begin() as conn:
        document = load_document(conn, document_id, user, to="manage")
        if body.user_id == user["id"]:
            raise HTTPException(422, "You already own this document")
        if not conn.execute(select(users.c.id).where(users.c.id == body.user_id)).first():
            raise HTTPException(404, "Unknown user")
        try:
            with conn.begin_nested():
                conn.execute(insert(shares).values(
                    document_id=document_id, user_id=body.user_id, can_edit=body.can_edit, since=document["version"],
                ))
        except IntegrityError:
            # it was already shared with this person, only the role can change
            conn.execute(
                update(shares).where(shares.c.document_id == document_id, shares.c.user_id == body.user_id)
                .values(can_edit=body.can_edit)
            )


@router.delete("/documents/{document_id}/shares/{guest_id}", status_code=204)
def revoke_access(document_id: PathId, guest_id: PathId, request: Request, user: User):
    with request.app.state.engine.begin() as conn:
        load_document(conn, document_id, user, to="manage")
        conn.execute(delete(shares).where(shares.c.document_id == document_id, shares.c.user_id == guest_id))
