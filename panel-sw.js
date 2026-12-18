// Content script, run in the page's own JavaScript (world: MAIN), in every frame at
// document_start. Inside panels of the hub it stops the site from installing a
// service worker and removes any it already has. Outside the hub it exits at once.
//
// Why: background.js strips X-Frame-Options / CSP frame-ancestors from a panel's
// page as it loads. But once a site (layers.to, Pinterest, ...) has a service worker,
// that worker fetches the page itself, and Chrome doesn't count its request as a
// frame in the hub's tab, so the headers stay and Chrome blocks the panel. A panel's
// site has its own storage, separate from normal tabs (it's partitioned under the
// hub), so this only touches the panel's copy: the worker the site uses in normal
// tabs is left alone.
//
// This world can't see the extension's id, so "inside the hub" here means the
// top-level page is an extension page; frame.js does the exact check for its work.

(() => {
  const ancestors = location.ancestorOrigins;
  if (!ancestors || ancestors.length === 0) return; // top-level page
  if (!ancestors[ancestors.length - 1].startsWith("chrome-extension://")) return;

  const proto = globalThis.ServiceWorkerContainer?.prototype;
  if (!proto) return;

  Object.defineProperty(proto, "register", {
    configurable: true,
    writable: true,
    value: function register() {
      return Promise.reject(new DOMException("Service workers are off in Patchtab panels.", "SecurityError"));
    },
  });

  try {
    navigator.serviceWorker
      .getRegistrations()
      .then((all) => all.forEach((reg) => reg.unregister()))
      .catch(() => {});
  } catch {} // sandboxed frames throw on navigator.serviceWorker
})();
