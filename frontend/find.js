// Find and replace. Searching only paints marks over the text, the document never changes because of it.
import { Extension } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { $ } from "./dom.js";

export const MAX_MATCHES = 1000;
export const findKey = new PluginKey("find");

// Lower case with the same length as the original, so every position stays valid.
// İ is the only letter that grows, and Σ has two lower case forms.
export const lower = (text) => text.replaceAll("İ", "i").replaceAll("Σ", "σ").toLowerCase();

// The text of a block in pieces, cut where something that is not text appears (a line break, for example)
function piecesOf(block, start) {
  const pieces = [];
  let open = null;
  block.forEach((node, offset) => {
    if (!node.isText) return (open = null);
    if (!open) pieces.push((open = { text: "", from: start + offset }));
    open.text += node.text;
  });
  return pieces;
}

export function findMatches(doc, query, matchCase = false, limit = MAX_MATCHES) {
  const matches = [];
  let capped = false;
  if (!query) return { matches, capped };
  const wanted = matchCase ? query : lower(query);
  doc.descendants((node, position) => {
    if (capped) return false;
    if (!node.isTextblock) return true;
    for (const piece of piecesOf(node, position + 1)) {
      const text = matchCase ? piece.text : lower(piece.text);
      let at = text.indexOf(wanted);
      while (at !== -1 && !capped) {
        if (matches.length === limit) capped = true;
        else matches.push({ from: piece.from + at, to: piece.from + at + wanted.length });
        at = text.indexOf(wanted, at + wanted.length);
      }
    }
    return false;
  });
  return { matches, capped };
}

const paintMarks = (doc, matches, active) =>
  DecorationSet.create(
    doc,
    matches.map(({ from, to }, i) => Decoration.inline(from, to, { class: i === active ? "found now" : "found" }))
  );

// The active match is the first one at or after a position, or the first of the document
function lookUp(doc, query, matchCase, at) {
  const { matches, capped } = findMatches(doc, query, matchCase);
  const next = matches.findIndex((match) => match.from >= at);
  const active = matches.length ? Math.max(0, next) : -1;
  return { query, matchCase, matches, capped, active, marks: paintMarks(doc, matches, active) };
}

export const findPlugin = () =>
  new Plugin({
    key: findKey,
    state: {
      init: (_, state) => lookUp(state.doc, "", false, 0),
      apply(tr, value) {
        const change = tr.getMeta(findKey);
        if (!change && !tr.docChanged) return value;
        if (change && "active" in change) {
          return { ...value, active: change.active, marks: paintMarks(tr.doc, value.matches, change.active) };
        }
        const { query, matchCase, at } = { ...value, ...change };
        const current = value.matches[value.active];
        return lookUp(tr.doc, query, matchCase, at ?? (current ? tr.mapping.map(current.from) : tr.selection.from));
      },
    },
    props: { decorations: (state) => findKey.getState(state).marks },
  });

export const Find = Extension.create({
  name: "find",
  addProseMirrorPlugins: () => [findPlugin()],
});

// Each function returns a transaction, or null when there is nothing to do

const quiet = (state, change) => state.tr.setMeta(findKey, change).setMeta("addToHistory", false);

export const searchFor = (state, { query, matchCase, at }) => quiet(state, { query, matchCase, at });

export function moveBy(state, step) {
  const { matches, active } = findKey.getState(state);
  if (!matches.length) return null;
  return quiet(state, { active: (active + step + matches.length) % matches.length });
}

// The new text takes the marks of the first letter that it replaces
function put(tr, { from, to }, text) {
  if (!text) return tr.delete(from, to);
  return tr.replaceWith(from, to, tr.doc.type.schema.text(text, tr.doc.resolve(from).nodeAfter.marks));
}

export function replaceOne(state, text) {
  const { matches, active } = findKey.getState(state);
  const match = matches[active];
  if (!match) return null;
  // continue after the new text, it can contain the query
  return closeHistory(put(state.tr, match, text)).setMeta(findKey, { at: match.from + text.length });
}

