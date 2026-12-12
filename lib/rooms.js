'use strict';

const crypto = require('node:crypto');
const { DEMO_TRACKS } = require('./audio-gen');

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_IDLE_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours after empty

function generateRoomCode() {
  let code = '';
  const bytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i++) {
    code += CODE_CHARS[bytes[i] % CODE_CHARS.length];
  }
  return code;
}

function createId(prefix = 'id') {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

function buildStarterPlaylist() {
  return [
    {
      id: createId('trk'),
      type: 'audio',
      sourceId: 'demo-midnight-pad',
      url: '/api/demo-audio/demo-midnight-pad',
      title: DEMO_TRACKS['demo-midnight-pad'].title,
      artist: DEMO_TRACKS['demo-midnight-pad'].artist,
      duration: DEMO_TRACKS['demo-midnight-pad'].duration,
      artwork: '',
      addedBy: 'Hệ thống',
    },
    {
      id: createId('trk'),
      type: 'audio',
      sourceId: 'demo-rainy-lofi',
      url: '/api/demo-audio/demo-rainy-lofi',
      title: DEMO_TRACKS['demo-rainy-lofi'].title,
      artist: DEMO_TRACKS['demo-rainy-lofi'].artist,
      duration: DEMO_TRACKS['demo-rainy-lofi'].duration,
      artwork: '',
      addedBy: 'Hệ thống',
    },
  ];
}

class RoomManager {
  constructor() {
    this.rooms = new Map();
    this.connToMember = new Map(); // WebSocketConnection -> { roomCode, memberId }

    this._cleanupTimer = setInterval(() => {
      const now = Date.now();
      for (const [code, room] of this.rooms.entries()) {
        if (room.members.size === 0 && now - room.lastActiveAt > ROOM_IDLE_TTL_MS) {
          this.rooms.delete(code);
        }
      }
    }, 60 * 1000);
    this._cleanupTimer.unref();
  }

  createRoom({ name, hostName, passcode = '', collaborative = true } = {}) {
    let code = generateRoomCode();
    while (this.rooms.has(code)) {
      code = generateRoomCode();
    }

    const hostToken = crypto.randomBytes(16).toString('hex');
    const playlist = buildStarterPlaylist();
    const now = Date.now();

    const room = {
      code,
      name: (name || '').trim().slice(0, 60) || `Phòng nghe nhạc #${code}`,
      hostName: (hostName || '').trim().slice(0, 32) || 'Chủ phòng',
      hostToken,
      passcode: (passcode || '').trim().slice(0, 32),
      createdAt: now,
      lastActiveAt: now,
      playlist,
      chat: [],
      members: new Map(), // memberId -> { id, name, isHost, joinedAt, conn }
      playback: {
        currentTrackId: playlist[0]?.id || null,
        isPlaying: false,
        basePosition: 0,
        updatedAt: now,
        playbackRate: 1,
        repeatMode: 'all', // 'off' | 'all' | 'one'
        shuffle: false,
        collaborative: Boolean(collaborative),
      },
    };

    this.rooms.set(code, room);
    return room;
  }

  getRoom(code) {
    if (!code) return null;
    return this.rooms.get(String(code).trim().toUpperCase()) || null;
  }

  getRoomPublicSummary(room) {
    return {
      code: room.code,
      name: room.name,
      hasPasscode: Boolean(room.passcode),
      memberCount: room.members.size,
      trackCount: room.playlist.length,
      collaborative: room.playback.collaborative,
      createdAt: room.createdAt,
    };
  }

  getExpectedPosition(room, atTime = Date.now()) {
    const p = room.playback;
    if (!p.isPlaying) return Math.max(0, p.basePosition);
    const elapsedSec = Math.max(0, (atTime - p.updatedAt) / 1000);
    return Math.max(0, p.basePosition + elapsedSec * p.playbackRate);
  }

  serializeMembers(room) {
    const list = [];
    for (const m of room.members.values()) {
      list.push({
        id: m.id,
        name: m.name,
        isHost: m.isHost,
        joinedAt: m.joinedAt,
      });
    }
    return list;
  }

  serializeRoomState(room, selfMember = null) {
    return {
      code: room.code,
      name: room.name,
      hasPasscode: Boolean(room.passcode),
      playlist: room.playlist,
      playback: { ...room.playback, serverTime: Date.now() },
      members: this.serializeMembers(room),
      chat: room.chat.slice(-60),
      self: selfMember
        ? { id: selfMember.id, name: selfMember.name, isHost: selfMember.isHost }
        : null,
    };
  }

  broadcast(room, message, excludeConn = null) {
    const payload = JSON.stringify(message);
    for (const member of room.members.values()) {
      if (member.conn && member.conn !== excludeConn && !member.conn.closed) {
        member.conn.send(payload);
      }
    }
  }

  canControl(room, member) {
    return Boolean(member && (member.isHost || room.playback.collaborative));
  }

  handleConnection(conn) {
    conn.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8'));
      } catch {
        conn.sendJson({ type: 'error', code: 'BAD_JSON', message: 'Dữ liệu không hợp lệ.' });
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;
      this.handleMessage(conn, msg);
    });

    conn.on('close', () => {
      this.handleDisconnect(conn);
    });

    conn.on('error', () => {
      this.handleDisconnect(conn);
    });
  }

  handleDisconnect(conn) {
    const ref = this.connToMember.get(conn);
    if (!ref) return;
    this.connToMember.delete(conn);

    const room = this.rooms.get(ref.roomCode);
    if (!room) return;
    const member = room.members.get(ref.memberId);
    if (!member) return;

    room.members.delete(ref.memberId);
    room.lastActiveAt = Date.now();

    // If host left and others remain, keep hostToken valid for reconnect,
    // and optionally broadcast updated member list
    this.broadcast(room, {
      type: 'members_update',
      members: this.serializeMembers(room),
      leftMember: { id: member.id, name: member.name },
    });
  }

  handleMessage(conn, msg) {
    if (msg.type === 'ping') {
      conn.sendJson({
        type: 'pong',
        clientSendTime: msg.clientSendTime,
        serverTime: Date.now(),
      });
      return;
    }

    if (msg.type === 'join') {
      this._onJoin(conn, msg);
      return;
    }

    const ref = this.connToMember.get(conn);
    if (!ref) {
      conn.sendJson({ type: 'error', code: 'NOT_JOINED', message: 'Bạn chưa tham gia phòng.' });
      return;
    }

    const room = this.rooms.get(ref.roomCode);
    if (!room) {
      conn.sendJson({ type: 'error', code: 'ROOM_NOT_FOUND', message: 'Phòng không tồn tại.' });
      return;
    }

    const member = room.members.get(ref.memberId);
    if (!member) return;

    room.lastActiveAt = Date.now();

    switch (msg.type) {
      case 'request_sync':
        conn.sendJson({
          type: 'sync_state',
          playback: { ...room.playback, serverTime: Date.now() },
        });
        break;
      case 'playback':
        this._onPlayback(room, member, msg);
        break;
      case 'track_select':
        this._onTrackSelect(room, member, msg);
        break;
      case 'track_next':
        if (this.canControl(room, member)) this._advanceTrack(room, 1, true);
        else this._denyControl(conn);
        break;
      case 'track_prev':
        if (this.canControl(room, member)) this._advanceTrack(room, -1, true);
        else this._denyControl(conn);
        break;
      case 'track_ended':
        this._onTrackEnded(room, msg);
        break;
      case 'playlist_add':
        this._onPlaylistAdd(room, member, msg);
        break;
      case 'playlist_remove':
        this._onPlaylistRemove(room, member, msg);
        break;
      case 'playlist_move':
        this._onPlaylistMove(room, member, msg);
        break;
      case 'playlist_clear':
        this._onPlaylistClear(room, member);
        break;
      case 'mode_update':
        this._onModeUpdate(room, member, msg);
        break;
      case 'chat':
        this._onChat(room, member, msg);
        break;
      case 'reaction':
        this._onReaction(room, member, msg);
        break;
      case 'rename':
        this._onRename(room, member, msg);
        break;
      default:
        break;
    }
  }

  _denyControl(conn) {
    conn.sendJson({
      type: 'error',
      code: 'HOST_ONLY',
      message: 'Phòng đang ở chế độ chỉ chủ phòng được điều khiển.',
    });
  }

  _onJoin(conn, msg) {
    const room = this.getRoom(msg.roomCode);
    if (!room) {
      conn.sendJson({
        type: 'error',
        code: 'ROOM_NOT_FOUND',
        message: 'Không tìm thấy phòng với mã này.',
      });
      return;
    }

    if (room.passcode && msg.passcode !== room.passcode && msg.hostToken !== room.hostToken) {
      conn.sendJson({
        type: 'error',
        code: 'INVALID_PASSCODE',
        message: 'Mật khẩu phòng không đúng.',
      });
      return;
    }

    // Disconnect previous membership on same connection if any
    if (this.connToMember.has(conn)) {
      this.handleDisconnect(conn);
    }

    const isHost = Boolean(msg.hostToken && msg.hostToken === room.hostToken);
    const cleanName = (msg.name || '').trim().slice(0, 32) || (isHost ? room.hostName : `Bạn nghe #${room.members.size + 1}`);
    const memberId = createId('mem');

    const member = {
      id: memberId,
      name: cleanName,
      isHost,
      joinedAt: Date.now(),
      conn,
    };

    room.members.set(memberId, member);
    room.lastActiveAt = Date.now();
    this.connToMember.set(conn, { roomCode: room.code, memberId });

    conn.sendJson({
      type: 'room_state',
      room: this.serializeRoomState(room, member),
    });

    this.broadcast(
      room,
      {
        type: 'members_update',
        members: this.serializeMembers(room),
        joinedMember: { id: member.id, name: member.name, isHost: member.isHost },
      },
      conn
    );
  }

  _onPlayback(room, member, msg) {
    if (!this.canControl(room, member)) {
      this._denyControl(member.conn);
      return;
    }

    const now = Date.now();
    const currentExpected = this.getExpectedPosition(room, now);
    const hasPos = typeof msg.position === 'number' && Number.isFinite(msg.position) && msg.position >= 0;

    switch (msg.action) {
      case 'play':
        room.playback.basePosition = hasPos ? msg.position : currentExpected;
        room.playback.isPlaying = true;
        room.playback.updatedAt = now;
        break;
      case 'pause':
        room.playback.basePosition = hasPos ? msg.position : currentExpected;
        room.playback.isPlaying = false;
        room.playback.updatedAt = now;
        break;
      case 'seek':
        room.playback.basePosition = hasPos ? msg.position : currentExpected;
        room.playback.updatedAt = now;
        break;
      case 'rate': {
        const rate = Number(msg.playbackRate);
        if ([0.5, 0.75, 1, 1.25, 1.5, 2].includes(rate)) {
          room.playback.basePosition = currentExpected;
          room.playback.playbackRate = rate;
          room.playback.updatedAt = now;
        }
        break;
      }
      default:
        return;
    }

    this.broadcast(room, {
      type: 'sync_state',
      actor: member.name,
      action: msg.action,
      playback: { ...room.playback, serverTime: now },
    });
  }

  _onTrackSelect(room, member, msg) {
    if (!this.canControl(room, member)) {
      this._denyControl(member.conn);
      return;
    }

    const exists = room.playlist.some((t) => t.id === msg.trackId);
    if (!exists) return;

    const now = Date.now();
    room.playback.currentTrackId = msg.trackId;
    room.playback.basePosition = 0;
    room.playback.isPlaying = msg.autoplay !== undefined ? Boolean(msg.autoplay) : true;
    room.playback.updatedAt = now;

    this.broadcast(room, {
      type: 'sync_state',
      actor: member.name,
      action: 'track_select',
      playback: { ...room.playback, serverTime: now },
    });
  }

  _onTrackEnded(room, msg) {
    if (!msg.trackId || room.playback.currentTrackId !== msg.trackId) return;
    // Prevent duplicate track_ended triggers within 1.5s
    const now = Date.now();
    if (room._lastEndedAt && now - room._lastEndedAt < 1500 && room._lastEndedTrackId === msg.trackId) {
      return;
    }
    room._lastEndedAt = now;
    room._lastEndedTrackId = msg.trackId;

    if (room.playback.repeatMode === 'one') {
      room.playback.basePosition = 0;
      room.playback.isPlaying = true;
      room.playback.updatedAt = now;
      this.broadcast(room, {
        type: 'sync_state',
        action: 'repeat_one',
        playback: { ...room.playback, serverTime: now },
      });
      return;
    }

    this._advanceTrack(room, 1, false);
  }

  _advanceTrack(room, step, manual = false) {
    const list = room.playlist;
    const now = Date.now();
    if (list.length === 0) {
      room.playback.currentTrackId = null;
      room.playback.isPlaying = false;
      room.playback.basePosition = 0;
      room.playback.updatedAt = now;
      this.broadcast(room, {
        type: 'sync_state',
        action: 'empty',
        playback: { ...room.playback, serverTime: now },
      });
      return;
    }

    const curIdx = list.findIndex((t) => t.id === room.playback.currentTrackId);
    let nextIdx;

    if (room.playback.shuffle && list.length > 1) {
      do {
        nextIdx = Math.floor(Math.random() * list.length);
      } while (nextIdx === curIdx);
    } else {
      nextIdx = (curIdx === -1 ? 0 : curIdx + step);
      if (nextIdx >= list.length) {
        if (room.playback.repeatMode === 'all' || manual) {
          nextIdx = 0;
        } else {
          room.playback.isPlaying = false;
          room.playback.basePosition = 0;
          room.playback.updatedAt = now;
          this.broadcast(room, {
            type: 'sync_state',
            action: 'playlist_end',
            playback: { ...room.playback, serverTime: now },
          });
          return;
        }
      } else if (nextIdx < 0) {
        nextIdx = list.length - 1;
      }
    }

    room.playback.currentTrackId = list[nextIdx].id;
    room.playback.basePosition = 0;
    room.playback.isPlaying = true;
    room.playback.updatedAt = now;

    this.broadcast(room, {
      type: 'sync_state',
      action: step >= 0 ? 'track_next' : 'track_prev',
      playback: { ...room.playback, serverTime: now },
    });
  }

  _sanitizeTrack(raw, addedBy) {
    if (!raw || typeof raw !== 'object') return null;
    const type = raw.type === 'youtube' ? 'youtube' : 'audio';
    const url = typeof raw.url === 'string' ? raw.url.trim().slice(0, 1000) : '';
    const sourceId = typeof raw.sourceId === 'string' ? raw.sourceId.trim().slice(0, 128) : '';
    if (!url && !sourceId) return null;

    return {
      id: createId('trk'),
      type,
      sourceId,
      url,
      title: (typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : 'Bài hát chưa đặt tên').slice(0, 160),
      artist: (typeof raw.artist === 'string' && raw.artist.trim() ? raw.artist.trim() : (type === 'youtube' ? 'YouTube' : 'Audio')).slice(0, 100),
      duration: typeof raw.duration === 'number' && Number.isFinite(raw.duration) && raw.duration > 0 ? raw.duration : 0,
      artwork: typeof raw.artwork === 'string' ? raw.artwork.trim().slice(0, 500) : '',
      addedBy: addedBy || 'Thành viên',
    };
  }

  _onPlaylistAdd(room, member, msg) {
    if (!this.canControl(room, member)) {
      this._denyControl(member.conn);
      return;
    }

    const items = Array.isArray(msg.tracks) ? msg.tracks : msg.track ? [msg.track] : [];
    const added = [];
    for (const item of items.slice(0, 300)) {
      const track = this._sanitizeTrack(item, member.name);
      if (track) {
        if (msg.playNext && room.playback.currentTrackId) {
          const curIdx = room.playlist.findIndex((t) => t.id === room.playback.currentTrackId);
          room.playlist.splice(curIdx + 1, 0, track);
        } else {
          room.playlist.push(track);
        }
        added.push(track);
      }
    }

    if (added.length === 0) return;

    let syncChanged = false;
    const now = Date.now();
    if (!room.playback.currentTrackId || msg.playImmediately) {
      room.playback.currentTrackId = added[0].id;
      room.playback.basePosition = 0;
      room.playback.isPlaying = Boolean(msg.playImmediately);
      room.playback.updatedAt = now;
      syncChanged = true;
    }

    this.broadcast(room, {
      type: 'playlist_update',
      playlist: room.playlist,
      actor: member.name,
      addedCount: added.length,
    });

    if (syncChanged) {
      this.broadcast(room, {
        type: 'sync_state',
        action: 'track_select',
        playback: { ...room.playback, serverTime: now },
      });
    }
  }

  _onPlaylistRemove(room, member, msg) {
    if (!this.canControl(room, member)) {
      this._denyControl(member.conn);
      return;
    }
    const idx = room.playlist.findIndex((t) => t.id === msg.trackId);
    if (idx === -1) return;

    const wasCurrent = room.playback.currentTrackId === msg.trackId;
    room.playlist.splice(idx, 1);

    this.broadcast(room, {
      type: 'playlist_update',
      playlist: room.playlist,
      actor: member.name,
    });

    if (wasCurrent) {
      const now = Date.now();
      const next = room.playlist[idx] || room.playlist[idx - 1] || null;
      room.playback.currentTrackId = next ? next.id : null;
      room.playback.basePosition = 0;
      if (!next) room.playback.isPlaying = false;
      room.playback.updatedAt = now;
      this.broadcast(room, {
        type: 'sync_state',
        action: 'track_select',
        playback: { ...room.playback, serverTime: now },
      });
    }
  }

  _onPlaylistMove(room, member, msg) {
    if (!this.canControl(room, member)) {
      this._denyControl(member.conn);
      return;
    }
    const fromIdx = room.playlist.findIndex((t) => t.id === msg.trackId);
    if (fromIdx === -1) return;

    let toIdx = fromIdx;
    if (msg.direction === 'up') toIdx = Math.max(0, fromIdx - 1);
    else if (msg.direction === 'down') toIdx = Math.min(room.playlist.length - 1, fromIdx + 1);
    else if (typeof msg.toIndex === 'number') {
      toIdx = Math.max(0, Math.min(room.playlist.length - 1, Math.floor(msg.toIndex)));
    }
    if (fromIdx === toIdx) return;

    const [item] = room.playlist.splice(fromIdx, 1);
    room.playlist.splice(toIdx, 0, item);

    this.broadcast(room, {
      type: 'playlist_update',
      playlist: room.playlist,
      actor: member.name,
    });
  }

  _onPlaylistClear(room, member) {
    if (!this.canControl(room, member)) {
      this._denyControl(member.conn);
      return;
    }
    room.playlist = [];
    const now = Date.now();
    room.playback.currentTrackId = null;
    room.playback.isPlaying = false;
    room.playback.basePosition = 0;
    room.playback.updatedAt = now;

    this.broadcast(room, {
      type: 'playlist_update',
      playlist: room.playlist,
      actor: member.name,
    });
    this.broadcast(room, {
      type: 'sync_state',
      action: 'empty',
      playback: { ...room.playback, serverTime: now },
    });
  }

  _onModeUpdate(room, member, msg) {
    if (typeof msg.collaborative === 'boolean') {
      if (!member.isHost) {
        member.conn.sendJson({
          type: 'error',
          code: 'HOST_ONLY',
          message: 'Chỉ chủ phòng mới có thể đổi quyền điều khiển.',
        });
        return;
      }
      room.playback.collaborative = msg.collaborative;
    }

    if (!this.canControl(room, member) && msg.collaborative === undefined) {
      this._denyControl(member.conn);
      return;
    }

    if (['off', 'all', 'one'].includes(msg.repeatMode)) {
      room.playback.repeatMode = msg.repeatMode;
    }
    if (typeof msg.shuffle === 'boolean') {
      room.playback.shuffle = msg.shuffle;
    }

    const now = Date.now();
    this.broadcast(room, {
      type: 'sync_state',
      action: 'mode_update',
      actor: member.name,
      playback: { ...room.playback, serverTime: now },
    });
  }

  _onChat(room, member, msg) {
    const text = typeof msg.text === 'string' ? msg.text.trim().slice(0, 400) : '';
    if (!text) return;
    const entry = {
      id: createId('msg'),
      memberId: member.id,
      sender: member.name,
      isHost: member.isHost,
      text,
      ts: Date.now(),
    };
    room.chat.push(entry);
    if (room.chat.length > 80) {
      room.chat = room.chat.slice(-80);
    }
    this.broadcast(room, { type: 'chat_message', message: entry });
  }

  _onReaction(room, member, msg) {
    const allowed = ['❤️', '🔥', '🎵', '👏', '😂', '😢', '✨', '🎧'];
    const emoji = allowed.includes(msg.emoji) ? msg.emoji : '🎵';
    this.broadcast(room, {
      type: 'reaction',
      emoji,
      sender: member.name,
    });
  }

  _onRename(room, member, msg) {
    const nextName = typeof msg.name === 'string' ? msg.name.trim().slice(0, 32) : '';
    if (!nextName) return;
    member.name = nextName;
    this.broadcast(room, {
      type: 'members_update',
      members: this.serializeMembers(room),
    });
  }

  close() {
    clearInterval(this._cleanupTimer);
  }
}

module.exports = { RoomManager };
