// Defender game type: endless, growing enemy waves; the score counts defeated enemies and cleared waves.
(function (root) {
  const AOS = (root.AOS = root.AOS || {});
  const D = AOS.Data;
  const RETARGET_SECONDS = 2;

  function create() {
    return { wave: 0, nextAt: D.DEFENDER.firstWave, score: 0, cleared: 0, waves: [], retargetAt: 0 };
  }

  // Unit types of wave n: more units each wave, stronger types unlock over time, all scaled by difficulty
  // and by the number of defending players (co-op).
  function waveUnits(n, difficulty, defenders) {
    const cfg = D.DEFENDER;
    const count = Math.min(cfg.maxWaveSize * (defenders || 1), Math.max(1, Math.round((cfg.base + n * cfg.perWave) * cfg.difficulty[difficulty] * (defenders || 1))));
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

  // Players the waves fight: everyone except the wave owner.
  function defenders(state) {
    return Object.values(state.players).filter((p) => p.id !== state.waveOwner && !p.passive);
  }

  function isDefender(state, owner) {
    return owner !== state.waveOwner && !!state.players[owner] && !state.players[owner].passive;
  }

  function spawn(state, E, d) {
    d.wave++;
    d.nextAt = state.time + D.DEFENDER.interval;
    const s = state.waveStart;
    const target = nearestTarget(state, E, { x: s.x + 1, y: s.y + 1 });
    const alive = defenders(state).filter((p) => !p.defeated).length;
    const ids = [];
    for (const type of waveUnits(d.wave, state.difficulty, alive)) {
      const spot = E.freeSpotNear(state, s.x + 1, s.y + 1, 1);
      const u = E.createUnit(state, state.waveOwner, type, spot.x + 0.5, spot.y + 0.5);
      if (target) E.issueOrder(state, u, 'attack', target.x, target.y, null);
      ids.push(u.id);
    }
    d.waves.push({ n: d.wave, ids, cleared: false });
    state.events.push({ type: 'waveIncoming', wave: d.wave, count: ids.length });
  }

  // Nearest building of any defender, else the nearest defending unit.
  function nearestTarget(state, E, from) {
    let best = null, bestD = Infinity;
    for (const b of Object.values(state.buildings)) {
      if (!isDefender(state, b.owner)) continue;
      const dist = E.distToRect(from.x, from.y, b.x, b.y, b.size);
      if (dist < bestD) {
        bestD = dist;
        best = { x: b.x + Math.floor(b.size / 2), y: b.y + Math.floor(b.size / 2) };
      }
    }
    if (best) return best;
    for (const o of Object.values(state.units)) {
      if (!isDefender(state, o.owner)) continue;
      const dist = Math.hypot(o.x - from.x, o.y - from.y);
      if (dist < bestD) {
        bestD = dist;
        best = { x: Math.floor(o.x), y: Math.floor(o.y) };
      }
    }
    return best;
  }

  // Idle attackers march on to the nearest defender building, else unit.
  function retarget(state, E) {
    for (const u of Object.values(state.units)) {
      if (u.owner !== state.waveOwner || u.task !== 'idle') continue;
      const best = nearestTarget(state, E, u);
      if (best) E.issueOrder(state, u, 'attack', best.x, best.y, null);
    }
  }

  function onUnitDied(state, u) {
    if (u.owner === state.waveOwner) state.defender.score += unitPoints(u.type);
  }

  // The game ends when the last town center of the defenders falls.
  function isLost(state) {
    return !Object.values(state.buildings).some((b) => isDefender(state, b.owner) && b.type === 'town_center');
  }

  AOS.Defender = { create, tick, waveUnits, unitPoints, onUnitDied, isLost };
})(typeof self !== 'undefined' ? self : globalThis);
