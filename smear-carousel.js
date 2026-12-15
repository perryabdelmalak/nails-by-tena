/* Smear carousel: a row of photos that stretches into streaks at the edges of the screen.
   Vanilla port of the React/WebGL2 component, same shaders and motion. Falls back to a plain
   scroll-snap row where WebGL2 is missing or the visitor asks for reduced motion. */
(function () {
  "use strict";

  var COLUMNS = 72, ROWS = 12;

  var COVER = [
    "vec2 cover(vec2 uv, vec2 box, vec2 img) {",
    "  float rb = box.x / box.y;",
    "  float ri = img.x / img.y;",
    "  vec2 s = rb > ri ? vec2(1.0, ri / rb) : vec2(rb / ri, 1.0);",
    "  return (uv - 0.5) * s + 0.5;",
    "}"
  ].join("\n");

  var VERTEX = [
    "#version 300 es",
    "in vec2 aPos;",
    "uniform vec2 uView;",
    "uniform vec2 uCard;",
    "uniform float uCenter;",
    "uniform float uScale;",
    "uniform float uStart;",
    "uniform float uPush;",
    "uniform float uFlare;",
    "out vec2 vUv;",
    "out vec2 vLocal;",
    "out float vT;",
    "out float vStretch;",
    "void main() {",
    "  vec2 local = (aPos - 0.5) * uCard * uScale;",
    "  float hw = uView.x * 0.5;",
    "  float nx = (uCenter + local.x) / hw;",
    "  float t = max(0.0, abs(nx) - uStart) / (1.0 - uStart);",
    "  float x = sign(nx) * (abs(nx) + uPush * t * t * t);",
    "  float y = local.y * (1.0 + uFlare * t * t) / (uView.y * 0.5);",
    "  gl_Position = vec4(x, -y, 0.0, 1.0);",
    "  vUv = aPos;",
    "  vLocal = local;",
    "  vT = t;",
    "  vStretch = 1.0 + 3.0 * uPush * t * t / (1.0 - uStart);",
    "}"
  ].join("\n");

  var FRAGMENT = [
    "#version 300 es",
    "precision highp float;",
    "in vec2 vUv;",
    "in vec2 vLocal;",
    "in float vT;",
    "in float vStretch;",
    "uniform sampler2D uImage;",
    "uniform vec2 uImageSize;",
    "uniform vec2 uCard;",
    "uniform float uScale;",
    "uniform float uRadius;",
    "uniform float uPx;",
    "uniform float uSmearBlur;",
    "out vec4 outColor;",
    COVER,
    "void main() {",
    "  vec2 uv = cover(vUv, uCard, uImageSize);",
    "  float blur = clamp((vStretch - 1.0) * 0.014, 0.0, 0.2) * uSmearBlur;",
    "  vec2 dx = dFdx(uv);",
    "  vec2 dy = dFdy(uv);",
    "  float autoLod = max(0.0, log2(max(length(dx * uImageSize), length(dy * uImageSize))));",
    "  vec3 c;",
    "  if (blur > 0.0006) {",
    "    c = vec3(0.0);",
    "    float total = 0.0;",
    "    float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;",
    "    float lod = max(autoLod, log2(blur * uImageSize.x / 15.0) - 1.0);",
    "    for (int k = 0; k < 16; k++) {",
    "      float f = (float(k) + jitter) / 15.0 - 0.5;",
    "      float wgt = 1.0 - abs(f);",
    "      c += textureLod(uImage, uv + vec2(f * blur, 0.0), lod).rgb * wgt;",
    "      total += wgt;",
    "    }",
    "    c /= total;",
    "  } else {",
    "    c = textureGrad(uImage, uv, dx, dy).rgb;",
    "  }",
    "  float l = dot(c, vec3(0.299, 0.587, 0.114));",
    "  c = mix(vec3(l), c, 1.0 + 0.4 * min(vT, 1.0));",
    "  vec2 q = abs(vLocal) - (uCard * uScale * 0.5 - uRadius);",
    "  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - uRadius;",
    "  float w = 1.0 / uPx + vT * vT * 70.0;",
    "  float a = clamp((0.5 / uPx - d) / w, 0.0, 1.0);",
    "  outColor = vec4(c * a, a);",
    "}"
  ].join("\n");

  function getGL(canvas) {
    try {
      return canvas.getContext("webgl2", { antialias: true, alpha: true, premultipliedAlpha: true, powerPreference: "high-performance" });
    } catch (e) { return null; }
  }

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  function compile(gl, vs, fs) {
    function shader(type, src) {
      var s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) console.error(gl.getShaderInfoLog(s));
      return s;
    }
    var program = gl.createProgram();
    gl.attachShader(program, shader(gl.VERTEX_SHADER, vs));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) console.error(gl.getProgramInfoLog(program));
    var cache = {};
    return {
      program: program,
      u: function (name) {
        if (!(name in cache)) cache[name] = gl.getUniformLocation(program, name);
        return cache[name];
      }
    };
  }

  function planeVertices(columns, rows) {
    var out = [];
    for (var y = 0; y < rows; y++) {
      for (var x = 0; x < columns; x++) {
        var x0 = x / columns, y0 = y / rows, x1 = (x + 1) / columns, y1 = (y + 1) / rows;
        out.push(x0, y0, x1, y0, x0, y1, x0, y1, x1, y0, x1, y1);
      }
    }
    return new Float32Array(out);
  }

  function loadPhoto(gl, src, onReady) {
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    var photo = { tex: tex, w: 1, h: 1, ready: false, img: new Image() };
    photo.img.crossOrigin = "anonymous";
    photo.img.decoding = "async";
    photo.img.onload = function () {
      var done = function () {
        if (gl.isContextLost() || !photo.img.onload) return;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, photo.img);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        photo.w = photo.img.naturalWidth; photo.h = photo.img.naturalHeight; photo.ready = true;
        onReady();
      };
      done();
    };
    photo.img.src = src;
    return photo;
  }

  function fitCanvas(canvas, maxDpr) {
    var dpr = Math.min(window.devicePixelRatio || 1, maxDpr || 2);
    var w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    var h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width === w && canvas.height === h) return false;
    canvas.width = w; canvas.height = h;
    return true;
  }

  function frameLoop(el, frame) {
    var raf = 0, last = 0, onScreen = true;
    function tick(now) {
      var dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
      last = now;
      raf = frame(dt, now) && onScreen && !document.hidden ? requestAnimationFrame(tick) : 0;
      if (!raf) last = 0;
    }
    function wake() { if (!raf && onScreen && !document.hidden) raf = requestAnimationFrame(tick); }
    var io = new IntersectionObserver(function (es) { onScreen = es[0].isIntersecting; wake(); });
    io.observe(el);
    document.addEventListener("visibilitychange", wake);
    return { wake: wake, stop: function () { cancelAnimationFrame(raf); io.disconnect(); document.removeEventListener("visibilitychange", wake); } };
  }

  function mod(n, m) { return ((n % m) + m) % m; }

  window.initSmearCarousel = function (host, canvas, items, opts) {
    opts = opts || {};
    var settings = {
      smear: opts.smear != null ? opts.smear : 0.35,
      flare: opts.flare != null ? opts.flare : 0.4,
      depth: opts.depth != null ? opts.depth : 0,
      spacing: opts.spacing != null ? opts.spacing : 1.1,
      radius: opts.radius != null ? opts.radius : 14
    };
    var titleEl = opts.titleEl, captionEl = opts.captionEl, countEl = opts.countEl, onIndex = opts.onIndex;
    var gl = getGL(canvas);
    if (!gl || prefersReducedMotion()) return null;

    var n = items.length;
    if (!n) return null;
    var slots = n * Math.ceil(9 / n);
    var program = compile(gl, VERTEX, FRAGMENT);
    var plane = planeVertices(COLUMNS, ROWS);
    var vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    var buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, plane, gl.STATIC_DRAW);
    var aPos = gl.getAttribLocation(program.program, "aPos");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    var wake = function () {};
    function warm(photo) {
      gl.useProgram(program.program);
      gl.bindVertexArray(vao);
      gl.viewport(0, 0, 1, 1);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, photo.tex);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
      wake();
    }
    var photos = items.map(function (it) {
      var photo = loadPhoto(gl, it.src, function () { warm(photo); });
      return photo;
    });

    var row = { pos: 0, target: 0, vel: 0 };
    var drag = null, wheelSnap = 0, view = { w: 1, h: 1, dpr: 1 }, shown = -1;

    function measure() {
      var cardH = Math.min(view.h * 0.54, view.w * 0.62 * 1.25);
      var cardW = cardH * 0.8;
      var pitch = cardW * settings.spacing;
      return { cardW: cardW, cardH: cardH, pitch: pitch, start: Math.min(0.85, Math.max(0.3, pitch / (view.w / 2) + 0.1)) };
    }
    function sink(off) { return 1 - settings.depth * 0.55 * Math.exp(-Math.pow(Math.abs(off) - 1, 2) / 0.22); }
    function push() { return settings.smear * 1.6 + Math.min(1, Math.abs(row.vel) / 7) * 0.7; }
    function bend(x, start) {
      var nx = x / (view.w / 2);
      var t = Math.max(0, Math.abs(nx) - start) / (1 - start);
      return { x: Math.sign(nx) * (Math.abs(nx) + push() * t * t * t) * (view.w / 2), t: t };
    }
    function cards() {
      var m = measure(), list = [];
      for (var k = 0; k < slots; k++) {
        var off = mod(k - row.pos + slots / 2, slots) - slots / 2;
        var center = off * m.pitch;
        if (Math.abs(center) > view.w * 1.2 + m.cardW) continue;
        var s = sink(off);
        var t = Math.max(0, Math.abs(center / (view.w / 2)) - m.start) / (1 - m.start);
        list.push({ k: k, off: off, center: center, s: s, near: s + t * t });
      }
      return list.sort(function (a, b) { return a.near - b.near; });
    }
    function resize() {
      fitCanvas(canvas);
      view = { w: canvas.clientWidth, h: canvas.clientHeight, dpr: canvas.width / Math.max(1, canvas.clientWidth) };
      wake();
    }
    var ro = new ResizeObserver(resize);
    ro.observe(canvas);

    function draw() {
      var m = measure();
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(program.program);
      gl.bindVertexArray(vao);
      gl.uniform2f(program.u("uView"), view.w, view.h);
      gl.uniform2f(program.u("uCard"), m.cardW, m.cardH);
      gl.uniform1f(program.u("uStart"), m.start);
      gl.uniform1f(program.u("uPush"), push());
      gl.uniform1f(program.u("uFlare"), settings.flare * 3);
      gl.uniform1f(program.u("uRadius"), settings.radius);
      gl.uniform1f(program.u("uPx"), view.dpr);
      gl.uniform1f(program.u("uSmearBlur"), 0.6 + settings.smear * 0.8);
      gl.uniform1i(program.u("uImage"), 0);
      gl.activeTexture(gl.TEXTURE0);
      var list = cards();
      for (var i = 0; i < list.length; i++) {
        var c = list[i];
        var photo = photos[c.k % n];
        if (!photo.ready) continue;
        gl.uniform1f(program.u("uCenter"), c.center);
        gl.uniform1f(program.u("uScale"), c.s);
        gl.uniform2f(program.u("uImageSize"), photo.w, photo.h);
        gl.bindTexture(gl.TEXTURE_2D, photo.tex);
        gl.drawArrays(gl.TRIANGLES, 0, plane.length / 2);
      }
      gl.bindVertexArray(null);
    }

    function frame(dt, now) {
      if (wheelSnap && now > wheelSnap) { row.target = Math.round(row.target); wheelSnap = 0; }
      if (!drag) {
        var k = 70;
        var acc = k * (row.target - row.pos) - 2 * Math.sqrt(k) * row.vel;
        row.vel += acc * dt;
        row.pos += row.vel * dt;
      }
      var settled = !drag && !wheelSnap && Math.abs(row.target - row.pos) < 0.0004 && Math.abs(row.vel) < 0.002;
      if (settled) { row.pos = row.target; row.vel = 0; }
      var index = mod(Math.round(row.pos), slots) % n;
      if (index !== shown) {
        shown = index;
        if (onIndex) onIndex(index);
        if (titleEl) titleEl.textContent = items[index].title || items[index].alt || "";
        if (captionEl) captionEl.textContent = items[index].caption || "";
        if (countEl) countEl.textContent = (index + 1 < 10 ? "0" : "") + (index + 1) + " / " + (n < 10 ? "0" : "") + n;
      }
      draw();
      return !settled;
    }

    var loop = frameLoop(host, frame);
    wake = loop.wake;
    resize();

    var engine = {
      step: function (dir) { row.target = Math.round(row.target) + dir; wake(); },
      go: function (index) {
        var here = Math.round(row.target), best = Infinity;
        for (var k = 0; k < slots; k++) {
          if (k % n !== index) continue;
          var off = mod(k - here + slots / 2, slots) - slots / 2;
          if (Math.abs(off) < Math.abs(best)) best = off;
        }
        row.target = here + best; wake();
      }
    };

    function localX(e) { return e.clientX - canvas.getBoundingClientRect().left - view.w / 2; }
    function onDown(e) {
      if (e.button !== 0) return;
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
      drag = { x: e.clientX, t: performance.now(), moved: 0, id: e.pointerId };
      row.vel = 0;
      wake();
    }
    function onMove(e) {
      if (!drag || e.pointerId !== drag.id) return;
      var now = performance.now();
      var dt = Math.max(1, now - drag.t) / 1000;
      var dx = e.clientX - drag.x;
      var d = -dx / measure().pitch;
      row.pos += d; row.target = row.pos;
      row.vel = row.vel * 0.5 + (d / dt) * 0.5;
      drag.moved += Math.abs(dx);
      drag.x = e.clientX; drag.t = now;
      wake();
    }
    function onUp(e) {
      if (!drag || e.pointerId !== drag.id) return;
      var click = drag.moved < 6;
      if (performance.now() - drag.t > 90) row.vel = 0;
      drag = null;
      if (click) {
        var m = measure();
        var x = localX(e);
        var y = e.clientY - canvas.getBoundingClientRect().top - view.h / 2;
        var list = cards().reverse(), hit = null;
        for (var i = 0; i < list.length; i++) {
          var c = list[i];
          var left = bend(c.center - (m.cardW * c.s) / 2, m.start).x;
          var right = bend(c.center + (m.cardW * c.s) / 2, m.start).x;
          var t = bend(c.center, m.start).t;
          if (x >= Math.min(left, right) && x <= Math.max(left, right) && Math.abs(y) <= ((m.cardH * c.s) / 2) * (1 + settings.flare * 3 * t * t)) { hit = c; break; }
        }
        row.target = Math.round(row.pos) + (hit ? Math.round(hit.off) : 0);
      } else {
        row.target = Math.round(row.pos + row.vel * 0.32);
      }
      wake();
    }
    function onWheel(e) {
      var delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (!delta) return;
      e.preventDefault();
      row.target += (delta * (e.deltaMode === 1 ? 16 : 1)) / measure().pitch;
      wheelSnap = performance.now() + 160;
      wake();
    }
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    canvas.addEventListener("wheel", onWheel, { passive: false });

    return engine;
  };
})();
