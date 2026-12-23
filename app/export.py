"""Write a document as Markdown. Colors, fonts, underline, alignment and images have no place there."""
import re
from html.parser import HTMLParser
from urllib.parse import quote

MARKS = {"strong": "**", "em": "*", "s": "~~"}
MAX_LEVELS = 5  # deeper lists and quotes would repeat their margin in every line


def _escape(text: str) -> str:
    text = re.sub(r"([\\`*_\[\]<>|~])", r"\\\1", text)
    return re.sub(r"^(\s*)([#+-]|\d+[.)])(?=\s)", lambda m: f"{m[1]}{m[2][:-1]}\\{m[2][-1]}", text)


def _formula(latex: str, sign: str, is_cell: bool) -> str:
    """The same equation, without anything that could end it early or that a reader without LaTeX could take for a link."""
    latex = " ".join(latex.split()).replace("<", "\\lt ").replace(">", "\\gt ")
    latex = re.sub(r"\\.|\$", lambda match: match[0] if len(match[0]) > 1 else "\\$", latex.rstrip("\\"))
    latex = re.sub(r"\](?=[(\[:])", "] ", latex).replace("`", "'")
    if is_cell:
        latex = latex.replace("\\|", "\\Vert ").replace("|", "\\vert ")
    return sign + latex.strip() + sign if latex.strip() else ""


def _fence(text: str, least: int) -> str:
    return "`" * max(least, 1 + max(map(len, re.findall(r"`+", text)), default=0))


class _Writer(HTMLParser):
    def __init__(self):
        super().__init__()
        self.lines = []  # finished blocks
        self.items = set()  # which of them start an item of a list, those need no blank line between them
        self.text = ""  # the block that is being written
        self.lists = []  # one entry for each open list: the next number, or None for bullets
        self.marker = ""  # the bullet or number that the next line needs
        self.quotes = 0
        self.links = []
        self.table = []
        self.row = None  # the cells of the open row
        self.inner_tables = 0  # a table inside a cell becomes text
        self.code = None  # the tag that holds code, "pre" or "code", and nothing else counts until it ends
        self.before_code = ""
        self.heading = ""

    def handle_starttag(self, tag, attributes):
        values = dict(attributes)
        if self.code:
            self.text += "\n" if tag == "br" else ""
        elif tag == "code" or tag == "pre" and self.row is None:
            if tag == "pre":
                self.end_block()
            self.code, self.before_code, self.text = tag, self.text, ""
        elif values.get("data-formula"):
            sign = "$$" if values.get("data-display") else "$"
            self.text += _formula(values["data-formula"], sign, self.row is not None)
        elif tag in MARKS:
            self.text += MARKS[tag]
        elif tag == "br":
            self.text += " " if self.row is not None else "\\\n"
        elif tag == "a":
            if self.text.endswith("!"):
                self.text = self.text[:-1] + "\\!"  # it would turn the link into an image
            self.links.append(values.get("href") or "")
            self.text += "["
        elif tag == "img":
            self.text += f"*(image: {_escape(' '.join((values.get('alt') or 'no description').split()))})*"
            self.end_block()
        elif self.row is not None:
            self.inner_tables += tag == "table"
        elif tag in ("h1", "h2", "h3"):
            self.heading = "#" * int(tag[1]) + " "
        elif tag in ("ul", "ol"):
            self.end_block()
            start = values.get("start") or "1"
            self.lists.append(None if tag == "ul" else int(start) if re.fullmatch("[0-9]{1,9}", start) else 1)
        elif tag == "li" and self.lists:
            number = self.lists[-1]
            self.marker = "- " if number is None else f"{number}. "
            if number is not None:
                self.lists[-1] += 1
        elif tag == "blockquote":
            self.end_block()
            self.quotes += 1
        elif tag == "hr":
            self.end_block()
            self.lines.append(self.prefix() + "---")
        elif tag == "table":
            self.end_block()
            self.table = []
        elif tag == "tr":
            self.row = []

    def handle_endtag(self, tag):
        if self.code:
            if tag == self.code:
                self.end_code()
        elif tag in MARKS:
            self.text += MARKS[tag]
        elif tag == "a" and self.links:
            self.text += f"]({re.sub(r'[^!#-&*-;=?-Z_a-z~%]', lambda match: quote(match[0]), self.links.pop())})"
        elif self.inner_tables:
            self.inner_tables -= tag == "table"
            self.text += " "
        elif tag in ("p", "h1", "h2", "h3", "li"):
            self.end_block()
        elif tag in ("ul", "ol") and self.lists and self.row is None:
            self.lists.pop()
        elif tag == "blockquote" and self.row is None:
            self.end_block()
            self.quotes = max(0, self.quotes - 1)
        elif tag in ("td", "th") and self.row is not None:
            self.row.append(" ".join(self.text.split()))
            self.text = self.heading = ""
        elif tag == "tr" and self.row is not None:
            self.table.append(self.row)
            self.row = None
        elif tag == "table":
            self.end_table()

    def end_code(self):
        code, tag, self.text, self.code = self.text, self.code, self.before_code, None
        if tag == "pre":
            fence = _fence(code, 3)
            self.text = f"{fence}\n{code.strip(chr(10))}\n{fence}"
            self.end_block()
        elif code.strip():
            code = " ".join(code.split())
            code = code.replace("|", "\\|") if self.row is not None else code
            space = " " if "`" in code else ""
            self.text += f"{_fence(code, 1)}{space}{code}{space}{_fence(code, 1)}"

    def handle_data(self, data):
        self.text += data if self.code else _escape(data) if not self.text else _escape("x" + data)[1:]

    def prefix(self) -> str:
        return "> " * min(self.quotes, MAX_LEVELS)

    def end_block(self):
        if self.row is not None:
            self.text += " "  # a cell holds one line
            return
        text = self.text.strip("\n") if self.text.strip() else ""
        self.text = ""
        if not text:
            return
        indent = "    " * min(max(0, len(self.lists) - 1), MAX_LEVELS)
        first = indent + (self.marker if self.lists else "")
        rest = indent + ("    " if self.lists else "")
        first = first if self.marker or not self.lists else rest
        lines = (self.heading + text).split("\n")
        if self.marker:
            self.items.add(len(self.lines))
        self.lines.append("\n".join((self.prefix() + (rest if i else first) + line).rstrip() for i, line in enumerate(lines)))
        self.marker = self.heading = ""

    def end_table(self):
        width = max(map(len, self.table), default=0)
        if width:
            rows = ["| " + " | ".join(row + [""] * (width - len(row))) + " |" for row in self.table]
            rows.insert(1, "|" + " --- |" * width)
            self.lines.append("\n".join(self.prefix() + row for row in rows))
        self.table = []


def to_markdown(content: str) -> str:
    writer = _Writer()
    writer.feed(content)
    writer.close()
    writer.row = None
    if writer.code:
        writer.end_code()
    writer.end_block()
    result = ""
    for index, block in enumerate(writer.lines):
        together = index in writer.items and index - 1 in writer.items
        result += ("" if not index else "\n" if together else "\n\n") + block
    return result + "\n"
