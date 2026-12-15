// Authoritative game simulation. State is plain data (structured-clone safe) so it can be backed up and restored.
(function (root) {
  const AOS = (root.AOS = root.AOS || {});
  const D = AOS.Data;
  const WATER = 3;
  const YOU = D.PLAYER_YOU;
  const ENEMY = D.PLAYER_ENEMY;

  // ---------- creation ----------

  function newPlayerStats() {
    return { gathered: { food: 0, wood: 0, gold: 0, stone: 0 }, built: {}, trained: {}, repaired: 0, kills: 0, losses: 0 };
  }

  // Slots of the game. Single player: you (team 1) and the enemy (team 2), which only gets a base against the AI.
  // Multiplayer passes opts.players: [{ id, name, team, ai, difficulty }]; team 0 means no allies.
  function playerSlots(opts, enemyMode, difficulty) {
    if (opts.players) return opts.players.map((p) => Object.assign({ base: true }, p));
    return [
      { id: YOU, name: opts.playerName || 'You', team: 1, ai: false, base: true },
      { id: ENEMY, name: 'Enemy', team: 2, ai: true, difficulty, base: enemyMode === 'ai', passive: enemyMode !== 'ai' },
    ];
  }

  function createGame(opts) {
    const mission = opts.mission || null;
    const size = D.MAP_SIZES[(mission && mission.size) || opts.mapSize] || D.MAP_SIZES.medium;
    const seed = mission ? mission.seed : opts.seed >>> 0;
    const startRes = Object.assign({}, D.START_RESOURCES, mission && mission.startResources);
    const enemyMode = mission ? mission.enemy : opts.gameType === 'defender' ? 'defender' : 'ai';
    const difficulty = (mission && mission.difficulty) || opts.difficulty || 'normal';
    const multiplayer = !!opts.players;
    const slots = playerSlots(opts, enemyMode, difficulty);
    if (multiplayer && enemyMode === 'defender') slots.push({ id: D.PLAYER_WAVES, name: 'Waves', team: -1, ai: true, base: false, passive: true });
    // Teammates get neighbouring starts; Defender waves come from one extra start.
    const withBase = slots.filter((p) => p.base).sort((a, b) => (a.team || 99 + a.id) - (b.team || 99 + b.id));
    const startCount = multiplayer ? withBase.length + (enemyMode === 'defender' ? 1 : 0) : 2;
    const gen = AOS.MapGen.generate(seed, size, Math.max(2, startCount));
    const n = gen.size;
    const players = {}, explored = {}, visible = {}, stats = {};
    for (const p of slots) {
      players[p.id] = {
        id: p.id, name: p.name, team: p.team || 0, color: D.PLAYER_COLORS[p.id], isAi: !!p.ai, passive: !!p.passive,
        difficulty: p.difficulty || difficulty, defeated: false, res: Object.assign({}, startRes),
      };
      explored[p.id] = new Uint8Array(n * n);
      visible[p.id] = new Uint8Array(n * n);
      stats[p.id] = newPlayerStats();
    }
    const state = {
      multiplayer,
      time: 0,
      seed,
      size: n,
      terrain: gen.terrain,
      block: new Int32Array(n * n),
      mode: opts.mode || 'standard',
      difficulty,
      enemyMode,
      nextId: 1,
      nextProdId: 1,
      players,
      units: {},
      buildings: {},
      nodes: {},
      explored,
      visible,
      stats,
      starts: gen.starts,
      waveOwner: enemyMode === 'defender' ? (multiplayer ? D.PLAYER_WAVES : ENEMY) : null,
      waveStart: gen.starts[gen.starts.length - 1],
      events: [],
      ai: {},
      missionId: mission ? mission.id : null,
      allowTownHall: !!(mission && mission.allowTownHall),
      schedules: {},
      schedulesBlocked: {},
      lastAttackAlert: {},
      winners: null,
      tributes: [],
      objectives: mission ? mission.objectives.map((o) => Object.assign({ done: false }, o)) : [],
      waves: mission && mission.waves ? mission.waves.map((w) => Object.assign({ spawned: false }, w)) : [],
      result: null,
      lastCheck: 0,
      defender: enemyMode === 'defender' ? AOS.Defender.create() : null,
    };
    for (const nd of gen.nodes) {
      const def = D.NODE_TYPES[nd.type];
      const id = state.nextId++;
      state.nodes[id] = { id, type: nd.type, resource: def.resource, x: nd.x, y: nd.y, amount: def.amount, max: def.amount, variant: nd.variant };
      state.block[nd.y * n + nd.x] = id;
    }
    const extra = (mission && mission.extraUnits) || [];
    if (multiplayer) withBase.forEach((p, i) => setupBase(state, p.id, gen.starts[i], extra));
    else for (const p of slots) if (p.base) setupBase(state, p.id, gen.starts[p.id === YOU ? 0 : 1], extra);
    for (const p of slots) state.schedules[p.id] = [];
    if (mission && mission.townCenterHp) {
      for (const b of Object.values(state.buildings)) if (b.owner === YOU && b.type === 'town_center') b.hp = Math.round(b.hp * mission.townCenterHp);
    }
    updateVisibility(state);
    return state;
  }

  function setupBase(state, owner, start, extraUnits) {
    const tc = createBuilding(state, owner, 'town_center', start.x, start.y);
    tc.progress = 1;
    tc.hp = D.BUILDING_TYPES.town_center.hp;
    const list = [{ type: 'villager', count: D.START_VILLAGERS }].concat(extraUnits);
    for (const entry of list) {
      for (let i = 0; i < entry.count; i++) {
        const spot = freeSpotNear(state, tc.x + 1, tc.y + 1, 2);
        createUnit(state, owner, entry.type, spot.x + 0.5, spot.y + 0.5);
      }
    }
  }

  function createUnit(state, owner, type, x, y) {
    const def = D.UNIT_TYPES[type];
    const id = state.nextId++;
    const u = {
      id, owner, type, x, y, hp: def.hp, task: 'idle', tx: null, ty: null, tid: null,
      carry: null, carryAmt: 0, path: null, pathGoal: null, cooldown: 0, nodeId: null, engageId: null,
      anim: 'idle', dir: Math.PI / 2, repathAt: 0, scanAt: 0, stuck: 0, avoid: null,
    };
    state.units[id] = u;
    return u;
  }

  function createBuilding(state, owner, type, x, y, id) {
    const def = D.BUILDING_TYPES[type];
    const bid = id || state.nextId++;
    if (bid >= state.nextId) state.nextId = bid + 1;
    const b = {
      id: bid, owner, type, x, y, size: def.size, hp: 1, progress: 0, rallyX: null, rallyY: null, rallyTask: null,
      queue: [], cooldown: 0, food: def.food || 0, farmer: null,
    };
    state.buildings[bid] = b;
    if (type !== 'farm') setBlock(state, b, bid);
    return b;
  }

  function setBlock(state, b, value) {
    for (let y = b.y; y < b.y + b.size; y++) {
      for (let x = b.x; x < b.x + b.size; x++) state.block[y * state.size + x] = value;
    }
    state.blockVersion = (state.blockVersion || 0) + 1;
  }

  // ---------- reachability (connected areas of walkable tiles) ----------

  const areaCache = new WeakMap();
  function areas(state) {
    const cached = areaCache.get(state);
    if (cached && cached.version === state.blockVersion) return cached.labels;
    const n = state.size;
    const labels = new Int32Array(n * n);
    let next = 1;
    const stack = [];
    for (let i = 0; i < n * n; i++) {
      if (labels[i] || !passable(state, i % n, (i / n) | 0)) continue;
      labels[i] = next;
      stack.push(i);
      while (stack.length) {
        const j = stack.pop();
        const x = j % n, y = (j / n) | 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy;
          const k = ny * n + nx;
          if (passable(state, nx, ny) && !labels[k]) {
            labels[k] = next;
            stack.push(k);
          }
        }
      }
      next++;
    }
    areaCache.set(state, { version: state.blockVersion, labels });
    return labels;
  }

  // Area of a unit; a unit trapped inside a new building counts as standing next to it.
  function areaOf(state, x, y) {
    const labels = areas(state);
    const n = state.size;
    const tx = Math.floor(x), ty = Math.floor(y);
    if (passable(state, tx, ty)) return labels[ty * n + tx];
    for (let r = 1; r < 4; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) if (passable(state, tx + dx, ty + dy)) return labels[(ty + dy) * n + tx + dx];
      }
    }
    return 0;
  }

  // Whether a unit in `area` can stand next to (or, for walkable targets, on) the rect.
  function rectReachable(state, area, x0, y0, size, onto) {
    const labels = areas(state);
    const n = state.size;
    const lo = onto ? 0 : -1, hi = onto ? size - 1 : size;
    for (let y = y0 + lo; y <= y0 + hi; y++) {
      for (let x = x0 + lo; x <= x0 + hi; x++) {
        if (inside(state, x, y) && labels[y * n + x] === area) return true;
      }
    }
    return false;
  }

  // ---------- geometry helpers ----------

  function inside(state, x, y) {
    return x >= 0 && y >= 0 && x < state.size && y < state.size;
  }

  function passable(state, x, y) {
    if (!inside(state, x, y)) return false;
    const i = y * state.size + x;
    return state.terrain[i] !== WATER && state.block[i] === 0;
  }

  function freeSpotNear(state, cx, cy, minR) {
    for (let r = minR || 1; r < 12; r++) {
      const ring = [];
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) === r && passable(state, cx + dx, cy + dy)) ring.push({ x: cx + dx, y: cy + dy });
        }
      }
      if (ring.length) {
        ring.sort((a, b) => (a.x - cx) ** 2 + (a.y - cy) ** 2 - ((b.x - cx) ** 2 + (b.y - cy) ** 2));
        return ring[0];
      }
    }
    return { x: cx, y: cy };
  }

  function distToRect(px, py, x0, y0, size) {
    const dx = Math.max(x0 - px, 0, px - (x0 + size));
    const dy = Math.max(y0 - py, 0, py - (y0 + size));
    return Math.sqrt(dx * dx + dy * dy);
  }

  function entityDistance(u, target) {
    if (target.size) return distToRect(u.x, u.y, target.x, target.y, target.size);
    return Math.hypot(target.x - u.x, target.y - u.y);
  }

  function screenDir(dx, dy) {
    return Math.atan2((dx + dy) * 16, (dx - dy) * 32);
  }

  function getEntity(state, id) {
    return state.units[id] || state.buildings[id] || null;
  }

  // ---------- pathfinding (A* on the tile grid) ----------

  let buf = null;
  function buffers(n) {
    if (!buf || buf.n !== n) {
      buf = { n, g: new Float32Array(n * n), from: new Int32Array(n * n), stamp: new Int32Array(n * n), closed: new Int32Array(n * n), gen: 0 };
    }
    buf.gen++;
    return buf;
  }

  // Finds a path to the rect [gx0..gx1]x[gy0..gy1]. adjacent: stop next to the rect (for blocked targets).
  function findPath(state, sx, sy, gx0, gy0, gx1, gy1, adjacent) {
    const n = state.size;
    const B = buffers(n);
    const inRect = (x, y) => x >= gx0 && x <= gx1 && y >= gy0 && y <= gy1;
    const isGoal = adjacent
      ? (x, y) => x >= gx0 - 1 && x <= gx1 + 1 && y >= gy0 - 1 && y <= gy1 + 1 && !inRect(x, y)
      : inRect;
    const h = (x, y) => {
      const dx = Math.max(gx0 - x, 0, x - gx1), dy = Math.max(gy0 - y, 0, y - gy1);
      return Math.max(dx, dy) + 0.414 * Math.min(dx, dy);
    };
    if (isGoal(sx, sy)) return [];
    const heap = [];
    const push = (i, f) => {
      heap.push([f, i]);
      let k = heap.length - 1;
      while (k > 0) {
        const p = (k - 1) >> 1;
        if (heap[p][0] <= heap[k][0]) break;
        [heap[p], heap[k]] = [heap[k], heap[p]];
        k = p;
      }
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let k = 0;
        for (;;) {
          const l = 2 * k + 1, r = l + 1;
          let m = k;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === k) break;
          [heap[m], heap[k]] = [heap[k], heap[m]];
          k = m;
        }
      }
      return top[1];
    };
    const start = sy * n + sx;
    B.g[start] = 0;
    B.stamp[start] = B.gen;
    B.from[start] = -1;
    push(start, h(sx, sy));
    let best = start, bestH = h(sx, sy), goal = -1, expanded = 0;
    while (heap.length && expanded < n * n) {
      const cur = pop();
      if (B.closed[cur] === B.gen) continue;
      B.closed[cur] = B.gen;
      expanded++;
      const cx = cur % n, cy = (cur / n) | 0;
      if (isGoal(cx, cy)) {
        goal = cur;
        break;
      }
      const ch = h(cx, cy);
      if (ch < bestH) {
        bestH = ch;
        best = cur;
      }
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = cx + dx, ny = cy + dy;
          if (!passable(state, nx, ny)) continue;
          if (dx && dy && (!passable(state, cx + dx, cy) || !passable(state, cx, cy + dy))) continue;
          const ni = ny * n + nx;
          if (B.closed[ni] === B.gen) continue;
          const g = B.g[cur] + (dx && dy ? 1.414 : 1);
          if (B.stamp[ni] !== B.gen || g < B.g[ni]) {
            B.stamp[ni] = B.gen;
            B.g[ni] = g;
            B.from[ni] = cur;
            push(ni, g + h(nx, ny));
          }
        }
      }
    }
    const end = goal >= 0 ? goal : best;
    const path = [];
    for (let i = end; i !== start && i >= 0; i = B.from[i]) path.push([i % n, (i / n) | 0]);
    path.reverse();
    return goal >= 0 || path.length ? path : null;
  }

  function atGoal(x, y, gx0, gy0, gx1, gy1, adjacent) {
    const inRect = x >= gx0 && x <= gx1 && y >= gy0 && y <= gy1;
    if (!adjacent) return inRect;
    return !inRect && x >= gx0 - 1 && x <= gx1 + 1 && y >= gy0 - 1 && y <= gy1 + 1;
  }

  // Steps the unit towards (tx, ty); returns true when it got there this tick.
  function stepTowards(u, tx, ty, dt) {
    const dx = tx - u.x, dy = ty - u.y;
    const dist = Math.hypot(dx, dy);
    const step = D.UNIT_TYPES[u.type].speed * dt;
    u.anim = 'walk';
    if (dist > 0.001) u.dir = screenDir(dx, dy);
    if (dist <= step) {
      u.x = tx;
      u.y = ty;
      return true;
    }
    u.x += (dx / dist) * step;
    u.y += (dy / dist) * step;
    return false;
  }

  // Walks the unit towards the goal rect. Returns true once arrived; sets u.stuck (seconds) when no way forward exists.
  function moveTo(state, u, dt, gx0, gy0, gx1, gy1, adjacent) {
    const sx = Math.floor(u.x), sy = Math.floor(u.y);
    if (atGoal(sx, sy, gx0, gy0, gx1, gy1, adjacent)) {
      u.stuck = 0;
      u.path = null;
      if (adjacent || Math.hypot(sx + 0.5 - u.x, sy + 0.5 - u.y) < 0.05) return true;
      return stepTowards(u, sx + 0.5, sy + 0.5, dt);
    }
    const key = gx0 + ',' + gy0 + ',' + gx1 + ',' + gy1 + ',' + (adjacent ? 1 : 0);
    if (u.pathGoal !== key || !u.path || state.time >= u.repathAt) {
      u.path = findPath(state, sx, sy, gx0, gy0, gx1, gy1, adjacent) || [];
      u.pathGoal = key;
      u.repathAt = state.time + 4;
    }
    if (!u.path.length) {
      u.stuck += dt;
      return false;
    }
    const [wx, wy] = u.path[0];
    if (!passable(state, wx, wy)) {
      u.path = null;
      return false;
    }
    u.stuck = 0;
    if (stepTowards(u, wx + 0.5, wy + 0.5, dt)) u.path.shift();
    return false;
  }

  // ---------- orders (already validated by the caller) ----------

  function clearOrder(state, u) {
    releaseFarm(state, u);
    u.path = null;
    u.pathGoal = null;
    u.nodeId = null;
    u.engageId = null;
  }

  function issueOrder(state, u, task, tx, ty, tid) {
    if (u.type === 'villager' && (task === 'build' || task === 'repair' || task === 'attack')) {
      if (D.GATHER_TASKS.includes(u.task)) u.resume = { task: u.task, tx: u.tx, ty: u.ty };
    } else u.resume = null;
    clearOrder(state, u);
    u.task = task;
    u.tx = tx == null ? null : tx;
    u.ty = ty == null ? null : ty;
    u.tid = tid == null ? null : tid;
    if (D.GATHER_TASKS.includes(task) && tid != null) u.nodeId = tid;
  }

  function releaseFarm(state, u) {
    if (u.nodeId != null) {
      const farm = state.buildings[u.nodeId];
      if (farm && farm.farmer === u.id) farm.farmer = null;
    }
  }

  // ---------- validation (returns {key, params} or null) ----------

  function err(key, params) {
    return { key, params: params || {} };
  }

  function canAfford(res, cost, reserved) {
    for (const r of D.RESOURCES) {
      if ((cost[r] || 0) > res[r] - ((reserved && reserved[r]) || 0)) return false;
    }
    return true;
  }

  function missingCost(res, cost, reserved) {
    const missing = {};
    for (const r of D.RESOURCES) {
      const lack = (cost[r] || 0) - (res[r] - ((reserved && reserved[r]) || 0));
      if (lack > 0) missing[r] = Math.ceil(lack);
    }
    return missing;
  }

  function buildingAvailable(state, type) {
    return !!D.BUILDING_TYPES[type] && (type !== 'town_hall' || state.mode !== 'standard' || state.allowTownHall);
  }

  function availableBuildingTypes(state) {
    return Object.keys(D.BUILDING_TYPES).filter((t) => buildingAvailable(state, t));
  }

  // Checks type, limits and cost; the footprint is checked by validateFootprint.
  function validateBuildingType(state, owner, type, reserved, pendingRects) {
    const def = D.BUILDING_TYPES[type];
    if (!buildingAvailable(state, type)) return err('err.unknownBuilding', { type, list: availableBuildingTypes(state).join(', ') });
    if (def.maxPerPlayer) {
      const count = Object.values(state.buildings).filter((b) => b.owner === owner && b.type === type).length
        + (pendingRects || []).filter((r) => r.type === type).length;
      if (count >= def.maxPerPlayer) return err('err.maxPerPlayer', { what: type, max: def.maxPerPlayer });
    }
    if (!canAfford(state.players[owner].res, def.cost, reserved)) {
      return err('err.notEnough', { what: type, missing: missingCost(state.players[owner].res, def.cost, reserved) });
    }
    return null;
  }

  function validatePlacement(state, owner, type, x, y, reserved, pendingRects) {
    return validateBuildingType(state, owner, type, reserved, pendingRects) || validateFootprint(state, owner, type, x, y, pendingRects);
  }

  function validateFootprint(state, owner, type, x, y, pendingRects) {
    const def = D.BUILDING_TYPES[type];
    if (!Number.isInteger(x) || !Number.isInteger(y)) return err('err.coordsRequired');
    if (!inside(state, x, y) || !inside(state, x + def.size - 1, y + def.size - 1)) return err('err.outsideMap', { size: state.size });
    const explored = state.explored[owner];
    for (let ty = y; ty < y + def.size; ty++) {
      for (let tx = x; tx < x + def.size; tx++) {
        const i = ty * state.size + tx;
        if (isHuman(state, owner) && !explored[i]) return err('err.unexplored', { x: tx, y: ty });
        if (state.terrain[i] === WATER) return err('err.blockedWater', { x: tx, y: ty });
        if (state.block[i]) return err('err.blockedTile', { x: tx, y: ty, id: state.block[i] });
        for (const b of Object.values(state.buildings)) {
          if (b.type === 'farm' && tx >= b.x && tx < b.x + b.size && ty >= b.y && ty < b.y + b.size) return err('err.blockedTile', { x: tx, y: ty, id: b.id });
        }
        for (const r of pendingRects || []) {
          if (tx >= r.x && tx < r.x + r.size && ty >= r.y && ty < r.y + r.size) return err('err.blockedTile', { x: tx, y: ty, id: r.id });
        }
      }
    }
    return null;
  }

  // Spiral search around `center` for a free footprint with a one-tile free margin, so paths stay open.
  function findBuildSpot(state, owner, type, center, pendingRects) {
    const size = D.BUILDING_TYPES[type].size;
    const minR = type === 'farm' ? 3 : 4;
    const area = areaOf(state, center.x, center.y);
    for (let r = minR; r < 18; r++) {
      for (let k = 0; k < 8 * r; k++) {
        const a = (k / (8 * r)) * Math.PI * 2 + r;
        const x = Math.round(center.x + Math.cos(a) * r - size / 2);
        const y = Math.round(center.y + Math.sin(a) * r - size / 2);
        if (validateFootprint(state, owner, type, x, y, pendingRects)) continue;
        if (!rectReachable(state, area, x, y, size, type === 'farm')) continue;
        if (marginFree(state, x, y, size, pendingRects)) return { x, y };
      }
    }
    return null;
  }

  function marginFree(state, x, y, size, pendingRects) {
    const inPending = (tx, ty) => (pendingRects || []).some((r) => tx >= r.x && tx < r.x + r.size && ty >= r.y && ty < r.y + r.size);
    for (let ty = y - 1; ty <= y + size; ty++) {
      for (let tx = x - 1; tx <= x + size; tx++) {
        const edge = tx === x - 1 || ty === y - 1 || tx === x + size || ty === y + size;
        if (edge && (!passable(state, tx, ty) || inPending(tx, ty))) return false;
      }
    }
    for (const b of Object.values(state.buildings)) {
      if (b.type === 'farm' && distToRect(x + size / 2, y + size / 2, b.x, b.y, b.size) < size / 2 + 1) return false;
    }
    return true;
  }

  // Center for automatic placement: the first own town center (lowest id).
  function homeOf(state, owner) {
    const tcs = Object.values(state.buildings).filter((b) => b.owner === owner && b.type === 'town_center').sort((a, b) => a.id - b.id);
    return tcs.length ? { x: tcs[0].x + 1, y: tcs[0].y + 1 } : null;
  }

  // Nearest villager to send to a foundation: idle ones first, then gatherers.
  function nearestBuilder(state, owner, b, allowed) {
    let best = null, bestScore = Infinity;
    for (const v of Object.values(state.units)) {
      if (v.owner !== owner || v.type !== 'villager' || v.hp <= 0 || (allowed && !allowed(v))) continue;
      const rank = v.task === 'idle' ? 0 : D.GATHER_TASKS.includes(v.task) ? 1 : -1;
      if (rank < 0) continue;
      const score = rank * 10000 + distToRect(v.x, v.y, b.x, b.y, b.size);
      if (score < bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best;
  }

  function placeBuilding(state, owner, type, x, y, id) {
    const def = D.BUILDING_TYPES[type];
    pay(state, owner, def.cost);
    const b = createBuilding(state, owner, type, x, y, id);
    state.events.push({ type: 'placed', owner, id: b.id, building: type });
    return b;
  }

  function pay(state, owner, cost) {
    const res = state.players[owner].res;
    for (const r of D.RESOURCES) res[r] -= cost[r] || 0;
  }

  function refund(state, owner, cost) {
    const res = state.players[owner].res;
    for (const r of D.RESOURCES) res[r] += cost[r] || 0;
  }

  // Picks the building that will train `type`. Returns {building} or {error}.
  function chooseTrainingBuilding(state, owner, type, buildingId, reserved, pendingQueue) {
    const def = D.UNIT_TYPES[type];
    if (!def) return { error: err('err.unknownUnit', { type, list: Object.keys(D.UNIT_TYPES).join(', ') }) };
    const queued = (b) => b.queue.length + ((pendingQueue && pendingQueue[b.id]) || 0);
    let candidates = Object.values(state.buildings).filter(
      (b) => b.owner === owner && b.type === def.trainedAt && b.progress >= 1,
    );
    if (buildingId != null) {
      const b = state.buildings[buildingId];
      if (!b || b.owner !== owner) return { error: err('err.notYourBuilding', { id: buildingId }) };
      if (b.type !== def.trainedAt) return { error: err('err.wrongTrainingBuilding', { unit: type, building: def.trainedAt }) };
      candidates = [b].filter((c) => c.progress >= 1);
      if (!candidates.length) return { error: err('err.notFinished', { id: buildingId }) };
    }
    if (!candidates.length) return { error: err('err.noTrainingBuilding', { unit: type, building: def.trainedAt }) };
    candidates.sort((a, b) => queued(a) - queued(b));
    if (queued(candidates[0]) >= D.QUEUE_MAX) return { error: err('err.queueFull', { max: D.QUEUE_MAX }) };
    if (!canAfford(state.players[owner].res, def.cost, reserved)) {
      return { error: err('err.notEnough', { what: type, missing: missingCost(state.players[owner].res, def.cost, reserved) }) };
    }
    return { building: candidates[0] };
  }

  function enqueue(state, owner, type, building) {
    pay(state, owner, D.UNIT_TYPES[type].cost);
    const item = { id: state.nextProdId++, type, progress: 0 };
    building.queue.push(item);
    return item;
  }

  function findProduction(state, prodId) {
    for (const b of Object.values(state.buildings)) {
      const i = b.queue.findIndex((q) => q.id === prodId);
      if (i >= 0) return { building: b, index: i };
    }
    return null;
  }

  function cancelProduction(state, prodId) {
    const found = findProduction(state, prodId);
    if (!found) return;
    const item = found.building.queue.splice(found.index, 1)[0];
    refund(state, found.building.owner, D.UNIT_TYPES[item.type].cost);
  }

  // Validates a unit order; `pendingBuildings` are ids inserted earlier in the same command.
  function validateOrder(state, owner, u, task, tx, ty, tid, pendingBuildings) {
    if (!D.TASKS.includes(task)) return err('err.unknownTask', { task, list: D.TASKS.join(', ') });
    const isVillager = u.type === 'villager';
    if ((D.GATHER_TASKS.includes(task) || task === 'build' || task === 'repair') && !isVillager) return err('err.villagerOnly', { task, id: u.id, type: u.type });
    if ((tx == null) !== (ty == null)) return err('err.bothCoords');
    if (tx != null && (!Number.isFinite(tx) || !Number.isFinite(ty) || !inside(state, Math.floor(tx), Math.floor(ty)))) {
      return err('err.outsideMap', { size: state.size });
    }
    if (task === 'move' && tx == null) return err('err.moveNeedsTarget');
    if (task === 'build' && tid != null) {
      const b = state.buildings[tid];
      const pending = pendingBuildings && pendingBuildings.includes(tid);
      if (!pending && (!b || b.owner !== owner)) return err('err.notYourBuilding', { id: tid });
      if (b && b.progress >= 1) return err('err.alreadyBuilt', { id: tid });
    }
    if (task === 'repair' && tid != null) {
      const b = state.buildings[tid];
      if (!b || b.owner !== owner) return err('err.notYourBuilding', { id: tid });
      if (isFoundation(b)) return err('err.notBuiltYet', { id: tid });
      if (!isDamaged(b)) return err('err.notDamaged', { id: tid });
    }
    if (task === 'attack' && tid != null) {
      const t = getEntity(state, tid);
      if (!t || !isVisibleTo(state, owner, t)) return err('err.targetNotVisible', { id: tid });
      if (isAlly(state, owner, t.owner)) return err('err.attackOwn', { id: tid });
    }
    if (D.GATHER_TASKS.includes(task) && tid != null) {
      const node = state.nodes[tid];
      const farm = state.buildings[tid];
      if (farm && farm.type === 'farm' && farm.owner === owner && task === 'food') return null;
      if (!node) return err('err.noSuchNode', { id: tid });
      if (node.resource !== task) return err('err.wrongResource', { id: tid, resource: node.resource, task });
    }
    return null;
  }

  // Same player, or both in the same team (team 0 = no allies).
  function isAlly(state, a, b) {
    if (a === b) return true;
    const pa = state.players[a], pb = state.players[b];
    return !!(pa && pb && pa.team && pa.team === pb.team);
  }

  function isHuman(state, owner) {
    const p = state.players[owner];
    return !!p && !p.isAi;
  }

  function isVisibleTo(state, owner, e) {
    if (isAlly(state, owner, e.owner)) return true;
    const vis = state.visible[owner];
    if (e.size) {
      for (let y = e.y; y < e.y + e.size; y++) for (let x = e.x; x < e.x + e.size; x++) if (vis[y * state.size + x]) return true;
      return false;
    }
    return !!vis[Math.floor(e.y) * state.size + Math.floor(e.x)];
  }

  // ---------- simulation ----------

  function tick(state, dt) {
    if (state.result) return;
    state.time += dt;
    for (const b of Object.values(state.buildings)) updateBuilding(state, b, dt);
    for (const u of Object.values(state.units)) updateUnit(state, u, dt);
    separateUnits(state);
    removeDead(state);
    updateVisibility(state);
    spawnWaves(state);
    if (state.defender) AOS.Defender.tick(state);
    if (state.time - state.lastCheck >= 1) {
      state.lastCheck = state.time;
      checkObjectives(state);
    }
  }

  function populationOf(state, owner) {
    let pop = 0, cap = 0;
    for (const u of Object.values(state.units)) if (u.owner === owner) pop++;
    for (const b of Object.values(state.buildings)) {
      if (b.owner === owner && b.progress >= 1) cap += D.BUILDING_TYPES[b.type].population;
    }
    return { pop, cap: Math.min(cap, D.POP_MAX) };
  }

  function updateBuilding(state, b, dt) {
    if (b.progress < 1) return;
    const def = D.BUILDING_TYPES[b.type];
    if (b.queue.length) {
      const item = b.queue[0];
      const pop = populationOf(state, b.owner);
      if (pop.pop < pop.cap) {
        item.progress += dt / D.UNIT_TYPES[item.type].trainTime;
        if (item.progress >= 1) {
          b.queue.shift();
          const spot = freeSpotNear(state, b.x + Math.floor(b.size / 2), b.y + Math.floor(b.size / 2), Math.ceil(b.size / 2) + 0);
          const u = createUnit(state, b.owner, item.type, spot.x + 0.5, spot.y + 0.5);
          const st = state.stats[b.owner];
          st.trained[item.type] = (st.trained[item.type] || 0) + 1;
          if (u.type === 'villager' && b.rallyTask && b.rallyTask !== 'idle') issueOrder(state, u, b.rallyTask, b.rallyX, b.rallyY, null);
          else if (b.rallyX != null) issueOrder(state, u, 'move', b.rallyX, b.rallyY, null);
          state.events.push({ type: 'trained', owner: b.owner, id: u.id, unit: item.type });
        }
      }
    }
    if (def.attack) {
      b.cooldown = Math.max(0, b.cooldown - dt);
      if (b.cooldown === 0) {
        const cx = b.x + b.size / 2, cy = b.y + b.size / 2;
        const target = nearestEnemyUnit(state, b.owner, cx, cy, def.range + b.size / 2);
        if (target) {
          damage(state, target, def.attack, b);
          b.cooldown = def.reload;
          state.events.push({ type: 'shot', kind: def.projectile, fromX: cx, fromY: cy, toX: target.x, toY: target.y, owner: b.owner });
        }
      }
    }
  }

  function nearestEnemyUnit(state, owner, x, y, range) {
    let best = null, bestD = range;
    for (const e of Object.values(state.units)) {
      if (e.hp <= 0 || isAlly(state, owner, e.owner)) continue;
      const d = Math.hypot(e.x - x, e.y - y);
      if (d <= bestD && isVisibleTo(state, owner, e)) {
        bestD = d;
        best = e;
      }
    }
    return best;
  }

  function nearestEnemy(state, owner, x, y, range, includeBuildings) {
    let best = nearestEnemyUnit(state, owner, x, y, range);
    let bestD = best ? Math.hypot(best.x - x, best.y - y) : range;
    if (includeBuildings) {
      for (const b of Object.values(state.buildings)) {
        if (b.hp <= 0 || isAlly(state, owner, b.owner)) continue;
        const d = distToRect(x, y, b.x, b.y, b.size);
        if (d < bestD && isVisibleTo(state, owner, b)) {
          bestD = d;
          best = b;
        }
      }
    }
    return best;
  }

  function damage(state, target, amount, attacker) {
    target.hp -= amount;
    if (target.hp <= 0) {
      target.killedBy = attacker.owner;
    } else if (!target.size && attacker && !attacker.size && target.task === 'idle' && target.type !== 'villager' && target.engageId == null) {
      target.engageId = attacker.id;
    }
    const victim = target.owner;
    if (isHuman(state, victim) && !isAlly(state, victim, attacker.owner) && state.time - (state.lastAttackAlert[victim] || -99) > 10) {
      state.lastAttackAlert[victim] = state.time;
      state.events.push({ type: 'underAttack', owner: victim, x: target.x, y: target.y });
    }
  }

  function updateUnit(state, u, dt) {
    if (u.hp <= 0) return;
    u.cooldown = Math.max(0, u.cooldown - dt);
    u.anim = 'idle';
    const def = D.UNIT_TYPES[u.type];
    if (u.engageId != null) {
      const t = getEntity(state, u.engageId);
      if (t && t.hp > 0 && isVisibleTo(state, u.owner, t)) {
        engage(state, u, t, dt);
        return;
      }
      u.engageId = null;
      u.path = null;
    }
    if (u.stuck > 3) {
      state.events.push({ type: 'stuck', owner: u.owner, id: u.id });
      u.stuck = 0;
      u.engageId = null;
      setIdle(u);
      return;
    }
    switch (u.task) {
      case 'idle':
        if (u.type !== 'villager') autoAcquire(state, u, def.sight);
        break;
      case 'move':
        if (moveTo(state, u, dt, Math.floor(u.tx), Math.floor(u.ty), Math.floor(u.tx), Math.floor(u.ty), false) || u.stuck > 0.5) setIdle(u);
        break;
      case 'food':
      case 'wood':
      case 'gold':
      case 'stone':
        gather(state, u, dt);
        break;
      case 'build':
        build(state, u, dt);
        break;
      case 'repair':
        repair(state, u, dt);
        break;
      case 'attack':
        attack(state, u, dt);
        break;
    }
  }

  // End of a build or attack order: back to the remembered work where the mode allows it.
  function finishOrder(state, u) {
    const resume = u.resume;
    u.resume = null;
    if (resume && isHuman(state, u.owner) && modeRules(state).assist) issueOrder(state, u, resume.task, resume.tx, resume.ty, null);
    else setIdle(u);
  }

  function modeRules(state) {
    return D.MODES[state.mode] || D.MODES.standard;
  }

  function setIdle(u) {
    u.task = 'idle';
    u.path = null;
    u.pathGoal = null;
    u.tx = u.ty = u.tid = null;
  }

  function autoAcquire(state, u, sight) {
    if (state.time < u.scanAt) return;
    u.scanAt = state.time + 0.5;
    const t = nearestEnemy(state, u.owner, u.x, u.y, sight, false);
    if (t) u.engageId = t.id;
  }

  function engage(state, u, t, dt) {
    const def = D.UNIT_TYPES[u.type];
    const range = def.range > 0 ? def.range : D.MELEE_RANGE;
    const d = entityDistance(u, t);
    if (d <= range) {
      u.path = null;
      u.anim = 'attack';
      u.dir = screenDir(t.x + (t.size || 0) / 2 - u.x, t.y + (t.size || 0) / 2 - u.y);
      if (u.cooldown === 0) {
        let dmg = def.attack + (def.bonus[t.type] || 0);
        if (t.size && def.range > 0) dmg *= D.RANGED_VS_BUILDING;
        damage(state, t, dmg, u);
        u.cooldown = def.reload;
        if (def.projectile) {
          const tx = t.size ? t.x + t.size / 2 : t.x, ty = t.size ? t.y + t.size / 2 : t.y;
          state.events.push({ type: 'shot', kind: def.projectile, fromX: u.x, fromY: u.y, toX: tx, toY: ty, owner: u.owner });
        }
      }
      return;
    }
    if (t.size) {
      // A neighbouring tile counts as arrived, but its corner can be out of melee range: step to the nearest wall point.
      if (moveTo(state, u, dt, t.x, t.y, t.x + t.size - 1, t.y + t.size - 1, true)) {
        u.path = null;
        stepTowards(u, Math.min(Math.max(u.x, t.x), t.x + t.size), Math.min(Math.max(u.y, t.y), t.y + t.size), dt);
      }
    } else if (d < 2.5) {
      // Pathfinding stops on a neighbouring tile center, which can still be out of melee range: close the gap directly.
      u.path = null;
      stepTowards(u, t.x, t.y, dt);
    } else {
      const gx = Math.floor(t.x), gy = Math.floor(t.y);
      if (u.pathGoal && state.time >= u.repathAt - 3) u.repathAt = state.time; // chase moving targets: repath every second
      moveTo(state, u, dt, gx, gy, gx, gy, true);
    }
  }

  function attack(state, u, dt) {
    const def = D.UNIT_TYPES[u.type];
    if (u.tid != null) {
      const t = getEntity(state, u.tid);
      if (t && t.hp > 0 && isVisibleTo(state, u.owner, t)) {
        engage(state, u, t, dt);
        return;
      }
      u.tid = null;
      if (u.tx == null) {
        finishOrder(state, u);
        return;
      }
    }
    if (u.tx == null) {
      const t = nearestEnemy(state, u.owner, u.x, u.y, Infinity, true);
      if (!t) {
        finishOrder(state, u);
        return;
      }
      u.engageId = t.id;
      return;
    }
    // Attack-move: walk to the point and fight anything met on the way.
    if (state.time >= u.scanAt) {
      u.scanAt = state.time + 0.5;
      const t = nearestEnemy(state, u.owner, u.x, u.y, def.sight, true);
      if (t) {
        u.engageId = t.id;
        return;
      }
    }
    if (moveTo(state, u, dt, Math.floor(u.tx), Math.floor(u.ty), Math.floor(u.tx), Math.floor(u.ty), false)) {
      const t = nearestEnemy(state, u.owner, u.x, u.y, def.sight, true);
      if (t) u.engageId = t.id;
      else finishOrder(state, u);
    }
  }

  function findNode(state, u, resource) {
    const cx = u.tx != null ? u.tx : u.x, cy = u.ty != null ? u.ty : u.y;
    const explored = state.explored[u.owner];
    const checkExplored = isHuman(state, u.owner);
    const area = areaOf(state, u.x, u.y);
    const workers = new Map();
    for (const o of Object.values(state.units)) {
      if (o !== u && o.owner === u.owner && o.nodeId != null) workers.set(o.nodeId, (workers.get(o.nodeId) || 0) + 1);
    }
    const CROWD_PENALTY = 6; // squared tiles per villager already working a node: spreads gatherers over neighbours
    const candidates = [];
    for (const node of Object.values(state.nodes)) {
      if (node.resource !== resource || node.amount <= 0 || node.id === u.avoid) continue;
      if (checkExplored && !explored[node.y * state.size + node.x]) continue;
      const d = (node.x + 0.5 - cx) ** 2 + (node.y + 0.5 - cy) ** 2 + CROWD_PENALTY * (workers.get(node.id) || 0);
      candidates.push({ src: node, d, onto: false });
    }
    if (resource === 'food') {
      for (const b of Object.values(state.buildings)) {
        if (b.type !== 'farm' || b.owner !== u.owner || b.progress < 1 || (b.farmer && b.farmer !== u.id)) continue;
        candidates.push({ src: b, d: (b.x + 1.5 - cx) ** 2 + (b.y + 1.5 - cy) ** 2, onto: true });
      }
    }
    candidates.sort((a, b) => a.d - b.d);
    for (const c of candidates) {
      if (rectReachable(state, area, c.src.x, c.src.y, c.src.size || 1, c.onto)) return c.src;
    }
    return null;
  }

  function nearestDropoff(state, u) {
    let best = null, bestD = Infinity;
    const area = areaOf(state, u.x, u.y);
    for (const b of Object.values(state.buildings)) {
      if (b.owner !== u.owner || b.progress < 1 || !D.BUILDING_TYPES[b.type].dropoff) continue;
      if (!rectReachable(state, area, b.x, b.y, b.size, false)) continue;
      const d = distToRect(u.x, u.y, b.x, b.y, b.size);
      if (d < bestD) {
        bestD = d;
        best = b;
      }
    }
    return best;
  }

  function gather(state, u, dt) {
    const resource = u.task;
    if (u.carry && u.carry !== resource) {
      u.carry = null;
      u.carryAmt = 0;
    }
    if (u.carryAmt >= D.CARRY_CAPACITY) {
      const drop = nearestDropoff(state, u);
      if (!drop) {
        state.events.push({ type: 'noDropoff', owner: u.owner, id: u.id });
        setIdle(u);
        return;
      }
      if (moveTo(state, u, dt, drop.x, drop.y, drop.x + drop.size - 1, drop.y + drop.size - 1, true)) {
        const amount = Math.floor(u.carryAmt);
        state.players[u.owner].res[resource] += amount;
        state.stats[u.owner].gathered[resource] += amount;
        u.carryAmt = 0;
        u.carry = null;
        u.path = null;
      }
      return;
    }
    let src = u.nodeId != null ? state.nodes[u.nodeId] || state.buildings[u.nodeId] : null;
    if (src && (src.size ? src.food <= 0 || (src.farmer && src.farmer !== u.id) : src.amount <= 0)) src = null;
    if (!src) {
      releaseFarm(state, u);
      src = findNode(state, u, resource);
      if (!src) {
        if (u.carryAmt > 0) {
          u.carryAmt = D.CARRY_CAPACITY; // return what we carry before going idle
          return;
        }
        state.events.push({ type: 'noResource', owner: u.owner, id: u.id, resource });
        setIdle(u);
        return;
      }
      u.nodeId = src.id;
      u.path = null;
      if (src.size) src.farmer = u.id;
    }
    const isFarm = !!src.size;
    const arrived = isFarm
      ? moveTo(state, u, dt, src.x, src.y, src.x + 2, src.y + 2, false)
      : moveTo(state, u, dt, src.x, src.y, src.x, src.y, true);
    if (!arrived) {
      if (u.stuck > 1.5) {
        u.avoid = src.id; // unreachable: try the next nearest source
        u.stuck = 0;
        releaseFarm(state, u);
        u.nodeId = null;
      }
      return;
    }
    u.anim = 'gather';
    u.dir = screenDir(src.x + (isFarm ? 1.5 : 0.5) - u.x, src.y + (isFarm ? 1.5 : 0.5) - u.y);
    const rate = D.GATHER_RATE[isFarm ? 'farm' : resource] * aiFactor(state, u.owner);
    const take = Math.min(rate * dt, isFarm ? src.food : src.amount, D.CARRY_CAPACITY - u.carryAmt);
    u.carry = resource;
    u.carryAmt += take;
    if (isFarm) {
      src.food -= take;
      if (src.food <= 0) src.hp = 0;
    } else {
      src.amount -= take;
      if (src.amount <= 0.0001) removeNode(state, src);
    }
  }

  function aiFactor(state, owner) {
    const p = state.players[owner];
    if (!p || !p.isAi) return 1;
    return { easy: 0.8, normal: 1, hard: 1.2 }[p.difficulty] || 1;
  }

  function removeNode(state, node) {
    delete state.nodes[node.id];
    const i = node.y * state.size + node.x;
    if (state.block[i] === node.id) state.block[i] = 0;
    state.blockVersion = (state.blockVersion || 0) + 1;
    state.events.push({ type: 'nodeGone', id: node.id });
  }

  function isFoundation(b) {
    return b.progress < 1;
  }

  function isDamaged(b) {
    return b.progress >= 1 && b.hp < D.BUILDING_TYPES[b.type].hp;
  }

  // The ordered own building if it still `fits`, else the nearest own one that does (and it becomes the target).
  function workTarget(state, u, fits) {
    const ordered = u.tid != null ? state.buildings[u.tid] : null;
    if (ordered && ordered.owner === u.owner && fits(ordered)) return ordered;
    let best = null, bestD = Infinity;
    for (const c of Object.values(state.buildings)) {
      if (c.owner !== u.owner || !fits(c)) continue;
      const d = distToRect(u.x, u.y, c.x, c.y, c.size);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    if (best) u.tid = best.id;
    return best;
  }

  // Walks to the building and swings the hammer once there; true when arrived.
  function hammerAt(state, u, dt, b) {
    if (!moveTo(state, u, dt, b.x, b.y, b.x + b.size - 1, b.y + b.size - 1, b.type !== 'farm')) return false;
    u.anim = 'build';
    u.dir = screenDir(b.x + b.size / 2 - u.x, b.y + b.size / 2 - u.y);
    return true;
  }

  function build(state, u, dt) {
    const b = workTarget(state, u, isFoundation);
    if (!b) {
      finishOrder(state, u);
      return;
    }
    if (!hammerAt(state, u, dt, b)) return;
    const def = D.BUILDING_TYPES[b.type];
    const step = dt / def.buildTime;
    b.progress = Math.min(1, b.progress + step);
    b.hp = Math.min(def.hp, b.hp + def.hp * step);
    if (b.progress >= 1) {
      const st = state.stats[b.owner];
      st.built[b.type] = (st.built[b.type] || 0) + 1;
      state.events.push({ type: 'built', owner: b.owner, id: b.id, building: b.type });
      if (b.type === 'farm' && !b.farmer) {
        issueOrder(state, u, 'food', null, null, b.id);
        b.farmer = u.id;
      } else finishOrder(state, u);
    }
  }

  // Repairs at build speed; restoring the full hp costs D.REPAIR_COST of the building cost, paid in whole units as it goes.
  function repair(state, u, dt) {
    const b = workTarget(state, u, isDamaged);
    if (!b) {
      finishOrder(state, u);
      return;
    }
    if (!hammerAt(state, u, dt, b)) return;
    const def = D.BUILDING_TYPES[b.type];
    const heal = Math.min(def.hp - b.hp, (def.hp / def.buildTime) * dt);
    const owed = b.repairOwed || (b.repairOwed = {});
    const res = state.players[u.owner].res;
    const due = {};
    for (const r of D.RESOURCES) {
      due[r] = (owed[r] || 0) + ((def.cost[r] || 0) * D.REPAIR_COST * heal) / def.hp;
      if (Math.floor(due[r]) > res[r]) {
        state.events.push({ type: 'repairNoRes', owner: u.owner, id: u.id, resource: r });
        finishOrder(state, u);
        return;
      }
    }
    for (const r of D.RESOURCES) {
      const whole = Math.floor(due[r]);
      res[r] -= whole;
      owed[r] = due[r] - whole;
    }
    b.hp += heal;
    if (b.hp >= def.hp) {
      b.hp = def.hp;
      b.repairOwed = null;
      state.stats[b.owner].repaired++;
      state.events.push({ type: 'repaired', owner: b.owner, id: b.id, building: b.type });
      finishOrder(state, u);
    }
  }

  // Keeps idle units from stacking on the exact same spot.
  function separateUnits(state) {
    const list = Object.values(state.units);
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.anim !== 'idle') continue;
      for (let j = 0; j < list.length; j++) {
        if (i === j) continue;
        const b = list[j];
        const dx = a.x - b.x, dy = a.y - b.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < 0.09) {
          const d = Math.sqrt(d2) || 0.01;
          const nx = a.x + (dx / d) * 0.03 + (d2 === 0 ? 0.02 * ((a.id % 3) - 1) : 0);
          const ny = a.y + (dy / d) * 0.03 + (d2 === 0 ? 0.02 * ((a.id % 2) * 2 - 1) : 0);
          if (passable(state, Math.floor(nx), Math.floor(ny))) {
            a.x = nx;
            a.y = ny;
          }
        }
      }
    }
  }

  function removeDead(state) {
    for (const u of Object.values(state.units)) {
      if (u.hp > 0) continue;
      releaseFarm(state, u);
      delete state.units[u.id];
      state.stats[u.owner].losses++;
      if (u.killedBy && state.stats[u.killedBy]) state.stats[u.killedBy].kills++;
      if (state.defender) AOS.Defender.onUnitDied(state, u);
      state.events.push({ type: 'died', id: u.id, owner: u.owner, unit: u.type, x: u.x, y: u.y, dir: u.dir });
    }
    for (const b of Object.values(state.buildings)) {
      if (b.hp > 0) continue;
      destroyBuilding(state, b);
    }
  }

  function destroyBuilding(state, b) {
    delete state.buildings[b.id];
    if (b.type !== 'farm') setBlock(state, b, 0);
    for (const u of Object.values(state.units)) if (u.nodeId === b.id) u.nodeId = null;
    state.events.push({ type: 'destroyed', id: b.id, owner: b.owner, building: b.type, x: b.x, y: b.y, size: b.size });
  }

  // Allies share sight: each team is stamped once, then copied to its other members.
  function updateVisibility(state) {
    const n = state.size;
    const done = new Map();
    for (const id of Object.keys(state.players)) {
      const owner = Number(id);
      const p = state.players[owner];
      const group = p.team ? 't' + p.team : 'p' + owner;
      if (done.has(group)) {
        const lead = done.get(group);
        state.visible[owner].set(state.visible[lead]);
        state.explored[owner].set(state.explored[lead]);
        continue;
      }
      done.set(group, owner);
      const vis = state.visible[owner];
      const exp = state.explored[owner];
      for (const id2 of Object.keys(state.players)) {
        const other = Number(id2);
        if (other !== owner && isAlly(state, owner, other)) for (let i = 0; i < exp.length; i++) exp[i] |= state.explored[other][i];
      }
      vis.fill(0);
      const stamp = (cx, cy, r) => {
        const r2 = r * r;
        for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(n - 1, Math.ceil(cy + r)); y++) {
          for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(n - 1, Math.ceil(cx + r)); x++) {
            if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r2) {
              vis[y * n + x] = 1;
              exp[y * n + x] = 1;
            }
          }
        }
      };
      for (const u of Object.values(state.units)) if (isAlly(state, owner, u.owner)) stamp(u.x, u.y, D.UNIT_TYPES[u.type].sight);
      for (const b of Object.values(state.buildings)) {
        if (isAlly(state, owner, b.owner)) stamp(b.x + b.size / 2, b.y + b.size / 2, D.BUILDING_TYPES[b.type].sight + b.size / 2);
      }
    }
  }

  // ---------- missions and victory ----------

  function spawnWaves(state) {
    for (const w of state.waves) {
      if (w.spawned || state.time < w.time) continue;
      w.spawned = true;
      const s = state.starts[1];
      for (const [type, count] of Object.entries(w.units)) {
        for (let i = 0; i < count; i++) {
          const spot = freeSpotNear(state, s.x + 1, s.y + 1, 1);
          const u = createUnit(state, ENEMY, type, spot.x + 0.5, spot.y + 0.5);
          const home = state.starts[0];
          issueOrder(state, u, 'attack', home.x + 1, home.y + 1, null);
        }
      }
      state.events.push({ type: 'wave' });
    }
  }

  function hasAnything(state, owner) {
    return Object.values(state.units).some((u) => u.owner === owner) || Object.values(state.buildings).some((b) => b.owner === owner);
  }

  function objectiveProgress(state, o) {
    const st = state.stats[YOU];
    switch (o.type) {
      case 'gather':
        return { value: st.gathered[o.resource], target: o.amount };
      case 'build':
        return { value: st.built[o.building] || 0, target: o.count };
      case 'train':
        return { value: st.trained[o.unit] || 0, target: o.count };
      case 'have_units':
        return { value: Object.values(state.units).filter((u) => u.owner === YOU && u.type === o.unit).length, target: o.count };
      case 'working':
        return { value: Object.values(state.units).filter((u) => u.owner === YOU && u.task === o.task).length, target: o.count };
      case 'repair':
        return { value: st.repaired, target: o.count };
      case 'stock':
        return { value: Math.floor(state.players[YOU].res[o.resource]), target: o.amount };
      case 'events':
        return { value: state.schedules[YOU].filter((e) => e.enabled && e.runs > 0).length, target: o.count };
      case 'survive':
        return { value: Math.floor(state.time), target: o.seconds };
      case 'destroy': {
        const left = Object.values(state.buildings).filter((b) => b.owner === ENEMY && b.type === o.building).length;
        return { value: left === 0 ? 1 : 0, target: 1 };
      }
    }
    return { value: 0, target: 1 };
  }

  function checkObjectives(state) {
    if (state.defender) {
      if (AOS.Defender.isLost(state)) finish(state, 'defeat', []);
      return;
    }
    if (state.multiplayer) {
      checkElimination(state);
      return;
    }
    if (!hasAnything(state, YOU)) {
      finish(state, 'defeat');
      return;
    }
    if (state.objectives.length) {
      for (const o of state.objectives) {
        if (!o.done && objectiveProgress(state, o).value >= objectiveProgress(state, o).target) {
          o.done = true;
          state.events.push({ type: 'objectiveDone', objective: o });
        }
      }
      if (state.objectives.every((o) => o.done)) finish(state, 'victory');
      return;
    }
    if (!hasAnything(state, ENEMY)) finish(state, 'victory');
  }

  // Multiplayer: players without units and buildings are out; the game ends when only one team (or player) is left.
  function checkElimination(state) {
    const contenders = Object.values(state.players).filter((p) => !p.passive);
    for (const p of contenders) {
      if (p.defeated || hasAnything(state, p.id)) continue;
      p.defeated = true;
      state.events.push({ type: 'playerDefeated', owner: p.id, name: p.name });
    }
    const alive = contenders.filter((p) => !p.defeated);
    const groups = new Set(alive.map((p) => (p.team ? 't' + p.team : 'p' + p.id)));
    if (groups.size > 1) return;
    const winners = alive.length ? contenders.filter((p) => isAlly(state, p.id, alive[0].id)).map((p) => p.id) : [];
    finish(state, winners.includes(YOU) ? 'victory' : 'defeat', winners);
  }

  // result is player 1's view (single player); winners holds every winning player id.
  function finish(state, result, winners) {
    if (state.result) return;
    state.result = result;
    state.winners = winners || (result === 'victory' ? [YOU] : []);
    state.events.push({ type: 'gameOver', result, winners: state.winners });
  }

  // Gifts between allies (INSERT INTO tributes). Returns {key, params} when not allowed, else null.
  function validateTribute(state, from, to, resource, amount, reserved) {
    const target = state.players[to];
    if (!target || to === from || target.passive || target.defeated || !isAlly(state, from, to)) return { key: 'err.tributeAlly', params: { player: to } };
    if (!D.RESOURCES.includes(resource)) return { key: 'err.tributeResource', params: { resource, list: D.RESOURCES.join(', ') } };
    if (!Number.isInteger(amount) || amount <= 0) return { key: 'err.tributeAmount' };
    const have = Math.floor(state.players[from].res[resource] - ((reserved && reserved[resource]) || 0));
    if (amount > have) return { key: 'err.tributeShort', params: { resource, have } };
    return null;
  }

  function sendTribute(state, from, to, resource, amount) {
    state.players[from].res[resource] -= amount;
    state.players[to].res[resource] += amount;
    const list = state.tributes || (state.tributes = []);
    const t = { id: list.length + 1, from, to, resource, amount, time: Math.floor(state.time) };
    list.push(t);
    for (const [pid, key] of [[from, 'tributeSent'], [to, 'tributeReceived']]) {
      const st = state.stats[pid];
      st[key] = (st[key] || 0) + amount;
    }
    state.events.push({ type: 'tributeSent', owner: from, to, resource, amount });
    state.events.push({ type: 'tributeReceived', owner: to, from, resource, amount });
    return t;
  }

  function resultFor(state, owner) {
    if (!state.result) return null;
    return state.winners.includes(owner) ? 'victory' : 'defeat';
  }

  AOS.Engine = {
    createGame,
    tick,
    createUnit,
    createBuilding,
    issueOrder,
    validateOrder,
    validatePlacement,
    validateBuildingType,
    validateFootprint,
    buildingAvailable,
    availableBuildingTypes,
    findBuildSpot,
    homeOf,
    nearestBuilder,
    modeRules,
    placeBuilding,
    chooseTrainingBuilding,
    enqueue,
    cancelProduction,
    findProduction,
    destroyBuilding,
    refund,
    pay,
    canAfford,
    populationOf,
    passable,
    freeSpotNear,
    findPath,
    getEntity,
    isVisibleTo,
    isAlly,
    validateTribute,
    sendTribute,
    isHuman,
    resultFor,
    areaOf,
    rectReachable,
    objectiveProgress,
    distToRect,
    err,
  };
})(typeof self !== 'undefined' ? self : globalThis);
