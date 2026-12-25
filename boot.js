"use strict";

(() => {
  const BUILTIN_CSS = {
    forest: "radial-gradient(ellipse at 68% 20%,#f4df93aa,transparent 43%),radial-gradient(ellipse at 20% 85%,#195875,transparent 50%),linear-gradient(125deg,#0a2c34 5%,#226444 42%,#759663 75%,#bed19b)",
    aurora: "radial-gradient(ellipse at 50% 110%,#19365f 0%,transparent 55%),radial-gradient(ellipse at 20% 0%,#43d9ad99,transparent 45%),radial-gradient(ellipse at 80% 5%,#715db899,transparent 50%),linear-gradient(145deg,#071626,#102b49 55%,#07101f)",
    sunset: "radial-gradient(circle at 72% 38%,#ffd6a5 0%,#ff977766 15%,transparent 40%),linear-gradient(160deg,#42356d 0%,#bd6277 45%,#f3a66f 70%,#303c5c 100%)",
    ocean: "radial-gradient(ellipse at 15% 15%,#19b5c455,transparent 50%),radial-gradient(ellipse at 85% 75%,#145eb077,transparent 55%),linear-gradient(135deg,#031522,#075576 50%,#061b39)"
  };

  let settings = {};
  try { settings = JSON.parse(localStorage.getItem("prism-settings") || "{}") || {}; } catch { settings = {}; }

  // 0ms 同步写入主题、自适应配色与性能属性，杜绝首帧闪烁与开屏动画
  const root = document.documentElement;
  const glassTheme = ["ultra-clear", "liquid", "minimal"].includes(settings.glassTheme) ? settings.glassTheme : "ultra-clear";
  const perfMode = ["normal", "low"].includes(settings.perfMode) ? settings.perfMode : "normal";
  const layoutMode = ["prism", "classic"].includes(settings.layoutMode) ? settings.layoutMode : "prism";
  const glassBlur = Number.isFinite(Number(settings.glassBlur)) ? Math.max(0, Math.min(24, Number(settings.glassBlur))) : 11;
  const glassAlpha = Number.isFinite(Number(settings.glassAlpha)) ? Math.max(0.02, Math.min(0.45, Number(settings.glassAlpha))) : 0.13;
  const wpTone = settings.lastWallpaperTone === "light" ? "light" : "dark";
  const textColorMode = settings.textColorMode === "custom" ? "custom" : "auto";
  const uiColorMode = settings.uiColorMode === "custom" ? "custom" : "auto";

  const parseHex = (hex, fallback) => {
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(String(hex || "").trim());
    return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : fallback;
  };
  const lum = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

  root.dataset.glassTheme = glassTheme;
  root.dataset.perfMode = perfMode;
  root.dataset.layoutMode = layoutMode;
  root.dataset.wallpaperTone = wpTone;
  root.dataset.textColorMode = textColorMode;
  root.dataset.uiColorMode = uiColorMode;
  root.style.setProperty("--glass-blur", `${glassBlur}px`);
  root.style.setProperty("--glass-alpha", String(glassAlpha));

  if (textColorMode === "custom" && /^#[a-f\d]{6}$/i.test(settings.customTextColor || "")) {
    const rgb = parseHex(settings.customTextColor, [255, 255, 255]);
    const isLightText = lum(rgb) > 0.5;
    root.style.setProperty("--text-primary", `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.96)`);
    root.style.setProperty("--text-secondary", `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.78)`);
    root.style.setProperty("--text-muted", `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.58)`);
    root.style.setProperty("--text-shadow-soft", isLightText ? "0 1px 6px rgba(6, 15, 28, 0.58)" : "0 1px 4px rgba(255, 255, 255, 0.72)");
    root.style.setProperty("--text-shadow-strong", isLightText ? "0 2px 14px rgba(4, 12, 24, 0.76)" : "0 1px 10px rgba(255, 255, 255, 0.85)");
  }
  if (uiColorMode === "custom") {
    if (/^#[a-f\d]{6}$/i.test(settings.customUiBgColor || "")) {
      const bgRgb = parseHex(settings.customUiBgColor, [255, 255, 255]);
      root.style.setProperty("--glass-rgb", `${bgRgb[0]}, ${bgRgb[1]}, ${bgRgb[2]}`);
    }
    if (/^#[a-f\d]{6}$/i.test(settings.customUiAccentColor || "")) {
      const acRgb = parseHex(settings.customUiAccentColor, [125, 211, 252]);
      root.style.setProperty("--prism-cyan", settings.customUiAccentColor);
      root.style.setProperty("--prism-cyan-rgb", `${acRgb[0]}, ${acRgb[1]}, ${acRgb[2]}`);
    }
  }

  const image = document.getElementById("wallpaperImage");
  const shade = document.getElementById("wallpaperShade");
  if (!image || !shade) return;

  const hashMatch = location.hash.match(/^#steam=(steam-[a-z0-9]+)$/i);
  const targetId = hashMatch ? hashMatch[1] : (settings.activeWallpaper || "forest");
  const overrides = (settings.wallpaperOverrides && settings.wallpaperOverrides[targetId]) || {};
  const fit = overrides.fit ?? settings.fit ?? "cover";
  const brightness = Number(overrides.brightness ?? settings.brightness ?? 100);
  const blur = Number(overrides.blur ?? settings.blur ?? 0);
  const overlay = Number(overrides.overlay ?? settings.overlay ?? 18);

  image.style.filter = brightness === 100 && blur === 0 ? "none" : `brightness(${brightness}%) blur(${blur}px)`;
  shade.style.opacity = String(overlay / 100);

  const rotateMode = settings.rotateMode || "off";
  const rotateMinutes = rotateMode === "day" ? 1440 : Number(rotateMode);
  const willRotate = !hashMatch && (
    rotateMode === "newtab" ||
    (rotateMinutes > 0 && Date.now() - Number(settings.lastRotation || 0) >= rotateMinutes * 60000)
  );

  if (!willRotate && BUILTIN_CSS[targetId]) {
    image.dataset.mode = "builtin";
    image.dataset.posterId = targetId;
    image.style.background = BUILTIN_CSS[targetId];
    window.__PICK_BOOT__ = { id: targetId, hasPoster: true, builtin: true };
    return;
  }

  let poster = null;
  try { poster = JSON.parse(localStorage.getItem("pick-active-poster") || "null"); } catch { poster = null; }

  if (!willRotate && (!poster || poster.id !== targetId || poster.v !== 2) && typeof PickFast !== "undefined") {
    poster = PickFast.cover(targetId);
  }
  if (!willRotate && poster && poster.v === 2 && poster.id === targetId && typeof poster.dataUrl === "string" && poster.dataUrl.startsWith("data:image/")) {
    const isVideoPoster = poster.kind === "video" || poster.kind === "static";
    const bgSize = isVideoPoster ? (fit === "fill" ? "100% 100%" : fit) : "cover";
    image.dataset.mode = isVideoPoster ? "video-poster" : "poster";
    image.dataset.posterId = targetId;
    image.dataset.posterSig = poster.sig || "";
    image.dataset.posterSettled = poster.settled ? "1" : "0";
    image.style.backgroundColor = "#0d1520";
    image.style.backgroundImage = `url("${poster.dataUrl}")`;
    image.style.backgroundPosition = "center";
    image.style.backgroundRepeat = "no-repeat";
    image.style.backgroundSize = bgSize;
    window.__PICK_BOOT__ = {
      id: targetId,
      hasPoster: true,
      sig: poster.sig || "",
      settled: Boolean(poster.settled),
      kind: poster.kind || "canvas"
    };
  } else {
    window.__PICK_BOOT__ = { id: targetId, hasPoster: false };
  }
})();
