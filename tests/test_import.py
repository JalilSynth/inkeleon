import io
import time
import zipfile

import pytest

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


def docx(body: str, extra: bytes = b"", main: str = "word/document.xml", doctype: str = "", encoding: str = "utf-8") -> bytes:
    """The smallest Word file that the importer accepts."""
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                         '<Default Extension="xml" ContentType="application/xml"/></Types>')
        archive.writestr("_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                         '<Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument"'
                         f' Target="{main}"/></Relationships>')
        xml = f'{doctype}<w:document xmlns:w="{W}"><w:body>{body}</w:body></w:document>'
        archive.writestr(main, f'<?xml version="1.0" encoding="{encoding}"?>'.encode() + xml.encode(encoding))
        if main != "word/document.xml":
            archive.writestr("word/document.xml", "<w/>")
        if extra:
            archive.writestr("word/extra.bin", extra)
    return out.getvalue()


MANY_ATTRIBUTES = "<w:p " + " ".join(f'a{i}=""' for i in range(100)) + "/>"
# each entity repeats the one before it, so a tiny file would become a huge one
ENTITIES = '<!DOCTYPE d [<!ENTITY c "<w:p/>"><!ENTITY b "&c;&c;&c;&c;"><!ENTITY a "&b;&b;&b;&b;">]>'


def upload(client, name, data):
    return client.post("/api/documents/import", files={"file": (name, data)})


def content(client, response):
    assert response.status_code == 201, response.text
    return client.get(f"/api/documents/{response.json()['id']}").json()


def test_text_file(people):
    ana = people[0]
    saved = content(ana, upload(ana, "Notas de año.txt", "Hola <b>\nlínea dos\n\nOtro".encode()))
    assert saved["title"] == "Notas de año"
    assert saved["content"] == "<p>Hola &lt;b&gt;<br>línea dos</p><p>Otro</p>"


def test_markdown_file_keeps_structure_and_drops_scripts(people):
    ana = people[0]
    text = "# Title\n\n**bold** and *italic*\n\n- one\n- two\n\n#### Deep\n\n<script>alert(1)</script>"
    saved = content(ana, upload(ana, "plan.md", text.encode()))["content"]
    for piece in ("<h1>Title</h1>", "<strong>bold</strong>", "<em>italic</em>", "<li>one</li>", "<h3>Deep</h3>"):
        assert piece in saved
    assert "<script" not in saved


def test_markdown_lists_and_tables(people):
    ana = people[0]
    text = "Intro:\n- one\n  - two\n    - three\n\n1. a\n   - b\n\n| x | y |\n|---|---|\n| 1 | 2 |"
    saved = content(ana, upload(ana, "lists.md", text.encode()))["content"]
    assert saved.count("<ul>") == 4
    assert "<tr><th>x</th><th>y</th></tr>" in saved and "<tr><td>1</td><td>2</td></tr>" in saved
    assert "\n" not in saved  # the editor would show it as an empty line


def test_word_file_keeps_bold_and_underline(people):
    ana = people[0]
    body = ("<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>strong</w:t></w:r>"
            '<w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t>lined</w:t></w:r></w:p>')
    saved = content(ana, upload(ana, "report.docx", docx(body)))["content"]
    assert saved == "<p><strong>strong</strong><u>lined</u></p>"


def test_word_table_and_literal_tags(people):
    ana = people[0]
    cell = "<w:tc><w:p><w:r><w:t>{}</w:t></w:r></w:p></w:tc>"
    body = "<w:p><w:r><w:t>&lt;b&gt;hi&lt;/b&gt;</w:t></w:r></w:p><w:tbl><w:tr>" + cell.format("Eva") + cell.format("30") + "</w:tr></w:tbl>"
    saved = content(ana, upload(ana, "table.docx", docx(body)))["content"]
    assert saved == "<p>&lt;b&gt;hi&lt;/b&gt;</p><table><tbody><tr><td><p>Eva</p></td><td><p>30</p></td></tr></tbody></table>"


@pytest.mark.parametrize("name, data, message", [
    ("photo.png", b"abc", "Unsupported"),
    ("empty.txt", b"  \n", "empty"),
    ("binary.txt", b"a\x00b", "text file"),
    ("big.txt", b"a" * (2 * 1024 * 1024 + 1), "2 MB"),
    ("broken.docx", b"this is not a zip", "damaged"),
    ("bad_xml.docx", docx("<w:p>"), "damaged"),
    ("comment.docx", docx("<w:p/>"), "No text"),
    ("many.docx", docx("<w:p/>" * 1_500_000), "too complex"),
    ("renamed.docx", docx("<w:p/>" * 200_000, main="word/big.bin"), "too complex"),
    ("entities.docx", docx("&a;", doctype=ENTITIES), "damaged"),
    ("hidden.docx", docx("&a;", doctype=ENTITIES, encoding="cp037"), "damaged"),
    ("attributes.docx", docx(MANY_ATTRIBUTES * 4_000), "too complex"),
    ("fields.docx", docx('<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p>' * 1_500), "too complex"),
    ("text.docx", docx("<w:p><w:r><w:t>" + "\U0001F600" * 2_100_000 + "</w:t></w:r></w:p>"), "too complex"),
    ("wide.docx", docx('<x:p xmlns:x="\U0001F600"/>'), "too complex"),
    ("namespace.docx", docx('<x:p xmlns:x="' + "u" * 4_000 + '"/>'), "too complex"),
    ("comments.docx", docx("<!---->" * 200_000), "too complex"),
    ("bomb.docx", docx("<w:p/>", extra=b"0" * (21 * 1024 * 1024)), "too large"),
])
def test_bad_files_get_a_clear_error_and_create_nothing(people, name, data, message):
    ana = people[0]
    before = len(ana.get("/api/documents").json()["owned"])
    response = upload(ana, name, data)
    assert response.status_code == 422
    assert message in response.json()["detail"]
    assert len(ana.get("/api/documents").json()["owned"]) == before


@pytest.mark.parametrize("data", [b"<a " * 20_000, b"> " * 60_000 + b"x", b"[" * 60_000, b"*a **b " * 20_000])
def test_small_hostile_markdown_does_not_hold_the_server(people, data):
    start = time.monotonic()
    assert upload(people[0], "a.md", data).status_code in (201, 422)
    assert time.monotonic() - start < 5


def test_long_markdown_is_refused_before_it_is_read(people):
    answer = upload(people[0], "long.md", b"![" * 100_001)
    assert answer.status_code == 422 and "too long" in answer.json()["detail"]
