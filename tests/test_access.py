"""The rules are checked on the server, so these tests skip the page and call the API."""
from concurrent.futures import ThreadPoolExecutor


def every_action(client, document):
    path = f"/api/documents/{document}"
    return {
        "read": client.get(path).status_code,
        "save": client.put(f"{path}/content", json={"content": "<p>x</p>", "version": 1}).status_code,
        "rename": client.patch(path, json={"title": "Taken"}).status_code,
        "share": client.post(f"{path}/shares", json={"user_id": 3}).status_code,
        "revoke": client.delete(f"{path}/shares/2").status_code,
    }


def test_a_stranger_cannot_do_anything(people, document):
    ana, _, chloe = people
    assert set(every_action(chloe, document).values()) == {404}
    assert ana.get(f"/api/documents/{document}").json()["title"] == "Plan"
    listed = chloe.get("/api/documents").json()
    assert document not in [d["id"] for d in listed["owned"] + listed["shared"]]


def test_a_collaborator_reads_and_edits_but_does_not_manage(people, document):
    ana, ben, _ = people
    ana.post(f"/api/documents/{document}/shares", json={"user_id": 2})
    assert every_action(ben, document) == {"read": 200, "save": 200, "rename": 403, "share": 403, "revoke": 403}

    assert document in [d["id"] for d in ben.get("/api/documents").json()["shared"]]
    assert document in [d["id"] for d in ana.get("/api/documents").json()["owned"]]


def test_revoking_closes_the_door(people, document):
    ana, ben, _ = people
    shares = f"/api/documents/{document}/shares"
    ana.post(shares, json={"user_id": 2})
    assert ana.post(shares, json={"user_id": 2}).status_code == 204  # sharing twice is harmless
    assert ana.delete(f"{shares}/2").status_code == 204
    assert set(every_action(ben, document).values()) == {404}


def test_no_session_or_a_forged_token_is_rejected(people, document):
    ana = people[0]
    real = ana.headers.pop("Authorization")
    assert set(every_action(ana, document).values()) == {401}
    for bad in ("Bearer 1", "Bearer MQ.fake.fake", real[:-1]):
        assert ana.get(f"/api/documents/{document}", headers={"Authorization": bad}).status_code == 401
    assert ana.get(f"/api/documents/{document}", headers={"Authorization": real}).status_code == 200


def test_sharing_from_many_tabs_at_once_is_harmless(people, document):
    ana = people[0]
    with ThreadPoolExecutor(6) as pool:
        codes = list(pool.map(lambda _: ana.post(f"/api/documents/{document}/shares", json={"user_id": 2}).status_code, range(6)))
    assert codes == [204] * 6


def test_removing_one_guest_keeps_the_other(people, document):
    ana, ben, chloe = people
    for user_id in (2, 3):
        assert ana.post(f"/api/documents/{document}/shares", json={"user_id": user_id}).status_code == 204
    ana.delete(f"/api/documents/{document}/shares/2")
    assert ben.get(f"/api/documents/{document}").status_code == 404
    assert chloe.get(f"/api/documents/{document}").status_code == 200


def test_sharing_with_oneself_or_with_nobody(people, document):
    path = f"/api/documents/{document}/shares"
    assert people[0].post(path, json={"user_id": 1}).status_code == 422
    assert people[0].post(path, json={"user_id": 99}).status_code == 404


def test_only_the_owner_deletes(people, document):
    ana, ben, chloe = people
    ana.post(f"/api/documents/{document}/shares", json={"user_id": 2})
    path = f"/api/documents/{document}"
    assert ben.delete(path).status_code == 403 and chloe.delete(path).status_code == 404
    assert ana.delete(path).status_code == 204
    assert ana.get(path).status_code == 404 and ben.get("/api/documents").json()["shared"][0]["id"] != document
    late = ben.put(path + "/content", json={"content": "<p>late</p>", "version": 1})
    assert late.status_code == 404  # a page that was open cannot bring it back


def test_version_follows_the_same_access(people, document):
    path = f"/api/documents/{document}/now"
    assert people[0].get(path).json()["version"] == 1
    assert people[1].get(path).status_code == 404


def test_a_session_ends(people, monkeypatch):
    from app import access
    monkeypatch.setattr(access, "SESSION_SECONDS", -1)
    assert people[0].get("/api/documents").status_code == 401
