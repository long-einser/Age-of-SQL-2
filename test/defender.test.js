const test = require('node:test');
const assert = require('node:assert');
const { newGame, loadGame } = require('./helpers');

test('defender waves grow and unlock stronger units', () => {
  const { Defender } = loadGame();
  const w1 = Defender.waveUnits(1, 'normal');
  const w8 = Defender.waveUnits(8, 'normal');
  assert.ok(w8.length > w1.length);
  assert.deepStrictEqual([...new Set(w1)], ['swordsman']);
  for (const t of ['swordsman', 'archer', 'rider', 'crossbowman']) assert.ok(w8.includes(t), t);
  assert.ok(Defender.waveUnits(5, 'hard').length > Defender.waveUnits(5, 'easy').length);
});

test('a defender game has no enemy base and sends waves on schedule', async () => {
  const g = await newGame({ gameType: 'defender', mode: 'standard' });
  const s = g.state;
  assert.strictEqual(Object.values(s.buildings).filter((b) => b.owner === 2).length, 0);
  g.step(179);
  assert.strictEqual(s.defender.wave, 0);
  g.step(2);
  assert.strictEqual(s.defender.wave, 1);
  assert.ok(Object.values(s.units).some((u) => u.owner === 2));
  assert.ok(g.events.some((e) => e.type === 'waveIncoming' && e.wave === 1));
  const game = g.query('SELECT wave, next_wave, score FROM game').rows[0];
  assert.strictEqual(game[0], 1);
  assert.ok(game[1] > 80 && game[1] <= 90);
  g.step(90);
  assert.strictEqual(s.defender.wave, 2);
});

test('defeating a wave scores its units plus a wave bonus', async () => {
  const g = await newGame({ gameType: 'defender' });
  const s = g.state;
  const D = g.AOS.Defender;
  g.step(181);
  const enemies = Object.values(s.units).filter((u) => u.owner === 2);
  const expected = enemies.reduce((sum, u) => sum + D.unitPoints(u.type), 0) + g.AOS.Data.DEFENDER.waveBonus;
  for (const u of enemies) u.hp = 0;
  g.step(0.2);
  assert.strictEqual(s.defender.score, expected);
  assert.strictEqual(s.defender.cleared, 1);
  assert.ok(g.events.some((e) => e.type === 'waveCleared' && e.wave === 1));
  assert.strictEqual(s.result, null);
});

test('the defender game is lost when the last town center falls', async () => {
  const g = await newGame({ gameType: 'defender' });
  const tc = Object.values(g.state.buildings).find((b) => b.owner === 1 && b.type === 'town_center');
  tc.hp = 0;
  g.step(1.5);
  assert.strictEqual(g.state.result, 'defeat');
});

test('waves reach the base and damage it', async () => {
  const g = await newGame({ gameType: 'defender', difficulty: 'hard' });
  const tc = Object.values(g.state.buildings).find((b) => b.owner === 1 && b.type === 'town_center');
  for (const u of Object.values(g.state.units)) if (u.owner === 1) u.hp = 0;
  g.step(181 + 150);
  assert.ok(tc.hp < 2000 || g.state.result === 'defeat', 'town center hp ' + tc.hp);
});
