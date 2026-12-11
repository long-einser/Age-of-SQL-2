const fs = require('fs');
const path = require('path');
const vm = require('vm');
const initSqlJs = require('sql.js');

const ROOT = path.join(__dirname, '..');
const SCRIPTS = ['js/shared/data.js', 'js/shared/campaign.js', 'js/shared/schema.js', 'js/worker/sqltext.js', 'js/worker/mapgen.js', 'js/worker/defender.js', 'js/worker/engine.js', 'js/worker/ai.js', 'js/worker/db.js'];

// Loads the browser/worker scripts into an isolated context, the same way importScripts does in the worker.
function loadGame() {
  const context = { console, Math, Object, Array, Number, String, JSON, Map, Set, Error, Infinity };
  context.self = context;
  vm.createContext(context);
  for (const file of SCRIPTS) vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), context, { filename: file });
  return context.AOS;
}

let sqlPromise = null;
function loadSql() {
  sqlPromise = sqlPromise || initSqlJs();
  return sqlPromise;
}

async function newGame(opts) {
  const AOS = loadGame();
  const SQL = await loadSql();
  const state = AOS.Engine.createGame(Object.assign({ seed: 42, mapSize: 'small', difficulty: 'normal' }, opts));
  const db = new AOS.GameDb(SQL, state);
  const run = (sql) => db.execute(sql);
  const query = (sql) => {
    const r = db.execute(sql);
    if (!r.ok) throw new Error(r.error);
    return r.results[r.results.length - 1];
  };
  const events = [];
  const step = (seconds) => {
    const dt = AOS.Data.TICK_SECONDS;
    for (let t = 0; t < seconds; t += dt) {
      AOS.Engine.tick(state, dt);
      AOS.AI.tick(state);
      db.runSchedules();
      events.push(...state.events.splice(0));
    }
    db.sync();
  };
  return { AOS, state, db, run, query, step, events };
}

function errorKey(result) {
  const m = /AOS:(\{.*\})/.exec(result.error || '');
  return m ? JSON.parse(m[1]).key : result.error;
}

module.exports = { newGame, errorKey, loadGame };
