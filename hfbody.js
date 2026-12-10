/* Healthify AI · body map
   A point-cloud body on a 2D canvas. The body is a smooth signed-distance model
   (head, neck, chest, waist, hips, limbs, hands with fingers, feet) blended with
   smooth unions; points are sampled evenly on its surface once, then lit per frame
   (key light + rim glow + depth fade) and drawn in brightness buckets.
   A marked spot glows and vibrates, rings travel over the skin. Chest uses the alert colour.
   HFBody(canvas, {theme, points, seed, dpr, interactive, onTap, onFrame}) ->
     {setSpots, focus, view, pick, start, stop, frame, setTime, cam, areas} */
(function (root) {
  'use strict';
  var sqrt = Math.sqrt, abs = Math.abs, max = Math.max, min = Math.min, sin = Math.sin, cos = Math.cos, PI = Math.PI;
  function rng(seed) { var s = seed >>> 0 || 1; return function () { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
  function len(x, y, z) { return sqrt(x * x + y * y + z * z); }
  function smin(a, b, k) { if (k <= 0) return a < b ? a : b; var h = max(k - abs(a - b), 0) / k; return (a < b ? a : b) - h * h * k * 0.25; }

  // ---- primitives (metres, y up, +z faces the viewer, +x is the viewer's right)
  // every part has the same fields (one hidden class keeps the hot loop fast)
  function prim(t, k) { return { t: t, k: k || 0, cx: 0, cy: 0, cz: 0, rx: 1, ry: 1, rz: 1, ax: 0, ay: 0, az: 0, bx: 0, by: 0, bz: 0, r1: 0, r2: 0, l2: 1, rr: 0, a2: 0, il2: 1, bc: [0, 0, 0], br: 0 }; }
  function E(c, r, k) { var q = prim(0, k); q.cx = c[0]; q.cy = c[1]; q.cz = c[2]; q.rx = r[0]; q.ry = r[1]; q.rz = r[2]; q.bc = c; q.br = max(r[0], r[1], r[2]); return q; }
  function C(a, b, r1, r2, k) { // round cone
    var q = prim(1, k), bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2], l2 = bx * bx + by * by + bz * bz, rr = r1 - r2;
    q.cx = a[0]; q.cy = a[1]; q.cz = a[2]; q.bx = bx; q.by = by; q.bz = bz; q.r1 = r1; q.r2 = r2; q.l2 = l2; q.rr = rr; q.a2 = l2 - rr * rr; q.il2 = 1 / l2;
    q.bc = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]; q.br = sqrt(l2) / 2 + max(r1, r2); return q;
  }
  function dPrim(q, x, y, z) {
    var px = x - q.cx, py = y - q.cy, pz = z - q.cz;
    if (q.t === 0) {
      var ex = px / q.rx, ey = py / q.ry, ez = pz / q.rz, fx = ex / q.rx, fy = ey / q.ry, fz = ez / q.rz;
      var k0 = sqrt(ex * ex + ey * ey + ez * ez), k1 = sqrt(fx * fx + fy * fy + fz * fz);
      return k1 < 1e-9 ? -q.rx : k0 * (k0 - 1) / k1;
    }
    var bx = q.bx, by = q.by, bz = q.bz, l2 = q.l2;
    var yy = px * bx + py * by + pz * bz, zz = yy - l2;
    var wx = px * l2 - bx * yy, wy = py * l2 - by * yy, wz = pz * l2 - bz * yy, x2 = wx * wx + wy * wy + wz * wz;
    var y2 = yy * yy * l2, z2 = zz * zz * l2, k = (q.rr > 0 ? 1 : q.rr < 0 ? -1 : 0) * q.rr * q.rr * x2;
    if ((zz > 0 ? 1 : -1) * q.a2 * z2 > k) return sqrt(x2 + z2) * q.il2 - q.r2;
    if ((yy > 0 ? 1 : -1) * q.a2 * y2 < k) return sqrt(x2 + y2) * q.il2 - q.r1;
    return (sqrt(x2 * q.a2 * q.il2) + yy * q.rr) * q.il2 - q.r1;
  }
  function group(list, k) { // bounding sphere of a chain of parts
    var c = [0, 0, 0]; list.forEach(function (q) { c[0] += q.bc[0]; c[1] += q.bc[1]; c[2] += q.bc[2]; });
    c = [c[0] / list.length, c[1] / list.length, c[2] / list.length];
    var r = 0; list.forEach(function (q) { r = max(r, len(q.bc[0] - c[0], q.bc[1] - c[1], q.bc[2] - c[2]) + q.br); });
    return { list: list, k: k, c: c, r: r, pre: 0 };
  }
  function dGroup(g, x, y, z, cap) {
    var L = g.list, n = L.length, d = 1e3, i, q;
    if (!n) return d;
    if (g.pre) { for (i = 0; i < n; i++) { q = L[i]; d = smin(d, dPrim(q, x, y, z), q.k); } return d; } // already culled per cell
    if (len(x - g.c[0], y - g.c[1], z - g.c[2]) - g.r > cap) return d;
    for (i = 0; i < n; i++) { q = L[i];
      if (len(x - q.bc[0], y - q.bc[1], z - q.bc[2]) - q.br > d + q.k) continue;
      d = smin(d, dPrim(q, x, y, z), q.k); }
    return d;
  }

  function model() {
    var core = [
      E([0, 1.655, -0.006], [0.073, 0.090, 0.092]),                  // cranium
      E([0, 1.592, 0.026], [0.057, 0.066, 0.066], 0.030),            // face and jaw
      E([0, 1.546, 0.050], [0.028, 0.022, 0.026], 0.020),            // chin
      E([0, 1.662, 0.064], [0.058, 0.017, 0.028], 0.016),            // brow
      C([0, 1.638, 0.083], [0, 1.603, 0.098], 0.007, 0.011, 0.012),  // nose
      E([0.070, 1.620, -0.006], [0.010, 0.028, 0.018], 0.008),       // ears
      E([-0.070, 1.620, -0.006], [0.010, 0.028, 0.018], 0.008),
      C([0, 1.440, -0.014], [0, 1.585, -0.006], 0.056, 0.047, 0.026),// neck
      C([0.025, 1.488, -0.030], [0.158, 1.428, -0.020], 0.040, 0.034, 0.045), // trapezius
      C([-0.025, 1.488, -0.030], [-0.158, 1.428, -0.020], 0.040, 0.034, 0.045),
      E([0, 1.292, -0.006], [0.146, 0.165, 0.098], 0.050),           // ribcage
      E([0, 1.275, -0.032], [0.163, 0.140, 0.082], 0.050),           // upper back, a V to the waist
      E([0.068, 1.326, 0.044], [0.070, 0.055, 0.050], 0.030),        // chest muscles
      E([-0.068, 1.326, 0.044], [0.070, 0.055, 0.050], 0.030),
      E([0.178, 1.384, -0.006], [0.055, 0.072, 0.058], 0.032),       // shoulders
      E([-0.178, 1.384, -0.006], [0.055, 0.072, 0.058], 0.032),
      E([0, 1.110, 0.008], [0.133, 0.150, 0.088], 0.060),            // waist and belly
      E([0, 0.960, -0.006], [0.124, 0.100, 0.094], 0.050),           // pelvis: narrow, athletic male
      E([0.052, 0.918, -0.042], [0.064, 0.078, 0.058], 0.026),       // glutes
      E([-0.052, 0.918, -0.042], [0.064, 0.078, 0.058], 0.026)
    ];
    function arm(s) {
      var L = [
        C([s * 0.196, 1.380, -0.010], [s * 0.238, 1.120, -0.025], 0.048, 0.037),
        E([s * 0.212, 1.250, 0.004], [0.040, 0.075, 0.042], 0.020),       // biceps
        C([s * 0.238, 1.120, -0.025], [s * 0.284, 0.875, 0.010], 0.038, 0.026, 0.015), // forearm
        E([s * 0.250, 1.040, -0.012], [0.040, 0.074, 0.038], 0.022),
        E([s * 0.294, 0.818, 0.022], [0.017, 0.048, 0.040], 0.014),       // palm, facing the thigh
        C([s * 0.290, 0.826, 0.052], [s * 0.280, 0.772, 0.070], 0.011, 0.008, 0.008) // thumb
      ];
      [[-0.024, 0.066], [-0.008, 0.078], [0.008, 0.074], [0.023, 0.060]].forEach(function (f) { // fingers
        L.push(C([s * 0.294, 0.792, 0.022 + f[0]], [s * 0.290, 0.792 - f[1], 0.026 + f[0] * 1.1], 0.0088, 0.0066, 0.005));
      });
      return group(L, 0.032);
    }
    function leg(s) {
      return group([
        C([s * 0.082, 0.915, -0.006], [s * 0.088, 0.530, 0.000], 0.068, 0.048),
        E([s * 0.089, 0.735, 0.026], [0.057, 0.150, 0.052], 0.028),       // front of the thigh
        E([s * 0.089, 0.500, 0.024], [0.043, 0.050, 0.040], 0.020),       // knee
        C([s * 0.089, 0.500, 0.000], [s * 0.096, 0.085, -0.015], 0.046, 0.029, 0.020), // shin
        E([s * 0.096, 0.370, -0.030], [0.046, 0.110, 0.047], 0.030),      // calf
        C([s * 0.096, 0.036, -0.036], [s * 0.110, 0.022, 0.118], 0.034, 0.023, 0.020), // foot
        E([s * 0.102, 0.050, 0.028], [0.038, 0.030, 0.068], 0.022)
      ], 0.045);
    }
    return { core: group(core, 0), arms: [arm(1), arm(-1)], legs: [leg(1), leg(-1)] };
  }
  function sdf(M, x, y, z) {
    var d = dGroup(M.core, x, y, z, 1e3);
    var l = min(dGroup(M.legs[0], x, y, z, d + 0.05), dGroup(M.legs[1], x, y, z, d + 0.05));
    d = smin(d, l, M.legs[0].k);
    d = smin(d, dGroup(M.arms[0], x, y, z, d + 0.04), M.arms[0].k);
    d = smin(d, dGroup(M.arms[1], x, y, z, d + 0.04), M.arms[1].k);
    return d;
  }

  // ---- even points on the surface: find the cells the skin passes through, sample a thin band, project onto it.
  // Each cell keeps only the parts near it, so sampling stays cheap (~100 ms for 19k points, done in idle slices).
  function near(g, x, y, z, r) {
    if (len(x - g.c[0], y - g.c[1], z - g.c[2]) - g.r > r) return null;
    var L = g.list.filter(function (q) { return len(x - q.bc[0], y - q.bc[1], z - q.bc[2]) - q.br < r + q.k; });
    return L.length ? { list: L, k: g.k, c: g.c, r: g.r, pre: 1 } : null;
  }
  var NONE = { list: [], k: 0, c: [0, 0, 0], r: 0, pre: 1 };
  var now = function () { return root.performance ? performance.now() : Date.now(); };
  // resumable: prewarm() runs it in idle slices before the section is reached; sample() finishes it at once if needed
  function Sampler(n, seed) {
    var M = model(), R = rng(seed), cs = 0.03, x0 = -0.345, y0 = -0.02, z0 = -0.16, NX = 23, NY = 60, NZ = 12, cells = [], gi = 0, out = [], guard = 0, band = 0.007, e = 0.0012;
    this.out = out; this.done = false;
    this.step = function (budget) {
      var t0 = now(), c, x, y, z, d;
      while (gi < NX * NY * NZ) { // 1) cells the skin passes through, each with the parts near it
        var i = gi / (NY * NZ) | 0, j = (gi / NZ | 0) % NY, k = gi % NZ; gi++;
        x = x0 + (i + .5) * cs; y = y0 + (j + .5) * cs; z = z0 + (k + .5) * cs; d = sdf(M, x, y, z);
        if (abs(d) < cs * 0.9) { var rr = cs * 0.87 + 0.07;
          cells.push({ i: i, j: j, k: k, m: { core: near(M.core, x, y, z, rr) || NONE,
            arms: [near(M.arms[0], x, y, z, rr) || NONE, near(M.arms[1], x, y, z, rr) || NONE],
            legs: [near(M.legs[0], x, y, z, rr) || NONE, near(M.legs[1], x, y, z, rr) || NONE] } }); }
        if ((gi & 511) === 0 && now() - t0 > budget) return false;
      }
      var nc = cells.length;
      while (out.length < n && guard++ < n * 60) { // 2) points in a thin band around the skin, projected onto it
        c = cells[R() * nc | 0]; var m = c.m;
        x = x0 + (c.i + R()) * cs; y = y0 + (c.j + R()) * cs; z = z0 + (c.k + R()) * cs; d = sdf(m, x, y, z);
        if (abs(d) > band) continue;
        var gx = sdf(m, x + e, y, z) - d, gy = sdf(m, x, y + e, z) - d, gz = sdf(m, x, y, z + e) - d, gl = len(gx, gy, gz) || 1;
        gx /= gl; gy /= gl; gz /= gl;
        out.push({ p: [x - gx * d, y - gy * d, z - gz * d], n: [gx, gy, gz], r: R(), ph: R() * PI * 2 });
        if ((out.length & 255) === 0 && now() - t0 > budget) return false;
      }
      this.done = true; return true;
    };
  }
  var JOBS = {};
  function sample(n, seed) { var key = n + ':' + seed, s = JOBS[key] || (JOBS[key] = new Sampler(n, seed)); if (!s.done) s.step(1e9); return s.out; }
  function prewarm(points, seed) {
    var key = ptsFor(points) + ':' + (seed || 7); if (JOBS[key]) return;
    var s = JOBS[key] = new Sampler(ptsFor(points), seed || 7), ric = root.requestIdleCallback || function (f) { return setTimeout(function () { f({ timeRemaining: function () { return 8; } }); }, 30); };
    (function go(dl) { if (s.done) return; s.step(Math.max(4, Math.min(12, dl && dl.timeRemaining ? dl.timeRemaining() : 8))); if (!s.done) ric(go); })();
  }
  function ptsFor(points) { points = points || 12000; return Math.min(22000, Math.round(points * (points < 10000 ? 1.45 : 1.6))); }

  // ---- named areas: where they are and which side to look from
  var AREAS = {
    head:      { name: 'Head',        pos: [0.050, 1.690, 0.060], yaw: 0.35 },
    neck:      { name: 'Neck',        pos: [0.000, 1.500, -0.055], yaw: PI },
    shoulder:  { name: 'Left shoulder', pos: [0.200, 1.440, 0.010], yaw: 0.45 },
    chest:     { name: 'Chest',       pos: [-0.060, 1.330, 0.095], yaw: -0.15 },
    stomach:   { name: 'Stomach',     pos: [0.030, 1.070, 0.095], yaw: 0.1 },
    lowerback: { name: 'Lower back',  pos: [0.040, 1.040, -0.085], yaw: PI - 0.25 },
    knee:      { name: 'Right knee',  pos: [-0.089, 0.505, 0.064], yaw: -0.2 },
    wrist:     { name: 'Right wrist', pos: [-0.284, 0.880, 0.010], yaw: -0.4 }
  };
  var ALERT = { chest: 1 };

  var THEMES = {
    dark:  { dot: [236, 238, 244], mark: [255, 108, 58], hot: [255, 91, 46], halo: [150, 160, 255], dim: 1 },
    paper: { dot: [15, 15, 18], mark: [255, 91, 46], hot: [255, 91, 46], halo: [0, 0, 0], dim: 1.15 }
  };
  var NB = 28; // brightness buckets

  function HFBody(canvas, o) {
    o = o || {};
    var ctx = canvas.getContext('2d'), th = THEMES[o.theme || (canvas.getAttribute && canvas.getAttribute('data-theme')) || 'dark'] || THEMES.dark;
    var pts = sample(ptsFor(o.points), o.seed || 7), N = pts.length;
    var PX = new Float32Array(N), PY = new Float32Array(N), PZ = new Float32Array(N), NX = new Float32Array(N), NY = new Float32Array(N), NZ = new Float32Array(N), PH = new Float32Array(N), BR = new Float32Array(N);
    pts.forEach(function (q, i) { PX[i] = q.p[0]; PY[i] = q.p[1]; PZ[i] = q.p[2]; NX[i] = q.n[0]; NY[i] = q.n[1]; NZ[i] = q.n[2]; PH[i] = q.ph;
      var y = q.p[1]; BR[i] = y > 1.0 && y < 1.42 && abs(q.p[0]) < 0.17 ? sin((y - 1.0) / 0.42 * PI) : 0; }); // chest and belly breathe
    var spots = [], time = 0, raf = 0, running = false, last = 0;
    var cam = { yaw: o.yaw || 0, pitch: o.pitch == null ? -0.06 : o.pitch, y: 0.92, dist: 3.1 }, target = null;
    var drag = null, autoSpin = o.spin || 0, sway = { t: 0, a: 0, off: 0 }, SWAY = o.sway == null ? 0.3 : o.sway;
    var SX = new Float32Array(N), SY = new Float32Array(N), FF = new Float32Array(N), BK = new Uint8Array(N), AL = new Float32Array(N);
    var CNT = new Uint32Array(NB + 1), ORD = new Uint32Array(N), HOT = [];

    function fold() { cam.yaw += sway.off; sway.off = 0; sway.a = 0; sway.t = 0; }
    function snap(pos) { var b = 0, bd = 1e9; for (var i = 0; i < N; i++) { var d = len(PX[i] - pos[0], PY[i] - pos[1], PZ[i] - pos[2]); if (d < bd) { bd = d; b = i; } } return pts[b]; }

    function setSpots(list) {
      spots = list.map(function (s) {
        var a = AREAS[s.area] || {}, base = snap(s.pos || a.pos || [0, 1.1, 0.1]), alert = s.alert == null ? !!ALERT[s.area] : s.alert;
        return { area: s.area, name: s.name || a.name, c: base.p, n: base.n, k: s.intensity == null ? .6 : s.intensity, R: s.radius || 0.075 + 0.05 * (s.intensity || .6),
          label: s.label, quiet: !!s.quiet, yaw: a.yaw, col: alert ? th.hot : th.mark, alert: alert };
      });
    }
    function view(v, instant) { // {yaw, y, dist, pitch}
      fold();
      target = { yaw: v.yaw == null ? cam.yaw : v.yaw, y: v.y == null ? cam.y : v.y, dist: v.dist == null ? cam.dist : v.dist, pitch: v.pitch == null ? cam.pitch : v.pitch };
      if (instant) { cam.yaw = target.yaw; cam.y = target.y; cam.dist = target.dist; cam.pitch = target.pitch; target = null; }
    }
    function focus(area, instant, zoom) {
      var a = AREAS[area]; if (!a) return;
      fold(); var yaw = a.yaw; // shortest turn
      while (yaw - cam.yaw > PI) yaw -= 2 * PI; while (yaw - cam.yaw < -PI) yaw += 2 * PI;
      view({ yaw: yaw, y: a.pos[1] * .55 + .92 * .45, dist: zoom || 1.9 }, instant);
    }

    function frame(dt) {
      var W = canvas.width, H = canvas.height, dpr = o.dpr || (root.devicePixelRatio || 1), i, j;
      if (target) { var e = 1 - Math.pow(.002, dt); ['yaw', 'y', 'dist', 'pitch'].forEach(function (k) { cam[k] += (target[k] - cam[k]) * e; });
        if (abs(target.yaw - cam.yaw) < 1e-3 && abs(target.dist - cam.dist) < 1e-3) target = null; }
      else if (autoSpin && !drag) cam.yaw += autoSpin * dt;
      else if (!drag && dt > 0) { sway.a = min(1, sway.a + dt * 0.3); sway.t += dt; sway.off = SWAY * sway.a * sway.a * sin(sway.t * 0.42); } // idle: a slow turn left and right
      ctx.clearRect(0, 0, W, H);
      var yaw = cam.yaw + sway.off, cy = cos(yaw), sy = sin(yaw), cp = cos(cam.pitch), sp = sin(cam.pitch);
      var f = min(H * 1.38, W * 2.3) * (o.scale || 1);
      var Lx = -.42, Ly = .5, Lz = .76, ll = len(Lx, Ly, Lz); Lx /= ll; Ly /= ll; Lz /= ll;
      var t = time, sz = max(1, (o.dot || 1.1) * 1.15 * dpr), breath = .0025 * sin(t * 1.15);
      function P(x, y, z) { y -= cam.y; var X = x * cy + z * sy, Z = -x * sy + z * cy, Y = y * cp - Z * sp; Z = y * sp + Z * cp; var d = cam.dist - Z; return [W / 2 + X * f / d, H / 2 - Y * f / d, d]; }

      // soft halo behind the figure and a glow on the floor
      if (th.halo) {
        var hc = P(0, 1.0, 0), hr = 1.0 * f / hc[2], g0 = ctx.createRadialGradient(hc[0], hc[1], 0, hc[0], hc[1], hr);
        g0.addColorStop(0, 'rgba(' + th.halo + ',.07)'); g0.addColorStop(.55, 'rgba(' + th.halo + ',.025)'); g0.addColorStop(1, 'rgba(' + th.halo + ',0)');
        ctx.fillStyle = g0; ctx.fillRect(hc[0] - hr, hc[1] - hr, hr * 2, hr * 2);
        var fl = P(0, 0, 0), fr = .42 * f / fl[2];
        ctx.save(); ctx.translate(fl[0], fl[1]); ctx.scale(1, .22);
        var g1 = ctx.createRadialGradient(0, 0, 0, 0, 0, fr); g1.addColorStop(0, 'rgba(' + th.dot + ',.10)'); g1.addColorStop(1, 'rgba(' + th.dot + ',0)');
        ctx.fillStyle = g1; ctx.fillRect(-fr, -fr, fr * 2, fr * 2); ctx.restore();
      }
      // spot glow behind the body
      var proj = [];
      spots.forEach(function (s) {
        var q = P(s.c[0], s.c[1], s.c[2]), nz = -s.n[0] * sy + s.n[2] * cy;
        proj.push({ x: q[0], y: q[1], d: q[2], front: nz > -0.2, s: s });
        if (s.quiet) return;
        var rad = s.R * f / q[2] * 1.9, g = ctx.createRadialGradient(q[0], q[1], 0, q[0], q[1], rad), a = (nz > -0.2 ? (s.alert ? .34 : .22) : .1) * (0.7 + 0.3 * sin(t * 6));
        g.addColorStop(0, 'rgba(' + s.col + ',' + a + ')'); g.addColorStop(1, 'rgba(' + s.col + ',0)');
        ctx.fillStyle = g; ctx.fillRect(q[0] - rad, q[1] - rad, rad * 2, rad * 2);
      });

      // points: project, light, sort into brightness buckets
      CNT.fill(0); HOT.length = 0;
      var ns = spots.length, fz = cam.dist;
      for (i = 0; i < N; i++) {
        BK[i] = 255; var px = PX[i], py = PY[i], pz = PZ[i], nx = NX[i], ny = NY[i], nz = NZ[i], hot = 0, wave = 0, hc2 = null;
        if (BR[i]) { var b = breath * BR[i]; px += nx * b; py += ny * b; pz += nz * b; }
        for (j = 0; j < ns; j++) {
          var s = spots[j], dd = len(px - s.c[0], py - s.c[1], pz - s.c[2]);
          if (dd < s.R * 2.4) {
            var fall = max(0, 1 - dd / s.R); fall = fall * fall * (3 - 2 * fall);
            // vibration: fast along the normal, a little jitter sideways
            var amp = (s.quiet ? 0 : .005 + .011 * s.k) * fall, w = 38 + 30 * s.k, ph = PH[i];
            var v = amp * (sin(t * w + ph) * .7 + sin(t * w * 1.7 + ph * 3) * .3), jx = (pts[i].r - .5) * amp * .5 * sin(t * w * .9 + ph);
            px += nx * v + jx; py += ny * v; pz += nz * v;
            if (!s.quiet) { var rp = (t * (0.9 + s.k) + j * .37) % 1, rr = rp * s.R * 2.4, band = max(0, 1 - abs(dd - rr) / .012) * (1 - rp); if (band > wave) wave = band; }
            var hk = fall * (s.quiet ? .55 : 1); if (hk > hot || (wave > 0 && !hc2)) hc2 = s.col; hot = max(hot, hk);
          }
        }
        var x = px, y = py - cam.y, z = pz;
        var X = x * cy + z * sy, Z = -x * sy + z * cy, Y = y * cp - Z * sp; Z = y * sp + Z * cp;
        FF[i] = -1; var d = fz - Z; if (d < .2) continue;
        var sx = W / 2 + X * f / d, syy = H / 2 - Y * f / d;
        if (sx < -4 || syy < -4 || sx > W + 4 || syy > H + 4) continue;
        var cx = nx * cy + nz * sy, cz = -nx * sy + nz * cy, cny = ny * cp - cz * sp; cz = ny * sp + cz * cp;
        SX[i] = sx; SY[i] = syy; FF[i] = cz;
        var lit = max(0, cx * Lx + cny * Ly + cz * Lz), edge = 1 - abs(cz); edge = edge * edge * edge;
        var a = cz > 0 ? .24 + .66 * lit + .5 * edge : .05 + .06 * lit + .24 * edge;
        a *= 1.12 - max(0, min(.5, (d - fz + .12) * 1.6));          // fade with depth
        a *= .86 + .14 * sin(t * 1.6 + PH[i] * 5);                    // gentle shimmer
        a *= (o.alpha || 1) * th.dim;
        if (hot > 0.02 || wave > 0.02) {
          var m = min(1, hot + wave * .8); HOT.push(i, m, hc2 || th.mark, cz);
          AL[i] = min(1, a + m * (cz > 0 ? .8 : .35)); continue;
        }
        var bk = min(NB - 1, max(0, a * NB | 0)); BK[i] = bk; CNT[bk + 1]++;
      }
      for (j = 1; j <= NB; j++) CNT[j] += CNT[j - 1];
      var pos = CNT.slice(0, NB);
      for (i = 0; i < N; i++) if (BK[i] !== 255) ORD[pos[BK[i]]++] = i;
      for (j = 0; j < NB; j++) {
        var from = CNT[j], to = CNT[j + 1]; if (from === to) continue;
        var al = (j + .5) / NB, ps = sz * (.8 + .6 * al);
        ctx.fillStyle = 'rgba(' + th.dot + ',' + min(1, al).toFixed(3) + ')';
        for (var u = from; u < to; u++) { var id = ORD[u]; ctx.fillRect(SX[id] - ps / 2, SY[id] - ps / 2, ps, ps); }
      }
      for (j = 0; j < HOT.length; j += 4) {
        var hi = HOT[j], hm = HOT[j + 1], col = HOT[j + 2], dc = th.dot;
        var r0 = Math.round(dc[0] + (col[0] - dc[0]) * hm), g2 = Math.round(dc[1] + (col[1] - dc[1]) * hm), b0 = Math.round(dc[2] + (col[2] - dc[2]) * hm);
        ctx.fillStyle = 'rgba(' + r0 + ',' + g2 + ',' + b0 + ',' + AL[hi].toFixed(3) + ')';
        var hs = sz * (hm > .3 && HOT[j + 3] > 0 ? 1.55 : 1.05);
        ctx.fillRect(SX[hi] - hs / 2, SY[hi] - hs / 2, hs, hs);
      }
      // screen rings around visible, active spots
      proj.forEach(function (p) {
        if (!p.front) return;
        var c = p.s.col;
        if (p.s.quiet) { ctx.beginPath(); ctx.arc(p.x, p.y, 2.6 * dpr, 0, PI * 2); ctx.fillStyle = 'rgb(' + c + ')'; ctx.fill(); return; }
        for (var r = 0; r < 3; r++) {
          var ph = (t * .8 + r / 3) % 1, rad = min(60 * dpr, p.s.R * f / p.d) * (0.35 + ph * 1.15);
          ctx.beginPath(); ctx.arc(p.x, p.y, rad, 0, PI * 2);
          ctx.strokeStyle = 'rgba(' + c + ',' + (0.55 * (1 - ph) * (0.6 + 0.4 * p.s.k)).toFixed(3) + ')'; ctx.lineWidth = 1.2 * dpr; ctx.stroke();
        }
        ctx.beginPath(); ctx.arc(p.x, p.y, 3.2 * dpr, 0, PI * 2); ctx.fillStyle = 'rgb(' + c + ')'; ctx.fill();
        ctx.beginPath(); ctx.arc(p.x, p.y, 7 * dpr, 0, PI * 2); ctx.strokeStyle = 'rgba(' + c + ',.9)'; ctx.lineWidth = 1.4 * dpr; ctx.stroke();
      });
      return proj;
    }
    function loop(ts) {
      if (!running) return;
      var dt = last ? min(.05, (ts - last) / 1000) : .016; last = ts; time += dt;
      if (!(root.document && root.document.hidden)) { var pr = frame(dt); if (o.onFrame) o.onFrame(pr); }
      raf = requestAnimationFrame(loop);
    }
    function start() { if (running) return; running = true; last = 0; raf = requestAnimationFrame(loop); }
    function stop() { running = false; cancelAnimationFrame(raf); }
    // nearest visible skin point to a canvas pixel
    function pick(x, y, maxd) { var b = -1, bd = (maxd || 26) * (maxd || 26); for (var i = 0; i < N; i++) { if (FF[i] < .15) continue; var dx = SX[i] - x, dy = SY[i] - y, d = dx * dx + dy * dy; if (d < bd) { bd = d; b = i; } } return b < 0 ? null : pts[b].p.slice(); }
    // drag to turn, tap to mark
    if (o.interactive) {
      canvas.addEventListener('pointerdown', function (e) { fold(); drag = { x: e.clientX, y: e.clientY, yaw: cam.yaw, moved: false }; target = null; canvas.setPointerCapture(e.pointerId); });
      canvas.addEventListener('pointermove', function (e) { if (!drag) return; if (abs(e.clientX - drag.x) > 4) drag.moved = true; if (drag.moved) cam.yaw = drag.yaw + (e.clientX - drag.x) * .01; });
      canvas.addEventListener('pointerup', function (e) { if (drag && !drag.moved && o.onTap) { var r = canvas.getBoundingClientRect(), k = canvas.width / r.width; var pos = pick((e.clientX - r.left) * k, (e.clientY - r.top) * k, 30 * k); if (pos) o.onTap(pos); } drag = null; });
      canvas.addEventListener('pointercancel', function () { drag = null; });
    }
    return { setSpots: setSpots, focus: focus, view: view, pick: pick, start: start, stop: stop, frame: function (dt) { var pr = frame(dt || 0); if (o.onFrame) o.onFrame(pr); return pr; }, setTime: function (t) { time = t; }, cam: cam, areas: AREAS };
  }
  HFBody.AREAS = AREAS;
  HFBody.sample = sample;
  HFBody.prewarm = prewarm;
  root.HFBody = HFBody;
})(typeof window !== "undefined" ? window : globalThis);
