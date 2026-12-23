// Comments live next to the document, not inside it. They are plain text.
import { $, element } from "./dom.js";

export function setUpComments({ api, attempt, getCurrent, formatTime }) {
  let quote = "";
  let shown = "";
  let openedIn = null;

  function setQuote(text) {
    quote = text;
    $("comment-quote").hidden = !text;
    $("comment-quote").textContent = text;
  }

  function item(comment) {
    const node = element("li");
    const about = element("p", comment.name, "who");
    about.append(element("span", formatTime(comment.created_at), "hint"));
    node.append(about);
    if (comment.quote) node.append(element("blockquote", comment.quote));
    node.append(element("p", comment.text, "text"));
    if (!comment.resolved_by && getCurrent().role !== "viewer") {
      const button = element("button", "Resolve", "small");
      button.setAttribute("aria-label", `Resolve the comment of ${comment.name}: ${comment.text.slice(0, 60)}`);
      button.onclick = () => change(`/${comment.id}/resolve`);
      node.append(button);
    }
    return node;
  }

  async function load() {
    const open = getCurrent();
    const all = await api("GET", `/documents/${open.id}/comments`);
    if (getCurrent() !== open) return;
    const resolved = all.filter((comment) => comment.resolved_by);
    shown = [all.length, resolved.length].join();
    $("comments").replaceChildren(...all.filter((comment) => !comment.resolved_by).map(item));
    $("comments-empty").hidden = all.length > resolved.length;
    $("resolved").replaceChildren(...resolved.map(item));
    $("resolved-count").textContent = `Resolved (${resolved.length})`;
    $("resolved-box").hidden = !resolved.length;
  }

  function change(path, body) {
    const { id } = getCurrent();
    return attempt(async () => {
      await api("POST", `/documents/${id}/comments${path}`, body);
      await load();
      return true;
    });
  }

  // the quote is what is selected when the person starts to write the comment
  $("comment-text").onfocus = () => {
    const { doc, selection } = getCurrent().editor.state;
    const selected = doc.textBetween(selection.from, selection.to, " ", " ").trim();
    if (!$("comment-text").value) setQuote(selected.slice(0, 200));
  };
  $("comment-form").onsubmit = async (event) => {
    event.preventDefault();
    if (await change("", { text: $("comment-text").value, quote })) {
      $("comment-text").value = "";
      setQuote("");
    }
  };

  return {
    open() {
      $("comment-form").hidden = getCurrent().role === "viewer";
      const { id } = getCurrent();
      // the same document opens again when the role changes, and a comment can be half written
      if (id !== openedIn) {
        $("comment-text").value = "";
        setQuote("");
      }
      openedIn = id;
      return load();
    },
    // the page asks every few seconds how many there are
    refresh: (counts) => counts.join() !== shown && load(),
  };
}
