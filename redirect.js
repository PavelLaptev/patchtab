// The panel bend (mesh.js) is drawn from a screenshot of the tab, and Chrome won't
// let an extension screenshot chrome://newtab. So when this page opens as the new
// tab page, it swaps itself for the same page at the extension's own address
// (newtab.html?hub), where screenshots are allowed. The tab, its id and the saved
// layout are all the same; the visible change is the address bar, which then no
// longer has the cursor (type-to-go stands in for it).
//
// With fancy animations off (Settings), there's no peel and so no move: the new tab
// stays chrome://newtab and the browser's own address bar is ready for typing. The
// setting is read from settings.js's copy in localStorage, as this runs first.
globalThis.hubRedirecting = false;
(() => {
  let fancy = true;
  try {
    fancy = localStorage.getItem("split-newtab-peel") !== "false";
  } catch {}
  if (fancy && globalThis.chrome?.runtime?.id && !new URLSearchParams(location.search).has("hub")) {
    globalThis.hubRedirecting = true;
    location.replace(`${location.pathname}?hub${location.hash}`);
  }
})();
