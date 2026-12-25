"use strict";

(() => {
  const SUB_KEY = "prismSubscriptionsV1";
  const SUB_META_KEY = "prismSubMetaV1";
  const LAYOUT_PREF_KEY = "prism-wp-layout";
  const WORKSHOP_PAGE_SIZE = 24;
  const JOB_STATES = {
    queued: "已排队",
    sending: "订阅中…",
    accepted: "已订阅",
    error: "重试订阅"
  };

  let mounted = false;
  let rootEl = null;
  let refs = null;
  let activeTab = "local"; // "local" | "favorites" | "workshop" | "downloads"
  let layoutMode = "grid"; // "grid" | "masonry"
  let tuningOpen = false;
  let importOpen = false;
  let previewItem = null;

  // Local library state
  let localQuery = "";
  let localType = "all";
  let localAge = "";
  let localSearchTimer = 0;
  let localRenderToken = 0;
  let objectUrls = [];
  let cachedLibrary = [];
  let steamConnected = false;

  // Workshop discovery state (lazy — initialized only on first visit to Workshop tab)
  let wsStarted = false;
  let wsWebMode = false;
  let wsSort = "trend";
  let wsGenre = "";
  let wsExpanded = false;
  let wsQueryObj = null;
  let wsListing = null;
  let wsRevision = 0;
  let wsFetchTimer = 0;
  const wsCache = new Map();
  let wsSeed = null;
  let wsSeedPromise = null;
  let wsLiveDownUntil = 0;
  let wsRetryAfterWatt = false;
  let wsWattBusy = false;
  let wsWattTimer = 0;
  let wsWaitingForSteam = false;
  let wsPreviewModalItem = null;

  // Background subscription queue & live Steam `/api/downloads` progress
  const jobs = new Map();
  const bridgeDownloads = new Map();
  let subMetaMap = {};
  let storageChangedRev = 0;
  let downloadPollTimer = 0;
  let downloadPolling = false;
  let syncAfterInstallTimer = 0;
  let lastAutoSyncAt = 0;
  let statsTimer = 0;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function makeSvg(pathD, { size = 14, fill = "none" } = {}) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("fill", fill);
    svg.style.width = size + "px";
    svg.style.height = size + "px";
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", pathD);
    svg.append(path);
    return svg;
  }

  function showToast(message) {
    if (typeof window.PrismDesktop?.showToast === "function") {
      window.PrismDesktop.showToast(message);
      return;
    }
    const toast = document.getElementById("toast");
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("is-visible");
    clearTimeout(toast._prismTimer);
    toast._prismTimer = setTimeout(() => toast.classList.remove("is-visible"), 2800);
  }

  function getSubKey() {
    return window.PrismConfig?.SUB_KEY || SUB_KEY;
  }

  function readSubMeta() {
    try {
      const raw = localStorage.getItem(SUB_META_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  function saveSubMeta(id, meta) {
    if (!id || !meta) return;
    subMetaMap[id] = { ...(subMetaMap[id] || {}), ...meta, savedAt: Date.now() };
    const entries = Object.entries(subMetaMap);
    if (entries.length > 120) {
      entries.sort((a, b) => (b[1].savedAt || 0) - (a[1].savedAt || 0));
      subMetaMap = Object.fromEntries(entries.slice(0, 120));
    }
    try {
      localStorage.setItem(SUB_META_KEY, JSON.stringify(subMetaMap));
    } catch { /* ignore */ }
  }

  function isPageVisible() {
    if (!mounted || !rootEl || document.hidden) return false;
    return rootEl.classList.contains("is-active");
  }

  function formatCount(n) {
    const num = Number(n);
    if (!Number.isFinite(num)) return "";
    return num >= 10000 ? (num / 10000).toFixed(1) + " 万" : num.toLocaleString("zh-CN");
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return "";
    if (n >= 1073741824) return (n / 1073741824).toFixed(2) + " GB";
    if (n >= 1048576) return (n / 1048576).toFixed(1) + " MB";
    return Math.max(1, Math.ceil(n / 1024)) + " KB";
  }

  function safeSteamThumb(url) {
    if (!/^https:\/\/(?:[\w.-]+\.)?(?:steamstatic\.com|steamcontent\.com|steamusercontent\.com|akamaihd\.net)\//i.test(url || "")) {
      return "";
    }
    return url;
  }

  function wpApi() {
    return window.PrismWallpaper || null;
  }

  function storeSettings() {
    return window.PrismStore?.settings || {};
  }

  function saveStoreSettings() {
    if (typeof window.PrismStore?.saveSettings === "function") {
      window.PrismStore.saveSettings();
    } else if (typeof window.PrismStore?.emit === "function") {
      window.PrismStore.emit("settings-changed", storeSettings());
    }
  }

  function getInstalledWorkshopMap() {
    const map = new Map();
    for (const item of cachedLibrary) {
      if (item?.workshopId) map.set(String(item.workshopId), item);
      else if (typeof item?.id === "string" && /^steam-\d+$/.test(item.id)) map.set(item.id.slice(6), item);
    }
    return map;
  }

  async function refreshCatalogCache() {
    const wp = wpApi();
    if (!wp?.getLibrary) return cachedLibrary;
    try {
      const list = await wp.getLibrary();
      if (Array.isArray(list)) cachedLibrary = list;
    } catch { /* ignore */ }
    return cachedLibrary;
  }

  async function nativeSend(action, input = {}) {
    const wp = wpApi();
    if (typeof wp?.nativeSend === "function") {
      return wp.nativeSend(action, input);
    }
    const host = window.PrismConfig?.NATIVE_HOST || "com.pickwallpaper.prism";
    return new Promise((resolve, reject) => {
      if (typeof chrome === "undefined" || !chrome.runtime?.sendNativeMessage) {
        reject(Error("当前环境未连接本机助手"));
        return;
      }
      const timer = setTimeout(() => reject(Error("本地服务响应超时")), action.startsWith("we-") ? 32000 : 19000);
      try {
        chrome.runtime.sendNativeMessage(host, { ...input, action }, (result) => {
          clearTimeout(timer);
          const err = chrome.runtime.lastError;
          if (err || !result) reject(Error("未连接到本机助手，请运行 bridge/注册本机助手.bat 并重载扩展"));
          else if (!result.ok) reject(Error(result.error || "请求未完成"));
          else resolve(result);
        });
      } catch {
        clearTimeout(timer);
        reject(Error("未连接到本地服务"));
      }
    });
  }

  async function bridgeFetch(path, opts = {}) {
    const wp = wpApi();
    if (typeof wp?.bridgeFetch === "function") {
      return wp.bridgeFetch(path, opts);
    }
    const primary = window.PrismConfig?.BRIDGE_PRIMARY || "http://127.0.0.1:43198";
    const fallback = window.PrismConfig?.BRIDGE_FALLBACK || "http://127.0.0.1:43197";
    for (const base of [primary, fallback]) {
      try {
        const res = await fetch(base + path, {
          cache: "no-store",
          signal: opts.signal || AbortSignal.timeout(opts.timeout || 6000),
          ...opts
        });
        if (res.ok) return res;
      } catch { /* try fallback port */ }
    }
    throw Error("本地桥接服务未连接");
  }

  function applyLayoutMode(mode) {
    layoutMode = mode === "masonry" ? "masonry" : "grid";
    try { localStorage.setItem(LAYOUT_PREF_KEY, layoutMode); } catch { /* ignore */ }
    if (!refs) return;
    const isMasonry = layoutMode === "masonry";
    refs.localGrid.classList.toggle("is-masonry", isMasonry);
    refs.wsGrid.classList.toggle("is-masonry", isMasonry);
    refs.layoutGridBtn.classList.toggle("is-active", !isMasonry);
    refs.layoutGridBtn.setAttribute("aria-pressed", String(!isMasonry));
    refs.layoutMasonryBtn.classList.toggle("is-active", isMasonry);
    refs.layoutMasonryBtn.setAttribute("aria-pressed", String(isMasonry));
  }

  /* =========================================================================
   * Live Temporary Wallpaper Preview
   * ========================================================================= */

  function updatePreviewBar() {
    if (!refs) return;
    const active = Boolean(previewItem);
    refs.previewBar.hidden = !active;
    rootEl.classList.toggle("is-previewing", active);
    refs.shell.style.opacity = active ? "0.18" : "";
    refs.shell.style.pointerEvents = active ? "none" : "";
    if (active) {
      refs.previewTitle.textContent = `正在预览：「${previewItem.name || previewItem.id}」`;
    }
  }

  async function startPreview(item) {
    if (!item) return;
    previewItem = item;
    updatePreviewBar();
    const wp = wpApi();
    try {
      if (typeof wp?.previewWallpaper === "function") {
        await wp.previewWallpaper(item);
      } else if (typeof wp?.applyWallpaper === "function") {
        await wp.applyWallpaper(item.id, { preview: true });
      }
    } catch {
      showToast("暂无法预览此壁纸");
    }
  }

  async function cancelPreview() {
    if (!previewItem) return;
    previewItem = null;
    updatePreviewBar();
    const wp = wpApi();
    try {
      if (typeof wp?.cancelPreview === "function") {
        await wp.cancelPreview();
      }
    } catch { /* ignore */ }
  }

  async function confirmPreview() {
    if (!previewItem) return;
    const target = previewItem;
    previewItem = null;
    updatePreviewBar();
    await applyLocalWallpaper(target);
  }

  async function applyLocalWallpaper(item) {
    if (!item) return false;
    const wp = wpApi();
    if (!wp?.applyWallpaper) return false;
    try {
      if (previewItem) {
        previewItem = null;
        updatePreviewBar();
      }
      if (item.steam && !steamConnected && typeof wp.connectSteam === "function") {
        await wp.connectSteam({ silent: true, force: false });
      }
      await wp.applyWallpaper(item.id);
      syncActiveCardStates();
      syncTuningDrawer();
      showToast(`已应用壁纸「${item.name || item.id}」`);
      return true;
    } catch {
      showToast("应用壁纸失败，请检查本地连接");
      return false;
    }
  }

  function getActiveWallpaperId() {
    const wp = wpApi();
    return wp?.getCurrentItem?.()?.id || storeSettings().activeWallpaper || "";
  }

  function syncActiveCardStates() {
    if (!refs) return;
    const activeId = getActiveWallpaperId();
    refs.localGrid.querySelectorAll(".wp-card").forEach((card) => {
      const isActive = card.dataset.wallpaperId === activeId;
      card.classList.toggle("is-active", isActive);
      const applyBtn = card.querySelector(".wp-card__action-btn--apply");
      if (applyBtn) applyBtn.textContent = isActive ? "使用中" : "应用壁纸";
      const activeBadge = card.querySelector(".wp-card__badge--active");
      if (activeBadge) activeBadge.hidden = !isActive;
    });
  }

  function updateTabCounts() {
    if (!refs) return;
    const wp = wpApi();
    const total = cachedLibrary.length;
    let favCount = 0;
    for (const item of cachedLibrary) {
      const fav = wp?.isFavorite ? wp.isFavorite(item.id) : (storeSettings().favorites || []).includes(item.id);
      if (fav) favCount++;
    }
    refs.localTabCount.textContent = String(total);
    refs.localTabCount.hidden = total === 0;
    refs.favTabCount.textContent = String(favCount);
    refs.favTabCount.hidden = favCount === 0;
  }

  function revokeLocalObjectUrls() {
    for (const url of objectUrls) {
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    }
    objectUrls = [];
  }

  /* =========================================================================
   * Local & Favorites Library Rendering
   * ========================================================================= */

  async function renderLocalLibrary() {
    if (!mounted || !refs) return;
    const token = ++localRenderToken;
    const wp = wpApi();
    const items = await refreshCatalogCache();
    if (steamConnected && window.WallpaperMeta?.load) {
      try { await window.WallpaperMeta.load(items); } catch { /* ignore */ }
    }
    if (token !== localRenderToken) return;

    updateTabCounts();
    revokeLocalObjectUrls();

    const activeId = getActiveWallpaperId();
    const isFavTab = activeTab === "favorites";
    const sortMode = refs.localSort.value || storeSettings().librarySort || "favorite";
    const isFav = (id) => (wp?.isFavorite ? wp.isFavorite(id) : (storeSettings().favorites || []).includes(id));
    const isPinned = (id) => Boolean(window.PickFast?.pinned?.(id));

    const filtered = items.filter((item) => {
      if (!item) return false;
      if (isFavTab && !isFav(item.id)) return false;
      if (localType === "pinned" && !isPinned(item.id)) return false;
      if (!["all", "pinned"].includes(localType) && item.type !== localType) return false;
      if (localAge && window.WallpaperMeta?.get) {
        if (window.WallpaperMeta.get(item).contentRating !== localAge) return false;
      }
      if (localQuery) {
        const hay = `${item.name || ""} ${item.workshopId || ""} ${item.type || ""} ${item.source || ""}`.toLowerCase();
        if (!hay.includes(localQuery)) return false;
      }
      return true;
    });

    const byName = (a, b) => String(a.name || "").localeCompare(String(b.name || ""), "zh-CN");
    filtered.sort((a, b) => {
      if (sortMode === "name") return byName(a, b);
      if (sortMode === "type") return String(a.type || "").localeCompare(String(b.type || "")) || byName(a, b);
      if (sortMode === "newest") return (b.createdAt || b.mtime || 0) - (a.createdAt || a.mtime || 0) || byName(a, b);
      return Number(isFav(b.id)) - Number(isFav(a.id)) || byName(a, b);
    });

    refs.localSummary.textContent = isFavTab
      ? `已收藏 ${filtered.length} 张壁纸`
      : `共 ${filtered.length} / ${items.length} 张`;

    if (!filtered.length) {
      const empty = el("div", "wp-empty");
      const p = el("p", "", isFavTab
        ? "还没有收藏的壁纸，悬停在壁纸卡片上点击 ♡ 即可收藏"
        : "没有符合当前筛选条件的壁纸");
      p.style.margin = "0 0 12px";
      empty.append(p);
      if (isFavTab) {
        const goLocal = el("button", "prism-btn prism-btn--primary", "浏览全部壁纸");
        goLocal.type = "button";
        goLocal.addEventListener("click", () => switchTab("local"));
        empty.append(goLocal);
      } else if (localQuery || localType !== "all" || localAge) {
        const resetBtn = el("button", "prism-btn", "重置筛选");
        resetBtn.type = "button";
        resetBtn.addEventListener("click", () => {
          localQuery = "";
          localType = "all";
          localAge = "";
          refs.localSearch.value = "";
          refs.localType.value = "all";
          refs.localAge.value = "";
          renderLocalLibrary();
        });
        empty.append(resetBtn);
      }
      refs.localGrid.replaceChildren(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const item of filtered) {
      frag.append(createLocalCard(item, {
        active: item.id === activeId,
        favorite: isFav(item.id),
        pinned: isPinned(item.id)
      }));
    }
    refs.localGrid.replaceChildren(frag);
  }

  function createLocalCard(item, { active, favorite, pinned }) {
    const card = el("article", "wp-card" + (active ? " is-active" : ""));
    card.dataset.wallpaperId = item.id;
    card.dataset.type = item.type || "image";
    const meta = window.WallpaperMeta?.get ? window.WallpaperMeta.get(item) : { contentRating: "Unknown" };
    card.dataset.age = meta.contentRating || "Unknown";

    // Media wrapper matching styles/wallpaper-center.css (.wp-card__media + .wp-card__img)
    const media = el("div", "wp-card__media");
    if (item.css) {
      media.style.background = item.css;
    } else if (item.steam && item.previewURL) {
      const img = el("img", "wp-card__img");
      img.src = item.previewURL;
      img.alt = "";
      img.loading = "lazy";
      img.decoding = "async";
      media.append(img);
    } else if (item.thumbBlob) {
      const url = URL.createObjectURL(item.thumbBlob);
      objectUrls.push(url);
      const img = el("img", "wp-card__img");
      img.src = url;
      img.alt = "";
      img.loading = "lazy";
      media.append(img);
    } else if (item.blob || item.url) {
      const url = item.blob ? URL.createObjectURL(item.blob) : item.url;
      if (item.blob) objectUrls.push(url);
      if (item.type === "video") {
        const video = el("video");
        video.src = url;
        video.muted = true;
        video.playsInline = true;
        video.preload = "metadata";
        media.append(video);
      } else {
        const img = el("img", "wp-card__img");
        img.src = url;
        img.alt = "";
        img.loading = "lazy";
        media.append(img);
      }
    }

    // Top badges (.wp-card__badges)
    const badges = el("div", "wp-card__badges");
    const leftGroup = el("div");
    Object.assign(leftGroup.style, { display: "flex", gap: "5px", flexWrap: "wrap" });
    const typeLabel = item.steam
      ? `Steam · ${({ video: "视频", image: "图片", scene: "Scene", web: "Web" })[item.type] || item.type}`
      : item.css ? "内置" : item.type === "video" ? "动态视频" : "静态图片";
    leftGroup.append(el("span", "wp-card__badge", typeLabel));
    if (pinned) {
      leftGroup.append(el("span", "wp-card__badge wp-card__badge--pinned", "优先缓存"));
    }
    const activeBadge = el("span", "wp-card__badge wp-card__badge--active", "当前壁纸");
    activeBadge.hidden = !active;
    badges.append(leftGroup, activeBadge);

    // Bottom overlay footer + hover glass action bar
    const footer = el("div", "wp-card__footer");
    const title = el("div", "wp-card__title", item.name || item.id);
    title.title = item.name || item.id;
    const ratingText = window.WorkshopQuery?.ratingText && meta.contentRating && meta.contentRating !== "Unknown"
      ? window.WorkshopQuery.ratingText(meta.contentRating)
      : "";
    const metaLine = el("div", "wp-card__meta", [
      item.source || (item.steam ? "Steam 创意工坊" : item.css ? "Pick 内置" : "本地壁纸"),
      ratingText,
      item.size ? formatBytes(item.size) : ""
    ].filter(Boolean).join(" · "));

    const actions = el("div", "wp-card__actions");

    const favBtn = el("button", "wp-card__action-btn wp-card__action-btn--fav" + (favorite ? " is-favorite" : ""));
    favBtn.type = "button";
    favBtn.title = favorite ? "取消收藏" : "收藏";
    favBtn.setAttribute("aria-label", favBtn.title);
    favBtn.setAttribute("aria-pressed", String(favorite));
    favBtn.append(
      makeSvg("M12 20.4s-7.4-4.7-9.2-8.7C1.5 8.8 3.2 5.4 6.6 5.1c2-.2 3.7.9 5.4 2.8 1.7-1.9 3.4-3 5.4-2.8 3.4.3 5.1 3.7 3.8 6.6-1.8 4-9.2 8.7-9.2 8.7Z", {
        size: 13,
        fill: favorite ? "currentColor" : "none"
      })
    );
    favBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      const wp = wpApi();
      if (typeof wp?.toggleFavorite === "function") {
        wp.toggleFavorite(item.id);
      } else {
        const s = storeSettings();
        const cur = Array.isArray(s.favorites) ? s.favorites : [];
        s.favorites = cur.includes(item.id) ? cur.filter((x) => x !== item.id) : [...cur, item.id];
        saveStoreSettings();
      }
      renderLocalLibrary();
    });

    const previewBtn = el("button", "wp-card__action-btn", "预览");
    previewBtn.type = "button";
    previewBtn.title = "在背景临时预览壁纸";
    previewBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      startPreview(item);
    });

    actions.append(favBtn, previewBtn);

    if (!item.css && window.PickFast) {
      const pinBtn = el("button", "wp-card__action-btn wp-card__action-btn--pin" + (pinned ? " is-pinned" : ""), pinned ? "已缓存" : "优先缓存");
      pinBtn.type = "button";
      pinBtn.title = pinned ? "取消优先缓存" : "优先缓存启动图以实现 0ms 秒开";
      pinBtn.addEventListener("click", async (event) => {
        event.stopPropagation();
        if (window.PickFast.pinned(item.id)) {
          window.PickFast.unpin(item.id);
          showToast(`已取消「${item.name}」的优先缓存`);
        } else {
          if (!window.PickFast.pin(item.id)) {
            const max = window.PickFast.max || 5;
            showToast(window.PickFast.pins().length >= max
              ? `最多优先缓存 ${max} 张壁纸，请先取消其他项目`
              : "本地存储空间不足，无法优先缓存");
            return;
          }
          showToast(`已为「${item.name}」开启优先缓存`);
          try { await window.PickFast.prepare(item); } catch { /* ignore */ }
        }
        renderLocalLibrary();
        syncTuningDrawer();
      });
      actions.append(pinBtn);
    }

    const applyBtn = el("button", "wp-card__action-btn wp-card__action-btn--apply", active ? "使用中" : "应用壁纸");
    applyBtn.type = "button";
    applyBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      applyLocalWallpaper(item);
    });
    actions.append(applyBtn);

    if (!item.css) {
      const delBtn = el("button", "wp-card__action-btn wp-card__action-btn--delete");
      delBtn.type = "button";
      delBtn.title = item.steam ? "删除壁纸源文件" : item.blob ? "删除壁纸或源文件" : "移除网址壁纸";
      delBtn.setAttribute("aria-label", delBtn.title);
      delBtn.append(makeSvg("M4 7h16M9 7V4h6v3m-9 0 1 14h10l1-14M10 11v6m4-6v6", { size: 13 }));
      delBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        wpApi()?.showRemovalDialog?.(item);
      });
      actions.append(delBtn);
    }

    footer.append(title, metaLine, actions);
    card.append(media, badges, footer);
    card.addEventListener("click", () => applyLocalWallpaper(item));
    return card;
  }

  /* =========================================================================
   * Background Subscription Queue + Real-time `/api/downloads` Polling
   * ========================================================================= */

  function readSessionSubscriptions() {
    if (typeof chrome === "undefined" || !chrome.storage?.session) return;
    const key = getSubKey();
    const rev = storageChangedRev;
    chrome.storage.session.get(key).then((data) => {
      if (rev === storageChangedRev) receiveSubscriptions(data?.[key]);
    }).catch(() => {});
  }

  function receiveSubscriptions(data) {
    const latest = new Map(
      Object.entries(data || {}).filter(([id, j]) =>
        /^[1-9][0-9]{7,19}$/.test(id) &&
        j && Object.hasOwn(JOB_STATES, j.state) &&
        (j.state !== "accepted" || Date.now() - (j.at || 0) < 1800000)
      )
    );
    for (const [id, j] of jobs) {
      if (j.optimistic && !latest.has(id)) continue;
      if (!latest.has(id)) {
        jobs.delete(id);
        updateWorkshopSubscribeUI(id);
      }
    }
    for (const [id, j] of latest) {
      const old = jobs.get(id);
      if (old?.state === j.state && old.at === j.at && !old.optimistic) continue;
      jobs.set(id, j);
      updateWorkshopSubscribeUI(id);
    }
    updateDownloadIndicators();
    if (activeTab === "downloads") renderDownloadsTab();
    ensureDownloadPolling();
  }

  async function subscribeWorkshopItem(item) {
    const id = String(typeof item === "object" ? item.id : item);
    if (!/^[1-9][0-9]{7,19}$/.test(id)) return;
    const current = jobs.get(id);
    if (current && current.state !== "error") return;

    if (typeof item === "object" && item) {
      saveSubMeta(id, {
        title: item.title || item.name || ("创意工坊 #" + id),
        preview: item.preview || "",
        size: item.size || "",
        tags: Array.isArray(item.tags) ? item.tags.slice(0, 8) : []
      });
    }

    const temp = { state: "queued", optimistic: true, at: Date.now() };
    jobs.set(id, temp);
    updateWorkshopSubscribeUI(id);
    updateDownloadIndicators();
    if (activeTab === "downloads") renderDownloadsTab();
    ensureDownloadPolling();

    try {
      if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
        throw Error("请在浏览器扩展环境中使用一键订阅");
      }
      const result = await chrome.runtime.sendMessage({ type: "pick-subscribe", id });
      if (!result?.ok) throw Error(result?.error || "订阅请求失败，请检查本机助手");
      if (jobs.get(id) === temp && result.job) {
        jobs.set(id, result.job);
      }
      showToast("已加入后台下载队列，可继续自由浏览");
    } catch (err) {
      if (jobs.get(id) === temp) {
        jobs.set(id, { state: "error", at: Date.now(), error: err?.message || "后台服务未连接" });
      }
    }
    updateWorkshopSubscribeUI(id);
    updateDownloadIndicators();
    if (activeTab === "downloads") renderDownloadsTab();
    ensureDownloadPolling();
  }

  function computeProgressPercent(dl) {
    if (!dl || typeof dl !== "object") return null;
    const downloaded = Number(dl.bytesDownloaded ?? dl.downloaded);
    const total = Number(dl.bytesTotal ?? dl.total ?? dl.size);
    if (Number.isFinite(downloaded) && Number.isFinite(total) && total > 0) {
      return Math.max(0, Math.min(100, Math.round((downloaded / total) * 100)));
    }
    if (typeof dl.percent === "number" && Number.isFinite(dl.percent)) {
      return Math.max(0, Math.min(100, Math.round(dl.percent)));
    }
    if (typeof dl.progress === "number" && Number.isFinite(dl.progress)) {
      // bridge/wallpaper-bridge.js sends integer 0..100; handle fractional 0..1 only if strictly between 0 and 1
      const val = dl.progress > 0 && dl.progress < 1 ? dl.progress * 100 : dl.progress;
      return Math.max(0, Math.min(100, Math.round(val)));
    }
    return null;
  }

  function resolveDownloadState(id, localItem) {
    if (localItem) {
      return { stage: "installed", label: "应用壁纸", progress: 100, indeterminate: false, local: localItem };
    }
    const job = jobs.get(id);
    const dl = bridgeDownloads.get(id);

    if (dl?.status === "installed") {
      return { stage: "installing", label: "同步中…", progress: 98, indeterminate: true, dl, job };
    }
    if (dl?.status === "downloading") {
      const pct = computeProgressPercent(dl);
      return {
        stage: "downloading",
        label: pct != null ? `下载中 ${pct}%` : "Steam 下载中…",
        progress: pct != null ? Math.max(6, Math.min(99, pct)) : 48,
        indeterminate: pct == null,
        dl,
        job
      };
    }
    if (job?.state === "queued") {
      return { stage: "queued", label: "已排队", progress: 15, indeterminate: true, job, dl };
    }
    if (job?.state === "sending") {
      return { stage: "sending", label: "订阅中…", progress: 30, indeterminate: true, job, dl };
    }
    if (job?.state === "accepted" || dl?.status === "queued") {
      const pct = dl ? computeProgressPercent(dl) : null;
      return {
        stage: "downloading",
        label: pct != null ? `下载中 ${pct}%` : "Steam 下载中…",
        progress: pct != null ? Math.max(12, Math.min(99, pct)) : 45,
        indeterminate: pct == null,
        job,
        dl
      };
    }
    if (job?.state === "error") {
      return { stage: "error", label: "重试订阅", progress: 0, indeterminate: false, error: job.error, job, dl };
    }
    return { stage: "idle", label: "一键订阅", progress: 0, indeterminate: false };
  }

  function applySubButtonState(btn, id, localItem, itemObj) {
    if (!btn || btn.dataset.unsupported === "true") return;
    const state = resolveDownloadState(id, localItem);
    const isBusy = ["queued", "sending", "downloading", "installing"].includes(state.stage);

    btn.dataset.state = state.stage;
    btn.style.setProperty("--progress", state.progress + "%");
    btn.classList.toggle("is-queued", state.stage === "queued");
    btn.classList.toggle("is-sending", state.stage === "sending");
    btn.classList.toggle("is-downloading", state.stage === "downloading" || state.stage === "installing");
    btn.classList.toggle("is-indeterminate", Boolean(state.indeterminate));
    btn.classList.toggle("is-installed", state.stage === "installed");
    btn.classList.toggle("is-ready", state.stage === "installed");
    btn.classList.toggle("is-error", state.stage === "error");
    btn.disabled = isBusy;

    const labelNode = btn.querySelector(".wp-sub-btn__label");
    if (labelNode) labelNode.textContent = state.label;
    else btn.textContent = state.label;

    if (state.error) btn.title = state.error;
    else if (state.stage === "installed") btn.title = "已下载到本地，点击立即应用壁纸";
    else if (isBusy) btn.title = "Steam 后台下载中，可继续自由浏览或切换页面";
    else btn.title = "通过 Wallpaper Engine Steam 接口一键后台订阅";

    const card = btn.closest(".wp-card");
    if (card) {
      card.classList.toggle("has-active-task", isBusy || state.stage === "error");
    }

    btn._prismAction = () => {
      if (state.stage === "installed" && localItem) {
        applyLocalWallpaper(localItem);
      } else if (state.stage === "idle" || state.stage === "error") {
        subscribeWorkshopItem(itemObj || id);
      }
    };
  }

  function createSubButton(item, localItem) {
    const id = String(item.id);
    const tags = Array.isArray(item.tags) ? item.tags : [];
    const unsupported = !localItem && tags.some((t) => String(t).toLowerCase() === "application");

    const btn = el("button", "wp-sub-btn");
    btn.type = "button";
    btn.dataset.workshopId = id;
    const bar = el("span", "wp-sub-btn__bar");
    const label = el("span", "wp-sub-btn__label");
    btn.append(bar, label);

    if (unsupported) {
      btn.dataset.unsupported = "true";
      btn.disabled = true;
      label.textContent = "不支持应用";
      btn.title = "浏览器仅支持场景、视频、网页与图片壁纸";
      return btn;
    }

    applySubButtonState(btn, id, localItem, item);
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      btn._prismAction?.();
    });
    return btn;
  }

  function updateWorkshopSubscribeUI(id) {
    if (!refs) return;
    const installed = getInstalledWorkshopMap();
    const localItem = installed.get(id) || null;
    const card = refs.wsGrid.querySelector(`.wp-ws-card[data-id="${CSS.escape(id)}"]`);
    if (card) {
      const itemObj = wsListing?.items?.find((x) => String(x.id) === id) || { id };
      card.querySelectorAll(".wp-sub-btn").forEach((btn) => applySubButtonState(btn, id, localItem, itemObj));
      const meta = card.querySelector(".wp-card__meta");
      const job = jobs.get(id);
      if (meta) {
        if (!meta.dataset.original) meta.dataset.original = meta.textContent;
        meta.textContent = job?.error || meta.dataset.original;
        meta.style.color = job?.error ? "#fda4af" : "";
      }
    }
    if (wsPreviewModalItem && String(wsPreviewModalItem.id) === id && refs.wsModalSubBtn) {
      applySubButtonState(refs.wsModalSubBtn, id, localItem, wsPreviewModalItem);
    }
  }

  function updateAllWorkshopSubscribeButtons() {
    if (!refs) return;
    const installed = getInstalledWorkshopMap();
    const byId = new Map((wsListing?.items || []).map((x) => [String(x.id), x]));
    refs.wsGrid.querySelectorAll(".wp-sub-btn[data-workshop-id]").forEach((btn) => {
      const id = btn.dataset.workshopId;
      applySubButtonState(btn, id, installed.get(id) || null, byId.get(id) || { id });
    });
    if (wsPreviewModalItem && refs.wsModalSubBtn) {
      const id = String(wsPreviewModalItem.id);
      applySubButtonState(refs.wsModalSubBtn, id, installed.get(id) || null, wsPreviewModalItem);
    }
  }

  function hasActiveBackgroundJobs() {
    const installed = getInstalledWorkshopMap();
    for (const [id, job] of jobs) {
      if (installed.has(id)) continue;
      if (["queued", "sending", "accepted"].includes(job.state)) return true;
    }
    for (const [id, dl] of bridgeDownloads) {
      if (installed.has(id)) continue;
      if (["downloading", "queued"].includes(dl.status)) return true;
    }
    return false;
  }

  function updateDownloadIndicators() {
    if (!refs) return;
    const installed = getInstalledWorkshopMap();
    let pending = 0;
    let downloading = 0;
    let failed = 0;
    const seen = new Set();

    for (const [id, job] of jobs) {
      seen.add(id);
      if (installed.has(id)) continue;
      if (job.state === "error") failed++;
      else if (job.state === "accepted") downloading++;
      else pending++;
    }
    for (const [id, dl] of bridgeDownloads) {
      if (seen.has(id) || installed.has(id)) continue;
      if (dl.status === "downloading" || dl.status === "queued") downloading++;
    }

    const activeTotal = pending + downloading;
    refs.dlTabBadge.textContent = activeTotal ? String(activeTotal) : "";
    refs.dlTabBadge.hidden = !activeTotal;

    if (refs.wsTasks) {
      refs.wsTasks.textContent = [
        pending ? `排队/订阅中 ${pending}` : "",
        downloading ? `下载中 ${downloading}` : "",
        failed ? `失败 ${failed}` : ""
      ].filter(Boolean).join(" · ");
    }
  }

  function stopDownloadPolling() {
    if (downloadPollTimer) {
      clearInterval(downloadPollTimer);
      downloadPollTimer = 0;
    }
  }

  function ensureDownloadPolling() {
    const shouldPoll = isPageVisible() && (activeTab === "downloads" || hasActiveBackgroundJobs());
    if (!shouldPoll) {
      stopDownloadPolling();
      return;
    }
    if (!downloadPollTimer) {
      pollBridgeDownloads();
      downloadPollTimer = setInterval(pollBridgeDownloads, 2500);
    }
  }

  function extractDownloadEntries(data) {
    const map = new Map();
    const push = (rec, fallbackId) => {
      const id = String(rec?.id || rec?.workshopId || fallbackId || "");
      if (/^\d{6,20}$/.test(id)) map.set(id, { ...rec, id });
    };
    if (Array.isArray(data?.downloading)) {
      for (const rec of data.downloading) push(rec);
    }
    if (Array.isArray(data?.downloads)) {
      for (const rec of data.downloads) push(rec);
    }
    if (Array.isArray(data?.items)) {
      for (const rec of data.items) push(rec);
    } else if (data?.items && typeof data.items === "object") {
      // Exact bridge/wallpaper-bridge.js format: { ok: true, items: { [id]: { id, status, bytesDownloaded, bytesTotal, progress, updatedAt } }, downloading: [...] }
      for (const [id, rec] of Object.entries(data.items)) {
        if (rec && typeof rec === "object") {
          // Only track installed entries that we care about (or active downloads) so we don't flood Downloads tab with 100s of old installed items
          if (rec.status !== "installed" || jobs.has(id)) {
            push(rec, id);
          }
        }
      }
    }
    return [...map.values()];
  }

  async function pollBridgeDownloads() {
    if (downloadPolling || !isPageVisible()) return;
    downloadPolling = true;
    try {
      const res = await bridgeFetch("/api/downloads", { timeout: 4000 });
      const data = await res.json();
      const records = extractDownloadEntries(data);

      bridgeDownloads.clear();
      let newlyInstalled = false;
      const installed = getInstalledWorkshopMap();

      for (const entry of records) {
        bridgeDownloads.set(entry.id, entry);
        if (entry.status === "installed" && !installed.has(entry.id)) {
          newlyInstalled = true;
        }
      }

      let hasAcceptedUninstalled = false;
      for (const [id, job] of jobs) {
        if (job.state === "accepted" && !installed.has(id)) {
          hasAcceptedUninstalled = true;
          break;
        }
      }

      updateAllWorkshopSubscribeButtons();
      updateDownloadIndicators();
      if (activeTab === "downloads") renderDownloadsTab();

      if ((newlyInstalled || (hasAcceptedUninstalled && Date.now() - lastAutoSyncAt > 7500)) && !syncAfterInstallTimer) {
        lastAutoSyncAt = Date.now();
        syncAfterInstallTimer = setTimeout(async () => {
          syncAfterInstallTimer = 0;
          await syncSteamLibrary({ silent: true, force: true });
        }, newlyInstalled ? 350 : 1200);
      }
    } catch {
      // Bridge offline — preserve existing session state gracefully
    } finally {
      downloadPolling = false;
      if (!hasActiveBackgroundJobs() && activeTab !== "downloads") {
        stopDownloadPolling();
      }
    }
  }

  /* =========================================================================
   * Downloads Management Tab (styles: .wp-downloads-list / .wp-download-row)
   * ========================================================================= */

  function renderDownloadsTab() {
    if (!mounted || !refs) return;
    const installed = getInstalledWorkshopMap();
    const allIds = new Set([...jobs.keys(), ...bridgeDownloads.keys()]);

    const rows = [];
    for (const id of allIds) {
      const localItem = installed.get(id) || null;
      const state = resolveDownloadState(id, localItem);
      const job = jobs.get(id) || null;
      const dl = bridgeDownloads.get(id) || null;
      const meta = subMetaMap[id] || {};
      const title = localItem?.name || dl?.title || meta.title || ("创意工坊壁纸 #" + id);
      const cover = localItem?.previewURL || safeSteamThumb(meta.preview) || "";
      const at = job?.at || (dl?.updatedAt ? dl.updatedAt * 1000 : 0) || meta.savedAt || 0;
      rows.push({ id, title, cover, state, job, dl, localItem, at });
    }

    const rank = { downloading: 0, sending: 1, queued: 2, installing: 3, error: 4, installed: 5 };
    rows.sort((a, b) => (rank[a.state.stage] ?? 9) - (rank[b.state.stage] ?? 9) || b.at - a.at);

    let activeCount = 0;
    let doneCount = 0;
    let failCount = 0;
    for (const r of rows) {
      if (r.state.stage === "installed") doneCount++;
      else if (r.state.stage === "error") failCount++;
      else activeCount++;
    }
    refs.dlSummary.textContent = `进行中 ${activeCount} · 已完成 ${doneCount} · 失败 ${failCount}`;

    if (!rows.length) {
      const empty = el("div", "wp-empty");
      const p = el("p", "", "当前没有后台订阅或下载任务");
      p.style.margin = "0 0 12px";
      const goWs = el("button", "prism-btn prism-btn--primary", "去创意工坊发现壁纸");
      goWs.type = "button";
      goWs.addEventListener("click", () => switchTab("workshop"));
      empty.append(p, goWs);
      refs.dlList.replaceChildren(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const row of rows) {
      const itemEl = el("article", "wp-download-row");
      itemEl.dataset.workshopId = row.id;

      if (row.cover) {
        const img = el("img", "wp-download-row__thumb");
        img.src = row.cover;
        img.alt = "";
        img.loading = "lazy";
        img.referrerPolicy = "no-referrer";
        itemEl.append(img);
      } else {
        const placeholder = el("div", "wp-download-row__thumb", "WE");
        Object.assign(placeholder.style, {
          display: "grid",
          placeItems: "center",
          fontSize: "11px",
          fontWeight: "700",
          color: "var(--prism-cyan)"
        });
        itemEl.append(placeholder);
      }

      const info = el("div", "wp-download-row__info");
      const head = el("div");
      Object.assign(head.style, { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" });
      const titleEl = el("div", "wp-download-row__title", row.title);
      titleEl.title = row.title;
      const badge = el("span", "wp-badge-count", row.state.stage === "installed" ? "已完成" : row.state.label);
      if (row.state.stage === "error") {
        badge.style.background = "rgba(251, 113, 133, 0.24)";
        badge.style.color = "#fda4af";
      } else if (row.state.stage === "installed") {
        badge.style.background = "rgba(110, 231, 183, 0.24)";
        badge.style.color = "var(--prism-mint)";
      }
      head.append(titleEl, badge);

      const bar = el("div", "wp-download-row__bar");
      const fill = el("div", "wp-download-row__fill");
      fill.style.setProperty("--progress", row.state.progress + "%");
      bar.append(fill);

      const totalBytes = Number(row.dl?.bytesTotal ?? row.dl?.total ?? 0);
      const downBytes = Number(row.dl?.bytesDownloaded ?? row.dl?.downloaded ?? 0);
      const byteText = totalBytes > 0
        ? `${formatBytes(downBytes)} / ${formatBytes(totalBytes)}`
        : downBytes > 0
          ? `已下载 ${formatBytes(downBytes)}`
          : "";
      const metaText = row.state.error || [
        "ID " + row.id,
        byteText,
        row.state.stage === "installed" ? "已同步到本地 Steam 壁纸库" : "后台任务持续运行，可自由切换页面"
      ].filter(Boolean).join(" · ");
      const metaEl = el("div", "wp-card__meta", metaText);
      if (row.state.error) metaEl.style.color = "#fda4af";

      info.append(head, bar, metaEl);

      const ops = el("div");
      Object.assign(ops.style, { display: "flex", alignItems: "center", gap: "6px", flex: "none" });
      const steamLink = el("a", "prism-btn prism-btn--ghost prism-btn--sm", "详情 ↗");
      steamLink.href = window.WorkshopQuery?.itemURL?.(row.id) || `https://steamcommunity.com/sharedfiles/filedetails/?id=${row.id}`;
      steamLink.target = "_blank";
      steamLink.rel = "noopener noreferrer";
      steamLink.style.textDecoration = "none";
      ops.append(steamLink);

      if (row.localItem) {
        const useBtn = el("button", "prism-btn prism-btn--primary prism-btn--sm", "应用壁纸");
        useBtn.type = "button";
        useBtn.addEventListener("click", () => applyLocalWallpaper(row.localItem));
        ops.append(useBtn);
      } else if (row.state.stage === "error") {
        const retryBtn = el("button", "prism-btn prism-btn--sm", "重试订阅");
        retryBtn.type = "button";
        retryBtn.addEventListener("click", () => subscribeWorkshopItem(row.id));
        ops.append(retryBtn);
      }

      itemEl.append(info, ops);
      frag.append(itemEl);
    }
    refs.dlList.replaceChildren(frag);
  }

  /* =========================================================================
   * Workshop Discovery Tab (Full Original Filters + Inline Live Progress)
   * ========================================================================= */

  function populateSelectOptions(select, map, placeholder) {
    select.replaceChildren();
    if (placeholder) select.add(new Option(placeholder, ""));
    for (const [k, v] of Object.entries(map || {})) {
      select.add(new Option(v, k));
    }
  }

  function renderWorkshopFilterChips() {
    const Q = window.WorkshopQuery;
    if (!Q || !refs) return;

    refs.wsGenres.replaceChildren();
    const entries = Object.entries({ "": "全部", ...Q.genres });
    entries.forEach(([key, label], index) => {
      if (!wsExpanded && index > 10 && key !== wsGenre) return;
      const chip = el("button", "wp-chip" + (key === wsGenre ? " is-active" : ""), label);
      chip.type = "button";
      chip.dataset.genre = key;
      chip.setAttribute("aria-pressed", String(key === wsGenre));
      chip.addEventListener("click", () => {
        wsGenre = key;
        renderWorkshopFilterChips();
        runWorkshopQuery(1);
      });
      refs.wsGenres.append(chip);
    });

    const more = el("button", "wp-chip", wsExpanded ? "收起 ︿" : "更多 ﹀");
    more.type = "button";
    more.setAttribute("aria-expanded", String(wsExpanded));
    more.style.color = "var(--prism-cyan)";
    more.addEventListener("click", () => {
      wsExpanded = !wsExpanded;
      renderWorkshopFilterChips();
    });
    refs.wsGenres.append(more);

    refs.wsSorts.replaceChildren();
    for (const [key, label] of Object.entries(Q.sorts)) {
      const chip = el("button", "wp-chip" + (key === wsSort ? " is-active" : ""), label);
      chip.type = "button";
      chip.dataset.sort = key;
      chip.setAttribute("aria-pressed", String(key === wsSort));
      chip.addEventListener("click", () => {
        wsSort = key;
        renderWorkshopFilterChips();
        runWorkshopQuery(1);
      });
      refs.wsSorts.append(chip);
    }
    refs.wsDays.hidden = wsSort !== "trend";
  }

  function loadWorkshopSnapshot() {
    if (wsSeedPromise) return wsSeedPromise;
    wsSeedPromise = (async () => {
      for (const path of ["bridge/workshop-picks.json", "workshop-picks.json"]) {
        try {
          const res = await fetch(path);
          if (res.ok) {
            const data = await res.json();
            if (Array.isArray(data?.items)) {
              wsSeed = data;
              return data;
            }
          }
        } catch { /* try next */ }
      }
      wsSeed = { items: [] };
      return wsSeed;
    })();
    return wsSeedPromise;
  }

  function buildWorkshopFallback(input) {
    const Q = window.WorkshopQuery;
    const id = Q ? Q.itemId(input.query) : "";
    const terms = String(input.query || "").toLowerCase().split(/\s+/).filter(Boolean);
    const pool = new Map((wsSeed?.items || []).map((item) => [String(item.id), item]));
    const includeLocal = Boolean(input.query || (input.age && input.age !== "Everyone"));
    if (includeLocal) {
      for (const [wid, item] of getInstalledWorkshopMap()) {
        if (pool.has(wid)) continue;
        const meta = window.WallpaperMeta?.get ? window.WallpaperMeta.get(item) : { tags: [], contentRating: "Unknown" };
        const tags = [...(meta.tags || []), meta.contentRating, { web: "Web", scene: "Scene", video: "Video" }[item.type]].filter(Boolean);
        if (item.supportsAudio) tags.push("Audio responsive");
        pool.set(wid, { id: wid, title: item.name, tags, local: true, created: (item.mtime || 0) / 1000 });
      }
    }
    const matches = Array.from(pool.values()).filter((item) => {
      const tags = item.tags || [];
      if (input.age && Q && Q.rating(tags) !== input.age) return false;
      if (id) return String(item.id) === id;
      const text = [
        item.title,
        item.id,
        ...tags,
        ...(Q ? tags.map((t) => Q.genres[t] || Q.types[t] || Q.features[t]) : [])
      ].join(" ").toLowerCase();
      return [input.genre, input.type, input.feature].every((tag) => !tag || tags.includes(tag))
        && terms.every((term) => text.includes(term));
    });

    if (input.sort === "mostrecent") matches.sort((a, b) => (b.created || 0) - (a.created || 0));
    if (input.sort === "totaluniquesubscribers") matches.sort((a, b) => (b.subscriptions || 0) - (a.subscriptions || 0));
    const offset = (input.page - 1) * WORKSHOP_PAGE_SIZE;
    return {
      items: matches.slice(offset, offset + WORKSHOP_PAGE_SIZE),
      hasMore: offset + WORKSHOP_PAGE_SIZE < matches.length,
      total: matches.length,
      source: includeLocal ? "离线快照与本地匹配" : "精选离线快照",
      partial: input.sort === "toprated" || (input.sort === "trend" && input.days !== "7")
    };
  }

  async function fetchWorkshopRemote(input) {
    const Q = window.WorkshopQuery;
    if (!wsWebMode) {
      const data = await nativeSend("we-list", input);
      if (!data?.client || !Array.isArray(data.items)) {
        throw Error("本机接口未就绪，请检查本机助手或切换网页搜索");
      }
      return data;
    }
    try {
      const data = await nativeSend("discover", input);
      if (Array.isArray(data?.items)) return data;
    } catch (err) {
      if (!/本地|助手|扩展|未连接/.test(String(err?.message || ""))) throw err;
    }
    const res = await bridgeFetch("/api/workshop?" + new URLSearchParams(input), { timeout: 17000 });
    const data = await res.json();
    if (!Array.isArray(data?.items) || (Q && data.sourceURL && data.sourceURL !== Q.source(input))) {
      throw Error("无法读取在线创意工坊列表");
    }
    return data;
  }

  function setWorkshopHint(message, isError = false) {
    if (!refs?.wsHint) return;
    refs.wsHint.textContent = message;
    refs.wsHint.style.color = isError ? "#fda4af" : "var(--text-secondary)";
  }

  function createWorkshopCoverImg(item, localItem) {
    const remote = safeSteamThumb(item.preview);
    const localSrc = localItem?.previewURL && /^http:\/\/127\.0\.0\.1:(?:43198|43197)\//.test(localItem.previewURL)
      ? localItem.previewURL
      : "";
    const src = localSrc || remote;
    if (!src) return null;
    const img = el("img", "wp-card__img");
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.referrerPolicy = "no-referrer";
    const thumb = remote
      ? remote + (remote.includes("?") ? "&" : "?") + "imw=480&imh=270&ima=fit&impolicy=Letterbox&imcolor=%23000000&letterbox=false"
      : "";
    img.onerror = () => {
      if (remote && img.src !== remote) img.src = remote;
      else img.remove();
    };
    img.src = localSrc || thumb;
    return img;
  }

  function openWorkshopPreviewModal(item) {
    if (!refs?.wsModal || !item) return;
    wsPreviewModalItem = item;
    const Q = window.WorkshopQuery;
    const installed = getInstalledWorkshopMap();
    const localItem = installed.get(String(item.id)) || null;
    const tags = Array.isArray(item.tags) ? item.tags : [];
    const ageKey = Q ? Q.rating(tags) : "Unknown";
    const title = item.title || item.name || ("ID " + item.id);
    const url = Q ? Q.itemURL(item.id) : `https://steamcommunity.com/sharedfiles/filedetails/?id=${item.id}`;

    refs.wsModalTitle.textContent = title;
    refs.wsModalCover.replaceChildren();
    const coverSrc = localItem?.previewURL || safeSteamThumb(item.preview);
    if (coverSrc) {
      const img = el("img");
      img.src = coverSrc;
      img.alt = title;
      img.referrerPolicy = "no-referrer";
      Object.assign(img.style, {
        width: "100%",
        maxHeight: "360px",
        objectFit: "cover",
        borderRadius: "14px",
        display: "block"
      });
      refs.wsModalCover.append(img);
    } else {
      const ph = el("div", "wp-empty", "暂无高清封面预览");
      refs.wsModalCover.append(ph);
    }

    refs.wsModalMeta.textContent = [
      Q ? Q.ratingText(ageKey) : "",
      item.subscriptions != null ? formatCount(item.subscriptions) + " 订阅" : "",
      item.size || "",
      item.rating || "",
      item.author || ("ID " + item.id)
    ].filter(Boolean).join(" · ");

    refs.wsModalTags.replaceChildren();
    for (const tag of tags.slice(0, 12)) {
      const localized = Q ? (Q.genres[tag] || Q.types[tag] || Q.features[tag] || Q.ratings[tag] || tag) : tag;
      refs.wsModalTags.append(el("span", "wp-chip", localized));
    }

    refs.wsModalExternal.href = url;
    refs.wsModalSteam.href = "steam://openurl/" + url;

    const subBtn = createSubButton(item, localItem);
    refs.wsModalSubBtn = subBtn;
    refs.wsModalSubHost.replaceChildren(subBtn);
    refs.wsModal.hidden = false;
  }

  function closeWorkshopPreviewModal() {
    if (!refs?.wsModal) return;
    refs.wsModal.hidden = true;
    wsPreviewModalItem = null;
    refs.wsModalSubBtn = null;
  }

  function createWorkshopCard(item, localItem) {
    const Q = window.WorkshopQuery;
    const id = String(item.id);
    const title = item.title || item.name || id;
    const tags = Array.isArray(item.tags) ? item.tags : [];
    const ageKey = Q ? Q.rating(tags) : "Unknown";
    const genreLabel = Q ? tags.map((t) => Q.genres[t]).find(Boolean) : "";
    const kindLabel = (Q ? tags.map((t) => Q.types[t]).find(Boolean) : "")
      || ({ web: "网页", scene: "场景", video: "视频", image: "图片" }[localItem?.type] || "");

    const card = el("article", "wp-card wp-ws-card");
    card.dataset.id = id;
    card.dataset.age = ageKey;

    const media = el("div", "wp-card__media");
    const img = createWorkshopCoverImg(item, localItem);
    if (img) media.append(img);

    const badges = el("div", "wp-card__badges");
    const leftBadges = el("div");
    Object.assign(leftBadges.style, { display: "flex", gap: "5px", flexWrap: "wrap" });
    if (kindLabel || genreLabel) {
      leftBadges.append(el("span", "wp-card__badge", [kindLabel, genreLabel].filter(Boolean).join(" · ")));
    }
    const rightBadges = el("div");
    if (tags.includes("Audio responsive")) {
      rightBadges.append(el("span", "wp-card__badge wp-card__badge--pinned", "音频响应"));
    }
    badges.append(leftBadges, rightBadges);

    const footer = el("div", "wp-card__footer");
    const nameEl = el("div", "wp-card__title", title);
    nameEl.title = title;

    const metaText = [
      Q ? Q.ratingText(ageKey) : "",
      item.subscriptions != null ? formatCount(item.subscriptions) + " 订阅" : "",
      item.size || "",
      item.rating || ""
    ].filter(Boolean).join(" · ") || item.author || ("ID " + id);

    const job = jobs.get(id);
    const metaEl = el("div", "wp-card__meta", job?.error || metaText);
    metaEl.dataset.original = metaText;
    if (job?.error) metaEl.style.color = "#fda4af";
    metaEl.title = metaEl.textContent;

    const actions = el("div", "wp-card__actions");
    const previewBtn = el("button", "wp-card__action-btn", "预览详情");
    previewBtn.type = "button";
    previewBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      openWorkshopPreviewModal(item);
    });
    const subBtn = createSubButton(item, localItem);
    actions.append(previewBtn, subBtn);

    footer.append(nameEl, metaEl, actions);
    card.append(media, badges, footer);
    // Re-sync card active-task class now that subBtn is attached inside card
    applySubButtonState(subBtn, id, localItem, item);

    card.addEventListener("click", () => openWorkshopPreviewModal(item));
    return card;
  }

  function renderWorkshopResults() {
    if (!wsListing || !refs) return;
    const Q = window.WorkshopQuery;
    const installed = getInstalledWorkshopMap();
    const nodes = [];
    for (const item of wsListing.items || []) {
      if (wsQueryObj?.age && Q && Q.rating(item.tags) !== wsQueryObj.age) continue;
      if (/^\d{6,20}$/.test(String(item.id))) {
        nodes.push(createWorkshopCard(item, installed.get(String(item.id)) || null));
      }
    }

    if (!nodes.length) {
      const empty = el("div", "wp-empty");
      empty.textContent = wsListing.source
        ? "离线快照没有匹配项。请检查 Steam 登录状态后刷新，或切换网页搜索。"
        : "没有匹配的创意工坊壁纸，试试更短的关键词或重置筛选。";
      nodes.push(empty);
    }

    refs.wsGrid.replaceChildren(...nodes);
    refs.wsPageText.textContent = `第 ${wsQueryObj?.page || 1} 页`;
    refs.wsPrevBtn.disabled = (wsQueryObj?.page || 1) <= 1;
    refs.wsNextBtn.disabled = !wsListing.hasMore;
    refs.wsPagination.hidden = !((wsQueryObj?.page || 1) > 1 || wsListing.hasMore);
  }

  function displayWorkshopData(data, state) {
    wsListing = data;
    const Q = window.WorkshopQuery;
    const shown = wsQueryObj?.age && Q
      ? (data.items || []).filter((item) => Q.rating(item.tags) === wsQueryObj.age).length
      : (data.items || []).length;
    const loading = state === "loading";
    refs.wsStatus.dataset.state = state;

    let text;
    if (data.source) {
      const reason = loading ? "正在连接 Steam" : (Q?.itemId(wsQueryObj?.query) ? "项目查询未连通" : "创意工坊离线快照");
      text = `${reason} · ${data.source} ${data.total} 项${wsSeed?.date ? `（${wsSeed.date}）` : ""}`;
      if (data.partial) text += " · 联网后按所选榜单显示";
    } else {
      text = (state === "cache"
        ? "上次在线结果"
        : data.client
          ? "Wallpaper Engine · Steam 接口已连接"
          : "创意工坊已连接") + ` · 本页 ${shown} 项`;
      if (shown < (data.items || []).length) text += " · 已隐藏分级不符项";
    }
    if (wsQueryObj?.age && Q) text += " · " + Q.ratingText(wsQueryObj.age);
    refs.wsStatus.textContent = text;
    refs.wsRetryBtn.textContent = loading ? "连接中…" : (data.source ? "重试" : "刷新");
    refs.wsRetryBtn.disabled = loading;
    renderWorkshopResults();
  }

  async function runWorkshopQuery(page = 1, force = false) {
    clearTimeout(wsFetchTimer);
    const ticket = ++wsRevision;
    const Q = window.WorkshopQuery;
    const raw = {
      sort: wsSort,
      genre: wsGenre,
      page,
      query: refs.wsSearchInput.value,
      type: refs.wsType.value,
      feature: refs.wsFeature.value,
      age: refs.wsAge.value,
      days: refs.wsDays.value
    };
    const input = Q ? Q.normalize(raw) : { ...raw, page: Math.max(1, Number(page) || 1) };
    wsQueryObj = input;

    const sourceUrl = Q ? Q.source(input) : "https://steamcommunity.com/workshop/browse/?appid=431960";
    const id = Q ? Q.itemId(input.query) : "";
    refs.wsWebLink.href = sourceUrl;
    refs.wsClientLink.href = "steam://openurl/" + sourceUrl;

    const cacheKey = (wsWebMode ? "web:" : "we:") + sourceUrl;
    const cached = wsCache.get(cacheKey);
    if (!wsWebMode) {
      setWorkshopHint("点击「一键订阅」原地展示进度，无需跳转网页，可继续浏览或切换页面。");
    }
    if (!force && cached && Date.now() - cached.time < 300000) {
      displayWorkshopData(cached.data, "cache");
      return;
    }

    await loadWorkshopSnapshot();
    if (ticket !== wsRevision) return;

    const skipLive = wsWebMode && !force && !id && wsLiveDownUntil > Date.now();
    displayWorkshopData(buildWorkshopFallback(input), skipLive ? "offline" : "loading");
    if (skipLive) return;

    wsFetchTimer = setTimeout(async () => {
      try {
        const data = await fetchWorkshopRemote(input);
        if (ticket !== wsRevision) return;
        if (!id) wsLiveDownUntil = 0;
        if (wsCache.size >= 30) wsCache.delete(wsCache.keys().next().value);
        wsCache.set(cacheKey, { data, time: Date.now() });
        displayWorkshopData(data, data.stale ? "cache" : "online");
        if (wsRetryAfterWatt && !id) {
          wsRetryAfterWatt = false;
          refs.wattHint.textContent = "创意工坊已连通。加速状态可在 Watt 中查看。";
        }
      } catch (err) {
        if (ticket !== wsRevision) return;
        if (!wsWebMode) {
          setWorkshopHint((err?.message || "未连接 Steam 接口") + " · 已加载离线快照，可重试或切换网页搜索。", true);
        }
        if (!id) wsLiveDownUntil = Date.now() + 20000;
        if (cached) displayWorkshopData(cached.data, "cache");
        else displayWorkshopData(buildWorkshopFallback(input), "offline");
        if (wsRetryAfterWatt) {
          refs.wattHint.textContent = "已发送 Watt 启动请求，创意工坊仍未连通。请检查 Steam 社区加速后重试。";
        }
      }
    }, force ? 0 : 240);
  }

  async function checkWatt(keepHint = false) {
    if (!refs?.wattState) return;
    try {
      const info = await nativeSend("watt-status");
      if (typeof info.available !== "boolean") throw Error("请重新加载扩展后再试");
      refs.wattState.textContent = info.running ? "运行中" : info.available ? "已安装" : info.canOpen ? "手动开启" : "未检测到";
      refs.wattStart.disabled = wsWattBusy || !info.available;
      refs.wattOpen.disabled = !info.canOpen;
      if (!info.available && !keepHint) {
        refs.wattHint.textContent = info.canOpen
          ? "请在 Watt 中手动开启 Steam 社区加速。"
          : "支持微软商店版 Watt Toolkit，也可直接浏览离线快照。";
      }
    } catch (err) {
      refs.wattState.textContent = "未连接";
      refs.wattStart.disabled = true;
      refs.wattOpen.disabled = true;
      refs.wattHint.textContent = err?.message || "未连接到本机助手";
    }
  }

  async function triggerWatt(action) {
    if (wsWattBusy) return;
    wsWattBusy = true;
    wsRetryAfterWatt = false;
    refs.wattStart.disabled = true;
    refs.wattOpen.disabled = true;
    const isStart = action === "watt-start";
    refs.wattHint.textContent = isStart ? "正在请求 Watt 开启加速…" : "正在打开 Watt…";
    try {
      const resp = await nativeSend(action);
      if (!resp?.requested) throw Error("请重新加载扩展后再试");
      wsRetryAfterWatt = true;
      refs.wattHint.textContent = isStart
        ? "已请求启动 Watt 加速，稍后自动重试创意工坊。"
        : "请在 Watt 开启 Steam 社区加速，返回页面后自动重试。";
      clearTimeout(wsWattTimer);
      wsWattTimer = setTimeout(() => {
        wsWattBusy = false;
        checkWatt();
        if (isStart && activeTab === "workshop" && wsRetryAfterWatt) {
          runWorkshopQuery(wsQueryObj?.page || 1, true);
        }
      }, isStart ? 4300 : 1200);
    } catch (err) {
      wsWattBusy = false;
      refs.wattHint.textContent = err?.message || "请求失败";
      checkWatt(true);
    }
  }

  /* =========================================================================
   * Steam Sync
   * ========================================================================= */

  async function syncSteamLibrary({ silent = false, force = true } = {}) {
    const wp = wpApi();
    if (!refs) return false;
    refs.steamSyncBtn.disabled = true;
    if (!silent) refs.steamStatusText.textContent = "正在连接本地桥接并扫描 Steam 壁纸库…";
    try {
      const ok = typeof wp?.connectSteam === "function"
        ? await wp.connectSteam({ silent, force })
        : false;
      steamConnected = Boolean(ok);
      await refreshCatalogCache();
      const steamCount = cachedLibrary.filter((x) => x?.steam).length;
      refs.steamBanner.classList.toggle("is-connected", steamConnected);
      refs.steamStatusText.textContent = steamConnected
        ? `Steam 桥接已连接 · ${steamCount} 个创意工坊壁纸可用`
        : steamCount
          ? `桥接未连接（已保留 ${steamCount} 个缓存壁纸）· 点击右上角「连接 / 同步 Steam」重连`
          : "本地 Steam 桥接未连接 · 可直接使用内置/导入壁纸，或运行 bridge/启动本地桥接.bat";
      if (refs.wsSyncState) {
        refs.wsSyncState.textContent = steamConnected ? `已同步 ${steamCount} 项` : "未连接本地库";
      }
      await renderLocalLibrary();
      updateAllWorkshopSubscribeButtons();
      updateDownloadIndicators();
      if (activeTab === "downloads") renderDownloadsTab();
      return steamConnected;
    } catch {
      steamConnected = false;
      refs.steamBanner.classList.remove("is-connected");
      refs.steamStatusText.textContent = "本地桥接未连接，可先使用内置或导入壁纸";
      return false;
    } finally {
      refs.steamSyncBtn.disabled = false;
    }
  }

  /* =========================================================================
   * Current Wallpaper Tuning Glass Drawer (#wpTuningDrawer)
   * ========================================================================= */

  function syncTuningDrawer() {
    if (!mounted || !refs) return;
    const wp = wpApi();
    const item = wp?.getCurrentItem?.()
      || cachedLibrary.find((x) => x.id === getActiveWallpaperId())
      || null;
    const type = item?.type || "image";
    const tune = wp?.getTuning?.(item?.id) || {
      fit: storeSettings().fit || "cover",
      speed: storeSettings().speed ?? 1,
      fps: storeSettings().fps ?? 60,
      quality: storeSettings().quality || "auto",
      renderDpr: storeSettings().renderDpr ?? 0,
      brightness: storeSettings().brightness ?? 100,
      blur: storeSettings().blur ?? 0,
      overlay: storeSettings().overlay ?? 18,
      sound: Boolean(storeSettings().sound),
      spectrum: Boolean(item?.supportsAudio),
      mediaInfo: false
    };

    refs.tuningName.textContent = item?.name || "当前壁纸";
    refs.tuningTypeBadge.textContent = item?.steam
      ? `Steam · ${type.toUpperCase()}`
      : item?.css ? "内置" : type.toUpperCase();

    refs.tuningDrawer.querySelectorAll("[data-control-for]").forEach((node) => {
      const allowed = node.dataset.controlFor.split(",");
      const supported = allowed.includes(type);
      node.hidden = !supported;
      node.classList.toggle("is-disabled-control", !supported);
    });

    const canPin = Boolean(item && !item.css && window.PickFast);
    refs.tuningPinRow.hidden = !canPin;
    if (canPin) {
      const pins = window.PickFast.pins();
      refs.tuningPinToggle.checked = window.PickFast.pinned(item.id);
      refs.tuningPinCount.textContent = `已缓存 ${pins.length}/${window.PickFast.max || 5} 张`;
    }

    refs.tuningTimeline.hidden = type !== "video";

    refs.tuningFit.value = tune.fit || "cover";
    refs.tuningSpeed.value = String(tune.speed ?? 1);
    if (refs.tuningTimelineMode) refs.tuningTimelineMode.value = storeSettings().timelineMode || "auto";
    refs.tuningFps.value = String(tune.fps ?? 60);
    refs.tuningQuality.value = tune.quality || "auto";
    refs.tuningDpr.value = String(tune.renderDpr ?? 0);

    refs.tuningBrightness.value = String(tune.brightness ?? 100);
    refs.tuningBrightnessOut.textContent = `${tune.brightness ?? 100}%`;
    refs.tuningBlur.value = String(tune.blur ?? 0);
    refs.tuningBlurOut.textContent = `${tune.blur ?? 0}px`;
    refs.tuningOverlay.value = String(tune.overlay ?? 18);
    refs.tuningOverlayOut.textContent = `${tune.overlay ?? 18}%`;

    refs.tuningSound.checked = Boolean(tune.sound);
    refs.tuningSpectrum.checked = Boolean(tune.spectrum ?? item?.supportsAudio);
    refs.tuningMedia.checked = Boolean(tune.mediaInfo);

    updateRenderStatsText();

    if (typeof wp?.renderPropertyEditor === "function" && item) {
      refs.tuningPropsControls.replaceChildren();
      try {
        const rendered = wp.renderPropertyEditor(refs.tuningPropsControls, item);
        refs.tuningPropsWrap.hidden = !rendered && refs.tuningPropsControls.children.length === 0;
      } catch {
        refs.tuningPropsWrap.hidden = true;
      }
    } else {
      refs.tuningPropsWrap.hidden = true;
    }
  }

  function updateRenderStatsText() {
    if (!refs?.tuningRenderStats) return;
    refs.tuningRenderStats.textContent = wpApi()?.getRenderStatsText?.() || "FPS -- · 图层 -- · 显存 --";
  }

  function syncVideoTimelineFromDom() {
    if (!refs?.tuningTimeline || refs.tuningTimeline.hidden) return;
    const video = document.getElementById("wallpaperVideo");
    if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return;
    const duration = video.duration;
    const cur = video.currentTime || 0;
    const fmt = (t) => {
      const n = Math.max(0, Math.floor(t));
      const pad = (x) => String(x).padStart(2, "0");
      return (n >= 3600 ? Math.floor(n / 3600) + ":" : "") + pad(Math.floor(n / 60) % 60) + ":" + pad(n % 60);
    };
    refs.tuningTimelineRange.max = String(duration);
    if (document.activeElement !== refs.tuningTimelineRange) {
      refs.tuningTimelineRange.value = String(cur);
    }
    refs.tuningTimelineElapsed.textContent = fmt(cur);
    refs.tuningTimelineDuration.textContent = fmt(duration);
    refs.tuningTimelineRange.style.setProperty("--progress", `${(100 * cur / duration).toFixed(1)}%`);
  }

  function setStatsTimer(active) {
    if (active && !statsTimer) {
      updateRenderStatsText();
      syncVideoTimelineFromDom();
      statsTimer = setInterval(() => {
        if (!tuningOpen || !isPageVisible()) {
          setStatsTimer(false);
          return;
        }
        updateRenderStatsText();
        syncVideoTimelineFromDom();
      }, 1000);
    } else if (!active && statsTimer) {
      clearInterval(statsTimer);
      statsTimer = 0;
    }
  }

  function openTuningDrawer() {
    if (!mounted) ensureMounted();
    tuningOpen = true;
    refs.tuningDrawer.hidden = false;
    refs.tuningToggleBtn.classList.add("is-active");
    syncTuningDrawer();
    setStatsTimer(true);
  }

  function closeTuningDrawer() {
    if (!refs) return;
    tuningOpen = false;
    refs.tuningDrawer.hidden = true;
    refs.tuningToggleBtn.classList.remove("is-active");
    setStatsTimer(false);
  }

  function toggleImportPopover(force) {
    if (!refs) return;
    importOpen = typeof force === "boolean" ? force : !importOpen;
    refs.importPopover.hidden = !importOpen;
    refs.importToggleBtn.classList.toggle("is-active", importOpen);
  }

  function switchTab(tab) {
    if (!["local", "favorites", "workshop", "downloads"].includes(tab)) return;
    activeTab = tab;
    if (!mounted || !refs) return;

    for (const [key, btn] of refs.tabButtons) {
      const isAct = key === tab;
      btn.classList.toggle("is-active", isAct);
      btn.setAttribute("aria-selected", String(isAct));
    }

    const showLocal = tab === "local" || tab === "favorites";
    refs.localPanel.hidden = !showLocal;
    refs.workshopPanel.hidden = tab !== "workshop";
    refs.downloadsPanel.hidden = tab !== "downloads";

    if (showLocal) {
      renderLocalLibrary();
    } else if (tab === "workshop") {
      readSessionSubscriptions();
      if (wsWebMode) checkWatt();
      if (!wsStarted) {
        wsStarted = true;
        runWorkshopQuery(1);
      } else if (wsRetryAfterWatt || (wsListing?.source && refs.wsStatus.dataset.state !== "loading")) {
        runWorkshopQuery(wsQueryObj?.page || 1, true);
      } else {
        updateAllWorkshopSubscribeButtons();
      }
    } else if (tab === "downloads") {
      readSessionSubscriptions();
      renderDownloadsTab();
    }

    ensureDownloadPolling();
  }

  /* =========================================================================
   * DOM Construction (100% Lazy — Executed ONCE on first ensureMounted())
   * ========================================================================= */

  function buildDOM() {
    try {
      const savedLayout = localStorage.getItem(LAYOUT_PREF_KEY);
      if (savedLayout === "masonry" || savedLayout === "grid") layoutMode = savedLayout;
    } catch { /* ignore */ }
    subMetaMap = readSubMeta();

    const shell = el("div", "wp-center-shell");

    // 1. Top Glass Navigation Bar (.wp-topbar)
    const topbar = el("header", "wp-topbar");
    const subtabs = el("nav", "wp-subtabs");
    subtabs.setAttribute("role", "tablist");
    subtabs.setAttribute("aria-label", "壁纸中心分类");

    const tabButtons = new Map();
    const mkTab = (id, label) => {
      const btn = el("button", "wp-subtab" + (id === activeTab ? " is-active" : ""));
      btn.type = "button";
      btn.dataset.wpTab = id;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(id === activeTab));
      btn.append(el("span", "", label));
      const badge = el("span", "wp-badge-count");
      badge.hidden = true;
      btn.append(badge);
      btn.addEventListener("click", () => switchTab(id));
      subtabs.append(btn);
      tabButtons.set(id, btn);
      return badge;
    };

    const localTabCount = mkTab("local", "本地与 Steam 壁纸");
    const favTabCount = mkTab("favorites", "我的收藏");
    mkTab("workshop", "创意工坊发现");
    const dlTabBadge = mkTab("downloads", "下载管理");
    dlTabBadge.id = "wpDownloadsBadge";

    const navActions = el("div", "wp-actions");

    const layoutToggle = el("div", "wp-layout-toggle");
    layoutToggle.setAttribute("role", "group");
    layoutToggle.setAttribute("aria-label", "视图布局切换");
    const layoutGridBtn = el("button", "", "网格");
    layoutGridBtn.type = "button";
    layoutGridBtn.title = "标准网格视图";
    const layoutMasonryBtn = el("button", "", "瀑布流");
    layoutMasonryBtn.type = "button";
    layoutMasonryBtn.title = "大封面瀑布流视图";
    layoutToggle.append(layoutGridBtn, layoutMasonryBtn);

    const importToggleBtn = el("button", "prism-btn", "导入壁纸");
    importToggleBtn.id = "wpImportToggle";
    importToggleBtn.type = "button";
    importToggleBtn.prepend(makeSvg("M12 16V4m-5 5 5-5 5 5M5 15v4h14v-4"));

    const steamSyncBtn = el("button", "prism-btn", "同步 Steam");
    steamSyncBtn.id = "wpSteamSyncBtn";
    steamSyncBtn.type = "button";
    steamSyncBtn.prepend(makeSvg("M20 11a8 8 0 1 0-2 5M20 4v7h-7"));

    const randomBtn = el("button", "prism-btn", "随机下一张");
    randomBtn.id = "wpRandomBtn";
    randomBtn.type = "button";
    randomBtn.prepend(makeSvg("M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"));

    const tuningToggleBtn = el("button", "prism-btn prism-btn--primary", "当前壁纸调参");
    tuningToggleBtn.id = "wpTuningToggle";
    tuningToggleBtn.type = "button";
    tuningToggleBtn.prepend(makeSvg("M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"));

    navActions.append(layoutToggle, importToggleBtn, steamSyncBtn, randomBtn, tuningToggleBtn);
    topbar.append(subtabs, navActions);

    // 2. Import Popover Panel (.wp-import-panel)
    const importPopover = el("div", "wp-import-panel");
    importPopover.id = "wpImportPopover";
    importPopover.hidden = true;

    const importHead = el("div");
    Object.assign(importHead.style, { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px" });
    importHead.append(el("strong", "", "导入壁纸（支持拖入本地图片/视频、WE 项目文件夹或 URL）"));
    const importClose = el("button", "prism-btn prism-btn--ghost prism-btn--sm", "关闭");
    importClose.type = "button";
    importHead.append(importClose);

    const dropRow = el("div");
    Object.assign(dropRow.style, { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" });
    const chooseFilesBtn = el("button", "prism-btn prism-btn--primary", "选择图片 / 视频文件");
    chooseFilesBtn.type = "button";
    const fileInput = el("input");
    fileInput.type = "file";
    fileInput.accept = "image/*,video/mp4,video/webm";
    fileInput.multiple = true;
    fileInput.hidden = true;

    const chooseFolderBtn = el("button", "prism-btn", "导入 Wallpaper Engine 项目文件夹");
    chooseFolderBtn.type = "button";
    const folderInput = el("input");
    folderInput.type = "file";
    folderInput.setAttribute("webkitdirectory", "");
    folderInput.multiple = true;
    folderInput.hidden = true;

    const dropHint = el("span", "", "或直接将 JPG / PNG / WebP / GIF / MP4 / WebM 拖入此虚线框");
    dropHint.style.fontSize = "12px";
    dropHint.style.color = "var(--text-muted)";
    dropRow.append(chooseFilesBtn, chooseFolderBtn, dropHint, fileInput, folderInput);

    const urlForm = el("form", "wp-toolbar");
    const urlInput = el("input");
    urlInput.type = "url";
    urlInput.placeholder = "通过图片或视频 URL 导入（https://...）";
    urlInput.required = true;
    urlInput.style.flex = "1 1 240px";
    const urlType = el("select");
    urlType.add(new Option("视频", "video"));
    urlType.add(new Option("图片", "image"));
    const urlSubmit = el("button", "prism-btn prism-btn--primary", "添加 URL");
    urlSubmit.type = "submit";
    urlForm.append(urlInput, urlType, urlSubmit);

    importPopover.append(importHead, dropRow, urlForm);

    // 3. Scrollable Main Body (.wp-body.wp-scroll-area)
    const body = el("div", "wp-body wp-scroll-area");

    // 3a. Local & Favorites Panel
    const localPanel = el("section");
    Object.assign(localPanel.style, { display: "flex", flexDirection: "column", gap: "12px" });

    const steamBanner = el("div", "wp-banner");
    const steamStatusText = el("span", "", "正在检测本地壁纸库…");
    const localSummary = el("span", "wp-badge-count");
    steamBanner.append(steamStatusText, localSummary);

    const localToolbar = el("div", "wp-toolbar");
    const localSearch = el("input");
    localSearch.id = "wpLocalSearch";
    localSearch.type = "search";
    localSearch.placeholder = "搜索本地与 Steam 壁纸…";
    localSearch.setAttribute("aria-label", "搜索本地壁纸");

    const localTypeSel = el("select");
    localTypeSel.id = "wpLocalType";
    localTypeSel.setAttribute("aria-label", "筛选类型");
    [
      ["all", "全部类型"],
      ["pinned", "优先缓存"],
      ["scene", "Scene 场景"],
      ["web", "Web 网页"],
      ["video", "视频"],
      ["image", "图片"]
    ].forEach(([v, t]) => localTypeSel.add(new Option(t, v)));

    const localAgeSel = el("select");
    localAgeSel.id = "wpLocalAge";
    localAgeSel.setAttribute("aria-label", "年龄分级");
    if (window.WallpaperMeta?.populateSelect) {
      window.WallpaperMeta.populateSelect(localAgeSel, true);
    } else {
      localAgeSel.add(new Option("年龄分级", ""));
    }

    const localSortSel = el("select");
    localSortSel.id = "wpLocalSort";
    localSortSel.setAttribute("aria-label", "排序方式");
    [
      ["favorite", "收藏优先"],
      ["name", "名称排序"],
      ["type", "按类型"],
      ["newest", "最近添加"]
    ].forEach(([v, t]) => localSortSel.add(new Option(t, v)));
    localSortSel.value = storeSettings().librarySort || "favorite";

    const rotateModeSel = el("select");
    rotateModeSel.id = "wpRotateMode";
    rotateModeSel.setAttribute("aria-label", "自动轮换频率");
    [
      ["off", "不自动轮换"],
      ["newtab", "每次新标签页轮换"],
      ["5", "每 5 分钟轮换"],
      ["30", "每 30 分钟轮换"],
      ["day", "每天轮换"]
    ].forEach(([v, t]) => rotateModeSel.add(new Option(t, v)));
    rotateModeSel.value = storeSettings().rotateMode || "off";

    const rotateScopeSel = el("select");
    rotateScopeSel.id = "wpRotateScope";
    rotateScopeSel.setAttribute("aria-label", "轮换范围");
    [
      ["all", "轮换全部"],
      ["favorites", "仅轮换收藏"]
    ].forEach(([v, t]) => rotateScopeSel.add(new Option(t, v)));
    rotateScopeSel.value = storeSettings().rotateScope || "all";

    localToolbar.append(localSearch, localTypeSel, localAgeSel, localSortSel, rotateModeSel, rotateScopeSel);

    const localGrid = el("div", "wp-grid");
    localGrid.id = "wpLocalGrid";
    localPanel.append(steamBanner, localToolbar, localGrid);

    // 3b. Workshop Discovery Panel
    const workshopPanel = el("section");
    workshopPanel.hidden = true;
    Object.assign(workshopPanel.style, { display: "flex", flexDirection: "column", gap: "11px" });

    const wsNetBar = el("div", "wp-banner");
    const wsNetLeft = el("div");
    Object.assign(wsNetLeft.style, { display: "flex", flexDirection: "column", gap: "3px", flex: "1", minWidth: "220px" });
    const wsNetHead = el("div");
    Object.assign(wsNetHead.style, { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" });
    const wsTitle = el("strong", "", "Wallpaper Engine 创意工坊");
    const wsTasks = el("span", "wp-badge-count");
    wsNetHead.append(wsTitle, wsTasks);
    const wsHint = el("div", "", "点击「一键订阅」原地展示进度，无需跳转网页，可继续浏览或切换页面。");
    wsHint.style.color = "var(--text-secondary)";
    wsNetLeft.append(wsNetHead, wsHint);
    const wsModeSwitch = el("button", "prism-btn prism-btn--sm", "切换到网页搜索");
    wsModeSwitch.type = "button";
    wsNetBar.append(wsNetLeft, wsModeSwitch);

    const wattBar = el("div", "wp-banner");
    wattBar.id = "wpWattBar";
    wattBar.hidden = true;
    const wattLeft = el("div");
    Object.assign(wattLeft.style, { display: "flex", flexDirection: "column", gap: "3px", flex: "1", minWidth: "220px" });
    const wattHead = el("div");
    Object.assign(wattHead.style, { display: "flex", alignItems: "center", gap: "8px" });
    const wattState = el("span", "wp-badge-count", "检测中");
    wattHead.append(el("strong", "", "Watt Toolkit 社区加速"), wattState);
    const wattHint = el("div", "", "一键开启 Steam 社区加速；订阅与下载仍由 Steam 完成。");
    wattHint.style.color = "var(--text-secondary)";
    wattLeft.append(wattHead, wattHint);
    const wattOps = el("div");
    Object.assign(wattOps.style, { display: "flex", gap: "6px" });
    const wattOpen = el("button", "prism-btn prism-btn--sm", "打开 Watt");
    wattOpen.type = "button";
    wattOpen.disabled = true;
    const wattStart = el("button", "prism-btn prism-btn--primary prism-btn--sm", "开启加速");
    wattStart.type = "button";
    wattStart.disabled = true;
    wattOps.append(wattOpen, wattStart);
    wattBar.append(wattLeft, wattOps);

    const wsQueryBar = el("form", "wp-toolbar");
    const wsSearchInput = el("input");
    wsSearchInput.type = "search";
    wsSearchInput.maxLength = 512;
    wsSearchInput.placeholder = "搜索名称、关键词、创意工坊 ID 或 Steam 链接…";
    wsSearchInput.autocomplete = "off";
    const wsSearchSubmit = el("button", "prism-btn prism-btn--primary", "搜索");
    wsSearchSubmit.type = "submit";

    const wsTypeSel = el("select");
    wsTypeSel.setAttribute("aria-label", "创意工坊类型");
    populateSelectOptions(wsTypeSel, window.WorkshopQuery?.types, "全部类型");

    const wsFeatureSel = el("select");
    wsFeatureSel.setAttribute("aria-label", "创意工坊功能");
    populateSelectOptions(wsFeatureSel, window.WorkshopQuery?.features, "全部功能");

    const wsAgeSel = el("select");
    wsAgeSel.setAttribute("aria-label", "创意工坊年龄分级");
    if (window.WallpaperMeta?.populateSelect) {
      window.WallpaperMeta.populateSelect(wsAgeSel, false);
    } else {
      wsAgeSel.add(new Option("年龄分级", ""));
    }

    const wsResetBtn = el("button", "prism-btn prism-btn--ghost prism-btn--sm", "重置");
    wsResetBtn.type = "button";
    wsQueryBar.append(wsSearchInput, wsSearchSubmit, wsTypeSel, wsFeatureSel, wsAgeSel, wsResetBtn);

    const wsGenres = el("div", "wp-chips wp-genres");

    const wsToolsBar = el("div", "wp-toolbar");
    const wsSorts = el("div", "wp-chips");
    const wsDaysSel = el("select");
    wsDaysSel.setAttribute("aria-label", "热门时间范围");
    populateSelectOptions(wsDaysSel, window.WorkshopQuery?.periods);
    wsDaysSel.value = "7";

    const wsLinks = el("div");
    Object.assign(wsLinks.style, { marginLeft: "auto", display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" });
    const wsWebLink = el("a", "prism-btn prism-btn--ghost prism-btn--sm", "网页版 ↗");
    wsWebLink.target = "_blank";
    wsWebLink.rel = "noopener noreferrer";
    wsWebLink.style.textDecoration = "none";
    const wsClientLink = el("a", "prism-btn prism-btn--ghost prism-btn--sm", "Steam 客户端 ↗");
    wsClientLink.style.textDecoration = "none";
    const wsSyncBtn = el("button", "prism-btn prism-btn--sm", "同步已下载");
    wsSyncBtn.type = "button";
    wsLinks.append(wsWebLink, wsClientLink, wsSyncBtn);
    wsToolsBar.append(wsSorts, wsDaysSel, wsLinks);

    const wsStatusRow = el("div");
    Object.assign(wsStatusRow.style, {
      display: "flex",
      alignItems: "center",
      gap: "10px",
      fontSize: "12px",
      color: "var(--text-secondary)"
    });
    const wsStatus = el("span", "", "准备就绪");
    const wsRetryBtn = el("button", "prism-btn prism-btn--ghost prism-btn--sm", "刷新");
    wsRetryBtn.type = "button";
    const wsSyncState = el("span");
    wsSyncState.style.marginLeft = "auto";
    wsStatusRow.append(wsStatus, wsRetryBtn, wsSyncState);

    const wsGrid = el("div", "wp-grid");
    wsGrid.id = "wpWorkshopGrid";

    const wsPagination = el("div", "wp-pagination");
    wsPagination.hidden = true;
    const wsPrevBtn = el("button", "prism-btn prism-btn--sm", "上一页");
    wsPrevBtn.type = "button";
    const wsPageText = el("span", "", "第 1 页");
    const wsNextBtn = el("button", "prism-btn prism-btn--sm", "下一页");
    wsNextBtn.type = "button";
    wsPagination.append(wsPrevBtn, wsPageText, wsNextBtn);

    workshopPanel.append(wsNetBar, wattBar, wsQueryBar, wsGenres, wsToolsBar, wsStatusRow, wsGrid, wsPagination);

    // 3c. Downloads Management Panel
    const downloadsPanel = el("section");
    downloadsPanel.hidden = true;
    Object.assign(downloadsPanel.style, { display: "flex", flexDirection: "column", gap: "12px" });

    const dlBanner = el("div", "wp-banner");
    const dlInfo = el("div");
    Object.assign(dlInfo.style, { display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" });
    dlInfo.append(el("strong", "", "后台订阅与下载队列"));
    const dlSummary = el("span", "wp-badge-count", "进行中 0 · 已完成 0 · 失败 0");
    dlInfo.append(dlSummary);

    const dlOps = el("div");
    Object.assign(dlOps.style, { display: "flex", gap: "8px" });
    const dlRefreshBtn = el("button", "prism-btn prism-btn--sm", "刷新进度");
    dlRefreshBtn.type = "button";
    const dlSyncNowBtn = el("button", "prism-btn prism-btn--primary prism-btn--sm", "立即同步本地库");
    dlSyncNowBtn.type = "button";
    dlOps.append(dlRefreshBtn, dlSyncNowBtn);
    dlBanner.append(dlInfo, dlOps);

    const dlList = el("div", "wp-downloads-list");
    dlList.id = "wpDownloadsList";
    downloadsPanel.append(dlBanner, dlList);

    body.append(localPanel, workshopPanel, downloadsPanel);
    shell.append(topbar, importPopover, body);

    // 4. Floating Live Preview Pill (<aside> direct child of #pageWallpaperCenter so it's never clipped!)
    const previewBar = el("aside", "wp-preview-bar");
    previewBar.id = "wpPreviewBar";
    previewBar.hidden = true;
    const previewTitle = el("span", "", "正在预览壁纸");
    const previewApplyBtn = el("button", "prism-btn prism-btn--primary prism-btn--sm", "应用壁纸");
    previewApplyBtn.type = "button";
    const previewCancelBtn = el("button", "prism-btn prism-btn--sm", "取消预览");
    previewCancelBtn.type = "button";
    previewBar.append(previewTitle, previewApplyBtn, previewCancelBtn);

    // 5. Workshop Preview Lightbox Modal (<section class="prism-modal"> direct child)
    const wsModal = el("section", "prism-modal");
    wsModal.id = "wpWsPreviewModal";
    wsModal.hidden = true;
    wsModal.style.pointerEvents = "auto";

    const wsModalPanel = el("div", "prism-modal__panel");
    const wsModalHead = el("header", "prism-modal__header");
    const wsModalTitle = el("h3", "", "壁纸详情");
    const wsModalClose = el("button", "prism-btn prism-btn--ghost prism-btn--sm", "关闭");
    wsModalClose.type = "button";
    wsModalHead.append(wsModalTitle, wsModalClose);

    const wsModalBody = el("div", "prism-modal__body");
    const wsModalCover = el("div");
    const wsModalMeta = el("div");
    wsModalMeta.style.fontSize = "12px";
    wsModalMeta.style.color = "var(--text-secondary)";
    const wsModalTags = el("div", "wp-chips");
    wsModalBody.append(wsModalCover, wsModalMeta, wsModalTags);

    const wsModalFooter = el("footer", "prism-modal__footer");
    const wsModalExternal = el("a", "prism-btn prism-btn--ghost", "Steam 网页详情 ↗");
    wsModalExternal.target = "_blank";
    wsModalExternal.rel = "noopener noreferrer";
    wsModalExternal.style.textDecoration = "none";
    const wsModalSteam = el("a", "prism-btn", "在 Steam 中打开");
    wsModalSteam.style.textDecoration = "none";
    const wsModalSubHost = el("div");
    wsModalFooter.append(wsModalExternal, wsModalSteam, wsModalSubHost);

    wsModalPanel.append(wsModalHead, wsModalBody, wsModalFooter);
    wsModal.append(wsModalPanel);

    // 6. Right-Side Glass Current Wallpaper Tuning Drawer (<aside id="wpTuningDrawer">)
    const tuningDrawer = el("aside", "wp-tuning-drawer");
    tuningDrawer.id = "wpTuningDrawer";
    tuningDrawer.hidden = true;
    tuningDrawer.setAttribute("aria-label", "当前壁纸调参抽屉");

    const tuningHead = el("header", "wp-tuning-drawer__header");
    const tuningTitleGroup = el("div");
    Object.assign(tuningTitleGroup.style, { display: "flex", alignItems: "center", gap: "8px", minWidth: "0", flex: "1" });
    const tuningName = el("strong", "", "当前壁纸");
    Object.assign(tuningName.style, { fontSize: "14px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" });
    const tuningTypeBadge = el("span", "wp-badge-count", "IMAGE");
    tuningTitleGroup.append(tuningName, tuningTypeBadge);

    const tuningHeadOps = el("div");
    Object.assign(tuningHeadOps.style, { display: "flex", gap: "6px", flex: "none" });
    const tuningResetBtn = el("button", "prism-btn prism-btn--ghost prism-btn--sm", "重置当前");
    tuningResetBtn.type = "button";
    const tuningCloseBtn = el("button", "prism-btn prism-btn--sm", "关闭");
    tuningCloseBtn.type = "button";
    tuningHeadOps.append(tuningResetBtn, tuningCloseBtn);
    tuningHead.append(tuningTitleGroup, tuningHeadOps);

    const tuningBody = el("div", "wp-tuning-drawer__body");

    // Priority cache switch (.toggle-control)
    const tuningPinRow = el("div", "drawer-section");
    const tuningPinLabel = el("label", "toggle-control");
    const tuningPinText = el("span", "");
    tuningPinText.append(document.createTextNode("优先缓存（0ms 秒开）"));
    const tuningPinCount = el("small", "", "已缓存 0/5 张");
    tuningPinText.append(tuningPinCount);
    const tuningPinToggle = el("input");
    tuningPinToggle.type = "checkbox";
    tuningPinLabel.append(tuningPinText, tuningPinToggle, el("i"));
    tuningPinRow.append(tuningPinLabel);

    // Video timeline scrubber
    const tuningTimeline = el("div", "video-timeline");
    tuningTimeline.hidden = true;
    Object.assign(tuningTimeline.style, {
      display: "flex",
      alignItems: "center",
      gap: "8px",
      padding: "8px 10px",
      borderRadius: "10px",
      background: "rgba(255, 255, 255, 0.08)",
      fontSize: "11px"
    });
    const tuningTimelineElapsed = el("span", "elapsed", "00:00");
    const tuningTimelineRange = el("input");
    tuningTimelineRange.type = "range";
    tuningTimelineRange.min = "0";
    tuningTimelineRange.max = "1";
    tuningTimelineRange.step = "0.05";
    tuningTimelineRange.value = "0";
    tuningTimelineRange.style.flex = "1";
    tuningTimelineRange.setAttribute("aria-label", "视频壁纸进度");
    const tuningTimelineDuration = el("span", "duration", "00:00");
    tuningTimeline.append(tuningTimelineElapsed, tuningTimelineRange, tuningTimelineDuration);

    const tuningGrid = el("div", "wp-tuning-grid");

    const mkSelectField = (labelText, controlFor, options) => {
      const wrap = el("label");
      if (controlFor) wrap.dataset.controlFor = controlFor;
      wrap.append(document.createTextNode(labelText));
      const sel = el("select");
      Object.assign(sel.style, {
        padding: "7px 10px",
        borderRadius: "9px",
        border: "1px solid rgba(255, 255, 255, 0.22)",
        background: "rgba(255, 255, 255, 0.10)",
        color: "var(--text-primary)",
        fontSize: "12px"
      });
      for (const [val, txt] of options) sel.add(new Option(txt, val));
      wrap.append(sel);
      return { wrap, sel };
    };

    const mkRangeField = (labelText, min, max, unit) => {
      const wrap = el("label", "slider-row is-full");
      const head = el("div", "slider-row__head");
      head.append(el("span", "", labelText));
      const out = el("output", "", `${min}${unit}`);
      head.append(out);
      const input = el("input");
      input.type = "range";
      input.min = String(min);
      input.max = String(max);
      wrap.append(head, input);
      return { wrap, input, out };
    };

    const mkToggleField = (labelText, subText, controlFor) => {
      const wrap = el("label", "toggle-control");
      if (controlFor) wrap.dataset.controlFor = controlFor;
      const textWrap = el("span");
      textWrap.append(document.createTextNode(labelText));
      if (subText) textWrap.append(el("small", "", subText));
      const input = el("input");
      input.type = "checkbox";
      wrap.append(textWrap, input, el("i"));
      return { wrap, input };
    };

    const fitField = mkSelectField("填充方式", "image,video,scene", [
      ["cover", "铺满屏幕"],
      ["contain", "完整显示"],
      ["fill", "拉伸填充"]
    ]);
    const speedField = mkSelectField("播放速度", "video", [
      ["0.5", "0.5×"],
      ["0.75", "0.75×"],
      ["1", "1×"],
      ["1.25", "1.25×"],
      ["1.5", "1.5×"],
      ["2", "2×"]
    ]);
    const timelineModeField = mkSelectField("底部进度条", "video", [
      ["hidden", "不显示"],
      ["auto", "底边悬停自动显示"],
      ["always", "始终显示"]
    ]);
    const fpsField = mkSelectField("Scene 帧率", "scene", [
      ["15", "15 FPS"],
      ["30", "30 FPS"],
      ["60", "60 FPS"],
      ["90", "90 FPS"]
    ]);
    const qualityField = mkSelectField("渲染画质", "scene", [
      ["auto", "自动（按显卡）"],
      ["high", "高"],
      ["medium", "中"],
      ["low", "低"],
      ["off", "关闭后期"]
    ]);
    const dprField = mkSelectField("渲染清晰度", "scene", [
      ["0", "自动"],
      ["1", "100%"],
      ["0.75", "75%"],
      ["0.5", "50%"]
    ]);

    const tuningRenderStats = el("div", "render-stats", "FPS -- · 图层 -- · 显存 --");
    tuningRenderStats.dataset.controlFor = "scene";

    const brightField = mkRangeField("亮度", 30, 150, "%");
    const blurField = mkRangeField("模糊", 0, 24, "px");
    const overlayField = mkRangeField("遮罩", 0, 70, "%");

    const soundField = mkToggleField("壁纸声音", "视频 / Scene / Web", "video,scene,web");
    const spectrumField = mkToggleField("音乐律动", "默认播放设备 · 不用麦克风", "web,scene");
    const mediaField = mkToggleField("曲目信息", "允许壁纸同步歌名与进度", "web,scene");

    tuningGrid.append(
      fitField.wrap,
      speedField.wrap,
      timelineModeField.wrap,
      fpsField.wrap,
      qualityField.wrap,
      dprField.wrap,
      tuningRenderStats,
      brightField.wrap,
      blurField.wrap,
      overlayField.wrap,
      soundField.wrap,
      spectrumField.wrap,
      mediaField.wrap
    );

    const tuningPropsWrap = el("div", "engine-properties");
    tuningPropsWrap.id = "wpEngineProperties";
    tuningPropsWrap.hidden = true;
    tuningPropsWrap.append(el("h4", "", "壁纸专属属性"));
    const tuningPropsControls = el("div");
    tuningPropsControls.id = "wpEnginePropertyControls";
    tuningPropsWrap.append(tuningPropsControls);

    tuningBody.append(tuningPinRow, tuningTimeline, tuningGrid, tuningPropsWrap);
    tuningDrawer.append(tuningHead, tuningBody);

    rootEl.replaceChildren(shell, previewBar, wsModal, tuningDrawer);

    refs = {
      shell,
      tabButtons,
      localTabCount,
      favTabCount,
      dlTabBadge,
      layoutGridBtn,
      layoutMasonryBtn,
      importToggleBtn,
      steamSyncBtn,
      randomBtn,
      tuningToggleBtn,
      importPopover,
      importClose,
      chooseFilesBtn,
      fileInput,
      chooseFolderBtn,
      folderInput,
      urlForm,
      urlInput,
      urlType,
      previewBar,
      previewTitle,
      previewApplyBtn,
      previewCancelBtn,
      localPanel,
      steamBanner,
      steamStatusText,
      localSummary,
      localSearch,
      localType: localTypeSel,
      localAge: localAgeSel,
      localSort: localSortSel,
      rotateMode: rotateModeSel,
      rotateScope: rotateScopeSel,
      localGrid,
      workshopPanel,
      wsTitle,
      wsTasks,
      wsHint,
      wsModeSwitch,
      wattBar,
      wattState,
      wattHint,
      wattOpen,
      wattStart,
      wsQueryBar,
      wsSearchInput,
      wsType: wsTypeSel,
      wsFeature: wsFeatureSel,
      wsAge: wsAgeSel,
      wsResetBtn,
      wsGenres,
      wsSorts,
      wsDays: wsDaysSel,
      wsWebLink,
      wsClientLink,
      wsSyncBtn,
      wsStatus,
      wsRetryBtn,
      wsSyncState,
      wsGrid,
      wsPagination,
      wsPrevBtn,
      wsPageText,
      wsNextBtn,
      downloadsPanel,
      dlSummary,
      dlSyncNowBtn,
      dlRefreshBtn,
      dlList,
      wsModal,
      wsModalTitle,
      wsModalClose,
      wsModalCover,
      wsModalMeta,
      wsModalTags,
      wsModalExternal,
      wsModalSteam,
      wsModalSubHost,
      wsModalSubBtn: null,
      tuningDrawer,
      tuningName,
      tuningTypeBadge,
      tuningResetBtn,
      tuningCloseBtn,
      tuningPinRow,
      tuningPinToggle,
      tuningPinCount,
      tuningTimeline,
      tuningTimelineElapsed,
      tuningTimelineRange,
      tuningTimelineDuration,
      tuningFit: fitField.sel,
      tuningSpeed: speedField.sel,
      tuningTimelineMode: timelineModeField.sel,
      tuningFps: fpsField.sel,
      tuningQuality: qualityField.sel,
      tuningDpr: dprField.sel,
      tuningRenderStats,
      tuningBrightness: brightField.input,
      tuningBrightnessOut: brightField.out,
      tuningBlur: blurField.input,
      tuningBlurOut: blurField.out,
      tuningOverlay: overlayField.input,
      tuningOverlayOut: overlayField.out,
      tuningSound: soundField.input,
      tuningSpectrum: spectrumField.input,
      tuningSpectrumSub: spectrumField.wrap.querySelector("small"),
      tuningMedia: mediaField.input,
      tuningMediaSub: mediaField.wrap.querySelector("small"),
      tuningPropsWrap,
      tuningPropsControls
    };

    applyLayoutMode(layoutMode);
    renderWorkshopFilterChips();
    bindEvents();
  }

  function bindEvents() {
    refs.layoutGridBtn.addEventListener("click", () => applyLayoutMode("grid"));
    refs.layoutMasonryBtn.addEventListener("click", () => applyLayoutMode("masonry"));

    refs.importToggleBtn.addEventListener("click", () => toggleImportPopover());
    refs.importClose.addEventListener("click", () => toggleImportPopover(false));
    refs.steamSyncBtn.addEventListener("click", () => syncSteamLibrary({ silent: false, force: true }));
    refs.randomBtn.addEventListener("click", async () => {
      const ok = await wpApi()?.rotateWallpaper?.(true);
      if (ok) {
        syncActiveCardStates();
        syncTuningDrawer();
      }
    });
    refs.tuningToggleBtn.addEventListener("click", () => {
      if (tuningOpen) closeTuningDrawer();
      else openTuningDrawer();
    });

    // Import panel drag & file/folder/URL handlers
    refs.chooseFilesBtn.addEventListener("click", () => refs.fileInput.click());
    ["dragenter", "dragover"].forEach((evt) => {
      refs.importPopover.addEventListener(evt, (event) => {
        event.preventDefault();
        refs.importPopover.classList.add("is-dragging");
      });
    });
    ["dragleave", "drop"].forEach((evt) => {
      refs.importPopover.addEventListener(evt, (event) => {
        event.preventDefault();
        refs.importPopover.classList.remove("is-dragging");
      });
    });
    refs.importPopover.addEventListener("drop", async (event) => {
      const files = event.dataTransfer?.files;
      if (files?.length) {
        await wpApi()?.importMedia?.(files);
        toggleImportPopover(false);
        await renderLocalLibrary();
      }
    });
    refs.fileInput.addEventListener("change", async () => {
      if (refs.fileInput.files?.length) {
        await wpApi()?.importMedia?.(refs.fileInput.files);
        refs.fileInput.value = "";
        toggleImportPopover(false);
        await renderLocalLibrary();
      }
    });
    refs.chooseFolderBtn.addEventListener("click", () => refs.folderInput.click());
    refs.folderInput.addEventListener("change", async () => {
      if (refs.folderInput.files?.length) {
        await wpApi()?.importWallpaperEngineFolder?.(refs.folderInput.files);
        refs.folderInput.value = "";
        toggleImportPopover(false);
        await renderLocalLibrary();
      }
    });
    refs.urlForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const url = refs.urlInput.value.trim();
      const type = refs.urlType.value;
      if (!url) return;
      try {
        await wpApi()?.importUrl?.(url, type);
        refs.urlForm.reset();
        toggleImportPopover(false);
        await renderLocalLibrary();
      } catch {
        showToast("请输入有效的 http / https 图片或视频地址");
      }
    });

    // Preview bar
    refs.previewApplyBtn.addEventListener("click", confirmPreview);
    refs.previewCancelBtn.addEventListener("click", cancelPreview);

    // Local filters
    refs.localSearch.addEventListener("input", () => {
      clearTimeout(localSearchTimer);
      localSearchTimer = setTimeout(() => {
        localQuery = refs.localSearch.value.trim().toLowerCase();
        renderLocalLibrary();
      }, 120);
    });
    refs.localType.addEventListener("change", () => {
      localType = refs.localType.value;
      renderLocalLibrary();
    });
    refs.localAge.addEventListener("change", () => {
      localAge = refs.localAge.value;
      renderLocalLibrary();
    });
    refs.localSort.addEventListener("change", () => {
      storeSettings().librarySort = refs.localSort.value;
      saveStoreSettings();
      renderLocalLibrary();
    });
    refs.rotateMode.addEventListener("change", () => {
      storeSettings().rotateMode = refs.rotateMode.value;
      storeSettings().lastRotation = Date.now();
      saveStoreSettings();
      showToast("自动轮换设置已保存");
    });
    refs.rotateScope.addEventListener("change", () => {
      storeSettings().rotateScope = refs.rotateScope.value;
      saveStoreSettings();
    });

    // Workshop search & filters
    refs.wsQueryBar.addEventListener("submit", (event) => {
      event.preventDefault();
      runWorkshopQuery(1, true);
    });
    refs.wsSearchInput.addEventListener("search", () => {
      if (!refs.wsSearchInput.value && wsQueryObj?.query) runWorkshopQuery(1);
    });
    [refs.wsType, refs.wsFeature, refs.wsAge, refs.wsDays].forEach((sel) => {
      sel.addEventListener("change", () => runWorkshopQuery(1));
    });
    refs.wsResetBtn.addEventListener("click", () => {
      refs.wsSearchInput.value = "";
      refs.wsType.value = "";
      refs.wsFeature.value = "";
      refs.wsAge.value = "";
      wsGenre = "";
      wsSort = "trend";
      wsExpanded = false;
      refs.wsDays.value = "7";
      renderWorkshopFilterChips();
      runWorkshopQuery(1);
    });
    refs.wsPrevBtn.addEventListener("click", () => runWorkshopQuery((wsQueryObj?.page || 1) - 1));
    refs.wsNextBtn.addEventListener("click", () => runWorkshopQuery((wsQueryObj?.page || 1) + 1));
    refs.wsRetryBtn.addEventListener("click", () => runWorkshopQuery(wsQueryObj?.page || 1, true));
    refs.wsSyncBtn.addEventListener("click", () => syncSteamLibrary({ silent: false, force: true }));
    refs.wsWebLink.addEventListener("click", () => { wsWaitingForSteam = true; });
    refs.wsClientLink.addEventListener("click", () => { wsWaitingForSteam = true; });
    refs.wsModeSwitch.addEventListener("click", () => {
      wsWebMode = !wsWebMode;
      wsRetryAfterWatt = false;
      wsLiveDownUntil = 0;
      refs.wattBar.hidden = !wsWebMode;
      refs.wsTitle.textContent = wsWebMode ? "Steam 社区网页搜索" : "Wallpaper Engine 创意工坊";
      refs.wsModeSwitch.textContent = wsWebMode ? "切回本机接口" : "切换到网页搜索";
      setWorkshopHint(wsWebMode
        ? "仅搜索改用社区网页；「一键订阅」仍通过本机 Steam 接口在后台完成。"
        : "点击「一键订阅」原地展示进度，无需跳转网页，可继续浏览或切换页面。");
      if (wsWebMode) checkWatt();
      runWorkshopQuery(1, true);
    });
    refs.wattStart.addEventListener("click", () => triggerWatt("watt-start"));
    refs.wattOpen.addEventListener("click", () => triggerWatt("watt-open"));

    refs.wsModalClose.addEventListener("click", closeWorkshopPreviewModal);
    refs.wsModal.addEventListener("click", (event) => {
      if (event.target === refs.wsModal) closeWorkshopPreviewModal();
    });

    // Downloads controls
    refs.dlSyncNowBtn.addEventListener("click", () => syncSteamLibrary({ silent: false, force: true }));
    refs.dlRefreshBtn.addEventListener("click", () => pollBridgeDownloads());

    // Tuning Drawer controls
    refs.tuningCloseBtn.addEventListener("click", closeTuningDrawer);
    refs.tuningResetBtn.addEventListener("click", async () => {
      if (typeof wpApi()?.resetCurrentTuning === "function") {
        await wpApi().resetCurrentTuning();
      } else {
        const id = getActiveWallpaperId();
        if (storeSettings().wallpaperOverrides && id) {
          delete storeSettings().wallpaperOverrides[id];
          saveStoreSettings();
        }
        if (id) await wpApi()?.applyWallpaper?.(id);
      }
      syncTuningDrawer();
      showToast("当前壁纸已恢复默认参数");
    });

    refs.tuningPinToggle.addEventListener("change", async () => {
      const item = wpApi()?.getCurrentItem?.();
      if (!item || item.css || !window.PickFast) return;
      if (!refs.tuningPinToggle.checked) {
        window.PickFast.unpin(item.id);
        showToast("已取消当前壁纸的优先缓存");
      } else {
        if (!window.PickFast.pin(item.id)) {
          refs.tuningPinToggle.checked = false;
          showToast(`最多优先缓存 ${window.PickFast.max || 5} 张壁纸`);
          return;
        }
        showToast("已开启优先缓存，正在准备启动图…");
        try { await window.PickFast.prepare(item); } catch { /* ignore */ }
      }
      syncTuningDrawer();
      renderLocalLibrary();
    });

    refs.tuningTimelineRange.addEventListener("input", () => {
      const time = Number(refs.tuningTimelineRange.value);
      const wp = wpApi();
      if (typeof wp?.seekVideo === "function") {
        wp.seekVideo(time);
      } else {
        const video = document.getElementById("wallpaperVideo");
        if (video && Number.isFinite(time)) video.currentTime = time;
      }
      syncVideoTimelineFromDom();
    });

    refs.tuningFit.addEventListener("change", () => wpApi()?.updateTuning?.("fit", refs.tuningFit.value));
    refs.tuningSpeed.addEventListener("change", () => wpApi()?.updateTuning?.("speed", Number(refs.tuningSpeed.value)));
    refs.tuningTimelineMode?.addEventListener("change", () => {
      const mode = refs.tuningTimelineMode.value;
      storeSettings().timelineMode = mode;
      saveStoreSettings();
      wpApi()?.setTimelineMode?.(mode);
    });
    refs.tuningFps.addEventListener("change", () => wpApi()?.updateTuning?.("fps", Number(refs.tuningFps.value)));
    refs.tuningQuality.addEventListener("change", () => wpApi()?.updateTuning?.("quality", refs.tuningQuality.value));
    refs.tuningDpr.addEventListener("change", () => wpApi()?.updateTuning?.("renderDpr", Number(refs.tuningDpr.value)));

    refs.tuningBrightness.addEventListener("input", () => {
      const val = Number(refs.tuningBrightness.value);
      refs.tuningBrightnessOut.textContent = `${val}%`;
      wpApi()?.updateTuning?.("brightness", val);
    });
    refs.tuningBlur.addEventListener("input", () => {
      const val = Number(refs.tuningBlur.value);
      refs.tuningBlurOut.textContent = `${val}px`;
      wpApi()?.updateTuning?.("blur", val);
    });
    refs.tuningOverlay.addEventListener("input", () => {
      const val = Number(refs.tuningOverlay.value);
      refs.tuningOverlayOut.textContent = `${val}%`;
      wpApi()?.updateTuning?.("overlay", val);
    });

    refs.tuningSound.addEventListener("change", () => wpApi()?.updateTuning?.("sound", refs.tuningSound.checked));
    refs.tuningSpectrum.addEventListener("change", () => wpApi()?.updateTuning?.("spectrum", refs.tuningSpectrum.checked));
    refs.tuningMedia.addEventListener("change", () => wpApi()?.updateTuning?.("mediaInfo", refs.tuningMedia.checked));

    // Close overlays cleanly on Escape (capture phase so Page 2 overlays take priority)
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !isPageVisible()) return;
      if (refs.wsModal && !refs.wsModal.hidden) {
        event.preventDefault();
        event.stopPropagation();
        closeWorkshopPreviewModal();
      } else if (tuningOpen) {
        event.preventDefault();
        event.stopPropagation();
        closeTuningDrawer();
      } else if (importOpen) {
        event.preventDefault();
        event.stopPropagation();
        toggleImportPopover(false);
      } else if (previewItem) {
        event.preventDefault();
        event.stopPropagation();
        cancelPreview();
      }
    }, true);

    // Session storage listener for background service worker subscription updates
    if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        const key = getSubKey();
        if (area === "session" && changes[key]) {
          storageChangedRev++;
          receiveSubscriptions(changes[key].newValue);
        }
      });
    }

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        stopDownloadPolling();
        setStatsTimer(false);
      } else if (isPageVisible()) {
        readSessionSubscriptions();
        ensureDownloadPolling();
        if (tuningOpen) setStatsTimer(true);
      }
    });

    window.addEventListener("focus", () => {
      if (!isPageVisible()) return;
      if (wsWaitingForSteam) {
        wsWaitingForSteam = false;
        syncSteamLibrary({ silent: true, force: true });
      }
      if (wsRetryAfterWatt && !wsWattBusy && activeTab === "workshop") {
        checkWatt();
        runWorkshopQuery(wsQueryObj?.page || 1, true);
      }
    });

    window.PrismPager?.onChange?.((pageIndex) => {
      if (pageIndex === 2) {
        readSessionSubscriptions();
        ensureDownloadPolling();
        if (tuningOpen) setStatsTimer(true);
        syncActiveCardStates();
      } else {
        stopDownloadPolling();
        setStatsTimer(false);
        if (previewItem) cancelPreview();
        if (importOpen) toggleImportPopover(false);
        if (tuningOpen) closeTuningDrawer();
      }
    });

    const wp = wpApi();
    if (typeof wp?.on === "function") {
      wp.on("wallpaper-changed", () => {
        syncActiveCardStates();
        if (tuningOpen) syncTuningDrawer();
      });
      wp.on("library-changed", () => {
        renderLocalLibrary();
        updateAllWorkshopSubscribeButtons();
        if (activeTab === "downloads") renderDownloadsTab();
      });
      wp.on("properties-ready", () => {
        if (tuningOpen) syncTuningDrawer();
      });
      wp.on("favorites-changed", () => {
        if (activeTab === "local" || activeTab === "favorites") renderLocalLibrary();
        else updateTabCounts();
      });
      wp.on("tuning-changed", () => {
        if (tuningOpen) syncTuningDrawer();
      });
      wp.on("audio-media-status", (st) => {
        if (refs.tuningSpectrumSub && st && "audio" in st) {
          refs.tuningSpectrumSub.textContent = typeof st.audio === "string"
            ? st.audio
            : (st.audio ? "系统音频频谱捕获已连接" : "开启后捕获系统音频，驱动支持音频响应的壁纸");
        }
        if (refs.tuningMediaSub && st && "media" in st) {
          refs.tuningMediaSub.textContent = typeof st.media === "string"
            ? st.media
            : (st.media ? "系统媒体信息同步已连接" : "开启后向互动壁纸传递当前播放歌曲信息");
        }
      });
      wp.on("steam-status", (info) => {
        steamConnected = Boolean(info?.connected);
        refs.steamBanner.classList.toggle("is-connected", steamConnected);
      });
    }
  }

  function ensureMounted() {
    if (mounted) {
      readSessionSubscriptions();
      syncActiveCardStates();
      ensureDownloadPolling();
      return true;
    }
    rootEl = document.getElementById("pageWallpaperCenter");
    if (!rootEl) return false;
    mounted = true;
    buildDOM();
    readSessionSubscriptions();
    renderLocalLibrary();
    syncSteamLibrary({ silent: true, force: false });
    ensureDownloadPolling();
    return true;
  }

  function isMounted() {
    return mounted;
  }

  window.PrismWallpaperCenter = {
    ensureMounted,
    isMounted,
    switchTab,
    openTuningDrawer,
    closeTuningDrawer,
    refreshLibrary: renderLocalLibrary,
    refreshDownloads: pollBridgeDownloads,
    cancelPreview
  };
})();
