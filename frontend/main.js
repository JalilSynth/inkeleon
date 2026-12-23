import { Editor } from "@tiptap/core";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { countText } from "./count.js";
import { setUpFind } from "./find.js";
import { setUpComments } from "./comments.js";
import { $, element, openDialog } from "./dom.js";
import { PARSE, blocksOf, extensions, replaceContent, withEnd } from "./formats.js";
import { setUpHistory } from "./history.js";
import { combine } from "./merge.js";
import { cleanPasted } from "./paste.js";
import { IMAGE_TYPES, imagesOf } from "./pictures.js";
import { createSaver } from "./saver.js";
import { setUpTabs } from "./tabs.js";
import { setUpToolbar } from "./toolbar.js";

const VIEWS = ["loading", "view-login", "view-list", "view-document"];

let me = null;
let users = [];
let token = sessionStorage.getItem("token"); // sessionStorage belongs to one tab, so two tabs can be two users
let current = null; // the open document: { id, role, title, editor, saver, draft, images }

// Server calls

async function api(method, path, body) {
  const options = { method, headers: token ? { Authorization: "Bearer " + token } : {} };
  if (body instanceof FormData) options.body = body;
  else if (body !== undefined) {
    options.body = JSON.stringify(body);
    options.headers["Content-Type"] = "application/json";
  }
  let response;
  try {
    response = await fetch("/api" + path, options);
  } catch {
    throw Object.assign(new Error("We cannot reach the server. Check your connection and try again."), { status: 0 });
  }
  const isJson = response.headers.get("Content-Type")?.includes("json");
  if (response.ok && response.status !== 204 && !isJson) return response.blob();
  const data = isJson ? await response.json().catch(() => null) : null;
  if (response.ok) return data;
  // our own messages are plain sentences, anything else is technical and stays out of the page
  const detail = typeof data?.detail === "string" ? data.detail : data?.detail?.[0]?.msg?.match(/^Value error, (.+)/)?.[1];
  throw Object.assign(new Error(detail || "Something went wrong. Please try again."), { status: response.status });
}

function notify(message) {
  $("notice").textContent = message ? "⚠ " + message : "";
  $("notice").hidden = !message;
}

// Run an action started by the user and show any error in the page
async function attempt(action) {
  notify("");
  try {
    return await action();
  } catch (error) {
    if (error.status === 401) {
      forgetUser();
      showLogin();
    } else if (!$("loading").hidden) show("view-login");
    notify(error.message);
  }
}

// Same as attempt, and the button cannot be pressed twice while it works
// One press at a time. The button is not disabled, because that would lose the place of the keyboard
const busy = new WeakSet();
async function press(button, action) {
  if (busy.has(button)) return;
  busy.add(button);
  await attempt(action);
  busy.delete(button);
}

async function ask(question, yes) {
  $("dialog-text").textContent = question;
  $("dialog-yes").textContent = yes;
  return (await openDialog("dialog")) === "yes";
}

// Demo users

async function enterAs(user) {
  const session = await api("POST", "/session", { user_id: user.id });
  token = session.token;
  sessionStorage.setItem("token", token);
  me = user;
  await route();
}

function forgetUser() {
  me = token = null;
  sessionStorage.removeItem("token");
}

const formatTime = (value) => new Date(value).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });
const firstName = (name) => name.split(" ")[0];

function avatar(user) {
  const initials = user.name.split(" ").map((word) => word[0]).join("");
  const node = element("span", initials, user.id === me?.id ? "avatar" : "avatar other");
  node.setAttribute("aria-hidden", "true");
  return node;
}

// Views

function show(view) {
  for (const id of VIEWS) $(id).hidden = id !== view;
  $("identity").hidden = !me;
  if (!me) return;
  $("who").textContent = "You are";
  $("switcher").replaceChildren(
    ...users.map((user) => {
      const button = element("button", firstName(user.name));
      button.setAttribute("aria-pressed", user.id === me.id);
      button.title = user.id === me.id ? `You are ${user.name}` : `Switch to ${user.name}`;
      button.onclick = async () => {
        if (user.id !== me.id && (await canLeave())) attempt(() => enterAs(user));
      };
      return button;
    })
  );
}

