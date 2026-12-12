const test = require('node:test');
const assert = require('node:assert');
const ws = require('../server/ws');
const { Lobby } = require('../server/lobby');
const { loadGame } = require('./helpers');

const D = loadGame().Data;

function errorOf(fn) {
  try {
    fn();
  } catch (e) {
    return e.key;
  }
  return null;
}

test('websocket frames round-trip, masked and in all length classes', () => {
  for (const len of [0, 5, 125, 126, 65535, 65536]) {
    const text = 'x'.repeat(len);
    const frame = ws.encodeFrame(1, text);
    // Clients mask their frames: build one the way a browser would.
    const mask = Buffer.from([1, 2, 3, 4]);
    const headLen = frame.length - len;
    const masked = Buffer.concat([frame.subarray(0, headLen), mask, Buffer.from(text)]);
    masked[1] |= 0x80;
    for (let i = 0; i < len; i++) masked[headLen + 4 + i] ^= mask[i & 3];
    const { frames, rest } = ws.decodeFrames(masked);
    assert.strictEqual(frames.length, 1);
    assert.strictEqual(frames[0].payload.toString(), text);
    assert.strictEqual(rest.length, 0);
  }
  const split = ws.encodeFrame(1, 'hello');
  assert.strictEqual(ws.decodeFrames(split.subarray(0, 4)).frames.length, 0);
  assert.strictEqual(ws.acceptKey('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
});

test('the local browser hosts; later players fill open slots, then watch', () => {
  const lobby = new Lobby(D);
  const host = lobby.join({ name: 'Anna', local: true });
  const ben = lobby.join({ name: 'Ben', local: false });
  const ben2 = lobby.join({ name: 'ben' });
  assert.ok(lobby.isHost(host));
  assert.ok(!lobby.isHost(ben));
  assert.strictEqual(lobby.clients.get(ben2).name, 'ben 2');
  assert.deepStrictEqual(lobby.slots.slice(0, 3).map((s) => s.clientId), [host, ben, ben2]);
  for (let i = 4; i <= 8; i++) lobby.handle(host, { type: 'setSlot', slot: i, kind: 'closed' });
  const carl = lobby.join({ name: 'Carl' });
  assert.ok(lobby.view(host).spectators.some((s) => s.clientId === carl));
  assert.strictEqual(errorOf(() => lobby.handle(carl, { type: 'ready', ready: true })), 'lan.err.notPlaying');
});

test('only the host changes settings and slots; players pick their own team', () => {
  const lobby = new Lobby(D);
  const host = lobby.join({ name: 'Anna', local: true });
  const ben = lobby.join({ name: 'Ben' });
  assert.strictEqual(errorOf(() => lobby.handle(ben, { type: 'settings', settings: { mapSize: 'small' } })), 'lan.err.hostOnly');
  assert.strictEqual(errorOf(() => lobby.handle(ben, { type: 'setSlot', slot: 3, kind: 'ai' })), 'lan.err.hostOnly');
  assert.strictEqual(errorOf(() => lobby.handle(ben, { type: 'setTeam', slot: 1, team: 2 })), 'lan.err.hostOnly');
  lobby.handle(ben, { type: 'setTeam', slot: 2, team: 2 });
  assert.strictEqual(lobby.slots[1].team, 2);
  assert.strictEqual(errorOf(() => lobby.handle(host, { type: 'setSlot', slot: 2, kind: 'closed' })), 'lan.err.slotTaken');
  lobby.handle(host, { type: 'settings', settings: { mapSize: 'large', speed: 2.5, seed: 7, mode: 'nightmare', gameType: 'defender' } });
  assert.deepStrictEqual(Object.assign({}, lobby.settings), { gameType: 'defender', mode: 'nightmare', mapSize: 'large', seed: 7, speed: 2.5 });
  lobby.handle(host, { type: 'settings', settings: { speed: 50, mapSize: 'huge' } });
  assert.strictEqual(lobby.settings.speed, 2.5);
  assert.strictEqual(lobby.settings.mapSize, 'large');
});

test('start checks: ready players, two sides, map capacity', () => {
  const lobby = new Lobby(D);
  const host = lobby.join({ name: 'Anna', local: true });
  const ben = lobby.join({ name: 'Ben' });
  assert.strictEqual(lobby.startProblem().key, 'lan.err.notReady');
  lobby.handle(ben, { type: 'ready', ready: true });
  assert.strictEqual(lobby.startProblem(), null);
  lobby.handle(host, { type: 'setTeam', slot: 1, team: 1 });
  lobby.handle(ben, { type: 'setTeam', slot: 2, team: 1 });
  lobby.handle(ben, { type: 'ready', ready: true });
  assert.strictEqual(lobby.startProblem().key, 'lan.err.oneSide');
  lobby.handle(host, { type: 'setSlot', slot: 3, kind: 'ai', difficulty: 'hard' });
  lobby.handle(ben, { type: 'ready', ready: true });
  assert.strictEqual(lobby.startProblem(), null);
  for (let i = 4; i <= 6; i++) lobby.handle(host, { type: 'setSlot', slot: i, kind: 'ai' });
  lobby.handle(host, { type: 'settings', settings: { mapSize: 'small' } });
  lobby.handle(ben, { type: 'ready', ready: true });
  assert.deepStrictEqual(Object.assign({}, lobby.startProblem()), { key: 'lan.err.tooMany', params: { max: 4 } });
  const players = lobby.gamePlayers();
  assert.deepStrictEqual(players.map((p) => [p.id, p.ai, p.team]), [[1, false, 1], [2, false, 1], [3, true, 0], [4, true, 0], [5, true, 0], [6, true, 0]]);
  assert.strictEqual(players[2].difficulty, 'hard');
});

test('leaving frees the slot; without the host nobody can start', () => {
  const lobby = new Lobby(D);
  const host = lobby.join({ name: 'Anna', local: true });
  lobby.join({ name: 'Ben' });
  lobby.leave(host);
  assert.strictEqual(lobby.slots[0].kind, 'open');
  assert.strictEqual(lobby.startProblem().key, 'lan.err.noHost');
});
