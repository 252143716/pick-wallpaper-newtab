"use strict";

(() => {
  const WIDGET_META = {
    "clock-weather": { label: "时钟与实时天气", minW: 240, minH: 120 },
    shortcuts: { label: "常用快捷方式", minW: 240, minH: 140 },
    music: { label: "音乐播放器", minW: 240, minH: 96 },
    folders: { label: "文件夹与工具", minW: 240, minH: 140 },
    "quick-widgets": { label: "待办 / 便签 / 性能", minW: 240, minH: 150 },
    dock: { label: "底部控制栏", minW: 220, minH: 58 }
  };

  const COLOR_SWATCHES = [
    "#7dd3fc", "#6ee7b7", "#c4b5fd", "#f9a8d4",
    "#fb7299", "#38bdf8", "#fbbf24", "#f97316",
    "#ef4444", "#22c55e", "#6366f1", "#1e293b"
  ];

  const GLASS_THEMES = [
    { id: "ultra-clear", name: "极透玻璃", desc: "轻雾通透玻璃" },
    { id: "liquid", name: "液态玻璃", desc: "高光折射流光" },
    { id: "minimal", name: "极简透明", desc: "无边框纯图标" }
  ];

  const TEXT_COLOR_SWATCHES = ["#ffffff", "#0f172a", "#e0f2fe", "#fef08a", "#fbcfe8", "#334155"];
  const UI_BG_SWATCHES = ["#ffffff", "#0f172a", "#bae6fd", "#a7f3d0", "#ddd6fe", "#fbcfe8"];
  const UI_ACCENT_SWATCHES = ["#7dd3fc", "#0284c7", "#6ee7b7", "#c4b5fd", "#fb7185", "#fbbf24"];

  const CLOSE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>';

  const iconUrlCache = new Map();
  let editMode = false;
  let initialized = false;
  let settingsDrawerBuilt = false;
  let itemDialogBuilt = false;
  let classicBound = false;
  let toastTimer = null;
  let activeDrag = null;
  let dialogContext = null;
  let pendingIconBlob = null;
  let pendingClearCustomIcon = false;

  function getStore() {
    return window.PrismStore || null;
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

  function isSafeUrl(raw) {
    if (window.PrismSearch?.isSafeUrl) return window.PrismSearch.isSafeUrl(raw);
    if (typeof raw !== "string") return false;
    try {
      const u = new URL(raw.trim());
      return u.protocol === "http:" || u.protocol === "https:";
    } catch {
      return false;
    }
  }

  function isSafeImageSrc(raw) {
    if (typeof raw !== "string") return false;
    const s = raw.trim();
    if (!s) return false;
    if (/^data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml);base64,/i.test(s)) return true;
    if (/^blob:/i.test(s)) return true;
    return isSafeUrl(s);
  }

  function updateSettings(patch) {
    const store = getStore();
    if (!store) return;
    if (typeof store.updateSettings === "function") {
      store.updateSettings(patch);
    } else if (store.settings) {
      Object.assign(store.settings, patch);
      store.saveSettings?.();
      store.applyThemeVars?.();
      store.emit?.("settings-changed", store.settings);
    }
  }

  function persistItems() {
    const store = getStore();
    if (!store) return;
    if (typeof store.saveItems === "function") store.saveItems();
    else store.save?.();
  }

  function persistDesktop() {
    const store = getStore();
    if (!store) return;
    if (typeof store.saveDesktop === "function") store.saveDesktop();
    else store.save?.();
  }

  // ==================== TOAST ====================
  function showToast(msg, duration = 2200) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = String(msg || "");
    el.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.remove("is-visible");
    }, Math.max(800, Number(duration) || 2200));
  }

  // ==================== CUSTOM ICON RESOLUTION & COMPRESSION ====================
  async function resolveCustomIconUrl(iconId) {
    if (!iconId) return "";
    if (iconUrlCache.has(iconId)) return iconUrlCache.get(iconId);
    const store = getStore();
    if (typeof store?.getIconURL !== "function") return "";
    try {
      const url = await store.getIconURL(iconId);
      if (url) iconUrlCache.set(iconId, url);
      return url || "";
    } catch {
      return "";
    }
  }

  function compressImageToWebP(file, size = 128) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("读取图片失败"));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("无效的图片文件"));
        img.onload = () => {
          const canvas = document.createElement("canvas");
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext("2d");
          if (!ctx) return reject(new Error("无法创建画布"));
          const scale = Math.max(size / Math.max(1, img.width), size / Math.max(1, img.height));
          const dw = img.width * scale;
          const dh = img.height * scale;
          const dx = (size - dw) / 2;
          const dy = (size - dh) / 2;
          ctx.clearRect(0, 0, size, size);
          ctx.drawImage(img, dx, dy, dw, dh);
          canvas.toBlob(
            (blob) => {
              if (blob) return resolve(blob);
              canvas.toBlob(
                (pngBlob) => (pngBlob ? resolve(pngBlob) : reject(new Error("图片压缩失败"))),
                "image/png"
              );
            },
            "image/webp",
            0.88
          );
        };
        img.src = String(reader.result || "");
      };
      reader.readAsDataURL(file);
    });
  }

  // ==================== SHARED TILE RENDERER ====================
  function populateLinkIcon(iconEl, item) {
    iconEl.innerHTML = "";
    const glyphText = String(item.icon || item.name || "?").trim().slice(0, 5);
    iconEl.style.background = item.color || "#38bdf8";
    iconEl.textContent = glyphText;
    iconEl.classList.toggle("is-compact", glyphText.length >= 3);
    iconEl.dataset.glyphLen = String(glyphText.length);
    if (glyphText.length >= 5) {
      iconEl.style.fontSize = "11px";
      iconEl.style.letterSpacing = "-0.04em";
    } else if (glyphText.length === 4) {
      iconEl.style.fontSize = "13px";
      iconEl.style.letterSpacing = "-0.03em";
    } else if (glyphText.length === 3) {
      iconEl.style.fontSize = "14px";
      iconEl.style.letterSpacing = "-0.02em";
    } else if (glyphText.length === 2) {
      iconEl.style.fontSize = "16px";
      iconEl.style.letterSpacing = "-0.01em";
    } else {
      iconEl.style.fontSize = "";
      iconEl.style.letterSpacing = "";
    }

    const mountImg = (src) => {
      if (!isSafeImageSrc(src)) return;
      const img = document.createElement("img");
      img.alt = "";
      img.decoding = "async";
      img.loading = "lazy";
      img.style.position = "absolute";
      img.style.inset = "0";
      img.style.opacity = "0";
      img.style.transition = "opacity 160ms ease";
      img.addEventListener("load", () => {
        img.style.opacity = "1";
      });
      img.addEventListener("error", () => {
        img.remove();
      });
      img.src = src;
      iconEl.appendChild(img);
    };

    if (item.customIconId) {
      resolveCustomIconUrl(item.customIconId).then((url) => {
        if (url && iconEl.isConnected) mountImg(url);
      });
      return;
    }
    if (item.customIconUrl && isSafeImageSrc(item.customIconUrl)) {
      mountImg(item.customIconUrl);
      return;
    }
    if (!item.icon && isSafeUrl(item.url)) {
      try {
        mountImg(`${new URL(item.url).origin}/favicon.ico`);
      } catch {
        // keep crisp glyph
      }
    }
  }

  function populateFolderIcon(iconEl, folder) {
    iconEl.innerHTML = "";
    iconEl.style.background = "transparent";
    const grid = document.createElement("div");
    grid.className = "folder-mini-grid";
    const children = Array.isArray(folder.children) ? folder.children.slice(0, 4) : [];
    for (let i = 0; i < 4; i++) {
      const cell = document.createElement("span");
      cell.className = "folder-mini-cell";
      const child = children[i];
      if (child) {
        cell.style.background = child.color || "rgba(125,211,252,0.45)";
        cell.textContent = String(child.icon || child.name || "·").slice(0, 2);
        if (child.customIconId) {
          resolveCustomIconUrl(child.customIconId).then((url) => {
            if (url && cell.isConnected) {
              cell.textContent = "";
              const img = document.createElement("img");
              img.src = url;
              img.alt = "";
              cell.appendChild(img);
            }
          });
        } else if (child.customIconUrl && isSafeImageSrc(child.customIconUrl)) {
          cell.textContent = "";
          const img = document.createElement("img");
          img.src = child.customIconUrl;
          img.alt = "";
          img.onerror = () => {
            img.remove();
            cell.textContent = String(child.icon || child.name || "·").slice(0, 2);
          };
          cell.appendChild(img);
        }
      } else {
        cell.style.opacity = "0.28";
      }
      grid.appendChild(cell);
    }
    iconEl.appendChild(grid);
  }

  function createTileSlot(item, opts = {}) {
    const kind = item.kind || (Array.isArray(item.children) ? "folder" : "link");
    const slot = document.createElement("div");
    slot.className = "prism-tile-slot";
    if (opts.variant) slot.classList.add(`prism-tile-slot--${opts.variant}`);
    slot.dataset.itemId = String(item.id || "");
    slot.dataset.itemKind = kind;
    const folderId = opts.folderId || opts.parentFolderId || null;
    if (folderId) slot.dataset.folderId = String(folderId);
    slot.draggable = opts.draggable !== false;

    const tile = document.createElement("div");
    tile.className = "prism-tile";
    if (kind === "folder") tile.classList.add("prism-tile--folder");
    tile.setAttribute("data-prism-3d", "1");
    tile.dataset.itemId = String(item.id || "");
    tile.dataset.itemKind = kind;
    tile.tabIndex = 0;
    tile.setAttribute("role", "button");
    tile.setAttribute("aria-label", item.name || (kind === "folder" ? "文件夹" : "快捷方式"));
    tile.title = item.name || "";

    const glass = document.createElement("div");
    glass.className = "prism-tile__glass";
    const sheen = document.createElement("div");
    sheen.className = "prism-tile__sheen";

    const content = document.createElement("div");
    content.className = "prism-tile__content";

    const iconEl = document.createElement("div");
    iconEl.className = "prism-tile__icon";
    if (kind === "folder") populateFolderIcon(iconEl, item);
    else populateLinkIcon(iconEl, item);

    const labelEl = document.createElement("span");
    labelEl.className = "prism-tile__label";
    labelEl.textContent = item.name || (kind === "folder" ? "文件夹" : "未命名");

    content.append(iconEl, labelEl);

    const ribbon = document.createElement("div");
    ribbon.className = "prism-tile__ribbon";

    tile.append(glass, sheen, content, ribbon);
    slot.appendChild(tile);

    const activate = (e) => {
      if (editMode) return;
      if (typeof opts.onClick === "function") {
        opts.onClick(item, tile, e);
        return;
      }
      if (kind === "folder") {
        window.PrismFolders?.openFolder?.(item.id, tile);
      } else if (isSafeUrl(item.url)) {
        window.open(item.url, "_blank", "noopener,noreferrer");
      } else {
        showToast("链接地址无效或协议不受支持", 2000);
      }
    };

    tile.addEventListener("click", (e) => {
      e.stopPropagation();
      activate(e);
    });
    tile.addEventListener("auxclick", (e) => {
      if (e.button === 1 && kind === "link" && isSafeUrl(item.url)) {
        e.preventDefault();
        window.open(item.url, "_blank", "noopener,noreferrer");
      }
    });
    tile.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        activate(e);
      }
    });
    tile.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openContextMenu(e.clientX, e.clientY, {
        type: "tile",
        item,
        kind,
        folderId,
        tileEl: tile
      });
    });

    tile.addEventListener("pointerenter", () => {
      const rect = slot.getBoundingClientRect();
      const vw = window.innerWidth || 1440;
      const widgetEl = slot.closest(".glass-widget");
      const wRect = widgetEl?.getBoundingClientRect();
      const nearRightViewport = rect.right + 130 > vw;
      const inRightHalfAndNearEdge = rect.left > vw * 0.52 && wRect && (rect.right + 115 > wRect.right + 16);
      tile.classList.toggle("is-expand-left", Boolean(nearRightViewport || inRightHalfAndNearEdge));
    });

    return slot;
  }

  // ==================== PAGE 1 GRIDS & TOOLS ====================
  const dragHandlers = {
    onMerge(sourceId, targetId, meta) {
      const info = typeof sourceId === "object" && sourceId ? sourceId : (meta || {});
      if (info.targetKind === "folder") {
        showToast("已将图标移入文件夹", 1600);
      } else if (info.targetKind === "link" || info.folder) {
        showToast(`已合并创建文件夹${info.folder?.name ? `「${info.folder.name}」` : ""}`, 1800);
      }
      return false;
    },
    onReorder() {
      return false;
    }
  };

  function unregisterContainerTiles(container) {
    if (!container || typeof window.PrismPhysics?.unregister !== "function") return;
    container.querySelectorAll('.prism-tile[data-prism-3d="1"]').forEach((t) => {
      window.PrismPhysics.unregister(t);
    });
  }

  function renderDesktopGrids() {
    const store = getStore();
    const items = Array.isArray(store?.items) ? store.items : [];
    const shortcutsGrid = document.getElementById("desktopShortcutsGrid");
    const foldersGrid = document.getElementById("desktopFoldersGrid");
    const toolsRow = document.getElementById("desktopToolsRow");

    const links = items.filter((it) => (it.kind || (Array.isArray(it.children) ? "folder" : "link")) === "link");
    const folders = items.filter((it) => (it.kind || (Array.isArray(it.children) ? "folder" : "link")) === "folder");

    if (shortcutsGrid) {
      unregisterContainerTiles(shortcutsGrid);
      shortcutsGrid.innerHTML = "";
      links.forEach((item) => {
        shortcutsGrid.appendChild(createTileSlot(item, { variant: "desktop" }));
      });
      if (!links.length) {
        const empty = document.createElement("button");
        empty.type = "button";
        empty.className = "prism-btn prism-btn--sm";
        empty.style.gridColumn = "1 / -1";
        empty.textContent = "+ 添加快捷方式";
        empty.addEventListener("click", () => openItemDialog({ mode: "add", kind: "link" }));
        shortcutsGrid.appendChild(empty);
      }
      window.PrismPhysics?.registerContainer?.(shortcutsGrid);
      window.PrismFolders?.attachDragToFolder?.(shortcutsGrid, dragHandlers);
    }

    if (foldersGrid) {
      unregisterContainerTiles(foldersGrid);
      foldersGrid.innerHTML = "";
      folders.forEach((folder) => {
        foldersGrid.appendChild(createTileSlot(folder, { variant: "desktop" }));
      });
      if (!folders.length) {
        const empty = document.createElement("button");
        empty.type = "button";
        empty.className = "prism-btn prism-btn--sm";
        empty.style.gridColumn = "1 / -1";
        empty.textContent = "+ 新建文件夹";
        empty.addEventListener("click", () => openItemDialog({ mode: "add", kind: "folder" }));
        foldersGrid.appendChild(empty);
      }
      window.PrismPhysics?.registerContainer?.(foldersGrid);
      window.PrismFolders?.attachDragToFolder?.(foldersGrid, dragHandlers);
    }

    if (toolsRow) renderQuickTools(toolsRow);
    if (document.documentElement.dataset.layoutMode === "classic") renderClassicView();
  }

  function renderQuickTools(toolsRow) {
    const tools = [
      { id: "random-wp", icon: "✦", label: "随机换壁纸", onClick: () => window.PrismWallpaper?.rotateWallpaper?.(true) },
      { id: "quick-hub", icon: "⊞", label: "快捷中心", onClick: () => window.PrismPager?.goTo?.(1) },
      { id: "music-hub", icon: "♪", label: "搜歌/歌单", onClick: () => window.PrismWidgets?.openMusicModal?.("search") },
      { id: "add-item", icon: "＋", label: "添加快捷", onClick: () => openItemDialog({ mode: "add", kind: "link" }) }
    ];
    toolsRow.innerHTML = "";
    tools.forEach((tool) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tool-chip";
      btn.dataset.toolId = tool.id;
      btn.innerHTML = `<span aria-hidden="true">${tool.icon}</span><span>${escapeHtml(tool.label)}</span>`;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        tool.onClick();
      });
      toolsRow.appendChild(btn);
    });
  }

  // ==================== WIDGET GEOMETRY / DRAG / RESIZE / LOCK / OPACITY ====================
  function getDefaultWidgetConfig(id) {
    const cfg = window.PrismConfig?.DEFAULT_WIDGETS?.[id];
    if (cfg) return { ...cfg };
    return { opacity: 1, locked: false, hidden: false, customized: false };
  }

  function ensureWidgetState(id) {
    const store = getStore();
    if (!store) return getDefaultWidgetConfig(id);
    if (!store.desktop) store.desktop = {};
    if (!store.desktop.widgets || typeof store.desktop.widgets !== "object") {
      store.desktop.widgets = {};
    }
    if (!store.desktop.widgets[id]) {
      store.desktop.widgets[id] = getDefaultWidgetConfig(id);
    }
    return store.desktop.widgets[id];
  }

  function applyWidgetLayouts() {
    const widgets = document.querySelectorAll(".glass-widget[data-widget-id]");
    if (!widgets.length) return;
    const canvas = document.getElementById("desktopCanvas");
    const vw = Math.max(320, canvas?.clientWidth || window.innerWidth);
    const vh = Math.max(320, canvas?.clientHeight || window.innerHeight);

    widgets.forEach((el) => {
      const id = el.dataset.widgetId;
      const st = ensureWidgetState(id);
      const meta = WIDGET_META[id] || { minW: 200, minH: 80 };
      const musicDisabled = id === "music" && getStore()?.settings?.musicEnabled === false;
      const shouldHide = Boolean(st.hidden) || musicDisabled;

      el.hidden = shouldHide;
      el.classList.toggle("is-hidden-widget", shouldHide);
      el.classList.toggle("is-locked", Boolean(st.locked));
      el.classList.toggle("is-editing", editMode);

      const opacity = Number.isFinite(Number(st.opacity)) ? Math.max(0.25, Math.min(1, Number(st.opacity))) : 1;
      el.style.setProperty("--widget-opacity", String(opacity));
      el.style.opacity = String(opacity);

      if (st.customized) {
        const w = Math.max(meta.minW, Math.min(vw - 24, Number(st.w) || el.offsetWidth || 304));
        const h = Number(st.h) ? Math.max(meta.minH, Math.min(vh - 96, Number(st.h))) : null;
        const rawX = st.xUnit === "%" ? (Number(st.x) / 100) * vw : Number(st.x || 24);
        const rawY = st.yUnit === "%" ? (Number(st.y) / 100) * vh : Number(st.y || 24);
        const clampedX = Math.max(12, Math.min(vw - w - 12, Math.round(rawX)));
        const clampedY = Math.max(16, Math.min(vh - (h || el.offsetHeight || 120) - 68, Math.round(rawY)));

        el.style.left = `${clampedX}px`;
        el.style.top = `${clampedY}px`;
        el.style.width = `${Math.round(w)}px`;
        if (h) el.style.height = `${Math.round(h)}px`;
        else el.style.height = "";
      } else {
        el.style.left = "";
        el.style.top = "";
        el.style.width = "";
        el.style.height = "";
      }

      syncWidgetEditChrome(el, id, st);
    });
    window.PrismPhysics?.invalidateRects?.();
  }

  function syncWidgetEditChrome(el, id, st) {
    let bar = el.querySelector(":scope > .widget-edit-bar");

    if (!editMode) {
      bar?.remove();
      return;
    }

    if (!bar) {
      bar = document.createElement("div");
      bar.className = "widget-edit-bar";
      bar.innerHTML = `
        <button type="button" data-we-act="lock" title="锁定/解锁位置"></button>
        <input type="range" class="widget-edit-opacity" min="0.35" max="1" step="0.05" style="width:54px;height:14px" title="组件透明度">
        <button type="button" data-we-act="reset" title="重置位置">↺</button>
        <button type="button" data-we-act="hide" title="隐藏组件">✕</button>
      `;
      bar.addEventListener("pointerdown", (e) => e.stopPropagation());
      bar.querySelector('[data-we-act="lock"]')?.addEventListener("click", (e) => {
        e.stopPropagation();
        st.locked = !st.locked;
        persistDesktop();
        applyWidgetLayouts();
      });
      bar.querySelector(".widget-edit-opacity")?.addEventListener("input", (e) => {
        e.stopPropagation();
        st.opacity = Number(e.target.value);
        el.style.opacity = String(st.opacity);
        el.style.setProperty("--widget-opacity", String(st.opacity));
      });
      bar.querySelector(".widget-edit-opacity")?.addEventListener("change", () => persistDesktop());
      bar.querySelector('[data-we-act="reset"]')?.addEventListener("click", (e) => {
        e.stopPropagation();
        resetWidgetPosition(id);
      });
      bar.querySelector('[data-we-act="hide"]')?.addEventListener("click", (e) => {
        e.stopPropagation();
        st.hidden = true;
        persistDesktop();
        applyWidgetLayouts();
        showToast(`已隐藏「${WIDGET_META[id]?.label || id}」，可在自定义抽屉中恢复`, 2200);
      });
      el.appendChild(bar);
    }

    const lockBtn = bar.querySelector('[data-we-act="lock"]');
    if (lockBtn) lockBtn.textContent = st.locked ? "🔒 已锁" : "🔓 拖动";
    const opRange = bar.querySelector(".widget-edit-opacity");
    if (opRange) opRange.value = String(st.opacity ?? 1);
  }

  function resetWidgetPosition(id) {
    const store = getStore();
    if (!store) return;
    if (!store.desktop) store.desktop = {};
    if (!store.desktop.widgets) store.desktop.widgets = {};
    store.desktop.widgets[id] = { ...getDefaultWidgetConfig(id), customized: false, hidden: false, locked: false, opacity: 1 };
    persistDesktop();
    applyWidgetLayouts();
  }

  function resetAllWidgets() {
    const store = getStore();
    if (!store) return;
    if (!store.desktop) store.desktop = {};
    store.desktop.widgets = {};
    Object.keys(WIDGET_META).forEach((id) => {
      store.desktop.widgets[id] = { ...getDefaultWidgetConfig(id), customized: false, hidden: false, locked: false, opacity: 1 };
    });
    persistDesktop();
    applyWidgetLayouts();
    const drawer = document.getElementById("settingsDrawer");
    if (drawer && !drawer.hidden) renderSettingsDrawerContent();
    showToast("已恢复全部组件默认位置与显示", 1800);
  }

  function startWidgetDrag(e, el, id) {
    if (e.button !== 0) return;
    const st = ensureWidgetState(id);
    if (st.locked) return;
    if (e.target.closest("input, textarea, button, a, select, .widget-resize-handle, .widget-edit-bar")) return;
    if (!editMode && !e.target.closest(".glass-widget__header, [data-widget-drag]")) return;

    const canvas = document.getElementById("desktopCanvas");
    const canvasRect = canvas?.getBoundingClientRect() || { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    const rect = el.getBoundingClientRect();

    activeDrag = {
      type: "move",
      id,
      el,
      st,
      canvasRect,
      startX: e.clientX,
      startY: e.clientY,
      origLeft: rect.left - canvasRect.left,
      origTop: rect.top - canvasRect.top,
      width: rect.width,
      height: rect.height,
      moved: false
    };
    document.body.classList.add("is-dragging-widget");
    window.addEventListener("pointermove", onWidgetPointerMove);
    window.addEventListener("pointerup", onWidgetPointerUp, { once: true });
    window.addEventListener("pointercancel", onWidgetPointerUp, { once: true });
  }

  function startWidgetResize(e, el, id) {
    if (e.button !== 0) return;
    const st = ensureWidgetState(id);
    if (st.locked) return;
    e.preventDefault();
    e.stopPropagation();

    const canvas = document.getElementById("desktopCanvas");
    const canvasRect = canvas?.getBoundingClientRect() || { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    const rect = el.getBoundingClientRect();
    const origLeft = rect.left - canvasRect.left;
    const origTop = rect.top - canvasRect.top;

    activeDrag = {
      type: "resize",
      id,
      el,
      st,
      canvasRect,
      startX: e.clientX,
      startY: e.clientY,
      origLeft,
      origTop,
      origW: rect.width,
      origH: rect.height,
      moved: true
    };
    el.style.left = `${Math.round(origLeft)}px`;
    el.style.top = `${Math.round(origTop)}px`;
    el.style.width = `${Math.round(rect.width)}px`;
    el.style.height = `${Math.round(rect.height)}px`;
    el.classList.add("is-dragging");

    document.body.classList.add("is-resizing-widget");
    window.addEventListener("pointermove", onWidgetPointerMove);
    window.addEventListener("pointerup", onWidgetPointerUp, { once: true });
    window.addEventListener("pointercancel", onWidgetPointerUp, { once: true });
  }

  function snap8(v) {
    return Math.round(v / 8) * 8;
  }

  function onWidgetPointerMove(e) {
    if (!activeDrag) return;
    const dx = e.clientX - activeDrag.startX;
    const dy = e.clientY - activeDrag.startY;
    if (!activeDrag.moved && Math.hypot(dx, dy) < 5) return;

    const vw = activeDrag.canvasRect.width || window.innerWidth;
    const vh = activeDrag.canvasRect.height || window.innerHeight;
    const { el, id } = activeDrag;

    if (activeDrag.type === "move") {
      activeDrag.moved = true;
      el.classList.add("is-dragging");
      const nextLeft = Math.max(12, Math.min(vw - activeDrag.width - 12, snap8(activeDrag.origLeft + dx)));
      const nextTop = Math.max(16, Math.min(vh - activeDrag.height - 68, snap8(activeDrag.origTop + dy)));
      el.style.left = `${nextLeft}px`;
      el.style.top = `${nextTop}px`;
      el.style.width = `${Math.round(activeDrag.width)}px`;
      activeDrag.finalLeft = nextLeft;
      activeDrag.finalTop = nextTop;
      activeDrag.finalW = activeDrag.width;
      activeDrag.finalH = activeDrag.height;
    } else if (activeDrag.type === "resize") {
      const meta = WIDGET_META[id] || { minW: 200, minH: 90 };
      const maxW = Math.max(meta.minW, vw - activeDrag.origLeft - 12);
      const maxH = Math.max(meta.minH, vh - activeDrag.origTop - 68);
      const nextW = Math.max(meta.minW, Math.min(maxW, snap8(activeDrag.origW + dx)));
      const nextH = Math.max(meta.minH, Math.min(maxH, snap8(activeDrag.origH + dy)));
      el.style.width = `${nextW}px`;
      el.style.height = `${nextH}px`;
      activeDrag.finalLeft = activeDrag.origLeft;
      activeDrag.finalTop = activeDrag.origTop;
      activeDrag.finalW = nextW;
      activeDrag.finalH = nextH;
    }
  }

  function onWidgetPointerUp() {
    window.removeEventListener("pointermove", onWidgetPointerMove);
    document.body.classList.remove("is-dragging-widget", "is-resizing-widget");
    if (activeDrag) {
      activeDrag.el.classList.remove("is-dragging");
      if (activeDrag.moved) {
        const vw = Math.max(320, activeDrag.canvasRect.width || window.innerWidth);
        const vh = Math.max(320, activeDrag.canvasRect.height || window.innerHeight);
        const st = activeDrag.st;
        st.customized = true;
        st.xUnit = "%";
        st.yUnit = "%";
        st.x = Number((((activeDrag.finalLeft ?? activeDrag.origLeft) / vw) * 100).toFixed(2));
        st.y = Number((((activeDrag.finalTop ?? activeDrag.origTop) / vh) * 100).toFixed(2));
        st.w = Math.round(activeDrag.finalW ?? activeDrag.origW ?? activeDrag.width);
        if (activeDrag.type === "resize") {
          st.h = Math.round(activeDrag.finalH ?? activeDrag.origH);
        }
        persistDesktop();
        window.PrismPhysics?.invalidateRects?.();
      }
    }
    activeDrag = null;
  }

  function toggleEditMode(force) {
    editMode = typeof force === "boolean" ? force : !editMode;
    document.body.classList.toggle("is-editing-layout", editMode);
    applyWidgetLayouts();
    window.PrismWidgets?.syncDockState?.();
    if (editMode) showToast("已进入布局编辑模式：可自由拖拽、缩放与锁定组件（按 Esc 退出）", 2600);
  }

  function isEditMode() {
    return editMode;
  }

  // ==================== RIGHT-CLICK CONTEXT MENU ====================
  function openContextMenu(x, y, ctx) {
    const menu = document.getElementById("contextMenu");
    if (!menu) return;
    menu.innerHTML = "";
    const actions = buildContextActions(ctx);
    if (!actions.length) {
      closeContextMenu();
      return;
    }

    actions.forEach((act) => {
      if (act.divider) {
        const hr = document.createElement("hr");
        hr.className = "prism-context-menu__sep";
        menu.appendChild(hr);
        return;
      }
      if (act.heading) {
        const hd = document.createElement("div");
        hd.className = "prism-context-menu__label";
        hd.textContent = act.heading;
        menu.appendChild(hd);
        return;
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `prism-context-menu__item${act.danger ? " is-danger" : ""}`;
      btn.innerHTML = `<span>${act.icon ? `${act.icon} ` : ""}${escapeHtml(act.label)}</span>${act.check ? '<span style="color:var(--prism-cyan)">✓</span>' : ""}`;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        closeContextMenu();
        act.onClick?.();
      });
      menu.appendChild(btn);
    });

    menu.hidden = false;
    menu.style.left = "0px";
    menu.style.top = "0px";
    const mw = menu.offsetWidth || 220;
    const mh = menu.offsetHeight || 260;
    const left = Math.max(8, Math.min(window.innerWidth - mw - 8, x));
    const top = Math.max(8, Math.min(window.innerHeight - mh - 8, y));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  function closeContextMenu() {
    const menu = document.getElementById("contextMenu");
    if (menu) menu.hidden = true;
  }

  function buildContextActions(ctx) {
    const store = getStore();
    const settings = store?.settings || {};

    if (ctx.type === "tile") {
      const { item, kind, folderId } = ctx;
      const list = [
        {
          icon: "✎",
          label: kind === "folder" ? "重命名文件夹" : "编辑名称与网址",
          onClick: () => openItemDialog({ mode: "edit", item, folderId })
        }
      ];
      if (kind === "link") {
        list.push({
          icon: "🖼",
          label: "自定义图标图片",
          onClick: () => openItemDialog({ mode: "edit", item, folderId, focusIcon: true })
        });
      }
      if (folderId) {
        list.push({
          icon: "↗",
          label: "移出文件夹到桌面",
          onClick: () => moveItemOutOfFolder(folderId, item.id)
        });
      } else if (kind === "link") {
        const folders = (store?.items || []).filter((i) => (i.kind || (Array.isArray(i.children) ? "folder" : "link")) === "folder");
        if (folders.length) {
          list.push({ divider: true }, { heading: "移入文件夹" });
          folders.forEach((f) => {
            list.push({
              icon: "📁",
              label: `移入「${f.name}」`,
              onClick: () => moveRootLinkToFolder(item.id, f.id)
            });
          });
        }
      }
      list.push(
        { divider: true },
        {
          icon: "🗑",
          label: "删除",
          danger: true,
          onClick: () => deleteItem(item.id, folderId)
        }
      );
      return list;
    }

    if (ctx.type === "widget") {
      const id = ctx.widgetId;
      const st = ensureWidgetState(id);
      return [
        { heading: WIDGET_META[id]?.label || "桌面组件" },
        {
          icon: st.locked ? "🔓" : "🔒",
          label: st.locked ? "解锁组件位置" : "锁定组件位置",
          onClick: () => {
            st.locked = !st.locked;
            persistDesktop();
            applyWidgetLayouts();
          }
        },
        {
          icon: "◐",
          label: `切换透明度（${Math.round((st.opacity ?? 1) * 100)}%）`,
          onClick: () => {
            const steps = [1, 0.85, 0.7, 0.55];
            const cur = Number(st.opacity ?? 1);
            const next = steps.find((v) => v < cur - 0.04) ?? 1;
            st.opacity = next;
            persistDesktop();
            applyWidgetLayouts();
          }
        },
        {
          icon: "↺",
          label: "重置组件位置",
          onClick: () => resetWidgetPosition(id)
        },
        { divider: true },
        {
          icon: "🙈",
          label: "隐藏此组件",
          danger: true,
          onClick: () => {
            st.hidden = true;
            persistDesktop();
            applyWidgetLayouts();
            showToast(`已隐藏「${WIDGET_META[id]?.label || id}」，可在自定义抽屉恢复`, 2200);
          }
        }
      ];
    }

    const curTheme = settings.glassTheme || "ultra-clear";
    const isLowPerf = settings.perfMode === "low";
    return [
      { icon: "✥", label: editMode ? "完成编辑布局" : "编辑桌面布局", onClick: () => toggleEditMode() },
      { icon: "＋", label: "添加快捷方式", onClick: () => openItemDialog({ mode: "add", kind: "link" }) },
      { icon: "📁", label: "新建文件夹", onClick: () => openItemDialog({ mode: "add", kind: "folder" }) },
      { divider: true },
      { heading: "玻璃视觉风格" },
      ...GLASS_THEMES.map((t) => ({
        icon: "◈",
        label: t.name,
        check: curTheme === t.id,
        onClick: () => {
          updateSettings({ glassTheme: t.id });
          showToast(`已切换为「${t.name}」风格`, 1600);
        }
      })),
      { divider: true },
      { icon: "🖼", label: "打开壁纸中心", onClick: () => window.PrismPager?.goTo?.(2) },
      { icon: "👁", label: "纯净赏壁纸模式", onClick: () => window.PrismWidgets?.toggleImmersive?.() },
      {
        icon: "⚡",
        label: "低性能省电模式",
        check: isLowPerf,
        onClick: () => {
          const next = isLowPerf ? "normal" : "low";
          updateSettings({ perfMode: next });
          window.PrismPhysics?.setEnabled?.(next !== "low");
          showToast(next === "low" ? "已开启低性能模式" : "已恢复标准流畅模式", 1800);
        }
      },
      { icon: "⧉", label: "多套布局方案与自定义…", onClick: () => openSettingsDrawer("profiles") },
      { divider: true },
      { icon: "↩", label: "一键恢复原版界面", onClick: () => setLayoutMode("classic") }
    ];
  }

  function moveRootLinkToFolder(linkId, folderId) {
    const items = getStore()?.items;
    if (!Array.isArray(items)) return;
    const linkIdx = items.findIndex((i) => i.id === linkId);
    const folder = items.find((i) => i.id === folderId);
    if (linkIdx < 0 || !folder) return;
    const [link] = items.splice(linkIdx, 1);
    folder.children = Array.isArray(folder.children) ? folder.children : [];
    folder.children.push({ ...link, kind: "link" });
    persistItems();
    renderDesktopGrids();
    showToast(`已移入「${folder.name}」`, 1600);
  }

  function moveItemOutOfFolder(folderId, childId) {
    if (typeof window.PrismFolders?.moveOutOfFolder === "function") {
      window.PrismFolders.moveOutOfFolder(folderId, childId);
      renderDesktopGrids();
      showToast("已移回桌面", 1600);
      return;
    }
    const items = getStore()?.items;
    if (!Array.isArray(items)) return;
    const folder = items.find((i) => i.id === folderId);
    if (!folder || !Array.isArray(folder.children)) return;
    const idx = folder.children.findIndex((c) => c.id === childId);
    if (idx < 0) return;
    const [child] = folder.children.splice(idx, 1);
    items.push({ ...child, kind: "link" });
    persistItems();
    renderDesktopGrids();
    showToast(`已将「${child.name}」移回桌面`, 1600);
  }

  function deleteItem(itemId, folderId) {
    const store = getStore();
    const items = store?.items;
    if (!Array.isArray(items)) return;
    let removed = null;
    if (folderId) {
      const folder = items.find((i) => i.id === folderId);
      if (folder && Array.isArray(folder.children)) {
        const idx = folder.children.findIndex((c) => c.id === itemId);
        if (idx >= 0) [removed] = folder.children.splice(idx, 1);
      }
    } else {
      const idx = items.findIndex((i) => i.id === itemId);
      if (idx >= 0) [removed] = items.splice(idx, 1);
    }
    if (!removed) return;
    if (removed.customIconId) {
      iconUrlCache.delete(removed.customIconId);
      store.deleteIconBlob?.(removed.customIconId);
    }
    persistItems();
    renderDesktopGrids();
    showToast(`已删除「${removed.name}」`, 1600);
  }

  // ==================== SETTINGS & CUSTOMIZATION DRAWER ====================
  function buildSettingsDrawer() {
    const drawer = document.getElementById("settingsDrawer");
    if (!drawer || settingsDrawerBuilt) return;
    settingsDrawerBuilt = true;

    drawer.innerHTML = `
      <div class="prism-drawer__backdrop" data-drawer-close="1"></div>
      <div class="prism-drawer__panel">
        <header class="prism-drawer__header">
          <div>
            <h3>Pick 桌面自定义</h3>
            <div style="font-size:11px;color:var(--text-muted);margin-top:2px">玻璃风格 · 字体与 UI 配色 · 组件布局 · 方案</div>
          </div>
          <button type="button" class="glass-icon-btn" data-drawer-close="1" aria-label="关闭设置">${CLOSE_SVG}</button>
        </header>
        <div class="prism-drawer__body" id="settingsDrawerBody"></div>
      </div>
    `;

    drawer.addEventListener("click", (e) => {
      e.stopPropagation();
      if (e.target.closest("[data-drawer-close]")) closeSettingsDrawer();
    });
  }

  function renderSettingsDrawerContent(scrollToSection = null) {
    const body = document.getElementById("settingsDrawerBody");
    if (!body) return;
    const store = getStore();
    const s = store?.settings || {};
    const curTheme = s.glassTheme || "ultra-clear";
    const blur = Number(s.glassBlur ?? 11);
    const alpha = Number(s.glassAlpha ?? 0.13);
    const followPct = Math.round(Number(s.mouseFollowStrength ?? 1) * 100);
    const textColorMode = s.textColorMode === "custom" ? "custom" : "auto";
    const customTextColor = s.customTextColor || "#ffffff";
    const uiColorMode = s.uiColorMode === "custom" ? "custom" : "auto";
    const customUiBgColor = s.customUiBgColor || "#ffffff";
    const customUiAccentColor = s.customUiAccentColor || "#7dd3fc";
    const wpTone = s.lastWallpaperTone === "light" ? "light" : "dark";
    const profiles = Array.isArray(store?.profiles) ? store.profiles : [];

    body.innerHTML = `
      <section class="drawer-section">
        <h4 class="drawer-section__title">玻璃视觉风格（仅影响 UI 卡片）</h4>
        <div class="theme-cards">
          ${GLASS_THEMES.map((t) => `
            <button type="button" class="theme-card${curTheme === t.id ? " is-active" : ""}" data-set-theme="${t.id}">
              <strong>${escapeHtml(t.name)}</strong>
              <span style="font-size:10px;color:var(--text-muted)">${escapeHtml(t.desc)}</span>
            </button>
          `).join("")}
        </div>
      </section>

      <section class="drawer-section">
        <h4 class="drawer-section__title">字体颜色（支持随壁纸自动适配）</h4>
        <div class="seg-group">
          <button type="button" class="seg-btn${textColorMode === "auto" ? " is-active" : ""}" data-text-mode="auto">随壁纸自动适配</button>
          <button type="button" class="seg-btn${textColorMode === "custom" ? " is-active" : ""}" data-text-mode="custom">手动自定义颜色</button>
        </div>
        ${textColorMode === "auto"
          ? `<div style="font-size:11px;color:var(--text-secondary)">当前壁纸亮度检测：<strong>${wpTone === "light" ? "偏浅背景 → 自动切换深墨字" : "偏深背景 → 自动切换亮白字"}</strong></div>`
          : `<div class="color-ctrl-row">
              <span>自定义字体色</span>
              <div class="color-swatch-bar">
                ${TEXT_COLOR_SWATCHES.map((c) => `<button type="button" class="color-swatch-dot${customTextColor.toLowerCase() === c ? " is-active" : ""}" data-text-swatch="${c}" style="background:${c}" aria-label="${c}"></button>`).join("")}
                <input type="color" id="inpCustomTextColor" class="color-native-picker" value="${escapeHtml(customTextColor)}" title="拾取任意字体颜色">
              </div>
            </div>`
        }
      </section>

      <section class="drawer-section">
        <h4 class="drawer-section__title">UI 界面配色（玻璃底色 & 强调色）</h4>
        <div class="seg-group">
          <button type="button" class="seg-btn${uiColorMode === "auto" ? " is-active" : ""}" data-ui-mode="auto">默认随壁纸适配</button>
          <button type="button" class="seg-btn${uiColorMode === "custom" ? " is-active" : ""}" data-ui-mode="custom">手动自定义配色</button>
        </div>
        ${uiColorMode === "custom" ? `
          <div class="color-ctrl-row">
            <span>玻璃底色</span>
            <div class="color-swatch-bar">
              ${UI_BG_SWATCHES.map((c) => `<button type="button" class="color-swatch-dot${customUiBgColor.toLowerCase() === c ? " is-active" : ""}" data-uibg-swatch="${c}" style="background:${c}" aria-label="${c}"></button>`).join("")}
              <input type="color" id="inpCustomUiBg" class="color-native-picker" value="${escapeHtml(customUiBgColor)}" title="拾取玻璃底色">
            </div>
          </div>
          <div class="color-ctrl-row">
            <span>UI 强调色</span>
            <div class="color-swatch-bar">
              ${UI_ACCENT_SWATCHES.map((c) => `<button type="button" class="color-swatch-dot${customUiAccentColor.toLowerCase() === c ? " is-active" : ""}" data-uiac-swatch="${c}" style="background:${c}" aria-label="${c}"></button>`).join("")}
              <input type="color" id="inpCustomUiAccent" class="color-native-picker" value="${escapeHtml(customUiAccentColor)}" title="拾取强调色">
            </div>
          </div>
        ` : `<div style="font-size:11px;color:var(--text-muted)">切换到「手动自定义配色」可自由修改玻璃卡片底色与按钮高亮色。</div>`}
      </section>

      <section class="drawer-section">
        <h4 class="drawer-section__title">玻璃质感与 3D 跟随参数</h4>
        <label class="slider-row">
          <div class="slider-row__head"><span>玻璃模糊度</span><output id="valGlassBlur">${blur}px</output></div>
          <input type="range" id="rngGlassBlur" min="0" max="20" step="1" value="${blur}">
        </label>
        <label class="slider-row">
          <div class="slider-row__head"><span>玻璃透明度</span><output id="valGlassAlpha">${Math.round(alpha * 100)}%</output></div>
          <input type="range" id="rngGlassAlpha" min="0.04" max="0.32" step="0.01" value="${alpha}">
        </label>
        <label class="slider-row">
          <div class="slider-row__head"><span>3D 鼠标跟随强度</span><output id="valFollowStrength">${followPct}%</output></div>
          <input type="range" id="rngFollowStrength" min="0" max="150" step="5" value="${followPct}">
        </label>
      </section>

      <section class="drawer-section">
        <h4 class="drawer-section__title">交互与性能开关</h4>
        <label class="prism-switch">
          <span>滚轮切换三屏页面</span>
          <input type="checkbox" id="chkWheelPaging" ${s.wheelPaging !== false ? "checked" : ""}>
          <i></i>
        </label>
        <label class="prism-switch">
          <span>显示桌面音乐播放器</span>
          <input type="checkbox" id="chkMusicEnabled" ${s.musicEnabled !== false ? "checked" : ""}>
          <i></i>
        </label>
        <label class="prism-switch">
          <span>时钟显示秒数</span>
          <input type="checkbox" id="chkClockSeconds" ${s.clockSeconds ? "checked" : ""}>
          <i></i>
        </label>
        <label class="prism-switch">
          <span>在线搜索建议联想</span>
          <input type="checkbox" id="chkOnlineSuggest" ${s.onlineSuggest !== false ? "checked" : ""}>
          <i></i>
        </label>
        <label class="prism-switch">
          <span>低性能省电模式<small>关闭模糊滤镜与彩虹流光以降低 GPU 占用</small></span>
          <input type="checkbox" id="chkLowPerf" ${s.perfMode === "low" ? "checked" : ""}>
          <i></i>
        </label>
        <div style="display:flex;flex-direction:column;gap:6px;margin-top:4px">
          <span style="font-size:12px;color:var(--text-secondary)">视频壁纸底部进度条</span>
          <div class="seg-group">
            <button type="button" class="seg-btn${(s.timelineMode || "auto") === "hidden" ? " is-active" : ""}" data-timeline-mode="hidden">不显示</button>
            <button type="button" class="seg-btn${(s.timelineMode || "auto") === "auto" ? " is-active" : ""}" data-timeline-mode="auto">悬停自动</button>
            <button type="button" class="seg-btn${(s.timelineMode || "auto") === "always" ? " is-active" : ""}" data-timeline-mode="always">始终显示</button>
          </div>
        </div>
      </section>

      <section class="drawer-section">
        <div style="display:flex;align-items:center;justify-content:space-between">
          <h4 class="drawer-section__title">桌面组件显示</h4>
          <button type="button" class="prism-btn prism-btn--sm prism-btn--ghost" id="btnResetWidgets">重置全部位置</button>
        </div>
        ${Object.entries(WIDGET_META).map(([id, meta]) => {
          const st = ensureWidgetState(id);
          return `<label class="prism-switch">
            <span>${escapeHtml(meta.label)}</span>
            <input type="checkbox" data-widget-vis="${id}" ${!st.hidden ? "checked" : ""}>
            <i></i>
          </label>`;
        }).join("")}
      </section>

      <section class="drawer-section" id="drawerSectionProfiles">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap">
          <h4 class="drawer-section__title">多套布局方案</h4>
          <div style="display:flex;gap:4px">
            <button type="button" class="prism-btn prism-btn--sm prism-btn--ghost" id="btnExportBackup">导出</button>
            <button type="button" class="prism-btn prism-btn--sm prism-btn--ghost" id="btnImportBackup">导入</button>
            <input type="file" id="inpImportBackupFile" accept=".json" hidden>
            <button type="button" class="prism-btn prism-btn--sm prism-btn--ghost" id="btnResetDefaultLayout">恢复默认</button>
          </div>
        </div>
        <div style="display:flex;gap:8px">
          <input type="text" id="profileNameInput" placeholder="输入方案名（如 办公极简 / 观影）">
          <button type="button" class="prism-btn prism-btn--primary" id="btnSaveProfile">保存</button>
        </div>
        <div class="profile-list" id="profileList">
          ${profiles.length
            ? profiles.map((p) => `
              <div class="profile-row">
                <span>${escapeHtml(p.name)}</span>
                <div style="display:flex;gap:6px">
                  <button type="button" class="prism-btn prism-btn--sm prism-btn--primary" data-profile-load="${escapeHtml(p.id)}">应用</button>
                  <button type="button" class="prism-btn prism-btn--sm prism-btn--ghost" data-profile-del="${escapeHtml(p.id)}">删除</button>
                </div>
              </div>
            `).join("")
            : '<div style="font-size:11px;color:var(--text-muted)">暂未保存方案，可随时保存当前配色与组件布局</div>'}
        </div>
      </section>

      <section class="drawer-section">
        <h4 class="drawer-section__title">经典原版视图</h4>
        <div style="font-size:11px;color:var(--text-secondary);line-height:1.5">随时一键切回原版 Pick Wallpaper 经典界面，你的壁纸、快捷方式与歌单数据完全保留。</div>
        <button type="button" class="prism-btn prism-btn--primary" id="btnSwitchClassic">一键恢复原版界面</button>
      </section>
    `;

    body.querySelectorAll("[data-set-theme]").forEach((btn) => {
      btn.addEventListener("click", () => {
        updateSettings({ glassTheme: btn.dataset.setTheme });
        renderSettingsDrawerContent();
      });
    });

    body.querySelectorAll("[data-text-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        updateSettings({ textColorMode: btn.dataset.textMode });
        renderSettingsDrawerContent();
      });
    });
    body.querySelectorAll("[data-text-swatch]").forEach((btn) => {
      btn.addEventListener("click", () => {
        updateSettings({ textColorMode: "custom", customTextColor: btn.dataset.textSwatch });
        renderSettingsDrawerContent();
      });
    });
    body.querySelector("#inpCustomTextColor")?.addEventListener("input", (e) => {
      updateSettings({ textColorMode: "custom", customTextColor: e.target.value });
    });

    body.querySelectorAll("[data-ui-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        updateSettings({ uiColorMode: btn.dataset.uiMode });
        renderSettingsDrawerContent();
      });
    });
    body.querySelectorAll("[data-uibg-swatch]").forEach((btn) => {
      btn.addEventListener("click", () => {
        updateSettings({ uiColorMode: "custom", customUiBgColor: btn.dataset.uibgSwatch });
        renderSettingsDrawerContent();
      });
    });
    body.querySelector("#inpCustomUiBg")?.addEventListener("input", (e) => {
      updateSettings({ uiColorMode: "custom", customUiBgColor: e.target.value });
    });
    body.querySelectorAll("[data-uiac-swatch]").forEach((btn) => {
      btn.addEventListener("click", () => {
        updateSettings({ uiColorMode: "custom", customUiAccentColor: btn.dataset.uiacSwatch });
        renderSettingsDrawerContent();
      });
    });
    body.querySelector("#inpCustomUiAccent")?.addEventListener("input", (e) => {
      updateSettings({ uiColorMode: "custom", customUiAccentColor: e.target.value });
    });

    const rngBlur = body.querySelector("#rngGlassBlur");
    rngBlur?.addEventListener("input", () => {
      const v = Number(rngBlur.value);
      body.querySelector("#valGlassBlur").textContent = `${v}px`;
      updateSettings({ glassBlur: v });
    });

    const rngAlpha = body.querySelector("#rngGlassAlpha");
    rngAlpha?.addEventListener("input", () => {
      const v = Number(rngAlpha.value);
      body.querySelector("#valGlassAlpha").textContent = `${Math.round(v * 100)}%`;
      updateSettings({ glassAlpha: v });
    });

    const rngFollow = body.querySelector("#rngFollowStrength");
    rngFollow?.addEventListener("input", () => {
      const pct = Number(rngFollow.value);
      body.querySelector("#valFollowStrength").textContent = `${pct}%`;
      const strength = pct / 100;
      updateSettings({ mouseFollowStrength: strength });
      window.PrismPhysics?.setStrength?.(strength);
    });

    body.querySelector("#chkWheelPaging")?.addEventListener("change", (e) => {
      const enabled = e.target.checked;
      updateSettings({ wheelPaging: enabled });
      window.PrismPager?.setWheelEnabled?.(enabled);
      window.PrismWidgets?.syncDockState?.();
    });

    body.querySelector("#chkMusicEnabled")?.addEventListener("change", (e) => {
      updateSettings({ musicEnabled: e.target.checked });
      applyWidgetLayouts();
    });

    body.querySelector("#chkClockSeconds")?.addEventListener("change", (e) => {
      updateSettings({ clockSeconds: e.target.checked });
    });

    body.querySelector("#chkOnlineSuggest")?.addEventListener("change", (e) => {
      updateSettings({ onlineSuggest: e.target.checked });
    });

    body.querySelector("#chkLowPerf")?.addEventListener("change", (e) => {
      const mode = e.target.checked ? "low" : "normal";
      updateSettings({ perfMode: mode });
      window.PrismPhysics?.setEnabled?.(mode !== "low");
    });

    body.querySelectorAll("[data-timeline-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.timelineMode;
        updateSettings({ timelineMode: mode });
        window.PrismWallpaper?.setTimelineMode?.(mode);
        renderSettingsDrawerContent();
      });
    });

    body.querySelectorAll("[data-widget-vis]").forEach((cb) => {
      cb.addEventListener("change", () => {
        const id = cb.dataset.widgetVis;
        const st = ensureWidgetState(id);
        st.hidden = !cb.checked;
        if (id === "music" && cb.checked && store?.settings?.musicEnabled === false) {
          updateSettings({ musicEnabled: true });
        }
        persistDesktop();
        applyWidgetLayouts();
      });
    });

    body.querySelector("#btnResetWidgets")?.addEventListener("click", resetAllWidgets);
    body.querySelector("#btnResetDefaultLayout")?.addEventListener("click", () => {
      updateSettings({
        glassTheme: "ultra-clear",
        glassBlur: 11,
        glassAlpha: 0.13,
        textColorMode: "auto",
        customTextColor: "#ffffff",
        uiColorMode: "auto",
        customUiBgColor: "#ffffff",
        customUiAccentColor: "#7dd3fc",
        mouseFollowStrength: 1.0,
        perfMode: "normal"
      });
      window.PrismPhysics?.setStrength?.(1.0);
      window.PrismPhysics?.setEnabled?.(true);
      resetAllWidgets();
    });

    body.querySelector("#btnExportBackup")?.addEventListener("click", () => {
      const raw = store?.exportProfile?.();
      if (!raw) return;
      const blob = new Blob([raw], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `pick-desktop-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast("已导出桌面布局与配置备份", 1800);
    });

    const importFileInput = body.querySelector("#inpImportBackupFile");
    body.querySelector("#btnImportBackup")?.addEventListener("click", () => importFileInput?.click());
    importFileInput?.addEventListener("change", async () => {
      const file = importFileInput.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const res = store?.importProfile?.(text);
        if (!res?.ok) throw new Error(res?.error || "导入失败");
        applyWidgetLayouts();
        renderDesktopGrids();
        renderSettingsDrawerContent();
        showToast("已导入布局配置", 1800);
      } catch (err) {
        showToast(`导入失败：${err.message}`, 2400);
      } finally {
        importFileInput.value = "";
      }
    });

    body.querySelector("#btnSaveProfile")?.addEventListener("click", () => {
      const input = body.querySelector("#profileNameInput");
      const name = (input?.value || "").trim() || `方案 ${(store?.profiles?.length || 0) + 1}`;
      if (typeof store?.saveProfile === "function") {
        store.saveProfile(name);
      } else if (store) {
        if (!Array.isArray(store.profiles)) store.profiles = [];
        store.profiles.push({
          id: `prof-${Date.now()}`,
          name,
          settings: {
            glassTheme: store.settings.glassTheme,
            glassBlur: store.settings.glassBlur,
            glassAlpha: store.settings.glassAlpha,
            mouseFollowStrength: store.settings.mouseFollowStrength,
            perfMode: store.settings.perfMode
          },
          widgets: JSON.parse(JSON.stringify(store.desktop?.widgets || {}))
        });
        store.saveProfiles?.();
      }
      if (input) input.value = "";
      showToast(`已保存布局方案「${name}」`, 1800);
      renderSettingsDrawerContent();
    });

    body.querySelectorAll("[data-profile-load]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pid = btn.dataset.profileLoad;
        if (typeof store?.loadProfile === "function") {
          store.loadProfile(pid);
        } else {
          const prof = (store?.profiles || []).find((p) => p.id === pid);
          if (prof) {
            if (prof.settings) updateSettings(prof.settings);
            if (prof.widgets && store.desktop) {
              store.desktop.widgets = JSON.parse(JSON.stringify(prof.widgets));
              persistDesktop();
            }
          }
        }
        window.PrismPhysics?.setStrength?.(store?.settings?.mouseFollowStrength ?? 1);
        window.PrismPhysics?.setEnabled?.(store?.settings?.perfMode !== "low");
        applyWidgetLayouts();
        renderSettingsDrawerContent();
        showToast("已切换布局方案", 1600);
      });
    });

    body.querySelectorAll("[data-profile-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pid = btn.dataset.profileDel;
        if (typeof store?.deleteProfile === "function") {
          store.deleteProfile(pid);
        } else if (Array.isArray(store?.profiles)) {
          store.profiles = store.profiles.filter((p) => p.id !== pid);
          store.saveProfiles?.();
        }
        renderSettingsDrawerContent();
      });
    });

    body.querySelector("#btnSwitchClassic")?.addEventListener("click", () => {
      closeSettingsDrawer();
      setLayoutMode("classic");
    });

    if (scrollToSection === "profiles") {
      body.querySelector("#drawerSectionProfiles")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    }
  }

  function openSettingsDrawer(section = null) {
    buildSettingsDrawer();
    renderSettingsDrawerContent(section);
    const drawer = document.getElementById("settingsDrawer");
    if (drawer) {
      drawer.hidden = false;
      drawer.classList.add("is-open");
    }
  }

  function closeSettingsDrawer() {
    const drawer = document.getElementById("settingsDrawer");
    if (drawer) {
      drawer.hidden = true;
      drawer.classList.remove("is-open");
    }
  }

  function toggleSettingsDrawer() {
    const drawer = document.getElementById("settingsDrawer");
    if (!drawer || drawer.hidden) openSettingsDrawer();
    else closeSettingsDrawer();
  }

  // ==================== CLASSIC FALLBACK MODE ====================
  function setLayoutMode(mode, { silent = false } = {}) {
    const normalized = mode === "classic" ? "classic" : "prism";
    document.documentElement.dataset.layoutMode = normalized;
    if (!silent) updateSettings({ layoutMode: normalized });

    const classicShell = document.getElementById("classicShell");
    const prismViewport = document.getElementById("prismViewport");

    if (normalized === "classic") {
      if (editMode) toggleEditMode(false);
      if (window.PrismFolders?.isOpen?.()) window.PrismFolders.closeFolder();
      if (prismViewport) prismViewport.hidden = true;
      if (classicShell) {
        classicShell.hidden = false;
        bindClassicShell();
        renderClassicView();
      }
      if (!silent) showToast("已切回原版经典界面（点左上角「切回 Pick 桌面」随时返回）", 2400);
    } else {
      if (classicShell) classicShell.hidden = true;
      if (prismViewport) prismViewport.hidden = false;
      applyWidgetLayouts();
      if (!silent) showToast("已切回 Pick 桌面", 1600);
    }
  }

  function flattenAllLinks(items) {
    const out = [];
    for (const item of (items || [])) {
      const kind = item.kind || (Array.isArray(item.children) ? "folder" : "link");
      if (kind === "folder") {
        for (const child of (item.children || [])) {
          if (isSafeUrl(child.url)) out.push(child);
        }
      } else if (isSafeUrl(item.url)) {
        out.push(item);
      }
    }
    return out;
  }

  function bindClassicShell() {
    if (classicBound) return;
    const shell = document.getElementById("classicShell");
    if (!shell) return;
    classicBound = true;

    shell.querySelector("#exitClassicMode")?.addEventListener("click", () => setLayoutMode("prism"));
    shell.querySelector('[data-classic-action="immersive"]')?.addEventListener("click", () => {
      window.PrismWidgets?.toggleImmersive?.();
    });
    shell.querySelector('[data-classic-action="wallpaper"]')?.addEventListener("click", () => {
      setLayoutMode("prism", { silent: true });
      updateSettings({ layoutMode: "prism" });
      window.PrismPager?.goTo?.(2);
    });
    shell.querySelector('[data-classic-action="settings"]')?.addEventListener("click", (e) => {
      e.stopPropagation();
      openSettingsDrawer();
    });
    shell.querySelector("[data-classic-engine]")?.addEventListener("click", () => {
      window.PrismSearch?.cycleEngine?.();
      renderClassicView();
    });
    shell.querySelector("[data-classic-search-form]")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const q = shell.querySelector("[data-classic-search-input]")?.value || "";
      window.PrismSearch?.executeSearch?.(q);
    });
  }

  function renderClassicView() {
    const shell = document.getElementById("classicShell");
    if (!shell) return;
    bindClassicShell();

    const engKey = getStore()?.settings?.engine || "bing";
    const engName = window.PrismConfig?.ENGINES?.[engKey]?.name || "Bing";
    const input = shell.querySelector("[data-classic-search-input]");
    if (input) input.placeholder = `在 ${engName} 搜索…`;
    const engBtn = shell.querySelector("[data-classic-engine]");
    const mainEngBtn = document.getElementById("engineButton");
    if (engBtn && mainEngBtn) {
      engBtn.innerHTML = mainEngBtn.innerHTML;
      engBtn.title = `当前搜索引擎：${engName}（点击切换）`;
    }

    const box = shell.querySelector("[data-classic-bookmarks]");
    if (!box) return;
    const links = flattenAllLinks(getStore()?.items || []);
    box.innerHTML = links.map((lk) => {
      const glyph = String(lk.icon || lk.name || "?").trim().slice(0, 5);
      const compactStyle = glyph.length >= 4 ? ";font-size:15px;letter-spacing:-0.03em" : (glyph.length === 3 ? ";font-size:17px" : "");
      return `
      <a class="classic-bookmark" href="${escapeHtml(lk.url)}" target="_blank" rel="noopener noreferrer">
        <span class="classic-bookmark__icon${glyph.length >= 3 ? " is-compact" : ""}" style="background:${escapeHtml(lk.color || "#38bdf8")}${compactStyle}">${escapeHtml(glyph)}</span>
        <span class="classic-bookmark__name">${escapeHtml(lk.name)}</span>
      </a>
    `;
    }).join("");
  }

  // ==================== ADD / EDIT ITEM DIALOG (WITH CUSTOM ICON IMAGE) ====================
  function buildItemDialog() {
    const dialog = document.getElementById("itemDialog");
    if (!dialog || itemDialogBuilt) return;
    itemDialogBuilt = true;

    dialog.innerHTML = `
      <div class="prism-modal__panel">
        <header class="prism-modal__header">
          <h3 id="itemDialogTitle">添加快捷方式</h3>
          <button type="button" class="glass-icon-btn" data-modal-close="item" aria-label="关闭">${CLOSE_SVG}</button>
        </header>
        <form id="itemDialogForm">
          <div class="prism-modal__body">
            <div style="display:flex;gap:14px;align-items:center">
              <div id="itemIconPreview" style="width:64px;height:64px;border-radius:16px;display:grid;place-items:center;font-size:24px;font-weight:700;color:#fff;overflow:hidden;flex:none;box-shadow:0 6px 18px rgba(0,0,0,0.32)">A</div>
              <div style="flex:1;display:flex;flex-direction:column;gap:8px">
                <label style="display:flex;flex-direction:column;gap:4px;font-size:12px">
                  <span style="color:var(--text-secondary)">名称</span>
                  <input type="text" id="itemNameInput" required maxlength="32" placeholder="例如：哔哩哔哩">
                </label>
                <label id="itemUrlField" style="display:flex;flex-direction:column;gap:4px;font-size:12px">
                  <span style="color:var(--text-secondary)">网址（http / https）</span>
                  <input type="url" id="itemUrlInput" placeholder="https://www.bilibili.com">
                </label>
              </div>
            </div>

            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
              <label style="display:flex;flex-direction:column;gap:4px;font-size:12px">
                <span style="color:var(--text-secondary)">文字图标（1~5 字符）</span>
                <input type="text" id="itemGlyphInput" maxlength="5" placeholder="留空默认首字">
              </label>
              <label style="display:flex;flex-direction:column;gap:4px;font-size:12px">
                <span style="color:var(--text-secondary)">主题色</span>
                <div style="display:flex;align-items:center;gap:8px">
                  <input type="color" id="itemColorInput" value="#38bdf8" style="width:36px;height:34px;padding:2px;border-radius:8px;border:1px solid rgba(255,255,255,0.25);background:transparent">
                  <div style="display:flex;flex-wrap:wrap;gap:5px">
                    ${COLOR_SWATCHES.map((c) => `<button type="button" data-swatch="${c}" style="width:18px;height:18px;border-radius:50%;border:1px solid rgba(255,255,255,0.45);background:${c};padding:0" aria-label="${c}"></button>`).join("")}
                  </div>
                </div>
              </label>
            </div>

            <div class="drawer-section" id="itemCustomIconSection">
              <div style="display:flex;align-items:center;justify-content:space-between">
                <span class="drawer-section__title">自定义图标图片（可选）</span>
                <button type="button" class="prism-btn prism-btn--sm prism-btn--ghost" id="itemClearIconBtn">恢复默认图标</button>
              </div>
              <input type="file" id="itemIconFileInput" accept="image/*" hidden>
              <button type="button" class="prism-btn" id="itemIconUploadBtn">上传本地图片（压缩为 128×128 WebP 保存）</button>
              <input type="url" id="itemIconUrlInput" placeholder="或粘贴自定义图标图片直链 https://...">
            </div>
          </div>

          <footer class="prism-modal__footer">
            <button type="button" class="prism-btn" data-modal-close="item">取消</button>
            <button type="submit" class="prism-btn prism-btn--primary">保存</button>
          </footer>
        </form>
      </div>
    `;

    dialog.addEventListener("click", (e) => {
      if (e.target === dialog || e.target.closest('[data-modal-close="item"]')) {
        closeItemDialog();
        return;
      }
      const sw = e.target.closest("[data-swatch]");
      if (sw) {
        const colorInput = document.getElementById("itemColorInput");
        if (colorInput) colorInput.value = sw.dataset.swatch;
        updateItemPreview();
      }
    });

    const uploadBtn = document.getElementById("itemIconUploadBtn");
    const fileInput = document.getElementById("itemIconFileInput");
    uploadBtn?.addEventListener("click", () => fileInput?.click());
    fileInput?.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        pendingIconBlob = await compressImageToWebP(file, 128);
        pendingClearCustomIcon = false;
        const urlInput = document.getElementById("itemIconUrlInput");
        if (urlInput) urlInput.value = "";
        updateItemPreview();
        showToast("已压缩自定义图标，点击保存生效", 1800);
      } catch (err) {
        showToast(err.message || "图片处理失败", 2200);
      } finally {
        fileInput.value = "";
      }
    });

    document.getElementById("itemClearIconBtn")?.addEventListener("click", () => {
      pendingIconBlob = null;
      pendingClearCustomIcon = true;
      const urlInput = document.getElementById("itemIconUrlInput");
      if (urlInput) urlInput.value = "";
      updateItemPreview();
    });

    ["itemNameInput", "itemGlyphInput", "itemColorInput", "itemIconUrlInput"].forEach((id) => {
      document.getElementById(id)?.addEventListener("input", updateItemPreview);
    });

    document.getElementById("itemDialogForm")?.addEventListener("submit", handleItemDialogSubmit);
  }

  function updateItemPreview() {
    const preview = document.getElementById("itemIconPreview");
    if (!preview) return;
    const name = document.getElementById("itemNameInput")?.value.trim() || "A";
    const glyph = document.getElementById("itemGlyphInput")?.value.trim() || name.slice(0, 2);
    const color = document.getElementById("itemColorInput")?.value || "#38bdf8";
    const url = document.getElementById("itemIconUrlInput")?.value.trim() || "";

    preview.style.background = color;
    preview.innerHTML = "";

    const mountImg = (src) => {
      const img = document.createElement("img");
      img.src = src;
      img.alt = "";
      img.style.width = "100%";
      img.style.height = "100%";
      img.style.objectFit = "cover";
      img.onerror = () => { preview.textContent = glyph; };
      preview.appendChild(img);
    };

    if (pendingIconBlob) {
      mountImg(URL.createObjectURL(pendingIconBlob));
      return;
    }
    if (url && isSafeImageSrc(url)) {
      mountImg(url);
      return;
    }
    if (!pendingClearCustomIcon && dialogContext?.item?.customIconId) {
      resolveCustomIconUrl(dialogContext.item.customIconId).then((src) => {
        if (src && preview.isConnected && !pendingIconBlob && !pendingClearCustomIcon) {
          preview.innerHTML = "";
          mountImg(src);
        }
      });
    }
    preview.textContent = glyph;
  }

  function openItemDialog(opts = {}) {
    buildItemDialog();
    const mode = opts.mode || "add";
    const item = opts.item || null;
    const kind = opts.kind || item?.kind || (Array.isArray(item?.children) ? "folder" : "link");
    dialogContext = { mode, kind, item, folderId: opts.folderId || null };
    pendingIconBlob = null;
    pendingClearCustomIcon = false;

    const titleEl = document.getElementById("itemDialogTitle");
    if (titleEl) {
      titleEl.textContent = mode === "edit"
        ? (kind === "folder" ? "编辑文件夹" : "编辑快捷方式")
        : (kind === "folder" ? "新建文件夹" : "添加快捷方式");
    }

    const urlField = document.getElementById("itemUrlField");
    const customIconSection = document.getElementById("itemCustomIconSection");
    if (urlField) urlField.hidden = kind === "folder";
    if (customIconSection) customIconSection.hidden = kind === "folder";

    const nameIn = document.getElementById("itemNameInput");
    const urlIn = document.getElementById("itemUrlInput");
    const glyphIn = document.getElementById("itemGlyphInput");
    const colorIn = document.getElementById("itemColorInput");
    const iconUrlIn = document.getElementById("itemIconUrlInput");

    if (nameIn) nameIn.value = item?.name || "";
    if (urlIn) {
      urlIn.value = item?.url || "";
      urlIn.required = kind === "link";
    }
    if (glyphIn) glyphIn.value = item?.icon || "";
    if (colorIn) colorIn.value = item?.color || "#38bdf8";
    if (iconUrlIn) iconUrlIn.value = item?.customIconUrl || "";

    updateItemPreview();
    const dialog = document.getElementById("itemDialog");
    if (dialog) dialog.hidden = false;

    if (opts.focusIcon) document.getElementById("itemIconUrlInput")?.focus();
    else nameIn?.focus();
  }

  function closeItemDialog() {
    const dialog = document.getElementById("itemDialog");
    if (dialog) dialog.hidden = true;
    dialogContext = null;
    pendingIconBlob = null;
    pendingClearCustomIcon = false;
  }

  async function handleItemDialogSubmit(e) {
    e.preventDefault();
    const store = getStore();
    if (!store || !dialogContext) return;
    if (!Array.isArray(store.items)) store.items = [];

    const { mode, kind, item, folderId } = dialogContext;
    const name = (document.getElementById("itemNameInput")?.value || "").trim();
    let url = (document.getElementById("itemUrlInput")?.value || "").trim();
    const icon = (document.getElementById("itemGlyphInput")?.value || "").trim();
    const color = document.getElementById("itemColorInput")?.value || "#38bdf8";
    const customIconUrlRaw = (document.getElementById("itemIconUrlInput")?.value || "").trim();

    if (!name) {
      showToast("请输入名称", 1600);
      return;
    }
    if (kind === "link") {
      if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;
      if (!isSafeUrl(url)) {
        showToast("请输入有效的 http:// 或 https:// 网址", 2000);
        return;
      }
    }

    let target = item;
    if (mode === "add") {
      target = kind === "folder"
        ? { id: `folder-${Date.now()}`, kind: "folder", name, icon, color, children: [] }
        : { id: `link-${Date.now()}`, kind: "link", name, url, icon, color };
      if (folderId && kind === "link") {
        const parent = store.items.find((f) => f.id === folderId);
        if (parent) {
          parent.children = Array.isArray(parent.children) ? parent.children : [];
          parent.children.push(target);
        } else {
          store.items.push(target);
        }
      } else {
        store.items.push(target);
      }
    } else if (target) {
      target.name = name;
      target.icon = icon;
      target.color = color;
      if (kind === "link") target.url = url;
    }

    if (kind === "link" && target) {
      if (pendingClearCustomIcon) {
        if (target.customIconId) {
          iconUrlCache.delete(target.customIconId);
          store.deleteIconBlob?.(target.customIconId);
        }
        target.customIconId = "";
        target.customIconUrl = "";
      }
      if (pendingIconBlob && typeof store.putIconBlob === "function") {
        const iconId = `icon-${target.id}-${Date.now()}`;
        if (target.customIconId) {
          iconUrlCache.delete(target.customIconId);
          store.deleteIconBlob?.(target.customIconId);
        }
        await store.putIconBlob(iconId, pendingIconBlob);
        target.customIconId = iconId;
        target.customIconUrl = "";
      } else if (customIconUrlRaw) {
        if (isSafeImageSrc(customIconUrlRaw)) {
          target.customIconUrl = customIconUrlRaw;
          if (target.customIconId) {
            iconUrlCache.delete(target.customIconId);
            store.deleteIconBlob?.(target.customIconId);
            target.customIconId = "";
          }
        } else {
          showToast("自定义图片链接格式无效，已忽略", 2000);
        }
      }
    }

    persistItems();
    renderDesktopGrids();
    closeItemDialog();
    showToast(mode === "add" ? `已添加「${name}」` : `已保存「${name}」`, 1600);
  }

  // ==================== INIT ====================
  function bindWidgetInteractions() {
    document.querySelector('[data-action="add-shortcut"]')?.addEventListener("click", (e) => {
      e.stopPropagation();
      openItemDialog({ mode: "add", kind: "link" });
    });
    document.querySelector('[data-action="add-folder"]')?.addEventListener("click", (e) => {
      e.stopPropagation();
      openItemDialog({ mode: "add", kind: "folder" });
    });

    document.querySelectorAll(".glass-widget[data-widget-id]").forEach((el) => {
      const id = el.dataset.widgetId;
      el.addEventListener("pointerdown", (e) => startWidgetDrag(e, el, id));
      el.querySelector(".widget-resize-handle")?.addEventListener("pointerdown", (e) => startWidgetResize(e, el, id));
      el.addEventListener("contextmenu", (e) => {
        if (e.target.closest(".prism-tile")) return;
        e.preventDefault();
        e.stopPropagation();
        openContextMenu(e.clientX, e.clientY, { type: "widget", widgetId: id, el });
      });
    });

    // Blank desktop right-click
    document.addEventListener("contextmenu", (e) => {
      if (document.documentElement.dataset.layoutMode === "classic") return;
      if (window.PrismPager?.getCurrentPage?.() > 0) return;
      if (e.target.closest(".prism-tile, .glass-widget, #searchCapsule, #folderPanel, #settingsDrawer, #musicModal, #weatherModal, #itemDialog, #contextMenu, input, textarea")) {
        return;
      }
      e.preventDefault();
      openContextMenu(e.clientX, e.clientY, { type: "desktop" });
    });

    // Outside click closes context menu and settings drawer
    document.addEventListener("click", (e) => {
      const path = typeof e.composedPath === "function" ? e.composedPath() : [];
      const menu = document.getElementById("contextMenu");
      if (menu && !menu.hidden && !path.includes(menu) && !e.target.closest("#contextMenu")) {
        closeContextMenu();
      }
      const drawer = document.getElementById("settingsDrawer");
      if (
        drawer && !drawer.hidden &&
        !path.includes(drawer) &&
        !e.target.closest("#settingsDrawer, #dockSettings, [data-classic-action=\"settings\"]")
      ) {
        closeSettingsDrawer();
      }
    });

    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(applyWidgetLayouts, 80);
    });
  }

  function init() {
    if (initialized) return;
    initialized = true;

    renderDesktopGrids();
    applyWidgetLayouts();
    bindWidgetInteractions();

    const store = getStore();
    store?.on?.("items-changed", renderDesktopGrids);
    store?.on?.("items", renderDesktopGrids);
    store?.on?.("desktop-changed", applyWidgetLayouts);
    const onSettings = () => {
      applyWidgetLayouts();
      const drawer = document.getElementById("settingsDrawer");
      if (!drawer || drawer.hidden) return;
      // Avoid rebuilding DOM while user is actively dragging a slider or color picker inside the drawer
      const activeEl = document.activeElement;
      if (activeEl && drawer.contains(activeEl) && activeEl.tagName === "INPUT") return;
      renderSettingsDrawerContent();
    };
    store?.on?.("settings-changed", onSettings);
    store?.on?.("settings", onSettings);
    store?.on?.("wallpaper-tone-changed", onSettings);
  }

  window.PrismDesktop = {
    init,
    renderDesktop: renderDesktopGrids,
    createTileSlot,
    openItemDialog,
    closeItemDialog,
    openSettingsDrawer,
    closeSettingsDrawer,
    toggleSettingsDrawer,
    toggleEditMode,
    isEditMode,
    applyWidgetLayouts,
    setLayoutMode,
    openContextMenu,
    closeContextMenu,
    showToast,
    toast: showToast
  };
})();
