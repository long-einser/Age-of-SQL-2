// The tables the player sees. Used to create the database (worker) and for the schema browser and autocomplete (UI).
(function (root) {
  const AOS = (root.AOS = root.AOS || {});

  const tables = [
    { name: 'units', columns: [
      ['id', 'INTEGER PRIMARY KEY AUTOINCREMENT'], ['owner', 'INTEGER DEFAULT 1'], ['type', 'TEXT'], ['x', 'INTEGER'], ['y', 'INTEGER'],
      ['hp', 'INTEGER'], ['task', "TEXT DEFAULT 'idle'"], ['target_x', 'INTEGER'], ['target_y', 'INTEGER'], ['target_id', 'INTEGER'],
      ['carrying', 'TEXT'], ['carry_amount', 'INTEGER'],
    ], writable: ['task', 'target_x', 'target_y', 'target_id'] },
    { name: 'buildings', columns: [
      ['id', 'INTEGER PRIMARY KEY AUTOINCREMENT'], ['owner', 'INTEGER DEFAULT 1'], ['type', 'TEXT'], ['x', 'INTEGER'], ['y', 'INTEGER'],
      ['hp', 'INTEGER'], ['progress', 'INTEGER DEFAULT 0'], ['rally_x', 'INTEGER'], ['rally_y', 'INTEGER'],
      ['rally_task', 'TEXT'], ['near_x', 'INTEGER'], ['near_y', 'INTEGER'],
    ], writable: ['rally_x', 'rally_y', 'rally_task'], insertOnly: ['near_x', 'near_y'] },
    { name: 'production', columns: [
      ['id', 'INTEGER PRIMARY KEY'], ['building_id', 'INTEGER'], ['unit_type', 'TEXT'], ['progress', 'INTEGER DEFAULT 0'],
    ], writable: [] },
    { name: 'resources', readOnly: true, columns: [
      ['player_id', 'INTEGER PRIMARY KEY'], ['food', 'INTEGER'], ['wood', 'INTEGER'], ['gold', 'INTEGER'], ['stone', 'INTEGER'],
      ['population', 'INTEGER'], ['population_cap', 'INTEGER'],
    ] },
    { name: 'resource_nodes', readOnly: true, columns: [
      ['id', 'INTEGER PRIMARY KEY'], ['type', 'TEXT'], ['resource', 'TEXT'], ['x', 'INTEGER'], ['y', 'INTEGER'], ['amount', 'INTEGER'],
    ] },
    { name: 'map', readOnly: true, suffix: ', PRIMARY KEY (x, y)) WITHOUT ROWID', columns: [['x', 'INTEGER'], ['y', 'INTEGER'], ['terrain', 'TEXT']] },
    { name: 'unit_types', readOnly: true, columns: [
      ['type', 'TEXT PRIMARY KEY'], ['hp', 'INTEGER'], ['attack', 'INTEGER'], ['range', 'REAL'], ['speed', 'REAL'], ['sight', 'INTEGER'],
      ['food_cost', 'INTEGER'], ['wood_cost', 'INTEGER'], ['gold_cost', 'INTEGER'], ['stone_cost', 'INTEGER'], ['train_time', 'INTEGER'],
      ['trained_at', 'TEXT'],
    ] },
    { name: 'building_types', readOnly: true, columns: [
      ['type', 'TEXT PRIMARY KEY'], ['size', 'INTEGER'], ['hp', 'INTEGER'], ['food_cost', 'INTEGER'], ['wood_cost', 'INTEGER'],
      ['gold_cost', 'INTEGER'], ['stone_cost', 'INTEGER'], ['build_time', 'INTEGER'], ['population', 'INTEGER'], ['attack', 'INTEGER'],
      ['range', 'REAL'], ['trains', 'TEXT'],
    ] },
    { name: 'events', readOnly: true, columns: [
      ['name', 'TEXT PRIMARY KEY'], ['every_seconds', 'INTEGER'], ['enabled', 'INTEGER'], ['sql', 'TEXT'], ['runs', 'INTEGER'],
      ['last_run', 'INTEGER'], ['next_run', 'INTEGER'], ['last_error', 'TEXT'],
    ] },
    { name: 'players', readOnly: true, columns: [
      ['id', 'INTEGER PRIMARY KEY'], ['name', 'TEXT'], ['color', 'TEXT'], ['is_ai', 'INTEGER'], ['team', 'INTEGER'], ['is_you', 'INTEGER'],
    ] },
    // Gifts to allies: INSERT INTO tributes (to_player, resource, amount). Shows what you gave and got.
    { name: 'tributes', columns: [
      ['id', 'INTEGER PRIMARY KEY'], ['from_player', 'INTEGER'], ['to_player', 'INTEGER'], ['resource', 'TEXT'], ['amount', 'INTEGER'], ['time', 'INTEGER'],
    ], writable: [], insertOnly: ['to_player', 'resource', 'amount'] },
    { name: 'game', readOnly: true, columns: [
      ['time', 'INTEGER'], ['map_size', 'INTEGER'], ['mode', 'TEXT'], ['difficulty', 'TEXT'],
      ['wave', 'INTEGER'], ['next_wave', 'INTEGER'], ['score', 'INTEGER'],
    ] },
  ];

  // Shortcut views; read only, they share the columns of their base table. "You" and your allies come from the players table.
  const ME = '(SELECT id FROM players WHERE is_you = 1)';
  const ALLIES = '(SELECT p.id FROM players p, players me WHERE me.is_you = 1 AND (p.id = me.id OR (p.team <> 0 AND p.team = me.team)))';
  const views = [
    { name: 'my_units', base: 'units', where: `owner = ${ME}` },
    { name: 'idle_villagers', base: 'units', where: `owner = ${ME} AND type = 'villager' AND task = 'idle'` },
    { name: 'enemies', base: 'units', where: `owner NOT IN ${ALLIES}` },
    { name: 'my_buildings', base: 'buildings', where: `owner = ${ME}` },
    { name: 'enemy_buildings', base: 'buildings', where: `owner NOT IN ${ALLIES}` },
  ];
  for (const v of views) {
    const base = tables.find((t) => t.name === v.base);
    tables.push({ name: v.name, view: v, readOnly: true, columns: base.columns.map(([n, def]) => [n, def.split(' ')[0]]) });
  }

  function ddl() {
    return tables
      .map((t) => {
        if (t.view) return `CREATE VIEW ${t.name} AS SELECT * FROM ${t.view.base} WHERE ${t.view.where};`;
        const cols = t.columns.map(([name, def]) => name + ' ' + def).join(', ');
        return `CREATE TABLE ${t.name} (${cols}${t.suffix || ')'};`;
      })
      .join('\n');
  }

  function table(name) {
    return tables.find((t) => t.name === name);
  }

  function columnNames(name) {
    return table(name).columns.map((c) => c[0]);
  }

  AOS.Schema = { tables, ddl, table, columnNames };
})(typeof self !== 'undefined' ? self : globalThis);
