import assert from "node:assert/strict";
import { test } from "node:test";
import { history, undo, undoDepth } from "@tiptap/pm/history";
import { Schema } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";

import { countText } from "./count.js";
import {
  Find, MAX_MATCHES, countLabel, findKey, findMatches, findPlugin, lower, moveBy, replaceAll, replaceOne, searchFor, selectedText, setUpFind,
} from "./find.js";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*" },
    quote: { group: "block", content: "block+" },
    text: { group: "inline" },
    hardBreak: { group: "inline", inline: true },
  },
  marks: { bold: {}, italic: {} },
});
const bold = (text) => schema.text(text, [schema.mark("bold")]);
const br = () => schema.node("hardBreak");
const p = (...parts) => schema.node("paragraph", null, parts.map((x) => (typeof x === "string" ? schema.text(x) : x)));
const doc = (...blocks) => schema.node("doc", null, blocks.map((b) => (typeof b === "string" ? p(b) : b)));

const start = (content) => EditorState.create({ doc: content, plugins: [history(), findPlugin()] });
const search = (state, query, matchCase = false, at) => state.apply(searchFor(state, { query, matchCase, at }));
const found = (content, query, matchCase) =>
  findMatches(content, query, matchCase).matches.map(({ from, to }) => content.textBetween(from, to));
const texts = (state) => {
  const all = [];
  state.doc.descendants((node) => void (node.isTextblock && all.push(node.textContent)));
  return all;
};

test("finds text across marks, with exact positions", () => {
  const content = doc(p("one he", bold("ll"), "o two"));
  assert.deepEqual(findMatches(content, "hello").matches, [{ from: 5, to: 10 }]);
});

test("a match never crosses blocks or line breaks", () => {
  assert.deepEqual(found(doc("ab", "cd"), "bc"), []);
  assert.deepEqual(found(doc(p("ab", br(), "cd")), "bc"), []);
  assert.deepEqual(findMatches(doc(p("ab", br(), "cd")), "cd").matches, [{ from: 4, to: 6 }]);
  assert.deepEqual(found(doc(schema.node("quote", null, [p("deep")]), "deep"), "deep"), ["deep", "deep"]);
});

test("special characters are literal", () => {
  assert.deepEqual(found(doc("a.b axb (c)* \\d 5 $&"), "a.b"), ["a.b"]);
  for (const query of ["(c)*", "\\d", "$&", "("]) assert.deepEqual(found(doc("a.b (c)* \\d 5 $&"), query), [query]);
  let state = search(start(doc("cost")), "cost");
  state = state.apply(replaceAll(state, "$& $1"));
  assert.deepEqual(texts(state), ["$& $1"]);
});

test("case is ignored unless it is asked for", () => {
  assert.deepEqual(found(doc("Word word WORD ÁRBOL"), "word"), ["Word", "word", "WORD"]);
  assert.deepEqual(found(doc("Word word WORD"), "word", true), ["word"]);
  assert.deepEqual(found(doc("ÁRBOL"), "árbol"), ["ÁRBOL"]);
});

test("letters whose lower case has another length keep the positions", () => {
  assert.deepEqual(found(doc("İİ İstanbul end"), "istanbul"), ["İstanbul"]);
  assert.deepEqual(found(doc("İİ İstanbul end"), "END"), ["end"]);
  assert.deepEqual(found(doc("ΟΔΟΣ x"), "Σ"), ["Σ"]);
  for (let code = 0; code <= 0x10ffff; code++) {
    const letter = String.fromCodePoint(code);
    if (lower(letter).length !== letter.length) assert.fail(`U+${code.toString(16)} changes its length`);
  }
});

test("matches do not overlap", () => {
  assert.deepEqual(findMatches(doc("aaa"), "aa").matches, [{ from: 1, to: 3 }]);
  assert.equal(findMatches(doc("aaaa"), "aa").matches.length, 2);
});

test("an empty query finds nothing and replaces nothing", () => {
  const state = search(start(doc("text")), "");
  assert.deepEqual(findKey.getState(state).matches, []);
  assert.equal(countLabel(findKey.getState(state)), "");
  assert.equal(moveBy(state, 1), null);
  assert.equal(replaceOne(state, "x"), null);
  assert.equal(replaceAll(state, "x"), null);
});

