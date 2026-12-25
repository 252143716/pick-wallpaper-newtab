/**
 * PrismPhysics — Signature Effect #1: GPU-composited 3D perspective tilt,
 * magnetic proximity pull, icon/glass parallax depth, specular edge highlight,
 * smart right-edge expansion awareness, and zero-CPU idle auto-sleep.
 *
 * Exports: window.PrismPhysics
 */
(function (global) {
  "use strict";

  const DEFAULTS = {
    maxTilt: 8,          // ±8 deg
    maxFollow: 10,       // ±10 px (icon layer full displacement)
    glassFactor: 0.55,   // glass layer receives 0.55x of icon follow
    radius: 150,         // 150 px magnetic proximity radius around tile center
    hoverScale: 1.15,    // scale when cursor directly over tile
    pressScale: 0.94,    // scale when pointer pressed on tile
    edgeMargin: 125,     // right-edge clearance before expanding leftward
    // Frame-normalized (60Hz) damped spring constants:
    // omega_n = sqrt(0.16) = 0.40/frame, zeta = 0.72 / (2 * 0.40) = 0.90
    // Settles cleanly within |delta| < 0.01 && |vel| < 0.01 in ~350ms (~21 frames at 60Hz)
    stiffness: 0.16,
    damping: 0.72,
    maxDt: 0.032,        // clamp dt <= 32ms for frame-rate independence
    posEps: 0.01,        // settle threshold for deg / px
    scaleEps: 0.001,     // settle threshold for scale
    uvEps: 0.002,        // settle threshold for normalized specular UV (0..1)
    velEps: 0.01,        // settle threshold for per-frame velocity
  };

  function clamp(val, min, max) {
    return val < min ? min : val > max ? max : val;
  }

  function normalizeRect(rect) {
    if (!rect) return null;
    const left = typeof rect.left === "number" ? rect.left : (typeof rect.x === "number" ? rect.x : 0);
    const top = typeof rect.top === "number" ? rect.top : (typeof rect.y === "number" ? rect.y : 0);
    const width = typeof rect.width === "number" ? rect.width : Math.max(0, (rect.right || 0) - left);
    const height = typeof rect.height === "number" ? rect.height : Math.max(0, (rect.bottom || 0) - top);
    return {
      left,
      top,
      width,
      height,
      right: typeof rect.right === "number" ? rect.right : left + width,
      bottom: typeof rect.bottom === "number" ? rect.bottom : top + height,
    };
  }

  /**
   * Pure target solver (exported for deterministic unit testing).
   *
   * @param {DOMRect|{left:number,top:number,width:number,height:number}} rawRect
   * @param {{x:number,y:number,active?:boolean,pressed?:boolean,isOver?:boolean}|null} pointer
   * @param {{strength?:number,maxTilt?:number,maxFollow?:number,glassFactor?:number,radius?:number,hoverScale?:number,pressScale?:number,pressed?:boolean}} [opts]
   */
  function computeTargets(rawRect, pointer, opts) {
    const cfg = opts || {};
    const maxTilt = typeof cfg.maxTilt === "number" ? cfg.maxTilt : DEFAULTS.maxTilt;
    const maxFollow = typeof cfg.maxFollow === "number" ? cfg.maxFollow : DEFAULTS.maxFollow;
    const glassFactor = typeof cfg.glassFactor === "number" ? cfg.glassFactor : DEFAULTS.glassFactor;
    const radius = typeof cfg.radius === "number" ? cfg.radius : DEFAULTS.radius;
    const hoverScale = typeof cfg.hoverScale === "number" ? cfg.hoverScale : DEFAULTS.hoverScale;
    const pressScale = typeof cfg.pressScale === "number" ? cfg.pressScale : DEFAULTS.pressScale;
    const rawStrength = typeof cfg.strength === "number" ? cfg.strength : 1;
    const strength = clamp(Number.isFinite(rawStrength) ? rawStrength : 1, 0, 1.5);

    const rest = {
      rx: 0,
      ry: 0,
      tx: 0,
      ty: 0,
      itx: 0,
      ity: 0,
      gtx: 0,
      gty: 0,
      glassTx: 0,
      glassTy: 0,
      iconTx: 0,
      iconTy: 0,
      parallaxRatio: glassFactor,
      scale: 1,
      mx: 50,
      my: 50,
      hovered: false,
      nearby: false,
      influence: 0,
    };

    const rect = normalizeRect(rawRect);
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      return rest;
    }
    if (!pointer || pointer.active === false || !Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) {
      return rest;
    }

    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    const dx = pointer.x - cx;
    const dy = pointer.y - cy;
    const dist = Math.hypot(dx, dy);

    const isInsideBox =
      pointer.x >= rect.left &&
      pointer.x <= rect.right &&
      pointer.y >= rect.top &&
      pointer.y <= rect.bottom;
    const hovered = pointer.isOver !== undefined ? Boolean(pointer.isOver) : isInsideBox;
    const pressed = Boolean(cfg.pressed || pointer.pressed);

    if (hovered) {
      const halfW = Math.max(rect.width * 0.5, 1);
      const halfH = Math.max(rect.height * 0.5, 1);
      const nx = clamp(dx / halfW, -1, 1);
      const ny = clamp(dy / halfH, -1, 1);

      const ry = clamp(nx * maxTilt * strength, -maxTilt, maxTilt);
      const rx = clamp(-ny * maxTilt * strength, -maxTilt, maxTilt);

      const iconTx = clamp(nx * maxFollow * strength, -maxFollow, maxFollow);
      const iconTy = clamp(ny * maxFollow * strength, -maxFollow, maxFollow);
      const glassTx = clamp(iconTx * glassFactor, -maxFollow, maxFollow);
      const glassTy = clamp(iconTy * glassFactor, -maxFollow, maxFollow);

      const mx = clamp(((pointer.x - rect.left) / Math.max(rect.width, 1)) * 100, 0, 100);
      const my = clamp(((pointer.y - rect.top) / Math.max(rect.height, 1)) * 100, 0, 100);
      const scale = pressed ? pressScale : hoverScale;

      return {
        rx,
        ry,
        tx: glassTx,
        ty: glassTy,
        itx: iconTx,
        ity: iconTy,
        gtx: glassTx,
        gty: glassTy,
        glassTx,
        glassTy,
        iconTx,
        iconTy,
        parallaxRatio: glassFactor,
        scale,
        mx,
        my,
        hovered: true,
        nearby: false,
        influence: 1,
      };
    }

    if (dist < radius && radius > 0) {
      const t = clamp(1 - dist / radius, 0, 1);
      // Smoothstep magnetic falloff so nearby tiles gently lean toward cursor before direct hover
      const falloff = t * t * (3 - 2 * t);
      const ux = dist > 0.0001 ? dx / dist : 0;
      const uy = dist > 0.0001 ? dy / dist : 0;

      const tiltFactor = 0.52 * falloff;
      const followFactor = 0.58 * falloff;

      const ry = clamp(ux * maxTilt * tiltFactor * strength, -maxTilt, maxTilt);
      const rx = clamp(-uy * maxTilt * tiltFactor * strength, -maxTilt, maxTilt);

      const iconTx = clamp(ux * maxFollow * followFactor * strength, -maxFollow, maxFollow);
      const iconTy = clamp(uy * maxFollow * followFactor * strength, -maxFollow, maxFollow);
      const glassTx = clamp(iconTx * glassFactor, -maxFollow, maxFollow);
      const glassTy = clamp(iconTy * glassFactor, -maxFollow, maxFollow);

      const mx = clamp(50 + ux * 50, 0, 100);
      const my = clamp(50 + uy * 50, 0, 100);
      const scale = 1 + 0.03 * falloff;

      return {
        rx,
        ry,
        tx: glassTx,
        ty: glassTy,
        itx: iconTx,
        ity: iconTy,
        gtx: glassTx,
        gty: glassTy,
        glassTx,
        glassTy,
        iconTx,
        iconTy,
        parallaxRatio: glassFactor,
        scale,
        mx,
        my,
        hovered: false,
        nearby: true,
        influence: falloff,
      };
    }

    return rest;
  }

  function createTileState(el) {
    return {
      el,
      slotEl: null,
      cachedSlotRect: null,
      cachedRectVer: -1,
      rx: 0, vrx: 0,
      ry: 0, vry: 0,
      tx: 0, vtx: 0,
      ty: 0, vty: 0,
      itx: 0, vitx: 0,
      ity: 0, vity: 0,
      scale: 1, vscale: 0,
      mx: 0.5, vmx: 0,   // normalized 0..1 specular UV so velocity scales with spring
      my: 0.5, vmy: 0,
      hovered: false,
      nearby: false,
      dirty: false,
      atRest: true,
      prevCss: null,
    };
  }

  function stepSpring(val, vel, target, dt, eps) {
    const delta = target - val;
    if (Math.abs(delta) < eps && Math.abs(vel) < DEFAULTS.velEps) {
      return [target, 0, false];
    }
    // Convert clamped dt (seconds, <= 0.032) into frame-normalized 60Hz steps
    const step = dt * 60;
    const substeps = step > 1.1 ? 2 : 1;
    const h = step / substeps;
    let x = val;
    let v = vel;
    for (let i = 0; i < substeps; i++) {
      const a = DEFAULTS.stiffness * (target - x) - DEFAULTS.damping * v;
      v += a * h;
      x += v * h;
    }
    if (Math.abs(target - x) < eps && Math.abs(v) < DEFAULTS.velEps) {
      return [target, 0, false];
    }
    return [x, v, true];
  }

  // Runtime engine state
  const tiles = new Map(); // HTMLElement -> state
  const pointer = {
    x: -9999,
    y: -9999,
    active: false,
    pressed: false,
  };

  let initialized = false;
  let running = false;
  let rafId = 0;
  let lastFrameTs = 0;
  let strength = 1;
  let enabled = true;
  let pressedTile = null;
  let resizeTimer = 0;
  let rectCacheVersion = 1;

  function invalidateRects() {
    rectCacheVersion++;
  }

  function hasDocument() {
    return typeof document !== "undefined" && typeof window !== "undefined";
  }

  function isLowPerfMode() {
    if (!hasDocument()) return false;
    const storePerf = global.PrismStore && global.PrismStore.settings && global.PrismStore.settings.perfMode;
    const domPerf = document.documentElement && document.documentElement.dataset && document.documentElement.dataset.perfMode;
    return storePerf === "low" || domPerf === "low";
  }

  function readStrengthFromStore() {
    const val = global.PrismStore && global.PrismStore.settings && global.PrismStore.settings.mouseFollowStrength;
    if (typeof val === "number" && Number.isFinite(val)) {
      return clamp(val, 0, 1.5);
    }
    return strength;
  }

  function resolveSlotEl(el) {
    if (!el || typeof el.closest !== "function") return el;
    return el.closest(".prism-tile-slot") || el;
  }

  function isTileVisibleForPhysics(el) {
    if (!el || !el.isConnected) return false;
    // Skip tiles inside hidden pages or hidden folder stage
    const page = typeof el.closest === "function" ? el.closest(".prism-page") : null;
    if (page && !page.classList.contains("is-active")) return false;
    const folderStage = typeof el.closest === "function" ? el.closest("#folderStage") : null;
    if (folderStage && folderStage.hidden) return false;
    // When folder is open, desktop tiles underneath are faded out & non-interactive
    if (!folderStage && document.body && document.body.classList.contains("is-folder-open")) return false;
    return true;
  }

  function updateEdgeAwareness(el, rect) {
    if (!el || !rect || !hasDocument()) return;
    const vw = window.innerWidth || document.documentElement.clientWidth || 1440;
    const widget = typeof el.closest === "function" ? el.closest(".glass-widget") : null;
    const wRect = widget ? widget.getBoundingClientRect() : null;
    const nearRightViewport = rect.right + DEFAULTS.edgeMargin > vw;
    const inRightHalfAndNearWidget = rect.left > vw * 0.52 && wRect && (rect.right + 115 > wRect.right + 16);
    el.classList.toggle("is-expand-left", Boolean(nearRightViewport || inRightHalfAndNearWidget));
  }

  function applyStateToDOM(s) {
    const style = s.el.style;
    const prev = s.prevCss || (s.prevCss = {});
    const rx = s.rx === 0 ? "0deg" : `${s.rx.toFixed(3)}deg`;
    const ry = s.ry === 0 ? "0deg" : `${s.ry.toFixed(3)}deg`;
    const tx = s.tx === 0 ? "0px" : `${s.tx.toFixed(3)}px`;
    const ty = s.ty === 0 ? "0px" : `${s.ty.toFixed(3)}px`;
    const itx = s.itx === 0 ? "0px" : `${s.itx.toFixed(3)}px`;
    const ity = s.ity === 0 ? "0px" : `${s.ity.toFixed(3)}px`;
    const sc = s.scale === 1 ? "1" : s.scale.toFixed(4);
    const mx = `${(s.mx * 100).toFixed(2)}%`;
    const my = `${(s.my * 100).toFixed(2)}%`;
    if (prev.rx !== rx) { style.setProperty("--rx", rx); prev.rx = rx; }
    if (prev.ry !== ry) { style.setProperty("--ry", ry); prev.ry = ry; }
    if (prev.tx !== tx) { style.setProperty("--tx", tx); prev.tx = tx; }
    if (prev.ty !== ty) { style.setProperty("--ty", ty); prev.ty = ty; }
    if (prev.itx !== itx) { style.setProperty("--itx", itx); prev.itx = itx; }
    if (prev.ity !== ity) { style.setProperty("--ity", ity); prev.ity = ity; }
    if (prev.sc !== sc) { style.setProperty("--scale", sc); prev.sc = sc; }
    if (prev.mx !== mx) { style.setProperty("--mx", mx); prev.mx = mx; }
    if (prev.my !== my) { style.setProperty("--my", my); prev.my = my; }
    if (prev.hovered !== s.hovered) { s.el.classList.toggle("is-hovered", s.hovered); prev.hovered = s.hovered; }
    if (prev.nearby !== s.nearby) { s.el.classList.toggle("is-nearby", s.nearby); prev.nearby = s.nearby; }
  }

  function resetTileImmediate(s) {
    s.rx = 0; s.vrx = 0;
    s.ry = 0; s.vry = 0;
    s.tx = 0; s.vtx = 0;
    s.ty = 0; s.vty = 0;
    s.itx = 0; s.vitx = 0;
    s.ity = 0; s.vity = 0;
    s.scale = 1; s.vscale = 0;
    s.mx = 0.5; s.vmx = 0;
    s.my = 0.5; s.vmy = 0;
    s.hovered = false;
    s.nearby = false;
    s.dirty = false;
    s.atRest = true;
    if (s.el && s.el.isConnected) {
      applyStateToDOM(s);
      s.el.classList.remove("is-pressed");
    }
  }

  function stopLoop() {
    if (rafId && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
    }
    rafId = 0;
    running = false;
    lastFrameTs = 0;
  }

  function wake() {
    if (!hasDocument()) return;
    if (!enabled || isLowPerfMode() || document.hidden) {
      stopLoop();
      return;
    }
    if (tiles.size === 0) {
      stopLoop();
      return;
    }
    if (!running) {
      running = true;
      lastFrameTs = typeof performance !== "undefined" ? performance.now() : Date.now();
      rafId = requestAnimationFrame(tick);
    }
  }

  function tick(now) {
    rafId = 0;
    if (!enabled || isLowPerfMode() || (hasDocument() && document.hidden)) {
      stopLoop();
      return;
    }

    const dt = lastFrameTs > 0
      ? clamp((now - lastFrameTs) / 1000, 0.001, DEFAULTS.maxDt)
      : 0.016;
    lastFrameTs = now;

    // Pass 1: Prune detached elements & batch all DOM geometry reads before any writes
    const activeEntries = [];
    for (const [el, s] of tiles.entries()) {
      if (!el.isConnected) {
        tiles.delete(el);
        continue;
      }
      const visible = isTileVisibleForPhysics(el);
      if (!visible) {
        if (!s.atRest) {
          resetTileImmediate(s);
        }
        continue;
      }
      if (!s.slotEl || !s.slotEl.isConnected) {
        s.slotEl = resolveSlotEl(el);
        s.cachedRectVer = -1;
      }
      // Reuse cached static slot geometry until layout/resize/scroll invalidates it;
      // measure live tile rect only when currently hovered so expanded sheen tracks accurately.
      let slotRect = s.cachedRectVer === rectCacheVersion ? s.cachedSlotRect : null;
      if (!slotRect) {
        slotRect = normalizeRect(s.slotEl.getBoundingClientRect());
        if (!slotRect || slotRect.width <= 0 || slotRect.height <= 0) {
          continue;
        }
        s.cachedSlotRect = slotRect;
        s.cachedRectVer = rectCacheVersion;
      }
      const hitRect = s.hovered ? el.getBoundingClientRect() : slotRect;
      activeEntries.push({ s, slotRect, hitRect });
    }

    let anyMoving = false;

    // Pass 2: Compute spring targets, integrate physics, and batch DOM style writes
    for (let i = 0; i < activeEntries.length; i++) {
      const { s, slotRect, hitRect } = activeEntries[i];
      const isPressed = pointer.pressed && pressedTile === s.el;

      const target = computeTargets(hitRect, pointer, {
        strength,
        pressed: isPressed,
      });

      const prevHovered = s.hovered;
      const prevNearby = s.nearby;
      s.hovered = target.hovered;
      s.nearby = target.nearby;

      if (target.hovered || target.nearby) {
        updateEdgeAwareness(s.el, slotRect);
      }

      // Fast skip for already-settled resting tiles outside proximity radius
      if (
        s.atRest &&
        !target.hovered &&
        !target.nearby &&
        !prevHovered &&
        !prevNearby
      ) {
        continue;
      }

      let tileMoving = false;
      let res;

      res = stepSpring(s.rx, s.vrx, target.rx, dt, DEFAULTS.posEps);
      s.rx = res[0]; s.vrx = res[1]; if (res[2]) tileMoving = true;

      res = stepSpring(s.ry, s.vry, target.ry, dt, DEFAULTS.posEps);
      s.ry = res[0]; s.vry = res[1]; if (res[2]) tileMoving = true;

      res = stepSpring(s.tx, s.vtx, target.tx, dt, DEFAULTS.posEps);
      s.tx = res[0]; s.vtx = res[1]; if (res[2]) tileMoving = true;

      res = stepSpring(s.ty, s.vty, target.ty, dt, DEFAULTS.posEps);
      s.ty = res[0]; s.vty = res[1]; if (res[2]) tileMoving = true;

      res = stepSpring(s.itx, s.vitx, target.itx, dt, DEFAULTS.posEps);
      s.itx = res[0]; s.vitx = res[1]; if (res[2]) tileMoving = true;

      res = stepSpring(s.ity, s.vity, target.ity, dt, DEFAULTS.posEps);
      s.ity = res[0]; s.vity = res[1]; if (res[2]) tileMoving = true;

      res = stepSpring(s.scale, s.vscale, target.scale, dt, DEFAULTS.scaleEps);
      s.scale = res[0]; s.vscale = res[1]; if (res[2]) tileMoving = true;

      res = stepSpring(s.mx, s.vmx, target.mx * 0.01, dt, DEFAULTS.uvEps);
      s.mx = res[0]; s.vmx = res[1]; if (res[2]) tileMoving = true;

      res = stepSpring(s.my, s.vmy, target.my * 0.01, dt, DEFAULTS.uvEps);
      s.my = res[0]; s.vmy = res[1]; if (res[2]) tileMoving = true;

      const isRestingNow =
        !tileMoving &&
        !target.hovered &&
        !target.nearby &&
        s.rx === 0 && s.ry === 0 &&
        s.tx === 0 && s.ty === 0 &&
        s.itx === 0 && s.ity === 0 &&
        s.scale === 1;

      s.atRest = isRestingNow;
      applyStateToDOM(s);

      if (tileMoving) {
        anyMoving = true;
      }
    }

    if (anyMoving) {
      rafId = requestAnimationFrame(tick);
    } else {
      // Every tracked tile has cleanly settled -> go completely dormant (0 CPU)
      stopLoop();
    }
  }

  function handlePointerMove(e) {
    if (typeof e.clientX !== "number" || typeof e.clientY !== "number") return;
    if (pointer.active && pointer.x === e.clientX && pointer.y === e.clientY) return;
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    pointer.active = true;
    wake();
  }

  function handlePointerDown(e) {
    if (typeof e.clientX === "number" && typeof e.clientY === "number") {
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.active = true;
    }
    pointer.pressed = true;
    const tile = e.target && typeof e.target.closest === "function"
      ? e.target.closest('.prism-tile[data-prism-3d="1"]')
      : null;
    if (pressedTile && pressedTile !== tile) {
      pressedTile.classList.remove("is-pressed");
    }
    pressedTile = tile && tiles.has(tile) ? tile : null;
    if (pressedTile) {
      pressedTile.classList.add("is-pressed");
    }
    wake();
  }

  function handlePointerUp() {
    pointer.pressed = false;
    if (pressedTile) {
      pressedTile.classList.remove("is-pressed");
      pressedTile = null;
    }
    wake();
  }

  function handlePointerLeaveViewport() {
    pointer.active = false;
    pointer.pressed = false;
    if (pressedTile) {
      pressedTile.classList.remove("is-pressed");
      pressedTile = null;
    }
    wake();
  }

  function handleMouseOut(e) {
    if (!e.relatedTarget) {
      handlePointerLeaveViewport();
    }
  }

  function handleVisibilityChange() {
    if (!hasDocument()) return;
    if (document.hidden) {
      stopLoop();
    }
  }

  function handleResize() {
    if (!hasDocument()) return;
    invalidateRects();
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(refreshAllEdgeAwareness, 120);
  }

  function refreshAllEdgeAwareness() {
    if (!hasDocument()) return;
    invalidateRects();
    for (const [el, s] of tiles.entries()) {
      if (!el.isConnected) {
        tiles.delete(el);
        continue;
      }
      if (!s.slotEl || !s.slotEl.isConnected) {
        s.slotEl = resolveSlotEl(el);
      }
      const rect = normalizeRect(s.slotEl.getBoundingClientRect());
      if (rect && rect.width > 0 && rect.height > 0) {
        s.cachedSlotRect = rect;
        s.cachedRectVer = rectCacheVersion;
        updateEdgeAwareness(el, rect);
      }
    }
  }

  function syncFromStore() {
    strength = readStrengthFromStore();
    const shouldEnable = !isLowPerfMode();
    setEnabled(shouldEnable);
  }

  function register(el) {
    if (!el || el.nodeType !== 1) return;
    if (tiles.has(el)) return;
    const state = createTileState(el);
    state.slotEl = resolveSlotEl(el);
    tiles.set(el, state);
    applyStateToDOM(state);
    if (hasDocument() && el.isConnected) {
      const rect = state.slotEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        updateEdgeAwareness(el, rect);
      }
    }
  }

  function registerContainer(root) {
    if (!root || typeof root.querySelectorAll !== "function") return;
    const found = root.querySelectorAll('.prism-tile[data-prism-3d="1"]');
    for (let i = 0; i < found.length; i++) {
      register(found[i]);
    }
    // Also support if root itself is a 3D tile
    if (typeof root.matches === "function" && root.matches('.prism-tile[data-prism-3d="1"]')) {
      register(root);
    }
  }

  function unregister(el) {
    if (!el) return;
    const state = tiles.get(el);
    if (state) {
      resetTileImmediate(state);
      tiles.delete(el);
    }
    if (pressedTile === el) {
      pressedTile = null;
    }
    if (tiles.size === 0) {
      stopLoop();
    }
  }

  function setStrength(val) {
    const num = Number(val);
    strength = clamp(Number.isFinite(num) ? num : 1, 0, 1.5);
    if (pointer.active) {
      wake();
    }
  }

  function setEnabled(bool) {
    const next = Boolean(bool) && !isLowPerfMode();
    if (enabled === next) {
      if (!next) stopLoop();
      return;
    }
    enabled = next;
    if (!enabled) {
      stopLoop();
      for (const s of tiles.values()) {
        resetTileImmediate(s);
      }
    } else if (pointer.active) {
      wake();
    }
  }

  function isRunning() {
    return running;
  }

  function init() {
    if (!hasDocument()) return;
    strength = readStrengthFromStore();
    enabled = !isLowPerfMode();

    if (!initialized) {
      initialized = true;
      window.addEventListener("pointermove", handlePointerMove, { passive: true });
      window.addEventListener("mousemove", handlePointerMove, { passive: true });
      window.addEventListener("pointerdown", handlePointerDown, { passive: true });
      window.addEventListener("mousedown", handlePointerDown, { passive: true });
      window.addEventListener("pointerup", handlePointerUp, { passive: true });
      window.addEventListener("mouseup", handlePointerUp, { passive: true });
      window.addEventListener("pointercancel", handlePointerUp, { passive: true });
      window.addEventListener("blur", handlePointerLeaveViewport, { passive: true });
      window.addEventListener("mouseout", handleMouseOut, { passive: true });
      document.documentElement.addEventListener("pointerleave", handlePointerLeaveViewport, { passive: true });
      document.documentElement.addEventListener("mouseleave", handlePointerLeaveViewport, { passive: true });
      document.addEventListener("visibilitychange", handleVisibilityChange, { passive: true });
      window.addEventListener("resize", handleResize, { passive: true });
      window.addEventListener("scroll", invalidateRects, { passive: true, capture: true });

      if (global.PrismStore && typeof global.PrismStore.on === "function") {
        global.PrismStore.on("settings-changed", syncFromStore);
        global.PrismStore.on("settings", syncFromStore);
        global.PrismStore.on("theme-changed", syncFromStore);
        global.PrismStore.on("desktop-changed", invalidateRects);
        global.PrismStore.on("folder-opened", invalidateRects);
        global.PrismStore.on("folder-closed", invalidateRects);
      }
      if (global.PrismPager && typeof global.PrismPager.onChange === "function") {
        global.PrismPager.onChange(invalidateRects);
      }
    }

    // Register any tiles already present in DOM (without triggering any startup animation)
    registerContainer(document);
  }

  const PrismPhysics = {
    init,
    register,
    registerContainer,
    unregister,
    invalidateRects,
    setStrength,
    setEnabled,
    isRunning,
    computeTargets,
  };

  global.PrismPhysics = PrismPhysics;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = PrismPhysics;
  }
})(typeof window !== "undefined" ? window : globalThis);
