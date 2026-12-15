// One running game: simulation step, per-player databases and per-player snapshots.
// Used by the browser worker (one player) and by the LAN server's game thread (many players and spectators).
(function (root) {
  const AOS = (root.AOS = root.AOS || {});
  const D = AOS.Data;
  const E = AOS.Engine;
  const SPECTATOR = 0;
  // Events only the owner hears about; everything else (shots, deaths, waves, defeats) goes to every view.
  const PRIVATE_EVENTS = new Set(['eventsPaused', 'eventsResumed', 'eventRun', 'eventFailed', 'placed', 'trained', 'underAttack', 'stuck', 'noDropoff', 'noResource', 'built', 'repaired', 'repairNoRes', 'tributeSent', 'tributeReceived']);

  class Session {
    // humans: player ids that get an own database. describeError(raw, pid) turns an error into the text of events.last_error.
    constructor(SQL, state, humans, describeError) {
      this.state = state;
      this.dbs = new Map();
      for (const pid of humans) this.dbs.set(pid, new AOS.GameDb(SQL, state, (raw) => describeError(raw, pid), pid));
      this.views = new Map(); // pid -> { amounts, lastObjectives }
      this.pendingEvents = [];
    }

    close() {
      for (const db of this.dbs.values()) db.close();
      this.dbs.clear();
    }

    step(speed) {
      const s = this.state;
      // High speeds run several small steps, so units never jump past their targets.
      const total = D.TICK_SECONDS * speed;
      const steps = Math.ceil(total / D.MAX_STEP_SECONDS);
      for (let i = 0; i < steps && !s.result; i++) {
        E.tick(s, total / steps);
        AOS.AI.tick(s);
        for (const db of this.dbs.values()) db.runSchedules();
      }
      for (const db of this.dbs.values()) db.sync();
    }

    execute(pid, sql) {
      const stats = this.state.stats[pid];
      const result = this.dbs.get(pid).execute(sql);
      stats.commands = (stats.commands || 0) + 1;
      if (!result.ok) stats.failed = (stats.failed || 0) + 1;
      return result;
    }

    peek(pid, sql) {
      return this.dbs.get(pid).peek(sql);
    }

    // Takes the events of the last step; call once before building the snapshots of that step.
    collectEvents() {
      this.pendingEvents = this.state.events.splice(0);
    }

    initMessage(pid) {
      const s = this.state;
      const view = { amounts: new Map(), lastObjectives: -1 };
      for (const n of Object.values(s.nodes)) view.amounts.set(n.id, Math.floor(n.amount));
      this.views.set(pid, view);
      return {
        type: 'init',
        me: pid,
        size: s.size,
        terrain: s.terrain,
        nodes: Object.values(s.nodes).map((n) => [n.id, n.type, n.x, n.y, n.amount, n.max, n.variant]),
        players: s.players,
        missionId: s.missionId,
        mode: s.mode,
        difficulty: s.difficulty,
        time: s.time,
        multiplayer: s.multiplayer,
      };
    }

    // pid SPECTATOR sees the whole map and every unit, but no orders.
    snapshot(pid, paused) {
      const s = this.state;
      const view = this.views.get(pid);
      const spectator = pid === SPECTATOR;
      const sees = (e) => spectator || e.owner === pid || E.isVisibleTo(s, pid, e);
      const units = [];
      for (const u of Object.values(s.units)) {
        if (!sees(u)) continue;
        const own = u.owner === pid;
        units.push({
          id: u.id, owner: u.owner, type: u.type, x: u.x, y: u.y, hp: u.hp, maxHp: D.UNIT_TYPES[u.type].hp,
          anim: u.anim, dir: u.dir, carry: u.carryAmt >= 1 ? u.carry : null, task: own ? u.task : null,
          tid: own ? u.tid : null, tx: own ? u.tx : null, ty: own ? u.ty : null,
        });
      }
      const buildings = [];
      for (const b of Object.values(s.buildings)) {
        if (!sees(b)) continue;
        const own = b.owner === pid;
        buildings.push({
          id: b.id, owner: b.owner, type: b.type, x: b.x, y: b.y, size: b.size, hp: b.hp, maxHp: D.BUILDING_TYPES[b.type].hp,
          progress: b.progress, food: b.food, rallyX: own ? b.rallyX : null, rallyY: own ? b.rallyY : null,
          queue: own ? b.queue.map((q) => ({ id: q.id, type: q.type, progress: q.progress })) : [],
        });
      }
      const nodes = [];
      for (const n of Object.values(s.nodes)) {
        const amount = Math.floor(n.amount);
        if (view.amounts.get(n.id) !== amount) {
          view.amounts.set(n.id, amount);
          nodes.push([n.id, amount]);
        }
      }
      let objectives = null;
      if (s.objectives.length && Math.floor(s.time) !== view.lastObjectives) {
        view.lastObjectives = Math.floor(s.time);
        objectives = s.objectives.map((o) => Object.assign({}, o, E.objectiveProgress(s, o)));
      }
      const player = s.players[pid];
      const pop = player ? E.populationOf(s, pid) : { pop: 0, cap: 0 };
      const stats = s.stats[pid] || {};
      const all = new Uint8Array(s.size * s.size).fill(1);
      return {
        type: 'snap',
        time: s.time,
        paused,
        result: spectator ? (s.result ? 'ended' : null) : E.resultFor(s, pid),
        winners: s.winners || null,
        defeated: !!(player && player.defeated),
        res: Object.assign({}, player ? player.res : {}, { pop: pop.pop, popCap: pop.cap }),
        units,
        buildings,
        nodes,
        visible: spectator ? all : s.visible[pid].slice(),
        explored: spectator ? all : s.explored[pid].slice(),
        events: this.pendingEvents.filter((e) => spectator || !PRIVATE_EVENTS.has(e.type) || e.owner === pid),
        counters: { commands: stats.commands || 0, eventRuns: stats.eventRuns || 0 },
        objectives,
        defender: s.defender ? { wave: s.defender.wave, nextIn: Math.max(0, Math.ceil(s.defender.nextAt - s.time)), score: s.defender.score, cleared: s.defender.cleared } : null,
        stats: s.result || (player && player.defeated) ? s.stats : null,
      };
    }
  }

  AOS.Session = { Session, SPECTATOR, PRIVATE_EVENTS };
})(typeof self !== 'undefined' ? self : globalThis);
