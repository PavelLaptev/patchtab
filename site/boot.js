// Starts the live demo: takes the hub's markup from the extension's own
// newtab.html, then runs the extension's scripts on it, with site/demo.js
// (the demo's setup) loaded just before newtab.js reads it.

(async () => {
  const page = await (await fetch("newtab.html")).text();
  const doc = new DOMParser().parseFromString(page, "text/html");
  doc.querySelectorAll("script").forEach((s) => s.remove());
  document.body.insertAdjacentHTML("afterbegin", doc.body.innerHTML);

  // Phones and tablets get a short note instead (the hub needs a pointer and room).
  document.body.insertAdjacentHTML("beforeend", `
    <div class="demo-small">
      <p class="demo-small-title">Split New Tab</p>
      <p>Your new tab, in panels: your favourite sites side by side, rearranged by dragging.</p>
      <p>This page is a live demo of the extension. Open it on a computer to try it.</p>
    </div>`);

  const load = (src) => new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = resolve;
    s.onerror = reject;
    document.body.append(s);
  });
  for (const src of ["settings.js", "mesh.js", "site/demo.js", "newtab.js"]) await load(src);
})();
