const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { newGame } = require('./helpers');

function loadHelper() {
  const context = { console, Math, Object, Array, Number, String, JSON, Map, Set, Error };
  context.self = context;
  vm.createContext(context);
  for (const file of ['js/shared/data.js', 'js/shared/schema.js', 'js/ui/i18n.js', 'js/ui/player.js', 'js/ui/tablehelper.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context, { filename: file });
  }
  return context.AOS.TableHelper;
}

test('helper builds UPDATE statements with the chosen scope', () => {
  const H = loadHelper();
  const row = { id: 5, owner: 1, type: 'villager', task: 'wood' };
  const scopes = H.scopes('units', row);
  assert.deepStrictEqual([...scopes.map((s) => s.where)], [
    'id = 5',
    "owner = 1 AND type = 'villager'",
    "owner = 1 AND type = 'villager' AND task = 'idle'",
    "owner = 1 AND type = 'villager' AND task = 'wood'",
  ]);
  assert.strictEqual(
    H.updateSql('units', H.unitOrder('move', { x: 10, y: 12 }), scopes[0].where),
    "UPDATE units SET task = 'move', target_x = 10, target_y = 12, target_id = NULL WHERE id = 5;",
  );
  assert.strictEqual(H.updateSql('buildings', { rally_task: "it's" }, 'id = 1'), "UPDATE buildings SET rally_task = 'it''s' WHERE id = 1;");
  assert.strictEqual(H.baseTable('idle_villagers'), 'units');
  assert.ok(H.isEditable('units', 'task') && !H.isEditable('units', 'hp') && H.isEditable('buildings', 'rally_task'));
  assert.deepStrictEqual([...H.taskOptions('archer')], ['idle', 'move', 'attack']);
});

test('helper statements run in the game', async () => {
  const H = loadHelper();
  const g = await newGame({ mode: 'standard' });
  const v = g.query('SELECT id, x, y FROM my_units LIMIT 1').rows[0];
  const statements = [
    H.updateSql('units', H.unitOrder('wood'), "owner = 1 AND type = 'villager' AND task = 'idle'"),
    H.updateSql('units', H.unitOrder('move', { x: v[1] + 2, y: v[2] }), `id = ${v[0]}`),
    H.updateSql('buildings', { rally_task: 'food' }, "owner = 1 AND type = 'town_center'"),
    H.insertUnitsSql('villager', 2),
    H.insertBuildingSql('house', null),
  ];
  for (const sql of statements) {
    const r = g.run(sql);
    assert.ok(r.ok, sql + ' -> ' + r.error);
  }
  const house = g.query("SELECT id FROM buildings WHERE type = 'house'").rows[0][0];
  const del = g.run(H.deleteSql('buildings', house));
  assert.ok(del.ok, del.error);
});
