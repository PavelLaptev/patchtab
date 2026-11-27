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
  const STICK_TIME = 0.32; // seconds for the press to run out to the edges
  // Paper doesn't bounce as a whole: once the press has reached a part of the sheet,
  // the air under it makes that part flutter: one hop up off the page, a smaller
  // second one, and it lies flat. Only the edges hop; the middle is already held down.
  const FLUTTER = 30; // first hop at the edges (px off the page)
  const HOPS = [ // [seconds, height as a share of FLUTTER]
    [0.2, 1],
    [0.14, 0.3],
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
    uniform sampler2D u_tex;
    uniform vec2 u_size;
    uniform vec3 u_accent;
    uniform float u_radius;
    uniform float u_border;
    uniform float u_ring;
    uniform vec4 u_crop; // xy: offset, zw: scale, into the snapshot
    uniform vec3 u_fill; // past the snapshot's edges: its average edge colour
    uniform float u_dark;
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
      vec3 picture = mix(texture2D(u_tex, clamp(t, 0.0, 1.0)).rgb, u_fill, past);
      vec3 color = mix(picture, u_accent, ring);
      float shade = v_light - 1.0;
      color = shade > 0.0 ? mix(color, vec3(1.0), shade) : color * (1.0 + shade * u_dark);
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

  function setup(container) {
    canvas = document.createElement("canvas");
    canvas.id = "mesh-layer";
    container.append(canvas);
    gl = canvas.getContext("webgl", { premultipliedAlpha: true, antialias: true });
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
      fill: gl.getUniformLocation(program, "u_fill"),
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

  // The average colour along a picture's edges, to fill past them.
  function edgeColor(image) {
    const N = 24;
    const ctx = new OffscreenCanvas(N, N).getContext("2d", { willReadFrequently: true });
    ctx.drawImage(image, 0, 0, N, N);
    const { data } = ctx.getImageData(0, 0, N, N);
    const sum = [0, 0, 0];
    let n = 0;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        if (x > 0 && y > 0 && x < N - 1 && y < N - 1) continue;
        for (let c = 0; c < 3; c++) sum[c] += data[(y * N + x) * 4 + c];
        n++;
      }
    }
    return sum.map((v) => v / n / 255);
  }

  // Put `image` on the sheet (a snapshot, or a drawn card) and note its size.
  function useImage(image) {
    const dpr = devicePixelRatio || 1;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.uniform3fv(loc.fill, edgeColor(image));
    paneSize = [image.width / dpr, image.height / dpr];
  }

  function accentColor() {
    const probe = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
    const m = probe.match(/^#([0-9a-f]{6})$/i);
    if (!m) return [0.07, 0.07, 0.07];
    const n = parseInt(m[1], 16);
    return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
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
  // nothing until the press reaches it, then smaller and smaller hops.
  function flutter(d, reach, u, v) {
    const width = reach * 0.35 + 40;
    const reached = Math.min(1, (d + width) / (reach + width)); // share of the front's run
    // When the press reaches it (inverse of easeOut), pulled closer together so the
    // edges hop more or less as one instead of rippling.
    const arrival = (1 - Math.cbrt(1 - reached)) * STICK_TIME * 0.7;
    // Only the edges (the middle is held down), about the same all the way round.
    // Distance from the middle as a rounded square (a 4-norm): a plain max() would
    // have a sharp ridge along the diagonals, which shows as a crease in the shading.
    const ring = Math.hypot((u - 0.5) ** 2, (v - 0.5) ** 2) ** 0.5;
    const border = smoothstep(0.12, 0.52, ring);
    const edge = border * (0.75 + 0.25 * (d / reach));
    return FLUTTER * edge * hop(phaseTime - arrival);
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
    const last = BONES - 1;
    for (let n = 0; n < bones.length; n++) {
      lagX[n] = bones[n].x - bones[n].tx;
      lagY[n] = bones[n].y - bones[n].ty;
    }
    const at = (i, j) => Math.min(last, Math.max(0, j)) * BONES + Math.min(last, Math.max(0, i));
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

    for (let j = 0; j <= SEGMENTS; j++) {
      const v = j / SEGMENTS;
      const fy = v * last;
      const j1 = Math.min(last - 1, Math.floor(fy));
      const wy = cubicWeights(fy - j1);
      for (let i = 0; i <= SEGMENTS; i++) {
        const u = i / SEGMENTS;
        const fx = u * last;
        const i1 = Math.min(last - 1, Math.floor(fx));
        const wx = cubicWeights(fx - i1);
        let ox = 0;
        let oy = 0;
        for (let b = 0; b < 4; b++) {
          for (let a = 0; a < 4; a++) {
            const w = wx[a] * wy[b];
            const n = at(i1 - 1 + a, j1 - 1 + b);
            ox += lagX[n] * w;
            oy += lagY[n] * w;
          }
        }
        let [x, y] = rigid(pose, u, v);
        x += ox;
        y += oy;

        // Parts still stuck to the page stay where the page has them.
        const d = Math.hypot((u - page.gx) * page.w, (v - page.gy) * page.h);
        const lift = liftAt(d, reach);
        if (anchor && lift < 1) {
          const [ax, ay] = rigid(anchor, u, v);
          x = ax + (x - ax) * lift;
          y = ay + (y - ay) * lift;
        }

        // Raised parts (lifted, or curling up where they trail) look bigger, seen from
        // above the cursor. The curl eases into its limit (tanh) instead of hitting it,
        // which would leave a hard crease in the shading where it tops out.
        const curl = MAX_CURL * Math.tanh((Math.hypot(ox, oy) * CURL) / MAX_CURL);
        const raised = lift * (LIFT + curl);
        const grow = PERSPECTIVE / (PERSPECTIVE - raised);
        x = liftCenter[0] + (x - liftCenter[0]) * grow;
        y = liftCenter[1] + (y - liftCenter[1]) * grow;
        // Fluttering edges are seen from above the panel's middle, so no edge swings
        // further out than another.
        const hopping = middle ? flutter(d, reach, u, v) : 0;
        if (hopping) {
          const g = PERSPECTIVE / (PERSPECTIVE - hopping);
          x = middle[0] + (x - middle[0]) * g;
          y = middle[1] + (y - middle[1]) * g;
        }
        const k = j * (SEGMENTS + 1) + i;
        positions[k * 2] = x;
        positions[k * 2 + 1] = y;
        heights[k] = raised + hopping;
      }
    }

    // Light each vertex by the slope of the sheet there (flat = 1).
    const dx = Math.max(1, (2 * pose.w) / SEGMENTS);
    const dy = Math.max(1, (2 * pose.h) / SEGMENTS);
    const c = Math.cos(pose.angle);
    const s = Math.sin(pose.angle);
    const h = (i, j) => heights[Math.min(SEGMENTS, Math.max(0, j)) * (SEGMENTS + 1) + Math.min(SEGMENTS, Math.max(0, i))];
    for (let j = 0; j <= SEGMENTS; j++) {
      for (let i = 0; i <= SEGMENTS; i++) {
        const su = ((h(i + 1, j) - h(i - 1, j)) / dx) * 1.3;
        const sv = ((h(i, j + 1) - h(i, j - 1)) / dy) * 1.3;
        const gx = su * c - sv * s; // slope in screen axes
        const gy = su * s + sv * c;
        const len = Math.hypot(gx, gy, 1);
        const light = (-gx * LIGHT[0] - gy * LIGHT[1] + LIGHT[2]) / len / LIGHT[2];
        lights[j * (SEGMENTS + 1) + i] = softLimit(light, 0.76, 1.18);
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
    const at = (src, i, j) => src[Math.min(SEGMENTS, Math.max(0, j)) * n + Math.min(SEGMENTS, Math.max(0, i))];
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++)
        blurred[j * n + i] = (at(values, i - 1, j) + 2 * at(values, i, j) + at(values, i + 1, j)) / 4;
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++)
        values[j * n + i] = (at(blurred, i, j - 1) + 2 * at(blurred, i, j) + at(blurred, i, j + 1)) / 4;
  }

  return {
    // Show a snapshot (ImageBitmap / canvas) on the mesh layer inside `container`.
    // With `page` (the pose it's lying at), it peels off from there; without, it
    // starts out already lifted. `dark`: how much of the shading on slopes facing
    // away from the light shows (lower for flat, light pictures, where it reads as
    // smudges rather than folds).
    begin(container, image, page = null, dark = 1) {
      try {
        if (!canvas && !setup(container)) return false;
      } catch (err) {
        console.warn("Split New Tab: mesh unavailable", err);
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
      fresh = true;
      anchor = page;
      phase = page ? "peel" : "held";
      phaseTime = 0;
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
      if (!gl) return;
      phaseTime += dt;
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
      const lift = overallLift() + (phase === "stick" ? 0.3 * hop(phaseTime - STICK_TIME * 0.7) : 0);
      canvas.style.filter =
        `drop-shadow(0 ${2 + 22 * lift}px ${4 + 30 * lift}px rgba(0, 0, 0, ${0.16 + 0.22 * lift}))`;

      gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, positions);
      gl.bindBuffer(gl.ARRAY_BUFFER, lightBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, lights);
      gl.uniform2f(loc.size, pose.w, pose.h);
      // Landing in a slot of another size: show the snapshot at its real size (pose.k
      // is the sheet's scale), kept to the top left, where a site stays put as it
      // re-lays out to a new width, instead of zooming it to fill; past its edges,
      // its edge colour.
      const k = pose.k || 1;
      const cropW = pose.w / k / paneSize[0];
      const cropH = pose.h / k / paneSize[1];
      gl.uniform4f(loc.crop, 0, 0, cropW, cropH);
      // Full size, the corners match the live panel's exactly (so the snapshot's own
      // corners never show); shrunk, they stay a little rounder.
      const scale = Math.min(pose.w / paneSize[0], pose.h / paneSize[1]);
      gl.uniform1f(loc.radius, Math.max(RADIUS, paneRadius * scale));
      // The outline marks the held sheet: it comes with the peel and goes with the
      // press, so it isn't there to trace the landing's flutter or dissolve at the end.
      gl.uniform1f(loc.ring, overallLift());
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
    end() {
      if (!canvas) return;
      canvas.classList.add("fading");
      canvas.classList.remove("show");
    },
  };
})();
