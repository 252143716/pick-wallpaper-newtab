"use strict";

// Edge / Chromium Native Messaging 自动拉起宿主（Pick Prism 独立通道 43198）：
// 当扩展发现 127.0.0.1:43198 未运行时，由浏览器按需调用本脚本独立拉起常驻桥接进程。
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");

const HOST = "127.0.0.1";
const PORT = Number(process.env.PRISM_WALLPAPER_PORT || 43198);

function writeNativeMessage(payload) {
  const json = Buffer.from(JSON.stringify(payload), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(json.length, 0);
  process.stdout.write(Buffer.concat([header, json]));
}

function readOneNativeMessage(timeoutMs = 400) {
  return new Promise((resolve) => {
    let chunks = Buffer.alloc(0);
    let settled = false;
    const finish = (msg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.removeListener("data", onData);
      process.stdin.pause();
      resolve(msg);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    function onData(chunk) {
      chunks = Buffer.concat([chunks, chunk]);
      if (chunks.length >= 4) {
        const len = chunks.readUInt32LE(0);
        if (len > 1024 * 1024) return finish(null);
        if (chunks.length >= 4 + len) {
          try {
            const parsed = JSON.parse(chunks.subarray(4, 4 + len).toString("utf8"));
            finish(parsed);
          } catch {
            finish(null);
          }
        }
      }
    }
    process.stdin.on("data", onData);
    process.stdin.on("end", () => finish(null));
    process.stdin.on("error", () => finish(null));
    process.stdin.resume();
  });
}

function checkBridgeStatus() {
  return new Promise((resolve) => {
    const req = http.get({ host: HOST, port: PORT, path: "/api/status", timeout: 1800 }, (res) => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", (d) => { raw += d; });
      res.on("end", () => {
        if (res.statusCode === 200) {
          try { resolve(JSON.parse(raw)); } catch { resolve({ ok: true }); }
        } else {
          resolve(null);
        }
      });
    });
    req.on("timeout", () => { req.destroy(); resolve(null); });
    req.on("error", () => resolve(null));
  });
}

async function ensureBridgeRunning() {
  const existing = await checkBridgeStatus();
  if (existing && existing.ok) {
    return { ok: true, alreadyRunning: true, port: PORT, count: existing.count ?? 0, version: existing.version || "" };
  }

  const bridgeScript = path.join(__dirname, "wallpaper-bridge.js");
  try {
    const child = spawn(process.execPath, [bridgeScript], {
      cwd: __dirname,
      detached: true,
      stdio: "ignore",
      windowsHide: true
    });
    child.unref();
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }

  const deadline = Date.now() + 6500;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 80));
    const status = await checkBridgeStatus();
    if (status && status.ok) {
      return { ok: true, started: true, port: PORT, count: status.count ?? 0, version: status.version || "" };
    }
  }
  return { ok: false, error: "Prism 桥接进程已启动但等待端口响应超时" };
}

async function dispatch(message) {
  if (!message || message.action === "wake") return ensureBridgeRunning();
  const { action } = message;
  if (action === "preview-removal") {
    return require("./remove-source").handle(message, writeNativeMessage, readOneNativeMessage);
  }
  if (action === "we-list" || action === "we-subscribe") return require("./we-client").handle(message);
  if (action === "discover") {
    const input = require("../lib/workshop-query").normalize(message);
    return require("./workshop").getWorkshop(input.query, input.sort, input.page, input);
  }
  if (["watt-status", "watt-open", "watt-start"].includes(action)) return require("./watt").handle(action);
  return { ok: false, error: "不支持的操作" };
}

(async () => {
  const message = await readOneNativeMessage(2500);
  try {
    writeNativeMessage(await dispatch(message));
  } catch {
    writeNativeMessage({
      ok: false,
      error: message?.action === "discover" ? "创意工坊连接超时或页面暂时不可用" : "本地服务暂时不可用"
    });
  }
  process.stdout.end();
})();
