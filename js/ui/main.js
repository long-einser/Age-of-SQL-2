// App shell: menus, settings, the worker connection (with hang watchdog), input handling and the frame loop.
(function () {
  const AOS = window.AOS;
  const D = AOS.Data;
  const t = (k, p) => AOS.I18n.t(k, p);
  const $ = (id) => document.getElementById(id);
  // The ?v= of this script tag in index.html; handed on to the worker so a new release never mixes with cached files.
  const ASSET_VERSION = new URL(document.currentScript.src).search;
  const QUERY_TIMEOUT_S = 3;
  const SPEED_MIN = 0.1;
  const SPEED_MAX = 10;
  const SETTINGS_KEY = 'aos2.settings';
  const CAMPAIGN_KEY = 'aos2.campaign';
  const HIGHSCORE_KEY = 'aos2.highscores';
  const HIGHSCORE_MAX = 10;
  // Skirmish and defender pages share the same settings.
  const OPTION_SETS = [
    { mode: 'opt-mode', desc: 'opt-mode-desc', difficulty: 'opt-difficulty', size: 'opt-size', seed: 'opt-seed', random: 'opt-seed-random' },
    { mode: 'opt-def-mode', desc: 'opt-def-mode-desc', difficulty: 'opt-def-difficulty', size: 'opt-def-size', seed: 'opt-def-seed', random: 'opt-def-seed-random' },
  ];

  const settings = Object.assign(
    { lang: /^de\b/i.test(navigator.language || '') ? 'de' : 'en', helpers: true, music: true, volume: 15, speed: 1, mode: 'standard', difficulty: 'normal', mapSize: 'medium', seed: randomSeed(), playerName: '' },
    JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'),
  );
  const saveSettings = () => localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));

  // Typed speed, clamped to the allowed range; invalid input keeps the old value.
  function parseSpeed(text, fallback) {
    const v = Number(String(text).replace(',', '.'));
    if (!Number.isFinite(v) || v <= 0) return fallback;
    return Math.round(Math.min(SPEED_MAX, Math.max(SPEED_MIN, v)) * 100) / 100;
  }

  function randomSeed() {
    return Math.floor(Math.random() * 1000000);
  }

  // ---------- menus ----------

  function applyI18n() {
    AOS.I18n.setLanguage(settings.lang);
    document.documentElement.lang = settings.lang;
    for (const b of document.querySelectorAll('[data-lang]')) b.classList.toggle('active', b.dataset.lang === settings.lang);
    if (game && game.worker) game.worker.postMessage({ type: 'language', language: settings.lang });
    for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
    showMenuTitle();
    $('sql').placeholder = t('hud.placeholder');
    if (game) $('game-title').textContent = gameTitle(game.opts);
    const modes = Object.keys(D.MODES).map((m) => [m, t('mode.' + m)]);
    for (const o of OPTION_SETS) {
      fillSelect($(o.mode), modes, settings.mode);
      fillSelect($(o.difficulty), ['easy', 'normal', 'hard'].map((d) => [d, t('difficulty.' + d)]), settings.difficulty);
      fillSelect($(o.size), Object.keys(D.MAP_SIZES).map((s) => [s, t('size.' + s)]), settings.mapSize);
      $(o.seed).value = settings.seed;
      $(o.desc).textContent = t('mode.' + settings.mode + '.desc');
    }
    fillSelect($('opt-mode-campaign'), modes, settings.mode);
    fillSelect($('opt-lang'), Object.entries(AOS.I18n.languages), settings.lang);
    $('opt-speed').value = settings.speed;
    for (const el of document.querySelectorAll('[data-i18n-title]')) el.title = t(el.dataset.i18nTitle);
    $('opt-helpers').checked = settings.helpers;
    $('opt-music').checked = settings.music;
    $('opt-volume').value = settings.volume;
    $('opt-volume-value').textContent = settings.volume + ' %';
    $('opt-def-name').value = settings.playerName;
    renderHighscores();
    AOS.Lan.render();
    applyToolsVisibility();
    renderHistory();
    renderMissions();
    AOS.Hud.renderCheatsheet($('menu-cheatsheet'), null);
    AOS.Hud.renderSchema((text) => editor.insert(text), showData);
    AOS.Hud.renderCheatsheet($('tab-cheat'), (sql) => {
      editor.value = sql;
      editor.focus();
    });
  }

  function fillSelect(sel, options, value) {
    sel.innerHTML = options.map(([v, label]) => `<option value="${v}">${AOS.HudUtil.esc(label)}</option>`).join('');
    sel.value = value;
  }

  let menuPage = 'main';

  function showPage(name) {
    menuPage = name;
    for (const p of document.querySelectorAll('.menu-page')) p.hidden = p.id !== 'page-' + name;
    showMenuTitle();
  }

  function showMenuTitle() {
    $('menu-title').textContent = t('menu.' + menuPage);
    snapMenuOrnaments();
  }

  // The window frame is scaled by 0.72 (plate width = content + 2 x 70 px padding, the ends sit in the padding), so centred ornaments land on fractional pixels and blur; snap them to whole pixels.
  function snapMenuOrnaments() {
    for (const el of document.querySelectorAll('#menu-screen .nameplate, #menu-screen .gargoyle')) {
      el.style.translate = '';
      el.style.width = '';
      const w = el.getBoundingClientRect().width;
      if (w === 0) continue;
      if (el.classList.contains('nameplate')) el.style.width = (Math.ceil(w / 2) * 2 - 140) + 'px';
      const r = el.getBoundingClientRect();
      el.style.translate = (Math.round(r.left) - r.left) + 'px ' + (Math.round(r.top) - r.top) + 'px';
    }
  }

  function completedMissions() {
    return JSON.parse(localStorage.getItem(CAMPAIGN_KEY) || '[]');
  }

  // ---------- defender highscores (top 10 per mode, stored in this browser) ----------

  function loadHighscores() {
    return JSON.parse(localStorage.getItem(HIGHSCORE_KEY) || '{}');
  }

  // Returns the list of the mode and the entry's place in it (-1 if it did not make the list).
  function saveHighscore(mode, entry) {
    const all = loadHighscores();
    const list = (all[mode] || []).concat(entry).sort((a, b) => b.score - a.score).slice(0, HIGHSCORE_MAX);
    all[mode] = list;
    localStorage.setItem(HIGHSCORE_KEY, JSON.stringify(all));
    return { list, rank: list.indexOf(entry) };
  }

  function renderHighscores() {
    $('highscore-title').textContent = t('menu.highscores', { mode: t('mode.' + settings.mode) });
    $('highscores').innerHTML = AOS.Hud.highscoreTable(loadHighscores()[settings.mode] || [], -1);
  }

  function renderMissions() {
    const done = completedMissions();
    const esc = AOS.HudUtil.esc;
    $('mission-list').innerHTML = AOS.Campaign.map((m, i) => {
      const unlocked = AOS.isMissionUnlocked(i, done);
      const finished = done.includes(m.id);
      const status = finished ? t('menu.completed') : unlocked ? '' : t('menu.locked');
      const mark = finished ? ' <span class="done-mark" aria-hidden="true">✓</span>' : '';
      return `<li class="${unlocked ? '' : 'locked'}" title="${esc(status)}"><button class="btn mission" data-mission="${m.id}" ${unlocked ? '' : 'disabled'}>${esc(t('mission.' + m.id + '.title'))}${mark}</button></li>`;
    }).join('');
  }

  function bindMenu() {
    document.addEventListener('click', (e) => {
      const go = e.target.closest('[data-go]');
      if (go) showPage(go.dataset.go);
      const mission = e.target.closest('[data-mission]');
      if (mission && !mission.disabled) startGame({ missionId: mission.dataset.mission, mode: settings.mode });
    });
    for (const b of document.querySelectorAll('[data-lang]')) {
      b.addEventListener('click', () => {
        settings.lang = b.dataset.lang;
        saveSettings();
        applyI18n();
      });
    }
    const bindSetting = (id, key, after) =>
      $(id).addEventListener('change', (e) => {
        settings[key] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
        saveSettings();
        if (after) after();
      });
    for (const o of OPTION_SETS) {
      bindSetting(o.mode, 'mode', applyI18n);
      bindSetting(o.difficulty, 'difficulty', applyI18n);
      bindSetting(o.size, 'mapSize', applyI18n);
      $(o.seed).addEventListener('change', (e) => {
        settings.seed = Math.max(0, Math.floor(Number(e.target.value) || 0));
        saveSettings();
        applyI18n();
      });
      $(o.random).addEventListener('click', () => {
        settings.seed = randomSeed();
        saveSettings();
        applyI18n();
      });
    }
    bindSetting('opt-mode-campaign', 'mode', applyI18n);
    bindSetting('opt-def-name', 'playerName');
    bindSetting('opt-lang', 'lang', applyI18n);
    bindSetting('opt-helpers', 'helpers');
    bindSetting('opt-music', 'music', () => menuMusic(!$('menu-screen').hidden));
    $('opt-volume').addEventListener('input', (e) => {
      settings.volume = Number(e.target.value);
      $('opt-volume-value').textContent = settings.volume + ' %';
      $('menu-music').volume = settings.volume / 100;
    });
    $('opt-volume').addEventListener('change', saveSettings);
    $('opt-speed').addEventListener('change', (e) => {
      settings.speed = parseSpeed(e.target.value, settings.speed);
      e.target.value = settings.speed;
      saveSettings();
    });
    $('start-skirmish').addEventListener('click', () =>
      startGame({ seed: settings.seed, mapSize: settings.mapSize, difficulty: settings.difficulty, mode: settings.mode }),
    );
    $('start-defender').addEventListener('click', () =>
      startGame({ gameType: 'defender', seed: settings.seed, mapSize: settings.mapSize, difficulty: settings.difficulty, mode: settings.mode }),
    );
  }

  // ---------- menu music: only while the menus are open ----------

  let musicWaiting = false;

  // Browsers block sound until the first click or key press; then the music starts if the menu is still open.
  function menuMusic(on) {
    const audio = $('menu-music');
    audio.volume = settings.volume / 100;
    if (!on || !settings.music) {
      audio.pause();
      audio.currentTime = 0;
      return;
    }
    audio.play().catch(() => {
      if (musicWaiting) return;
      musicWaiting = true;
      const retry = () => {
        musicWaiting = false;
        window.removeEventListener('pointerdown', retry);
        window.removeEventListener('keydown', retry);
        if (!$('menu-screen').hidden) menuMusic(true);
      };
      window.addEventListener('pointerdown', retry);
      window.addEventListener('keydown', retry);
    });
  }

  // ---------- start screen ----------

  function showIntro() {
    AOS.Intro.start($('intro-battle'));
    const enter = (e) => {
      if (e.type === 'keydown' && !['Enter', ' '].includes(e.key)) return;
      window.removeEventListener('keydown', enter);
      $('intro-screen').removeEventListener('click', enter);
      AOS.Intro.stop();
      $('intro-screen').hidden = true;
      $('menu-screen').hidden = false;
      menuMusic(true);
    };
    $('intro-screen').addEventListener('click', enter);
    window.addEventListener('keydown', enter);
  }

  // ---------- game session ----------

  let game = null;

  function modeRules() {
    return D.MODES[game ? game.mode : settings.mode];
  }

  function helpersOn() {
    const rules = modeRules();
    return rules.help && (!rules.helpToggle || settings.helpers);
  }

  // Name plate in the top bar, like the age plate in classic RTS games.
  function gameTitle(opts) {
    const kind = opts.missionId ? t('mission.' + opts.missionId + '.title') : t(opts.gameType === 'defender' ? 'menu.defender' : 'menu.skirmish');
    return kind + ' · ' + t('mode.' + opts.mode);
  }

  // remote: a LAN game; its adapter replaces the worker and talks to the server.
  function startGame(opts, remote) {
    stopGame();
    game = {
      opts,
      remote: remote || null,
      mp: null, // LAN game state from the server: paused, hold, missing, speed, canPause
      spectator: false,
      mode: opts.mode,
      missionId: opts.missionId || null,
      worker: null,
      backup: null,
      pending: new Map(),
      nextCmd: 1,
      snap: null,
      paused: false,
      speed: settings.speed,
      commandTimes: [],
      history: [],
      peeks: new Map(),
      pins: [],
      lastSql: null,
      eventTimes: [],
      eventRuns: 0,
      centered: false,
      loading: true,
      result: null,
      lastSnapAt: performance.now(),
      snapInterval: 100,
    };
    const mission = opts.missionId ? AOS.Campaign.find((c) => c.id === opts.missionId) : null;
    editor.hiddenWords = new Set(opts.mode === 'standard' && !(mission && mission.allowTownHall) ? ['town_hall'] : []);
    $('menu-screen').hidden = true;
    $('game-screen').hidden = false;
    menuMusic(false);
    $('game-title').textContent = gameTitle(opts);
    $('out-result').textContent = t('hud.loading');
    $('out-log').innerHTML = '';
    renderer.resize();
    if (remote) {
      game.worker = remote;
      remote.onmessage = (e) => onWorkerMessage(remote, e.data);
    } else {
      spawnWorker({ type: 'new', language: settings.lang, opts: Object.assign({ playerName: 'Player' }, opts) });
    }
    updateTopbarButtons();
    applyHelpers();
    applyToolsVisibility();
    renderHistory();
    editor.value = '';
    editor.focus();
  }

  function spawnWorker(firstMessage) {
    const w = new Worker('js/worker/worker.js' + ASSET_VERSION);
    game.worker = w;
    w.onmessage = (e) => onWorkerMessage(w, e.data);
    w.onerror = (e) => AOS.Hud.log('Worker: ' + e.message, 'bad', game && game.snap ? game.snap.time : 0);
    w.postMessage(firstMessage);
  }

  function stopGame() {
    if (!game) return;
    clearRequests();
    game.worker.terminate();
    game = null;
    renderPins();
    AOS.TableHelper.close();
    mapPick = null;
    $('pick-banner').hidden = true;
  }

  function clearRequests() {
    for (const p of game.pending.values()) clearTimeout(p.timer);
    for (const p of game.peeks.values()) clearTimeout(p.timer);
    game.pending.clear();
    game.peeks.clear();
  }

  function onWorkerMessage(worker, m) {
    if (!game || worker !== game.worker) return;
    switch (m.type) {
      case 'init':
        AOS.Player.set(m);
        game.spectator = !!m.spectator;
        renderer.setWorld(m);
        game.centered = false;
        // In a LAN game speed and pause belong to the host and come from the server.
        if (!game.remote) {
          worker.postMessage({ type: 'speed', speed: game.speed });
          if (game.missionId && !game.briefed) {
            game.briefed = true;
            setPaused(true, true);
            showBriefing();
          } else if (game.paused) worker.postMessage({ type: 'pause', paused: true });
        }
        applySpectator();
        if (game.loading) $('out-result').textContent = '';
        game.loading = false;
        break;
      case 'snap':
        onSnapshot(m);
        break;
      case 'backup':
        game.backup = m.state;
        break;
      case 'result': {
        const p = game.pending.get(m.id);
        if (!p) return;
        clearTimeout(p.timer);
        game.pending.delete(m.id);
        game.lastSql = p.sql;
        addHistory({ kind: 'command', sql: p.sql, time: game.snap ? game.snap.time : 0, ok: m.result.ok, error: m.result.error, ms: m.result.ms });
        AOS.Hud.showResult(m.result, p.sql, helpersOn(), toolsAllowed());
        if (m.result.ok) editor.value = '';
        else editor.selectAll();
        break;
      }
      case 'peekResult':
        onPeekResult(m);
        break;
      case 'fatal':
        AOS.Hud.log(m.message, 'bad', game.snap ? game.snap.time : 0);
        console.error(m.message);
        break;
    }
  }

  function onSnapshot(m) {
    const now = performance.now();
    game.snapInterval = Math.min(250, Math.max(60, now - game.lastSnapAt));
    game.lastSnapAt = now;
    game.snap = m;
    renderer.applySnapshot(m);
    if (!game.centered) {
      const tc = m.buildings.find((b) => AOS.Player.isMe(b.owner) && b.type === 'town_center') || m.units.find((u) => AOS.Player.isMe(u.owner)) || (AOS.Player.spectator && m.buildings.find((b) => b.type === 'town_center'));
      if (tc) {
        renderer.centerOn(tc.x + (tc.size || 0) / 2, tc.y + (tc.size || 0) / 2);
        game.centered = true;
      }
    }
    const cutoff = now - 60000;
    for (let i = game.eventRuns; i < m.counters.eventRuns; i++) game.eventTimes.push(now);
    game.eventRuns = m.counters.eventRuns;
    game.commandTimes = game.commandTimes.filter((x) => x > cutoff);
    game.eventTimes = game.eventTimes.filter((x) => x > cutoff);
    AOS.Hud.setResources(m.res, m.time, { typed: game.commandTimes.length, events: game.eventTimes.length });
    for (const e of m.events) {
      if (e.type === 'eventRun') addHistory({ kind: 'event', name: e.name, sql: e.sql, time: e.time, ok: e.ok, error: e.error, ms: e.ms, skipped: e.skipped });
      const text = AOS.Hud.eventText(e);
      if (!text) continue;
      AOS.Hud.log(text.text, text.cls, m.time);
      if (text.toast) AOS.Hud.toast(text.text, text.cls);
    }
    if (m.objectives) AOS.Hud.renderObjectives(m.objectives);
    if (m.defender) AOS.Hud.renderDefender(m.defender);
    $('paused-banner').hidden = !m.paused || !!m.result || !!(game.mp && game.mp.hold);
    if (m.result && !game.result) onGameOver(m);
    else if (m.defeated && !game.defeatShown && game.remote) onLanDefeat(m);
    if (selected) refreshInfo();
  }

  function onGameOver(m) {
    game.result = m.result;
    if (game.remote) return onLanGameOver(m);
    if (m.result === 'victory' && game.missionId) {
      const done = completedMissions();
      if (!done.includes(game.missionId)) {
        done.push(game.missionId);
        localStorage.setItem(CAMPAIGN_KEY, JSON.stringify(done));
      }
    }
    let extra = '';
    if (m.defender) {
      const o = game.opts;
      const entry = {
        name: settings.playerName.trim() || t('menu.defaultName'), score: m.defender.score, wave: m.defender.wave,
        time: Math.floor(m.time), difficulty: o.difficulty, size: o.mapSize, date: new Date().toISOString().slice(0, 10),
      };
      const saved = saveHighscore(o.mode, entry);
      extra = `<h3>${AOS.HudUtil.esc(t('menu.highscores', { mode: t('mode.' + o.mode) }))}</h3>` + AOS.Hud.highscoreTable(saved.list, saved.rank);
    }
    showModal(AOS.Hud.endScreen(m.result, m.stats, m.time, game.missionId, m.defender) + extra, [
      [t('menu.restart'), () => startGame(game.opts)],
      [t('menu.quit'), quitToMenu],
    ]);
  }

  function runCommand(sql) {
    if (!game || !game.worker || game.result) return;
    if (game.spectator) {
      AOS.Hud.showResult({ ok: false, error: 'AOS:' + JSON.stringify({ key: 'mp.spectatorNoSql', params: {} }), results: [] }, sql, false);
      return;
    }
    const id = game.nextCmd++;
    game.commandTimes.push(performance.now());
    // The LAN server has its own watchdog and always answers.
    const timer = game.remote ? null : setTimeout(() => onCommandTimeout(id), QUERY_TIMEOUT_S * 1000);
    game.pending.set(id, { sql, timer });
    game.worker.postMessage({ type: 'exec', id, sql });
  }

  function onCommandTimeout(id) {
    if (!game || !game.pending.has(id)) return;
    const p = game.pending.get(id);
    AOS.Hud.showResult({ ok: false, error: t('hud.timeout', { s: QUERY_TIMEOUT_S }), results: [] }, p.sql, false);
    addHistory({ kind: 'command', sql: p.sql, time: game.snap ? game.snap.time : 0, ok: false, error: t('hud.timeout', { s: QUERY_TIMEOUT_S }), ms: QUERY_TIMEOUT_S * 1000 });
    restartFromBackup();
  }

  // A hanging query blocks the worker: replace it and continue from the last backup.
  function restartFromBackup() {
    clearRequests();
    game.worker.terminate();
    AOS.Hud.log(t('hud.restored'), 'warn', game.snap ? game.snap.time : 0);
    spawnWorker({ type: 'restore', language: settings.lang, state: game.backup });
  }

  // ---------- live table views (data tab and pinned queries) ----------

  const LIVE_REFRESH_MS = 1000;
  const DATA_LIMIT = 100;
  const dataView = { table: 'units', sort: null, last: null };

  // Pinned queries and the command log: off in modes without helpers (ultra, nightmare).
  function toolsAllowed() {
    return modeRules().help;
  }

  function showData(table) {
    dataView.table = table;
    dataView.sort = null;
    $('data-table').value = table;
    selectSideTab('data');
    refreshLive();
  }

  function dataSql() {
    const order = dataView.sort ? ` ORDER BY "${dataView.sort.col}" ${dataView.sort.desc ? 'DESC' : 'ASC'}` : '';
    return `SELECT COUNT(*) FROM ${dataView.table}; SELECT * FROM ${dataView.table}${order} LIMIT ${DATA_LIMIT}`;
  }

  function refreshLive() {
    if (!game || game.loading || game.spectator) return;
    if (!$('side').hidden && !$('tab-data').hidden) {
      peek('data', dataSql(), (r) => {
        if (!game) return;
        const H = AOS.TableHelper;
        const base = H.baseTable(dataView.table);
        AOS.Hud.renderData($('data-view'), r, dataView.sort || { col: null });
        dataView.last = r.ok ? r.results[1] : null;
        if (dataView.last && tableHelperOn()) H.decorate($('data-view'), base, dataView.last.columns, dataView.last.rows);
        $('data-new').hidden = !(tableHelperOn() && ['units', 'buildings', 'production'].includes(base));
      });
    }
    if (!toolsAllowed()) return;
    for (const pin of game.pins) {
      peek('pin' + pin.id, pin.sql, (r) => {
        const box = document.querySelector(`[data-pin-id="${pin.id}"] .pin-body`);
        if (box) AOS.Hud.renderPin(box, r);
      });
    }
  }

  // At most one open request per view, so a slow query never piles up.
  function peek(key, sql, onResult) {
    if (game.peeks.has(key)) return;
    const id = game.nextCmd++;
    const timer = game.remote ? null : setTimeout(() => onPeekTimeout(key), QUERY_TIMEOUT_S * 1000);
    game.peeks.set(key, { id, timer, onResult });
    game.worker.postMessage({ type: 'peek', id, sql });
  }

  function onPeekResult(m) {
    for (const [key, p] of game.peeks) {
      if (p.id !== m.id) continue;
      clearTimeout(p.timer);
      game.peeks.delete(key);
      p.onResult(m.result);
    }
  }

  function onPeekTimeout(key) {
    if (!game || !game.peeks.has(key)) return;
    if (key.startsWith('pin')) {
      game.pins = game.pins.filter((p) => 'pin' + p.id !== key);
      renderPins();
      AOS.Hud.log(t('hud.pinRemoved', { s: QUERY_TIMEOUT_S }), 'warn', game.snap ? game.snap.time : 0);
    } else {
      dataView.sort = null;
      AOS.Hud.log(t('hud.dataTimeout', { s: QUERY_TIMEOUT_S }), 'warn', game.snap ? game.snap.time : 0);
    }
    restartFromBackup();
  }

  // ---------- table helper (standard mode): clicks in the data tab write SQL into the editor ----------

  let mapPick = null;

  function tableHelperOn() {
    return !!modeRules().tableHelper && helpersOn();
  }

  function helperContext() {
    return { world: renderer.world, hidden: editor.hiddenWords };
  }

  function onHelperClick(e) {
    if (!tableHelperOn() || !dataView.last) return false;
    const H = AOS.TableHelper;
    const base = H.baseTable(dataView.table);
    const last = dataView.last;
    const cell = e.target.closest('td.editable');
    const del = e.target.closest('[data-del]');
    if (!cell && !del) return false;
    const row = H.rowObject(last.columns, last.rows[Number(cell ? cell.dataset.r : del.dataset.del)]);
    if (del) setEditor(H.deleteSql(base, row.id));
    else H.open(H.updateMenu(base, last.columns[Number(cell.dataset.c)], row, helperContext()), cell.getBoundingClientRect());
    return true;
  }

  function setEditor(sql) {
    editor.value = sql;
    editor.focus();
  }

  function startMapPick(onTile, onCancel) {
    mapPick = { onTile, onCancel };
    $('pick-banner').hidden = false;
  }

  // tile null = cancelled.
  function endMapPick(tile) {
    const p = mapPick;
    mapPick = null;
    $('pick-banner').hidden = true;
    if (p) (tile ? p.onTile(tile) : p.onCancel());
  }

  function addPin(sql) {
    if (!game || !toolsAllowed() || game.pins.some((p) => p.sql === sql)) return;
    game.pins.push({ id: game.nextCmd++, sql });
    renderPins();
    refreshLive();
  }

  function renderPins() {
    const box = $('pinned');
    const pins = game && toolsAllowed() ? game.pins : [];
    box.hidden = !pins.length;
    const esc = AOS.HudUtil.esc;
    box.innerHTML = pins
      .map((p) => `<div class="pin" data-pin-id="${p.id}"><header><code title="${esc(p.sql)}">${esc(p.sql)}</code>` +
        `<button class="pin-close" data-unpin="${p.id}" title="${esc(t('hud.unpin'))}">×</button></header><div class="pin-body"></div></div>`)
      .join('');
  }

  function bindLiveViews() {
    $('data-table').innerHTML = AOS.Schema.tables.map((tb) => `<option value="${tb.name}">${tb.name}</option>`).join('');
    $('data-table').value = dataView.table;
    $('data-table').addEventListener('change', () => {
      dataView.table = $('data-table').value;
      dataView.sort = null;
      refreshLive();
    });
    $('data-view').addEventListener('click', (e) => {
      if (onHelperClick(e)) return;
      const th = e.target.closest('[data-sort]');
      if (!th) return;
      const col = th.dataset.sort;
      dataView.sort = dataView.sort && dataView.sort.col === col ? { col, desc: !dataView.sort.desc } : { col, desc: false };
      refreshLive();
    });
    $('out-result').addEventListener('click', (e) => {
      if (e.target.closest('[data-pin]') && game && game.lastSql) addPin(game.lastSql.trim());
    });
    $('pinned').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-unpin]');
      if (!btn || !game) return;
      game.pins = game.pins.filter((p) => String(p.id) !== btn.dataset.unpin);
      renderPins();
    });
    $('data-new').addEventListener('click', () => {
      const H = AOS.TableHelper;
      H.open(H.insertMenu(H.baseTable(dataView.table), helperContext()), $('data-new').getBoundingClientRect());
    });
    AOS.TableHelper.init({ startPick: startMapPick, insert: setEditor });
    setInterval(refreshLive, LIVE_REFRESH_MS);
  }

  function setPaused(paused, force) {
    if (game && game.remote) {
      if (lanCanPause()) game.worker.postMessage({ type: 'pause', paused });
      return;
    }
    if (!game || (!modeRules().pause && !force)) return;
    game.paused = paused;
    game.worker.postMessage({ type: 'pause', paused });
    updateTopbarButtons();
  }

  function quitToMenu() {
    const lan = game && game.remote;
    hideModal();
    stopGame();
    if (lan) AOS.Lan.leave();
    $('game-screen').hidden = true;
    $('menu-screen').hidden = false;
    menuMusic(true);
    applyI18n();
    showPage('main');
  }

  function openGameMenu() {
    if (!game || game.result) return;
    if (game.remote) return openLanGameMenu();
    const pausable = modeRules().pause;
    if (pausable) setPaused(true);
    showModal(`<h2>${AOS.HudUtil.esc(t('hud.menu'))}</h2>`, [
      [t('menu.resume'), () => {
        hideModal();
        if (pausable) setPaused(false);
      }],
      [t('menu.restart'), () => {
        hideModal();
        startGame(game.opts);
      }],
      [t('menu.quit'), quitToMenu],
    ]);
  }

  function showBriefing() {
    const esc = AOS.HudUtil.esc;
    const id = game.missionId;
    const brief = t('mission.' + id + '.brief');
    const [story, ...code] = brief.split('\n\n');
    showModal(
      `<h2>${esc(t('mission.' + id + '.title'))}</h2><p>${esc(story)}</p>` +
        code.map((c) => `<pre class="brief-sql">${AOS.SqlHighlight(c)}</pre>`).join(''),
      [[t('menu.missionStart'), () => {
        hideModal();
        setPaused(false, true);
        editor.focus();
      }]],
    );
  }

  // ---------- LAN game ----------

  function lanCanPause() {
    return !!(game && game.mp && game.mp.canPause && AOS.Lan.isHost());
  }

  // Spectators watch the whole map but type no SQL.
  function applySpectator() {
    $('sql').disabled = game.spectator;
    $('btn-run').disabled = game.spectator;
    $('game-title').textContent = gameTitle(game.opts) + (game.spectator ? ' · ' + t('lan.spectate') : '');
  }

  function winnerNames(m) {
    return (m.winners || []).map((id) => AOS.Player.name(id)).filter(Boolean).join(', ') || '-';
  }

  // Co-op Defender: one shared entry, saved in every player's browser.
  function saveLanHighscore(m) {
    const o = game.opts;
    const names = AOS.Player.all().filter((p) => !p.isAi).map((p) => p.name).join(' + ');
    const entry = { name: names, score: m.defender.score, wave: m.defender.wave, time: Math.floor(m.time), difficulty: 'normal', size: o.mapSize, date: new Date().toISOString().slice(0, 10) };
    const saved = saveHighscore(o.mode, entry);
    return `<h3>${AOS.HudUtil.esc(t('menu.highscores', { mode: t('mode.' + o.mode) }))}</h3>` + AOS.Hud.highscoreTable(saved.list, saved.rank);
  }

  function onLanGameOver(m) {
    const esc = AOS.HudUtil.esc;
    const result = game.spectator ? 'ended' : m.result;
    let html = `<h2 class="${result}">${esc(t(m.defender ? 'end.defenderOver' : 'end.' + result))}</h2>`;
    if (m.defender) {
      html += `<table class="stats">${[['end.score', m.defender.score], ['end.wave', m.defender.wave], ['end.wavesCleared', m.defender.cleared]]
        .map(([k, v]) => `<tr><th>${esc(t(k))}</th><td>${esc(v)}</td></tr>`).join('')}</table>`;
    } else {
      html += `<p>${esc(t('mp.winners', { names: winnerNames(m) }))}</p>`;
    }
    if (m.stats) html += AOS.Hud.compareTable(m.stats, m.time, m.winners);
    if (m.defender && !game.spectator) html += saveLanHighscore(m);
    showModal(html, [[t('mp.toLobby'), backToLobby]]);
  }

  // Defeated while the others play on: watch the rest of the game or leave.
  function onLanDefeat(m) {
    game.defeatShown = true;
    showModal(AOS.Hud.endScreen('defeat', m.stats, m.time, null, null), [
      [t('mp.watch'), () => {
        hideModal();
        AOS.Lan.send({ type: 'watch' });
      }],
      [t('mp.leave'), quitToMenu],
    ]);
  }

  function backToLobby() {
    hideModal();
    stopGame();
    $('game-screen').hidden = true;
    $('menu-screen').hidden = false;
    menuMusic(true);
    applyI18n();
    showPage('lan');
  }

  function openLanGameMenu() {
    const host = AOS.Lan.isHost();
    showModal(`<h2>${AOS.HudUtil.esc(t('hud.menu'))}</h2>`, [
      [t('menu.resume'), hideModal],
      [t(host ? 'mp.endForAll' : 'mp.leave'), quitToMenu],
    ]);
  }

  function renderHold() {
    const st = game && game.mp;
    const box = $('hold-banner');
    box.hidden = !(st && st.hold);
    if (box.hidden) return;
    $('hold-text').textContent = st.missing.length ? t('mp.hold', { names: st.missing.join(', ') }) : t('mp.holdBack');
    $('hold-resume').hidden = game.spectator || !!game.defeatShown;
  }

  // Callbacks of the LAN connection (js/ui/lan.js).
  const lanGame = {
    start: (remote, opts) => startGame(opts, remote),
    inGame: () => !!(game && game.remote),
    state(st) {
      if (!game || !game.remote) return;
      game.mp = st;
      game.paused = st.paused;
      game.speed = st.speed;
      renderHold();
      updateTopbarButtons();
    },
    notice(text) {
      if (!game || !game.remote) return;
      AOS.Hud.log(text, 'warn', game.snap ? game.snap.time : 0);
      AOS.Hud.toast(text, 'warn');
    },
    ended(text) {
      if (!game || !game.remote) return;
      stopGame();
      showModal(`<h2>${AOS.HudUtil.esc(t('mp.gameOver'))}</h2><p>${AOS.HudUtil.esc(text)}</p>`, [[t('menu.quit'), quitToMenu]]);
    },
  };

  function showModal(html, buttons) {
    const box = $('modal-box');
    box.innerHTML = html + '<div class="modal-buttons"></div>';
    const bar = box.querySelector('.modal-buttons');
    for (const [label, fn] of buttons) {
      const b = document.createElement('button');
      b.className = 'btn';
      b.textContent = label;
      b.addEventListener('click', fn);
      bar.appendChild(b);
    }
    $('modal').hidden = false;
  }

  function hideModal() {
    $('modal').hidden = true;
  }

  // ---------- top bar ----------

  function updateTopbarButtons() {
    if (!game) return;
    const rules = modeRules();
    $('btn-pause').hidden = game.remote ? !lanCanPause() : !rules.pause;
    $('btn-pause').textContent = game.paused ? t('hud.resume') : t('hud.pause');
    $('game-speed').disabled = !!game.remote && !AOS.Lan.isHost();
    $('btn-helpers').hidden = !rules.helpToggle;
    $('btn-helpers').classList.toggle('on', helpersOn());
    if (document.activeElement !== $('game-speed')) $('game-speed').value = game.speed;
    $('btn-grid').hidden = !helpersOn();
    $('btn-grid').classList.toggle('on', renderer.showGrid);
  }

  function applyHelpers() {
    const on = helpersOn();
    $('side').hidden = !on;
    if (!on) renderer.showGrid = false;
    updateTopbarButtons();
    renderer.resize();
  }

  function selectOutTab(name) {
    for (const tab of document.querySelectorAll('[data-out]')) {
      tab.classList.toggle('active', tab.dataset.out === name);
      $('out-' + tab.dataset.out).hidden = tab.dataset.out !== name;
    }
  }

  // ---------- command log (typed commands and event runs) ----------

  const HISTORY_MAX = 500;
  const HISTORY_FILTERS = ['all', 'commands', 'events', 'errors'];
  let historyFilter = 'all';

  function historyMatches(e) {
    return historyFilter === 'all' || (historyFilter === 'commands' && e.kind === 'command') ||
      (historyFilter === 'events' && e.kind === 'event') || (historyFilter === 'errors' && !e.ok);
  }

  function addHistory(entry) {
    if (!toolsAllowed()) return;
    game.history.push(entry);
    if (game.history.length > HISTORY_MAX) {
      game.history.shift();
      renderHistory();
    } else if (historyMatches(entry)) {
      $('history-list').prepend(AOS.Hud.historyItem(entry, game.history.length - 1));
    }
  }

  function renderHistory() {
    const list = $('history-list');
    list.innerHTML = '';
    if (!game) return;
    game.history.forEach((e, i) => {
      if (historyMatches(e)) list.prepend(AOS.Hud.historyItem(e, i));
    });
  }

  function applyToolsVisibility() {
    $('tab-history').hidden = !toolsAllowed();
    if (!toolsAllowed() && !$('out-history').hidden) selectOutTab('result');
    fillSelect($('history-filter'), HISTORY_FILTERS.map((f) => [f, t('history.' + f)]), historyFilter);
  }

  function selectSideTab(name) {
    for (const tab of document.querySelectorAll('[data-tab]')) {
      tab.classList.toggle('active', tab.dataset.tab === name);
      $('tab-' + tab.dataset.tab).hidden = tab.dataset.tab !== name;
    }
  }

  function bindTopbar() {
    $('btn-pause').addEventListener('click', () => setPaused(!game.paused));
    $('btn-menu').addEventListener('click', openGameMenu);
    $('hold-resume').addEventListener('click', () => AOS.Lan.send({ type: 'resume' }));
    $('game-speed').addEventListener('change', (e) => {
      game.speed = parseSpeed(e.target.value, game.speed);
      e.target.value = game.speed;
      game.worker.postMessage({ type: 'speed', speed: game.speed });
      updateTopbarButtons();
    });
    $('btn-helpers').addEventListener('click', () => {
      settings.helpers = !settings.helpers;
      saveSettings();
      applyHelpers();
    });
    $('btn-grid').addEventListener('click', () => {
      renderer.showGrid = !renderer.showGrid;
      updateTopbarButtons();
    });
    $('btn-run').addEventListener('click', () => editor.run());
    for (const tab of document.querySelectorAll('[data-tab]')) {
      tab.addEventListener('click', () => {
        selectSideTab(tab.dataset.tab);
        refreshLive();
      });
    }
    for (const tab of document.querySelectorAll('[data-out]')) tab.addEventListener('click', () => selectOutTab(tab.dataset.out));
    $('history-filter').addEventListener('change', (e) => {
      historyFilter = e.target.value;
      renderHistory();
    });
    $('history-list').addEventListener('click', (e) => {
      const li = e.target.closest('[data-index]');
      if (!li || !game) return;
      editor.value = game.history[Number(li.dataset.index)].sql;
      editor.focus();
    });
  }

  // ---------- map input ----------

  let selected = null;
  const keys = new Set();
  let drag = null;
  let mouse = null;

  function refreshInfo() {
    const w = renderer.world;
    if (!w || !selected) return;
    const e = selected.kind === 'unit' ? w.units.get(selected.id)
      : selected.kind === 'building' ? w.buildings.get(selected.id) || w.ghosts.get(selected.id)
        : selected.kind === 'node' ? w.nodes.get(selected.id) : null;
    if (selected.kind !== 'tile' && !e) {
      selected = null;
      renderer.selectedId = null;
      AOS.Hud.showInfo(null);
      return;
    }
    AOS.Hud.showInfo(selected.kind === 'tile' ? { kind: 'tile', tile: selected.tile } : { kind: selected.kind, entity: e });
  }

  function bindMap() {
    const canvas = $('map');
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('mousedown', (e) => {
      if (e.button === 1 || e.button === 2) {
        drag = { x: e.clientX, y: e.clientY };
        e.preventDefault();
      }
    });
    window.addEventListener('mouseup', () => (drag = null));
    canvas.addEventListener('mousemove', (e) => {
      const r = canvas.getBoundingClientRect();
      mouse = { x: e.clientX - r.left, y: e.clientY - r.top };
      if (drag) {
        renderer.pan(drag.x - e.clientX, drag.y - e.clientY);
        drag = { x: e.clientX, y: e.clientY };
      }
      if (!renderer.world) return;
      const p = renderer.screenToWorldPx(mouse.x, mouse.y);
      const tx = Math.floor(p.x), ty = Math.floor(p.y);
      const n = renderer.world.size;
      if (tx >= 0 && ty >= 0 && tx < n && ty < n) {
        renderer.hover = { x: tx, y: ty };
        $('coords').textContent = 'x ' + tx + ', y ' + ty;
      } else {
        renderer.hover = null;
        $('coords').textContent = '';
      }
    });
    canvas.addEventListener('mouseleave', () => {
      mouse = null;
      renderer.hover = null;
    });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      renderer.zoomAt(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    canvas.addEventListener('click', (e) => {
      const r = canvas.getBoundingClientRect();
      if (mapPick) {
        const p = renderer.screenToWorldPx(e.clientX - r.left, e.clientY - r.top);
        const tile = { x: Math.floor(p.x), y: Math.floor(p.y) };
        if (renderer.world && tile.x >= 0 && tile.y >= 0 && tile.x < renderer.world.size && tile.y < renderer.world.size) endMapPick(tile);
        return;
      }
      const pick = renderer.pick(e.clientX - r.left, e.clientY - r.top);
      if (!pick) return;
      if (e.ctrlKey || e.metaKey) {
        if (pick.kind === 'tile') editor.insert(pick.tile.x + ', ' + pick.tile.y);
        else editor.insert(String(pick.entity.id));
        return;
      }
      selected = pick.kind === 'tile' ? { kind: 'tile', tile: pick.tile } : { kind: pick.kind, id: pick.entity.id };
      renderer.selectedId = pick.kind === 'tile' ? null : pick.entity.id;
      refreshInfo();
      editor.focus();
    });

    const minimap = $('minimap');
    const moveByMinimap = (e) => {
      if (!renderer.world) return;
      const r = minimap.getBoundingClientRect();
      const p = renderer.minimapToWorld((e.clientX - r.left) * (minimap.width / r.width), (e.clientY - r.top) * (minimap.height / r.height));
      renderer.centerOn(p.x, p.y);
    };
    minimap.addEventListener('mousedown', (e) => {
      moveByMinimap(e);
      const move = (ev) => moveByMinimap(ev);
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', () => window.removeEventListener('mousemove', move), { once: true });
    });

    window.addEventListener('keydown', (e) => {
      if (!game || $('game-screen').hidden) return;
      if (e.key === 'F3') {
        e.preventDefault();
        setPaused(!game.paused);
        return;
      }
      if (e.key === 'Escape' && mapPick) {
        endMapPick(null);
        return;
      }
      if (e.key === 'Escape' && AOS.TableHelper.isOpen()) {
        AOS.TableHelper.close();
        return;
      }
      if (e.key === 'Escape' && $('modal').hidden) {
        openGameMenu();
        return;
      }
      if (e.key === 'Home') {
        const tc = game.snap && game.snap.buildings.find((b) => AOS.Player.isMe(b.owner) && b.type === 'town_center');
        if (tc) renderer.centerOn(tc.x + 1.5, tc.y + 1.5);
        return;
      }
      if (document.activeElement === $('sql') || document.activeElement.tagName === 'INPUT') return;
      if (e.key.startsWith('Arrow')) {
        keys.add(e.key);
        e.preventDefault();
      }
    });
    window.addEventListener('keyup', (e) => keys.delete(e.key));
    window.addEventListener('resize', () => renderer.resize());
  }

  function scrollCamera(dt) {
    const speed = 700 * dt;
    let dx = 0, dy = 0;
    if (keys.has('ArrowLeft')) dx -= speed;
    if (keys.has('ArrowRight')) dx += speed;
    if (keys.has('ArrowUp')) dy -= speed;
    if (keys.has('ArrowDown')) dy += speed;
    if (mouse && !drag) {
      const edge = 14;
      if (mouse.x < edge) dx -= speed;
      if (mouse.x > renderer.width - edge) dx += speed;
      if (mouse.y < edge) dy -= speed;
      if (mouse.y > renderer.height - edge) dy += speed;
    }
    if (dx || dy) renderer.pan(dx, dy);
  }

  // ---------- boot ----------

  const renderer = new AOS.Renderer($('map'), $('minimap'));
  const editor = new AOS.SqlEditor($('sql'), $('sql-highlight'), $('autocomplete'), {
    onRun: runCommand,
    helpers: () => helpersOn(),
  });
  AOS.Hud.init({
    res: Object.fromEntries([...document.querySelectorAll('[data-res]')].map((el) => [el.dataset.res, el])),
    time: $('clock'),
    cpm: $('cpm'),
    epm: $('epm'),
    tpm: $('tpm'),
    result: $('out-result'),
    log: $('out-log'),
    toasts: $('toasts'),
    objectives: $('objectives'),
    info: $('info'),
    schema: $('tab-tables'),
  });
  bindMenu();
  bindTopbar();
  bindMap();
  bindLiveViews();
  applyI18n();
  // Fires when the hidden menu is shown and on every window resize.
  new ResizeObserver(snapMenuOrnaments).observe(document.querySelector('#menu-screen .window'));
  // The title font only starts loading once the plate is shown, so fonts.ready alone can resolve before it.
  document.fonts.addEventListener('loadingdone', snapMenuOrnaments);
  showIntro();
  AOS.Lan.init({
    game: lanGame,
    fillSelect,
    parseSpeed,
    randomSeed,
    playerName: () => settings.playerName,
    setPlayerName(name) {
      settings.playerName = name;
      saveSettings();
      $('opt-def-name').value = name;
    },
  });

  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (game && renderer.world) {
      scrollCamera(dt);
      renderer.draw(now, game.snapInterval);
      renderer.drawMinimap(now);
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
