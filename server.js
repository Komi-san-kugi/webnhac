'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { URL } = require('node:url');

const { WebSocketServer } = require('./lib/ws');
const { RoomManager } = require('./lib/rooms');
const { getDemoAudioBuffer } = require('./lib/audio-gen');

const PUBLIC_DIR = path.join(__dirname, 'public');
const UPLOADS_DIR = path.join(__dirname, 'uploads');
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.opus': 'audio/opus',
  '.webm': 'audio/webm',
};

const ALLOWED_AUDIO_EXTS = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac', '.opus', '.webm']);

function ensureUploadsDir(dir = UPLOADS_DIR) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, limitBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function parseRangeHeader(rangeHeader, totalSize) {
  if (!rangeHeader || !rangeHeader.startsWith('bytes=')) return null;
  const spec = rangeHeader.slice(6).split(',')[0].trim();
  const dashIdx = spec.indexOf('-');
  if (dashIdx === -1) return null;

  const startStr = spec.slice(0, dashIdx);
  const endStr = spec.slice(dashIdx + 1);

  let start;
  let end;

  if (startStr === '') {
    const suffixLen = Number(endStr);
    if (!Number.isInteger(suffixLen) || suffixLen <= 0) return null;
    start = Math.max(0, totalSize - suffixLen);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    end = endStr === '' ? totalSize - 1 : Number(endStr);
  }

  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || start >= totalSize) {
    return { invalid: true };
  }
  end = Math.min(end, totalSize - 1);
  return { start, end };
}

function sendBufferWithRange(req, res, buffer, contentType) {
  const total = buffer.length;
  const range = parseRangeHeader(req.headers.range, total);

  if (range && range.invalid) {
    res.writeHead(416, { 'Content-Range': `bytes */${total}` });
    res.end();
    return;
  }

  if (range) {
    const chunkSize = range.end - range.start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${range.start}-${range.end}/${total}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=3600',
    });
    res.end(buffer.subarray(range.start, range.end + 1));
    return;
  }

  res.writeHead(200, {
    'Accept-Ranges': 'bytes',
    'Content-Length': total,
    'Content-Type': contentType,
    'Cache-Control': 'public, max-age=3600',
  });
  res.end(buffer);
}

function sendFileWithRange(req, res, filePath, contentType, cacheControl = 'no-cache, must-revalidate') {
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    const total = stat.size;
    const range = parseRangeHeader(req.headers.range, total);

    if (range && range.invalid) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }

    if (range) {
      const chunkSize = range.end - range.start + 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${range.start}-${range.end}/${total}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize,
        'Content-Type': contentType,
        'Cache-Control': cacheControl,
      });
      fs.createReadStream(filePath, { start: range.start, end: range.end }).pipe(res);
      return;
    }

    res.writeHead(200, {
      'Accept-Ranges': 'bytes',
      'Content-Length': total,
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

function extractYouTubeId(input) {
  const raw = (input || '').trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(raw)) return raw;
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'youtu.be') {
      const seg = parsed.pathname.split('/').filter(Boolean)[0];
      if (seg && /^[A-Za-z0-9_-]{11}$/.test(seg)) return seg;
    }
    if (host.endsWith('youtube.com') || host === 'youtube-nocookie.com') {
      const v = parsed.searchParams.get('v');
      if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (['embed', 'shorts', 'live', 'v'].includes(parts[0]) && /^[A-Za-z0-9_-]{11}$/.test(parts[1] || '')) {
        return parts[1];
      }
    }
  } catch {
    return null;
  }
  return null;
}

function isYouTubeHost(hostname) {
  const host = (hostname || '').replace(/^www\./, '').toLowerCase();
  return host === 'youtu.be' || host.endsWith('youtube.com') || host === 'youtube-nocookie.com';
}

