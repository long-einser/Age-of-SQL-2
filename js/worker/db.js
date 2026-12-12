// SQLite interface of the game: the player's view of the world, refreshed from the engine every tick,
// plus triggers that turn the player's INSERT/UPDATE/DELETE into validated game commands.
(function (root) {
  const AOS = (root.AOS = root.AOS || {});
  const D = AOS.Data;
  const E = AOS.Engine;
  const T = AOS.SqlText;
  const YOU = D.PLAYER_YOU;
  const MAX_ROWS = 200;

  const SCHEMA = AOS.Schema.ddl() + "\nINSERT INTO sqlite_sequence (name, seq) VALUES ('units', 0), ('buildings', 0);";
  const READ_ONLY = AOS.Schema.tables.filter((t) => t.readOnly && !t.view).map((t) => t.name);
  const UNIT_COLS = AOS.Schema.columnNames('units');
  const UNIT_WRITABLE = AOS.Schema.table('units').writable;
  const BUILDING_COLS = AOS.Schema.columnNames('buildings');
  const BUILDING_WRITABLE = AOS.Schema.table('buildings').writable;
  const EVENT_COLS = AOS.Schema.columnNames('events');

  function triggers() {
    const g = 'WHEN NOT _aos_engine()';
    const list = (prefix, cols) => cols.map((c) => prefix + c).join(', ');
    let sql = '';
    for (const t of READ_ONLY) {
      for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
        sql += `CREATE TRIGGER ro_${t}_${op} BEFORE ${op} ON ${t} ${g} BEGIN SELECT _aos_deny('${t}'); END;\n`;
      }
    }
    sql += `
CREATE TRIGGER units_insert BEFORE INSERT ON units ${g} BEGIN SELECT _aos_train(NEW.type, NULL); SELECT RAISE(IGNORE); END;
CREATE TRIGGER units_update BEFORE UPDATE ON units ${g} BEGIN SELECT _aos_unit_update(${list('OLD.', UNIT_COLS)}, ${list('NEW.', UNIT_COLS)}); END;
CREATE TRIGGER units_delete BEFORE DELETE ON units ${g} BEGIN SELECT _aos_unit_delete(OLD.id); END;
CREATE TRIGGER buildings_insert AFTER INSERT ON buildings ${g} BEGIN SELECT _aos_building_insert(${list('NEW.', BUILDING_COLS)}); END;
CREATE TRIGGER buildings_update BEFORE UPDATE ON buildings ${g} BEGIN SELECT _aos_building_update(${list('OLD.', BUILDING_COLS)}, ${list('NEW.', BUILDING_COLS)}); END;
CREATE TRIGGER buildings_delete BEFORE DELETE ON buildings ${g} BEGIN SELECT _aos_building_delete(OLD.id); END;
CREATE TRIGGER production_insert BEFORE INSERT ON production ${g} BEGIN SELECT _aos_train(NEW.unit_type, NEW.building_id); SELECT RAISE(IGNORE); END;
CREATE TRIGGER production_update BEFORE UPDATE ON production ${g} BEGIN SELECT _aos_deny('production'); END;
CREATE TRIGGER production_delete BEFORE DELETE ON production ${g} BEGIN SELECT _aos_prod_delete(OLD.id); END;
CREATE TRIGGER tributes_insert BEFORE INSERT ON tributes ${g} BEGIN SELECT _aos_tribute(NEW.from_player, NEW.to_player, NEW.resource, NEW.amount); SELECT RAISE(IGNORE); END;
CREATE TRIGGER tributes_update BEFORE UPDATE ON tributes ${g} BEGIN SELECT _aos_deny('tributes'); END;
CREATE TRIGGER tributes_delete BEFORE DELETE ON tributes ${g} BEGIN SELECT _aos_deny('tributes'); END;
`;
    return sql;
  }

  class GameError extends Error {
    constructor(key, params) {
      super('AOS:' + JSON.stringify({ key, params: params || {} }));
    }
  }

  function fail(e) {
    throw new GameError(e.key, e.params);
  }

  // ---------- statement guard ----------

  const ALLOWED_START = ['SELECT', 'WITH', 'VALUES', 'INSERT', 'UPDATE', 'DELETE'];
  const READ_START = ['SELECT', 'WITH', 'VALUES'];
  const FORBIDDEN = ['PRAGMA', 'ATTACH', 'DETACH', 'VACUUM', 'CREATE', 'DROP', 'ALTER', 'BEGIN', 'COMMIT',
    'ROLLBACK', 'SAVEPOINT', 'RELEASE', 'REINDEX', 'ANALYZE', 'TRANSACTION'];

  // Returns {key, params} when the statement may not run, else null.
  function checkStatement(sql) {
    const tokens = T.tokenize(sql);
    if (!tokens.length) return null;
    const first = tokens[0].v.toUpperCase();
    if (tokens[0].t !== 'word' || !ALLOWED_START.includes(first)) return { key: 'err.statementNotAllowed', params: { keyword: tokens[0].v } };
    const writes = tokens.some((t) => t.t === 'word' && ['INSERT', 'UPDATE', 'DELETE'].includes(t.v.toUpperCase()));
    for (let k = 0; k < tokens.length; k++) {
      const tok = tokens[k];
      if (tok.t !== 'word' && tok.t !== 'ident') continue;
      const up = tok.v.toUpperCase();
      if (tok.t === 'word' && FORBIDDEN.includes(up)) return { key: 'err.statementNotAllowed', params: { keyword: tok.v } };
      if (tok.t === 'word' && up === 'REPLACE' && !(tokens[k + 1] && tokens[k + 1].v === '(')) return { key: 'err.replaceNotAllowed', params: {} };
      if (up.startsWith('_AOS_')) return { key: 'err.internalName', params: { name: tok.v } };
      if (writes && up.startsWith('SQLITE_')) return { key: 'err.internalName', params: { name: tok.v } };
    }
    return null;
  }

  // ---------- game database ----------

  class GameDb {
    // describeError turns a raw error message into the text stored in events.last_error.
    // playerId: whose view this database shows and whose commands it runs.
    constructor(SQL, state, describeError, playerId) {
      this.db = new SQL.Database();
      this.state = state;
      this.pid = playerId || YOU;
      this.describeError = describeError || ((raw) => raw);
      this.engineMode = false;
      this.pending = null;
      this.nodeRows = new Map(); // node id -> amount currently stored in the table
      this.mapRows = new Uint8Array(state.size * state.size);
      this.registerFunctions();
      this.db.exec(SCHEMA);
      this.db.exec(triggers());
      this.fillStatic();
      this.prepareSync();
      this.sync();
    }

    registerFunctions() {
      const db = this.db;
      const self = this;
      db.create_function('_aos_engine', () => (self.engineMode ? 1 : 0));
      db.create_function('_aos_deny', (table) => fail({ key: 'err.readOnlyTable', params: { table } }));
      db.create_function('_aos_train', (type, buildingId) => self.onTrain(type, buildingId));
      db.create_function('_aos_unit_update', withArity(UNIT_COLS.length * 2, (args) =>
        self.onUnitUpdate(rowObj(UNIT_COLS, args.slice(0, UNIT_COLS.length)), rowObj(UNIT_COLS, args.slice(UNIT_COLS.length)))));
      db.create_function('_aos_unit_delete', (id) => self.onUnitDelete(id));
      db.create_function('_aos_building_insert', withArity(BUILDING_COLS.length, (args) => self.onBuildingInsert(rowObj(BUILDING_COLS, args))));
      db.create_function('_aos_building_update', withArity(BUILDING_COLS.length * 2, (args) =>
        self.onBuildingUpdate(rowObj(BUILDING_COLS, args.slice(0, BUILDING_COLS.length)), rowObj(BUILDING_COLS, args.slice(BUILDING_COLS.length)))));
      db.create_function('_aos_building_delete', (id) => self.onBuildingDelete(id));
      db.create_function('_aos_prod_delete', (id) => self.onProductionDelete(id));
      db.create_function('_aos_tribute', (from, to, resource, amount) => self.onTribute(from, to, resource, amount));
      db.create_function('dist', (x1, y1, x2, y2) => Math.hypot(x2 - x1, y2 - y1));
    }

    fillStatic() {
      this.engineMode = true;
      const db = this.db;
      for (const [type, u] of Object.entries(D.UNIT_TYPES)) {
        db.run('INSERT INTO unit_types VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', [
          type, u.hp, u.attack, u.range, u.speed, u.sight, u.cost.food || 0, u.cost.wood || 0, u.cost.gold || 0,
          u.cost.stone || 0, u.trainTime, u.trainedAt,
        ]);
      }
      for (const type of E.availableBuildingTypes(this.state)) {
        const b = D.BUILDING_TYPES[type];
        db.run('INSERT INTO building_types VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', [
          type, b.size, b.hp, b.cost.food || 0, b.cost.wood || 0, b.cost.gold || 0, b.cost.stone || 0, b.buildTime,
          b.population, b.attack || 0, b.range || 0, b.trains.join(',') || null,
        ]);
      }
      for (const p of Object.values(this.state.players)) {
        db.run('INSERT INTO players VALUES (?,?,?,?,?,?)', [p.id, p.name, p.color, p.isAi ? 1 : 0, p.team, p.id === this.pid ? 1 : 0]);
      }
      db.run('INSERT INTO resources (player_id) VALUES (?)', [this.pid]);
      db.run('INSERT INTO game (time, map_size, mode, difficulty) VALUES (0, ?, ?, ?)', [this.state.size, this.state.mode, this.state.difficulty]);
      this.engineMode = false;
    }

    prepareSync() {
      const db = this.db;
      this.st = {
        unit: db.prepare('INSERT INTO units VALUES (?,?,?,?,?,?,?,?,?,?,?,?)'),
        building: db.prepare('INSERT INTO buildings VALUES (?,?,?,?,?,?,?,?,?,?,?,?)'),
        event: db.prepare(`INSERT INTO events VALUES (${EVENT_COLS.map(() => '?').join(',')})`),
        prod: db.prepare('INSERT INTO production VALUES (?,?,?,?)'),
        tribute: db.prepare('INSERT INTO tributes VALUES (?,?,?,?,?,?)'),
        nodeIns: db.prepare('INSERT INTO resource_nodes VALUES (?,?,?,?,?,?)'),
        nodeUpd: db.prepare('UPDATE resource_nodes SET amount = ? WHERE id = ?'),
        nodeDel: db.prepare('DELETE FROM resource_nodes WHERE id = ?'),
        map: db.prepare('INSERT INTO map VALUES (?,?,?)'),
        res: db.prepare('UPDATE resources SET food=?, wood=?, gold=?, stone=?, population=?, population_cap=? WHERE player_id=?'),
        time: db.prepare('UPDATE game SET time = ?, wave = ?, next_wave = ?, score = ?'),
        seq: db.prepare("UPDATE sqlite_sequence SET seq = ? WHERE name IN ('units', 'buildings')"),
      };
    }

    // Rewrites the player's view of the world from the engine state.
    sync() {
      const s = this.state;
      const st = this.st;
      const db = this.db;
      this.engineMode = true;
      db.exec('BEGIN');
      try {
        db.exec('DELETE FROM units; DELETE FROM buildings; DELETE FROM production; DELETE FROM events; DELETE FROM tributes;');
        for (const tr of s.tributes || []) {
          if (tr.from === this.pid || tr.to === this.pid) st.tribute.run([tr.id, tr.from, tr.to, tr.resource, tr.amount, tr.time]);
        }
        for (const u of Object.values(s.units)) {
          const own = u.owner === this.pid;
          if (!own && !E.isVisibleTo(s, this.pid, u)) continue;
          st.unit.run([
            u.id, u.owner, u.type, Math.floor(u.x), Math.floor(u.y), Math.ceil(u.hp),
            own ? u.task : null, own ? nullableInt(u.tx) : null, own ? nullableInt(u.ty) : null, own ? u.tid : null,
            own && u.carryAmt >= 1 ? u.carry : null, own ? Math.floor(u.carryAmt) : null,
          ]);
        }
        for (const b of Object.values(s.buildings)) {
          const own = b.owner === this.pid;
          if (!own && !E.isVisibleTo(s, this.pid, b)) continue;
          st.building.run([
            b.id, b.owner, b.type, b.x, b.y, Math.ceil(b.hp), Math.floor(b.progress * 100),
            own ? b.rallyX : null, own ? b.rallyY : null, own ? b.rallyTask : null, null, null,
          ]);
          if (own) for (const q of b.queue) st.prod.run([q.id, b.id, q.type, Math.floor(q.progress * 100)]);
        }
        for (const e of s.schedules[this.pid]) {
          st.event.run([e.name, e.every, e.enabled ? 1 : 0, e.sql, e.runs, nullableInt(e.lastRun), e.enabled ? nullableInt(e.nextRun) : null, e.lastError]);
        }
        const explored = s.explored[this.pid];
        for (const [id, amount] of this.nodeRows) {
          const node = s.nodes[id];
          if (!node) {
            st.nodeDel.run([id]);
            this.nodeRows.delete(id);
          } else if (Math.floor(node.amount) !== amount) {
            st.nodeUpd.run([Math.floor(node.amount), id]);
            this.nodeRows.set(id, Math.floor(node.amount));
          }
        }
        for (const node of Object.values(s.nodes)) {
          if (this.nodeRows.has(node.id) || !explored[node.y * s.size + node.x]) continue;
          st.nodeIns.run([node.id, node.type, node.resource, node.x, node.y, Math.floor(node.amount)]);
          this.nodeRows.set(node.id, Math.floor(node.amount));
        }
        for (let i = 0; i < explored.length; i++) {
          if (!explored[i] || this.mapRows[i]) continue;
          this.mapRows[i] = 1;
          st.map.run([i % s.size, Math.floor(i / s.size), D.TERRAIN[s.terrain[i]]]);
        }
        const r = s.players[this.pid].res;
        const pop = E.populationOf(s, this.pid);
        st.res.run([Math.floor(r.food), Math.floor(r.wood), Math.floor(r.gold), Math.floor(r.stone), pop.pop, pop.cap, this.pid]);
        const d = s.defender;
        st.time.run([Math.floor(s.time), d ? d.wave : null, d ? Math.ceil(d.nextAt - s.time) : null, d ? d.score : null]);
        st.seq.run([s.nextId - 1]);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      } finally {
        this.engineMode = false;
      }
    }

    // ---------- trigger callbacks (run while a player command executes) ----------

    requirePending() {
      if (!this.pending) fail({ key: 'err.noCommand' });
      return this.pending;
    }

    onTrain(type, buildingId) {
      const p = this.requirePending();
      const choice = E.chooseTrainingBuilding(this.state, this.pid, type, buildingId == null ? null : buildingId, p.reserved, p.queueAdd);
      if (choice.error) fail(choice.error);
      addCost(p.reserved, D.UNIT_TYPES[type].cost);
      p.queueAdd[choice.building.id] = (p.queueAdd[choice.building.id] || 0) + 1;
      p.trains.push({ type, buildingId: choice.building.id });
      return 1;
    }

    onUnitUpdate(oldRow, newRow) {
      const p = this.requirePending();
      const u = this.state.units[oldRow.id];
      if (!u || u.owner !== this.pid) fail({ key: 'err.notYourUnit', params: { id: oldRow.id } });
      for (const col of UNIT_COLS) {
        if (!UNIT_WRITABLE.includes(col) && !sameValue(oldRow[col], newRow[col])) {
          fail({ key: 'err.readOnlyColumn', params: { column: col, table: 'units', writable: UNIT_WRITABLE.join(', ') } });
        }
      }
      const task = newRow.task == null ? 'idle' : String(newRow.task).toLowerCase();
      const tid = newRow.target_id == null ? null : Number(newRow.target_id);
      const e = E.validateOrder(this.state, this.pid, u, task, numOrNull(newRow.target_x), numOrNull(newRow.target_y), tid, p.placedIds);
      if (e) fail(e);
      p.orders.set(u.id, { task, tx: numOrNull(newRow.target_x), ty: numOrNull(newRow.target_y), tid });
      return 1;
    }

    onTribute(from, to, resource, amount) {
      const p = this.requirePending();
      if (from != null && from !== this.pid) fail({ key: 'err.tributeFrom' });
      const res = resource == null ? '' : String(resource).toLowerCase();
      const e = E.validateTribute(this.state, this.pid, Number(to), res, Number(amount), p.reserved);
      if (e) fail(e);
      addCost(p.reserved, { [res]: Number(amount) });
      p.tributes.push({ to: Number(to), resource: res, amount: Number(amount) });
      return 1;
    }

    onUnitDelete(id) {
      const p = this.requirePending();
      const u = this.state.units[id];
      if (!u || u.owner !== this.pid) fail({ key: 'err.notYourUnit', params: { id } });
      p.kills.add(id);
      return 1;
    }

    onBuildingInsert(row) {
      const s = this.state;
      const p = this.requirePending();
      if (row.owner !== this.pid) fail({ key: 'err.ownerFixed' });
      if (row.hp != null || (row.progress != null && row.progress !== 0)) fail({ key: 'err.insertColumns', params: { columns: 'type, x, y, near_x, near_y, rally_x, rally_y, rally_task' } });
      if (row.id < s.nextId || p.placedIds.includes(row.id)) fail({ key: 'err.idAuto' });
      const type = String(row.type);
      const e = E.validateBuildingType(s, this.pid, type, p.reserved, p.places);
      if (e) fail(e);
      let spot = { x: row.x, y: row.y };
      if (row.x == null && row.y == null) {
        if ((row.near_x == null) !== (row.near_y == null)) fail({ key: 'err.bothCoords' });
        const center = row.near_x != null ? { x: Math.floor(numOrNull(row.near_x)), y: Math.floor(numOrNull(row.near_y)) } : E.homeOf(s, this.pid);
        spot = center && E.findBuildSpot(s, this.pid, type, center, p.places);
        if (!spot) fail({ key: 'err.noBuildSpot', params: { what: type } });
      } else {
        const f = E.validateFootprint(s, this.pid, type, row.x, row.y, p.places);
        if (f) fail(f);
      }
      addCost(p.reserved, D.BUILDING_TYPES[type].cost);
      p.places.push({ id: row.id, type, x: spot.x, y: spot.y, size: D.BUILDING_TYPES[type].size });
      p.placedIds.push(row.id);
      if (row.rally_x != null || row.rally_y != null || row.rally_task != null) p.rally.set(row.id, rallyOf(s, row));
      return 1;
    }

    onBuildingUpdate(oldRow, newRow) {
      const p = this.requirePending();
      const b = this.state.buildings[oldRow.id];
      const pending = p.placedIds.includes(oldRow.id);
      if (!pending && (!b || b.owner !== this.pid)) fail({ key: 'err.notYourBuilding', params: { id: oldRow.id } });
      for (const col of BUILDING_COLS) {
        if (!BUILDING_WRITABLE.includes(col) && !sameValue(oldRow[col], newRow[col])) {
          fail({ key: 'err.readOnlyColumn', params: { column: col, table: 'buildings', writable: BUILDING_WRITABLE.join(', ') } });
        }
      }
      p.rally.set(oldRow.id, rallyOf(this.state, newRow));
      return 1;
    }

    onBuildingDelete(id) {
      const p = this.requirePending();
      const b = this.state.buildings[id];
      if (!b || b.owner !== this.pid) fail({ key: 'err.notYourBuilding', params: { id } });
      p.demolish.add(id);
      return 1;
    }

    onProductionDelete(id) {
      const p = this.requirePending();
      const found = E.findProduction(this.state, id);
      if (!found || found.building.owner !== this.pid) fail({ key: 'err.noSuchProduction', params: { id } });
      p.cancels.add(id);
      return 1;
    }

    // ---------- player commands ----------

    // Runs SQL atomically: typed by the player (a string) or an event body (a list of statements).
    // Returns {ok, results, summary} or {ok:false, error, statementIndex, results}.
    execute(sql, fromEvent) {
      const db = this.db;
      const results = [];
      const pieces = Array.isArray(sql) ? sql : T.splitStatements(sql);
      this.pending = newPending();
      db.exec('SAVEPOINT player_cmd');
      let index = 0;
      try {
        for (const piece of pieces) {
          const ev = T.parseEventCommand(piece);
          if (ev) {
            if (ev.error) fail(ev.error);
            if (fromEvent) fail({ key: 'err.eventNested' });
            results.push(this.eventCommand(ev, piece));
          } else {
            for (const stmt of db.iterateStatements(piece)) {
              try {
                results.push(this.runStatement(stmt));
              } finally {
                stmt.free();
              }
            }
          }
          index++;
        }
        db.exec('RELEASE player_cmd');
      } catch (e) {
        db.exec('ROLLBACK TO player_cmd; RELEASE player_cmd');
        this.pending = null;
        this.sync();
        return { ok: false, error: String(e && e.message ? e.message : e), statementIndex: index, results };
      }
      const summary = this.apply(this.pending);
      this.pending = null;
      this.sync();
      return { ok: true, results, summary };
    }

    // Read-only queries for the live table views: never change the game and are not counted as commands.
    peek(sql) {
      const db = this.db;
      const results = [];
      db.exec('SAVEPOINT peek');
      try {
        for (const piece of T.splitStatements(sql)) {
          const writes = T.tokenize(piece).some((tok) => tok.t === 'word' && ['INSERT', 'UPDATE', 'DELETE'].includes(tok.v.toUpperCase()));
          if (writes || T.parseEventCommand(piece) || !READ_START.includes(firstWord(piece))) fail({ key: 'err.peekReadOnly' });
          for (const stmt of db.iterateStatements(piece)) {
            try {
              const r = this.runStatement(stmt);
              if (r.kind !== 'rows') fail({ key: 'err.peekReadOnly' });
              results.push(r);
            } finally {
              stmt.free();
            }
          }
        }
        return { ok: true, results };
      } catch (e) {
        return { ok: false, error: String(e && e.message ? e.message : e), results };
      } finally {
        db.exec('ROLLBACK TO peek; RELEASE peek');
      }
    }

    // ---------- events (MySQL-style scheduled SQL) ----------

    eventCommand(ev, text) {
      const s = this.state;
      const p = this.pending;
      if (!p.schedules) p.schedules = s.schedules[this.pid].map((e) => Object.assign({}, e));
      const list = p.schedules;
      if (ev.kind === 'show') {
        const columns = ['name', 'every_seconds', 'enabled', 'runs', 'last_error', 'sql'];
        const rows = list.map((e) => [e.name, e.every, e.enabled ? 1 : 0, e.runs, e.lastError, e.sql]);
        return { kind: 'rows', sql: text, columns, rows, total: rows.length };
      }
      const index = list.findIndex((e) => e.name.toLowerCase() === ev.name.toLowerCase());
      const existing = index >= 0 ? list[index] : null;
      if (ev.kind !== 'create' && !existing) {
        if (ev.ifExists) return eventResult(text, 0);
        fail({ key: 'err.noSuchEvent', params: { name: ev.name } });
      }
      if (ev.kind === 'drop') {
        list.splice(index, 1);
        p.eventChanges.push({ op: 'drop', name: ev.name });
        return eventResult(text, 1);
      }
      if (ev.every != null && (!Number.isInteger(ev.every) || ev.every < D.EVENT_MIN_SECONDS)) {
        fail({ key: 'err.eventInterval', params: { min: D.EVENT_MIN_SECONDS } });
      }
      if (ev.body) this.checkEventBody(ev.body);
      if (ev.kind === 'create') {
        if (existing) {
          if (ev.ifNotExists) return eventResult(text, 0);
          fail({ key: 'err.eventExists', params: { name: ev.name } });
        }
        if (list.length >= D.EVENT_MAX) fail({ key: 'err.eventLimit', params: { max: D.EVENT_MAX } });
        if (E.modeRules(s).eventsNeedTownHall && !hasTownHall(s, this.pid)) fail({ key: 'err.eventNeedsTownHall' });
        list.push({
          name: ev.name, every: ev.every, enabled: ev.enabled !== false, sql: ev.bodyText, body: ev.body,
          runs: 0, lastRun: null, nextRun: s.time + ev.every, lastError: null, reported: null,
        });
        p.eventChanges.push({ op: 'create', name: ev.name });
        return eventResult(text, 1);
      }
      if (ev.every != null) existing.every = ev.every;
      if (ev.body) {
        existing.body = ev.body;
        existing.sql = ev.bodyText;
      }
      if (ev.enabled != null) existing.enabled = ev.enabled;
      if (ev.every != null || ev.enabled) existing.nextRun = s.time + existing.every;
      p.eventChanges.push({ op: 'alter', name: existing.name });
      return eventResult(text, 1);
    }

    // Compiles each body statement now so typos surface when the event is created, not on every run.
    checkEventBody(body) {
      for (const piece of body) {
        if (T.parseEventCommand(piece)) fail({ key: 'err.eventNested' });
        const blocked = checkStatement(piece);
        if (blocked) fail(blocked);
        this.db.prepare(piece).free();
      }
    }

    // Runs due events; called once per tick after the simulation step.
    runSchedules() {
      const s = this.state;
      if (!s.schedules[this.pid].length || s.result) return;
      const rules = E.modeRules(s);
      if (rules.eventsNeedTownHall && !hasTownHall(s, this.pid)) {
        if (!s.schedulesBlocked[this.pid]) s.events.push({ type: 'eventsPaused', owner: this.pid });
        s.schedulesBlocked[this.pid] = true;
        return;
      }
      if (s.schedulesBlocked[this.pid]) {
        s.schedulesBlocked[this.pid] = false;
        s.events.push({ type: 'eventsResumed', owner: this.pid });
      }
      const stats = s.stats[this.pid];
      let fresh = false;
      for (const e of s.schedules[this.pid].slice()) {
        if (!e.enabled || s.time < e.nextRun || !s.schedules[this.pid].includes(e)) continue;
        // The tables lag behind the engine until the next sync; events must see the current state.
        if (!fresh) this.sync();
        fresh = true;
        e.nextRun = s.time + e.every;
        const res = s.players[this.pid].res;
        // Every run or skip goes to the UI's command log.
        const logRun = (ok, error, ms, skipped) =>
          s.events.push({ type: 'eventRun', owner: this.pid, name: e.name, sql: e.sql, time: s.time, ok, error, ms, skipped });
        if (rules.eventGold && res.gold < rules.eventGold) {
          const raw = 'AOS:' + JSON.stringify({ key: 'err.eventNoGold', params: { name: e.name, gold: rules.eventGold } });
          this.reportEventError(e, raw);
          logRun(false, raw, 0, true);
          continue;
        }
        const started = Date.now();
        const r = this.execute(e.body, true);
        stats.eventRuns = (stats.eventRuns || 0) + 1;
        logRun(r.ok, r.ok ? null : r.error, Date.now() - started, false);
        if (!r.ok) {
          this.reportEventError(e, r.error);
          continue;
        }
        if (rules.eventGold) res.gold -= rules.eventGold;
        e.runs++;
        e.lastRun = s.time;
        e.reported = null;
      }
    }

    // The message goes out on the first failure and whenever the error text changes; the table always shows the last error.
    reportEventError(e, raw) {
      e.lastError = this.describeError(raw);
      if (e.reported === raw) return;
      e.reported = raw;
      this.state.events.push({ type: 'eventFailed', owner: this.pid, name: e.name, error: raw });
    }

    runStatement(stmt) {
      const text = stmt.getSQL().trim();
      const blocked = checkStatement(text);
      if (blocked) throw new GameError(blocked.key, blocked.params);
      const columns = stmt.getColumnNames();
      if (!columns.length) {
        stmt.step();
        return { kind: 'write', sql: text, verb: firstWord(text), changes: this.db.getRowsModified() };
      }
      const rows = [];
      let total = 0;
      while (stmt.step()) {
        if (total < MAX_ROWS) rows.push(stmt.get());
        total++;
      }
      return { kind: 'rows', sql: text, columns, rows, total };
    }

    apply(p) {
      const s = this.state;
      const summary = {
        orders: {}, placed: [], placedAt: [], trained: {}, cancelled: p.cancels.size, killed: p.kills.size, demolished: p.demolish.size,
        rally: p.rally.size, autoBuilders: 0, events: p.eventChanges, tributes: p.tributes,
      };
      for (const tr of p.tributes) E.sendTribute(s, this.pid, tr.to, tr.resource, tr.amount);
      for (const pl of p.places) {
        E.placeBuilding(s, this.pid, pl.type, pl.x, pl.y, pl.id);
        summary.placed.push(pl.type);
        summary.placedAt.push({ id: pl.id, type: pl.type, x: pl.x, y: pl.y });
      }
      for (const [bid, r] of p.rally) {
        const b = s.buildings[bid];
        if (b) {
          b.rallyX = r.x;
          b.rallyY = r.y;
          b.rallyTask = r.task;
        }
      }
      for (const [id, o] of p.orders) {
        const u = s.units[id];
        if (!u) continue;
        E.issueOrder(s, u, o.task, o.tx, o.ty, o.tid);
        summary.orders[o.task] = (summary.orders[o.task] || 0) + 1;
      }
      if (E.modeRules(s).assist) summary.autoBuilders = this.assignBuilders(p);
      if (p.schedules) s.schedules[this.pid] = p.schedules;
      for (const t of p.trains) {
        const b = s.buildings[t.buildingId];
        if (!b) continue;
        E.enqueue(s, this.pid, t.type, b);
        summary.trained[t.type] = (summary.trained[t.type] || 0) + 1;
      }
      for (const id of p.cancels) E.cancelProduction(s, id);
      for (const id of p.kills) if (s.units[id]) s.units[id].hp = 0;
      for (const id of p.demolish) {
        const b = s.buildings[id];
        if (!b) continue;
        if (b.progress === 0) E.refund(s, this.pid, D.BUILDING_TYPES[b.type].cost);
        b.hp = 0;
      }
      return summary;
    }

    // New foundations without a builder from this command get the nearest idle (else gathering) villager.
    assignBuilders(p) {
      const s = this.state;
      const ordered = [...p.orders.values()];
      if (ordered.some((o) => o.task === 'build' && o.tid == null)) return 0;
      let count = 0;
      for (const pl of p.places) {
        if (ordered.some((o) => o.task === 'build' && o.tid === pl.id)) continue;
        const b = s.buildings[pl.id];
        const v = b && E.nearestBuilder(s, this.pid, b, (u) => !p.orders.has(u.id) || p.orders.get(u.id).task !== 'build');
        if (!v) continue;
        E.issueOrder(s, v, 'build', null, null, b.id);
        p.orders.set(v.id, { task: 'build', tid: b.id });
        count++;
      }
      return count;
    }

    close() {
      for (const st of Object.values(this.st)) st.free();
      this.db.close();
    }
  }

  function newPending() {
    return {
      reserved: { food: 0, wood: 0, gold: 0, stone: 0 },
      queueAdd: {},
      trains: [],
      orders: new Map(),
      places: [],
      placedIds: [],
      kills: new Set(),
      demolish: new Set(),
      cancels: new Set(),
      rally: new Map(),
      schedules: null,
      eventChanges: [],
      tributes: [],
    };
  }

  function hasTownHall(state, owner) {
    return Object.values(state.buildings).some((b) => b.owner === owner && b.type === 'town_hall' && b.progress >= 1);
  }

  function eventResult(sql, changes) {
    return { kind: 'write', sql, verb: firstWord(sql) + ' EVENT', changes };
  }

  function rallyOf(state, row) {
    if ((row.rally_x == null) !== (row.rally_y == null)) fail({ key: 'err.bothCoords' });
    const task = row.rally_task == null ? null : String(row.rally_task).toLowerCase();
    if (task != null && !D.RALLY_TASKS.includes(task)) fail({ key: 'err.rallyTask', params: { task, list: D.RALLY_TASKS.join(', ') } });
    if (row.rally_x == null) return { x: null, y: null, task };
    const x = Number(row.rally_x), y = Number(row.rally_y);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= state.size || y >= state.size) {
      fail({ key: 'err.outsideMap', params: { size: state.size } });
    }
    return { x, y, task };
  }

  function addCost(reserved, cost) {
    for (const r of D.RESOURCES) reserved[r] += cost[r] || 0;
  }

  // sql.js registers a function with fn.length arguments, so variadic wrappers need explicit parameters.
  function withArity(n, fn) {
    const params = Array.from({ length: n }, (_, i) => 'a' + i).join(',');
    return new Function('fn', `return function (${params}) { return fn(Array.prototype.slice.call(arguments)); };`)(fn);
  }

  function rowObj(cols, values) {
    const o = {};
    cols.forEach((c, i) => (o[c] = values[i]));
    return o;
  }

  function sameValue(a, b) {
    return a === b || (a == null && b == null) || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-9);
  }

  function numOrNull(v) {
    if (v == null) return null;
    const n = Number(v);
    if (!Number.isFinite(n)) fail({ key: 'err.notANumber', params: { value: String(v) } });
    return n;
  }

  function nullableInt(v) {
    return v == null ? null : Math.floor(v);
  }

  function firstWord(sql) {
    const t = T.tokenize(sql).find((x) => x.t === 'word');
    return t ? t.v.toUpperCase() : '';
  }

  AOS.GameDb = GameDb;
  AOS.SqlGuard = { checkStatement };
})(typeof self !== 'undefined' ? self : globalThis);
