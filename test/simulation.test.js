const test = require('node:test');
const assert = require('node:assert');
const { newGame, loadGame } = require('./helpers');

test('maps are symmetric and both starts are connected', () => {
  const AOS = loadGame();
  for (const seed of [1, 7, 99, 1234, 98765]) {
    for (const size of [48, 64, 96]) {
      const m = AOS.MapGen.generate(seed, size);
      const n = m.size;
      for (let i = 0; i < n * n; i++) assert.strictEqual(m.terrain[i], m.terrain[n * n - 1 - i], `seed ${seed} size ${size}`);
      const s = AOS.Engine.createGame({ seed, mapSize: { 48: 'small', 64: 'medium', 96: 'large' }[size] });
      const a = s.starts[0], b = s.starts[1];
      const path = AOS.Engine.findPath(s, a.x - 1, a.y - 1, b.x, b.y, b.x + 2, b.y + 2, true);
      const end = path[path.length - 1];
      assert.ok(end && Math.abs(end[0] - (b.x + 1)) <= 2 && Math.abs(end[1] - (b.y + 1)) <= 2, `seed ${seed} size ${size} not connected`);
    }
  }
});

test('the AI grows its economy and attacks an idle player', async () => {
  const g = await newGame({ seed: 5, mapSize: 'small', difficulty: 'hard' });
  const started = Date.now();
  let attacked = false;
  for (let minute = 0; minute < 12 && !g.state.result; minute++) {
    g.step(60);
    if (Object.values(g.state.units).some((u) => u.owner === 2 && u.task === 'attack')) attacked = true;
  }
  const enemyUnits = Object.values(g.state.units).filter((u) => u.owner === 2);
  const enemyBuildings = Object.values(g.state.buildings).filter((b) => b.owner === 2);
  assert.ok(enemyUnits.filter((u) => u.type === 'villager').length >= 12, 'AI villagers: ' + enemyUnits.length);
  assert.ok(enemyBuildings.some((b) => b.type === 'barracks'), 'AI has no barracks');
  assert.ok(attacked || g.state.result === 'defeat', 'AI never attacked');
  assert.ok(Date.now() - started < 20000, 'simulation too slow');
});

test('campaign missions can be created', async () => {
  const AOS = loadGame();
  for (const mission of AOS.Campaign) {
    const s = AOS.Engine.createGame({ mission });
    assert.ok(Object.values(s.units).some((u) => u.owner === 1), mission.id);
    assert.strictEqual(s.objectives.length, mission.objectives.length);
  }
});

test('the settlement mission can be won with SQL commands', async () => {
  const AOS = loadGame();
  const g = await newGame({ mission: AOS.Campaign.find((m) => m.id === 'settlement') });
  assert.ok(g.run("UPDATE units SET task = 'wood' WHERE id IN (SELECT id FROM units WHERE type = 'villager' LIMIT 2)").ok);
  assert.ok(g.run("UPDATE units SET task = 'food' WHERE type = 'villager' AND task = 'idle'").ok);
  for (let i = 0; i < 40 && !g.state.result; i++) {
    g.step(15);
    g.run("INSERT INTO units (type) VALUES ('villager')");
    g.run("UPDATE units SET task = 'wood' WHERE task = 'idle' AND type = 'villager'");
    if (!g.state.stats[1].built.house) {
      const tc = g.query("SELECT x, y FROM buildings WHERE type = 'town_center'").rows[0];
      for (let d = 4; d < 9; d++) {
        const r = g.run(`INSERT INTO buildings (type, x, y) VALUES ('house', ${tc[0] - d}, ${tc[1]});
          UPDATE units SET task = 'build', target_id = last_insert_rowid() WHERE id = (SELECT MIN(id) FROM units);`);
        if (r.ok) break;
      }
    }
  }
  assert.strictEqual(g.state.result, 'victory', JSON.stringify(g.state.objectives));
});

test('every melee attacker reaches and hits a target that stands still', async () => {
  const g = await newGame({ seed: 3, mapSize: 'small' });
  const E = g.AOS.Engine;
  const s = g.state;
  const tc = Object.values(s.buildings).find((b) => b.owner === 1);
  const spot = E.freeSpotNear(s, tc.x + 1, tc.y + 1, 4);
  const enemy = E.createUnit(s, 2, 'villager', spot.x + 0.5, spot.y + 0.5); // villagers never fight back
  enemy.hp = 1000; // keeps the target alive and in place for the whole test
  const enemyHome = { x: enemy.x, y: enemy.y };
  g.step(0.2);
  assert.ok(g.run("UPDATE units SET task = 'attack' WHERE owner = 1 AND type = 'villager'").ok);
  for (let i = 0; i < 300; i++) {
    enemy.x = enemyHome.x;
    enemy.y = enemyHome.y;
    E.tick(s, 0.1);
  }
  const attackers = Object.values(s.units).filter((u) => u.owner === 1);
  for (const u of attackers) assert.strictEqual(u.anim, 'attack', `unit ${u.id} stands ${Math.hypot(u.x - enemy.x, u.y - enemy.y).toFixed(2)} tiles away`);
  assert.ok(enemy.hp < 900, 'enemy hp ' + enemy.hp);
});

test('melee attackers reach and damage a building from every direction', async () => {
  const g = await newGame({ seed: 3, mapSize: 'small' });
  const E = g.AOS.Engine;
  const s = g.state;
  const home = E.homeOf(s, 1);
  const spot = E.findBuildSpot(s, 1, 'tower', home);
  const tower = E.createBuilding(s, 1, 'tower', spot.x, spot.y);
  tower.progress = 1;
  tower.hp = 100000; // stays alive for the whole test
  const attackers = [];
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    const p = E.freeSpotNear(s, Math.round(spot.x + Math.cos(a) * 5), Math.round(spot.y + Math.sin(a) * 5), 3);
    const u = E.createUnit(s, 2, 'swordsman', p.x + 0.5, p.y + 0.5);
    u.hp = 100000;
    attackers.push(u);
  }
  E.tick(s, 0.1); // computes what the new units see
  for (const u of attackers) E.issueOrder(s, u, 'attack', null, null, tower.id);
  for (let i = 0; i < 300; i++) E.tick(s, 0.1);
  for (const u of attackers) {
    const d = E.distToRect(u.x, u.y, tower.x, tower.y, tower.size);
    assert.strictEqual(u.anim, 'attack', `swordsman ${u.id} stands ${d.toFixed(2)} tiles from the tower`);
  }
  assert.ok(tower.hp < 100000 - 8 * 50, 'tower hp ' + tower.hp);
});
