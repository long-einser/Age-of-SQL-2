const test = require('node:test');
const assert = require('node:assert');
const { newGame, errorKey, loadGame } = require('./helpers');

const rich = { food: 5000, wood: 5000, gold: 5000, stone: 5000 };

function giveTownHall(g) {
  const s = g.state;
  const home = g.AOS.Engine.homeOf(s, 1);
  const spot = g.AOS.Engine.findBuildSpot(s, 1, 'town_hall', home);
  const b = g.AOS.Engine.createBuilding(s, 1, 'town_hall', spot.x, spot.y);
  b.progress = 1;
  b.hp = g.AOS.Data.BUILDING_TYPES.town_hall.hp;
  g.db.sync();
  return b;
}

function eventMessages(g, type) {
  return g.events.filter((e) => e.type === type);
}

// ---------- automatic placement ----------

test('INSERT without x and y finds an explored free spot near the town center', async () => {
  const g = await newGame();
  const r = g.run("INSERT INTO buildings (type) VALUES ('house'), ('house')");
  assert.ok(r.ok, r.error);
  assert.strictEqual(r.summary.placedAt.length, 2);
  const tc = g.query("SELECT x, y FROM buildings WHERE type = 'town_center' AND owner = 1").rows[0];
  const houses = g.query("SELECT x, y FROM buildings WHERE type = 'house'").rows;
  assert.strictEqual(houses.length, 2);
  for (const [x, y] of houses) {
    assert.ok(Math.hypot(x - tc[0], y - tc[1]) < 12, `house at ${x},${y} is far from the town center`);
    for (let ty = y; ty < y + 2; ty++) for (let tx = x; tx < x + 2; tx++) assert.ok(g.state.explored[1][ty * g.state.size + tx]);
  }
  const [a, b] = houses;
  const apart = Math.abs(a[0] - b[0]) >= 3 || Math.abs(a[1] - b[1]) >= 3;
  assert.ok(apart, 'two houses placed in one command keep a free margin between them');
});

test('near_x and near_y choose another search center and are insert-only', async () => {
  const g = await newGame({ seed: 7 });
  const tc = g.query("SELECT x, y FROM buildings WHERE type = 'town_center' AND owner = 1").rows[0];
  const nx = tc[0] + 6, ny = tc[1] + 6;
  const r = g.run(`INSERT INTO buildings (type, near_x, near_y) VALUES ('house', ${nx}, ${ny})`);
  assert.ok(r.ok, r.error);
  const p = r.summary.placedAt[0];
  assert.ok(Math.hypot(p.x - nx, p.y - ny) < 10);
  assert.strictEqual(errorKey(g.run("UPDATE buildings SET near_x = 3 WHERE type = 'house'")), 'err.readOnlyColumn');
  assert.strictEqual(errorKey(g.run("INSERT INTO buildings (type, near_x) VALUES ('house', 3)")), 'err.bothCoords');
});

// ---------- views ----------

test('shortcut views show the right rows and cannot be written', async () => {
  const g = await newGame();
  assert.strictEqual(g.query('SELECT COUNT(*) FROM my_units').rows[0][0], 3);
  assert.strictEqual(g.query('SELECT COUNT(*) FROM idle_villagers').rows[0][0], 3);
  assert.strictEqual(g.query('SELECT COUNT(*) FROM my_buildings').rows[0][0], 1);
  assert.strictEqual(g.query('SELECT COUNT(*) FROM enemies WHERE owner = 1').rows[0][0], 0);
  assert.strictEqual(g.query('SELECT COUNT(*) FROM enemy_buildings WHERE owner = 1').rows[0][0], 0);
  assert.ok(g.run("UPDATE units SET task = 'wood' WHERE id IN (SELECT id FROM idle_villagers)").ok);
  assert.strictEqual(g.query('SELECT COUNT(*) FROM idle_villagers').rows[0][0], 0);
  assert.strictEqual(g.run("UPDATE my_units SET task = 'idle'").ok, false);
});

// ---------- rally task ----------

test('rally_task gives new villagers their work', async () => {
  const g = await newGame();
  assert.strictEqual(errorKey(g.run("UPDATE buildings SET rally_task = 'fly' WHERE type = 'town_center'")), 'err.rallyTask');
  assert.ok(g.run("UPDATE buildings SET rally_task = 'wood' WHERE type = 'town_center' AND owner = 1").ok);
  assert.strictEqual(g.query("SELECT rally_task FROM my_buildings WHERE type = 'town_center'").rows[0][0], 'wood');
  const r = g.run("INSERT INTO units (type) VALUES ('villager')");
  assert.ok(r.ok, r.error);
  g.step(30);
  const fresh = g.query("SELECT task FROM my_units ORDER BY id DESC LIMIT 1").rows[0][0];
  assert.strictEqual(fresh, 'wood');
});

