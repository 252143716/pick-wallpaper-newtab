"use strict";
window.PickTimeline = function (seek) {
  const boundRanges = new WeakSet();
  let bars = [];
  let ranges = [];
  let overlay = null;
  let dragging = null;
  let duration = 0;
  let lastSeek = 0;
  let holdUntil = 0;
  let active = false;
  let lastTime = 0;
  let currentMode = "auto";
  let queued;
  let hideTimer;

  function conceal() {
    clearTimeout(hideTimer);
    overlay?.classList.remove("is-revealed");
  }

  function reveal(event) {
    if (!active || currentMode !== "auto" || !overlay || overlay.hidden) return;
    if (dragging && overlay.contains(dragging)) return;
    if (event.clientY < window.innerHeight - 76) {
      if (overlay.classList.contains("is-revealed") && !overlay.classList.contains("is-leaving")) {
        overlay.classList.add("is-leaving");
        clearTimeout(hideTimer);
        hideTimer = setTimeout(conceal, 600);
      }
      return;
    }
    if (document.querySelector("dialog[open]")) return;
    clearTimeout(hideTimer);
    overlay.classList.remove("is-leaving");
    overlay.classList.add("is-revealed");
    hideTimer = setTimeout(conceal, 2200);
  }

  window.addEventListener("pointermove", reveal, { passive: true });
  window.addEventListener("pointerdown", reveal, { passive: true });
  window.addEventListener("blur", conceal);
  document.addEventListener("visibilitychange", conceal);

  function clock(t) {
    const n = Math.max(0, Math.floor(t));
    const pad = (x) => String(x).padStart(2, "0");
    return (n >= 3600 ? Math.floor(n / 3600) + ":" : "") + pad(Math.floor(n / 60) % 60) + ":" + pad(n % 60);
  }

  function draw(time) {
    lastTime = time;
    bars.forEach((bar, i) => {
      const range = ranges[i];
      if (!range) return;
      if (dragging !== range) range.value = time;
      const current = clock(time);
      const total = clock(duration);
      const elapsedEl = bar.querySelector(".elapsed");
      const durationEl = bar.querySelector(".duration");
      if (elapsedEl) elapsedEl.textContent = current;
      if (durationEl) durationEl.textContent = total;
      range.setAttribute("aria-valuetext", current + " / " + total);
      range.style.setProperty("--progress", (duration ? (100 * time) / duration : 0) + "%");
    });
  }

  function move(range, commit) {
    if (!duration || !active) return;
    const time = Number(range.value);
    draw(time);
    holdUntil = performance.now() + 350;
    clearTimeout(queued);
    const apply = () => { lastSeek = performance.now(); seek(time); };
    const remaining = 85 - (performance.now() - lastSeek);
    if (commit || remaining <= 0) apply();
    else queued = setTimeout(apply, remaining);
  }

  function bindRange(range) {
    if (!range || boundRanges.has(range)) return;
    boundRanges.add(range);
    range.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      dragging = range;
      if (overlay && overlay.contains(range)) {
        clearTimeout(hideTimer);
        overlay.classList.remove("is-leaving");
        overlay.classList.add("is-revealed");
      }
      try { range.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
    });
    range.addEventListener("input", () => move(range, false));
    range.addEventListener("change", () => move(range, true));
    range.addEventListener("lostpointercapture", () => {
      if (dragging === range) {
        dragging = null;
        move(range, true);
        if (overlay && overlay.contains(range)) hideTimer = setTimeout(conceal, 1200);
      }
    });
    range.addEventListener("blur", () => { dragging = null; });
    range.addEventListener("keydown", (event) => {
      if (["ArrowLeft", "ArrowRight"].includes(event.key)) {
        event.preventDefault();
        range.value = Number(range.value) + (event.key === "ArrowLeft" ? -5 : 5);
        move(range, true);
      }
    });
  }

  function syncVisibility() {
    for (let i = 0; i < bars.length; i++) {
      const bar = bars[i];
      const isOverlay = bar === overlay;
      bar.hidden = !(active && duration > 0) || (isOverlay && currentMode === "hidden");
    }
  }

  function refresh() {
    bars = [...document.querySelectorAll(".video-timeline")];
    ranges = bars.map((bar) => bar.querySelector("input"));
    overlay = document.querySelector(".video-timeline--overlay");
    if (overlay) overlay.dataset.mode = currentMode;
    for (const range of ranges) bindRange(range);
    for (let i = 0; i < ranges.length; i++) {
      const range = ranges[i];
      if (range && duration > 0) range.max = String(duration);
    }
    syncVisibility();
    draw(lastTime);
  }

  refresh();

  return {
    refresh,
    getMode() {
      return currentMode;
    },
    setMode(value) {
      const mode = ["auto", "always", "hidden"].includes(value) ? value : "auto";
      currentMode = mode;
      if (overlay) {
        conceal();
        overlay.dataset.mode = mode;
      }
      syncVisibility();
      return mode;
    },
    reset(enabled) {
      conceal();
      clearTimeout(queued);
      dragging = null;
      duration = 0;
      lastSeek = 0;
      holdUntil = 0;
      lastTime = 0;
      active = enabled;
      for (const bar of bars) bar.hidden = true;
      draw(0);
    },
    update(time, total) {
      if (!active || !Number.isFinite(total) || total <= 0 || !Number.isFinite(time)) return;
      if (duration !== total) {
        duration = total;
        for (const range of ranges) if (range) range.max = String(duration);
        syncVisibility();
      }
      if (currentMode === "hidden" && bars.length === 1 && bars[0] === overlay) return;
      if (!dragging && performance.now() > holdUntil) draw(Math.min(duration, time));
    }
  };
};
