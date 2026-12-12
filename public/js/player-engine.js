'use strict';

/**
 * Unified Dual Player Engine (HTML5 <audio> + YouTube IFrame API)
 * with clock-compensated drift synchronization and autoplay-block recovery.
 */
(function (global) {
  class PlayerEngine {
    constructor({ audioEl, ytContainerId, onEnded, onProgress, onAutoplayBlocked, onDuration, onLocalStateChange }) {
      this.audio = audioEl;
      this.ytContainerId = ytContainerId;
      this.onEnded = onEnded;
      this.onProgress = onProgress;
      this.onAutoplayBlocked = onAutoplayBlocked;
      this.onDuration = onDuration;
      this.onLocalStateChange = onLocalStateChange;

      this.currentTrack = null;
      this.lastPlayback = null;
      this.getServerNow = () => Date.now();
      this.volume = 85;
      this.muted = false;
      this.ytPlayer = null;
      this.ytReady = false;
      this.ytApiPromise = null;
      this.pendingYtState = null;
      this.autoplayBlocked = false;
      this._applyingRemote = false;

      this._bindAudioEvents();
      this._progressTimer = setInterval(() => this._tickProgress(), 350);
      this._driftTimer = setInterval(() => this._checkDrift(), 2500);
    }

    _bindAudioEvents() {
      this.audio.volume = this.volume / 100;
      this.audio.addEventListener('ended', () => {
        if (this.currentTrack?.type === 'audio') {
          this.onEnded?.(this.currentTrack.id);
        }
      });
      this.audio.addEventListener('loadedmetadata', () => {
        if (this.currentTrack?.type === 'audio' && Number.isFinite(this.audio.duration)) {
          this.onDuration?.(this.audio.duration);
        }
      });
    }

    _ensureYouTubeApi() {
      if (global.YT && global.YT.Player) {
        return Promise.resolve();
      }
      if (this.ytApiPromise) return this.ytApiPromise;

      this.ytApiPromise = new Promise((resolve, reject) => {
        const prev = global.onYouTubeIframeAPIReady;
        const timer = setTimeout(() => {
          reject(new Error('Không thể tải YouTube Player (kiểm tra kết nối mạng).'));
        }, 12000);

        global.onYouTubeIframeAPIReady = () => {
          clearTimeout(timer);
          if (typeof prev === 'function') prev();
          resolve();
        };

        const script = document.createElement('script');
        script.src = 'https://www.youtube.com/iframe_api';
        script.async = true;
        script.onerror = () => {
          clearTimeout(timer);
          this.ytApiPromise = null;
          reject(new Error('Không thể tải script YouTube IFrame API.'));
        };
        document.head.appendChild(script);
      });

      return this.ytApiPromise;
    }

    async _ensureYouTubePlayer(videoId, startSeconds, shouldPlay) {
      await this._ensureYouTubeApi();
      if (this.ytPlayer && this.ytReady) {
        return this.ytPlayer;
      }

      return new Promise((resolve) => {
        this.pendingYtState = { videoId, startSeconds, shouldPlay };
        if (this.ytPlayer) return;

        this.ytPlayer = new global.YT.Player(this.ytContainerId, {
          videoId,
          playerVars: {
            autoplay: shouldPlay ? 1 : 0,
            controls: 1,
            disablekb: 1,
            playsinline: 1,
            rel: 0,
            modestbranding: 1,
            origin: location.origin,
          },
          events: {
            onReady: (ev) => {
              this.ytReady = true;
              ev.target.setVolume(this.muted ? 0 : this.volume);
              if (this.pendingYtState) {
                const st = this.pendingYtState;
                this.pendingYtState = null;
                this._driveYouTube(st.videoId, st.startSeconds, st.shouldPlay, this.lastPlayback?.playbackRate || 1);
              }
              resolve(this.ytPlayer);
            },
            onStateChange: (ev) => {
              if (ev.data === global.YT.PlayerState.ENDED && this.currentTrack?.type === 'youtube') {
                this.onEnded?.(this.currentTrack.id);
              }
              if (ev.data === global.YT.PlayerState.PLAYING) {
                this.autoplayBlocked = false;
                const d = this.ytPlayer.getDuration?.();
                if (Number.isFinite(d) && d > 0) this.onDuration?.(d);
                this.onLocalStateChange?.(true);
              } else if (ev.data === global.YT.PlayerState.PAUSED) {
                // Mobile browsers suspend YouTube iframe when leaving the app: reflect actual paused state locally
                if (document.hidden && this.lastPlayback?.isPlaying) {
                  this.onLocalStateChange?.(false);
                }
              }
            },
          },
        });
      });
    }

    computeExpectedPosition(playback, serverNowMs = this.getServerNow()) {
      if (!playback) return 0;
      if (!playback.isPlaying) return Math.max(0, playback.basePosition || 0);
      const elapsedSec = Math.max(0, (serverNowMs - playback.updatedAt) / 1000);
      return Math.max(0, (playback.basePosition || 0) + elapsedSec * (playback.playbackRate || 1));
    }

    async applySyncState(track, playback, getServerNow) {
      if (getServerNow) this.getServerNow = getServerNow;
      this.lastPlayback = playback ? { ...playback } : null;

      if (!track || !playback) {
        this.currentTrack = null;
        this._stopAudio();
        this._stopYouTube();
        return;
      }

      const trackChanged = !this.currentTrack || this.currentTrack.id !== track.id;
      this.currentTrack = track;
      const expectedPos = this.computeExpectedPosition(playback);
      const rate = playback.playbackRate || 1;

      this._applyingRemote = true;
      try {
        if (track.type === 'audio') {
          this._stopYouTube();
          await this._driveAudio(track, expectedPos, playback.isPlaying, rate, trackChanged);
        } else {
          this._stopAudio();
          await this._driveYouTube(track.sourceId, expectedPos, playback.isPlaying, rate, trackChanged);
        }
      } finally {
        this._applyingRemote = false;
      }
    }

    async _driveAudio(track, expectedPos, shouldPlay, rate, trackChanged) {
      if (trackChanged || this.audio.getAttribute('data-track-id') !== track.id) {
        this.audio.setAttribute('data-track-id', track.id);
        this.audio.src = track.url;
        this.audio.load();
      }

      this.audio.playbackRate = rate;

      const setTimeSafely = () => {
        if (Math.abs((this.audio.currentTime || 0) - expectedPos) > 0.75 || trackChanged) {
          try {
            this.audio.currentTime = expectedPos;
          } catch {
            // Will seek once metadata loads
          }
        }
      };

      if (this.audio.readyState >= 1) {
        setTimeSafely();
      } else {
        this.audio.addEventListener(
          'loadedmetadata',
          () => {
            const target = this.computeExpectedPosition(this.lastPlayback);
            try {
              this.audio.currentTime = target;
            } catch {
              // ignore
            }
          },
          { once: true }
        );
      }

      if (shouldPlay) {
        try {
          await this.audio.play();
          this.autoplayBlocked = false;
        } catch (err) {
          if (err && err.name === 'NotAllowedError') {
            this.autoplayBlocked = true;
            this.onAutoplayBlocked?.();
          }
        }
      } else {
        this.audio.pause();
        this.autoplayBlocked = false;
      }
    }

    async _driveYouTube(videoId, expectedPos, shouldPlay, rate, trackChanged = false) {
      if (!videoId) return;
      if (!this.ytPlayer || !this.ytReady) {
        this.pendingYtState = { videoId, startSeconds: expectedPos, shouldPlay };
        await this._ensureYouTubePlayer(videoId, expectedPos, shouldPlay);
        return;
      }

      const loadedUrl = this.ytPlayer.getVideoUrl?.() || '';
      const isDifferentVideo = trackChanged || !loadedUrl.includes(videoId);

      try {
        this.ytPlayer.setPlaybackRate?.(rate);
      } catch {
        // ignore
      }

      if (isDifferentVideo) {
        if (shouldPlay) {
          this.ytPlayer.loadVideoById({ videoId, startSeconds: expectedPos });
        } else {
          this.ytPlayer.cueVideoById({ videoId, startSeconds: expectedPos });
        }
      } else {
        const cur = this.ytPlayer.getCurrentTime?.() || 0;
        if (Math.abs(cur - expectedPos) > 1.0) {
          this.ytPlayer.seekTo(expectedPos, true);
        }
        if (shouldPlay) {
          this.ytPlayer.playVideo();
        } else {
          this.ytPlayer.pauseVideo();
        }
      }

      if (shouldPlay) {
        // Detect if browser blocked unmuted YouTube autoplay on guest machine
        setTimeout(() => {
          if (!this.lastPlayback?.isPlaying || this.currentTrack?.type !== 'youtube') return;
          const st = this.ytPlayer?.getPlayerState?.();
          if (st !== global.YT?.PlayerState?.PLAYING && st !== global.YT?.PlayerState?.BUFFERING) {
            this.autoplayBlocked = true;
            this.onAutoplayBlocked?.();
          }
        }, 1400);
      } else {
        this.autoplayBlocked = false;
      }
    }

    _stopAudio() {
      if (!this.audio.paused) {
        this.audio.pause();
      }
      if (this.audio.getAttribute('src')) {
        this.audio.removeAttribute('src');
        this.audio.removeAttribute('data-track-id');
        this.audio.load();
      }
    }

    _stopYouTube() {
      if (this.ytPlayer && this.ytReady) {
        try {
          this.ytPlayer.pauseVideo();
        } catch {
          // ignore
        }
      }
    }

    unlockPlayback() {
      this.autoplayBlocked = false;
      if (!this.currentTrack || !this.lastPlayback) return;
      const expected = this.computeExpectedPosition(this.lastPlayback);

      if (this.currentTrack.type === 'audio') {
        try {
          this.audio.currentTime = expected;
        } catch {
          // ignore
        }
        if (this.lastPlayback.isPlaying) {
          this.audio.play().catch(() => {});
        }
      } else if (this.ytPlayer && this.ytReady) {
        this.ytPlayer.seekTo(expected, true);
        if (this.lastPlayback.isPlaying) {
          this.ytPlayer.playVideo();
        }
      }
    }

    _checkDrift() {
      if (!this.currentTrack || !this.lastPlayback || !this.lastPlayback.isPlaying || this.autoplayBlocked) {
        return;
      }
      const expected = this.computeExpectedPosition(this.lastPlayback);
      if (this.currentTrack.type === 'audio') {
        if (this.audio.readyState < 2 || this.audio.paused) return;
        const diff = Math.abs((this.audio.currentTime || 0) - expected);
        if (diff > 1.5) {
          this.audio.currentTime = expected;
        }
      } else if (this.ytPlayer && this.ytReady) {
        const st = this.ytPlayer.getPlayerState?.();
        if (st !== global.YT?.PlayerState?.PLAYING) return;
        const cur = this.ytPlayer.getCurrentTime?.() || 0;
        if (Math.abs(cur - expected) > 1.8) {
          this.ytPlayer.seekTo(expected, true);
        }
      }
    }

    getCurrentTime() {
      if (!this.currentTrack) return 0;
      if (this.currentTrack.type === 'audio') {
        return Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0;
      }
      if (this.ytPlayer && this.ytReady) {
        const t = this.ytPlayer.getCurrentTime?.();
        return Number.isFinite(t) ? t : 0;
      }
      return 0;
    }

    getDuration() {
      if (!this.currentTrack) return 0;
      if (this.currentTrack.type === 'audio') {
        return Number.isFinite(this.audio.duration) ? this.audio.duration : (this.currentTrack.duration || 0);
      }
      if (this.ytPlayer && this.ytReady) {
        const d = this.ytPlayer.getDuration?.();
        return Number.isFinite(d) && d > 0 ? d : (this.currentTrack.duration || 0);
      }
      return this.currentTrack.duration || 0;
    }

    isActuallyPlaying() {
      if (!this.currentTrack) return false;
      if (this.currentTrack.type === 'audio') {
        return !this.audio.paused && !this.audio.ended;
      }
      if (this.ytPlayer && this.ytReady) {
        const st = this.ytPlayer.getPlayerState?.();
        return st === global.YT?.PlayerState?.PLAYING || st === global.YT?.PlayerState?.BUFFERING;
      }
      return false;
    }

    _tickProgress() {
      if (!this.currentTrack) {
        this.onProgress?.(0, 0);
        return;
      }
      this.onProgress?.(this.getCurrentTime(), this.getDuration());
    }

    setVolume(vol0to100) {
      this.volume = Math.max(0, Math.min(100, Number(vol0to100)));
      this.audio.volume = this.muted ? 0 : this.volume / 100;
      if (this.ytPlayer && this.ytReady) {
        this.ytPlayer.setVolume?.(this.muted ? 0 : this.volume);
      }
    }

    setMuted(muted) {
      this.muted = Boolean(muted);
      this.audio.muted = this.muted;
      this.setVolume(this.volume);
    }

    reset() {
      this.currentTrack = null;
      this.lastPlayback = null;
      this.autoplayBlocked = false;
      this._stopAudio();
      this._stopYouTube();
    }

    destroy() {
      clearInterval(this._progressTimer);
      clearInterval(this._driftTimer);
      this.reset();
    }
  }

  global.PlayerEngine = PlayerEngine;
})(window);
