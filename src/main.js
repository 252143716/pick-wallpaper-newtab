"use strict";

(() => {
  function isEditableTarget(el) {
    if (!el) return false;
    const tag = (el.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    return Boolean(el.isContentEditable);
  }

  function hasOpenOverlay() {
    const ids = ["itemDialog", "musicModal", "weatherModal", "settingsDrawer", "contextMenu"];
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el && !el.hidden) return true;
    }
    const removeDialog = document.getElementById("removeDialog");
    if (removeDialog && removeDialog.open) return true;
    if (window.PrismFolders?.isOpen?.()) return true;
    return false;
  }

  function bindGlobalShortcuts() {
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        // Priority cascade: modal -> context menu -> drawer -> folder -> immersive -> edit mode
        const itemDialog = document.getElementById("itemDialog");
        if (itemDialog && !itemDialog.hidden) {
          e.preventDefault();
          e.stopPropagation();
          window.PrismDesktop?.closeItemDialog?.();
          return;
        }
        const musicModal = document.getElementById("musicModal");
        if (musicModal && !musicModal.hidden) {
          e.preventDefault();
          e.stopPropagation();
          window.PrismWidgets?.closeMusicModal?.();
          return;
        }
        const weatherModal = document.getElementById("weatherModal");
        if (weatherModal && !weatherModal.hidden) {
          e.preventDefault();
          e.stopPropagation();
          window.PrismWidgets?.closeWeatherModal?.();
          return;
        }
        const removeDialog = document.getElementById("removeDialog");
        if (removeDialog && removeDialog.open) {
          e.stopPropagation();
          removeDialog.close();
          return;
        }
        const contextMenu = document.getElementById("contextMenu");
        if (contextMenu && !contextMenu.hidden) {
          e.preventDefault();
          e.stopPropagation();
          window.PrismDesktop?.closeContextMenu?.();
          return;
        }
        const settingsDrawer = document.getElementById("settingsDrawer");
        if (settingsDrawer && !settingsDrawer.hidden) {
          e.preventDefault();
          e.stopPropagation();
          window.PrismDesktop?.closeSettingsDrawer?.();
          return;
        }
        if (window.PrismFolders?.isOpen?.()) {
          e.preventDefault();
          e.stopPropagation();
          window.PrismFolders.closeFolder();
          return;
        }
        if (document.body.classList.contains("is-immersive")) {
          e.preventDefault();
          e.stopPropagation();
          window.PrismWidgets?.toggleImmersive?.(false);
          return;
        }
        if (window.PrismDesktop?.isEditMode?.()) {
          e.preventDefault();
          e.stopPropagation();
          window.PrismDesktop.toggleEditMode(false);
        }
        return;
      }

      // "/" shortcut focuses search capsule when not typing and no modal is open
      if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (isEditableTarget(document.activeElement) || hasOpenOverlay()) return;
        if (document.documentElement.dataset.layoutMode === "classic") {
          e.preventDefault();
          document.querySelector("[data-classic-search-input]")?.focus();
          return;
        }
        e.preventDefault();
        window.PrismSearch?.focus?.();
      }
    }, true);

    // Blank-area double-click toggles pure wallpaper immersive mode
    document.addEventListener("dblclick", (e) => {
      if (window.PrismDesktop?.isEditMode?.()) return;
      if (hasOpenOverlay()) return;
      if (window.PrismPager?.getCurrentPage?.() > 0 && !document.body.classList.contains("is-immersive")) return;
      if (e.target.closest(
        ".glass-widget, .prism-tile, #searchCapsule, #pagerNav, #folderStage, #folderPanel, #settingsDrawer, #musicModal, #weatherModal, #itemDialog, #contextMenu, .classic-topbar, .classic-search, .classic-bookmarks, .video-timeline, button, a, input, textarea"
      )) {
        return;
      }
      window.PrismWidgets?.toggleImmersive?.();
    });
  }

  function bootstrap() {
    // 1. Immediately apply theme vars (0ms, zero startup animations)
    window.PrismStore?.applyThemeVars?.();

    // 2. Sync layout mode without flashing
    const savedLayout = window.PrismStore?.settings?.layoutMode || "prism";
    window.PrismDesktop?.setLayoutMode?.(savedLayout, { silent: true });

    // 3. Initialize core interactive engines & Page 1 desktop modules
    window.PrismPhysics?.init?.();
    window.PrismFolders?.init?.((item, opts) => window.PrismDesktop.createTileSlot(item, opts));
    window.PrismDesktop?.init?.();
    window.PrismSearch?.init?.();
    window.PrismWidgets?.init?.();
    window.PrismPager?.init?.();

    // Shared toast convenience alias
    window.PrismToast = (msg, duration) => window.PrismDesktop?.showToast?.(msg, duration);

    // 4. Immediately boot live wallpaper engine (0ms poster -> GPU VideoFrame mirror, never re-init on page flip)
    window.PrismWallpaper?.init?.();

    // 5. Global keyboard shortcuts & blank-area double-click immersive toggle
    bindGlobalShortcuts();

    // 6. Idle background Steam bridge discovery (non-blocking if not already connected)
    const scheduleIdle = window.requestIdleCallback || ((cb) => setTimeout(cb, 350));
    scheduleIdle(() => {
      if (typeof window.PrismWallpaper?.connectSteam === "function" && !window.PrismWallpaper.isBridgeConnected?.()) {
        window.PrismWallpaper.connectSteam({ silent: true });
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootstrap, { once: true });
  } else {
    bootstrap();
  }
})();
