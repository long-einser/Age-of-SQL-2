const test = require('node:test');
const assert = require('node:assert');
const initSqlJs = require('sql.js');
const { newGame, errorKey } = require('./helpers');

// Players 1 and 2 are human allies (team 1), 3 and 4 are AI allies (team 2).
const TEAMS = [
  { id: 1, name: 'Anna', team: 1 },
  { id: 2, name: 'Ben', team: 1 },
  { id: 3, name: 'AI 3', team: 2, ai: true, difficulty: 'easy' },
  { id: 4, name: 'AI 4', team: 2, ai: true, difficulty: 'hard' },
];

async function viewOf(g, playerId) {
  const SQL = await initSqlJs();
  const db = new g.AOS.GameDb(SQL, g.state, null, playerId);
  const query = (sql) => {
    const r = db.execute(sql);
    if (!r.ok) throw new Error(r.error);
    return r.results[r.results.length - 1];
  };
  return { db, run: (sql) => db.execute(sql), query };
}

test('every player gets an own base on a separate start', async () => {
  const g = await newGame({ players: TEAMS, mapSize: 'medium' });
  const tcs = Object.values(g.state.buildings).filter((b) => b.type === 'town_center');
  assert.deepStrictEqual(tcs.map((b) => b.owner).sort(), [1, 2, 3, 4]);
  for (const a of tcs) for (const b of tcs) if (a !== b) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > 15, 'bases too close');
  const team1 = tcs.filter((b) => b.owner <= 2), team2 = tcs.filter((b) => b.owner > 2);
  const d = (x, y) => Math.hypot(x.x - y.x, x.y - y.y);
  assert.ok(d(team1[0], team1[1]) < d(team1[0], team2[0]) || d(team1[0], team1[1]) < d(team1[0], team2[1]), 'teammates start next to each other');
});

test('each player sees and commands only through an own database', async () => {
  const g = await newGame({ players: TEAMS, mapSize: 'medium' });
  const ben = await viewOf(g, 2);
  assert.deepStrictEqual([...ben.query('SELECT id FROM players WHERE is_you = 1').rows[0]], [2]);
  const mine = [...ben.query('SELECT DISTINCT owner FROM my_units').rows.map((r) => r[0])];
  assert.deepStrictEqual(mine, [2]);
  // Allies share sight, so Ben sees Anna's units, but enemies() never lists allies.
  const owners = ben.query('SELECT DISTINCT owner FROM units ORDER BY owner').rows.map((r) => r[0]);
  assert.ok(owners.includes(1));
  assert.strictEqual(ben.query('SELECT COUNT(*) FROM enemies WHERE owner IN (1, 2)').rows[0][0], 0);

  const annaUnit = Object.values(g.state.units).find((u) => u.owner === 1);
  assert.strictEqual(errorKey(ben.run(`UPDATE units SET task = 'wood' WHERE id = ${annaUnit.id}`)), 'err.notYourUnit');
  const benUnit = Object.values(g.state.units).find((u) => u.owner === 2);
  assert.strictEqual(errorKey(ben.run(`UPDATE units SET task = 'attack', target_id = ${annaUnit.id} WHERE id = ${benUnit.id}`)), 'err.attackOwn');

  const r = ben.run("UPDATE units SET task = 'wood' WHERE owner = 2");
  assert.ok(r.ok, r.error);
  assert.ok(Object.values(g.state.units).filter((u) => u.owner === 2).every((u) => u.task === 'wood'));
  assert.ok(Object.values(g.state.units).filter((u) => u.owner === 1).every((u) => u.task === 'idle'));
});

test('events belong to the player who created them', async () => {
  const g = await newGame({ players: TEAMS, mapSize: 'medium' });
  const ben = await viewOf(g, 2);
  const r = ben.run("CREATE EVENT chop ON SCHEDULE EVERY 5 SECOND DO UPDATE units SET task = 'wood' WHERE owner = 2 AND task = 'idle'");
  assert.ok(r.ok, r.error);
  assert.strictEqual(g.state.schedules[2].length, 1);
  assert.strictEqual(g.state.schedules[1].length, 0);
  assert.strictEqual(g.query('SHOW EVENTS').rows.length, 0);
});

test('computer players build up on their own and never attack their allies', async () => {
  const g = await newGame({ players: TEAMS, mapSize: 'medium' });
  const allyHits = [];
  g.step(600);
  for (const pid of [3, 4]) {
    const villagers = Object.values(g.state.units).filter((u) => u.owner === pid && u.type === 'villager').length;
    assert.ok(villagers > 6, `AI ${pid} has only ${villagers} villagers`);
  }
  for (const u of Object.values(g.state.units)) {
    if (u.tid == null) continue;
    const t = g.state.units[u.tid] || g.state.buildings[u.tid];
    if (t && u.task === 'attack' && g.AOS.Engine.isAlly(g.state, u.owner, t.owner)) allyHits.push(u.id);
  }
  assert.deepStrictEqual(allyHits, []);
});