export function replaceAll(state, text) {
  const { query, matchCase } = findKey.getState(state);
  const { matches } = findMatches(state.doc, query, matchCase, Infinity); // also the ones over the limit
  if (!matches.length) return null;
  const { tr } = state;
  for (const match of matches.reverse()) put(tr, match, text);
  return closeHistory(tr);
}

export function countLabel({ query, matches, capped, active }) {
  if (!query) return "";
  if (!matches.length) return "No results";
  return capped ? `${MAX_MATCHES}+` : `${active + 1} of ${matches.length}`;
}

// The selected text when it is good for a search, one line and not too long
export function selectedText({ doc, selection: { from, to } }) {
  const text = doc.textBetween(from, to, "\n", "\n");
  return text.length <= 100 && !text.includes("\n") ? text : "";
}

export function setUpFind({ getEditor }) {
  const box = $("find");
  let replacing = false;

  // The editor, only when it is alive and has the plugin
  function ready() {
    const editor = getEditor();
    return editor && !editor.isDestroyed && findKey.getState(editor.state) ? editor : null;
  }

  function send(tr, scroll = true) {
    const editor = ready();
    if (!editor || !tr) return;
    editor.view.dispatch(tr);
    paint();
    if (scroll) editor.view.dom.querySelector(".found.now")?.scrollIntoView({ block: "center" });
  }

  function search(at, scroll) {
    const editor = ready();
    if (editor) send(searchFor(editor.state, { query: $("find-text").value, matchCase: $("find-case").checked, at }), scroll);
  }

  function move(step) {
    const editor = ready();
    if (editor) send(moveBy(editor.state, step));
  }

  function replace(make) {
    const editor = ready();
    if (editor?.isEditable) send(make(editor.state, $("replace-text").value));
  }

  function open(withReplace = false) {
    const editor = ready();
    if (!editor) return;
    const inside = !box.hidden && box.contains(document.activeElement);
    const text = inside ? "" : selectedText(editor.state); // do not replace what someone is typing in the box
    if (text) $("find-text").value = text;
    replacing = Boolean(withReplace);
    box.hidden = false;
    search(inside ? undefined : editor.state.selection.from);
    $("find-text").focus();
    $("find-text").select();
  }

  function close() {
    if (box.hidden) return;
    const inside = box.contains(document.activeElement);
    box.hidden = true;
    const editor = ready();
    if (!editor) return;
    send(searchFor(editor.state, { query: "", matchCase: false }), false);
    if (inside) editor.view.focus();
  }

  function paint() {
    const editor = ready();
    if (box.hidden || !editor) return;
    const found = findKey.getState(editor.state);
    // another version or another document was loaded while the box was open
    if (found.query !== $("find-text").value || found.matchCase !== $("find-case").checked) return search(undefined, false);
    $("replace-row").hidden = !(replacing && editor.isEditable);
    const label = countLabel(found);
    if ($("find-count").textContent !== label) $("find-count").textContent = label; // a screen reader reads each change once
  }

  $("find-text").oninput = () => search();
  $("find-case").onchange = () => search();
  $("find-next").onclick = () => move(1);
  $("find-previous").onclick = () => move(-1);
  $("replace-one").onclick = () => replace(replaceOne);
  $("replace-all").onclick = () => replace(replaceAll);
  $("find-close").onclick = close;

  box.onkeydown = (event) => {
    if (event.isComposing) return;
    const typing = event.target === $("find-text") || event.target === $("replace-text");
    if (event.key === "Escape") close();
    else if (event.key === "Enter" && typing) move(event.shiftKey ? -1 : 1);
    else return;
    event.preventDefault();
  };

  // Capture, so the editor does not use the same keys first
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      const withReplace = key === "h" && event.ctrlKey;
      if (key !== "f" && !withReplace) return;
      if (!getEditor() || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      open(withReplace);
    },
    true
  );

  return { open, close, paint };
}
