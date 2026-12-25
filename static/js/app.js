    /* =========================================================================
     * VIEW NAVIGATION & UTILITIES
     * ========================================================================= */
    const STORAGE_ANILIST_TOKEN_KEY = 'ash_anilist_token_v1';
    const STORAGE_ANILIST_USER_KEY = 'ash_anilist_user_v1';

    function switchWatchDetailTab(tabName) {
      const panels = {
        overview: document.getElementById('watchTabPanelOverview'),
        ai: document.getElementById('watchTabPanelAi'),
        anilist: document.getElementById('watchTabPanelAnilist'),
        screenshots: document.getElementById('watchTabPanelScreenshots')
      };
      const buttons = {
        overview: document.getElementById('watchTabOverviewBtn'),
        ai: document.getElementById('watchTabAiBtn'),
        anilist: document.getElementById('watchTabAnilistBtn'),
        screenshots: document.getElementById('watchTabScreenshotsBtn')
      };
      Object.entries(panels).forEach(([key, el]) => {
        if (!el) return;
        if (key === tabName) el.classList.remove('hidden');
        else el.classList.add('hidden');
      });
      Object.entries(buttons).forEach(([key, btn]) => {
        if (!btn) return;
        btn.className = key === tabName
          ? 'watch-detail-tab min-h-[34px] shrink-0 whitespace-nowrap px-2.5 sm:px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-accent transition flex items-center gap-1.5'
          : 'watch-detail-tab min-h-[34px] shrink-0 whitespace-nowrap px-2.5 sm:px-3.5 py-1.5 rounded-lg text-xs font-medium ash-btn-secondary text-zinc-300 hover:text-white transition flex items-center gap-1.5';
      });
      if (tabName === 'screenshots' && typeof renderWatchScreenshotsTab === 'function') {
        renderWatchScreenshotsTab();
      }
    }

    function updateNavActiveIndicators(viewName) {
      const desktopMap = {
        home: document.getElementById('navBtnHome'),
        news: document.getElementById('navBtnNews')
      };
      Object.entries(desktopMap).forEach(([key, btn]) => {
        if (!btn) return;
        btn.classList.toggle('bg-white/[0.09]', key === viewName);
        btn.classList.toggle('text-white', key === viewName);
        btn.classList.toggle('text-zinc-300', key !== viewName);
      });
      const mobileMap = {
        home: document.getElementById('mobileNavHome'),
        news: document.getElementById('mobileNavNews')
      };
      Object.entries(mobileMap).forEach(([key, btn]) => {
        if (!btn) return;
        btn.classList.toggle('text-accent', key === viewName);
        btn.classList.toggle('font-semibold', key === viewName);
        btn.classList.toggle('text-zinc-400', key !== viewName);
      });
    }

    function _syncRouteUrlForView(viewName, opts = {}) {
      try {
        if (typeof window === 'undefined' || !window.location || window.location.protocol === 'file:') return;
        if (typeof history === 'undefined' || typeof history.pushState !== 'function') return;
        let targetPath = '';
        if (viewName === 'home') targetPath = '/';
        else if (viewName === 'news') targetPath = '/news';
        else if (viewName === 'series') {
          const aid = opts.animeId || (typeof currentSeriesDetailAnime !== 'undefined' && currentSeriesDetailAnime?.id) || '';
          targetPath = aid ? (`/series/${encodeURIComponent(aid)}`) : '/';
        } else if (viewName === 'watch') {
          const aid = opts.animeId || (typeof currentAnime !== 'undefined' && currentAnime?.id) || '';
          const eid = opts.epId || (typeof currentEpisode !== 'undefined' && currentEpisode?.id) || '';
          if (aid) {
            targetPath = eid ? `/watch/${encodeURIComponent(aid)}/${encodeURIComponent(eid)}` : `/watch/${encodeURIComponent(aid)}`;
          } else {
            targetPath = '/';
          }
        } else {
          return;
        }
        const curNormalized = String(window.location.pathname || '/').replace(/\/+$/, '') || '/';
        const nextNormalized = targetPath.replace(/\/+$/, '') || '/';
        if (curNormalized !== nextNormalized) {
          if (opts.replace && typeof history.replaceState === 'function') {
            history.replaceState({ view: viewName, animeId: opts.animeId || '', epId: opts.epId || '' }, '', targetPath);
          } else {
            history.pushState({ view: viewName, animeId: opts.animeId || '', epId: opts.epId || '' }, '', targetPath);
          }
        }
      } catch (e) {}
    }

    function _safeDecodeUriSegment(seg) {
      if (!seg) return '';
      try {
        return decodeURIComponent(seg);
      } catch (_) {
        return String(seg);
      }
    }

    function _applyRouteFromPathname(pathname) {
      const p = String(pathname || '/').replace(/\/+$/, '') || '/';
      if (p === '/news') {
        navigateTo('news', { skipHistory: true });
        return true;
      }
      if (p.startsWith('/series/')) {
        const segs = p.slice('/series/'.length).split('/').filter(Boolean);
        const aid = _safeDecodeUriSegment(segs[0] || '');
        if (aid && typeof openSeriesDetail === 'function') {
          openSeriesDetail(aid, { skipHistory: true });
          return true;
        }
      }
      if (p.startsWith('/watch/')) {
        const segs = p.slice('/watch/'.length).split('/').filter(Boolean);
        const aid = _safeDecodeUriSegment(segs[0] || '');
        const eid = segs[1] ? _safeDecodeUriSegment(segs[1]) : null;
        if (aid && typeof openAnimeDetails === 'function') {
          openAnimeDetails(aid, eid, false, { skipHistory: true });
          return true;
        }
      }
      navigateTo('home', { skipHistory: true });
      return false;
    }

    function applyPendingInitialRoute() {
      if (!pendingInitialRoutePath) return;
      const target = pendingInitialRoutePath;
      pendingInitialRoutePath = '';
      _applyRouteFromPathname(target);
    }

    function navigateTo(viewName, opts = {}) {
      try { document.documentElement.removeAttribute('data-initial-route'); } catch (e) {}
      const homePage = document.getElementById('page-home');
      const seriesPage = document.getElementById('page-series');
      const watchPage = document.getElementById('page-watch');
      const newsPage = document.getElementById('page-news');
      if (homePage) homePage.classList.add('hidden');
      if (seriesPage) seriesPage.classList.add('hidden');
      if (watchPage) watchPage.classList.add('hidden');
      if (newsPage) newsPage.classList.add('hidden');
      updateNavActiveIndicators(viewName === 'series' ? 'home' : viewName);
      if (!opts.skipHistory) {
        _syncRouteUrlForView(viewName, opts);
      }

      if (viewName !== 'watch') {
        typeof resetScrubPreview === 'function' && resetScrubPreview();
        if (typeof isPlayerScreenLocked !== 'undefined' && isPlayerScreenLocked && typeof togglePlayerScreenLock === 'function') {
          togglePlayerScreenLock(false, null, true);
        }
      }

      if (viewName === 'home') {
        cancelAutoAdvance();
        if (video && !video.paused) {
          video.pause();
        }
        flushWatchProgressImmediate();
        if (homePage) homePage.classList.remove('hidden');
        updateContinueWatchingHero();
        renderCatalog();
        if (activeStatusFilter === 'watchlist' && typeof renderWatchlistSection === 'function') {
          renderWatchlistSection();
        }
        renderHomeNewsStrip();
      } else if (viewName === 'series') {
        cancelAutoAdvance();
        if (video && !video.paused) {
          video.pause();
        }
        flushWatchProgressImmediate();
        if (seriesPage) seriesPage.classList.remove('hidden');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else if (viewName === 'watch') {
        if (watchPage) watchPage.classList.remove('hidden');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        if (typeof syncPlayerOverlaySafeArea === 'function') {
          requestAnimationFrame(syncPlayerOverlaySafeArea);
          setTimeout(syncPlayerOverlaySafeArea, 60);
        }
      } else if (viewName === 'news') {
        cancelAutoAdvance();
        if (video && !video.paused) {
          video.pause();
        }
        flushWatchProgressImmediate();
        if (newsPage) newsPage.classList.remove('hidden');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        renderNewsPage();
        fetchAnimeNews(false);
      }
      if (typeof syncSleepWarningBannerPlacement === 'function') {
        syncSleepWarningBannerPlacement();
      }
    }

    function escapeHtmlStr(str) {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function sanitizeHttpOrLocalUrl(url, fallback = '') {
      const raw = String(url || '').trim();
      if (!raw || /[\x00-\x1f\x7f]/.test(raw)) return fallback;
      const lower = raw.toLowerCase();
      if (
        lower.startsWith('http://') ||
        lower.startsWith('https://') ||
        (lower.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/\\')) ||
        lower.startsWith('blob:')
      ) {
        return raw;
      }
      return fallback;
    }

    function isLocalHostClient() {
      const host = String(window.location.hostname || '').toLowerCase();
      return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
    }
    /* =========================================================================
     * INITIALIZATION & LIFECYCLE
     * ========================================================================= */
    let _appBackgroundSyncIntervalId = null;
    let _appHeartbeatIntervalId = null;
    let _appHeartbeatLifecycleBound = false;
    let _appNetworkListenersBound = false;
    let _appPopstateBound = false;

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !window.__ashGlobalErrorHandlersBound) {
      window.__ashGlobalErrorHandlersBound = true;
      window.addEventListener('error', (event) => {
        try {
          const msg = (event && event.message) ? event.message : String((event && event.error) || 'Unknown error');
          console.error('[Alcheire Global Error]', msg, (event && event.filename) || '', (event && event.lineno) || 0, (event && event.error) || '');
        } catch (_) {}
      });
      window.addEventListener('unhandledrejection', (event) => {
        try {
          console.error('[Alcheire Unhandled Rejection]', (event && event.reason) || event);
        } catch (_) {}
      });
    }

    window.addEventListener('DOMContentLoaded', () => {
      const canSyncFromServer = (window.location.protocol !== 'file:') && (navigator.onLine !== false);
      isBootstrappingUI = true;
      if (typeof initDomRefs === 'function') initDomRefs();
      initUserExtras();
      if (typeof initI18n === 'function') initI18n();
      initSettings();
      if (typeof initAlcheireLogoEasterEgg === 'function') initAlcheireLogoEasterEgg();

      const hasCachedLib = Boolean(loadOfflineCachedLibrary({ skipRender: true }));
      initWatchHistory();
      const hasLocalLastWatched = Boolean(watchHistory && watchHistory.lastWatched && watchHistory.lastWatched.animeId);
      isInitialLibrarySyncPending = canSyncFromServer && !hasCachedLib;
      isInitialUserStateSyncPending = canSyncFromServer && !hasLocalLastWatched;

      initOfflineVault();
      isBootstrappingUI = false;
      registerOfflineServiceWorker();
      initPlayerEvents();
      initBatteryAndIdlePowerSaver();
      initKeyboardShortcuts();

      let initialRouteAppliedSync = false;
      try {
        if (window.location && window.location.protocol !== 'file:') {
          const initPath = String(window.location.pathname || '/').replace(/\/+$/, '') || '/';
          if (initPath === '/news') {
            navigateTo('news', { skipHistory: true });
            initialRouteAppliedSync = true;
          } else if (initPath.startsWith('/series/') || initPath.startsWith('/watch/')) {
            const prefix = initPath.startsWith('/series/') ? '/series/' : '/watch/';
            const firstSeg = initPath.slice(prefix.length).split('/').filter(Boolean)[0] || '';
            const targetAid = _safeDecodeUriSegment(firstSeg);
            const hasTarget = Boolean(targetAid && Array.isArray(libraryCatalog) && libraryCatalog.some(a => a && a.id === targetAid));
            if (hasTarget) {
              _applyRouteFromPathname(initPath);
              initialRouteAppliedSync = true;
            } else {
              pendingInitialRoutePath = initPath;
            }
          }
          if (!_appPopstateBound) {
            _appPopstateBound = true;
            window.addEventListener('popstate', () => {
              _applyRouteFromPathname(window.location.pathname);
            });
          }
        }
      } catch (e) {}

      if (!initialRouteAppliedSync) {
        renderCatalog();
        updateContinueWatchingHero();
      }
      const _startServerBootSync = () => {
        fetchLiveLibrary();
        syncUserStateFromServer();
        if (canSyncFromServer && typeof loadAiConfigFromServer === 'function') loadAiConfigFromServer();
        if (canSyncFromServer && typeof syncAniListTokenFromServer === 'function') syncAniListTokenFromServer();
        if (!(typeof isStandaloneFileMode === 'function' && isStandaloneFileMode())) {
          fetchAnimeNews(false);
          fetchScreenshotsCatalog(false);
        }
      };

      if (canSyncFromServer && typeof checkLanAuthStatus === 'function') {
        if (isLocalHostClient()) {
          if (typeof syncLanPinSettingsUI === 'function') syncLanPinSettingsUI();
          _startServerBootSync();
        } else {
          window.onLanPinUnlocked = () => {
            if (typeof syncLanPinSettingsUI === 'function') syncLanPinSettingsUI();
            _startServerBootSync();
          };
          checkLanAuthStatus().then((st) => {
            if (st && st.pinEnabled && !st.authenticated) {
              if (typeof showLanPinGate === 'function') showLanPinGate();
            } else {
              if (typeof syncLanPinSettingsUI === 'function') syncLanPinSettingsUI();
              _startServerBootSync();
            }
          }).catch(() => {
            _startServerBootSync();
          });
        }
      } else {
        _startServerBootSync();
      }
      if (!_appBackgroundSyncIntervalId) {
        _appBackgroundSyncIntervalId = setInterval(() => {
          if (typeof isStandaloneFileMode === 'function' && isStandaloneFileMode()) return;
          try {
            if (_hasAnyDirtyState()) {
              scheduleServerStatePush(100);
            }
            if ((userExtras.pendingAniListQueue || []).length > 0 && navigator.onLine !== false) {
              flushPendingAniListQueue(true);
            }
          } catch (e) {}
        }, 10000);
      }

      (function _initServerLifecycleHeartbeat() {
        if (typeof isStandaloneFileMode === 'function' && isStandaloneFileMode()) return;
        if (!isLocalHostClient()) return;
        const tabClientId = 'tab-' + Math.random().toString(36).slice(2) + '-' + Date.now().toString(36);
        const sendHeartbeat = (evName, useBeacon = false) => {
          const payloadStr = JSON.stringify({ clientId: tabClientId, event: evName });
          if (useBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
            try {
              const beaconPayload = (typeof Blob === 'function')
                ? new Blob([payloadStr], { type: 'application/json' })
                : payloadStr;
              if (navigator.sendBeacon('/api/server/heartbeat', beaconPayload)) return;
            } catch (_) {}
          }
          try {
            apiFetch('/api/server/heartbeat', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: payloadStr,
              keepalive: evName === 'unload',
              timeoutMs: evName === 'unload' ? 0 : 8000
            }).catch(() => {});
          } catch (_) {}
        };
        sendHeartbeat('ping', false);
        if (!_appHeartbeatIntervalId) {
          _appHeartbeatIntervalId = setInterval(() => sendHeartbeat('ping', false), 10000);
        }
        if (!_appHeartbeatLifecycleBound) {
          _appHeartbeatLifecycleBound = true;
          window.addEventListener('pagehide', () => sendHeartbeat('unload', true));
          window.addEventListener('pageshow', (e) => {
            if (e && e.persisted) sendHeartbeat('ping', false);
          });
        }
      })();

      if (!_appNetworkListenersBound) {
        _appNetworkListenersBound = true;
        window.addEventListener('online', async () => {
          updateConnectivityBadge(true);
          refreshOfflineVaultConnectionStat();
          showFloatingToast(t('app.net_online_sync'), 3000, 'globe');
          await syncUserStateFromServer();
          if (_hasAnyDirtyState()) {
            scheduleServerStatePush(100);
          }
          fetchLiveLibrary();
          flushPendingAniListQueue(false);
          if (typeof resumePendingVaultQueueIfReady === 'function') {
            resumePendingVaultQueueIfReady();
          }
        });
        window.addEventListener('offline', () => {
          updateConnectivityBadge(false);
          refreshOfflineVaultConnectionStat();
          showFloatingToast(t('app.net_offline_mode'), 3000, 'radio');
        });
      }
      if (navigator.onLine === false) {
        updateConnectivityBadge(false);
        refreshOfflineVaultConnectionStat();
      }
    });
