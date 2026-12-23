"""Clean every piece of HTML before it is stored, and turn uploaded files into clean HTML."""
import html
import io
import logging
import re
import zipfile
from pathlib import PurePath
from xml.parsers import expat

import mammoth
import nh3
from markdown_it import MarkdownIt

MAX_FILE_BYTES = 2 * 1024 * 1024
MAX_UNZIPPED_BYTES = 20 * 1024 * 1024
MAX_ZIP_ENTRIES = 1000
MAX_XML_NODES = 150_000
MAX_XML_ATTRIBUTES = 300_000
MAX_NAMESPACE_CHARS = 200  # Mammoth repeats the namespace in the name of every element
MAX_XML_CHARS = 2_000_000
MAX_XML_FIELDS = 1000  # Mammoth walks through all the open fields again for every piece of text
MAX_CONTENT_CHARS = 500_000
MAX_MARKDOWN_CHARS = 200_000  # hostile Markdown costs far more time per character than plain text
MAX_DEPTH = 100  # real documents nest a few levels, only an attack needs more
MAX_TAG_CHARS = 5000
MAX_TAGS = 30_000  # about 7,500 list items
SUPPORTED = (".txt", ".md", ".docx")

ALLOWED_TAGS = {
    "p", "br", "strong", "em", "u", "s", "span", "h1", "h2", "h3", "ul", "ol", "li", "blockquote",
    "code", "pre", "hr", "sup", "sub", "a", "img", "table", "thead", "tbody", "tr", "th", "td",
}
CELL = {"colspan", "rowspan"}
# an image is only a number, so a document can never load something from another site
# an equation is only its LaTeX text, the browser of each reader draws it
ALLOWED_ATTRIBUTES = {"span": {"data-formula"}, "a": {"href"}, "ol": {"start"}, "img": {"data-image", "alt"}, "td": CELL, "th": CELL}

# Formatting is stored as names from a fixed list, never as free styles. Each theme decides how a name looks.
BLOCK_VALUES = {
    "data-align": {"center", "right", "justify"},
    "data-indent": {"1", "2", "3", "4", "5", "6"},
    "data-line": {"1", "1.5", "2"},
}
ALLOWED_VALUES = {
    "span": {
        "data-font": {"sans", "serif", "legible"},
        "data-size": {"small", "large", "huge", *map(str, range(8, 73))},  # the names come from older documents
        "data-color": {
            "red", "orange", "gold", "brown", "green", "teal", "sky", "blue", "indigo", "purple", "pink", "gray",
        },
        "data-display": {"block"},
        "data-highlight": {"yellow", "orange", "pink", "purple", "blue", "turquoise", "green", "gray"},
    },
    "hr": {"data-break": {"page"}},
    **{tag: BLOCK_VALUES for tag in ("p", "h1", "h2", "h3")},
    "img": {"data-width": {"small", "medium"}},
}
MAX_ALT_CHARS = 500
MAX_CELL_SPAN = 20
MAX_FORMULA_CHARS = 1000
MAX_ALL_FORMULAS_CHARS = 20_000  # drawing them is the slowest part of opening a document
MAX_COLUMNS = 60
MAX_TABLE_AREA = 20_000  # places in all the tables together, the editor fills each one with a cell
VOID_TAGS = {"br", "hr", "img"}

# HTML inside a Markdown file is shown as plain text
MARKDOWN = MarkdownIt("commonmark", {"html": False}).enable(["table", "strikethrough"])
MARKDOWN.add_render_rule("softbreak", lambda *_: " ")
# images of a file are left out, the page says so before importing
MARKDOWN.add_render_rule("image", lambda *_: "")

log = logging.getLogger(__name__)


class ContentProblem(Exception):
    """A message that is safe to show to the user."""


def check_structure(value: str) -> None:
    """Stop HTML that is small but would keep the cleaner busy for a minute."""
    problem = ContentProblem("The structure of this text is too complex to save")
    if value.count("<") > MAX_TAGS:
        raise problem
    depth = 0
    for closing, name, rest in re.findall(r"<(/?)([a-zA-Z][a-zA-Z0-9]*)([^<>]*)", value):
        if name.lower() not in VOID_TAGS:
            depth = max(0, depth - 1) if closing else depth + 1
        if depth > MAX_DEPTH or len(rest) > MAX_TAG_CHARS:
            raise problem


