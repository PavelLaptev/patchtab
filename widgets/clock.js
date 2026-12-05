// A pile clock. The current hour, minute and second are big black shapes resting in
// a pile of their recent past: hours are circles, minutes filled pills, seconds
// outlined pills, each kind a shade of grey that pales with age. When a value
// changes, the new number grows in place inside the pile, like a kernel popping, and
// pushes the old one aside as it shrinks and turns grey; the oldest of each kind
// shrinks away. Physics: Matter.js (vendor/matter.min.js).
const { Engine, Bodies, Body, Composite, Query } = Matter;
const canvas = document.getElementById("clock");
const ctx = canvas.getContext("2d");
const calm = matchMedia("(prefers-reduced-motion: reduce)");

const FILL = 0.64;          // share of the panel the shapes cover; the pile reaches near the top
const GRAVITY = 0.0024;     // Matter's default makes shapes this big fall as if on the moon
const STEP = 1000 / 120;    // a fixed physics step, the same at any frame rate
const AGE_MIN = 0.55;       // past shapes' sizes, relative to their kind's size
const AGE_MAX = 1.2;
const MAX_SPEED = 6;        // px per 60 Hz frame: nothing in the pile ever shoots off
const OUTLINE = 1.25;       // the seconds' outline, px on screen
const SAVE_KEY = "peeli-clock-pile-v1";

// past/now: sizes of a past and the current shape, in units of the panel's base size.
// tone: how far toward the ink a past shape's fill (or outline) and its number go.
// area: a shape's area per size² (a circle's, or a pill's with two digits).
// tag, tagSize: the small letter beside the current number, and its size relative to
// the number (the seconds' is smallest, so its letter is relatively bigger).
const UNITS = [
  { tag: "H", tagSize: 0.3, get: (d) => d.getHours(), mod: 24, shape: "circle", past: 1.5, now: 2.5, keep: 12, tone: [0.26, 0.88], outline: false, area: 0.785 },
  { tag: "M", tagSize: 0.32, get: (d) => d.getMinutes(), mod: 60, shape: "pill", past: 1.0, now: 1.7, keep: 20, tone: [0.13, 0.78], outline: false, area: 1.31 },
  { tag: "S", tagSize: 0.42, get: (d) => d.getSeconds(), mod: 60, shape: "pill", past: 0.85, now: 1.3, keep: 20, tone: [0.32, 0.62], outline: true, area: 1.31 },
];

let W = 0, H = 0, dpr = 1, engine = null, kinds = [], walls = [];
let frame = 0, last = performance.now(), acc = 0;
let INK = [17, 17, 17], FACE = [250, 250, 250];
const FONT = getComputedStyle(document.body).fontFamily;

const rnd = (a, b) => a + Math.random() * (b - a);
const pad2 = (n) => String(n).padStart(2, "0");
const wrap = (n, mod) => ((n % mod) + mod) % mod;
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const css = (c) => `rgb(${c.map(Math.round).join(",")})`;
const setFont = (size) => { ctx.font = `500 ${size}px ${FONT}`; };

// Ink and face come from the page's colours (light or dark).
function readColors() {
  const probe = document.createElement("i");
  document.body.append(probe);
  const get = (name) => {
    probe.style.color = `var(${name})`;
    return (getComputedStyle(probe).color.match(/[\d.]+/g) || [0, 0, 0]).slice(0, 3).map(Number);
  };
  INK = get("--ink");
  FACE = get("--face-light");
  probe.remove();
}

// A shape for a number: a circle or a pill sized to its text. Its body can be
// scaled later; k is that scale, so drawing knows the shape's size.
function make(kind, text, size, x, y, angle) {
  const opts = { restitution: 0.08, friction: 0.2, frictionStatic: 0.3, frictionAir: 0.012, slop: 0.02, angle };
  let b;
  if (kind.u.shape === "circle") {
    b = Bodies.circle(x, y, size / 2, opts);
    b.w = b.h = size;
    b.fs = size * 0.42;
  } else {
    setFont(size * 0.58);
    const w = ctx.measureText(text).width + size * 0.85;
    b = Bodies.rectangle(x, y, w, size, { ...opts, chamfer: { radius: size * 0.49 } });
    b.w = w;
    b.h = size;
    b.fs = size * 0.58;
  }
  Object.assign(b, { text, size, k: 1, ink: 0, kind });
  Composite.add(engine.world, b);
  return b;
}

