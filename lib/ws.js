'use strict';

const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024; // 2 MB limit per message

class WebSocketConnection extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.closed = false;
    this.isAlive = true;
    this.fragments = [];
    this.fragmentOpcode = null;

    socket.setNoDelay(true);

    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._cleanup(1006, ''));
    socket.on('error', (err) => {
      if (this.listenerCount('error') > 0) {
        this.emit('error', err);
      }
      this._cleanup(1006, err.message);
    });
  }

  _onData(chunk) {
    if (this.closed) return;
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;

    while (this.buffer.length >= 2 && !this.closed) {
      const firstByte = this.buffer[0];
      const secondByte = this.buffer[1];
      const fin = (firstByte & 0x80) !== 0;
      const opcode = firstByte & 0x0f;
      const masked = (secondByte & 0x80) !== 0;
      let payloadLen = secondByte & 0x7f;
      let offset = 2;

      if (!masked) {
        // RFC 6455 requires all client-to-server frames to be masked
        this.close(1002, 'Protocol error: unmasked frame');
        return;
      }

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const high = this.buffer.readUInt32BE(2);
        const low = this.buffer.readUInt32BE(6);
        payloadLen = high * 0x100000000 + low;
        offset = 10;
      }

      if (payloadLen > MAX_PAYLOAD_BYTES) {
        this.close(1009, 'Message too big');
        return;
      }

      const totalLen = offset + 4 + payloadLen;
      if (this.buffer.length < totalLen) return;

      const maskKey = this.buffer.subarray(offset, offset + 4);
      const encoded = this.buffer.subarray(offset + 4, totalLen);
      const payload = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = encoded[i] ^ maskKey[i & 3];
      }

      this.buffer = this.buffer.subarray(totalLen);
      this._handleFrame(fin, opcode, payload);
    }
  }

  _handleFrame(fin, opcode, payload) {
    this.isAlive = true;

    // Control frames (0x8 = close, 0x9 = ping, 0xA = pong)
    if (opcode === 0x8) {
      let code = 1000;
      let reason = '';
      if (payload.length >= 2) {
        code = payload.readUInt16BE(0);
        reason = payload.subarray(2).toString('utf8');
      }
      if (!this.closed) {
        this._sendFrame(0x8, payload.subarray(0, 2));
      }
      this._cleanup(code, reason);
      return;
    }

    if (opcode === 0x9) {
      this._sendFrame(0x0a, payload);
      return;
    }

    if (opcode === 0x0a) {
      return;
    }

    // Data frames (0x0 = continuation, 0x1 = text, 0x2 = binary)
    if (opcode === 0x1 || opcode === 0x2) {
      if (!fin) {
        this.fragmentOpcode = opcode;
        this.fragments = [payload];
        return;
      }
      this._emitData(opcode, payload);
      return;
    }

    if (opcode === 0x0) {
      if (this.fragmentOpcode === null) {
        this.close(1002, 'Unexpected continuation frame');
        return;
      }
      this.fragments.push(payload);
      if (fin) {
        const combined = Buffer.concat(this.fragments);
        const op = this.fragmentOpcode;
        this.fragments = [];
        this.fragmentOpcode = null;
        this._emitData(op, combined);
      }
    }
  }

  _emitData(opcode, payload) {
    if (opcode === 0x1) {
      this.emit('message', payload.toString('utf8'));
    } else {
      this.emit('message', payload);
    }
  }

  _sendFrame(opcode, payloadBuffer) {
    if (this.closed || this.socket.destroyed || !this.socket.writable) return;
    const len = payloadBuffer.length;
    let header;
    if (len < 126) {
      header = Buffer.allocUnsafe(2);
      header[0] = 0x80 | opcode;
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.allocUnsafe(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.allocUnsafe(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeUInt32BE(Math.floor(len / 0x100000000), 2);
      header.writeUInt32BE(len >>> 0, 6);
    }
    try {
      this.socket.write(Buffer.concat([header, payloadBuffer]), (err) => {
        if (err) this._cleanup(1006, err.message);
      });
    } catch {
      this._cleanup(1006, 'Write failed');
    }
  }

  send(data) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    const opcode = Buffer.isBuffer(data) ? 0x2 : 0x1;
    this._sendFrame(opcode, buf);
  }

  sendJson(obj) {
    this.send(JSON.stringify(obj));
  }

  ping() {
    this._sendFrame(0x9, Buffer.alloc(0));
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    const reasonBuf = Buffer.from(reason, 'utf8');
    const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
    payload.writeUInt16BE(code, 0);
    reasonBuf.copy(payload, 2);
    this._sendFrame(0x8, payload);
    this._cleanup(code, reason);
  }

  _cleanup(code, reason) {
    if (this.closed) return;
    this.closed = true;
    if (!this.socket.destroyed) {
      this.socket.end();
      this.socket.destroy();
    }
    this.emit('close', code, reason);
  }
}

class WebSocketServer extends EventEmitter {
  constructor() {
    super();
    this.clients = new Set();
    this._heartbeat = setInterval(() => {
      for (const client of this.clients) {
        if (!client.isAlive) {
          client.close(1001, 'Heartbeat timeout');
          continue;
        }
        client.isAlive = false;
        client.ping();
      }
    }, 30000);
    this._heartbeat.unref();
  }

  handleUpgrade(req, socket) {
    const key = req.headers['sec-websocket-key'];
    const upgradeHeader = (req.headers.upgrade || '').toLowerCase();
    if (!key || upgradeHeader !== 'websocket') {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return null;
    }

    const accept = crypto
      .createHash('sha1')
      .update(key + WS_MAGIC_GUID)
      .digest('base64');

    const headers = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '\r\n',
    ].join('\r\n');

    socket.write(headers);

    const conn = new WebSocketConnection(socket);
    this.clients.add(conn);
    conn.on('close', () => {
      this.clients.delete(conn);
    });
    this.emit('connection', conn, req);
    return conn;
  }

  closeAll() {
    clearInterval(this._heartbeat);
    for (const client of this.clients) {
      client.close(1001, 'Server shutting down');
    }
    this.clients.clear();
  }
}

module.exports = { WebSocketServer, WebSocketConnection };
