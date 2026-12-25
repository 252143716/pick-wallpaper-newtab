/**
 * PrismFolders — Signature Effect #3: Center-stage FLIP folder expansion
 * (adaptive 2x2 / 3x3 / 4x4 / paginated grid, smooth FLIP open/close,
 * editable folder title, wheel/arrow pagination, and drag-onto-icon
 * auto-folder creation + drag-out extraction).
 *
 * Exports: window.PrismFolders
 */
(function (global) {
  "use strict";

  /**
   * Pure grid layout solver (exported for unit tests).
   * - 1..4   -> 2x2 (4 per page, 1 page)
   * - 5..9   -> 3x3 (9 per page, 1 page)
   * - 10..16 -> 4x4 (16 per page, 1 page)
   * - >16    -> 4x4 paginated (16 per page, ceil(count / 16) pages)
   */
  function computeGridLayout(count) {
    const n = Math.max(0, Math.floor(Number(count) || 0));
    if (n <= 4) {
      return { cols: 2, rows: 2, perPage: 4, pages: 1 };
    }
    if (n <= 9) {
      return { cols: 3, rows: 3, perPage: 9, pages: 1 };
    }
    if (n <= 16) {
      return { cols: 4, rows: 4, perPage: 16, pages: 1 };
    }
    return {
      cols: 4,
      rows: 4,
      perPage: 16,
      pages: Math.ceil(n / 16),
    };
  }

  let initialized = false;
  let renderTileFn = null;
  let currentFolderId = null;
  let currentPage = 0;
  let originElement = null;
  let originRect = null;
  let openState = false;
  let closingState = false;
  let animToken = 0;
  let openedAt = 0;
  let lastWheelTurnTs = 0;
  let titleSaveTimer = 0;

  function cancelElementAnimations(el) {
    if (!el || typeof el.getAnimations !== "function") return;
    for (const anim of el.getAnimations()) {
      try { anim.cancel(); } catch { /* ignore */ }
    }
  }

  // Shared drag state across containers (shortcuts grid, folders grid, open folder grid, backdrop)
  const containerHandlers = new WeakMap();
  const dragState = {
    active: false,
    itemId: null,
    itemKind: null,
    sourceFolderId: null,
    sourceContainer: null,
    draggedSlot: null,
    hoverSlot: null,
    hoverMode: null, // "merge" | "before" | "after"
  };

  function hasDocument() {
    return typeof document !== "undefined" && typeof window !== "undefined";
  }

  function getEls() {
    if (!hasDocument()) return {};
    return {
      stage: document.getElementById("folderStage"),
      backdrop: document.getElementById("folderBackdrop"),
      panel: document.getElementById("folderPanel"),
      titleInput: document.getElementById("folderTitleInput"),
      countBadge: document.getElementById("folderCountBadge"),
      closeBtn: document.getElementById("folderCloseBtn"),
      grid: document.getElementById("folderGrid"),
      pagination: document.getElementById("folderPagination"),
      pagePrev: document.getElementById("folderPagePrev"),
      pageDots: document.getElementById("folderPageDots"),
      pageNext: document.getElementById("folderPageNext"),
    };
  }

  function isReducedMotion() {
    if (!hasDocument()) return true;
    const lowPerf =
      (global.PrismStore && global.PrismStore.settings && global.PrismStore.settings.perfMode === "low") ||
      (document.documentElement && document.documentElement.dataset && document.documentElement.dataset.perfMode === "low");
    const prefersReduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    return lowPerf || prefersReduced;
  }

  function getStoreItems() {
    const store = global.PrismStore;
    if (!store || !Array.isArray(store.items)) return [];
    return store.items;
  }

  function persistStore() {
    const store = global.PrismStore;
    if (!store) return;
    if (typeof store.saveItems === "function") {
      store.saveItems();
    } else if (typeof store.emit === "function") {
      store.emit("items-changed", store.items);
    }
  }

  function findFolderById(folderId) {
    const items = getStoreItems();
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it && it.id === folderId && it.kind === "folder") {
        if (!Array.isArray(it.children)) it.children = [];
        return it;
      }
    }
    return null;
  }

  function findItemLocation(itemId, preferredFolderId) {
    const items = getStoreItems();
    if (preferredFolderId) {
      const folder = findFolderById(preferredFolderId);
      if (folder) {
        const idx = folder.children.findIndex((c) => c && c.id === itemId);
        if (idx !== -1) {
          return { list: folder.children, index: idx, item: folder.children[idx], folder };
        }
      }
    }
    const rootIdx = items.findIndex((it) => it && it.id === itemId);
    if (rootIdx !== -1) {
      return { list: items, index: rootIdx, item: items[rootIdx], folder: null };
    }
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it && it.kind === "folder" && Array.isArray(it.children)) {
        const cIdx = it.children.findIndex((c) => c && c.id === itemId);
        if (cIdx !== -1) {
          return { list: it.children, index: cIdx, item: it.children[cIdx], folder: it };
        }
      }
    }
    return null;
  }

  function defaultCreateTileSlot(item, opts) {
    const slot = document.createElement("div");
    slot.className = "prism-tile-slot";
    slot.dataset.itemId = item.id || "";
    slot.dataset.itemKind = item.kind || "link";
    if (opts && opts.folderId) {
      slot.dataset.folderId = opts.folderId;
    }

    const tile = document.createElement(item.url ? "a" : "button");
    tile.className = "prism-tile";
    tile.setAttribute("data-prism-3d", "1");
    tile.dataset.itemId = item.id || "";
    if (item.url) {
      tile.href = item.url;
      tile.target = "_blank";
      tile.rel = "noopener noreferrer";
    } else {
      tile.type = "button";
    }

    const glass = document.createElement("span");
    glass.className = "prism-tile__glass";
    const sheen = document.createElement("span");
    sheen.className = "prism-tile__sheen";
    const content = document.createElement("span");
    content.className = "prism-tile__content";
    const icon = document.createElement("span");
    icon.className = "prism-tile__icon";
    icon.textContent = item.icon || (item.name ? item.name.slice(0, 1).toUpperCase() : "•");
    if (item.color) {
      icon.style.setProperty("--tile-accent", item.color);
    }
    const label = document.createElement("span");
    label.className = "prism-tile__label";
    label.textContent = item.name || "未命名";
    const ribbon = document.createElement("span");
    ribbon.className = "prism-tile__ribbon";

    content.appendChild(icon);
    content.appendChild(label);
    tile.appendChild(glass);
    tile.appendChild(sheen);
    tile.appendChild(content);
    tile.appendChild(ribbon);
    slot.appendChild(tile);
    return slot;
  }

  function buildTileSlot(item, opts) {
    const factory =
      typeof renderTileFn === "function"
        ? renderTileFn
        : global.PrismDesktop && typeof global.PrismDesktop.createTileSlot === "function"
          ? global.PrismDesktop.createTileSlot
          : defaultCreateTileSlot;
    const slot = factory(item, opts);
    if (slot && slot.dataset) {
      if (!slot.dataset.itemId && item.id) slot.dataset.itemId = item.id;
      if (!slot.dataset.itemKind) slot.dataset.itemKind = item.kind || "link";
      if (opts && opts.folderId) slot.dataset.folderId = opts.folderId;
    }
    return slot;
  }

  function captureRect(el) {
    if (el && typeof el.getBoundingClientRect === "function") {
      const r = el.getBoundingClientRect();
      if (r.width > 0 || r.height > 0) {
        return {
          left: r.left,
          top: r.top,
          width: r.width,
          height: r.height,
          cx: r.left + r.width * 0.5,
          cy: r.top + r.height * 0.5,
        };
      }
    }
    const vw = hasDocument() ? window.innerWidth : 1440;
    const vh = hasDocument() ? window.innerHeight : 900;
    return {
      left: vw * 0.5 - 34,
      top: vh * 0.5 - 34,
      width: 68,
      height: 68,
      cx: vw * 0.5,
      cy: vh * 0.5,
    };
  }

  function unregisterGridTiles(grid) {
    if (!grid || !global.PrismPhysics || typeof global.PrismPhysics.unregister !== "function") return;
    const list = grid.querySelectorAll('.prism-tile[data-prism-3d="1"]');
    for (let i = 0; i < list.length; i++) {
      global.PrismPhysics.unregister(list[i]);
    }
  }

  function renderFolderPage(folder, pageIndex, slideDirection) {
    const els = getEls();
    if (!els.grid || !folder) return;

    const children = Array.isArray(folder.children) ? folder.children : [];
    const layout = computeGridLayout(children.length);
    const clampedPage = Math.max(0, Math.min(pageIndex, layout.pages - 1));
    currentPage = clampedPage;

    if (els.titleInput && document.activeElement !== els.titleInput) {
      els.titleInput.value = folder.name || "文件夹";
    }
    if (els.countBadge) {
      els.countBadge.textContent = `${children.length} 项`;
    }

    unregisterGridTiles(els.grid);
    els.grid.innerHTML = "";
    els.grid.dataset.cols = String(layout.cols);
    els.grid.dataset.rows = String(layout.rows);
    els.grid.dataset.folderId = folder.id;

    const start = clampedPage * layout.perPage;
    const pageItems = children.slice(start, start + layout.perPage);

    if (pageItems.length === 0) {
      const empty = document.createElement("div");
      empty.className = "folder-stage__empty";
      empty.textContent = "文件夹为空，拖拽快捷图标到这里即可加入";
      els.grid.appendChild(empty);
    } else {
      const frag = document.createDocumentFragment();
      for (let i = 0; i < pageItems.length; i++) {
        const slot = buildTileSlot(pageItems[i], {
          inFolder: true,
          folderId: folder.id,
          variant: "folder",
          context: "folder",
        });
        if (slot) {
          slot.draggable = true;
          frag.appendChild(slot);
        }
      }
      els.grid.appendChild(frag);
    }

    // Register newly rendered folder tiles with 3D physics and drag-to-folder / reorder
    if (global.PrismPhysics && typeof global.PrismPhysics.registerContainer === "function") {
      global.PrismPhysics.registerContainer(els.grid);
    }
    attachDragToFolder(els.grid, { folderId: folder.id });

    // Update pagination controls
    if (els.pagination) {
      const multiPage = layout.pages > 1;
      els.pagination.hidden = !multiPage;
      if (els.pagePrev) {
        els.pagePrev.disabled = clampedPage <= 0;
      }
      if (els.pageNext) {
        els.pageNext.disabled = clampedPage >= layout.pages - 1;
      }
      if (els.pageDots) {
        els.pageDots.innerHTML = "";
        if (multiPage) {
          for (let p = 0; p < layout.pages; p++) {
            const dot = document.createElement("button");
            dot.type = "button";
            dot.className = "folder-stage__dot" + (p === clampedPage ? " is-active" : "");
            dot.dataset.page = String(p);
            dot.setAttribute("aria-label", `第 ${p + 1} 页`);
            if (p === clampedPage) {
              dot.setAttribute("aria-current", "true");
            }
            dot.addEventListener("click", () => goToFolderPage(p));
            els.pageDots.appendChild(dot);
          }
        }
      }
    }

    // Optional subtle slide animation when flipping pages inside an already-open folder
    if (slideDirection && !isReducedMotion()) {
      const slots = els.grid.querySelectorAll(".prism-tile-slot");
      const offsetX = slideDirection > 0 ? 28 : -28;
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i];
        if (typeof slot.animate === "function") {
          slot.animate(
            [
              { transform: `translate3d(${offsetX}px, 0, 0) scale(0.96)`, opacity: 0 },
              { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1 },
            ],
            {
              duration: 240,
              delay: Math.min(i * 12, 100),
              easing: "cubic-bezier(0.22, 1, 0.36, 1)",
              fill: "backwards",
            }
          );
        }
      }
    }
  }

  function goToFolderPage(nextPage) {
    if (!openState || !currentFolderId) return;
    const folder = findFolderById(currentFolderId);
    if (!folder) return;
    const layout = computeGridLayout((folder.children || []).length);
    const clamped = Math.max(0, Math.min(nextPage, layout.pages - 1));
    if (clamped === currentPage) return;
    const dir = clamped > currentPage ? 1 : -1;
    renderFolderPage(folder, clamped, dir);
  }

  function runOpenFlipAnimation(els, origin) {
    if (isReducedMotion()) return;
    const slots = els.grid ? els.grid.querySelectorAll(".prism-tile-slot") : [];

    // Measure final tile positions FIRST (single read pass)
    const rects = [];
    for (let i = 0; i < slots.length; i++) {
      rects.push(slots[i].getBoundingClientRect());
    }

    // Subtle bloom on folder panel (cancel any lingering animations first so opacity never snaps back to 0)
    if (els.panel && typeof els.panel.animate === "function") {
      cancelElementAnimations(els.panel);
      els.panel.animate(
        [
          { transform: "scale(0.92)", opacity: 0 },
          { transform: "scale(1)", opacity: 1 },
        ],
        {
          duration: 300,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          fill: "backwards",
        }
      );
    }

    // FLIP each child tile from origin folder icon center -> final grid position
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      const r = rects[i];
      if (!r || (r.width === 0 && r.height === 0)) continue;
      const tileCx = r.left + r.width * 0.5;
      const tileCy = r.top + r.height * 0.5;
      const dx = origin.cx - tileCx;
      const dy = origin.cy - tileCy;
      const delay = Math.min(i * 18, 160);

      if (typeof slot.animate === "function") {
        slot.animate(
          [
            {
              transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(0.32)`,
              opacity: 0,
            },
            {
              transform: "translate3d(0, 0, 0) scale(1)",
              opacity: 1,
            },
          ],
          {
            duration: 360,
            delay,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            fill: "backwards",
          }
        );
      } else {
        slot.style.transition = "none";
        slot.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(0.32)`;
        slot.style.opacity = "0";
        requestAnimationFrame(() => {
          slot.style.transition = `transform 360ms cubic-bezier(0.22, 1, 0.36, 1) ${delay}ms, opacity 280ms ease ${delay}ms`;
          slot.style.transform = "translate3d(0, 0, 0) scale(1)";
          slot.style.opacity = "1";
          setTimeout(() => {
            slot.style.transition = "";
            slot.style.transform = "";
            slot.style.opacity = "";
          }, 400 + delay);
        });
      }
    }
  }

  function openFolder(folderId, originEl) {
    if (!hasDocument()) return false;
    const folder = findFolderById(folderId);
    if (!folder) return false;

    const els = getEls();
    if (!els.stage || !els.grid) return false;

    animToken += 1;
    openedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
    closingState = false;
    openState = true;
    currentFolderId = folder.id;
    currentPage = 0;
    cancelElementAnimations(els.panel);

    let resolvedOrigin = originEl;
    if (!resolvedOrigin && folder.id) {
      resolvedOrigin = document.querySelector(`.prism-tile-slot[data-item-id="${CSS.escape ? CSS.escape(folder.id) : folder.id}"]`);
    }
    originElement = resolvedOrigin || null;
    originRect = captureRect(originElement);

    // Reveal folder stage & fade desktop left/right widgets while wallpaper stays uninterrupted
    els.stage.hidden = false;
    els.stage.setAttribute("aria-hidden", "false");
    document.body.classList.add("is-folder-open");

    renderFolderPage(folder, 0, 0);
    runOpenFlipAnimation(els, originRect);

    requestAnimationFrame(() => {
      if (openState && !closingState && els.stage) {
        els.stage.classList.add("is-open");
      }
    });

    if (global.PrismStore && typeof global.PrismStore.emit === "function") {
      global.PrismStore.emit("folder-opened", { folderId: folder.id });
    }
    return true;
  }

  function closeFolder() {
    if (!hasDocument()) return;
    if (!openState || closingState) return;

    const els = getEls();
    const token = ++animToken;
    closingState = true;

    // Immediately restore desktop visibility and backdrop fade-out
    document.body.classList.remove("is-folder-open");
    if (els.stage) {
      els.stage.classList.remove("is-open");
    }

    // Re-capture origin element rect in case viewport shifted while open
    const targetOrigin =
      originElement && originElement.isConnected
        ? captureRect(originElement)
        : originRect || captureRect(null);

    const finalizeClose = () => {
      if (token !== animToken) return;
      if (els.stage) {
        els.stage.hidden = true;
        els.stage.setAttribute("aria-hidden", "true");
        els.stage.classList.remove("is-open");
      }
      // Cancel fill:"forwards" close animations so #folderPanel never gets stuck at opacity:0 on subsequent opens
      cancelElementAnimations(els.panel);
      if (els.grid) {
        unregisterGridTiles(els.grid);
        els.grid.innerHTML = "";
      }
      openState = false;
      closingState = false;
      currentFolderId = null;
      currentPage = 0;
      if (global.PrismStore && typeof global.PrismStore.emit === "function") {
        global.PrismStore.emit("folder-closed", {});
      }
    };

    if (isReducedMotion() || !els.grid) {
      finalizeClose();
      return;
    }

    const slots = els.grid.querySelectorAll(".prism-tile-slot");
    const rects = [];
    for (let i = 0; i < slots.length; i++) {
      rects.push(slots[i].getBoundingClientRect());
    }

    const animations = [];
    if (els.panel && typeof els.panel.animate === "function") {
      animations.push(
        els.panel.animate(
          [
            { transform: "scale(1)", opacity: 1 },
            { transform: "scale(0.93)", opacity: 0 },
          ],
          {
            duration: 220,
            easing: "cubic-bezier(0.4, 0, 0.2, 1)",
            fill: "forwards",
          }
        )
      );
    }

    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      const r = rects[i];
      if (!r || (r.width === 0 && r.height === 0)) continue;
      const tileCx = r.left + r.width * 0.5;
      const tileCy = r.top + r.height * 0.5;
      const dx = targetOrigin.cx - tileCx;
      const dy = targetOrigin.cy - tileCy;
      const delay = Math.min(i * 8, 64);

      if (typeof slot.animate === "function") {
        animations.push(
          slot.animate(
            [
              { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1 },
              {
                transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(0.3)`,
                opacity: 0,
              },
            ],
            {
              duration: 220,
              delay,
              easing: "cubic-bezier(0.4, 0, 0.2, 1)",
              fill: "forwards",
            }
          )
        );
      }
    }

    if (animations.length === 0) {
      finalizeClose();
      return;
    }

    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      finalizeClose();
    };
    Promise.all(animations.map((a) => a.finished.catch(() => {}))).then(done);
    // Guarantee completion even if Web Animations get paused in background tab
    setTimeout(done, 310);
  }

  function isOpen() {
    return openState && !closingState;
  }

  // ---- Store mutation helpers for Drag-to-Folder & Context Menu ----

  function createFolderId() {
    return "folder-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);
  }

  function mergeIntoNewFolder(sourceId, targetId, sourceFolderId) {
    if (!sourceId || !targetId || sourceId === targetId) return null;
    const items = getStoreItems();
    const srcLoc = findItemLocation(sourceId, sourceFolderId);
    const tgtLoc = findItemLocation(targetId, null);
    if (!srcLoc || !tgtLoc) return null;
    if (srcLoc.item.kind !== "link" || tgtLoc.item.kind !== "link") return null;

    // Remove source first, tracking adjusted target index if in same array
    const srcItem = srcLoc.item;
    srcLoc.list.splice(srcLoc.index, 1);

    const tgtIdx = items.findIndex((it) => it && it.id === targetId);
    if (tgtIdx === -1) {
      // Target was inside a folder; abort and restore source
      srcLoc.list.splice(srcLoc.index, 0, srcItem);
      return null;
    }

    const targetItem = items[tgtIdx];
    const newFolder = {
      id: createFolderId(),
      kind: "folder",
      name: "新建文件夹",
      children: [targetItem, srcItem],
    };
    items.splice(tgtIdx, 1, newFolder);
    persistStore();
    return newFolder;
  }

  function moveIntoFolder(sourceId, targetFolderId, sourceFolderId) {
    if (!sourceId || !targetFolderId || sourceId === targetFolderId) return false;
    if (sourceFolderId && sourceFolderId === targetFolderId) return false;
    const srcLoc = findItemLocation(sourceId, sourceFolderId);
    const folder = findFolderById(targetFolderId);
    if (!srcLoc || !folder || srcLoc.item.kind !== "link") return false;

    const [moved] = srcLoc.list.splice(srcLoc.index, 1);
    folder.children.push(moved);
    persistStore();
    return true;
  }

  function moveOutOfFolder(folderId, itemId) {
    const folder = findFolderById(folderId);
    if (!folder) return false;
    const idx = folder.children.findIndex((c) => c && c.id === itemId);
    if (idx === -1) return false;
    const [moved] = folder.children.splice(idx, 1);
    getStoreItems().push(moved);
    persistStore();
    return true;
  }

  function reorderItems(sourceId, targetId, position, folderId) {
    if (!sourceId || !targetId || sourceId === targetId) return false;
    const list = folderId ? (findFolderById(folderId)?.children || null) : getStoreItems();
    if (!Array.isArray(list)) return false;

    const fromIdx = list.findIndex((it) => it && it.id === sourceId);
    const toIdxInitial = list.findIndex((it) => it && it.id === targetId);
    if (fromIdx === -1 || toIdxInitial === -1) return false;

    const [moved] = list.splice(fromIdx, 1);
    let toIdx = list.findIndex((it) => it && it.id === targetId);
    if (toIdx === -1) {
      list.push(moved);
    } else {
      if (position === "after") toIdx += 1;
      list.splice(toIdx, 0, moved);
    }
    persistStore();
    return true;
  }

  // ---- Drag-to-Folder Visual State & Handlers ----

  function clearHoverIndicator() {
    if (dragState.hoverSlot) {
      dragState.hoverSlot.classList.remove("is-merge-target", "is-reorder-before", "is-reorder-after");
      const tile = dragState.hoverSlot.querySelector(".prism-tile");
      if (tile) {
        tile.classList.remove("is-merge-target", "is-reorder-before", "is-reorder-after");
      }
      dragState.hoverSlot = null;
      dragState.hoverMode = null;
    }
  }

  function setHoverIndicator(slot, mode) {
    if (dragState.hoverSlot === slot && dragState.hoverMode === mode) return;
    clearHoverIndicator();
    if (!slot || !mode) return;
    dragState.hoverSlot = slot;
    dragState.hoverMode = mode;
    const cls =
      mode === "merge"
        ? "is-merge-target"
        : mode === "before"
          ? "is-reorder-before"
          : "is-reorder-after";
    slot.classList.add(cls);
    const tile = slot.querySelector(".prism-tile");
    if (tile) tile.classList.add(cls);
  }

  function resetDragState() {
    clearHoverIndicator();
    if (dragState.draggedSlot) {
      dragState.draggedSlot.classList.remove("is-dragging");
    }
    if (hasDocument()) {
      document.body.classList.remove("is-dragging-tile");
      const backdrop = document.getElementById("folderBackdrop");
      if (backdrop) backdrop.classList.remove("is-extract-target");
    }
    dragState.active = false;
    dragState.itemId = null;
    dragState.itemKind = null;
    dragState.sourceFolderId = null;
    dragState.sourceContainer = null;
    dragState.draggedSlot = null;
  }

  function markDraggableSlots(container) {
    if (!container || typeof container.querySelectorAll !== "function") return;
    const slots = container.querySelectorAll(".prism-tile-slot[data-item-id]");
    for (let i = 0; i < slots.length; i++) {
      slots[i].draggable = true;
    }
  }

  /**
   * Attaches HTML5 drag-to-folder, merge-to-create-folder, and reorder support
   * to any container holding `.prism-tile-slot` elements.
   */
  function attachDragToFolder(container, handlers) {
    if (!container || container.nodeType !== 1) return;
    markDraggableSlots(container);

    const existing = containerHandlers.get(container);
    if (existing) {
      existing.handlers = handlers || {};
      return;
    }

    const record = { handlers: handlers || {} };
    containerHandlers.set(container, record);

    // Ensure dynamically injected slots become draggable before drag begins
    container.addEventListener(
      "pointerdown",
      (e) => {
        const slot = e.target && e.target.closest ? e.target.closest(".prism-tile-slot[data-item-id]") : null;
        if (slot && container.contains(slot)) {
          slot.draggable = true;
        }
      },
      { passive: true }
    );

    container.addEventListener("dragstart", (e) => {
      // Do not hijack widget layout editing drags
      if (document.body.classList.contains("is-editing-layout")) return;
      const slot = e.target && e.target.closest ? e.target.closest(".prism-tile-slot[data-item-id]") : null;
      if (!slot || !container.contains(slot)) return;

      const itemId = slot.dataset.itemId;
      if (!itemId) return;

      dragState.active = true;
      dragState.itemId = itemId;
      dragState.itemKind = slot.dataset.itemKind || "link";
      dragState.sourceFolderId = slot.dataset.folderId || record.handlers.folderId || null;
      dragState.sourceContainer = container;
      dragState.draggedSlot = slot;

      slot.classList.add("is-dragging");
      document.body.classList.add("is-dragging-tile");

      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        try {
          e.dataTransfer.setData(
            "application/x-prism-tile",
            JSON.stringify({
              id: dragState.itemId,
              kind: dragState.itemKind,
              folderId: dragState.sourceFolderId,
            })
          );
          e.dataTransfer.setData("text/plain", dragState.itemId);
        } catch (_) {
          // Ignore restricted dataTransfer environments
        }
      }
    });

    container.addEventListener("dragover", (e) => {
      if (!dragState.active) return;
      const targetSlot = e.target && e.target.closest ? e.target.closest(".prism-tile-slot[data-item-id]") : null;
      if (!targetSlot || !container.contains(targetSlot)) {
        clearHoverIndicator();
        return;
      }

      const targetId = targetSlot.dataset.itemId;
      const targetKind = targetSlot.dataset.itemKind || "link";
      const targetFolderId = targetSlot.dataset.folderId || record.handlers.folderId || null;

      if (!targetId || targetId === dragState.itemId) {
        clearHoverIndicator();
        return;
      }

      // Inside an open folder, only allow reordering siblings (no nested folders)
      if (targetFolderId) {
        if (dragState.sourceFolderId !== targetFolderId) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        const rect = targetSlot.getBoundingClientRect();
        const mode = e.clientX < rect.left + rect.width * 0.5 ? "before" : "after";
        setHoverIndicator(targetSlot, mode);
        return;
      }

      // Root containers: link dragged onto folder -> always merge into folder
      if (dragState.itemKind === "link" && targetKind === "folder") {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        setHoverIndicator(targetSlot, "merge");
        return;
      }

      // Root containers: link dragged onto another link -> center 64% creates folder, edges reorder
      if (dragState.itemKind === "link" && targetKind === "link") {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        const rect = targetSlot.getBoundingClientRect();
        const relX = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;
        if (relX >= 0.18 && relX <= 0.82) {
          setHoverIndicator(targetSlot, "merge");
        } else {
          setHoverIndicator(targetSlot, relX < 0.18 ? "before" : "after");
        }
        return;
      }

      // Folder dragged over another root item -> reorder
      if (dragState.itemKind === "folder") {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        const rect = targetSlot.getBoundingClientRect();
        const mode = e.clientX < rect.left + rect.width * 0.5 ? "before" : "after";
        setHoverIndicator(targetSlot, mode);
      }
    });

    container.addEventListener("dragleave", (e) => {
      if (!dragState.active) return;
      if (!e.relatedTarget || !container.contains(e.relatedTarget)) {
        clearHoverIndicator();
      }
    });

    container.addEventListener("drop", (e) => {
      if (!dragState.active) return;
      const targetSlot = e.target && e.target.closest ? e.target.closest(".prism-tile-slot[data-item-id]") : null;
      if (!targetSlot || !container.contains(targetSlot)) {
        resetDragState();
        return;
      }

      const sourceId = dragState.itemId;
      const sourceKind = dragState.itemKind;
      const sourceFolderId = dragState.sourceFolderId;
      const targetId = targetSlot.dataset.itemId;
      const targetKind = targetSlot.dataset.itemKind || "link";
      const targetFolderId = targetSlot.dataset.folderId || record.handlers.folderId || null;
      const mode = dragState.hoverMode;
      const h = record.handlers || {};

      e.preventDefault();
      e.stopPropagation();
      resetDragState();

      if (!sourceId || !targetId || sourceId === targetId) return;

      const snapshotItems = () =>
        getStoreItems()
          .map((it) => `${it && it.id}:${it && Array.isArray(it.children) ? it.children.map((c) => c && c.id).join(",") : ""}`)
          .join("|");

      if (mode === "merge" && sourceKind === "link" && !targetFolderId) {
        const beforeSig = snapshotItems();
        const meta = { sourceId, targetId, targetKind, sourceFolderId };
        let handled = false;
        if (typeof h.onMerge === "function") {
          const ret = h.onMerge(sourceId, targetId, meta);
          if (ret === true || snapshotItems() !== beforeSig) {
            handled = true;
          }
        }
        if (!handled) {
          if (targetKind === "folder") {
            moveIntoFolder(sourceId, targetId, sourceFolderId);
          } else if (targetKind === "link") {
            mergeIntoNewFolder(sourceId, targetId, sourceFolderId);
          }
        }
      } else if (mode === "before" || mode === "after") {
        const folderScope = targetFolderId && targetFolderId === sourceFolderId ? targetFolderId : null;
        const beforeSig = snapshotItems();
        const meta = { sourceId, targetId, position: mode, folderId: folderScope };
        let handled = false;
        if (!folderScope && typeof h.onReorder === "function") {
          const ret = h.onReorder(sourceId, targetId, meta);
          if (ret === true || snapshotItems() !== beforeSig) {
            handled = true;
          }
        }
        if (!handled) {
          reorderItems(sourceId, targetId, mode, folderScope);
        }
      }
    });

    container.addEventListener("dragend", () => {
      resetDragState();
    });
  }

  // ---- Stage-level event listeners ----

  function isHigherOverlayOpen() {
    if (!hasDocument()) return false;
    const ids = ["itemDialog", "contextMenu", "removeDialog", "musicModal", "weatherModal"];
    for (let i = 0; i < ids.length; i++) {
      const el = document.getElementById(ids[i]);
      if (!el || el.hidden) continue;
      if (el.getAttribute("aria-hidden") === "true") continue;
      const style = window.getComputedStyle(el);
      if (style.display !== "none" && style.visibility !== "hidden") {
        return true;
      }
    }
    return false;
  }

  function handleTitleCommit(immediate) {
    const els = getEls();
    if (!els.titleInput || !currentFolderId) return;
    const folder = findFolderById(currentFolderId);
    if (!folder) return;

    const commit = () => {
      const raw = els.titleInput.value.trim();
      const nextName = raw || (immediate ? "文件夹" : folder.name || "文件夹");
      if (immediate && !raw) {
        els.titleInput.value = nextName;
      }
      if (folder.name !== nextName) {
        folder.name = nextName;
        persistStore();
      }
    };

    clearTimeout(titleSaveTimer);
    if (immediate) {
      commit();
    } else {
      titleSaveTimer = setTimeout(commit, 220);
    }
  }

  function handleStageWheel(e) {
    if (!openState) return;
    // Always stop propagation so outer PrismPager never flips desktop pages while folder is open
    e.stopPropagation();

    const folder = findFolderById(currentFolderId);
    if (!folder) return;
    const layout = computeGridLayout((folder.children || []).length);
    if (layout.pages <= 1) return;

    let delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    if (e.deltaMode === 1) delta *= 16;
    if (e.deltaMode === 2) delta *= window.innerHeight || 800;
    if (Math.abs(delta) < 20) return;

    const now = Date.now();
    if (now - lastWheelTurnTs < 260) return;
    lastWheelTurnTs = now;

    e.preventDefault();
    if (delta > 0 && currentPage < layout.pages - 1) {
      goToFolderPage(currentPage + 1);
    } else if (delta < 0 && currentPage > 0) {
      goToFolderPage(currentPage - 1);
    }
  }

  function handleKeyDown(e) {
    if (!isOpen()) return;
    if (isHigherOverlayOpen()) return;

    const active = document.activeElement;
    const inTextInput =
      active &&
      (active.tagName === "INPUT" ||
        active.tagName === "TEXTAREA" ||
        active.isContentEditable);

    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (inTextInput && typeof active.blur === "function") {
        active.blur();
      }
      closeFolder();
      return;
    }

    if (inTextInput) return;

    if (e.key === "ArrowRight") {
      const folder = findFolderById(currentFolderId);
      const layout = folder ? computeGridLayout((folder.children || []).length) : null;
      if (layout && layout.pages > 1) {
        e.preventDefault();
        goToFolderPage(currentPage + 1);
      }
    } else if (e.key === "ArrowLeft") {
      const folder = findFolderById(currentFolderId);
      const layout = folder ? computeGridLayout((folder.children || []).length) : null;
      if (layout && layout.pages > 1) {
        e.preventDefault();
        goToFolderPage(currentPage - 1);
      }
    }
  }

  function handleStoreItemsChanged() {
    if (!openState || closingState || !currentFolderId) return;
    const folder = findFolderById(currentFolderId);
    if (!folder) {
      closeFolder();
      return;
    }
    renderFolderPage(folder, currentPage, 0);
  }

  function bindBackdropExtract(backdrop) {
    if (!backdrop) return;
    backdrop.addEventListener("dragover", (e) => {
      if (!dragState.active || !dragState.sourceFolderId) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      backdrop.classList.add("is-extract-target");
    });
    backdrop.addEventListener("dragleave", (e) => {
      if (!e.relatedTarget || e.relatedTarget !== backdrop) {
        backdrop.classList.remove("is-extract-target");
      }
    });
    backdrop.addEventListener("drop", (e) => {
      if (!dragState.active || !dragState.sourceFolderId) return;
      e.preventDefault();
      e.stopPropagation();
      const folderId = dragState.sourceFolderId;
      const itemId = dragState.itemId;
      resetDragState();
      moveOutOfFolder(folderId, itemId);
    });
  }

  function init(tileFactory) {
    if (typeof tileFactory === "function") {
      renderTileFn = tileFactory;
    }
    if (!hasDocument() || initialized) return;
    initialized = true;

    const els = getEls();
    if (els.backdrop) {
      els.backdrop.addEventListener("click", () => {
        const now = typeof performance !== "undefined" ? performance.now() : Date.now();
        if (now - openedAt < 200) return;
        closeFolder();
      });
      bindBackdropExtract(els.backdrop);
    }
    if (els.closeBtn) {
      els.closeBtn.addEventListener("click", closeFolder);
    }
    if (els.titleInput) {
      els.titleInput.addEventListener("input", () => handleTitleCommit(false));
      els.titleInput.addEventListener("change", () => handleTitleCommit(true));
      els.titleInput.addEventListener("blur", () => handleTitleCommit(true));
      els.titleInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          handleTitleCommit(true);
          els.titleInput.blur();
        }
      });
    }
    if (els.pagePrev) {
      els.pagePrev.addEventListener("click", () => goToFolderPage(currentPage - 1));
    }
    if (els.pageNext) {
      els.pageNext.addEventListener("click", () => goToFolderPage(currentPage + 1));
    }
    if (els.stage) {
      els.stage.addEventListener("wheel", handleStageWheel, { passive: false });
    }

    document.addEventListener("keydown", handleKeyDown);

    if (global.PrismStore && typeof global.PrismStore.on === "function") {
      global.PrismStore.on("items-changed", handleStoreItemsChanged);
      global.PrismStore.on("items", handleStoreItemsChanged);
    }
  }

  const PrismFolders = {
    init,
    openFolder,
    closeFolder,
    isOpen,
    computeGridLayout,
    attachDragToFolder,
    // Helpful utility actions for context menus & integrations
    moveOutOfFolder,
    moveIntoFolder,
    mergeIntoNewFolder,
  };

  global.PrismFolders = PrismFolders;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = PrismFolders;
  }
})(typeof window !== "undefined" ? window : globalThis);
