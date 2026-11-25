// The extension's options page: the same settings as the new tab page's dialog.
// "Reset" clears the saved panels; open new tabs pick that up (see newtab.js).

Settings.load();
Settings.mount(document.getElementById("settings-list"), {
  onReset() {
    if (globalThis.chrome?.storage?.local) chrome.storage.local.remove("tree");
    else localStorage.removeItem("split-newtab");
  },
});
