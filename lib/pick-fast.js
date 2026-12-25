"use strict";
// Small first-paint images are separate from the renderer's existing package
// and poster caches. No extra decoder or hidden player is started.
const PickFast = (() => {
  const max = 5;
  const pinKey = "prism-quick-pins";
  const autoKey = "prism-quick-active";
  const pinSlot = (id) => "prism-quick-cover:" + id;
  const itemKey = "prism-quick-item";
  const ALLOWED_BASES = ["http://127.0.0.1:43198/", "http://127.0.0.1:43197/"];
  let primaryBase = ALLOWED_BASES[0];

  const get = (k, f = null) => {
    try { return JSON.parse(localStorage.getItem(k)) ?? f; } catch { return f; }
  };
  function put(k, value) {
    try { localStorage.setItem(k, JSON.stringify(value)); return true; } catch { return false; }
  }
  function drop(k) {
    try { localStorage.removeItem(k); } catch { /* 忽略 */ }
  }
  function normalizeBase(url) {
    const s = String(url || "").trim().replace(/\/+$/, "") + "/";
    return ALLOWED_BASES.includes(s) ? s : primaryBase;
  }
  function setBase(url) {
    primaryBase = normalizeBase(url);
    return primaryBase;
  }
  function getBase() {
    return primaryBase;
  }
  function isAllowedUrl(u) {
    return !u || (typeof u === "string" && ALLOWED_BASES.some((b) => u.startsWith(b)));
  }
  function pins() {
    const list = get(pinKey, []);
    return Array.isArray(list)
      ? [...new Set(list.filter((id) => typeof id === "string" && id.length > 0 && id.length <= 160))].slice(0, max)
      : [];
  }
  const pinned = (id) => pins().includes(id);
  const active = (id) => get("prism-settings", {}).activeWallpaper === id;
  const stamp = (i) => [i.id, i.mtime || i.createdAt || 0, i.size || 0, i.previewURL || ""].join("|");

  function validItem(i) {
    if (!i?.steam || !/^steam-[a-z0-9]+$/i.test(i.id)) return false;
    if (!["video", "scene", "web", "image"].includes(i.type)) return false;
    if (i.type === "scene" && typeof i.isolated !== "boolean") return false;
    const urlsOk = [i.previewURL, i.projectURL, i.pkgURL, i.url].every(isAllowedUrl);
    if (!urlsOk) return false;
    if (i.type === "web" || i.type === "scene") {
      return ALLOWED_BASES.some((b) => i.projectURL === b + "project/" + i.id + "/");
    }
    return !!i.url;
  }

  function last(id) {
    const i = get(itemKey);
    return i?.id === id && validItem(i) ? i : null;
  }

  function remember(i) {
    if (!validItem(i) || !active(i.id)) return;
    try {
      const small = { ...i };
      if (i.projectMeta?.general?.properties) {
        small.projectMeta = { ...i.projectMeta, general: { ...i.projectMeta.general, properties: undefined } };
      }
      const s = JSON.stringify(small);
      if (s.length > 100000) { drop(itemKey); return; }
      if (localStorage.getItem(itemKey) !== s) localStorage.setItem(itemKey, s);
    } catch { /* 忽略 */ }
  }

  function cover(id) {
    const c = get(pinSlot(id)) || get(autoKey);
    if (
      c?.id !== id ||
      typeof c.dataUrl !== "string" ||
      c.dataUrl.length > 155000 ||
      !/^data:image\/(?:webp|jpeg|png);base64,[a-z0-9+/=]+$/i.test(c.dataUrl)
    ) return null;
    return c;
  }

  const pending = new Map();
  async function makeCover(i) {
    let src;
    const poster = get("pick-active-poster");
    const usePoster =
      i.type !== "web" &&
      !i.isolated &&
      poster?.id === i.id &&
      /^data:image\/(?:webp|jpeg|png);base64,/i.test(poster.dataUrl);
    if (usePoster) src = poster.dataUrl;
    else if (typeof i.previewURL === "string" && ALLOWED_BASES.some((b) => i.previewURL.startsWith(b + "preview?"))) src = i.previewURL;
    else if (i.thumbBlob || (i.type === "image" && i.blob)) src = URL.createObjectURL(i.thumbBlob || i.blob);
    if (!src) return null;
    const image = new Image();
    try {
      image.crossOrigin = "anonymous";
      image.decoding = "async";
      image.src = src;
      await image.decode();
      const w = image.naturalWidth;
      const h = image.naturalHeight;
      if (!w || !h) return null;
      const c = document.createElement("canvas");
      for (const edge of [1152, 768, 480]) {
        const scale = Math.min(1, edge / Math.max(w, h));
        c.width = Math.max(1, Math.round(w * scale));
        c.height = Math.max(1, Math.round(h * scale));
        c.getContext("2d", { alpha: false }).drawImage(image, 0, 0, c.width, c.height);
        const b = await new Promise((done) => c.toBlob(done, "image/webp", 0.79));
        if (!b || b.size > 110000) continue;
        const dataUrl = await new Promise((done, fail) => {
          const r = new FileReader();
          r.onload = () => done(r.result);
          r.onerror = fail;
          r.readAsDataURL(b);
        });
        return {
          id: i.id,
          v: 2,
          kind: i.type === "video" ? "video" : i.type === "image" ? "static" : "canvas",
          stamp: stamp(i),
          dataUrl,
          quick: true,
          settled: false
        };
      }
    } catch { /* 忽略 */ } finally {
      if (src.startsWith("blob:")) URL.revokeObjectURL(src);
      image.removeAttribute("src");
    }
    return null;
  }

  function prepare(i) {
    if (!i || i.css || (!active(i.id) && !pinned(i.id))) return Promise.resolve(false);
    const key = stamp(i);
    if (pending.has(key)) return pending.get(key);
    const task = (async () => {
      const old = cover(i.id);
      const next = old?.stamp === key ? old : await makeCover(i);
      if (!next || (!active(i.id) && !pinned(i.id))) return false;
      const slot = pinned(i.id) ? pinSlot(i.id) : autoKey;
      if (get(slot)?.stamp === key) return true;
      if (!put(slot, next)) return false;
      if (slot !== autoKey && get(autoKey)?.id === i.id) drop(autoKey);
      return true;
    })().catch(() => false).finally(() => pending.delete(key));
    pending.set(key, task);
    return task;
  }

  function idle(i) {
    if (!i || i.css) return;
    const job = () => {
      if (!active(i.id)) return;
      remember(i);
      if (pinned(i.id) || i.isolated || i.type === "web" || get("pick-active-poster")?.id !== i.id) prepare(i);
    };
    if (typeof requestIdleCallback === "function") requestIdleCallback(job, { timeout: 1500 });
    else setTimeout(job, 350);
  }

  function unpin(id) {
    const list = pins().filter((k) => k !== id);
    if (!put(pinKey, list)) return false;
    drop(pinSlot(id));
    return true;
  }

  function pin(id) {
    const list = pins();
    if (list.includes(id)) return true;
    return list.length < max && put(pinKey, [...list, id]);
  }

  function forget(id) {
    unpin(id);
    if (get(autoKey)?.id === id) drop(autoKey);
    if (get(itemKey)?.id === id) drop(itemKey);
  }

  function prune(items) {
    const available = new Set(items.filter((i) => i.steam).map((i) => i.id));
    if (!available.size) return;
    for (const id of pins()) if (id.startsWith("steam-") && !available.has(id)) forget(id);
    const old = get(itemKey);
    if (old?.id && !available.has(old.id)) drop(itemKey);
  }

  function clear() {
    for (const id of pins()) drop(pinSlot(id));
    drop(pinKey);
    drop(autoKey);
    drop(itemKey);
  }

  async function trim(cache, limit) {
    const keys = await cache.keys();
    if (keys.length <= limit) return;
    const ids = new Set(pins());
    const keep = (req) => {
      try {
        const path = new URL(req.url).pathname.split("/");
        return (path[1] === "poster" || path[1] === "project") && ids.has(decodeURIComponent(path[2]));
      } catch { return false; }
    };
    const order = keys.filter((x) => !keep(x)).concat(keys.filter(keep));
    for (const key of order.slice(0, keys.length - limit)) await cache.delete(key);
  }

  return { max, setBase, getBase, pins, pinned, validItem, last, remember, cover, prepare, idle, pin, unpin, forget, prune, clear, trim };
})();
if (typeof window !== "undefined") window.PickFast = PickFast;
