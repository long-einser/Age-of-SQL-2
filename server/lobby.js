// LAN lobby: one per server. Slots 1..8 hold humans or computer players; everyone else watches.
// Transport-free: the server feeds it client actions and sends view(clientId) to each client after a change.
const crypto = require('crypto');

const TEAMS = [0, 1, 2, 3, 4];
const DIFFICULTIES = ['easy', 'normal', 'hard'];
const GAME_TYPES = ['skirmish', 'defender'];
const NAME_MAX = 20;

class LobbyError extends Error {
  constructor(key, params) {
    super(key);
    this.key = key;
    this.params = params || {};
  }
}

class Lobby {
  constructor(D) {
    this.D = D;
    this.slots = Array.from({ length: D.MAX_PLAYERS }, (_, i) => ({ id: i + 1, kind: 'open', clientId: null, team: 0, difficulty: 'normal', ready: false }));
    this.clients = new Map();
    this.hostId = null;
    this.settings = { gameType: 'skirmish', mode: 'standard', mapSize: 'medium', seed: Math.floor(Math.random() * 1000000), speed: 1 };
  }

  // A browser on the server machine becomes host; a token lets the same browser take its place back.
  // seat false: newcomers only watch (a game is running).
  join({ name, token, local, seat = true }) {
    const clean = String(name || '').trim().slice(0, NAME_MAX);
    if (!clean) throw new LobbyError('lan.err.name');
    const back = token && [...this.clients.values()].find((c) => c.token === token);
    if (back) {
      back.connected = true;
      return back.id;
    }
    const taken = new Set([...this.clients.values()].map((c) => c.name.toLowerCase()));
    let unique = clean;
    for (let n = 2; taken.has(unique.toLowerCase()); n++) unique = `${clean.slice(0, NAME_MAX - 3)} ${n}`;
    const id = crypto.randomUUID();
    const client = { id, name: unique, token: token || crypto.randomUUID(), connected: true };
    this.clients.set(id, client);
    if (local && !this.hostId) this.hostId = id;
    const open = seat && this.slots.find((s) => s.kind === 'open');
    if (open) this.seat(open, id);
    return id;
  }

  leave(clientId) {
    const slot = this.slotOf(clientId);
    if (slot) this.clear(slot);
    this.clients.delete(clientId);
    if (this.hostId === clientId) this.hostId = null;
  }

  slotOf(clientId) {
    return this.slots.find((s) => s.kind === 'human' && s.clientId === clientId) || null;
  }

  seat(slot, clientId) {
    Object.assign(slot, { kind: 'human', clientId, ready: false });
  }

  clear(slot) {
    Object.assign(slot, { kind: 'open', clientId: null, ready: false });
  }

  isHost(clientId) {
    return clientId === this.hostId;
  }

  requireHost(clientId) {
    if (!this.isHost(clientId)) throw new LobbyError('lan.err.hostOnly');
  }

  slot(id) {
    const s = this.slots.find((x) => x.id === id);
    if (!s) throw new LobbyError('lan.err.slot');
    return s;
  }

  unready() {
    for (const s of this.slots) s.ready = false;
  }

