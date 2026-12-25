"use strict";
const path = require("node:path");
const fs = require("node:fs");
const { spawn, execFile } = require("node:child_process");

// Only inspect the scene descriptor. Do not buffer textures/video during a scan.
function needsScripts(file) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const head = Buffer.alloc(65536);
    const length = fs.readSync(fd, head, 0, head.length, 0);
    if (!/\.pkg$/i.test(file)) return length === head.length || /"script"\s*:/.test(head.toString("utf8", 0, length));
    if (head.toString("ascii", 4, 8) !== "PKGV") return true;
    let pos = 4 + head.readUInt32LE(0);
    const count = head.readUInt32LE(pos);
    pos += 4;
    let start;
    let size;
    for (let i = 0; i < count; i++) {
      if (pos + 4 > length) return true;
      const n = head.readUInt32LE(pos);
      pos += 4;
      if (pos + n + 8 > length) return true;
      if (head.toString("utf8", pos, pos + n).toLowerCase() === "scene.json") {
        start = head.readUInt32LE(pos + n);
        size = head.readUInt32LE(pos + n + 4);
      }
      pos += n + 8;
    }
    if (start === undefined || !size || size > 2000000) return true;
    const desc = Buffer.alloc(size);
    return fs.readSync(fd, desc, 0, size, pos + start) !== size || /"script"\s*:/.test(desc.toString("utf8"));
  } catch { return true; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

const trusted = new Set(require("./native-host.json").allowed_origins);
const listeners = new Map();

function isTrustedExtensionRequest(req) {
  return Boolean(
    req &&
    req.method === "POST" &&
    req.headers.origin &&
    trusted.has(req.headers.origin + "/") &&
    req.headers["x-pick-wallpaper"] === "1"
  );
}

function subscribe(req, res, type) {
  // No anonymous, ordinary web, sandbox, or navigation access to playback data.
  if (!isTrustedExtensionRequest(req) || process.platform !== "win32") {
    res.writeHead(403);
    res.end();
    return;
  }
  let feed = listeners.get(type);
  if (!feed) {
    const child = spawn(path.join(__dirname, "PickSpectrum.exe"), [type], {
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true
    });
    feed = { child, clients: new Set() };
    listeners.set(type, feed);
    const end = () => {
      if (listeners.get(type) !== feed) return;
      listeners.delete(type);
      for (const client of feed.clients) client.end();
    };
    child.once("error", end);
    child.once("exit", end);
    child.stdout.on("data", (chunk) => {
      for (const client of feed.clients) {
        if (client.writableLength > 65536) client.destroy();
        else client.write(chunk);
      }
    });
  }
  res.writeHead(200, {
    "Cache-Control": "no-store",
    "Content-Type": type === "media" ? "application/x-ndjson" : "application/octet-stream"
  });
  res.flushHeaders();
  feed.clients.add(res);
  res.once("close", () => {
    feed.clients.delete(res);
    if (!feed.clients.size && listeners.get(type) === feed) {
      listeners.delete(type);
      feed.child.kill();
    }
  });
}

function controlMedia(cmd) {
  const action = String(cmd || "").trim().toLowerCase();
  if (!["playpause", "next", "prev"].includes(action)) {
    return Promise.resolve({ ok: false, error: "不支持的媒体控制命令" });
  }
  if (process.platform !== "win32") {
    return Promise.resolve({ ok: false, action, applied: false, error: "仅支持 Windows 媒体控制" });
  }
  const exe = path.join(__dirname, "PickSpectrum.exe");
  if (!fs.existsSync(exe)) {
    return Promise.resolve({ ok: false, action, applied: false, error: "缺少 PickSpectrum.exe" });
  }
  return new Promise((resolve) => {
    execFile(exe, ["control", action], { windowsHide: true, timeout: 4500, encoding: "utf8", maxBuffer: 65536 }, (err, stdout) => {
      if (stdout && stdout.trim()) {
        try {
          const parsed = JSON.parse(stdout.trim().split(/\r?\n/).at(-1));
          return resolve(parsed);
        } catch { /* 继续处理错误 */ }
      }
      if (err) {
        return resolve({ ok: false, action, applied: false, error: err.killed ? "媒体控制超时" : (err.message || "媒体控制失败") });
      }
      resolve({ ok: true, action, applied: true });
    });
  });
}

function webEntry(res, item, base) {
  const page = fs.readFileSync(item.media, "utf8");
  const insert = page.match(/<head(?:\s[^>]*)?>/i) || page.match(/<!doctype[^>]*>/i);
  const index = insert ? insert.index + insert[0].length : 0;
  const html = page.slice(0, index) + '<meta charset="utf-8"><script src="/runtime/web-api.js"></script>' + page.slice(index);
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "sandbox allow-scripts; object-src 'none'; form-action 'none'; base-uri " + base,
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Referrer-Policy": "no-referrer"
  });
  res.end(html);
}

module.exports = { needsScripts, subscribe, controlMedia, isTrustedExtensionRequest, webEntry };
