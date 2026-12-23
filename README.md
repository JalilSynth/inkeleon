# Inkeleon

A document editor for small teams. Write with rich text and LaTeX equations, share a document as editor or reader, and see what others save. When two people change the same document, nobody's work is overwritten silently.

![The editor, with a second person in the document](docs/editor.png)

| Two people saved at once: combine both | Equations in LaTeX |
| :-- | :-- |
| ![Preview of two texts combined](docs/combine.png) | ![Equation window with its preview](docs/equation.png) |

**Built with:** Python, FastAPI, SQLAlchemy, SQLite or Postgres, Tiptap, plain JavaScript and KaTeX.

> **This is a demo, not a service for real data.** It has three invented users and no passwords. Anyone who can open a running copy can act as any of them.

## Try it in 3 minutes

1. Run it locally (see below) and open it in two windows, side by side. Choose **Ana** in one and **Ben** in the other. Each tab keeps its own user.
2. As Ana, create a document, write three short paragraphs and share it with Ben.
3. As Ben, open it from "Shared with me".
4. Change the first paragraph as Ana and, within one second, start to change the third one as Ben. The second person to save sees a notice and keeps their text.
5. Press **Combine both** in the notice, read the preview and accept it.
6. Try **Insert, Equation**, a comment in **Review**, and the version history in **File**.

| Demo user | Starts with |
| :-- | :-- |
| Ana Torres | Owns "Welcome to Inkeleon" |
| Ben Carter | Can edit that document |
| Chloe Park | Cannot see it |

## What it does

* **Documents:** create, rename, edit, autosave and reopen. The owner can also delete.
* **Tabs in the style of Word:** File, Home, Insert, Review and View, plus Table or Picture when one is selected.
* **Formatting:** headings, bold, italic, underline, strikethrough, superscript, subscript, three fonts, size from 8 to 72, 12 text colors, 8 highlights, lists, alignment, indent, line spacing, links, format painter, undo and redo.
* **Insert:** symbols, quotes, code blocks, lines and page breaks. A page break is kept in the PDF.
* **Equations:** written in LaTeX and drawn with KaTeX, which the app serves itself and loads only when it is needed. The document stores the LaTeX text, not the drawing. Each equation can have up to 1,000 characters, and all those of a document 20,000. New commands such as `\def` are not drawn.
* **Find and replace:** Ctrl+F and Ctrl+H. "Replace all" is undone in one step.
* **Paste options:** keep the source formatting, merge it, keep only the text, or paste a picture. The browser may ask for permission.
* **Also:** word and character count (for the selection too), a panel with the headings, and a list of shortcuts.
* **Images and tables:** PNG, JPEG or WebP images of up to 2 MB, 20 for each document, with a description. Tables with rows, columns and a header.
* **Templates:** three included, plus your own from a file.
* **Import:** a `.txt`, `.md` or `.docx` file becomes a new document. The file can weigh up to 2 MB and its text can have up to 500,000 characters, or 200,000 for Markdown. Images inside the file are left out. Other types are rejected with a message.
* **Sharing:** the owner gives and removes access, and chooses **Can edit** or **Can view**. A guest cannot rename, share, delete or remove access.
* **Working together:** see who has the document open, comments that can quote the text and be resolved, and what others saved appears within about 5 seconds. Two people do not see each other type.
* **History:** older versions with author and time, a preview, and restore as a new version. A guest sees only the versions since the document was shared with them.
* **Export:** Markdown, and PDF through the print window of the browser. Equations go to Markdown between `$` signs. Markdown has no place for colors, fonts, sizes, underline, alignment or images.
* **Conflicts:** if someone saved first, nothing is overwritten. You can save your text as a copy, view the other version, or press **Combine both**. That button appears only when the two people changed different blocks. It shows a preview first and never acts alone.
* **Unsaved text:** it is kept in the browser until the server has it, even without a connection.
* **Reading comfort:** the **Aa** button changes the theme (system, light, dark), uses color safe colors with extra marks, and sets the font, text size and spacing. The choices stay in that browser and never change a document.

![The editor with the dark theme](docs/dark.png)

## How it works

```
Browser (Tiptap editor)  ->  FastAPI  ->  SQLite on a laptop, Postgres in production
```

