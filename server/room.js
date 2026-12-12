// The LAN room: lobby, chat and the running game. Transport-free: attach() takes any connection with send(obj)/close().
const path = require('path');
const { Worker } = require('worker_threads');
const { Lobby, LobbyError } = require('./lobby');

const SPECTATOR = 0;
const CHAT_MAX = 200;
const WORKER_FILE = path.join(__dirname, 'game-worker.js');

function gameError(key, params) {
  return 'AOS:' + JSON.stringify({ key, params: params || {} });
}

class Room {
  constructor(D, options) {
    this.D = D;
    this.timeoutMs = (options && options.timeoutMs) || 3000;
    this.lobby = new Lobby(D);
    this.connections = new Map(); // clientId -> { conn, ping, language }
    this.game = null;
  }

  // ---------- connections ----------

  attach(conn, local) {
    const session = { clientId: null };
    conn.onMessage = (text) => {
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      try {
        this.handle(conn, session, msg, local);
      } catch (e) {
        if (!(e instanceof LobbyError)) console.error(e);
        conn.send({ type: 'error', key: e instanceof LobbyError ? e.key : 'lan.err.unknown', params: e.params || {} });
      }
    };
    conn.onClose = () => this.disconnected(conn, session);
  }

  send(clientId, msg) {
    const c = this.connections.get(clientId);
    if (c) c.conn.send(msg);
  }

  sendAll(msg) {
    for (const c of this.connections.values()) c.conn.send(msg);
  }

  ping() {
    for (const c of this.connections.values()) c.conn.send({ type: 'ping', t: Date.now() });
    if (this.connections.size) this.broadcastLobby();
  }

  broadcastLobby() {
    const pings = {};
    for (const [id, c] of this.connections) pings[id] = c.ping;
    for (const [id, c] of this.connections) c.conn.send(Object.assign({ type: 'lobby', pings, running: !!this.game }, this.lobby.view(id)));
  }

  nameOf(clientId) {
    return (this.lobby.clients.get(clientId) || {}).name;
  }

  handle(conn, session, msg, local) {
    if (msg.type === 'pong') {
      const c = this.connections.get(session.clientId);
      if (c && c.conn === conn) c.ping = Date.now() - msg.t;
      return;
    }
    if (msg.type === 'join') return this.join(conn, session, msg, local);
    const clientId = session.clientId;
    if (!clientId) throw new LobbyError('lan.err.unknown');
    switch (msg.type) {
      case 'language':
        this.connections.get(clientId).language = msg.language;
        if (this.game && this.game.pids.has(clientId)) this.post({ type: 'language', pid: this.game.pids.get(clientId), language: msg.language });
        return;
      case 'chat':
        return this.chat(clientId, msg);
      case 'start':
        return this.startGame(clientId);
      case 'exec':
      case 'peek':
        return this.query(clientId, msg);
      case 'pause':
        return this.setHostPause(clientId, !!msg.paused);
      case 'speed':
        return this.setSpeed(clientId, msg.speed);
      case 'resume':
        return this.resume(clientId);
      case 'watch':
        return this.watch(clientId);
      default:
        if (this.game) throw new LobbyError('lan.err.running');
        this.lobby.handle(clientId, msg);
        this.broadcastLobby();
    }
  }

  join(conn, session, msg, local) {
    if (session.clientId) return;
    const clientId = this.lobby.join({ name: msg.name, token: msg.token, local, seat: !this.game });
    session.clientId = clientId;
    const old = this.connections.get(clientId);
    this.connections.set(clientId, { conn, ping: null, language: msg.language || 'en' });
    if (old) old.conn.close();
    const client = this.lobby.clients.get(clientId);
    conn.send({ type: 'joined', clientId, name: client.name, token: client.token });
    if (this.game) this.rejoinGame(clientId);
    this.broadcastLobby();
  }

  disconnected(conn, session) {
    const clientId = session.clientId;
    const c = this.connections.get(clientId);
    if (!c || c.conn !== conn) return;
    this.connections.delete(clientId);
    const g = this.game;
    if (g && this.lobby.isHost(clientId)) {
      this.endGame('hostLeft');
    } else if (g && g.pids.has(clientId) && !g.watching.has(clientId) && !g.defeated.has(g.pids.get(clientId))) {
      // A player drops out: the game holds for everyone until someone resumes or the player is back.
      this.lobby.clients.get(clientId).connected = false;
      g.missing.set(clientId, this.nameOf(clientId));
      g.hold = true;
      this.post({ type: 'pause', paused: true });
      this.notice('mp.disconnected', { name: this.nameOf(clientId) });
      this.updateViews();
      this.sendGameState();
    } else if (g && g.pids.has(clientId)) {
      this.lobby.clients.get(clientId).connected = false;
      this.updateViews();
    } else {
      this.lobby.leave(clientId);
    }
    this.broadcastLobby();
  }

  // ---------- chat ----------

