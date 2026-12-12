// Game thread of the LAN server: runs engine, AIs and every player's database, so a slow query never blocks the network.
// The main thread watches each command and restarts this thread from the last backup if a query hangs.
const { parentPort } = require('worker_threads');
const { loadGame, loadSql } = require('./load-game');

const AOS = loadGame();
const { Data: D, Engine: E, I18n } = AOS;
const { Session } = AOS.Session;
const BACKUP_EVERY_MS = 2000;

let SQL = null;
let session = null;
let state = null;
let timer = null;
let paused = false;
let speed = 1;
let views = []; // pids that get a snapshot every tick (0 = spectators)
let languages = {};
let lastBackup = 0;
const sentFog = new Map(); // pid -> { visible, explored } as last sent

function describeError(raw, pid) {
  I18n.setLanguage(languages[pid] || 'en');
  return I18n.gameError(raw) || String(raw).replace(/^Error:\s*/, '');
}

// Fog arrays travel as base64 and only when they changed since the last snapshot of that view.
function packFog(pid, snap) {
  const last = sentFog.get(pid) || {};
  const visible = Buffer.from(snap.visible).toString('base64');
  const explored = Buffer.from(snap.explored).toString('base64');
  snap.visible = visible === last.visible ? null : visible;
  snap.explored = explored === last.explored ? null : explored;
  sentFog.set(pid, { visible, explored });
  return snap;
}

function start(newState, humans) {
  clearInterval(timer);
  if (session) session.close();
  state = newState;
  session = new Session(SQL, state, humans, describeError);
  sentFog.clear();
  for (const pid of views) sendInit(pid);
  backup();
  timer = setInterval(loop, D.TICK_SECONDS * 1000);
}

function sendInit(pid) {
  sentFog.delete(pid);
  parentPort.postMessage({ type: 'init', pid, msg: session.initMessage(pid) });
}

function loop() {
  if (!paused && !state.result) session.step(speed);
  session.collectEvents();
  const snaps = {};
  for (const pid of views) if (session.views.has(pid)) snaps[pid] = packFog(pid, session.snapshot(pid, paused));
  parentPort.postMessage({ type: 'snaps', snaps, over: !!state.result });
  if (Date.now() - lastBackup > BACKUP_EVERY_MS) backup();
}

function backup() {
  lastBackup = Date.now();
  parentPort.postMessage({ type: 'backup', state });
}

parentPort.on('message', async (m) => {
  try {
    switch (m.type) {
      case 'new':
      case 'restore':
        SQL = SQL || (await loadSql());
        views = m.views;
        languages = m.languages;
        speed = m.speed;
        paused = !!m.paused;
        start(m.type === 'new' ? E.createGame(m.opts) : m.state, m.humans);
        break;
      case 'views':
        for (const pid of m.views) if (!views.includes(pid)) sendInit(pid);
        views = m.views;
        break;
      case 'initFor':
        sendInit(m.pid);
        break;
      case 'exec': {
        const started = Date.now();
        const result = session.execute(m.pid, m.sql);
        result.ms = Date.now() - started;
        parentPort.postMessage({ type: 'result', pid: m.pid, id: m.id, result });
        break;
      }
      case 'peek':
        parentPort.postMessage({ type: 'peekResult', pid: m.pid, id: m.id, result: session.peek(m.pid, m.sql) });
        break;
      case 'pause':
        paused = !!m.paused;
        break;
      case 'speed':
        speed = m.speed;
        break;
      case 'language':
        languages[m.pid] = m.language;
        break;
    }
  } catch (err) {
    parentPort.postMessage({ type: 'fatal', message: String((err && err.stack) || err) });
  }
});
