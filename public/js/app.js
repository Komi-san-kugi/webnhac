'use strict';

(function () {
  const STORAGE_NAME_KEY = 'synctune_nickname';
  const STORAGE_HOST_TOKENS = 'synctune_host_tokens';

  const PRESET_TRACKS = [
    {
      type: 'youtube',
      sourceId: 'jfKfPfyJRdk',
      url: 'https://www.youtube.com/watch?v=jfKfPfyJRdk',
      title: 'lofi hip hop radio 📚 beats to relax/study to',
      artist: 'Lofi Girl (YouTube Live)',
      artwork: 'https://i.ytimg.com/vi/jfKfPfyJRdk/hqdefault.jpg',
    },
    {
      type: 'youtube',
      sourceId: '4xDzrJKXOOY',
      url: 'https://www.youtube.com/watch?v=4xDzrJKXOOY',
      title: 'synthwave radio 🌌 chill synth / retro beats',
      artist: 'Lofi Girl Synthwave',
      artwork: 'https://i.ytimg.com/vi/4xDzrJKXOOY/hqdefault.jpg',
    },
    {
      type: 'audio',
      sourceId: 'demo-midnight-pad',
      url: '/api/demo-audio/demo-midnight-pad',
      title: 'Midnight Warmth (Audio Phát Nền)',
      artist: 'SyncTune Studio',
      artwork: '',
      duration: 24,
    },
    {
      type: 'audio',
      sourceId: 'demo-rainy-lofi',
      url: '/api/demo-audio/demo-rainy-lofi',
      title: 'Rainy Window Chords (Audio Phát Nền)',
      artist: 'SyncTune Studio',
      artwork: '',
      duration: 24,
    },
  ];

  // State
  let roomState = null;
  let activeTab = 'playlist';
  let viewMode = 'video'; // 'audio' | 'video' (defaults to visible YT video so mobile browsers keep background play hooks)
  let seeking = false;
  let pendingJoinCode = null;
  let lastKnownDuration = 0;

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  const els = {
    ambientBg: $('ambient-bg'),
    toastContainer: $('toast-container'),
    landingView: $('landing-view'),
    roomView: $('room-view'),
    createForm: $('create-room-form'),
    createRoomName: $('create-room-name'),
    createHostName: $('create-host-name'),
    createPasscode: $('create-passcode'),
    createCollab: $('create-collab'),
    joinForm: $('join-room-form'),
    joinCodeInput: $('join-room-code'),

    joinModal: $('join-modal'),
    joinModalTitle: $('join-modal-title'),
    joinModalSubtitle: $('join-modal-subtitle'),
    joinModalForm: $('join-modal-form'),
    modalMemberName: $('modal-member-name'),
    modalPasscodeField: $('modal-passcode-field'),
    modalPasscode: $('modal-passcode'),
    joinModalError: $('join-modal-error'),
    joinModalCancel: $('join-modal-cancel'),

    btnHome: $('btn-home'),
    roomTitle: $('room-title'),
    roomCodeText: $('room-code-text'),
    btnCopyCode: $('btn-copy-code'),
    syncStatus: $('sync-status'),
    bgStatusPill: $('bg-status-pill'),
    btnPip: $('btn-pip'),
    btnBgGuide: $('btn-bg-guide'),
    btnShareRoom: $('btn-share-room'),

    autoplayBanner: $('autoplay-banner'),
    btnUnlockAudio: $('btn-unlock-audio'),

    viewAudioBtn: $('view-audio-btn'),
    viewVideoBtn: $('view-video-btn'),
    trackSourceBadge: $('track-source-badge'),
    btnResync: $('btn-resync'),
    reactionsLayer: $('reactions-layer'),
    audioVisualCard: $('audio-visual-card'),
    vinylWrap: $('vinyl-wrap'),
    equalizer: $('equalizer'),
    coverArtwork: $('cover-artwork'),
    ytPlayerWrap: $('yt-player-wrap'),
    nativeAudio: $('native-audio'),

    npTitle: $('np-title'),
    npArtist: $('np-artist'),
    timeCurrent: $('time-current'),
    timeDuration: $('time-duration'),
    seekSlider: $('seek-slider'),
    btnShuffle: $('btn-shuffle'),
    btnRepeat: $('btn-repeat'),
    btnPrev: $('btn-prev'),
    btnPlayPause: $('btn-play-pause'),
    btnNext: $('btn-next'),
    rateSelect: $('rate-select'),
    btnMute: $('btn-mute'),
    volumeSlider: $('volume-slider'),

    playlistCount: $('playlist-count'),
    membersCount: $('members-count'),
    chatUnread: $('chat-unread'),

    addTrackForm: $('add-track-form'),
    trackUrlInput: $('track-url-input'),
    btnAddUrl: $('btn-add-url'),
    audioFileInput: $('audio-file-input'),
    btnTogglePresets: $('btn-toggle-presets'),
    presetsDrawer: $('presets-drawer'),
    btnClosePresets: $('btn-close-presets'),
    presetsList: $('presets-list'),
    btnExportPl: $('btn-export-pl'),
    importPlInput: $('import-pl-input'),
    btnClearPl: $('btn-clear-pl'),
    playlistList: $('playlist-list'),

    collabToggle: $('collab-toggle'),
    renameForm: $('rename-form'),
    renameInput: $('rename-input'),
    membersList: $('members-list'),

    chatMessages: $('chat-messages'),
    chatForm: $('chat-form'),
    chatInput: $('chat-input'),

    shareModal: $('share-modal'),
    shareCodeBig: $('share-code-big'),
    shareUrlInput: $('share-url-input'),
    btnCopyShareUrl: $('btn-copy-share-url'),
    lanLinksSection: $('lan-links-section'),
    lanLinksList: $('lan-links-list'),
    qrContainer: $('qr-container'),

    bgModal: $('bg-modal'),
    keepaliveToggle: $('keepalive-toggle'),
  };

  function showToast(msg, duration = 3000) {
    const div = document.createElement('div');
    div.className = 'toast';
    div.textContent = msg;
    els.toastContainer.appendChild(div);
    setTimeout(() => div.remove(), duration);
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const total = Math.floor(sec);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function getHostTokens() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_HOST_TOKENS) || '{}');
    } catch {
      return {};
    }
  }

  function saveHostToken(code, token) {
    const map = getHostTokens();
    map[code.toUpperCase()] = token;
    localStorage.setItem(STORAGE_HOST_TOKENS, JSON.stringify(map));
  }

  function getSavedName() {
    return localStorage.getItem(STORAGE_NAME_KEY) || '';
  }

  function saveName(name) {
    if (name) localStorage.setItem(STORAGE_NAME_KEY, name);
  }

  async function copyText(text, label = 'Đã sao chép') {
    try {
      await navigator.clipboard.writeText(text);
      showToast(label);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast(label);
    }
  }

  function canControlRoom() {
    if (!roomState) return false;
    return Boolean(roomState.self?.isHost || roomState.playback?.collaborative);
  }

  function getCurrentTrack() {
    if (!roomState || !roomState.playback?.currentTrackId) return null;
    return roomState.playlist.find((t) => t.id === roomState.playback.currentTrackId) || null;
  }

  // Instantiate core controllers
  const syncClient = new window.SyncClient();

  const bgController = new window.BackgroundController({
    onPlay: () => {
      bgController.unlockFromGesture();
      if (roomState?.playback?.isPlaying) {
        // Room is already playing (e.g. mobile OS suspended local YouTube iframe in background): resume locally
        player.unlockPlayback();
        return;
      }
      requestPlayPause(true);
    },
    onPause: () => requestPlayPause(false),
    onPrev: () => syncClient.send({ type: 'track_prev' }),
    onNext: () => syncClient.send({ type: 'track_next' }),
    onSeek: (pos) => {
      if (!canControlRoom()) return;
      syncClient.send({ type: 'playback', action: 'seek', position: Math.max(0, pos) });
    },
    onSeekRelative: (delta) => {
      if (!canControlRoom()) return;
      const nextPos = Math.max(0, player.getCurrentTime() + delta);
      syncClient.send({ type: 'playback', action: 'seek', position: nextPos });
    },
  });

  const player = new window.PlayerEngine({
    audioEl: els.nativeAudio,
    ytContainerId: 'yt-player',
    onEnded: (trackId) => {
      syncClient.send({ type: 'track_ended', trackId });
    },
    onProgress: (cur, dur) => {
      if (dur > 0) lastKnownDuration = dur;
      if (!seeking) {
        els.timeCurrent.textContent = formatTime(cur);
        els.timeDuration.textContent = dur > 0 ? formatTime(dur) : '--:--';
        els.seekSlider.max = dur > 0 ? dur : 100;
        els.seekSlider.value = dur > 0 ? Math.min(dur, cur) : 0;
      }
      const track = getCurrentTrack();
      if (track && roomState?.playback?.isPlaying && dur > 0) {
        bgController.updateState({
          track,
          isPlaying: player.isActuallyPlaying(),
          position: cur,
          duration: dur,
          playbackRate: roomState.playback.playbackRate || 1,
        });
      }
    },
    onLocalStateChange: (actuallyPlaying) => {
      const track = getCurrentTrack();
      if (!track) return;
      bgController.updateState({
        track,
        isPlaying: actuallyPlaying,
        position: player.getCurrentTime(),
        duration: lastKnownDuration || track.duration || 0,
        playbackRate: roomState?.playback?.playbackRate || 1,
      });
    },
    onDuration: (dur) => {
      lastKnownDuration = dur;
    },
    onAutoplayBlocked: () => {
      els.autoplayBanner.classList.remove('hidden');
    },
  });

  // Playback control actions
  function requestPlayPause(forcePlay) {
    if (!roomState) return;
    if (!canControlRoom()) {
      showToast('Chỉ chủ phòng mới có quyền điều khiển nhạc.');
      return;
    }
    bgController.unlockFromGesture();
    const isPlaying = typeof forcePlay === 'boolean' ? forcePlay : !roomState.playback.isPlaying;
    const pos = player.getCurrentTime();
    syncClient.send({
      type: 'playback',
      action: isPlaying ? 'play' : 'pause',
      position: pos,
    });
  }

  // Renderers
  function renderViewMode() {
    const track = getCurrentTrack();
    const showVideo = viewMode === 'video' && track?.type === 'youtube';
    els.viewAudioBtn.classList.toggle('active', !showVideo);
    els.viewVideoBtn.classList.toggle('active', showVideo);
    els.ytPlayerWrap.classList.toggle('yt-hidden', !showVideo);
    els.audioVisualCard.classList.toggle('hidden', showVideo);
  }

  function renderPlayerMeta() {
    const track = getCurrentTrack();
    const pb = roomState?.playback;
    const playing = Boolean(pb?.isPlaying);

    els.vinylWrap.classList.toggle('playing', playing);
    els.equalizer.classList.toggle('playing', playing);
    els.btnPlayPause.textContent = playing ? '⏸' : '▶';

    if (!track) {
      els.npTitle.textContent = 'Chưa có bài hát nào';
      els.npArtist.textContent = 'Hãy dán link YouTube hoặc tải tệp nhạc vào playlist';
      els.coverArtwork.src = '/icon.svg';
      els.trackSourceBadge.textContent = 'Trống';
      els.ambientBg.style.backgroundImage = '';
    } else {
      els.npTitle.textContent = track.title;
      els.npArtist.textContent = `${track.artist}${track.addedBy ? ` • Thêm bởi ${track.addedBy}` : ''}`;
      els.coverArtwork.src = track.artwork || '/icon.svg';
      els.trackSourceBadge.textContent = track.type === 'youtube' ? 'YouTube' : 'Audio Phát Nền';

      if (track.artwork) {
        els.ambientBg.style.backgroundImage = `radial-gradient(circle at 30% 20%, rgba(255,59,92,0.22), transparent 50%), linear-gradient(rgba(11,13,20,0.82), rgba(11,13,20,0.95)), url(${track.artwork})`;
        els.ambientBg.style.backgroundSize = 'cover';
        els.ambientBg.style.backgroundPosition = 'center';
      } else {
        els.ambientBg.style.backgroundImage = '';
      }
    }

    if (pb) {
      els.btnShuffle.classList.toggle('active', pb.shuffle);
      els.btnRepeat.classList.toggle('active', pb.repeatMode !== 'off');
      els.btnRepeat.textContent = pb.repeatMode === 'one' ? '🔂' : '🔁';
      els.btnRepeat.title =
        pb.repeatMode === 'one'
          ? 'Lặp lại: 1 bài'
          : pb.repeatMode === 'all'
          ? 'Lặp lại: Tất cả'
          : 'Lặp lại: Tắt';
      els.rateSelect.value = String(pb.playbackRate || 1);
    }

    if (!playing) {
      els.autoplayBanner.classList.add('hidden');
    }

    els.bgStatusPill.textContent =
      track?.type === 'audio'
        ? 'Phát nền: Native Audio (Khóa màn hình OK)'
        : 'Phát nền: Media Session + Keep-Alive';

    renderViewMode();
    bgController.updateState({
      track,
      isPlaying: playing,
      position: player.computeExpectedPosition(pb, syncClient.serverNow()),
      duration: lastKnownDuration || track?.duration || 0,
      playbackRate: pb?.playbackRate || 1,
    });
  }

  function renderPlaylist() {
    if (!roomState) return;
    const list = roomState.playlist || [];
    const currentId = roomState.playback?.currentTrackId;
    els.playlistCount.textContent = list.length;
    els.playlistList.innerHTML = '';

    if (list.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'muted small';
      empty.style.padding = '18px 8px';
      empty.style.textAlign = 'center';
      empty.textContent = 'Playlist đang trống. Hãy dán link YouTube hoặc tải file MP3 lên!';
      els.playlistList.appendChild(empty);
      return;
    }

    list.forEach((track, idx) => {
      const li = document.createElement('li');
      li.className = `track-item${track.id === currentId ? ' active' : ''}`;

      const thumb = document.createElement('img');
      thumb.className = 'track-thumb';
      thumb.src = track.artwork || '/icon.svg';
      thumb.alt = '';

      const info = document.createElement('div');
      info.className = 'track-info';

      const title = document.createElement('div');
      title.className = 'track-title';
      title.textContent = `${idx + 1}. ${track.title}`;

      const sub = document.createElement('div');
      sub.className = 'track-sub';
      const tag = document.createElement('span');
      tag.className = `source-tag ${track.type === 'youtube' ? 'yt' : 'audio'}`;
      tag.textContent = track.type === 'youtube' ? 'YT' : 'Audio';
      const artistSpan = document.createElement('span');
      artistSpan.textContent = `${track.artist}${track.addedBy ? ` • ${track.addedBy}` : ''}`;
      sub.append(tag, artistSpan);

      info.append(title, sub);

      const actions = document.createElement('div');
      actions.className = 'track-actions';

      const btnUp = document.createElement('button');
      btnUp.type = 'button';
      btnUp.title = 'Đưa lên';
      btnUp.textContent = '↑';
      btnUp.addEventListener('click', (e) => {
        e.stopPropagation();
        syncClient.send({ type: 'playlist_move', trackId: track.id, direction: 'up' });
      });

      const btnDown = document.createElement('button');
      btnDown.type = 'button';
      btnDown.title = 'Đưa xuống';
      btnDown.textContent = '↓';
      btnDown.addEventListener('click', (e) => {
        e.stopPropagation();
        syncClient.send({ type: 'playlist_move', trackId: track.id, direction: 'down' });
      });

      const btnDel = document.createElement('button');
      btnDel.type = 'button';
      btnDel.title = 'Xóa khỏi playlist';
      btnDel.textContent = '✕';
      btnDel.addEventListener('click', (e) => {
        e.stopPropagation();
        syncClient.send({ type: 'playlist_remove', trackId: track.id });
      });

      actions.append(btnUp, btnDown, btnDel);
      li.append(thumb, info, actions);

      li.addEventListener('click', () => {
        if (!canControlRoom()) {
          showToast('Phòng đang ở chế độ chỉ chủ phòng điều khiển.');
          return;
        }
        bgController.unlockFromGesture();
        syncClient.send({ type: 'track_select', trackId: track.id, autoplay: true });
      });

      els.playlistList.appendChild(li);
    });
  }

  function renderMembers() {
    if (!roomState) return;
    const members = roomState.members || [];
    els.membersCount.textContent = members.length;
    els.collabToggle.checked = Boolean(roomState.playback?.collaborative);
    els.collabToggle.disabled = !roomState.self?.isHost;

    els.membersList.innerHTML = '';
    for (const m of members) {
      const li = document.createElement('li');
      li.className = 'member-item';

      const left = document.createElement('div');
      left.className = 'member-left';
      const avatar = document.createElement('div');
      avatar.className = 'avatar';
      avatar.textContent = (m.name || '?')[0].toUpperCase();

      const nameWrap = document.createElement('div');
      const nameEl = document.createElement('div');
      nameEl.style.fontWeight = '600';
      nameEl.textContent = m.name + (m.id === roomState.self?.id ? ' (Bạn)' : '');
      nameWrap.appendChild(nameEl);
      left.append(avatar, nameWrap);

      const badge = document.createElement('span');
      badge.className = `pill ${m.isHost ? 'pill-accent' : ''}`;
      badge.textContent = m.isHost ? 'Chủ phòng' : 'Thành viên';

      li.append(left, badge);
      els.membersList.appendChild(li);
    }
  }

  function appendChatMessage(entry) {
    const div = document.createElement('div');
    const isSelf = roomState?.self?.id === entry.memberId;
    div.className = `chat-msg${isSelf ? ' self' : ''}`;

    const head = document.createElement('div');
    head.className = 'chat-msg-head';
    const time = new Date(entry.ts || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    head.textContent = `${entry.sender}${entry.isHost ? ' (Chủ phòng)' : ''} • ${time}`;

    const body = document.createElement('div');
    body.textContent = entry.text;

    div.append(head, body);
    els.chatMessages.appendChild(div);
    els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
  }

  function spawnFloatingReaction(emoji, sender) {
    const span = document.createElement('span');
    span.className = 'floating-emoji';
    span.textContent = emoji;
    span.title = sender || '';
    span.style.left = `${15 + Math.random() * 70}%`;
    els.reactionsLayer.appendChild(span);
    setTimeout(() => span.remove(), 2400);
  }

  function renderPresets() {
    els.presetsList.innerHTML = '';
    for (const preset of PRESET_TRACKS) {
      const row = document.createElement('div');
      row.className = 'preset-item';
      const label = document.createElement('span');
      label.textContent = `${preset.type === 'youtube' ? '📺' : '🎵'} ${preset.title}`;
      label.style.overflow = 'hidden';
      label.style.textOverflow = 'ellipsis';
      label.style.whiteSpace = 'nowrap';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-secondary btn-xs';
      btn.textContent = '+ Thêm';
      btn.addEventListener('click', () => {
        syncClient.send({ type: 'playlist_add', track: preset });
        showToast(`Đã thêm: ${preset.title}`);
      });

      row.append(label, btn);
      els.presetsList.appendChild(row);
    }
  }

  // Share modal
  async function openShareModal() {
    if (!roomState) return;
    const sharePath = `/room/${roomState.code}`;
    const currentShareUrl = `${location.origin}${sharePath}`;

    els.shareCodeBig.textContent = roomState.code;
    els.shareUrlInput.value = currentShareUrl;

    let qrTarget = currentShareUrl;
    els.lanLinksSection.classList.add('hidden');
    els.lanLinksList.innerHTML = '';

    const isLocalHost =
      location.hostname === 'localhost' ||
      location.hostname === '127.0.0.1' ||
      /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(location.hostname);

    if (isLocalHost) {
      try {
        const res = await fetch('/api/network-info');
        if (res.ok) {
          const info = await res.json();
          if (Array.isArray(info.lan) && info.lan.length > 0) {
            els.lanLinksSection.classList.remove('hidden');
            info.lan.forEach((item) => {
              const lanUrl = `${item.origin}${sharePath}`;
              if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
                qrTarget = lanUrl; // Prefer LAN URL in QR when host opened localhost
              }
              const row = document.createElement('div');
              row.className = 'copy-row';
              const inp = document.createElement('input');
              inp.type = 'text';
              inp.readOnly = true;
              inp.value = lanUrl;
              const btn = document.createElement('button');
              btn.type = 'button';
              btn.className = 'btn btn-secondary btn-sm';
              btn.textContent = 'Chép';
              btn.addEventListener('click', () => copyText(lanUrl, 'Đã chép link mạng LAN!'));
              row.append(inp, btn);
              els.lanLinksList.appendChild(row);
            });
          }
        }
      } catch {
        // ignore network info errors
      }
    }

    els.qrContainer.innerHTML = window.SyncTuneQR.renderQrSvg(qrTarget);
    els.shareModal.classList.remove('hidden');
  }

  // Routing & Room Connection
  function enterRoomView(code) {
    els.landingView.classList.add('hidden');
    els.roomView.classList.remove('hidden');
    els.roomCodeText.textContent = code;
    history.replaceState(null, '', `/room/${code}`);
  }

  function leaveToLanding() {
    syncClient.disconnect();
    player.reset();
    roomState = null;
    els.roomView.classList.add('hidden');
    els.landingView.classList.remove('hidden');
    history.replaceState(null, '', '/');
  }

  async function initiateJoinFlow(code) {
    const cleanCode = code.trim().toUpperCase();
    if (!cleanCode) return;

    let summary = null;
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(cleanCode)}`);
      if (!res.ok) {
        showToast('Không tìm thấy phòng với mã này.');
        history.replaceState(null, '', '/');
        return;
      }
      summary = await res.json();
    } catch {
      showToast('Lỗi kết nối tới máy chủ.');
      return;
    }

    const tokens = getHostTokens();
    const hostToken = tokens[cleanCode] || '';
    const savedName = getSavedName();

    // If user already has saved name and room has no passcode (or user is host), join immediately
    if (savedName && (!summary.hasPasscode || hostToken)) {
      connectToRoom({ roomCode: cleanCode, name: savedName, hostToken, passcode: '' });
      return;
    }

    pendingJoinCode = cleanCode;
    els.joinModalTitle.textContent = `Tham gia: ${summary.name}`;
    els.joinModalSubtitle.textContent = `Mã phòng ${cleanCode} • Đang có ${summary.memberCount} người nghe`;
    els.modalMemberName.value = savedName || '';
    els.modalPasscode.value = '';
    els.modalPasscodeField.classList.toggle('hidden', !summary.hasPasscode || Boolean(hostToken));
    els.joinModalError.classList.add('hidden');
    els.joinModal.classList.remove('hidden');
    els.modalMemberName.focus();
  }

  function connectToRoom({ roomCode, name, hostToken = '', passcode = '' }) {
    saveName(name);
    enterRoomView(roomCode);
    syncClient.connect({ roomCode, name, hostToken, passcode });
  }

  // SyncClient Event Handlers
  syncClient.on('status', ({ state, rttMs }) => {
    els.syncStatus.classList.remove('status-connected', 'status-connecting', 'status-error');
    if (state === 'connected') {
      els.syncStatus.classList.add('status-connected');
      els.syncStatus.textContent = rttMs != null ? `Đã đồng bộ • ${rttMs}ms` : 'Đã đồng bộ';
    } else if (state === 'connecting' || state === 'reconnecting') {
      els.syncStatus.classList.add('status-connecting');
      els.syncStatus.textContent = state === 'reconnecting' ? 'Đang kết nối lại...' : 'Đang kết nối...';
    } else {
      els.syncStatus.classList.add('status-error');
      els.syncStatus.textContent = 'Mất kết nối';
    }
  });

  syncClient.on('latency', ({ rttMs }) => {
    if (roomState) {
      els.syncStatus.textContent = `Đã đồng bộ • ${rttMs}ms`;
    }
  });

  syncClient.on('room_state', ({ room }) => {
    roomState = room;
    els.roomTitle.textContent = room.name;
    els.roomCodeText.textContent = room.code;
    els.joinModal.classList.add('hidden');

    els.chatMessages.innerHTML = '';
    for (const entry of room.chat || []) appendChatMessage(entry);

    renderPlaylist();
    renderMembers();
    renderPlayerMeta();

    const track = getCurrentTrack();
    player.applySyncState(track, room.playback, () => syncClient.serverNow());
  });

  syncClient.on('sync_state', ({ playback }) => {
    if (!roomState) return;
    roomState.playback = playback;
    const track = getCurrentTrack();
    renderPlaylist();
    renderMembers();
    renderPlayerMeta();
    player.applySyncState(track, playback, () => syncClient.serverNow());
  });

  syncClient.on('playlist_update', ({ playlist }) => {
    if (!roomState) return;
    roomState.playlist = playlist;
    renderPlaylist();
    renderPlayerMeta();
  });

  syncClient.on('members_update', ({ members, joinedMember, leftMember }) => {
    if (!roomState) return;
    roomState.members = members;
    renderMembers();
    if (joinedMember) showToast(`${joinedMember.name} đã vào phòng nghe chung!`);
    if (leftMember) showToast(`${leftMember.name} đã rời phòng.`);
  });

  syncClient.on('chat_message', ({ message }) => {
    if (!roomState) return;
    roomState.chat.push(message);
    appendChatMessage(message);
    if (activeTab !== 'chat') {
      els.chatUnread.classList.remove('hidden');
    }
  });

  syncClient.on('reaction', ({ emoji, sender }) => {
    spawnFloatingReaction(emoji, sender);
  });

  syncClient.on('error', (err) => {
    if (err.code === 'INVALID_PASSCODE' || err.code === 'ROOM_NOT_FOUND') {
      els.joinModalError.textContent = err.message;
      els.joinModalError.classList.remove('hidden');
      if (err.code === 'INVALID_PASSCODE') {
        els.joinModal.classList.remove('hidden');
      }
      return;
    }
    showToast(err.message || 'Có lỗi xảy ra.');
  });

  // UI Event Listeners
  els.createHostName.value = getSavedName();

  els.createForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const hostName = els.createHostName.value.trim() || 'Chủ phòng';
    const name = els.createRoomName.value.trim();
    const passcode = els.createPasscode.value;
    const collaborative = els.createCollab.checked;

    try {
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, hostName, passcode, collaborative }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'Không tạo được phòng.');
        return;
      }
      saveHostToken(data.code, data.hostToken);
      connectToRoom({ roomCode: data.code, name: hostName, hostToken: data.hostToken, passcode });
      setTimeout(() => openShareModal(), 350);
    } catch {
      showToast('Không thể kết nối tới máy chủ.');
    }
  });

  els.joinForm.addEventListener('submit', (e) => {
    e.preventDefault();
    initiateJoinFlow(els.joinCodeInput.value);
  });

  els.joinModalForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!pendingJoinCode) return;
    const name = els.modalMemberName.value.trim();
    if (!name) return;
    const tokens = getHostTokens();
    connectToRoom({
      roomCode: pendingJoinCode,
      name,
      hostToken: tokens[pendingJoinCode] || '',
      passcode: els.modalPasscode.value,
    });
  });

  els.joinModalCancel.addEventListener('click', () => {
    els.joinModal.classList.add('hidden');
    pendingJoinCode = null;
    history.replaceState(null, '', '/');
  });

  els.btnHome.addEventListener('click', leaveToLanding);

  els.btnCopyCode.addEventListener('click', () => {
    if (roomState) copyText(roomState.code, `Đã sao chép mã phòng: ${roomState.code}`);
  });

  els.btnShareRoom.addEventListener('click', openShareModal);
  els.btnCopyShareUrl.addEventListener('click', () => {
    copyText(els.shareUrlInput.value, 'Đã sao chép link mời phòng!');
  });

  els.btnBgGuide.addEventListener('click', () => els.bgModal.classList.remove('hidden'));
  els.keepaliveToggle.addEventListener('change', () => {
    bgController.setKeepAliveEnabled(els.keepaliveToggle.checked);
  });

  els.btnPip.addEventListener('click', async () => {
    bgController.unlockFromGesture();
    const res = await bgController.openPictureInPicture();
    if (!res.ok) {
      showToast('Trình duyệt này chưa hỗ trợ Document PiP. Bạn vẫn có thể phát nền qua Media Session!');
    }
  });

  document.querySelectorAll('[data-close-modal]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.getAttribute('data-close-modal');
      $(id)?.classList.add('hidden');
    });
  });

  els.btnUnlockAudio.addEventListener('click', () => {
    bgController.unlockFromGesture();
    player.unlockPlayback();
    els.autoplayBanner.classList.add('hidden');
  });

  els.viewAudioBtn.addEventListener('click', () => {
    viewMode = 'audio';
    renderViewMode();
  });
  els.viewVideoBtn.addEventListener('click', () => {
    viewMode = 'video';
    renderViewMode();
  });

  els.btnResync.addEventListener('click', () => {
    bgController.unlockFromGesture();
    syncClient.send({ type: 'request_sync' });
    showToast('Đang đồng bộ lại với phòng...');
  });

  els.btnPlayPause.addEventListener('click', () => requestPlayPause());
  els.btnPrev.addEventListener('click', () => {
    bgController.unlockFromGesture();
    syncClient.send({ type: 'track_prev' });
  });
  els.btnNext.addEventListener('click', () => {
    bgController.unlockFromGesture();
    syncClient.send({ type: 'track_next' });
  });

  els.btnShuffle.addEventListener('click', () => {
    if (!roomState) return;
    syncClient.send({ type: 'mode_update', shuffle: !roomState.playback.shuffle });
  });

  els.btnRepeat.addEventListener('click', () => {
    if (!roomState) return;
    const order = ['all', 'one', 'off'];
    const next = order[(order.indexOf(roomState.playback.repeatMode) + 1) % order.length];
    syncClient.send({ type: 'mode_update', repeatMode: next });
  });

  els.rateSelect.addEventListener('change', () => {
    syncClient.send({ type: 'playback', action: 'rate', playbackRate: Number(els.rateSelect.value) });
  });

  els.seekSlider.addEventListener('input', () => {
    seeking = true;
    els.timeCurrent.textContent = formatTime(Number(els.seekSlider.value));
  });
  els.seekSlider.addEventListener('change', () => {
    seeking = false;
    const target = Number(els.seekSlider.value);
    if (!canControlRoom()) {
      showToast('Chỉ chủ phòng mới có quyền tua nhạc.');
      return;
    }
    syncClient.send({ type: 'playback', action: 'seek', position: target });
  });

  els.volumeSlider.addEventListener('input', () => {
    player.setVolume(els.volumeSlider.value);
    if (player.muted && Number(els.volumeSlider.value) > 0) {
      player.setMuted(false);
      els.btnMute.textContent = '🔊';
    }
  });
  els.btnMute.addEventListener('click', () => {
    player.setMuted(!player.muted);
    els.btnMute.textContent = player.muted ? '🔇' : '🔊';
  });

  document.querySelectorAll('.react-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncClient.send({ type: 'reaction', emoji: btn.dataset.emoji });
    });
  });

  // Sidebar tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab;
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.tab-panel').forEach((p) => {
        p.classList.toggle('active', p.id === `tab-${activeTab}`);
      });
      if (activeTab === 'chat') {
        els.chatUnread.classList.add('hidden');
        els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
      }
    });
  });

  // Add URL track
  els.addTrackForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const rawUrl = els.trackUrlInput.value.trim();
    if (!rawUrl) return;
    els.btnAddUrl.disabled = true;
    try {
      const res = await fetch(`/api/resolve-url?url=${encodeURIComponent(rawUrl)}`);
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'Không nhận diện được liên kết này.');
        return;
      }
      if (data.isPlaylist && Array.isArray(data.tracks)) {
        syncClient.send({ type: 'playlist_add', tracks: data.tracks });
        els.trackUrlInput.value = '';
        showToast(`Đã thêm ${data.tracks.length} bài từ "${data.playlistTitle || 'YouTube Playlist'}"!`);
      } else {
        syncClient.send({ type: 'playlist_add', track: data });
        els.trackUrlInput.value = '';
        showToast(`Đã thêm vào playlist: ${data.title}`);
      }
    } catch {
      showToast('Không thể phân tích liên kết.');
    } finally {
      els.btnAddUrl.disabled = false;
    }
  });

  // Upload local audio files
  els.audioFileInput.addEventListener('change', async () => {
    const files = Array.from(els.audioFileInput.files || []);
    if (files.length === 0) return;

    showToast(`Đang tải lên ${files.length} tệp âm thanh...`);
    const uploadedTracks = [];

    for (const file of files) {
      try {
        const res = await fetch('/api/upload', {
          method: 'POST',
          headers: {
            'X-File-Name': encodeURIComponent(file.name),
            'Content-Type': file.type || 'application/octet-stream',
          },
          body: file,
        });
        const data = await res.json();
        if (res.ok) {
          uploadedTracks.push(data);
        } else {
          showToast(data.error || `Lỗi tải ${file.name}`);
        }
      } catch {
        showToast(`Lỗi mạng khi tải ${file.name}`);
      }
    }

    if (uploadedTracks.length > 0) {
      syncClient.send({ type: 'playlist_add', tracks: uploadedTracks });
      showToast(`Đã thêm ${uploadedTracks.length} bài hát tải lên vào playlist!`);
    }
    els.audioFileInput.value = '';
  });

  // Presets drawer
  renderPresets();
  els.btnTogglePresets.addEventListener('click', () => els.presetsDrawer.classList.toggle('hidden'));
  els.btnClosePresets.addEventListener('click', () => els.presetsDrawer.classList.add('hidden'));

  // Export / Import / Clear playlist
  els.btnExportPl.addEventListener('click', () => {
    if (!roomState) return;
    const blob = new Blob([JSON.stringify(roomState.playlist, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `playlist-${roomState.code}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  els.importPlInput.addEventListener('change', async () => {
    const file = els.importPlInput.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const tracks = JSON.parse(text);
      if (!Array.isArray(tracks)) throw new Error('Invalid JSON');
      syncClient.send({ type: 'playlist_add', tracks });
      showToast(`Đã nhập ${tracks.length} bài từ tệp JSON!`);
    } catch {
      showToast('Tệp playlist JSON không hợp lệ.');
    }
    els.importPlInput.value = '';
  });

  els.btnClearPl.addEventListener('click', () => {
    if (!roomState || roomState.playlist.length === 0) return;
    syncClient.send({ type: 'playlist_clear' });
  });

  // Collaborative toggle & Rename
  els.collabToggle.addEventListener('change', () => {
    syncClient.send({ type: 'mode_update', collaborative: els.collabToggle.checked });
  });

  els.renameForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const next = els.renameInput.value.trim();
    if (!next) return;
    saveName(next);
    syncClient.send({ type: 'rename', name: next });
    els.renameInput.value = '';
    showToast(`Đã đổi tên thành ${next}`);
  });

  // Chat submit
  els.chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = els.chatInput.value.trim();
    if (!text) return;
    syncClient.send({ type: 'chat', text });
    els.chatInput.value = '';
  });

  // Re-sync & resume local playback when returning to the browser tab/app
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && roomState?.playback?.isPlaying) {
      syncClient.send({ type: 'request_sync' });
      if (!player.isActuallyPlaying()) {
        player.unlockPlayback();
      }
    }
  });

  // Register Service Worker for PWA installability
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  // Initial route check: /room/:code or ?room=:code
  const pathMatch = location.pathname.match(/^\/room\/([A-Za-z0-9_-]{4,16})\/?$/);
  const queryRoom = new URLSearchParams(location.search).get('room');
  const initialCode = pathMatch?.[1] || queryRoom;
  if (initialCode) {
    initiateJoinFlow(initialCode);
  }
})();
