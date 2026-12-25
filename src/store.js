"use strict";

(() => {
  const cfg = (typeof window !== "undefined" && window.PrismConfig) || {};
  const KEYS = cfg.STORAGE_KEYS || {
    SETTINGS: "prism-settings",
    DESKTOP: "prism-desktop",
    ITEMS: "prism-items",
    PROFILES: "prism-profiles"
  };

  function deepClone(val) {
    try {
      return typeof structuredClone === "function" ? structuredClone(val) : JSON.parse(JSON.stringify(val));
    } catch {
      return JSON.parse(JSON.stringify(val));
    }
  }

  function readJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  function mergeSettings(raw) {
    const base = deepClone(cfg.DEFAULT_SETTINGS || {});
    const merged = { ...base, ...(raw && typeof raw === "object" ? raw : {}) };
    merged.favorites = Array.isArray(merged.favorites) ? merged.favorites : [];
    merged.wallpaperOverrides = merged.wallpaperOverrides && typeof merged.wallpaperOverrides === "object" ? merged.wallpaperOverrides : {};
    if (!["ultra-clear", "liquid", "minimal"].includes(merged.glassTheme)) merged.glassTheme = "ultra-clear";
    if (!["normal", "low"].includes(merged.perfMode)) merged.perfMode = "normal";
    if (!["prism", "classic"].includes(merged.layoutMode)) merged.layoutMode = "prism";
    if (!["auto", "custom"].includes(merged.textColorMode)) merged.textColorMode = "auto";
    if (!/^#[a-f\d]{6}$/i.test(merged.customTextColor || "")) merged.customTextColor = "#ffffff";
    if (!["auto", "custom"].includes(merged.uiColorMode)) merged.uiColorMode = "auto";
    if (!/^#[a-f\d]{6}$/i.test(merged.customUiBgColor || "")) merged.customUiBgColor = "#ffffff";
    if (!/^#[a-f\d]{6}$/i.test(merged.customUiAccentColor || "")) merged.customUiAccentColor = "#7dd3fc";
    if (!["dark", "light"].includes(merged.lastWallpaperTone)) merged.lastWallpaperTone = "dark";
    if (!merged.weatherCity || typeof merged.weatherCity.lat !== "number" || typeof merged.weatherCity.lon !== "number") {
      merged.weatherCity = deepClone(base.weatherCity || { name: "北京", lat: 39.9042, lon: 116.4074 });
    }
    return merged;
  }

  function mergeDesktop(raw) {
    const defaultWidgets = deepClone(cfg.DEFAULT_WIDGETS || {});
    const saved = raw && typeof raw === "object" ? raw : {};
    const widgets = {};
    const savedWidgets = saved.widgets && typeof saved.widgets === "object" ? saved.widgets : {};
    for (const key of new Set([...Object.keys(defaultWidgets), ...Object.keys(savedWidgets)])) {
      widgets[key] = { ...(defaultWidgets[key] || {}), ...(savedWidgets[key] || {}) };
    }
    return {
      widgets,
      todos: Array.isArray(saved.todos) ? saved.todos : [],
      memo: typeof saved.memo === "string" ? saved.memo : "",
      musicPlaylists: Array.isArray(saved.musicPlaylists) ? saved.musicPlaylists : [],
      musicQueue: Array.isArray(saved.musicQueue) ? saved.musicQueue : []
    };
  }

  function loadInitialItems() {
    const saved = readJSON(KEYS.ITEMS, null);
    if (Array.isArray(saved)) return saved;
    return deepClone(cfg.DEFAULT_ITEMS || []);
  }

  function loadInitialProfiles() {
    const saved = readJSON(KEYS.PROFILES, []);
    return Array.isArray(saved) ? saved : [];
  }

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
      try { fn(data); } catch (err) { console.error(`[PrismStore] listener error (${event}):`, err); }
    }
  }

  // IndexedDB "prism-assets-db" store "icons"
  const ICON_DB_NAME = "prism-assets-db";
  const ICON_STORE_NAME = "icons";
  let iconDbPromise = null;
  const iconObjectUrls = new Map();

  function openIconDB() {
    if (iconDbPromise) return iconDbPromise;
    if (typeof indexedDB === "undefined") return Promise.reject(new Error("IndexedDB unavailable"));
    iconDbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(ICON_DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(ICON_STORE_NAME)) {
          req.result.createObjectStore(ICON_STORE_NAME, { keyPath: "id" });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => { db.close(); iconDbPromise = null; };
        resolve(db);
      };
      req.onerror = () => {
        iconDbPromise = null;
        reject(req.error);
      };
    });
    return iconDbPromise;
  }

  async function putIconBlob(id, blob) {
    if (!id || !blob) return null;
    const db = await openIconDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(ICON_STORE_NAME, "readwrite");
      const req = tx.objectStore(ICON_STORE_NAME).put({ id: String(id), blob, updatedAt: Date.now() });
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
    if (iconObjectUrls.has(id)) {
      try { URL.revokeObjectURL(iconObjectUrls.get(id)); } catch { /* 忽略 */ }
      iconObjectUrls.delete(id);
    }
    return id;
  }

  async function getIconURL(id) {
    if (!id) return null;
    if (iconObjectUrls.has(id)) return iconObjectUrls.get(id);
    try {
      const db = await openIconDB();
      const record = await new Promise((resolve, reject) => {
        const tx = db.transaction(ICON_STORE_NAME, "readonly");
        const req = tx.objectStore(ICON_STORE_NAME).get(String(id));
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
      if (!record?.blob) return null;
      const url = URL.createObjectURL(record.blob);
      iconObjectUrls.set(id, url);
      return url;
    } catch {
      return null;
    }
  }

  async function deleteIconBlob(id) {
    if (!id) return;
    if (iconObjectUrls.has(id)) {
      try { URL.revokeObjectURL(iconObjectUrls.get(id)); } catch { /* 忽略 */ }
      iconObjectUrls.delete(id);
    }
    try {
      const db = await openIconDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(ICON_STORE_NAME, "readwrite");
        const req = tx.objectStore(ICON_STORE_NAME).delete(String(id));
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    } catch { /* 忽略 */ }
  }

  // Reactive store state
  const store = {
    settings: mergeSettings(readJSON(KEYS.SETTINGS, {})),
    desktop: mergeDesktop(readJSON(KEYS.DESKTOP, {})),
    items: loadInitialItems(),
    profiles: loadInitialProfiles(),

    on,
    off,
    emit,

    applyThemeVars() {
      if (typeof document === "undefined") return;
      const root = document.documentElement;
      const s = store.settings;
      const glassTheme = ["ultra-clear", "liquid", "minimal"].includes(s.glassTheme) ? s.glassTheme : "ultra-clear";
      const perfMode = ["normal", "low"].includes(s.perfMode) ? s.perfMode : "normal";
      const layoutMode = ["prism", "classic"].includes(s.layoutMode) ? s.layoutMode : "prism";
      const blur = Number.isFinite(Number(s.glassBlur)) ? Math.max(0, Math.min(24, Number(s.glassBlur))) : 11;
      const alpha = Number.isFinite(Number(s.glassAlpha)) ? Math.max(0.02, Math.min(0.45, Number(s.glassAlpha))) : 0.13;
      const wpTone = s.lastWallpaperTone === "light" ? "light" : "dark";
      const textColorMode = s.textColorMode === "custom" ? "custom" : "auto";
      const uiColorMode = s.uiColorMode === "custom" ? "custom" : "auto";

      const parseHex = (hex, fallback) => {
        const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(String(hex || "").trim());
        return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : fallback;
      };
      const lum = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

      root.dataset.glassTheme = glassTheme;
      root.dataset.perfMode = perfMode;
      root.dataset.layoutMode = layoutMode;
      root.dataset.wallpaperTone = wpTone;
      root.dataset.textColorMode = textColorMode;
      root.dataset.uiColorMode = uiColorMode;
      root.style.setProperty("--glass-blur", `${blur}px`);
      root.style.setProperty("--glass-alpha", String(alpha));

      if (textColorMode === "custom" && /^#[a-f\d]{6}$/i.test(s.customTextColor || "")) {
        const rgb = parseHex(s.customTextColor, [255, 255, 255]);
        const isLightText = lum(rgb) > 0.5;
        root.style.setProperty("--text-primary", `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.96)`);
        root.style.setProperty("--text-secondary", `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.78)`);
        root.style.setProperty("--text-muted", `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.58)`);
        root.style.setProperty("--text-shadow-soft", isLightText ? "0 1px 6px rgba(6, 15, 28, 0.58)" : "0 1px 4px rgba(255, 255, 255, 0.72)");
        root.style.setProperty("--text-shadow-strong", isLightText ? "0 2px 14px rgba(4, 12, 24, 0.76)" : "0 1px 10px rgba(255, 255, 255, 0.85)");
      } else {
        root.style.removeProperty("--text-primary");
        root.style.removeProperty("--text-secondary");
        root.style.removeProperty("--text-muted");
        root.style.removeProperty("--text-shadow-soft");
        root.style.removeProperty("--text-shadow-strong");
      }

      if (uiColorMode === "custom") {
        const bgRgb = parseHex(s.customUiBgColor, [255, 255, 255]);
        const acRgb = parseHex(s.customUiAccentColor, [125, 211, 252]);
        root.style.setProperty("--glass-rgb", `${bgRgb[0]}, ${bgRgb[1]}, ${bgRgb[2]}`);
        root.style.setProperty("--prism-cyan", s.customUiAccentColor || "#7dd3fc");
        root.style.setProperty("--prism-cyan-rgb", `${acRgb[0]}, ${acRgb[1]}, ${acRgb[2]}`);
      } else {
        root.style.removeProperty("--glass-rgb");
        root.style.removeProperty("--prism-cyan");
        root.style.removeProperty("--prism-cyan-rgb");
      }
    },

    setWallpaperTone(tone) {
      const normalized = tone === "light" ? "light" : "dark";
      if (store.settings.lastWallpaperTone === normalized && document.documentElement?.dataset?.wallpaperTone === normalized) {
        return normalized;
      }
      store.settings.lastWallpaperTone = normalized;
      writeJSON(KEYS.SETTINGS, store.settings);
      store.applyThemeVars();
      emit("wallpaper-tone-changed", normalized);
      return normalized;
    },

    saveSettings(patch) {
      if (patch && typeof patch === "object") {
        Object.assign(store.settings, patch);
      }
      writeJSON(KEYS.SETTINGS, store.settings);
      store.applyThemeVars();
      emit("settings-changed", store.settings);
      emit("theme-changed", store.settings);
      return store.settings;
    },

    updateSettings(patch) {
      return store.saveSettings(patch);
    },

    saveDesktop(patch) {
      if (patch && typeof patch === "object") {
        Object.assign(store.desktop, patch);
      }
      writeJSON(KEYS.DESKTOP, store.desktop);
      emit("desktop-changed", store.desktop);
      return store.desktop;
    },

    saveItems(nextItems) {
      if (Array.isArray(nextItems)) {
        store.items = nextItems;
      }
      writeJSON(KEYS.ITEMS, store.items);
      emit("items-changed", store.items);
      return store.items;
    },

    saveProfiles() {
      writeJSON(KEYS.PROFILES, store.profiles);
      emit("profiles-changed", store.profiles);
      return store.profiles;
    },

    getWidget(id) {
      if (!store.desktop.widgets) store.desktop.widgets = deepClone(cfg.DEFAULT_WIDGETS || {});
      if (!store.desktop.widgets[id]) {
        store.desktop.widgets[id] = deepClone(cfg.DEFAULT_WIDGETS?.[id] || { x: 4, y: 12, w: 300, h: 160, opacity: 1, locked: false, hidden: false });
      }
      return store.desktop.widgets[id];
    },

    updateWidget(id, patch) {
      const target = store.getWidget(id);
      if (patch && typeof patch === "object") Object.assign(target, patch);
      return store.saveDesktop();
    },

    resetWidgets() {
      store.desktop.widgets = deepClone(cfg.DEFAULT_WIDGETS || {});
      return store.saveDesktop();
    },

    saveProfile(name) {
      const cleanName = String(name || "").trim().slice(0, 32) || `方案 ${store.profiles.length + 1}`;
      const profile = {
        id: `prof-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name: cleanName,
        createdAt: Date.now(),
        settings: {
          glassTheme: store.settings.glassTheme,
          glassBlur: store.settings.glassBlur,
          glassAlpha: store.settings.glassAlpha,
          textColorMode: store.settings.textColorMode,
          customTextColor: store.settings.customTextColor,
          uiColorMode: store.settings.uiColorMode,
          customUiBgColor: store.settings.customUiBgColor,
          customUiAccentColor: store.settings.customUiAccentColor,
          mouseFollowStrength: store.settings.mouseFollowStrength,
          wheelPaging: store.settings.wheelPaging,
          perfMode: store.settings.perfMode,
          musicEnabled: store.settings.musicEnabled
        },
        widgets: deepClone(store.desktop.widgets || {})
      };
      store.profiles.push(profile);
      store.saveProfiles();
      return profile;
    },

    loadProfile(id) {
      const profile = store.profiles.find((p) => p && p.id === id);
      if (!profile) return false;
      if (profile.settings && typeof profile.settings === "object") {
        store.saveSettings(profile.settings);
      }
      if (profile.widgets && typeof profile.widgets === "object") {
        store.desktop.widgets = mergeDesktop({ widgets: profile.widgets }).widgets;
        store.saveDesktop();
      }
      emit("profile-loaded", profile);
      return true;
    },

    deleteProfile(id) {
      const before = store.profiles.length;
      store.profiles = store.profiles.filter((p) => p && p.id !== id);
      if (store.profiles.length !== before) {
        store.saveProfiles();
        return true;
      }
      return false;
    },

    exportProfile(id) {
      if (id) {
        const prof = store.profiles.find((p) => p && p.id === id);
        return prof ? JSON.stringify({ type: "prism-profile-v1", profile: prof }, null, 2) : null;
      }
      return JSON.stringify({
        type: "prism-backup-v1",
        exportedAt: Date.now(),
        settings: store.settings,
        desktop: store.desktop,
        items: store.items,
        profiles: store.profiles
      }, null, 2);
    },

    importProfile(rawJson) {
      try {
        const parsed = typeof rawJson === "string" ? JSON.parse(rawJson) : rawJson;
        if (!parsed || typeof parsed !== "object") return { ok: false, error: "格式无效" };
        if (parsed.type === "prism-profile-v1" && parsed.profile) {
          const p = parsed.profile;
          const imported = {
            id: `prof-${Date.now().toString(36)}`,
            name: String(p.name || "导入方案").slice(0, 32),
            createdAt: Date.now(),
            settings: p.settings && typeof p.settings === "object" ? p.settings : {},
            widgets: p.widgets && typeof p.widgets === "object" ? p.widgets : {}
          };
          store.profiles.push(imported);
          store.saveProfiles();
          return { ok: true, profile: imported };
        }
        if (parsed.type === "prism-backup-v1") {
          if (parsed.settings) {
            store.settings = mergeSettings(parsed.settings);
            store.saveSettings();
          }
          if (parsed.desktop) {
            store.desktop = mergeDesktop(parsed.desktop);
            store.saveDesktop();
          }
          if (Array.isArray(parsed.items)) {
            store.saveItems(parsed.items);
          }
          if (Array.isArray(parsed.profiles)) {
            store.profiles = parsed.profiles;
            store.saveProfiles();
          }
          return { ok: true, backup: true };
        }
        return { ok: false, error: "不支持的方案文件格式" };
      } catch (err) {
        return { ok: false, error: err?.message || "JSON 解析失败" };
      }
    },

    putIconBlob,
    getIconURL,
    deleteIconBlob
  };

  // Cross-tab storage synchronization
  if (typeof window !== "undefined") {
    window.addEventListener("storage", (event) => {
      if (!event.key) return;
      if (event.key === KEYS.SETTINGS) {
        const next = readJSON(KEYS.SETTINGS, null);
        if (!next) return;
        const prevActive = store.settings.activeWallpaper;
        store.settings = mergeSettings(next);
        store.applyThemeVars();
        emit("settings-changed", store.settings);
        emit("theme-changed", store.settings);
        if (store.settings.activeWallpaper !== prevActive) {
          emit("active-wallpaper-synced", store.settings.activeWallpaper);
        }
      } else if (event.key === KEYS.DESKTOP) {
        const next = readJSON(KEYS.DESKTOP, null);
        if (!next) return;
        store.desktop = mergeDesktop(next);
        emit("desktop-changed", store.desktop);
      } else if (event.key === KEYS.ITEMS) {
        const next = readJSON(KEYS.ITEMS, null);
        if (!Array.isArray(next)) return;
        store.items = next;
        emit("items-changed", store.items);
      } else if (event.key === KEYS.PROFILES) {
        const next = readJSON(KEYS.PROFILES, null);
        if (!Array.isArray(next)) return;
        store.profiles = next;
        emit("profiles-changed", store.profiles);
      }
    });

    window.PrismStore = store;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = store;
  }
})();
