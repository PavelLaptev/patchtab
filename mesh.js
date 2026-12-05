// Sticker mesh for the held panel (in the spirit of wiggle.three.tools).
//
// A live site in an iframe can only be rotated or skewed, never bent. So while a
// panel is dragged, newtab.js hands us a snapshot of it and hides the real panel; we
// draw the snapshot on a WebGL grid that behaves like a sticker:
//   - peel: on pickup it comes unstuck from the grab point outward, the far side
//     holding on to the page for a moment;
//   - held: it bends like stiff paper. A grid of "bones" sits on near-critically
//     damped springs toward where a rigid sheet would be, stiff under the cursor and
//     softer far away, so the far side trails and catches up without rippling. The
//     more a part trails, the more it curls up off the page and catches the light;
//   - stick: on landing it presses down from the grab point outward, its shadow
//     shrinking as it meets the page, and its edges flutter down like paper.
// Every vertex follows the bones through a smooth (Catmull-Rom) curve, so the sheet
// curves instead of creasing. Once it has stuck, the live panel returns.

const Mesh = (() => {
  const SEGMENTS = 40; // grid quads per side (fine enough that shading doesn't show the triangles)
  const BONES = 6; // control points per side
  const K_NEAR = 1400; // spring stiffness right at the grab point
  const K_FAR = 320; // ... and at the far corner
  const DAMPING_RATIO = 0.92; // just under critical: trails and catches up, no ripples
  const MAX_LAG = 0.22; // furthest a bone may trail, as a share of the sheet's size
  const LIFT = 34; // how far a peeled sheet rises off the page (px)
  const CURL = 0.7; // extra rise per px a part trails behind
  const MAX_CURL = 46;
  const PERSPECTIVE = 900; // camera distance (px): raised parts look bigger
  const PEEL_TIME = 0.14; // seconds for the peel to run across the sheet
  const STICK_TIME = 0.2; // seconds for the press to run out to the edges
  // Paper doesn't bounce as a whole: once the press has reached a part of the sheet,
  // the air under it makes that part flutter: one hop up off the page, a smaller
  // second one, and it lies flat. Only the edges hop; the middle is already held down.
  const FLUTTER = 24; // first hop at the edges (px off the page)
  const HOPS = [ // [seconds, height as a share of FLUTTER]
    [0.13, 1],
    [0.09, 0.3],
  ];
  const HOPS_TIME = HOPS.reduce((sum, [time]) => sum + time, 0);
  const LAND_TIME = STICK_TIME * 0.7 + HOPS_TIME + 0.02; // when the live panel takes over
  const RADIUS = 14; // smallest on-screen corner radius (px), while shrunk down
  const BORDER = 2; // accent outline (px)
  const LIGHT = (() => { // from the top left, toward the page
    const l = [-0.35, -0.55, 0.76];
    const n = Math.hypot(...l);
    return l.map((c) => c / n);
  })();

  const VERTEX = `
    attribute vec2 a_pos;
    attribute vec2 a_uv;
    attribute float a_light;
    uniform vec2 u_view;
    uniform vec2 u_origin;
    varying vec2 v_uv;
    varying float v_light;
    void main() {
      v_uv = a_uv;
      v_light = a_light;
      vec2 p = a_pos + u_origin;
      gl_Position = vec4(p.x / u_view.x * 2.0 - 1.0, 1.0 - p.y / u_view.y * 2.0, 0.0, 1.0);
    }`;

  // Rounded corners and the accent outline, measured in the sheet's own pixels;
  // slopes facing the light get brighter, the others a little darker (u_dark: how
  // much of that darkening shows).
  const FRAGMENT = `
    precision mediump float;
    const float SHOT_RIM = 3.0; // the picture's own edge, CSS px, left out
    uniform sampler2D u_tex;
    uniform vec2 u_size;
    uniform vec3 u_accent;
    uniform float u_radius;
    uniform float u_border;
    uniform float u_ring;
    uniform vec4 u_crop; // xy: offset, zw: scale, into the snapshot
    uniform vec3 u_fillRight; // past the snapshot's right edge: the page's background there
    uniform vec3 u_fillBottom; // ... and past its bottom edge
    uniform float u_fillAlpha; // 0 once the live panel shows through past the picture
    uniform vec2 u_shot; // the picture's size, CSS px
    uniform float u_shotRadius; // ... and its own corner radius (the panel's corners were in it)
    uniform vec4 u_edge; // the panel's hairline (colour, alpha), drawn fresh at the sheet's edge
    uniform float u_dark;
    uniform float u_vanish; // <0: off; 0..1: how far the picture has dissolved
    uniform vec3 u_bg; // the page's own background colour (what it dissolves into)
    varying vec2 v_uv;
    varying float v_light;
    void main() {
      vec2 p = (v_uv - 0.5) * u_size;
      vec2 q = abs(p) - (u_size * 0.5 - u_radius);
      float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - u_radius;
      float alpha = clamp(0.5 - d, 0.0, 1.0);
      float ring = clamp(d + u_border + 0.5, 0.0, 1.0) * u_ring;
      vec2 t = u_crop.xy + v_uv * u_crop.zw;
      vec2 outside = max(-t, t - 1.0) * u_size / u_crop.zw; // px past the snapshot
      float past = clamp(max(outside.x, outside.y) / 6.0, 0.0, 1.0); // soft over 6px
      vec3 fill = outside.y > outside.x ? u_fillBottom : u_fillRight;
      // The picture's own edge (the panel's rounded corners with the hub behind them,
      // its hairline) is left out: scaled up, landing in a bigger slot, it would show as
      // a line and a second, rounder corner inside the sheet's. Pixels in that thin rim
      // come from just inside it instead, and the sheet draws its own corners and hairline.
      vec2 px = clamp(t, 0.0, 1.0) * u_shot;
      vec2 off = px - u_shot * 0.5;
      vec2 halfIn = u_shot * 0.5 - SHOT_RIM;
      float rIn = max(u_shotRadius - SHOT_RIM, 1.0);
      vec2 qp = abs(off) - (halfIn - rIn);
      if (qp.x > 0.0 && qp.y > 0.0 && length(qp) > rIn) {
        px = u_shot * 0.5 + sign(off) * (halfIn - rIn + normalize(qp) * rIn);
      } else {
        px = u_shot * 0.5 + sign(off) * min(abs(off), halfIn);
      }
      vec3 picture = mix(texture2D(u_tex, px / u_shot).rgb, fill, past);
      float keep = mix(1.0, u_fillAlpha, past);
      alpha *= keep;
      ring *= keep;
      vec3 color = mix(picture, u_accent, ring);
      float shade = v_light - 1.0;
      color = shade > 0.0 ? mix(color, vec3(1.0), shade) : color * (1.0 + shade * u_dark);
      // Dissolving: the picture turns into the page's plain background, never into the
      // live panel directly, so the old picture and the re-laid-out page never mix.
      if (u_vanish >= 0.0) color = mix(color, u_bg, u_vanish);
      // The live panel's hairline (when it has one), so the hand-over doesn't change it.
      color = mix(color, u_edge.rgb, u_edge.a * clamp(d + 1.5, 0.0, 1.0) * (1.0 - ring));
      gl_FragColor = vec4(color * alpha, alpha);
    }`;

  const COUNT = (SEGMENTS + 1) ** 2;
  let canvas = null;
  let gl = null;
  let loc = null;
  let posBuffer = null;
  let lightBuffer = null;
  let texture = null;
  let indexCount = 0;
  const positions = new Float32Array(COUNT * 2);
  const lights = new Float32Array(COUNT);
  const heights = new Float32Array(COUNT);
  const blurred = new Float32Array(COUNT); // scratch for smoothing the light

  // Bones: current position, velocity and rigid target, in hub pixels.
  const bones = Array.from({ length: BONES * BONES }, () => ({ x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0 }));
  let fresh = true;

  // "peel" -> "held" -> "stick" -> "done". `anchor` is the pose of the page the
  // sheet is coming off (peel) or going onto (stick).
  let paneRadius = 20; // the live panel's corner radius (--radius), in CSS px
  let paneSize = [1, 1]; // the snapshot's size in CSS px
  // The layer covers the whole window, so a sheet that grows as it rises can reach
  // past the hub's edge. Positions stay in the container's coordinates; `origin` is
  // the container's corner in the window, `room` the window around it.
  let origin = [0, 0];
  let room = { left: 0, top: 0, right: 1, bottom: 1 };
  let phase = "held";
  let phaseTime = 0;
  let anchor = null;
  let outlined = true; // the accent outline marks a held sheet
  let tempo = 1; // how fast the peel and the landing play
  let bounce = 1; // how high the edges hop as it lands, as a share of FLUTTER
  let shadow = 1; // how far, soft and dark its shadow is, as a share of a held sheet's
  let lastPose = null; // the pose drawn last, for the vanishing wave
  let vanishFrame = 0;
  const VANISH_TIME = 0.18; // seconds for the picture to dissolve into the page colour

  // Between drags the layer is out of sight, but a window-sized canvas and the last
  // picture would still hold on to their (GPU) memory: tens of MB, kept for as long as
  // the tab stays open. Once the sheet has gone (its fade included), both shrink to a
  // pixel; begin() sizes them again for the next sheet.
  const RELEASE_AFTER = 400; // ms after end(), past the CSS fade (#mesh-layer.fading)
  let releaseTimer = 0;

  function release() {
    releaseTimer = 0;
    if (!gl || canvas.classList.contains("show")) return;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    canvas.width = 1;
    canvas.height = 1;
  }

  function releaseSoon() {
    clearTimeout(releaseTimer);
    releaseTimer = setTimeout(release, RELEASE_AFTER);
  }

  function setup(container) {
    canvas = document.createElement("canvas");
    canvas.id = "mesh-layer";
    container.append(canvas);
    // No depth buffer: the sheet is one layer and never depth-tested, so it would only
    // take up memory.
    gl = canvas.getContext("webgl", { premultipliedAlpha: true, antialias: true, depth: false });
    if (!gl) return false;

    const compile = (type, src) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      return shader;
    };
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    gl.useProgram(program);
    loc = {
      pos: gl.getAttribLocation(program, "a_pos"),
      uv: gl.getAttribLocation(program, "a_uv"),
      light: gl.getAttribLocation(program, "a_light"),
      view: gl.getUniformLocation(program, "u_view"),
      origin: gl.getUniformLocation(program, "u_origin"),
      size: gl.getUniformLocation(program, "u_size"),
      accent: gl.getUniformLocation(program, "u_accent"),
      radius: gl.getUniformLocation(program, "u_radius"),
      border: gl.getUniformLocation(program, "u_border"),
      ring: gl.getUniformLocation(program, "u_ring"),
      crop: gl.getUniformLocation(program, "u_crop"),
      dark: gl.getUniformLocation(program, "u_dark"),
      fillRight: gl.getUniformLocation(program, "u_fillRight"),
      fillBottom: gl.getUniformLocation(program, "u_fillBottom"),
      fillAlpha: gl.getUniformLocation(program, "u_fillAlpha"),
      vanish: gl.getUniformLocation(program, "u_vanish"),
      bg: gl.getUniformLocation(program, "u_bg"),
      shot: gl.getUniformLocation(program, "u_shot"),
      shotRadius: gl.getUniformLocation(program, "u_shotRadius"),
      edge: gl.getUniformLocation(program, "u_edge"),
    };

    // Static grid: texture coordinates and triangle indices.
    const uvs = new Float32Array(COUNT * 2);
    for (let j = 0; j <= SEGMENTS; j++) {
      for (let i = 0; i <= SEGMENTS; i++) {
        const k = (j * (SEGMENTS + 1) + i) * 2;
        uvs[k] = i / SEGMENTS;
        uvs[k + 1] = j / SEGMENTS;
      }
    }
    const indices = [];
    for (let j = 0; j < SEGMENTS; j++) {
      for (let i = 0; i < SEGMENTS; i++) {
        const a = j * (SEGMENTS + 1) + i;
        const b = a + SEGMENTS + 1;
        indices.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    indexCount = indices.length;

    const attribute = (location, size, data, usage) => {
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, usage);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0);
      return buffer;
    };
    attribute(loc.uv, 2, uvs, gl.STATIC_DRAW);
    posBuffer = attribute(loc.pos, 2, positions, gl.DYNAMIC_DRAW);
    lightBuffer = attribute(loc.light, 1, lights, gl.DYNAMIC_DRAW);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);

    texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    return true;
  }

  // The page's background along a picture's right and bottom edges: the most common
  // colour in a thin strip there (an average would mix in whatever content touches
  // the edge), to fill past them when the sheet lands in a bigger spot.
  function edgeColors(image) {
    const N = 64;
    const ctx = new OffscreenCanvas(N, N).getContext("2d", { willReadFrequently: true });
    ctx.drawImage(image, 0, 0, N, N);
    const { data } = ctx.getImageData(0, 0, N, N);
    const dominant = (pixels) => {
      const buckets = new Map();
      for (const i of pixels) {
        const key = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
        const b = buckets.get(key) || { n: 0, r: 0, g: 0, b: 0 };
        b.n++; b.r += data[i]; b.g += data[i + 1]; b.b += data[i + 2];
        buckets.set(key, b);
      }
      let best = null;
      for (const b of buckets.values()) if (!best || b.n > best.n) best = b;
      return [best.r / best.n / 255, best.g / best.n / 255, best.b / best.n / 255];
    };
    const right = [], bottom = [], all = [];
    for (let k = 0; k < N; k++) {
      for (let d = 1; d <= 3; d++) {
        right.push((k * N + (N - d)) * 4);
        bottom.push(((N - d) * N + k) * 4);
        all.push((k * N + (N - d)) * 4, ((N - d) * N + k) * 4, (k * N + (d - 1)) * 4, ((d - 1) * N + k) * 4);
      }
    }
    return { right: dominant(right), bottom: dominant(bottom), page: dominant(all) };
  }

  // Put `image` on the sheet (a snapshot, or a drawn card) and note its size.
  function useImage(image) {
    const dpr = devicePixelRatio || 1;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    const edges = edgeColors(image);
    gl.uniform3fv(loc.fillRight, edges.right);
    gl.uniform3fv(loc.fillBottom, edges.bottom);
    gl.uniform3fv(loc.bg, edges.page);
    paneSize = [image.width / dpr, image.height / dpr];
    gl.uniform2f(loc.shot, paneSize[0], paneSize[1]);
    gl.uniform1f(loc.fillAlpha, 1);
  }

  function accentColor() {
    const probe = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
    const m = probe.match(/^#([0-9a-f]{6})$/i);
    if (!m) return [0.07, 0.07, 0.07];
    const n = parseInt(m[1], 16);
    return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  // The panels' hairline colour (--pane-edge, an rgba()).
  function edgeColor() {
    const probe = getComputedStyle(document.documentElement).getPropertyValue("--pane-edge");
    const n = (probe.match(/[\d.]+/g) || []).map(Number);
    if (n.length < 3) return [0, 0, 0, 0];
    return [n[0] / 255, n[1] / 255, n[2] / 255, n.length > 3 ? n[3] : 1];
  }

  // Sheet pose: grab point (px, py) in hub pixels, on-screen size (w, h),
  // where on the sheet it was grabbed (gx, gy in 0..1), and rotation (radians).
  function rigid(pose, u, v) {
    const ox = (u - pose.gx) * pose.w;
    const oy = (v - pose.gy) * pose.h;
    const c = Math.cos(pose.angle);
    const s = Math.sin(pose.angle);
    return [pose.px + ox * c - oy * s, pose.py + ox * s + oy * c];
  }

  function stepBones(pose, dt) {
    const reach = Math.max(pose.w, pose.h);
    const maxLag = reach * MAX_LAG;
    for (let j = 0; j < BONES; j++) {
      for (let i = 0; i < BONES; i++) {
        const b = bones[j * BONES + i];
        const u = i / (BONES - 1);
        const v = j / (BONES - 1);
        [b.tx, b.ty] = rigid(pose, u, v);
        if (fresh) {
          b.x = b.tx; b.y = b.ty; b.vx = 0; b.vy = 0;
          continue;
        }
        const dist = Math.hypot((u - pose.gx) * pose.w, (v - pose.gy) * pose.h);
        const k = K_FAR + (K_NEAR - K_FAR) * Math.exp(-dist / (reach * 0.45));
        const c = 2 * DAMPING_RATIO * Math.sqrt(k);
        b.vx += (k * (b.tx - b.x) - c * b.vx) * dt;
        b.vy += (k * (b.ty - b.y) - c * b.vy) * dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        // Paper doesn't stretch: never let a corner trail far behind.
        const lx = b.x - b.tx;
        const ly = b.y - b.ty;
        const lag = Math.hypot(lx, ly);
        if (lag > maxLag) {
          b.x = b.tx + (lx / lag) * maxLag;
          b.y = b.ty + (ly / lag) * maxLag;
          b.vx *= 0.5;
          b.vy *= 0.5;
        }
      }
    }
    fresh = false;
  }

  // Catmull-Rom weights for the four samples around t (0..1 between p1 and p2).
  function cubicWeights(t) {
    const t2 = t * t;
    const t3 = t2 * t;
    return [
      (-t3 + 2 * t2 - t) / 2,
      (3 * t3 - 5 * t2 + 2) / 2,
      (-3 * t3 + 4 * t2 + t) / 2,
      (t3 - t2) / 2,
    ];
  }

  const smoothstep = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const easeOut = (t) => 1 - (1 - t) ** 3;

  // How far each part of the sheet is off the page (0 = stuck, 1 = lifted): a
  // front that runs out from the grab point, lifting (peel) or pressing (stick).
  function liftAt(d, reach) {
    if (phase === "held") return 1;
    if (phase === "done") return 0;
    const width = reach * 0.35 + 40;
    const t = Math.min(1, phaseTime / (phase === "peel" ? PEEL_TIME : STICK_TIME));
    const front = easeOut(t) * (reach + width);
    const behind = smoothstep(front - width, front, d); // 0 once the front has passed
    return phase === "peel" ? 1 - behind : behind;
  }

  // Height of a part of the sheet (d from the grab point) fluttering as it lands:
  // nothing until the press reaches it, then smaller and smaller hops. `border`: how
  // much of an edge that part is (EDGENESS below).
  function flutter(d, reach, border) {
    const width = reach * 0.35 + 40;
    const reached = Math.min(1, (d + width) / (reach + width)); // share of the front's run
    // When the press reaches it (inverse of easeOut), pulled closer together so the
    // edges hop more or less as one instead of rippling.
    const arrival = (1 - Math.cbrt(1 - reached)) * STICK_TIME * 0.7;
    const edge = border * (0.75 + 0.25 * (d / reach));
    return FLUTTER * bounce * edge * hop(phaseTime - arrival);
  }

  // One part's height after the press reaches it at t = 0 (1 at the first peak).
  function hop(t) {
    if (t <= 0) return 0;
    for (const [time, height] of HOPS) {
      if (t < time) return height * Math.sin((Math.PI * t) / time);
      t -= time;
    }
    return 0;
  }

  // Overall lift, for the shadow.
  function overallLift() {
    if (phase === "held") return 1;
    if (phase === "done") return 0;
    const t = Math.min(1, phaseTime / (phase === "peel" ? PEEL_TIME : STICK_TIME));
    return phase === "peel" ? easeOut(t) : 1 - easeOut(t);
  }

  const lagX = new Float32Array(BONES * BONES);
  const lagY = new Float32Array(BONES * BONES);

  // The grid never changes, so what each vertex needs from it is worked out once
  // instead of every frame. Columns and rows alike (the grid is square): grid line n
  // follows the four bones SPAN[n * 4 ..] along that axis, with Catmull-Rom WEIGHT[..].
  const SPAN = new Int32Array((SEGMENTS + 1) * 4);
  const WEIGHT = new Float64Array((SEGMENTS + 1) * 4);
  for (let n = 0; n <= SEGMENTS; n++) {
    const f = (n / SEGMENTS) * (BONES - 1);
    const n1 = Math.min(BONES - 2, Math.floor(f));
    const w = cubicWeights(f - n1);
    for (let a = 0; a < 4; a++) {
      SPAN[n * 4 + a] = Math.min(BONES - 1, Math.max(0, n1 - 1 + a));
      WEIGHT[n * 4 + a] = w[a];
    }
  }
  // How much each vertex is an edge, for the landing's flutter: only the edges hop (the
  // middle is held down), about the same all the way round. Distance from the middle
  // as a rounded square (a 4-norm): a plain max() would have a sharp ridge along the
  // diagonals, which shows as a crease in the shading.
  const EDGENESS = new Float64Array(COUNT);
  for (let j = 0; j <= SEGMENTS; j++) {
    for (let i = 0; i <= SEGMENTS; i++) {
      const ring = Math.hypot((i / SEGMENTS - 0.5) ** 2, (j / SEGMENTS - 0.5) ** 2) ** 0.5;
      EDGENESS[j * (SEGMENTS + 1) + i] = smoothstep(0.12, 0.52, ring);
    }
  }

  // Where to grow a sheet from so that, grown by up to `g`, it stays in the window:
  // its own point `c` normally; near the window's edge, moved toward that edge so the
  // sheet grows away from it instead of past it.
  function growFrom(c, lo, hi, roomLo, roomHi, g) {
    const k = g - 1;
    if (k <= 0) return c;
    return Math.min(Math.max(c, hi - (roomHi - hi) / k), lo + (lo - roomLo) / k);
  }

  function bounds(pose) {
    const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([u, v]) => rigid(pose, u, v));
    const xs = corners.map((p) => p[0]);
    const ys = corners.map((p) => p[1]);
    return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
  }

  function buildVertices(pose) {
    for (let n = 0; n < bones.length; n++) {
      lagX[n] = bones[n].x - bones[n].tx;
      lagY[n] = bones[n].y - bones[n].ty;
    }
    const page = anchor || pose; // distances for the peel/stick front, in page pixels
    const landing = phase === "stick";
    // The most each kind of rise can grow the sheet, and where to grow it from.
    const liftGrow = PERSPECTIVE / (PERSPECTIVE - LIFT - MAX_CURL);
    const hopGrow = PERSPECTIVE / (PERSPECTIVE - FLUTTER);
    const box = bounds(pose);
    const liftCenter = [
      growFrom(pose.px, box.left, box.right, room.left, room.right, liftGrow),
      growFrom(pose.py, box.top, box.bottom, room.top, room.bottom, liftGrow),
    ];
    let middle = null;
    if (landing && anchor) {
      const [mx, my] = rigid(anchor, 0.5, 0.5);
      const slot = bounds(anchor);
      middle = [
        growFrom(mx, slot.left, slot.right, room.left, room.right, hopGrow),
        growFrom(my, slot.top, slot.bottom, room.top, room.bottom, hopGrow),
      ];
    }
    const reach = Math.max(
      ...[[0, 0], [1, 0], [0, 1], [1, 1]].map(([u, v]) =>
        Math.hypot((u - page.gx) * page.w, (v - page.gy) * page.h)),
    );

    // This runs for every vertex every frame, so it's kept lean: the rotations are
    // worked out once here, the grid's weights come from tables (SPAN, WEIGHT, EDGENESS),
    // nothing is allocated per vertex, and lengths use sqrt (Math.hypot is far slower).
    const N = SEGMENTS + 1;
    const pc = Math.cos(pose.angle);
    const ps = Math.sin(pose.angle);
    const ac = anchor ? Math.cos(anchor.angle) : 1;
    const as = anchor ? Math.sin(anchor.angle) : 0;
    for (let j = 0; j <= SEGMENTS; j++) {
      const v = j / SEGMENTS;
      for (let i = 0; i <= SEGMENTS; i++) {
        const u = i / SEGMENTS;
        let ox = 0;
        let oy = 0;
        for (let b = 0; b < 4; b++) {
          const wy = WEIGHT[j * 4 + b];
          const row = SPAN[j * 4 + b] * BONES;
          for (let a = 0; a < 4; a++) {
            const w = WEIGHT[i * 4 + a] * wy;
            const n = row + SPAN[i * 4 + a];
            ox += lagX[n] * w;
            oy += lagY[n] * w;
          }
        }
        // Where a rigid sheet would have it (rigid()), then the bones' bend.
        const rx = (u - pose.gx) * pose.w;
        const ry = (v - pose.gy) * pose.h;
        let x = pose.px + rx * pc - ry * ps + ox;
        let y = pose.py + rx * ps + ry * pc + oy;

        // Parts still stuck to the page stay where the page has them.
        const du = (u - page.gx) * page.w;
        const dv = (v - page.gy) * page.h;
        const d = Math.sqrt(du * du + dv * dv);
        const lift = liftAt(d, reach);
        if (anchor && lift < 1) {
          const qx = (u - anchor.gx) * anchor.w;
          const qy = (v - anchor.gy) * anchor.h;
          const ax = anchor.px + qx * ac - qy * as;
          const ay = anchor.py + qx * as + qy * ac;
          x = ax + (x - ax) * lift;
          y = ay + (y - ay) * lift;
        }

        // Raised parts (lifted, or curling up where they trail) look bigger, seen from
        // above the cursor. The curl eases into its limit (tanh) instead of hitting it,
        // which would leave a hard crease in the shading where it tops out.
        const curl = MAX_CURL * Math.tanh((Math.sqrt(ox * ox + oy * oy) * CURL) / MAX_CURL);
        const raised = lift * (LIFT + curl);
        const grow = PERSPECTIVE / (PERSPECTIVE - raised);
        x = liftCenter[0] + (x - liftCenter[0]) * grow;
        y = liftCenter[1] + (y - liftCenter[1]) * grow;
        // Fluttering edges are seen from above the panel's middle, so no edge swings
        // further out than another.
        const k = j * N + i;
        const hopping = middle ? flutter(d, reach, EDGENESS[k]) : 0;
        if (hopping) {
          const g = PERSPECTIVE / (PERSPECTIVE - hopping);
          x = middle[0] + (x - middle[0]) * g;
          y = middle[1] + (y - middle[1]) * g;
        }
        positions[k * 2] = x;
        positions[k * 2 + 1] = y;
        heights[k] = raised + hopping;
      }
    }

    // Light each vertex by the slope of the sheet there (flat = 1).
    const dx = Math.max(1, (2 * pose.w) / SEGMENTS);
    const dy = Math.max(1, (2 * pose.h) / SEGMENTS);
    for (let j = 0; j <= SEGMENTS; j++) {
      const row = j * N;
      const up = Math.max(0, j - 1) * N;
      const down = Math.min(SEGMENTS, j + 1) * N;
      for (let i = 0; i <= SEGMENTS; i++) {
        const su = ((heights[row + Math.min(SEGMENTS, i + 1)] - heights[row + Math.max(0, i - 1)]) / dx) * 1.3;
        const sv = ((heights[down + i] - heights[up + i]) / dy) * 1.3;
        const gx = su * pc - sv * ps; // slope in screen axes
        const gy = su * ps + sv * pc;
        const len = Math.sqrt(gx * gx + gy * gy + 1);
        const light = (-gx * LIGHT[0] - gy * LIGHT[1] + LIGHT[2]) / len / LIGHT[2];
        lights[row + i] = softLimit(light, 0.76, 1.18);
      }
    }
    // Soften it a little more, so light and shade blend like on paper, without lines
    // along the grid's triangles.
    smooth(lights);
    smooth(lights);
  }

  // Brightness eases into its limits instead of being cut off at them (a cut-off
  // shows as a hard edge where it starts).
  function softLimit(x, lo, hi) {
    return x > 1 ? 1 + (hi - 1) * Math.tanh((x - 1) / (hi - 1)) : 1 - (1 - lo) * Math.tanh((1 - x) / (1 - lo));
  }

  // One 1-2-1 blur pass over the grid, across and then down.
  function smooth(values) {
    const n = SEGMENTS + 1;
    for (let j = 0; j < n; j++) {
      const row = j * n;
      for (let i = 0; i < n; i++) {
        blurred[row + i] = (values[row + Math.max(0, i - 1)] + 2 * values[row + i] + values[row + Math.min(SEGMENTS, i + 1)]) / 4;
      }
    }
    for (let j = 0; j < n; j++) {
      const row = j * n;
      const up = Math.max(0, j - 1) * n;
      const down = Math.min(SEGMENTS, j + 1) * n;
      for (let i = 0; i < n; i++) values[row + i] = (blurred[up + i] + 2 * blurred[row + i] + blurred[down + i]) / 4;
    }
  }

  return {
    // Show a snapshot (ImageBitmap / canvas) on the mesh layer inside `container`.
    // With `page` (the pose it's lying at), it peels off from there; without, it
    // starts out already lifted. `dark`: how much of the shading on slopes facing
    // away from the light shows (lower for flat, light pictures, where it reads as
    // smudges rather than folds). `outline: false` leaves out the accent outline, for
    // a sheet nobody is holding (a split's new panel sliding out); `tempo` above 1
    // plays its peel and landing faster; `bounce` below 1 makes its edges hop less
    // as it lands; `shadow` below 1 gives it a lighter, tighter shadow.
    begin(container, image, page = null, dark = 1, edge = false, { outline = true, tempo: speed = 1, bounce: hops = 1, shadow: shade = 1 } = {}) {
      outlined = outline;
      tempo = speed;
      bounce = hops;
      shadow = shade;
      clearTimeout(releaseTimer);
      try {
        if (!canvas && !setup(container)) return false;
      } catch (err) {
        console.warn("Patchtab: mesh unavailable", err);
        return false;
      }
      const box = container.getBoundingClientRect();
      const dpr = devicePixelRatio || 1;
      canvas.width = Math.round(innerWidth * dpr);
      canvas.height = Math.round(innerHeight * dpr);
      gl.viewport(0, 0, canvas.width, canvas.height);
      useImage(image);
      gl.uniform2f(loc.view, innerWidth, innerHeight);
      gl.uniform2f(loc.origin, box.left, box.top);
      origin = [box.left, box.top];
      room = { left: -box.left, top: -box.top, right: innerWidth - box.left, bottom: innerHeight - box.top };
      gl.uniform3fv(loc.accent, accentColor());
      gl.uniform1f(loc.border, BORDER);
      gl.uniform1f(loc.dark, dark);
      paneRadius = parseFloat(getComputedStyle(container).getPropertyValue("--radius")) || 20;
      gl.uniform1f(loc.shotRadius, paneRadius);
      gl.uniform4fv(loc.edge, edge ? edgeColor() : [0, 0, 0, 0]);
      fresh = true;
      anchor = page;
      phase = page ? "peel" : "held";
      phaseTime = 0;
      cancelAnimationFrame(vanishFrame);
      vanishFrame = 0;
      gl.uniform1f(loc.vanish, -1);
      canvas.classList.remove("fading");
      canvas.classList.add("show");
      return true;
    },

    // Press the sheet down onto the page at `page` (its pose in its new slot).
    // Waits for a peel that's still running to finish first.
    stick(page) {
      if (phase !== "held") return false;
      anchor = page;
      phase = "stick";
      phaseTime = 0;
      return true;
    },

    get phase() {
      return phase;
    },

    // How far the peel has got (0..1); 1 once it's done or when there was none.
    get peeled() {
      return phase === "peel" ? Math.min(1, phaseTime / PEEL_TIME) : 1;
    },

    // Advance by dt seconds toward `pose` and draw.
    frame(pose, dt) {
      lastPose = pose;
      if (!gl) return;
      phaseTime += dt * tempo;
      if (phase === "peel" && phaseTime >= PEEL_TIME) {
        phase = "held";
        anchor = null;
      } else if (phase === "stick" && phaseTime >= LAND_TIME) {
        phase = "done";
      }
      const steps = Math.ceil(dt / (1 / 240));
      for (let i = 0; i < steps; i++) stepBones(pose, dt / steps);
      buildVertices(pose);

      // The fluttering edges cast a little shadow too.
      const lift = overallLift() + (phase === "stick" ? 0.3 * bounce * hop(phaseTime - STICK_TIME * 0.7) : 0);
      canvas.style.filter =
        `drop-shadow(0 ${(2 + 22 * lift) * shadow}px ${(4 + 30 * lift) * shadow}px rgba(0, 0, 0, ${(0.16 + 0.22 * lift) * shadow}))`;

      gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, positions);
      gl.bindBuffer(gl.ARRAY_BUFFER, lightBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, lights);
      gl.uniform2f(loc.size, pose.w, pose.h);
      // Landing in a slot of another shape: the picture covers it (like CSS
      // object-fit: cover), kept to the top left where a site stays put as it re-lays
      // out, so there's never empty space; it may zoom in a little until the live
      // panel takes over.
      const sheet = pose.w / pose.h;
      const shot = paneSize[0] / paneSize[1];
      const cropW = Math.min(1, sheet / shot);
      const cropH = Math.min(1, shot / sheet);
      gl.uniform4f(loc.crop, 0, 0, cropW, cropH);
      // Held and shrunk, the corners shrink with it (but stay a little round); on the
      // way down they become the live panel's exactly, whatever size it lands at, so
      // the hand-over has no corner of the hub or the live panel peeking out.
      const scale = Math.min(1, pose.w / paneSize[0], pose.h / paneSize[1]);
      const held = Math.max(RADIUS, paneRadius * scale);
      gl.uniform1f(loc.radius, paneRadius + (held - paneRadius) * overallLift());
      // The outline marks the held sheet: it comes with the peel and goes with the
      // press, so it isn't there to trace the landing's flutter or dissolve at the end.
      gl.uniform1f(loc.ring, outlined ? overallLift() : 0);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_SHORT, 0);
    },

    // Swap the sheet's picture (e.g. an empty card redrawn for the spot it lands in).
    retexture(image) {
      if (gl && image) useImage(image);
    },

    // True once the sheet has stuck back down.
    settled() {
      return phase === "done";
    },

    // Fade the sheet out over the live panel that has just reappeared under it.
    // Done. `reshaped`: it landed in a spot of another shape, so the live panel looks
    // different from the picture. Otherwise the picture matches the live panel
    // exactly and the sheet just goes. When it doesn't match, the picture dissolves
    // into the page's plain background, which then fades into the live panel, so the
    // two never show at once.
    end(reshaped = false) {
      if (!canvas) return;
      cancelAnimationFrame(vanishFrame);
      const pose = lastPose;
      if (!reshaped || !pose || !gl || matchMedia("(prefers-reduced-motion: reduce)").matches) {
        canvas.classList.remove("show");
        releaseSoon();
        return;
      }
      // It's lying flat now: no outline and no shadow around it while it vanishes,
      // so nothing traces the live panel's edge.
      gl.uniform1f(loc.ring, 0);
      canvas.style.filter = "none";
      const start = performance.now();
      const step = (now) => {
        const t = Math.min(1, (now - start) / 1000 / VANISH_TIME);
        gl.uniform1f(loc.vanish, t * t * (3 - 2 * t)); // eases in and out
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_SHORT, 0);
        if (t < 1) vanishFrame = requestAnimationFrame(step);
        else {
          vanishFrame = 0;
          canvas.classList.add("fading"); // the plain colour fades into the live panel
          canvas.classList.remove("show");
          releaseSoon();
        }
      };
      vanishFrame = requestAnimationFrame(step);
    },
  };
})();
