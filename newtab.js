// The layout is a binary split tree:
//   leaf:  { type: "leaf", id, url }
//   split: { type: "split", id, dir: "row" | "col", ratio, a, b }
// "row" puts a and b side by side, "col" stacks them.

const GAP = 10;
const MIN_PANE = 80; // px; dividers can't squeeze a panel below this
const STORAGE_KEY = "tree";

const DEFAULT_TREE = {
  type: "split", id: "s1", dir: "row", ratio: 0.548,
  a: { type: "leaf", id: "p1", url: "" },
  b: {
    type: "split", id: "s2", dir: "col", ratio: 0.53,
    a: { type: "leaf", id: "p2", url: "" },
    b: { type: "leaf", id: "p3", url: "" },
  },
};

const split = document.getElementById("split");
const paneTemplate = document.getElementById("pane-template");
const editor = document.getElementById("editor");
const editorTitle = document.getElementById("editor-title");
const urlInput = document.getElementById("url-input");
const urlError = document.getElementById("url-error");

const paneEls = new Map(); // leaf id -> <section>
const dividerEls = new Map(); // split id -> <div>

let tree = structuredClone(DEFAULT_TREE);
let editingId = null;
let maxId = null; // maximized panel, not saved

const uid = () => Math.random().toString(36).slice(2, 10);

// ---------- Storage (chrome.storage.local, with a localStorage fallback for previewing) ----------

const hasChromeStorage = !!globalThis.chrome?.storage?.local;

function isValidNode(node) {
  if (!node || typeof node.id !== "string") return false;
  if (node.type === "leaf") return typeof node.url === "string";
  return (
    node.type === "split" &&
    (node.dir === "row" || node.dir === "col") &&
    typeof node.ratio === "number" &&
    isValidNode(node.a) &&
    isValidNode(node.b)
  );
}

async function load() {
  let saved = null;
  try {
    saved = hasChromeStorage
      ? (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY]
      : JSON.parse(localStorage.getItem("split-newtab") || "null");
  } catch {}
  return isValidNode(saved) ? saved : structuredClone(DEFAULT_TREE);
}

function save() {
  if (hasChromeStorage) return chrome.storage.local.set({ [STORAGE_KEY]: tree });
  try {
    localStorage.setItem("split-newtab", JSON.stringify(tree));
  } catch {}
}

// Ask the background worker to allow framing for this tab before any iframe loads.
async function allowFraming() {
  if (!globalThis.chrome?.tabs?.getCurrent) return;
  try {
    const tab = await chrome.tabs.getCurrent();
    if (tab?.id != null) await chrome.runtime.sendMessage({ type: "allow-tab", tabId: tab.id });
  } catch (err) {
    console.warn("Split New Tab: could not enable framing", err);
  }
}

// ---------- Tree helpers ----------

function leaves(node, out = []) {
  if (node.type === "leaf") out.push(node);
  else leaves(node.a, out), leaves(node.b, out);
  return out;
}

function find(id, node = tree, parent = null) {
  if (node.id === id) return { node, parent };
  if (node.type !== "split") return null;
  return find(id, node.a, node) || find(id, node.b, node);
}

function replaceNode(id, replacement) {
  const { parent } = find(id);
  if (!parent) tree = replacement;
  else if (parent.a.id === id) parent.a = replacement;
  else parent.b = replacement;
}

function splitPane(id, dir) {
  const { node } = find(id);
  const fresh = { type: "leaf", id: uid(), url: "" };
  replaceNode(id, { type: "split", id: uid(), dir, ratio: 0.5, a: node, b: fresh });
  save();
  render();
}

function closePane(id) {
  const { node, parent } = find(id);
  if (!parent) {
    node.url = ""; // always keep at least one panel
  } else {
    replaceNode(parent.id, parent.a.id === id ? parent.b : parent.a);
  }
  save();
  render();
}

// ---------- Rendering ----------

function normalizeUrl(raw) {
  const value = raw.trim();
  if (!value) return "";
  const withScheme = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(withScheme);
    return url.hostname.includes(".") || url.hostname === "localhost" ? url.href : null;
  } catch {
    return null;
  }
}

