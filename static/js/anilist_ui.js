/* Metadata editor + AniList account & 2-way sync center */
    /* =========================================================================
     * METADATA & POSTER EDITOR MODAL
     * ========================================================================= */
    function openMetadataModal() {
      if (!currentAnime) {
        showFloatingToast(t('anilist.open_anime_first'));
        return;
      }
      const modal = document.getElementById('metadataModal');
      if (!modal) return;
      document.getElementById('metaTitleInput').value = currentAnime.title || '';
      document.getElementById('metaOrigTitleInput').value = currentAnime.originalTitle || '';
      document.getElementById('metaPosterInput').value = currentAnime.coverImage || '';
      document.getElementById('metaGenresInput').value = Array.isArray(currentAnime.genres) ? currentAnime.genres.join(', ') : '';
      document.getElementById('metaStudioInput').value = currentAnime.studio || '';
      document.getElementById('metaYearInput').value = currentAnime.year || '';
      document.getElementById('metaRatingInput').value = currentAnime.rating || '';
      document.getElementById('metaEpPrefixInput').value = currentAnime.episodePrefix || '';
      document.getElementById('metaSynopsisInput').value = getLocalizedSynopsis(currentAnime) || currentAnime.synopsis || '';
      modal.classList.remove('hidden');
    }

    function closeMetadataModal() {
      const modal = document.getElementById('metadataModal');
      if (modal) modal.classList.add('hidden');
    }

    async function saveAnimeMetadata() {
      if (!currentAnime) return;
      const _readVal = (id) => String(document.getElementById(id)?.value || '').trim();
      const payload = {
        animeId: currentAnime.id,
        title: _readVal('metaTitleInput'),
        originalTitle: _readVal('metaOrigTitleInput'),
        posterUrl: _readVal('metaPosterInput'),
        genres: _readVal('metaGenresInput'),
        studio: _readVal('metaStudioInput'),
        year: _readVal('metaYearInput'),
        rating: _readVal('metaRatingInput'),
        episodePrefix: _readVal('metaEpPrefixInput'),
        synopsis: _readVal('metaSynopsisInput'),
        lang: (typeof getCurrentLanguage === 'function' ? getCurrentLanguage() : 'tr')
      };
      try {
        const res = await apiFetch('/api/metadata', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          timeoutMs: 15000
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          showFloatingToast(t('anilist.meta_save_err', { error: data.error || res.status }));
          return;
        }
        if (data.anime) {
          const prevEpisodes = Array.isArray(currentAnime?.episodes) ? currentAnime.episodes : currentEpisodeList;
          const nextEpisodes = (Array.isArray(data.anime.episodes) && data.anime.episodes.length > 0)
            ? data.anime.episodes
            : (Array.isArray(prevEpisodes) ? prevEpisodes : []);
          if ((!Array.isArray(data.anime.episodes) || data.anime.episodes.length === 0) && nextEpisodes.length > 0) {
            data.anime.episodes = nextEpisodes;
          }
          currentAnime = data.anime;
          currentEpisodeList = nextEpisodes;
          if (Array.isArray(libraryCatalog)) {
            const idx = libraryCatalog.findIndex(a => a.id === data.anime.id);
            if (idx !== -1) libraryCatalog[idx] = data.anime;
          }
          try {
            if (typeof STORAGE_CACHED_LIBRARY_KEY !== 'undefined' && Array.isArray(libraryCatalog)) {
              const existingRaw = localStorage.getItem(STORAGE_CACHED_LIBRARY_KEY);
              const existingParsed = existingRaw ? JSON.parse(existingRaw) : null;
              if (existingParsed && !Array.isArray(existingParsed) && typeof existingParsed === 'object') {
                const field = Array.isArray(existingParsed.catalog)
                  ? 'catalog'
                  : (Array.isArray(existingParsed.animes) ? 'animes' : (Array.isArray(existingParsed.items) ? 'items' : ''));
                if (field) {
                  existingParsed[field] = libraryCatalog;
                  existingParsed.updatedAt = Date.now();
                  localStorage.setItem(STORAGE_CACHED_LIBRARY_KEY, JSON.stringify(existingParsed));
                } else {
                  localStorage.setItem(STORAGE_CACHED_LIBRARY_KEY, JSON.stringify(libraryCatalog));
                }
              } else {
                localStorage.setItem(STORAGE_CACHED_LIBRARY_KEY, JSON.stringify(libraryCatalog));
              }
            }
          } catch (_) {}
          const titleEl = document.getElementById('watchAnimeTitle');
          const bcEl = document.getElementById('watchHeaderBreadcrumb');
          const synEl = document.getElementById('watchEpSynopsis');
          const genreBox = document.getElementById('watchAnimeGenres');
          if (titleEl) titleEl.textContent = data.anime.title;
          if (bcEl) {
            if (typeof currentEpisode !== 'undefined' && currentEpisode && currentEpisode.episodeNumber !== undefined) {
              const sNum = Number(currentEpisode.seasonNumber || 1);
              const eNum = Number(currentEpisode.episodeNumber || 1);
              const sPart = sNum > 1 ? ` • ${t('catalog.season_label', { num: sNum })}` : '';
              const ePart = ` • ${t('catalog.episode_prefix', { num: eNum })}`;
              bcEl.textContent = `${data.anime.title}${sPart}${ePart}`;
            } else {
              bcEl.textContent = data.anime.title;
            }
          }
          if (synEl) synEl.textContent = getLocalizedSynopsis(data.anime) || t('series.no_synopsis');
          if (genreBox && Array.isArray(data.anime.genres)) {
            genreBox.innerHTML = data.anime.genres.map(g => `<span class="px-2 py-0.5 rounded bg-zinc-800 text-zinc-300 text-[10px]">${escapeHtmlStr(typeof translateGenreLabel === 'function' ? translateGenreLabel(g) : g)}</span>`).join('');
          }
          renderEpisodePlaylist();
        }
        renderCatalog();
        updateContinueWatchingHero();
        if (typeof refreshCurrentSeriesDetailView === 'function') refreshCurrentSeriesDetailView();
        closeMetadataModal();
        showFloatingToast(data.warning ? t('anilist.meta_saved_warn', { warning: data.warning }) : t('anilist.meta_saved_ok'));
      } catch (e) {
        showFloatingToast(t('anilist.meta_net_err'));
      }
    }

    /* =========================================================================
     * ANILIST ACCOUNT & 2-WAY SYNC CENTER
     * ========================================================================= */
    const STORAGE_ANILIST_ACCOUNT_CACHE_KEY = 'ash_anilist_account_cache_v1';
    const _anilistCenterState = {
      activeTab: 'account',
      activeFilter: 'CURRENT',
      snapshot: null,
      diffItems: [],
      behindItems: [],
      unmatchedLocal: [],
      selectedIds: new Set(),
      isRefreshing: false,
      isBulkTransferring: false,
      bulkCancelRequested: false,
      bulkAbortController: null,
      bulkLog: [],
      isLocalhost: true
    };

    function _formatAlDateTime(tsMs) {
      const n = Number(tsMs || 0);
      if (!n) return '';
      try {
        const d = new Date(n);
        const pad = v => String(v).padStart(2, '0');
        return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
      } catch (_) { return ''; }
    }

    function _normAniListMatchKey(str) {
      return String(str || '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '');
    }

    function _doesAniListCacheMatchUsername(snapshot, requestedUsername) {
      if (!snapshot || typeof snapshot !== 'object') return false;
      const req = String(requestedUsername || '').trim().toLowerCase();
      if (!req) return true;
      const cachedName = String(snapshot.username || snapshot.profile?.name || '').trim().toLowerCase();
      if (!cachedName) return false;
      return cachedName === req;
    }

    function _saveAniListCacheToLocalStorage(snapshot) {
      if (!snapshot || !snapshot.fetchedAt) return;
      try {
        const slim = Object.assign({}, snapshot);
        delete slim.token;
        localStorage.setItem(STORAGE_ANILIST_ACCOUNT_CACHE_KEY, JSON.stringify(slim));
      } catch (e) {}
    }

    function _loadAniListCacheFromLocalStorage() {
      try {
        const raw = localStorage.getItem(STORAGE_ANILIST_ACCOUNT_CACHE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return (parsed && typeof parsed === 'object' && parsed.fetchedAt) ? parsed : null;
      } catch (e) { return null; }
    }

    function _alStatusLabelTr(st) {
      const keyMap = {
        CURRENT: 'anilist.status_current',
        REPEATING: 'anilist.status_repeating',
        COMPLETED: 'anilist.status_completed',
        PLANNING: 'anilist.status_planning',
        PAUSED: 'anilist.status_paused',
        DROPPED: 'anilist.status_dropped',
        FAVORITE: 'anilist.status_favorite'
      };
      const k = keyMap[String(st || '').toUpperCase()];
      return k ? t(k) : String(st || t('anilist.status_list'));
    }

    function switchAniListModalTab(tabName) {
      const valid = ['account', 'diff', 'bulk'].includes(tabName) ? tabName : 'account';
      _anilistCenterState.activeTab = valid;
      document.querySelectorAll('#anilistModalTabs .al-tab-btn').forEach(btn => {
        const isAct = btn.getAttribute('data-al-tab') === valid;
        btn.className = isAct
          ? 'al-tab-btn min-h-[34px] px-1.5 sm:px-2.5 py-1.5 rounded-lg font-semibold bg-accent text-zinc-950 inline-flex items-center justify-center gap-1 sm:gap-1.5 min-w-0 leading-tight text-center transition'
          : 'al-tab-btn min-h-[34px] px-1.5 sm:px-2.5 py-1.5 rounded-lg font-medium text-zinc-400 hover:text-white hover:bg-zinc-800/60 inline-flex items-center justify-center gap-1 sm:gap-1.5 min-w-0 leading-tight text-center transition';
      });
      document.querySelectorAll('#anilistModal .al-tab-pane').forEach(pane => pane.classList.add('hidden'));
      const activePane = document.getElementById('anilistTabPane_' + valid);
      if (activePane) activePane.classList.remove('hidden');

      if (valid === 'diff') {
        computeAniListDiffs();
        renderAniListDiffTab();
      } else if (valid === 'bulk') {
        computeAniListDiffs();
        renderAniListBulkTab();
      } else {
        renderAniListAccountLists();
      }
    }

    function setAniListAccountFilter(filterKey) {
      _anilistCenterState.activeFilter = filterKey || 'CURRENT';
      document.querySelectorAll('#anilistStatusFilters .al-filter-btn').forEach(btn => {
        const isAct = btn.getAttribute('data-al-filter') === _anilistCenterState.activeFilter;
        btn.className = isAct
          ? 'al-filter-btn px-2.5 py-1 rounded-lg bg-accent text-zinc-950 font-semibold transition'
          : 'al-filter-btn px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-300 hover:text-white transition';
      });
      renderAniListAccountLists();
    }

    function openAniListModal() {
      const modal = document.getElementById('anilistModal');
      if (!modal) return;
      const userInp = document.getElementById('anilistUsernameInput');
      const tokenInp = document.getElementById('anilistTokenInput');
      if (userInp) {
        const savedUser = localStorage.getItem(STORAGE_ANILIST_USER_KEY);
        userInp.value = savedUser !== null ? savedUser : '';
      }
      if (tokenInp) {
        tokenInp.value = '';
        if (typeof syncAniListTokenPlaceholders === 'function') syncAniListTokenPlaceholders();
      }
      if (typeof syncAniListTokenFromServer === 'function' && window.location.protocol !== 'file:') {
        syncAniListTokenFromServer();
      }
      const autoCb = document.getElementById('anilistAutoScrobbleCheckbox');
      if (autoCb) {
        autoCb.checked = Boolean(userExtras?.autoScrobble);
      }
      const lanBadge = document.getElementById('anilistLanLockBadge');
      const isLoc = typeof isLocalHostClient === 'function' ? isLocalHostClient() : true;
      _anilistCenterState.isLocalhost = isLoc;
      if (lanBadge) lanBadge.classList.toggle('hidden', isLoc);

      renderAniListPendingBanner();
      modal.classList.remove('hidden');
      switchAniListModalTab(_anilistCenterState.activeTab || 'account');

      // Show instant local cache if available, then check server cache / refresh
      if (!_anilistCenterState.snapshot) {
        const localCached = _loadAniListCacheFromLocalStorage();
        const savedUser = (userInp?.value || '').trim();
        if (localCached && _doesAniListCacheMatchUsername(localCached, savedUser)) {
          _applyAniListSnapshot(Object.assign({}, localCached, { fromCache: true, offline: navigator.onLine === false }));
        }
      } else {
        _renderAllAniListCenterViews();
      }
      _loadAniListAccountOnOpen();

      if ((userExtras?.pendingAniListQueue || []).length > 0 && navigator.onLine !== false) {
        flushPendingAniListQueue(true);
      }
    }

    async function _loadAniListAccountOnOpen() {
      const isStandalone = typeof isStandaloneFileMode === 'function' ? isStandaloneFileMode() : (window.location.protocol === 'file:');
      if (isStandalone) return;
      try {
        const res = await apiFetch('/api/anilist/account', { timeoutMs: 15000 });
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          if (typeof data.isLocalhost === 'boolean') {
            _anilistCenterState.isLocalhost = data.isLocalhost;
            const lanBadge = document.getElementById('anilistLanLockBadge');
            if (lanBadge) lanBadge.classList.toggle('hidden', data.isLocalhost);
          }
          if (data && data.fetchedAt) {
            _applyAniListSnapshot(Object.assign({}, data, { offline: navigator.onLine === false }));
            return;
          }
        }
      } catch (_) {}
      // If no cache exists yet and user has a token or username online, auto-fetch once
      const hasToken = Boolean(window.anilistTokenState && window.anilistTokenState.hasToken);
      const uname = (document.getElementById('anilistUsernameInput')?.value || '').trim();
      if (!_anilistCenterState.snapshot && navigator.onLine !== false && (hasToken || uname)) {
        refreshAniListAccount(false);
      }
    }

    function toggleAniListAutoScrobble(enabled) {
      userExtras.autoScrobble = Boolean(enabled);
      saveUserExtras();
      showFloatingToast(t(userExtras.autoScrobble ? 'anilist.autoscrobble_on' : 'anilist.autoscrobble_off'));
    }

    function closeAniListModal() {
      const modal = document.getElementById('anilistModal');
      if (modal) modal.classList.add('hidden');
    }

    let _anilistTokenSaveTimer = null;

    function saveAniListToken(val) {
      if (_anilistTokenSaveTimer) {
        clearTimeout(_anilistTokenSaveTimer);
        _anilistTokenSaveTimer = null;
      }
      const trimmed = String(val || '').trim();
      renderAniListBulkTab();
      if (!trimmed || (typeof isStandaloneFileMode === 'function' && isStandaloneFileMode())) return;
      _anilistTokenSaveTimer = setTimeout(async () => {
        _anilistTokenSaveTimer = null;
        if (typeof saveAniListTokenToServer !== 'function') return;
        try {
          await saveAniListTokenToServer(trimmed);
          const inp = document.getElementById('anilistTokenInput');
          if (inp) inp.value = '';
          if (typeof syncAniListTokenPlaceholders === 'function') syncAniListTokenPlaceholders();
          renderAniListBulkTab();
          if (typeof showFloatingToast === 'function') {
            showFloatingToast(t('anilist.token_saved_toast'), 2800, 'link');
          }
        } catch (err) {
          if (typeof showFloatingToast === 'function') {
            showFloatingToast(t('anilist.token_save_err', { error: (err && err.message) ? err.message : 'HTTP' }), 3400, 'alert');
          }
        }
      }, 650);
    }

    const ANILIST_OAUTH_REDIRECT_URL = 'https://anilist.co/api/v2/oauth/pin';

    async function copyAniListRedirectUrl() {
      let copied = false;
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(ANILIST_OAUTH_REDIRECT_URL);
          copied = true;
        }
      } catch (_) {}
      if (!copied) {
        try {
          const ta = document.createElement('textarea');
          ta.value = ANILIST_OAUTH_REDIRECT_URL;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
          copied = true;
        } catch (_) {}
      }
      if (typeof showFloatingToast === 'function') {
        showFloatingToast(
          t(copied ? 'anilist.redirect_copied' : 'anilist.redirect_copy_fail', { url: ANILIST_OAUTH_REDIRECT_URL }),
          3400,
          copied ? 'check' : 'alert'
        );
      }
    }

    function openAniListTokenAuthPage(inputId) {
      const inp = document.getElementById(inputId);
      const rawId = (inp ? inp.value : '').trim();
      if (!/^\d{1,12}$/.test(rawId)) {
        if (typeof showFloatingToast === 'function') {
          showFloatingToast(t('anilist.invalid_client_id'), 3200, 'alert');
        }
        if (inp && typeof inp.focus === 'function') inp.focus();
        return;
      }
      const authUrl = `https://anilist.co/api/v2/oauth/authorize?client_id=${encodeURIComponent(rawId)}&response_type=token`;
      window.open(authUrl, '_blank', 'noopener,noreferrer');
    }

    function _applyAniListSnapshot(snapshot, preserveSelection = false) {
      _anilistCenterState.snapshot = snapshot;
      if (!_anilistCenterState.isBulkTransferring) {
        _anilistCenterState.bulkLog = [];
      }
      if (snapshot && snapshot.fetchedAt) {
        _saveAniListCacheToLocalStorage(snapshot);
      }
      if (snapshot && snapshot.username) {
        const userInp = document.getElementById('anilistUsernameInput');
        if (userInp && !userInp.value.trim()) {
          userInp.value = snapshot.username;
        }
        try { localStorage.setItem(STORAGE_ANILIST_USER_KEY, snapshot.username); } catch (_) {}
      }
      // Attach matched anilistIds onto in-memory libraryCatalog items for convenience
      const idMap = (snapshot && snapshot.localAniListIdMap && typeof snapshot.localAniListIdMap === 'object')
        ? snapshot.localAniListIdMap
        : {};
      if (Array.isArray(libraryCatalog)) {
        libraryCatalog.forEach(a => {
          if (a && a.id && idMap[a.id] && !a.anilistId) {
            a.anilistId = Number(idMap[a.id]);
          }
        });
      }
      computeAniListDiffs(preserveSelection);
      _renderAllAniListCenterViews();
    }

    function _renderAllAniListCenterViews() {
      renderAniListProfileCard();
      renderAniListAccountLists();
      renderAniListDiffTab();
      renderAniListBulkTab();
    }

    async function refreshAniListAccount(forceRefresh = true) {
      if (_anilistCenterState.isRefreshing) return;
      const username = (document.getElementById('anilistUsernameInput')?.value || '').trim();
      const typedToken = String(document.getElementById('anilistTokenInput')?.value || '').trim();
      const hasToken = Boolean(typedToken) || Boolean(window.anilistTokenState && window.anilistTokenState.hasToken);
      if (username) {
        try { localStorage.setItem(STORAGE_ANILIST_USER_KEY, username); } catch (e) {}
      }
      const isStandalone = typeof isStandaloneFileMode === 'function' ? isStandaloneFileMode() : (window.location.protocol === 'file:');
      if (isStandalone) {
        const fallback = _loadAniListCacheFromLocalStorage();
        if (fallback && _doesAniListCacheMatchUsername(fallback, username)) {
          _applyAniListSnapshot(Object.assign({}, fallback, { fromCache: true, offline: true }));
          showFloatingToast(t('anilist.showing_offline_cache'), 3000, 'radio');
        } else {
          showFloatingToast(t('anilist.standalone_disabled'), 3200, 'alert');
        }
        return;
      }
      if (!hasToken && !username) {
        showFloatingToast(t('anilist.need_user_or_token'), 3200, 'alert');
        return;
      }
      if (typedToken && _anilistTokenSaveTimer) {
        clearTimeout(_anilistTokenSaveTimer);
        _anilistTokenSaveTimer = null;
      }

      const btn = document.getElementById('anilistHeaderRefreshBtn');
      const summaryEl = document.getElementById('anilistSyncSummary');
      _anilistCenterState.isRefreshing = true;
      if (btn) btn.disabled = true;
      if (summaryEl) summaryEl.textContent = t('anilist.fetching_profile');

      try {
        const reqBody = { username, forceRefresh: Boolean(forceRefresh) };
        if (typedToken) reqBody.token = typedToken;
        let res = null;
        let data = {};
        for (let attempt = 0; attempt < 3; attempt++) {
          res = await apiFetch('/api/anilist/account', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(reqBody),
            timeoutMs: 25000
          });
          data = await res.json().catch(() => ({}));
          if (res.status === 429 && attempt < 2) {
            const retryAfterHdr = res.headers && typeof res.headers.get === 'function' ? res.headers.get('Retry-After') : '';
            const waitSec = Math.max(1.5, Math.min(10, Number(data.retryAfter || retryAfterHdr || 2.5)));
            if (summaryEl) summaryEl.textContent = t('anilist.status_wait_429', { sec: waitSec.toFixed(0) });
            await new Promise(r => setTimeout(r, Math.round(waitSec * 1000)));
            continue;
          }
          break;
        }
        if (!res || !res.ok) {
          const errMsg = data.error || t('anilist.api_err', { status: res ? res.status : 0 });
          const fallback = _loadAniListCacheFromLocalStorage();
          if (fallback && _doesAniListCacheMatchUsername(fallback, username) && ((res && res.status >= 500) || navigator.onLine === false)) {
            _applyAniListSnapshot(Object.assign({}, fallback, { fromCache: true, offline: true, warning: errMsg }));
            showFloatingToast(t('anilist.showing_offline_cache'), 3000, 'radio');
          } else {
            if (summaryEl) summaryEl.textContent = t('anilist.err_prefix', { error: errMsg });
            showFloatingToast(errMsg, 3600, 'alert');
          }
          return;
        }
        if (typedToken && typeof saveAniListTokenToServer === 'function') {
          try {
            await saveAniListTokenToServer(typedToken);
            const inp = document.getElementById('anilistTokenInput');
            if (inp) inp.value = '';
          } catch (_) {}
        }
        _applyAniListSnapshot(data, false);
        if (data.offline || data.warning) {
          showFloatingToast(data.warning || t('anilist.loaded_from_cache'), 3400, 'radio');
        } else if (forceRefresh) {
          showFloatingToast(t('anilist.account_updated', { user: data.username || username }), 2800, 'refresh');
        }
      } catch (err) {
        const fallback = _loadAniListCacheFromLocalStorage();
        if (fallback && _doesAniListCacheMatchUsername(fallback, username)) {
          _applyAniListSnapshot(Object.assign({}, fallback, { fromCache: true, offline: true, warning: t('anilist.no_internet_cache') }));
          showFloatingToast(t('anilist.offline_last_cache'), 3000, 'radio');
        } else if (fallback && username) {
          const cachedName = fallback.username || fallback.profile?.name || '';
          const mismatchMsg = t('anilist.cache_user_mismatch', { cached: cachedName, requested: username });
          if (summaryEl) summaryEl.textContent = mismatchMsg;
          showFloatingToast(mismatchMsg, 3400, 'alert');
        } else if (summaryEl) {
          summaryEl.textContent = t('anilist.server_unreachable_nocache');
        }
      } finally {
        _anilistCenterState.isRefreshing = false;
        if (btn) btn.disabled = false;
      }
    }

    // Legacy alias kept for compatibility
    async function syncAniListProfile() {
      return refreshAniListAccount(true);
    }

    function renderAniListProfileCard() {
      const snap = _anilistCenterState.snapshot;
      const nameEl = document.getElementById('anilistProfileName');
      const linkEl = document.getElementById('anilistProfileExternalLink');
      const sumEl = document.getElementById('anilistSyncSummary');
      const avatarWrap = document.getElementById('anilistAvatarWrap');
      const statsWrap = document.getElementById('anilistProfileStatsPills');
      const pillEl = document.getElementById('anilistCacheStatusPill');

      if (!snap || !snap.profile) {
        if (statsWrap) statsWrap.classList.add('hidden');
        if (linkEl) linkEl.classList.add('hidden');
        if (pillEl) pillEl.classList.add('hidden');
        return;
      }

      const prof = snap.profile;
      const counts = snap.counts || {};
      const dateTxt = _formatAlDateTime(snap.fetchedAt);
      if (nameEl) nameEl.textContent = prof.name || snap.username || t('anilist.default_user');
      if (linkEl) {
        const safeUrl = sanitizeHttpOrLocalUrl(prof.siteUrl || '', '');
        if (safeUrl) {
          linkEl.href = safeUrl;
          linkEl.classList.remove('hidden');
        } else {
          linkEl.classList.add('hidden');
        }
      }
      if (avatarWrap) {
        const avUrl = sanitizeHttpOrLocalUrl(prof.avatar || '', '');
        if (avUrl) {
          const initialChar = String(prof.name || 'A').slice(0, 1).toUpperCase();
          avatarWrap.classList.add('ash-img-shimmer');
          avatarWrap.innerHTML = `<img src="${escapeHtmlStr(avUrl)}" alt="${escapeHtmlStr(prof.name || '')}" data-fallback-initial="${escapeHtmlStr(initialChar)}" class="w-full h-full object-cover opacity-0 transition-opacity duration-200" onload="this.classList.remove('opacity-0');if(this.parentElement)this.parentElement.classList.remove('ash-img-shimmer');" onerror="this.onerror=null;if(this.parentElement){this.parentElement.classList.remove('ash-img-shimmer');this.parentElement.textContent=this.dataset.fallbackInitial||'A';}">`;
          const avImg = avatarWrap.querySelector('img');
          if (avImg && avImg.complete && avImg.naturalWidth > 0) {
            avImg.classList.remove('opacity-0');
            avatarWrap.classList.remove('ash-img-shimmer');
          }
        } else {
          avatarWrap.classList.remove('ash-img-shimmer');
          avatarWrap.textContent = String(prof.name || 'A').slice(0, 1).toUpperCase();
        }
      }
      if (statsWrap) {
        statsWrap.classList.remove('hidden');
        const setTxt = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = String(v); };
        setTxt('alStatAnimeCount', prof.animeCount || counts.all || 0);
        setTxt('alStatEpCount', prof.episodesWatched || 0);
        setTxt('alStatMeanScore', prof.meanScore ? Number(prof.meanScore).toFixed(1) : '—');
        setTxt('alStatFavCount', counts.FAVORITES || (snap.favorites || []).length || 0);
      }
      if (pillEl) {
        pillEl.classList.remove('hidden', 'bg-amber-950/50', 'border-amber-800/60', 'text-amber-200', 'bg-zinc-900', 'border-zinc-800', 'text-zinc-300', 'bg-emerald-950/40', 'border-emerald-800/50', 'text-emerald-300');
        if (snap.offline || navigator.onLine === false) {
          pillEl.classList.add('bg-amber-950/50', 'border-amber-800/60', 'text-amber-200');
          pillEl.textContent = t('anilist.pill_offline_cache', { date: dateTxt || '—' });
        } else if (snap.fromCache) {
          pillEl.classList.add('bg-zinc-900', 'border-zinc-800', 'text-zinc-300');
          pillEl.textContent = t('anilist.pill_cache', { date: dateTxt || '—' });
        } else {
          pillEl.classList.add('bg-emerald-950/40', 'border-emerald-800/50', 'text-emerald-300');
          pillEl.textContent = t('anilist.pill_live', { date: dateTxt || t('anilist.now') });
        }
      }
      if (sumEl) {
        const matchedCnt = (snap.matched || []).length;
        const authTag = prof.authenticated ? t('anilist.auth_token_active') : t('anilist.auth_read_only');
        sumEl.textContent = t('anilist.sync_summary', { auth: authTag, count: matchedCnt, warn: snap.warning ? ' • ' + snap.warning : '' });
      }

      const cntMap = {
        CURRENT: counts.CURRENT || (snap.watching || []).length || 0,
        COMPLETED: counts.COMPLETED || (snap.completed || []).length || 0,
        PLANNING: counts.PLANNING || (snap.planning || []).length || 0,
        FAVORITES: counts.FAVORITES || (snap.favorites || []).length || 0,
        PAUSED: counts.PAUSED || (snap.paused || []).length || 0,
        DROPPED: counts.DROPPED || (snap.dropped || []).length || 0,
        ALL: counts.all || (snap.allEntries || []).length || 0
      };
      Object.entries(cntMap).forEach(([k, v]) => {
        const el = document.getElementById('alFilterCnt_' + k);
        if (el) el.textContent = String(v);
      });
    }

    function renderAniListAccountLists() {
      const grid = document.getElementById('anilistAccountCardsGrid');
      if (!grid) return;
      const snap = _anilistCenterState.snapshot;
      if (!snap) {
        grid.innerHTML = `<div class="col-span-full py-10 text-center text-zinc-500 border border-dashed border-zinc-800 rounded-xl">${escapeHtmlStr(t('anilist.prompt_fetch'))}</div>`;
        return;
      }

      const filter = _anilistCenterState.activeFilter || 'CURRENT';
      let items = [];
      if (filter === 'FAVORITES') {
        items = Array.isArray(snap.favorites) ? snap.favorites : [];
      } else if (filter === 'ALL') {
        items = Array.isArray(snap.allEntries) ? snap.allEntries : [];
      } else {
        items = (Array.isArray(snap.allEntries) ? snap.allEntries : []).filter(e => e.status === filter);
      }

      const q = (document.getElementById('anilistAccountSearchInput')?.value || '').trim().toLowerCase();
      if (q) {
        items = items.filter(it =>
          String(it.title || '').toLowerCase().includes(q) ||
          String(it.englishTitle || '').toLowerCase().includes(q) ||
          String(it.localTitle || '').toLowerCase().includes(q)
        );
      }

      if (items.length === 0) {
        grid.innerHTML = `<div class="col-span-full py-10 text-center text-zinc-500 border border-dashed border-zinc-800 rounded-xl">${escapeHtmlStr(t(q ? 'anilist.search_empty' : 'anilist.category_empty'))}</div>`;
        return;
      }

      const favSet = new Set((snap.favoriteIds || []).map(Number));
      grid.innerHTML = items.map(it => {
        const cov = sanitizeHttpOrLocalUrl(it.cover || '', '');
        const epsTxt = `${Number(it.progress || 0)} / ${it.episodes || '?'}`;
        const scoreNum = Number(it.score || 0);
        const isFav = Boolean(it.isFavorite || favSet.has(Number(it.anilistId)));
        const hasLocal = Boolean(it.localAnimeId && libraryCatalog.some(a => a.id === it.localAnimeId));
        const searchQuery = it.englishTitle || it.title || '';
        const actionBtn = hasLocal
          ? `<button type="button" data-anime-id="${escapeHtmlStr(it.localAnimeId)}" onclick="closeAniListModal(); if(typeof openSeriesDetail==='function'){openSeriesDetail(this.dataset.animeId);}else{openAnimeDetails(this.dataset.animeId);}" class="px-2.5 py-1 rounded-lg ash-btn-primary text-[10px] font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0">${renderIcon('play', 'w-3 h-3')} ${escapeHtmlStr(t('anilist.open_local_btn'))}</button>`
          : `<button type="button" data-al-query="${escapeHtmlStr(searchQuery)}" onclick="openAniListSearch(this.dataset.alQuery)" class="px-2.5 py-1 rounded-lg ash-btn-secondary text-[10px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0">${renderIcon('external', 'w-3 h-3')} ${escapeHtmlStr(t('anilist.search_anilist_btn'))}</button>`;
        return `
          <div class="rounded-xl bg-zinc-900/80 border border-zinc-800 p-2.5 flex items-center gap-2.5">
            <div class="w-11 h-16 rounded-lg bg-zinc-950 border border-zinc-800 overflow-hidden shrink-0 ${cov ? 'ash-img-shimmer' : ''}">
              ${cov ? `<img src="${escapeHtmlStr(cov)}" alt="${escapeHtmlStr(it.title)}" loading="lazy" class="w-full h-full object-cover opacity-0 transition-opacity duration-200" onload="this.classList.remove('opacity-0');if(this.parentElement)this.parentElement.classList.remove('ash-img-shimmer');" onerror="this.onerror=null;if(this.parentElement)this.parentElement.classList.remove('ash-img-shimmer');this.style.visibility='hidden'">` : ''}
            </div>
            <div class="min-w-0 flex-1 space-y-1">
              <div class="flex items-center gap-1.5 min-w-0">
                <span class="text-xs font-semibold text-white truncate" title="${escapeHtmlStr(it.title)}">${escapeHtmlStr(it.localTitle || it.title)}</span>
                ${isFav ? `<span class="text-rose-400 shrink-0" title="${escapeHtmlStr(t('anilist.fav_badge_title'))}"><svg class="ash-ico w-3 h-3" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M12 21s-7-4.5-9.2-8.4C1.2 9.7 2.8 6 6.3 5.3c2-.4 3.9.5 5.7 2.4 1.8-1.9 3.7-2.8 5.7-2.4 3.5.7 5.1 4.4 3.5 7.3C19 16.5 12 21 12 21z"></path></svg></span>` : ''}
              </div>
              <div class="flex flex-wrap items-center gap-1.5 text-[10px] text-zinc-400 font-mono">
                <span class="px-1.5 py-0.5 rounded bg-zinc-950 border border-zinc-800 text-zinc-300 font-sans">${escapeHtmlStr(_alStatusLabelTr(it.status))}</span>
                <span>${escapeHtmlStr(t('anilist.ep_short'))} <strong class="text-zinc-200">${escapeHtmlStr(epsTxt)}</strong></span>
                ${scoreNum > 0 ? `<span class="text-amber-300">${escapeHtmlStr(t('anilist.score_short', { score: scoreNum.toFixed(scoreNum % 1 ? 1 : 0) }))}</span>` : ''}
                ${it.year ? `<span>${escapeHtmlStr(it.year)}</span>` : ''}
              </div>
            </div>
            ${actionBtn}
          </div>
        `;
      }).join('');
    }

    function computeAniListDiffs(preserveSelection = true) {
      const snap = _anilistCenterState.snapshot;
      const diffItems = [];
      const behindItems = [];
      const unmatchedLocal = [];

      if (!snap || !Array.isArray(libraryCatalog)) {
        _anilistCenterState.diffItems = [];
        _anilistCenterState.behindItems = [];
        _anilistCenterState.unmatchedLocal = [];
        _updateAniListDiffBadges();
        return;
      }

      const prevSelected = preserveSelection ? new Set(_anilistCenterState.selectedIds) : null;
      const entriesByMid = new Map();
      const entriesByNormTitle = new Map();
      (snap.allEntries || []).forEach(e => {
        if (!e || !e.anilistId) return;
        const mid = Number(e.anilistId);
        entriesByMid.set(mid, e);
        [e.title, e.englishTitle, e.nativeTitle].forEach(t => {
          const nk = _normAniListMatchKey(t);
          if (nk && !entriesByNormTitle.has(nk)) entriesByNormTitle.set(nk, e);
        });
      });
      const favIds = new Set((snap.favoriteIds || []).map(Number));
      const localIdMap = snap.localAniListIdMap || {};
      const ratingsMap = (userExtras && userExtras.ratings && typeof userExtras.ratings === 'object') ? userExtras.ratings : {};
      const localFavSet = new Set(Array.isArray(userExtras?.favorites) ? userExtras.favorites : []);

      libraryCatalog.forEach(anime => {
        if (!anime || !anime.id) return;
        const stats = getAnimeWatchStats(anime.id, anime.totalEpisodes);
        const localWatched = Number(stats.watchedCount || 0);
        const localTotal = Number(stats.total || anime.totalEpisodes || 0);
        const localCompleted = Boolean(stats.isCompleted && localWatched > 0);
        const rawLocalScore = ratingsMap[anime.id];
        const localScore = (rawLocalScore !== undefined && rawLocalScore !== null && Number.isFinite(Number(rawLocalScore)) && Number(rawLocalScore) > 0)
          ? Math.round(Number(rawLocalScore) * 10) / 10
          : null;
        const localFav = localFavSet.has(anime.id);

        // Resolve AniList ID + existing entry
        let resolvedMid = Number(anime.anilistId || localIdMap[anime.id] || enrichedCacheLocal?.[anime.id]?.anilistId || 0) || null;
        let alEntry = resolvedMid ? entriesByMid.get(resolvedMid) : null;
        if (!alEntry) {
          for (const candidate of [anime.originalTitle, anime.title, anime.folderName, anime.id]) {
            const nk = _normAniListMatchKey(candidate);
            if (nk && entriesByNormTitle.has(nk)) {
              alEntry = entriesByNormTitle.get(nk);
              resolvedMid = Number(alEntry.anilistId);
              break;
            }
          }
        }

        if (!resolvedMid) {
          unmatchedLocal.push({
            animeId: anime.id,
            title: anime.title,
            localWatched,
            localTotal,
            localScore,
            localFav,
            cover: anime.coverImage || ''
          });
          return;
        }

        const alProgress = alEntry ? Number(alEntry.progress || 0) : 0;
        const alStatus = alEntry ? String(alEntry.status || '') : '';
        const alScore = alEntry ? Number(alEntry.score || 0) : 0;
        const alFav = favIds.has(resolvedMid);

        const isBehind = Boolean(alEntry && alProgress > localWatched);
        const hasProgressAhead = localWatched > alProgress;
        const hasStatusUpgrade = Boolean(localCompleted && alStatus !== 'COMPLETED' && !isBehind);
        const hasScoreDiff = Boolean(localScore !== null && Math.abs(localScore - alScore) >= 0.1);
        const hasFavDiff = Boolean(localFav && !alFav);
        const hasNewListEntry = Boolean(!alEntry && (localWatched > 0 || localScore !== null || localFav));

        if (!hasProgressAhead && !hasStatusUpgrade && !hasScoreDiff && !hasFavDiff && !hasNewListEntry && !isBehind) {
          return; // Already 100% synced!
        }

        const reasons = [];
        if (hasProgressAhead) {
          reasons.push(t('anilist.reason_ahead', { local: localWatched, remote: alProgress, diff: localWatched - alProgress }));
        } else if (isBehind) {
          reasons.push(t('anilist.reason_behind', { remote: alProgress, local: localWatched }));
        }
        if (hasStatusUpgrade) {
          reasons.push(t('anilist.reason_mark_completed'));
        }
        if (hasScoreDiff) {
          reasons.push(t('anilist.reason_score', {
            local: localScore.toFixed(localScore % 1 ? 1 : 0),
            remote: alScore > 0 ? alScore.toFixed(alScore % 1 ? 1 : 0) : t('anilist.none_value')
          }));
        }
        if (hasFavDiff) {
          reasons.push(t('anilist.reason_fav'));
        }

        const targetStatus = localCompleted ? 'COMPLETED' : (localWatched > 0 ? 'CURRENT' : (alStatus || 'PLANNING'));
        const item = {
          animeId: anime.id,
          anilistId: resolvedMid,
          title: anime.title,
          alTitle: alEntry ? (alEntry.title || alEntry.englishTitle || '') : '',
          cover: (alEntry && alEntry.cover) || anime.coverImage || '',
          localWatched,
          localTotal,
          alProgress,
          alEpisodes: (alEntry && alEntry.episodes) || localTotal,
          alStatus,
          targetStatus,
          localScore,
          alScore,
          localFav,
          alFav,
          isBehind,
          hasProgressAhead,
          hasStatusUpgrade,
          hasScoreDiff,
          hasFavDiff,
          hasAnyPushableChange: hasProgressAhead || hasStatusUpgrade || hasScoreDiff || hasFavDiff || hasNewListEntry,
          reasons
        };

        if (isBehind) {
          behindItems.push(item);
        } else {
          diffItems.push(item);
        }
      });

      _anilistCenterState.diffItems = diffItems;
      _anilistCenterState.behindItems = behindItems;
      _anilistCenterState.unmatchedLocal = unmatchedLocal;

      // Selection defaults: all safe forward diffs checked; behind items UNCHECKED by default!
      const validIds = new Set([...diffItems, ...behindItems].map(x => x.animeId));
      if (prevSelected && prevSelected.size > 0) {
        const nextSel = new Set();
        prevSelected.forEach(id => { if (validIds.has(id)) nextSel.add(id); });
        _anilistCenterState.selectedIds = nextSel;
      } else {
        _anilistCenterState.selectedIds = new Set(diffItems.map(x => x.animeId));
      }
      _updateAniListDiffBadges();
    }

    function _updateAniListDiffBadges() {
      const readyCnt = _anilistCenterState.diffItems.length;
      const behindCnt = _anilistCenterState.behindItems.length;
      const unmCnt = _anilistCenterState.unmatchedLocal.length;
      const selCnt = _anilistCenterState.selectedIds.size;

      const diffBadge = document.getElementById('anilistDiffTabBadge');
      if (diffBadge) {
        diffBadge.textContent = String(readyCnt);
        diffBadge.classList.toggle('hidden', readyCnt <= 0);
      }
      const bulkBadge = document.getElementById('anilistBulkTabBadge');
      if (bulkBadge) {
        bulkBadge.textContent = String(selCnt);
        bulkBadge.classList.toggle('hidden', selCnt <= 0);
      }
      const setTxt = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = String(v); };
      setTxt('alDiffReadyCount', readyCnt);
      setTxt('alDiffBehindCount', behindCnt);
      setTxt('alDiffUnmatchedCount', unmCnt);

      const startLbl = document.getElementById('anilistBulkStartBtnLabel');
      if (startLbl) startLbl.textContent = t('anilist.bulk_start_btn', { count: selCnt });
    }

    function toggleAniListDiffSelection(animeId, checked) {
      if (!animeId) return;
      if (checked) _anilistCenterState.selectedIds.add(animeId);
      else _anilistCenterState.selectedIds.delete(animeId);
      if (!_anilistCenterState.isBulkTransferring) {
        _anilistCenterState.bulkLog = [];
      }
      _updateAniListDiffBadges();
      if (_anilistCenterState.activeTab === 'bulk') renderAniListBulkTab();
    }

    function selectAllSafeAniListDiffs(selectAll) {
      _anilistCenterState.selectedIds.clear();
      if (selectAll) {
        _anilistCenterState.diffItems.forEach(item => _anilistCenterState.selectedIds.add(item.animeId));
      }
      if (!_anilistCenterState.isBulkTransferring) {
        _anilistCenterState.bulkLog = [];
      }
      _updateAniListDiffBadges();
      renderAniListDiffTab();
      renderAniListBulkTab();
    }

    function _renderDiffRowCard(item, isBehindCard) {
      const isChecked = _anilistCenterState.selectedIds.has(item.animeId);
      const typedTok = String(document.getElementById('anilistTokenInput')?.value || '').trim();
      const hasToken = Boolean(typedTok) || Boolean(window.anilistTokenState && window.anilistTokenState.hasToken);
      const canPush = _anilistCenterState.isLocalhost && hasToken && !_anilistCenterState.isBulkTransferring;
      const cov = sanitizeHttpOrLocalUrl(item.cover || '', '');
      const pillsHtml = [];
      if (item.hasProgressAhead) {
        pillsHtml.push(`<span class="px-1.5 py-0.5 rounded bg-accent-subtle border border-accent-subtle text-accent font-mono text-[10px]">${escapeHtmlStr(t('anilist.pill_ahead_eps', { count: item.localWatched - item.alProgress }))}</span>`);
      }
      if (isBehindCard) {
        pillsHtml.push(`<span class="px-1.5 py-0.5 rounded bg-amber-950/60 border border-amber-700/60 text-amber-300 text-[10px] inline-flex items-center gap-1">${renderIcon('shield', 'w-3 h-3')} ${escapeHtmlStr(t('anilist.pill_regression_guard'))}</span>`);
      }
      if (item.hasScoreDiff) {
        pillsHtml.push(`<span class="px-1.5 py-0.5 rounded bg-zinc-950 border border-zinc-800 text-amber-300 font-mono text-[10px]">${escapeHtmlStr(t('anilist.score_short', { score: item.localScore }))}</span>`);
      }
      if (item.hasFavDiff) {
        pillsHtml.push(`<span class="px-1.5 py-0.5 rounded bg-rose-950/50 border border-rose-800/50 text-rose-300 text-[10px]">${escapeHtmlStr(t('anilist.pill_add_fav'))}</span>`);
      }

      const checkboxHtml = (!isBehindCard || item.hasScoreDiff || item.hasFavDiff)
        ? `<input type="checkbox" data-anime-id="${escapeHtmlStr(item.animeId)}" ${isChecked ? 'checked' : ''} onchange="toggleAniListDiffSelection(this.dataset.animeId, this.checked)" class="w-4 h-4 rounded cursor-pointer shrink-0">`
        : `<input type="checkbox" disabled title="${escapeHtmlStr(t('anilist.behind_disabled_title'))}" class="w-4 h-4 rounded opacity-40 cursor-not-allowed shrink-0">`;

      const pushBtnLabel = t(isBehindCard ? 'anilist.push_score_fav_btn' : 'anilist.push_btn');
      const showPushBtn = !isBehindCard || item.hasScoreDiff || item.hasFavDiff;

      return `
        <div class="rounded-xl ${isBehindCard ? 'bg-amber-950/15 border-amber-900/50' : 'bg-zinc-900/80 border-zinc-800'} border p-2.5 flex items-center justify-between gap-3">
          <div class="flex items-center gap-2.5 min-w-0 flex-1">
            ${checkboxHtml}
            <div class="w-9 h-12 rounded-md bg-zinc-950 border border-zinc-800 overflow-hidden shrink-0 ${cov ? 'ash-img-shimmer' : ''}">
              ${cov ? `<img src="${escapeHtmlStr(cov)}" alt="" loading="lazy" class="w-full h-full object-cover opacity-0 transition-opacity duration-200" onload="this.classList.remove('opacity-0');if(this.parentElement)this.parentElement.classList.remove('ash-img-shimmer');" onerror="this.onerror=null;if(this.parentElement)this.parentElement.classList.remove('ash-img-shimmer');this.style.visibility='hidden'">` : ''}
            </div>
            <div class="min-w-0 flex-1 space-y-1">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-xs font-semibold text-white truncate">${escapeHtmlStr(item.title)}</span>
                ${pillsHtml.join('')}
              </div>
              <div class="text-[11px] text-zinc-400 leading-snug">${escapeHtmlStr(item.reasons.join(' • '))}</div>
            </div>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            ${isBehindCard ? `<button type="button" data-anime-id="${escapeHtmlStr(item.animeId)}" onclick="pullAniListProgressToLocal(this.dataset.animeId)" class="px-2.5 py-1 rounded-lg ash-btn-secondary text-[10px] font-medium whitespace-nowrap" title="${escapeHtmlStr(t('anilist.pull_local_title'))}">${escapeHtmlStr(t('anilist.pull_local_btn'))}</button>` : ''}
            ${showPushBtn ? `<button type="button" data-anime-id="${escapeHtmlStr(item.animeId)}" onclick="pushSingleAniListDiffItem(this.dataset.animeId, this)" ${canPush ? '' : 'disabled'} class="px-2.5 py-1 rounded-lg ash-btn-primary text-[10px] font-semibold whitespace-nowrap ${canPush ? '' : 'opacity-50 cursor-not-allowed'}">${escapeHtmlStr(pushBtnLabel)}</button>` : ''}
          </div>
        </div>
      `;
    }

    function renderAniListDiffTab() {
      const box = document.getElementById('anilistDiffScrollBody');
      if (!box) return;
      if (!_anilistCenterState.snapshot) {
        box.innerHTML = `<div class="py-10 text-center text-zinc-500 border border-dashed border-zinc-800 rounded-xl">${escapeHtmlStr(t('anilist.diff_need_account'))}</div>`;
        return;
      }

      const { diffItems, behindItems, unmatchedLocal } = _anilistCenterState;
      const sections = [];

      if (diffItems.length > 0) {
        sections.push(`
          <div class="space-y-2">
            <h4 class="text-xs font-bold text-white flex items-center gap-1.5">
              ${renderIcon('sparkles', 'w-3.5 h-3.5 text-accent')}
              <span>${escapeHtmlStr(t('anilist.diff_pending_title', { count: diffItems.length }))}</span>
            </h4>
            <div class="space-y-2">${diffItems.map(it => _renderDiffRowCard(it, false)).join('')}</div>
          </div>
        `);
      } else {
        sections.push(`
          <div class="p-4 rounded-xl bg-emerald-950/20 border border-emerald-900/40 text-emerald-300 text-xs flex items-center gap-2">
            ${renderIcon('check', 'w-4 h-4 shrink-0')}
            <span>${escapeHtmlStr(t('anilist.diff_all_synced'))}</span>
          </div>
        `);
      }

      if (behindItems.length > 0) {
        sections.push(`
          <div class="space-y-2">
            <h4 class="text-xs font-bold text-amber-300 flex items-center gap-1.5">
              ${renderIcon('shield', 'w-3.5 h-3.5')}
              <span>${escapeHtmlStr(t('anilist.diff_behind_title', { count: behindItems.length }))}</span>
            </h4>
            <p class="text-[11px] text-zinc-400">${escapeHtmlStr(t('anilist.diff_behind_desc_pre'))} <strong>${escapeHtmlStr(t('anilist.diff_behind_desc_strong'))}</strong> ${escapeHtmlStr(t('anilist.diff_behind_desc_post'))}</p>
            <div class="space-y-2">${behindItems.map(it => _renderDiffRowCard(it, true)).join('')}</div>
          </div>
        `);
      }

      if (unmatchedLocal.length > 0) {
        sections.push(`
          <div class="space-y-2">
            <h4 class="text-xs font-bold text-zinc-300 flex items-center gap-1.5">
              ${renderIcon('link', 'w-3.5 h-3.5')}
              <span>${escapeHtmlStr(t('anilist.diff_unmatched_title', { count: unmatchedLocal.length }))}</span>
            </h4>
            <p class="text-[11px] text-zinc-500">${escapeHtmlStr(t('anilist.diff_unmatched_desc'))}</p>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
              ${unmatchedLocal.map(u => `
                <div class="rounded-xl bg-zinc-900/60 border border-zinc-800/80 p-2.5 flex items-center justify-between gap-2">
                  <div class="min-w-0">
                    <div class="text-xs font-semibold text-zinc-200 truncate">${escapeHtmlStr(u.title)}</div>
                    <div class="text-[10px] text-zinc-500 font-mono">${escapeHtmlStr(t('anilist.unmatched_stats', {
                      watched: u.localWatched,
                      total: u.localTotal || '?',
                      score: u.localScore ? t('anilist.unmatched_score_part', { score: u.localScore }) : '',
                      fav: u.localFav ? t('anilist.unmatched_fav_part') : ''
                    }))}</div>
                  </div>
                  <button type="button" data-anime-id="${escapeHtmlStr(u.animeId)}" onclick="openAnimeMetadataFromAniList(this.dataset.animeId)" class="px-2 py-1 rounded-lg ash-btn-secondary text-[10px] shrink-0">${escapeHtmlStr(t('anilist.match_btn'))}</button>
                </div>
              `).join('')}
            </div>
          </div>
        `);
      }

      box.innerHTML = sections.join('');
    }

    function openAnimeMetadataFromAniList(animeId) {
      closeAniListModal();
      const target = libraryCatalog.find(a => a.id === animeId);
      if (target && typeof openAnimeDetails === 'function') {
        Promise.resolve(openAnimeDetails(animeId))
          .then(() => {
            if (typeof openMetadataModal === 'function') openMetadataModal();
          })
          .catch((err) => {
            console.error('[AniList] Failed to open anime metadata modal:', err);
          });
      }
    }

    function pullAniListProgressToLocal(animeId) {
      const item = _anilistCenterState.behindItems.find(x => x.animeId === animeId);
      const localAnime = libraryCatalog.find(a => a.id === animeId);
      if (!item || !localAnime) return;
      const targetProg = Number(item.alProgress || 0);
      if (targetProg <= 0) return;

      const now = Date.now();
      if (!watchHistory.animes) watchHistory.animes = {};
      if (!watchHistory.animes[localAnime.id]) {
        watchHistory.animes[localAnime.id] = {
          animeId: localAnime.id,
          title: localAnime.title,
          lastEpisodeId: localAnime.episodes?.[0]?.id || '',
          lastWatchedAt: now,
          episodes: {}
        };
      }
      const store = watchHistory.animes[localAnime.id];
      store.title = localAnime.title;
      if (!store.episodes) store.episodes = {};

      const rawEps = Array.isArray(localAnime.episodes) && localAnime.episodes.length > 0
        ? localAnime.episodes
        : Array.from({ length: Math.max(targetProg, localAnime.totalEpisodes || targetProg) }, (_, idx) => ({
            id: `${localAnime.id}-s01e${String(idx + 1).padStart(2, '0')}`,
            seasonNumber: 1,
            episodeNumber: idx + 1,
            duration: 1372
          }));

      const seasonNums = Array.from(new Set(rawEps.map(ep => Number(ep.seasonNumber || 1)))).sort((a, b) => a - b);
      let targetSeason = seasonNums[0] || 1;
      const alSeasonMatch = String(item.alTitle || item.title || '').match(/\b(?:season|sezon|staffel)\s*(\d+)\b|\b(\d+)(?:st|nd|rd|th)\s+season\b/i);
      if (alSeasonMatch) {
        const parsedSeason = Number(alSeasonMatch[1] || alSeasonMatch[2] || 0);
        if (parsedSeason > 0 && seasonNums.includes(parsedSeason)) {
          targetSeason = parsedSeason;
        }
      }
      const seasonEps = rawEps.filter(ep => Number(ep.seasonNumber || 1) === targetSeason);

      let added = 0;
      let lastMarkedEp = null;
      seasonEps.forEach(ep => {
        if (Number(ep.episodeNumber || 0) <= targetProg) {
          if (!lastMarkedEp || Number(ep.episodeNumber || 0) >= Number(lastMarkedEp.episodeNumber || 0)) {
            lastMarkedEp = ep;
          }
          if (!store.episodes[ep.id]?.completed) {
            store.episodes[ep.id] = {
              episodeNumber: ep.episodeNumber,
              seasonNumber: Number(ep.seasonNumber || targetSeason),
              currentTime: ep.duration || 1372,
              duration: ep.duration || 1372,
              watchedPercent: 100.0,
              completed: true,
              lastUpdated: now
            };
            added++;
          }
        }
      });

      if (lastMarkedEp) {
        store.lastEpisodeId = lastMarkedEp.id;
        store.lastWatchedAt = now;
        watchHistory.lastWatched = {
          animeId: localAnime.id,
          episodeId: lastMarkedEp.id,
          title: localAnime.title,
          episodeNumber: lastMarkedEp.episodeNumber,
          seasonNumber: Number(lastMarkedEp.seasonNumber || targetSeason),
          timestamp: now,
          updatedAt: now
        };
      }

      if (added > 0 || lastMarkedEp) {
        saveWatchHistory();
        renderCatalog();
        updateContinueWatchingHero();
        if (typeof refreshCurrentSeriesDetailView === 'function') refreshCurrentSeriesDetailView();
        if (typeof renderEpisodePlaylist === 'function' && typeof currentAnime !== 'undefined' && currentAnime && currentAnime.id === localAnime.id) {
          renderEpisodePlaylist();
        }
      }
      computeAniListDiffs(true);
      _renderAllAniListCenterViews();
      showFloatingToast(t('anilist.pulled_toast', { title: localAnime.title, count: added }), 3200, 'check');
    }

    function _buildPushPayloadForDiffItem(item, token = '') {
      const payload = {
        mediaId: item.anilistId,
        title: item.title,
        currentIsFavorite: Boolean(item.alFav)
      };
      if (token) {
        payload.token = token;
      }
      // Regression guard: NEVER lower AniList progress for behind items!
      if (!item.isBehind && (item.hasProgressAhead || item.hasStatusUpgrade || (!item.alStatus && item.localWatched > 0))) {
        payload.progress = item.localWatched;
        payload.status = item.targetStatus;
      }
      if (item.hasScoreDiff && item.localScore !== null) {
        payload.score = item.localScore;
      }
      if (item.hasFavDiff && !item.alFav) {
        payload.addFavorite = true;
      }
      return payload;
    }

    function _abortableAniListSleep(ms, signal) {
      return new Promise((resolve, reject) => {
        if (signal && signal.aborted) {
          const abortErr = new Error('Aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
          return;
        }
        let timer = null;
        const onAbort = () => {
          if (timer) clearTimeout(timer);
          const abortErr = new Error('Aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
        };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        timer = setTimeout(() => {
          if (signal) signal.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
      });
    }

    async function _sendSingleAniListPushWithRetry(item, token, onRetryNotice, signal = null) {
      const payload = _buildPushPayloadForDiffItem(item, token);
      for (let attempt = 0; attempt < 3; attempt++) {
        if (signal && signal.aborted) {
          const abortErr = new Error('Aborted');
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        const res = await apiFetch('/api/anilist/push-entry', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          timeoutMs: 25000,
          signal: signal || undefined
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 429 && attempt < 2) {
          const waitSec = Math.max(1.5, Math.min(10, Number(data.retryAfter || 2.5)));
          if (typeof onRetryNotice === 'function') onRetryNotice(waitSec);
          await _abortableAniListSleep(Math.round(waitSec * 1000), signal);
          continue;
        }
        if (!res.ok) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }
        return data;
      }
      throw new Error(t('anilist.rate_limit_429'));
    }

    function _patchLocalAniListSnapshotAfterPush(item, pushRes) {
      const snap = _anilistCenterState.snapshot;
      if (!snap) return;
      const mid = Number(pushRes?.mediaId || item.anilistId);
      if (!mid) return;
      const allEntries = Array.isArray(snap.allEntries) ? snap.allEntries : [];
      let existing = allEntries.find(e => Number(e.anilistId) === mid);
      const retEntry = pushRes?.entry;
      if (retEntry) {
        if (!existing) {
          existing = {
            anilistId: mid,
            title: item.title,
            englishTitle: '',
            nativeTitle: '',
            status: String(retEntry.status || item.targetStatus || 'CURRENT').toUpperCase(),
            progress: Number(retEntry.progress ?? item.localWatched ?? 0),
            episodes: item.alEpisodes || item.localTotal || 0,
            score: Number(retEntry.score ?? item.localScore ?? 0),
            cover: item.cover || '',
            localAnimeId: item.animeId,
            localTitle: item.title,
            isFavorite: Boolean(item.alFav || pushRes.favoriteAdded || item.hasFavDiff),
            updatedAt: Math.floor(Date.now() / 1000)
          };
          allEntries.unshift(existing);
        } else {
          if (retEntry.progress !== undefined && retEntry.progress !== null) existing.progress = Number(retEntry.progress);
          if (retEntry.status) existing.status = String(retEntry.status).toUpperCase() === 'REPEATING' ? 'CURRENT' : String(retEntry.status).toUpperCase();
          if (retEntry.score !== undefined && retEntry.score !== null) existing.score = Number(retEntry.score);
          existing.updatedAt = Math.floor(Date.now() / 1000);
        }
      }
      if (pushRes?.favoriteAdded || item.hasFavDiff) {
        const favIds = new Set((snap.favoriteIds || []).map(Number));
        favIds.add(mid);
        snap.favoriteIds = Array.from(favIds);
        if (existing) existing.isFavorite = true;
        const favs = Array.isArray(snap.favorites) ? snap.favorites : [];
        if (!favs.some(f => Number(f.anilistId) === mid)) {
          favs.unshift({
            anilistId: mid,
            title: existing?.title || item.title,
            episodes: existing?.episodes || item.localTotal || 0,
            cover: existing?.cover || item.cover || '',
            status: existing?.status || item.targetStatus || 'CURRENT',
            progress: existing?.progress || item.localWatched || 0,
            score: existing?.score || item.localScore || 0,
            localAnimeId: item.animeId,
            localTitle: item.title,
            isFavorite: true
          });
          snap.favorites = favs;
        }
      }
      snap.allEntries = allEntries;
      snap.counts = {
        all: allEntries.length,
        CURRENT: allEntries.filter(e => e.status === 'CURRENT').length,
        COMPLETED: allEntries.filter(e => e.status === 'COMPLETED').length,
        PLANNING: allEntries.filter(e => e.status === 'PLANNING').length,
        PAUSED: allEntries.filter(e => e.status === 'PAUSED').length,
        DROPPED: allEntries.filter(e => e.status === 'DROPPED').length,
        FAVORITES: (snap.favorites || []).length
      };
      _saveAniListCacheToLocalStorage(snap);
    }

    async function pushSingleAniListDiffItem(animeId, btnEl = null) {
      if (_anilistCenterState.isBulkTransferring) return;
      if (!_anilistCenterState.isLocalhost) {
        showFloatingToast(t('anilist.push_localhost_only'), 3400, 'lock');
        return;
      }
      const typedToken = String(document.getElementById('anilistTokenInput')?.value || '').trim();
      if (!typedToken && !(window.anilistTokenState && window.anilistTokenState.hasToken)) {
        showFloatingToast(t('anilist.push_need_token'), 3200, 'alert');
        return;
      }
      const item = [..._anilistCenterState.diffItems, ..._anilistCenterState.behindItems].find(x => x.animeId === animeId);
      if (!item) return;

      const origText = btnEl ? btnEl.textContent : '';
      if (btnEl) {
        btnEl.disabled = true;
        btnEl.textContent = t('anilist.pushing_btn');
      }
      try {
        const res = await _sendSingleAniListPushWithRetry(item, typedToken, (waitSec) => {
          if (btnEl) btnEl.textContent = t('anilist.wait_429_btn', { sec: waitSec.toFixed(0) });
        });
        _patchLocalAniListSnapshotAfterPush(item, res);
        _anilistCenterState.selectedIds.delete(item.animeId);
        computeAniListDiffs(true);
        _renderAllAniListCenterViews();
        showFloatingToast(t('anilist.pushed_single_toast', { title: item.title }), 3000, 'check');
      } catch (err) {
        showFloatingToast(t('anilist.push_err_toast', { title: item.title, error: err.message }), 4000, 'alert');
      } finally {
        if (btnEl && btnEl.isConnected) {
          btnEl.disabled = false;
          btnEl.textContent = origText || t('anilist.push_btn');
        }
      }
    }

    function renderAniListBulkTab() {
      const warnBox = document.getElementById('anilistBulkTokenWarning');
      const warnTxt = document.getElementById('anilistBulkTokenWarningText');
      const startBtn = document.getElementById('anilistBulkStartBtn');
      const listBox = document.getElementById('anilistBulkQueueList');
      const typedToken = String(document.getElementById('anilistTokenInput')?.value || '').trim();
      const hasToken = Boolean(typedToken) || Boolean(window.anilistTokenState && window.anilistTokenState.hasToken);

      const selectedQueue = [..._anilistCenterState.diffItems, ..._anilistCenterState.behindItems]
        .filter(it => _anilistCenterState.selectedIds.has(it.animeId));

      _updateAniListDiffBadges();

      let blockReason = '';
      if (!_anilistCenterState.isLocalhost) {
        blockReason = t('anilist.bulk_localhost_block');
      } else if (!hasToken) {
        blockReason = t('anilist.bulk_token_block');
      }

      if (warnBox) {
        warnBox.classList.toggle('hidden', !blockReason);
        if (warnTxt && blockReason) warnTxt.textContent = blockReason;
      }
      if (startBtn) {
        const dis = Boolean(blockReason) || selectedQueue.length === 0 || _anilistCenterState.isBulkTransferring;
        startBtn.disabled = dis;
        startBtn.classList.toggle('opacity-50', dis);
        startBtn.classList.toggle('cursor-not-allowed', dis);
        let cancelBtn = document.getElementById('anilistBulkCancelBtn');
        if (!cancelBtn && startBtn.parentElement && typeof document.createElement === 'function') {
          cancelBtn = document.createElement('button');
          cancelBtn.id = 'anilistBulkCancelBtn';
          cancelBtn.type = 'button';
          cancelBtn.className = 'hidden min-h-[34px] px-3 py-1.5 rounded-lg bg-rose-950/60 hover:bg-rose-900/70 border border-rose-800/60 text-rose-200 text-xs font-semibold transition whitespace-nowrap';
          cancelBtn.onclick = () => cancelBulkAniListTransfer();
          startBtn.parentElement.appendChild(cancelBtn);
        }
        if (cancelBtn) {
          cancelBtn.textContent = t('anilist.bulk_cancel_btn');
          cancelBtn.classList.toggle('hidden', !_anilistCenterState.isBulkTransferring);
          cancelBtn.disabled = Boolean(_anilistCenterState.bulkCancelRequested);
        }
      }

      if (!listBox) return;
      if (_anilistCenterState.bulkLog.length > 0) {
        listBox.innerHTML = _anilistCenterState.bulkLog.map(entry => {
          const badgeCls = entry.state === 'ok'
            ? 'text-emerald-300 bg-emerald-950/50 border-emerald-800/60'
            : (entry.state === 'error'
                ? 'text-rose-300 bg-rose-950/50 border-rose-800/60'
                : (entry.state === 'cancelled'
                    ? 'text-zinc-300 bg-zinc-900 border-zinc-700'
                    : 'text-amber-300 bg-amber-950/50 border-amber-800/60'));
          const badgeTxt = entry.state === 'ok'
            ? t('anilist.status_ok')
            : (entry.state === 'error'
                ? (entry.stateLabel || t('anilist.status_error'))
                : (entry.state === 'cancelled' ? (entry.stateLabel || t('anilist.status_cancelled')) : (entry.stateLabel || t('anilist.status_pending'))));
          return `
            <div class="rounded-xl bg-zinc-900/75 border border-zinc-800 px-3 py-2 flex items-center justify-between gap-2">
              <div class="min-w-0">
                <div class="text-xs font-semibold text-white truncate">${escapeHtmlStr(entry.title)}</div>
                <div class="text-[10px] text-zinc-400 truncate">${escapeHtmlStr(entry.detail || '')}</div>
              </div>
              <span class="px-2 py-0.5 rounded-md border text-[10px] font-mono shrink-0 ${badgeCls}">${escapeHtmlStr(badgeTxt)}</span>
            </div>
          `;
        }).join('');
        return;
      }

      if (selectedQueue.length === 0) {
        listBox.innerHTML = `<div class="py-10 text-center text-zinc-500 border border-dashed border-zinc-800 rounded-xl">${escapeHtmlStr(t('anilist.bulk_empty_queue'))}</div>`;
        return;
      }

      listBox.innerHTML = selectedQueue.map((it, idx) => `
        <div class="rounded-xl bg-zinc-900/75 border border-zinc-800 px-3 py-2 flex items-center justify-between gap-2">
          <div class="min-w-0">
            <div class="text-xs font-semibold text-white truncate">${idx + 1}. ${escapeHtmlStr(it.title)}</div>
            <div class="text-[10px] text-zinc-400 truncate">${escapeHtmlStr(it.reasons.join(' • '))}</div>
          </div>
          <button type="button" data-anime-id="${escapeHtmlStr(it.animeId)}" onclick="toggleAniListDiffSelection(this.dataset.animeId, false)" class="text-[10px] text-zinc-500 hover:text-rose-300 px-2 py-1 rounded">${escapeHtmlStr(t('anilist.remove_btn'))}</button>
        </div>
      `).join('');
    }

    function cancelBulkAniListTransfer() {
      if (!_anilistCenterState.isBulkTransferring) return;
      _anilistCenterState.bulkCancelRequested = true;
      if (_anilistCenterState.bulkAbortController) {
        try { _anilistCenterState.bulkAbortController.abort(); } catch (_) {}
      }
      renderAniListBulkTab();
    }

    async function startBulkAniListTransfer() {
      if (_anilistCenterState.isBulkTransferring) return;
      if (!_anilistCenterState.isLocalhost) {
        showFloatingToast(t('anilist.push_localhost_only'), 3600, 'lock');
        return;
      }
      const typedToken = String(document.getElementById('anilistTokenInput')?.value || '').trim();
      if (!typedToken && !(window.anilistTokenState && window.anilistTokenState.hasToken)) {
        switchAniListModalTab('bulk');
        showFloatingToast(t('anilist.bulk_need_token_toast'), 3400, 'alert');
        return;
      }
      const queue = [..._anilistCenterState.diffItems, ..._anilistCenterState.behindItems]
        .filter(it => _anilistCenterState.selectedIds.has(it.animeId));
      if (queue.length === 0) {
        showFloatingToast(t('anilist.bulk_no_selected_toast'), 2800, 'alert');
        return;
      }

      switchAniListModalTab('bulk');
      const abortCtrl = typeof AbortController === 'function' ? new AbortController() : null;
      _anilistCenterState.isBulkTransferring = true;
      _anilistCenterState.bulkCancelRequested = false;
      _anilistCenterState.bulkAbortController = abortCtrl;
      _anilistCenterState.bulkLog = queue.map(it => ({
        animeId: it.animeId,
        title: it.title,
        detail: it.reasons.join(' • '),
        state: 'pending',
        stateLabel: t('anilist.status_queued')
      }));

      const progBox = document.getElementById('anilistBulkProgressBox');
      const progLbl = document.getElementById('anilistBulkProgressLabel');
      const progPct = document.getElementById('anilistBulkProgressPct');
      const progBar = document.getElementById('anilistBulkProgressBar');
      const sumBanner = document.getElementById('anilistBulkSummaryBanner');
      if (progBox) progBox.classList.remove('hidden');
      if (sumBanner) sumBanner.classList.add('hidden');
      renderAniListBulkTab();

      let okCount = 0;
      let errCount = 0;
      let wasCancelled = false;
      const total = queue.length;

      try {
        for (let i = 0; i < total; i++) {
          if (_anilistCenterState.bulkCancelRequested) {
            wasCancelled = true;
            break;
          }
          const item = queue[i];
          const logRow = _anilistCenterState.bulkLog[i];
          logRow.state = 'working';
          logRow.stateLabel = t('anilist.pushing_btn');
          if (progLbl) progLbl.textContent = t('anilist.bulk_progress_item', { idx: i + 1, total, title: item.title });
          const pctBefore = Math.round((i / total) * 100);
          if (progPct) progPct.textContent = `${pctBefore}%`;
          if (progBar) progBar.style.width = `${pctBefore}%`;
          renderAniListBulkTab();

          try {
            const res = await _sendSingleAniListPushWithRetry(item, typedToken, (waitSec) => {
              logRow.stateLabel = t('anilist.status_wait_429', { sec: waitSec.toFixed(1) });
              if (progLbl) progLbl.textContent = t('anilist.bulk_progress_429', { idx: i + 1, total, sec: waitSec.toFixed(1) });
              renderAniListBulkTab();
            }, abortCtrl ? abortCtrl.signal : null);
            _patchLocalAniListSnapshotAfterPush(item, res);
            _anilistCenterState.selectedIds.delete(item.animeId);
            logRow.state = 'ok';
            logRow.stateLabel = t('anilist.status_ok');
            okCount++;
          } catch (err) {
            if ((err && err.name === 'AbortError') || _anilistCenterState.bulkCancelRequested) {
              wasCancelled = true;
              logRow.state = 'cancelled';
              logRow.stateLabel = t('anilist.status_cancelled');
              break;
            }
            logRow.state = 'error';
            logRow.stateLabel = t('anilist.status_error');
            logRow.detail = (err && err.message) ? err.message : t('anilist.push_err_short');
            errCount++;
          }

          const pctAfter = Math.round(((i + 1) / total) * 100);
          if (progPct) progPct.textContent = `${pctAfter}%`;
          if (progBar) progBar.style.width = `${pctAfter}%`;
          renderAniListBulkTab();

          // Respect AniList rate limit (~700ms between requests)
          if (i < total - 1) {
            try {
              await _abortableAniListSleep(700, abortCtrl ? abortCtrl.signal : null);
            } catch (sleepErr) {
              if ((sleepErr && sleepErr.name === 'AbortError') || _anilistCenterState.bulkCancelRequested) {
                wasCancelled = true;
                break;
              }
            }
          }
        }
        if (wasCancelled) {
          _anilistCenterState.bulkLog.forEach(row => {
            if (row.state === 'pending' || row.state === 'working') {
              row.state = 'cancelled';
              row.stateLabel = t('anilist.status_cancelled');
            }
          });
        }
      } finally {
        _anilistCenterState.isBulkTransferring = false;
        _anilistCenterState.bulkCancelRequested = false;
        _anilistCenterState.bulkAbortController = null;
        if (progLbl) {
          progLbl.textContent = wasCancelled
            ? t('anilist.bulk_cancelled', { ok: okCount, total })
            : t('anilist.bulk_done_label', { ok: okCount, total });
        }
        if (sumBanner) {
          sumBanner.classList.remove('hidden', 'bg-emerald-950/40', 'border-emerald-800/50', 'text-emerald-200', 'bg-amber-950/40', 'border-amber-800/50', 'text-amber-200');
          if (wasCancelled) {
            sumBanner.classList.add('bg-amber-950/40', 'border-amber-800/50', 'text-amber-200');
            sumBanner.textContent = t('anilist.bulk_cancelled', { ok: okCount, total });
          } else if (errCount === 0) {
            sumBanner.classList.add('bg-emerald-950/40', 'border-emerald-800/50', 'text-emerald-200');
            sumBanner.textContent = t('anilist.bulk_done_all_ok', { ok: okCount });
          } else {
            sumBanner.classList.add('bg-amber-950/40', 'border-amber-800/50', 'text-amber-200');
            sumBanner.textContent = t('anilist.bulk_done_partial', { ok: okCount, err: errCount });
          }
        }

        computeAniListDiffs(true);
        renderAniListProfileCard();
        renderAniListAccountLists();
        renderAniListDiffTab();
        renderAniListBulkTab();
        if (wasCancelled) {
          showFloatingToast(t('anilist.bulk_cancelled', { ok: okCount, total }), 3600, 'alert');
        } else {
          showFloatingToast(t('anilist.bulk_done_toast', { ok: okCount, total }), 3600, okCount > 0 ? 'check' : 'alert');
        }
      }
    }


    function openAniListSearch(title) {
      const q = String(title || '').trim();
      const url = 'https://anilist.co/search/anime' + (q ? ('?search=' + encodeURIComponent(q)) : '');
      window.open(url, '_blank', 'noopener,noreferrer');
    }
