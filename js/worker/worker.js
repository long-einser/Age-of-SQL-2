// Web Worker: owns the simulation and the SQLite database so a slow query never freezes the screen.
// The UI thread watches every command and restarts this worker from the last backup if a query hangs.
importScripts(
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
);

const { Data: D, Engine: E, AI, GameDb, Campaign, I18n } = self.AOS;
const YOU = D.PLAYER_YOU;
const BACKUP_EVERY = 2; // seconds of real time

let SQL = null;
let state = null;
let gdb = null;
let timer = null;
let paused = false;
let speed = 1;
let sentAmounts = new Map();
let lastBackup = 0;
let lastObjectives = -1;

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
        self.postMessage({ type: 'peekResult', id: m.id, result: gdb.peek(m.sql) });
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
        if (gdb) gdb.close();
        gdb = null;
        state = null;
        break;
    }
  } catch (err) {
    self.postMessage({ type: 'fatal', message: String((err && err.stack) || err) });
  }
};

function start(newState) {
  clearInterval(timer);
  if (gdb) gdb.close();
  state = newState;
  gdb = new GameDb(SQL, state, (raw) => I18n.gameError(raw) || String(raw).replace(/^Error:\s*/, ''));
  sentAmounts = new Map();
  lastObjectives = -1;
  paused = false;
  self.postMessage({
    type: 'init',
    size: state.size,
    terrain: state.terrain,
    nodes: Object.values(state.nodes).map((n) => [n.id, n.type, n.x, n.y, n.amount, n.max, n.variant]),
    players: state.players,
    missionId: state.missionId,
    mode: state.mode,
    difficulty: state.difficulty,
    time: state.time,
  });
  for (const n of Object.values(state.nodes)) sentAmounts.set(n.id, Math.floor(n.amount));
  postBackup();
  timer = setInterval(loop, D.TICK_SECONDS * 1000);
}

function loop() {
  if (!state) return;
  if (!paused && !state.result) {
    // High speeds run several small steps, so units never jump past their targets.
    const total = D.TICK_SECONDS * speed;
    const steps = Math.ceil(total / D.MAX_STEP_SECONDS);
    for (let i = 0; i < steps && !state.result; i++) {
      E.tick(state, total / steps);
      AI.tick(state);
      gdb.runSchedules();
    }
    gdb.sync();
  }
  postSnapshot();
  const now = Date.now();
  if (now - lastBackup > BACKUP_EVERY * 1000) postBackup();
}

function postBackup() {
  lastBackup = Date.now();
  self.postMessage({ type: 'backup', state });
}

function execute(id, sql) {
  const stats = state.stats[YOU];
  const started = performance.now();
  const result = gdb.execute(sql);
  stats.commands = (stats.commands || 0) + 1;
  if (!result.ok) stats.failed = (stats.failed || 0) + 1;
  result.ms = Math.round(performance.now() - started);
  self.postMessage({ type: 'result', id, result });
  postSnapshot();
}

function postSnapshot() {
  const s = state;
  const units = [];
  for (const u of Object.values(s.units)) {
    if (u.owner !== YOU && !E.isVisibleTo(s, YOU, u)) continue;
    units.push({
      id: u.id, owner: u.owner, type: u.type, x: u.x, y: u.y, hp: u.hp, maxHp: D.UNIT_TYPES[u.type].hp,
      anim: u.anim, dir: u.dir, carry: u.carryAmt >= 1 ? u.carry : null, task: u.owner === YOU ? u.task : null,
      tid: u.owner === YOU ? u.tid : null, tx: u.owner === YOU ? u.tx : null, ty: u.owner === YOU ? u.ty : null,
    });
  }
  const buildings = [];
  for (const b of Object.values(s.buildings)) {
    if (b.owner !== YOU && !E.isVisibleTo(s, YOU, b)) continue;
    buildings.push({
      id: b.id, owner: b.owner, type: b.type, x: b.x, y: b.y, size: b.size, hp: b.hp, maxHp: D.BUILDING_TYPES[b.type].hp,
      progress: b.progress, food: b.food, rallyX: b.owner === YOU ? b.rallyX : null, rallyY: b.owner === YOU ? b.rallyY : null,
      queue: b.owner === YOU ? b.queue.map((q) => ({ id: q.id, type: q.type, progress: q.progress })) : [],
    });
  }
  const nodes = [];
  for (const n of Object.values(s.nodes)) {
    const amount = Math.floor(n.amount);
    if (sentAmounts.get(n.id) !== amount) {
      sentAmounts.set(n.id, amount);
      nodes.push([n.id, amount]);
    }
  }
  let objectives = null;
  if (s.objectives.length && Math.floor(s.time) !== lastObjectives) {
    lastObjectives = Math.floor(s.time);
    objectives = s.objectives.map((o) => Object.assign({}, o, E.objectiveProgress(s, o)));
  }
  const pop = E.populationOf(s, YOU);
  self.postMessage({
    type: 'snap',
    time: s.time,
    paused,
    result: s.result,
    res: Object.assign({}, s.players[YOU].res, { pop: pop.pop, popCap: pop.cap }),
    units,
    buildings,
    nodes,
    visible: s.visible[YOU].slice(),
    explored: s.explored[YOU].slice(),
    events: s.events.splice(0),
    counters: { commands: s.stats[YOU].commands || 0, eventRuns: s.stats[YOU].eventRuns || 0 },
    objectives,
    defender: s.defender ? { wave: s.defender.wave, nextIn: Math.max(0, Math.ceil(s.defender.nextAt - s.time)), score: s.defender.score, cleared: s.defender.cleared } : null,
    stats: s.result ? s.stats : null,
  });
}
