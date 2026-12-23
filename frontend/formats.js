// What the editor understands. Formatting is saved as names from a fixed list, never as free styles,
// and the server accepts the same names (see ALLOWED_VALUES in app/content.py).
import { Find } from "./find.js";
import { Formula } from "./formula.js";
import { Extension, Mark, Node, createDocument } from "@tiptap/core";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";

const LOOK = {
  font: ["sans", "serif", "legible"],
  size: ["small", "large", "huge", ...Array.from({ length: 65 }, (_, index) => String(index + 8))],
  color: ["red", "orange", "gold", "brown", "green", "teal", "sky", "blue", "indigo", "purple", "pink", "gray"],
  highlight: ["yellow", "orange", "pink", "purple", "blue", "turquoise", "green", "gray"],
};
const BLOCK = { align: ["center", "right", "justify"], indent: ["1", "2", "3", "4", "5", "6"], line: ["1", "1.5", "2"] };
const WIDTHS = ["small", "medium"];
export const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72];
const NORMAL = 12;
const HEADINGS = [18, 16, 14];
const OLD_SIZES = { small: 0.85, large: 1.3, huge: 1.8 }; // older documents have names, they keep their look
export const MAX_INDENT = BLOCK.indent.length;

// attributes that are written as data-name="value" and ignore any value out of the list
function named(lists) {
  const entries = Object.entries(lists).map(([name, values]) => [
    name,
    {
      default: null,
      parseHTML: (node) => (values.includes(node.dataset[name]) ? node.dataset[name] : null),
      renderHTML: (attributes) => (attributes[name] ? { ["data-" + name]: attributes[name] } : {}),
    },
  ]);
  return Object.fromEntries(entries);
}

// One rule for each size, in proportion to the reading size of each person. Styles made here respect the rule
// of the page against inline styles.
const sheet = new CSSStyleSheet();
sheet.replaceSync(LOOK.size.slice(3).map((size) => `.tiptap [data-size="${size}"]{font-size:calc(var(--base)*${size}/${NORMAL})}`).join(""));
document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];

// The number that a person sees for a piece of text
export function sizeOf(marks, block) {
  const size = marks.find((mark) => mark.type.name === "look")?.attrs.size;
  if (Number(size)) return Number(size);
  const natural = block.type.name === "heading" ? HEADINGS[block.attrs.level - 1] : NORMAL;
  return Math.round(natural * (OLD_SIZES[size] || 1));
}

// The same for the selection, or null when it has more than one size
export function sizeOfSelection(state) {
  const { empty, $from, ranges } = state.selection;
  if (empty) return sizeOf(state.storedMarks || $from.marks(), $from.parent);
  const found = new Set();
  for (const range of ranges) {
    state.doc.nodesBetween(range.$from.pos, range.$to.pos, (node, _, parent) => {
      if (node.isText && found.size < 2) found.add(sizeOf(node.marks, parent));
      return found.size < 2;
    });
  }
  return found.size === 1 ? [...found][0] : null;
}

const Look = Mark.create({
  name: "look",
  addAttributes: () => named(LOOK),
  parseHTML: () => [
    { tag: "span", getAttrs: (node) => (Object.keys(LOOK).some((name) => name in node.dataset) ? null : false) },
  ],
  renderHTML: ({ HTMLAttributes }) => ["span", HTMLAttributes, 0],
  addCommands() {
    const type = this.type;
    return {
      // changes one part of the look and keeps the rest, null removes that part. It can be a function of the text
      setLook:
        (change) =>
        ({ tr, state }) => {
          const { empty, $from, ranges } = tr.selection;
          const next = (marks, block) => {
            const attributes = { ...type.isInSet(marks)?.attrs, ...(typeof change === "function" ? change(marks, block) : change) };
            return Object.values(attributes).some(Boolean) ? type.create(attributes) : null;
          };
          if (empty) {
            const mark = next(state.storedMarks || $from.marks(), $from.parent);
            mark ? tr.addStoredMark(mark) : tr.removeStoredMark(type);
            return true;
          }
          for (const { $from, $to } of ranges) {
            tr.doc.nodesBetween($from.pos, $to.pos, (node, position, parent) => {
              if (!node.isText) return;
              const range = [Math.max($from.pos, position), Math.min($to.pos, position + node.nodeSize)];
              const mark = next(node.marks, parent);
              mark ? tr.addMark(...range, mark) : tr.removeMark(...range, type);
            });
          }
          return true;
        },
    };
  },
});

// Superscript and subscript, a text can only be one of them
const raised = (tag, name, other, key) =>
  Mark.create({
    name,
    excludes: `${name} ${other}`,
    parseHTML: () => [{ tag }],
    renderHTML: () => [tag, 0],
    addKeyboardShortcuts() {
      return { [key]: () => this.editor.commands.toggleMark(name) };
    },
  });

