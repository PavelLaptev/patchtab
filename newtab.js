// The layout is a binary split tree:
//   leaf:  { type: "leaf", id, url }
//   split: { type: "split", id, dir: "row" | "col", ratio, a, b }
// "row" puts a and b side by side, "col" stacks them.

const GAP = 10;
const MIN_PANE = 80; // px; dividers can't squeeze a panel below this
const STORAGE_KEY = "tree";

// Panels that come with the extension (widgets/), offered with your sites when you add
// or change a panel's site. They share the hub's origin, so keys typed in them can
// come back to type-to-go (see "hub-key").
const BUILT_INS = [
  { path: "widgets/clock.html", title: "Clock", words: "clock time", icon: "icons/clock.svg" },
  { path: "widgets/tutorial.html", title: "Tutorial", words: "tutorial", icon: "icons/patchtab/icon-32.png" },
].map((b) => ({ ...b, url: new URL(b.path, document.baseURI).href, icon: new URL(b.icon, document.baseURI).href }));
const builtIn = (url) => BUILT_INS.find((b) => b.url === url);
const TUTORIAL_URL = BUILT_INS.find((b) => b.path === "widgets/tutorial.html").url;

// A new hub: an empty panel on the left, the tutorial over another empty one.
const DEFAULT_TREE = {
  type: "split", id: "s1", dir: "row", ratio: 0.44,
  a: { type: "leaf", id: "p1", url: "" },
  b: {
    type: "split", id: "s2", dir: "col", ratio: 0.56,
    a: { type: "leaf", id: "p2", url: TUTORIAL_URL },
    b: { type: "leaf", id: "p3", url: "" },
  },
};

// The website's live demo (site/) runs this same page outside the extension and
// sets globalThis.hubDemo first: its starting layout and storage key, pictures of
// its panels for the sheet, its own suggestions, and where "go" goes. The hub also
// announces what you do as "hub:*" events on document (the tutorial follows them).
// Without hubDemo nothing changes.
const HUB_DEMO = globalThis.hubDemo || null;
const START_TREE = HUB_DEMO?.tree || DEFAULT_TREE;
const LOCAL_KEY = HUB_DEMO?.storageKey || "split-newtab";

const announce = (name, detail) => document.dispatchEvent(new CustomEvent(`hub:${name}`, { detail }));

const split = document.getElementById("split");
const paneTemplate = document.getElementById("pane-template");
const editor = document.getElementById("editor");
const editorTitle = document.getElementById("editor-title");
const urlInput = document.getElementById("url-input");
const urlError = document.getElementById("url-error");

const paneEls = new Map(); // leaf id -> <section>
const dividerEls = new Map(); // split id -> <div>

let tree = structuredClone(START_TREE);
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
      : JSON.parse(localStorage.getItem(LOCAL_KEY) || "null");
  } catch {}
  return isValidNode(saved) ? saved : structuredClone(START_TREE);
}

function save() {
  if (hasChromeStorage) return chrome.storage.local.set({ [STORAGE_KEY]: tree });
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(tree));
  } catch {}
}

// Ask the background worker to allow framing for this tab before any iframe loads.
async function allowFraming() {
  if (!globalThis.chrome?.tabs?.getCurrent) return;
  try {
    const tab = await chrome.tabs.getCurrent();
    if (tab?.id != null) await chrome.runtime.sendMessage({ type: "allow-tab", tabId: tab.id });
  } catch (err) {
    console.warn("Patchtab: could not enable framing", err);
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
  glide(); // the split panel slides over into its half, quickly
  split.classList.add("snappy");
  clearTimeout(splitPane.snap);
  splitPane.snap = setTimeout(() => split.classList.remove("snappy"), SNAP_MS + 60);
  render();
  slideOut(fresh.id, id);
  announce("split", { dir });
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
  barContentObserver.observe(pane.querySelector(".bar-more-inner"));
  barContentObserver.observe(pane);
  return pane;
}

function render() {
  if (leaving) return; // the panels' sites are out while the tab goes elsewhere
  scheduleEdgeCheck();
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
    maxBtn.classList.toggle("active", isMax);
    pane.querySelector(".grip").hidden = all.length < 2 || !!maxId;

    pane.setAttribute("aria-label", label);
    frame.title = label;
    pane.querySelector(".num").textContent = i + 1;
    pane.classList.toggle("is-empty", !leaf.url);
    // With no site the same button reads "Add site" and opens the same dialog.
    const host = pane.querySelector(".host");
    host.textContent = leaf.url ? HUB_DEMO?.label?.(leaf.url) || builtIn(leaf.url)?.title || new URL(leaf.url).host : "Add site";
    host.dataset.tip = leaf.url ? "Change site" : "Add a site";

    // Only touch src when it changed, so other panels don't reload.
    if (leaf.url && frame.dataset.src !== leaf.url) {
      frame.dataset.src = leaf.url;
      frame.src = frameSrc(leaf.url);
    } else if (!leaf.url && frame.dataset.src) {
      delete frame.dataset.src;
      frame.removeAttribute("src");
    }
  });

  layout();
}

// What a panel loads for its site. The website demo can't show other sites (they
// refuse to be framed by a plain web page), so it puts a stand-in in their place.
const frameSrc = (url) => HUB_DEMO?.frameSrc?.(url) || url;

function place(el, x, y, w, h) {
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  el.style.width = `${Math.max(0, w)}px`;
  el.style.height = `${Math.max(0, h)}px`;
}

const slots = new Map(); // leaf id -> its final {x, y, w, h}, used for drag hit-testing

function layout() {
  const { width, height } = split.getBoundingClientRect();
  const seen = new Set();
  slots.clear();

  (function walk(node, x, y, w, h) {
    if (node.type === "leaf") {
      slots.set(node.id, { x, y, w, h });
      const pane = paneEls.get(node.id);
      // A tile held without the sheet stays the size it was picked up at (its site
      // doesn't re-layout); it moves to its new spot once it's let go.
      if (!(wiggle.plain && wiggle.held && wiggle.pane === pane)) place(pane, x, y, w, h);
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
  if (button.dataset.action === "toggle-bar") {
    const bar = button.closest(".bar");
    setBarOpen(bar, !bar.classList.contains("open"));
    return;
  }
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
      // Re-register first, in case the extension restarted since the page loaded.
      allowFraming().then(() => (frame.src = frameSrc(leaf.url)));
      break;
    }
    case "open":
      if (leaf.url) window.open(leaf.url, "_blank", "noopener");
      break;
    case "maximize":
      maxId = maxId === id ? null : id;
      render();
      announce("maximize", { on: !!maxId });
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
      poofPane(id);
      break;
    case "settings":
      openSettings();
      break;
  }
});

// ---------- Toolbar fold / unfold ----------
// Folded: grip + menu button. The menu button unfolds the rest; it folds back
// from the chevron, Esc, or shortly after the pointer leaves the toolbar.

const FOLD_DELAY = 1400;

function setBarOpen(bar, open) {
  clearTimeout(bar.foldTimer);
  clearTimeout(bar.settleTimer);
  bar.classList.toggle("open", open);
  if (open) {
    // Normally set when the unfold ends (transitionend below); this covers an unfold
    // that had nothing to animate, so its tooltips are never left clipped.
    bar.settleTimer = setTimeout(() => bar.classList.contains("open") && bar.classList.add("settled"), 500);
  } else {
    bar.classList.remove("settled");
    hideSoon(bar.closest(".pane"));
  }
  sizeBar(bar);
  const toggle = bar.querySelector(".toggle");
  toggle.setAttribute("aria-expanded", String(open));
  toggle.setAttribute("aria-label", open ? "Hide controls" : "Show controls");
  toggle.dataset.tip = open ? "Fold" : "Controls";
}

// The unfold animates the wrapper's width, so it needs a number to animate to. When
// the toolbar doesn't fit across its panel in one row, it opens as two rows instead
// (.wrapped): the grip, the site and the fold button, then the actions, as wide as the
// panel allows.
const BAR_MARGIN = 8; // px kept clear on each side of the panel
function sizeBar(bar) {
  const more = bar.querySelector(".bar-more");
  const inner = more.firstElementChild;
  bar.classList.remove("wrapped");
  bar.style.width = "";
  if (!bar.classList.contains("open")) {
    more.style.width = "0px";
    return;
  }
  const room = bar.closest(".pane").clientWidth - 2 * BAR_MARGIN;
  if (bar.offsetWidth - more.offsetWidth + inner.offsetWidth > room) {
    bar.classList.add("wrapped");
    bar.style.width = `${room}px`;
    return;
  }
  more.style.width = `${inner.offsetWidth}px`;
}

// Keep an open toolbar fitted when its contents or its panel change size (site name,
// a panel made narrower).
const barContentObserver = new ResizeObserver((entries) => {
  for (const { target } of entries) {
    const bar = target.classList.contains("pane") ? target.querySelector(".bar") : target.closest(".bar");
    if (bar?.classList.contains("open")) sizeBar(bar);
  }
});

// ---------- Tooltips ----------
// The first tooltip waits a moment (CSS delay). Once one has shown, the toolbar is
// "warm" and moving to the next button shows its tip right away, like macOS. It cools
// down shortly after the pointer leaves the buttons.

const TIP_WARM_AFTER = 300; // the CSS delay plus the fade
const TIP_COOL_AFTER = 500;

split.addEventListener("pointerover", (event) => {
  const tip = event.target.closest(".bar [data-tip]");
  if (!tip) return;
  const bar = tip.closest(".bar");
  clearTimeout(bar.tipCoolTimer);
  if (!bar.classList.contains("tips-warm")) {
    clearTimeout(bar.tipWarmTimer);
    bar.tipWarmTimer = setTimeout(() => bar.classList.add("tips-warm"), TIP_WARM_AFTER);
  }
});

split.addEventListener("pointerout", (event) => {
  const tip = event.target.closest(".bar [data-tip]");
  if (!tip || tip.contains(event.relatedTarget)) return;
  const bar = tip.closest(".bar");
  clearTimeout(bar.tipWarmTimer);
  clearTimeout(bar.tipCoolTimer);
  bar.tipCoolTimer = setTimeout(() => bar.classList.remove("tips-warm"), TIP_COOL_AFTER);
});

// ---------- Handle ----------
// The toolbar doesn't show on any hover, so it never sits on a site's own buttons
// by surprise. Over a panel only a small handle shows on its top edge; resting the
// pointer on the handle unfolds it, in place, into the short toolbar (grip + menu
// button), and it folds back into the handle shortly after the pointer leaves.
// (CSS: .revealed.) A short dwell keeps it from opening when the pointer only
// passes over the handle.

const REVEAL_DELAY = 90;
const HIDE_DELAY = 280;

