// Minimal WebSocket server side (RFC 6455): handshake, text frames, ping/pong, close. Enough for the LAN lobby and game.
const crypto = require('crypto');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 1 << 20;

function acceptKey(key) {
  return crypto.createHash('sha1').update(key + GUID).digest('base64');
}

// Server-to-client frame (never masked).
function encodeFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || '', 'utf8');
  const len = data.length;
  let head;
  if (len < 126) {
    head = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode;
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([head, data]);
}

// Splits complete frames off the front of buf. Returns { frames: [{fin, opcode, payload}], rest } or throws on protocol errors.
function decodeFrames(buf) {
  const frames = [];
  let off = 0;
  while (buf.length - off >= 2) {
    const b0 = buf[off], b1 = buf[off + 1];
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let pos = off + 2;
    if (len === 126) {
      if (buf.length - pos < 2) break;
      len = buf.readUInt16BE(pos);
      pos += 2;
    } else if (len === 127) {
      if (buf.length - pos < 8) break;
      const big = buf.readBigUInt64BE(pos);
      if (big > BigInt(MAX_MESSAGE)) throw new Error('frame too large');
      len = Number(big);
      pos += 8;
    }
    if (len > MAX_MESSAGE) throw new Error('frame too large');
    const maskLen = masked ? 4 : 0;
    if (buf.length - pos < maskLen + len) break;
    const mask = masked ? buf.subarray(pos, pos + 4) : null;
    pos += maskLen;
    const payload = Buffer.from(buf.subarray(pos, pos + len));
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
    frames.push({ fin: (b0 & 0x80) !== 0, opcode: b0 & 0x0f, payload });
    off = pos + len;
  }
  return { frames, rest: buf.subarray(off) };
}

// One connected client. onMessage(text) gets every complete text message; onClose() runs once.
class Connection {
  constructor(socket, remoteAddress) {
    this.socket = socket;
    this.remoteAddress = remoteAddress;
    this.buffer = Buffer.alloc(0);
    this.fragments = null;
    this.closed = false;
    this.onMessage = () => {};
    this.onClose = () => {};
    socket.on('data', (chunk) => this.receive(chunk));
    socket.on('close', () => this.finish());
    socket.on('error', () => this.finish());
  }

  receive(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    let decoded;
    try {
      decoded = decodeFrames(this.buffer);
    } catch {
      this.close();
      return;
    }
    this.buffer = decoded.rest;
    for (const f of decoded.frames) {
      if (f.opcode === 0x8) return this.close();
      if (f.opcode === 0x9) this.write(0xa, f.payload);
      if (f.opcode === 0x1 || f.opcode === 0x0) {
        this.fragments = f.opcode === 0x1 ? [f.payload] : (this.fragments || []).concat([f.payload]);
        if (f.fin) {
          const text = Buffer.concat(this.fragments).toString('utf8');
          this.fragments = null;
          this.onMessage(text);
        }
      }
    }
  }

  write(opcode, payload) {
    if (!this.closed) this.socket.write(encodeFrame(opcode, payload));
  }

  send(obj) {
    this.write(0x1, JSON.stringify(obj));
  }

  close() {
    if (this.closed) return;
    this.write(0x8, Buffer.alloc(0));
    this.socket.end();
    this.finish();
  }

  finish() {
    if (this.closed) return;
    this.closed = true;
    this.socket.destroy();
    this.onClose();
  }
}

// Completes the handshake for an HTTP upgrade request; returns the Connection or null.
function upgrade(req, socket) {
  const key = req.headers['sec-websocket-key'];
  if (!key || (req.headers.upgrade || '').toLowerCase() !== 'websocket') {
    socket.destroy();
    return null;
  }
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
  );
  socket.setNoDelay(true);
  return new Connection(socket, req.socket.remoteAddress);
}

module.exports = { upgrade, encodeFrame, decodeFrames, acceptKey, Connection };
