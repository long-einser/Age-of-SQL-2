<p align="center"><img src="cover.jpg" alt="Age of SQL II cover" width="420"></p>

<h1 align="center">Age of SQL II</h1>

A real-time strategy game in the browser, controlled entirely with SQL. You scout with `SELECT`, give orders with `UPDATE`, build and train with `INSERT` and demolish with `DELETE`. The game world is a real SQLite database.

<p align="center"><a href="https://long-einser.github.io/Age-of-SQL-2/"><img src="play-now.png" alt="Play now" width="340"></a></p>

- Skirmish against an AI, a campaign with 4 missions, and Defender: hold out against endless waves for a highscore
- Four modes from Standard (pause, helpers, clickable tables that write the SQL for you) to Nightmare
- Automate your village with MySQL-style events (`CREATE EVENT ... ON SCHEDULE EVERY 10 SECOND DO ...`)
- SQL editor with highlighting, autocomplete and a cheat sheet
- Languages: German, English
- Runs entirely in your browser (SQLite via [sql.js](https://github.com/sql-js/sql.js)), no install

## Run locally

Double-click `start.cmd` (needs Node.js), or run `node server.js` and open http://localhost:8642.
A local server is required because browsers block Web Workers and WebAssembly on `file://`.

## How it works

- The simulation (`js/worker/engine.js`) is authoritative. Every tick it rewrites the player's view in SQLite (`js/worker/db.js`): own units and buildings, visible enemies, explored map and resource nodes.
- Player commands run inside a savepoint. Triggers on `units`, `buildings` and `production` call JS functions that validate each change and collect game orders; the orders are applied only if the whole command succeeds.
  - `UPDATE units SET task/target_x/target_y/target_id` = order units
  - `INSERT INTO units (type)` or `INSERT INTO production (unit_type)` = train
  - `INSERT INTO buildings (type, x, y)` = place a building; without `x, y` the engine picks a free explored spot near the first town center (or near `near_x, near_y`)
  - `UPDATE buildings SET rally_x, rally_y, rally_task` = rally point and the task of new villagers
  - `DELETE` = dismiss unit, demolish building, cancel training
- Views `my_units`, `idle_villagers`, `enemies`, `my_buildings`, `enemy_buildings` are read-only shortcuts.
- Events (MySQL syntax: `CREATE EVENT name ON SCHEDULE EVERY n SECOND DO ...`, `ALTER EVENT`, `DROP EVENT`, `SHOW EVENTS`) are parsed in `js/worker/sqltext.js`, because SQLite has no events. The engine keeps them in `state.schedules`; `GameDb.runSchedules()` runs due ones in game time through the same path as typed commands, and the `events` table mirrors them.
- Defender (`js/worker/defender.js`): endless waves from the enemy start, sized by `Data.DEFENDER`; score = enemy unit value / 10 plus a bonus per cleared wave; lost when the last own town center falls. Highscores (top 10 per mode) are stored in `localStorage` under `aos2.highscores`.
- Mode rules (pause, helpers, automatic builders and return to old work, town hall requirement and gold cost of events) live in `Data.MODES`.
- Simulation and database run in a Web Worker. If a query hangs (e.g. an endless recursive CTE), the UI terminates the worker after 3 seconds and restores the last backup (taken every 2 seconds).
- Tables, columns and writable columns are defined once in `js/shared/schema.js`.

## Layout

| Path | Content |
| --- | --- |
| `js/shared/` | Game rules, schema, campaign missions (used by UI, worker and tests) |
| `js/worker/` | Map generator, engine, AI, SQLite layer, worker entry |
| `js/ui/` | Renderer, sprites, SQL editor, HUD, texts (de/en), app shell |
| `tools/sprite-preview.html` | Preview of all sprites |
| `test/` | Node tests (`npm test`) |

## Tests

```
npm install
npm test
```