function revealBar(pane) {
  if (!pane || drag) return;
  clearTimeout(pane.hideTimer);
  clearTimeout(pane.revealTimer);
  pane.classList.add("revealed");
}

function revealSoon(pane) {
  if (!pane) return;
  clearTimeout(pane.hideTimer);
  if (pane.classList.contains("revealed")) return;
  clearTimeout(pane.revealTimer);
  pane.revealTimer = setTimeout(() => revealBar(pane), REVEAL_DELAY);
}

// Fold back unless the pointer or keyboard is still on it, or it's unfolded
// to the full menu (that folds on its own shortly after the pointer leaves, and hides then).
function hideSoon(pane) {
  if (!pane) return;
  clearTimeout(pane.revealTimer);
  clearTimeout(pane.hideTimer);
  pane.hideTimer = setTimeout(() => {
    if (pane === handlePane || pane.querySelector(".bar.open, .bar :focus-visible")) return;
    pane.classList.remove("revealed");
  }, HIDE_DELAY);
}

function hideNow(pane) {
  clearTimeout(pane.revealTimer);
  clearTimeout(pane.hideTimer);
  pane.classList.remove("revealed");
}

const onHandle = (el) => el?.closest?.(".reveal, .bar");

// The handle sits right on the panel's top edge, so a pointer aimed at it easily
// overshoots by a few px into the gap above (or the window's edge). That strip
// counts as the handle too, so the toolbar doesn't fold and unfold again.
const EDGE_SLACK = 12;
let handlePane = null; // the panel whose handle the pointer is on

function paneAboveHandle(x, y) {
  for (const pane of paneEls.values()) {
    const r = pane.getBoundingClientRect();
    const half = Math.max(44, pane.querySelector(".bar").offsetWidth / 2);
    if (y < r.top && y >= r.top - EDGE_SLACK && Math.abs(x - (r.left + r.width / 2)) <= half) return pane;
  }
  return null;
}

function setHandlePane(pane) {
  if (pane === handlePane) return;
  const prev = handlePane;
  handlePane = pane;
  if (prev) hideSoon(prev);
  if (pane) revealSoon(pane);
}

document.addEventListener(
  "pointermove",
  (event) => {
    if (drag) return;
    const on = onHandle(event.target);
    setHandlePane(on ? on.closest(".pane") : paneAboveHandle(event.clientX, event.clientY));
  },
  { passive: true },
);

// Moving onto a site: the hub stops getting pointer moves there.
// Leaving the window (relatedTarget null) keeps things as they are until it's back.
document.addEventListener("pointerout", (event) => {
  if (event.relatedTarget?.tagName === "IFRAME") setHandlePane(null);
});
document.addEventListener("pointerover", (event) => {
  if (event.target.tagName === "IFRAME") setHandlePane(null); // came back in over a site
});

// Keyboard users reach the toolbar by Tab.
split.addEventListener("focusin", (event) => {
  if (event.target.closest(".bar") && event.target.matches(":focus-visible")) revealBar(event.target.closest(".pane"));
});
split.addEventListener("focusout", (event) => {
  if (event.target.closest(".bar")) hideSoon(event.target.closest(".pane"));
});

function foldAllBars() {
  for (const bar of split.querySelectorAll(".bar.open")) setBarOpen(bar, false);
}

split.addEventListener("transitionend", (event) => {
  if (event.propertyName !== "width" || !event.target.matches(".bar-more")) return;
  const bar = event.target.closest(".bar");
  if (bar?.classList.contains("open")) bar.classList.add("settled");
});

split.addEventListener("pointerover", (event) => {
  const bar = event.target.closest(".bar");
  if (bar) clearTimeout(bar.foldTimer);
});

split.addEventListener("pointerout", (event) => {
  const bar = event.target.closest(".bar.open");
  if (!bar || bar.contains(event.relatedTarget)) return;
  clearTimeout(bar.foldTimer);
  bar.foldTimer = setTimeout(() => {
    if (!bar.matches(":hover") && !bar.querySelector(":focus-visible")) setBarOpen(bar, false);
  }, FOLD_DELAY);
});

// ---------- Editor dialog ----------

// Change site: the same dark glass field as type-to-go, with the same suggestions.
const urlList = document.getElementById("url-list");
const clearBtn = document.getElementById("clear-btn");

function openEditor(id) {
  editingId = id;
  const index = leaves(tree).findIndex((l) => l.id === id);
  editorTitle.textContent = `Site for panel ${index + 1}`;
  const url = find(id).node.url;
  urlInput.value = url;
  clearBtn.hidden = !url;
  setError(false);
  editorSuggest.clear();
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
    announce("site", { url: value });
  }
  editor.close();
}

function saveEditor() {
  const url = editorSuggest.chosen()?.url ?? normalizeUrl(urlInput.value);
  if (url === null) return setError(true);
  commitUrl(url);
}

document.getElementById("save-btn").addEventListener("click", saveEditor);
clearBtn.addEventListener("click", () => commitUrl(""));

urlInput.addEventListener("input", () => {
  setError(false);
  editorSuggest.update();
});
urlInput.addEventListener("keydown", (event) => {
  if (editorSuggest.arrows(event)) return;
  if (event.key === "Enter" && !event.isComposing) {
    event.preventDefault();
    saveEditor();
  }
});
editor.addEventListener("close", () => editorSuggest.clear());

// A click on the backdrop (outside the dialog's own box) closes a dialog.
function closeOnBackdrop(dialog) {
  dialog.addEventListener("click", (event) => {
    if (event.detail === 0) return; // a click from the keyboard
    const r = dialog.getBoundingClientRect();
    const inside = event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom;
    if (!inside) dialog.close();
  });
}
closeOnBackdrop(editor);

// ---------- Drag to move ----------
// Grab a tile by its grip: it lifts off as a small sheet under the cursor and a faint
// patch marks its spot. Rest over a target for a moment and the other tiles make room
// right away, as if you'd dropped it there, and the patch slides to the gap it will
// land in:
//   another tile            -> takes the half on the side nearest the pointer
//   outer edge of the hub   -> becomes a full-height column / full-width row
// Resting over the gap keeps that arrangement. Dropping keeps it; Esc slides
// everything back. Tiles are positioned by leaf id, so no
// site reloads.

const ANIM_MS = 260;
const THUMB_W = 280; // max on-screen size of the held tile
const THUMB_H = 190;
const HUB_EDGE = 40; // px band along the hub's outer edge
const HUB_SHARE = 0.33; // share a tile gets when moved to the hub edge
const LIVE_DELAY = 150; // ms resting over a target before the tiles make room

// { id, startX, startY, grabX, grabY, active, zone (under the cursor), applied (laid
//   out), base (the layout before the drag) }
let drag = null;
let animTimer = 0;

// The gap the held tile will land in, with a label saying so.
const dragOrigin = document.createElement("div");
dragOrigin.id = "drag-origin";
dragOrigin.innerHTML = '<span class="drop-label">Stick here</span>';
split.append(dragOrigin);
const dropLabel = dragOrigin.firstElementChild;

// The gap follows the held tile: its label drifts a little its way, tilts toward it
// and grows as it comes close, and a large radial shade sits right under the tile's
// middle (wherever it is, inside the gap or beyond it), lighter further away.
// x, y: the cursor, in hub pixels.
const LABEL_DRIFT = 26; // px it can move toward the tile
const LABEL_TILT = 7; // degrees, at most
const LABEL_NEAR = 420; // px: it starts to grow inside this distance

function leanLabel(x, y) {
  const slot = drag && slots.get(drag.id);
  if (!slot) return;
  // Aim at the held tile's middle, not the cursor: it hangs from the grab point
  // (usually near its top), shrunk to its thumbnail size.
  const home = wiggle.homeSlot || slot;
  const scale = wiggle.value.scale ?? 1;
  x += (0.5 - drag.grabX) * home.w * scale;
  y += (0.5 - drag.grabY) * home.h * scale;
  const dx = x - (slot.x + slot.w / 2);
  const dy = y - (slot.y + slot.h / 2);
  const dist = Math.hypot(dx, dy) || 1;
  const pull = Math.min(1, dist / 300); // drifts further the further the tile is

  // The shade's centre: the tile's middle, in the gap's own coordinates.
  const { style } = dragOrigin;
  style.setProperty("--gap-x", `${(x - slot.x).toFixed(1)}px`);
  style.setProperty("--gap-y", `${(y - slot.y).toFixed(1)}px`);
  style.setProperty("--gap-r", `${Math.round(Math.hypot(slot.w, slot.h))}px`);

  const near = Math.max(0, 1 - dist / LABEL_NEAR);
  const tilt = Math.max(-1, Math.min(1, dx / 300)) * LABEL_TILT;
  dropLabel.style.transform =
    `translate(${((dx / dist) * LABEL_DRIFT * pull).toFixed(1)}px, ${((dy / dist) * LABEL_DRIFT * pull).toFixed(1)}px) ` +
    `rotate(${tilt.toFixed(2)}deg) scale(${(1 + 0.12 * near).toFixed(3)})`;
}

// Move a leaf next to a target (or to the hub edge) by detaching it and
// splitting the target in the dropped direction.
function dockLeaf(id, zone) {
  const hit = find(id);
  if (!hit?.parent) return false;
  const leaf = hit.node;
  replaceNode(hit.parent.id, hit.parent.a.id === id ? hit.parent.b : hit.parent.a);

  const first = zone.side === "left" || zone.side === "top";
  const dir = zone.side === "left" || zone.side === "right" ? "row" : "col";
  const target = zone.kind === "hub" ? tree : find(zone.id)?.node;
  if (!target) return false;
  const ratio = zone.kind === "hub" ? (first ? HUB_SHARE : 1 - HUB_SHARE) : 0.5;
  const node = {
    type: "split", id: uid(), dir, ratio,
    a: first ? leaf : target,
    b: first ? target : leaf,
  };
  if (zone.kind === "hub") tree = node;
  else replaceNode(target.id, node);
  return true;
}

function zoneAt(x, y) {
  const { width: W, height: H } = split.getBoundingClientRect();
  if (x < HUB_EDGE) return { kind: "hub", side: "left" };
  if (x > W - HUB_EDGE) return { kind: "hub", side: "right" };
  if (y < HUB_EDGE) return { kind: "hub", side: "top" };
  if (y > H - HUB_EDGE) return { kind: "hub", side: "bottom" };

  for (const [id, s] of slots) {
    if (x < s.x || x > s.x + s.w || y < s.y || y > s.y + s.h) continue;
    if (id === drag.id) return { kind: "own" }; // over its gap: keep the arrangement
    const rx = (x - s.x) / s.w;
    const ry = (y - s.y) / s.h;
    const sides = { left: rx, right: 1 - rx, top: ry, bottom: 1 - ry };
    const [side] = Object.entries(sides).sort((a, b) => a[1] - b[1])[0];
    return { kind: "tile", id, side };
  }
  return null;
}

