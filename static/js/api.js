
    if (typeof window !== 'undefined') {
      window.anilistTokenState = window.anilistTokenState || { hasToken: false, maskedToken: '' };
      window.lanAuthState = window.lanAuthState || { pinEnabled: false, authenticated: true, isLocalhost: true, envManaged: false };
    }

    function _lanTr(key, fallback, vars) {
      if (typeof t === 'function') {
        const out = t(key, vars);
        if (out && out !== key) return out;
      }
      let s = String(fallback || '');
      if (vars && typeof vars === 'object') {
        Object.keys(vars).forEach((k) => { s = s.replace(`{${k}}`, String(vars[k])); });
      }
      return s;
    }

    function _clearClientCachesForLock() {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.removeItem('animestreamhub_cached_library_v1');
          localStorage.removeItem('animestreamhub_watch_history_v1');
        }
      } catch (_) {}
      try {
        if (typeof caches !== 'undefined' && typeof caches.keys === 'function') {
          caches.keys().then((keys) => {
            keys.forEach((k) => {
              if (k.includes('api') || k.includes('poster')) {
                caches.delete(k).catch(() => {});
              }
            });
          }).catch(() => {});
        }
      } catch (_) {}
    }

    function showLanPinGate(reasonMsg = '') {
      if (typeof document === 'undefined') return;
      _clearClientCachesForLock();
      const modal = document.getElementById('lanPinGateModal');
      if (modal) modal.classList.remove('hidden');
      const errEl = document.getElementById('lanPinUnlockError');
      if (errEl) errEl.textContent = String(reasonMsg || '');
      const inp = document.getElementById('lanPinUnlockInput');
      if (inp) {
        inp.value = '';
        setTimeout(() => { try { inp.focus(); } catch (_) {} }, 50);
      }
    }

    function hideLanPinGate() {
      if (typeof document === 'undefined') return;
      const modal = document.getElementById('lanPinGateModal');
      if (modal) modal.classList.add('hidden');
      const errEl = document.getElementById('lanPinUnlockError');
      if (errEl) errEl.textContent = '';
    }

    async function checkLanAuthStatus() {
      const state = (typeof window !== 'undefined')
        ? (window.lanAuthState = window.lanAuthState || { pinEnabled: false, authenticated: true, isLocalhost: true, envManaged: false })
        : { pinEnabled: false, authenticated: true, isLocalhost: true, envManaged: false };
      if (typeof isStandaloneFileMode === 'function' && isStandaloneFileMode()) return state;
      try {
        const res = await fetch('/api/lan-auth/status', { credentials: 'same-origin', cache: 'no-store' });
        if (!res.ok) return state;
        const data = await res.json().catch(() => ({}));
        state.pinEnabled = Boolean(data.pinEnabled);
        state.authenticated = Boolean(data.authenticated);
        state.isLocalhost = Boolean(data.isLocalhost);
        state.envManaged = Boolean(data.envManaged);
      } catch (_) {}
      return state;
    }

    async function submitLanPinUnlock(ev) {
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
      const inp = document.getElementById('lanPinUnlockInput');
      const btn = document.getElementById('lanPinUnlockSubmitBtn');
      const errEl = document.getElementById('lanPinUnlockError');
      const pin = inp ? String(inp.value || '').trim() : '';
      if (pin.length < 4) {
        if (errEl) errEl.textContent = _lanTr('lanPin.err_min', 'PIN must be at least 4 characters.');
        return;
      }
      if (btn) btn.disabled = true;
      if (errEl) errEl.textContent = '';
      try {
        const res = await fetch('/api/lan-auth/verify', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Alcheire' },
          body: JSON.stringify({ pin })
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.authenticated) {
          window.lanAuthState.authenticated = true;
          window.lanAuthState.pinEnabled = Boolean(data.pinEnabled);
          hideLanPinGate();
          if (typeof window.onLanPinUnlocked === 'function') {
            window.onLanPinUnlocked();
          } else {
            window.location.reload();
          }
          return;
        }
        if (res.status === 429) {
          if (errEl) errEl.textContent = _lanTr('lanPin.err_locked', 'Too many attempts. Try again in {sec} seconds.', { sec: Number(data.retryAfter || 60) });
        } else if (res.status === 401) {
          if (errEl) errEl.textContent = _lanTr('lanPin.err_invalid', 'Incorrect PIN. Remaining attempts: {remaining}', { remaining: Number(data.remainingAttempts ?? 0) });
        } else {
          if (errEl) errEl.textContent = String(data.error || _lanTr('lanPin.err_generic', 'Verification failed. Please try again.'));
        }
      } catch (_) {
        if (errEl) errEl.textContent = _lanTr('lanPin.err_generic', 'Verification failed. Please try again.');
      } finally {
        if (btn) btn.disabled = false;
      }
    }

    async function logoutLanPinSession() {
      try {
        await fetch('/api/lan-auth/logout', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'X-Requested-With': 'Alcheire' }
        });
      } catch (_) {}
      if (typeof window !== 'undefined' && window.lanAuthState) {
        window.lanAuthState.authenticated = false;
      }
      _clearClientCachesForLock();
      if (typeof showFloatingToast === 'function') {
        showFloatingToast(_lanTr('lanPin.toast_locked', 'Phone session locked.'));
      }
      showLanPinGate();
    }

    async function syncLanPinSettingsUI() {
      const st = await checkLanAuthStatus();
      const sec = document.getElementById('gsetLanPinSection');
      const controls = document.getElementById('gsetLanPinControls');
      const badge = document.getElementById('gsetLanPinStatusBadge');
      const clearBtn = document.getElementById('gsetLanPinClearBtn');
      const lockBtn = document.getElementById('gsetLanPinLockBtn');
      const qrBadge = document.getElementById('mobileQrPinStatusBadge');
      const qrManageBtn = document.getElementById('mobileQrManagePinBtn');

      if (sec) sec.classList.toggle('hidden', !st.isLocalhost);
      if (controls) controls.classList.toggle('hidden', Boolean(st.envManaged));
      if (badge) {
        if (st.envManaged) {
          badge.textContent = _lanTr('lanPin.status_env', 'Env-managed');
          badge.className = 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-950/50 border border-amber-700/60 text-amber-200';
        } else if (st.pinEnabled) {
          badge.textContent = _lanTr('lanPin.status_on', 'Active');
          badge.className = 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-950/50 border border-emerald-700/60 text-emerald-200';
        } else {
          badge.textContent = _lanTr('lanPin.status_off', 'Off');
          badge.className = 'px-2 py-0.5 rounded-full text-[10px] font-semibold bg-zinc-900 border border-zinc-700 text-zinc-400';
        }
      }
      if (clearBtn) clearBtn.classList.toggle('hidden', !st.pinEnabled || Boolean(st.envManaged));
      if (lockBtn) lockBtn.classList.toggle('hidden', Boolean(st.isLocalhost) || !st.pinEnabled || !st.authenticated);
      if (qrBadge) {
        qrBadge.textContent = st.pinEnabled
          ? _lanTr('lanPin.qr_badge_on', 'PIN protection: Active (PIN is not included in the QR code)')
          : _lanTr('lanPin.qr_badge_off', 'PIN protection: Off');
      }
      if (qrManageBtn) qrManageBtn.classList.toggle('hidden', !st.isLocalhost);
    }

    async function saveLanPinFromSettings() {
      const inp = document.getElementById('gsetLanPinInput');
      const pin = inp ? String(inp.value || '').trim() : '';
      if (pin.length < 4 || pin.length > 32) {
        if (typeof showFloatingToast === 'function') showFloatingToast(_lanTr('lanPin.err_min', 'PIN must be at least 4 characters.'));
        return;
      }
      try {
        const res = await apiFetch('/api/lan-auth/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'set', pin })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (typeof showFloatingToast === 'function') showFloatingToast(String(data.error || _lanTr('lanPin.err_generic', 'Operation failed.')));
          return;
        }
        if (inp) inp.value = '';
        await syncLanPinSettingsUI();
        if (typeof showFloatingToast === 'function') showFloatingToast(_lanTr('lanPin.toast_saved', 'Wi-Fi PIN saved.'));
      } catch (_) {
        if (typeof showFloatingToast === 'function') showFloatingToast(_lanTr('lanPin.err_generic', 'Operation failed.'));
      }
    }

    async function clearLanPinFromSettings() {
      try {
        const res = await apiFetch('/api/lan-auth/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'clear' })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (typeof showFloatingToast === 'function') showFloatingToast(String(data.error || _lanTr('lanPin.err_generic', 'Operation failed.')));
          return;
        }
        await syncLanPinSettingsUI();
        if (typeof showFloatingToast === 'function') showFloatingToast(_lanTr('lanPin.toast_cleared', 'Wi-Fi PIN removed.'));
      } catch (_) {
        if (typeof showFloatingToast === 'function') showFloatingToast(_lanTr('lanPin.err_generic', 'Operation failed.'));
      }
    }

    async function apiFetch(url, opts = {}) {
      const {
        timeoutMs = 15000,
        signal: externalSignal,
        headers: rawHeaders,
        ...restOpts
      } = (opts && typeof opts === 'object') ? opts : {};

      const headers = new Headers(rawHeaders || {});
      if (!headers.has('X-Requested-With')) {
        headers.set('X-Requested-With', 'Alcheire');
      }

      const useTimeout = typeof timeoutMs === 'number' && timeoutMs > 0 && isFinite(timeoutMs);
      const ctrl = (typeof AbortController !== 'undefined' && (useTimeout || externalSignal))
        ? new AbortController()
        : null;
      let timer = null;
      let onExternalAbort = null;

      if (ctrl) {
        if (externalSignal) {
          if (externalSignal.aborted) {
            ctrl.abort(externalSignal.reason);
          } else if (typeof externalSignal.addEventListener === 'function') {
            onExternalAbort = () => ctrl.abort(externalSignal.reason);
            externalSignal.addEventListener('abort', onExternalAbort, { once: true });
          }
        }
        if (useTimeout) {
          timer = setTimeout(() => ctrl.abort(), timeoutMs);
        }
      }

      try {
        const resp = await fetch(url, {
          ...restOpts,
          credentials: restOpts.credentials || 'same-origin',
          headers,
          signal: ctrl ? ctrl.signal : externalSignal
        });
        if (resp && resp.status === 401 && !String(url || '').includes('/api/lan-auth/')) {
          try {
            const errData = await resp.clone().json().catch(() => ({}));
            if (errData && errData.errorCode === 'LAN_PIN_REQUIRED' && typeof showLanPinGate === 'function') {
              showLanPinGate(errData.error || '');
            }
          } catch (_) {}
        }
        return resp;
      } finally {
        if (timer !== null) clearTimeout(timer);
        if (externalSignal && onExternalAbort && typeof externalSignal.removeEventListener === 'function') {
          externalSignal.removeEventListener('abort', onExternalAbort);
        }
      }
    }

    function _getLegacyAniListTokenKey() {
      return (typeof STORAGE_ANILIST_TOKEN_KEY !== 'undefined') ? STORAGE_ANILIST_TOKEN_KEY : 'ash_anilist_token_v1';
    }

    function syncAniListTokenPlaceholders() {
      if (typeof document === 'undefined') return;
      const state = (typeof window !== 'undefined' && window.anilistTokenState) ? window.anilistTokenState : { hasToken: false, maskedToken: '' };
      const hasTok = Boolean(state && state.hasToken);
      const masked = String((state && state.maskedToken) || '').trim();
      ['anilistTokenInput', 'gsetAnilistTokenInput'].forEach(id => {
        const inp = document.getElementById(id);
        if (!inp) return;
        if (!inp.dataset.defaultPlaceholder) {
          inp.dataset.defaultPlaceholder = inp.getAttribute('placeholder') || '';
        }
        inp.placeholder = hasTok
          ? (typeof t === 'function' ? t('anilist.token_saved_placeholder', { masked: masked || '••••' }) : (masked || 'Token saved'))
          : inp.dataset.defaultPlaceholder;
      });
    }

    async function syncAniListTokenFromServer() {
      const state = (typeof window !== 'undefined')
        ? (window.anilistTokenState = window.anilistTokenState || { hasToken: false, maskedToken: '' })
        : { hasToken: false, maskedToken: '' };
      if (isStandaloneFileMode()) return state;

      const legacyKey = _getLegacyAniListTokenKey();
      let legacyToken = '';
      try {
        if (typeof localStorage !== 'undefined') {
          legacyToken = String(localStorage.getItem(legacyKey) || '').trim();
        }
      } catch (_) {}

      try {
        const res = await apiFetch('/api/anilist/token', { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          state.hasToken = Boolean(data && data.hasToken);
          state.maskedToken = String((data && data.maskedToken) || '');
          if (!state.hasToken && legacyToken) {
            const migRes = await apiFetch('/api/anilist/token', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ token: legacyToken })
            });
            if (migRes.ok) {
              const migData = await migRes.json().catch(() => ({}));
              state.hasToken = Boolean(migData && migData.hasToken !== undefined ? migData.hasToken : true);
              state.maskedToken = String((migData && migData.maskedToken) || '');
            }
          }
          if (legacyToken) {
            try {
              if (typeof localStorage !== 'undefined') localStorage.removeItem(legacyKey);
            } catch (_) {}
          }
        }
      } catch (_) {}

      syncAniListTokenPlaceholders();
      if (typeof updateGlobalSettingsCategorySummaries === 'function') updateGlobalSettingsCategorySummaries();
      if (typeof renderAniListBulkTab === 'function') renderAniListBulkTab();
      return state;
    }

    async function saveAniListTokenToServer(token) {
      const clean = String(token || '').trim();
      if (!clean) return { ok: false, error: 'Empty token' };
      const res = await apiFetch('/api/anilist/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: clean })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || ('HTTP ' + res.status));
      }
      if (typeof window !== 'undefined') {
        window.anilistTokenState = {
          hasToken: Boolean(data.hasToken !== undefined ? data.hasToken : true),
          maskedToken: String(data.maskedToken || '')
        };
      }
      try {
        if (typeof localStorage !== 'undefined') localStorage.removeItem(_getLegacyAniListTokenKey());
      } catch (_) {}
      syncAniListTokenPlaceholders();
      if (typeof updateGlobalSettingsCategorySummaries === 'function') updateGlobalSettingsCategorySummaries();
      if (typeof renderAniListBulkTab === 'function') renderAniListBulkTab();
      return data;
    }

    async function clearAniListTokenOnServer() {
      const res = await apiFetch('/api/anilist/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clear: true })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || ('HTTP ' + res.status));
      }
      if (typeof window !== 'undefined') {
        window.anilistTokenState = { hasToken: false, maskedToken: '' };
      }
      try {
        if (typeof localStorage !== 'undefined') localStorage.removeItem(_getLegacyAniListTokenKey());
      } catch (_) {}
      syncAniListTokenPlaceholders();
      if (typeof updateGlobalSettingsCategorySummaries === 'function') updateGlobalSettingsCategorySummaries();
      if (typeof renderAniListBulkTab === 'function') renderAniListBulkTab();
      return data;
    }

    function initSettings() {
      try {
        const raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            if (parsed.player && typeof parsed.player === 'object') {
              const prevFilters = Object.assign({}, userSettings.player.videoFilters);
              const prevSeekGuard = Object.assign({}, userSettings.player.seekGuard);
              const prevScreenLock = Object.assign({}, userSettings.player.screenLock);
              const prevScrubPreview = Object.assign({}, userSettings.player.scrubPreview);
              const prevControlBar = Object.assign({}, userSettings.player.controlBar);
              userSettings.player = Object.assign({}, userSettings.player, parsed.player);
              userSettings.player.videoFilters = Object.assign(
                prevFilters,
                (parsed.player.videoFilters && typeof parsed.player.videoFilters === 'object') ? parsed.player.videoFilters : {}
              );
              userSettings.player.seekGuard = Object.assign(
                prevSeekGuard,
                (parsed.player.seekGuard && typeof parsed.player.seekGuard === 'object') ? parsed.player.seekGuard : {}
              );
              userSettings.player.screenLock = Object.assign(
                prevScreenLock,
                (parsed.player.screenLock && typeof parsed.player.screenLock === 'object') ? parsed.player.screenLock : {}
              );
              userSettings.player.scrubPreview = Object.assign(
                prevScrubPreview,
                (parsed.player.scrubPreview && typeof parsed.player.scrubPreview === 'object') ? parsed.player.scrubPreview : {}
              );
              userSettings.player.controlBar = Object.assign(
                prevControlBar,
                (parsed.player.controlBar && typeof parsed.player.controlBar === 'object') ? parsed.player.controlBar : {}
              );
            }
            if (parsed.ui && typeof parsed.ui === 'object') {
              userSettings.ui = Object.assign({}, userSettings.ui, parsed.ui);
            } else if (typeof parsed.ui === 'string') {
              userSettings.ui = { theme: 'dark-minimal', accentColor: parsed.ui };
            }
            if (parsed.shortcuts && typeof parsed.shortcuts === 'object') {
              userSettings.shortcuts = Object.assign({}, userSettings.shortcuts, parsed.shortcuts);
            }
            if (parsed.libraryPath) userSettings.libraryPath = parsed.libraryPath;
          }
        }
      } catch (e) {
        console.warn('Failed to parse user settings, using defaults', e);
      }
      if (!userSettings.ui || typeof userSettings.ui !== 'object') {
        userSettings.ui = {
          theme: 'dark-minimal',
          accentColor: 'slate',
          crimsonThemeUnlocked: false,
          batteryMode: 'auto',
          cardDensity: 'standard',
          showHeroBanner: true,
          showCompletedShelf: true,
          showNewsStrip: false,
          settingsLayoutMode: 'hybrid'
        };
      }
      if (typeof _ensureUiSettingsSchema === 'function') _ensureUiSettingsSchema();
      applyThemeAccent(userSettings.ui.accentColor || 'slate');
      updateSkipStepUI();
      const rawDefaultSpeed = parseFloat(userSettings.player.defaultSpeed);
      const initSpeed = (Number.isFinite(rawDefaultSpeed) && rawDefaultSpeed > 0)
        ? Math.min(1.0, Math.max(0.5, rawDefaultSpeed))
        : 1.0;
      userSettings.player.defaultSpeed = initSpeed;
      userSettings.player.allowedSpeeds = [0.5, 0.75, 1.0];
      if (video) {
        video.volume = userSettings.player.defaultVolume ?? 0.8;
        video.muted = Boolean(userSettings.player.isMuted);
        video.playbackRate = initSpeed;
        if (volumeSlider) volumeSlider.value = video.volume;
        setMuteButtonUI(video.muted || video.volume === 0);
        if (speedSelect) speedSelect.value = formatSpeedSelectVal(initSpeed);
      }
      if (typeof applyTheaterModeLayout === 'function') {
        applyTheaterModeLayout(Boolean(userSettings.player.theaterMode));
      } else {
        const col = document.getElementById('playerColumn');
        if (col) {
          col.className = userSettings.player.theaterMode ? 'lg:col-span-3 space-y-4 min-w-0' : 'lg:col-span-2 space-y-4 min-w-0';
        }
      }
      if (typeof syncVideoFilterControlsUI === 'function') syncVideoFilterControlsUI();
      if (typeof applyVideoFilters === 'function') applyVideoFilters();
      if (typeof initSleepTimerPcVisibility === 'function') initSleepTimerPcVisibility();
      if (typeof applyAllPlayerSettingsRuntime === 'function') applyAllPlayerSettingsRuntime();
      if (typeof applyUiAppearanceSettings === 'function') applyUiAppearanceSettings();
    }

    function saveUserSettings() {
      try {
        localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(userSettings));
      } catch (e) {
        console.error('Error saving user settings:', e);
      }
    }

    function initWatchHistory() {
      try {
        const raw = localStorage.getItem(STORAGE_HISTORY_KEY);
        if (raw) {
          watchHistory = JSON.parse(raw);
        }
      } catch (e) {
        console.warn('Failed to parse watch history', e);
      }

      if (!watchHistory || typeof watchHistory !== 'object' || !watchHistory.animes) {
        watchHistory = {
          version: '1.0',
          lastUpdated: Date.now(),
          lastWatched: null,
          animes: {}
        };
      }
      if (typeof sanitizeWatchHistory === 'function') {
        const res = sanitizeWatchHistory(watchHistory);
        watchHistory = res.history;
        if (res.modified) {
          try { localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(watchHistory)); } catch (e) {}
          _markHistoryDirty();
        }
      }
    }

    function updateConnectivityBadge(isOnline, suffix = '') {
      const badge = document.getElementById('serverStatusBadge');
      const txt = document.getElementById('serverStatusText');
      const dot = document.getElementById('serverStatusDot');
      if (badge && badge.classList) {
        badge.classList.toggle('hidden', Boolean(isOnline));
        badge.classList.toggle('flex', !isOnline);
      }
      if (txt) {
        if (!isOnline) {
          txt.textContent = (typeof t === 'function') ? t('api.status_offline') : 'Offline';
        } else {
          txt.textContent = suffix || ((typeof t === 'function') ? t('api.status_connected', { port: window.location.port || '5000' }) : ('Connected (' + (window.location.port || '5000') + ')'));
        }
      }
      if (dot) {
        dot.className = isOnline ? 'w-2 h-2 rounded-full bg-emerald-500' : 'w-2 h-2 rounded-full bg-amber-400';
      }
    }

    function _markHistoryDirty() {
      try {
        localStorage.setItem(STORAGE_DIRTY_HISTORY_KEY, '1');
        localStorage.setItem(STORAGE_DIRTY_STATE_KEY, '1');
      } catch (e) {}
    }

    function _markExtrasDirty() {
      try {
        localStorage.setItem(STORAGE_DIRTY_EXTRAS_KEY, '1');
        localStorage.setItem(STORAGE_DIRTY_STATE_KEY, '1');
      } catch (e) {}
    }

    function _isHistoryDirty() {
      try {
        return localStorage.getItem(STORAGE_DIRTY_HISTORY_KEY) === '1' ||
          (localStorage.getItem(STORAGE_DIRTY_STATE_KEY) === '1' && localStorage.getItem(STORAGE_DIRTY_EXTRAS_KEY) !== '1');
      } catch (e) { return false; }
    }

    function _isExtrasDirty() {
      try {
        return localStorage.getItem(STORAGE_DIRTY_EXTRAS_KEY) === '1' ||
          (localStorage.getItem(STORAGE_DIRTY_STATE_KEY) === '1' && localStorage.getItem(STORAGE_DIRTY_HISTORY_KEY) !== '1');
      } catch (e) { return false; }
    }

    function _hasAnyDirtyState() {
      try {
        return localStorage.getItem(STORAGE_DIRTY_HISTORY_KEY) === '1' ||
          localStorage.getItem(STORAGE_DIRTY_EXTRAS_KEY) === '1' ||
          localStorage.getItem(STORAGE_DIRTY_STATE_KEY) === '1';
      } catch (e) { return false; }
    }

    const STORAGE_PENDING_REPLACE_KEY = 'animestreamhub_pending_replace_v1';
    let pendingServerReplace = (function () {
      try {
        return typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_PENDING_REPLACE_KEY) === '1';
      } catch (e) { return false; }
    })();

    function _isPendingServerReplace() {
      if (pendingServerReplace) return true;
      try {
        return typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_PENDING_REPLACE_KEY) === '1';
      } catch (e) { return false; }
    }

    function _setPendingServerReplace(flag) {
      pendingServerReplace = Boolean(flag);
      try {
        if (typeof localStorage === 'undefined') return;
        if (pendingServerReplace) localStorage.setItem(STORAGE_PENDING_REPLACE_KEY, '1');
        else localStorage.removeItem(STORAGE_PENDING_REPLACE_KEY);
      } catch (e) {}
    }

    function isStandaloneFileMode() {
      return typeof window !== 'undefined' && window.location && window.location.protocol === 'file:';
    }

    function saveWatchHistory(syncToServer = true, opts = {}) {
      if (syncToServer && watchHistory) {
        watchHistory.lastUpdated = Date.now();
        lastLocalMutationTs = watchHistory.lastUpdated;
        lastLocalHistoryMutationTs = watchHistory.lastUpdated;
        _markHistoryDirty();
        if (opts && opts.replace) {
          _setPendingServerReplace(true);
        }
      }
      try {
        localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(watchHistory));
      } catch (e) {
        console.error('Error saving watch history to localStorage:', e);
      }
      if (syncToServer) {
        scheduleServerStatePush((opts && typeof opts.immediate === 'boolean' && opts.immediate) ? 0 : 900);
      }
    }

    function initUserExtras() {
      try {
        const raw = localStorage.getItem(STORAGE_EXTRAS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            userExtras.updatedAt = Number(parsed.updatedAt || 0);
            userExtras.ratings = (parsed.ratings && typeof parsed.ratings === 'object') ? parsed.ratings : {};
            userExtras.favorites = Array.isArray(parsed.favorites) ? parsed.favorites : [];
            if (parsed.collections && typeof parsed.collections === 'object') {
              userExtras.collections = parsed.collections;
            }
            userExtras.episodeNotes = (parsed.episodeNotes && typeof parsed.episodeNotes === 'object') ? parsed.episodeNotes : {};
            userExtras.autoScrobble = Boolean(parsed.autoScrobble);
            userExtras.pendingAniListQueue = Array.isArray(parsed.pendingAniListQueue) ? parsed.pendingAniListQueue : [];
            userExtras.watchlist = Array.isArray(parsed.watchlist) ? parsed.watchlist : [];
            userExtras.watchActivityLog = (parsed.watchActivityLog && typeof parsed.watchActivityLog === 'object') ? parsed.watchActivityLog : {};
            userExtras.crimsonThemeUnlocked = Boolean(parsed.crimsonThemeUnlocked);
            userExtras.siteTheme = (parsed.siteTheme === 'crimson-alchemy') ? 'crimson-alchemy' : 'normal';
            userExtras.keybindings = (parsed.keybindings && typeof parsed.keybindings === 'object' && !Array.isArray(parsed.keybindings))
              ? Object.assign({}, parsed.keybindings)
              : {};
            userExtras.subtitleStyle = (parsed.subtitleStyle && typeof parsed.subtitleStyle === 'object' && !Array.isArray(parsed.subtitleStyle))
              ? Object.assign({}, DEFAULT_SUBTITLE_STYLE, parsed.subtitleStyle)
              : { ...DEFAULT_SUBTITLE_STYLE };
            userExtras.subtitleOffsets = (parsed.subtitleOffsets && typeof parsed.subtitleOffsets === 'object' && !Array.isArray(parsed.subtitleOffsets))
              ? {
                  series: (parsed.subtitleOffsets.series && typeof parsed.subtitleOffsets.series === 'object') ? Object.assign({}, parsed.subtitleOffsets.series) : {},
                  episodes: (parsed.subtitleOffsets.episodes && typeof parsed.subtitleOffsets.episodes === 'object') ? Object.assign({}, parsed.subtitleOffsets.episodes) : {}
                }
              : { series: {}, episodes: {} };
            userExtras.dismissedMissing = (parsed.dismissedMissing && typeof parsed.dismissedMissing === 'object' && !Array.isArray(parsed.dismissedMissing))
              ? Object.assign({}, parsed.dismissedMissing)
              : {};
            userExtras.language = (typeof parsed.language === 'string' && ['tr', 'en', 'de'].includes(parsed.language.trim().toLowerCase()))
              ? parsed.language.trim().toLowerCase()
              : '';
            userExtras.autoStopOnBrowserClose = Boolean(parsed.autoStopOnBrowserClose);
          }
        }
      } catch (e) {
        console.warn('Failed to parse user extras:', e);
      }
      if (typeof applySubtitleStyle === 'function') applySubtitleStyle();
      if (typeof isCrimsonAlchemyUnlocked === 'function' && isCrimsonAlchemyUnlocked()) {
        userExtras.crimsonThemeUnlocked = true;
        if (userSettings && userSettings.ui) userSettings.ui.crimsonThemeUnlocked = true;
      }
      if (typeof updateWatchlistBadgeCount === 'function') updateWatchlistBadgeCount();
      if (typeof syncDynamicShortcutHintLabels === 'function') syncDynamicShortcutHintLabels();
    }

    function saveUserExtras(syncToServer = true) {
      userExtras.updatedAt = Date.now();
      if (syncToServer) {
        lastLocalMutationTs = userExtras.updatedAt;
        lastLocalExtrasMutationTs = userExtras.updatedAt;
        _markExtrasDirty();
      }
      try {
        localStorage.setItem(STORAGE_EXTRAS_KEY, JSON.stringify(userExtras));
      } catch (e) {
        console.error('Error saving user extras:', e);
      }
      renderAniListPendingBanner();
      if (typeof updateWatchlistBadgeCount === 'function') updateWatchlistBadgeCount();
      if (syncToServer) {
        scheduleServerStatePush(250);
      }
    }

    function scheduleServerStatePush(delayMs = 900) {
      if (isStandaloneFileMode()) return;
      if (serverSyncTimer) clearTimeout(serverSyncTimer);
      serverSyncTimer = setTimeout(async () => {
        const sendHistory = _isHistoryDirty();
        const sendExtras = _isExtrasDirty();
        if (!sendHistory && !sendExtras) return;
        const pushStartTs = Date.now();
        const sendReplace = _isPendingServerReplace();
        const bodyPayload = {};
        if (sendHistory) bodyPayload.watchHistory = watchHistory;
        if (sendExtras) {
          bodyPayload.userExtras = userExtras;
          bodyPayload.clientExtrasUpdatedAt = Number(userExtras.updatedAt || 0);
        }
        if (sendReplace) {
          bodyPayload.replace = true;
        }
        try {
          const res = await apiFetch('/api/user-state', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(bodyPayload)
          });
          if (res.ok) {
            try {
              if (sendReplace && lastLocalHistoryMutationTs <= pushStartTs) {
                _setPendingServerReplace(false);
              }
              if (sendHistory && lastLocalHistoryMutationTs <= pushStartTs) {
                localStorage.removeItem(STORAGE_DIRTY_HISTORY_KEY);
              }
              if (sendExtras && lastLocalExtrasMutationTs <= pushStartTs) {
                localStorage.removeItem(STORAGE_DIRTY_EXTRAS_KEY);
              }
              if (localStorage.getItem(STORAGE_DIRTY_HISTORY_KEY) !== '1' && localStorage.getItem(STORAGE_DIRTY_EXTRAS_KEY) !== '1') {
                localStorage.removeItem(STORAGE_DIRTY_STATE_KEY);
              }
            } catch (e) {}
          }
        } catch (e) {
          // Server unreachable right now; dirty flags keep offline state for next retry
        }
      }, delayMs);
    }

    function flushServerStateWithKeepalive() {
      if (isStandaloneFileMode()) return;
      if (serverSyncTimer) {
        clearTimeout(serverSyncTimer);
        serverSyncTimer = null;
      }
      const sendHistory = _isHistoryDirty();
      const sendExtras = _isExtrasDirty();
      if (!sendHistory && !sendExtras) return;
      const bodyPayload = {};
      if (sendHistory) bodyPayload.watchHistory = watchHistory;
      if (sendExtras) {
        bodyPayload.userExtras = userExtras;
        bodyPayload.clientExtrasUpdatedAt = Number(userExtras.updatedAt || 0);
      }
      if (_isPendingServerReplace()) {
        bodyPayload.replace = true;
      }
      try {
        apiFetch('/api/user-state', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bodyPayload),
          keepalive: true,
          timeoutMs: 0
        }).catch(() => {});
      } catch (e) {}
    }

    function _mergePendingAniListQueues(locList, srvList) {
      const byKey = {};
      [...(Array.isArray(locList) ? locList : []), ...(Array.isArray(srvList) ? srvList : [])].forEach(item => {
        if (!item || typeof item !== 'object') return;
        const progress = Number(item.progress || 0);
        const title = String(item.title || '').trim();
        const mediaId = item.mediaId ? Number(item.mediaId) : null;
        if (progress <= 0 || (!title && !mediaId)) return;
        const key = mediaId ? ('id:' + mediaId) : ('t:' + title.toLowerCase());
        if (!byKey[key] || progress >= Number(byKey[key].progress || 0)) {
          byKey[key] = {
            animeId: item.animeId || '',
            mediaId: mediaId,
            title: title,
            progress: progress,
            status: item.status || null,
            queuedAt: Number(item.queuedAt || Date.now())
          };
        }
      });
      return Object.values(byKey);
    }

    function _mergeStringArraysUnion(locList, incList) {
      const seen = new Set();
      const out = [];
      [...(Array.isArray(locList) ? locList : []), ...(Array.isArray(incList) ? incList : [])].forEach(item => {
        const s = String(item || '').trim();
        if (s && !seen.has(s)) {
          seen.add(s);
          out.push(s);
        }
      });
      return out;
    }

    function _mergeCollectionsMaps(locCols, incCols) {
      const loc = (locCols && typeof locCols === 'object' && !Array.isArray(locCols)) ? locCols : {};
      const inc = (incCols && typeof incCols === 'object' && !Array.isArray(incCols)) ? incCols : {};
      const out = {};
      const keys = new Set([...Object.keys(loc), ...Object.keys(inc)]);
      keys.forEach(k => {
        const name = String(k || '').trim();
        if (!name) return;
        out[name] = _mergeStringArraysUnion(loc[k], inc[k]);
      });
      return out;
    }

    function _mergeEpisodeNotesMaps(locNotes, incNotes) {
      const loc = (locNotes && typeof locNotes === 'object' && !Array.isArray(locNotes)) ? locNotes : {};
      const inc = (incNotes && typeof incNotes === 'object' && !Array.isArray(incNotes)) ? incNotes : {};
      const out = {};
      const keys = new Set([...Object.keys(loc), ...Object.keys(inc)]);
      keys.forEach(epKey => {
        const epId = String(epKey || '').trim();
        if (!epId) return;
        const byNoteKey = new Map();
        const absorb = (arr) => {
          if (!Array.isArray(arr)) return;
          arr.forEach(n => {
            if (!n || typeof n !== 'object') return;
            const text = String(n.text || '').trim().slice(0, 1000);
            if (!text) return;
            const time = Number.isFinite(Number(n.time)) ? Math.max(0, Number(n.time)) : 0;
            const id = String(n.id || '').trim();
            const dedupKey = id ? ('id:' + id) : ('t:' + time + ':' + text);
            const createdAt = Number.isFinite(Number(n.createdAt)) ? Number(n.createdAt) : 0;
            const prev = byNoteKey.get(dedupKey);
            if (!prev || createdAt >= Number(prev.createdAt || 0)) {
              byNoteKey.set(dedupKey, { id, time, text, createdAt });
            }
          });
        };
        absorb(loc[epKey]);
        absorb(inc[epKey]);
        const mergedArr = Array.from(byNoteKey.values()).sort((a, b) => a.time - b.time).slice(0, 50);
        if (mergedArr.length > 0) out[epId] = mergedArr;
      });
      return out;
    }

    function _mergeWatchlistLists(locList, incList, preferServer) {
      const loc = Array.isArray(locList) ? locList : [];
      const inc = Array.isArray(incList) ? incList : [];
      const byKey = new Map();
      const absorb = (arr, isServer) => {
        arr.forEach(item => {
          if (!item || typeof item !== 'object') return;
          const title = String(item.title || '').trim();
          if (!title) return;
          const alId = item.anilistId ? Number(item.anilistId) : 0;
          const id = String(item.id || '').trim();
          const key = alId > 0 ? ('al:' + alId) : (id ? ('id:' + id) : ('t:' + title.toLowerCase()));
          const prev = byKey.get(key);
          const itemTs = Number(item.updatedAt || item.addedAt || 0);
          const prevTs = prev ? Number(prev.updatedAt || prev.addedAt || 0) : -1;
          if (!prev || itemTs > prevTs || (itemTs === prevTs && isServer && preferServer)) {
            byKey.set(key, item);
          }
        });
      };
      absorb(loc, false);
      absorb(inc, true);
      return Array.from(byKey.values()).slice(-500);
    }

    function _mergeUserExtrasFromServer(inc) {
      const srvTs = Number(inc.updatedAt || 0);
      const locTs = Number(userExtras.updatedAt || 0);
      const serverIsNewer = srvTs > locTs;
      const preferServer = serverIsNewer || (locTs === 0 && !_isExtrasDirty());
      const prevSnap = JSON.stringify(userExtras);

      // 1. Latch crimsonThemeUnlocked
      if (Boolean(userExtras.crimsonThemeUnlocked) || Boolean(inc.crimsonThemeUnlocked)) {
        userExtras.crimsonThemeUnlocked = true;
      }

      // 2. Queue & watchActivityLog
      userExtras.pendingAniListQueue = _mergePendingAniListQueues(userExtras.pendingAniListQueue, inc.pendingAniListQueue);
      if (inc.watchActivityLog && typeof inc.watchActivityLog === 'object' && typeof mergeWatchActivityLogs === 'function') {
        userExtras.watchActivityLog = mergeWatchActivityLogs(userExtras.watchActivityLog, inc.watchActivityLog);
      }

      // 3. Union-merge favorites & dismissedMissing
      if (Array.isArray(inc.favorites)) {
        userExtras.favorites = _mergeStringArraysUnion(userExtras.favorites, inc.favorites);
      }
      if (inc.dismissedMissing && typeof inc.dismissedMissing === 'object' && !Array.isArray(inc.dismissedMissing)) {
        const locDis = (userExtras.dismissedMissing && typeof userExtras.dismissedMissing === 'object') ? userExtras.dismissedMissing : {};
        userExtras.dismissedMissing = preferServer
          ? Object.assign({}, locDis, inc.dismissedMissing)
          : Object.assign({}, inc.dismissedMissing, locDis);
      }

      // 4. Preserve non-empty language
      const locLang = (typeof userExtras.language === 'string' && ['tr', 'en', 'de'].includes(userExtras.language.trim().toLowerCase()))
        ? userExtras.language.trim().toLowerCase()
        : '';
      const incLang = (typeof inc.language === 'string' && ['tr', 'en', 'de'].includes(inc.language.trim().toLowerCase()))
        ? inc.language.trim().toLowerCase()
        : '';
      userExtras.language = preferServer ? (incLang || locLang) : (locLang || incLang);
      if (userExtras.language && typeof setLanguage === 'function' && typeof getCurrentLanguage === 'function' && getCurrentLanguage() !== userExtras.language) {
        setLanguage(userExtras.language, { silent: true, skipPersist: true });
      }

      // 5. Per-key merge ratings, collections, episodeNotes, subtitleOffsets, watchlist
      if (inc.ratings && typeof inc.ratings === 'object' && !Array.isArray(inc.ratings)) {
        const locR = (userExtras.ratings && typeof userExtras.ratings === 'object') ? userExtras.ratings : {};
        userExtras.ratings = preferServer
          ? Object.assign({}, locR, inc.ratings)
          : Object.assign({}, inc.ratings, locR);
      }
      if (inc.collections && typeof inc.collections === 'object' && !Array.isArray(inc.collections)) {
        userExtras.collections = _mergeCollectionsMaps(userExtras.collections, inc.collections);
      }
      if (inc.episodeNotes && typeof inc.episodeNotes === 'object' && !Array.isArray(inc.episodeNotes)) {
        userExtras.episodeNotes = _mergeEpisodeNotesMaps(userExtras.episodeNotes, inc.episodeNotes);
      }
      if (inc.subtitleOffsets && typeof inc.subtitleOffsets === 'object' && !Array.isArray(inc.subtitleOffsets)) {
        const locOff = (userExtras.subtitleOffsets && typeof userExtras.subtitleOffsets === 'object') ? userExtras.subtitleOffsets : { series: {}, episodes: {} };
        const locSer = (locOff.series && typeof locOff.series === 'object') ? locOff.series : {};
        const locEps = (locOff.episodes && typeof locOff.episodes === 'object') ? locOff.episodes : {};
        const incSer = (inc.subtitleOffsets.series && typeof inc.subtitleOffsets.series === 'object') ? inc.subtitleOffsets.series : {};
        const incEps = (inc.subtitleOffsets.episodes && typeof inc.subtitleOffsets.episodes === 'object') ? inc.subtitleOffsets.episodes : {};
        userExtras.subtitleOffsets = {
          series: preferServer ? Object.assign({}, locSer, incSer) : Object.assign({}, incSer, locSer),
          episodes: preferServer ? Object.assign({}, locEps, incEps) : Object.assign({}, incEps, locEps)
        };
      }
      if (Array.isArray(inc.watchlist)) {
        let explicitlyCleared = false;
        try { explicitlyCleared = localStorage.getItem('ash_watchlist_cleared_v1') === '1'; } catch (_) {}
        if (!(explicitlyCleared && !serverIsNewer && (!Array.isArray(userExtras.watchlist) || userExtras.watchlist.length === 0))) {
          userExtras.watchlist = _mergeWatchlistLists(userExtras.watchlist, inc.watchlist, preferServer);
        }
      }

      // 6. Scalar & preference fields
      if (inc.keybindings && typeof inc.keybindings === 'object' && !Array.isArray(inc.keybindings)) {
        const locKb = (userExtras.keybindings && typeof userExtras.keybindings === 'object') ? userExtras.keybindings : {};
        userExtras.keybindings = preferServer
          ? Object.assign({}, locKb, inc.keybindings)
          : Object.assign({}, inc.keybindings, locKb);
      }
      if (inc.subtitleStyle && typeof inc.subtitleStyle === 'object' && !Array.isArray(inc.subtitleStyle)) {
        const locSs = (userExtras.subtitleStyle && typeof userExtras.subtitleStyle === 'object') ? userExtras.subtitleStyle : {};
        userExtras.subtitleStyle = preferServer
          ? Object.assign({}, DEFAULT_SUBTITLE_STYLE, locSs, inc.subtitleStyle)
          : Object.assign({}, DEFAULT_SUBTITLE_STYLE, inc.subtitleStyle, locSs);
      }
      if (preferServer) {
        if (typeof inc.autoScrobble === 'boolean') userExtras.autoScrobble = inc.autoScrobble;
        if (inc.siteTheme === 'crimson-alchemy' && userExtras.crimsonThemeUnlocked) {
          userExtras.siteTheme = 'crimson-alchemy';
        } else if (inc.siteTheme === 'normal') {
          userExtras.siteTheme = 'normal';
        }
        if (typeof inc.autoStopOnBrowserClose === 'boolean') {
          userExtras.autoStopOnBrowserClose = inc.autoStopOnBrowserClose;
        }
      }

      const nextTs = Math.max(locTs, srvTs);
      if (nextTs > 0) userExtras.updatedAt = nextTs;

      const changed = JSON.stringify(userExtras) !== prevSnap;
      if (changed) {
        try {
          localStorage.setItem(STORAGE_EXTRAS_KEY, JSON.stringify(userExtras));
        } catch (e) {}
      }

      const localHasNewer = locTs > srvTs || _isExtrasDirty() || (changed && serverIsNewer && locTs > 0);
      if (!localHasNewer && serverIsNewer) {
        try { localStorage.removeItem(STORAGE_DIRTY_EXTRAS_KEY); } catch (e) {}
      }
      return { changed, localHasNewer };
    }

    async function syncUserStateFromServer() {
      if (isStandaloneFileMode()) {
        isInitialUserStateSyncPending = false;
        return;
      }
      let heroUpdatedInSync = false;
      try {
        const res = await apiFetch('/api/user-state');
        if (!res.ok) return;
        const data = await res.json();
        let changed = false;
        let localHistoryHasNewer = false;
        let localExtrasHasNewer = false;
        if (_isHistoryDirty()) localHistoryHasNewer = true;
        if (_isExtrasDirty()) localExtrasHasNewer = true;

        if (data.watchHistory && data.watchHistory.animes) {
          const srvSan = (typeof sanitizeWatchHistory === 'function')
            ? sanitizeWatchHistory(data.watchHistory)
            : { history: data.watchHistory, modified: false };
          const srvHist = srvSan.history;
          let serverHadCorruptHistory = Boolean(srvSan.modified);
          const srvAnimes = srvHist.animes || {};
          if (!watchHistory.animes) watchHistory.animes = {};

          Object.entries(watchHistory.animes).forEach(([aid, locAnime]) => {
            if (!locAnime || typeof locAnime !== 'object') return;
            const srvAnime = srvAnimes[aid];
            if (!srvAnime) {
              localHistoryHasNewer = true;
              return;
            }
            const locEps = locAnime.episodes || {};
            const srvEps = srvAnime.episodes || {};
            Object.entries(locEps).forEach(([eid, locEp]) => {
              if (typeof isEpisodeBelongingToAnime === 'function' && !isEpisodeBelongingToAnime(aid, eid)) return;
              const srvEp = srvEps[eid];
              if (locEp && (!srvEp || Number(locEp.lastUpdated || 0) > Number(srvEp.lastUpdated || 0))) {
                localHistoryHasNewer = true;
              }
            });
          });

          Object.entries(srvAnimes).forEach(([aid, srvAnime]) => {
            if (!srvAnime || typeof srvAnime !== 'object') return;
            const locAnime = watchHistory.animes[aid];
            if (!locAnime) {
              watchHistory.animes[aid] = srvAnime;
              changed = true;
              return;
            }
            const srvEps = srvAnime.episodes || {};
            if (!locAnime.episodes) locAnime.episodes = {};
            Object.entries(srvEps).forEach(([eid, srvEp]) => {
              if (typeof isEpisodeBelongingToAnime === 'function' && !isEpisodeBelongingToAnime(aid, eid)) return;
              const locEp = locAnime.episodes[eid];
              if (srvEp && (!locEp || Number(srvEp.lastUpdated || 0) > Number(locEp.lastUpdated || 0))) {
                locAnime.episodes[eid] = srvEp;
                changed = true;
              }
            });
            if (Number(srvAnime.lastWatchedAt || 0) > Number(locAnime.lastWatchedAt || 0)) {
              locAnime.lastWatchedAt = srvAnime.lastWatchedAt;
              if (!srvAnime.lastEpisodeId || (typeof isEpisodeBelongingToAnime !== 'function' || isEpisodeBelongingToAnime(aid, srvAnime.lastEpisodeId))) {
                locAnime.lastEpisodeId = srvAnime.lastEpisodeId || locAnime.lastEpisodeId;
              }
              changed = true;
            }
          });
          if (srvHist.lastWatched && Number(srvHist.lastWatched.timestamp || 0) > Number(watchHistory.lastWatched?.timestamp || 0)) {
            if (typeof isEpisodeBelongingToAnime !== 'function' || isEpisodeBelongingToAnime(srvHist.lastWatched.animeId, srvHist.lastWatched.episodeId)) {
              watchHistory.lastWatched = srvHist.lastWatched;
              changed = true;
            }
          }
          if (Number(srvHist.lastUpdated || 0) > Number(watchHistory.lastUpdated || 0)) {
            watchHistory.lastUpdated = srvHist.lastUpdated;
          }
          if (typeof sanitizeWatchHistory === 'function') {
            const locSan = sanitizeWatchHistory(watchHistory);
            watchHistory = locSan.history;
            if (locSan.modified) changed = true;
          }
          if (serverHadCorruptHistory) {
            saveWatchHistory(true, { replace: true });
          } else if (changed) {
            saveWatchHistory(false);
            try {
              if (
                currentAnime && currentEpisode && video &&
                video.paused && (video.currentTime || 0) < 1.0 &&
                typeof hasPlayedOrSeekedCurrentEpisode !== 'undefined' && !hasPlayedOrSeekedCurrentEpisode &&
                (pendingResumeTime === null || pendingResumeTime === undefined) &&
                userSettings?.player?.autoResume !== false
              ) {
                const syncedEp = watchHistory?.animes?.[currentAnime.id]?.episodes?.[currentEpisode.id];
                const t = Number(syncedEp?.currentTime || 0);
                const d = Number(syncedEp?.duration || video.duration || 1420);
                if (syncedEp && !syncedEp.completed && t >= 3.0 && t < (d - 15.0) && (t / d) < 0.94) {
                  hasResumedEpisode = false;
                  pendingResumeTime = t;
                  targetResumeTimestamp = t;
                  resumeInitiatedTime = Date.now();
                  if (typeof applyPendingResume === 'function') applyPendingResume();
                }
              }
            } catch (e) {}
          }
        } else if (watchHistory && watchHistory.animes && Object.keys(watchHistory.animes).length > 0) {
          localHistoryHasNewer = true;
        }

        if (data.userExtras && typeof data.userExtras === 'object') {
          const extrasMergeRes = _mergeUserExtrasFromServer(data.userExtras);
          if (extrasMergeRes.changed) changed = true;
          if (extrasMergeRes.localHasNewer) localExtrasHasNewer = true;
        }

        if (changed) {
          if (typeof syncCrimsonStateAfterServerLoad === 'function') syncCrimsonStateAfterServerLoad();
          if (typeof syncDynamicShortcutHintLabels === 'function') syncDynamicShortcutHintLabels();
          if (typeof renderKeybindingsSettingsUI === 'function') renderKeybindingsSettingsUI();
          if (typeof applySubtitleStyle === 'function') applySubtitleStyle();
          if (typeof renderSubtitleStyleSettingsUI === 'function') renderSubtitleStyleSettingsUI();
          isInitialUserStateSyncPending = false;
          renderCatalog();
          updateContinueWatchingHero();
          if (typeof refreshCurrentSeriesDetailView === 'function') refreshCurrentSeriesDetailView();
          heroUpdatedInSync = true;
          renderAniListPendingBanner();
          if (typeof updateWatchlistBadgeCount === 'function') updateWatchlistBadgeCount();
          if (activeStatusFilter === 'watchlist' && typeof renderWatchlistSection === 'function') renderWatchlistSection();
          const statsModalEl = document.getElementById('statsCollectionsModal');
          if (statsModalEl && !statsModalEl.classList.contains('hidden') && typeof renderWatchHeatmap === 'function') {
            renderWatchHeatmap();
          }
          if (typeof renderHomeNewsStrip === 'function') renderHomeNewsStrip();
          if (typeof renderNewsPage === 'function') renderNewsPage();
          if (currentAnime) {
            renderEpisodePlaylist();
            renderEpisodeNotes();
            updateWatchPersonalBar();
            if (typeof renderScrubMarkers === 'function') renderScrubMarkers();
          }
        }
        if (localHistoryHasNewer) _markHistoryDirty();
        if (localExtrasHasNewer) _markExtrasDirty();
        if (localHistoryHasNewer || localExtrasHasNewer) {
          scheduleServerStatePush(80);
        }
        if ((userExtras.pendingAniListQueue || []).length > 0 && navigator.onLine !== false) {
          flushPendingAniListQueue(true);
        }
      } catch (e) {} finally {
        if (isInitialUserStateSyncPending) {
          isInitialUserStateSyncPending = false;
          if (!heroUpdatedInSync) {
            updateContinueWatchingHero();
          }
        }
      }
    }

    /* =========================================================================
     * BACKEND API DATA SYNC (WITH OFFLINE CACHE MIRROR)
     * ========================================================================= */
    const STORAGE_CACHED_LIBRARY_KEY = 'animestreamhub_cached_library_v1';
    const STORAGE_CACHED_EPISODES_KEY = 'animestreamhub_cached_episodes_v1';

    function loadOfflineCachedLibrary(opts = {}) {
      try {
        const raw = localStorage.getItem(STORAGE_CACHED_LIBRARY_KEY);
        if (!raw) return false;
        const cached = JSON.parse(raw);
        if (Array.isArray(cached) && cached.length > 0) {
          libraryCatalog = cached;
          if (!opts || !opts.skipRender) {
            if (typeof reconcileImportedVaultEntries === 'function') reconcileImportedVaultEntries();
            renderCatalog();
            updateContinueWatchingHero();
          }
          return true;
        }
      } catch (e) {}
      return false;
    }

    function getCachedEpisodesForAnime(animeId) {
      if (!animeId || animeId === '__lruOrder') return null;
      try {
        const raw = localStorage.getItem(STORAGE_CACHED_EPISODES_KEY);
        if (!raw) return null;
        const map = JSON.parse(raw);
        const list = map && map[animeId];
        return (Array.isArray(list) && list.length > 0) ? list : null;
      } catch (e) {
        return null;
      }
    }

    function saveCachedEpisodesForAnime(animeId, episodes) {
      if (!animeId || animeId === '__lruOrder' || !Array.isArray(episodes) || episodes.length === 0) return;
      try {
        let map = {};
        const raw = localStorage.getItem(STORAGE_CACHED_EPISODES_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) map = parsed;
        }
        let order = Array.isArray(map.__lruOrder)
          ? map.__lruOrder.filter(k => typeof k === 'string' && k !== '__lruOrder' && k !== animeId && Object.prototype.hasOwnProperty.call(map, k))
          : Object.keys(map).filter(k => k !== '__lruOrder' && k !== animeId);
        order.push(animeId);
        map[animeId] = episodes;
        while (order.length > 40) {
          const oldestKey = order.shift();
          if (oldestKey && oldestKey !== '__lruOrder') delete map[oldestKey];
        }
        map.__lruOrder = order;
        localStorage.setItem(STORAGE_CACHED_EPISODES_KEY, JSON.stringify(map));
      } catch (e) {}
    }

    async function fetchLiveLibrary() {
      if (isStandaloneFileMode()) {
        loadOfflineCachedLibrary();
        updateConnectivityBadge(false);
        refreshOfflineVaultConnectionStat(false);
        if (isInitialLibrarySyncPending) {
          isInitialLibrarySyncPending = false;
          renderCatalog();
          updateContinueWatchingHero();
        }
        return;
      }
      let heroUpdatedInLib = false;
      try {
        const res = await apiFetch('/api/library');
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data)) {
            libraryCatalog = data;
            isInitialLibrarySyncPending = false;
            try {
              if (data.length > 0) {
                localStorage.setItem(STORAGE_CACHED_LIBRARY_KEY, JSON.stringify(data));
              } else {
                localStorage.removeItem(STORAGE_CACHED_LIBRARY_KEY);
              }
            } catch (e) {}
            if (typeof reconcileImportedVaultEntries === 'function') reconcileImportedVaultEntries();
            updateConnectivityBadge(navigator.onLine !== false);
            refreshOfflineVaultConnectionStat(true);
            renderCatalog();
            updateContinueWatchingHero();
            heroUpdatedInLib = true;
            if (typeof applyPendingInitialRoute === 'function') applyPendingInitialRoute();
            checkHealthStats();
            return;
          }
        }
        loadOfflineCachedLibrary();
        updateConnectivityBadge(false);
        refreshOfflineVaultConnectionStat();
      } catch (err) {
        // Local server not running or device offline - restore cached catalog
        loadOfflineCachedLibrary();
        updateConnectivityBadge(false);
        refreshOfflineVaultConnectionStat();
      } finally {
        if (isInitialLibrarySyncPending) {
          isInitialLibrarySyncPending = false;
          if (!heroUpdatedInLib) {
            renderCatalog();
            updateContinueWatchingHero();
          }
        }
      }
    }

    async function checkHealthStats() {
      if (isStandaloneFileMode()) return;
      try {
        const res = await apiFetch('/api/health?_ts=' + Date.now(), {
          cache: 'no-store',
          timeoutMs: 4500
        });
        if (res.ok) {
          const stats = await res.json();
          updateConnectivityBadge(true);
          refreshOfflineVaultConnectionStat(true);
          if (stats.libraryRoot) {
            const dirEl = document.getElementById('libTabActiveDir');
            if (dirEl) dirEl.textContent = stats.libraryRoot;
          }
          if (typeof stats.totalAnimes === 'number') {
            const sAnimeEl = document.getElementById('statsAnimeCount');
            const seriesTxt = (typeof t === 'function') ? t('catalog.series_count', { count: stats.totalAnimes }) : String(stats.totalAnimes);
            if (sAnimeEl) {
              sAnimeEl.textContent = seriesTxt;
              sAnimeEl.dataset.fromServer = '1';
              sAnimeEl.dataset.serverCount = String(stats.totalAnimes);
            }
            const libAnimeEl = document.getElementById('libTabAnimeCount');
            if (libAnimeEl) libAnimeEl.textContent = seriesTxt;
          }
          if (typeof stats.totalEpisodes === 'number') {
            const sEpEl = document.getElementById('statsEpisodeCount');
            const epTxt = (typeof t === 'function') ? t('catalog.episode_count', { count: stats.totalEpisodes }) : String(stats.totalEpisodes);
            if (sEpEl) {
              sEpEl.textContent = epTxt;
              sEpEl.dataset.fromServer = '1';
              sEpEl.dataset.serverCount = String(stats.totalEpisodes);
            }
            const libEpEl = document.getElementById('libTabEpCount');
            if (libEpEl) libEpEl.textContent = epTxt;
          }
          if (typeof refreshGlobalSettingsLibraryTab === 'function') refreshGlobalSettingsLibraryTab();
          return;
        }
        const vaultActiveRecent = (typeof isVaultTransferActive !== 'undefined' && isVaultTransferActive) &&
          (typeof lastVaultBytesReceivedAt !== 'undefined' && (Date.now() - lastVaultBytesReceivedAt) < 5000);
        if (!vaultActiveRecent) {
          updateConnectivityBadge(false);
          refreshOfflineVaultConnectionStat(false);
        }
      } catch (e) {
        const vaultActiveRecent = (typeof isVaultTransferActive !== 'undefined' && isVaultTransferActive) &&
          (typeof lastVaultBytesReceivedAt !== 'undefined' && (Date.now() - lastVaultBytesReceivedAt) < 5000);
        if (!vaultActiveRecent) {
          updateConnectivityBadge(false);
          refreshOfflineVaultConnectionStat(false);
        }
      }
    }