def check_tables(value: str) -> None:
    """A few wide cells and many short rows are a small text, but a huge table on the screen of every reader."""
    area = 0
    open_tables = []  # for each one: rows, columns of this row, places of this row, places of the largest row
    for closing, name, rest in re.findall(r"<(/?)(table|tr|td|th)\b([^>]*)", value):
        if name == "table" and not closing:
            open_tables.append([0, 0, 0, 0])
        elif not open_tables:
            continue
        elif name == "table":
            rows, _, _, largest = open_tables.pop()
            area += rows * largest
        elif not closing:
            table = open_tables[-1]
            if name == "tr":
                table[0] += 1
                table[1] = table[2] = 0
                continue
            spans = {key: int(number) for key, number in re.findall(r'(colspan|rowspan)="(\d+)"', rest)}
            table[1] += spans.get("colspan", 1)
            table[2] += spans.get("colspan", 1) * spans.get("rowspan", 1)
            table[3] = max(table[3], table[2])
            if table[1] > MAX_COLUMNS:
                raise ContentProblem(f"A table can have up to {MAX_COLUMNS} columns")
    if area > MAX_TABLE_AREA:
        raise ContentProblem("The tables of this text are too large to edit here")


def check_formulas(value: str) -> None:
    formulas = [len(html.unescape(text)) for text in re.findall(r'<span\b[^>]*? data-formula="([^"]*)"', value)]
    if max(formulas, default=0) > MAX_FORMULA_CHARS:
        raise ContentProblem("An equation can have up to 1,000 characters")
    if sum(formulas) > MAX_ALL_FORMULAS_CHARS:
        raise ContentProblem("The equations of this document are too long together, the limit is 20,000 characters")


def _check_attribute(tag: str, name: str, value: str) -> str | None:
    if name == "data-image":
        return value if re.fullmatch(r"[0-9]{1,9}", value) else None
    if name in CELL:
        return value if re.fullmatch(r"[0-9]{1,2}", value) and 1 <= int(value) <= MAX_CELL_SPAN else None
    return value[:MAX_ALT_CHARS] if name == "alt" else value


def clean_html(value: str) -> str:
    value = value.replace("\x00", "")
    check_structure(value)
    # the editor has three heading levels, deeper ones become level three
    value = re.sub(r"<(/?)h[456]\b", r"<\1h3", value, flags=re.IGNORECASE)
    result = nh3.clean(
        value,
        tags=ALLOWED_TAGS,
        attributes=ALLOWED_ATTRIBUTES,
        tag_attribute_values=ALLOWED_VALUES,
        attribute_filter=_check_attribute,
        url_schemes={"http", "https", "mailto"},
    )
    # an image without its number came from another place, nothing could be shown there
    result = re.sub(r"<img(?![^>]* data-image=)[^>]*>", "", result)
    # again on the clean text: before, a tag written inside an attribute could hide the real depth
    check_structure(result)
    check_tables(result)
    check_formulas(result)
    # cleaning can make the text longer, so the limit is checked on what will be stored
    if len(result) > MAX_CONTENT_CHARS:
        raise ContentProblem("The document is too long to edit here, the limit is 500,000 characters")
    return result


def preview(value: str) -> str:
    """The first words of a document, as plain text."""
    return " ".join(html.unescape(re.sub(r"<[^>]*>", " ", value[:2000])).split())[:120]


def clean_title(value: str) -> str:
    """Remove control characters and repeated spaces."""
    joiners = "\u200c\u200d"  # invisible, but they hold some emoji and words together
    printable = "".join(ch if ch.isprintable() or ch in joiners else " " for ch in value)
    return " ".join(printable.split())[:200].strip()


def file_to_html(filename: str, data: bytes) -> tuple[str, str]:
    """Return a title and clean HTML, or raise ContentProblem."""
    path = PurePath(filename.replace("\\", "/"))
    extension = path.suffix.lower()
    if extension not in SUPPORTED:
        raise ContentProblem("Unsupported file type. Use .txt, .md or .docx")
    if len(data) > MAX_FILE_BYTES:
        raise ContentProblem("The file is larger than 2 MB")
    if not data.strip():
        raise ContentProblem("The file is empty")

    if extension == ".docx":
        raw = _docx_to_html(data)
    elif extension == ".md":
        raw = _markdown_to_html(_decode(data))
    else:
        raw = _text_to_html(_decode(data))

    result = clean_html(raw)
    if not re.sub(r"<[^>]*>", "", result).strip():
        raise ContentProblem("No text was found in this file")
    return clean_title(path.stem) or "Imported document", result