function createPane(leaf) {
  const pane = paneTemplate.content.firstElementChild.cloneNode(true);
  pane.dataset.id = leaf.id;
  split.append(pane);
  paneEls.set(leaf.id, pane);
  return pane;
}

function render() {
  const all = leaves(tree);
  const live = new Set(all.map((l) => l.id));

  for (const [id, el] of paneEls) {
    if (!live.has(id)) {
      el.remove();
      paneEls.delete(id);
    }
  }

  if (!live.has(maxId) || all.length < 2) maxId = null;
  split.classList.toggle("has-max", !!maxId);

  all.forEach((leaf, i) => {
    const pane = paneEls.get(leaf.id) || createPane(leaf);
    const frame = pane.querySelector("iframe");
    const label = `Panel ${i + 1}`;

    const isMax = leaf.id === maxId;
    const maxBtn = pane.querySelector(".max-btn");
    pane.classList.toggle("is-max", isMax);
    maxBtn.hidden = all.length < 2;
    maxBtn.dataset.tip = isMax ? "Restore" : "Maximize";
    maxBtn.setAttribute("aria-label", maxBtn.dataset.tip);
    maxBtn.querySelector("use").setAttribute("href", isMax ? "#i-restore" : "#i-max");

    pane.setAttribute("aria-label", label);
    frame.title = label;
    pane.querySelector(".num").textContent = i + 1;
    pane.classList.toggle("is-empty", !leaf.url);
    pane.querySelector(".host").textContent = leaf.url ? new URL(leaf.url).host : "";

    // Only touch src when it changed, so other panels don't reload.
    if (leaf.url && frame.dataset.src !== leaf.url) {
      frame.dataset.src = leaf.url;
      frame.src = leaf.url;
    } else if (!leaf.url && frame.dataset.src) {
      delete frame.dataset.src;
      frame.removeAttribute("src");
    }
  });

  layout();
}

function place(el, x, y, w, h) {
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  el.style.width = `${Math.max(0, w)}px`;
  el.style.height = `${Math.max(0, h)}px`;
}

function layout() {
  const { width, height } = split.getBoundingClientRect();
  const seen = new Set();

  (function walk(node, x, y, w, h) {
    if (node.type === "leaf") {
      place(paneEls.get(node.id), x, y, w, h);
      return;
    }
    seen.add(node.id);
    node.rect = { x, y, w, h }; // used while dragging; not saved meaningfully
    const divider = dividerEls.get(node.id) || createDivider(node);
    divider.className = `divider ${node.dir}${divider.classList.contains("active") ? " active" : ""}`;
    divider.setAttribute("aria-orientation", node.dir === "row" ? "vertical" : "horizontal");

    if (node.dir === "row") {
      const aw = (w - GAP) * node.ratio;
      walk(node.a, x, y, aw, h);
      place(divider, x + aw, y, GAP, h);
      walk(node.b, x + aw + GAP, y, w - aw - GAP, h);
    } else {
      const ah = (h - GAP) * node.ratio;
      walk(node.a, x, y, w, ah);
      place(divider, x, y + ah, w, GAP);
      walk(node.b, x, y + ah + GAP, w, h - ah - GAP);
    }
  })(tree, 0, 0, width, height);

  for (const [id, el] of dividerEls) {
    if (!seen.has(id)) {
      el.remove();
      dividerEls.delete(id);
    }
  }
}

new ResizeObserver(() => layout()).observe(split);

// ---------- Dividers ----------

function clampRatio(node, ratio) {
  const size = (node.dir === "row" ? node.rect.w : node.rect.h) - GAP;
  const min = Math.min(0.5, MIN_PANE / Math.max(size, 1));
  return Math.min(1 - min, Math.max(min, ratio));
}

