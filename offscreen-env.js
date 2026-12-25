"use strict";

(() => {
  // 1. 修复 chrome-extension:// 协议下 CacheStorage 不接受相对路径
  if (typeof Cache !== "undefined" && location.protocol === "chrome-extension:") {
    const normalizeCacheRequest = (request) => (
      typeof request === "string" && !/^https?:/i.test(request)
        ? `https://prism-cache.local/${request.replace(/^\/+/, "")}`
        : request
    );
    const origMatch = Cache.prototype.match;
    const origPut = Cache.prototype.put;
    Cache.prototype.match = function (request, options) {
      return origMatch.call(this, normalizeCacheRequest(request), options);
    };
    Cache.prototype.put = function (request, response) {
      return origPut.call(this, normalizeCacheRequest(request), response);
    };
  }

  // 2. 模拟前台新标签页视口尺寸与可见性，避免离屏文档 clientWidth 为 0 或被隐藏态挂起
  let savedViewport = null;
  try { savedViewport = JSON.parse(localStorage.getItem("prism-viewport") || "null"); } catch { savedViewport = null; }
  const vp = {
    w: Math.max(320, Number(savedViewport?.w) || 1976),
    h: Math.max(240, Number(savedViewport?.h) || 1136),
    dpr: Math.max(0.5, Math.min(3, Number(savedViewport?.dpr) || 1.25))
  };
  window.__PICK_VP__ = vp;

  try {
    Object.defineProperty(document, "hidden", { get: () => false, configurable: true });
    Object.defineProperty(document, "visibilityState", { get: () => "visible", configurable: true });
    Object.defineProperty(window, "innerWidth", { get: () => vp.w, configurable: true });
    Object.defineProperty(window, "innerHeight", { get: () => vp.h, configurable: true });
    Object.defineProperty(window, "devicePixelRatio", { get: () => vp.dpr, configurable: true });
  } catch { /* 忽略只读属性异常 */ }

  const isStageElement = (element) => (
    element && (
      element.id === "offscreenEngine" ||
      (element.tagName === "CANVAS" && element.hasAttribute("data-webwallgl"))
    )
  );
  const origClientWidth = Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth")?.get;
  const origClientHeight = Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight")?.get;
  const origGetBCR = Element.prototype.getBoundingClientRect;
  if (origClientWidth && origClientHeight) {
    Object.defineProperty(Element.prototype, "clientWidth", {
      get() { return isStageElement(this) ? vp.w : origClientWidth.call(this); },
      configurable: true
    });
    Object.defineProperty(Element.prototype, "clientHeight", {
      get() { return isStageElement(this) ? vp.h : origClientHeight.call(this); },
      configurable: true
    });
  }
  Element.prototype.getBoundingClientRect = function () {
    if (isStageElement(this)) return new DOMRect(0, 0, vp.w, vp.h);
    return origGetBCR.call(this);
  };

  // 3. 由前台可见标签页 VSync 脉冲驱动的 requestAnimationFrame 调度器
  let nextRafId = 1;
  const rafQueue = new Map();
  let fallbackTimer = null;
  window.__PICK_SELF_PUMP__ = true;

  function armFallbackPump() {
    if (fallbackTimer !== null || !rafQueue.size || !window.__PICK_SELF_PUMP__) return;
    fallbackTimer = setTimeout(() => {
      fallbackTimer = null;
      if (window.__PICK_SELF_PUMP__) flushOffscreenRaf(performance.now());
    }, 16);
  }

  function flushOffscreenRaf(timestamp = performance.now()) {
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    if (!rafQueue.size) return;
    const callbacks = [...rafQueue.values()];
    rafQueue.clear();
    for (const callback of callbacks) {
      try { callback(timestamp); } catch (error) { console.error("Offscreen rAF callback error:", error); }
    }
    Promise.resolve().then(() => {
      armFallbackPump();
    });
  }

  window.requestAnimationFrame = (callback) => {
    const id = nextRafId++;
    rafQueue.set(id, callback);
    queueMicrotask(() => { window.__PICK_AFTER_TICK__?.(performance.now()); });
    armFallbackPump();
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    rafQueue.delete(id);
  };
  window.__flushOffscreenRaf__ = flushOffscreenRaf;
  window.__armOffscreenPump__ = armFallbackPump;
})();