const sameZone = (a, b) =>
  a === b || (!!a && !!b && a.kind === b.kind && a.id === b.id && a.side === b.side);

function glide() {
  clearTimeout(animTimer);
  split.classList.add("animating");
  animTimer = setTimeout(() => split.classList.remove("animating"), ANIM_MS + 60);
}

// Lay the tiles out as if the held one were dropped on `zone`, starting over from the
// layout before the drag each time. The patch slides to the gap it would land in.
function previewDrop(zone) {
  drag.applied = zone;
  tree = structuredClone(drag.base);
  if (zone) dockLeaf(drag.id, zone);
  glide();
  render();
  const slot = slots.get(drag.id);
  if (slot) place(dragOrigin, slot.x, slot.y, slot.w, slot.h);
  const box = split.getBoundingClientRect();
  leanLabel(drag.lastX - box.left, drag.lastY - box.top);
}

// ---------- Wiggle ----------
// The held sheet (mesh.js) hangs from the point you grabbed, like a jiggle bone (in
// the spirit of wiggle.three.tools): it swings against the direction you move it,
// overshoots and settles when you stop, and its size springs too. Each is a damped
// spring stepped every frame; mesh.js bends the sheet on top of that, and the live
// panel is hidden while the sheet stands in for it. Without the sheet (fancy
// animations off, or no picture) the live panel itself is lifted: shrunk to a
// thumbnail under the cursor, swinging the same way, and flown to its new spot.

const SPRINGS = {
  angle: { stiffness: 300, damping: 24 }, // swings and settles with one small overshoot
  scale: { stiffness: 1400, damping: 68 }, // snappy, no overshoot
};
const SWING_PER_SPEED = 0.011; // degrees of swing per px/s of cursor speed
const MAX_SWING = 14; // degrees
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

const clampTo = (max, v) => Math.max(-max, Math.min(max, v));
const easeOut01 = (t) => t * (2 - t);

const wiggle = {
  pane: null, held: false, frame: 0, last: 0, targetScale: 1,
  mesh: false, // the sheet (mesh.js) is up and the live panel hidden
  plain: false, // no sheet: the live panel itself is lifted and moved
  aspect: { x: 1, y: 1, vx: 0, vy: 0 }, // plain: eases from the held size into a new spot's shape
  pivot: { x: 0, y: 0, vx: 0, vy: 0 }, // grab point on the mesh, in hub pixels
  hub: { left: 0, top: 0 },
  value: {}, speed: {}, // per spring: current value and its velocity
  x: 0, y: 0, prevX: 0, prevY: 0, vx: 0, vy: 0,
  grabX: 0.5, grabY: 0.5,
  airborne: 0, // seconds since it was let go
};

function resetWiggleSprings() {
  for (const key in SPRINGS) {
    wiggle.value[key] = key === "scale" ? 1 : 0;
    wiggle.speed[key] = 0;
  }
}

function wiggleStart(pane, x, y, targetScale) {
  if (wiggle.pane && wiggle.pane !== pane) wiggleFinish();
  const fresh = wiggle.pane !== pane;
  Object.assign(wiggle, {
    pane, held: true, targetScale,
    x, y, prevX: x, prevY: y, vx: 0, vy: 0,
    grabX: drag.grabX, grabY: drag.grabY,
  });
  if (fresh) resetWiggleSprings();
  pane.classList.add("wiggling");
  if (!wiggle.frame) {
    wiggle.last = performance.now();
    wiggle.frame = requestAnimationFrame(wiggleStep);
  }
}

function wiggleMove(x, y) {
  wiggle.x = x;
  wiggle.y = y;
}

function wiggleRelease() {
  wiggle.held = false;
  wiggle.airborne = 0;
  wiggle.targetScale = 1;
  // The mesh flies to its new slot on a spring, carrying the throw's velocity.
  wiggle.pivot.vx = wiggle.vx;
  wiggle.pivot.vy = wiggle.vy;
  // A lifted panel moves into its new spot now; it keeps looking the size it was
  // (aspect undoes the change of shape) and eases into the new one as it lands.
  const pane = wiggle.pane, home = wiggle.homeSlot;
  const now = pane && slots.get(pane.dataset.id);
  if (wiggle.plain && now && home) {
    place(pane, now.x, now.y, now.w, now.h);
    Object.assign(wiggle.aspect, { x: home.w / Math.max(1, now.w), y: home.h / Math.max(1, now.h), vx: 0, vy: 0 });
  }
}

