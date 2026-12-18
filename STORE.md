# Chrome Web Store listing

What to paste into the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole) for Patchtab. Build the package with `scripts/package.sh` (it writes `dist/patchtab-<version>.zip`).

## Package

- **File:** `dist/patchtab-1.1.3.zip`
- **Version:** from `manifest.json` (bump it for every new upload)

## Store listing

**Name:** Patchtab (from the manifest)

**Summary** (from the manifest, 132 characters at most):
Your new tab as panels of the sites you use, side by side. Peel a panel off and stick it anywhere.

**Description:**

Patchtab turns your new tab into live panels of the sites you use every day, side by side: your inbox next to your calendar, a doc next to its notes, music in the corner.

• Real sites, side by side. Each panel holds a working site, signed in as you. Patchtab remembers your layout across tabs and restarts.
• Peel it off, stick it anywhere. Grab a panel by its handle and it peels off the page like a sticker. The other panels make room as you move it; let go and it presses back down.
• Split, resize, rearrange. Split any panel right or below, drag the gaps to resize, and double-click a gap to even out both sides. A panel's menu also maximises or deletes it.
• Just type. Start typing anywhere on the page, even right after opening a new tab, to search or go to a site. The sites you visit most, have bookmarked or have open come up first, and the address completes as you type.
• A clock that's fun to watch. Type "clock" when picking a site for a panel: the current hour, minute and second pop up in a pile of their recent past.
• Learn it in a minute. A new tab starts with a short tutorial that ticks off each step as you try it.
• Make it yours. Turn suggestions, animations and keyboard hints on or off, or start over with fresh panels.

No account, no tracking. Your history and bookmarks are only read on your computer to suggest sites, and never leave it.

Some sites don't allow being shown inside another page, and a few sign-in pages (like "Sign in with Google") only work in a normal tab: sign in there once, then reload the panel.

**Category:** Productivity → Workflow & Planning
**Language:** English

**Graphics:**
- Store icon: `icons/patchtab/icon-128.png`
- Screenshots (1280×800, no transparency): `store/patchtab-1.png` … `store/patchtab-5.png`
- Small promo tile (440×280): `store/promo-small.png`
- Source: the "Store slides" page in the Figma file

**Links:**
- Homepage: https://github.com/PavelLaptev/patchtab (once public) or the website
- Support: https://github.com/PavelLaptev/patchtab/issues

## Privacy practices

**Single purpose:**
Patchtab replaces the new tab page with the user's chosen websites shown side by side in panels, which they can rearrange, split and search from.

**Permission justifications:**

| Permission | Why |
| --- | --- |
| `storage` | Saves the user's panel layout (the address of the site in each panel) and their settings on their computer. |
| `declarativeNetRequest` | Many sites send `X-Frame-Options` or a `Content-Security-Policy` `frame-ancestors` header, which stops them loading in a panel. Patchtab removes those two response headers only for sub-frames inside tabs that are currently showing the Patchtab new tab (a session rule limited to those tab IDs, removed as soon as the tab goes elsewhere or closes). Normal browsing keeps the headers. |
| `cookies` | Some sites (Pinterest, for example) protect saving with a CSRF token cookie set as `SameSite=Lax`, which Chrome holds back from a site shown inside a panel, so every save fails. When a site loads in a Patchtab panel, Patchtab copies only that site's token cookies (names containing `csrf` or `xsrf`) into a partitioned copy that only frames inside the Patchtab new tab can see. The original cookie isn't changed, and no cookie is read for any other purpose, stored by Patchtab or sent anywhere. |
| `browsingData` | Some websites install a service worker. Inside a Patchtab panel, that worker can load the site's page itself, which keeps the site's X-Frame-Options / frame-ancestors headers in place, so the panel stays blank. When Patchtab detects that a panel loaded blank this way, it calls chrome.browsingData.removeServiceWorkers for that one site's address only (with and without "www."), then reloads the panel. It is used for nothing else: no other browsing data is removed, no data is read, stored or sent anywhere, and the site installs its service worker again the next time the user visits it. |
| `search` | Words typed into Patchtab's search field are searched with the user's default search engine through `chrome.search.query`, as in the address bar. |
| `history` | While the user types, Patchtab suggests matching sites they've visited, like the address bar. Read locally, only while typing; never stored by Patchtab or sent anywhere. Can be turned off in Settings. |
| `bookmarks` | The same suggestions include matching bookmarks. Read locally, never sent. |
| `favicon` | Shows each suggested site's icon from Chrome's own favicon cache. |
| Host permission `<all_urls>` | The sites in panels can be any site the user picks, so: the header rule above needs host access to them; the content script `frame.js` hides scrollbars inside panels, asks for the site's token cookie to be shared with the panel and tells the Patchtab page the panel loaded, and `panel-sw.js` stops sites inside panels from installing a service worker (both exit at once in any page that isn't inside a Patchtab panel); `chrome.tabs.captureVisibleTab` takes a picture of Patchtab's own new tab page for the drag animation (`activeTab` can't be used on the new tab page); and open tabs' titles and addresses are read for suggestions. |

**Remote code:** No. All code is in the package.

**Data usage** (what the form calls collecting):
Patchtab doesn't send any user data off the computer. It reads web history (history, bookmarks, open tabs' addresses and titles) on the device to show suggestions. If you're unsure, tick **Web history** and explain it's only read locally for suggestions; then certify all three statements (not sold, not used for unrelated purposes, not used for creditworthiness).

**Privacy policy URL:** a public address for `PRIVACY.md`, for example https://github.com/PavelLaptev/patchtab/blob/main/PRIVACY.md once the repo is public and merged, or a page on the website.

## After it's approved

Put the listing's address in `site/demo.js` (`CHROME_STORE_URL`) and the "Add to Chrome" links in `widgets/tutorial.html` and `site/pages/stand-in.html` (done).