function createDivider(node) {
  const el = document.createElement("div");
  el.tabIndex = 0;
  el.setAttribute("role", "separator");
  el.setAttribute("aria-label", "Resize panels");
  el.dataset.id = node.id;
  split.append(el);
  dividerEls.set(node.id, el);

  const current = () => find(el.dataset.id)?.node;
  let dragging = false;

  el.addEventListener("pointerdown", (event) => {
    const n = current();
    if (!n) return;
    dragging = true;
    el.setPointerCapture(event.pointerId);
    el.classList.add("active");
    document.body.classList.add("dragging", `dragging-${n.dir}`);
  });

  el.addEventListener("pointermove", (event) => {
    const n = current();
    if (!dragging || !n) return;
    const box = split.getBoundingClientRect();
    const pos =
      n.dir === "row"
        ? event.clientX - box.left - n.rect.x
        : event.clientY - box.top - n.rect.y;
    const size = (n.dir === "row" ? n.rect.w : n.rect.h) - GAP;
    n.ratio = clampRatio(n, (pos - GAP / 2) / size);
    layout();
  });

  const end = () => {
    if (!dragging) return;
    dragging = false;
    el.classList.remove("active");
    document.body.classList.remove("dragging", "dragging-row", "dragging-col");
    save();
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);

  // Double-click evens out the two sides.
  el.addEventListener("dblclick", () => {
    const n = current();
    if (!n) return;
    n.ratio = 0.5;
    layout();
    save();
  });

  // Arrow keys nudge the divider (Shift for bigger steps).
  el.addEventListener("keydown", (event) => {
    const n = current();
    if (!n) return;
    const back = n.dir === "row" ? "ArrowLeft" : "ArrowUp";
    const fwd = n.dir === "row" ? "ArrowRight" : "ArrowDown";
    if (event.key !== back && event.key !== fwd) return;
    event.preventDefault();
    const step = event.shiftKey ? 0.05 : 0.01;
    n.ratio = clampRatio(n, n.ratio + (event.key === fwd ? step : -step));
    layout();
    save();
  });

  return el;
}

// ---------- Panel actions ----------

split.addEventListener("click", (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const id = button.closest(".pane").dataset.id;
  const leaf = find(id)?.node;
  if (!leaf) return;

  switch (button.dataset.action) {
    case "edit":
      openEditor(id);
      break;
    case "reload": {
      const frame = paneEls.get(id).querySelector("iframe");
      frame.src = "about:blank";
      requestAnimationFrame(() => (frame.src = leaf.url));
      break;
    }
    case "open":
      if (leaf.url) window.open(leaf.url, "_blank", "noopener");
      break;
    case "maximize":
      maxId = maxId === id ? null : id;
      render();
      break;
    case "split-row":
      maxId = null;
      splitPane(id, "row");
      break;
    case "split-col":
      maxId = null;
      splitPane(id, "col");
      break;
    case "close":
      closePane(id);
      break;
  }
});

// ---------- Editor dialog ----------

function openEditor(id) {
  editingId = id;
  const index = leaves(tree).findIndex((l) => l.id === id);
  editorTitle.textContent = `Panel ${index + 1}`;
  urlInput.value = find(id).node.url;
  setError(false);
  editor.showModal();
  urlInput.select();
}

function setError(show) {
  urlError.hidden = !show;
  urlInput.setAttribute("aria-invalid", String(show));
}

function commitUrl(value) {
  const hit = find(editingId);
  if (hit) {
    hit.node.url = value;
    save();
    render();
  }
  editor.close();
}

document.getElementById("save-btn").addEventListener("click", () => {
  const url = normalizeUrl(urlInput.value);
  if (url === null) return setError(true);
  commitUrl(url);
});

document.getElementById("clear-btn").addEventListener("click", () => commitUrl(""));
document.getElementById("cancel-btn").addEventListener("click", () => editor.close());

urlInput.addEventListener("input", () => setError(false));
urlInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") document.getElementById("save-btn").click();
});

// Clicking the backdrop closes the dialog.
editor.addEventListener("click", (event) => {
  if (event.target === editor) editor.close();
});

// Escape restores a maximized panel (when focus is on the hub, not inside a site).
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && maxId && !editor.open) {
    maxId = null;
    render();
  }
});

// ---------- Start ----------

(async () => {
  const [saved] = await Promise.all([load(), allowFraming()]);
  tree = saved;
  render();
})();
