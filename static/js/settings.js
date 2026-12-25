    /* =========================================================================
     * CUSTOMIZABLE KEYBOARD SHORTCUTS ENGINE & GAME-STYLE KEYBINDING UI
     * ========================================================================= */
    const KEYBINDING_DEFS = Object.freeze([
      { id: 'playPause', labelKey: 'settings.kb_play_pause', defaultCombo: 'Space', scope: 'player' },
      { id: 'playPauseAlt', labelKey: 'settings.kb_play_pause_alt', defaultCombo: 'KeyK', scope: 'player' },
      { id: 'rewind', labelKey: 'settings.kb_rewind', defaultCombo: 'ArrowLeft', scope: 'player' },
      { id: 'forward', labelKey: 'settings.kb_forward', defaultCombo: 'ArrowRight', scope: 'player' },
      { id: 'skipOpening', labelKey: 'settings.kb_skip_opening', defaultCombo: 'KeyS', scope: 'player' },
      { id: 'undoSeek', labelKey: 'settings.kb_undo_seek', defaultCombo: 'KeyZ', scope: 'player', accentClass: 'text-rose-300 font-medium', iconSvg: '<svg class="ash-ico w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 7 4 12 9 17"></polyline><path d="M20 17v-2a5 5 0 0 0-5-5H4"></path></svg>' },
      { id: 'screenLock', labelKey: 'settings.kb_screen_lock', defaultCombo: 'KeyL', scope: 'player', accentClass: 'text-amber-300 font-medium', iconSvg: '<svg class="ash-ico w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path></svg>' },
      { id: 'nextEpisode', labelKey: 'settings.kb_next_ep', defaultCombo: 'KeyN', scope: 'player' },
      { id: 'prevEpisode', labelKey: 'settings.kb_prev_ep', defaultCombo: 'KeyP', scope: 'player' },
      { id: 'volumeUp', labelKey: 'settings.kb_vol_up', defaultCombo: 'ArrowUp', scope: 'player' },
      { id: 'volumeDown', labelKey: 'settings.kb_vol_down', defaultCombo: 'ArrowDown', scope: 'player' },
      { id: 'toggleMute', labelKey: 'settings.kb_mute', defaultCombo: 'KeyM', scope: 'player' },
      { id: 'fullscreen', labelKey: 'settings.kb_fullscreen', defaultCombo: 'KeyF', scope: 'player' },
      { id: 'theaterMode', labelKey: 'settings.kb_theater', defaultCombo: 'KeyT', scope: 'player' },
      { id: 'framePrev', labelKey: 'settings.kb_frame_prev', defaultCombo: 'Comma', scope: 'player' },
      { id: 'frameNext', labelKey: 'settings.kb_frame_next', defaultCombo: 'Period', scope: 'player' },
      { id: 'subOffsetMinus', labelKey: 'settings.kb_sub_minus', defaultCombo: 'KeyG', scope: 'player' },
      { id: 'subOffsetPlus', labelKey: 'settings.kb_sub_plus', defaultCombo: 'KeyH', scope: 'player' },
      { id: 'abLoopCycle', labelKey: 'settings.kb_ab_loop', defaultCombo: 'KeyB', scope: 'player' },
      { id: 'cycleAspectMode', labelKey: 'settings.kb_aspect', defaultCombo: 'KeyV', scope: 'player' },
      { id: 'volumeBoostToggle', labelKey: 'settings.kb_vol_boost', defaultCombo: 'Shift+ArrowUp', scope: 'player' },
      { id: 'commandPalette', labelKey: 'settings.kb_cmd_palette', defaultCombo: 'Ctrl+KeyK', scope: 'global' },
      { id: 'toggleAiDrawer', labelKey: 'settings.kb_ai_drawer', defaultCombo: 'Alt+KeyA', scope: 'global', accentClass: 'text-accent font-medium', iconSvg: '<svg class="ash-ico w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3z"></path></svg>' }
    ]);

    const DEFAULT_KEYBINDINGS = Object.freeze(
      KEYBINDING_DEFS.reduce((acc, item) => {
        acc[item.id] = item.defaultCombo;
        return acc;
      }, {})
    );

    const _KEYBIND_MODIFIER_CODES = new Set([
      'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight',
      'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'OSLeft', 'OSRight'
    ]);

    let _keybindCaptureActionId = null;
    let _pendingKeybindConflict = null;

    function _getKeybindDef(actionId) {
      return KEYBINDING_DEFS.find(d => d.id === actionId) || null;
    }

    function _ensureKeybindingsMap() {
      if (!userExtras || typeof userExtras !== 'object') return {};
      if (!userExtras.keybindings || typeof userExtras.keybindings !== 'object' || Array.isArray(userExtras.keybindings)) {
        userExtras.keybindings = {};
      }
      return userExtras.keybindings;
    }

    function getKeybindingForAction(actionId) {
      const overrides = _ensureKeybindingsMap();
      if (Object.prototype.hasOwnProperty.call(overrides, actionId)) {
        const val = String(overrides[actionId] ?? '').trim();
        return val;
      }
      return DEFAULT_KEYBINDINGS[actionId] || '';
    }

    function getActiveKeybindings() {
      const result = {};
      KEYBINDING_DEFS.forEach(def => {
        result[def.id] = getKeybindingForAction(def.id);
      });
      return result;
    }

    function getModifiedKeybindingsCount() {
      let count = 0;
      KEYBINDING_DEFS.forEach(def => {
        if (getKeybindingForAction(def.id) !== def.defaultCombo) count += 1;
      });
      return count;
    }

    function normalizeKeyComboFromEvent(e) {
      if (!e) return null;
      const code = String(e.code || '').trim();
      if (!code || _KEYBIND_MODIFIER_CODES.has(code)) return null;
      const parts = [];
      if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
      if (e.altKey) parts.push('Alt');
      if (e.shiftKey) parts.push('Shift');
      parts.push(code);
      return parts.join('+');
    }

    function formatKeyCodeToken(code) {
      if (!code) return '';
      if (code === 'Space') return 'Space';
      if (code === 'ArrowLeft') return '←';
      if (code === 'ArrowRight') return '→';
      if (code === 'ArrowUp') return '↑';
      if (code === 'ArrowDown') return '↓';
      if (code === 'Comma') return ',';
      if (code === 'Period') return '.';
      if (code === 'Slash') return '/';
      if (code === 'Backslash') return '\\';
      if (code === 'Minus') return '-';
      if (code === 'Equal') return '=';
      if (code === 'BracketLeft') return '[';
      if (code === 'BracketRight') return ']';
      if (code === 'Semicolon') return ';';
      if (code === 'Quote') return "'";
      if (code === 'Backquote') return '`';
      if (code === 'Enter') return 'Enter';
      if (code === 'Backspace') return 'Backspace';
      if (code === 'Tab') return 'Tab';
      if (code === 'Delete') return 'Del';
      if (code === 'Insert') return 'Ins';
      if (code === 'Home') return 'Home';
      if (code === 'End') return 'End';
      if (code === 'PageUp') return 'PgUp';
      if (code === 'PageDown') return 'PgDn';
      if (code.startsWith('Key') && code.length === 4) return code.slice(3).toUpperCase();
      if (code.startsWith('Digit') && code.length === 6) return code.slice(5);
      if (code.startsWith('Numpad')) return 'Num ' + code.slice(6);
      return code;
    }

    function formatKeyComboLabel(combo) {
      const raw = String(combo || '').trim();
      if (!raw) return t('settings.kb_unbound');
      return raw.split('+').map(part => {
        if (part === 'Ctrl' || part === 'Alt' || part === 'Shift') return part;
        return formatKeyCodeToken(part);
      }).join(' + ');
    }

    function _getDynamicActionLabel(def) {
      const step = (userSettings && userSettings.player && userSettings.player.skipStepSeconds) || 10;
      const opSec = (userSettings && userSettings.player && userSettings.player.opSkipSeconds) || 85;
      if (def.id === 'rewind') return t('settings.kb_rewind_step', { step });
      if (def.id === 'forward') return t('settings.kb_forward_step', { step });
      if (def.id === 'skipOpening') return t('settings.kb_skip_opening_sec', { sec: opSec });
      return def.labelKey ? t(def.labelKey) : '';
    }

    function syncDynamicShortcutHintLabels() {
      const undoRaw = getKeybindingForAction('undoSeek');
      const lockRaw = getKeybindingForAction('screenLock');
      const aiRaw = getKeybindingForAction('toggleAiDrawer');
      const undoLabel = formatKeyComboLabel(undoRaw);
      const lockLabel = formatKeyComboLabel(lockRaw);
      const aiLabel = formatKeyComboLabel(aiRaw);

      const undoBtn = document.getElementById('seekUndoActionBtn');
      if (undoBtn) {
        undoBtn.title = undoRaw
          ? t('settings.kb_undo_hint_key', { key: undoLabel })
          : t('settings.kb_undo_hint');
      }
      const lockBtn = document.getElementById('screenLockUnlockBtn');
      if (lockBtn) {
        lockBtn.title = lockRaw
          ? t('settings.kb_lock_hint_key', { key: lockLabel })
          : t('settings.kb_lock_hint');
      }
      const aiHandle = document.getElementById('alcheireAiDrawerHandle');
      if (aiHandle) {
        const suffix = aiRaw ? ` (${aiLabel})` : '';
        aiHandle.title = t('settings.kb_ai_handle_title', { suffix });
        aiHandle.setAttribute('aria-label', t('settings.kb_ai_handle_aria', { suffix }));
      }
      const aiKbd = document.getElementById('alcheireDrawerShortcutKbd');
      if (aiKbd) {
        aiKbd.textContent = aiLabel;
      }
      const navSum = document.getElementById('gsetNavSum_shortcuts');
      if (navSum) {
        const modCount = getModifiedKeybindingsCount();
        navSum.textContent = modCount > 0 ? t('settings.kb_custom_count', { count: modCount }) : t('settings.kb_keys_count', { count: KEYBINDING_DEFS.length });
      }
    }

    function dismissKeybindConflictBanner() {
      _pendingKeybindConflict = null;
      const banner = document.getElementById('keybindConflictBanner');
      if (banner) banner.classList.add('hidden');
    }

    function cancelKeybindCapture() {
      if (_keybindCaptureActionId === null) return;
      _keybindCaptureActionId = null;
      renderKeybindingsSettingsUI();
    }

    function startKeybindCapture(actionId) {
      if (!_getKeybindDef(actionId)) return;
      dismissKeybindConflictBanner();
      if (_keybindCaptureActionId === actionId) {
        _keybindCaptureActionId = null;
      } else {
        _keybindCaptureActionId = actionId;
      }
      renderKeybindingsSettingsUI();
    }

    function applyKeybinding(actionId, combo, forceSwap = false) {
      const def = _getKeybindDef(actionId);
      if (!def) return false;
      const cleanCombo = String(combo || '').trim();
      if (!cleanCombo || cleanCombo === 'Escape') {
        cancelKeybindCapture();
        return false;
      }

      const active = getActiveKeybindings();
      const conflictActionId = Object.keys(active).find(id => id !== actionId && active[id] && active[id] === cleanCombo);
      if (conflictActionId && !forceSwap) {
        const conflictDef = _getKeybindDef(conflictActionId);
        _pendingKeybindConflict = { actionId, conflictActionId, combo: cleanCombo };
        _keybindCaptureActionId = null;
        renderKeybindingsSettingsUI();
        const banner = document.getElementById('keybindConflictBanner');
        const textEl = document.getElementById('keybindConflictText');
        if (textEl) {
          textEl.textContent = t('settings.kb_conflict_msg', {
            combo: formatKeyComboLabel(cleanCombo),
            conflict: conflictDef ? t(conflictDef.labelKey) : conflictActionId,
            target: t(def.labelKey)
          });
        }
        if (banner) banner.classList.remove('hidden');
        return false;
      }

      const overrides = _ensureKeybindingsMap();
      if (conflictActionId && forceSwap) {
        overrides[conflictActionId] = '';
      }
      if (cleanCombo === def.defaultCombo) {
        delete overrides[actionId];
      } else {
        overrides[actionId] = cleanCombo;
      }

      _keybindCaptureActionId = null;
      dismissKeybindConflictBanner();
      saveUserExtras(true);
      syncDynamicShortcutHintLabels();
      renderKeybindingsSettingsUI();
      if (typeof showFloatingToast === 'function') {
        showFloatingToast(t('settings.kb_assigned_toast', { label: t(def.labelKey), combo: formatKeyComboLabel(cleanCombo) }), 2400, 'check');
      }
      return true;
    }

    function confirmKeybindConflictSwap() {
      if (!_pendingKeybindConflict) return;
      const { actionId, combo } = _pendingKeybindConflict;
      applyKeybinding(actionId, combo, true);
    }

    function resetSingleKeybinding(actionId) {
      const def = _getKeybindDef(actionId);
      if (!def) return;
      const overrides = _ensureKeybindingsMap();
      const targetCombo = def.defaultCombo;
      // If another action took this default combo, unbind that conflicting override cleanly
      const active = getActiveKeybindings();
      Object.keys(active).forEach(otherId => {
        if (otherId !== actionId && active[otherId] === targetCombo) {
          overrides[otherId] = '';
        }
      });
      delete overrides[actionId];
      if (_keybindCaptureActionId === actionId) _keybindCaptureActionId = null;
      dismissKeybindConflictBanner();
      saveUserExtras(true);
      syncDynamicShortcutHintLabels();
      renderKeybindingsSettingsUI();
      if (typeof showFloatingToast === 'function') {
        showFloatingToast(t('settings.kb_reset_single_toast', { label: t(def.labelKey), combo: formatKeyComboLabel(targetCombo) }), 2200, 'check');
      }
    }

    function resetAllKeybindings() {
      userExtras.keybindings = {};
      _keybindCaptureActionId = null;
      dismissKeybindConflictBanner();
      saveUserExtras(true);
      syncDynamicShortcutHintLabels();
      renderKeybindingsSettingsUI();
      if (typeof showFloatingToast === 'function') {
        showFloatingToast(t('settings.kb_reset_all_toast'), 2400, 'check');
      }
    }

    function renderKeybindingsSettingsUI() {
      const grid = document.getElementById('keybindingsGrid');
      if (!grid) return;
      grid.innerHTML = '';

      const resetAllBtn = document.getElementById('resetAllKeybindingsBtn');
      const modCount = getModifiedKeybindingsCount();
      if (resetAllBtn) {
        resetAllBtn.disabled = modCount === 0;
        resetAllBtn.classList.toggle('opacity-50', modCount === 0);
        resetAllBtn.classList.toggle('cursor-not-allowed', modCount === 0);
      }

      KEYBINDING_DEFS.forEach(def => {
        const currentCombo = getKeybindingForAction(def.id);
        const isCapturing = _keybindCaptureActionId === def.id;
        const isModified = currentCombo !== def.defaultCombo;
        const isUnbound = !currentCombo;

        const row = document.createElement('div');
        row.className = 'flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-zinc-900/70 border ' +
          (isCapturing ? 'border-accent bg-accent-subtle/40' : 'border-zinc-800/90 hover:border-zinc-700/80') +
          ' transition';

        const left = document.createElement('div');
        left.className = 'flex items-center gap-1.5 min-w-0 flex-1 ' + (def.accentClass || 'text-zinc-200');
        if (def.iconSvg) {
          const icoWrap = document.createElement('span');
          icoWrap.className = 'inline-flex items-center shrink-0';
          icoWrap.innerHTML = def.iconSvg;
          left.appendChild(icoWrap);
        }
        const lbl = document.createElement('span');
        lbl.className = 'truncate';
        lbl.textContent = _getDynamicActionLabel(def);
        left.appendChild(lbl);

        const right = document.createElement('div');
        right.className = 'flex items-center gap-1.5 shrink-0';

        const keyBtn = document.createElement('button');
        keyBtn.type = 'button';
        keyBtn.setAttribute('data-kb-action', def.id);
        keyBtn.onclick = () => startKeybindCapture(def.id);
        if (isCapturing) {
          keyBtn.className = 'px-2.5 py-1 rounded-lg border border-accent bg-accent-subtle text-accent font-mono text-[11px] font-semibold animate-pulse whitespace-nowrap';
          keyBtn.textContent = t('settings.kb_press_key');
        } else if (isUnbound) {
          keyBtn.className = 'px-2.5 py-1 rounded-lg border border-dashed border-zinc-700 bg-zinc-950/70 text-zinc-500 hover:text-zinc-200 hover:border-zinc-500 font-mono text-[11px] transition whitespace-nowrap';
          keyBtn.textContent = t('settings.kb_unbound');
          keyBtn.title = t('settings.kb_assign_title');
        } else {
          keyBtn.className = 'px-2.5 py-1 rounded-lg border ' +
            (isModified ? 'border-accent/70 bg-accent-subtle/60 text-accent' : 'border-zinc-700 bg-zinc-800/90 text-white hover:border-accent/60') +
            ' font-mono text-[11px] font-semibold transition whitespace-nowrap';
          keyBtn.textContent = formatKeyComboLabel(currentCombo);
          keyBtn.title = t('settings.kb_change_title');
        }
        right.appendChild(keyBtn);

        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.disabled = !isModified;
        resetBtn.title = isModified
          ? t('settings.kb_reset_title', { combo: formatKeyComboLabel(def.defaultCombo) })
          : t('settings.kb_default_active');
        resetBtn.setAttribute('aria-label', t('settings.kb_reset_aria', { label: t(def.labelKey) }));
        resetBtn.className = isModified
          ? 'w-7 h-7 rounded-lg bg-zinc-950/80 border border-zinc-700 text-zinc-300 hover:text-white hover:border-zinc-500 flex items-center justify-center transition shrink-0'
          : 'w-7 h-7 rounded-lg bg-zinc-950/30 border border-zinc-800/50 text-zinc-600 opacity-40 cursor-not-allowed flex items-center justify-center shrink-0';
        resetBtn.innerHTML = '<svg class="ash-ico w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="1 4 1 10 7 10"></polyline><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"></path></svg>';
        resetBtn.onclick = () => { if (isModified) resetSingleKeybinding(def.id); };
        right.appendChild(resetBtn);

        row.appendChild(left);
        row.appendChild(right);
        grid.appendChild(row);
      });

      syncDynamicShortcutHintLabels();
    }

    function _findMatchingKeybindingAction(e, scope) {
      const eventCombo = normalizeKeyComboFromEvent(e);
      if (!eventCombo) return null;
      const active = getActiveKeybindings();
      for (let i = 0; i < KEYBINDING_DEFS.length; i++) {
        const def = KEYBINDING_DEFS[i];
        if (scope && def.scope !== scope) continue;
        const bound = active[def.id];
        if (!bound) continue;
        if (bound === eventCombo) return def.id;
        // Layout-friendly fallback for ',' / '.' when bound to Comma / Period without modifiers
        if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
          if (bound === 'Comma' && e.key === ',') return def.id;
          if (bound === 'Period' && e.key === '.') return def.id;
        }
      }
      return null;
    }

    function initKeyboardShortcuts() {
      syncDynamicShortcutHintLabels();
      if (typeof window !== 'undefined') {
        if (window.__ashShortcutsBound) return;
        window.__ashShortcutsBound = true;
      }
      window.addEventListener('keydown', (e) => {
        // 1. Game-style Keybinding Capture Mode intercepts first (Esc cancels without closing modal)
        if (_keybindCaptureActionId) {
          const settingsModalEl = document.getElementById('settingsModal');
          if (!settingsModalEl || settingsModalEl.classList.contains('hidden')) {
            _keybindCaptureActionId = null;
          } else {
            e.preventDefault();
            e.stopPropagation();
            if (e.code === 'Escape') {
              cancelKeybindCapture();
              return;
            }
            const capturedCombo = normalizeKeyComboFromEvent(e);
            if (!capturedCombo) return; // Waiting for non-modifier key
            applyKeybinding(_keybindCaptureActionId, capturedCombo, false);
            return;
          }
        }

        // 1b. Command Palette global hotkey (works even inside search inputs; respects screen lock)
        const preGlobalAction = _findMatchingKeybindingAction(e, 'global');
        if (preGlobalAction === 'commandPalette') {
          e.preventDefault();
          if (typeof isPlayerScreenLocked !== 'undefined' && isPlayerScreenLocked) {
            if (typeof showScreenLockUnlockPill === 'function') showScreenLockUnlockPill();
            return;
          }
          const cmdModal = document.getElementById('commandPaletteModal');
          if (cmdModal && !cmdModal.classList.contains('hidden')) {
            if (typeof closeCommandPalette === 'function') closeCommandPalette();
          } else if (typeof openCommandPalette === 'function') {
            openCommandPalette('all');
          }
          return;
        }

        // 1c. Layer-aware safety Escape key (works even while focus is in an input inside a drawer/modal)
        if (e.code === 'Escape' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
          const lbEl = document.getElementById('screenshotLightbox');
          if (lbEl && !lbEl.classList.contains('hidden')) {
            e.preventDefault();
            if (typeof closeScreenshotLightbox === 'function') closeScreenshotLightbox();
            return;
          }
          const cmdEl = document.getElementById('commandPaletteModal');
          if (cmdEl && !cmdEl.classList.contains('hidden')) {
            e.preventDefault();
            if (typeof closeCommandPalette === 'function') closeCommandPalette();
            return;
          }
          if (typeof isAlcheireAiDrawerOpen === 'function' && isAlcheireAiDrawerOpen()) {
            e.preventDefault();
            if (typeof closeAlcheireAiDrawer === 'function') closeAlcheireAiDrawer();
            return;
          }
          if (typeof closeSettingsModal === 'function') closeSettingsModal();
          if (typeof closeMetadataModal === 'function') closeMetadataModal();
          if (typeof closeAniListModal === 'function') closeAniListModal();
          if (typeof closeMobileQrModal === 'function') closeMobileQrModal();
          if (typeof closeOfflineVaultModal === 'function') closeOfflineVaultModal();
          if (typeof closeSubtitlePopover === 'function') closeSubtitlePopover();
          if (typeof closeCapturePopover === 'function') closeCapturePopover();
          if (typeof closeToolsPopover === 'function') closeToolsPopover();
          if (typeof closePlayerSettingsPopover === 'function') closePlayerSettingsPopover();
          if (typeof closeScreenshotsModal === 'function') closeScreenshotsModal();
          if (typeof closeStatsCollectionsModal === 'function') closeStatsCollectionsModal();
          if (typeof closeRecommendationsModal === 'function') closeRecommendationsModal();
          if (typeof cancelAutoAdvance === 'function') cancelAutoAdvance();
          return;
        }

        // 2. Do not intercept input typing, contentEditable, or focused buttons on Space
        if (
          e.target.tagName === 'INPUT' ||
          e.target.tagName === 'TEXTAREA' ||
          e.target.tagName === 'SELECT' ||
          e.target.isContentEditable ||
          (e.code === 'Space' && !e.ctrlKey && !e.altKey && !e.metaKey && e.target && typeof e.target.closest === 'function' && e.target.closest('button, a, [role="button"]'))
        ) {
          return;
        }

        // 4. Global scope shortcuts (e.g. Alcheire AI Left Drawer — default Alt+A)
        const globalAction = _findMatchingKeybindingAction(e, 'global');
        if (globalAction === 'toggleAiDrawer') {
          const locked = typeof isPlayerScreenLocked !== 'undefined' && isPlayerScreenLocked;
          const isFs = Boolean(document.fullscreenElement);
          if (!locked && !isFs && typeof toggleAlcheireAiDrawer === 'function') {
            e.preventDefault();
            toggleAlcheireAiDrawer();
          }
          return;
        }

        // 5. Player scope shortcuts — only active on watch page when drawers/modals are closed
        const watchPage = document.getElementById('page-watch');
        const settingsModal = document.getElementById('settingsModal');
        const metadataModal = document.getElementById('metadataModal');
        const anilistModal = document.getElementById('anilistModal');
        const recModal = document.getElementById('recommendationsModal');
        const statsModal = document.getElementById('statsCollectionsModal');
        const vaultModal = document.getElementById('offlineVaultModal');
        const qrModal = document.getElementById('mobileQrModal');
        const shotsModal = document.getElementById('screenshotsModal');
        const lightboxModal = document.getElementById('screenshotLightbox');
        const cmdPaletteModal = document.getElementById('commandPaletteModal');
        if (!watchPage || watchPage.classList.contains('hidden')) return;
        if (cmdPaletteModal && !cmdPaletteModal.classList.contains('hidden')) return;
        if (typeof isAlcheireAiDrawerOpen === 'function' && isAlcheireAiDrawerOpen()) return;
        if (settingsModal && !settingsModal.classList.contains('hidden')) return;
        if (metadataModal && !metadataModal.classList.contains('hidden')) return;
        if (anilistModal && !anilistModal.classList.contains('hidden')) return;
        if (recModal && !recModal.classList.contains('hidden')) return;
        if (statsModal && !statsModal.classList.contains('hidden')) return;
        if (vaultModal && !vaultModal.classList.contains('hidden')) return;
        if (qrModal && !qrModal.classList.contains('hidden')) return;
        if (shotsModal && !shotsModal.classList.contains('hidden')) return;
        if (lightboxModal && !lightboxModal.classList.contains('hidden')) return;

        const playerAction = _findMatchingKeybindingAction(e, 'player');
        if (!playerAction) return;

        // Screen lock guard: only dynamically bound screenLock key unlocks; other bound player keys show unlock pill
        if (typeof isPlayerScreenLocked !== 'undefined' && isPlayerScreenLocked) {
          e.preventDefault();
          if (playerAction === 'screenLock') {
            if (typeof togglePlayerScreenLock === 'function') togglePlayerScreenLock(false);
          } else {
            if (typeof showScreenLockUnlockPill === 'function') showScreenLockUnlockPill();
          }
          return;
        }

        const step = userSettings.player.skipStepSeconds || 10;
        e.preventDefault();

        switch (playerAction) {
          case 'playPause':
          case 'playPauseAlt':
            togglePlay();
            break;
          case 'rewind':
            skipTime(-step);
            break;
          case 'forward':
            skipTime(step);
            break;
          case 'volumeUp':
            if (video) {
              video.volume = Math.round(Math.min(1, video.volume + 0.05) * 100) / 100;
              video.muted = false;
              userSettings.player.isMuted = false;
              userSettings.player.defaultVolume = video.volume;
              if (volumeSlider) volumeSlider.value = video.volume;
              setMuteButtonUI(video.volume === 0);
              saveUserSettings();
            }
            break;
          case 'volumeDown':
            if (video) {
              video.volume = Math.round(Math.max(0, video.volume - 0.05) * 100) / 100;
              userSettings.player.defaultVolume = video.volume;
              if (volumeSlider) volumeSlider.value = video.volume;
              setMuteButtonUI(video.muted || video.volume === 0);
              saveUserSettings();
            }
            break;
          case 'toggleMute':
            toggleMute();
            break;
          case 'fullscreen':
            toggleFullscreen();
            break;
          case 'theaterMode':
            toggleTheaterMode();
            break;
          case 'skipOpening':
            skipOpening();
            break;
          case 'nextEpisode':
            playAdjacentEpisode(1);
            break;
          case 'prevEpisode':
            playAdjacentEpisode(-1);
            break;
          case 'undoSeek':
            if (typeof undoAccidentalSeek === 'function') undoAccidentalSeek();
            break;
          case 'screenLock':
            if (typeof togglePlayerScreenLock === 'function') togglePlayerScreenLock(!isPlayerScreenLocked);
            break;
          case 'framePrev':
            if (typeof stepVideoFrame === 'function') stepVideoFrame(-1);
            break;
          case 'frameNext':
            if (typeof stepVideoFrame === 'function') stepVideoFrame(1);
            break;
          case 'subOffsetMinus':
            if (typeof shiftSubtitleOffset === 'function') shiftSubtitleOffset(-0.1, true);
            break;
          case 'subOffsetPlus':
            if (typeof shiftSubtitleOffset === 'function') shiftSubtitleOffset(0.1, true);
            break;
          case 'abLoopCycle':
            if (typeof cycleAbLoopStep === 'function') cycleAbLoopStep();
            break;
          case 'cycleAspectMode':
            if (typeof cycleVideoAspectMode === 'function') cycleVideoAspectMode();
            break;
          case 'volumeBoostToggle':
            if (typeof cycleVolumeBoostToggle === 'function') cycleVolumeBoostToggle();
            break;
        }
      });
    }

    /* =========================================================================
     * SETTINGS MODAL & CONFIGURATION MANAGEMENT
     * ========================================================================= */
    function openSettingsModal(initialTab) {
      const modal = document.getElementById('settingsModal');
      if (!modal) return;
      modal.classList.remove('hidden');

      if (typeof initialTab === 'string' && initialTab) {
        if (typeof currentSettingsDrillStage !== 'undefined') currentSettingsDrillStage = 'detail';
        switchSettingsTab(initialTab);
      } else if (typeof isSettingsDrillDownMode === 'function' && isSettingsDrillDownMode()) {
        currentSettingsDrillStage = 'root';
      } else if (typeof currentSettingsDrillStage !== 'undefined') {
        currentSettingsDrillStage = 'detail';
      }

      if (typeof renderGlobalSettingsModalUI === 'function') {
        renderGlobalSettingsModalUI();
      } else {
        const arEl = document.getElementById('settingAutoResume');
        const apEl = document.getElementById('settingAutoPlayNext');
        const volEl = document.getElementById('settingVolumeSlider');
        const volVal = document.getElementById('settingVolumeVal');
        if (arEl) arEl.checked = userSettings.player.autoResume !== false;
        if (apEl) apEl.checked = userSettings.player.autoPlayNext !== false;
        if (volEl) volEl.value = userSettings.player.defaultVolume ?? 0.8;
        if (volVal) volVal.textContent = Math.round((userSettings.player.defaultVolume ?? 0.8) * 100) + '%';
      }

      // Update active theme buttons UI
      updateThemeButtonsUI(userSettings.ui.accentColor || 'slate');

      // Update history, library & AI panels
      updateHistoryStatsInModal();
      if (typeof refreshGlobalSettingsLibraryTab === 'function') refreshGlobalSettingsLibraryTab();
      loadAiConfigFromServer();
      if (typeof syncSettingsModalLayoutUI === 'function') syncSettingsModalLayoutUI();
      if (typeof applyI18nToDom === 'function') applyI18nToDom(document.getElementById('settingsModal'));
    }

    function closeSettingsModal() {
      if (typeof cancelKeybindCapture === 'function') cancelKeybindCapture();
      if (typeof dismissKeybindConflictBanner === 'function') dismissKeybindConflictBanner();
      const modal = document.getElementById('settingsModal');
      if (modal) modal.classList.add('hidden');
    }

    function switchSettingsTab(tabName, btn) {
      if (typeof cancelKeybindCapture === 'function') cancelKeybindCapture();
      if (typeof dismissKeybindConflictBanner === 'function') dismissKeybindConflictBanner();
      if (typeof activeSettingsTab !== 'undefined') {
        activeSettingsTab = tabName || 'player';
      }
      document.querySelectorAll('.settings-tab-btn').forEach(b => {
        b.className = 'settings-tab-btn min-h-[34px] md:w-full text-center md:text-left px-2 md:px-3 py-1.5 rounded-lg text-[11px] sm:text-xs font-medium text-zinc-400 hover:text-white hover:bg-zinc-800/50 whitespace-nowrap flex items-center justify-center md:justify-between gap-1.5 md:gap-2';
      });
      const targetBtn = btn || document.querySelector(`.settings-tab-btn[data-settings-tab="${tabName}"]`);
      if (targetBtn) {
        targetBtn.className = 'settings-tab-btn min-h-[34px] md:w-full text-center md:text-left px-2 md:px-3 py-1.5 rounded-lg text-[11px] sm:text-xs font-semibold bg-zinc-800 text-white whitespace-nowrap flex items-center justify-center md:justify-between gap-1.5 md:gap-2';
        try {
          if (typeof targetBtn.scrollIntoView === 'function') {
            targetBtn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
          }
        } catch (e) {}
      }

      document.querySelectorAll('.settings-tab-pane').forEach(p => p.classList.add('hidden'));
      const activePane = document.getElementById('tab-' + tabName);
      if (activePane) activePane.classList.remove('hidden');
      if (tabName === 'ai') {
        loadAiConfigFromServer();
      } else if (tabName === 'setup' && typeof loadSetupTabState === 'function') {
        loadSetupTabState();
      } else if (tabName === 'library' && typeof refreshGlobalSettingsLibraryTab === 'function') {
        refreshGlobalSettingsLibraryTab();
      } else if (tabName === 'history') {
        updateHistoryStatsInModal();
      } else if (tabName === 'shortcuts' && typeof renderKeybindingsSettingsUI === 'function') {
        renderKeybindingsSettingsUI();
      }
      if (typeof renderGlobalSettingsModalUI === 'function') {
        renderGlobalSettingsModalUI();
      }
      if (typeof syncSettingsModalLayoutUI === 'function') {
        syncSettingsModalLayoutUI();
      }
      if (typeof applyI18nToDom === 'function') {
        applyI18nToDom(document.getElementById('settingsModal'));
      }
    }

    function setSkipStep(seconds) {
      const parsed = parseInt(seconds, 10);
      userSettings.player.skipStepSeconds = (parsed > 0) ? parsed : 10;
      saveUserSettings();
      updateSkipStepUI();
      if (typeof renderPlayerSettingsUI === 'function') renderPlayerSettingsUI();
      showFloatingToast(t('settings.skip_step_toast', { sec: userSettings.player.skipStepSeconds }));
    }

    function updateSkipStepUI() {
      const step = userSettings.player.skipStepSeconds || 10;
      const rewindLabel = document.getElementById('rewindSkipLabel');
      const forwardLabel = document.getElementById('forwardSkipLabel');
      if (rewindLabel) rewindLabel.textContent = '-' + step + 's';
      if (forwardLabel) forwardLabel.textContent = '+' + step + 's';
      const kbGrid = document.getElementById('keybindingsGrid');
      if (kbGrid && kbGrid.childElementCount > 0 && typeof renderKeybindingsSettingsUI === 'function') {
        renderKeybindingsSettingsUI();
      }

      // Highlight skip step button
      const opts = document.getElementById('skipStepOptions');
      if (opts) {
        opts.querySelectorAll('button').forEach(btn => {
          const val = parseInt(btn.textContent, 10);
          if (val === step) {
            btn.className = 'skip-btn px-3 py-1.5 rounded-lg text-xs font-semibold border border-accent bg-accent-subtle text-accent';
          } else {
            btn.className = 'skip-btn px-3 py-1.5 rounded-lg text-xs font-semibold border border-zinc-700 bg-zinc-900 text-zinc-300';
          }
        });
      }
    }

    function toggleSettingAutoResume(checked) {
      userSettings.player.autoResume = Boolean(checked);
      saveUserSettings();
      if (typeof renderPlayerSettingsUI === 'function') renderPlayerSettingsUI();
    }

    function toggleSettingAutoPlayNext(checked) {
      userSettings.player.autoPlayNext = Boolean(checked);
      saveUserSettings();
      if (typeof renderPlayerSettingsUI === 'function') renderPlayerSettingsUI();
    }

    function changeDefaultVolume(val) {
      const v = Math.min(1, Math.max(0, parseFloat(val) || 0));
      userSettings.player.defaultVolume = v;
      if (v > 0) userSettings.player.isMuted = false;
      const pct = Math.round(v * 100);
      const valEl = document.getElementById('settingVolumeVal');
      if (valEl) valEl.textContent = pct + '%';
      const volInp = document.getElementById('gsetVolumeInput');
      if (volInp) volInp.value = String(pct);
      const volSl = document.getElementById('settingVolumeSlider');
      if (volSl) volSl.value = String(v);
      if (video) {
        video.volume = v;
        if (v > 0) video.muted = false;
      }
      if (volumeSlider) volumeSlider.value = v;
      setMuteButtonUI((video && video.muted) || v === 0);
      saveUserSettings();
    }

    function setThemeAccent(colorName) {
      userSettings.ui.accentColor = colorName;
      if (typeof _onAccentSelectedResetCrimsonAlchemy === 'function') _onAccentSelectedResetCrimsonAlchemy();
      saveUserSettings();
      applyThemeAccent(colorName);
      if (typeof updateGlobalSettingsCategorySummaries === 'function') updateGlobalSettingsCategorySummaries();
      showFloatingToast(t('settings.theme_color_toast', { color: colorName.toUpperCase() }));
    }

    const THEME_PALETTES = {
      slate: {
        hex: '#fafafa',
        rgb: '250, 250, 250',
        light: '#d4d4d8',
        subtle: 'rgba(250, 250, 250, 0.11)',
        border: 'rgba(250, 250, 250, 0.28)'
      },
      crimson: {
        hex: '#f43f5e',
        rgb: '244, 63, 94',
        light: '#fda4af',
        subtle: 'rgba(244, 63, 94, 0.14)',
        border: 'rgba(244, 63, 94, 0.35)'
      },
      emerald: {
        hex: '#10b981',
        rgb: '16, 185, 129',
        light: '#6ee7b7',
        subtle: 'rgba(16, 185, 129, 0.14)',
        border: 'rgba(16, 185, 129, 0.35)'
      },
      amber: {
        hex: '#f59e0b',
        rgb: '245, 158, 11',
        light: '#fcd34d',
        subtle: 'rgba(245, 158, 11, 0.14)',
        border: 'rgba(245, 158, 11, 0.35)'
      }
    };

    function applyThemeAccent(colorName) {
      const palette = THEME_PALETTES[colorName] || THEME_PALETTES.slate;
      document.documentElement.style.setProperty('--accent-color', palette.hex);
      document.documentElement.style.setProperty('--accent-rgb', palette.rgb);
      document.documentElement.style.setProperty('--accent-light', palette.light);
      document.documentElement.style.setProperty('--accent-subtle', palette.subtle);
      document.documentElement.style.setProperty('--accent-border', palette.border);
      document.documentElement.setAttribute('data-theme', colorName);
      updateThemeButtonsUI(colorName);
      if (!isBootstrappingUI) {
        if (typeof updateContinueWatchingHero === 'function') updateContinueWatchingHero();
        if (typeof renderCatalog === 'function') renderCatalog();
        if (typeof renderEpisodePlaylist === 'function' && currentAnime) renderEpisodePlaylist();
      }
      if (typeof updateSkipStepUI === 'function') updateSkipStepUI();
    }

    function updateThemeButtonsUI(activeTheme) {
      const effectiveActive = (typeof isCrimsonAlchemyActive === 'function' && isCrimsonAlchemyActive())
        ? null
        : activeTheme;
      document.querySelectorAll('.theme-btn').forEach(btn => {
        const key = btn.getAttribute('data-theme-key');
        if (effectiveActive && key === effectiveActive) {
          btn.classList.add('border-accent', 'ring-1', 'ring-accent', 'bg-zinc-800/80');
          btn.classList.remove('border-zinc-800', 'bg-zinc-900');
          btn.style.borderColor = 'var(--accent-color)';
          const chk = btn.querySelector('.theme-check-icon');
          if (chk) chk.classList.remove('hidden');
        } else {
          btn.classList.remove('border-accent', 'ring-1', 'ring-accent', 'bg-zinc-800/80');
          btn.classList.add('border-zinc-800', 'bg-zinc-900');
          btn.style.borderColor = '';
          const chk = btn.querySelector('.theme-check-icon');
          if (chk) chk.classList.add('hidden');
        }
      });
    }

    /* =========================================================================
     * WATCH HISTORY EXPORT / IMPORT / RESET PARASYTE
     * ========================================================================= */
    function updateHistoryStatsInModal() {
      let animeCount = 0;
      let epCount = 0;
      if (watchHistory?.animes) {
        animeCount = Object.keys(watchHistory.animes).length;
        Object.values(watchHistory.animes).forEach(a => {
          if (a.episodes) {
            epCount += Object.values(a.episodes).filter(e => e.completed).length;
          }
        });
      }
      const hEl = document.getElementById('historyStatsSummary');
      if (hEl) hEl.textContent = t('settings.history_summary', { animes: animeCount, eps: epCount });
      const exEl = document.getElementById('gsetDataExtrasSummary');
      if (exEl) {
        const favs = Array.isArray(userExtras?.favorites) ? userExtras.favorites.length : 0;
        const cols = userExtras?.collections ? Object.keys(userExtras.collections).length : 0;
        const wl = Array.isArray(userExtras?.watchlist) ? userExtras.watchlist.length : 0;
        exEl.textContent = t('settings.data_extras_summary', { favs, cols, wl });
      }
    }

    function exportWatchHistoryJSON() {
      let objUrl = null;
      try {
        const payload = (typeof buildFullSystemBackupPayload === 'function')
          ? buildFullSystemBackupPayload()
          : watchHistory;
        const jsonStr = JSON.stringify(payload, null, 2);
        const blob = new Blob([jsonStr], { type: 'application/json' });
        objUrl = URL.createObjectURL(blob);
        const downloadAnchor = document.createElement('a');
        const now = new Date();
        const dateStr = now.toISOString().slice(0, 10).replace(/-/g, '');
        downloadAnchor.setAttribute('href', objUrl);
        downloadAnchor.setAttribute('download', 'animestreamhub_full_backup_' + dateStr + '.json');
        document.body.appendChild(downloadAnchor);
        downloadAnchor.click();
        downloadAnchor.remove();
        setTimeout(() => {
          try { URL.revokeObjectURL(objUrl); } catch (_) {}
        }, 30000);
        showFloatingToast(t('settings.backup_exported'));
      } catch (e) {
        if (objUrl) {
          try { URL.revokeObjectURL(objUrl); } catch (_) {}
        }
        showFloatingToast(t('settings.export_err', { error: e.message }));
      }
    }

    const BACKUP_IMPORT_MAX_BYTES = 10 * 1024 * 1024;

    function handleImportHistoryFile(event) {
      const file = event.target.files[0];
      if (!file) return;
      if (Number(file.size || 0) > BACKUP_IMPORT_MAX_BYTES) {
        showFloatingToast(t('settings.import_too_large_err'), 3600, 'alert');
        event.target.value = '';
        return;
      }

      const reader = new FileReader();
      reader.onload = (e) => {
        try {
          const rawText = String(e.target.result || '');
          if (rawText.length > BACKUP_IMPORT_MAX_BYTES) {
            showFloatingToast(t('settings.import_too_large_err'), 3600, 'alert');
            return;
          }
          const parsed = JSON.parse(rawText);
          const result = (typeof importFullOrHistoryBackupObject === 'function')
            ? importFullOrHistoryBackupObject(parsed)
            : { ok: false, errorKey: 'settings.import_invalid_schema_err' };
          if (result && result.ok) {
            showFloatingToast(
              t(result.restoredFull ? 'settings.import_full_ok' : 'settings.import_hist_ok')
            );
          } else {
            showFloatingToast(t((result && result.errorKey) || 'settings.import_invalid_schema_err'), 3600, 'alert');
          }
        } catch (err) {
          showFloatingToast(t('settings.file_read_err', { error: err.message }));
        }
      };
      reader.readAsText(file);
      event.target.value = '';
    }

    function resetParasyteStatus() {
      watchHistory = createParasyteSeedState();
      saveWatchHistory(true, { replace: true, immediate: true });
      updateHistoryStatsInModal();
      renderCatalog();
      updateContinueWatchingHero();
      if (currentAnime && currentAnime.id === 'parasyte-the-maxim') {
        renderEpisodePlaylist();
        updateWatchedToggleBtn();
        updateSeriesToggleBtn();
      }
      if (typeof updateGlobalSettingsCategorySummaries === 'function') updateGlobalSettingsCategorySummaries();
      showFloatingToast(t(FACTORY_CLEAN_ZERO_SEED ? 'settings.reset_factory_seed' : 'settings.reset_demo_seed'));
    }

    function clearAllWatchHistory() {
      if (!confirm(t('settings.confirm_clear_history'))) {
        return;
      }
      watchHistory = {
        version: '1.0',
        lastUpdated: Date.now(),
        lastWatched: null,
        animes: {}
      };
      saveWatchHistory(true, { replace: true, immediate: true });
      updateHistoryStatsInModal();
      renderCatalog();
      updateContinueWatchingHero();
      if (currentAnime) {
        renderEpisodePlaylist();
        updateWatchedToggleBtn();
        updateSeriesToggleBtn();
      }
      showFloatingToast(t('settings.history_cleared'));
    }
    /* =========================================================================
     * 9. GLOBAL COMMAND CENTER SETTINGS (#settingsModal), BACKUP & APPEARANCE
     * ========================================================================= */
    let activeSettingsTab = 'player';
    let currentSettingsDrillStage = 'root';

    const GLOBAL_SETTINGS_CATEGORIES_META = {
      player: { icon: 'tv', titleKey: 'settings.tab_player' },
      protection: { icon: 'shield', titleKey: 'settings.tab_protection' },
      appearance: { icon: 'palette', titleKey: 'settings.tab_appearance' },
      anilist: { icon: 'link', titleKey: 'settings.tab_anilist' },
      library: { icon: 'box', titleKey: 'settings.tab_library' },
      history: { icon: 'save', titleKey: 'settings.tab_history' },
      ai: { icon: 'sparkles', titleKey: 'settings.tab_ai' },
      shortcuts: { icon: 'keyboard', titleKey: 'settings.tab_shortcuts' },
      setup: { icon: 'book', titleKey: 'settings.tab_setup' }
    };

    function _ensureUiSettingsSchema() {
      if (typeof userSettings === 'undefined' || !userSettings) return {};
      if (!userSettings.ui || typeof userSettings.ui !== 'object') {
        userSettings.ui = { theme: 'dark-minimal', accentColor: 'slate', crimsonThemeUnlocked: false };
      }
      const ui = userSettings.ui;
      if (!['slate', 'crimson', 'emerald', 'amber'].includes(ui.accentColor)) ui.accentColor = 'slate';
      if (!['auto', 'oled', 'full'].includes(ui.batteryMode)) ui.batteryMode = 'auto';
      if (!['compact', 'standard', 'wide'].includes(ui.cardDensity)) ui.cardDensity = 'standard';
      if (!['hybrid', 'layered'].includes(ui.settingsLayoutMode)) ui.settingsLayoutMode = 'hybrid';
      let localUnlocked = false;
      try {
        if (typeof localStorage !== 'undefined') localUnlocked = localStorage.getItem('alcheire_crimson_unlocked') === '1';
      } catch (e) {}
      ui.crimsonThemeUnlocked = Boolean(ui.crimsonThemeUnlocked || localUnlocked || (typeof userExtras !== 'undefined' && userExtras && userExtras.crimsonThemeUnlocked));
      if (ui.theme !== 'crimson-alchemy') {
        ui.theme = 'dark-minimal';
      } else if (!ui.crimsonThemeUnlocked) {
        ui.theme = 'dark-minimal';
      }
      if (typeof ui.showHeroBanner !== 'boolean') ui.showHeroBanner = true;
      if (typeof ui.showCompletedShelf !== 'boolean') ui.showCompletedShelf = true;
      if (typeof ui.showNewsStrip !== 'boolean') ui.showNewsStrip = false;
      return ui;
    }

    function isSettingsDrillDownMode() {
      const w = (typeof window !== 'undefined' && Number.isFinite(Number(window.innerWidth)))
        ? Number(window.innerWidth)
        : 0;
      return w > 0 && w < 768;
    }

    function openSettingsDrillCategory(tabName) {
      const targetTab = (tabName && GLOBAL_SETTINGS_CATEGORIES_META[tabName]) ? tabName : 'player';
      currentSettingsDrillStage = 'detail';
      if (typeof switchSettingsTab === 'function') {
        switchSettingsTab(targetTab);
      } else {
        activeSettingsTab = targetTab;
      }
      syncSettingsModalLayoutUI();
      const scrollPane = document.getElementById('settingsContentScrollPane');
      if (scrollPane && typeof scrollPane.scrollTop === 'number') {
        scrollPane.scrollTop = 0;
      }
    }

    function returnToSettingsDrillRoot() {
      currentSettingsDrillStage = 'root';
      syncSettingsModalLayoutUI();
      const rootPane = document.getElementById('settingsDrillRootPane');
      if (rootPane && typeof rootPane.scrollTop === 'number') {
        rootPane.scrollTop = 0;
      }
    }

    function updateGlobalSettingsCategorySummaries() {
      const p = (typeof _ensurePlayerSettingsSchema === 'function') ? _ensurePlayerSettingsSchema() : (userSettings?.player || {});
      const ui = _ensureUiSettingsSchema() || {};
      const rawSpeed = parseFloat(p.defaultSpeed);
      const curSpeed = (Number.isFinite(rawSpeed) && rawSpeed > 0) ? Math.min(1.0, Math.max(0.5, rawSpeed)) : 1.0;
      const curSkip = Number(p.skipStepSeconds) || 10;

      const batLabels = { auto: t('settings.sum_auto'), oled: 'OLED', full: t('settings.sum_full') };

      let alUser = '';
      const hasAlTok = Boolean(typeof window !== 'undefined' && window.anilistTokenState && window.anilistTokenState.hasToken);
      try {
        if (typeof localStorage !== 'undefined' && typeof STORAGE_ANILIST_USER_KEY !== 'undefined') {
          alUser = localStorage.getItem(STORAGE_ANILIST_USER_KEY) || '';
        }
      } catch (e) {}
      const autoScrobbleOn = Boolean(typeof userExtras !== 'undefined' && userExtras?.autoScrobble);
      const alSum = hasAlTok
        ? t(autoScrobbleOn ? 'settings.sum_auto_sync' : 'settings.sum_token_on')
        : (alUser ? (alUser.length > 10 ? alUser.slice(0, 10) + '…' : alUser) : t('settings.sum_not_linked'));

      const animes = (typeof libraryCatalog !== 'undefined' && Array.isArray(libraryCatalog)) ? libraryCatalog : [];
      const histAnimes = (typeof watchHistory !== 'undefined' && watchHistory?.animes && typeof watchHistory.animes === 'object')
        ? Object.keys(watchHistory.animes).length
        : 0;
      const hasAiKey = Boolean(typeof aiConfigState !== 'undefined' && aiConfigState?.hasKey);
      const aiSum = hasAiKey
        ? t(aiConfigState.routingMode === 'manual' ? 'settings.sum_manual' : 'settings.sum_auto_ai')
        : t('settings.sum_no_key');

      const isCrimsonAlchemy = ui.theme === 'crimson-alchemy' && ui.crimsonThemeUnlocked;
      const batLabel = batLabels[ui.batteryMode] || t('settings.sum_auto');
      const secUnit = t('settings.sum_sec_unit');
      const modCount = typeof getModifiedKeybindingsCount === 'function' ? getModifiedKeybindingsCount() : 0;
      const summaries = {
        player: `${curSpeed.toFixed(curSpeed === 0.75 ? 2 : 1)}x • ${curSkip}${secUnit}`,
        protection: (p.seekGuard && p.seekGuard.enabled)
          ? `${t('settings.sum_on')} • ≥${p.seekGuard.thresholdSec || 15}${secUnit}`
          : t('settings.sum_off'),
        appearance: `${t(isCrimsonAlchemy ? 'settings.sum_crimson' : 'settings.sum_classic')} • ${batLabel}`,
        anilist: alSum,
        library: t('catalog.series_count', { count: animes.length }),
        history: histAnimes > 0 ? t('catalog.series_count', { count: histAnimes }) : t('settings.sum_v2_backup'),
        ai: aiSum,
        shortcuts: modCount > 0 ? t('settings.kb_custom_count', { count: modCount }) : t('settings.kb_keys_count', { count: KEYBINDING_DEFS.length }),
        setup: t('settings.sum_guide')
      };

      Object.entries(summaries).forEach(([key, label]) => {
        const navEl = document.getElementById(`gsetNavSum_${key}`);
        if (navEl) {
          navEl.textContent = label;
          if (key === 'appearance' && isCrimsonAlchemy) {
            navEl.title = `${t('settings.sum_crimson_alchemy')} • ${batLabel}`;
          }
        }
        const cardEl = document.getElementById(`gsetCardSum_${key}`);
        if (cardEl) cardEl.textContent = (key === 'appearance' && isCrimsonAlchemy) ? `${t('settings.sum_crimson_alchemy')} • ${batLabel}` : label;
      });

      const activeKey = (activeSettingsTab && GLOBAL_SETTINGS_CATEGORIES_META[activeSettingsTab])
        ? activeSettingsTab
        : 'player';
      const activeSumEl = document.getElementById('settingsDrillActiveSummary');
      if (activeSumEl) {
        activeSumEl.textContent = summaries[activeKey] || '';
      }
      return summaries;
    }

    function _toggleSettingsPaneVisibility(el, visible) {
      if (!el || !el.classList) return;
      el.classList.toggle('hidden', !visible);
      el.classList.toggle('ash-bar-item-hidden', !visible);
    }

    function syncSettingsModalLayoutUI() {
      _ensureUiSettingsSchema();
      updateGlobalSettingsCategorySummaries();

      const drillMode = isSettingsDrillDownMode();
      const sidebarNav = document.getElementById('settingsSidebarNav');
      const rootPane = document.getElementById('settingsDrillRootPane');
      const contentPane = document.getElementById('settingsContentScrollPane');
      const backHeader = document.getElementById('settingsDrillBackHeader');

      if (drillMode) {
        _toggleSettingsPaneVisibility(sidebarNav, false);
        const showRoot = currentSettingsDrillStage === 'root';
        _toggleSettingsPaneVisibility(rootPane, showRoot);
        _toggleSettingsPaneVisibility(contentPane, !showRoot);
        _toggleSettingsPaneVisibility(backHeader, !showRoot);
      } else {
        _toggleSettingsPaneVisibility(sidebarNav, true);
        _toggleSettingsPaneVisibility(rootPane, false);
        _toggleSettingsPaneVisibility(contentPane, true);
        _toggleSettingsPaneVisibility(backHeader, false);
      }

      const activeKey = (activeSettingsTab && GLOBAL_SETTINGS_CATEGORIES_META[activeSettingsTab])
        ? activeSettingsTab
        : 'player';
      const meta = GLOBAL_SETTINGS_CATEGORIES_META[activeKey];
      const titleEl = document.getElementById('settingsDrillActiveTitle');
      if (titleEl && meta) {
        setElementIconText(titleEl, meta.icon, t(meta.titleKey), 'w-3.5 h-3.5');
      }

      if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
        document.querySelectorAll('.gset-drill-card').forEach(card => {
          const cardTab = card.getAttribute('data-drill-tab');
          const isAct = cardTab === activeKey;
          card.className = isAct
            ? 'gset-drill-card group w-full p-3.5 rounded-xl bg-accent-subtle border border-accent text-left flex items-center justify-between gap-3 transition'
            : 'gset-drill-card group w-full p-3.5 rounded-xl bg-zinc-900/80 hover:bg-zinc-800/90 border border-zinc-800 hover:border-zinc-700 text-left flex items-center justify-between gap-3 transition';
        });
      }
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !window.__ashSettingsResizeBound) {
      window.__ashSettingsResizeBound = true;
      window.addEventListener('resize', () => {
        const modal = document.getElementById('settingsModal');
        if (modal && modal.classList && !modal.classList.contains('hidden')) {
          syncSettingsModalLayoutUI();
        }
      }, { passive: true });
    }

    function switchGlobalSettingsSubTab(group, subKey) {
      const subMap = {
        player: ['engine', 'filters', 'bar'],
        protection: ['seek', 'lock'],
        appearance: ['theme', 'layout']
      };
      const keys = subMap[group];
      if (!keys || !keys.includes(subKey)) return;
      keys.forEach(k => {
        const pane = document.getElementById(`gsetSub_${group}_${k}`);
        if (pane && pane.classList) {
          pane.classList.toggle('hidden', k !== subKey);
        }
      });
      if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
        document.querySelectorAll(`.gset-subtab-btn[data-gset-sub-group="${group}"]`).forEach(btn => {
          const isAct = btn.getAttribute('data-gset-sub-key') === subKey;
          btn.className = isAct
            ? 'gset-subtab-btn px-2.5 py-1 rounded-md bg-zinc-800 text-white font-semibold'
            : 'gset-subtab-btn px-2.5 py-1 rounded-md text-zinc-400 hover:text-white';
        });
      }
    }

    function applyUiAppearanceSettings() {
      const ui = _ensureUiSettingsSchema();
      if (!ui) return;

      // 1. Battery / OLED power mode override
      if (typeof document !== 'undefined' && document.body && document.body.classList) {
        const useOled = ui.batteryMode === 'oled' || (ui.batteryMode === 'auto' && Boolean(typeof isOnBatteryPower !== 'undefined' && isOnBatteryPower));
        document.body.classList.toggle('ash-on-battery', useOled);
      }

      // 2. Home section visibility
      const sectionMap = [
        ['continueWatchingHero', ui.showHeroBanner],
        ['completedShelfSection', ui.showCompletedShelf],
        ['homeNewsStripSection', ui.showNewsStrip]
      ];
      sectionMap.forEach(([id, visible]) => {
        const el = document.getElementById(id);
        if (el && el.classList) {
          el.classList.toggle('ash-bar-item-hidden', !visible);
        }
      });

      // 3. Catalog card density
      const densityClasses = {
        compact: 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 lg:grid-cols-6 gap-3.5 sm:gap-4 min-w-0',
        standard: 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4 sm:gap-5 min-w-0',
        wide: 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-5 min-w-0'
      };
      const clsStr = densityClasses[ui.cardDensity] || densityClasses.standard;
      ['animeGrid', 'completedAnimeGrid'].forEach(gid => {
        const grid = document.getElementById(gid);
        if (grid) {
          const wasHidden = grid.classList && grid.classList.contains('hidden');
          grid.className = clsStr + (wasHidden ? ' hidden' : '');
        }
      });
    }

    function updateUiAppearanceSetting(key, rawValue) {
      const ui = _ensureUiSettingsSchema();
      if (key === 'batteryMode') {
        ui.batteryMode = ['auto', 'oled', 'full'].includes(rawValue) ? rawValue : 'auto';
      } else if (key === 'cardDensity') {
        ui.cardDensity = ['compact', 'standard', 'wide'].includes(rawValue) ? rawValue : 'standard';
      } else if (key === 'showHeroBanner' || key === 'showCompletedShelf' || key === 'showNewsStrip') {
        ui[key] = Boolean(rawValue);
      }
      applyUiAppearanceSettings();
      if (typeof saveUserSettings === 'function') saveUserSettings();
      renderGlobalSettingsModalUI();
    }

    function updateVideoFilterFromExternal(key, rawValue) {
      if (key === 'nightWarm') {
        if (typeof _getVideoFiltersConfig === 'function') {
          const f = _getVideoFiltersConfig();
          f.nightWarm = Boolean(rawValue);
          if (typeof syncVideoFilterControlsUI === 'function') syncVideoFilterControlsUI();
          if (typeof applyVideoFilters === 'function') applyVideoFilters();
          if (typeof saveUserSettings === 'function') saveUserSettings();
        }
      } else if (typeof setSingleVideoFilter === 'function') {
        setSingleVideoFilter(key, rawValue);
      }
      renderGlobalSettingsModalUI();
    }

    async function saveGlobalSettingsAniListToken() {
      const userVal = String(document.getElementById('gsetAnilistUsernameInput')?.value || '').trim();
      const tokenInp = document.getElementById('gsetAnilistTokenInput');
      const tokenVal = String(tokenInp?.value || '').trim();
      try {
        if (typeof STORAGE_ANILIST_USER_KEY !== 'undefined') localStorage.setItem(STORAGE_ANILIST_USER_KEY, userVal);
      } catch (e) {}
      if (tokenVal && typeof saveAniListTokenToServer === 'function') {
        try {
          await saveAniListTokenToServer(tokenVal);
        } catch (err) {
          if (typeof showFloatingToast === 'function') {
            showFloatingToast(t('anilist.token_save_err', { error: (err && err.message) ? err.message : 'HTTP' }), 3400, 'alert');
          }
          return;
        }
      }
      if (tokenInp) tokenInp.value = '';
      const modalUser = document.getElementById('anilistUsernameInput');
      if (modalUser) modalUser.value = userVal;
      const modalTok = document.getElementById('anilistTokenInput');
      if (modalTok) modalTok.value = '';
      if (typeof syncAniListTokenPlaceholders === 'function') syncAniListTokenPlaceholders();
      renderGlobalSettingsModalUI();
      if (typeof showFloatingToast === 'function') showFloatingToast(t('settings.anilist_saved_toast'), 3000, 'link');
    }

    async function clearGlobalSettingsAniListToken() {
      if (typeof clearAniListTokenOnServer === 'function') {
        try {
          await clearAniListTokenOnServer();
        } catch (err) {
          if (typeof showFloatingToast === 'function') {
            showFloatingToast(t('anilist.token_save_err', { error: (err && err.message) ? err.message : 'HTTP' }), 3400, 'alert');
          }
          return;
        }
      }
      const inp = document.getElementById('gsetAnilistTokenInput');
      if (inp) inp.value = '';
      const modalTok = document.getElementById('anilistTokenInput');
      if (modalTok) modalTok.value = '';
      if (typeof syncAniListTokenPlaceholders === 'function') syncAniListTokenPlaceholders();
      renderGlobalSettingsModalUI();
      if (typeof showFloatingToast === 'function') showFloatingToast(t('settings.anilist_token_cleared_toast'), 3000, 'trash');
    }

    function toggleGlobalSettingsAutoScrobble(checked) {
      if (typeof userExtras !== 'undefined' && userExtras) {
        userExtras.autoScrobble = Boolean(checked);
        if (typeof saveUserExtras === 'function') saveUserExtras();
      }
      const otherCb = document.getElementById('anilistAutoScrobbleCheckbox');
      if (otherCb) otherCb.checked = Boolean(checked);
      renderGlobalSettingsModalUI();
    }

    function refreshGlobalSettingsLibraryTab() {
      const animes = (typeof libraryCatalog !== 'undefined' && Array.isArray(libraryCatalog)) ? libraryCatalog : [];
      const totalAnimes = animes.length;
      const totalEps = animes.reduce((acc, a) => {
        const n = Number(a?.totalEpisodes || (Array.isArray(a?.episodes) ? a.episodes.length : 0) || 0);
        return acc + (Number.isFinite(n) ? n : 0);
      }, 0);
      const animeEl = document.getElementById('libTabAnimeCount');
      const epEl = document.getElementById('libTabEpCount');
      if (animeEl) animeEl.textContent = t('catalog.series_count', { count: totalAnimes });
      if (epEl) epEl.textContent = t('catalog.episode_count', { count: totalEps });

      const dirEl = document.getElementById('libTabActiveDir');
      if (dirEl && typeof userSettings !== 'undefined' && userSettings?.libraryPath) {
        if (!dirEl.textContent || dirEl.textContent.trim() === '') {
          dirEl.textContent = userSettings.libraryPath;
        }
      }

      const vaultEl = document.getElementById('libTabVaultCount');
      if (vaultEl) {
        const vaultObj = (typeof offlineVaultIndex !== 'undefined' && offlineVaultIndex && typeof offlineVaultIndex === 'object') ? offlineVaultIndex : {};
        const entries = Object.values(vaultObj);
        const totalBytes = entries.reduce((sum, x) => sum + Number(x?.sizeBytes || 0), 0);
        const mb = Math.round(totalBytes / (1024 * 1024));
        vaultEl.textContent = entries.length > 0 ? t('settings.vault_ep_mb', { count: entries.length, mb }) : t('settings.vault_ep_zero');
      }

      const roleEl = document.getElementById('libTabClientRoleBadge');
      if (roleEl) {
        const isLocal = typeof isLocalHostClient === 'function' && isLocalHostClient();
        roleEl.textContent = t(isLocal ? 'settings.role_localhost' : 'settings.role_lan');
        roleEl.className = isLocal
          ? 'px-2.5 py-1 rounded text-[10px] font-bold bg-emerald-950/70 text-emerald-300 border border-emerald-800/70'
          : 'px-2.5 py-1 rounded text-[10px] font-bold bg-amber-950/70 text-amber-300 border border-amber-800/70';
      }
    }

    async function rescanLibraryFromSettings() {
      if (typeof fetchLiveLibrary === 'function') await fetchLiveLibrary();
      if (typeof checkHealthStats === 'function') await checkHealthStats();
      refreshGlobalSettingsLibraryTab();
      if (typeof showFloatingToast === 'function') showFloatingToast(t('settings.library_refreshed_toast'), 3000, 'refresh');
    }

    function _safeJsonClone(obj, fallback = {}) {
      try {
        return JSON.parse(JSON.stringify(obj ?? fallback));
      } catch (e) {
        return fallback;
      }
    }

    function buildFullSystemBackupPayload() {
      const rawHist = (typeof watchHistory !== 'undefined' && watchHistory && typeof watchHistory === 'object')
        ? watchHistory
        : { version: '1.0', lastUpdated: Date.now(), lastWatched: null, animes: {} };
      let hist = _safeJsonClone(rawHist, { version: '1.0', lastUpdated: Date.now(), lastWatched: null, animes: {} });
      if (typeof sanitizeWatchHistory === 'function') {
        hist = sanitizeWatchHistory(hist).history;
      }
      return {
        version: hist.version || '1.0',
        backupType: 'animestreamhub_full_backup_v2',
        exportedAt: Date.now(),
        watchHistory: hist,
        userExtras: (typeof userExtras !== 'undefined' && userExtras) ? _safeJsonClone(userExtras, {}) : {},
        userSettings: (typeof userSettings !== 'undefined' && userSettings) ? _safeJsonClone(userSettings, {}) : {}
      };
    }

    function _sanitizeImportedUserExtras(rawExtras) {
      const defaults = (typeof createDefaultUserExtras === 'function') ? createDefaultUserExtras() : {};
      const out = _safeJsonClone(defaults, {});
      if (!rawExtras || typeof rawExtras !== 'object' || Array.isArray(rawExtras)) return out;
      const inc = rawExtras;

      if (inc.ratings && typeof inc.ratings === 'object' && !Array.isArray(inc.ratings)) {
        const cleanRatings = {};
        Object.entries(inc.ratings).slice(0, 2000).forEach(([k, v]) => {
          const key = String(k || '').trim();
          const num = Number(v);
          if (key && key.length <= 128 && v !== null && typeof v !== 'boolean' && Number.isFinite(num) && num >= 0 && num <= 10) {
            cleanRatings[key] = num;
          }
        });
        out.ratings = cleanRatings;
      }

      if (Array.isArray(inc.favorites)) {
        const seen = new Set();
        const favs = [];
        inc.favorites.forEach(fid => {
          if (favs.length >= 2000 || fid === null || typeof fid === 'boolean' || typeof fid === 'object') return;
          const s = String(fid).trim();
          if (s && s.length <= 128 && !seen.has(s)) {
            seen.add(s);
            favs.push(s);
          }
        });
        out.favorites = favs;
      }

      if (inc.collections && typeof inc.collections === 'object' && !Array.isArray(inc.collections)) {
        const cleanCols = {};
        Object.entries(inc.collections).slice(0, 100).forEach(([k, v]) => {
          const colName = String(k || '').trim();
          if (!colName || colName.length > 100 || !Array.isArray(v)) return;
          const seenItems = new Set();
          const items = [];
          v.forEach(item => {
            if (items.length >= 500 || item === null || typeof item === 'boolean' || typeof item === 'object') return;
            const itemId = String(item).trim();
            if (itemId && itemId.length <= 128 && !seenItems.has(itemId)) {
              seenItems.add(itemId);
              items.push(itemId);
            }
          });
          cleanCols[colName] = items;
        });
        out.collections = cleanCols;
      }

      if (inc.episodeNotes && typeof inc.episodeNotes === 'object' && !Array.isArray(inc.episodeNotes)) {
        const cleanNotes = {};
        Object.entries(inc.episodeNotes).slice(0, 2000).forEach(([k, v]) => {
          const epKey = String(k || '').trim();
          if (!epKey || epKey.length > 128) return;
          const srcList = Array.isArray(v) ? v : (v && typeof v === 'object' ? (typeof v.text === 'string' ? [v] : Object.values(v)) : null);
          if (!srcList) return;
          const notes = [];
          srcList.slice(0, 50).forEach(n => {
            if (n && typeof n === 'object') {
              const text = String(n.text || '').trim().slice(0, 1000);
              if (!text) return;
              const tNum = Number(n.time);
              notes.push({
                id: String(n.id || '').trim().slice(0, 64),
                time: (Number.isFinite(tNum) && tNum >= 0) ? tNum : 0,
                text,
                createdAt: (Number.isFinite(Number(n.createdAt)) && Number(n.createdAt) > 0) ? Number(n.createdAt) : 0
              });
            } else if (typeof n === 'string' && n.trim()) {
              notes.push({ id: '', time: 0, text: n.trim().slice(0, 1000), createdAt: 0 });
            }
          });
          if (notes.length > 0) cleanNotes[epKey] = notes;
        });
        out.episodeNotes = cleanNotes;
      }

      if (typeof inc.autoScrobble === 'boolean') out.autoScrobble = inc.autoScrobble;
      if (Array.isArray(inc.pendingAniListQueue)) {
        out.pendingAniListQueue = _safeJsonClone(inc.pendingAniListQueue.filter(x => x && typeof x === 'object').slice(-100), []);
      }
      if (Array.isArray(inc.watchlist)) {
        out.watchlist = _safeJsonClone(inc.watchlist.filter(x => x && typeof x === 'object' && String(x.title || '').trim()).slice(-500), []);
      }
      if (inc.watchActivityLog && typeof inc.watchActivityLog === 'object' && !Array.isArray(inc.watchActivityLog)) {
        out.watchActivityLog = (typeof mergeWatchActivityLogs === 'function')
          ? mergeWatchActivityLogs({}, inc.watchActivityLog)
          : _safeJsonClone(inc.watchActivityLog, {});
      }

      const preservedCrimson = Boolean((typeof userExtras !== 'undefined' && userExtras && userExtras.crimsonThemeUnlocked) || inc.crimsonThemeUnlocked);
      out.crimsonThemeUnlocked = preservedCrimson;
      out.siteTheme = (inc.siteTheme === 'crimson-alchemy' && preservedCrimson) ? 'crimson-alchemy' : 'normal';

      if (inc.keybindings && typeof inc.keybindings === 'object' && !Array.isArray(inc.keybindings)) {
        const cleanKb = {};
        Object.entries(inc.keybindings).slice(0, 40).forEach(([k, v]) => {
          const act = String(k || '').trim();
          if (act && /^[A-Za-z0-9_]{1,32}$/.test(act) && v !== null && v !== undefined) {
            const combo = String(v).trim();
            if (combo === '' || /^[A-Za-z0-9+_-]{1,48}$/.test(combo)) {
              cleanKb[act] = combo;
            }
          }
        });
        out.keybindings = cleanKb;
      }

      if (inc.subtitleStyle && typeof inc.subtitleStyle === 'object' && !Array.isArray(inc.subtitleStyle)) {
        const defSub = (typeof DEFAULT_SUBTITLE_STYLE !== 'undefined') ? DEFAULT_SUBTITLE_STYLE : { size: 'md', color: 'white', bgOpacity: 'dark', outline: 'soft', bottomOffset: 0 };
        const ss = Object.assign({}, defSub, inc.subtitleStyle);
        if (!['sm', 'md', 'lg', 'xl'].includes(ss.size)) ss.size = 'md';
        if (!['white', 'cream', 'amber'].includes(ss.color)) ss.color = 'white';
        if (!['none', 'soft', 'dark'].includes(ss.bgOpacity)) ss.bgOpacity = 'dark';
        if (!['none', 'soft', 'strong'].includes(ss.outline)) ss.outline = 'soft';
        const bo = parseInt(ss.bottomOffset, 10);
        ss.bottomOffset = Number.isFinite(bo) ? Math.max(0, Math.min(2, bo)) : 0;
        out.subtitleStyle = ss;
      }

      if (inc.subtitleOffsets && typeof inc.subtitleOffsets === 'object' && !Array.isArray(inc.subtitleOffsets)) {
        const cleanOff = { series: {}, episodes: {} };
        ['series', 'episodes'].forEach(bucket => {
          const src = inc.subtitleOffsets[bucket];
          if (!src || typeof src !== 'object' || Array.isArray(src)) return;
          Object.entries(src).slice(0, 500).forEach(([k, v]) => {
            const key = String(k || '').trim();
            const fv = Number(v);
            if (key && key.length <= 120 && Number.isFinite(fv)) {
              const clamped = Math.round(Math.max(-60, Math.min(60, fv)) * 10) / 10;
              if (clamped !== 0) cleanOff[bucket][key] = clamped;
            }
          });
        });
        out.subtitleOffsets = cleanOff;
      }

      if (inc.dismissedMissing && typeof inc.dismissedMissing === 'object' && !Array.isArray(inc.dismissedMissing)) {
        const cleanDis = {};
        Object.entries(inc.dismissedMissing).slice(0, 500).forEach(([k, v]) => {
          const key = String(k || '').trim();
          if (!key || key.length > 120) return;
          if (v === true) cleanDis[key] = '1';
          else if (v !== null && v !== false && v !== '') {
            const sig = String(v).trim().slice(0, 200);
            if (sig) cleanDis[key] = sig;
          }
        });
        out.dismissedMissing = cleanDis;
      }

      const rawLang = (typeof inc.language === 'string') ? inc.language.trim().toLowerCase() : '';
      out.language = ['tr', 'en', 'de'].includes(rawLang) ? rawLang : '';
      if (typeof inc.autoStopOnBrowserClose === 'boolean') out.autoStopOnBrowserClose = inc.autoStopOnBrowserClose;
      out.updatedAt = Date.now();
      return out;
    }

    function importFullOrHistoryBackupObject(parsed) {
      let data = parsed;
      if (typeof data === 'string') {
        if (data.length > BACKUP_IMPORT_MAX_BYTES) {
          return { ok: false, restoredFull: false, errorKey: 'settings.import_too_large_err' };
        }
        try {
          data = JSON.parse(data);
        } catch (e) {
          return { ok: false, restoredFull: false, errorKey: 'settings.import_invalid_schema_err' };
        }
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return { ok: false, restoredFull: false, errorKey: 'settings.import_invalid_schema_err' };
      }
      try {
        if (JSON.stringify(data).length > BACKUP_IMPORT_MAX_BYTES) {
          return { ok: false, restoredFull: false, errorKey: 'settings.import_too_large_err' };
        }
      } catch (e) {
        return { ok: false, restoredFull: false, errorKey: 'settings.import_invalid_schema_err' };
      }

      const hasFullHistory = Boolean(
        data.watchHistory &&
        typeof data.watchHistory === 'object' &&
        !Array.isArray(data.watchHistory) &&
        data.watchHistory.animes &&
        typeof data.watchHistory.animes === 'object' &&
        !Array.isArray(data.watchHistory.animes)
      );
      const hasLegacyHistory = Boolean(
        !data.watchHistory &&
        data.animes &&
        typeof data.animes === 'object' &&
        !Array.isArray(data.animes)
      );
      if (!hasFullHistory && !hasLegacyHistory) {
        return { ok: false, restoredFull: false, errorKey: 'settings.import_invalid_schema_err' };
      }

      let incomingHist = _safeJsonClone(hasFullHistory
        ? data.watchHistory
        : {
            version: data.version || '1.0',
            lastUpdated: data.lastUpdated || Date.now(),
            lastWatched: data.lastWatched || null,
            animes: data.animes
          }, { version: '1.0', lastUpdated: Date.now(), lastWatched: null, animes: {} });
      if (!incomingHist.animes || typeof incomingHist.animes !== 'object' || Array.isArray(incomingHist.animes)) {
        incomingHist.animes = {};
      }
      if (typeof sanitizeWatchHistory === 'function') {
        incomingHist = sanitizeWatchHistory(incomingHist).history;
      }
      watchHistory = incomingHist;
      if (typeof saveWatchHistory === 'function') saveWatchHistory(true, { replace: true, immediate: true });

      let restoredFull = false;
      if (data.userExtras && typeof data.userExtras === 'object' && !Array.isArray(data.userExtras) && typeof userExtras !== 'undefined') {
        userExtras = _sanitizeImportedUserExtras(data.userExtras);
        if (typeof saveUserExtras === 'function') saveUserExtras(true);
        if (userExtras.language && typeof setLanguage === 'function' && typeof getCurrentLanguage === 'function' && getCurrentLanguage() !== userExtras.language) {
          setLanguage(userExtras.language, { silent: true, skipPersist: true });
        }
        if (typeof applySubtitleStyle === 'function') applySubtitleStyle();
        if (typeof syncDynamicShortcutHintLabels === 'function') syncDynamicShortcutHintLabels();
        if (typeof renderKeybindingsSettingsUI === 'function') renderKeybindingsSettingsUI();
        if (typeof renderSubtitleStyleSettingsUI === 'function') renderSubtitleStyleSettingsUI();
        if (typeof syncCrimsonStateAfterServerLoad === 'function') syncCrimsonStateAfterServerLoad();
        restoredFull = true;
      }

      if (data.userSettings && typeof data.userSettings === 'object' && !Array.isArray(data.userSettings) && typeof userSettings !== 'undefined') {
        const clonedSettings = _safeJsonClone(data.userSettings, {});
        if (clonedSettings.player && typeof clonedSettings.player === 'object' && !Array.isArray(clonedSettings.player)) {
          const prevFilters = Object.assign({}, userSettings.player.videoFilters || {});
          const prevSeekGuard = Object.assign({}, userSettings.player.seekGuard || {});
          const prevScreenLock = Object.assign({}, userSettings.player.screenLock || {});
          const prevScrubPreview = Object.assign({}, userSettings.player.scrubPreview || {});
          const prevControlBar = Object.assign({}, userSettings.player.controlBar || {});

          userSettings.player = Object.assign({}, userSettings.player, clonedSettings.player);
          userSettings.player.videoFilters = Object.assign(
            prevFilters,
            (clonedSettings.player.videoFilters && typeof clonedSettings.player.videoFilters === 'object' && !Array.isArray(clonedSettings.player.videoFilters))
              ? clonedSettings.player.videoFilters
              : {}
          );
          userSettings.player.seekGuard = Object.assign(
            prevSeekGuard,
            (clonedSettings.player.seekGuard && typeof clonedSettings.player.seekGuard === 'object' && !Array.isArray(clonedSettings.player.seekGuard))
              ? clonedSettings.player.seekGuard
              : {}
          );
          userSettings.player.screenLock = Object.assign(
            prevScreenLock,
            (clonedSettings.player.screenLock && typeof clonedSettings.player.screenLock === 'object' && !Array.isArray(clonedSettings.player.screenLock))
              ? clonedSettings.player.screenLock
              : {}
          );
          userSettings.player.scrubPreview = Object.assign(
            prevScrubPreview,
            (clonedSettings.player.scrubPreview && typeof clonedSettings.player.scrubPreview === 'object' && !Array.isArray(clonedSettings.player.scrubPreview))
              ? clonedSettings.player.scrubPreview
              : {}
          );
          userSettings.player.controlBar = Object.assign(
            prevControlBar,
            (clonedSettings.player.controlBar && typeof clonedSettings.player.controlBar === 'object' && !Array.isArray(clonedSettings.player.controlBar))
              ? clonedSettings.player.controlBar
              : {}
          );
        }
        const rawDefSpeed = parseFloat(userSettings.player.defaultSpeed);
        const normSpeed = (Number.isFinite(rawDefSpeed) && rawDefSpeed > 0)
          ? Math.min(1.0, Math.max(0.5, rawDefSpeed))
          : 1.0;
        userSettings.player.defaultSpeed = normSpeed;
        userSettings.player.allowedSpeeds = [0.5, 0.75, 1.0];
        if (typeof video !== 'undefined' && video) {
          video.playbackRate = normSpeed;
        }
        if (typeof speedSelect !== 'undefined' && speedSelect && typeof formatSpeedSelectVal === 'function') {
          speedSelect.value = formatSpeedSelectVal(normSpeed);
        }

        if (clonedSettings.ui && typeof clonedSettings.ui === 'object' && !Array.isArray(clonedSettings.ui)) {
          userSettings.ui = Object.assign({}, userSettings.ui, clonedSettings.ui);
        }
        if (typeof _ensureUiSettingsSchema === 'function') _ensureUiSettingsSchema();
        if (typeof saveUserSettings === 'function') saveUserSettings();
        if (typeof applyThemeAccent === 'function') applyThemeAccent(userSettings.ui?.accentColor || 'slate');
        if (typeof syncCrimsonStateAfterServerLoad === 'function') syncCrimsonStateAfterServerLoad();
        if (typeof syncVideoFilterControlsUI === 'function') syncVideoFilterControlsUI();
        if (typeof applyVideoFilters === 'function') applyVideoFilters();
        if (typeof applyAllPlayerSettingsRuntime === 'function') applyAllPlayerSettingsRuntime();
        if (typeof applyUiAppearanceSettings === 'function') applyUiAppearanceSettings();
        if (typeof syncDynamicShortcutHintLabels === 'function') syncDynamicShortcutHintLabels();
        restoredFull = true;
      }

      if (typeof updateHistoryStatsInModal === 'function') updateHistoryStatsInModal();
      if (typeof renderCatalog === 'function') renderCatalog();
      if (typeof updateContinueWatchingHero === 'function') updateContinueWatchingHero();
      if (typeof updateWatchlistBadgeCount === 'function') updateWatchlistBadgeCount();
      if (typeof currentAnime !== 'undefined' && currentAnime) {
        if (typeof renderEpisodePlaylist === 'function') renderEpisodePlaylist();
        if (typeof updateWatchedToggleBtn === 'function') updateWatchedToggleBtn();
        if (typeof updateSeriesToggleBtn === 'function') updateSeriesToggleBtn();
      }
      renderGlobalSettingsModalUI();
      return { ok: true, restoredFull };
    }

    function resetOnlySettingsToDefault(opts = {}) {
      const skipServerSync = Boolean(opts && opts.skipServerSync);
      const p = _ensurePlayerSettingsSchema();
      p.defaultSpeed = 1.0;
      p.skipStepSeconds = 10;
      p.autoPlayNext = true;
      p.autoResume = true;
      p.defaultVolume = 0.8;
      p.isMuted = false;
      p.opSkipSeconds = 85;
      p.showFloatingAniSkip = true;
      p.controlsIdleHideSeconds = 2.5;
      p.subScale = 'md';
      p.seekGuard = { enabled: true, thresholdSec: 15, pillDurationSec: 8, panicWindowSec: 15, showGhostMarker: true };
      p.screenLock = { unlockMode: 'both', holdDurationSec: 0.6, mobileHiddenBarGuard: true, touchWakeGuardMs: 420, touchDoubleTapSeek: true };
      p.scrubPreview = { mode: 'smart', showOpEdBands: true, showNoteShotDots: true, snapMarkers: true };
      p.controlBar = Object.assign({}, DEFAULT_PLAYER_CONTROL_BAR);
      p.videoFilters = { nightWarm: false, brightness: 100, contrast: 100, saturate: 100 };

      const preservedCrimsonUnlock = skipServerSync
        ? false
        : Boolean((typeof isCrimsonAlchemyUnlocked === 'function' && isCrimsonAlchemyUnlocked()) || userSettings?.ui?.crimsonThemeUnlocked);
      userSettings.ui = {
        theme: 'dark-minimal',
        accentColor: 'slate',
        crimsonThemeUnlocked: preservedCrimsonUnlock,
        batteryMode: 'auto',
        cardDensity: 'standard',
        showHeroBanner: true,
        showCompletedShelf: true,
        showNewsStrip: false,
        settingsLayoutMode: 'hybrid'
      };
      if (typeof userExtras !== 'undefined' && userExtras) {
        userExtras.siteTheme = 'normal';
        userExtras.keybindings = {};
        userExtras.subtitleStyle = (typeof DEFAULT_SUBTITLE_STYLE !== 'undefined')
          ? { ...DEFAULT_SUBTITLE_STYLE }
          : { size: 'md', color: 'white', bgOpacity: 'dark', outline: 'soft', bottomOffset: 0 };
        userExtras.crimsonThemeUnlocked = preservedCrimsonUnlock;
      }
      if (typeof currentSubScale !== 'undefined') currentSubScale = 'md';
      if (typeof applySubtitleStyle === 'function') applySubtitleStyle();
      if (!skipServerSync) {
        if (typeof saveUserSettings === 'function') saveUserSettings();
        if (typeof saveUserExtras === 'function') saveUserExtras(true);
      }
      if (typeof syncDynamicShortcutHintLabels === 'function') syncDynamicShortcutHintLabels();
      if (typeof applySiteTheme === 'function') applySiteTheme('normal', { persist: !skipServerSync, silent: true });
      if (typeof applyThemeAccent === 'function') applyThemeAccent('slate');
      if (typeof syncVideoFilterControlsUI === 'function') syncVideoFilterControlsUI();
      if (typeof applyVideoFilters === 'function') applyVideoFilters();
      if (typeof updateSkipStepUI === 'function') updateSkipStepUI();
      if (typeof changeDefaultVolume === 'function') changeDefaultVolume(0.8);
      if (skipServerSync && typeof localStorage !== 'undefined') {
        try { localStorage.removeItem(STORAGE_SETTINGS_KEY); } catch (_) {}
      }
      applyAllPlayerSettingsRuntime();
      applyUiAppearanceSettings();
      if (typeof syncSettingsModalLayoutUI === 'function') syncSettingsModalLayoutUI();
      if (!skipServerSync && typeof showFloatingToast === 'function') showFloatingToast(t('settings.only_settings_reset_toast'), 3000, 'settings');
    }

    function renderGlobalSettingsModalUI() {
      const p = _ensurePlayerSettingsSchema();
      const ui = _ensureUiSettingsSchema();
      if (!p || !ui) return;
      if (typeof renderKeybindingsSettingsUI === 'function') renderKeybindingsSettingsUI();
      if (typeof syncDynamicShortcutHintLabels === 'function') syncDynamicShortcutHintLabels();

      // Engine controls
      const arEl = document.getElementById('settingAutoResume');
      if (arEl) arEl.checked = p.autoResume !== false;
      const apEl = document.getElementById('settingAutoPlayNext');
      if (apEl) apEl.checked = p.autoPlayNext !== false;
      const volPct = Math.round((p.defaultVolume ?? 0.8) * 100);
      const volSl = document.getElementById('settingVolumeSlider');
      if (volSl) volSl.value = String(p.defaultVolume ?? 0.8);
      const volVal = document.getElementById('settingVolumeVal');
      if (volVal) volVal.textContent = volPct + '%';
      const volInp = document.getElementById('gsetVolumeInput');
      if (volInp) volInp.value = String(volPct);
      const gSkip = document.getElementById('gsetSkipStepInput');
      if (gSkip) gSkip.value = String(p.skipStepSeconds || 10);
      const gOp = document.getElementById('gsetOpSkipInput');
      if (gOp) gOp.value = String(p.opSkipSeconds || 85);
      const gAni = document.getElementById('gsetShowAniSkipToggle');
      if (gAni) gAni.checked = p.showFloatingAniSkip !== false;

      const rawSpeed = parseFloat(p.defaultSpeed);
      const curSpeed = (Number.isFinite(rawSpeed) && rawSpeed > 0) ? Math.min(1.0, Math.max(0.5, rawSpeed)) : 1.0;
      document.querySelectorAll('.gset-speed-btn').forEach(btn => {
        const s = parseFloat(btn.getAttribute('data-gset-speed'));
        const isAct = Math.abs(s - curSpeed) < 0.05;
        btn.className = isAct
          ? 'gset-speed-btn py-1.5 rounded-lg border border-accent bg-accent-subtle text-accent text-xs font-mono font-bold'
          : 'gset-speed-btn py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs font-mono text-zinc-300';
      });

      // Filters & Subtitle
      const vf = (typeof _getVideoFiltersConfig === 'function') ? _getVideoFiltersConfig() : (p.videoFilters || { nightWarm: false, brightness: 100, contrast: 100, saturate: 100 });
      const nwEl = document.getElementById('gsetNightWarmToggle');
      if (nwEl) nwEl.checked = Boolean(vf.nightWarm);
      const gbIn = document.getElementById('gsetBrightnessInput');
      const gbSl = document.getElementById('gsetBrightnessSlider');
      if (gbIn) gbIn.value = String(vf.brightness);
      if (gbSl) gbSl.value = String(vf.brightness);
      const gcIn = document.getElementById('gsetContrastInput');
      const gcSl = document.getElementById('gsetContrastSlider');
      if (gcIn) gcIn.value = String(vf.contrast);
      if (gcSl) gcSl.value = String(vf.contrast);
      const gsIn = document.getElementById('gsetSaturateInput');
      const gsSl = document.getElementById('gsetSaturateSlider');
      if (gsIn) gsIn.value = String(vf.saturate);
      if (gsSl) gsSl.value = String(vf.saturate);

      const activeScale = (typeof currentSubScale !== 'undefined') ? currentSubScale : (p.subScale || 'md');
      document.querySelectorAll('.gset-sub-scale-btn').forEach(btn => {
        const s = btn.getAttribute('data-gset-sub-scale');
        btn.className = (s === activeScale)
          ? 'gset-sub-scale-btn py-1.5 rounded-lg border border-accent bg-accent-subtle text-accent text-xs font-semibold'
          : 'gset-sub-scale-btn py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-300';
      });
      const subOff = document.getElementById('gsetSubOffsetInput');
      if (subOff) subOff.value = Number((typeof currentSubOffsetSec !== 'undefined' ? currentSubOffsetSec : 0) || 0).toFixed(1);
      if (typeof renderSubtitleStyleSettingsUI === 'function') renderSubtitleStyleSettingsUI();
      const syncHint = document.getElementById('gsetSubSyncShortcutHint');
      if (syncHint) {
        const gLbl = formatKeyComboLabel(getKeybindingForAction('subOffsetMinus'));
        const hLbl = formatKeyComboLabel(getKeybindingForAction('subOffsetPlus'));
        syncHint.textContent = t('settings.sub_sync_hint', { g: gLbl, h: hLbl });
      }

      document.querySelectorAll('[data-gset-barbtn]').forEach(chk => {
        const key = chk.getAttribute('data-gset-barbtn');
        if (key in p.controlBar) chk.checked = Boolean(p.controlBar[key]);
      });

      // Protection & Lock
      const sgEn = document.getElementById('gsetSeekGuardEnabled');
      if (sgEn) sgEn.checked = p.seekGuard.enabled;
      const sgTh = document.getElementById('gsetSeekThresholdInput');
      if (sgTh) sgTh.value = String(p.seekGuard.thresholdSec);
      const sgPi = document.getElementById('gsetSeekPillSecInput');
      if (sgPi) sgPi.value = String(p.seekGuard.pillDurationSec);
      const sgPa = document.getElementById('gsetSeekPanicSecInput');
      if (sgPa) sgPa.value = String(p.seekGuard.panicWindowSec);
      const sgGh = document.getElementById('gsetSeekGhostToggle');
      if (sgGh) sgGh.checked = p.seekGuard.showGhostMarker;

      document.querySelectorAll('.gset-scrub-mode-btn').forEach(btn => {
        const m = btn.getAttribute('data-gset-scrub-mode');
        btn.className = (m === p.scrubPreview.mode)
          ? 'gset-scrub-mode-btn px-2.5 py-1 rounded border border-accent bg-accent-subtle text-accent text-[11px] font-semibold'
          : 'gset-scrub-mode-btn px-2.5 py-1 rounded bg-zinc-950 border border-zinc-800 text-[11px] text-zinc-300';
      });
      const opEd = document.getElementById('gsetShowOpEdBands');
      if (opEd) opEd.checked = p.scrubPreview.showOpEdBands;
      const nsDots = document.getElementById('gsetShowNoteShotDots');
      if (nsDots) nsDots.checked = p.scrubPreview.showNoteShotDots;
      const snapEl = document.getElementById('gsetSnapMarkersToggle');
      if (snapEl) snapEl.checked = p.scrubPreview.snapMarkers !== false;
      const idlInp = document.getElementById('gsetIdleHideSecInput');
      if (idlInp) idlInp.value = String(p.controlsIdleHideSeconds);

      const lkMode = document.getElementById('gsetLockUnlockMode');
      if (lkMode) lkMode.value = p.screenLock.unlockMode;
      const lkHold = document.getElementById('gsetLockHoldSecInput');
      if (lkHold) lkHold.value = String(p.screenLock.holdDurationSec);
      const lkWake = document.getElementById('gsetTouchWakeGuardInput');
      if (lkWake) lkWake.value = String(p.screenLock.touchWakeGuardMs);
      const lkMob = document.getElementById('gsetMobileHiddenBarGuard');
      if (lkMob) lkMob.checked = p.screenLock.mobileHiddenBarGuard;
      const lkDtap = document.getElementById('gsetTouchDoubleTapSeek');
      if (lkDtap) lkDtap.checked = p.screenLock.touchDoubleTapSeek;

      // Appearance & Home layout
      document.querySelectorAll('.gset-battery-btn').forEach(btn => {
        const m = btn.getAttribute('data-gset-battery');
        btn.className = (m === ui.batteryMode)
          ? 'gset-battery-btn p-2 rounded-lg bg-accent-subtle border border-accent text-left text-xs'
          : 'gset-battery-btn p-2 rounded-lg bg-zinc-950 border border-zinc-800 text-left text-xs';
      });
      document.querySelectorAll('.gset-density-btn').forEach(btn => {
        const d = btn.getAttribute('data-gset-density');
        btn.className = (d === ui.cardDensity)
          ? 'gset-density-btn py-2 px-3 rounded-lg bg-accent-subtle border border-accent text-accent text-xs font-semibold'
          : 'gset-density-btn py-2 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-300 text-xs font-semibold';
      });
      const shHero = document.getElementById('gsetShowHeroToggle');
      if (shHero) shHero.checked = ui.showHeroBanner;
      const shComp = document.getElementById('gsetShowCompletedShelfToggle');
      if (shComp) shComp.checked = ui.showCompletedShelf;
      const shNews = document.getElementById('gsetShowNewsStripToggle');
      if (shNews) shNews.checked = ui.showNewsStrip;
      if (typeof renderCrimsonThemeSettingsUI === 'function') renderCrimsonThemeSettingsUI();

      // AniList summary
      const alUser = document.getElementById('gsetAnilistUsernameInput');
      if (alUser && typeof STORAGE_ANILIST_USER_KEY !== 'undefined' && typeof localStorage !== 'undefined') {
        alUser.value = localStorage.getItem(STORAGE_ANILIST_USER_KEY) || '';
      }
      if (typeof loadServerAutoStopState === 'function') loadServerAutoStopState();
      const alTok = document.getElementById('gsetAnilistTokenInput');
      if (alTok) alTok.value = '';
      if (typeof syncAniListTokenPlaceholders === 'function') syncAniListTokenPlaceholders();
      const alAuto = document.getElementById('gsetAnilistAutoScrobble');
      if (alAuto) alAuto.checked = Boolean(typeof userExtras !== 'undefined' && userExtras?.autoScrobble);
      const alQ = document.getElementById('gsetAnilistQueueStatus');
      if (alQ) {
        const qLen = (typeof userExtras !== 'undefined' && Array.isArray(userExtras?.pendingAniListQueue)) ? userExtras.pendingAniListQueue.length : 0;
        if (qLen > 0) setElementIconText(alQ, 'radio', t('settings.anilist_queue_pending', { count: qLen }), 'w-3.5 h-3.5'); else alQ.textContent = t('settings.anilist_queue_empty');
      }
      updateGlobalSettingsCategorySummaries();
    }

    /* =========================================================================
    /* =========================================================================
     * SETUP TAB: LOCAL LIBRARY CONFIG & AI SUPPORT ASSISTANT
     * ========================================================================= */
    let _setupAiChatHistory = [];
    let _setupAiChatReqSeq = 0;

    function _setSetupLibraryFeedback(msg, isError = false) {
      const el = document.getElementById('setupLibraryMsg');
      if (!el) return;
      if (!msg) {
        el.classList.add('hidden');
        el.textContent = '';
        return;
      }
      el.classList.remove('hidden', 'text-emerald-300', 'bg-emerald-950/40', 'border-emerald-800/50', 'text-rose-300', 'bg-rose-950/40', 'border-rose-800/50');
      if (isError) {
        el.classList.add('text-rose-300', 'bg-rose-950/40', 'border-rose-800/50');
      } else {
        el.classList.add('text-emerald-300', 'bg-emerald-950/40', 'border-emerald-800/50');
      }
      el.textContent = msg;
    }

    function _renderSetupAiKeyWarning() {
      const warn = document.getElementById('setupAiKeyWarning');
      if (!warn) return;
      const hasKey = Boolean(typeof aiConfigState !== 'undefined' && aiConfigState && aiConfigState.hasKey);
      warn.classList.toggle('hidden', hasKey);
    }

    async function loadSetupTabState() {
      _setSetupLibraryFeedback('');
      _renderSetupAiKeyWarning();
      if (typeof loadAiConfigFromServer === 'function' && (!aiConfigState || !aiConfigState.loadedOnce)) {
        try {
          await loadAiConfigFromServer();
          if (aiConfigState) aiConfigState.loadedOnce = true;
        } catch (_) {}
        _renderSetupAiKeyWarning();
      }
      const badge = document.getElementById('setupLibraryStatusBadge');
      const input = document.getElementById('setupLibraryRootInput');
      const lanNotice = document.getElementById('setupLibraryLanNotice');
      const saveBtn = document.getElementById('setupSaveLibraryBtn');
      const resetBtn = document.getElementById('setupResetLibraryBtn');
      const rescanBtn = document.getElementById('setupRescanLibraryBtn');
      const pickBtn = document.getElementById('setupPickLibraryFolderBtn');
      try {
        const res = await apiFetch('/api/library-config');
        if (!res.ok) throw new Error(t('settings.server_no_response'));
        const data = await res.json();
        if (input && data.libraryRoot) input.value = data.libraryRoot;
        if (badge) {
          badge.textContent = t('settings.lib_badge', { animes: Number(data.totalAnimes || 0), eps: Number(data.totalEpisodes || 0) });
        }
        const isLocal = data.isLocalhost !== false;
        const canPickFolder = isLocal && Boolean(data.folderPickerSupported);
        if (lanNotice) lanNotice.classList.toggle('hidden', isLocal);
        if (input) input.disabled = !isLocal;
        if (pickBtn) pickBtn.classList.toggle('hidden', !canPickFolder);
        [saveBtn, resetBtn, rescanBtn, pickBtn].forEach(b => {
          if (!b) return;
          b.disabled = !isLocal;
          b.classList.toggle('opacity-50', !isLocal);
          b.classList.toggle('cursor-not-allowed', !isLocal);
        });
      } catch (err) {
        if (pickBtn) pickBtn.classList.add('hidden');
        if (badge) badge.textContent = t('settings.conn_offline');
      }
    }

    async function _postSetupLibraryConfig(bodyPayload, successPrefixKey) {
      const badge = document.getElementById('setupLibraryStatusBadge');
      const input = document.getElementById('setupLibraryRootInput');
      _setSetupLibraryFeedback('');
      try {
        const res = await apiFetch('/api/library-config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bodyPayload),
          timeoutMs: 30000
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const errMsg = data.error || t('settings.http_err', { status: res.status });
          _setSetupLibraryFeedback(errMsg, true);
          if (typeof showFloatingToast === 'function') showFloatingToast(errMsg, 3600, 'alert');
          return;
        }
        if (input && data.libraryRoot) input.value = data.libraryRoot;
        const animesCount = Number(data.totalAnimes || 0);
        const epsCount = Number(data.totalEpisodes || 0);
        if (badge) badge.textContent = t('settings.lib_badge', { animes: animesCount, eps: epsCount });
        const okMsg = t('settings.lib_update_ok', { prefix: t(successPrefixKey), animes: animesCount, eps: epsCount });
        _setSetupLibraryFeedback(okMsg, false);
        if (typeof showFloatingToast === 'function') showFloatingToast(okMsg, 3400, 'check');
        if (typeof fetchLiveLibrary === 'function') {
          await fetchLiveLibrary();
        }
        if (typeof updateGlobalSettingsCategorySummaries === 'function') {
          updateGlobalSettingsCategorySummaries();
        }
      } catch (err) {
        const msg = t('settings.lib_update_err', { error: (err && err.message) ? err.message : t('settings.net_err') });
        _setSetupLibraryFeedback(msg, true);
      }
    }

    async function saveSetupLibraryRoot() {
      const input = document.getElementById('setupLibraryRootInput');
      const val = (input ? input.value : '').trim();
      if (!val) {
        _setSetupLibraryFeedback(t('settings.enter_valid_folder'), true);
        return;
      }
      await _postSetupLibraryConfig({ libraryRoot: val }, 'settings.folder_saved_prefix');
    }

    async function rescanSetupLibrary() {
      await _postSetupLibraryConfig({ rescanOnly: true }, 'settings.folder_rescanned_prefix');
    }

    async function resetSetupLibraryRoot() {
      await _postSetupLibraryConfig({ reset: true }, 'settings.folder_reset_prefix');
    }

    async function pickSetupLibraryFolder() {
      const pickBtn = document.getElementById('setupPickLibraryFolderBtn');
      const input = document.getElementById('setupLibraryRootInput');
      const _t = (k, v) => (typeof t === 'function' ? t(k, v) : k);
      if (pickBtn) pickBtn.disabled = true;
      try {
        const res = await apiFetch('/api/system/pick-folder', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
          timeoutMs: 60000
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.unsupported) {
          if (pickBtn && (res.status === 501 || data.unsupported)) pickBtn.classList.add('hidden');
          const msg = data.error || _t('toast.folder_pick_unavailable');
          _setSetupLibraryFeedback(msg, true);
          if (typeof showFloatingToast === 'function') showFloatingToast(msg, 3200, 'alert');
          return;
        }
        if (data.status === 'cancelled' || data.cancelled || !data.path) {
          const msg = _t('toast.folder_pick_cancelled');
          _setSetupLibraryFeedback(msg, false);
          return;
        }
        if (data.path && input) {
          input.value = data.path;
          await saveSetupLibraryRoot();
        }
      } catch (err) {
        if (typeof showFloatingToast === 'function') showFloatingToast(_t('toast.folder_pick_unavailable'), 3000, 'alert');
      } finally {
        if (pickBtn) pickBtn.disabled = false;
      }
    }

    async function resetAllLocalBrowserData() {
      const _t = (k, v) => (typeof t === 'function' ? t(k, v) : k);
      const confirmMsg = _t('confirm.reset_local');
      if (typeof confirm === 'function' && !confirm(confirmMsg)) return;
      if (typeof serverSyncTimer !== 'undefined' && serverSyncTimer) {
        clearTimeout(serverSyncTimer);
        serverSyncTimer = null;
      }
      if (typeof _setPendingServerReplace === 'function') {
        _setPendingServerReplace(false);
      }
      try {
        if (typeof localStorage !== 'undefined') {
          const keysToRemove = [];
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && (k.startsWith('animestreamhub_') || k.startsWith('ash_') || k.startsWith('alcheire_'))) {
              keysToRemove.push(k);
            }
          }
          keysToRemove.forEach(k => localStorage.removeItem(k));
        }
      } catch (e) {}
      try {
        if (typeof caches !== 'undefined' && typeof caches.keys === 'function') {
          const cacheNames = await caches.keys();
          await Promise.all(cacheNames.map(name => caches.delete(name)));
        }
      } catch (e) {}
      try {
        if (typeof indexedDB !== 'undefined' && typeof indexedDB.deleteDatabase === 'function') {
          ['ash_offline_vault_idb', 'AlcheireOfflineVault'].forEach(dbName => {
            try { indexedDB.deleteDatabase(dbName); } catch (_) {}
          });
        }
        if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.getDirectory === 'function') {
          try {
            const root = await navigator.storage.getDirectory();
            if (root && typeof root.removeEntry === 'function') {
              await root.removeEntry('ash_offline_vault', { recursive: true }).catch(() => {});
            }
          } catch (_) {}
        }
      } catch (e) {}
      if (typeof offlineVaultIndex !== 'undefined') offlineVaultIndex = {};
      if (typeof vaultPartialsIndex !== 'undefined') vaultPartialsIndex = {};

      if (typeof userExtras !== 'undefined' && userExtras) {
        if (typeof createDefaultUserExtras === 'function') {
          Object.assign(userExtras, createDefaultUserExtras());
        } else {
          userExtras.updatedAt = 0;
          userExtras.ratings = {};
          userExtras.favorites = [];
          userExtras.collections = {};
          userExtras.episodeNotes = {};
          userExtras.autoScrobble = false;
          userExtras.pendingAniListQueue = [];
          userExtras.watchlist = [];
          userExtras.watchActivityLog = {};
          userExtras.crimsonThemeUnlocked = false;
          userExtras.siteTheme = 'normal';
          userExtras.keybindings = {};
          userExtras.subtitleStyle = (typeof DEFAULT_SUBTITLE_STYLE !== 'undefined')
            ? { ...DEFAULT_SUBTITLE_STYLE }
            : { size: 'md', color: 'white', bgOpacity: 'dark', outline: 'soft', bottomOffset: 0 };
          userExtras.subtitleOffsets = { series: {}, episodes: {} };
          userExtras.dismissedMissing = {};
          userExtras.language = '';
          userExtras.autoStopOnBrowserClose = false;
        }
      }
      if (typeof resetOnlySettingsToDefault === 'function') {
        resetOnlySettingsToDefault({ skipServerSync: true });
      }
      if (typeof watchHistory !== 'undefined') {
        watchHistory = { version: '1.0', lastUpdated: Date.now(), lastWatched: null, animes: {} };
        if (typeof saveWatchHistory === 'function') saveWatchHistory(false);
      }
      if (typeof detectInitialLanguage === 'function' && typeof setLanguage === 'function') {
        setLanguage(detectInitialLanguage(), { silent: true, skipPersist: true });
      }
      if (typeof renderCatalog === 'function') renderCatalog();
      if (typeof updateContinueWatchingHero === 'function') updateContinueWatchingHero();
      if (typeof updateHistoryStatsInModal === 'function') updateHistoryStatsInModal();
      if (typeof renderGlobalSettingsModalUI === 'function') renderGlobalSettingsModalUI();
      if (typeof showFloatingToast === 'function') showFloatingToast(_t('toast.reset_local_done'), 3200, 'check');
    }

    async function resetServerDataWithConfirm() {
      const _t = (k, v) => (typeof t === 'function' ? t(k, v) : k);
      if (typeof confirm === 'function' && !confirm(_t('settings.reset_server_confirm'))) return false;
      if (typeof userExtras !== 'undefined' && userExtras && typeof createDefaultUserExtras === 'function') {
        Object.assign(userExtras, createDefaultUserExtras());
      }
      if (typeof watchHistory !== 'undefined') {
        watchHistory = { version: '1.0', lastUpdated: Date.now(), lastWatched: null, animes: {} };
      }
      if (typeof saveUserExtras === 'function') saveUserExtras(true);
      if (typeof saveWatchHistory === 'function') saveWatchHistory(true, { replace: true, immediate: true });
      if (typeof applySiteTheme === 'function') applySiteTheme('normal', { persist: false, silent: true });
      if (typeof applySubtitleStyle === 'function') applySubtitleStyle();
      if (typeof syncDynamicShortcutHintLabels === 'function') syncDynamicShortcutHintLabels();
      if (typeof renderCatalog === 'function') renderCatalog();
      if (typeof updateContinueWatchingHero === 'function') updateContinueWatchingHero();
      if (typeof updateHistoryStatsInModal === 'function') updateHistoryStatsInModal();
      if (typeof renderGlobalSettingsModalUI === 'function') renderGlobalSettingsModalUI();
      if (typeof showFloatingToast === 'function') showFloatingToast(_t('settings.reset_server_done'), 3200, 'check');
      return true;
    }

    async function loadServerAutoStopState() {
      const tog = document.getElementById('gsetAutoStopToggle');
      const stopBtn = document.getElementById('gsetShutdownServerBtn');
      const card = document.getElementById('gsetServerLifecycleCard');
      if (typeof isStandaloneFileMode === 'function' && isStandaloneFileMode()) {
        if (card) card.classList.add('hidden');
        return;
      }
      try {
        const res = await apiFetch('/api/server/auto-stop');
        if (!res.ok) return;
        const data = await res.json();
        const isLocal = data.isLocalhost !== false;
        if (tog) {
          tog.checked = Boolean(data.enabled);
          tog.disabled = !isLocal;
        }
        if (stopBtn) {
          stopBtn.disabled = !isLocal;
          stopBtn.classList.toggle('opacity-50', !isLocal);
          stopBtn.classList.toggle('cursor-not-allowed', !isLocal);
        }
      } catch (e) {}
    }

    async function toggleServerAutoStop(enabled) {
      const _t = (k, v) => (typeof t === 'function' ? t(k, v) : k);
      const tog = document.getElementById('gsetAutoStopToggle');
      try {
        const res = await apiFetch('/api/server/auto-stop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: Boolean(enabled) })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (tog) tog.checked = !enabled;
          if (typeof showFloatingToast === 'function') showFloatingToast(data.error || _t('settings.err_generic'), 3000, 'alert');
          return;
        }
        if (typeof userExtras !== 'undefined' && userExtras) {
          userExtras.autoStopOnBrowserClose = Boolean(data.enabled);
          if (typeof saveUserExtras === 'function') saveUserExtras(true);
        }
        if (typeof showFloatingToast === 'function') {
          showFloatingToast(data.enabled ? _t('toast.auto_stop_on') : _t('toast.auto_stop_off'), 2600, 'check');
        }
      } catch (e) {
        if (tog) tog.checked = !enabled;
      }
    }

    async function shutdownLocalServer() {
      const _t = (k, v) => (typeof t === 'function' ? t(k, v) : k);
      if (typeof confirm === 'function' && !confirm(_t('confirm.shutdown'))) return;
      const stopBtn = document.getElementById('gsetShutdownServerBtn');
      if (stopBtn) stopBtn.disabled = true;
      try {
        await apiFetch('/api/server/shutdown', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirm: true })
        });
        if (typeof showFloatingToast === 'function') showFloatingToast(_t('toast.server_stopping'), 4000, 'alert');
        if (typeof updateConnectivityBadge === 'function') updateConnectivityBadge(false);
      } catch (e) {
        if (stopBtn) stopBtn.disabled = false;
      }
    }

    function _renderSetupAiChatMessages() {
      const box = document.getElementById('setupAiChatMessages');
      if (!box) return;
      box.innerHTML = '';
      if (!_setupAiChatHistory.length) {
        const empty = document.createElement('div');
        empty.className = 'text-[11px] text-zinc-400';
        empty.textContent = t('settings.setup_ai_empty');
        box.appendChild(empty);
        return;
      }
      _setupAiChatHistory.forEach(item => {
        const row = document.createElement('div');
        const isUser = item.role === 'user';
        row.className = isUser
          ? 'ml-auto max-w-[88%] px-3 py-2 rounded-xl bg-accent-subtle border border-accent-subtle text-zinc-100 whitespace-pre-wrap'
          : 'mr-auto max-w-[94%] px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-zinc-200 whitespace-pre-wrap leading-relaxed';
        row.textContent = item.text;
        box.appendChild(row);
      });
      box.scrollTop = box.scrollHeight;
    }

    function askSetupQuickQuestion(questionText) {
      const input = document.getElementById('setupAiChatInput');
      if (input) input.value = questionText || '';
      sendSetupAiQuestion();
    }

    async function sendSetupAiQuestion() {
      const input = document.getElementById('setupAiChatInput');
      const btn = document.getElementById('setupAiChatSendBtn');
      const q = (input ? input.value : '').trim();
      if (!q) return;
      _renderSetupAiKeyWarning();
      if (typeof aiConfigState !== 'undefined' && aiConfigState && !aiConfigState.hasKey) {
        if (typeof showFloatingToast === 'function') {
          showFloatingToast(t('settings.setup_ai_need_key'), 3400, 'alert');
        }
        return;
      }
      const reqId = ++_setupAiChatReqSeq;
      const historySnapshot = _setupAiChatHistory
        .filter(item => item && !item.isError && item.text)
        .slice(-6)
        .map(item => ({ role: item.role, text: item.text }));
      _setupAiChatHistory.push({ role: 'user', text: q });
      if (input) input.value = '';
      _setupAiChatHistory.push({ role: 'model', text: t('settings.setup_ai_thinking') });
      _renderSetupAiChatMessages();
      if (btn) btn.disabled = true;

      const trimSetupAiHistory = () => {
        if (_setupAiChatHistory.length > 30) {
          _setupAiChatHistory = _setupAiChatHistory.slice(_setupAiChatHistory.length - 30);
        }
      };

      try {
        const activeRoot = (document.getElementById('setupLibraryRootInput')?.value || '').trim();
        const promptMsg = `${t('settings.setup_ai_prompt_prefix', { root: activeRoot || t('settings.default_folder') })} ${q}`;
        const res = await apiFetch('/api/ai/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            animeId: '',
            episodeNumber: 1,
            seasonNumber: 1,
            message: promptMsg,
            history: historySnapshot
          }),
          timeoutMs: 45000
        });
        const data = await res.json().catch(() => ({}));
        if (reqId !== _setupAiChatReqSeq) return;
        _setupAiChatHistory.pop();
        if (!res.ok) {
          const errMsg = data.error || t('settings.setup_ai_no_reply_status', { status: res.status });
          _setupAiChatHistory.push({ role: 'model', text: t('settings.setup_ai_err', { error: errMsg }), isError: true });
          trimSetupAiHistory();
          if (data && data.errorCode === 'MISSING_API_KEY') {
            if (typeof aiConfigState !== 'undefined' && aiConfigState) aiConfigState.hasKey = false;
            _renderSetupAiKeyWarning();
          }
        } else {
          _setupAiChatHistory.push({ role: 'model', text: data.reply || t('settings.setup_ai_no_reply') });
          trimSetupAiHistory();
        }
      } catch (err) {
        if (reqId !== _setupAiChatReqSeq) return;
        _setupAiChatHistory.pop();
        _setupAiChatHistory.push({ role: 'model', text: t('settings.setup_ai_conn_err'), isError: true });
        trimSetupAiHistory();
      } finally {
        if (reqId === _setupAiChatReqSeq) {
          if (btn) btn.disabled = false;
          _renderSetupAiChatMessages();
        }
      }
    }

    function toggleMobileHeaderOverflowMenu(e) {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      const menu = document.getElementById('mobileHeaderOverflowMenu');
      const btn = document.getElementById('mobileHeaderMoreBtn');
      if (!menu) return;
      const willOpen = menu.classList.contains('hidden');
      menu.classList.toggle('hidden', !willOpen);
      if (btn) btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    }

    function closeMobileHeaderOverflowMenu() {
      const menu = document.getElementById('mobileHeaderOverflowMenu');
      const btn = document.getElementById('mobileHeaderMoreBtn');
      if (menu) menu.classList.add('hidden');
      if (btn) btn.setAttribute('aria-expanded', 'false');
    }

    function syncActivePortLabels() {
      if (typeof window === 'undefined' || !window.location) return;
      const isHttp = window.location.protocol === 'http:' || window.location.protocol === 'https:';
      const activePort = isHttp && window.location.port ? window.location.port : '5000';
      const activeOrigin = isHttp && window.location.origin ? window.location.origin : `http://localhost:${activePort}`;
      const localUrlEl = document.getElementById('setupActiveLocalUrl');
      if (localUrlEl) localUrlEl.textContent = activeOrigin;
      const fwNoteEl = document.getElementById('mobileNetworkHint');
      if (fwNoteEl && typeof t === 'function') {
        fwNoteEl.textContent = t('qr.firewall_note', { port: activePort });
      }
    }

    if (typeof document !== 'undefined' && !window.__ashMobileHeaderMenuBound) {
      window.__ashMobileHeaderMenuBound = true;
      document.addEventListener('click', (e) => {
        const wrap = document.getElementById('mobileHeaderMoreWrap');
        if (wrap && !wrap.contains(e.target)) {
          closeMobileHeaderOverflowMenu();
        }
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          closeMobileHeaderOverflowMenu();
          if (typeof closeAllPlayerPopovers === 'function') closeAllPlayerPopovers();
        }
      });
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', syncActivePortLabels);
      } else {
        syncActivePortLabels();
      }
    }
