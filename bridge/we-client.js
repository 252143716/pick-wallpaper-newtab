"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const Q = require("../lib/workshop-query");

function locate() {
  const roots = new Set(["D:\\SteamLibrary", path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Steam")]);
  for (const root of [...roots]) {
    try {
      const text = fs.readFileSync(path.join(root, "steamapps", "libraryfolders.vdf"), "utf8");
      for (const m of text.matchAll(/"path"\s+"([^"]+)"/g)) roots.add(m[1].replace(/\\\\/g, "\\"));
    } catch { /* 忽略 */ }
  }
  for (const root of roots) {
    if (!/^[a-z]:\\/i.test(root)) continue;
    const bin = path.join(root, "steamapps", "common", "wallpaper_engine", "bin");
    try {
      if (fs.readFileSync(path.join(bin, "steam_appid.txt"), "utf8").trim() === "431960" && fs.existsSync(path.join(bin, "steam_api64.dll"))) {
        return bin;
      }
    } catch { /* 忽略 */ }
  }
  throw Error("找不到 Wallpaper Engine 安装目录，请检查 Steam 本地文件。");
}

function prepare(msg) {
  const valid = (id) => typeof id === "string" && /^[1-9]\d{7,19}$/.test(id) && BigInt(id) < 18446744073709551615n;
  if (msg.action === "we-subscribe") {
    if (!valid(msg.id)) throw Error("无效的创意工坊 ID。");
    return { action: "subscribe", id: msg.id };
  }
  if (msg.action !== "we-list") throw Error("不支持的请求。");
  const q = Q.normalize(msg);
  const id = Q.itemId(q.query);
  if (id && !valid(id)) throw Error("无效的创意工坊 ID。");
  return {
    action: "list",
    id,
    query: q.query.replaceAll("\0", ""),
    sort: q.sort,
    page: q.page,
    tags: [q.genre, q.type, q.feature, q.age].filter(Boolean),
    days: Number(q.days) > 0 ? Number(q.days) : 0
  };
}

async function handle(msg) {
  try {
    const input = prepare(msg);
    const bin = locate();
    const file = path.join(__dirname, "PickWorkshop.exe");
    return await new Promise((resolve) => {
      const child = execFile(file, [], {
        cwd: bin,
        windowsHide: true,
        timeout: 28000,
        maxBuffer: 1024 * 1024,
        encoding: "utf8",
        env: { ...process.env, SteamAppId: "431960", SteamGameId: "431960" }
      }, (err, stdout) => {
        if (err) {
          return resolve({
            ok: false,
            error: err.killed ? "等待 Steam 超时，请检查下载队列。" : "无法启动本机助手，请检查 bridge/PickWorkshop.exe 是否完整。"
          });
        }
        try {
          const last = stdout.trim().split(/\r?\n/).at(-1);
          const data = JSON.parse(last);
          if (data.ok === false) return resolve(data);
          if (input.action === "subscribe" && data.subscribed === true && data.id === input.id) return resolve(data);
          if (input.action === "list" && data.client === true && Array.isArray(data.items)) return resolve(data);
        } catch { /* 忽略 */ }
        resolve({ ok: false, error: "未收到有效的 Steam 回执，请检查客户端。" });
      });
      child.stdin.on("error", () => {});
      child.stdin.end(JSON.stringify(input), "utf8");
    });
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

module.exports = { handle, prepare, locate };