function showLogin() {
  closeDocument();
  show("view-login");
  $("user-list").replaceChildren(
    ...users.map((user) => {
      const button = element("button");
      button.append(avatar(user), user.name);
      button.onclick = () => press(button, () => enterAs(user));
      return button;
    })
  );
}

async function showList(isLate = () => false) {
  const lists = await api("GET", "/documents");
  if (isLate()) return;
  show("view-list");
  for (const kind of ["owned", "shared"]) {
    const items = lists[kind].map((doc) => {
      const item = element("li");
      const about = element("div", "", "about");
      const link = element("a", doc.title);
      link.href = "#/document/" + doc.id;
      const when = formatTime(doc.updated_at);
      const editor = doc.updated_by_name === me.name ? "you" : doc.updated_by_name;
      about.append(link, element("span", `Edited ${when} by ${editor}`, "hint"));
      const people = doc.guests === 1 ? "1 person" : doc.guests + " people";
      const tag =
        kind === "shared"
          ? element("span", `Owner: ${doc.owner_name}, ${doc.can_edit ? "can edit" : "view only"}`, "tag other")
          : element("span", doc.guests ? "Shared with " + people : "Only you", "tag");
      item.append(avatar({ id: doc.owner_id, name: doc.owner_name }), about, tag);
      return item;
    });
    const empty =
      kind === "owned"
        ? "You have no documents yet. Create one, or import a file to start from it."
        : "Nothing here yet. When someone shares a document with you, it appears here.";
    $(kind + "-count").textContent = items.length || "";
    $(kind).replaceChildren(...(items.length ? items : [element("li", empty, "empty")]));
  }
}

// Document

const STATUS = {
  saved: "✓ Saved",
  waiting: "● Unsaved changes",
  saving: "… Saving",
  offline: "⚠ Offline. Your text is kept in this browser and will be saved when the connection returns",
  failed: "⚠ Couldn't save",
  blocked: "⚠ Not saved",
};
const UNTITLED = "Untitled document";
const REFRESH_EVERY = 5000;
const IDLE_AFTER = 5 * 60 * 1000; // a forgotten tab stops asking, so the free database can sleep

// Text that the server does not have yet, kept in this browser and separate for each user
function draftOf(id) {
  const key = `draft:${me.id}:${id}`;
  let own = localStorage.getItem(key);
  return {
    read: () => JSON.parse(localStorage.getItem(key)),
    clear() {
      // another tab of the same person may have written its own text here
      if (localStorage.getItem(key) === own) localStorage.removeItem(key);
    },
    write(draft) {
      const kept = localStorage.getItem(key);
      if (kept !== null && kept !== own) return; // text of another tab that is still waiting, it is not replaced
      try {
        own = JSON.stringify(draft);
        localStorage.setItem(key, own);
      } catch {
        // the browser storage is full or closed, the text is still in the editor
      }
    },
  };
}

