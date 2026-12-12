// Seeded random map generator. With 2 players the map is point-symmetric around its center so both start with equal chances;
// with more players the starts form a ring and every base gets the same resources at the same angles relative to the center.
(function (root) {
  const AOS = (root.AOS = root.AOS || {});
  const T = { grass: 0, dirt: 1, sand: 2, water: 3 };

  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function valueNoise(size, cell, rand) {
    const gw = Math.ceil(size / cell) + 2;
    const grid = new Float32Array(gw * gw);
    for (let i = 0; i < grid.length; i++) grid[i] = rand();
    const smooth = (t) => t * t * (3 - 2 * t);
    return function (x, y) {
      const gx = x / cell, gy = y / cell;
      const x0 = Math.floor(gx), y0 = Math.floor(gy);
      const fx = smooth(gx - x0), fy = smooth(gy - y0);
      const v = (ix, iy) => grid[iy * gw + ix];
      const top = v(x0, y0) * (1 - fx) + v(x0 + 1, y0) * fx;
      const bottom = v(x0, y0 + 1) * (1 - fx) + v(x0 + 1, y0 + 1) * fx;
      return top * (1 - fy) + bottom * fy;
    };
  }

  function generate(seed, size, playerCount) {
    const rand = rng(seed);
    const ring = (playerCount || 2) > 2;
    const n = size;
    const terrain = new Uint8Array(n * n);
    const nodeAt = new Array(n * n).fill(null);
    const idx = (x, y) => y * n + x;
    const inside = (x, y) => x >= 0 && y >= 0 && x < n && y < n;
    const mirror = (x, y) => [n - 1 - x, n - 1 - y];

    const lakeNoise = valueNoise(n, 11, rand);
    const forestNoise = valueNoise(n, 7, rand);
    const dirtNoise = valueNoise(n, 5, rand);

    const starts = ring ? ringStarts(n, playerCount, rand) : pairStarts(n, rand);

    // Terrain for the half x + y <= n - 1; the other half is mirrored afterwards.
    const forest = new Uint8Array(n * n);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (x + y > n - 1) continue;
        const edge = Math.min(x, y, n - 1 - x, n - 1 - y);
        let t = T.grass;
        if (lakeNoise(x, y) > 0.72 && edge > 2) t = T.water;
        else if (dirtNoise(x, y) > 0.68) t = T.dirt;
        terrain[idx(x, y)] = t;
        if (t !== T.water && (forestNoise(x, y) > 0.64 || (edge < 2 && rand() < 0.55))) forest[idx(x, y)] = 1;
      }
    }
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (x + y < n - 1 || (x + y === n - 1 && x <= y)) continue;
        const [mx, my] = mirror(x, y);
        terrain[idx(x, y)] = terrain[idx(mx, my)];
        forest[idx(x, y)] = forest[idx(mx, my)];
      }
    }
    // Sand shores.
    const shore = [];
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (terrain[idx(x, y)] === T.water) continue;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (inside(x + dx, y + dy) && terrain[idx(x + dx, y + dy)] === T.water) shore.push(idx(x, y));
          }
        }
      }
    }
    for (const i of shore) {
      terrain[i] = T.sand;
      forest[i] = 0;
    }

    // Clear the start areas (TC is 3x3 at start.x..start.x+2).
    for (const s of starts) {
      const cx = s.x + 1, cy = s.y + 1;
      for (let y = cy - 7; y <= cy + 7; y++) {
        for (let x = cx - 7; x <= cx + 7; x++) {
          if (!inside(x, y) || (x - cx) ** 2 + (y - cy) ** 2 > 49) continue;
          if (terrain[idx(x, y)] === T.water) terrain[idx(x, y)] = T.grass;
          forest[idx(x, y)] = 0;
        }
      }
    }

    for (let i = 1; i < starts.length; i++) ensureConnected(n, terrain, forest, starts[0], starts[i]);

    const free = (x, y) => inside(x, y) && terrain[idx(x, y)] !== T.water && !forest[idx(x, y)] && !nodeAt[idx(x, y)];
    const nodes = [];
    function addNode(type, x, y) {
      if (!free(x, y)) return false;
      const variant = Math.floor(rand() * 16);
      for (const [px, py] of ring ? [[x, y]] : [[x, y], mirror(x, y)]) {
        if (!free(px, py)) continue;
        nodeAt[idx(px, py)] = type;
        nodes.push({ type, x: px, y: py, variant });
      }
      return true;
    }

    // Starting resources: placed once for player 1 and mirrored, or (ring) placed for every base at the same relative angles.
    const bases = (ring ? starts : [starts[0]]).map((st) => ({ x: st.x + 1, y: st.y + 1 }));
    const offset = rand() * Math.PI * 2;
    const center = (n - 1) / 2;
    for (const tcCenter of bases) {
    const angle0 = ring ? Math.atan2(tcCenter.y - center, tcCenter.x - center) + offset : offset;
    function clusterAt(type, dist, angle, count) {
      const ax = Math.round(tcCenter.x + Math.cos(angle) * dist);
      const ay = Math.round(tcCenter.y + Math.sin(angle) * dist);
      let placed = 0;
      for (let r = 0; r <= 3 && placed < count; r++) {
        for (let dy = -r; dy <= r && placed < count; dy++) {
          for (let dx = -r; dx <= r && placed < count; dx++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
            if (addNode(type, ax + dx, ay + dy)) placed++;
          }
        }
      }
    }
    clusterAt('berries', 5, angle0, 6);
    clusterAt('gold_mine', 8, angle0 + 2.1, 5);
    clusterAt('stone_mine', 8, angle0 + 4.2, 4);
    clusterAt('gold_mine', 15, angle0 + 1.0, 4);
    // A guaranteed forest close to the base.
    const fa = angle0 + 3.2;
    const fx = Math.round(tcCenter.x + Math.cos(fa) * 9), fy = Math.round(tcCenter.y + Math.sin(fa) * 9);
    for (let y = fy - 3; y <= fy + 3; y++) {
      for (let x = fx - 3; x <= fx + 3; x++) {
        if (!inside(x, y) || terrain[idx(x, y)] === T.water || (x - fx) ** 2 + (y - fy) ** 2 > 10) continue;
        if ((x - tcCenter.x) ** 2 + (y - tcCenter.y) ** 2 < 36) continue;
        forest[idx(x, y)] = 1;
        if (ring) continue;
        const [mx, my] = mirror(x, y);
        if (terrain[idx(mx, my)] !== T.water) forest[idx(mx, my)] = 1;
      }
    }
    }
    // Scattered extra resources across the map.
    const extras = Math.round((n * n) / 700);
    for (let i = 0; i < extras; i++) {
      const x = Math.floor(rand() * n), y = Math.floor(rand() * n);
      if (bases.some((c) => (x - c.x) ** 2 + (y - c.y) ** 2 < 144)) continue;
      const roll = rand();
      const type = roll < 0.4 ? 'gold_mine' : roll < 0.7 ? 'stone_mine' : 'berries';
      for (let k = 0; k < 3 + Math.floor(rand() * 3); k++) addNode(type, x + (k % 2), y + Math.floor(k / 2));
    }
    // Trees become wood nodes.
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (forest[idx(x, y)] && !nodeAt[idx(x, y)]) {
          nodeAt[idx(x, y)] = 'tree';
          nodes.push({ type: 'tree', x, y, variant: Math.floor(rand() * 16) });
        }
      }
    }
    return { size: n, terrain, nodes, starts };
  }

  function pairStarts(n, rand) {
    const first = rand() < 0.5 ? { x: Math.round(n * 0.24), y: Math.round(n * 0.76) } : { x: Math.round(n * 0.22), y: Math.round(n * 0.22) };
    return [first, { x: n - 1 - first.x - 2, y: n - 1 - first.y - 2 }];
  }

  // Top-left corners of the 3x3 town centers, evenly spaced on a ring around the map center.
  function ringStarts(n, count, rand) {
    const a0 = rand() * Math.PI * 2;
    const r = n * 0.36;
    const c = (n - 1) / 2;
    const clamp = (v) => Math.max(3, Math.min(n - 6, v));
    return Array.from({ length: count }, (_, i) => {
      const a = a0 + (i * Math.PI * 2) / count;
      return { x: clamp(Math.round(c + Math.cos(a) * r) - 1), y: clamp(Math.round(c + Math.sin(a) * r) - 1) };
    });
  }

  // Carves a land path between two starts when water or forest separates them.
  function ensureConnected(n, terrain, forest, a, b) {
    const passable = (i) => terrain[i] !== T.water && !forest[i];
    const seen = new Uint8Array(n * n);
    const queue = [a.y * n + a.x];
    seen[queue[0]] = 1;
    while (queue.length) {
      const i = queue.pop();
      const x = i % n, y = (i / n) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= n || ny >= n) continue;
        const j = ny * n + nx;
        if (!seen[j] && passable(j)) {
          seen[j] = 1;
          queue.push(j);
        }
      }
    }
    if (seen[b.y * n + b.x]) return;
    const steps = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    for (let s = 0; s <= steps; s++) {
      const x = Math.round(a.x + ((b.x - a.x) * s) / steps), y = Math.round(a.y + ((b.y - a.y) * s) / steps);
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1]]) {
        const j = (y + dy) * n + (x + dx);
        if (j < 0 || j >= n * n) continue;
        for (const k of [j, n * n - 1 - j]) {
          if (terrain[k] === T.water) terrain[k] = T.sand;
          forest[k] = 0;
        }
      }
    }
  }

  AOS.MapGen = { generate, rng, TERRAIN_INDEX: T };
})(typeof self !== 'undefined' ? self : globalThis);
