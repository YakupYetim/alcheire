    /* =========================================================================
     * WATCH VIEW & PLAYLIST MANAGEMENT
     * ========================================================================= */
    let _openAnimeDetailsReqSeq = 0;
    let hasPlayedOrSeekedCurrentEpisode = false;
    const STORAGE_RELOAD_RESUME_KEY = 'ash_reload_resume_v1';

    async function openAnimeDetails(animeId, targetEpId = null, autoPlay = false, opts = {}) {
      const reqSeq = ++_openAnimeDetailsReqSeq;
      const nextAnime = libraryCatalog.find(a => a.id === animeId) || FALLBACK_ANIMES.find(a => a.id === animeId);
      if (!nextAnime) return;

      // Flush & lock previous playback session BEFORE mutating currentAnime so stale video events can never bleed across animes
      if (currentAnime && currentEpisode && currentAnime.id !== nextAnime.id) {
        try { flushWatchProgressImmediate(false); } catch (e) {}
        if (video && !video.paused) {
          try { video.pause(); } catch (e) {}
        }
      }
      cancelAutoAdvance();
      if (typeof _activePlaybackSession !== 'undefined') {
        _activePlaybackSession = { animeId: null, episodeId: null, loading: true };
      }
      currentEpisode = null;
      currentAnime = nextAnime;

      // Determine initial episode synchronously so we preserve browser user activation!
      let selectedEpisode = null;
      const offlineCachedEps = getCachedEpisodesForAnime(animeId);
      const cachedEpisodes = (currentAnime && Array.isArray(currentAnime.episodes) && currentAnime.episodes.length > 0)
        ? currentAnime.episodes
        : ((currentEpisodeList && currentEpisodeList.length > 0 && currentEpisodeList[0].animeId === animeId)
            ? currentEpisodeList
            : offlineCachedEps);

      if (cachedEpisodes) {
        currentEpisodeList = cachedEpisodes;
        if (targetEpId) {
          selectedEpisode = cachedEpisodes.find(ep => ep.id === targetEpId);
        }
        if (!selectedEpisode) {
          const lastEpId = watchHistory?.animes?.[animeId]?.lastEpisodeId;
          if (lastEpId) selectedEpisode = cachedEpisodes.find(ep => ep.id === lastEpId);
        }
        if (!selectedEpisode) {
          selectedEpisode = cachedEpisodes[0];
        }
      }
      if (!selectedEpisode) {
        const animeHist = watchHistory?.animes?.[animeId];
        const lastEpId = targetEpId || animeHist?.lastEpisodeId;
        let epNum = 1;
        if (lastEpId) {
          const match = lastEpId.match(/e(\d+)/i);
          if (match) epNum = parseInt(match[1], 10);
        }
        const pad = epNum < 10 ? '0' + epNum : '' + epNum;
        selectedEpisode = {
          id: lastEpId || (animeId + '-s01e01'),
          animeId: animeId,
          episodeNumber: epNum,
          seasonNumber: 1,
          title: t('player.ep_title_num', { ep: epNum }),
          duration: 1420,
          relPath: currentAnime.folderName + '/' + currentAnime.folderName + ' - S01E' + pad + '.mp4',
          streamUrl: '/api/stream?file=' + encodeURIComponent(currentAnime.folderName + '/' + currentAnime.folderName + ' - S01E' + pad + '.mp4')
        };
      }

      activeSeasonFilter = 'all';
      dismissedEarlyUpNextEpId = null;

      navigateTo('watch', {
        animeId: currentAnime.id,
        epId: selectedEpisode ? selectedEpisode.id : null,
        skipHistory: Boolean(opts && opts.skipHistory)
      });
      loadEpisodeInPlayer(selectedEpisode, autoPlay, {
        startTimeSec: opts ? opts.startTimeSec : undefined,
        syncUrl: false
      });
      renderEnrichedWatchPanel(null);
      fetchEnrichedAnimeMetadata(animeId);

      // In the background, fetch full live episode list from backend
      try {
        const res = await apiFetch('/api/anime?id=' + encodeURIComponent(animeId));
        if (reqSeq !== _openAnimeDetailsReqSeq || !currentAnime || currentAnime.id !== animeId) return;
        if (res.ok) {
          const detail = await res.json();
          if (reqSeq !== _openAnimeDetailsReqSeq || !currentAnime || currentAnime.id !== animeId) return;
          if (detail && Array.isArray(detail.episodes) && detail.episodes.length > 0) {
            currentEpisodeList = detail.episodes;
            saveCachedEpisodesForAnime(animeId, detail.episodes);
            const exactEp = detail.episodes.find(ep => ep.id === selectedEpisode.id || ep.episodeNumber === selectedEpisode.episodeNumber);
            if (exactEp && currentEpisode && currentEpisode.id === selectedEpisode.id) {
              if (Array.isArray(exactEp.subtitles)) {
                currentEpisode.subtitles = exactEp.subtitles;
                selectedEpisode.subtitles = exactEp.subtitles;
                if (exactEp.subtitles.length > 0 && video && !(typeof isEpisodeInOfflineVault === 'function' && isEpisodeInOfflineVault(currentEpisode.id))) {
                  const existingSrcs = Array.from(video.querySelectorAll('track')).map(el => el.getAttribute('src') || '');
                  const nextSrcs = exactEp.subtitles.map(s => sanitizeHttpOrLocalUrl(s && s.url, '')).filter(Boolean);
                  const tracksChanged = nextSrcs.length !== existingSrcs.length || nextSrcs.some((u, idx) => u !== existingSrcs[idx]);
                  if (tracksChanged) {
                    attachSubtitleTracksToVideo(currentEpisode);
                  }
                }
                resetWatchAiPanelsForEpisode(currentEpisode);
              }
              if (exactEp.streamUrl && exactEp.streamUrl !== selectedEpisode.streamUrl) {
                const safeExactUrl = sanitizeHttpOrLocalUrl(exactEp.streamUrl, '');
                if (safeExactUrl) {
                  selectedEpisode.streamUrl = safeExactUrl;
                  selectedEpisode.relPath = exactEp.relPath;
                  if (video && video.error && !isEpisodeInOfflineVault(selectedEpisode.id)) {
                    video.src = safeExactUrl;
                    video.load();
                    if (autoPlay) video.play().catch(() => {});
                  }
                }
              }
            }
            renderEpisodePlaylist();
            if (enrichedCacheLocal[animeId]) {
              applyEnrichedMetadataToWatch(animeId, enrichedCacheLocal[animeId]);
            }
          }
        }
      } catch (err) {
        console.warn('Backend detail query offline, using cached/synthetic episodes list');
      }

      // If backend was offline, restore cached episode list or generate synthetic list
      if (reqSeq !== _openAnimeDetailsReqSeq || !currentAnime || currentAnime.id !== animeId) return;
      if (!currentEpisodeList || currentEpisodeList.length === 0 || currentEpisodeList[0].animeId !== animeId) {
        const storedEps = getCachedEpisodesForAnime(animeId);
        if (storedEps && storedEps.length > 0) {
          currentEpisodeList = storedEps;
        } else {
          currentEpisodeList = [];
          const total = currentAnime.totalEpisodes || 24;
          for (let i = 1; i <= total; i++) {
            const pad = i < 10 ? '0' + i : '' + i;
            const eId = animeId + '-s01e' + pad;
            currentEpisodeList.push({
              id: eId,
              animeId: animeId,
              episodeNumber: i,
              seasonNumber: 1,
              title: t('player.ep_title_num', { ep: i }),
              duration: 1420,
              relPath: currentAnime.folderName + '/' + currentAnime.folderName + ' - S01E' + pad + '.mp4',
              streamUrl: '/api/stream?file=' + encodeURIComponent(currentAnime.folderName + '/' + currentAnime.folderName + ' - S01E' + pad + '.mp4')
            });
          }
        }
      }
      renderEpisodePlaylist();
    }

    function _revokeLocalVideoObjectUrl() {
      if (activeLocalVideoObjectUrl) {
        try { URL.revokeObjectURL(activeLocalVideoObjectUrl); } catch (e) {}
        activeLocalVideoObjectUrl = null;
      }
    }

    function _revokeVaultMediaObjectUrls() {
      if (activeVaultVideoObjectUrl) {
        try { URL.revokeObjectURL(activeVaultVideoObjectUrl); } catch (e) {}
        activeVaultVideoObjectUrl = null;
      }
      if (Array.isArray(activeVaultSubtitleObjectUrls) && activeVaultSubtitleObjectUrls.length > 0) {
        activeVaultSubtitleObjectUrls.forEach(u => {
          try { URL.revokeObjectURL(u); } catch (e) {}
        });
        activeVaultSubtitleObjectUrls = [];
      }
    }

    function attachSubtitleTracksToVideo(episode, opts = {}) {
      if (!video || !episode) return;
      if (!opts.force && typeof isEpisodeInOfflineVault === 'function' && isEpisodeInOfflineVault(episode.id)) {
        return;
      }
      video.querySelectorAll('track').forEach(tr => tr.remove());
      if (!Array.isArray(episode.subtitles) || episode.subtitles.length === 0) {
        renderSubtitlePopover();
        return;
      }
      episode.subtitles.forEach((sub, idx) => {
        const safeSubUrl = sanitizeHttpOrLocalUrl(sub && sub.url, '');
        if (!safeSubUrl) return;
        const track = document.createElement('track');
        track.kind = 'subtitles';
        track.srclang = sub.lang || 'tr';
        track.label = sub.label || t('player.sub_default_label');
        track.src = safeSubUrl;
        if (idx === 0) track.default = true;
        track.addEventListener('load', () => {
          renderSubtitlePopover();
          if (currentSubOffsetSec !== 0) applySubtitleOffsetToTracks();
          if (typeof applySubtitleCuePositionToTracks === 'function') applySubtitleCuePositionToTracks();
        });
        video.appendChild(track);
      });
      try {
        if (video.textTracks && video.textTracks.length > 0) {
          video.textTracks[0].mode = 'showing';
        }
      } catch (e) {}
      renderSubtitlePopover();
    }

    function loadEpisodeInPlayer(episode, autoPlay = false, opts = {}) {
      if (!episode || !currentAnime) return;
      if (typeof isEpisodeBelongingToAnime === 'function' && !isEpisodeBelongingToAnime(currentAnime.id, episode.id, episode)) {
        console.warn('[Alcheire] Blocked cross-anime episode load:', currentAnime.id, episode.id);
        return;
      }
      if (
        currentEpisode &&
        currentEpisode.id !== episode.id &&
        typeof _activePlaybackSession !== 'undefined' &&
        _activePlaybackSession &&
        !_activePlaybackSession.loading &&
        _activePlaybackSession.animeId === currentAnime.id &&
        _activePlaybackSession.episodeId === currentEpisode.id
      ) {
        try { flushWatchProgressImmediate(false); } catch (e) {}
        if (video && !video.paused) {
          try { video.pause(); } catch (e) {}
        }
      }
      if (typeof _activePlaybackSession !== 'undefined') {
        _activePlaybackSession = { animeId: currentAnime.id, episodeId: episode.id, loading: true };
      }
      currentEpisode = episode;
      cancelAutoAdvance();
      dismissedEarlyUpNextEpId = null;
      activeAniSkipData = null;
      if (typeof clearAbLoop === 'function') clearAbLoop(true);
      if ((!opts || opts.syncUrl !== false) && typeof _syncRouteUrlForView === 'function') {
        _syncRouteUrlForView('watch', { animeId: currentAnime?.id, epId: episode.id, replace: true });
      }
      currentSubOffsetSec = (typeof _resolveSavedSubtitleOffset === 'function')
        ? _resolveSavedSubtitleOffset(currentAnime?.id, episode?.id)
        : 0;
      const skipFloatBtn = document.getElementById('aniSkipFloatBtn');
      if (skipFloatBtn) skipFloatBtn.classList.add('hidden');
      closeSubtitlePopover();
      if (typeof closeCapturePopover === 'function') closeCapturePopover();
      if (typeof resetScrubPreview === 'function') resetScrubPreview();
      if (typeof resetSeekGuardForEpisode === 'function') resetSeekGuardForEpisode();
      if (typeof closeToolsPopover === 'function') closeToolsPopover();
      if (typeof sleepTimerState !== 'undefined' && sleepTimerState.mode === 'end_of_episode' && typeof _hideSleepWarningBanner === 'function') {
        sleepTimerState.warningActive = false;
        _hideSleepWarningBanner();
      }
      const upNextCard = document.getElementById('upNextEarlyCard');
      if (upNextCard) upNextCard.classList.add('hidden');

      const vaultLoadToken = ++currentVaultLoadToken;
      _revokeLocalVideoObjectUrl();
      _revokeVaultMediaObjectUrls();
      const epInVault = isEpisodeInOfflineVault(episode.id);

      // Update meta UI
      const breadcrumbEl = document.getElementById('watchHeaderBreadcrumb');
      if (breadcrumbEl) breadcrumbEl.textContent = t('player.breadcrumb', { title: currentAnime.title, ep: episode.episodeNumber });
      const epBadgeEl = document.getElementById('watchEpBadge');
      if (epBadgeEl) epBadgeEl.textContent = t('player.ep_badge', { season: episode.seasonNumber || 1, ep: episode.episodeNumber });
      const epTitleEl = document.getElementById('watchEpTitle');
      if (epTitleEl) epTitleEl.textContent = formatEpisodeDisplayTitle(episode);
      const animeTitleEl = document.getElementById('watchAnimeTitle');
      if (animeTitleEl) animeTitleEl.textContent = currentAnime.title;
      const epSynopsisEl = document.getElementById('watchEpSynopsis');
      if (epSynopsisEl) epSynopsisEl.textContent = getLocalizedSynopsis(currentAnime) || t('series.no_synopsis');
      const watchTrSynBtn = document.getElementById('watchTranslateSynopsisBtn');
      if (watchTrSynBtn) watchTrSynBtn.classList.toggle('hidden', !shouldShowSynopsisTranslateBtn(currentAnime));

      const vaultBadgeEl = document.getElementById('offlineVaultPlaybackBadge');
      if (vaultBadgeEl) {
        if (epInVault) vaultBadgeEl.classList.remove('hidden');
        else vaultBadgeEl.classList.add('hidden');
      }
      updateWatchVaultButton();
      if (typeof renderWatchScreenshotsTab === 'function') renderWatchScreenshotsTab();

      const dlEpBtn = document.getElementById('downloadCurrentEpBtn');
      if (dlEpBtn) {
        if (episode.purged || currentAnime?.filesPurged) dlEpBtn.classList.add('hidden');
        else dlEpBtn.classList.remove('hidden');
      }

      const genresContainer = document.getElementById('watchAnimeGenres');
      if (genresContainer) {
        genresContainer.innerHTML = (currentAnime.genres || []).map(g => `
        <span class="text-[11px] px-2.5 py-1 rounded bg-zinc-800 text-zinc-300 border border-zinc-700/50">${escapeHtmlStr(typeof translateGenreLabel === 'function' ? translateGenreLabel(g) : g)}</span>
      `).join('');
      }

      resetWatchAiPanelsForEpisode(episode);

      // Handle purged/archived series gracefully without triggering 404 stream requests (unless saved in Offline Vault!)
      if (!epInVault && (episode.purged || currentAnime?.filesPurged)) {
        if (typeof _activePlaybackSession !== 'undefined' && _activePlaybackSession) {
          _activePlaybackSession.loading = false;
        }
        if (video) {
          video.querySelectorAll('track').forEach(tr => tr.remove());
          video.pause();
          video.removeAttribute('src');
          video.load();
        }
        if (progressBar) progressBar.style.width = '100%';
        if (bufferBar) bufferBar.style.width = '0%';
        if (timeDisplay) timeDisplay.textContent = t('player.archived_time');
        renderSubtitlePopover();
        updateWatchedToggleBtn();
        renderEpisodePlaylist();
        updateMediaSessionMetadata();
        showFloatingToast(t('player.archived_toast'));
        return;
      }

      const applySavedRateAndMute = () => {
        const savedSpd = Math.min(1.0, Math.max(0.25, parseFloat(userSettings.player.defaultSpeed) || 1.0));
        if (video) {
          video.playbackRate = savedSpd;
          video.muted = Boolean(userSettings.player.isMuted);
        }
        if (speedSelect) speedSelect.value = formatSpeedSelectVal(savedSpd);
        setMuteButtonUI(Boolean(video ? (video.muted || video.volume === 0) : userSettings.player.isMuted));
      };

      // Set video source, attach subtitles, and preserve playbackRate / mute / volume
      const fallbackStreamUrl = episode.relPath ? ('/api/stream?file=' + encodeURIComponent(episode.relPath)) : '';
      const streamUrl = sanitizeHttpOrLocalUrl(episode.streamUrl || fallbackStreamUrl, fallbackStreamUrl);
      if (video) video.querySelectorAll('track').forEach(tr => tr.remove());
      if (!epInVault) {
        attachSubtitleTracksToVideo(episode);
      }

      if (epInVault) {
        if (video) {
          video.pause();
          video.removeAttribute('src');
        }
        Promise.all([
          loadEpisodeBlobFromVault(episode.id),
          (typeof loadVaultSubtitles === 'function' ? loadVaultSubtitles(episode.id) : Promise.resolve([]))
        ]).then(([blob, vaultSubs]) => {
          if (vaultLoadToken !== currentVaultLoadToken || !currentEpisode || currentEpisode.id !== episode.id) return;
          if (blob && video) {
            if (Array.isArray(vaultSubs) && vaultSubs.length > 0) {
              video.querySelectorAll('track').forEach(tr => tr.remove());
              vaultSubs.forEach((sub, idx) => {
                if (!sub || !sub.vttText) return;
                const subBlob = new Blob([sub.vttText], { type: 'text/vtt;charset=utf-8' });
                const subObjUrl = URL.createObjectURL(subBlob);
                activeVaultSubtitleObjectUrls.push(subObjUrl);
                const track = document.createElement('track');
                track.kind = 'subtitles';
                track.srclang = sub.lang || 'tr';
                track.label = sub.label || t('player.sub_default_label');
                track.src = subObjUrl;
                if (idx === 0) track.default = true;
                track.addEventListener('load', () => {
                  renderSubtitlePopover();
                  if (currentSubOffsetSec !== 0) applySubtitleOffsetToTracks();
                  if (typeof applySubtitleCuePositionToTracks === 'function') applySubtitleCuePositionToTracks();
                });
                video.appendChild(track);
              });
            }
            const objUrl = URL.createObjectURL(blob);
            activeVaultVideoObjectUrl = objUrl;
            video.src = objUrl;
            video.load();
            try {
              if (video.textTracks && video.textTracks.length > 0) {
                video.textTracks[0].mode = 'showing';
              }
            } catch (e) {}
            applySavedRateAndMute();
            if (autoPlay) {
              video.play().catch(err => {
                console.warn('Autoplay prevented by browser gesture policy:', err);
              });
            }
            showPlayerToast(t('player.playing_vault'), 'zap');
          } else {
            // Blob missing in storage; clean stale entry & fall back if not purged
            delete offlineVaultIndex[episode.id];
            persistOfflineVaultIndex();
            refreshOfflineVaultUI();
            if (vaultBadgeEl) vaultBadgeEl.classList.add('hidden');
            if (!(episode.purged || currentAnime?.filesPurged) && streamUrl && video) {
              attachSubtitleTracksToVideo(episode, { force: true });
              video.src = streamUrl;
              video.load();
              applySavedRateAndMute();
              if (autoPlay) video.play().catch(() => {});
            }
            showFloatingToast(t('player.vault_miss_fallback'));
          }
        }).catch(() => {
          if (vaultLoadToken !== currentVaultLoadToken || !currentEpisode || currentEpisode.id !== episode.id) return;
          if (!(episode.purged || currentAnime?.filesPurged) && streamUrl && video) {
            attachSubtitleTracksToVideo(episode, { force: true });
            video.src = streamUrl;
            video.load();
            applySavedRateAndMute();
            if (autoPlay) video.play().catch(() => {});
          }
        });
      } else if (streamUrl && video) {
        video.src = streamUrl;
        video.load();
      }

      try {
        if (video && video.textTracks && video.textTracks.length > 0) {
          video.textTracks[0].mode = 'showing';
        }
      } catch (e) {}
      renderSubtitlePopover();
      applySubtitleScale();
      fetchAniSkipForEpisode(currentAnime?.id, episode.episodeNumber, episode.duration);
      if (typeof renderScrubMarkers === 'function') renderScrubMarkers();
      updateMediaSessionMetadata();
      applySavedRateAndMute();
      setPlayPauseUI(false);
      wakePlayerControls();
      syncPlayerOverlaySafeArea();
      requestAnimationFrame(syncPlayerOverlaySafeArea);

      // Calculate pending resume timestamp
      hasResumedEpisode = false;
      pendingResumeTime = null;
      hasPlayedOrSeekedCurrentEpisode = false;

      let reloadResumeSec = NaN;
      try {
        const rawReload = sessionStorage.getItem(STORAGE_RELOAD_RESUME_KEY);
        if (rawReload) {
          const parsedReload = JSON.parse(rawReload);
          const isFresh = parsedReload && (Date.now() - Number(parsedReload.ts || 0) < 30000);
          if (isFresh && parsedReload.animeId === currentAnime?.id && parsedReload.episodeId === episode.id) {
            const sec = Number(parsedReload.currentTime);
            if (Number.isFinite(sec) && sec > 0.5) {
              reloadResumeSec = sec;
            }
          }
          sessionStorage.removeItem(STORAGE_RELOAD_RESUME_KEY);
        }
      } catch (e) {}

      const epHistory = watchHistory?.animes?.[currentAnime?.id]?.episodes?.[episode.id];
      const requestedStart = opts && opts.startTimeSec !== undefined && opts.startTimeSec !== null
        ? Number(opts.startTimeSec)
        : NaN;
      if (Number.isFinite(requestedStart) && requestedStart >= 0) {
        pendingResumeTime = requestedStart > 0 ? requestedStart : null;
      } else if (Number.isFinite(reloadResumeSec) && reloadResumeSec > 0.5) {
        pendingResumeTime = reloadResumeSec;
      } else if (epHistory && !epHistory.completed && userSettings.player.autoResume !== false) {
        const t = epHistory.currentTime || 0;
        const d = epHistory.duration || 1420;
        if (t >= 3.0 && t < (d - 15.0) && (t / d) < 0.94) {
          pendingResumeTime = t;
        }
      }

      targetResumeTimestamp = pendingResumeTime || 0;
      resumeInitiatedTime = Date.now();

      // Pre-seed seek progress visuals immediately
      if (pendingResumeTime > 0) {
        const d = epHistory?.duration || 1420;
        const pct = Math.min(100, Math.max(0, (pendingResumeTime / d) * 100));
        if (progressBar) progressBar.style.width = pct + '%';
        if (timeDisplay) timeDisplay.textContent = formatTime(pendingResumeTime) + ' / ' + formatTime(d);
      } else {
        if (progressBar) progressBar.style.width = '0%';
        if (timeDisplay) timeDisplay.textContent = '00:00 / 00:00';
      }
      if (bufferBar) bufferBar.style.width = '0%';

      updateWatchedToggleBtn();
      renderEpisodePlaylist();
      renderEpisodeNotes();
      updateWatchPersonalBar();

      if (autoPlay && !epInVault) {
        video.play().catch(err => {
          console.warn('Autoplay prevented by browser gesture policy:', err);
        });
      }
    }

    function _getMissingEpisodesForAnime(anime) {
      if (!anime || typeof anime !== 'object') return [];
      const out = [];
      const seen = new Set();
      if (anime.missing_episodes && typeof anime.missing_episodes === 'object' && !Array.isArray(anime.missing_episodes)) {
        Object.keys(anime.missing_episodes).forEach(sk => {
          const sNum = Math.max(1, parseInt(sk, 10) || 1);
          const arr = Array.isArray(anime.missing_episodes[sk]) ? anime.missing_episodes[sk] : [];
          arr.forEach(eNum => {
            const en = parseInt(eNum, 10);
            if (Number.isFinite(en) && en > 0) {
              const key = `${sNum}:${en}`;
              if (!seen.has(key)) {
                seen.add(key);
                out.push({ seasonNumber: sNum, episodeNumber: en, isMissingPlaceholder: true });
              }
            }
          });
        });
      } else if (Array.isArray(anime.missing_episodes_list)) {
        anime.missing_episodes_list.forEach(item => {
          const sNum = Math.max(1, parseInt(item?.seasonNumber || 1, 10) || 1);
          const en = parseInt(item?.episodeNumber || 0, 10);
          if (Number.isFinite(en) && en > 0) {
            const key = `${sNum}:${en}`;
            if (!seen.has(key)) {
              seen.add(key);
              out.push({ seasonNumber: sNum, episodeNumber: en, isMissingPlaceholder: true });
            }
          }
        });
      }
      out.sort((a, b) => (a.seasonNumber - b.seasonNumber) || (a.episodeNumber - b.episodeNumber));
      return out;
    }

    function _formatMissingEpSummaryList(missingItems, multiSeason) {
      if (!missingItems || missingItems.length === 0) return '';
      const grouped = {};
      missingItems.forEach(m => {
        const s = Number(m.seasonNumber || 1);
        if (!grouped[s]) grouped[s] = [];
        grouped[s].push(Number(m.episodeNumber));
      });
      const parts = [];
      Object.keys(grouped).map(Number).sort((a, b) => a - b).forEach(s => {
        const nums = grouped[s].sort((a, b) => a - b);
        const ranges = [];
        let start = nums[0], prev = nums[0];
        for (let i = 1; i < nums.length; i++) {
          if (nums[i] === prev + 1) {
            prev = nums[i];
          } else {
            ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
            start = prev = nums[i];
          }
        }
        ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
        parts.push(multiSeason ? `S${String(s).padStart(2, '0')}: ${ranges.join(', ')}` : ranges.join(', '));
      });
      return parts.join(' • ');
    }

    function toggleWatchMissingDetailNote() {
      const noteEl = document.getElementById('watchMissingDetailNote');
      if (!noteEl) return;
      noteEl.classList.toggle('hidden');
    }

    function renderWatchMissingSummaryBadge(missingItems, multiSeason) {
      const wrap = document.getElementById('watchMissingSummaryWrap');
      const row = document.getElementById('watchMissingBadgesRow');
      const noteEl = document.getElementById('watchMissingDetailNote');
      if (!wrap || !row || !noteEl) return;

      const missingSequels = (currentAnime && Array.isArray(currentAnime.missing_sequels)) ? currentAnime.missing_sequels : [];
      const dismissed = (typeof isSeriesMissingDismissed === 'function') && isSeriesMissingDismissed(currentAnime, missingItems, missingSequels);
      if (dismissed || ((!missingItems || missingItems.length === 0) && missingSequels.length === 0)) {
        wrap.classList.add('hidden');
        row.innerHTML = '';
        noteEl.classList.add('hidden');
        noteEl.textContent = '';
        return;
      }

      row.innerHTML = '';
      if (missingItems && missingItems.length > 0) {
        const summaryText = _formatMissingEpSummaryList(missingItems, multiSeason);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.onclick = toggleWatchMissingDetailNote;
        btn.title = t('player.missing_eps_title', { list: summaryText });
        btn.className = 'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border border-amber-700/60 bg-amber-950/35 hover:bg-amber-950/55 text-amber-200 text-[11px] font-medium transition';
        btn.innerHTML = `<svg class="ash-ico w-3 h-3 text-amber-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg><span>${escapeHtmlStr(t('player.missing_eps_badge', { count: missingItems.length }))}</span>`;
        row.appendChild(btn);
        noteEl.textContent = t('player.missing_eps_note', { list: summaryText });
      } else {
        noteEl.classList.add('hidden');
        noteEl.textContent = '';
      }

      if (missingSequels.length > 0) {
        const seqSpan = document.createElement('span');
        seqSpan.className = 'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border border-zinc-700/80 bg-zinc-900/80 text-zinc-300 text-[11px]';
        seqSpan.innerHTML = `<svg class="ash-ico w-3 h-3 text-accent shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"></path><polyline points="12 5 19 12 12 19"></polyline></svg><span class="truncate max-w-[260px]" title="${escapeHtmlStr(missingSequels.join(', '))}">${escapeHtmlStr(t('player.missing_sequels', { list: missingSequels.join(', ') }))}</span>`;
        row.appendChild(seqSpan);
      }

      wrap.classList.remove('hidden');
    }

    function renderEpisodePlaylist() {
      const container = document.getElementById('episodeListContainer');
      if (!container || !currentAnime || !Array.isArray(currentEpisodeList)) return;

      const animeHist = watchHistory?.animes?.[currentAnime.id]?.episodes || {};
      let totalWatched = 0;

      const rawMissingItems = _getMissingEpisodesForAnime(currentAnime);
      const isDismissedMissing = (typeof isSeriesMissingDismissed === 'function') && isSeriesMissingDismissed(currentAnime, rawMissingItems, currentAnime.missing_sequels || []);
      const allMissingItems = isDismissedMissing ? [] : rawMissingItems;

      // Multi-season tabs
      const seasons = Array.from(new Set([
        ...currentEpisodeList.map(ep => Number(ep.seasonNumber || 1)),
        ...allMissingItems.map(m => Number(m.seasonNumber || 1))
      ])).sort((a, b) => a - b);
      const seasonBar = document.getElementById('seasonTabsBar');
      if (seasonBar) {
        if (seasons.length > 1) {
          seasonBar.classList.remove('hidden');
          const allActive = activeSeasonFilter === 'all';
          const tabsHtml = [
            `<button onclick="setSeasonFilter('all')" class="px-2 py-1 rounded text-[11px] font-semibold transition ${allActive ? 'bg-accent text-zinc-950' : 'ash-btn-secondary text-zinc-300'}">${escapeHtmlStr(t('player.season_all', { count: currentEpisodeList.length }))}</button>`
          ];
          seasons.forEach(sn => {
            const count = currentEpisodeList.filter(ep => Number(ep.seasonNumber || 1) === sn).length;
            const isSel = Number(activeSeasonFilter) === sn;
            tabsHtml.push(`<button onclick="setSeasonFilter(${sn})" class="px-2 py-1 rounded text-[11px] font-semibold transition ${isSel ? 'bg-accent text-zinc-950' : 'ash-btn-secondary text-zinc-300'}">${escapeHtmlStr(t('player.season_tab', { season: sn, count }))}</button>`);
          });
          seasonBar.innerHTML = tabsHtml.join('');
        } else {
          seasonBar.classList.add('hidden');
          seasonBar.innerHTML = '';
          activeSeasonFilter = 'all';
        }
      }

      renderWatchMissingSummaryBadge(allMissingItems, seasons.length > 1);

      currentEpisodeList.forEach(ep => {
        if ((animeHist[ep.id] || {}).completed === true) totalWatched++;
      });

      const visibleEpisodes = (activeSeasonFilter === 'all')
        ? currentEpisodeList
        : currentEpisodeList.filter(ep => Number(ep.seasonNumber || 1) === Number(activeSeasonFilter));

      const visibleMissing = (activeSeasonFilter === 'all')
        ? allMissingItems
        : allMissingItems.filter(m => Number(m.seasonNumber || 1) === Number(activeSeasonFilter));

      // Merge real playable episodes + missing placeholders in strict numeric order
      const mergedItems = visibleMissing.length > 0
        ? [...visibleEpisodes, ...visibleMissing].sort((a, b) => {
            const sa = Number(a.seasonNumber || 1);
            const sb = Number(b.seasonNumber || 1);
            if (sa !== sb) return sa - sb;
            return Number(a.episodeNumber || 0) - Number(b.episodeNumber || 0);
          })
        : visibleEpisodes;

      container.innerHTML = '';
      mergedItems.forEach((ep) => {
        const epNumSafe = Number(ep.episodeNumber) || 0;
        const seasonNumSafe = (Number(ep.seasonNumber) || 0) || 1;
        if (ep.isMissingPlaceholder) {
          const missRow = document.createElement('div');
          missRow.setAttribute('aria-disabled', 'true');
          missRow.className = 'p-2.5 rounded-lg flex items-center justify-between gap-3 border border-dashed border-zinc-700/80 bg-zinc-950/40 text-zinc-500 opacity-55 cursor-not-allowed select-none text-xs';
          missRow.title = t('player.missing_ep_title', { ep: epNumSafe });
          missRow.innerHTML = `
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-6 h-6 rounded flex items-center justify-center font-mono text-[11px] shrink-0 bg-zinc-900/90 border border-dashed border-zinc-700 text-zinc-500">
                ${epNumSafe}
              </span>
              <div class="truncate">
                <span class="truncate block text-zinc-400">${escapeHtmlStr(t('player.missing_ep_row', { ep: epNumSafe }))}</span>
                <span class="text-[10px] text-zinc-500 font-mono">${seasons.length > 1 ? ('S' + String(seasonNumSafe).padStart(2, '0') + ' • ') : ''}${escapeHtmlStr(t('player.missing_no_local'))}</span>
              </div>
            </div>
            <span class="w-7 h-7 rounded border border-dashed border-zinc-800 bg-zinc-950/60 text-zinc-500 flex items-center justify-center shrink-0" aria-hidden="true">
              <svg class="ash-ico w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>
            </span>
          `;
          container.appendChild(missRow);
          return;
        }
        const epState = animeHist[ep.id] || {};
        const isWatched = epState.completed === true;

        const isCurrent = currentEpisode && (currentEpisode.id === ep.id);

        const row = document.createElement('div');
        row.className = `p-2.5 rounded-lg flex items-center justify-between gap-3 cursor-pointer transition text-xs ${
          isCurrent ? 'bg-zinc-800/90 border border-zinc-700 text-white font-medium' : 'hover:bg-zinc-800/50 text-zinc-300'
        }`;

        // Row Click: Play episode (unless clicking the checkmark, vault, or download button)
        row.onclick = (e) => {
          if (e.target.closest('.check-toggle-btn') || e.target.closest('.ep-dl-btn') || e.target.closest('.ep-vault-btn')) return;
          loadEpisodeInPlayer(ep, true);
        };

        const checkClass = isWatched 
          ? 'text-accent bg-accent-subtle border-accent-subtle' 
          : 'text-zinc-600 hover:text-zinc-400 bg-zinc-900 border-zinc-800';

        const epInVault = isEpisodeInOfflineVault(ep.id);
        const epInQueue = (typeof isEpisodeInVaultQueue === 'function') && isEpisodeInVaultQueue(ep.id);
        const vaultBtnHtml = epInVault
          ? `<button data-ep-id="${escapeHtmlStr(ep.id)}" class="ep-vault-btn w-9 h-9 sm:w-7 sm:h-7 rounded border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 flex items-center justify-center text-xs sm:text-[11px] transition shrink-0" onclick="removeEpisodeFromOfflineVaultWithConfirm(this.dataset.epId, event)" title="${escapeHtmlStr(t('player.vault_ready_title'))}">${renderIcon('zap', 'w-3.5 h-3.5')}</button>`
          : (epInQueue
              ? `<button class="ep-vault-btn w-9 h-9 sm:w-7 sm:h-7 rounded border border-accent/50 bg-accent-subtle text-accent flex items-center justify-center text-xs sm:text-[11px] transition shrink-0" onclick="event.stopPropagation(); openOfflineVaultModal();" title="${escapeHtmlStr(t('player.vault_queued_title'))}">${renderIcon('clock', 'w-3.5 h-3.5')}</button>`
              : ((ep.purged || currentAnime?.filesPurged)
                  ? ''
                  : `<button data-ep-id="${escapeHtmlStr(ep.id)}" class="ep-vault-btn w-9 h-9 sm:w-7 sm:h-7 rounded border border-zinc-800 bg-zinc-900 hover:border-accent text-zinc-400 hover:text-accent flex items-center justify-center text-xs sm:text-[11px] transition shrink-0" onclick="saveEpisodeToOfflineVaultById(this.dataset.epId, event)" title="${escapeHtmlStr(t('player.vault_save_title'))}">${renderIcon('box', 'w-3.5 h-3.5')}</button>`));

        const dlUrl = sanitizeHttpOrLocalUrl(getEpisodeDownloadUrl(ep), '');
        const dlName = getCanonicalEpisodeFilename(currentAnime, ep);
        const dlHtml = (ep.purged || currentAnime?.filesPurged || !dlUrl)
          ? ''
          : `<a href="${escapeHtmlStr(dlUrl)}" download="${escapeHtmlStr(dlName)}" onclick="event.stopPropagation()" class="ep-dl-btn w-9 h-9 sm:w-7 sm:h-7 rounded border border-zinc-800 bg-zinc-900 hover:border-zinc-600 text-zinc-400 hover:text-white flex items-center justify-center text-xs sm:text-[11px] transition shrink-0" title="${escapeHtmlStr(t('player.ep_download_title'))}">${renderIcon('download', 'w-3.5 h-3.5')}</a>`;

        row.innerHTML = `
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="w-6 h-6 rounded flex items-center justify-center font-mono text-[11px] shrink-0 ${isCurrent ? 'bg-zinc-700 text-white font-bold' : 'bg-zinc-800/80 text-zinc-400'}">
              ${epNumSafe}
            </span>
            <div class="truncate">
              <span class="truncate block">${escapeHtmlStr(formatEpisodeDisplayTitle(ep))}</span>
              <span class="text-[10px] text-zinc-500 font-mono">${seasons.length > 1 ? ('S' + String(seasonNumSafe).padStart(2, '0') + ' • ') : ''}${formatTime(ep.duration || 1420)}${epInVault ? ` • ${renderIcon('zap', 'w-3 h-3')} ${escapeHtmlStr(t('player.in_vault_tag'))}` : (epInQueue ? ` • ${renderIcon('clock', 'w-3 h-3')} ${escapeHtmlStr(t('player.in_queue_tag'))}` : '')}</span>
            </div>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            ${vaultBtnHtml}
            ${dlHtml}
            <button data-ep-id="${escapeHtmlStr(ep.id)}" class="check-toggle-btn w-9 h-9 sm:w-7 sm:h-7 rounded border flex items-center justify-center text-xs transition ${checkClass}" 
                    onclick="toggleEpisodeWatchedState(this.dataset.epId, event)" title="${escapeHtmlStr(t('player.toggle_watched_title'))}">
              ✔
            </button>
          </div>
        `;
        container.appendChild(row);
      });

      // Update Playlist Header Stats
      const totalCount = currentEpisodeList.length;
      document.getElementById('playlistStatsText').textContent = t('player.playlist_stats', { watched: totalWatched, total: totalCount });
      const pct = totalCount > 0 ? Math.round((totalWatched / totalCount) * 100) : 0;
      document.getElementById('playlistPercentText').textContent = pct + '%';
      updateSeriesToggleBtn();
    }

    /* =========================================================================
     * VIDEO PLAYER ENGINE & STRICT SPEED LIMITER
     * ========================================================================= */
    function initPlayerEvents() {
      if (!video) return;
      if (window.__ashPlayerEventsBound) return;
      window.__ashPlayerEventsBound = true;

      video.addEventListener('error', () => {
        const hasSrc = Boolean(video.getAttribute('src') || video.currentSrc);
        if (typeof _activePlaybackSession !== 'undefined' && _activePlaybackSession) {
          _activePlaybackSession.loading = false;
        }
        if (!hasSrc) return;
        const err = video.error;
        const code = err ? err.code : 0;
        const errAborted = (typeof MediaError !== 'undefined' && MediaError.MEDIA_ERR_ABORTED) || 1;
        if (code === errAborted) return;
        const errNetwork = (typeof MediaError !== 'undefined' && MediaError.MEDIA_ERR_NETWORK) || 2;
        const errDecode = (typeof MediaError !== 'undefined' && MediaError.MEDIA_ERR_DECODE) || 3;
        let msgKey = 'player.video_err_unsupported';
        if (code === errNetwork) {
          msgKey = 'player.video_err_network';
        } else if (code === errDecode) {
          msgKey = 'player.video_err_decode';
        }
        const msg = t(msgKey);
        if (typeof showPlayerToast === 'function') showPlayerToast(msg, 'alert');
        if (typeof showFloatingToast === 'function') showFloatingToast(msg, 4000, 'alert');
      });

      // 1. Loaded Metadata: Resume Playback Engine (Stage 1)
      video.addEventListener('loadedmetadata', () => {
        if (typeof _activePlaybackSession !== 'undefined' && _activePlaybackSession && currentAnime && currentEpisode &&
            _activePlaybackSession.animeId === currentAnime.id && _activePlaybackSession.episodeId === currentEpisode.id) {
          _activePlaybackSession.loading = false;
        }
        applyPendingResume();
        updateTimeDisplay();
        applySubtitleScale();
        renderSubtitlePopover();
        if (typeof renderScrubMarkers === 'function') renderScrubMarkers();
        updateMediaSessionMetadata();
        updateMediaSessionPlaybackState();
      });
      video.addEventListener('durationchange', () => {
        if (typeof renderScrubMarkers === 'function') renderScrubMarkers();
      });
      video.addEventListener('enterpictureinpicture', () => {
        if (typeof updatePipButtonUI === 'function') updatePipButtonUI(true);
      });
      video.addEventListener('leavepictureinpicture', () => {
        if (typeof updatePipButtonUI === 'function') updatePipButtonUI(false);
      });

      // 1b. Loadeddata & Canplay Events: Resume Playback Engine (Stage 2)
      video.addEventListener('loadeddata', () => {
        applyPendingResume();
      });
      video.addEventListener('canplay', () => {
        applyPendingResume();
        if (targetResumeTimestamp >= 3.0 && video.currentTime < 2.0 && (Date.now() - resumeInitiatedTime < 5000)) {
          try { video.currentTime = targetResumeTimestamp; } catch (e) {}
        }
      });

      // 2. Play / Pause State Changes (Stage 3 on Play)
      video.addEventListener('play', () => {
        hasPlayedOrSeekedCurrentEpisode = true;
        const savedBoost = Number(userSettings?.player?.volumeBoostPercent || 100);
        if (savedBoost > 100) {
          _applyVolumeBoostGain(savedBoost);
        } else if (typeof _ashAudioBoostGraph !== 'undefined' && _ashAudioBoostGraph.ctx && _ashAudioBoostGraph.ctx.state === 'suspended') {
          _ashAudioBoostGraph.ctx.resume().catch(() => {});
        }
        applyPendingResume();
        if (targetResumeTimestamp >= 3.0 && video.currentTime < 2.0 && (Date.now() - resumeInitiatedTime < 5000)) {
          try { video.currentTime = targetResumeTimestamp; } catch (e) {}
        }
        if (typeof handleMainVideoPlayForVaultKeepAlive === 'function') {
          handleMainVideoPlayForVaultKeepAlive();
        }
        setPlayPauseUI(true);
        wakePlayerControls();
        updateMediaSessionMetadata();
        updateMediaSessionPlaybackState('playing');
      });
      video.addEventListener('pause', () => {
        setPlayPauseUI(false);
        wakePlayerControls();
        flushWatchProgressImmediate();
        updateMediaSessionPlaybackState('paused');
        if (typeof handleMainVideoPauseForVaultKeepAlive === 'function') {
          handleMainVideoPauseForVaultKeepAlive();
        }
      });

      // 2b. Seeked Event: Confirm seek landed at target
      video.addEventListener('seeked', () => {
        if (targetResumeTimestamp >= 3.0 && video.currentTime < 2.0 && (Date.now() - resumeInitiatedTime < 5000)) {
          try { video.currentTime = targetResumeTimestamp; } catch (e) {}
        } else if (video.currentTime > 0.5) {
          hasPlayedOrSeekedCurrentEpisode = true;
        }
        updateTimeDisplay();
        updateProgressBar();
        updateAniSkipOverlay();
        updateMediaSessionPlaybackState();
      });

      // 3. Time Update: Scrub Progress & History Tracking (Idle/Battery Throttled)
      video.addEventListener('timeupdate', () => {
        if (typeof checkAbLoopPlaybackTick === 'function') {
          checkAbLoopPlaybackTick();
        }
        if (!isPlayerControlsIdle && !document.hidden) {
          updateTimeDisplay();
          updateProgressBar();
        }
        if (typeof updateSteadyPlaybackAnchor === 'function') {
          updateSteadyPlaybackAnchor(video.currentTime);
        }
        updateAniSkipOverlay();
        updateEarlyUpNextOverlay();
        if (typeof checkSleepTimerEndOfEpisodeWarning === 'function') checkSleepTimerEndOfEpisodeWarning();
        trackWatchProgressThrottled();
      });

      // 4. Progress Buffering
      video.addEventListener('progress', () => {
        if (!isPlayerControlsIdle && !document.hidden) {
          updateBufferBar();
        }
      });

      // 5. Video Ended: Auto-Complete & Auto-Advance
      video.addEventListener('ended', () => {
        if (typeof abLoopState !== 'undefined' && abLoopState && abLoopState.enabled && abLoopState.aSec !== null && abLoopState.bSec !== null && abLoopState.bSec > abLoopState.aSec + 0.4) {
          if (typeof seekGuardState !== 'undefined' && seekGuardState) {
            seekGuardState.steadyAnchorSec = abLoopState.aSec;
            seekGuardState.lastObservedVideoSec = abLoopState.aSec;
            seekGuardState.steadyStartWallTs = Date.now();
          }
          video.currentTime = abLoopState.aSec;
          video.play().catch(() => {});
          return;
        }
        if (typeof handleMainVideoPauseForVaultKeepAlive === 'function') {
          handleMainVideoPauseForVaultKeepAlive();
        }
        handleVideoEnded();
      });

      // 6. Strict Speed Limiter Enforcement on Event
      video.addEventListener('ratechange', () => {
        if (video.playbackRate > 1.0) {
          video.playbackRate = 1.0;
          if (speedSelect) speedSelect.value = '1.0';
        }
      });

      initMediaSessionHandlers();
      applySubtitleScale();
      if (typeof applyLoadedPlayerComfortSettings === 'function') applyLoadedPlayerComfortSettings();
      if (typeof ResizeObserver === 'function' && !window.__ashPlayerOverlayRO) {
        try {
          const ro = new ResizeObserver(() => {
            syncPlayerOverlaySafeArea();
            if (typeof syncPlayerControlBarLayout === 'function') syncPlayerControlBarLayout();
          });
          const pc = document.getElementById('playerContainer');
          const pctrl = document.getElementById('playerControls');
          if (pc) ro.observe(pc);
          if (pctrl) ro.observe(pctrl);
          window.__ashPlayerOverlayRO = ro;
        } catch (e) {}
      }
      if (!window.__ashPlayerResizeBound) {
        window.__ashPlayerResizeBound = true;
        window.addEventListener('resize', () => {
          syncPlayerOverlaySafeArea();
          if (typeof syncPlayerControlBarLayout === 'function') syncPlayerControlBarLayout();
          if (typeof _syncOpenPlayerPopoverPortal === 'function') _syncOpenPlayerPopoverPortal();
        }, { passive: true });
        window.addEventListener('orientationchange', () => {
          setTimeout(() => {
            syncPlayerOverlaySafeArea();
            if (typeof syncPlayerControlBarLayout === 'function') syncPlayerControlBarLayout();
            if (typeof _syncOpenPlayerPopoverPortal === 'function') _syncOpenPlayerPopoverPortal();
          }, 120);
        }, { passive: true });
        document.addEventListener('fullscreenchange', () => {
          setTimeout(() => {
            syncPlayerOverlaySafeArea();
            if (typeof syncPlayerControlBarLayout === 'function') syncPlayerControlBarLayout();
            if (typeof _syncOpenPlayerPopoverPortal === 'function') _syncOpenPlayerPopoverPortal();
          }, 60);
        });
      }
      syncPlayerOverlaySafeArea();
      if (typeof syncPlayerControlBarLayout === 'function') syncPlayerControlBarLayout();
      document.addEventListener('click', (e) => {
        const pairs = [
          ['subtitleMenuWrap', 'subtitlePopover', () => closeSubtitlePopover()],
          ['captureMenuWrap', 'capturePopover', () => { if (typeof closeCapturePopover === 'function') closeCapturePopover(); }],
          ['toolsMenuWrap', 'toolsPopover', () => { if (typeof closeToolsPopover === 'function') closeToolsPopover(); }],
          ['playerSettingsWrap', 'playerSettingsPopover', () => { if (typeof closePlayerSettingsPopover === 'function') closePlayerSettingsPopover(); }],
          ['playerBarOverflowWrap', 'playerBarOverflowPopover', () => { if (typeof closePlayerBarOverflowPopover === 'function') closePlayerBarOverflowPopover(); }]
        ];
        pairs.forEach(([wrapId, popId, closeFn]) => {
          const wrap = document.getElementById(wrapId);
          const pop = document.getElementById(popId);
          const insideWrap = wrap && wrap.contains(e.target);
          const insidePop = pop && pop.contains(e.target);
          if (!insideWrap && !insidePop) {
            closeFn();
          }
        });
      });
      if (typeof initScrubMarkerHoverPreview === 'function') initScrubMarkerHoverPreview();
      if (typeof initPlayerDoubleTapAndDblClick === 'function') initPlayerDoubleTapAndDblClick();
      if (typeof initScreenLockUnlockInteractions === 'function') initScreenLockUnlockInteractions();
    }

    /* Resume Playback Engine */
    function applyPendingResume() {
      if (hasResumedEpisode || pendingResumeTime === null || pendingResumeTime === undefined) return;
      const targetTime = pendingResumeTime;
      if (targetTime > 0) {
        try {
          const dur = Number(video.duration);
          const hasValidDur = Number.isFinite(dur) && dur > 0;
          const clampedTarget = hasValidDur ? Math.min(targetTime, Math.max(0, dur - 0.5)) : targetTime;
          if ((hasValidDur && clampedTarget < dur) || video.readyState >= 1) {
            targetResumeTimestamp = clampedTarget;
            resumeInitiatedTime = Date.now();
            if (typeof seekGuardState !== 'undefined' && seekGuardState) {
              seekGuardState.steadyAnchorSec = clampedTarget;
              seekGuardState.lastObservedVideoSec = clampedTarget;
              seekGuardState.steadyStartWallTs = resumeInitiatedTime;
            }
            video.currentTime = clampedTarget;
            const landed = Math.abs((video.currentTime || 0) - clampedTarget) <= 3.0 || (video.seeking && video.readyState >= 2);
            if (landed) {
              hasResumedEpisode = true;
              pendingResumeTime = null;
              updateProgressBar();
              updateTimeDisplay();
              showPlayerToast(t('player.resuming_toast', { time: formatTime(clampedTarget) }));
            }
          }
        } catch (err) {
          console.warn('Resume seek deferred to subsequent media event:', err);
        }
      } else {
        hasResumedEpisode = true;
        pendingResumeTime = null;
      }
    }

    function handleAutoResume() {
      applyPendingResume();
    }

    /* Watch Progress LocalStorage Tracker (Throttled: 1.5s on AC, 12s on Battery/Idle) */
    function trackWatchProgressThrottled(forceSave = false) {
      if (video.seeking || (!hasResumedEpisode && pendingResumeTime > 0)) {
        return; // PREVENT OVERWRITING SAVED PROGRESS BEFORE RESUME COMPLETES
      }
      if (targetResumeTimestamp >= 3.0 && video.currentTime < 2.0 && (Date.now() - resumeInitiatedTime < 5000)) {
        return; // Browser seek settling shield: Do not overwrite with 0s while seek is settling
      }
      const now = Date.now();
      const saveInterval = (isOnBatteryPower || isPlayerControlsIdle) ? 12000 : 1500;
      if (!forceSave && (now - lastProgressSaveTime < saveInterval)) return;

      if (!currentAnime || !currentEpisode || !video.duration) return;
      if (typeof _activePlaybackSession !== 'undefined' && _activePlaybackSession) {
        if (_activePlaybackSession.loading) return;
        if (_activePlaybackSession.animeId && (_activePlaybackSession.animeId !== currentAnime.id || _activePlaybackSession.episodeId !== currentEpisode.id)) {
          return;
        }
      }
      if (typeof isEpisodeBelongingToAnime === 'function' && !isEpisodeBelongingToAnime(currentAnime.id, currentEpisode.id, currentEpisode)) {
        return;
      }

      const currentTime = video.currentTime;
      const duration = video.duration;
      const existingEpStore = watchHistory?.animes?.[currentAnime.id]?.episodes?.[currentEpisode.id];
      if (currentTime < 1.0 && video.paused && !hasPlayedOrSeekedCurrentEpisode && existingEpStore && Number(existingEpStore.currentTime || 0) >= 3.0) {
        return; // Never wipe a saved position with 0s on reload/navigation before user plays or seeks
      }
      lastProgressSaveTime = now;
      const percent = (currentTime / duration) * 100;

      if (!watchHistory.animes) watchHistory.animes = {};
      if (!watchHistory.animes[currentAnime.id]) {
        watchHistory.animes[currentAnime.id] = {
          animeId: currentAnime.id,
          title: currentAnime.title,
          lastEpisodeId: currentEpisode.id,
          lastWatchedAt: now,
          episodes: {}
        };
      }

      const animeStore = watchHistory.animes[currentAnime.id];
      animeStore.lastEpisodeId = currentEpisode.id;
      animeStore.lastWatchedAt = now;

      if (!animeStore.episodes) animeStore.episodes = {};
      let epStore = animeStore.episodes[currentEpisode.id];

      // Auto-completion at >= 90% watched (or preserve manual completion)
      const wasAlreadyCompleted = Boolean(epStore && epStore.completed === true);
      const isAutoCompleted = wasAlreadyCompleted || ((currentTime / duration) >= 0.90);

      animeStore.episodes[currentEpisode.id] = {
        episodeNumber: currentEpisode.episodeNumber,
        currentTime: Math.round(currentTime * 100) / 100,
        duration: Math.round(duration * 100) / 100,
        watchedPercent: Math.round(percent * 100) / 100,
        completed: isAutoCompleted,
        lastUpdated: now
      };

      watchHistory.lastWatched = {
        animeId: currentAnime.id,
        episodeId: currentEpisode.id,
        timestamp: now
      };
      watchHistory.lastUpdated = now;

      saveWatchHistory();
      updateWatchedToggleBtn();
      if (!wasAlreadyCompleted && isAutoCompleted) {
        if (typeof recordWatchActivity === 'function') recordWatchActivity(1, duration);
        maybeSyncEpisodeToAniList(currentAnime, currentEpisode.episodeNumber);
      }
    }

    function flushWatchProgressImmediate(isUnloading = false) {
      const canSaveCurrentPair = Boolean(
        currentAnime &&
        currentEpisode &&
        video &&
        (typeof isEpisodeBelongingToAnime !== 'function' || isEpisodeBelongingToAnime(currentAnime.id, currentEpisode.id, currentEpisode)) &&
        (typeof _activePlaybackSession === 'undefined' || !_activePlaybackSession || (
          !_activePlaybackSession.loading &&
          (!_activePlaybackSession.animeId || (_activePlaybackSession.animeId === currentAnime.id && _activePlaybackSession.episodeId === currentEpisode.id))
        ))
      );
      if (isUnloading && canSaveCurrentPair) {
        try {
          let bestSec = Number(video.currentTime || 0);
          if ((!Number.isFinite(bestSec) || bestSec < 0.5) && Number(pendingResumeTime) > 0.5) {
            bestSec = Number(pendingResumeTime);
          } else if ((!Number.isFinite(bestSec) || bestSec < 0.5) && video.paused && Number(targetResumeTimestamp) > 0.5) {
            bestSec = Number(targetResumeTimestamp);
          }
          if (Number.isFinite(bestSec) && bestSec > 0.5) {
            sessionStorage.setItem(STORAGE_RELOAD_RESUME_KEY, JSON.stringify({
              animeId: currentAnime.id,
              episodeId: currentEpisode.id,
              currentTime: Math.round(bestSec * 100) / 100,
              ts: Date.now()
            }));
          }
        } catch (e) {}
      }
      trackWatchProgressThrottled(true);
      if (isUnloading && typeof flushServerStateWithKeepalive === 'function') {
        flushServerStateWithKeepalive();
      }
    }

    /* Automatic Battery Status & Fullscreen/Idle Hardware Overlay Optimizer */
    function syncPlayerOverlaySafeArea() {
      const container = document.getElementById('playerContainer');
      const controls = document.getElementById('playerControls');
      const overlay = document.getElementById('centerPlayOverlay');
      const icon = document.getElementById('centerPlayIcon');
      const aniSkipBtn = document.getElementById('aniSkipFloatBtn');
      const upNextCard = document.getElementById('upNextEarlyCard');
      if (!container || !controls || !overlay || !icon) return;

      const containerH = container.clientHeight || 0;
      const containerW = container.clientWidth || 0;
      const controlsH = controls.offsetHeight || 0;
      if (containerH <= 0) return;

      const resetIconSizes = (sz) => {
        icon.classList.remove('w-8', 'h-8', 'w-9', 'h-9', 'w-11', 'h-11', 'sm:w-14', 'sm:h-14', 'opacity-0', 'pointer-events-none');
        if (sz === 'xs') {
          icon.classList.add('w-8', 'h-8');
        } else if (sz === 'sm') {
          icon.classList.add('w-9', 'h-9');
        } else {
          icon.classList.add('w-11', 'h-11', 'sm:w-14', 'sm:h-14');
        }
      };

      if (arePlayerControlsVisible() && controlsH > 0) {
        const desiredPad = Math.max(0, controlsH + 8);
        const freeH = Math.max(0, containerH - desiredPad);
        const hasVisibleUpNext = Boolean(upNextCard && !upNextCard.classList.contains('hidden'));
        if (freeH < 28) {
          overlay.style.paddingBottom = '0px';
          resetIconSizes('xs');
          icon.classList.add('opacity-0', 'pointer-events-none');
        } else {
          if (freeH < 44 || (containerW < 400 && hasVisibleUpNext)) {
            resetIconSizes('xs');
          } else if (freeH < 60) {
            resetIconSizes('sm');
          } else {
            resetIconSizes('md');
          }
          // Keep play/pause button dead center unless a cramped viewport would overlap controls.
          const iconH = icon.offsetHeight || (containerW >= 640 ? 56 : 44);
          const collisionPad = Math.max(0, (desiredPad * 2) + iconH - containerH);
          overlay.style.paddingBottom = Math.min(desiredPad, collisionPad) + 'px';
        }

        const baseBottom = controlsH + 8;
        if (aniSkipBtn) {
          const skipH = aniSkipBtn.offsetHeight || 32;
          const maxSkipBottom = Math.max(8, containerH - skipH - 6);
          aniSkipBtn.style.top = '';
          aniSkipBtn.style.bottom = Math.min(baseBottom, maxSkipBottom) + 'px';
        }
        if (upNextCard) {
          if (containerW < 480) {
            upNextCard.style.maxWidth = Math.max(108, Math.floor(containerW / 2 - 26)) + 'px';
          } else {
            upNextCard.style.maxWidth = '';
          }
          const cardH = upNextCard.offsetHeight || 60;
          if (baseBottom + cardH + 6 <= containerH && containerW >= 480) {
            upNextCard.style.top = '';
            upNextCard.style.bottom = baseBottom + 'px';
          } else {
            upNextCard.style.bottom = 'auto';
            upNextCard.style.top = '4px';
          }
        }
      } else {
        overlay.style.paddingBottom = '0px';
        resetIconSizes('md');
        if (aniSkipBtn) {
          aniSkipBtn.style.top = '';
          aniSkipBtn.style.bottom = '1rem';
        }
        if (upNextCard) {
          upNextCard.style.maxWidth = '';
          upNextCard.style.top = '';
          upNextCard.style.bottom = '1rem';
        }
      }
    }

    function arePlayerControlsVisible() {
      const container = document.getElementById('playerContainer');
      return Boolean(
        container
        && container.classList.contains('ash-controls-visible')
        && !container.classList.contains('ash-user-idle')
      );
    }

    const _PLAYER_POPOVER_IDS = ['toolsPopover', 'subtitlePopover', 'capturePopover', 'playerSettingsPopover', 'playerBarOverflowPopover'];
    const _playerPopoverHomeMap = new Map();

    function _shouldUseMobilePopoverPortal() {
      const w = (typeof window !== 'undefined' && Number.isFinite(Number(window.innerWidth))) ? Number(window.innerWidth) : 1024;
      if (w >= 640) return false;
      const container = document.getElementById('playerContainer');
      if (container && (container.classList.contains('ash-force-landscape') || container.classList.contains('ash-force-landscape-reverse'))) {
        return false;
      }
      return true;
    }

    function _ensurePlayerPopoverBackdrop(host) {
      let bd = document.getElementById('playerPopoverBackdrop');
      if (!bd) {
        bd = document.createElement('div');
        bd.id = 'playerPopoverBackdrop';
        bd.setAttribute('aria-hidden', 'true');
        bd.onclick = (ev) => {
          if (ev) ev.stopPropagation();
          closeAllPlayerPopovers();
        };
      }
      if (host && bd.parentNode !== host) {
        host.appendChild(bd);
      }
      return bd;
    }

    function _removePlayerPopoverBackdrop() {
      const bd = document.getElementById('playerPopoverBackdrop');
      if (bd && bd.parentNode) bd.parentNode.removeChild(bd);
    }

    function _mountPlayerPopover(popId) {
      const pop = document.getElementById(popId);
      if (!pop) return;
      if (!_playerPopoverHomeMap.has(popId) && pop.parentNode) {
        _playerPopoverHomeMap.set(popId, { parent: pop.parentNode, nextSibling: pop.nextSibling });
      }
      pop.classList.remove('hidden');
      const container = document.getElementById('playerContainer');
      if (container) container.classList.add('ash-popover-open');
      if (_shouldUseMobilePopoverPortal()) {
        const host = (typeof _getFullscreenElement === 'function' ? _getFullscreenElement() : null) || document.body;
        if (host) {
          _ensurePlayerPopoverBackdrop(host);
          pop.style.maxHeight = '';
          pop.classList.add('ash-popover-portaled');
          if (pop.parentNode !== host) host.appendChild(pop);
        }
      } else {
        const home = _playerPopoverHomeMap.get(popId);
        pop.classList.remove('ash-popover-portaled');
        if (home && home.parent && pop.parentNode !== home.parent) {
          if (home.nextSibling && home.nextSibling.parentNode === home.parent) {
            home.parent.insertBefore(pop, home.nextSibling);
          } else {
            home.parent.appendChild(pop);
          }
        }
        _removePlayerPopoverBackdrop();
      }
    }

    function _unmountPlayerPopover(popId) {
      const pop = document.getElementById(popId);
      if (pop) {
        pop.classList.add('hidden');
        pop.classList.remove('ash-popover-portaled');
        const home = _playerPopoverHomeMap.get(popId);
        if (home && home.parent && pop.parentNode !== home.parent) {
          if (home.nextSibling && home.nextSibling.parentNode === home.parent) {
            home.parent.insertBefore(pop, home.nextSibling);
          } else {
            home.parent.appendChild(pop);
          }
        }
      }
      if (!isAnyPlayerPopoverOpen()) {
        _removePlayerPopoverBackdrop();
        const container = document.getElementById('playerContainer');
        if (container) container.classList.remove('ash-popover-open');
      }
    }

    function _syncOpenPlayerPopoverPortal() {
      _PLAYER_POPOVER_IDS.forEach(id => {
        const el = document.getElementById(id);
        if (el && !el.classList.contains('hidden')) {
          _mountPlayerPopover(id);
          if (id === 'toolsPopover' && !_shouldUseMobilePopoverPortal() && typeof positionToolsPopover === 'function') {
            positionToolsPopover();
          }
        }
      });
    }

    function closeAllPlayerPopovers() {
      if (typeof closeSubtitlePopover === 'function') closeSubtitlePopover();
      if (typeof closeCapturePopover === 'function') closeCapturePopover();
      if (typeof closeToolsPopover === 'function') closeToolsPopover();
      if (typeof closePlayerSettingsPopover === 'function') closePlayerSettingsPopover();
      if (typeof closePlayerBarOverflowPopover === 'function') closePlayerBarOverflowPopover();
    }

    function isAnyPlayerPopoverOpen() {
      return _PLAYER_POPOVER_IDS.some(id => {
        const el = document.getElementById(id);
        return Boolean(el && !el.classList.contains('hidden'));
      });
    }

    function wakePlayerControls() {
      if (typeof isPlayerScreenLocked !== 'undefined' && isPlayerScreenLocked) return;
      const container = document.getElementById('playerContainer');
      const wasVisible = arePlayerControlsVisible();
      if (!wasVisible) {
        lastControlsWakeFromHiddenTs = Date.now();
      }
      if (container) container.classList.add('ash-controls-visible');
      if (isPlayerControlsIdle || !wasVisible) {
        isPlayerControlsIdle = false;
        if (container) container.classList.remove('ash-user-idle');
        updateTimeDisplay();
        updateProgressBar();
        updateBufferBar();
      }
      syncPlayerOverlaySafeArea();
      if (idleControlsTimer) clearTimeout(idleControlsTimer);
      const idleSec = Number(userSettings?.player?.controlsIdleHideSeconds);
      const idleMs = Number.isFinite(idleSec) ? Math.max(1000, Math.min(30000, Math.round(idleSec * 1000))) : 2500;
      if (video && !video.paused && !video.ended && !isAnyPlayerPopoverOpen()) {
        idleControlsTimer = setTimeout(() => {
          if (video && !video.paused && !video.ended && !isAnyPlayerPopoverOpen()) {
            isPlayerControlsIdle = true;
            if (container) {
              container.classList.add('ash-user-idle');
              container.classList.remove('ash-controls-visible');
            }
            syncPlayerOverlaySafeArea();
          }
        }, idleMs);
      }
    }

    function hidePlayerControls() {
      if (idleControlsTimer) clearTimeout(idleControlsTimer);
      isPlayerControlsIdle = true;
      const container = document.getElementById('playerContainer');
      if (container) {
        container.classList.add('ash-user-idle');
        container.classList.remove('ash-controls-visible');
      }
      syncPlayerOverlaySafeArea();
      closeAllPlayerPopovers();
    }

    function handleCenterPlayButtonClick(event) {
      if (typeof isPlayerScreenLocked !== 'undefined' && isPlayerScreenLocked) {
        if (event) {
          event.stopPropagation();
          event.preventDefault();
        }
        if (typeof showScreenLockUnlockPill === 'function') showScreenLockUnlockPill();
        return;
      }
      if (Date.now() - lastControlsWakeFromHiddenTs < 350) {
        if (event) {
          event.stopPropagation();
          event.preventDefault();
        }
        return;
      }
      if (event) event.stopPropagation();
      togglePlay();
      wakePlayerControls();
    }

    let _pendingSurfaceTapTimer = null;
    let lastTouchDoubleTapTs = 0;
    let lastTouchSurfaceTs = 0;

    function _togglePlayerControlsSurface() {
      if (arePlayerControlsVisible()) {
        if (Date.now() - lastControlsWakeFromHiddenTs < 350) {
          return;
        }
        hidePlayerControls();
      } else {
        wakePlayerControls();
      }
    }

    function handleVideoSurfaceTap(event) {
      const target = event && event.target;
      if (target && typeof target.closest === 'function') {
        if (target.closest('#centerPlayIcon, #playerControls, #aniSkipFloatBtn, #upNextEarlyCard, #autoAdvanceOverlay, #sleepWarningBanner, #seekUndoFloatPill, #screenLockUnlockPill')) {
          return;
        }
      }
      if (typeof isPlayerScreenLocked !== 'undefined' && isPlayerScreenLocked) {
        if (event) {
          event.stopPropagation();
          event.preventDefault();
        }
        if (typeof showScreenLockUnlockPill === 'function') showScreenLockUnlockPill();
        return;
      }
      const now = Date.now();
      // Ignore synthetic click immediately after a mobile touch double-tap seek
      if (now - lastTouchDoubleTapTs < 450) {
        return;
      }
      const isTouchClick = Boolean(
        (event && event.sourceCapabilities && event.sourceCapabilities.firesTouchEvents) ||
        (event && event.pointerType === 'touch') ||
        (now - lastTouchSurfaceTs < 600)
      );
      if (!isTouchClick && event && event.detail >= 2) {
        // On desktop, second click of a double-click is handled by dblclick -> toggleFullscreen()
        if (_pendingSurfaceTapTimer) {
          clearTimeout(_pendingSurfaceTapTimer);
          _pendingSurfaceTapTimer = null;
        }
        return;
      }
      // Delay single-tap/click slightly so desktop dblclick OR mobile double-tap can cancel it cleanly
      if (_pendingSurfaceTapTimer) clearTimeout(_pendingSurfaceTapTimer);
      _pendingSurfaceTapTimer = setTimeout(() => {
        _pendingSurfaceTapTimer = null;
        if (Date.now() - lastTouchDoubleTapTs < 450) return;
        _togglePlayerControlsSurface();
      }, 260);
    }

    function initBatteryAndIdlePowerSaver() {
      if (window.__ashBatteryPowerBound) return;
      window.__ashBatteryPowerBound = true;
      const container = document.getElementById('playerContainer');
      const controls = document.getElementById('playerControls');
      if (container) {
        container.addEventListener('click', (event) => {
          if (Date.now() - lastControlsWakeFromHiddenTs < 350) {
            const target = event && event.target;
            if (target && typeof target.closest === 'function' && target.closest('#playerControls, #centerPlayIcon')) {
              event.stopPropagation();
              event.preventDefault();
            }
          }
        }, true);
        let _lastPlayerMouseX = null;
        let _lastPlayerMouseY = null;
        container.addEventListener('mousemove', (ev) => {
          if (ev && ev.sourceCapabilities && ev.sourceCapabilities.firesTouchEvents) return;
          if (ev && typeof ev.clientX === 'number' && typeof ev.clientY === 'number') {
            if (ev.clientX === _lastPlayerMouseX && ev.clientY === _lastPlayerMouseY) return;
            _lastPlayerMouseX = ev.clientX;
            _lastPlayerMouseY = ev.clientY;
          }
          if (typeof isPlayerScreenLocked !== 'undefined' && isPlayerScreenLocked) {
            if (typeof showScreenLockUnlockPill === 'function') showScreenLockUnlockPill();
            return;
          }
          wakePlayerControls();
        }, { passive: true });
        container.addEventListener('mouseleave', () => {
          if (video && !video.paused && !video.ended && !isAnyPlayerPopoverOpen()) {
            hidePlayerControls();
          }
        }, { passive: true });
      }
      if (controls) {
        ['click', 'touchstart', 'input', 'change'].forEach(evt => {
          controls.addEventListener(evt, () => {
            if (arePlayerControlsVisible()) {
              wakePlayerControls();
            }
          }, { passive: true });
        });
      }
      window.addEventListener('keydown', (e) => {
        const watchPage = document.getElementById('page-watch');
        if (watchPage && watchPage.classList.contains('hidden')) return;
        const target = e && e.target;
        if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
        wakePlayerControls();
      }, { passive: true });

      document.addEventListener('visibilitychange', () => {
        const canKeepAlive = (typeof vaultKeepAliveDesired !== 'undefined' && Boolean(vaultKeepAliveDesired)) &&
          (typeof userCancelledVaultDownload === 'undefined' || !userCancelledVaultDownload);
        if (document.hidden) {
          document.body.classList.add('ash-tab-hidden');
          flushWatchProgressImmediate();
          if (canKeepAlive && typeof isMainVideoActivelyPlaying === 'function' && !isMainVideoActivelyPlaying() && typeof ensureVaultKeepAliveAudioElement === 'function') {
            const kaAudio = ensureVaultKeepAliveAudioElement();
            if (kaAudio && kaAudio.paused) {
              kaAudio.muted = false;
              kaAudio.volume = 0.28;
              kaAudio.play().catch(() => {});
            }
            if (typeof updateVaultDownloadMediaSession === 'function' && typeof vaultKeepAliveLastMeta !== 'undefined') {
              updateVaultDownloadMediaSession(vaultKeepAliveLastMeta.label, vaultKeepAliveLastMeta.loaded, vaultKeepAliveLastMeta.total, true);
            }
          }
        } else {
          document.body.classList.remove('ash-tab-hidden');
          updateTimeDisplay();
          updateProgressBar();
          if (typeof syncPlayerOverlaySafeArea === 'function') {
            requestAnimationFrame(syncPlayerOverlaySafeArea);
          }
          if (canKeepAlive) {
            if (typeof acquireVaultWakeLock === 'function') acquireVaultWakeLock();
            if (typeof primeVaultBackgroundKeepAlive === 'function') primeVaultBackgroundKeepAlive();
          }
          if (typeof resumePendingVaultQueueIfReady === 'function') {
            resumePendingVaultQueueIfReady();
          }
          if (typeof checkHealthStats === 'function') {
            checkHealthStats();
          }
          if (typeof refreshOfflineVaultConnectionStat === 'function' && (typeof lastKnownServerReachable === 'undefined' || lastKnownServerReachable !== true)) {
            refreshOfflineVaultConnectionStat();
          }
        }
      });

      window.addEventListener('focus', () => {
        if (typeof checkHealthStats === 'function') {
          checkHealthStats();
        }
        const vaultModal = document.getElementById('offlineVaultModal');
        if (vaultModal && !vaultModal.classList.contains('hidden') && typeof refreshOfflineVaultConnectionStat === 'function') {
          refreshOfflineVaultConnectionStat();
        }
      }, { passive: true });

      window.addEventListener('pagehide', () => {
        flushWatchProgressImmediate(true);
        _revokeLocalVideoObjectUrl();
        _revokeVaultMediaObjectUrls();
      });

      window.addEventListener('beforeunload', () => {
        flushWatchProgressImmediate(true);
      });

      if ('getBattery' in navigator && typeof navigator.getBattery === 'function') {
        navigator.getBattery().then(battery => {
          const syncBatteryState = () => {
            const onBat = !battery.charging;
            const changed = (onBat !== isOnBatteryPower);
            isOnBatteryPower = onBat;
            if (typeof applyUiAppearanceSettings === 'function') {
              applyUiAppearanceSettings();
            } else {
              document.body.classList.toggle('ash-on-battery', onBat);
            }
            const batMode = userSettings?.ui?.batteryMode || 'auto';
            if (changed && onBat && batMode === 'auto') {
              showFloatingToast(t('player.battery_saver_toast'));
            }
          };
          syncBatteryState();
          battery.addEventListener('chargingchange', syncBatteryState);
        }).catch(() => {});
      }
    }

    function findNextPlayableEpisode(fromEpisode = currentEpisode) {
      if (!fromEpisode || !Array.isArray(currentEpisodeList) || currentEpisodeList.length === 0) return null;
      const currentIndex = currentEpisodeList.findIndex(ep => ep && ep.id === fromEpisode.id);
      if (currentIndex === -1) return null;
      const seriesPurged = Boolean(currentAnime && currentAnime.filesPurged);
      for (let i = currentIndex + 1; i < currentEpisodeList.length; i++) {
        const candidate = currentEpisodeList[i];
        if (!candidate || candidate.isMissingPlaceholder) continue;
        const epInVault = typeof isEpisodeInOfflineVault === 'function' && isEpisodeInOfflineVault(candidate.id);
        if ((candidate.purged || seriesPurged) && !epInVault) continue;
        return candidate;
      }
      return null;
    }

    /* Video Ended Action: Auto-Advance */
    function handleVideoEnded() {
      if (!currentEpisode) {
        if (typeof handleSleepTimerOnEpisodeEnd === 'function') handleSleepTimerOnEpisodeEnd();
        return;
      }
      // Mark as 100% completed
      if (currentAnime && currentEpisode) {
        const wasCompletedBeforeEnd = Boolean(watchHistory?.animes?.[currentAnime.id]?.episodes?.[currentEpisode.id]?.completed);
        const now = Date.now();
        const duration = (video && video.duration) || 1420;
        if (!watchHistory.animes) watchHistory.animes = {};
        if (!watchHistory.animes[currentAnime.id]) {
          watchHistory.animes[currentAnime.id] = {
            animeId: currentAnime.id,
            title: currentAnime.title,
            lastEpisodeId: currentEpisode.id,
            lastWatchedAt: now,
            episodes: {}
          };
        }
        if (!watchHistory.animes[currentAnime.id].episodes) {
          watchHistory.animes[currentAnime.id].episodes = {};
        }
        watchHistory.animes[currentAnime.id].lastEpisodeId = currentEpisode.id;
        watchHistory.animes[currentAnime.id].lastWatchedAt = now;
        watchHistory.animes[currentAnime.id].episodes[currentEpisode.id] = {
          episodeNumber: currentEpisode.episodeNumber,
          currentTime: duration,
          duration: duration,
          watchedPercent: 100.0,
          completed: true,
          lastUpdated: now
        };
        watchHistory.lastWatched = {
          animeId: currentAnime.id,
          episodeId: currentEpisode.id,
          timestamp: now
        };
        watchHistory.lastUpdated = now;
        saveWatchHistory();
        renderEpisodePlaylist();
        updateWatchedToggleBtn();
        if (!wasCompletedBeforeEnd) {
          if (typeof recordWatchActivity === 'function') recordWatchActivity(1, duration);
          maybeSyncEpisodeToAniList(currentAnime, currentEpisode.episodeNumber);
        }
      }

      // Sleep Timer: "Bu bölüm bitince dur" overrides auto-advance
      if (typeof handleSleepTimerOnEpisodeEnd === 'function' && handleSleepTimerOnEpisodeEnd()) {
        return;
      }

      // Check auto-advance
      if (userSettings.player.autoPlayNext) {
        const nextEpisode = findNextPlayableEpisode(currentEpisode);
        if (nextEpisode) {
          triggerAutoAdvanceCountdown(nextEpisode);
        } else {
          showFloatingToast(t('player.series_completed_toast'));
        }
      }
    }

    function triggerAutoAdvanceCountdown(nextEpisode) {
      autoAdvanceSecondsLeft = 3;
      autoAdvanceOverlay.classList.remove('hidden');
      document.getElementById('autoAdvanceTitle').textContent = t('player.upnext_title', { ep: nextEpisode.episodeNumber });
      autoAdvanceTimer.textContent = t('player.upnext_timer', { sec: autoAdvanceSecondsLeft });

      if (autoAdvanceInterval) clearInterval(autoAdvanceInterval);
      autoAdvanceInterval = setInterval(() => {
        autoAdvanceSecondsLeft--;
        if (autoAdvanceSecondsLeft > 0) {
          autoAdvanceTimer.textContent = t('player.upnext_timer', { sec: autoAdvanceSecondsLeft });
        } else {
          clearInterval(autoAdvanceInterval);
          autoAdvanceOverlay.classList.add('hidden');
          const prevEp = currentEpisode;
          loadEpisodeInPlayer(nextEpisode, true);
          if (typeof _notifySkippedMissingIfAny === 'function') _notifySkippedMissingIfAny(prevEp, nextEpisode);
        }
      }, 1000);
    }

    function executeAutoAdvanceNow() {
      if (autoAdvanceInterval) clearInterval(autoAdvanceInterval);
      autoAdvanceOverlay.classList.add('hidden');
      const nextEp = findNextPlayableEpisode(currentEpisode);
      if (nextEp) {
        const prevEp = currentEpisode;
        loadEpisodeInPlayer(nextEp, true);
        if (typeof _notifySkippedMissingIfAny === 'function') _notifySkippedMissingIfAny(prevEp, nextEp);
      }
    }

    function cancelAutoAdvance() {
      if (autoAdvanceInterval) clearInterval(autoAdvanceInterval);
      autoAdvanceOverlay.classList.add('hidden');
    }

    /* Player Controls Helpers */
    function togglePlay() {
      if (!video) return;
      if (video.paused || video.ended) {
        video.play().catch(() => {});
      } else {
        video.pause();
      }
    }

    function toggleMute() {
      if (!video) return;
      video.muted = !video.muted;
      userSettings.player.isMuted = video.muted;
      setMuteButtonUI(video.muted || video.volume === 0);
      saveUserSettings();
    }

    function handleVolumeChange(val) {
      if (!video) return;
      video.volume = parseFloat(val);
      video.muted = false;
      userSettings.player.isMuted = false;
      userSettings.player.defaultVolume = video.volume;
      setMuteButtonUI(video.volume === 0);
      saveUserSettings();
    }

    /* Strict Playback Speed Change (<= 1.0x only) */
    function formatSpeedSelectVal(s) {
      const n = Number(s);
      if (n <= 0.5) return '0.5';
      if (n <= 0.75) return '0.75';
      return '1.0';
    }

    function changeSpeed(val) {
      if (!video) return;
      const speed = Math.min(1.0, Math.max(0.25, parseFloat(val) || 1.0));
      video.playbackRate = speed;
      userSettings.player.defaultSpeed = speed;
      if (speedSelect) speedSelect.value = formatSpeedSelectVal(speed);
      saveUserSettings();
      if (typeof renderPlayerSettingsUI === 'function') renderPlayerSettingsUI();
    }

    /* Configurable Skip Step Jump */
    function skipTime(delta) {
      if (typeof isPlayerScreenLocked !== 'undefined' && isPlayerScreenLocked) {
        if (typeof showScreenLockUnlockPill === 'function') showScreenLockUnlockPill();
        return;
      }
      if (!video || !video.duration) return;
      hasResumedEpisode = true;
      pendingResumeTime = null;
      targetResumeTimestamp = 0;
      const preSeekSec = video.currentTime || 0;
      const target = Math.min(video.duration, Math.max(0, preSeekSec + delta));
      if (typeof captureSeekProtectionBeforeJump === 'function') {
        captureSeekProtectionBeforeJump(preSeekSec, target);
      }
      video.currentTime = target;
      updateProgressBar();
      updateTimeDisplay();
    }

    function skipOpening() {
      if (typeof isPlayerScreenLocked !== 'undefined' && isPlayerScreenLocked) {
        if (typeof showScreenLockUnlockPill === 'function') showScreenLockUnlockPill();
        return;
      }
      if (!video || !video.duration) return;
      const cur = video.currentTime || 0;
      const op = activeAniSkipData && activeAniSkipData.op;
      const ed = activeAniSkipData && activeAniSkipData.ed;
      if (op && cur < op.endTime - 1.5 && (cur >= op.startTime - 15 || cur < 180)) {
        hasResumedEpisode = true;
        pendingResumeTime = null;
        targetResumeTimestamp = 0;
        const targetOpEnd = Math.min(video.duration, op.endTime);
        if (typeof captureSeekProtectionBeforeJump === 'function') {
          captureSeekProtectionBeforeJump(cur, targetOpEnd);
        }
        video.currentTime = targetOpEnd;
        updateProgressBar();
        updateTimeDisplay();
        updateAniSkipOverlay();
        showPlayerToast(t('player.op_skipped_aniskip', { time: formatTime(op.endTime) }), 'skipNext');
        return;
      }
      if (ed && cur >= ed.startTime - 5 && cur < ed.endTime - 1.5) {
        hasResumedEpisode = true;
        pendingResumeTime = null;
        targetResumeTimestamp = 0;
        const targetEdEnd = Math.min(video.duration, ed.endTime);
        if (typeof captureSeekProtectionBeforeJump === 'function') {
          captureSeekProtectionBeforeJump(cur, targetEdEnd);
        }
        video.currentTime = targetEdEnd;
        updateProgressBar();
        updateTimeDisplay();
        updateAniSkipOverlay();
        showPlayerToast(t('player.ed_skipped_aniskip', { time: formatTime(ed.endTime) }), 'skipNext');
        return;
      }
      const customOpSkip = Math.max(10, Math.min(300, Math.round(Number(userSettings?.player?.opSkipSeconds) || 85)));
      skipTime(customOpSkip);
      showPlayerToast(t('player.op_skipped_custom', { sec: customOpSkip }), 'skipNext');
    }

    async function fetchAniSkipForEpisode(animeId, episodeNumber, durationSec) {
      const token = ++aniSkipFetchToken;
      activeAniSkipData = null;
      const opLabel = document.getElementById('skipOpeningLabel');
      const customOpSkip = Math.max(10, Math.min(300, Math.round(Number(userSettings?.player?.opSkipSeconds) || 85)));
      if (opLabel) opLabel.textContent = t('player.skip_op_btn_sec', { sec: customOpSkip });
      updateAniSkipOverlay();
      if (typeof renderScrubMarkers === 'function') renderScrubMarkers();
      if (!animeId || !episodeNumber) return;
      try {
        const qs = `animeId=${encodeURIComponent(animeId)}&episode=${encodeURIComponent(episodeNumber)}&length=${Math.round(durationSec || 0)}`;
        const res = await apiFetch('/api/aniskip?' + qs);
        if (!res.ok) return;
        const data = await res.json();
        if (token !== aniSkipFetchToken) return;
        if (data && data.found) {
          activeAniSkipData = data;
          if (opLabel && data.op) {
            opLabel.textContent = t('player.skip_op_btn_time', { time: formatTime(data.op.endTime) });
          }
          updateAniSkipOverlay();
          if (typeof renderScrubMarkers === 'function') renderScrubMarkers();
        }
      } catch (e) {}
    }

    function _getCurrentAniSkipInterval() {
      if (!video || !activeAniSkipData || !Array.isArray(activeAniSkipData.intervals)) return null;
      const cur = video.currentTime || 0;
      return activeAniSkipData.intervals.find(iv => cur >= iv.startTime && cur < (iv.endTime - 1.2)) || null;
    }

    function updateAniSkipOverlay() {
      const btn = document.getElementById('aniSkipFloatBtn');
      const lbl = document.getElementById('aniSkipFloatLabel');
      if (!btn || !lbl) return;
      if (userSettings?.player?.showFloatingAniSkip === false) {
        btn.classList.add('hidden');
        return;
      }
      const activeIv = _getCurrentAniSkipInterval();
      if (activeIv) {
        const isOp = String(activeIv.type || '').includes('op');
        lbl.textContent = activeIv.label || t(isOp ? 'player.aniskip_op_btn' : 'player.aniskip_ed_btn');
        btn.classList.remove('hidden');
      } else {
        btn.classList.add('hidden');
      }
    }

    function triggerActiveAniSkip() {
      if (typeof isPlayerScreenLocked !== 'undefined' && isPlayerScreenLocked) {
        if (typeof showScreenLockUnlockPill === 'function') showScreenLockUnlockPill();
        return;
      }
      const activeIv = _getCurrentAniSkipInterval();
      if (!activeIv || !video || !video.duration) {
        skipOpening();
        return;
      }
      hasResumedEpisode = true;
      pendingResumeTime = null;
      targetResumeTimestamp = 0;
      const preSeekSec = video.currentTime || 0;
      const targetSec = Math.min(video.duration, activeIv.endTime);
      if (typeof captureSeekProtectionBeforeJump === 'function') {
        captureSeekProtectionBeforeJump(preSeekSec, targetSec);
      }
      video.currentTime = targetSec;
      updateProgressBar();
      updateTimeDisplay();
      updateAniSkipOverlay();
      showPlayerToast((activeIv.label || t('player.scene_skipped_default')) + ' (' + formatTime(activeIv.endTime) + ')', 'skipNext');
    }

    function toggleSubtitlePopover(e) {
      if (e) e.stopPropagation();
      if (typeof closeCapturePopover === 'function') closeCapturePopover();
      if (typeof closeToolsPopover === 'function') closeToolsPopover();
      if (typeof closePlayerSettingsPopover === 'function') closePlayerSettingsPopover();
      if (typeof closePlayerBarOverflowPopover === 'function') closePlayerBarOverflowPopover();
      const pop = document.getElementById('subtitlePopover');
      if (!pop) return;
      const isHidden = pop.classList.contains('hidden');
      if (isHidden) {
        renderSubtitlePopover();
        _mountPlayerPopover('subtitlePopover');
        if (typeof wakePlayerControls === 'function') wakePlayerControls();
      } else {
        _unmountPlayerPopover('subtitlePopover');
        if (typeof wakePlayerControls === 'function') wakePlayerControls();
      }
    }

    function closeSubtitlePopover() {
      const pop = document.getElementById('subtitlePopover');
      const wasOpen = Boolean(pop && !pop.classList.contains('hidden'));
      _unmountPlayerPopover('subtitlePopover');
      if (wasOpen && typeof wakePlayerControls === 'function') wakePlayerControls();
    }

    function renderSubtitlePopover() {
      const listEl = document.getElementById('subtitleTrackList');
      const offBadge = document.getElementById('subOffsetBadge');
      const dlWrap = document.getElementById('subDownloadWrap');
      const dlLink = document.getElementById('subDownloadLink');
      const btnLbl = document.getElementById('subMenuBtnLabel');

      if (offBadge) {
        const scopeLabel = t(currentSubOffsetScope === 'series' ? 'player.sub_scope_series' : 'player.sub_scope_episode');
        offBadge.textContent = `${scopeLabel}: ${(currentSubOffsetSec > 0 ? '+' : '') + currentSubOffsetSec.toFixed(1)}s`;
      }

      if (listEl && video) {
        const tracks = Array.from(video.textTracks || []);
        const subMeta = Array.isArray(currentEpisode?.subtitles) ? currentEpisode.subtitles : [];
        if (tracks.length === 0) {
          listEl.innerHTML = `<div class="text-[11px] text-zinc-500 py-1">${escapeHtmlStr(t('player.no_external_subs'))}</div>`;
          if (btnLbl) btnLbl.textContent = t('player.sub_btn');
          if (dlWrap) dlWrap.classList.add('hidden');
        } else {
          let activeTrackIdx = -1;
          tracks.forEach((tr, i) => {
            if (tr.mode === 'showing') activeTrackIdx = i;
          });
          if (btnLbl) {
            btnLbl.textContent = activeTrackIdx >= 0 ? (tracks[activeTrackIdx].label || t('player.sub_on')) : t('player.sub_off');
          }

          const items = tracks.map((tr, i) => {
            const isOn = (i === activeTrackIdx);
            const label = escapeHtmlStr(tr.label || tr.language || t('player.sub_track_num', { num: i + 1 }));
            return `<button onclick="selectSubtitleTrack(${i})" class="w-full text-left px-2.5 py-1.5 rounded-lg text-[11px] flex items-center justify-between transition ${isOn ? 'bg-accent-subtle border border-accent-subtle text-accent font-semibold' : 'bg-zinc-900/90 border border-zinc-800 text-zinc-300 hover:border-zinc-600'}"><span class="truncate">${label}</span><span>${isOn ? '✔' : ''}</span></button>`;
          });
          items.push(`<button onclick="selectSubtitleTrack(-1)" class="w-full text-left px-2.5 py-1.5 rounded-lg text-[11px] flex items-center justify-between transition ${activeTrackIdx === -1 ? 'bg-zinc-800 border border-zinc-600 text-white font-semibold' : 'bg-zinc-900/90 border border-zinc-800 text-zinc-400 hover:text-zinc-200'}"><span>${escapeHtmlStr(t('player.sub_disable_opt'))}</span><span>${activeTrackIdx === -1 ? '✔' : ''}</span></button>`);
          listEl.innerHTML = items.join('');

          const rawSubUrl = (activeTrackIdx >= 0 && subMeta[activeTrackIdx]) ? subMeta[activeTrackIdx].url : (subMeta[0]?.url || '');
          const activeSubUrl = sanitizeHttpOrLocalUrl(rawSubUrl, '');
          const sep = activeSubUrl.includes('?') ? '&' : '?';
          const safeDlHref = activeSubUrl ? sanitizeHttpOrLocalUrl(activeSubUrl + sep + 'download=1', '') : '';
          if (dlWrap && dlLink && safeDlHref) {
            dlLink.href = safeDlHref;
            dlWrap.classList.remove('hidden');
          } else if (dlWrap) {
            dlWrap.classList.add('hidden');
          }
        }
      }

      const styleCfg = getActiveSubtitleStyle();
      document.querySelectorAll('.sub-scale-btn').forEach(b => {
        const s = b.getAttribute('data-scale');
        b.className = (s === styleCfg.size)
          ? 'sub-scale-btn min-h-[32px] py-1 rounded border border-accent bg-accent-subtle text-accent text-[10px] font-semibold'
          : 'sub-scale-btn min-h-[32px] py-1 rounded bg-zinc-900 border border-zinc-800 hover:border-zinc-600 text-[10px] text-zinc-300';
      });
      if (typeof renderSubtitleStyleSettingsUI === 'function') renderSubtitleStyleSettingsUI();
    }

    function selectSubtitleTrack(idx) {
      if (!video || !video.textTracks) return;
      const tracks = video.textTracks;
      for (let i = 0; i < tracks.length; i++) {
        tracks[i].mode = (i === idx) ? 'showing' : 'disabled';
      }
      const selected = (idx >= 0 && idx < tracks.length) ? tracks[idx] : null;
      if (selected && (!selected.cues || selected.cues.length === 0)) {
        const onCuesLoaded = () => {
          if (selected.mode !== 'showing') return;
          if (currentSubOffsetSec !== 0) applySubtitleOffsetToTracks();
          applySubtitleCuePositionToTracks();
        };
        if (typeof selected.addEventListener === 'function') {
          selected.addEventListener('cuechange', onCuesLoaded, { once: true });
        }
        const trackEls = Array.from(video.querySelectorAll('track'));
        const trackEl = trackEls.find(el => el.track === selected) || trackEls[idx];
        if (trackEl) {
          trackEl.addEventListener('load', onCuesLoaded, { once: true });
        }
      }
      if (currentSubOffsetSec !== 0) applySubtitleOffsetToTracks();
      applySubtitleCuePositionToTracks();
      renderSubtitlePopover();
      if (typeof renderPlayerSettingsUI === 'function') renderPlayerSettingsUI();
    }

    function _resolveSavedSubtitleOffset(animeId, episodeId) {
      const map = userExtras?.subtitleOffsets;
      if (!map || typeof map !== 'object') return 0;
      if (episodeId && map.episodes && Object.prototype.hasOwnProperty.call(map.episodes, episodeId)) {
        const epVal = Number(map.episodes[episodeId]);
        if (Number.isFinite(epVal) && epVal !== 0) {
          currentSubOffsetScope = 'episode';
          return Math.round(Math.max(-60, Math.min(60, epVal)) * 10) / 10;
        }
      }
      if (animeId && map.series && Object.prototype.hasOwnProperty.call(map.series, animeId)) {
        const serVal = Number(map.series[animeId]);
        if (Number.isFinite(serVal) && serVal !== 0) {
          currentSubOffsetScope = 'series';
          return Math.round(Math.max(-60, Math.min(60, serVal)) * 10) / 10;
        }
      }
      return 0;
    }

    function _persistCurrentSubtitleOffset() {
      if (!userExtras || typeof userExtras !== 'object') return;
      if (!userExtras.subtitleOffsets || typeof userExtras.subtitleOffsets !== 'object') {
        userExtras.subtitleOffsets = { series: {}, episodes: {} };
      }
      if (!userExtras.subtitleOffsets.series) userExtras.subtitleOffsets.series = {};
      if (!userExtras.subtitleOffsets.episodes) userExtras.subtitleOffsets.episodes = {};
      const val = Math.round(Math.max(-60, Math.min(60, Number(currentSubOffsetSec || 0))) * 10) / 10;
      if (currentSubOffsetScope === 'series') {
        const aid = currentAnime?.id || currentSeriesDetailAnime?.id || '';
        if (!aid) return;
        if (val === 0) delete userExtras.subtitleOffsets.series[aid];
        else userExtras.subtitleOffsets.series[aid] = val;
        if (currentEpisode?.id) delete userExtras.subtitleOffsets.episodes[currentEpisode.id];
      } else {
        const eid = currentEpisode?.id || '';
        if (!eid) return;
        if (val === 0) delete userExtras.subtitleOffsets.episodes[eid];
        else userExtras.subtitleOffsets.episodes[eid] = val;
      }
      if (typeof saveUserExtras === 'function') saveUserExtras();
    }

    function setSubtitleOffsetScope(scope) {
      currentSubOffsetScope = (scope === 'series') ? 'series' : 'episode';
      if (currentEpisode || currentAnime) {
        _persistCurrentSubtitleOffset();
      }
      renderSubtitlePopover();
      if (typeof renderPlayerSettingsUI === 'function') renderPlayerSettingsUI();
    }

    function shiftSubtitleOffset(delta, showToast = false) {
      currentSubOffsetSec = Math.max(-60, Math.min(60, Math.round((currentSubOffsetSec + delta) * 10) / 10));
      applySubtitleOffsetToTracks();
      _persistCurrentSubtitleOffset();
      renderSubtitlePopover();
      if (typeof renderPlayerSettingsUI === 'function') renderPlayerSettingsUI();
      if (showToast && typeof showPlayerToast === 'function') {
        const scopeTxt = t(currentSubOffsetScope === 'series' ? 'player.sub_scope_series' : 'player.sub_scope_episode');
        const signTxt = (currentSubOffsetSec > 0 ? '+' : '') + currentSubOffsetSec.toFixed(1) + 's';
        showPlayerToast(t('player.sub_sync_toast', { scope: scopeTxt, offset: signTxt }), 'message');
      }
    }

    function resetSubtitleOffset() {
      currentSubOffsetSec = 0;
      applySubtitleOffsetToTracks();
      _persistCurrentSubtitleOffset();
      renderSubtitlePopover();
      if (typeof renderPlayerSettingsUI === 'function') renderPlayerSettingsUI();
    }

    function setSubtitleOffsetExact(rawSeconds) {
      const parsed = parseFloat(rawSeconds);
      currentSubOffsetSec = Number.isFinite(parsed)
        ? Math.max(-60, Math.min(60, Math.round(parsed * 10) / 10))
        : 0;
      applySubtitleOffsetToTracks();
      _persistCurrentSubtitleOffset();
      renderSubtitlePopover();
      if (typeof renderPlayerSettingsUI === 'function') renderPlayerSettingsUI();
    }

    function applySubtitleOffsetToTracks() {
      if (!video || !video.textTracks) return;
      const offset = Number(currentSubOffsetSec || 0);
      const tracks = video.textTracks;
      for (let i = 0; i < tracks.length; i++) {
        const tr = tracks[i];
        const cues = tr.cues;
        if (!cues || cues.length === 0) continue;
        // Snapshot live TextTrackCueList before mutating startTime/endTime so browser re-sorting cannot skip cues
        const cueList = Array.from(cues);
        for (let j = 0; j < cueList.length; j++) {
          const cue = cueList[j];
          if (cue._ashOrigStart === undefined) {
            cue._ashOrigStart = cue.startTime;
            cue._ashOrigEnd = cue.endTime;
          }
          const shiftedStart = Math.max(0, cue._ashOrigStart + offset);
          const shiftedEnd = Math.max(shiftedStart + 0.05, cue._ashOrigEnd + offset);
          try {
            cue.startTime = shiftedStart;
            cue.endTime = shiftedEnd;
          } catch (_) {}
        }
        if (tr.mode === 'showing') {
          tr.mode = 'hidden';
          tr.mode = 'showing';
        }
      }
    }

    function getActiveSubtitleStyle() {
      const base = (typeof DEFAULT_SUBTITLE_STYLE !== 'undefined')
        ? DEFAULT_SUBTITLE_STYLE
        : { size: 'md', color: 'white', bgOpacity: 'dark', outline: 'soft', bottomOffset: 0 };
      const stored = (typeof userExtras !== 'undefined' && userExtras && userExtras.subtitleStyle && typeof userExtras.subtitleStyle === 'object')
        ? userExtras.subtitleStyle
        : {};
      const size = ['sm', 'md', 'lg', 'xl'].includes(stored.size) ? stored.size : (['sm', 'md', 'lg', 'xl'].includes(currentSubScale) ? currentSubScale : base.size);
      const color = ['white', 'cream', 'amber'].includes(stored.color) ? stored.color : base.color;
      const bgOpacity = ['none', 'soft', 'dark'].includes(stored.bgOpacity) ? stored.bgOpacity : base.bgOpacity;
      const outline = ['none', 'soft', 'strong'].includes(stored.outline) ? stored.outline : base.outline;
      const rawPos = parseInt(stored.bottomOffset, 10);
      const bottomOffset = Number.isFinite(rawPos) ? Math.max(0, Math.min(2, rawPos)) : 0;
      return { size, color, bgOpacity, outline, bottomOffset };
    }

    function updateSubtitleStyle(patch) {
      if (!patch || typeof patch !== 'object') return;
      const next = Object.assign({}, getActiveSubtitleStyle(), patch);
      if (!['sm', 'md', 'lg', 'xl'].includes(next.size)) next.size = 'md';
      if (!['white', 'cream', 'amber'].includes(next.color)) next.color = 'white';
      if (!['none', 'soft', 'dark'].includes(next.bgOpacity)) next.bgOpacity = 'dark';
      if (!['none', 'soft', 'strong'].includes(next.outline)) next.outline = 'soft';
      const posNum = parseInt(next.bottomOffset, 10);
      next.bottomOffset = Number.isFinite(posNum) ? Math.max(0, Math.min(2, posNum)) : 0;

      currentSubScale = next.size;
      if (userSettings && userSettings.player) {
        userSettings.player.subScale = next.size;
        saveUserSettings();
      }
      try { localStorage.setItem('ash_sub_scale', next.size); } catch (e) {}
      if (userExtras && typeof userExtras === 'object') {
        userExtras.subtitleStyle = next;
        if (typeof saveUserExtras === 'function') saveUserExtras();
      }
      applySubtitleStyle();
      renderSubtitlePopover();
      if (typeof renderPlayerSettingsUI === 'function') renderPlayerSettingsUI();
    }

    function resetSubtitleStyle() {
      const base = (typeof DEFAULT_SUBTITLE_STYLE !== 'undefined')
        ? { ...DEFAULT_SUBTITLE_STYLE }
        : { size: 'md', color: 'white', bgOpacity: 'dark', outline: 'soft', bottomOffset: 0 };
      updateSubtitleStyle(base);
    }

    function setSubtitleScale(scaleKey) {
      if (!['sm', 'md', 'lg', 'xl'].includes(scaleKey)) scaleKey = 'md';
      updateSubtitleStyle({ size: scaleKey });
    }

    function applySubtitleCuePositionToTracks() {
      if (!video || !video.textTracks) return;
      const st = getActiveSubtitleStyle();
      const targetLine = st.bottomOffset === 2 ? -5 : (st.bottomOffset === 1 ? -3 : null);
      const tracks = video.textTracks;
      for (let i = 0; i < tracks.length; i++) {
        const tr = tracks[i];
        const cues = tr.cues;
        if (!cues || cues.length === 0) continue;
        const cueList = Array.from(cues);
        for (let j = 0; j < cueList.length; j++) {
          const cue = cueList[j];
          if (cue._ashOrigLine === undefined) cue._ashOrigLine = cue.line;
          try {
            cue.line = (targetLine === null) ? (cue._ashOrigLine !== undefined ? cue._ashOrigLine : 'auto') : targetLine;
          } catch (_) {}
        }
        if (tr.mode === 'showing') {
          tr.mode = 'hidden';
          tr.mode = 'showing';
        }
      }
    }

    function renderSubtitleStyleSettingsUI() {
      const st = getActiveSubtitleStyle();
      const colorMap = { white: '#ffffff', cream: '#fef3c7', amber: '#fde047' };
      const bgMap = { none: 'transparent', soft: 'rgba(9, 9, 11, 0.45)', dark: 'rgba(9, 9, 11, 0.84)' };
      const outlineMap = {
        none: 'none',
        soft: '0 1px 4px rgba(0, 0, 0, 0.9), 0 0 2px rgba(0, 0, 0, 0.85)',
        strong: '-1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000, 1px 1px 0 #000, 0 2px 6px rgba(0, 0, 0, 0.95)'
      };
      const prevSizeMap = { sm: '0.82rem', md: '0.96rem', lg: '1.14rem', xl: '1.3rem' };
      const padBottomMap = { 0: '0.75rem', 1: '1.65rem', 2: '2.55rem' };

      const prevText = document.getElementById('subStylePreviewText');
      const prevStage = document.getElementById('subStylePreviewStage');
      if (prevText) {
        prevText.style.fontSize = prevSizeMap[st.size] || prevSizeMap.md;
        prevText.style.color = colorMap[st.color] || colorMap.white;
        prevText.style.backgroundColor = bgMap[st.bgOpacity] || bgMap.dark;
        prevText.style.textShadow = outlineMap[st.outline] || outlineMap.soft;
      }
      if (prevStage) {
        prevStage.style.paddingBottom = padBottomMap[st.bottomOffset] || padBottomMap[0];
      }

      document.querySelectorAll('.sub-color-btn').forEach(btn => {
        const act = btn.getAttribute('data-sub-color') === st.color;
        btn.classList.toggle('border-accent', act);
        btn.classList.toggle('bg-accent-subtle', act);
      });
      document.querySelectorAll('.sub-bg-btn').forEach(btn => {
        const act = btn.getAttribute('data-sub-bg') === st.bgOpacity;
        btn.classList.toggle('border-accent', act);
        btn.classList.toggle('bg-accent-subtle', act);
        btn.classList.toggle('text-accent', act);
      });
      document.querySelectorAll('.sub-outline-btn').forEach(btn => {
        const act = btn.getAttribute('data-sub-outline') === st.outline;
        btn.classList.toggle('border-accent', act);
        btn.classList.toggle('bg-accent-subtle', act);
        btn.classList.toggle('text-accent', act);
      });
      document.querySelectorAll('.sub-pos-btn').forEach(btn => {
        const act = Number(btn.getAttribute('data-sub-pos')) === st.bottomOffset;
        btn.classList.toggle('border-accent', act);
        btn.classList.toggle('bg-accent-subtle', act);
        btn.classList.toggle('text-accent', act);
      });
      document.querySelectorAll('.sub-scope-btn').forEach(btn => {
        const act = btn.getAttribute('data-sub-scope') === currentSubOffsetScope;
        btn.classList.toggle('border-accent', act);
        btn.classList.toggle('bg-accent-subtle', act);
        btn.classList.toggle('text-accent', act);
        btn.classList.toggle('font-semibold', act);
      });
    }

    function applySubtitleStyle() {
      const styleEl = document.getElementById('ashSubStyle');
      const st = getActiveSubtitleStyle();
      currentSubScale = st.size;
      if (styleEl) {
        const sizeMap = { sm: '0.88rem', md: '1.08rem', lg: '1.35rem', xl: '1.6rem' };
        const colorMap = { white: '#ffffff', cream: '#fef3c7', amber: '#fde047' };
        const bgMap = { none: 'transparent', soft: 'rgba(9, 9, 11, 0.45)', dark: 'rgba(9, 9, 11, 0.84)' };
        const outlineMap = {
          none: 'none',
          soft: '0 1px 4px rgba(0, 0, 0, 0.9), 0 0 2px rgba(0, 0, 0, 0.85)',
          strong: '-1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000, 1px 1px 0 #000, 0 2px 6px rgba(0, 0, 0, 0.95)'
        };
        styleEl.textContent = `#playerContainer video::cue { font-size: ${sizeMap[st.size] || sizeMap.md} !important; line-height: 1.35 !important; color: ${colorMap[st.color] || colorMap.white} !important; background-color: ${bgMap[st.bgOpacity] || bgMap.dark} !important; text-shadow: ${outlineMap[st.outline] || outlineMap.soft} !important; }`;
      }
      applySubtitleCuePositionToTracks();
      renderSubtitleStyleSettingsUI();
    }

    function applySubtitleScale() {
      applySubtitleStyle();
    }

    function getEpisodeDownloadUrl(ep) {
      if (!ep) return '';
      if (ep.streamUrl) {
        const safeBase = sanitizeHttpOrLocalUrl(ep.streamUrl, '');
        if (!safeBase) return '';
        return sanitizeHttpOrLocalUrl(safeBase + (safeBase.includes('?') ? '&' : '?') + 'download=1', '');
      }
      if (ep.relPath) {
        return sanitizeHttpOrLocalUrl('/api/stream?file=' + encodeURIComponent(ep.relPath) + '&download=1', '');
      }
      return sanitizeHttpOrLocalUrl('/api/stream?id=' + encodeURIComponent(ep.id) + '&download=1', '');
    }

    function getCanonicalEpisodeFilename(anime, ep) {
      const sPad = String(ep?.seasonNumber || 1).padStart(2, '0');
      const ePad = String(ep?.episodeNumber || 1).padStart(2, '0');
      const rawName = String(ep?.filename || '');
      const extMatch = rawName.match(/\.(mp4|mkv|webm|mov)$/i);
      const ext = extMatch ? ('.' + extMatch[1].toLowerCase()) : '.mp4';
      const title = String(anime?.title || ep?.animeTitle || '').replace(/[\\/:*?"<>|]/g, '').trim();
      if (title) {
        return `${title} - S${sPad}E${ePad}${ext}`;
      }
      return rawName || `bolum_S${sPad}E${ePad}${ext}`;
    }

    function downloadCurrentEpisodeFile() {
      if (!currentEpisode || currentEpisode.purged || currentAnime?.filesPurged) {
        showFloatingToast(t('player.archived_no_file_toast'));
        return;
      }
      const url = sanitizeHttpOrLocalUrl(getEpisodeDownloadUrl(currentEpisode), '');
      if (!url) return;
      const a = document.createElement('a');
      a.href = url;
      a.download = getCanonicalEpisodeFilename(currentAnime, currentEpisode);
      document.body.appendChild(a);
      a.click();
      a.remove();
    }

    function triggerLocalEpisodeFilePicker() {
      const input = document.getElementById('localEpisodeFileInput');
      if (!input) return;
      input.value = '';
      input.click();
    }

    async function playSelectedLocalEpisodeFile(input) {
      const files = Array.from((input && input.files) || []);
      const firstFile = files[0];
      if (!firstFile || !video) return;
      _revokeLocalVideoObjectUrl();
      activeLocalVideoObjectUrl = URL.createObjectURL(firstFile);
      hasResumedEpisode = false;
      pendingResumeTime = null;
      targetResumeTimestamp = null;
      video.querySelectorAll('track').forEach(tr => tr.remove());
      if (typeof renderSubtitlePopover === 'function') renderSubtitlePopover();
      video.src = activeLocalVideoObjectUrl;
      video.load();
      video.play().catch(() => {});
      showPlayerToast(t('player.playing_local_file', { name: firstFile.name }), 'folderOpen');

      try {
        const res = await importLocalVideoFilesToVault(files, {
          preferCurrentEpisodeOnSingle: true,
          silentToast: true
        });
        if (res.importedCount > 0) {
          const vaultBadgeEl = document.getElementById('offlineVaultPlaybackBadge');
          if (vaultBadgeEl) vaultBadgeEl.classList.remove('hidden');
          const msg = res.importedCount > 1
            ? t('player.local_saved_multi', { count: res.importedCount })
            : t('player.local_saved_single', { name: firstFile.name });
          showFloatingToast(msg, 3000, 'zap');
        }
      } catch (e) {
        console.warn('Could not auto-save local file to vault:', e);
      }
    }

    function updateMediaSessionMetadata() {
      if (!('mediaSession' in navigator) || typeof MediaMetadata !== 'function' || !currentAnime || !currentEpisode) return;
      const videoIsPlaying = Boolean(video && !video.paused && !video.ended);
      if (typeof isVaultTransferActive !== 'undefined' && isVaultTransferActive && !videoIsPlaying) return;
      try {
        const epTitle = formatEpisodeDisplayTitle(currentEpisode);
        let artUrl = currentAnime.coverImage || '/api/pwa-icon.svg';
        if (artUrl.startsWith('/')) {
          artUrl = window.location.origin + artUrl;
        }
        navigator.mediaSession.metadata = new MediaMetadata({
          title: epTitle,
          artist: currentAnime.title || 'Alcheire',
          album: t('player.media_session_album', { season: currentEpisode.seasonNumber || 1 }),
          artwork: [{ src: artUrl, sizes: '512x512' }]
        });
      } catch (e) {}
    }

    function updateMediaSessionPlaybackState(explicitState) {
      if (!('mediaSession' in navigator) || !video) return;
      const videoIsPlaying = Boolean(!video.paused && !video.ended);
      if (typeof isVaultTransferActive !== 'undefined' && isVaultTransferActive && !videoIsPlaying && explicitState !== 'playing') return;
      try {
        if (explicitState) {
          navigator.mediaSession.playbackState = explicitState;
        } else {
          navigator.mediaSession.playbackState = video.paused ? 'paused' : 'playing';
        }
        if (typeof navigator.mediaSession.setPositionState === 'function' && video.duration > 0 && Number.isFinite(video.duration)) {
          navigator.mediaSession.setPositionState({
            duration: video.duration,
            playbackRate: video.playbackRate || 1.0,
            position: Math.min(video.duration, Math.max(0, video.currentTime || 0))
          });
        }
      } catch (e) {}
    }

    function initMediaSessionHandlers() {
      if (!('mediaSession' in navigator)) return;
      const safeSetHandler = (action, fn) => {
        try { navigator.mediaSession.setActionHandler(action, fn); } catch (e) {}
      };
      const isLocked = () => (typeof isPlayerScreenLocked !== 'undefined' && isPlayerScreenLocked);
      safeSetHandler('play', () => { if (isLocked()) return; if (video) video.play().catch(() => {}); });
      safeSetHandler('pause', () => { if (isLocked()) return; if (video) video.pause(); });
      safeSetHandler('previoustrack', () => { if (isLocked()) return; playAdjacentEpisode(-1); });
      safeSetHandler('nexttrack', () => { if (isLocked()) return; playAdjacentEpisode(1); });
      safeSetHandler('seekbackward', (details) => { if (isLocked()) return; skipTime(-(details?.seekOffset || userSettings.player.skipStepSeconds || 10)); });
      safeSetHandler('seekforward', (details) => { if (isLocked()) return; skipTime(details?.seekOffset || userSettings.player.skipStepSeconds || 10); });
      safeSetHandler('seekto', (details) => {
        if (isLocked()) return;
        if (video && details && typeof details.seekTime === 'number' && video.duration > 0) {
          const preSeekSec = video.currentTime || 0;
          const target = Math.min(video.duration, Math.max(0, details.seekTime));
          if (typeof captureSeekProtectionBeforeJump === 'function') {
            captureSeekProtectionBeforeJump(preSeekSec, target);
          }
          video.currentTime = target;
        }
      });
    }

    function _getSkippedMissingNumbers(fromEp, toEp) {
      if (!fromEp || !toEp) return [];
      const sFrom = Number(fromEp.seasonNumber || 1);
      const sTo = Number(toEp.seasonNumber || 1);
      if (sFrom !== sTo) return [];
      const a = Number(fromEp.episodeNumber || 0);
      const b = Number(toEp.episodeNumber || 0);
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      if (hi - lo <= 1) return [];
      const skipped = [];
      for (let n = lo + 1; n < hi; n++) skipped.push(n);
      return skipped;
    }

    function _notifySkippedMissingIfAny(fromEp, toEp) {
      const skipped = _getSkippedMissingNumbers(fromEp, toEp);
      if (skipped.length === 0) return false;
      const listTxt = skipped.length <= 3 ? skipped.join(', ') : `${skipped[0]}-${skipped[skipped.length - 1]}`;
      const msg = t('player.skipped_missing_toast', { missing: listTxt, ep: toEp.episodeNumber });
      if (typeof showFloatingToast === 'function') {
        showFloatingToast(msg, 3000, 'alert');
      } else {
        showPlayerToast(msg, 'skipNext');
      }
      return true;
    }

    function playAdjacentEpisode(direction) {
      if (typeof isPlayerScreenLocked !== 'undefined' && isPlayerScreenLocked) return;
      if (!currentEpisode || !currentEpisodeList || currentEpisodeList.length === 0) return;
      flushWatchProgressImmediate();
      const idx = currentEpisodeList.findIndex(ep => ep.id === currentEpisode.id);
      if (idx === -1) return;
      let targetIdx = idx + direction;
      while (targetIdx >= 0 && targetIdx < currentEpisodeList.length && currentEpisodeList[targetIdx]?.isMissingPlaceholder) {
        targetIdx += direction;
      }
      if (targetIdx < 0) {
        showPlayerToast(t('player.first_ep_toast', { ep: currentEpisode.episodeNumber }), 'skipPrev');
        return;
      }
      if (targetIdx >= currentEpisodeList.length) {
        showPlayerToast(t('player.last_ep_toast', { ep: currentEpisode.episodeNumber }), 'skipNext');
        return;
      }
      const prevEp = currentEpisode;
      const targetEp = currentEpisodeList[targetIdx];
      loadEpisodeInPlayer(targetEp, true);
      if (!_notifySkippedMissingIfAny(prevEp, targetEp)) {
        showPlayerToast(t(direction > 0 ? 'player.next_ep_toast' : 'player.prev_ep_toast', { ep: targetEp.episodeNumber }), 'skipNext');
      }
    }

    let isScrubDragging = false;
    let _scrubDragStartSec = null;

    function handleSeek(e, dragOriginSec = null) {
      if (dragOriginSec === null && typeof seekGuardState !== 'undefined' && (Date.now() - seekGuardState.lastPointerSeekHandledAt) < 120) {
        return;
      }
      if (typeof shouldBlockAccidentalScrubSeek === 'function' && shouldBlockAccidentalScrubSeek(e)) {
        return;
      }
      if (!video || !video.duration || !scrubContainer) return;
      hasResumedEpisode = true;
      pendingResumeTime = null;
      targetResumeTimestamp = 0;
      const rect = scrubContainer.getBoundingClientRect();
      const pt = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]) || e;
      const clientX = Number(pt.clientX);
      const clientY = Number(pt.clientY);
      const container = document.getElementById('playerContainer');
      let pct;
      if (container && container.classList.contains('ash-force-landscape')) {
        pct = rect.height > 0 ? ((clientY - rect.top) / rect.height) : 0;
      } else if (container && container.classList.contains('ash-force-landscape-reverse')) {
        pct = rect.height > 0 ? ((rect.bottom - clientY) / rect.height) : 0;
      } else {
        pct = rect.width > 0 ? ((clientX - rect.left) / rect.width) : 0;
      }
      pct = Math.min(1, Math.max(0, Number.isFinite(pct) ? pct : 0));
      const preSeekSec = (dragOriginSec !== null && Number.isFinite(dragOriginSec)) ? dragOriginSec : (video.currentTime || 0);
      let targetSec = pct * video.duration;
      const snapEnabled = !(typeof userSettings !== 'undefined' && userSettings?.player?.scrubPreview?.snapMarkers === false);
      if ((!e || e.type !== 'pointermove') && snapEnabled && typeof _scrubPreview !== 'undefined' && _scrubPreview && Number.isFinite(_scrubPreview.snappedSec)) {
        targetSec = Math.max(0, Math.min(video.duration, Number(_scrubPreview.snappedSec)));
      }
      if (typeof captureSeekProtectionBeforeJump === 'function') {
        captureSeekProtectionBeforeJump(preSeekSec, targetSec);
      }
      video.currentTime = targetSec;
      updateProgressBar();
      updateTimeDisplay();
    }

    (function bindScrubPointerDrag() {
      const hitArea = document.getElementById('scrubHitArea');
      if (!hitArea) return;
      hitArea.addEventListener('pointerdown', (e) => {
        if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
        if (typeof shouldBlockAccidentalScrubSeek === 'function' && shouldBlockAccidentalScrubSeek(e)) {
          return;
        }
        isScrubDragging = true;
        _scrubDragStartSec = (video && Number.isFinite(video.currentTime)) ? video.currentTime : 0;
        try { hitArea.setPointerCapture(e.pointerId); } catch (_) {}
        handleSeek(e, _scrubDragStartSec);
      });
      hitArea.addEventListener('pointermove', (e) => {
        if (!isScrubDragging) return;
        if (typeof isPlayerScreenLocked !== 'undefined' && isPlayerScreenLocked) {
          isScrubDragging = false;
          _scrubDragStartSec = null;
          if (typeof showScreenLockUnlockPill === 'function') showScreenLockUnlockPill();
          return;
        }
        handleSeek(e, _scrubDragStartSec);
      });
      const stopDrag = (e) => {
        if (!isScrubDragging) return;
        isScrubDragging = false;
        _scrubDragStartSec = null;
        if (typeof seekGuardState !== 'undefined') {
          seekGuardState.lastPointerSeekHandledAt = Date.now();
        }
        try { hitArea.releasePointerCapture(e.pointerId); } catch (_) {}
      };
      hitArea.addEventListener('pointerup', stopDrag);
      hitArea.addEventListener('pointercancel', stopDrag);
    })();

    function updateProgressBar() {
      if (!video || !video.duration) return;
      let cur = video.currentTime || 0;
      const dur = video.duration || (currentEpisode && currentEpisode.duration) || 0;
      if (!dur) return;
      if (targetResumeTimestamp >= 10.0 && cur < 5.0 && (Date.now() - resumeInitiatedTime < 2500)) {
        cur = targetResumeTimestamp;
      }
      const pct = (cur / dur) * 100;
      progressBar.style.width = pct + '%';
    }

    function updateBufferBar() {
      if (!video || !video.duration || !video.buffered.length) return;
      try {
        const bufferedEnd = video.buffered.end(video.buffered.length - 1);
        const pct = (bufferedEnd / video.duration) * 100;
        bufferBar.style.width = pct + '%';
      } catch (e) {}
    }

    function updateTimeDisplay() {
      if (!video) return;
      let cur = video.currentTime || 0;
      if (targetResumeTimestamp >= 10.0 && cur < 5.0 && (Date.now() - resumeInitiatedTime < 2500)) {
        cur = targetResumeTimestamp;
      }
      const curStr = formatTime(cur);
      const durStr = formatTime(video.duration || (currentEpisode && currentEpisode.duration) || 0);
      timeDisplay.textContent = curStr + ' / ' + durStr;
      const noteTimeEl = document.getElementById('episodeNoteTimePreview');
      if (noteTimeEl) setElementIconText(noteTimeEl, 'clock', curStr, 'w-3 h-3');
    }

    let currentOrientationMode = 'portrait-primary';

    function isMobileTouchViewport() {
      return window.innerWidth <= 900 || ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
    }

    function clearForcedCssRotation() {
      const container = document.getElementById('playerContainer');
      if (container) {
        container.classList.remove('ash-force-landscape', 'ash-force-landscape-reverse');
      }
      if (typeof syncPlayerOverlaySafeArea === 'function') {
        requestAnimationFrame(syncPlayerOverlaySafeArea);
      }
    }

    function resetPlayerOrientation(unlockNative = true) {
      clearForcedCssRotation();
      currentOrientationMode = 'portrait-primary';
      if (unlockNative && screen.orientation && typeof screen.orientation.unlock === 'function') {
        try { screen.orientation.unlock(); } catch (e) {}
      }
      if (typeof syncPlayerOverlaySafeArea === 'function') {
        setTimeout(syncPlayerOverlaySafeArea, 80);
      }
    }

    async function applyPlayerOrientation(mode, showToast = true) {
      const container = document.getElementById('playerContainer');
      clearForcedCssRotation();
      currentOrientationMode = mode;

      if (mode === 'portrait-primary') {
        if (screen.orientation && typeof screen.orientation.lock === 'function') {
          try {
            await screen.orientation.lock('portrait-primary');
            if (showToast) showPlayerToast(t('player.orient_portrait'), 'phone');
            if (typeof syncPlayerOverlaySafeArea === 'function') setTimeout(syncPlayerOverlaySafeArea, 80);
            return;
          } catch (e) {}
        }
        resetPlayerOrientation(true);
        if (showToast) showPlayerToast(t('player.orient_portrait'), 'phone');
        return;
      }

      const cssClass = (mode === 'landscape-secondary') ? 'ash-force-landscape-reverse' : 'ash-force-landscape';
      const toastLabel = t(mode === 'landscape-secondary' ? 'player.orient_land_rev' : 'player.orient_land');

      if (screen.orientation && typeof screen.orientation.lock === 'function') {
        try {
          await screen.orientation.lock(mode);
          if (showToast) showPlayerToast(toastLabel);
          if (typeof syncPlayerOverlaySafeArea === 'function') setTimeout(syncPlayerOverlaySafeArea, 80);
          return;
        } catch (err) {
          // Hardware lock blocked/unsupported on this browser; apply CSS rotation fallback
        }
      }

      if (container) {
        container.classList.add(cssClass);
      }
      if (typeof syncPlayerOverlaySafeArea === 'function') {
        requestAnimationFrame(syncPlayerOverlaySafeArea);
        setTimeout(syncPlayerOverlaySafeArea, 80);
      }
      if (showToast) showPlayerToast(toastLabel);
    }

    function _getFullscreenElement() {
      return document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || document.msFullscreenElement || null;
    }

    async function cyclePlayerOrientation() {
      const container = document.getElementById('playerContainer');
      if (!container) return;
      const inCssRotate = container.classList.contains('ash-force-landscape') ||
        container.classList.contains('ash-force-landscape-reverse') ||
        container.classList.contains('ash-css-fullscreen');
      const isActiveView = Boolean(_getFullscreenElement()) || inCssRotate;

      if (!isActiveView) {
        if (typeof container.requestFullscreen === 'function') {
          try {
            await container.requestFullscreen();
          } catch (e) {}
        } else if (typeof container.webkitRequestFullscreen === 'function') {
          try {
            await Promise.resolve(container.webkitRequestFullscreen());
          } catch (e) {}
        }
        await applyPlayerOrientation('landscape-primary', true);
        return;
      }

      if (currentOrientationMode === 'landscape-primary') {
        await applyPlayerOrientation('landscape-secondary', true);
      } else if (currentOrientationMode === 'landscape-secondary') {
        await applyPlayerOrientation('portrait-primary', true);
      } else {
        await applyPlayerOrientation('landscape-primary', true);
      }
    }

    function toggleFullscreen() {
      const container = document.getElementById('playerContainer');
      if (!container) return;
      const fsEl = _getFullscreenElement();
      const inCssRotate = container.classList.contains('ash-force-landscape') ||
        container.classList.contains('ash-force-landscape-reverse') ||
        container.classList.contains('ash-css-fullscreen');
      const isIosVideoFs = Boolean(video && video.webkitDisplayingFullscreen);

      if (!fsEl && !inCssRotate && !isIosVideoFs) {
        const reqFs = typeof container.requestFullscreen === 'function'
          ? () => container.requestFullscreen()
          : (typeof container.webkitRequestFullscreen === 'function'
              ? () => Promise.resolve(container.webkitRequestFullscreen())
              : null);
        if (reqFs) {
          Promise.resolve(reqFs()).then(() => {
            if (isMobileTouchViewport()) {
              applyPlayerOrientation('landscape-primary', false);
            }
          }).catch(() => {
            if (video && typeof video.webkitEnterFullscreen === 'function') {
              try { video.webkitEnterFullscreen(); return; } catch (_) {}
            }
            container.classList.add('ash-css-fullscreen');
            if (isMobileTouchViewport()) {
              applyPlayerOrientation('landscape-primary', true);
            }
          });
        } else if (video && typeof video.webkitEnterFullscreen === 'function') {
          try {
            video.webkitEnterFullscreen();
          } catch (_) {
            container.classList.add('ash-css-fullscreen');
            if (isMobileTouchViewport()) {
              applyPlayerOrientation('landscape-primary', true);
            }
          }
        } else {
          container.classList.add('ash-css-fullscreen');
          if (isMobileTouchViewport()) {
            applyPlayerOrientation('landscape-primary', true);
          }
        }
      } else {
        container.classList.remove('ash-css-fullscreen');
        resetPlayerOrientation(true);
        if (fsEl) {
          const exitFs = typeof document.exitFullscreen === 'function'
            ? () => document.exitFullscreen()
            : (typeof document.webkitExitFullscreen === 'function'
                ? () => Promise.resolve(document.webkitExitFullscreen())
                : null);
          if (exitFs) {
            Promise.resolve(exitFs()).catch(() => {});
          }
        } else if (isIosVideoFs && video && typeof video.webkitExitFullscreen === 'function') {
          try { video.webkitExitFullscreen(); } catch (_) {}
        }
      }
    }

    const _onFullscreenChange = () => {
      if (!_getFullscreenElement()) {
        const container = document.getElementById('playerContainer');
        if (container) container.classList.remove('ash-css-fullscreen');
        resetPlayerOrientation(true);
      }
      if (typeof syncAlcheireAiDrawerHandleVisibility === 'function') {
        syncAlcheireAiDrawerHandleVisibility();
      }
    };
    document.addEventListener('fullscreenchange', _onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', _onFullscreenChange);

    function applyTheaterModeLayout(isTheater) {
      const mainGrid = document.getElementById('watchMainGrid');
      const col = document.getElementById('playerColumn');
      const playlistCol = document.getElementById('playlistColumn');
      const epList = document.getElementById('episodeListContainer');
      if (mainGrid && mainGrid.classList) {
        mainGrid.classList.toggle('ash-theater-mode', Boolean(isTheater));
      }
      if (col) {
        col.className = isTheater
          ? 'lg:col-span-12 space-y-4 min-w-0'
          : 'lg:col-span-8 space-y-4 min-w-0';
      }
      if (playlistCol) {
        playlistCol.className = isTheater
          ? 'lg:col-span-12 space-y-3 min-w-0'
          : 'lg:col-span-4 lg:sticky lg:top-20 lg:self-start space-y-3 min-w-0';
      }
      if (epList) {
        epList.className = isTheater
          ? 'ash-panel rounded-2xl p-2.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 max-h-[520px] overflow-y-auto'
          : 'ash-panel rounded-2xl p-2 space-y-1 max-h-[600px] overflow-y-auto';
      }
      const theaterBtn = document.getElementById('theaterBtn');
      if (theaterBtn) {
        theaterBtn.setAttribute('aria-pressed', isTheater ? 'true' : 'false');
        theaterBtn.classList.toggle('text-accent', Boolean(isTheater));
        theaterBtn.classList.toggle('bg-zinc-800/80', Boolean(isTheater));
      }
    }

    function toggleWatchMoreActionsMenu(event) {
      if (event) event.stopPropagation();
      const menu = document.getElementById('watchMoreActionsMenu');
      const btn = document.getElementById('watchMoreActionsBtn');
      if (!menu) return;
      const willOpen = menu.classList.contains('hidden');
      menu.classList.toggle('hidden', !willOpen);
      if (btn) btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    }

    function closeWatchMoreActionsMenu() {
      const menu = document.getElementById('watchMoreActionsMenu');
      const btn = document.getElementById('watchMoreActionsBtn');
      if (menu) menu.classList.add('hidden');
      if (btn) btn.setAttribute('aria-expanded', 'false');
    }

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('click', () => closeWatchMoreActionsMenu());
      document.addEventListener('keydown', (e) => {
        if (e && e.key === 'Escape') closeWatchMoreActionsMenu();
      });
    }

    function toggleTheaterMode() {
      userSettings.player.theaterMode = !userSettings.player.theaterMode;
      applyTheaterModeLayout(userSettings.player.theaterMode);
      saveUserSettings();
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          if (typeof syncPlayerOverlaySafeArea === 'function') syncPlayerOverlaySafeArea();
          if (typeof syncPlayerControlBarLayout === 'function') syncPlayerControlBarLayout();
        });
      }
    }

    /* Interactive Watched State Toggles */
    function toggleEpisodeWatchedState(epId, event) {
      if (event) event.stopPropagation();
      if (!currentAnime) return;
      if (typeof isEpisodeBelongingToAnime === 'function' && !isEpisodeBelongingToAnime(currentAnime.id, epId)) {
        console.warn('[Alcheire] Blocked cross-anime episode toggle:', currentAnime.id, epId);
        return;
      }

      if (!watchHistory.animes) watchHistory.animes = {};
      if (!watchHistory.animes[currentAnime.id]) {
        watchHistory.animes[currentAnime.id] = {
          animeId: currentAnime.id,
          title: currentAnime.title,
          lastEpisodeId: epId,
          lastWatchedAt: Date.now(),
          episodes: {}
        };
      }

      if (!watchHistory.animes[currentAnime.id].episodes) {
        watchHistory.animes[currentAnime.id].episodes = {};
      }
      const listEp = currentEpisodeList ? currentEpisodeList.find(e => e.id === epId) : null;
      const epStore = watchHistory.animes[currentAnime.id].episodes[epId] || {
        episodeNumber: (listEp && listEp.episodeNumber) || parseInt(epId.replace(/\D/g, '').slice(-2), 10) || 1,
        currentTime: 0,
        duration: (listEp && listEp.duration) || 1420.0,
        watchedPercent: 0,
        completed: false
      };

      // Flip completed state
      epStore.completed = !epStore.completed;
      if (epStore.completed) {
        epStore.currentTime = epStore.duration || 1420.0;
        epStore.watchedPercent = 100.0;
      } else {
        epStore.currentTime = 0;
        epStore.watchedPercent = 0;
      }
      epStore.lastUpdated = Date.now();

      watchHistory.animes[currentAnime.id].lastEpisodeId = epId;
      watchHistory.animes[currentAnime.id].lastWatchedAt = Date.now();
      watchHistory.animes[currentAnime.id].episodes[epId] = epStore;
      watchHistory.lastWatched = {
        animeId: currentAnime.id,
        episodeId: epId,
        timestamp: Date.now()
      };
      watchHistory.lastUpdated = Date.now();
      saveWatchHistory();
      renderEpisodePlaylist();
      updateWatchedToggleBtn();
      updateSeriesToggleBtn();
      renderCatalog();
      updateContinueWatchingHero();
      if (epStore.completed) {
        if (typeof recordWatchActivity === 'function') recordWatchActivity(1, epStore.duration || 1420);
        maybeSyncEpisodeToAniList(currentAnime, epStore.episodeNumber);
      }
    }

    function toggleCurrentEpisodeWatched() {
      if (!currentEpisode) return;
      toggleEpisodeWatchedState(currentEpisode.id, null);
    }

    function updateWatchedToggleBtn() {
      if (!currentAnime || !currentEpisode) return;
      const isCompleted = watchHistory?.animes?.[currentAnime.id]?.episodes?.[currentEpisode.id]?.completed === true;
      const textEl = document.getElementById('toggleWatchedText');
      const iconEl = document.getElementById('toggleWatchedIcon');
      const btn = document.getElementById('toggleWatchedBtn');

      if (isCompleted) {
        textEl.textContent = t('player.watched_undo');
        iconEl.textContent = '✔';
        btn.className = 'min-h-[36px] px-3.5 py-1.5 rounded-lg border text-accent bg-accent-subtle border-accent-subtle text-xs font-semibold flex items-center gap-1.5 transition whitespace-nowrap shrink-0';
      } else {
        textEl.textContent = t('player.watched_mark');
        iconEl.textContent = '○';
        btn.className = 'min-h-[36px] px-3.5 py-1.5 rounded-lg ash-btn-secondary text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0';
      }
    }

    /* 1-Click Bulk Series Completed Toggle */
    function toggleAllEpisodesWatched() {
      if (!currentAnime) return;
      const safeCurrentEpId = (
        currentEpisode &&
        (typeof isEpisodeBelongingToAnime !== 'function' || isEpisodeBelongingToAnime(currentAnime.id, currentEpisode.id, currentEpisode))
      ) ? currentEpisode.id : null;

      if (!watchHistory.animes) watchHistory.animes = {};
      if (!watchHistory.animes[currentAnime.id]) {
        watchHistory.animes[currentAnime.id] = {
          animeId: currentAnime.id,
          title: currentAnime.title,
          lastEpisodeId: safeCurrentEpId,
          lastWatchedAt: Date.now(),
          episodes: {}
        };
      }
      if (!watchHistory.animes[currentAnime.id].episodes) {
        watchHistory.animes[currentAnime.id].episodes = {};
      }

      const animeStore = watchHistory.animes[currentAnime.id];

      // Resolve episode inventory (verify episode list belongs to currentAnime before bulk marking)
      let episodes = (Array.isArray(currentEpisodeList) && currentEpisodeList.length > 0 && currentEpisodeList[0].animeId === currentAnime.id)
        ? currentEpisodeList
        : (Array.isArray(currentAnime.episodes) && currentAnime.episodes.length > 0 ? currentAnime.episodes : []);
      if (!episodes || episodes.length === 0) {
        episodes = [];
        const total = currentAnime.totalEpisodes || 24;
        for (let i = 1; i <= total; i++) {
          const pad = i < 10 ? '0' + i : '' + i;
          const eId = currentAnime.id + '-s01e' + pad;
          episodes.push({
            id: eId,
            animeId: currentAnime.id,
            episodeNumber: i,
            seasonNumber: 1,
            title: t('player.ep_title_num', { ep: i }),
            duration: 1420
          });
        }
        currentEpisodeList = episodes;
      }

      const totalCount = episodes.length;
      const completedCount = episodes.filter(ep => animeStore.episodes[ep.id]?.completed === true).length;
      const isAllCompleted = totalCount > 0 && completedCount === totalCount;
      const targetCompleted = !isAllCompleted;
      const now = Date.now();

      episodes.forEach(ep => {
        if (typeof isEpisodeBelongingToAnime === 'function' && !isEpisodeBelongingToAnime(currentAnime.id, ep.id, ep)) return;
        const dur = ep.duration || 1420.0;
        animeStore.episodes[ep.id] = {
          episodeNumber: ep.episodeNumber,
          currentTime: targetCompleted ? dur : 0.0,
          duration: dur,
          watchedPercent: targetCompleted ? 100.0 : 0.0,
          completed: targetCompleted,
          lastUpdated: now
        };
      });

      animeStore.lastWatchedAt = now;
      if (safeCurrentEpId) {
        animeStore.lastEpisodeId = safeCurrentEpId;
      } else if (episodes.length > 0) {
        animeStore.lastEpisodeId = episodes[0].id;
      }

      watchHistory.lastWatched = {
        animeId: currentAnime.id,
        episodeId: animeStore.lastEpisodeId,
        timestamp: now
      };
      watchHistory.lastUpdated = now;

      saveWatchHistory();
      renderEpisodePlaylist();
      updateWatchedToggleBtn();
      updateSeriesToggleBtn();
      renderCatalog();
      updateContinueWatchingHero();

      if (targetCompleted) {
        showFloatingToast(t('player.bulk_marked_toast'));
        const maxEpNum = episodes.reduce((acc, ep) => Math.max(acc, Number(ep.episodeNumber) || 1), 1);
        maybeSyncEpisodeToAniList(currentAnime, maxEpNum, 'COMPLETED');
      } else {
        showFloatingToast(t('player.bulk_unmarked_toast'));
      }
    }

    /* Synchronize UI State for Series Bulk Button, Badges & Progress Bar */
    function updateSeriesToggleBtn() {
      if (!currentAnime) return;
      const animeStore = watchHistory?.animes?.[currentAnime.id]?.episodes || {};
      const episodes = currentEpisodeList || [];
      const totalCount = episodes.length || currentAnime.totalEpisodes || 24;
      let completedCount = 0;
      if (episodes.length > 0) {
        completedCount = episodes.filter(ep => animeStore[ep.id]?.completed === true).length;
      } else {
        completedCount = Object.values(animeStore).filter(ep => ep.completed === true).length;
      }
      const isAllCompleted = totalCount > 0 && completedCount >= totalCount;
      const pct = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

      // 1. Bulk Button in Episode Drawer
      const bulkBtn = document.getElementById('toggleAllEpisodesBtn');
      const bulkText = document.getElementById('toggleAllEpisodesText');
      const bulkIcon = document.getElementById('toggleAllEpisodesIcon');
      if (bulkBtn && bulkText && bulkIcon) {
        if (isAllCompleted) {
          bulkText.textContent = t('player.bulk_unmark_btn');
          bulkIcon.textContent = '↺';
          bulkBtn.className = 'flex-1 max-w-xs py-2 px-3 rounded-lg border text-accent bg-accent-subtle border-accent-subtle hover:opacity-90 text-xs font-semibold flex items-center justify-center gap-1.5 transition';
        } else {
          bulkText.textContent = t('player.bulk_mark_btn');
          bulkIcon.textContent = '✔✔';
          bulkBtn.className = 'flex-1 max-w-xs py-2 px-3 rounded-lg ash-btn-secondary hover:text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition';
        }
      }

      // 2. Bulk Button in Episode Meta Card
      const metaBtn = document.getElementById('toggleAllEpisodesBtnMeta');
      const metaText = document.getElementById('toggleAllEpisodesMetaText');
      const metaIcon = document.getElementById('toggleAllEpisodesMetaIcon');
      if (metaBtn && metaText && metaIcon) {
        if (isAllCompleted) {
          metaText.textContent = t('player.meta_unmark_btn');
          metaIcon.textContent = '↺';
          metaBtn.className = 'w-full min-h-[34px] px-3 py-1.5 rounded-lg hover:bg-white/[0.07] text-xs font-medium text-accent flex items-center gap-2 transition text-left';
        } else {
          metaText.textContent = t('player.meta_mark_btn');
          metaIcon.textContent = '✔✔';
          metaBtn.className = 'w-full min-h-[34px] px-3 py-1.5 rounded-lg hover:bg-white/[0.07] text-xs font-medium text-zinc-200 flex items-center gap-2 transition text-left';
        }
      }

      // 3. Prominent Badges
      const watchBadge = document.getElementById('watchSeriesBadge');
      if (watchBadge) {
        if (isAllCompleted) watchBadge.classList.remove('hidden');
        else watchBadge.classList.add('hidden');
      }
      const metaBadge = document.getElementById('watchMetaSeriesBadge');
      if (metaBadge) {
        if (isAllCompleted) metaBadge.classList.remove('hidden');
        else metaBadge.classList.add('hidden');
      }

      // 4. Drawer Progress Bar
      const pBar = document.getElementById('playlistProgressBar');
      if (pBar) {
        pBar.style.width = pct + '%';
        pBar.className = 'h-full bg-accent rounded-full transition-all duration-300';
      }

      updatePurgeFilesBtn();
    }

    function updatePurgeFilesBtn() {
      const btn = document.getElementById('purgeAnimeFilesBtn');
      const icon = document.getElementById('purgeAnimeFilesIcon');
      const text = document.getElementById('purgeAnimeFilesText');
      if (!btn || !icon || !text || !currentAnime) return;

      if (!isLocalHostClient()) {
        btn.disabled = true;
        setElementIcon(icon, 'trash', 'w-3.5 h-3.5');
        text.textContent = t('player.purge_btn');
        btn.title = t('player.purge_localhost_title');
        btn.className = 'hidden px-3 py-1.5 rounded-lg ash-btn-secondary text-xs font-medium text-rose-300 hover:text-rose-200 flex items-center gap-1.5 transition';
      } else if (currentAnime.filesPurged) {
        btn.disabled = false;
        btn.title = t('purge.title_archived_remove');
        btn.classList.remove('hidden');
        setElementIcon(icon, 'trash', 'w-3.5 h-3.5');
        text.textContent = t('purge.btn_archive_remove');
        btn.className = 'px-3 py-1.5 rounded-lg ash-btn-secondary text-xs font-medium text-rose-300 hover:text-rose-200 flex items-center gap-1.5 transition';
      } else {
        btn.disabled = false;
        btn.title = '';
        setElementIcon(icon, 'trash', 'w-3.5 h-3.5');
        const stats = getAnimeWatchStats(currentAnime.id, currentAnime.totalEpisodes || (currentAnime.episodes || []).length);
        const mb = Number(currentAnime.diskSizeMb || 0);
        const sizeLabel = mb >= 1024 ? (mb / 1024).toFixed(1) + ' GB' : (mb > 0 ? Math.round(mb) + ' MB' : t('player.purge_free_space'));
        text.textContent = stats.isCompleted
          ? t('player.purge_btn_size', { size: sizeLabel })
          : (mb > 0 ? t('purge.btn_series_remove_size', { size: sizeLabel }) : t('purge.btn_series_remove'));
        btn.className = 'px-3 py-1.5 rounded-lg ash-btn-secondary text-xs font-medium text-rose-300 hover:text-rose-200 flex items-center gap-1.5 transition';
      }
    }

    function purgeCurrentAnimeFiles() {
      if (!currentAnime) return;
      purgeAnimeFiles(currentAnime.id);
    }

    let _animePurgeModalResolver = null;

    function resolveAnimePurgeModal(result) {
      const modal = document.getElementById('animePurgeModal');
      if (modal) modal.classList.add('hidden');
      const resolver = _animePurgeModalResolver;
      _animePurgeModalResolver = null;
      if (typeof resolver === 'function') resolver(result);
    }

    function openAnimePurgeModal(anime, caseType, stats, sizeHint) {
      const modal = document.getElementById('animePurgeModal');
      const primaryBtn = document.getElementById('animePurgePrimaryBtn');
      if (!modal || !primaryBtn) {
        if (typeof showFloatingToast === 'function') {
          showFloatingToast(t('purge.modal_missing_err'), 3400, 'alert');
        }
        return Promise.resolve({ confirmed: false, syncAniList: false });
      }
      return new Promise((resolve) => {
        const titleEl = document.getElementById('animePurgeModalTitle');
        const animeTitleEl = document.getElementById('animePurgeModalAnimeTitle');
        const metaEl = document.getElementById('animePurgeModalMeta');
        const descEl = document.getElementById('animePurgeModalDesc');
        const alBox = document.getElementById('animePurgeAniListBox');
        const alBadge = document.getElementById('animePurgeAniListEpBadge');
        const alConn = document.getElementById('animePurgeAniListConnected');
        const alDisc = document.getElementById('animePurgeAniListDisconnected');
        const alSelect = document.getElementById('animePurgeAniListStatus');
        const secondaryBtn = document.getElementById('animePurgeSecondaryBtn');

        const hasAniListToken = Boolean(typeof window !== 'undefined' && window.anilistTokenState && window.anilistTokenState.hasToken);
        const totalEps = Math.max(Number(stats.total || 0), Number(anime.totalEpisodes || 0), (anime.episodes || []).length, 0);
        const watchedEps = Number(stats.watchedCount || 0);

        animeTitleEl.textContent = anime.title || anime.id;
        const metaParts = [];
        if (caseType === 'archived') {
          metaParts.push(`<span class="px-2 py-0.5 rounded bg-zinc-800 text-zinc-300">${escapeHtmlStr(t('purge.meta_archived'))}</span>`);
        } else {
          metaParts.push(`<span class="px-2 py-0.5 rounded bg-zinc-800 text-zinc-300">${escapeHtmlStr(t('purge.meta_watched', { watched: watchedEps, total: totalEps }))}</span>`);
          if (sizeHint) metaParts.push(`<span class="px-2 py-0.5 rounded bg-zinc-800 text-zinc-300 font-mono">${escapeHtmlStr(sizeHint)}</span>`);
        }
        metaEl.innerHTML = metaParts.join('');

        alBox.classList.add('hidden');
        secondaryBtn.classList.add('hidden');
        secondaryBtn.onclick = null;
        primaryBtn.onclick = null;

        if (caseType === 'archived') {
          titleEl.textContent = t('purge.title_archived_remove');
          descEl.textContent = t('purge.desc_archived');
          primaryBtn.textContent = t('purge.btn_remove_archived');
          primaryBtn.onclick = () => resolveAnimePurgeModal({ confirmed: true, mode: 'remove', anilistSync: false, anilistStatus: 'PAUSED' });
        } else if (caseType === 'completed') {
          titleEl.textContent = t('purge.title_archive');
          descEl.textContent = t('purge.desc_completed', { size: sizeHint });
          primaryBtn.textContent = t('purge.btn_archive');
          primaryBtn.onclick = () => resolveAnimePurgeModal({ confirmed: true, mode: 'archive', anilistSync: false, anilistStatus: 'PAUSED' });
        } else if (caseType === 'partial') {
          titleEl.textContent = t('purge.title_partial');
          descEl.textContent = t('purge.desc_partial', { watched: watchedEps, total: totalEps });
          alBox.classList.remove('hidden');
          alBadge.textContent = t('purge.anilist_ep_badge', { ep: watchedEps });
          if (hasAniListToken) {
            alConn.classList.remove('hidden');
            alDisc.classList.add('hidden');
            if (alSelect) alSelect.value = 'PAUSED';
            primaryBtn.textContent = t('purge.btn_save_and_remove');
            primaryBtn.onclick = () => resolveAnimePurgeModal({
              confirmed: true,
              mode: 'remove',
              anilistSync: true,
              anilistStatus: (alSelect && alSelect.value) ? alSelect.value : 'PAUSED'
            });
            secondaryBtn.textContent = t('purge.btn_remove_without_anilist');
            secondaryBtn.classList.remove('hidden');
            secondaryBtn.onclick = () => resolveAnimePurgeModal({
              confirmed: true,
              mode: 'remove',
              anilistSync: false,
              anilistStatus: 'PAUSED'
            });
          } else {
            alConn.classList.add('hidden');
            alDisc.classList.remove('hidden');
            primaryBtn.textContent = t('purge.btn_remove');
            primaryBtn.onclick = () => resolveAnimePurgeModal({ confirmed: true, mode: 'remove', anilistSync: false, anilistStatus: 'PAUSED' });
          }
        } else {
          titleEl.textContent = t('purge.title_remove');
          descEl.textContent = t('purge.desc_unwatched');
          primaryBtn.textContent = t('purge.btn_remove');
          primaryBtn.onclick = () => resolveAnimePurgeModal({ confirmed: true, mode: 'remove', anilistSync: false, anilistStatus: 'PAUSED' });
        }

        _animePurgeModalResolver = resolve;
        modal.classList.remove('hidden');
      if (typeof syncLanPinSettingsUI === 'function') syncLanPinSettingsUI();
      });
    }

    async function _syncPartialAnimeToAniListBeforeRemove(anime, watchedCount, status) {
      const hasToken = Boolean(typeof window !== 'undefined' && window.anilistTokenState && window.anilistTokenState.hasToken);
      if (!hasToken || !anime || !watchedCount) return false;
      const effStatus = ['PAUSED', 'CURRENT', 'DROPPED'].includes(status) ? status : 'PAUSED';
      const statusLabels = {
        PAUSED: t('purge.anilist_status_paused'),
        CURRENT: t('purge.anilist_status_current'),
        DROPPED: t('purge.anilist_status_dropped')
      };
      const payload = {
        animeId: anime.id,
        mediaId: anime.anilistId || null,
        title: anime.originalTitle || anime.title,
        progress: watchedCount,
        status: effStatus
      };
      if (navigator.onLine === false) {
        if (typeof enqueuePendingAniList === 'function') enqueuePendingAniList(payload);
        showFloatingToast(t('purge.toast_anilist_queued', { title: anime.title, ep: watchedCount }), 3200, 'radio');
        return true;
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
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          showFloatingToast(t('purge.toast_anilist_saved', { title: anime.title, ep: watchedCount, status: statusLabels[effStatus] || effStatus }), 3500, 'refresh');
          return true;
        }
        if (res.status >= 500 && typeof enqueuePendingAniList === 'function') {
          enqueuePendingAniList(payload);
          showFloatingToast(t('purge.toast_anilist_queued', { title: anime.title, ep: watchedCount }), 3200, 'radio');
          return true;
        }
        showFloatingToast(t('purge.toast_anilist_err', { err: data.error || res.status }), 3500);
        return false;
      } catch (e) {
        if (typeof enqueuePendingAniList === 'function') enqueuePendingAniList(payload);
        showFloatingToast(t('purge.toast_anilist_queued', { title: anime.title, ep: watchedCount }), 3200, 'radio');
        return true;
      }
    }

    function _cleanupRemovedAnimeClientState(animeId) {
      if (!animeId) return;
      if (Array.isArray(libraryCatalog)) {
        const idx = libraryCatalog.findIndex(a => a && a.id === animeId);
        if (idx >= 0) libraryCatalog.splice(idx, 1);
      }
      if (watchHistory && watchHistory.animes && watchHistory.animes[animeId]) {
        delete watchHistory.animes[animeId];
      }
      if (watchHistory && watchHistory.lastWatched && watchHistory.lastWatched.animeId === animeId) {
        watchHistory.lastWatched = null;
      }
      if (watchHistory) {
        watchHistory.lastUpdated = Date.now();
        saveWatchHistory();
      }
      if (typeof userExtras === 'object' && userExtras) {
        let extrasChanged = false;
        if (Array.isArray(userExtras.favorites)) {
          const nextFav = userExtras.favorites.filter(id => id !== animeId);
          if (nextFav.length !== userExtras.favorites.length) {
            userExtras.favorites = nextFav;
            extrasChanged = true;
          }
        }
        if (userExtras.ratings && Object.prototype.hasOwnProperty.call(userExtras.ratings, animeId)) {
          delete userExtras.ratings[animeId];
          extrasChanged = true;
        }
        if (userExtras.dismissedMissing && Object.prototype.hasOwnProperty.call(userExtras.dismissedMissing, animeId)) {
          delete userExtras.dismissedMissing[animeId];
          extrasChanged = true;
        }
        if (userExtras.collections && typeof userExtras.collections === 'object') {
          Object.keys(userExtras.collections).forEach(colName => {
            const arr = userExtras.collections[colName];
            if (Array.isArray(arr) && arr.includes(animeId)) {
              userExtras.collections[colName] = arr.filter(id => id !== animeId);
              extrasChanged = true;
            }
          });
        }
        if (extrasChanged && typeof saveUserExtras === 'function') {
          saveUserExtras();
        }
      }

      const isCurrentAnime = Boolean(currentAnime && currentAnime.id === animeId);
      const wasViewing = isCurrentAnime ||
        (typeof currentSeriesDetailAnime !== 'undefined' && currentSeriesDetailAnime && currentSeriesDetailAnime.id === animeId);
      if (isCurrentAnime) {
        if (typeof cancelAutoAdvance === 'function') cancelAutoAdvance();
        if (typeof resetScrubPreview === 'function') resetScrubPreview();
        if (typeof _activePlaybackSession !== 'undefined' && _activePlaybackSession) {
          _activePlaybackSession = { animeId: null, episodeId: null, loading: false };
        }
        if (video) {
          try {
            video.pause();
            video.querySelectorAll('track').forEach(tr => tr.remove());
            video.removeAttribute('src');
            video.load();
          } catch (e) {}
        }
        _revokeLocalVideoObjectUrl();
        _revokeVaultMediaObjectUrls();
        currentAnime = null;
        currentEpisode = null;
        currentEpisodeList = [];
      } else if (!currentAnime) {
        _revokeLocalVideoObjectUrl();
        _revokeVaultMediaObjectUrls();
      }
      if (typeof currentSeriesDetailAnime !== 'undefined' && currentSeriesDetailAnime && currentSeriesDetailAnime.id === animeId) {
        currentSeriesDetailAnime = null;
      }
      if (wasViewing && typeof navigateTo === 'function') {
        navigateTo('home');
      }
      renderCatalog();
      updateContinueWatchingHero();
      checkHealthStats();
    }

    /**
     * Smart delete/purge for a series:
     * - Completed series: deletes disk media files & keeps archived in Completed Library.
     * - Unwatched series (0 completed eps): deletes folder & removes completely from library.
     * - Partially watched series: optionally syncs progress to AniList (default PAUSED), then removes completely.
     * - Already archived series: permanently removes from Completed/Archive list.
     */
    async function purgeAnimeFiles(animeId, skipConfirm = false) {
      const anime = libraryCatalog.find(a => a.id === animeId) || (currentAnime && currentAnime.id === animeId ? currentAnime : null);
      if (!anime) return false;
      if (skipConfirm && anime.filesPurged) {
        return false;
      }

      const stats = getAnimeWatchStats(anime.id, anime.totalEpisodes || (anime.episodes || []).length);
      const caseType = anime.filesPurged
        ? 'archived'
        : (stats.isCompleted ? 'completed' : (stats.watchedCount > 0 ? 'partial' : 'unwatched'));

      const mb = Number(anime.diskSizeMb || 0);
      const sizeHint = mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : (mb > 0 ? `${Math.round(mb)} MB` : t('player.purge_video_hint'));

      let choice = { confirmed: true, mode: caseType === 'completed' ? 'archive' : 'remove', anilistSync: false, anilistStatus: 'PAUSED' };
      if (!skipConfirm) {
        choice = await openAnimePurgeModal(anime, caseType, stats, sizeHint);
        if (!choice || !choice.confirmed) return false;
      }

      const mode = choice.mode || (caseType === 'completed' ? 'archive' : 'remove');

      // Release active stream handle in player before deleting files on Windows
      if (currentAnime && currentAnime.id === anime.id && video) {
        try {
          video.pause();
          video.removeAttribute('src');
          video.load();
        } catch (e) {}
      }

      if (choice.anilistSync && caseType === 'partial' && stats.watchedCount > 0) {
        await _syncPartialAnimeToAniListBeforeRemove(anime, stats.watchedCount, choice.anilistStatus);
      }

      try {
        const res = await apiFetch('/api/anime/purge-files', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ animeId: anime.id, confirm: true, mode }),
          timeoutMs: 30000
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          showFloatingToast(t('player.purge_err', { error: data.error || res.status }));
          return false;
        }

        if (mode === 'remove') {
          _cleanupRemovedAnimeClientState(anime.id);
          const freedLabel = data.freedMb >= 1024
            ? `${(data.freedMb / 1024).toFixed(2)} GB`
            : (data.freedMb > 0 ? `${data.freedMb} MB` : '');
          if (!skipConfirm) {
            showFloatingToast(
              freedLabel
                ? t('purge.toast_removed', { title: anime.title, size: freedLabel })
                : t('purge.toast_removed_no_size', { title: anime.title })
            );
          }
          return true;
        }

        // Archive mode (completed series): preserve as 100% watched & archived
        const total = data.totalEpisodes || anime.totalEpisodes || 24;
        if (!watchHistory.animes) watchHistory.animes = {};
        if (!watchHistory.animes[anime.id]) {
          watchHistory.animes[anime.id] = {
            animeId: anime.id,
            title: anime.title,
            totalEpisodes: total,
            lastEpisodeId: null,
            lastWatchedAt: Date.now(),
            episodes: {}
          };
        }
        const animeStore = watchHistory.animes[anime.id];
        animeStore.totalEpisodes = total;
        if (!animeStore.episodes) animeStore.episodes = {};
        const eps = (Array.isArray(anime.episodes) && anime.episodes.length > 0)
          ? anime.episodes
          : Array.from({ length: total }, (_, idx) => {
              const n = idx + 1;
              return { id: `${anime.id}-s01e${n < 10 ? '0' + n : '' + n}`, episodeNumber: n, duration: 1420 };
            });
        const now = Date.now();
        eps.forEach(ep => {
          const dur = ep.duration || 1420.0;
          animeStore.episodes[ep.id] = {
            episodeNumber: ep.episodeNumber,
            currentTime: dur,
            duration: dur,
            watchedPercent: 100.0,
            completed: true,
            lastUpdated: now
          };
          ep.purged = true;
          ep.streamUrl = '';
          ep.sizeBytes = 0;
        });
        animeStore.lastWatchedAt = now;
        watchHistory.lastUpdated = now;
        saveWatchHistory();

        anime.filesPurged = true;
        anime.availableEpisodes = 0;
        anime.diskSizeBytes = 0;
        anime.diskSizeMb = 0;
        anime.totalEpisodes = total;

        if (currentAnime && currentAnime.id === anime.id) {
          currentAnime = anime;
          currentEpisodeList = anime.episodes || eps;
          renderEpisodePlaylist();
          updateWatchedToggleBtn();
          updateSeriesToggleBtn();
        }
        renderCatalog();
        updateContinueWatchingHero();
        checkHealthStats();

        const freedLabel = data.freedMb >= 1024
          ? `${(data.freedMb / 1024).toFixed(2)} GB`
          : `${data.freedMb} MB`;
        if (!skipConfirm) {
          showFloatingToast(t('player.purge_ok', { title: anime.title, count: data.deletedFiles, size: freedLabel }));
        }
        return true;
      } catch (err) {
        showFloatingToast(t('player.purge_net_err'));
        return false;
      }
    }
    /* =========================================================================
     * FAZ 1: LAN MOBILE QR, MULTI-SEASON DRAWER, EARLY UP-NEXT, SCREENSHOT & NOTES
     * ========================================================================= */
    async function openMobileQrModal() {
      const modal = document.getElementById('mobileQrModal');
      if (!modal) return;
      const urlInput = document.getElementById('mobileLanUrlInput');
      const qrImg = document.getElementById('mobileQrImage');
      const loadingEl = document.getElementById('mobileQrLoadingState');
      const loadingLabel = document.getElementById('mobileQrLoadingLabel');
      const reqId = String(Date.now());
      modal.dataset.qrReqId = reqId;
      if (urlInput) {
        urlInput.value = '';
        urlInput.placeholder = t('player.qr_url_loading');
      }
      if (loadingLabel) loadingLabel.textContent = t('player.qr_preparing');
      if (loadingEl) loadingEl.classList.remove('hidden');
      if (qrImg) {
        qrImg.classList.add('hidden');
        qrImg.onload = null;
        qrImg.onerror = null;
        qrImg.removeAttribute('src');
      }
      modal.classList.remove('hidden');
      if (typeof syncLanPinSettingsUI === 'function') syncLanPinSettingsUI();

      let resolvedUrl = '';
      try {
        const res = await apiFetch('/api/network-info', { cache: 'no-store' });
        if (res.ok) {
          const info = await res.json();
          if (info && info.lanUrl) resolvedUrl = String(info.lanUrl).trim();
        }
      } catch (e) {}
      if (modal.dataset.qrReqId !== reqId) return;

      const finalUrl = resolvedUrl || window.location.origin;
      if (urlInput) urlInput.value = finalUrl;
      if (qrImg) {
        const qrSrc = '/api/network-qr.svg?url=' + encodeURIComponent(finalUrl);
        qrImg.onload = () => {
          if (modal.dataset.qrReqId !== reqId) return;
          if (loadingEl) loadingEl.classList.add('hidden');
          qrImg.classList.remove('hidden');
        };
        qrImg.onerror = () => {
          if (modal.dataset.qrReqId !== reqId) return;
          qrImg.classList.add('hidden');
          if (loadingLabel) loadingLabel.textContent = t('player.qr_load_failed');
          if (loadingEl) loadingEl.classList.remove('hidden');
        };
        qrImg.src = qrSrc;
      }
    }

    function closeMobileQrModal() {
      const modal = document.getElementById('mobileQrModal');
      if (modal) modal.classList.add('hidden');
    }

    function copyMobileLanUrl() {
      const urlInput = document.getElementById('mobileLanUrlInput');
      if (!urlInput) return;
      const val = urlInput.value;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(val).then(() => showFloatingToast(t('player.qr_copied_val', { url: val }))).catch(() => {
          urlInput.select();
          document.execCommand('copy');
          showFloatingToast(t('player.qr_copied'));
        });
      } else {
        urlInput.select();
        document.execCommand('copy');
        showFloatingToast(t('player.qr_copied'));
      }
    }

    function copyTextWithToast(text, successMsg) {
      if (!text) return;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(() => {
          showFloatingToast(successMsg || t('player.copied_val', { text }));
        }).catch(() => {
          fallbackCopyPlainText(text, successMsg);
        });
      } else {
        fallbackCopyPlainText(text, successMsg);
      }
    }

    function fallbackCopyPlainText(text, successMsg) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        showFloatingToast(successMsg || t('player.copied_val', { text }));
      } catch (e) {
        showFloatingToast(t('player.copy_fail', { text }));
      }
    }
    /* =========================================================================
     * SCREENSHOT GALLERY, CAPTURE POPOVER & SCENE NOTES
     * ========================================================================= */
    let screenshotsCatalog = [];
    let screenshotsFolderPath = '';
    let activeLightboxShotId = null;

    function toggleCapturePopover(e) {
      if (e) e.stopPropagation();
      closeSubtitlePopover();
      if (typeof closeToolsPopover === 'function') closeToolsPopover();
      if (typeof closePlayerSettingsPopover === 'function') closePlayerSettingsPopover();
      if (typeof closePlayerBarOverflowPopover === 'function') closePlayerBarOverflowPopover();
      const pop = document.getElementById('capturePopover');
      if (!pop) return;
      const wasHidden = pop.classList.contains('hidden');
      if (wasHidden) {
        renderCapturePopover();
        _mountPlayerPopover('capturePopover');
        if (typeof wakePlayerControls === 'function') wakePlayerControls();
      } else {
        _unmountPlayerPopover('capturePopover');
      }
    }

    function closeCapturePopover() {
      const pop = document.getElementById('capturePopover');
      const wasOpen = Boolean(pop && !pop.classList.contains('hidden'));
      _unmountPlayerPopover('capturePopover');
      if (wasOpen && typeof wakePlayerControls === 'function') wakePlayerControls();
    }

    function triggerPlayerCaptureShutterFlash() {
      const container = document.getElementById('playerContainer');
      if (!container) return;
      const flash = document.createElement('div');
      flash.className = 'pointer-events-none absolute inset-0 z-30 bg-white/70 rounded-xl transition-opacity duration-200';
      container.appendChild(flash);
      requestAnimationFrame(() => {
        flash.style.opacity = '0';
      });
      setTimeout(() => flash.remove(), 220);
    }

    function renderCapturePopover() {
      const timeBadge = document.getElementById('capturePopoverTimeBadge');
      const countBadge = document.getElementById('capturePopoverCountBadge');
      const recentWrap = document.getElementById('capturePopoverRecentWrap');
      const recentImg = document.getElementById('capturePopoverRecentImg');
      const recentMeta = document.getElementById('capturePopoverRecentMeta');
      const recentNote = document.getElementById('capturePopoverRecentNote');
      const folderHint = document.getElementById('capturePopoverFolderHint');

      if (timeBadge) timeBadge.textContent = formatTime(video?.currentTime || 0);
      const animeShots = currentAnime
        ? screenshotsCatalog.filter(s => s.animeId === currentAnime.id)
        : screenshotsCatalog;
      if (countBadge) countBadge.textContent = String(screenshotsCatalog.length);
      if (folderHint) {
        const folderLabel = screenshotsFolderPath || t('player.shots_default_folder');
        setElementIconText(folderHint, 'folder', folderLabel, 'w-3 h-3');
        folderHint.title = folderLabel;
      }

      const latest = animeShots[0] || screenshotsCatalog[0];
      if (recentWrap && latest) {
        recentWrap.classList.remove('hidden');
        const rawImgUrl = latest.imageUrl || latest.dataUrl || '';
        const imgUrl = sanitizeHttpOrLocalUrl(rawImgUrl, '') || (/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/i.test(String(rawImgUrl || '').trim()) ? String(rawImgUrl).trim() : '');
        if (recentImg) {
          if (imgUrl) {
            recentImg.src = imgUrl;
            recentImg.classList.remove('hidden');
          } else {
            recentImg.classList.add('hidden');
            recentImg.removeAttribute('src');
          }
        }
        if (recentMeta) recentMeta.textContent = t('player.shot_meta', { ep: latest.episodeNumber || 1, time: formatTime(latest.timestamp || 0) });
        if (recentNote) recentNote.textContent = latest.note ? latest.note : t('player.shot_no_note');
      } else if (recentWrap) {
        recentWrap.classList.add('hidden');
        if (recentImg) {
          recentImg.classList.add('hidden');
          recentImg.removeAttribute('src');
        }
      }
    }

    function openLatestScreenshotPreview() {
      const animeShots = currentAnime
        ? screenshotsCatalog.filter(s => s.animeId === currentAnime.id)
        : screenshotsCatalog;
      const latest = animeShots[0] || screenshotsCatalog[0];
      if (!latest) return;
      closeCapturePopover();
      openScreenshotLightbox(latest.id);
    }

    async function fetchScreenshotsCatalog(showToastOnRefresh = false) {
      if (window.location.protocol === 'file:') {
        updateScreenshotsCountersUI();
        renderWatchScreenshotsTab();
        return;
      }
      try {
        const res = await apiFetch('/api/screenshots?_ts=' + Date.now(), { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data.items)) {
          screenshotsCatalog = data.items;
        }
        if (data.folder) {
          screenshotsFolderPath = data.folder;
        }
        updateScreenshotsCountersUI();
        renderCapturePopover();
        renderWatchScreenshotsTab();
        if (typeof currentSeriesDetailAnime !== 'undefined' && currentSeriesDetailAnime) {
          if (typeof renderSeriesMediaTab === 'function') renderSeriesMediaTab(currentSeriesDetailAnime);
          if (typeof renderSeriesDetailTabBadges === 'function') renderSeriesDetailTabBadges(currentSeriesDetailAnime);
        }
        if (typeof renderScrubMarkers === 'function') renderScrubMarkers();
        const modal = document.getElementById('screenshotsModal');
        if (modal && !modal.classList.contains('hidden')) {
          renderScreenshotsModalGrid();
        }
        if (showToastOnRefresh) {
          showFloatingToast(t('player.shots_refreshed', { count: screenshotsCatalog.length }), 3000, 'camera');
        }
      } catch (e) {}
    }

    function updateScreenshotsCountersUI() {
      const animeCount = currentAnime
        ? screenshotsCatalog.filter(s => s.animeId === currentAnime.id).length
        : screenshotsCatalog.length;
      const tabCountEl = document.getElementById('watchScreenshotsTabCount');
      const badgeEl = document.getElementById('watchScreenshotsCountBadge');
      const modalBadge = document.getElementById('screenshotsTotalBadge');
      const folderEl = document.getElementById('screenshotsFolderPathLabel');
      const tabFolderEl = document.getElementById('watchScreenshotsFolderLabel');
      if (tabCountEl) tabCountEl.textContent = `(${animeCount})`;
      if (badgeEl) badgeEl.textContent = String(animeCount);
      if (modalBadge) modalBadge.textContent = t('player.shots_badge', { count: screenshotsCatalog.length });
      if (folderEl) {
        folderEl.title = screenshotsFolderPath || '';
        setElementIconText(folderEl, 'folder', t('player.shots_folder_hint'), 'w-3.5 h-3.5');
      }
      if (tabFolderEl) {
        tabFolderEl.title = screenshotsFolderPath || '';
        setElementIconText(tabFolderEl, 'folder', t('player.shots_folder_hint'), 'w-3 h-3');
      }
    }

    async function captureVideoFrame() {
      if (!video || !video.videoWidth || !video.videoHeight) {
        showFloatingToast(t('player.capture_wait_video'));
        return;
      }
      try {
        const srcW = video.videoWidth;
        const srcH = video.videoHeight;
        let targetW = srcW;
        let targetH = srcH;
        if (srcW > 1920) {
          targetW = 1920;
          targetH = Math.max(1, Math.round((srcH * 1920) / srcW));
        }
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = await new Promise((resolve, reject) => {
          if (typeof canvas.toBlob === 'function') {
            canvas.toBlob((blob) => {
              if (!blob) {
                try {
                  resolve(canvas.toDataURL('image/webp', 0.92));
                } catch (err) {
                  reject(err);
                }
                return;
              }
              const reader = new FileReader();
              reader.onloadend = () => resolve(String(reader.result || ''));
              reader.onerror = () => reject(reader.error || new Error('Failed to read captured frame blob'));
              reader.readAsDataURL(blob);
            }, 'image/webp', 0.92);
          } else {
            resolve(canvas.toDataURL('image/webp', 0.92));
          }
        });
        triggerPlayerCaptureShutterFlash();

        const noteInput = document.getElementById('quickCaptureNoteInput');
        const quickNote = noteInput ? noteInput.value.trim() : '';
        const tsSec = Math.floor(video.currentTime || 0);
        const payload = {
          action: 'save',
          imageData: dataUrl,
          animeId: currentAnime?.id || 'anime',
          animeTitle: currentAnime?.title || 'Anime',
          episodeId: currentEpisode?.id || '',
          episodeNumber: currentEpisode?.episodeNumber || 1,
          seasonNumber: currentEpisode?.seasonNumber || 1,
          timestamp: tsSec,
          note: quickNote,
          width: canvas.width,
          height: canvas.height
        };

        if (window.location.protocol !== 'file:') {
          const res = await apiFetch('/api/screenshots', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            timeoutMs: 25000
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok && data.item) {
            if (data.folder) screenshotsFolderPath = data.folder;
            screenshotsCatalog = [data.item, ...screenshotsCatalog.filter(x => x.id !== data.item.id)];
            if (noteInput) noteInput.value = '';
            updateScreenshotsCountersUI();
            renderCapturePopover();
            renderWatchScreenshotsTab();
            if (typeof renderScrubMarkers === 'function') renderScrubMarkers();
            const modal = document.getElementById('screenshotsModal');
            if (modal && !modal.classList.contains('hidden')) renderScreenshotsModalGrid();
            showPlayerToast(t('player.shot_saved_disk'), 'camera');
            return;
          }
        }
        // Offline / file:// fallback item in memory
        const ext = dataUrl.startsWith('data:image/webp') ? 'webp' : 'png';
        const localItem = {
          id: 'local_' + Date.now(),
          filename: `${payload.animeId}-ep${String(payload.episodeNumber).padStart(2, '0')}.${ext}`,
          imageUrl: dataUrl,
          animeId: payload.animeId,
          animeTitle: payload.animeTitle,
          episodeId: payload.episodeId,
          episodeNumber: payload.episodeNumber,
          seasonNumber: payload.seasonNumber,
          timestamp: tsSec,
          note: quickNote,
          createdAt: Date.now()
        };
        screenshotsCatalog = [localItem, ...screenshotsCatalog];
        if (noteInput) noteInput.value = '';
        updateScreenshotsCountersUI();
        renderCapturePopover();
        renderWatchScreenshotsTab();
        if (typeof currentSeriesDetailAnime !== 'undefined' && currentSeriesDetailAnime) {
          if (typeof renderSeriesMediaTab === 'function') renderSeriesMediaTab(currentSeriesDetailAnime);
          if (typeof renderSeriesDetailTabBadges === 'function') renderSeriesDetailTabBadges(currentSeriesDetailAnime);
        }
        if (typeof renderScrubMarkers === 'function') renderScrubMarkers();
        showPlayerToast(t('player.shot_saved_temp'), 'camera');
      } catch (e) {
        showFloatingToast(t('player.capture_err'));
      }
    }

    function _buildScreenshotCardHtml(shot) {
      const safeId = escapeHtmlStr(shot.id || '');
      const safeUrl = sanitizeHttpOrLocalUrl(shot.imageUrl || '', '');
      const tsSec = Math.max(0, Number(shot.timestamp || 0));
      const epNum = Number(shot.episodeNumber || 1);
      const animeTitle = escapeHtmlStr(shot.animeTitle || shot.animeId || 'Anime');
      const noteText = escapeHtmlStr(shot.note || '');
      return `
        <div data-shot-card="${safeId}" class="rounded-xl bg-[#161822] border border-zinc-800/90 overflow-hidden flex flex-col group">
          <div class="relative aspect-video bg-black cursor-pointer overflow-hidden" data-shot-id="${safeId}" onclick="openScreenshotLightbox(this.dataset.shotId)">
            <img src="${escapeHtmlStr(safeUrl)}" alt="${animeTitle}" loading="lazy" class="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-200">
            <div class="absolute inset-x-0 top-0 p-2 flex items-center justify-between gap-1 bg-gradient-to-b from-black/75 to-transparent pointer-events-none">
              <span class="px-2 py-0.5 rounded bg-black/70 text-[10px] font-semibold text-white truncate max-w-[65%]">${escapeHtmlStr(t('player.shot_card_tag', { title: shot.animeTitle || shot.animeId || 'Anime', ep: epNum }))}</span>
              <span class="px-1.5 py-0.5 rounded bg-black/75 text-accent font-mono text-[10px] shrink-0">${renderIcon('clock', 'w-3.5 h-3.5')} ${formatTime(tsSec)}</span>
            </div>
            <div class="absolute bottom-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity px-2 py-0.5 rounded bg-black/80 text-[10px] text-white">${renderIcon('search', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('player.shot_zoom'))}</div>
          </div>
          <div class="p-3 space-y-2.5 flex-1 flex flex-col justify-between">
            <div class="space-y-1.5">
              <textarea data-shot-note-input="${safeId}" rows="2" placeholder="${escapeHtmlStr(t('player.shot_note_ph'))}"
                class="w-full bg-[#101218] border border-zinc-800 rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-100 placeholder-zinc-500 outline-none focus:border-accent resize-none">${noteText}</textarea>
            </div>
            <div class="flex items-center justify-between gap-1.5 pt-1 border-t border-zinc-800/70">
              <button data-shot-id="${safeId}" onclick="saveScreenshotNote(this.dataset.shotId, undefined, this)" class="min-h-[30px] px-2.5 py-1 rounded-lg ash-btn-primary text-[11px] font-semibold whitespace-nowrap">${renderIcon('save', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('player.shot_save_note'))}</button>
              <div class="flex items-center gap-1">
                <button data-shot-id="${safeId}" onclick="jumpToScreenshotMoment(this.dataset.shotId)" class="min-h-[30px] px-2 py-1 rounded-lg ash-btn-secondary text-[11px] text-accent hover:text-white whitespace-nowrap" title="${escapeHtmlStr(t('player.shot_jump_title'))}">${renderIcon('play', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('player.shot_jump_btn'))}</button>
                <button data-shot-id="${safeId}" onclick="deleteScreenshotItem(this.dataset.shotId)" class="min-h-[30px] px-2 py-1 rounded-lg ash-btn-secondary text-[11px] text-rose-300 hover:text-rose-200" title="${escapeHtmlStr(t('player.shot_delete_title'))}">${renderIcon('trash', 'w-3.5 h-3.5')}</button>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    function renderWatchScreenshotsTab() {
      updateScreenshotsCountersUI();
      const grid = document.getElementById('watchScreenshotsGrid');
      if (!grid || !currentAnime) return;
      const items = screenshotsCatalog.filter(s => s.animeId === currentAnime.id);
      if (items.length === 0) {
        grid.innerHTML = `<div class="col-span-full py-6 text-center text-zinc-500 border border-dashed border-zinc-800 rounded-xl">${escapeHtmlStr(t('player.shots_watch_empty'))}</div>`;
        return;
      }
      grid.innerHTML = items.map(_buildScreenshotCardHtml).join('');
    }

    function _mountModalForCurrentViewport(el) {
      if (!el) return;
      const host = document.fullscreenElement || document.body;
      if (host && el.parentElement !== host) {
        host.appendChild(el);
      }
    }

    document.addEventListener('fullscreenchange', () => {
      ['screenshotsModal', 'screenshotLightbox', 'commandPaletteModal'].forEach(id => {
        const el = document.getElementById(id);
        if (el) _mountModalForCurrentViewport(el);
      });
    });

    function openScreenshotsModal(initialAnimeFilter = 'all') {
      const modal = document.getElementById('screenshotsModal');
      const filterEl = document.getElementById('screenshotsAnimeFilter');
      const capBtn = document.getElementById('screenshotsModalCaptureBtn');
      if (!modal) return;
      _mountModalForCurrentViewport(modal);
      modal.classList.remove('hidden');
      if (typeof syncLanPinSettingsUI === 'function') syncLanPinSettingsUI();
      if (capBtn) {
        if (video && video.videoWidth && currentAnime) capBtn.classList.remove('hidden');
        else capBtn.classList.add('hidden');
      }
      if (filterEl) {
        const seen = new Map();
        screenshotsCatalog.forEach(s => {
          if (s.animeId && !seen.has(s.animeId)) seen.set(s.animeId, s.animeTitle || s.animeId);
        });
        let opts = `<option value="all">${escapeHtmlStr(t('player.shots_all_animes', { count: screenshotsCatalog.length }))}</option>`;
        seen.forEach((title, aid) => {
          opts += `<option value="${escapeHtmlStr(aid)}">${escapeHtmlStr(title)}</option>`;
        });
        filterEl.innerHTML = opts;
        filterEl.value = (initialAnimeFilter && seen.has(initialAnimeFilter)) ? initialAnimeFilter : 'all';
      }
      renderScreenshotsModalGrid();
      fetchScreenshotsCatalog(false);
    }

    function closeScreenshotsModal() {
      const modal = document.getElementById('screenshotsModal');
      if (modal) modal.classList.add('hidden');
    }

    function renderScreenshotsModalGrid() {
      updateScreenshotsCountersUI();
      const grid = document.getElementById('screenshotsModalGrid');
      if (!grid) return;
      const filterAnime = document.getElementById('screenshotsAnimeFilter')?.value || 'all';
      const query = (document.getElementById('screenshotsSearchInput')?.value || '').trim().toLowerCase();
      const filtered = screenshotsCatalog.filter(s => {
        if (filterAnime !== 'all' && s.animeId !== filterAnime) return false;
        if (!query) return true;
        return (
          String(s.animeTitle || '').toLowerCase().includes(query) ||
          String(s.note || '').toLowerCase().includes(query) ||
          t('catalog.episode_prefix', { num: s.episodeNumber || 1 }).toLowerCase().includes(query) ||
          String(s.episodeNumber || 1) === query
        );
      });
      if (filtered.length === 0) {
        grid.innerHTML = `<div class="col-span-full py-12 text-center text-zinc-500 border border-dashed border-zinc-800 rounded-xl">${escapeHtmlStr(t('player.shots_filter_empty'))}</div>`;
        return;
      }
      grid.innerHTML = filtered.map(_buildScreenshotCardHtml).join('');
    }

    async function saveScreenshotNote(shotId, explicitNote, triggerEl = null) {
      const item = screenshotsCatalog.find(s => String(s.id) === String(shotId));
      if (!item) return;
      let inp = null;
      if (triggerEl && typeof triggerEl.closest === 'function') {
        const card = triggerEl.closest('[data-shot-card]');
        if (card) inp = card.querySelector('textarea');
      }
      if (!inp) {
        inp = document.querySelector(`textarea[data-shot-note-input="${CSS?.escape ? CSS.escape(String(shotId)) : String(shotId).replace(/"/g, '\\"')}"]`)
          || document.getElementById('shotNoteInput_' + shotId);
      }
      const nextNote = explicitNote !== undefined ? String(explicitNote).trim() : (inp ? inp.value.trim() : '');
      item.note = nextNote;
      if (window.location.protocol !== 'file:' && !String(shotId).startsWith('local_')) {
        try {
          const res = await apiFetch('/api/screenshots', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'update_note', id: shotId, note: nextNote })
          });
          if (!res.ok) throw new Error('Note update failed');
        } catch (e) {
          showFloatingToast(t('player.shot_note_server_err'));
          return;
        }
      }
      renderCapturePopover();
      renderWatchScreenshotsTab();
      if (typeof currentSeriesDetailAnime !== 'undefined' && currentSeriesDetailAnime) {
        if (typeof renderSeriesMediaTab === 'function') renderSeriesMediaTab(currentSeriesDetailAnime);
        if (typeof renderSeriesDetailTabBadges === 'function') renderSeriesDetailTabBadges(currentSeriesDetailAnime);
      }
      if (typeof renderScrubMarkers === 'function') renderScrubMarkers();
      const modal = document.getElementById('screenshotsModal');
      if (modal && !modal.classList.contains('hidden')) renderScreenshotsModalGrid();
      showFloatingToast(t('player.shot_note_saved'), 3000, 'save');
    }

    async function deleteScreenshotItem(shotId) {
      if (window.location.protocol !== 'file:' && !String(shotId).startsWith('local_')) {
        try {
          const res = await apiFetch('/api/screenshots', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'delete', id: shotId })
          });
          if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            showFloatingToast(errData.error || t('player.shot_del_err'), 3600, 'alert');
            return;
          }
        } catch (e) {
          showFloatingToast(t('player.shot_del_net_err'), 3600, 'alert');
          return;
        }
      }
      screenshotsCatalog = screenshotsCatalog.filter(s => String(s.id) !== String(shotId));
      if (activeLightboxShotId === shotId) closeScreenshotLightbox();
      updateScreenshotsCountersUI();
      renderCapturePopover();
      renderWatchScreenshotsTab();
      if (typeof currentSeriesDetailAnime !== 'undefined' && currentSeriesDetailAnime) {
        if (typeof renderSeriesMediaTab === 'function') renderSeriesMediaTab(currentSeriesDetailAnime);
        if (typeof renderSeriesDetailTabBadges === 'function') renderSeriesDetailTabBadges(currentSeriesDetailAnime);
      }
      if (typeof renderScrubMarkers === 'function') renderScrubMarkers();
      const modal = document.getElementById('screenshotsModal');
      if (modal && !modal.classList.contains('hidden')) renderScreenshotsModalGrid();
      showFloatingToast(t('player.shot_deleted'), 3000, 'trash');
    }

    function openScreenshotLightbox(shotId) {
      const item = screenshotsCatalog.find(s => String(s.id) === String(shotId));
      const box = document.getElementById('screenshotLightbox');
      if (!item || !box) return;
      _mountModalForCurrentViewport(box);
      activeLightboxShotId = item.id;
      document.getElementById('lightboxShotTitle').textContent = item.animeTitle || item.animeId || t('player.shot_default_title');
      setElementIconText(document.getElementById('lightboxShotMeta'), 'clock', t('player.shot_meta', { ep: item.episodeNumber || 1, time: formatTime(item.timestamp || 0) }), 'w-3 h-3');
      const lbImg = document.getElementById('lightboxShotImg');
      if (lbImg) {
        const rawLbUrl = item.imageUrl || '';
        const safeLbUrl = sanitizeHttpOrLocalUrl(rawLbUrl, '') || (/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/i.test(String(rawLbUrl || '').trim()) ? String(rawLbUrl).trim() : '');
        if (safeLbUrl) {
          lbImg.src = safeLbUrl;
          lbImg.classList.remove('hidden');
        } else {
          lbImg.classList.add('hidden');
          lbImg.removeAttribute('src');
        }
      }
      document.getElementById('lightboxShotNoteInput').value = item.note || '';
      const jumpBtn = document.getElementById('lightboxJumpBtn');
      if (jumpBtn) jumpBtn.onclick = () => jumpToScreenshotMoment(item.id);
      box.classList.remove('hidden');
    }

    function closeScreenshotLightbox() {
      activeLightboxShotId = null;
      const box = document.getElementById('screenshotLightbox');
      if (box) box.classList.add('hidden');
      const lbImg = document.getElementById('lightboxShotImg');
      if (lbImg) {
        lbImg.classList.add('hidden');
        lbImg.removeAttribute('src');
      }
    }

    async function saveLightboxScreenshotNote() {
      if (!activeLightboxShotId) return;
      const val = document.getElementById('lightboxShotNoteInput')?.value || '';
      await saveScreenshotNote(activeLightboxShotId, val);
    }

    function jumpToScreenshotMoment(shotId) {
      const item = screenshotsCatalog.find(s => String(s.id) === String(shotId));
      if (!item) return;
      const ts = Math.max(0, Number(item.timestamp || 0));
      closeScreenshotLightbox();
      closeScreenshotsModal();
      closeCapturePopover();
      if (currentAnime && currentAnime.id === item.animeId && currentEpisode && currentEpisode.id === item.episodeId) {
        seekToNoteTime(ts);
        return;
      }
      const targetEpId = item.episodeId || `${item.animeId}-s01e${String(item.episodeNumber || 1).padStart(2, '0')}`;
      openAnimeDetails(item.animeId, targetEpId, true, { startTimeSec: ts });
    }

    document.addEventListener('click', (ev) => {
      const capPop = document.getElementById('capturePopover');
      const capWrap = document.getElementById('captureMenuWrap');
      if (capPop && !capPop.classList.contains('hidden') && capWrap && !capWrap.contains(ev.target)) {
        closeCapturePopover();
      }
    });

    function renderEpisodeNotes() {
      const listEl = document.getElementById('episodeNotesList');
      const countEl = document.getElementById('episodeNotesCount');
      if (!listEl || !currentEpisode) return;
      const rawNotes = userExtras?.episodeNotes?.[currentEpisode.id];
      const notes = Array.isArray(rawNotes) ? [...rawNotes].sort((a, b) => a.time - b.time) : [];
      if (countEl) countEl.textContent = `(${notes.length})`;
      if (notes.length === 0) {
        listEl.innerHTML = `<div class="text-[11px] text-zinc-500">${escapeHtmlStr(t('player.notes_empty'))}</div>`;
        return;
      }
      listEl.innerHTML = notes.map((n, idx) => `
        <div class="flex items-center justify-between gap-2 bg-[#12141A] border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs">
          <div class="flex items-center gap-2 min-w-0">
            <button onclick="seekToNoteTime(${Number(n.time) || 0})" class="px-1.5 py-0.5 rounded bg-accent-subtle text-accent border border-accent-subtle font-mono text-[10px] shrink-0 hover:opacity-80" title="${escapeHtmlStr(t('player.notes_jump_title'))}">
              ${renderIcon('play', 'w-3.5 h-3.5')} ${formatTime(n.time)}
            </button>
            <span class="text-zinc-200 truncate" title="${escapeHtmlStr(n.text)}">${escapeHtmlStr(n.text)}</span>
          </div>
          <button data-note-id="${escapeHtmlStr(n.id || idx)}" onclick="deleteEpisodeNote(this.dataset.noteId)" class="text-zinc-500 hover:text-rose-400 text-xs px-1 shrink-0" title="${escapeHtmlStr(t('player.notes_del_title'))}">✕</button>
        </div>
      `).join('');
    }

    function addEpisodeNote() {
      if (!currentEpisode) return;
      const inp = document.getElementById('episodeNoteInput');
      if (!inp) return;
      const text = (inp.value || '').trim();
      if (!text) return;
      const timeSec = Math.floor(video?.currentTime || 0);
      if (!userExtras.episodeNotes) userExtras.episodeNotes = {};
      if (!Array.isArray(userExtras.episodeNotes[currentEpisode.id])) {
        userExtras.episodeNotes[currentEpisode.id] = [];
      }
      userExtras.episodeNotes[currentEpisode.id].push({
        id: Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        time: timeSec,
        text: text,
        createdAt: Date.now()
      });
      inp.value = '';
      saveUserExtras();
      renderEpisodeNotes();
      if (typeof renderScrubMarkers === 'function') renderScrubMarkers();
      showFloatingToast(t('player.note_added_toast', { time: formatTime(timeSec) }), 3000, 'edit');
    }

    function deleteEpisodeNote(noteId) {
      if (!currentEpisode || !userExtras?.episodeNotes?.[currentEpisode.id]) return;
      userExtras.episodeNotes[currentEpisode.id] = userExtras.episodeNotes[currentEpisode.id].filter((n, idx) => String(n.id || idx) !== String(noteId));
      saveUserExtras();
      renderEpisodeNotes();
      if (typeof renderScrubMarkers === 'function') renderScrubMarkers();
    }

    function seekToNoteTime(timeSec) {
      if (typeof isPlayerScreenLocked !== 'undefined' && isPlayerScreenLocked) {
        if (typeof showScreenLockUnlockPill === 'function') showScreenLockUnlockPill();
        return;
      }
      if (!video) return;
      hasResumedEpisode = true;
      pendingResumeTime = null;
      targetResumeTimestamp = 0;
      const preSeekSec = video.currentTime || 0;
      const target = Math.max(0, Number(timeSec) || 0);
      if (typeof captureSeekProtectionBeforeJump === 'function') {
        captureSeekProtectionBeforeJump(preSeekSec, target);
      }
      try {
        video.currentTime = target;
        updateProgressBar();
        updateTimeDisplay();
        if (video.paused) video.play().catch(() => {});
      } catch (e) {}
    }
    /* =========================================================================
     * 2. UNIFIED TOOLS POPOVER & SMART SLEEP TIMER
     * ========================================================================= */
    let sleepTimerState = {
      mode: 'off', // 'off' | 'countdown' | 'end_of_episode'
      endTimestamp: 0,
      presetMinutes: 0,
      warningActive: false,
      warningStartedAt: 0,
      intervalId: null,
      lastBannerTitle: '',
      lastBannerSub: ''
    };

    function initSleepTimerPcVisibility() {
      // Sleep timer operates strictly in playback-pause mode.
    }

    function positionToolsPopover() {
      const pop = document.getElementById('toolsPopover');
      const btn = document.getElementById('toolsMenuBtn');
      const container = document.getElementById('playerContainer');
      if (!pop || pop.classList.contains('hidden')) return;
      if (pop.classList.contains('ash-popover-portaled')) {
        pop.style.maxHeight = '';
        return;
      }
      if (container && (container.classList.contains('ash-force-landscape') || container.classList.contains('ash-force-landscape-reverse'))) {
        pop.style.maxHeight = Math.max(160, Math.floor((window.innerWidth || 360) - 76)) + 'px';
        return;
      }
      if (typeof pop.getBoundingClientRect !== 'function') return;
      const popRect = pop.getBoundingClientRect();
      const btnRect = (btn && typeof btn.getBoundingClientRect === 'function') ? btn.getBoundingClientRect() : null;
      const anchorBottom = popRect.bottom > 0 ? popRect.bottom : (btnRect ? btnRect.top : 0);
      if (anchorBottom <= 0) return;
      const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
      const headerEl = !isFs ? document.querySelector('header') : null;
      let topSafe = 10;
      if (headerEl && typeof headerEl.getBoundingClientRect === 'function') {
        const hdrStyle = typeof getComputedStyle === 'function' ? getComputedStyle(headerEl) : null;
        if (hdrStyle && (hdrStyle.position === 'sticky' || hdrStyle.position === 'fixed')) {
          const hdrRect = headerEl.getBoundingClientRect();
          if (hdrRect.bottom > 0 && hdrRect.bottom < anchorBottom) {
            topSafe = Math.max(topSafe, Math.ceil(hdrRect.bottom) + 8);
          }
        }
      }
      const availAbove = Math.floor(anchorBottom - topSafe - 6);
      const maxH = Math.max(150, Math.min(Math.floor((window.innerHeight || 720) * 0.72), availAbove));
      pop.style.maxHeight = maxH + 'px';
    }

    function toggleToolsPopover(e) {
      if (e) e.stopPropagation();
      if (typeof closeSubtitlePopover === 'function') closeSubtitlePopover();
      if (typeof closeCapturePopover === 'function') closeCapturePopover();
      if (typeof closePlayerSettingsPopover === 'function') closePlayerSettingsPopover();
      if (typeof closePlayerBarOverflowPopover === 'function') closePlayerBarOverflowPopover();
      const pop = document.getElementById('toolsPopover');
      const btn = document.getElementById('toolsMenuBtn');
      if (!pop) return;
      const wasHidden = pop.classList.contains('hidden');
      if (wasHidden) {
        initSleepTimerPcVisibility();
        updateSleepTimerUI();
        syncVideoFilterControlsUI();
        updatePipButtonUI(Boolean(document.pictureInPictureElement));
        if (typeof syncComfortToolsUI === 'function') syncComfortToolsUI();
        _mountPlayerPopover('toolsPopover');
        positionToolsPopover();
        if (btn) btn.setAttribute('aria-expanded', 'true');
        if (typeof wakePlayerControls === 'function') wakePlayerControls();
        if (!window.__ashToolsPopoverBound && typeof window.addEventListener === 'function') {
          window.__ashToolsPopoverBound = true;
          window.addEventListener('resize', positionToolsPopover, { passive: true });
          window.addEventListener('scroll', positionToolsPopover, { passive: true });
        }
      } else {
        _unmountPlayerPopover('toolsPopover');
        if (btn) btn.setAttribute('aria-expanded', 'false');
        if (typeof wakePlayerControls === 'function') wakePlayerControls();
      }
    }

    function closeToolsPopover() {
      const pop = document.getElementById('toolsPopover');
      const btn = document.getElementById('toolsMenuBtn');
      const wasOpen = Boolean(pop && !pop.classList.contains('hidden'));
      _unmountPlayerPopover('toolsPopover');
      if (btn) btn.setAttribute('aria-expanded', 'false');
      if (wasOpen && typeof wakePlayerControls === 'function') wakePlayerControls();
    }

    function updateToolsActiveBadge() {
      const badge = document.getElementById('toolsActiveBadge');
      if (!badge) return;
      const filters = _getVideoFiltersConfig();
      const hasFilter = Boolean(filters.nightWarm) || filters.brightness !== 100 || filters.contrast !== 100 || filters.saturate !== 100;
      const boostPct = Number(userSettings?.player?.volumeBoostPercent || 100);
      const aspectMode = String(userSettings?.player?.aspectMode || 'contain');
      const hasAbLoop = typeof abLoopState !== 'undefined' && (abLoopState.enabled || abLoopState.aSec !== null);
      if (sleepTimerState.mode === 'countdown') {
        const remMin = Math.max(1, Math.ceil((sleepTimerState.endTimestamp - Date.now()) / 60000));
        setElementIconText(badge, 'moon', `${remMin}m`, 'w-2.5 h-2.5');
        badge.classList.remove('hidden');
      } else if (sleepTimerState.mode === 'end_of_episode') {
        setElementIconText(badge, 'moon', 'EP', 'w-2.5 h-2.5');
        badge.classList.remove('hidden');
      } else if (hasAbLoop) {
        badge.textContent = (abLoopState.enabled && abLoopState.bSec !== null) ? 'A–B' : 'A';
        badge.classList.remove('hidden');
      } else if (boostPct > 100) {
        badge.textContent = `${boostPct}%`;
        badge.classList.remove('hidden');
      } else if (aspectMode !== 'contain') {
        badge.textContent = aspectMode === 'cover' ? 'FILL' : '115%';
        badge.classList.remove('hidden');
      } else if (hasFilter) {
        setElementIcon(badge, filters.nightWarm ? 'sunWarm' : 'palette', 'w-2.5 h-2.5');
        badge.classList.remove('hidden');
      } else {
        badge.textContent = '';
        badge.classList.add('hidden');
      }
    }

    function setSleepTimerMinutes(minutes) {
      const mins = Math.max(1, Math.min(360, Number(minutes) || 15));
      if (sleepTimerState.intervalId) clearInterval(sleepTimerState.intervalId);
      sleepTimerState.mode = 'countdown';
      sleepTimerState.presetMinutes = mins;
      sleepTimerState.endTimestamp = Date.now() + mins * 60000;
      sleepTimerState.warningActive = false;
      sleepTimerState.warningStartedAt = 0;
      _hideSleepWarningBanner();
      sleepTimerState.intervalId = setInterval(tickSleepTimer, 1000);
      updateSleepTimerUI();
      showPlayerToast(t('player.sleep_set_mins', { mins }), 'moon');
    }

    function setSleepTimerEndOfEpisode() {
      if (sleepTimerState.intervalId) {
        clearInterval(sleepTimerState.intervalId);
        sleepTimerState.intervalId = null;
      }
      sleepTimerState.mode = 'end_of_episode';
      sleepTimerState.presetMinutes = 0;
      sleepTimerState.endTimestamp = 0;
      sleepTimerState.warningActive = false;
      sleepTimerState.warningStartedAt = 0;
      _hideSleepWarningBanner();
      updateSleepTimerUI();
      checkSleepTimerEndOfEpisodeWarning();
      showPlayerToast(t('player.sleep_set_end_ep'), 'moon');
    }

    function extendSleepTimer(addMinutes = 15) {
      const mins = Math.max(1, Number(addMinutes) || 15);
      if (sleepTimerState.mode === 'countdown') {
        sleepTimerState.endTimestamp = Math.max(Date.now(), sleepTimerState.endTimestamp) + mins * 60000;
        sleepTimerState.warningActive = false;
        sleepTimerState.warningStartedAt = 0;
        _hideSleepWarningBanner();
        if (!sleepTimerState.intervalId) {
          sleepTimerState.intervalId = setInterval(tickSleepTimer, 1000);
        }
        updateSleepTimerUI();
        showPlayerToast(t('player.sleep_extended', { mins }), 'moon');
      } else {
        setSleepTimerMinutes(mins);
      }
    }

    function cancelSleepTimer(showToast = false) {
      if (sleepTimerState.intervalId) {
        clearInterval(sleepTimerState.intervalId);
        sleepTimerState.intervalId = null;
      }
      sleepTimerState.mode = 'off';
      sleepTimerState.endTimestamp = 0;
      sleepTimerState.presetMinutes = 0;
      sleepTimerState.warningActive = false;
      sleepTimerState.warningStartedAt = 0;
      _hideSleepWarningBanner();
      updateSleepTimerUI();
      if (showToast) showPlayerToast(t('player.sleep_cancelled'), 'ban');
    }

    function _isWatchPageVisible() {
      const watchPage = document.getElementById('page-watch');
      return !watchPage || !watchPage.classList.contains('hidden');
    }

    function _hideSleepWarningBanner() {
      const banner = document.getElementById('sleepWarningBanner');
      const gBanner = document.getElementById('globalSleepWarningBanner');
      if (banner) banner.classList.add('hidden');
      if (gBanner) gBanner.classList.add('hidden');
      const extBtn = document.getElementById('sleepWarningExtendBtn');
      const gExtBtn = document.getElementById('globalSleepWarningExtendBtn');
      const canBtn = document.getElementById('sleepWarningCancelBtn');
      const gCanBtn = document.getElementById('globalSleepWarningCancelBtn');
      if (extBtn) extBtn.classList.remove('hidden');
      if (gExtBtn) gExtBtn.classList.remove('hidden');
      if (canBtn) canBtn.textContent = t('player.sleep_cancel_btn');
      if (gCanBtn) gCanBtn.textContent = t('player.sleep_cancel_btn');
    }

    function syncSleepWarningBannerPlacement() {
      if (!sleepTimerState.warningActive) {
        _hideSleepWarningBanner();
        return;
      }
      const watchVisible = _isWatchPageVisible();
      const banner = document.getElementById('sleepWarningBanner');
      const gBanner = document.getElementById('globalSleepWarningBanner');
      if (banner) banner.classList.toggle('hidden', !watchVisible);
      if (gBanner) gBanner.classList.toggle('hidden', watchVisible);
    }

    function _showSleepWarningBanner(remainingSec, isEndOfEp = false, customTitle = '', customSub = '') {
      const secs = Math.max(1, Math.ceil(Number(remainingSec) || 1));
      const titleText = customTitle || t(isEndOfEp ? 'player.sleep_warn_end_ep' : 'player.sleep_warn_timer', { sec: secs });
      const subText = customSub || t('player.sleep_sub_pause');
      sleepTimerState.lastBannerTitle = titleText;
      sleepTimerState.lastBannerSub = subText;
      if (!sleepTimerState.warningStartedAt) {
        sleepTimerState.warningStartedAt = Date.now();
      }

      const targets = [
        {
          title: document.getElementById('sleepWarningTitle'),
          sub: document.getElementById('sleepWarningSub'),
          ext: document.getElementById('sleepWarningExtendBtn'),
          cancel: document.getElementById('sleepWarningCancelBtn')
        },
        {
          title: document.getElementById('globalSleepWarningTitle'),
          sub: document.getElementById('globalSleepWarningSub'),
          ext: document.getElementById('globalSleepWarningExtendBtn'),
          cancel: document.getElementById('globalSleepWarningCancelBtn')
        }
      ];
      targets.forEach(item => {
        if (item.title) item.title.textContent = titleText;
        if (item.sub) item.sub.textContent = subText;
        if (item.ext) item.ext.classList.remove('hidden');
        if (item.cancel) item.cancel.textContent = t('player.sleep_cancel_btn');
      });
      syncSleepWarningBannerPlacement();
    }

    function updateSleepTimerUI() {
      const statusEl = document.getElementById('sleepTimerStatusLabel');
      const cancelBtn = document.getElementById('sleepCancelBtn');
      const endEpBtn = document.getElementById('sleepEndOfEpBtn');

      if (statusEl) {
        if (sleepTimerState.mode === 'countdown') {
          const remSec = Math.max(0, Math.ceil((sleepTimerState.endTimestamp - Date.now()) / 1000));
          statusEl.textContent = t('player.sleep_status_remaining', { time: formatTime(remSec) });
          statusEl.className = 'text-[10px] font-mono text-accent font-semibold';
        } else if (sleepTimerState.mode === 'end_of_episode') {
          statusEl.textContent = t('player.sleep_status_end_ep');
          statusEl.className = 'text-[10px] font-mono text-accent font-semibold';
        } else {
          statusEl.textContent = t('player.sleep_status_off');
          statusEl.className = 'text-[10px] font-mono text-zinc-400';
        }
      }

      if (cancelBtn) {
        cancelBtn.classList.toggle('hidden', sleepTimerState.mode === 'off');
      }

      document.querySelectorAll('.sleep-preset-btn').forEach(btn => {
        const isAct = sleepTimerState.mode === 'countdown' && Number(btn.dataset.sleepMin) === sleepTimerState.presetMinutes;
        btn.className = isAct
          ? 'sleep-preset-btn min-h-[28px] py-1 rounded-lg bg-accent text-zinc-950 border border-accent text-[10px] font-mono font-bold transition'
          : 'sleep-preset-btn min-h-[28px] py-1 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-600 text-[10px] font-mono text-zinc-200 transition';
      });

      if (endEpBtn) {
        const isEndAct = sleepTimerState.mode === 'end_of_episode';
        endEpBtn.className = isEndAct
          ? 'flex-1 min-h-[30px] px-2.5 py-1 rounded-lg bg-accent text-zinc-950 border border-accent text-[11px] font-bold transition'
          : 'flex-1 min-h-[30px] px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-600 text-[11px] font-medium text-zinc-200 transition';
      }

      updateToolsActiveBadge();
    }

    function tickSleepTimer() {
      if (sleepTimerState.mode !== 'countdown') return;
      const remMs = sleepTimerState.endTimestamp - Date.now();
      const remSec = Math.ceil(remMs / 1000);
      if (remSec <= 0) {
        triggerSleepTimerAction('countdown');
        return;
      }
      if (remSec <= 30) {
        sleepTimerState.warningActive = true;
        _showSleepWarningBanner(remSec, false);
      } else if (sleepTimerState.warningActive) {
        sleepTimerState.warningActive = false;
        sleepTimerState.warningStartedAt = 0;
        _hideSleepWarningBanner();
      }
      updateSleepTimerUI();
    }

    function checkSleepTimerEndOfEpisodeWarning() {
      if (sleepTimerState.mode !== 'end_of_episode') return;
      if (!video || !Number.isFinite(video.duration) || video.duration <= 35) return;
      const remSec = Math.ceil(video.duration - (video.currentTime || 0));
      if (remSec > 0 && remSec <= 30) {
        sleepTimerState.warningActive = true;
        _showSleepWarningBanner(remSec, true);
      } else if (sleepTimerState.warningActive) {
        sleepTimerState.warningActive = false;
        sleepTimerState.warningStartedAt = 0;
        _hideSleepWarningBanner();
      }
    }

    function handleSleepTimerOnEpisodeEnd() {
      if (sleepTimerState.mode !== 'end_of_episode') {
        return false;
      }
      triggerSleepTimerAction('end_of_episode');
      return true;
    }

    async function triggerSleepTimerAction(source = 'countdown') {
      if (sleepTimerState.intervalId) {
        clearInterval(sleepTimerState.intervalId);
        sleepTimerState.intervalId = null;
      }
      sleepTimerState.mode = 'off';
      sleepTimerState.endTimestamp = 0;
      sleepTimerState.presetMinutes = 0;
      sleepTimerState.warningActive = false;
      sleepTimerState.warningStartedAt = 0;
      _hideSleepWarningBanner();

      if (typeof cancelAutoAdvance === 'function') cancelAutoAdvance();
      if (video && !video.paused) {
        try { video.pause(); } catch (_) {}
      }
      updateSleepTimerUI();

      const msg = t(source === 'end_of_episode' ? 'player.sleep_done_end_ep' : 'player.sleep_done_timer');
      showPlayerToast(msg);
      showFloatingToast(msg);
    }

    /* =========================================================================
     * 3. SMART SCRUB BAR MARKERS & HOVER PREVIEW
     * ========================================================================= */
    function getCurrentEpisodeScrubMarkers() {
      const duration = Number(
        (video && Number.isFinite(video.duration) && video.duration > 0)
          ? video.duration
          : (currentEpisode?.duration || 0)
      );
      const ranges = [];
      const points = [];
      if (!duration || duration <= 0) {
        return { duration: 0, ranges, points };
      }

      const scrubCfg = (typeof userSettings !== 'undefined' && userSettings?.player?.scrubPreview) || {};
      const showBands = scrubCfg.showOpEdBands !== false;
      const showDots = scrubCfg.showNoteShotDots !== false;

      if (showBands) {
        const rawIntervals = Array.isArray(activeAniSkipData?.intervals) ? activeAniSkipData.intervals : [];
        rawIntervals.forEach(iv => {
          if (!iv) return;
          const st = Math.max(0, Number(iv.startTime) || 0);
          const en = Math.min(duration, Number(iv.endTime) || 0);
          if (en <= st) return;
          const skipType = String(iv.skipType || iv.type || '').toLowerCase();
          const isEd = skipType.includes('ed') || skipType.includes('end');
          ranges.push({
            type: isEd ? 'ed' : 'op',
            label: t(isEd ? 'player.band_ed' : 'player.band_op'),
            startTime: st,
            endTime: en
          });
        });

        if (ranges.length === 0 && activeAniSkipData) {
          if (activeAniSkipData.op && Number(activeAniSkipData.op.endTime) > Number(activeAniSkipData.op.startTime)) {
            ranges.push({
              type: 'op',
              label: t('player.band_op'),
              startTime: Math.max(0, Number(activeAniSkipData.op.startTime)),
              endTime: Math.min(duration, Number(activeAniSkipData.op.endTime))
            });
          }
          if (activeAniSkipData.ed && Number(activeAniSkipData.ed.endTime) > Number(activeAniSkipData.ed.startTime)) {
            ranges.push({
              type: 'ed',
              label: t('player.band_ed'),
              startTime: Math.max(0, Number(activeAniSkipData.ed.startTime)),
              endTime: Math.min(duration, Number(activeAniSkipData.ed.endTime))
            });
          }
        }
      }

      if (showDots && currentEpisode && currentEpisode.id) {
        const epNotes = userExtras?.episodeNotes?.[currentEpisode.id];
        if (Array.isArray(epNotes)) {
          epNotes.forEach(n => {
            if (!n) return;
            const t = Math.max(0, Math.min(duration, Number(n.time) || 0));
            points.push({
              type: 'note',
              time: t,
              text: String(n.text || '').trim()
            });
          });
        }
        if (Array.isArray(screenshotsCatalog)) {
          screenshotsCatalog.forEach(s => {
            if (!s) return;
            const matchesEp = (s.episodeId && s.episodeId === currentEpisode.id) ||
              (!s.episodeId && currentAnime && s.animeId === currentAnime.id && Number(s.episodeNumber) === Number(currentEpisode.episodeNumber));
            if (!matchesEp) return;
            const t = Math.max(0, Math.min(duration, Number(s.timestamp) || 0));
            points.push({
              type: 'shot',
              id: s.id || '',
              time: t,
              note: String(s.note || '').trim(),
              imageUrl: String(s.imageUrl || s.dataUrl || '')
            });
          });
        }
      }

      return { duration, ranges, points };
    }

    function _sanitizeScrubImageSrc(url) {
      const raw = String(url || '').trim();
      if (!raw || /[\x00-\x1f\x7f]/.test(raw)) return '';
      if (/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/i.test(raw)) {
        return raw;
      }
      return sanitizeHttpOrLocalUrl(raw, '');
    }

    function jumpToScrubMarkerTime(timeSec) {
      if (typeof isPlayerScreenLocked !== 'undefined' && isPlayerScreenLocked) {
        if (typeof showScreenLockUnlockPill === 'function') showScreenLockUnlockPill();
        return;
      }
      if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return;
      hasResumedEpisode = true;
      pendingResumeTime = null;
      targetResumeTimestamp = 0;
      const preSeekSec = video.currentTime || 0;
      const t = Math.max(0, Math.min(video.duration, Number(timeSec) || 0));
      if (typeof captureSeekProtectionBeforeJump === 'function') {
        captureSeekProtectionBeforeJump(preSeekSec, t);
      }
      video.currentTime = t;
      updateProgressBar();
      updateTimeDisplay();
      showPlayerToast(`${formatTime(t)}`, 'pin');
    }

    function renderScrubMarkers() {
      const layer = document.getElementById('scrubMarkersLayer');
      if (!layer) return;
      const { duration, ranges, points } = getCurrentEpisodeScrubMarkers();
      if (!duration || duration <= 0) {
        layer.innerHTML = '';
        return;
      }
      const htmlParts = [];
      ranges.forEach(r => {
        const leftPct = Math.max(0, Math.min(100, (r.startTime / duration) * 100));
        const widthPct = Math.max(0.6, Math.min(100 - leftPct, ((r.endTime - r.startTime) / duration) * 100));
        htmlParts.push(
          `<span class="scrub-range-band ${r.type === 'ed' ? 'ed' : 'op'}" style="left:${leftPct.toFixed(2)}%;width:${widthPct.toFixed(2)}%;" title="${escapeHtmlStr(r.label)} (${formatTime(r.startTime)} - ${formatTime(r.endTime)})"></span>`
        );
      });
      points.forEach(p => {
        const leftPct = Math.max(0.5, Math.min(99.5, (p.time / duration) * 100));
        const shotLbl = t('player.marker_shot_label', { time: formatTime(p.time) });
        const noteLbl = t('player.marker_note_label', { time: formatTime(p.time) });
        const label = p.type === 'shot'
          ? `${shotLbl}${p.note ? ': ' + p.note : ''}`
          : `${noteLbl}: ${p.text}`;
        htmlParts.push(
          `<button type="button" class="scrub-marker-dot ${p.type === 'shot' ? 'shot' : 'note'}" data-marker-time="${Number(p.time.toFixed(3))}" data-marker-type="${p.type}" style="left:${leftPct.toFixed(2)}%;" onpointerdown="event.stopPropagation()" onclick="event.stopPropagation(); jumpToScrubMarkerTime(${Number(p.time.toFixed(3))})" aria-label="${escapeHtmlStr(label)}"></button>`
        );
      });
      const showGhostDot = !(typeof userSettings !== 'undefined' && userSettings?.player?.seekGuard?.showGhostMarker === false);
      if (showGhostDot && typeof seekGuardState !== 'undefined' && seekGuardState.savedAnchorSec !== null && Number.isFinite(seekGuardState.savedAnchorSec)) {
        const anchorSec = Math.max(0, Math.min(duration, Number(seekGuardState.savedAnchorSec)));
        const anchorPct = Math.max(0.5, Math.min(99.5, (anchorSec / duration) * 100));
        const anchorLabel = t('player.marker_anchor_return', { time: formatTime(anchorSec) });
        htmlParts.push(
          `<button type="button" class="scrub-marker-dot anchor" style="left:${anchorPct.toFixed(2)}%;" onpointerdown="event.stopPropagation()" onclick="event.stopPropagation(); undoAccidentalSeek(event)" title="${escapeHtmlStr(anchorLabel)}" aria-label="${escapeHtmlStr(anchorLabel)}"></button>`
        );
      }
      if (typeof abLoopState !== 'undefined' && abLoopState && abLoopState.aSec !== null && Number.isFinite(abLoopState.aSec)) {
        const aSec = Math.max(0, Math.min(duration, Number(abLoopState.aSec)));
        const aPct = Math.max(0, Math.min(100, (aSec / duration) * 100));
        if (abLoopState.bSec !== null && Number.isFinite(abLoopState.bSec) && abLoopState.bSec > aSec) {
          const bSec = Math.max(aSec, Math.min(duration, Number(abLoopState.bSec)));
          const bPct = Math.max(0, Math.min(100, (bSec / duration) * 100));
          htmlParts.push(`<div class="scrub-ab-band" style="left:${aPct.toFixed(2)}%;width:${Math.max(0.5, bPct - aPct).toFixed(2)}%;"></div>`);
          htmlParts.push(`<div class="scrub-ab-tick" style="left:${aPct.toFixed(2)}%;" title="A: ${formatTime(aSec)}">A</div>`);
          htmlParts.push(`<div class="scrub-ab-tick" style="left:${bPct.toFixed(2)}%;" title="B: ${formatTime(bSec)}">B</div>`);
        } else {
          htmlParts.push(`<div class="scrub-ab-tick" style="left:${aPct.toFixed(2)}%;" title="A: ${formatTime(aSec)}">A</div>`);
        }
      }
      layer.innerHTML = htmlParts.join('');
    }

    function _computeScrubPctFromEvent(e) {
      if (!scrubContainer) return 0;
      const rect = scrubContainer.getBoundingClientRect();
      const pt = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]) || e;
      const clientX = Number(pt.clientX);
      const clientY = Number(pt.clientY);
      const container = document.getElementById('playerContainer');
      let pct;
      if (container && container.classList.contains('ash-force-landscape')) {
        pct = rect.height > 0 ? ((clientY - rect.top) / rect.height) : 0;
      } else if (container && container.classList.contains('ash-force-landscape-reverse')) {
        pct = rect.height > 0 ? ((rect.bottom - clientY) / rect.height) : 0;
      } else {
        pct = rect.width > 0 ? ((clientX - rect.left) / rect.width) : 0;
      }
      return Math.min(1, Math.max(0, Number.isFinite(pct) ? pct : 0));
    }

    /* YouTube-style live scene preview: silent hidden 2nd <video> seeks to hovered second */
    const _scrubPreview = { video: null, src: '', cache: new Map(), pendingKey: null, pendingSec: 0, busy: false, lastPct: 0, gen: 0, snappedSec: null };

    function _hideScrubPreviewCanvas() {
      const cv = document.getElementById('scrubPreviewCanvas');
      if (cv) cv.classList.add('hidden');
    }

    function resetScrubPreview() {
      _scrubPreview.gen++;
      _scrubPreview.cache.clear();
      _scrubPreview.pendingKey = null;
      _scrubPreview.snappedSec = null;
      _scrubPreview.busy = false;
      _scrubPreview.src = '';
      if (_scrubPreview.video) {
        try {
          _scrubPreview.video.pause();
          _scrubPreview.video.removeAttribute('src');
          _scrubPreview.video.load();
        } catch (e) {}
      }
      _hideScrubPreviewCanvas();
    }

    function _getScrubPreviewVideo() {
      const src = (video && (video.currentSrc || video.src)) || '';
      if (!src) return null;
      if (!_scrubPreview.video) {
        const pv = document.createElement('video');
        pv.muted = true;
        pv.defaultMuted = true;
        pv.playsInline = true;
        pv.preload = 'metadata';
        pv.setAttribute('aria-hidden', 'true');
        pv.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-9999px;top:0;';
        pv.addEventListener('loadedmetadata', () => {
          if (_scrubPreview.pendingKey !== null && !_scrubPreview.cache.has(_scrubPreview.pendingKey)) {
            _processScrubPreviewQueue();
          }
        });
        pv.addEventListener('error', () => {
          _scrubPreview.busy = false;
          _scrubPreview.pendingKey = null;
          _hideScrubPreviewCanvas();
        });
        document.body.appendChild(pv);
        _scrubPreview.video = pv;
      }
      if (_scrubPreview.src !== src) {
        _scrubPreview.gen++;
        _scrubPreview.src = src;
        _scrubPreview.cache.clear();
        _scrubPreview.pendingKey = null;
        _scrubPreview.busy = false;
        _hideScrubPreviewCanvas();
        _scrubPreview.video.src = src;
        _scrubPreview.video.load();
      }
      return _scrubPreview.video;
    }

    function _repositionScrubTooltip(pct) {
      const hitArea = document.getElementById('scrubHitArea');
      const tooltip = document.getElementById('scrubHoverTooltip');
      if (!tooltip || tooltip.classList.contains('hidden')) return;
      const trackW = (scrubContainer && scrubContainer.offsetWidth) || (hitArea && hitArea.offsetWidth) || 300;
      const tipW = tooltip.offsetWidth || 120;
      const minPct = Math.min(50, ((tipW / 2 + 4) / Math.max(1, trackW)) * 100);
      const clampedPct = Math.max(minPct, Math.min(100 - minPct, pct * 100));
      tooltip.style.left = clampedPct.toFixed(1) + '%';
    }

    function _drawScrubPreviewFrame(frameCanvas) {
      const cv = document.getElementById('scrubPreviewCanvas');
      if (!cv || !frameCanvas) return;
      const ctx = cv.getContext('2d');
      ctx.drawImage(frameCanvas, 0, 0, cv.width, cv.height);
      cv.classList.remove('hidden');
      _repositionScrubTooltip(_scrubPreview.lastPct || 0);
    }

    function _processScrubPreviewQueue() {
      const pv = _scrubPreview.video;
      if (!pv || _scrubPreview.busy || _scrubPreview.pendingKey === null) return;
      if (pv.readyState < 1) return;
      const key = _scrubPreview.pendingKey;
      if (_scrubPreview.cache.has(key)) return;
      const gen = _scrubPreview.gen;
      _scrubPreview.busy = true;
      let finished = false;
      const done = (ok) => {
        if (finished) return;
        finished = true;
        pv.removeEventListener('seeked', onSeeked);
        pv.removeEventListener('error', onError);
        clearTimeout(timer);
        if (gen !== _scrubPreview.gen) return;
        if (ok && pv.videoWidth > 0) {
          try {
            const fc = document.createElement('canvas');
            fc.width = 240;
            fc.height = 135;
            fc.getContext('2d').drawImage(pv, 0, 0, fc.width, fc.height);
            _scrubPreview.cache.set(key, fc);
            while (_scrubPreview.cache.size > 50) {
              _scrubPreview.cache.delete(_scrubPreview.cache.keys().next().value);
            }
            if (_scrubPreview.pendingKey === key) _drawScrubPreviewFrame(fc);
          } catch (e) {}
        }
        _scrubPreview.busy = false;
        const next = _scrubPreview.pendingKey;
        if (next !== null && !_scrubPreview.cache.has(next)) {
          _processScrubPreviewQueue();
        }
      };
      const onSeeked = () => done(true);
      const onError = () => done(false);
      const timer = setTimeout(() => done(false), 1500);
      pv.addEventListener('seeked', onSeeked);
      pv.addEventListener('error', onError);
      try {
        pv.currentTime = _scrubPreview.pendingSec;
      } catch (e) {
        done(false);
      }
    }

    function requestScrubPreviewFrame(sec, duration) {
      const pv = _getScrubPreviewVideo();
      if (!pv) return;
      const maxSec = Math.max(0, (Number(duration) || 0) - 0.5);
      const bucketSec = Math.min(maxSec, Math.max(0, Math.round(sec / 2) * 2));
      const key = Math.round(bucketSec);
      _scrubPreview.pendingKey = key;
      _scrubPreview.pendingSec = bucketSec;
      const cached = _scrubPreview.cache.get(key);
      if (cached) {
        _drawScrubPreviewFrame(cached);
        return;
      }
      _processScrubPreviewQueue();
    }

    function initScrubMarkerHoverPreview() {
      const hitArea = document.getElementById('scrubHitArea');
      const tooltip = document.getElementById('scrubHoverTooltip');
      if (!hitArea || !tooltip || hitArea.dataset.scrubHoverBound === '1') return;
      hitArea.dataset.scrubHoverBound = '1';

      const updateTooltip = (e) => {
        const { duration, ranges, points } = getCurrentEpisodeScrubMarkers();
        if (!duration || duration <= 0) {
          tooltip.classList.add('hidden');
          return;
        }
        const pct = _computeScrubPctFromEvent(e);
        _scrubPreview.lastPct = pct;
        const hoverSec = pct * duration;
        const threshold = Math.max(6, duration * 0.016);
        const snapEnabled = !(typeof userSettings !== 'undefined' && userSettings?.player?.scrubPreview?.snapMarkers === false);

        let nearestPoint = null;
        let nearestDist = threshold;
        const directDot = (e && e.target && typeof e.target.closest === 'function')
          ? e.target.closest('.scrub-marker-dot[data-marker-time]')
          : null;
        if (directDot) {
          const directTime = Number(directDot.getAttribute('data-marker-time'));
          const directType = directDot.getAttribute('data-marker-type') || '';
          nearestPoint = points.find(p => p.type === directType && Math.abs(p.time - directTime) < 0.05) || null;
        }
        if (!nearestPoint) {
          const allHoverPoints = [...points];
          const showGhostDot = !(typeof userSettings !== 'undefined' && userSettings?.player?.seekGuard?.showGhostMarker === false);
          if (showGhostDot && typeof seekGuardState !== 'undefined' && seekGuardState.savedAnchorSec !== null && Number.isFinite(seekGuardState.savedAnchorSec)) {
            allHoverPoints.push({
              type: 'anchor',
              time: Math.max(0, Math.min(duration, Number(seekGuardState.savedAnchorSec)))
            });
          }
          allHoverPoints.forEach(p => {
            const d = Math.abs(p.time - hoverSec);
            if (d <= nearestDist) {
              nearestDist = d;
              nearestPoint = p;
            }
          });
        }

        const isSnappedMarker = Boolean(snapEnabled && nearestPoint && (nearestPoint.type === 'shot' || nearestPoint.type === 'note'));
        const displaySec = isSnappedMarker ? Math.max(0, Math.min(duration, nearestPoint.time)) : hoverSec;
        const displayPct = isSnappedMarker ? Math.max(0, Math.min(1, displaySec / duration)) : pct;
        _scrubPreview.snappedSec = isSnappedMarker ? displaySec : null;

        const activeRange = ranges.find(r => displaySec >= r.startTime && displaySec <= r.endTime) || null;

        let inner = `<div class="flex items-center justify-center gap-1.5 font-mono text-[11px] font-bold text-white"><span>${formatTime(displaySec)}</span>`;
        if (activeRange) {
          const badgeCls = activeRange.type === 'ed'
            ? 'bg-amber-950/80 border-amber-700/70 text-amber-300'
            : 'bg-accent-subtle border-accent-subtle text-accent';
          inner += `<span class="px-1.5 py-0 rounded border text-[9px] font-semibold ${badgeCls}">${escapeHtmlStr(activeRange.label)}</span>`;
        }
        inner += '</div>';

        const isShotHover = Boolean(nearestPoint && nearestPoint.type === 'shot');
        const shotThumb = isShotHover ? _sanitizeScrubImageSrc(nearestPoint.imageUrl) : '';
        if (isShotHover) {
          const altTxt = t('player.marker_shot_alt');
          const fallbackTxt = t('player.marker_shot_dot', { time: formatTime(nearestPoint.time) });
          inner += `<div class="mt-1.5 space-y-1 text-left">`;
          if (shotThumb) {
            inner += `<img src="${escapeHtmlStr(shotThumb)}" alt="${escapeHtmlStr(altTxt)}" class="w-36 h-20 object-cover rounded-lg border border-zinc-700 bg-black">`;
          }
          inner += `<div class="text-[10px] text-emerald-300 font-medium truncate max-w-[160px]">${renderIcon('camera', 'w-3.5 h-3.5')} ${escapeHtmlStr(nearestPoint.note || fallbackTxt)}</div></div>`;
        } else if (nearestPoint && nearestPoint.type === 'anchor') {
          const anchorTxt = t('player.marker_anchor_pos', { time: formatTime(nearestPoint.time) });
          inner += `<div class="mt-1 text-[10px] text-rose-300 font-semibold">${renderIcon('undo', 'w-3.5 h-3.5')} ${escapeHtmlStr(anchorTxt)}</div>`;
        } else if (nearestPoint && nearestPoint.type === 'note') {
          inner += `<div class="mt-1 text-[10px] text-amber-300 max-w-[200px] whitespace-normal leading-snug">${renderIcon('edit', 'w-3.5 h-3.5')} ${escapeHtmlStr(nearestPoint.text.slice(0, 90))}</div>`;
        }

        tooltip.classList.remove('hidden');
        const bodyEl = document.getElementById('scrubTooltipBody');
        if (bodyEl) bodyEl.innerHTML = inner; else tooltip.innerHTML = inner;

        const previewMode = (typeof userSettings !== 'undefined' && userSettings?.player?.scrubPreview?.mode) || 'smart';
        let disableLivePreview = isShotHover && Boolean(shotThumb);
        if (previewMode === 'off') {
          disableLivePreview = true;
        } else if (previewMode !== 'always') {
          disableLivePreview = disableLivePreview
            || Boolean(typeof isOnBatteryPower !== 'undefined' && isOnBatteryPower)
            || (e && e.pointerType === 'touch');
        }
        if (disableLivePreview) {
          _scrubPreview.pendingKey = null;
          _hideScrubPreviewCanvas();
        } else {
          requestScrubPreviewFrame(displaySec, duration);
        }
        _repositionScrubTooltip(displayPct);
      };

      const hideTooltip = () => {
        _scrubPreview.pendingKey = null;
        _scrubPreview.snappedSec = null;
        tooltip.classList.add('hidden');
      };

      hitArea.addEventListener('pointermove', updateTooltip, { passive: true });
      hitArea.addEventListener('pointerdown', updateTooltip, { passive: true });
      hitArea.addEventListener('pointerleave', hideTooltip, { passive: true });
      hitArea.addEventListener('pointercancel', hideTooltip, { passive: true });
      hitArea.addEventListener('pointerup', (e) => {
        if (e.pointerType === 'touch') hideTooltip();
      }, { passive: true });
    }

    /* =========================================================================
     * 4. TOUCH DOUBLE-TAP SEEK, DESKTOP DBLCLICK FULLSCREEN, FRAME STEPPING
     * ========================================================================= */
    const _doubleTapFeedbackTimers = { left: null, right: null };
    const _doubleTapAccum = { side: null, total: 0, ts: 0 };

    function flashDoubleTapFeedback(side, deltaSec) {
      const now = Date.now();
      const step = Math.max(1, Math.abs(Number(deltaSec) || 10));
      if (_doubleTapAccum.side === side && (now - _doubleTapAccum.ts) < 900) {
        _doubleTapAccum.total += step;
      } else {
        _doubleTapAccum.side = side;
        _doubleTapAccum.total = step;
      }
      _doubleTapAccum.ts = now;

      const el = document.getElementById(side === 'left' ? 'doubleTapFeedbackLeft' : 'doubleTapFeedbackRight');
      const txt = document.getElementById(side === 'left' ? 'doubleTapFeedbackLeftText' : 'doubleTapFeedbackRightText');
      if (!el || !txt) return;
      txt.textContent = t('player.dtap_sec', { sec: _doubleTapAccum.total });
      el.classList.add('active');
      if (_doubleTapFeedbackTimers[side]) clearTimeout(_doubleTapFeedbackTimers[side]);
      _doubleTapFeedbackTimers[side] = setTimeout(() => {
        el.classList.remove('active');
        _doubleTapFeedbackTimers[side] = null;
      }, 650);
    }

    function initPlayerDoubleTapAndDblClick() {
      const container = document.getElementById('playerContainer');
      const surfaces = [document.getElementById('mainVideo'), document.getElementById('centerPlayOverlay')].filter(Boolean);
      if (!container || surfaces.length === 0) return;

      const isIgnoredTarget = (target) => {
        if (!target || typeof target.closest !== 'function') return false;
        return Boolean(target.closest('#centerPlayIcon, #playerControls, #aniSkipFloatBtn, #upNextEarlyCard, #autoAdvanceOverlay, #sleepWarningBanner, #toolsPopover, #subtitlePopover, #capturePopover, #seekUndoFloatPill, #screenLockUnlockPill'));
      };

      let lastTap = { time: 0, x: 0, y: 0 };

      surfaces.forEach(surface => {
        if (surface.dataset.dtapBound === '1') return;
        surface.dataset.dtapBound = '1';

        // Desktop Double-Click -> Fullscreen Toggle (never triggered by mobile touch double-tap)
        surface.addEventListener('dblclick', (e) => {
          if (isIgnoredTarget(e.target)) return;
          if (typeof isPlayerScreenLocked !== 'undefined' && isPlayerScreenLocked) {
            e.preventDefault();
            if (typeof showScreenLockUnlockPill === 'function') showScreenLockUnlockPill();
            return;
          }
          if (Date.now() - lastTouchDoubleTapTs < 600 || Date.now() - lastTouchSurfaceTs < 600) return;
          if (e.sourceCapabilities && e.sourceCapabilities.firesTouchEvents) return;
          if (_pendingSurfaceTapTimer) {
            clearTimeout(_pendingSurfaceTapTimer);
            _pendingSurfaceTapTimer = null;
          }
          e.preventDefault();
          toggleFullscreen();
        });

        // Mobile Touch Double-Tap -> Left/Right Seek, Center Play/Pause
        surface.addEventListener('touchend', (e) => {
          if (isIgnoredTarget(e.target)) return;
          if (typeof isPlayerScreenLocked !== 'undefined' && isPlayerScreenLocked) {
            if (e.cancelable) e.preventDefault();
            if (typeof showScreenLockUnlockPill === 'function') showScreenLockUnlockPill();
            return;
          }
          if (!e.changedTouches || e.changedTouches.length !== 1) return;
          const touch = e.changedTouches[0];
          const now = Date.now();
          lastTouchSurfaceTs = now;
          const dt = now - lastTap.time;
          const dist = Math.hypot(touch.clientX - lastTap.x, touch.clientY - lastTap.y);

          if (dt > 0 && dt < 320 && dist < 68) {
            lastTap.time = 0;
            lastTouchDoubleTapTs = now;
            if (_pendingSurfaceTapTimer) {
              clearTimeout(_pendingSurfaceTapTimer);
              _pendingSurfaceTapTimer = null;
            }
            if (e.cancelable) e.preventDefault();

            const rect = container.getBoundingClientRect();
            let relX = 0.5;
            if (container.classList.contains('ash-force-landscape')) {
              relX = rect.height > 0 ? (touch.clientY - rect.top) / rect.height : 0.5;
            } else if (container.classList.contains('ash-force-landscape-reverse')) {
              relX = rect.height > 0 ? (rect.bottom - touch.clientY) / rect.height : 0.5;
            } else {
              relX = rect.width > 0 ? (touch.clientX - rect.left) / rect.width : 0.5;
            }
            if (userSettings?.player?.screenLock?.touchDoubleTapSeek === false) {
              return;
            }
            const step = Number(userSettings?.player?.skipStepSeconds) || 10;
            if (relX < 0.35) {
              skipTime(-step);
              flashDoubleTapFeedback('left', step);
            } else if (relX > 0.65) {
              skipTime(step);
              flashDoubleTapFeedback('right', step);
            } else {
              togglePlay();
            }
          } else {
            lastTap = { time: now, x: touch.clientX, y: touch.clientY };
          }
        }, { passive: false });
      });
    }

    function stepVideoFrame(direction) {
      if (!video || !Number.isFinite(video.duration) || video.duration <= 0) {
        showPlayerToast(t('player.video_not_ready'));
        return;
      }
      const dir = Number(direction) >= 0 ? 1 : -1;
      if (!video.paused) {
        try { video.pause(); } catch (_) {}
      }
      const frameDuration = 1 / 24;
      const target = Math.min(video.duration, Math.max(0, (video.currentTime || 0) + dir * frameDuration));
      hasResumedEpisode = true;
      pendingResumeTime = null;
      targetResumeTimestamp = 0;
      video.currentTime = target;
      updateProgressBar();
      updateTimeDisplay();
      const msPart = String(Math.floor((target % 1) * 100)).padStart(2, '0');
      showPlayerToast(t('player.frame_step_toast', { step: dir > 0 ? '+1' : '-1', time: formatTime(target), ms: msPart }), 'skipNext');
    }

    /* =========================================================================
     * 5. PICTURE-IN-PICTURE (PiP) & VIDEO / NIGHT WARM FILTERS
     * ========================================================================= */
    function _getVideoFiltersConfig() {
      if (!userSettings.player) userSettings.player = {};
      if (!userSettings.player.videoFilters || typeof userSettings.player.videoFilters !== 'object') {
        userSettings.player.videoFilters = { nightWarm: false, brightness: 100, contrast: 100, saturate: 100 };
      }
      const f = userSettings.player.videoFilters;
      f.nightWarm = Boolean(f.nightWarm);
      const bNum = Number(f.brightness);
      const cNum = Number(f.contrast);
      const sNum = Number(f.saturate);
      f.brightness = Number.isFinite(bNum) ? Math.max(50, Math.min(150, Math.round(bNum))) : 100;
      f.contrast = Number.isFinite(cNum) ? Math.max(50, Math.min(150, Math.round(cNum))) : 100;
      f.saturate = Number.isFinite(sNum) ? Math.max(0, Math.min(180, Math.round(sNum))) : 100;
      return f;
    }

    function buildVideoCssFilterString(cfg) {
      const nightWarm = Boolean(cfg && cfg.nightWarm);
      const bNum = Number(cfg?.brightness);
      const cNum = Number(cfg?.contrast);
      const sNum = Number(cfg?.saturate);
      const brightness = Number.isFinite(bNum) ? Math.max(50, Math.min(150, Math.round(bNum))) : 100;
      const contrast = Number.isFinite(cNum) ? Math.max(50, Math.min(150, Math.round(cNum))) : 100;
      const saturate = Number.isFinite(sNum) ? Math.max(0, Math.min(180, Math.round(sNum))) : 100;
      if (!nightWarm && brightness === 100 && contrast === 100 && saturate === 100) {
        return 'none';
      }
      const effBright = nightWarm ? Math.max(45, Math.round(brightness * 0.94)) : brightness;
      const parts = [];
      if (effBright !== 100) parts.push(`brightness(${effBright}%)`);
      if (contrast !== 100) parts.push(`contrast(${contrast}%)`);
      if (saturate !== 100) parts.push(`saturate(${saturate}%)`);
      if (nightWarm) parts.push('sepia(24%) hue-rotate(-6deg)');
      return parts.length > 0 ? parts.join(' ') : 'none';
    }

    function syncVideoFilterControlsUI() {
      const f = _getVideoFiltersConfig();
      const nightChk = document.getElementById('videoNightModeToggle');
      const bSlider = document.getElementById('videoBrightnessSlider');
      const cSlider = document.getElementById('videoContrastSlider');
      const sSlider = document.getElementById('videoSaturateSlider');
      const bInput = document.getElementById('videoBrightnessInput');
      const cInput = document.getElementById('videoContrastInput');
      const sInput = document.getElementById('videoSaturateInput');
      const bVal = document.getElementById('videoBrightnessVal');
      const cVal = document.getElementById('videoContrastVal');
      const sVal = document.getElementById('videoSaturateVal');
      if (nightChk) nightChk.checked = f.nightWarm;
      if (bSlider) bSlider.value = String(f.brightness);
      if (cSlider) cSlider.value = String(f.contrast);
      if (sSlider) sSlider.value = String(f.saturate);
      if (bInput) bInput.value = String(f.brightness);
      if (cInput) cInput.value = String(f.contrast);
      if (sInput) sInput.value = String(f.saturate);
      if (bVal) bVal.textContent = `${f.brightness}%`;
      if (cVal) cVal.textContent = `${f.contrast}%`;
      if (sVal) sVal.textContent = `${f.saturate}%`;
      if (typeof renderGlobalSettingsModalUI === 'function') renderGlobalSettingsModalUI();
    }

    function setSingleVideoFilter(key, rawValue) {
      const bounds = {
        brightness: [50, 150],
        contrast: [50, 150],
        saturate: [0, 180]
      };
      const range = bounds[key];
      if (!range) return;
      const f = _getVideoFiltersConfig();
      const parsed = parseFloat(rawValue);
      f[key] = Number.isFinite(parsed)
        ? Math.max(range[0], Math.min(range[1], Math.round(parsed)))
        : 100;
      syncVideoFilterControlsUI();
      applyVideoFilters();
      saveUserSettings();
    }

    function applyVideoFilters() {
      const f = _getVideoFiltersConfig();
      const filterStr = buildVideoCssFilterString(f);
      if (video) {
        video.style.filter = filterStr === 'none' ? '' : filterStr;
      }
      const tint = document.getElementById('videoNightTintOverlay');
      if (tint) {
        tint.style.opacity = f.nightWarm ? '1' : '0';
      }
      updateToolsActiveBadge();
    }

    /* =========================================================================
     * PRO PLAYER COMFORT PACK: WEBAUDIO BOOST, A-B SCENE LOOP, ASPECT / ZOOM
     * ========================================================================= */
    const _ashAudioBoostGraph = {
      ctx: null,
      source: null,
      gain: null,
      attachedVideo: null
    };

    function _ensureWebAudioBoostGraph() {
      if (!video) return false;
      if (_ashAudioBoostGraph.attachedVideo === video && _ashAudioBoostGraph.gain && _ashAudioBoostGraph.ctx) {
        if (_ashAudioBoostGraph.ctx.state === 'suspended') {
          _ashAudioBoostGraph.ctx.resume().catch(() => {});
        }
        return true;
      }
      if (_ashAudioBoostGraph.attachedVideo && _ashAudioBoostGraph.attachedVideo !== video) {
        return false;
      }
      const srcStr = String(video.currentSrc || video.src || '');
      const isLocalOrSameOrigin = !srcStr || srcStr.startsWith(window.location.origin) || srcStr.startsWith('blob:') || srcStr.startsWith('data:') || srcStr.startsWith('/');
      if (!isLocalOrSameOrigin && !_ashAudioBoostGraph.attachedVideo) {
        return false;
      }
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return false;
      try {
        const ctx = _ashAudioBoostGraph.ctx || new AudioCtx();
        const source = _ashAudioBoostGraph.source || ctx.createMediaElementSource(video);
        const gain = _ashAudioBoostGraph.gain || ctx.createGain();
        if (!_ashAudioBoostGraph.attachedVideo) {
          source.connect(gain);
          gain.connect(ctx.destination);
        }
        _ashAudioBoostGraph.ctx = ctx;
        _ashAudioBoostGraph.source = source;
        _ashAudioBoostGraph.gain = gain;
        _ashAudioBoostGraph.attachedVideo = video;
        if (!window.__ashAudioBoostPagehideBound && typeof window.addEventListener === 'function') {
          window.__ashAudioBoostPagehideBound = true;
          window.addEventListener('pagehide', () => {
            if (_ashAudioBoostGraph.ctx && typeof _ashAudioBoostGraph.ctx.close === 'function') {
              try {
                _ashAudioBoostGraph.ctx.close().catch(() => {});
              } catch (_) {}
            }
            _ashAudioBoostGraph.ctx = null;
            _ashAudioBoostGraph.source = null;
            _ashAudioBoostGraph.gain = null;
            _ashAudioBoostGraph.attachedVideo = null;
          });
        }
        if (ctx.state === 'suspended') {
          ctx.resume().catch(() => {});
        }
        return true;
      } catch (err) {
        console.warn('WebAudio boost graph unavailable:', err);
        return false;
      }
    }

    function _applyVolumeBoostGain(pct) {
      const clamped = Math.max(100, Math.min(200, Math.round(Number(pct) || 100)));
      if (clamped > 100 || _ashAudioBoostGraph.attachedVideo === video) {
        if (_ensureWebAudioBoostGraph() && _ashAudioBoostGraph.gain) {
          const targetGain = clamped / 100;
          const gainParam = _ashAudioBoostGraph.gain.gain;
          const ctx = _ashAudioBoostGraph.ctx;
          if (ctx && typeof gainParam.setTargetAtTime === 'function') {
            try {
              gainParam.setTargetAtTime(targetGain, ctx.currentTime, 0.02);
              return;
            } catch (_) {}
          }
          gainParam.value = targetGain;
        }
      }
    }

    function setVolumeBoostPercent(rawPct, persist = true) {
      const clamped = Math.max(100, Math.min(200, Math.round((Number(rawPct) || 100) / 10) * 10));
      if (!userSettings.player) userSettings.player = {};
      userSettings.player.volumeBoostPercent = clamped;
      _applyVolumeBoostGain(clamped);
      syncComfortToolsUI();
      updateToolsActiveBadge();
      if (persist && typeof saveUserSettings === 'function') saveUserSettings();
    }

    function cycleVolumeBoostToggle() {
      const cur = Number(userSettings?.player?.volumeBoostPercent || 100);
      const next = cur >= 150 ? 100 : 150;
      setVolumeBoostPercent(next, true);
      showPlayerToast(t('player.boost_toast', { pct: next }), 'volume');
    }

    function setAbLoopPoint(which) {
      if (!video || !Number.isFinite(video.currentTime)) return;
      if (typeof abLoopState === 'undefined') return;
      const nowSec = Math.max(0, Math.round(video.currentTime * 10) / 10);
      if (which === 'a') {
        abLoopState.aSec = nowSec;
        if (abLoopState.bSec !== null && abLoopState.bSec <= nowSec + 0.4) {
          abLoopState.bSec = null;
          abLoopState.enabled = false;
        }
        showPlayerToast(t('player.ab_a_set', { time: formatTime(nowSec) }));
      } else if (which === 'b') {
        if (abLoopState.aSec === null) {
          abLoopState.aSec = Math.max(0, nowSec - 5);
        }
        if (nowSec <= abLoopState.aSec + 0.4) {
          showPlayerToast(t('player.ab_b_after_a'));
          return;
        }
        abLoopState.bSec = nowSec;
        abLoopState.enabled = true;
        showPlayerToast(t('player.ab_active', { a: formatTime(abLoopState.aSec), b: formatTime(nowSec) }));
      }
      updateAbLoopUI();
      renderScrubMarkers();
      updateToolsActiveBadge();
    }

    function cycleAbLoopStep() {
      if (typeof abLoopState === 'undefined') return;
      if (abLoopState.aSec === null) {
        setAbLoopPoint('a');
      } else if (abLoopState.bSec === null || !abLoopState.enabled) {
        setAbLoopPoint('b');
      } else {
        clearAbLoop(false);
      }
    }

    function clearAbLoop(silent = false) {
      if (typeof abLoopState === 'undefined') return;
      const wasActive = abLoopState.aSec !== null || abLoopState.bSec !== null || abLoopState.enabled;
      abLoopState.aSec = null;
      abLoopState.bSec = null;
      abLoopState.enabled = false;
      updateAbLoopUI();
      if (typeof renderScrubMarkers === 'function') renderScrubMarkers();
      updateToolsActiveBadge();
      if (!silent && wasActive) {
        showPlayerToast(t('player.ab_cleared'));
      }
    }

    function checkAbLoopPlaybackTick() {
      if (typeof abLoopState === 'undefined' || !abLoopState.enabled || !video || video.paused) return;
      if (abLoopState.aSec === null || abLoopState.bSec === null) return;
      if (abLoopState.bSec <= abLoopState.aSec + 0.4) return;
      if (video.currentTime >= abLoopState.bSec) {
        if (typeof seekGuardState !== 'undefined' && seekGuardState) {
          seekGuardState.steadyAnchorSec = abLoopState.aSec;
          seekGuardState.lastObservedVideoSec = abLoopState.aSec;
          seekGuardState.steadyStartWallTs = Date.now();
        }
        video.currentTime = abLoopState.aSec;
      }
    }

    function updateAbLoopUI() {
      if (typeof abLoopState === 'undefined') return;
      const statusEl = document.getElementById('toolsAbLoopStatus');
      const btnA = document.getElementById('toolsAbSetABtn');
      const btnB = document.getElementById('toolsAbSetBBtn');
      if (statusEl) {
        if (abLoopState.enabled && abLoopState.aSec !== null && abLoopState.bSec !== null) {
          statusEl.textContent = `${formatTime(abLoopState.aSec)} → ${formatTime(abLoopState.bSec)}`;
          statusEl.className = 'font-mono text-[10px] text-accent font-semibold';
        } else if (abLoopState.aSec !== null) {
          statusEl.textContent = `A: ${formatTime(abLoopState.aSec)}`;
          statusEl.className = 'font-mono text-[10px] text-zinc-200';
        } else {
          statusEl.textContent = t('player.sleep_status_off');
          statusEl.className = 'font-mono text-[10px] text-zinc-400';
        }
      }
      if (btnA) {
        const hasA = abLoopState.aSec !== null;
        btnA.classList.toggle('border-accent', hasA);
        btnA.classList.toggle('text-accent', hasA);
      }
      if (btnB) {
        const hasB = Boolean(abLoopState.enabled && abLoopState.bSec !== null);
        btnB.classList.toggle('border-accent', hasB);
        btnB.classList.toggle('text-accent', hasB);
      }
    }

    function applyVideoAspectMode() {
      if (!video) return;
      const mode = String(userSettings?.player?.aspectMode || 'contain');
      if (mode === 'cover') {
        video.style.objectFit = 'cover';
        video.style.transform = '';
      } else if (mode === 'zoom115') {
        video.style.objectFit = 'contain';
        video.style.transform = 'scale(1.15)';
      } else {
        video.style.objectFit = 'contain';
        video.style.transform = '';
      }
    }

    function setVideoAspectMode(mode, persist = true) {
      const normalized = ['contain', 'cover', 'zoom115'].includes(mode) ? mode : 'contain';
      if (!userSettings.player) userSettings.player = {};
      userSettings.player.aspectMode = normalized;
      applyVideoAspectMode();
      syncComfortToolsUI();
      updateToolsActiveBadge();
      if (persist && typeof saveUserSettings === 'function') saveUserSettings();
    }

    function cycleVideoAspectMode() {
      const order = ['contain', 'cover', 'zoom115'];
      const labels = {
        contain: t('player.aspect_contain'),
        cover: t('player.aspect_cover'),
        zoom115: t('player.aspect_zoom115')
      };
      const cur = String(userSettings?.player?.aspectMode || 'contain');
      const next = order[(order.indexOf(cur) + 1) % order.length];
      setVideoAspectMode(next, true);
      showPlayerToast(t('player.aspect_toast', { label: labels[next] }));
    }

    function syncComfortToolsUI() {
      const boostPct = Math.max(100, Math.min(200, Number(userSettings?.player?.volumeBoostPercent || 100)));
      const slider = document.getElementById('toolsVolumeBoostSlider');
      const valEl = document.getElementById('toolsVolumeBoostVal');
      if (slider) slider.value = String(boostPct);
      if (valEl) valEl.textContent = `%${boostPct}`;
      document.querySelectorAll('.tools-boost-btn').forEach(btn => {
        const active = Number(btn.dataset.boostPct || 100) === boostPct;
        btn.classList.toggle('bg-accent', active);
        btn.classList.toggle('text-zinc-950', active);
        btn.classList.toggle('font-bold', active);
        btn.classList.toggle('border-accent', active);
        btn.classList.toggle('bg-zinc-900', !active);
        btn.classList.toggle('border-zinc-800', !active);
        btn.classList.toggle('text-zinc-300', !active);
      });
      const aspectMode = String(userSettings?.player?.aspectMode || 'contain');
      document.querySelectorAll('.tools-aspect-btn').forEach(btn => {
        const active = btn.dataset.aspectMode === aspectMode;
        btn.classList.toggle('bg-accent', active);
        btn.classList.toggle('text-zinc-950', active);
        btn.classList.toggle('font-bold', active);
        btn.classList.toggle('border-accent', active);
        btn.classList.toggle('bg-zinc-900', !active);
        btn.classList.toggle('border-zinc-800', !active);
        btn.classList.toggle('text-zinc-300', !active);
      });
      updateAbLoopUI();
    }

    function applyLoadedPlayerComfortSettings() {
      // Do NOT attach WebAudio AudioContext on page load before a user gesture;
      // the saved volumeBoostPercent is applied lazily on the first 'play' or slider action.
      applyVideoAspectMode();
      syncComfortToolsUI();
      updateToolsActiveBadge();
    }

    function updateVideoFilterFromUI() {
      const f = _getVideoFiltersConfig();
      const nightChk = document.getElementById('videoNightModeToggle');
      const bSlider = document.getElementById('videoBrightnessSlider');
      const cSlider = document.getElementById('videoContrastSlider');
      const sSlider = document.getElementById('videoSaturateSlider');
      if (nightChk) f.nightWarm = Boolean(nightChk.checked);
      if (bSlider) f.brightness = Math.max(50, Math.min(150, Number(bSlider.value) || 100));
      if (cSlider) f.contrast = Math.max(50, Math.min(150, Number(cSlider.value) || 100));
      if (sSlider) f.saturate = Math.max(0, Math.min(180, Number(sSlider.value)));
      syncVideoFilterControlsUI();
      applyVideoFilters();
      saveUserSettings();
    }

    function resetVideoFilters() {
      userSettings.player.videoFilters = { nightWarm: false, brightness: 100, contrast: 100, saturate: 100 };
      syncVideoFilterControlsUI();
      applyVideoFilters();
      saveUserSettings();
      showPlayerToast(t('player.filters_reset_toast'), 'palette');
    }

    function updatePipButtonUI(isActive) {
      const btn = document.getElementById('toolsPipBtn');
      const lbl = document.getElementById('toolsPipBtnLabel');
      if (!btn || !lbl) return;
      const supported = Boolean(
        (document.pictureInPictureEnabled && video && typeof video.requestPictureInPicture === 'function') ||
        (video && typeof video.webkitSetPresentationMode === 'function')
      );
      if (!supported) {
        lbl.textContent = t('player.pip_unsupported_lbl');
        btn.classList.add('opacity-60');
        return;
      }
      btn.classList.remove('opacity-60');
      lbl.textContent = t(isActive ? 'player.pip_exit_lbl' : 'player.pip_enter_lbl');
    }

    async function togglePictureInPicture() {
      if (!video) return;
      if (video.readyState < 1) {
        showPlayerToast(t('player.pip_wait_video'));
        return;
      }
      try {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
          updatePipButtonUI(false);
          return;
        }
        if (document.pictureInPictureEnabled && typeof video.requestPictureInPicture === 'function') {
          await video.requestPictureInPicture();
          updatePipButtonUI(true);
          closeToolsPopover();
          return;
        }
        if (typeof video.webkitSetPresentationMode === 'function') {
          const nextMode = video.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture';
          video.webkitSetPresentationMode(nextMode);
          updatePipButtonUI(nextMode === 'picture-in-picture');
          closeToolsPopover();
          return;
        }
        showFloatingToast(t('player.pip_unsupported_toast'));
      } catch (err) {
        showFloatingToast(t('player.pip_err_toast', { error: err?.message || t('player.pip_browser_limit') }));
      }
    }
    /* =========================================================================
     * 7. ACCIDENTAL SEEK PROTECTION (ANCHOR + UNDO PILL + GHOST MARKER) & SCREEN LOCK
     * ========================================================================= */
    let isPlayerScreenLocked = false;

    const seekGuardState = {
      steadyAnchorSec: null,
      steadyStartWallTs: 0,
      lastObservedVideoSec: null,
      savedAnchorSec: null,
      anchorCreatedAt: 0,
      hasSettledSinceJump: false,
      pillTimer: null,
      lastBlockedScrubTs: 0,
      lastPointerSeekHandledAt: 0,
      lastTouchScrubTs: 0,
      LARGE_SEEK_THRESHOLD_SEC: 15,
      PANIC_LOCK_WINDOW_MS: 15000,
      STEADY_PLAY_COMMIT_MS: 4000,
      PILL_DURATION_MS: 8000,
      TOUCH_WAKE_GUARD_MS: 420
    };

    const _screenLockState = {
      pillTimer: null,
      holdInterval: null,
      holdStartTs: 0,
      lastTapTs: 0,
      HOLD_DURATION_MS: 600,
      DOUBLE_TAP_WINDOW_MS: 380,
      PILL_AUTO_HIDE_MS: 3000
    };

    function resetSeekGuardForEpisode() {
      if (seekGuardState.pillTimer) {
        clearTimeout(seekGuardState.pillTimer);
        seekGuardState.pillTimer = null;
      }
      seekGuardState.steadyAnchorSec = null;
      seekGuardState.steadyStartWallTs = 0;
      seekGuardState.lastObservedVideoSec = null;
      seekGuardState.savedAnchorSec = null;
      seekGuardState.anchorCreatedAt = 0;
      seekGuardState.hasSettledSinceJump = false;
      seekGuardState.lastBlockedScrubTs = 0;
      seekGuardState.lastPointerSeekHandledAt = 0;
      const pill = document.getElementById('seekUndoFloatPill');
      if (pill) pill.classList.add('hidden');
      if (typeof renderScrubMarkers === 'function') renderScrubMarkers();
    }

    function showSeekUndoPill(anchorSec) {
      const pill = document.getElementById('seekUndoFloatPill');
      const lbl = document.getElementById('seekUndoTimeLabel');
      if (lbl) lbl.textContent = t('player.undo_pill_label', { time: formatTime(anchorSec) });
      if (pill) pill.classList.remove('hidden');
      if (seekGuardState.pillTimer) {
        clearTimeout(seekGuardState.pillTimer);
      }
      seekGuardState.pillTimer = setTimeout(() => {
        seekGuardState.pillTimer = null;
        const p = document.getElementById('seekUndoFloatPill');
        if (p) p.classList.add('hidden');
      }, seekGuardState.PILL_DURATION_MS);
    }

    function dismissSeekUndoPill(event) {
      if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
      if (seekGuardState.pillTimer) {
        clearTimeout(seekGuardState.pillTimer);
        seekGuardState.pillTimer = null;
      }
      const pill = document.getElementById('seekUndoFloatPill');
      if (pill) pill.classList.add('hidden');
    }

    function updateSteadyPlaybackAnchor(currentTime, nowMs = Date.now()) {
      const curSec = Number(currentTime);
      if (!Number.isFinite(curSec) || curSec < 0) return;
      if (typeof video !== 'undefined' && video) {
        if (video.seeking || video.ended || video.paused) return;
      }
      if (typeof hasResumedEpisode !== 'undefined' && !hasResumedEpisode && typeof pendingResumeTime === 'number' && pendingResumeTime > 0) {
        return;
      }
      if (typeof targetResumeTimestamp === 'number' && targetResumeTimestamp >= 10.0 && curSec < 5.0 && (nowMs - (typeof resumeInitiatedTime === 'number' ? resumeInitiatedTime : 0)) < 3500) {
        return;
      }
      if (seekGuardState.lastObservedVideoSec === null || seekGuardState.steadyStartWallTs <= 0) {
        seekGuardState.lastObservedVideoSec = curSec;
        seekGuardState.steadyStartWallTs = nowMs;
        if (seekGuardState.steadyAnchorSec === null) {
          seekGuardState.steadyAnchorSec = curSec;
        }
        return;
      }
      const deltaSec = curSec - seekGuardState.lastObservedVideoSec;
      if (deltaSec >= -0.2 && deltaSec <= 5.0) {
        seekGuardState.lastObservedVideoSec = curSec;
        if ((nowMs - seekGuardState.steadyStartWallTs) >= seekGuardState.STEADY_PLAY_COMMIT_MS && deltaSec > 0) {
          seekGuardState.steadyAnchorSec = curSec;
          if (seekGuardState.savedAnchorSec !== null && Math.abs(curSec - seekGuardState.savedAnchorSec) >= 5) {
            seekGuardState.hasSettledSinceJump = true;
          }
        }
      } else {
        const jumpFrom = (seekGuardState.steadyAnchorSec !== null) ? seekGuardState.steadyAnchorSec : seekGuardState.lastObservedVideoSec;
        if (jumpFrom !== null && Math.abs(curSec - jumpFrom) >= seekGuardState.LARGE_SEEK_THRESHOLD_SEC) {
          captureSeekProtectionBeforeJump(jumpFrom, curSec, nowMs);
        }
        seekGuardState.lastObservedVideoSec = curSec;
        seekGuardState.steadyStartWallTs = nowMs;
      }
    }

    function captureSeekProtectionBeforeJump(fromSec, toSec, nowMs = Date.now()) {
      if (typeof syncSeekGuardAndLockFromSettings === 'function') syncSeekGuardAndLockFromSettings();
      if (typeof userSettings !== 'undefined' && userSettings?.player?.seekGuard?.enabled === false) {
        return false;
      }
      const fromNum = Number(fromSec);
      const toNum = Number(toSec);
      if (!Number.isFinite(fromNum) || !Number.isFinite(toNum) || fromNum < 0 || toNum < 0) return false;

      if (seekGuardState.savedAnchorSec !== null) {
        const inPanicWindow = (nowMs - seekGuardState.anchorCreatedAt) < seekGuardState.PANIC_LOCK_WINDOW_MS;
        if (!seekGuardState.hasSettledSinceJump || inPanicWindow) {
          // Preserve the original steady watching spot across panic clicks
          seekGuardState.steadyAnchorSec = toNum;
          seekGuardState.lastObservedVideoSec = toNum;
          seekGuardState.steadyStartWallTs = nowMs;
          seekGuardState.hasSettledSinceJump = false;
          if (Math.abs(toNum - seekGuardState.savedAnchorSec) >= 5) {
            showSeekUndoPill(seekGuardState.savedAnchorSec);
          }
          return true;
        }
      }

      const candidateAnchor = (seekGuardState.steadyAnchorSec !== null) ? seekGuardState.steadyAnchorSec : fromNum;
      const distFromCandidate = Math.abs(toNum - candidateAnchor);
      const distFromImmediate = Math.abs(toNum - fromNum);
      if (distFromCandidate < seekGuardState.LARGE_SEEK_THRESHOLD_SEC && distFromImmediate < seekGuardState.LARGE_SEEK_THRESHOLD_SEC) {
        return false;
      }
      const chosenAnchor = (distFromCandidate >= seekGuardState.LARGE_SEEK_THRESHOLD_SEC) ? candidateAnchor : fromNum;
      seekGuardState.savedAnchorSec = chosenAnchor;
      seekGuardState.anchorCreatedAt = nowMs;
      seekGuardState.hasSettledSinceJump = false;
      seekGuardState.steadyAnchorSec = toNum;
      seekGuardState.lastObservedVideoSec = toNum;
      seekGuardState.steadyStartWallTs = nowMs;
      showSeekUndoPill(chosenAnchor);
      if (typeof renderScrubMarkers === 'function') renderScrubMarkers();
      return true;
    }

    function undoAccidentalSeek(event) {
      if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
      if (isPlayerScreenLocked) {
        showScreenLockUnlockPill();
        return false;
      }
      if (seekGuardState.savedAnchorSec === null || !Number.isFinite(seekGuardState.savedAnchorSec)) {
        if (typeof showPlayerToast === 'function') showPlayerToast(t('player.undo_none_toast'));
        return false;
      }
      if (typeof hasResumedEpisode !== 'undefined') hasResumedEpisode = true;
      if (typeof pendingResumeTime !== 'undefined') pendingResumeTime = null;
      if (typeof targetResumeTimestamp !== 'undefined') targetResumeTimestamp = 0;

      const maxDur = (typeof video !== 'undefined' && video && Number.isFinite(video.duration) && video.duration > 0) ? video.duration : Infinity;
      const restoreSec = Math.min(maxDur, Math.max(0, Number(seekGuardState.savedAnchorSec)));
      if (seekGuardState.pillTimer) {
        clearTimeout(seekGuardState.pillTimer);
        seekGuardState.pillTimer = null;
      }
      const pill = document.getElementById('seekUndoFloatPill');
      if (pill) pill.classList.add('hidden');

      seekGuardState.savedAnchorSec = null;
      seekGuardState.anchorCreatedAt = 0;
      seekGuardState.hasSettledSinceJump = false;
      seekGuardState.steadyAnchorSec = restoreSec;
      seekGuardState.lastObservedVideoSec = restoreSec;
      seekGuardState.steadyStartWallTs = Date.now();

      if (typeof video !== 'undefined' && video) {
        video.currentTime = restoreSec;
      }
      if (typeof updateProgressBar === 'function') updateProgressBar();
      if (typeof updateTimeDisplay === 'function') updateTimeDisplay();
      if (typeof renderScrubMarkers === 'function') renderScrubMarkers();
      if (typeof showPlayerToast === 'function') {
        showPlayerToast(t('player.undo_done_toast', { time: formatTime(restoreSec) }), 'undo');
      }
      return true;
    }

    function shouldBlockAccidentalScrubSeek(e, nowMs = Date.now()) {
      if (typeof syncSeekGuardAndLockFromSettings === 'function') syncSeekGuardAndLockFromSettings();
      if (isPlayerScreenLocked) {
        showScreenLockUnlockPill();
        return true;
      }
      if (typeof userSettings !== 'undefined' && userSettings?.player?.screenLock?.mobileHiddenBarGuard === false) {
        return false;
      }
      if (e && e.pointerType === 'touch') {
        seekGuardState.lastTouchScrubTs = nowMs;
      }
      const isTouchEvent = Boolean(
        (e && (e.pointerType === 'touch' || (e.type && String(e.type).startsWith('touch')) || (e.sourceCapabilities && e.sourceCapabilities.firesTouchEvents))) ||
        (typeof isMobileTouchViewport === 'function' && isMobileTouchViewport()) ||
        ((nowMs - seekGuardState.lastTouchScrubTs) < 600)
      );
      const controlsVisible = (typeof arePlayerControlsVisible === 'function') ? arePlayerControlsVisible() : true;
      if (!controlsVisible) {
        seekGuardState.lastBlockedScrubTs = nowMs;
        if (typeof wakePlayerControls === 'function') wakePlayerControls();
        return true;
      }
      const lastWakeTs = (typeof lastControlsWakeFromHiddenTs === 'number') ? lastControlsWakeFromHiddenTs : 0;
      if (isTouchEvent && lastWakeTs > 0 && (nowMs - lastWakeTs) < seekGuardState.TOUCH_WAKE_GUARD_MS) {
        seekGuardState.lastBlockedScrubTs = nowMs;
        return true;
      }
      if ((nowMs - seekGuardState.lastBlockedScrubTs) < 450) {
        return true;
      }
      return false;
    }

    function showScreenLockUnlockPill() {
      if (!isPlayerScreenLocked) return;
      const container = document.getElementById('playerContainer');
      if (container && container.classList) container.classList.add('ash-lock-hint-visible');
      const pill = document.getElementById('screenLockUnlockPill');
      if (pill) pill.classList.remove('hidden');
      if (_screenLockState.pillTimer) {
        clearTimeout(_screenLockState.pillTimer);
      }
      if (_screenLockState.holdStartTs > 0) return;
      _screenLockState.pillTimer = setTimeout(() => {
        _screenLockState.pillTimer = null;
        if (isPlayerScreenLocked && _screenLockState.holdStartTs === 0) {
          const p = document.getElementById('screenLockUnlockPill');
          if (p) p.classList.add('hidden');
          const c = document.getElementById('playerContainer');
          if (c && c.classList) c.classList.remove('ash-lock-hint-visible');
        }
      }, _screenLockState.PILL_AUTO_HIDE_MS);
    }

    function triggerScreenLockHoldEnd() {
      if (_screenLockState.holdInterval) {
        clearInterval(_screenLockState.holdInterval);
        _screenLockState.holdInterval = null;
      }
      _screenLockState.holdStartTs = 0;
      const fill = document.getElementById('screenLockHoldFill');
      if (fill && fill.style) fill.style.width = '0%';
      if (isPlayerScreenLocked) showScreenLockUnlockPill();
    }

    function triggerScreenLockHoldStart(nowMs = Date.now()) {
      if (!isPlayerScreenLocked) return;
      if (typeof syncSeekGuardAndLockFromSettings === 'function') syncSeekGuardAndLockFromSettings();
      const unlockMode = (typeof userSettings !== 'undefined' && userSettings?.player?.screenLock?.unlockMode) || 'both';
      if (unlockMode === 'double_tap' || unlockMode === 'single_tap') {
        showScreenLockUnlockPill();
        return;
      }
      if (_screenLockState.holdInterval) {
        clearInterval(_screenLockState.holdInterval);
        _screenLockState.holdInterval = null;
      }
      if (_screenLockState.pillTimer) {
        clearTimeout(_screenLockState.pillTimer);
        _screenLockState.pillTimer = null;
      }
      _screenLockState.holdStartTs = nowMs;
      const pill = document.getElementById('screenLockUnlockPill');
      if (pill) pill.classList.remove('hidden');
      const fill = document.getElementById('screenLockHoldFill');
      if (fill && fill.style) fill.style.width = '5%';
      _screenLockState.holdInterval = setInterval(() => {
        if (!isPlayerScreenLocked || _screenLockState.holdStartTs <= 0) {
          triggerScreenLockHoldEnd();
          return;
        }
        const elapsed = Date.now() - _screenLockState.holdStartTs;
        const pct = Math.min(100, Math.round((elapsed / _screenLockState.HOLD_DURATION_MS) * 100));
        const fillEl = document.getElementById('screenLockHoldFill');
        if (fillEl && fillEl.style) fillEl.style.width = pct + '%';
        if (elapsed >= _screenLockState.HOLD_DURATION_MS) {
          togglePlayerScreenLock(false);
        }
      }, 40);
    }

    function handleScreenLockUnlockTap(nowMs = Date.now()) {
      if (!isPlayerScreenLocked) return false;
      if (typeof syncSeekGuardAndLockFromSettings === 'function') syncSeekGuardAndLockFromSettings();
      const unlockMode = (typeof userSettings !== 'undefined' && userSettings?.player?.screenLock?.unlockMode) || 'both';
      showScreenLockUnlockPill();
      if (unlockMode === 'single_tap') {
        _screenLockState.lastTapTs = 0;
        togglePlayerScreenLock(false);
        return true;
      }
      if (unlockMode === 'hold') {
        return false;
      }
      if (_screenLockState.lastTapTs > 0 && (nowMs - _screenLockState.lastTapTs) <= _screenLockState.DOUBLE_TAP_WINDOW_MS) {
        _screenLockState.lastTapTs = 0;
        togglePlayerScreenLock(false);
        return true;
      }
      _screenLockState.lastTapTs = nowMs;
      return false;
    }

    function togglePlayerScreenLock(forceLock, event, silent = false) {
      if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
      if (typeof syncSeekGuardAndLockFromSettings === 'function') syncSeekGuardAndLockFromSettings();
      const next = (typeof forceLock === 'boolean') ? forceLock : !isPlayerScreenLocked;
      isPlayerScreenLocked = next;

      const container = document.getElementById('playerContainer');
      if (container && container.classList) {
        container.classList.toggle('ash-screen-locked', next);
      }
      const btn = document.getElementById('screenLockBtn');
      if (btn) {
        btn.setAttribute('aria-pressed', next ? 'true' : 'false');
        if (btn.classList) btn.classList.toggle('text-amber-300', next);
      }

      if (next) {
        if (typeof closeSubtitlePopover === 'function') closeSubtitlePopover();
        if (typeof closeCapturePopover === 'function') closeCapturePopover();
        if (typeof closeToolsPopover === 'function') closeToolsPopover();
        if (typeof closePlayerSettingsPopover === 'function') closePlayerSettingsPopover();
        const tip = document.getElementById('scrubHoverTooltip');
        if (tip && tip.classList) tip.classList.add('hidden');
        const undoPill = document.getElementById('seekUndoFloatPill');
        if (undoPill && undoPill.classList) undoPill.classList.add('hidden');
        if (typeof hidePlayerControls === 'function') hidePlayerControls();
        if (!silent) {
          showScreenLockUnlockPill();
          if (typeof showPlayerToast === 'function') {
            showPlayerToast(t('player.locked_toast'), 'lock');
          }
        }
      } else {
        triggerScreenLockHoldEnd();
        _screenLockState.lastTapTs = 0;
        if (_screenLockState.pillTimer) {
          clearTimeout(_screenLockState.pillTimer);
          _screenLockState.pillTimer = null;
        }
        const unlockPill = document.getElementById('screenLockUnlockPill');
        if (unlockPill && unlockPill.classList) unlockPill.classList.add('hidden');
        if (container && container.classList) container.classList.remove('ash-lock-hint-visible');
        if (!silent) {
          if (typeof wakePlayerControls === 'function') wakePlayerControls();
          if (typeof showPlayerToast === 'function') showPlayerToast(t('player.unlocked_toast'), 'unlock');
        }
      }
      if (typeof syncAlcheireAiDrawerHandleVisibility === 'function') {
        syncAlcheireAiDrawerHandleVisibility();
      }
      return isPlayerScreenLocked;
    }

    function initScreenLockUnlockInteractions() {
      const pill = document.getElementById('screenLockUnlockPill');
      const btn = document.getElementById('screenLockUnlockBtn');
      if (pill && pill.dataset && pill.dataset.lockWrapBound !== '1') {
        pill.dataset.lockWrapBound = '1';
        ['pointerdown', 'touchend'].forEach(evt => {
          pill.addEventListener(evt, (e) => {
            if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
          }, { passive: true });
        });
      }
      if (!btn || (btn.dataset && btn.dataset.lockBound === '1')) return;
      if (btn.dataset) btn.dataset.lockBound = '1';
      btn.addEventListener('pointerdown', (e) => {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        triggerScreenLockHoldStart();
      });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach(evt => {
        btn.addEventListener(evt, (e) => {
          if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
          triggerScreenLockHoldEnd();
        });
      });
      btn.addEventListener('click', (e) => {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        handleScreenLockUnlockTap();
      });
    }

    /* =========================================================================
     * 8. LAYERED PLAYER SETTINGS POPOVER ('Ayarlar') & BAR CUSTOMIZER
     * ========================================================================= */
    let _activePlayerSettingsLayer = 'root';

    const DEFAULT_PLAYER_CONTROL_BAR = {
      showPrevNext: true,
      showSkipButtons: true,
      showSkipOpening: false,
      showSpeedSelect: false,
      showSubtitleBtn: false,
      showCaptureBtn: true,
      showToolsBtn: true,
      showScreenLockBtn: true,
      showRotateBtn: true,
      showTheaterBtn: true
    };

    function _ensurePlayerSettingsSchema() {
      if (typeof userSettings === 'undefined' || !userSettings) return {};
      if (!userSettings.player || typeof userSettings.player !== 'object') userSettings.player = {};
      const p = userSettings.player;
      if (!Number.isFinite(Number(p.opSkipSeconds))) p.opSkipSeconds = 85;
      p.opSkipSeconds = Math.max(10, Math.min(300, Math.round(Number(p.opSkipSeconds))));
      if (typeof p.showFloatingAniSkip !== 'boolean') p.showFloatingAniSkip = true;
      if (!Number.isFinite(Number(p.controlsIdleHideSeconds))) p.controlsIdleHideSeconds = 2.5;
      p.controlsIdleHideSeconds = Math.max(1, Math.min(30, Math.round(Number(p.controlsIdleHideSeconds) * 10) / 10));
      if (!['sm', 'md', 'lg', 'xl'].includes(p.subScale)) {
        p.subScale = (typeof currentSubScale !== 'undefined' && ['sm', 'md', 'lg', 'xl'].includes(currentSubScale)) ? currentSubScale : 'md';
      }

      if (!p.seekGuard || typeof p.seekGuard !== 'object') p.seekGuard = {};
      const sg = p.seekGuard;
      if (typeof sg.enabled !== 'boolean') sg.enabled = true;
      sg.thresholdSec = Number.isFinite(Number(sg.thresholdSec)) ? Math.max(5, Math.min(120, Math.round(Number(sg.thresholdSec)))) : 15;
      sg.pillDurationSec = Number.isFinite(Number(sg.pillDurationSec)) ? Math.max(3, Math.min(30, Math.round(Number(sg.pillDurationSec)))) : 8;
      sg.panicWindowSec = Number.isFinite(Number(sg.panicWindowSec)) ? Math.max(5, Math.min(60, Math.round(Number(sg.panicWindowSec)))) : 15;
      if (typeof sg.showGhostMarker !== 'boolean') sg.showGhostMarker = true;

      if (!p.screenLock || typeof p.screenLock !== 'object') p.screenLock = {};
      const sl = p.screenLock;
      if (!['both', 'hold', 'double_tap', 'single_tap'].includes(sl.unlockMode)) sl.unlockMode = 'both';
      sl.holdDurationSec = Number.isFinite(Number(sl.holdDurationSec)) ? Math.max(0.2, Math.min(3.0, Math.round(Number(sl.holdDurationSec) * 10) / 10)) : 0.6;
      if (typeof sl.mobileHiddenBarGuard !== 'boolean') sl.mobileHiddenBarGuard = true;
      sl.touchWakeGuardMs = Number.isFinite(Number(sl.touchWakeGuardMs)) ? Math.max(0, Math.min(1500, Math.round(Number(sl.touchWakeGuardMs)))) : 420;
      if (typeof sl.touchDoubleTapSeek !== 'boolean') sl.touchDoubleTapSeek = true;

      if (!p.scrubPreview || typeof p.scrubPreview !== 'object') p.scrubPreview = {};
      const sp = p.scrubPreview;
      if (!['smart', 'always', 'off'].includes(sp.mode)) sp.mode = 'smart';
      if (typeof sp.showOpEdBands !== 'boolean') sp.showOpEdBands = true;
      if (typeof sp.showNoteShotDots !== 'boolean') sp.showNoteShotDots = true;
      if (typeof sp.snapMarkers !== 'boolean') sp.snapMarkers = true;

      if (!p.controlBar || typeof p.controlBar !== 'object') p.controlBar = {};
      Object.entries(DEFAULT_PLAYER_CONTROL_BAR).forEach(([k, defVal]) => {
        if (typeof p.controlBar[k] !== 'boolean') p.controlBar[k] = defVal;
      });
      return p;
    }

    function syncSeekGuardAndLockFromSettings() {
      const p = _ensurePlayerSettingsSchema();
      if (!p || !p.seekGuard || !p.screenLock) return;
      seekGuardState.LARGE_SEEK_THRESHOLD_SEC = p.seekGuard.thresholdSec;
      seekGuardState.PILL_DURATION_MS = p.seekGuard.pillDurationSec * 1000;
      seekGuardState.PANIC_LOCK_WINDOW_MS = p.seekGuard.panicWindowSec * 1000;
      seekGuardState.TOUCH_WAKE_GUARD_MS = p.screenLock.touchWakeGuardMs;
      _screenLockState.HOLD_DURATION_MS = Math.round(p.screenLock.holdDurationSec * 1000);

      const lockLbl = document.getElementById('screenLockUnlockLabel');
      if (lockLbl) {
        const mode = p.screenLock.unlockMode;
        const holdSec = p.screenLock.holdDurationSec;
        if (mode === 'hold') {
          lockLbl.textContent = t('player.lock_lbl_hold', { sec: holdSec });
        } else if (mode === 'double_tap') {
          lockLbl.textContent = t('player.lock_lbl_dtap');
        } else if (mode === 'single_tap') {
          lockLbl.textContent = t('player.lock_lbl_stap');
        } else {
          lockLbl.textContent = holdSec === 0.6
            ? t('player.lock_lbl_both_default')
            : t('player.lock_lbl_both_custom', { sec: holdSec });
        }
      }
    }

    function applyPlayerControlBarVisibility() {
      const p = _ensurePlayerSettingsSchema();
      const cb = (p && p.controlBar) || DEFAULT_PLAYER_CONTROL_BAR;
      const mappings = [
        ['prevEpBtn', cb.showPrevNext],
        ['nextEpBtn', cb.showPrevNext],
        ['rewindSkipBtn', cb.showSkipButtons],
        ['forwardSkipBtn', cb.showSkipButtons],
        ['skipOpeningBtn', cb.showSkipOpening],
        ['speedSelectWrap', cb.showSpeedSelect],
        ['subtitleMenuWrap', cb.showSubtitleBtn],
        ['captureMenuWrap', cb.showCaptureBtn],
        ['toolsMenuWrap', cb.showToolsBtn],
        ['screenLockBtn', cb.showScreenLockBtn],
        ['rotateScreenBtn', cb.showRotateBtn],
        ['theaterBtn', cb.showTheaterBtn]
      ];
      mappings.forEach(([id, visible]) => {
        const el = document.getElementById(id);
        if (el && el.classList) {
          el.classList.toggle('ash-bar-item-hidden', !visible);
        }
      });
      syncPlayerControlBarLayout();
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(syncPlayerControlBarLayout);
      }
    }

    const _PLAYER_BAR_OVERFLOW_CANDIDATES = [
      { id: 'rotateScreenBtn', key: 'showRotateBtn', labelKey: 'player.bar_rotate', icon: 'refresh', action: () => cyclePlayerOrientation() },
      { id: 'theaterBtn', key: 'showTheaterBtn', labelKey: 'settings.kb_theater', icon: 'tv', desktopOnly: true, action: () => toggleTheaterMode() },
      { id: 'screenLockBtn', key: 'showScreenLockBtn', labelKey: 'settings.kb_screen_lock', icon: 'lock', action: (ev) => togglePlayerScreenLock(true, ev) },
      { id: 'skipOpeningBtn', key: 'showSkipOpening', labelKey: 'player.bar_skip_op', icon: 'skipNext', action: () => skipOpening() },
      { id: 'speedSelectWrap', key: 'showSpeedSelect', labelKey: 'player.bar_speed', icon: 'zap', action: () => { togglePlayerSettingsPopover(); openPlayerSettingsLayer('playback'); } },
      { id: 'subtitleMenuWrap', key: 'showSubtitleBtn', labelKey: 'player.sub_btn', icon: 'subtitles', action: (ev) => toggleSubtitlePopover(ev) },
      { id: 'captureMenuWrap', key: 'showCaptureBtn', labelKey: 'watch.capture_btn', icon: 'camera', action: (ev) => toggleCapturePopover(ev) },
      { id: 'toolsMenuWrap', key: 'showToolsBtn', labelKey: 'watch.tools_btn', icon: 'sliders', action: (ev) => toggleToolsPopover(ev) },
      { id: 'prevEpBtn', key: 'showPrevNext', labelKey: 'settings.kb_prev_ep', icon: 'skipBack', action: () => playAdjacentEpisode(-1) },
      { id: 'nextEpBtn', key: 'showPrevNext', labelKey: 'settings.kb_next_ep', icon: 'skipNext', action: () => playAdjacentEpisode(1) },
      { id: 'muteBtn', key: null, labelKey: 'settings.kb_mute', icon: 'volume', mobileOnlyOverflow: true, action: () => toggleMute() }
    ];
    let _overflowedPlayerBarItems = [];

    function renderPlayerBarOverflowMenu() {
      const listEl = document.getElementById('playerBarOverflowList');
      if (!listEl) return;
      listEl.innerHTML = '';
      if (!_overflowedPlayerBarItems.length) return;
      _overflowedPlayerBarItems.forEach(item => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'w-full min-h-[34px] px-2.5 py-1.5 rounded-lg hover:bg-white/[0.08] text-xs font-medium text-zinc-200 hover:text-white flex items-center gap-2 transition text-left';
        const labelText = (typeof t === 'function') ? t(item.labelKey) : item.labelKey;
        const icoHtml = (typeof renderIcon === 'function') ? renderIcon(item.icon || 'sliders', 'w-3.5 h-3.5 text-zinc-400 shrink-0') : '';
        btn.innerHTML = `${icoHtml}<span class="truncate">${escapeHtmlStr(labelText)}</span>`;
        btn.onclick = (ev) => {
          if (ev) ev.stopPropagation();
          closePlayerBarOverflowPopover();
          if (typeof item.action === 'function') item.action(ev);
        };
        listEl.appendChild(btn);
      });
    }

    function syncPlayerControlBarLayout() {
      const controls = document.getElementById('playerControls');
      const row = document.getElementById('playerControlsRow');
      const leftGroup = document.getElementById('playerControlsLeftGroup');
      const rightGroup = document.getElementById('playerControlsRightGroup');
      const overflowWrap = document.getElementById('playerBarOverflowWrap');
      if (!controls || !row || !overflowWrap) return;

      _PLAYER_BAR_OVERFLOW_CANDIDATES.forEach(item => {
        const el = document.getElementById(item.id);
        if (el && el.classList) el.classList.remove('ash-bar-overflowed');
      });
      controls.classList.remove('ash-bar-compact');
      _overflowedPlayerBarItems = [];

      const p = _ensurePlayerSettingsSchema();
      const cb = (p && p.controlBar) || DEFAULT_PLAYER_CONTROL_BAR;
      const vw = (typeof window !== 'undefined' && Number.isFinite(Number(window.innerWidth))) ? Number(window.innerWidth) : 1280;
      const isMobile = vw < 640;

      if (isMobile) {
        _PLAYER_BAR_OVERFLOW_CANDIDATES.forEach(item => {
          if (item.desktopOnly) return;
          if (!item.key || cb[item.key] || item.id === 'captureMenuWrap' || item.id === 'toolsMenuWrap' || item.id === 'screenLockBtn' || item.id === 'subtitleMenuWrap') {
            _overflowedPlayerBarItems.push(item);
          }
        });
        overflowWrap.classList.toggle('ash-bar-item-hidden', _overflowedPlayerBarItems.length === 0);
        if (row.clientWidth > 0 && row.scrollWidth > row.clientWidth + 2) {
          controls.classList.add('ash-bar-compact');
        }
        renderPlayerBarOverflowMenu();
        return;
      }

      overflowWrap.classList.add('ash-bar-item-hidden');
      if (row.clientWidth <= 0) {
        renderPlayerBarOverflowMenu();
        return;
      }

      const rowOverflows = () => {
        if (row.scrollWidth > row.clientWidth + 2) return true;
        if (leftGroup && rightGroup && typeof leftGroup.getBoundingClientRect === 'function' && typeof rightGroup.getBoundingClientRect === 'function') {
          const lr = leftGroup.getBoundingClientRect();
          const rr = rightGroup.getBoundingClientRect();
          if (lr.width > 0 && rr.width > 0 && lr.right > rr.left - 2) return true;
        }
        return false;
      };

      if (rowOverflows()) {
        controls.classList.add('ash-bar-compact');
      }

      if (rowOverflows()) {
        overflowWrap.classList.remove('ash-bar-item-hidden');
        for (let i = 0; i < _PLAYER_BAR_OVERFLOW_CANDIDATES.length; i++) {
          const item = _PLAYER_BAR_OVERFLOW_CANDIDATES[i];
          if (item.mobileOnlyOverflow) continue;
          const el = document.getElementById(item.id);
          if (!el || el.classList.contains('ash-bar-item-hidden')) continue;
          if (typeof getComputedStyle === 'function' && getComputedStyle(el).display === 'none') continue;
          el.classList.add('ash-bar-overflowed');
          _overflowedPlayerBarItems.push(item);
          if (!rowOverflows()) break;
        }
        if (_overflowedPlayerBarItems.length === 0) {
          overflowWrap.classList.add('ash-bar-item-hidden');
        }
      }
      renderPlayerBarOverflowMenu();
    }

    function togglePlayerBarOverflowPopover(e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      if (typeof closeSubtitlePopover === 'function') closeSubtitlePopover();
      if (typeof closeCapturePopover === 'function') closeCapturePopover();
      if (typeof closeToolsPopover === 'function') closeToolsPopover();
      if (typeof closePlayerSettingsPopover === 'function') closePlayerSettingsPopover();
      const pop = document.getElementById('playerBarOverflowPopover');
      const btn = document.getElementById('playerBarOverflowBtn');
      if (!pop) return;
      const wasHidden = pop.classList.contains('hidden');
      if (wasHidden) {
        renderPlayerBarOverflowMenu();
        _mountPlayerPopover('playerBarOverflowPopover');
        if (btn) btn.setAttribute('aria-expanded', 'true');
        if (typeof wakePlayerControls === 'function') wakePlayerControls();
      } else {
        _unmountPlayerPopover('playerBarOverflowPopover');
        if (btn) btn.setAttribute('aria-expanded', 'false');
        if (typeof wakePlayerControls === 'function') wakePlayerControls();
      }
    }

    function closePlayerBarOverflowPopover() {
      const pop = document.getElementById('playerBarOverflowPopover');
      const btn = document.getElementById('playerBarOverflowBtn');
      const wasOpen = Boolean(pop && !pop.classList.contains('hidden'));
      _unmountPlayerPopover('playerBarOverflowPopover');
      if (btn) btn.setAttribute('aria-expanded', 'false');
      if (wasOpen && typeof wakePlayerControls === 'function') wakePlayerControls();
    }

    function openPlayerSettingsLayer(layerName = 'root') {
      const allowed = ['root', 'playback', 'subtitle', 'seekguard', 'screenlock', 'scrub', 'barbtns'];
      _activePlayerSettingsLayer = allowed.includes(layerName) ? layerName : 'root';
      allowed.forEach(name => {
        const el = document.getElementById('psetLayer_' + name);
        if (el && el.classList) {
          el.classList.toggle('hidden', name !== _activePlayerSettingsLayer);
        }
      });
      renderPlayerSettingsUI();
    }

    function togglePlayerSettingsPopover(e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      if (typeof closeSubtitlePopover === 'function') closeSubtitlePopover();
      if (typeof closeCapturePopover === 'function') closeCapturePopover();
      if (typeof closeToolsPopover === 'function') closeToolsPopover();
      if (typeof closePlayerBarOverflowPopover === 'function') closePlayerBarOverflowPopover();
      const pop = document.getElementById('playerSettingsPopover');
      const btn = document.getElementById('playerSettingsBtn');
      if (!pop) return;
      const wasHidden = pop.classList.contains('hidden');
      if (wasHidden) {
        openPlayerSettingsLayer('root');
        _mountPlayerPopover('playerSettingsPopover');
        if (btn) btn.setAttribute('aria-expanded', 'true');
        if (typeof wakePlayerControls === 'function') wakePlayerControls();
      } else {
        _unmountPlayerPopover('playerSettingsPopover');
        if (btn) btn.setAttribute('aria-expanded', 'false');
        if (typeof wakePlayerControls === 'function') wakePlayerControls();
      }
    }

    function closePlayerSettingsPopover() {
      const pop = document.getElementById('playerSettingsPopover');
      const btn = document.getElementById('playerSettingsBtn');
      const wasOpen = Boolean(pop && !pop.classList.contains('hidden'));
      _unmountPlayerPopover('playerSettingsPopover');
      if (btn) btn.setAttribute('aria-expanded', 'false');
      if (wasOpen && typeof wakePlayerControls === 'function') wakePlayerControls();
    }

    function renderPlayerSettingsUI() {
      const p = _ensurePlayerSettingsSchema();
      if (!p) return;

      const scaleLabels = {
        sm: t('player.sub_scale_sm'),
        md: t('player.sub_scale_md'),
        lg: t('player.sub_scale_lg'),
        xl: t('player.sub_scale_xl')
      };
      const activeScale = (typeof currentSubScale !== 'undefined') ? currentSubScale : (p.subScale || 'md');
      const activeOffset = (typeof currentSubOffsetSec !== 'undefined') ? Number(currentSubOffsetSec || 0) : 0;
      const curSpeed = Math.min(1.0, Math.max(0.25, parseFloat(p.defaultSpeed) || 1.0));
      const curSkip = Number(p.skipStepSeconds) || 10;
      const secUnit = t('settings.sum_sec_unit');

      // Root summaries
      const sumPlay = document.getElementById('psetSummaryPlayback');
      if (sumPlay) sumPlay.textContent = `${curSpeed.toFixed(curSpeed === 0.75 ? 2 : 1)}x • ${curSkip}${secUnit}`;
      const sumSub = document.getElementById('psetSummarySubtitle');
      if (sumSub) sumSub.textContent = `${scaleLabels[activeScale] || scaleLabels.md} • ${(activeOffset > 0 ? '+' : '') + activeOffset.toFixed(1)}s`;
      const sumSG = document.getElementById('psetSummarySeekGuard');
      if (sumSG) sumSG.textContent = p.seekGuard.enabled ? `${t('settings.sum_on')} • ≥${p.seekGuard.thresholdSec}${secUnit}` : t('settings.sum_off');
      const lockModeShort = {
        both: t('player.lock_mode_both'),
        hold: t('player.lock_mode_hold'),
        double_tap: t('player.lock_mode_dtap'),
        single_tap: t('player.lock_mode_stap')
      };
      const sumSL = document.getElementById('psetSummaryScreenLock');
      if (sumSL) sumSL.textContent = `${lockModeShort[p.screenLock.unlockMode] || lockModeShort.both} • ${p.screenLock.holdDurationSec}s`;
      const scrubModeShort = {
        smart: t('player.scrub_smart'),
        always: t('player.scrub_always'),
        off: t('player.scrub_off')
      };
      const sumScrub = document.getElementById('psetSummaryScrub');
      if (sumScrub) sumScrub.textContent = `${scrubModeShort[p.scrubPreview.mode] || scrubModeShort.smart} • ${p.controlsIdleHideSeconds}${secUnit}`;
      const visibleBarCount = Object.values(p.controlBar).filter(Boolean).length;
      const totalBarCount = Object.keys(p.controlBar).length;
      const sumBar = document.getElementById('psetSummaryBarBtns');
      if (sumBar) sumBar.textContent = t('player.pset_bar_visible', { vis: visibleBarCount, tot: totalBarCount });

      // Layer 1: Playback
      document.querySelectorAll('.pset-speed-btn').forEach(btn => {
        const s = parseFloat(btn.getAttribute('data-pset-speed'));
        const isAct = Math.abs(s - curSpeed) < 0.05;
        btn.className = isAct
          ? 'pset-speed-btn py-1 rounded border border-accent bg-accent-subtle text-accent text-[10px] font-mono font-bold'
          : 'pset-speed-btn py-1 rounded bg-zinc-900 border border-zinc-800 hover:border-zinc-600 text-[10px] font-mono text-zinc-300';
      });
      document.querySelectorAll('.pset-skip-btn').forEach(btn => {
        const s = parseInt(btn.getAttribute('data-pset-skip'), 10);
        const isAct = s === curSkip;
        btn.className = isAct
          ? 'pset-skip-btn py-1 rounded border border-accent bg-accent-subtle text-accent text-[10px] font-mono font-bold'
          : 'pset-skip-btn py-1 rounded bg-zinc-900 border border-zinc-800 hover:border-zinc-600 text-[10px] font-mono text-zinc-300';
      });
      const skipInp = document.getElementById('psetSkipStepInput');
      if (skipInp) skipInp.value = String(curSkip);
      const opInp = document.getElementById('psetOpSkipInput');
      if (opInp) opInp.value = String(p.opSkipSeconds);
      const aniTog = document.getElementById('psetShowAniSkipToggle');
      if (aniTog) aniTog.checked = p.showFloatingAniSkip !== false;
      const nextTog = document.getElementById('psetAutoPlayNextToggle');
      if (nextTog) nextTog.checked = p.autoPlayNext !== false;
      const resTog = document.getElementById('psetAutoResumeToggle');
      if (resTog) resTog.checked = p.autoResume !== false;

      // Layer 2: Subtitle
      const subTrackSel = document.getElementById('psetSubTrackSelect');
      const psetSubDlWrap = document.getElementById('psetSubDownloadWrap');
      const psetSubDlLink = document.getElementById('psetSubDownloadLink');
      if (subTrackSel) {
        const tracks = (typeof video !== 'undefined' && video && video.textTracks) ? Array.from(video.textTracks) : [];
        const subMeta = (typeof currentEpisode !== 'undefined' && Array.isArray(currentEpisode?.subtitles)) ? currentEpisode.subtitles : [];
        if (tracks.length === 0) {
          subTrackSel.innerHTML = `<option value="-1">${escapeHtmlStr(t('player.pset_no_subs'))}</option>`;
          subTrackSel.value = '-1';
          if (psetSubDlWrap) psetSubDlWrap.classList.add('hidden');
        } else {
          let activeTrackIdx = -1;
          tracks.forEach((tr, i) => {
            if (tr.mode === 'showing') activeTrackIdx = i;
          });
          const opts = tracks.map((tr, i) => {
            const label = escapeHtmlStr(tr.label || tr.language || t('player.sub_track_num', { num: i + 1 }));
            return `<option value="${i}">${label}</option>`;
          });
          opts.push(`<option value="-1">${escapeHtmlStr(t('player.pset_sub_off'))}</option>`);
          subTrackSel.innerHTML = opts.join('');
          subTrackSel.value = String(activeTrackIdx);
          const rawSubUrl = (activeTrackIdx >= 0 && subMeta[activeTrackIdx]) ? subMeta[activeTrackIdx].url : (subMeta[0]?.url || '');
          const activeSubUrl = sanitizeHttpOrLocalUrl(rawSubUrl, '');
          const sep = activeSubUrl.includes('?') ? '&' : '?';
          const safeDlHref = activeSubUrl ? sanitizeHttpOrLocalUrl(activeSubUrl + sep + 'download=1', '') : '';
          if (psetSubDlWrap && psetSubDlLink && safeDlHref) {
            psetSubDlLink.href = safeDlHref;
            psetSubDlWrap.classList.remove('hidden');
          } else if (psetSubDlWrap) {
            psetSubDlWrap.classList.add('hidden');
          }
        }
      }
      const offInp = document.getElementById('psetSubOffsetInput');
      if (offInp) offInp.value = activeOffset.toFixed(1);
      document.querySelectorAll('.pset-sub-scale-btn').forEach(btn => {
        const s = btn.getAttribute('data-scale');
        btn.className = (s === activeScale)
          ? 'pset-sub-scale-btn py-1 rounded border border-accent bg-accent-subtle text-accent text-[10px] font-semibold'
          : 'pset-sub-scale-btn py-1 rounded bg-zinc-900 border border-zinc-800 hover:border-zinc-600 text-[10px] text-zinc-300';
      });

      // Layer 3: Seek Guard
      const sgEn = document.getElementById('psetSeekGuardEnabled');
      if (sgEn) sgEn.checked = p.seekGuard.enabled;
      const sgThr = document.getElementById('psetSeekThresholdInput');
      if (sgThr) sgThr.value = String(p.seekGuard.thresholdSec);
      const sgPill = document.getElementById('psetSeekPillDurationInput');
      if (sgPill) sgPill.value = String(p.seekGuard.pillDurationSec);
      const sgPanic = document.getElementById('psetSeekPanicWindowInput');
      if (sgPanic) sgPanic.value = String(p.seekGuard.panicWindowSec);
      const sgGhost = document.getElementById('psetSeekGhostMarkerToggle');
      if (sgGhost) sgGhost.checked = p.seekGuard.showGhostMarker;

      // Layer 4: Screen Lock & Touch
      const slMode = document.getElementById('psetLockUnlockMode');
      if (slMode) slMode.value = p.screenLock.unlockMode;
      const slHold = document.getElementById('psetLockHoldSecInput');
      if (slHold) slHold.value = String(p.screenLock.holdDurationSec);
      const slWake = document.getElementById('psetTouchWakeGuardInput');
      if (slWake) slWake.value = String(p.screenLock.touchWakeGuardMs);
      const slMob = document.getElementById('psetMobileHiddenBarGuardToggle');
      if (slMob) slMob.checked = p.screenLock.mobileHiddenBarGuard;
      const slDtap = document.getElementById('psetTouchDoubleTapSeekToggle');
      if (slDtap) slDtap.checked = p.screenLock.touchDoubleTapSeek;

      // Layer 5: Scrub Preview & Idle Hide
      document.querySelectorAll('.pset-scrub-mode-btn').forEach(btn => {
        const m = btn.getAttribute('data-scrub-mode');
        btn.className = (m === p.scrubPreview.mode)
          ? 'pset-scrub-mode-btn py-1 rounded border border-accent bg-accent-subtle text-accent text-[10px] font-semibold'
          : 'pset-scrub-mode-btn py-1 rounded bg-zinc-900 border border-zinc-800 hover:border-zinc-600 text-[10px] text-zinc-300';
      });
      const opEdEl = document.getElementById('psetShowOpEdBandsToggle');
      if (opEdEl) opEdEl.checked = p.scrubPreview.showOpEdBands;
      const dotsEl = document.getElementById('psetShowNoteShotDotsToggle');
      if (dotsEl) dotsEl.checked = p.scrubPreview.showNoteShotDots;
      const snapEl = document.getElementById('psetSnapMarkersToggle');
      if (snapEl) snapEl.checked = p.scrubPreview.snapMarkers !== false;
      const idleInp = document.getElementById('psetIdleHideSecInput');
      if (idleInp) idleInp.value = String(p.controlsIdleHideSeconds);

      // Layer 6: Control Bar Button Toggles
      document.querySelectorAll('[data-barbtn-key]').forEach(chk => {
        const key = chk.getAttribute('data-barbtn-key');
        if (key in p.controlBar) chk.checked = Boolean(p.controlBar[key]);
      });

      const kbGrid = document.getElementById('keybindingsGrid');
      if (kbGrid && kbGrid.childElementCount > 0 && typeof renderKeybindingsSettingsUI === 'function') {
        renderKeybindingsSettingsUI();
      }
      if (typeof renderGlobalSettingsModalUI === 'function') renderGlobalSettingsModalUI();
    }

    function setPlaybackSpeedFromSettings(speedVal) {
      const clamped = Math.min(1.0, Math.max(0.25, parseFloat(speedVal) || 1.0));
      if (typeof changeSpeed === 'function') {
        changeSpeed(clamped);
      } else {
        const p = _ensurePlayerSettingsSchema();
        p.defaultSpeed = clamped;
        if (typeof video !== 'undefined' && video) video.playbackRate = clamped;
        if (typeof saveUserSettings === 'function') saveUserSettings();
      }
      renderPlayerSettingsUI();
    }

    function setSkipStepFromPlayerSettings(rawSec) {
      const parsed = parseInt(rawSec, 10);
      const safe = (Number.isFinite(parsed) && parsed >= 1) ? Math.min(120, parsed) : 10;
      const p = _ensurePlayerSettingsSchema();
      p.skipStepSeconds = safe;
      if (typeof saveUserSettings === 'function') saveUserSettings();
      if (typeof updateSkipStepUI === 'function') updateSkipStepUI();
      renderPlayerSettingsUI();
    }

    function updatePlayerOpSkipSeconds(rawSec) {
      const parsed = parseInt(rawSec, 10);
      const p = _ensurePlayerSettingsSchema();
      p.opSkipSeconds = Number.isFinite(parsed) ? Math.max(10, Math.min(300, parsed)) : 85;
      const opLabel = document.getElementById('skipOpeningLabel');
      if (opLabel && !(typeof activeAniSkipData !== 'undefined' && activeAniSkipData && activeAniSkipData.op)) {
        opLabel.textContent = t('player.skip_op_btn_sec', { sec: p.opSkipSeconds });
      }
      if (typeof saveUserSettings === 'function') saveUserSettings();
      renderPlayerSettingsUI();
    }

    function updateExtendedPlayerSetting(key, rawValue) {
      const p = _ensurePlayerSettingsSchema();
      if (key === 'showFloatingAniSkip') {
        p.showFloatingAniSkip = Boolean(rawValue);
        if (typeof updateAniSkipOverlay === 'function') updateAniSkipOverlay();
      } else if (key === 'autoPlayNext') {
        p.autoPlayNext = Boolean(rawValue);
      } else if (key === 'autoResume') {
        p.autoResume = Boolean(rawValue);
      } else if (key === 'controlsIdleHideSeconds') {
        const parsed = parseFloat(rawValue);
        p.controlsIdleHideSeconds = Number.isFinite(parsed)
          ? Math.max(1, Math.min(30, Math.round(parsed * 10) / 10))
          : 2.5;
        if (typeof wakePlayerControls === 'function') wakePlayerControls();
      }
      if (typeof saveUserSettings === 'function') saveUserSettings();
      renderPlayerSettingsUI();
    }

    function updateSeekGuardSetting(key, rawValue) {
      const p = _ensurePlayerSettingsSchema();
      if (key === 'enabled') {
        p.seekGuard.enabled = Boolean(rawValue);
        if (!p.seekGuard.enabled && typeof resetSeekGuardForEpisode === 'function') {
          resetSeekGuardForEpisode();
        }
      } else if (key === 'showGhostMarker') {
        p.seekGuard.showGhostMarker = Boolean(rawValue);
      } else if (key === 'thresholdSec') {
        const n = parseInt(rawValue, 10);
        p.seekGuard.thresholdSec = Number.isFinite(n) ? Math.max(5, Math.min(120, n)) : 15;
      } else if (key === 'pillDurationSec') {
        const n = parseInt(rawValue, 10);
        p.seekGuard.pillDurationSec = Number.isFinite(n) ? Math.max(3, Math.min(30, n)) : 8;
      } else if (key === 'panicWindowSec') {
        const n = parseInt(rawValue, 10);
        p.seekGuard.panicWindowSec = Number.isFinite(n) ? Math.max(5, Math.min(60, n)) : 15;
      }
      syncSeekGuardAndLockFromSettings();
      if (typeof renderScrubMarkers === 'function') renderScrubMarkers();
      if (typeof saveUserSettings === 'function') saveUserSettings();
      renderPlayerSettingsUI();
    }

    function updateScreenLockSetting(key, rawValue) {
      const p = _ensurePlayerSettingsSchema();
      if (key === 'unlockMode') {
        p.screenLock.unlockMode = ['both', 'hold', 'double_tap', 'single_tap'].includes(rawValue) ? rawValue : 'both';
      } else if (key === 'holdDurationSec') {
        const n = parseFloat(rawValue);
        p.screenLock.holdDurationSec = Number.isFinite(n) ? Math.max(0.2, Math.min(3.0, Math.round(n * 10) / 10)) : 0.6;
      } else if (key === 'mobileHiddenBarGuard') {
        p.screenLock.mobileHiddenBarGuard = Boolean(rawValue);
      } else if (key === 'touchWakeGuardMs') {
        const n = parseInt(rawValue, 10);
        p.screenLock.touchWakeGuardMs = Number.isFinite(n) ? Math.max(0, Math.min(1500, n)) : 420;
      } else if (key === 'touchDoubleTapSeek') {
        p.screenLock.touchDoubleTapSeek = Boolean(rawValue);
      }
      syncSeekGuardAndLockFromSettings();
      if (typeof saveUserSettings === 'function') saveUserSettings();
      renderPlayerSettingsUI();
    }

    function updateScrubPreviewSetting(key, rawValue) {
      const p = _ensurePlayerSettingsSchema();
      if (key === 'mode') {
        p.scrubPreview.mode = ['smart', 'always', 'off'].includes(rawValue) ? rawValue : 'smart';
        if (p.scrubPreview.mode === 'off' && typeof _hideScrubPreviewCanvas === 'function') {
          _hideScrubPreviewCanvas();
        }
      } else if (key === 'showOpEdBands') {
        p.scrubPreview.showOpEdBands = Boolean(rawValue);
        if (typeof renderScrubMarkers === 'function') renderScrubMarkers();
      } else if (key === 'showNoteShotDots') {
        p.scrubPreview.showNoteShotDots = Boolean(rawValue);
        if (typeof renderScrubMarkers === 'function') renderScrubMarkers();
      } else if (key === 'snapMarkers') {
        p.scrubPreview.snapMarkers = Boolean(rawValue);
      }
      if (typeof saveUserSettings === 'function') saveUserSettings();
      renderPlayerSettingsUI();
    }

    function toggleControlBarButtonSetting(key, checked) {
      const p = _ensurePlayerSettingsSchema();
      if (!(key in p.controlBar)) return;
      p.controlBar[key] = Boolean(checked);
      applyPlayerControlBarVisibility();
      if (typeof saveUserSettings === 'function') saveUserSettings();
      renderPlayerSettingsUI();
    }

    function resetControlBarButtonSettings() {
      const p = _ensurePlayerSettingsSchema();
      p.controlBar = Object.assign({}, DEFAULT_PLAYER_CONTROL_BAR);
      applyPlayerControlBarVisibility();
      if (typeof saveUserSettings === 'function') saveUserSettings();
      renderPlayerSettingsUI();
      if (typeof showPlayerToast === 'function') showPlayerToast(t('player.bar_reset_toast'));
    }

    function applyAllPlayerSettingsRuntime() {
      const p = _ensurePlayerSettingsSchema();
      if (p.subScale && ['sm', 'md', 'lg', 'xl'].includes(p.subScale) && typeof currentSubScale !== 'undefined') {
        currentSubScale = p.subScale;
        if (typeof applySubtitleScale === 'function') applySubtitleScale();
      }
      const opLabel = document.getElementById('skipOpeningLabel');
      if (opLabel && !(typeof activeAniSkipData !== 'undefined' && activeAniSkipData && activeAniSkipData.op)) {
        opLabel.textContent = t('player.skip_op_btn_sec', { sec: p.opSkipSeconds });
      }
      if (typeof syncSeekGuardAndLockFromSettings === 'function') syncSeekGuardAndLockFromSettings();
      if (typeof applyPlayerControlBarVisibility === 'function') applyPlayerControlBarVisibility();
      if (typeof applyUiAppearanceSettings === 'function') applyUiAppearanceSettings();
      renderPlayerSettingsUI();
    }