async function showDocument(id, isLate) {
  const doc = await api("GET", "/documents/" + id);
  if (isLate()) return;
  const isOwner = doc.role === "owner";
  const canEdit = doc.role !== "viewer";
  show("view-document");
  document.title = doc.title + " | Inkeleon";
  $("role").textContent = isOwner ? "You own this" : "Shared by " + doc.owner_name + (canEdit ? "" : ", view only");
  $("role").className = isOwner ? "tag" : "tag other";
  $("role").classList.toggle("viewer", !canEdit); // a small screen shows only this case
  $("go-sharing").textContent = isOwner ? "Share" : "Access";
  $("title").value = doc.title;
  $("title").readOnly = !isOwner;
  $("title").title = isOwner ? "" : "Only the owner can rename this document";
  $("conflict").hidden = true;
  tabs.open(canEdit, isOwner);
  $("here").textContent = "";

  const images = imagesOf(id, api);
  const draft = draftOf(id);
  const unsaved = draft.read();
  const editor = new Editor({
    element: $("editor"),
    extensions: extensions(images.load),
    injectCSS: false,
    content: withEnd(unsaved?.content ?? doc.content),
    parseOptions: PARSE,
    editable: canEdit,
    editorProps: {
      attributes: { "aria-label": "Document text", role: "textbox", "aria-multiline": "true", "aria-readonly": String(!canEdit) },
      transformPastedHTML(html) {
        const pasted = cleanPasted(html);
        if (pasted.images) notify("Images inside the copied text were left out. Copy or insert each image by itself.");
        return pasted.html;
      },
      handlePaste: (_, event) => event.clipboardData && !event.clipboardData.types.includes("text/html") && takeImages(event.clipboardData),
      handleDrop: (_, event) => takeImages(event.dataTransfer),
    },
    onUpdate: ({ editor }) => {
      draft.write({ content: editor.getHTML(), version: saver.version() });
      saver.changed();
    },
    onTransaction: paintTools,
  });
  const saver = createSaver({
    version: unsaved?.version ?? doc.version,
    read: () => editor.getHTML(),
    send: async (content, version) => {
      const answer = await api("PUT", `/documents/${id}/content`, { content, version });
      if (current?.saver !== saver) return answer;
      current.base = content;
      const now = editor.getHTML();
      if (now !== content) draft.write({ content: now, version: answer.version }); // written while the save was travelling
      return answer;
    },
    onState: (state, error) => {
      if (state === "saved") draft.clear();
      paintStatus(state, error);
    },
  });
  // the last text that everyone shares. A draft of an older version does not know it, so nothing can be combined
  const base = !unsaved || unsaved.version === doc.version ? doc.content : null;
  current = { token, id, role: doc.role, title: doc.title, editor, saver, draft, images, base };
  paintStatus("saved");
  if (!canEdit && !unsaved) $("status").textContent = "";
  paintTools();
  paintSharing(doc);
  if (unsaved) saver.changed(); // saves it, or shows the conflict if someone saved in the meantime
  if (isOwner && doc.title === UNTITLED) $("title").select();
  await comments.open();
  refresh();
}

// The others see at once that this person closed the document. The user may have changed, so it goes with the old session
function sayGoodbye() {
  if (!current) return;
  const headers = { Authorization: "Bearer " + current.token };
  fetch(`/api/documents/${current.id}/leave`, { method: "POST", headers, keepalive: true }).catch(() => {});
}
window.addEventListener("pagehide", sayGoodbye);

function paintTools() {
  if (!current) return;
  toolbar.paint();
  find.paint();
  clearTimeout(countSoon);
  countSoon = setTimeout(paintCount, 250);
}

let countSoon;
function paintCount() {
  if (!current) return;
  const { doc, selection } = current.editor.state;
  const say = ({ words, characters }) => `${words.toLocaleString("en")} ${words === 1 ? "word" : "words"}, ${characters.toLocaleString("en")} characters`;
  const part = selection.empty ? "" : "Selected: " + say(countText(doc, selection.from, selection.to)) + ". In all: ";
  paintOutline(doc);
  $("count").textContent = part + say(countText(doc));
}

// Headings of the document, to move to one of them
function paintOutline(doc) {
  if ($("outline").hidden) return;
  const items = [];
  doc.descendants((node, position) => {
    if (node.type.name !== "heading" || !node.textContent.trim()) return;
    const button = element("button", node.textContent, "level-" + node.attrs.level);
    button.type = "button";
    button.onclick = () => {
      const { editor } = current;
      editor.commands.focus(position + 1, { scrollIntoView: false });
      editor.view.nodeDOM(position)?.scrollIntoView({ block: "center" });
    };
    const item = element("li");
    item.append(button);
    items.push(item);
  });
  $("outline-list").replaceChildren(...(items.length ? items : [element("li", "This document has no headings.", "hint")]));
}
$("show-outline").onclick = () => {
  $("outline").hidden = !$("outline").hidden;
  $("show-outline").setAttribute("aria-pressed", !$("outline").hidden);
  paintCount();
};
$("show-shortcuts").onclick = () => $("shortcuts").showModal();

