// Many sites send X-Frame-Options / CSP frame-ancestors, which stops them
// loading inside an iframe. This strips those headers, but only for frames
// inside tabs that are currently showing the hub (Patchtab's new tab page), so normal
// browsing keeps its clickjacking protection.

const RULE_ID = 1;
const EXTENSION_ORIGIN = chrome.runtime.getURL("");

async function getTabs() {
  const { tabs = [] } = await chrome.storage.session.get("tabs");
  return tabs;
}

async function applyRule(tabs) {
  await chrome.storage.session.set({ tabs });
  const addRules = tabs.length
    ? [
        {
          id: RULE_ID,
          priority: 1,
          action: {
            type: "modifyHeaders",
            responseHeaders: [
              { header: "x-frame-options", operation: "remove" },
              { header: "content-security-policy", operation: "remove" },
            ],
          },
          condition: { resourceTypes: ["sub_frame"], tabIds: tabs },
        },
      ]
    : [];
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [RULE_ID],
    addRules,
  });
}

// Serialize updates so concurrent tab events don't overwrite each other.
let queue = Promise.resolve();
function updateTabs(change) {
  queue = queue
    .then(async () => {
      const tabs = await getTabs();
      const next = change(tabs);
      if (next) await applyRule(next);
    })
    .catch((err) => console.error("Patchtab:", err));
  return queue;
}

const addTab = (id) => updateTabs((tabs) => (tabs.includes(id) ? null : [...tabs, id]));
const removeTab = (id) =>
  updateTabs((tabs) => (tabs.includes(id) ? tabs.filter((t) => t !== id) : null));

// Sites like Pinterest use a "double-submit" CSRF token: a SameSite=Lax cookie
// (e.g. csrftoken) that their JS copies into a request header. Inside a panel
// the site is cross-site to the hub, so Chrome withholds Lax cookies: the login
// cookie (SameSite=None) still arrives, but the token doesn't, and every save
// fails with 403. Fix: copy the site's token cookie into a cookie partitioned
// to the hub page. Only frames inside Patchtab can see that copy, so the real
// cookie and normal browsing stay untouched.
const TOKEN_COOKIE = /csrf|xsrf/i;

async function shareTokenCookies(sender) {
  const url = sender.url;
  if (!url?.startsWith("https://") || !sender.frameId) return;
  if (!(await getTabs()).includes(sender.tab?.id)) return; // only panels of a hub tab

  // Panels live under the hub page, so their cookie partition is the extension's
  // own origin. (chrome.cookies.getPartitionKey reports the frame's own site for
  // frames inside extension pages, which the panel then can't read.)
  const partitionKey = { topLevelSite: new URL(EXTENSION_ORIGIN).origin };
  const cookies = await chrome.cookies.getAll({ url });
  const tokens = cookies.filter(
    (c) => TOKEN_COOKIE.test(c.name) && c.sameSite !== "no_restriction" && !c.partitionKey,
  );
  await Promise.all(
    tokens.map((c) =>
      chrome.cookies.set({
        url,
        name: c.name,
        value: c.value,
        path: c.path,
        domain: c.hostOnly ? undefined : c.domain,
        expirationDate: c.expirationDate,
        httpOnly: c.httpOnly,
        secure: true,
        sameSite: "no_restriction",
        partitionKey,
      }),
    ),
  );
}

// A panel that was blocked because the site's service worker loaded its page
// (see panel-sw.js, which keeps new ones out): remove that worker so the panel
// can load through the header rule again. Chrome can't remove only the panel's
// copy, so the worker the site uses in normal tabs goes too; the site puts it back
// on the next visit. Only the hub page may ask, and only for web addresses.
async function clearPanelWorkers(sender, url) {
  if (!sender.url?.startsWith(EXTENSION_ORIGIN) || sender.frameId !== 0) return;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return;
  // Sites often move "example.com" to "www.example.com" (or back), and the worker
  // that blocks the panel belongs to where it ended up. Not for an IP address or a
  // name without a dot: Chrome refuses the whole call if one origin is invalid.
  const { host, hostname } = parsed;
  const hosts = [host];
  if (hostname.includes(".") && !/^[\d.]+$/.test(hostname) && !hostname.startsWith("[")) {
    hosts.push(host.startsWith("www.") ? host.slice(4) : `www.${host}`);
  }
  const origins = hosts.flatMap((h) => [`https://${h}`, `http://${h}`]);
  await chrome.browsingData.removeServiceWorkers({ origins });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "clear-panel-workers" && typeof msg.url === "string") {
    clearPanelWorkers(sender, msg.url)
      .catch((err) => console.error("Patchtab:", err))
      .finally(() => sendResponse(true));
    return true;
  }
  if (msg?.type === "allow-tab" && Number.isInteger(msg.tabId)) {
    addTab(msg.tabId).then(() => sendResponse(true));
    return true; // keep the channel open for the async response
  }
  if (msg?.type === "share-token-cookies") {
    shareTokenCookies(sender)
      .catch((err) => console.error("Patchtab:", err))
      .finally(() => sendResponse(true));
    return true;
  }
});

chrome.tabs.onRemoved.addListener(removeTab);

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (!info.url) return;
  const stillOnHub =
    info.url.startsWith("chrome://newtab") || info.url.startsWith(EXTENSION_ORIGIN);
  if (!stillOnHub) removeTab(tabId);
});

// No reset on startup/install: session rules and storage.session are already
// cleared on browser restart and extension reload. Resetting here raced with
// hub tabs registering themselves at the same moment and wiped their rule.
