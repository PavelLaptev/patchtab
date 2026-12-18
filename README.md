# Patchtab

A Chrome extension that turns the new tab page into a tiled hub of live websites.

**[Add Patchtab to Chrome](https://chromewebstore.google.com/detail/patchtab/glcdbalkeghepeofoncficepclopbdgl)** · [Try the demo](https://pavellaptev.me/patchtab/)

- Start from a 3-panel layout (one large panel on the left, two stacked on the right)
- Split any panel right or below, as many times as you like
- Drag the gaps to resize; double-click a gap to even out both sides
- A small handle shows in the middle of the top edge of the panel under the pointer. Rest the pointer on it and it unfolds in place into the toolbar (the site doesn't move), so the toolbar only covers the site when you ask for it: a drag grip and a menu button that unfolds change site or, in an empty panel, add site (the same field and suggestions as type-to-go), maximize, split below, split right, delete and settings
- Drag a panel by its grip handle. It peels off the page like a sticker, bends like stiff paper while you drag it, and presses back down from the grab point outward when you drop it, its edges fluttering down like paper (a WebGL mesh drawn from a snapshot of the panel; the live site comes back once it has stuck). Chrome won't let extensions take snapshots of `chrome://newtab`, so a new tab moves itself to the extension's own address (`chrome-extension://<id>/newtab.html?hub`). The address bar shows that address instead of being empty. Rest over a target for a moment and the other panels make room right away, showing the result before you drop (no site reloads); Esc puts them back:
  - another panel → takes the half on the side nearest the pointer
  - outer edge of the hub → becomes a full-height column or full-width row
  - Esc, or dropping it back on its own spot, cancels
- Start typing anywhere on the hub (right after ⌘T works too) to search or go to a site: Enter opens it in this tab, ⌘Enter (Ctrl+Enter) in a new tab, Esc closes. Pasting works the same way. Words go to your default search engine. Sites you've visited, bookmarked or have open in another tab that match show under the field (your everyday sites first, so "yo" finds YouTube) (↑↓ to choose, and the field shows the chosen address), and the best match's site completes what you type, as in Chrome's address bar (Backspace drops the completion); they're read from Chrome on your computer, nothing is sent anywhere
- Built-in panels: type "clock" when adding or changing a panel's site and pick **Clock** for a live clock: the current hour, minute and second rest in a pile of their recent past, and each new number pops in place inside it (it comes with the extension, in `widgets/`, with its physics library, Matter.js, in `widgets/vendor/`). Typing while it has focus opens type-to-go, as on the hub
- Scrollbars are hidden inside panels (scrolling still works)
- Settings: the sliders button in a panel's unfolded toolbar, or **Extension options** in `chrome://extensions` (or right-click the extension's icon → **Options**). Turn off suggestions, fancy animations or the keyboard hints, or reset the panels. Changes apply to every open new tab at once. With fancy animations off, panels move as plain tiles and new tabs stay on `chrome://newtab`, so the browser's own address bar has the cursor (the next new tab you open)
- A new hub opens with a tutorial panel that ticks off its steps as you move a panel, add a site, split one and type; pointing at a step shows where to do it. **Close the tutorial** empties its panel, and typing "tutorial" when adding a site brings it back
- Layout and sites are saved between tabs and browser restarts

Most sites refuse to load inside another page (`X-Frame-Options` / CSP `frame-ancestors`).
The extension removes those headers **only for frames inside tabs showing the hub**, so normal
browsing keeps its clickjacking protection.

Sites with a service worker would get around that: the worker loads the panel's page itself,
Chrome doesn't count its request as the panel's, and the headers stay. So `panel-sw.js` stops
sites in panels from installing a service worker and removes any they have there (only the panel's
copy; normal tabs keep theirs). A panel that was already stuck is spotted when it loads without
its page checking in (`frame.js`); the site's service worker is then removed and the panel loads
again.

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose this folder.
3. Open a new tab. If Chrome asks whether to keep the new tab change, choose **Keep it**.

## Development

When loaded unpacked, `dev-reload.js` watches the extension's files and hot reloads:

| File changed | Result |
| --- | --- |
| `newtab.css` | Styles swap in place; panels stay loaded |
| `newtab.html`, `newtab.js`, `mesh.js`, `redirect.js`, `settings.js`, `settings.css`, `widgets/clock.*` | The page reloads |
| `manifest.json`, `background.js`, `frame.js`, `panel-sw.js` | The extension reloads |

Remove the `dev-reload.js` script tag from `newtab.html` to turn it off.

### Testing

`node scripts/test-panels.js` loads the extension in a headless Chromium and checks that a site with a service worker (served locally, refusing to be framed) loads in a panel on every visit, that a panel already stuck behind such a worker loads again, and that the site still installs its worker in a normal tab. It takes a few seconds and needs Playwright, which isn't part of the extension:

```bash
npm install --no-save playwright && npx playwright install chromium
```

For screen recordings (the landing page's video), `dev-record.js` has a recording mode: the hub sits in a rounded box on the landing page's dark background, with room around it so a held panel can go past the box's edge. Press Alt+Shift+R in the hub to turn it on or off (it's remembered), or open `newtab.html?record`. `?record=160` sets the room in pixels (default 120), and `&light` forces the light hub on a dark system. While it's on, type-to-go suggests a set list of well-known sites instead of your history, and the hot reload pauses. For a looping video, Alt+Shift+P (or `&autopilot` in the address) starts an autopilot: it drags two panels away and back and drags the gap back, then splits the biggest panel from its menu, adds a site to the new one (Cosmos, `ADD_SITE` in `dev-record.js`) and deletes it, so each pass ends exactly as it began; press it again to stop. On its own it draws its cursor in the page. For a recorder that follows the real pointer (Screen Studio), first run `python3 scripts/autopilot-mouse.py` in a terminal that has Accessibility access (System Settings → Privacy & Security → Accessibility): the autopilot then moves and clicks with the real mouse, and moving the mouse yourself stops it. Keep the browser zoom at 100%. Like `dev-reload.js`, these are left out of the store build.

## Website demo

`site/` is the website: a live demo where the page is the hub itself, running the extension's own `newtab.html`, `newtab.css`, `newtab.js` and `mesh.js`. It starts like a new hub, with the tutorial (`widgets/tutorial.html`, the same panel the extension opens with). Because a website can't embed most real sites, the demo's other panels hold the extension's built-in clock, or a stand-in card for any other site (`site/pages/stand-in.html`). In a narrow window its panels start stacked; phones, touch tablets and short windows get a short note instead.

- `site/boot.js` takes the markup from `newtab.html` and loads the scripts, so the demo never drifts from the extension.
- `site/demo.js` sets `globalThis.hubDemo` (its storage key, pictures of its pages for the bending sheet, its suggestions, the stand-in for other sites) and gives the stand-in card the store link.
- The Chrome Web Store link lives in `site/demo.js` (`CHROME_STORE_URL`), and on the landing page: its two "Add to Chrome" buttons and the video of the hub.

The repository root's `index.html` is the landing page: one screen with no scrolling, and links to the demo. Its styles, fonts, the looping video of the hub (`landing/video/`: a seamless loop of the autopilot, recorded in recording mode, as AV1 WebM with an H.264 MP4 fallback and a poster) and the animated WebGL icon beside the wordmark (`landing/metal-logo.js`, which starts from the icon's own SVG) live in `landing/`. Without WebGL the icon falls back to `icons/patchtab/icon.svg`.

For work on the website, `python3 scripts/dev-server.py` serves the repository root on port 4818 with hot reload: a CSS change swaps the styles in place, and any other change reloads the page.

To try it, serve the repository root and open `/site/`:

```bash
python3 -m http.server 4818
```

It can be published as is, for example with GitHub Pages serving the repository root.

## Publishing

`scripts/package.sh` builds the zip for the Chrome Web Store (`dist/patchtab-<version>.zip`): only the extension's own files, without the website, this README or the dev hot reload. What to fill in on the store (description, permission reasons, privacy answers) is in [STORE.md](STORE.md); the privacy policy is [PRIVACY.md](PRIVACY.md).

## Known limits

- Some sign-in flows (e.g. "Sign in with Google") refuse to run inside a frame. Sign in once in a normal tab, then reload the panel.
- If third-party cookies are blocked in Chrome, some sites will appear logged out inside panels.
