// Equations written in LaTeX. The document keeps only that text, KaTeX draws it in the browser of each reader.
import { Node } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { $, openDialog } from "./dom.js";

const MAX_CHARS = 1000; // the server has the same limit
// Own commands could turn a short text into a huge drawing, so they are not accepted
const DEFINES = /\\(?:global|long|[gex]?def|let|futurelet|newcommand|renewcommand|providecommand)(?![a-zA-Z])/;
const EXAMPLES = {
  Fraction: "\\frac{a}{b}",
  Root: "\\sqrt{x^2 + y^2}",
  Integral: "\\int_{0}^{\\infty} e^{-x^2} \\, dx = \\frac{\\sqrt{\\pi}}{2}",
  Sum: "\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}",
  Vector: "\\vec{F} = m \\vec{a}",
  Matrix: "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}",
};

const MAX_DRAWING_DEPTH = 70; // about nine fractions, one inside another

function depthOf(node) {
  let depth = 0;
  for (let level = [node]; level.length; level = level.flatMap((item) => [...item.children])) depth++;
  return depth;
}

let library = null;

// It is large, so the page asks for it only when there is an equation
function loadLibrary() {
  library ||= new Promise((resolve, reject) => {
    const style = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/katex/katex.min.css" });
    const script = Object.assign(document.createElement("script"), { src: "/katex/katex.min.js" });
    script.onload = () => resolve(window.katex);
    script.onerror = () => {
      library = null; // the next equation tries again
      reject(new Error("Equations cannot be drawn now. Check your connection."));
    };
    document.head.append(style, script);
  });
  return library;
}

// Draws in the place, or explains the problem and leaves the text to read
async function draw(place, latex, isBlock) {
  try {
    const katex = await loadLibrary();
    if (DEFINES.test(latex)) throw new Error("New commands like \\def or \\newcommand are not available here");
    const drawing = document.createElement("span");
    // macros is a new object each time, so one equation cannot change the next one
    katex.render(latex, drawing, { displayMode: isBlock, trust: false, strict: "ignore", maxExpand: 200, maxSize: 10, macros: {} });
    // the browser itself can fail with a very deep drawing, so it is measured before it goes to the page
    if (depthOf(drawing) > MAX_DRAWING_DEPTH) throw new Error("This equation has too many levels, one inside another");
    place.replaceChildren(drawing);
    return "";
  } catch (error) {
    place.textContent = latex;
    return error.message.replace(/^KaTeX parse error: /, "");
  }
}

export const Formula = Node.create({
  name: "formula",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => ({
    latex: { default: "", parseHTML: (node) => node.dataset.formula, renderHTML: ({ latex }) => ({ "data-formula": latex }) },
    isBlock: {
      default: false,
      parseHTML: (node) => node.dataset.display === "block",
      renderHTML: ({ isBlock }) => (isBlock ? { "data-display": "block" } : {}),
    },
  }),
  parseHTML: () => [{ tag: "span[data-formula]", priority: 100 }],
  renderHTML: ({ HTMLAttributes }) => ["span", HTMLAttributes],
  renderText: ({ node }) => (node.attrs.isBlock ? `$$${node.attrs.latex}$$` : `$${node.attrs.latex}$`),
  addNodeView() {
    return ({ node, editor, getPos }) => {
      const dom = document.createElement("span");
      dom.className = node.attrs.isBlock ? "formula block" : "formula";
      if (editor.isEditable) dom.title = "Click, or press Enter, to edit the equation";
      draw(dom, node.attrs.latex, node.attrs.isBlock).then((problem) => {
        dom.classList.toggle("wrong", Boolean(problem));
        if (problem) dom.title = problem;
      });
      dom.onclick = () => {
        if (!editor.isEditable) return;
        editor.commands.setNodeSelection(getPos());
        editFormula(editor);
      };
      return { dom };
    };
  },
  addKeyboardShortcuts() {
    return {
      Enter: () => selected(this.editor) && (editFormula(this.editor), true),
      "Alt-=": () => (editFormula(this.editor), true),
    };
  },
});

function selected(editor) {
  const { selection } = editor.state;
  return selection instanceof NodeSelection && selection.node.type.name === "formula" ? selection.node : null;
}

export async function editFormula(editor) {
  const old = selected(editor);
  const text = $("formula-text");
  let problem = "";
  let turn = 0;
  let drawn = null; // the promise of the last drawing
  const preview = () => (drawn = drawPreview());
  async function drawPreview() {
    const mine = ++turn;
    const place = document.createElement("span");
    const found = text.value.trim() ? await draw(place, text.value.trim(), $("formula-block").checked) : "Write an equation, or start with an example";
    if (mine !== turn) return; // more was typed in the meantime
    problem = found;
    // while there is a mistake the last good drawing stays, so the preview does not jump
    if (!problem || !text.value.trim()) $("formula-preview").replaceChildren(place);
    $("formula-problem").textContent = problem;
  }
  text.value = old?.attrs.latex || "";
  $("formula-block").checked = old?.attrs.isBlock || false;
  $("formula-remove").hidden = !old;
  text.oninput = $("formula-block").onchange = preview;
  $("formula-form").onsubmit = async (event) => {
    if (event.submitter?.value !== "yes") return;
    event.preventDefault();
    await drawn; // the first time, the library may still be on its way
    if (problem) text.focus(); // the text stays here to be corrected
    else $("formula").close("yes");
  };
  $("formula-examples").replaceChildren(
    ...Object.entries(EXAMPLES).map(([name, latex]) => {
      const button = document.createElement("button");
      Object.assign(button, { type: "button", textContent: name, className: "small" });
      button.onclick = () => {
        text.setRangeText(latex, text.selectionStart, text.selectionEnd, "end");
        text.focus();
        preview();
      };
      return button;
    })
  );
  loadLibrary().catch(() => {}); // a problem is explained when there is something to draw
  await preview();
  const answer = await openDialog("formula");
  if (editor.isDestroyed) return;
  const chain = editor.chain().focus();
  if (answer === "remove") chain.deleteSelection().run();
  if (answer !== "yes") return void editor.commands.focus();
  const attrs = { latex: text.value.trim().slice(0, MAX_CHARS), isBlock: $("formula-block").checked };
  chain.insertContent({ type: "formula", attrs }).run();
}
