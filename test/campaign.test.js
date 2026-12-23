const test = require('node:test');
const assert = require('node:assert');
const { newGame, errorKey, loadGame } = require('./helpers');

const AOS = loadGame();
const mission = (id) => AOS.Campaign.find((m) => m.id === id);

test('every mission has a title and a brief in both languages', () => {
  for (const lang of Object.keys(AOS.I18n.languages)) {
    AOS.I18n.setLanguage(lang);
    AOS.Campaign.forEach((m, i) => {
      assert.ok(AOS.I18n.t(`mission.${m.id}.title`).startsWith(`${i + 1}. `), `${lang} ${m.id} title`);
      assert.notStrictEqual(AOS.I18n.t(`mission.${m.id}.brief`), `mission.${m.id}.brief`, `${lang} ${m.id} brief`);
    });
  }
  AOS.I18n.setLanguage('de');
});

// Beginners copy these lines: each one must be valid SQL for the game, failing at most with a game rule message.
test('the SQL examples of every brief run in their mission', async () => {
  for (const lang of Object.keys(AOS.I18n.languages)) {
    AOS.I18n.setLanguage(lang);
    for (const m of AOS.Campaign) {
      const g = await newGame({ mission: m });
      const villagers = g.query("SELECT id FROM my_units WHERE type = 'villager' ORDER BY id").rows.map((r) => r[0]);
      const gold = g.query("SELECT id FROM resource_nodes WHERE resource = 'gold' LIMIT 1").rows[0];
      const lines = AOS.I18n.t(`mission.${m.id}.brief`).split('\n').filter((l) => /^(SELECT|INSERT|UPDATE|CREATE)\b/.test(l));
      assert.ok(lines.length > 0, m.id);
      for (const line of lines) {
        const sql = line.replace(/1234/g, villagers[0]).replace(/1235/g, villagers[1]).replace(/567/g, gold ? gold[0] : 0);
        const r = g.run(sql);
        assert.ok(r.ok || errorKey(r).startsWith('err.'), `${lang} ${m.id}: ${sql} -> ${r.error}`);
      }
    }
  }
  AOS.I18n.setLanguage('de');
});

test('the arrival is won with two villagers on wood and 100 wood gathered', async () => {
  const g = await newGame({ mission: mission('arrival') });
  const ids = g.query("SELECT id FROM units WHERE type = 'villager' LIMIT 2").rows.map((r) => r[0]);
  for (const id of ids) assert.ok(g.run(`UPDATE units SET task = 'wood' WHERE id = ${id}`).ok);
  g.step(1);
  assert.ok(g.state.objectives[0].done);
  for (let i = 0; i < 20 && !g.state.result; i++) g.step(10);
  assert.strictEqual(g.state.result, 'victory', JSON.stringify(g.state.objectives));
});

test('the border watch starts with a damaged town center that counts once repaired', async () => {
  const g = await newGame({ mission: mission('border_watch') });
  const tc = Object.values(g.state.buildings).find((b) => b.owner === 1 && b.type === 'town_center');
  assert.strictEqual(tc.hp, AOS.Data.BUILDING_TYPES.town_center.hp * 0.6);
  assert.ok(g.run(`UPDATE units SET task = 'repair', target_id = ${tc.id} WHERE type = 'villager'`).ok);
  g.step(60);
  const repair = g.state.objectives.find((o) => o.type === 'repair');
  assert.ok(repair.done, `hp ${tc.hp}`);
});

test('missions open one after another and stay open for older saves', () => {
  const ids = AOS.Campaign.map((m) => m.id);
  const open = (done) => [...ids.filter((id, i) => AOS.isMissionUnlocked(i, done))];
  assert.deepStrictEqual(open([]), ['arrival']);
  assert.deepStrictEqual(open(['arrival']), ['arrival', 'settlement']);
  // A save from the old four-mission campaign: settlement and border_watch done.
  assert.deepStrictEqual(open(['settlement', 'border_watch']), ['arrival', 'settlement', 'supplies', 'village', 'recruits', 'border_watch', 'conquest']);
});

test('each mission leads to the next one, the last one to none', () => {
  AOS.Campaign.forEach((m, i) => {
    assert.strictEqual(AOS.nextMissionId(m.id), i + 1 < AOS.Campaign.length ? AOS.Campaign[i + 1].id : null);
  });
  assert.strictEqual(AOS.nextMissionId(null), null);
});
