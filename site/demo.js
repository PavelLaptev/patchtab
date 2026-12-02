// The website's live demo: the extension's own hub (newtab.js), set up through
// globalThis.hubDemo. Panels hold small pages of our own (site/pages/, and the
// extension's built-in clock in widgets/), since a website can't embed most real
// sites; one of them is the tutorial, which follows
// what you do through the hub's "hub:*" events.

(() => {
  const CHROME_STORE_URL = "https://chromewebstore.google.com/detail/peeli/glcdbalkeghepeofoncficepclopbdgl";
  const page = (name) => new URL(`site/pages/${name}.html`, document.baseURI).href;

  const PAGES = [
    { name: "tutorial", title: "Tutorial", label: "Tutorial" },
    { name: "notes", title: "Notes: a little notes app", label: "Notes" },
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
      console.info("Peeli demo: no picture of this panel", err);
      return null;
    }
  }

  globalThis.hubDemo = {
    tree,
    storageKey: "split-newtab-demo",
    snapshot,
    label: (url) => labels.get(url),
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
    // Suggestions for type-to-go and "Add a site": our own pages (the clock comes
    // with the hub as a built-in panel).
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

  // One step's hint plays at a time: pointing at another step ends the one playing
  // (everything goes back at once) and starts that step's. { step, stop } while one plays.
  let hint = null;
  const unhovered = (pane) => !pane.querySelector(".reveal:hover, .bar:hover");

  function playHint(step, start) {
    if (hint?.step === step) return; // still playing this one
    hint?.stop();
    hint = null;
    const stop = start();
    if (!stop) return;
    const current = { step, stop: () => { stop(); if (hint === current) hint = null; } };
    hint = current;
  }

  // Show where a panel's grip is: its toolbar comes out of the handle with the grip
  // lit, gives a little wiggle, and folds back a couple of seconds later (unless the
  // pointer has moved onto it meanwhile). Each hint returns how to stop it.
  function hintGrip(frame) {
    const pane = frame?.closest(".pane");
    const grip = pane?.querySelector(".grip");
    if (!grip || grip.hidden || !unhovered(pane)) return null; // you're on the toolbar yourself
    clearTimeout(pane.hideTimer); // a hint just ended here: its toolbar stays out for this one
    pane.classList.add("revealed", "demo-hint");
    const timers = [
      setTimeout(() => pane.classList.add("demo-wiggle"), 380), // once it's out
      setTimeout(() => hint?.stop(), 2600),
    ];
    return () => {
      timers.forEach(clearTimeout);
      pane.classList.remove("demo-hint", "demo-wiggle");
      if (unhovered(pane) && !pane.querySelector(".bar.open")) pane.classList.remove("revealed");
    };
  }

  // Show where splitting is: the panel's toolbar comes out of the handle and unfolds
  // into its full menu, split right and split below lit, then folds back a couple of
  // seconds later (unless the pointer has moved onto it; then it folds as usual).
  function hintSplit(frame) {
    const pane = frame?.closest(".pane");
    const bar = pane?.querySelector(".bar");
    const toggle = bar?.querySelector(".toggle");
    if (!toggle || bar.classList.contains("open") || !unhovered(pane)) return null;
    clearTimeout(pane.hideTimer);
    pane.classList.add("revealed", "demo-split");
    // The menu button unfolds it the usual way, once the short toolbar is out.
    const timers = [setTimeout(() => toggle.click(), 300), setTimeout(() => hint?.stop(), 2800)];
    return () => {
      timers.forEach(clearTimeout);
      pane.classList.remove("demo-split");
      if (!unhovered(pane)) return;
      if (bar.classList.contains("open")) toggle.click(); // folds, then hides
      else pane.classList.remove("revealed");
    };
  }

  // Show which panels are empty: each one shows what hovering it would, its number
  // rising and "Add a site" fading in, one after another, then settles back a couple
  // of seconds later.
  function hintEmpty() {
    const panes = [...document.querySelectorAll("#split .pane.is-empty")];
    if (!panes.length) return null;
    const timers = panes.map((pane, i) => setTimeout(() => pane.classList.add("demo-offer"), i * 140));
    timers.push(setTimeout(() => hint?.stop(), 2600 + (panes.length - 1) * 140));
    return () => {
      timers.forEach(clearTimeout);
      for (const pane of panes) pane.classList.remove("demo-offer");
    };
  }

  addEventListener("message", (event) => {
    if (event.origin !== location.origin) return;
    const msg = event.data || {};
    // A step pointed at in the tutorial: its hint (a done step, or one without a
    // hint, just ends the one playing).
    if (msg.type === "demo-hint") {
      const frame = [...document.querySelectorAll("#split iframe")].find((f) => f.contentWindow === event.source);
      const starts = { stick: () => hintGrip(frame), site: hintEmpty, split: () => hintSplit(frame) };
      playHint(msg.done ? null : msg.step, starts[msg.step] && !msg.done ? starts[msg.step] : () => null);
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