function setScale(b, k) {
  k = Math.max(k, 0.001);
  Body.scale(b, k / b.k, k / b.k);
  b.k = k;
}

function capSpeeds() {
  for (const b of Composite.allBodies(engine.world)) {
    if (b.isStatic || b.speed <= MAX_SPEED) continue;
    const r = MAX_SPEED / b.speed;
    Body.setVelocity(b, { x: b.velocity.x * r, y: b.velocity.y * r });
  }
}

// A free spot near the top for a shape of this size, or null.
function freeSpot(h, w) {
  const all = Composite.allBodies(engine.world);
  for (let i = 0; i < 14; i++) {
    const x = rnd(w / 2 + 6, W - w / 2 - 6), y = h * 0.55 + 6;
    if (!Query.region(all, { min: { x: x - w / 2 - 2, y: y - h / 2 - 2 }, max: { x: x + w / 2 + 2, y: y + h / 2 + 2 } }).length) return { x, y };
  }
  return null;
}

function placeCurrent(kind, at) {
  const text = pad2(kind.value);
  let w = kind.now;
  if (kind.u.shape !== "circle") { setFont(kind.now * 0.58); w = ctx.measureText(text).width + kind.now * 0.85; }
  const p = at || freeSpot(kind.now, w) || { x: rnd(w / 2 + 6, W - w / 2 - 6), y: kind.now / 2 + 8 };
  const x = Math.min(W - w / 2 - 6, Math.max(w / 2 + 6, p.x));
  const y = Math.min(H - kind.now / 2 - 6, Math.max(kind.now / 2 + 6, p.y));
  const c = make(kind, text, kind.now, x, y, p.angle ?? rnd(-0.05, 0.05));
  if (kind.u.shape === "circle") Body.setInertia(c, Infinity); // a current circle never rolls its number upside down
  c.current = true;
  c.born = frame;
  kind.current = c;
  return c;
}

// The panel's size and the canvas's, and the base size that makes every shape
// together cover FILL of the panel.
function measure() {
  W = innerWidth;
  H = innerHeight;
  dpr = Math.min(2, devicePixelRatio || 1);
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  const total = UNITS.reduce((a, u) => a + u.area * (u.keep * u.past * u.past * 0.82 + u.now * u.now), 0);
  return Math.sqrt((FILL * W * H) / total);
}

// The walls: long enough for any panel, so a resize only moves them.
const WALL = 300, WALL_LONG = 20000;
function placeWalls() {
  const [bottom, top, left, right] = walls;
  Body.setPosition(bottom, { x: W / 2, y: H + WALL / 2 - 4 });
  Body.setPosition(top, { x: W / 2, y: 4 - WALL / 2 });
  Body.setPosition(left, { x: 4 - WALL / 2, y: H / 2 });
  Body.setPosition(right, { x: W - 4 + WALL / 2, y: H / 2 });
}

// The panel: walls, sizes, then the pile, restored if this panel size was seen before.
function setup() {
  readColors();
  const base = measure();

  engine = Engine.create({ enableSleeping: false, positionIterations: 12, velocityIterations: 8 });
  engine.gravity.scale = GRAVITY;
  const wall = { isStatic: true };
  walls = [
    Bodies.rectangle(0, 0, WALL_LONG, WALL, wall),
    Bodies.rectangle(0, 0, WALL_LONG, WALL, wall),
    Bodies.rectangle(0, 0, WALL, WALL_LONG, wall),
    Bodies.rectangle(0, 0, WALL, WALL_LONG, wall),
  ];
  Composite.add(engine.world, walls);
  placeWalls();

  const d = new Date();
  kinds = UNITS.map((u) => ({ u, now: base * u.now, past: base * u.past, value: u.get(d), current: null, pile: [] }));

  if (!restore(readSaved()[`${W}x${H}`])) fill();
  frame = 0;
}

