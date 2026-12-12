const test = require('node:test');
const assert = require('node:assert');
const { Room } = require('../server/room');
const { loadGame } = require('../server/load-game');

const D = loadGame().Data;

function fakeConn(room, local) {
  const conn = {
    sent: [],
    send(obj) {
      this.sent.push(JSON.parse(JSON.stringify(obj)));
    },
    close() {
      this.onClose();
    },
    say(msg) {
      this.onMessage(JSON.stringify(msg));
    },
    last(type, pred) {
      for (let i = this.sent.length - 1; i >= 0; i--) {
        const m = this.sent[i];
        if (m.type === type && (!pred || pred(m))) return m;
      }
      return null;
    },
    game(type) {
      return this.last('game', (m) => m.msg.type === type);
    },
  };
  room.attach(conn, local);
  return conn;
}

function waitFor(check, ms = 8000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const v = check();
      if (v) {
        clearInterval(timer);
        resolve(v);
      } else if (Date.now() - started > ms) {
        clearInterval(timer);
        reject(new Error('timed out waiting'));
      }
    }, 20);
  });
}

async function startedRoom(settings) {
  const room = new Room(D, { timeoutMs: 1500 });
  const anna = fakeConn(room, true);
  const ben = fakeConn(room, false);
  anna.say({ type: 'join', name: 'Anna', language: 'de' });
  ben.say({ type: 'join', name: 'Ben', language: 'en' });
  ben.say({ type: 'setTeam', slot: 2, team: 2 });
  anna.say({ type: 'setTeam', slot: 1, team: 1 });
  if (settings) anna.say({ type: 'settings', settings });
  ben.say({ type: 'ready', ready: true });
  anna.say({ type: 'start' });
  await waitFor(() => anna.game('snap') && ben.game('snap') && room.game.backup);
  return { room, anna, ben };
}

test('the host starts; every player gets an own view and runs SQL in an own database', async () => {
  const { room, anna, ben } = await startedRoom();
  try {
    assert.strictEqual(anna.game('init').msg.me, 1);
    assert.strictEqual(ben.game('init').msg.me, 2);
    ben.say({ type: 'exec', id: 7, sql: 'SELECT DISTINCT owner FROM my_units' });
    const r = await waitFor(() => ben.game('result'));
    assert.strictEqual(r.msg.id, 7);
    assert.deepStrictEqual(r.msg.result.results[0].rows, [[2]]);
    const snap = ben.game('snap').msg;
    assert.ok(snap.units.every((u) => u.owner === 2 || u.task === null));
    assert.strictEqual(typeof snap.visible === 'string' || snap.visible === null, true);
  } finally {
    room.endGame('test');
  }
});

test('chat reaches everyone or only the own side', async () => {
  const { room, anna, ben } = await startedRoom();
  try {
    const carl = fakeConn(room, false);
    carl.say({ type: 'join', name: 'Carl' });
    anna.say({ type: 'chat', text: 'hello all', scope: 'all' });
    anna.say({ type: 'chat', text: 'team only', scope: 'team' });
    assert.ok(ben.last('chat', (m) => m.text === 'hello all'));
    assert.ok(carl.last('chat', (m) => m.text === 'hello all'));
    assert.ok(anna.last('chat', (m) => m.text === 'team only'));
    assert.strictEqual(ben.last('chat', (m) => m.text === 'team only'), null);
    assert.strictEqual(carl.last('chat', (m) => m.text === 'team only'), null);
    await waitFor(() => carl.game('init'));
    assert.strictEqual(carl.game('init').msg.spectator, true);
  } finally {
    room.endGame('test');
  }
});

test('a dropped player holds the game; anyone can resume; the same browser can rejoin', async () => {
  const { room, anna, ben } = await startedRoom();
  try {
    const token = ben.last('joined').token;
    ben.close();
    assert.ok(anna.last('notice', (m) => m.key === 'mp.disconnected' && m.params.name === 'Ben'));
    assert.strictEqual(anna.last('gameState').paused, true);
    const held = (await waitFor(() => anna.game('snap') && anna.game('snap').msg.paused && anna.game('snap'))).msg.time;
    await new Promise((r) => setTimeout(r, 300));
    assert.strictEqual(anna.game('snap').msg.time, held);
    anna.say({ type: 'resume' });
    assert.ok(anna.last('notice', (m) => m.key === 'mp.resumed' && m.params.name === 'Anna'));
    assert.strictEqual(anna.last('gameState').paused, false);

    const back = fakeConn(room, false);
    back.say({ type: 'join', name: 'Ben', token });
    const init = await waitFor(() => back.game('init'));
    assert.strictEqual(init.msg.me, 2);
    assert.ok(anna.last('notice', (m) => m.key === 'mp.rejoined'));
  } finally {
    room.endGame('test');
  }
});

test('only the host pauses, and only in standard mode', async () => {
  const { room, anna, ben } = await startedRoom();
  try {
    ben.say({ type: 'pause', paused: true });
    assert.strictEqual(ben.last('error').key, 'lan.err.hostOnly');
    anna.say({ type: 'pause', paused: true });
    assert.strictEqual(ben.last('gameState').paused, true);
  } finally {
    room.endGame('test');
  }
  const hard = await startedRoom({ mode: 'hardcore' });
  try {
    hard.anna.say({ type: 'pause', paused: true });
    assert.strictEqual(hard.anna.last('error').key, 'mp.err.noPause');
  } finally {
    hard.room.endGame('test');
  }
});

test('a hanging query aborts only that command and the game goes on from the backup', async () => {
  const { room, anna, ben } = await startedRoom();
  try {
    ben.say({ type: 'exec', id: 1, sql: 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT COUNT(*) FROM c' });
    const r = await waitFor(() => ben.game('result'), 10000);
    assert.match(r.msg.result.error, /hud\.timeout/);
    assert.ok(anna.last('notice', (m) => m.key === 'mp.restored' && m.params.name === 'Ben'));
    const before = anna.sent.length;
    await waitFor(() => anna.sent.slice(before).some((m) => m.type === 'game' && m.msg.type === 'snap'));
    anna.say({ type: 'exec', id: 2, sql: 'SELECT COUNT(*) FROM my_units' });
    const ok = await waitFor(() => anna.game('result'));
    assert.strictEqual(ok.msg.result.ok, true);
  } finally {
    room.endGame('test');
  }
});

test('the game ends for everyone when the host leaves', async () => {
  const { room, anna, ben } = await startedRoom();
  anna.close();
  assert.strictEqual(ben.last('gameEnded').reason, 'hostLeft');
  assert.strictEqual(room.game, null);
});