const Blocks = Extension.create({
  name: "blocks",
  addGlobalAttributes: () => [{ types: ["paragraph", "heading"], attributes: named(BLOCK) }],
  addCommands: () => ({
    // the value can be a function of the current one
    setBlock:
      (name, value) =>
      ({ tr }) => {
        for (const { $from, $to } of tr.selection.ranges) {
          tr.doc.nodesBetween($from.pos, $to.pos, (node, position) => {
            if (!node.isTextblock || !(name in node.attrs)) return;
            tr.setNodeAttribute(position, name, typeof value === "function" ? value(node.attrs[name]) : value);
          });
        }
        return true;
      },
  }),
});

// The document only keeps the number of an image. The page asks for it with the token of this person.
const Picture = Node.create({
  name: "picture",
  group: "block",
  atom: true,
  draggable: true,
  addOptions: () => ({ load: null }),
  addAttributes: () => ({
    id: { default: null, parseHTML: (node) => node.dataset.image, renderHTML: ({ id }) => ({ "data-image": id }) },
    alt: { default: "" },
    ...named({ width: WIDTHS }),
  }),
  parseHTML: () => [{ tag: "img[data-image]" }],
  renderHTML: ({ HTMLAttributes }) => ["img", HTMLAttributes],
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("figure");
      dom.dataset.width = node.attrs.width || "full";
      const image = document.createElement("img");
      image.alt = node.attrs.alt;
      dom.append(image);
      this.options.load(node.attrs.id).then(
        (address) => (image.src = address),
        () => (dom.textContent = "Image not available")
      );
      return { dom };
    };
  },
});

// a cell keeps its size in columns and rows, widths and free styles are left out
const span = (name) => ({
  default: 1,
  parseHTML: (node) => Math.min(20, Math.max(1, parseInt(node.getAttribute(name)) || 1)),
});
const cell = { addAttributes: () => ({ colspan: span("colspan"), rowspan: span("rowspan") }) };

// The next text starts on a new page of the PDF
const PageBreak = Node.create({
  name: "pageBreak",
  group: "block",
  priority: 200, // before the horizontal line, which is also an hr
  parseHTML: () => [{ tag: 'hr[data-break="page"]', priority: 100 }],
  renderHTML: () => ["hr", { "data-break": "page" }],
  addCommands: () => ({
    setPageBreak: () => ({ commands }) => commands.insertContent([{ type: "pageBreak" }, { type: "paragraph" }]),
  }),
  addKeyboardShortcuts() {
    return { "Mod-Enter": () => this.editor.commands.setPageBreak() };
  },
});

export function extensions(loadImage) {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      link: {
        openOnClick: false, // a click places the cursor, as in any text
        defaultProtocol: "https",
        isAllowedUri: (address, { defaultValidate }) => defaultValidate(address) && isSafeLink(address),
      },
    }),
    Look,
    raised("sup", "superscript", "subscript", "Mod-."),
    raised("sub", "subscript", "superscript", "Mod-,"),
    Formula,
    PageBreak,
    Find,
    Blocks,
    Picture.configure({ load: loadImage }),
    Table.extend({ renderHTML: () => ["table", ["tbody", 0]] }).configure({ resizable: false }),
    TableRow,
    TableCell.extend(cell),
    TableHeader.extend(cell),
  ];
}

export const isSafeLink = (address) => /^(https?:\/\/|mailto:)/i.test(address);

export const PARSE = { preserveWhitespace: true }; // without this, reopening a document joins repeated spaces

// The editor always keeps a paragraph at the end. Adding it here means that a click does not count as a change.
export const withEnd = (html) => (/<\/p>\s*$/.test(html) ? html : html + "<p></p>");

// Put another version in the editor and forget the undo history, so undo cannot bring back text of the old one
const parse = (editor, html) => createDocument(withEnd(html), editor.schema, PARSE);

// The blocks of a saved text, as the editor understands them
export const blocksOf = (editor, html) => parse(editor, html).toJSON().content;

export function replaceContent(editor, html) {
  const { doc: before, selection, plugins } = editor.state;
  const doc = parse(editor, html);
  const [anchor, head] = [selection.anchor, selection.head].map((place) => doc.resolve(follow(before, doc, place)));
  editor.view.updateState(EditorState.create({ doc, plugins, selection: TextSelection.between(anchor, head) }));
}

// Where a place of the old text is in the new one, so the cursor stays in its words when another person changes the rest
export function follow(before, after, place) {
  const start = before.content.findDiffStart(after.content);
  if (start === null || place <= start) return place;
  const end = before.content.findDiffEnd(after.content);
  const overlap = Math.max(0, start - Math.min(end.a, end.b)); // repeated letters can be counted from both sides
  if (place >= end.a + overlap) return place + end.b - end.a;
  // between two changes: look for the same block
  const spot = before.resolve(place);
  const block = before.maybeChild(spot.index(0));
  let found = null;
  after.forEach((node, position, index) => {
    if (!block?.eq(node)) return;
    if (!found || Math.abs(index - spot.index(0)) < Math.abs(found.index - spot.index(0))) found = { position, index };
  });
  if (found) return found.position + place - spot.posAtIndex(spot.index(0), 0);
  return Math.min(place, after.content.size);
}
