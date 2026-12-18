# Patchtab privacy policy

Last updated: 18 December 2026

Patchtab is a new tab page: it shows websites you choose side by side in panels. It has no account, no servers of its own, no analytics and no ads. Nothing it reads about you is sent anywhere, sold or shared.

## What Patchtab reads, and why

- **History, bookmarks and open tabs.** When you type in the search and address field (or pick a site for a panel), Patchtab suggests matching sites you've visited, bookmarked or have open, like Chrome's address bar. This is read from Chrome on your computer, only while you type, and is never stored by Patchtab or sent anywhere. You can turn suggestions off in Settings.
- **A picture of the new tab page.** When you drag a panel, Patchtab takes a screenshot of its own new tab page to draw the panel peeling off, and now and then a small one to tell which panels need a thin outline. These pictures stay in memory for the animation and are thrown away; they're never saved or sent.
- **Site icons.** Suggestions show each site's icon from Chrome's own icon cache.

## What Patchtab stores

- The layout of your panels and the address of the site in each one, and your settings. They're kept in your browser on this computer (`localStorage` and `chrome.storage.local`) and never leave it. Removing Patchtab removes them.

## What Patchtab changes

- **Sites in panels.** Many sites ask not to be shown inside another page. So that they can appear in a panel, Patchtab removes those instructions (the `X-Frame-Options` and `Content-Security-Policy` headers) only for pages loading inside panels of a tab that's showing Patchtab. Everywhere else, browsing is untouched.
- **Saving in panels.** Some sites protect saving with a security token cookie that Chrome holds back from a site shown inside another page, so saving would fail in a panel. When a site loads in a panel, Patchtab copies only that site's token cookie (one with "csrf" or "xsrf" in its name) into a copy that only pages inside Patchtab panels can see. The original cookie isn't changed, and the copy is never read for anything else, stored by Patchtab or sent anywhere.
- **Service workers.** Some sites install a background helper (a service worker) that would keep them from showing in a panel. Inside panels Patchtab doesn't let sites install one. If a panel still loads blank because of one, Patchtab removes that site's service worker, and only that site's; the site installs it again the next time you visit it.
- **Scrollbars.** Inside panels Patchtab hides scrollbars (scrolling still works). Outside panels its script does nothing.

## Who else sees what

- **The sites in your panels** load as they would in a normal tab, with your cookies, and their own privacy policies apply.
- **Searches** you type go to your default search engine, through Chrome.
- **Suggested sites.** While a site you've visited before is the suggestion Enter would open, Patchtab opens a connection to it ahead of time so it loads faster, as Chrome's address bar does. That site's server can see the connection, though no page is requested until you press Enter.

## Changes and questions

If this policy changes, the new version will be published here with a new date. Questions: open an issue at https://github.com/PavelLaptev/patchtab/issues.
