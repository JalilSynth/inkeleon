"""Formatting is saved as names from a fixed list, and nothing else gets in."""
import pytest


def save(client, html):
    number = client.post("/api/documents", json={"title": "Format", "content": html}).json()["id"]
    return client.get(f"/api/documents/{number}").json()["content"]


@pytest.mark.parametrize("html", [
    '<p data-align="center" data-indent="2" data-line="1.5">text</p>',
    '<h2 data-align="right">title</h2>',
    '<p>x<sup>2</sup> H<sub>2</sub>O</p><blockquote><p>q</p></blockquote><pre><code>c</code></pre><hr>',
    '<p>a <span data-formula="\\frac{a}{b}"></span></p><p><span data-formula="x &amp;lt; y" data-display="block"></span></p>'.replace("&amp;lt;", "&lt;"),
    '<p><span data-size="8">a</span><span data-size="12">b</span><span data-size="72">c</span><span data-size="huge">d</span></p>',
    '<p><span data-font="serif" data-size="large" data-color="red" data-highlight="yellow">text</span></p>',
    '<p><a href="https://example.com" rel="noopener noreferrer">link</a> <a href="mailto:a@b.co" rel="noopener noreferrer">mail</a></p>',
    '<table><tbody><tr><th colspan="2"><p>a</p></th></tr><tr><td><p>b</p></td><td rowspan="1"><p>c</p></td></tr></tbody></table>',
    '<img data-image="7" alt="a &quot;b&quot; &lt;c&gt;" data-width="small"><p>text</p>',
])
def test_known_formatting_is_kept(people, html):
    assert save(people[0], html) == html


@pytest.mark.parametrize("html, bad", [
    ('<p data-align="url(x)">a</p>', "data-align"),
    ('<p data-indent="99">a</p>', "data-indent"),
    ('<p data-formula="x">a</p>', "data-formula"),
    ('<p><span data-formula="x" data-display="fixed"></span></p>', "data-display"),
    *[(f'<p><span data-size="{size}">a</span></p>', "data-size") for size in ("7", "73", "0", "-12", "12.5", "012", " 12", "12px", "1e1", "١٢", "")],
    ('<p data-color="red">a</p>', "data-color"),
    ('<p><span data-color="crimson">a</span></p>', "data-color"),
    ('<p><span data-highlight="#ff0000">a</span></p>', "data-highlight"),
    ('<span data-color="red;position:fixed">a</span>', "position"),
    ('<span style="color:red" class="demo" data-other="1">a</span>', "red"),
    ('<td colspan="1000000">a</td>', "colspan"),
    ('<table><tr><td colspan="0" rowspan="-1" style="width:9px" onclick="x()">a</td></tr></table>', "="),
    ('<p>a</p><img src="https://example.com/x.png" onerror="x()">', "img"),
    ('<p>a</p><img src="data:image/png;base64,AAAA">', "img"),
    ('<p>a</p><img data-image="1/../../users" alt="x">', "img"),
    ('<p><a href="javascript:x()">a</a></p>', "javascript"),
    ('<p><a href="data:text/html,x">a</a></p>', "data:"),
])
def test_unknown_values_are_removed(people, html, bad):
    result = save(people[0], html)
    assert bad not in result and "a" in result


@pytest.mark.parametrize("table", [
    "<tr>" + '<td colspan="20">a</td>' * 3 + "</tr>" + "<tr><td>a</td></tr>" * 400,
    "<tr>" + '<td colspan="3" rowspan="20">a</td>' * 20 + "</tr>" + "<tr><td>a</td></tr>" * 20,
    '<tr><td title="</tr><tr>">a</td>' + "<td>a</td><b title='</tr><tr>'></b>" * 61 + "</tr>",
])
def test_a_small_text_cannot_become_a_huge_table(people, table):
    html = f"<table><tbody>{table}</tbody></table>"
    assert people[0].post("/api/documents", json={"title": "x", "content": html}).status_code == 422


def test_a_normal_long_table_is_accepted(people):
    row = "<tr>" + "<td><p>a</p></td>" * 8 + "</tr>"
    assert people[0].post("/api/documents", json={"title": "x", "content": f"<table><tbody>{row * 500}</tbody></table>"}).status_code == 201


def test_a_table_cannot_have_endless_columns(people):
    row = "<table><tbody><tr>" + "<td><p>a</p></td>" * 61 + "</tr></tbody></table>"
    assert people[0].post("/api/documents", json={"title": "x", "content": row}).status_code == 422


def test_a_page_break_is_kept_and_other_values_are_not(people):
    content = '<p>a</p><hr data-break="page"><p>b</p><hr data-break="x" data-other="y">'
    doc = people[0].post("/api/documents", json={"title": "x", "content": content}).json()
    assert people[0].get(f"/api/documents/{doc['id']}").json()["content"] == '<p>a</p><hr data-break="page"><p>b</p><hr>'