// Draw the lifted panel (no sheet) where its springs have it: the grab point at the
// pivot, scaled and swung around it. Returns whether it has come to rest.
function movePlain(w, slot, v, dt) {
  const { pane, pivot: p, aspect: a } = w;
  const ox = w.grabX * slot.w, oy = w.grabY * slot.h;
  const tx = slot.x + ox, ty = slot.y + oy;
  if (w.held) {
    p.x = w.x - w.hub.left;
    p.y = w.y - w.hub.top;
  } else {
    // Small fixed substeps, as for the other springs, so a slow frame can't throw it.
    const steps = Math.ceil(dt / (1 / 240)), h = dt / steps;
    for (let i = 0; i < steps; i++) {
      [p.x, p.vx] = spring(PIVOT_SPRING, p.x, p.vx, tx, h);
      [p.y, p.vy] = spring(PIVOT_SPRING, p.y, p.vy, ty, h);
      [a.x, a.vx] = spring(SPRINGS.scale, a.x, a.vx, 1, h);
      [a.y, a.vy] = spring(SPRINGS.scale, a.y, a.vy, 1, h);
    }
  }
  const sx = v.scale * a.x, sy = v.scale * a.y;
  pane.style.transformOrigin = `${ox.toFixed(1)}px ${oy.toFixed(1)}px`;
  pane.style.transform =
    `translate(${(p.x - tx).toFixed(2)}px, ${(p.y - ty).toFixed(2)}px) ` +
    `rotate(${v.angle.toFixed(3)}deg) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
  // Corners and ring stay the same on screen however small it's drawn.
  pane.style.setProperty("--drag-scale", Math.min(sx, sy).toFixed(4));
  const near = (x, to, eps) => Math.abs(x - to) < eps;
  return !w.held && Math.hypot(p.x - tx, p.y - ty) < 0.5 && Math.hypot(p.vx, p.vy) < 5 &&
    near(v.scale, 1, 0.002) && near(a.x, 1, 0.002) && near(a.y, 1, 0.002) && near(v.angle, 0, 0.05);
}

// Lift the live panel itself (when there's no sheet): it's drawn by movePlain.
function liftPlain(pane) {
  const box = split.getBoundingClientRect();
  wiggle.hub = { left: box.left, top: box.top };
  wiggle.pivot = { x: wiggle.x - box.left, y: wiggle.y - box.top, vx: 0, vy: 0 };
  Object.assign(wiggle.aspect, { x: 1, y: 1, vx: 0, vy: 0 });
  wiggle.plain = true;
  pane.classList.add("lifted");
}

// ---------- Bendable snapshot ----------
// Grabbing a panel takes a screenshot of the tab (the only way to get pixels of
// cross-origin sites) and crops it to the panel. While it's held and landing, that
// snapshot is drawn as a soft mesh that bends (mesh.js) and the live panel is
// hidden; it comes back once everything has settled. Where a screenshot isn't
// possible (refused, turned off with fancy animations, or the page isn't running as
// the extension), there's no sheet: the live panel itself is lifted (liftPlain).
//
// Chrome won't let an extension screenshot chrome://newtab, which is why
// redirect.js moves the new tab page to the extension's own address. If a
// screenshot is still refused, snapshots turn off and drags go without the sheet.

const PIVOT_SPRING = { stiffness: 420, damping: 32 }; // drop flight: quick, with a small overshoot

let canSnapshot = !!globalThis.chrome?.tabs?.captureVisibleTab;
let snapshotProbed = false;

const isPermissionError = (err) => /activeTab|permission/i.test(String(err?.message ?? err));

// Find out at load whether this page may be captured, so the new tab page never
// hides its toolbar for a screenshot that's bound to fail.
async function probeSnapshot() {
  if (snapshotProbed || !canSnapshot || document.visibilityState !== "visible") return;
  snapshotProbed = true;
  try {
    await chrome.tabs.captureVisibleTab(chrome.windows.WINDOW_ID_CURRENT, { format: "jpeg", quality: 1 });
  } catch (err) {
    if (isPermissionError(err)) canSnapshot = false;
  }
}

// An empty card needs no screenshot: draw it, the way newtab.css paints it, at
// w x h (CSS px) with number `num`. Also used to redraw it for the spot it lands in.
function drawEmptyCard(w, h, num) {
  const dpr = devicePixelRatio || 1;
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(w * dpr)), Math.max(1, Math.round(h * dpr)));
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  const css = getComputedStyle(document.documentElement);
  const token = (name) => css.getPropertyValue(name).trim();

  // radial-gradient(ellipse 122% 122% at 43.5% 8.6%, light, dark)
  ctx.save();
  ctx.translate(w * 0.435, h * 0.086);
  ctx.scale(w * 1.22, h * 1.22);
  const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  glow.addColorStop(0, token("--empty-light"));
  glow.addColorStop(1, token("--empty-dark"));
  ctx.fillStyle = glow;
  ctx.fillRect(-2, -2, 4, 4);
  ctx.restore();

  // box-shadow: inset 0 -9px 34px shade: the shadow of a frame around the card.
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  ctx.clip();
  ctx.beginPath();
  ctx.rect(-200, -200, w + 400, h + 400);
  ctx.rect(0, 0, w, h);
  ctx.shadowColor = token("--empty-shade");
  ctx.shadowBlur = 34 * dpr;
  ctx.shadowOffsetY = -9 * dpr;
  ctx.fillStyle = "#000";
  ctx.fill("evenodd");
  ctx.restore();

  // The number, where it sits while idle: centred together with the (hidden) hint.
  const numEl = paneTemplate.content.querySelector(".num");
  const numCss = getComputedStyle(document.querySelector(".pane .num") || numEl);
  ctx.font = `${numCss.fontWeight} ${numCss.fontSize} ${numCss.fontFamily}`;
  const n = ctx.measureText(String(num));
  ctx.font = `400 14px ${numCss.fontFamily}`;
  const hint = ctx.measureText("Add a site");
  const numH = n.fontBoundingBoxAscent + n.fontBoundingBoxDescent;
  const hintH = hint.fontBoundingBoxAscent + hint.fontBoundingBoxDescent;
  const top = (h - (numH + 4 + hintH)) / 2;
  ctx.font = `${numCss.fontWeight} ${numCss.fontSize} ${numCss.fontFamily}`;
  ctx.fillStyle = token("--empty-num");
  ctx.textAlign = "center";
  ctx.fillText(String(num), w / 2, top + n.fontBoundingBoxAscent);
  return canvas;
}

async function snapshotPane(pane) {
  if (pane.classList.contains("is-empty")) {
    const rect = pane.getBoundingClientRect();
    return drawEmptyCard(rect.width, rect.height, pane.querySelector(".num").textContent);
  }
  if (HUB_DEMO?.snapshot) return HUB_DEMO.snapshot(pane);
  if (!canSnapshot) return null;
  document.body.classList.add("capturing"); // keep the toolbar out of the picture
  try {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const rect = pane.getBoundingClientRect();
    const capture = () =>
      chrome.tabs.captureVisibleTab(chrome.windows.WINDOW_ID_CURRENT, { format: "jpeg", quality: 92 });
    // Chrome allows two pictures a second; the edge check may just have taken one.
    const url = await capture().catch(async (err) => {
      if (!/MAX_CAPTURE/i.test(String(err?.message ?? err))) throw err;
      await new Promise((r) => setTimeout(r, 600));
      return capture();
    });
    const full = await createImageBitmap(await (await fetch(url)).blob());
    const k = full.width / innerWidth;
    const crop = await createImageBitmap(full, rect.left * k, rect.top * k, rect.width * k, rect.height * k);
    full.close();
    return crop;
  } catch (err) {
    if (isPermissionError(err)) canSnapshot = false;
    else console.info("Patchtab: no snapshot, moving the panel without the sheet.", err);
    return null;
  } finally {
    document.body.classList.remove("capturing");
  }
}

// ---------- Panel edges ----------
// A panel whose site is about the hub's colour at its edges (a white site on the white
// hub, a dark one in dark mode) would melt into the hub and into its neighbours. So
// every so often the hub takes a small picture of itself, reads the colour just inside
// each panel's edges, and gives the panels that blend in a hairline (.blends).
// Without pictures every panel gets the hairline.

const EDGE_CHECK_DELAY = 900; // after layout changes and page loads settle
const EDGE_RECHECK = 15000; // sites change colour as you use them
const EDGE_CONTRAST = 0.08; // luminance difference (0..1) that still reads as an edge
const EDGE_SHARE = 0.25; // this much of the edge melting into the hub is enough to outline it

let edgeTimer = 0;
let edgeBusy = false;

function scheduleEdgeCheck(delay = EDGE_CHECK_DELAY) {
  clearTimeout(edgeTimer);
  edgeTimer = setTimeout(checkEdges, delay);
}

const luminance = (r, g, b) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

async function checkEdges() {
  const panes = [...split.querySelectorAll(".pane")];
  if (!canSnapshot) {
    for (const pane of panes) pane.classList.add("blends");
    return;
  }
  const covered = document.querySelector("dialog[open]") || goForm.classList.contains("open");
  if (edgeBusy || drag || document.hidden || covered) {
    return scheduleEdgeCheck(EDGE_RECHECK / 3);
  }
  edgeBusy = true;
  try {
    const url = await chrome.tabs.captureVisibleTab(chrome.windows.WINDOW_ID_CURRENT, { format: "jpeg", quality: 60 });
    const full = await createImageBitmap(await (await fetch(url)).blob());
    // A small copy is plenty to read colours from.
    const scale = Math.min(1, 480 / full.width);
    const canvas = new OffscreenCanvas(Math.round(full.width * scale), Math.round(full.height * scale));
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(full, 0, 0, canvas.width, canvas.height);
    full.close();
    const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const k = canvas.width / innerWidth;
    const bg = getComputedStyle(document.body).backgroundColor.match(/\d+(\.\d+)?/g).map(Number);
    const hub = luminance(bg[0], bg[1], bg[2]);

    for (const pane of panes) {
      const r = pane.getBoundingClientRect();
      const inset = 4; // inside the hairline itself
      const skip = 24; // clear of the rounded corners
      const points = [];
      for (let t = 0; t <= 1; t += 1 / 8) {
        const x = r.left + skip + t * (r.width - 2 * skip);
        const y = r.top + skip + t * (r.height - 2 * skip);
        // Top edge: only the outer thirds, away from the toolbar in the middle.
        if (t < 0.3 || t > 0.7) points.push([x, r.top + inset]);
        points.push([x, r.bottom - inset], [r.left + inset, y], [r.right - inset, y]);
      }
      // Count the points that melt into the hub, rather than averaging: a white site
      // with photos along one edge still needs the outline along the rest.
      let melted = 0;
      for (const [x, y] of points) {
        const px = Math.min(width - 1, Math.max(0, Math.round(x * k)));
        const py = Math.min(height - 1, Math.max(0, Math.round(y * k)));
        const i = (py * width + px) * 4;
        if (Math.abs(luminance(data[i], data[i + 1], data[i + 2]) - hub) < EDGE_CONTRAST) melted++;
      }
      pane.classList.toggle("blends", melted / points.length >= EDGE_SHARE);
    }
  } catch (err) {
    if (isPermissionError(err)) {
      canSnapshot = false;
      for (const pane of panes) pane.classList.add("blends");
    }
  } finally {
    edgeBusy = false;
  }
  if (canSnapshot) scheduleEdgeCheck(EDGE_RECHECK);
}

// Sites finishing loading, the hub resizing or coming back into view.
split.addEventListener("load", () => scheduleEdgeCheck(), true);
addEventListener("resize", () => scheduleEdgeCheck());
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) scheduleEdgeCheck();
});

// The pose of a panel lying flat in its slot, grabbed where this drag grabbed it.
function slotPose(slot) {
  return {
    px: slot.x + wiggle.grabX * slot.w, py: slot.y + wiggle.grabY * slot.h,
    gx: wiggle.grabX, gy: wiggle.grabY, w: slot.w, h: slot.h, angle: 0,
  };
}

const EMPTY_SHEET_DARK = 0.35;

// ---------- Split slide ----------
// A split's new panel peels away from the edge it shares with the panel being split,
// the way the split goes (out to the right, or down), as a sheet of paper: it starts
// as a strip tucked just behind that edge and opens out from it into its spot,
// trailing a little, then presses flat with its edges fluttering, and the panels
// around it take the knock.
const SLIDE_TIME = 0.17; // seconds to open out into its spot
const SLIDE_FROM = 0.3; // how much of its length it starts at
const SLIDE_TUCK = 14; // px it starts tucked behind the shared edge
const SLIDE_SCALE = 0.96; // a lifted sheet looks bigger; this keeps it inside the panel's edges
const SLIDE_TEMPO = 1.7; // its landing plays this much faster than a dropped panel's
const SLIDE_BOUNCE = 0.25; // ... and its edges hop this much as high
const SLIDE_SHADOW = 0.45; // ... and its shadow is this light: it never leaves the page much
const SNAP_MS = 170; // the split panel shrinking into its half (newtab.css, #split.snappy)
const THUMP = 7; // px the panels next to it are knocked away by
const THUMP_MS = 220;

function slideOut(id, fromId) {
  const pane = paneEls.get(id), from = paneEls.get(fromId);
  const slot = slots.get(id), fromSlot = slots.get(fromId);
  if (!pane || !from || !slot || !fromSlot || reducedMotion.matches || !Settings.get().peel || drag || wiggle.pane) return;
  const image = drawEmptyCard(slot.w, slot.h, pane.querySelector(".num").textContent);
  const look = { outline: false, tempo: SLIDE_TEMPO, bounce: SLIDE_BOUNCE, shadow: SLIDE_SHADOW };
  if (!Mesh.begin(split, image, null, EMPTY_SHEET_DARK, false, look)) return;
  pane.classList.add("meshed");
  from.classList.add("over-sheet"); // its tucked end stays behind the split panel
  // Along the split (x for a split to the right, y for one below), the sheet's near
  // end goes from just behind the shared edge to on it, and its length from a strip
  // to the whole spot; across it, it keeps to the spot.
  const across = slot.x >= fromSlot.x + fromSlot.w - 1; // a split to the right (else below)
  const pose = (t, scale) => {
    const length = (across ? slot.w : slot.h) * (SLIDE_FROM + (1 - SLIDE_FROM) * t);
    const mid = (across ? slot.x : slot.y) - SLIDE_TUCK * (1 - t) + length / 2;
    return across
      ? { px: mid, py: slot.y + slot.h / 2, gx: 0.5, gy: 0.5, w: length, h: slot.h * scale, angle: 0 }
      : { px: slot.x + slot.w / 2, py: mid, gx: 0.5, gy: 0.5, w: slot.w * scale, h: length, angle: 0 };
  };
  let start = 0, last = 0, landed = false;
  const done = () => {
    pane.classList.remove("meshed");
    from.classList.remove("over-sheet");
  };
  const step = (now) => {
    // A drag picked something up meanwhile: the sheet is its now.
    if (drag || wiggle.pane) return done();
    if (!start) start = last = now;
    const dt = Math.min(0.05, (now - last) / 1000) || 1 / 60;
    last = now;
    const u = Math.min(1, (now - start) / 1000 / SLIDE_TIME);
    const t = 1 - (1 - u) ** 5; // shoots out, then stops hard in its spot
    if (!landed && u >= 1) {
      landed = Mesh.stick(pose(1, 1));
      from.classList.remove("over-sheet");
      thump(id);
    }
    Mesh.frame(pose(t, SLIDE_SCALE + (1 - SLIDE_SCALE) * t), dt);
    if (Mesh.settled()) {
      done();
      Mesh.end(false);
      return;
    }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// ---------- Delete poof ----------
// A deleted panel goes in a puff of smoke: it shrinks, blurs and fades out while soft
// clouds burst from where it was, drift out and up, grow and thin away; the others
// glide in to fill its place at once, under it.
const POOF_SHRINK_MS = 160;
const POOF_LIFE = [0.28, 0.45]; // seconds a cloud lasts (random in between)
const POOF_RISE = 40; // px/s every cloud drifts up
const POOF_SPEED = 1.4; // how hard the clouds are thrown out
const POOF_AIR = 7; // how fast the air slows them (per second)

let poofLayer = null, poofClouds = [], poofFrame = 0;

function poofPane(id) {
  const pane = paneEls.get(id), slot = slots.get(id), found = find(id);
  const plain = reducedMotion.matches || !Settings.get().peel || drag || wiggle.pane;
  if (!pane || !slot || !found?.parent || plain) return closePane(id); // the last panel just empties
  if (pane.classList.contains("poofing")) return;
  const box = split.getBoundingClientRect();
  puff(box.left + slot.x, box.top + slot.y, slot.w, slot.h);
  // It leaves the layout now, so the others start closing the gap at once; its element
  // stays behind, on top of them, just long enough to vanish.
  pane.classList.add("poofing");
  paneEls.delete(id);
  glide();
  closePane(id);
  pane
    .animate(
      [
        { transform: "scale(1)", opacity: 1, filter: "blur(0)" },
        { transform: "scale(0.86)", opacity: 0.8, filter: "blur(2px)", offset: 0.4 },
        { transform: "scale(0.7)", opacity: 0, filter: "blur(6px)" },
      ],
      { duration: POOF_SHRINK_MS, easing: "cubic-bezier(0.3, 0, 0.6, 1)", fill: "forwards" },
    )
    .finished.catch(() => {})
    .finally(() => pane.remove());
}

// Clouds over the panel's rect (window px), thrown out from its middle.
function puff(x, y, w, h) {
  if (!poofLayer) {
    poofLayer = document.createElement("canvas");
    poofLayer.id = "poof-layer";
    document.body.append(poofLayer);
  }
  const dpr = devicePixelRatio || 1;
  poofLayer.width = Math.round(innerWidth * dpr);
  poofLayer.height = Math.round(innerHeight * dpr);

  const cx = x + w / 2, cy = y + h / 2;
  const size = Math.min(w, h);
  const count = Math.round(Math.min(22, Math.max(10, (w * h) / 12000)));
  const rand = (a, b) => a + Math.random() * (b - a);
  for (let i = 0; i < count; i++) {
    // Start inside the panel, gathered toward its middle; the first few are the
    // big soft burst right in the middle.
    const core = i < 3;
    const spread = core ? 0.2 : 0.8;
    const sx = cx + (Math.random() - 0.5) * w * spread * Math.sqrt(Math.random());
    const sy = cy + (Math.random() - 0.5) * h * spread * Math.sqrt(Math.random());
    const away = Math.atan2(sy - cy, sx - cx) + rand(-0.35, 0.35);
    const speed = ((core ? rand(0.05, 0.12) : rand(0.32, 0.48)) * size + 40) * POOF_SPEED; // px/s
    const r = Math.max(30, Math.min(110, size * 0.2)) * (core ? rand(1.4, 1.7) : rand(0.85, 1.15));
    // Two soft, overlapping blobs: a rounded puff rather than a perfect disc.
    const blobs = Array.from({ length: 2 }, () => ({ dx: rand(-0.3, 0.3), dy: rand(-0.22, 0.22), k: rand(0.78, 0.95) }));
    poofClouds.push({
      x: sx, y: sy, vx: Math.cos(away) * speed, vy: Math.sin(away) * speed,
      r, grow: rand(1.5, 2.2), life: rand(...POOF_LIFE), age: 0, blobs,
      rim: Math.round(rand(200, 218)), // the soft grey toward its edge, so white reads on white
    });
  }
  if (!poofFrame) {
    let last = performance.now();
    const step = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      try {
        drawPuffs(dt, dpr);
      } finally {
        poofFrame = poofClouds.length ? requestAnimationFrame(step) : 0;
      }
    };
    poofFrame = requestAnimationFrame(step);
  }
}

function drawPuffs(dt, dpr) {
  const ctx = poofLayer.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, innerWidth, innerHeight);
  poofClouds = poofClouds.filter((c) => c.age < c.life);
  const blobs = [];
  for (const c of poofClouds) {
    c.age += dt;
    if (c.age < 0 || c.age >= c.life) continue;
    const t = c.age / c.life;
    // Thrown out fast, slowing as the air takes it; drifting up the whole time.
    const slow = Math.exp(-POOF_AIR * c.age);
    c.x += c.vx * slow * dt;
    c.y += (c.vy * slow - POOF_RISE) * dt;
    const r = c.r * (1 + (c.grow - 1) * (1 - (1 - t) ** 2));
    const alpha = (1 - t) ** 1.6; // there at once, thinning away
    for (const b of c.blobs) blobs.push([c.x + b.dx * r, c.y + b.dy * r, r * b.k, alpha, c.rim]);
  }
  // Soft and round, from a solid middle out to nothing (no edge to read as a ring).
  const blob = (x, y, r, color, a) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(${color}, ${color}, ${color}, ${a})`);
    g.addColorStop(0.5, `rgba(${color}, ${color}, ${color}, ${a * 0.75})`);
    g.addColorStop(1, `rgba(${color}, ${color}, ${color}, 0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  };
  // The whole poof's shaded underside first (lit from the top left), then the white
  // over it, so the clouds shade as one soft mass instead of each being outlined.
  for (const [x, y, r, a, rim] of blobs) blob(x + r * 0.14, y + r * 0.22, r * 0.95, rim, a * 0.45);
  for (const [x, y, r, a] of blobs) blob(x - r * 0.06, y - r * 0.08, r * 0.9, 255, a * 0.95);
}

// The knock of a landing: every other panel jumps away from the new one's centre and
// settles back, the nearest the most.
function thump(id) {
  const from = slots.get(id);
  if (!from) return;
  const cx = from.x + from.w / 2, cy = from.y + from.h / 2;
  const { width, height } = split.getBoundingClientRect();
  const reach = Math.hypot(width, height);
  for (const [other, s] of slots) {
    const pane = paneEls.get(other);
    if (other === id || !pane || pane.classList.contains("wiggling")) continue;
    const dx = s.x + s.w / 2 - cx, dy = s.y + s.h / 2 - cy;
    const d = Math.hypot(dx, dy) || 1;
    const push = THUMP * Math.max(0.25, 1 - d / reach);
    pane.animate(
      [
        { transform: "translate(0, 0)" },
        { transform: `translate(${(dx / d) * push}px, ${(dy / d) * push}px)`, offset: 0.22 },
        { transform: "translate(0, 0)" },
      ],
      { duration: THUMP_MS, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
    );
  }
}

// `peel`: the panel is still lying in its slot, so peel it off from there
// (a drag always waits for its picture, so it always does).
function engageMesh(pane, image, peel) {
  if (!image || !wiggle.pane || wiggle.pane !== pane || wiggle.mesh) return;
  const slot = slots.get(pane.dataset.id);
  // An empty card is flat and light: full shading would smudge it, so use a third.
  const dark = pane.classList.contains("is-empty") ? EMPTY_SHEET_DARK : 1;
  const edge = pane.classList.contains("blends") && !pane.classList.contains("is-empty");
  if (!Mesh.begin(split, image, peel && slot ? slotPose(slot) : null, dark, edge)) return;
  const box = split.getBoundingClientRect();
  wiggle.hub = { left: box.left, top: box.top };
  wiggle.pivot = { x: wiggle.x - box.left, y: wiggle.y - box.top, vx: 0, vy: 0 };
  wiggle.mesh = true;
  pane.classList.add("meshed");
}

function wiggleFinish() {
  cancelAnimationFrame(wiggle.frame);
  wiggle.frame = 0;
  const pane = wiggle.pane;
  wiggle.pane = null;
  if (!pane) return;
  if (wiggle.mesh) {
    wiggle.mesh = false;
    pane.classList.remove("meshed");
    // Landed in a spot of another shape? Then the live panel no longer matches the picture.
    const now = slots.get(pane.dataset.id), home = wiggle.homeSlot;
    const reshaped = !!(now && home && (Math.abs(now.w - home.w) > 4 || Math.abs(now.h - home.h) > 4));
    Mesh.end(reshaped);
  }
  if (wiggle.plain) {
    wiggle.plain = false;
    pane.classList.remove("lifted");
    pane.style.transform = pane.style.transformOrigin = "";
    pane.style.removeProperty("--drag-scale");
    const now = slots.get(pane.dataset.id);
    if (now) place(pane, now.x, now.y, now.w, now.h);
  }
  pane.classList.remove("wiggling");
}

function spring({ stiffness, damping }, value, velocity, target, dt) {
  velocity += (stiffness * (target - value) - damping * velocity) * dt;
  return [value + velocity * dt, velocity];
}

function wiggleStep(now) {
  const w = wiggle;
  if (!w.pane) return;
  const dt = Math.min(0.05, (now - w.last) / 1000) || 1 / 60;
  w.last = now;

  // Cursor velocity (px/s), smoothed; it fades out once the tile is let go.
  if (w.held) {
    w.vx += ((w.x - w.prevX) / dt - w.vx) * 0.35;
    w.vy += ((w.y - w.prevY) / dt - w.vy) * 0.35;
  } else {
    w.vx *= 0.8;
    w.vy *= 0.8;
  }
  w.prevX = w.x;
  w.prevY = w.y;

  // The body lags behind the pivot: swing so the tile's centre trails the motion.
  // (rx, ry) points from the grab point to the tile's centre.
  // While held it keeps the size of the spot it was picked up from, so the sheet
  // doesn't change shape as the tiles make room; once dropped, its new spot.
  const slot = (w.held && w.homeSlot) || slots.get(w.pane.dataset.id) || { w: 1, h: 1 };
  const rx = (0.5 - w.grabX) * slot.w;
  const ry = (0.5 - w.grabY) * slot.h;
  const len = Math.hypot(rx, ry) || 1;
  const lag = (w.vx * ry - w.vy * rx) / len;
  const target = {
    angle: clampTo(MAX_SWING, lag * SWING_PER_SPEED),
    // The shrink rides along with the peel (fast first, easing out), so it starts
    // at once and has no jump when the peel ends.
    scale: 1 + (w.targetScale - 1) * (w.mesh ? easeOut01(Mesh.peeled) : 1),
  };

  const v = w.value;
  if (reducedMotion.matches) {
    for (const key in SPRINGS) v[key] = key === "scale" ? target.scale : 0;
  } else {
    // Small fixed substeps keep the springs stable at any frame rate.
    const steps = Math.ceil(dt / (1 / 240));
    for (let i = 0; i < steps; i++) {
      for (const key in SPRINGS) {
        [v[key], w.speed[key]] = spring(SPRINGS[key], v[key], w.speed[key], target[key], dt / steps);
      }
    }
  }

  let meshAtRest = true;
  if (w.mesh) {
    // Held: pinned under the cursor. Dropped: springs to the grab point of its new slot.
    const p = w.pivot;
    if (w.held) {
      p.x = w.x - w.hub.left;
      p.y = w.y - w.hub.top;
    } else {
      const tx = slot.x + w.grabX * slot.w;
      const ty = slot.y + w.grabY * slot.h;
      [p.x, p.vx] = spring(PIVOT_SPRING, p.x, p.vx, tx, dt);
      [p.y, p.vy] = spring(PIVOT_SPRING, p.y, p.vy, ty, dt);
      // Nearly home (or taking too long): press it down onto its new slot.
      w.airborne += dt;
      if (Math.hypot(p.x - tx, p.y - ty) < 28 || w.airborne > 0.35) Mesh.stick(slotPose(slot));
    }
    Mesh.frame({
      px: p.x, py: p.y, gx: w.grabX, gy: w.grabY,
      w: slot.w * v.scale, h: slot.h * v.scale, k: v.scale,
      angle: (v.angle * Math.PI) / 180,
    }, dt);
    meshAtRest = Mesh.settled();
  } else if (w.plain) {
    meshAtRest = movePlain(w, slot, v, dt);
  }

  // Once the sticker is down nothing else shows, so the mesh decides on its own;
  // a lifted panel, once it has landed.
  const settled = !w.held && meshAtRest;
  if (settled) wiggleFinish();
  else w.frame = requestAnimationFrame(wiggleStep);
}

// The spot a panel is peeled from keeps a faint tint of the panel itself: its true
// average tone (top half fading into bottom half), mixed mostly into the hub's colour,
// so a dark site leaves a dark shadow of itself and a white one barely any.
function paintImprint(image) {
  dragOrigin.style.backgroundImage = "";
  if (!image) return;
  // A small copy, then a true average of each half (drawing straight down to one
  // pixel per half would only sample a few spots).
  const W = 24;
  const H = 32;
  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, 0, 0, W, H);
  const { data } = ctx.getImageData(0, 0, W, H);
  const half = (from, to) => {
    const sum = [0, 0, 0];
    for (let i = from * W * 4; i < to * W * 4; i += 4) for (let c = 0; c < 3; c++) sum[c] += data[i + c];
    const n = (to - from) * W;
    return `color-mix(in oklab, rgb(${sum.map((v) => Math.round(v / n)).join(" ")}) var(--imprint), var(--bg-peeled))`;
  };
  dragOrigin.style.backgroundImage = `linear-gradient(${half(0, H / 2)}, ${half(H / 2, H)})`;
}

function startDrag() {
  drag.active = true;
  foldAllBars();
  const pane = paneEls.get(drag.id);
  const slot = slots.get(drag.id);
  const scale = Math.min(1, THUMB_W / slot.w, THUMB_H / slot.h);
  pane.classList.add("drag-source");
  paintImprint(drag.image);
  drag.base = structuredClone(tree);
  drag.applied = null;
  wiggle.homeSlot = { ...slot };
  wiggleStart(pane, drag.startX, drag.startY, scale);
  engageMesh(pane, drag.image, true);
  if (!wiggle.mesh) liftPlain(pane); // no picture (or no WebGL): lift the panel itself
  wiggleMove(drag.lastX, drag.lastY);
  place(dragOrigin, slot.x, slot.y, slot.w, slot.h);
  dragOrigin.classList.add("show");
  document.body.classList.add("swapping");
  announce("peel", { id: drag.id });
}

function endDrag(commit) {
  if (!drag) return;
  const current = drag;
  clearTimeout(current.liveTimer);
  // Dropped before the tiles made room for the target under the cursor: do it now.
  if (commit && current.active && current.zone && !sameZone(current.zone, current.applied)) {
    previewDrop(current.zone);
  }
  drag = null;
  document.body.classList.remove("swapping");
  dragOrigin.classList.remove("show");
  dropLabel.style.transform = "";
  if (!current.active) return;

  if (commit && current.applied) {
    save();
    announce("stick", { id: current.id, kind: current.applied.kind });
  } else {
    tree = current.base; // cancelled, or nothing changed: back as it was
  }

  // Let every tile (including the held one) glide to its slot.
  glide();
  const pane = paneEls.get(current.id);
  pane?.classList.remove("drag-source");
  render();
  // An empty card lands as itself: redrawn for its new spot, with its new number.
  const landing = slots.get(current.id);
  if (wiggle.mesh && pane?.classList.contains("is-empty") && landing) {
    Mesh.retexture(drawEmptyCard(landing.w, landing.h, pane.querySelector(".num").textContent));
  }
  wiggleRelease(); // springs back to full size and stops swinging as it lands
}

split.addEventListener("pointerdown", (event) => {
  const grip = event.target.closest(".grip");
  if (!grip || event.button !== 0) return;
  event.preventDefault();
  grip.setPointerCapture(event.pointerId);
  const pane = grip.closest(".pane");
  hideNow(pane);
  // A panel still landing from the last drag shows a snapshot; put the live one back first.
  wiggleFinish();
  const rect = pane.getBoundingClientRect();
  const current = {
    id: pane.dataset.id,
    startX: event.clientX,
    startY: event.clientY,
    grabX: (event.clientX - rect.left) / rect.width,
    grabY: (event.clientY - rect.top) / rect.height,
    lastX: event.clientX,
    lastY: event.clientY,
    active: false,
    moved: false, // past the click threshold, waiting for the picture
    zone: null,
    image: null,
  };
  drag = current;
  // The panel is picked up once its picture is ready (a few frames), so the sheet
  // always peels off from the panel's slot.
  (Settings.get().peel ? snapshotPane(pane) : Promise.resolve(null))
    .catch(() => null)
    .then((image) => {
      if (drag !== current) return image?.close?.(); // let go before it was ready
      current.image = image || false; // false: no picture, carry on without the sheet
      if (current.moved && !current.active) startDrag();
    });
});

split.addEventListener("pointermove", (event) => {
  if (!drag) return;
  drag.lastX = event.clientX;
  drag.lastY = event.clientY;
  if (!drag.active) {
    // Small threshold so a plain click on the handle doesn't start a drag.
    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) return;
    drag.moved = true;
    if (drag.image === null) return; // picture not ready yet
    startDrag();
  }

  wiggleMove(event.clientX, event.clientY);

  // Rest over a new target and the tiles make room for it. Over the gap, or between
  // tiles, nothing changes.
  const box = split.getBoundingClientRect();
  leanLabel(event.clientX - box.left, event.clientY - box.top);
  const zone = zoneAt(event.clientX - box.left, event.clientY - box.top);
  if (!zone || zone.kind === "own") {
    // Back over the gap before a pending target kicked in: forget it.
    clearTimeout(drag.liveTimer);
    drag.zone = drag.applied;
    return;
  }
  if (sameZone(zone, drag.zone)) return;
  drag.zone = zone;
  clearTimeout(drag.liveTimer);
  if (sameZone(zone, drag.applied)) return;
  const current = drag;
  drag.liveTimer = setTimeout(() => {
    if (drag === current && drag.active) previewDrop(zone);
  }, LIVE_DELAY);
});

// A drop keeps what the preview shows, wherever it's let go (aiming at a hub edge
// often ends a few px past it); Esc is the way back.
split.addEventListener("pointerup", () => endDrag(true));
// The browser can also end a drag on its own: it loses track of the pointer (let go
// just outside the window, or the system took over the gesture), or the window loses
// focus. Those keep what the preview shows too; only Esc puts things back.
split.addEventListener("pointercancel", () => endDrag(true));
split.addEventListener("lostpointercapture", () => endDrag(true));
addEventListener("pointerup", () => endDrag(true)); // let go somewhere the hub doesn't hear it
addEventListener("blur", () => endDrag(true));

// Escape cancels a drag, folds an open toolbar, or restores a maximized panel
// (when focus is on the hub, not inside a site).
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || editor.open || settingsDialog.open) return;
  if (drag) return endDrag(false);
  if (split.querySelector(".bar.open")) return foldAllBars();
  if (maxId) {
    maxId = null;
    render();
  }
});

// Re-register whenever the hub comes back into view (cheap, and self-heals
// if the background worker lost its state).
document.addEventListener("visibilitychange", () => {
  if (document.hidden || globalThis.hubRedirecting) return;
  allowFraming();
  probeSnapshot();
});

// ---------- Type to go ----------
// The new tab page now lives at the extension's own address (see redirect.js), so
// after ⌘T the cursor isn't in the address bar. Instead, typing anywhere on the hub
// (or pasting) opens a search / address field, focused from the start:
//   Enter -> go there in this tab      ⌘/Ctrl+Enter -> in a new tab      Esc -> close
// Words go to your default search engine; anything that looks like an address opens.
// Under the field, sites you've visited or bookmarked that match what you type are
// suggested (↑↓ to choose), like Chrome's address bar. It all stays on this computer.

const goForm = document.getElementById("go");
const goInput = document.getElementById("go-input");
const goList = document.getElementById("go-list");
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
if (!isMac) goForm.querySelector(".go-hint kbd:nth-of-type(2)").textContent = "Ctrl+↵";

function setGoOpen(open) {
  if (open && !goForm.classList.contains("open")) announce("type");
  goForm.classList.toggle("open", open);
}

function clearGo() {
  goInput.value = "";
  setGoOpen(false);
  goSuggest.clear();
}

// What the text means: { url } to open, or { search } to look up.
function goTarget(raw) {
  const text = raw.trim();
  if (!text) return null;
  if (/\s/.test(text)) return { search: text };
  if (/^(https?|file|chrome|chrome-extension|about|view-source|data):/i.test(text)) return { url: text };
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(text)) return { url: `http://${text}` };
  if (/^[\d.]+$/.test(text) && text.split(".").length !== 4) return { search: text }; // a number, not an IP
  const url = normalizeUrl(text);
  return url ? { url } : { search: text };
}