test("searching has no steps, does not reach undo, and moves around the end", () => {
  let state = start(doc("a b a b a"));
  const tr = searchFor(state, { query: "a", matchCase: false });
  assert.equal(tr.steps.length, 0);
  assert.equal(tr.getMeta("addToHistory"), false);
  state = state.apply(tr);
  const labels = [countLabel(findKey.getState(state))];
  for (const step of [1, 1, 1, -1]) {
    const move = moveBy(state, step);
    assert.equal(move.steps.length, 0);
    state = state.apply(move);
    labels.push(countLabel(findKey.getState(state)));
  }
  assert.deepEqual(labels, ["1 of 3", "2 of 3", "3 of 3", "1 of 3", "3 of 3"]);
  assert.equal(undoDepth(state), 0);
  assert.equal(countLabel(findKey.getState(search(state, "zzz"))), "No results");
});

test("matches follow the document and the marks use classes only", () => {
  let state = search(start(doc("cat dog cat")), "cat", false, 5);
  assert.equal(findKey.getState(state).active, 1);
  state = state.apply(state.tr.insertText("cat ", 1));
  const value = findKey.getState(state);
  assert.deepEqual([value.matches.length, value.active], [3, 2]);
  assert.deepEqual(value.marks.find().map((mark) => mark.type.attrs), [{ class: "found" }, { class: "found" }, { class: "found now" }]);
});

test("replace one goes to the next, even when the new text contains the query", () => {
  let state = search(start(doc("a b a")), "a");
  state = state.apply(replaceOne(state, "aa"));
  assert.deepEqual(texts(state), ["aa b a"]);
  assert.equal(countLabel(findKey.getState(state)), "3 of 3");
  state = state.apply(replaceOne(state, ""));
  assert.deepEqual(texts(state), ["aa b "]);
});

test("replace all is one undo, keeps marks and does not loop", () => {
  const content = doc(p("x cat ", bold("cat")), "Cat");
  let state = start(content);
  state = state.apply(state.tr.insertText("cat ", 1));
  const typed = state.doc;
  state = search(state, "cat");
  const tr = replaceAll(state, "cat cat");
  assert.equal(tr.steps.length, 4);
  state = state.apply(tr);
  assert.deepEqual(texts(state), ["cat cat x cat cat cat cat", "cat cat"]);
  assert.ok(state.doc.firstChild.lastChild.eq(bold("cat cat")));
  assert.equal(undoDepth(state), 2);
  undo(state, (back) => (state = state.apply(back)));
  assert.ok(state.doc.eq(typed));
  state = state.apply(replaceAll(state, ""));
  assert.deepEqual(texts(state), [" x  ", ""]);
});

test("the list of matches has a limit, replace all does not", () => {
  const content = doc("a".repeat(MAX_MATCHES), "a a");
  let state = search(start(content), "a");
  const value = findKey.getState(state);
  assert.deepEqual([value.matches.length, value.capped, countLabel(value)], [MAX_MATCHES, true, "1000+"]);
  assert.equal(findMatches(doc("a".repeat(MAX_MATCHES)), "a").capped, false);
  state = state.apply(replaceAll(state, "b"));
  assert.deepEqual(texts(state), ["b".repeat(MAX_MATCHES), "b b"]);
});

test("only a short selection of one line goes to the box", () => {
  const select = (content, from, to) => {
    const state = start(content);
    return selectedText(state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to))));
  };
  assert.equal(select(doc(p("he", bold("llo"))), 1, 6), "hello");
  assert.equal(select(doc("ab", "cd"), 1, 6), "");
  assert.equal(select(doc(p("ab", br(), "cd")), 1, 6), "");
  assert.equal(select(doc("a".repeat(101)), 1, 102), "");
});

// A very small page, enough to check how the box is connected
function fakePage(t) {
  const ids = ["find", "find-text", "replace-text", "find-case", "find-count", "find-next", "find-previous", "replace-one", "replace-all", "find-close", "replace-row"];
  const page = {
    dialog: null,
    keys: [],
    activeElement: null,
    getElementById: (id) => page.items[id],
    querySelector: () => page.dialog,
    addEventListener: (_, listener) => page.keys.push(listener),
  };
  page.items = Object.fromEntries(
    ids.map((id) => [id, { id, value: "", checked: false, textContent: "", hidden: id === "find", focus() { page.activeElement = this; }, select() {}, contains: (item) => item !== null }])
  );
  page.press = (key, more = {}) => {
    const event = { key, prevented: false, preventDefault() { this.prevented = true; }, ...more };
    if (event.target) page.items.find.onkeydown(event);
    else page.keys.forEach((listener) => listener(event));
    return event.prevented;
  };
  globalThis.document = page;
  t.after(() => delete globalThis.document);
  return page;
}

