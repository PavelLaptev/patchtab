// Brings the Patchtab icon (icons/patchtab/icon.svg) beside the wordmark to
// life with WebGL, while keeping its look: the pale sage face, the soft green
// smudges and the inner shadows all come from the SVG itself. The SVG stays in
// the page as the fallback and shows when WebGL is missing.
//
// How it works: the icon is drawn into one texture as is, and its outline goes
// into a second texture with two blurred copies (a height map for a faint,
// rounded edge). On top of the icon's own colours the shader drifts two soft
// pools of light and shade very slowly, and a faint highlight follows the
// pointer.

(() => {
  const logo = document.querySelector(".logo");
  const canvas = logo?.querySelector(".logo-metal");
  const source = logo?.querySelector(".logo-fallback");
  if (!logo || !canvas || !source) return;

  const gl = canvas.getContext("webgl", { premultipliedAlpha: true, alpha: true, antialias: false });
  if (!gl) return;

  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");

  const VERT = `
    attribute vec2 a_pos;
    varying vec2 v_uv;
    void main() {
      v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
      gl_Position = vec4(a_pos, 0.0, 1.0);
    }`;

  const FRAG = `
    precision highp float;
    uniform sampler2D u_tex;
    uniform sampler2D u_color;
    uniform vec2 u_texel;
    uniform float u_time;
    uniform vec2 u_pointer;
    varying vec2 v_uv;

    float height(vec2 uv) {
      vec4 t = texture2D(u_tex, uv);
      return t.g * 0.6 + t.b * 0.4;
    }

    float pool(vec2 uv, vec2 center, float size) {
      vec2 d = uv - center;
      return exp(-dot(d, d) / size);
    }

    void main() {
      vec4 t = texture2D(u_tex, v_uv);
      float a = t.r;
      if (a < 0.002) { gl_FragColor = vec4(0.0); return; }
      vec3 col = texture2D(u_color, v_uv).rgb;

      // Two soft pools drifting on slow, unrelated loops: a light one that
      // leans toward the pointer, and a shade on the opposite side.
      float s = u_time;
      vec2 lightAt = vec2(0.32, 0.28)
        + 0.16 * vec2(sin(s * 0.13), cos(s * 0.09))
        + 0.10 * u_pointer;
      vec2 shadeAt = vec2(0.70, 0.74)
        + 0.16 * vec2(cos(s * 0.07 + 1.3), sin(s * 0.11 + 0.4));
      col += vec3(0.95, 1.0, 0.95) * pool(v_uv, lightAt, 0.07) * 0.16;
      col *= 1.0 - pool(v_uv, shadeAt, 0.09) * 0.14;

      // A faint sheen off the rounded edge.
      vec2 e = u_texel * 1.5;
      float dx = height(v_uv + vec2(e.x, 0.0)) - height(v_uv - vec2(e.x, 0.0));
      float dy = height(v_uv + vec2(0.0, e.y)) - height(v_uv - vec2(0.0, e.y));
      vec3 n = normalize(vec3(-dx, dy, 0.8));
      vec3 light = normalize(vec3(u_pointer.x * 0.9, 0.35 - u_pointer.y * 0.7, 1.0));
      float spec = pow(max(dot(reflect(-light, n), vec3(0.0, 0.0, 1.0)), 0.0), 12.0);
      col += spec * 0.06;

      gl_FragColor = vec4(col * a, a);
    }`;

  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      console.warn("metal-logo:", gl.getShaderInfoLog(s));
      return null;
    }
    return s;
  }

  const vs = compile(gl.VERTEX_SHADER, VERT);
  const fs = compile(gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return;
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
  gl.useProgram(program);

  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(program, "a_pos");
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  const uTexel = gl.getUniformLocation(program, "u_texel");
  const uTime = gl.getUniformLocation(program, "u_time");
  const uPointer = gl.getUniformLocation(program, "u_pointer");
  gl.uniform1i(gl.getUniformLocation(program, "u_tex"), 0);
  gl.uniform1i(gl.getUniformLocation(program, "u_color"), 1);

  function makeTexture(unit) {
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }
  const shapeTexture = makeTexture(0);
  const colorTexture = makeTexture(1);

  // Separable box blur, run three times (close to a Gaussian).
  function blur(src, w, h, radius) {
    let a = Float32Array.from(src);
    let b = new Float32Array(a.length);
    const r = Math.max(1, Math.round(radius));
    const norm = 1 / (2 * r + 1);
    for (let pass = 0; pass < 3; pass++) {
      for (let y = 0; y < h; y++) {
        const row = y * w;
        let sum = 0;
        for (let i = -r; i <= r; i++) sum += a[row + Math.min(w - 1, Math.max(0, i))];
        for (let x = 0; x < w; x++) {
          b[row + x] = sum * norm;
          sum += a[row + Math.min(w - 1, x + r + 1)] - a[row + Math.max(0, x - r)];
        }
      }
      for (let x = 0; x < w; x++) {
        let sum = 0;
        for (let i = -r; i <= r; i++) sum += b[Math.min(h - 1, Math.max(0, i)) * w + x];
        for (let y = 0; y < h; y++) {
          a[y * w + x] = sum * norm;
          sum += b[Math.min(h - 1, y + r + 1) * w + x] - b[Math.max(0, y - r) * w + x];
        }
      }
    }
    return a;
  }

  let image = null;
  let ready = false;

  function buildTexture() {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !image) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(rect.width * dpr);
    const h = Math.round(rect.height * dpr);
    canvas.width = w;
    canvas.height = h;

    const scratch = document.createElement("canvas");
    scratch.width = w;
    scratch.height = h;
    const ctx = scratch.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(image, 0, 0, w, h);
    const pixels = ctx.getImageData(0, 0, w, h).data;

    const alpha = new Float32Array(w * h);
    for (let i = 0; i < alpha.length; i++) alpha[i] = pixels[i * 4 + 3] / 255;

    // Blur radii in CSS pixels at the 52px design size, scaled with the icon.
    const scale = (rect.width / 52) * dpr;
    const near = blur(alpha, w, h, 0.8 * scale);
    const far = blur(alpha, w, h, 1.8 * scale);

    const data = new Uint8Array(w * h * 4);
    for (let i = 0; i < alpha.length; i++) {
      data[i * 4] = alpha[i] * 255;
      data[i * 4 + 1] = near[i] * 255;
      data[i * 4 + 2] = far[i] * 255;
      data[i * 4 + 3] = 255;
    }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, shapeTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    // The icon's own colours, unpremultiplied as getImageData returns them.
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, colorTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(pixels.buffer));
    gl.viewport(0, 0, w, h);
    gl.uniform2f(uTexel, 1 / w, 1 / h);
    ready = true;
  }

  // Pointer position relative to the logo, eased so the light glides.
  const pointer = { x: -0.35, y: -0.5, tx: -0.35, ty: -0.5 };
  window.addEventListener("pointermove", (event) => {
    const rect = canvas.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    pointer.tx = Math.max(-1.5, Math.min(1.5, (event.clientX - cx) / 400));
    pointer.ty = Math.max(-1.5, Math.min(1.5, (event.clientY - cy) / 300));
    if (reduceMotion.matches) draw(0);
  }, { passive: true });

  function draw(time) {
    if (!ready) return;
    const ease = reduceMotion.matches ? 1 : 0.03;
    pointer.x += (pointer.tx - pointer.x) * ease;
    pointer.y += (pointer.ty - pointer.y) * ease;
    gl.uniform1f(uTime, reduceMotion.matches ? 0 : time / 1000);
    gl.uniform2f(uPointer, pointer.x, pointer.y);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  let frame = 0;
  let visible = true;
  function loop(time) {
    draw(time);
    frame = visible && !reduceMotion.matches ? requestAnimationFrame(loop) : 0;
  }
  function start() {
    if (!frame && visible && !reduceMotion.matches) frame = requestAnimationFrame(loop);
    else draw(performance.now());
  }

  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) start();
  }).observe(canvas);

  reduceMotion.addEventListener("change", start);

  new ResizeObserver(() => {
    buildTexture();
    draw(performance.now());
  }).observe(canvas);

  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    logo.classList.remove("is-metal");
  });

  const img = new Image();
  img.onload = () => {
    image = img;
    buildTexture();
    if (!ready) return;
    logo.classList.add("is-metal");
    start();
  };
  img.src = source.currentSrc || source.src;
})();