// Going somewhere in this tab. Before Chrome even starts loading the next page it asks
// every site in the panels whether it may leave (their "beforeunload"), each in its
// own process, and a busy site answers late, so Enter felt slow. The panels' sites
// are taken out first, so there's no one to ask and the next page starts at once;
// the hub fades meanwhile. If it's still here a while later (a download, an address
// Chrome won't open) or you come back to it, the panels go back in and reload.
let leaving = null; // the taken-out frames, while leaving
let leaveTimer = 0;
function leaveHub() {
  document.body.classList.add("leaving");
  if (!leaving) {
    leaving = [...split.querySelectorAll(".pane iframe")].map((frame) => [frame, frame.parentNode, frame.nextSibling]);
    for (const [frame] of leaving) frame.remove();
  }
  clearTimeout(leaveTimer);
  leaveTimer = setTimeout(stayOnHub, 6000);
}
function stayOnHub() {
  clearTimeout(leaveTimer);
  document.body.classList.remove("leaving");
  if (!leaving) return;
  for (const [frame, parent, next] of leaving) parent.insertBefore(frame, next); // loads again
  leaving = null;
  render();
}
addEventListener("pageshow", stayOnHub); // back from the site

async function go(target, newTab) {
  announce("go", { target });
  if (HUB_DEMO?.go) return HUB_DEMO.go(target, newTab);
  if (!newTab) leaveHub();
  const chromeApi = globalThis.chrome;
  if (target.search) {
    if (chromeApi?.search?.query) {
      return chromeApi.search.query({ text: target.search, disposition: newTab ? "NEW_TAB" : "CURRENT_TAB" });
    }
    target = { url: `https://www.google.com/search?q=${encodeURIComponent(target.search)}` };
  }
  if (newTab) {
    if (chromeApi?.tabs?.create) return chromeApi.tabs.create({ url: target.url });
    return window.open(target.url, "_blank", "noopener");
  }
  if (chromeApi?.tabs?.update) return chromeApi.tabs.update({ url: target.url });
  location.href = target.url;
}

