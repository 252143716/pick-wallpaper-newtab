"use strict";
// Privileged page. A private MessagePort limits replies from wallpaper code to
// rendering status, Esc, and a small preference object for its own project.
window.PickInteractive = (() => {
  const ALLOWED_BASES = ["http://127.0.0.1:43198", "http://127.0.0.1:43197"];
  let defaultBase = ALLOWED_BASES[0];
  const emptyMedia = { hasMedia: false, title: "", artist: "", album: "", albumArtist: "", position: 0, duration: 0, state: 0 };
  const emptyAudio = () => new Float32Array(128);

  function normalizeBase(url) {
    const clean = String(url || "").trim().replace(/\/+$/, "");
    return ALLOWED_BASES.includes(clean) ? clean : defaultBase;
  }

  function rewriteBridgeUrl(url, targetBase) {
    if (typeof url !== "string" || !url) return url;
    for (const allowed of ALLOWED_BASES) {
      if (url === allowed || url.startsWith(allowed + "/")) {
        return targetBase + url.slice(allowed.length);
      }
    }
    return url;
  }

  function normalizeItemForBase(item, base) {
    if (!item || typeof item !== "object") return item;
    return {
      ...item,
      url: rewriteBridgeUrl(item.url, base),
      projectURL: rewriteBridgeUrl(item.projectURL, base),
      pkgURL: rewriteBridgeUrl(item.pkgURL, base),
      previewURL: rewriteBridgeUrl(item.previewURL, base)
    };
  }

  function resolveItemBase(item, actions) {
    if (actions?.base) return normalizeBase(actions.base);
    if (typeof window !== "undefined" && typeof window.PrismWallpaper?.getBridgeBase === "function") {
      return normalizeBase(window.PrismWallpaper.getBridgeBase());
    }
    const ref = item?.projectURL || item?.url || item?.pkgURL || "";
    try {
      const origin = new URL(ref).origin;
      if (ALLOWED_BASES.includes(origin)) return origin;
    } catch { /* 忽略 */ }
    return defaultBase;
  }

  function setBase(url) {
    defaultBase = normalizeBase(url);
    return defaultBase;
  }

  function getBase() {
    return defaultBase;
  }

  function mount(rawItem, host, tune, actions) {
    const base = resolveItemBase(rawItem, actions);
    const item = normalizeItemForBase(rawItem, base);
    const web = item.type === "web";
    const key = "prism-web-state-" + item.id;
    const frame = document.createElement("iframe");
    frame.sandbox = "allow-scripts";
    frame.title = item.name;
    frame.allow = "autoplay";
    frame.referrerPolicy = "no-referrer";
    frame.style.background = web ? "transparent" : "#0b1320";
    frame.style.colorScheme = "dark";
    frame.src = web
      ? item.projectURL + (item.webEntry || "index.html") + "?pick=web&v=" + item.mtime
      : base + "/runtime/scene.html?v=201";
    if (web) {
      try { frame.name = localStorage.getItem(key) || "{}"; } catch { /* 忽略 */ }
    }
    let port;
    let ready = false;
    let closed = false;
    let paused = document.hidden;
    let initial = true;
    const streams = new Map();
    const send = (type, props = {}) => { if (!closed) port?.postMessage({ type, ...props }); };

    function webProps(values, all = false) {
      const pairs = [];
      for (const [k, def] of Object.entries(item.properties || {})) {
        if (!def || (!all && !(k in values))) continue;
        pairs.push([k, { ...def, value: values[k] ?? def.value ?? def.default ?? "" }]);
      }
      return Object.fromEntries(pairs);
    }

    function syncStreams() {
      for (const kind of ["audio", "media"]) {
        const enable = kind === "audio" ? tune.spectrum : tune.mediaInfo;
        const running = streams.get(kind);
        if (ready && !closed && !paused && enable) {
          if (!running) {
            const controller = new AbortController();
            streams.set(kind, controller);
            stream(kind, controller.signal);
          }
        } else if (running) {
          running.abort();
          streams.delete(kind);
          send(kind, kind === "audio" ? { values: emptyAudio() } : { value: emptyMedia });
        }
      }
    }

    async function stream(kind, signal) {
      let failures = 0;
      while (!signal.aborted) {
        let forbidden = false;
        try {
          const streamBase = typeof window.PrismWallpaper?.getBridgeBase === "function"
            ? normalizeBase(window.PrismWallpaper.getBridgeBase())
            : base;
          // 43197 is read-only fallback and rejects Pick's origin for /api/audio & /api/media
          if (streamBase === ALLOWED_BASES[1]) {
            actions.status?.(kind, false);
            return;
          }
          const resp = await fetch(streamBase + "/api/" + kind, {
            method: "POST",
            signal,
            headers: { "X-Pick-Wallpaper": "1" },
            cache: "no-store"
          });
          if (resp.status === 403) { forbidden = true; throw Error("HTTP 403"); }
          if (!resp.ok) throw Error("HTTP " + resp.status);
          const reader = resp.body.getReader();
          const decoder = new TextDecoder();
          const bins = emptyAudio();
          let offset = 0;
          let line = "";
          let active = false;
          while (!signal.aborted) {
            const { done, value } = await reader.read();
            if (done || signal.aborted) break;
            if (!active) { active = true; failures = 0; actions.status?.(kind, true); }
            if (kind === "audio") {
              for (const byte of value) {
                bins[offset++] = byte / 255;
                if (offset === 128) { send("audio", { values: bins }); offset = 0; }
              }
            } else {
              line += decoder.decode(value, { stream: true });
              const lines = line.split("\n");
              line = lines.pop();
              for (const row of lines) {
                if (row.trim()) send("media", { value: { ...emptyMedia, ...JSON.parse(row) } });
              }
            }
          }
        } catch { /* Playback device/bridge can change while a tab is open. */ }
        if (signal.aborted) return;
        actions.status?.(kind, false);
        send(kind, kind === "audio" ? { values: emptyAudio() } : { value: emptyMedia });
        if (forbidden) return;
        if (++failures === 2) actions.wake?.();
        await new Promise((resolve) => setTimeout(resolve, Math.min(15000, 600 * 2 ** Math.min(5, failures))));
      }
    }

    function connect(e) {
      if (e.source !== frame.contentWindow || e.data !== "pick-runtime" || closed || port) return;
      const channel = new MessageChannel();
      port = channel.port1;
      port.onmessage = ({ data: m }) => {
        if (closed || !m) return;
        switch (m.type) {
          case "init":
            if (!initial) break;
            initial = false;
            send("init", {
              tune,
              paused,
              item: web ? undefined : item,
              props: web ? webProps(tune.properties || {}, true) : undefined
            });
            break;
          case "ready":
            if (ready) break;
            ready = true;
            clearTimeout(timer);
            actions.ready?.(m.properties || tune.properties || {});
            syncStreams();
            break;
          case "escape": actions.escape?.(); break;
          case "error": actions.error?.(m.message || "互动壁纸初始化异常"); break;
          case "stats":
            api.stats = { fps: Number(m.fps) || 0 };
            api.info = { layerCount: Number(m.layers) || 0 };
            break;
          case "prefs":
            if (web && typeof m.json === "string" && m.json.length <= 131072) {
              try {
                const data = JSON.parse(m.json);
                if (data && Object.getPrototypeOf(data) === Object.prototype && Object.values(data).every((v) => typeof v === "string")) {
                  localStorage.setItem(key, m.json);
                }
              } catch { /* 忽略 */ }
            }
            break;
        }
      };
      frame.contentWindow.postMessage("pick-connect", "*", [channel.port2]);
    }

    const timer = setTimeout(() => { if (!ready && !closed) actions.error?.("互动壁纸加载超时"); }, web ? 20000 : 50000);
    window.addEventListener("message", connect);
    host.append(frame);

    const api = {
      interactive: true,
      setProperties(props) { send("props", { props: web ? webProps(props) : props }); },
      tune(next) { tune = next; send("tune", { tune }); syncStreams(); },
      pause() { paused = true; syncStreams(); send("paused", { value: true }); },
      resume() { paused = false; syncStreams(); send("paused", { value: false }); },
      pushPointer(u, v, buttons) { if (!web) send("pointer", { u, v, buttons }); },
      pointerLeave() { if (!web) send("leave"); },
      refreshStats() { if (!web) send("stats"); },
      destroy() {
        closed = true;
        clearTimeout(timer);
        syncStreams();
        window.removeEventListener("message", connect);
        port?.close();
        frame.remove();
      }
    };
    return api;
  }

  return { mount, setBase, getBase };
})();
