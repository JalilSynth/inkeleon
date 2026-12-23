import pytest
from fastapi.testclient import TestClient

from app.main import create_app


@pytest.fixture
def url(tmp_path):
    return f"sqlite:///{(tmp_path / 'test.db').as_posix()}"


def enter(client, user_id):
    token = client.post("/api/session", json={"user_id": user_id}).json()["token"]
    client.headers["Authorization"] = f"Bearer {token}"


@pytest.fixture
def people(url):
    """Three browsers, one for each demo user, on the same server."""
    app = create_app(url)
    with TestClient(app) as ana:
        clients = [ana, TestClient(app), TestClient(app)]
        for user_id, client in enumerate(clients, start=1):
            enter(client, user_id)
        yield clients


@pytest.fixture
def document(people):
    """A private document that belongs to Ana."""
    ana = people[0]
    return ana.post("/api/documents", json={"title": "Plan", "content": "<p>first</p>"}).json()["id"]
