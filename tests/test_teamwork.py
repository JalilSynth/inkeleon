"""Roles, history, presence, comments and export."""
import io
import time
from datetime import timedelta

import pytest
from PIL import Image
from sqlalchemy import create_engine, text

from app import history, routes
from app.db import make_engine, prepare_database
from app.export import to_markdown


def share(client, document, user_id=2, **options):
    return client.post(f"/api/documents/{document}/shares", json={"user_id": user_id, **options})


def save(client, document, content, version):
    return client.put(f"/api/documents/{document}/content", json={"content": content, "version": version})


def test_a_viewer_reads_and_changes_nothing(people, document):
    ana, ben, _ = people
    save(ana, document, "<p>second</p>", 1)
    comment = ana.post(f"/api/documents/{document}/comments", json={"text": "hello"}).json()["id"]
    entry = ana.get(f"/api/documents/{document}/history").json()[-1]["id"]
    assert share(ana, document, can_edit=False).status_code == 204
    path = f"/api/documents/{document}"
    assert ben.get(path).json()["role"] == "viewer"
    assert ben.get(path + "/markdown").text == "second\n"
    assert len(ben.get(path + "/comments").json()) == 1
    changes = [
        ("PUT", "/content", {"json": {"content": "x", "version": 2}}), ("PATCH", "", {"json": {"title": "x"}}), ("DELETE", "", {}),
        ("POST", "/images", {"files": {"file": ("a.png", b"x")}}), ("POST", "/comments", {"json": {"text": "x"}}),
        ("POST", f"/comments/{comment}/resolve", {}), ("POST", f"/history/{entry}/restore", {"json": {"version": 2}}),
        ("POST", "/shares", {"json": {"user_id": 3}}),
    ]
    for method, end, body in changes:
        assert ben.request(method, path + end, **body).status_code == 403, (method, end)
    # the owner can change the role at any moment
    share(ana, document, can_edit=True)
    assert ben.get(path + "/now").json()["role"] == "editor" and save(ben, document, "<p>ben</p>", 2).status_code == 200
    share(ana, document, can_edit=False)
    assert save(ben, document, "<p>late</p>", 3).status_code == 403


def test_a_stranger_reaches_none_of_it(people, document):
    ana, _, chloe = people
    save(ana, document, "<p>second</p>", 1)
    entry = ana.get(f"/api/documents/{document}/history").json()[0]["id"]
    comment = ana.post(f"/api/documents/{document}/comments", json={"text": "hello"}).json()["id"]
    path, own = f"/api/documents/{document}", chloe.post("/api/documents", json={}).json()["id"]
    for end in ("/now", "/markdown", "/history", f"/history/{entry}", "/comments"):
        assert chloe.get(path + end).status_code == 404, end
    assert chloe.post(path + f"/history/{entry}/restore", json={"version": 2}).status_code == 404
    assert chloe.post(path + "/comments", json={"text": "x"}).status_code == 404
    # numbers of another document do not work through her own
    assert chloe.get(f"/api/documents/{own}/history/{entry}").status_code == 404
    assert chloe.post(f"/api/documents/{own}/history/{entry}/restore", json={"version": 1}).status_code == 404
    assert chloe.post(f"/api/documents/{own}/comments/{comment}/resolve").status_code == 404


def test_history_joins_saves_and_restores_as_a_new_version(people, document):
    ana, ben, _ = people
    path = f"/api/documents/{document}/history"
    for version, word in enumerate(("a", "b", "c"), start=1):
        save(ana, document, f"<p>{word}</p>", version)
    entries = ana.get(path).json()
    assert [entry["version"] for entry in entries] == [4, 1] and entries[0]["current"]
    first = entries[-1]["id"]
    assert ana.get(f"{path}/{first}").json()["content"] == "<p>first</p>"
    assert ana.post(f"{path}/{first}/restore", json={"version": 3}).status_code == 409  # someone saved meanwhile
    assert ana.post(f"{path}/{first}/restore", json={"version": 4}).json() == {"version": 5}
    assert ana.get(f"/api/documents/{document}").json()["content"] == "<p>first</p>"
    assert [entry["version"] for entry in ana.get(path).json()] == [5, 4, 1]  # what was there before is kept
    # a guest sees only what was saved since the document was shared
    share(ana, document)
    assert [entry["version"] for entry in ben.get(path).json()] == [5]
    assert ben.get(f"{path}/{first}").status_code == 404


