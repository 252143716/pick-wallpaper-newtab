"use strict";

(() => {
  const FALLBACK_ENGINES = {
    bing: { name: "Bing", url: "https://www.bing.com/search?q=", placeholder: "在 Bing 搜索，或输入网站 / 快捷方式…" },
    baidu: { name: "百度", url: "https://www.baidu.com/s?wd=", placeholder: "在百度搜索，或输入网站 / 快捷方式…" },
    google: { name: "Google", url: "https://www.google.com/search?q=", placeholder: "在 Google 搜索，或输入网站 / 快捷方式…" }
  };

  const ENGINE_ORDER = ["bing", "baidu", "google"];

  const ENGINE_ICONS = {
    bing: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M5.5 3.5v14.8l4.4 2.2 8.6-4.9v-4.2l-5.8-2.1-1.9 3.6 3.5 1.3-4.6 2.7V5.6z"/></svg>',
    baidu: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="7.4" cy="9.2" r="2.1" fill="currentColor"/><circle cx="11.2" cy="6.6" r="2.1" fill="currentColor"/><circle cx="15.2" cy="7.4" r="2.1" fill="currentColor"/><circle cx="17.8" cy="11.2" r="2.0" fill="currentColor"/><path fill="currentColor" d="M12.2 11.4c-3.1 0-5.7 2.2-5.7 4.7 0 2 1.5 3.4 3.5 3.4 1.1 0 2-.3 2.7-.3s1.6.3 2.7.3c2 0 3.5-1.4 3.5-3.4 0-2.5-3.6-4.7-6.7-4.7z"/></svg>',
    google: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12.2 10.4v3.4h4.8c-.2 1.2-1.4 3.5-4.8 3.5-2.9 0-5.2-2.4-5.2-5.3s2.3-5.3 5.2-5.3c1.6 0 2.7.7 3.4 1.3l2.3-2.2C16.5 4.4 14.5 3.5 12.2 3.5 7.4 3.5 3.5 7.4 3.5 12s3.9 8.5 8.7 8.5c5 0 8.3-3.5 8.3-8.4 0-.6-.1-1.1-.2-1.7h-8.1z"/></svg>'
  };

  function getEngines() {
    const cfg = typeof window !== "undefined" && window.PrismConfig?.ENGINES;
    if (cfg && typeof cfg === "object" && Object.keys(cfg).length) return cfg;
    return FALLBACK_ENGINES;
  }

  function isSafeUrl(raw) {
    if (typeof raw !== "string") return false;
    const trimmed = raw.trim();
    if (!trimmed) return false;
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }

  function fuzzySubsequenceScore(needle, haystack) {
    if (!needle || !haystack) return 0;
    let ni = 0;
    let streak = 0;
    let bestStreak = 0;
    for (let hi = 0; hi < haystack.length && ni < needle.length; hi++) {
      if (haystack[hi] === needle[ni]) {
        ni++;
        streak++;
        if (streak > bestStreak) bestStreak = streak;
      } else {
        streak = 0;
      }
    }
    if (ni !== needle.length) return 0;
    const density = needle.length / Math.max(1, haystack.length);
    return Math.round(25 + density * 25 + bestStreak * 4);
  }

  function scoreText(q, text, weight = 1) {
    if (!text) return 0;
    const lower = String(text).toLowerCase();
    if (lower === q) return Math.round(120 * weight);
    if (lower.startsWith(q)) return Math.round(95 * weight);
    const idx = lower.indexOf(q);
    if (idx >= 0) return Math.round((78 - Math.min(idx, 20)) * weight);
    return Math.round(fuzzySubsequenceScore(q, lower) * weight);
  }

  function extractHost(url) {
    try {
      return new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
    } catch {
      return "";
    }
  }

  function matchLocalItems(query, items) {
    const q = String(query || "").trim().toLowerCase();
    if (!q || !Array.isArray(items)) return [];
    const results = [];

    const visitLink = (entry, folderId = null, folderName = "") => {
      if (!entry || typeof entry !== "object") return;
      if (!isSafeUrl(entry.url)) return;
      const nameScore = scoreText(q, entry.name, 1.0);
      const host = extractHost(entry.url);
      const hostScore = scoreText(q, host, 0.85);
      const urlScore = scoreText(q, entry.url, 0.55);
      const iconScore = scoreText(q, entry.icon, 0.5);
      const folderScore = folderName ? scoreText(q, folderName, 0.45) : 0;
      const best = Math.max(nameScore, hostScore, urlScore, iconScore, folderScore);
      if (best > 0) {
        results.push({
          id: entry.id || entry.url,
          kind: "link",
          name: String(entry.name || host || entry.url),
          url: entry.url.trim(),
          icon: entry.icon || "",
          color: entry.color || "#7dd3fc",
          customIconId: entry.customIconId || "",
          customIconUrl: entry.customIconUrl || "",
          folderId,
          folderName,
          score: best + (folderId ? 0 : 3)
        });
      }
    };

    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const kind = item.kind || (Array.isArray(item.children) ? "folder" : "link");
      if (kind === "folder") {
        const folderScore = scoreText(q, item.name, 0.95);
        const children = Array.isArray(item.children) ? item.children : [];
        if (folderScore > 0) {
          results.push({
            id: item.id,
            kind: "folder",
            name: String(item.name || "文件夹"),
            url: "",
            icon: item.icon || "",
            color: item.color || "#c4b5fd",
            childCount: children.length,
            folderId: null,
            folderName: "",
            score: folderScore
          });
        }
        for (const child of children) {
          visitLink(child, item.id || null, String(item.name || ""));
        }
      } else {
        visitLink(item, null, "");
      }
    }

    results.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "zh-CN"));
    return results.slice(0, 10);
  }

  function looksLikeDirectUrl(raw) {
    const s = String(raw || "").trim();
    if (!s || /\s/.test(s)) return null;
    if (/^https?:\/\//i.test(s)) {
      return isSafeUrl(s) ? s : null;
    }
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(s) && !s.endsWith(".")) {
      const candidate = "https://" + s;
      return isSafeUrl(candidate) ? candidate : null;
    }
    return null;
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

  // Runtime state (browser)
  let initialized = false;
  let hostEl = null;
  let capsuleEl = null;
  let formEl = null;
  let engineBtn = null;
  let inputEl = null;
  let suggestEl = null;

  let expanded = false;
  let hovered = false;
  let focused = false;
  let blurTimer = null;
  let onlineDebounce = null;
  let onlineAbort = null;
  let localHits = [];
  let wallpaperHits = [];
  let onlineHits = [];
  let activeIndex = -1;
  let lastQuery = "";

  function matchLocalWallpapers(query) {
    const q = String(query || "").trim().toLowerCase();
    if (!q || q.length < 1 || typeof window === "undefined") return [];
    const steam = window.PrismWallpaper?.getSteamWallpapers?.() || [];
    const builtins = window.PrismConfig?.BUILTINS || [];
    const all = [...builtins, ...steam];
    const results = [];
    for (const wp of all) {
      if (!wp || !wp.id) continue;
      const name = String(wp.name || wp.title || "");
      const tags = Array.isArray(wp.tags) ? wp.tags.join(" ") : "";
      const best = Math.max(scoreText(q, name, 1.0), scoreText(q, tags, 0.55));
      if (best >= 42) {
        results.push({
          id: wp.id,
          name: name || wp.id,
          type: wp.type || "image",
          previewURL: wp.previewURL || "",
          score: best
        });
      }
    }
    results.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "zh-CN"));
    return results.slice(0, 4);
  }

  function getStore() {
    return typeof window !== "undefined" ? window.PrismStore : null;
  }

  function getCurrentEngineKey() {
    const engines = getEngines();
    const key = getStore()?.settings?.engine || "bing";
    return engines[key] ? key : Object.keys(engines)[0] || "bing";
  }

  function saveEngineKey(key) {
    const store = getStore();
    if (!store) return;
    if (typeof store.updateSettings === "function") {
      store.updateSettings({ engine: key });
    } else if (store.settings) {
      store.settings.engine = key;
      if (typeof store.saveSettings === "function") store.saveSettings();
      else if (typeof store.save === "function") store.save();
    }
  }

  function getPlaceholderText(isExpanded) {
    const engines = getEngines();
    const key = getCurrentEngineKey();
    const eng = engines[key] || FALLBACK_ENGINES.bing;
    if (!isExpanded) {
      return `${eng.name} 搜索…`;
    }
    return eng.placeholder || `使用 ${eng.name} 搜索，或输入网址 / 检索收藏夹…`;
  }

  function updateEngineUI() {
    const engines = getEngines();
    const key = getCurrentEngineKey();
    const eng = engines[key] || FALLBACK_ENGINES.bing;
    if (engineBtn) {
      engineBtn.innerHTML = ENGINE_ICONS[key] || ENGINE_ICONS.bing;
      engineBtn.dataset.engine = key;
      engineBtn.title = `当前搜索引擎：${eng.name}（点击或按 Tab 切换）`;
      engineBtn.setAttribute("aria-label", `切换搜索引擎（当前：${eng.name}）`);
    }
    if (inputEl) {
      inputEl.placeholder = getPlaceholderText(expanded);
    }
  }

  function cycleEngine() {
    const engines = getEngines();
    const keys = ENGINE_ORDER.filter((k) => engines[k]);
    const list = keys.length ? keys : Object.keys(engines);
    const cur = getCurrentEngineKey();
    const next = list[(list.indexOf(cur) + 1) % list.length] || "bing";
    saveEngineKey(next);
    updateEngineUI();
    if (inputEl && inputEl.value.trim()) {
      scheduleOnlineSuggest(inputEl.value.trim());
    }
    window.PrismDesktop?.showToast?.(`搜索引擎已切换为 ${engines[next]?.name || next}`, 1600);
  }

  function setExpanded(next) {
    expanded = Boolean(next);
    if (capsuleEl) capsuleEl.classList.toggle("is-expanded", expanded);
    if (hostEl) hostEl.classList.toggle("is-expanded", expanded);
    if (inputEl) inputEl.placeholder = getPlaceholderText(expanded);
  }

  function expand() {
    clearTimeout(blurTimer);
    setExpanded(true);
  }

  function collapse(force = false) {
    clearTimeout(blurTimer);
    if (!force && inputEl && inputEl.value.trim()) return;
    if (force && inputEl) {
      inputEl.blur();
    }
    focused = false;
    setExpanded(false);
    hideSuggest();
  }

  function focus() {
    clearTimeout(blurTimer);
    setExpanded(true);
    if (inputEl) {
      inputEl.focus();
      inputEl.select?.();
      if (inputEl.value.trim()) {
        onInput();
      }
    }
  }

  function hideSuggest() {
    activeIndex = -1;
    if (suggestEl) {
      suggestEl.hidden = true;
      suggestEl.innerHTML = "";
    }
  }

  function getFlatSuggestions() {
    const combined = [];
    for (const item of localHits) {
      combined.push({ type: "local", item });
    }
    for (const wp of wallpaperHits) {
      combined.push({ type: "wallpaper", wp });
    }
    for (const text of onlineHits) {
      combined.push({ type: "online", text });
    }
    return combined;
  }

  function renderSuggest() {
    if (!suggestEl) return;
    const combined = getFlatSuggestions();
    if (!combined.length || !focused) {
      suggestEl.hidden = true;
      suggestEl.innerHTML = "";
      activeIndex = -1;
      return;
    }
    if (activeIndex >= combined.length) activeIndex = combined.length - 1;

    let html = "";
    let idx = 0;

    if (localHits.length) {
      html += '<div class="search-suggest__group"><div class="search-suggest__heading">直达快捷方式与文件夹</div>';
      for (const item of localHits) {
        const isActive = idx === activeIndex ? " is-active" : "";
        const badge = item.kind === "folder"
          ? `文件夹 · ${item.childCount || 0} 项`
          : (item.folderName ? `${item.folderName} · ${extractHost(item.url)}` : extractHost(item.url));
        const glyph = item.kind === "folder" ? "📁" : (item.icon || item.name.slice(0, 1));
        html += `<button type="button" class="search-suggest__item search-suggest__item--local${isActive}" data-suggest-index="${idx}">
          <span class="search-suggest__icon" style="background:${escapeHtml(item.color || "#38bdf8")};color:#fff;font-weight:700">${escapeHtml(glyph.slice(0, 3))}</span>
          <span class="search-suggest__text">
            <span class="search-suggest__name">${escapeHtml(item.name)}</span>
            <span class="search-suggest__sub">${escapeHtml(badge)}</span>
          </span>
          <span class="search-suggest__tag">${item.kind === "folder" ? "展开" : "新标签"}</span>
        </button>`;
        idx++;
      }
      html += "</div>";
    }

    if (wallpaperHits.length) {
      const typeMap = { scene: "Scene", web: "Web", video: "视频", image: "静态" };
      html += '<div class="search-suggest__group"><div class="search-suggest__heading">快速切换壁纸</div>';
      for (const wp of wallpaperHits) {
        const isActive = idx === activeIndex ? " is-active" : "";
        const thumb = wp.previewURL
          ? `<img src="${escapeHtml(wp.previewURL)}" alt="">`
          : "🖼";
        html += `<button type="button" class="search-suggest__item search-suggest__item--local${isActive}" data-suggest-index="${idx}">
          <span class="search-suggest__icon">${thumb}</span>
          <span class="search-suggest__text">
            <span class="search-suggest__name">${escapeHtml(wp.name)}</span>
            <span class="search-suggest__sub">${escapeHtml(typeMap[wp.type] || wp.type)} 壁纸</span>
          </span>
          <span class="search-suggest__tag">应用</span>
        </button>`;
        idx++;
      }
      html += "</div>";
    }

    if (onlineHits.length) {
      const engName = getEngines()[getCurrentEngineKey()]?.name || "搜索";
      html += `<div class="search-suggest__group"><div class="search-suggest__heading">${escapeHtml(engName)} 搜索建议</div>`;
      for (const text of onlineHits) {
        const isActive = idx === activeIndex ? " is-active" : "";
        html += `<button type="button" class="search-suggest__item search-suggest__item--online${isActive}" data-suggest-index="${idx}">
          <span class="search-suggest__icon" aria-hidden="true">⌕</span>
          <span class="search-suggest__text"><span class="search-suggest__name">${escapeHtml(text)}</span></span>
        </button>`;
        idx++;
      }
      html += "</div>";
    }

    suggestEl.innerHTML = html;
    suggestEl.hidden = false;
  }

  function updateActiveClass() {
    if (!suggestEl) return;
    const nodes = suggestEl.querySelectorAll("[data-suggest-index]");
    nodes.forEach((el) => {
      const i = Number(el.dataset.suggestIndex);
      el.classList.toggle("is-active", i === activeIndex);
      if (i === activeIndex) {
        el.scrollIntoView?.({ block: "nearest" });
      }
    });
  }

  function executeSearch(queryText) {
    const q = String(queryText || "").trim();
    if (!q) return;
    const direct = looksLikeDirectUrl(q);
    if (direct) {
      window.location.href = direct;
      return;
    }
    const engines = getEngines();
    const eng = engines[getCurrentEngineKey()] || FALLBACK_ENGINES.bing;
    const target = `${eng.url}${encodeURIComponent(q)}`;
    if (isSafeUrl(target)) {
      window.location.href = target;
    }
  }

  function activateSuggestion(entry) {
    if (!entry) return;
    hideSuggest();
    if (entry.type === "local") {
      const item = entry.item;
      if (item.kind === "folder") {
        collapse(true);
        const tileEl = document.querySelector(`.prism-tile[data-item-id="${CSS.escape(String(item.id))}"]`);
        window.PrismFolders?.openFolder?.(item.id, tileEl || capsuleEl);
      } else if (isSafeUrl(item.url)) {
        window.open(item.url, "_blank", "noopener,noreferrer");
        collapse(true);
      }
      return;
    }
    if (entry.type === "wallpaper") {
      const wp = entry.wp;
      if (wp?.id) {
        if (inputEl) inputEl.value = "";
        lastQuery = "";
        localHits = [];
        wallpaperHits = [];
        onlineHits = [];
        collapse(true);
        window.PrismWallpaper?.applyWallpaper?.(wp.id);
        window.PrismDesktop?.showToast?.(`正在切换壁纸「${wp.name}」`, 1800);
      }
      return;
    }
    if (entry.type === "online") {
      if (inputEl) inputEl.value = entry.text;
      executeSearch(entry.text);
    }
  }

  async function fetchOnlineSuggest(query, signal) {
    const engKey = getCurrentEngineKey();
    const encoded = encodeURIComponent(query);
    const urls = engKey === "baidu"
      ? [
          `https://suggestion.baidu.com/su?wd=${encoded}&action=opensearch`,
          `https://api.bing.com/osjson.aspx?query=${encoded}`
        ]
      : [
          `https://api.bing.com/osjson.aspx?query=${encoded}`,
          `https://suggestion.baidu.com/su?wd=${encoded}&action=opensearch`
        ];

    for (const endpoint of urls) {
      try {
        const res = await fetch(endpoint, { signal, credentials: "omit", cache: "no-store" });
        if (!res.ok) continue;
        const buf = await res.arrayBuffer();
        let text = "";
        try {
          text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
        } catch {
          text = new TextDecoder("gb18030").decode(buf);
        }
        const data = JSON.parse(text);
        if (Array.isArray(data) && Array.isArray(data[1])) {
          return data[1]
            .map((s) => String(s || "").trim())
            .filter((s) => s && s.toLowerCase() !== query.toLowerCase())
            .slice(0, 6);
        }
      } catch (err) {
        if (err?.name === "AbortError") throw err;
      }
    }
    return [];
  }

  function scheduleOnlineSuggest(query) {
    clearTimeout(onlineDebounce);
    if (onlineAbort) {
      onlineAbort.abort();
      onlineAbort = null;
    }
    const allowOnline = getStore()?.settings?.onlineSuggest !== false;
    if (!allowOnline || !query || query.length < 1) {
      onlineHits = [];
      renderSuggest();
      return;
    }
    onlineDebounce = setTimeout(async () => {
      if (query !== lastQuery || !focused) return;
      const ctrl = new AbortController();
      onlineAbort = ctrl;
      try {
        const list = await fetchOnlineSuggest(query, ctrl.signal);
        if (ctrl.signal.aborted || query !== lastQuery || !focused) return;
        onlineHits = list;
        renderSuggest();
      } catch {
        // Silent graceful fallback when offline or aborted
      }
    }, 180);
  }

  function onInput() {
    const q = (inputEl?.value || "").trim();
    lastQuery = q;
    activeIndex = -1;
    if (!q) {
      localHits = [];
      wallpaperHits = [];
      onlineHits = [];
      clearTimeout(onlineDebounce);
      if (onlineAbort) { onlineAbort.abort(); onlineAbort = null; }
      hideSuggest();
      return;
    }
    focused = true;
    setExpanded(true);
    const items = getStore()?.items || [];
    localHits = matchLocalItems(q, items);
    wallpaperHits = matchLocalWallpapers(q);
    renderSuggest();
    scheduleOnlineSuggest(q);
  }

  function init() {
    if (initialized || typeof document === "undefined") return;
    initialized = true;

    hostEl = document.getElementById("searchCapsuleHost");
    capsuleEl = document.getElementById("searchCapsule");
    formEl = document.getElementById("searchForm");
    engineBtn = document.getElementById("engineButton");
    inputEl = document.getElementById("searchInput");
    suggestEl = document.getElementById("searchSuggest");

    updateEngineUI();

    if (capsuleEl) {
      capsuleEl.addEventListener("mouseenter", () => {
        hovered = true;
        clearTimeout(blurTimer);
        setExpanded(true);
      });
      capsuleEl.addEventListener("mouseleave", () => {
        hovered = false;
        if (!focused && (!inputEl || !inputEl.value.trim())) {
          setExpanded(false);
        }
      });
      capsuleEl.addEventListener("click", (e) => {
        if (e.target.closest("#engineButton") || e.target.closest("#searchSuggest")) return;
        setExpanded(true);
        if (inputEl && document.activeElement !== inputEl && !e.target.closest('button[type="submit"]')) {
          inputEl.focus();
        }
      });
    }

    if (engineBtn) {
      engineBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        cycleEngine();
      });
    }

    if (inputEl) {
      inputEl.addEventListener("focus", () => {
        focused = true;
        clearTimeout(blurTimer);
        setExpanded(true);
        if (inputEl.value.trim()) onInput();
      });

      inputEl.addEventListener("blur", () => {
        blurTimer = setTimeout(() => {
          focused = false;
          hideSuggest();
          if (!hovered && !inputEl.value.trim()) {
            setExpanded(false);
          }
        }, 180);
      });

      inputEl.addEventListener("input", onInput);

      inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          cycleEngine();
          return;
        }
        const combined = getFlatSuggestions();
        if (e.key === "ArrowDown" && combined.length) {
          e.preventDefault();
          activeIndex = (activeIndex + 1) % combined.length;
          updateActiveClass();
          return;
        }
        if (e.key === "ArrowUp" && combined.length) {
          e.preventDefault();
          activeIndex = activeIndex <= 0 ? combined.length - 1 : activeIndex - 1;
          updateActiveClass();
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          if (suggestEl && !suggestEl.hidden) {
            hideSuggest();
          } else {
            inputEl.value = "";
            lastQuery = "";
            localHits = [];
            onlineHits = [];
            collapse(true);
          }
          return;
        }
        if (e.key === "Enter" && activeIndex >= 0 && combined[activeIndex]) {
          e.preventDefault();
          activateSuggestion(combined[activeIndex]);
        }
      });
    }

    if (formEl) {
      formEl.addEventListener("submit", (e) => {
        e.preventDefault();
        const combined = getFlatSuggestions();
        if (activeIndex >= 0 && combined[activeIndex]) {
          activateSuggestion(combined[activeIndex]);
          return;
        }
        const q = (inputEl?.value || "").trim();
        if (!q) {
          inputEl?.focus();
          return;
        }
        executeSearch(q);
      });
    }

    if (suggestEl) {
      suggestEl.addEventListener("mousedown", (e) => {
        // Prevent blur from collapsing dropdown before click fires
        e.preventDefault();
      });
      suggestEl.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-suggest-index]");
        if (!btn) return;
        const idx = Number(btn.dataset.suggestIndex);
        const combined = getFlatSuggestions();
        if (combined[idx]) activateSuggestion(combined[idx]);
      });
    }

    getStore()?.on?.("settings-changed", updateEngineUI);
  }

  const PrismSearch = {
    init,
    focus,
    expand,
    collapse,
    cycleEngine,
    updateEngineUI,
    executeSearch,
    matchLocalItems,
    isSafeUrl
  };

  if (typeof window !== "undefined") {
    window.PrismSearch = PrismSearch;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = PrismSearch;
  }
})();
