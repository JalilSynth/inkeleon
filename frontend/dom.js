export const $ = (id) => document.getElementById(id);

export function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text; // textContent, so names and titles can never run as HTML
  if (className) node.className = className;
  return node;
}

// The cross and the escape key close every dialog, so its answer starts empty
export function openDialog(id) {
  const dialog = $(id);
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => (dialog.onclose = () => resolve(dialog.returnValue)));
}