function extractYouTubePlaylistId(input) {
  const raw = (input || '').trim();
  try {
    const parsed = new URL(raw);
    if (!isYouTubeHost(parsed.hostname)) return null;
    const listId = parsed.searchParams.get('list');
    if (listId && /^[A-Za-z0-9_-]{8,128}$/.test(listId)) {
      return listId;
    }
  } catch {
    return null;
  }
  return null;
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

function parseYouTubeRssPlaylist(xml) {
  const tracks = [];
  let playlistTitle = 'YouTube Playlist';
  const feedTitleMatch = xml.match(/<feed[^>]*>[\s\S]*?<title>([\s\S]*?)<\/title>/i);
  if (feedTitleMatch) {
    playlistTitle = decodeXmlEntities(feedTitleMatch[1].trim()) || playlistTitle;
  }

  const entryRegex = /<entry>([\s\S]*?)<\/entry>/gi;
  let match;
  while ((match = entryRegex.exec(xml)) !== null) {
    const block = match[1];
    const idMatch = block.match(/<yt:videoId>([A-Za-z0-9_-]{11})<\/yt:videoId>/i);
    if (!idMatch) continue;
    const videoId = idMatch[1];
    const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/i);
    const authorMatch = block.match(/<author>\s*<name>([\s\S]*?)<\/name>/i);
    tracks.push({
      type: 'youtube',
      sourceId: videoId,
      url: `https://www.youtube.com/watch?v=${videoId}`,
      title: decodeXmlEntities(titleMatch?.[1]?.trim() || `YouTube Video (${videoId})`),
      artist: decodeXmlEntities(authorMatch?.[1]?.trim() || 'YouTube'),
      artwork: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      duration: 0,
    });
  }
  return { playlistTitle, tracks };
}

const MAX_YT_PLAYLIST_TRACKS = 300;

function parseDurationText(text) {
  if (typeof text !== 'string') return 0;
  const parts = text.trim().split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function addYtTrack(tracks, seen, vid, title, artist, duration = 0) {
  if (!/^[A-Za-z0-9_-]{11}$/.test(vid) || seen.has(vid)) return;
  seen.add(vid);
  tracks.push({
    type: 'youtube',
    sourceId: vid,
    url: `https://www.youtube.com/watch?v=${vid}`,
    title: title || `YouTube Video (${vid})`,
    artist: artist || 'YouTube',
    artwork: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
    duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
  });
}

function collectPlaylistVideos(root, tracks, seen, limit = MAX_YT_PLAYLIST_TRACKS) {
  let continuationToken = null;
  const stack = [root];
  while (stack.length > 0 && tracks.length < limit) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;

    // New YouTube ViewModel format (lockupViewModel)
    if (
      node.lockupViewModel &&
      node.lockupViewModel.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO' &&
      typeof node.lockupViewModel.contentId === 'string'
    ) {
      const lm = node.lockupViewModel;
      const vid = lm.contentId;
      const meta = lm.metadata?.lockupMetadataViewModel;
      const title = meta?.title?.content;
      const artist =
        meta?.metadata?.contentMetadataViewModel?.metadataRows?.[0]?.metadataParts?.[0]?.text?.content;
      const durText =
        lm.contentImage?.thumbnailViewModel?.overlays?.[0]?.thumbnailBottomOverlayViewModel?.badges?.[0]
          ?.thumbnailBadgeViewModel?.text;
      addYtTrack(tracks, seen, vid, title, artist, parseDurationText(durText));
      continue;
    }

    // Legacy YouTube Renderer format (playlistVideoRenderer)
    if (node.playlistVideoRenderer && typeof node.playlistVideoRenderer.videoId === 'string') {
      const r = node.playlistVideoRenderer;
      const title =
        r.title?.runs?.map((x) => x.text).join('') ||
        r.title?.simpleText;
      const artist = r.shortBylineText?.runs?.map((x) => x.text).join('');
      addYtTrack(tracks, seen, r.videoId, title, artist, Number(r.lengthSeconds));
      continue;
    }

    if (!continuationToken) {
      continuationToken =
        node.continuationItemViewModel?.continuationCommand?.innertubeCommand?.continuationCommand?.token ||
        node.continuationItemViewModel?.continuationCommand?.token ||
        node.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token ||
        null;
    }

    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) stack.push(node[i]);
    } else {
      const vals = Object.values(node);
      for (let i = vals.length - 1; i >= 0; i--) stack.push(vals[i]);
    }
  }
  return continuationToken;
}

function extractPlaylistFromHtml(html) {
  const marker = 'var ytInitialData = ';
  let idx = html.indexOf(marker);
  let start = idx !== -1 ? idx + marker.length : -1;
  if (start === -1) {
    const alt = 'window["ytInitialData"] = ';
    idx = html.indexOf(alt);
    if (idx !== -1) start = idx + alt.length;
  }
  if (start === -1) return null;

  // Balance JSON braces safely
  let depth = 0;
  let inStr = false;
  let esc = false;
  let end = -1;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
    } else {
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
  }
  if (end === -1) return null;

  let data;
  try {
    data = JSON.parse(html.slice(start, end));
  } catch {
    return null;
  }

  const playlistTitle =
    data?.metadata?.playlistMetadataRenderer?.title ||
    data?.header?.playlistHeaderRenderer?.title?.simpleText ||
    'YouTube Playlist';

  const tracks = [];
  const seen = new Set();
  const continuationToken = collectPlaylistVideos(data, tracks, seen, MAX_YT_PLAYLIST_TRACKS);
  const apiKeyMatch = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/);

  return tracks.length > 0
    ? {
        playlistTitle,
        tracks,
        seen,
        continuationToken,
        apiKey: apiKeyMatch?.[1] || null,
      }
    : null;
}

