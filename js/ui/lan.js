// LAN lobby page: only shown when the page is served by the game's own server (start.cmd), never on static hosting.
(function () {
  const AOS = window.AOS;
  const D = AOS.Data;
  const t = (k, p) => AOS.I18n.t(k, p);
  const esc = (s) => AOS.HudUtil.esc(String(s == null ? '' : s));
  const $ = (id) => document.getElementById(id);
  const TOKEN_KEY = 'aos2.lan.token';
  const TEAMS = [0, 1, 2, 3, 4];
  const DIFFICULTIES = ['easy', 'normal', 'hard'];

  let api = null; // helpers from main.js
  let socket = null;
  let view = null;
  let addresses = [];
  let leaving = false;
  let remote = null; // worker stand-in of the running LAN game
  const chat = { lines: [], muted: new Set(), scope: 'all' };
  const CHAT_LINES = 60;

  async function detect() {
    try {
      const r = await fetch('api/lan', { cache: 'no-store' });
      if (!r.ok) return false;
      const info = await r.json();
      addresses = info.addresses || [];
      return !!info.lan;
    } catch {
      return false;
    }
  }

  // Rejoining needs the same name and the secret this browser got for it.
  function tokenKey(name) {
    return TOKEN_KEY + '.' + name.trim().toLowerCase();
  }

  function send(msg) {
    if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
  }

  function connect() {
    const name = $('lan-name').value.trim();
    api.setPlayerName(name);
    if (!name) return showError('lan.err.name');
    showError(null);
    leaving = false;
    socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    socket.onopen = () => send({ type: 'join', name, token: localStorage.getItem(tokenKey(name)), language: AOS.I18n.language });
    socket.onmessage = (e) => receive(JSON.parse(e.data));
    socket.onclose = () => {
      socket = null;
      view = null;
      render();
      if (!leaving) showError('lan.disconnected');
      if (remote) api.game.ended(t('lan.disconnected'));
    };
  }

  function disconnect() {
    leaving = true;
    if (socket) socket.close();
  }

  function receive(msg) {
    switch (msg.type) {
      case 'joined':
        localStorage.setItem(tokenKey(msg.name), msg.token);
        break;
      case 'ping':
        send({ type: 'pong', t: msg.t });
        break;
      case 'lobby':
        view = msg;
        render();
        break;
      case 'error':
        showError(msg.key, msg.params);
        if (api.game.inGame()) api.game.notice(t(msg.key, msg.params));
        break;
      case 'game':
        onGameMessage(msg.msg);
        break;
      case 'gameState':
        api.game.state(msg);
        break;
      case 'notice':
        api.game.notice(t(msg.key, msg.params));
        break;
      case 'gameEnded':
        api.game.ended(t('mp.ended.' + msg.reason));
        break;
      case 'chat':
        addChat(msg);
        break;
    }
  }

  // ---------- running game: the server stands in for the worker ----------

  function decodeFog(text) {
    const bin = atob(text);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function createRemote() {
    const r = {
      onmessage: null,
      fog: { visible: null, explored: null },
      postMessage(m) {
        if (['exec', 'peek', 'pause', 'speed'].includes(m.type)) send(m);
      },
      terminate() {
        if (remote === r) remote = null;
      },
      deliver(m) {
        if (m.type === 'snap') {
          // Fog only travels when it changed.
          for (const k of ['visible', 'explored']) {
            if (m[k]) r.fog[k] = decodeFog(m[k]);
            m[k] = r.fog[k];
          }
        }
        if (r.onmessage) r.onmessage({ data: m });
      },
    };
    return r;
  }

  function onGameMessage(m) {
    if (!remote) {
      if (m.type !== 'init' || !view) return;
      remote = createRemote();
      api.game.start(remote, { mode: m.mode, gameType: view.settings.gameType, mapSize: view.settings.mapSize, multiplayer: true });
      renderChat();
    }
    remote.deliver(m);
  }

  // ---------- chat ----------

  function addChat(msg) {
    if (chat.muted.has(msg.fromId)) return;
    chat.lines.push(msg);
    if (chat.lines.length > CHAT_LINES) chat.lines.shift();
    renderChat();
  }

  function chatBoxes() {
    return [$('lan-chat'), $('game-chat')];
  }

  // Both chat boxes (lobby and game) share the same lines; the markup is built once per box.
  function buildChat(box) {
    box.innerHTML = '<div class="chat-log"></div><div class="chat-mute"></div>' +
      '<div class="chat-input"><select class="chat-scope"></select><input class="chat-text" type="text" maxlength="200"><button class="btn small chat-send"></button></div>';
    const input = box.querySelector('.chat-text');
    const submit = () => {
      const text = input.value.trim();
      if (!text) return;
      send({ type: 'chat', text, scope: chat.scope });
      input.value = '';
    };
    box.querySelector('.chat-send').addEventListener('click', submit);
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') submit();
      if (e.key === 'Escape') input.blur();
    });
    box.querySelector('.chat-scope').addEventListener('change', (e) => {
      chat.scope = e.target.value;
      renderChat();
    });
    box.querySelector('.chat-mute').addEventListener('click', (e) => {
      const b = e.target.closest('[data-mute]');
      if (!b) return;
      const id = b.dataset.mute;
      if (chat.muted.has(id)) chat.muted.delete(id);
      else chat.muted.add(id);
      renderChat();
    });
    box.dataset.built = '1';
  }

  function chatPeople() {
    if (!view) return [];
    const seated = view.slots.filter((s) => s.kind === 'human').map((s) => ({ clientId: s.clientId, name: s.name }));
    return seated.concat(view.spectators);
  }

  function renderChat() {
    const lines = chat.lines.map((m) => {
      const team = m.scope === 'team' ? ` <em>(${esc(t('chat.team'))})</em>` : '';
      return `<div class="chat-line${m.scope === 'team' ? ' team' : ''}"><b>${esc(m.from)}</b>${team}: ${esc(m.text)}</div>`;
    }).join('');
    // One chip per person with the ping; the others' chips mute and unmute.
    const people = chatPeople().map((p) => {
      const ping = view.pings[p.clientId];
      const label = esc(p.name) + (ping != null ? ` <span class="lan-ping">${esc(t('lan.ping', { ms: ping }))}</span>` : '');
      if (p.clientId === view.you) return `<span class="chat-person me">${esc(t('lan.you'))}: ${label}</span>`;
      const muted = chat.muted.has(p.clientId);
      return `<button class="chat-person${muted ? ' muted' : ''}" data-mute="${esc(p.clientId)}" title="${esc(t(muted ? 'chat.unmute' : 'chat.mute'))}">${muted ? '🔇' : '🔊'} ${label}</button>`;
    }).join('');
    for (const box of chatBoxes()) {
      if (!box.dataset.built) buildChat(box);
      const log = box.querySelector('.chat-log');
      const atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 4;
      log.innerHTML = lines;
      if (atEnd) log.scrollTop = log.scrollHeight;
      box.querySelector('.chat-mute').innerHTML = people;
      const scope = box.querySelector('.chat-scope');
      scope.innerHTML = ['all', 'team'].map((v) => `<option value="${v}"${v === chat.scope ? ' selected' : ''}>${esc(t('chat.' + v))}</option>`).join('');
      box.querySelector('.chat-text').placeholder = t('chat.placeholder');
      box.querySelector('.chat-send').textContent = t('chat.send');
    }
    $('game-chat').hidden = !remote;
  }

  function showError(key, params) {
    $('lan-error').textContent = key ? t(key, params) : '';
  }

  // ---------- rendering ----------

  function render() {
    $('lan-join').hidden = !!view;
    $('lan-lobby').hidden = !view;
    if (!view) return;
    const host = view.isHost;
    $('lan-address').textContent = addresses.length ? t('lan.address', { urls: addresses.join('  ·  ') }) : '';
    renderSettings(host);
    renderSlots(host);
    const names = view.spectators.map((s) => s.name + (s.clientId === view.you ? ' (' + t('lan.you') + ')' : ''));
    $('lan-spectators').textContent = names.length ? t('lan.spectators', { names: names.join(', ') }) : '';
    const mine = view.slots.find((s) => s.kind === 'human' && s.clientId === view.you);
    $('lan-ready').hidden = !mine || host;
    $('lan-ready').textContent = t(mine && mine.ready ? 'lan.unready' : 'lan.ready');
    $('lan-spectate').hidden = !mine;
    $('lan-status').textContent = view.running ? t('lan.running') : view.problem ? t(view.problem.key, view.problem.params) : t('lan.canStart');
    $('lan-start').hidden = !host || view.running;
    $('lan-start').disabled = !!view.problem;
    renderChat();
  }

  function renderSettings(host) {
    const s = view.settings;
    api.fillSelect($('lan-type'), [['skirmish', t('menu.skirmish')], ['defender', t('menu.defender')]], s.gameType);
    api.fillSelect($('lan-mode'), Object.keys(D.MODES).map((m) => [m, t('mode.' + m)]), s.mode);
    api.fillSelect($('lan-size'), Object.keys(D.MAP_SIZES).map((m) => [m, t('lan.mapMax', { size: t('size.' + m), max: D.MAP_MAX_PLAYERS[m] })]), s.mapSize);
    $('lan-mode-desc').textContent = t('mode.' + s.mode + '.desc');
    if (document.activeElement !== $('lan-seed')) $('lan-seed').value = s.seed;
    if (document.activeElement !== $('lan-speed')) $('lan-speed').value = s.speed;
    for (const id of ['lan-type', 'lan-mode', 'lan-size', 'lan-seed', 'lan-speed', 'lan-seed-random']) $(id).disabled = !host;
  }

  function slotKindOptions(slot) {
    return [['open', t('lan.slot.open')], ['closed', t('lan.slot.closed')]].concat(
      DIFFICULTIES.map((d) => ['ai:' + d, t('lan.slot.ai', { difficulty: t('difficulty.' + d) })]),
    ).map(([v, label]) => {
      const current = slot.kind === 'ai' ? 'ai:' + slot.difficulty : slot.kind;
      return `<option value="${v}"${v === current ? ' selected' : ''}>${esc(label)}</option>`;
    }).join('');
  }

  function renderSlots(host) {
    const defender = view.settings.gameType === 'defender';
    const rows = view.slots.map((s) => {
      const isMe = s.kind === 'human' && s.clientId === view.you;
      let who;
      if (s.kind === 'human') {
        const tags = [s.clientId === view.host ? t('lan.host') : null, isMe ? t('lan.you') : null].filter(Boolean);
        const ping = view.pings[s.clientId];
        who = `<b>${esc(s.name)}</b>${tags.length ? ' <em>(' + esc(tags.join(', ')) + ')</em>' : ''}` +
          (ping != null ? ` <span class="lan-ping">${esc(t('lan.ping', { ms: ping }))}</span>` : '');
      } else if (host) {
        who = `<select data-slot-kind="${s.id}">${slotKindOptions(s)}</select>`;
      } else {
        who = esc(s.kind === 'ai' ? t('lan.slot.ai', { difficulty: t('difficulty.' + s.difficulty) }) : t('lan.slot.' + s.kind));
        if (s.kind === 'open') who += ` <button class="btn small" data-slot-take="${s.id}">${esc(t('lan.take'))}</button>`;
      }
      const canTeam = !defender && s.kind !== 'open' && s.kind !== 'closed' && (host || isMe);
      const teamLabel = (n) => (n ? String(n) : t('lan.noTeam'));
      const team = defender || s.kind === 'open' || s.kind === 'closed' ? '' : canTeam
        ? `<select data-slot-team="${s.id}">${TEAMS.map((n) => `<option value="${n}"${n === s.team ? ' selected' : ''}>${esc(teamLabel(n))}</option>`).join('')}</select>`
        : esc(teamLabel(s.team));
      const ready = s.kind !== 'human' ? '' : s.clientId === view.host ? '' : s.ready ? '✔' : '…';
      return `<tr class="${isMe ? 'me' : ''}"><td><span class="lan-color" style="background:${D.PLAYER_COLORS[s.id]}"></span></td>` +
        `<td>${who}</td><td>${team}</td><td>${ready}</td></tr>`;
    });
    $('lan-slots').innerHTML = `<tr><th></th><th>${esc(t('lan.player'))}</th><th>${defender ? '' : esc(t('lan.team'))}</th><th>${esc(t('lan.ready'))}</th></tr>` + rows.join('');
  }

  // ---------- input ----------

  function sendSettings(patch) {
    send({ type: 'settings', settings: Object.assign({}, view.settings, patch) });
  }

  function bind() {
    $('lan-connect').addEventListener('click', connect);
    $('lan-name').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') connect();
    });
    $('lan-back').addEventListener('click', disconnect);
    $('lan-start').addEventListener('click', () => send({ type: 'start' }));
    $('lan-ready').addEventListener('click', () => {
      const mine = view.slots.find((s) => s.kind === 'human' && s.clientId === view.you);
      send({ type: 'ready', ready: !(mine && mine.ready) });
    });
    $('lan-spectate').addEventListener('click', () => send({ type: 'spectate' }));
    $('lan-type').addEventListener('change', (e) => sendSettings({ gameType: e.target.value }));
    $('lan-mode').addEventListener('change', (e) => sendSettings({ mode: e.target.value }));
    $('lan-size').addEventListener('change', (e) => sendSettings({ mapSize: e.target.value }));
    $('lan-seed').addEventListener('change', (e) => sendSettings({ seed: Math.min(999999, Math.max(0, Math.floor(Number(e.target.value) || 0))) }));
    $('lan-seed-random').addEventListener('click', () => sendSettings({ seed: api.randomSeed() }));
    $('lan-speed').addEventListener('change', (e) => sendSettings({ speed: api.parseSpeed(e.target.value, view.settings.speed) }));
    $('lan-slots').addEventListener('change', (e) => {
      const kind = e.target.dataset.slotKind;
      const team = e.target.dataset.slotTeam;
      if (kind) {
        const [k, difficulty] = e.target.value.split(':');
        send({ type: 'setSlot', slot: Number(kind), kind: k, difficulty });
      }
      if (team) send({ type: 'setTeam', slot: Number(team), team: Number(e.target.value) });
    });
    $('lan-slots').addEventListener('click', (e) => {
      const take = e.target.closest('[data-slot-take]');
      if (take) send({ type: 'takeSlot', slot: Number(take.dataset.slotTake) });
    });
  }

  // helpers: { game, fillSelect, parseSpeed, randomSeed, playerName, setPlayerName }
  async function init(helpers) {
    api = helpers;
    bind();
    $('lan-name').value = api.playerName();
    if (await detect()) $('btn-lan').hidden = false;
  }

  // Language changes reach the server, which writes event errors in each player's language.
  function onLanguage() {
    render();
    if (socket) send({ type: 'language', language: AOS.I18n.language });
  }

  AOS.Lan = {
    init,
    render: onLanguage,
    send,
    leave: disconnect,
    isHost: () => !!(view && view.isHost),
  };
})();
