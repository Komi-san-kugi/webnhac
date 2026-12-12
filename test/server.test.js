'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createAppServer,
  extractYouTubeId,
  extractYouTubePlaylistId,
  parseYouTubeRssPlaylist,
  extractPlaylistFromHtml,
} = require('../server');
const { WebSocketConnection } = require('../lib/ws');
const { EventEmitter } = require('node:events');

function waitForMessage(ws, predicate, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.removeEventListener('message', onMsg);
      reject(new Error('Timed out waiting for WebSocket message'));
    }, timeoutMs);

    function onMsg(ev) {
      const msg = JSON.parse(ev.data);
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.removeEventListener('message', onMsg);
        resolve(msg);
      }
    }

    ws.addEventListener('message', onMsg);
  });
}

function openWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.addEventListener('open', () => resolve(ws), { once: true });
    ws.addEventListener('error', (err) => reject(err), { once: true });
  });
}

describe('SyncTune Server & Two-Device Sync', () => {
  let app;
  let baseUrl;
  let wsUrl;
  let tempUploadsDir;

  before(async () => {
    tempUploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synctune-test-'));
    app = createAppServer({ uploadsDir: tempUploadsDir });
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const { port } = app.server.address();
    baseUrl = `http://127.0.0.1:${port}`;
    wsUrl = `ws://127.0.0.1:${port}/ws`;
  });

  after(async () => {
    await new Promise((resolve) => app.server.close(resolve));
    fs.rmSync(tempUploadsDir, { recursive: true, force: true });
  });

  it('extracts YouTube video IDs and playlist IDs, parses playlist feeds, and rejects invalid YouTube URLs', async () => {
    assert.equal(extractYouTubeId('https://www.youtube.com/watch?v=jfKfPfyJRdk'), 'jfKfPfyJRdk');
    assert.equal(extractYouTubeId('https://youtu.be/4xDzrJKXOOY?t=30'), '4xDzrJKXOOY');
    assert.equal(extractYouTubeId('https://music.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
    assert.equal(extractYouTubeId('https://www.youtube.com/shorts/abcdefghijk'), 'abcdefghijk');
    assert.equal(extractYouTubeId('not-a-url'), null);

    assert.equal(
      extractYouTubePlaylistId('https://www.youtube.com/playlist?list=PL1234567890abcdef'),
      'PL1234567890abcdef'
    );
    assert.equal(
      extractYouTubePlaylistId('https://music.youtube.com/playlist?list=OLAK5uy_abc12345'),
      'OLAK5uy_abc12345'
    );

    const rss = parseYouTubeRssPlaylist(`
      <feed><title>Chill Mix &amp; Vibes</title>
        <entry>
          <yt:videoId>jfKfPfyJRdk</yt:videoId>
          <title>Lofi Beats</title>
          <author><name>Lofi Girl</name></author>
        </entry>
      </feed>
    `);
    assert.equal(rss.playlistTitle, 'Chill Mix & Vibes');
    assert.equal(rss.tracks.length, 1);
    assert.equal(rss.tracks[0].sourceId, 'jfKfPfyJRdk');

    const htmlPl = extractPlaylistFromHtml(
      '<script>var ytInitialData = {"metadata":{"playlistMetadataRenderer":{"title":"My List"}},"contents":{"a":[{"playlistVideoRenderer":{"videoId":"4xDzrJKXOOY","title":{"runs":[{"text":"Synthwave"}]},"shortBylineText":{"runs":[{"text":"Channel"}]},"lengthSeconds":"180"}},{"lockupViewModel":{"contentId":"DUT5rEU6pqM","contentType":"LOCKUP_CONTENT_TYPE_VIDEO","contentImage":{"thumbnailViewModel":{"overlays":[{"thumbnailBottomOverlayViewModel":{"badges":[{"thumbnailBadgeViewModel":{"text":"3:39"}}]}}]}},"metadata":{"lockupMetadataViewModel":{"title":{"content":"Modern Item"},"metadata":{"contentMetadataViewModel":{"metadataRows":[{"metadataParts":[{"text":{"content":"Artist A"}}]}]}}}}}}]}}; </script>'
    );
    assert.equal(htmlPl.playlistTitle, 'My List');
    assert.equal(htmlPl.tracks.length, 2);
    assert.equal(htmlPl.tracks[0].sourceId, '4xDzrJKXOOY');
    assert.equal(htmlPl.tracks[0].duration, 180);
    assert.equal(htmlPl.tracks[1].sourceId, 'DUT5rEU6pqM');
    assert.equal(htmlPl.tracks[1].title, 'Modern Item');
    assert.equal(htmlPl.tracks[1].artist, 'Artist A');
    assert.equal(htmlPl.tracks[1].duration, 219);

    const badYtRes = await fetch(
      `${baseUrl}/api/resolve-url?url=${encodeURIComponent('https://www.youtube.com/')}`
    );
    assert.equal(badYtRes.status, 400);
  });

  it('creates rooms, checks health, serves SPA fallback, and supports HTTP Range requests on demo audio', async () => {
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);

    const createRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Phòng Test', hostName: 'An', passcode: '1234' }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.match(created.code, /^[A-Z0-9]{6}$/);
    assert.equal(created.hasPasscode, true);

    const summaryRes = await fetch(`${baseUrl}/api/rooms/${created.code}`);
    assert.equal(summaryRes.status, 200);
    const summary = await summaryRes.json();
    assert.equal(summary.name, 'Phòng Test');

    const spaRes = await fetch(`${baseUrl}/room/${created.code}`);
    assert.equal(spaRes.status, 200);
    const html = await spaRes.text();
    assert.match(html, /SyncTune/);

    const rangeRes = await fetch(`${baseUrl}/api/demo-audio/demo-midnight-pad`, {
      headers: { Range: 'bytes=0-1023' },
    });
    assert.equal(rangeRes.status, 206);
    assert.match(rangeRes.headers.get('content-range'), /^bytes 0-1023\//);
    const chunk = await rangeRes.arrayBuffer();
    assert.equal(chunk.byteLength, 1024);
  });

  it('uploads an audio file and streams it with Range support', async () => {
    const fakeWav = Buffer.alloc(4096, 0x2a);
    const uploadRes = await fetch(`${baseUrl}/api/upload`, {
      method: 'POST',
      headers: {
        'X-File-Name': encodeURIComponent('nhac-chill.mp3'),
        'Content-Type': 'audio/mpeg',
      },
      body: fakeWav,
    });
    assert.equal(uploadRes.status, 201);
    const track = await uploadRes.json();
    assert.equal(track.type, 'audio');
    assert.equal(track.title, 'nhac-chill');
    assert.ok(track.url.startsWith('/uploads/'));

    const streamRes = await fetch(`${baseUrl}${track.url}`, {
      headers: { Range: 'bytes=100-199' },
    });
    assert.equal(streamRes.status, 206);
    assert.equal(streamRes.headers.get('content-range'), 'bytes 100-199/4096');
  });

  it('synchronizes playlist, playback, permissions, and chat across 2 clients in a room', async () => {
    const createRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Phòng 2 Máy', hostName: 'Host', passcode: '9999', collaborative: true }),
    });
    const room = await createRes.json();

    const wsHost = await openWs(wsUrl);
    const wsGuest = await openWs(wsUrl);

    try {
      // Host joins with hostToken
      const hostStateP = waitForMessage(wsHost, (m) => m.type === 'room_state');
      wsHost.send(JSON.stringify({
        type: 'join',
        roomCode: room.code,
        name: 'Host',
        hostToken: room.hostToken,
      }));
      const hostState = await hostStateP;
      assert.equal(hostState.room.self.isHost, true);

      // Guest tries wrong passcode first
      const errP = waitForMessage(wsGuest, (m) => m.type === 'error');
      wsGuest.send(JSON.stringify({
        type: 'join',
        roomCode: room.code,
        name: 'Guest',
        passcode: '0000',
      }));
      const errMsg = await errP;
      assert.equal(errMsg.code, 'INVALID_PASSCODE');

      // Guest joins with correct passcode
      const guestStateP = waitForMessage(wsGuest, (m) => m.type === 'room_state');
      wsGuest.send(JSON.stringify({
        type: 'join',
        roomCode: room.code,
        name: 'Guest',
        passcode: '9999',
      }));
      const guestState = await guestStateP;
      assert.equal(guestState.room.self.isHost, false);
      assert.equal(guestState.room.members.length, 2);

      // Ping / Pong clock sync
      const pongP = waitForMessage(wsGuest, (m) => m.type === 'pong');
      wsGuest.send(JSON.stringify({ type: 'ping', clientSendTime: 123456 }));
      const pong = await pongP;
      assert.equal(pong.clientSendTime, 123456);
      assert.equal(typeof pong.serverTime, 'number');

      // Host adds a YouTube track -> Guest receives playlist_update
      const guestPlP = waitForMessage(wsGuest, (m) => m.type === 'playlist_update');
      wsHost.send(JSON.stringify({
        type: 'playlist_add',
        track: {
          type: 'youtube',
          sourceId: 'jfKfPfyJRdk',
          url: 'https://www.youtube.com/watch?v=jfKfPfyJRdk',
          title: 'Lofi Study',
          artist: 'Lofi Girl',
        },
      }));
      const guestPl = await guestPlP;
      const addedTrack = guestPl.playlist.find((t) => t.sourceId === 'jfKfPfyJRdk');
      assert.ok(addedTrack);

      // Host selects & plays track -> Guest receives sync_state
      const guestPlayP = waitForMessage(
        wsGuest,
        (m) => m.type === 'sync_state' && m.playback.currentTrackId === addedTrack.id
      );
      wsHost.send(JSON.stringify({ type: 'track_select', trackId: addedTrack.id, autoplay: true }));
      const guestPlay = await guestPlayP;
      assert.equal(guestPlay.playback.isPlaying, true);

      // Host disables collaborative mode -> Guest cannot seek
      const modeP = waitForMessage(wsGuest, (m) => m.type === 'sync_state' && m.playback.collaborative === false);
      wsHost.send(JSON.stringify({ type: 'mode_update', collaborative: false }));
      await modeP;

      const deniedP = waitForMessage(wsGuest, (m) => m.type === 'error' && m.code === 'HOST_ONLY');
      wsGuest.send(JSON.stringify({ type: 'playback', action: 'seek', position: 42 }));
      await deniedP;

      // Host re-enables collaborative mode -> Guest can seek & Host sees sync_state
      const modeOnP = waitForMessage(wsGuest, (m) => m.type === 'sync_state' && m.playback.collaborative === true);
      wsHost.send(JSON.stringify({ type: 'mode_update', collaborative: true }));
      await modeOnP;

      const hostSeekP = waitForMessage(
        wsHost,
        (m) => m.type === 'sync_state' && m.action === 'seek' && m.playback.basePosition === 55
      );
      wsGuest.send(JSON.stringify({ type: 'playback', action: 'seek', position: 55 }));
      const hostSeek = await hostSeekP;
      assert.equal(hostSeek.playback.basePosition, 55);

      // Chat sync
      const hostChatP = waitForMessage(wsHost, (m) => m.type === 'chat_message');
      wsGuest.send(JSON.stringify({ type: 'chat', text: 'Nghe chung chill quá!' }));
      const hostChat = await hostChatP;
      assert.equal(hostChat.message.text, 'Nghe chung chill quá!');
      assert.equal(hostChat.message.sender, 'Guest');
    } finally {
      wsHost.close();
      wsGuest.close();
    }
  });

  it('handles abrupt socket EPIPE errors without crashing the server', () => {
    const fakeSocket = new EventEmitter();
    fakeSocket.destroyed = false;
    fakeSocket.writable = true;
    fakeSocket.setNoDelay = () => {};
    fakeSocket.write = () => {
      throw Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    };
    fakeSocket.end = () => {};
    fakeSocket.destroy = () => {
      fakeSocket.destroyed = true;
    };

    const conn = new WebSocketConnection(fakeSocket);
    // Should not throw Unhandled 'error' event even with no external error listener
    fakeSocket.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    assert.equal(conn.closed, true);
  });
});