def _decode(data: bytes) -> str:
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        text = data.decode("utf-16", errors="replace")
    else:
        try:
            text = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            # older Windows editors save in this encoding
            text = data.decode("cp1252", errors="replace")
    if "\x00" in text:
        raise ContentProblem("This does not look like a text file")
    return text.replace("\r\n", "\n").replace("\r", "\n")


def _text_to_html(text: str) -> str:
    blocks = re.split(r"\n\s*\n", text.strip("\n"))
    return "".join("<p>" + html.escape(block).replace("\n", "<br>") + "</p>" for block in blocks)


def _markdown_to_html(text: str) -> str:
    if len(text) > MAX_MARKDOWN_CHARS:
        raise ContentProblem("This Markdown file is too long to import, the limit is 200,000 characters")
    # line breaks between tags mean nothing, but the editor would show them
    return re.sub(r"\n(?=</?(?:ul|ol|li|p|h[1-6]|blockquote|table|thead|tbody|tr|t[hd]|hr|pre)\b)", "", MARKDOWN.render(text)).strip()


def _check_xml_size(parts) -> None:
    """Count what Mammoth would build in memory for a .docx, and stop before it is too much.

    It uses the same parser as Mammoth, so another encoding or file name cannot hide anything from it.
    """
    nodes = attributes = characters = fields = 0
    problem = ContentProblem("The .docx file is too complex to import")

    def add(*_):
        nonlocal nodes
        nodes += 1
        if nodes > MAX_XML_NODES:
            raise problem

    def add_text(value):
        nonlocal characters
        characters += len(value)
        if characters > MAX_XML_CHARS:
            raise problem

    def add_element(name, values):
        nonlocal attributes, fields
        add()
        attributes += len(values)
        fields += name.endswith("fldChar") and "begin" in values.values()
        if attributes > MAX_XML_ATTRIBUTES or fields > MAX_XML_FIELDS:
            raise problem
        for attribute, value in values.items():
            add_text(value)
            # an emoji makes Python store every letter of a text in four bytes
            if attribute.startswith("xmlns") and (len(value) > MAX_NAMESPACE_CHARS or not value.isascii()):
                raise problem

    def refuse(*_):
        # Word never writes a DOCTYPE, and it can turn a tiny file into gigabytes
        raise ContentProblem("This .docx file is damaged or is not a Word document")

    for part in parts:
        parser = expat.ParserCreate()
        parser.StartDoctypeDeclHandler = refuse
        parser.StartElementHandler = add_element
        parser.CharacterDataHandler = add_text
        parser.CommentHandler = parser.ProcessingInstructionHandler = parser.StartCdataSectionHandler = add
        try:
            parser.Parse(part, True)
        except (expat.ExpatError, LookupError, ValueError):
            pass  # not XML, for example an image, or broken XML that Mammoth will reject too


def _docx_to_html(data: bytes) -> str:
    problem = ContentProblem("This .docx file is damaged or is not a Word document")
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            items = archive.infolist()
            # zipfile never reads more than the size declared here, so a false size cannot pass the limit
            if len(items) > MAX_ZIP_ENTRIES or sum(item.file_size for item in items) > MAX_UNZIPPED_BYTES:
                raise ContentProblem("The .docx file is too large once opened")
            if "word/document.xml" not in archive.namelist():
                raise problem
            _check_xml_size(archive.read(item) for item in items)
        result = mammoth.convert_to_html(
            io.BytesIO(data),
            style_map="u => u",  # Mammoth ignores underline unless it is mapped
            convert_image=lambda image: [],
        )
        return result.value
    except ContentProblem:
        raise
    except Exception as error:
        # a broken file can fail at many points inside the parser, the user gets one clear message
        log.warning("docx import failed: %s", type(error).__name__)
        raise problem from error