// ---- Suggestions ----
// Under a field, matching pages from history and bookmarks, best first. The site
// editor uses the same list. In type-to-go the first row is what Enter does with
// the text as typed (search, or go to the address).

const MAX_SUGGESTIONS = 7;

const favicon = (url) =>
  globalThis.chrome?.runtime?.getURL
    ? chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(url)}&size=32`)
    : "";

const shortUrl = (url) => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");

// Recently visited pages, read once and reused while you type (refreshed after a
// minute). Chrome's own text search of history favours old pages over sites you use
// every day, so those come from here: "yo" finds YouTube even with older matches.
const RECENT_PAGES = 3000;
let recentPages = null;
let recentAt = 0;
function recentHistory(api) {
  if (!api?.history?.search) return [];
  if (!recentPages || Date.now() - recentAt > 60_000) {
    recentAt = Date.now();
    recentPages = api.history.search({ text: "", startTime: 0, maxResults: RECENT_PAGES }).catch(() => []);
  }
  return recentPages;
}

// Read them as soon as the hub is idle, so the first key typed already finds your
// sites (and Enter on "yo" opens YouTube instead of searching for "yo").
if (!HUB_DEMO && globalThis.chrome?.history) {
  (globalThis.requestIdleCallback || setTimeout)(() => recentHistory(chrome), { timeout: 1500 });
}

// Like Chrome's address bar: while a suggestion is chosen, open a connection to its
// site (DNS, TCP and TLS), so pressing Enter starts loading the page straight away
// instead of first reaching the server. Only the few latest sites are kept warm.
const WARM_SITES = 3;
const warmLinks = [];
function warmUp(url) {
  if (HUB_DEMO) return;
  let origin;
  try {
    origin = new URL(url).origin;
  } catch {
    return;
  }
  if (!/^https?:/.test(origin) || warmLinks.some((l) => l.dataset.origin === origin)) return;
  const link = document.createElement("link");
  link.rel = "preconnect";
  link.href = origin;
  link.dataset.origin = origin;
  document.head.append(link);
  warmLinks.push(link);
  if (warmLinks.length > WARM_SITES) warmLinks.shift().remove();
}

// Visited and bookmarked pages, and open tabs, whose address or title has every word
// typed, best first. Two answers: `quick` from what's at hand (recently visited pages,
// already read; open tabs; bookmarks), in a few milliseconds, so suggestions keep up
// with typing; `full` adds Chrome's text search of all history, which can take a
// moment and finds older pages.
function findPages(text, { builtIns = false } = {}) {
  const api = globalThis.chrome;
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const local = Promise.all([
    recentHistory(api),
    // Sites open in other tabs count as visited (their address and title are readable
    // with the extension's site access).
    HUB_DEMO ? [] : api?.tabs?.query?.({}).catch(() => []) ?? [],
    HUB_DEMO?.pages ?? api?.bookmarks?.search?.(text).catch(() => []) ?? [],
  ]);
  const deep = api?.history?.search?.({ text, startTime: 0, maxResults: 80 }).catch(() => []) ?? Promise.resolve([]);
  const quick = local.then(([recent, tabs, marks]) => rankPages(words, recent, tabs, marks, builtIns));
  const full = Promise.all([local, deep]).then(([[recent, tabs, marks], found]) =>
    rankPages(words, [...found, ...recent], tabs, marks, builtIns),
  );
  return { quick, full };
}

function rankPages(words, visits, tabs, marks, builtIns) {
  const pages = new Map();
  const add = (url, title, extra) => {
    if (!url || (!/^https?:/i.test(url) && !builtIn(url))) return;
    const page = pages.get(url) || { url, title: "", visits: 0, typed: 0, bookmarked: false };
    page.title ||= title || "";
    Object.assign(page, extra);
    pages.set(url, page);
  };
  for (const v of visits) add(v.url, v.title, { visits: v.visitCount || 0, typed: v.typedCount || 0 });
  for (const t of tabs) add(t.url, t.title, { open: true });
  for (const b of marks) add(b.url, b.title, { bookmarked: true });
  // Built-in panels match on their name: "clo" finds the clock, above any site.
  if (builtIns) {
    for (const b of BUILT_INS) {
      if (words.every((w) => b.words.split(" ").some((name) => name.startsWith(w)))) {
        add(b.url, b.title, { builtIn: true });
      }
    }
  }

  const first = words[0];
  return [...pages.values()]
    .filter((p) => p.builtIn || words.every((w) => `${p.url} ${p.title}`.toLowerCase().includes(w)))
    .map((p) => {
      if (p.builtIn) return { ...p, score: 100 };
      const host = new URL(p.url).hostname.replace(/^www\./, "");
      let score = host.startsWith(first) ? 4 : host.includes(first) ? 2 : 0;
      if (p.title.toLowerCase().includes(first)) score += 1.5;
      score += Math.log2(1 + p.visits) * 0.6 + Math.min(p.typed, 10) * 0.4;
      if (p.bookmarked) score += 2;
      if (p.open) score += 1.5;
      score -= p.url.length / 200; // home pages before deep links
      return { ...p, score };
    })
    .sort((a, b) => b.score - a.score);
}

// Suggestions for `input`, shown in `list`. `typed(text)` gives the row for the text
// itself (or null); `pick(target, event)` runs when a row is clicked.
// Rows: { target: { url } | { search }, title, detail, icon: "search" | url, known }
// (known: a site from your history, tabs or bookmarks).
function suggester({ input, list, typed, pick, builtIns = false }) {
  let rows = [];
  let chosen = 0;
  let run = 0; // drops answers to older text
  let typedText = ""; // what was typed, put back when you arrow back to its row
  let head = null; // the row for the typed text itself
  let inline = null; // the typed text completed to a site you've been to, e.g. eb|ay.de
  let completes = true; // false right after a delete, so Backspace can drop the completion

  input.addEventListener("beforeinput", (event) => {
    completes = !event.inputType.startsWith("delete");
  });

  // Like Chrome's address bar: finish the typed text with the best match's site (or
  // address, once a "/" is typed), the added part selected so typing replaces it.
  function completion(text, pages) {
    const caretAtEnd = input.selectionStart === text.length && input.selectionEnd === text.length;
    if (!completes || /\s/.test(text) || input.value !== text || !caretAtEnd) return null;
    const low = text.toLowerCase();
    for (const page of pages) {
      if (builtIn(page.url)) return null; // the best match is a built-in panel: nothing to complete
      const url = new URL(page.url);
      const whole = low.includes("/");
      const candidate = whole ? shortUrl(page.url) : url.host.replace(/^www\./, "");
      if (candidate.length > text.length && candidate.toLowerCase().startsWith(low)) {
        return { text: text + candidate.slice(text.length), url: whole ? page.url : `${url.origin}/` };
      }
    }
    return null;
  }

  function showInline() {
    input.value = inline.text;
    input.setSelectionRange(typedText.length, inline.text.length);
  }

  async function update() {
    typedText = input.value;
    const text = typedText.trim();
    const allowInline = completes;
    completes = true;
    const current = ++run;
    head = null;
    inline = null;
    if (!text || !Settings.get().suggestions) return show([]); // off: Enter still uses the text
    head = typed(text);
    let base = head ? [head] : [];
    show(base, true); // right away; pages follow
    const { quick, full } = findPages(text, { builtIns });
    // The quick answer right away, then the full one; each only while the text is current.
    const fill = (pages) => {
      if (current !== run) return;
      // Complete once (from the first answer that can); later answers keep it.
      if (!inline && allowInline) {
        inline = completion(text, pages);
        if (inline) {
          head = { target: { url: inline.url }, title: inline.text, detail: "Open", icon: inline.url, known: true };
          base = [head];
          showInline();
        }
      }
      const next = [...base];
      for (const page of pages) {
        if (next.length >= MAX_SUGGESTIONS) break;
        if (page.url === head?.target.url) continue;
        const own = builtIn(page.url);
        next.push(own
          ? { target: { url: page.url }, title: own.title, detail: "Built in", icon: page.url, image: own.icon }
          : { target: { url: page.url }, title: page.title || shortUrl(page.url), detail: shortUrl(page.url), icon: page.url, known: true });
      }
      // The full answer often matches the quick one: leave the list alone then.
      const same = next.length === rows.length &&
        next.every((row, i) => row.title === rows[i].title && (row.target.url || row.target.search) === (rows[i].target.url || rows[i].target.search));
      if (!same) show(next, true);
    };
    fill(await quick.catch(() => []));
    fill(await full.catch(() => []));
  }

  function show(next, keepChoice = false) {
    const before = rows[chosen]?.target;
    rows = next;
    // Keep the row you moved to if it's still there; otherwise the first.
    const kept = keepChoice && before ? rows.findIndex((r) => r.target.url && r.target.url === before.url) : -1;
    chosen = kept > 0 ? kept : 0;
    list.replaceChildren(
      ...rows.map((row, i) => {
        const li = document.createElement("li");
        li.id = `${list.id}-${i}`;
        li.setAttribute("role", "option");
        li.dataset.index = i;
        const icon = document.createElement(row.icon === "search" ? "span" : "img");
        icon.className = `go-icon${row.icon === "search" ? " is-search" : ""}`;
        if (row.icon !== "search") {
          icon.alt = "";
          icon.onerror = () => icon.classList.add("is-missing");
          const src = row.image || favicon(row.icon);
          if (src) icon.src = src;
          else icon.classList.add("is-missing");
        }
        const title = document.createElement("span");
        title.className = "go-title";
        title.textContent = row.title;
        const detail = document.createElement("span");
        detail.className = "go-detail";
        detail.textContent = row.detail;
        li.append(icon, title, detail);
        return li;
      }),
    );
    list.hidden = rows.length === 0;
    input.setAttribute("aria-expanded", String(rows.length > 0));
    mark();
  }

  function mark() {
    for (const li of list.children) li.setAttribute("aria-selected", String(+li.dataset.index === chosen));
    // The row Enter would open, if it's a site you've been to (not a half-typed address).
    if (rows[chosen]?.known) warmUp(rows[chosen].target.url);
    if (rows.length) input.setAttribute("aria-activedescendant", `${list.id}-${chosen}`);
    else input.removeAttribute("aria-activedescendant");
  }

  // Keep the field focused when a row is pressed.
  list.addEventListener("pointerdown", (event) => event.preventDefault());
  list.addEventListener("pointermove", (event) => {
    const li = event.target.closest("li");
    if (li && +li.dataset.index !== chosen) {
      chosen = +li.dataset.index;
      mark();
    }
  });
  list.addEventListener("click", (event) => {
    const li = event.target.closest("li");
    if (li) pick(rows[+li.dataset.index].target, event);
  });

  return {
    update,
    clear() {
      run++;
      show([]);
    },
    chosen: () => rows[chosen]?.target,
    // ↑↓ move through the rows and put the row's address in the field (what you typed
    // for its own row), like Chrome's address bar; true if the key was used.
    arrows(event) {
      if ((event.key !== "ArrowDown" && event.key !== "ArrowUp") || !rows.length) return false;
      event.preventDefault();
      chosen = (chosen + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
      mark();
      const row = rows[chosen];
      if (row === head && inline) {
        showInline();
      } else {
        input.value = row === head || !row.target.url ? typedText : shortUrl(row.target.url);
        input.setSelectionRange(input.value.length, input.value.length);
      }
      return true;
    },
  };
}

const goSuggest = suggester({
  input: goInput,
  list: goList,
  typed(text) {
    const target = goTarget(text);
    if (!target) return null;
    return target.search
      ? { target, title: text, detail: "Search", icon: "search" }
      : { target, title: shortUrl(target.url), detail: "Open", icon: target.url };
  },
  pick(target, event) {
    const newTab = isMac ? event.metaKey : event.ctrlKey;
    go(target, newTab);
    if (newTab) clearGo();
  },
});

const editorSuggest = suggester({
  input: urlInput,
  list: urlList,
  typed(text) {
    const url = normalizeUrl(text);
    return url ? { target: { url }, title: shortUrl(url), detail: "Open", icon: url } : null;
  },
  pick: (target) => commitUrl(target.url),
  builtIns: true,
});

goInput.addEventListener("input", () => {
  if (!goInput.value.trim()) goInput.value = ""; // a stray space doesn't open it
  setGoOpen(goInput.value !== "");
  goSuggest.update();
});

goInput.addEventListener("keydown", (event) => {
  if (goSuggest.arrows(event)) return;
  if (event.key === "Enter" && !event.isComposing) {
    event.preventDefault();
    const target = goSuggest.chosen() ?? goTarget(goInput.value);
    if (!target) return;
    const newTab = isMac ? event.metaKey : event.ctrlKey;
    go(target, newTab);
    if (newTab) clearGo();
  } else if (event.key === "Escape" && goInput.value) {
    event.preventDefault();
    event.stopPropagation(); // don't also fold toolbars or restore a maximized panel
    clearGo();
  }
});

goInput.addEventListener("blur", clearGo);
goForm.addEventListener("submit", (event) => event.preventDefault());

const isTextField = (el) => !!el?.closest?.("input, textarea, select, [contenteditable]:not([contenteditable='false'])");

// A printable key on the hub moves focus to the field, and the key lands in it.
document.addEventListener("keydown", (event) => {
  if (event.key.length !== 1 || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
  if (editor.open || settingsDialog.open || drag || isTextField(document.activeElement)) return;
  // Space on a focused button presses it.
  if (event.key === " " && document.activeElement && document.activeElement !== document.body) return;
  goInput.focus({ preventScroll: true });
});

document.addEventListener("paste", (event) => {
  if (editor.open || settingsDialog.open || isTextField(document.activeElement)) return;
  const text = event.clipboardData?.getData("text")?.trim();
  if (!text) return;
  event.preventDefault();
  goInput.focus({ preventScroll: true });
  goInput.value = text;
  setGoOpen(true);
  goSuggest.update();
});

// A key typed while a built-in panel (the clock) has focus: type-to-go, as on the hub.
addEventListener("message", (event) => {
  if (event.origin !== location.origin || event.data?.type !== "hub-key") return;
  if (editor.open || settingsDialog.open || drag) return;
  const key = String(event.data.key ?? "");
  if (key.length !== 1) return;
  goInput.focus({ preventScroll: true });
  goInput.value += key;
  goInput.dispatchEvent(new InputEvent("input", { bubbles: true, data: key, inputType: "insertText" }));
});

// ---------- Tutorial ----------
// The tutorial panel (widgets/tutorial.html) ticks off its steps as the hub announces
// them, and pointing at a step it hasn't ticked shows where to do it on the hub. Its
// "Close the tutorial" empties its panel.

const tutorialFrames = () =>
  leaves(tree).filter((leaf) => leaf.url === TUTORIAL_URL).map((leaf) => paneEls.get(leaf.id)?.querySelector("iframe")).filter(Boolean);
const frameOf = (source) => [...split.querySelectorAll(".pane iframe")].find((f) => f.contentWindow === source);

for (const name of ["ready", "peel", "stick", "split", "site", "type", "go", "maximize"]) {
  document.addEventListener(`hub:${name}`, (event) => {
    for (const f of tutorialFrames()) f.contentWindow?.postMessage({ type: "hub", name, detail: event.detail ?? null }, location.origin);
  });
}

// One step's hint plays at a time: pointing at another step ends the one playing
// (everything goes back at once) and starts that step's. { step, stop } while one plays.
let tourHint = null;
const unhovered = (pane) => !pane.querySelector(".reveal:hover, .bar:hover");

function playHint(step, start) {
  if (tourHint?.step === step) return; // still playing this one
  tourHint?.stop();
  tourHint = null;
  const stop = start();
  if (!stop) return;
  const current = { step, stop: () => { stop(); if (tourHint === current) tourHint = null; } };
  tourHint = current;
}

// Where a panel's grip is: its toolbar comes out of the handle with the grip lit,
// gives a little wiggle, and folds back a couple of seconds later (unless the pointer
// has moved onto it meanwhile). Each hint returns how to stop it.
function hintGrip(frame) {
  const pane = frame?.closest(".pane");
  const grip = pane?.querySelector(".grip");
  if (!grip || grip.hidden || !unhovered(pane)) return null; // you're on the toolbar yourself
  clearTimeout(pane.hideTimer); // a hint just ended here: its toolbar stays out for this one
  pane.classList.add("revealed", "tour-grip");
  const timers = [
    setTimeout(() => pane.classList.add("tour-wiggle"), 380), // once it's out
    setTimeout(() => tourHint?.stop(), 2600),
  ];
  return () => {
    timers.forEach(clearTimeout);
    pane.classList.remove("tour-grip", "tour-wiggle");
    if (unhovered(pane) && !pane.querySelector(".bar.open")) pane.classList.remove("revealed");
  };
}

// Where splitting is: the panel's toolbar comes out of the handle and unfolds into
// its full menu, split right and split below lit, then folds back a couple of seconds
// later (unless the pointer has moved onto it; then it folds as usual).
function hintSplit(frame) {
  const pane = frame?.closest(".pane");
  const bar = pane?.querySelector(".bar");
  const toggle = bar?.querySelector(".toggle");
  if (!toggle || bar.classList.contains("open") || !unhovered(pane)) return null;
  clearTimeout(pane.hideTimer);
  pane.classList.add("revealed", "tour-split");
  // The menu button unfolds it the usual way, once the short toolbar is out.
  const timers = [setTimeout(() => toggle.click(), 300), setTimeout(() => tourHint?.stop(), 2800)];
  return () => {
    timers.forEach(clearTimeout);
    pane.classList.remove("tour-split");
    if (!unhovered(pane)) return;
    if (bar.classList.contains("open")) toggle.click(); // folds, then hides
    else pane.classList.remove("revealed");
  };
}

// Which panels are empty: each one shows what hovering it would, its number rising
// and "Add a site" fading in, one after another, then settles back.
function hintEmpty() {
  const panes = [...split.querySelectorAll(".pane.is-empty")];
  if (!panes.length) return null;
  const timers = panes.map((pane, i) => setTimeout(() => pane.classList.add("tour-offer"), i * 140));
  timers.push(setTimeout(() => tourHint?.stop(), 2600 + (panes.length - 1) * 140));
  return () => {
    timers.forEach(clearTimeout);
    for (const pane of panes) pane.classList.remove("tour-offer");
  };
}

addEventListener("message", (event) => {
  if (event.origin !== location.origin) return;
  const msg = event.data || {};
  // A step pointed at: its hint (a done step, or one without a hint, just ends the
  // one playing).
  if (msg.type === "tutorial-hint") {
    const frame = frameOf(event.source);
    const starts = { stick: () => hintGrip(frame), site: hintEmpty, split: () => hintSplit(frame) };
    playHint(msg.done ? null : msg.step, starts[msg.step] && !msg.done ? starts[msg.step] : () => null);
  }
  // "Close the tutorial": its panel goes empty.
  if (msg.type === "tutorial-close") {
    const id = frameOf(event.source)?.closest(".pane")?.dataset.id;
    const leaf = id && find(id)?.node;
    if (leaf?.type !== "leaf") return;
    tourHint?.stop();
    leaf.url = "";
    save();
    render();
  }
});

// ---------- Settings ----------
// Opened from the toolbar's settings button; the same list is the extension's
// options page (options.html). Changes apply at once, on every open new tab.

const settingsDialog = document.getElementById("settings-dialog");

// Back to a new hub's panels, the tutorial's steps unticked.
function freshPanels() {
  maxId = null;
  tree = structuredClone(START_TREE);
  try { localStorage.removeItem("peeli-tutorial-steps"); } catch {}
  render();
}

function resetPanels() {
  freshPanels();
  save();
}

Settings.mount(document.getElementById("settings-list"), { onReset: resetPanels });
Settings.onChange((v) => {
  document.body.classList.toggle("no-suggestions", !v.suggestions);
  document.body.classList.toggle("no-go-hints", !v.hints);
});

function openSettings() {
  foldAllBars();
  settingsDialog.showModal();
}

closeOnBackdrop(settingsDialog);

// Panels reset from the options page.
globalThis.chrome?.storage?.onChanged?.addListener((changes, area) => {
  if (area === "local" && STORAGE_KEY in changes && changes[STORAGE_KEY].newValue === undefined) freshPanels();
});

// ---------- Start ----------

(async () => {
  if (globalThis.hubRedirecting) return; // redirect.js is moving this tab to ?hub
  const [saved] = await Promise.all([load(), allowFraming(), Settings.load()]);
  tree = saved;
  render();
  announce("ready");
  goInput.focus({ preventScroll: true }); // so typing right after ⌘T lands in the field
  probeSnapshot();
})();