// ---------- automatic builders and return to old work ----------

test('a new foundation gets the nearest villager, who returns to the old work afterwards (standard)', async () => {
  const g = await newGame({ mode: 'standard' });
  assert.ok(g.run("UPDATE units SET task = 'wood' WHERE owner = 1").ok);
  g.step(5);
  const r = g.run("INSERT INTO buildings (type) VALUES ('house')");
  assert.ok(r.ok, r.error);
  assert.strictEqual(r.summary.autoBuilders, 1);
  const builder = Object.values(g.state.units).find((u) => u.task === 'build');
  assert.ok(builder);
  g.step(60);
  assert.strictEqual(g.query("SELECT progress FROM buildings WHERE type = 'house'").rows[0][0], 100);
  assert.strictEqual(g.state.units[builder.id].task, 'wood');
});

test('villagers sent to gather in the same command can still become automatic builders', async () => {
  const g = await newGame({ mode: 'standard' });
  const r = g.run("UPDATE units SET task = 'wood' WHERE owner = 1; INSERT INTO buildings (type) VALUES ('house'), ('house')");
  assert.ok(r.ok, r.error);
  assert.strictEqual(r.summary.autoBuilders, 2);
  const builders = Object.values(g.state.units).filter((u) => u.task === 'build');
  assert.strictEqual(new Set(builders.map((u) => u.tid)).size, 2);
  assert.ok(builders.every((u) => u.resume && u.resume.task === 'wood'));
});

test('an idle villager is preferred as automatic builder', async () => {
  const g = await newGame({ mode: 'hardcore' });
  const ids = g.query('SELECT id FROM my_units ORDER BY id').rows.map((r) => r[0]);
  assert.ok(g.run(`UPDATE units SET task = 'wood' WHERE id IN (${ids[0]}, ${ids[1]})`).ok);
  g.run("INSERT INTO buildings (type) VALUES ('house')");
  assert.strictEqual(g.state.units[ids[2]].task, 'build');
});

test('no automatic builder when the player names one, and none in ultra', async () => {
  const g = await newGame({ mode: 'standard' });
  const r = g.run("INSERT INTO buildings (type) VALUES ('house'); UPDATE units SET task = 'build', target_id = last_insert_rowid() WHERE id = (SELECT MIN(id) FROM my_units)");
  assert.ok(r.ok, r.error);
  assert.strictEqual(r.summary.autoBuilders, 0);
  assert.strictEqual(Object.values(g.state.units).filter((u) => u.task === 'build').length, 1);

  const u = await newGame({ mode: 'ultra' });
  const r2 = u.run("INSERT INTO buildings (type) VALUES ('house')");
  assert.ok(r2.ok, r2.error);
  assert.strictEqual(r2.summary.autoBuilders, 0);
  assert.strictEqual(Object.values(u.state.units).filter((x) => x.task === 'build').length, 0);
});

test('after an attack order villagers return to gathering in hardcore, but go idle in nightmare', async () => {
  for (const [mode, expected] of [['hardcore', 'wood'], ['nightmare', 'idle']]) {
    const g = await newGame({ mode });
    g.run("UPDATE units SET task = 'wood' WHERE owner = 1");
    g.step(2);
    const v = Object.values(g.state.units).find((x) => x.owner === 1);
    g.AOS.Engine.issueOrder(g.state, v, 'attack', null, null, 999999);
    g.step(1);
    assert.strictEqual(v.task, expected, mode);
  }
});

// ---------- town hall ----------

test('the town hall is buildable in every mode and unique', async () => {
  const s = await newGame({ mode: 'standard' });
  assert.ok(s.run("INSERT INTO buildings (type) VALUES ('town_hall')").ok);
  assert.strictEqual(s.query("SELECT COUNT(*) FROM building_types WHERE type = 'town_hall'").rows[0][0], 1);

  const h = await newGame({ mode: 'hardcore' });
  Object.assign(h.state.players[1].res, rich);
  assert.ok(h.run("INSERT INTO buildings (type) VALUES ('town_hall')").ok);
  assert.strictEqual(errorKey(h.run("INSERT INTO buildings (type) VALUES ('town_hall')")), 'err.maxPerPlayer');
  assert.strictEqual(errorKey(h.run("INSERT INTO buildings (type) VALUES ('town_hall'), ('town_hall')")), 'err.maxPerPlayer');

});

