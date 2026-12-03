// The tutorial panel (tutorial.html), the first thing in a new hub. The hub tells it
// what you do ({ type: "hub", name }) and plays the hint for a step you point at
// ("tutorial-hint"); see "Tutorial" in newtab.js.
const KEY = "peeli-tutorial-steps";
const steps = [...document.querySelectorAll("li[data-step]")];
let done = new Set();
try { done = new Set(JSON.parse(localStorage.getItem(KEY) || "[]")); } catch {}

// The step the lit box is on: the one pointed at, unless it's done, else the next one
// to do. Once the pointer has left the list it rests: no step is open and the box is
// gone, until you point at a step again or one gets done.
let pointed = null;
let resting = false;
const lit = document.getElementById("lit");
const list = document.getElementById("steps");

// The box glides (CSS transition) to where its step will be once the descriptions
// have finished opening and closing, measured on a hidden copy of the list that's
// already there.
let litOn = null; // the step the box was last on, for closing it there
function follow(instant = false) {
  const copy = list.cloneNode(true);
  copy.removeAttribute("id");
  copy.classList.add("measure");
  list.after(copy);
  const li = copy.querySelector("li.shown");
  const at = (el, ol) => {
    const box = el.getBoundingClientRect();
    return { top: box.top - ol.getBoundingClientRect().top, height: box.height };
  };
  const to = li && at(li, copy);
  const from = !li && litOn && at(copy.querySelector(`li[data-step="${litOn}"]`), copy); // closed
  copy.remove();
  const place = ({ top, height }) => {
    lit.style.transform = `translateY(${top}px)`;
    lit.style.height = `${height}px`;
  };
  if (!li) {
    // At rest: the box closes with its step's description, then fades.
    lit.classList.remove("instant");
    lit.classList.add("off");
    if (from) place(from);
    return;
  }
  litOn = li.dataset.step;
  const back = lit.classList.contains("off");
  if (back) {
    // Back from rest, it appears around its step's title and opens with the description
    // (the real step hasn't started opening yet, so it still has its closed size).
    lit.classList.add("instant");
    place(at(list.querySelector(`li[data-step="${litOn}"]`), list));
    lit.getBoundingClientRect(); // (so it starts there)
    lit.classList.remove("instant", "off");
  } else {
    lit.classList.toggle("instant", instant);
  }
  place(to);
}

function show() {
  const next = steps.find((li) => !done.has(li.dataset.step));
  const shown = resting ? null : pointed && !done.has(pointed.dataset.step) ? pointed : next;
  for (const li of steps) {
    li.classList.toggle("done", done.has(li.dataset.step));
    li.classList.toggle("shown", li === shown);
  }
  document.body.classList.toggle("resting", resting);
  follow(!lit.style.height); // the first time, it starts in place
  const finished = !next;
  document.body.classList.toggle("finished", finished);
  document.getElementById("title").innerHTML = finished
    ? "Nicely done. <em>Now make it yours.</em>"
    : "Your favourite sites, <em>side by side.</em>";
}

function complete(step) {
  if (done.has(step) || !steps.some((li) => li.dataset.step === step)) return;
  done.add(step);
  resting = false; // the next step to do opens
  pointed = null;
  try { localStorage.setItem(KEY, JSON.stringify([...done])); } catch {}
  show();
}

addEventListener("message", (event) => {
  if (event.origin !== location.origin) return;
  const msg = event.data || {};
  if (msg.type === "hub") complete(msg.name);
});

// Pointing at a step not done yet shows where to do it, on the hub: "Move this
// panel" brings out this panel's toolbar, "Fill an empty panel" has the empty panels
// offer a site, "Split a panel" opens this panel's full toolbar. Off the list, the
// box fades away and the step closes.
//
// Only real pointer moves count. A description opening or closing changes the
// list's height under a still pointer, and the browser's hover events would then
// pick another step, which changes the height again: the box kept jumping.
let hinted = null; // the step whose hint was last asked for

function point(li) {
  if (done.has(li.dataset.step)) {
    // A done step keeps the box where it is and only ends the hint that's playing.
    if (hinted !== li) parent.postMessage({ type: "tutorial-hint", step: li.dataset.step, done: true }, location.origin);
    hinted = li;
    return;
  }
  if (li !== pointed || resting) {
    pointed = li;
    resting = false;
    show();
  }
  if (hinted !== li) parent.postMessage({ type: "tutorial-hint", step: li.dataset.step }, location.origin);
  hinted = li;
}

// Off the whole list the box waits a moment before going, so brushing past its
// edge, or a description closing out from under the pointer, doesn't send it off.
const REST_MS = 450;
let restTimer = 0;
function restSoon() {
  if (restTimer || resting) return;
  restTimer = setTimeout(() => {
    restTimer = 0;
    resting = true;
    pointed = hinted = null;
    show();
  }, REST_MS);
}

addEventListener("pointermove", (event) => {
  const li = event.target.closest?.("li[data-step]");
  const inList = !!event.target.closest?.("#steps");
  if (li || inList) { clearTimeout(restTimer); restTimer = 0; } // between steps: stay
  if (li) point(li);
  else if (!inList) restSoon();
});
document.documentElement.addEventListener("pointerleave", restSoon); // out of the panel
addEventListener("resize", () => follow(true));

// The hub empties this panel.
document.getElementById("close").addEventListener("click", () => parent.postMessage({ type: "tutorial-close" }, location.origin));

// Typing in here works like typing on the hub: it goes to type-to-go.
addEventListener("keydown", (event) => {
  if (event.key.length !== 1 || event.metaKey || event.ctrlKey || event.altKey) return;
  event.preventDefault();
  parent.postMessage({ type: "hub-key", key: event.key }, location.origin);
});

show();
