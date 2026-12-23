"""Tables, database connection and demo data."""
import os
from datetime import datetime, timezone

from sqlalchemy import (
    Boolean, Column, DateTime, ForeignKey, Integer, LargeBinary, MetaData, String, Table, Text, create_engine, insert, inspect, select, text,
)

metadata = MetaData()

users = Table(
    "users",
    metadata,
    Column("id", Integer, primary_key=True),
    Column("name", String(80), nullable=False, unique=True),
)

documents = Table(
    "documents",
    metadata,
    Column("id", Integer, primary_key=True),
    Column("owner_id", ForeignKey("users.id"), nullable=False, index=True),
    Column("title", String(200), nullable=False),
    Column("content", Text, nullable=False),
    # version grows by one on every content save, it is how conflicts are detected
    Column("version", Integer, nullable=False, default=1),
    Column("updated_at", DateTime(timezone=True), nullable=False),
    Column("updated_by", ForeignKey("users.id"), nullable=False),
)

shares = Table(
    "shares",
    metadata,
    Column("document_id", ForeignKey("documents.id"), primary_key=True),
    Column("user_id", ForeignKey("users.id"), primary_key=True),
    Column("can_edit", Boolean, nullable=False, default=True),
    # the version of the document when it was shared, older ones stay private
    Column("since", Integer, nullable=False, default=1),
)

versions = Table(
    "versions",
    metadata,
    Column("id", Integer, primary_key=True),
    Column("document_id", ForeignKey("documents.id"), nullable=False, index=True),
    Column("version", Integer, nullable=False),
    Column("content", Text, nullable=False),
    Column("saved_by", ForeignKey("users.id"), nullable=False),
    Column("saved_at", DateTime(timezone=True), nullable=False),
    # saves of one person join this entry until this moment
    Column("open_until", DateTime(timezone=True), nullable=False),
)

comments = Table(
    "comments",
    metadata,
    Column("id", Integer, primary_key=True),
    Column("document_id", ForeignKey("documents.id"), nullable=False, index=True),
    Column("user_id", ForeignKey("users.id"), nullable=False),
    # the version of the document that the person was looking at
    Column("version", Integer, nullable=False),
    Column("quote", String(200), nullable=False),
    Column("text", String(2000), nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("resolved_by", ForeignKey("users.id")),
)

templates = Table(
    "templates",
    metadata,
    Column("id", Integer, primary_key=True),
    Column("owner_id", ForeignKey("users.id"), nullable=False, index=True),
    Column("title", String(200), nullable=False),
    Column("content", Text, nullable=False),
)

# images live in the database because the disk of the free server is erased on every restart
images = Table(
    "images",
    metadata,
    Column("id", Integer, primary_key=True),
    Column("document_id", ForeignKey("documents.id"), nullable=False, index=True),
    Column("data", LargeBinary, nullable=False),
    Column("added_by", ForeignKey("users.id")),
)

DEMO_USERS = ["Ana Torres", "Ben Carter", "Chloe Park"]
WELCOME = (
    "<p>This document belongs to <strong>Ana</strong> and is shared with <strong>Ben</strong>. "
    "Try the main ideas in about 3 minutes.</p>"
    "<ol>"
    "<li><p><strong>Write something here.</strong> It saves by itself, look for <em>Saved</em> at the top.</p></li>"
    "<li><p><strong>Open this page in a second tab</strong> and choose Ben there. Each tab can be a different person.</p></li>"
    "<li><p><strong>Write in both tabs almost at the same time,</strong> one person in the first paragraph and the other below the table. "
    "Nothing is lost: the second person is asked what to do, and can combine both texts.</p></li>"
    "<li><p><strong>Insert, Equation:</strong> write it in LaTeX. Click this one to edit it: "
    '<span data-formula="i\\hbar\\frac{\\partial}{\\partial t}\\Psi=\\hat{H}\\Psi"></span></p></li>'
    "<li><p><strong>Review:</strong> select some words and add a comment. The other tab shows it in a few seconds.</p></li>"
    "<li><p><strong>File, Version history:</strong> open an earlier version, and restore it if you want.</p></li>"
    "<li><p><strong>Share</strong> with Chloe as <em>Can view</em> (only Ana can do it), then look as Chloe.</p></li>"
    "<li><p><strong>View:</strong> dark theme, larger text and other reading options, only for you.</p></li>"
    "</ol>"
    "<h2>Who can do what</h2>"
    "<table><tbody>"
    "<tr><th><p>Role</p></th><th><p>Read</p></th><th><p>Edit and comment</p></th><th><p>Share, rename and delete</p></th></tr>"
    "<tr><td><p>Owner</p></td><td><p>Yes</p></td><td><p>Yes</p></td><td><p>Yes</p></td></tr>"
    "<tr><td><p>Can edit</p></td><td><p>Yes</p></td><td><p>Yes</p></td><td><p>No</p></td></tr>"
    "<tr><td><p>Can view</p></td><td><p>Yes</p></td><td><p>No</p></td><td><p>No</p></td></tr>"
    "</tbody></table><p></p>"
)


def now() -> datetime:
    return datetime.now(timezone.utc)


def normalize_url(url: str) -> str:
    """Hosts hand out postgres:// or postgresql://, SQLAlchemy needs the driver name too."""
    for prefix in ("postgres://", "postgresql://"):
        if url.startswith(prefix):
            return "postgresql+psycopg://" + url[len(prefix):]
    return url


def make_engine(url: str | None = None):
    url = url or os.environ.get("DATABASE_URL", "").strip()
    if not url:
        if "RENDER" in os.environ:
            # a local file would work today and disappear on the next restart, so stop instead
            raise RuntimeError("Set DATABASE_URL, this server does not keep local files")
        url = "sqlite:///local.db"
    url = normalize_url(url)
    options = {"sslmode": "require"} if "RENDER" in os.environ and "sslmode" not in url else {}
    # pool_pre_ping replaces connections that a sleeping database already closed
    # hide_parameters keeps the text of the documents out of the logs
    return create_engine(url, pool_pre_ping=True, hide_parameters=True, connect_args=options)


def prepare_database(engine) -> None:
    """Create missing tables, and add the demo users and one shared document the first time."""
    metadata.create_all(engine)
    with engine.begin() as conn:
        # the first version of the application had no roles, everyone who had access could edit
        for table, name, kind in (
            ("shares", "can_edit", "BOOLEAN NOT NULL DEFAULT TRUE"),
            ("shares", "since", "INTEGER NOT NULL DEFAULT 1"),
            ("images", "added_by", "INTEGER REFERENCES users (id)"),
        ):
            if name not in {column["name"] for column in inspect(conn).get_columns(table)}:
                safely = "IF NOT EXISTS " if conn.dialect.name == "postgresql" else ""
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {safely}{name} {kind}"))
        if conn.execute(select(users.c.id).limit(1)).first():
            return
        ids = [
            conn.execute(insert(users).values(name=name).returning(users.c.id)).scalar_one()
            for name in DEMO_USERS
        ]
        document_id = conn.execute(
            insert(documents)
            .values(owner_id=ids[0], title="Welcome to Inkeleon", content=WELCOME, version=1,
                    updated_at=now(), updated_by=ids[0])
            .returning(documents.c.id)
        ).scalar_one()
        conn.execute(insert(shares).values(document_id=document_id, user_id=ids[1]))