test('only in standard mode a finished town hall adds 5 gold every 30 seconds', async () => {
  for (const [mode, perRound] of [['standard', 5], ['hardcore', 0]]) {
    const g = await newGame({ mode });
    giveTownHall(g);
    const gold = g.state.players[1].res.gold;
    g.step(29.5);
    assert.strictEqual(g.state.players[1].res.gold, gold, mode);
    g.step(31);
    assert.strictEqual(g.state.players[1].res.gold, gold + 2 * perRound, mode);
  }
});

// ---------- events ----------

test('statement splitting keeps an event body together', async () => {
  const { SqlText } = loadGame();
  const parts = SqlText.splitStatements(
    "CREATE EVENT a ON SCHEDULE EVERY 5 SECOND DO BEGIN UPDATE units SET task = CASE WHEN id > 3 THEN 'wood' ELSE 'food' END; SELECT 1; END; SELECT 'x;y';",
  );
  assert.strictEqual(parts.length, 2);
  const ev = SqlText.parseEventCommand(parts[0]);
  assert.strictEqual(ev.name, 'a');
  assert.strictEqual(ev.every, 5);
  assert.strictEqual(ev.body.length, 2);
});

test('an event runs on its schedule in game time and keeps idle villagers busy', async () => {
  const g = await newGame({ mode: 'standard' });
  const r = g.run("CREATE EVENT busy ON SCHEDULE EVERY 3 SECOND DO UPDATE units SET task = 'wood' WHERE id IN (SELECT id FROM idle_villagers)");
  assert.ok(r.ok, r.error);
  assert.strictEqual(r.summary.events[0].op, 'create');
  assert.strictEqual(g.query('SELECT COUNT(*) FROM idle_villagers').rows[0][0], 3);
  g.step(2);
  assert.strictEqual(g.query('SELECT runs FROM events').rows[0][0], 0);
  g.step(1.5);
  assert.strictEqual(g.query('SELECT COUNT(*) FROM idle_villagers').rows[0][0], 0);
  g.step(6.2);
  const row = g.query("SELECT name, every_seconds, enabled, runs FROM events").rows[0];
  assert.deepStrictEqual(row, ['busy', 3, 1, 3]);
  assert.strictEqual(g.state.stats[1].eventRuns, 3);
});

test('event management: ALTER, DROP, IF EXISTS, SHOW EVENTS and limits', async () => {
  const g = await newGame({ mode: 'standard' });
  assert.ok(g.run("CREATE EVENT e1 ON SCHEDULE EVERY 2 SECOND DO BEGIN SELECT 1; SELECT 2; END").ok);
  assert.strictEqual(errorKey(g.run('CREATE EVENT e1 ON SCHEDULE EVERY 2 SECOND DO SELECT 1')), 'err.eventExists');
  assert.ok(g.run('CREATE EVENT IF NOT EXISTS e1 ON SCHEDULE EVERY 2 SECOND DO SELECT 1').ok);
  assert.strictEqual(errorKey(g.run('CREATE EVENT e2 ON SCHEDULE EVERY 1 SECOND DO SELECT 1')), 'err.eventInterval');
  assert.strictEqual(errorKey(g.run('CREATE EVENT e2 ON SCHEDULE EVERY 5 SECOND DO DROP EVENT e1')), 'err.eventNested');
  assert.strictEqual(errorKey(g.run('CREATE EVENT e2 ON SCHEDULE EVERY 5 SECOND DO DELETE FROM resources; PRAGMA x')), 'err.statementNotAllowed');
  const typo = g.run('CREATE EVENT e2 ON SCHEDULE EVERY 5 SECOND DO SELECT nope FROM units');
  assert.match(typo.error, /no such column/);
  assert.strictEqual(errorKey(g.run('CREATE EVENT e2 EVERY 5 SECOND DO SELECT 1')), 'err.eventSyntax');
  assert.strictEqual(errorKey(g.run('CREATE TABLE t (a)')), 'err.statementNotAllowed');

  assert.ok(g.run('ALTER EVENT e1 DISABLE').ok);
  g.step(5);
  assert.strictEqual(g.query('SELECT runs, enabled FROM events').rows[0].join(), '0,0');
  assert.ok(g.run('ALTER EVENT e1 ON SCHEDULE EVERY 4 SECOND ENABLE').ok);
  g.step(4.2);
  assert.strictEqual(g.query('SELECT runs, every_seconds FROM events').rows[0].join(), '1,4');
  const show = g.query('SHOW EVENTS');
  assert.strictEqual(show.rows[0][0], 'e1');
  assert.strictEqual(g.run("DELETE FROM events").ok, false);

  assert.ok(g.run('DROP EVENT e1').ok);
  assert.strictEqual(errorKey(g.run('DROP EVENT e1')), 'err.noSuchEvent');
  assert.ok(g.run('DROP EVENT IF EXISTS e1').ok);

  const many = Array.from({ length: 30 }, (_, i) => `CREATE EVENT n${i} ON SCHEDULE EVERY 60 SECOND DO SELECT 1`).join(';\n');
  assert.ok(g.run(many).ok);
  assert.strictEqual(errorKey(g.run('CREATE EVENT n30 ON SCHEDULE EVERY 60 SECOND DO SELECT 1')), 'err.eventLimit');
});

