/* Age of SQL 2 - draws the pre-rendered sprites (assets/sprites, index in sprite-atlas.js).
 * Isometric 2:1, tile 64x32. All draw functions take a ground anchor (cx, cy) in game pixels.
 * Sheets hold 2 pixels per game pixel; the player colour is multiplied in through the *_team masks.
 */
(function () {
  'use strict';

  const AOS = (window.AOS = window.AOS || {});
  const ATLAS = AOS.SpriteAtlas;
  const TILE_W = 64;
  const TILE_H = 32;
  const TAU = Math.PI * 2;
  const RES = 2;

  const SCRIPT_URL = new URL(document.currentScript.src, document.baseURI);
  const ASSETS = new URL('../../assets/sprites/', SCRIPT_URL).href;

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(w));
    c.height = Math.max(1, Math.ceil(h));
    return c;
  }

  // Map with a size limit that drops the entries unused for longest.
  class LruCache {
    constructor(limit) {
      this.limit = limit;
      this.map = new Map();
    }

    get(key, make) {
      let v = this.map.get(key);
      if (v !== undefined) this.map.delete(key);
      else v = make();
      this.map.set(key, v);
      if (this.map.size > this.limit) this.map.delete(this.map.keys().next().value);
      return v;
    }
  }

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
  // Sheets: loading, half-size copies for zoomed-out views, player colours
  // ---------------------------------------------------------------------------

  const images = new Map(); // name -> { full, half }, only once decoded
  let drawScale = 1;

  function halved(img) {
    const c = makeCanvas(img.width / 2, img.height / 2);
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, c.width, c.height);
    return c;
  }

  async function load(name) {
    const img = new Image();
    img.src = ASSETS + name + '.webp' + SCRIPT_URL.search;
    try {
      await img.decode();
      // Browsers may drop and redo the decoding of plain images between frames; a bitmap stays decoded.
      images.set(name, { full: await createImageBitmap(img), half: null });
    } catch (e) {
      console.error('Sprite sheet failed to load: ' + name, e);
    }
  }

  // Screen pixels per game pixel of the coming draws; picks the resolution that does not shimmer.
  function setScale(scale) {
    drawScale = scale;
  }

  function sheet(name) {
    const s = images.get(name);
    if (!s) return null;
    if (drawScale > 0.8) return { img: s.full, res: RES };
    s.half = s.half || halved(s.full);
    return { img: s.half, res: RES / 2 };
  }

  // Building cells take up to 1 MB each, unit cells about 50 KB.
  const tintedBuildings = new LruCache(120);
  const tintedUnits = new LruCache(1800);

  // Copy of one sheet cell with the player colour multiplied into the masked pixels; null while loading.
  function tintedCell(cache, name, x, y, w, h, color) {
    const base = sheet(name);
    const mask = sheet(name + '_team');
    if (!base || !mask) return null;
    const r = base.res;
    return cache.get(name + '|' + x + '|' + y + '|' + color + '|' + r, () => {
      const c = makeCanvas(w * r, h * r);
      const g = c.getContext('2d');
      const cut = (img) => g.drawImage(img, x * r, y * r, w * r, h * r, 0, 0, w * r, h * r);
      cut(mask.img);
      g.globalCompositeOperation = 'source-in';
      g.fillStyle = shade(color, 0.12);
      g.fillRect(0, 0, c.width, c.height);
      const cloth = makeCanvas(c.width, c.height);
      cloth.getContext('2d').drawImage(c, 0, 0);
      g.globalCompositeOperation = 'copy';
      cut(base.img);
      g.globalCompositeOperation = 'multiply';
      g.drawImage(cloth, 0, 0);
      g.globalCompositeOperation = 'destination-in';
      cut(base.img);
      return c;
    });
  }

  function drawFrame(ctx, sheetName, frameName, cx, cy, color, k) {
    const entry = ATLAS.sheets[sheetName];
    const [x, y, w, h, ax, ay] = entry.frames[frameName];
    const s = k || 1;
    const dx = Math.round(cx) - ax * s, dy = Math.round(cy) - ay * s;
    if (entry.team && color) {
      const cell = tintedCell(tintedBuildings, sheetName, x, y, w, h, color);
      if (cell) ctx.drawImage(cell, dx, dy, w * s, h * s);
      return;
    }
    const sh = sheet(sheetName);
    if (sh) ctx.drawImage(sh.img, x * sh.res, y * sh.res, w * sh.res, h * sh.res, dx, dy, w * s, h * s);
  }

  // ---------------------------------------------------------------------------
  // Terrain: square ground textures of 16 x 16 tiles, warped into isometric tile atlases
  // ---------------------------------------------------------------------------

  // Order = layering: each terrain spreads over the edges of the ones before it.
  const TERRAINS = ['water', 'sand', 'dirt', 'grass'];
  const PERIOD = 16;
  const TILE_CW = 68;
  const TILE_CH = 36;
  const TILE_OX = 34;
  const TILE_OY = 18;
  const WATER_PERIOD = 8;
  const WATER_COLS = 4;
  const WATER_FRAMES = 12;
  const WATER_FPS = 4;
  const SURF_FRAMES = 12;
  const SURF_FPS = 3;

  // Neighbours in the order of the bits used by drawTerrainEdge.
  const NEIGHBOURS = [[0, -1], [1, 0], [0, 1], [-1, 0], [-1, -1], [1, -1], [1, 1], [-1, 1]];

  // Identifies a tile inside the repeating ground texture.
  const terrainSlot = (x, y) => (((y % PERIOD) + PERIOD) % PERIOD) * PERIOD + (((x % PERIOD) + PERIOD) % PERIOD);

  // Tiles overlap their neighbours a little so no seams show. Edge tiles overlap more than
  // ground tiles: they have to cover the soft rims of the ground below them.
  const GROUND_OVERLAP = 1;
  const EDGE_OVERLAP = 2;

  function diamondPath(g, overlap) {
    const rx = TILE_W / 2 + overlap, ry = TILE_H / 2 + overlap;
    g.beginPath();
    g.moveTo(TILE_OX, TILE_OY - ry);
    g.lineTo(TILE_OX + rx, TILE_OY);
    g.lineTo(TILE_OX, TILE_OY + ry);
    g.lineTo(TILE_OX - rx, TILE_OY);
    g.closePath();
  }

  // Draws one tile of a ground texture at (0, 0) of g, at `res` pixels per game pixel.
  function warpTile(g, src, slot, res, ox, oy, overlap) {
    const n = src.size / src.period; // texture pixels per tile
    const tx = (slot % PERIOD) % src.period, ty = Math.floor(slot / PERIOD) % src.period;
    g.save();
    g.setTransform(res, 0, 0, res, ox, oy);
    diamondPath(g, overlap);
    g.clip();
    g.transform(TILE_W / 2 / n, TILE_H / 2 / n, -TILE_W / 2 / n, TILE_H / 2 / n, TILE_OX, TILE_OY - TILE_H / 2);
    g.drawImage(src.img, tx * n, ty * n, n + 2 * src.pad, n + 2 * src.pad, -src.pad, -src.pad, n + 2 * src.pad, n + 2 * src.pad);
    g.restore();
  }

  const terrainSources = new Map();

  // One ground texture with a wrapped border, so that a tile and its overlap are a single seamless draw.
  function terrainSource(terrain, frame) {
    const key = terrain + '|' + frame;
    let src = terrainSources.get(key);
    if (src) return src;
    const s = images.get('terrain/' + terrain);
    if (!s) return null;
    const water = terrain === 'water';
    const size = water ? s.full.width / WATER_COLS : s.full.width;
    const period = water ? WATER_PERIOD : PERIOD;
    const pad = Math.ceil((size / period) * 0.15);
    const img = makeCanvas(size + 2 * pad, size + 2 * pad);
    const g = img.getContext('2d');
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        g.drawImage(s.full, water ? (frame % WATER_COLS) * size : 0, water ? Math.floor(frame / WATER_COLS) * size : 0, size, size, pad + i * size, pad + j * size, size, size);
      }
    }
    src = { img, size, pad, period };
    terrainSources.set(key, src);
    return src;
  }

  const terrainAtlases = new Map();

  function terrainAtlas(terrain, frame, res) {
    const key = terrain + '|' + frame + '|' + res;
    let a = terrainAtlases.get(key);
    if (!a) {
      const src = terrainSource(terrain, frame);
      if (!src) return null;
      const n = src.period;
      a = makeCanvas(n * TILE_CW * res, n * TILE_CH * res);
      const g = a.getContext('2d');
      g.imageSmoothingQuality = 'high';
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) warpTile(g, src, y * PERIOD + x, res, x * TILE_CW * res, y * TILE_CH * res, GROUND_OVERLAP);
      }
      terrainAtlases.set(key, a);
    }
    return a;
  }

  function drawTerrain(ctx, terrain, cx, cy, slot, time) {
    const res = drawScale > 0.8 ? RES : 1;
    const water = terrain === 'water';
    const n = water ? WATER_PERIOD : PERIOD;
    const put = (frame) => {
      const a = terrainAtlas(terrain, frame, res);
      if (!a) return;
      ctx.drawImage(a, ((slot % PERIOD) % n) * TILE_CW * res, (Math.floor(slot / PERIOD) % n) * TILE_CH * res, TILE_CW * res, TILE_CH * res,
        Math.round(cx) - TILE_OX, Math.round(cy) - TILE_OY, TILE_CW, TILE_CH);
    };
    if (!water) return put(0);
    // Blending two frames keeps the waves moving smoothly between them.
    const f = (time || 0) * WATER_FPS;
    const prev = ctx.globalAlpha;
    put(Math.floor(f) % WATER_FRAMES);
    ctx.globalAlpha = prev * (f % 1);
    put((Math.floor(f) + 1) % WATER_FRAMES);
    ctx.globalAlpha = prev;
  }

  const edgeTiles = new LruCache(3000);

  // Periodic wobble in -1..1 that keeps the edge line continuous from tile to tile.
  function wobble(x, y) {
    const k = TAU / PERIOD;
    return (Math.sin(k * (5 * x + 3 * y)) + Math.sin(k * (-4 * x + 9 * y) + 1.3) + Math.sin(k * (17 * x + 11 * y) + 2.1) * 0.7 + Math.sin(k * (-23 * x + 29 * y) + 0.4) * 0.5) / 3.2;
  }

  // Fills a tile-sized canvas; paint(rgba, i, dist, wave) sets pixel i, which is `dist` tiles away from
  // the neighbours marked in `bits`; `wave` is the wobble of the edge line there.
  // Translucent layers get a faint rim: a full overlap would show as light seams, none as dark ones when zoomed.
  function paintEdge(bits, slot, overlap, paint, translucent) {
    const c = makeCanvas(TILE_CW, TILE_CH);
    const g = c.getContext('2d');
    const img = g.createImageData(TILE_CW, TILE_CH);
    const ox = slot % PERIOD, oy = Math.floor(slot / PERIOD);
    const near = NEIGHBOURS.filter((_, i) => bits & (1 << i));
    const o = overlap / TILE_W;
    for (let py = 0; py < TILE_CH; py++) {
      for (let px = 0; px < TILE_CW; px++) {
        const a = (px + 0.5 - TILE_OX) / TILE_W, b = (py + 0.5 - TILE_OY) / TILE_H;
        const u = b + a + 0.5, v = b - a + 0.5;
        if (u < -o || v < -o || u >= 1 + o || v >= 1 + o) continue;
        const x = clamp01(u), y = clamp01(v);
        let dist = 9;
        for (const [nx, ny] of near) {
          const dx = nx < 0 ? x : nx > 0 ? 1 - x : 0;
          const dy = ny < 0 ? y : ny > 0 ? 1 - y : 0;
          dist = Math.min(dist, Math.hypot(dx, dy));
        }
        const i = (py * TILE_CW + px) * 4;
        paint(img.data, i, dist, wobble(ox + x, oy + y), ox + x, oy + y);
        if (translucent && (u < 0 || v < 0 || u >= 1 || v >= 1)) img.data[i + 3] *= 0.35;
      }
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  const EDGE_REACH = 0.24;
  const edgeLine = (wave) => EDGE_REACH + 0.13 * wave;

  // Shallow water over the sandy bottom, fading out one tile from the shore.
  const shallows = (bits, slot) => paintEdge(bits, slot, 1.5, (d, i, dist, wave) => {
    const t = clamp01((dist - edgeLine(wave)) / (0.98 - edgeLine(wave)));
    d[i] = 132 - 84 * t;
    d[i + 1] = 146 - 26 * t;
    d[i + 2] = 116 + 4 * t;
    d[i + 3] = 225 * (1 - t) ** 1.25;
  }, true);

  // Foam line that laps at the shore, plus a fainter one rolling in behind it.
  const surf = (bits, slot, frame) => paintEdge(bits, slot, 1.5, (d, i, dist, wave, x, y) => {
    const k = TAU / PERIOD;
    const phase = (frame / SURF_FRAMES) * TAU + 2 * Math.sin(k * (2 * x - 3 * y)) + 1.5 * Math.sin(k * (4 * x + 2 * y) + 1);
    const holes = 0.62 + 0.38 * Math.sin(k * (37 * x + 21 * y) + 3 * wave) * Math.sin(k * (-19 * x + 41 * y) + 1.1);
    const shore = dist - edgeLine(wave) - 0.035 - 0.025 * Math.sin(phase);
    const roll = (((phase / TAU) % 1) + 1) % 1;
    const wash = dist - edgeLine(wave) - 0.40 + 0.32 * roll;
    const band = (v, w) => clamp01(1 - Math.abs(v) / w);
    d[i] = 214;
    d[i + 1] = 222;
    d[i + 2] = 208;
    d[i + 3] = 255 * holes * Math.max(0.62 * band(shore, 0.045), 0.30 * band(wash, 0.04) * Math.sin(roll * Math.PI));
  }, true);

  // Lets a terrain spill over from the neighbours marked in `bits` (see NEIGHBOURS).
  // Draw all edges after all ground tiles, otherwise the next tile cuts a dark seam into them.
  function drawTerrainEdge(ctx, terrain, over, bits, slot, cx, cy, time) {
    const src = terrainSource(over, 0);
    if (!src) return;
    const x = Math.round(cx) - TILE_OX, y = Math.round(cy) - TILE_OY;
    const shore = terrain === 'water';
    const key = bits + '|' + slot;
    if (shore) {
      ctx.drawImage(edgeTiles.get('shallows|' + key, () => shallows(bits, slot)), x, y);
      // Tiles change frames at different moments; building a whole coast at once would make the game stutter.
      const frame = Math.floor((time || 0) * SURF_FPS + ((slot * 0.618) % 1)) % SURF_FRAMES;
      ctx.drawImage(edgeTiles.get('surf|' + frame + '|' + key, () => surf(bits, slot, frame)), x, y);
    }
    ctx.drawImage(edgeTiles.get(terrain + '|' + over + '|' + key, () => {
      const c = makeCanvas(TILE_CW, TILE_CH);
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      warpTile(g, src, slot, 1, 0, 0, EDGE_OVERLAP);
      if (shore) { // wet ground along the waterline
        g.globalCompositeOperation = 'source-atop';
        g.drawImage(paintEdge(bits, slot, EDGE_OVERLAP * 2, (d, i, dist, wave) => {
          d[i] = 38;
          d[i + 1] = 32;
          d[i + 2] = 22;
          d[i + 3] = 120 * clamp01(1 - (edgeLine(wave) - dist) / 0.12);
        }), 0, 0);
      }
      g.globalCompositeOperation = 'destination-in';
      g.drawImage(paintEdge(bits, slot, EDGE_OVERLAP * 2, (d, i, dist, wave) => {
        d[i + 3] = 255 * clamp01((edgeLine(wave) - dist) / 0.1 + 0.5);
      }), 0, 0);
      return c;
    }), x, y);
  }

  // Edges of tile (x, y) as [terrain, bits] pairs in drawing order; at(x, y) returns a terrain name or null.
  function terrainEdges(at, x, y) {
    const rank = TERRAINS.indexOf(at(x, y));
    const near = NEIGHBOURS.map(([dx, dy]) => TERRAINS.indexOf(at(x + dx, y + dy)));
    const edges = [];
    for (let r = rank + 1; r < TERRAINS.length; r++) {
      const bits = near.reduce((acc, n, i) => (n === r ? acc | (1 << i) : acc), 0);
      if (bits) edges.push([TERRAINS[r], bits]);
    }
    return edges;
  }

  // ---------------------------------------------------------------------------
  // Resource nodes and rubble
  // ---------------------------------------------------------------------------

  const NODES = 'nodes/nodes';

  function drawNode(ctx, kind, cx, cy, opts) {
    const o = opts || {};
    const variant = (o.variant | 0) & 255;
    const frac = clamp01(o.amountFrac == null ? 1 : o.amountFrac);
    if (kind === 'tree') {
      const v = variant % 16;
      if (frac < 1) drawFrame(ctx, NODES, 'stump' + Math.min(2, Math.floor(frac * 3)), cx, cy);
      else drawFrame(ctx, NODES, v % 3 === 2 ? 'broadleaf' + (Math.floor(v / 3) % 4) : 'conifer' + (v % 6), cx, cy);
    } else if (kind === 'gold' || kind === 'stone') {
      drawFrame(ctx, NODES, kind + (variant % 3) + '_' + clamp(Math.ceil(frac * 4) - 1, 0, 3), cx, cy);
      if (kind === 'gold' && frac > 0) drawSparkle(ctx, cx, cy, variant, o.time || 0);
    } else if (kind === 'berries') {
      drawFrame(ctx, NODES, 'berries' + (variant % 2) + '_' + Math.ceil(frac * 3), cx, cy);
    }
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

  // What a destroyed building leaves on its footprint; centre anchor like drawBuilding.
  function drawRubble(ctx, type, size, cx, cy) {
    drawFrame(ctx, NODES, type === 'farm' ? 'ashes' : 'heap' + clamp(size, 1, 3), cx, cy);
  }

  // ---------------------------------------------------------------------------
  // Buildings
  // ---------------------------------------------------------------------------

  let puffs = null;

  // Soft round particles; the gradient is drawn once and then scaled.
  function puff(ctx, kind, x, y, r, alpha) {
    if (!puffs) {
      const make = (inner, outer) => {
        const c = makeCanvas(64, 64);
        const g = c.getContext('2d');
        const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
        grad.addColorStop(0, inner);
        grad.addColorStop(0.45, outer.replace('A', '0.55'));
        grad.addColorStop(1, outer.replace('A', '0'));
        g.fillStyle = grad;
        g.fillRect(0, 0, 64, 64);
        return c;
      };
      puffs = {
        smoke: make('rgba(30,27,25,0.75)', 'rgba(34,31,29,A)'),
        flame: make('rgba(255,214,120,1)', 'rgba(255,104,20,A)'),
        glow: make('rgba(255,130,40,0.5)', 'rgba(255,90,20,A)'),
      };
    }
    ctx.globalAlpha = alpha;
    ctx.drawImage(puffs[kind], x - r, y - r, r * 2, r * 2);
  }

  function drawFire(ctx, x, y, t, seed, k) {
    ctx.save();
    const base = ctx.globalAlpha;
    for (let i = 0; i < 7; i++) {
      const life = (t * 0.28 + i / 7 + seed * 0.13) % 1;
      puff(ctx, 'smoke', x + Math.sin(life * 4 + seed + i) * 2.5 + life * 20 * k, y - 6 * k - life * 52 * k,
        (4 + life * 13) * k, base * 0.6 * Math.min(1, life * 5) * (1 - life));
    }
    ctx.globalCompositeOperation = 'lighter';
    puff(ctx, 'glow', x, y - 4 * k, 15 * k, base * (0.45 + 0.12 * Math.sin(t * 11 + seed)));
    for (let i = 0; i < 8; i++) {
      const life = (t * 1.5 + i / 8 + seed * 0.37) % 1;
      puff(ctx, 'flame', x + Math.sin(i * 2.4 + seed * 3 + t * 2) * 3.4 * k * (1 - life * 0.6), y - life * 15 * k,
        (4.6 - life * 3.4) * k, base * 0.85 * (1 - life * life));
    }
    ctx.restore();
  }

  const DAMAGE_STAGES = ['ok', 'hurt', 'ruin'];

  function drawBuilding(ctx, type, cx, cy, opts) {
    const info = ATLAS.buildings[type];
    if (!info) return;
    const op = opts || {};
    const own = AOS.Data ? AOS.Data.BUILDING_TYPES[type].size : op.size;
    const k = (op.size || own) / own;
    const color = op.color || '#8a8a8a';
    const progress = clamp01(op.progress == null ? 1 : op.progress);
    // A site starts with 1 hp and gains hp with its progress: only a lag behind the progress is damage.
    const hp = (op.hpFrac == null ? 1 : op.hpFrac) / Math.max(progress, 0.02);
    const damage = progress < 0.1 ? 0 : hp < 0.25 ? 2 : hp < 0.5 ? 1 : 0;
    const t = op.time || 0;
    let stage;
    if (type === 'farm') stage = Math.round(clamp01(op.foodFrac == null ? 1 : op.foodFrac) * progress * 4) + '-' + damage;
    else stage = progress < 1 ? 'build' + Math.floor(progress * 4) : DAMAGE_STAGES[damage];
    drawFrame(ctx, 'buildings/' + type, type + '_' + stage, cx, cy, color, k);
    if (progress >= 1 && info.flag && damage < 2) flagOnPole(ctx, cx + info.flag[0] * k, cy + info.flag[1] * k, 16, color, t, k);
    if (!damage) return;
    for (const [i, f] of info.fires.slice(0, damage * 2).entries()) {
      drawFire(ctx, cx + f[0] * k, cy + f[1] * k * progress, t, i + 1, Math.max(0.6, k));
    }
  }

  // Height of a finished building above its centre, in game pixels.
  const buildingTop = (type) => (ATLAS.buildings[type] ? ATLAS.buildings[type].top : 40);

  // ---------------------------------------------------------------------------
  // Units: one sheet per animation, rows = 8 screen directions clockwise from the right
  // ---------------------------------------------------------------------------

  const ANIM_RATE = { idle: 0.6, walk: 1.7, attack: 1.1, gather: 1.1, build: 1.7 };
  const UNIT_TYPES = ['villager', 'swordsman', 'archer', 'crossbowman', 'rider'];
  const CORPSES = 'corpses';

  function unitSheet(type, anim, carry) {
    if (type !== 'villager') return type + '_' + (anim === 'walk' || anim === 'attack' ? anim : 'idle');
    if (anim === 'gather') return 'villager_gather_' + (carry === 'food' || carry === 'wood' ? carry : 'stone');
    if ((anim === 'walk' || anim === 'idle') && carry) return 'villager_' + anim + '_' + carry;
    return 'villager_' + (ANIM_RATE[anim] ? anim : 'idle');
  }

  function drawUnitCell(ctx, name, col, row, cx, cy, color) {
    const u = ATLAS.units[name];
    const cell = tintedCell(tintedUnits, 'units/' + name, col * u.w, row * u.h, u.w, u.h, color || '#888888');
    if (cell) ctx.drawImage(cell, Math.round(cx) - u.ax, Math.round(cy) - u.ay, u.w, u.h);
  }

  function drawUnit(ctx, type, cx, cy, color, opts) {
    const op = opts || {};
    const kind = UNIT_TYPES.includes(type) ? type : 'villager';
    const name = unitSheet(kind, op.anim || 'idle', op.carry);
    const u = ATLAS.units[name];
    const phase = ((op.t || 0) * (ANIM_RATE[op.anim] || ANIM_RATE.idle)) % 1;
    const row = ((Math.round((op.dir || 0) / (TAU / 8)) % 8) + 8) % 8;
    drawUnitCell(ctx, name, Math.floor((phase < 0 ? phase + 1 : phase) * u.cols) % u.cols, row, cx, cy, color);
  }

  function drawCorpse(ctx, type, cx, cy, color, age) {
    if (!(age < 6)) return;
    const prev = ctx.globalAlpha;
    ctx.globalAlpha = prev * (age < 3 ? 1 : (6 - age) / 3);
    ellipse(ctx, cx, cy, type === 'rider' ? 18 : 10, type === 'rider' ? 8 : 4.5, 'rgba(74,12,8,0.5)');
    drawUnitCell(ctx, CORPSES, Math.max(0, UNIT_TYPES.indexOf(type)), 0, cx, cy, color);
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
    const h = Math.min(bolt ? 10 : 34, Math.hypot(dx, dy) * (bolt ? 0.04 : 0.15));
    const x = x1 + dx * f;
    const y = y1 + dy * f - h * 4 * f * (1 - f);
    const ang = Math.atan2(dy - h * 4 * (1 - 2 * f), dx);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(ang);
    if (bolt) {
      line(ctx, -3.5, 0, 2, 0, '#2a1c10', 1.7);
      line(ctx, -3.5, 0, 2, 0, '#7a5c3a', 0.8);
      poly(ctx, [[2, -1.3], [4.5, 0], [2, 1.3]], '#a8aeb6', '#2a2a30', 0.4);
      poly(ctx, [[-3.2, 0], [-4.8, -1.4], [-2, 0], [-4.8, 1.4]], '#e4dcc4');
    } else {
      line(ctx, -5.5, 0, 2.5, 0, '#2a1c10', 1.4);
      line(ctx, -5.5, 0, 2.5, 0, '#a87c4c', 0.7);
      poly(ctx, [[2.5, -1.2], [5, 0], [2.5, 1.2]], '#c4cad2', '#2a2a30', 0.4);
      poly(ctx, [[-5, 0], [-7, -1.6], [-3.6, 0]], '#f0ece0');
      poly(ctx, [[-5, 0], [-7, 1.6], [-3.6, 0]], '#c83a2a');
    }
    ctx.restore();
  }

  function drawFlag(ctx, cx, cy, color, t) {
    ellipse(ctx, cx + 1.5, cy, 5, 2.2, 'rgba(24,14,4,0.3)');
    ellipse(ctx, cx, cy - 0.5, 3.4, 1.8, '#8a8274', '#4a4438', 0.8);
    flagOnPole(ctx, cx, cy - 1, 26, color || '#888888', t || 0, 1);
  }

  // ---------------------------------------------------------------------------

  let ready = null;

  // Starts loading all sheets; until a sheet has arrived its sprites are skipped.
  function init() {
    if (ready) return ready;
    const names = TERRAINS.map((t) => 'terrain/' + t);
    for (const [name, s] of Object.entries(ATLAS.sheets)) names.push(name, ...(s.team ? [name + '_team'] : []));
    for (const name of Object.keys(ATLAS.units)) names.push('units/' + name, 'units/' + name + '_team');
    ready = Promise.all(names.map(load));
    return ready;
  }

  AOS.Sprites = {
    TILE_W,
    TILE_H,
    init,
    setScale,
    terrainSlot,
    terrainEdges,
    drawTerrain,
    drawTerrainEdge,
    drawNode,
    drawRubble,
    drawBuilding,
    buildingTop,
    drawUnit,
    drawCorpse,
    drawProjectile,
    drawFlag,
    minimapColors: {
      grass: '#5c6e32',
      dirt: '#70543a',
      sand: '#b09e74',
      water: '#1e3a42',
      tree: '#26381f',
      gold: '#e8c040',
      stone: '#a09c94',
      berries: '#b04a6a',
    },
  };
})();
