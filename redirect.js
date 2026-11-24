// The panel bend (mesh.js) is drawn from a screenshot of the tab, and Chrome won't
// let an extension screenshot chrome://newtab. So when this page opens as the new
// tab page, it swaps itself for the same page at the extension's own address
// (newtab.html?hub), where screenshots are allowed. The tab, its id and the saved
// layout are all the same; the only visible change is the address bar.
globalThis.hubRedirecting = false;
if (globalThis.chrome?.runtime?.id && !new URLSearchParams(location.search).has("hub")) {
  globalThis.hubRedirecting = true;
  location.replace(`${location.pathname}?hub${location.hash}`);
}
