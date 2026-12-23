"""Equations are stored as LaTeX text with limits, and exported between dollar signs."""
import pytest

from app.content import ContentProblem, clean_html
from app.export import to_markdown


def formula(latex, extra=""):
    return f'<span data-formula="{latex}"{extra}></span>'


def test_limits():
    clean_html(f"<p>{formula('x' * 1000)}</p>")
    clean_html(f"<p>{formula('&lt;' * 1000)}</p>")  # letters are counted, not how they are written
    with pytest.raises(ContentProblem):
        clean_html(f"<p>{formula('x' * 1001)}</p>")
    with pytest.raises(ContentProblem):
        clean_html(f"<p>{formula('x' * 1000) * 21}</p>")


def test_a_formula_cannot_hide_tags():
    attack = formula("</table><script>alert(1)</script>", ' onclick="x" style="color:red"')
    result = clean_html(f"<table><tr><td>{attack}</td></tr></table>")
    assert "<script" not in result and "onclick" not in result and "style" not in result
    assert result.count("</table>") == 1


def test_a_formula_does_not_hide_a_huge_table():
    row = "<tr>" + '<td colspan="20"></td>' * 3 + "</tr>"
    with pytest.raises(ContentProblem):
        clean_html(f"<table><tr><td>{formula('</table>')}</td></tr>{row * 400}</table>")


@pytest.mark.parametrize("html, expected", [
    (f"<p>So {formula('E = mc^2')} holds</p>", "So $E = mc^2$ holds\n"),
    (f"<p>{formula('a &lt; b', ' data-display=\"block\"')}</p>", "$$a \\lt  b$$\n"),
    (f"<table><tr><th>{formula('|x|')}</th></tr></table>", "| $\\vert x\\vert$ |\n| --- |\n"),
    (f"<p>{formula('a$ ![x](http://example.com/i.png) $b')}</p>", "$a\\$ ![x] (http://example.com/i.png) \\$b$\n"),
])
def test_export(html, expected):
    assert to_markdown(clean_html(html)) == expected


def test_text_that_looks_like_a_formula_does_not_hide_a_real_one():
    with pytest.raises(ContentProblem):
        clean_html('<p> data-formula="</p><p>' + formula("x" * 1001) + "</p>")
    with pytest.raises(ContentProblem):
        clean_html(('<p> data-formula="</p><p>' + formula("x" * 900) + "</p>") * 30)


def test_closing_tags_inside_an_attribute_do_not_hide_the_depth():
    with pytest.raises(ContentProblem):
        clean_html("<blockquote><x a=\"</p></p>\">" * 200 + "<p>a</p>" + "</blockquote>" * 200)