  // Applies one client action. Throws LobbyError when it is not allowed.
  handle(clientId, msg) {
    if (!this.clients.has(clientId)) throw new LobbyError('lan.err.unknown');
    switch (msg.type) {
      case 'setSlot': {
        this.requireHost(clientId);
        const s = this.slot(msg.slot);
        if (s.kind === 'human') throw new LobbyError('lan.err.slotTaken');
        if (!['open', 'closed', 'ai'].includes(msg.kind)) throw new LobbyError('lan.err.slot');
        s.kind = msg.kind;
        if (msg.difficulty && DIFFICULTIES.includes(msg.difficulty)) s.difficulty = msg.difficulty;
        this.unready();
        return;
      }
      case 'setTeam': {
        const s = this.slot(msg.slot);
        if (!this.isHost(clientId) && s.clientId !== clientId) throw new LobbyError('lan.err.hostOnly');
        if (!TEAMS.includes(msg.team)) throw new LobbyError('lan.err.team');
        s.team = msg.team;
        this.unready();
        return;
      }
      case 'takeSlot': {
        const s = this.slot(msg.slot);
        if (s.kind !== 'open') throw new LobbyError('lan.err.slotTaken');
        const old = this.slotOf(clientId);
        if (old) this.clear(old);
        this.seat(s, clientId);
        return;
      }
      case 'spectate': {
        const old = this.slotOf(clientId);
        if (old) this.clear(old);
        return;
      }
      case 'ready': {
        const s = this.slotOf(clientId);
        if (!s) throw new LobbyError('lan.err.notPlaying');
        s.ready = !!msg.ready;
        return;
      }
      case 'settings': {
        this.requireHost(clientId);
        const st = msg.settings || {};
        const next = Object.assign({}, this.settings);
        if (GAME_TYPES.includes(st.gameType)) next.gameType = st.gameType;
        if (this.D.MODES[st.mode]) next.mode = st.mode;
        if (this.D.MAP_SIZES[st.mapSize]) next.mapSize = st.mapSize;
        if (Number.isInteger(st.seed) && st.seed >= 0 && st.seed <= 999999) next.seed = st.seed;
        if (typeof st.speed === 'number' && st.speed >= 0.1 && st.speed <= 10) next.speed = Math.round(st.speed * 100) / 100;
        this.settings = next;
        this.unready();
        return;
      }
      default:
        throw new LobbyError('lan.err.unknown');
    }
  }

  occupied() {
    return this.slots.filter((s) => s.kind === 'human' || s.kind === 'ai');
  }

  // Returns {key, params} why the host cannot start yet, or null.
  startProblem() {
    if (!this.hostId) return { key: 'lan.err.noHost' };
    const players = this.occupied();
    const max = this.D.MAP_MAX_PLAYERS[this.settings.mapSize];
    if (players.length > max) return { key: 'lan.err.tooMany', params: { max } };
    if (!players.some((s) => s.kind === 'human')) return { key: 'lan.err.noHuman' };
    if (this.settings.gameType === 'skirmish') {
      const sides = new Set(players.map((s) => (s.team ? 't' + s.team : 's' + s.id)));
      if (sides.size < 2) return { key: 'lan.err.oneSide' };
    }
    const waiting = players.filter((s) => s.kind === 'human' && s.clientId !== this.hostId && !s.ready);
    if (waiting.length) return { key: 'lan.err.notReady', params: { names: waiting.map((s) => this.clients.get(s.clientId).name).join(', ') } };
    return null;
  }

  // Player list for Engine.createGame; in Defender everyone defends together.
  gamePlayers() {
    const defender = this.settings.gameType === 'defender';
    return this.occupied().map((s) => ({
      id: s.id,
      name: s.kind === 'human' ? this.clients.get(s.clientId).name : null,
      team: defender ? 1 : s.team,
      ai: s.kind === 'ai',
      difficulty: s.difficulty,
      clientId: s.clientId,
    }));
  }

  view(clientId) {
    const name = (id) => (this.clients.get(id) || {}).name || null;
    const seated = new Set(this.slots.filter((s) => s.kind === 'human').map((s) => s.clientId));
    return {
      you: clientId,
      host: this.hostId,
      isHost: this.isHost(clientId),
      settings: this.settings,
      slots: this.slots.map((s) => ({ id: s.id, kind: s.kind, team: s.team, difficulty: s.difficulty, ready: s.ready, clientId: s.clientId, name: name(s.clientId) })),
      spectators: [...this.clients.values()].filter((c) => !seated.has(c.id)).map((c) => ({ clientId: c.id, name: c.name })),
      problem: this.startProblem(),
    };
  }
}

module.exports = { Lobby, LobbyError };