  // Players of one team (or one player without team) form a side; spectators are a side of their own.
  sideOf(clientId) {
    const g = this.game;
    if (g) {
      if (!g.pids.has(clientId) || g.watching.has(clientId)) return 'spec';
      const p = g.players.find((x) => x.id === g.pids.get(clientId));
      return p.team ? 't' + p.team : 'p' + p.id;
    }
    const slot = this.lobby.slotOf(clientId);
    if (!slot) return 'spec';
    return slot.team ? 't' + slot.team : 's' + slot.id;
  }

  chat(clientId, msg) {
    const text = String(msg.text || '').trim().slice(0, CHAT_MAX);
    if (!text) return;
    const scope = msg.scope === 'team' ? 'team' : 'all';
    const out = { type: 'chat', fromId: clientId, from: this.nameOf(clientId), text, scope };
    const side = this.sideOf(clientId);
    for (const id of this.connections.keys()) if (scope === 'all' || this.sideOf(id) === side) this.send(id, out);
  }

  // ---------- game ----------

  startGame(clientId) {
    this.lobby.requireHost(clientId);
    if (this.game) throw new LobbyError('lan.err.running');
    const problem = this.lobby.startProblem();
    if (problem) throw new LobbyError(problem.key, problem.params);
    const st = this.lobby.settings;
    const players = this.lobby.gamePlayers();
    const pids = new Map(players.filter((p) => !p.ai).map((p) => [p.clientId, p.id]));
    this.game = {
      players: players.map((p) => ({ id: p.id, name: p.name, team: p.team, ai: p.ai, difficulty: p.difficulty })),
      pids,
      humans: [...pids.values()],
      mode: st.mode,
      speed: st.speed,
      hostPaused: false,
      hold: false,
      missing: new Map(),
      watching: new Set(),
      defeated: new Set(),
      pending: new Map(),
      awaitInit: new Map(),
      backup: null,
      worker: null,
    };
    this.lobby.locked = true;
    const opts = { players: this.game.players, gameType: st.gameType, mode: st.mode, mapSize: st.mapSize, seed: st.seed, difficulty: 'normal' };
    this.spawn({ type: 'new', opts });
    this.broadcastLobby();
  }

  spawn(first) {
    const g = this.game;
    const worker = new Worker(WORKER_FILE);
    g.worker = worker;
    worker.on('message', (m) => {
      if (this.game === g && g.worker === worker) this.fromWorker(m);
    });
    worker.on('error', (e) => console.error('Game thread:', e));
    const languages = {};
    for (const [clientId, pid] of g.pids) languages[pid] = (this.connections.get(clientId) || {}).language || 'en';
    worker.postMessage(Object.assign({ humans: g.humans, views: this.views(), languages, speed: g.speed, paused: this.paused() }, first));
  }

  post(msg) {
    if (this.game) this.game.worker.postMessage(msg);
  }

  // Which view a client gets: its own player, or the spectator view.
  viewOf(clientId) {
    const g = this.game;
    return g.pids.has(clientId) && !g.watching.has(clientId) ? g.pids.get(clientId) : SPECTATOR;
  }

  views() {
    return [...new Set([...this.connections.keys()].map((id) => this.viewOf(id)))];
  }

  updateViews() {
    if (this.game) this.post({ type: 'views', views: this.views() });
  }

  paused() {
    return this.game.hostPaused || this.game.hold;
  }

  fromWorker(m) {
    const g = this.game;
    switch (m.type) {
      case 'init': {
        const waiting = g.awaitInit.get(m.pid);
        g.awaitInit.delete(m.pid);
        for (const id of this.connections.keys()) {
          if (this.viewOf(id) === m.pid && (!waiting || waiting.has(id))) this.sendInit(id, m.msg);
        }
        break;
      }
      case 'snaps':
        for (const id of this.connections.keys()) {
          const snap = m.snaps[this.viewOf(id)];
          if (snap) this.send(id, { type: 'game', msg: snap });
        }
        for (const [pid, snap] of Object.entries(m.snaps)) if (snap.defeated) g.defeated.add(Number(pid));
        if (m.over) this.finishGame();
        break;
      case 'result':
      case 'peekResult': {
        const key = this.pendingKey(m.type === 'result' ? 'exec' : 'peek', m.pid, m.id);
        const p = g.pending.get(key);
        if (!p) return;
        clearTimeout(p.timer);
        g.pending.delete(key);
        this.send(p.clientId, { type: 'game', msg: { type: m.type, id: m.id, result: m.result } });
        break;
      }
      case 'backup':
        g.backup = m.state;
        break;
      case 'fatal':
        console.error(m.message);
        break;
    }
  }

  sendInit(clientId, msg) {
    this.send(clientId, { type: 'game', msg: Object.assign({}, msg, { spectator: this.viewOf(clientId) === SPECTATOR }) });
    this.send(clientId, this.gameState());
  }

