import pytest

from app import routes
from app.content import clean_html
from app.samples import SAMPLES


def add(client, name="Offer.md", data=b"# Offer\n\nDear **name**"):
    return client.post("/api/templates/import", files={"file": (name, data)})


@pytest.mark.parametrize("name", SAMPLES)
def test_included_templates(people, name):
    number = people[0].post("/api/documents", json={"template": name}).json()["id"]
    saved = people[0].get(f"/api/documents/{number}").json()
    assert saved["title"] == SAMPLES[name]["title"]
    assert saved["content"] == SAMPLES[name]["content"] == clean_html(saved["content"])


def test_a_template_is_private(people):
    ana, ben, _ = people
    number = add(ana).json()["id"]
    assert [item["title"] for item in ana.get("/api/templates").json()["mine"]] == ["Offer"]
    assert ben.get("/api/templates").json()["mine"] == []
    assert ben.post("/api/documents", json={"template": number}).status_code == 404
    assert ben.delete(f"/api/templates/{number}").status_code == 404
    assert ana.delete(f"/api/templates/{number}").status_code == 204
    assert ana.post("/api/documents", json={"template": number}).status_code == 404


def test_a_document_does_not_depend_on_its_template(people):
    ana = people[0]
    template = add(ana).json()["id"]
    first = ana.post("/api/documents", json={"template": template}).json()["id"]
    ana.put(f"/api/documents/{first}/content", json={"content": "<p>changed</p>", "version": 1})
    second = ana.post("/api/documents", json={"template": template}).json()["id"]
    assert ana.get(f"/api/documents/{second}").json()["content"] == "<h1>Offer</h1><p>Dear <strong>name</strong></p>"
    ana.delete(f"/api/templates/{template}")
    assert ana.get(f"/api/documents/{first}").json()["content"] == "<p>changed</p>"


def test_files_of_templates_follow_the_same_rules(people, monkeypatch):
    ana = people[0]
    assert add(ana, "a.exe").status_code == 422 and add(ana, "a.docx", b"no").status_code == 422
    assert add(ana, "a.md", b"<script>x()</script> text").status_code == 201
    number = ana.post("/api/documents", json={"template": 1}).json()["id"]
    assert "<script" not in ana.get(f"/api/documents/{number}").json()["content"]
    monkeypatch.setattr(routes, "MAX_TEMPLATES", 1)
    assert add(ana).status_code == 409


@pytest.mark.parametrize("name", ["other", "", "../samples", 999])
def test_unknown_template(people, name):
    assert people[0].post("/api/documents", json={"template": name}).status_code == 404
