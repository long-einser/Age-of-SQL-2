const initSqlJs = require('sql.js');
const { loadGame } = require('../server/load-game');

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
