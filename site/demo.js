// The website's live demo: the extension's own hub (newtab.js), set up through
// globalThis.hubDemo. Panels hold small pages of our own (site/pages/), since a
// website can't embed most real sites; one of them is the tutorial, which follows
// what you do through the hub's "hub:*" events.

(() => {
  const CHROME_STORE_URL = "https://chromewebstore.google.com/"; // TODO: the listing's address once published
  const page = (name) => new URL(`site/pages/${name}.html`, document.baseURI).href;

  const PAGES = [
    { name: "tutorial", title: "Tutorial", label: "Tutorial" },
    { name: "clock", title: "Clock: a live clock", label: "Clock" },
    { name: "notes", title: "Notes: a little notes app", label: "Notes" },
    { name: "music", title: "Music: now playing", label: "Music" },
  ];
  const labels = new Map(PAGES.map((p) => [page(p.name), p.label]));

  // Like the sketch: an empty panel on the left, the tutorial over another empty one.
  const tree = {
    type: "split", id: "d1", dir: "row", ratio: 0.44,
    a: { type: "leaf", id: "d-empty-1", url: "" },
    b: {
      type: "split", id: "d2", dir: "col", ratio: 0.56,
      a: { type: "leaf", id: "d-tutorial", url: page("tutorial") },
      b: { type: "leaf", id: "d-empty-2", url: "" },
    },
  };

  // A picture of a panel's page, for the bending sheet: our pages are same-origin
  // and self-contained, so they can be drawn through an SVG <foreignObject>.
  async function snapshot(pane) {
    const frame = pane.querySelector("iframe");
    const doc = frame?.contentDocument;
    if (!doc?.documentElement) return null;
    const { width: w, height: h } = pane.getBoundingClientRect();
    try {
      const clone = doc.documentElement.cloneNode(true);
      clone.querySelectorAll("script").forEach((s) => s.remove());
      // Live values the markup doesn't hold (the clock's text is in the DOM already).
      clone.style.width = `${w}px`;
      clone.style.height = `${h}px`;
      const html = new XMLSerializer().serializeToString(clone);
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject width="100%" height="100%">${html}</foreignObject></svg>`;
      const img = new Image();
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
      await img.decode();
      const dpr = devicePixelRatio || 1;
      const canvas = new OffscreenCanvas(Math.round(w * dpr), Math.round(h * dpr));
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas;
    } catch (err) {
      console.info("Split New Tab demo: no picture of this panel", err);
      return null;
    }
  }

  globalThis.hubDemo = {
    tree,
    storageKey: "split-newtab-demo",
    snapshot,
    label: (url) => labels.get(url),
    // Suggestions for type-to-go and "Add a site": our own pages.
    pages: PAGES.filter((p) => p.name !== "tutorial").map((p) => ({ url: page(p.name), title: p.title })),
    // Going somewhere never leaves the demo: it opens in a new tab.
    go(target) {
      const url = target.url || `https://www.google.com/search?q=${encodeURIComponent(target.search)}`;
      window.open(url, "_blank", "noopener");
      document.getElementById("go-input")?.blur();
    },
    storeUrl: CHROME_STORE_URL,
  };

  // Tell the tutorial panel what happens on the hub.
  const tutorialFrames = () =>
    [...document.querySelectorAll("#split iframe")].filter((f) => (f.src || "").endsWith("/tutorial.html"));
  for (const name of ["ready", "peel", "stick", "split", "site", "type", "go", "maximize"]) {
    document.addEventListener(`hub:${name}`, (event) => {
      for (const f of tutorialFrames()) f.contentWindow?.postMessage({ type: "hub", name, detail: event.detail ?? null }, location.origin);
    });
  }

  addEventListener("message", (event) => {
    if (event.origin !== location.origin) return;
    const msg = event.data || {};
    // A key typed while a panel's page had focus: type-to-go, as on the hub itself.
    if (msg.type === "demo-key") {
      const input = document.getElementById("go-input");
      if (!input) return;
      input.focus({ preventScroll: true });
      input.value += msg.key;
      input.dispatchEvent(new InputEvent("input", { bubbles: true, data: msg.key, inputType: "insertText" }));
    }
    // "Start over" from the tutorial.
    if (msg.type === "demo-reset") {
      try {
        localStorage.removeItem("split-newtab-demo");
        localStorage.removeItem("split-newtab-demo-steps");
      } catch {}
      location.reload();
    }
    // The tutorial asks for the store link and where it lives.
    if (msg.type === "demo-hello") {
      event.source?.postMessage({ type: "demo-config", storeUrl: CHROME_STORE_URL }, location.origin);
    }
  });
})();
