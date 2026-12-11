/* Age of SQL 2 - procedural sprite renderer (Canvas 2D, no external assets).
 * Isometric 2:1, tile 64x32. All draw functions take a ground anchor (cx, cy) in screen pixels.
 * Light comes from the top-left: left faces are lit, right faces are shaded, shadows fall to the bottom-right.
 */
(function () {
  'use strict';

  const AOS = (window.AOS = window.AOS || {});
  const TILE_W = 64;
  const TILE_H = 32;
  const TAU = Math.PI * 2;

  // ---------------------------------------------------------------------------
  // Generic helpers: canvas cache, PRNG, colors, primitive shapes
  // ---------------------------------------------------------------------------

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(w));
    c.height = Math.max(1, Math.ceil(h));
    return c;
  }

  const spriteCache = new Map();

  function cached(key, w, h, draw) {
    let c = spriteCache.get(key);
    if (!c) {
      c = makeCanvas(w, h);
      draw(c.getContext('2d'), c);
      spriteCache.set(key, c);
    }
    return c;
  }

  function hashStr(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  // mulberry32
  function makeRng(seed) {
    let s = seed >>> 0;
    return function () {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const clamp01 = (v) => clamp(v, 0, 1);
  const lerp = (a, b, t) => a + (b - a) * t;
  const easeInOut = (t) => t * t * (3 - 2 * t);

  let colorProbe = null;
  const rgbMemo = new Map();

  function parseColor(color) {
    let rgb = rgbMemo.get(color);
    if (rgb) return rgb;
    let hex = String(color).trim();
    if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex)) {
      // Normalize any CSS color through a canvas (it reports opaque colors as #rrggbb).
      colorProbe = colorProbe || makeCanvas(1, 1).getContext('2d');
      colorProbe.fillStyle = '#808080';
      colorProbe.fillStyle = hex;
      hex = colorProbe.fillStyle;
      if (hex[0] !== '#') hex = '#808080';
    }
    let h = hex.slice(1);
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    const n = parseInt(h, 16);
    rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    rgbMemo.set(color, rgb);
    return rgb;
  }

  function toHex(r, g, b) {
    const c = (v) => clamp(Math.round(v), 0, 255);
    return '#' + ((1 << 24) | (c(r) << 16) | (c(g) << 8) | c(b)).toString(16).slice(1);
  }

  function mix(a, b, t) {
    const x = parseColor(a);
    const y = parseColor(b);
    return toHex(lerp(x[0], y[0], t), lerp(x[1], y[1], t), lerp(x[2], y[2], t));
  }

  const WARM_DARK = '#1c120a';
  const WARM_LIGHT = '#fff3d6';

  // f in -1..1: negative darkens toward a warm black, positive lightens toward a warm white.
  function shade(color, f) {
    return f < 0 ? mix(color, WARM_DARK, -f) : mix(color, WARM_LIGHT, f);
  }

  function rgba(color, a) {
    const c = parseColor(color);
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')';
  }

  const playerPalMemo = new Map();

  function playerPal(color) {
    let p = playerPalMemo.get(color);
    if (!p) {
      p = { base: color, light: shade(color, 0.32), dark: shade(color, -0.3), line: shade(color, -0.62) };
      playerPalMemo.set(color, p);
    }
    return p;
  }

  function poly(g, pts, fill, stroke, lw) {
    g.beginPath();
    g.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
    g.closePath();
    if (fill) {
      g.fillStyle = fill;
      g.fill();
    }
    if (stroke) {
      g.strokeStyle = stroke;
      g.lineWidth = lw || 1;
      g.lineJoin = 'round';
      g.stroke();
    }
  }

  function ellipse(g, x, y, rx, ry, fill, stroke, lw) {
    g.beginPath();
    g.ellipse(x, y, Math.max(0.1, rx), Math.max(0.1, ry), 0, 0, TAU);
    if (fill) {
      g.fillStyle = fill;
      g.fill();
    }
    if (stroke) {
      g.strokeStyle = stroke;
      g.lineWidth = lw || 1;
      g.stroke();
    }
  }

  function line(g, x1, y1, x2, y2, color, w) {
    g.beginPath();
    g.moveTo(x1, y1);
    g.lineTo(x2, y2);
    g.strokeStyle = color;
    g.lineWidth = w || 1;
    g.lineCap = 'round';
    g.stroke();
  }

  // Line with a darker outline underneath: the basic stroke for limbs, poles and handles.
  function stroke2(g, x1, y1, x2, y2, color, w, outline) {
    line(g, x1, y1, x2, y2, outline, w + 1.3);
    line(g, x1, y1, x2, y2, color, w);
  }

  function groundShadow(ctx, x, y, rx, ry, alpha) {
    ctx.fillStyle = 'rgba(20,12,4,' + alpha + ')';
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
    ctx.fill();
  }

  // ---------------------------------------------------------------------------
  // Isometric 3D helpers. World axes: u runs screen down-right, v runs screen down-left,
  // z is height. 32 units of u or v equal one tile step.
  // ---------------------------------------------------------------------------

  function P(o, u, v, z) {
    return [o.x + u - v, o.y + (u + v) / 2 - z];
  }

  function B(u0, u1, v0, v1, z0, z1) {
    return { u0: u0, u1: u1, v0: v0, v1: v1, z0: z0, z1: z1 };
  }

  function boxPal(base) {
    return { top: shade(base, 0.2), left: base, right: shade(base, -0.28), line: shade(base, -0.58) };
  }

  // Visible faces of a box: the v=v1 face (lit, left) and u=u1 face (shaded, right).
  const leftFace = (b) => ({ ax: 'v', at: b.v1, a0: b.u0, a1: b.u1 });
  const rightFace = (b) => ({ ax: 'u', at: b.u1, a0: b.v0, a1: b.v1 });

  function fpt(o, f, a, z) {
    return f.ax === 'v' ? P(o, a, f.at, z) : P(o, f.at, a, z);
  }

  function frect(g, o, f, a0, a1, z0, z1, fill, stroke, lw) {
    poly(g, [fpt(o, f, a0, z0), fpt(o, f, a1, z0), fpt(o, f, a1, z1), fpt(o, f, a0, z1)], fill, stroke, lw);
  }

  function fline(g, o, f, a0, z0, a1, z1, color, w) {
    const p = fpt(o, f, a0, z0);
    const q = fpt(o, f, a1, z1);
    line(g, p[0], p[1], q[0], q[1], color, w);
  }

  function groundQuad(g, o, u0, u1, v0, v1, fill, stroke) {
    poly(g, [P(o, u0, v0, 0), P(o, u1, v0, 0), P(o, u1, v1, 0), P(o, u0, v1, 0)], fill, stroke);
  }

  function box(g, o, b, base) {
    const c = boxPal(base);
    poly(g, [P(o, b.u0, b.v1, b.z0), P(o, b.u1, b.v1, b.z0), P(o, b.u1, b.v1, b.z1), P(o, b.u0, b.v1, b.z1)], c.left, c.line);
    poly(g, [P(o, b.u1, b.v0, b.z0), P(o, b.u1, b.v1, b.z0), P(o, b.u1, b.v1, b.z1), P(o, b.u1, b.v0, b.z1)], c.right, c.line);
    poly(g, [P(o, b.u0, b.v0, b.z1), P(o, b.u1, b.v0, b.z1), P(o, b.u1, b.v1, b.z1), P(o, b.u0, b.v1, b.z1)], c.top, c.line);
    return c;
  }

  function stoneFace(g, o, f, z0, z1, base, rnd) {
    const mortar = shade(base, -0.35);
    const rowH = 4.5;
    for (let z = z0, row = 0; z < z1 - 0.5; z += rowH, row++) {
      const zt = Math.min(z1, z + rowH);
      let a = f.a0 - (row % 2 ? 3 : 0);
      while (a < f.a1) {
        const len = 5 + rnd() * 6;
        const s = Math.max(a, f.a0);
        const e = Math.min(a + len, f.a1);
        if (e - s > 0.5) frect(g, o, f, s, e, z, zt, shade(base, (rnd() - 0.5) * 0.18), mortar, 0.6);
        a += len;
      }
    }
  }

  function stoneBox(g, o, b, base, rnd) {
    const c = box(g, o, b, base);
    stoneFace(g, o, leftFace(b), b.z0, b.z1, c.left, rnd);
    stoneFace(g, o, rightFace(b), b.z0, b.z1, c.right, rnd);
    poly(g, [P(o, b.u0, b.v1, b.z0), P(o, b.u1, b.v1, b.z0), P(o, b.u1, b.v0, b.z0), P(o, b.u1, b.v0, b.z1), P(o, b.u0, b.v0, b.z1), P(o, b.u0, b.v1, b.z1)], null, c.line);
    return c;
  }

  function timberFace(g, o, f, z0, z1, beam) {
    const w = 1.5;
    fline(g, o, f, f.a0, z0 + 0.7, f.a1, z0 + 0.7, beam, w);
    fline(g, o, f, f.a0, z1 - 0.7, f.a1, z1 - 0.7, beam, w);
    const span = f.a1 - f.a0;
    const n = Math.max(2, Math.round(span / 11));
    for (let i = 0; i <= n; i++) {
      const a = f.a0 + (span * i) / n;
      fline(g, o, f, a, z0, a, z1, beam, w);
      if (i < n && i % 2 === 0) {
        const a2 = f.a0 + (span * (i + 1)) / n;
        fline(g, o, f, a, z0 + 1, a2, (z0 + z1) / 2, beam, 1.1);
      }
    }
    fline(g, o, f, f.a0, (z0 + z1) / 2, f.a1, (z0 + z1) / 2, beam, 1.1);
  }

  function timberBox(g, o, b, plaster, beam) {
    const c = box(g, o, b, plaster);
    timberFace(g, o, leftFace(b), b.z0, b.z1, beam);
    timberFace(g, o, rightFace(b), b.z0, b.z1, shade(beam, -0.25));
    return c;
  }

  function plankFace(g, o, f, z0, z1, base, rnd) {
    const seam = shade(base, -0.4);
    for (let a = f.a0 + 3; a < f.a1 - 0.5; a += 3 + rnd() * 1.5) fline(g, o, f, a, z0, a, z1, seam, 0.6);
  }

  function plankBox(g, o, b, base, rnd) {
    const c = box(g, o, b, base);
    plankFace(g, o, leftFace(b), b.z0, b.z1, c.left, rnd);
    plankFace(g, o, rightFace(b), b.z0, b.z1, c.right, rnd);
    return c;
  }

  // Dark opening with a lintel, e.g. doors and windows.
  function opening(g, o, f, a0, a1, z0, z1, frame) {
    frect(g, o, f, a0, a1, z0, z1, '#2a1a10', frame || '#3a2614', 1.2);
    fline(g, o, f, a0 - 0.8, z1 + 0.6, a1 + 0.8, z1 + 0.6, frame || '#4a3018', 1.6);
  }

  function door(g, o, f, a0, a1, z0, z1) {
    frect(g, o, f, a0, a1, z0, z1, '#6a4426', '#2e1c0e', 1);
    const n = 3;
    for (let i = 1; i < n; i++) {
      const a = lerp(a0, a1, i / n);
      fline(g, o, f, a, z0, a, z1, '#4a2e18', 0.7);
    }
    fline(g, o, f, a0 - 0.8, z1 + 0.6, a1 + 0.8, z1 + 0.6, '#3a2412', 1.8);
  }

  function banner(g, o, f, a0, a1, z0, z1, c) {
    const am = (a0 + a1) / 2;
    poly(g, [fpt(o, f, a0, z1), fpt(o, f, a1, z1), fpt(o, f, a1, z0 + 2), fpt(o, f, am, z0), fpt(o, f, a0, z0 + 2)], c.base, c.line, 0.9);
    fline(g, o, f, am, z1 - 2, am, z0 + 2.5, c.light, 1.1);
    fline(g, o, f, a0 - 1, z1 + 0.3, a1 + 1, z1 + 0.3, '#4a3018', 1.3);
  }

  function lerpPt(a, b, t) {
    return [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
  }

  // A roof slope between an eave edge (e0-e1) and a ridge edge (r0-r1), with tile rows.
  function roofSlope(g, e0, e1, r1, r0, color, rnd) {
    const ln = shade(color, -0.5);
    poly(g, [e0, e1, r1, r0], color);
    const rows = 5;
    const dark = shade(color, -0.22);
    for (let i = 1; i < rows; i++) {
      const t = i / rows;
      const a = lerpPt(e0, r0, t);
      const b = lerpPt(e1, r1, t);
      line(g, a[0], a[1], b[0], b[1], dark, 0.8);
      const ticks = 7 + Math.floor(rnd() * 3);
      for (let k = 0; k < ticks; k++) {
        const s = (k + (i % 2) * 0.5 + 0.25) / ticks;
        if (s >= 1) continue;
        const p = lerpPt(a, b, s);
        const q = lerpPt(lerpPt(e0, r0, (i - 1) / rows), lerpPt(e1, r1, (i - 1) / rows), s);
        line(g, p[0], p[1], q[0], q[1], dark, 0.6);
      }
    }
    poly(g, [e0, e1, r1, r0], null, ln, 1);
  }

  // Gable roof over box footprint b at height z. axis = direction of the ridge ('u' or 'v').
  function gableRoof(g, o, b, z, rise, axis, roofCol, wallCol, ov, rnd, trim) {
    const zr = z + rise;
    const ze = z - (ov * rise) / ((axis === 'u' ? b.v1 - b.v0 : b.u1 - b.u0) / 2);
    const wp = boxPal(wallCol);
    let back, front, gable, frontLit;
    if (axis === 'u') {
      const vm = (b.v0 + b.v1) / 2;
      const ua = b.u0 - ov;
      const ub = b.u1 + ov;
      gable = [[P(o, b.u1, b.v0, z), P(o, b.u1, b.v1, z), P(o, b.u1, vm, zr)], wp.right];
      back = [P(o, ua, b.v0 - ov, ze), P(o, ub, b.v0 - ov, ze), P(o, ub, vm, zr), P(o, ua, vm, zr)];
      front = [P(o, ua, b.v1 + ov, ze), P(o, ub, b.v1 + ov, ze), P(o, ub, vm, zr), P(o, ua, vm, zr)];
      frontLit = true;
    } else {
      const um = (b.u0 + b.u1) / 2;
      const va = b.v0 - ov;
      const vb = b.v1 + ov;
      gable = [[P(o, b.u0, b.v1, z), P(o, b.u1, b.v1, z), P(o, um, b.v1, zr)], wp.left];
      back = [P(o, b.u0 - ov, va, ze), P(o, b.u0 - ov, vb, ze), P(o, um, vb, zr), P(o, um, va, zr)];
      front = [P(o, b.u1 + ov, va, ze), P(o, b.u1 + ov, vb, ze), P(o, um, vb, zr), P(o, um, va, zr)];
      frontLit = false;
    }
    poly(g, gable[0], gable[1], wp.line);
    roofSlope(g, back[0], back[1], back[2], back[3], shade(roofCol, 0.08), rnd);
    roofSlope(g, front[0], front[1], front[2], front[3], frontLit ? shade(roofCol, 0.12) : shade(roofCol, -0.22), rnd);
    line(g, front[2][0], front[2][1], front[3][0], front[3][1], shade(roofCol, -0.45), 1.6);
    if (trim) {
      line(g, front[0][0], front[0][1] + 0.5, front[1][0], front[1][1] + 0.5, shade(trim, -0.55), 2.6);
      line(g, front[0][0], front[0][1] + 0.5, front[1][0], front[1][1] + 0.5, trim, 1.6);
    }
  }

  function pyramidRoof(g, o, b, z, rise, color, rnd) {
    const apex = P(o, (b.u0 + b.u1) / 2, (b.v0 + b.v1) / 2, z + rise);
    const c00 = P(o, b.u0, b.v0, z);
    const c10 = P(o, b.u1, b.v0, z);
    const c11 = P(o, b.u1, b.v1, z);
    const c01 = P(o, b.u0, b.v1, z);
    const ln = shade(color, -0.55);
    poly(g, [c00, c10, apex], shade(color, 0.05), ln);
    poly(g, [c00, c01, apex], shade(color, 0.05), ln);
    roofSlope(g, c10, c11, apex, apex, shade(color, -0.25), rnd);
    roofSlope(g, c01, c11, apex, apex, shade(color, 0.15), rnd);
  }

  // Crenellations along the rim of a platform, drawn back-to-front.
  function crenels(g, o, u0, u1, v0, v1, z, size, base) {
    const list = [];
    const step = size * 2;
    for (let u = u0; u <= u1 - size + 0.01; u += step) {
      list.push(B(u, u + size, v0, v0 + size, z, z + 5));
      list.push(B(u, u + size, v1 - size, v1, z, z + 5));
    }
    for (let v = v0 + step; v <= v1 - size - step + 0.01; v += step) {
      list.push(B(u0, u0 + size, v, v + size, z, z + 5));
      list.push(B(u1 - size, u1, v, v + size, z, z + 5));
    }
    list.sort((a, b) => a.u0 + a.v0 - (b.u0 + b.v0));
    for (const m of list) box(g, o, m, base);
  }

  function groundPatch(g, o, e) {
    groundQuad(g, o, -e, e, -e, e, 'rgba(96,70,40,0.30)');
  }

  // Soft cast shadow of a box toward the bottom-right.
  function castShadow(g, o, f) {
    const d = Math.min(30, f.h * 0.45);
    const dy = Math.min(8, f.h * 0.1);
    const E = P(o, f.u1, f.v0, 0);
    const S = P(o, f.u1, f.v1, 0);
    const W = P(o, f.u0, f.v1, 0);
    const N = P(o, f.u0, f.v0, 0);
    poly(g, [N, E, [E[0] + d, E[1] + dy], [S[0] + d, S[1] + dy], [W[0] + d * 0.5, W[1] + dy], W], 'rgba(24,14,4,0.26)');
  }

  // Waving cloth attached at its left edge at (x, y).
  function wavingCloth(ctx, x, y, w, h, color, t, seed) {
    const n = 6;
    const pal = playerPal(color);
    const top = [];
    const bot = [];
    for (let i = 0; i <= n; i++) {
      const f = i / n;
      const off = Math.sin(t * 6 + (seed || 0) - i * 0.9) * 1.6 * f;
      top.push([x + w * f, y + off]);
      bot.push([x + w * f - f * 1.5, y + h + off - f * 1.2]);
    }
    for (let i = 0; i < n; i++) {
      const slope = top[i + 1][1] - top[i][1];
      poly(ctx, [top[i], top[i + 1], bot[i + 1], bot[i]], slope > 0 ? pal.dark : slope < -0.2 ? pal.light : pal.base);
    }
    poly(ctx, top.concat(bot.slice().reverse()), null, pal.line, 0.8);
  }

  function flagOnPole(ctx, x, y, poleH, color, t, k) {
    const s = k || 1;
    line(ctx, x, y, x, y - poleH * s, '#2e1c0e', 2.4 * s);
    line(ctx, x, y, x, y - poleH * s, '#7a5530', 1.3 * s);
    ellipse(ctx, x, y - poleH * s - 0.8, 1.3 * s, 1.3 * s, '#d8b040', '#6a4c10', 0.6);
    wavingCloth(ctx, x + 0.5, y - poleH * s + 1, 13 * s, 8 * s, color, t, x * 0.1);
  }

  // ---------------------------------------------------------------------------
  // Terrain
  // ---------------------------------------------------------------------------

  const TERRAINS = {
    grass: { base: '#729a3c', amp: 10, blot: 7 },
    dirt: { base: '#99744a', amp: 12, blot: 8 },
    sand: { base: '#d8c08a', amp: 8, blot: 6 },
    water: { base: '#2d6f8e', amp: 4, blot: 4 },
  };
  const TILE_CW = 66;
  const TILE_CH = 34;
  const TILE_OX = 33;
  const TILE_OY = 17;
  const WATER_VARIANTS = 4;
  const WATER_FRAMES = 8;

  // Slightly enlarged diamond so neighbouring tiles overlap by about 1px and leave no seams.
  function inTileDiamond(x, y) {
    return Math.abs(x + 0.5 - TILE_OX) / 33.4 + Math.abs(y + 0.5 - TILE_OY) / 17.4 <= 1;
  }

  function diamondPath(g) {
    g.beginPath();
    g.moveTo(TILE_OX, -0.4);
    g.lineTo(TILE_CW + 0.4, TILE_OY);
    g.lineTo(TILE_OX, TILE_CH + 0.4);
    g.lineTo(-0.4, TILE_OY);
    g.closePath();
  }

  function randomInTile(rnd, margin) {
    for (let i = 0; i < 30; i++) {
      const x = rnd() * TILE_CW;
      const y = rnd() * TILE_CH;
      if (Math.abs(x - TILE_OX) / (32 - margin * 2) + Math.abs(y - TILE_OY) / (16 - margin) <= 1) return [x, y];
    }
    return [TILE_OX, TILE_OY];
  }

  function fillTileNoise(g, terrain, rnd) {
    const t = TERRAINS[terrain];
    const base = parseColor(t.base);
    const blobs = [];
    for (let i = 0; i < 3; i++) blobs.push([rnd() * TILE_CW, rnd() * TILE_CH, 8 + rnd() * 12, (rnd() - 0.5) * 2 * t.blot]);
    const img = g.createImageData(TILE_CW, TILE_CH);
    const d = img.data;
    for (let y = 0; y < TILE_CH; y++) {
      for (let x = 0; x < TILE_CW; x++) {
        if (!inTileDiamond(x, y)) continue;
        let n = (rnd() - 0.5) * t.amp;
        for (const b of blobs) {
          const dist = Math.hypot((x - b[0]) * 0.5, y - b[1]);
          if (dist < b[2]) n += b[3] * (1 - dist / b[2]);
        }
        const i = (y * TILE_CW + x) * 4;
        d[i] = clamp(base[0] + n, 0, 255);
        d[i + 1] = clamp(base[1] + n * 1.05, 0, 255);
        d[i + 2] = clamp(base[2] + n * 0.8, 0, 255);
        d[i + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
  }

  const TERRAIN_DECOR = {
    grass(g, rnd, variant) {
      for (let i = 0; i < 26; i++) {
        const p = randomInTile(rnd, 1);
        const x = Math.round(p[0]);
        const y = Math.round(p[1]);
        const h = 2 + Math.floor(rnd() * 2);
        g.fillStyle = rnd() < 0.5 ? '#557d2a' : '#5e872f';
        g.fillRect(x, y - h + 1, 1, h);
        g.fillStyle = '#9cc25a';
        g.fillRect(x + (rnd() < 0.5 ? 1 : -1), y - h + 2, 1, 1);
      }
      if (variant % 5 === 0) {
        for (let i = 0; i < 3; i++) {
          const p = randomInTile(rnd, 3);
          g.fillStyle = rnd() < 0.5 ? '#f2e6a0' : '#e8eef2';
          g.fillRect(Math.round(p[0]), Math.round(p[1]), 1, 1);
        }
      }
    },
    dirt(g, rnd) {
      for (let i = 0; i < 9; i++) {
        const p = randomInTile(rnd, 2);
        const light = rnd() < 0.5;
        g.fillStyle = light ? '#b8966a' : '#6e5232';
        g.fillRect(Math.round(p[0]), Math.round(p[1]), 2, 1);
        if (light) {
          g.fillStyle = '#5e4428';
          g.fillRect(Math.round(p[0]) + 1, Math.round(p[1]) + 1, 2, 1);
        }
      }
      for (let i = 0; i < 2; i++) {
        const p = randomInTile(rnd, 4);
        line(g, p[0], p[1], p[0] + 3 + rnd() * 3, p[1] + (rnd() - 0.5) * 2, 'rgba(70,50,28,0.5)', 0.8);
      }
    },
    sand(g, rnd) {
      for (let i = 0; i < 4; i++) {
        const p = randomInTile(rnd, 3);
        const w = 5 + rnd() * 7;
        g.beginPath();
        g.moveTo(p[0], p[1]);
        g.quadraticCurveTo(p[0] + w / 2, p[1] - 1.5, p[0] + w, p[1]);
        g.strokeStyle = 'rgba(255,245,215,0.55)';
        g.lineWidth = 0.9;
        g.stroke();
      }
      for (let i = 0; i < 10; i++) {
        const p = randomInTile(rnd, 1);
        g.fillStyle = rnd() < 0.5 ? '#b49a64' : '#efdcaa';
        g.fillRect(Math.round(p[0]), Math.round(p[1]), 1, 1);
      }
    },
    water(g, rnd, variant, frame) {
      for (let i = 0; i < 7; i++) {
        const p = randomInTile(rnd, 2);
        const ph = rnd();
        const len = 3 + Math.floor(rnd() * 6);
        const s = Math.sin((frame / WATER_FRAMES + ph) * TAU);
        const x = Math.round(p[0] + s);
        const y = Math.round(p[1]);
        g.fillStyle = 'rgba(190,226,236,' + (0.12 + 0.5 * Math.max(0, s)).toFixed(3) + ')';
        g.fillRect(x, y, len, 1);
        g.fillStyle = 'rgba(16,52,78,' + (0.12 + 0.18 * Math.max(0, -s)).toFixed(3) + ')';
        g.fillRect(x + 1, y + 1, Math.max(1, len - 2), 1);
      }
    },
  };

  function terrainTile(terrain, variant, frame) {
    const key = 'T|' + terrain + '|' + variant + '|' + frame;
    return cached(key, TILE_CW, TILE_CH, (g) => {
      const rnd = makeRng(hashStr(terrain) + variant * 7919);
      fillTileNoise(g, terrain, rnd);
      g.save();
      diamondPath(g);
      g.clip();
      TERRAIN_DECOR[terrain](g, rnd, variant, frame);
      g.restore();
    });
  }

  // All terrain tiles live in one atlas: drawing from a single source image is ~2.5x faster
  // than switching between many small canvases. Rows: grass, dirt, sand, then water (variant * 8 + frame).
  const ATLAS_COLS = 16;
  const ATLAS_ROW = { grass: 0, dirt: 1, sand: 2, water: 3 };
  let atlas = null;
  let atlasFilled = null;

  function atlasSlot(terrain, variant, frame) {
    const idx = terrain === 'water' ? ATLAS_ROW.water * ATLAS_COLS + variant * WATER_FRAMES + frame : ATLAS_ROW[terrain] * ATLAS_COLS + variant;
    if (!atlas) {
      atlas = makeCanvas(ATLAS_COLS * TILE_CW, 5 * TILE_CH);
      atlasFilled = new Uint8Array(5 * ATLAS_COLS);
    }
    if (!atlasFilled[idx]) {
      atlasFilled[idx] = 1;
      atlas.getContext('2d').drawImage(terrainTile(terrain, variant, frame), (idx % ATLAS_COLS) * TILE_CW, Math.floor(idx / ATLAS_COLS) * TILE_CH);
    }
    return idx;
  }

  function drawTerrain(ctx, terrain, cx, cy, variant, time) {
    if (!TERRAINS[terrain]) terrain = 'grass';
    let idx;
    if (terrain === 'water') {
      const f = ((Math.floor((time || 0) * 4) % WATER_FRAMES) + WATER_FRAMES) % WATER_FRAMES;
      idx = atlasSlot('water', (variant | 0) & (WATER_VARIANTS - 1), f);
    } else {
      idx = atlasSlot(terrain, (variant | 0) & 15, 0);
    }
    ctx.drawImage(atlas, (idx % ATLAS_COLS) * TILE_CW, Math.floor(idx / ATLAS_COLS) * TILE_CH, TILE_CW, TILE_CH,
      Math.round(cx) - TILE_OX, Math.round(cy) - TILE_OY, TILE_CW, TILE_CH);
  }

  const EDGE_LINES = {
    ne: [TILE_OX, 0, TILE_CW, TILE_OY],
    se: [TILE_CW, TILE_OY, TILE_OX, TILE_CH],
    sw: [TILE_OX, TILE_CH, 0, TILE_OY],
    nw: [0, TILE_OY, TILE_OX, 0],
  };

  function edgeTile(terrain, nb, side) {
    return cached('E|' + terrain + '|' + nb + '|' + side, TILE_CW, TILE_CH, (g) => {
      const L = EDGE_LINES[side];
      const ex = L[2] - L[0];
      const ey = L[3] - L[1];
      const len = Math.hypot(ex, ey);
      const rnd = makeRng(hashStr(terrain + nb + side));
      const own = TERRAINS[terrain].base;
      const other = TERRAINS[nb].base;
      const shore = terrain === 'water';
      const wet = !shore && nb === 'water';
      const width = shore ? 5 : wet ? 4 : 7;
      const col = parseColor(shore ? mix(own, other, 0.45) : wet ? shade(own, -0.28) : other);
      const img = g.createImageData(TILE_CW, TILE_CH);
      const d = img.data;
      for (let y = 0; y < TILE_CH; y++) {
        for (let x = 0; x < TILE_CW; x++) {
          if (!inTileDiamond(x, y)) continue;
          const dist = Math.abs((x + 0.5 - L[0]) * ey - (y + 0.5 - L[1]) * ex) / len;
          const jitter = (rnd() - 0.5) * 2.2;
          let a = 1 - (dist + jitter) / width;
          if (a <= 0) continue;
          a = Math.min(1, a) * (shore || wet ? 0.75 : 0.8);
          const i = (y * TILE_CW + x) * 4;
          let c = col;
          if (shore && dist + jitter * 0.5 > 1 && dist + jitter * 0.5 < 2.4 && rnd() < 0.8) {
            c = [226, 240, 236];
            a = 0.7;
          }
          d[i] = c[0];
          d[i + 1] = c[1];
          d[i + 2] = c[2];
          d[i + 3] = Math.round(a * 255);
        }
      }
      g.putImageData(img, 0, 0);
    });
  }

  function drawTerrainEdge(ctx, terrain, neighbourTerrain, side, cx, cy) {
    if (terrain === neighbourTerrain || !TERRAINS[terrain] || !TERRAINS[neighbourTerrain] || !EDGE_LINES[side]) return;
    ctx.drawImage(edgeTile(terrain, neighbourTerrain, side), Math.round(cx) - TILE_OX, Math.round(cy) - TILE_OY);
  }

  // ---------------------------------------------------------------------------
  // Resource nodes
  // ---------------------------------------------------------------------------

  // Cluster of shaded blobs (tree crowns, bushes).
  function blobCluster(g, blobs, base) {
    const dark = shade(base, -0.4);
    const light = shade(base, 0.25);
    for (const b of blobs) ellipse(g, b[0], b[1], b[2] + 0.9, b[2] * 0.9 + 0.9, shade(base, -0.62));
    for (const b of blobs) ellipse(g, b[0], b[1], b[2], b[2] * 0.9, dark);
    for (const b of blobs) ellipse(g, b[0] - b[2] * 0.15, b[1] - b[2] * 0.18, b[2] * 0.82, b[2] * 0.72, base);
    for (const b of blobs) ellipse(g, b[0] - b[2] * 0.35, b[1] - b[2] * 0.38, b[2] * 0.42, b[2] * 0.36, light);
  }

  function drawConifer(g, rnd) {
    const h = 62 + rnd() * 14;
    const w = 15 + rnd() * 4;
    const base = mix('#2f5a2a', '#3a6430', rnd());
    stroke2(g, 0, 0, 0, -10, '#6a4424', 3.2, '#2e1c0e');
    const tiers = 5;
    for (let i = 0; i < tiers; i++) {
      const t = i / tiers;
      const yb = -8 - t * (h - 16);
      const yt = yb - (h - 8) * 0.42;
      const hw = w * (1 - t * 0.7);
      const bottom = [];
      const teeth = 5;
      for (let k = 0; k <= teeth; k++) {
        const x = lerp(hw, -hw, k / teeth);
        bottom.push([x, yb + (k % 2 ? -2 : 1) + Math.abs(x) * -0.15]);
      }
      const outline = [[0, yt]].concat(bottom.slice().reverse());
      poly(g, outline, shade(base, -0.18), shade(base, -0.62), 1);
      poly(g, [[0, yt]].concat(bottom.slice(Math.floor(teeth / 2) + 1)), shade(base, 0.16));
      poly(g, [[0, yt], [hw * 0.15, yb - 1], [0, yb - 1.5], [-hw * 0.4, yb - 2]], shade(base, 0.32));
    }
  }

  function drawBroadleaf(g, rnd) {
    const h = 58 + rnd() * 16;
    const cy = -h + 20;
    stroke2(g, 0, 0, 0.5, cy + 8, '#6e4a2a', 4, '#2e1c0e');
    stroke2(g, 0.3, cy + 16, -6, cy + 6, '#6e4a2a', 2, '#2e1c0e');
    stroke2(g, 0.3, cy + 13, 7, cy + 4, '#6e4a2a', 2, '#2e1c0e');
    const blobs = [];
    const n = 11 + Math.floor(rnd() * 4);
    for (let i = 0; i < n; i++) {
      const a = rnd() * TAU;
      const r = Math.sqrt(rnd());
      blobs.push([Math.cos(a) * r * 13, cy + Math.sin(a) * r * 11, 6 + rnd() * 4]);
    }
    blobs.sort((a, b) => a[1] - b[1]);
    blobCluster(g, blobs, mix('#4f7d2e', '#5f8a2c', rnd()));
  }

  function drawStumpAndLogs(g, rnd, logs) {
    ellipse(g, 0, -1, 7, 3, 'rgba(60,40,20,0.35)');
    poly(g, [[-4.5, -1], [4.5, -1], [4.5, -6], [-4.5, -6]], '#6e4a2a', '#2e1c0e');
    ellipse(g, 0, -6, 4.5, 2.2, '#d2ae78', '#5a3a1e', 1);
    ellipse(g, 0, -6, 2.4, 1.1, null, '#a8804a', 0.6);
    const spots = [[9, 4], [16, 4], [12.5, 0.5], [6, 8], [13, 8]];
    for (let i = 0; i < logs && i < spots.length; i++) {
      const x = spots[i][0] - 6;
      const y = spots[i][1];
      poly(g, [[x - 7, y - 2.2], [x + 3, y - 2.2], [x + 3, y + 2.2], [x - 7, y + 2.2]], '#7a5230', '#2e1c0e');
      line(g, x - 6, y - 0.6, x + 2, y - 0.6, '#9a7044', 0.8);
      ellipse(g, x + 3, y, 1.8, 2.2, '#d8b47e', '#5a3a1e', 0.8);
    }
  }

  function rockShape(g, x, y, r, base, rnd) {
    const n = 7;
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + rnd() * 0.4;
      const rr = r * (0.78 + rnd() * 0.3);
      pts.push([x + Math.cos(a) * rr, y + Math.sin(a) * rr * 0.72 - r * 0.35]);
    }
    poly(g, pts, shade(base, -0.3), shade(base, -0.62), 1);
    poly(g, pts.map((p) => [lerp(x - r * 0.2, p[0], 0.72), lerp(y - r * 0.55, p[1], 0.65)]), shade(base, 0.05));
    poly(g, pts.slice(3, 6).map((p) => [lerp(x - r * 0.35, p[0], 0.55), lerp(y - r * 0.7, p[1], 0.5)]).concat([[x - r * 0.1, y - r * 0.6]]), shade(base, 0.3));
  }

  function nugget(g, x, y, s) {
    poly(g, [[x - s, y], [x - s * 0.3, y - s * 0.9], [x + s, y - s * 0.4], [x + s * 0.6, y + s * 0.6], [x - s * 0.4, y + s * 0.7]], '#f0bf2a', '#8a5e08', 0.8);
    ellipse(g, x - s * 0.25, y - s * 0.35, s * 0.35, s * 0.25, '#fff2a8');
  }

  function drawRockPile(g, rnd, kind, frac) {
    const base = kind === 'gold' ? '#7d705c' : '#97938a';
    ellipse(g, 3, 1, 24, 9, 'rgba(24,14,4,0.25)');
    const count = 2 + Math.ceil(frac * 6);
    const sizeK = 0.6 + 0.4 * Math.sqrt(frac);
    const rocks = [];
    for (let i = 0; i < count; i++) {
      const a = rnd() * TAU;
      const r = Math.sqrt(rnd()) * frac;
      rocks.push([Math.cos(a) * r * 17, Math.sin(a) * r * 7, (6 + rnd() * 5) * sizeK]);
    }
    rocks.push([0, -1, 9 * sizeK]);
    rocks.sort((a, b) => a[1] - b[1]);
    for (const k of rocks) {
      rockShape(g, k[0], k[1], k[2], base, rnd);
      if (kind === 'gold') {
        nugget(g, k[0] - k[2] * 0.2, k[1] - k[2] * 0.5, 1.7 + rnd() * 1.2);
        if (rnd() < 0.6) nugget(g, k[0] + k[2] * 0.35, k[1] - k[2] * 0.25, 1.4 + rnd());
      }
    }
    if (kind === 'gold') for (let i = 0; i < 3; i++) nugget(g, (rnd() - 0.5) * 30, 2 + rnd() * 5, 1.4);
    else for (let i = 0; i < 4; i++) rockShape(g, (rnd() - 0.5) * 32, 3 + rnd() * 4, 2, base, rnd);
  }

  function drawBerryBush(g, rnd, berries, variant) {
    ellipse(g, 3, 0, 15, 5, 'rgba(24,14,4,0.25)');
    const blobs = [];
    for (let i = 0; i < 8; i++) {
      const a = rnd() * TAU;
      const r = Math.sqrt(rnd());
      blobs.push([Math.cos(a) * r * 10, -9 + Math.sin(a) * r * 5, 5 + rnd() * 2.5]);
    }
    blobs.sort((a, b) => a[1] - b[1]);
    blobCluster(g, blobs, '#466e2a');
    const col = variant % 2 ? '#8a3a8a' : '#c8283a';
    for (let i = 0; i < berries; i++) {
      const a = rnd() * TAU;
      const r = Math.sqrt(rnd());
      const x = Math.cos(a) * r * 12;
      const y = -9 + Math.sin(a) * r * 6;
      ellipse(g, x, y, 1.6, 1.6, col, shade(col, -0.6), 0.6);
      g.fillStyle = 'rgba(255,255,255,0.8)';
      g.fillRect(Math.round(x - 1), Math.round(y - 1), 1, 1);
    }
  }

  const NODE_W = 76;
  const NODE_H = 100;
  const NODE_AX = 38;
  const NODE_AY = 88;

  function drawNode(ctx, kind, cx, cy, opts) {
    const o = opts || {};
    const variant = (o.variant | 0) & 255;
    const frac = clamp01(o.amountFrac == null ? 1 : o.amountFrac);
    let key;
    let painter;
    if (kind === 'tree') {
      if (frac < 1) {
        const logs = 1 + Math.ceil(frac * 4);
        key = 'N|stump|' + (variant & 3) + '|' + logs;
        painter = (g) => drawStumpAndLogs(g, makeRng(variant * 31 + 7), logs);
      } else {
        key = 'N|tree|' + (variant & 15);
        painter = (g) => {
          const rnd = makeRng((variant & 15) * 977 + 13);
          ellipse(g, 9, -1, 17, 6, 'rgba(24,14,4,0.25)');
          if (variant % 3 === 2) drawBroadleaf(g, rnd);
          else drawConifer(g, rnd);
        };
      }
    } else if (kind === 'gold' || kind === 'stone') {
      const step = Math.max(1, Math.ceil(frac * 8));
      key = 'N|' + kind + '|' + (variant & 7) + '|' + step;
      painter = (g) => drawRockPile(g, makeRng((variant & 7) * 131 + hashStr(kind)), kind, step / 8);
    } else if (kind === 'berries') {
      const berries = Math.round(frac * 16);
      key = 'N|berries|' + (variant & 7) + '|' + berries;
      painter = (g) => drawBerryBush(g, makeRng((variant & 7) * 71 + 3), berries, variant);
    } else {
      return;
    }
    const img = cached(key, NODE_W, NODE_H, (g) => {
      g.translate(NODE_AX, NODE_AY);
      painter(g);
    });
    ctx.drawImage(img, Math.round(cx) - NODE_AX, Math.round(cy) - NODE_AY);
    if (kind === 'gold' && frac > 0) drawSparkle(ctx, cx, cy, variant, o.time || 0);
  }

  function drawSparkle(ctx, cx, cy, variant, time) {
    const ph = (time * 0.7 + variant * 0.37) % 1;
    if (ph > 0.25) return;
    const a = Math.sin((ph / 0.25) * Math.PI);
    const rnd = makeRng(variant * 13 + Math.floor(time * 0.7 + variant * 0.37));
    const x = Math.round(cx + (rnd() - 0.5) * 22);
    const y = Math.round(cy - 4 - rnd() * 8);
    const s = 1 + a * 2.5;
    ctx.fillStyle = 'rgba(255,250,210,' + a.toFixed(3) + ')';
    ctx.fillRect(x - s, y, s * 2 + 1, 1);
    ctx.fillRect(x, y - s, 1, s * 2 + 1);
  }

  // ---------------------------------------------------------------------------
  // Buildings. Each body is drawn at origin o in world units for its default size.
  // frame = main wall box (used for construction sites, shadows and damage effects).
  // ---------------------------------------------------------------------------

  const STONE = '#a69c88';
  const STONE_DARK = '#857b6a';
  const PLASTER = '#e2d2ac';
  const TIMBER = '#5a3a1e';
  const ROOF_TILE = '#a44c2c';
  const THATCH = '#b8924a';
  const SLATE = '#5e5a68';
  const WOOD = '#8a5a2c';
  const WOOD_DARK = '#5a3818';
  const WOOD_WALL = '#9a6a3a';
  const FRESH_WOOD = '#c89a60';
  const STEEL = '#b4bac2';
  const STEEL_DARK = '#5d636b';

  function post(g, o, u, v, z0, z1, color, w) {
    const a = P(o, u, v, z0);
    const b = P(o, u, v, z1);
    stroke2(g, a[0], a[1], b[0], b[1], color || WOOD, w || 1.6, '#2e1c0e');
  }

  function rail(g, o, p, q, color, w) {
    const a = P(o, p[0], p[1], p[2]);
    const b = P(o, q[0], q[1], q[2]);
    stroke2(g, a[0], a[1], b[0], b[1], color || WOOD, w || 1.2, '#2e1c0e');
  }

  function townCenter(g, o, c, rnd) {
    groundPatch(g, o, 48);
    box(g, o, B(-46, 46, -46, 46, 0, 3), STONE_DARK);
    stoneBox(g, o, B(-44, -28, -44, -28, 3, 62), STONE, rnd);
    pyramidRoof(g, o, B(-46, -26, -46, -26), 62, 14, SLATE, rnd);
    const hall = B(-38, 38, -38, 30, 3, 18);
    stoneBox(g, o, hall, STONE, rnd);
    const upper = B(-36, 36, -36, 28, 18, 34);
    timberBox(g, o, upper, PLASTER, TIMBER);
    const lf = leftFace(upper);
    const rf = rightFace(upper);
    for (const u of [-28, -12, 6, 22]) opening(g, o, lf, u, u + 6, 23, 29);
    for (const v of [-26, -8, 10]) opening(g, o, rf, v, v + 6, 23, 29);
    const hf = leftFace(hall);
    door(g, o, hf, -6, 6, 3, 14);
    banner(g, o, hf, -26, -18, 5, 17, c);
    banner(g, o, hf, 18, 26, 5, 17, c);
    banner(g, o, rightFace(hall), -10, -2, 5, 17, c);
    gableRoof(g, o, upper, 34, 20, 'u', ROOF_TILE, PLASTER, 4, rnd, c.base);
    box(g, o, B(-9, 9, 30, 38, 0, 3), STONE_DARK);
    box(g, o, B(-9, 9, 30, 34, 3, 5), STONE_DARK);
  }

  // Stone hall with a slate roof, columns at the entrance and a central bell tower.
  function townHall(g, o, c, rnd) {
    groundPatch(g, o, 48);
    box(g, o, B(-46, 46, -46, 46, 0, 3), STONE_DARK);
    const hall = B(-40, 40, -34, 30, 3, 26);
    stoneBox(g, o, hall, '#b8ae98', rnd);
    const lf = leftFace(hall);
    const rf = rightFace(hall);
    for (const u of [-34, -22, 14, 26]) opening(g, o, lf, u, u + 6, 12, 22);
    for (const v of [-26, -10, 6]) opening(g, o, rf, v, v + 6, 12, 22);
    door(g, o, lf, -6, 6, 3, 17);
    for (const u of [-12, 10]) stoneBox(g, o, B(u, u + 3, 30, 36, 3, 24), STONE, rnd);
    box(g, o, B(-14, 14, 30, 38, 0, 3), STONE_DARK);
    banner(g, o, lf, -20, -14, 6, 20, c);
    banner(g, o, lf, 15, 21, 6, 20, c);
    banner(g, o, rf, -2, 4, 6, 20, c);
    gableRoof(g, o, hall, 26, 18, 'u', SLATE, '#b8ae98', 4, rnd, c.base);
    const belfry = B(-8, 8, -14, 2, 30, 58);
    stoneBox(g, o, belfry, STONE, rnd);
    opening(g, o, leftFace(belfry), -4, 4, 46, 54);
    opening(g, o, rightFace(belfry), -10, -2, 46, 54);
    pyramidRoof(g, o, B(-10, 10, -16, 4), 58, 16, SLATE, rnd);
  }

  function house(g, o, c, rnd) {
    groundPatch(g, o, 30);
    stoneBox(g, o, B(-24, 24, -20, 20, 0, 3), STONE_DARK, rnd);
    const walls = B(-22, 22, -18, 18, 3, 20);
    timberBox(g, o, walls, PLASTER, TIMBER);
    const lf = leftFace(walls);
    door(g, o, lf, -3, 5, 3, 13);
    opening(g, o, lf, -16, -10, 10, 15);
    frect(g, o, lf, -19, -16, 9.5, 15.5, c.base, c.line, 0.7);
    frect(g, o, lf, -10, -7, 9.5, 15.5, c.base, c.line, 0.7);
    opening(g, o, rightFace(walls), -6, 0, 10, 15);
    gableRoof(g, o, walls, 20, 14, 'u', THATCH, PLASTER, 3, rnd, c.base);
    stoneBox(g, o, B(6, 12, -13, -7, 26, 40), STONE_DARK, rnd);
  }

  function weaponRack(g, o, c, u0, u1, v) {
    post(g, o, u0, v, 0, 11);
    post(g, o, u1, v, 0, 11);
    rail(g, o, [u0, v, 10], [u1, v, 10]);
    for (let u = u0 + 3; u < u1 - 1; u += 4) {
      const a = P(o, u, v + 3, 0);
      const b = P(o, u, v - 1, 17);
      stroke2(g, a[0], a[1], b[0], b[1], WOOD, 1, '#2e1c0e');
      poly(g, [[b[0] - 1, b[1] + 1], [b[0], b[1] - 3], [b[0] + 1, b[1] + 1]], STEEL, STEEL_DARK, 0.5);
    }
    for (const u of [u0 + 5, u1 - 5]) {
      const p = P(o, u, v + 1, 6);
      ellipse(g, p[0], p[1], 3.6, 4.2, c.base, c.line, 1);
      ellipse(g, p[0], p[1], 1.2, 1.2, STEEL, STEEL_DARK, 0.5);
    }
  }

  function trainingDummy(g, o, u, v) {
    post(g, o, u, v, 0, 19, WOOD, 1.8);
    rail(g, o, [u, v - 6, 14], [u, v + 6, 14]);
    const body = P(o, u, v, 10);
    ellipse(g, body[0], body[1], 3.6, 5, '#c8a860', '#6a5020', 1);
    line(g, body[0] - 3, body[1] - 1, body[0] + 3, body[1] - 1, '#8a6a30', 0.8);
    const head = P(o, u, v, 19);
    ellipse(g, head[0], head[1], 2.6, 2.6, '#d4b46a', '#6a5020', 1);
  }

  function fenceLine(g, o, pts) {
    for (let i = 0; i < pts.length; i++) {
      post(g, o, pts[i][0], pts[i][1], 0, 6, WOOD, 1.3);
      if (i > 0) {
        rail(g, o, [pts[i - 1][0], pts[i - 1][1], 3], [pts[i][0], pts[i][1], 3], WOOD, 0.9);
        rail(g, o, [pts[i - 1][0], pts[i - 1][1], 5.5], [pts[i][0], pts[i][1], 5.5], WOOD, 0.9);
      }
    }
  }

  function edgePoints(u0, v0, u1, v1, step) {
    const n = Math.max(1, Math.round(Math.hypot(u1 - u0, v1 - v0) / step));
    const pts = [];
    for (let i = 0; i <= n; i++) pts.push([lerp(u0, u1, i / n), lerp(v0, v1, i / n)]);
    return pts;
  }

  function barracks(g, o, c, rnd) {
    groundPatch(g, o, 48);
    groundQuad(g, o, -44, 44, 0, 44, '#a3845a', '#7a6040');
    const walls = B(-42, 42, -42, -2, 0, 24);
    stoneBox(g, o, walls, '#8f8676', rnd);
    const lf = leftFace(walls);
    opening(g, o, lf, -8, 8, 0, 15, '#2a2420');
    for (const u of [-34, -20, 16, 30]) banner(g, o, lf, u, u + 7, 9, 22, c);
    for (const v of [-34, -22]) opening(g, o, rightFace(walls), v, v + 3, 12, 20);
    gableRoof(g, o, walls, 24, 14, 'u', SLATE, '#8f8676', 3, rnd, c.base);
    weaponRack(g, o, c, -34, -10, 16);
    trainingDummy(g, o, 24, 20);
    fenceLine(g, o, edgePoints(-44, 44, 44, 44, 11));
    fenceLine(g, o, edgePoints(44, 4, 44, 44, 11));
  }

  function archeryTarget(g, o, u, v) {
    const top = P(o, u, v, 15);
    const l = P(o, u - 4, v + 2, 0);
    const r = P(o, u + 4, v - 1, 0);
    const back = P(o, u - 1, v - 5, 0);
    stroke2(g, back[0], back[1], top[0], top[1], WOOD_DARK, 1.2, '#2e1c0e');
    stroke2(g, l[0], l[1], top[0], top[1] + 4, WOOD, 1.4, '#2e1c0e');
    stroke2(g, r[0], r[1], top[0], top[1] + 4, WOOD, 1.4, '#2e1c0e');
    const p = P(o, u, v, 10);
    ellipse(g, p[0], p[1], 6.5, 7, '#d0ac64', '#6a5020', 1);
    ellipse(g, p[0], p[1], 5, 5.4, '#efe7d4');
    ellipse(g, p[0], p[1], 3.6, 3.9, '#c0392b');
    ellipse(g, p[0], p[1], 2.2, 2.4, '#efe7d4');
    ellipse(g, p[0], p[1], 1, 1.1, '#e8b828');
    line(g, p[0] + 1.5, p[1] - 1, p[0] - 4, p[1] - 4, WOOD_DARK, 0.8);
    line(g, p[0] - 4, p[1] - 4, p[0] - 5.5, p[1] - 5, '#f0f0f0', 1.4);
  }

  function archeryRange(g, o, c, rnd) {
    groundPatch(g, o, 48);
    groundQuad(g, o, -44, 44, -8, 44, 'rgba(150,120,70,0.35)');
    const back = B(-42, 42, -42, -14, 0, 20);
    const wallFace = { ax: 'v', at: back.v0, a0: back.u0, a1: back.u1 };
    frect(g, o, wallFace, back.u0, back.u1, 0, 22, '#7a5230', '#2e1c0e');
    plankFace(g, o, wallFace, 0, 22, '#7a5230', rnd);
    const endFace = { ax: 'u', at: back.u0, a0: back.v0, a1: back.v1 };
    frect(g, o, endFace, back.v0, back.v1, 0, 20, '#5e3e22', '#2e1c0e');
    groundQuad(g, o, back.u0, back.u1, back.v0, back.v1, '#c8a860');
    for (const u of [-30, -6, 18]) {
      const p = P(o, u, back.v0, 14);
      g.beginPath();
      g.moveTo(p[0] - 1, p[1] - 6);
      g.quadraticCurveTo(p[0] + 4, p[1], p[0] - 1, p[1] + 6);
      g.strokeStyle = WOOD_DARK;
      g.lineWidth = 1.4;
      g.stroke();
      line(g, p[0] - 1, p[1] - 6, p[0] - 1, p[1] + 6, '#e0d8c0', 0.5);
    }
    for (const u of [-40, -13, 14, 40]) post(g, o, u, back.v1, 0, 18, WOOD, 2);
    const ov = 3;
    const e0 = P(o, back.u0 - ov, back.v1 + ov, 17);
    const e1 = P(o, back.u1 + ov, back.v1 + ov, 17);
    const r1 = P(o, back.u1 + ov, back.v0 - ov, 27);
    const r0 = P(o, back.u0 - ov, back.v0 - ov, 27);
    const s1 = P(o, back.u1 + ov, back.v1 + ov, 15);
    const s2 = P(o, back.u1 + ov, back.v0 - ov, 25);
    poly(g, [e1, s1, s2, r1], shade(THATCH, -0.4), shade(THATCH, -0.6));
    roofSlope(g, e0, e1, r1, r0, shade(THATCH, 0.1), rnd);
    for (const u of [-40, 40]) {
      const p = P(o, u, back.v1 + 2, 19);
      flagStatic(g, p[0], p[1], c);
    }
    box(g, o, B(28, 34, 0, 6, 0, 8), WOOD);
    for (let i = 0; i < 4; i++) {
      const p = P(o, 30 + i, 2 + i * 0.5, 8);
      line(g, p[0], p[1], p[0] + 0.5, p[1] - 5, WOOD_DARK, 0.8);
      line(g, p[0] + 0.5, p[1] - 5, p[0] + 0.5, p[1] - 7, '#f0f0f0', 1.3);
    }
    archeryTarget(g, o, -12, 26);
    archeryTarget(g, o, 20, 16);
  }

  // Small static pennant for cached bodies.
  function flagStatic(g, x, y, c) {
    line(g, x, y, x, y - 9, WOOD_DARK, 1);
    poly(g, [[x, y - 9], [x + 7, y - 7], [x, y - 5]], c.base, c.line, 0.7);
  }

  function hayBale(g, o, u0, v0, z0, rnd) {
    const b = B(u0, u0 + 10, v0, v0 + 7, z0, z0 + 6);
    box(g, o, b, '#d6b058');
    plankFace(g, o, leftFace(b), b.z0, b.z1, '#c09840', rnd);
  }

  function stable(g, o, c, rnd) {
    groundPatch(g, o, 48);
    const walls = B(-44, 44, -42, 6, 0, 20);
    plankBox(g, o, walls, WOOD_WALL, rnd);
    const lf = leftFace(walls);
    const stalls = [-36, -8, 20];
    stalls.forEach((u, i) => {
      opening(g, o, lf, u, u + 16, 0, 14, '#4a2e18');
      frect(g, o, lf, u, u + 16, 0, 6.5, '#9a6a3a', '#3a2412', 1);
      fline(g, o, lf, u, 0, u + 16, 6.5, '#5a3818', 0.9);
      fline(g, o, lf, u, 6.5, u + 16, 0, '#5a3818', 0.9);
      if (i !== 1) {
        const h = P(o, u + 8, walls.v1 + 1, 10);
        poly(g, [[h[0] - 3, h[1] - 3], [h[0] + 1, h[1] - 4], [h[0] + 2.5, h[1] + 3], [h[0] - 0.5, h[1] + 4.5], [h[0] - 3, h[1] + 2]], i ? '#3a2414' : '#8a5a32', '#1e120a', 0.9);
        line(g, h[0] - 0.5, h[1] - 3, h[0] + 0.5, h[1] + 3, '#efe7d4', 1);
        poly(g, [[h[0] - 2.5, h[1] - 3], [h[0] - 2, h[1] - 6], [h[0] - 1, h[1] - 3]], i ? '#3a2414' : '#8a5a32', '#1e120a', 0.6);
      }
      banner(g, o, lf, u + 5, u + 11, 15, 19.5, c);
    });
    gableRoof(g, o, walls, 20, 18, 'u', THATCH, WOOD_WALL, 3, rnd, c.base);
    const loft = rightFace(walls);
    frect(g, o, loft, -21, -15, 23, 29, '#2a1a10', '#3a2412', 1);
    box(g, o, B(-34, -14, 14, 19, 0, 4), WOOD);
    groundQuad(g, o, -33, -15, 15, 18, null);
    poly(g, [P(o, -33, 15, 4), P(o, -15, 15, 4), P(o, -15, 18, 4), P(o, -33, 18, 4)], '#4a8aa8');
    hayBale(g, o, 20, 16, 0, rnd);
    hayBale(g, o, 30, 20, 0, rnd);
    hayBale(g, o, 23, 17, 6, rnd);
  }

  function tower(g, o, c, rnd) {
    groundPatch(g, o, 15);
    const shaft = B(-12, 12, -12, 12, 0, 50);
    stoneBox(g, o, shaft, STONE, rnd);
    const lf = leftFace(shaft);
    const rf = rightFace(shaft);
    opening(g, o, lf, -4, 4, 0, 9);
    opening(g, o, lf, -1.2, 1.2, 28, 37);
    opening(g, o, rf, -1.2, 1.2, 14, 22);
    opening(g, o, rf, -1.2, 1.2, 32, 40);
    banner(g, o, lf, 4, 9.5, 36, 47, c);
    stoneBox(g, o, B(-15, 15, -15, 15, 50, 55), STONE_DARK, rnd);
    crenels(g, o, -15, 15, -15, 15, 55, 4, STONE);
  }

  function cropTuft(g, x, y, k) {
    line(g, x, y, x - 1.2, y - 5 * k, '#8a9a30', 0.9);
    line(g, x, y, x + 1.2, y - 5.5 * k, '#9aa838', 0.9);
    line(g, x, y, x, y - 6 * k, '#b0a040', 0.9);
    ellipse(g, x, y - 6 * k, 0.9, 1.4, '#e0b848');
    ellipse(g, x - 1.2, y - 5 * k, 0.8, 1.2, '#d8ac40');
  }

  function farm(g, o, c, rnd, foodFrac, progress) {
    const e = 44;
    fenceLine(g, o, edgePoints(-e - 2, -e - 2, e + 2, -e - 2, 11));
    fenceLine(g, o, edgePoints(-e - 2, -e - 2, -e - 2, e + 2, 11));
    groundQuad(g, o, -e, e, -e, e, '#7a5532', '#4e3418');
    const rows = 14;
    const shown = progress >= 1 ? rows : Math.floor(rows * progress);
    for (let i = 0; i < rows; i++) {
      const v = -e + 3 + (i * (2 * e - 6)) / (rows - 1);
      if (i < shown) {
        const a = P(o, -e + 2, v, 0);
        const b = P(o, e - 2, v, 0);
        line(g, a[0], a[1], b[0], b[1], '#5a3c1e', 1.6);
        line(g, a[0], a[1] - 1, b[0], b[1] - 1, '#94704a', 0.8);
      }
    }
    if (progress >= 1) {
      for (let i = 0; i < rows; i++) {
        const v = -e + 3 + (i * (2 * e - 6)) / (rows - 1);
        for (let u = -e + 3; u < e - 2; u += 5) {
          if (rnd() > foodFrac * 1.05) continue;
          const p = P(o, u + rnd(), v, 0);
          cropTuft(g, p[0], p[1], 0.7 + 0.3 * foodFrac);
        }
      }
    }
    fenceLine(g, o, edgePoints(-e - 2, e + 2, e + 2, e + 2, 11));
    fenceLine(g, o, edgePoints(e + 2, -e - 2, e + 2, e + 2, 11));
    const p = P(o, e + 2, e + 2, 6);
    flagStatic(g, p[0], p[1], c);
  }

  const BUILDINGS = {
    town_center: { size: 3, body: townCenter, frame: { u0: -38, u1: 38, v0: -38, v1: 30, h: 34 }, flag: [-36, -36, 76] },
    town_hall: { size: 3, body: townHall, frame: { u0: -40, u1: 40, v0: -34, v1: 30, h: 26 }, flag: [0, -6, 74] },
    house: { size: 2, body: house, frame: { u0: -22, u1: 22, v0: -18, v1: 18, h: 20 } },
    farm: { size: 3, body: farm, frame: { u0: -44, u1: 44, v0: -44, v1: 44, h: 0 }, ownConstruction: true },
    barracks: { size: 3, body: barracks, frame: { u0: -42, u1: 42, v0: -42, v1: -2, h: 24 } },
    archery_range: { size: 3, body: archeryRange, frame: { u0: -42, u1: 42, v0: -42, v1: -14, h: 20 } },
    stable: { size: 3, body: stable, frame: { u0: -44, u1: 44, v0: -42, v1: 6, h: 20 } },
    tower: { size: 1, body: tower, frame: { u0: -12, u1: 12, v0: -12, v1: 12, h: 50 }, flag: [0, 0, 55] },
  };

  function foundation(g, o, f) {
    const m = 3;
    groundQuad(g, o, f.u0 - m, f.u1 + m, f.v0 - m, f.v1 + m, 'rgba(176,146,100,0.85)', '#6e5434');
    for (const [u, v] of [[f.u0 - m, f.v0 - m], [f.u1 + m, f.v0 - m], [f.u1 + m, f.v1 + m], [f.u0 - m, f.v1 + m]]) {
      post(g, o, u, v, 0, 5, FRESH_WOOD, 1.2);
    }
  }

  function scaffoldPoles(g, o, pts, top) {
    for (const [u, v] of pts) post(g, o, u, v, 0, top, FRESH_WOOD, 1.2);
  }

  function construction(g, o, spec, progress, rnd) {
    const f = spec.frame;
    foundation(g, o, f);
    if (progress <= 0.001) return;
    const h = Math.max(2, f.h * progress);
    const top = h + 5;
    const um = (f.u0 + f.u1) / 2;
    const vm = (f.v0 + f.v1) / 2;
    scaffoldPoles(g, o, [[f.u0 - 2, f.v0 - 2], [um, f.v0 - 2], [f.u1 + 2, f.v0 - 2], [f.u0 - 2, vm]], top);
    const stoneH = Math.min(h, f.h * 0.3);
    stoneBox(g, o, B(f.u0, f.u1, f.v0, f.v1, 0, stoneH), STONE_DARK, rnd);
    if (h > stoneH + 0.5) plankBox(g, o, B(f.u0 + 1, f.u1 - 1, f.v0 + 1, f.v1 - 1, stoneH, h), FRESH_WOOD, rnd);
    const w = 3;
    poly(g, [P(o, f.u0 + w, f.v0 + w, h), P(o, f.u1 - w, f.v0 + w, h), P(o, f.u1 - w, f.v1 - w, h), P(o, f.u0 + w, f.v1 - w, h)], '#4e3e2c', '#3a2c1e', 0.8);
    if (progress > 0.75) {
      const rise = 10 * ((progress - 0.75) / 0.25);
      for (let u = f.u0 + 1; u <= f.u1 - 1; u += 8) {
        rail(g, o, [u, f.v0 + 1, h], [u, vm, h + rise], FRESH_WOOD, 0.9);
        rail(g, o, [u, f.v1 - 1, h], [u, vm, h + rise], FRESH_WOOD, 0.9);
      }
      rail(g, o, [f.u0 + 1, vm, h + rise], [f.u1 - 1, vm, h + rise], FRESH_WOOD, 1.1);
    }
    scaffoldPoles(g, o, [[f.u0 - 2, f.v1 + 2], [um, f.v1 + 2], [f.u1 + 2, f.v1 + 2], [f.u1 + 2, vm]], top);
    for (let z = 7; z < h; z += 8) {
      rail(g, o, [f.u0 - 2, f.v1 + 2, z], [f.u1 + 2, f.v1 + 2, z], FRESH_WOOD, 1.4);
      rail(g, o, [f.u1 + 2, f.v0 - 2, z], [f.u1 + 2, f.v1 + 2, z], FRESH_WOOD, 1.4);
    }
    for (let i = 0; i < 3; i++) {
      const a = P(o, f.u1 + 6, f.v1 + 4 - i * 2.5, 1.2 + (i % 2) * 2);
      const b = P(o, f.u1 + 6 - 10, f.v1 + 4 - i * 2.5 + 10, 1.2 + (i % 2) * 2);
      stroke2(g, a[0], a[1], b[0], b[1], '#8a6038', 2.2, '#3a2412');
    }
  }

  function damageSpots(spec) {
    const f = spec.frame;
    const h = Math.max(4, f.h);
    return [
      [lerp(f.u0, f.u1, 0.3), f.v1, h * 0.85],
      [lerp(f.u0, f.u1, 0.72), (f.v0 + f.v1) / 2, h + 6],
      [f.u1, lerp(f.v0, f.v1, 0.6), h * 0.6],
      [lerp(f.u0, f.u1, 0.5), f.v0, h + 2],
    ];
  }

  function sootStains(g, o, spec, level, rnd) {
    g.save();
    g.globalCompositeOperation = 'source-atop';
    const f = spec.frame;
    for (let i = 0; i < 4 + level * 4; i++) {
      const onLeft = rnd() < 0.5;
      const p = onLeft ? P(o, lerp(f.u0, f.u1, rnd()), f.v1, rnd() * (f.h + 10)) : P(o, f.u1, lerp(f.v0, f.v1, rnd()), rnd() * (f.h + 10));
      const r = 5 + rnd() * 9;
      const grad = g.createRadialGradient(p[0], p[1], 0, p[0], p[1], r);
      grad.addColorStop(0, 'rgba(24,14,8,0.7)');
      grad.addColorStop(1, 'rgba(24,14,8,0)');
      g.fillStyle = grad;
      g.fillRect(p[0] - r, p[1] - r, r * 2, r * 2);
    }
    g.restore();
  }

  function drawFire(ctx, x, y, t, seed, k) {
    for (let i = 0; i < 5; i++) {
      const life = (t * 0.55 + i / 5 + seed * 0.13) % 1;
      const px = x + Math.sin(life * 5 + seed + i) * 2 + life * 9 * k;
      const py = y - 6 * k - life * 30 * k;
      ctx.fillStyle = 'rgba(64,58,54,' + (0.42 * (1 - life)).toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(px, py, (2.5 + life * 6) * k, 0, TAU);
      ctx.fill();
    }
    const fl = 1 + 0.25 * Math.sin(t * 13 + seed * 3) + 0.12 * Math.sin(t * 29 + seed);
    const flame = (w, h, color) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(x - w * k, y);
      ctx.quadraticCurveTo(x - w * k, y - h * 0.5 * k, x + Math.sin(t * 9 + seed) * 1.2, y - h * k * fl);
      ctx.quadraticCurveTo(x + w * k, y - h * 0.5 * k, x + w * k, y);
      ctx.closePath();
      ctx.fill();
    };
    flame(3.6, 10, 'rgba(214,72,20,0.9)');
    flame(2.4, 7, 'rgba(255,160,40,0.95)');
    flame(1.2, 4, 'rgba(255,236,150,0.95)');
  }

  function drawBuilding(ctx, type, cx, cy, opts) {
    const spec = BUILDINGS[type];
    if (!spec) return;
    const op = opts || {};
    const size = op.size || spec.size;
    const k = size / spec.size;
    const color = op.color || '#8a8a8a';
    const progress = clamp01(op.progress == null ? 1 : op.progress);
    const hp = op.hpFrac == null ? 1 : op.hpFrac;
    const dmg = hp < 0.25 ? 2 : hp < 0.5 ? 1 : 0;
    const pb = progress >= 1 ? 20 : Math.min(19, Math.floor(progress * 20));
    const fb = type === 'farm' ? Math.round(clamp01(op.foodFrac == null ? 1 : op.foodFrac) * 10) : 0;
    const W = size * 64 + 90;
    const H = size * 32 + 170;
    const ax = Math.round(W / 2);
    const ay = H - size * 16 - 24;
    const key = 'B|' + type + '|' + size + '|' + color + '|' + pb + '|' + dmg + '|' + fb;
    const img = cached(key, W, H, (g) => {
      g.translate(ax, ay);
      g.scale(k, k);
      const o = { x: 0, y: 0 };
      const rnd = makeRng(hashStr(type) + 17);
      const c = playerPal(color);
      if (pb < 20 && !spec.ownConstruction) {
        construction(g, o, spec, pb / 20, rnd);
      } else {
        if (spec.frame.h > 0) castShadow(g, o, spec.frame);
        spec.body(g, o, c, rnd, fb / 10, pb / 20);
      }
      if (dmg) sootStains(g, o, spec, dmg, makeRng(hashStr(type) + 99));
    });
    ctx.drawImage(img, Math.round(cx) - ax, Math.round(cy) - ay);
    const t = op.time || 0;
    const o = { x: cx, y: cy };
    if (pb === 20 && spec.flag) {
      const p = P(o, spec.flag[0] * k, spec.flag[1] * k, spec.flag[2] * k);
      flagOnPole(ctx, p[0], p[1], 16, color, t, k);
    }
    if (dmg && spec.frame.h > 0) {
      const spots = damageSpots(spec);
      const n = dmg === 2 ? 4 : 2;
      for (let i = 0; i < n; i++) {
        const s = spots[i];
        const p = P(o, s[0] * k, s[1] * k, s[2] * k * (pb === 20 ? 1 : progress));
        drawFire(ctx, p[0], p[1], t, i + 1, Math.max(0.6, k));
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Units. Frames are cached per (type, color, anim, frame, mirror, carry).
  // Figures are drawn facing right with the feet at (0, 0).
  // ---------------------------------------------------------------------------

  const SKIN = '#e2b48c';
  const SKIN_LINE = '#8a5a3a';
  const HAIR = '#5b3a1e';
  const OUTLINE = '#2a1a0e';

  const ANIMS = {
    idle: { n: 4, rate: 0.6 },
    walk: { n: 8, rate: 1.7 },
    attack: { n: 8, rate: 1.1 },
    gather: { n: 8, rate: 1.1 },
    build: { n: 6, rate: 1.7 },
  };

  const HUMAN_FRAME = { w: 60, h: 60, ax: 30, ay: 50 };
  const RIDER_FRAME = { w: 90, h: 74, ax: 45, ay: 64 };

  const LOOKS = {
    villager: { legs: '#6b5236', scale: 0.87 },
    swordsman: { legs: '#55504a', scale: 1 },
    archer: { legs: '#4e4a32', scale: 1 },
    crossbowman: { legs: '#4a4038', scale: 1 },
  };

  function armEnd(sh, a, len) {
    return [sh[0] + Math.sin(a) * len, sh[1] + Math.cos(a) * len];
  }

  function swingAngle(p, rest, raised) {
    if (p < 0.55) return rest + (raised - rest) * easeInOut(p / 0.55);
    if (p < 0.7) return raised + (rest - 0.35 - raised) * ((p - 0.55) / 0.15);
    return rest - 0.35 + 0.35 * ((p - 0.7) / 0.3);
  }

  function humanPose(type, anim, p) {
    const s = Math.sin(p * TAU);
    const ps = { bob: 0, lean: 0, legF: 0.12, legB: -0.12, armF: 0.35, armB: -0.2, tool: 0, pull: 0, nocked: false, elev: 0.9, loaded: true, handB: null };
    const villagerWork = type === 'villager' && (anim === 'gather' || anim === 'build' || anim === 'attack');
    if (anim === 'walk') {
      ps.legF = 0.5 * s;
      ps.legB = -0.5 * s;
      ps.bob = -(1 - Math.abs(s)) * 1.0;
      ps.armF = 0.2 - 0.4 * s;
      ps.armB = -0.05 + 0.4 * s;
    } else if (anim === 'idle') {
      ps.bob = -0.4 * (s * 0.5 + 0.5);
    } else if (anim === 'attack' || villagerWork) {
      ps.legF = 0.32;
      ps.legB = -0.3;
    }
    const strike = p > 0.55 && p < 0.8;
    switch (type) {
      case 'swordsman':
        ps.armB = 0.9;
        if (anim === 'attack') {
          ps.armF = swingAngle(p, 0.5, 3.4);
          ps.tool = ps.armF + 0.45;
          ps.lean = strike ? 1.2 : 0;
        } else {
          ps.armF = 0.5 - (anim === 'walk' ? 0.2 * s : 0);
          ps.tool = ps.armF + 2.0;
        }
        break;
      case 'archer':
        if (anim === 'attack') {
          ps.armF = 1.5;
          ps.pull = p < 0.5 ? easeInOut(p / 0.5) : p < 0.65 ? 1 : 0;
          ps.nocked = p < 0.65;
        } else {
          ps.armF = 0.35 - (anim === 'walk' ? 0.2 * s : 0);
        }
        break;
      case 'crossbowman':
        if (anim === 'attack') {
          if (p < 0.3) {
            ps.armF = 1.38;
            ps.armB = 1.2;
            ps.elev = 0;
          } else if (p < 0.42) {
            ps.armF = 1.5;
            ps.armB = 1.3;
            ps.elev = 0.22;
            ps.loaded = false;
            ps.lean = -0.8;
          } else {
            const q = (p - 0.42) / 0.58;
            ps.armF = 0.85;
            ps.armB = 0.5 + 0.5 * Math.sin(q * Math.PI);
            ps.elev = -1.0;
            ps.loaded = q > 0.8;
          }
        } else {
          ps.armF = 0.55 - (anim === 'walk' ? 0.12 * s : 0);
          ps.armB = 0.35;
          ps.elev = 0.9;
        }
        break;
      case 'villager':
        if (villagerWork) {
          ps.armF = anim === 'build' ? swingAngle(p, 0.8, 2.4) : swingAngle(p, 0.6, 2.9);
          ps.armB = ps.armF - 0.3;
          ps.tool = ps.armF + 0.6;
          ps.lean = strike ? 1 : 0;
        } else {
          ps.tool = ps.armF + 2.4;
        }
        break;
    }
    return ps;
  }

  function drawLeg(g, x, y, a, color) {
    const foot = armEnd([x, y], a, 11.6);
    stroke2(g, x, y, foot[0], foot[1], color, 2.6, OUTLINE);
    line(g, foot[0] - 0.6, foot[1] - 0.6, foot[0] + 1.9, foot[1] - 0.6, '#3a2414', 2.3);
  }

  function drawArm(g, sh, hand, color) {
    stroke2(g, sh[0], sh[1], hand[0], hand[1], color, 2.3, OUTLINE);
    ellipse(g, hand[0], hand[1], 1.3, 1.3, SKIN, SKIN_LINE, 0.6);
  }

  function torsoShape(hx, hipY, sx, shY, skirt) {
    return [
      [hx - 3.6 - skirt, hipY + 2.6],
      [hx + 3.8 + skirt, hipY + 2.6],
      [sx + 3.2, shY + 0.8],
      [sx + 1.6, shY - 0.9],
      [sx - 2, shY - 0.9],
      [sx - 3.3, shY + 0.8],
    ];
  }

  function drawTorso(g, type, c, hx, hipY, sx, shY) {
    if (type === 'swordsman') {
      poly(g, torsoShape(hx, hipY, sx, shY, 0.6), '#8d949c', OUTLINE, 1);
      poly(g, [[hx - 2.4, hipY + 3.2], [hx + 2.8, hipY + 3.2], [sx + 2.2, shY + 0.2], [sx - 2.2, shY + 0.2]], c.base, c.line, 0.8);
      line(g, sx, shY + 2, hx + 0.2, hipY + 2, c.light, 0.9);
    } else {
      poly(g, torsoShape(hx, hipY, sx, shY, 0.6), c.base, OUTLINE, 1);
      if (type === 'crossbowman') {
        for (const dx of [-1.6, 0.4, 2.2]) line(g, sx + dx, shY + 1, hx + dx * 1.15, hipY + 2.2, c.dark, 0.6);
      }
      poly(g, [[hx - 4.2, hipY + 2.6], [hx + 4.4, hipY + 2.6], [hx + 3.4, hipY - 0.6], [hx - 3.2, hipY - 0.6]], 'rgba(0,0,0,0.16)');
    }
    line(g, hx - 3.4, hipY - 0.6, hx + 3.6, hipY - 0.6, type === 'villager' ? '#c8a868' : '#4a2e18', 1.2);
  }

  function halfDome(g, x, y, rx, ry, fill, stroke) {
    g.beginPath();
    g.ellipse(x, y, rx, ry, 0, Math.PI, TAU);
    g.closePath();
    g.fillStyle = fill;
    g.fill();
    g.strokeStyle = stroke;
    g.lineWidth = 0.9;
    g.stroke();
  }

  function drawHead(g, type, c, x, y) {
    line(g, x - 0.6, y + 2.5, x - 0.6, y + 4, SKIN, 2);
    if (type === 'archer') {
      ellipse(g, x - 0.6, y - 0.3, 4.4, 4.3, '#3f5a2c', '#1e2a14', 0.9);
      poly(g, [[x - 3.6, y - 2.2], [x - 7.2, y + 2.2], [x - 3, y + 1.6]], '#3f5a2c', '#1e2a14', 0.8);
      ellipse(g, x + 1.3, y + 0.5, 2.4, 2.8, SKIN, SKIN_LINE, 0.6);
    } else {
      ellipse(g, x, y, 3.5, 3.6, SKIN, SKIN_LINE, 0.8);
    }
    g.fillStyle = '#2a1a10';
    g.fillRect(Math.round(x + 1.6), Math.round(y - 1), 1, 1);
    switch (type) {
      case 'villager':
        halfDome(g, x - 0.4, y - 0.6, 3.9, 3.4, HAIR, '#2e1c0e');
        ellipse(g, x - 2.6, y + 0.6, 1.5, 2.4, HAIR);
        break;
      case 'swordsman':
      case 'rider':
        halfDome(g, x, y - 0.4, 4.1, 4.2, STEEL, STEEL_DARK);
        line(g, x - 4.2, y - 0.3, x + 4.2, y - 0.3, STEEL_DARK, 1.1);
        line(g, x + 3.1, y - 0.3, x + 3.1, y + 2.3, STEEL_DARK, 1.1);
        ellipse(g, x - 1.2, y - 2.8, 1.1, 0.7, '#eef2f6');
        if (type === 'rider') {
          g.beginPath();
          g.moveTo(x - 0.5, y - 4.4);
          g.quadraticCurveTo(x - 3, y - 8, x - 7, y - 5.5);
          g.quadraticCurveTo(x - 3.5, y - 6, x - 1.5, y - 3.4);
          g.fillStyle = c.base;
          g.fill();
          g.strokeStyle = c.line;
          g.lineWidth = 0.7;
          g.stroke();
        }
        break;
      case 'crossbowman':
        ellipse(g, x, y - 1.6, 6.2, 1.5, STEEL, STEEL_DARK, 0.9);
        halfDome(g, x, y - 1.8, 3.6, 3.5, '#9aa2aa', STEEL_DARK);
        ellipse(g, x - 1, y - 3.6, 1, 0.6, '#eef2f6');
        break;
    }
  }

  function drawShield(g, c, x, y) {
    g.beginPath();
    g.moveTo(x - 3.6, y - 5);
    g.quadraticCurveTo(x, y - 6.2, x + 3.6, y - 5);
    g.quadraticCurveTo(x + 3.8, y + 1.5, x, y + 6);
    g.quadraticCurveTo(x - 3.8, y + 1.5, x - 3.6, y - 5);
    g.fillStyle = c.base;
    g.fill();
    g.strokeStyle = OUTLINE;
    g.lineWidth = 1;
    g.stroke();
    line(g, x, y - 4.6, x, y + 4.4, c.light, 1.2);
    line(g, x - 2.6, y - 1.6, x + 2.6, y - 1.6, c.light, 1.2);
    ellipse(g, x, y - 1.6, 1, 1, STEEL, STEEL_DARK, 0.5);
  }

  function dirVec(a) {
    return [Math.sin(a), Math.cos(a)];
  }

  function handle(g, h, d, len) {
    const e = [h[0] + d[0] * len, h[1] + d[1] * len];
    stroke2(g, h[0] - d[0] * 2, h[1] - d[1] * 2, e[0], e[1], WOOD, 1.3, OUTLINE);
    return e;
  }

  const TOOLS = {
    axe(g, h, a) {
      const d = dirVec(a);
      const n = [d[1], -d[0]];
      const e = handle(g, h, d, 9);
      poly(g, [
        [e[0] + d[0] * 0.8, e[1] + d[1] * 0.8],
        [e[0] - d[0] * 2.8, e[1] - d[1] * 2.8],
        [e[0] - d[0] * 3.8 - n[0] * 3.4, e[1] - d[1] * 3.8 - n[1] * 3.4],
        [e[0] + d[0] * 1.8 - n[0] * 3.6, e[1] + d[1] * 1.8 - n[1] * 3.6],
      ], STEEL, STEEL_DARK, 0.8);
    },
    pick(g, h, a) {
      const d = dirVec(a);
      const n = [d[1], -d[0]];
      const e = handle(g, h, d, 9);
      g.beginPath();
      g.moveTo(e[0] + n[0] * 4.5 - d[0] * 1.5, e[1] + n[1] * 4.5 - d[1] * 1.5);
      g.quadraticCurveTo(e[0] + d[0] * 1.2, e[1] + d[1] * 1.2, e[0] - n[0] * 4.5 - d[0] * 1.5, e[1] - n[1] * 4.5 - d[1] * 1.5);
      g.strokeStyle = STEEL_DARK;
      g.lineWidth = 2.4;
      g.stroke();
      g.strokeStyle = STEEL;
      g.lineWidth = 1.2;
      g.stroke();
    },
    hammer(g, h, a) {
      const d = dirVec(a);
      const n = [d[1], -d[0]];
      const e = handle(g, h, d, 7.5);
      stroke2(g, e[0] + n[0] * 2.4, e[1] + n[1] * 2.4, e[0] - n[0] * 2.4, e[1] - n[1] * 2.4, '#7a7e84', 2.6, OUTLINE);
    },
    sickle(g, h, a) {
      const d = dirVec(a);
      const n = [d[1], -d[0]];
      const e = handle(g, h, d, 4);
      g.beginPath();
      g.moveTo(e[0], e[1]);
      g.quadraticCurveTo(e[0] + d[0] * 6 + n[0], e[1] + d[1] * 6 + n[1], e[0] + d[0] * 1.5 - n[0] * 4.5, e[1] + d[1] * 1.5 - n[1] * 4.5);
      g.strokeStyle = STEEL_DARK;
      g.lineWidth = 2.2;
      g.stroke();
      g.strokeStyle = STEEL;
      g.lineWidth = 1.1;
      g.stroke();
    },
  };

  function villagerTool(anim, carry) {
    if (anim === 'build') return 'hammer';
    if (carry === 'gold' || carry === 'stone') return 'pick';
    if (carry === 'food') return 'sickle';
    if (anim === 'gather' || anim === 'attack' || carry === 'wood') return 'axe';
    return null;
  }

  function drawSword(g, h, a) {
    const d = dirVec(a);
    const n = [d[1], -d[0]];
    stroke2(g, h[0] + d[0] * 1.5, h[1] + d[1] * 1.5, h[0] + d[0] * 12, h[1] + d[1] * 12, '#dde2e8', 1.5, '#3a3a40');
    line(g, h[0] + d[0] * 1.6 + n[0] * 2.4, h[1] + d[1] * 1.6 + n[1] * 2.4, h[0] + d[0] * 1.6 - n[0] * 2.4, h[1] + d[1] * 1.6 - n[1] * 2.4, '#b08a3a', 1.4);
    ellipse(g, h[0] - d[0] * 1.6, h[1] - d[1] * 1.6, 0.9, 0.9, '#b08a3a');
  }

  function drawBow(g, h, pullPt, nocked) {
    const t = [h[0] - 1.5, h[1] - 11];
    const b = [h[0] - 1.5, h[1] + 11];
    const s = pullPt || [h[0] - 1.5, h[1]];
    g.beginPath();
    g.moveTo(t[0], t[1]);
    g.lineTo(s[0], s[1]);
    g.lineTo(b[0], b[1]);
    g.strokeStyle = '#ece4cc';
    g.lineWidth = 0.6;
    g.stroke();
    g.beginPath();
    g.moveTo(t[0], t[1]);
    g.quadraticCurveTo(h[0] + 6.5, h[1], b[0], b[1]);
    g.strokeStyle = OUTLINE;
    g.lineWidth = 2.6;
    g.stroke();
    g.strokeStyle = '#9a6a34';
    g.lineWidth = 1.5;
    g.stroke();
    if (nocked) {
      line(g, s[0], s[1], h[0] + 5, s[1], '#6a4a2a', 0.9);
      poly(g, [[h[0] + 5, s[1] - 1.2], [h[0] + 7.5, s[1]], [h[0] + 5, s[1] + 1.2]], STEEL, STEEL_DARK, 0.4);
      line(g, s[0], s[1], s[0] - 1.5, s[1], '#f0ece0', 1.4);
    }
  }

  function drawCrossbow(g, h, elev, loaded) {
    g.save();
    g.translate(h[0], h[1]);
    g.rotate(-elev);
    poly(g, [[-7, -0.8], [5, -0.9], [5, 0.9], [-6, 1.2], [-7.5, 2.2]], WOOD, OUTLINE, 0.8);
    g.beginPath();
    g.moveTo(3.5, -4.8);
    g.quadraticCurveTo(7.5, 0, 3.5, 4.8);
    g.strokeStyle = OUTLINE;
    g.lineWidth = 2.2;
    g.stroke();
    g.strokeStyle = STEEL_DARK;
    g.lineWidth = 1.2;
    g.stroke();
    const sx = loaded ? -1.5 : 3;
    g.beginPath();
    g.moveTo(3.5, -4.8);
    g.lineTo(sx, 0);
    g.lineTo(3.5, 4.8);
    g.strokeStyle = '#ece4cc';
    g.lineWidth = 0.6;
    g.stroke();
    if (loaded) line(g, -1, -0.9, 6, -0.9, '#3a2a1a', 1.1);
    g.restore();
  }

  function drawLoad(g, carry, x, y) {
    switch (carry) {
      case 'wood':
        for (let i = 0; i < 3; i++) {
          const oy = y - 1 + i * 2.2;
          stroke2(g, x - 4, oy + 1.5, x + 4, oy - 1.5, '#7a5230', 2, OUTLINE);
          ellipse(g, x - 4, oy + 1.5, 1, 1.2, '#d8b47e');
        }
        break;
      case 'food':
        poly(g, [[x - 4, y - 2], [x + 3.5, y - 2], [x + 2.5, y + 5], [x - 3, y + 5]], '#b08850', '#5a3a1a', 0.9);
        line(g, x - 3.5, y + 1, x + 3, y + 1, '#8a6436', 0.7);
        for (const [dx, dy] of [[-2.5, -2.5], [-0.5, -3.2], [1.6, -2.6], [0.4, -1.8]]) ellipse(g, x + dx, y + dy, 1.3, 1.3, '#c8283a', '#5a1018', 0.5);
        break;
      case 'gold':
        ellipse(g, x, y + 1.5, 4, 4, '#8a6a40', '#3a2614', 0.9);
        nugget(g, x - 1, y - 2, 1.6);
        nugget(g, x + 1.6, y - 1.4, 1.3);
        break;
      case 'stone':
        poly(g, [[x - 4, y - 1], [x - 1, y - 3.5], [x + 4, y - 2], [x + 4, y + 3.5], [x - 3.5, y + 4]], '#9a978f', '#3e3a34', 0.9);
        poly(g, [[x - 4, y - 1], [x - 1, y - 3.5], [x + 4, y - 2], [x + 1, y]], '#c4c0b6');
        break;
    }
  }

  function drawQuiver(g, x, y) {
    poly(g, [[x - 2.6, y - 1.5], [x, y - 2.6], [x + 2.4, y + 6.5], [x - 0.2, y + 7.6]], '#6a4424', OUTLINE, 0.8);
    for (const dx of [-1.6, -0.2, 1]) line(g, x + dx, y - 1.8, x + dx - 1.2, y - 4.5, '#f0ece0', 1.1);
  }

  function drawHuman(g, type, c, anim, p, carry) {
    const look = LOOKS[type];
    const ps = humanPose(type, anim, p);
    const hipY = -12 + ps.bob;
    const shY = -21 + ps.bob;
    const hx = ps.lean * 0.4;
    const sx = ps.lean;
    const sleeve = type === 'swordsman' ? '#8d949c' : c.dark;
    const shF = [sx + 0.8, shY + 1];
    const shB = [sx - 1.2, shY + 1.2];
    const handF = armEnd(shF, ps.armF, 8.5);
    let handB = armEnd(shB, ps.armB, 8.5);
    let pullPt = null;
    if (type === 'archer' && anim === 'attack') {
      pullPt = [lerp(handF[0] - 1.5, sx - 1.5, ps.pull), handF[1]];
      handB = pullPt;
    }
    if (type === 'villager' && ps.tool && anim !== 'idle' && anim !== 'walk') {
      const d = dirVec(ps.tool);
      handB = [handF[0] - d[0] * 2.5, handF[1] - d[1] * 2.5];
    }
    if (type === 'crossbowman') {
      const d = [Math.cos(ps.elev), -Math.sin(ps.elev)];
      handB = [handF[0] - d[0] * 5.5, handF[1] - d[1] * 5.5 + 0.5];
    }

    drawLeg(g, hx - 0.6, hipY, ps.legB, shade(look.legs, -0.25));
    drawArm(g, shB, handB, shade(sleeve, -0.22));
    if (type === 'archer') drawQuiver(g, sx - 3.5, shY + 1);
    if (type === 'villager' && carry) drawLoad(g, carry, sx - 4.6, shY + 3);
    drawLeg(g, hx + 0.6, hipY, ps.legF, look.legs);
    drawTorso(g, type, c, hx, hipY, sx, shY);
    drawHead(g, type, c, sx + 0.8, shY - 4.4);
    if (type === 'swordsman') drawShield(g, c, sx + 3.8, shY + 7.5);

    if (type === 'swordsman') drawSword(g, handF, ps.tool);
    else if (type === 'archer') drawBow(g, handF, pullPt, ps.nocked);
    else if (type === 'crossbowman') drawCrossbow(g, handF, ps.elev, ps.loaded);
    else if (type === 'villager') {
      const tool = villagerTool(anim, carry);
      if (tool) TOOLS[tool](g, handF, ps.tool);
    }
    drawArm(g, shF, handF, sleeve);
  }

  function horseLeg(g, x, y, a, color) {
    const knee = armEnd([x, y], a, 7.5);
    const hoof = armEnd(knee, a * 0.3, 7.5);
    stroke2(g, x, y, knee[0], knee[1], color, 2.5, OUTLINE);
    stroke2(g, knee[0], knee[1], hoof[0], hoof[1], color, 2, OUTLINE);
    line(g, hoof[0] - 0.4, hoof[1] - 1.2, hoof[0] + 0.8, hoof[1] - 0.2, '#22160c', 2.2);
  }

  function drawRider(g, c, anim, p) {
    const s = Math.sin(p * TAU);
    let bob = 0;
    let leg = 0.12;
    let lanceA = 2.8;
    let thrust = 0;
    let headDip = 0;
    let tail = 0;
    if (anim === 'walk') {
      leg = 0.6 * s;
      bob = -Math.abs(Math.cos(p * TAU)) * 1.2;
      tail = s;
      lanceA = 2.65;
    } else if (anim === 'attack') {
      lanceA = 1.62;
      thrust = Math.max(0, Math.sin(p * TAU)) * 5;
      leg = 0.25;
    } else {
      headDip = Math.max(0, s) * 1.2;
      tail = s * 0.5;
    }
    const horse = '#7b4a28';
    const far = shade(horse, -0.32);
    const by = -17.5 + bob;

    horseLeg(g, 8.5, by + 3, -leg, far);
    horseLeg(g, -8, by + 3, leg, far);
    g.beginPath();
    g.moveTo(-11, by - 3);
    g.quadraticCurveTo(-16 + tail, by - 1, -14 + tail * 1.5, by + 10);
    g.strokeStyle = OUTLINE;
    g.lineWidth = 3.4;
    g.stroke();
    g.strokeStyle = '#3a2212';
    g.lineWidth = 2.4;
    g.stroke();
    ellipse(g, 0, by, 12, 6.2, horse, OUTLINE, 1);
    ellipse(g, 0, by + 3.2, 10, 2.6, 'rgba(0,0,0,0.16)');
    ellipse(g, -2.5, by - 3.6, 7, 1.5, 'rgba(255,230,190,0.22)');
    horseLeg(g, 9.5, by + 3, leg, horse);
    horseLeg(g, -7, by + 3, -leg, horse);
    poly(g, [[7, by - 2], [11.5, by - 11], [15.5, by - 11.5], [13.5, by + 1]], horse, OUTLINE, 1);
    line(g, 7.6, by - 4, 12.4, by - 12.2, '#2e1a0c', 2.2);
    g.save();
    g.translate(14, by - 12 + headDip);
    poly(g, [[-1.5, -1.5], [2, -2.6], [8.2, 1.5], [8.4, 3.4], [6.2, 4.1], [0.8, 2.6]], horse, OUTLINE, 1);
    poly(g, [[0, -1.8], [1, -5], [2.4, -2.2]], horse, OUTLINE, 0.8);
    g.fillStyle = '#140c06';
    g.fillRect(2.6, -0.8, 1, 1);
    line(g, 6.5, 3.6, 4.5, 0.6, '#4a2c16', 0.7);
    g.restore();

    poly(g, [[-7.5, by - 6], [5, by - 6], [6.2, by + 3], [-8.5, by + 3]], c.base, c.line, 0.9);
    line(g, -8.3, by + 2.2, 6, by + 2.2, c.light, 1);

    const hip = [-1.5, by - 6];
    const sh = [-0.8, by - 15];
    stroke2(g, hip[0], hip[1], 3.5, by - 1.5, '#55504a', 2.6, OUTLINE);
    stroke2(g, 3.5, by - 1.5, 2.8, by + 4.5, '#55504a', 2.3, OUTLINE);
    line(g, 2.4, by + 4.4, 4.8, by + 4.4, '#3a2414', 2.2);
    poly(g, [[-4.6, by - 4.5], [1.6, by - 4.5], [2.4, by - 14.2], [0.6, by - 15.9], [-2.4, by - 15.9], [-3.8, by - 14.2]], c.base, OUTLINE, 1);
    line(g, -4.2, by - 6.5, 1.8, by - 6.5, '#4a2e18', 1.1);
    drawHead(g, 'rider', c, 0, by - 19.6);

    const hand = anim === 'attack' ? [4 + thrust, by - 10.5] : [4, by - 9.5];
    const d = dirVec(lanceA);
    const a = [hand[0] - d[0] * 8, hand[1] - d[1] * 8];
    const tip = [hand[0] + d[0] * 25, hand[1] + d[1] * 25];
    stroke2(g, a[0], a[1], tip[0], tip[1], '#a07040', 1.5, OUTLINE);
    const n = [d[1], -d[0]];
    poly(g, [[tip[0] + n[0] * 1.3, tip[1] + n[1] * 1.3], [tip[0] + d[0] * 4, tip[1] + d[1] * 4], [tip[0] - n[0] * 1.3, tip[1] - n[1] * 1.3]], STEEL, STEEL_DARK, 0.5);
    const pb = [tip[0] - d[0] * 2, tip[1] - d[1] * 2];
    const side = d[0] < 0.5 ? -1 : 1;
    poly(g, [pb, [pb[0] - d[0] * 5, pb[1] - d[1] * 5], [pb[0] - d[0] * 2 + n[0] * 4 * side, pb[1] - d[1] * 2 + n[1] * 4 * side]], c.base, c.line, 0.6);
    drawArm(g, [sh[0] + 0.8, sh[1] + 1], hand, c.dark);
  }

  function unitFrameIndex(anim, t) {
    const a = ANIMS[anim];
    const ph = ((t || 0) * a.rate) % 1;
    return Math.floor((ph < 0 ? ph + 1 : ph) * a.n) % a.n;
  }

  function unitFrame(type, color, anim, frame, mirror, carry) {
    const rider = type === 'rider';
    const F = rider ? RIDER_FRAME : HUMAN_FRAME;
    const key = 'U|' + type + '|' + color + '|' + anim + '|' + frame + '|' + (mirror ? 1 : 0) + '|' + (carry || '');
    return cached(key, F.w, F.h, (g) => {
      g.translate(F.ax, F.ay);
      if (mirror) g.scale(-1, 1);
      const c = playerPal(color);
      const p = frame / ANIMS[anim].n;
      if (rider) {
        drawRider(g, c, anim, p);
      } else {
        const sc = LOOKS[type].scale;
        g.scale(sc, sc);
        drawHuman(g, type, c, anim, p, carry);
      }
    });
  }

  function normalizeUnit(type, anim) {
    const t = type === 'rider' || LOOKS[type] ? type : 'villager';
    let a = ANIMS[anim] ? anim : 'idle';
    if (t !== 'villager' && (a === 'gather' || a === 'build')) a = 'idle';
    return [t, a];
  }

  function drawUnit(ctx, type, cx, cy, color, opts) {
    const op = opts || {};
    const [t, anim] = normalizeUnit(type, op.anim);
    const mirror = Math.cos(op.dir || 0) < -0.01;
    const carry = t === 'villager' && op.carry ? op.carry : null;
    const frame = unitFrameIndex(anim, op.t);
    const img = unitFrame(t, color || '#888888', anim, frame, mirror, carry);
    const F = t === 'rider' ? RIDER_FRAME : HUMAN_FRAME;
    if (t === 'rider') groundShadow(ctx, cx + 1.5, cy - 0.5, 15, 4.5, 0.3);
    else groundShadow(ctx, cx + 1, cy - 0.5, 7, 2.8, 0.3);
    ctx.drawImage(img, Math.round(cx) - F.ax, Math.round(cy) - F.ay);
  }

  // Humans are laid down sideways (head to the left); a horse lies on its flank, i.e. its side view flattened onto the ground.
  function corpseSprite(type, color) {
    const rider = type === 'rider';
    const F = rider ? RIDER_FRAME : HUMAN_FRAME;
    const cw = rider ? F.w : F.h;
    const ch = rider ? Math.ceil(F.h * 0.5) + 8 : Math.ceil(F.w * 0.7) + 8;
    return cached('C|' + type + '|' + color, cw, ch, (g) => {
      const src = unitFrame(type, color, 'idle', 0, false, null);
      ellipse(g, cw / 2 - 2, ch / 2 + 1, rider ? 16 : 9, rider ? 6 : 3.5, 'rgba(110,20,14,0.45)');
      g.save();
      g.translate(cw / 2, ch / 2);
      if (rider) {
        g.scale(1, -0.5);
        g.drawImage(src, -F.ax, -F.ay + 20);
      } else {
        g.scale(1, 0.7);
        g.rotate(-Math.PI / 2);
        g.drawImage(src, -F.ax, -F.ay + 14);
      }
      g.restore();
      g.globalCompositeOperation = 'source-atop';
      g.fillStyle = 'rgba(40,24,12,0.3)';
      g.fillRect(0, 0, cw, ch);
    });
  }

  function drawCorpse(ctx, type, cx, cy, color, age) {
    if (!(age < 6)) return;
    const [t] = normalizeUnit(type, 'idle');
    const img = corpseSprite(t, color || '#888888');
    const prev = ctx.globalAlpha;
    ctx.globalAlpha = prev * (age < 3 ? 1 : (6 - age) / 3);
    ctx.drawImage(img, Math.round(cx - img.width / 2), Math.round(cy - img.height / 2 - 2));
    ctx.globalAlpha = prev;
  }

  // ---------------------------------------------------------------------------
  // Projectiles and rally flag (drawn live, they are cheap)
  // ---------------------------------------------------------------------------

  function drawProjectile(ctx, kind, x1, y1, x2, y2, frac) {
    const f = clamp01(frac);
    const dx = x2 - x1;
    const dy = y2 - y1;
    const bolt = kind === 'bolt';
    const h = Math.min(bolt ? 25 : 70, Math.hypot(dx, dy) * (bolt ? 0.1 : 0.28));
    const x = x1 + dx * f;
    const y = y1 + dy * f - h * 4 * f * (1 - f);
    const ang = Math.atan2(dy - h * 4 * (1 - 2 * f), dx);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(ang);
    if (bolt) {
      line(ctx, -5, 0, 3, 0, '#2a1c10', 2.2);
      line(ctx, -5, 0, 3, 0, '#6a5034', 1.2);
      poly(ctx, [[3, -1.8], [6.5, 0], [3, 1.8]], '#8a9098', '#2a2a30', 0.6);
      poly(ctx, [[-5, 0], [-6.5, -1.8], [-3.5, 0], [-6.5, 1.8]], '#d8d0b8');
    } else {
      line(ctx, -9, 0, 3, 0, '#2a1c10', 1.8);
      line(ctx, -9, 0, 3, 0, '#9a7044', 0.9);
      poly(ctx, [[3, -1.5], [6.5, 0], [3, 1.5]], '#b8bec6', '#2a2a30', 0.6);
      poly(ctx, [[-9, 0], [-11.5, -2.2], [-7, 0]], '#f0ece0');
      poly(ctx, [[-9, 0], [-11.5, 2.2], [-7, 0]], '#c83a2a');
    }
    ctx.restore();
  }

  function drawFlag(ctx, cx, cy, color, t) {
    ellipse(ctx, cx + 1.5, cy, 5, 2.2, 'rgba(24,14,4,0.3)');
    ellipse(ctx, cx, cy - 0.5, 3.4, 1.8, '#8a8274', '#4a4438', 0.8);
    flagOnPole(ctx, cx, cy - 1, 26, color || '#888888', t || 0, 1);
  }

  // ---------------------------------------------------------------------------

  let initialized = false;

  function init() {
    if (initialized || typeof document === 'undefined') return;
    initialized = true;
    for (const terrain of ['grass', 'dirt', 'sand']) for (let v = 0; v < 16; v++) atlasSlot(terrain, v, 0);
    for (let v = 0; v < WATER_VARIANTS; v++) for (let f = 0; f < WATER_FRAMES; f++) atlasSlot('water', v, f);
  }

  AOS.Sprites = {
    TILE_W: TILE_W,
    TILE_H: TILE_H,
    init: init,
    drawTerrain: drawTerrain,
    drawTerrainEdge: drawTerrainEdge,
    drawNode: drawNode,
    drawBuilding: drawBuilding,
    drawUnit: drawUnit,
    drawCorpse: drawCorpse,
    drawProjectile: drawProjectile,
    drawFlag: drawFlag,
    minimapColors: {
      grass: '#729a3c',
      dirt: '#99744a',
      sand: '#d8c08a',
      water: '#2d6f8e',
      tree: '#2f5a2a',
      gold: '#e8c040',
      stone: '#a09c94',
      berries: '#b04a6a',
    },
  };
})();