test('defeated players drop out and the last team standing wins', async () => {
  const g = await newGame({ players: TEAMS, mapSize: 'medium' });
  const wipe = (pid) => {
    for (const u of Object.values(g.state.units)) if (u.owner === pid) u.hp = 0;
    for (const b of Object.values(g.state.buildings)) if (b.owner === pid) b.hp = 0;
  };
  wipe(3);
  g.step(2);
  assert.strictEqual(g.state.players[3].defeated, true);
  assert.ok(g.events.some((e) => e.type === 'playerDefeated' && e.owner === 3));
  assert.strictEqual(g.state.result, null);
  wipe(4);
  g.step(2);
  assert.deepStrictEqual([...g.state.winners].sort(), [1, 2]);
  assert.strictEqual(g.AOS.Engine.resultFor(g.state, 2), 'victory');
  assert.strictEqual(g.AOS.Engine.resultFor(g.state, 4), 'defeat');
});

test('free-for-all with eight players runs without errors', async () => {
  const players = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, name: 'P' + (i + 1), team: 0, ai: i > 0, difficulty: 'normal' }));
  const g = await newGame({ players, mapSize: 'large' });
  assert.strictEqual(Object.values(g.state.buildings).filter((b) => b.type === 'town_center').length, 8);
  g.step(300);
  for (let pid = 2; pid <= 8; pid++) {
    assert.ok(Object.values(g.state.units).some((u) => u.owner === pid), `player ${pid} has no units`);
  }
});

test('co-op defender sends waves of an own owner against all defenders', async () => {
  const players = [{ id: 1, name: 'Anna', team: 1 }, { id: 2, name: 'Ben', team: 1 }];
  const g = await newGame({ players, gameType: 'defender', mapSize: 'medium' });
  const W = g.AOS.Data.PLAYER_WAVES;
  assert.strictEqual(g.state.waveOwner, W);
  assert.ok(!Object.values(g.state.buildings).some((b) => b.owner === W));
  g.step(g.AOS.Data.DEFENDER.firstWave + 1);
  const wave = Object.values(g.state.units).filter((u) => u.owner === W);
  assert.strictEqual(wave.length, g.AOS.Defender.waveUnits(1, 'normal', 2).length);
  assert.ok(wave.length > g.AOS.Defender.waveUnits(1, 'normal', 1).length);
  assert.ok(wave.every((u) => u.task === 'attack'));
});

test('allies send each other resources with INSERT INTO tributes', async () => {
  const g = await newGame({ players: TEAMS, mapSize: 'medium' });
  const anna = await viewOf(g, 1);
  const before = { anna: g.state.players[1].res.wood, ben: g.state.players[2].res.wood };
  const r = anna.run("INSERT INTO tributes (to_player, resource, amount) VALUES (2, 'wood', 50)");
  assert.ok(r.ok, r.error);
  assert.deepStrictEqual([...r.summary.tributes.map((t) => t.amount)], [50]);
  assert.strictEqual(g.state.players[1].res.wood, before.anna - 50);
  assert.strictEqual(g.state.players[2].res.wood, before.ben + 50);
  const ben = await viewOf(g, 2);
  assert.deepStrictEqual([...ben.query('SELECT from_player, to_player, resource, amount FROM tributes').rows[0]], [1, 2, 'wood', 50]);
  g.db.sync();
  assert.strictEqual(g.query('SELECT COUNT(*) FROM tributes').rows[0][0], 1);

  assert.strictEqual(errorKey(anna.run("INSERT INTO tributes (to_player, resource, amount) VALUES (3, 'wood', 10)")), 'err.tributeAlly');
  assert.strictEqual(errorKey(anna.run("INSERT INTO tributes (to_player, resource, amount) VALUES (1, 'wood', 10)")), 'err.tributeAlly');
  assert.strictEqual(errorKey(anna.run("INSERT INTO tributes (to_player, resource, amount) VALUES (2, 'iron', 10)")), 'err.tributeResource');
  assert.strictEqual(errorKey(anna.run("INSERT INTO tributes (to_player, resource, amount) VALUES (2, 'gold', -5)")), 'err.tributeAmount');
  assert.strictEqual(errorKey(anna.run("INSERT INTO tributes (to_player, resource, amount) VALUES (2, 'gold', 100000)")), 'err.tributeShort');
  assert.strictEqual(errorKey(anna.run("INSERT INTO tributes (from_player, to_player, resource, amount) VALUES (2, 1, 'gold', 5)")), 'err.tributeFrom');
  assert.strictEqual(errorKey(anna.run('DELETE FROM tributes')), 'err.readOnlyTable');
  // Two gifts in one command may not spend the same stock twice.
  const gold = g.state.players[1].res.gold;
  assert.strictEqual(errorKey(anna.run(`INSERT INTO tributes (to_player, resource, amount) VALUES (2, 'gold', ${gold}), (2, 'gold', 1)`)), 'err.tributeShort');
  assert.strictEqual(g.state.players[1].res.gold, gold);
});
