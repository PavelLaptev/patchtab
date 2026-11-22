# Split New Tab

A Chrome extension that turns the new tab page into a tiled hub of live websites.

- Start from a 3-panel layout (one large panel on the left, two stacked on the right)
- Split any panel right or below, as many times as you like
- Drag the gaps to resize; double-click a gap to even out both sides
- Hover a panel's top edge for controls: change site, reload, open in new tab, maximize, split, close
- Layout and sites are saved between tabs and browser restarts

Most sites refuse to load inside another page (`X-Frame-Options` / CSP `frame-ancestors`).
The extension removes those headers **only for frames inside tabs showing the hub**, so normal
browsing keeps its clickjacking protection.

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose this folder.
3. Open a new tab. If Chrome asks whether to keep the new tab change, choose **Keep it**.

## Development

When loaded unpacked, `dev-reload.js` watches the extension's files and hot reloads:

| File changed | Result |
| --- | --- |
| `newtab.css` | Styles swap in place; panels stay loaded |
| `newtab.html`, `newtab.js` | The page reloads |
| `manifest.json`, `background.js` | The extension reloads |

Remove the `dev-reload.js` script tag from `newtab.html` to turn it off.

## Known limits

- Some sign-in flows (e.g. "Sign in with Google") refuse to run inside a frame. Sign in once in a normal tab, then reload the panel.
- If third-party cookies are blocked in Chrome, some sites will appear logged out inside panels.