test('a failing command rolls back its event statements', async () => {
  const g = await newGame({ mode: 'standard' });
  const r = g.run("CREATE EVENT x ON SCHEDULE EVERY 5 SECOND DO SELECT 1; UPDATE units SET hp = 1");
  assert.strictEqual(r.ok, false);
  assert.strictEqual(g.state.schedules[1].length, 0);
  assert.strictEqual(g.query('SELECT COUNT(*) FROM events').rows[0][0], 0);
});

test('a failing event run is skipped, reported once per error text, and keeps the last error', async () => {
  const g = await newGame({ mode: 'standard' });
  g.state.players[1].res.wood = 0;
  assert.ok(g.run("CREATE EVENT build ON SCHEDULE EVERY 2 SECOND DO INSERT INTO buildings (type) VALUES ('house')").ok);
  g.step(6.5);
  const failed = eventMessages(g, 'eventFailed');
  assert.strictEqual(failed.length, 1);
  assert.match(failed[0].error, /err\.notEnough/);
  const row = g.query('SELECT runs, last_error FROM events').rows[0];
  assert.strictEqual(row[0], 0);
  assert.ok(row[1]);
  assert.strictEqual(g.state.stats[1].eventRuns, 3);
  g.state.players[1].res.wood = 1000;
  g.step(2.1);
  assert.strictEqual(g.query('SELECT runs FROM events').rows[0][0], 1);
});

test('events need a town hall from hardcore up and pause while it is missing', async () => {
  const g = await newGame({ mode: 'hardcore' });
  const sql = 'CREATE EVENT tick ON SCHEDULE EVERY 2 SECOND DO SELECT 1';
  assert.strictEqual(errorKey(g.run(sql)), 'err.eventNeedsTownHall');
  const hall = giveTownHall(g);
  assert.ok(g.run(sql).ok);
  g.step(2.1);
  assert.strictEqual(g.state.schedules[1][0].runs, 1);
  hall.hp = 0;
  g.step(4.2);
  assert.strictEqual(g.state.schedules[1][0].runs, 1);
  assert.strictEqual(eventMessages(g, 'eventsPaused').length, 1);
  giveTownHall(g);
  g.step(0.3);
  assert.strictEqual(eventMessages(g, 'eventsResumed').length, 1);
  assert.strictEqual(g.state.schedules[1][0].runs, 2);
});

test('in nightmare every event run costs 1 gold and is skipped without gold', async () => {
  const g = await newGame({ mode: 'nightmare' });
  giveTownHall(g);
  g.state.players[1].res.gold = 2;
  assert.ok(g.run('CREATE EVENT pay ON SCHEDULE EVERY 2 SECOND DO SELECT 1').ok);
  g.step(6.3);
  assert.strictEqual(g.state.schedules[1][0].runs, 2);
  assert.strictEqual(g.state.players[1].res.gold, 0);
  const failed = eventMessages(g, 'eventFailed');
  assert.strictEqual(failed.length, 1);
  assert.match(failed[0].error, /err\.eventNoGold/);
});

test('events are free in standard mode', async () => {
  const g = await newGame({ mode: 'standard' });
  const gold = g.state.players[1].res.gold;
  assert.ok(g.run('CREATE EVENT free ON SCHEDULE EVERY 2 SECOND DO SELECT 1').ok);
  g.step(4.1);
  assert.strictEqual(g.state.schedules[1][0].runs, 2);
  assert.strictEqual(g.state.players[1].res.gold, gold);
});