// A resize, live, as the panel's edge moves: the walls move with the edges, shapes
// left outside are nudged back in, and every shape eases to its new size (tick), so
// the pile shifts and settles instead of being rebuilt.
function resize() {
  if (innerWidth === W && innerHeight === H) return;
  const base = measure();
  placeWalls();
  for (const k of kinds) {
    k.now = base * k.u.now;
    k.past = base * k.u.past;
    for (const b of k.pile) if (!b.dying) keepInside(b);
    if (k.current) keepInside(k.current);
  }
}

function keepInside(b) {
  const { min, max } = b.bounds;
  const dx = Math.max(0, 4 - min.x) - Math.max(0, max.x - (W - 4));
  const dy = Math.max(0, 4 - min.y) - Math.max(0, max.y - (H - 4));
  if (dx || dy) Body.setPosition(b, { x: b.position.x + dx, y: b.position.y + dy });
}

// The first time a panel has this size: drop the recent past in, place the current
// numbers halfway through, and let it all settle, before the first frame is drawn.
function fill() {
  const queues = kinds.map((k) => Array.from({ length: k.u.keep }, (_, i) => pad2(wrap(k.value - k.u.keep + i, k.u.mod))));
  const misses = kinds.map(() => 0);
  for (let f = 1; f < 900 && kinds.some((k, i) => queues[i].length || !k.current); f++) {
    let waiting = false; // a bigger kind found no room: the smaller ones let the top clear for it
    kinds.forEach((k, i) => {
      const q = queues[i];
      if (q.length && f % 2 === 0 && !waiting) {
        const s = k.past * AGE_MAX, p = freeSpot(s, s * 1.6);
        if (p) {
          misses[i] = 0;
          const b = make(k, q.shift(), k.past, p.x, p.y, rnd(-Math.PI, Math.PI));
          b.target = rnd(AGE_MIN, AGE_MAX * 0.92);
          setScale(b, b.target);
          k.pile.push(b);
        } else if (++misses[i] > 30) {
          q.length = 0; // no room left at the top: this kind keeps a shorter past
        } else {
          waiting = true;
        }
      }
      if (!k.current && q.length <= k.u.keep / 2) placeCurrent(k).born = -999;
    });
    Engine.update(engine, STEP);
    Engine.update(engine, STEP);
    capSpeeds();
  }
  for (let i = 0; i < 480; i++) {
    Engine.update(engine, STEP);
    if (i % 2) capSpeeds();
  }
}

// ---------- Saved pile ----------
// Every panel size keeps its pile's shapes (positions, angles, sizes) in
// localStorage, so the next new tab shows it at once. Numbers aren't kept: the
// shapes are relabelled with the time now.
function readSaved() {
  try { return JSON.parse(localStorage.getItem(SAVE_KEY)) || {}; } catch { return {}; }
}

// The pile's shapes as they lie now; null before there's a whole pile.
function pileState() {
  if (!engine || !kinds.every((k) => k.current)) return null;
  const r = (n) => Math.round(n * 10) / 10;
  return {
    kinds: kinds.map((k) => ({
      pile: k.pile.filter((b) => !b.dying).map((b) => [r(b.position.x), r(b.position.y), r(b.angle * 100) / 100, r(b.target * 100) / 100]),
      current: [r(k.current.position.x), r(k.current.position.y), r(k.current.angle * 100) / 100],
    })),
  };
}

function save() {
  const state = pileState();
  if (!state) return;
  const all = readSaved();
  all[`${W}x${H}`] = { at: Date.now(), kinds: state.kinds };
  // Keep the six sizes used most recently.
  const keys = Object.keys(all).sort((a, b) => all[b].at - all[a].at);
  for (const key of keys.slice(6)) delete all[key];
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(all)); } catch {}
}

function restore(saved) {
  if (!saved || saved.kinds?.length !== kinds.length) return false;
  kinds.forEach((k, i) => {
    const s = saved.kinds[i];
    for (const [x, y, angle, target] of s.pile.slice(-k.u.keep)) {
      const b = make(k, "00", k.past, x, y, angle);
      b.target = target;
      setScale(b, target);
      k.pile.push(b);
    }
    const [x, y, angle] = s.current;
    placeCurrent(k, { x, y, angle }).born = -999;
    relabel(k, k.value);
  });
  for (let i = 0; i < 60; i++) Engine.update(engine, STEP);
  return true;
}

