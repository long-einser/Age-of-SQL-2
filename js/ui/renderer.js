// Draws the isometric world, fog of war, effects and the minimap. Holds the UI-side copy of the world.
(function (root) {
  const AOS = (root.AOS = root.AOS || {});
  const D = AOS.Data;
  const HALF_W = 32, HALF_H = 16;

  function toScreen(x, y) {
    return { x: (x - y) * HALF_W, y: (x + y) * HALF_H };
  }

  function toWorld(sx, sy) {
    const a = sx / HALF_W, b = sy / HALF_H;
    return { x: (a + b) / 2, y: (b - a) / 2 };
  }

  const RUBBLE_MS = 180000;
  const RUBBLE_FADE_MS = 10000;

  const overlaps = (a, b) => a.x < b.x + b.size && b.x < a.x + a.size && a.y < b.y + b.size && b.y < a.y + a.size;

  // Per tile: which neighbouring terrains spill over its edges.
  function computeEdges(terrain, n) {
    const at = (x, y) => (x < 0 || y < 0 || x >= n || y >= n ? null : D.TERRAIN[terrain[y * n + x]]);
    return Array.from({ length: n * n }, (_, i) => AOS.Sprites.terrainEdges(at, i % n, Math.floor(i / n)));
  }

  class Renderer {
    constructor(canvas, minimap) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.minimap = minimap;
      this.mctx = minimap.getContext('2d');
      this.cam = { x: 0, y: 0, zoom: 1 };
      this.hover = null;
      this.selectedId = null;
      this.showGrid = false;
      this.effects = [];
      this.world = null;
      this.lastMinimap = 0;
      AOS.Sprites.init();
      this.resize();
    }

    resize() {
      const dpr = window.devicePixelRatio || 1;
      const rect = this.canvas.getBoundingClientRect();
      this.width = rect.width;
      this.height = rect.height;
      this.canvas.width = Math.round(rect.width * dpr);
      this.canvas.height = Math.round(rect.height * dpr);
      this.dpr = dpr;
    }

    setWorld(init) {
      const nodes = new Map();
      for (const [id, type, x, y, amount, max, variant] of init.nodes) nodes.set(id, { id, type, x, y, amount, max, variant });
      this.world = {
        size: init.size,
        terrain: init.terrain,
        edges: computeEdges(init.terrain, init.size),
        nodes,
        units: new Map(),
        buildings: new Map(),
        ghosts: new Map(), // enemy buildings seen before, kept in the fog
        visible: new Uint8Array(init.size * init.size),
        explored: new Uint8Array(init.size * init.size),
        snapAt: performance.now(),
      };
      this.minimapBase = null;
      this.effects = [];
    }

    applySnapshot(snap) {
      const w = this.world;
      const now = performance.now();
      const units = new Map();
      for (const u of snap.units) {
        const old = w.units.get(u.id);
        u.px = old ? old.x : u.x;
        u.py = old ? old.y : u.y;
        units.set(u.id, u);
      }
      w.units = units;
      w.buildings = new Map(snap.buildings.map((b) => [b.id, b]));
      w.visible = snap.visible;
      w.explored = snap.explored;
      w.snapAt = now;
      for (const [id, amount] of snap.nodes) {
        const n = w.nodes.get(id);
        if (n) n.amount = amount;
      }
      for (const b of snap.buildings) if (!AOS.Player.isMe(b.owner)) w.ghosts.set(b.id, b);
      for (const [id, g] of w.ghosts) {
        if (w.buildings.has(id)) continue;
        if (this.footprintVisible(g)) w.ghosts.delete(id);
      }
      for (const e of snap.events) this.onEvent(e, now);
    }

    footprintVisible(b) {
      const w = this.world;
      for (let y = b.y; y < b.y + b.size; y++) for (let x = b.x; x < b.x + b.size; x++) if (w.visible[y * w.size + x]) return true;
      return false;
    }

    onEvent(e, now) {
      const w = this.world;
      if (e.type === 'nodeGone') w.nodes.delete(e.id);
      else if (e.type === 'destroyed') {
        w.ghosts.delete(e.id);
        const spot = { type: e.building, x: e.x, y: e.y, size: e.size };
        if (AOS.Player.isMe(e.owner) || this.footprintVisible(spot)) this.effects.push({ kind: 'rubble', spot, start: now, duration: RUBBLE_MS });
      }
      else if (e.type === 'shot') {
        if (this.isVisibleWorld(e.fromX, e.fromY) || this.isVisibleWorld(e.toX, e.toY)) {
          this.effects.push({ kind: 'shot', projectile: e.kind, from: [e.fromX, e.fromY], to: [e.toX, e.toY], start: now, duration: 450 });
        }
      } else if (e.type === 'died') {
        if (AOS.Player.isMe(e.owner) || this.isVisibleWorld(e.x, e.y)) {
          this.effects.push({ kind: 'corpse', unit: e.unit, owner: e.owner, x: e.x, y: e.y, start: now, duration: 6000 });
        }
      }
    }

    isVisibleWorld(x, y) {
      const w = this.world;
      const i = Math.floor(y) * w.size + Math.floor(x);
      return !!w.visible[i];
    }

    // ---------- camera ----------

    centerOn(x, y) {
      const p = toScreen(x, y);
      this.cam.x = p.x - this.width / 2 / this.cam.zoom;
      this.cam.y = p.y - this.height / 2 / this.cam.zoom;
      this.clampCamera();
    }

    pan(dx, dy) {
      this.cam.x += dx / this.cam.zoom;
      this.cam.y += dy / this.cam.zoom;
      this.clampCamera();
    }

    zoomAt(factor, mx, my) {
      const before = this.screenToWorldPx(mx, my);
      this.cam.zoom = Math.min(1.6, Math.max(0.45, this.cam.zoom * factor));
      const p = toScreen(before.x, before.y);
      this.cam.x = p.x - mx / this.cam.zoom;
      this.cam.y = p.y - my / this.cam.zoom;
      this.clampCamera();
    }

    clampCamera() {
      if (!this.world) return;
      const n = this.world.size;
      const vw = this.width / this.cam.zoom, vh = this.height / this.cam.zoom;
      this.cam.x = Math.min(n * HALF_W - vw / 2, Math.max(-n * HALF_W - vw / 2, this.cam.x));
      this.cam.y = Math.min(n * 2 * HALF_H - vh / 2, Math.max(-vh / 2, this.cam.y));
    }

    screenToWorldPx(mx, my) {
      return toWorld(mx / this.cam.zoom + this.cam.x, my / this.cam.zoom + this.cam.y);
    }

    worldToView(x, y) {
      const p = toScreen(x, y);
      return { x: (p.x - this.cam.x) * this.cam.zoom, y: (p.y - this.cam.y) * this.cam.zoom };
    }

    // ---------- picking ----------

    pick(mx, my) {
      const w = this.world;
      if (!w) return null;
      const pos = this.screenToWorldPx(mx, my);
      const tile = { x: Math.floor(pos.x), y: Math.floor(pos.y) };
      const inMap = tile.x >= 0 && tile.y >= 0 && tile.x < w.size && tile.y < w.size;
      const explored = inMap && w.explored[tile.y * w.size + tile.x];
      let best = null, bestD = 22;
      for (const u of w.units.values()) {
        const p = this.worldToView(u.drawX != null ? u.drawX : u.x, u.drawY != null ? u.drawY : u.y);
        const d = Math.hypot(p.x - mx, p.y - 8 * this.cam.zoom - my);
        if (d < bestD * this.cam.zoom) {
          bestD = d / this.cam.zoom;
          best = { kind: 'unit', entity: u };
        }
      }
      if (best) return Object.assign(best, { tile: inMap ? tile : null });
      if (!explored) return inMap ? { kind: 'tile', tile } : null;
      for (const b of [...w.buildings.values(), ...w.ghosts.values()]) {
        if (tile.x >= b.x && tile.x < b.x + b.size && tile.y >= b.y && tile.y < b.y + b.size) return { kind: 'building', entity: b, tile };
      }
      for (const n of w.nodes.values()) if (n.x === tile.x && n.y === tile.y) return { kind: 'node', entity: n, tile };
      return { kind: 'tile', tile };
    }

    // ---------- drawing ----------

    draw(now, snapInterval) {
      const w = this.world;
      if (!w) return;
      const ctx = this.ctx;
      const S = AOS.Sprites;
      const z = this.cam.zoom * this.dpr;
      const t = now / 1000;
      S.setScale(z);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = '#0b0a08';
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
      ctx.setTransform(z, 0, 0, z, -this.cam.x * z, -this.cam.y * z);
      ctx.imageSmoothingEnabled = true;

      const n = w.size;
      const range = this.visibleTileRange();
      const alpha = Math.min(1, (now - w.snapAt) / snapInterval);

      // Terrain, then the soft edges between terrains.
      const edges = [];
      for (let y = range.y0; y <= range.y1; y++) {
        for (let x = range.x0; x <= range.x1; x++) {
          const i = y * n + x;
          if (!w.explored[i]) continue;
          const p = toScreen(x + 0.5, y + 0.5);
          if (!this.onScreen(p.x, p.y, 40)) continue;
          const terrain = D.TERRAIN[w.terrain[i]];
          const slot = S.terrainSlot(x, y);
          S.drawTerrain(ctx, terrain, p.x, p.y, slot, t);
          for (const [over, bits] of w.edges[i]) edges.push([terrain, over, bits, slot, p.x, p.y]);
        }
      }
      for (const e of edges) S.drawTerrainEdge(ctx, ...e, t);
      if (this.showGrid) this.drawGrid(range);

      // Objects sorted back to front.
      const objects = [];
      for (const node of w.nodes.values()) {
        if (node.x < range.x0 || node.x > range.x1 || node.y < range.y0 || node.y > range.y1) continue;
        if (!w.explored[node.y * n + node.x]) continue;
        objects.push({ depth: node.x + node.y + 1, draw: () => this.drawNode(node, t) });
      }
      const drawnBuildings = new Set();
      for (const b of w.buildings.values()) {
        drawnBuildings.add(b.id);
        objects.push({ depth: b.x + b.y + b.size, draw: () => this.drawBuilding(b, t, false) });
      }
      for (const g of w.ghosts.values()) {
        if (!drawnBuildings.has(g.id)) objects.push({ depth: g.x + g.y + g.size, draw: () => this.drawBuilding(g, t, true) });
      }
      for (const u of w.units.values()) {
        u.drawX = u.px + (u.x - u.px) * alpha;
        u.drawY = u.py + (u.y - u.py) * alpha;
        objects.push({ depth: u.drawX + u.drawY, draw: () => this.drawUnit(u, t) });
      }
      this.effects = this.effects.filter((e) => now - e.start < e.duration);
      for (const e of this.effects) {
        if (e.kind === 'rubble') {
          const s = e.spot;
          if ([...w.buildings.values()].some((b) => overlaps(b, s))) continue;
          objects.push({
            depth: s.x + s.y,
            draw: () => {
              const p = toScreen(s.x + s.size / 2, s.y + s.size / 2);
              if (!this.onScreen(p.x, p.y, s.size * 64)) return;
              ctx.globalAlpha = Math.min(1, (e.duration - (now - e.start)) / RUBBLE_FADE_MS);
              S.drawRubble(ctx, s.type, s.size, p.x, p.y);
              ctx.globalAlpha = 1;
            },
          });
        }
        if (e.kind === 'corpse') {
          objects.push({
            depth: e.x + e.y - 0.1,
            draw: () => {
              const p = toScreen(e.x, e.y);
              S.drawCorpse(ctx, e.unit, p.x, p.y, D.PLAYER_COLORS[e.owner], (now - e.start) / 1000);
            },
          });
        }
      }
      objects.sort((a, b) => a.depth - b.depth);
      for (const o of objects) o.draw();

      // Projectiles fly above everything.
      for (const e of this.effects) {
        if (e.kind !== 'shot') continue;
        const a = toScreen(e.from[0], e.from[1]);
        const b = toScreen(e.to[0], e.to[1]);
        S.drawProjectile(ctx, e.projectile, a.x, a.y - this.launchHeight(e.from), b.x, b.y - 9, (now - e.start) / e.duration);
      }

      this.drawFog(range);
      this.drawOverlays();
    }

    // Buildings shoot from their battlements, units from the shoulder.
    launchHeight([x, y]) {
      for (const b of this.world.buildings.values()) {
        if (x > b.x && x < b.x + b.size && y > b.y && y < b.y + b.size) return AOS.Sprites.buildingTop(b.type) * 0.6;
      }
      return 13;
    }

    visibleTileRange() {
      const n = this.world.size;
      const corners = [
        this.screenToWorldPx(0, 0), this.screenToWorldPx(this.width, 0),
        this.screenToWorldPx(0, this.height), this.screenToWorldPx(this.width, this.height),
      ];
      const xs = corners.map((c) => c.x), ys = corners.map((c) => c.y);
      return {
        x0: Math.max(0, Math.floor(Math.min(...xs)) - 2),
        x1: Math.min(n - 1, Math.ceil(Math.max(...xs)) + 3),
        y0: Math.max(0, Math.floor(Math.min(...ys)) - 2),
        y1: Math.min(n - 1, Math.ceil(Math.max(...ys)) + 3),
      };
    }

    onScreen(sx, sy, margin) {
      const vw = this.width / this.cam.zoom, vh = this.height / this.cam.zoom;
      return sx > this.cam.x - margin && sx < this.cam.x + vw + margin && sy > this.cam.y - margin && sy < this.cam.y + vh + margin * 3;
    }

    drawNode(node, t) {
      const p = toScreen(node.x + 0.5, node.y + 0.5);
      if (!this.onScreen(p.x, p.y, 80)) return;
      const kind = { tree: 'tree', berries: 'berries', gold_mine: 'gold', stone_mine: 'stone' }[node.type];
      AOS.Sprites.drawNode(this.ctx, kind, p.x, p.y, { variant: node.variant, amountFrac: node.amount / node.max, time: t });
      if (this.selectedId === node.id) this.drawSelection(p.x, p.y, 1);
    }

    drawBuilding(b, t, ghost) {
      const c = toScreen(b.x + b.size / 2, b.y + b.size / 2);
      if (!this.onScreen(c.x, c.y, b.size * 64)) return;
      const ctx = this.ctx;
      if (ghost) ctx.globalAlpha = 0.6;
      AOS.Sprites.drawBuilding(ctx, b.type, c.x, c.y, {
        size: b.size, color: D.PLAYER_COLORS[b.owner], progress: b.progress, hpFrac: b.hp / b.maxHp, time: t,
        foodFrac: b.type === 'farm' ? b.food / D.BUILDING_TYPES.farm.food : 1,
      });
      ctx.globalAlpha = 1;
      if (this.selectedId === b.id) this.drawSelection(c.x, c.y, b.size);
      if (!ghost && (b.hp < b.maxHp * 0.999 || this.selectedId === b.id) && b.progress >= 1) {
        this.drawHpBar(c.x, c.y - AOS.Sprites.buildingTop(b.type) - 8, b.hp / b.maxHp, b.owner, 40);
      }
      if (b.progress < 1 && !ghost) this.drawProgressBar(c.x, c.y - b.size * 8 - 18, b.progress);
      if (b.rallyX != null && this.selectedId === b.id) {
        const r = toScreen(b.rallyX + 0.5, b.rallyY + 0.5);
        AOS.Sprites.drawFlag(ctx, r.x, r.y, D.PLAYER_COLORS[b.owner], t);
      }
    }

    drawUnit(u, t) {
      const p = toScreen(u.drawX, u.drawY);
      if (!this.onScreen(p.x, p.y, 60)) return;
      if (this.selectedId === u.id) this.drawSelection(p.x, p.y, 0.25);
      AOS.Sprites.drawUnit(this.ctx, u.type, p.x, p.y, D.PLAYER_COLORS[u.owner], {
        dir: u.dir, anim: u.anim, t: t + (u.id % 7) * 0.13, carry: u.carry,
      });
      if (u.hp < u.maxHp || this.selectedId === u.id) {
        const top = u.type === 'rider' ? 27 : 21;
        this.drawHpBar(p.x, p.y - top, u.hp / u.maxHp, u.owner, 22);
      }
    }

    drawSelection(cx, cy, size) {
      const ctx = this.ctx;
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 244, 190, 0.95)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(cx, cy, size * 30 + 4, size * 15 + 2, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    drawHpBar(cx, y, frac, owner, width) {
      const ctx = this.ctx;
      ctx.fillStyle = 'rgba(0,0,0,0.7)';
      ctx.fillRect(cx - width / 2 - 1, y - 1, width + 2, 5);
      ctx.fillStyle = AOS.Player.isAlly(owner) ? (frac > 0.5 ? '#3fd14a' : frac > 0.25 ? '#e3c13a' : '#e04030') : '#e04030';
      ctx.fillRect(cx - width / 2, y, Math.max(0, width * frac), 3);
    }

    drawProgressBar(cx, y, frac) {
      const ctx = this.ctx;
      ctx.fillStyle = 'rgba(0,0,0,0.7)';
      ctx.fillRect(cx - 21, y - 1, 42, 6);
      ctx.fillStyle = '#e8c45a';
      ctx.fillRect(cx - 20, y, 40 * frac, 4);
    }

    drawGrid(range) {
      const ctx = this.ctx;
      const w = this.world;
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 1 / this.cam.zoom;
      ctx.beginPath();
      for (let y = range.y0; y <= range.y1 + 1; y++) {
        const a = toScreen(range.x0, y), b = toScreen(range.x1 + 1, y);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      for (let x = range.x0; x <= range.x1 + 1; x++) {
        const a = toScreen(x, range.y0), b = toScreen(x, range.y1 + 1);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,250,220,0.75)';
      ctx.font = '9px Consolas, monospace';
      ctx.textAlign = 'center';
      for (let y = range.y0; y <= range.y1; y++) {
        for (let x = range.x0; x <= range.x1; x++) {
          if (x % 5 || y % 5 || !w.explored[y * w.size + x]) continue;
          const p = toScreen(x + 0.5, y + 0.5);
          ctx.fillText(x + ',' + y, p.x, p.y + 3);
        }
      }
      ctx.restore();
    }

    drawFog(range) {
      const ctx = this.ctx;
      const w = this.world;
      const n = w.size;
      const fog = new Path2D();
      const dark = new Path2D();
      for (let y = range.y0; y <= range.y1; y++) {
        for (let x = range.x0; x <= range.x1; x++) {
          const i = y * n + x;
          if (w.visible[i]) continue;
          const p = toScreen(x + 0.5, y + 0.5);
          const path = w.explored[i] ? fog : dark;
          path.moveTo(p.x, p.y - HALF_H - 0.5);
          path.lineTo(p.x + HALF_W + 0.5, p.y);
          path.lineTo(p.x, p.y + HALF_H + 0.5);
          path.lineTo(p.x - HALF_W - 0.5, p.y);
          path.closePath();
        }
      }
      ctx.fillStyle = 'rgba(8, 8, 14, 0.48)';
      ctx.fill(fog);
      ctx.fillStyle = '#0b0a08';
      ctx.fill(dark);
    }

    drawOverlays() {
      if (!this.hover) return;
      const ctx = this.ctx;
      const h = this.hover;
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 236, 160, 0.8)';
      ctx.lineWidth = 1.2 / this.cam.zoom;
      const s = h.size || 1;
      const a = toScreen(h.x, h.y), b = toScreen(h.x + s, h.y), c = toScreen(h.x + s, h.y + s), d = toScreen(h.x, h.y + s);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineTo(c.x, c.y);
      ctx.lineTo(d.x, d.y);
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
    }

    // ---------- minimap ----------

    drawMinimap(now) {
      const w = this.world;
      if (!w || now - this.lastMinimap < 250) return;
      this.lastMinimap = now;
      const n = w.size;
      const W = this.minimap.width, H = this.minimap.height;
      const sx = W / (2 * n), sy = H / (2 * n);
      const ctx = this.mctx;
      const colors = AOS.Sprites.minimapColors;
      if (!this.minimapBase) {
        this.minimapBase = document.createElement('canvas');
        this.minimapBase.width = W;
        this.minimapBase.height = H;
      }
      ctx.fillStyle = '#0b0a08';
      ctx.fillRect(0, 0, W, H);
      const tile = (x, y, color) => {
        ctx.fillStyle = color;
        ctx.fillRect((x - y + n - 1) * sx, (x + y) * sy, sx * 2 + 0.5, sy * 2 + 0.5);
      };
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const i = y * n + x;
          if (w.explored[i]) tile(x, y, colors[D.TERRAIN[w.terrain[i]]]);
        }
      }
      const nodeColor = { tree: colors.tree, berries: colors.berries, gold_mine: colors.gold, stone_mine: colors.stone };
      for (const node of w.nodes.values()) if (w.explored[node.y * n + node.x]) tile(node.x, node.y, nodeColor[node.type]);
      ctx.globalAlpha = 0.45;
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const i = y * n + x;
          if (w.explored[i] && !w.visible[i]) tile(x, y, '#000');
        }
      }
      ctx.globalAlpha = 1;
      for (const b of [...w.ghosts.values(), ...w.buildings.values()]) {
        for (let y = b.y; y < b.y + b.size; y++) for (let x = b.x; x < b.x + b.size; x++) tile(x, y, D.PLAYER_COLORS[b.owner]);
      }
      for (const u of w.units.values()) {
        ctx.fillStyle = AOS.Player.isMe(u.owner) ? '#8fc2ff' : AOS.Player.isAlly(u.owner) ? '#8fe08f' : AOS.Player.spectator ? D.PLAYER_COLORS[u.owner] : '#ff6a5a';
        ctx.fillRect((u.x - u.y + n - 1) * sx, (u.x + u.y) * sy, 3, 3);
      }
      // Camera frame.
      const corners = [[0, 0], [this.width, 0], [this.width, this.height], [0, this.height]].map(([mx, my]) => {
        const p = this.screenToWorldPx(mx, my);
        return [(p.x - p.y + n) * sx, (p.x + p.y) * sy];
      });
      ctx.strokeStyle = '#fff6d0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      corners.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.stroke();
    }

    minimapToWorld(mx, my) {
      const n = this.world.size;
      const W = this.minimap.width, H = this.minimap.height;
      const a = mx / (W / (2 * n)) - n, b = my / (H / (2 * n));
      return { x: (a + b) / 2, y: (b - a) / 2 };
    }
  }

  AOS.Renderer = Renderer;
  AOS.Iso = { toScreen, toWorld };
})(window);
