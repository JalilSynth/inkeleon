import pytest
from fastapi.testclient import TestClient

from app import guard, routes
from app.db import make_engine
from app.main import create_app


def test_a_large_body_without_declared_size_is_stopped(people):
    chunks = (b"x" * 1024 * 1024 for _ in range(5))
    response = people[0].post("/api/documents", content=chunks, headers={"Content-Type": "application/json"})
    assert response.status_code == 413


@pytest.mark.parametrize("path, body", [
    ("/api/session", b'{"user_id": NaN}'),
    ("/api/documents", b'{"title": "secret \\ud800"}'),
    ("/api/documents", b'{"title": "secret", "owner_id": 2}'),
])
def test_invalid_requests_do_not_repeat_what_was_sent(people, path, body):
    response = people[0].post(path, content=body, headers={"Content-Type": "application/json"})
    assert response.status_code == 422
    assert "secret" not in response.text


def test_huge_ids_are_rejected(people):
    assert people[0].get("/api/documents/99999999999999999999").status_code == 422


def test_too_many_writes_are_paused_and_reading_still_works(people, monkeypatch):
    monkeypatch.setattr(guard, "WRITES_PER_MINUTE", 5)
    ana = people[0]
    assert 429 in [ana.post("/api/documents", json={}).status_code for _ in range(12)]
    assert ana.get("/api/documents").status_code == 200


def test_a_full_demo_says_so(people, monkeypatch):
    monkeypatch.setattr(routes, "MAX_DOCUMENTS", 1)
    response = people[0].post("/api/documents", json={})
    assert (response.status_code, "full" in response.json()["detail"]) == (409, True)


def test_every_answer_has_security_headers_even_a_crash(url):
    app = create_app(url)

    @app.app.middleware("http")
    async def crash_on_request(request, call_next):
        if request.url.path == "/api/users":
            raise RuntimeError("private detail")
        return await call_next(request)

    with TestClient(app, raise_server_exceptions=False) as client:
        for path, status in (("/", 200), ("/nothing", 404), ("/api/users", 500)):
            response = client.get(path)
            assert response.status_code == status
            for name in guard.HEADERS:
                assert name in response.headers
            assert "private detail" not in response.text


def test_production_refuses_to_start_without_a_database(monkeypatch):
    monkeypatch.setenv("RENDER", "true")
    monkeypatch.delenv("DATABASE_URL", raising=False)
    with pytest.raises(RuntimeError):
        make_engine()


def test_health_answers_without_the_database():
    # without "with", the start of the application never runs, so there is no database at all
    client = TestClient(create_app("sqlite://"))
    for _ in range(3):
        assert client.get("/health").json() == {"status": "ok"}
        assert client.head("/health").status_code == 200