// Puts the right numbers on the shapes: the current one gets the value, the past
// ones, newest first, the values before it. For a restored pile, or after the tab
// was hidden long enough to skip some.
function relabel(k, value) {
  k.value = value;
  const live = k.pile.filter((b) => !b.dying);
  live.forEach((b, i) => { b.text = pad2(wrap(value - (live.length - i), k.u.mod)); });
  if (k.current) k.current.text = pad2(value);
}

// ---------- Popping ----------
// The old number stays a body in the pile (it shrinks and greys from here); the new
// one starts at 30% in its place and grows, shoving it aside.
function pop(k, value) {
  const old = k.current;
  old.current = false;
  old.ink = 1;
  old.target = rnd(AGE_MAX * 0.85, AGE_MAX);
  if (old.inertia === Infinity) Body.setInertia(old, (old.mass * old.size * old.size) / 8);
  k.pile.push(old);
  k.value = value;
  if (!calm.matches) {
    Body.setVelocity(old, { x: old.velocity.x + rnd(-0.6, 0.6), y: old.velocity.y - 1.2 });
    Body.setAngularVelocity(old, rnd(-0.08, 0.08));
  }
  const c = placeCurrent(k, { x: old.position.x, y: old.position.y });
  setScale(c, 0.3);
  c.growing = true;
}

// ---------- Drawing ----------
function draw(b, fill, stroke, textColor, extra = 1) {
  const k = b.k * extra, circle = b.kind.u.shape === "circle";
  ctx.save();
  ctx.translate(b.position.x, b.position.y);
  ctx.rotate(b.angle);
  ctx.scale(k, k);
  ctx.beginPath();
  if (circle) ctx.arc(0, 0, b.size / 2, 0, Math.PI * 2);
  else ctx.roundRect(-b.w / 2, -b.h / 2, b.w, b.h, b.h / 2);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke && k > 0.2) {
    // A fixed width on screen, never more than a quarter of a small shape.
    const lw = Math.min(OUTLINE / k, b.h * 0.25);
    ctx.beginPath();
    if (circle) ctx.arc(0, 0, b.size / 2 - lw / 2, 0, Math.PI * 2);
    else ctx.roundRect(-b.w / 2 + lw / 2, -b.h / 2 + lw / 2, b.w - lw, b.h - lw, (b.h - lw) / 2);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lw;
    ctx.stroke();
  }
  setFont(b.fs);
  ctx.fillStyle = textColor;
  if (b.current && b.kind.u.tag) drawTagged(b, textColor);
  else {
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(b.text, 0, b.fs * 0.06);
  }
  ctx.restore();
}

// A current number with its unit's letter after it, small and grey, on the number's
// baseline. The two are centred together, in the room the shape's padding leaves.
function drawTagged(b, textColor) {
  const m = ctx.measureText(b.text);
  const base = m.actualBoundingBoxAscent / 2;
  setFont(b.fs * b.kind.u.tagSize);
  const tagW = ctx.measureText(b.kind.u.tag).width, gap = b.fs * 0.06;
  const x0 = -(m.width + gap + tagW) / 2;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = css(mix(FACE, INK, 0.45));
  ctx.fillText(b.kind.u.tag, x0 + m.width + gap, base);
  setFont(b.fs);
  ctx.fillStyle = textColor;
  ctx.fillText(b.text, x0, base);
}

// A little overshoot, for a current number appearing on its own.
const overshoot = (t) => 1 + 2.70158 * Math.pow(t - 1, 3) + 1.70158 * Math.pow(t - 1, 2);