// Two people saved from the same text. When they changed different blocks, both changes fit in one document
async function combined(open) {
  if (open.base === null) return null;
  const doc = await api("GET", "/documents/" + open.id);
  const { editor } = open;
  if (current !== open) return null;
  const blocks = combine(blocksOf(editor, open.base), blocksOf(editor, doc.content), blocksOf(editor, editor.getHTML()));
  if (!blocks) return null;
  try {
    const result = editor.schema.nodeFromJSON({ type: "doc", content: blocks });
    result.check();
    return { doc, result: result.toJSON() };
  } catch {
    return null;
  }
}

async function offerCombine() {
  const open = current;
  const both = await combined(open).catch(() => null);
  if (current === open) $("combine").hidden = !both;
}

function closeDocument() {
  current?.saver.stop();
  sayGoodbye();
  find.close();
  toolbar.close();
  current?.editor.destroy();
  current?.images.close();
  current = null;
  document.title = "Inkeleon";
}

function paintStatus(state, error) {
  if (state === "failed" && error.status === 0) state = "offline";
  const failing = ["offline", "failed", "blocked"];
  // automatic retries stay quiet, so a screen reader does not repeat the same problem
  if (state === "saving" && failing.includes($("status").dataset.state)) return;
  $("status").dataset.state = state;
  $("status").setAttribute("role", failing.includes(state) ? "alert" : "status");
  $("status").textContent = STATUS[state] + (state === "failed" ? ". " + error.message : "");
  $("retry").hidden = state !== "failed" && state !== "offline";
  if (state === "failed" && error.status === 401) {
    // the session ended, the text waits in this browser until the same person comes back
    forgetUser();
    showLogin();
    return notify("Your session ended. Choose the same person again, your text is kept in this browser.");
  }
  if (state !== "blocked") return;
  const lostAccess = error.status !== 409;
  $("conflict").hidden = false;
  const reason = error.status === 404 ? "This document was deleted, or you no longer have access to it" : error.message;
  $("conflict-text").textContent = `${reason}. Your text is still in the editor below, but it is not saved.`;
  $("view-latest").hidden = lostAccess;
  $("combine").hidden = true;
  if (!lostAccess) offerCombine();
  $("view-latest").textContent = `View ${firstName(error.message)}'s version`; // the message starts with the name
}

async function addImage(file) {
  const open = current;
  await attempt(async () => {
    const id = await open.images.add(file);
    if (current !== open) return;
    open.editor.chain().focus().insertContent({ type: "picture", attrs: { id: String(id), width: "medium" } }).run();
    tabs.show("picture");
  });
}

function takeImages(data) {
  const files = [...data.files].filter((file) => IMAGE_TYPES.includes(file.type));
  files.forEach(addImage);
  return files.length > 0;
}

function paintSharing(doc) {
  const isOwner = doc.role === "owner";
  $("sharing-text").textContent = isOwner
    ? "Only you can rename, share or remove access. Guests see the history and comments from the version that you shared on."
    : `You can ${doc.role === "viewer" ? "read" : "read and edit"}. Only ${firstName(doc.owner_name)} can rename, share or remove access.`;
  const people = [{ id: doc.owner_id, name: doc.owner_name, role: "Owner" }];
  people.push(...doc.guests.map((guest) => ({ ...guest, role: guest.can_edit ? "Can edit" : "Can view" })));
  $("people").replaceChildren(
    ...people.map((person) => {
      const item = element("li");
      const text = element("div", person.name + (person.id === me.id ? " (you)" : ""));
      text.append(element("span", person.role, "hint"));
      item.append(avatar(person), text);
      if (isOwner && person.id !== me.id) {
        const button = element("button", "Remove", "small");
        button.setAttribute("aria-label", "Remove access for " + person.name);
        button.onclick = async () => {
          const sure = await ask(`Remove access for ${person.name}? They will no longer see this document.`, "Remove access");
          if (sure) changeSharing("DELETE", "/" + person.id);
        };
        const role = element("select");
        role.append(new Option("Can edit", "edit"), new Option("Can view", "view"));
        role.value = person.can_edit ? "edit" : "view";
        role.setAttribute("aria-label", "What " + person.name + " can do");
        role.onchange = () => changeSharing("POST", "", { user_id: person.id, can_edit: role.value === "edit" });
        text.lastChild.remove();
        item.append(role, button);
      }
      return item;
    })
  );
  const others = users.filter((user) => user.id !== doc.owner_id && !doc.guests.some((guest) => guest.id === user.id));
  $("share-form").hidden = !isOwner || others.length === 0;
  $("share-user").replaceChildren(...others.map((user) => new Option(user.name, user.id)));
}

