// The tabs over the document: File, Home, Insert, Review and View, plus Table and Picture when one is selected.
import { $ } from "./dom.js";

export function setUpTabs() {
  const tabs = [...document.querySelectorAll("#tabs [role=tab]")];
  const nameOf = (tab) => tab.id.slice("tab-".length);
  const usable = () => tabs.filter((tab) => !tab.hidden);
  let active = null;

  function show(name) {
    active = name;
    for (const tab of tabs) {
      const chosen = nameOf(tab) === name;
      tab.setAttribute("aria-selected", chosen);
      tab.tabIndex = chosen ? 0 : -1;
      $("panel-" + nameOf(tab)).hidden = !chosen;
    }
  }

  for (const tab of tabs) {
    tab.addEventListener("mousedown", (event) => event.preventDefault()); // keeps the text selection
    tab.onclick = () => show(nameOf(tab));
  }
  $("tabs").onkeydown = (event) => {
    const list = usable();
    const now = list.indexOf(event.target);
    const next = { ArrowRight: now + 1, ArrowLeft: now - 1 + list.length, Home: 0, End: list.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const tab = list[next % list.length];
    show(nameOf(tab));
    tab.focus();
  };

  function context(name) {
    for (const special of ["table", "picture"]) $("tab-" + special).hidden = special !== name;
    if (active && $("tab-" + active).hidden) show("home");
  }

  return {
    show,
    context, // "table", "picture" or nothing
    // a person who can only view does not find tabs that they cannot use
    open(canEdit, isOwner) {
      for (const node of document.querySelectorAll(".bar [data-for]")) node.hidden = !(node.dataset.for === "owner" ? isOwner : canEdit);
      context(null);
      show(canEdit ? "home" : "file");
    },
  };
}
