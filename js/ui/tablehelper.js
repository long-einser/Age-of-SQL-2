// Beginner help for the data tab (standard mode): click a cell or a button, pick values from a menu,
// and the matching UPDATE / INSERT / DELETE statement is written into the editor (never run directly).
(function (root) {
  const AOS = (root.AOS = root.AOS || {});
  const D = AOS.Data;
  const t = (k, p) => AOS.I18n.t(k, p);
  const TARGETS_PER_GROUP = 4;

  // ---------- SQL building (pure, tested in Node) ----------

  function baseTable(name) {
    const tb = AOS.Schema.table(name);
    return tb && tb.view ? tb.view.base : name;
  }

  function isEditable(base, column) {
    const tb = AOS.Schema.table(base);
    return !!(tb && tb.writable && tb.writable.includes(column));
  }

  function isOwn(base, row) {
    return base === 'production' || AOS.Player.isMe(row.owner);
  }

  function literal(v) {
    if (v == null) return 'NULL';
    if (typeof v === 'number') return String(v);
    return "'" + String(v).replace(/'/g, "''") + "'";
  }

  function rowObject(columns, values) {
    const o = {};
    columns.forEach((c, i) => (o[c] = values[i]));
    return o;
  }

  // Which rows an UPDATE should hit, from "only this one" to "all of this kind".
  function scopes(base, row) {
    const own = `owner = ${AOS.Player.me} AND type = ${literal(row.type)}`;
    const list = [{ key: 'one', where: `id = ${row.id}`, params: { id: row.id } }];
    const name = t((base === 'units' ? 'unit.' : 'building.') + row.type);
    list.push({ key: 'type', where: own, params: { type: name } });
    if (base === 'units') {
      list.push({ key: 'idle', where: `${own} AND task = 'idle'`, params: { type: name } });
      if (row.task && row.task !== 'idle') {
        list.push({ key: 'task', where: `${own} AND task = ${literal(row.task)}`, params: { type: name, task: row.task } });
      }
    }
    return list;
  }

  function updateSql(base, set, where) {
    const assignments = Object.entries(set).map(([c, v]) => c + ' = ' + literal(v)).join(', ');
    return `UPDATE ${base} SET ${assignments} WHERE ${where};`;
  }

  // A unit order always sets all target columns, so a target left over from an earlier order cannot clash.
  function unitOrder(task, target) {
    const tg = target || {};
    return { task, target_x: tg.x == null ? null : tg.x, target_y: tg.y == null ? null : tg.y, target_id: tg.id == null ? null : tg.id };
  }

  function insertUnitsSql(type, count) {
    return `INSERT INTO units (type) VALUES ${Array.from({ length: count }, () => `(${literal(type)})`).join(', ')};`;
  }

  function insertBuildingSql(type, spot) {
    return spot
      ? `INSERT INTO buildings (type, x, y) VALUES (${literal(type)}, ${spot.x}, ${spot.y});`
      : `INSERT INTO buildings (type) VALUES (${literal(type)});`;
  }

  function deleteSql(base, id) {
    return `DELETE FROM ${base} WHERE id = ${id};`;
  }

  function taskOptions(unitType) {
    return unitType === 'villager' ? D.TASKS : ['idle', 'move', 'attack'];
  }

  // ---------- menu contents ----------

  const pickTile = { label: () => t('helper.pickOnMap'), pick: true };

  function taskLabel(task) {
    return `${task} - ${t('task.' + task)}`;
  }

  function scopeGroup(base, row) {
    return {
      title: t('helper.groupScope'),
      items: scopes(base, row).map((s) => ({ label: t('helper.scope.' + s.key, s.params), value: s.where })),
      selected: 0,
    };
  }

  // Value choices for one clicked cell; each item yields the SET columns (pick items get the map tile).
  function valueItems(base, column, row, ctx) {
    if (column === 'task') {
      return taskOptions(row.type).map((task) => task === 'move'
        ? Object.assign({}, pickTile, { label: () => taskLabel('move') + ' - ' + t('helper.pickOnMap'), value: (tile) => unitOrder('move', tile) })
        : { label: taskLabel(task), value: unitOrder(task) });
    }
    if (column === 'target_x' || column === 'target_y') {
      const tasks = taskOptions(row.type).filter((task) => task !== 'idle' && task !== 'build' && task !== 'repair');
      return tasks.map((task) => Object.assign({}, pickTile, {
        label: () => t('helper.withTile', { task: taskLabel(task) }),
        value: (tile) => unitOrder(task, tile),
      }));
    }
    if (column === 'target_id') return targetItems(row, ctx);
    if (column === 'rally_x' || column === 'rally_y') {
      return [
        Object.assign({}, pickTile, { value: (tile) => ({ rally_x: tile.x, rally_y: tile.y }) }),
        { label: t('helper.clear'), value: { rally_x: null, rally_y: null } },
      ];
    }
    if (column === 'rally_task') {
      return D.RALLY_TASKS.map((task) => ({ label: taskLabel(task), value: { rally_task: task } }))
        .concat({ label: t('helper.clear'), value: { rally_task: null } });
    }
    return [];
  }

  function nearest(list, row) {
    return list.sort((a, b) => Math.hypot(a.x - row.x, a.y - row.y) - Math.hypot(b.x - row.x, b.y - row.y)).slice(0, TARGETS_PER_GROUP);
  }

  // target_id choices: visible enemies, and for villagers own foundations, damaged buildings, farms and known resource nodes.
  function targetItems(row, ctx) {
    const w = ctx.world;
    if (!w) return [];
    const items = [];
    const enemies = [...w.units.values(), ...w.buildings.values()].filter((e) => !AOS.Player.isAlly(e.owner) && e.hp > 0);
    for (const e of nearest(enemies, row)) {
      const name = t((e.size ? 'building.' : 'unit.') + e.type);
      items.push({ label: t('helper.target.attack', { name, id: e.id, x: Math.floor(e.x), y: Math.floor(e.y) }), value: unitOrder('attack', { id: e.id }) });
    }
    if (row.type !== 'villager') return items;
    const own = [...w.buildings.values()].filter((b) => AOS.Player.isMe(b.owner));
    for (const b of nearest(own.filter((b) => b.progress < 1), row)) {
      items.push({ label: t('helper.target.build', { name: t('building.' + b.type), id: b.id }), value: unitOrder('build', { id: b.id }) });
    }
    for (const b of nearest(own.filter((b) => b.progress >= 1 && b.hp < b.maxHp), row)) {
      const hp = Math.floor((b.hp / b.maxHp) * 100);
      items.push({ label: t('helper.target.repair', { name: t('building.' + b.type), id: b.id, hp }), value: unitOrder('repair', { id: b.id }) });
    }
    for (const b of nearest(own.filter((b) => b.type === 'farm' && b.progress >= 1), row)) {
      items.push({ label: t('helper.target.gather', { task: 'food', name: t('building.farm'), id: b.id, x: b.x, y: b.y }), value: unitOrder('food', { id: b.id }) });
    }
    const known = [...w.nodes.values()].filter((n) => w.explored[n.y * w.size + n.x]);
    for (const res of D.RESOURCES) {
      const task = res;
      const nodes = known.filter((n) => D.NODE_TYPES[n.type].resource === res);
      for (const n of nearest(nodes, row).slice(0, 2)) {
        items.push({ label: t('helper.target.gather', { task, name: t('node.' + n.type), id: n.id, x: n.x, y: n.y }), value: unitOrder(task, { id: n.id }) });
      }
    }
    return items;
  }

  function updateMenu(base, column, row, ctx) {
    return {
      title: t('helper.updateTitle', { table: base, column }),
      groups: [
        { title: t('helper.groupValue'), items: valueItems(base, column, row, ctx), selected: null },
        scopeGroup(base, row),
      ],
      build: ([set, where]) => updateSql(base, set, where),
    };
  }

  function insertMenu(base, ctx) {
    if (base === 'buildings') {
      const types = Object.keys(D.BUILDING_TYPES).filter((b) => !ctx.hidden.has(b));
      return {
        title: t('helper.newBuilding'),
        groups: [
          { title: t('helper.groupType'), items: types.map((b) => ({ label: `${b} - ${t('building.' + b)}`, value: b })), selected: null },
          {
            title: t('helper.groupPlace'),
            items: [{ label: t('helper.placeAuto'), value: null }, Object.assign({}, pickTile, { value: (tile) => tile })],
            selected: 0,
          },
        ],
        build: ([type, spot]) => insertBuildingSql(type, spot),
      };
    }
    return {
      title: t('helper.newUnit'),
      groups: [
        {
          title: t('helper.groupType'),
          items: Object.keys(D.UNIT_TYPES).map((u) => ({ label: `${u} - ${t('unit.' + u)} (${t('building.' + D.UNIT_TYPES[u].trainedAt)})`, value: u })),
          selected: null,
        },
        { title: t('helper.groupCount'), items: [1, 2, 3, 5].map((n) => ({ label: String(n), value: n })), selected: 0 },
      ],
      build: ([type, count]) => insertUnitsSql(type, count),
    };
  }

  // ---------- popup menu ----------

  const ui = { el: null, spec: null, sel: [], tiles: [], deps: null, anchor: null };

  // deps: { startPick(onTile, onCancel), insert(sql) }
  function init(deps) {
    ui.deps = deps;
    ui.el = document.createElement('div');
    ui.el.id = 'helper-menu';
    ui.el.hidden = true;
    document.body.appendChild(ui.el);
    ui.el.addEventListener('click', onMenuClick);
  }

  function open(spec, anchor) {
    ui.spec = spec;
    ui.anchor = anchor;
    ui.sel = spec.groups.map((g) => g.selected);
    ui.tiles = spec.groups.map(() => null);
    show();
  }

  function close() {
    if (ui.el) ui.el.hidden = true;
    ui.spec = null;
  }

  function isOpen() {
    return !!ui.spec && !ui.el.hidden;
  }

  function label(item) {
    return typeof item.label === 'function' ? item.label() : item.label;
  }

  // Resolved values of all groups, or null while a choice is missing.
  function values() {
    const out = [];
    for (let g = 0; g < ui.spec.groups.length; g++) {
      const i = ui.sel[g];
      if (i == null) return null;
      const item = ui.spec.groups[g].items[i];
      out.push(item.pick ? item.value(ui.tiles[g]) : item.value);
    }
    return out;
  }

  function show() {
    const esc = AOS.HudUtil.esc;
    const spec = ui.spec;
    const vals = values();
    const sql = vals ? spec.build(vals) : null;
    let html = `<div class="hm-title">${esc(spec.title)}</div>`;
    spec.groups.forEach((g, gi) => {
      html += `<div class="hm-group"><div class="hm-gtitle">${esc(g.title)}</div><div class="hm-items">`;
      if (!g.items.length) html += `<em>${esc(t('helper.noChoices'))}</em>`;
      g.items.forEach((item, ii) => {
        const chosen = ui.sel[gi] === ii;
        const tile = chosen && item.pick && ui.tiles[gi] ? ` (${ui.tiles[gi].x}, ${ui.tiles[gi].y})` : '';
        html += `<button class="hm-item${chosen ? ' chosen' : ''}${item.pick ? ' pick' : ''}" data-g="${gi}" data-i="${ii}">${esc(label(item) + tile)}</button>`;
      });
      html += '</div></div>';
    });
    html += `<code class="hm-preview">${esc(sql || t('helper.choose'))}</code>`;
    html += `<div class="hm-actions"><button class="btn small gold" data-act="insert"${sql ? '' : ' disabled'}>${esc(t('helper.insert'))}</button>` +
      `<button class="btn small" data-act="close">${esc(t('helper.cancel'))}</button></div>`;
    ui.el.innerHTML = html;
    ui.el.hidden = false;
    place();
  }

  function place() {
    const a = ui.anchor;
    const r = ui.el.getBoundingClientRect();
    const x = Math.max(8, Math.min(a.left - r.width - 8, window.innerWidth - r.width - 8));
    const y = Math.max(8, Math.min(a.top, window.innerHeight - r.height - 8));
    ui.el.style.left = x + 'px';
    ui.el.style.top = y + 'px';
  }

  function onMenuClick(e) {
    const act = e.target.closest('[data-act]');
    if (act) {
      if (act.dataset.act === 'insert') {
        const vals = values();
        if (vals) ui.deps.insert(ui.spec.build(vals));
      }
      close();
      return;
    }
    const btn = e.target.closest('[data-g]');
    if (!btn) return;
    const g = Number(btn.dataset.g), i = Number(btn.dataset.i);
    const item = ui.spec.groups[g].items[i];
    if (!item.pick) {
      ui.sel[g] = i;
      show();
      return;
    }
    ui.el.hidden = true;
    ui.deps.startPick(
      (tile) => {
        ui.sel[g] = i;
        ui.tiles[g] = tile;
        show();
      },
      () => show(),
    );
  }

  // Marks the cells of own rows that can be changed and adds a delete button per own row.
  function decorate(box, base, columns, rows) {
    const table = box.querySelector('table.res-table');
    if (!table) return;
    const deletable = ['units', 'buildings', 'production'].includes(base);
    if (deletable) table.querySelector('thead tr').insertAdjacentHTML('beforeend', '<th></th>');
    table.querySelectorAll('tbody tr').forEach((tr, r) => {
      const row = rowObject(columns, rows[r]);
      const own = isOwn(base, row);
      [...tr.children].forEach((td, c) => {
        if (!own || !isEditable(base, columns[c])) return;
        td.classList.add('editable');
        td.dataset.r = r;
        td.dataset.c = c;
        td.title = t('helper.cellHint');
      });
      if (deletable) {
        tr.insertAdjacentHTML('beforeend', own
          ? `<td><button class="del" data-del="${r}" title="${AOS.HudUtil.esc(t('helper.delete'))}">🗑</button></td>`
          : '<td></td>');
      }
    });
  }

  AOS.TableHelper = {
    decorate,
    baseTable, isEditable, isOwn, literal, rowObject, scopes, updateSql, unitOrder, insertUnitsSql, insertBuildingSql,
    deleteSql, taskOptions, updateMenu, insertMenu, init, open, close, isOpen,
  };
})(typeof self !== 'undefined' ? self : globalThis);
