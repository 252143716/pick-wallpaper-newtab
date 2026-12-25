"use strict";

(() => {
  // Normalize relative CacheStorage requests under chrome-extension:// so WebWallGL bake cache hits 100%
  if (typeof Cache !== "undefined" && typeof location !== "undefined" && location.protocol === "chrome-extension:") {
    const normalizeCacheReq = (req) => (
      typeof req === "string" && !/^https?:/i.test(req)
        ? `https://prism-cache.local/${req.replace(/^\/+/, "")}`
        : req
    );
    const origMatch = Cache.prototype.match;
    const origPut = Cache.prototype.put;
    Cache.prototype.match = function (req, opts) { return origMatch.call(this, normalizeCacheReq(req), opts); };
    Cache.prototype.put = function (req, res) { return origPut.call(this, normalizeCacheReq(req), res); };
  }

  const cfg = (typeof window !== "undefined" && window.PrismConfig) || {};
  const BRIDGE_PRIMARY = cfg.BRIDGE_PRIMARY || "http://127.0.0.1:43198";
  const BRIDGE_FALLBACK = cfg.BRIDGE_FALLBACK || "http://127.0.0.1:43197";
  const NATIVE_HOST = cfg.NATIVE_HOST || "com.pickwallpaper.prism";
  const BUILTINS = cfg.BUILTINS || [
    { id: "forest", name: "森林晨光", type: "image", css: "radial-gradient(ellipse at 68% 20%,#f4df93aa,transparent 43%),radial-gradient(ellipse at 20% 85%,#195875,transparent 50%),linear-gradient(125deg,#0a2c34 5%,#226444 42%,#759663 75%,#bed19b)" }
  ];
  const TUNING_KEYS = cfg.TUNING_KEYS || ["fit", "brightness", "blur", "overlay", "speed", "sound", "fps", "quality", "renderDpr", "spectrum", "mediaInfo"];
  const STORAGE_KEYS = cfg.STORAGE_KEYS || {
    STEAM_CATALOG: "prism-steam-catalog",
    STEAM_REV: "prism-steam-rev",
    ACTIVE_POSTER: "pick-active-poster",
    VIEWPORT: "prism-viewport"
  };

  const PKG_CACHE_NAME = "prism-pkg-cache-v1";
  const POSTER_CACHE_NAME = "prism-posters-v2";
  const MAX_CACHED_PKGS = 6;
  const MAX_CACHED_POSTERS = 40;
  const READONLY_FALLBACK_PREFIXES = ["/api/status", "/api/wallpapers", "/api/workshop", "/project/", "/media", "/preview"];

  const $ = (sel) => document.querySelector(sel);

  // Event emitter
  const listeners = new Map();
  function on(event, fn) {
    if (typeof fn !== "function") return () => {};
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(fn);
    return () => off(event, fn);
  }
  function off(event, fn) {
    listeners.get(event)?.delete(fn);
  }
  function emit(event, data) {
    const set = listeners.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try { fn(data); } catch (err) { console.error(`[PrismWallpaper] listener error (${event}):`, err); }
    }
  }

  function getStore() {
    return window.PrismStore || null;
  }
  function getSettings() {
    return getStore()?.settings || cfg.DEFAULT_SETTINGS || {};
  }
  function saveSettings() {
    getStore()?.saveSettings?.();
  }
  function toast(msg, ms = 2600) {
    if (typeof window.PrismDesktop?.showToast === "function") {
      window.PrismDesktop.showToast(msg, ms);
      return;
    }
    const el = $("#toast");
    if (!el) return;
    el.textContent = String(msg || "");
    el.classList.add("is-visible");
    clearTimeout(el._prismWpToast);
    el._prismWpToast = setTimeout(() => el.classList.remove("is-visible"), ms);
  }

  function readJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch { return fallback; }
  }

  function isLocalBridgeUrl(url) {
    const s = String(url || "");
    return s.startsWith(BRIDGE_PRIMARY + "/") || s.startsWith(BRIDGE_FALLBACK + "/");
  }

  function rewriteBridgeUrl(url, targetBase = activeBridgeBase) {
    if (typeof url !== "string" || !url) return url;
    for (const base of [BRIDGE_PRIMARY, BRIDGE_FALLBACK]) {
      if (url === base || url.startsWith(base + "/")) {
        return targetBase + url.slice(base.length);
      }
    }
    return url;
  }

  function normalizeSteamItem(item, targetBase = activeBridgeBase) {
    if (!item || typeof item !== "object" || !item.steam) return item;
    const nextUrl = rewriteBridgeUrl(item.url, targetBase);
    const nextProj = rewriteBridgeUrl(item.projectURL, targetBase);
    const nextPkg = rewriteBridgeUrl(item.pkgURL, targetBase);
    const nextPrev = rewriteBridgeUrl(item.previewURL, targetBase);
    if (nextUrl === item.url && nextProj === item.projectURL && nextPkg === item.pkgURL && nextPrev === item.previewURL) {
      return item;
    }
    return { ...item, url: nextUrl, projectURL: nextProj, pkgURL: nextPkg, previewURL: nextPrev };
  }

  function normalizeSteamCatalog(list, targetBase = activeBridgeBase) {
    if (!Array.isArray(list)) return [];
    return list.map((it) => normalizeSteamItem(it, targetBase));
  }

  // Runtime state
  let initialized = false;
  let db = null;
  let dbReadyPromise = null;
  let importedCache = null;

  let activeBridgeBase = BRIDGE_PRIMARY;
  let steamConnected = false;
  let steamScanning = null;
  let lastSteamRev = "";
  let catalogPending = true;
  let steamWallpapers = [];

  let currentWallpaperURL = null;
  let currentPosterURL = null;
  let posterCaptureTimer = null;
  let hidePosterTimer = null;
  let engineInstance = null;
  let engineLoadToken = 0;
  let currentItem = null;
  let currentEngineItem = null;
  let latestEngineProperties = {};
  let interactiveFailed = false;
  let webwallglLoading = null;
  let softwareRendering;

  let previewActive = false;
  let prePreviewActiveId = null;

  // Offscreen persistent renderer mirror state
  let offscreenPort = null;
  let offscreenAcked = false;
  let offscreenUnsupported = !(typeof chrome !== "undefined" && chrome.runtime?.id);
  let usingOffscreenMirror = false;
  let mirrorRevealed = false;
  let mirrorContext = null;
  let mirrorRafId = 0;
  let lastMirrorFit = "";
  let cachedStageMetrics = null;
  let lastMirrorTickAt = 0;
  let tickInFlightAt = 0;
  let lastFrameReceivedAt = 0;
  let mirrorAttachAt = 0;
  let mirrorLoadingBeatAt = 0;
  let stallRecoveries = 0;
  let lastStallAt = 0;
  let mirrorWatchdogTimer = 0;
  let loadingPillTimer = 0;
  let toneSampleCanvas = null;
  let toneSampleTimer = 0;
  let lastSampledLuminance = 0.25;
  let lastEffectiveTone = "dark";
  let lastStatsReqAt = 0;
  let offscreenStatsText = "FPS -- · 图层 -- · 显存 --";
  let pendingOffscreenAttach = null;
  let offscreenFallbackTimer = null;
  const pointerState = { u: 0.5, v: 0.5, buttons: 0 };
  let lastSentStage = { w: 0, h: 0, dpr: 0 };
  let audioMediaStatus = { audio: false, media: false };
  let timeline = null;

  function setLoadingPill(visible, label = "") {
    clearTimeout(loadingPillTimer);
    const pill = $("#wallpaperLoadingPill");
    if (!pill) return;
    if (!visible) {
      pill.classList.remove("is-visible");
      loadingPillTimer = setTimeout(() => { pill.hidden = true; }, 220);
      return;
    }
    loadingPillTimer = setTimeout(() => {
      if (!pill) return;
      pill.textContent = label || "正在加载动态壁纸…";
      pill.hidden = false;
      requestAnimationFrame(() => pill.classList.add("is-visible"));
    }, 420);
  }

  function setActiveBridgeBase(base) {
    const clean = String(base || BRIDGE_PRIMARY).replace(/\/+$/, "");
    activeBridgeBase = clean === BRIDGE_FALLBACK ? BRIDGE_FALLBACK : BRIDGE_PRIMARY;
    if (steamWallpapers.length) {
      steamWallpapers = normalizeSteamCatalog(steamWallpapers, activeBridgeBase);
    }
    window.PickFast?.setBase?.(activeBridgeBase);
    window.PickInteractive?.setBase?.(activeBridgeBase);
    window.WallpaperMeta?.setBase?.(activeBridgeBase);
  }

  function restoreCatalog() {
    if (!catalogPending) return;
    catalogPending = false;
    const saved = readJSON(STORAGE_KEYS.STEAM_CATALOG, []);
    if (!Array.isArray(saved) || !saved.length || saved.some((i) => !isLocalBridgeUrl(i?.projectURL || i?.url || ""))) return;
    steamWallpapers = normalizeSteamCatalog(saved, activeBridgeBase);
    try { lastSteamRev = localStorage.getItem(STORAGE_KEYS.STEAM_REV) || ""; } catch { /* 忽略 */ }
  }

  function saveSteamCatalog(items) {
    try {
      localStorage.removeItem(STORAGE_KEYS.STEAM_REV);
      localStorage.setItem(STORAGE_KEYS.STEAM_CATALOG, JSON.stringify(items));
      return true;
    } catch { return false; }
  }

  function cssFitSize(fit) {
    return fit === "fill" ? "100% 100%" : (fit || "cover");
  }

  // IndexedDB for imported wallpapers
  function openDB() {
    if (dbReadyPromise) return dbReadyPromise;
    dbReadyPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") { reject(new Error("IndexedDB unavailable")); return; }
      const request = indexedDB.open("prism-wallpapers", 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains("wallpapers")) {
          request.result.createObjectStore("wallpapers", { keyPath: "id" });
        }
      };
      request.onsuccess = () => {
        db = request.result;
        db.onversionchange = () => { db.close(); db = null; dbReadyPromise = null; };
        resolve(db);
      };
      request.onerror = () => { dbReadyPromise = null; reject(request.error); };
    });
    return dbReadyPromise;
  }

  async function dbRequest(mode, action) {
    const database = db || await openDB();
    return new Promise((resolve, reject) => {
      const tx = database.transaction("wallpapers", mode);
      const req = action(tx.objectStore("wallpapers"));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function getImportedWallpapers() {
    if (importedCache) return importedCache;
    try {
      const rows = await dbRequest("readonly", (store) => store.getAll());
      importedCache = Array.isArray(rows) ? rows : [];
      return importedCache;
    } catch { return []; }
  }

  async function getImportedWallpaper(id) {
    if (importedCache) {
      const hit = importedCache.find((entry) => entry.id === id);
      if (hit) return hit;
    }
    try {
      return await dbRequest("readonly", (store) => store.get(id));
    } catch { return null; }
  }

  async function putWallpaper(item) {
    importedCache = null;
    return dbRequest("readwrite", (store) => store.put(item));
  }

  async function deleteWallpaper(id) {
    importedCache = null;
    return dbRequest("readwrite", (store) => store.delete(id));
  }

  function makeObjectURL(item) {
    return item.blob ? URL.createObjectURL(item.blob) : item.url;
  }

  async function getLibrary() {
    restoreCatalog();
    const imported = await getImportedWallpapers();
    return [...BUILTINS, ...steamWallpapers, ...imported];
  }

  function isFavorite(id) {
    const favs = getSettings().favorites;
    return Array.isArray(favs) && favs.includes(id);
  }

  function toggleFavorite(id) {
    const s = getSettings();
    const list = Array.isArray(s.favorites) ? s.favorites : [];
    const nextFav = !list.includes(id);
    s.favorites = nextFav ? [...list, id] : list.filter((x) => x !== id);
    saveSettings();
    emit("favorites-changed", { id, favorite: nextFav });
    return nextFav;
  }

  function getTuning(id = getSettings().activeWallpaper) {
    const s = getSettings();
    const defaults = cfg.DEFAULT_SETTINGS || {};
    const base = {};
    for (const key of TUNING_KEYS) base[key] = s[key] ?? defaults[key];
    return { ...base, ...((s.wallpaperOverrides && s.wallpaperOverrides[id]) || {}) };
  }

  function qualityOptions(value) {
    if (value === "auto") {
      if (softwareRendering === undefined) {
        let cached = null;
        try { cached = sessionStorage.getItem("prism-sw-render") ?? localStorage.getItem("prism-sw-render"); } catch { cached = null; }
        if (cached === "1" || cached === "0") {
          softwareRendering = cached === "1";
        } else {
          try {
            const gl = document.createElement("canvas").getContext("webgl2");
            const ext = gl?.getExtension("WEBGL_debug_renderer_info");
            const renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER);
            softwareRendering = /swiftshader|llvmpipe|software|basic render/i.test(renderer || "");
            gl?.getExtension("WEBGL_lose_context")?.loseContext();
            try {
              localStorage.setItem("prism-sw-render", softwareRendering ? "1" : "0");
              sessionStorage.setItem("prism-sw-render", softwareRendering ? "1" : "0");
            } catch { /* 忽略 */ }
          } catch { softwareRendering = false; }
        }
      }
      return { quality: { postProcessing: softwareRendering ? "off" : "high", particles: "high" } };
    }
    return { quality: { postProcessing: value, particles: value === "off" ? "off" : "high" } };
  }

  function interactiveTune(tune = getTuning()) {
    const qualityConfig = currentItem?.type === "scene" ? qualityOptions(tune.quality).quality : null;
    return {
      ...tune,
      qualityConfig,
      fps: softwareRendering && tune.quality === "auto" && currentItem?.type === "scene"
        ? Math.min(Number(tune.fps) || 60, 15)
        : Number(tune.fps) || 60,
      spectrum: tune.spectrum ?? !!currentItem?.supportsAudio,
      mediaInfo: !!tune.mediaInfo
    };
  }

  function needsFrame(item, tune) {
    return item.type === "web" || item.isolated || (item.type === "scene" && (tune.spectrum || tune.mediaInfo));
  }

  function applyEffectiveTone(rawLuminance, id = currentItem?.id || getSettings().activeWallpaper) {
    if (!Number.isFinite(rawLuminance)) return;
    lastSampledLuminance = Math.max(0, Math.min(1, rawLuminance));
    const tune = getTuning(id);
    const brightnessFactor = Math.max(0.2, Math.min(1.8, (Number(tune.brightness) || 100) / 100));
    const overlayFactor = 1 - Math.max(0, Math.min(0.85, (Number(tune.overlay) || 0) / 100));
    const effective = lastSampledLuminance * brightnessFactor * overlayFactor;
    // Calibrated threshold with hysteresis (0.47 enter light / 0.42 leave light) so bright pastel wallpapers use dark ink without flicker
    let tone = lastEffectiveTone;
    if (effective >= 0.46) tone = "light";
    else if (effective <= 0.41) tone = "dark";
    lastEffectiveTone = tone;
    getStore()?.setWallpaperTone?.(tone);
  }

  function sampleSourceLuminance(sourceEl, id) {
    if (!sourceEl || typeof document === "undefined") return;
    const w = Number(sourceEl.videoWidth || sourceEl.naturalWidth || sourceEl.width || 0);
    const h = Number(sourceEl.videoHeight || sourceEl.naturalHeight || sourceEl.height || 0);
    if (!(w > 4 && h > 4)) return;
    try {
      if (!toneSampleCanvas) {
        toneSampleCanvas = document.createElement("canvas");
        toneSampleCanvas.width = 24;
        toneSampleCanvas.height = 14;
      }
      const ctx = toneSampleCanvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(sourceEl, 0, 0, 24, 14);
      const data = ctx.getImageData(0, 0, 24, 14).data;
      let total = 0;
      let weightSum = 0;
      for (let y = 0; y < 14; y++) {
        for (let x = 0; x < 24; x++) {
          // Emphasize left 30% & right 30% columns where glass UI widgets live
          const weight = (x < 7 || x >= 17) ? 2.5 : 0.5;
          const idx = (y * 24 + x) * 4;
          const lum = (0.2126 * data[idx] + 0.7152 * data[idx + 1] + 0.0722 * data[idx + 2]) / 255;
          total += lum * weight;
          weightSum += weight;
        }
      }
      if (weightSum > 0) applyEffectiveTone(total / weightSum, id);
    } catch { /* 跨域画布安全降级 */ }
  }

  function sampleUrlLuminance(url, id) {
    if (!url || typeof Image === "undefined") return;
    const img = new Image();
    if (isLocalBridgeUrl(url) || url.startsWith("blob:") || url.startsWith("data:")) {
      img.crossOrigin = "anonymous";
    }
    img.onload = () => {
      if (currentItem?.id === id) sampleSourceLuminance(img, id);
    };
    img.src = url;
  }

  function sampleBuiltinLuminance(item) {
    // Built-in gradients are calibrated dark atmospheric scenes
    const map = { forest: 0.32, aurora: 0.20, sunset: 0.42, ocean: 0.22 };
    applyEffectiveTone(map[item?.id] ?? 0.28, item?.id);
  }

  function updateVisualSettings() {
    const id = currentItem?.id || getSettings().activeWallpaper;
    const tune = getTuning(id);
    const isNeutralFilter = Number(tune.brightness) === 100 && Number(tune.blur) === 0;
    const filter = isNeutralFilter ? "none" : `brightness(${tune.brightness}%) blur(${tune.blur}px)`;
    const image = $("#wallpaperImage");
    const mirror = $("#wallpaperMirror");
    const video = $("#wallpaperVideo");
    const engine = $("#wallpaperEngine");
    const shade = $("#wallpaperShade");

    if (image) {
      image.style.filter = filter;
      image.style.objectFit = tune.fit;
      if (!["builtin", "poster", "preview"].includes(image.dataset.mode)) {
        image.style.backgroundSize = cssFitSize(tune.fit);
        image.style.backgroundPosition = "center";
      } else if (["poster", "preview"].includes(image.dataset.mode)) {
        image.style.backgroundSize = "cover";
        image.style.backgroundPosition = "center";
      }
    }
    if (mirror) {
      mirror.style.filter = filter;
      lastMirrorFit = tune.fit || "cover";
      if (usingOffscreenMirror) {
        const nextFit = currentItem?.type === "video" ? lastMirrorFit : "fill";
        if (mirror.style.objectFit !== nextFit) mirror.style.objectFit = nextFit;
      }
    }
    if (video) {
      video.style.filter = filter;
      video.style.objectFit = tune.fit;
      video.muted = !tune.sound;
      video.playbackRate = Number(tune.speed) || 1;
    }
    if (engine) engine.style.filter = filter;
    if (shade) shade.style.opacity = String((Number(tune.overlay) || 0) / 100);
    applyEffectiveTone(lastSampledLuminance, id);

    if (engineInstance?.interactive) {
      engineInstance.tune(interactiveTune(tune));
    } else if (engineInstance) {
      engineInstance.setFit?.(tune.fit === "fill" ? "stretch" : tune.fit);
      engineInstance.setVolume?.(tune.sound ? 1 : 0);
    }
  }

  async function updateTuning(key, value) {
    const id = currentItem?.id || getSettings().activeWallpaper;
    const s = getSettings();
    if (!s.wallpaperOverrides || typeof s.wallpaperOverrides !== "object") s.wallpaperOverrides = {};
    s.wallpaperOverrides[id] = { ...(s.wallpaperOverrides[id] || {}), [key]: value };
    saveSettings();
    updateVisualSettings();

    if (key === "fps" && engineInstance && !usingOffscreenMirror) engineInstance.setFps?.(Number(value));
    if (key === "quality" && engineInstance && !usingOffscreenMirror) engineInstance.setQuality?.(qualityOptions(value).quality);
    if (key === "renderDpr" && engineInstance && !usingOffscreenMirror) {
      try { await engineInstance.setRenderDpr?.(Number(value)); } catch { /* 忽略 */ }
    }
    if (key === "sound" && value && $("#wallpaperVideo")?.style.display !== "none") {
      try { await $("#wallpaperVideo").play(); } catch { toast("请点击页面后播放有声壁纸"); }
    }

    if (usingOffscreenMirror && offscreenPort && ["fit", "speed", "sound", "fps", "quality", "renderDpr"].includes(key)) {
      try { offscreenPort.postMessage({ type: "tune", id, tune: getTuning(id) }); } catch { /* 忽略 */ }
    }

    if ((key === "spectrum" || key === "mediaInfo") && currentItem?.type === "scene") {
      const wantFrame = Boolean(needsFrame(currentItem, getTuning(id)));
      const hasFrame = Boolean(engineInstance?.interactive);
      if (wantFrame !== hasFrame) {
        await applyWallpaper(currentItem.id);
      }
    }

    if (key === "fit" && currentEngineItem && engineInstance && !engineInstance.interactive && currentEngineItem.type === "scene") {
      scheduleScenePosterRefresh(currentEngineItem, engineInstance, engineLoadToken, { immediate: false, delayMs: 360 });
    }

    emit("tuning-changed", { id, key, value, tune: getTuning(id) });
  }

  async function resetCurrentTuning() {
    const id = currentItem?.id || getSettings().activeWallpaper;
    const s = getSettings();
    if (s.wallpaperOverrides) delete s.wallpaperOverrides[id];
    try { localStorage.removeItem(STORAGE_KEYS.ACTIVE_POSTER); } catch { /* 忽略 */ }
    if (typeof caches !== "undefined") {
      caches.open(POSTER_CACHE_NAME).then((cache) => cache.delete(posterCacheKey(id))).catch(() => {});
    }
    saveSettings();
    await applyWallpaper(id);
  }

  // Native Messaging & Dual-Port Bridge Communication
  function requestBridgeWake() {
    if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return Promise.resolve({ ok: false });
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: "wake-bridge" }, (resp) => {
          if (chrome.runtime.lastError) resolve({ ok: false });
          else resolve(resp || { ok: false });
        });
      } catch { resolve({ ok: false }); }
    });
  }

  function nativeSend(action, input = {}) {
    return new Promise((resolve, reject) => {
      if (typeof chrome === "undefined" || !chrome.runtime?.sendNativeMessage) {
        reject(Error("当前环境未启用本机助手"));
        return;
      }
      const timeoutMs = String(action).startsWith("we-") ? 32000 : 19000;
      const timer = setTimeout(() => reject(Error("本地服务响应超时")), timeoutMs);
      try {
        chrome.runtime.sendNativeMessage(NATIVE_HOST, { ...input, action }, (result) => {
          clearTimeout(timer);
          const err = chrome.runtime.lastError;
          if (err || !result) reject(Error("未连接到 Pick 本机助手，请运行 bridge/注册本机助手.bat 并重载扩展"));
          else if (!result.ok) reject(Error(result.error || "请求未完成"));
          else resolve(result);
        });
      } catch {
        clearTimeout(timer);
        reject(Error("未连接到本地服务"));
      }
    });
  }

  async function bridgeFetch(pathname, opts = {}) {
    const normalizedPath = pathname.startsWith("/") ? pathname : "/" + pathname;
    const allowFallback = READONLY_FALLBACK_PREFIXES.some((p) => normalizedPath.startsWith(p));
    const timeoutMs = Number(opts.timeout) || 8000;
    const buildInit = () => {
      const { timeout, ...rest } = opts;
      return {
        cache: "no-store",
        signal: rest.signal || (typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined),
        ...rest
      };
    };

    // Prefer active bridge (usually 43198)
    try {
      const res = await fetch(activeBridgeBase + normalizedPath, buildInit());
      if (res.status < 500 || !allowFallback) return res;
    } catch (firstErr) {
      if (opts.signal?.aborted) throw firstErr;
      // Try waking Prism primary bridge once
      if (activeBridgeBase === BRIDGE_PRIMARY && !opts.skipWake) {
        const woke = await Promise.race([requestBridgeWake(), new Promise((r) => setTimeout(() => r({ ok: false }), 3500))]);
        if (woke?.ok) {
          try {
            const retryRes = await fetch(BRIDGE_PRIMARY + normalizedPath, buildInit());
            if (retryRes.ok || !allowFallback) return retryRes;
          } catch { /* fall through */ }
        }
      }
      if (!allowFallback) throw firstErr;
    }

    // Read-only fallback to secondary port if permitted
    const otherBase = activeBridgeBase === BRIDGE_PRIMARY ? BRIDGE_FALLBACK : BRIDGE_PRIMARY;
    const fallbackRes = await fetch(otherBase + normalizedPath, buildInit());
    if (fallbackRes.ok && otherBase === BRIDGE_FALLBACK) {
      setActiveBridgeBase(BRIDGE_FALLBACK);
    }
    return fallbackRes;
  }

  async function fetchWallpapersWithAutoWake(force, signal, rev = "") {
    const query = force ? "/api/wallpapers?refresh=1" : "/api/wallpapers";
    const headers = rev ? { "If-None-Match": `W/"${rev}"` } : {};

    // 1. Try primary 43198 first (with native wake if needed)
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(BRIDGE_PRIMARY + query, { signal, headers, cache: "no-store" });
        if (res.ok || res.status === 304) {
          setActiveBridgeBase(BRIDGE_PRIMARY);
          return res;
        }
      } catch (err) {
        if (signal.aborted) throw err;
      }
      if (attempt === 0) {
        const woke = await Promise.race([requestBridgeWake(), new Promise((r) => setTimeout(() => r({ ok: false }), 3800))]);
        if (!woke?.ok) break;
      }
      await new Promise((r) => setTimeout(r, 220 * (attempt + 1)));
    }

    // 2. Fallback read-only to 43197 if primary 43198 isn't running
    const fallbackRes = await fetch(BRIDGE_FALLBACK + query, { signal, headers, cache: "no-store" });
    if (fallbackRes.ok || fallbackRes.status === 304) {
      setActiveBridgeBase(BRIDGE_FALLBACK);
      return fallbackRes;
    }
    throw new Error(`HTTP ${fallbackRes.status}`);
  }

  async function connectSteam({ silent = false, force = false } = {}) {
    restoreCatalog();
    if (steamScanning) return steamScanning;
    steamScanning = (async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        const rev = !force && steamWallpapers.length && /^(?:p\d+-)?v4-\d+-[a-f0-9]{12}$/.test(lastSteamRev) ? lastSteamRev : "";
        const response = await fetchWallpapersWithAutoWake(force, controller.signal, rev);
        const hit = !!rev && response.status === 304;
        if (!response.ok && !hit) throw new Error(`HTTP ${response.status}`);
        const data = hit
          ? { ok: true, count: steamWallpapers.length, wallpapers: normalizeSteamCatalog(steamWallpapers, activeBridgeBase), catalogRev: rev }
          : await response.json();
        if (!data.ok || !Array.isArray(data.wallpapers)) throw new Error("桥接服务响应无效");

        const previousCount = steamWallpapers.length;
        const revChanged = !data.catalogRev || data.catalogRev !== lastSteamRev;
        steamWallpapers = normalizeSteamCatalog(data.wallpapers, activeBridgeBase);

        if (revChanged || !previousCount) {
          if (force) window.PickFast?.prune?.(steamWallpapers);
          const stored = saveSteamCatalog(steamWallpapers);
          if (stored && data.catalogRev) {
            lastSteamRev = data.catalogRev;
            try { localStorage.setItem(STORAGE_KEYS.STEAM_REV, lastSteamRev); } catch { /* 忽略 */ }
          } else {
            lastSteamRev = "";
          }
        }

        const wasDisconnected = !steamConnected;
        steamConnected = true;

        if (interactiveFailed && wasDisconnected && steamWallpapers.some((x) => x.id === getSettings().activeWallpaper)) {
          applyWallpaper(getSettings().activeWallpaper, { initialAttach: true });
        }
        if (!silent) toast(`已连接本地桥接 · 读取 ${data.count} 个 Steam 壁纸`);
        emit("steam-status", { connected: true, base: activeBridgeBase, isPrimary: activeBridgeBase === BRIDGE_PRIMARY, count: data.count });
        if (revChanged || !silent) emit("library-changed", { count: data.count });
        return true;
      } catch {
        steamConnected = false;
        if (!silent) toast("本地桥接未连接，请运行 bridge/启动本地桥接.bat 或注册本机助手");
        emit("steam-status", { connected: false, base: activeBridgeBase, isPrimary: false, count: steamWallpapers.length });
        return false;
      } finally {
        clearTimeout(timeout);
        steamScanning = null;
      }
    })();
    return steamScanning;
  }

  async function checkSteamUpdates() {
    if (!steamConnected || !steamWallpapers.length) {
      return connectSteam({ silent: true, force: false });
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    try {
      const resp = await fetch(`${activeBridgeBase}/api/status`, { signal: controller.signal, cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const status = await resp.json();
      if (!status.ok) throw new Error("invalid");
      if (!status.catalogRev || status.catalogRev !== lastSteamRev || status.count !== steamWallpapers.length) {
        return connectSteam({ silent: true, force: false });
      }
      return true;
    } catch {
      return connectSteam({ silent: true, force: false });
    } finally {
      clearTimeout(timeout);
    }
  }

  // Local WebWallGL lazy loader
  function ensureLocalWebWallGL() {
    if (window.WebWallGL) return Promise.resolve(true);
    if (webwallglLoading) return webwallglLoading;
    webwallglLoading = new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = "vendor/webwallgl.global.min.js";
      script.onload = () => resolve(Boolean(window.WebWallGL));
      script.onerror = () => { webwallglLoading = null; resolve(false); };
      document.head.append(script);
    });
    return webwallglLoading;
  }

  // Offscreen Mirror Management (cached stage metrics avoid 1000Hz mousemove layout reads)
  function computeStageMetrics() {
    const width = Math.max(320, (window.innerWidth || 1920) + 56);
    const height = Math.max(240, (window.innerHeight || 1080) + 56);
    const dpr = Math.max(0.5, Math.min(2, window.devicePixelRatio || 1));
    cachedStageMetrics = { width, height, dpr };
    return cachedStageMetrics;
  }

  function stageMetrics() {
    return cachedStageMetrics || computeStageMetrics();
  }

  function effectiveSceneRenderDpr(renderDpr) {
    const explicit = Number(renderDpr);
    if (explicit > 0) return explicit;
    // Cap automatic HiDPI Scene DPR at 1.5x to cut 4K GPU fill-rate by up to 44%-75%
    return Math.min(1.5, window.devicePixelRatio || 1);
  }

  function slimItemForOffscreen(item) {
    if (!item) return null;
    const { blob, thumbBlob, ...rest } = item;
    return rest;
  }

  function drawToMirrorCanvas(source, width, height, kind) {
    if (!(width > 0 && height > 0)) return;
    const mirror = $("#wallpaperMirror");
    if (!mirror) return;
    // Do NOT use desynchronized: true — avoids Windows Edge D3D11 white flashes/stalls under backdrop-filter UI
    if (!mirrorContext) mirrorContext = mirror.getContext("2d", { alpha: false });
    if (!mirrorContext) return;
    if (mirror.width !== width || mirror.height !== height) {
      mirror.width = width;
      mirror.height = height;
    }
    const desiredFit = kind === "video" ? (lastMirrorFit || getTuning(currentItem?.id).fit) : "fill";
    if (mirror.style.objectFit !== desiredFit) {
      mirror.style.objectFit = desiredFit;
    }
    mirrorContext.drawImage(source, 0, 0, width, height);
    lastFrameReceivedAt = performance.now();
    if (!mirrorRevealed) {
      mirrorRevealed = true;
      stallRecoveries = 0;
      clearTimeout(offscreenFallbackTimer);
      setLoadingPill(false);
      mirror.style.display = "block";
      mirror.style.opacity = "1";
      const img = $("#wallpaperImage");
      if (img) img.style.visibility = "hidden";
      const capturedId = currentItem?.id;
      sampleSourceLuminance(mirror, capturedId);
      clearTimeout(toneSampleTimer);
      toneSampleTimer = setTimeout(() => {
        if (currentItem?.id === capturedId && mirrorRevealed) sampleSourceLuminance(mirror, capturedId);
      }, 1200);
    }
  }

  function stopMirrorLoop() {
    tickInFlightAt = 0;
    if (mirrorRafId) {
      cancelAnimationFrame(mirrorRafId);
      mirrorRafId = 0;
    }
    if (mirrorWatchdogTimer) {
      clearInterval(mirrorWatchdogTimer);
      mirrorWatchdogTimer = 0;
    }
  }

  function recoverStalledMirror() {
    if (!usingOffscreenMirror || document.hidden || !currentItem) return;
    const now = performance.now();
    const targetItem = currentItem;
    if (now - lastStallAt > 25000) stallRecoveries = 0;
    lastStallAt = now;
    stallRecoveries++;
    stopMirrorLoop();
    if (stallRecoveries >= 2 || !mirrorRevealed) {
      // Fall back cleanly to local player so wallpaper never stays frozen or stuck on blurry preview
      applyWallpaper(targetItem, { forceLocal: true, preview: previewActive });
      return;
    }
    offscreenAcked = false;
    try { offscreenPort?.close(); } catch { /* 忽略 */ }
    offscreenPort = null;
    initOffscreenBridge();
    applyWallpaper(targetItem, { initialAttach: true, preview: previewActive });
  }

  function startMirrorLoop() {
    if (mirrorRafId || !usingOffscreenMirror || document.hidden || !offscreenPort) return;
    if (!mirrorAttachAt) mirrorAttachAt = performance.now();
    if (!mirrorWatchdogTimer) {
      mirrorWatchdogTimer = setInterval(() => {
        if (!usingOffscreenMirror || document.hidden || !currentItem) return;
        const now = performance.now();
        const isLargeScene = currentItem.type === "scene" && (Number(currentItem.size) || 0) > 45 * 1024 * 1024;
        const firstFrameBudget = currentItem.type === "video" ? 6500 : (isLargeScene ? 22000 : 14000);
        const recentLoadingBeat = mirrorLoadingBeatAt > 0 && now - mirrorLoadingBeatAt < 10000;
        if (!mirrorRevealed && mirrorAttachAt > 0 && now - mirrorAttachAt > firstFrameBudget && !recentLoadingBeat) {
          recoverStalledMirror();
        } else if (mirrorRevealed && lastFrameReceivedAt > 0 && now - lastFrameReceivedAt > 4000) {
          recoverStalledMirror();
        }
      }, 1500);
    }
    const step = (now) => {
      mirrorRafId = 0;
      if (!usingOffscreenMirror || document.hidden || !offscreenPort) return;
      const targetFps = currentItem?.type === "scene" ? Math.max(15, Number(getTuning(currentItem.id).fps) || 60) : 60;
      const minInterval = 1000 / targetFps - 1.5;
      const backpressureLimit = currentItem?.type === "video" ? 20 : 60;
      const backpressured = tickInFlightAt > 0 && now - tickInFlightAt < backpressureLimit;
      if (!backpressured && now - lastMirrorTickAt >= minInterval) {
        lastMirrorTickAt = now;
        tickInFlightAt = now;
        const metrics = stageMetrics();
        const sizeChanged = metrics.width !== lastSentStage.w || metrics.height !== lastSentStage.h || Math.abs(metrics.dpr - lastSentStage.dpr) > 0.01;
        if (sizeChanged) lastSentStage = { w: metrics.width, h: metrics.height, dpr: metrics.dpr };
        const wantStats = now - lastStatsReqAt > 950;
        if (wantStats) lastStatsReqAt = now;
        try {
          offscreenPort.postMessage({
            type: "tick",
            u: pointerState.u,
            v: pointerState.v,
            buttons: pointerState.buttons,
            ...(sizeChanged ? metrics : {}),
            wantStats
          });
        } catch {
          recoverStalledMirror();
          return;
        }
      }
      mirrorRafId = requestAnimationFrame(step);
    };
    mirrorRafId = requestAnimationFrame(step);
  }

  function bindOffscreenPort(port) {
    if (offscreenPort && offscreenPort !== port) {
      try { offscreenPort.close(); } catch { /* 忽略 */ }
    }
    offscreenPort = port;
    port.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;
      offscreenAcked = true;

      if (msg.type === "time" && usingOffscreenMirror && msg.id === currentItem?.id) {
        timeline?.update(msg.time, msg.duration);
        return;
      }
      if (msg.type === "noop") {
        tickInFlightAt = 0;
        return;
      }
      if (msg.type === "frame" && msg.frame) {
        tickInFlightAt = 0;
        try {
          if (usingOffscreenMirror && msg.id === currentItem?.id && !document.hidden) {
            const fw = msg.frame.displayWidth || msg.frame.codedWidth;
            const fh = msg.frame.displayHeight || msg.frame.codedHeight;
            drawToMirrorCanvas(msg.frame, fw, fh, msg.kind);
          }
        } finally {
          try { msg.frame.close(); } catch { /* 必须关闭释放显存 */ }
        }
        return;
      }
      if (msg.type === "bitmap" && msg.bitmap) {
        tickInFlightAt = 0;
        try {
          if (usingOffscreenMirror && msg.id === currentItem?.id && !document.hidden) {
            drawToMirrorCanvas(msg.bitmap, msg.bitmap.width, msg.bitmap.height, msg.kind);
          }
        } finally {
          try { msg.bitmap.close(); } catch { /* 忽略 */ }
        }
        return;
      }
      if (msg.type === "hello") {
        if (pendingOffscreenAttach) {
          const payload = pendingOffscreenAttach;
          pendingOffscreenAttach = null;
          try { port.postMessage(payload); } catch { /* 忽略 */ }
          if (!document.hidden && usingOffscreenMirror) startMirrorLoop();
        }
        return;
      }
      if (msg.type === "loading" && msg.id === currentItem?.id && usingOffscreenMirror) {
        mirrorLoadingBeatAt = performance.now();
        return;
      }
      if (msg.type === "ready" && msg.id === currentItem?.id && currentItem) {
        clearTimeout(offscreenFallbackTimer);
        setLoadingPill(false);
        document.documentElement.dataset.wallpaperReady = msg.kind;
        if (msg.kind === "scene") {
          currentEngineItem = currentItem;
          latestEngineProperties = msg.properties || {};
          emit("properties-ready", { item: currentItem, properties: latestEngineProperties });
        }
        emit("ready", { id: currentItem.id, kind: msg.kind });
        if (!document.hidden && usingOffscreenMirror) startMirrorLoop();
        return;
      }
      if (msg.type === "stats" && typeof msg.statsText === "string") {
        offscreenStatsText = msg.statsText;
        return;
      }
      if (msg.type === "sync-active" && msg.id && !previewActive && msg.id !== getSettings().activeWallpaper) {
        getSettings().activeWallpaper = msg.id;
        applyWallpaper(msg.id, { initialAttach: true });
        return;
      }
      if (msg.type === "mount-error" && msg.id === currentItem?.id && currentItem && usingOffscreenMirror) {
        setLoadingPill(false);
        if (currentItem.type === "video" || String(msg.message || "").includes("上下文丢失")) {
          applyWallpaper(msg.id, { forceLocal: true, preview: previewActive });
          return;
        }
        clearTimeout(offscreenFallbackTimer);
        stopMirrorLoop();
        const mirror = $("#wallpaperMirror");
        const img = $("#wallpaperImage");
        if (mirror) mirror.style.display = "none";
        if (img) { img.style.display = "block"; img.style.visibility = "visible"; }
        toast(`「${currentItem.name}」暂时无法完整渲染，已显示预览图`);
      }
    };
    port.start();
  }

  function initOffscreenBridge() {
    if (offscreenUnsupported) return;
    try {
      const metrics = stageMetrics();
      localStorage.setItem(STORAGE_KEYS.VIEWPORT, JSON.stringify({ w: metrics.width, h: metrics.height, dpr: metrics.dpr }));
    } catch { /* 忽略 */ }
    try { chrome.runtime.sendMessage({ type: "ensure-offscreen" }).catch(() => {}); } catch { /* 忽略 */ }

    let usedSharedWorker = false;
    if (typeof SharedWorker === "function") {
      try {
        const channel = new MessageChannel();
        bindOffscreenPort(channel.port1);
        const hub = new SharedWorker("hub-worker.js");
        hub.port.start();
        hub.port.postMessage({ role: "client" }, [channel.port2]);
        usedSharedWorker = true;
      } catch { usedSharedWorker = false; }
    }

    setTimeout(() => {
      if (offscreenAcked || offscreenUnsupported) return;
      try {
        chrome.runtime.sendMessage({ type: "ensure-offscreen" }, () => {
          if (offscreenAcked || !navigator.serviceWorker) return;
          navigator.serviceWorker.ready.then((reg) => {
            if (offscreenAcked || !reg.active) return;
            const backupChannel = new MessageChannel();
            const savedMsg = pendingOffscreenAttach;
            bindOffscreenPort(backupChannel.port1);
            if (savedMsg) pendingOffscreenAttach = savedMsg;
            reg.active.postMessage({ type: "bridge-port" }, [backupChannel.port2]);
          }).catch(() => {});
        });
      } catch {
        if (!usedSharedWorker) offscreenUnsupported = true;
      }
    }, 240);
  }

  // Poster & Scene Package Caching
  function buildPosterSig(id, tune, kind = "canvas") {
    if (kind === "video" || kind === "static") return `${kind}|${id}`;
    const aspect = Math.round(((window.innerWidth || 1920) / Math.max(1, window.innerHeight || 1080)) * 10);
    const props = tune.properties && typeof tune.properties === "object"
      ? JSON.stringify(Object.keys(tune.properties).sort().map((key) => [key, tune.properties[key]]))
      : "";
    return `canvas|${tune.fit}|${aspect}|${props}`;
  }

  function posterCacheKey(id) {
    return `https://prism-cache.local/poster/${encodeURIComponent(id)}`;
  }

  function saveActivePosterLocal(record) {
    if (!record || record.id !== getSettings().activeWallpaper || !record.dataUrl) return;
    try { localStorage.setItem(STORAGE_KEYS.ACTIVE_POSTER, JSON.stringify({ v: 2, ...record })); } catch { /* 忽略 */ }
  }

  async function storePosterInCache(record, blob) {
    if (typeof caches === "undefined" || !blob) return;
    try {
      const cache = await caches.open(POSTER_CACHE_NAME);
      await cache.put(posterCacheKey(record.id), new Response(blob, {
        headers: {
          "Content-Type": blob.type || "image/webp",
          "X-Pick-Sig": encodeURIComponent(record.sig || ""),
          "X-Pick-Kind": record.kind || "canvas",
          "X-Pick-Settled": record.settled ? "1" : "0"
        }
      }));
      await window.PickFast?.trim?.(cache, MAX_CACHED_POSTERS);
    } catch { /* 忽略 */ }
  }

  function setPosterBackground(image, url, kind, id, sig, settled, fit) {
    if (!image) return;
    const isFlexibleFit = kind === "video" || kind === "static";
    image.dataset.mode = isFlexibleFit ? "video-poster" : "poster";
    image.dataset.posterId = id;
    image.dataset.posterSig = sig || "";
    image.dataset.posterSettled = settled ? "1" : "0";
    image.style.backgroundColor = "#0d1520";
    image.style.backgroundImage = `url("${url}")`;
    image.style.backgroundPosition = "center";
    image.style.backgroundRepeat = "no-repeat";
    image.style.backgroundSize = isFlexibleFit ? cssFitSize(fit) : "cover";
  }

  async function applyCachedPosterToImage(item, tune) {
    const image = $("#wallpaperImage");
    if (!image) return { hit: false, sig: "", settled: false };
    if (image.dataset.posterId === item.id && ["poster", "video-poster"].includes(image.dataset.mode)) {
      image.style.backgroundSize = image.dataset.mode === "video-poster" ? cssFitSize(tune.fit) : "cover";
      return { hit: true, sig: image.dataset.posterSig || "", settled: image.dataset.posterSettled === "1" };
    }
    let activePoster = readJSON(STORAGE_KEYS.ACTIVE_POSTER, null);
    if (activePoster?.id !== item.id && window.PickFast) activePoster = window.PickFast.cover(item.id);
    if (activePoster && activePoster.v === 2 && activePoster.id === item.id && typeof activePoster.dataUrl === "string" && activePoster.dataUrl.startsWith("data:image/")) {
      setPosterBackground(image, activePoster.dataUrl, activePoster.kind || "canvas", item.id, activePoster.sig, activePoster.settled, tune.fit);
      return { hit: true, sig: activePoster.sig || "", settled: Boolean(activePoster.settled) };
    }
    if (typeof caches !== "undefined") {
      try {
        const cache = await caches.open(POSTER_CACHE_NAME);
        const match = await cache.match(posterCacheKey(item.id));
        if (match) {
          const blob = await match.blob();
          if (currentItem?.id !== item.id || mirrorRevealed) return { hit: false, sig: "", settled: false };
          if (currentPosterURL) URL.revokeObjectURL(currentPosterURL);
          currentPosterURL = URL.createObjectURL(blob);
          const kind = match.headers.get("X-Pick-Kind") || "canvas";
          const sig = decodeURIComponent(match.headers.get("X-Pick-Sig") || "");
          const settled = match.headers.get("X-Pick-Settled") === "1";
          setPosterBackground(image, currentPosterURL, kind, item.id, sig, settled, tune.fit);
          if (getSettings().activeWallpaper === item.id) {
            const reader = new FileReader();
            reader.onload = () => {
              if (typeof reader.result === "string" && getSettings().activeWallpaper === item.id) {
                saveActivePosterLocal({ id: item.id, sig, settled, kind, dataUrl: reader.result });
              }
            };
            reader.readAsDataURL(blob);
          }
          return { hit: true, sig, settled };
        }
      } catch { /* 忽略 */ }
    }
    return { hit: false, sig: "", settled: false };
  }

  function capturePosterFromElement(sourceEl, item, tune, { kind = "canvas", settled = false } = {}) {
    if (!sourceEl || !item || document.hidden || previewActive || getSettings().activeWallpaper !== item.id) return;
    const srcW = kind === "video" ? Number(sourceEl.videoWidth) : Number(sourceEl.naturalWidth || sourceEl.width);
    const srcH = kind === "video" ? Number(sourceEl.videoHeight) : Number(sourceEl.naturalHeight || sourceEl.height);
    if (!(srcW > 16 && srcH > 16)) return;
    try {
      const scale = Math.min(1, 1920 / Math.max(srcW, srcH));
      const outW = Math.max(1, Math.round(srcW * scale));
      const outH = Math.max(1, Math.round(srcH * scale));
      const canvas = document.createElement("canvas");
      canvas.width = outW;
      canvas.height = outH;
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) return;
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.drawImage(sourceEl, 0, 0, outW, outH);
      const sig = buildPosterSig(item.id, tune, kind);
      canvas.toBlob((blob) => {
        if (!blob) return;
        const baseRecord = { id: item.id, sig, settled, kind };
        storePosterInCache(baseRecord, blob);
        if (getSettings().activeWallpaper === item.id) {
          const bootScale = Math.min(1, 1280 / Math.max(outW, outH));
          const writeBootPoster = (targetBlob) => {
            if (!targetBlob || targetBlob.size >= 520000) return;
            const reader = new FileReader();
            reader.onload = () => {
              if (typeof reader.result !== "string" || getSettings().activeWallpaper !== item.id) return;
              saveActivePosterLocal({ ...baseRecord, dataUrl: reader.result });
            };
            reader.readAsDataURL(targetBlob);
          };
          if (bootScale < 0.96 || blob.size >= 450000) {
            const bootCanvas = document.createElement("canvas");
            bootCanvas.width = Math.max(1, Math.round(outW * bootScale));
            bootCanvas.height = Math.max(1, Math.round(outH * bootScale));
            const bootCtx = bootCanvas.getContext("2d", { alpha: false });
            if (bootCtx) {
              bootCtx.imageSmoothingEnabled = true;
              bootCtx.imageSmoothingQuality = "high";
              bootCtx.drawImage(canvas, 0, 0, bootCanvas.width, bootCanvas.height);
              bootCanvas.toBlob(writeBootPoster, "image/webp", 0.78);
            }
          } else {
            writeBootPoster(blob);
          }
        }
      }, "image/webp", 0.85);
    } catch { /* 忽略 */ }
  }

  function scheduleScenePosterRefresh(item, candidate, loadToken, { immediate = false, delayMs = 750 } = {}) {
    clearTimeout(posterCaptureTimer);
    const grab = (settled) => {
      if (loadToken !== engineLoadToken || engineInstance !== candidate || document.hidden) return;
      const canvas = $("#wallpaperEngine")?.querySelector("canvas");
      if (canvas) capturePosterFromElement(canvas, item, getTuning(item.id), { kind: "canvas", settled });
    };
    if (immediate) requestAnimationFrame(() => grab(false));
    posterCaptureTimer = setTimeout(() => requestAnimationFrame(() => grab(true)), delayMs);
  }

  function warmScenePkgCache(item) {
    if (!item || item.type !== "scene" || item.sceneMode !== "pkg" || !item.pkgURL || typeof caches === "undefined") return;
    if ((Number(item.size) || 0) > 250 * 1024 * 1024) return;
    const run = async () => {
      try {
        const cache = await caches.open(PKG_CACHE_NAME);
        if (await cache.match(item.pkgURL)) return;
        const response = await fetch(item.pkgURL);
        if (!response.ok) return;
        await cache.put(item.pkgURL, response);
        const keys = await cache.keys();
        const prefix = item.pkgURL.split("?")[0];
        for (const req of keys) {
          if (req.url.startsWith(prefix) && req.url !== item.pkgURL) await cache.delete(req);
        }
        await window.PickFast?.trim?.(cache, MAX_CACHED_PKGS);
      } catch { /* 忽略 */ }
    };
    if (typeof requestIdleCallback === "function") requestIdleCallback(() => { run(); }, { timeout: 2500 });
    else setTimeout(run, 600);
  }

  async function resolveSceneSource(item) {
    if (
      item.type === "scene" &&
      item.sceneMode === "pkg" &&
      item.pkgURL &&
      typeof window.WebWallGL?.bytesSource === "function" &&
      typeof caches !== "undefined"
    ) {
      try {
        const cache = await caches.open(PKG_CACHE_NAME);
        let response = await cache.match(item.pkgURL);
        if (!response) {
          const fetched = await fetch(item.pkgURL);
          if (!fetched.ok) throw new Error(`HTTP ${fetched.status}`);
          if ((Number(item.size) || 0) <= 250 * 1024 * 1024) {
            const clone = fetched.clone();
            cache.put(item.pkgURL, clone).then(async () => {
              const keys = await cache.keys();
              const prefix = item.pkgURL.split("?")[0];
              for (const req of keys) {
                if (req.url.startsWith(prefix) && req.url !== item.pkgURL) await cache.delete(req);
              }
              await window.PickFast?.trim?.(cache, MAX_CACHED_PKGS);
            }).catch(() => {});
          }
          response = fetched;
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        const projectMeta = item.projectMeta
          ? { ...item.projectMeta, general: { ...(item.projectMeta.general || {}), properties: item.properties || {} } }
          : { type: "scene", title: item.title || item.name, general: { properties: item.properties || {} } };
        const baseKey = (item.projectURL || item.pkgURL).replace(/\/+$/, "");
        return { source: window.WebWallGL.bytesSource(bytes, projectMeta, baseKey), fromPkgCache: true };
      } catch { /* 回退到 httpSource */ }
    }
    return { source: window.WebWallGL.httpSource(item.projectURL), fromPkgCache: false };
  }

  // Core Wallpaper Application & Preview
  async function resolveItemById(id) {
    restoreCatalog();
    let item = BUILTINS.find((e) => e.id === id) || steamWallpapers.find((e) => e.id === id);
    if (!item) item = await getImportedWallpaper(id);
    return item ? normalizeSteamItem(item, activeBridgeBase) : null;
  }

  async function applyWallpaper(idOrItem = getSettings().activeWallpaper, { initialAttach = false, forceLocal = false, preview = false, skipInteractive = false } = {}) {
    let item = typeof idOrItem === "object" && idOrItem ? normalizeSteamItem(idOrItem, activeBridgeBase) : await resolveItemById(idOrItem);
    if (!item) {
      if (!preview) {
        getSettings().activeWallpaper = "forest";
        saveSettings();
      }
      item = BUILTINS[0];
    }

    if (!preview) {
      previewActive = false;
      prePreviewActiveId = null;
      const shouldSave = getSettings().activeWallpaper !== item.id || !initialAttach;
      getSettings().activeWallpaper = item.id;
      if (shouldSave) saveSettings();
      window.PickFast?.idle?.(item);
    }

    currentItem = item;
    currentEngineItem = null;
    latestEngineProperties = {};
    pendingOffscreenAttach = null;
    interactiveFailed = false;
    audioMediaStatus = { audio: false, media: false };
    delete document.documentElement.dataset.wallpaperReady;
    document.body.classList.toggle("has-web", item.type === "web");
    $(".wallpaper")?.setAttribute("aria-hidden", String(item.type !== "web"));
    timeline?.reset(item.type === "video");

    const tune = getTuning(item.id);
    const loadToken = ++engineLoadToken;
    clearTimeout(posterCaptureTimer);
    clearTimeout(hidePosterTimer);
    clearTimeout(offscreenFallbackTimer);
    stopMirrorLoop();
    usingOffscreenMirror = false;
    mirrorRevealed = false;
    if (engineInstance) {
      try { engineInstance.destroy(); } catch { /* 已释放 */ }
      engineInstance = null;
    }

    const image = $("#wallpaperImage");
    const mirror = $("#wallpaperMirror");
    const video = $("#wallpaperVideo");
    const engine = $("#wallpaperEngine");
    if (mirror) { mirror.style.display = "none"; mirror.style.opacity = "0"; }
    if (engine) { engine.replaceChildren(); engine.style.display = "none"; engine.style.opacity = "0"; engine.dataset.activeType = ""; }
    if (video) {
      video.pause();
      video.removeAttribute("src");
      try { video.load(); } catch { /* 忽略 */ }
      video.style.display = "none";
      video.style.opacity = "0";
    }
    if (image) { image.style.display = "block"; image.style.visibility = "visible"; }
    if (currentWallpaperURL) { URL.revokeObjectURL(currentWallpaperURL); currentWallpaperURL = null; }

    emit("wallpaper-changed", { id: item.id, item, preview });

    // 1. Isolated interactive Web / Audio-reactive Scene in sandboxed iframe
    if (!skipInteractive && needsFrame(item, tune) && window.PickInteractive) {
      if (offscreenPort) { try { offscreenPort.postMessage({ type: "stop" }); } catch { /* 忽略 */ } }
      if (image && (image.dataset.posterId !== item.id || !["poster", "video-poster"].includes(image.dataset.mode))) {
        const quick = window.PickFast?.cover?.(item.id);
        if (quick) setPosterBackground(image, quick.dataUrl, quick.kind, item.id, "", false, tune.fit);
        else {
          image.dataset.mode = "preview";
          image.dataset.posterId = "";
          image.style.background = item.previewURL ? `url("${item.previewURL}") center / cover no-repeat` : "#0d1520";
        }
      }
      if (engine) { engine.style.display = "block"; engine.dataset.activeType = item.type; }
      setLoadingPill(true, `正在加载「${item.name || "互动壁纸"}」…`);
      const valid = () => loadToken === engineLoadToken;
      const launch = async (retry = false, freshItem = item) => {
        if (!valid() || !engine) return;
        const target = normalizeSteamItem(freshItem, activeBridgeBase);
        currentItem = target;
        engineInstance = window.PickInteractive.mount(target, engine, interactiveTune(tune), {
          base: activeBridgeBase,
          ready(values) {
            if (!valid()) return;
            setLoadingPill(false);
            currentEngineItem = target;
            latestEngineProperties = values || {};
            document.documentElement.dataset.wallpaperReady = target.type;
            engine.style.opacity = "1";
            if (image) image.style.visibility = "hidden";
            if (target.previewURL) sampleUrlLuminance(target.previewURL, target.id);
            emit("properties-ready", { item: target, properties: latestEngineProperties });
            emit("ready", { id: target.id, kind: target.type });
          },
          escape() {
            if (valid()) window.PrismWidgets?.toggleImmersive?.(false);
          },
          status(type, ok) {
            if (!valid()) return;
            if (type === "audio") audioMediaStatus.audio = Boolean(ok);
            if (type === "media") audioMediaStatus.media = Boolean(ok);
            emit("audio-media-status", { ...audioMediaStatus });
          },
          wake: requestBridgeWake,
          async error(reason) {
            if (!valid()) return;
            engineInstance?.destroy();
            engineInstance = null;
            if (!retry && await connectSteam({ silent: true, force: true }) && valid()) {
              const refreshed = await resolveItemById(target.id);
              if (refreshed && valid()) return launch(true, refreshed);
            }
            if (!valid()) return;
            // If this Scene was only isolated due to audio/media toggles, fall back seamlessly to standard renderer
            if (target.type === "scene" && !target.isolated) {
              setLoadingPill(false);
              return applyWallpaper(target, { forceLocal: true, preview, skipInteractive: true });
            }
            setLoadingPill(false);
            interactiveFailed = true;
            if (engine) engine.style.display = "none";
            document.body.classList.remove("has-web");
            const detail = typeof reason === "string" && reason.trim() && reason.length <= 42 ? `（${reason.trim()}）` : "";
            toast(`互动壁纸加载失败${detail}，已显示预览图`, 3200);
          }
        });
      };
      await launch(false, item);
      updateVisualSettings();
      return;
    }

    // 2. Persistent Offscreen GPU VideoFrame Mirror fast path (Scene & Video)
    if (["scene", "video"].includes(item.type) && !offscreenUnsupported && !forceLocal && !preview) {
      if (image && image.dataset.posterId !== item.id) {
        const quick = window.PickFast?.cover?.(item.id);
        if (quick) {
          setPosterBackground(image, quick.dataUrl, quick.kind, item.id, "", false, tune.fit);
        } else {
          image.dataset.mode = "preview";
          image.dataset.posterId = "";
          image.style.background = item.previewURL ? `url("${item.previewURL}") center / cover no-repeat` : "#0d1520";
        }
      }
      applyCachedPosterToImage(item, tune).catch(() => {});
      if (loadToken !== engineLoadToken) return;
      usingOffscreenMirror = true;
      lastMirrorFit = tune.fit || "cover";
      mirrorAttachAt = performance.now();
      mirrorLoadingBeatAt = performance.now();
      lastFrameReceivedAt = 0;
      setLoadingPill(true, `正在加载「${item.name || "动态壁纸"}」…`);
      // On cold new-tab open, boot.js already restored the cached tone; skip extra HTTP preview decode
      const bootMatched = initialAttach && window.__PICK_BOOT__?.id === item.id && window.__PICK_BOOT__?.hasPoster;
      if (item.previewURL && !bootMatched) sampleUrlLuminance(item.previewURL, item.id);
      const metrics = stageMetrics();
      lastSentStage = { w: metrics.width, h: metrics.height, dpr: metrics.dpr };
      const message = {
        type: initialAttach ? "attach" : "apply",
        visible: !document.hidden,
        ...metrics,
        item: slimItemForOffscreen(item),
        tune
      };
      if (offscreenPort && offscreenAcked) {
        try { offscreenPort.postMessage(message); } catch { pendingOffscreenAttach = message; }
        if (!document.hidden) startMirrorLoop();
      } else {
        pendingOffscreenAttach = message;
        if (!offscreenPort) initOffscreenBridge();
      }
      offscreenFallbackTimer = setTimeout(() => {
        if (loadToken === engineLoadToken && usingOffscreenMirror && !offscreenAcked) {
          offscreenUnsupported = true;
          applyWallpaper(item, { forceLocal: true, preview });
        }
      }, 1800);
      updateVisualSettings();
      return;
    }

    if (offscreenPort && (forceLocal || !["scene", "video"].includes(item.type))) {
      try { offscreenPort.postMessage({ type: "stop" }); } catch { /* 忽略 */ }
    }

    // 3. Local WebWallGL Scene fallback
    if (item.type === "scene") {
      setLoadingPill(true, `正在加载「${item.name || "场景壁纸"}」…`);
      const engineLoaded = await ensureLocalWebWallGL();
      if (loadToken !== engineLoadToken) return;
      if (!engineLoaded || !window.WebWallGL) { setLoadingPill(false); toast("Scene 渲染器未加载，请重新加载扩展"); return; }
      const cachedPoster = await applyCachedPosterToImage(item, tune);
      if (loadToken !== engineLoadToken) return;
      if (!cachedPoster.hit && image) {
        image.dataset.mode = "preview";
        image.dataset.posterId = "";
        image.style.background = item.previewURL ? `url("${item.previewURL}") center / cover no-repeat` : "#0d1520";
      }
      if (engine) { engine.style.display = "block"; engine.dataset.activeType = item.type; }
      const quality = qualityOptions(tune.quality);
      const sceneFps = softwareRendering && tune.quality === "auto" ? Math.min(Number(tune.fps) || 60, 15) : (Number(tune.fps) || 60);
      const buildEngineOptions = (source) => ({
        source,
        fit: tune.fit === "fill" ? "stretch" : tune.fit,
        fps: sceneFps,
        renderDpr: effectiveSceneRenderDpr(tune.renderDpr),
        volume: tune.sound ? 1 : 0,
        autoplay: !document.hidden,
        autoQuality: false,
        properties: tune.properties || {},
        webSandbox: "strict",
        ...quality,
        mountTimeoutMs: 30000,
        onDiagnostic: (message, level) => { if (level === "error" || level === "warn") console.warn("Wallpaper renderer:", message); },
        onError: (error) => console.warn("Wallpaper renderer:", error)
      });
      let candidate;
      try {
        const resolved = await resolveSceneSource(item);
        if (loadToken !== engineLoadToken) return;
        try {
          const options = buildEngineOptions(resolved.source);
          candidate = window.WebWallGL.createScene(engine, options);
          engineInstance = candidate;
          await candidate.__applyOptions(options);
        } catch (firstError) {
          if (!resolved.fromPkgCache || loadToken !== engineLoadToken) throw firstError;
          candidate?.destroy();
          engine?.replaceChildren();
          const fallbackOptions = buildEngineOptions(window.WebWallGL.httpSource(item.projectURL));
          candidate = window.WebWallGL.createScene(engine, fallbackOptions);
          engineInstance = candidate;
          await candidate.__applyOptions(fallbackOptions);
        }
        if (loadToken !== engineLoadToken) { candidate.destroy(); if (engineInstance === candidate) engineInstance = null; return; }
        setLoadingPill(false);
        currentEngineItem = item;
        latestEngineProperties = candidate.getProperties?.() || {};
        if (engine) engine.style.opacity = "1";
        document.documentElement.dataset.wallpaperReady = item.type;
        const localCanvas = engine?.querySelector("canvas");
        if (localCanvas) {
          requestAnimationFrame(() => sampleSourceLuminance(localCanvas, item.id));
          clearTimeout(toneSampleTimer);
          toneSampleTimer = setTimeout(() => {
            if (loadToken === engineLoadToken) sampleSourceLuminance(localCanvas, item.id);
          }, 1100);
        } else if (item.previewURL) {
          sampleUrlLuminance(item.previewURL, item.id);
        }
        emit("properties-ready", { item, properties: latestEngineProperties });
        emit("ready", { id: item.id, kind: item.type });
        if (!preview) {
          const wantedSig = buildPosterSig(item.id, tune, "canvas");
          if (!cachedPoster.hit || cachedPoster.sig !== wantedSig || !cachedPoster.settled) {
            scheduleScenePosterRefresh(item, candidate, loadToken, { immediate: !cachedPoster.hit, delayMs: 750 });
          }
          warmScenePkgCache(item);
        }
        hidePosterTimer = setTimeout(() => {
          if (loadToken === engineLoadToken && engineInstance === candidate && image) image.style.visibility = "hidden";
        }, 300);
      } catch (error) {
        if (loadToken !== engineLoadToken) return;
        setLoadingPill(false);
        console.error("Scene 壁纸渲染失败:", error);
        candidate?.destroy();
        if (!engineInstance || engineInstance === candidate) engineInstance = null;
        if (engine) engine.style.display = "none";
        if (image) { image.style.display = "block"; image.style.visibility = "visible"; }
        toast(`「${item.name}」暂时无法完整渲染，已显示预览图`);
      }
    } else if (item.css) {
      setLoadingPill(false);
      if (image) {
        image.dataset.mode = "builtin";
        image.dataset.posterId = item.id;
        image.style.background = item.css;
      }
      document.documentElement.dataset.wallpaperReady = "builtin";
      sampleBuiltinLuminance(item);
    } else if (item.type === "video") {
      setLoadingPill(true, `正在加载「${item.name || "视频壁纸"}」…`);
      const cachedPoster = await applyCachedPosterToImage(item, tune);
      if (loadToken !== engineLoadToken) return;
      if (!cachedPoster.hit && image) {
        image.dataset.mode = "preview";
        image.dataset.posterId = "";
        image.style.background = item.previewURL ? `url("${item.previewURL}") center / cover no-repeat` : "#0d1520";
      }
      currentWallpaperURL = makeObjectURL(item);
      if (video && currentWallpaperURL) {
        if (isLocalBridgeUrl(currentWallpaperURL) || currentWallpaperURL.startsWith("blob:")) {
          video.crossOrigin = "anonymous";
        } else {
          video.removeAttribute("crossorigin");
        }
        video.style.display = "block";
        video.src = currentWallpaperURL;
        video.muted = !tune.sound;
        video.playbackRate = Number(tune.speed) || 1;
        let revealed = false;
        const revealVideo = () => {
          if (revealed || loadToken !== engineLoadToken) return;
          revealed = true;
          setLoadingPill(false);
          video.style.opacity = "1";
          document.documentElement.dataset.wallpaperReady = "video";
          sampleSourceLuminance(video, item.id);
          if (!preview && (!cachedPoster.hit || !cachedPoster.settled)) {
            requestAnimationFrame(() => {
              if (loadToken === engineLoadToken) capturePosterFromElement(video, item, getTuning(item.id), { kind: "video", settled: true });
            });
          }
          hidePosterTimer = setTimeout(() => {
            if (loadToken === engineLoadToken && image) image.style.visibility = "hidden";
          }, 300);
        };
        video.addEventListener("loadeddata", revealVideo, { once: true });
        if (video.readyState >= 2) revealVideo();
        if (!document.hidden) {
          try { await video.play(); } catch { /* 后台忽略 */ }
        }
      }
    } else {
      setLoadingPill(false);
      currentWallpaperURL = makeObjectURL(item) || item.previewURL || item.preview || "";
      const fitCss = cssFitSize(tune.fit);
      if (image && currentWallpaperURL) {
        image.dataset.mode = "image";
        image.dataset.posterId = item.id;
        image.style.background = `url("${currentWallpaperURL.replace(/"/g, "%22")}") center / ${fitCss} no-repeat`;
        document.documentElement.dataset.wallpaperReady = "image";
        const activePoster = readJSON(STORAGE_KEYS.ACTIVE_POSTER, null);
        const probe = new Image();
        if (isLocalBridgeUrl(currentWallpaperURL) || currentWallpaperURL.startsWith("blob:")) {
          probe.crossOrigin = "anonymous";
        }
        probe.onload = () => {
          if (loadToken === engineLoadToken) {
            sampleSourceLuminance(probe, item.id);
            if (!preview && (!activePoster || activePoster.v !== 2 || activePoster.id !== item.id)) {
              capturePosterFromElement(probe, item, getTuning(item.id), { kind: "static", settled: true });
            }
          }
        };
        probe.src = currentWallpaperURL;
      }
    }

    updateVisualSettings();
  }

  async function previewWallpaper(item) {
    if (!item) return;
    if (!previewActive) {
      prePreviewActiveId = getSettings().activeWallpaper || "forest";
      previewActive = true;
    }
    emit("preview-changed", { item });
    await applyWallpaper(item, { preview: true, forceLocal: true });
  }

  async function cancelPreview() {
    if (!previewActive) return;
    const restoreId = prePreviewActiveId || getSettings().activeWallpaper || "forest";
    previewActive = false;
    prePreviewActiveId = null;
    emit("preview-changed", { item: null });
    await applyWallpaper(restoreId, { initialAttach: true });
  }

  function setTimelineMode(mode) {
    const normalized = ["auto", "always", "hidden"].includes(mode) ? mode : "auto";
    const s = getSettings();
    if (s.timelineMode !== normalized) {
      s.timelineMode = normalized;
      saveSettings();
    }
    timeline?.setMode?.(normalized);
    return normalized;
  }

  function seekVideo(time) {
    if (currentItem?.type !== "video" || !Number.isFinite(Number(time))) return;
    const t = Math.max(0, Number(time));
    if (usingOffscreenMirror) {
      try { offscreenPort?.postMessage({ type: "seek", id: currentItem.id, time: t }); } catch { /* 忽略 */ }
    } else {
      const video = $("#wallpaperVideo");
      if (video) video.currentTime = t;
    }
  }

  // Render Stats
  function getRenderStatsText() {
    if (usingOffscreenMirror) {
      return offscreenStatsText || "FPS -- · 图层 -- · 显存 --";
    }
    if (!engineInstance) {
      if (currentItem?.type === "video") return "视频壁纸 · 硬件解码";
      if (currentItem?.css) return "内置渐变 · 0 GPU 占用";
      return "静态壁纸 · 0 GPU 占用";
    }
    engineInstance.refreshStats?.();
    const stats = engineInstance.stats || {};
    const info = engineInstance.info || {};
    let memory = "--";
    try {
      const data = typeof window.__memStats === "function" ? window.__memStats() : null;
      const value = data && (data.vramMB ?? data.gpuMB ?? data.uploadedMB ?? data.uploaded?.bytesMB ?? data.gpu?.bytesMB ?? data.totalMB);
      if (Number.isFinite(Number(value))) memory = `${Number(value).toFixed(0)} MB`;
    } catch { /* 忽略 */ }
    const layers = info.layerCount ?? info.layers ?? "--";
    return `FPS ${Math.round(stats.fps || 0)} · 图层 ${layers} · 显存 ${memory}`;
  }

  // Wallpaper Engine Custom Property Editor
  function vectorToHex(value) {
    const parts = String(value || "1 1 1").trim().split(/\s+/).map(Number);
    const channels = [0, 1, 2].map((index) => Math.max(0, Math.min(255, Math.round((parts[index] ?? 1) * 255))));
    return `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
  }

  function hexToVector(hex) {
    const values = String(hex || "#ffffff").match(/[a-f\d]{2}/gi) || ["ff", "ff", "ff"];
    return values.slice(0, 3).map((value) => (parseInt(value, 16) / 255).toFixed(4)).join(" ");
  }

  const WE_LOCALE_LABELS = {
    ui_browse_properties_scheme_color: "主题配色",
    ui_browse_properties_playback_rate: "播放速率",
    ui_browse_properties_volume: "音量",
    ui_browse_properties_alignment: "对齐方式",
    ui_browse_properties_position: "位置"
  };

  function cleanPropertyText(value) {
    const entities = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
    const cleaned = String(value ?? "")
      .replace(/<br\s*\/?\s*>/gi, " · ")
      .replace(/<[^>]*>/g, " ")
      .replace(/&(nbsp|amp|lt|gt|quot|#39);/gi, (match, name) => entities[name.toLowerCase()] ?? match)
      .replace(/\s+/g, " ")
      .trim();
    return WE_LOCALE_LABELS[cleaned.toLowerCase()] || cleaned;
  }

  function formatSliderNumber(num) {
    const parsed = Number(num);
    return Number.isFinite(parsed) ? String(Number(parsed.toFixed(4))) : "0";
  }

  function setEngineProperty(key, value) {
    const id = currentItem?.id || getSettings().activeWallpaper;
    const s = getSettings();
    if (!s.wallpaperOverrides || typeof s.wallpaperOverrides !== "object") s.wallpaperOverrides = {};
    const override = s.wallpaperOverrides[id] || {};
    override.properties = { ...(override.properties || {}), [key]: value };
    s.wallpaperOverrides[id] = override;
    saveSettings();
    latestEngineProperties = { ...latestEngineProperties, [key]: value };

    if (usingOffscreenMirror && offscreenPort) {
      try { offscreenPort.postMessage({ type: "property", id, key, value }); } catch { /* 忽略 */ }
      return;
    }
    if (!engineInstance) return;
    engineInstance.setProperties?.({ [key]: value });
    if (currentEngineItem && currentEngineItem.type === "scene" && !engineInstance?.interactive) {
      scheduleScenePosterRefresh(currentEngineItem, engineInstance, engineLoadToken, { immediate: false, delayMs: 420 });
    }
  }

  function renderPropertyEditor(container, item = currentItem, instanceOrValues = null) {
    if (!container || !item) return 0;
    container.replaceChildren();
    const schema = item.properties && typeof item.properties === "object" ? item.properties : {};
    const entries = Object.entries(schema).sort(([, a], [, b]) => Number(a?.order ?? a?.index ?? 0) - Number(b?.order ?? b?.index ?? 0));
    if (!entries.length) return 0;

    let liveValues = {};
    try {
      if (typeof instanceOrValues?.getProperties === "function") {
        liveValues = instanceOrValues.getProperties() || {};
      } else if (instanceOrValues && typeof instanceOrValues === "object") {
        liveValues = instanceOrValues;
      } else if (currentItem?.id === item.id) {
        liveValues = (typeof engineInstance?.getProperties === "function" ? engineInstance.getProperties() : null) || latestEngineProperties || {};
      }
    } catch { liveValues = {}; }
    const savedProps = getTuning(item.id).properties || {};
    const values = { ...liveValues, ...savedProps };

    for (const [key, definition] of entries) {
      if (!definition || typeof definition !== "object") continue;
      const type = String(definition.type || "textinput").toLowerCase();
      const label = cleanPropertyText(item.labels?.[definition.text] ?? definition.text ?? definition.label ?? key) || key;
      if (type === "text" || type === "group") {
        const text = cleanPropertyText(definition.text ?? definition.label ?? "");
        if (!text) continue;
        const note = document.createElement("div");
        note.className = "engine-property__note";
        note.textContent = text;
        container.append(note);
        continue;
      }
      if (!["color", "bool", "slider", "combo", "textinput"].includes(type)) continue;
      let value = values[key] ?? definition.value ?? definition.default ?? "";
      if (value && typeof value === "object" && "value" in value) value = value.value;

      const row = document.createElement("label");
      row.className = "engine-property";
      const caption = document.createElement("span");
      caption.textContent = label;
      if (definition.description) caption.title = cleanPropertyText(definition.description);

      let input;
      if (type === "color") {
        input = document.createElement("input");
        input.type = "color";
        input.value = vectorToHex(value);
        input.addEventListener("input", () => setEngineProperty(key, hexToVector(input.value)));
      } else if (type === "bool") {
        input = document.createElement("input");
        input.type = "checkbox";
        input.checked = value === true || value === "true" || value === 1;
        input.addEventListener("change", () => setEngineProperty(key, input.checked));
      } else if (type === "slider") {
        const wrapper = document.createElement("div");
        wrapper.className = "engine-property__slider";
        input = document.createElement("input");
        input.type = "range";
        const min = Number(definition.min ?? 0);
        const max = Number(definition.max ?? 100);
        const span = Math.abs(max - min);
        const step = definition.step !== undefined
          ? Number(definition.step)
          : (definition.fraction === false ? 1 : (span <= 2 ? 0.01 : span <= 20 ? 0.1 : 1));
        input.min = String(min);
        input.max = String(max);
        input.step = step > 0 ? String(step) : "any";
        input.value = String(Number(value));
        const output = document.createElement("output");
        output.value = formatSliderNumber(input.value);
        input.addEventListener("input", () => {
          output.value = formatSliderNumber(input.value);
          setEngineProperty(key, Number(input.value));
        });
        wrapper.append(input, output);
        row.append(caption, wrapper);
        container.append(row);
        continue;
      } else if (type === "combo") {
        input = document.createElement("select");
        input.className = "prism-select";
        const options = Array.isArray(definition.options)
          ? definition.options
          : Object.entries(definition.options || {}).map(([labelText, optionValue]) => ({ label: labelText, value: optionValue }));
        options.forEach((option, index) => {
          const optionValue = typeof option === "object" ? option.value ?? option.id ?? index : option;
          const optionLabel = typeof option === "object" ? option.label ?? option.text ?? optionValue : option;
          const elOpt = document.createElement("option");
          elOpt.value = String(optionValue);
          elOpt.textContent = cleanPropertyText(optionLabel);
          input.append(elOpt);
        });
        input.value = String(value);
        input.addEventListener("change", () => {
          const raw = input.value;
          const parsed = raw.trim() !== "" && !Number.isNaN(Number(raw)) ? Number(raw) : raw;
          setEngineProperty(key, parsed);
        });
      } else {
        input = document.createElement("input");
        input.type = "text";
        input.className = "prism-input";
        input.value = String(value ?? "");
        input.addEventListener("change", () => setEngineProperty(key, input.value));
      }
      row.append(caption, input);
      container.append(row);
    }
    return container.children.length;
  }

  // Import: Local Media, Wallpaper Engine Folder, URL
  function mediaType(file) {
    if (file.type?.startsWith("video/")) return "video";
    if (file.type?.startsWith("image/")) return "image";
    const extension = (file.name || "").split(".").pop().toLowerCase();
    if (["mp4", "webm", "mov", "m4v", "ogv"].includes(extension)) return "video";
    if (["jpg", "jpeg", "png", "webp", "gif", "bmp", "avif", "svg"].includes(extension)) return "image";
    return null;
  }

  async function generateThumbnailBlob(file, kind) {
    let tempUrl = "";
    try {
      tempUrl = URL.createObjectURL(file);
      let source = null;
      let srcW = 0;
      let srcH = 0;
      if (kind === "video") {
        const vid = document.createElement("video");
        vid.muted = true;
        vid.playsInline = true;
        vid.preload = "metadata";
        vid.src = tempUrl;
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("timeout")), 4500);
          vid.onloadeddata = () => {
            if (vid.duration > 0.25) {
              vid.onseeked = () => { clearTimeout(timer); resolve(); };
              try { vid.currentTime = 0.2; } catch { clearTimeout(timer); resolve(); }
            } else { clearTimeout(timer); resolve(); }
          };
          vid.onerror = () => { clearTimeout(timer); reject(new Error("video")); };
        });
        source = vid;
        srcW = vid.videoWidth;
        srcH = vid.videoHeight;
      } else {
        const img = new Image();
        img.src = tempUrl;
        await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; });
        source = img;
        srcW = img.naturalWidth;
        srcH = img.naturalHeight;
      }
      if (!(srcW > 8 && srcH > 8)) return null;
      const scale = Math.min(1, 420 / Math.max(srcW, srcH));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(srcW * scale));
      canvas.height = Math.max(1, Math.round(srcH * scale));
      const ctx = canvas.getContext("2d", { alpha: false });
      if (!ctx) return null;
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
      return await new Promise((resolve) => canvas.toBlob((blob) => resolve(blob || null), "image/webp", 0.78));
    } catch { return null; } finally {
      if (tempUrl) URL.revokeObjectURL(tempUrl);
    }
  }

  async function importMedia(files, source = "本地导入") {
    const mediaFiles = [...(files || [])].filter((file) => mediaType(file));
    if (!mediaFiles.length) { toast("没有找到可导入的图片或视频"); return 0; }
    let count = 0;
    for (const file of mediaFiles) {
      try {
        const kind = mediaType(file);
        const thumbBlob = await generateThumbnailBlob(file, kind);
        await putWallpaper({
          id: `wallpaper-${Date.now()}-${crypto.randomUUID()}`,
          name: file.name.replace(/\.[^.]+$/, ""),
          type: kind,
          blob: file,
          ...(thumbBlob ? { thumbBlob } : {}),
          source,
          createdAt: Date.now() + count
        });
        count++;
      } catch { toast(`「${file.name}」保存失败，可能是文件过大或存储空间不足`); }
    }
    if (count) {
      const items = await getImportedWallpapers();
      const newest = [...items].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0];
      if (newest) await applyWallpaper(newest.id);
      emit("library-changed", { imported: count });
      toast(`已导入并应用 ${count} 个壁纸`);
    }
    return count;
  }

  async function importWallpaperEngineFolder(files) {
    const list = [...(files || [])];
    if (!list.length) return 0;
    toast("正在读取 Wallpaper Engine 项目…");
    const referenced = [];
    for (const file of list.filter((entry) => entry.name.toLowerCase() === "project.json")) {
      try {
        const project = JSON.parse(await file.text());
        if (project.file && typeof project.file === "string") {
          const target = project.file.replace(/\\/g, "/").toLowerCase();
          const match = list.find((entry) => (entry.webkitRelativePath || entry.name).replace(/\\/g, "/").toLowerCase().endsWith(target) && mediaType(entry));
          if (match) referenced.push(match);
        }
      } catch { /* 回退扫描 */ }
    }
    let selected = [...new Set(referenced)];
    if (!selected.length) selected = list.filter((file) => mediaType(file) === "video");
    if (!selected.length) selected = list.filter((file) => mediaType(file) === "image" && !/preview|thumbnail|封面/i.test(file.name));
    if (!selected.length) { toast("未找到可手动导入的视频或图片；Scene/Web 请使用 Steam 桥接"); return 0; }
    return importMedia(selected, "Wallpaper Engine");
  }

  async function importUrl(url, type = "video") {
    const parsed = new URL(String(url || "").trim());
    if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("仅支持 http / https 网址");
    const name = decodeURIComponent(parsed.pathname.split("/").pop() || parsed.hostname).replace(/\.[^.]+$/, "") || parsed.hostname;
    const item = {
      id: `wallpaper-${Date.now()}-${crypto.randomUUID()}`,
      name,
      type: type === "image" ? "image" : "video",
      url: parsed.href,
      source: "URL",
      createdAt: Date.now()
    };
    await putWallpaper(item);
    await applyWallpaper(item.id);
    emit("library-changed", { imported: 1 });
    toast("URL 壁纸已添加并应用");
    return item;
  }

  // Safe Source Removal Dialog
  async function fileDigest(blob) {
    const block = 4 * 1024 * 1024;
    const hashes = new Uint8Array(32 * Math.ceil(blob.size / block));
    for (let pos = 0; pos < blob.size; pos += block) {
      const part = await blob.slice(pos, pos + block).arrayBuffer();
      hashes.set(new Uint8Array(await crypto.subtle.digest("SHA-256", part)), 32 * (pos / block));
    }
    return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", hashes)), (n) => n.toString(16).padStart(2, "0")).join("");
  }

  async function forgetRemovedWallpaper(item) {
    const id = item.id;
    if (!item.steam) await deleteWallpaper(id);
    if (item.steam) {
      if (steamScanning) await steamScanning;
      steamWallpapers = steamWallpapers.filter((w) => w.id !== id);
      lastSteamRev = "";
      if (!saveSteamCatalog(steamWallpapers)) {
        try { localStorage.removeItem(STORAGE_KEYS.STEAM_CATALOG); } catch { /* 忽略 */ }
      }
    }
    const s = getSettings();
    s.favorites = (s.favorites || []).filter((k) => k !== id);
    if (s.wallpaperOverrides) delete s.wallpaperOverrides[id];
    if (s.activeWallpaper === id) await applyWallpaper("forest");
    else saveSettings();
    window.PickFast?.forget?.(id);
    try {
      if (readJSON(STORAGE_KEYS.ACTIVE_POSTER, null)?.id === id) localStorage.removeItem(STORAGE_KEYS.ACTIVE_POSTER);
      localStorage.removeItem("prism-removed");
      localStorage.setItem("prism-removed", id);
    } catch { /* 忽略 */ }
    if (typeof caches !== "undefined") {
      try {
        const poster = await caches.open(POSTER_CACHE_NAME);
        await poster.delete(posterCacheKey(id));
        if (item.steam) {
          const pkgs = await caches.open(PKG_CACHE_NAME);
          for (const req of await pkgs.keys()) {
            if (new URL(req.url).pathname.startsWith("/project/" + id + "/")) await pkgs.delete(req);
          }
        }
      } catch { /* 忽略 */ }
    }
    emit("library-changed", { removed: id });
    if (item.steam) void connectSteam({ force: true, silent: true });
  }

  function showRemovalDialog(item) {
    const dialog = $("#removeDialog");
    if (!dialog || dialog.open || !item || item.css) return;
    const title = $("#removeTitle");
    const hint = $("#removeHint");
    const details = $("#removeDetails");
    const cancel = $("#removeCancel");
    const confirm = $("#removeConfirm");
    const copy = $("#removeCopy");
    let port = null;
    let phase = "initial";
    let token = "";
    let closed = false;

    const disconnect = () => { const p = port; port = null; if (p) { try { p.disconnect(); } catch { /* 忽略 */ } } };
    function close() { closed = true; disconnect(); dialog.close(); }
    const busy = () => phase === "removing" || phase === "saving";

    dialog.oncancel = (e) => { e.preventDefault(); if (!busy()) close(); };
    dialog.onclose = () => { closed = true; disconnect(); };
    cancel.onclick = close;
    cancel.disabled = false;
    cancel.textContent = "取消";
    title.textContent = item.steam ? "删除壁纸源文件？" : item.blob ? "删除导入的壁纸？" : "移除网址壁纸？";
    $("#removeName").textContent = item.name;
    details.hidden = true;
    confirm.hidden = true;
    copy.hidden = true;
    hint.textContent = "正在核对本地项目…";
    dialog.showModal();
    cancel.focus();

    function failure(message) {
      if (closed) return;
      phase = "error";
      disconnect();
      title.textContent = "无法完成操作";
      hint.textContent = message;
      cancel.disabled = false;
      cancel.textContent = "关闭";
      confirm.hidden = true;
      copy.hidden = true;
      cancel.focus();
    }

    function working(note) {
      confirm.hidden = true;
      copy.hidden = true;
      cancel.disabled = true;
      hint.textContent = note;
    }

    async function finish(source) {
      phase = "saving";
      disconnect();
      working("正在更新壁纸库…");
      try {
        await forgetRemovedWallpaper(item);
        close();
        toast(source ? "源文件已移到回收站" : "已从壁纸库移除");
      } catch {
        failure(source ? "源文件已移除，但壁纸库更新失败，请刷新新标签页。" : "无法移除这条记录，请刷新新标签页。");
      }
    }

    function preview(data) {
      if (closed) return;
      if (data.cancelled) { close(); return; }
      if (!data.ok) { failure(data.error || "请检查 Prism 本机助手是否正常运行。"); return; }
      if (phase === "removing" && data.removed) { void finish(true); return; }
      if (phase !== "loading" || !data.token || !data.target) { failure("请更新本机助手后重试。"); return; }
      token = data.token;
      phase = "confirm";
      const file = data.kind === "file";
      const workshop = data.kind === "workshop";
      title.textContent = file ? "删除原文件和导入副本？" : workshop ? "删除本地壁纸项目？" : "删除自建项目的全部文件？";
      $("#removePath").textContent = data.target;
      const size = data.bytes >= 1073741824
        ? (data.bytes / 1073741824).toFixed(2) + " GB"
        : data.bytes >= 1048576
          ? (data.bytes / 1048576).toFixed(1) + " MB"
          : Math.ceil(data.bytes / 1024) + " KB";
      $("#removeSize").textContent = (file ? "原文件" : workshop ? "创意工坊项目" : "自建项目") + " · " + data.count + " 个文件 · " + size;
      details.hidden = false;
      hint.textContent = (file
        ? "文件内容已核对。原文件会移到回收站，浏览器中的副本也会移除。"
        : workshop
          ? "整个文件夹将移到回收站。Steam 订阅会保留，后续可能自动重新下载。"
          : "整个文件夹将移到回收站，包括可编辑的工程文件和素材。") +
        (item.id === getSettings().activeWallpaper ? " 当前壁纸会切换为内置背景。" : "");
      confirm.hidden = false;
      confirm.textContent = "移到回收站";
      cancel.focus();
    }

    async function load() {
      phase = "loading";
      confirm.hidden = true;
      copy.hidden = true;
      try {
        let message = {
          action: "preview-removal",
          kind: "steam",
          id: item.id,
          name: item.name,
          size: item.size,
          mtime: item.mtime,
          workshopId: item.workshopId
        };
        if (!item.steam) {
          hint.textContent = "正在核对导入副本…";
          const digest = await fileDigest(item.blob);
          if (closed) return;
          message = { action: "preview-removal", kind: "file", filename: item.blob.name, size: item.blob.size, digest };
          hint.textContent = "请在文件选择窗口中选中原文件。";
        }
        const p = chrome.runtime.connectNative(NATIVE_HOST);
        port = p;
        p.onMessage.addListener((data) => { if (port === p) preview(data); });
        p.onDisconnect.addListener(() => {
          void chrome.runtime.lastError;
          if (port === p) failure(phase === "removing" ? "未收到操作结果，请重新扫描壁纸库。" : "本机助手未连接或确认已超时，请重试。");
        });
        p.postMessage(message);
      } catch { failure("无法核对源文件，请检查 Prism 本机助手。"); }
    }

    confirm.onclick = () => {
      if (phase === "initial") {
        if (item.blob) void load();
        else void finish(false);
      } else if (phase === "confirm" && port && token) {
        phase = "removing";
        working("正在移到回收站…");
        try { port.postMessage({ action: "confirm-removal", token }); } catch { failure("连接已断开，请重新扫描。"); }
      }
    };
    copy.onclick = () => { if (phase === "initial" && item.blob) void finish(false); };

    if (item.steam) void load();
    else if (item.blob) {
      hint.textContent = "仅移除副本会保留电脑上的原文件。要同时删除源文件，请选择导入时的文件，核对后再确认。";
      copy.hidden = false;
      confirm.textContent = "选择原文件…";
      confirm.hidden = !item.blob.name;
    } else {
      hint.textContent = "只会删除浏览器里的网址记录。";
      confirm.textContent = "移除记录";
      confirm.hidden = false;
    }
  }

  // Rotation
  async function rotateWallpaper(manual = false) {
    let items = await getLibrary();
    const s = getSettings();
    if (s.rotateScope === "favorites" && !manual) {
      items = items.filter((item) => isFavorite(item.id));
    }
    if (!items.length) {
      if (manual) toast("当前轮换范围没有壁纸");
      return false;
    }
    const alternatives = items.filter((item) => item.id !== s.activeWallpaper);
    const pool = alternatives.length ? alternatives : items;
    const next = pool[Math.floor(Math.random() * pool.length)];
    s.lastRotation = Date.now();
    saveSettings();
    await applyWallpaper(next.id);
    if (manual) toast(`已切换到「${next.name}」`);
    return true;
  }

  async function maybeRotateWallpaper() {
    const s = getSettings();
    if (!s.rotateMode || s.rotateMode === "off") return false;
    if (s.rotateMode === "newtab") return rotateWallpaper(false);
    const minutes = s.rotateMode === "day" ? 1440 : Number(s.rotateMode);
    if (!minutes || Date.now() - Number(s.lastRotation || 0) < minutes * 60000) return false;
    return rotateWallpaper(false);
  }

  // Global event listeners for wallpaper engine
  function bindEngineEvents() {
    const localVideo = $("#wallpaperVideo");
    if (localVideo) {
      for (const evt of ["loadedmetadata", "durationchange", "timeupdate", "seeked"]) {
        localVideo.addEventListener(evt, () => {
          if (!usingOffscreenMirror && currentItem?.type === "video") {
            timeline?.update(localVideo.currentTime, localVideo.duration);
          }
        });
      }
    }

    window.addEventListener("mousemove", (event) => {
      const metrics = stageMetrics();
      pointerState.u = (event.clientX + 28) / metrics.width;
      pointerState.v = (event.clientY + 28) / metrics.height;
      pointerState.buttons = event.buttons || 0;
      if (!usingOffscreenMirror && engineInstance) {
        try { engineInstance.pushPointer?.(pointerState.u, pointerState.v, pointerState.buttons); } catch { /* 忽略 */ }
      }
    }, { passive: true });

    const forwardMouseButton = (event) => {
      const metrics = stageMetrics();
      pointerState.u = (event.clientX + 28) / metrics.width;
      pointerState.v = (event.clientY + 28) / metrics.height;
      pointerState.buttons = event.buttons || 0;
      if (usingOffscreenMirror && offscreenPort) {
        try { offscreenPort.postMessage({ type: "pointer", ...pointerState }); } catch { /* 忽略 */ }
      } else if (engineInstance) {
        try { engineInstance.pushPointer?.(pointerState.u, pointerState.v, pointerState.buttons); } catch { /* 忽略 */ }
      }
    };
    window.addEventListener("mousedown", forwardMouseButton, { passive: true });
    window.addEventListener("mouseup", forwardMouseButton, { passive: true });
    window.addEventListener("blur", () => {
      pointerState.buttons = 0;
      if (usingOffscreenMirror && offscreenPort) {
        try { offscreenPort.postMessage({ type: "pointer-leave" }); } catch { /* 忽略 */ }
      } else if (engineInstance) {
        try { engineInstance.pointerLeave?.(); } catch { /* 忽略 */ }
      }
    }, { passive: true });

    window.addEventListener("resize", () => {
      const metrics = computeStageMetrics();
      try { localStorage.setItem(STORAGE_KEYS.VIEWPORT, JSON.stringify({ w: metrics.width, h: metrics.height, dpr: metrics.dpr })); } catch { /* 忽略 */ }
      if (usingOffscreenMirror && offscreenPort && !document.hidden) {
        lastSentStage = { w: metrics.width, h: metrics.height, dpr: metrics.dpr };
        try { offscreenPort.postMessage({ type: "resize", ...metrics }); } catch { /* 忽略 */ }
      }
    }, { passive: true });

    window.addEventListener("pagehide", () => {
      stopMirrorLoop();
      if (offscreenPort) {
        try { offscreenPort.postMessage({ type: "detach" }); } catch { /* 忽略 */ }
      }
    });

    document.addEventListener("visibilitychange", () => {
      const video = $("#wallpaperVideo");
      if (document.hidden) {
        stopMirrorLoop();
        if (usingOffscreenMirror && offscreenPort) {
          try { offscreenPort.postMessage({ type: "visibility", visible: false }); } catch { /* 忽略 */ }
        }
        video?.pause();
        engineInstance?.pause?.();
      } else {
        if (!previewActive) {
          const latest = getSettings();
          if (latest.activeWallpaper && latest.activeWallpaper !== currentItem?.id) {
            applyWallpaper(latest.activeWallpaper, { initialAttach: true });
            return;
          }
        }
        if (usingOffscreenMirror && offscreenPort) {
          const wakeAt = performance.now();
          const metrics = stageMetrics();
          try { offscreenPort.postMessage({ type: "visibility", visible: true, ...metrics }); } catch { /* 忽略 */ }
          startMirrorLoop();
          setTimeout(() => {
            if (!document.hidden && usingOffscreenMirror && lastFrameReceivedAt < wakeAt) {
              offscreenAcked = false;
              offscreenPort = null;
              initOffscreenBridge();
              applyWallpaper(currentItem?.id || getSettings().activeWallpaper, { initialAttach: true });
            }
          }, 450);
        }
        if (video && video.style.display !== "none") video.play().catch(() => {});
        if (engineInstance) {
          engineInstance.resume?.();
          if (currentEngineItem && currentEngineItem.type === "scene" && !engineInstance?.interactive && !previewActive) {
            const activePoster = readJSON(STORAGE_KEYS.ACTIVE_POSTER, null);
            const wantedSig = buildPosterSig(currentEngineItem.id, getTuning(currentEngineItem.id), "canvas");
            if (!activePoster || activePoster.v !== 2 || activePoster.id !== currentEngineItem.id || activePoster.sig !== wantedSig || !activePoster.settled) {
              scheduleScenePosterRefresh(currentEngineItem, engineInstance, engineLoadToken, { immediate: false, delayMs: 650 });
            }
          }
        }
        if (!steamConnected) checkSteamUpdates();
      }
    });

    window.addEventListener("online", () => checkSteamUpdates());
    window.addEventListener("storage", (event) => {
      if (event.key === "prism-removed" && event.newValue) {
        const id = event.newValue;
        importedCache = null;
        steamWallpapers = steamWallpapers.filter((w) => w.id !== id);
        lastSteamRev = "";
        emit("library-changed", { removed: id });
      }
    });

    getStore()?.on?.("active-wallpaper-synced", (nextId) => {
      if (!document.hidden && !previewActive && nextId && nextId !== currentItem?.id) {
        applyWallpaper(nextId, { initialAttach: true });
      }
    });
  }

  async function init() {
    if (initialized) return;
    initialized = true;

    if (typeof window.PickTimeline === "function") {
      timeline = window.PickTimeline((t) => seekVideo(t));
      timeline.setMode(getSettings().timelineMode || "auto");
    }

    $("#videoTimelineHide")?.addEventListener("click", (e) => {
      e.stopPropagation();
      setTimelineMode("hidden");
      toast("已隐藏视频壁纸底部进度条（可在「自定义」抽屉随时重新开启）", 2600);
    });

    getStore()?.on?.("settings-changed", (next) => {
      if (next && typeof next.timelineMode === "string") {
        timeline?.setMode?.(next.timelineMode);
      }
    });

    initOffscreenBridge();
    bindEngineEvents();

    const s = getSettings();
    const requestedHash = location.hash.match(/^#steam=(steam-[a-z0-9]+)$/i);
    const requestedWallpaper = requestedHash ? requestedHash[1] : (s.activeWallpaper || "forest");

    // Fast path: load single remembered item first before parsing large saved catalog
    const quickTarget = !requestedHash && (!s.rotateMode || s.rotateMode === "off")
      ? window.PickFast?.last?.(requestedWallpaper)
      : null;
    if (quickTarget) {
      steamWallpapers = [normalizeSteamItem(quickTarget, activeBridgeBase)];
    } else {
      restoreCatalog();
    }

    const rotateMinutes = s.rotateMode === "day" ? 1440 : Number(s.rotateMode);
    const rotationDue = !requestedHash && (
      s.rotateMode === "newtab" ||
      (rotateMinutes > 0 && Date.now() - Number(s.lastRotation || 0) >= rotateMinutes * 60000)
    );

    const dbReady = openDB().catch(() => null);

    let mountedTarget = false;
    if (rotationDue) restoreCatalog();
    if (!rotationDue) {
      const knownImmediate = BUILTINS.find((item) => item.id === requestedWallpaper)
        || steamWallpapers.find((item) => item.id === requestedWallpaper && (!window.PickFast || window.PickFast.validItem(item)));
      if (knownImmediate) {
        mountedTarget = true;
        applyWallpaper(requestedWallpaper, { initialAttach: true });
      } else if (!String(requestedWallpaper).startsWith("steam-")) {
        await dbReady;
        mountedTarget = true;
        applyWallpaper(requestedWallpaper, { initialAttach: true });
      }
    } else if (steamWallpapers.length > 0) {
      await dbReady;
      if (await maybeRotateWallpaper()) mountedTarget = true;
    }

    if (mountedTarget && quickTarget && !document.hidden) {
      await new Promise((done) => {
        const timer = setTimeout(done, 120);
        requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); done(); }));
      });
    }

    const steamReady = connectSteam({ silent: true, force: false });
    await Promise.all([dbReady, steamReady]);

    if (requestedHash) {
      if (!mountedTarget || currentItem?.id !== requestedWallpaper) await applyWallpaper(requestedWallpaper, { initialAttach: true });
    } else if (rotationDue && !mountedTarget) {
      if (!(await maybeRotateWallpaper())) await applyWallpaper(requestedWallpaper, { initialAttach: true });
    } else if (!mountedTarget) {
      if (!steamConnected && String(requestedWallpaper).startsWith("steam-") && !steamWallpapers.some((item) => item.id === requestedWallpaper)) {
        interactiveFailed = true;
      } else {
        await applyWallpaper(requestedWallpaper, { initialAttach: true });
      }
    } else if (currentItem?.steam) {
      const refreshed = steamWallpapers.find((entry) => entry.id === currentItem.id);
      if (refreshed) {
        const was = currentItem;
        const changed = was.type !== refreshed.type || was.mtime !== refreshed.mtime || was.size !== refreshed.size ||
          was.isolated !== refreshed.isolated || was.pkgURL !== refreshed.pkgURL || was.webEntry !== refreshed.webEntry ||
          was.supportsAudio !== refreshed.supportsAudio || was.url !== refreshed.url;
        currentItem = refreshed;
        if (changed || (interactiveFailed && steamConnected)) await applyWallpaper(refreshed.id);
        else if (window.PickFast?.pinned?.(refreshed.id) && !refreshed.isolated && !usingOffscreenMirror) warmScenePkgCache(refreshed);
      } else if (steamConnected) {
        await applyWallpaper("forest");
      }
    }

    setInterval(async () => {
      if (document.hidden) return;
      await checkSteamUpdates();
      const curSettings = getSettings();
      if (!requestedHash && curSettings.rotateMode && curSettings.rotateMode !== "off" && curSettings.rotateMode !== "newtab") {
        maybeRotateWallpaper();
      }
    }, 20000);
  }

  const PrismWallpaper = {
    init,
    on,
    off,
    emit,
    getBridgeBase: () => activeBridgeBase,
    get bridgeUrl() { return steamConnected ? activeBridgeBase : ""; },
    isBridgeConnected: () => steamConnected,
    isPrimaryBridge: () => steamConnected && activeBridgeBase === BRIDGE_PRIMARY,
    bridgeFetch,
    nativeSend,
    connectSteam,
    getLibrary,
    getSteamWallpapers: () => { restoreCatalog(); return steamWallpapers; },
    getCurrentItem: () => currentItem,
    applyWallpaper,
    previewWallpaper,
    cancelPreview,
    seekVideo,
    toggleFavorite,
    isFavorite,
    getTuning,
    updateTuning,
    resetCurrentTuning,
    setEngineProperty,
    renderPropertyEditor,
    importMedia,
    importWallpaperEngineFolder,
    importUrl,
    showRemovalDialog,
    rotateWallpaper,
    getRenderStatsText,
    getAudioMediaStatus: () => ({ ...audioMediaStatus }),
    warmScenePkgCache,
    setTimelineMode,
    refreshTimeline: () => timeline?.refresh?.()
  };

  if (typeof window !== "undefined") window.PrismWallpaper = PrismWallpaper;
  if (typeof module !== "undefined" && module.exports) module.exports = PrismWallpaper;
})();
