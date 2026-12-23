# Security checks

**The main limit:** this is a demo with invented people and no passwords. Anyone who can open a running copy can enter as any of the three users, and the app says so on every page.

This page lists what was checked, how, and what is still a limit. It does not claim that the app cannot be broken.

AI agents that did not write the code attacked local copies of it in several rounds, the last ones on the features that were added later. What they found was corrected. The last corrections (rows 23 to 25) have no record of a second attack by another agent. No load tests were run against a deployed copy.

| # | Check | Result | Proof |
| :-- | :-- | :-- | :-- |
| 1 | A person reads or changes a document that is not theirs | Pass: 404, or 401 without a session | `test_access.py`, and on a deployed copy |
| 2 | A guest renames, shares, deletes or removes access. A guest who can only view changes anything | Pass: 403 | `test_access.py`, `test_teamwork.py` |
| 3 | False, changed or old session tokens | Pass: 401 | Security review |
| 4 | Scripts inside saved text, imported files, titles or links | Pass: removed, or shown as plain text | `test_documents.py`, `test_import.py`, and on a deployed copy |
| 5 | SQL inside titles or addresses | Pass: stored as text | Security review |
| 6 | Unknown fields, huge numbers, broken characters | Pass: 422 | `test_documents.py` |
| 7 | Files over 2 MB, and requests that hide their size | Fixed: bytes are counted as they arrive | `test_guard.py` |
| 8 | A tiny Word file that grows in memory | Fixed: a 343 byte file reached 1 GB. A counter with limits on nodes, attributes, namespaces, text and open fields now stops early, and a DOCTYPE is refused. The heaviest file tried within the limits used 350 MB and the slowest took 8 seconds, on Windows. The free server has 512 MB | `test_import.py` |
| 9 | Text that keeps the server busy | Fixed: a 36 KB file took 47 seconds. There are now limits on length, tags and depth | `test_import.py`, `test_documents.py` |
| 10 | Many writes, or too many documents | Fixed: 120 writes per minute for each address, 600 in total, 500 documents | `test_guard.py` |
| 11 | Two people saving or sharing at the same moment | Pass: one save wins, nobody is overwritten | `test_documents.py`, and 20 saves at once on a deployed copy |
| 12 | Security headers, also on errors | Pass: CSP without inline scripts, HSTS, nosniff, referrer and frame rules | `test_guard.py`, and on a deployed copy |
| 13 | Errors that reveal internal details | Fixed: the answer no longer repeats what the client sent | `test_guard.py` |
| 14 | Requests from another site (CSRF, CORS) | Pass: no cookies are used, so another site cannot act for a person | Security review |
| 15 | Secrets in the repository or its history | None found | gitleaks |
| 16 | A tiny image that grows in memory | Fixed: an image of 832 bytes reached 485 MB. The limit is now 8 million pixels, checked before opening it | `test_pictures.py` |
| 17 | A small table that becomes huge on the screen of another person | Fixed: 9 KB became 360,000 cells. The places of all the tables are counted | `test_formatting.py` |
| 18 | An image, comment or older version of a document without access | Pass: 404 | `test_pictures.py`, `test_teamwork.py` |
| 19 | A guest sees what was removed before the document was shared | Fixed before publishing: comments and images of older versions were still readable. Now they follow the same rule as the history | `test_teamwork.py` |
| 20 | A Markdown export that carries scripts, hidden images or grows out of control | Fixed before publishing: code blocks could carry other tags, and 450 KB could become 45 MB | `test_teamwork.py` |
| 21 | Place, camera and other hidden data of a photo | Pass: the server writes a new image without them | `test_pictures.py` |
| 22 | Known vulnerabilities in the libraries | One, without a fix yet: CVE-2026-137940 in Pillow 13.0.0. It is in ImageMath and needs a TIFF image. The app uses neither. npm audit finds none, KaTeX included | pip-audit, npm audit |
| 23 | Closing tags inside an attribute that hide the real depth of a document | Fixed: one document could crash the tab of every reader. The structure is checked again on the cleaned text | `test_formulas.py` |
| 24 | Text that looks like an equation, to hide long equations from the limit | Fixed | `test_formulas.py` |
| 25 | An equation that breaks the page | Fixed: a deep one crashed the tab, and negative offsets made the page millions of pixels tall. Now the depth is measured before drawing, and the equation scrolls inside a box | Browser check, not in the test folder |

## Known limits

* There are no passwords. Real users would need accounts first.
* The session token lives in the storage of the browser tab. That is acceptable for invented people, not for real accounts.
* Five different addresses together can use up the 600 writes per minute, and block writing for everyone until the next minute.
* The counters live in the memory of one process and restart with it.
* 500 documents of the largest size could fill the free database.
* The heaviest Word file within the limits used 350 MB, and the free server has 512 MB.
* Heavy but valid files are read one at a time, and they are slower on the free server.
* Equations are drawn in the browser of each reader. Many heavy ones, inside the limits, can take some seconds: 5.9 seconds for 20 equations of 996 characters.
* The list of who is here is kept in memory, and an editor could fill the 200 comments of a document.
* Not tested: load on a deployed server, and attacks through other browsers.