  gameState() {
    const g = this.game;
    return {
      type: 'gameState', paused: this.paused(), hostPaused: g.hostPaused, hold: g.hold, missing: [...g.missing.values()],
      speed: g.speed, canPause: !!this.D.MODES[g.mode].pause,
    };
  }

  sendGameState() {
    this.sendAll(this.gameState());
  }

  notice(key, params) {
    this.sendAll({ type: 'notice', key, params: params || {} });
  }

  pendingKey(kind, pid, id) {
    return `${kind}:${pid}:${id}`;
  }

  query(clientId, msg) {
    const g = this.game;
    if (!g || g.backup === null) return;
    const kind = msg.type;
    const reply = (result) => this.send(clientId, { type: 'game', msg: { type: kind === 'exec' ? 'result' : 'peekResult', id: msg.id, result } });
    if (!g.pids.has(clientId) || g.watching.has(clientId)) return reply({ ok: false, error: gameError('mp.spectatorNoSql'), results: [] });
    const pid = g.pids.get(clientId);
    const key = this.pendingKey(kind, pid, msg.id);
    const timer = setTimeout(() => this.onTimeout(key), this.timeoutMs);
    g.pending.set(key, { clientId, kind, id: msg.id, timer });
    this.post({ type: kind, pid, id: msg.id, sql: String(msg.sql || '') });
  }

  // A hanging query blocks the game thread: replace it, answer every open request and continue from the last backup.
  onTimeout(key) {
    const g = this.game;
    const culprit = g.pending.get(key);
    if (!culprit) return;
    const s = this.timeoutMs / 1000;
    for (const [k, p] of g.pending) {
      clearTimeout(p.timer);
      const error = gameError(k === key ? 'hud.timeout' : 'mp.restoredRequest', { s });
      this.send(p.clientId, { type: 'game', msg: { type: p.kind === 'exec' ? 'result' : 'peekResult', id: p.id, result: { ok: false, error, results: [], ms: this.timeoutMs } } });
    }
    g.pending.clear();
    g.worker.terminate();
    this.spawn({ type: 'restore', state: g.backup });
    this.notice('mp.restored', { name: this.nameOf(culprit.clientId), s });
  }

  setHostPause(clientId, paused) {
    const g = this.game;
    if (!g) return;
    this.lobby.requireHost(clientId);
    if (!this.D.MODES[g.mode].pause) throw new LobbyError('mp.err.noPause');
    g.hostPaused = paused;
    this.post({ type: 'pause', paused: this.paused() });
    this.sendGameState();
  }

  setSpeed(clientId, speed) {
    const g = this.game;
    if (!g) return;
    this.lobby.requireHost(clientId);
    if (typeof speed !== 'number' || speed < 0.1 || speed > 10) return;
    g.speed = Math.round(speed * 100) / 100;
    this.post({ type: 'speed', speed: g.speed });
    this.sendGameState();
  }

  resume(clientId) {
    const g = this.game;
    if (!g || !g.hold) return;
    if (!g.pids.has(clientId) || g.watching.has(clientId) || g.defeated.has(g.pids.get(clientId))) throw new LobbyError('mp.err.resume');
    g.hold = false;
    this.post({ type: 'pause', paused: this.paused() });
    this.notice('mp.resumed', { name: this.nameOf(clientId) });
    this.sendGameState();
  }

  watch(clientId) {
    const g = this.game;
    if (!g || !g.pids.has(clientId) || g.watching.has(clientId)) return;
    g.watching.add(clientId);
    this.requestInit(clientId);
  }

  requestInit(clientId) {
    const g = this.game;
    const pid = this.viewOf(clientId);
    if (!g.awaitInit.has(pid)) g.awaitInit.set(pid, new Set());
    g.awaitInit.get(pid).add(clientId);
    this.updateViews();
    this.post({ type: 'initFor', pid });
  }

  rejoinGame(clientId) {
    const g = this.game;
    if (g.missing.has(clientId)) {
      g.missing.delete(clientId);
      this.notice('mp.rejoined', { name: this.nameOf(clientId) });
      if (!g.missing.size && g.hold) {
        g.hold = false;
        this.post({ type: 'pause', paused: this.paused() });
      }
      this.sendGameState();
    }
    this.requestInit(clientId);
  }

  // Normal end: everyone has the final snapshot with the result; the lobby opens again.
  finishGame() {
    this.closeGame();
  }

  endGame(reason) {
    this.sendAll({ type: 'gameEnded', reason });
    this.closeGame();
  }

  closeGame() {
    const g = this.game;
    for (const p of g.pending.values()) clearTimeout(p.timer);
    g.worker.terminate();
    this.game = null;
    this.lobby.locked = false;
    for (const [id, c] of [...this.lobby.clients]) if (!c.connected || !this.connections.has(id)) this.lobby.leave(id);
    this.lobby.unready();
    this.broadcastLobby();
  }
}

module.exports = { Room, SPECTATOR };
