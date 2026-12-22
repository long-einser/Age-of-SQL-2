// Static file server plus the LAN lobby: the game needs http:// because browsers block Web Workers and WebAssembly on file://.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ws = require('./server/ws');
const { Room } = require('./server/room');
const { loadGame } = require('./server/load-game');

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 8642;
const PING_EVERY_MS = 2000;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

// Adapters of virtual machines, WSL and Docker are not reachable for other computers in the LAN.
const VIRTUAL_ADAPTER = /vEthernet|VMware|VirtualBox|Hyper-V|WSL|docker|vboxnet|vmnet|veth|br-/i;

function lanAddresses() {
  return Object.entries(os.networkInterfaces())
    .filter(([name]) => !VIRTUAL_ADAPTER.test(name))
    .flatMap(([, list]) => list)
    .filter((a) => a.family === 'IPv4' && !a.internal)
    .map((a) => `http://${a.address}:${PORT}`);
}

function isLocal(address) {
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address);
}

// Only files of the game itself: nothing outside ROOT, no dot folders (.git, .claude) and no node_modules.
function resolveFile(urlPath) {
  const filePath = path.normalize(path.join(ROOT, urlPath === '/' ? 'index.html' : urlPath));
  if (!filePath.startsWith(ROOT + path.sep)) return null;
  const parts = path.relative(ROOT, filePath).split(path.sep);
  if (parts.some((p) => p.startsWith('.') || p === 'node_modules')) return null;
  return filePath;
}

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  if (urlPath === '/api/lan') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
    res.end(JSON.stringify({ lan: true, addresses: lanAddresses(), local: isLocal(req.socket.remoteAddress) }));
    return;
  }
  const filePath = resolveFile(urlPath);
  if (!filePath) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404).end('Not found');
      return;
    }
    const headers = {
      'Content-Type': TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'Accept-Ranges': 'bytes',
    };
    // Browsers can only seek (and restart) audio when the server answers byte ranges.
    const range = parseRange(req.headers.range, data.length);
    if (range === null) {
      res.writeHead(200, headers);
      res.end(data);
    } else if (range === false) {
      res.writeHead(416, { 'Content-Range': `bytes */${data.length}` }).end();
    } else {
      res.writeHead(206, Object.assign(headers, { 'Content-Range': `bytes ${range.start}-${range.end}/${data.length}` }));
      res.end(data.subarray(range.start, range.end + 1));
    }
  });
});

// One "bytes=start-end" range: null without a Range header, false when it cannot be served.
function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return false;
  let start, end;
  if (m[1] === '') {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  return start <= end && start < size ? { start, end } : false;
}

// ---------- lobby and game over WebSocket ----------

const room = new Room(loadGame().Data);

server.on('upgrade', (req, socket) => {
  if (new URL(req.url, 'http://localhost').pathname !== '/ws') {
    socket.destroy();
    return;
  }
  const conn = ws.upgrade(req, socket);
  if (conn) room.attach(conn, isLocal(conn.remoteAddress));
});

setInterval(() => room.ping(), PING_EVERY_MS).unref();

// All interfaces, so other computers in the LAN can join.
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Age of SQL 2 running at http://localhost:${PORT}`);
  for (const a of lanAddresses()) console.log(`LAN players open: ${a}`);
});
