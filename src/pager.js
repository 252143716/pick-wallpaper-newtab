/**
 * PrismPager — Signature Effect #4: Seamless 3-page spatial paging
 * (Page 0: 日常桌面, Page 1: 快捷中心, Page 2: 壁纸中心)
 * with lazy mounting, scroll-container wheel arbitration, debounced
 * cooldown, keyboard shortcuts, and untouched live wallpaper backdrop.
 *
 * Exports: window.PrismPager
 */
(function (global) {
  "use strict";

  const PAGE_IDS = ["pageDesktop", "pageQuickHub", "pageWallpaperCenter"];
  const PAGE_COUNT = PAGE_IDS.length;
  const WHEEL_THRESHOLD = 24;
  const WHEEL_COOLDOWN_MS = 420;

  let initialized = false;
  let currentPage = 0;
  let wheelEnabled = true;
  let lastFlipTs = 0;
  let outsideDownEligible = false;
  const listeners = new Set();

  const FRAME_INSIDE_SELECTOR = [
    ".quick-hub-shell",
    ".wp-center-shell",
    ".wp-shell",
    ".wp-center",
    ".wp-tuning-drawer",
    ".wp-preview-bar",
    ".wp-ws-modal",
    ".wp-import-panel",
    "#searchCapsuleHost",
    "#pagerNav",
    "#folderStage",
    "#settingsDrawer",
    "#musicModal",
    "#weatherModal",
    "#itemDialog",
    "#removeDialog",
    "#contextMenu",
    ".video-timeline",
    "#exitWallpaper"
  ].join(", ");

  function hasDocument() {
    return typeof document !== "undefined" && typeof window !== "undefined";
  }

  function getPageElements() {
    if (!hasDocument()) return [];
    return PAGE_IDS.map((id) => document.getElementById(id));
  }

  function readWheelSettingFromStore() {
    const val = global.PrismStore && global.PrismStore.settings && global.PrismStore.settings.wheelPaging;
    if (typeof val === "boolean") return val;
    return wheelEnabled;
  }

  function updateWheelBadgeUI() {
    if (!hasDocument()) return;
    const badge = document.getElementById("pagerWheelBadge");
    if (!badge) return;
    badge.classList.toggle("is-disabled", !wheelEnabled);
    badge.classList.toggle("is-locked", !wheelEnabled);
    badge.setAttribute("aria-pressed", String(wheelEnabled));
    badge.title = wheelEnabled ? "滚轮翻页已开启（点击锁定）" : "滚轮翻页已锁定（点击开启）";
    const labelEl = badge.querySelector("[data-wheel-label]");
    if (labelEl) {
      labelEl.textContent = wheelEnabled ? "滚轮翻页" : "滚轮已锁";
    } else if (!badge.querySelector("svg")) {
      badge.textContent = wheelEnabled ? "滚轮翻页" : "滚轮已锁";
    }
  }

  function updateNavUI() {
    if (!hasDocument()) return;
    const nav = document.getElementById("pagerNav");
    if (!nav) return;
    const buttons = nav.querySelectorAll("[data-page-target]");
    for (let i = 0; i < buttons.length; i++) {
      const btn = buttons[i];
      const target = Number(btn.dataset.pageTarget);
      const active = target === currentPage;
      btn.classList.toggle("is-active", active);
      if (active) {
        btn.setAttribute("aria-current", "page");
      } else {
        btn.removeAttribute("aria-current");
      }
    }
  }

  function applyPageClasses() {
    if (!hasDocument()) return;
    const pages = getPageElements();
    for (let i = 0; i < pages.length; i++) {
      const pageEl = pages[i];
      if (!pageEl) continue;
      pageEl.classList.toggle("is-active", i === currentPage);
      pageEl.classList.toggle("is-prev", i < currentPage);
      pageEl.classList.toggle("is-next", i > currentPage);
      pageEl.setAttribute("aria-hidden", i === currentPage ? "false" : "true");
    }
    if (document.documentElement) {
      document.documentElement.dataset.activePage = String(currentPage);
    }
    updateNavUI();
  }

  function triggerLazyMount(pageIndex) {
    if (pageIndex === 1) {
      if (global.PrismQuickHub && typeof global.PrismQuickHub.ensureMounted === "function") {
        global.PrismQuickHub.ensureMounted();
      }
    } else if (pageIndex === 2) {
      if (global.PrismWallpaperCenter && typeof global.PrismWallpaperCenter.ensureMounted === "function") {
        global.PrismWallpaperCenter.ensureMounted();
      }
    }
  }

  function goTo(pageIndex) {
    const idx = Math.max(0, Math.min(PAGE_COUNT - 1, Math.floor(Number(pageIndex) || 0)));
    const prev = currentPage;
    currentPage = idx;

    // Lazy-mount target page on entry before/during transition
    triggerLazyMount(idx);
    applyPageClasses();

    if (idx !== prev) {
      for (const fn of listeners) {
        try {
          fn(idx, prev);
        } catch (err) {
          console.error("[PrismPager] onChange listener error:", err);
        }
      }
      if (global.PrismStore && typeof global.PrismStore.emit === "function") {
        global.PrismStore.emit("page-changed", { page: idx, prev });
      }
    }
    return currentPage;
  }

  function next() {
    if (currentPage >= PAGE_COUNT - 1) return currentPage;
    return goTo(currentPage + 1);
  }

  function prev() {
    if (currentPage <= 0) return currentPage;
    return goTo(currentPage - 1);
  }

  function getCurrentPage() {
    return currentPage;
  }

  function setWheelEnabled(bool) {
    wheelEnabled = Boolean(bool);
    updateWheelBadgeUI();
  }

  function onChange(fn) {
    if (typeof fn !== "function") return function noop() {};
    listeners.add(fn);
    return function unsubscribe() {
      listeners.delete(fn);
    };
  }

  // ---- Overlay / Mode / Scroll Arbitration Guards ----

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    if (el.hidden || el.getAttribute("aria-hidden") === "true") return false;
    if (typeof el.closest === "function" && el.closest('[hidden], [aria-hidden="true"]')) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    if (parseFloat(style.opacity) === 0 && !el.classList.contains("is-open")) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;
    return true;
  }

  function isDrawerVisible(el) {
    if (!el || !el.isConnected) return false;
    if (el.classList.contains("is-open")) return true;
    if (el.hidden || el.getAttribute("aria-hidden") === "true") return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    // Slide-out drawers that stay in DOM without [hidden] usually hide via pointer-events:none or off-screen transform
    if (style.pointerEvents === "none") return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.left < (window.innerWidth || 1440);
  }

  function isPagingBlockedByState() {
    if (!hasDocument()) return true;
    if (global.PrismFolders && typeof global.PrismFolders.isOpen === "function" && global.PrismFolders.isOpen()) {
      return true;
    }
    const body = document.body;
    const root = document.documentElement;
    if (body) {
      if (
        body.classList.contains("is-folder-open") ||
        body.classList.contains("is-immersive") ||
        body.classList.contains("is-dragging-tile") ||
        body.classList.contains("is-dragging-widget") ||
        body.classList.contains("is-resizing-widget")
      ) {
        return true;
      }
    }
    if (root && root.dataset && root.dataset.layoutMode === "classic") {
      return true;
    }

    // Check modals, dialogs, context menus, and dropdown popovers
    const modalSelectors = [
      "#folderStage",
      "#musicModal",
      "#weatherModal",
      "#itemDialog",
      "#removeDialog",
      "#contextMenu",
      "#searchSuggest",
      ".wp-ws-modal",
      ".wp-import-popover",
      "dialog[open]",
      '[role="dialog"]',
    ];
    for (let i = 0; i < modalSelectors.length; i++) {
      const nodes = document.querySelectorAll(modalSelectors[i]);
      for (let j = 0; j < nodes.length; j++) {
        if (isElementVisible(nodes[j])) return true;
      }
    }

    // Check side drawers
    const drawerSelectors = ["#settingsDrawer", "#wpTuningDrawer"];
    for (let i = 0; i < drawerSelectors.length; i++) {
      const drawer = document.querySelector(drawerSelectors[i]);
      if (isDrawerVisible(drawer)) return true;
    }

    return false;
  }

  function getEventPath(e) {
    if (typeof e.composedPath === "function") {
      return e.composedPath();
    }
    const path = [];
    let node = e.target;
    while (node) {
      path.push(node);
      node = node.parentNode;
    }
    return path;
  }

  /**
   * Walks composedPath from wheel target up to `.prism-page`.
   * If any scrollable ancestor still has vertical scroll room in the wheel direction,
   * returns true so the container scrolls naturally without flipping desktop pages.
   */
  function hasScrollableRoom(e, deltaY) {
    const path = getEventPath(e);
    for (let i = 0; i < path.length; i++) {
      const el = path[i];
      if (!el || el.nodeType !== 1) continue;
      if (el === document.body || el === document.documentElement) break;

      const style = window.getComputedStyle(el);
      const overflowY = style.overflowY;
      const canScroll = overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay";
      if (canScroll && el.scrollHeight > el.clientHeight + 2) {
        if (deltaY > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 2) {
          return true;
        }
        if (deltaY < 0 && el.scrollTop > 2) {
          return true;
        }
      }

      if (el.classList && el.classList.contains("prism-page")) {
        break;
      }
    }
    return false;
  }

  function handleWheel(e) {
    // Respect live setting in PrismStore as well as setWheelEnabled()
    const storeSetting =
      global.PrismStore && global.PrismStore.settings
        ? global.PrismStore.settings.wheelPaging
        : undefined;
    if (!wheelEnabled || storeSetting === false) return;

    // Ignore zoom gestures and predominantly horizontal trackpad scrolls
    if (e.ctrlKey || e.metaKey) return;
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;

    if (isPagingBlockedByState()) return;

    let deltaY = e.deltaY;
    if (e.deltaMode === 1) deltaY *= 16;
    else if (e.deltaMode === 2) deltaY *= window.innerHeight || 900;

    if (Math.abs(deltaY) < WHEEL_THRESHOLD) return;
    if (hasScrollableRoom(e, deltaY)) return;

    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (now - lastFlipTs < WHEEL_COOLDOWN_MS) return;

    const targetPage = deltaY > 0
      ? Math.min(PAGE_COUNT - 1, currentPage + 1)
      : Math.max(0, currentPage - 1);

    if (targetPage !== currentPage) {
      lastFlipTs = now;
      goTo(targetPage);
    }
  }

  function isEditableElement(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (el.isContentEditable) return true;
    return false;
  }

  function handleKeyDown(e) {
    if (isEditableElement(e.target) || isEditableElement(document.activeElement)) return;
    if (isPagingBlockedByState()) return;

    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      if (e.key === "1") {
        e.preventDefault();
        goTo(0);
        return;
      }
      if (e.key === "2") {
        e.preventDefault();
        goTo(1);
        return;
      }
      if (e.key === "3") {
        e.preventDefault();
        goTo(2);
        return;
      }
    }

    if (!e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      if (e.key === "PageDown") {
        e.preventDefault();
        next();
      } else if (e.key === "PageUp") {
        e.preventDefault();
        prev();
      } else if (e.key === "Escape" && currentPage > 0) {
        const wpPage = document.getElementById("pageWallpaperCenter");
        if (wpPage && wpPage.classList.contains("is-previewing")) return;
        e.preventDefault();
        goTo(0);
      }
    }
  }

  function isOutsidePageFrame(target) {
    if (!target || target.nodeType !== 1) return false;
    const wpPage = document.getElementById("pageWallpaperCenter");
    if (wpPage && wpPage.classList.contains("is-previewing")) return false;
    return !target.closest(FRAME_INSIDE_SELECTOR);
  }

  function handleOutsidePointerDown(e) {
    if (currentPage <= 0 || e.button !== 0 || isPagingBlockedByState()) {
      outsideDownEligible = false;
      return;
    }
    outsideDownEligible = isOutsidePageFrame(e.target);
  }

  function handleOutsideClick(e) {
    const eligible = outsideDownEligible;
    outsideDownEligible = false;
    if (!eligible || currentPage <= 0 || e.button !== 0 || isPagingBlockedByState()) return;
    if (!isOutsidePageFrame(e.target)) return;
    goTo(0);
  }

  function handleNavClick(e) {
    const btn = e.target && e.target.closest ? e.target.closest("[data-page-target]") : null;
    if (!btn) return;
    const target = Number(btn.dataset.pageTarget);
    if (Number.isFinite(target)) {
      goTo(target);
    }
  }

  function handleWheelBadgeClick() {
    const nextVal = !wheelEnabled;
    if (global.PrismStore && typeof global.PrismStore.updateSettings === "function") {
      global.PrismStore.updateSettings({ wheelPaging: nextVal });
    } else if (global.PrismStore && global.PrismStore.settings) {
      global.PrismStore.settings.wheelPaging = nextVal;
      if (typeof global.PrismStore.saveSettings === "function") {
        global.PrismStore.saveSettings();
      }
      setWheelEnabled(nextVal);
    } else {
      setWheelEnabled(nextVal);
    }
  }

  function syncSettingsFromStore() {
    setWheelEnabled(readWheelSettingFromStore());
  }

  function init() {
    if (!hasDocument()) return;
    wheelEnabled = readWheelSettingFromStore();
    applyPageClasses();
    updateWheelBadgeUI();

    if (initialized) return;
    initialized = true;

    window.addEventListener("wheel", handleWheel, { passive: true });
    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handleOutsidePointerDown, true);
    document.addEventListener("click", handleOutsideClick);

    const nav = document.getElementById("pagerNav");
    if (nav) {
      nav.addEventListener("click", handleNavClick);
    }
    const badge = document.getElementById("pagerWheelBadge");
    if (badge) {
      badge.addEventListener("click", handleWheelBadgeClick);
    }

    if (global.PrismStore && typeof global.PrismStore.on === "function") {
      global.PrismStore.on("settings-changed", syncSettingsFromStore);
      global.PrismStore.on("settings", syncSettingsFromStore);
    }
  }

  const PrismPager = {
    init,
    goTo,
    next,
    prev,
    getCurrentPage,
    setWheelEnabled,
    onChange,
  };

  global.PrismPager = PrismPager;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = PrismPager;
  }
})(typeof window !== "undefined" ? window : globalThis);
