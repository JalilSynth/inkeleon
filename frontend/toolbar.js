// The tools of the tabs that change the text, the selected table or the selected image.
import { withoutLook } from "./paste.js";
import { isInTable, selectedRect } from "@tiptap/pm/tables";
import { $, openDialog } from "./dom.js";
import { setUpPainter } from "./painter.js";
import { editFormula } from "./formula.js";
import { MAX_INDENT, SIZES, isSafeLink, sizeOf, sizeOfSelection } from "./formats.js";

const MAX_COLUMNS = 12;
const MAX_ROWS = 200;
const ALIGNMENTS = ["left", "center", "right", "justify"];

export function setUpToolbar({ getEditor, notify, addImage, tabs }) {
  const chain = () => getEditor().chain().focus();
  const inList = () => getEditor().isActive("listItem");
  const setBlock = (name, value) => chain().setBlock(name, value).run();
  const indent = (step) =>
    setBlock("indent", (now) => {
      const next = Math.min(MAX_INDENT, Math.max(0, Number(now) + step));
      return next ? String(next) : null;
    });

  const painter = setUpPainter({ getEditor, notify, place: $("editor") });
  const actions = {
    paste: () => paste(),
    cut: () => copy("cut"),
    copy: () => copy("copy"),
    undo: () => chain().undo().run(),
    redo: () => chain().redo().run(),
    bold: () => chain().toggleBold().run(),
    italic: () => chain().toggleItalic().run(),
    underline: () => chain().toggleUnderline().run(),
    strike: () => chain().toggleStrike().run(),
    superscript: () => chain().toggleMark("superscript").run(),
    subscript: () => chain().toggleMark("subscript").run(),
    formula: () => editFormula(getEditor()),
    blockquote: () => chain().toggleBlockquote().run(),
    codeBlock: () => chain().toggleCodeBlock().run(),
    painter: () => painter.press(),
    pageBreak: () => chain().setPageBreak().run(),
    horizontalRule: () => chain().setHorizontalRule().run(),
    bulletList: () => chain().toggleBulletList().run(),
    orderedList: () => chain().toggleOrderedList().run(),
    indent: () => (inList() ? chain().sinkListItem("listItem").run() : indent(1)),
    outdent: () => (inList() ? chain().liftListItem("listItem").run() : indent(-1)),
    clear: () => chain().unsetAllMarks().setParagraph().setBlock("align", null).setBlock("indent", null).setBlock("line", null).run(),
    link: editLink,
    image: () => $("image-input").click(),
    table() {
      if (getEditor().isActive("table")) return notify("The cursor is already inside a table");
      chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
      tabs.show("table");
    },
    grow: () => resize((now) => SIZES.find((size) => size > now) || SIZES.at(-1)),
    shrink: () => resize((now) => SIZES.findLast((size) => size < now) || SIZES[0]),
    "style-0": () => chain().setParagraph().run(),
  };
  for (const level of [1, 2, 3]) actions["style-" + level] = () => chain().setHeading({ level }).run();
  for (const name of ALIGNMENTS) actions["align-" + name] = () => setBlock("align", name === "left" ? null : name);

  // the same as the keys, so the text keeps its formatting
  function copy(kind) {
    getEditor().view.focus();
    document.execCommand(kind);
  }

  // Everything goes through the same cleaning as Ctrl+V
  async function paste(kind = "source") {
    const editor = getEditor();
    editor.view.focus();
    try {
      const [item] = await navigator.clipboard.read();
      const read = async (type) => (item.types.includes(type) ? item.getType(type) : null);
      const picture = await read("image/png");
      const html = await (await read("text/html"))?.text();
      const text = await (await read("text/plain"))?.text();
      if (getEditor() !== editor) return;
      if (kind === "picture" && !picture) return notify("There is no picture to paste");
      if (picture && (kind === "picture" || (!html && !text))) return addImage(new File([picture], "image.png", { type: picture.type }));
      if (html && kind !== "text") return editor.view.pasteHTML(kind === "merge" ? withoutLook(html) : html);
      const plain = text ?? new DOMParser().parseFromString(html || "", "text/html").body.textContent;
      if (plain) editor.view.pasteText(plain);
    } catch {
      // the person said no, or the browser cannot
      notify("The browser did not allow it. Press Ctrl+V to paste, or Ctrl+Shift+V for text only");
    }
  }

  async function editLink() {
    const editor = getEditor();
    const current = editor.getAttributes("link").href;
    if (editor.state.selection.empty && !current) return notify("Select the text of the link first");
    $("prompt-label").textContent = "Address of the link";
    $("prompt-hint").textContent = "For example https://example.com or name@example.com";
    $("prompt-text").value = current || "";
    $("prompt-remove").hidden = !current;
    const answer = await openDialog("prompt");
    let address = $("prompt-text").value.trim();
    const change = chain().extendMarkRange("link");
    if (answer === "remove") return change.unsetLink().run();
    if (answer !== "yes" || !address) return;
    if (/^[^\s@/:]+@[^\s@/:]+$/.test(address)) address = "mailto:" + address;
    else if (!/^[a-z][a-z0-9+.-]*:/i.test(address)) address = "https://" + address;
    if (!isSafeLink(address)) return notify("Links can start with https://, http:// or mailto:");
    change.setLink({ href: address }).run();
  }

  async function editDescription() {
    $("prompt-label").textContent = "What does the image show?";
    $("prompt-hint").textContent = "Screen readers read this text to people who cannot see the image.";
    $("prompt-text").value = getEditor().state.selection.node.attrs.alt;
    $("prompt-remove").hidden = true;
    if ((await openDialog("prompt")) === "yes") chain().updateAttributes("picture", { alt: $("prompt-text").value.trim() }).run();
  }

  // Font size: a number that can be typed, chosen, or moved one step

  const setSize = (size) => chain().setLook({ size: String(size) }).run();
  const resize = (step) => chain().setLook((marks, block) => ({ size: String(step(sizeOf(marks, block))) })).run();
  const paintSize = () => ($("size").value = sizeOfSelection(getEditor().state) ?? "");

  $("size").onfocus = () => $("size").select();
  $("size").onblur = () => getEditor() && paintSize();
  $("size").onkeydown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      getEditor().commands.focus();
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    const typed = $("size").value.trim();
    if (!/^[0-9]+$/.test(typed) || typed < SIZES[0] || typed > SIZES.at(-1)) {
      notify(`The font size is a whole number from ${SIZES[0]} to ${SIZES.at(-1)}`);
      return $("size").select();
    }
    notify("");
    setSize(Number(typed));
  };
  for (const button of $("sizes").children) {
    button.onclick = () => {
      $("sizes").hidePopover();
      setSize(button.dataset.size);
    };
  }

  for (const button of $("paste-options").children) {
    button.onclick = () => {
      $("paste-options").hidePopover();
      paste(button.dataset.paste);
    };
  }
  for (const button of $("symbols").children) {
    button.onclick = () => {
      $("symbols").hidePopover();
      chain().insertContent({ type: "text", text: button.textContent }).run();
    };
  }

  // Selects

  $("font").onchange = ({ target }) => chain().setLook({ font: target.value || null }).run();
  $("line").onchange = ({ target }) => setBlock("line", target.value || null);

  // Buttons

  for (const button of document.querySelectorAll(".groups[role=toolbar] button, .swatches button")) {
    button.addEventListener("mousedown", (event) => event.preventDefault()); // keeps the text selection
  }
  for (const button of document.querySelectorAll("[data-action]")) {
    button.onclick = () => {
      if (button.getAttribute("aria-disabled") === "true") return;
      actions[button.dataset.action]();
      paint();
    };
  }
  for (const panel of document.querySelectorAll(".swatches")) {
    panel.ontoggle = (event) => {
      if (event.newState !== "open") return;
      const place = document.querySelector(`[popovertarget=${panel.id}]`).getBoundingClientRect();
      panel.style.top = place.bottom + 6 + "px";
      panel.style.left = Math.min(place.left, innerWidth - panel.offsetWidth - 8) + "px";
    };
  }
  // The button repeats the last color, the arrow next to it opens the palette
  const last = { color: "red", highlight: "yellow" };
  for (const kind of ["color", "highlight"]) {
    const apply = (value) => chain().setLook({ [kind]: value }).run();
    actions[kind] = () => apply(last[kind]);
    for (const button of $(kind + "s").children) {
      button.onclick = () => {
        $(kind + "s").hidePopover();
        const value = button.dataset[kind];
        if (value) {
          last[kind] = value;
          document.querySelector(`[data-action=${kind}] .stripe`).dataset[kind] = value;
        }
        apply(value || null);
      };
    }
  }
  for (const button of document.querySelectorAll("[data-tool]")) {
    button.onclick = () => {
      const { map } = selectedRect(getEditor().state);
      if (button.dataset.tool.startsWith("addRow") && map.height >= MAX_ROWS) return notify(`A table can have ${MAX_ROWS} rows`);
      if (button.dataset.tool.startsWith("addColumn") && map.width >= MAX_COLUMNS) return notify(`A table can have ${MAX_COLUMNS} columns`);
      chain()[button.dataset.tool]().run();
    };
  }
  for (const button of document.querySelectorAll("#panel-picture [data-width]")) {
    button.onclick = () => {
      chain().updateAttributes("picture", { width: button.dataset.width || null }).run();
    };
  }
  $("edit-alt").onclick = editDescription;
  $("remove-object").onclick = () => chain().deleteSelection().run();
  $("image-input").onchange = ({ target }) => {
    const [file] = target.files;
    target.value = "";
    if (file) addImage(file);
  };

  // Each bar is one stop for the Tab key, the arrow keys move inside it
  for (const bar of document.querySelectorAll(".groups[role=toolbar]")) {
    const all = [...bar.querySelectorAll("select, button, input")];
    const stop = (tool) => all.forEach((other) => (other.tabIndex = other === tool ? 0 : -1));
    stop(all[0]);
    bar.addEventListener("focusin", ({ target }) => stop(target));
    bar.addEventListener("keydown", (event) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      if (!step) return;
      const { selectionStart, selectionEnd, value } = event.target;
      const isWriting = event.target.id === "size" && selectionStart === selectionEnd && selectionStart !== (step > 0 ? value.length : 0);
      if (isWriting) return;
      event.preventDefault();
      const tools = all.filter((tool) => tool.offsetParent);
      tools[(tools.indexOf(event.target) + step + tools.length) % tools.length].focus();
    });
  }
  document.addEventListener("keydown", (event) => {
    if (!getEditor()?.isEditable) return;
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
    event.preventDefault();
    editLink();
  });

  // Show what the selection has

  function paint() {
    const editor = getEditor();
    if (!editor) return;
    const look = editor.getAttributes("look");
    const block = editor.getAttributes(editor.isActive("heading") ? "heading" : "paragraph");
    const aligned = "align-" + (block.align || "left");
    const style = "style-" + (editor.getAttributes("heading").level ?? 0);
    for (const button of document.querySelectorAll("[data-action]")) {
      const name = button.dataset.action;
      if (name === "cut" || name === "copy") button.setAttribute("aria-disabled", editor.state.selection.empty);
      else if (name === "undo" || name === "redo") button.setAttribute("aria-disabled", !editor.can()[name]());
      else if (name.startsWith("align-")) button.setAttribute("aria-pressed", name === aligned);
      else if (name.startsWith("style-")) button.setAttribute("aria-pressed", name === style);
      else if (name !== "pageBreak" && (editor.schema.marks[name] || editor.schema.nodes[name])) button.setAttribute("aria-pressed", editor.isActive(name));
    }
    $("font").value = look.font || "";
    if (document.activeElement !== $("size")) paintSize(); // do not touch what someone is typing
    $("line").value = block.line || "";

    const node = editor.isEditable ? editor.state.selection.node : null;
    const picture = node?.type.name === "picture" ? node : null;
    tabs.context(picture ? "picture" : editor.isEditable && !node && isInTable(editor.state) ? "table" : null);
    for (const button of document.querySelectorAll("#panel-picture [data-width]")) {
      button.setAttribute("aria-pressed", (picture?.attrs.width || "") === button.dataset.width);
    }
  }
  return { paint, close: painter.forget };
}
