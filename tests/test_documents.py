import time
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

from app.db import normalize_url
from app.main import create_app

from .conftest import enter


def test_format_and_sharing_survive_a_restart(url):
    content = "<h2>Título</h2><p><strong>b</strong> <em>i</em> <u>u</u></p><ul><li><p>one</p></li></ul>"
    with TestClient(create_app(url)) as ana:
        enter(ana, 1)
        document = ana.post("/api/documents", json={"title": "Plan", "content": content}).json()["id"]
        ana.post(f"/api/documents/{document}/shares", json={"user_id": 2})

    # a second app on the same database stands for a server restart
    with TestClient(create_app(url)) as ben:
        enter(ben, 2)
        saved = ben.get(f"/api/documents/{document}").json()
        assert (saved["title"], saved["content"], saved["role"]) == ("Plan", content, "editor")
        assert len(ben.get("/api/users").json()) == 3


def test_a_stale_save_is_rejected_and_nothing_is_overwritten(people, document):
    ana, ben, _ = people
    path = f"/api/documents/{document}"
    ana.post(f"{path}/shares", json={"user_id": 2})

    assert ana.put(f"{path}/content", json={"content": "<p>from Ana</p>", "version": 1}).json() == {"version": 2}
    late = ben.put(f"{path}/content", json={"content": "<p>from Ben</p>", "version": 1})
    assert late.status_code == 409
    assert "Ana Torres" in late.json()["detail"]
    assert ana.get(path).json()["content"] == "<p>from Ana</p>"

    # the same save sent twice (lost answer) is not a conflict
    assert ana.put(f"{path}/content", json={"content": "<p>from Ana</p>", "version": 1}).json() == {"version": 2}


def test_twenty_saves_at_once_have_one_winner(people, document):
    ana = people[0]
    path = f"/api/documents/{document}"

    def save(number):
        return ana.put(f"{path}/content", json={"content": f"<p>{number}</p>", "version": 1}).status_code

    with ThreadPoolExecutor(20) as pool:
        codes = sorted(pool.map(save, range(20)))
    assert codes == [200] + [409] * 19
    assert ana.get(path).json()["version"] == 2


def test_rename_and_title_validation(people, document):
    ana = people[0]
    path = f"/api/documents/{document}"
    assert ana.patch(path, json={"title": "  New   name "}).json() == {"title": "New name"}
    assert ana.patch(path, json={"title": "   "}).status_code == 422
    assert ana.patch(path, json={"title": "x" * 201}).status_code == 422
    assert ana.get(path).json()["title"] == "New name"


def test_dangerous_html_is_removed_on_every_write(people, document):
    ana = people[0]
    bad = '<p onclick="x()">ok<script>alert(1)</script><img src=x onerror=x()><a href="javascript:x()">link</a></p>'
    ana.put(f"/api/documents/{document}/content", json={"content": bad, "version": 1})
    created = ana.post("/api/documents", json={"title": "Bad", "content": bad}).json()["id"]
    for document_id in (document, created):
        saved = ana.get(f"/api/documents/{document_id}").json()["content"]
        assert "ok" in saved
        for word in ("script", "onclick", "onerror", "img"):
            assert word not in saved


def test_host_urls_get_the_postgres_driver():
    assert normalize_url("postgres://u:p@h/d") == "postgresql+psycopg://u:p@h/d"
    assert normalize_url("postgresql://u:p@h/d?sslmode=require") == "postgresql+psycopg://u:p@h/d?sslmode=require"


@pytest.mark.parametrize("content, message", [
    ("<ul><li>" * 60_000, "too complex"),
    ("<a " * 20_000, "too complex"),
    ("<a " + "x " * 200_000 + ">", "too complex"),
    (">" * 400_000, "too long"),  # each one is stored as four characters
])
def test_content_that_is_costly_or_grows_is_rejected_quickly(people, document, content, message):
    start = time.monotonic()
    response = people[0].put(f"/api/documents/{document}/content", json={"content": content, "version": 1})
    assert (response.status_code, message in response.text) == (422, True)
    assert time.monotonic() - start < 5


def test_a_family_emoji_stays_together(people, document):
    title = "Plan \U0001f468\u200d\U0001f469\u200d\U0001f467"
    assert people[0].patch(f"/api/documents/{document}", json={"title": title}).json() == {"title": title}


@pytest.mark.parametrize("piece", ["<div></x>", "<p>a</p>"])
def test_too_many_tags_are_refused_quickly(people, piece):
    ana = people[0]
    document_id = ana.post("/api/documents", json={}).json()["id"]
    start = time.monotonic()
    answer = ana.put(f"/api/documents/{document_id}/content", json={"content": piece * 100_000, "version": 1})
    assert answer.status_code == 422 and time.monotonic() - start < 2


def test_a_conflict_names_the_person_who_saved(people, document):
    ana, ben, _ = people
    ana.post(f"/api/documents/{document}/shares", json={"user_id": 2})
    path = f"/api/documents/{document}/content"
    assert ben.put(path, json={"content": "<p>ben</p>", "version": 1}).status_code == 200
    late = ana.put(path, json={"content": "<p>ana</p>", "version": 1})
    assert late.status_code == 409 and late.json()["detail"].startswith("Ben Carter")


def test_first_data_and_a_deleted_welcome_does_not_return(url):
    from fastapi.testclient import TestClient

    from app.main import create_app
    from tests.conftest import enter

    with TestClient(create_app(url)) as ana:
        enter(ana, 2)
        welcome = ana.get("/api/documents").json()["shared"][0]
        assert welcome["title"] == "Welcome to Inkeleon"
        enter(ana, 1)
        assert ana.delete(f"/api/documents/{welcome['id']}").status_code == 204
    with TestClient(create_app(url)) as ana:
        enter(ana, 1)
        assert ana.get("/api/documents").json() == {"owned": [], "shared": []}


def test_the_list_says_what_a_guest_can_do(people):
    ana, _, chloe = people
    chloe_id = next(user["id"] for user in ana.get("/api/users").json() if user["name"] == "Chloe Park")
    document = ana.post("/api/documents", json={"title": "Plan"}).json()["id"]
    for can_edit in (False, True):
        assert ana.post(f"/api/documents/{document}/shares", json={"user_id": chloe_id, "can_edit": can_edit}).status_code < 300
        listed = next(doc for doc in chloe.get("/api/documents").json()["shared"] if doc["id"] == document)
        assert bool(listed["can_edit"]) is can_edit
