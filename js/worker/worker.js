// Web Worker: owns the simulation and the SQLite database so a slow query never freezes the screen.
// The UI thread watches every command and restarts this worker from the last backup if a query hangs.
importScripts(...[
  '../../vendor/sql-wasm.js',
  '../shared/data.js',
  '../shared/campaign.js',
  '../shared/schema.js',
  '../ui/i18n.js',
  'sqltext.js',
  'mapgen.js',
  'defender.js',
  'engine.js',
  'ai.js',
  'db.js',
  'session.js',
].map((file) => file + self.location.search));

const { Data: D, Engine: E, Campaign, I18n } = self.AOS;
const { Session } = self.AOS.Session;
const YOU = D.PLAYER_YOU;
const BACKUP_EVERY = 2; // seconds of real time

let SQL = null;
let state = null;
let session = null;
let timer = null;
let paused = false;
let speed = 1;
let lastBackup = 0;

async function sqlReady() {
  if (!SQL) SQL = await initSqlJs({ locateFile: (file) => '../../vendor/' + file });
  return SQL;
}

self.onmessage = async (e) => {
  const m = e.data;
  try {
    switch (m.type) {
      case 'new': {
        I18n.setLanguage(m.language);
        await sqlReady();
        const mission = m.opts.missionId ? Campaign.find((c) => c.id === m.opts.missionId) : null;
        start(E.createGame(Object.assign({}, m.opts, { mission })));
        break;
      }
      case 'restore':
        I18n.setLanguage(m.language);
        await sqlReady();
        start(m.state);
        break;
      case 'exec':
        execute(m.id, m.sql);
        break;
      case 'peek':
        self.postMessage({ type: 'peekResult', id: m.id, result: session.peek(YOU, m.sql) });
        break;
      case 'pause':
        paused = !!m.paused;
        postSnapshot();
        break;
      case 'language':
        I18n.setLanguage(m.language);
        break;
      case 'speed':
        speed = m.speed;
        break;
      case 'stop':
        clearInterval(timer);
        if (session) session.close();
        session = null;
        state = null;
        break;
    }
  } catch (err) {
    self.postMessage({ type: 'fatal', message: String((err && err.stack) || err) });
  }
};

function start(newState) {
  clearInterval(timer);
  if (session) session.close();
  state = newState;
  session = new Session(SQL, state, [YOU], (raw) => I18n.gameError(raw) || String(raw).replace(/^Error:\s*/, ''));
  paused = false;
  self.postMessage(session.initMessage(YOU));
  postBackup();
  timer = setInterval(loop, D.TICK_SECONDS * 1000);
}

function loop() {
  if (!state) return;
  if (!paused && !state.result) session.step(speed);
  postSnapshot();
  if (Date.now() - lastBackup > BACKUP_EVERY * 1000) postBackup();
}

function postBackup() {
  lastBackup = Date.now();
  self.postMessage({ type: 'backup', state });
}

function execute(id, sql) {
  const started = performance.now();
  const result = session.execute(YOU, sql);
  result.ms = Math.round(performance.now() - started);
  self.postMessage({ type: 'result', id, result });
  postSnapshot();
}

function postSnapshot() {
  session.collectEvents();
  self.postMessage(session.snapshot(YOU, paused));
}
