// Format painter: take the look of the selected text, then select another text to give it.
// Links stay where they are, they are part of the text and not of its look. Code is not copied, it would erase them.
const SHAPE = ["align", "indent", "line"];

export function setUpPainter({ getEditor, notify, place }) {
  let look = null;

  function show(button) {
    button.setAttribute("aria-pressed", look !== null);
    document.body.classList.toggle("painting", look !== null);
  }

  function take() {
    const { selection, doc, storedMarks } = getEditor().state;
    const text = selection.empty ? null : firstText(doc, selection);
    const marks = text?.marks ?? storedMarks ?? selection.$from.marks();
    const block = selection.$from.parent;
    look = {
      marks: marks.filter((mark) => !["link", "code"].includes(mark.type.name)),
      type: ["heading", "paragraph"].includes(block.type.name) ? block.type : null,
      attrs: block.attrs,
    };
  }

  function give() {
    const editor = getEditor();
    const { state } = editor;
    const { tr } = state;
    for (const { $from, $to } of state.selection.ranges) paintRange(state, tr, $from.pos, $to.pos); // each selected cell is a range
    editor.view.dispatch(tr);
    look = null;
  }

  function paintRange(state, tr, from, to) {
    for (const type of Object.values(state.schema.marks)) if (type.name !== "link") tr.removeMark(from, to, type);
    for (const mark of look.marks) tr.addMark(from, to, mark);
    // the shape of a paragraph changes only when all its text is selected, as in Word
    state.doc.nodesBetween(from, to, (node, position) => {
      if (!node.isTextblock) return true;
      const isWhole = from <= position + 1 && to >= position + 1 + node.content.size;
      if (!look.type || !isWhole || !["heading", "paragraph"].includes(node.type.name)) return false;
      const attrs = look.type.name === "heading" ? { level: look.attrs.level } : {};
      for (const name of SHAPE) attrs[name] = look.attrs[name];
      const spot = state.doc.resolve(position);
      if (spot.parent.canReplaceWith(spot.index(), spot.index() + 1, look.type)) tr.setNodeMarkup(position, look.type, attrs);
      return false;
    });
  }

  const button = document.querySelector("[data-action=painter]");
  place.addEventListener("mouseup", () =>
    // the editor reads the selection of the browser right after this event
    setTimeout(() => {
      if (!look || !getEditor()?.isEditable || getEditor().state.selection.empty) return;
      give();
      show(button);
    }, 30),
  );
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !look) return;
    look = null;
    show(button);
  });

  return {
    // With the keyboard: press the button, select the other text, press it again
    press() {
      if (!look) {
        take();
        notify("Now select the text that should look the same. Escape cancels");
      } else {
        if (getEditor().state.selection.empty) look = null;
        else give();
        notify("");
      }
      show(button);
      getEditor().commands.focus();
    },
    forget() {
      look = null;
      show(button);
    },
  };
}

function firstText(doc, { from, to }) {
  let found = null;
  doc.nodesBetween(from, to, (node) => {
    if (node.isText) found ??= node;
    return !found;
  });
  return found;
}
