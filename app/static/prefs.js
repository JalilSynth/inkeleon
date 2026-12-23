// Reading comfort: choices about how the page looks. They live in this browser and never touch a document.
// This file loads in the head, before the page is painted, so a dark screen never flashes white.
(() => {
  const KEY = "comfort";
  const DEFAULTS = { theme: "system", colors: "normal", font: "document", size: "medium", spacing: "normal" };
  const root = document.documentElement;
  const systemDark = matchMedia("(prefers-color-scheme: dark)");
  let chosen = { ...DEFAULTS };
  try {
    chosen = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY)) };
  } catch {
    // storage is closed or damaged, the defaults are fine
  }

  function apply() {
    root.dataset.theme = chosen.theme === "system" ? (systemDark.matches ? "dark" : "light") : chosen.theme;
    root.dataset.colors = chosen.colors;
    root.dataset.font = chosen.font;
    root.dataset.size = chosen.size;
    root.dataset.spacing = chosen.spacing;
  }
  apply();
  systemDark.addEventListener("change", apply);

  document.addEventListener("DOMContentLoaded", () => {
    const button = document.getElementById("comfort-button");
    const panel = document.getElementById("comfort");

    const forms = document.querySelectorAll("[data-prefs]"); // the Aa panel and the View tab

    function paint() {
      for (const input of [...forms].flatMap((form) => [...form.elements])) {
        if (input.type === "radio" || input.type === "checkbox") input.checked = chosen[input.name] === input.value;
        if (input.type === "select-one") input.value = chosen[input.name];
      }
    }
    function toggle(open) {
      panel.hidden = !open;
      button.setAttribute("aria-expanded", open);
    }

    const change = ({ target }) => {
      chosen[target.name] = target.type === "checkbox" && !target.checked ? DEFAULTS[target.name] : target.value;
      apply();
      paint();
      try {
        localStorage.setItem(KEY, JSON.stringify(chosen));
      } catch {
        // the choice still works until the page is closed
      }
    };
    const reset = (event) => {
      event.preventDefault();
      chosen = { ...DEFAULTS };
      localStorage.removeItem(KEY);
      apply();
      paint();
    };
    for (const form of forms) {
      form.onchange = change;
      form.onreset = reset;
      form.onsubmit = (event) => event.preventDefault();
    }
    button.onclick = () => toggle(panel.hidden);
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || panel.hidden) return;
      toggle(false);
      button.focus();
    });
    document.addEventListener("pointerdown", (event) => {
      if (!event.target.closest(".comfort")) toggle(false);
    });
    // another tab of this browser changed the choice
    window.addEventListener("storage", (event) => {
      if (event.key !== KEY) return;
      chosen = { ...DEFAULTS, ...JSON.parse(event.newValue) };
      apply();
      paint();
    });
    paint();
  });
})();
