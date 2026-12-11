// Defender game type: endless, growing enemy waves; the score counts defeated enemies and cleared waves.
(function (root) {
  const AOS = (root.AOS = root.AOS || {});
  const D = AOS.Data;
  const YOU = D.PLAYER_YOU;
  const ENEMY = D.PLAYER_ENEMY;
  const RETARGET_SECONDS = 2;

  function create() {
    return { wave: 0, nextAt: D.DEFENDER.firstWave, score: 0, cleared: 0, waves: [], retargetAt: 0 };
  }

  // Unit types of wave n: more units each wave, stronger types unlock over time, all scaled by difficulty.
  function waveUnits(n, difficulty) {
    const cfg = D.DEFENDER;
    const count = Math.min(cfg.maxWaveSize, Math.max(1, Math.round((cfg.base + n * cfg.perWave) * cfg.difficulty[difficulty])));
    const types = ['swordsman'].concat(Object.keys(cfg.unlock).filter((t) => n >= cfg.unlock[t]));
    return Array.from({ length: count }, (_, i) => types[i % types.length]);
  }

  function unitPoints(type) {
    const c = D.UNIT_TYPES[type].cost;
    return Math.round(D.RESOURCES.reduce((sum, r) => sum + (c[r] || 0), 0) / 10);
  }

  function tick(state) {
    const E = AOS.Engine;
    const d = state.defender;
    if (state.time >= d.nextAt) spawn(state, E, d);
    for (const w of d.waves) {
      if (w.cleared || w.ids.some((id) => state.units[id])) continue;
      w.cleared = true;
      d.cleared++;
      const bonus = D.DEFENDER.waveBonus * w.n;
      d.score += bonus;
      state.events.push({ type: 'waveCleared', wave: w.n, bonus });
    }
    d.waves = d.waves.filter((w) => !w.cleared);
    if (state.time >= d.retargetAt) {
      d.retargetAt = state.time + RETARGET_SECONDS;
      retarget(state, E);
    }
  }

  function spawn(state, E, d) {
    d.wave++;
    d.nextAt = state.time + D.DEFENDER.interval;
    const s = state.starts[1];
    const home = state.starts[0];
    const ids = [];
    for (const type of waveUnits(d.wave, state.difficulty)) {
      const spot = E.freeSpotNear(state, s.x + 1, s.y + 1, 1);
      const u = E.createUnit(state, ENEMY, type, spot.x + 0.5, spot.y + 0.5);
      E.issueOrder(state, u, 'attack', home.x + 1, home.y + 1, null);
      ids.push(u.id);
    }
    d.waves.push({ n: d.wave, ids, cleared: false });
    state.events.push({ type: 'waveIncoming', wave: d.wave, count: ids.length });
  }

  // Idle attackers march on to the nearest of the player's buildings, else units.
  function retarget(state, E) {
    const own = Object.values(state.buildings).filter((b) => b.owner === YOU);
    const ownUnits = Object.values(state.units).filter((u) => u.owner === YOU);
    for (const u of Object.values(state.units)) {
      if (u.owner !== ENEMY || u.task !== 'idle') continue;
      let best = null, bestD = Infinity;
      for (const b of own) {
        const dist = E.distToRect(u.x, u.y, b.x, b.y, b.size);
        if (dist < bestD) {
          bestD = dist;
          best = { x: b.x + Math.floor(b.size / 2), y: b.y + Math.floor(b.size / 2) };
        }
      }
      if (!best) {
        for (const o of ownUnits) {
          const dist = Math.hypot(o.x - u.x, o.y - u.y);
          if (dist < bestD) {
            bestD = dist;
            best = { x: Math.floor(o.x), y: Math.floor(o.y) };
          }
        }
      }
      if (best) E.issueOrder(state, u, 'attack', best.x, best.y, null);
    }
  }

  function onUnitDied(state, u) {
    if (u.owner === ENEMY) state.defender.score += unitPoints(u.type);
  }

  // The game ends when the last own town center falls.
  function isLost(state) {
    return !Object.values(state.buildings).some((b) => b.owner === YOU && b.type === 'town_center');
  }

  AOS.Defender = { create, tick, waveUnits, unitPoints, onUnitDied, isLost };
})(typeof self !== 'undefined' ? self : globalThis);
