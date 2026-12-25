"use strict";

(() => {
  const WEATHER_CACHE_KEY = "prism-weather-cache-v1";
  const WEEKDAYS_ZH = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];

  const CITY_PRESETS = [
    { name: "北京", lat: 39.9042, lon: 116.4074 },
    { name: "上海", lat: 31.2304, lon: 121.4737 },
    { name: "广州", lat: 23.1291, lon: 113.2644 },
    { name: "深圳", lat: 22.5431, lon: 114.0579 },
    { name: "杭州", lat: 30.2741, lon: 120.1551 },
    { name: "成都", lat: 30.5728, lon: 104.0668 },
    { name: "武汉", lat: 30.5928, lon: 114.3055 },
    { name: "南京", lat: 32.0603, lon: 118.7969 },
    { name: "西安", lat: 34.3416, lon: 108.9398 },
    { name: "重庆", lat: 29.5630, lon: 106.5516 }
  ];

  const MUSIC_PLATFORMS = [
    { id: "netease", name: "网易云音乐", searchUrl: (q) => `https://music.163.com/#/search/m/?s=${encodeURIComponent(q)}&type=1` },
    { id: "qq", name: "QQ 音乐", searchUrl: (q) => `https://y.qq.com/n/ryqq/search?w=${encodeURIComponent(q)}&t=song` },
    { id: "kugou", name: "酷狗音乐", searchUrl: (q) => `https://www.kugou.com/yy/html/search.html#searchType=song&searchKeyWord=${encodeURIComponent(q)}` },
    { id: "bilibili", name: "B站音乐", searchUrl: (q) => `https://search.bilibili.com/all?keyword=${encodeURIComponent(q)}` }
  ];

  const PLAY_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>';
  const PAUSE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>';
  const CLOSE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>';

  function wmoToInfo(code) {
    const c = Number(code);
    if (c === 0) return { desc: "晴朗", icon: "☀️" };
    if (c === 1) return { desc: "晴间少云", icon: "🌤️" };
    if (c === 2) return { desc: "多云", icon: "⛅" };
    if (c === 3) return { desc: "阴天", icon: "☁️" };
    if (c === 45 || c === 48) return { desc: "雾", icon: "🌫️" };
    if (c >= 51 && c <= 57) return { desc: "毛毛雨", icon: "🌦️" };
    if (c >= 61 && c <= 65) return { desc: c >= 65 ? "大雨" : c >= 63 ? "中雨" : "小雨", icon: "🌧️" };
    if (c === 66 || c === 67) return { desc: "冻雨", icon: "🌧️" };
    if (c >= 71 && c <= 77) return { desc: c >= 75 ? "大雪" : "小雪", icon: "❄️" };
    if (c >= 80 && c <= 82) return { desc: "阵雨", icon: "🌦️" };
    if (c >= 85 && c <= 86) return { desc: "阵雪", icon: "🌨️" };
    if (c >= 95) return { desc: "雷阵雨", icon: "⛈️" };
    return { desc: "多云", icon: "⛅" };
  }

  function escapeHtml(str) {
    return String(str || "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    }[ch]));
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  function safeExternalUrl(url) {
    if (typeof url !== "string") return "";
    try {
      const u = new URL(url.trim());
      return (u.protocol === "http:" || u.protocol === "https:") ? u.href : "";
    } catch {
      return "";
    }
  }

  function getStore() {
    return window.PrismStore || null;
  }

  function toast(msg, ms = 2200) {
    window.PrismDesktop?.showToast?.(msg, ms);
  }

  function persistDesktop() {
    const store = getStore();
    if (!store) return;
    if (typeof store.saveDesktop === "function") store.saveDesktop();
    else if (typeof store.save === "function") store.save();
  }

  function updateSettings(patch) {
    const store = getStore();
    if (!store) return;
    if (typeof store.updateSettings === "function") {
      store.updateSettings(patch);
    } else if (store.settings) {
      Object.assign(store.settings, patch);
      if (typeof store.saveSettings === "function") store.saveSettings();
      else if (typeof store.save === "function") store.save();
      store.applyThemeVars?.();
      store.emit?.("settings-changed", store.settings);
    }
  }

  // ==================== CLOCK & AUTO-REFRESH WEATHER ====================
  let clockTimer = null;
  let lastClockText = "";
  let lastDateText = "";
  let weatherData = null;
  let weatherFetching = false;
  let weatherAbort = null;
  let weatherModalBuilt = false;

  function getConfiguredCity() {
    const city = getStore()?.settings?.weatherCity;
    if (city && typeof city.lat === "number" && typeof city.lon === "number") return city;
    return CITY_PRESETS[0];
  }

  function readWeatherCache() {
    try {
      const raw = localStorage.getItem(WEATHER_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }

  function writeWeatherCache(data) {
    try {
      localStorage.setItem(WEATHER_CACHE_KEY, JSON.stringify(data));
    } catch {
      // ignore quota errors
    }
  }

  function updateClock() {
    const timeEl = document.getElementById("clockTime");
    const dateEl = document.getElementById("clockDate");
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, "0");
    const mm = String(now.getMinutes()).padStart(2, "0");
    const ss = String(now.getSeconds()).padStart(2, "0");
    const showSec = Boolean(getStore()?.settings?.clockSeconds);
    const nextTime = showSec ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`;
    const nextDate = `${now.getMonth() + 1}月${now.getDate()}日 · ${WEEKDAYS_ZH[now.getDay()]}`;
    if (timeEl && nextTime !== lastClockText) {
      lastClockText = nextTime;
      timeEl.textContent = nextTime;
    }
    if (dateEl && nextDate !== lastDateText) {
      lastDateText = nextDate;
      dateEl.textContent = nextDate;
    }
  }

  function startClock() {
    updateClock();
    clearInterval(clockTimer);
    if (document.hidden) return;
    clockTimer = setInterval(() => {
      if (!document.hidden) updateClock();
    }, 1000);
  }

  function renderWeatherBadge() {
    const badge = document.getElementById("weatherBadge");
    if (!badge) return;
    const city = getConfiguredCity();
    const d = weatherData;
    const icon = d?.icon || "⛅";
    const temp = typeof d?.temp === "number" ? `${Math.round(d.temp)}°` : "--°";
    const desc = d?.desc || (weatherFetching ? "更新中…" : "实时天气");
    const cityName = d?.city || city.name;
    const updatedLabel = d?.updatedAt
      ? new Date(d.updatedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
      : "";
    const statusText = weatherFetching
      ? "正在在线同步…"
      : (updatedLabel ? `${desc} · ${updatedLabel}` : desc);

    const iconEl = badge.querySelector("[data-weather-icon]");
    const tempEl = badge.querySelector("[data-weather-temp]");
    const cityEl = badge.querySelector("[data-weather-city]");
    const statusEl = badge.querySelector("[data-weather-status]");
    const refreshBtn = badge.querySelector("[data-weather-refresh]");

    if (iconEl && tempEl && cityEl && statusEl) {
      iconEl.textContent = icon;
      tempEl.textContent = temp;
      cityEl.textContent = cityName;
      statusEl.textContent = statusText;
      if (refreshBtn) refreshBtn.classList.toggle("is-loading", weatherFetching);
    } else {
      badge.innerHTML = `
        <span class="weather-badge__icon" data-weather-icon aria-hidden="true">${escapeHtml(icon)}</span>
        <span class="weather-badge__temp" data-weather-temp>${escapeHtml(temp)}</span>
        <div class="weather-badge__meta">
          <span class="weather-badge__city" data-weather-city>${escapeHtml(cityName)}</span>
          <span class="weather-badge__status" data-weather-status>${escapeHtml(statusText)}</span>
        </div>
      `;
    }

    badge.title = `${cityName} ${temp} ${desc}${d?.humidity != null ? ` · 湿度 ${d.humidity}%` : ""}${d?.wind != null ? ` · 风速 ${d.wind} km/h` : ""}`;
    renderWeatherModalSummary();
  }

  async function refreshWeather({ manual = false } = {}) {
    const city = getConfiguredCity();
    if (weatherAbort) {
      weatherAbort.abort();
      weatherAbort = null;
    }
    weatherFetching = true;
    renderWeatherBadge();

    const ctrl = new AbortController();
    weatherAbort = ctrl;
    const timeoutId = setTimeout(() => ctrl.abort(), 8000);

    try {
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(city.lat)}&longitude=${encodeURIComponent(city.lon)}&current=temperature_2m,weather_code,relative_humidity_2m,wind_speed_10m&timezone=auto`;
      const res = await fetch(url, { signal: ctrl.signal, cache: "no-store", credentials: "omit" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const cur = json?.current;
      if (!cur || typeof cur.temperature_2m !== "number") throw new Error("天气数据格式异常");
      const info = wmoToInfo(cur.weather_code);
      weatherData = {
        city: city.name,
        lat: city.lat,
        lon: city.lon,
        temp: cur.temperature_2m,
        code: cur.weather_code,
        humidity: cur.relative_humidity_2m ?? null,
        wind: cur.wind_speed_10m ?? null,
        desc: info.desc,
        icon: info.icon,
        updatedAt: Date.now()
      };
      writeWeatherCache(weatherData);
      if (manual) toast(`${city.name}天气已更新：${Math.round(weatherData.temp)}°C ${weatherData.desc}`, 1800);
    } catch (err) {
      if (manual && err?.name !== "AbortError") {
        toast("在线天气获取失败，已保留上次缓存", 2200);
      }
    } finally {
      clearTimeout(timeoutId);
      if (weatherAbort === ctrl) weatherAbort = null;
      weatherFetching = false;
      renderWeatherBadge();
    }
  }

  function renderWeatherModalSummary() {
    const el = document.getElementById("weatherModalSummary");
    if (!el) return;
    const city = getConfiguredCity();
    const d = weatherData;
    const temp = typeof d?.temp === "number" ? `${Math.round(d.temp)}°C` : "--°C";
    const updated = d?.updatedAt
      ? new Date(d.updatedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })
      : "尚未刷新";

    el.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 14px;border-radius:14px;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.16)">
        <div style="display:flex;align-items:center;gap:12px">
          <span style="font-size:34px;line-height:1">${escapeHtml(d?.icon || "⛅")}</span>
          <div>
            <div style="font-size:20px;font-weight:600">${escapeHtml(temp)} <span style="font-size:13px;font-weight:400;opacity:.85">${escapeHtml(d?.desc || "--")}</span></div>
            <div style="font-size:12px;color:var(--text-secondary);margin-top:2px">${escapeHtml(city.name)} · 湿度 ${d?.humidity != null ? `${d.humidity}%` : "--"} · 风速 ${d?.wind != null ? `${d.wind} km/h` : "--"}</div>
            <div style="font-size:11px;color:var(--text-muted);margin-top:2px">每次打开新标签页自动在线更新 · 上次更新：${escapeHtml(updated)}</div>
          </div>
        </div>
        <button type="button" class="prism-btn prism-btn--primary" id="weatherModalRefreshBtn">${weatherFetching ? "刷新中…" : "立即刷新"}</button>
      </div>
    `;
    const btn = document.getElementById("weatherModalRefreshBtn");
    if (btn) btn.onclick = () => refreshWeather({ manual: true });
  }

  function buildWeatherModal() {
    const modal = document.getElementById("weatherModal");
    if (!modal || weatherModalBuilt) return;
    weatherModalBuilt = true;

    const curCityName = getConfiguredCity().name;
    const presetButtons = CITY_PRESETS.map((c, idx) =>
      `<button type="button" class="prism-chip${c.name === curCityName ? " is-active" : ""}" data-city-preset="${idx}">${escapeHtml(c.name)}</button>`
    ).join("");

    modal.innerHTML = `
      <div class="prism-modal__panel">
        <header class="prism-modal__header">
          <div>
            <h3>实时天气与城市</h3>
            <div style="font-size:11px;color:var(--text-muted);margin-top:2px">每次打开新标签页自动刷新在线天气</div>
          </div>
          <button type="button" class="glass-icon-btn" data-modal-close="weather" aria-label="关闭">${CLOSE_SVG}</button>
        </header>
        <div class="prism-modal__body">
          <div id="weatherModalSummary"></div>
          <div style="display:flex;gap:8px;align-items:center">
            <input id="weatherCityInput" type="search" placeholder="搜索城市名（如 苏州、青岛、东京、London）…" autocomplete="off">
            <button type="button" class="prism-btn prism-btn--primary" id="weatherCitySearchBtn">搜索</button>
          </div>
          <div id="weatherCityResults" class="music-track-list"></div>
          <div style="display:flex;flex-direction:column;gap:8px">
            <div style="font-size:12px;color:var(--prism-cyan);font-weight:600">常用城市速选</div>
            <div class="prism-chips" id="weatherCityPresets">${presetButtons}</div>
          </div>
        </div>
      </div>
    `;

    modal.addEventListener("click", (e) => {
      if (e.target === modal || e.target.closest('[data-modal-close="weather"]')) {
        closeWeatherModal();
        return;
      }
      const presetBtn = e.target.closest("[data-city-preset]");
      if (presetBtn) {
        const city = CITY_PRESETS[Number(presetBtn.dataset.cityPreset)];
        if (city) {
          selectWeatherCity(city);
          modal.querySelectorAll("[data-city-preset]").forEach((b) =>
            b.classList.toggle("is-active", b === presetBtn)
          );
        }
      }
    });

    const cityInput = document.getElementById("weatherCityInput");
    const searchBtn = document.getElementById("weatherCitySearchBtn");
    const runCitySearch = async () => {
      const q = (cityInput?.value || "").trim();
      const box = document.getElementById("weatherCityResults");
      if (!q || !box) return;
      box.innerHTML = '<div style="font-size:12px;color:var(--text-muted);padding:6px">正在搜索城市…</div>';
      try {
        const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=zh`, { credentials: "omit" });
        const json = await res.json();
        const list = Array.isArray(json?.results) ? json.results : [];
        if (!list.length) {
          box.innerHTML = '<div style="font-size:12px;color:var(--text-muted);padding:6px">未找到匹配城市，请尝试更短或英文名称</div>';
          return;
        }
        box.innerHTML = "";
        list.forEach((loc) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "music-track-row";
          btn.style.cursor = "pointer";
          btn.style.width = "100%";
          btn.style.textAlign = "left";
          const region = [loc.admin1, loc.country].filter(Boolean).join(" · ");
          btn.innerHTML = `<div class="music-track-row__info"><div class="music-track-row__title">${escapeHtml(loc.name)}</div><div class="music-track-row__sub">${escapeHtml(region)}</div></div><span class="prism-btn prism-btn--sm prism-btn--primary">切换</span>`;
          btn.addEventListener("click", () => {
            selectWeatherCity({ name: loc.name, lat: Number(loc.latitude), lon: Number(loc.longitude) });
          });
          box.appendChild(btn);
        });
      } catch {
        box.innerHTML = '<div style="font-size:12px;color:var(--text-muted);padding:6px">城市搜索失败，请检查网络或使用下方常用城市</div>';
      }
    };

    searchBtn?.addEventListener("click", runCitySearch);
    cityInput?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        runCitySearch();
      }
    });
  }

  function selectWeatherCity(city) {
    updateSettings({ weatherCity: { name: city.name, lat: city.lat, lon: city.lon } });
    weatherData = { ...(weatherData || {}), city: city.name, lat: city.lat, lon: city.lon };
    renderWeatherBadge();
    refreshWeather({ manual: true });
  }

  function openWeatherModal() {
    buildWeatherModal();
    renderWeatherModalSummary();
    const modal = document.getElementById("weatherModal");
    if (modal) modal.hidden = false;
  }

  function closeWeatherModal() {
    const modal = document.getElementById("weatherModal");
    if (modal) modal.hidden = true;
  }

  function initClockAndWeather() {
    // 1. Immediately paint cached weather at 0ms so first paint never flashes empty
    const cached = readWeatherCache();
    if (cached) weatherData = cached;
    startClock();
    renderWeatherBadge();

    const badge = document.getElementById("weatherBadge");
    if (badge) {
      badge.addEventListener("click", (e) => {
        if (e.target.closest("[data-weather-refresh]")) {
          e.stopPropagation();
          refreshWeather({ manual: true });
          return;
        }
        openWeatherModal();
      });
      badge.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openWeatherModal();
        }
      });
    }

    // 2. Auto-refresh online on EVERY new tab open (non-blocking after first paint)
    requestAnimationFrame(() => {
      setTimeout(() => {
        refreshWeather({ manual: false });
      }, 60);
    });
  }

  // ==================== MUSIC PLAYER (SMTC + PLATFORM SEARCH + PLAYLIST IMPORT) ====================
  const audioEl = typeof Audio !== "undefined" ? new Audio() : null;
  if (audioEl) audioEl.preload = "none";

  let musicMode = "smtc"; // "smtc" | "queue"
  let smtcState = { hasMedia: false, title: "", artist: "", album: "", state: 0, position: 0, duration: 0 };
  let smtcAbort = null;
  let smtcReconnectTimer = null;
  let smtcConnected = false;

  let queueIndex = -1;
  let audioPlaying = false;
  let musicModalBuilt = false;
  let searchPlatform = "netease";
  let neteaseUserPlaylists = [];

  function getMusicQueue() {
    const desktop = getStore()?.desktop;
    if (!desktop) return [];
    if (!Array.isArray(desktop.musicQueue)) desktop.musicQueue = [];
    return desktop.musicQueue;
  }

  function getMusicPlaylists() {
    const desktop = getStore()?.desktop;
    if (!desktop) return [];
    if (!Array.isArray(desktop.musicPlaylists)) desktop.musicPlaylists = [];
    return desktop.musicPlaylists;
  }

  function platformLabel(id) {
    return MUSIC_PLATFORMS.find((p) => p.id === id)?.name || id || "本地";
  }

  function syncMusicVisibility() {
    const widget = document.getElementById("widgetMusic");
    if (!widget) return;
    const enabled = getStore()?.settings?.musicEnabled !== false;
    const hiddenByUser = Boolean(getStore()?.desktop?.widgets?.music?.hidden);
    const shouldHide = !enabled || hiddenByUser;
    widget.hidden = shouldHide;
    widget.classList.toggle("is-hidden-widget", shouldHide);
    if (!enabled) {
      disconnectSMTC();
    } else if (musicMode === "smtc" && !document.hidden) {
      connectSMTC();
    }
  }

  function renderMusicWidget() {
    const disc = document.getElementById("musicDisc");
    const discArt = disc?.querySelector(".music-disc__art");
    const titleEl = document.getElementById("musicTitle");
    const artistEl = document.getElementById("musicArtist");
    const fillEl = document.getElementById("musicProgressFill");
    const timeEl = document.getElementById("musicTime");
    const playBtn = document.getElementById("musicPlayPause");

    let title = "音乐";
    let artist = "搜歌 / 歌单 / 系统媒体同步";
    let playing = false;
    let pos = 0;
    let dur = 0;
    let cover = "";

    if (musicMode === "queue") {
      const q = getMusicQueue();
      const track = q[queueIndex] || q[0] || null;
      if (track) {
        title = track.title || "未知曲目";
        artist = `${track.artist || "未知歌手"}${track.platform ? ` · ${platformLabel(track.platform)}` : ""}`;
        playing = audioPlaying;
        pos = audioEl?.currentTime || 0;
        dur = (Number.isFinite(audioEl?.duration) && audioEl.duration > 0) ? audioEl.duration : (track.duration || 0);
        cover = track.cover || "";
      } else {
        artist = "队列为空 · 点击右上角搜歌或导入歌单";
      }
    } else if (smtcState.hasMedia) {
      title = smtcState.title || "系统媒体播放中";
      artist = smtcState.artist || smtcState.album || "Windows 媒体会话 (SMTC)";
      playing = smtcState.state === 1;
      pos = smtcState.position || 0;
      dur = smtcState.duration || 0;
    }

    if (titleEl) titleEl.textContent = title;
    if (artistEl) artistEl.textContent = artist;
    if (disc) {
      disc.classList.toggle("is-playing", playing);
      disc.classList.toggle("is-spinning", playing);
      const safeCover = safeExternalUrl(cover);
      if (discArt) {
        discArt.style.backgroundImage = safeCover ? `url("${safeCover}")` : "";
      } else {
        disc.style.backgroundImage = safeCover ? `url("${safeCover}")` : "";
      }
    }
    const ratio = dur > 0 ? Math.max(0, Math.min(100, (pos / dur) * 100)) : 0;
    if (fillEl) fillEl.style.width = `${ratio.toFixed(1)}%`;
    if (timeEl) timeEl.textContent = dur > 0 ? `${formatDuration(pos)} / ${formatDuration(dur)}` : (musicMode === "smtc" ? "SMTC" : "00:00");
    if (playBtn) {
      playBtn.dataset.playing = playing ? "1" : "0";
      playBtn.setAttribute("aria-label", playing ? "暂停" : "播放");
      playBtn.title = playing ? "暂停" : "播放";
      playBtn.innerHTML = playing ? PAUSE_SVG : PLAY_SVG;
    }
  }

  function disconnectSMTC() {
    clearTimeout(smtcReconnectTimer);
    smtcReconnectTimer = null;
    if (smtcAbort) {
      smtcAbort.abort();
      smtcAbort = null;
    }
    smtcConnected = false;
  }

  async function connectSMTC() {
    if (smtcAbort || document.hidden) return;
    if (getStore()?.settings?.musicEnabled === false) return;
    const wp = window.PrismWallpaper;
    if (!wp || typeof wp.bridgeFetch !== "function") return;
    // Skip SMTC polling when running only on legacy read-only 43197 fallback
    if (typeof wp.isBridgeConnected === "function" && wp.isBridgeConnected() && typeof wp.isPrimaryBridge === "function" && !wp.isPrimaryBridge()) {
      return;
    }

    const ctrl = new AbortController();
    smtcAbort = ctrl;
    let forbidden = false;

    try {
      const res = await wp.bridgeFetch("/api/media", {
        method: "POST",
        headers: { "X-Pick-Wallpaper": "1" },
        signal: ctrl.signal
      });
      if (res?.status === 403) { forbidden = true; throw new Error("forbidden"); }
      if (!res || !res.ok || !res.body) throw new Error("bridge media unavailable");
      smtcConnected = true;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";

      while (!ctrl.signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          try {
            const payload = JSON.parse(line);
            smtcState = {
              hasMedia: Boolean(payload.hasMedia),
              title: payload.title || "",
              artist: payload.artist || "",
              album: payload.album || "",
              state: Number(payload.state) || 0,
              position: Number(payload.position) || 0,
              duration: Number(payload.duration) || 0
            };
            if (musicMode === "smtc") renderMusicWidget();
          } catch {
            // ignore malformed chunk
          }
        }
      }
    } catch {
      // Bridge offline or aborted; stay silent
    } finally {
      if (smtcAbort === ctrl) smtcAbort = null;
      smtcConnected = false;
      if (!forbidden && !document.hidden && getStore()?.settings?.musicEnabled !== false) {
        clearTimeout(smtcReconnectTimer);
        smtcReconnectTimer = setTimeout(() => {
          if (!document.hidden && !smtcAbort) connectSMTC();
        }, 12000);
      }
    }
  }

  async function sendSMTCControl(action) {
    const wp = window.PrismWallpaper;
    if (!wp || typeof wp.bridgeFetch !== "function") {
      toast("未检测到本地桥接，可打开音乐弹窗使用在线队列", 2200);
      return false;
    }
    try {
      const res = await wp.bridgeFetch("/api/media-control", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Pick-Wallpaper": "1"
        },
        body: JSON.stringify({ action })
      });
      if (!res || !res.ok) throw new Error(`HTTP ${res?.status || 0}`);
      return true;
    } catch {
      toast("系统媒体控制需要本地桥接运行（端口 43198）", 2200);
      return false;
    }
  }

  function getPlatformFallbackUrl(track) {
    const p = MUSIC_PLATFORMS.find((x) => x.id === track?.platform) || MUSIC_PLATFORMS[0];
    return p.searchUrl(`${track?.title || ""} ${track?.artist || ""}`.trim());
  }

  async function playQueueIndex(idx) {
    const q = getMusicQueue();
    if (!q.length) {
      openMusicModal("search");
      return;
    }
    queueIndex = ((idx % q.length) + q.length) % q.length;
    const track = q[queueIndex];
    musicMode = "queue";
    audioPlaying = false;
    renderMusicWidget();
    renderMusicPlaylistsTab();

    if (!audioEl) return;

    let streamUrl = safeExternalUrl(track.streamUrl);
    if (!streamUrl && track.platform && track.id && window.PrismWallpaper?.bridgeFetch) {
      try {
        const res = await window.PrismWallpaper.bridgeFetch(
          `/api/music/url?platform=${encodeURIComponent(track.platform)}&id=${encodeURIComponent(track.id)}`
        );
        if (res?.ok) {
          const data = await res.json();
          if (data?.playable !== false && safeExternalUrl(data?.url || data?.streamUrl)) {
            streamUrl = safeExternalUrl(data.url || data.streamUrl);
            track.streamUrl = streamUrl;
          } else if (safeExternalUrl(data?.webUrl)) {
            track.webUrl = safeExternalUrl(data.webUrl);
          }
        }
      } catch {
        // fallback below
      }
    }

    if (!streamUrl) {
      audioEl.pause();
      audioPlaying = false;
      renderMusicWidget();
      const web = safeExternalUrl(track.webUrl) || getPlatformFallbackUrl(track);
      if (web) {
        toast(`《${track.title}》受版权/VIP限制，可在音乐弹窗点击 ↗ 前往原平台播放`, 3000);
      } else {
        toast(`《${track.title}》暂无直链音频源`, 2400);
      }
      return;
    }

    try {
      audioEl.src = streamUrl;
      await audioEl.play();
      audioPlaying = true;
    } catch {
      audioPlaying = false;
      toast(`《${track.title}》无法直接播放，可点击 ↗ 在原平台收听`, 2600);
    }
    renderMusicWidget();
  }

  function playTrack(track) {
    if (!track) return;
    const q = getMusicQueue();
    const existing = q.findIndex((t) => t.id === track.id && t.platform === track.platform && t.title === track.title);
    if (existing >= 0) {
      playQueueIndex(existing);
    } else {
      q.unshift(track);
      persistDesktop();
      playQueueIndex(0);
    }
  }

  function addToQueue(track) {
    if (!track) return;
    const q = getMusicQueue();
    if (!q.some((t) => t.id === track.id && t.platform === track.platform && t.title === track.title)) {
      q.push(track);
      persistDesktop();
      toast(`已加入播放队列：${track.title}`, 1600);
    } else {
      toast(`已在播放队列中：${track.title}`, 1400);
    }
    renderMusicPlaylistsTab();
  }

  async function handlePlayPause() {
    if (musicMode === "queue") {
      const q = getMusicQueue();
      if (!q.length) {
        openMusicModal("search");
        return;
      }
      if (!audioEl?.src) {
        playQueueIndex(Math.max(0, queueIndex));
        return;
      }
      if (audioEl.paused) {
        try {
          await audioEl.play();
          audioPlaying = true;
        } catch {
          playQueueIndex(Math.max(0, queueIndex));
        }
      } else {
        audioEl.pause();
        audioPlaying = false;
      }
      renderMusicWidget();
      return;
    }
    await sendSMTCControl("playpause");
  }

  function getMusicPrefs() {
    const desktop = getStore()?.desktop;
    if (!desktop) return { volume: 0.85, playMode: "list" };
    if (!desktop.music || typeof desktop.music !== "object") desktop.music = {};
    if (!Number.isFinite(Number(desktop.music.volume))) desktop.music.volume = 0.85;
    if (!["list", "single", "shuffle"].includes(desktop.music.playMode)) desktop.music.playMode = "list";
    return desktop.music;
  }

  function applyAudioPrefs() {
    const prefs = getMusicPrefs();
    if (audioEl) {
      audioEl.volume = Math.max(0, Math.min(1, Number(prefs.volume ?? 0.85)));
    }
  }

  function nextQueueIndex(dir = "next") {
    const q = getMusicQueue();
    if (!q.length) return -1;
    const mode = getMusicPrefs().playMode;
    if (mode === "single") return Math.max(0, queueIndex);
    if (mode === "shuffle" && q.length > 1) {
      let pick = queueIndex;
      for (let i = 0; i < 6 && pick === queueIndex; i++) {
        pick = Math.floor(Math.random() * q.length);
      }
      return pick;
    }
    return ((queueIndex + (dir === "next" ? 1 : -1)) % q.length + q.length) % q.length;
  }

  async function handlePrevNext(dir) {
    if (musicMode === "queue") {
      const q = getMusicQueue();
      if (!q.length) return;
      const idx = nextQueueIndex(dir);
      if (idx >= 0) playQueueIndex(idx);
      return;
    }
    await sendSMTCControl(dir);
  }

  function parseM3U(text, name = "本地 M3U 歌单") {
    const lines = String(text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const tracks = [];
    let pendingTitle = "";
    let pendingArtist = "";
    let pendingDur = 0;

    for (const line of lines) {
      if (line.startsWith("#EXTINF:")) {
        const meta = line.slice(8);
        const comma = meta.indexOf(",");
        pendingDur = Math.max(0, Number(comma >= 0 ? meta.slice(0, comma) : meta) || 0);
        const label = comma >= 0 ? meta.slice(comma + 1).trim() : "";
        const dash = label.indexOf(" - ");
        if (dash >= 0) {
          pendingArtist = label.slice(0, dash).trim();
          pendingTitle = label.slice(dash + 3).trim();
        } else {
          pendingTitle = label;
          pendingArtist = "本地歌单";
        }
      } else if (!line.startsWith("#")) {
        const streamUrl = safeExternalUrl(line);
        const fallbackName = pendingTitle || line.split("/").pop()?.replace(/\.[^.]+$/, "") || `曲目 ${tracks.length + 1}`;
        tracks.push({
          id: `local-${Date.now()}-${tracks.length}`,
          title: fallbackName,
          artist: pendingArtist || "本地歌单",
          album: name,
          duration: pendingDur,
          platform: "local",
          streamUrl,
          webUrl: streamUrl
        });
        pendingTitle = "";
        pendingArtist = "";
        pendingDur = 0;
      }
    }
    return { id: `pl-m3u-${Date.now()}`, name, platform: "local", creator: "本地导入", tracks };
  }

  function parseLocalPlaylistText(rawText, fileName = "本地歌单") {
    const trimmed = String(rawText || "").trim();
    if (!trimmed) throw new Error("内容为空");
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.tracks) ? parsed.tracks : []);
      if (!list.length) throw new Error("JSON 中没有 tracks 曲目列表");
      const tracks = list.map((t, i) => ({
        id: String(t.id || `json-${Date.now()}-${i}`),
        title: String(t.title || t.name || `曲目 ${i + 1}`),
        artist: String(t.artist || t.singer || "未知歌手"),
        album: String(t.album || ""),
        cover: safeExternalUrl(t.cover || ""),
        duration: Number(t.duration) || 0,
        platform: String(t.platform || "local"),
        streamUrl: safeExternalUrl(t.streamUrl || t.url || ""),
        webUrl: safeExternalUrl(t.webUrl || t.url || "")
      }));
      return {
        id: `pl-json-${Date.now()}`,
        name: String(parsed.name || fileName.replace(/\.[^.]+$/, "") || "本地 JSON 歌单"),
        platform: String(parsed.platform || "local"),
        creator: String(parsed.creator || "本地导入"),
        tracks
      };
    }
    return parseM3U(trimmed, fileName.replace(/\.[^.]+$/, "") || "本地 M3U 歌单");
  }

  function saveImportedPlaylist(playlist) {
    if (!playlist || !Array.isArray(playlist.tracks) || !playlist.tracks.length) {
      toast("歌单中没有可导入的曲目", 2200);
      return false;
    }
    const list = getMusicPlaylists();
    const existingIdx = list.findIndex((p) => p.id === playlist.id && p.platform === playlist.platform);
    const record = {
      id: String(playlist.id || `pl-${Date.now()}`),
      name: String(playlist.name || "导入歌单"),
      platform: String(playlist.platform || "local"),
      creator: String(playlist.creator || ""),
      cover: safeExternalUrl(playlist.cover || ""),
      importedAt: Date.now(),
      tracks: playlist.tracks.slice(0, 300)
    };
    if (existingIdx >= 0) list[existingIdx] = record;
    else list.unshift(record);
    persistDesktop();
    toast(`已导入歌单「${record.name}」（${record.tracks.length} 首）`, 2400);
    renderMusicPlaylistsTab();
    return true;
  }

  function buildMusicModal() {
    const modal = document.getElementById("musicModal");
    if (!modal || musicModalBuilt) return;
    musicModalBuilt = true;

    const platformChips = MUSIC_PLATFORMS.map((p) =>
      `<button type="button" class="prism-chip${p.id === searchPlatform ? " is-active" : ""}" data-music-platform="${p.id}">${escapeHtml(p.name)}</button>`
    ).join("");

    modal.innerHTML = `
      <div class="prism-modal__panel">
        <header class="prism-modal__header">
          <div>
            <h3>音乐 · 全平台搜歌与歌单</h3>
            <div id="musicModeBanner" style="font-size:11px;color:var(--text-muted);margin-top:2px">支持网易云 / QQ / 酷狗 / B站搜歌、账号歌单导入与系统 SMTC 同步</div>
          </div>
          <div style="display:flex;align-items:center;gap:8px">
            <button type="button" class="prism-btn prism-btn--sm" id="musicModeSwitchBtn">切换到内置队列</button>
            <button type="button" class="glass-icon-btn" data-modal-close="music" aria-label="关闭">${CLOSE_SVG}</button>
          </div>
        </header>

        <div class="prism-modal__body">
          <nav class="prism-tabs" role="tablist">
            <button type="button" class="prism-tab is-active" data-music-tab="search" role="tab">全平台搜歌</button>
            <button type="button" class="prism-tab" data-music-tab="import" role="tab">导入账号歌单</button>
            <button type="button" class="prism-tab" data-music-tab="playlists" role="tab">播放列表 / 我的歌单</button>
          </nav>

          <section data-music-pane="search" style="display:flex;flex-direction:column;gap:12px">
            <div class="prism-chips" id="musicPlatformRow">${platformChips}</div>
            <div style="display:flex;gap:8px;align-items:center">
              <input id="musicSearchInput" type="search" placeholder="搜索歌名、歌手或专辑（如 周杰伦、晴天、孤勇者）…" autocomplete="off">
              <button type="button" class="prism-btn prism-btn--primary" id="musicSearchSubmit">搜索</button>
            </div>
            <div id="musicDirectLinks" style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:11px;color:var(--text-muted)"></div>
            <div class="music-track-list" id="musicSearchResults">
              <div style="padding:18px;text-align:center;font-size:12px;color:var(--text-muted)">选择上方主流平台并输入关键词开始搜歌</div>
            </div>
          </section>

          <section data-music-pane="import" hidden style="display:flex;flex-direction:column;gap:12px">
            <div class="drawer-section">
              <div class="drawer-section__title">网易云音乐 · 歌单或账号 UID 导入</div>
              <div style="display:flex;gap:14px;font-size:12px;color:var(--text-secondary)">
                <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer"><input type="radio" name="neteaseImportMode" value="playlist" checked style="width:auto"> 歌单链接 / ID</label>
                <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer"><input type="radio" name="neteaseImportMode" value="user" style="width:auto"> 网易云账号 UID（拉取公开歌单）</label>
              </div>
              <div style="display:flex;gap:8px">
                <input id="neteaseImportInput" type="text" placeholder="粘贴 music.163.com/playlist?id=... 或输入歌单 ID / 账号 UID">
                <button type="button" class="prism-btn prism-btn--primary" id="neteaseImportBtn">拉取导入</button>
              </div>
              <div id="neteaseUserPlaylistBox" style="display:flex;flex-direction:column;gap:6px" hidden></div>
            </div>

            <div class="drawer-section">
              <div class="drawer-section__title">QQ 音乐 · 歌单导入</div>
              <div style="display:flex;gap:8px">
                <input id="qqImportInput" type="text" placeholder="粘贴 y.qq.com/.../playlist/... 链接或纯数字歌单 ID">
                <button type="button" class="prism-btn prism-btn--primary" id="qqImportBtn">导入歌单</button>
              </div>
            </div>

            <div class="drawer-section">
              <div class="drawer-section__title">本地歌单导入（JSON / M3U）</div>
              <div style="display:flex;flex-wrap:wrap;gap:8px">
                <input id="localPlaylistFile" type="file" accept=".json,.m3u,.m3u8,.txt" hidden>
                <button type="button" class="prism-btn" id="localPlaylistFileBtn">选择本地 .json / .m3u 文件</button>
                <button type="button" class="prism-btn prism-btn--primary" id="localPlaylistPasteBtn">解析下方文本并导入</button>
              </div>
              <textarea id="localPlaylistText" rows="3" placeholder="可粘贴 M3U/M3U8 或 JSON 歌单内容…"></textarea>
            </div>
          </section>

          <section data-music-pane="playlists" hidden style="display:flex;flex-direction:column;gap:14px">
            <div class="music-audio-bar">
              <label class="music-audio-bar__vol">
                <span>音量</span>
                <input id="musicVolumeRange" type="range" min="0" max="1" step="0.02" value="0.85">
                <span id="musicVolumeOut">85%</span>
              </label>
              <button type="button" class="prism-btn prism-btn--sm" id="musicPlayModeBtn">顺序播放</button>
            </div>
            <div class="drawer-section">
              <div class="drawer-section__title">我的导入歌单</div>
              <div id="musicSavedPlaylistsList" class="music-track-list"></div>
            </div>
            <div class="drawer-section">
              <div style="display:flex;align-items:center;justify-content:space-between">
                <div class="drawer-section__title">当前播放队列</div>
                <button type="button" class="prism-btn prism-btn--sm prism-btn--ghost" id="musicClearQueueBtn">清空队列</button>
              </div>
              <div id="musicQueueList" class="music-track-list"></div>
            </div>
          </section>
        </div>
      </div>
    `;

    modal.addEventListener("click", (e) => {
      if (e.target === modal || e.target.closest('[data-modal-close="music"]')) {
        closeMusicModal();
        return;
      }
      const tabBtn = e.target.closest("[data-music-tab]");
      if (tabBtn) {
        switchMusicTab(tabBtn.dataset.musicTab);
        return;
      }
      const platBtn = e.target.closest("[data-music-platform]");
      if (platBtn) {
        searchPlatform = platBtn.dataset.musicPlatform;
        modal.querySelectorAll("[data-music-platform]").forEach((b) =>
          b.classList.toggle("is-active", b.dataset.musicPlatform === searchPlatform)
        );
        updateDirectSearchLinks();
        const q = document.getElementById("musicSearchInput")?.value.trim();
        if (q) runMusicSearch();
      }
    });

    document.getElementById("musicModeSwitchBtn")?.addEventListener("click", () => {
      if (musicMode === "smtc") {
        musicMode = "queue";
        if (getMusicQueue().length && queueIndex < 0) queueIndex = 0;
      } else {
        musicMode = "smtc";
        audioEl?.pause();
        audioPlaying = false;
        connectSMTC();
      }
      syncMusicModeBanner();
      renderMusicWidget();
    });

    const searchInput = document.getElementById("musicSearchInput");
    document.getElementById("musicSearchSubmit")?.addEventListener("click", runMusicSearch);
    searchInput?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        runMusicSearch();
      }
    });
    searchInput?.addEventListener("input", updateDirectSearchLinks);

    document.getElementById("neteaseImportBtn")?.addEventListener("click", handleNeteaseImport);
    document.getElementById("qqImportBtn")?.addEventListener("click", handleQQImport);

    const fileInput = document.getElementById("localPlaylistFile");
    document.getElementById("localPlaylistFileBtn")?.addEventListener("click", () => fileInput?.click());
    fileInput?.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const pl = parseLocalPlaylistText(text, file.name);
        if (saveImportedPlaylist(pl)) switchMusicTab("playlists");
      } catch (err) {
        toast(`解析失败：${err.message}`, 2600);
      } finally {
        fileInput.value = "";
      }
    });
    document.getElementById("localPlaylistPasteBtn")?.addEventListener("click", () => {
      const text = document.getElementById("localPlaylistText")?.value || "";
      try {
        const pl = parseLocalPlaylistText(text, "粘贴导入歌单");
        if (saveImportedPlaylist(pl)) {
          document.getElementById("localPlaylistText").value = "";
          switchMusicTab("playlists");
        }
      } catch (err) {
        toast(`解析失败：${err.message}`, 2600);
      }
    });

    document.getElementById("musicClearQueueBtn")?.addEventListener("click", () => {
      const q = getMusicQueue();
      q.length = 0;
      queueIndex = -1;
      audioEl?.pause();
      audioPlaying = false;
      persistDesktop();
      renderMusicPlaylistsTab();
      renderMusicWidget();
    });

    const volInput = document.getElementById("musicVolumeRange");
    const volOut = document.getElementById("musicVolumeOut");
    const modeBtn = document.getElementById("musicPlayModeBtn");
    const MODE_LABELS = { list: "顺序播放", single: "单曲循环", shuffle: "随机播放" };
    const syncAudioControls = () => {
      const prefs = getMusicPrefs();
      if (volInput) volInput.value = String(prefs.volume ?? 0.85);
      if (volOut) volOut.textContent = `${Math.round((prefs.volume ?? 0.85) * 100)}%`;
      if (modeBtn) modeBtn.textContent = MODE_LABELS[prefs.playMode] || "顺序播放";
    };
    syncAudioControls();
    volInput?.addEventListener("input", () => {
      const prefs = getMusicPrefs();
      prefs.volume = Number(volInput.value);
      applyAudioPrefs();
      if (volOut) volOut.textContent = `${Math.round(prefs.volume * 100)}%`;
    });
    volInput?.addEventListener("change", () => persistDesktop());
    modeBtn?.addEventListener("click", () => {
      const prefs = getMusicPrefs();
      const order = ["list", "single", "shuffle"];
      prefs.playMode = order[(order.indexOf(prefs.playMode) + 1) % order.length];
      persistDesktop();
      syncAudioControls();
      toast(`已切换为${MODE_LABELS[prefs.playMode]}`, 1400);
    });

    syncMusicModeBanner();
    updateDirectSearchLinks();
    renderMusicPlaylistsTab();
  }

  function syncMusicModeBanner() {
    const banner = document.getElementById("musicModeBanner");
    const btn = document.getElementById("musicModeSwitchBtn");
    if (banner) {
      banner.textContent = musicMode === "smtc"
        ? `当前模式：系统播放同步 (SMTC${smtcConnected ? " · 已连接" : " · 等待桥接"})`
        : `当前模式：内置播放队列（${getMusicQueue().length} 首）`;
    }
    if (btn) {
      btn.textContent = musicMode === "smtc" ? "切换到内置队列" : "切换回系统 SMTC";
    }
  }

  function switchMusicTab(tab) {
    const modal = document.getElementById("musicModal");
    if (!modal) return;
    modal.querySelectorAll("[data-music-tab]").forEach((b) =>
      b.classList.toggle("is-active", b.dataset.musicTab === tab)
    );
    modal.querySelectorAll("[data-music-pane]").forEach((pane) => {
      const match = pane.dataset.musicPane === tab;
      pane.hidden = !match;
    });
    if (tab === "playlists") renderMusicPlaylistsTab();
  }

  function updateDirectSearchLinks() {
    const box = document.getElementById("musicDirectLinks");
    if (!box) return;
    const q = (document.getElementById("musicSearchInput")?.value || "").trim() || "热门歌曲";
    box.innerHTML = `<span>直达网页端：</span>` + MUSIC_PLATFORMS.map((p) =>
      `<a class="prism-btn prism-btn--sm" style="text-decoration:none" href="${escapeHtml(p.searchUrl(q))}" target="_blank" rel="noopener noreferrer">${escapeHtml(p.name)} ↗</a>`
    ).join("");
  }

  async function runMusicSearch() {
    const q = (document.getElementById("musicSearchInput")?.value || "").trim();
    const box = document.getElementById("musicSearchResults");
    if (!q || !box) return;
    updateDirectSearchLinks();
    box.innerHTML = `<div style="padding:18px;text-align:center;font-size:12px;color:var(--text-muted)">正在从 ${escapeHtml(platformLabel(searchPlatform))} 搜索「${escapeHtml(q)}」…</div>`;

    try {
      if (!window.PrismWallpaper?.bridgeFetch) throw new Error("本地桥接未就绪");
      const res = await window.PrismWallpaper.bridgeFetch(
        `/api/music/search?platform=${encodeURIComponent(searchPlatform)}&q=${encodeURIComponent(q)}&limit=15`
      );
      if (!res || !res.ok) throw new Error(`接口响应 ${res?.status || "失败"}`);
      const data = await res.json();
      const items = Array.isArray(data?.items) ? data.items : [];
      if (!items.length) {
        const p = MUSIC_PLATFORMS.find((x) => x.id === searchPlatform) || MUSIC_PLATFORMS[0];
        box.innerHTML = `<div style="padding:18px;text-align:center;font-size:12px;color:var(--text-muted)">${escapeHtml(data?.error || "未搜到结果或平台临时限流")} · <a style="color:var(--prism-cyan)" href="${escapeHtml(p.searchUrl(q))}" target="_blank" rel="noopener noreferrer">前往 ${escapeHtml(p.name)} 搜索 ↗</a></div>`;
        return;
      }
      renderSearchResultList(items, box);
    } catch {
      const p = MUSIC_PLATFORMS.find((x) => x.id === searchPlatform) || MUSIC_PLATFORMS[0];
      box.innerHTML = `<div style="padding:18px;text-align:center;font-size:12px;color:var(--text-muted)">本地桥接暂未连接，可<a style="color:var(--prism-cyan)" href="${escapeHtml(p.searchUrl(q))}" target="_blank" rel="noopener noreferrer">在 ${escapeHtml(p.name)} 网页端搜索「${escapeHtml(q)}」↗</a>，或启动桥接后站内搜歌。</div>`;
    }
  }

  function renderSearchResultList(items, box) {
    box.innerHTML = "";
    items.forEach((track) => {
      const row = document.createElement("div");
      row.className = "music-track-row";
      const cover = safeExternalUrl(track.cover);
      const web = safeExternalUrl(track.webUrl) || getPlatformFallbackUrl(track);
      const coverHtml = cover
        ? `<img class="music-track-row__cover" src="${escapeHtml(cover)}" alt="" loading="lazy">`
        : `<div class="music-track-row__cover" style="display:grid;place-items:center;font-size:16px">♪</div>`;
      row.innerHTML = `
        ${coverHtml}
        <div class="music-track-row__info">
          <div class="music-track-row__title">${escapeHtml(track.title || "未知曲目")}</div>
          <div class="music-track-row__sub">${escapeHtml(track.artist || "未知歌手")}${track.album ? ` · ${escapeHtml(track.album)}` : ""}${track.duration ? ` · ${formatDuration(track.duration)}` : ""}</div>
        </div>
        <div class="music-track-row__actions">
          <button type="button" class="prism-btn prism-btn--sm prism-btn--primary" data-act="play">播放</button>
          <button type="button" class="prism-btn prism-btn--sm" data-act="queue" title="加入队列">+</button>
          <a class="prism-btn prism-btn--sm prism-btn--ghost" style="text-decoration:none" href="${escapeHtml(web)}" target="_blank" rel="noopener noreferrer" title="在原平台打开">↗</a>
        </div>
      `;
      row.querySelector('[data-act="play"]')?.addEventListener("click", () => {
        playTrack(track);
        syncMusicModeBanner();
      });
      row.querySelector('[data-act="queue"]')?.addEventListener("click", () => {
        addToQueue(track);
      });
      box.appendChild(row);
    });
  }

  async function handleNeteaseImport() {
    const raw = (document.getElementById("neteaseImportInput")?.value || "").trim();
    const mode = document.querySelector('input[name="neteaseImportMode"]:checked')?.value || "playlist";
    const userBox = document.getElementById("neteaseUserPlaylistBox");
    if (!raw) {
      toast("请输入网易云歌单链接/ID 或账号 UID", 1800);
      return;
    }
    if (!window.PrismWallpaper?.bridgeFetch) {
      toast("需要本地桥接支持以拉取网易云歌单", 2400);
      return;
    }
    toast("正在拉取网易云歌单…", 1500);
    try {
      const res = await window.PrismWallpaper.bridgeFetch(
        `/api/music/playlist?platform=netease&mode=${encodeURIComponent(mode)}&id=${encodeURIComponent(raw)}`
      );
      if (!res?.ok) throw new Error(`HTTP ${res?.status || 0}`);
      const data = await res.json();
      if (!data?.ok) throw new Error(data?.error || "拉取失败");

      if (mode === "user" && Array.isArray(data.playlists) && data.playlists.length && userBox) {
        neteaseUserPlaylists = data.playlists;
        userBox.hidden = false;
        userBox.innerHTML = `<div style="font-size:12px;color:var(--prism-cyan)">找到 ${data.playlists.length} 个公开歌单，勾选一键导入：</div>` +
          data.playlists.map((pl, i) => `
            <label style="display:flex;align-items:center;gap:8px;font-size:12px;padding:4px 6px;border-radius:8px;background:rgba(255,255,255,0.06);cursor:pointer">
              <input type="checkbox" data-netease-pl-idx="${i}" ${i === 0 ? "checked" : ""} style="width:auto">
              <span><strong>${escapeHtml(pl.name)}</strong>（${Number(pl.trackCount || pl.tracks?.length || 0)} 首）</span>
            </label>
          `).join("") +
          `<button type="button" class="prism-btn prism-btn--primary" id="neteaseImportSelectedBtn">一键导入勾选歌单</button>`;

        document.getElementById("neteaseImportSelectedBtn")?.addEventListener("click", async () => {
          const checked = [...userBox.querySelectorAll("[data-netease-pl-idx]:checked")];
          if (!checked.length) { toast("请至少勾选一个歌单", 1600); return; }
          let imported = 0;
          for (const cb of checked) {
            const plMeta = neteaseUserPlaylists[Number(cb.dataset.neteasePlIdx)];
            if (!plMeta) continue;
            if (Array.isArray(plMeta.tracks) && plMeta.tracks.length) {
              if (saveImportedPlaylist({ ...plMeta, platform: "netease" })) imported++;
            } else {
              try {
                const r2 = await window.PrismWallpaper.bridgeFetch(
                  `/api/music/playlist?platform=netease&mode=playlist&id=${encodeURIComponent(plMeta.id)}`
                );
                const d2 = await r2?.json();
                if (d2?.ok && d2.playlist?.tracks?.length) {
                  if (saveImportedPlaylist({ ...d2.playlist, platform: "netease" })) imported++;
                }
              } catch { /* skip */ }
            }
          }
          if (imported > 0) switchMusicTab("playlists");
          else toast("所选歌单为空或未公开", 2200);
        });
        return;
      }

      if (data.playlist?.tracks?.length) {
        if (saveImportedPlaylist({ ...data.playlist, platform: "netease" })) {
          switchMusicTab("playlists");
        }
      } else {
        toast(data.error || "未能获取到公开曲目列表", 2400);
      }
    } catch (err) {
      toast(`网易云导入失败：${err.message}`, 2600);
    }
  }

  async function handleQQImport() {
    const raw = (document.getElementById("qqImportInput")?.value || "").trim();
    if (!raw) {
      toast("请输入 QQ 音乐歌单链接或 ID", 1800);
      return;
    }
    if (!window.PrismWallpaper?.bridgeFetch) {
      toast("需要本地桥接支持以拉取 QQ 音乐歌单", 2400);
      return;
    }
    toast("正在拉取 QQ 音乐歌单…", 1500);
    try {
      const res = await window.PrismWallpaper.bridgeFetch(
        `/api/music/playlist?platform=qq&mode=playlist&id=${encodeURIComponent(raw)}`
      );
      if (!res?.ok) throw new Error(`HTTP ${res?.status || 0}`);
      const data = await res.json();
      if (!data?.ok || !data.playlist?.tracks?.length) {
        throw new Error(data?.error || "未获取到歌单曲目");
      }
      if (saveImportedPlaylist({ ...data.playlist, platform: "qq" })) {
        switchMusicTab("playlists");
      }
    } catch (err) {
      toast(`QQ 音乐导入失败：${err.message}`, 2600);
    }
  }

  function renderMusicPlaylistsTab() {
    const plBox = document.getElementById("musicSavedPlaylistsList");
    const qBox = document.getElementById("musicQueueList");
    if (plBox) {
      const list = getMusicPlaylists();
      if (!list.length) {
        plBox.innerHTML = '<div style="font-size:12px;color:var(--text-muted);padding:8px">暂未导入歌单，前往「导入账号歌单」标签导入</div>';
      } else {
        plBox.innerHTML = "";
        list.forEach((pl, idx) => {
          const card = document.createElement("div");
          card.className = "music-track-row";
          card.innerHTML = `
            <div class="music-track-row__info">
              <div class="music-track-row__title">${escapeHtml(pl.name)}</div>
              <div class="music-track-row__sub">${escapeHtml(platformLabel(pl.platform))} · ${pl.tracks?.length || 0} 首</div>
            </div>
            <div class="music-track-row__actions">
              <button type="button" class="prism-btn prism-btn--sm prism-btn--primary" data-pl-play="1">播放全部</button>
              <button type="button" class="prism-btn prism-btn--sm prism-btn--ghost" data-pl-del="1">删除</button>
            </div>
          `;
          card.querySelector("[data-pl-play]")?.addEventListener("click", () => {
            const q = getMusicQueue();
            q.length = 0;
            for (const t of (pl.tracks || [])) q.push(t);
            persistDesktop();
            playQueueIndex(0);
            syncMusicModeBanner();
          });
          card.querySelector("[data-pl-del]")?.addEventListener("click", () => {
            list.splice(idx, 1);
            persistDesktop();
            renderMusicPlaylistsTab();
          });
          plBox.appendChild(card);
        });
      }
    }

    if (qBox) {
      const q = getMusicQueue();
      if (!q.length) {
        qBox.innerHTML = '<div style="font-size:12px;color:var(--text-muted);padding:8px">播放队列为空</div>';
      } else {
        qBox.innerHTML = "";
        q.forEach((track, idx) => {
          const row = document.createElement("div");
          row.className = `music-track-row${musicMode === "queue" && idx === queueIndex ? " is-playing" : ""}`;
          const web = safeExternalUrl(track.webUrl) || getPlatformFallbackUrl(track);
          row.innerHTML = `
            <div class="music-track-row__info">
              <div class="music-track-row__title">${escapeHtml(track.title || "未知曲目")}</div>
              <div class="music-track-row__sub">${escapeHtml(track.artist || "未知歌手")} · ${escapeHtml(platformLabel(track.platform))}</div>
            </div>
            <div class="music-track-row__actions">
              <button type="button" class="prism-btn prism-btn--sm prism-btn--primary" data-q-play="1">▶</button>
              <a class="prism-btn prism-btn--sm prism-btn--ghost" style="text-decoration:none" href="${escapeHtml(web)}" target="_blank" rel="noopener noreferrer" title="原平台播放">↗</a>
              <button type="button" class="prism-btn prism-btn--sm prism-btn--ghost" data-q-del="1" title="移出队列">✕</button>
            </div>
          `;
          row.querySelector("[data-q-play]")?.addEventListener("click", () => {
            playQueueIndex(idx);
            syncMusicModeBanner();
          });
          row.querySelector("[data-q-del]")?.addEventListener("click", () => {
            q.splice(idx, 1);
            if (idx === queueIndex) {
              audioEl?.pause();
              audioPlaying = false;
              queueIndex = Math.min(queueIndex, q.length - 1);
            } else if (idx < queueIndex) {
              queueIndex--;
            }
            persistDesktop();
            renderMusicPlaylistsTab();
            renderMusicWidget();
          });
          qBox.appendChild(row);
        });
      }
    }
  }

  function openMusicModal(tab = "search") {
    buildMusicModal();
    switchMusicTab(tab);
    syncMusicModeBanner();
    const modal = document.getElementById("musicModal");
    if (modal) modal.hidden = false;
  }

  function closeMusicModal() {
    const modal = document.getElementById("musicModal");
    if (modal) modal.hidden = true;
  }

  function initMusicPlayer() {
    applyAudioPrefs();
    if (audioEl) {
      audioEl.addEventListener("timeupdate", () => {
        if (musicMode === "queue") renderMusicWidget();
      });
      audioEl.addEventListener("ended", () => {
        if (musicMode === "queue" && getMusicQueue().length) {
          const next = nextQueueIndex("next");
          if (next >= 0) playQueueIndex(next);
        }
      });
      audioEl.addEventListener("pause", () => {
        audioPlaying = false;
        if (musicMode === "queue") renderMusicWidget();
      });
      audioEl.addEventListener("play", () => {
        audioPlaying = true;
        if (musicMode === "queue") renderMusicWidget();
      });
    }

    document.getElementById("musicPrev")?.addEventListener("click", () => handlePrevNext("prev"));
    document.getElementById("musicPlayPause")?.addEventListener("click", handlePlayPause);
    document.getElementById("musicNext")?.addEventListener("click", () => handlePrevNext("next"));
    document.getElementById("musicOpenSearch")?.addEventListener("click", () => openMusicModal("search"));

    const progressBar = document.querySelector("#widgetMusic .music-progress");
    progressBar?.addEventListener("click", (e) => {
      if (musicMode !== "queue" || !audioEl || !Number.isFinite(audioEl.duration) || audioEl.duration <= 0) return;
      const rect = progressBar.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      audioEl.currentTime = ratio * audioEl.duration;
      renderMusicWidget();
    });

    const collapseBtn = document.getElementById("musicToggleCollapse");
    const musicWidget = document.getElementById("widgetMusic");
    if (collapseBtn && musicWidget) {
      collapseBtn.addEventListener("click", () => {
        const collapsed = musicWidget.classList.toggle("is-collapsed");
        collapseBtn.setAttribute("aria-expanded", collapsed ? "false" : "true");
        collapseBtn.title = collapsed ? "展开音乐播放器" : "折叠音乐播放器";
      });
    }

    syncMusicVisibility();
    renderMusicWidget();

    setTimeout(() => {
      if (getStore()?.settings?.musicEnabled !== false && !document.hidden) {
        connectSMTC();
      }
    }, 350);
  }

  // ==================== QUICK WIDGETS (TODO / MEMO / PERF MONITOR) ====================
  let quickActiveTab = "todo";
  let perfMonitorTimer = null;
  let memoSaveTimer = null;

  function getTodos() {
    const desktop = getStore()?.desktop;
    if (!desktop) return [];
    if (!Array.isArray(desktop.todos)) desktop.todos = [];
    return desktop.todos;
  }

  function renderTodos() {
    const listEl = document.getElementById("quickTodoList");
    if (!listEl) return;
    const todos = getTodos();
    if (!todos.length) {
      listEl.innerHTML = '<li style="justify-content:center;color:var(--text-muted);background:transparent;border-style:dashed">暂无待办，按回车快速添加</li>';
      return;
    }
    listEl.innerHTML = "";
    todos.forEach((todo, idx) => {
      const li = document.createElement("li");
      li.className = `quick-todo-item${todo.done ? " is-done" : ""}`;
      li.innerHTML = `
        <input type="checkbox" ${todo.done ? "checked" : ""} aria-label="完成待办">
        <span>${escapeHtml(todo.text)}</span>
        <button type="button" aria-label="删除待办">✕</button>
      `;
      li.querySelector("input")?.addEventListener("change", (e) => {
        todo.done = e.target.checked;
        persistDesktop();
        renderTodos();
      });
      li.querySelector("button")?.addEventListener("click", () => {
        todos.splice(idx, 1);
        persistDesktop();
        renderTodos();
      });
      listEl.appendChild(li);
    });
  }

  function renderPerfStats() {
    const el = document.getElementById("quickPerfStats");
    if (!el) return;
    const wp = window.PrismWallpaper;
    const renderText = typeof wp?.getRenderStatsText === "function"
      ? wp.getRenderStatsText()
      : "FPS -- · 图层 -- · 显存 --";
    const physicsActive = typeof window.PrismPhysics?.isRunning === "function"
      ? window.PrismPhysics.isRunning()
      : false;
    const settings = getStore()?.settings || {};
    const rawUrl = wp?.bridgeUrl || "";
    const portTag = rawUrl ? `:${new URL(rawUrl).port}` : ":43198";
    const bridgeLabel = wp?.isBridgeConnected?.() || rawUrl
      ? `已连接 (${portTag})`
      : (smtcConnected ? "已连接 (SMTC)" : "离线模式");
    const themeLabel = { "ultra-clear": "极透玻璃", liquid: "液态玻璃", minimal: "极简透明" }[settings.glassTheme] || "极透玻璃";

    el.innerHTML = `
      <div class="perf-stat-row"><span>壁纸渲染</span><strong title="${escapeHtml(renderText)}">${escapeHtml(renderText)}</strong></div>
      <div class="perf-stat-row"><span>本地桥接</span><strong title="${escapeHtml(rawUrl || bridgeLabel)}">${escapeHtml(bridgeLabel)}</strong></div>
      <div class="perf-stat-row"><span>3D 物理引擎</span><strong>${physicsActive ? "活跃响应" : "休眠 (0% CPU)"}</strong></div>
      <div class="perf-stat-row"><span>玻璃风格</span><strong>${escapeHtml(themeLabel)} · ${settings.perfMode === "low" ? "低性能" : "标准"}</strong></div>
    `;
  }

  function syncPerfMonitorTimer() {
    clearInterval(perfMonitorTimer);
    perfMonitorTimer = null;
    if (quickActiveTab === "perf" && !document.hidden) {
      renderPerfStats();
      perfMonitorTimer = setInterval(() => {
        if (!document.hidden && quickActiveTab === "perf") renderPerfStats();
      }, 1200);
    }
  }

  function switchQuickTab(tab) {
    quickActiveTab = tab;
    const root = document.getElementById("widgetQuick");
    if (!root) return;
    root.querySelectorAll("[data-quick-tab]").forEach((b) => {
      const match = b.dataset.quickTab === tab;
      b.classList.toggle("is-active", match);
      b.setAttribute("aria-selected", match ? "true" : "false");
    });
    root.querySelectorAll("[data-quick-panel], [data-quick-pane]").forEach((p) => {
      const key = p.dataset.quickPanel || p.dataset.quickPane;
      const match = key === tab;
      p.hidden = !match;
      p.classList.toggle("is-active", match);
    });
    syncPerfMonitorTimer();
  }

  function initQuickWidgets() {
    const root = document.getElementById("widgetQuick");
    if (root) {
      root.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-quick-tab]");
        if (btn) switchQuickTab(btn.dataset.quickTab);
      });
    }

    const todoInput = document.getElementById("quickTodoInput");
    const addTodo = () => {
      const text = (todoInput?.value || "").trim();
      if (!text) return;
      getTodos().unshift({ id: `t-${Date.now()}`, text, done: false });
      todoInput.value = "";
      persistDesktop();
      renderTodos();
    };
    todoInput?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        addTodo();
      }
    });

    const memoEl = document.getElementById("quickMemo");
    if (memoEl) {
      memoEl.value = getStore()?.desktop?.memo || "";
      memoEl.addEventListener("input", () => {
        clearTimeout(memoSaveTimer);
        memoSaveTimer = setTimeout(() => {
          const desktop = getStore()?.desktop;
          if (desktop) {
            desktop.memo = memoEl.value;
            persistDesktop();
          }
        }, 250);
      });
    }

    renderTodos();
    renderPerfStats();
    switchQuickTab("todo");
  }

  // ==================== CONTROL DOCK & IMMERSIVE MODE ====================
  function toggleImmersive(force) {
    const next = typeof force === "boolean" ? force : !document.body.classList.contains("is-immersive");
    document.body.classList.toggle("is-immersive", next);
    const exitBtn = document.getElementById("exitWallpaper");
    if (exitBtn) exitBtn.hidden = false;
    syncDockState();
    if (next) toast("已进入纯净赏壁纸模式（双击空白处或按 Esc 退出）", 2000);
  }

  function syncDockState() {
    const wheelEnabled = getStore()?.settings?.wheelPaging !== false;
    const wheelBtn = document.getElementById("dockWheelLock");
    if (wheelBtn) {
      wheelBtn.classList.toggle("is-active", wheelEnabled);
      wheelBtn.classList.toggle("is-locked", !wheelEnabled);
      wheelBtn.setAttribute("aria-pressed", wheelEnabled ? "true" : "false");
      wheelBtn.title = wheelEnabled ? "滚轮翻页已开启（点击锁定）" : "滚轮翻页已锁定（点击恢复）";
    }
    const editBtn = document.getElementById("dockEditLayout");
    if (editBtn) {
      const editing = Boolean(window.PrismDesktop?.isEditMode?.());
      editBtn.classList.toggle("is-active", editing);
      editBtn.setAttribute("aria-pressed", editing ? "true" : "false");
    }
    const immBtn = document.getElementById("dockImmersive");
    if (immBtn) {
      immBtn.classList.toggle("is-active", document.body.classList.contains("is-immersive"));
    }
  }

  function initDock() {
    document.getElementById("dockWallpaper")?.addEventListener("click", () => {
      window.PrismPager?.goTo?.(2);
    });
    document.getElementById("dockSettings")?.addEventListener("click", (e) => {
      e.stopPropagation();
      window.PrismDesktop?.toggleSettingsDrawer?.();
    });
    document.getElementById("dockImmersive")?.addEventListener("click", () => {
      toggleImmersive();
    });
    document.getElementById("exitWallpaper")?.addEventListener("click", () => {
      toggleImmersive(false);
    });
    document.getElementById("dockWheelLock")?.addEventListener("click", () => {
      const cur = getStore()?.settings?.wheelPaging !== false;
      const next = !cur;
      updateSettings({ wheelPaging: next });
      window.PrismPager?.setWheelEnabled?.(next);
      syncDockState();
      toast(next ? "已开启滚轮切换页面" : "已锁定滚轮翻页", 1600);
    });
    document.getElementById("dockEditLayout")?.addEventListener("click", () => {
      window.PrismDesktop?.toggleEditMode?.();
      syncDockState();
    });
    syncDockState();
  }

  // ==================== INIT ====================
  let initialized = false;

  function init() {
    if (initialized) return;
    initialized = true;

    initClockAndWeather();
    initMusicPlayer();
    initQuickWidgets();
    initDock();

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        clearInterval(clockTimer);
        clockTimer = null;
        clearInterval(perfMonitorTimer);
        perfMonitorTimer = null;
        disconnectSMTC();
      } else {
        startClock();
        syncPerfMonitorTimer();
        if (getStore()?.settings?.musicEnabled !== false) connectSMTC();
      }
    });

    const onSettingsChanged = () => {
      updateClock();
      syncMusicVisibility();
      syncDockState();
      renderWeatherBadge();
    };
    getStore()?.on?.("settings-changed", onSettingsChanged);
    getStore()?.on?.("settings", onSettingsChanged);

    getStore()?.on?.("desktop-changed", () => {
      syncMusicVisibility();
      renderTodos();
      const memoEl = document.getElementById("quickMemo");
      if (memoEl && document.activeElement !== memoEl) {
        memoEl.value = getStore()?.desktop?.memo || "";
      }
    });
  }

  window.PrismWidgets = {
    init,
    refreshWeather,
    openWeatherModal,
    closeWeatherModal,
    openMusicModal,
    closeMusicModal,
    toggleImmersive,
    playTrack,
    addToQueue,
    syncDockState,
    wmoToInfo
  };
})();
