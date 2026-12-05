// The website's live demo: the extension's own hub (newtab.js), set up through
// globalThis.hubDemo. It starts like a new hub of the extension, with the tutorial
// (widgets/tutorial.html, which the hub drives); other panels hold the built-in
// clock, or a stand-in card (site/pages/) for a real site, since a website can't
// embed most real sites.

(() => {
  const CHROME_STORE_URL = "https://chromewebstore.google.com/detail/patchtab/glcdbalkeghepeofoncficepclopbdgl";
  const page = (name) => new URL(`site/pages/${name}.html`, document.baseURI).href;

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
      // Live values the markup doesn't hold: a canvas (the clock) clones blank, so it
      // goes in as a picture of what it shows.
      const live = doc.querySelectorAll("canvas");
      clone.querySelectorAll("canvas").forEach((c, i) => {
        const pic = doc.createElement("img");
        pic.src = live[i].toDataURL();
        pic.style.cssText = "display:block;width:100%;height:100%";
        c.replaceWith(pic);
      });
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
      console.info("Patchtab demo: no picture of this panel", err);
      return null;
    }
  }

  // A narrow window stacks the new hub's panels instead of setting them side by side
  // (in the same order, so the tutorial's "panel 1" is still the top one), and keeps
  // its own saved layout.
  const narrowQuery = matchMedia("(max-width: 640px)");
  const narrow = narrowQuery.matches;
  // Resizing across that width starts the demo again in the other layout (each one's
  // panels are saved, so nothing is lost).
  narrowQuery.addEventListener("change", () => location.reload());
  const leaf = (id, url = "") => ({ type: "leaf", id, url });
  const STACK = {
    type: "split", id: "s1", dir: "col", ratio: 0.22,
    a: leaf("p1"),
    b: {
      type: "split", id: "s2", dir: "col", ratio: 0.7,
      a: leaf("p2", new URL("widgets/tutorial.html", document.baseURI).href),
      b: leaf("p3"),
    },
  };

  const storageKey = narrow ? "peeli-demo-narrow" : "peeli-demo";
  // The demo used to offer a Notes page (site/pages/notes.html, now gone): a saved
  // panel showing it goes back to empty.
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved?.includes("/site/pages/notes.html")) {
      const empty = (node) => {
        if (node?.type === "leaf" && String(node.url).includes("/site/pages/notes.html")) node.url = "";
        else if (node?.type === "split") { empty(node.a); empty(node.b); }
      };
      const tree = JSON.parse(saved);
      empty(tree);
      localStorage.setItem(storageKey, JSON.stringify(tree));
    }
  } catch {}

  globalThis.hubDemo = {
    // (was split-newtab-demo, whose saved panels may point at the old tutorial page)
    storageKey,
    ...(narrow && { tree: STACK }),
    snapshot,
    // Other sites refuse to be shown in a frame by a plain web page (the extension
    // lifts that), so a panel showing one gets a stand-in page; ours load as they are.
    frameSrc(url) {
      try {
        if (new URL(url, document.baseURI).origin === location.origin) return null;
      } catch {
        return null;
      }
      return `${page("stand-in")}?url=${encodeURIComponent(url)}`;
    },
    // No pages of our own to suggest for type-to-go and "Add a site" (the clock and
    // the tutorial come with the hub as built-in panels).
    pages: [],
    // Going somewhere never leaves the demo: it opens in a new tab.
    go(target) {
      const url = target.url || `https://www.google.com/search?q=${encodeURIComponent(target.search)}`;
      window.open(url, "_blank", "noopener");
      document.getElementById("go-input")?.blur();
    },
    storeUrl: CHROME_STORE_URL,
  };

  addEventListener("message", (event) => {
    if (event.origin !== location.origin) return;
    const msg = event.data || {};
    // The stand-in card asks for the store link.
    if (msg.type === "demo-hello") {
      event.source?.postMessage({ type: "demo-config", storeUrl: CHROME_STORE_URL }, location.origin);
    }
  });
})();