function tick(now) {
  frame++;
  acc = Math.min(acc + (now - last), 100);
  last = now;
  const d = new Date();

  for (const k of kinds) {
    if (!k.current) { k.value = k.u.get(d); placeCurrent(k); continue; }
    const v = k.u.get(d);
    if (v !== k.value) {
      if (v === wrap(k.value + 1, k.u.mod)) pop(k, v);
      else relabel(k, v); // the tab was asleep: no catching up with pops
      continue;
    }
    // The current shape grows in after a pop, and eases to a new size after a resize.
    const c = k.current, want = k.now / c.size;
    if (c.growing) {
      setScale(c, Math.min(want, c.k + (want - c.k) * 0.16 + 0.01 * want));
      if (c.k >= want * 0.999) { setScale(c, want); c.growing = false; }
      if (k.u.shape === "circle") Body.setInertia(c, Infinity); // scaling resets it
    } else if (Math.abs(want - c.k) > 0.002) {
      setScale(c, c.k + (want - c.k) * 0.2);
      if (k.u.shape === "circle") Body.setInertia(c, Infinity);
    }
    // Current pills tip a little but stand themselves back up.
    if (k.u.shape !== "circle" && Math.abs(c.angle) > 0.02) Body.setAngularVelocity(c, c.angularVelocity * 0.9 - c.angle * 0.02);
  }

  for (const k of kinds) {
    // Past the limit, the oldest leaves the physics first, then shrinks away in place,
    // so the pile settles into its gap instead of squeezing it out.
    let live = k.pile.filter((b) => !b.dying);
    while (live.length > k.u.keep) {
      const gone = live.shift();
      gone.dying = true;
      Composite.remove(engine.world, gone);
    }
    live.forEach((b, i) => {
      b.age = k.u.keep > 1 ? i / (k.u.keep - 1) : 1;
      const want = (k.past * (b.target || 1)) / b.size;
      if (Math.abs(want - b.k) > 0.002) setScale(b, b.k + (want - b.k) * 0.2);
      if (b.ink > 0) b.ink = Math.max(0, b.ink - 1 / 14);
    });
    for (const b of k.pile) if (b.dying) b.k *= 0.84;
    k.pile = k.pile.filter((b) => !(b.dying && b.k * b.size < 2));
  }

  while (acc >= STEP) {
    acc -= STEP;
    Engine.update(engine, STEP);
  }
  capSpeeds();

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const popping = [];
  for (const k of kinds) {
    const [fillTone, textTone] = k.u.tone;
    const shade = mix(FACE, INK, fillTone), digits = mix(FACE, INK, textTone);
    for (const b of k.pile) {
      const fade = (1 - (b.age ?? 1)) * 0.5;
      const faded = mix(shade, FACE, fade);
      const fill = css(mix(k.u.outline ? FACE : faded, INK, b.ink));
      const stroke = k.u.outline ? css(mix(faded, INK, b.ink)) : null;
      const text = css(mix(mix(digits, FACE, fade * 0.7), FACE, b.ink));
      if (b.ink > 0.3) popping.push([b, fill, stroke, text]);
      else draw(b, fill, stroke, text);
    }
  }
  for (const args of popping) draw(...args);
  for (const k of kinds) {
    const c = k.current;
    if (!c) continue;
    const appear = c.growing ? 1 : Math.min(1, 0.4 + 0.6 * overshoot(Math.min(1, (frame - c.born) / 18)));
    draw(c, css(INK), null, css(FACE), appear);
  }
}

function step(now) {
  try { tick(now); } finally { requestAnimationFrame(step); }
}

setup();
requestAnimationFrame((t) => { last = t; step(t); });

// The pile of the size it had is kept; the new size's is saved once it stops changing.
let resizing;
addEventListener("resize", () => {
  if (!resizing) save();
  clearTimeout(resizing);
  resize();
  resizing = setTimeout(() => { resizing = null; save(); }, 400);
});
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", readColors);
addEventListener("pagehide", save);
document.addEventListener("visibilitychange", () => { if (document.hidden) save(); });
setInterval(save, 10000);

// Typing in here works like typing on the hub: it goes to type-to-go (the hub and
// this page share an origin, the extension's or the website's).
addEventListener("keydown", (e) => {
  if (e.key.length !== 1 || e.metaKey || e.ctrlKey || e.altKey) return;
  e.preventDefault();
  parent.postMessage({ type: "hub-key", key: e.key }, location.origin);
});