async function fetchYouTubePlaylist(listId) {
  // 1. Try HTML ytInitialData + InnerTube continuation pages (up to 300 tracks)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}`, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9,vi;q=0.8',
      },
    });
    clearTimeout(timer);
    if (res.ok) {
      const html = await res.text();
      const parsed = extractPlaylistFromHtml(html);
      if (parsed && parsed.tracks.length > 0) {
        let token = parsed.continuationToken;
        let page = 0;
        while (token && parsed.apiKey && parsed.tracks.length < MAX_YT_PLAYLIST_TRACKS && page < 3) {
          page++;
          try {
            const cCtrl = new AbortController();
            const cTimer = setTimeout(() => cCtrl.abort(), 3500);
            const cRes = await fetch(
              `https://www.youtube.com/youtubei/v1/browse?key=${encodeURIComponent(parsed.apiKey)}`,
              {
                method: 'POST',
                signal: cCtrl.signal,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  context: {
                    client: { clientName: 'WEB', clientVersion: '2.20240501.00.00' },
                  },
                  continuation: token,
                }),
              }
            );
            clearTimeout(cTimer);
            if (!cRes.ok) break;
            const cJson = await cRes.json();
            token = collectPlaylistVideos(cJson, parsed.tracks, parsed.seen, MAX_YT_PLAYLIST_TRACKS);
          } catch {
            break;
          }
        }
        return { playlistTitle: parsed.playlistTitle, tracks: parsed.tracks };
      }
    }
  } catch {
    // Fallback to RSS feed below
  }

  // 2. Fallback to YouTube Atom RSS feed
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const res = await fetch(`https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(listId)}`, {
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      const xml = await res.text();
      const parsed = parseYouTubeRssPlaylist(xml);
      if (parsed.tracks.length > 0) return parsed;
    }
  } catch {
    // Ignore
  }

  return null;
}

