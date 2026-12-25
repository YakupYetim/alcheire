    /* =========================================================================
     * GOOGLE GEMINI CLOUD AI ASSISTANT UI
     * ========================================================================= */
    async function loadAiConfigFromServer() {
      try {
        const res = await apiFetch('/api/ai/config', { timeoutMs: 15000 });
        if (!res.ok) return;
        const data = await res.json().catch(() => ({}));
        if (data && data.config) {
          aiConfigState = data.config;
          aiConfigState.loadedOnce = true;
          renderAiConfigUI();
        }
      } catch (e) {}
    }

    function renderAiConfigUI() {
      const badge = document.getElementById('aiKeyStatusBadge');
      const modeSel = document.getElementById('aiRoutingModeSelect');
      const modelSel = document.getElementById('aiModelSelect');
      const customInp = document.getElementById('aiCustomModelInput');
      const summaryEl = document.getElementById('aiDiscoveredSummary');

      const _tAi = (k, v) => (typeof t === 'function' ? t(k, v) : k);
      if (badge) {
        if (aiConfigState.hasKey) {
          badge.textContent = _tAi('ai.badge_connected', { key: aiConfigState.maskedKey || _tAi('ai.key_saved_placeholder') });
          badge.className = 'px-2.5 py-1 rounded-full text-[10px] font-semibold bg-emerald-950/70 border border-emerald-800 text-emerald-300';
        } else {
          badge.textContent = _tAi('ai.badge_no_key');
          badge.className = 'px-2.5 py-1 rounded-full text-[10px] font-semibold bg-zinc-900 border border-zinc-800 text-zinc-400';
        }
      }

      if (modeSel) {
        modeSel.value = aiConfigState.routingMode === 'manual' ? 'manual' : 'auto';
      }

      const discovered = Array.isArray(aiConfigState.discoveredModels) ? aiConfigState.discoveredModels : [];
      if (modelSel) {
        const fallbackModels = [
          { id: 'gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash Lite' },
          { id: 'gemini-3.1-flash-lite', displayName: 'Gemini 3.1 Flash Lite' },
          { id: 'gemini-3.8-flash', displayName: 'Gemini 3.8 Flash' },
          { id: 'gemini-3.5-flash', displayName: 'Gemini 3.5 Flash' },
          { id: 'gemini-3-flash-preview', displayName: 'Gemini 3 Flash Preview' },
          { id: 'gemma-4-26b-a4b-it', displayName: 'Gemma 4 26B IT' }
        ];
        const list = discovered.length > 0 ? discovered : fallbackModels;
        const opts = [`<option value="">${escapeHtmlStr(_tAi('ai.model_auto_opt'))}</option>`];
        list.forEach(m => {
          opts.push(`<option value="${escapeHtmlStr(m.id)}">${escapeHtmlStr(m.displayName || m.id)} (${escapeHtmlStr(m.id)})</option>`);
        });
        modelSel.innerHTML = opts.join('');
        const pref = aiConfigState.preferredModel || '';
        const matchedOpt = list.some(m => m.id === pref);
        if (matchedOpt) {
          modelSel.value = pref;
          if (customInp) customInp.value = '';
        } else {
          modelSel.value = '';
          if (customInp) customInp.value = pref;
        }
      }

      if (summaryEl) {
        if (discovered.length > 0) {
          summaryEl.textContent = _tAi('ai.discovered_summary', {
            count: discovered.length,
            models: discovered.slice(0, 4).map(m => m.id).join(', ')
          });
        } else if (aiConfigState.hasKey) {
          summaryEl.textContent = _tAi('ai.key_saved_hint');
        } else {
          summaryEl.textContent = _tAi('ai.key_free_hint');
        }
      }
      toggleAiManualSelectVisibility();
      const personaSel = document.getElementById('aiPersonaStyleSelect');
      if (personaSel) personaSel.value = aiConfigState.personaStyle || 'alcheire_curator';
      const spoilerSel = document.getElementById('aiSpoilerGuardSelect');
      if (spoilerSel) {
        const lvl = ['strict', 'moderate', 'off'].includes(aiConfigState.spoilerGuardLevel) ? aiConfigState.spoilerGuardLevel : 'strict';
        spoilerSel.value = lvl;
      }
      const customInstEl = document.getElementById('aiCustomInstructionsInput');
      if (customInstEl) customInstEl.value = aiConfigState.customInstructions || '';
      syncAiSpoilerStatusBadges();
      if (typeof updateGlobalSettingsCategorySummaries === 'function') {
        updateGlobalSettingsCategorySummaries();
      }
    }

    function syncAiSpoilerStatusBadges() {
      const _tAi = (k, v) => (typeof t === 'function' ? t(k, v) : k);
      const lvl = ['strict', 'moderate', 'off'].includes(aiConfigState?.spoilerGuardLevel) ? aiConfigState.spoilerGuardLevel : 'strict';
      const drawerEl = document.getElementById('alcheireDrawerSpoilerStatus');
      if (drawerEl) {
        if (lvl === 'off') {
          drawerEl.textContent = _tAi('ai.spoiler_off_drawer');
          drawerEl.className = 'text-amber-400/90 font-medium';
        } else if (lvl === 'moderate') {
          drawerEl.textContent = _tAi('ai.spoiler_moderate_drawer');
          drawerEl.className = 'text-sky-400/90';
        } else {
          drawerEl.textContent = _tAi('ai.spoiler_strict_drawer');
          drawerEl.className = '';
        }
      }
      const watchHintEl = document.getElementById('watchAiSpoilerHint');
      if (watchHintEl) {
        if (lvl === 'off') {
          watchHintEl.textContent = _tAi('ai.spoiler_off_watch');
          watchHintEl.className = 'text-[10px] font-normal text-amber-400/90';
        } else if (lvl === 'moderate') {
          watchHintEl.textContent = _tAi('ai.spoiler_moderate_watch');
          watchHintEl.className = 'text-[10px] font-normal text-sky-400/90';
        } else {
          watchHintEl.textContent = _tAi('ai.spoiler_strict_watch');
          watchHintEl.className = 'text-[10px] font-normal text-zinc-500';
        }
      }
      const globalBadgeEl = document.getElementById('globalAiSpoilerBadge');
      if (globalBadgeEl) {
        const shieldSvg = '<svg class="ash-ico w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l7 3v5.5c0 4.5-3 7.8-7 9.5-4-1.7-7-5-7-9.5V6l7-3z"></path></svg>';
        if (lvl === 'off') {
          globalBadgeEl.className = 'px-2 py-0.5 rounded-full bg-amber-950/60 border border-amber-700/50 text-amber-300 text-[10px] font-medium inline-flex items-center gap-1';
          globalBadgeEl.innerHTML = `${shieldSvg} ${escapeHtmlStr(_tAi('ai.spoiler_off_badge'))}`;
        } else if (lvl === 'moderate') {
          globalBadgeEl.className = 'px-2 py-0.5 rounded-full bg-sky-950/60 border border-sky-800/50 text-sky-300 text-[10px] font-medium inline-flex items-center gap-1';
          globalBadgeEl.innerHTML = `${shieldSvg} ${escapeHtmlStr(_tAi('ai.spoiler_moderate_badge'))}`;
        } else {
          globalBadgeEl.className = 'px-2 py-0.5 rounded-full bg-emerald-950/60 border border-emerald-800/40 text-emerald-300 text-[10px] font-medium inline-flex items-center gap-1';
          globalBadgeEl.innerHTML = `${shieldSvg} ${escapeHtmlStr(_tAi('ai.spoiler_strict_badge'))}`;
        }
      }
    }

    function appendAiCustomInstructionPreset(snippet) {
      const el = document.getElementById('aiCustomInstructionsInput');
      if (!el || !snippet) return;
      const cur = (el.value || '').trim();
      if (cur.toLowerCase().includes(snippet.trim().toLowerCase())) return;
      el.value = cur ? (cur + '\n' + snippet.trim()) : snippet.trim();
      el.focus();
    }

    function _getAiTrainingFormPayload() {
      return {
        personaStyle: document.getElementById('aiPersonaStyleSelect')?.value || 'alcheire_curator',
        spoilerGuardLevel: document.getElementById('aiSpoilerGuardSelect')?.value || 'strict',
        customInstructions: (document.getElementById('aiCustomInstructionsInput')?.value || '').trim().slice(0, 1500)
      };
    }

    function toggleAiManualSelectVisibility() {
      const modeSel = document.getElementById('aiRoutingModeSelect');
      const box = document.getElementById('aiManualModelBox');
      if (!modeSel || !box) return;
      if (modeSel.value === 'manual') {
        box.classList.remove('opacity-60');
      } else {
        box.classList.add('opacity-60');
      }
    }

    function _getPreferredModelFormValue() {
      const customVal = (document.getElementById('aiCustomModelInput')?.value || '').trim();
      const selectVal = (document.getElementById('aiModelSelect')?.value || '').trim();
      return customVal || selectVal;
    }

    async function saveAndTestAiConfig() {
      const btn = document.getElementById('aiSaveTestBtn');
      const keyInp = document.getElementById('aiApiKeyInput');
      const rawKey = (keyInp?.value || '').trim();
      const modeVal = document.getElementById('aiRoutingModeSelect')?.value || 'auto';
      const preferredModel = _getPreferredModelFormValue();

      if (!rawKey && !aiConfigState.hasKey) {
        showFloatingToast(t('ai.paste_key_first'));
        return;
      }

      if (btn) {
        btn.disabled = true;
        setElementIconText(btn, 'clock', t('ai.testing_btn'), 'w-3.5 h-3.5');
      }
      try {
        const training = _getAiTrainingFormPayload();
        const body = {
          routingMode: modeVal,
          preferredModel: preferredModel,
          personaStyle: training.personaStyle,
          spoilerGuardLevel: training.spoilerGuardLevel,
          customInstructions: training.customInstructions,
          testConnection: true
        };
        if (rawKey) body.apiKey = rawKey;

        const res = await apiFetch('/api/ai/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          timeoutMs: 15000
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          showFloatingToast(t('ai.conn_err', { error: data.error || res.status }));
          return;
        }
        aiConfigState = data.config || aiConfigState;
        if (keyInp) keyInp.value = '';
        renderAiConfigUI();
        const cnt = (aiConfigState.discoveredModels || []).length;
        showFloatingToast(t('ai.connected_trained', { count: cnt }), 3000, 'flame');
      } catch (e) {
        showFloatingToast(t('ai.test_net_err'));
      } finally {
        if (btn) {
          btn.disabled = false;
          setElementIconText(btn, 'search', t('ai.save_test_btn'), 'w-3.5 h-3.5');
        }
      }
    }

    async function saveAiRoutingOnly() {
      const modeVal = document.getElementById('aiRoutingModeSelect')?.value || 'auto';
      const preferredModel = _getPreferredModelFormValue();
      const training = _getAiTrainingFormPayload();
      try {
        const res = await apiFetch('/api/ai/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            routingMode: modeVal,
            preferredModel,
            personaStyle: training.personaStyle,
            spoilerGuardLevel: training.spoilerGuardLevel,
            customInstructions: training.customInstructions
          }),
          timeoutMs: 15000
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          showFloatingToast(t('ai.save_err', { error: data.error || res.status }));
          return;
        }
        aiConfigState = data.config || aiConfigState;
        renderAiConfigUI();
        showFloatingToast(t('ai.profile_saved'), 3000, 'grad');
      } catch (e) {
        showFloatingToast(t('ai.server_unreachable'));
      }
    }

    async function clearAiApiKey() {
      if (!confirm(t('ai.confirm_clear_key'))) return;
      try {
        const res = await apiFetch('/api/ai/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clearKey: true }),
          timeoutMs: 15000
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.config) {
          aiConfigState = data.config;
          const keyInp = document.getElementById('aiApiKeyInput');
          if (keyInp) keyInp.value = '';
          renderAiConfigUI();
          showFloatingToast(t('ai.key_removed'), 3000, 'trash');
        }
      } catch (e) {
        showFloatingToast(t('ai.clear_key_err'));
      }
    }

    function switchRecommendationsAiTab(tab) {
      const isMood = tab === 'mood';
      const chatPanel = document.getElementById('recAiTabPanelChat');
      const moodPanel = document.getElementById('recAiTabPanelMood');
      const chatBtn = document.getElementById('recAiTabChatBtn');
      const moodBtn = document.getElementById('recAiTabMoodBtn');
      if (chatPanel) chatPanel.classList.toggle('hidden', isMood);
      if (moodPanel) moodPanel.classList.toggle('hidden', !isMood);
      if (chatBtn) {
        chatBtn.className = isMood
          ? 'px-3 py-1 rounded-lg text-xs font-medium text-zinc-400 hover:text-white transition'
          : 'px-3 py-1 rounded-lg text-xs font-semibold bg-white/10 text-white transition';
      }
      if (moodBtn) {
        moodBtn.className = isMood
          ? 'px-3 py-1 rounded-lg text-xs font-semibold bg-white/10 text-white transition'
          : 'px-3 py-1 rounded-lg text-xs font-medium text-zinc-400 hover:text-white transition';
      }
    }

    function setAiRecommendPreset(text) {
      const inp = document.getElementById('aiRecommendQueryInput');
      if (inp) {
        inp.value = text;
        runAiRecommendation();
      }
    }

    let _aiRecommendReqSeq = 0;
    let _aiRecommendAbort = null;
    let _aiTasteReqSeq = 0;
    let _aiTasteAbort = null;
    let _aiRecapReqSeq = 0;
    let _aiRecapAbort = null;

    async function runAiRecommendation() {
      const inp = document.getElementById('aiRecommendQueryInput');
      const out = document.getElementById('aiRecommendResult');
      const btn = document.getElementById('aiRecommendBtn');
      const query = (inp?.value || '').trim() || t('ai.default_rec_query');
      if (!out) return;

      if (_aiRecommendAbort) {
        try { _aiRecommendAbort.abort(); } catch (_) {}
      }
      const abortCtrl = typeof AbortController === 'function' ? new AbortController() : null;
      _aiRecommendAbort = abortCtrl;
      const mySeq = ++_aiRecommendReqSeq;

      if (btn) {
        btn.disabled = true;
        setElementIconText(btn, 'clock', t('ai.thinking'), 'w-3.5 h-3.5');
      }
      out.innerHTML = `<div class="py-3 text-zinc-400">${escapeHtmlStr(t('ai.rec_analyzing'))}</div>`;
      try {
        const res = await apiFetch('/api/ai/recommend', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query, animeId: currentAnime?.id || '' }),
          signal: abortCtrl ? abortCtrl.signal : undefined,
          timeoutMs: 90000
        });
        if (mySeq !== _aiRecommendReqSeq) return;
        const data = await res.json().catch(() => ({}));
        if (mySeq !== _aiRecommendReqSeq) return;
        if (!res.ok) {
          out.innerHTML = `<div class="p-3 rounded-lg bg-rose-950/40 border border-rose-900/60 text-rose-300">${escapeHtmlStr(data.error || t('ai.rec_failed'))}</div>`;
          return;
        }
        const recs = Array.isArray(data.recommendations) ? data.recommendations : [];
        const cardsHtml = recs.map(r => {
          const genres = (r.genres || []).map(g => `<span class="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300 text-[10px]">${escapeHtmlStr(g)}</span>`).join('');
          const actionBtn = r.inLibrary && r.localId
            ? `<button data-anime-id="${escapeHtmlStr(r.localId)}" onclick="closeRecommendationsModal(); if(typeof openSeriesDetail==='function'){openSeriesDetail(this.dataset.animeId);}else{openAnimeDetails(this.dataset.animeId);}" class="px-2.5 py-1.5 rounded-lg ash-btn-primary text-[11px] font-semibold whitespace-nowrap">${renderIcon('play', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('ai.open_in_lib'))}</button>`
            : `<button data-al-query="${escapeHtmlStr(r.searchQuery || r.title)}" onclick="closeRecommendationsModal(); openAniListSearch(this.dataset.alQuery)" class="px-2.5 py-1.5 rounded-lg ash-btn-secondary text-[11px] font-semibold whitespace-nowrap">${renderIcon('external', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('ai.search_anilist'))}</button>`;
          const wlBtn = (!r.inLibrary || r.filesPurged) && typeof renderQuickWatchlistButtonHtml === 'function'
            ? renderQuickWatchlistButtonHtml({
                title: r.title,
                genres: Array.isArray(r.genres) ? r.genres : [],
                note: r.reason ? String(r.reason).slice(0, 220) : t('ai.rec_default_note'),
                source: 'ai-rec'
              }, 'sm')
            : '';
          const statusBadge = r.inLibrary
            ? (r.filesPurged ? `<span class="text-[10px] text-amber-400 font-semibold">${escapeHtmlStr(t('ai.in_archive'))}</span>` : `<span class="text-[10px] text-emerald-400 font-semibold">${escapeHtmlStr(t('ai.in_library'))}</span>`)
            : `<span class="text-[10px] text-zinc-500">${escapeHtmlStr(t('ai.external_rec'))}</span>`;
          return `
            <div class="p-3 rounded-xl bg-zinc-950/70 border border-zinc-800 flex flex-col justify-between gap-2.5">
              <div class="space-y-1.5">
                <div class="flex items-start justify-between gap-2">
                  <div class="font-bold text-white text-xs">${escapeHtmlStr(r.title)} ${statusBadge}</div>
                  <span class="px-1.5 py-0.5 rounded bg-accent-subtle text-accent font-mono text-[10px] shrink-0">%${Number(r.matchScore || 85)}</span>
                </div>
                <div class="flex flex-wrap gap-1">${genres}</div>
                <p class="text-[11px] text-zinc-300 leading-relaxed">${escapeHtmlStr(r.reason)}</p>
              </div>
              <div class="flex flex-wrap items-center justify-end gap-1.5 pt-1">${wlBtn}${actionBtn}</div>
            </div>
          `;
        }).join('');

        out.innerHTML = `
          <div class="space-y-3 pt-1">
            <div class="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-zinc-950/70 border border-zinc-800/80">
              <p class="text-xs text-zinc-200">${escapeHtmlStr(data.summary || '')}</p>
              <span class="text-[10px] font-mono text-zinc-500 shrink-0">Model: ${escapeHtmlStr(data.model || 'gemini')}</span>
            </div>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">${cardsHtml}</div>
          </div>
        `;
      } catch (e) {
        if (mySeq !== _aiRecommendReqSeq) return;
        const msg = (e && e.name === 'AbortError') ? t('ai.request_timeout_err') : t('ai.net_err');
        out.innerHTML = `<div class="p-3 rounded-lg bg-rose-950/40 border border-rose-900/60 text-rose-300">${escapeHtmlStr(msg)}</div>`;
      } finally {
        if (mySeq === _aiRecommendReqSeq) {
          if (_aiRecommendAbort === abortCtrl) _aiRecommendAbort = null;
          if (btn) {
            btn.disabled = false;
            setElementIconText(btn, 'sparkles', t('ai.rec_btn'), 'w-3.5 h-3.5');
          }
        }
      }
    }

    async function runAiTasteAnalysis() {
      const out = document.getElementById('aiTasteResult');
      const btn = document.getElementById('aiTasteAnalyzeBtn');
      if (!out) return;
      if (_aiTasteAbort) {
        try { _aiTasteAbort.abort(); } catch (_) {}
      }
      const abortCtrl = typeof AbortController === 'function' ? new AbortController() : null;
      _aiTasteAbort = abortCtrl;
      const mySeq = ++_aiTasteReqSeq;

      if (btn) {
        btn.disabled = true;
        setElementIconText(btn, 'clock', t('ai.analyzing_btn'), 'w-3.5 h-3.5');
      }
      out.innerHTML = `<div class="py-2 text-zinc-400">${escapeHtmlStr(t('ai.taste_analyzing'))}</div>`;
      try {
        const res = await apiFetch('/api/ai/taste', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
          signal: abortCtrl ? abortCtrl.signal : undefined,
          timeoutMs: 90000
        });
        if (mySeq !== _aiTasteReqSeq) return;
        const data = await res.json().catch(() => ({}));
        if (mySeq !== _aiTasteReqSeq) return;
        if (!res.ok) {
          out.innerHTML = `<div class="p-2.5 rounded-lg bg-rose-950/40 border border-rose-900/60 text-rose-300">${escapeHtmlStr(data.error || t('ai.taste_failed'))}</div>`;
          return;
        }
        const a = data.analysis || {};
        const strengths = (a.strengths || []).map(s => `<li>• ${escapeHtmlStr(s)}</li>`).join('');
        const blindSpots = (a.blindSpots || []).map(b => `<li>• ${escapeHtmlStr(b)}</li>`).join('');
        out.innerHTML = `
          <div class="space-y-3 pt-1">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="text-sm font-bold text-white">${renderIcon('masks', 'w-3.5 h-3.5')} ${escapeHtmlStr(a.archetype || t('ai.taste_archetype_default'))}</div>
              <span class="text-[10px] font-mono text-zinc-500">Model: ${escapeHtmlStr(data.model || 'gemini')}</span>
            </div>
            <p class="text-xs text-zinc-300 leading-relaxed">${escapeHtmlStr(a.headline || '')}</p>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px]">
              <div class="p-2.5 rounded-lg bg-zinc-950/60 border border-zinc-800 space-y-1">
                <div class="font-semibold text-emerald-400">${escapeHtmlStr(t('ai.taste_strengths'))}</div>
                <ul class="space-y-1 text-zinc-300">${strengths}</ul>
              </div>
              <div class="p-2.5 rounded-lg bg-zinc-950/60 border border-zinc-800 space-y-1">
                <div class="font-semibold text-amber-400">${escapeHtmlStr(t('ai.taste_blindspots'))}</div>
                <ul class="space-y-1 text-zinc-300">${blindSpots}</ul>
              </div>
            </div>
            ${a.nextStepAdvice ? `<div class="p-2.5 rounded-lg bg-accent-subtle border border-accent-subtle text-zinc-200 text-[11px]"><strong class="text-accent">${escapeHtmlStr(t('ai.taste_next_step'))}</strong> ${escapeHtmlStr(a.nextStepAdvice)}</div>` : ''}
          </div>
        `;
      } catch (e) {
        if (mySeq !== _aiTasteReqSeq) return;
        const msg = (e && e.name === 'AbortError') ? t('ai.request_timeout_err') : t('ai.net_err');
        out.innerHTML = `<div class="p-2.5 rounded-lg bg-rose-950/40 border border-rose-900/60 text-rose-300">${escapeHtmlStr(msg)}</div>`;
      } finally {
        if (mySeq === _aiTasteReqSeq) {
          if (_aiTasteAbort === abortCtrl) _aiTasteAbort = null;
          if (btn) {
            btn.disabled = false;
            setElementIconText(btn, 'sparkles', t('ai.analyze_btn'), 'w-3.5 h-3.5');
          }
        }
      }
    }

    function resetWatchAiPanelsForEpisode(episode) {
      ++_aiRecapReqSeq;
      if (_aiRecapAbort) { try { _aiRecapAbort.abort(); } catch (_) {} _aiRecapAbort = null; }
      ++_aiSubTranslateReqSeq;
      if (_aiSubTranslateAbort) { try { _aiSubTranslateAbort.abort(); } catch (_) {} _aiSubTranslateAbort = null; }

      const recapPanel = document.getElementById('aiRecapPanel');
      if (recapPanel) recapPanel.classList.add('hidden');
      const subStatus = document.getElementById('aiSubTranslateStatus');
      const subBtn = document.getElementById('aiTranslateSubBtn');

      if (currentAnime && currentAnime.id !== aiChatAnimeId) {
        ++_aiAnimeChatReqSeq;
        if (_aiAnimeChatAbort) { try { _aiAnimeChatAbort.abort(); } catch (_) {} _aiAnimeChatAbort = null; }
        aiChatAnimeId = currentAnime.id;
        aiChatHistory = [];
        const chatMsgs = document.getElementById('aiChatMessages');
        if (chatMsgs) {
          chatMsgs.innerHTML = `<div class="text-zinc-500 text-[11px]">${escapeHtmlStr(t('ai.chat_empty'))}</div>`;
        }
      }

      if (subBtn && subStatus) {
        const subs = Array.isArray(episode?.subtitles) ? episode.subtitles : [];
        if (episode?.purged || currentAnime?.filesPurged) {
          subBtn.disabled = true;
          subBtn.classList.add('opacity-50');
          subStatus.textContent = '';
        } else if (subs.length === 0) {
          subBtn.disabled = true;
          subBtn.classList.add('opacity-50');
          subStatus.textContent = t('ai.sub_none');
        } else {
          subBtn.disabled = false;
          subBtn.classList.remove('opacity-50');
          const hasAiTr = subs.some(s => (s.label || '').includes('(AI)'));
          if (hasAiTr) setElementIconText(subStatus, 'check', t('ai.sub_tr_ready'), 'w-3 h-3'); else subStatus.textContent = t('ai.sub_count_ready', { count: subs.length });
        }
      }
    }

    async function requestAiEpisodeRecap() {
      if (!currentAnime || !currentEpisode) return;
      const panel = document.getElementById('aiRecapPanel');
      const body = document.getElementById('aiRecapBody');
      const badge = document.getElementById('aiRecapModelBadge');
      const header = document.getElementById('aiRecapHeader');
      const btn = document.getElementById('aiRecapBtn');
      if (!panel || !body) return;

      if (_aiRecapAbort) {
        try { _aiRecapAbort.abort(); } catch (_) {}
      }
      const abortCtrl = typeof AbortController === 'function' ? new AbortController() : null;
      _aiRecapAbort = abortCtrl;
      const mySeq = ++_aiRecapReqSeq;

      const reqAnimeId = currentAnime.id;
      const reqEpId = currentEpisode.id;
      const reqSeasonNum = Number(currentEpisode.seasonNumber || 1);
      const reqEpNum = Number(currentEpisode.episodeNumber || 1);
      panel.classList.remove('hidden');
      const seasonPrefix = reqSeasonNum > 1 ? t('ai.recap_season_prefix', { season: reqSeasonNum }) : '';
      if (header) setElementIconText(header, 'brain', t('ai.recap_header', { season: seasonPrefix, ep: reqEpNum }), 'w-3.5 h-3.5');
      body.textContent = t('ai.recap_loading');
      if (badge) badge.textContent = '';
      if (btn) btn.disabled = true;

      try {
        const res = await apiFetch('/api/ai/recap', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            animeId: reqAnimeId,
            seasonNumber: reqSeasonNum,
            episodeNumber: reqEpNum
          }),
          signal: abortCtrl ? abortCtrl.signal : undefined,
          timeoutMs: 90000
        });
        if (mySeq !== _aiRecapReqSeq || !currentAnime || currentAnime.id !== reqAnimeId || !currentEpisode || currentEpisode.id !== reqEpId) return;
        const data = await res.json().catch(() => ({}));
        if (mySeq !== _aiRecapReqSeq || !currentAnime || currentAnime.id !== reqAnimeId || !currentEpisode || currentEpisode.id !== reqEpId) return;
        if (!res.ok) {
          body.innerHTML = `<span class="text-rose-300">${escapeHtmlStr(data.error || t('ai.recap_failed'))}</span>`;
          return;
        }
        body.innerHTML = formatAiMarkdownHtml(data.recap || t('ai.recap_empty'));
        if (badge) badge.textContent = 'Model: ' + (data.model || 'gemini');
      } catch (e) {
        if (mySeq === _aiRecapReqSeq && currentAnime && currentAnime.id === reqAnimeId && currentEpisode && currentEpisode.id === reqEpId) {
          const msg = (e && e.name === 'AbortError') ? t('ai.request_timeout_err') : t('ai.net_err');
          body.innerHTML = `<span class="text-rose-300">${escapeHtmlStr(msg)}</span>`;
        }
      } finally {
        if (mySeq === _aiRecapReqSeq) {
          if (_aiRecapAbort === abortCtrl) _aiRecapAbort = null;
          if (btn) btn.disabled = false;
        }
      }
    }

    const _aiChatPendingImages = { anime: '', drawer: '' };

    function formatAiMarkdownHtml(rawText) {
      const escaped = escapeHtmlStr(String(rawText || ''));
      const lines = escaped.split(/\r?\n/);
      const formatted = lines.map(line => {
        const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
        let out = headingMatch
          ? `<span class="font-semibold text-white text-[13px]">${headingMatch[2]}</span>`
          : line.replace(/^([-*])\s+(.+)$/, '<span class="text-accent font-bold">•</span> $2');
        out = out
          .replace(/`([^`\n]+)`/g, '<code class="px-1 py-0.5 rounded bg-zinc-800/90 text-zinc-100 font-mono text-[11px]">$1</code>')
          .replace(/\*\*([^*\n]+?)\*\*/g, '<strong class="font-semibold text-white">$1</strong>')
          .replace(/(^|[^\*])\*([^*\s][^*\n]*?[^*\s]|[^*\s])\*(?!\*)/g, '$1<em class="italic text-zinc-200">$2</em>');
        return out;
      });
      return formatted.join('\n');
    }

    function _renderSafeChatImageHtml(dataUrl) {
      const s = String(dataUrl || '').trim();
      if (!/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(s)) return '';
      return `<div class="mb-1.5"><img src="${s}" alt="${escapeHtmlStr(t('ai.screenshot_alt'))}" class="max-h-36 w-auto rounded-lg border border-zinc-700/80 object-contain"></div>`;
    }

    function setAiChatPendingImage(target, dataUrl) {
      const key = (target === 'drawer') ? 'drawer' : 'anime';
      const s = String(dataUrl || '').trim();
      if (!/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(s)) {
        clearAiChatPendingImage(key);
        return;
      }
      _aiChatPendingImages[key] = s;
      const box = document.getElementById(key === 'drawer' ? 'alcheireDrawerImagePreview' : 'aiChatImagePreview');
      if (!box) return;
      box.innerHTML = `
        <img src="${s}" alt="${escapeHtmlStr(t('ai.attached_ss_alt'))}" class="w-12 h-9 rounded object-cover border border-zinc-700 shrink-0">
        <span class="text-[11px] text-zinc-300 flex-1 truncate">${escapeHtmlStr(t('ai.screenshot_added'))}</span>
        <button type="button" onclick="clearAiChatPendingImage('${key}')" title="${escapeHtmlStr(t('ai.remove_image'))}" class="px-1.5 py-0.5 rounded text-zinc-400 hover:text-white hover:bg-zinc-800 text-xs">✕</button>
      `;
      box.classList.remove('hidden');
      box.classList.add('flex');
    }

    function clearAiChatPendingImage(target) {
      const key = (target === 'drawer') ? 'drawer' : 'anime';
      _aiChatPendingImages[key] = '';
      const box = document.getElementById(key === 'drawer' ? 'alcheireDrawerImagePreview' : 'aiChatImagePreview');
      if (box) {
        box.innerHTML = '';
        box.classList.add('hidden');
        box.classList.remove('flex');
      }
      const inp = document.getElementById(key === 'drawer' ? 'alcheireDrawerImageFileInput' : 'aiChatImageFileInput');
      if (inp) inp.value = '';
    }

    function _compressImageBlobToDataUrl(blob, maxWidth = 1280, quality = 0.84) {
      return new Promise((resolve, reject) => {
        if (!blob) return reject(new Error(t('ai.err_read_img')));
        const reader = new FileReader();
        reader.onerror = () => reject(new Error(t('ai.err_read_file')));
        reader.onload = () => {
          const rawUrl = String(reader.result || '');
          const img = new Image();
          img.onerror = () => reject(new Error(t('ai.err_invalid_img')));
          img.onload = () => {
            try {
              const origW = img.naturalWidth || img.width || 0;
              const origH = img.naturalHeight || img.height || 0;
              if (!origW || !origH) return resolve(rawUrl);
              const scale = origW > maxWidth ? (maxWidth / origW) : 1;
              const w = Math.max(1, Math.round(origW * scale));
              const h = Math.max(1, Math.round(origH * scale));
              const canvas = document.createElement('canvas');
              canvas.width = w;
              canvas.height = h;
              const ctx = canvas.getContext('2d');
              if (!ctx) return resolve(rawUrl);
              ctx.drawImage(img, 0, 0, w, h);
              const jpegUrl = canvas.toDataURL('image/jpeg', quality);
              resolve(jpegUrl);
            } catch (err) {
              resolve(rawUrl);
            }
          };
          img.src = rawUrl;
        };
        reader.readAsDataURL(blob);
      });
    }

    function triggerAiChatImagePicker(target) {
      const inp = document.getElementById(target === 'drawer' ? 'alcheireDrawerImageFileInput' : 'aiChatImageFileInput');
      if (inp) inp.click();
    }

    async function handleAiChatImageFileChange(event, target) {
      const file = event?.target?.files?.[0];
      if (!file) return;
      if (!/^image\/(png|jpeg|jpg|webp)$/i.test(file.type || '')) {
        if (typeof showFloatingToast === 'function') {
          showFloatingToast(t('ai.select_img_fmt'), 2800, 'alert');
        }
        return;
      }
      try {
        const dataUrl = await _compressImageBlobToDataUrl(file);
        setAiChatPendingImage(target, dataUrl);
      } catch (e) {
        if (typeof showFloatingToast === 'function') {
          showFloatingToast(t('ai.img_load_err', { error: e?.message || t('ai.err_generic') }), 2800, 'alert');
        }
      }
    }

    async function handleAiChatPaste(event, target) {
      const items = event?.clipboardData?.items;
      if (!items || !items.length) return;
      for (const item of items) {
        if (item.kind === 'file' && /^image\/(png|jpeg|jpg|webp)/i.test(item.type || '')) {
          event.preventDefault();
          const blob = item.getAsFile();
          if (blob) {
            try {
              const dataUrl = await _compressImageBlobToDataUrl(blob);
              setAiChatPendingImage(target, dataUrl);
              if (typeof showFloatingToast === 'function') {
                showFloatingToast(t('ai.clipboard_added'), 1800, 'sparkles');
              }
            } catch (_) {}
          }
          break;
        }
      }
    }

    function captureAiChatVideoFrame(target) {
      const videoEl = document.getElementById('mainVideo');
      if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
        if (typeof showFloatingToast === 'function') {
          showFloatingToast(t('ai.no_video_frame'), 3000, 'alert');
        }
        return;
      }
      try {
        const maxW = 1280;
        const scale = videoEl.videoWidth > maxW ? (maxW / videoEl.videoWidth) : 1;
        const w = Math.max(1, Math.round(videoEl.videoWidth * scale));
        const h = Math.max(1, Math.round(videoEl.videoHeight * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(videoEl, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
        setAiChatPendingImage(target, dataUrl);
        if (typeof showFloatingToast === 'function') {
          showFloatingToast(t('ai.frame_added'), 1800, 'sparkles');
        }
      } catch (e) {
        if (typeof showFloatingToast === 'function') {
          showFloatingToast(t('ai.frame_capture_err'), 2800, 'alert');
        }
      }
    }

    function toggleAiAnimeChatPanel(forceState = null) {
      const panel = document.getElementById('aiChatPanel');
      if (!panel) return;
      const shouldOpen = forceState !== null ? Boolean(forceState) : panel.classList.contains('hidden');
      if (shouldOpen) {
        panel.classList.remove('hidden');
        const inp = document.getElementById('aiChatInput');
        if (inp) inp.focus();
      } else {
        panel.classList.add('hidden');
      }
    }

    function askQuickAiChat(promptText) {
      const inp = document.getElementById('aiChatInput');
      if (inp) {
        inp.value = promptText;
        sendAiAnimeChat();
      }
    }

    function _extractMentionedLibraryActions(replyText) {
      if (!replyText || !Array.isArray(libraryCatalog) || libraryCatalog.length === 0) return [];
      const low = String(replyText).toLowerCase();
      const matched = [];
      for (const a of libraryCatalog) {
        const title = String(a?.title || '').trim();
        if (!a?.id || title.length < 4 || a.filesPurged) continue;
        if (low.includes(title.toLowerCase())) {
          matched.push(a);
          if (matched.length >= 4) break;
        }
      }
      return matched;
    }

    function askQuickGlobalAiChat(promptText) {
      const inp = document.getElementById('globalAiChatInput');
      if (inp) {
        inp.value = promptText;
        sendGlobalAlcheireChat();
      }
    }

    function _renderGlobalAiChatMessages() {
      const box = document.getElementById('globalAiChatMessages');
      if (!box) return;
      if (globalAiChatHistory.length === 0) {
        box.innerHTML = `<div class="text-zinc-500 text-[11px]">${escapeHtmlStr(t('ai.global_chat_empty'))}</div>`;
        return;
      }
      box.innerHTML = globalAiChatHistory.map(turn => {
        const isUser = turn.role === 'user';
        const actions = (!isUser && turn.text) ? _extractMentionedLibraryActions(turn.text) : [];
        const actionHtml = actions.length > 0
          ? `<div class="flex flex-wrap gap-1.5 mt-2 pt-1.5 border-t border-zinc-800/80">${actions.map(a => `<button type="button" data-anime-id="${escapeHtmlStr(a.id)}" onclick="closeRecommendationsModal(); openAnimeDetails(this.dataset.animeId)" class="px-2 py-0.5 rounded bg-accent-subtle text-accent border border-accent-subtle text-[10px] font-semibold hover:opacity-90">${renderIcon('play', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('ai.open_series_btn', { title: a.title }))}</button>`).join('')}</div>`
          : '';
        return `
          <div class="p-2.5 rounded-lg ${isUser ? 'bg-zinc-800/90 text-white ml-6' : 'bg-zinc-950/80 border border-zinc-800 text-zinc-200 mr-4'}">
            <div class="flex items-center justify-between text-[10px] text-zinc-500 mb-0.5">
              <span>${isUser ? escapeHtmlStr(t('ai.role_you')) : `${renderIcon('flame', 'w-3 h-3')} Alcheire AI`}</span>
              ${turn.model ? `<span class="font-mono">${escapeHtmlStr(turn.model)}</span>` : ''}
            </div>
            <div class="whitespace-pre-line leading-relaxed text-xs">${isUser ? escapeHtmlStr(turn.text) : formatAiMarkdownHtml(turn.text)}</div>
            ${actionHtml}
          </div>
        `;
      }).join('');
      box.scrollTop = box.scrollHeight;
    }

    const AI_CHAT_MAX_HISTORY = 30;
    const AI_CHAT_MAX_KEPT_IMAGES = 4;

    function _pruneAiChatHistory(historyArr) {
      if (!Array.isArray(historyArr)) return historyArr;
      while (historyArr.length > AI_CHAT_MAX_HISTORY) {
        historyArr.shift();
      }
      let keptImages = 0;
      for (let i = historyArr.length - 1; i >= 0; i--) {
        const turn = historyArr[i];
        if (turn && turn.imageData) {
          keptImages++;
          if (keptImages > AI_CHAT_MAX_KEPT_IMAGES) {
            delete turn.imageData;
          }
        }
      }
      return historyArr;
    }

    function _buildAiPriorHistory(historyArr) {
      if (!Array.isArray(historyArr)) return [];
      return historyArr
        .filter(item => item && !item.pending && !item.isError)
        .slice(-8)
        .map(item => ({ role: item.role, text: item.text }));
    }

    let _globalAiChatReqSeq = 0;
    let _globalAiChatSending = false;
    let _globalAiChatAbort = null;

    async function sendGlobalAlcheireChat() {
      const inp = document.getElementById('globalAiChatInput');
      const btn = document.getElementById('globalAiChatSendBtn');
      const msg = (inp?.value || '').trim();
      if (!msg || _globalAiChatSending) return;

      if (_globalAiChatAbort) {
        try { _globalAiChatAbort.abort(); } catch (_) {}
      }
      const abortCtrl = typeof AbortController === 'function' ? new AbortController() : null;
      _globalAiChatAbort = abortCtrl;
      const mySeq = ++_globalAiChatReqSeq;
      _globalAiChatSending = true;

      const priorHistory = _buildAiPriorHistory(globalAiChatHistory);
      globalAiChatHistory.push({ role: 'user', text: msg });
      _pruneAiChatHistory(globalAiChatHistory);
      if (inp) inp.value = '';
      _renderGlobalAiChatMessages();

      if (btn) {
        btn.disabled = true;
        btn.textContent = '...';
      }
      try {
        const res = await apiFetch('/api/ai/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            animeId: '',
            episodeNumber: 1,
            message: msg,
            history: priorHistory
          }),
          signal: abortCtrl ? abortCtrl.signal : undefined,
          timeoutMs: 90000
        });
        if (mySeq !== _globalAiChatReqSeq) return;
        const data = await res.json().catch(() => ({}));
        if (mySeq !== _globalAiChatReqSeq) return;
        if (!res.ok) {
          globalAiChatHistory.push({ role: 'model', text: t('ai.err_prefix', { error: data.error || res.status }), isError: true });
        } else {
          globalAiChatHistory.push({ role: 'model', text: data.reply || '', model: data.model || '' });
        }
        _pruneAiChatHistory(globalAiChatHistory);
        _renderGlobalAiChatMessages();
      } catch (e) {
        if (mySeq !== _globalAiChatReqSeq) return;
        const errText = (e && e.name === 'AbortError') ? t('ai.request_timeout_err') : t('ai.conn_check');
        globalAiChatHistory.push({ role: 'model', text: errText, isError: true });
        _pruneAiChatHistory(globalAiChatHistory);
        _renderGlobalAiChatMessages();
      } finally {
        if (mySeq === _globalAiChatReqSeq) {
          _globalAiChatSending = false;
          if (_globalAiChatAbort === abortCtrl) _globalAiChatAbort = null;
          if (btn) {
            btn.disabled = false;
            btn.textContent = t('ai.send_btn');
          }
        }
      }
    }

    function _renderAiChatMessages() {
      const box = document.getElementById('aiChatMessages');
      if (!box) return;
      if (aiChatHistory.length === 0) {
        box.innerHTML = `<div class="text-zinc-500 text-[11px]">${escapeHtmlStr(t('ai.chat_empty'))}</div>`;
        return;
      }
      box.innerHTML = aiChatHistory.map(turn => {
        const isUser = turn.role === 'user';
        const imgHtml = isUser ? _renderSafeChatImageHtml(turn.imageData) : '';
        return `
          <div class="p-2.5 rounded-lg ${isUser ? 'bg-zinc-800/90 text-white ml-6' : 'bg-zinc-950/80 border border-zinc-800 text-zinc-200 mr-4'}">
            <div class="flex items-center justify-between text-[10px] text-zinc-500 mb-0.5">
              <span>${isUser ? escapeHtmlStr(t('ai.role_you')) : `${renderIcon('flame', 'w-3 h-3')} Alcheire AI`}</span>
              ${turn.model ? `<span class="font-mono">${escapeHtmlStr(turn.model)}</span>` : ''}
            </div>
            ${imgHtml}
            <div class="whitespace-pre-line leading-relaxed text-xs">${isUser ? escapeHtmlStr(turn.text) : formatAiMarkdownHtml(turn.text)}</div>
          </div>
        `;
      }).join('');
      box.scrollTop = box.scrollHeight;
    }

    let _aiAnimeChatReqSeq = 0;
    let _aiAnimeChatAbort = null;
    let _aiSubTranslateReqSeq = 0;
    let _aiSubTranslateAbort = null;

    async function sendAiAnimeChat() {
      if (!currentAnime) return;
      const inp = document.getElementById('aiChatInput');
      const btn = document.getElementById('aiChatSendBtn');
      const msg = (inp?.value || '').trim();
      const pendingImg = _aiChatPendingImages.anime || '';
      if (!msg && !pendingImg) return;
      const displayMsg = msg || t('ai.inspect_screenshot');

      if (_aiAnimeChatAbort) {
        try { _aiAnimeChatAbort.abort(); } catch (_) {}
      }
      const abortCtrl = typeof AbortController === 'function' ? new AbortController() : null;
      _aiAnimeChatAbort = abortCtrl;

      const reqAnimeId = currentAnime.id;
      const reqSeasonNum = Number(currentEpisode?.seasonNumber || 1);
      const reqEpNum = Number(currentEpisode?.episodeNumber || 1);
      const reqSeq = ++_aiAnimeChatReqSeq;

      if (reqAnimeId !== aiChatAnimeId) {
        aiChatAnimeId = reqAnimeId;
        aiChatHistory = [];
      }
      const priorHistory = _buildAiPriorHistory(aiChatHistory);
      aiChatHistory.push({ role: 'user', text: displayMsg, imageData: pendingImg });
      _pruneAiChatHistory(aiChatHistory);
      if (inp) inp.value = '';
      clearAiChatPendingImage('anime');
      _renderAiChatMessages();

      if (btn) {
        btn.disabled = true;
        btn.textContent = '...';
      }
      try {
        const res = await apiFetch('/api/ai/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            animeId: reqAnimeId,
            seasonNumber: reqSeasonNum,
            episodeNumber: reqEpNum,
            message: msg,
            imageData: pendingImg,
            history: priorHistory
          }),
          signal: abortCtrl ? abortCtrl.signal : undefined,
          timeoutMs: 90000
        });
        if (reqSeq !== _aiAnimeChatReqSeq || aiChatAnimeId !== reqAnimeId || !currentAnime || currentAnime.id !== reqAnimeId) return;
        const data = await res.json().catch(() => ({}));
        if (reqSeq !== _aiAnimeChatReqSeq || aiChatAnimeId !== reqAnimeId || !currentAnime || currentAnime.id !== reqAnimeId) return;
        if (!res.ok) {
          aiChatHistory.push({ role: 'model', text: t('ai.err_prefix', { error: data.error || res.status }), isError: true });
        } else {
          aiChatHistory.push({ role: 'model', text: data.reply || '', model: data.model || '' });
        }
        _pruneAiChatHistory(aiChatHistory);
        _renderAiChatMessages();
      } catch (e) {
        if (reqSeq === _aiAnimeChatReqSeq && aiChatAnimeId === reqAnimeId) {
          const errText = (e && e.name === 'AbortError') ? t('ai.request_timeout_err') : t('ai.conn_check');
          aiChatHistory.push({ role: 'model', text: errText, isError: true });
          _pruneAiChatHistory(aiChatHistory);
          _renderAiChatMessages();
        }
      } finally {
        if (reqSeq === _aiAnimeChatReqSeq) {
          if (_aiAnimeChatAbort === abortCtrl) _aiAnimeChatAbort = null;
          if (btn) {
            btn.disabled = false;
            btn.textContent = t('ai.send_btn');
          }
        }
      }
    }

    async function translateCurrentEpisodeSubtitle() {
      if (!currentAnime || !currentEpisode) return;
      if (_aiSubTranslateAbort) {
        try { _aiSubTranslateAbort.abort(); } catch (_) {}
      }
      const abortCtrl = typeof AbortController === 'function' ? new AbortController() : null;
      _aiSubTranslateAbort = abortCtrl;
      const reqAnimeId = currentAnime.id;
      const reqEpId = currentEpisode.id;
      const reqSeq = ++_aiSubTranslateReqSeq;
      const btn = document.getElementById('aiTranslateSubBtn');
      const statusEl = document.getElementById('aiSubTranslateStatus');
      const subs = Array.isArray(currentEpisode.subtitles) ? currentEpisode.subtitles : [];
      if (subs.length === 0) {
        showFloatingToast(t('ai.no_ext_sub'));
        return;
      }
      const srcSub = subs.find(s => s.lang === 'en') || subs.find(s => !(s.label || '').includes('(AI)')) || subs[0];

      if (btn) {
        btn.disabled = true;
        setElementIconText(btn, 'clock', t('ai.translating_btn'), 'w-3.5 h-3.5');
      }
      if (statusEl) statusEl.textContent = t('ai.translating_sub_status');

      try {
        const res = await apiFetch('/api/ai/translate-subtitle', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            animeId: reqAnimeId,
            episodeId: reqEpId,
            sourceUrl: srcSub?.url || ''
          }),
          signal: abortCtrl ? abortCtrl.signal : undefined,
          timeoutMs: 120000
        });
        if (reqSeq !== _aiSubTranslateReqSeq || !currentAnime || currentAnime.id !== reqAnimeId || !currentEpisode || currentEpisode.id !== reqEpId) return;
        const data = await res.json().catch(() => ({}));
        if (reqSeq !== _aiSubTranslateReqSeq || !currentAnime || currentAnime.id !== reqAnimeId || !currentEpisode || currentEpisode.id !== reqEpId) return;
        if (!res.ok) {
          if (statusEl) statusEl.textContent = t('ai.err_prefix', { error: data.error || res.status });
          showFloatingToast(t('ai.sub_translate_failed', { error: data.error || res.status }));
          return;
        }

        const updatedSubs = Array.isArray(data.subtitles)
          ? data.subtitles
          : (data && data.subtitle ? [...subs, data.subtitle] : subs);
        currentEpisode.subtitles = updatedSubs;

        // Re-attach tracks cleanly and switch active track immediately to translated Turkish
        if (video) {
          video.querySelectorAll('track').forEach(t => t.remove());
          updatedSubs.forEach(s => {
            if (!s || !s.url) return;
            const trk = document.createElement('track');
            trk.kind = 'subtitles';
            trk.srclang = s.lang || 'tr';
            trk.label = s.label || t('ai.sub_lang_tr');
            trk.src = s.url;
            if (data.subtitle && s.url === data.subtitle.url) trk.default = true;
            video.appendChild(trk);
          });
          setTimeout(() => {
            if (reqSeq !== _aiSubTranslateReqSeq || !currentEpisode || currentEpisode.id !== reqEpId) return;
            try {
              const tt = video.textTracks || [];
              for (let i = 0; i < tt.length; i++) {
                tt[i].mode = (tt[i].label === (data.subtitle?.label || t('ai.sub_lang_tr_ai'))) ? 'showing' : 'disabled';
              }
            } catch (err) {}
          }, 120);
        }

        if (statusEl) {
          setElementIconText(statusEl, 'check', t('ai.sub_saved_status', { file: data.fileName || '.tr.vtt', count: data.cueCount || 0, model: data.model || 'gemini' }), 'w-3.5 h-3.5');
        }
        showFloatingToast(t('ai.sub_applied_toast', { count: data.cueCount || 0 }), 3000, 'globe');
      } catch (e) {
        if (reqSeq === _aiSubTranslateReqSeq && currentEpisode && currentEpisode.id === reqEpId) {
          if (statusEl) statusEl.textContent = t('ai.net_err_short');
          showFloatingToast(t('ai.sub_net_err'));
        }
      } finally {
        if (reqSeq === _aiSubTranslateReqSeq) {
          if (_aiSubTranslateAbort === abortCtrl) _aiSubTranslateAbort = null;
          if (btn) {
            btn.disabled = false;
            setElementIconText(btn, 'globe', t('ai.translate_sub_btn'), 'w-3.5 h-3.5');
          }
        }
      }
    }

    /* =========================================================================
     * ANIME NEWS HUB & BATCH GEMINI AI TRANSLATION
     * ========================================================================= */
    const STORAGE_CACHED_NEWS_KEY = 'animestreamhub_cached_news_v1';
    let animeNewsItems = [];
    let activeNewsCategory = 'all';
    const newsOriginalViewIds = new Set();
    let isNewsTranslating = false;

    const STANDALONE_FALLBACK_NEWS = [
      {
        id: 'fb_kimetsu_mugen',
        title: 'Demon Slayer: Kimetsu no Yaiba Infinity Castle Film Trilogy Reveals New Production Details',
        summary: 'ufotable highlights theatrical animation milestones and international screening momentum for the Infinity Castle arc adaptation.',
        link: 'https://www.animenewsnetwork.com/news/',
        source: 'Anime News Network',
        category: 'duyuru',
        publishedAt: '2026-11-15T12:00:00+00:00',
        inLibrary: true,
        matchedAnimeId: 'kimetsu-no-yaiba-mugen-jou-hen',
        matchedAnimeTitle: 'Kimetsu no Yaiba: Mugen Jou-hen',
        searchQuery: 'Kimetsu no Yaiba'
      },
      {
        id: 'fb_steins_gate',
        title: 'Steins;Gate 15th Anniversary Retrospective & Blu-ray Archive Project Announced',
        summary: 'White Fox and MAGES celebrate the classic time-travel thriller with new commemorative artwork and orchestral concert dates.',
        link: 'https://myanimelist.net/news',
        source: 'MyAnimeList',
        category: 'duyuru',
        publishedAt: '2026-11-14T15:30:00+00:00',
        inLibrary: true,
        matchedAnimeId: 'steins-gate',
        matchedAnimeTitle: 'Steins;Gate',
        searchQuery: 'Steins;Gate'
      },
      {
        id: 'fb_cyberpunk_edgerunners',
        title: 'Studio Trigger Reflects on Cyberpunk: Edgerunners Success & Upcoming Night City Animation',
        summary: 'Directors discuss the visual pacing, soundtrack design, and enduring fan reception behind the sci-fi series.',
        link: 'https://www.animenewsnetwork.com/news/',
        source: 'Anime News Network',
        category: 'anime',
        publishedAt: '2026-11-13T10:15:00+00:00',
        inLibrary: true,
        matchedAnimeId: 'cyberpunk-edgerunners',
        matchedAnimeTitle: 'Cyberpunk: Edgerunners',
        searchQuery: 'Cyberpunk: Edgerunners'
      },
      {
        id: 'fb_summertime_render',
        title: 'Summertime Render Creator Shares Behind-the-Scenes Mystery Storyboarding Insights',
        summary: 'Yasuki Tanaka and OLM staff revisit Hitogashima\'s time-loop suspense structure and key sound direction choices.',
        link: 'https://myanimelist.net/news',
        source: 'MyAnimeList',
        category: 'anime',
        publishedAt: '2026-11-12T09:00:00+00:00',
        inLibrary: true,
        matchedAnimeId: 'summertime-render',
        matchedAnimeTitle: 'Summertime Render',
        searchQuery: 'Summertime Render'
      }
    ];

    function loadCachedNewsItems() {
      try {
        const raw = localStorage.getItem(STORAGE_CACHED_NEWS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0) {
            return parsed.items;
          }
        }
      } catch (e) {}
      return STANDALONE_FALLBACK_NEWS;
    }

    function persistCachedNewsItems(items) {
      if (!Array.isArray(items) || items.length === 0) return;
      try {
        localStorage.setItem(STORAGE_CACHED_NEWS_KEY, JSON.stringify({
          fetchedAt: Date.now(),
          items: items.slice(0, 30)
        }));
      } catch (e) {}
    }

    function formatNewsDateLabel(isoStr) {
      if (!isoStr) return t('news.recent');
      try {
        const dt = new Date(isoStr);
        if (!Number.isNaN(dt.getTime())) {
          const lang = (typeof getCurrentLanguage === 'function') ? getCurrentLanguage() : 'tr';
          const locale = lang === 'en' ? 'en-US' : (lang === 'de' ? 'de-DE' : 'tr-TR');
          return dt.toLocaleDateString(locale, { day: '2-digit', month: 'short', year: 'numeric' });
        }
      } catch (e) {}
      return t('news.recent');
    }

    function getNewsCategoryBadge(cat) {
      if (cat === 'duyuru') return `<span class="inline-flex items-center gap-1">${renderIcon('megaphone', 'w-3 h-3')}<span>${escapeHtmlStr(t('news.cat_announce'))}</span></span>`;
      if (cat === 'manga') return `<span class="inline-flex items-center gap-1">${renderIcon('book', 'w-3 h-3')}<span>${escapeHtmlStr(t('news.cat_manga'))}</span></span>`;
      return `<span class="inline-flex items-center gap-1">${renderIcon('film', 'w-3 h-3')}<span>${escapeHtmlStr(t('news.cat_anime'))}</span></span>`;
    }

    function setNewsCategoryFilter(cat, btnEl) {
      activeNewsCategory = cat || 'all';
      document.querySelectorAll('.news-cat-chip').forEach(b => {
        b.className = 'news-cat-chip ash-cinema-chip min-h-[32px] shrink-0 whitespace-nowrap px-3.5 py-1 text-xs font-medium transition';
      });
      if (btnEl) {
        btnEl.className = 'news-cat-chip ash-cinema-chip min-h-[32px] shrink-0 whitespace-nowrap px-3.5 py-1 text-xs font-semibold bg-accent transition';
      }
      renderNewsPage();
    }

    function toggleNewsOriginalText(newsId) {
      if (!newsId) return;
      if (newsOriginalViewIds.has(newsId)) newsOriginalViewIds.delete(newsId);
      else newsOriginalViewIds.add(newsId);
      renderHomeNewsStrip();
      renderNewsPage();
    }

    function getFilteredNewsItems() {
      const list = Array.isArray(animeNewsItems) ? animeNewsItems : [];
      if (activeNewsCategory === 'library') {
        return list.filter(it => Boolean(it && it.inLibrary));
      }
      if (activeNewsCategory === 'duyuru') {
        return list.filter(it => it && it.category === 'duyuru');
      }
      if (activeNewsCategory === 'anime') {
        return list.filter(it => it && it.category !== 'duyuru');
      }
      return list;
    }

    function _getLocalizedNewsText(item) {
      const id = String(item.id || '');
      const lang = (typeof getCurrentLanguage === 'function') ? getCurrentLanguage() : 'tr';
      const fbTitleKey = 'news.' + id + '_title';
      const fbSumKey = 'news.' + id + '_summary';
      const localizedFbTitle = (id.startsWith('fb_') && lang === 'tr') ? t(fbTitleKey) : '';
      const localizedFbSum = (id.startsWith('fb_') && lang === 'tr') ? t(fbSumKey) : '';
      const titleTr = (item.titleTr && item.titleTr.trim()) ? item.titleTr : (localizedFbTitle !== fbTitleKey ? localizedFbTitle : '');
      const summaryTr = (item.summaryTr && item.summaryTr.trim()) ? item.summaryTr : (localizedFbSum !== fbSumKey ? localizedFbSum : '');
      const hasTr = Boolean(titleTr || summaryTr);
      const showOriginal = newsOriginalViewIds.has(id);
      const useTranslated = hasTr && !showOriginal && (lang === 'tr' || Boolean(item.titleTr && item.titleTr.trim()));
      const displayTitle = (useTranslated && titleTr) ? titleTr : ((id.startsWith('fb_') && lang === 'de' && !showOriginal) ? (t(fbTitleKey) !== fbTitleKey ? t(fbTitleKey) : (item.title || t('news.item_fallback'))) : (item.title || t('news.item_fallback')));
      const displaySummary = (useTranslated && summaryTr) ? summaryTr : ((id.startsWith('fb_') && lang === 'de' && !showOriginal) ? (t(fbSumKey) !== fbSumKey ? t(fbSumKey) : (item.summary || '')) : (item.summary || ''));
      return { id, hasTr, showOriginal, displayTitle, displaySummary };
    }

    function buildNewsCardHtml(item, compact = false) {
      const { id, hasTr, showOriginal, displayTitle, displaySummary } = _getLocalizedNewsText(item);
      const safeLink = sanitizeHttpOrLocalUrl(item.link || '');
      const searchQuery = String(item.searchQuery || item.matchedAnimeTitle || item.title || '').slice(0, 80);

      const libBadge = item.inLibrary && item.matchedAnimeId
        ? `<button data-anime-id="${escapeHtmlStr(item.matchedAnimeId)}" onclick="event.stopPropagation(); if(typeof openSeriesDetail==='function'){openSeriesDetail(this.dataset.animeId);}else{openAnimeDetails(this.dataset.animeId);}" class="px-2 py-0.5 rounded bg-accent-subtle text-accent border border-accent-subtle text-[10px] font-semibold hover:opacity-85 transition whitespace-nowrap" title="${escapeHtmlStr(item.matchedAnimeTitle || t('news.open_lib_title'))}">${renderIcon('pin', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('news.in_library'))}</button>`
        : '';
      const langBadge = hasTr && !showOriginal
        ? `<span class="px-1.5 py-0.5 rounded bg-emerald-950/70 border border-emerald-800/60 text-emerald-300 text-[10px] font-medium whitespace-nowrap">${renderIcon('globe', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('news.tr_badge'))}</span>`
        : '';

      const newsWlTitle = String(item.matchedAnimeTitle || item.searchQuery || item.title || '').trim().slice(0, 140);
      const newsWlBtn = (!item.inLibrary && newsWlTitle && typeof renderQuickWatchlistButtonHtml === 'function')
        ? renderQuickWatchlistButtonHtml({
            title: newsWlTitle,
            note: t('news.added_note', { source: item.source || 'RSS', title: String(displayTitle || '').slice(0, 140) }),
            source: 'news'
          }, compact ? 'micro' : 'sm')
        : '';

      if (compact) {
        return `
          <div class="rounded-xl bg-[#12141A] border border-zinc-800/90 hover:border-zinc-700 p-3 flex flex-col justify-between gap-2 transition">
            <div class="space-y-1.5">
              <div class="flex items-center justify-between gap-1.5 flex-wrap">
                <span class="text-[10px] font-mono text-zinc-400 truncate">${escapeHtmlStr(item.source || 'RSS')} • ${escapeHtmlStr(formatNewsDateLabel(item.publishedAt))}</span>
                ${libBadge || `<span class="text-[10px] px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-400 whitespace-nowrap">${getNewsCategoryBadge(item.category)}</span>`}
              </div>
              <h4 class="text-xs font-bold text-zinc-100 line-clamp-2 leading-snug" title="${escapeHtmlStr(displayTitle)}">${escapeHtmlStr(displayTitle)}</h4>
              <p class="text-[11px] text-zinc-400 line-clamp-2 leading-relaxed">${escapeHtmlStr(displaySummary)}</p>
            </div>
            <div class="flex items-center justify-between gap-1.5 pt-1 border-t border-zinc-800/60">
              <div class="flex items-center gap-2 min-w-0">
                ${hasTr
                  ? `<button data-news-id="${escapeHtmlStr(id)}" onclick="toggleNewsOriginalText(this.dataset.newsId)" class="text-[10px] text-zinc-400 hover:text-white transition whitespace-nowrap">${showOriginal ? `${renderIcon('globe', 'w-3 h-3')} ${escapeHtmlStr(t('news.tr_badge'))}` : escapeHtmlStr(t('news.orig_short'))}</button>`
                  : `<button data-news-id="${escapeHtmlStr(id)}" onclick="translateSingleNewsItem(this.dataset.newsId)" class="text-[10px] text-accent hover:underline font-medium whitespace-nowrap">${renderIcon('globe', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('news.read_tr'))}</button>`}
                ${newsWlBtn}
              </div>
              ${safeLink
                ? `<a href="${escapeHtmlStr(safeLink)}" target="_blank" rel="noopener noreferrer" class="text-[10px] text-zinc-300 hover:text-white font-medium whitespace-nowrap">${escapeHtmlStr(t('news.go_source'))}</a>`
                : `<button onclick="navigateTo('news')" class="text-[10px] text-accent hover:underline font-medium">${escapeHtmlStr(t('news.detail_arrow'))}</button>`}
            </div>
          </div>
        `;
      }

      return `
        <article class="ash-panel rounded-2xl overflow-hidden flex flex-col justify-between gap-3.5 hover:bg-[#161923] transition">
          <div class="h-1 w-full bg-gradient-to-r from-white/15 via-accent/45 to-transparent"></div>
          <div class="px-4 sm:px-5 pt-1 space-y-2.5">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <div class="flex items-center gap-2 flex-wrap text-[10px]">
                <span lang="en" class="font-semibold uppercase tracking-wider text-zinc-300">${escapeHtmlStr(item.source || 'RSS')}</span>
                <span class="text-zinc-600">•</span>
                <span class="text-zinc-400">${getNewsCategoryBadge(item.category)}</span>
                ${langBadge}
              </div>
              <span class="text-[10px] text-zinc-500">${escapeHtmlStr(formatNewsDateLabel(item.publishedAt))}</span>
            </div>
            ${libBadge ? `<div>${libBadge}</div>` : ''}
            <h3 class="text-sm sm:text-base font-bold text-white leading-snug">${escapeHtmlStr(displayTitle)}</h3>
            <p class="text-xs text-zinc-300/85 leading-relaxed line-clamp-4">${escapeHtmlStr(displaySummary)}</p>
          </div>
          <div class="px-4 sm:px-5 pb-4 pt-3 border-t border-white/[0.05] flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2 flex-wrap">
              ${hasTr
                ? `<button data-news-id="${escapeHtmlStr(id)}" onclick="toggleNewsOriginalText(this.dataset.newsId)" class="min-h-[30px] px-2.5 py-1 rounded-lg ash-btn-secondary text-[11px] font-medium text-zinc-200 hover:text-white transition">${showOriginal ? `${renderIcon('globe', 'w-3 h-3')} ${escapeHtmlStr(t('news.show_tr'))}` : `${renderIcon('globe', 'w-3 h-3')} ${escapeHtmlStr(t('news.show_orig'))}`}</button>`
                : `<button data-news-id="${escapeHtmlStr(id)}" onclick="translateSingleNewsItem(this.dataset.newsId)" class="min-h-[30px] px-2.5 py-1 rounded-lg bg-accent-subtle border border-accent-subtle text-accent-light text-[11px] font-semibold hover:opacity-90 transition">${renderIcon('globe', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('news.read_tr_ai'))}</button>`}
              ${newsWlBtn}
              <button data-search-query="${escapeHtmlStr(searchQuery)}" onclick="openAniListSearch(this.dataset.searchQuery)" class="min-h-[30px] px-2.5 py-1 rounded-lg ash-btn-secondary text-[11px] font-medium text-zinc-200 hover:text-white transition" title="${escapeHtmlStr(t('ai.search_anilist'))}">${renderIcon('external', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('ai.search_anilist'))}</button>
            </div>
            ${safeLink ? `<a href="${escapeHtmlStr(safeLink)}" target="_blank" rel="noopener noreferrer" class="min-h-[30px] px-2.5 py-1 rounded-lg ash-btn-secondary text-[11px] font-semibold text-white inline-flex items-center gap-1 transition whitespace-nowrap">${escapeHtmlStr(t('news.open_source'))}</a>` : ''}
          </div>
        </article>
      `;
    }

    function renderHomeNewsStrip() {
      const grid = document.getElementById('homeNewsStripGrid');
      if (!grid) return;
      const items = (Array.isArray(animeNewsItems) && animeNewsItems.length > 0)
        ? animeNewsItems.slice(0, 4)
        : [];
      if (items.length === 0) {
        grid.innerHTML = `<div class="col-span-full text-xs text-zinc-500 py-2">${escapeHtmlStr(t('news.none_loaded'))}</div>`;
        return;
      }
      grid.innerHTML = items.map(it => buildNewsCardHtml(it, true)).join('');
    }

    function buildFeaturedNewsBannerHtml(item) {
      const { id, hasTr, showOriginal, displayTitle, displaySummary } = _getLocalizedNewsText(item);
      const safeLink = sanitizeHttpOrLocalUrl(item.link || '');
      const searchQuery = String(item.searchQuery || item.matchedAnimeTitle || item.title || '').slice(0, 80);

      const libBadge = item.inLibrary && item.matchedAnimeId
        ? `<button data-anime-id="${escapeHtmlStr(item.matchedAnimeId)}" onclick="event.stopPropagation(); if(typeof openSeriesDetail==='function'){openSeriesDetail(this.dataset.animeId);}else{openAnimeDetails(this.dataset.animeId);}" class="px-2.5 py-0.5 rounded-full bg-accent-subtle text-accent border border-accent-subtle text-[11px] font-semibold hover:opacity-85 transition whitespace-nowrap" title="${escapeHtmlStr(item.matchedAnimeTitle || t('news.open_lib_title'))}">${renderIcon('pin', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('news.in_library_series', { title: item.matchedAnimeTitle || t('news.open_series_short') }))}</button>`
        : '';
      const featWlTitle = String(item.matchedAnimeTitle || item.searchQuery || item.title || '').trim().slice(0, 140);
      const featWlBtn = (!item.inLibrary && featWlTitle && typeof renderQuickWatchlistButtonHtml === 'function')
        ? renderQuickWatchlistButtonHtml({
            title: featWlTitle,
            note: t('news.featured_added_note', { source: item.source || 'RSS', title: String(displayTitle || '').slice(0, 140) }),
            source: 'news'
          }, 'md')
        : '';

      return `
        <article class="md:col-span-2 lg:col-span-3 rounded-2xl bg-gradient-to-br from-[#171b26] via-[#12151e] to-[#0d0f15] border border-white/[0.08] p-5 sm:p-6 flex flex-col justify-between gap-4 shadow-xl">
          <div class="space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex flex-wrap items-center gap-2 text-[11px]">
                <span class="px-2 py-0.5 rounded-full bg-white/10 text-white text-[10px] font-bold uppercase tracking-wider">${escapeHtmlStr(t('news.featured_badge'))}</span>
                <span lang="en" class="font-semibold text-zinc-300">${escapeHtmlStr(item.source || 'RSS')}</span>
                <span class="text-zinc-600">•</span>
                <span class="text-zinc-400">${getNewsCategoryBadge(item.category)}</span>
                ${hasTr && !showOriginal ? `<span class="px-2 py-0.5 rounded bg-emerald-950/60 text-emerald-300 text-[10px] font-medium inline-flex items-center gap-1">${renderIcon('globe', 'w-3 h-3')} ${escapeHtmlStr(t('news.tr_badge'))}</span>` : ''}
                ${libBadge}
              </div>
              <span class="text-[11px] text-zinc-400">${escapeHtmlStr(formatNewsDateLabel(item.publishedAt))}</span>
            </div>
            <h3 class="text-lg sm:text-xl font-bold text-white leading-snug max-w-4xl">${escapeHtmlStr(displayTitle)}</h3>
            <p class="text-xs sm:text-sm text-zinc-300/90 leading-relaxed max-w-4xl">${escapeHtmlStr(displaySummary)}</p>
          </div>
          <div class="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-white/[0.06]">
            <div class="flex items-center gap-2 flex-wrap">
              ${hasTr
                ? `<button data-news-id="${escapeHtmlStr(id)}" onclick="toggleNewsOriginalText(this.dataset.newsId)" class="min-h-[34px] px-3 py-1.5 rounded-lg ash-btn-secondary text-xs font-medium text-zinc-200 hover:text-white transition">${showOriginal ? `${renderIcon('globe', 'w-3 h-3')} ${escapeHtmlStr(t('news.show_tr'))}` : `${renderIcon('globe', 'w-3 h-3')} ${escapeHtmlStr(t('news.show_orig'))}`}</button>`
                : `<button data-news-id="${escapeHtmlStr(id)}" onclick="translateSingleNewsItem(this.dataset.newsId)" class="min-h-[34px] px-3 py-1.5 rounded-lg bg-accent-subtle border border-accent-subtle text-accent-light text-xs font-semibold hover:opacity-90 transition">${renderIcon('globe', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('news.read_tr_ai'))}</button>`}
              ${featWlBtn}
              <button data-search-query="${escapeHtmlStr(searchQuery)}" onclick="openAniListSearch(this.dataset.searchQuery)" class="min-h-[34px] px-3 py-1.5 rounded-lg ash-btn-secondary text-xs font-medium text-zinc-200 hover:text-white transition">${renderIcon('external', 'w-3.5 h-3.5')} ${escapeHtmlStr(t('ai.search_anilist'))}</button>
            </div>
            ${safeLink ? `<a href="${escapeHtmlStr(safeLink)}" target="_blank" rel="noopener noreferrer" class="min-h-[34px] px-3.5 py-1.5 rounded-lg ash-btn-primary text-xs font-bold inline-flex items-center gap-1 transition whitespace-nowrap">${escapeHtmlStr(t('news.open_source'))}</a>` : ''}
          </div>
        </article>
      `;
    }

    function renderNewsPage() {
      const grid = document.getElementById('newsPageGrid');
      if (!grid) return;
      const filtered = getFilteredNewsItems();
      if (filtered.length === 0) {
        grid.innerHTML = `<div class="col-span-full ash-panel rounded-2xl p-8 text-center text-xs text-zinc-400">${escapeHtmlStr(t('news.none_category'))}</div>`;
        return;
      }
      const featuredHtml = buildFeaturedNewsBannerHtml(filtered[0]);
      const restHtml = filtered.slice(1).map(it => buildNewsCardHtml(it, false)).join('');
      grid.innerHTML = featuredHtml + restHtml;
    }

    let _newsFetchReqSeq = 0;
    let _newsFetchAbort = null;

    async function fetchAnimeNews(forceRefresh = false) {
      const badge = document.getElementById('newsStatusBadge');
      const refreshBtn = document.getElementById('newsRefreshBtn');
      if (_newsFetchAbort) {
        try { _newsFetchAbort.abort(); } catch (_) {}
      }
      const abortCtrl = typeof AbortController === 'function' ? new AbortController() : null;
      _newsFetchAbort = abortCtrl;
      const mySeq = ++_newsFetchReqSeq;

      if (badge && forceRefresh) badge.textContent = t('news.refreshing');
      if (refreshBtn) refreshBtn.disabled = true;

      if (!animeNewsItems || animeNewsItems.length === 0) {
        animeNewsItems = loadCachedNewsItems();
        renderHomeNewsStrip();
        renderNewsPage();
      }

      try {
        const res = await apiFetch('/api/news' + (forceRefresh ? '?force=1' : ''), {
          signal: abortCtrl ? abortCtrl.signal : undefined,
          timeoutMs: 15000
        });
        if (mySeq !== _newsFetchReqSeq) return;
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          if (mySeq !== _newsFetchReqSeq) return;
          if (Array.isArray(data.items) && data.items.length > 0) {
            animeNewsItems = data.items;
            persistCachedNewsItems(animeNewsItems);
            if (badge) {
              const cnt = animeNewsItems.length;
              badge.textContent = data.offline
                ? t('news.badge_offline', { count: cnt })
                : (data.cached
                    ? t('news.badge_cache', { count: cnt })
                    : t('news.badge_live', { count: cnt }));
            }
            renderHomeNewsStrip();
            renderNewsPage();
            if (forceRefresh) showFloatingToast(t('news.refreshed_toast', { count: animeNewsItems.length }), 3000, 'news');
            return;
          }
        }
      } catch (e) {
        if (mySeq !== _newsFetchReqSeq) return;
        if (badge) badge.textContent = t('news.badge_offline', { count: animeNewsItems.length });
      } finally {
        if (mySeq === _newsFetchReqSeq) {
          if (_newsFetchAbort === abortCtrl) _newsFetchAbort = null;
          if (refreshBtn) refreshBtn.disabled = false;
        }
      }
      if (mySeq === _newsFetchReqSeq) {
        renderHomeNewsStrip();
        renderNewsPage();
      }
    }

    async function translateNewsItemsWithAi(targetIds = null) {
      if (isNewsTranslating) return;
      isNewsTranslating = true;
      const pageBtn = document.getElementById('newsTranslateAllBtn');
      const homeBtn = document.getElementById('homeNewsTranslateBtn');
      if (pageBtn) { pageBtn.disabled = true; setElementIconText(pageBtn, 'clock', t('news.summarizing'), 'w-3.5 h-3.5'); }
      if (homeBtn) { homeBtn.disabled = true; setElementIconText(homeBtn, 'clock', t('news.summarizing'), 'w-3 h-3'); }

      const abortCtrl = typeof AbortController === 'function' ? new AbortController() : null;
      try {
        const res = await apiFetch('/api/news/translate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(targetIds ? { ids: targetIds } : {}),
          signal: abortCtrl ? abortCtrl.signal : undefined,
          timeoutMs: 90000
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          showFloatingToast(data.error || t('news.translate_failed'));
          return;
        }
        const trMap = data.translations || {};
        animeNewsItems = (animeNewsItems || []).map(it => {
          const tr = trMap[it.id];
          if (!tr) return it;
          return Object.assign({}, it, {
            titleTr: tr.titleTr || it.titleTr || '',
            summaryTr: tr.summaryTr || it.summaryTr || ''
          });
        });
        persistCachedNewsItems(animeNewsItems);
        renderHomeNewsStrip();
        renderNewsPage();
        if (data.alreadyTranslated) {
          showFloatingToast(t('news.already_translated'), 3000, 'check');
        } else {
          showFloatingToast(t('news.translated_count', { count: data.translatedCount || 0, model: data.usedModel || 'AI' }), 3000, 'sparkles');
        }
      } catch (e) {
        showFloatingToast(t('news.translate_net_err'));
      } finally {
        isNewsTranslating = false;
        if (pageBtn) { pageBtn.disabled = false; setElementIconText(pageBtn, 'sparkles', t('news.translate_all_btn'), 'w-3.5 h-3.5'); }
        if (homeBtn) { homeBtn.disabled = false; setElementIconText(homeBtn, 'sparkles', t('news.translate_home_btn'), 'w-3 h-3'); }
      }
    }

    function translateSingleNewsItem(newsId) {
      if (!newsId) return;
      translateNewsItemsWithAi([newsId]);
    }

    function translateVisibleNewsWithAi() {
      const visible = getFilteredNewsItems().slice(0, 8);
      const untranslatedIds = visible
        .filter(it => it && !(it.titleTr && it.summaryTr))
        .map(it => it.id);
      if (untranslatedIds.length === 0) {
        showFloatingToast(t('news.already_summarized'), 3000, 'check');
        return;
      }
      translateNewsItemsWithAi(untranslatedIds);
    }

    function formatTime(sec) {
      const s = Math.max(0, Math.floor(sec || 0));
      const m = Math.floor(s / 60);
      const remSec = s % 60;
      const mm = m < 10 ? '0' + m : '' + m;
      const ss = remSec < 10 ? '0' + remSec : '' + remSec;
      return mm + ':' + ss;
    }

    function showPlayerToast(msg, icon = '') {
      if (!playerToast) return;
      const parsed = _extractLeadingAshIcon(msg, icon);
      if (typeof playerToast.replaceChildren === 'function' && typeof document !== 'undefined' && typeof document.createElementNS === 'function') {
        const wrap = document.createElement('span');
        wrap.className = 'inline-flex items-center gap-1.5';
        wrap.appendChild(createIconElement(parsed.iconName, 'w-3.5 h-3.5 text-accent shrink-0'));
        const txt = document.createElement('span');
        txt.textContent = parsed.text;
        wrap.appendChild(txt);
        playerToast.replaceChildren(wrap);
      } else {
        playerToast.textContent = parsed.text;
      }
      playerToast.style.opacity = '1';
      setTimeout(() => {
        playerToast.style.opacity = '0';
      }, 2500);
    }

    function showFloatingToast(msg, durationMs = 3000, icon = 'zap') {
      const container = document.getElementById('toastContainer');
      if (!container) return;
      const parsed = _extractLeadingAshIcon(msg, icon === 'zap' ? '' : icon);
      const finalIcon = (icon && icon !== 'zap') ? resolveAshIconName(icon, parsed.iconName) : parsed.iconName;
      const toast = document.createElement('div');
      toast.className = 'px-4 py-2.5 rounded-xl bg-zinc-900 border border-zinc-700 text-xs text-white shadow-xl flex items-center gap-2 transform transition-all duration-300 translate-y-2 opacity-0 pointer-events-auto';
      const iconSpan = document.createElement('span');
      iconSpan.className = 'inline-flex items-center justify-center text-accent shrink-0';
      iconSpan.appendChild(createIconElement(finalIcon, 'w-4 h-4'));
      const textSpan = document.createElement('span');
      textSpan.textContent = parsed.text;
      toast.appendChild(iconSpan);
      toast.appendChild(textSpan);
      container.appendChild(toast);

      requestAnimationFrame(() => {
        toast.classList.remove('translate-y-2', 'opacity-0');
      });

      const hideDelay = Math.max(1200, Number(durationMs) || 3000);
      setTimeout(() => {
        toast.classList.add('translate-y-2', 'opacity-0');
        setTimeout(() => toast.remove(), 300);
      }, hideDelay);
    }
    /* =========================================================================
     * ALCHEIRE AI LEFT DRAWER ENGINE (GPU Slide + Full Site Context)
     * ========================================================================= */
    const _alcheireAiDrawerState = {
      isOpen: false,
      history: [],
      reqSeq: 0,
      isSending: false,
      abortController: null
    };

    function getAlcheireDrawerQuickPrompts() {
      return [
        t('ai.drawer_prompt_1'),
        t('ai.drawer_prompt_2'),
        t('ai.drawer_prompt_3'),
        t('ai.drawer_prompt_4')
      ];
    }

    function isAlcheireAiDrawerOpen() {
      return Boolean(_alcheireAiDrawerState.isOpen);
    }

    function _syncAlcheireDrawerNoKeyBanner() {
      const banner = document.getElementById('alcheireDrawerNoKeyBanner');
      if (!banner) return;
      const hasKey = Boolean(typeof aiConfigState !== 'undefined' && aiConfigState && aiConfigState.hasKey);
      banner.classList.toggle('hidden', hasKey);
    }

    function syncAlcheireAiDrawerHandleVisibility() {
      const handle = document.getElementById('alcheireAiDrawerHandle');
      if (!handle || !handle.classList) return;
      const isFs = typeof document !== 'undefined' && Boolean(document.fullscreenElement);
      const isLocked = typeof isPlayerScreenLocked !== 'undefined' && Boolean(isPlayerScreenLocked);
      if ((isFs || isLocked) && _alcheireAiDrawerState.isOpen) {
        closeAlcheireAiDrawer();
      }
      const shouldHide = isFs || isLocked || _alcheireAiDrawerState.isOpen;
      handle.classList.toggle('is-hidden', shouldHide);
    }

    async function openAlcheireAiDrawer() {
      const drawer = document.getElementById('alcheireAiDrawer');
      const backdrop = document.getElementById('alcheireAiDrawerBackdrop');
      if (!drawer) return;
      if ((typeof document !== 'undefined' && document.fullscreenElement) || (typeof isPlayerScreenLocked !== 'undefined' && isPlayerScreenLocked)) {
        return;
      }
      _alcheireAiDrawerState.isOpen = true;
      drawer.classList.add('is-open');
      if (backdrop) backdrop.classList.add('is-open');
      syncAlcheireAiDrawerHandleVisibility();
      renderAlcheireAiDrawerMessages();
      _syncAlcheireDrawerNoKeyBanner();

      if (typeof loadAiConfigFromServer === 'function' && (!aiConfigState || !aiConfigState.loadedOnce)) {
        try {
          await loadAiConfigFromServer();
          if (aiConfigState) aiConfigState.loadedOnce = true;
        } catch (_) {}
        _syncAlcheireDrawerNoKeyBanner();
      }

      const inp = document.getElementById('alcheireDrawerInput');
      if (inp && typeof inp.focus === 'function') {
        setTimeout(() => {
          if (_alcheireAiDrawerState.isOpen) inp.focus();
        }, 120);
      }
    }

    function closeAlcheireAiDrawer() {
      const drawer = document.getElementById('alcheireAiDrawer');
      const backdrop = document.getElementById('alcheireAiDrawerBackdrop');
      _alcheireAiDrawerState.isOpen = false;
      if (drawer && drawer.classList) drawer.classList.remove('is-open');
      if (backdrop && backdrop.classList) backdrop.classList.remove('is-open');
      syncAlcheireAiDrawerHandleVisibility();
    }

    function toggleAlcheireAiDrawer() {
      if (_alcheireAiDrawerState.isOpen) closeAlcheireAiDrawer();
      else openAlcheireAiDrawer();
    }

    function openAiSettingsFromDrawer() {
      closeAlcheireAiDrawer();
      if (typeof openSettingsModal === 'function') {
        openSettingsModal('ai');
      } else {
        const modal = document.getElementById('settingsModal');
        if (modal) modal.classList.remove('hidden');
        if (typeof switchSettingsTab === 'function') switchSettingsTab('ai');
      }
    }

    function clearAlcheireAiDrawerChat() {
      _alcheireAiDrawerState.reqSeq++;
      if (_alcheireAiDrawerState.abortController) {
        try { _alcheireAiDrawerState.abortController.abort(); } catch (_) {}
        _alcheireAiDrawerState.abortController = null;
      }
      _alcheireAiDrawerState.isSending = false;
      _alcheireAiDrawerState.history = [];
      const btn = document.getElementById('alcheireDrawerSendBtn');
      if (btn) btn.disabled = false;
      const badge = document.getElementById('alcheireDrawerModelBadge');
      if (badge) {
        badge.textContent = '';
        badge.classList.add('hidden');
      }
      renderAlcheireAiDrawerMessages();
    }

    function askAlcheireDrawerQuickQuestion(promptText) {
      const inp = document.getElementById('alcheireDrawerInput');
      if (inp) inp.value = String(promptText || '');
      sendAlcheireAiDrawerMessage();
    }

    function renderAlcheireAiDrawerMessages() {
      const box = document.getElementById('alcheireDrawerMessages');
      if (!box) return;
      if (!_alcheireAiDrawerState.history.length) {
        const _t = (k) => (typeof t === 'function' ? t(k) : k);
        const chipsHtml = getAlcheireDrawerQuickPrompts().map(q => `
          <button type="button" data-drawer-q="${escapeHtmlStr(q)}" onclick="askAlcheireDrawerQuickQuestion(this.dataset.drawerQ)" class="w-full text-left px-3 py-2 rounded-xl bg-zinc-900/80 hover:bg-zinc-800/90 border border-zinc-800 hover:border-accent-subtle text-[11px] text-zinc-200 hover:text-white transition flex items-center justify-between gap-2">
            <span class="leading-snug">${escapeHtmlStr(q)}</span>
            <span class="text-zinc-500 text-xs shrink-0">›</span>
          </button>
        `).join('');
        box.innerHTML = `
          <div class="py-3 space-y-3">
            <div class="p-3.5 rounded-xl bg-zinc-900/70 border border-zinc-800/90 space-y-1.5">
              <div class="text-xs font-bold text-white flex items-center gap-1.5">
                ${renderIcon('sparkles', 'w-3.5 h-3.5 text-accent')}
                <span>${escapeHtmlStr(_t('ai.welcome_title'))}</span>
              </div>
              <p class="text-[11px] text-zinc-400 leading-relaxed">
                ${escapeHtmlStr(_t('ai.welcome_desc'))}
              </p>
            </div>
            <div class="space-y-1.5">
              <div class="text-[10px] font-mono uppercase tracking-wider text-zinc-500 px-1">${escapeHtmlStr(_t('ai.quick_title'))}</div>
              ${chipsHtml}
            </div>
          </div>
        `;
        return;
      }

      box.innerHTML = _alcheireAiDrawerState.history.map(turn => {
        const isUser = turn.role === 'user';
        const actions = (!isUser && turn.text && !turn.pending && typeof _extractMentionedLibraryActions === 'function')
          ? _extractMentionedLibraryActions(turn.text)
          : [];
        const actionHtml = actions.length > 0
          ? `<div class="flex flex-wrap gap-1.5 mt-2 pt-1.5 border-t border-zinc-800/80">${actions.map(a => `<button type="button" data-anime-id="${escapeHtmlStr(a.id)}" onclick="closeAlcheireAiDrawer(); openAnimeDetails(this.dataset.animeId)" class="px-2 py-0.5 rounded bg-accent-subtle text-accent border border-accent-subtle text-[10px] font-semibold hover:opacity-90 inline-flex items-center gap-1">${renderIcon('play', 'w-3 h-3')} ${escapeHtmlStr(t('ai.open_series_btn', { title: a.title }))}</button>`).join('')}</div>`
          : '';
        const imgHtml = isUser ? _renderSafeChatImageHtml(turn.imageData) : '';
        const bodyHtml = (isUser || turn.pending) ? escapeHtmlStr(turn.text) : formatAiMarkdownHtml(turn.text);
        return `
          <div class="p-2.5 rounded-xl ${isUser ? 'bg-accent-subtle border border-accent-subtle text-white ml-6' : 'bg-zinc-900/85 border border-zinc-800 text-zinc-200 mr-3'}">
            <div class="flex items-center justify-between text-[10px] text-zinc-400 mb-1">
              <span class="inline-flex items-center gap-1 font-medium">${isUser ? escapeHtmlStr(t('ai.role_you')) : `${renderIcon('sparkles', 'w-3 h-3 text-accent')} Alcheire AI`}</span>
              ${turn.model ? `<span class="font-mono text-[9px] text-zinc-500">${escapeHtmlStr(turn.model)}</span>` : ''}
            </div>
            ${imgHtml}
            <div class="whitespace-pre-line leading-relaxed text-xs ${turn.pending ? 'text-zinc-400 italic' : ''}">${bodyHtml}</div>
            ${actionHtml}
          </div>
        `;
      }).join('');
      box.scrollTop = box.scrollHeight;
    }

    async function sendAlcheireAiDrawerMessage() {
      const inp = document.getElementById('alcheireDrawerInput');
      const btn = document.getElementById('alcheireDrawerSendBtn');
      const badge = document.getElementById('alcheireDrawerModelBadge');
      const msg = (inp ? inp.value : '').trim();
      const pendingImg = _aiChatPendingImages.drawer || '';
      if ((!msg && !pendingImg) || _alcheireAiDrawerState.isSending) return;
      const displayMsg = msg || t('ai.inspect_screenshot');

      _syncAlcheireDrawerNoKeyBanner();
      if (typeof aiConfigState !== 'undefined' && aiConfigState && !aiConfigState.hasKey) {
        if (typeof showFloatingToast === 'function') {
          showFloatingToast(t('ai.need_key_drawer'), 3400, 'alert');
        }
        return;
      }

      const reqSeq = ++_alcheireAiDrawerState.reqSeq;
      if (_alcheireAiDrawerState.abortController) {
        try { _alcheireAiDrawerState.abortController.abort(); } catch (_) {}
      }
      const abortCtrl = typeof AbortController === 'function' ? new AbortController() : null;
      _alcheireAiDrawerState.abortController = abortCtrl;
      const priorHistory = _buildAiPriorHistory(_alcheireAiDrawerState.history);

      _alcheireAiDrawerState.isSending = true;
      _alcheireAiDrawerState.history.push({ role: 'user', text: displayMsg, imageData: pendingImg });
      _pruneAiChatHistory(_alcheireAiDrawerState.history);
      _alcheireAiDrawerState.history.push({ role: 'model', text: t('ai.drawer_thinking'), pending: true });
      if (inp) inp.value = '';
      clearAiChatPendingImage('drawer');
      if (btn) btn.disabled = true;
      renderAlcheireAiDrawerMessages();

      const watchPage = document.getElementById('page-watch');
      const onWatchPage = Boolean(watchPage && !watchPage.classList.contains('hidden') && typeof currentAnime !== 'undefined' && currentAnime);

      try {
        const res = await apiFetch('/api/ai/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: 'site_drawer',
            animeId: onWatchPage ? currentAnime.id : '',
            seasonNumber: onWatchPage ? Number(currentEpisode?.seasonNumber || 1) : 1,
            episodeNumber: onWatchPage ? Number(currentEpisode?.episodeNumber || 1) : 1,
            message: msg,
            imageData: pendingImg,
            history: priorHistory
          }),
          signal: abortCtrl ? abortCtrl.signal : undefined,
          timeoutMs: 90000
        });
        if (reqSeq !== _alcheireAiDrawerState.reqSeq) return;
        const data = await res.json().catch(() => ({}));
        if (reqSeq !== _alcheireAiDrawerState.reqSeq) return;
        _alcheireAiDrawerState.history = _alcheireAiDrawerState.history.filter(t => !t.pending);
        if (!res.ok) {
          const errMsg = data.error || t('ai.http_err', { status: res.status });
          _alcheireAiDrawerState.history.push({ role: 'model', text: t('ai.err_prefix', { error: errMsg }), isError: true });
          if (data && data.errorCode === 'MISSING_API_KEY') {
            if (typeof aiConfigState !== 'undefined' && aiConfigState) aiConfigState.hasKey = false;
            _syncAlcheireDrawerNoKeyBanner();
          }
        } else {
          _alcheireAiDrawerState.history.push({ role: 'model', text: data.reply || t('ai.drawer_no_reply'), model: data.model || '' });
          if (badge && data.model) {
            badge.textContent = data.model;
            badge.classList.remove('hidden');
          }
        }
        _pruneAiChatHistory(_alcheireAiDrawerState.history);
      } catch (err) {
        if (reqSeq !== _alcheireAiDrawerState.reqSeq) return;
        _alcheireAiDrawerState.history = _alcheireAiDrawerState.history.filter(t => !t.pending);
        const errText = (err && err.name === 'AbortError') ? t('ai.request_timeout_err') : t('ai.drawer_conn_err');
        _alcheireAiDrawerState.history.push({ role: 'model', text: errText, isError: true });
        _pruneAiChatHistory(_alcheireAiDrawerState.history);
      } finally {
        if (reqSeq === _alcheireAiDrawerState.reqSeq) {
          if (_alcheireAiDrawerState.abortController === abortCtrl) _alcheireAiDrawerState.abortController = null;
          _alcheireAiDrawerState.isSending = false;
          if (btn) btn.disabled = false;
          renderAlcheireAiDrawerMessages();
        }
      }
    }
