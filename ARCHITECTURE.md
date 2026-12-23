# Architecture

## Shape

```
Browser (Tiptap editor)  ->  FastAPI on Render  ->  Postgres on Neon
one page, plain JavaScript    one process             documents, shares, versions, comments, images
```

One service delivers the page and the API, so there is one thing to deploy and no cross origin setup. SQLAlchemy lets the same code use SQLite on a laptop and Postgres in production.

## What I prioritized

1. **Nobody loses work silently.** Each document has a version number. A save says which version it started from, and one SQL statement compares and writes. If the version changed, the answer is 409 and the page keeps the text, with up to three ways out: save it as a copy, view the newer version, or combine both. A test sends 20 saves at once and expects one winner.
2. **Access is decided on the server.** Every route for an existing document goes through one function, `load_document`, which says if the document is opened to read, edit or manage. A stranger gets 404, the same answer as for a document that does not exist. A guest gets 403 when trying to rename, share, delete or remove access, and a guest who can only view gets 403 on every change.
3. **Content is never trusted.** Everything that is saved or imported passes through an HTML allow list. Colors, sizes and fonts are stored as values from a fixed list, never as styles. The page also forbids inline scripts.
4. **Trying it should be easy.** Three demo users without passwords, and one user per tab, so both sides of sharing fit in one browser.

## How the parts work

* **Working together without live typing.** An open page asks every 5 seconds for one small answer: the version, the role, the number of comments and who is here. If someone saved, the page loads their text, unless there are local changes. Then the version check finds the conflict. Who is here lives in memory for 15 seconds, and a page that closes says so at once.
* **Combine both.** After a 409, the page compares three texts by blocks (paragraphs, lists, tables): the last common one, the saved one and mine. It offers the button only when the two people changed different blocks and the result is certain. The person reads a preview first. The result is saved through the normal route with the newest version, so a third change is again a conflict.
* **Equations.** The document stores only the LaTeX text and whether it goes on its own line. KaTeX draws it in the browser of each reader, with MathML for screen readers. The server limits the length, and the page measures the depth of a drawing before showing it.
* **History.** Autosave writes often, so the saves of one person within five minutes are joined. Restoring is a normal save with an old text: it creates a new version and can also find a conflict. A guest sees only what was saved since the document was shared with them.
* **Images.** The page makes a photo smaller, the server checks it and writes a new WebP without hidden data. It is stored in the database, and every request for it checks the access to the document. A saved document contains only the number of the image, so it cannot load anything from another site.
* **Comments.** Plain text next to the document, not inside it, so they never cause a conflict. A quote is a copy of the selected text, and it does not follow the text when it changes.

## Why these choices

* **The basics before real time editing.** The basics are the core of the application, while real time editing is a plus.
* **FastAPI, Render and Neon.** I had already worked with FastAPI in other projects. Render and Neon are reliable tools that I knew about, and friends with experience recommend them.
* **Tabs like Word.** I expect people to know Word already. This is a hypothesis, I have no data. I left out shapes and sums in tables after seeing their cost.
* **Equations.** My background is in physics, and I wanted to insert formulas as in LaTeX.
* **Templates and fonts.** If something is repetitive, there is no reason to do it all from the start. A font selector gives identity to a document.
* **Demo users.** They are what this phase of the project needs. Before giving it to a normal user, it would have passwords and a good security system.
* **Blue as the main color.** People already relate that kind of blue to this type of editor.

## Decisions and their cost

| Decision | Instead of | Cost |
| :-- | :-- | :-- |
| Conflict detection | Real time editing | Two people cannot type in the same document and see each other live |
| Combine by whole blocks | Merging inside a paragraph | Two changes in the same block, or in the same list or table, must be solved by hand |
| Asking every 5 seconds | A permanent connection | News arrive a few seconds late, and open pages keep the database awake |
| Images in the database | A file storage service | 300 images in all for this demo, in exchange for one service less |
| PDF through the print window | Making it on the server | The person saves it by hand, and each browser prints a little differently |
| Content stored as clean HTML | The editor's own JSON | Only the allowed formats survive |
| Demo users without passwords | Real accounts | Anyone can act as any user, which the page says |
| Plain JavaScript | A framework such as React | More manual code to update the page |
| Signed token per tab | A cookie | The token lives in the tab's storage, which is acceptable only because this demo has no real accounts |
| Render free plan with Neon | A paid server | The first visit after 15 idle minutes is slow |

## Known limits

* No cursors of other people and no suggestion mode.
* Shapes, sums in tables and export to Word were left out.
* Deleting a document is final, and it also removes its history, comments and images.
* The last 30 versions are kept, or fewer if together they pass 1,000,000 characters.
* Two tabs of the same person share one copy of the unsaved text.
* Two people who edit at once always get the notice, even in different paragraphs. Texts are never combined without asking.
* Combine both is not offered for the same block, a deletion against an edit, two insertions at the same place, or an old draft that was reopened, because the common text is not kept.
* Many heavy equations can take some seconds to draw: 5.9 seconds for 20 equations of 996 characters.
* The rate limit lives in the memory of one process, and restarts with it.
* The demo stops at 500 documents.
* Files are imported one at a time. If the server is busy with another file for 5 seconds, the person is asked to try again.