function changeSharing(method, path, body) {
  const { id } = current;
  return attempt(async () => {
    await api(method, `/documents/${id}/shares${path}`, body);
    const doc = await api("GET", "/documents/" + id);
    if (current?.id === id) paintSharing(doc);
  });
}

// Navigation

let shownHash = "";

let routes = 0;
async function route() {
  const turn = ++routes;
  const isLate = () => turn !== routes; // the person already went to another page
  if (!me) return showLogin();
  for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close(); // the Back button also leaves them
  closeDocument();
  shownHash = location.hash;
  const match = location.hash.match(/^#\/document\/(\d+)$/);
  try {
    await (match ? showDocument(Number(match[1]), isLate) : showList(isLate));
  } catch (error) {
    if (isLate()) return;
    if (error.status !== 404 || !match) throw error;
    await showList(isLate);
    notify(error.message);
  }
}

// Save before leaving a document. If that is not possible the person decides.
async function canLeave() {
  await saveTitle();
  if (!current || (await current.saver.flush())) return true;
  const { draft } = current;
  const leave = await ask("Your last changes are not saved. Leave and lose them?", "Leave without saving");
  if (leave) draft.clear();
  return leave;
}

window.addEventListener("hashchange", async () => {
  if (location.hash === shownHash) return;
  if (await canLeave()) attempt(route);
  else history.replaceState(null, "", shownHash || "#/");
});

window.addEventListener("beforeunload", (event) => {
  if (current?.saver.isPending() || titleChanged()) event.preventDefault();
});

// Ask what happened in the open document: who is here, new comments, another role, a newer version
async function refresh() {
  const open = current;
  if (!open || document.hidden) return;
  const still = () => current === open;
  try {
    const news = await api("GET", `/documents/${open.id}/now`);
    if (!still()) return;
    const others = users.filter((user) => news.here.includes(user.id) && user.id !== me.id).map((user) => firstName(user.name));
    const here = others.length ? `${others.join(" and ")} ${others.length === 1 ? "is" : "are"} also here` : "";
    if ($("here").textContent !== here) $("here").textContent = here;
    await comments.refresh(news.comments);
    // local changes go first, their save finds any conflict. A dialog works on the selected text, so that text waits
    if (!still() || open.saver.isPending() || document.querySelector("dialog[open]")) return;
    if (news.role !== open.role) {
      await route();
      return notify(news.role === "viewer" ? "Now you can only view this document" : "Now you can edit this document");
    }
    if (news.version <= open.saver.version()) return;
    const doc = await api("GET", "/documents/" + open.id);
    if (!still() || open.saver.isPending() || document.querySelector("dialog[open]") || doc.version <= open.saver.version()) return;
    replaceContent(open.editor, doc.content);
    paintTools();
    open.saver.accept(doc.version);
    open.base = doc.content;
    toolbar.paint();
    $("status").textContent = `✓ Updated with the changes of ${doc.updated_by === me.id ? "another tab" : firstName(doc.updated_by_name)}`;
  } catch (error) {
    // deleted, or the access was removed: say it now, not after more text is written
    if (error.status === 404 && still()) paintStatus("blocked", error);
  }
}
let lastSign = Date.now();
for (const sign of ["pointermove", "keydown", "focus"]) window.addEventListener(sign, () => (lastSign = Date.now()), { passive: true });
window.addEventListener("focus", refresh);
setInterval(() => Date.now() - lastSign < IDLE_AFTER && refresh(), REFRESH_EVERY);

// Buttons

window.addEventListener("online", () => current?.saver.flush());

// New documents and templates

async function create(body) {
  const doc = await api("POST", "/documents", body);
  location.hash = "#/document/" + doc.id;
}

function card(title, about, body) {
  const button = element("button", title);
  button.type = "button";
  button.append(element("span", about, "hint"));
  button.onclick = () => {
    $("templates").close();
    attempt(() => create(body));
  };
  return button;
}

async function showTemplates() {
  const { included, mine } = await api("GET", "/templates");
  $("template-list").replaceChildren(
    card("Blank", "Start from an empty page", { title: UNTITLED }),
    ...included.map(({ id, title, about }) => card(title, about, { template: id }))
  );
  $("my-templates").replaceChildren(
    ...mine.map(({ id, title, about }) => {
      const box = element("div");
      const remove = element("button", "Remove", "small");
      remove.type = "button";
      remove.setAttribute("aria-label", "Remove the template " + title);
      remove.onclick = () => {
        $("templates").close();
        attempt(async () => {
          if (await ask(`Remove the template "${title}"? Documents made with it stay.`, "Remove")) await api("DELETE", "/templates/" + id);
          await showTemplates();
        });
      };
      box.append(card(title, about, { template: id }), remove);
      return box;
    })
  );
  if (!$("templates").open) $("templates").showModal();
}

$("new-document").onclick = (event) => press(event.target, showTemplates);
$("add-template").onclick = () => $("template-input").click();
$("template-input").onchange = ({ target }) => {
  const [file] = target.files;
  if (!file) return;
  const form = new FormData();
  form.append("file", file);
  target.value = "";
  $("templates").close(); // an error is shown in the page, behind this window
  attempt(async () => {
    await api("POST", "/templates/import", form);
    await showTemplates();
  });
};

$("import-button").onclick = () => $("import-input").click();
$("import-input").onchange = (event) => {
  const [file] = event.target.files;
  if (!file) return;
  const form = new FormData();
  form.append("file", file);
  event.target.value = ""; // allows choosing the same file again
  press($("import-button"), async () => {
    const doc = await api("POST", "/documents/import", form);
    location.hash = "#/document/" + doc.id;
  });
};

// The title saves by itself too, a second after the last key
let titleTimer = null;
const titleChanged = () => current?.role === "owner" && $("title").value !== current.title;

async function saveTitle() {
  clearTimeout(titleTimer);
  if (!titleChanged()) return;
  const open = current;
  const typed = $("title").value;
  await attempt(async () => {
    open.title = (await api("PATCH", "/documents/" + open.id, { title: typed })).title;
    if (current === open) document.title = open.title + " | Inkeleon";
  });
}
$("title").oninput = () => {
  clearTimeout(titleTimer);
  // an empty title waits, the person is probably writing another one
  if ($("title").value.trim()) titleTimer = setTimeout(saveTitle, 1000);
};
$("title").onkeydown = (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  current.editor.commands.setTextSelection(0);
  current.editor.view.focus(); // at once, the next letter must not be lost
};
$("title").onblur = async () => {
  await saveTitle();
  if (current && document.activeElement !== $("title")) $("title").value = current.title;
};

// The File tab

$("file-new").onclick = (event) => press(event.currentTarget, () => create({ title: UNTITLED }));
$("file-template").onclick = (event) => press(event.currentTarget, showTemplates);
$("file-import").onclick = () => $("import-input").click();
$("delete-document").onclick = async () => {
  const { id, title } = current;
  if (!(await ask(`Delete "${title}"? The people you shared it with will lose it too. This cannot be undone.`, "Delete document"))) return;
  attempt(async () => {
    await api("DELETE", "/documents/" + id);
    current.saver.stop();
    current.draft.clear();
    $("title").value = current.title;
    location.hash = "#/";
  });
};
$("history-button").onclick = (event) => press(event.currentTarget, () => versions.open());

$("download-markdown").onclick = () => {
  const { id, title, saver } = current;
  attempt(async () => {
    if (!(await saver.flush())) throw new Error("Your last changes are not saved yet, so the file would not have them");
    const link = element("a");
    link.href = URL.createObjectURL(await api("GET", `/documents/${id}/markdown`));
    link.download = (title.replace(/[\\/:*?"<>|\s]+/g, " ").replace(/^[\s.]+|[\s.]+$/g, "").slice(0, 80) || "document") + ".md";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  });
};
$("download-pdf").onclick = () => window.print();

// The panels at the side of the text, or below it on a phone
function goTo(place, field) {
  $(place).scrollIntoView({ behavior: "smooth", block: "center" });
  if ($(field).offsetParent) $(field).focus({ preventScroll: true });
}
$("go-sharing").onclick = () => goTo("sharing-heading", current.role === "owner" ? "share-user" : "sharing-heading");
$("new-comment").onclick = () => goTo("comment-form", "comment-text");
$("show-comments").onclick = () => goTo("comments-heading", "comments-heading");

$("share-form").onsubmit = (event) => {
  event.preventDefault();
  changeSharing("POST", "", { user_id: Number($("share-user").value), can_edit: $("share-role").value === "edit" });
};

$("retry").onclick = () => current?.saver.flush();

$("keep-copy").onclick = (event) =>
  press(event.target, async () => {
    const title = (current.title.slice(0, 185) + " (my copy)").trim();
    const doc = await api("POST", "/documents", { title, content: current.editor.getHTML(), copy_of: current.id });
    current.saver.stop();
    current.draft.clear();
    location.hash = "#/document/" + doc.id;
  });

// Nothing is combined alone: the person reads the result first
$("combine").onclick = (event) =>
  press(event.target, async () => {
    const open = current;
    const both = await combined(open);
    if (current !== open) return;
    if (!both) {
      $("combine").hidden = true;
      return notify("Now both changed the same part, so the texts cannot be combined");
    }
    const name = firstName(both.doc.updated_by_name);
    const mine = new Set(current.editor.state.doc.children.map((node) => JSON.stringify(node)));
    const viewer = showLatest(both.result, `Your changes and ${name}'s together`, "Use this text", `The marked parts are what ${name} changed or added. The rest is your text.`, (node) => !mine.has(JSON.stringify(node)));
    $("latest-use").onclick = () => {
      const draft = { content: viewer.getHTML(), version: both.doc.version };
      open.draft.write(draft);
      if (open.draft.read()?.content !== draft.content) return notify("This browser has no space to keep the combined text");
      $("latest").close();
      open.saver.stop();
      attempt(route); // opens the kept text and saves it as any other change, with the newest version
    };
  });

function showLatest(content, heading, use, hint = "", isMarked = () => false) {
  const decorations = ({ doc }) => {
    const marks = [];
    doc.forEach((node, place) => isMarked(node) && marks.push(Decoration.node(place, place + node.nodeSize, { class: "changed" })));
    return DecorationSet.create(doc, marks);
  };
  const viewer = new Editor({ element: $("latest-text"), extensions: extensions(current.images.load), injectCSS: false, content, parseOptions: PARSE, editable: false, editorProps: { decorations } });
  $("latest-hint").textContent = hint;
  $("latest-heading").textContent = heading;
  $("latest-use").textContent = use;
  $("latest").onclose = () => viewer.destroy();
  $("latest").showModal();
  $("latest-text").scrollTop = 0;
  $("latest-text").querySelector(".changed")?.scrollIntoView({ block: "center" });
  return viewer;
}

$("view-latest").onclick = (event) =>
  press(event.target, async () => {
    const doc = await api("GET", "/documents/" + current.id);
    const name = firstName(doc.updated_by_name);
    showLatest(doc.content, `Saved by ${doc.updated_by_name}`, `Discard my text and use ${name}'s`);
    $("latest-use").onclick = () => {
      $("latest").close();
      current.saver.stop();
      current.draft.clear();
      attempt(route);
    };
  });
$("latest-close").onclick = () => $("latest").close();

document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s" && current) {
    event.preventDefault();
    current.saver.flush();
    saveTitle();
  }
});

const getEditor = () => current?.editor;
const getCurrent = () => current;
const comments = setUpComments({ api, attempt, getCurrent, formatTime });
const versions = setUpHistory({ api, attempt, getCurrent, reopen: route, formatTime });
const tabs = setUpTabs();
const find = setUpFind({ getEditor });
for (const button of document.querySelectorAll("[data-find]")) button.onclick = () => find.open(button.dataset.find === "replace");
const toolbar = setUpToolbar({ getEditor, notify, addImage, tabs });

// Start

attempt(async () => {
  users = await api("GET", "/users");
  if (token) me = await api("GET", "/session");
  await route();
});