def test_history_has_limits(people, document, monkeypatch):
    ana = people[0]
    monkeypatch.setattr(history, "JOIN_FOR", timedelta(0))
    monkeypatch.setattr(history, "MAX_VERSIONS", 3)
    for version in range(1, 7):
        save(ana, document, f"<p>{version}</p>", version)
    path = f"/api/documents/{document}/history"
    assert [entry["version"] for entry in ana.get(path).json()] == [7, 6, 5]
    monkeypatch.setattr(history, "MAX_CHARS", 10)
    save(ana, document, "<p>longer than the limit</p>", 7)
    assert [entry["version"] for entry in ana.get(path).json()] == [8]


def test_who_is_here(people, document, monkeypatch):
    ana, ben, chloe = people
    share(ana, document)
    path = f"/api/documents/{document}/now"
    ben.get(path)
    assert chloe.get(path).status_code == 404
    assert sorted(ana.get(path).json()["here"]) == [1, 2]
    assert ben.post(f"/api/documents/{document}/leave").status_code == 204
    assert ana.get(path).json()["here"] == [1]
    ben.get(path)
    ana.delete(f"/api/documents/{document}/shares/2")
    assert ana.get(path).json()["here"] == [1]
    monkeypatch.setattr(routes, "HERE_SECONDS", 0)
    assert ana.get(path).json()["here"] == []


def test_comments(people, document, monkeypatch):
    ana, ben, _ = people
    share(ana, document)
    path = f"/api/documents/{document}/comments"
    number = ben.post(path, json={"text": " <b>one</b>\ntwo\u00a0three\x00 ", "quote": "first"}).json()["id"]
    comment = ana.get(path).json()[0]
    assert (comment["text"], comment["quote"], comment["name"], comment["resolved_by"]) == ("<b>one</b>\ntwo three", "first", "Ben Carter", None)
    assert ana.get(f"/api/documents/{document}/now").json()["comments"] == [1, 0]
    assert ana.post(f"{path}/{number}/resolve").status_code == 204
    assert ana.get(path).json()[0]["resolved_by"] == 1
    assert ana.post(path, json={"text": " \x00 "}).status_code == 422
    monkeypatch.setattr(routes, "MAX_COMMENTS", 1)
    assert ana.post(path, json={"text": "more"}).status_code == 409
    assert ana.delete(f"/api/documents/{document}").status_code == 204


@pytest.mark.parametrize("content, expected", [
    ("<h1>Title</h1><p><strong>bold</strong> and <em>italic</em> <s>old</s></p>", "# Title\n\n**bold** and *italic* ~~old~~\n"),
    ("<ul><li><p>a</p><ol><li><p>b</p></li><li><p>c</p></li></ol></li><li><p>d</p></li></ul>",
     "- a\n    1. b\n    2. c\n- d\n"),
    ('<p><a href="https://example.com/a(b)">link</a></p><blockquote><p>quote</p></blockquote>',
     "[link](https://example.com/a%28b%29)\n\n> quote\n"),
    ("<table><tbody><tr><th><p>a</p></th><th><p>b|c</p></th></tr><tr><td><p>1</p></td></tr></tbody></table>",
     "| a | b\\|c |\n| --- | --- |\n| 1 |  |\n"),
    ("<p># not a title *stars* &lt;b&gt;</p><p>1. not a list</p>", "\\# not a title \\*stars\\* \\<b\\>\n\n1\\. not a list\n"),
    ('<p><span data-color="red">red</span></p><img data-image="1" alt="Chart">', "red\n\n*(image: Chart)*\n"),
    ("<pre><code>a = `1`\n# b</code></pre>", "```\na = `1`\n# b\n```\n"),
    ("<p>Say hi!<a href='https://example.com/t.png'>y</a></p>", "Say hi\\![y](https://example.com/t.png)\n"),
    ("<p>use <code>snake_case [0]</code> and <code>a`b</code></p>", "use `snake_case [0]` and `` a`b ``\n"),
    ("<pre>&lt;img onerror=x&gt;<hr>[c](javascript:x)<ul><li>a</li></ul></pre><p>b</p>", "```\n<img onerror=x>[c](javascript:x)a\n```\n\nb\n"),
    ("<table><tbody><tr><td><p>a</p><ul><li><p>b</p></li></ul></td><td><code>x|y</code></td></tr></tbody></table>", "| a b | `x\\|y` |\n| --- | --- |\n"),
    ("", "\n"),
])
def test_markdown(people, content, expected):
    ana = people[0]
    number = ana.post("/api/documents", json={"content": content}).json()["id"]
    assert ana.get(f"/api/documents/{number}/markdown").text == expected


def test_markdown_comes_back_the_same(people):
    ana = people[0]
    content = ("<h2>Plan</h2><p>Some <strong>bold</strong> text.</p><ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>"
               "<table><thead><tr><th>x</th><th>y</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>")
    number = ana.post("/api/documents", json={"content": content}).json()["id"]
    file = ana.get(f"/api/documents/{number}/markdown").content
    again = ana.post("/api/documents/import", files={"file": ("plan.md", file)}).json()["id"]
    assert ana.get(f"/api/documents/{again}").json()["content"] == content