test('every event run and skip is reported for the command log', async () => {
  const g = await newGame({ mode: 'standard' });
  assert.ok(g.run('CREATE EVENT ok ON SCHEDULE EVERY 2 SECOND DO SELECT 1').ok);
  assert.ok(g.run("CREATE EVENT bad ON SCHEDULE EVERY 2 SECOND DO INSERT INTO buildings (type, x, y) VALUES ('house', 0, 0)").ok);
  g.step(4.1);
  const runs = g.events.filter((e) => e.type === 'eventRun');
  assert.strictEqual(runs.filter((e) => e.name === 'ok' && e.ok).length, 2);
  const bad = runs.filter((e) => e.name === 'bad');
  assert.strictEqual(bad.length, 2);
  assert.ok(bad.every((e) => !e.ok && e.error && !e.skipped));
  assert.strictEqual(runs[0].sql, 'SELECT 1');
});

// ---------- repair ----------

function damagedHouse(g, hpShare) {
  const s = g.state;
  const spot = g.AOS.Engine.findBuildSpot(s, 1, 'house', g.AOS.Engine.homeOf(s, 1));
  const b = g.AOS.Engine.createBuilding(s, 1, 'house', spot.x, spot.y);
  b.progress = 1;
  b.hp = g.AOS.Data.BUILDING_TYPES.house.hp * hpShare;
  g.db.sync();
  return b;
}

test('villagers repair a damaged building for half its cost share', async () => {
  const g = await newGame();
  const house = damagedHouse(g, 0.5);
  const wood = g.state.players[1].res.wood;
  const v = g.query("SELECT id FROM my_units WHERE type = 'villager' LIMIT 1").rows[0][0];
  assert.ok(g.run(`UPDATE units SET task = 'repair', target_id = ${house.id} WHERE id = ${v}`).ok);
  g.step(30);
  assert.strictEqual(house.hp, g.AOS.Data.BUILDING_TYPES.house.hp);
  assert.strictEqual(wood - g.state.players[1].res.wood, 7); // half of 30 wood for half the hp, whole units only
  assert.strictEqual(eventMessages(g, 'repaired').length, 1);
  assert.strictEqual(g.state.units[v].task, 'idle');
});

test('repair without a target goes to the nearest damaged own building', async () => {
  const g = await newGame();
  const house = damagedHouse(g, 0.2);
  assert.ok(g.run("UPDATE units SET task = 'repair' WHERE type = 'villager' AND owner = 1").ok);
  g.step(30);
  assert.strictEqual(house.hp, g.AOS.Data.BUILDING_TYPES.house.hp);
});

test('repair is refused for full buildings and foundations', async () => {
  const g = await newGame();
  const tc = g.query("SELECT id FROM my_buildings WHERE type = 'town_center'").rows[0][0];
  assert.strictEqual(errorKey(g.run(`UPDATE units SET task = 'repair', target_id = ${tc} WHERE type = 'villager'`)), 'err.notDamaged');
  const house = damagedHouse(g, 0.5);
  house.progress = 0.5;
  assert.strictEqual(errorKey(g.run(`UPDATE units SET task = 'repair', target_id = ${house.id} WHERE type = 'villager'`)), 'err.notBuiltYet');
});

test('repair stops when the resources run out', async () => {
  const g = await newGame();
  const house = damagedHouse(g, 0.1);
  g.state.players[1].res.wood = 3;
  assert.ok(g.run(`UPDATE units SET task = 'repair', target_id = ${house.id} WHERE type = 'villager' AND owner = 1`).ok);
  g.step(30);
  assert.ok(house.hp < g.AOS.Data.BUILDING_TYPES.house.hp);
  assert.ok(g.state.players[1].res.wood >= 0);
  assert.ok(eventMessages(g, 'repairNoRes').length > 0);
});

test('the AI repairs its damaged buildings once no enemy is near', async () => {
  const g = await newGame();
  const tc = Object.values(g.state.buildings).find((b) => b.owner === 2 && b.type === 'town_center');
  const full = g.AOS.Data.BUILDING_TYPES.town_center.hp;
  tc.hp = full / 2;
  const raider = Object.values(g.state.units).find((u) => u.owner === 1);
  raider.x = tc.x + 1.5;
  raider.y = tc.y + 3.5;
  raider.task = 'move';
  raider.tx = raider.x;
  raider.ty = raider.y;
  g.step(3);
  assert.ok(!Object.values(g.state.units).some((u) => u.owner === 2 && u.task === 'repair'), 'repairs with an enemy next to it');

  delete g.state.units[raider.id];
  g.step(3);
  assert.ok(Object.values(g.state.units).filter((u) => u.owner === 2 && u.task === 'repair').length >= 1);
  g.step(60);
  assert.ok(tc.hp > full / 2 + 200, `hp ${tc.hp}`);
});
