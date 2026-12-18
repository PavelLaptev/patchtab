// Content script: runs in every frame, but only acts inside panels of the hub.
// It hides scrollbars there (scrolling with the wheel/trackpad still works),
// asks the background worker to share the site's CSRF token cookie with it, and
// tells the hub the panel's page loaded (see healPanel in newtab.js).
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

  // Let the site's CSRF token cookie reach this panel (see background.js).
  chrome.runtime.sendMessage({ type: "share-token-cookies" }).catch(() => {});

  // A panel's own page (not a frame inside it) says it loaded. Chrome's "blocked"
  // page runs no content script, so a panel that loads without this was blocked.
  if (ancestors.length === 1) window.parent.postMessage({ type: "panel-ready" }, hubOrigin);
})();
