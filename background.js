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

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "allow-tab" && Number.isInteger(msg.tabId)) {
    addTab(msg.tabId).then(() => sendResponse(true));
    return true; // keep the channel open for the async response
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