* **Conflicts:** each document has a version number. A save says which version it started from, and one SQL statement compares and writes, so only one of two simultaneous saves wins.
* **Access:** every route for an existing document goes through one function on the server, which decides who may read, edit or manage.
* **Content:** what is saved or imported passes through an HTML allow list, and the page forbids inline scripts.

[ARCHITECTURE.md](ARCHITECTURE.md) explains the decisions and their cost. [SECURITY.md](SECURITY.md) lists what was checked and what is still a limit.

## Run it locally

You need Python 3.12. No database or account is required, data goes to a local SQLite file.

```bash
python -m venv .venv
```

Activate it with `.venv\Scripts\activate` on Windows, or `source .venv/bin/activate` on macOS and Linux. Then:

```bash
pip install -r requirements.txt
uvicorn app.main:app --port 8000
```

Open http://localhost:8000

| Variable | Needed | Use |
| :-- | :-- | :-- |
| `DATABASE_URL` | Only in production | Postgres address. Without it, `local.db` is used |
| `SECRET_KEY` | Only in production | Signs the session. Without it, a new key is made at each start |

### Tests

```bash
pip install -r requirements-dev.txt
pytest
```

There are 169 server tests. The browser code has 39 more, which need Node:

```bash
cd frontend
npm ci
npm test
```

### Change the browser code

The compiled file `app/static/app.js` is included, so Node is only needed to change `frontend/`.

```bash
cd frontend
npm ci
npm run build
```

## Deploy

`render.yaml` describes the service. Push the code to a repository of your own. In Render choose **New**, **Blueprint**, pick the repository and paste a Postgres address in `DATABASE_URL`. The tables and the demo users are created at the first start, and a database of an older version gets its new columns.

Do not use a public copy for real documents: it has no passwords.

## Where things are

| Path | Content |
| :-- | :-- |
| `app/access.py` | Who is asking and what they may do |
| `app/routes.py` | The API |
| `app/content.py` | HTML cleaning and file import |
| `app/pictures.py` | Checks images and makes them small |
| `app/history.py` | Older versions |
| `app/export.py` | Markdown export |
| `app/samples.py` | The included templates |
| `app/guard.py` | Security headers, size limit and rate limit |
| `app/db.py` | Tables, connection and demo data |
| `app/static/prefs.js` | Reading comfort panel |
| `app/static/fonts/` | Bricolage Grotesque, Source Serif 4 and Atkinson Hyperlegible, with their OFL 1.1 licenses |
| `frontend/main.js` | Page and editor |
| `frontend/saver.js` | Autosave and conflict rules |
| `frontend/merge.js` | Combine two texts by blocks |
| `frontend/formula.js`, `find.js`, `count.js`, `painter.js` | Equations, find and replace, word count and format painter |
| `frontend/formats.js`, `tabs.js`, `toolbar.js`, `paste.js` | Formats, the tabs and their buttons, and cleaning what is pasted |
| `frontend/history.js`, `comments.js`, `pictures.js` | Older versions, comments and images |
| `app/static/katex/` | KaTeX 0.19.1 with its MIT license |
| `tests/` | Access, conflicts, history, comments, imports, equations, images, export, limits and color contrast |

## Limits

* No passwords or real accounts, so it is not ready for private data.
* People do not see each other type. What others saved appears within about 5 seconds.
* Two changes in the same paragraph, list or table must be solved by hand.
* Deleting a document is final.
* The saves of one person within five minutes are joined in the history, so text deleted little by little may not be there.
* Not tested: many people at once, real screen readers, and browsers other than Chromium.

## What comes next

1. Accounts, passwords and invitation links. Security comes before normal users.
2. Simultaneous editing, export to `.docx`, header and footer, margins, table of contents, footnotes and track changes. Also templates that people can share, and themes.
3. Later: each person connects their own ChatGPT or Claude to their documents, and talks to it by text or voice from there.

## How it was built

I built this by directing AI agents, mainly Claude Code. The agents wrote the code, the tests and the drafts of these documents. I decided what to build and what to leave out, used the app, asked for changes and chose between options. Other agents, which had not written the code, attacked local copies of the app and reviewed it, and their main findings were fixed or are listed as limits.

The logo was drawn with code by Claude, from my idea. Most of the toolbar icons were generated with AI (Higgsfield, GPT Image 2.6) and converted to SVG by Claude, which also drew some of them.

## Licenses

The fonts and libraries included here keep their own licenses, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The code of Inkeleon has no open source license for now.
