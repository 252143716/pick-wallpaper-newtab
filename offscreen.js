"use strict";

(() => {
  const BRIDGE_PRIMARY = "http://127.0.0.1:43198";
  const BRIDGE_FALLBACK = "http://127.0.0.1:43197";
  const SETTINGS_KEY = "prism-settings";
  const CATALOG_KEY = "prism-steam-catalog";
  const VIEWPORT_KEY = "prism-viewport";
  const PKG_CACHE_NAME = "prism-pkg-cache-v1";
  const POSTER_CACHE_NAME = "prism-posters-v2";
  const MAX_CACHED_PKGS = 6;
  const MAX_CACHED_POSTERS = 40;
  const TUNING_KEYS = ["fit", "brightness", "blur", "overlay", "speed", "sound", "fps", "quality", "renderDpr"];
  const DEFAULT_TUNE = {
    fit: "cover", brightness: 100, blur: 0, overlay: 18,
    speed: 1, sound: false, fps: 60, quality: "auto", renderDpr: 0
  };
  const RUNTIME_LINK = Symbol.for("webwallgl.runtime-link");

  const engineContainer = document.getElementById("offscreenEngine");
  const videoElement = document.getElementById("offscreenVideo");
  const clients = new Map();
  let clientSeq = 0;

  let db = null;
  let softwareRendering;
  let engineInstance = null;
  let activeKind = "";
  let mountedId = "";
  let currentItem = null;
  let currentTune = { ...DEFAULT_TUNE };
  let currentVideoObjectURL = null;
  let mountToken = 0;
  let activeFetchAbort = null;
  let isMounting = false;
  let isReady = false;
  let lastSentSceneStamp = -1;
  let lastSentVideoTime = -1;
  let forceSendFrame = false;
  let lastExternalTickAt = 0;
  let posterTimer = null;

  function isLocalBridgeUrl(url) {
    const s = String(url || "");
    return s.startsWith(BRIDGE_PRIMARY + "/") || s.startsWith(BRIDGE_FALLBACK + "/");
  }

  function readJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch { return fallback; }
  }

  function requestBridgeWake() {
    if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return Promise.resolve({ ok: false });
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: "wake-bridge" }, (resp) => {
          if (chrome.runtime.lastError) resolve({ ok: false });
          else resolve(resp || { ok: false });
        });
      } catch {
        resolve({ ok: false });
      }
    });
  }

  function openDB() {
    if (db) return Promise.resolve(db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open("prism-wallpapers", 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains("wallpapers")) {
          req.result.createObjectStore("wallpapers", { keyPath: "id" });
        }
      };
      req.onsuccess = () => {
        db = req.result;
        db.onversionchange = () => { db.close(); db = null; };
        resolve(db);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function getWallpaperFromDB(id) {
    try {
      const database = await openDB();
      return await new Promise((resolve, reject) => {
        const tx = database.transaction("wallpapers", "readonly");
        const req = tx.objectStore("wallpapers").get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch { return null; }
  }

  function qualityOptions(value) {
    if (value === "auto") {
      if (softwareRendering === undefined) {
        let cached = null;
        try { cached = localStorage.getItem("prism-sw-render"); } catch { cached = null; }
        if (cached === "1" || cached === "0") {
          softwareRendering = cached === "1";
        } else {
          try {
            const gl = document.createElement("canvas").getContext("webgl2");
            const ext = gl?.getExtension("WEBGL_debug_renderer_info");
            const renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER);
            softwareRendering = /swiftshader|llvmpipe|software|basic render/i.test(renderer || "");
            gl?.getExtension("WEBGL_lose_context")?.loseContext();
            try { localStorage.setItem("prism-sw-render", softwareRendering ? "1" : "0"); } catch { /* 忽略 */ }
          } catch { softwareRendering = false; }
        }
      }
      return { quality: { postProcessing: softwareRendering ? "off" : "high", particles: "high" } };
    }
    return { quality: { postProcessing: value, particles: value === "off" ? "off" : "high" } };
  }

  function applyViewport(width, height, dpr) {
    const vp = window.__PICK_VP__;
    const w = Math.max(320, Math.round(Number(width) || vp.w));
    const h = Math.max(240, Math.round(Number(height) || vp.h));
    const nextDpr = Math.max(0.5, Math.min(2, Number(dpr) || vp.dpr));
    if (vp.w === w && vp.h === h && Math.abs(vp.dpr - nextDpr) < 0.01) return;
    vp.w = w;
    vp.h = h;
    vp.dpr = nextDpr;
    engineContainer.style.width = `${w}px`;
    engineContainer.style.height = `${h}px`;
    forceSendFrame = true;
    try { localStorage.setItem(VIEWPORT_KEY, JSON.stringify(vp)); } catch { /* 忽略 */ }
    window.dispatchEvent(new Event("resize"));
  }

  function visibleClients() {
    const list = [];
    for (const client of clients.values()) {
      if (client.visible) list.push(client);
    }
    return list;
  }

  function syncMaxViewport() {
    let maxW = 0;
    let maxH = 0;
    let maxDpr = 0;
    for (const client of visibleClients()) {
      if (client.w > maxW) maxW = client.w;
      if (client.h > maxH) maxH = client.h;
      if (client.dpr > maxDpr) maxDpr = client.dpr;
    }
    if (!maxW || !maxH) {
      for (const client of clients.values()) {
        if (client.w > maxW) maxW = client.w;
        if (client.h > maxH) maxH = client.h;
        if (client.dpr > maxDpr) maxDpr = client.dpr;
      }
    }
    if (maxW && maxH) applyViewport(maxW, maxH, maxDpr || window.__PICK_VP__.dpr);
  }

  function updateClientMetrics(client, msg) {
    if (msg.width && msg.height) {
      client.w = Math.max(320, Math.round(Number(msg.width) || 0));
      client.h = Math.max(240, Math.round(Number(msg.height) || 0));
      if (msg.dpr) client.dpr = Math.max(0.5, Math.min(3, Number(msg.dpr) || 1));
      syncMaxViewport();
    }
  }

  function updatePlaybackState() {
    const hasVisible = visibleClients().length > 0;
    const recentlyTicked = Date.now() - lastExternalTickAt < 45;
    window.__PICK_SELF_PUMP__ = isMounting || (hasVisible && !recentlyTicked);
    if (window.__PICK_SELF_PUMP__) window.__armOffscreenPump__?.();

    if (!isReady) return;
    if (hasVisible) {
      if (activeKind === "scene" && engineInstance && engineInstance.paused) {
        engineInstance.resume();
        forceSendFrame = true;
      } else if (activeKind === "video" && videoElement.paused) {
        videoElement.play().catch(() => {});
        forceSendFrame = true;
      }
    } else if (!isMounting) {
      if (activeKind === "scene" && engineInstance && !engineInstance.paused) {
        engineInstance.pause();
      } else if (activeKind === "video" && !videoElement.paused) {
        videoElement.pause();
      }
    }
  }

  function currentSourceElement() {
    if (!isReady) return null;
    if (activeKind === "scene") {
      const canvas = engineInstance?.canvas || engineContainer.querySelector("canvas");
      return canvas && canvas.width > 0 && canvas.height > 0 ? canvas : null;
    }
    if (activeKind === "video") {
      return videoElement.readyState >= 2 && videoElement.videoWidth > 0 ? videoElement : null;
    }
    return null;
  }

  function sendFrameToClients(targetClients, force = false) {
    if (!targetClients.length || !isReady || !mountedId) return false;
    const sourceEl = currentSourceElement();
    if (!sourceEl) return false;

    if (activeKind === "scene") {
      const runtime = globalThis[RUNTIME_LINK]?.get(engineInstance);
      const stamp = runtime?.frameMeter?.last ?? performance.now();
      if (!force && !forceSendFrame && stamp === lastSentSceneStamp) return false;
      lastSentSceneStamp = stamp;
    } else if (activeKind === "video") {
      const curTime = videoElement.currentTime;
      if (!force && !forceSendFrame && Math.abs(curTime - lastSentVideoTime) < 0.0004) return false;
      lastSentVideoTime = curTime;
    }
    forceSendFrame = false;

    if (typeof VideoFrame === "function") {
      let master = null;
      try {
        master = new VideoFrame(sourceEl, { timestamp: Math.round(performance.now() * 1000) });
        for (let index = 0; index < targetClients.length; index++) {
          const outFrame = index === targetClients.length - 1 ? master : master.clone();
          if (index === targetClients.length - 1) master = null;
          try {
            targetClients[index].port.postMessage(
              { type: "frame", id: mountedId, kind: activeKind, frame: outFrame },
              [outFrame]
            );
          } catch {
            try { outFrame.close(); } catch { /* 忽略 */ }
          }
        }
        return true;
      } catch {
        if (master) { try { master.close(); } catch { /* 忽略 */ } }
        return false;
      }
    }

    createImageBitmap(sourceEl).then((bitmap) => {
      for (const client of targetClients) {
        createImageBitmap(bitmap).then((copy) => {
          try {
            client.port.postMessage({ type: "bitmap", id: mountedId, kind: activeKind, bitmap: copy }, [copy]);
          } catch {
            try { copy.close(); } catch { /* 忽略 */ }
          }
        }).catch(() => {});
      }
      bitmap.close();
    }).catch(() => {});
    return true;
  }

  window.__PICK_AFTER_TICK__ = () => {
    const targets = visibleClients();
    if (targets.length) sendFrameToClients(targets, false);
  };

  function buildPosterSig(id, tune, kind) {
    if (kind === "video") return `video|${id}`;
    const vp = window.__PICK_VP__;
    const aspect = Math.round((vp.w / Math.max(1, vp.h)) * 10);
    const props = tune.properties && typeof tune.properties === "object"
      ? JSON.stringify(Object.keys(tune.properties).sort().map((key) => [key, tune.properties[key]]))
      : "";
    return `canvas|${tune.fit}|${aspect}|${props}`;
  }

  function posterCacheKey(id) {
    return `https://prism-cache.local/poster/${encodeURIComponent(id)}`;
  }

  function capturePosterAsync(settled = true) {
    const sourceEl = currentSourceElement();
    const item = currentItem;
    const tune = currentTune;
    const kind = activeKind === "video" ? "video" : "canvas";
    if (!sourceEl || !item || item.id !== mountedId) return;
    const srcW = kind === "video" ? Number(sourceEl.videoWidth) : Number(sourceEl.width);
    const srcH = kind === "video" ? Number(sourceEl.videoHeight) : Number(sourceEl.height);
    if (!(srcW > 16 && srcH > 16)) return;

    try {
      const scale = Math.min(1, 1920 / Math.max(srcW, srcH));
      const outW = Math.max(1, Math.round(srcW * scale));
      const outH = Math.max(1, Math.round(srcH * scale));
      const snapCanvas = document.createElement("canvas");
      snapCanvas.width = outW;
      snapCanvas.height = outH;
      const ctx = snapCanvas.getContext("2d", { alpha: false });
      if (!ctx) return;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(sourceEl, 0, 0, outW, outH);
      const sig = buildPosterSig(item.id, tune, kind);

      snapCanvas.toBlob(async (blob) => {
        if (!blob) return;
        try {
          if (typeof caches !== "undefined") {
            const cache = await caches.open(POSTER_CACHE_NAME);
            await cache.put(posterCacheKey(item.id), new Response(blob, {
              headers: {
                "Content-Type": blob.type || "image/webp",
                "X-Pick-Sig": encodeURIComponent(sig),
                "X-Pick-Kind": kind,
                "X-Pick-Settled": settled ? "1" : "0"
              }
            }));
            await PickFast.trim(cache, MAX_CACHED_POSTERS);
          }
          const settings = readJSON(SETTINGS_KEY, {});
          if ((settings.activeWallpaper || "forest") === item.id) {
            const bootScale = Math.min(1, 1280 / Math.max(outW, outH));
            const saveBootDataUrl = (targetBlob) => {
              if (!targetBlob || targetBlob.size >= 520000) return;
              const reader = new FileReader();
              reader.onload = () => {
                if (typeof reader.result !== "string" || readJSON(SETTINGS_KEY, {}).activeWallpaper !== item.id || mountedId !== item.id) return;
                try {
                  localStorage.setItem("pick-active-poster", JSON.stringify({
                    v: 2, id: item.id, sig, settled, kind, dataUrl: reader.result
                  }));
                } catch { /* 忽略配额限制 */ }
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
                bootCtx.drawImage(snapCanvas, 0, 0, bootCanvas.width, bootCanvas.height);
                bootCanvas.toBlob(saveBootDataUrl, "image/webp", 0.78);
              }
            } else {
              saveBootDataUrl(blob);
            }
          }
        } catch { /* 忽略缓存异常 */ }
      }, "image/webp", 0.85);
    } catch { /* 忽略截图异常 */ }
  }

  function schedulePosterCapture(delayMs = 650) {
    clearTimeout(posterTimer);
    posterTimer = setTimeout(() => {
      if (isReady && mountedId) capturePosterAsync(true);
    }, delayMs);
  }

  async function resolveSceneSource(item, signal) {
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
          const fetched = await fetch(item.pkgURL, signal ? { signal } : undefined);
          if (!fetched.ok) throw new Error(`HTTP ${fetched.status}`);
          if ((Number(item.size) || 0) <= 250 * 1024 * 1024) {
            const clone = fetched.clone();
            cache.put(item.pkgURL, clone).then(async () => {
              const keys = await cache.keys();
              const prefix = item.pkgURL.split("?")[0];
              for (const req of keys) {
                if (req.url.startsWith(prefix) && req.url !== item.pkgURL) await cache.delete(req);
              }
              await PickFast.trim(cache, MAX_CACHED_PKGS);
            }).catch(() => {});
          }
          response = fetched;
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        const projectMeta = item.projectMeta
          ? {
              ...item.projectMeta,
              general: { ...(item.projectMeta.general || {}), properties: item.properties || {} }
            }
          : {
              type: "scene",
              title: item.title || item.name,
              general: { properties: item.properties || {} }
            };
        const baseKey = (item.projectURL || item.pkgURL).replace(/\/+$/, "");
        return { source: window.WebWallGL.bytesSource(bytes, projectMeta, baseKey), fromPkgCache: true };
      } catch (err) {
        if (err?.name === "AbortError" || signal?.aborted) throw err;
        /* 回退到 httpSource */
      }
    }
    return { source: window.WebWallGL.httpSource(item.projectURL), fromPkgCache: false };
  }

  function abortActiveFetch() {
    if (activeFetchAbort) {
      try { activeFetchAbort.abort(); } catch { /* 忽略 */ }
      activeFetchAbort = null;
    }
  }

  function cleanupCurrentEngine() {
    clearTimeout(posterTimer);
    isReady = false;
    activeKind = "";
    mountedId = "";
    lastSentSceneStamp = -1;
    lastSentVideoTime = -1;
    if (engineInstance) {
      try { engineInstance.destroy(); } catch { /* 忽略 */ }
      engineInstance = null;
    }
    engineContainer.replaceChildren();
    videoElement.pause();
    videoElement.removeAttribute("src");
    try { videoElement.load(); } catch { /* 忽略 */ }
    if (currentVideoObjectURL) {
      URL.revokeObjectURL(currentVideoObjectURL);
      currentVideoObjectURL = null;
    }
  }

  function getCurrentProperties() {
    if (activeKind === "scene" && engineInstance) {
      try { return engineInstance.getProperties() || {}; } catch { return {}; }
    }
    return {};
  }

  function getCurrentInfo() {
    if (activeKind === "scene" && engineInstance) {
      const info = engineInstance.info || {};
      return { layers: info.layerCount ?? info.layers ?? "--" };
    }
    return { layers: "--" };
  }

  function formatRenderStats() {
    if (activeKind !== "scene" || !engineInstance) return "FPS -- · 图层 -- · 显存 --";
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

  function broadcastControl(payload) {
    for (const client of clients.values()) {
      try { client.port.postMessage(payload); } catch { /* 忽略 */ }
    }
  }

  async function applyLiveTuning(nextTune = {}) {
    const merged = { ...currentTune, ...nextTune };
    const prevDpr = Number(currentTune.renderDpr);
    const prevQuality = currentTune.quality;
    currentTune = merged;
    if (!isReady) return;

    if (activeKind === "scene" && engineInstance) {
      engineInstance.setFit(merged.fit === "fill" ? "stretch" : merged.fit);
      engineInstance.setVolume(merged.sound ? 1 : 0);
      const sceneFps = softwareRendering && merged.quality === "auto" ? Math.min(Number(merged.fps), 15) : Number(merged.fps);
      engineInstance.setFps(sceneFps);
      if (merged.quality !== prevQuality) {
        engineInstance.setQuality(qualityOptions(merged.quality).quality);
      }
      if (Number(merged.renderDpr) !== prevDpr) {
        const effectiveDpr = Number(merged.renderDpr) > 0
          ? Number(merged.renderDpr)
          : Math.min(1.5, window.__PICK_VP__?.dpr || 1);
        try { await engineInstance.setRenderDpr(effectiveDpr); } catch { /* 忽略 */ }
      }
      if (merged.properties && typeof merged.properties === "object" && Object.keys(merged.properties).length) {
        engineInstance.setProperties(merged.properties);
      }
      forceSendFrame = true;
      schedulePosterCapture(420);
    } else if (activeKind === "video") {
      videoElement.muted = !merged.sound;
      videoElement.playbackRate = Number(merged.speed) || 1;
      forceSendFrame = true;
    }
  }

  async function mountWallpaper(item, tuneInput = {}, retriedWake = false) {
    abortActiveFetch();
    if (!item || !["scene", "video"].includes(item.type)) {
      cleanupCurrentEngine();
      isMounting = false;
      updatePlaybackState();
      return false;
    }

    const token = ++mountToken;
    const fetchAbort = new AbortController();
    activeFetchAbort = fetchAbort;
    cleanupCurrentEngine();
    currentItem = item;
    currentTune = { ...DEFAULT_TUNE, ...tuneInput };
    isMounting = true;
    window.__PICK_SELF_PUMP__ = true;
    broadcastControl({ type: "loading", id: item.id, stage: "fetch" });

    try {
      if (item.type === "scene") {
        const quality = qualityOptions(currentTune.quality);
        const sceneFps = softwareRendering && currentTune.quality === "auto"
          ? Math.min(Number(currentTune.fps), 15)
          : Number(currentTune.fps);
        const effectiveDpr = Number(currentTune.renderDpr) > 0
          ? Number(currentTune.renderDpr)
          : Math.min(1.5, window.__PICK_VP__?.dpr || 1);
        const buildOptions = (source) => ({
          source,
          fit: currentTune.fit === "fill" ? "stretch" : currentTune.fit,
          fps: sceneFps,
          renderDpr: effectiveDpr,
          volume: currentTune.sound ? 1 : 0,
          autoplay: true,
          autoQuality: false,
          properties: currentTune.properties || {},
          webSandbox: "strict",
          ...quality,
          mountTimeoutMs: 35000,
          onDiagnostic: (message, level) => {
            if (level === "error" || level === "warn") console.warn("Offscreen renderer:", message);
          },
          onError: (error) => {
            console.warn("Offscreen renderer error:", error);
            if (error && error.name === "ContextLostError" && mountedId === item.id) {
              mountedId = "";
              isReady = false;
              broadcastControl({
                type: "mount-error",
                id: item.id,
                message: "WebGL 上下文丢失，已自动切换渲染方式"
              });
            }
          }
        });

        const resolved = await resolveSceneSource(item, fetchAbort.signal);
        if (token !== mountToken || fetchAbort.signal.aborted) return false;
        broadcastControl({ type: "loading", id: item.id, stage: "compile" });
        let candidate = null;
        try {
          const opts = buildOptions(resolved.source);
          candidate = window.WebWallGL.createScene(engineContainer, opts);
          engineInstance = candidate;
          await candidate.__applyOptions(opts);
        } catch (firstErr) {
          if (!resolved.fromPkgCache || token !== mountToken) throw firstErr;
          candidate?.destroy();
          engineContainer.replaceChildren();
          const fallbackOpts = buildOptions(window.WebWallGL.httpSource(item.projectURL));
          candidate = window.WebWallGL.createScene(engineContainer, fallbackOpts);
          engineInstance = candidate;
          await candidate.__applyOptions(fallbackOpts);
        }
        if (token !== mountToken) {
          candidate?.destroy();
          return false;
        }
        activeKind = "scene";
        mountedId = item.id;
        isReady = true;
        isMounting = false;
        if (activeFetchAbort === fetchAbort) activeFetchAbort = null;
      } else if (item.type === "video") {
        let videoSrc = item.url || "";
        if (!videoSrc) {
          const stored = item.blob ? item : await getWallpaperFromDB(item.id);
          if (token !== mountToken) return false;
          if (!stored || (!stored.blob && !stored.url)) throw new Error("未找到本地视频资源");
          if (stored.blob) {
            currentVideoObjectURL = URL.createObjectURL(stored.blob);
            videoSrc = currentVideoObjectURL;
          } else {
            videoSrc = stored.url;
          }
        }
        if (isLocalBridgeUrl(videoSrc) || videoSrc.startsWith("blob:")) {
          videoElement.crossOrigin = "anonymous";
        } else {
          videoElement.removeAttribute("crossorigin");
        }
        videoElement.src = videoSrc;
        videoElement.muted = !currentTune.sound;
        videoElement.playbackRate = Number(currentTune.speed) || 1;
        await new Promise((resolve, reject) => {
          if (videoElement.readyState >= 2) return resolve();
          const onReady = () => { cleanup(); resolve(); };
          const onErr = () => { cleanup(); reject(new Error("视频解码失败")); };
          const timer = setTimeout(() => { cleanup(); reject(new Error("视频加载超时")); }, 15000);
          function cleanup() {
            clearTimeout(timer);
            videoElement.removeEventListener("loadeddata", onReady);
            videoElement.removeEventListener("error", onErr);
          }
          videoElement.addEventListener("loadeddata", onReady, { once: true });
          videoElement.addEventListener("error", onErr, { once: true });
          videoElement.play().catch(() => {});
        });
        if (token !== mountToken) return false;
        activeKind = "video";
        mountedId = item.id;
        isReady = true;
        isMounting = false;
      }

      forceSendFrame = true;
      const targets = visibleClients();
      if (targets.length) sendFrameToClients(targets, true);

      const existingPoster = readJSON("pick-active-poster", null);
      const wantedSig = buildPosterSig(item.id, currentTune, activeKind === "video" ? "video" : "canvas");
      if (!existingPoster || existingPoster.v !== 2 || existingPoster.id !== item.id || existingPoster.sig !== wantedSig || !existingPoster.settled) {
        if (!existingPoster || existingPoster.id !== item.id) capturePosterAsync(false);
        schedulePosterCapture(700);
      }

      broadcastControl({
        type: "ready",
        id: mountedId,
        kind: activeKind,
        properties: getCurrentProperties(),
        info: getCurrentInfo()
      });
      updatePlaybackState();
      return true;
    } catch (error) {
      if (token !== mountToken || error?.name === "AbortError") return false;
      if (activeFetchAbort === fetchAbort) activeFetchAbort = null;
      const isSteamAsset = Boolean(
        item?.steam ||
        isLocalBridgeUrl(item?.url || item?.projectURL || item?.pkgURL || "")
      );
      if (!retriedWake && isSteamAsset) {
        const woke = await requestBridgeWake();
        if (woke?.ok && token === mountToken) {
          return mountWallpaper(item, tuneInput, true);
        }
      }
      console.error("Offscreen mount failed:", error);
      isMounting = false;
      cleanupCurrentEngine();
      broadcastControl({
        type: "mount-error",
        id: item.id,
        message: String(error?.message || error)
      });
      updatePlaybackState();
      return false;
    }
  }

  async function ensureWallpaperMounted(item, tune, requestingClient) {
    if (!item || !["scene", "video"].includes(item.type)) {
      cleanupCurrentEngine();
      updatePlaybackState();
      return;
    }
    const unchanged = currentItem?.id === item.id && currentItem.type === item.type &&
      currentItem.mtime === item.mtime && currentItem.size === item.size &&
      currentItem.pkgURL === item.pkgURL && currentItem.url === item.url;
    if (isReady && mountedId === item.id && unchanged) {
      const changed = Object.entries(tune || {}).some(([k, v]) => v !== currentTune[k] &&
        (typeof v !== "object" || JSON.stringify(v) !== JSON.stringify(currentTune[k])));
      if (changed) await applyLiveTuning(tune);
      updatePlaybackState();
      if (requestingClient) {
        try {
          requestingClient.port.postMessage({
            type: "ready",
            id: mountedId,
            kind: activeKind,
            properties: getCurrentProperties(),
            info: getCurrentInfo()
          });
        } catch { /* 忽略 */ }
        if (requestingClient.visible) {
          sendFrameToClients([requestingClient], true);
          window.__flushOffscreenRaf__(performance.now());
        }
      }
      return;
    }
    if (isMounting && unchanged) {
      if (requestingClient) {
        try { requestingClient.port.postMessage({ type: "loading", id: item.id, stage: "mounting" }); } catch { /* 忽略 */ }
      }
      return;
    }
    await mountWallpaper(item, tune);
  }

  function registerClientPort(port) {
    const client = {
      id: ++clientSeq,
      port,
      visible: false,
      w: 0,
      h: 0,
      dpr: 0,
      lastActiveAt: Date.now()
    };
    clients.set(client.id, client);

    port.onmessage = async (event) => {
      const msg = event.data;
      if (!msg) return;
      client.lastActiveAt = Date.now();

      switch (msg.type) {
        case "attach": {
          client.visible = Boolean(msg.visible);
          updateClientMetrics(client, msg);
          await ensureWallpaperMounted(msg.item, msg.tune, client);
          break;
        }
        case "tick": {
          const becameVisible = !client.visible;
          client.visible = true;
          lastExternalTickAt = Date.now();
          if (msg.width && msg.height) updateClientMetrics(client, msg);
          else if (becameVisible) syncMaxViewport();
          if (!isReady && !isMounting && currentItem && ["scene", "video"].includes(currentItem.type)) {
            mountWallpaper(currentItem, currentTune);
            break;
          }
          if (activeKind === "scene" && engineInstance && Number.isFinite(msg.u) && Number.isFinite(msg.v)) {
            engineInstance.pushPointer(msg.u, msg.v, msg.buttons || 0);
          }
          if ((activeKind === "scene" && engineInstance?.paused) || (activeKind === "video" && videoElement.paused)) {
            updatePlaybackState();
          }
          if (activeKind === "video") {
            if (Date.now() - (client.timeSent || 0) >= 200 && Number.isFinite(videoElement.duration)) {
              client.timeSent = Date.now();
              port.postMessage({ type: "time", id: mountedId, time: videoElement.currentTime, duration: videoElement.duration });
            }
            const targets = visibleClients();
            const sent = targets.length ? sendFrameToClients(targets, false) : false;
            if (!sent) {
              try { port.postMessage({ type: "noop" }); } catch { /* 忽略 */ }
            }
          } else {
            const prevStamp = lastSentSceneStamp;
            window.__flushOffscreenRaf__(performance.now());
            if (lastSentSceneStamp === prevStamp) {
              try { port.postMessage({ type: "noop" }); } catch { /* 忽略 */ }
            }
          }
          if (msg.wantStats) {
            try { port.postMessage({ type: "stats", statsText: formatRenderStats() }); } catch { /* 忽略 */ }
          }
          break;
        }
        case "pointer": {
          if (activeKind === "scene" && engineInstance && Number.isFinite(msg.u) && Number.isFinite(msg.v)) {
            engineInstance.pushPointer(msg.u, msg.v, msg.buttons || 0);
          }
          break;
        }
        case "pointer-leave": {
          engineInstance?.pointerLeave?.();
          break;
        }
        case "visibility": {
          client.visible = Boolean(msg.visible);
          if (msg.width && msg.height) updateClientMetrics(client, msg);
          else syncMaxViewport();
          if (client.visible && !isReady && !isMounting && currentItem && ["scene", "video"].includes(currentItem.type)) {
            mountWallpaper(currentItem, currentTune);
            break;
          }
          updatePlaybackState();
          if (client.visible && isReady) {
            sendFrameToClients([client], true);
            window.__flushOffscreenRaf__(performance.now());
          }
          break;
        }
        case "resize": {
          updateClientMetrics(client, msg);
          if (isReady) window.__flushOffscreenRaf__(performance.now());
          break;
        }
        case "seek": {
          if (msg.id === mountedId && activeKind === "video" && Number.isFinite(videoElement.duration) && Number.isFinite(msg.time)) {
            videoElement.currentTime = Math.max(0, Math.min(videoElement.duration, msg.time));
            forceSendFrame = true;
          }
          break;
        }
        case "apply": {
          client.visible = Boolean(msg.visible);
          updateClientMetrics(client, msg);
          for (const other of clients.values()) {
            if (other.id !== client.id && msg.item?.id) {
              try { other.port.postMessage({ type: "sync-active", id: msg.item.id }); } catch { /* 忽略 */ }
            }
          }
          await ensureWallpaperMounted(msg.item, msg.tune, client);
          break;
        }
        case "tune": {
          if (msg.id === mountedId) await applyLiveTuning(msg.tune);
          break;
        }
        case "property": {
          if (msg.id === mountedId && activeKind === "scene" && engineInstance) {
            engineInstance.setProperties({ [msg.key]: msg.value });
            currentTune = {
              ...currentTune,
              properties: { ...(currentTune.properties || {}), [msg.key]: msg.value }
            };
            forceSendFrame = true;
            window.__flushOffscreenRaf__(performance.now());
            schedulePosterCapture(420);
          }
          break;
        }
        case "stop": {
          mountToken++;
          abortActiveFetch();
          isMounting = false;
          cleanupCurrentEngine();
          updatePlaybackState();
          break;
        }
        case "detach": {
          clients.delete(client.id);
          try { port.close(); } catch { /* 忽略 */ }
          syncMaxViewport();
          updatePlaybackState();
          break;
        }
      }
    };

    port.start();
    try {
      port.postMessage({
        type: "hello",
        mountedId,
        kind: activeKind,
        ready: isReady
      });
    } catch { /* 忽略 */ }
  }

  try {
    const hub = new SharedWorker("hub-worker.js");
    hub.port.onmessage = (event) => {
      if (event.data?.type === "client-port" && event.ports?.[0]) {
        registerClientPort(event.ports[0]);
      }
    };
    hub.port.start();
    hub.port.postMessage({ role: "renderer" });
  } catch (error) {
    console.warn("SharedWorker unavailable in offscreen, falling back to ServiceWorker channel:", error);
  }

  if (navigator.serviceWorker) {
    navigator.serviceWorker.addEventListener("message", (event) => {
      if (event.data?.type === "client-port" && event.ports?.[0]) {
        registerClientPort(event.ports[0]);
      }
    });
  }

  setInterval(() => {
    const now = Date.now();
    let changed = false;
    for (const [id, client] of clients) {
      if (client.visible && now - client.lastActiveAt > 1600) {
        client.visible = false;
        changed = true;
      } else if (!client.visible && now - client.lastActiveAt > 600000) {
        clients.delete(id);
        try { client.port.close(); } catch { /* 忽略 */ }
      }
    }
    if (changed) {
      syncMaxViewport();
      updatePlaybackState();
    }
  }, 1000);

  async function fetchBridgeCatalog() {
    for (const base of [BRIDGE_PRIMARY, BRIDGE_FALLBACK]) {
      try {
        const resp = await fetch(`${base}/api/wallpapers`, { cache: "no-store" });
        if (resp.ok) {
          const data = await resp.json();
          if (data?.ok && Array.isArray(data.wallpapers)) return data.wallpapers;
        }
      } catch { /* 尝试下一个端口 */ }
    }
    const woke = await requestBridgeWake();
    if (woke?.ok) {
      try {
        const resp = await fetch(`${BRIDGE_PRIMARY}/api/wallpapers`, { cache: "no-store" });
        if (resp.ok) {
          const data = await resp.json();
          if (data?.ok && Array.isArray(data.wallpapers)) return data.wallpapers;
        }
      } catch { /* 忽略 */ }
    }
    return null;
  }

  async function bootPrewarm() {
    const settings = readJSON(SETTINGS_KEY, {});
    const activeId = settings.activeWallpaper || "forest";
    if (["forest", "aurora", "sunset", "ocean"].includes(activeId)) return;

    const tune = {};
    for (const key of TUNING_KEYS) tune[key] = settings[key] ?? DEFAULT_TUNE[key];
    Object.assign(tune, (settings.wallpaperOverrides && settings.wallpaperOverrides[activeId]) || {});

    let catalog = readJSON(CATALOG_KEY, []);
    if (!Array.isArray(catalog) || catalog.some((item) => !isLocalBridgeUrl(item?.projectURL || item?.url || ""))) {
      catalog = [];
    }
    let item = catalog.find((entry) => entry.id === activeId) || null;

    if (!item && String(activeId).startsWith("steam-")) {
      const fresh = await fetchBridgeCatalog();
      if (fresh) {
        catalog = fresh;
        try { localStorage.setItem(CATALOG_KEY, JSON.stringify(catalog)); } catch { /* 忽略 */ }
        item = catalog.find((entry) => entry.id === activeId) || null;
      }
    }
    if (!item && !String(activeId).startsWith("steam-")) {
      item = await getWallpaperFromDB(activeId);
    }

    if (item && !item.isolated && !(item.type === "scene" && (tune.spectrum || tune.mediaInfo)) && ["scene", "video"].includes(item.type) && !mountedId && !isMounting) {
      await mountWallpaper(item, tune);
    }
  }

  bootPrewarm();
})();
