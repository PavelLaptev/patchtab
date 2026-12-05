// Dev-only recording mode, for screen recordings of the hub (the landing page's
// video). Not in the store build: scripts/package.sh leaves this file and its
// <script> tag in newtab.html out.
//
// The hub shrinks into a rounded box on a dark page, with room around it, so a
// panel can be dragged a little outside the box and still be in the shot.
//
// Turn it on and off with Alt+Shift+R (remembered for this hub), or open
// newtab.html?record. Options in the address: ?record=160 sets the room around
// the box in pixels (default 120), &light forces the light hub when the system
// is dark.

(() => {
  const KEY = "patchtab-record";
  const params = new URLSearchParams(location.search);
  const PAGE = "#1a1c1b"; // the landing page's background
  const RADIUS = 22; // the landing page's browser window

  // The hub's light colours (newtab.css :root), for &light on a dark system.
  const LIGHT = `
    --bg: #ffffff; --panel: #d9d9d9;
    --empty-light: #fafafa; --empty-dark: #ebebeb; --empty-shade: rgba(0, 0, 0, 0.04);
    --empty-num: #a2a2a2; --empty-hint: #ababab;
    --text: #111111; --muted: #6b6b6b; --accent: #111111; --accent-text: #ffffff;
    --dialog-bg: #ffffff; --field: #f2f2f2; --field-strong: #dcdcdc;
    --line: rgba(0, 0, 0, 0.08); --handle: rgba(0, 0, 0, 0.18); --pane-edge: rgba(0, 0, 0, 0.12);
    --bg-dip: #e2e2e2; --bg-peeled: #f5f5f5;
    --slot-fill: rgba(0, 0, 0, 0.045); --slot-edge: rgba(0, 0, 0, 0.07);
    --drop-label: linear-gradient(#727272, #b8b8b8);
    --gap-lit: rgba(255, 255, 255, 0.85); --gap-shade: rgba(0, 0, 0, 0.07);
    --imprint: 16%; --recede: brightness(0.93) saturate(0.9);
    color-scheme: light;`;

  const room = Number(params.get("record")) || Number(localStorage.getItem(`${KEY}-room`)) || 120;
  if (params.has("record") && Number(params.get("record"))) localStorage.setItem(`${KEY}-room`, room);

  const style = document.createElement("style");
  style.textContent = `
    html.recording { background: ${PAGE}; }
    html.recording body { padding: ${room + 8}px; }
    html.recording.record-light { ${LIGHT} }
    /* The box is a see-through hole in a wide dark shadow: inside it shows the page's
       own background (the hub's colour, which dips while a panel is held). The page
       keeps that colour, so the hub's check for panels that blend into it (the
       hairline around white sites) still works. */
    #record-frame { display: none; }
    html.recording #record-frame {
      display: block;
      position: fixed;
      inset: ${room}px;
      border-radius: ${RADIUS}px;
      box-shadow: 0 0 0 100vmax ${PAGE};
      pointer-events: none;
    }`;
  document.head.append(style);

  const frame = document.createElement("div");
  frame.id = "record-frame";
  document.body.prepend(frame);

  // What type-to-go and "Add a site" suggest while recording, in place of your own
  // history, tabs and bookmarks (newtab.js reads globalThis.hubPages). Earlier in the
  // list ranks higher.
  const SITES = [
    ["https://www.youtube.com/", "YouTube"],
    ["https://www.wikipedia.org/", "Wikipedia"],
    ["https://github.com/", "GitHub"],
    ["https://www.figma.com/", "Figma"],
    ["https://www.pinterest.com/", "Pinterest"],
    ["https://www.cosmos.so/", "Cosmos"],
    ["https://app.daily.dev/", "daily.dev | Where developers grow together"],
    ["https://dribbble.com/", "Dribbble - Discover the World's Top Designers"],
    ["https://www.behance.net/", "Behance :: For You"],
    ["https://www.are.na/", "Are.na"],
    ["https://www.theverge.com/", "The Verge"],
    ["https://news.ycombinator.com/", "Hacker News"],
    ["https://www.producthunt.com/", "Product Hunt – The best new products in tech."],
    ["https://open.spotify.com/", "Spotify – Web Player"],
    ["https://www.google.com/maps", "Google Maps"],
    ["https://unsplash.com/", "Unsplash: Beautiful Free Images & Pictures"],
    ["https://codepen.io/", "CodePen"],
    ["https://developer.mozilla.org/", "MDN Web Docs"],
    ["https://www.reddit.com/", "Reddit - The heart of the internet"],
    ["https://www.bbc.com/news", "BBC News"],
    ["https://www.nytimes.com/", "The New York Times"],
    ["https://weather.com/", "Weather Forecast and Conditions"],
    ["https://www.notion.so/", "Notion"],
    ["https://linear.app/", "Linear"],
    ["https://medium.com/", "Medium"],
    ["https://vercel.com/", "Vercel"],
    ["https://www.apple.com/", "Apple"],
    ["https://www.awwwards.com/", "Awwwards - Website Awards"],
  ].map(([url, title], i, all) => ({ url, title, visitCount: (all.length - i) * 4 }));

  function set(on) {
    globalThis.hubPages = on ? SITES : undefined;
    document.documentElement.classList.toggle("recording", on);
    document.documentElement.classList.toggle("record-light", on && params.has("light"));
    // The hub lays its panels out from the size of #split.
    window.dispatchEvent(new Event("resize"));
  }

  set(params.has("record") || localStorage.getItem(KEY) === "on");

  window.addEventListener("keydown", (event) => {
    if (!(event.altKey && event.shiftKey && event.code === "KeyR")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const on = !document.documentElement.classList.contains("recording");
    localStorage.setItem(KEY, on ? "on" : "off");
    set(on);
  }, true);

  // ---------- Autopilot ----------
  // For a looping video: a cursor works the real hub the way a person would. It
  // rests, takes a panel by its grip, drops it next to another panel, takes it back
  // to where it was, and drags the gap back to where it was, for two panels in turn;
  // then it splits the biggest panel from its menu, adds a site to the new one
  // (ADD_SITE) and deletes it. Each pass
  // ends exactly as it started (same panels, same sizes, cursor at the same spot), so
  // any one pass loops. Alt+Shift+P starts and stops it (or &autopilot in the address).
  //
  // With scripts/autopilot-mouse.py running it moves the real mouse (see "The real
  // mouse" below). Otherwise it draws its own cursor and sends the hub the same
  // pointer events a mouse would, ignoring and hiding the real mouse over the hub
  // (keep it outside the window, as sites still show it). Either way newtab.js's own
  // handlers do the rest, and it reads the layout from newtab.js's globals (tree,
  // slots, paneEls, dividerEls...).

  const POINTER = 7; // the drawn cursor's pointerId, apart from the real mouse's
  const STOP = Symbol("stop");
  let auto = null; // { stopped, start } while running
  let at = { x: 0, y: 0 }; // where the drawn cursor is
  let over = null; // the element under it
  let captured = null; // the element holding its pointer capture
  let pressed = false;

  // Cursors drawn after the macOS ones: [svg, hotspot x, hotspot y].
  const SHAPE = (body, w = 24, h = 24) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`;
  const OUTLINE = 'stroke-linejoin="round" stroke-linecap="round"';
  // ←|→ : a white outline under black strokes.
  const RESIZE_PATHS = '<path d="M12 5.5v13M4.5 12h5M14.5 12h5" fill="none"/><path d="M3 12l3.4-3.4v6.8zM21 12l-3.4-3.4v6.8z"/>';
  const RESIZE =
    `<g fill="#fff" stroke="#fff" stroke-width="4" ${OUTLINE}>${RESIZE_PATHS}</g>` +
    `<g fill="#000" stroke="#000" stroke-width="1.5" ${OUTLINE}>${RESIZE_PATHS}</g>`;
  const CURSORS = {
    arrow: [SHAPE(`<path d="M5 3v16.6l4.1-3.9 2.7 6.3 3-1.3-2.7-6.2h5.7z" fill="#000" stroke="#fff" stroke-width="1.5" ${OUTLINE}/>`, 24, 26), 5, 3],
    grab: [SHAPE(`<path d="M8.4 13.6V7c0-1.2 1.8-1.2 1.8 0v5.2V5.3c0-1.2 1.9-1.2 1.9 0v6.9V6c0-1.2 1.9-1.2 1.9 0v6.4-4.2c0-1.2 1.9-1.2 1.9 0v6.9c0 3.4-2 5.6-5 5.6h-.6c-1.8 0-3-.7-4-2.1l-2.6-3.8c-.6-.9.4-2 1.4-1.3z" fill="#fff" stroke="#000" stroke-width="1.1" ${OUTLINE}/>`), 12, 12],
    grabbing: [SHAPE(`<path d="M7.6 10.4c0-1.3 1.8-1.5 2.2-.4.2-1.3 2.2-1.4 2.5-.2.4-1.2 2.3-1.1 2.5.2.6-.9 2.3-.6 2.3.9v3.9c0 3-2 4.9-4.8 4.9h-.9c-2 0-3.2-.9-4.1-2.4l-1.2-2.1c-.5-.9.3-1.8 1.2-1.4l.3.2z" fill="#fff" stroke="#000" stroke-width="1.1" ${OUTLINE}/><path d="M9.8 10v2.2M12.3 9.8v2.3M14.8 10v2.2" stroke="#000" stroke-width="1" ${OUTLINE}/>`), 12, 13],
    "col-resize": [SHAPE(RESIZE), 12, 12],
    "row-resize": [SHAPE(`<g transform="rotate(90 12 12)">${RESIZE}</g>`), 12, 12],
  };

  const cursorStyle = document.createElement("style");
  cursorStyle.textContent = `
    #record-cursor {
      display: none;
      position: fixed;
      left: 0;
      top: 0;
      z-index: 2147483647;
      pointer-events: none;
      filter: drop-shadow(0 1px 1.2px rgba(0, 0, 0, 0.35));
    }
    #record-cursor svg { display: block; }
    html.autopilot #record-cursor { display: block; }
    html.autopilot, html.autopilot * { cursor: none !important; }`;
  document.head.append(cursorStyle);
  const cursor = document.createElement("div");
  cursor.id = "record-cursor";
  document.body.append(cursor);
  let shape = "";

  function cursorShape(el) {
    const body = document.body.classList;
    if (body.contains("swapping") || (pressed && captured?.closest?.(".grip"))) return "grabbing";
    if (body.contains("dragging-row")) return "col-resize";
    if (body.contains("dragging-col")) return "row-resize";
    if (el?.closest?.(".grip")) return "grab";
    const divider = el?.closest?.(".divider");
    if (divider) return divider.classList.contains("row") ? "col-resize" : "row-resize";
    return "arrow";
  }

  function drawCursor() {
    const next = cursorShape(captured || over);
    const [svg, hx, hy] = CURSORS[next];
    if (next !== shape) {
      shape = next;
      cursor.innerHTML = svg;
    }
    cursor.style.transform = `translate(${(at.x - hx).toFixed(2)}px, ${(at.y - hy).toFixed(2)}px)`;
  }

  // One pointer event from the drawn cursor, to whatever is under it (or holds its
  // capture), with pointerover/out as it crosses elements.
  function fire(type, x = at.x, y = at.y) {
    at = { x, y };
    if (real) {
      real.send({ pointermove: "m", pointerdown: "d", pointerup: "u" }[type], x, y);
      return;
    }
    const hit = captured || document.elementFromPoint(x, y) || document.documentElement;
    const base = {
      bubbles: true, cancelable: true, composed: true, view: window,
      clientX: x, clientY: y, screenX: screenX + x, screenY: screenY + y,
      pointerId: POINTER, pointerType: "mouse", isPrimary: true,
      button: type === "pointermove" ? -1 : 0,
      buttons: pressed ? 1 : 0,
      width: 1, height: 1,
    };
    if (hit !== over && !captured) {
      over?.dispatchEvent(new PointerEvent("pointerout", { ...base, relatedTarget: hit }));
      hit.dispatchEvent(new PointerEvent("pointerover", { ...base, relatedTarget: over }));
      over = hit;
    }
    hit.dispatchEvent(new PointerEvent(type, base));
    setHovered(captured || over);
    drawCursor();
  }

  function press(target) {
    pressed = true;
    if (target && !real) {
      // A press aimed at an element (a divider) that's only a few px wide.
      over = target;
      const base = { bubbles: true, cancelable: true, composed: true, view: window, clientX: at.x, clientY: at.y, pointerId: POINTER, pointerType: "mouse", isPrimary: true, button: 0, buttons: 1 };
      target.dispatchEvent(new PointerEvent("pointerdown", base));
      drawCursor();
    } else {
      fire("pointerdown");
    }
  }

  function release() {
    pressed = false;
    fire("pointerup");
    captured = null;
    drawCursor();
  }

  // A click where the drawn cursor is: down, a short press, up, click. With the real
  // mouse the system makes the click, a moment later (through the helper): it waits
  // for the page to get it, so what comes next sees what the click did.
  async function clickHere() {
    if (real) {
      let clicked = false;
      const seen = (event) => {
        if (event.isTrusted) clicked = true;
      };
      addEventListener("click", seen, true);
      try {
        press();
        await hold(between(70, 110));
        release();
        await waitFor(() => clicked, 2500); // a busy page (a site loading) can be slow
        if (!clicked) {
          const under = document.elementFromPoint(at.x, at.y);
          console.warn(`[autopilot] a click didn't arrive (on ${under?.tagName.toLowerCase()}.${under?.className})`);
        }
        await nextFrame();
      } finally {
        removeEventListener("click", seen, true);
      }
      return clicked;
    }
    press();
    await hold(between(70, 110));
    const target = captured || document.elementFromPoint(at.x, at.y);
    release();
    target?.dispatchEvent(new MouseEvent("click", {
      bubbles: true, cancelable: true, composed: true, view: window,
      clientX: at.x, clientY: at.y, button: 0, detail: 1,
    }));
    return true;
  }

  // :hover only follows the real mouse, so the page's hover styles (buttons lighting
  // up, tooltips) are copied onto .ap-hover, which follows the drawn cursor.
  let hoverSheet = null;
  let hovered = [];
  function splitSelectors(text) {
    const out = [];
    let depth = 0;
    let from = 0;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "(") depth++;
      else if (text[i] === ")") depth--;
      else if (text[i] === "," && !depth) out.push(text.slice(from, i)), (from = i + 1);
    }
    return [...out, text.slice(from)].map((s) => s.trim());
  }
  function hoverRules(rules) {
    let css = "";
    for (const rule of rules) {
      if (rule.cssRules?.length && !rule.selectorText) {
        const inner = hoverRules(rule.cssRules);
        if (inner && rule.conditionText) css += `@media ${rule.conditionText} {${inner}}`;
        continue;
      }
      if (!rule.selectorText?.includes(":hover")) continue;
      const selectors = splitSelectors(rule.selectorText)
        .filter((s) => s.includes(":hover"))
        .map((s) => `html.autopilot ${s.replaceAll(":hover", ".ap-hover")}`);
      css += `${selectors.join(", ")} { ${rule.style.cssText} }\n`;
    }
    return css;
  }
  function mirrorHover() {
    let css = "";
    for (const sheet of document.styleSheets) {
      if (sheet.ownerNode === hoverSheet) continue;
      try {
        css += hoverRules(sheet.cssRules);
      } catch {
        // another origin's sheet: nothing to copy
      }
    }
    hoverSheet ??= document.head.appendChild(document.createElement("style"));
    hoverSheet.textContent = css;
  }
  function setHovered(el) {
    const chain = [];
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) chain.push(n);
    for (const n of hovered) if (!chain.includes(n)) n.classList.remove("ap-hover");
    for (const n of chain) n.classList.add("ap-hover");
    hovered = chain;
  }

  // The hub captures the pointer on a grip or divider; for the drawn one, the
  // events are simply sent there.
  const realCapture = Element.prototype.setPointerCapture;
  Element.prototype.setPointerCapture = function (id) {
    if (auto && id === POINTER) {
      captured = this;
      return;
    }
    return realCapture.call(this, id);
  };

  // ----- The real mouse -----
  // With scripts/autopilot-mouse.py running, the autopilot moves and clicks with the
  // system's own pointer (for recorders such as Screen Studio, which follow it and
  // zoom in on its clicks), and the hub gets real events. Without it, a drawn cursor
  // sends the hub made-up ones.

  const HELPER = "ws://127.0.0.1:4819";
  let real = null; // { send, socket, offset, sent } while the real mouse is driven

  function connectHelper() {
    return new Promise((resolve) => {
      let socket;
      try {
        socket = new WebSocket(HELPER);
      } catch {
        resolve(null);
        return;
      }
      const timer = setTimeout(() => (socket.close(), resolve(null)), 800);
      socket.onerror = () => (clearTimeout(timer), resolve(null));
      socket.onopen = () => {
        clearTimeout(timer);
        resolve(socket);
      };
    });
  }

  // Page px to screen points. Estimated from the window, then measured from the real
  // pointer's first event over the page (browser zoom must be 100%).
  async function startReal(socket) {
    const offset = {
      x: screenX + (outerWidth - innerWidth) / 2,
      y: screenY + (outerHeight - innerHeight),
    };
    real = {
      socket,
      offset,
      sent: [],
      send(code, x, y) {
        const sx = x + offset.x;
        const sy = y + offset.y;
        real.sent.push([sx, sy]);
        if (real.sent.length > 8) real.sent.shift();
        if (socket.readyState === WebSocket.OPEN) socket.send(`${code} ${sx.toFixed(1)} ${sy.toFixed(1)}`);
      },
    };
    socket.onclose = () => {
      if (auto && !auto.stopped) console.info("[autopilot] stopped: the mouse helper quit");
      if (auto) auto.stopped = true;
    };
    // Measure on the frame's margin (page, not a site), or the hub's gap.
    const box = hubBox();
    const spot = { x: box.left + Math.min(40, box.width / 4), y: Math.max(6, box.top - room / 2) };
    let measured = null;
    const measure = (event) => {
      if (event.isTrusted && event.pointerType === "mouse") measured = event;
    };
    addEventListener("pointermove", measure, true);
    real.watching = false;
    fire("pointermove", spot.x - 3, spot.y);
    await nextFrame();
    fire("pointermove", spot.x, spot.y);
    await waitFor(() => measured, 600);
    removeEventListener("pointermove", measure, true);
    if (measured) {
      offset.x = measured.screenX - measured.clientX;
      offset.y = measured.screenY - measured.clientY;
    }
    real.sent = [];
    real.watching = true;
  }

  // Moving the mouse by hand stops it (the hub gets the moves the helper made, a few
  // frames late, and yours).
  addEventListener("pointermove", (event) => {
    if (!auto || !real?.watching || !event.isTrusted) return;
    const near = real.sent.some(([x, y]) => Math.hypot(event.screenX - x, event.screenY - y) < 40);
    if (!near && real.sent.length && !auto.stopped) {
      console.info(`[autopilot] stopped: the mouse moved by hand (to ${event.screenX}, ${event.screenY})`);
      auto.stopped = true;
    }
  }, true);

  // With the drawn cursor, the real mouse stays out of it.
  const swallow = (event) => {
    if (!auto || real || !event.isTrusted) return;
    event.stopImmediatePropagation();
    if (event.cancelable) event.preventDefault();
  };
  for (const type of [
    "pointerdown", "pointermove", "pointerup", "pointercancel", "pointerover", "pointerout",
    "pointerenter", "pointerleave", "mousedown", "mousemove", "mouseup", "click", "dblclick",
    "contextmenu", "wheel",
  ]) {
    window.addEventListener(type, swallow, { capture: true, passive: false });
  }

  // ----- Timing -----

  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const between = (a, b) => a + (b - a) * random();
  const check = () => {
    if (!auto || auto.stopped) throw STOP;
  };
  const nextFrame = () => new Promise((r) => requestAnimationFrame(r));
  async function hold(ms) {
    const end = performance.now() + ms;
    while (performance.now() < end) {
      check();
      await nextFrame();
    }
  }
  // Resting, the way a hand does: a slow wander of a few px.
  async function drift(ms, size = 2.5) {
    const from = { ...at };
    const start = performance.now();
    const phase = between(0, 6);
    for (let t = 0; t < ms; t = performance.now() - start) {
      check();
      const k = Math.min(1, t / 300);
      fire("pointermove",
        from.x + k * size * Math.sin(phase + t / 520),
        from.y + k * size * 0.8 * Math.sin(phase * 1.7 + t / 690));
      await nextFrame();
    }
  }
  async function waitFor(test, ms) {
    const end = performance.now() + ms;
    while (!test() && performance.now() < end) {
      check();
      await nextFrame();
    }
  }

  // A hand's move: a slight curve, slow out, fast across, slow in (minimum jerk).
  async function moveTo(x, y, { ms, bend } = {}) {
    const from = { ...at };
    const dx = x - from.x;
    const dy = y - from.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.5) return;
    const time = ms ?? Math.min(1050, Math.max(300, 240 + dist * 0.55));
    const off = (bend ?? between(-0.12, 0.12)) * dist;
    const nx = -dy / dist;
    const ny = dx / dist;
    const c1 = { x: from.x + dx * 0.3 + nx * off, y: from.y + dy * 0.3 + ny * off };
    const c2 = { x: from.x + dx * 0.72 + nx * off * 0.6, y: from.y + dy * 0.72 + ny * off * 0.6 };
    const start = performance.now();
    for (;;) {
      check();
      const t = Math.min(1, (performance.now() - start) / time);
      const e = t * t * t * (t * (6 * t - 15) + 10);
      const u = 1 - e;
      fire("pointermove",
        u * u * u * from.x + 3 * u * u * e * c1.x + 3 * u * e * e * c2.x + e * e * e * x,
        u * u * u * from.y + 3 * u * u * e * c1.y + 3 * u * e * e * c2.y + e * e * e * y);
      if (t === 1) return;
      await nextFrame();
    }
  }

  // ----- The hub -----

  const hubBox = () => split.getBoundingClientRect();
  const center = (r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  const shapeOf = (n) => (n.type === "leaf" ? n.id : `${n.dir}(${shapeOf(n.a)},${shapeOf(n.b)})`);
  function copyRatios(to, from) {
    if (to.type !== "split") return;
    to.ratio = from.ratio;
    copyRatios(to.a, from.a);
    copyRatios(to.b, from.b);
  }

  // The picture for the sheet, taken while the drawn cursor is off the panel (the
  // hub asks for it through globalThis.hubCapture when the panel is picked up).
  let picture = null;
  globalThis.hubCapture = () => {
    if (!picture) return undefined;
    const taken = Promise.resolve(picture);
    picture = null;
    return taken;
  };
  async function takePicture() {
    picture = null;
    if (!globalThis.chrome?.tabs?.captureVisibleTab || typeof canSnapshot === "undefined" || !canSnapshot) return;
    document.body.classList.add("capturing");
    try {
      await nextFrame();
      await nextFrame();
      const take = () => chrome.tabs.captureVisibleTab(chrome.windows.WINDOW_ID_CURRENT, { format: "jpeg", quality: 92 });
      picture = await take().catch(async (err) => {
        if (!/MAX_CAPTURE/i.test(String(err?.message ?? err))) throw err;
        await new Promise((r) => setTimeout(r, 600));
        return take();
      });
    } catch {
      picture = null;
    } finally {
      document.body.classList.remove("capturing");
    }
  }

  // Is the drawn cursor (about 22 × 26 px from its tip) over this rect?
  const cursorOn = (r) => at.x > r.left - 22 && at.x < r.right && at.y > r.top - 26 && at.y < r.bottom;

  // Take a panel by its grip: to its handle, which unfolds into the toolbar, onto
  // the grip, press.
  async function grab(id) {
    const pane = paneEls.get(id);
    const r = pane.getBoundingClientRect();
    // (The picture never has the real pointer in it, only the drawn one.)
    if (!real && cursorOn(r)) await moveTo(r.left + r.width / 2 + between(-50, 50), Math.max(4, r.top - 30));
    await takePicture();
    await moveTo(r.left + r.width / 2 + between(-10, 10), r.top + 6);
    await drift(420, 1.5); // the handle unfolds
    const grip = pane.querySelector(".grip").getBoundingClientRect();
    await moveTo(grip.left + grip.width / 2, grip.top + grip.height / 2, { ms: 280 });
    await hold(160);
    press();
    await hold(140);
  }

  // Where to aim for a drop zone (as zoneAt in newtab.js reads it), in page px.
  function aimAt(zone) {
    const box = hubBox();
    const { width: W, height: H } = box;
    const margin = HUB_EDGE + 14;
    const across = between(0.4, 0.6);
    if (zone.kind === "hub") {
      const p = {
        left: [HUB_EDGE * 0.4, H * across], right: [W - HUB_EDGE * 0.4, H * across],
        top: [W * across, HUB_EDGE * 0.4], bottom: [W * across, H - HUB_EDGE * 0.4],
      }[zone.side];
      return { x: box.left + p[0], y: box.top + p[1] };
    }
    const s = slots.get(zone.id);
    const inX = Math.min(s.w * 0.38, Math.max(s.w * 0.16, 70));
    const inY = Math.min(s.h * 0.38, Math.max(s.h * 0.16, 60));
    let x = s.x + s.w * across;
    let y = s.y + s.h * across;
    if (zone.side === "left") x = Math.max(s.x + inX, margin);
    if (zone.side === "right") x = Math.min(s.x + s.w - inX, W - margin);
    if (zone.side === "top") y = Math.max(s.y + inY, margin);
    if (zone.side === "bottom") y = Math.min(s.y + s.h - inY, H - margin);
    return { x: box.left + x, y: box.top + y };
  }

  const zoneHere = () => {
    if (!drag) return null; // zoneAt needs a held panel
    const box = hubBox();
    return zoneAt(at.x - box.left, at.y - box.top);
  };

  // Carry the held panel to a zone, rest there while the panels make room, let go.
  async function carry(zone) {
    // Pulls it off, down into the panel: clear of the hub's edge band (where resting
    // would preview a full-width row) while its picture is made.
    const box = hubBox();
    await moveTo(at.x + between(-10, 10), Math.max(at.y + 24, box.top + HUB_EDGE + 30), { ms: 240, bend: 0 });
    await waitFor(() => drag?.active, 1200);
    if (!drag?.active) {
      // Never picked up (or dropped early): let go; the pass puts the layout right.
      release();
      return;
    }
    let aim = aimAt(zone);
    await moveTo(aim.x, aim.y);
    // Panels that made room on the way may have moved the target: aim again.
    for (let i = 0; i < 2 && !sameZone(zoneHere(), zone); i++) {
      aim = aimAt(zone);
      await moveTo(aim.x, aim.y, { ms: 320 });
    }
    await drift(between(650, 850));
    release();
    await hold(between(900, 1100));
  }

  // Drag a gap so its split gets `ratio` again.
  async function resize(node, ratio) {
    const divider = dividerEls.get(node.id);
    if (!divider || Math.abs(node.ratio - ratio) < 0.004) return;
    const box = hubBox();
    const row = node.dir === "row";
    const size = (row ? node.rect.w : node.rect.h) - GAP;
    const along = (q) => (row ? box.left + node.rect.x : box.top + node.rect.y) + q * size + GAP / 2;
    const cross = row
      ? box.top + node.rect.y + node.rect.h * between(0.4, 0.6)
      : box.left + node.rect.x + node.rect.w * between(0.4, 0.6);
    const point = (q) => (row ? [along(q), cross] : [cross, along(q)]);
    await moveTo(...point(node.ratio));
    await drift(300, 0.6);
    fire("pointermove", ...point(node.ratio));
    press(divider);
    await hold(120);
    await moveTo(...point(ratio), { bend: 0, ms: 650 });
    await hold(150);
    release();
    node.ratio = ratio; // exactly, not to the nearest px
    layout();
    save();
  }

  // Where an element ends up once it's drawn at its full size and stops moving (a
  // folded toolbar is squashed into the handle, and unfolding slides its buttons
  // along), for up to `ms`.
  async function settled(el, ms = 1200) {
    const end = performance.now() + ms;
    let last = el.getBoundingClientRect();
    let still = 0;
    while (performance.now() < end && still < 6) {
      check();
      await nextFrame();
      const r = el.getBoundingClientRect();
      const full = r.height >= el.offsetHeight * 0.95 && r.width > 0;
      still = full && Math.abs(r.left - last.left) < 0.5 && Math.abs(r.top - last.top) < 0.5 ? still + 1 : 0;
      last = r;
    }
    return last;
  }

  // A panel's menu: onto its handle, which unfolds into the short toolbar, then the
  // menu button, which unfolds the rest. Null if it didn't open.
  async function openMenu(id) {
    const pane = paneEls.get(id);
    if (!pane) return null;
    const r = pane.getBoundingClientRect();
    await moveTo(r.left + r.width / 2 + between(-10, 10), r.top + 6);
    await drift(380, 1.5); // the handle unfolds
    // Until it has (the hub only sees the pointer once it's off the site and on the
    // handle): rest a little longer, then come at it again.
    for (let tries = 0; tries < 3 && !pane.classList.contains("revealed"); tries++) {
      await drift(300, 1.5);
      if (!pane.classList.contains("revealed")) await moveTo(r.left + r.width / 2 + between(-8, 8), r.top + between(3, 9), { ms: 160 });
    }
    const bar = pane.querySelector(".bar");
    const toggle = pane.querySelector(".bar .toggle");
    // One click only: a second one could land on the menu unfolding under it.
    const t = await settled(toggle);
    await moveTo(t.left + t.width / 2, t.top + t.height / 2, { ms: 300 });
    await hold(between(180, 260));
    await clickHere();
    await waitFor(() => bar.classList.contains("open"), 400);
    if (!bar.classList.contains("open")) {
      console.warn("[autopilot] a panel's menu didn't open; opening it directly");
      revealBar(pane);
      setBarOpen(bar, true);
    }
    await waitFor(() => bar.classList.contains("settled"), 900);
    await hold(between(150, 250));
    return pane;
  }

  // Click a toolbar button, resting on it long enough for its tooltip.
  async function clickButton(pane, action) {
    const button = pane.querySelector(`.bar [data-action="${action}"]`);
    const r = await settled(button);
    await moveTo(r.left + r.width / 2 + between(-2, 2), r.top + r.height / 2 + between(-2, 2), { ms: between(380, 520) });
    await drift(between(550, 700), 0.8);
    await clickHere();
  }

  // Typing into the focused field, a key at a time, the way the browser does it (a
  // key replaces the selection, here the address completed after the caret), so the
  // hub's suggestions answer each key.
  async function typeText(input, text) {
    for (const ch of text) {
      await hold(between(120, 220));
      input.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: ch, bubbles: true, cancelable: true }));
      const caret = input.selectionStart ?? input.value.length;
      input.value = input.value.slice(0, caret) + ch;
      input.setSelectionRange(input.value.length, input.value.length);
      input.dispatchEvent(new InputEvent("input", { inputType: "insertText", data: ch, bubbles: true }));
    }
  }

  // The site the autopilot adds to the new panel: what it types, from SITES.
  const ADD_SITE = "cosm"; // cosmos.so

  // An empty panel's "Add a site": click it, type the start of a site, take the
  // completed address, and give the site a few seconds to load.
  async function addSite(id) {
    const pane = paneEls.get(id);
    const r = pane?.querySelector(".empty")?.getBoundingClientRect();
    if (!r) return;
    await moveTo(r.left + r.width / 2 + between(-12, 12), r.top + r.height / 2 + between(-6, 10));
    await drift(between(600, 800)); // its "Add a site" hint slides in
    await clickHere();
    await waitFor(() => editor.open, 1000);
    if (!editor.open) {
      console.warn("[autopilot] the click didn't open Add a site; opening it directly");
      openEditor(id);
    }
    await hold(between(400, 550));
    await typeText(urlInput, ADD_SITE);
    await hold(between(800, 1000)); // the suggestions
    urlInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
    await waitFor(() => !editor.open, 600);
    await drift(between(3200, 3600)); // the site loads
  }

  // Split the biggest panel (right if it's wide, below if it's tall), add a site to
  // the new panel, then delete it: the layout is as it was.
  async function splitAndDelete() {
    const target = leaves(tree)
      .map((l) => ({ id: l.id, ...slots.get(l.id) }))
      .sort((a, b) => b.w * b.h - a.w * a.h)[0];
    if (!target) return;
    const before = shapeOf(tree);
    let pane = await openMenu(target.id);
    if (!pane) return;
    await clickButton(pane, target.w >= target.h * 1.1 ? "split-row" : "split-col");
    const parent = find(target.id)?.parent;
    const fresh = parent?.b;
    if (!fresh || fresh.type !== "leaf" || fresh.url) return; // didn't split; the pass puts it right
    await addSite(fresh.id);
    pane = await openMenu(fresh.id);
    if (pane) await clickButton(pane, "close"); // else the pass puts the layout back
    await hold(between(900, 1100));
    if (shapeOf(tree) !== before) console.warn("[autopilot] split and delete left a different layout");
  }

  // A panel that can be taken away and put back exactly: its neighbour is a single
  // panel (put it back on that panel's side) or it splits the whole hub (put it back
  // on the hub's edge).
  function movable() {
    const out = [];
    for (const leaf of leaves(tree)) {
      const { parent } = find(leaf.id);
      if (!parent) continue;
      const first = parent.a === leaf;
      const other = first ? parent.b : parent.a;
      if (other.type !== "leaf" && parent !== tree) continue;
      const side = parent.dir === "row" ? (first ? "left" : "right") : first ? "top" : "bottom";
      const back = other.type === "leaf" ? { kind: "tile", id: other.id, side } : { kind: "hub", side };
      const s = slots.get(leaf.id);
      out.push({ id: leaf.id, other: other.type === "leaf" ? other.id : null, back, ratio: parent.ratio, area: s.w * s.h });
    }
    return out.sort((a, b) => b.area - a.area).slice(0, 2);
  }

  // Next to the biggest other panel, on its far side from this one.
  function awayZone(move) {
    const s = slots.get(move.id);
    const others = leaves(tree)
      .filter((l) => l.id !== move.id && l.id !== move.other)
      .map((l) => ({ id: l.id, ...slots.get(l.id) }))
      .sort((a, b) => b.w * b.h - a.w * a.h);
    const t = others[0];
    if (!t) return { kind: "tile", id: move.other, side: { left: "right", right: "left", top: "bottom", bottom: "top" }[move.back.side] };
    const wide = t.w >= t.h;
    const side = wide
      ? s.x + s.w / 2 < t.x + t.w / 2 ? "right" : "left"
      : s.y + s.h / 2 < t.y + t.h / 2 ? "bottom" : "top";
    return { kind: "tile", id: t.id, side };
  }

  async function pass(start) {
    const box = hubBox();
    const rest = { x: box.left + box.width * 0.64, y: box.top + box.height * 0.74 };
    if (!at.x && !at.y) fire("pointermove", rest.x, rest.y);
    await moveTo(rest.x, rest.y);
    await hold(1000);
    for (const move of movable()) {
      await grab(move.id);
      await carry(awayZone(move));
      await moveTo(at.x + between(-60, 60), at.y + between(40, 90)); // a glance
      await hold(between(250, 450));
      await grab(move.id);
      await carry(move.back);
      const parent = find(move.id)?.parent;
      if (shapeOf(tree) !== shapeOf(start) || !parent) break;
      await resize(parent, move.ratio);
      await hold(between(250, 400));
    }
    if (shapeOf(tree) === shapeOf(start)) await splitAndDelete();
    // Whatever happened, the pass ends on the layout it started with.
    if (editor.open) editor.close();
    if (shapeOf(tree) !== shapeOf(start)) {
      tree = structuredClone(start);
      glide();
      render();
    } else {
      copyRatios(tree, start);
      layout();
    }
    save();
    await moveTo(rest.x, rest.y);
    await hold(1000);
  }

  async function run() {
    const start = structuredClone(tree);
    auto = { stopped: false, start };
    seed = 7;
    at = { x: 0, y: 0 };
    const socket = await connectHelper();
    try {
      if (socket) {
        console.info(`[autopilot] driving the real mouse (scripts/autopilot-mouse.py); adds "${ADD_SITE}" to the split panel`);
        await startReal(socket);
      } else {
        document.documentElement.classList.add("autopilot");
        mirrorHover();
      }
      for (;;) await pass(start);
    } catch (err) {
      if (err !== STOP) console.error("[autopilot]", err);
    }
    if (pressed) release();
    if (drag) endDrag(true);
    if (editor.open) editor.close();
    tree = structuredClone(start);
    render();
    save();
    if (real) {
      real.socket.onclose = null;
      real.socket.close();
      real = null;
    }
    setHovered(null);
    auto = null;
    picture = null;
    over = null;
    document.documentElement.classList.remove("autopilot");
  }

  function toggleAutopilot() {
    if (auto) auto.stopped = true;
    else if (typeof tree !== "undefined" && leaves(tree).length > 1 && !maxId) run();
  }

  window.addEventListener("keydown", (event) => {
    if (!(event.altKey && event.shiftKey && event.code === "KeyP")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    toggleAutopilot();
  }, true);
  // &autopilot=20 waits 20 s first (time to start the screen recording).
  if (params.has("autopilot")) setTimeout(toggleAutopilot, (Number(params.get("autopilot")) || 1.5) * 1000);
})();
