"use strict";

const OFFSCREEN_PATH = "offscreen.html";
const NATIVE_HOST_NAME = "com.pickwallpaper.prism";
let creatingOffscreen = null;
let wakingBridge = null;

function wakeNativeBridge() {
  if (wakingBridge) return wakingBridge;
  if (!chrome.runtime?.sendNativeMessage) return Promise.resolve({ ok: false, error: "nativeMessaging 未启用" });
  wakingBridge = new Promise((resolve) => {
    try {
      chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, { action: "wake" }, (response) => {
        const lastErr = chrome.runtime.lastError;
        if (lastErr) resolve({ ok: false, error: lastErr.message });
        else resolve(response || { ok: true });
      });
    } catch (error) {
      resolve({ ok: false, error: String(error?.message || error) });
    }
  }).finally(() => {
    wakingBridge = null;
  });
  return wakingBridge;
}

async function ensureOffscreen() {
  if (!chrome.offscreen) return false;
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_PATH);
  if (typeof chrome.offscreen.hasDocument === "function") {
    try {
      if (await chrome.offscreen.hasDocument()) return true;
    } catch { /* 继续尝试匹配客户端 */ }
  }
  if (self.clients && typeof self.clients.matchAll === "function") {
    const existing = await self.clients.matchAll({ includeUncontrolled: true, type: "window" });
    if (existing.some((client) => client.url === offscreenUrl)) return true;
  }
  if (creatingOffscreen) {
    try { await creatingOffscreen; return true; }
    catch { return false; }
  }
  creatingOffscreen = chrome.offscreen.createDocument({
    url: OFFSCREEN_PATH,
    reasons: ["WORKERS", "BLOBS", "AUDIO_PLAYBACK"],
    justification: "常驻保活当前 WebGL2 Scene / 视频壁纸上下文，使 Pick 新标签页零卡顿秒播"
  });
  try {
    await creatingOffscreen;
    return true;
  } catch (error) {
    if (String(error?.message || "").includes("Only a single offscreen")) return true;
    console.warn("Create offscreen failed:", error);
    return false;
  } finally {
    creatingOffscreen = null;
  }
}

chrome.runtime.onStartup.addListener(() => { wakeNativeBridge(); ensureOffscreen(); });
chrome.runtime.onInstalled.addListener(() => { wakeNativeBridge(); ensureOffscreen(); });
chrome.action?.onClicked?.addListener(() => {
  chrome.tabs.create({ url: chrome.runtime.getURL("index.html") });
});
wakeNativeBridge();
ensureOffscreen();

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message && message.type === "ensure-offscreen") {
    ensureOffscreen().then((ok) => sendResponse({ ok })).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (message && message.type === "wake-bridge") {
    wakeNativeBridge().then((res) => sendResponse(res)).catch(() => sendResponse({ ok: false }));
    return true;
  }
  return false;
});

self.addEventListener("message", async (event) => {
  const data = event.data;
  if (!data || data.type !== "bridge-port" || !event.ports || !event.ports[0]) return;
  const port = event.ports[0];
  const ok = await ensureOffscreen();
  if (!ok) return;
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_PATH);
  for (let attempt = 0; attempt < 15; attempt++) {
    const matched = await self.clients.matchAll({ includeUncontrolled: true, type: "window" });
    const target = matched.find((client) => client.url === offscreenUrl);
    if (target) {
      target.postMessage({ type: "client-port" }, [port]);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
});

importScripts("subscriptions.js");
