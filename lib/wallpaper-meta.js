"use strict";
// Only fetch missing project metadata once per local catalog entry.
const WallpaperMeta = (() => {
  const ALLOWED_BASES = ["http://127.0.0.1:43198", "http://127.0.0.1:43197"];
  let defaultBase = ALLOWED_BASES[0];
  const cache = new Map();
  const key = (item) => item.id + "@" + (item.projectMtime || item.mtime || 0);

  function normalizeBase(url) {
    const clean = String(url || "").trim().replace(/\/+$/, "");
    return ALLOWED_BASES.includes(clean) ? clean : defaultBase;
  }
  function setBase(url) {
    defaultBase = normalizeBase(url);
    return defaultBase;
  }
  function resolveBase(item) {
    const ref = item?.projectURL || item?.url || item?.previewURL || "";
    try {
      const origin = new URL(ref).origin;
      if (ALLOWED_BASES.includes(origin)) return origin;
    } catch { /* 忽略 */ }
    if (typeof window !== "undefined" && typeof window.PrismWallpaper?.getBridgeBase === "function") {
      return normalizeBase(window.PrismWallpaper.getBridgeBase());
    }
    return defaultBase;
  }

  function get(item) {
    if (item.contentRating) return { contentRating: WorkshopQuery.rating(item.contentRating), tags: item.tags || [] };
    return cache.get(key(item)) || { contentRating: "Unknown", tags: [] };
  }

  let pending;
  async function load(items) {
    if (pending) await pending;
    const queue = items.filter((item) => item.steam && !item.contentRating && !cache.has(key(item)));
    if (!queue.length) return;
    async function worker() {
      while (queue.length) {
        const item = queue.shift();
        try {
          const base = resolveBase(item);
          const res = await fetch(base + "/project/" + encodeURIComponent(item.id) + "/project.json", {
            signal: AbortSignal.timeout(2500)
          });
          if (!res.ok) continue;
          const project = await res.json();
          cache.set(key(item), {
            contentRating: WorkshopQuery.rating(project.contentrating),
            tags: Array.isArray(project.tags) ? project.tags.filter((x) => typeof x === "string").slice(0, 32) : []
          });
        } catch { /* Missing or offline entries remain unrated. */ }
      }
    }
    pending = Promise.all(Array.from({ length: Math.min(queue.length, 6) }, worker)).finally(() => { pending = null; });
    await pending;
  }

  function populateSelect(select, allowUnknown = false) {
    if (!select) return;
    select.add(new Option("年龄分级", ""));
    for (const [ratingKey, text] of Object.entries(WorkshopQuery.ratings)) {
      const opt = new Option(text, ratingKey);
      opt.title = ratingKey;
      select.add(opt);
    }
    if (allowUnknown) select.add(new Option("未分级", "Unknown"));
  }

  return { get, load, populateSelect, setBase };
})();
if (typeof window !== "undefined") window.WallpaperMeta = WallpaperMeta;
