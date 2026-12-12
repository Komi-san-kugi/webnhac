'use strict';

/**
 * Background playback & OS media controls:
 * 1. Media Session API (lock screen, notification shade, keyboard media keys)
 * 2. Silent keep-alive audio bridge for YouTube tracks
 * 3. Document Picture-in-Picture (floating mini player)
 */
(function (global) {
  function createSilentWavBlobUrl(seconds = 2, sampleRate = 8000) {
    const numSamples = seconds * sampleRate;
    const dataSize = numSamples * 2;
    const buf = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buf);
    const writeStr = (off, s) => {
      for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, dataSize, true);
    // Samples default to 0 (silent)
    const blob = new Blob([buf], { type: 'audio/wav' });
    return URL.createObjectURL(blob);
  }

  class BackgroundController {
    constructor(handlers) {
      this.handlers = handlers; // { onPlay, onPause, onPrev, onNext, onSeek }
      this.keepAliveEnabled = false;
      this.keepAliveAudio = new Audio();
      this.keepAliveAudio.loop = true;
      this.keepAliveAudio.volume = 0.01;
      this.keepAliveAudio.src = createSilentWavBlobUrl(2, 8000);
      this.keepAliveAudio.setAttribute('playsinline', '');
      this.pipWindow = null;
      this.currentTrack = null;
      this.isPlaying = false;
      this._sessionBound = false;
    }

    _bindMediaSessionHandlers(enable) {
      if (!('mediaSession' in navigator)) return;
      if (this._sessionBound === enable) return;
      this._sessionBound = enable;

      const safeSet = (action, fn) => {
        try {
          navigator.mediaSession.setActionHandler(action, fn);
        } catch {
          // Unsupported action on this browser
        }
      };

      if (!enable) {
        safeSet('play', null);
        safeSet('pause', null);
        safeSet('previoustrack', null);
        safeSet('nexttrack', null);
        safeSet('seekto', null);
        safeSet('seekbackward', null);
        safeSet('seekforward', null);
        try {
          navigator.mediaSession.metadata = null;
          navigator.mediaSession.playbackState = 'none';
        } catch {
          // ignore
        }
        return;
      }

      safeSet('play', () => this.handlers.onPlay?.());
      safeSet('pause', () => this.handlers.onPause?.());
      safeSet('previoustrack', () => this.handlers.onPrev?.());
      safeSet('nexttrack', () => this.handlers.onNext?.());
      safeSet('seekto', (details) => {
        if (typeof details.seekTime === 'number') {
          this.handlers.onSeek?.(details.seekTime);
        }
      });
      safeSet('seekbackward', (details) => {
        const offset = details.seekOffset || 10;
        this.handlers.onSeekRelative?.(-offset);
      });
      safeSet('seekforward', (details) => {
        const offset = details.seekOffset || 10;
        this.handlers.onSeekRelative?.(offset);
      });
    }

    setKeepAliveEnabled(enabled) {
      this.keepAliveEnabled = Boolean(enabled);
      if (!this.keepAliveEnabled) {
        this.keepAliveAudio.pause();
      } else if (this.isPlaying && this.currentTrack?.type === 'youtube') {
        this.keepAliveAudio.play().catch(() => {});
      }
    }

    updateState({ track, isPlaying, position = 0, duration = 0, playbackRate = 1 }) {
      this.currentTrack = track || null;
      this.isPlaying = Boolean(isPlaying);

      // For YouTube without keepAlive, let the YouTube iframe directly own OS MediaSession
      // so mobile browsers (like Cốc Cốc / Chrome) don't get hijacked by silent audio.
      const shouldOwnParentSession = !track || track.type === 'audio' || this.keepAliveEnabled;

      if (this.keepAliveEnabled && this.isPlaying && track?.type === 'youtube') {
        if (this.keepAliveAudio.paused) {
          this.keepAliveAudio.play().catch(() => {});
        }
      } else {
        if (!this.keepAliveAudio.paused) {
          this.keepAliveAudio.pause();
        }
      }

      if (!shouldOwnParentSession) {
        this._bindMediaSessionHandlers(false);
        this._updatePipDom();
        return;
      }

      this._bindMediaSessionHandlers(true);

      if ('mediaSession' in navigator) {
        if (track) {
          const artworkUrl = track.artwork || `${location.origin}/icon.svg`;
          try {
            navigator.mediaSession.metadata = new MediaMetadata({
              title: track.title || 'SyncTune Room',
              artist: track.artist || 'SyncTune',
              album: 'SyncTune — Nghe Nhạc Chung',
              artwork: [
                { src: artworkUrl, sizes: '256x256', type: 'image/jpeg' },
                { src: artworkUrl, sizes: '512x512', type: 'image/jpeg' },
              ],
            });
          } catch {
            // Fallback without artwork
          }
        }

        try {
          navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
        } catch {
          // Ignore
        }

        if (
          typeof navigator.mediaSession.setPositionState === 'function' &&
          Number.isFinite(duration) &&
          duration > 0
        ) {
          try {
            navigator.mediaSession.setPositionState({
              duration,
              playbackRate: playbackRate || 1,
              position: Math.max(0, Math.min(duration, position || 0)),
            });
          } catch {
            // Ignore invalid position state
          }
        }
      }

      this._updatePipDom();
    }

    unlockFromGesture() {
      // Prime silent keep-alive audio inside user gesture so background transitions remain authorized
      if (this.keepAliveEnabled && this.currentTrack?.type === 'youtube' && this.isPlaying) {
        this.keepAliveAudio.play().catch(() => {});
      }
    }

    async openPictureInPicture() {
      if (!('documentPictureInPicture' in window)) {
        return { ok: false, reason: 'UNSUPPORTED' };
      }

      if (this.pipWindow && !this.pipWindow.closed) {
        this.pipWindow.focus();
        return { ok: true };
      }

      try {
        const pipWin = await window.documentPictureInPicture.requestWindow({
          width: 340,
          height: 170,
        });
        this.pipWindow = pipWin;

        pipWin.document.head.innerHTML = `
          <title>SyncTune Mini Player</title>
          <style>
            * { box-sizing: border-box; font-family: Inter, system-ui, sans-serif; }
            body {
              margin: 0; padding: 14px; background: #0f1320; color: #f4f6fb;
              display: flex; flex-direction: column; justify-content: space-between; height: 100vh;
            }
            .top { display: flex; align-items: center; gap: 12px; }
            img { width: 54px; height: 54px; border-radius: 10px; object-fit: cover; background: #1d2236; }
            .meta { min-width: 0; flex: 1; }
            .title { font-weight: 700; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .artist { font-size: 12px; color: #98a2b8; margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .ctrls { display: flex; align-items: center; justify-content: center; gap: 12px; margin-top: 10px; }
            button {
              border: 1px solid rgba(255,255,255,0.12); background: rgba(255,255,255,0.08);
              color: #fff; border-radius: 999px; width: 38px; height: 38px; font-size: 15px; cursor: pointer;
            }
            button.play {
              width: 44px; height: 44px; border: none;
              background: linear-gradient(135deg, #ff3b5c, #8b5cf6);
            }
          </style>
        `;

        pipWin.document.body.innerHTML = `
          <div class="top">
            <img id="pip-art" src="/icon.svg" alt="" />
            <div class="meta">
              <div class="title" id="pip-title">SyncTune</div>
              <div class="artist" id="pip-artist">Đang chờ nhạc...</div>
            </div>
          </div>
          <div class="ctrls">
            <button id="pip-prev" title="Bài trước">⏮</button>
            <button id="pip-play" class="play" title="Phát / Dừng">▶</button>
            <button id="pip-next" title="Bài tiếp">⏭</button>
          </div>
        `;

        pipWin.document.getElementById('pip-prev').addEventListener('click', () => this.handlers.onPrev?.());
        pipWin.document.getElementById('pip-next').addEventListener('click', () => this.handlers.onNext?.());
        pipWin.document.getElementById('pip-play').addEventListener('click', () => {
          if (this.isPlaying) this.handlers.onPause?.();
          else this.handlers.onPlay?.();
        });

        pipWin.addEventListener('pagehide', () => {
          this.pipWindow = null;
        });

        this._updatePipDom();
        return { ok: true };
      } catch {
        return { ok: false, reason: 'FAILED' };
      }
    }

    _updatePipDom() {
      if (!this.pipWindow || this.pipWindow.closed) return;
      const doc = this.pipWindow.document;
      const art = doc.getElementById('pip-art');
      const title = doc.getElementById('pip-title');
      const artist = doc.getElementById('pip-artist');
      const play = doc.getElementById('pip-play');
      if (art) art.src = this.currentTrack?.artwork || '/icon.svg';
      if (title) title.textContent = this.currentTrack?.title || 'Chưa chọn bài';
      if (artist) artist.textContent = this.currentTrack?.artist || 'SyncTune Room';
      if (play) play.textContent = this.isPlaying ? '⏸' : '▶';
    }
  }

  global.BackgroundController = BackgroundController;
})(window);
