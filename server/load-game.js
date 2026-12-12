// Loads the browser/worker scripts into an isolated context, the same way importScripts does in the worker.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const SCRIPTS = ['js/shared/data.js', 'js/shared/campaign.js', 'js/shared/schema.js', 'js/ui/i18n.js', 'js/worker/sqltext.js', 'js/worker/mapgen.js',
  'js/worker/defender.js', 'js/worker/engine.js', 'js/worker/ai.js', 'js/worker/db.js', 'js/worker/session.js'];

function loadGame() {
  const context = { console, Math, Object, Array, Number, String, JSON, Map, Set, Error, Infinity, Uint8Array };
  context.self = context;
  vm.createContext(context);
  for (const file of SCRIPTS) vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), context, { filename: file });
  return context.AOS;
}

// The vendored sql.js build, so the server needs no npm install.
function loadSql() {
  const initSqlJs = require(path.join(ROOT, 'vendor/sql-wasm.js'));
  return initSqlJs({ locateFile: (file) => path.join(ROOT, 'vendor', file) });
}

module.exports = { loadGame, loadSql };
