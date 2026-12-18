#!/usr/bin/env node
// End-to-end test for sites in panels, in a real (headless) Chromium with the
// extension loaded.
//
//     node scripts/test-panels.js
//
// Needs Playwright and its Chromium (not part of the extension):
//     npm install --no-save playwright && npx playwright install chromium
//
// It serves a small local site that refuses to be framed (X-Frame-Options: DENY
// and CSP frame-ancestors 'self') and registers a service worker that loads its
// pages itself, the way layers.to or Pinterest do. Then it checks that:
//   1. the site loads in a panel on every visit, and can't install its worker
//      there (panel-sw.js);
//   2. a panel already stuck behind such a worker gets it removed and loads
//      again (frame.js -> newtab.js -> background.js);
//   3. the site still installs its worker in a normal tab.
// Each check gets a fresh browser profile. Exits non-zero if any check fails.

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.error("Playwright isn't installed. Run:\n  npm install --no-save playwright && npx playwright install chromium");
  process.exit(2);
}

const ROOT = path.resolve(__dirname, "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "patchtab-test-"));
const LEFT_OUT = new Set([".git", ".claude", "dist", "landing", "node_modules", "scripts", "site", "store"]);

// ---------- The test site ----------

const SITE_PAGE = `<!doctype html><title>loading</title><h1 id="ok">Site loaded</h1>
<script>
  navigator.serviceWorker.register("/sw.js").then(
    () => (document.title = "registered"),
    (err) => (document.title = "refused: " + err.name),
  );
</script>`;

const SITE_WORKER = `
  self.addEventListener("install", () => self.skipWaiting());
  self.addEventListener("activate", (event) => event.waitUntil(clients.claim()));
  self.addEventListener("fetch", (event) => {
    if (event.request.mode === "navigate") event.respondWith(fetch(event.request));
  });`;

function startSite() {
  const server = http.createServer((req, res) => {
    const worker = req.url.startsWith("/sw.js");
    res.writeHead(200, {
      "Content-Type": worker ? "application/javascript" : "text/html",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "frame-ancestors 'self'",
      "Cache-Control": "no-store",
    });
    res.end(worker ? SITE_WORKER : SITE_PAGE);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

// ---------- The extension ----------

// A copy of the extension as the store build has it (no hot reload, which would
// reload the extension mid-test), at a fixed path so its id stays the same
// between launches. withBlocker: false leaves out panel-sw.js, standing in for an
// older Patchtab that let sites install a worker in panels.
function writeExtension(dir, { withBlocker = true } = {}) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.cpSync(ROOT, dir, { recursive: true, filter: (src) => !LEFT_OUT.has(path.relative(ROOT, src).split(path.sep)[0]) });
  const html = path.join(dir, "newtab.html");
  fs.writeFileSync(html, fs.readFileSync(html, "utf8").split("\n").filter((line) => !/dev-(reload|record)\.js/.test(line)).join("\n"));
  if (!withBlocker) {
    const file = path.join(dir, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    manifest.content_scripts = manifest.content_scripts.filter((script) => !script.js.includes("panel-sw.js"));
    fs.writeFileSync(file, JSON.stringify(manifest, null, 2));
  }
}

async function launch(extension, profile) {
  const context = await chromium.launchPersistentContext(profile, {
    headless: true,
    channel: "chromium", // the new headless mode, which can load extensions
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
  return { context, worker, id: new URL(worker.url()).host };
}

// Opens the hub with one panel showing siteUrl, and waits for the panel's page to
// load and finish trying to register its worker. Returns what happened.
async function visitHub(context, id, siteUrl, timeout = 15000) {
  const page = await context.newPage();
  const result = { loaded: false, blocked: false, title: "", workers: null };
  page.on("console", (msg) => {
    if (/frame-ancestors|X-Frame-Options/.test(msg.text())) result.blocked = true;
  });
  await page.goto(`chrome-extension://${id}/options.html`);
  await page.evaluate((url) => chrome.storage.local.set({ tree: { type: "leaf", id: "p1", url } }), siteUrl);
  await page.goto(`chrome-extension://${id}/newtab.html?hub`);

  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const frame = page.frames().find((f) => f.url().startsWith(siteUrl));
    const title = frame && (await frame.title().catch(() => ""));
    if (title && title !== "loading") {
      result.loaded = true;
      result.title = title;
      result.workers = await frame.evaluate(() => navigator.serviceWorker.getRegistrations().then((all) => all.length));
      break;
    }
    await page.waitForTimeout(250);
  }
  await page.close();
  return result;
}

// ---------- Checks ----------

const checks = [];
const check = (name, fn) => checks.push({ name, fn });
const expect = (ok, message) => {
  if (!ok) throw new Error(message);
};

check("a site with a service worker loads in a panel on every visit", async (siteUrl) => {
  const ext = path.join(TMP, "ext-fresh");
  writeExtension(ext);
  const { context, id } = await launch(ext, path.join(TMP, "profile-fresh"));
  try {
    for (let visit = 1; visit <= 3; visit++) {
      const r = await visitHub(context, id, siteUrl);
      expect(r.loaded, `visit ${visit}: the panel stayed blank`);
      expect(r.title === "refused: SecurityError", `visit ${visit}: the site's worker wasn't refused (${r.title})`);
      expect(r.workers === 0, `visit ${visit}: the panel has ${r.workers} service worker(s)`);
    }
  } finally {
    await context.close();
  }
});

check("a panel stuck behind a service worker loads again", async (siteUrl) => {
  const ext = path.join(TMP, "ext-stuck");
  const profile = path.join(TMP, "profile-stuck");

  writeExtension(ext, { withBlocker: false });
  let browser = await launch(ext, profile);
  try {
    const r = await visitHub(browser.context, browser.id, siteUrl);
    expect(r.loaded && r.title === "registered", `setup: the site didn't install its worker (${r.title || "blank"})`);
  } finally {
    await browser.context.close();
  }

  writeExtension(ext); // same path, so the same id and the same panel storage
  browser = await launch(ext, profile);
  try {
    const r = await visitHub(browser.context, browser.id, siteUrl);
    expect(r.blocked, "setup: the panel wasn't blocked at first, so nothing was tested");
    expect(r.loaded, "the panel stayed blank");
    expect(r.workers === 0, `the panel still has ${r.workers} service worker(s)`);
  } finally {
    await browser.context.close();
  }
});

check("the site still installs its service worker in a normal tab", async (siteUrl) => {
  const ext = path.join(TMP, "ext-tab");
  writeExtension(ext);
  const { context } = await launch(ext, path.join(TMP, "profile-tab"));
  try {
    const page = await context.newPage();
    await page.goto(siteUrl);
    await page.waitForFunction(() => document.title !== "loading");
    expect((await page.title()) === "registered", `the worker wasn't installed (${await page.title()})`);
  } finally {
    await context.close();
  }
});

// ---------- Run ----------

(async () => {
  const server = await startSite();
  const siteUrl = `http://127.0.0.1:${server.address().port}/`;
  let failed = 0;
  for (const { name, fn } of checks) {
    try {
      await fn(siteUrl);
      console.log(`ok    ${name}`);
    } catch (err) {
      failed++;
      console.log(`FAIL  ${name}\n      ${err.message}`);
    }
  }
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `\n${failed} of ${checks.length} failed` : `\nAll ${checks.length} passed`);
  process.exit(failed ? 1 : 0);
})();