def test_a_database_of_the_first_version_is_updated(tmp_path):
    address = f"sqlite:///{(tmp_path / 'old.db').as_posix()}"
    old = create_engine(address)
    with old.begin() as conn:
        conn.execute(text("CREATE TABLE users (id INTEGER PRIMARY KEY, name VARCHAR(80))"))
        conn.execute(text("INSERT INTO users VALUES (1, 'Ana')"))
        conn.execute(text("CREATE TABLE shares (document_id INTEGER, user_id INTEGER, PRIMARY KEY (document_id, user_id))"))
        conn.execute(text("INSERT INTO shares VALUES (5, 2)"))
        conn.execute(text("CREATE TABLE images (id INTEGER PRIMARY KEY, document_id INTEGER, data BLOB)"))
    old.dispose()
    engine = make_engine(address)
    for _ in range(2):  # the second start finds everything done
        prepare_database(engine)
    with engine.connect() as conn:
        assert conn.execute(text("SELECT * FROM shares")).all() == [(5, 2, 1, 1)]
    engine.dispose()


def test_an_image_of_an_old_version_is_not_removed(people, document):
    ana = people[0]
    data = io.BytesIO()
    Image.new("RGB", (4, 4)).save(data, "PNG")
    add = lambda: ana.post(f"/api/documents/{document}/images", files={"file": ("a.png", data.getvalue())})
    number = add().json()["id"]
    save(ana, document, f'<p>a</p><img data-image="{number}">', 1)
    ana.post(f"/api/documents/{document}/history/1/restore", json={"version": 2})
    assert "img" not in ana.get(f"/api/documents/{document}").json()["content"]
    assert [add().status_code for _ in range(20)] == [201] * 20
    assert ana.get(f"/api/documents/{document}/images/{number}").status_code == 200


@pytest.mark.parametrize("content", ["<ul>" * 90 + "x", "<p>" + "`*_[|" * 90_000, "<pre>" + "`" * 400_000, "<br>" * 29_000, "<table><tr><td>" * 30, "<blockquote>" * 90 + "<pre>" + "a\n" * 200_000])
def test_strange_text_is_exported_quickly(content):
    start = time.perf_counter()
    result = to_markdown(content)
    assert result.endswith("\n") and len(result) < 5_000_000
    assert time.perf_counter() - start < 3


def test_what_was_removed_before_sharing_stays_private(people, document):
    ana, ben, _ = people
    path = f"/api/documents/{document}"
    data = io.BytesIO()
    Image.new("RGB", (4, 4)).save(data, "PNG")
    number = ana.post(path + "/images", files={"file": ("a.png", data.getvalue())}).json()["id"]
    save(ana, document, f'<p>secret</p><img data-image="{number}">', 1)
    old = ana.post(path + "/comments", json={"text": "about it", "quote": "secret"}).json()["id"]
    save(ana, document, "<p>public</p>", 2)
    new = ana.post(path + "/comments", json={"text": "please check"}).json()["id"]
    share(ana, document)
    assert [comment["id"] for comment in ben.get(path + "/comments").json()] == [new]
    assert ben.get(path + "/now").json()["comments"] == [1, 0]
    assert ben.post(f"{path}/comments/{old}/resolve").status_code == 404
    assert ben.get(f"{path}/images/{number}").status_code == 404 and ana.get(f"{path}/images/{number}").status_code == 200
    copy = ben.post("/api/documents", json={"title": "Copy", "content": f'<p>a</p><img data-image="{number}">', "copy_of": document}).json()["id"]
    assert 'data-image="0"' in ben.get(f"/api/documents/{copy}").json()["content"]
    # what the guest adds is visible to them before it is saved
    own = ben.post(path + "/images", files={"file": ("a.png", data.getvalue())}).json()["id"]
    assert ben.get(f"{path}/images/{own}").status_code == 200


def test_deleting_everything_does_not_erase_the_history(people, document):
    ana = people[0]
    save(ana, document, "<p>" + "a long chapter " * 20 + "</p>", 1)
    save(ana, document, "<p></p>", 2)
    assert [entry["version"] for entry in ana.get(f"/api/documents/{document}/history").json()] == [3, 2, 1]


def test_access_that_ends_during_a_save(people, document, monkeypatch):
    ana, ben, _ = people
    share(ana, document)

    def slow(content):
        share(ana, document, can_edit=False)
        return content

    monkeypatch.setattr(routes, "clean_html", slow)
    assert save(ben, document, "<p>late</p>", 1).status_code == 403
    assert ana.get(f"/api/documents/{document}").json()["version"] == 1
