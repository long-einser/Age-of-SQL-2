const test = require('node:test');
const assert = require('node:assert');
const { newGame, errorKey } = require('./helpers');

test('start state is queryable', async () => {
  const g = await newGame();
  const units = g.query('SELECT id, type, task FROM units WHERE owner = 1');
  assert.strictEqual(units.rows.length, 3);
  const res = g.query('SELECT food, wood, gold, stone, population, population_cap FROM resources');
  assert.deepStrictEqual(res.rows[0], [200, 200, 100, 200, 3, 5]);
  const tc = g.query("SELECT COUNT(*) FROM buildings WHERE owner = 1 AND type = 'town_center'");
  assert.strictEqual(tc.rows[0][0], 1);
});

test('resources and type tables are read-only', async () => {
  const g = await newGame();
  for (const sql of ['UPDATE resources SET gold = 99999', 'DELETE FROM unit_types', "INSERT INTO players VALUES (9,'x','y',0,0,0)"]) {
    const r = g.run(sql);
    assert.strictEqual(r.ok, false, sql);
    assert.strictEqual(errorKey(r), 'err.readOnlyTable', sql);
  }
  assert.strictEqual(g.query('SELECT gold FROM resources').rows[0][0], 100);
});

test('only task and target columns of own units can change', async () => {
  const g = await newGame();
  let r = g.run('UPDATE units SET hp = 500 WHERE owner = 1');
  assert.strictEqual(errorKey(r), 'err.readOnlyColumn');
  r = g.run("UPDATE units SET task = 'fly' WHERE owner = 1");
  assert.strictEqual(errorKey(r), 'err.unknownTask');
  r = g.run("UPDATE units SET task = 'wood' WHERE owner = 1");
  assert.ok(r.ok, r.error);
  assert.strictEqual(r.summary.orders.wood, 3);
  assert.strictEqual(g.query("SELECT COUNT(*) FROM units WHERE task = 'wood'").rows[0][0], 3);
});

test('dangerous statements are blocked', async () => {
  const g = await newGame();
  for (const sql of ['DROP TABLE units', 'PRAGMA table_info(units)', "REPLACE INTO units (type) VALUES ('villager')", 'SELECT _aos_engine()', 'BEGIN', "UPDATE sqlite_sequence SET seq = 1"]) {
    const r = g.run(sql);
    assert.strictEqual(r.ok, false, sql);
  }
  assert.ok(g.run("SELECT replace(type, 'a', 'b') FROM units").ok);
  assert.ok(g.run("SELECT CASE WHEN hp > 10 THEN 'ok' ELSE 'low' END FROM units").ok);
});

test('gathering wood increases resources over time', async () => {
  const g = await newGame();
  assert.ok(g.run("UPDATE units SET task = 'wood' WHERE type = 'villager'").ok);
  g.step(90);
  const wood = g.query('SELECT wood FROM resources').rows[0][0];
  assert.ok(wood > 230, 'wood was ' + wood);
});

test('building a house: INSERT, then assign builders with last_insert_rowid()', async () => {
  const g = await newGame();
  const tc = g.query("SELECT x, y FROM buildings WHERE type = 'town_center' AND owner = 1").rows[0];
  // Find a free explored 2x2 spot near the town center using the map and resource tables.
  let placed = null;
  for (let r = 3; r < 7 && !placed; r++) {
    for (const [dx, dy] of [[r, 0], [0, r], [-r, 0], [0, -r], [r, r], [-r, -r]]) {
      const x = tc[0] + dx, y = tc[1] + dy;
      const res = g.run(`INSERT INTO buildings (type, x, y) VALUES ('house', ${x}, ${y});
        UPDATE units SET task = 'build', target_id = last_insert_rowid() WHERE type = 'villager';`);
      if (res.ok) {
        placed = { x, y };
        break;
      }
    }
  }
  assert.ok(placed, 'no free spot for a house');
  assert.strictEqual(g.query('SELECT wood FROM resources').rows[0][0], 170);
  g.step(30);
  const house = g.query("SELECT progress FROM buildings WHERE type = 'house'").rows[0];
  assert.strictEqual(house[0], 100);
  assert.strictEqual(g.query('SELECT population_cap FROM resources').rows[0][0], 10);
});