async function resolveTrackUrl(rawUrl) {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return null;

  const ytId = extractYouTubeId(trimmed);
  if (ytId) {
    const canonicalUrl = `https://www.youtube.com/watch?v=${ytId}`;
    let title = `YouTube Video (${ytId})`;
    let artist = 'YouTube';
    let artwork = `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`;

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);
      const resp = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`,
        { signal: controller.signal }
      );
      clearTimeout(timeout);
      if (resp.ok) {
        const meta = await resp.json();
        if (meta.title) title = meta.title;
        if (meta.author_name) artist = meta.author_name;
        if (meta.thumbnail_url) artwork = meta.thumbnail_url;
      }
    } catch {
      // Offline or blocked oEmbed: fallback metadata works fine
    }

    return {
      type: 'youtube',
      sourceId: ytId,
      url: canonicalUrl,
      title,
      artist,
      artwork,
      duration: 0,
    };
  }

  // Check if URL is a YouTube Playlist link (e.g. youtube.com/playlist?list=...)
  const listId = extractYouTubePlaylistId(trimmed);
  if (listId) {
    const pl = await fetchYouTubePlaylist(listId);
    if (pl && pl.tracks.length > 0) {
      return {
        isPlaylist: true,
        playlistTitle: pl.playlistTitle,
        tracks: pl.tracks,
      };
    }
    return {
      error: 'Không đọc được playlist YouTube này (hãy chắc chắn playlist ở chế độ Công khai hoặc Không công khai, hoặc dán từng link bài hát).',
    };
  }

  // Validate direct HTTP(S) or relative audio URL (never fall back to treating a YouTube webpage as audio!)
  try {
    const parsed = new URL(trimmed, 'http://localhost');
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (isYouTubeHost(parsed.hostname)) {
      return {
        error: 'Link YouTube này chưa có ID bài hát hoặc playlist hợp lệ. Hãy dán link bài hát (watch?v=... / youtu.be/...) hoặc link playlist (?list=...).',
      };
    }
    const baseName = decodeURIComponent(path.basename(parsed.pathname) || 'Audio Stream');
    const cleanTitle = baseName.replace(/\.[a-z0-9]{2,5}$/i, '') || 'Audio Stream';
    return {
      type: 'audio',
      sourceId: '',
      url: trimmed,
      title: cleanTitle,
      artist: parsed.hostname === 'localhost' ? 'Tệp đã tải lên' : parsed.hostname,
      artwork: '',
      duration: 0,
    };
  } catch {
    return null;
  }
}

function getLanAddresses() {
  const nets = os.networkInterfaces();
  const addresses = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        addresses.push({ interface: name, address: net.address });
      }
    }
  }
  return addresses;
}

function createAppServer({ uploadsDir = UPLOADS_DIR } = {}) {
  ensureUploadsDir(uploadsDir);

  const rooms = new RoomManager();
  const wss = new WebSocketServer();

  wss.on('connection', (conn) => {
    rooms.handleConnection(conn);
  });

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = decodeURIComponent(reqUrl.pathname);

      // Health check for Render / cloud platforms
      if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/health') {
        if (req.method === 'HEAD') {
          res.writeHead(200);
          res.end();
          return;
        }
        sendJson(res, 200, { ok: true, rooms: rooms.rooms.size, uptimeSec: Math.round(process.uptime()) });
        return;
      }

      // API: Create room
      if (req.method === 'POST' && pathname === '/api/rooms') {
        const body = await readJsonBody(req);
        const room = rooms.createRoom({
          name: body.name,
          hostName: body.hostName,
          passcode: body.passcode,
          collaborative: body.collaborative !== false,
        });
        sendJson(res, 201, {
          code: room.code,
          name: room.name,
          hostToken: room.hostToken,
          hasPasscode: Boolean(room.passcode),
          collaborative: room.playback.collaborative,
        });
        return;
      }

      // API: Get room summary
      if (req.method === 'GET' && pathname.startsWith('/api/rooms/')) {
        const code = pathname.slice('/api/rooms/'.length).trim();
        const room = rooms.getRoom(code);
        if (!room) {
          sendJson(res, 404, { error: 'Không tìm thấy phòng.' });
          return;
        }
        sendJson(res, 200, rooms.getRoomPublicSummary(room));
        return;
      }

      // API: Network info for LAN sharing
      if (req.method === 'GET' && pathname === '/api/network-info') {
        const addr = server.address();
        const port = addr && typeof addr === 'object' ? addr.port : 3000;
        sendJson(res, 200, {
          port,
          lan: getLanAddresses().map((n) => ({
            ...n,
            origin: `http://${n.address}:${port}`,
          })),
        });
        return;
      }

      // API: Resolve YouTube / Audio URL metadata
      if (req.method === 'GET' && pathname === '/api/resolve-url') {
        const target = reqUrl.searchParams.get('url') || '';
        const resolved = await resolveTrackUrl(target);
        if (!resolved || resolved.error) {
          sendJson(res, 400, { error: resolved?.error || 'Liên kết YouTube hoặc Audio không hợp lệ.' });
          return;
        }
        sendJson(res, 200, resolved);
        return;
      }

      // API: Demo audio tracks with Range support
      if (req.method === 'GET' && pathname.startsWith('/api/demo-audio/')) {
        const id = pathname.slice('/api/demo-audio/'.length);
        const buf = getDemoAudioBuffer(id);
        if (!buf) {
          sendJson(res, 404, { error: 'Demo audio not found' });
          return;
        }
        sendBufferWithRange(req, res, buf, 'audio/wav');
        return;
      }

      // API: Upload audio file
      if (req.method === 'POST' && pathname === '/api/upload') {
        const rawName = req.headers['x-file-name']
          ? decodeURIComponent(String(req.headers['x-file-name']))
          : 'track.mp3';
        const ext = path.extname(rawName).toLowerCase();
        if (!ALLOWED_AUDIO_EXTS.has(ext)) {
          sendJson(res, 400, {
            error: 'Chỉ hỗ trợ tệp âm thanh (.mp3, .wav, .ogg, .m4a, .aac, .flac, .opus, .webm).',
          });
          return;
        }

        const safeId = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`;
        const destPath = path.join(uploadsDir, safeId);
        const writeStream = fs.createWriteStream(destPath);
        let received = 0;
        let aborted = false;

        req.on('data', (chunk) => {
          if (aborted) return;
          received += chunk.length;
          if (received > MAX_UPLOAD_BYTES) {
            aborted = true;
            writeStream.destroy();
            fs.unlink(destPath, () => {});
            sendJson(res, 413, { error: 'Tệp vượt quá giới hạn 100 MB.' });
            req.destroy();
            return;
          }
          writeStream.write(chunk);
        });

        req.on('end', () => {
          if (aborted) return;
          writeStream.end(() => {
            const baseTitle = path.basename(rawName, ext).trim() || 'Nhạc tải lên';
            sendJson(res, 201, {
              type: 'audio',
              sourceId: safeId,
              url: `/uploads/${safeId}`,
              title: baseTitle.slice(0, 140),
              artist: 'Tệp nhạc tải lên',
              artwork: '',
              size: received,
            });
          });
        });

        req.on('error', () => {
          aborted = true;
          writeStream.destroy();
          fs.unlink(destPath, () => {});
        });
        return;
      }

      // Uploaded audio files
      if (req.method === 'GET' && pathname.startsWith('/uploads/')) {
        const fileName = path.basename(pathname.slice('/uploads/'.length));
        const filePath = path.join(uploadsDir, fileName);
        if (!filePath.startsWith(path.resolve(uploadsDir))) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
        const ext = path.extname(fileName).toLowerCase();
        sendFileWithRange(req, res, filePath, MIME_TYPES[ext] || 'application/octet-stream', 'public, max-age=3600');
        return;
      }

      // Static files in public/
      if (req.method === 'GET' || req.method === 'HEAD') {
        let relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        let targetPath = path.resolve(PUBLIC_DIR, relPath);

        if (!targetPath.startsWith(path.resolve(PUBLIC_DIR))) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }

        const existsAsFile = fs.existsSync(targetPath) && fs.statSync(targetPath).isFile();
        if (!existsAsFile) {
          // SPA fallback for /room/:code or unknown client routes
          if (!path.extname(relPath)) {
            targetPath = path.join(PUBLIC_DIR, 'index.html');
          } else {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not found');
            return;
          }
        }

        const ext = path.extname(targetPath).toLowerCase();
        const mime = MIME_TYPES[ext] || 'application/octet-stream';
        if (req.method === 'HEAD') {
          const stat = fs.statSync(targetPath);
          res.writeHead(200, { 'Content-Type': mime, 'Content-Length': stat.size });
          res.end();
          return;
        }
        sendFileWithRange(req, res, targetPath, mime, 'no-cache, must-revalidate');
        return;
      }

      res.writeHead(405);
      res.end('Method not allowed');
    } catch (err) {
      if (!res.headersSent) {
        if (err && err.message === 'INVALID_JSON') {
          sendJson(res, 400, { error: 'JSON không hợp lệ.' });
        } else if (err && err.message === 'PAYLOAD_TOO_LARGE') {
          sendJson(res, 413, { error: 'Dữ liệu quá lớn.' });
        } else {
          sendJson(res, 500, { error: 'Lỗi máy chủ nội bộ.' });
        }
      }
    }
  });

  server.on('clientError', (_err, socket) => {
    if (socket && !socket.destroyed) {
      socket.destroy();
    }
  });

  server.on('upgrade', (req, socket) => {
    socket.on('error', () => {
      if (!socket.destroyed) socket.destroy();
    });
    try {
      const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      if (reqUrl.pathname === '/ws') {
        wss.handleUpgrade(req, socket);
      } else {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        socket.destroy();
      }
    } catch {
      if (!socket.destroyed) socket.destroy();
    }
  });

  // Prune uploaded files older than 12 hours to keep ephemeral cloud disk tidy
  const uploadPruneTimer = setInterval(() => {
    const cutoff = Date.now() - 12 * 60 * 60 * 1000;
    fs.readdir(uploadsDir, (err, files) => {
      if (err) return;
      for (const file of files) {
        if (file === '.gitkeep') continue;
        const full = path.join(uploadsDir, file);
        fs.stat(full, (sErr, stat) => {
          if (!sErr && stat.isFile() && stat.mtimeMs < cutoff) {
            fs.unlink(full, () => {});
          }
        });
      }
    });
  }, 60 * 60 * 1000);
  uploadPruneTimer.unref();

  const origClose = server.close.bind(server);
  server.close = (cb) => {
    clearInterval(uploadPruneTimer);
    rooms.close();
    wss.closeAll();
    return origClose(cb);
  };

  return { server, rooms, wss };
}

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 3000;
  const HOST = process.env.HOST || '0.0.0.0';
  const { server } = createAppServer();

  server.listen(PORT, HOST, () => {
    console.log(`\n  SyncTune Room đã khởi động!`);
    console.log(`  - Trên máy này:  http://localhost:${PORT}`);
    for (const net of getLanAddresses()) {
      console.log(`  - Mạng LAN (${net.interface}): http://${net.address}:${PORT}`);
    }
    console.log('');
  });
}

module.exports = {
  createAppServer,
  extractYouTubeId,
  extractYouTubePlaylistId,
  parseYouTubeRssPlaylist,
  extractPlaylistFromHtml,
  resolveTrackUrl,
};
