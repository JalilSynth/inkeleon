// Older versions: see them, and bring one back as a new version.
import { Editor } from "@tiptap/core";
import { $, element } from "./dom.js";
import { PARSE, extensions } from "./formats.js";

export function setUpHistory({ api, attempt, getCurrent, reopen, formatTime }) {
  let viewer = null;
  let chosen = null;

  async function preview(entry, button) {
    const { content } = await api("GET", `/documents/${getCurrent().id}/history/${entry.id}`);
    viewer?.destroy();
    viewer = new Editor({
      element: $("history-text"), extensions: extensions(getCurrent().images.load), injectCSS: false, content, parseOptions: PARSE, editable: false,
    });
    chosen = entry;
    for (const other of $("history-list").children) other.setAttribute("aria-pressed", other === button);
    $("history-restore").hidden = entry.current || getCurrent().role === "viewer";
  }

  async function open() {
    const { id, saver } = getCurrent();
    await saver.flush();
    const entries = await api("GET", `/documents/${id}/history`);
    $("history-empty").hidden = entries.length > 0;
    $("history-text").hidden = !entries.length;
    $("history-list").replaceChildren(
      ...entries.map((entry) => {
        const button = element("button", formatTime(entry.saved_at));
        button.type = "button";
        button.append(element("span", entry.saved_by_name + (entry.current ? ", current version" : ""), "hint"));
        button.onclick = () => attempt(() => preview(entry, button));
        return button;
      })
    );
    $("history-restore").hidden = true;
    $("history").showModal();
    if (entries.length) await preview(entries[0], $("history-list").firstChild);
  }

  $("history").onclose = () => {
    viewer?.destroy();
    viewer = chosen = null;
  };
  $("history-close").onclick = () => $("history").close();
  $("history-restore").onclick = () => {
    const { id, saver } = getCurrent();
    const entry = chosen;
    $("history").close();
    attempt(async () => {
      if (!(await saver.flush())) throw new Error("Your last changes are not saved yet. Solve that first, then restore.");
      await api("POST", `/documents/${id}/history/${entry.id}/restore`, { version: saver.version() });
      await reopen();
    });
  };
  return { open };
}
