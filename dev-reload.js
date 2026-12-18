// Dev-only hot reload.
// Runs only when the extension is loaded unpacked (Developer mode), so it does
// nothing in a packed install. To turn it off, delete the <script> tag for this
// file in newtab.html.
//
// Every second, the visible hub tab re-reads the extension's own files from disk:
//   - newtab.css changed           -> swap the stylesheet in place (sites stay loaded)
//   - newtab.html / .js / mesh.js / redirect.js / settings.* -> reload the page
//   - manifest.json / background.js / frame.js / panel-sw.js -> reload the whole extension

(async () => {
  if (!globalThis.chrome?.management?.getSelf || globalThis.hubRedirecting) return;
  const self = await chrome.management.getSelf();
  if (self.installType !== "development") return;

  const PAGE = ["newtab.html", "newtab.js", "mesh.js", "redirect.js", "settings.js", "settings.css", "dev-reload.js", "dev-record.js", "widgets/clock.html", "widgets/clock.js"];
  const STYLES = ["newtab.css"];
  const EXTENSION = ["manifest.json", "background.js", "frame.js", "panel-sw.js"];
  const FILES = [...PAGE, ...STYLES, ...EXTENSION];

  const read = (file) =>
    fetch(chrome.runtime.getURL(file), { cache: "no-store" })
      .then((res) => (res.ok ? res.text() : null))
      .catch(() => null);

  const snapshot = async () =>
    Object.fromEntries(await Promise.all(FILES.map(async (f) => [f, await read(f)])));

  let last = await snapshot();
  let busy = false;

  setInterval(async () => {
    // Only the tab you're looking at reacts; background tabs catch up when shown.
    // Paused in recording mode (dev-record.js), so a take never stutters on the
    // file reads or reloads halfway; changes are picked up once it's turned off.
    if (document.hidden || busy || document.documentElement.classList.contains("recording")) return;
    busy = true;
    try {
      const now = await snapshot();
      const changed = FILES.filter((f) => now[f] !== null && now[f] !== last[f]);
      last = now;
      if (!changed.length) return;

      console.info("[dev-reload] changed:", changed.join(", "));

      if (changed.some((f) => EXTENSION.includes(f))) {
        chrome.runtime.reload();
      } else if (changed.some((f) => PAGE.includes(f))) {
        location.reload();
      } else {
        const link = document.querySelector('link[rel="stylesheet"][href^="newtab.css"]');
        if (link) link.href = `newtab.css?v=${Date.now()}`;
      }
    } finally {
      busy = false;
    }
  }, 1000);
})();
