import io

import pytest
from PIL import Image

from app import pictures, routes


def picture(kind="PNG", size=(40, 20), mode="RGB", **options):
    out = io.BytesIO()
    Image.new(mode, size, "red").save(out, kind, **options)
    return out.getvalue()


def add(client, document, data=None, name="a.png"):
    return client.post(f"/api/documents/{document}/images", files={"file": (name, data or picture())})


def test_a_picture_belongs_to_its_document(people, document):
    ana, ben, chloe = people
    ana.post(f"/api/documents/{document}/shares", json={"user_id": 2})
    number = add(ben, document).json()["id"]
    path = f"/api/documents/{document}/images/{number}"
    answer = ana.get(path)
    assert answer.status_code == 200 and answer.headers["content-type"] == "image/webp"
    assert answer.headers["cache-control"] == "no-store"
    assert chloe.get(path).status_code == 404 and add(chloe, document).status_code == 404
    # her own document does not open the picture of another one
    own = chloe.post("/api/documents", json={"title": "x", "content": f'<img data-image="{number}">'}).json()["id"]
    assert chloe.get(f"/api/documents/{own}/images/{number}").status_code == 404
    ana.delete(f"/api/documents/{document}/shares/2")
    assert ben.get(path).status_code == 404
    ben.headers.pop("Authorization")
    assert ben.get(path).status_code == 401


def test_a_picture_is_made_small_and_loses_hidden_data(people, document):
    ana = people[0]
    exif = Image.Exif()
    exif[0x010F] = "SecretCamera"
    exif[0x0112] = 6  # taken with the phone on its side
    number = add(ana, document, picture("JPEG", (3000, 1500), exif=exif)).json()["id"]
    data = ana.get(f"/api/documents/{document}/images/{number}").content
    with Image.open(io.BytesIO(data)) as result:
        assert result.format == "WEBP" and result.size == (800, 1600)
        assert not result.getexif() and b"SecretCamera" not in data


@pytest.mark.parametrize("data, message", [
    (b"<svg xmlns='http://www.w3.org/2000/svg'><script>x()</script></svg>", "PNG, JPEG or WebP"),
    (picture("GIF"), "PNG, JPEG or WebP"),
    (picture()[:60], "PNG, JPEG or WebP"),
    (b"\x89PNG\r\n\x1a\n" + b"0" * (2 * 1024 * 1024), "larger than 2 MB"),
    (picture("PNG", (4000, 2001), "1"), "8 million"),
])
def test_other_files_are_rejected(people, document, data, message):
    answer = add(people[0], document, data)
    assert answer.status_code == 422 and message in answer.json()["detail"]


def test_a_copy_has_its_own_pictures(people, document):
    ana, ben, chloe = people
    number = add(ana, document).json()["id"]
    body = {"title": "Copy", "content": f'<p>a</p><img data-image="{number}" alt="x">', "copy_of": document}
    copy = ana.post("/api/documents", json=body).json()["id"]
    text = ana.get(f"/api/documents/{copy}").json()["content"]
    new = text.split('data-image="')[1].split('"')[0]
    assert new != str(number)
    assert ana.delete(f"/api/documents/{document}").status_code == 204
    assert ana.get(f"/api/documents/{copy}/images/{new}").status_code == 200
    # without access the text is copied and the picture is not
    copy = chloe.post("/api/documents", json={**body, "copy_of": copy, "content": f'<p>a</p><img data-image="{new}">'})
    assert copy.status_code == 201
    assert chloe.get(f"/api/documents/{copy.json()['id']}/images/{new}").status_code == 404


def test_images_that_nobody_sees_make_room(people, document):
    ana = people[0]
    first = add(ana, document).json()["id"]
    ana.put(f"/api/documents/{document}/content", json={"content": f'<p>a</p><img data-image="{first}">', "version": 1})
    assert [add(ana, document).status_code for _ in range(20)] == [201] * 20
    left = [number for number in range(first, first + 21) if ana.get(f"/api/documents/{document}/images/{number}").status_code == 200]
    assert left[0] == first and len(left) == 7  # the visible one, the newest five and the one that arrived


def test_limits(people, document, monkeypatch):
    monkeypatch.setattr(routes, "MAX_IMAGES", 1)
    assert add(people[0], document).status_code == 201
    assert add(people[0], document).status_code == 409
    monkeypatch.setattr(routes, "MAX_IMAGES", 20)
    monkeypatch.setattr(routes, "MAX_ALL_IMAGES", 1)
    assert add(people[0], document).status_code == 409
    monkeypatch.setattr(pictures, "MAX_ALL_IMAGES", 1)
    body = {"title": "Copy", "content": '<p>text</p><img data-image="1">', "copy_of": document}
    assert people[0].post("/api/documents", json=body).status_code == 201  # the text matters more than its pictures