test('failed command rolls back everything', async () => {
  const g = await newGame();
  const r = g.run("UPDATE units SET task = 'wood' WHERE owner = 1; INSERT INTO buildings (type, x, y) VALUES ('castle', 1, 1);");
  assert.strictEqual(r.ok, false);
  assert.strictEqual(errorKey(r), 'err.unknownBuilding');
  assert.strictEqual(g.query("SELECT COUNT(*) FROM units WHERE task = 'wood'").rows[0][0], 0);
});

test('training villagers costs food and spawns units', async () => {
  const g = await newGame();
  const r = g.run("INSERT INTO units (type) VALUES ('villager'), ('villager')");
  assert.ok(r.ok, r.error);
  assert.strictEqual(r.summary.trained.villager, 2);
  assert.strictEqual(g.query('SELECT food FROM resources').rows[0][0], 100);
  assert.strictEqual(g.query('SELECT COUNT(*) FROM production').rows[0][0], 2);
  g.step(25);
  assert.strictEqual(g.query("SELECT COUNT(*) FROM units WHERE owner = 1 AND type = 'villager'").rows[0][0], 5);
  const r2 = g.run("INSERT INTO units (type) VALUES ('villager'), ('villager'), ('villager')");
  assert.strictEqual(errorKey(r2), 'err.notEnough');
});

test('cancelling production refunds the cost', async () => {
  const g = await newGame();
  assert.ok(g.run("INSERT INTO production (unit_type) VALUES ('villager')").ok);
  assert.strictEqual(g.query('SELECT food FROM resources').rows[0][0], 150);
  assert.ok(g.run('DELETE FROM production').ok);
  assert.strictEqual(g.query('SELECT food FROM resources').rows[0][0], 200);
});

test('enemy units cannot be commanded', async () => {
  const g = await newGame();
  g.state.visible[1].fill(1);
  g.db.sync();
  const r2 = g.run("UPDATE units SET task = 'move', target_x = 1, target_y = 1 WHERE owner = 2");
  assert.strictEqual(errorKey(r2), 'err.notYourUnit');
});

test('dist() helper and fog of war', async () => {
  const g = await newGame();
  const near = g.query('SELECT COUNT(*) FROM units WHERE owner = 2');
  assert.strictEqual(near.rows[0][0], 0, 'enemy must be hidden at the start');
  const d = g.query('SELECT dist(0, 0, 3, 4)').rows[0][0];
  assert.strictEqual(d, 5);
});

test('peek runs read-only queries without changing the game or the statistics', async () => {
  const g = await newGame();
  const r = g.db.peek('SELECT COUNT(*) FROM units; SELECT * FROM resources');
  assert.ok(r.ok, r.error);
  assert.strictEqual(r.results.length, 2);
  for (const sql of ["UPDATE units SET task = 'wood'", "WITH x AS (SELECT 1) UPDATE units SET task = 'wood'", "INSERT INTO units (type) VALUES ('villager')", 'CREATE EVENT e ON SCHEDULE EVERY 5 SECOND DO SELECT 1']) {
    const w = g.db.peek(sql);
    assert.strictEqual(w.ok, false, sql);
    assert.strictEqual(errorKey(w), 'err.peekReadOnly', sql);
  }
  assert.strictEqual(g.query("SELECT COUNT(*) FROM units WHERE task = 'wood'").rows[0][0], 0);
  assert.strictEqual(g.state.schedules[1].length, 0);
  assert.strictEqual(g.state.stats[1].commands, undefined);
});
