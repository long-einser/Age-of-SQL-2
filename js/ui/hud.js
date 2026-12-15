// HUD: resource bar, command results, messages, schema browser, cheat sheet, objectives, entity info.
(function (root) {
  const AOS = (root.AOS = root.AOS || {});
  const D = AOS.Data;
  const t = (k, p) => AOS.I18n.t(k, p);

  const CHEATSHEET = {
    'cheat.look': [
      'SELECT * FROM resources;',
      'SELECT id, type, x, y, task FROM units WHERE owner = 1;',
      'SELECT task, COUNT(*) FROM units WHERE owner = 1 GROUP BY task;',
      'SELECT * FROM buildings WHERE owner = 1;',
      'SELECT id, type, x, y, hp FROM units WHERE owner = 2;',
      'SELECT * FROM idle_villagers;',
      'SELECT * FROM enemies;',
      'SELECT * FROM my_buildings;',
    ],
    'cheat.economy': [
      "UPDATE units SET task = 'wood' WHERE type = 'villager' AND task = 'idle';",
      "UPDATE units SET task = 'gold' WHERE id IN (SELECT id FROM units WHERE type = 'villager' AND task = 'idle' LIMIT 2);",
      "SELECT id, x, y, amount FROM resource_nodes WHERE resource = 'gold' ORDER BY dist(x, y, 20, 20) LIMIT 5;",
      "UPDATE units SET task = 'food', target_id = 123 WHERE id = 5;",
      "UPDATE buildings SET rally_task = 'wood' WHERE type = 'town_center';",
    ],
    'cheat.build': [
      "INSERT INTO buildings (type) VALUES ('house');",
      "INSERT INTO buildings (type, near_x, near_y) VALUES ('farm', 20, 24);",
      "INSERT INTO buildings (type, x, y) VALUES ('house', 20, 24);",
      "UPDATE units SET task = 'build', target_id = last_insert_rowid() WHERE id IN (2, 3);",
      "UPDATE units SET task = 'build' WHERE type = 'villager' AND task = 'idle';",
      "UPDATE units SET task = 'repair', target_id = 1 WHERE id IN (2, 3);",
      'SELECT type, size, wood_cost, stone_cost, build_time FROM building_types;',
    ],
    'cheat.train': [
      "INSERT INTO units (type) VALUES ('villager');",
      "INSERT INTO units (type) VALUES ('archer'), ('archer'), ('archer');",
      'SELECT * FROM production;',
      'DELETE FROM production WHERE id = 7;',
      "UPDATE buildings SET rally_x = 30, rally_y = 30 WHERE type = 'barracks';",
    ],
    'cheat.war': [
      "UPDATE units SET task = 'attack' WHERE owner = 1 AND type <> 'villager';",
      "UPDATE units SET task = 'attack', target_x = 40, target_y = 12 WHERE owner = 1 AND type <> 'villager';",
      "UPDATE units SET task = 'attack', target_id = (SELECT id FROM buildings WHERE owner = 2 LIMIT 1) WHERE type = 'swordsman';",
      "UPDATE units SET task = 'move', target_x = 20, target_y = 20 WHERE type IN ('archer', 'crossbowman');",
    ],
    'cheat.events': [
      "CREATE EVENT busy ON SCHEDULE EVERY 5 SECOND DO UPDATE units SET task = 'wood' WHERE id IN (SELECT id FROM idle_villagers);",
      "CREATE EVENT grow ON SCHEDULE EVERY 30 SECOND DO BEGIN INSERT INTO units (type) VALUES ('villager'); INSERT INTO buildings (type) VALUES ('house'); END;",
      'SELECT * FROM events;',
      'ALTER EVENT busy DISABLE;',
      'ALTER EVENT busy ENABLE;',
      'DROP EVENT busy;',
    ],
    'cheat.allies': [
      'SELECT id, name, team, is_you FROM players;',
      "INSERT INTO tributes (to_player, resource, amount) VALUES (2, 'wood', 100);",
      'SELECT * FROM tributes;',
    ],
  };

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function formatTime(sec) {
    const s = Math.floor(sec);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : String(m).padStart(2, '0')) + ':' + String(r).padStart(2, '0');
  }

  function levenshtein(a, b) {
    const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) dp[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
    }
    return dp[a.length][b.length];
  }

  function closest(word, candidates) {
    let best = null, bestD = Infinity;
    for (const c of candidates) {
      const d = levenshtein(word.toLowerCase(), c);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    return bestD <= Math.max(2, Math.floor(word.length / 3)) ? best : null;
  }

  // Turns a worker error string into {text, hint}.
  function describeError(raw, sql) {
    const game = AOS.I18n.gameError(raw);
    if (game) return { text: game, hint: null };
    const text = raw.replace(/^Error:\s*/, '');
    const columns = AOS.Schema.tables.flatMap((tb) => tb.columns.map((c) => c[0]));
    const tables = AOS.Schema.tables.map((tb) => tb.name);
    let m;
    let hint = null;
    if ((m = /no such column: (\S+)/.exec(text))) {
      const name = m[1].replace(/^.*\./, '');
      const values = [...D.TASKS, ...Object.keys(D.UNIT_TYPES), ...Object.keys(D.BUILDING_TYPES), ...D.RESOURCES];
      if (values.includes(name.toLowerCase())) hint = t('hint.strings');
      else {
        const s = closest(name, columns);
        hint = t('hint.noSuchColumn', { name }) + (s ? ' ' + t('hint.didYouMean', { suggestion: s }) : '');
      }
    } else if ((m = /no such table: (\S+)/.exec(text))) {
      const s = closest(m[1], tables);
      hint = t('hint.noSuchTable', { name: m[1], list: tables.join(', ') }) + (s ? ' ' + t('hint.didYouMean', { suggestion: s }) : '');
    } else if ((m = /near "(.*?)": syntax error/.exec(text))) {
      hint = t('hint.syntax', { near: m[1] });
      if (/"/.test(sql || '')) hint += ' ' + t('hint.strings');
    } else if (/incomplete input/.test(text)) hint = t('hint.incomplete');
    else if ((m = /ambiguous column name: (\S+)/.exec(text))) hint = t('hint.ambiguous', { name: m[1] });
    return { text, hint };
  }

  function summaryText(s) {
    const parts = [];
    for (const [task, n] of Object.entries(s.orders)) parts.push(t('feedback.orders', { n, task: t('task.' + task) }));
    if (s.placedAt && s.placedAt.length) {
      parts.push(t('feedback.placed', { list: s.placedAt.map((b) => t('feedback.placedAt', { building: t('building.' + b.type), id: b.id, x: b.x, y: b.y })).join(', ') }));
    } else if (s.placed.length) parts.push(t('feedback.placed', { list: s.placed.map((b) => t('building.' + b)).join(', ') }));
    if (s.autoBuilders) parts.push(t('feedback.autoBuilders', { n: s.autoBuilders }));
    for (const e of s.events || []) parts.push(t('feedback.event.' + e.op, { name: e.name }));
    const trained = Object.entries(s.trained);
    if (trained.length) parts.push(t('feedback.trained', { list: trained.map(([u, n]) => n + 'x ' + t('unit.' + u)).join(', ') }));
    if (s.cancelled) parts.push(t('feedback.cancelled', { n: s.cancelled }));
    if (s.killed) parts.push(t('feedback.killed', { n: s.killed }));
    if (s.demolished) parts.push(t('feedback.demolished', { n: s.demolished }));
    if (s.rally) parts.push(t('feedback.rally', { n: s.rally }));
    for (const tr of s.tributes || []) parts.push(t('feedback.tribute', { amount: tr.amount, resource: t('res.' + tr.resource), player: AOS.Player.name(tr.to) || tr.to }));
    return parts;
  }

  function isReadOnlyResult(result) {
    return result.ok && result.results && result.results.length > 0 && result.results.every((r) => r.kind === 'rows');
  }

  function objectiveText(o) {
    switch (o.type) {
      case 'gather':
        return t('objective.gather', { amount: o.amount, resource: t('res.' + o.resource) });
      case 'build':
        return t('objective.build', { count: o.count, building: t('building.' + o.building) });
      case 'train':
        return t('objective.train', { count: o.count, unit: t('unit.' + o.unit) });
      case 'survive':
        return t('objective.survive', { minutes: Math.round(o.seconds / 60) });
      case 'destroy':
        return t('objective.destroy', { building: t('building.' + o.building) });
      case 'have_units':
        return t('objective.haveUnits', { count: o.count, unit: t('unit.' + o.unit) });
      case 'working':
        return t('objective.working', { count: o.count, resource: t('res.' + o.task) });
      case 'repair':
        return t('objective.repair', { count: o.count });
      case 'stock':
        return t('objective.stock', { amount: o.amount, resource: t('res.' + o.resource) });
      case 'events':
        return t('objective.events', { count: o.count });
    }
    return o.type;
  }

  const Hud = {
    els: null,

    init(els) {
      this.els = els;
    },

    // rates: actions in the last minute of real time, {typed, events}.
    setResources(res, time, rates) {
      const e = this.els;
      for (const r of D.RESOURCES) e.res[r].textContent = Math.floor(res[r]);
      e.res.pop.textContent = res.pop + ' / ' + res.popCap;
      e.res.pop.classList.toggle('full', res.pop >= res.popCap);
      e.time.textContent = formatTime(time);
      e.cpm.textContent = rates.typed;
      e.epm.textContent = rates.events;
      e.tpm.textContent = rates.typed + rates.events;
    },

    // canPin: offer to pin a successful read-only command as a live window.
    showResult(result, sql, helpers, canPin) {
      const box = this.els.result;
      let html = '';
      // Training and tribute inserts are swallowed by a trigger (0 rows); the summary below reports them instead.
      const sum = result.ok && result.summary;
      const trains = sum && (Object.keys(sum.trained).length || (sum.tributes && sum.tributes.length));
      for (const r of result.results || []) {
        if (trains && r.kind === 'write' && r.verb === 'INSERT' && r.changes === 0) continue;
        html += this.resultBlock(r);
      }
      if (result.ok) {
        const lines = summaryText(result.summary || { orders: {}, placed: [], trained: {} });
        if (lines.length) html += `<div class="res-ok">${lines.map(esc).join('<br>')}</div>`;
        else if (!(result.results || []).some((r) => r.kind === 'rows')) html += `<div class="res-ok">${esc(t('feedback.ok'))}</div>`;
        if (canPin && isReadOnlyResult(result)) html += `<button class="btn small" data-pin>${esc(t('hud.pin'))}</button>`;
      } else {
        const err = describeError(result.error, sql);
        const which = (result.results || []).length || result.statementIndex ? ` <small>(${esc(t('hud.statement', { n: result.statementIndex + 1 }))})</small>` : '';
        html += `<div class="res-err">${esc(err.text)}${which}</div>`;
        if (err.hint && helpers) html += `<div class="res-hint">${esc(err.hint)}</div>`;
      }
      if (result.ms != null) html += `<div class="res-ms">${esc(t('hud.ms', { ms: result.ms }))}</div>`;
      box.innerHTML = html;
      box.scrollTop = 0;
    },

    // sort: {col, desc} makes the column headers clickable (data-sort) and marks the sorted one.
    resultBlock(r, sort) {
      if (r.kind === 'write') {
        return `<div class="res-write">${esc(t('hud.changes', { verb: r.verb, n: r.changes }))}</div>`;
      }
      if (!r.rows.length) return `<div class="res-empty">${esc(t('hud.noRows'))}</div>`;
      const arrow = (c) => (sort && sort.col === c ? (sort.desc ? ' ▼' : ' ▲') : '');
      const head = r.columns.map((c) => (sort ? `<th data-sort="${esc(c)}">${esc(c)}${arrow(c)}</th>` : `<th>${esc(c)}</th>`)).join('');
      const body = r.rows
        .map((row) => '<tr>' + row.map((v) => (v == null ? '<td class="null">NULL</td>' : `<td>${esc(v)}</td>`)).join('') + '</tr>')
        .join('');
      const info = r.total > r.rows.length ? t('hud.rowsTruncated', { shown: r.rows.length, total: r.total }) : t('hud.rows', { n: r.total });
      return `<div class="res-info">${esc(info)}</div><table class="res-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
    },

    log(text, cls, time) {
      const li = document.createElement('li');
      li.className = cls || '';
      li.innerHTML = `<span class="log-time">${formatTime(time || 0)}</span> ${esc(text)}`;
      this.els.log.prepend(li);
      while (this.els.log.children.length > 150) this.els.log.lastChild.remove();
    },

    // One command log entry; data-index points into the game's history list.
    historyItem(e, index) {
      const li = document.createElement('li');
      li.dataset.index = index;
      li.className = e.ok ? 'ok' : e.skipped ? 'skipped' : 'failed';
      li.title = t('history.clickHint');
      const who = e.kind === 'event' ? t('history.event', { name: e.name }) : t('history.command');
      const status = e.ok ? '✔' : e.skipped ? '⏭' : '✖';
      const error = e.ok ? '' : `<div class="hist-error">${esc(describeError(e.error || '').text)}</div>`;
      li.innerHTML = `<div class="hist-head"><span class="log-time">${formatTime(e.time || 0)}</span> <b>${status}</b> ` +
        `<span class="hist-who ${e.kind}">${esc(who)}</span><span class="hist-ms">${e.ms != null ? esc(t('hud.ms', { ms: e.ms })) : ''}</span></div>` +
        `<code class="hist-sql">${esc(e.sql)}</code>${error}`;
      return li;
    },

    toast(text, cls) {
      const div = document.createElement('div');
      div.className = 'toast ' + (cls || '');
      div.textContent = text;
      this.els.toasts.appendChild(div);
      setTimeout(() => div.classList.add('fade'), 3500);
      setTimeout(() => div.remove(), 4300);
      while (this.els.toasts.children.length > 4) this.els.toasts.firstChild.remove();
    },

    eventText(e) {
      switch (e.type) {
        case 'underAttack':
          return { text: t('event.underAttack', { x: Math.floor(e.x), y: Math.floor(e.y) }), cls: 'bad', toast: true };
        case 'trained':
          return AOS.Player.isMe(e.owner) ? { text: t('event.trained', { unit: t('unit.' + e.unit), id: e.id }), cls: 'good' } : null;
        case 'built':
          return AOS.Player.isMe(e.owner) ? { text: t('event.built', { building: t('building.' + e.building), id: e.id }), cls: 'good', toast: true } : null;
        case 'repaired':
          return AOS.Player.isMe(e.owner) ? { text: t('event.repaired', { building: t('building.' + e.building), id: e.id }), cls: 'good' } : null;
        case 'repairNoRes':
          return AOS.Player.isMe(e.owner) ? { text: t('event.repairNoRes', { id: e.id, resource: t('res.' + e.resource) }), cls: 'warn', toast: true } : null;
        case 'noResource':
          return AOS.Player.isMe(e.owner) ? { text: t('event.noResource', { id: e.id, resource: t('res.' + e.resource) }), cls: 'warn', toast: true } : null;
        case 'noDropoff':
          return AOS.Player.isMe(e.owner) ? { text: t('event.noDropoff', { id: e.id }), cls: 'warn', toast: true } : null;
        case 'stuck':
          return AOS.Player.isMe(e.owner) ? { text: t('event.stuck', { id: e.id }), cls: 'warn' } : null;
        case 'wave':
          return { text: t('event.wave'), cls: 'bad', toast: true };
        case 'waveIncoming':
          return { text: t('event.waveIncoming', { wave: e.wave, count: e.count }), cls: 'bad', toast: true };
        case 'waveCleared':
          return { text: t('event.waveCleared', { wave: e.wave, bonus: e.bonus }), cls: 'good', toast: true };
        case 'eventFailed':
          return { text: t('event.eventFailed', { name: e.name, error: describeError(e.error).text }), cls: 'warn', toast: true };
        case 'eventsPaused':
          return { text: t('event.eventsPaused'), cls: 'bad', toast: true };
        case 'eventsResumed':
          return { text: t('event.eventsResumed'), cls: 'good', toast: true };
        case 'objectiveDone':
          return { text: t('event.objectiveDone', { text: objectiveText(e.objective) }), cls: 'good', toast: true };
        case 'tributeSent':
          return { text: t('event.tributeSent', { amount: e.amount, resource: t('res.' + e.resource), player: AOS.Player.name(e.to) || e.to }), cls: 'good' };
        case 'tributeReceived':
          return { text: t('event.tributeReceived', { amount: e.amount, resource: t('res.' + e.resource), player: AOS.Player.name(e.from) || e.from }), cls: 'good', toast: true };
        case 'destroyed':
          return AOS.Player.isMe(e.owner)
            ? { text: t('event.destroyedOwn', { building: t('building.' + e.building), id: e.id }), cls: 'bad', toast: true }
            : { text: t('event.destroyedEnemy', { building: t('building.' + e.building) }), cls: 'good', toast: true };
      }
      return null;
    },

    renderSchema(onPick, onShowData) {
      const box = this.els.schema;
      box.innerHTML = AOS.Schema.tables
        .map((tb) => {
          const cols = tb.columns
            .map(([name, def]) => {
              const writable = tb.writable && tb.writable.includes(name);
              return `<li data-insert="${esc(name)}"><span class="col-name${writable ? ' writable' : ''}">${esc(name)}</span><span class="col-type">${esc(def.split(' ')[0])}</span></li>`;
            })
            .join('');
          const badge = tb.readOnly ? t('hud.readOnly') : '';
          const show = onShowData ? `<button class="show-data" data-show="${esc(tb.name)}" title="${esc(t('hud.showData'))}">▦</button>` : '';
          return `<details class="schema-table"><summary><span data-insert="${esc(tb.name)}">${esc(tb.name)}</span><em>${esc(badge)}</em>${show}</summary>
            <p>${esc(t('schema.' + tb.name))}</p><ul>${cols}</ul></details>`;
        })
        .join('') + `<p class="schema-legend"><span class="col-name writable">abc</span> = ${esc(t('hud.columnsWritable'))}</p>`;
      box.onclick = (e) => {
        const show = e.target.closest('[data-show]');
        if (show) {
          e.preventDefault();
          onShowData(show.dataset.show);
          return;
        }
        const el = e.target.closest('[data-insert]');
        if (el) {
          e.preventDefault();
          onPick(el.dataset.insert);
        }
      };
    },

    renderCheatsheet(box, onPick) {
      let html = `<p class="cheat-note">${esc(t('cheat.tasks'))}</p><p class="cheat-note">${esc(t('cheat.dist'))}</p>`;
      for (const [title, list] of Object.entries(CHEATSHEET)) {
        html += `<h4>${esc(t(title))}</h4>` + list.map((sql) => `<pre class="cheat-sql" data-sql="${esc(sql)}">${AOS.SqlHighlight(sql)}</pre>`).join('');
      }
      box.innerHTML = html;
      box.onclick = (e) => {
        const el = e.target.closest('[data-sql]');
        if (el && onPick) onPick(el.dataset.sql);
      };
    },

    renderObjectives(list) {
      const box = this.els.objectives;
      if (!list || !list.length) {
        box.hidden = true;
        return;
      }
      box.hidden = false;
      box.innerHTML = `<h4>${esc(t('hud.objectives'))}</h4><ul>` + list
        .map((o) => {
          const progress = o.type === 'destroy' ? '' : ` <small>${Math.min(o.value, o.target)} / ${o.target}</small>`;
          return `<li class="${o.done ? 'done' : ''}">${esc(objectiveText(o))}${progress}</li>`;
        })
        .join('') + '</ul>';
    },

    showInfo(pick) {
      const box = this.els.info;
      if (!pick || pick.kind === 'tile') {
        box.innerHTML = pick ? `<b>${esc(t('hud.tile', pick.tile))}</b>` : '';
        box.hidden = !pick;
        return;
      }
      const e = pick.entity;
      let html = '';
      if (pick.kind === 'unit') {
        html = `<b>${esc(t('unit.' + e.type))}</b> <code>id ${e.id}</code> <span class="owner o${e.owner}">owner ${e.owner}</span><br>` +
          `HP ${Math.ceil(e.hp)} / ${e.maxHp} &middot; x ${Math.floor(e.x)}, y ${Math.floor(e.y)}` +
          (e.task ? ` &middot; ${esc(t('task.' + e.task))}` : '') + (e.carry ? ` &middot; ${esc(t('res.' + e.carry))}` : '');
      } else if (pick.kind === 'building') {
        html = `<b>${esc(t('building.' + e.type))}</b> <code>id ${e.id}</code> <span class="owner o${e.owner}">owner ${e.owner}</span><br>` +
          `HP ${Math.ceil(e.hp)} / ${e.maxHp} &middot; x ${e.x}, y ${e.y} &middot; ${Math.floor(e.progress * 100)}%`;
        if (e.queue && e.queue.length) {
          html += `<br>${esc(t('hud.queue'))}: ` + e.queue.map((q) => `${esc(t('unit.' + q.type))} <code>${q.id}</code> ${Math.floor(q.progress * 100)}%`).join(', ');
        }
      } else if (pick.kind === 'node') {
        html = `<b>${esc(t('node.' + e.type))}</b> <code>id ${e.id}</code><br>x ${e.x}, y ${e.y} &middot; ${Math.floor(e.amount)} / ${e.max}`;
      }
      box.innerHTML = html;
      box.hidden = false;
    },

    renderDefender(d) {
      const box = this.els.objectives;
      box.hidden = false;
      box.innerHTML = `<h4>${esc(t('menu.defender'))}</h4><ul class="defender">` +
        `<li>${esc(t('hud.wave', { n: d.wave }))}</li>` +
        `<li>${esc(t('hud.nextWave', { time: formatTime(d.nextIn) }))}</li>` +
        `<li>${esc(t('hud.score', { n: d.score }))}</li></ul>`;
    },

    // rank: index of the row to highlight, -1 for none.
    highscoreTable(list, rank) {
      if (!list.length) return `<p class="desc">${esc(t('menu.noHighscores'))}</p>`;
      const head = ['hs.rank', 'hs.name', 'hs.score', 'hs.wave', 'hs.time', 'hs.difficulty', 'hs.size', 'hs.date'].map((k) => `<th>${esc(t(k))}</th>`).join('');
      const rows = list.map((e, i) => `<tr class="${i === rank ? 'mine' : ''}">` + [
        i + 1, e.name, e.score, e.wave, formatTime(e.time), t('difficulty.' + e.difficulty), t('size.' + e.size), e.date,
      ].map((v) => `<td>${esc(v)}</td>`).join('') + '</tr>').join('');
      return `<table class="highscores"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
    },

    // Live contents of one table: results = [count, rows] from the data view query.
    renderData(box, result, sort) {
      if (!result.ok) {
        box.innerHTML = `<div class="res-err">${esc(describeError(result.error).text)}</div>`;
        return;
      }
      const [count, rows] = result.results;
      box.innerHTML = this.resultBlock(Object.assign({}, rows, { total: count.rows[0][0] }), sort);
    },

    renderPin(box, result) {
      box.innerHTML = result.ok
        ? result.results.map((r) => this.resultBlock(r)).join('')
        : `<div class="res-err">${esc(describeError(result.error).text)}</div>`;
    },

    // End of a LAN game: one column per player, the winners marked.
    compareTable(stats, time, winners) {
      const minutes = Math.max(time / 60, 1 / 60);
      const players = AOS.Player.all();
      const sum = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0);
      const name = (p) => p.name || t('lan.slot.ai', { difficulty: t('difficulty.' + p.difficulty) });
      const rows = [
        ['end.commands', (s) => s.commands || 0],
        ['end.failed', (s) => s.failed || 0],
        ['end.eventRuns', (s) => s.eventRuns || 0],
        ['end.tpm', (s) => (((s.commands || 0) + (s.eventRuns || 0)) / minutes).toFixed(1)],
        ...D.RESOURCES.map((r) => [t('end.gatheredOne', { resource: t('res.' + r) }), (s) => Math.floor(s.gathered[r])]),
        ['end.trainedTotal', (s) => sum(s.trained)],
        ['end.builtTotal', (s) => sum(s.built)],
        ['end.kills', (s) => s.kills],
        ['end.losses', (s) => s.losses],
        ['end.tributeSent', (s) => s.tributeSent || 0],
        ['end.tributeReceived', (s) => s.tributeReceived || 0],
      ];
      const head = players.map((p) => {
        const won = (winners || []).includes(p.id) ? ' 👑' : '';
        return `<th class="${AOS.Player.isMe(p.id) ? 'me' : ''}"><span class="lan-color" style="background:${p.color}"></span> ${esc(name(p))}${won}</th>`;
      }).join('');
      const body = rows.map(([label, get]) => {
        const text = label.startsWith('end.') ? t(label) : label;
        return `<tr><th>${esc(text)}</th>${players.map((p) => `<td>${esc(get(stats[p.id] || { gathered: {} }))}</td>`).join('')}</tr>`;
      }).join('');
      return `<p>${esc(t('end.time'))}: ${esc(formatTime(time))}</p><table class="stats compare"><tr><th></th>${head}</tr>${body}</table>`;
    },

    endScreen(result, stats, time, missionId, defender) {
      const s = stats[AOS.Player.me] || {};
      const minutes = Math.max(time / 60, 1 / 60);
      const typed = s.commands || 0;
      const events = s.eventRuns || 0;
      const rows = [
        [t('end.time'), formatTime(time)],
        [t('end.commands'), typed],
        [t('end.failed'), s.failed || 0],
        [t('end.eventRuns'), events],
        [t('end.totalRuns'), typed + events],
        [t('end.cpm'), (typed / minutes).toFixed(1)],
        [t('end.epm'), (events / minutes).toFixed(1)],
        [t('end.tpm'), ((typed + events) / minutes).toFixed(1)],
        [t('end.gathered'), D.RESOURCES.map((r) => `${s.gathered[r]} ${t('res.' + r)}`).join(', ')],
        [t('end.trained'), Object.entries(s.trained).map(([u, n]) => `${n}x ${t('unit.' + u)}`).join(', ') || '-'],
        [t('end.kills'), s.kills],
        [t('end.losses'), s.losses],
      ];
      if (defender) rows.unshift([t('end.score'), defender.score], [t('end.wave'), defender.wave], [t('end.wavesCleared'), defender.cleared]);
      const title = defender ? t('end.defenderOver') : t('end.' + result);
      return `<h2 class="${result}">${esc(title)}</h2>` + (missionId ? `<p>${esc(t('mission.' + missionId + '.title'))}</p>` : '') +
        `<table class="stats">${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>`;
    },
  };

  AOS.Hud = Hud;
  AOS.HudUtil = { esc, formatTime, describeError, objectiveText, isReadOnlyResult };
})(window);
