    /* =========================================================================
     * ALCHEIRE SECRET "KIZIL SİMYA" (CRIMSON ALCHEMY) LOGO TRANSFORMATION & THEME
     * ========================================================================= */
    const STORAGE_CRIMSON_UNLOCKED_KEY = 'alcheire_crimson_unlocked';
    const ALCHEIRE_LOGO_ASSETS = Object.freeze({
      normalIdle: 'alcheire_normal.png',
      transform: 'alcheire_transform.webp',
      revert: 'alcheire_revert.webp',
      crimsonIdle: 'alcheire_crimson.png',
      crimsonFavicon: 'alcheire_crimson_icon_192.png',
      wordmarkNormal: 'alcheire_wordmark_normal.png',
      wordmarkCrimson: 'alcheire_wordmark_crimson.png',
      wordmarkBurn: 'alcheire_wordmark_burn.webp',
      wordmarkRevert: 'alcheire_wordmark_revert.webp'
    });

    const _alcheireBrandState = {
      initialized: false,
      preloaded: false,
      isHovered: false,
      isTouchHolding: false,
      justTransformed: false,
      touchPointerId: null,
      touchStartX: 0,
      touchStartY: 0,
      isTransforming: false,
      suppressClickUntil: 0,
      auraVisualTimer: null,
      chargeVisualTimer: null,
      triggerTimer: null,
      shockTimer: null,
      wordmarkFinishTimer: null,
      finishTimer: null,
      fissureStrikeTimer: null,
      fissureCleanupTimer: null,
      timers: [],
      pendingRevokeUrls: [],
      assetBlobs: {},
      blobUrls: {},
      activeTransformObjUrl: null,
      activeWordmarkObjUrl: null,
      lastFaviconCrimson: false
    };

    function _prefersReducedMotion() {
      return typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }

    function _clearBrandTimerId(id) {
      if (!id) return;
      clearTimeout(id);
      if (Array.isArray(_alcheireBrandState.timers)) {
        const idx = _alcheireBrandState.timers.indexOf(id);
        if (idx !== -1) _alcheireBrandState.timers.splice(idx, 1);
      }
    }

    function _scheduleBrandTimer(fn, ms) {
      if (!Array.isArray(_alcheireBrandState.timers)) _alcheireBrandState.timers = [];
      const id = setTimeout(() => {
        const idx = _alcheireBrandState.timers.indexOf(id);
        if (idx !== -1) _alcheireBrandState.timers.splice(idx, 1);
        fn();
      }, ms);
      _alcheireBrandState.timers.push(id);
      return id;
    }

    function _clearBrandTimers() {
      if (Array.isArray(_alcheireBrandState.timers)) {
        while (_alcheireBrandState.timers.length) {
          clearTimeout(_alcheireBrandState.timers.pop());
        }
      }
      _alcheireBrandState.auraVisualTimer = null;
      _alcheireBrandState.chargeVisualTimer = null;
      _alcheireBrandState.triggerTimer = null;
      _alcheireBrandState.shockTimer = null;
      _alcheireBrandState.wordmarkFinishTimer = null;
      _alcheireBrandState.finishTimer = null;
      _alcheireBrandState.fissureStrikeTimer = null;
      _alcheireBrandState.fissureCleanupTimer = null;
      if (Array.isArray(_alcheireBrandState.pendingRevokeUrls) && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        while (_alcheireBrandState.pendingRevokeUrls.length) {
          const staleUrl = _alcheireBrandState.pendingRevokeUrls.pop();
          try { URL.revokeObjectURL(staleUrl); } catch (e) {}
        }
      }
    }

    const ALCHEIRE_LOGO_ASSET_VER = '20261124v2';
    function getAlcheireLogoAssetUrl(filename, bustCache = false) {
      const isFileProto = typeof window !== 'undefined' && window.location && window.location.protocol === 'file:';
      const base = isFileProto ? 'assets/logo/' : '/assets/logo/';
      const url = base + filename;
      if (isFileProto) return url;
      return bustCache ? `${url}?v=${ALCHEIRE_LOGO_ASSET_VER}&t=${Date.now()}` : `${url}?v=${ALCHEIRE_LOGO_ASSET_VER}`;
    }

    function preloadAlcheireLogoAssets() {
      if (_alcheireBrandState.preloaded) return;
      _alcheireBrandState.preloaded = true;
      const entries = [
        ['normalIdle', ALCHEIRE_LOGO_ASSETS.normalIdle],
        ['crimsonIdle', ALCHEIRE_LOGO_ASSETS.crimsonIdle],
        ['transform', ALCHEIRE_LOGO_ASSETS.transform],
        ['revert', ALCHEIRE_LOGO_ASSETS.revert],
        ['crimsonFavicon', ALCHEIRE_LOGO_ASSETS.crimsonFavicon],
        ['wordmarkNormal', ALCHEIRE_LOGO_ASSETS.wordmarkNormal],
        ['wordmarkCrimson', ALCHEIRE_LOGO_ASSETS.wordmarkCrimson],
        ['wordmarkBurn', ALCHEIRE_LOGO_ASSETS.wordmarkBurn],
        ['wordmarkRevert', ALCHEIRE_LOGO_ASSETS.wordmarkRevert]
      ];
      const oneShotAnimKeys = new Set(['transform', 'revert', 'wordmarkBurn', 'wordmarkRevert']);
      const isFileProto = typeof window !== 'undefined' && window.location && window.location.protocol === 'file:';
      const canBlobPreload = !isFileProto && typeof fetch === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';

      if (canBlobPreload) {
        entries.forEach(([key, filename]) => {
          fetch(getAlcheireLogoAssetUrl(filename), { cache: 'default' })
            .then(resp => (resp && resp.ok) ? resp.blob() : null)
            .then(blob => {
              if (!blob) return;
              _alcheireBrandState.assetBlobs[key] = blob;
              if (!oneShotAnimKeys.has(key)) {
                const objUrl = URL.createObjectURL(blob);
                _alcheireBrandState.blobUrls[key] = objUrl;
                if (typeof Image !== 'undefined') {
                  const warmImg = new Image();
                  warmImg.decoding = 'async';
                  warmImg.src = objUrl;
                  if (typeof warmImg.decode === 'function') warmImg.decode().catch(() => {});
                }
              }
            })
            .catch(() => {});
        });
        return;
      }

      if (typeof Image !== 'undefined') {
        window.__alcheirePreloadedLogoImages = entries.map(([, name]) => {
          const img = new Image();
          img.decoding = 'async';
          img.src = getAlcheireLogoAssetUrl(name);
          return img;
        });
      }
    }

    function isCrimsonAlchemyUnlocked() {
      let localFlag = false;
      try {
        if (typeof localStorage !== 'undefined') {
          localFlag = localStorage.getItem(STORAGE_CRIMSON_UNLOCKED_KEY) === '1';
        }
      } catch (e) {}
      const uiFlag = Boolean(typeof userSettings !== 'undefined' && userSettings?.ui?.crimsonThemeUnlocked);
      const extrasFlag = Boolean(typeof userExtras !== 'undefined' && userExtras?.crimsonThemeUnlocked);
      return Boolean(localFlag || uiFlag || extrasFlag);
    }

    function isCrimsonAlchemyActive() {
      if (typeof document !== 'undefined' && document.documentElement && typeof document.documentElement.getAttribute === 'function' && document.documentElement.getAttribute('data-site-theme') === 'crimson-alchemy') {
        return true;
      }
      return Boolean(typeof userSettings !== 'undefined' && userSettings?.ui?.theme === 'crimson-alchemy' && isCrimsonAlchemyUnlocked());
    }

    function updateAlcheireFavicon(useCrimson) {
      if (typeof document === 'undefined') return;
      const wantCrimson = Boolean(useCrimson);
      if (_alcheireBrandState.lastFaviconCrimson === wantCrimson) return;
      _alcheireBrandState.lastFaviconCrimson = wantCrimson;
      const isFileProto = typeof window !== 'undefined' && window.location && window.location.protocol === 'file:';
      const cacheTag = isFileProto ? '' : `?v=${ALCHEIRE_LOGO_ASSET_VER}`;
      const crimsonHref = getAlcheireLogoAssetUrl(ALCHEIRE_LOGO_ASSETS.crimsonFavicon, false);

      const linkSet = new Set();
      if (typeof document.querySelectorAll === 'function') {
        document.querySelectorAll('link[rel*="icon"]').forEach(el => {
          if (el) linkSet.add(el);
        });
      }
      if (typeof document.getElementById === 'function') {
        ['alcheireFavicon64', 'alcheireShortcutIcon', 'alcheireFavicon192', 'alcheireFaviconSvg'].forEach(fid => {
          const el = document.getElementById(fid);
          if (el) linkSet.add(el);
        });
      }

      linkSet.forEach(el => {
        if (!el || typeof el.getAttribute !== 'function' || typeof el.setAttribute !== 'function') return;
        if (!el.getAttribute('data-default-href')) {
          el.setAttribute('data-default-href', el.getAttribute('href') || '');
        }
        if (!el.getAttribute('data-default-type') && el.getAttribute('type')) {
          el.setAttribute('data-default-type', el.getAttribute('type'));
        }
        if (useCrimson) {
          el.setAttribute('type', 'image/png');
          el.setAttribute('href', crimsonHref);
        } else {
          const defType = el.getAttribute('data-default-type');
          if (defType) el.setAttribute('type', defType);
          const defHref = el.getAttribute('data-default-href');
          if (defHref) {
            const restored = (!isFileProto && (defHref.startsWith('/api/') || defHref.startsWith('/assets/')))
              ? `${defHref.split('?')[0]}${cacheTag}`
              : defHref;
            el.setAttribute('href', restored);
          }
        }
      });

      if (typeof document.getElementById === 'function') {
        const themeMeta = document.getElementById('alcheireThemeColorMeta');
        if (themeMeta && typeof themeMeta.setAttribute === 'function') {
          themeMeta.setAttribute('content', useCrimson ? '#09070a' : '#09090b');
        }
      }
    }

    function _revokeObjectUrlDeferred(url) {
      if (!url || typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
      if (!Array.isArray(_alcheireBrandState.pendingRevokeUrls)) _alcheireBrandState.pendingRevokeUrls = [];
      _alcheireBrandState.pendingRevokeUrls.push(url);
      _scheduleBrandTimer(() => {
        const idx = _alcheireBrandState.pendingRevokeUrls.indexOf(url);
        if (idx !== -1) _alcheireBrandState.pendingRevokeUrls.splice(idx, 1);
        try { URL.revokeObjectURL(url); } catch (e) {}
      }, 250);
    }

    function updateAlcheireWordmark(mode) {
      if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
      const wm = document.getElementById('alcheireBrandWordmarkImg');
      if (!wm) return;
      if (wm.dataset) delete wm.dataset.fb;
      const prevObjUrl = _alcheireBrandState.activeWordmarkObjUrl;
      _alcheireBrandState.activeWordmarkObjUrl = null;
      if ((mode === 'burn' || mode === 'revert') && !_prefersReducedMotion()) {
        const assetKey = mode === 'burn' ? 'wordmarkBurn' : 'wordmarkRevert';
        if (_alcheireBrandState.assetBlobs[assetKey] && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          const freshUrl = URL.createObjectURL(_alcheireBrandState.assetBlobs[assetKey]);
          _alcheireBrandState.activeWordmarkObjUrl = freshUrl;
          wm.src = freshUrl;
        } else {
          wm.src = getAlcheireLogoAssetUrl(ALCHEIRE_LOGO_ASSETS[assetKey], true);
        }
        if (prevObjUrl) _revokeObjectUrlDeferred(prevObjUrl);
        return;
      }
      const useCrimson = (mode === true || mode === 'crimson' || mode === 'burn');
      const key = useCrimson ? 'wordmarkCrimson' : 'wordmarkNormal';
      wm.src = _alcheireBrandState.blobUrls[key] || getAlcheireLogoAssetUrl(ALCHEIRE_LOGO_ASSETS[key]);
      if (prevObjUrl) _revokeObjectUrlDeferred(prevObjUrl);
    }

    function updateAlcheireHeaderLogo(mode = 'idle') {
      if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
      const img = document.getElementById('alcheireBrandLogoImg');
      const stage = document.getElementById('alcheireLogoStage');
      if (!img) return;
      if (img.dataset) delete img.dataset.fb;
      if ((mode === 'transform' || mode === 'revert') && !_prefersReducedMotion()) {
        if (stage && stage.classList) stage.classList.remove('alcheire-logo-hovered');
        const prevObjUrl = _alcheireBrandState.activeTransformObjUrl;
        _alcheireBrandState.activeTransformObjUrl = null;
        if (_alcheireBrandState.assetBlobs[mode] && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          const freshObjUrl = URL.createObjectURL(_alcheireBrandState.assetBlobs[mode]);
          _alcheireBrandState.activeTransformObjUrl = freshObjUrl;
          img.src = freshObjUrl;
        } else {
          img.src = getAlcheireLogoAssetUrl(ALCHEIRE_LOGO_ASSETS[mode], true);
        }
        if (prevObjUrl) _revokeObjectUrlDeferred(prevObjUrl);
        return;
      }
      if (stage && stage.classList) {
        stage.classList.toggle('alcheire-logo-hovered', mode === 'hover');
      }
      const crimson = isCrimsonAlchemyActive();
      const assetKey = crimson ? 'crimsonIdle' : 'normalIdle';
      img.src = _alcheireBrandState.blobUrls[assetKey] || getAlcheireLogoAssetUrl(ALCHEIRE_LOGO_ASSETS[assetKey]);
    }

    const ALCHEIRE_BG_FISSURES_PATHS = Object.freeze({
      trunks: [
        'M 72 28 L 108 66 L 100 84 L 144 120 L 172 126 L 214 166',
        'M 0 470 L 46 488 L 78 474 L 124 506',
        'M 0 1018 L 76 1010 L 118 964 L 148 974 L 196 922',
        'M 84 1080 L 76 1010',
        'M 1920 126 L 1868 148 L 1834 136 L 1782 174',
        'M 1920 612 L 1864 594 L 1822 616 L 1772 588',
        'M 1920 1006 L 1842 1002 L 1792 956 L 1758 968 L 1704 918',
        'M 1836 1080 L 1842 1002'
      ],
      mids: [
        'M 214 166 L 242 182 L 286 206 L 312 228',
        'M 92 42 L 156 48 L 198 36 L 258 52',
        'M 100 84 L 80 134 L 92 178 L 62 228',
        'M 124 506 L 162 502 L 204 526 L 238 518',
        'M 78 474 L 108 534 L 92 578 L 126 618',
        'M 196 922 L 234 910 L 276 874 L 308 882',
        'M 118 964 L 94 902 L 112 854 L 86 804',
        'M 148 974 L 212 1004 L 268 996 L 328 1024',
        'M 1782 174 L 1738 170 L 1692 202 L 1654 196',
        'M 1834 136 L 1810 204 L 1836 256 L 1794 308',
        'M 1772 588 L 1726 602 L 1682 582',
        'M 1822 616 L 1790 664 L 1804 704',
        'M 1704 918 L 1660 912 L 1614 876 L 1578 884',
        'M 1792 956 L 1818 892 L 1796 846 L 1824 796',
        'M 1758 968 L 1696 1004 L 1642 994 L 1582 1026'
      ],
      tips: [
        'M 312 228 L 348 242 L 386 266',
        'M 258 52 L 316 44 L 372 60 L 424 54',
        'M 62 228 L 74 274 L 48 326',
        'M 144 120 L 178 96 L 212 102',
        'M 238 518 L 274 536 L 302 530',
        'M 126 618 L 114 658 L 142 688',
        'M 308 882 L 352 846 L 392 834',
        'M 86 804 L 96 762',
        'M 328 1024 L 388 1018 L 432 1038',
        'M 1654 196 L 1610 220 L 1574 214',
        'M 1794 308 L 1812 356 L 1780 404',
        'M 1682 582 L 1640 596 L 1608 588',
        'M 1804 704 L 1772 738',
        'M 1578 884 L 1532 850 L 1492 840',
        'M 1824 796 L 1808 756',
        'M 1582 1026 L 1526 1020 L 1478 1042'
      ],
      roots: [
        'M 72 28 L 108 66 L 100 84 L 144 120',
        'M 0 1018 L 76 1010 L 118 964',
        'M 1920 126 L 1868 148 L 1834 136',
        'M 1920 1006 L 1842 1002 L 1792 956'
      ]
    });

    function ensureAlcheireBgFissures() {
      if (typeof document === 'undefined' || !document.body) return null;
      let layer = document.getElementById('alcheireBgFissures');
      if (layer) return layer;

      layer = document.createElement('div');
      layer.id = 'alcheireBgFissures';
      layer.setAttribute('aria-hidden', 'true');

      const mkPaths = (list, cls) => list.map(d => `<path class="${cls}" d="${d}"/>`).join('');
      layer.innerHTML = [
        '<svg class="alcheire-fissures-svg" viewBox="0 0 1920 1080" preserveAspectRatio="xMidYMid slice" aria-hidden="true">',
        '  <defs>',
        '    <filter id="alcheireFissureGlow" x="-15%" y="-15%" width="130%" height="130%">',
        '      <feGaussianBlur stdDeviation="2.6"/>',
        '    </filter>',
        '  </defs>',
        '  <g class="fissure-seam-layer">',
        mkPaths(ALCHEIRE_BG_FISSURES_PATHS.trunks, 'fissure-seam-trunk'),
        mkPaths(ALCHEIRE_BG_FISSURES_PATHS.mids, 'fissure-seam-mid'),
        mkPaths(ALCHEIRE_BG_FISSURES_PATHS.tips, 'fissure-seam-tip'),
        mkPaths(ALCHEIRE_BG_FISSURES_PATHS.trunks, 'fissure-rim-trunk'),
        mkPaths(ALCHEIRE_BG_FISSURES_PATHS.mids, 'fissure-rim-mid'),
        '  </g>',
        '  <g class="fissure-glow-layer">',
        '    <g filter="url(#alcheireFissureGlow)">',
        mkPaths(ALCHEIRE_BG_FISSURES_PATHS.trunks, 'fissure-halo-trunk'),
        mkPaths(ALCHEIRE_BG_FISSURES_PATHS.mids, 'fissure-halo-mid'),
        mkPaths(ALCHEIRE_BG_FISSURES_PATHS.tips, 'fissure-halo-tip'),
        '    </g>',
        mkPaths(ALCHEIRE_BG_FISSURES_PATHS.trunks, 'fissure-vein-trunk'),
        mkPaths(ALCHEIRE_BG_FISSURES_PATHS.mids, 'fissure-vein-mid'),
        mkPaths(ALCHEIRE_BG_FISSURES_PATHS.tips, 'fissure-vein-tip'),
        mkPaths(ALCHEIRE_BG_FISSURES_PATHS.roots, 'fissure-core-root'),
        '  </g>',
        '</svg>'
      ].join('');

      document.body.insertBefore(layer, document.body.firstChild);
      return layer;
    }

    function syncAlcheireBgFissures(active, opts = {}) {
      if (typeof document === 'undefined' || !document.body) return;
      if (active) {
        if (_alcheireBrandState.fissureCleanupTimer) {
          _clearBrandTimerId(_alcheireBrandState.fissureCleanupTimer);
          _alcheireBrandState.fissureCleanupTimer = null;
        }
        const layer = ensureAlcheireBgFissures();
        if (layer) {
          layer.style.display = '';
          layer.style.opacity = '';
          if (layer.classList) layer.classList.add('is-active');
        }
        return;
      }
      if (_alcheireBrandState.fissureStrikeTimer) {
        _clearBrandTimerId(_alcheireBrandState.fissureStrikeTimer);
        _alcheireBrandState.fissureStrikeTimer = null;
      }
      if (_alcheireBrandState.fissureCleanupTimer) {
        _clearBrandTimerId(_alcheireBrandState.fissureCleanupTimer);
        _alcheireBrandState.fissureCleanupTimer = null;
      }
      const existing = document.getElementById('alcheireBgFissures');
      if (!existing) return;
      if (existing.classList) {
        existing.classList.remove('is-striking', 'is-active');
      }
      if (opts.immediate || _prefersReducedMotion()) {
        existing.remove();
      } else {
        _alcheireBrandState.fissureCleanupTimer = _scheduleBrandTimer(() => {
          _alcheireBrandState.fissureCleanupTimer = null;
          const stale = document.getElementById('alcheireBgFissures');
          if (stale && !isCrimsonAlchemyActive()) {
            stale.remove();
          }
        }, 450);
      }
    }

    function triggerAlcheireBgFissuresStrike() {
      if (typeof document === 'undefined' || !document.body) return;
      const layer = ensureAlcheireBgFissures();
      if (!layer || !layer.classList) return;
      if (_alcheireBrandState.fissureStrikeTimer) {
        _clearBrandTimerId(_alcheireBrandState.fissureStrikeTimer);
        _alcheireBrandState.fissureStrikeTimer = null;
      }
      if (_prefersReducedMotion()) {
        layer.classList.remove('is-striking');
        layer.classList.add('is-active');
        return;
      }
      layer.classList.remove('is-striking');
      void layer.offsetWidth;
      layer.classList.add('is-active', 'is-striking');
      _alcheireBrandState.fissureStrikeTimer = _scheduleBrandTimer(() => {
        _alcheireBrandState.fissureStrikeTimer = null;
        if (layer && layer.classList) {
          layer.classList.remove('is-striking');
        }
      }, 1180);
    }

    function triggerAlcheireShockwave(isReverse, onApplyTheme) {
      if (typeof document === 'undefined' || !document.body) {
        if (typeof onApplyTheme === 'function') onApplyTheme();
        return;
      }
      const existing = document.getElementById('alcheireShockwaveOverlay');
      if (existing) existing.remove();

      if (_prefersReducedMotion()) {
        if (typeof onApplyTheme === 'function') onApplyTheme();
        return;
      }

      const logoEl = document.getElementById('alcheireBrandLogoImg') || document.getElementById('alcheireLogoStage');
      let cx = 48;
      let cy = 32;
      if (logoEl && typeof logoEl.getBoundingClientRect === 'function') {
        const rect = logoEl.getBoundingClientRect();
        if (rect && rect.width > 0 && rect.height > 0) {
          cx = Math.round(rect.left + rect.width / 2);
          cy = Math.round(rect.top + rect.height / 2);
        }
      }

      const vw = (typeof window !== 'undefined' && Number(window.innerWidth)) ? Number(window.innerWidth) : 1280;
      const vh = (typeof window !== 'undefined' && Number(window.innerHeight)) ? Number(window.innerHeight) : 800;
      const maxScale = Math.max(18, Math.ceil((Math.hypot(vw, vh) * 2.25) / 100));

      const overlay = document.createElement('div');
      overlay.id = 'alcheireShockwaveOverlay';
      overlay.style.setProperty('--shock-x', `${cx}px`);
      overlay.style.setProperty('--shock-y', `${cy}px`);
      overlay.style.setProperty('--shock-max-scale', String(maxScale));

      if (isReverse) {
        overlay.className = 'alcheire-shock-reverse';
        const flash = document.createElement('div');
        flash.className = 'alcheire-shock-flash';
        const ringOuter = document.createElement('div');
        ringOuter.className = 'alcheire-shock-ring-outer';
        const ringInner = document.createElement('div');
        ringInner.className = 'alcheire-shock-ring-inner';
        overlay.appendChild(flash);
        overlay.appendChild(ringOuter);
        overlay.appendChild(ringInner);
      }

      const reduceMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      let arcCanvas = null;
      if (!isReverse && !reduceMotion && typeof document.createElement === 'function') {
        arcCanvas = document.createElement('canvas');
        arcCanvas.id = 'alcheireArcCanvas';
        const dpr = Math.min(2, Number(window.devicePixelRatio) || 1);
        arcCanvas.width = Math.max(1, Math.floor(vw * dpr));
        arcCanvas.height = Math.max(1, Math.floor(vh * dpr));
        overlay.appendChild(arcCanvas);

        const ctx = arcCanvas.getContext ? arcCanvas.getContext('2d') : null;
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

          const buildFractalBolt = (x1, y1, x2, y2, displace, depth) => {
            if (depth <= 0) return [[x1, y1], [x2, y2]];
            const dx = x2 - x1;
            const dy = y2 - y1;
            const len = Math.hypot(dx, dy) || 1;
            const nx = -dy / len;
            const ny = dx / len;
            const offset = (Math.random() - 0.5) * 2 * displace;
            const mx = (x1 + x2) * 0.5 + nx * offset;
            const my = (y1 + y2) * 0.5 + ny * offset;
            const left = buildFractalBolt(x1, y1, mx, my, displace * 0.52, depth - 1);
            const right = buildFractalBolt(mx, my, x2, y2, displace * 0.52, depth - 1);
            return left.concat(right.slice(1));
          };

          const generateArcField = () => {
            const targets = [
              [vw * 0.34, vh * 0.08],
              [vw * 0.72, vh * 0.11],
              [vw * 0.96, vh * 0.34],
              [vw * 0.84, vh * 0.76],
              [vw * 0.52, vh * 0.92],
              [vw * 0.24, vh * 0.78],
              [Math.max(12, cx - vw * 0.08), vh * 0.52]
            ];
            const bolts = [];
            targets.forEach(([tx, ty]) => {
              const dist = Math.hypot(tx - cx, ty - cy);
              const mainPts = buildFractalBolt(cx, cy, tx, ty, Math.min(82, dist * 0.18), 5);
              bolts.push({ pts: mainPts, rootW: 2.6, tipW: 0.45, alphaMul: 1.0 });
              const branchCount = Math.random() < 0.7 ? 2 : 1;
              for (let b = 0; b < branchCount; b++) {
                const splitIdx = Math.max(2, Math.floor(mainPts.length * (0.28 + b * 0.32)));
                const [bx, by] = mainPts[Math.min(mainPts.length - 1, splitIdx)];
                const baseAngle = Math.atan2(ty - cy, tx - cx) + (Math.random() < 0.5 ? 1 : -1) * (0.35 + Math.random() * 0.45);
                const bLen = dist * (0.25 + Math.random() * 0.22);
                const bPts = buildFractalBolt(bx, by, bx + Math.cos(baseAngle) * bLen, by + Math.sin(baseAngle) * bLen, bLen * 0.2, 4);
                bolts.push({ pts: bPts, rootW: 1.35, tipW: 0.25, alphaMul: 0.72 });
              }
            });
            return bolts;
          };

          const drawTaperedPass = (pts, rootW, tipW, progress, strokeStyle, passScale) => {
            if (!pts || pts.length < 2) return;
            const totalSegs = pts.length - 1;
            const maxSegs = Math.max(1, Math.floor(totalSegs * progress));
            const bandCount = 4;
            ctx.strokeStyle = strokeStyle;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            for (let b = 0; b < bandCount; b++) {
              const startIdx = Math.floor((b * maxSegs) / bandCount);
              const endIdx = Math.floor(((b + 1) * maxSegs) / bandCount);
              if (startIdx >= endIdx) continue;
              let widthSum = 0;
              for (let i = startIdx; i < endIdx; i++) {
                const t = i / Math.max(1, totalSegs - 1);
                widthSum += Math.max(0.25, (rootW + (tipW - rootW) * t) * passScale);
              }
              ctx.lineWidth = widthSum / (endIdx - startIdx);
              ctx.beginPath();
              for (let i = startIdx; i < endIdx; i++) {
                ctx.moveTo(pts[i][0], pts[i][1]);
                ctx.lineTo(pts[i + 1][0], pts[i + 1][1]);
              }
              ctx.stroke();
            }
          };

          let bolts = generateArcField();
          let lastFlickerBucket = 0;
          const totalMs = 780;
          const startTs = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();

          const stepFrame = (nowTs) => {
            const now = nowTs || ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now());
            const elapsed = now - startTs;
            if (elapsed >= totalMs || !arcCanvas.isConnected) {
              ctx.clearRect(0, 0, vw, vh);
              return;
            }
            const progress = Math.min(1, elapsed / 190);
            const bucket = Math.floor(elapsed / 70);
            if (bucket > lastFlickerBucket && bucket <= 3) {
              lastFlickerBucket = bucket;
              bolts = generateArcField();
            }
            const flickerGain = (elapsed > 180 && elapsed < 410 && (bucket % 2 === 1)) ? 0.62 : 1.0;
            const fadeOut = elapsed < 420 ? 1.0 : Math.max(0, 1 - (elapsed - 420) / (totalMs - 420));

            ctx.clearRect(0, 0, vw, vh);
            ctx.globalCompositeOperation = 'lighter';
            bolts.forEach(bolt => {
              const a = fadeOut * flickerGain * bolt.alphaMul;
              if (a <= 0.02) return;
              drawTaperedPass(bolt.pts, bolt.rootW, bolt.tipW, progress, `rgba(220, 38, 38, ${(0.28 * a).toFixed(3)})`, 3.6);
              drawTaperedPass(bolt.pts, bolt.rootW, bolt.tipW, progress, `rgba(239, 68, 68, ${(0.78 * a).toFixed(3)})`, 1.45);
              drawTaperedPass(bolt.pts, bolt.rootW, bolt.tipW, progress, `rgba(255, 241, 242, ${(0.95 * a).toFixed(3)})`, 0.48);
            });
            ctx.globalCompositeOperation = 'source-over';
            requestAnimationFrame(stepFrame);
          };

          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(stepFrame);
          }
        }
      }

      document.body.appendChild(overlay);
      if (!isReverse) {
        triggerAlcheireBgFissuresStrike();
      }

      // Single-frame GPU theme switch synced as fractal arcs propagate across viewport
      _scheduleBrandTimer(() => {
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            if (typeof onApplyTheme === 'function') onApplyTheme();
          });
        } else if (typeof onApplyTheme === 'function') {
          onApplyTheme();
        }
      }, isReverse ? 120 : 180);

      _scheduleBrandTimer(() => {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      }, isReverse ? 860 : 960);
    }

    function renderCrimsonThemeSettingsUI() {
      if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
      const section = document.getElementById('crimsonAlchemyThemeSection');
      if (!section || !section.classList) return;
      const unlocked = isCrimsonAlchemyUnlocked();
      section.classList.remove('hidden', 'ash-bar-item-hidden');
      section.classList.toggle('border-red-900/50', unlocked);
      section.classList.toggle('border-zinc-800', !unlocked);

      const lockedHint = document.getElementById('crimsonAlchemyLockedHint');
      const unlockedContent = document.getElementById('crimsonAlchemyUnlockedContent');
      if (lockedHint && lockedHint.classList) lockedHint.classList.toggle('hidden', unlocked);
      if (unlockedContent && unlockedContent.classList) unlockedContent.classList.toggle('hidden', !unlocked);
      if (!unlocked || typeof document.querySelectorAll !== 'function') return;

      const activeKey = isCrimsonAlchemyActive() ? 'crimson-alchemy' : 'normal';
      document.querySelectorAll('.site-theme-btn').forEach(btn => {
        const key = btn.getAttribute('data-site-theme-option');
        const isAct = key === activeKey;
        const chk = btn.querySelector('.site-theme-check');
        if (isAct) {
          btn.classList.add('border-accent', 'ring-1', 'ring-accent', 'bg-zinc-800/80');
          btn.classList.remove('border-zinc-800', 'bg-zinc-900');
          btn.style.borderColor = 'var(--accent-color)';
          if (chk) chk.classList.remove('hidden');
        } else {
          btn.classList.remove('border-accent', 'ring-1', 'ring-accent', 'bg-zinc-800/80');
          btn.classList.add('border-zinc-800', 'bg-zinc-900');
          btn.style.borderColor = '';
          if (chk) chk.classList.add('hidden');
        }
      });
    }

    function applySiteTheme(themeName, opts = {}) {
      if (!_alcheireBrandState.isTransforming) {
        _clearBrandTimers();
      }
      const wantCrimson = themeName === 'crimson-alchemy' && (opts.forceUnlock || isCrimsonAlchemyUnlocked());
      const ui = (typeof _ensureUiSettingsSchema === 'function') ? _ensureUiSettingsSchema() : (userSettings?.ui || {});
      const root = (typeof document !== 'undefined' && document.documentElement) ? document.documentElement : null;

      if (wantCrimson) {
        if (opts.forceUnlock) {
          try { if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_CRIMSON_UNLOCKED_KEY, '1'); } catch (e) {}
          ui.crimsonThemeUnlocked = true;
          if (typeof userExtras !== 'undefined' && userExtras) userExtras.crimsonThemeUnlocked = true;
        }
        ui.theme = 'crimson-alchemy';
        if (typeof userExtras !== 'undefined' && userExtras) userExtras.siteTheme = 'crimson-alchemy';
        if (root && typeof root.setAttribute === 'function') {
          root.setAttribute('data-site-theme', 'crimson-alchemy');
          root.setAttribute('data-theme', 'crimson');
        }
        if (root && root.style && typeof root.style.setProperty === 'function') {
          root.style.setProperty('--accent-color', '#dc2626');
          root.style.setProperty('--accent-rgb', '220, 38, 38');
          root.style.setProperty('--accent-light', '#fda4af');
          root.style.setProperty('--accent-subtle', 'rgba(220, 38, 38, 0.16)');
          root.style.setProperty('--accent-border', 'rgba(220, 38, 38, 0.48)');
        }
        if (typeof updateThemeButtonsUI === 'function') updateThemeButtonsUI(null);
        updateAlcheireFavicon(true);
        syncAlcheireBgFissures(true);
      } else {
        ui.theme = 'dark-minimal';
        if (typeof userExtras !== 'undefined' && userExtras) userExtras.siteTheme = 'normal';
        if (root && typeof root.removeAttribute === 'function') root.removeAttribute('data-site-theme');
        updateAlcheireFavicon(false);
        syncAlcheireBgFissures(false, { immediate: Boolean(opts.immediateFissureClear) });
        if (!opts.skipAccentApply && typeof applyThemeAccent === 'function' && root && root.style) {
          applyThemeAccent(ui.accentColor || 'slate');
        }
      }

      if (!opts.skipWordmarkSwap && !_alcheireBrandState.isTransforming) {
        if (_alcheireBrandState.wordmarkFinishTimer) {
          _clearBrandTimerId(_alcheireBrandState.wordmarkFinishTimer);
          _alcheireBrandState.wordmarkFinishTimer = null;
        }
        updateAlcheireWordmark(wantCrimson);
      }
      if (!opts.skipLogoSwap && !_alcheireBrandState.isTransforming) {
        updateAlcheireHeaderLogo(_alcheireBrandState.isHovered ? 'hover' : 'idle');
      }
      renderCrimsonThemeSettingsUI();
      if (typeof updateGlobalSettingsCategorySummaries === 'function') {
        updateGlobalSettingsCategorySummaries();
      }
      if (!opts.skipCatalogRerender && typeof isBootstrappingUI !== 'undefined' && !isBootstrappingUI) {
        if (typeof updateContinueWatchingHero === 'function') updateContinueWatchingHero();
        if (typeof renderCatalog === 'function') renderCatalog();
        if (typeof renderEpisodePlaylist === 'function' && typeof currentAnime !== 'undefined' && currentAnime) renderEpisodePlaylist();
      }
      if (opts.persist) {
        if (typeof saveUserSettings === 'function') saveUserSettings();
        if (typeof saveUserExtras === 'function') saveUserExtras(true);
      }
      return wantCrimson ? 'crimson-alchemy' : 'normal';
    }

    function setSiteTheme(themeName) {
      if (themeName === 'crimson-alchemy' && !isCrimsonAlchemyUnlocked()) {
        if (typeof showFloatingToast === 'function') {
          showFloatingToast(t('theme.crimson_locked'));
        }
        return;
      }
      if (_alcheireBrandState.isTransforming) {
        _alcheireBrandState.isTransforming = false;
      }
      _clearBrandTimers();
      const applied = applySiteTheme(themeName, {
        persist: true,
        skipCatalogRerender: true,
        immediateFissureClear: themeName !== 'crimson-alchemy'
      });
      if (typeof showFloatingToast === 'function') {
        if (applied === 'crimson-alchemy') {
          showFloatingToast(t('theme.crimson_enabled'), 3200, 'flame');
        } else {
          showFloatingToast(t('theme.classic_enabled'), 2800, 'sparkles');
        }
      }
    }

    function _onAccentSelectedResetCrimsonAlchemy() {
      if (!isCrimsonAlchemyActive()) return;
      applySiteTheme('normal', { persist: false, skipAccentApply: true, skipCatalogRerender: true });
      if (typeof saveUserExtras === 'function') saveUserExtras(true);
    }

    function syncCrimsonStateAfterServerLoad() {
      const unlocked = isCrimsonAlchemyUnlocked();
      try {
        if (unlocked && typeof localStorage !== 'undefined') {
          localStorage.setItem(STORAGE_CRIMSON_UNLOCKED_KEY, '1');
        }
      } catch (e) {}
      if (typeof userSettings !== 'undefined' && userSettings?.ui && unlocked) {
        userSettings.ui.crimsonThemeUnlocked = true;
        if (typeof userExtras !== 'undefined' && userExtras) {
          userExtras.crimsonThemeUnlocked = true;
          const domTheme = (typeof document !== 'undefined' && document.documentElement)
            ? document.documentElement.getAttribute('data-site-theme')
            : '';
          if (userExtras.siteTheme === 'crimson-alchemy' && (userSettings.ui.theme !== 'crimson-alchemy' || domTheme !== 'crimson-alchemy')) {
            applySiteTheme('crimson-alchemy', { persist: false, skipCatalogRerender: true });
            if (typeof saveUserSettings === 'function') saveUserSettings();
          } else if (userExtras.siteTheme === 'normal' && (userSettings.ui.theme === 'crimson-alchemy' || domTheme === 'crimson-alchemy')) {
            applySiteTheme('normal', { persist: false, skipCatalogRerender: true });
            if (typeof saveUserSettings === 'function') saveUserSettings();
          }
        }
      }
      renderCrimsonThemeSettingsUI();
      if (typeof updateGlobalSettingsCategorySummaries === 'function') {
        updateGlobalSettingsCategorySummaries();
      }
    }

    function _clearAlcheireLogoTimers(resetChargeClasses = true) {
      if (_alcheireBrandState.auraVisualTimer) {
        _clearBrandTimerId(_alcheireBrandState.auraVisualTimer);
        _alcheireBrandState.auraVisualTimer = null;
      }
      if (_alcheireBrandState.chargeVisualTimer) {
        _clearBrandTimerId(_alcheireBrandState.chargeVisualTimer);
        _alcheireBrandState.chargeVisualTimer = null;
      }
      if (_alcheireBrandState.triggerTimer) {
        _clearBrandTimerId(_alcheireBrandState.triggerTimer);
        _alcheireBrandState.triggerTimer = null;
      }
      if (resetChargeClasses) {
        const stage = document.getElementById('alcheireLogoStage');
        if (stage && stage.classList) {
          stage.classList.remove('alcheire-aura-active', 'alcheire-logo-charging', 'alcheire-logo-cooling');
        }
      }
    }

    function _startAlcheireChargeHold(isTouch) {
      if (_alcheireBrandState.isTransforming) return;
      _clearAlcheireLogoTimers(true);

      if (!_alcheireBrandState.isTransforming) {
        updateAlcheireHeaderLogo('hover');
      }

      const stage = document.getElementById('alcheireLogoStage');
      const currentlyCrimson = isCrimsonAlchemyActive();

      if (!_prefersReducedMotion()) {
        _alcheireBrandState.auraVisualTimer = _scheduleBrandTimer(() => {
          if (_alcheireBrandState.isTransforming) return;
          if (!_alcheireBrandState.isHovered && !_alcheireBrandState.isTouchHolding) return;
          if (stage && stage.classList) {
            stage.classList.remove('alcheire-aura-mode-crimson', 'alcheire-aura-mode-blue');
            stage.classList.add(currentlyCrimson ? 'alcheire-aura-mode-blue' : 'alcheire-aura-mode-crimson');
            stage.classList.add('alcheire-aura-active');
          }
        }, 1500);

        _alcheireBrandState.chargeVisualTimer = _scheduleBrandTimer(() => {
          if (_alcheireBrandState.isTransforming) return;
          if (!_alcheireBrandState.isHovered && !_alcheireBrandState.isTouchHolding) return;
          if (stage && stage.classList) {
            stage.classList.remove('alcheire-aura-mode-crimson', 'alcheire-aura-mode-blue');
            stage.classList.add(currentlyCrimson ? 'alcheire-aura-mode-blue' : 'alcheire-aura-mode-crimson');
            stage.classList.add('alcheire-aura-active');
            stage.classList.add(currentlyCrimson ? 'alcheire-logo-cooling' : 'alcheire-logo-charging');
          }
        }, 3000);
      }

      _alcheireBrandState.triggerTimer = _scheduleBrandTimer(() => {
        if (_alcheireBrandState.isTransforming) return;
        if (!_alcheireBrandState.isHovered && !_alcheireBrandState.isTouchHolding) return;
        if (isTouch) {
          _alcheireBrandState.justTransformed = true;
          _alcheireBrandState.suppressClickUntil = Date.now() + 900;
        }
        beginAlcheireCrimsonTransformation();
      }, 5000);
    }

    function _cancelAlcheireChargeHold() {
      _alcheireBrandState.isTouchHolding = false;
      _alcheireBrandState.touchPointerId = null;
      _clearAlcheireLogoTimers(true);
      if (!_alcheireBrandState.isTransforming) {
        updateAlcheireHeaderLogo(_alcheireBrandState.isHovered ? 'hover' : 'idle');
      }
    }

    function beginAlcheireCrimsonTransformation() {
      if (_alcheireBrandState.isTransforming) return;
      _clearAlcheireLogoTimers(true);
      _clearBrandTimers();
      _alcheireBrandState.isTouchHolding = false;
      _alcheireBrandState.touchPointerId = null;

      const currentlyCrimson = isCrimsonAlchemyActive();

      if (_prefersReducedMotion()) {
        _alcheireBrandState.isTransforming = false;
        if (!currentlyCrimson) {
          const wasUnlockedBefore = isCrimsonAlchemyUnlocked();
          applySiteTheme('crimson-alchemy', {
            forceUnlock: true,
            persist: true,
            skipCatalogRerender: true
          });
          updateAlcheireHeaderLogo(_alcheireBrandState.isHovered ? 'hover' : 'idle');
          updateAlcheireWordmark('crimson');
          if (typeof showFloatingToast === 'function') {
            showFloatingToast(
              wasUnlockedBefore ? t('theme.crimson_awakened') : t('theme.crimson_unlocked_toast'),
              wasUnlockedBefore ? 3200 : 5500,
              'flame'
            );
          }
        } else {
          applySiteTheme('normal', {
            persist: true,
            skipCatalogRerender: true,
            immediateFissureClear: true
          });
          updateAlcheireHeaderLogo(_alcheireBrandState.isHovered ? 'hover' : 'idle');
          updateAlcheireWordmark('normal');
          if (typeof showFloatingToast === 'function') {
            showFloatingToast(t('theme.classic_returned'), 3200, 'sparkles');
          }
        }
        return;
      }

      _alcheireBrandState.isTransforming = true;

      if (!currentlyCrimson) {
        const wasUnlockedBefore = isCrimsonAlchemyUnlocked();
        updateAlcheireHeaderLogo('transform');

        // Fractal crimson lightning erupts at 260ms (no explosion shockwave); arcs reach "IRE" ~65ms later (325ms)
        _alcheireBrandState.shockTimer = _scheduleBrandTimer(() => {
          triggerAlcheireShockwave(false, () => {
            applySiteTheme('crimson-alchemy', {
              forceUnlock: true,
              persist: true,
              skipLogoSwap: true,
              skipWordmarkSwap: true,
              skipCatalogRerender: true
            });
          });
          _scheduleBrandTimer(() => {
            updateAlcheireWordmark('burn');
            _alcheireBrandState.wordmarkFinishTimer = _scheduleBrandTimer(() => {
              _alcheireBrandState.wordmarkFinishTimer = null;
              updateAlcheireWordmark('crimson');
            }, 500);
          }, 65);
        }, 260);

        _alcheireBrandState.finishTimer = _scheduleBrandTimer(() => {
          _alcheireBrandState.isTransforming = false;
          updateAlcheireHeaderLogo(_alcheireBrandState.isHovered ? 'hover' : 'idle');
          if (typeof showFloatingToast === 'function') {
            if (!wasUnlockedBefore) {
              showFloatingToast(t('theme.crimson_unlocked_toast'), 5500, 'flame');
            } else {
              showFloatingToast(t('theme.crimson_awakened'), 3200, 'flame');
            }
          }
        }, 520);
      } else {
        updateAlcheireHeaderLogo('revert');

        // Shockwave erupts at 300ms; wordmark revert starts ~65ms later (365ms) as wave reaches "IRE"
        _alcheireBrandState.shockTimer = _scheduleBrandTimer(() => {
          triggerAlcheireShockwave(true, () => {
            applySiteTheme('normal', {
              persist: true,
              skipLogoSwap: true,
              skipWordmarkSwap: true,
              skipCatalogRerender: true
            });
          });
          _scheduleBrandTimer(() => {
            updateAlcheireWordmark('revert');
            _alcheireBrandState.wordmarkFinishTimer = _scheduleBrandTimer(() => {
              _alcheireBrandState.wordmarkFinishTimer = null;
              updateAlcheireWordmark('normal');
            }, 590);
          }, 65);
        }, 300);

        _alcheireBrandState.finishTimer = _scheduleBrandTimer(() => {
          _alcheireBrandState.isTransforming = false;
          updateAlcheireHeaderLogo(_alcheireBrandState.isHovered ? 'hover' : 'idle');
          if (typeof showFloatingToast === 'function') {
            showFloatingToast(t('theme.classic_returned'), 3200, 'sparkles');
          }
        }, 610);
      }
    }

    function handleAlcheireBrandClick(event) {
      if (Date.now() < _alcheireBrandState.suppressClickUntil) {
        if (event) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }
      if (typeof navigateTo === 'function') {
        navigateTo('home');
      }
    }

    function initAlcheireLogoEasterEgg() {
      preloadAlcheireLogoAssets();

      const ui = (typeof _ensureUiSettingsSchema === 'function') ? _ensureUiSettingsSchema() : (userSettings?.ui || {});
      const initialSiteTheme = (ui.theme === 'crimson-alchemy' && isCrimsonAlchemyUnlocked()) ? 'crimson-alchemy' : 'normal';
      applySiteTheme(initialSiteTheme, { persist: false, skipCatalogRerender: true });

      if (_alcheireBrandState.initialized) return;
      _alcheireBrandState.initialized = true;

      const stage = document.getElementById('alcheireLogoStage');
      if (!stage) return;

      stage.addEventListener('contextmenu', (e) => {
        e.preventDefault();
      });

      stage.addEventListener('pointerenter', (e) => {
        if (e.pointerType === 'touch') return;
        _alcheireBrandState.isHovered = true;
        _startAlcheireChargeHold(false);
      });

      stage.addEventListener('pointerleave', (e) => {
        if (e.pointerType === 'touch') return;
        _alcheireBrandState.isHovered = false;
        _cancelAlcheireChargeHold();
      });

      stage.addEventListener('pointerdown', (e) => {
        if (e.pointerType !== 'touch') return;
        _alcheireBrandState.justTransformed = false;
        _alcheireBrandState.isTouchHolding = true;
        _alcheireBrandState.touchPointerId = e.pointerId;
        _alcheireBrandState.touchStartX = Number(e.clientX || 0);
        _alcheireBrandState.touchStartY = Number(e.clientY || 0);
        try {
          if (typeof stage.setPointerCapture === 'function') {
            stage.setPointerCapture(e.pointerId);
          }
        } catch (_) {}
        _startAlcheireChargeHold(true);
      });

      stage.addEventListener('pointermove', (e) => {
        if (!_alcheireBrandState.isTouchHolding || e.pointerId !== _alcheireBrandState.touchPointerId) return;
        const dx = Math.abs(Number(e.clientX || 0) - _alcheireBrandState.touchStartX);
        const dy = Math.abs(Number(e.clientY || 0) - _alcheireBrandState.touchStartY);
        if (dx > 16 || dy > 16) {
          _cancelAlcheireChargeHold();
        }
      });

      const _handleTouchEnd = (e) => {
        if (e.pointerType !== 'touch') return;
        if (_alcheireBrandState.justTransformed) {
          _alcheireBrandState.justTransformed = false;
          _alcheireBrandState.suppressClickUntil = Date.now() + 500;
        }
        if (_alcheireBrandState.touchPointerId !== null && e.pointerId !== _alcheireBrandState.touchPointerId) return;
        _cancelAlcheireChargeHold();
      };

      ['pointerup', 'pointercancel'].forEach(evtName => {
        stage.addEventListener(evtName, _handleTouchEnd);
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener(evtName, _handleTouchEnd, { passive: true });
        }
      });

      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('blur', () => {
          _alcheireBrandState.isHovered = false;
          _cancelAlcheireChargeHold();
        });
      }
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', () => {
          if (document.hidden) {
            _alcheireBrandState.isHovered = false;
            _cancelAlcheireChargeHold();
          }
        });
      }
    }
