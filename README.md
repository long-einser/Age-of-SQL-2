<p align="center"><img src="cover.jpg" alt="Age of SQL II cover" width="420"></p>

<h1 align="center">Age of SQL II</h1>

A real-time strategy game in the browser, controlled entirely with SQL. You scout with `SELECT`, give orders with `UPDATE`, build and train with `INSERT` and demolish with `DELETE`. The game world is a real SQLite database.

<p align="center"><a href="https://long-einser.github.io/Age-of-SQL-2/"><img src="play-now.png" alt="Play now" width="340"></a></p>

- Skirmish against an AI, a campaign with 4 missions, and Defender: hold out against endless waves for a highscore
- Four modes from Standard (pause, helpers, clickable tables that write the SQL for you) to Nightmare
- LAN game for up to 8 players: free-for-all, teams and co-op Defender, AI players, chat, spectators, gifts to allies via SQL
- Automate your village with MySQL-style events (`CREATE EVENT ... ON SCHEDULE EVERY 10 SECOND DO ...`)
- SQL editor with highlighting, autocomplete and a cheat sheet
- Languages: German, English
- Runs entirely in your browser (SQLite via [sql.js](https://github.com/sql-js/sql.js)), no install

## Run locally

Double-click `start.cmd` (needs Node.js), or run `node server.js` and open http://localhost:8642.
A local server is required because browsers block Web Workers and WebAssembly on `file://`.

Before publishing a release, raise the `?v=` number on all styles and scripts in `index.html`
(the worker inherits it), so browsers do not mix cached old files with new ones.

## LAN game

The LAN game needs the local server; on GitHub Pages the game is single player only.

1. On one PC run `start.cmd`. The browser that opens on this PC is the host.
2. The lobby shows the address for the others, e.g. `http://192.168.178.22:8642`. Allow Node.js through the Windows firewall for private networks.
3. Everyone enters a name and joins. The host sets game type, mode, map size (small 4, medium 6, large 8 players), seed and speed, and fills free slots with AI players or closes them. Players pick their team (same team = shared vision, no friendly fire). Whoever has no slot watches.
4. When everyone is ready, the host starts.

In the game:

- Chat to all or to your team, and mute single players. The chat panel also shows everyone's ping.
- Send resources to allies: `INSERT INTO tributes (to_player, resource, amount) VALUES (2, 'wood', 100);`
- Only the host can pause (standard mode only) and change the speed.
- If a player loses the connection, the game pauses for everyone. Any active player can resume it. The same name in the same browser rejoins. If the host leaves, the game ends for everyone.
- At the end everyone sees a table that compares all players. Co-op Defender saves one shared highscore.

## How it works

- The simulation (`js/worker/engine.js`) is authoritative. Every tick it rewrites the player's view in SQLite (`js/worker/db.js`): own units and buildings, visible enemies, explored map and resource nodes.
- Player commands run inside a savepoint. Triggers on `units`, `buildings` and `production` call JS functions that validate each change and collect game orders; the orders are applied only if the whole command succeeds.
  - `UPDATE units SET task/target_x/target_y/target_id` = order units
    - `task = 'repair'` mends a damaged own building at build speed; full repair costs `Data.REPAIR_COST` (half) of the building cost
  - `INSERT INTO units (type)` or `INSERT INTO production (unit_type)` = train
  - `INSERT INTO buildings (type, x, y)` = place a building; without `x, y` the engine picks a free explored spot near the first town center (or near `near_x, near_y`)
  - `UPDATE buildings SET rally_x, rally_y, rally_task` = rally point and the task of new villagers
  - `DELETE` = dismiss unit, demolish building, cancel training
- Views `my_units`, `idle_villagers`, `enemies`, `my_buildings`, `enemy_buildings` are read-only shortcuts.
- Events (MySQL syntax: `CREATE EVENT name ON SCHEDULE EVERY n SECOND DO ...`, `ALTER EVENT`, `DROP EVENT`, `SHOW EVENTS`) are parsed in `js/worker/sqltext.js`, because SQLite has no events. The engine keeps them in `state.schedules`; `GameDb.runSchedules()` runs due ones in game time through the same path as typed commands, and the `events` table mirrors them.
- Defender (`js/worker/defender.js`): endless waves from the enemy start, sized by `Data.DEFENDER`; score = enemy unit value / 10 plus a bonus per cleared wave; lost when the last own town center falls. Highscores (top 10 per mode) are stored in `localStorage` under `aos2.highscores`.
- Mode rules (pause, helpers, automatic builders and return to old work, town hall requirement and gold cost of events, town hall gold income in standard) live in `Data.MODES`.
- LAN game (`server.js`, `server/`): a hand-written WebSocket server (`server/ws.js`, no dependencies) with the lobby (`server/lobby.js`) and the room (`server/room.js`: chat, pause, disconnects). The game itself runs on the server in a worker thread (`server/game-worker.js`) with one `GameDb` per human player, each showing only that player's view; `js/worker/session.js` builds the per-player snapshots for both the browser worker and the server. A query that hangs for 3 seconds restarts the game thread from the last backup.
- Simulation and database run in a Web Worker. If a query hangs (e.g. an endless recursive CTE), the UI terminates the worker after 3 seconds and restores the last backup (taken every 2 seconds).
- Tables, columns and writable columns are defined once in `js/shared/schema.js`.

## Layout

| Path | Content |
| --- | --- |
| `js/shared/` | Game rules, schema, campaign missions (used by UI, worker and tests) |
| `js/worker/` | Map generator, engine, AI, SQLite layer, worker entry |
| `assets/sprites/` | Rendered sprite sheets and ground textures (generated, see below) |
| `js/ui/` | Renderer, sprites, SQL editor, HUD, LAN lobby and chat, texts (de/en), app shell |
| `server/` | LAN server: WebSocket, lobby, room, game thread |
| `tools/sprite-preview.html` | Preview of all sprites |
| `test/` | Node tests (`npm test`) |

## Sprites

Buildings, units, trees and mines are 3D models written as Blender scripts (`tools/blender/`) and rendered to WebP sheets with 2 pixels per game pixel. A `*_team.webp` twin marks the pixels that take the player colour. To change them:

1. Download the 1K JPGs (diffuse, normal GL, roughness) of the CC0 textures named in `tools/blender/kit.py`, `tools/blender/nodes.py` and `tools/build-terrain.py` from [Poly Haven](https://polyhaven.com/textures) and save them as `<name>_col.jpg`, `<name>_nor.jpg` and `<name>_rough.jpg` in one folder.
2. Render (Blender 3.6, NVIDIA GPU with OptiX): `blender -b --factory-startup -P tools/blender/render.py -- <textures> <renders> 64 all-b all-n all-u`. Single jobs work too, e.g. `b:tower:ruin`.
3. Pack (Python with Pillow and NumPy): `python tools/pack-sprites.py <renders>`; it needs all renders and writes `assets/sprites/` and `js/ui/sprite-atlas.js`.
4. Ground textures: `python tools/build-terrain.py <textures>`.

## Tests

```
npm install
npm test
```
