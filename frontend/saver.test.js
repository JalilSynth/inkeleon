import assert from "node:assert/strict";
import { test } from "node:test";
import { createSaver } from "./saver.js";

function setup(send) {
  const states = [];
  const page = { text: "" };
  const saver = createSaver({ version: 1, read: () => page.text, send, onState: (s) => states.push(s), delay: 100000 });
  const type = (text) => {
    page.text = text;
    saver.changed();
  };
  return { saver, states, type };
}

test("typing during a save sends a second save with the new version", async () => {
  const sent = [];
  const { saver, type } = setup(async (content, version) => {
    sent.push([content, version]);
    if (sent.length === 1) type("ab");
    return { version: version + 1 };
  });
  type("a");
  const [first, second] = await Promise.all([saver.flush(), saver.flush()]);
  assert.deepEqual(sent, [["a", 1], ["ab", 2]]);
  assert.ok(first && second);
  assert.equal(saver.version(), 3);
  assert.equal(saver.isPending(), false);
});

test("a conflict stops autosave and keeps the changes pending", async () => {
  let calls = 0;
  const { saver, states, type } = setup(async () => {
    calls += 1;
    throw Object.assign(new Error("newer version"), { status: 409 });
  });
  type("mine");
  assert.equal(await saver.flush(), false);
  type("mine again");
  assert.equal(await saver.flush(), false);
  assert.equal(calls, 1);
  assert.equal(states.at(-1), "blocked");
  assert.equal(saver.isPending(), true);
  saver.stop();
  assert.equal(await saver.flush(), true); // nothing holds the page once the person has chosen
});

test("a lost answer is retried with the same text before the newer one", async () => {
  // the server keeps the first save, but its answer never arrives
  const server = { text: "", version: 1, lose: true };
  const { saver, type } = setup(async (content, version) => {
    if (version === server.version) Object.assign(server, { text: content, version: version + 1 });
    else if (content !== server.text) throw Object.assign(new Error("conflict"), { status: 409 });
    if (server.lose) {
      server.lose = false;
      throw Object.assign(new Error("offline"), { status: 0 });
    }
    return { version: server.version };
  });
  type("hello");
  assert.equal(await saver.flush(), false);
  type("hello world");
  assert.equal(await saver.flush(), true);
  assert.equal(server.text, "hello world");
});

test("a refused text is not sent again until it changes", async () => {
  let calls = 0;
  const page = { text: "" };
  const saver = createSaver({
    version: 1, read: () => page.text, onState() {}, delay: 1, retryDelay: 1,
    send: async () => {
      calls += 1;
      throw Object.assign(new Error("too long"), { status: 422 });
    },
  });
  saver.changed();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(calls, 1);
});

test("a network failure can be retried", async () => {
  let online = false;
  const { saver, type } = setup(async (_, version) => {
    if (!online) throw Object.assign(new Error("offline"), { status: 0 });
    return { version: version + 1 };
  });
  type("text");
  assert.equal(await saver.flush(), false);
  online = true;
  assert.equal(await saver.flush(), true);
});
