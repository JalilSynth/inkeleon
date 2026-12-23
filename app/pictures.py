"""Pictures: check them, make them small and give a copy its own ones."""
import io
import logging
import re

from fastapi import HTTPException
from PIL import Image, ImageOps
from sqlalchemy import delete, func, insert, literal, or_, select

from .access import load_document
from .content import MAX_FILE_BYTES, ContentProblem
from .db import documents, images, versions
from .history import visible

MAX_PIXELS = 8_000_000  # one of 20 million filled 485 MB, the page makes photos smaller before sending them
MAX_SIDE = 1600
MAX_IMAGES = 20  # for each document
KEEP_NEWEST = 5  # just added, perhaps the text that shows them is not saved yet
MAX_ALL_IMAGES = 300  # keeps a public demo inside the free database

log = logging.getLogger(__name__)


def read_picture(data: bytes) -> bytes:
    """Return a new small WebP. Only the visible pixels survive, not the place, the camera or hidden data."""
    if len(data) > MAX_FILE_BYTES:
        raise ContentProblem("The image is larger than 2 MB")
    try:
        with Image.open(io.BytesIO(data), formats=["PNG", "JPEG", "WEBP"]) as picture:
            # opening reads only the header, so a small file cannot unfold into gigabytes
            if picture.width * picture.height > MAX_PIXELS:
                raise ContentProblem("The image has more than 8 million pixels")
            picture = ImageOps.exif_transpose(picture)  # phones save the rotation apart
            picture = picture.convert("RGBA" if picture.has_transparency_data else "RGB")
            picture.thumbnail((MAX_SIDE, MAX_SIDE))
            picture.info = {}
            out = io.BytesIO()
            picture.save(out, "WEBP", quality=82)
            return out.getvalue()
    except ContentProblem:
        raise
    except Exception as error:
        # a broken picture can fail at many points of the decoder, the user gets one clear message
        log.warning("image rejected: %s", type(error).__name__)
        raise ContentProblem("This is not a PNG, JPEG or WebP image, or it is damaged") from error


def visible_image(document: dict, user: dict, image_id: int):
    """A guest sees an image only if it is in a text that they can open, or if they added it."""
    found = (images.c.id == image_id) & (images.c.document_id == document["id"])
    if document["role"] == "owner":
        return found
    shown = f'data-image="{image_id}"'
    return found & or_(
        images.c.added_by == user["id"],
        select(documents.c.id).where(documents.c.id == document["id"], documents.c.content.contains(shown)).exists(),
        select(versions.c.id).where(visible(document), versions.c.content.contains(shown)).exists(),
    )


def remove_unused(conn, document_id: int, texts: list[str]) -> None:
    """Delete the images that no text shows any more, to make room for new ones."""
    used = {int(number) for text in texts for number in re.findall(r'data-image="(\d+)"', text)}
    own = conn.execute(select(images.c.id).where(images.c.document_id == document_id).order_by(images.c.id)).scalars().all()
    unused = [number for number in own[:-KEEP_NEWEST] if number not in used]
    if unused:
        conn.execute(delete(images).where(images.c.id.in_(unused)))


def copy_images(conn, user: dict, source_id: int, target_id: int, content: str) -> str:
    """Give a copied document its own images, only from a document that this user can still open."""
    try:
        source = load_document(conn, source_id, user, with_text=False)
    except HTTPException:
        return content  # the text is saved anyway, its images say that they are not available
    copies = {}
    total = conn.execute(select(func.count()).select_from(images)).scalar_one()
    for old in dict.fromkeys(re.findall(r'<img [^>]*?data-image="(\d+)"', content)):
        if len(copies) >= MAX_IMAGES or total + len(copies) >= MAX_ALL_IMAGES:
            break
        row = select(literal(target_id), images.c.data, literal(user["id"])).where(visible_image(source, user, int(old)))
        new = conn.execute(insert(images).from_select(["document_id", "data", "added_by"], row).returning(images.c.id)).scalar()
        if new:
            copies[old] = new
    return re.sub(r'(<img [^>]*?data-image=")(\d+)"', lambda match: f'{match[1]}{copies.get(match[2], 0)}"', content)
