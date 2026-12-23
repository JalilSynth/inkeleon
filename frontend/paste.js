// Text copied from Word and Google Docs hides its formatting in styles. This turns it into plain tags,
// because the page forbids inline styles, and leaves out everything that the editor does not know.

function styles(node) {
  const pairs = (node.getAttribute("style") || "").toLowerCase().split(";").map((part) => part.split(":"));
  return Object.fromEntries(pairs.filter((pair) => pair.length > 1).map(([name, ...value]) => [name.trim(), value.join(":").trim()]));
}

function wrapContent(node, tag) {
  const wrapper = node.ownerDocument.createElement(tag);
  wrapper.append(...node.childNodes);
  node.append(wrapper);
}

// Word writes a list as loose paragraphs with the bullet as text
function rebuildLists(body) {
  let open = []; // lists that are open, one for each level
  let previous = null;
  for (const item of [...body.querySelectorAll("p[style*='mso-list']")]) {
    const level = Number(styles(item)["mso-list"].match(/level(\d+)/)?.[1] || 1);
    const marker = [...item.querySelectorAll("span")].find((node) => styles(node)["mso-list"] === "ignore");
    const tag = /^\W*(\d+|[a-z]{1,4})[.)]/i.test(marker?.textContent || "") ? "ol" : "ul";
    marker?.remove();
    if (previous === null || previous !== item.previousElementSibling) open = [];
    open.length = Math.min(open.length, level);
    if (open.length < level || open.at(-1).localName !== tag) {
      if (open.length === level) open.pop();
      const list = body.ownerDocument.createElement(tag);
      const parent = open.at(-1)?.lastElementChild;
      parent ? parent.append(list) : item.before(list);
      open.push(list);
    }
    const entry = body.ownerDocument.createElement("li");
    open.at(-1).append(entry);
    previous = open[0];
    entry.append(item);
  }
}

// Bold, links and lists stay, the look comes from this document
export function withoutLook(html) {
  const { body } = new DOMParser().parseFromString(cleanPasted(html).html, "text/html");
  for (const node of body.querySelectorAll("*")) {
    for (const name of ["font", "size", "color", "highlight", "align", "indent", "line"]) delete node.dataset[name];
  }
  return body.innerHTML;
}

export function cleanPasted(html) {
  const { body } = new DOMParser().parseFromString(html, "text/html");
  const images = body.querySelectorAll("img:not([data-image])");
  images.forEach((image) => image.remove());
  rebuildLists(body);
  for (const node of body.querySelectorAll("[style]")) {
    const style = styles(node);
    const bold = style["font-weight"];
    if (node.localName === "b" && bold === "normal") {
      node.replaceWith(...node.childNodes); // Google Docs wraps the whole text in this
      continue;
    }
    if (node.localName === "span") {
      if (bold === "bold" || Number(bold) >= 600) wrapContent(node, "strong");
      if (style["font-style"] === "italic") wrapContent(node, "em");
      const line = style["text-decoration"] || style["text-decoration-line"] || "";
      if (line.includes("underline") && !node.closest("a")) wrapContent(node, "u");
      if (line.includes("line-through")) wrapContent(node, "s");
    }
    if (["center", "right", "justify"].includes(style["text-align"])) node.dataset.align = style["text-align"];
    node.removeAttribute("style");
  }
  return { html: body.innerHTML, images: images.length };
}
