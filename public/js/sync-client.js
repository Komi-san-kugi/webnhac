'use strict';

/**
 * WebSocket room sync client with NTP clock offset estimation & auto-reconnect.
 */
(function (global) {
  class SyncClient {
    constructor() {
      this.ws = null;
      this.listeners = new Map();
      this.joinParams = null;
      this.shouldReconnect = false;
      this.reconnectAttempts = 0;
      this.reconnectTimer = null;
      this.pingTimer = null;
      this.clockOffsetMs = 0; // serverTime - clientTime
      this.bestRttMs = Infinity;
      this.lastRttMs = null;
    }

    on(event, fn) {
      if (!this.listeners.has(event)) this.listeners.set(event, new Set());
      this.listeners.get(event).add(fn);
      return () => this.listeners.get(event)?.delete(fn);
    }

    emit(event, payload) {
      const set = this.listeners.get(event);
      if (!set) return;
      for (const fn of set) fn(payload);
    }

    serverNow() {
      return Date.now() + this.clockOffsetMs;
    }

    connect(joinParams) {
      this.joinParams = joinParams;
      this.shouldReconnect = true;
      this._openSocket();
    }

    disconnect() {
      this.shouldReconnect = false;
      clearTimeout(this.reconnectTimer);
      clearInterval(this.pingTimer);
      if (this.ws) {
        this.ws.close(1000, 'Client disconnect');
        this.ws = null;
      }
    }

    _openSocket() {
      if (this.ws) {
        try {
          this.ws.close();
        } catch {
          // ignore
        }
      }

      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${location.host}/ws`;
      this.emit('status', { state: 'connecting' });

      const ws = new WebSocket(url);
      this.ws = ws;

      ws.addEventListener('open', () => {
        this.reconnectAttempts = 0;
        this.bestRttMs = Infinity;
        this._sendPing();
        this.send({ type: 'join', ...this.joinParams });

        clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => this._sendPing(), 12000);
      });

      ws.addEventListener('message', (ev) => {
        let msg;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (msg.type === 'pong') {
          this._handlePong(msg);
          return;
        }
        if (msg.type === 'room_state') {
          this.emit('status', { state: 'connected', rttMs: this.lastRttMs });
        }
        this.emit(msg.type, msg);
      });

      ws.addEventListener('close', () => {
        clearInterval(this.pingTimer);
        if (!this.shouldReconnect) {
          this.emit('status', { state: 'disconnected' });
          return;
        }
        this.emit('status', { state: 'reconnecting' });
        const delay = Math.min(8000, 700 * Math.pow(1.6, this.reconnectAttempts));
        this.reconnectAttempts++;
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = setTimeout(() => this._openSocket(), delay);
      });

      ws.addEventListener('error', () => {
        // Close event will handle reconnect
      });
    }

    _sendPing() {
      this.send({ type: 'ping', clientSendTime: Date.now() });
    }

    _handlePong(msg) {
      const now = Date.now();
      const rtt = Math.max(0, now - msg.clientSendTime);
      this.lastRttMs = Math.round(rtt);
      const offset = msg.serverTime - (msg.clientSendTime + rtt / 2);

      // Prefer lowest RTT sample, or gently blend if similar
      if (rtt <= this.bestRttMs * 1.15 || this.bestRttMs === Infinity) {
        this.bestRttMs = Math.min(this.bestRttMs, rtt);
        this.clockOffsetMs = offset;
      } else {
        this.clockOffsetMs = this.clockOffsetMs * 0.8 + offset * 0.2;
      }

      this.emit('latency', { rttMs: this.lastRttMs, clockOffsetMs: Math.round(this.clockOffsetMs) });
    }

    send(obj) {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify(obj));
        return true;
      }
      return false;
    }
  }

  global.SyncClient = SyncClient;
})(window);
