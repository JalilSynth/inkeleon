import assert from "node:assert/strict";
import { test } from "node:test";

import { combine } from "./merge.js";

const p = (text) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (letters) => [...letters].map(p);
const picture = (src, width = 100) => ({ type: "picture", attrs: { src, alt: "", width } });
const table = (...cells) => ({
  type: "table",
  content: [{ type: "tableRow", content: cells.map((c) => ({ type: "tableCell", content: [p(c)] })) }],
});

// Checks both directions, because the result must not depend on who saved first.
function check(base, saved, mine, expected) {
  assert.deepEqual(combine(base, saved, mine), expected);
  assert.deepEqual(combine(base, mine, saved), expected);
}

test("changes in different blocks are combined", () => {
  check(doc("abcde"), doc("Abcde"), doc("abcdE"), doc("AbcdE"));
  check(doc("abcde"), doc("xabcde"), doc("abcd"), doc("xabcd"));
  check(doc("abcde"), doc("abxcde"), doc("abcdye"), doc("abxcdye"));
});

test("edits of two blocks in a row are combined, their order is clear", () => {
  check(doc("abcd"), doc("aBcd"), doc("abCd"), doc("aBCd"));
  check(doc("abcd"), doc("acd"), doc("abCd"), doc("aCd"));
});

test("the same block changed by both is refused, also with the same text", () => {
  check(doc("abc"), doc("aXc"), doc("aYc"), null);
  check(doc("abc"), doc("aXc"), doc("aXc"), null);
});

test("deleting what the other person edited is refused", () => {
  check(doc("abc"), doc("ac"), doc("aBc"), null);
  check(doc("abcd"), doc("ad"), doc("abCd"), null);
});

test("two insertions at the same point are refused, also with the same text", () => {
  check(doc("ab"), doc("axb"), doc("ayb"), null);
  check(doc("ab"), doc("axb"), doc("axb"), null);
  check(doc("ab"), doc("abx"), doc("aby"), null);
});

test("an insertion at the edge of a replaced block is refused", () => {
  check(doc("abc"), doc("aBc"), doc("axbc"), null);
  check(doc("abc"), doc("aBc"), doc("abxc"), null);
  check(doc("abcd"), doc("aBxcd"), doc("abyCd"), null);
});

test("a moved block is refused", () => {
  check(doc("abcde"), doc("bcade"), doc("abcdE"), null);
  check(doc("abcde"), doc("bacde"), doc("abcdE"), null);
});

test("picture blocks are compared with their attributes", () => {
  const base = [p("a"), picture("1"), p("b"), p("c")];
  const resized = [p("a"), picture("1", 300), p("b"), p("c")];
  check(base, resized, [p("a"), picture("1"), p("b"), p("C")], [p("a"), picture("1", 300), p("b"), p("C")]);
  check(base, resized, [p("a"), picture("1", 50), p("b"), p("c")], null);
});

test("the order of the keys does not count as a change", () => {
  const swapped = { attrs: { width: 100, alt: "", src: "1" }, type: "picture" };
  check([picture("1"), p("a")], [swapped, p("a")], [picture("1"), p("b")], [picture("1"), p("b")]);
});

test("a table edited by both is refused, even in different cells", () => {
  check([p("a"), table("1", "2")], [p("a"), table("X", "2")], [p("a"), table("1", "Y")], null);
});

test("when one side did not change, the other side is returned", () => {
  check(doc("aab"), doc("aab"), doc("aaab"), doc("aaab"));
  check(doc("ab"), doc("ab"), doc("ba"), doc("ba"));
  check(doc("ab"), doc("ab"), doc("ab"), doc("ab"));
});

test("empty documents and a missing base", () => {
  check([], [], [], []);
  check([], [], doc("a"), doc("a"));
  check([], doc("a"), doc("b"), null);
  check(doc("ab"), doc("a"), doc("b"), null);
  check(undefined, doc("a"), doc("a"), null);
  check(null, doc("a"), doc("b"), null);
  assert.equal(combine(doc("a"), null, doc("b")), null);
});

test("equal blocks next to a change are refused, far from it they are fine", () => {
  check(doc("aabc"), doc("abc"), doc("aabC"), null);
  check(doc("abc"), doc("aabc"), doc("abC"), null);
  check(doc("xyxab"), doc("yxyab"), doc("xyxaB"), null);
  check(doc("a-b-c"), doc("A-b-c"), doc("a-b-C"), doc("A-b-C"));
});

test("inputs are not modified", () => {
  const inputs = [doc("abcd"), doc("Abcd"), doc("abcD")];
  const before = structuredClone(inputs);
  combine(...inputs).push(p("z"));
  assert.deepEqual(inputs, before);
});

test("long documents finish quickly", () => {
  const long = Array.from({ length: 20000 }, (_, i) => p(`line ${i}`));
  const changed = (i, text) => long.map((block, at) => (at === i ? p(text) : block));
  const started = performance.now();
  const both = combine(long, changed(5, "X"), changed(19000, "Y"));
  assert.deepEqual([both[5], both[19000], both.length], [p("X"), p("Y"), 20000]);
  // A rewrite this large is over the limit, so it is refused instead of compared.
  const rewritten = long.map((_, i) => p(`other ${i}`));
  assert.equal(combine(long, rewritten, changed(5, "X")), null);
  assert.ok(performance.now() - started < 3000);
});

// Small seeded generator (mulberry32), so a failure can be repeated.
function randomFrom(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("random edits never lose, duplicate or reorder content", () => {
  const random = randomFrom(2026);
  const pick = (n) => Math.floor(random() * n);
  let combined = 0;

  for (let round = 0; round < 20000; round++) {
    // Half of the rounds use few different texts, so equal blocks are common.
    const repeated = round % 2 === 0;
    let next = 0;
    const fresh = () => (repeated ? `r${pick(5)}` : `u${next++}`);
    const base = Array.from({ length: pick(12) }, fresh);
    const edit = () => {
      const out = [...base];
      for (let n = 1 + pick(3); n > 0; n--) {
        const at = pick(out.length + 1);
        const kind = pick(4);
        if (kind === 0) out.splice(at, 0, fresh());
        else if (kind === 1) out.splice(at, 1);
        else if (kind === 2) out.splice(at, 1, fresh());
        else out.splice(pick(out.length + 1), 0, ...out.splice(at, 1));
      }
      return out;
    };
    const saved = edit();
    const mine = edit();
    const result = combine(base.map(p), saved.map(p), mine.map(p));
    assert.deepEqual(result, combine(base.map(p), mine.map(p), saved.map(p)));
    if (!result) continue;

    const message = JSON.stringify({ round, base, saved, mine });
    const texts = result.map((block) => block.content[0].text);
    const count = (list, text) => list.filter((t) => t === text).length;
    for (const text of new Set([...base, ...saved, ...mine, ...texts])) {
      const expected = count(saved, text) + count(mine, text) - count(base, text);
      assert.equal(count(texts, text), expected, message);
    }
    if (saved.join() === base.join() || mine.join() === base.join()) continue;
    combined++;
    if (!repeated) {
      // Each side keeps its own order, except for what the other side removed.
      for (const [side, other] of [[saved, mine], [mine, saved]]) {
        const kept = side.filter((t) => !base.includes(t) || other.includes(t));
        assert.deepEqual(texts.filter((t) => side.includes(t)), kept, message);
      }
    }
  }
  assert.ok(combined > 1000, `only ${combined} real merges were checked`);
});
