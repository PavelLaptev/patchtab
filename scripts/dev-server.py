#!/usr/bin/env python3
"""Dev server for the website (landing page at /, demo at /site/) with hot reload.

    python3 scripts/dev-server.py [port]      # default 4818

Serves the repository root with caching turned off, and adds a small reload
script to every HTML page. When a file in the repository changes:
  - a .css file   -> stylesheets are swapped in place, no page reload
  - anything else -> the page reloads

Python standard library only. Not part of the extension or the published site.
"""

import http.server
import os
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
IGNORE_DIRS = {".git", "dist", "node_modules", "store", ".claude"}
POLL_SECONDS = 0.3

CLIENT = b"""// Added by scripts/dev-server.py; not in the real site.
// Only the top page listens (each listener holds a connection open, and the
// browser allows just six per host); it updates same-origin frames too.
(() => {
  if (window.top !== window) return;
  const docs = (doc) => [doc, ...[...doc.querySelectorAll("iframe")].flatMap((frame) => {
    try { return frame.contentDocument ? docs(frame.contentDocument) : []; } catch { return []; }
  })];
  const events = new EventSource("/__dev/events");
  events.addEventListener("css", () => {
    for (const doc of docs(document)) {
      for (const link of doc.querySelectorAll('link[rel="stylesheet"]')) {
        const url = new URL(link.href);
        url.searchParams.set("v", Date.now());
        link.href = url.href;
      }
    }
    console.info("[dev-server] styles updated");
  });
  events.addEventListener("reload", () => location.reload());
})();
"""
TAG = b'<script src="/__dev/client.js"></script>'

changes = threading.Condition()
version = 0
kind = "reload"


def snapshot():
    files = {}
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = [d for d in dirnames if d not in IGNORE_DIRS and not d.startswith(".")]
        for name in filenames:
            if name.startswith(".") or name.endswith((".pyc", ".swp", "~")):
                continue
            path = os.path.join(dirpath, name)
            try:
                files[path] = os.stat(path).st_mtime_ns
            except OSError:
                pass
    return files


def watch():
    global version, kind
    last = snapshot()
    while True:
        time.sleep(POLL_SECONDS)
        now = snapshot()
        if now == last:
            continue
        changed = {p for p in now.keys() | last.keys() if now.get(p) != last.get(p)}
        last = now
        rel = sorted(os.path.relpath(p, ROOT) for p in changed)
        with changes:
            kind = "css" if all(p.endswith(".css") for p in rel) else "reload"
            version += 1
            changes.notify_all()
        print(f"[dev-server] {kind}: {', '.join(rel)}", flush=True)


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        pass  # keep the terminal for change messages

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/__dev/client.js":
            return self.send_bytes(CLIENT, "text/javascript")
        if path == "/__dev/events":
            return self.stream_events()

        target = Path(self.translate_path(self.path))
        if target.is_dir():
            if not path.endswith("/"):
                return super().do_GET()  # let it redirect to the slash URL
            target = target / "index.html"
        if target.suffix == ".html" and target.is_file():
            html = target.read_bytes()
            at = html.lower().rfind(b"</body>")
            html = html[:at] + TAG + html[at:] if at != -1 else html + TAG
            return self.send_bytes(html, "text/html; charset=utf-8")
        return super().do_GET()

    def send_bytes(self, body, content_type):
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def stream_events(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        seen = version
        try:
            self.wfile.write(b": connected\n\n")
            self.wfile.flush()
            while True:
                with changes:
                    changes.wait_for(lambda: version != seen, timeout=15)
                    current, current_kind = version, kind
                if current == seen:
                    self.wfile.write(b": ping\n\n")  # keeps the connection open
                else:
                    seen = current
                    self.wfile.write(f"event: {current_kind}\ndata: {current}\n\n".encode())
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 4818
    threading.Thread(target=watch, daemon=True).start()
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.daemon_threads = True
    print(f"[dev-server] http://localhost:{port}/  (demo: /site/), hot reload on", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
