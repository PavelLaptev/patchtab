// Content script: runs in every frame, but only acts inside panels of the hub.
// It hides scrollbars there (scrolling with the wheel/trackpad still works).
// Normal browsing is untouched: outside the hub this exits immediately.

(() => {
  const ancestors = location.ancestorOrigins;
  if (!ancestors || ancestors.length === 0) return; // top-level page

  const hubOrigin = new URL(chrome.runtime.getURL("")).origin;
  if (ancestors[ancestors.length - 1] !== hubOrigin) return; // not inside the hub

  const style = document.createElement("style");
  style.textContent = `
    html, body, * { scrollbar-width: none !important; }
    ::-webkit-scrollbar { display: none !important; width: 0 !important; height: 0 !important; }
  `;
  (document.head || document.documentElement).append(style);
})();
