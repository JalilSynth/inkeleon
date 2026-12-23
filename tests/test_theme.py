"""Every theme must keep its text and controls readable (WCAG contrast)."""
import re
from pathlib import Path

import pytest

from app.content import ALLOWED_VALUES

CSS = (Path(__file__).parents[1] / "app/static/style.css").read_text(encoding="utf-8")
LIGHT, DARK = ":root", '[data-theme="dark"]'
SAFE, DARK_SAFE = '[data-colors="safe"]', '[data-theme="dark"][data-colors="safe"]'
THEMES = {"light": [LIGHT], "dark": [LIGHT, DARK], "light safe": [LIGHT, SAFE], "dark safe": [LIGHT, SAFE, DARK, DARK_SAFE]}
TEXT = [("text", "page"), ("text", "surface"), ("text", "pressed"), ("muted", "page"), ("muted", "surface"), ("accent", "page"),
        ("accent", "surface"), ("accent", "pressed"), ("on-accent", "accent"), ("shared", "surface"), ("shared", "page"),
        ("shared", "shared-soft"), ("warning-text", "warning"), ("warning-text", "page")]
INKS = ("text", *(f"ink-{name}" for name in ALLOWED_VALUES["span"]["data-color"]))
MARKS = ("surface", "pressed", *(f"mark-{name}" for name in ALLOWED_VALUES["span"]["data-highlight"]))
TEXT += [(ink, mark) for ink in INKS for mark in MARKS]  # any text color on any highlight
CONTROLS = [("control", "surface"), ("control", "page"), ("accent", "page")]


def colors(blocks):
    found = {}
    for selector in blocks:
        body = re.search(r"^" + re.escape(selector) + r" \{(.*?)^\}", CSS, re.S | re.M).group(1)
        found.update(re.findall(r"--([\w-]+): (#[0-9a-f]{6});", body))
    return found


def light(color):
    parts = [int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    red, green, blue = [p / 12.92 if p <= 0.04045 else ((p + 0.055) / 1.055) ** 2.4 for p in parts]
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue


@pytest.mark.parametrize("theme", THEMES)
def test_contrast(theme):
    palette = colors(THEMES[theme])
    assert len(INKS) == 13 and len(MARKS) == 10
    for pairs, least in ((TEXT, 4.5), (CONTROLS, 3)):
        for front, back in pairs:
            high, low = sorted((light(palette[front]), light(palette[back])), reverse=True)
            assert (high + 0.05) / (low + 0.05) >= least, f"{front} on {back}"
