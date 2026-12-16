    /* =========================================================================
     * CATALOG RENDERING & SEARCH
     * ========================================================================= */
    /* Central Watch & Completion Calculation Helper */
    function getAnimeWatchStats(animeId, totalEpisodesFallback) {
      const animeHist = watchHistory?.animes?.[animeId];
      let watchedCount = 0;
      if (animeHist && animeHist.episodes) {
        watchedCount = Object.values(animeHist.episodes).filter(ep => ep && ep.completed).length;
      }
      const total = (totalEpisodesFallback !== undefined && totalEpisodesFallback !== null)
        ? totalEpisodesFallback
        : ((animeHist && animeHist.totalEpisodes !== undefined && animeHist.totalEpisodes !== null) ? animeHist.totalEpisodes : 24);
      const isCompleted = total > 0 && watchedCount >= total;
      const isStarted = watchedCount > 0;
      const percent = total > 0 ? Math.min(100, Math.round((watchedCount / total) * 100)) : 0;
      return { watchedCount, total, isCompleted, isStarted, percent };
    }

    function isAnimeFullyCompleted(animeId) {
      const anime = libraryCatalog.find(a => a.id === animeId);
      const stats = getAnimeWatchStats(animeId, anime?.totalEpisodes);
      return stats.isCompleted;
    }

    function setStatusFilter(status, btn) {
      activeStatusFilter = status;
      document.querySelectorAll('.status-tab').forEach(b => {
        b.className = 'status-tab min-h-[34px] py-1.5 text-xs font-medium text-zinc-400 hover:text-white transition flex items-center gap-1.5 whitespace-nowrap';
        const badge = b.querySelector('span[id^="badgeCount"]');
        if (badge) badge.className = 'text-[10px] px-1.5 py-0.5 bg-white/5 text-zinc-400 rounded font-medium';
      });
      const targetBtn = btn || (
        status === 'all' ? document.getElementById('statusTabAll') :
        (status === 'active' || status === 'watching') ? document.getElementById('statusTabActive') :
        status === 'watchlist' ? document.getElementById('watchlistTabBtn') :
        document.getElementById('statusTabCompleted')
      );
      if (targetBtn) {
        targetBtn.className = 'status-tab min-h-[34px] py-1.5 text-xs font-bold bg-accent text-white transition flex items-center gap-1.5 whitespace-nowrap';
        const badge = targetBtn.querySelector('span[id^="badgeCount"]');
        if (badge) badge.className = 'text-[10px] px-1.5 py-0.5 bg-white/10 rounded font-medium';
      }
      const wlSec = document.getElementById('watchlistSection');
      const grid = document.getElementById('animeGrid');
      const shelf = document.getElementById('completedShelfSection');
      const genreWrap = document.getElementById('genreFilterWrap');
      if (status === 'watchlist') {
        if (wlSec) wlSec.classList.remove('hidden');
        if (grid) grid.classList.add('hidden');
        if (shelf) shelf.classList.add('hidden');
        if (genreWrap) genreWrap.classList.add('hidden');
        if (typeof renderWatchlistSection === 'function') renderWatchlistSection();
        updateStatusTabCounts();
        return;
      }
      if (wlSec) wlSec.classList.add('hidden');
      if (grid) grid.classList.remove('hidden');
      if (shelf) shelf.classList.remove('hidden');
      if (genreWrap) genreWrap.classList.remove('hidden');
      renderCatalog({ skipCompletedShelf: true });
    }

    function toggleCompletedShelf() {
      isCompletedShelfCollapsed = !isCompletedShelfCollapsed;
      const body = document.getElementById('completedShelfBody');
      const icon = document.getElementById('completedShelfToggleIcon');
      const text = document.getElementById('completedShelfToggleText');
      if (!body) return;
      if (isCompletedShelfCollapsed) {
        body.classList.add('hidden');
        if (icon) icon.textContent = '▼';
        if (text) text.textContent = t('completed.expand');
      } else {
        body.classList.remove('hidden');
        if (icon) icon.textContent = '▲';
        if (text) text.textContent = t('completed.collapse');
      }
    }

    function scrollToCompletedShelf() {
      if (activeStatusFilter === 'watchlist') {
        setStatusFilter('all', document.getElementById('statusTabAll'));
      }
      const shelf = document.getElementById('completedShelfSection');
      if (shelf) {
        if (isCompletedShelfCollapsed) toggleCompletedShelf();
        shelf.scrollIntoView({ behavior: 'smooth' });
      }
    }

    function updateStatusTabCounts(statsCache = null) {
      const totalCount = libraryCatalog.length;
      let completedCount = 0;
      let activeCount = 0;
      let totalEpsEstimate = 0;

      libraryCatalog.forEach(anime => {
        totalEpsEstimate += Number(anime.totalEpisodes || (Array.isArray(anime.episodes) ? anime.episodes.length : 0) || 0);
        let stats = statsCache ? statsCache.get(anime.id) : null;
        if (!stats) {
          stats = getAnimeWatchStats(anime.id, anime.totalEpisodes);
          if (statsCache) statsCache.set(anime.id, stats);
        }
        if (stats.isCompleted) {
          completedCount++;
        } else {
          activeCount++;
        }
      });

      const bAll = document.getElementById('badgeCountAll');
      const bActive = document.getElementById('badgeCountActive');
      const bComp = document.getElementById('badgeCountCompleted');
      const qComp = document.getElementById('quickCompletedCount');
      const shelfBadge = document.getElementById('completedShelfBadge');
      const sAnimeEl = document.getElementById('statsAnimeCount');
      const sEpEl = document.getElementById('statsEpisodeCount');

      if (bAll) bAll.textContent = totalCount;
      if (bActive) bActive.textContent = activeCount;
      if (bComp) bComp.textContent = completedCount;
      if (typeof updateWatchlistBadgeCount === 'function') updateWatchlistBadgeCount();
      if (qComp) qComp.textContent = '(' + completedCount + ')';
      if (shelfBadge) shelfBadge.textContent = t('catalog.series_count', { count: completedCount });
      const srvAnimeCnt = sAnimeEl && sAnimeEl.dataset.serverCount ? Number(sAnimeEl.dataset.serverCount) : totalCount;
      const srvEpCnt = sEpEl && sEpEl.dataset.serverCount ? Number(sEpEl.dataset.serverCount) : totalEpsEstimate;
      if (sAnimeEl) sAnimeEl.textContent = t('catalog.series_count', { count: srvAnimeCnt });
      if (sEpEl) sEpEl.textContent = t('catalog.episode_count', { count: srvEpCnt });
    }

    function _ensureCardArcsSymbol() {
      if (typeof document === 'undefined') return;
      if (document.getElementById('alcheireCardArcsSymbol')) return;
      const host = document.body || document.documentElement;
      if (!host) return;
      const ns = 'http://www.w3.org/2000/svg';
      const wrapper = document.createElementNS(ns, 'svg');
      wrapper.setAttribute('aria-hidden', 'true');
      wrapper.style.position = 'absolute';
      wrapper.style.width = '0';
      wrapper.style.height = '0';
      wrapper.style.overflow = 'hidden';
      wrapper.innerHTML = '<defs><symbol id="alcheireCardArcsSymbol" viewBox="0 0 200 300" preserveAspectRatio="none">' +
        '<path pathLength="100" class="arc-halo" d="M 2 54 L 13 42 L 18 47 L 31 28 L 41 33 L 58 14 L 74 4" />' +
        '<path pathLength="100" class="arc-mid" d="M 2 54 L 13 42 L 18 47 L 31 28 L 41 33 L 58 14 L 74 4" />' +
        '<path pathLength="100" class="arc-core" d="M 2 54 L 13 42 L 18 47 L 31 28 L 41 33 L 58 14 L 74 4" />' +
        '<path pathLength="100" class="arc-branch arc-branch-mid" d="M 31 28 L 24 14 L 32 4 M 41 33 L 54 38 L 67 27" />' +
        '<path pathLength="100" class="arc-branch arc-branch-core" d="M 31 28 L 24 14 L 32 4 M 41 33 L 54 38 L 67 27" />' +
        '<path pathLength="100" class="arc-halo" d="M 198 242 L 186 254 L 181 249 L 166 269 L 156 264 L 138 286 L 122 296" />' +
        '<path pathLength="100" class="arc-mid" d="M 198 242 L 186 254 L 181 249 L 166 269 L 156 264 L 138 286 L 122 296" />' +
        '<path pathLength="100" class="arc-core" d="M 198 242 L 186 254 L 181 249 L 166 269 L 156 264 L 138 286 L 122 296" />' +
        '<path pathLength="100" class="arc-branch arc-branch-mid" d="M 166 269 L 173 284 L 164 295 M 156 264 L 142 259 L 130 271" />' +
        '<path pathLength="100" class="arc-branch arc-branch-core" d="M 166 269 L 173 284 L 164 295 M 156 264 L 142 259 L 130 271" />' +
        '</symbol></defs>';
      host.appendChild(wrapper);
    }

    /**
     * Build a shared catalog card element used across both the main catalog
     * grid and the completed series shelf for consistent styling.
     */
    function createCatalogCardElement(anime, stats) {
      _ensureCardArcsSymbol();
      const card = document.createElement('div');
      card.className = 'ash-card anime-card cursor-pointer flex flex-col group';
      card.onclick = () => openSeriesDetail(anime.id);

      const posterSrc = sanitizeHttpOrLocalUrl(anime.coverImage || ('/api/posters/' + anime.id + '.jpg'), '/api/posters/' + anime.id + '.svg');
      const fallbackSvg = sanitizeHttpOrLocalUrl('/api/posters/' + anime.id + '.svg');

      let completionBadge = '';
      if (stats.isCompleted) {
        completionBadge = `<span class="px-1.5 py-0.5 rounded bg-black/70 backdrop-blur-sm text-accent font-semibold text-[10px]">${escapeHtmlStr(t('catalog.badge_completed'))}</span>`;
      } else if (stats.watchedCount > 0) {
        completionBadge = `<span class="px-1.5 py-0.5 rounded bg-zinc-900/90 text-accent font-mono text-[10px] border border-accent-subtle bg-accent-subtle">${escapeHtmlStr(t('catalog.badge_watched_ratio', { watched: stats.watchedCount, total: stats.total || '?' }))}</span>`;
      } else if (stats.total > 0) {
        completionBadge = `<span class="px-1.5 py-0.5 rounded bg-black/65 backdrop-blur-sm text-zinc-200 text-[10px] font-medium">${escapeHtmlStr(t('catalog.episode_count', { count: stats.total }))}</span>`;
      }

      const progressBarHtml = (stats.watchedCount > 0 || stats.isCompleted) ? `
        <div class="absolute bottom-0 inset-x-0 h-[3px] bg-black/50">
          <div class="h-full bg-accent transition-all duration-300" style="width: ${stats.isCompleted ? 100 : stats.percent}%;"></div>
        </div>
      ` : '';

      let archiveActionHtml = '';
      if (anime.filesPurged) {
        archiveActionHtml = `<span class="text-[9px] px-1.5 py-0.5 rounded bg-black/70 backdrop-blur-sm text-zinc-300 whitespace-nowrap shrink-0">${escapeHtmlStr(t('catalog.badge_archived'))}</span>`;
      } else if (stats.isCompleted && isLocalHostClient()) {
        archiveActionHtml = `<button data-anime-id="${escapeHtmlStr(anime.id)}" onclick="event.stopPropagation(); purgeAnimeFiles(this.dataset.animeId)" class="text-[10px] px-2 py-0.5 rounded bg-black/75 hover:bg-rose-950/90 text-zinc-200 hover:text-rose-200 backdrop-blur-sm md:opacity-0 md:group-hover:opacity-100 md:focus:opacity-100 transition whitespace-nowrap shrink-0" title="${escapeHtmlStr(t('catalog.purge_card_title'))}">${renderIcon('trash', 'w-3 h-3')} ${escapeHtmlStr(t('catalog.purge_card_btn'))}</button>`;
      }
      const quickPlayBtnHtml = !anime.filesPurged
        ? `<button type="button" data-anime-id="${escapeHtmlStr(anime.id)}" onclick="event.stopPropagation(); quickPlayCatalogAnime(this.dataset.animeId)" class="ash-card-quickplay md:opacity-0 md:group-hover:opacity-100 md:focus:opacity-100 shrink-0" title="${escapeHtmlStr(t('catalog.quickplay_title'))}" aria-label="${escapeHtmlStr(t('catalog.quickplay_aria'))}"><svg class="w-3 h-3 ml-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg></button>`
        : '';

      const isFav = Array.isArray(userExtras?.favorites) && userExtras.favorites.includes(anime.id);
      const personalRating = userExtras?.ratings?.[anime.id];
      const topLeftTagHtml = (isFav || personalRating) ? `
        <div class="absolute top-2 left-2 flex items-center gap-1 pointer-events-none">
          ${isFav ? '<span class="px-1.5 py-0.5 rounded bg-black/65 backdrop-blur-sm text-rose-400 text-[10px] leading-none">♥</span>' : ''}
          ${personalRating ? `<span class="px-1.5 py-0.5 rounded bg-black/65 backdrop-blur-sm text-accent-light text-[10px] font-semibold leading-none">${escapeHtmlStr(personalRating)}</span>` : ''}
        </div>
      ` : '';

      const metaParts = [];
      if (anime.year) metaParts.push(escapeHtmlStr(anime.year));
      if (anime.studio && String(anime.studio).trim().toLowerCase() !== 'alcheire') {
        metaParts.push(escapeHtmlStr(anime.studio));
      } else if (stats.total > 0) {
        metaParts.push(escapeHtmlStr(t('catalog.episode_count', { count: stats.total })));
      }
      const cleanMeta = metaParts.join(' • ');

      card.innerHTML = `
        <div class="ash-card-poster aspect-[2/3] relative rounded-xl overflow-hidden">
          <img src="${escapeHtmlStr(posterSrc)}" data-fallback-src="${escapeHtmlStr(fallbackSvg)}" alt="${escapeHtmlStr(anime.title)}" loading="lazy" decoding="async" class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]" onerror="if(!this.dataset.fb&&this.dataset.fallbackSrc){this.dataset.fb='1';this.src=this.dataset.fallbackSrc;}else{this.onerror=null;this.style.visibility='hidden';}">
          <svg class="alcheire-card-arcs" viewBox="0 0 200 300" preserveAspectRatio="none" aria-hidden="true"><use href="#alcheireCardArcsSymbol"></use></svg>
          ${topLeftTagHtml}
          <div class="absolute top-2 right-2">
            <span class="text-[10px] font-semibold text-amber-300 bg-black/65 backdrop-blur-sm px-1.5 py-0.5 rounded">★ ${escapeHtmlStr(anime.rating || '8.0')}</span>
          </div>
          <div class="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/30 to-transparent pt-8 pb-2.5 px-2.5 flex items-end justify-between gap-1.5">
            <div class="min-w-0 truncate">${completionBadge}</div>
            <div class="flex items-center gap-1 shrink-0">${archiveActionHtml}${quickPlayBtnHtml}</div>
          </div>
          ${progressBarHtml}
        </div>
        <div class="pt-2.5 px-0.5 space-y-0.5">
          <h4 class="text-xs font-semibold text-zinc-100 group-hover:text-white line-clamp-1" title="${escapeHtmlStr(anime.title)}">${escapeHtmlStr(anime.title)}</h4>
          ${cleanMeta ? `<p class="text-[11px] text-zinc-500 line-clamp-1">${cleanMeta}</p>` : ''}
        </div>
      `;
      return card;
    }

    function renderCompletedShelf(statsCache = null) {
      const shelfGrid = document.getElementById('completedAnimeGrid');
      const emptyState = document.getElementById('completedShelfEmpty');
      if (!shelfGrid || !emptyState) return;

      const getSt = (anime) => {
        let st = statsCache ? statsCache.get(anime.id) : null;
        if (!st) {
          st = getAnimeWatchStats(anime.id, anime.totalEpisodes);
          if (statsCache) statsCache.set(anime.id, st);
        }
        return st;
      };

      const completedAnimes = libraryCatalog.filter(anime => getSt(anime).isCompleted);

      if (completedAnimes.length === 0) {
        shelfGrid.innerHTML = '';
        shelfGrid.classList.add('hidden');
        emptyState.classList.remove('hidden');
        return;
      }

      shelfGrid.classList.remove('hidden');
      emptyState.classList.add('hidden');
      const frag = document.createDocumentFragment();
      completedAnimes.forEach(anime => {
        frag.appendChild(createCatalogCardElement(anime, getSt(anime)));
      });
      shelfGrid.innerHTML = '';
      shelfGrid.appendChild(frag);
    }

    /* =========================================================================
     * CATALOG RENDERING & SEARCH
     * ========================================================================= */
    let _catalogSearchDebounceTimer = null;

    function renderCatalog(opts = {}) {
      const grid = document.getElementById('animeGrid');
      if (!grid) return;
      if (isInitialLibrarySyncPending) {
        grid.innerHTML = `<div class="col-span-full py-12 text-center text-zinc-500 text-xs">${escapeHtmlStr(t('catalog.loading'))}</div>`;
        return;
      }
      refreshCollectionSelects();

      const colItems = (activeCollectionFilter !== 'all' && userExtras?.collections?.[activeCollectionFilter])
        ? new Set(userExtras.collections[activeCollectionFilter])
        : null;
      const statsCache = new Map();
      const getCachedStats = (anime) => {
        if (!anime || !anime.id) return getAnimeWatchStats('', 0);
        let st = statsCache.get(anime.id);
        if (!st) {
          st = getAnimeWatchStats(anime.id, anime.totalEpisodes);
          statsCache.set(anime.id, st);
        }
        return st;
      };

      const isAllGenres = !activeGenreFilter || activeGenreFilter === 'all' || activeGenreFilter === 'Tümü';
      const q = String(searchQuery || '').toLowerCase().trim();

      const filtered = libraryCatalog.filter(anime => {
        const matchesGenre = isAllGenres || (Array.isArray(anime.genres) && anime.genres.includes(activeGenreFilter));
        const matchesSearch = !q || (
          (anime.title || '').toLowerCase().includes(q) ||
          String(getLocalizedSynopsis(anime) || '').toLowerCase().includes(q) ||
          (anime.studio && String(anime.studio).toLowerCase().includes(q)) ||
          (Array.isArray(anime.genres) && anime.genres.some(g => String(g || '').toLowerCase().includes(q)))
        );
        const stats = getCachedStats(anime);
        const matchesStatus = (
          activeStatusFilter === 'all' ||
          ((activeStatusFilter === 'active' || activeStatusFilter === 'watching') && !stats.isCompleted) ||
          (activeStatusFilter === 'completed' && stats.isCompleted)
        );
        const matchesFav = !onlyFavoritesFilter || (Array.isArray(userExtras?.favorites) && userExtras.favorites.includes(anime.id));
        const matchesCol = !colItems || colItems.has(anime.id);
        return matchesGenre && matchesSearch && matchesStatus && matchesFav && matchesCol;
      });

      if (activeCatalogSort !== 'default') {
        filtered.sort((a, b) => {
          if (activeCatalogSort === 'az') {
            const loc = (typeof getCurrentLanguage === 'function' && getCurrentLanguage() === 'de') ? 'de-DE' : ((typeof getCurrentLanguage === 'function' && getCurrentLanguage() === 'en') ? 'en-US' : 'tr-TR');
            return (a.title || '').localeCompare((b.title || ''), loc);
          }
          if (activeCatalogSort === 'year') {
            return (Number(b.year) || 0) - (Number(a.year) || 0);
          }
          if (activeCatalogSort === 'rating') {
            return (Number(b.rating) || 0) - (Number(a.rating) || 0);
          }
          if (activeCatalogSort === 'personal_rating') {
            const pa = Number(userExtras?.ratings?.[a.id] || 0);
            const pb = Number(userExtras?.ratings?.[b.id] || 0);
            return pb - pa || ((Number(b.rating) || 0) - (Number(a.rating) || 0));
          }
          if (activeCatalogSort === 'last_watched') {
            const ta = Number(watchHistory?.animes?.[a.id]?.lastWatchedAt || 0);
            const tb = Number(watchHistory?.animes?.[b.id]?.lastWatchedAt || 0);
            return tb - ta;
          }
          return 0;
        });
      }

      if (filtered.length === 0) {
        const emptyTxt = escapeHtmlStr(t('catalog.empty'));
        grid.innerHTML = `<div class="col-span-full py-12 text-center text-zinc-500 text-xs">${emptyTxt}</div>`;
      } else {
        const frag = document.createDocumentFragment();
        filtered.forEach(anime => {
          const stats = getCachedStats(anime);
          frag.appendChild(createCatalogCardElement(anime, stats));
        });
        grid.innerHTML = '';
        grid.appendChild(frag);
      }

      updateStatusTabCounts(statsCache);
      if (!opts || !opts.skipCompletedShelf) {
        renderCompletedShelf(statsCache);
      }
    }

    function setGenreFilter(genre, btn) {
      const normalized = String(genre || '').trim();
      activeGenreFilter = (!normalized || normalized === 'all' || normalized === '\u0054\u00fc\u006d\u00fc') ? 'all' : normalized;
      document.querySelectorAll('.genre-chip').forEach(b => {
        b.className = 'genre-chip ash-cinema-chip min-h-[30px] shrink-0 whitespace-nowrap px-3 py-1 text-xs font-medium transition';
      });
      if (btn) {
        btn.className = 'genre-chip ash-cinema-chip min-h-[30px] shrink-0 whitespace-nowrap px-3 py-1 text-xs font-semibold bg-accent transition';
      }
      renderCatalog({ skipCompletedShelf: true });
    }

    function handleSearch(val, immediate = false) {
      searchQuery = String(val ?? '');
      if (_catalogSearchDebounceTimer) {
        clearTimeout(_catalogSearchDebounceTimer);
        _catalogSearchDebounceTimer = null;
      }
      if (immediate || !searchQuery.trim()) {
        renderCatalog({ skipCompletedShelf: true });
        return;
      }
      _catalogSearchDebounceTimer = setTimeout(() => {
        _catalogSearchDebounceTimer = null;
        renderCatalog({ skipCompletedShelf: true });
      }, 180);
    }

    function scrollToCatalog() {
      navigateTo('home');
      const el = document.getElementById('catalogSection');
      if (el) el.scrollIntoView({ behavior: 'smooth' });
    }

    /* =========================================================================
     * HERO BANNER: CONTINUE WATCHING LOGIC
     * ========================================================================= */
    function updateContinueWatchingHero() {
      const heroEl = document.getElementById('continueWatchingHero');
      if (!heroEl) return;

      const lastWatched = watchHistory?.lastWatched;
      const hasExplicitLastWatched = Boolean(lastWatched && lastWatched.animeId);
      if (!hasExplicitLastWatched && isInitialUserStateSyncPending) return;
      if (isInitialLibrarySyncPending) return;

      const matchedAnime = hasExplicitLastWatched ? libraryCatalog.find(a => a.id === lastWatched.animeId) : null;
      const anime = matchedAnime || libraryCatalog[0];
      if (!anime) {
        heroEl.classList.add('hidden');
        return;
      }
      if (!userSettings?.ui || userSettings.ui.showHeroBanner !== false) {
        heroEl.classList.remove('hidden');
      }
      const animeId = anime.id;
      const defaultEpId = animeId + '-s01e01';
      const epId = (lastWatched?.animeId === animeId && lastWatched?.episodeId)
        ? lastWatched.episodeId
        : (watchHistory?.animes?.[animeId]?.lastEpisodeId || defaultEpId);

      const epNumMatch = String(epId || '').match(/e(\d+)/i);
      const fallbackEpNum = epNumMatch ? parseInt(epNumMatch[1], 10) : 1;
      const fallbackEpData = { episodeNumber: fallbackEpNum, currentTime: 0.0, duration: 1420.0, watchedPercent: 0.0 };
      const epData = watchHistory?.animes?.[animeId]?.episodes?.[epId] || fallbackEpData;

      const heroImgEl = document.getElementById('heroCoverImg');
      const heroBgEl = document.getElementById('heroBackdropImg');
      const fbSvg = '/api/posters/' + anime.id + '.svg';
      const resolvedHeroCover = sanitizeHttpOrLocalUrl(anime.coverImage || ('/api/posters/' + anime.id + '.jpg'), fbSvg);
      if (heroImgEl) {
        heroImgEl.onerror = () => {
          heroImgEl.onerror = null;
          heroImgEl.src = fbSvg;
        };
        heroImgEl.src = resolvedHeroCover;
        heroImgEl.alt = (anime.title || 'Anime') + ' Poster';
        heroImgEl.classList.remove('opacity-0');
      }
      if (heroBgEl) {
        heroBgEl.onerror = () => {
          heroBgEl.onerror = null;
          heroBgEl.src = fbSvg;
        };
        heroBgEl.src = resolvedHeroCover;
        heroBgEl.classList.remove('opacity-0');
      }
      const seasonBadge = document.getElementById('heroSeasonBadge');
      if (seasonBadge) {
        const sMatch = String(epId || '').match(/s(\d+)e/i);
        const sNum = sMatch ? parseInt(sMatch[1], 10) : 1;
        seasonBadge.textContent = t('catalog.season_label', { num: sNum });
        seasonBadge.classList.remove('hidden');
      }
      document.getElementById('heroTitle').textContent = anime.title;
      document.getElementById('heroStudioTag').textContent = (anime.studio && String(anime.studio).trim().toLowerCase() !== 'alcheire')
        ? (anime.studio + (anime.year ? ' • ' + anime.year : ''))
        : (anime.year || '');
      const epNum = epData.episodeNumber ?? fallbackEpNum;
      const curTime = epData.currentTime ?? 0;
      const durTime = epData.duration || 1420;
      const epLabel = t('catalog.episode_prefix', { num: epNum });
      document.getElementById('heroSubtitle').textContent = epLabel + ' • ' + formatTime(curTime) + ' / ' + formatTime(durTime);
      document.getElementById('heroSynopsis').textContent = getLocalizedSynopsis(anime);

      const rawPct = (epData.watchedPercent !== undefined && epData.watchedPercent !== null) ? epData.watchedPercent : 0;
      const pct = Math.min(100, Math.max(0, rawPct));
      document.getElementById('heroPercentLabel').textContent = pct.toFixed(1) + '%';
      document.getElementById('heroTimestampLabel').textContent = formatTime(curTime) + ' / ' + formatTime(durTime);
      document.getElementById('heroProgressBar').style.width = pct + '%';
      const detailBtn = document.getElementById('heroDetailBtn');
      if (detailBtn) {
        const totEps = (anime.totalEpisodes !== undefined && anime.totalEpisodes !== null) ? Number(anime.totalEpisodes) : 24;
        const detBtnTxt = document.getElementById('heroDetailBtnText');
        const allEpsLabel = t('hero.all_episodes_count', { count: totEps });
        if (detBtnTxt) detBtnTxt.textContent = allEpsLabel;
        else detailBtn.innerHTML = `${renderIcon('clipboard', 'w-3.5 h-3.5')} <span>${escapeHtmlStr(allEpsLabel)}</span>`;
        detailBtn.onclick = () => openSeriesDetail(anime.id);
      }
    }

    function openHeroAnimeDetails() {
      const lastWatched = watchHistory?.lastWatched;
      if ((!lastWatched || !lastWatched.animeId) && isInitialUserStateSyncPending) return;
      const rawAnimeId = lastWatched?.animeId || libraryCatalog[0]?.id;
      if (!rawAnimeId) return;
      const inLib = libraryCatalog.find(a => a.id === rawAnimeId);
      if (isInitialLibrarySyncPending && !inLib) return;
      const anime = inLib || FALLBACK_ANIMES.find(a => a.id === rawAnimeId) || libraryCatalog[0];
      if (!anime) return;
      openSeriesDetail(anime.id);
    }

    function resumeHeroEpisode() {
      const lastWatched = watchHistory?.lastWatched;
      if ((!lastWatched || !lastWatched.animeId) && isInitialUserStateSyncPending) return;
      if (isInitialLibrarySyncPending && !lastWatched?.animeId) return;
      const rawAnimeId = lastWatched?.animeId || libraryCatalog[0]?.id;
      if (!rawAnimeId) return;
      const inLib = libraryCatalog.find(a => a.id === rawAnimeId);
      if (isInitialLibrarySyncPending && !inLib) return;
      const anime = inLib || FALLBACK_ANIMES.find(a => a.id === rawAnimeId) || libraryCatalog[0];
      if (!anime) return;
      const animeId = anime.id;
      const defaultEpId = animeId + '-s01e01';
      const epId = (lastWatched?.animeId === animeId && lastWatched?.episodeId)
        ? lastWatched.episodeId
        : (watchHistory?.animes?.[animeId]?.lastEpisodeId || defaultEpId);
      openAnimeDetails(animeId, epId, true);
    }
    /* =========================================================================
     * FAZ 2: PERSONAL RATINGS, FAVORITES, COLLECTIONS & WATCH STATS
     * ========================================================================= */
    function toggleFavoriteFilter() {
      onlyFavoritesFilter = !onlyFavoritesFilter;
      const btn = document.getElementById('favFilterBtn');
      const icon = document.getElementById('favFilterIcon');
      if (btn) {
        btn.className = onlyFavoritesFilter
          ? 'px-2.5 py-1.5 rounded-lg text-xs font-bold bg-accent text-zinc-950 transition flex items-center gap-1'
          : 'px-2.5 py-1.5 rounded-lg text-xs font-medium ash-btn-secondary text-zinc-300 hover:text-white transition flex items-center gap-1';
      }
      if (icon) icon.textContent = onlyFavoritesFilter ? '♥' : '♡';
      if (activeStatusFilter === 'watchlist') {
        setStatusFilter('all', document.getElementById('statusTabAll'));
        return;
      }
      renderCatalog({ skipCompletedShelf: true });
    }

    function setCollectionFilter(name) {
      activeCollectionFilter = name || 'all';
      if (activeStatusFilter === 'watchlist') {
        setStatusFilter('all', document.getElementById('statusTabAll'));
        return;
      }
      renderCatalog({ skipCompletedShelf: true });
    }

    function setCatalogSort(sortKey) {
      activeCatalogSort = sortKey || 'default';
      if (activeStatusFilter === 'watchlist') {
        setStatusFilter('all', document.getElementById('statusTabAll'));
        return;
      }
      renderCatalog({ skipCompletedShelf: true });
    }

    function refreshCollectionSelects() {
      const _trTxt = (s) => (typeof translateUiText === 'function' ? translateUiText(s) : s);
      const cols = Object.keys(userExtras?.collections || {});
      const catSel = document.getElementById('collectionFilterSelect');
      if (catSel) {
        const prev = activeCollectionFilter;
        const allColTxt = escapeHtmlStr(t('catalog.collection_all'));
        catSel.innerHTML = `<option value="all">${allColTxt}</option>` +
          cols.map(c => `<option value="${escapeHtmlStr(c)}">${escapeHtmlStr(_trTxt(c))} (${(userExtras.collections[c] || []).length})</option>`).join('');
        catSel.value = cols.includes(prev) ? prev : 'all';
        activeCollectionFilter = catSel.value;
      }
      const watchSel = document.getElementById('watchCollectionSelect');
      if (watchSel) {
        watchSel.innerHTML = `<option value="">${escapeHtmlStr(t('catalog.collection_select_prompt'))}</option>` +
          cols.map(c => {
            const hasIt = currentAnime && Array.isArray(userExtras.collections[c]) && userExtras.collections[c].includes(currentAnime.id);
            return `<option value="${escapeHtmlStr(c)}">${hasIt ? '✔ ' : '+ '}${escapeHtmlStr(_trTxt(c))}</option>`;
          }).join('');
        watchSel.value = '';
      }
    }

    function updateWatchPersonalBar() {
      if (!currentAnime) return;
      refreshCollectionSelects();
      const favBtn = document.getElementById('watchFavBtn');
      const favIcon = document.getElementById('watchFavIcon');
      const favText = document.getElementById('watchFavText');
      const isFav = Array.isArray(userExtras?.favorites) && userExtras.favorites.includes(currentAnime.id);
      if (favBtn && favIcon && favText) {
        favIcon.textContent = isFav ? '♥' : '♡';
        favText.textContent = t(isFav ? 'catalog.fav_added' : 'catalog.fav_add');
        favBtn.className = isFav
          ? 'h-9 px-3 rounded-lg border text-rose-300 bg-rose-950/50 border-rose-500/40 text-xs font-semibold inline-flex items-center gap-1.5 leading-none transition'
          : 'h-9 px-3 rounded-lg ash-btn-secondary text-xs font-medium inline-flex items-center gap-1.5 leading-none transition';
      }
      const rateSel = document.getElementById('watchPersonalRatingSelect');
      if (rateSel) {
        if (rateSel.options.length <= 1) {
          for (let score = 10; score >= 1; score--) {
            const opt = document.createElement('option');
            opt.value = String(score);
            opt.textContent = score + ' / 10';
            opt.className = 'bg-zinc-900 text-amber-300';
            rateSel.appendChild(opt);
          }
        }
        const r = userExtras?.ratings?.[currentAnime.id];
        rateSel.value = (r !== undefined && r !== null) ? String(r) : '';
      }
      const chipsEl = document.getElementById('watchCollectionChips');
      if (chipsEl) {
        const assigned = Object.entries(userExtras?.collections || {})
          .filter(([, ids]) => Array.isArray(ids) && ids.includes(currentAnime.id))
          .map(([name]) => name);
        chipsEl.innerHTML = assigned.map(name => `
          <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-accent-subtle border border-accent-subtle text-accent text-[11px] font-medium">
            <span>${renderIcon('folder', 'w-3.5 h-3.5')} ${escapeHtmlStr(typeof translateUiText === 'function' ? translateUiText(name) : name)}</span>
            <button data-col-name="${escapeHtmlStr(name)}" data-anime-id="${escapeHtmlStr(currentAnime.id)}" onclick="removeAnimeFromCollection(this.dataset.colName, this.dataset.animeId)" class="hover:text-white ml-0.5" title="${escapeHtmlStr(t('catalog.collection_remove_title'))}">✕</button>
          </span>
        `).join('');
      }
    }

    function toggleCurrentAnimeFavorite() {
      if (!currentAnime) return;
      if (!Array.isArray(userExtras.favorites)) userExtras.favorites = [];
      const idx = userExtras.favorites.indexOf(currentAnime.id);
      if (idx === -1) {
        userExtras.favorites.push(currentAnime.id);
        showFloatingToast(t('catalog.toast_fav_added', { title: currentAnime.title }));
      } else {
        userExtras.favorites.splice(idx, 1);
        showFloatingToast(t('catalog.toast_fav_removed', { title: currentAnime.title }));
      }
      saveUserExtras();
      updateWatchPersonalBar();
      renderCatalog();
    }

    function setCurrentAnimeRating(val) {
      if (!currentAnime) return;
      if (!userExtras.ratings) userExtras.ratings = {};
      if (!val) {
        delete userExtras.ratings[currentAnime.id];
        showFloatingToast(t('catalog.toast_rating_cleared'));
      } else {
        userExtras.ratings[currentAnime.id] = Number(val);
        showFloatingToast(t('catalog.toast_rating_set', { title: currentAnime.title, score: val }));
      }
      saveUserExtras();
      updateWatchPersonalBar();
      renderCatalog();
    }

    function toggleCurrentAnimeInSelectedCollection(selEl) {
      if (!currentAnime || !selEl) return;
      const colName = selEl.value;
      selEl.value = '';
      if (!colName) return;
      if (!userExtras.collections) userExtras.collections = {};
      if (!Array.isArray(userExtras.collections[colName])) userExtras.collections[colName] = [];
      const list = userExtras.collections[colName];
      const idx = list.indexOf(currentAnime.id);
      const dispName = (typeof translateUiText === 'function') ? translateUiText(colName) : colName;
      if (idx === -1) {
        list.push(currentAnime.id);
        showFloatingToast(t('catalog.toast_col_added', { name: dispName }), 3000, 'folder');
      } else {
        list.splice(idx, 1);
        showFloatingToast(t('catalog.toast_col_removed', { name: dispName }), 3000, 'folder');
      }
      saveUserExtras();
      updateWatchPersonalBar();
    }

    function removeAnimeFromCollection(colName, animeId) {
      if (!userExtras?.collections?.[colName]) return;
      userExtras.collections[colName] = userExtras.collections[colName].filter(id => id !== animeId);
      saveUserExtras();
      updateWatchPersonalBar();
      renderStatsCollectionsModal();
      renderCatalog();
    }

    function createCustomCollection() {
      const inp = document.getElementById('newCollectionNameInput');
      if (!inp) return;
      const name = (inp.value || '').trim();
      if (!name) return;
      if (!userExtras.collections) userExtras.collections = {};
      if (userExtras.collections[name]) {
        showFloatingToast(t('catalog.toast_col_exists'));
        return;
      }
      userExtras.collections[name] = [];
      inp.value = '';
      saveUserExtras();
      refreshCollectionSelects();
      renderStatsCollectionsModal();
      if (currentAnime) updateWatchPersonalBar();
      showFloatingToast(t('catalog.toast_col_created', { name }), 3000, 'folder');
    }

    function deleteCustomCollection(colName) {
      if (!userExtras?.collections?.[colName]) return;
      delete userExtras.collections[colName];
      if (activeCollectionFilter === colName) activeCollectionFilter = 'all';
      saveUserExtras();
      refreshCollectionSelects();
      renderStatsCollectionsModal();
      if (currentAnime) updateWatchPersonalBar();
      renderCatalog();
      showFloatingToast(t('catalog.toast_col_removed', { name: colName }));
    }

    function openStatsCollectionsModal() {
      const modal = document.getElementById('statsCollectionsModal');
      if (!modal) return;
      renderStatsCollectionsModal();
      modal.classList.remove('hidden');
      loadStorageStatsInModal();
    }

    function _formatStorageBytes(bytes) {
      const b = Math.max(0, Number(bytes || 0));
      if (b >= 1024 ** 3) return (b / (1024 ** 3)).toFixed(2) + ' GB';
      if (b >= 1024 ** 2) return Math.round(b / (1024 ** 2)) + ' MB';
      if (b >= 1024) return Math.round(b / 1024) + ' KB';
      return b + ' B';
    }

    async function loadStorageStatsInModal() {
      const listEl = document.getElementById('storageSeriesList');
      const driveSumEl = document.getElementById('storageDriveSummary');
      if (listEl) listEl.innerHTML = `<div class="text-zinc-500">${escapeHtmlStr(t('catalog.loading'))}</div>`;
      try {
        const res = await apiFetch('/api/storage-stats', { timeoutMs: 25000 });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        cachedStorageStats = data;
        renderStorageStatsSection(data);
      } catch (e) {
        if (driveSumEl) driveSumEl.textContent = t('stats.storage_fetch_err');
        if (listEl) listEl.innerHTML = `<div class="text-rose-400">${escapeHtmlStr(t('stats.storage_load_err'))}</div>`;
      }
    }

    function renderStorageStatsSection(data) {
      const driveSumEl = document.getElementById('storageDriveSummary');
      const reclaimEl = document.getElementById('storageReclaimSummary');
      const driveBarEl = document.getElementById('storageDriveBar');
      const bulkBtn = document.getElementById('storagePurgeAllCompletedBtn');
      const listEl = document.getElementById('storageSeriesList');
      if (!data) return;

      const disk = data.disk || {};
      const freeStr = _formatStorageBytes(disk.freeBytes || 0);
      const totalStr = _formatStorageBytes(disk.totalBytes || 0);
      const libStr = _formatStorageBytes(data.libraryTotalBytes || 0);
      const reclaimBytes = Number(data.reclaimableBytes || 0);
      const reclaimCount = Number(data.reclaimableCount || 0);

      if (driveSumEl) {
        driveSumEl.textContent = t('stats.storage_drive_summary', { free: freeStr, total: totalStr, lib: libStr });
      }
      if (driveBarEl) {
        const usedPct = Math.min(100, Math.max(0, Number(disk.usedPercent || 0)));
        driveBarEl.style.width = usedPct + '%';
      }
      if (reclaimEl) {
        reclaimEl.textContent = reclaimBytes > 0
          ? t('stats.storage_reclaimable', { size: _formatStorageBytes(reclaimBytes), count: reclaimCount })
          : t('stats.storage_reclaim_empty');
      }
      if (bulkBtn) {
        if (reclaimBytes > 0 && reclaimCount > 0 && isLocalHostClient()) {
          setElementIconText(bulkBtn, 'trash', t('stats.storage_purge_all_btn', { size: _formatStorageBytes(reclaimBytes) }), 'w-3.5 h-3.5');
          bulkBtn.classList.remove('hidden');
        } else {
          bulkBtn.classList.add('hidden');
        }
      }

      if (!listEl) return;
      const rows = Array.isArray(data.series) ? data.series : [];
      if (rows.length === 0) {
        listEl.innerHTML = `<div class="text-zinc-500">${escapeHtmlStr(t('stats.storage_no_series'))}</div>`;
        return;
      }
      const maxSize = Math.max(1, ...rows.map(r => Number(r.sizeBytes || 0)));
      const canPurgeLocally = isLocalHostClient();
      listEl.innerHTML = rows.map(row => {
        const aid = String(row.animeId || '');
        const pct = row.sizeBytes > 0 ? Math.max(4, Math.round((row.sizeBytes / maxSize) * 100)) : 0;
        const statusTag = row.completed
          ? `<span class="px-1.5 py-0.5 rounded bg-emerald-950/70 border border-emerald-800/60 text-emerald-300 text-[10px]">${escapeHtmlStr(t('stats.storage_completed_tag'))}</span>`
          : `<span class="text-[10px] text-zinc-500">${escapeHtmlStr(t('stats.storage_watched_sub', { watched: row.watchedEpisodes || 0, total: row.totalEpisodes || 0 }))}</span>`;
        const actionHtml = row.canPurge
          ? (canPurgeLocally
              ? `<button data-anime-id="${escapeHtmlStr(aid)}" onclick="purgeSingleSeriesFromStorage(this.dataset.animeId)" class="min-h-[32px] px-2.5 py-1 rounded-lg bg-rose-950/60 hover:bg-rose-900/60 border border-rose-900/60 text-rose-200 text-[10px] font-medium whitespace-nowrap shrink-0">${escapeHtmlStr(row.completed ? t('purge.btn_storage_archive') : t('purge.btn_series_remove'))}</button>`
              : `<span class="text-[10px] text-zinc-500 whitespace-nowrap shrink-0" title="${escapeHtmlStr(t('stats.storage_localhost_only_title'))}">${renderIcon('lock', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('stats.storage_pc_only_tag'))}</span>`)
          : (canPurgeLocally
              ? `<button data-anime-id="${escapeHtmlStr(aid)}" onclick="purgeSingleSeriesFromStorage(this.dataset.animeId)" class="min-h-[32px] px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-rose-950/70 border border-zinc-700 hover:border-rose-800/60 text-zinc-300 hover:text-rose-200 text-[10px] font-medium whitespace-nowrap shrink-0">${escapeHtmlStr(t('purge.btn_archive_remove'))}</button>`
              : `<span class="text-[10px] text-zinc-500 whitespace-nowrap shrink-0">${escapeHtmlStr(t('stats.storage_archived_tag'))}</span>`);
        return `
          <div class="rounded-lg bg-[#12141A] border border-zinc-800 px-3 py-2 space-y-1.5">
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 sm:gap-2">
              <div class="min-w-0 w-full sm:w-auto flex items-center justify-between sm:justify-start gap-2 flex-1">
                <span class="text-zinc-100 font-medium truncate">${escapeHtmlStr(row.title)}</span>
                <span class="shrink-0">${statusTag}</span>
              </div>
              <div class="flex items-center justify-between sm:justify-end gap-2 shrink-0">
                <span class="font-mono text-[11px] text-zinc-300">${_formatStorageBytes(row.sizeBytes || 0)}</span>
                ${actionHtml}
              </div>
            </div>
            <div class="w-full h-1 rounded-full bg-zinc-800 overflow-hidden">
              <div class="h-full bg-accent rounded-full" style="width: ${pct}%;"></div>
            </div>
          </div>
        `;
      }).join('');
    }

    async function purgeSingleSeriesFromStorage(animeId) {
      const done = await purgeAnimeFiles(animeId, false);
      if (done) {
        renderStatsCollectionsModal();
        await loadStorageStatsInModal();
      }
    }

    async function purgeAllCompletedSeriesFiles() {
      const rows = (cachedStorageStats && Array.isArray(cachedStorageStats.series))
        ? cachedStorageStats.series.filter(r => r.completed && r.canPurge && r.sizeBytes > 0)
        : [];
      if (rows.length === 0) {
        showFloatingToast(t('stats.storage_no_purgeable_toast'));
        return;
      }
      const totalBytes = rows.reduce((acc, r) => acc + Number(r.sizeBytes || 0), 0);
      const ok = confirm(t('stats.storage_purge_all_confirm', { count: rows.length, size: _formatStorageBytes(totalBytes) }));
      if (!ok) return;

      let purgedCount = 0;
      for (const row of rows) {
        const res = await purgeAnimeFiles(row.animeId, true);
        if (res) purgedCount++;
      }
      renderStatsCollectionsModal();
      await loadStorageStatsInModal();
      showFloatingToast(t('stats.storage_purge_all_done', { count: purgedCount, size: _formatStorageBytes(totalBytes) }));
    }

    function closeStatsCollectionsModal() {
      const modal = document.getElementById('statsCollectionsModal');
      if (modal) modal.classList.add('hidden');
    }

    function renderStatsCollectionsModal() {
      const kpiEl = document.getElementById('statsKpiGrid');
      const genresEl = document.getElementById('statsTopGenres');
      const studiosEl = document.getElementById('statsTopStudios');
      const timelineEl = document.getElementById('statsWatchTimeline');
      const colsEl = document.getElementById('collectionsManagerList');

      let completedSeries = 0;
      let totalWatchedEps = 0;
      let totalWatchSeconds = 0;
      const genreCounts = {};
      const studioCounts = {};
      const timelineItems = [];

      libraryCatalog.forEach(anime => {
        const stats = getAnimeWatchStats(anime.id, anime.totalEpisodes);
        if (stats.isCompleted) completedSeries++;
        const epMap = watchHistory?.animes?.[anime.id]?.episodes || {};
        const eps = Object.entries(epMap);
        let watchedWeight = 0;
        eps.forEach(([epId, ep]) => {
          if (!ep) return;
          const sec = ep.completed ? Number(ep.duration || 1400) : Number(ep.currentTime || 0);
          if (sec > 30 || ep.completed) totalWatchSeconds += sec;
          if (ep.completed) {
            totalWatchedEps++;
            watchedWeight += 1;
          } else if (sec > 60) {
            watchedWeight += 0.5;
          }
          if (ep.lastUpdated && (ep.completed || sec > 30)) {
            timelineItems.push({
              animeId: anime.id,
              animeTitle: anime.title,
              epId,
              epNum: ep.episodeNumber || 1,
              completed: Boolean(ep.completed),
              currentTime: sec,
              lastUpdated: Number(ep.lastUpdated)
            });
          }
        });
        const w = watchedWeight > 0 ? watchedWeight : (stats.isCompleted ? (anime.totalEpisodes || 12) : 0);
        if (w > 0) {
          (anime.genres || []).forEach(g => {
            genreCounts[g] = (genreCounts[g] || 0) + w;
          });
          if (anime.studio) {
            studioCounts[anime.studio] = (studioCounts[anime.studio] || 0) + w;
          }
        }
      });

      const personalScores = Object.values(userExtras?.ratings || {}).map(Number).filter(n => n > 0);
      const avgPersonal = personalScores.length > 0
        ? (personalScores.reduce((a, b) => a + b, 0) / personalScores.length).toFixed(1)
        : '—';
      const totalHours = (totalWatchSeconds / 3600).toFixed(1);
      const favCount = Array.isArray(userExtras?.favorites) ? userExtras.favorites.length : 0;

      if (kpiEl) {
        const kpis = [
          { label: t('stats.kpi_total_watch'), value: t('stats.kpi_hours_val', { hours: totalHours }), sub: t('stats.kpi_eps_completed_sub', { count: totalWatchedEps }) },
          { label: t('stats.kpi_completed_series'), value: `${completedSeries} / ${libraryCatalog.length}`, sub: t('stats.kpi_lib_completion_sub') },
          { label: t('stats.kpi_avg_score'), value: avgPersonal === '—' ? '—' : `${avgPersonal} / 10`, sub: t('stats.kpi_rated_series_sub', { count: personalScores.length }) },
          { label: t('stats.kpi_favorites'), value: t('catalog.series_count', { count: favCount }), sub: t('stats.kpi_custom_cols_sub', { count: Object.keys(userExtras?.collections || {}).length }) }
        ];
        kpiEl.innerHTML = kpis.map(k => `
          <div class="rounded-xl bg-zinc-900/70 border border-zinc-800 p-3">
            <div class="text-[11px] text-zinc-400">${escapeHtmlStr(k.label)}</div>
            <div class="text-lg font-bold text-white mt-0.5">${escapeHtmlStr(k.value)}</div>
            <div class="text-[10px] text-zinc-500 mt-0.5">${escapeHtmlStr(k.sub)}</div>
          </div>
        `).join('');
      }

      const renderDistBars = (el, mapObj, emptyText, localizeLabel = false) => {
        if (!el) return;
        const sorted = Object.entries(mapObj).sort((a, b) => b[1] - a[1]).slice(0, 6);
        if (sorted.length === 0) {
          el.innerHTML = `<div class="text-zinc-500">${escapeHtmlStr(emptyText)}</div>`;
          return;
        }
        const maxV = Math.max(1, sorted[0][1]);
        el.innerHTML = sorted.map(([label, val]) => {
          const pct = Math.max(8, Math.round((val / maxV) * 100));
          const dispLbl = (localizeLabel && typeof translateUiText === 'function') ? translateUiText(label) : label;
          return `
            <div class="space-y-1">
              <div class="flex items-center justify-between text-[11px]">
                <span class="text-zinc-200 truncate">${escapeHtmlStr(dispLbl)}</span>
                <span class="font-mono text-zinc-400">${escapeHtmlStr(t('stats.dist_ep_short', { count: Math.round(val) }))}</span>
              </div>
              <div class="w-full h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                <div class="h-full bg-accent rounded-full" style="width: ${pct}%;"></div>
              </div>
            </div>
          `;
        }).join('');
      };

      renderDistBars(genresEl, genreCounts, t('stats.dist_genres_empty'), true);
      renderDistBars(studiosEl, studioCounts, t('stats.dist_studios_empty'), false);
      if (typeof renderWatchHeatmap === 'function') renderWatchHeatmap();

      if (timelineEl) {
        timelineItems.sort((a, b) => b.lastUpdated - a.lastUpdated);
        const recent = timelineItems.slice(0, 10);
        if (recent.length === 0) {
          timelineEl.innerHTML = `<div class="text-zinc-500">${escapeHtmlStr(t('stats.timeline_empty'))}</div>`;
        } else {
          timelineEl.innerHTML = recent.map(item => `
            <div class="flex items-center justify-between gap-2 bg-[#12141A] border border-zinc-800 rounded-lg px-2.5 py-1.5">
              <div class="min-w-0">
                <div class="text-zinc-100 font-medium truncate">${escapeHtmlStr(item.animeTitle)}</div>
                <div class="text-[10px] text-zinc-500">${escapeHtmlStr(t('stats.timeline_ep', { ep: item.epNum }))} • ${item.completed ? escapeHtmlStr(t('catalog.badge_completed')) : (`${renderIcon('pause', 'w-3 h-3')} ` + formatTime(item.currentTime))}</div>
              </div>
              <button data-anime-id="${escapeHtmlStr(item.animeId)}" data-ep-id="${escapeHtmlStr(item.epId)}" onclick="closeStatsCollectionsModal(); openAnimeDetails(this.dataset.animeId, this.dataset.epId, true)" class="px-2 py-1 rounded ash-btn-secondary text-[10px] shrink-0">${renderIcon('play', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('stats.timeline_open_btn'))}</button>
            </div>
          `).join('');
        }
      }

      if (colsEl) {
        const colEntries = Object.entries(userExtras?.collections || {});
        if (colEntries.length === 0) {
          colsEl.innerHTML = `<div class="text-zinc-500">${escapeHtmlStr(t('stats.collections_empty'))}</div>`;
        } else {
          colsEl.innerHTML = colEntries.map(([name, ids]) => {
            const safeName = escapeHtmlStr(name);
            const dispCol = escapeHtmlStr(typeof translateUiText === 'function' ? translateUiText(name) : name);
            const itemsHtml = (ids || []).map(aid => {
              const a = libraryCatalog.find(x => x.id === aid);
              const titleStr = a ? a.title : aid;
              return `
                <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-800/80 text-zinc-200 text-[10px]">
                  <button data-anime-id="${escapeHtmlStr(aid)}" onclick="closeStatsCollectionsModal(); openSeriesDetail(this.dataset.animeId)" class="hover:text-accent truncate max-w-[140px]">${escapeHtmlStr(titleStr)}</button>
                  <button data-col-name="${safeName}" data-anime-id="${escapeHtmlStr(aid)}" onclick="removeAnimeFromCollection(this.dataset.colName, this.dataset.animeId)" class="text-zinc-500 hover:text-rose-400">✕</button>
                </span>
              `;
            }).join('');
            return `
              <div class="rounded-xl bg-[#12141A] border border-zinc-800 p-2.5 space-y-1.5">
                <div class="flex items-center justify-between gap-2">
                  <button data-col-name="${safeName}" onclick="setCollectionFilter(this.dataset.colName); closeStatsCollectionsModal(); scrollToCatalog();" class="text-xs font-semibold text-white hover:text-accent text-left truncate">
                    ${renderIcon('folder', 'w-3.5 h-3.5')} ${dispCol} <span class="text-zinc-500 font-mono">(${(ids || []).length})</span>
                  </button>
                  <button data-col-name="${safeName}" onclick="deleteCustomCollection(this.dataset.colName)" class="text-[10px] text-zinc-500 hover:text-rose-400 px-1.5 py-0.5 rounded">${escapeHtmlStr(t('stats.collections_delete_btn'))}</button>
                </div>
                <div class="flex flex-wrap gap-1">${itemsHtml || `<span class="text-[10px] text-zinc-500">${escapeHtmlStr(t('stats.collections_add_hint'))}</span>`}</div>
              </div>
            `;
          }).join('');
        }
      }
    }

    function renderAniListPendingBanner() {
      const banner = document.getElementById('anilistPendingBanner');
      const txt = document.getElementById('anilistPendingBannerText');
      if (!banner || !txt) return;
      const queue = Array.isArray(userExtras?.pendingAniListQueue) ? userExtras.pendingAniListQueue : [];
      if (queue.length === 0) {
        banner.classList.add('hidden');
        return;
      }
      banner.classList.remove('hidden');
      setElementIconText(txt, 'radio', t('anilist.pending_banner', { count: queue.length }), 'w-3.5 h-3.5');
    }

    function enqueuePendingAniList(entry) {
      if (!userExtras) return;
      if (!Array.isArray(userExtras.pendingAniListQueue)) userExtras.pendingAniListQueue = [];
      const progress = Number(entry?.progress || 0);
      const title = String(entry?.title || '').trim();
      const mediaId = entry?.mediaId ? Number(entry.mediaId) : null;
      if (progress <= 0 || (!title && !mediaId)) return;

      const idx = userExtras.pendingAniListQueue.findIndex(q =>
        (mediaId && Number(q.mediaId) === mediaId) ||
        (title && String(q.title || '').toLowerCase() === title.toLowerCase())
      );
      const nextItem = {
        animeId: entry.animeId || '',
        mediaId: mediaId,
        title: title,
        progress: idx >= 0 ? Math.max(progress, Number(userExtras.pendingAniListQueue[idx].progress || 0)) : progress,
        status: entry.status || (idx >= 0 ? userExtras.pendingAniListQueue[idx].status : null),
        queuedAt: Date.now()
      };
      if (idx >= 0) {
        userExtras.pendingAniListQueue[idx] = nextItem;
      } else {
        userExtras.pendingAniListQueue.push(nextItem);
      }
      saveUserExtras(true);
    }

    async function flushPendingAniListQueue(quiet = true) {
      if (isFlushingAniListQueue) return;
      const queue = Array.isArray(userExtras?.pendingAniListQueue) ? [...userExtras.pendingAniListQueue] : [];
      if (queue.length === 0) {
        renderAniListPendingBanner();
        return;
      }
      if (navigator.onLine === false) {
        if (!quiet) showFloatingToast(t('anilist.offline_queue_flush_notice'), 3000, 'radio');
        return;
      }
      const hasToken = Boolean(typeof window !== 'undefined' && window.anilistTokenState && window.anilistTokenState.hasToken);
      if (!hasToken) {
        if (!quiet) showFloatingToast(t('anilist.flush_need_token'));
        return;
      }

      isFlushingAniListQueue = true;
      let syncedCount = 0;
      const remaining = [];
      let networkFailed = false;
      try {
        for (let i = 0; i < queue.length; i++) {
          const item = queue[i];
          if (networkFailed) {
            remaining.push(item);
            continue;
          }
          try {
            const res = await apiFetch('/api/anilist/update', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                mediaId: item.mediaId || null,
                title: item.title,
                progress: item.progress,
                status: item.status || null
              })
            });
            if (res.ok) {
              syncedCount++;
            } else if (res.status >= 500) {
              networkFailed = true;
              remaining.push(item);
            } else {
              // 4xx validation/token issue: drop stale entry or keep? Inform cleanly on manual flush
              if (!quiet) {
                const errData = await res.json().catch(() => ({}));
                showFloatingToast(t('anilist.queue_item_skipped', { error: errData.error || res.status }));
              }
            }
          } catch (e) {
            networkFailed = true;
            remaining.push(item);
          }
        }
        if (syncedCount > 0 || remaining.length !== queue.length) {
          userExtras.pendingAniListQueue = remaining;
          saveUserExtras(true);
        }
        if (syncedCount > 0) {
          showFloatingToast(t('anilist.queue_flushed_ok', { count: syncedCount }), 3000, 'refresh');
        } else if (!quiet && remaining.length > 0 && networkFailed) {
          showFloatingToast(t('anilist.queue_unreachable'), 3000, 'radio');
        }
      } finally {
        isFlushingAniListQueue = false;
        renderAniListPendingBanner();
      }
    }

    async function pushProgressToAniList(mediaId, title, progress) {
      const hasToken = Boolean(typeof window !== 'undefined' && window.anilistTokenState && window.anilistTokenState.hasToken);
      if (!hasToken) {
        showFloatingToast(t('anilist.write_need_token'));
        return;
      }
      if (navigator.onLine === false) {
        enqueuePendingAniList({ mediaId, title, progress });
        showFloatingToast(t('anilist.offline_queued_item', { title, ep: progress }), 3000, 'radio');
        return;
      }
      try {
        const res = await apiFetch('/api/anilist/update', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mediaId, title, progress })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (res.status >= 500) {
            enqueuePendingAniList({ mediaId, title, progress });
            showFloatingToast(t('anilist.unreachable_queued_item', { title }), 3000, 'radio');
            return;
          }
          showFloatingToast(t('anilist.update_err', { error: data.error || res.status }));
          return;
        }
        showFloatingToast(t('anilist.updated_single', { title, ep: progress }), 3000, 'refresh');
      } catch (e) {
        enqueuePendingAniList({ mediaId, title, progress });
        showFloatingToast(t('anilist.offline_queued_item', { title, ep: progress }), 3000, 'radio');
      }
    }

    async function maybeSyncEpisodeToAniList(anime, episodeNumber, statusOverride = null) {
      const hasToken = Boolean(typeof window !== 'undefined' && window.anilistTokenState && window.anilistTokenState.hasToken);
      if (!hasToken || !userExtras?.autoScrobble || !anime || !episodeNumber) return;
      const payload = {
        animeId: anime.id,
        mediaId: anime.anilistId || null,
        title: anime.originalTitle || anime.title,
        progress: episodeNumber,
        status: statusOverride
      };
      if (navigator.onLine === false) {
        enqueuePendingAniList(payload);
        showFloatingToast(t('anilist.scrobble_offline_queued', { title: anime.title, ep: episodeNumber }), 3000, 'radio');
        return;
      }
      try {
        const res = await apiFetch('/api/anilist/update', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mediaId: payload.mediaId,
            title: payload.title,
            progress: payload.progress,
            status: payload.status
          })
        });
        if (res.ok) {
          showFloatingToast(t('anilist.scrobble_ok', { title: anime.title, ep: episodeNumber }), 3000, 'refresh');
        } else if (res.status >= 500) {
          enqueuePendingAniList(payload);
          showFloatingToast(t('anilist.scrobble_unreachable', { title: anime.title, ep: episodeNumber }), 3000, 'radio');
        }
      } catch (e) {
        enqueuePendingAniList(payload);
        showFloatingToast(t('anilist.scrobble_net_queued', { title: anime.title, ep: episodeNumber }), 3000, 'radio');
      }
    }

    /* =========================================================================
     * FAZ 3: RICH WATCH ENRICHMENT & SMART RECOMMENDATIONS
     * ========================================================================= */
    const enrichedCacheLocal = {};
    const _enrichInFlightMap = new Map();

    async function _loadEnrichedAnimeData(animeId) {
      if (!animeId || window.location.protocol === 'file:') return null;
      if (enrichedCacheLocal[animeId]) return enrichedCacheLocal[animeId];
      if (_enrichInFlightMap.has(animeId)) {
        return await _enrichInFlightMap.get(animeId);
      }
      const promise = (async () => {
        try {
          const res = await apiFetch('/api/anime/enrich?id=' + encodeURIComponent(animeId));
          if (!res.ok) return null;
          const data = await res.json();
          if (data && typeof data === 'object') {
            enrichedCacheLocal[animeId] = data;
            return data;
          }
          return null;
        } catch (e) {
          return null;
        } finally {
          _enrichInFlightMap.delete(animeId);
        }
      })();
      _enrichInFlightMap.set(animeId, promise);
      return await promise;
    }

    async function fetchEnrichedAnimeMetadata(animeId) {
      if (!animeId) return null;
      const data = await _loadEnrichedAnimeData(animeId);
      if (data) {
        applyEnrichedMetadataToWatch(animeId, data);
      }
      return data;
    }

    function applyEnrichedMetadataToWatch(animeId, data) {
      if (!currentAnime || currentAnime.id !== animeId || !data) return;
      if (data.descriptions && typeof data.descriptions === 'object') {
        currentAnime.descriptions = Object.assign({}, currentAnime.descriptions || {}, data.descriptions);
      } else if (data.description) {
        currentAnime.descriptions = Object.assign({}, currentAnime.descriptions || {}, { en: data.description });
      }
      if (data.cachedPosterUrl) {
        currentAnime.coverImage = data.cachedPosterUrl;
      }
      const watchSynEl = document.getElementById('watchEpSynopsis');
      if (watchSynEl) watchSynEl.textContent = getLocalizedSynopsis(currentAnime) || t('series.no_synopsis');
      const watchTrBtn = document.getElementById('watchTranslateSynopsisBtn');
      if (watchTrBtn) watchTrBtn.classList.toggle('hidden', !shouldShowSynopsisTranslateBtn(currentAnime));
      const titlesMap = data.episodeTitles || {};
      if (Array.isArray(currentEpisodeList) && Object.keys(titlesMap).length > 0) {
        let updated = false;
        currentEpisodeList.forEach(ep => {
          const epKey = String(ep.episodeNumber || '');
          const enrichedTitle = titlesMap[epKey];
          if (enrichedTitle && isGenericEpisodeTitle(ep.title)) {
            ep.title = enrichedTitle;
            updated = true;
          }
        });
        if (updated) {
          if (currentEpisode && currentEpisode.animeId === animeId) {
            const matchEp = currentEpisodeList.find(e => e.id === currentEpisode.id);
            if (matchEp) currentEpisode.title = matchEp.title;
            const titleEl = document.getElementById('watchEpTitle');
            if (titleEl) titleEl.textContent = formatEpisodeDisplayTitle(currentEpisode);
          }
          renderEpisodePlaylist();
        }
      }
      renderEnrichedWatchPanel(data);
    }

    function renderEnrichedWatchPanel(data) {
      const panel = document.getElementById('watchEnrichedPanel');
      const relRow = document.getElementById('watchRelationsRow');
      const charWrap = document.getElementById('watchCharactersWrap');
      const charList = document.getElementById('watchCharactersList');
      const emptyEl = document.getElementById('watchAniListEmpty');
      if (!panel || !relRow || !charWrap || !charList) return;

      if (!data) {
        panel.classList.add('hidden');
        if (emptyEl) emptyEl.classList.remove('hidden');
        relRow.innerHTML = '';
        charWrap.classList.add('hidden');
        charList.innerHTML = '';
        return;
      }
      if (emptyEl) emptyEl.classList.add('hidden');

      const relButtons = [];
      if (data.trailer && data.trailer.url) {
        const safeTrailerUrl = sanitizeHttpOrLocalUrl(data.trailer.url);
        if (safeTrailerUrl) {
          relButtons.push(`<a href="${escapeHtmlStr(safeTrailerUrl)}" target="_blank" rel="noopener noreferrer" class="px-3 py-1.5 rounded-lg ash-btn-secondary text-xs font-medium text-zinc-200 hover:text-white inline-flex items-center gap-1.5 transition"><span>${renderIcon('film', 'w-3.5 h-3.5')}</span> ${escapeHtmlStr(t('series.trailer'))}</a>`);
        }
      }
      const sequels = Array.isArray(data.sequels) ? data.sequels : [];
      sequels.slice(0, 4).forEach(rel => {
        relButtons.push(_buildSeriesRelationButtonHtml(rel));
      });
      relRow.innerHTML = relButtons.join('');

      const chars = Array.isArray(data.characters) ? data.characters : [];
      if (chars.length > 0) {
        charWrap.classList.remove('hidden');
        charList.innerHTML = chars.map(c => {
          const safeCharImg = c && c.image ? sanitizeHttpOrLocalUrl(c.image, '') : '';
          return `
          <div class="w-48 sm:w-52 shrink-0 rounded-xl bg-[#12141A] border border-zinc-800 p-2 flex items-center gap-2">
            ${safeCharImg ? `<img src="${escapeHtmlStr(safeCharImg)}" alt="${escapeHtmlStr(c.name)}" class="w-10 h-12 rounded-lg object-cover bg-zinc-900 shrink-0">` : '<div class="w-10 h-12 rounded-lg bg-zinc-800 shrink-0"></div>'}
            <div class="min-w-0">
              <div class="text-[11px] font-semibold text-white truncate" title="${escapeHtmlStr(c.name)}">${escapeHtmlStr(c.name)}</div>
              <div class="text-[10px] text-zinc-400 truncate">${escapeHtmlStr(c.role || '')}</div>
              ${c.seiyuu ? `<div class="text-[10px] text-accent truncate" title="CV: ${escapeHtmlStr(c.seiyuu)}">${renderIcon('mic', 'w-3.5 h-3.5')} ${escapeHtmlStr(c.seiyuu)}</div>` : ''}
            </div>
          </div>
        `;
        }).join('');
      } else {
        charWrap.classList.add('hidden');
        charList.innerHTML = '';
      }

      if (relButtons.length > 0 || chars.length > 0) {
        panel.classList.remove('hidden');
      } else {
        panel.classList.add('hidden');
      }
    }

    function scrollWatchCharacters(delta) {
      const el = document.getElementById('watchCharactersList');
      if (el && typeof el.scrollBy === 'function') {
        el.scrollBy({ left: Number(delta || 0), behavior: 'smooth' });
      }
    }

    function openRecommendationsModal() {
      const modal = document.getElementById('recommendationsModal');
      if (!modal) return;
      modal.classList.remove('hidden');
      if (typeof loadAiConfigFromServer === 'function' && (!aiConfigState || !aiConfigState.loadedOnce)) {
        loadAiConfigFromServer();
      }
      pickRandomUnwatchedLocalAnime();
      loadAniListRecommendations(false);
    }

    function closeRecommendationsModal() {
      const modal = document.getElementById('recommendationsModal');
      if (modal) modal.classList.add('hidden');
    }

    function pickRandomUnwatchedLocalAnime() {
      const box = document.getElementById('randomLocalPickResult');
      if (!box) return;
      const unwatched = libraryCatalog.filter(a => !getAnimeWatchStats(a.id, a.totalEpisodes).isCompleted);
      const pool = unwatched.length > 0 ? unwatched : libraryCatalog;
      if (!pool || pool.length === 0) {
        box.innerHTML = `<div class="text-zinc-500">${escapeHtmlStr(t('catalog.rec_no_local'))}</div>`;
        return;
      }
      const pick = pool[Math.floor(Math.random() * pool.length)];
      const stats = getAnimeWatchStats(pick.id, pick.totalEpisodes);
      const pickPosterSrc = sanitizeHttpOrLocalUrl(pick.coverImage || ('/api/posters/' + pick.id + '.jpg'), '/api/posters/' + pick.id + '.svg');
      const pickFallbackSvg = sanitizeHttpOrLocalUrl('/api/posters/' + pick.id + '.svg');
      box.innerHTML = `
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl bg-[#12141A] border border-zinc-800 p-3">
          <div class="flex items-center gap-3 min-w-0">
            <img src="${escapeHtmlStr(pickPosterSrc)}" data-fallback-src="${escapeHtmlStr(pickFallbackSvg)}" alt="${escapeHtmlStr(pick.title)}" class="w-12 h-16 rounded-lg object-cover bg-zinc-900 shrink-0" onerror="if(!this.dataset.fb&&this.dataset.fallbackSrc){this.dataset.fb='1';this.src=this.dataset.fallbackSrc;}else{this.onerror=null;this.style.visibility='hidden';}">
            <div class="min-w-0 space-y-0.5">
              <div class="text-sm font-bold text-white truncate">${escapeHtmlStr(pick.title)}</div>
              <div class="text-[11px] text-zinc-400">${escapeHtmlStr(t('catalog.rec_meta', { year: pick.year || '', studio: pick.studio || '', rating: pick.rating || '8.0', watched: stats.watchedCount, total: stats.total }))}</div>
              <div class="text-[11px] text-zinc-500 line-clamp-1">${escapeHtmlStr(getLocalizedSynopsis(pick))}</div>
            </div>
          </div>
          <button data-anime-id="${escapeHtmlStr(pick.id)}" onclick="closeRecommendationsModal(); openSeriesDetail(this.dataset.animeId)" class="px-3.5 py-2 rounded-lg ash-btn-primary text-xs whitespace-nowrap shrink-0">
            ${renderIcon('play', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('catalog.open_details_btn'))}
          </button>
        </div>
      `;
    }

    async function loadAniListRecommendations(force = false) {
      const grid = document.getElementById('recommendationsGrid');
      const sub = document.getElementById('recSourceSubtitle');
      if (!grid) return;
      grid.innerHTML = `<div class="text-zinc-400 col-span-full py-6 text-center">${escapeHtmlStr(t('catalog.rec_analyzing'))}</div>`;
      try {
        const url = '/api/recommendations' + (force ? '?force=1' : '');
        const res = await apiFetch(url, { timeoutMs: 25000 });
        const data = await res.json();
        const recs = Array.isArray(data.recommendations) ? data.recommendations : [];
        if (sub && data.sourceCount) {
          sub.textContent = t('catalog.rec_source_sub', { count: data.sourceCount });
        }
        if (recs.length === 0) {
          grid.innerHTML = `<div class="text-zinc-500 col-span-full py-6 text-center">${escapeHtmlStr(t('catalog.rec_empty'))}</div>`;
          return;
        }
        grid.innerHTML = recs.map(r => {
          const wlBtn = typeof renderQuickWatchlistButtonHtml === 'function'
            ? renderQuickWatchlistButtonHtml({
                anilistId: r.anilistId || r.id || null,
                title: r.title,
                coverImage: r.coverImage || '',
                genres: Array.isArray(r.genres) ? r.genres : [],
                totalEpisodes: r.episodes || null,
                year: r.year || null,
                score: r.score || null,
                note: r.reasonTitle ? t('catalog.rec_reason_note', { title: r.reasonTitle }) : '',
                source: 'anilist-rec'
              }, 'compact')
            : '';
          const safeRecCover = r && r.coverImage ? sanitizeHttpOrLocalUrl(r.coverImage, '') : '';
          return `
          <div class="rounded-xl bg-zinc-900/80 border border-zinc-800 p-3 flex items-center justify-between gap-3">
            <div class="flex items-center gap-3 min-w-0">
              ${safeRecCover ? `<img src="${escapeHtmlStr(safeRecCover)}" alt="${escapeHtmlStr(r.title)}" class="w-12 h-16 rounded-lg object-cover bg-zinc-950 shrink-0">` : '<div class="w-12 h-16 rounded-lg bg-zinc-800 shrink-0"></div>'}
              <div class="min-w-0 space-y-0.5">
                <div class="font-bold text-white truncate" title="${escapeHtmlStr(r.title)}">${escapeHtmlStr(r.title)}</div>
                <div class="text-[10px] text-zinc-400">${escapeHtmlStr(t('catalog.rec_card_meta', { year: r.year || '—', eps: r.episodes || '?', score: r.score || '—' }))}</div>
                <div class="text-[10px] text-accent truncate">${escapeHtmlStr(r.reasonTitle ? t('catalog.rec_reason_short', { title: r.reasonTitle }) : '')}</div>
                <div class="flex flex-wrap gap-1 pt-0.5">${(r.genres || []).slice(0, 3).map(g => `<span class="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 text-[9px]">${escapeHtmlStr(g)}</span>`).join('')}</div>
              </div>
            </div>
            <div class="flex flex-col items-end gap-1.5 shrink-0">
              ${wlBtn}
              <button data-al-query="${escapeHtmlStr(r.searchTitle || r.title)}" onclick="closeRecommendationsModal(); openAniListSearch(this.dataset.alQuery)" class="px-2.5 py-1.5 rounded-lg ash-btn-primary text-[10px] whitespace-nowrap">
                ${renderIcon('external', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('anilist.search_anilist_btn'))}
              </button>
            </div>
          </div>
        `;
        }).join('');
      } catch (e) {
        grid.innerHTML = `<div class="text-zinc-500 col-span-full py-6 text-center">${escapeHtmlStr(t('catalog.rec_service_err'))}</div>`;
      }
    }
    /* =========================================================================
     * 1. WATCHLIST / PLAN-TO-WATCH (İZLENECEKLER)
     * ========================================================================= */
    let watchlistPriorityFilter = 'all';
    let watchlistAddMode = 'anilist';
    let watchlistAniListDebounceTimer = null;
    let watchlistAniListSearchResults = [];
    let watchlistAniListSearchSeq = 0;
    let watchlistEditingNoteId = null;
    const _watchlistQuickPayloads = new Map();
    let _watchlistQuickSeq = 0;

    function normalizeWatchlistTitle(title) {
      const base = String(title || '')
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '');
      try {
        return base.replace(/[^\p{L}\p{N}]+/gu, '').trim();
      } catch (_) {
        return base.replace(/[^a-z0-9\u00c0-\u024f\u0400-\u04ff\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]+/g, '').trim();
      }
    }

    function getWatchlistArray() {
      if (!userExtras || typeof userExtras !== 'object') return [];
      if (!Array.isArray(userExtras.watchlist)) userExtras.watchlist = [];
      return userExtras.watchlist;
    }

    function findWatchlistEntry(title, anilistId = null) {
      const list = getWatchlistArray();
      const targetAl = Number(anilistId);
      const norm = normalizeWatchlistTitle(title);
      return list.find(item => {
        if (!item) return false;
        if (targetAl > 0 && Number(item.anilistId) === targetAl) return true;
        if (norm && normalizeWatchlistTitle(item.title) === norm) return true;
        if (norm && item.englishTitle && normalizeWatchlistTitle(item.englishTitle) === norm) return true;
        return false;
      }) || null;
    }

    function isTitleInWatchlist(title, anilistId = null) {
      return Boolean(findWatchlistEntry(title, anilistId));
    }

    function findMatchingLibraryAnime(title, englishTitle = '') {
      if (!Array.isArray(libraryCatalog) || libraryCatalog.length === 0) return null;
      const n1 = normalizeWatchlistTitle(title);
      const n2 = normalizeWatchlistTitle(englishTitle);
      if (!n1 && !n2) return null;
      return libraryCatalog.find(a => {
        if (!a) return false;
        const lt = normalizeWatchlistTitle(a.title);
        const le = normalizeWatchlistTitle(a.englishTitle || a.titleEnglish || '');
        const li = normalizeWatchlistTitle(a.id);
        return (n1 && (lt === n1 || le === n1 || li === n1)) ||
               (n2 && (lt === n2 || le === n2 || li === n2));
      }) || null;
    }

    function updateWatchlistBadgeCount() {
      const count = getWatchlistArray().length;
      const tabBadge = document.getElementById('badgeCountWatchlist');
      const headerBadge = document.getElementById('watchlistHeaderCount');
      if (tabBadge) tabBadge.textContent = String(count);
      if (headerBadge) headerBadge.textContent = t('catalog.series_count', { count });
    }

    function toggleWatchlistAddPanel(forceState) {
      const panel = document.getElementById('watchlistAddPanel');
      const btn = document.getElementById('watchlistToggleAddBtn');
      if (!panel) return;
      const shouldOpen = typeof forceState === 'boolean' ? forceState : panel.classList.contains('hidden');
      panel.classList.toggle('hidden', !shouldOpen);
      if (btn) {
        btn.innerHTML = shouldOpen
          ? `<span>✕</span> ${escapeHtmlStr(t('watchlist.btn_close_panel'))}`
          : `<span>+</span> ${escapeHtmlStr(t('watchlist.btn_add_panel'))}`;
      }
      if (shouldOpen) {
        switchWatchlistAddMode(watchlistAddMode || 'anilist');
        const focusId = watchlistAddMode === 'manual' ? 'wlManualTitle' : 'watchlistAniListInput';
        setTimeout(() => {
          const el = document.getElementById(focusId);
          if (el) el.focus();
        }, 40);
      }
    }

    function switchWatchlistAddMode(mode) {
      watchlistAddMode = mode === 'manual' ? 'manual' : 'anilist';
      const alBox = document.getElementById('wlAddModeAniList');
      const manBox = document.getElementById('wlAddModeManual');
      const alBtn = document.getElementById('wlModeAniListBtn');
      const manBtn = document.getElementById('wlModeManualBtn');
      if (alBox) alBox.classList.toggle('hidden', watchlistAddMode !== 'anilist');
      if (manBox) manBox.classList.toggle('hidden', watchlistAddMode !== 'manual');
      if (alBtn) {
        alBtn.className = watchlistAddMode === 'anilist'
          ? 'min-h-[32px] px-3 py-1 rounded-lg text-xs font-semibold bg-accent text-zinc-950 transition'
          : 'min-h-[32px] px-3 py-1 rounded-lg text-xs font-medium ash-btn-secondary text-zinc-300 transition';
      }
      if (manBtn) {
        manBtn.className = watchlistAddMode === 'manual'
          ? 'min-h-[32px] px-3 py-1 rounded-lg text-xs font-semibold bg-accent text-zinc-950 transition'
          : 'min-h-[32px] px-3 py-1 rounded-lg text-xs font-medium ash-btn-secondary text-zinc-300 transition';
      }
    }

    function openManualWatchlistWithTitle(prefillTitle) {
      toggleWatchlistAddPanel(true);
      switchWatchlistAddMode('manual');
      const inp = document.getElementById('wlManualTitle');
      if (inp) {
        inp.value = String(prefillTitle || '').trim();
        inp.focus();
      }
    }

    function setWatchlistPriorityFilter(priority) {
      watchlistPriorityFilter = ['all', 'high', 'normal', 'low'].includes(priority) ? priority : 'all';
      document.querySelectorAll('#watchlistPriorityFilters .wl-prio-btn').forEach(btn => {
        const isActive = btn.dataset.wlPriority === watchlistPriorityFilter;
        btn.className = isActive
          ? 'wl-prio-btn min-h-[32px] px-2.5 py-1 rounded-lg text-[11px] font-bold bg-accent text-zinc-950 transition'
          : 'wl-prio-btn min-h-[32px] px-2.5 py-1 rounded-lg text-[11px] font-medium ash-btn-secondary text-zinc-300 transition';
      });
      renderWatchlistSection();
    }

    function handleWatchlistAniListInput(val) {
      if (watchlistAniListDebounceTimer) clearTimeout(watchlistAniListDebounceTimer);
      const q = String(val || '').trim();
      const box = document.getElementById('watchlistAniListResults');
      if (q.length < 2) {
        watchlistAniListSearchSeq++;
        watchlistAniListSearchResults = [];
        if (box) {
          box.innerHTML = `<div class="col-span-full text-[11px] text-zinc-500 py-1">${escapeHtmlStr(t('watchlist.search_hint'))}</div>`;
        }
        return;
      }
      watchlistAniListDebounceTimer = setTimeout(() => {
        searchAniListForWatchlist(false);
      }, 340);
    }

    async function searchAniListForWatchlist(isExplicit = false) {
      const inp = document.getElementById('watchlistAniListInput');
      const box = document.getElementById('watchlistAniListResults');
      if (!inp || !box) return;
      const q = String(inp.value || '').trim();
      if (q.length < 2) {
        if (isExplicit) showFloatingToast(t('watchlist.search_min2'));
        return;
      }
      const reqId = ++watchlistAniListSearchSeq;
      box.innerHTML = `<div class="col-span-full text-[11px] text-zinc-400 py-2 inline-flex items-center gap-1.5">${renderIcon('search', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('watchlist.searching'))}</div>`;
      try {
        const res = await apiFetch('/api/anilist/search?q=' + encodeURIComponent(q) + '&limit=8');
        if (reqId !== watchlistAniListSearchSeq) return;
        const data = await res.json().catch(() => ({}));
        if (reqId !== watchlistAniListSearchSeq) return;
        if (!res.ok || data.status === 'offline') {
          watchlistAniListSearchResults = [];
          box.innerHTML = `
            <div class="col-span-full rounded-xl bg-amber-950/30 border border-amber-800/60 p-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-200">
              <span>${renderIcon('radio', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('watchlist.search_offline'))}</span>
              <button type="button" data-prefill="${escapeHtmlStr(q)}" onclick="openManualWatchlistWithTitle(this.dataset.prefill)" class="min-h-[30px] px-2.5 py-1 rounded-lg ash-btn-primary text-[11px] font-semibold whitespace-nowrap">${renderIcon('edit', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('watchlist.add_manual_btn'))}</button>
            </div>
          `;
          return;
        }
        const items = Array.isArray(data.items) ? data.items : [];
        watchlistAniListSearchResults = items;
        if (items.length === 0) {
          box.innerHTML = `
            <div class="col-span-full rounded-xl bg-zinc-900/70 border border-zinc-800 p-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
              <span>${escapeHtmlStr(t('watchlist.search_no_results', { query: q }))}</span>
              <button type="button" data-prefill="${escapeHtmlStr(q)}" onclick="openManualWatchlistWithTitle(this.dataset.prefill)" class="min-h-[30px] px-2.5 py-1 rounded-lg ash-btn-secondary text-[11px] font-medium whitespace-nowrap">${renderIcon('edit', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('watchlist.add_manual_alt_btn'))}</button>
            </div>
          `;
          return;
        }
        renderWatchlistAniListResults();
      } catch (e) {
        if (reqId !== watchlistAniListSearchSeq) return;
        watchlistAniListSearchResults = [];
        box.innerHTML = `
          <div class="col-span-full rounded-xl bg-amber-950/30 border border-amber-800/60 p-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-200">
            <span>${renderIcon('radio', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('watchlist.search_net_err'))}</span>
            <button type="button" data-prefill="${escapeHtmlStr(q)}" onclick="openManualWatchlistWithTitle(this.dataset.prefill)" class="min-h-[30px] px-2.5 py-1 rounded-lg ash-btn-primary text-[11px] font-semibold whitespace-nowrap">${renderIcon('edit', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('watchlist.add_manual_btn'))}</button>
          </div>
        `;
      }
    }

    function renderWatchlistAniListResults() {
      const box = document.getElementById('watchlistAniListResults');
      if (!box) return;
      if (!Array.isArray(watchlistAniListSearchResults) || watchlistAniListSearchResults.length === 0) return;
      box.innerHTML = watchlistAniListSearchResults.map((item, idx) => {
        const alreadyIn = isTitleInWatchlist(item.title, item.anilistId);
        const inLib = Boolean(findMatchingLibraryAnime(item.title, item.englishTitle));
        const safeCover = sanitizeHttpOrLocalUrl(item.coverImage || '', '');
        const metaParts = [
          item.year ? String(item.year) : '',
          item.totalEpisodes ? t('watchlist.eps_short', { count: item.totalEpisodes }) : '',
          item.score ? `★ ${item.score}` : '',
          item.format || ''
        ].filter(Boolean).join(' • ');
        return `
          <div class="rounded-xl bg-[#12141A] border border-zinc-800 p-2.5 flex items-center justify-between gap-2.5 min-w-0">
            <div class="flex items-center gap-2.5 min-w-0">
              ${safeCover
                ? `<img src="${escapeHtmlStr(safeCover)}" alt="${escapeHtmlStr(item.title)}" class="w-11 h-16 rounded-lg object-cover bg-zinc-900 shrink-0">`
                : `<div class="w-11 h-16 rounded-lg bg-zinc-800 border border-zinc-700 flex items-center justify-center text-xs font-bold text-zinc-400 shrink-0">${escapeHtmlStr((item.title || 'A').slice(0, 2).toUpperCase())}</div>`}
              <div class="min-w-0 space-y-0.5">
                <div class="font-bold text-white text-xs truncate" title="${escapeHtmlStr(item.title)}">${escapeHtmlStr(item.title)}</div>
                ${metaParts ? `<div class="text-[10px] text-zinc-400 truncate">${escapeHtmlStr(metaParts)}</div>` : ''}
                <div class="flex flex-wrap gap-1 pt-0.5">
                  ${inLib ? `<span class="px-1.5 py-0.5 rounded bg-emerald-950/70 border border-emerald-800/60 text-emerald-300 text-[9px] font-semibold">${escapeHtmlStr(t('watchlist.in_library_tag'))}</span>` : ''}
                  ${(item.genres || []).slice(0, 2).map(g => `<span class="px-1.5 py-0.5 rounded bg-zinc-800/90 text-zinc-400 text-[9px]">${escapeHtmlStr(g)}</span>`).join('')}
                </div>
              </div>
            </div>
            <button type="button" onclick="addAniListResultToWatchlist(${idx})" ${alreadyIn ? 'disabled' : ''} class="min-h-[32px] px-2.5 py-1 rounded-lg text-[11px] font-semibold whitespace-nowrap shrink-0 transition ${alreadyIn ? 'bg-emerald-950/60 border border-emerald-800/70 text-emerald-300 cursor-default' : 'ash-btn-primary'}">
              ${alreadyIn ? escapeHtmlStr(t('watchlist.in_list_check')) : `${renderIcon('pin', 'w-3 h-3')} ${escapeHtmlStr(t('watchlist.add_short_btn'))}`}
            </button>
          </div>
        `;
      }).join('');
    }

    function addAniListResultToWatchlist(idx) {
      const item = watchlistAniListSearchResults[idx];
      if (!item) return;
      const prioSel = document.getElementById('watchlistQuickPriority');
      const priority = prioSel ? prioSel.value : 'normal';
      addItemToWatchlist({
        anilistId: item.anilistId || null,
        title: item.title,
        englishTitle: item.englishTitle || '',
        coverImage: item.coverImage || '',
        genres: Array.isArray(item.genres) ? item.genres : [],
        totalEpisodes: item.totalEpisodes || null,
        year: item.year || null,
        score: item.score || null,
        format: item.format || '',
        status: item.status || '',
        priority,
        note: '',
        source: 'anilist'
      });
      renderWatchlistAniListResults();
    }

    function addItemToWatchlist(rawItem, opts = {}) {
      const title = String(rawItem?.title || '').trim().slice(0, 200);
      if (!title) {
        if (!opts.silent) showFloatingToast(t('watchlist.invalid_title'));
        return { added: false, duplicate: false, item: null };
      }
      const list = getWatchlistArray();
      const rawAl = Number(rawItem?.anilistId);
      const anilistId = Number.isInteger(rawAl) && rawAl > 0 ? rawAl : null;
      const existing = findWatchlistEntry(title, anilistId);
      if (existing) {
        if (!opts.silent) showFloatingToast(t('watchlist.already_in_list', { title: existing.title }), 3000, 'pin');
        return { added: false, duplicate: true, item: existing };
      }
      const priority = ['high', 'normal', 'low'].includes(String(rawItem?.priority || '').toLowerCase())
        ? String(rawItem.priority).toLowerCase()
        : 'normal';
      const genres = Array.isArray(rawItem?.genres)
        ? rawItem.genres.map(g => String(g || '').trim().slice(0, 40)).filter(Boolean).slice(0, 8)
        : [];
      const totalEpsNum = Number(rawItem?.totalEpisodes);
      const totalEpisodes = Number.isFinite(totalEpsNum) && totalEpsNum > 0 && totalEpsNum <= 5000 ? Math.floor(totalEpsNum) : null;
      const yearNum = Number(rawItem?.year);
      const year = Number.isFinite(yearNum) && yearNum >= 1900 && yearNum <= 2100 ? Math.floor(yearNum) : null;
      const scoreNum = Number(rawItem?.score);
      const score = Number.isFinite(scoreNum) && scoreNum > 0 && scoreNum <= 100 ? Math.round(scoreNum * 10) / 10 : null;
      const now = Date.now();
      const asciiSlug = normalizeWatchlistTitle(title).replace(/[^a-z0-9]+/g, '').slice(0, 32);
      const randPart = Math.random().toString(36).slice(2, 6);
      const entry = {
        id: anilistId ? `al-${anilistId}` : `wl-${asciiSlug || 'item'}-${now.toString(36)}${randPart}`,
        anilistId,
        title,
        englishTitle: String(rawItem?.englishTitle || '').trim().slice(0, 200),
        coverImage: sanitizeHttpOrLocalUrl(rawItem?.coverImage || '', ''),
        genres,
        totalEpisodes,
        year,
        score,
        format: String(rawItem?.format || '').trim().slice(0, 30),
        status: String(rawItem?.status || '').trim().slice(0, 30),
        priority,
        note: String(rawItem?.note || '').trim().slice(0, 500),
        source: String(rawItem?.source || 'manual').trim().slice(0, 30),
        addedAt: now,
        updatedAt: now
      };
      list.unshift(entry);
      if (list.length > 500) list.length = 500;
      try { localStorage.removeItem('ash_watchlist_cleared_v1'); } catch (_) {}
      saveUserExtras();
      updateWatchlistBadgeCount();
      if (activeStatusFilter === 'watchlist') renderWatchlistSection();
      if (typeof renderHomeNewsStrip === 'function') renderHomeNewsStrip();
      if (typeof renderNewsPage === 'function') renderNewsPage();
      if (!opts.silent) showFloatingToast(t('watchlist.added_toast', { title: entry.title }), 3000, 'pin');
      return { added: true, duplicate: false, item: entry };
    }

    function registerWatchlistQuickPayload(payload) {
      if (_watchlistQuickPayloads.size > 300) {
        const firstKey = _watchlistQuickPayloads.keys().next().value;
        if (firstKey) _watchlistQuickPayloads.delete(firstKey);
      }
      const key = 'wlq_' + (++_watchlistQuickSeq);
      _watchlistQuickPayloads.set(key, payload || {});
      return key;
    }

    function renderQuickWatchlistButtonHtml(payload, variant = 'sm') {
      const title = String(payload?.title || '').trim();
      if (!title) return '';
      const already = isTitleInWatchlist(title, payload?.anilistId || null);
      const key = registerWatchlistQuickPayload(payload);
      if (variant === 'micro') {
        return `<button type="button" data-wl-variant="micro" data-wl-key="${escapeHtmlStr(key)}" onclick="event.stopPropagation(); quickAddWatchlistByKey(this.dataset.wlKey, this)" class="text-[10px] font-medium whitespace-nowrap transition ${already ? 'text-emerald-400' : 'text-zinc-400 hover:text-accent'}" title="${escapeHtmlStr(t('watchlist.quick_add_title'))}">${already ? escapeHtmlStr(t('watchlist.in_list_check')) : `${renderIcon('pin', 'w-3 h-3')} ${escapeHtmlStr(t('watchlist.quick_add_list'))}`}</button>`;
      }
      if (variant === 'compact') {
        return `<button type="button" data-wl-variant="compact" data-wl-key="${escapeHtmlStr(key)}" onclick="event.stopPropagation(); quickAddWatchlistByKey(this.dataset.wlKey, this)" class="px-2.5 py-1 rounded-lg text-[10px] font-semibold whitespace-nowrap transition ${already ? 'bg-emerald-950/60 border border-emerald-800/70 text-emerald-300' : 'ash-btn-secondary text-zinc-200 hover:text-white'}">${already ? escapeHtmlStr(t('watchlist.in_list_check')) : `${renderIcon('pin', 'w-3 h-3')} ${escapeHtmlStr(t('watchlist.quick_tab_name'))}`}</button>`;
      }
      if (variant === 'md') {
        return `<button type="button" data-wl-variant="md" data-wl-key="${escapeHtmlStr(key)}" onclick="event.stopPropagation(); quickAddWatchlistByKey(this.dataset.wlKey, this)" class="min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition ${already ? 'bg-emerald-950/60 border border-emerald-800/70 text-emerald-300' : 'ash-btn-secondary text-zinc-200 hover:text-white'}">${already ? escapeHtmlStr(t('watchlist.in_watchlist_check')) : `${renderIcon('pin', 'w-3 h-3')} ${escapeHtmlStr(t('watchlist.add_to_watchlist_btn'))}`}</button>`;
      }
      return `<button type="button" data-wl-variant="sm" data-wl-key="${escapeHtmlStr(key)}" onclick="event.stopPropagation(); quickAddWatchlistByKey(this.dataset.wlKey, this)" class="min-h-[32px] px-2.5 py-1 rounded-lg text-[11px] font-medium whitespace-nowrap transition ${already ? 'bg-emerald-950/60 border border-emerald-800/70 text-emerald-300' : 'ash-btn-secondary text-zinc-300 hover:text-white'}">${already ? escapeHtmlStr(t('watchlist.in_watchlist_check')) : `${renderIcon('pin', 'w-3 h-3')} ${escapeHtmlStr(t('watchlist.add_to_watchlist_btn'))}`}</button>`;
    }

    function quickAddWatchlistByKey(key, btnEl) {
      const payload = _watchlistQuickPayloads.get(String(key || ''));
      if (!payload) return;
      const res = addItemToWatchlist(payload);
      if (btnEl && (res.added || res.duplicate)) {
        const variant = btnEl.dataset.wlVariant || (btnEl.classList.contains('text-[10px]') && !btnEl.classList.contains('rounded-lg') ? 'micro' : 'sm');
        btnEl.textContent = (variant === 'micro' || variant === 'compact') ? t('watchlist.in_list_check') : t('watchlist.in_watchlist_check');
        if (variant === 'micro') {
          btnEl.classList.remove('text-zinc-400', 'hover:text-accent');
          btnEl.classList.add('text-emerald-400');
        } else {
          btnEl.classList.remove('ash-btn-secondary', 'text-zinc-200', 'text-zinc-300');
          btnEl.classList.add('bg-emerald-950/60', 'border', 'border-emerald-800/70', 'text-emerald-300');
        }
      }
    }

    function submitManualWatchlistItem() {
      const titleEl = document.getElementById('wlManualTitle');
      const prioEl = document.getElementById('wlManualPriority');
      const epsEl = document.getElementById('wlManualEpisodes');
      const genresEl = document.getElementById('wlManualGenres');
      const coverEl = document.getElementById('wlManualCover');
      const noteEl = document.getElementById('wlManualNote');
      const title = String(titleEl?.value || '').trim();
      if (!title) {
        showFloatingToast(t('watchlist.manual_need_title'));
        if (titleEl) titleEl.focus();
        return;
      }
      const genres = String(genresEl?.value || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      const res = addItemToWatchlist({
        title,
        priority: prioEl ? prioEl.value : 'normal',
        totalEpisodes: epsEl && epsEl.value ? Number(epsEl.value) : null,
        genres,
        coverImage: coverEl ? coverEl.value.trim() : '',
        note: noteEl ? noteEl.value.trim() : '',
        source: 'manual'
      });
      if (res.added) {
        if (titleEl) titleEl.value = '';
        if (epsEl) epsEl.value = '';
        if (genresEl) genresEl.value = '';
        if (coverEl) coverEl.value = '';
        if (noteEl) noteEl.value = '';
        renderWatchlistSection();
      }
    }

    function updateWatchlistItemPriority(itemId, newPrio) {
      const list = getWatchlistArray();
      const target = list.find(x => x && x.id === itemId);
      if (!target) return;
      target.priority = ['high', 'normal', 'low'].includes(newPrio) ? newPrio : 'normal';
      target.updatedAt = Date.now();
      saveUserExtras();
      renderWatchlistSection();
    }

    function toggleWatchlistNoteEditor(itemId) {
      watchlistEditingNoteId = (watchlistEditingNoteId === itemId) ? null : itemId;
      renderWatchlistSection();
      if (watchlistEditingNoteId) {
        setTimeout(() => {
          const inp = document.getElementById('wlNoteEditInput_' + watchlistEditingNoteId);
          if (inp) inp.focus();
        }, 30);
      }
    }

    function saveWatchlistItemNote(itemId) {
      const list = getWatchlistArray();
      const target = list.find(x => x && x.id === itemId);
      const inp = document.getElementById('wlNoteEditInput_' + itemId);
      if (!target || !inp) return;
      target.note = String(inp.value || '').trim().slice(0, 500);
      target.updatedAt = Date.now();
      watchlistEditingNoteId = null;
      saveUserExtras();
      renderWatchlistSection();
      showFloatingToast(t('watchlist.note_updated'), 3000, 'edit');
    }

    function removeWatchlistItem(itemId) {
      const list = getWatchlistArray();
      const idx = list.findIndex(x => x && x.id === itemId);
      if (idx === -1) return;
      const removed = list[idx];
      list.splice(idx, 1);
      if (list.length === 0) {
        try { localStorage.setItem('ash_watchlist_cleared_v1', '1'); } catch (_) {}
      }
      if (watchlistEditingNoteId === itemId) watchlistEditingNoteId = null;
      saveUserExtras();
      updateWatchlistBadgeCount();
      renderWatchlistSection();
      if (typeof renderHomeNewsStrip === 'function') renderHomeNewsStrip();
      if (typeof renderNewsPage === 'function') renderNewsPage();
      showFloatingToast(t('watchlist.removed_toast', { title: removed.title }), 3000, 'trash');
    }

    function renderWatchlistSection() {
      const grid = document.getElementById('watchlistGrid');
      updateWatchlistBadgeCount();
      if (!grid) return;
      const allItems = getWatchlistArray();
      const q = String(document.getElementById('watchlistFilterInput')?.value || '').trim().toLowerCase();
      const prioOrder = { high: 0, normal: 1, low: 2 };

      const filtered = allItems.filter(item => {
        if (!item) return false;
        if (watchlistPriorityFilter !== 'all' && (item.priority || 'normal') !== watchlistPriorityFilter) return false;
        if (q) {
          const hay = [
            item.title,
            item.englishTitle,
            item.note,
            ...(Array.isArray(item.genres) ? item.genres : [])
          ].join(' ').toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      }).sort((a, b) => {
        const pa = prioOrder[a.priority || 'normal'] ?? 1;
        const pb = prioOrder[b.priority || 'normal'] ?? 1;
        if (pa !== pb) return pa - pb;
        return Number(b.addedAt || 0) - Number(a.addedAt || 0);
      });

      if (allItems.length === 0) {
        grid.innerHTML = `
          <div class="col-span-full rounded-2xl bg-zinc-950/60 border border-dashed border-zinc-800 p-8 text-center space-y-3">
            <div class="text-2xl">${renderIcon('pin', 'w-3.5 h-3.5')}</div>
            <div class="text-sm font-bold text-white">${escapeHtmlStr(t('watchlist.empty_title'))}</div>
            <p class="text-xs text-zinc-400 max-w-md mx-auto">${escapeHtmlStr(t('watchlist.empty_desc'))}</p>
            <button type="button" onclick="toggleWatchlistAddPanel(true)" class="min-h-[36px] px-4 py-2 rounded-lg ash-btn-primary text-xs font-bold">${escapeHtmlStr(t('watchlist.empty_cta'))}</button>
          </div>
        `;
        return;
      }

      if (filtered.length === 0) {
        grid.innerHTML = `
          <div class="col-span-full rounded-xl bg-zinc-950/60 border border-zinc-800 p-6 text-center text-xs text-zinc-400">
            ${escapeHtmlStr(t('watchlist.filter_empty'))}
          </div>
        `;
        return;
      }

      const prioMeta = {
        high: { label: `<span class="inline-flex items-center gap-1">${renderIcon('dotHigh', 'w-2.5 h-2.5')}<span>${escapeHtmlStr(t('watchlist.prio_high'))}</span></span>`, cls: 'bg-rose-950/70 border-rose-800/70 text-rose-200' },
        normal: { label: `<span class="inline-flex items-center gap-1">${renderIcon('dotMid', 'w-2.5 h-2.5')}<span>${escapeHtmlStr(t('watchlist.prio_normal'))}</span></span>`, cls: 'bg-zinc-900 border-zinc-700 text-zinc-200' },
        low: { label: `<span class="inline-flex items-center gap-1">${renderIcon('dotLow', 'w-2.5 h-2.5')}<span>${escapeHtmlStr(t('watchlist.prio_low'))}</span></span>`, cls: 'bg-zinc-900/70 border-zinc-800 text-zinc-400' }
      };

      grid.innerHTML = filtered.map(item => {
        const safeId = escapeHtmlStr(item.id);
        const safeCover = sanitizeHttpOrLocalUrl(item.coverImage || '', '');
        const pInfo = prioMeta[item.priority] || prioMeta.normal;
        const matchedLib = findMatchingLibraryAnime(item.title, item.englishTitle);
        const isEditing = watchlistEditingNoteId === item.id;
        const metaLine = [
          item.year ? String(item.year) : '',
          item.totalEpisodes ? t('catalog.episode_count', { count: item.totalEpisodes }) : '',
          item.score ? `★ ${item.score}` : ''
        ].filter(Boolean).join(' • ');

        return `
          <article class="rounded-2xl bg-[#12141A] border border-zinc-800/90 hover:border-zinc-700 p-3.5 flex flex-col justify-between gap-3 transition min-w-0">
            <div class="flex gap-3 min-w-0">
              ${safeCover
                ? `<img src="${escapeHtmlStr(safeCover)}" alt="${escapeHtmlStr(item.title)}" loading="lazy" class="w-16 h-24 rounded-xl object-cover bg-zinc-950 border border-zinc-800 shrink-0">`
                : `<div class="w-16 h-24 rounded-xl bg-zinc-900 border border-zinc-800 flex items-center justify-center text-sm font-bold text-zinc-400 shrink-0">${escapeHtmlStr((item.title || 'A').slice(0, 2).toUpperCase())}</div>`}
              <div class="min-w-0 flex-1 space-y-1.5">
                <div class="flex items-start justify-between gap-1.5">
                  <h4 class="text-xs sm:text-sm font-bold text-white leading-snug line-clamp-2" title="${escapeHtmlStr(item.title)}">${escapeHtmlStr(item.title)}</h4>
                  <button type="button" data-wl-id="${safeId}" onclick="removeWatchlistItem(this.dataset.wlId)" aria-label="${escapeHtmlStr(t('watchlist.remove_btn_title'))}" title="${escapeHtmlStr(t('watchlist.remove_btn_title'))}" class="min-h-[26px] min-w-[26px] inline-flex items-center justify-center rounded-md text-zinc-500 hover:text-rose-400 hover:bg-zinc-900 text-xs shrink-0 transition">✕</button>
                </div>
                ${metaLine ? `<div class="text-[10px] font-mono text-zinc-400">${escapeHtmlStr(metaLine)}</div>` : ''}
                <div class="flex flex-wrap items-center gap-1">
                  <span class="px-1.5 py-0.5 rounded border text-[9px] font-semibold ${pInfo.cls}">${pInfo.label}</span>
                  ${matchedLib ? `<span class="px-1.5 py-0.5 rounded bg-emerald-950/70 border border-emerald-800/70 text-emerald-300 text-[9px] font-semibold">${escapeHtmlStr(t('watchlist.in_library_check'))}</span>` : ''}
                  ${(item.genres || []).slice(0, 3).map(g => `<span class="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-400 text-[9px]">${escapeHtmlStr(g)}</span>`).join('')}
                </div>
              </div>
            </div>

            ${isEditing ? `
              <div class="flex items-center gap-1.5">
                <input id="wlNoteEditInput_${safeId}" data-wl-id="${safeId}" type="text" maxlength="500" value="${escapeHtmlStr(item.note || '')}" onkeydown="if(event.key==='Enter'){event.preventDefault(); saveWatchlistItemNote(this.dataset.wlId);}" placeholder="${escapeHtmlStr(t('watchlist.note_ph'))}" class="flex-1 min-w-0 min-h-[32px] bg-zinc-950 border border-zinc-700 focus:border-accent rounded-lg px-2.5 py-1 text-[11px] text-white outline-none">
                <button type="button" data-wl-id="${safeId}" onclick="saveWatchlistItemNote(this.dataset.wlId)" class="min-h-[32px] px-2.5 py-1 rounded-lg ash-btn-primary text-[11px] font-semibold">${escapeHtmlStr(t('watchlist.save_btn'))}</button>
              </div>
            ` : `
              <div class="rounded-lg bg-zinc-950/70 border border-zinc-800/80 px-2.5 py-1.5 flex items-start justify-between gap-2 text-[11px]">
                <span class="${item.note ? 'text-zinc-300' : 'text-zinc-500 italic'} line-clamp-2 leading-relaxed">${item.note ? escapeHtmlStr(item.note) : escapeHtmlStr(t('watchlist.no_note'))}</span>
                <button type="button" data-wl-id="${safeId}" onclick="toggleWatchlistNoteEditor(this.dataset.wlId)" class="text-[10px] text-zinc-400 hover:text-accent shrink-0 whitespace-nowrap" title="${escapeHtmlStr(t('watchlist.edit_note_title'))}">${renderIcon('edit', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('watchlist.note_btn'))}</button>
              </div>
            `}

            <div class="flex flex-wrap items-center justify-between gap-1.5 pt-2 border-t border-zinc-800/80">
              <select aria-label="${escapeHtmlStr(t('watchlist.prio_select_aria'))}" data-wl-id="${safeId}" onchange="updateWatchlistItemPriority(this.dataset.wlId, this.value)" class="min-h-[32px] bg-zinc-950 border border-zinc-800 rounded-lg px-2 py-1 text-[10px] text-zinc-200 outline-none focus:border-zinc-600">
                <option value="high" ${item.priority === 'high' ? 'selected' : ''}>${escapeHtmlStr(t('watchlist.prio_high'))}</option>
                <option value="normal" ${(item.priority || 'normal') === 'normal' ? 'selected' : ''}>${escapeHtmlStr(t('watchlist.prio_normal'))}</option>
                <option value="low" ${item.priority === 'low' ? 'selected' : ''}>${escapeHtmlStr(t('watchlist.prio_low'))}</option>
              </select>
              <div class="flex items-center gap-1.5">
                ${matchedLib
                  ? `<button type="button" data-anime-id="${escapeHtmlStr(matchedLib.id)}" onclick="openSeriesDetail(this.dataset.animeId)" class="min-h-[32px] px-2.5 py-1 rounded-lg bg-emerald-950/70 hover:bg-emerald-900/80 border border-emerald-700/70 text-emerald-200 text-[11px] font-semibold whitespace-nowrap transition">${renderIcon('play', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('watchlist.open_in_lib_btn'))}</button>`
                  : `<button type="button" data-wl-title="${escapeHtmlStr(item.title)}" onclick="openAniListSearch(this.dataset.wlTitle)" class="min-h-[32px] px-2.5 py-1 rounded-lg ash-btn-primary text-[11px] font-semibold whitespace-nowrap">${renderIcon('external', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('anilist.search_anilist_btn'))}</button>`}
              </div>
            </div>
          </article>
        `;
      }).join('');
    }
    /* =========================================================================
     * 6. GITHUB-STYLE ANNUAL WATCH HEATMAP & STREAK RECORD
     * ========================================================================= */
    function getLocalDateKey(input) {
      const d = input instanceof Date ? input : new Date(input || Date.now());
      if (Number.isNaN(d.getTime())) return '';
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    }

    function mergeWatchActivityLogs(existingLog, incomingLog) {
      const dateRe = /^\d{4}-\d{2}-\d{2}$/;
      const out = {};
      const absorb = (src) => {
        if (!src || typeof src !== 'object') return;
        Object.entries(src).forEach(([k, v]) => {
          if (!dateRe.test(k)) return;
          let eps = 0;
          let secs = 0;
          if (v && typeof v === 'object') {
            eps = Math.max(0, Math.min(500, Math.floor(Number(v.episodes) || 0)));
            secs = Math.max(0, Math.min(86400 * 4, Math.floor(Number(v.seconds) || 0)));
          } else if (typeof v === 'number' && v > 0) {
            eps = Math.max(0, Math.min(500, Math.floor(v)));
            secs = eps * 1420;
          }
          if (eps <= 0 && secs <= 0) return;
          if (!out[k]) {
            out[k] = { episodes: eps, seconds: secs };
          } else {
            out[k] = {
              episodes: Math.max(out[k].episodes, eps),
              seconds: Math.max(out[k].seconds, secs)
            };
          }
        });
      };
      absorb(existingLog);
      absorb(incomingLog);
      const keys = Object.keys(out).sort();
      if (keys.length > 800) {
        keys.slice(0, keys.length - 800).forEach(oldK => delete out[oldK]);
      }
      return out;
    }

    function recordWatchActivity(epDelta = 1, secDelta = 1420) {
      const dayKey = getLocalDateKey(Date.now());
      if (!dayKey) return;
      if (!userExtras || typeof userExtras !== 'object') return;
      if (!userExtras.watchActivityLog || typeof userExtras.watchActivityLog !== 'object') {
        userExtras.watchActivityLog = {};
      }
      const prev = userExtras.watchActivityLog[dayKey] || { episodes: 0, seconds: 0 };
      const addEp = Math.max(0, Math.floor(Number(epDelta) || 0));
      const addSec = Math.max(0, Math.floor(Number(secDelta) || 0));
      if (addEp <= 0 && addSec <= 0) return;
      userExtras.watchActivityLog[dayKey] = {
        episodes: Math.min(500, (Number(prev.episodes) || 0) + addEp),
        seconds: Math.min(86400 * 4, (Number(prev.seconds) || 0) + addSec)
      };
      saveUserExtras();
      const statsModal = document.getElementById('statsCollectionsModal');
      if (statsModal && !statsModal.classList.contains('hidden')) {
        renderWatchHeatmap();
      }
    }

    function getEffectiveWatchActivityMap() {
      const logged = mergeWatchActivityLogs(userExtras?.watchActivityLog, null);
      const backfilled = {};
      const animesMap = watchHistory?.animes || {};
      Object.values(animesMap).forEach(animeStore => {
        const eps = animeStore?.episodes || {};
        Object.values(eps).forEach(ep => {
          if (!ep || !ep.lastUpdated) return;
          const sec = ep.completed ? Number(ep.duration || 1420) : Number(ep.currentTime || 0);
          if (!ep.completed && sec < 180) return;
          const dayKey = getLocalDateKey(Number(ep.lastUpdated));
          if (!dayKey) return;
          if (!backfilled[dayKey]) backfilled[dayKey] = { episodes: 0, seconds: 0 };
          if (ep.completed) backfilled[dayKey].episodes += 1;
          backfilled[dayKey].seconds += Math.max(0, Math.round(sec));
        });
      });
      return mergeWatchActivityLogs(logged, backfilled);
    }

    function _parseDateKeyToUtcMs(key) {
      const parts = String(key || '').split('-');
      if (parts.length !== 3) return NaN;
      return Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    }

    function _utcMsToDateKey(ms) {
      const d = new Date(ms);
      const y = d.getUTCFullYear();
      const m = String(d.getUTCMonth() + 1).padStart(2, '0');
      const day = String(d.getUTCDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    }

    function getHeatmapIntensityLevel(entry) {
      if (!entry) return 0;
      const eps = Number(entry.episodes) || 0;
      const mins = (Number(entry.seconds) || 0) / 60;
      if (eps <= 0 && mins < 3) return 0;
      if (eps >= 6 || mins >= 150) return 4;
      if (eps >= 4 || mins >= 90) return 3;
      if (eps >= 2 || mins >= 40) return 2;
      return 1;
    }

    function computeWatchStreaks(dayMap, referenceDate = new Date()) {
      const DAY_MS = 86400000;
      const activeKeySet = new Set();
      Object.entries(dayMap || {}).forEach(([k, v]) => {
        if (getHeatmapIntensityLevel(v) > 0 && !Number.isNaN(_parseDateKeyToUtcMs(k))) {
          activeKeySet.add(k);
        }
      });

      const sortedUtcDays = Array.from(activeKeySet)
        .map(k => _parseDateKeyToUtcMs(k))
        .filter(Number.isFinite)
        .sort((a, b) => a - b);

      let longestStreak = 0;
      let running = 0;
      let prevMs = null;
      sortedUtcDays.forEach(ms => {
        if (prevMs !== null && (ms - prevMs) === DAY_MS) {
          running += 1;
        } else {
          running = 1;
        }
        if (running > longestStreak) longestStreak = running;
        prevMs = ms;
      });

      const todayKey = getLocalDateKey(referenceDate);
      const todayUtc = _parseDateKeyToUtcMs(todayKey);
      let cursorUtc = activeKeySet.has(todayKey)
        ? todayUtc
        : (activeKeySet.has(_utcMsToDateKey(todayUtc - DAY_MS)) ? (todayUtc - DAY_MS) : null);

      let currentStreak = 0;
      while (cursorUtc !== null && activeKeySet.has(_utcMsToDateKey(cursorUtc))) {
        currentStreak += 1;
        cursorUtc -= DAY_MS;
      }

      const yearStartUtc = todayUtc - 364 * DAY_MS;
      let activeDaysLastYear = 0;
      sortedUtcDays.forEach(ms => {
        if (ms >= yearStartUtc && ms <= todayUtc) activeDaysLastYear += 1;
      });

      return {
        currentStreak,
        longestStreak,
        activeDaysLastYear,
        activeDaysTotal: activeKeySet.size
      };
    }

    function formatTurkishHeatmapDay(dateKey, entry) {
      const trMonths = t('date.months_short').split(',');
      const parts = String(dateKey || '').split('-');
      const label = parts.length === 3
        ? `${Number(parts[2])} ${trMonths[Number(parts[1]) - 1] || ''} ${parts[0]}`
        : dateKey;
      const eps = Number(entry?.episodes) || 0;
      const mins = Math.round((Number(entry?.seconds) || 0) / 60);
      if (eps <= 0 && mins < 3) {
        return t('stats.heatmap_none', { date: label });
      }
      const epText = eps > 0 ? t('stats.heatmap_eps', { count: eps }) : t('stats.heatmap_partial');
      const minText = mins > 0 ? t('stats.heatmap_mins', { mins }) : '';
      return `${label} • ${epText}${minText}`;
    }

    function setHeatmapHoverStatus(text) {
      const el = document.getElementById('heatmapHoverStatus');
      if (el) el.textContent = text;
    }

    function renderWatchHeatmap() {
      const container = document.getElementById('watchHeatmapContainer');
      const curEl = document.getElementById('statsCurrentStreak');
      const maxEl = document.getElementById('statsLongestStreak');
      const actEl = document.getElementById('statsActiveDays');
      if (!container) return;

      const dayMap = getEffectiveWatchActivityMap();
      const now = new Date();
      const streaks = computeWatchStreaks(dayMap, now);
      if (curEl) curEl.textContent = t('date.days_count', { days: streaks.currentStreak });
      if (maxEl) maxEl.textContent = t('date.days_count', { days: streaks.longestStreak });
      if (actEl) actEl.textContent = t('date.days_count', { days: streaks.activeDaysLastYear });

      const DAY_MS = 86400000;
      const todayKey = getLocalDateKey(now);
      const todayUtc = _parseDateKeyToUtcMs(todayKey);
      // Monday = 0 ... Sunday = 6
      const todayDow = (new Date(todayUtc).getUTCDay() + 6) % 7;
      const currentWeekMondayUtc = todayUtc - todayDow * DAY_MS;
      const totalWeeks = 53;
      const gridStartUtc = currentWeekMondayUtc - (totalWeeks - 1) * 7 * DAY_MS;
      const trMonths = t('date.months_short').split(',');

      const monthLabels = [];
      let lastMonth = -1;
      let lastLabelWeek = -99;
      for (let w = 0; w < totalWeeks; w++) {
        const weekMon = new Date(gridStartUtc + w * 7 * DAY_MS);
        const m = weekMon.getUTCMonth();
        if (m !== lastMonth && (w === 0 || weekMon.getUTCDate() <= 7) && (w - lastLabelWeek >= 3)) {
          monthLabels.push({ week: w, label: trMonths[m] });
          lastMonth = m;
          lastLabelWeek = w;
        }
      }

      const monthCellsHtml = [];
      for (let w = 0; w < totalWeeks; w++) {
        const found = monthLabels.find(x => x.week === w);
        monthCellsHtml.push(`<span class="text-[9px] text-zinc-500 leading-none overflow-visible whitespace-nowrap shrink-0" style="width:11px;">${found ? found.label : ''}</span>`);
      }

      const columnsHtml = [];
      for (let w = 0; w < totalWeeks; w++) {
        const colCells = [];
        for (let r = 0; r < 7; r++) {
          const cellUtc = gridStartUtc + (w * 7 + r) * DAY_MS;
          if (cellUtc > todayUtc) {
            colCells.push('<span class="inline-block w-[11px] h-[11px] opacity-0 pointer-events-none" aria-hidden="true"></span>');
            continue;
          }
          const key = _utcMsToDateKey(cellUtc);
          const entry = dayMap[key] || null;
          const level = getHeatmapIntensityLevel(entry);
          const summary = formatTurkishHeatmapDay(key, entry);
          colCells.push(
            `<button type="button" class="ash-heatmap-cell" data-level="${level}" data-date="${key}" data-summary="${escapeHtmlStr(summary)}" title="${escapeHtmlStr(summary)}" aria-label="${escapeHtmlStr(summary)}" onmouseenter="setHeatmapHoverStatus(this.dataset.summary)" onfocus="setHeatmapHoverStatus(this.dataset.summary)" onclick="setHeatmapHoverStatus(this.dataset.summary)"></button>`
          );
        }
        columnsHtml.push(`<div class="flex flex-col gap-[3px]">${colCells.join('')}</div>`);
      }

      container.innerHTML = `
        <div class="inline-flex flex-col gap-1.5 min-w-max pr-2">
          <div class="flex items-center gap-[3px] pl-[26px]">${monthCellsHtml.join('')}</div>
          <div class="flex items-start gap-1.5">
            <div class="flex flex-col justify-between text-[9px] text-zinc-500 font-mono h-[95px] py-[1px] w-5 shrink-0 select-none">
              <span>${escapeHtmlStr(t('date.wd_mon'))}</span>
              <span>${escapeHtmlStr(t('date.wd_wed'))}</span>
              <span>${escapeHtmlStr(t('date.wd_fri'))}</span>
            </div>
            <div class="flex items-start gap-[3px]">${columnsHtml.join('')}</div>
          </div>
        </div>
      `;
      if (typeof container.scrollWidth === 'number') {
        container.scrollLeft = container.scrollWidth;
      }
    }

    /* =========================================================================
     * 7. SERIES DETAIL VIEW + MISSING EPISODES BRIDGE
     * ========================================================================= */
    let currentSeriesDetailAnime = null;
    let _seriesDetailSeasonFilter = 'all';
    let _seriesDetailEpFilter = 'all';
    let _openSeriesDetailReqSeq = 0;

    function _findLocalAnimeByTitle(title, romajiTitle = '') {
      if (typeof findMatchingLibraryAnime === 'function') {
        return findMatchingLibraryAnime(title, romajiTitle);
      }
      if (!Array.isArray(libraryCatalog) || libraryCatalog.length === 0) return null;
      const n1 = normalizeWatchlistTitle(title);
      const n2 = normalizeWatchlistTitle(romajiTitle);
      return libraryCatalog.find(a => {
        if (!a) return false;
        const lt = normalizeWatchlistTitle(a.title);
        const lo = normalizeWatchlistTitle(a.originalTitle || '');
        const li = normalizeWatchlistTitle(a.id);
        return (n1 && (lt === n1 || lo === n1 || li === n1)) ||
               (n2 && (lt === n2 || lo === n2 || li === n2));
      }) || null;
    }

    function _buildSeriesRelationButtonHtml(rel) {
      if (!rel || typeof rel !== 'object') return '';
      const labelMap = {
        SEQUEL: t('series.rel_sequel'),
        PREQUEL: t('series.rel_prequel'),
        SPIN_OFF: t('series.rel_spinoff'),
        SIDE_STORY: t('series.rel_sidestory')
      };
      const tag = labelMap[rel.relationType] || rel.relationType || t('series.rel_related');
      const localMatch = _findLocalAnimeByTitle(rel.title, rel.romajiTitle);
      if (localMatch && !localMatch.filesPurged) {
        return `<button type="button" data-anime-id="${escapeHtmlStr(localMatch.id)}" onclick="openSeriesDetail(this.dataset.animeId)" class="px-3 py-1.5 rounded-lg bg-emerald-950/60 hover:bg-emerald-900/70 border border-emerald-700/60 text-emerald-200 text-xs font-medium inline-flex items-center gap-1.5 transition" title="${escapeHtmlStr(t('series.rel_in_lib_title', { title: localMatch.title }))}">${escapeHtmlStr(t('series.rel_in_lib_btn', { tag, title: rel.title }))}</button>`;
      }
      const queryTitle = rel.romajiTitle || rel.title || '';
      return `<button type="button" data-al-query="${escapeHtmlStr(queryTitle)}" onclick="openAniListSearch(this.dataset.alQuery)" class="px-3 py-1.5 rounded-lg ash-btn-secondary text-xs font-medium text-accent inline-flex items-center gap-1.5 transition" title="${escapeHtmlStr(rel.title)}"><span>${renderIcon('external', 'w-3.5 h-3.5')}</span> ${escapeHtmlStr(t('series.rel_anilist_btn', { tag, title: rel.title }))}</button>`;
    }

    function _resolveResumeEpisodeTarget(anime, episodes) {
      const eps = Array.isArray(episodes)
        ? episodes
        : (Array.isArray(anime.episodes) && anime.episodes.length > 0 ? anime.episodes : (currentEpisodeList || []));
      if (!anime || eps.length === 0) return { episode: null, isResume: false, currentTime: 0, duration: 1420 };
      const animeHist = watchHistory?.animes?.[anime.id];
      const epMap = animeHist?.episodes || {};
      if (animeHist?.lastEpisodeId) {
        const lastEp = eps.find(ep => ep.id === animeHist.lastEpisodeId && !ep.purged);
        if (lastEp) {
          const st = epMap[lastEp.id] || {};
          if (!st.completed) {
            return {
              episode: lastEp,
              isResume: Number(st.currentTime || 0) >= 10,
              currentTime: Number(st.currentTime || 0),
              duration: Number(st.duration || lastEp.duration || 1420)
            };
          }
        }
      }
      const firstUnwatched = eps.find(ep => !ep.purged && !(epMap[ep.id] && epMap[ep.id].completed));
      if (firstUnwatched) {
        const st = epMap[firstUnwatched.id] || {};
        return {
          episode: firstUnwatched,
          isResume: Number(st.currentTime || 0) >= 10,
          currentTime: Number(st.currentTime || 0),
          duration: Number(st.duration || firstUnwatched.duration || 1420)
        };
      }
      const firstPlayable = eps.find(ep => !ep.purged) || eps[0];
      return {
        episode: firstPlayable,
        isResume: false,
        currentTime: 0,
        duration: Number(firstPlayable?.duration || 1420)
      };
    }

    function quickPlayCatalogAnime(animeId) {
      const anime = libraryCatalog.find(a => a.id === animeId) || FALLBACK_ANIMES.find(a => a.id === animeId);
      if (!anime) return;
      const eps = (Array.isArray(anime.episodes) && anime.episodes.length > 0)
        ? anime.episodes
        : (typeof getCachedEpisodesForAnime === 'function' ? getCachedEpisodesForAnime(animeId) : []);
      const target = _resolveResumeEpisodeTarget(anime, eps);
      openAnimeDetails(animeId, target.episode ? target.episode.id : null, true);
    }

    function _getMissingDismissSignature(anime, missingItems, missingSequels) {
      const epsPart = (Array.isArray(missingItems) && missingItems.length > 0)
        ? missingItems.map(m => `${Number(m.seasonNumber || 1)}:${Number(m.episodeNumber || 0)}`).join(',')
        : '';
      const seqPart = (Array.isArray(missingSequels) && missingSequels.length > 0)
        ? missingSequels.map(s => String(s || '').trim().toLowerCase()).sort().join(',')
        : '';
      return `eps:${epsPart}|seq:${seqPart}` || 'none';
    }

    function isSeriesMissingDismissed(anime, missingItems, missingSequels) {
      if (!anime || !userExtras || !userExtras.dismissedMissing || typeof userExtras.dismissedMissing !== 'object') return false;
      const stored = userExtras.dismissedMissing[anime.id];
      if (!stored) return false;
      if (stored === '1' || stored === true) return true;
      const currentSig = _getMissingDismissSignature(anime, missingItems, missingSequels);
      return stored === currentSig;
    }

    function dismissSeriesMissingWarning(animeId) {
      const anime = (animeId ? libraryCatalog.find(a => a.id === animeId) : null) || currentSeriesDetailAnime || currentAnime;
      if (!anime) return;
      const missingItems = (typeof _getMissingEpisodesForAnime === 'function') ? _getMissingEpisodesForAnime(anime) : [];
      const missingSequels = Array.isArray(anime.missing_sequels) ? anime.missing_sequels : [];
      if (!userExtras.dismissedMissing || typeof userExtras.dismissedMissing !== 'object') {
        userExtras.dismissedMissing = {};
      }
      userExtras.dismissedMissing[anime.id] = _getMissingDismissSignature(anime, missingItems, missingSequels);
      saveUserExtras();
      renderSeriesMissingAndRelations(anime);
      const seriesEps = (Array.isArray(anime.episodes) && anime.episodes.length > 0) ? anime.episodes : (currentEpisodeList || []);
      renderSeriesEpisodesList(anime, seriesEps);
      if (currentAnime && currentAnime.id === anime.id && typeof renderWatchMissingSummaryBadge === 'function') {
        const eps = currentEpisodeList || anime.episodes || [];
        const seasons = new Set(eps.map(e => Number(e.seasonNumber || 1)));
        renderWatchMissingSummaryBadge(missingItems, seasons.size > 1);
      }
      showFloatingToast(t('series.missing_hidden_toast'));
    }

    function restoreSeriesMissingWarning(animeId) {
      const anime = (animeId ? libraryCatalog.find(a => a.id === animeId) : null) || currentSeriesDetailAnime || currentAnime;
      if (!anime || !userExtras?.dismissedMissing) return;
      delete userExtras.dismissedMissing[anime.id];
      saveUserExtras();
      renderSeriesMissingAndRelations(anime);
      const seriesEps = (Array.isArray(anime.episodes) && anime.episodes.length > 0) ? anime.episodes : (currentEpisodeList || []);
      renderSeriesEpisodesList(anime, seriesEps);
      if (currentAnime && currentAnime.id === anime.id && typeof renderWatchMissingSummaryBadge === 'function') {
        const missingItems = (typeof _getMissingEpisodesForAnime === 'function') ? _getMissingEpisodesForAnime(anime) : [];
        const eps = currentEpisodeList || anime.episodes || [];
        const seasons = new Set(eps.map(e => Number(e.seasonNumber || 1)));
        renderWatchMissingSummaryBadge(missingItems, seasons.size > 1);
      }
      showFloatingToast(t('series.missing_shown_toast'));
    }

    let _seriesDetailTab = 'episodes';
    let _seriesSubSearchTimer = null;
    let _seriesSubSearchReqSeq = 0;

    function _cloneAnimeForDetail(source) {
      if (!source || typeof source !== 'object') return null;
      const copy = Object.assign({}, source);
      if (source.descriptions && typeof source.descriptions === 'object') {
        copy.descriptions = Object.assign({}, source.descriptions);
      }
      if (Array.isArray(source.episodes)) {
        copy.episodes = source.episodes.map(ep => (ep && typeof ep === 'object') ? Object.assign({}, ep) : ep);
      }
      return copy;
    }

    function _applyEnrichedDataToSeriesObj(targetAnime, data) {
      if (!targetAnime || !data || typeof data !== 'object') return false;
      if (data.descriptions && typeof data.descriptions === 'object') {
        targetAnime.descriptions = Object.assign({}, targetAnime.descriptions || {}, data.descriptions);
      } else if (data.description) {
        targetAnime.descriptions = Object.assign({}, targetAnime.descriptions || {}, { en: data.description });
      }
      if (data.cachedPosterUrl) {
        targetAnime.coverImage = data.cachedPosterUrl;
      }
      const titlesMap = data.episodeTitles || {};
      if (Array.isArray(targetAnime.episodes) && Object.keys(titlesMap).length > 0) {
        targetAnime.episodes = targetAnime.episodes.map(ep => {
          if (!ep || typeof ep !== 'object') return ep;
          const epKey = String(ep.episodeNumber || '');
          const epName = titlesMap[epKey];
          if (epName && isGenericEpisodeTitle(ep.title)) {
            return Object.assign({}, ep, { title: epName });
          }
          return ep;
        });
      }
      return true;
    }

    async function openSeriesDetail(animeId, opts = {}) {
      const reqSeq = ++_openSeriesDetailReqSeq;
      const libMatch = Array.isArray(libraryCatalog) ? libraryCatalog.find(a => a.id === animeId) : null;
      const fallbackMatch = !libMatch && Array.isArray(FALLBACK_ANIMES) ? FALLBACK_ANIMES.find(a => a.id === animeId) : null;
      const sourceAnime = libMatch || fallbackMatch;
      if (!sourceAnime) return;

      let anime = _cloneAnimeForDetail(sourceAnime);

      // Navigate & flush/pause any active player BEFORE switching currentAnime to the series detail target
      navigateTo('series', { animeId: anime.id, skipHistory: Boolean(opts?.skipHistory) });
      if (currentEpisode && (!currentAnime || currentAnime.id !== anime.id)) {
        currentEpisode = null;
        if (typeof _activePlaybackSession !== 'undefined') {
          _activePlaybackSession = { animeId: null, episodeId: null, loading: false };
        }
      }

      currentSeriesDetailAnime = anime;
      currentAnime = anime;
      _seriesDetailSeasonFilter = 'all';
      _seriesDetailEpFilter = 'all';
      _seriesDetailTab = 'episodes';

      const subInp = document.getElementById('seriesSubSearchInput');
      if (subInp) subInp.value = '';
      const subClearBtn = document.getElementById('seriesSubSearchClearBtn');
      if (subClearBtn) subClearBtn.classList.add('hidden');
      const subWrap = document.getElementById('seriesSubSearchResultsWrap');
      if (subWrap) subWrap.classList.add('hidden');

      const cachedEps = (Array.isArray(anime.episodes) && anime.episodes.length > 0)
        ? anime.episodes
        : (typeof getCachedEpisodesForAnime === 'function' ? (getCachedEpisodesForAnime(animeId) || []) : []);
      currentEpisodeList = Array.isArray(cachedEps) ? cachedEps : [];

      renderSeriesDetailPage();

      if (window.location.protocol === 'file:') return;

      const detailPromise = (async () => {
        try {
          const res = await apiFetch('/api/anime?id=' + encodeURIComponent(animeId));
          if (!res.ok) return null;
          const detail = await res.json();
          return (detail && typeof detail === 'object') ? detail : null;
        } catch (_) {
          return null;
        }
      })();

      const enrichPromise = _loadEnrichedAnimeData(animeId);

      const [detailRes, enrichRes] = await Promise.allSettled([detailPromise, enrichPromise]);
      if (reqSeq !== _openSeriesDetailReqSeq || !currentSeriesDetailAnime || currentSeriesDetailAnime.id !== animeId) return;

      const detail = detailRes.status === 'fulfilled' ? detailRes.value : null;
      const enrichData = enrichRes.status === 'fulfilled' ? enrichRes.value : null;
      let needsRender = false;

      if (detail) {
        anime = _cloneAnimeForDetail(Object.assign({}, anime, detail));
        if (Array.isArray(detail.episodes) && detail.episodes.length > 0) {
          currentEpisodeList = anime.episodes;
          if (typeof saveCachedEpisodesForAnime === 'function') {
            saveCachedEpisodesForAnime(animeId, anime.episodes);
          }
        }
        needsRender = true;
      }

      if (enrichData) {
        _applyEnrichedDataToSeriesObj(anime, enrichData);
        const titlesMap = enrichData.episodeTitles || {};
        if (Array.isArray(currentEpisodeList) && currentEpisodeList.length > 0 && Object.keys(titlesMap).length > 0) {
          currentEpisodeList = currentEpisodeList.map(ep => {
            if (!ep || typeof ep !== 'object') return ep;
            const epName = titlesMap[String(ep.episodeNumber || '')];
            return (epName && isGenericEpisodeTitle(ep.title)) ? Object.assign({}, ep, { title: epName }) : ep;
          });
        }
        needsRender = true;
      }

      if (needsRender) {
        currentSeriesDetailAnime = anime;
        currentAnime = anime;
        const idx = Array.isArray(libraryCatalog) ? libraryCatalog.findIndex(a => a.id === animeId) : -1;
        if (idx !== -1) libraryCatalog[idx] = anime;
        renderSeriesDetailPage();
      }
    }

    function refreshCurrentSeriesDetailView() {
      const page = document.getElementById('page-series');
      if (!page || page.classList.contains('hidden') || !currentSeriesDetailAnime) return;
      const fresh = libraryCatalog.find(a => a.id === currentSeriesDetailAnime.id);
      if (fresh) currentSeriesDetailAnime = fresh;
      renderSeriesDetailPage();
    }

    async function translateSeriesSynopsisWithAi(triggerBtn) {
      const anime = (triggerBtn && triggerBtn.id === 'watchTranslateSynopsisBtn')
        ? (currentAnime || currentSeriesDetailAnime)
        : (currentSeriesDetailAnime || currentAnime);
      if (!anime || window.location.protocol === 'file:') return;
      const btn = triggerBtn || document.getElementById('seriesTranslateSynopsisBtn') || document.getElementById('watchTranslateSynopsisBtn');
      const lang = getCurrentLanguage();
      if (btn) {
        btn.disabled = true;
        btn.textContent = t('series.translating_synopsis');
      }
      try {
        const res = await apiFetch('/api/ai/translate-synopsis', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ animeId: anime.id, lang }),
          timeoutMs: 45000
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          showFloatingToast(t('series.synopsis_translate_err', { error: data.error || res.status }));
          return;
        }
        if (data.descriptions && typeof data.descriptions === 'object') {
          anime.descriptions = Object.assign({}, anime.descriptions || {}, data.descriptions);
          enrichedCacheLocal[anime.id] = Object.assign({}, enrichedCacheLocal[anime.id] || {}, { descriptions: anime.descriptions });
        }
        renderSeriesDetailPage();
        const watchSyn = document.getElementById('watchEpSynopsis');
        if (watchSyn && currentAnime && currentAnime.id === anime.id) {
          watchSyn.textContent = getLocalizedSynopsis(anime) || t('series.no_synopsis');
        }
        const watchBtn = document.getElementById('watchTranslateSynopsisBtn');
        if (watchBtn && currentAnime && currentAnime.id === anime.id) {
          watchBtn.classList.toggle('hidden', !shouldShowSynopsisTranslateBtn(anime));
        }
        showFloatingToast(t('series.synopsis_translated_toast'));
      } catch (err) {
        showFloatingToast(t('series.synopsis_translate_err', { error: err?.message || 'network' }));
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = t('series.translate_synopsis_btn');
        }
      }
    }

    function renderSeriesDetailPage() {
      const anime = currentSeriesDetailAnime;
      if (!anime) return;

      const posterSrc = sanitizeHttpOrLocalUrl(anime.coverImage || ('/api/posters/' + anime.id + '.jpg'), '/api/posters/' + anime.id + '.svg');
      const fallbackSvg = sanitizeHttpOrLocalUrl('/api/posters/' + anime.id + '.svg');

      const bc = document.getElementById('seriesBreadcrumb');
      if (bc) bc.textContent = anime.title || '';

      const bgImg = document.getElementById('seriesHeroBackdrop');
      if (bgImg) {
        bgImg.style.opacity = '';
        bgImg.src = posterSrc;
      }
      const posterEl = document.getElementById('seriesHeroPoster');
      if (posterEl) {
        delete posterEl.dataset.fb;
        posterEl.style.visibility = '';
        posterEl.dataset.fallbackSvg = fallbackSvg;
        posterEl.src = posterSrc;
        posterEl.alt = anime.title || '';
      }

      const titleEl = document.getElementById('seriesHeroTitle');
      if (titleEl) titleEl.textContent = anime.title || '';
      const origEl = document.getElementById('seriesHeroOrigTitle');
      if (origEl) origEl.textContent = (anime.originalTitle && anime.originalTitle !== anime.title) ? anime.originalTitle : '';

      const eps = Array.isArray(anime.episodes) && anime.episodes.length > 0 ? anime.episodes : (currentEpisodeList || []);
      const stats = getAnimeWatchStats(anime.id, anime.totalEpisodes || eps.length);

      const progBadge = document.getElementById('seriesHeroProgressBadge');
      if (progBadge) {
        if (stats.isCompleted) {
          progBadge.textContent = t('catalog.badge_completed');
          progBadge.className = 'px-2 py-0.5 rounded-md border border-accent-subtle bg-accent-subtle text-accent text-[11px] font-semibold';
          progBadge.classList.remove('hidden');
        } else if (stats.watchedCount > 0) {
          progBadge.textContent = t('series.progress_badge', { watched: stats.watchedCount, total: stats.total, pct: stats.percent });
          progBadge.className = 'px-2 py-0.5 rounded-md border border-zinc-700 bg-zinc-900/80 text-zinc-200 text-[11px] font-mono font-semibold';
          progBadge.classList.remove('hidden');
        } else {
          progBadge.classList.add('hidden');
        }
      }

      const metaRow = document.getElementById('seriesHeroMetaRow');
      if (metaRow) {
        const pills = [];
        if (anime.year) pills.push(`<span class="px-2 py-0.5 rounded bg-white/[0.06] border border-white/[0.08] font-mono">${escapeHtmlStr(anime.year)}</span>`);
        if (anime.rating) pills.push(`<span class="px-2 py-0.5 rounded bg-amber-950/50 border border-amber-700/50 text-amber-300 font-semibold">★ ${escapeHtmlStr(anime.rating)}</span>`);
        if (anime.studio && String(anime.studio).trim().toLowerCase() !== 'alcheire') {
          pills.push(`<span class="px-2 py-0.5 rounded bg-white/[0.06] border border-white/[0.08]">${escapeHtmlStr(anime.studio)}</span>`);
        }
        pills.push(`<span class="px-2 py-0.5 rounded bg-white/[0.06] border border-white/[0.08]">${escapeHtmlStr(t('catalog.episode_count', { count: stats.total || eps.length }))}</span>`);
        if (anime.filesPurged) {
          pills.push(`<span class="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-400">${escapeHtmlStr(t('series.archived_pill'))}</span>`);
        } else if (Number(anime.diskSizeMb || 0) > 0) {
          const mb = Number(anime.diskSizeMb);
          pills.push(`<span class="px-2 py-0.5 rounded bg-white/[0.06] border border-white/[0.08] font-mono text-zinc-400">${mb >= 1024 ? (mb / 1024).toFixed(1) + ' GB' : Math.round(mb) + ' MB'}</span>`);
        }
        metaRow.innerHTML = pills.join('');
      }

      const genreEl = document.getElementById('seriesHeroGenres');
      if (genreEl) {
        const genres = Array.isArray(anime.genres) ? anime.genres : [];
        genreEl.innerHTML = genres.map(g => `<span class="px-2.5 py-0.5 rounded-full bg-white/[0.06] border border-white/[0.08] text-zinc-300 text-[11px]">${escapeHtmlStr(translateUiText(g))}</span>`).join('');
      }

      const synEl = document.getElementById('seriesHeroSynopsis');
      const localizedSyn = getLocalizedSynopsis(anime);
      if (synEl) synEl.textContent = localizedSyn || t('series.no_synopsis');
      const trSynBtn = document.getElementById('seriesTranslateSynopsisBtn');
      if (trSynBtn) {
        trSynBtn.classList.toggle('hidden', !shouldShowSynopsisTranslateBtn(anime));
      }

      // Primary CTA button
      const playBtn = document.getElementById('seriesHeroPlayBtn');
      const playTxt = document.getElementById('seriesHeroPlayBtnText');
      const target = _resolveResumeEpisodeTarget(anime, eps);
      if (playBtn && playTxt) {
        if (anime.filesPurged) {
          playBtn.disabled = true;
          playBtn.classList.add('opacity-50', 'cursor-not-allowed');
          playTxt.textContent = t('series.files_archived_btn');
        } else {
          playBtn.disabled = false;
          playBtn.classList.remove('opacity-50', 'cursor-not-allowed');
          if (target.episode) {
            const epNum = target.episode.episodeNumber || 1;
            const sPrefix = (new Set(eps.map(e => Number(e.seasonNumber || 1))).size > 1) ? `S${target.episode.seasonNumber || 1} ` : '';
            const epPart = t('catalog.episode_prefix', { num: epNum });
            if (target.isResume) {
              playTxt.textContent = t('series.resume_btn', { label: `${sPrefix}${epPart}`, time: formatTime(target.currentTime) });
            } else if (stats.watchedCount > 0 && !stats.isCompleted) {
              playTxt.textContent = t('series.next_btn', { label: `${sPrefix}${epPart}` });
            } else {
              playTxt.textContent = t('series.watch_ep_btn', { ep: `${sPrefix}${epNum}` });
            }
          } else {
            playTxt.textContent = t('series.watch_ep_btn', { ep: 1 });
          }
        }
      }

      // Trailer link from enrichment cache
      const trailerEl = document.getElementById('seriesHeroTrailerLink');
      const enr = enrichedCacheLocal[anime.id];
      if (trailerEl) {
        const safeUrl = (enr && enr.trailer && enr.trailer.url) ? sanitizeHttpOrLocalUrl(enr.trailer.url, '') : '';
        if (safeUrl) {
          trailerEl.href = safeUrl;
          trailerEl.classList.remove('hidden');
        } else {
          trailerEl.href = '#';
          trailerEl.classList.add('hidden');
        }
      }

      renderSeriesPersonalBar(anime);
      renderSeriesMissingAndRelations(anime);
      renderSeriesEpisodesList(anime, eps);
      renderSeriesDetailTabBadges(anime);
      renderSeriesCastTab(anime);
      renderSeriesMediaTab(anime);
      switchSeriesDetailTab(_seriesDetailTab || 'episodes');
    }

    function renderSeriesPersonalBar(anime) {
      if (!anime) return;
      const favBtn = document.getElementById('seriesFavBtn');
      const favIcon = document.getElementById('seriesFavIcon');
      const favText = document.getElementById('seriesFavText');
      const isFav = Array.isArray(userExtras?.favorites) && userExtras.favorites.includes(anime.id);
      if (favBtn && favIcon && favText) {
        favIcon.textContent = isFav ? '♥' : '♡';
        favText.textContent = isFav ? t('catalog.fav_added') : t('catalog.fav_add');
        favBtn.className = isFav
          ? 'h-9 px-3 rounded-lg border text-rose-300 bg-rose-950/50 border-rose-500/40 text-xs font-semibold inline-flex items-center gap-1.5 leading-none transition'
          : 'h-9 px-3 rounded-lg ash-btn-secondary text-xs font-medium inline-flex items-center gap-1.5 leading-none transition';
      }

      const rateSel = document.getElementById('seriesRatingSelect');
      if (rateSel) {
        if (rateSel.options.length <= 1) {
          for (let score = 10; score >= 1; score--) {
            const opt = document.createElement('option');
            opt.value = String(score);
            opt.textContent = score + ' / 10';
            opt.className = 'bg-zinc-900 text-amber-300';
            rateSel.appendChild(opt);
          }
        }
        const r = userExtras?.ratings?.[anime.id];
        rateSel.value = (r !== undefined && r !== null) ? String(r) : '';
      }

      const colSel = document.getElementById('seriesCollectionSelect');
      const cols = Object.keys(userExtras?.collections || {});
      if (colSel) {
        colSel.innerHTML = `<option value="">${escapeHtmlStr(t('catalog.collection_select_prompt'))}</option>` +
          cols.map(c => {
            const hasIt = Array.isArray(userExtras.collections[c]) && userExtras.collections[c].includes(anime.id);
            return `<option value="${escapeHtmlStr(c)}">${hasIt ? '✔ ' : '+ '}${escapeHtmlStr(translateUiText(c))}</option>`;
          }).join('');
        colSel.value = '';
      }

      const chipsEl = document.getElementById('seriesCollectionChips');
      if (chipsEl) {
        const assigned = Object.entries(userExtras?.collections || {})
          .filter(([, ids]) => Array.isArray(ids) && ids.includes(anime.id))
          .map(([name]) => name);
        chipsEl.innerHTML = assigned.map(name => `
          <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-accent-subtle border border-accent-subtle text-accent text-[11px] font-medium">
            <span>${renderIcon('folder', 'w-3.5 h-3.5')} ${escapeHtmlStr(translateUiText(name))}</span>
            <button type="button" data-col-name="${escapeHtmlStr(name)}" data-anime-id="${escapeHtmlStr(anime.id)}" onclick="removeAnimeFromCollection(this.dataset.colName, this.dataset.animeId); refreshCurrentSeriesDetailView();" class="hover:text-white ml-0.5" title="${escapeHtmlStr(t('catalog.collection_remove_title'))}">✕</button>
          </span>
        `).join('');
      }

      const editBtn = document.getElementById('seriesEditMetaBtn');
      if (editBtn) editBtn.classList.toggle('hidden', !isLocalHostClient());
      const purgeBtn = document.getElementById('seriesPurgeBtn');
      const purgeTxt = document.getElementById('seriesPurgeBtnText');
      if (purgeBtn && purgeTxt) {
        if (!isLocalHostClient()) {
          purgeBtn.classList.add('hidden');
        } else if (anime.filesPurged) {
          purgeTxt.textContent = t('purge.btn_remove_archived');
          purgeBtn.classList.remove('hidden');
        } else {
          const stats = getAnimeWatchStats(anime.id, anime.totalEpisodes || (anime.episodes || []).length);
          const mb = Number(anime.diskSizeMb || 0);
          const sizeStr = mb >= 1024 ? (mb / 1024).toFixed(1) + ' GB' : (mb > 0 ? Math.round(mb) + ' MB' : '');
          purgeTxt.textContent = stats.isCompleted
            ? (sizeStr ? t('player.purge_btn_size', { size: sizeStr }) : t('player.purge_btn'))
            : (sizeStr ? t('purge.btn_series_remove_size', { size: sizeStr }) : t('purge.btn_series_remove'));
          purgeBtn.classList.remove('hidden');
        }
      }
    }

    function renderSeriesMissingAndRelations(anime) {
      const sec = document.getElementById('seriesMissingSection');
      const banner = document.getElementById('seriesMissingBanner');
      const txtEl = document.getElementById('seriesMissingText');
      const dismissedBar = document.getElementById('seriesMissingDismissedBar');
      const relWrap = document.getElementById('seriesRelationsWrap');
      const relRow = document.getElementById('seriesRelationsRow');
      if (!sec || !banner || !txtEl || !dismissedBar || !relWrap || !relRow || !anime) return;

      const missingItems = (!anime.filesPurged && typeof _getMissingEpisodesForAnime === 'function') ? _getMissingEpisodesForAnime(anime) : [];
      const missingSequels = (!anime.filesPurged && Array.isArray(anime.missing_sequels)) ? anime.missing_sequels : [];
      const eps = Array.isArray(anime.episodes) ? anime.episodes : [];
      const multiSeason = new Set([...eps.map(e => Number(e.seasonNumber || 1)), ...missingItems.map(m => Number(m.seasonNumber || 1))]).size > 1;
      const hasMissingAny = missingItems.length > 0 || missingSequels.length > 0;
      const dismissed = hasMissingAny && isSeriesMissingDismissed(anime, missingItems, missingSequels);

      if (hasMissingAny && !dismissed) {
        const parts = [];
        if (missingItems.length > 0 && typeof _formatMissingEpSummaryList === 'function') {
          parts.push(t('series.missing_eps_part', { count: missingItems.length, list: _formatMissingEpSummaryList(missingItems, multiSeason) }));
        }
        if (missingSequels.length > 0) {
          parts.push(t('series.missing_sequels_part', { list: missingSequels.join(', ') }));
        }
        txtEl.textContent = parts.join(' • ');
        const dlBtn = document.getElementById('seriesDownloadMissingBtn');
        if (dlBtn) dlBtn.classList.toggle('hidden', missingItems.length === 0 && missingSequels.length === 0);
        banner.classList.remove('hidden');
        dismissedBar.classList.add('hidden');
      } else if (hasMissingAny && dismissed) {
        banner.classList.add('hidden');
        dismissedBar.classList.remove('hidden');
      } else {
        banner.classList.add('hidden');
        dismissedBar.classList.add('hidden');
      }

      const enr = enrichedCacheLocal[anime.id];
      const sequels = (enr && Array.isArray(enr.sequels)) ? enr.sequels : [];
      if (sequels.length > 0) {
        relRow.innerHTML = sequels.slice(0, 6).map(rel => _buildSeriesRelationButtonHtml(rel)).filter(Boolean).join('');
        relWrap.classList.toggle('hidden', !relRow.innerHTML.trim());
      } else if (missingSequels.length > 0 && !dismissed) {
        relRow.innerHTML = missingSequels.slice(0, 4).map(title =>
          `<button type="button" data-al-query="${escapeHtmlStr(title)}" onclick="openAniListSearch(this.dataset.alQuery)" class="px-3 py-1.5 rounded-lg ash-btn-secondary text-xs font-medium text-accent inline-flex items-center gap-1.5 transition">${renderIcon('external', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('series.see_on_anilist', { title }))}</button>`
        ).join('');
        relWrap.classList.remove('hidden');
      } else {
        relRow.innerHTML = '';
        relWrap.classList.add('hidden');
      }

      const showSection = !banner.classList.contains('hidden') || !dismissedBar.classList.contains('hidden') || !relWrap.classList.contains('hidden');
      sec.classList.toggle('hidden', !showSection);
    }

    function renderSeriesEpisodesList(anime, episodes) {
      const container = document.getElementById('seriesEpisodeList');
      const statsEl = document.getElementById('seriesEpStatsText');
      const seasonBar = document.getElementById('seriesSeasonTabs');
      const markAllTxt = document.getElementById('seriesMarkAllText');
      const markAllIco = document.getElementById('seriesMarkAllIcon');
      const btnAll = document.getElementById('seriesEpFilterAllBtn');
      const btnUnw = document.getElementById('seriesEpFilterUnwatchedBtn');
      if (!container || !anime) return;

      const eps = Array.isArray(episodes)
        ? episodes
        : (Array.isArray(anime.episodes) && anime.episodes.length > 0 ? anime.episodes : (currentEpisodeList || []));
      const animeHist = watchHistory?.animes?.[anime.id]?.episodes || {};
      const totalWatched = eps.filter(ep => animeHist[ep.id]?.completed === true).length;
      const isAllCompleted = eps.length > 0 && totalWatched >= eps.length;

      if (statsEl) statsEl.textContent = t('series.watched_ratio', { watched: totalWatched, total: eps.length });
      if (markAllTxt && markAllIco) {
        markAllTxt.textContent = t(isAllCompleted ? 'series.unmark_all' : 'series.mark_all');
        markAllIco.textContent = isAllCompleted ? '↺' : '✔✔';
      }
      if (btnAll && btnUnw) {
        btnAll.className = _seriesDetailEpFilter === 'all' ? 'px-2.5 py-1 rounded-md bg-zinc-800 text-white font-semibold transition' : 'px-2.5 py-1 rounded-md text-zinc-400 hover:text-white transition';
        btnUnw.className = _seriesDetailEpFilter === 'unwatched' ? 'px-2.5 py-1 rounded-md bg-zinc-800 text-white font-semibold transition' : 'px-2.5 py-1 rounded-md text-zinc-400 hover:text-white transition';
      }

      const missingItems = (!anime.filesPurged && typeof _getMissingEpisodesForAnime === 'function') ? _getMissingEpisodesForAnime(anime) : [];
      const showMissingPlaceholders = missingItems.length > 0 && !isSeriesMissingDismissed(anime, missingItems, anime.missing_sequels || []);
      const seasons = Array.from(new Set([
        ...eps.map(e => Number(e.seasonNumber || 1)),
        ...(showMissingPlaceholders ? missingItems.map(m => Number(m.seasonNumber || 1)) : [])
      ])).sort((a, b) => a - b);

      if (seasonBar) {
        if (seasons.length > 1) {
          seasonBar.classList.remove('hidden');
          const allAct = _seriesDetailSeasonFilter === 'all';
          const tabs = [`<button type="button" onclick="setSeriesDetailSeasonFilter('all')" class="px-2.5 py-1 rounded-lg text-xs font-semibold transition ${allAct ? 'bg-accent text-zinc-950' : 'ash-btn-secondary text-zinc-300'}">${escapeHtmlStr(t('series.all_eps_tab', { count: eps.length }))}</button>`];
          seasons.forEach(sn => {
            const cnt = eps.filter(e => Number(e.seasonNumber || 1) === sn).length;
            const act = Number(_seriesDetailSeasonFilter) === sn;
            tabs.push(`<button type="button" onclick="setSeriesDetailSeasonFilter(${sn})" class="px-2.5 py-1 rounded-lg text-xs font-semibold transition ${act ? 'bg-accent text-zinc-950' : 'ash-btn-secondary text-zinc-300'}">${escapeHtmlStr(t('series.season_eps_tab', { season: sn, count: cnt }))}</button>`);
          });
          seasonBar.innerHTML = tabs.join('');
        } else {
          seasonBar.classList.add('hidden');
          seasonBar.innerHTML = '';
          _seriesDetailSeasonFilter = 'all';
        }
      }

      let visibleEps = (_seriesDetailSeasonFilter === 'all')
        ? eps
        : eps.filter(e => Number(e.seasonNumber || 1) === Number(_seriesDetailSeasonFilter));
      if (_seriesDetailEpFilter === 'unwatched') {
        visibleEps = visibleEps.filter(e => !(animeHist[e.id]?.completed));
      }

      const visibleMissing = (showMissingPlaceholders && _seriesDetailEpFilter !== 'unwatched')
        ? ((_seriesDetailSeasonFilter === 'all') ? missingItems : missingItems.filter(m => Number(m.seasonNumber || 1) === Number(_seriesDetailSeasonFilter)))
        : [];

      const merged = visibleMissing.length > 0
        ? [...visibleEps, ...visibleMissing].sort((a, b) => ((Number(a.seasonNumber || 1) - Number(b.seasonNumber || 1)) || (Number(a.episodeNumber || 0) - Number(b.episodeNumber || 0))))
        : visibleEps;

      container.innerHTML = '';
      if (merged.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'col-span-full py-8 text-center text-xs text-zinc-500';
        empty.textContent = _seriesDetailEpFilter === 'unwatched' ? t('series.unwatched_all_done') : t('series.eps_empty');
        container.appendChild(empty);
        return;
      }

      const resumeTarget = _resolveResumeEpisodeTarget(anime, eps);
      const frag = document.createDocumentFragment();
      merged.forEach(ep => {
        const epNumSafe = Number(ep.episodeNumber) || 0;
        const seasonNumSafe = (Number(ep.seasonNumber) || 0) || 1;
        if (ep.isMissingPlaceholder) {
          const miss = document.createElement('div');
          miss.className = 'p-3 rounded-xl border border-dashed border-amber-700/40 bg-zinc-950/50 flex items-center justify-between gap-3 text-xs';
          miss.innerHTML = `
            <div class="flex items-center gap-3 min-w-0">
              <span class="w-8 h-8 rounded-lg flex items-center justify-center font-mono text-xs shrink-0 bg-zinc-900 border border-dashed border-zinc-700 text-zinc-500">${epNumSafe}</span>
              <div class="min-w-0">
                <div class="text-zinc-300 font-medium truncate">${escapeHtmlStr(t('series.ep_missing_disk', { ep: epNumSafe }))}</div>
                <div class="text-[10px] text-zinc-500 font-mono">${seasons.length > 1 ? ('S' + String(seasonNumSafe).padStart(2, '0') + ' • ') : ''}${escapeHtmlStr(t('series.ep_no_local_file'))}</div>
              </div>
            </div>
            <span class="px-2 py-1 rounded-md border border-dashed border-zinc-700 text-[10px] font-medium text-zinc-500 shrink-0 whitespace-nowrap">${escapeHtmlStr(t('series.missing_tag'))}</span>
          `;
          frag.appendChild(miss);
          return;
        }

        const epState = animeHist[ep.id] || {};
        const isWatched = epState.completed === true;
        const curSec = Number(epState.currentTime || 0);
        const durSec = Number(epState.duration || ep.duration || 1420);
        const pct = isWatched ? 100 : (durSec > 0 ? Math.min(100, Math.round((curSec / durSec) * 100)) : 0);
        const isNextTarget = resumeTarget.episode && resumeTarget.episode.id === ep.id && !isWatched;
        const epInVault = (typeof isEpisodeInOfflineVault === 'function') && isEpisodeInOfflineVault(ep.id);
        const epInQueue = (typeof isEpisodeInVaultQueue === 'function') && isEpisodeInVaultQueue(ep.id);

        const row = document.createElement('div');
        row.className = `ash-series-ep-row relative overflow-hidden p-3 rounded-xl border flex items-center justify-between gap-3 cursor-pointer text-xs ${
          isNextTarget ? 'border-accent-subtle bg-accent-subtle/30 text-white' : 'border-white/[0.06] bg-zinc-950/60 text-zinc-200'
        }`;
        row.onclick = (e) => {
          if (e.target.closest('.series-ep-action') || e.target.closest('.ep-vault-btn') || e.target.closest('.ep-dl-btn')) return;
          if ((anime.filesPurged || ep.purged) && !epInVault) {
            showFloatingToast(t('series.ep_purged_toast'));
            return;
          }
          openAnimeDetails(anime.id, ep.id, true);
        };

        const checkCls = isWatched
          ? 'text-accent bg-accent-subtle border-accent-subtle'
          : 'text-zinc-500 hover:text-white bg-zinc-900 border-zinc-800';
        const progressText = (!isWatched && curSec >= 10)
          ? ` • ${formatTime(curSec)} / ${formatTime(durSec)}`
          : ` • ${formatTime(durSec)}`;

        const vaultBtnHtml = epInVault
          ? `<button type="button" data-ep-id="${escapeHtmlStr(ep.id)}" class="ep-vault-btn w-8 h-8 rounded-lg border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 flex items-center justify-center text-xs transition shrink-0" onclick="removeEpisodeFromOfflineVaultWithConfirm(this.dataset.epId, event)" title="${escapeHtmlStr(t('player.vault_ready_title'))}">${renderIcon('zap', 'w-3.5 h-3.5')}</button>`
          : (epInQueue
              ? `<button type="button" class="ep-vault-btn w-8 h-8 rounded-lg border border-accent/50 bg-accent-subtle text-accent flex items-center justify-center text-xs transition shrink-0" onclick="event.stopPropagation(); openOfflineVaultModal();" title="${escapeHtmlStr(t('player.vault_queued_title'))}">${renderIcon('clock', 'w-3.5 h-3.5')}</button>`
              : ((ep.purged || anime.filesPurged || typeof saveEpisodeToOfflineVaultById !== 'function')
                  ? ''
                  : `<button type="button" data-ep-id="${escapeHtmlStr(ep.id)}" class="ep-vault-btn w-8 h-8 rounded-lg border border-zinc-800 bg-zinc-900 hover:border-accent text-zinc-400 hover:text-accent flex items-center justify-center text-xs transition shrink-0" onclick="saveSeriesEpisodeToVault(this.dataset.epId, event)" title="${escapeHtmlStr(t('player.vault_save_title'))}">${renderIcon('box', 'w-3.5 h-3.5')}</button>`));

        const dlUrl = (typeof getEpisodeDownloadUrl === 'function') ? sanitizeHttpOrLocalUrl(getEpisodeDownloadUrl(ep), '') : '';
        const dlName = (typeof getCanonicalEpisodeFilename === 'function') ? getCanonicalEpisodeFilename(anime, ep) : `${anime.title || anime.id}-B${epNumSafe}.mp4`;
        const dlHtml = (ep.purged || anime.filesPurged || !dlUrl)
          ? ''
          : `<a href="${escapeHtmlStr(dlUrl)}" download="${escapeHtmlStr(dlName)}" onclick="event.stopPropagation()" class="ep-dl-btn w-8 h-8 rounded-lg border border-zinc-800 bg-zinc-900 hover:border-zinc-600 text-zinc-400 hover:text-white flex items-center justify-center text-xs transition shrink-0" title="${escapeHtmlStr(t('player.ep_download_title'))}">${renderIcon('download', 'w-3.5 h-3.5')}</a>`;

        row.innerHTML = `
          <div class="flex items-center gap-3 min-w-0 flex-1">
            <span class="w-8 h-8 rounded-lg flex items-center justify-center font-mono text-xs font-bold shrink-0 ${isNextTarget ? 'bg-accent text-zinc-950' : (isWatched ? 'bg-zinc-800 text-zinc-300' : 'bg-zinc-900 text-zinc-400 border border-zinc-800')}">${epNumSafe}</span>
            <div class="min-w-0 flex-1">
              <div class="font-semibold truncate ${isWatched ? 'text-zinc-300' : 'text-white'}">${escapeHtmlStr(formatEpisodeDisplayTitle(ep))}</div>
              <div class="text-[10px] text-zinc-400 font-mono truncate">${seasons.length > 1 ? ('S' + String(seasonNumSafe).padStart(2, '0')) : escapeHtmlStr(t('catalog.season_label', { num: seasonNumSafe }))}${progressText}${epInVault ? (' • ' + escapeHtmlStr(t('player.in_vault_tag'))) : (epInQueue ? (' • ' + escapeHtmlStr(t('player.in_queue_tag'))) : '')}${isNextTarget ? (' • ' + escapeHtmlStr(t('series.ep_next_tag'))) : ''}</div>
            </div>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            ${vaultBtnHtml}
            ${dlHtml}
            <button type="button" data-ep-id="${escapeHtmlStr(ep.id)}" onclick="toggleSeriesDetailEpisodeWatched(this.dataset.epId, event)" class="series-ep-action w-8 h-8 rounded-lg border flex items-center justify-center text-xs transition ${checkCls}" title="${escapeHtmlStr(t('player.toggle_watched_title'))}">✔</button>
          </div>
          ${(pct > 0 && !isWatched) ? `<div class="absolute bottom-0 inset-x-0 h-[2px] bg-white/[0.06]"><div class="h-full bg-accent" style="width:${pct}%;"></div></div>` : ''}
        `;
        frag.appendChild(row);
      });
      container.appendChild(frag);
    }

    function playSeriesPrimaryAction() {
      const anime = currentSeriesDetailAnime;
      if (!anime || anime.filesPurged) return;
      const eps = Array.isArray(anime.episodes) && anime.episodes.length > 0 ? anime.episodes : (currentEpisodeList || []);
      const target = _resolveResumeEpisodeTarget(anime, eps);
      openAnimeDetails(anime.id, target.episode ? target.episode.id : null, true);
    }

    function setSeriesDetailSeasonFilter(seasonVal) {
      _seriesDetailSeasonFilter = seasonVal;
      refreshCurrentSeriesDetailView();
    }

    function setSeriesEpisodeFilter(mode) {
      _seriesDetailEpFilter = mode === 'unwatched' ? 'unwatched' : 'all';
      refreshCurrentSeriesDetailView();
    }

    function toggleSeriesDetailFavorite() {
      if (!currentSeriesDetailAnime) return;
      currentAnime = currentSeriesDetailAnime;
      toggleCurrentAnimeFavorite();
      renderSeriesPersonalBar(currentSeriesDetailAnime);
    }

    function setSeriesDetailRating(val) {
      if (!currentSeriesDetailAnime) return;
      currentAnime = currentSeriesDetailAnime;
      setCurrentAnimeRating(val);
      renderSeriesPersonalBar(currentSeriesDetailAnime);
    }

    function toggleSeriesDetailCollection(selEl) {
      if (!currentSeriesDetailAnime) return;
      currentAnime = currentSeriesDetailAnime;
      toggleCurrentAnimeInSelectedCollection(selEl);
      renderSeriesPersonalBar(currentSeriesDetailAnime);
    }

    function editSeriesDetailMetadata() {
      if (!currentSeriesDetailAnime) return;
      currentAnime = currentSeriesDetailAnime;
      if (typeof openMetadataModal === 'function') openMetadataModal();
    }

    async function purgeSeriesDetailFiles() {
      if (!currentSeriesDetailAnime) return;
      const ok = await purgeAnimeFiles(currentSeriesDetailAnime.id, false);
      if (ok) refreshCurrentSeriesDetailView();
    }

    function toggleSeriesDetailAllWatched() {
      if (!currentSeriesDetailAnime) return;
      currentAnime = currentSeriesDetailAnime;
      if (Array.isArray(currentSeriesDetailAnime.episodes) && currentSeriesDetailAnime.episodes.length > 0) {
        currentEpisodeList = currentSeriesDetailAnime.episodes;
      }
      if (typeof toggleAllEpisodesWatched === 'function') {
        toggleAllEpisodesWatched();
      }
      refreshCurrentSeriesDetailView();
    }

    function toggleSeriesDetailEpisodeWatched(epId, ev) {
      if (ev) ev.stopPropagation();
      if (!currentSeriesDetailAnime) return;
      currentAnime = currentSeriesDetailAnime;
      if (Array.isArray(currentSeriesDetailAnime.episodes) && currentSeriesDetailAnime.episodes.length > 0) {
        currentEpisodeList = currentSeriesDetailAnime.episodes;
      }
      if (typeof toggleEpisodeWatchedState === 'function') {
        toggleEpisodeWatchedState(epId, ev);
      }
      refreshCurrentSeriesDetailView();
    }

    async function saveSeriesEpisodeToVault(epId, ev) {
      if (ev) ev.stopPropagation();
      const anime = currentSeriesDetailAnime;
      if (!anime) return;
      currentAnime = anime;
      if (Array.isArray(anime.episodes) && anime.episodes.length > 0) {
        currentEpisodeList = anime.episodes;
      }
      if (typeof saveEpisodeToOfflineVaultById === 'function') {
        await saveEpisodeToOfflineVaultById(epId, ev);
      }
      renderSeriesEpisodesList(anime, currentEpisodeList || []);
    }

    async function saveSeriesDetailToOfflineVault() {
      const anime = currentSeriesDetailAnime;
      if (!anime) return;
      currentAnime = anime;
      if (Array.isArray(anime.episodes) && anime.episodes.length > 0) {
        currentEpisodeList = anime.episodes;
      }
      if (typeof saveActiveSeriesToOfflineVault === 'function') {
        await saveActiveSeriesToOfflineVault();
      }
      renderSeriesEpisodesList(anime, currentEpisodeList || []);
    }

    function switchSeriesDetailTab(tabName) {
      const valid = new Set(['episodes', 'cast', 'media']);
      _seriesDetailTab = valid.has(tabName) ? tabName : 'episodes';
      const tabMap = {
        episodes: { btn: 'seriesTabBtnEpisodes', panel: 'seriesTabPanelEpisodes' },
        cast: { btn: 'seriesTabBtnCast', panel: 'seriesTabPanelCast' },
        media: { btn: 'seriesTabBtnMedia', panel: 'seriesTabPanelMedia' }
      };
      Object.entries(tabMap).forEach(([key, ids]) => {
        const active = key === _seriesDetailTab;
        const btn = document.getElementById(ids.btn);
        const panel = document.getElementById(ids.panel);
        if (panel) panel.classList.toggle('hidden', !active);
        if (btn) {
          btn.classList.toggle('bg-accent', active);
          btn.classList.toggle('text-zinc-950', active);
          btn.classList.toggle('font-semibold', active);
          btn.classList.toggle('ash-btn-secondary', !active);
          btn.classList.toggle('text-zinc-300', !active);
          btn.classList.toggle('font-medium', !active);
        }
      });
    }

    function _getSeriesNotesCollected(anime) {
      if (!anime) return [];
      const eps = Array.isArray(anime.episodes) && anime.episodes.length > 0
        ? anime.episodes
        : (currentAnime?.id === anime.id && Array.isArray(currentEpisodeList) ? currentEpisodeList : []);
      const allNotes = (userExtras && typeof userExtras.episodeNotes === 'object' && userExtras.episodeNotes) ? userExtras.episodeNotes : {};
      const out = [];
      eps.forEach(ep => {
        const list = allNotes[ep.id];
        if (!Array.isArray(list) || list.length === 0) return;
        list.forEach((n, idx) => {
          out.push({
            epId: ep.id,
            episodeNumber: Number(ep.episodeNumber || 1),
            seasonNumber: Number(ep.seasonNumber || 1),
            epTitle: formatEpisodeDisplayTitle(ep),
            noteId: n.id || idx,
            time: Math.max(0, Number(n.time || 0)),
            text: String(n.text || '').trim()
          });
        });
      });
      out.sort((a, b) => (a.seasonNumber - b.seasonNumber) || (a.episodeNumber - b.episodeNumber) || (a.time - b.time));
      return out;
    }

    function renderSeriesDetailTabBadges(anime) {
      if (!anime) return;
      const castBadge = document.getElementById('seriesCastCountBadge');
      const mediaBadge = document.getElementById('seriesMediaCountBadge');
      const enrichData = (typeof enrichedCacheLocal !== 'undefined' && enrichedCacheLocal[anime.id]) ? enrichedCacheLocal[anime.id] : null;
      const chars = Array.isArray(enrichData?.characters) ? enrichData.characters : (Array.isArray(anime.characters) ? anime.characters : []);
      if (castBadge) {
        castBadge.textContent = String(chars.length);
        castBadge.classList.toggle('hidden', chars.length === 0);
      }
      const shotsCount = Array.isArray(screenshotsCatalog) ? screenshotsCatalog.filter(s => s.animeId === anime.id).length : 0;
      const notesCount = _getSeriesNotesCollected(anime).length;
      const mediaTotal = shotsCount + notesCount;
      if (mediaBadge) {
        mediaBadge.textContent = String(mediaTotal);
        mediaBadge.classList.toggle('hidden', mediaTotal === 0);
      }
    }

    function renderSeriesCastTab(anime) {
      const grid = document.getElementById('seriesCastGrid');
      if (!grid || !anime) return;
      const enrichData = (typeof enrichedCacheLocal !== 'undefined' && enrichedCacheLocal[anime.id]) ? enrichedCacheLocal[anime.id] : null;
      const chars = Array.isArray(enrichData?.characters) ? enrichData.characters : (Array.isArray(anime.characters) ? anime.characters : []);
      if (chars.length === 0) {
        const studioPart = anime.studio ? t('series.studio_prefix', { studio: anime.studio }) : '';
        grid.innerHTML = `<div class="col-span-full py-8 text-center text-xs text-zinc-500 border border-dashed border-zinc-800 rounded-xl">${escapeHtmlStr(t('series.cast_empty', { studio: studioPart }))}</div>`;
        return;
      }
      grid.innerHTML = chars.map(c => {
        const safeImg = (typeof sanitizeHttpOrLocalUrl === 'function') ? sanitizeHttpOrLocalUrl(c.image || '', '') : (c.image || '');
        return `
          <div class="rounded-xl bg-[#161822] border border-white/[0.06] p-2.5 flex items-center gap-3">
            ${safeImg ? `<img src="${escapeHtmlStr(safeImg)}" alt="${escapeHtmlStr(c.name || '')}" loading="lazy" class="w-12 h-14 rounded-lg object-cover bg-zinc-900 shrink-0">` : '<div class="w-12 h-14 rounded-lg bg-zinc-800 shrink-0"></div>'}
            <div class="min-w-0 flex-1 space-y-0.5">
              <div class="text-xs font-semibold text-white truncate">${escapeHtmlStr(c.name || '')}</div>
              <div class="text-[10px] text-zinc-400 truncate">${escapeHtmlStr(c.role || '')}</div>
              ${c.seiyuu ? `<div class="text-[10px] text-accent truncate">${renderIcon('mic', 'w-3 h-3')} ${escapeHtmlStr(c.seiyuu)}</div>` : ''}
            </div>
          </div>
        `;
      }).join('');
    }

    function renderSeriesMediaTab(anime) {
      const shotsGrid = document.getElementById('seriesScreenshotsGrid');
      const notesList = document.getElementById('seriesNotesList');
      if (!anime) return;
      if (shotsGrid) {
        const items = Array.isArray(screenshotsCatalog) ? screenshotsCatalog.filter(s => s.animeId === anime.id) : [];
        if (items.length === 0) {
          shotsGrid.innerHTML = `<div class="col-span-full py-6 text-center text-xs text-zinc-500 border border-dashed border-zinc-800 rounded-xl">${escapeHtmlStr(t('series.media_shots_empty'))}</div>`;
        } else if (typeof _buildScreenshotCardHtml === 'function') {
          shotsGrid.innerHTML = items.map(_buildScreenshotCardHtml).join('');
        }
      }
      if (notesList) {
        const notes = _getSeriesNotesCollected(anime);
        if (notes.length === 0) {
          notesList.innerHTML = `<div class="py-5 text-center text-xs text-zinc-500 border border-dashed border-zinc-800 rounded-xl">${escapeHtmlStr(t('series.media_notes_empty'))}</div>`;
        } else {
          notesList.innerHTML = notes.map(n => `
            <div class="flex items-center justify-between gap-3 rounded-xl bg-zinc-950/70 border border-white/[0.06] px-3 py-2 text-xs">
              <div class="flex items-center gap-2.5 min-w-0 flex-1">
                <button type="button" data-anime-id="${escapeHtmlStr(anime.id)}" data-ep-id="${escapeHtmlStr(n.epId)}" data-sec="${Number(n.time) || 0}" onclick="openAnimeDetails(this.dataset.animeId, this.dataset.epId, true, { startTimeSec: Number(this.dataset.sec) })" class="px-2 py-1 rounded-lg bg-accent-subtle text-accent border border-accent-subtle font-mono text-[10px] font-semibold shrink-0 hover:opacity-85 transition">
                  ${escapeHtmlStr(t('series.note_chip_label', { ep: Number(n.episodeNumber) || 0, time: formatTime(n.time) }))}
                </button>
                <span class="text-zinc-200 truncate" title="${escapeHtmlStr(n.text)}">${escapeHtmlStr(n.text)}</span>
              </div>
              <span class="text-[10px] text-zinc-500 truncate max-w-[140px] hidden sm:inline">${escapeHtmlStr(n.epTitle)}</span>
            </div>
          `).join('');
        }
      }
    }

    function _foldTurkishChar(ch) {
      const map = { 'ı': 'i', 'İ': 'i', 'I': 'i', 'ğ': 'g', 'Ğ': 'g', 'ü': 'u', 'Ü': 'u', 'ş': 's', 'Ş': 's', 'ö': 'o', 'Ö': 'o', 'ç': 'c', 'Ç': 'c' };
      return map[ch] || ch.toLowerCase();
    }

    function _highlightSearchSnippetHtml(text, query) {
      const cleanText = String(text || '');
      const cleanQuery = String(query || '').trim();
      if (!cleanQuery) return escapeHtmlStr(cleanText);
      const foldedChars = [];
      for (let i = 0; i < cleanText.length; i++) foldedChars.push(_foldTurkishChar(cleanText[i]));
      const foldedText = foldedChars.join('');
      let foldedQuery = '';
      for (let i = 0; i < cleanQuery.length; i++) foldedQuery += _foldTurkishChar(cleanQuery[i]);
      const idx = foldedText.indexOf(foldedQuery);
      if (idx === -1) return escapeHtmlStr(cleanText);
      const before = escapeHtmlStr(cleanText.slice(0, idx));
      const match = escapeHtmlStr(cleanText.slice(idx, idx + cleanQuery.length));
      const after = escapeHtmlStr(cleanText.slice(idx + cleanQuery.length));
      return `${before}<mark class="bg-accent/25 text-accent rounded px-0.5 font-semibold">${match}</mark>${after}`;
    }

    function onSeriesSubSearchInput(val, _isRetry = false) {
      const q = String(val || '').trim();
      const clearBtn = document.getElementById('seriesSubSearchClearBtn');
      const wrap = document.getElementById('seriesSubSearchResultsWrap');
      const statusEl = document.getElementById('seriesSubSearchStatus');
      const listEl = document.getElementById('seriesSubSearchResults');
      if (clearBtn) clearBtn.classList.toggle('hidden', q.length === 0);
      clearTimeout(_seriesSubSearchTimer);
      if (q.length < 2) {
        if (wrap) wrap.classList.add('hidden');
        if (listEl) listEl.innerHTML = '';
        return;
      }
      if (wrap) wrap.classList.remove('hidden');
      if (!_isRetry) {
        if (statusEl) statusEl.textContent = t('series.sub_scanning');
        if (listEl) listEl.innerHTML = '';
      }
      const animeId = currentSeriesDetailAnime?.id || '';
      const seq = ++_seriesSubSearchReqSeq;
      _seriesSubSearchTimer = setTimeout(async () => {
        if (window.location.protocol === 'file:') {
          if (statusEl) statusEl.textContent = t('series.sub_local_only');
          return;
        }
        try {
          const res = await apiFetch('/api/subtitles/search?q=' + encodeURIComponent(q) + '&animeId=' + encodeURIComponent(animeId) + '&limit=25');
          if (seq !== _seriesSubSearchReqSeq) return;
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const data = await res.json();
          const hits = Array.isArray(data.results) ? data.results : [];
          if (data.indexing && hits.length === 0) {
            if (statusEl) statusEl.textContent = t('series.sub_indexing');
            if (!_isRetry) {
              _seriesSubSearchTimer = setTimeout(() => {
                if (seq === _seriesSubSearchReqSeq) onSeriesSubSearchInput(q, true);
              }, 1500);
            }
            return;
          }
          if (hits.length === 0) {
            if (statusEl) statusEl.textContent = t('series.sub_no_hits', { query: q });
            if (listEl) listEl.innerHTML = '';
            return;
          }
          if (statusEl) statusEl.textContent = t('series.sub_hits_found', { count: hits.length });
          if (listEl) {
            listEl.innerHTML = hits.map(h => `
              <button type="button" data-anime-id="${escapeHtmlStr(h.animeId || '')}" data-ep-id="${escapeHtmlStr(h.episodeId || '')}" data-sec="${Math.max(0, Number(h.startSec || 0) - 1)}" onclick="openAnimeDetails(this.dataset.animeId, this.dataset.epId, true, { startTimeSec: Number(this.dataset.sec) })" class="w-full text-left px-2.5 py-2 rounded-lg bg-zinc-900/75 hover:bg-zinc-800/90 border border-white/[0.05] flex items-center justify-between gap-2.5 transition">
                <div class="min-w-0 flex-1">
                  <div class="text-xs text-zinc-100 leading-snug">${_highlightSearchSnippetHtml(h.text || '', q)}</div>
                  <div class="text-[10px] text-zinc-400 font-mono mt-0.5">${escapeHtmlStr(t('series.sub_hit_meta', { seasonPrefix: (Number(h.seasonNumber) || 0) > 1 ? ('S' + String(Number(h.seasonNumber) || 0).padStart(2, '0') + ' • ') : '', ep: Number(h.episodeNumber) || 0, label: h.label || t('player.sub_default_label') }))}</div>
                </div>
                <span class="px-2 py-0.5 rounded bg-accent-subtle text-accent border border-accent-subtle font-mono text-[10px] font-semibold shrink-0">${formatTime(h.startSec || 0)}</span>
              </button>
            `).join('');
          }
        } catch (err) {
          if (seq !== _seriesSubSearchReqSeq) return;
          if (statusEl) statusEl.textContent = t('series.sub_search_err');
        }
      }, 260);
    }

    function clearSeriesSubSearch() {
      clearTimeout(_seriesSubSearchTimer);
      const inp = document.getElementById('seriesSubSearchInput');
      const clearBtn = document.getElementById('seriesSubSearchClearBtn');
      const wrap = document.getElementById('seriesSubSearchResultsWrap');
      const listEl = document.getElementById('seriesSubSearchResults');
      if (inp) inp.value = '';
      if (clearBtn) clearBtn.classList.add('hidden');
      if (wrap) wrap.classList.add('hidden');
      if (listEl) listEl.innerHTML = '';
    }

    /* =========================================================================
     * GLOBAL CTRL+K COMMAND PALETTE & SUBTITLE QUOTE SEARCH
     * ========================================================================= */
    let _cmdPaletteTab = 'all';
    let _cmdPaletteSelectedIdx = 0;
    let _cmdPaletteItems = [];
    let _cmdPaletteSubHits = [];
    let _cmdPaletteSubTimer = null;
    let _cmdPaletteSubReqSeq = 0;

    function openCommandPalette(initialTab = 'all') {
      const modal = document.getElementById('commandPaletteModal');
      if (!modal) return;
      if (typeof _mountModalForCurrentViewport === 'function') _mountModalForCurrentViewport(modal);
      _cmdPaletteTab = ['all', 'anime', 'subtitles', 'commands'].includes(initialTab) ? initialTab : 'all';
      _cmdPaletteSelectedIdx = 0;
      _syncCommandPaletteTabUI();
      modal.classList.remove('hidden');
      renderCommandPaletteResults();
      const inp = document.getElementById('cmdPaletteInput');
      if (inp) {
        setTimeout(() => { inp.focus(); inp.select(); }, 20);
      }
    }

    function closeCommandPalette() {
      const modal = document.getElementById('commandPaletteModal');
      if (modal) modal.classList.add('hidden');
      clearTimeout(_cmdPaletteSubTimer);
    }

    function _syncCommandPaletteTabUI() {
      document.querySelectorAll('.cmd-tab-btn').forEach(btn => {
        const active = btn.dataset.cmdTab === _cmdPaletteTab;
        btn.classList.toggle('bg-accent', active);
        btn.classList.toggle('text-zinc-950', active);
        btn.classList.toggle('font-semibold', active);
        btn.classList.toggle('bg-zinc-900', !active);
        btn.classList.toggle('border', !active);
        btn.classList.toggle('border-zinc-800', !active);
        btn.classList.toggle('text-zinc-300', !active);
      });
    }

    function setCommandPaletteTab(tabName) {
      _cmdPaletteTab = ['all', 'anime', 'subtitles', 'commands'].includes(tabName) ? tabName : 'all';
      _cmdPaletteSelectedIdx = 0;
      _syncCommandPaletteTabUI();
      renderCommandPaletteResults();
    }

    function _getStaticPaletteCommands() {
      const cmds = [
        { id: 'cmd_home', kind: 'command', title: t('cmd.item_home_title'), sub: t('cmd.item_home_sub'), badge: t('cmd.badge_page'), run: () => navigateTo('home') },
        { id: 'cmd_news', kind: 'command', title: t('cmd.item_news_title'), sub: t('cmd.item_news_sub'), badge: t('cmd.badge_page'), run: () => navigateTo('news') },
        { id: 'cmd_vault', kind: 'command', title: t('cmd.item_vault_title'), sub: t('cmd.item_vault_sub'), badge: t('cmd.badge_tool'), run: () => openOfflineVaultModal() },
        { id: 'cmd_screenshots', kind: 'command', title: t('cmd.item_shots_title'), sub: t('cmd.item_shots_sub'), badge: t('cmd.badge_gallery'), run: () => openScreenshotsModal('all') },
        { id: 'cmd_anilist', kind: 'command', title: t('cmd.item_anilist_title'), sub: t('cmd.item_anilist_sub'), badge: t('cmd.badge_tool'), run: () => openAniListModal() },
        { id: 'cmd_settings', kind: 'command', title: t('cmd.item_settings_title'), sub: t('cmd.item_settings_sub'), badge: t('cmd.badge_tool'), run: () => openSettingsModal() },
        { id: 'cmd_ai', kind: 'command', title: t('cmd.item_ai_title'), sub: t('cmd.item_ai_sub'), badge: 'Alt+A', run: () => toggleAlcheireAiDrawer() }
      ];
      if (typeof isCrimsonAlchemyUnlocked === 'function' && isCrimsonAlchemyUnlocked() && typeof applySiteTheme === 'function') {
        const nextTheme = (typeof isCrimsonAlchemyActive === 'function' && isCrimsonAlchemyActive()) ? 'normal' : 'crimson-alchemy';
        cmds.push({
          id: 'cmd_theme',
          kind: 'command',
          title: nextTheme === 'crimson-alchemy' ? t('cmd.theme_crimson') : t('cmd.theme_mono'),
          sub: t('cmd.theme_sub'),
          badge: t('cmd.badge_theme'),
          run: () => applySiteTheme(nextTheme, { persist: true })
        });
      }
      if (typeof userExtras === 'object' && userExtras?.collections && typeof userExtras.collections === 'object') {
        const colEntries = Array.isArray(userExtras.collections)
          ? userExtras.collections.filter(c => c && (c.name || c.id)).map(c => [String(c.name || c.id), Array.isArray(c.animeIds) ? c.animeIds : []])
          : Object.entries(userExtras.collections);
        colEntries.forEach(([colName, animeIds]) => {
          if (!colName) return;
          const cnt = Array.isArray(animeIds) ? animeIds.length : 0;
          cmds.push({
            id: 'col_' + colName,
            kind: 'command',
            title: t('cmd.col_title', { name: translateUiText(colName) }),
            sub: t('cmd.col_sub', { count: cnt }),
            badge: t('cmd.badge_collection'),
            run: () => {
              navigateTo('home');
              const sel = document.getElementById('collectionFilterSelect');
              if (sel) sel.value = colName;
              if (typeof setCollectionFilter === 'function') setCollectionFilter(colName);
            }
          });
        });
      }
      return cmds;
    }

    function onCommandPaletteInput(_isRetry = false) {
      const inp = document.getElementById('cmdPaletteInput');
      const q = String(inp?.value || '').trim();
      const statusEl = document.getElementById('cmdPaletteSubStatus');
      if (!_isRetry) _cmdPaletteSelectedIdx = 0;
      clearTimeout(_cmdPaletteSubTimer);

      if (q.length < 2) {
        _cmdPaletteSubHits = [];
        if (statusEl) statusEl.textContent = t('cmd.sub_hint');
        renderCommandPaletteResults();
        return;
      }

      if (!_isRetry) renderCommandPaletteResults();
      if (window.location.protocol === 'file:') {
        if (statusEl) statusEl.textContent = t('cmd.sub_offline_disabled');
        return;
      }
      if (statusEl && !_isRetry) statusEl.textContent = t('series.sub_scanning');
      const seq = ++_cmdPaletteSubReqSeq;
      _cmdPaletteSubTimer = setTimeout(async () => {
        try {
          const res = await apiFetch('/api/subtitles/search?q=' + encodeURIComponent(q) + '&limit=24');
          if (seq !== _cmdPaletteSubReqSeq) return;
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const data = await res.json();
          _cmdPaletteSubHits = Array.isArray(data.results) ? data.results : [];
          if (statusEl) {
            if (data.indexing && _cmdPaletteSubHits.length === 0) {
              statusEl.textContent = t('cmd.sub_indexing_bg');
              if (!_isRetry) {
                _cmdPaletteSubTimer = setTimeout(() => {
                  if (seq === _cmdPaletteSubReqSeq) onCommandPaletteInput(true);
                }, 1500);
              }
            } else {
              statusEl.textContent = t('cmd.sub_hits_summary', { hits: _cmdPaletteSubHits.length, files: Number(data.indexedFiles || 0) });
            }
          }
          renderCommandPaletteResults();
        } catch (_) {
          if (seq !== _cmdPaletteSubReqSeq) return;
          if (statusEl) statusEl.textContent = t('cmd.sub_index_err');
        }
      }, _isRetry ? 50 : 240);
    }

    function renderCommandPaletteResults() {
      const box = document.getElementById('cmdPaletteResults');
      if (!box) return;
      const q = String(document.getElementById('cmdPaletteInput')?.value || '').trim();
      const loc = (typeof getCurrentLanguage === 'function' && getCurrentLanguage() === 'de') ? 'de-DE' : ((typeof getCurrentLanguage === 'function' && getCurrentLanguage() === 'en') ? 'en-US' : 'tr-TR');
      const qLow = q.toLocaleLowerCase(loc);
      const items = [];

      if (_cmdPaletteTab === 'all' || _cmdPaletteTab === 'anime') {
        const pool = Array.isArray(libraryCatalog) && libraryCatalog.length > 0 ? libraryCatalog : FALLBACK_ANIMES;
        const matchedAnime = pool.filter(a => {
          if (!qLow) return true;
          const hay = [a.title, a.studio, ...(Array.isArray(a.genres) ? a.genres : [])].join(' ').toLocaleLowerCase(loc);
          return hay.includes(qLow);
        }).slice(0, _cmdPaletteTab === 'anime' ? 24 : 8);
        matchedAnime.forEach(a => {
          items.push({
            kind: 'anime',
            title: a.title,
            sub: `${a.year || '—'} • ${t('catalog.episode_count', { count: Array.isArray(a.episodes) ? a.episodes.length : (a.totalEpisodes || 0) })}`,
            badge: t('cmd.badge_series'),
            run: () => openSeriesDetail(a.id)
          });
        });
      }

      if ((_cmdPaletteTab === 'all' || _cmdPaletteTab === 'subtitles') && _cmdPaletteSubHits.length > 0) {
        _cmdPaletteSubHits.slice(0, _cmdPaletteTab === 'subtitles' ? 25 : 8).forEach(h => {
          items.push({
            kind: 'subtitle',
            title: h.text || '',
            query: q,
            sub: t('cmd.sub_hit_ep', { title: h.animeTitle || h.animeId, ep: h.episodeNumber, time: formatTime(h.startSec || 0) }),
            badge: formatTime(h.startSec || 0),
            run: () => openAnimeDetails(h.animeId, h.episodeId, true, { startTimeSec: Math.max(0, Number(h.startSec || 0) - 1) })
          });
        });
      }

      if (_cmdPaletteTab === 'all' || _cmdPaletteTab === 'commands') {
        const cmds = _getStaticPaletteCommands().filter(c => {
          if (!qLow) return true;
          return (c.title + ' ' + c.sub + ' ' + c.badge).toLocaleLowerCase(loc).includes(qLow);
        }).slice(0, _cmdPaletteTab === 'commands' ? 20 : 6);
        items.push(...cmds);
      }

      _cmdPaletteItems = items;
      if (_cmdPaletteSelectedIdx >= items.length) _cmdPaletteSelectedIdx = 0;

      if (items.length === 0) {
        box.innerHTML = `<div class="py-10 text-center text-xs text-zinc-500">${escapeHtmlStr(_cmdPaletteTab === 'subtitles' && q.length < 2 ? t('cmd.sub_empty_hint') : t('cmd.no_results'))}</div>`;
        return;
      }

      box.innerHTML = items.map((it, idx) => {
        const selCls = idx === _cmdPaletteSelectedIdx ? 'is-selected border-accent-subtle' : 'border-transparent hover:bg-white/[0.04]';
        const titleHtml = it.kind === 'subtitle' ? _highlightSearchSnippetHtml(it.title, it.query) : escapeHtmlStr(it.title);
        return `
          <button type="button" data-cmd-idx="${idx}" onclick="executeCommandPaletteItem(${idx})" class="cmd-palette-item w-full text-left px-3 py-2 rounded-xl border flex items-center justify-between gap-3 transition ${selCls}">
            <div class="min-w-0 flex-1">
              <div class="text-xs font-semibold text-white truncate">${titleHtml}</div>
              <div class="text-[11px] text-zinc-400 truncate">${escapeHtmlStr(it.sub || '')}</div>
            </div>
            <span class="px-2 py-0.5 rounded-md bg-zinc-900 border border-zinc-800 text-[10px] font-mono text-zinc-300 shrink-0">${escapeHtmlStr(it.badge || '')}</span>
          </button>
        `;
      }).join('');
    }

    function executeCommandPaletteItem(idx) {
      const item = _cmdPaletteItems[idx];
      if (!item || typeof item.run !== 'function') return;
      closeCommandPalette();
      item.run();
    }

    function handleCommandPaletteKeydown(e) {
      if (!e) return;
      if (e.code === 'Escape') {
        e.preventDefault();
        closeCommandPalette();
        return;
      }
      if (_cmdPaletteItems.length === 0) return;
      if (e.code === 'ArrowDown') {
        e.preventDefault();
        _cmdPaletteSelectedIdx = (_cmdPaletteSelectedIdx + 1) % _cmdPaletteItems.length;
        renderCommandPaletteResults();
        const activeBtn = document.querySelector(`#cmdPaletteResults [data-cmd-idx="${_cmdPaletteSelectedIdx}"]`);
        if (activeBtn && typeof activeBtn.scrollIntoView === 'function') activeBtn.scrollIntoView({ block: 'nearest' });
      } else if (e.code === 'ArrowUp') {
        e.preventDefault();
        _cmdPaletteSelectedIdx = (_cmdPaletteSelectedIdx - 1 + _cmdPaletteItems.length) % _cmdPaletteItems.length;
        renderCommandPaletteResults();
        const activeBtn = document.querySelector(`#cmdPaletteResults [data-cmd-idx="${_cmdPaletteSelectedIdx}"]`);
        if (activeBtn && typeof activeBtn.scrollIntoView === 'function') activeBtn.scrollIntoView({ block: 'nearest' });
      } else if (e.code === 'Enter') {
        e.preventDefault();
        executeCommandPaletteItem(_cmdPaletteSelectedIdx);
      }
    }
