// Settings shared by the new tab page and the extension's options page.
// Saved in chrome.storage.local (localStorage when previewing as a plain page), so a
// change made on one page shows on every open new tab right away.

const Settings = (() => {
  const KEY = "settings";
  const LOCAL_KEY = "split-newtab-settings";
  const hasStorage = !!globalThis.chrome?.storage?.local;

  const DEFAULTS = {
    suggestions: true, // history and bookmark suggestions in type-to-go
    peel: true, // fancy animations: the sticker-sheet peel when a panel is dragged
    hints: true, // keyboard hints under the type-to-go field
  };

  const FIELDS = [
    {
      key: "suggestions",
      title: "Suggest sites as you type",
      detail: "Matches from your history and bookmarks. They never leave this computer.",
    },
    {
      key: "peel",
      title: "Fancy animations",
      detail: "Panels peel off and bend as you drag them. Off, they move as plain tiles and new tabs keep the browser's own address bar ready for typing.",
    },
    {
      key: "hints",
      title: "Show keyboard hints",
      detail: "The shortcuts under the search and address field.",
    },
  ];

  let values = { ...DEFAULTS };
  const listeners = new Set();

  const clean = (saved) => {
    const out = { ...DEFAULTS };
    for (const key of Object.keys(DEFAULTS)) {
      if (typeof saved?.[key] === typeof DEFAULTS[key]) out[key] = saved[key];
    }
    return out;
  };

  // The peel needs the new tab moved to the extension's own address (redirect.js),
  // which runs before these settings have loaded, so it reads this copy instead.
  const PEEL_KEY = "split-newtab-peel";

  function update(next) {
    values = clean(next);
    try {
      localStorage.setItem(PEEL_KEY, String(values.peel));
    } catch {}
    for (const fn of listeners) fn(values);
  }

  async function load() {
    let saved = null;
    try {
      saved = hasStorage
        ? (await chrome.storage.local.get(KEY))[KEY]
        : JSON.parse(localStorage.getItem(LOCAL_KEY) || "null");
    } catch {}
    update(saved);
    return values;
  }

  function set(key, value) {
    update({ ...values, [key]: value });
    if (hasStorage) return chrome.storage.local.set({ [KEY]: values });
    try {
      localStorage.setItem(LOCAL_KEY, JSON.stringify(values));
    } catch {}
  }

  // Changes made on another page.
  if (hasStorage) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && KEY in changes) update(changes[KEY].newValue);
    });
  } else {
    addEventListener("storage", (event) => {
      if (event.key === LOCAL_KEY) {
        try {
          update(JSON.parse(event.newValue || "null"));
        } catch {}
      }
    });
  }

  function onChange(fn) {
    listeners.add(fn);
    fn(values);
  }

  // Builds the settings list into `root`. `onReset` puts the panels back to the start.
  function mount(root, { onReset } = {}) {
    const list = document.createElement("div");
    list.className = "settings";
    const inputs = new Map();

    for (const field of FIELDS) {
      const row = document.createElement("label");
      row.className = "setting";
      const text = document.createElement("span");
      text.className = "setting-text";
      const title = document.createElement("span");
      title.className = "setting-title";
      title.textContent = field.title;
      const detail = document.createElement("span");
      detail.className = "setting-detail";
      detail.textContent = field.detail;
      text.append(title, detail);
      const input = document.createElement("input");
      input.type = "checkbox";
      input.setAttribute("role", "switch");
      input.className = "switch";
      input.addEventListener("change", () => set(field.key, input.checked));
      inputs.set(field.key, input);
      row.append(text, input);
      list.append(row);
    }

    if (onReset) {
      const row = document.createElement("div");
      row.className = "setting";
      const text = document.createElement("span");
      text.className = "setting-text";
      const title = document.createElement("span");
      title.className = "setting-title";
      title.textContent = "Panels";
      const detail = document.createElement("span");
      detail.className = "setting-detail";
      detail.textContent = "Back to three empty panels.";
      text.append(title, detail);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "setting-button";
      button.textContent = "Reset";
      button.addEventListener("click", () => {
        onReset();
        button.textContent = "Done";
        button.disabled = true;
        setTimeout(() => {
          button.textContent = "Reset";
          button.disabled = false;
        }, 1400);
      });
      row.append(text, button);
      list.append(row);
    }

    root.replaceChildren(list);
    onChange((v) => {
      for (const [key, input] of inputs) input.checked = v[key];
    });
  }

  return { DEFAULTS, load, set, onChange, mount, get: () => values };
})();
