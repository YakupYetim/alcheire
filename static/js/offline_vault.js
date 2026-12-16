    /* =========================================================================
     * OFFLINE PWA SERVICE WORKER & OPFS / INDEXEDDB OFFLINE VAULT
     * ========================================================================= */
    const OFFLINE_VAULT_INDEX_KEY = 'animestreamhub_offline_vault_v1';
    const OFFLINE_VAULT_QUEUE_KEY = 'animestreamhub_offline_vault_queue_v1';
    const OFFLINE_VAULT_PARTIALS_KEY = 'animestreamhub_offline_vault_partials_v1';
    const OFFLINE_VAULT_OPFS_DIR = 'ash_offline_vault';
    const OFFLINE_VAULT_IDB_NAME = 'ash_offline_vault_idb';
    const OFFLINE_VAULT_IDB_VERSION = 2;
    const OFFLINE_VAULT_IDB_STORE = 'episodes';
    const OFFLINE_VAULT_IDB_CHUNKS_STORE = 'chunks';
    const VAULT_CHUNK_SIZE = 4 * 1024 * 1024;
    let offlineVaultIndex = {};
    let vaultDownloadQueue = [];
    let vaultPartialsIndex = {};
    let activeVaultVideoObjectUrl = null;
    let activeVaultSubtitleObjectUrls = [];
    let currentVaultLoadToken = 0;
    let activeVaultAbortController = null;
    let activeVaultWorker = null;
    let activeVaultWorkerReject = null;
    let activeVaultDownloadEpId = null;
    let isVaultTransferActive = false;
    let userCancelledVaultDownload = false;
    const perEpisodeCancelRequests = new Map();
    let activeVaultWakeLock = null;
    let vaultKeepAliveAudioEl = null;
    let vaultKeepAliveAudioUrl = null;
    let vaultKeepAliveDesired = false;
    let vaultKeepAlivePendingGesture = false;
    let vaultKeepAliveWebLockRelease = null;
    let vaultKeepAliveLastMeta = { label: '', loaded: 0, total: 0 };
    let lastVaultMediaSessionUpdateTs = 0;
    let lastVaultBytesReceivedAt = 0;
    let vaultReconnectTimer = null;
    let vaultReconnectInFlight = false;
    let vaultWaitingForReconnect = false;
    let vaultModalPollTimer = null;
    const activeVaultWaiters = {};
    let deferredPwaInstallPrompt = null;

    function persistVaultQueue() {
      try {
        localStorage.setItem(OFFLINE_VAULT_QUEUE_KEY, JSON.stringify(vaultDownloadQueue));
      } catch (e) {}
    }

    function persistVaultPartials() {
      try {
        localStorage.setItem(OFFLINE_VAULT_PARTIALS_KEY, JSON.stringify(vaultPartialsIndex));
      } catch (e) {}
    }

    function getVaultPartial(epId) {
      if (!epId || !vaultPartialsIndex || typeof vaultPartialsIndex !== 'object') return null;
      return vaultPartialsIndex[epId] || null;
    }

    function setVaultPartial(epId, patch) {
      if (!epId) return;
      if (!vaultPartialsIndex || typeof vaultPartialsIndex !== 'object') vaultPartialsIndex = {};
      const prev = vaultPartialsIndex[epId] || {};
      vaultPartialsIndex[epId] = Object.assign({}, prev, patch, { updatedAt: Date.now() });
      persistVaultPartials();
    }

    function clearVaultPartial(epId) {
      if (!epId || !vaultPartialsIndex || !vaultPartialsIndex[epId]) return;
      delete vaultPartialsIndex[epId];
      persistVaultPartials();
    }

    function isEpisodeInVaultQueue(epId) {
      return Boolean(epId && vaultDownloadQueue.some(item => item.epId === epId));
    }

    function resolveVaultWaiters(epId, success) {
      const waiters = activeVaultWaiters[epId];
      if (Array.isArray(waiters) && waiters.length > 0) {
        delete activeVaultWaiters[epId];
        waiters.forEach(fn => {
          try { fn(Boolean(success)); } catch (e) {}
        });
      }
    }

    async function acquireVaultWakeLock() {
      if (activeVaultWakeLock) return;
      if ('wakeLock' in navigator && navigator.wakeLock && typeof navigator.wakeLock.request === 'function') {
        try {
          activeVaultWakeLock = await navigator.wakeLock.request('screen');
          activeVaultWakeLock.addEventListener('release', () => {
            activeVaultWakeLock = null;
          });
        } catch (e) {
          activeVaultWakeLock = null;
        }
      }
    }

    async function releaseVaultWakeLock() {
      if (!activeVaultWakeLock) return;
      try { await activeVaultWakeLock.release(); } catch (e) {}
      activeVaultWakeLock = null;
    }

    function buildSubAudibleKeepAliveWavUrl() {
      if (vaultKeepAliveAudioUrl) return vaultKeepAliveAudioUrl;
      try {
        const sampleRate = 8000;
        const durationSec = 10;
        const numSamples = sampleRate * durationSec;
        const dataSize = numSamples * 2;
        const buffer = new ArrayBuffer(44 + dataSize);
        const view = new DataView(buffer);
        const writeStr = (offset, str) => {
          for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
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
        const fadeSamples = 800;
        const freq = 24;
        const peak = 1;
        for (let i = 0; i < numSamples; i++) {
          let env = 1.0;
          if (i < fadeSamples) env = i / fadeSamples;
          else if (i >= numSamples - fadeSamples) env = (numSamples - i) / fadeSamples;
          const sample = Math.round(Math.sin(2 * Math.PI * freq * (i / sampleRate)) * peak * env);
          view.setInt16(44 + i * 2, sample, true);
        }
        vaultKeepAliveAudioUrl = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
        return vaultKeepAliveAudioUrl;
      } catch (e) {
        return '';
      }
    }

    function ensureVaultKeepAliveAudioElement() {
      if (vaultKeepAliveAudioEl) return vaultKeepAliveAudioEl;
      const srcUrl = buildSubAudibleKeepAliveWavUrl();
      if (!srcUrl) return null;
      const audio = document.createElement('audio');
      audio.src = srcUrl;
      audio.loop = true;
      audio.preload = 'auto';
      audio.muted = false;
      audio.volume = 0.28;
      audio.setAttribute('playsinline', '');
      audio.setAttribute('aria-hidden', 'true');
      audio.style.display = 'none';
      audio.addEventListener('pause', () => {
        if (vaultKeepAliveDesired && !userCancelledVaultDownload && !isMainVideoActivelyPlaying() && !audio.muted) {
          setTimeout(() => {
            if (vaultKeepAliveDesired && !userCancelledVaultDownload && !isMainVideoActivelyPlaying() && audio.paused && !audio.muted) {
              audio.play().catch(() => {});
            }
          }, 250);
        }
      });
      if (document.body) {
        document.body.appendChild(audio);
      }
      vaultKeepAliveAudioEl = audio;
      return audio;
    }

    function isMainVideoActivelyPlaying() {
      const vid = (typeof video !== 'undefined' && video) ? video : document.getElementById('mainVideo');
      return Boolean(vid && !vid.paused && !vid.ended);
    }

    function bindVaultDownloadMediaSessionHandlers() {
      if (!('mediaSession' in navigator)) return;
      const safeSet = (action, fn) => {
        try { navigator.mediaSession.setActionHandler(action, fn); } catch (_) {}
      };
      safeSet('play', () => {
        if (vaultKeepAliveDesired && vaultKeepAliveAudioEl && !isMainVideoActivelyPlaying()) {
          vaultKeepAliveAudioEl.play().catch(() => {});
        }
      });
      safeSet('pause', () => {
        if (vaultKeepAliveDesired && vaultKeepAliveAudioEl && !isMainVideoActivelyPlaying()) {
          vaultKeepAliveAudioEl.play().catch(() => {});
        }
      });
      safeSet('stop', () => {
        cancelActiveVaultDownload();
      });
    }

    function updateVaultDownloadMediaSession(label, loadedBytes, totalBytes, forceNow = false) {
      vaultKeepAliveLastMeta = {
        label: label || vaultKeepAliveLastMeta.label || t('vault.offline_dl'),
        loaded: Math.max(0, Number(loadedBytes || 0)),
        total: Math.max(0, Number(totalBytes || 0))
      };
      if (!vaultKeepAliveDesired || isMainVideoActivelyPlaying() || !('mediaSession' in navigator)) return;
      const now = Date.now();
      if (!forceNow && (now - lastVaultMediaSessionUpdateTs) < 900) return;
      lastVaultMediaSessionUpdateTs = now;
      try {
        if (typeof MediaMetadata === 'function') {
          const l = vaultKeepAliveLastMeta.loaded;
          const total = vaultKeepAliveLastMeta.total;
          const pctStr = total > 0 ? (Math.min(100, Math.round((l / total) * 100)) + '% • ') : '';
          const bytesTxt = total > 0
            ? (formatVaultBytes(l) + ' / ' + formatVaultBytes(total))
            : t('vault.downloaded_bytes', { size: formatVaultBytes(l) });
          navigator.mediaSession.metadata = new MediaMetadata({
            title: vaultKeepAliveLastMeta.label,
            artist: t('vault.downloading_artist'),
            album: pctStr + bytesTxt,
            artwork: [
              { src: window.location.origin + '/api/pwa-icon-192.png', sizes: '192x192', type: 'image/png' },
              { src: window.location.origin + '/api/pwa-icon-512.png', sizes: '512x512', type: 'image/png' }
            ]
          });
        }
        navigator.mediaSession.playbackState = 'playing';
        if (typeof navigator.mediaSession.setPositionState === 'function') {
          const dur = vaultKeepAliveLastMeta.total > 0 ? vaultKeepAliveLastMeta.total : 100;
          const pos = vaultKeepAliveLastMeta.total > 0
            ? Math.min(dur, Math.max(0, vaultKeepAliveLastMeta.loaded))
            : 0;
          navigator.mediaSession.setPositionState({ duration: dur, playbackRate: 1, position: pos });
        }
      } catch (e) {}
    }

    function acquireVaultWebLock() {
      if (vaultKeepAliveWebLockRelease) return;
      if (navigator && navigator.locks && typeof navigator.locks.request === 'function') {
        try {
          navigator.locks.request('ash-vault-download', { mode: 'exclusive' }, () => new Promise((resolve) => {
            vaultKeepAliveWebLockRelease = () => {
              vaultKeepAliveWebLockRelease = null;
              resolve();
            };
          })).catch(() => {});
        } catch (e) {}
      }
    }

    function releaseVaultWebLock() {
      if (typeof vaultKeepAliveWebLockRelease === 'function') {
        try { vaultKeepAliveWebLockRelease(); } catch (e) {}
      }
      vaultKeepAliveWebLockRelease = null;
    }

    function attachVaultKeepAliveGestureRetry() {
      if (vaultKeepAlivePendingGesture) return;
      vaultKeepAlivePendingGesture = true;
      const retryFn = () => {
        vaultKeepAlivePendingGesture = false;
        window.removeEventListener('pointerdown', retryFn, true);
        window.removeEventListener('keydown', retryFn, true);
        if (vaultKeepAliveDesired) {
          primeVaultBackgroundKeepAlive();
        }
      };
      window.addEventListener('pointerdown', retryFn, { capture: true, once: true });
      window.addEventListener('keydown', retryFn, { capture: true, once: true });
    }

    function primeVaultBackgroundKeepAlive() {
      vaultKeepAliveDesired = true;
      acquireVaultWebLock();
      acquireVaultWakeLock();
      const audio = ensureVaultKeepAliveAudioElement();
      if (audio) {
        if (!isMainVideoActivelyPlaying()) {
          audio.muted = false;
          audio.volume = 0.28;
          try {
            const playPromise = audio.play();
            if (playPromise && typeof playPromise.then === 'function') {
              playPromise.then(() => {
                bindVaultDownloadMediaSessionHandlers();
                updateVaultDownloadMediaSession(vaultKeepAliveLastMeta.label, vaultKeepAliveLastMeta.loaded, vaultKeepAliveLastMeta.total, true);
              }).catch(() => {
                attachVaultKeepAliveGestureRetry();
              });
            }
          } catch (e) {
            attachVaultKeepAliveGestureRetry();
          }
        } else if (audio.paused) {
          // Bless the audio element inside this user gesture so background handoff succeeds when video pauses
          try {
            audio.muted = true;
            const unlockPromise = audio.play();
            if (unlockPromise && typeof unlockPromise.then === 'function') {
              unlockPromise.then(() => {
                if (isMainVideoActivelyPlaying()) {
                  try { audio.pause(); } catch (_) {}
                }
                audio.muted = false;
                audio.volume = 0.28;
                if (vaultKeepAliveDesired && !isMainVideoActivelyPlaying() && audio.paused) {
                  audio.play().catch(() => attachVaultKeepAliveGestureRetry());
                  bindVaultDownloadMediaSessionHandlers();
                  updateVaultDownloadMediaSession(vaultKeepAliveLastMeta.label, vaultKeepAliveLastMeta.loaded, vaultKeepAliveLastMeta.total, true);
                }
              }).catch(() => {
                audio.muted = false;
                audio.volume = 0.28;
                attachVaultKeepAliveGestureRetry();
              });
            }
          } catch (e) {
            audio.muted = false;
            audio.volume = 0.28;
            attachVaultKeepAliveGestureRetry();
          }
        }
      }
      if (!isMainVideoActivelyPlaying()) {
        bindVaultDownloadMediaSessionHandlers();
        updateVaultDownloadMediaSession(vaultKeepAliveLastMeta.label, vaultKeepAliveLastMeta.loaded, vaultKeepAliveLastMeta.total, true);
      }
    }

    function handleMainVideoPlayForVaultKeepAlive() {
      if (vaultKeepAliveAudioEl && !vaultKeepAliveAudioEl.paused) {
        try { vaultKeepAliveAudioEl.pause(); } catch (e) {}
      }
    }

    function handleMainVideoPauseForVaultKeepAlive() {
      if (!vaultKeepAliveDesired || isMainVideoActivelyPlaying()) return;
      const audio = ensureVaultKeepAliveAudioElement();
      if (audio && audio.paused) {
        audio.muted = false;
        audio.volume = 0.28;
        try {
          const p = audio.play();
          if (p && typeof p.catch === 'function') p.catch(() => attachVaultKeepAliveGestureRetry());
        } catch (e) {}
      }
      bindVaultDownloadMediaSessionHandlers();
      updateVaultDownloadMediaSession(vaultKeepAliveLastMeta.label, vaultKeepAliveLastMeta.loaded, vaultKeepAliveLastMeta.total, true);
    }

    function revokeVaultKeepAliveAudio() {
      if (vaultKeepAliveAudioEl) {
        try {
          vaultKeepAliveAudioEl.pause();
          vaultKeepAliveAudioEl.currentTime = 0;
          vaultKeepAliveAudioEl.removeAttribute('src');
          vaultKeepAliveAudioEl.load();
        } catch (e) {}
        try { vaultKeepAliveAudioEl.remove(); } catch (e) {}
        vaultKeepAliveAudioEl = null;
      }
      if (vaultKeepAliveAudioUrl) {
        try { URL.revokeObjectURL(vaultKeepAliveAudioUrl); } catch (e) {}
        vaultKeepAliveAudioUrl = null;
      }
    }

    if (typeof window !== 'undefined' && !window.__ashVaultPagehideHooked) {
      window.__ashVaultPagehideHooked = true;
      window.addEventListener('pagehide', () => {
        revokeVaultKeepAliveAudio();
      });
    }

    function stopVaultBackgroundKeepAlive() {
      vaultKeepAliveDesired = false;
      vaultKeepAlivePendingGesture = false;
      releaseVaultWebLock();
      releaseVaultWakeLock();
      revokeVaultKeepAliveAudio();
      if (typeof initMediaSessionHandlers === 'function') {
        initMediaSessionHandlers();
      }
      if (typeof currentEpisode !== 'undefined' && currentEpisode && typeof updateMediaSessionMetadata === 'function') {
        updateMediaSessionMetadata();
        if (typeof updateMediaSessionPlaybackState === 'function') updateMediaSessionPlaybackState();
      } else if ('mediaSession' in navigator) {
        try { navigator.mediaSession.playbackState = 'none'; } catch (e) {}
      }
    }

    function stopVaultReconnectLoop() {
      vaultWaitingForReconnect = false;
      vaultReconnectInFlight = false;
      if (vaultReconnectTimer) {
        clearTimeout(vaultReconnectTimer);
        vaultReconnectTimer = null;
      }
    }

    function startVaultReconnectLoop() {
      if (userCancelledVaultDownload || vaultDownloadQueue.length === 0) {
        stopVaultReconnectLoop();
        return;
      }
      vaultWaitingForReconnect = true;
      if (vaultReconnectTimer) return;
      const startedAt = Date.now();
      const first = vaultDownloadQueue[0];
      if (first) {
        const partial = getVaultPartial(first.epId);
        const loaded = Number(partial?.downloadedBytes || 0);
        const total = Number(partial?.totalBytes || first.sizeBytes || 0);
        const label = t('vault.reconnecting', { anime: first.animeTitle || 'Anime', ep: first.episodeNumber || 1 });
        setVaultProgressUI(true, label, loaded, total);
      }
      const scheduleNextTick = () => {
        if (!vaultWaitingForReconnect || userCancelledVaultDownload || vaultDownloadQueue.length === 0) {
          stopVaultReconnectLoop();
          return;
        }
        vaultReconnectTimer = setTimeout(async () => {
          vaultReconnectTimer = null;
          if (!vaultWaitingForReconnect || userCancelledVaultDownload || vaultDownloadQueue.length === 0) {
            stopVaultReconnectLoop();
            stopVaultBackgroundKeepAlive();
            return;
          }
          if (isVaultTransferActive || vaultReconnectInFlight) {
            scheduleNextTick();
            return;
          }
          if (document.hidden && (Date.now() - startedAt) > 1200000) {
            stopVaultBackgroundKeepAlive();
          }
          vaultReconnectInFlight = true;
          try {
            const ok = await checkServerReachable(3500);
            applyVaultConnectionStatUI(ok);
            if (ok && vaultWaitingForReconnect && !userCancelledVaultDownload && vaultDownloadQueue.length > 0) {
              stopVaultReconnectLoop();
              processVaultDownloadQueue();
              return;
            }
          } finally {
            vaultReconnectInFlight = false;
          }
          scheduleNextTick();
        }, 4000);
      };
      scheduleNextTick();
    }

    function toAbsoluteDownloadUrl(url) {
      if (!url) return '';
      try {
        return new URL(url, window.location.origin).href;
      } catch (e) {
        return url;
      }
    }

    function ensureDownloadUrlParam(url) {
      if (!url) return '';
      const withParam = /[?&]download=1\b/.test(url) ? url : (url + (url.includes('?') ? '&' : '?') + 'download=1');
      return toAbsoluteDownloadUrl(withParam);
    }

    function parseTotalBytesFromHeaders(resp, fallbackLoaded = 0) {
      const cr = resp.headers.get('content-range') || '';
      const crMatch = cr.match(/\/(\d+)\s*$/);
      if (crMatch) {
        return parseInt(crMatch[1], 10) || fallbackLoaded;
      }
      const cl = parseInt(resp.headers.get('content-length') || '0', 10) || 0;
      return fallbackLoaded + cl;
    }

    function resumePendingVaultQueueIfReady() {
      if (vaultDownloadQueue.length > 0 && !isVaultTransferActive && !userCancelledVaultDownload && navigator.onLine !== false) {
        stopVaultReconnectLoop();
        processVaultDownloadQueue();
      }
    }

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredPwaInstallPrompt = e;
      const btn = document.getElementById('pwaInstallMobileBtn');
      if (btn) btn.classList.remove('hidden');
    });

    window.addEventListener('appinstalled', () => {
      deferredPwaInstallPrompt = null;
      const btn = document.getElementById('pwaInstallMobileBtn');
      if (btn) btn.classList.add('hidden');
      showFloatingToast(t('vault.pwa_installed'), 3000, 'phone');
    });

    async function triggerPwaInstallPrompt() {
      if (!deferredPwaInstallPrompt) {
        showFloatingToast(t('vault.pwa_install_hint'));
        return;
      }
      try {
        deferredPwaInstallPrompt.prompt();
        const choice = await deferredPwaInstallPrompt.userChoice;
        if (choice && choice.outcome === 'accepted') {
          deferredPwaInstallPrompt = null;
        }
      } catch (e) {}
    }

    function registerOfflineServiceWorker() {
      if (!('serviceWorker' in navigator)) return;
      const proto = window.location.protocol;
      if (proto !== 'http:' && proto !== 'https:') return;
      if (!window.__ashSwControllerHooked) {
        window.__ashSwControllerHooked = true;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
          if (typeof checkHealthStats === 'function') checkHealthStats();
          if (typeof refreshOfflineVaultConnectionStat === 'function') refreshOfflineVaultConnectionStat();
        });
      }
      navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).then((reg) => {
        if (reg && typeof reg.update === 'function') {
          reg.update().catch(() => {});
        }
      }).catch((err) => {
        console.debug('Service Worker registration skipped (secure context may be required):', err && err.message ? err.message : err);
      });
    }

    async function forceRefreshServerAndVaultStat() {
      const statEl = document.getElementById('vaultConnectionStat');
      if (statEl) {
        statEl.textContent = t('vault.checking_conn');
        statEl.className = 'text-xs font-semibold text-zinc-300 mt-1';
      }
      const ok = await checkServerReachable(4000);
      applyVaultConnectionStatUI(ok);
      if (ok) {
        updateConnectivityBadge(true);
        fetchLiveLibrary();
        if (typeof resumePendingVaultQueueIfReady === 'function') {
          resumePendingVaultQueueIfReady();
        }
        showFloatingToast(t('vault.conn_online_toast'), 3000, 'check');
      } else {
        showFloatingToast(t('vault.conn_offline_toast'), 3000, 'alert');
      }
    }

    async function resetOfflineAppShellCache() {
      // Clears only SW/app-shell caches; keeps OPFS/IDB offline vault videos and watch history intact
      try {
        if ('caches' in window && typeof caches.keys === 'function') {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
        }
        if ('serviceWorker' in navigator && typeof navigator.serviceWorker.getRegistrations === 'function') {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
        }
      } catch (e) {}
      const url = new URL(window.location.href);
      url.searchParams.set('_refresh', String(Date.now()));
      window.location.replace(url.toString());
    }

    function toggleAppFullscreen() {
      const root = document.documentElement;
      if (!document.fullscreenElement) {
        if (root.requestFullscreen) {
          root.requestFullscreen().catch(() => {
            showFloatingToast(t('vault.fullscreen_err'));
          });
        }
      } else {
        if (document.exitFullscreen) {
          document.exitFullscreen().catch(() => {});
        }
      }
    }

    function normalizeMatchToken(str) {
      return String(str || '').toLowerCase()
        .replace(/\.[^.]+$/, '')
        .replace(/[sS]\d{1,2}[\s._-]*[eE]\d{1,3}/g, ' ')
        .replace(/\b(1080p|720p|480p|h264|x264|x265|hevc|mp4|mkv|webm|tr|sub|dub)\b/g, ' ')
        .replace(/[^a-z0-9çğıöşü]+/g, ' ')
        .trim();
    }

    function matchAnimeFromText(rawText) {
      const hay = normalizeMatchToken(rawText);
      if (!hay) return null;
      const pool = [];
      if (Array.isArray(libraryCatalog)) pool.push(...libraryCatalog);
      if (Array.isArray(FALLBACK_ANIMES)) {
        FALLBACK_ANIMES.forEach(fa => {
          if (!pool.some(p => p.id === fa.id)) pool.push(fa);
        });
      }
      let bestAnime = null;
      let bestScore = 0;
      pool.forEach(anime => {
        const candidates = [anime.title, anime.originalTitle, anime.folderName, String(anime.id || '').replace(/-/g, ' ')];
        candidates.forEach(c => {
          const tok = normalizeMatchToken(c);
          if (tok.length >= 3 && hay.includes(tok) && tok.length > bestScore) {
            bestScore = tok.length;
            bestAnime = anime;
          }
        });
      });
      return bestAnime;
    }

    function reconcileImportedVaultEntries() {
      if (!offlineVaultIndex || typeof offlineVaultIndex !== 'object') return false;
      let changed = false;
      Object.keys(offlineVaultIndex).forEach(epKey => {
        const meta = offlineVaultIndex[epKey];
        if (!meta) return;
        const isGeneric = (meta.animeId === 'local-vault' || String(epKey).startsWith('localvault-'));
        if (!isGeneric) return;
        const matchedAnime = matchAnimeFromText((meta.epTitle || '') + ' ' + (meta.animeTitle || ''));
        if (!matchedAnime) return;
        const season = Number(meta.seasonNumber || 1);
        const epNum = Number(meta.episodeNumber || 1);
        const padS = String(season).padStart(2, '0');
        const padE = String(epNum).padStart(2, '0');
        const cachedEps = getCachedEpisodesForAnime(matchedAnime.id);
        const exactEp = (cachedEps || []).find(e => Number(e.episodeNumber) === epNum && Number(e.seasonNumber || 1) === season)
          || (cachedEps || []).find(e => Number(e.episodeNumber) === epNum);
        const canonicalId = exactEp ? exactEp.id : `${matchedAnime.id}-s${padS}e${padE}`;
        if (canonicalId && canonicalId !== epKey && !offlineVaultIndex[canonicalId]) {
          offlineVaultIndex[canonicalId] = Object.assign({}, meta, {
            epId: canonicalId,
            fileKey: meta.fileKey || getVaultFileKey(epKey),
            animeId: matchedAnime.id,
            animeTitle: matchedAnime.title,
            seasonNumber: exactEp ? Number(exactEp.seasonNumber || season) : season,
            episodeNumber: exactEp ? Number(exactEp.episodeNumber || epNum) : epNum,
            epTitle: exactEp ? (exactEp.title || t('vault.ep_label', { ep: epNum })) : t('vault.ep_label', { ep: epNum })
          });
          delete offlineVaultIndex[epKey];
          changed = true;
        }
      });
      if (changed) {
        persistOfflineVaultIndex();
        refreshOfflineVaultUI();
      }
      return changed;
    }

    function hasOpfsSupport() {
      return typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.getDirectory === 'function';
    }

    function hasIndexedDbSupport() {
      return typeof indexedDB !== 'undefined';
    }

    function getPreferredVaultBackendLabel() {
      if (hasOpfsSupport()) return t('vault.opfs_fast');
      if (hasIndexedDbSupport()) return t('vault.idb_compat');
      return t('vault.unsupported');
    }

    function initOfflineVault() {
      try {
        const raw = localStorage.getItem(OFFLINE_VAULT_INDEX_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            offlineVaultIndex = parsed;
          }
        }
      } catch (e) {
        offlineVaultIndex = {};
      }
      try {
        const rawP = localStorage.getItem(OFFLINE_VAULT_PARTIALS_KEY);
        if (rawP) {
          const parsedP = JSON.parse(rawP);
          if (parsedP && typeof parsedP === 'object') {
            vaultPartialsIndex = parsedP;
          }
        }
      } catch (e) {
        vaultPartialsIndex = {};
      }
      Object.keys(vaultPartialsIndex).forEach(epId => {
        if (isEpisodeInOfflineVault(epId)) {
          delete vaultPartialsIndex[epId];
        }
      });
      persistVaultPartials();
      try {
        const rawQ = localStorage.getItem(OFFLINE_VAULT_QUEUE_KEY);
        if (rawQ) {
          const parsedQ = JSON.parse(rawQ);
          if (Array.isArray(parsedQ)) {
            vaultDownloadQueue = parsedQ.filter(item => item && item.epId && !isEpisodeInOfflineVault(item.epId));
          }
        }
      } catch (e) {
        vaultDownloadQueue = [];
      }
      persistVaultQueue();
      reconcileImportedVaultEntries();
      refreshOfflineVaultUI();
      refreshOfflineVaultConnectionStat();
      void runVaultPostInitGC();
      if (vaultDownloadQueue.length > 0 && navigator.onLine !== false) {
        setTimeout(() => resumePendingVaultQueueIfReady(), 800);
      }
    }

    function _extractBaseKeyFromTempOpfsName(name) {
      if (!name) return '';
      if (name.endsWith('.copying')) return name.slice(0, -8);
      const segIdx = name.indexOf('.part.seg_');
      if (segIdx !== -1) return name.slice(0, segIdx);
      if (name.endsWith('.part')) return name.slice(0, -5);
      return '';
    }

    async function _pruneOrphanedOpfsTempFiles(dir, queuedFileKeys, allowCopyTemp) {
      if (!dir || typeof dir.entries !== 'function') return;
      const toDelete = [];
      for await (const [name, handle] of dir.entries()) {
        if (!handle || handle.kind === 'directory') continue;
        if (name.endsWith('.copying')) {
          const baseKey = _extractBaseKeyFromTempOpfsName(name);
          if (!allowCopyTemp || !queuedFileKeys.has(baseKey)) {
            toDelete.push(name);
          }
          continue;
        }
        if (name.endsWith('.part') || name.includes('.part.seg_')) {
          const baseKey = _extractBaseKeyFromTempOpfsName(name);
          if (!baseKey || !queuedFileKeys.has(baseKey)) {
            toDelete.push(name);
          }
        }
      }
      for (const name of toDelete) {
        try { await dir.removeEntry(name); } catch (_) {}
      }
    }

    async function pruneOrphanedIdbChunks(queuedEpIds) {
      if (!hasIndexedDbSupport()) return;
      try {
        await _withVaultIdbTx(OFFLINE_VAULT_IDB_CHUNKS_STORE, 'readwrite', (tx, store, resolve, reject) => {
          const req = store.openCursor();
          req.onsuccess = () => {
            const cursor = req.result;
            if (!cursor) return;
            const keyStr = String(cursor.key || '');
            const sepIdx = keyStr.lastIndexOf('::');
            const epId = sepIdx > 0 ? keyStr.slice(0, sepIdx) : '';
            if (!epId || isEpisodeInOfflineVault(epId) || !queuedEpIds.has(epId)) {
              try { cursor.delete(); } catch (_) {}
            }
            cursor.continue();
          };
          req.onerror = () => reject(req.error || new Error(t('vault.idb_chunk_read_err')));
          tx.oncomplete = () => resolve();
        });
      } catch (e) {}
    }

    async function runVaultPostInitGC() {
      const queuedEpIds = new Set();
      const queuedFileKeys = new Set();
      if (activeVaultDownloadEpId) {
        queuedEpIds.add(activeVaultDownloadEpId);
        const ap = getVaultPartial(activeVaultDownloadEpId);
        queuedFileKeys.add((ap && ap.fileKey) || getVaultFileKey(activeVaultDownloadEpId));
      }
      (vaultDownloadQueue || []).forEach(item => {
        if (!item || !item.epId) return;
        queuedEpIds.add(item.epId);
        const p = getVaultPartial(item.epId);
        queuedFileKeys.add((p && p.fileKey) || getVaultFileKey(item.epId));
      });

      let partialsChanged = false;
      Object.keys(vaultPartialsIndex || {}).forEach(epId => {
        if (isEpisodeInOfflineVault(epId) || !queuedEpIds.has(epId)) {
          delete vaultPartialsIndex[epId];
          partialsChanged = true;
        }
      });
      if (partialsChanged) persistVaultPartials();

      if (hasOpfsSupport()) {
        try {
          const root = await navigator.storage.getDirectory();
          await _pruneOrphanedOpfsTempFiles(root, queuedFileKeys, isVaultTransferActive);
          const dir = await root.getDirectoryHandle(OFFLINE_VAULT_OPFS_DIR, { create: true });
          await _pruneOrphanedOpfsTempFiles(dir, queuedFileKeys, isVaultTransferActive);
        } catch (e) {}
      }

      await pruneOrphanedIdbChunks(queuedEpIds);
    }

    function persistOfflineVaultIndex() {
      try {
        localStorage.setItem(OFFLINE_VAULT_INDEX_KEY, JSON.stringify(offlineVaultIndex));
      } catch (e) {}
    }

    function isEpisodeInOfflineVault(epId) {
      return Boolean(epId && offlineVaultIndex && offlineVaultIndex[epId]);
    }

    function formatVaultBytes(bytes) {
      const b = Math.max(0, Number(bytes || 0));
      if (b < 1024 * 1024) return (b / 1024).toFixed(0) + ' KB';
      if (b < 1024 * 1024 * 1024) return (b / (1024 * 1024)).toFixed(1) + ' MB';
      return (b / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
    }

    function getVaultFileKey(epId) {
      return String(epId || '').replace(/[^a-zA-Z0-9._-]/g, '_') + '.mp4';
    }

    async function getOpfsVaultDir() {
      const root = await navigator.storage.getDirectory();
      return await root.getDirectoryHandle(OFFLINE_VAULT_OPFS_DIR, { create: true });
    }

    let _cachedVaultDbPromise = null;

    function _invalidateCachedVaultDb() {
      _cachedVaultDbPromise = null;
    }

    function _getCachedVaultDb() {
      if (_cachedVaultDbPromise) return _cachedVaultDbPromise;
      _cachedVaultDbPromise = new Promise((resolve, reject) => {
        if (!hasIndexedDbSupport()) {
          _cachedVaultDbPromise = null;
          reject(new Error(t('vault.unsupported')));
          return;
        }
        let req;
        try {
          req = indexedDB.open(OFFLINE_VAULT_IDB_NAME, OFFLINE_VAULT_IDB_VERSION);
        } catch (openErr) {
          _cachedVaultDbPromise = null;
          reject(openErr);
          return;
        }
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(OFFLINE_VAULT_IDB_STORE)) {
            db.createObjectStore(OFFLINE_VAULT_IDB_STORE);
          }
          if (!db.objectStoreNames.contains(OFFLINE_VAULT_IDB_CHUNKS_STORE)) {
            db.createObjectStore(OFFLINE_VAULT_IDB_CHUNKS_STORE);
          }
        };
        let settled = false;
        req.onsuccess = () => {
          const db = req.result;
          if (settled) {
            try { db.close(); } catch (_) {}
            return;
          }
          settled = true;
          db.onclose = () => { _invalidateCachedVaultDb(); };
          db.onversionchange = () => {
            _invalidateCachedVaultDb();
            try { db.close(); } catch (_) {}
          };
          resolve(db);
        };
        req.onerror = () => {
          if (settled) return;
          settled = true;
          _invalidateCachedVaultDb();
          reject(req.error || new Error(t('vault.idb_open_err')));
        };
        req.onblocked = () => {
          if (settled) return;
          settled = true;
          _invalidateCachedVaultDb();
          reject(new Error(t('vault.idb_open_err')));
        };
      });
      return _cachedVaultDbPromise;
    }

    function openVaultIdb() {
      return _getCachedVaultDb();
    }

    async function _withVaultIdbTx(storeName, mode, executor) {
      let db = await _getCachedVaultDb();
      let tx;
      try {
        tx = db.transaction(storeName, mode);
      } catch (err) {
        if (err && err.name === 'InvalidStateError') {
          _invalidateCachedVaultDb();
          db = await _getCachedVaultDb();
          tx = db.transaction(storeName, mode);
        } else {
          throw err;
        }
      }
      return await new Promise((resolve, reject) => {
        let settled = false;
        const done = (val) => {
          if (settled) return;
          settled = true;
          resolve(val);
        };
        const fail = (err) => {
          if (settled) return;
          settled = true;
          reject(err);
        };
        tx.onabort = () => fail(tx.error || new DOMException('Transaction aborted', 'AbortError'));
        tx.onerror = () => fail(tx.error || new Error(mode === 'readonly' ? t('vault.idb_read_err') : t('vault.idb_write_err')));
        try {
          executor(tx, tx.objectStore(storeName), done, fail);
        } catch (execErr) {
          fail(execErr);
        }
      });
    }

    async function putBlobInIdb(key, blob) {
      return await _withVaultIdbTx(OFFLINE_VAULT_IDB_STORE, 'readwrite', (tx, store, resolve) => {
        store.put(blob, key);
        tx.oncomplete = () => resolve();
      });
    }

    async function getBlobFromIdb(key) {
      return await _withVaultIdbTx(OFFLINE_VAULT_IDB_STORE, 'readonly', (tx, store, resolve, reject) => {
        const req = store.get(key);
        let result = null;
        req.onsuccess = () => { result = req.result || null; };
        req.onerror = () => reject(req.error || new Error(t('vault.idb_read_err')));
        tx.oncomplete = () => resolve(result);
      });
    }

    async function deleteBlobFromIdb(key) {
      return await _withVaultIdbTx(OFFLINE_VAULT_IDB_STORE, 'readwrite', (tx, store, resolve) => {
        store.delete(key);
        tx.oncomplete = () => resolve();
      });
    }

    function makeIdbChunkKey(epId, offset) {
      return epId + '::' + String(Math.max(0, Math.floor(offset))).padStart(14, '0');
    }

    async function putChunkInIdb(epId, offset, blob) {
      return await _withVaultIdbTx(OFFLINE_VAULT_IDB_CHUNKS_STORE, 'readwrite', (tx, store, resolve) => {
        store.put(blob, makeIdbChunkKey(epId, offset));
        tx.oncomplete = () => resolve();
      });
    }

    async function getIdbChunksMetaForEpisode(epId) {
      if (!hasIndexedDbSupport() || !epId) return [];
      return await _withVaultIdbTx(OFFLINE_VAULT_IDB_CHUNKS_STORE, 'readonly', (tx, store, resolve, reject) => {
        const items = [];
        const range = IDBKeyRange.bound(epId + '::', epId + '::\uffff');
        const req = store.openCursor(range);
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            const key = String(cursor.key || '');
            const offPart = key.slice(epId.length + 2);
            const offset = parseInt(offPart, 10);
            const val = cursor.value;
            const size = val ? (val.size || val.byteLength || 0) : 0;
            if (!Number.isNaN(offset) && size > 0) {
              items.push({ key, offset, size });
            }
            cursor.continue();
          } else {
            items.sort((a, b) => a.offset - b.offset);
          }
        };
        req.onerror = () => reject(req.error || new Error(t('vault.idb_chunk_read_err')));
        tx.oncomplete = () => resolve(items);
      });
    }

    async function getAllChunkBlobsFromIdb(epId) {
      return await _withVaultIdbTx(OFFLINE_VAULT_IDB_CHUNKS_STORE, 'readonly', (tx, store, resolve, reject) => {
        const chunks = [];
        const range = IDBKeyRange.bound(epId + '::', epId + '::\uffff');
        const req = store.openCursor(range);
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            const key = String(cursor.key || '');
            const offset = parseInt(key.slice(epId.length + 2), 10) || 0;
            if (cursor.value) chunks.push({ offset, blob: cursor.value });
            cursor.continue();
          } else {
            chunks.sort((a, b) => a.offset - b.offset);
          }
        };
        req.onerror = () => reject(req.error || new Error(t('vault.idb_merge_err')));
        tx.oncomplete = () => resolve(chunks.map(c => c.blob));
      });
    }

    async function deleteChunksForEpisodeFromIdb(epId) {
      if (!hasIndexedDbSupport() || !epId) return;
      try {
        await _withVaultIdbTx(OFFLINE_VAULT_IDB_CHUNKS_STORE, 'readwrite', (tx, store, resolve) => {
          const range = IDBKeyRange.bound(epId + '::', epId + '::\uffff');
          store.delete(range);
          tx.oncomplete = () => resolve();
        });
      } catch (e) {}
    }

    async function removeOpfsPartsAndSegments(dir, baseKey) {
      if (!dir || !baseKey) return;
      const partName = baseKey + '.part';
      const segPrefix = partName + '.seg_';
      try { await dir.removeEntry(partName); } catch (_) {}
      try {
        if (typeof dir.entries === 'function') {
          const toDelete = [];
          for await (const [name] of dir.entries()) {
            if (name === partName || name.startsWith(segPrefix)) {
              toDelete.push(name);
            }
          }
          for (const name of toDelete) {
            try { await dir.removeEntry(name); } catch (_) {}
          }
        }
      } catch (_) {}
    }

    async function cleanupPartialDataForEpisode(epId, explicitFileKey) {
      if (!epId) return;
      const partial = getVaultPartial(epId);
      const baseKey = explicitFileKey || (partial && partial.fileKey) || getVaultFileKey(epId);
      clearVaultPartial(epId);
      if (hasOpfsSupport()) {
        try {
          const dir = await getOpfsVaultDir();
          if (baseKey) {
            await removeOpfsPartsAndSegments(dir, baseKey);
          }
          const canonicalKey = getVaultFileKey(epId);
          if (canonicalKey && canonicalKey !== baseKey) {
            await removeOpfsPartsAndSegments(dir, canonicalKey);
          }
        } catch (e) {}
      }
      await deleteChunksForEpisodeFromIdb(epId);
    }

    async function saveVaultSubtitles(epId, fileKey, subs) {
      if (!epId || !Array.isArray(subs) || subs.length === 0) return false;
      const key = (fileKey || getVaultFileKey(epId)) + '__subs';
      if (hasIndexedDbSupport()) {
        try {
          const blob = new Blob([JSON.stringify(subs)], { type: 'application/json' });
          await putBlobInIdb(key, blob);
          return true;
        } catch (e) {}
      }
      if (offlineVaultIndex && offlineVaultIndex[epId]) {
        offlineVaultIndex[epId].inlineSubtitles = subs;
        persistOfflineVaultIndex();
        return true;
      }
      return false;
    }

    async function loadVaultSubtitles(epId) {
      if (!epId) return [];
      const meta = offlineVaultIndex && offlineVaultIndex[epId];
      if (meta && Array.isArray(meta.inlineSubtitles) && meta.inlineSubtitles.length > 0) {
        return meta.inlineSubtitles;
      }
      const key = ((meta && meta.fileKey) ? meta.fileKey : getVaultFileKey(epId)) + '__subs';
      if (hasIndexedDbSupport()) {
        try {
          const blob = await getBlobFromIdb(key);
          if (blob && typeof blob.text === 'function') {
            const parsed = JSON.parse(await blob.text());
            if (Array.isArray(parsed)) return parsed;
          }
        } catch (e) {}
      }
      return [];
    }

    async function loadEpisodeBlobFromVault(epId) {
      const meta = offlineVaultIndex[epId];
      if (!meta) return null;
      const key = (meta && meta.fileKey) ? meta.fileKey : getVaultFileKey(epId);
      if (meta.storageBackend === 'opfs' && hasOpfsSupport()) {
        try {
          const dir = await getOpfsVaultDir();
          const fh = await dir.getFileHandle(key, { create: false });
          return await fh.getFile();
        } catch (e) {
          // Try IDB fallback just in case
        }
      }
      if (hasIndexedDbSupport()) {
        try {
          const blob = await getBlobFromIdb(key);
          if (blob) return blob;
        } catch (e) {}
      }
      if (hasOpfsSupport()) {
        try {
          const dir = await getOpfsVaultDir();
          const fh = await dir.getFileHandle(key, { create: false });
          return await fh.getFile();
        } catch (e) {}
      }
      return null;
    }

    async function removeEpisodeFromOfflineVault(epId, silent = false) {
      const meta = offlineVaultIndex[epId];
      if (!meta) return;
      const key = (meta && meta.fileKey) ? meta.fileKey : getVaultFileKey(epId);
      const baseKey = getVaultFileKey(epId);
      if (hasOpfsSupport()) {
        let dir = null;
        try {
          dir = await getOpfsVaultDir();
        } catch (_) {}
        if (dir) {
          try { await dir.removeEntry(key); } catch (_) {}
          if (baseKey && baseKey !== key) {
            try { await dir.removeEntry(baseKey); } catch (_) {}
          }
        }
      }
      if (hasIndexedDbSupport()) {
        try { await deleteBlobFromIdb(key); } catch (_) {}
        try { await deleteBlobFromIdb(key + '__subs'); } catch (_) {}
        if (baseKey && baseKey !== key) {
          try { await deleteBlobFromIdb(baseKey); } catch (_) {}
          try { await deleteBlobFromIdb(baseKey + '__subs'); } catch (_) {}
        }
      }
      try { await cleanupPartialDataForEpisode(epId, key); } catch (_) {}
      delete offlineVaultIndex[epId];
      persistOfflineVaultIndex();
      refreshOfflineVaultUI();
      if (currentEpisode && currentEpisode.id === epId) {
        const vaultBadgeEl = document.getElementById('offlineVaultPlaybackBadge');
        if (vaultBadgeEl) vaultBadgeEl.classList.add('hidden');
        updateWatchVaultButton();
      if (typeof renderWatchScreenshotsTab === 'function') renderWatchScreenshotsTab();
      }
      if (typeof renderEpisodePlaylist === 'function' && currentEpisodeList && currentEpisodeList.length > 0) {
        renderEpisodePlaylist();
      }
      if (!silent) {
        showFloatingToast(t('vault.removed_ep', { title: meta.epTitle || epId }));
      }
    }

    async function removeEpisodeFromOfflineVaultWithConfirm(epId, ev) {
      if (ev) ev.stopPropagation();
      const meta = offlineVaultIndex[epId];
      if (!meta) return;
      const title = meta.epTitle || t('vault.ep_label', { ep: meta.episodeNumber || 1 });
      if (!window.confirm(t('vault.confirm_remove_episode', { title }))) return;
      await removeEpisodeFromOfflineVault(epId, false);
    }

    async function removeSeriesFromOfflineVault(animeId) {
      const targets = Object.keys(offlineVaultIndex).filter(id => offlineVaultIndex[id].animeId === animeId);
      for (const id of targets) {
        await removeEpisodeFromOfflineVault(id, true);
      }
      showFloatingToast(t('vault.removed_series', { count: targets.length }), 3000, 'trash');
    }

    async function removeSeriesFromOfflineVaultWithConfirm(animeId, ev) {
      if (ev) ev.stopPropagation();
      const targets = Object.keys(offlineVaultIndex || {}).filter(id => offlineVaultIndex[id] && offlineVaultIndex[id].animeId === animeId);
      if (targets.length === 0) return;
      const firstMeta = offlineVaultIndex[targets[0]];
      const title = (firstMeta && firstMeta.animeTitle) ? firstMeta.animeTitle : String(animeId || '');
      if (!window.confirm(t('vault.confirm_remove_series', { title }))) return;
      await removeSeriesFromOfflineVault(animeId);
    }

    function updateWatchVaultButton() {
      const btn = document.getElementById('saveEpToVaultBtn');
      const icon = document.getElementById('saveEpToVaultIcon');
      const text = document.getElementById('saveEpToVaultText');
      if (!btn || !icon || !text || !currentEpisode) return;
      const inVault = isEpisodeInOfflineVault(currentEpisode.id);
      if (inVault) {
        setElementIcon(icon, 'zap', 'w-3.5 h-3.5');
        text.textContent = t('vault.btn_ready');
        btn.className = 'w-full min-h-[34px] px-3 py-1.5 rounded-lg hover:bg-emerald-500/15 text-xs font-medium text-emerald-300 flex items-center gap-2 transition text-left';
      } else {
        setElementIcon(icon, 'box', 'w-3.5 h-3.5');
        text.textContent = t('vault.btn_save');
        btn.className = 'w-full min-h-[34px] px-3 py-1.5 rounded-lg hover:bg-white/[0.07] text-xs font-medium text-accent-light flex items-center gap-2 transition text-left';
      }
    }

    function handleWatchVaultButtonClick() {
      if (!currentEpisode) return;
      if (isEpisodeInOfflineVault(currentEpisode.id)) {
        openOfflineVaultModal();
      } else {
        primeVaultBackgroundKeepAlive();
        saveCurrentEpisodeToOfflineVault();
      }
    }

    let lastKnownServerReachable = null;

    async function checkServerReachable(timeoutMs = 4000) {
      if (navigator.onLine === false) {
        lastKnownServerReachable = false;
        return false;
      }
      if (isVaultTransferActive && (Date.now() - lastVaultBytesReceivedAt) < 3500) {
        lastKnownServerReachable = true;
        return true;
      }
      const attemptOnce = async (ms) => {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
        try {
          const res = await fetch('/api/health?_ts=' + Date.now(), {
            cache: 'no-store',
            signal: ctrl ? ctrl.signal : undefined
          });
          return Boolean(res && res.ok);
        } catch (e) {
          return false;
        } finally {
          if (timer) clearTimeout(timer);
        }
      };
      let ok = await attemptOnce(timeoutMs);
      if (!ok && navigator.onLine !== false) {
        await new Promise(r => setTimeout(r, 350));
        ok = await attemptOnce(timeoutMs);
      }
      lastKnownServerReachable = ok;
      return ok;
    }

    function applyVaultConnectionStatUI(serverReachable) {
      const statEl = document.getElementById('vaultConnectionStat');
      if (!statEl) return;
      if (navigator.onLine === false) {
        statEl.textContent = t('vault.stat_offline');
        statEl.className = 'text-xs font-semibold text-amber-400 mt-1';
      } else if (serverReachable === true) {
        statEl.textContent = t('vault.stat_online');
        statEl.className = 'text-xs font-semibold text-emerald-400 mt-1';
      } else {
        statEl.textContent = t('vault.stat_sleeping');
        statEl.className = 'text-xs font-semibold text-amber-400 mt-1';
      }
    }

    function refreshOfflineVaultConnectionStat(explicitOnline) {
      if (explicitOnline !== undefined) {
        lastKnownServerReachable = Boolean(explicitOnline);
        applyVaultConnectionStatUI(lastKnownServerReachable);
        return;
      }
      if (navigator.onLine === false) {
        lastKnownServerReachable = false;
        applyVaultConnectionStatUI(false);
        return;
      }
      if (lastKnownServerReachable !== null) {
        applyVaultConnectionStatUI(lastKnownServerReachable);
      }
      checkServerReachable(4000)
        .then((ok) => {
          applyVaultConnectionStatUI(ok);
        })
        .catch(() => {
          applyVaultConnectionStatUI(false);
        });
    }

    function refreshOfflineVaultUI() {
      const keys = Object.keys(offlineVaultIndex || {});
      const count = keys.length;
      let totalBytes = 0;
      keys.forEach(k => { totalBytes += Number(offlineVaultIndex[k].sizeBytes || 0); });

      const navBadge = document.getElementById('navVaultCountBadge');
      const navMobileBadge = document.getElementById('navVaultCountBadgeMobile');
      [navBadge, navMobileBadge].forEach(el => {
        if (!el) return;
        el.textContent = String(count);
        if (count > 0) el.classList.remove('hidden');
        else el.classList.add('hidden');
      });

      const backendBadge = document.getElementById('vaultStorageBackendBadge');
      if (backendBadge) backendBadge.textContent = getPreferredVaultBackendLabel();

      const totalEpEl = document.getElementById('vaultTotalEpisodesStat');
      if (totalEpEl) totalEpEl.textContent = String(count);

      const totalSizeEl = document.getElementById('vaultTotalSizeStat');
      if (totalSizeEl) totalSizeEl.textContent = formatVaultBytes(totalBytes);

      updateWatchVaultButton();
      if (typeof renderWatchScreenshotsTab === 'function') renderWatchScreenshotsTab();
      const modal = document.getElementById('offlineVaultModal');
      if (modal && !modal.classList.contains('hidden')) {
        renderOfflineVaultList();
      }
    }

    function renderOfflineVaultList() {
      const container = document.getElementById('offlineVaultListContainer');
      if (!container) return;
      const entries = Object.values(offlineVaultIndex || {});
      if (entries.length === 0) {
        container.innerHTML = `
          <div class="rounded-xl bg-zinc-900/50 border border-zinc-800 p-6 text-center space-y-2">
            <div class="text-2xl">${renderIcon('box', 'w-3.5 h-3.5')}</div>
            <p class="text-xs font-medium text-zinc-200">${escapeHtmlStr(t('vault.empty_title'))}</p>
            <p class="text-[11px] text-zinc-400 max-w-md mx-auto">
              ${escapeHtmlStr(t('vault.empty_desc_pre'))} <span class="text-accent font-mono">${renderIcon('download', 'w-3.5 h-3.5')}</span> ${escapeHtmlStr(t('vault.empty_desc_post'))}
            </p>
          </div>
        `;
        return;
      }

      // Group by animeId
      const groups = {};
      entries.forEach(item => {
        const aid = item.animeId || 'unknown';
        if (!groups[aid]) {
          groups[aid] = { animeId: aid, animeTitle: item.animeTitle || aid, totalBytes: 0, episodes: [] };
        }
        groups[aid].totalBytes += Number(item.sizeBytes || 0);
        groups[aid].episodes.push(item);
      });

      const htmlParts = [];
      Object.values(groups).forEach(group => {
        group.episodes.sort((a, b) => (Number(a.seasonNumber || 1) - Number(b.seasonNumber || 1)) || (Number(a.episodeNumber || 0) - Number(b.episodeNumber || 0)));
        const rowsHtml = group.episodes.map(ep => {
          const sNum = Number(ep.seasonNumber || 0);
          const eNum = Number(ep.episodeNumber || 1);
          const epPrefix = sNum ? ('S' + String(sNum).padStart(2, '0') + 'E' + String(eNum).padStart(2, '0') + ' • ') : '';
          const epTitleTxt = ep.epTitle || t('vault.ep_label', { ep: eNum });
          const backendTxt = String(ep.storageBackend || 'vault').toUpperCase();
          const sizeTxt = formatVaultBytes(ep.sizeBytes);
          const safeStreamAttr = ep.streamUrl ? sanitizeHttpOrLocalUrl(ep.streamUrl, '') : '';
          return `
          <div class="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-zinc-900/90 border border-zinc-800/80 text-xs"${safeStreamAttr ? ` data-stream-url="${escapeHtmlStr(safeStreamAttr)}"` : ''}>
            <div class="min-w-0 flex-1">
              <div class="font-medium text-white truncate">
                ${escapeHtmlStr(epPrefix)}${escapeHtmlStr(epTitleTxt)}
              </div>
              <div class="text-[10px] text-zinc-500 font-mono">
                ${escapeHtmlStr(sizeTxt)} • ${escapeHtmlStr(backendTxt)}
              </div>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <button data-anime-id="${escapeHtmlStr(ep.animeId)}" data-ep-id="${escapeHtmlStr(ep.epId)}" onclick="playEpisodeFromOfflineVault(this.dataset.animeId, this.dataset.epId)" class="px-2.5 py-1.5 rounded-lg ash-btn-primary text-[11px] font-medium">${renderIcon('play', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('vault.play_btn'))}</button>
              <button data-ep-id="${escapeHtmlStr(ep.epId)}" onclick="removeEpisodeFromOfflineVaultWithConfirm(this.dataset.epId, event)" class="px-2 py-1.5 rounded-lg bg-zinc-800 hover:bg-rose-950/70 text-rose-300 text-[11px]" title="${escapeHtmlStr(t('vault.delete_title'))}">${renderIcon('trash', 'w-3.5 h-3.5')}</button>
            </div>
          </div>
        `;
        }).join('');

        htmlParts.push(`
          <div class="rounded-xl bg-zinc-900/50 border border-zinc-800 p-3 space-y-2">
            <div class="flex items-center justify-between gap-2">
              <div class="min-w-0">
                <h4 class="text-xs font-bold text-white truncate">${escapeHtmlStr(group.animeTitle)}</h4>
                <div class="text-[10px] text-zinc-400 font-mono">${escapeHtmlStr(t('vault.ep_size', { count: group.episodes.length, size: formatVaultBytes(group.totalBytes) }))}</div>
              </div>
              <button data-anime-id="${escapeHtmlStr(group.animeId)}" onclick="removeSeriesFromOfflineVaultWithConfirm(this.dataset.animeId, event)" class="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-rose-950/70 text-rose-300 text-[10px] font-medium shrink-0">${escapeHtmlStr(t('vault.clear_series'))}</button>
            </div>
            <div class="space-y-1.5">${rowsHtml}</div>
          </div>
        `);
      });

      container.innerHTML = htmlParts.join('');
    }

    function openOfflineVaultModal() {
      const modal = document.getElementById('offlineVaultModal');
      if (!modal) return;
      modal.classList.remove('hidden');
      const hasActiveEp = Boolean(typeof currentAnime !== 'undefined' && currentAnime && typeof currentEpisode !== 'undefined' && currentEpisode);
      const saveEpBtn = document.getElementById('vaultSaveCurrentEpBtn');
      const saveSeriesBtn = document.getElementById('vaultSaveSeriesBtn');
      if (saveEpBtn) saveEpBtn.classList.toggle('hidden', !hasActiveEp);
      if (saveSeriesBtn) saveSeriesBtn.classList.toggle('hidden', !Boolean(typeof currentAnime !== 'undefined' && currentAnime));
      refreshOfflineVaultConnectionStat();
      refreshOfflineVaultUI();
      renderOfflineVaultList();
      if (!vaultModalPollTimer) {
        vaultModalPollTimer = setInterval(() => {
          const m = document.getElementById('offlineVaultModal');
          if (!m || m.classList.contains('hidden')) {
            clearInterval(vaultModalPollTimer);
            vaultModalPollTimer = null;
            return;
          }
          refreshOfflineVaultConnectionStat();
        }, 5000);
      }
    }

    function closeOfflineVaultModal() {
      const modal = document.getElementById('offlineVaultModal');
      if (modal) modal.classList.add('hidden');
      if (vaultModalPollTimer) {
        clearInterval(vaultModalPollTimer);
        vaultModalPollTimer = null;
      }
    }

    function playEpisodeFromOfflineVault(animeId, epId) {
      closeOfflineVaultModal();
      const targetAnime = libraryCatalog.find(a => a.id === animeId) || FALLBACK_ANIMES.find(a => a.id === animeId);
      if (targetAnime) {
        openAnimeDetails(animeId, epId, true);
        return;
      }
      // Fallback if metadata missing: construct transient episode object
      const meta = offlineVaultIndex[epId];
      if (!meta) return;
      currentAnime = {
        id: meta.animeId || 'vault-local',
        title: meta.animeTitle || t('vault.offline_anime'),
        genres: [],
        totalEpisodes: 1,
        synopsis: t('vault.playing_from_vault')
      };
      const transientEp = {
        id: meta.epId,
        animeId: currentAnime.id,
        seasonNumber: meta.seasonNumber || 1,
        episodeNumber: meta.episodeNumber || 1,
        title: meta.epTitle || t('vault.ep_label', { ep: meta.episodeNumber || 1 }),
        duration: 1420
      };
      currentEpisodeList = [transientEp];
      navigateTo('watch');
      loadEpisodeInPlayer(transientEp, true);
    }

    function setVaultProgressUI(visible, label, loadedBytes, totalBytes) {
      const queuedAfter = Math.max(0, vaultDownloadQueue.length - 1);
      const qTag = t('vault.queue_tag');
      const effectiveLabel = (visible && queuedAfter > 0 && label && !label.includes(qTag))
        ? t('vault.queued_label', { label, count: queuedAfter })
        : (label || '');
      const hasTotal = totalBytes > 0;
      const pct = hasTotal ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100)) : 0;
      const bytesStr = hasTotal
        ? (formatVaultBytes(loadedBytes) + ' / ' + formatVaultBytes(totalBytes))
        : (loadedBytes > 0 ? t('vault.downloaded_bytes', { size: formatVaultBytes(loadedBytes) }) : t('vault.preparing_conn'));
      const barWidth = hasTotal ? (pct + '%') : (loadedBytes > 0 ? '35%' : '0%');
      const pctStr = hasTotal ? (pct + '%') : (loadedBytes > 0 ? formatVaultBytes(loadedBytes) : '0%');

      const box = document.getElementById('vaultTransferProgressBox');
      const inlineBox = document.getElementById('watchVaultInlineProgress');
      if (box) {
        if (visible) box.classList.remove('hidden');
        else box.classList.add('hidden');
        const lbl = document.getElementById('vaultTransferLabel');
        const pctEl = document.getElementById('vaultTransferPct');
        const barEl = document.getElementById('vaultTransferBar');
        const bEl = document.getElementById('vaultTransferBytes');
        if (lbl) lbl.textContent = effectiveLabel;
        if (pctEl) pctEl.textContent = pctStr;
        if (barEl) barEl.style.width = barWidth;
        if (bEl) bEl.textContent = bytesStr;
      }
      if (inlineBox) {
        if (visible) inlineBox.classList.remove('hidden');
        else inlineBox.classList.add('hidden');
        const lbl2 = document.getElementById('watchVaultProgressLabel');
        const pct2 = document.getElementById('watchVaultProgressPct');
        const bar2 = document.getElementById('watchVaultProgressBar');
        if (lbl2) lbl2.textContent = effectiveLabel;
        if (pct2) pct2.textContent = pctStr;
        if (bar2) bar2.style.width = barWidth;
      }
      if (visible && typeof updateVaultDownloadMediaSession === 'function') {
        updateVaultDownloadMediaSession(effectiveLabel, loadedBytes, totalBytes, false);
      }
    }

    function isQuotaExceededError(err) {
      if (!err) return false;
      if (err.isQuotaExceeded) return true;
      const name = String(err.name || '');
      const msg = String(err.message || '');
      return name === 'QuotaExceededError' || /QuotaExceededError/i.test(msg);
    }

    async function checkVaultStorageQuota(neededBytes) {
      const expected = Math.max(0, Number(neededBytes || 0));
      if (expected <= 0) return { ok: true };
      if (typeof navigator === 'undefined' || !navigator.storage || typeof navigator.storage.estimate !== 'function') {
        return { ok: true };
      }
      try {
        const est = await navigator.storage.estimate();
        if (!est || typeof est.quota !== 'number' || typeof est.usage !== 'number') {
          return { ok: true };
        }
        const remaining = Math.max(0, est.quota - est.usage);
        const safetyMargin = Math.max(16 * 1024 * 1024, Math.round(expected * 0.05));
        if ((expected + safetyMargin) > remaining) {
          const neededMb = Math.max(1, Math.ceil((expected + safetyMargin) / (1024 * 1024)));
          const freeMb = Math.max(0, Math.floor(remaining / (1024 * 1024)));
          return { ok: false, neededMb, freeMb, remaining, expected };
        }
        return { ok: true, remaining };
      } catch (e) {
        return { ok: true };
      }
    }

    async function cancelVaultEpisodeDownload(epId, options = {}) {
      if (!epId) return false;
      const keepPartial = Boolean(options && options.pause);
      const removePart = !keepPartial;
      const wasActive = activeVaultDownloadEpId === epId;
      const prevLen = vaultDownloadQueue.length;
      vaultDownloadQueue = vaultDownloadQueue.filter(item => item && item.epId !== epId);
      if (vaultDownloadQueue.length !== prevLen) {
        persistVaultQueue();
      }
      if (wasActive) {
        perEpisodeCancelRequests.set(epId, { removePart });
        if (activeVaultWorker) {
          try {
            activeVaultWorker.postMessage({ cmd: 'cancel', removePartOnCancel: removePart });
          } catch (e) {}
        }
        if (activeVaultAbortController) {
          try { activeVaultAbortController.abort(); } catch (e) {}
        }
        if (typeof activeVaultWorkerReject === 'function') {
          try { activeVaultWorkerReject(new DOMException('Aborted', 'AbortError')); } catch (e) {}
        }
        return true;
      }
      resolveVaultWaiters(epId, false);
      if (removePart) {
        await cleanupPartialDataForEpisode(epId);
      }
      refreshOfflineVaultUI();
      if (typeof renderEpisodePlaylist === 'function') renderEpisodePlaylist();
      return true;
    }

    async function pauseVaultEpisodeDownload(epId) {
      return await cancelVaultEpisodeDownload(epId, { pause: true });
    }

    async function cancelActiveVaultDownload() {
      userCancelledVaultDownload = true;
      perEpisodeCancelRequests.clear();
      stopVaultReconnectLoop();
      const dropped = vaultDownloadQueue.slice();
      const activeId = activeVaultDownloadEpId;
      vaultDownloadQueue = [];
      persistVaultQueue();
      if (activeVaultWorker) {
        try {
          activeVaultWorker.postMessage({ cmd: 'cancel', removePartOnCancel: true });
        } catch (e) {}
      }
      if (typeof activeVaultWorkerReject === 'function') {
        try { activeVaultWorkerReject(new DOMException('Aborted', 'AbortError')); } catch (e) {}
      }
      if (activeVaultAbortController) {
        try { activeVaultAbortController.abort(); } catch (e) {}
      }
      dropped.forEach(item => resolveVaultWaiters(item.epId, false));
      if (activeId) resolveVaultWaiters(activeId, false);
      isVaultTransferActive = false;
      activeVaultDownloadEpId = null;
      stopVaultBackgroundKeepAlive();
      setVaultProgressUI(false, '', 0, 0);
      const idsToClean = new Set();
      if (activeId) idsToClean.add(activeId);
      dropped.forEach(item => { if (item && item.epId) idsToClean.add(item.epId); });
      for (const id of idsToClean) {
        await cleanupPartialDataForEpisode(id);
      }
      refreshOfflineVaultUI();
      if (typeof renderEpisodePlaylist === 'function') renderEpisodePlaylist();
      showFloatingToast(t('vault.cancelled_queue'));
    }

    async function readNextWithTimeout(reader, timeoutMs = 20000) {
      let timer = null;
      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
          try { reader.cancel().catch(() => {}); } catch (_) {}
          reject(new Error(t('vault.stream_timeout', { sec: Math.round(timeoutMs / 1000) })));
        }, timeoutMs);
      });
      try {
        return await Promise.race([reader.read(), timeoutPromise]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    function buildVaultStreamCandidates(epId, rawUrl) {
      const candidates = [];
      const add = (u) => {
        if (!u) return;
        const dl = ensureDownloadUrlParam(u);
        if (dl && !candidates.includes(dl)) candidates.push(dl);
      };
      add(rawUrl);
      if (epId && !String(epId).startsWith('localvault-')) {
        add('/api/stream?id=' + encodeURIComponent(epId));
      }
      return candidates;
    }

    async function fetchVaultResponseWithHeaderTimeout(url, headersObj, outerSignal, timeoutMs = 15000) {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      let onOuterAbort = null;
      let timedOut = false;
      if (outerSignal && ctrl) {
        if (outerSignal.aborted) ctrl.abort();
        else {
          onOuterAbort = () => ctrl.abort();
          outerSignal.addEventListener('abort', onOuterAbort, { once: true });
        }
      }
      const timer = ctrl ? setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs) : null;
      try {
        const opts = { cache: 'no-store', signal: ctrl ? ctrl.signal : outerSignal };
        if (headersObj) opts.headers = headersObj;
        const resp = await fetch(url, opts);
        if (timer) clearTimeout(timer);
        return {
          resp,
          cleanup: () => {
            if (outerSignal && onOuterAbort) {
              try { outerSignal.removeEventListener('abort', onOuterAbort); } catch (_) {}
            }
          }
        };
      } catch (err) {
        if (timer) clearTimeout(timer);
        if (outerSignal && onOuterAbort) {
          try { outerSignal.removeEventListener('abort', onOuterAbort); } catch (_) {}
        }
        if (timedOut) {
          throw new Error(t('vault.server_timeout', { sec: Math.round(timeoutMs / 1000) }));
        }
        throw err;
      }
    }

    async function finalizeOpfsPartHandle(dir, partFh, partKey, finalKey) {
      if (typeof partFh.move === 'function') {
        try {
          await partFh.move(dir, finalKey);
          return;
        } catch (_) {}
        try {
          await partFh.move(finalKey);
          return;
        } catch (_) {}
      }
      const srcFile = await partFh.getFile();
      const copyingKey = finalKey + '.copying';
      const dstFh = await dir.getFileHandle(copyingKey, { create: true });
      const writable = await dstFh.createWritable({ keepExistingData: false });
      try {
        await srcFile.stream().pipeTo(writable);
      } catch (pipeErr) {
        try { await dir.removeEntry(copyingKey); } catch (_) {}
        throw pipeErr;
      }
      const copiedFile = await dstFh.getFile();
      if (copiedFile.size !== srcFile.size) {
        try { await dir.removeEntry(copyingKey); } catch (_) {}
        throw new Error('OPFS copy size mismatch (' + copiedFile.size + ' / ' + srcFile.size + ')');
      }
      if (typeof dstFh.move === 'function') {
        try {
          await dstFh.move(dir, finalKey);
          try { await dir.removeEntry(partKey); } catch (_) {}
          return;
        } catch (_) {}
        try {
          await dstFh.move(finalKey);
          try { await dir.removeEntry(partKey); } catch (_) {}
          return;
        } catch (_) {}
      }
      const finalFh = await dir.getFileHandle(finalKey, { create: true });
      const finalWritable = await finalFh.createWritable({ keepExistingData: false });
      try {
        await copiedFile.stream().pipeTo(finalWritable);
      } catch (err) {
        try { await dir.removeEntry(copyingKey); } catch (_) {}
        throw err;
      }
      try { await dir.removeEntry(copyingKey); } catch (_) {}
      try { await dir.removeEntry(partKey); } catch (_) {}
    }

    function vaultOpfsWorkerMain() {
      let cancelled = false;
      let removePartOnCancel = false;
      let currentCtrl = null;
      let access = null;
      let dirHandle = null;
      let activePartKey = '';

      const readWithTimeout = async (reader, ms) => {
        let timer = null;
        const tmo = new Promise((_, rej) => {
          timer = setTimeout(() => {
            try { reader.cancel().catch(() => {}); } catch (_) {}
            rej(new Error('Stream stalled (' + Math.round(ms / 1000) + 's timeout)'));
          }, ms);
        });
        try {
          return await Promise.race([reader.read(), tmo]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      };

      const closeAccessSafely = () => {
        if (!access) return;
        try { access.flush(); } catch (_) {}
        try { access.close(); } catch (_) {}
        access = null;
      };

      const copySyncHandleInChunks = async (srcFh, dstFh, expectedSize) => {
        const chunkBytes = 4 * 1024 * 1024;
        let srcAccess = null;
        let dstAccess = null;
        try {
          srcAccess = await srcFh.createSyncAccessHandle();
          dstAccess = await dstFh.createSyncAccessHandle();
          const srcSize = Number(srcAccess.getSize() || 0);
          if (expectedSize > 0 && srcSize !== expectedSize) {
            throw new Error('OPFS source size mismatch (' + srcSize + ' / ' + expectedSize + ')');
          }
          dstAccess.truncate(0);
          const buf = new Uint8Array(Math.min(chunkBytes, Math.max(1, srcSize)));
          let offset = 0;
          while (offset < srcSize) {
            const toRead = Math.min(buf.byteLength, srcSize - offset);
            const slice = toRead === buf.byteLength ? buf : buf.subarray(0, toRead);
            const nRead = srcAccess.read(slice, { at: offset });
            if (!nRead) throw new Error('OPFS read failed during finalize');
            let written = 0;
            while (written < nRead) {
              const nWritten = dstAccess.write(slice.subarray(written, nRead), { at: offset + written });
              if (!nWritten) throw new Error('OPFS write failed during finalize');
              written += nWritten;
            }
            offset += nRead;
          }
          dstAccess.flush();
          const dstSize = Number(dstAccess.getSize() || 0);
          if (dstSize !== srcSize) {
            throw new Error('OPFS copy size mismatch (' + dstSize + ' / ' + srcSize + ')');
          }
          return srcSize;
        } finally {
          if (srcAccess) { try { srcAccess.close(); } catch (_) {} }
          if (dstAccess) { try { dstAccess.close(); } catch (_) {} }
        }
      };

      const movePartToFinal = async (partFh, partKey, finalKey) => {
        if (typeof partFh.move === 'function') {
          try {
            await partFh.move(dirHandle, finalKey);
            return;
          } catch (_) {}
          try {
            await partFh.move(finalKey);
            return;
          } catch (_) {}
        }
        const copyingKey = finalKey + '.copying';
        const dstFh = await dirHandle.getFileHandle(copyingKey, { create: true });
        let copiedSize = 0;
        try {
          copiedSize = await copySyncHandleInChunks(partFh, dstFh, 0);
        } catch (copyErr) {
          try { await dirHandle.removeEntry(copyingKey); } catch (_) {}
          throw copyErr;
        }
        if (typeof dstFh.move === 'function') {
          let moved = false;
          try {
            await dstFh.move(dirHandle, finalKey);
            moved = true;
          } catch (_) {}
          if (!moved) {
            try {
              await dstFh.move(finalKey);
              moved = true;
            } catch (_) {}
          }
          if (moved) {
            try { await dirHandle.removeEntry(partKey); } catch (_) {}
            return;
          }
        }
        const finalFh = await dirHandle.getFileHandle(finalKey, { create: true });
        try {
          await copySyncHandleInChunks(dstFh, finalFh, copiedSize);
        } catch (finalCopyErr) {
          try { await dirHandle.removeEntry(copyingKey); } catch (_) {}
          throw finalCopyErr;
        }
        try { await dirHandle.removeEntry(copyingKey); } catch (_) {}
        try { await dirHandle.removeEntry(partKey); } catch (_) {}
      };

      self.onmessage = async (ev) => {
        const msg = ev.data || {};
        if (msg.cmd === 'cancel') {
          cancelled = true;
          removePartOnCancel = Boolean(msg.removePartOnCancel);
          if (currentCtrl) {
            try { currentCtrl.abort(); } catch (_) {}
          }
          return;
        }
        if (msg.cmd !== 'start') return;

        let stage = 'init';
        try {
          if (typeof navigator === 'undefined' || !navigator.storage || typeof navigator.storage.getDirectory !== 'function') {
            self.postMessage({ type: 'unsupported', reason: 'no_opfs_in_worker' });
            return;
          }
          const root = await navigator.storage.getDirectory();
          dirHandle = await root.getDirectoryHandle(msg.opfsDirName, { create: true });
          const finalKey = msg.fileKey;
          const partKey = finalKey + '.part';
          activePartKey = partKey;

          const partFh = await dirHandle.getFileHandle(partKey, { create: true });
          if (typeof partFh.createSyncAccessHandle !== 'function') {
            self.postMessage({ type: 'unsupported', reason: 'no_sync_access_handle' });
            return;
          }
          try {
            access = await partFh.createSyncAccessHandle();
          } catch (lockErr) {
            if (lockErr && lockErr.name === 'NoModificationAllowedError') {
              await new Promise(r => setTimeout(r, 150));
              access = await partFh.createSyncAccessHandle();
            } else {
              throw lockErr;
            }
          }
          stage = 'transfer';

          let offset = Number(access.getSize() || 0);
          let totalBytes = Number(msg.expectedTotalBytes || 0);
          let serverEtag = String(msg.expectedEtag || '');
          let mimeType = 'video/mp4';
          const chunkSize = Number(msg.chunkSize || (4 * 1024 * 1024));

          if (totalBytes > 0 && offset > totalBytes) {
            access.truncate(0);
            access.flush();
            offset = 0;
            serverEtag = '';
          }

          while (!cancelled) {
            if (totalBytes > 0 && offset >= totalBytes) {
              break;
            }
            const reqEnd = (totalBytes > 0)
              ? Math.min(totalBytes - 1, offset + chunkSize - 1)
              : (offset + chunkSize - 1);

            currentCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            let hdrTimedOut = false;
            const hdrTimer = currentCtrl ? setTimeout(() => {
              hdrTimedOut = true;
              try { currentCtrl.abort(); } catch (_) {}
            }, 15000) : null;

            let resp;
            try {
              resp = await fetch(msg.absUrl, {
                headers: { 'Range': 'bytes=' + offset + '-' + reqEnd },
                cache: 'no-store',
                signal: currentCtrl ? currentCtrl.signal : undefined
              });
            } catch (fetchErr) {
              if (hdrTimer) clearTimeout(hdrTimer);
              currentCtrl = null;
              if (cancelled) throw new Error('__CANCELLED__');
              if (hdrTimedOut) throw new Error('Server did not respond (15s timeout)');
              throw fetchErr;
            }
            if (hdrTimer) clearTimeout(hdrTimer);

            if (cancelled) {
              currentCtrl = null;
              try { if (resp.body) await resp.body.cancel(); } catch (_) {}
              throw new Error('__CANCELLED__');
            }

            if (resp.status === 416) {
              const cr416 = resp.headers.get('content-range') || '';
              const m416 = cr416.match(/\/(\d+)\s*$/);
              const serverTotal = m416 ? (parseInt(m416[1], 10) || 0) : 0;
              try { if (resp.body) await resp.body.cancel(); } catch (_) {}
              currentCtrl = null;
              if (serverTotal > 0 && offset >= serverTotal) {
                if (offset > serverTotal) {
                  access.truncate(serverTotal);
                  access.flush();
                  offset = serverTotal;
                }
                totalBytes = serverTotal;
                break;
              }
              access.truncate(0);
              access.flush();
              offset = 0;
              totalBytes = 0;
              serverEtag = '';
              continue;
            }

            if (!resp.ok && resp.status !== 206) {
              currentCtrl = null;
              throw new Error('HTTP ' + resp.status);
            }

            const respEtag = resp.headers.get('etag') || '';
            if (offset > 0 && serverEtag && respEtag && serverEtag !== respEtag) {
              try { if (resp.body) await resp.body.cancel(); } catch (_) {}
              currentCtrl = null;
              access.truncate(0);
              access.flush();
              offset = 0;
              totalBytes = 0;
              serverEtag = respEtag;
              continue;
            }
            if (respEtag) serverEtag = respEtag;

            const ct = resp.headers.get('content-type');
            if (ct) mimeType = ct;

            if (resp.status === 200 && offset > 0) {
              access.truncate(0);
              access.flush();
              offset = 0;
            }

            const cr = resp.headers.get('content-range') || '';
            const crMatch = cr.match(/\/(\d+)\s*$/);
            if (crMatch) {
              totalBytes = parseInt(crMatch[1], 10) || totalBytes;
            } else if (resp.status === 200) {
              const cl = parseInt(resp.headers.get('content-length') || '0', 10) || 0;
              if (cl > 0) totalBytes = cl;
            }

            self.postMessage({
              type: 'progress',
              downloadedBytes: offset,
              totalBytes,
              etag: serverEtag,
              mimeType
            });

            if (!resp.body || typeof resp.body.getReader !== 'function') {
              const ab = await resp.arrayBuffer();
              const u8 = new Uint8Array(ab);
              let pos = 0;
              while (pos < u8.byteLength) {
                const w = access.write(u8.subarray(pos), { at: offset + pos });
                if (!w) throw new Error('OPFS write failed');
                pos += w;
              }
              offset += u8.byteLength;
              access.flush();
              currentCtrl = null;
              self.postMessage({ type: 'chunkSaved', downloadedBytes: offset, totalBytes, etag: serverEtag, mimeType });
              if (resp.status === 200) {
                if (totalBytes <= 0) totalBytes = offset;
                break;
              }
              if (totalBytes > 0 && offset >= totalBytes) break;
              if (u8.byteLength === 0) throw new Error('Server returned empty chunk');
              continue;
            }

            const reader = resp.body.getReader();
            let bytesThisChunk = 0;
            let lastPostTs = Date.now();
            while (true) {
              const { done, value } = await readWithTimeout(reader, 20000);
              if (cancelled) {
                try { await reader.cancel(); } catch (_) {}
                throw new Error('__CANCELLED__');
              }
              if (done) break;
              if (value && value.byteLength > 0) {
                let pos = 0;
                while (pos < value.byteLength) {
                  const w = access.write(value.subarray(pos), { at: offset + pos });
                  if (!w) throw new Error('OPFS write failed');
                  pos += w;
                }
                offset += value.byteLength;
                bytesThisChunk += value.byteLength;
                const now = Date.now();
                if ((now - lastPostTs) >= 220) {
                  lastPostTs = now;
                  self.postMessage({
                    type: 'progress',
                    downloadedBytes: offset,
                    totalBytes,
                    etag: serverEtag,
                    mimeType
                  });
                }
              }
            }
            currentCtrl = null;
            access.flush();
            self.postMessage({
              type: 'chunkSaved',
              downloadedBytes: offset,
              totalBytes,
              etag: serverEtag,
              mimeType
            });

            if (resp.status === 200) {
              if (totalBytes <= 0) totalBytes = offset;
              break;
            }
            if (totalBytes > 0 && offset >= totalBytes) break;
            if (bytesThisChunk === 0) throw new Error('Server returned empty data chunk');
          }

          if (cancelled) {
            closeAccessSafely();
            if (removePartOnCancel && dirHandle && activePartKey) {
              try { await dirHandle.removeEntry(activePartKey); } catch (_) {}
            }
            self.postMessage({ type: 'cancelled' });
            return;
          }

          const finalSize = Number(access.getSize() || offset);
          closeAccessSafely();
          if (totalBytes > 0 && finalSize !== totalBytes) {
            throw new Error('Incomplete file size (' + finalSize + ' / ' + totalBytes + ')');
          }
          await movePartToFinal(partFh, partKey, finalKey);
          self.postMessage({
            type: 'done',
            sizeBytes: finalSize,
            mimeType,
            fileKey: finalKey
          });
        } catch (err) {
          if (access) {
            try { access.flush(); } catch (_) {}
          }
          const partialSize = access ? Number(access.getSize() || 0) : 0;
          closeAccessSafely();
          if (cancelled || (err && err.message === '__CANCELLED__')) {
            if (removePartOnCancel && dirHandle && activePartKey) {
              try { await dirHandle.removeEntry(activePartKey); } catch (_) {}
            }
            self.postMessage({ type: 'cancelled' });
          } else {
            const errText = String((err && err.message) || err || 'Download error');
            const errName = String((err && err.name) || '');
            self.postMessage({
              type: 'error',
              error: errText,
              errorName: errName,
              stage,
              downloadedBytes: partialSize
            });
          }
        }
      };
    }

    async function runOpfsWorkerChunkedDownload(epId, fileKey, absUrl, meta, signal) {
      if (typeof Worker !== 'function' || !hasOpfsSupport()) return null;
      const partial = getVaultPartial(epId);
      const label = t('vault.anime_ep_label', { anime: meta.animeTitle || 'Anime', ep: meta.episodeNumber || 1 });
      const expectedTotalBytes = Number((partial && partial.totalBytes) || meta.sizeBytes || 0);
      const expectedEtag = String((partial && partial.etag) || '');
      const workerBlobUrl = URL.createObjectURL(new Blob(['(' + vaultOpfsWorkerMain.toString() + ')();'], { type: 'application/javascript' }));

      return await new Promise((resolve, reject) => {
        let worker = null;
        let settled = false;
        let terminateTimer = null;
        let onAbort = null;

        const cleanup = (forceTerminate) => {
          if (terminateTimer) {
            clearTimeout(terminateTimer);
            terminateTimer = null;
          }
          if (signal && onAbort) {
            try { signal.removeEventListener('abort', onAbort); } catch (_) {}
          }
          if (activeVaultWorker === worker) activeVaultWorker = null;
          if (activeVaultWorkerReject === abortRejectFn) activeVaultWorkerReject = null;
          if (worker) {
            if (forceTerminate) {
              try { worker.terminate(); } catch (_) {}
            } else {
              const w = worker;
              setTimeout(() => { try { w.terminate(); } catch (_) {} }, 50);
            }
            worker = null;
          }
          try { URL.revokeObjectURL(workerBlobUrl); } catch (_) {}
        };

        const abortRejectFn = (reasonErr) => {
          if (settled) return;
          settled = true;
          cleanup(true);
          reject(reasonErr || new DOMException('Aborted', 'AbortError'));
        };

        try {
          worker = new Worker(workerBlobUrl);
        } catch (spawnErr) {
          try { URL.revokeObjectURL(workerBlobUrl); } catch (_) {}
          resolve(null);
          return;
        }

        activeVaultWorker = worker;
        activeVaultWorkerReject = abortRejectFn;

        if (signal && signal.aborted) {
          abortRejectFn(new DOMException('Aborted', 'AbortError'));
          return;
        }

        onAbort = () => {
          if (settled) return;
          const perEpReq = perEpisodeCancelRequests.get(epId);
          const removePart = Boolean(userCancelledVaultDownload || (perEpReq && perEpReq.removePart));
          try {
            worker.postMessage({ cmd: 'cancel', removePartOnCancel: removePart });
          } catch (_) {}
          terminateTimer = setTimeout(() => {
            abortRejectFn(new DOMException('Aborted', 'AbortError'));
          }, 250);
        };
        if (signal) {
          signal.addEventListener('abort', onAbort, { once: true });
        }

        worker.onmessage = (ev) => {
          if (settled) return;
          const m = ev.data || {};
          if (m.type === 'progress') {
            if (m.downloadedBytes > 0) {
              lastVaultBytesReceivedAt = Date.now();
              lastKnownServerReachable = true;
              applyVaultConnectionStatUI(true);
            }
            setVaultProgressUI(true, label, m.downloadedBytes || 0, m.totalBytes || expectedTotalBytes);
          } else if (m.type === 'chunkSaved') {
            lastVaultBytesReceivedAt = Date.now();
            lastKnownServerReachable = true;
            applyVaultConnectionStatUI(true);
            setVaultPartial(epId, {
              downloadedBytes: m.downloadedBytes || 0,
              totalBytes: m.totalBytes || expectedTotalBytes,
              etag: m.etag || '',
              mimeType: m.mimeType || 'video/mp4',
              fileKey
            });
            setVaultProgressUI(true, label, m.downloadedBytes || 0, m.totalBytes || expectedTotalBytes);
          } else if (m.type === 'unsupported') {
            settled = true;
            cleanup(false);
            resolve(null);
          } else if (m.type === 'done') {
            settled = true;
            clearVaultPartial(epId);
            cleanup(false);
            resolve({
              sizeBytes: Number(m.sizeBytes || 0),
              mimeType: m.mimeType || 'video/mp4',
              storageBackend: 'opfs',
              fileKey: m.fileKey || fileKey
            });
          } else if (m.type === 'cancelled') {
            abortRejectFn(new DOMException('Aborted', 'AbortError'));
          } else if (m.type === 'error') {
            settled = true;
            if (Number(m.downloadedBytes || 0) > 0) {
              setVaultPartial(epId, {
                downloadedBytes: Number(m.downloadedBytes || 0),
                totalBytes: expectedTotalBytes,
                etag: expectedEtag,
                mimeType: 'video/mp4',
                fileKey
              });
            }
            cleanup(false);
            const wErr = new Error(m.error || t('vault.worker_dl_err'));
            if (m.errorName === 'QuotaExceededError' || /QuotaExceededError/i.test(String(m.error || ''))) {
              wErr.name = 'QuotaExceededError';
              wErr.isQuotaExceeded = true;
            } else if (
              m.stage === 'init' ||
              ['SecurityError', 'NotAllowedError', 'NotSupportedError', 'NoModificationAllowedError'].includes(m.errorName)
            ) {
              wErr.isBackendUnsupported = true;
            }
            reject(wErr);
          }
        };

        worker.onerror = (errEv) => {
          if (settled) return;
          settled = true;
          cleanup(true);
          reject(new Error((errEv && errEv.message) ? errEv.message : t('vault.worker_start_err')));
        };

        worker.postMessage({
          cmd: 'start',
          opfsDirName: OFFLINE_VAULT_OPFS_DIR,
          fileKey,
          absUrl,
          expectedTotalBytes,
          expectedEtag,
          chunkSize: VAULT_CHUNK_SIZE
        });
      });
    }

    async function runMainThreadOpfsChunkedDownload(epId, dir, fileKey, absUrl, meta, signal) {
      const partKey = fileKey + '.part';
      const segPrefix = partKey + '.seg_';
      const partial = getVaultPartial(epId);
      const label = t('vault.anime_ep_label', { anime: meta.animeTitle || 'Anime', ep: meta.episodeNumber || 1 });

      const getContiguousSegments = async () => {
        const segs = [];
        if (typeof dir.entries !== 'function') return { segs, offset: 0 };
        for await (const [name, handle] of dir.entries()) {
          if (name.startsWith(segPrefix) && handle && handle.kind === 'file') {
            const off = parseInt(name.slice(segPrefix.length), 10);
            const f = await handle.getFile();
            if (!Number.isNaN(off) && f && f.size > 0) {
              segs.push({ name, handle, offset: off, size: f.size });
            } else {
              try { await dir.removeEntry(name); } catch (_) {}
            }
          }
        }
        segs.sort((a, b) => a.offset - b.offset);
        let offsetPos = 0;
        let contiguous = true;
        for (const s of segs) {
          if (s.offset !== offsetPos) {
            contiguous = false;
            break;
          }
          offsetPos += s.size;
        }
        if (!contiguous) {
          await removeOpfsPartsAndSegments(dir, fileKey);
          return { segs: [], offset: 0 };
        }
        return { segs, offset: offsetPos };
      };

      let { segs, offset } = await getContiguousSegments();
      if (segs.length === 0) {
        try {
          const legacyPartFh = await dir.getFileHandle(partKey, { create: false });
          const legacyPartFile = await legacyPartFh.getFile();
          if (legacyPartFile && legacyPartFile.size > 0) {
            const seg0Name = segPrefix + '00000000000000';
            if (typeof legacyPartFh.move === 'function') {
              try {
                await legacyPartFh.move(dir, seg0Name);
              } catch (_) {
                await legacyPartFh.move(seg0Name);
              }
              const movedFh = await dir.getFileHandle(seg0Name, { create: false });
              const movedFile = await movedFh.getFile();
              segs.push({ name: seg0Name, handle: movedFh, offset: 0, size: movedFile.size });
              offset = movedFile.size;
            }
          }
        } catch (_) {}
      }
      let totalBytes = Number((partial && partial.totalBytes) || meta.sizeBytes || 0);
      let serverEtag = String((partial && partial.etag) || '');
      let mimeType = String((partial && partial.mimeType) || 'video/mp4');

      if (totalBytes > 0 && offset > totalBytes) {
        await removeOpfsPartsAndSegments(dir, fileKey);
        segs = [];
        offset = 0;
        serverEtag = '';
      }

      while (true) {
        if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
        if (totalBytes > 0 && offset >= totalBytes) break;

        const reqEnd = (totalBytes > 0)
          ? Math.min(totalBytes - 1, offset + VAULT_CHUNK_SIZE - 1)
          : (offset + VAULT_CHUNK_SIZE - 1);

        const fetched = await fetchVaultResponseWithHeaderTimeout(
          absUrl,
          { 'Range': 'bytes=' + offset + '-' + reqEnd },
          signal,
          15000
        );
        const resp = fetched.resp;
        let writable = null;
        let reader = null;
        const segStart = offset;
        const segName = segPrefix + String(segStart).padStart(14, '0');
        try {
          if (resp.status === 416) {
            const cr416 = resp.headers.get('content-range') || '';
            const m416 = cr416.match(/\/(\d+)\s*$/);
            const serverTotal = m416 ? (parseInt(m416[1], 10) || 0) : 0;
            try { if (resp.body) await resp.body.cancel(); } catch (_) {}
            if (serverTotal > 0 && offset === serverTotal) {
              totalBytes = serverTotal;
              break;
            }
            await removeOpfsPartsAndSegments(dir, fileKey);
            segs = [];
            offset = 0;
            totalBytes = 0;
            serverEtag = '';
            continue;
          }

          if (!resp.ok && resp.status !== 206) {
            throw new Error('HTTP ' + resp.status);
          }

          const respEtag = resp.headers.get('etag') || '';
          if (offset > 0 && serverEtag && respEtag && serverEtag !== respEtag) {
            try { if (resp.body) await resp.body.cancel(); } catch (_) {}
            await removeOpfsPartsAndSegments(dir, fileKey);
            segs = [];
            offset = 0;
            totalBytes = 0;
            serverEtag = respEtag;
            continue;
          }
          if (respEtag) serverEtag = respEtag;
          const ct = resp.headers.get('content-type');
          if (ct) mimeType = ct;

          if (resp.status === 200 && offset > 0) {
            await removeOpfsPartsAndSegments(dir, fileKey);
            segs = [];
            offset = 0;
          }

          const cr = resp.headers.get('content-range') || '';
          const crMatch = cr.match(/\/(\d+)\s*$/);
          if (crMatch) {
            totalBytes = parseInt(crMatch[1], 10) || totalBytes;
          } else if (resp.status === 200) {
            const cl = parseInt(resp.headers.get('content-length') || '0', 10) || 0;
            if (cl > 0) totalBytes = cl;
          }

          const effectiveSegName = (resp.status === 200) ? (segPrefix + '00000000000000') : segName;
          const effectiveSegStart = (resp.status === 200) ? 0 : segStart;
          const segFh = await dir.getFileHandle(effectiveSegName, { create: true });
          if (typeof segFh.createWritable !== 'function') return null;

          setVaultProgressUI(true, label, offset, totalBytes);
          writable = await segFh.createWritable({ keepExistingData: false });

          let bytesThisChunk = 0;
          if (resp.body && typeof resp.body.getReader === 'function') {
            reader = resp.body.getReader();
            let lastUiTs = Date.now();
            while (true) {
              const { done, value } = await readNextWithTimeout(reader, 20000);
              if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
              if (done) break;
              if (value && value.byteLength > 0) {
                await writable.write(value);
                offset += value.byteLength;
                bytesThisChunk += value.byteLength;
                lastVaultBytesReceivedAt = Date.now();
                lastKnownServerReachable = true;
                applyVaultConnectionStatUI(true);
                const now = Date.now();
                if ((now - lastUiTs) >= 220) {
                  lastUiTs = now;
                  setVaultProgressUI(true, label, offset, totalBytes);
                }
              }
            }
          } else {
            const ab = await resp.arrayBuffer();
            if (ab.byteLength > 0) {
              await writable.write(new Uint8Array(ab));
              offset += ab.byteLength;
              bytesThisChunk += ab.byteLength;
            }
          }

          await writable.close();
          writable = null;
          if (bytesThisChunk > 0) {
            segs.push({ name: effectiveSegName, handle: segFh, offset: effectiveSegStart, size: bytesThisChunk });
            setVaultPartial(epId, { downloadedBytes: offset, totalBytes, etag: serverEtag, mimeType, fileKey });
            setVaultProgressUI(true, label, offset, totalBytes);
          } else {
            try { await dir.removeEntry(effectiveSegName); } catch (_) {}
          }

          if (resp.status === 200) {
            if (totalBytes <= 0) totalBytes = offset;
            break;
          }
          if (totalBytes > 0 && offset >= totalBytes) break;
          if (bytesThisChunk === 0) throw new Error(t('vault.empty_data_chunk'));
        } catch (err) {
          if (writable) {
            try {
              if (typeof writable.abort === 'function') await writable.abort();
              else await writable.close();
            } catch (_) {}
          }
          if (reader) {
            try { await reader.cancel(); } catch (_) {}
          }
          const perEpReq = perEpisodeCancelRequests.get(epId);
          if (userCancelledVaultDownload || (perEpReq && perEpReq.removePart)) {
            await removeOpfsPartsAndSegments(dir, fileKey);
          }
          throw err;
        } finally {
          fetched.cleanup();
        }
      }

      segs.sort((a, b) => a.offset - b.offset);
      const assembledBytes = segs.reduce((acc, s) => acc + Number(s.size || 0), 0);
      if (totalBytes > 0 && assembledBytes !== totalBytes) {
        throw new Error('Incomplete file size (' + assembledBytes + ' / ' + totalBytes + ')');
      }

      const copyingKey = fileKey + '.copying';
      const copyingFh = await dir.getFileHandle(copyingKey, { create: true });
      const finalWritable = await copyingFh.createWritable({ keepExistingData: false });
      try {
        for (const s of segs) {
          const sf = await s.handle.getFile();
          if (sf.stream && typeof sf.stream === 'function') {
            const sr = sf.stream().getReader();
            while (true) {
              const { done, value } = await sr.read();
              if (done) break;
              if (value && value.byteLength > 0) await finalWritable.write(value);
            }
          } else {
            await finalWritable.write(sf);
          }
        }
        await finalWritable.close();
      } catch (mergeErr) {
        try {
          if (typeof finalWritable.abort === 'function') await finalWritable.abort();
        } catch (_) {}
        try { await dir.removeEntry(copyingKey); } catch (_) {}
        throw mergeErr;
      }

      const mergedFile = await copyingFh.getFile();
      if (mergedFile.size !== assembledBytes) {
        try { await dir.removeEntry(copyingKey); } catch (_) {}
        throw new Error('Incomplete merged OPFS file (' + mergedFile.size + ' / ' + assembledBytes + ')');
      }

      let finalized = false;
      if (typeof copyingFh.move === 'function') {
        try {
          await copyingFh.move(dir, fileKey);
          finalized = true;
        } catch (_) {}
        if (!finalized) {
          try {
            await copyingFh.move(fileKey);
            finalized = true;
          } catch (_) {}
        }
      }
      if (!finalized) {
        const finalFh = await dir.getFileHandle(fileKey, { create: true });
        const dstWritable = await finalFh.createWritable({ keepExistingData: false });
        try {
          await mergedFile.stream().pipeTo(dstWritable);
        } catch (pipeErr) {
          try { await dir.removeEntry(copyingKey); } catch (_) {}
          throw pipeErr;
        }
        try { await dir.removeEntry(copyingKey); } catch (_) {}
      }

      await removeOpfsPartsAndSegments(dir, fileKey);
      clearVaultPartial(epId);
      return { sizeBytes: assembledBytes, mimeType, storageBackend: 'opfs', fileKey };
    }

    async function runIdbChunkedFallbackDownload(epId, fileKey, absUrl, meta, signal) {
      if (!hasIndexedDbSupport()) throw new Error(t('vault.unsupported'));
      const label = t('vault.anime_ep_label', { anime: meta.animeTitle || 'Anime', ep: meta.episodeNumber || 1 });
      const partial = getVaultPartial(epId);
      let serverEtag = String((partial && partial.etag) || '');
      let totalBytes = Number((partial && partial.totalBytes) || meta.sizeBytes || 0);
      let mimeType = String((partial && partial.mimeType) || 'video/mp4');

      let chunksMeta = await getIdbChunksMetaForEpisode(epId);
      let offset = 0;
      let contiguous = true;
      for (const c of chunksMeta) {
        if (c.offset !== offset) {
          contiguous = false;
          break;
        }
        offset += c.size;
      }
      if (!contiguous || (totalBytes > 0 && offset > totalBytes)) {
        await deleteChunksForEpisodeFromIdb(epId);
        offset = 0;
        serverEtag = '';
      }

      while (true) {
        if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
        if (totalBytes > 0 && offset >= totalBytes) break;

        const reqEnd = (totalBytes > 0)
          ? Math.min(totalBytes - 1, offset + VAULT_CHUNK_SIZE - 1)
          : (offset + VAULT_CHUNK_SIZE - 1);

        const fetched = await fetchVaultResponseWithHeaderTimeout(
          absUrl,
          { 'Range': 'bytes=' + offset + '-' + reqEnd },
          signal,
          15000
        );
        const resp = fetched.resp;
        let reader = null;
        try {
          if (resp.status === 416) {
            const cr416 = resp.headers.get('content-range') || '';
            const m416 = cr416.match(/\/(\d+)\s*$/);
            const serverTotal = m416 ? (parseInt(m416[1], 10) || 0) : 0;
            try { if (resp.body) await resp.body.cancel(); } catch (_) {}
            if (serverTotal > 0 && offset === serverTotal) {
              totalBytes = serverTotal;
              break;
            }
            await deleteChunksForEpisodeFromIdb(epId);
            offset = 0;
            totalBytes = 0;
            serverEtag = '';
            continue;
          }

          if (!resp.ok && resp.status !== 206) {
            throw new Error('HTTP ' + resp.status);
          }

          const respEtag = resp.headers.get('etag') || '';
          if (offset > 0 && serverEtag && respEtag && serverEtag !== respEtag) {
            try { if (resp.body) await resp.body.cancel(); } catch (_) {}
            await deleteChunksForEpisodeFromIdb(epId);
            offset = 0;
            totalBytes = 0;
            serverEtag = respEtag;
            continue;
          }
          if (respEtag) serverEtag = respEtag;
          const ct = resp.headers.get('content-type');
          if (ct) mimeType = ct;

          if (resp.status === 200 && offset > 0) {
            await deleteChunksForEpisodeFromIdb(epId);
            offset = 0;
          }

          const cr = resp.headers.get('content-range') || '';
          const crMatch = cr.match(/\/(\d+)\s*$/);
          if (crMatch) {
            totalBytes = parseInt(crMatch[1], 10) || totalBytes;
          } else if (resp.status === 200) {
            const cl = parseInt(resp.headers.get('content-length') || '0', 10) || 0;
            if (cl > 0) totalBytes = cl;
          }

          const chunkStart = offset;
          const parts = [];
          let bytesThisChunk = 0;
          setVaultProgressUI(true, label, offset, totalBytes);

          if (resp.body && typeof resp.body.getReader === 'function') {
            reader = resp.body.getReader();
            let lastUiTs = Date.now();
            while (true) {
              const { done, value } = await readNextWithTimeout(reader, 20000);
              if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
              if (done) break;
              if (value && value.byteLength > 0) {
                parts.push(value);
                offset += value.byteLength;
                bytesThisChunk += value.byteLength;
                lastVaultBytesReceivedAt = Date.now();
                lastKnownServerReachable = true;
                applyVaultConnectionStatUI(true);
                const now = Date.now();
                if ((now - lastUiTs) >= 220) {
                  lastUiTs = now;
                  setVaultProgressUI(true, label, offset, totalBytes);
                }
              }
            }
          } else {
            const ab = await resp.arrayBuffer();
            if (ab.byteLength > 0) {
              parts.push(new Uint8Array(ab));
              offset += ab.byteLength;
              bytesThisChunk += ab.byteLength;
            }
          }

          if (bytesThisChunk === 0 && totalBytes > 0 && chunkStart < totalBytes) {
            throw new Error(t('vault.empty_data_chunk'));
          }
          if (bytesThisChunk > 0) {
            const chunkBlob = new Blob(parts, { type: mimeType });
            await putChunkInIdb(epId, chunkStart, chunkBlob);
            setVaultPartial(epId, { downloadedBytes: offset, totalBytes, etag: serverEtag, mimeType, fileKey });
            setVaultProgressUI(true, label, offset, totalBytes);
          }

          if (resp.status === 200) {
            if (totalBytes <= 0) totalBytes = offset;
            break;
          }
          if (totalBytes > 0 && offset >= totalBytes) break;
        } catch (err) {
          if (reader) {
            try { await reader.cancel(); } catch (_) {}
          }
          const perEpReq = perEpisodeCancelRequests.get(epId);
          if (userCancelledVaultDownload || (perEpReq && perEpReq.removePart)) {
            await deleteChunksForEpisodeFromIdb(epId);
          }
          throw err;
        } finally {
          fetched.cleanup();
        }
      }

      const allBlobs = await getAllChunkBlobsFromIdb(epId);
      const finalBlob = new Blob(allBlobs, { type: mimeType });
      if (totalBytes > 0 && finalBlob.size !== totalBytes) {
        throw new Error('Incomplete IndexedDB file size (' + finalBlob.size + ' / ' + totalBytes + ')');
      }
      await putBlobInIdb(fileKey, finalBlob);
      await deleteChunksForEpisodeFromIdb(epId);
      clearVaultPartial(epId);
      return { sizeBytes: finalBlob.size, mimeType, storageBackend: 'idb', fileKey };
    }

    async function downloadItemToVaultWithResume(epId, rawUrl, meta, signal) {
      const candidates = buildVaultStreamCandidates(epId, rawUrl);
      if (candidates.length === 0) throw new Error(t('vault.no_stream_url'));
      const partial = getVaultPartial(epId);
      const baseKey = (partial && partial.fileKey) || getVaultFileKey(epId);

      if (navigator.storage && typeof navigator.storage.persist === 'function') {
        try { await navigator.storage.persist(); } catch (e) {}
      }

      const opfsAvailable = hasOpfsSupport();
      let workerBackendBlocked = !opfsAvailable;
      let mainOpfsBlocked = !opfsAvailable;
      let lastErr = null;
      for (const dlUrl of candidates) {
        if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
        if (opfsAvailable && !workerBackendBlocked) {
          try {
            const workerRes = await runOpfsWorkerChunkedDownload(epId, baseKey, dlUrl, meta, signal);
            if (workerRes) return workerRes;
            workerBackendBlocked = true;
          } catch (wErr) {
            if ((wErr && wErr.name === 'AbortError') || userCancelledVaultDownload || perEpisodeCancelRequests.has(epId)) throw wErr;
            if (isQuotaExceededError(wErr)) {
              wErr.isQuotaExceeded = true;
              throw wErr;
            }
            lastErr = wErr;
            const wMsg = String(wErr && wErr.message ? wErr.message : '');
            if (wErr && wErr.isBackendUnsupported) {
              workerBackendBlocked = true;
            } else if (/^HTTP\s+(400|403|404)\b/.test(wMsg)) {
              continue;
            } else {
              throw wErr;
            }
          }
        }

        if (opfsAvailable && !mainOpfsBlocked) {
          try {
            const dir = await getOpfsVaultDir();
            const mainRes = await runMainThreadOpfsChunkedDownload(epId, dir, baseKey, dlUrl, meta, signal);
            if (mainRes) return mainRes;
            mainOpfsBlocked = true;
          } catch (mErr) {
            if ((mErr && mErr.name === 'AbortError') || userCancelledVaultDownload || perEpisodeCancelRequests.has(epId)) throw mErr;
            if (isQuotaExceededError(mErr)) {
              mErr.isQuotaExceeded = true;
              throw mErr;
            }
            lastErr = mErr;
            const mMsg = String(mErr && mErr.message ? mErr.message : '');
            const mName = String(mErr && mErr.name ? mErr.name : '');
            if (
              (mErr && mErr.isBackendUnsupported) ||
              ['SecurityError', 'NotAllowedError', 'NotSupportedError'].includes(mName)
            ) {
              mainOpfsBlocked = true;
              console.warn('OPFS chunked download unsupported, falling back to IndexedDB chunked storage:', mErr);
            } else if (/^HTTP\s+(400|403|404)\b/.test(mMsg)) {
              continue;
            } else {
              throw mErr;
            }
          }
        }

        try {
          return await runIdbChunkedFallbackDownload(epId, baseKey, dlUrl, meta, signal);
        } catch (idbErr) {
          if ((idbErr && idbErr.name === 'AbortError') || userCancelledVaultDownload || perEpisodeCancelRequests.has(epId)) throw idbErr;
          if (isQuotaExceededError(idbErr)) {
            idbErr.isQuotaExceeded = true;
            throw idbErr;
          }
          lastErr = idbErr;
          const idbMsg = String(idbErr && idbErr.message ? idbErr.message : '');
          if (/^HTTP\s+(400|403|404)\b/.test(idbMsg)) {
            continue;
          }
          throw idbErr;
        }
      }

      throw lastErr || new Error(t('vault.dl_failed'));
    }

    function enqueueEpisodeForVault(anime, episode, prioritize = false) {
      if (!episode || !episode.id) return false;
      if (isEpisodeInOfflineVault(episode.id)) return true;
      const streamUrl = episode.streamUrl || (episode.relPath ? ('/api/stream?file=' + encodeURIComponent(episode.relPath)) : '');
      if (!streamUrl) return false;
      const entry = {
        epId: episode.id,
        animeId: anime?.id || episode.animeId || 'unknown',
        animeTitle: anime?.title || episode.animeId || 'Anime',
        seasonNumber: Number(episode.seasonNumber || 1),
        episodeNumber: Number(episode.episodeNumber || 1),
        epTitle: episode.title || t('vault.ep_label', { ep: episode.episodeNumber || 1 }),
        streamUrl: streamUrl,
        sizeBytes: Number(episode.sizeBytes || 0),
        subtitles: Array.isArray(episode.subtitles) ? episode.subtitles : []
      };
      const existingIdx = vaultDownloadQueue.findIndex(item => item && item.epId === episode.id);
      if (existingIdx !== -1) {
        vaultDownloadQueue[existingIdx] = Object.assign({}, vaultDownloadQueue[existingIdx], entry);
        if (prioritize) {
          const targetIdx = (isVaultTransferActive && vaultDownloadQueue.length > 0) ? 1 : 0;
          if (existingIdx > targetIdx) {
            const [moved] = vaultDownloadQueue.splice(existingIdx, 1);
            vaultDownloadQueue.splice(targetIdx, 0, moved);
          }
        }
        persistVaultQueue();
        return true;
      }
      if (prioritize) {
        const targetIdx = (isVaultTransferActive && vaultDownloadQueue.length > 0) ? 1 : 0;
        vaultDownloadQueue.splice(targetIdx, 0, entry);
      } else {
        vaultDownloadQueue.push(entry);
      }
      persistVaultQueue();
      return true;
    }

    async function processVaultDownloadQueue() {
      if (isVaultTransferActive) return;
      stopVaultReconnectLoop();
      vaultDownloadQueue = vaultDownloadQueue.filter(item => item && item.epId && !isEpisodeInOfflineVault(item.epId));
      persistVaultQueue();
      if (vaultDownloadQueue.length === 0) {
        stopVaultBackgroundKeepAlive();
        if (typeof renderEpisodePlaylist === 'function') renderEpisodePlaylist();
        return;
      }

      isVaultTransferActive = true;
      userCancelledVaultDownload = false;
      primeVaultBackgroundKeepAlive();

      let abortedOrOffline = false;
      let quotaExceededStop = false;
      try {
        while (vaultDownloadQueue.length > 0 && !userCancelledVaultDownload) {
          const item = vaultDownloadQueue[0];
          if (!item || !item.epId || isEpisodeInOfflineVault(item.epId)) {
            vaultDownloadQueue.shift();
            persistVaultQueue();
            resolveVaultWaiters(item?.epId, true);
            continue;
          }
          if (perEpisodeCancelRequests.has(item.epId)) {
            const req = perEpisodeCancelRequests.get(item.epId);
            perEpisodeCancelRequests.delete(item.epId);
            vaultDownloadQueue = vaultDownloadQueue.filter(q => q && q.epId !== item.epId);
            persistVaultQueue();
            if (req && req.removePart) {
              await cleanupPartialDataForEpisode(item.epId);
            }
            resolveVaultWaiters(item.epId, false);
            continue;
          }

          activeVaultDownloadEpId = item.epId;
          const label = t('vault.anime_ep_label', { anime: item.animeTitle || 'Anime', ep: item.episodeNumber || 1 });
          const partial = getVaultPartial(item.epId);
          const seedLoaded = Number((partial && partial.downloadedBytes) || 0);
          const seedTotal = Number((partial && partial.totalBytes) || item.sizeBytes || 0);
          if (seedTotal > seedLoaded) {
            const quotaCheck = await checkVaultStorageQuota(seedTotal - seedLoaded);
            if (!quotaCheck.ok) {
              await cleanupPartialDataForEpisode(item.epId);
              const dropped = vaultDownloadQueue.splice(0);
              persistVaultQueue();
              dropped.forEach(d => resolveVaultWaiters(d && d.epId, false));
              quotaExceededStop = true;
              showFloatingToast(t('vault.quota_insufficient_err', { neededMb: quotaCheck.neededMb, freeMb: quotaCheck.freeMb }), 4500, 'alert');
              break;
            }
          }
          setVaultProgressUI(true, label, seedLoaded, seedTotal);

          let downloadedInlineSubs = [];
          if (Array.isArray(item.subtitles) && item.subtitles.length > 0) {
            try {
              const subResults = await Promise.allSettled(
                item.subtitles.map(async (s) => {
                  if (!s || !s.url) return null;
                  const resp = await fetch(s.url, { credentials: 'same-origin' });
                  if (!resp || !resp.ok) return null;
                  const vttText = await resp.text();
                  if (!vttText || !vttText.trim()) return null;
                  return {
                    lang: String(s.lang || 'tr'),
                    label: String(s.label || t('ai.sub_lang_tr')),
                    vttText: vttText
                  };
                })
              );
              downloadedInlineSubs = subResults
                .filter(r => r.status === 'fulfilled' && r.value)
                .map(r => r.value);
            } catch (subErr) {}
          }

          let itemDone = false;
          let transientAttempt = 0;
          const maxTransientRetries = 3;

          while (!itemDone && !userCancelledVaultDownload && !perEpisodeCancelRequests.has(item.epId)) {
            activeVaultAbortController = new AbortController();
            try {
              const result = await downloadItemToVaultWithResume(
                item.epId,
                item.streamUrl,
                item,
                activeVaultAbortController.signal
              );

              const storedFileKey = result.fileKey || getVaultFileKey(item.epId);
              offlineVaultIndex[item.epId] = {
                epId: item.epId,
                fileKey: storedFileKey,
                animeId: item.animeId,
                animeTitle: item.animeTitle,
                seasonNumber: item.seasonNumber,
                episodeNumber: item.episodeNumber,
                epTitle: item.epTitle,
                sizeBytes: result.sizeBytes,
                mimeType: result.mimeType,
                storageBackend: result.storageBackend,
                savedAt: Date.now()
              };
              if (downloadedInlineSubs.length > 0) {
                await saveVaultSubtitles(item.epId, storedFileKey, downloadedInlineSubs);
              }
              persistOfflineVaultIndex();
              clearVaultPartial(item.epId);

              vaultDownloadQueue = vaultDownloadQueue.filter(q => q && q.epId !== item.epId);
              persistVaultQueue();
              refreshOfflineVaultUI();
              if (typeof renderEpisodePlaylist === 'function') renderEpisodePlaylist();
              if (currentEpisode && currentEpisode.id === item.epId) {
                const vaultBadgeEl = document.getElementById('offlineVaultPlaybackBadge');
                if (vaultBadgeEl) vaultBadgeEl.classList.remove('hidden');
              }
              showFloatingToast(`${t('vault.btn_ready')}: ${label} (${formatVaultBytes(result.sizeBytes)})`, 3000, 'zap');
              resolveVaultWaiters(item.epId, true);
              itemDone = true;
            } catch (err) {
              if (userCancelledVaultDownload) {
                resolveVaultWaiters(item.epId, false);
                abortedOrOffline = true;
                break;
              }
              if (perEpisodeCancelRequests.has(item.epId)) {
                const req = perEpisodeCancelRequests.get(item.epId);
                perEpisodeCancelRequests.delete(item.epId);
                vaultDownloadQueue = vaultDownloadQueue.filter(q => q && q.epId !== item.epId);
                persistVaultQueue();
                if (req && req.removePart) {
                  await cleanupPartialDataForEpisode(item.epId);
                }
                resolveVaultWaiters(item.epId, false);
                itemDone = true;
                break;
              }
              if (isQuotaExceededError(err)) {
                await cleanupPartialDataForEpisode(item.epId);
                const dropped = vaultDownloadQueue.splice(0);
                persistVaultQueue();
                dropped.forEach(d => resolveVaultWaiters(d && d.epId, false));
                resolveVaultWaiters(item.epId, false);
                quotaExceededStop = true;
                itemDone = true;
                showFloatingToast(t('vault.quota_exceeded_err'), 4500, 'alert');
                break;
              }
              const errMsg = (err && err.message) ? String(err.message) : '';
              if (/^HTTP\s+(400|403|404)\b/.test(errMsg)) {
                await cleanupPartialDataForEpisode(item.epId);
                vaultDownloadQueue = vaultDownloadQueue.filter(q => q && q.epId !== item.epId);
                persistVaultQueue();
                showFloatingToast(t('vault.skipped_404', { label, error: errMsg }), 3000, 'alert');
                resolveVaultWaiters(item.epId, false);
                itemDone = true;
                break;
              }

              const serverAlive = await checkServerReachable(4000);
              applyVaultConnectionStatUI(serverAlive);
              if (!serverAlive) {
                showFloatingToast(t('vault.paused_offline', { host: window.location.host }), 3000, 'alert');
                abortedOrOffline = true;
                break;
              }

              transientAttempt++;
              if (transientAttempt <= maxTransientRetries) {
                const delayMs = transientAttempt * 1000;
                const pNow = getVaultPartial(item.epId);
                const lNow = Number((pNow && pNow.downloadedBytes) || seedLoaded);
                const tNow = Number((pNow && pNow.totalBytes) || seedTotal);
                setVaultProgressUI(true, t('vault.retrying_label', { label }), lNow, tNow);
                await new Promise(r => setTimeout(r, delayMs));
                continue;
              }

              showFloatingToast(t('vault.paused_retry', { label }), 3000, 'clock');
              abortedOrOffline = true;
              break;
            } finally {
              activeVaultAbortController = null;
            }
          }

          if (!itemDone && perEpisodeCancelRequests.has(item.epId)) {
            const req = perEpisodeCancelRequests.get(item.epId);
            perEpisodeCancelRequests.delete(item.epId);
            vaultDownloadQueue = vaultDownloadQueue.filter(q => q && q.epId !== item.epId);
            persistVaultQueue();
            if (req && req.removePart) {
              await cleanupPartialDataForEpisode(item.epId);
            }
            resolveVaultWaiters(item.epId, false);
          }

          activeVaultDownloadEpId = null;
          if (quotaExceededStop || abortedOrOffline || userCancelledVaultDownload) break;
        }
      } finally {
        isVaultTransferActive = false;
        activeVaultDownloadEpId = null;
        if (!userCancelledVaultDownload && !quotaExceededStop && abortedOrOffline && vaultDownloadQueue.length > 0) {
          startVaultReconnectLoop();
        } else {
          stopVaultReconnectLoop();
          stopVaultBackgroundKeepAlive();
          if (quotaExceededStop || vaultDownloadQueue.length === 0 || userCancelledVaultDownload) {
            setVaultProgressUI(false, '', 0, 0);
          }
        }
        refreshOfflineVaultUI();
        if (typeof renderEpisodePlaylist === 'function') renderEpisodePlaylist();
      }
    }

    async function saveEpisodeObjectToOfflineVault(anime, episode) {
      if (!episode || !episode.id) return false;
      if (isEpisodeInOfflineVault(episode.id)) return true;
      if (episode.purged || anime?.filesPurged) {
        showFloatingToast(t('vault.purged_err'));
        return false;
      }
      const streamUrl = episode.streamUrl || (episode.relPath ? ('/api/stream?file=' + encodeURIComponent(episode.relPath)) : '');
      if (!streamUrl) {
        showFloatingToast(t('vault.no_stream_url'));
        return false;
      }

      const partial = getVaultPartial(episode.id);
      const expectedTotal = Number((partial && partial.totalBytes) || episode.sizeBytes || 0);
      const alreadyLoaded = Number((partial && partial.downloadedBytes) || 0);
      if (expectedTotal > alreadyLoaded) {
        const quotaRes = await checkVaultStorageQuota(expectedTotal - alreadyLoaded);
        if (!quotaRes.ok) {
          stopVaultBackgroundKeepAlive();
          showFloatingToast(t('vault.quota_insufficient_err', { neededMb: quotaRes.neededMb, freeMb: quotaRes.freeMb }), 4500, 'alert');
          return false;
        }
      }

      userCancelledVaultDownload = false;
      const wasAlreadyQueued = isEpisodeInVaultQueue(episode.id);
      const wasActiveBefore = isVaultTransferActive;
      enqueueEpisodeForVault(anime, episode, true);
      refreshOfflineVaultUI();
      if (typeof renderEpisodePlaylist === 'function') renderEpisodePlaylist();

      if (wasActiveBefore) {
        if (!wasAlreadyQueued) {
          showFloatingToast(t('vault.queued_toast', { ep: episode.episodeNumber || 1, count: vaultDownloadQueue.length }), 3000, 'clock');
        } else {
          showFloatingToast(t('vault.already_queued', { ep: episode.episodeNumber || 1 }), 3000, 'clock');
        }
      }

      const donePromise = new Promise(resolve => {
        if (!activeVaultWaiters[episode.id]) activeVaultWaiters[episode.id] = [];
        activeVaultWaiters[episode.id].push(resolve);
      });
      if (!isVaultTransferActive) {
        processVaultDownloadQueue();
      }
      return await donePromise;
    }

    async function saveCurrentEpisodeToOfflineVault() {
      if (!currentEpisode) {
        showFloatingToast(t('vault.open_ep_first'));
        return;
      }
      if (!currentEpisode.purged && !currentAnime?.filesPurged && !isEpisodeInOfflineVault(currentEpisode.id)) {
        primeVaultBackgroundKeepAlive();
      }
      await saveEpisodeObjectToOfflineVault(currentAnime, currentEpisode);
    }

    async function saveEpisodeToOfflineVaultById(epId, ev) {
      if (ev) ev.stopPropagation();
      const ep = (currentEpisodeList || []).find(e => e.id === epId) || (currentEpisode && currentEpisode.id === epId ? currentEpisode : null);
      if (!ep) return;
      if (!ep.purged && !currentAnime?.filesPurged && !isEpisodeInOfflineVault(ep.id)) {
        primeVaultBackgroundKeepAlive();
      }
      await saveEpisodeObjectToOfflineVault(currentAnime, ep);
    }

    async function saveActiveSeriesToOfflineVault() {
      if (!currentAnime || !Array.isArray(currentEpisodeList) || currentEpisodeList.length === 0) {
        showFloatingToast(t('vault.open_series_first'));
        return;
      }
      const pending = currentEpisodeList.filter(
        ep => !isEpisodeInOfflineVault(ep.id) && !isEpisodeInVaultQueue(ep.id) && !(ep.purged || currentAnime?.filesPurged)
      );
      if (pending.length === 0) {
        if (vaultDownloadQueue.length > 0) {
          primeVaultBackgroundKeepAlive();
          showFloatingToast(t('vault.series_already_queued'));
          resumePendingVaultQueueIfReady();
        } else {
          showFloatingToast(t('vault.series_all_saved'));
        }
        return;
      }
      const totalNeededBytes = pending.reduce((sum, ep) => {
        const p = getVaultPartial(ep.id);
        const tot = Number((p && p.totalBytes) || ep.sizeBytes || 0);
        const loaded = Number((p && p.downloadedBytes) || 0);
        return sum + Math.max(0, tot - loaded);
      }, 0);
      if (totalNeededBytes > 0) {
        const quotaRes = await checkVaultStorageQuota(totalNeededBytes);
        if (!quotaRes.ok) {
          stopVaultBackgroundKeepAlive();
          showFloatingToast(t('vault.quota_insufficient_err', { neededMb: quotaRes.neededMb, freeMb: quotaRes.freeMb }), 4500, 'alert');
          return;
        }
      }
      userCancelledVaultDownload = false;
      primeVaultBackgroundKeepAlive();
      pending.forEach(ep => enqueueEpisodeForVault(currentAnime, ep));
      refreshOfflineVaultUI();
      if (typeof renderEpisodePlaylist === 'function') renderEpisodePlaylist();
      showFloatingToast(t('vault.series_queued_toast', { title: currentAnime.title, count: pending.length }), 3000, 'book');
      await processVaultDownloadQueue();
    }

    function triggerImportMp4ToVault() {
      const inp = document.getElementById('vaultImportMp4Input');
      if (!inp) return;
      inp.value = '';
      inp.click();
    }

    function parseEpisodeHintsFromFilename(filename) {
      const base = String(filename || '').replace(/\.[^.]+$/, '');
      const sMatch = base.match(/[sS](\d{1,2})[\s._-]*[eE](\d{1,3})/) || base.match(/(\d{1,2})\s*[xX]\s*(\d{1,3})/);
      if (sMatch) {
        return { season: parseInt(sMatch[1], 10), episode: parseInt(sMatch[2], 10) };
      }
      const eMatch = base.match(/(?:^|[\s._\-\[])[eE]?(\d{1,3})(?:$|[\s._\-\]vV])/);
      if (eMatch) {
        return { season: 1, episode: parseInt(eMatch[1], 10) };
      }
      return { season: 1, episode: null };
    }

    async function storeImportedFileInVault(epId, file, meta) {
      const key = getVaultFileKey(epId);
      const mime = file.type || 'video/mp4';
      if (navigator.storage && typeof navigator.storage.persist === 'function') {
        try { await navigator.storage.persist(); } catch (e) {}
      }
      if (hasOpfsSupport()) {
        try {
          const dir = await getOpfsVaultDir();
          const fh = await dir.getFileHandle(key, { create: true });
          if (typeof fh.createWritable === 'function') {
            const writable = await fh.createWritable();
            try {
              await writable.write(file);
              await writable.close();
            } catch (writeErr) {
              try {
                if (typeof writable.abort === 'function') await writable.abort();
              } catch (_) {}
              try { await dir.removeEntry(key); } catch (_) {}
              throw writeErr;
            }
            offlineVaultIndex[epId] = Object.assign({}, meta, { sizeBytes: file.size, mimeType: mime, storageBackend: 'opfs', savedAt: Date.now() });
            return;
          }
        } catch (e) {
          if (isQuotaExceededError(e)) throw e;
        }
      }
      await putBlobInIdb(key, file);
      offlineVaultIndex[epId] = Object.assign({}, meta, { sizeBytes: file.size, mimeType: mime, storageBackend: 'idb', savedAt: Date.now() });
    }

    async function importLocalVideoFilesToVault(rawFiles, options = {}) {
      const files = Array.from(rawFiles || []);
      if (files.length === 0) return { importedCount: 0, firstEpId: null };

      const totalFileBytes = files.reduce((sum, f) => sum + Math.max(0, Number((f && f.size) || 0)), 0);
      if (totalFileBytes > 0) {
        const quotaRes = await checkVaultStorageQuota(totalFileBytes);
        if (!quotaRes.ok) {
          showFloatingToast(t('vault.quota_insufficient_err', { neededMb: quotaRes.neededMb, freeMb: quotaRes.freeMb }), 4500, 'alert');
          return { importedCount: 0, firstEpId: null };
        }
      }

      const preferCurrent = Boolean(options.preferCurrentEpisodeOnSingle);
      let importedCount = 0;
      let firstEpId = null;

      try {
        for (let i = 0; i < files.length; i++) {
          const file = files[i];
          setVaultProgressUI(true, t('vault.importing_file', { name: file.name }), i + 1, files.length);
          const hint = parseEpisodeHintsFromFilename(file.name);
          const matchedAnimeByName = matchAnimeFromText(file.name);
          const targetAnime = matchedAnimeByName || currentAnime || null;
          let matchedEp = null;

          if (targetAnime && hint.episode !== null) {
            const epPool = (currentAnime && currentAnime.id === targetAnime.id && Array.isArray(currentEpisodeList) && currentEpisodeList.length > 0)
              ? currentEpisodeList
              : (getCachedEpisodesForAnime(targetAnime.id) || targetAnime.episodes || []);
            matchedEp = epPool.find(ep => Number(ep.episodeNumber) === hint.episode && Number(ep.seasonNumber || 1) === hint.season)
              || epPool.find(ep => Number(ep.episodeNumber) === hint.episode)
              || null;
          }
          if (!matchedEp && currentEpisode && files.length === 1 && (preferCurrent || !matchedAnimeByName)) {
            matchedEp = currentEpisode;
          }

          let epId;
          if (matchedEp) {
            epId = matchedEp.id;
          } else if (targetAnime && hint.episode !== null) {
            const padS = String(hint.season || 1).padStart(2, '0');
            const padE = String(hint.episode).padStart(2, '0');
            epId = `${targetAnime.id}-s${padS}e${padE}`;
          } else {
            epId = 'localvault-' + Date.now() + '-' + i + '-' + file.name.replace(/[^a-zA-Z0-9]/g, '').slice(0, 12);
          }

          const animeId = matchedEp ? (targetAnime?.id || matchedEp.animeId || currentAnime?.id || 'local-vault') : (targetAnime?.id || 'local-vault');
          const animeTitle = targetAnime?.title || t('vault.imported_from_phone');
          const epNum = matchedEp ? Number(matchedEp.episodeNumber || 1) : (hint.episode || (i + 1));

          await storeImportedFileInVault(epId, file, {
            epId: epId,
            fileKey: getVaultFileKey(epId),
            animeId: animeId,
            animeTitle: animeTitle,
            seasonNumber: matchedEp ? Number(matchedEp.seasonNumber || 1) : hint.season,
            episodeNumber: epNum,
            epTitle: matchedEp ? (matchedEp.title || t('vault.ep_label', { ep: epNum })) : ((targetAnime && hint.episode !== null) ? t('vault.ep_label', { ep: hint.episode }) : file.name.replace(/\.[^.]+$/, ''))
          });
          if (!firstEpId) firstEpId = epId;
          importedCount++;
        }
        if (!options.silentToast && importedCount > 0) {
          showFloatingToast(t('vault.imported_done', { count: importedCount }), 3000, 'folderOpen');
        }
      } catch (err) {
        if (isQuotaExceededError(err)) {
          showFloatingToast(t('vault.quota_exceeded_err'), 4500, 'alert');
        } else {
          showFloatingToast(t('vault.import_err', { error: (err && err.message) ? err.message : t('vault.unknown_err') }));
        }
      } finally {
        persistOfflineVaultIndex();
        setVaultProgressUI(false, '', 0, 0);
        refreshOfflineVaultUI();
        if (typeof renderEpisodePlaylist === 'function') renderEpisodePlaylist();
        if (typeof updateWatchVaultButton === 'function') updateWatchVaultButton();
      }
      return { importedCount, firstEpId };
    }

    async function handleImportMp4ToVault(event) {
      const files = Array.from((event && event.target && event.target.files) || []);
      await importLocalVideoFilesToVault(files, { preferCurrentEpisodeOnSingle: false });
    }

    async function manualSyncFromVaultModal() {
      try {
        await syncUserStateFromServer();
        await fetchLiveLibrary();
        showFloatingToast(t('vault.synced_toast'), 3000, 'refresh');
      } catch (err) {
        console.error('[Vault] Manual sync failed:', err);
        showFloatingToast(t('vault.unknown_err'), 3000, 'alert');
      }
    }

    function setSeasonFilter(season) {
      activeSeasonFilter = season;
      renderEpisodePlaylist();
    }

    function updateEarlyUpNextOverlay() {
      const card = document.getElementById('upNextEarlyCard');
      if (!card || !video || !currentEpisode || !currentEpisodeList) return;
      if (dismissedEarlyUpNextEpId === currentEpisode.id) {
        card.classList.add('hidden');
        return;
      }
      const idx = currentEpisodeList.findIndex(ep => ep.id === currentEpisode.id);
      if (idx === -1 || idx + 1 >= currentEpisodeList.length) {
        card.classList.add('hidden');
        return;
      }
      const dur = video.duration || 0;
      const rem = dur - (video.currentTime || 0);
      if (dur > 180 && rem <= 90 && rem > 3) {
        const nextEp = currentEpisodeList[idx + 1];
        const titleEl = document.getElementById('upNextEarlyTitle');
        if (titleEl) {
          titleEl.textContent = `S${String(nextEp.seasonNumber || 1).padStart(2, '0')}E${String(nextEp.episodeNumber || 1).padStart(2, '0')} — ${nextEp.title || t('vault.ep_label', { ep: nextEp.episodeNumber })}`;
        }
        card.classList.remove('hidden');
      } else {
        card.classList.add('hidden');
      }
    }

    function dismissEarlyUpNext() {
      if (currentEpisode) dismissedEarlyUpNextEpId = currentEpisode.id;
      const card = document.getElementById('upNextEarlyCard');
      if (card) card.classList.add('hidden');
    }