function fakeEditor(content, onDispatch = () => {}) {
  const editor = { state: start(content), isEditable: true, isDestroyed: false, focused: 0 };
  editor.view = {
    dom: { querySelector: () => null },
    focus: () => editor.focused++,
    dispatch: (tr) => { editor.state = editor.state.apply(tr); onDispatch(); },
  };
  return editor;
}

test("the box opens with the keys, moves, replaces and closes", (t) => {
  const page = fakePage(t);
  const { items, press } = page;
  let editor;
  let find;
  find = setUpFind({ getEditor: () => editor });
  assert.equal(press("f", { ctrlKey: true }), false); // no document, the browser keeps its own search
  find.open();
  find.close();
  find.paint();
  assert.equal(items.find.hidden, true);

  editor = fakeEditor(doc("a b a"), () => find.paint());
  page.dialog = {};
  assert.equal(press("f", { ctrlKey: true }), false);
  page.dialog = null;
  assert.equal(press("f", { metaKey: true }), true);
  assert.deepEqual([items.find.hidden, items["replace-row"].hidden], [false, true]);
  assert.equal(page.activeElement, items["find-text"]);
  items["find-text"].value = "a";
  items["find-text"].oninput();
  assert.equal(items["find-count"].textContent, "1 of 2");
  press("Enter", { target: items["find-text"] });
  assert.equal(items["find-count"].textContent, "2 of 2");
  press("Enter", { target: items["find-text"], shiftKey: true });
  assert.equal(items["find-count"].textContent, "1 of 2");

  assert.equal(press("H", { ctrlKey: true }), true);
  assert.equal(items["replace-row"].hidden, false);
  items["replace-text"].value = "c";
  editor.isEditable = false;
  items["replace-all"].onclick();
  find.paint();
  assert.deepEqual([texts(editor.state), items["replace-row"].hidden], [["a b a"], true]);
  editor.isEditable = true;
  items["replace-all"].onclick();
  assert.deepEqual([texts(editor.state), items["find-count"].textContent], [["c b c"], "No results"]);

  // another document while the box is open
  editor = fakeEditor(doc("a"), () => find.paint());
  find.paint();
  assert.equal(items["find-count"].textContent, "1 of 1");
  press("Escape", { target: items["find-text"] });
  assert.deepEqual([items.find.hidden, editor.focused, findKey.getState(editor.state).matches], [true, 1, []]);

  find.open();
  editor.isDestroyed = true;
  find.close();
  assert.equal(items.find.hidden, true);
});

test("Find is an extension with one plugin", () => {
  assert.equal(Find.name, "find");
  assert.equal(Find.config.addProseMirrorPlugins().length, 1);
});

test("counts words and characters", () => {
  assert.deepEqual(countText(doc(p())), { words: 0, characters: 0 });
  assert.deepEqual(countText(doc("Canción número uno", "niño")), { words: 4, characters: 22 });
  assert.deepEqual(countText(doc("one", "two")), { words: 2, characters: 6 });
  assert.deepEqual(countText(doc(p("he", bold("llo"), br(), "you"))), { words: 2, characters: 8 });
  assert.deepEqual(countText(doc("e\u0301 👨‍👩‍👧")), { words: 1, characters: 3 });
  assert.deepEqual(countText(doc(schema.node("quote", null, [p("a b")]))), { words: 2, characters: 3 });
});

test("counts only the selection", () => {
  const content = doc("hello world", "again");
  assert.deepEqual(countText(content, 7, 17), { words: 2, characters: 8 });
  assert.deepEqual(countText(content, 3, 3), { words: 0, characters: 0 });
});

test("a long document is quick", (t) => {
  const line = "Canción “número” uno, dos y tres. ".repeat(6); // the quotes avoid the fast path
  const content = doc(...Array(1000).fill(line));
  const time = (name, work) => {
    const before = performance.now();
    const result = work();
    t.diagnostic(`${name} ${Math.round(performance.now() - before)} ms, ${content.textContent.length} characters`);
    assert.ok(performance.now() - before < 3000, name);
    return result;
  };
  assert.equal(time("count", () => countText(content)).words, 36000);
  let state = time("search", () => search(start(content), "o"));
  state = time("replace all", () => state.apply(replaceAll(state, "0")));
  assert.ok(!state.doc.textContent.includes("o"));
});
