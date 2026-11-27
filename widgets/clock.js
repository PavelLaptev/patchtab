// A rounded-rectangle dial shaped to the panel: a band of ticks radiating from the
// centre between two rounded rectangles, wide numerals at the quarters, plain
// line hands and a bold centre.
const NS = "http://www.w3.org/2000/svg";
const svg = document.getElementById("clock");
// Ink and soft grey come from the page's colours (light or dark).
let INK = "#111", SOFT = "#a2a2a2", SECOND = "#d7ff3a";
const el = (tag, attrs, parent = svg) => {
  const n = document.createElementNS(NS, tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  parent.appendChild(n);
  return n;
};
let hands = null;
// Line widths in px: the same at any panel size.
const W = { tick: 1, hourTick: 3, quarter: 4, hour: 6, minute: 4, second: 2, tail: 18 };

// Distance from the centre along (dx, dy) to the edge of a rounded rectangle of
// half-size (hw, hh) and corner radius r (bisection on its signed distance).
function reach(hw, hh, r, dx, dy) {
  const sd = (x, y) => {
    const qx = Math.abs(x) - (hw - r), qy = Math.abs(y) - (hh - r);
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  };
  let lo = 0, hi = Math.hypot(hw, hh);
  for (let i = 0; i < 28; i++) { const mid = (lo + hi) / 2; if (sd(dx * mid, dy * mid) < 0) lo = mid; else hi = mid; }
  return lo;
}

function draw() {
  const w = innerWidth, h = innerHeight, cx = w / 2, cy = h / 2, m = Math.min(w, h);
  const css = getComputedStyle(document.documentElement);
  INK = css.getPropertyValue("--ink").trim() || INK;
  SOFT = css.getPropertyValue("--soft").trim() || SOFT;
  SECOND = css.getPropertyValue("--second").trim() || SECOND;
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  svg.innerHTML = "";

  // The tick band: from an inner rounded rectangle out to the outer one.
  const margin = m * 0.04, band = m * 0.085;
  // Square corners: the band's outline stays crisp, only a hint of rounding outside.
  const ohw = w / 2 - margin, ohh = h / 2 - margin, orad = m * 0.015;
  const ihw = ohw - band, ihh = ohh - band, irad = 0.5;
  const TICKS = 120;
  for (let i = 0; i < TICKS; i++) {
    const a = (i / TICKS) * Math.PI * 2, dx = Math.sin(a), dy = -Math.cos(a);
    const hour = i % 10 === 0, quarter = i % 30 === 0;
    if (quarter) continue; // the quarters get a short, bold dash and a numeral instead
    const r0 = reach(ihw, ihh, irad, dx, dy), r1 = reach(ohw, ohh, orad, dx, dy);
    el("line", { x1: cx + dx * r0, y1: cy + dy * r0, x2: cx + dx * r1, y2: cy + dy * r1,
      stroke: hour ? INK : SOFT, "stroke-width": hour ? W.hourTick : W.tick, "stroke-linecap": "butt" });
  }
  // Quarters: a bold dash in the band and a wide numeral just inside it.
  const size = Math.max(12, m * 0.07);
  for (const [k, label] of [[0, "12"], [3, "3"], [6, "6"], [9, "9"]]) {
    const a = (k / 12) * Math.PI * 2, dx = Math.sin(a), dy = -Math.cos(a);
    const r0 = reach(ihw, ihh, irad, dx, dy), r1 = reach(ohw, ohh, orad, dx, dy);
    el("line", { x1: cx + dx * (r0 + band * 0.25), y1: cy + dy * (r0 + band * 0.25), x2: cx + dx * r1, y2: cy + dy * r1,
      stroke: INK, "stroke-width": W.quarter });
    const t = r0 - size * (k % 6 === 0 ? 0.9 : 1.1);
    const x = cx + dx * t, y = cy + dy * t;
    // A touch wider than the system font's natural shape.
    const g = el("g", { transform: `translate(${x} ${y}) scale(1.12 1)` });
    const n = el("text", { x: 0, y: 0, "text-anchor": "middle", "dominant-baseline": "central", class: "num", "font-size": size }, g);
    n.textContent = label;
  }

  // Hands: each reaches a fixed share of the way to the tick band in the direction
  // it points, so they're longer toward the long sides of the dial.
  const s = Math.max(1.2, m * 0.007); // stem half-width
  const minute = el("path", { fill: INK });
  const hour = el("path", { fill: INK });
  const second = el("path", { fill: SECOND });
  el("circle", { cx, cy, r: Math.max(5, m * 0.034), fill: INK });
  // Stop short of the numerals, which sit just inside the band.
  hands = { minute, hour, second, cx, cy, s, reachIn: (dx, dy) => reach(ihw, ihh, irad, dx, dy), clear: size * 1.7 };
}

// A plain line from the centre, pointing up (turned into place afterwards).
const linePath = (cx, cy, sw, len, tail = 0) =>
  `M ${cx - sw} ${cy + tail} L ${cx - sw} ${cy - len} L ${cx + sw} ${cy - len} L ${cx + sw} ${cy + tail} Z`;

function frame() {
  const d = new Date(), mi = d.getMinutes() + (d.getSeconds() + d.getMilliseconds() / 1000) / 60, hr = (d.getHours() % 12) + mi / 60;
  const { minute, hour, second, cx, cy, s, reachIn, clear } = hands;
  const ma = (mi / 60) * Math.PI * 2, ha = (hr / 12) * Math.PI * 2;
  const mReach = reachIn(Math.sin(ma), -Math.cos(ma)), hReach = reachIn(Math.sin(ha), -Math.cos(ha));
  const mLen = Math.min(mReach * 0.86, mReach - clear), hLen = Math.min(hReach * 0.58, (mReach - clear) * 0.7);
  minute.setAttribute("d", linePath(cx, cy, W.minute / 2, mLen));
  minute.setAttribute("transform", `rotate(${mi * 6} ${cx} ${cy})`);
  hour.setAttribute("d", linePath(cx, cy, W.hour / 2, hLen));
  hour.setAttribute("transform", `rotate(${hr * 30} ${cx} ${cy})`);
  // The second hand: a hairline with a short tail, ticking once a second.
  const sa = (d.getSeconds() / 60) * Math.PI * 2, sReach = reachIn(Math.sin(sa), -Math.cos(sa));
  second.setAttribute("d", linePath(cx, cy, W.second / 2, Math.min(sReach * 0.92, sReach - clear), W.tail));
  second.setAttribute("transform", `rotate(${d.getSeconds() * 6} ${cx} ${cy})`);
  requestAnimationFrame(frame);
}

draw();
addEventListener("resize", draw);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", draw);
requestAnimationFrame(frame);

// Typing in here works like typing on the hub: it goes to type-to-go (the hub and
// this page share an origin, the extension's or the website's).
addEventListener("keydown", (e) => {
  if (e.key.length !== 1 || e.metaKey || e.ctrlKey || e.altKey) return;
  e.preventDefault();
  parent.postMessage({ type: "hub-key", key: e.key }, location.origin);
});
