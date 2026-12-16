// Computer players. They act through the same engine functions as the players' SQL commands, but without fog of war.
(function (root) {
  const AOS = (root.AOS = root.AOS || {});
  const D = AOS.Data;
  const E = AOS.Engine;

  const LEVELS = {
    easy: { maxVillagers: 12, firstAttack: 600, waveSize: 5, waveGrowth: 1, interval: 240, military: ['barracks'], militaryAt: 10 },
    normal: { maxVillagers: 20, firstAttack: 420, waveSize: 8, waveGrowth: 2, interval: 180, military: ['barracks', 'archery_range', 'stable'], militaryAt: 9 },
    hard: { maxVillagers: 28, firstAttack: 300, waveSize: 10, waveGrowth: 3, interval: 150, military: ['barracks', 'archery_range', 'stable'], militaryAt: 8 },
  };
  const ECONOMY_SPLIT = { food: 0.4, wood: 0.35, gold: 0.15, stone: 0.1 };
  const WAR_SPLIT = { food: 0.4, wood: 0.25, gold: 0.28, stone: 0.07 };
  // Repair below this hp share, while no enemy unit is within REPAIR_SAFE tiles and some of each cost resource is left.
  const REPAIR_BELOW = 0.9;
  const REPAIR_SAFE = 6;
  const REPAIR_MIN_RES = 10;

  function tick(state) {
    if (state.result) return;
    for (const p of Object.values(state.players)) {
      if (p.isAi && !p.passive && !p.defeated) think(state, p.id);
    }
  }

  function think(state, P) {
    const ai = state.ai[P] || (state.ai[P] = { next: 0, attackAt: null, waveSize: null });
    if (state.time < ai.next) return;
    ai.next = state.time + 1;
    const cfg = LEVELS[state.players[P].difficulty] || LEVELS.normal;
    if (ai.attackAt == null) {
      ai.attackAt = cfg.firstAttack;
      ai.waveSize = cfg.waveSize;
    }

    const units = Object.values(state.units).filter((u) => u.owner === P);
    const buildings = Object.values(state.buildings).filter((b) => b.owner === P);
    const villagers = units.filter((u) => u.type === 'villager');
    const army = units.filter((u) => u.type !== 'villager');
    const tc = buildings.find((b) => b.type === 'town_center' && b.progress >= 1);
    const anchor = tc || buildings[0] || villagers[0];
    if (!anchor) return;
    const home = tc ? { x: tc.x + 1, y: tc.y + 1 } : { x: Math.floor(anchor.x), y: Math.floor(anchor.y) };
    const queued = (type) => buildings.reduce((n, b) => n + b.queue.filter((q) => q.type === type).length, 0);
    const has = (type) => buildings.some((b) => b.type === type);

    // Villagers.
    if (tc && villagers.length + queued('villager') < cfg.maxVillagers && tc.queue.length < 2) tryTrain(state, P, 'villager');

    // Houses before population is capped.
    const pop = E.populationOf(state, P);
    const housePending = buildings.some((b) => b.type === 'house' && b.progress < 1);
    if (pop.cap < D.POP_MAX && pop.cap - pop.pop <= 3 && !housePending) tryBuild(state, P, 'house', home, villagers);

    // Military buildings once the economy runs.
    if (villagers.length >= cfg.militaryAt) {
      for (const type of cfg.military) {
        if (!has(type)) {
          tryBuild(state, P, type, home, villagers);
          break;
        }
      }
    }

    // Farms when the berries near home are gone.
    const berriesLeft = Object.values(state.nodes).some(
      (n) => n.type === 'berries' && Math.hypot(n.x - home.x, n.y - home.y) < 16,
    );
    const farms = buildings.filter((b) => b.type === 'farm').length;
    if (!berriesLeft && farms < Math.ceil(villagers.length * ECONOMY_SPLIT.food) && !buildings.some((b) => b.type === 'farm' && b.progress < 1)) {
      tryBuild(state, P, 'farm', home, villagers);
    }

    // Unfinished buildings need builders.
    for (const b of buildings) {
      if (b.progress >= 1) continue;
      const builders = villagers.filter((v) => v.task === 'build' && v.tid === b.id).length;
      if (builders === 0) assignWorker(state, b, villagers, 'build');
    }

    // Damaged buildings get one repairer, the town center two, once the fighting around them is over.
    for (const b of buildings) {
      if (!needsRepair(state, P, b)) continue;
      const repairers = villagers.filter((v) => v.task === 'repair' && v.tid === b.id).length;
      if (repairers < (b.type === 'town_center' ? 2 : 1)) assignWorker(state, b, villagers, 'repair');
    }

    // Idle villagers go where they are needed most; large stockpiles get fewer workers.
    const split = Object.assign({}, army.length || has('barracks') ? WAR_SPLIT : ECONOMY_SPLIT);
    for (const r of D.RESOURCES) if (state.players[P].res[r] > 400) split[r] *= 0.3;
    const freeFarm = buildings.some((b) => b.type === 'farm' && b.progress >= 1 && !b.farmer);
    if (!berriesLeft && !freeFarm) split.food = 0;
    for (const v of villagers) {
      if (v.task !== 'idle') continue;
      const counts = { food: 0, wood: 0, gold: 0, stone: 0 };
      for (const o of villagers) if (counts[o.task] != null) counts[o.task]++;
      let best = 'food', bestGap = -Infinity;
      for (const r of D.RESOURCES) {
        const gap = split[r] * villagers.length - counts[r];
        if (gap > bestGap) {
          bestGap = gap;
          best = r;
        }
      }
      E.issueOrder(state, v, best, null, null, null);
    }

    // Army production: keep one unit in each military queue while resources allow.
    for (const b of buildings) {
      if (b.progress < 1 || b.queue.length) continue;
      const options = D.BUILDING_TYPES[b.type].trains.filter((t) => t !== 'villager');
      if (!options.length) continue;
      const type = options[Math.floor(state.time / 7) % options.length];
      const foodCost = D.UNIT_TYPES[type].cost.food || 0;
      const reserve = villagers.length < cfg.maxVillagers && foodCost ? 50 : 0;
      if (state.players[P].res.food >= reserve + foodCost) tryTrain(state, P, type);
    }

    // Defense: fight intruders near home.
    const intruder = Object.values(state.units).find(
      (u) => !E.isAlly(state, P, u.owner) && Math.hypot(u.x - home.x, u.y - home.y) < 14,
    );
    if (intruder) {
      for (const s of army) if (s.task !== 'attack') E.issueOrder(state, s, 'attack', null, null, intruder.id);
      return;
    }

    // Attack waves.
    if (state.time >= ai.attackAt && army.length >= ai.waveSize) {
      const target = enemyTarget(state, P, home);
      if (target) {
        for (const s of army) E.issueOrder(state, s, 'attack', target.x, target.y, null);
        ai.attackAt = state.time + cfg.interval;
        ai.waveSize += cfg.waveGrowth;
      }
    }
  }

  function enemyTarget(state, P, home) {
    let best = null, bestD = Infinity;
    for (const b of Object.values(state.buildings)) {
      if (E.isAlly(state, P, b.owner)) continue;
      const d = Math.hypot(b.x - home.x, b.y - home.y);
      if (d < bestD) {
        bestD = d;
        best = { x: b.x + Math.floor(b.size / 2), y: b.y + Math.floor(b.size / 2) };
      }
    }
    if (best) return best;
    const u = Object.values(state.units).find((x) => !E.isAlly(state, P, x.owner));
    return u ? { x: Math.floor(u.x), y: Math.floor(u.y) } : null;
  }

  function tryTrain(state, P, type) {
    const choice = E.chooseTrainingBuilding(state, P, type, null);
    if (choice.building) E.enqueue(state, P, type, choice.building);
  }

  function tryBuild(state, P, type, home, villagers) {
    const def = D.BUILDING_TYPES[type];
    if (!E.canAfford(state.players[P].res, def.cost)) return;
    const spot = E.findBuildSpot(state, P, type, home);
    if (!spot) return;
    const b = E.placeBuilding(state, P, type, spot.x, spot.y);
    assignWorker(state, b, villagers, 'build');
  }

  function needsRepair(state, P, b) {
    const def = D.BUILDING_TYPES[b.type];
    if (b.progress < 1 || b.hp >= def.hp * REPAIR_BELOW) return false;
    const res = state.players[P].res;
    if (D.RESOURCES.some((r) => def.cost[r] && res[r] < REPAIR_MIN_RES)) return false;
    const cx = b.x + b.size / 2, cy = b.y + b.size / 2;
    return !Object.values(state.units).some((u) => !E.isAlly(state, P, u.owner) && Math.hypot(u.x - cx, u.y - cy) < REPAIR_SAFE);
  }

  // Sends the nearest villager that is not already building or repairing.
  function assignWorker(state, b, villagers, task) {
    let best = null, bestD = Infinity;
    for (const v of villagers) {
      if (v.task === 'build' || v.task === 'repair') continue;
      const d = E.distToRect(v.x, v.y, b.x, b.y, b.size);
      if (d < bestD) {
        bestD = d;
        best = v;
      }
    }
    if (best) E.issueOrder(state, best, task, null, null, b.id);
  }

  AOS.AI = { tick, LEVELS };
})(typeof self !== 'undefined' ? self : globalThis);
