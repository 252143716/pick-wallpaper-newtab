"use strict";
// Searches go only to Steam. A numeric workshop ID can be resolved without
// loading the Community HTML, via Steam's public file details API.
const { execFile, execFileSync } = require("node:child_process");
const path = require("node:path");
const Q = require("../lib/workshop-query");

const cache = new Map();
const pending = new Map();
const detailsURL = "https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/";
const link = Q.itemURL;
const entityMap = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

const unescapeHTML = (text) => String(text || "").replace(/&(#x?[a-f\d]+|\w+);/gi, (all, key) => {
  if (key[0] !== "#") return entityMap[key.toLowerCase()] ?? all;
  const n = key[1].toLowerCase() === "x" ? parseInt(key.slice(2), 16) : Number(key.slice(1));
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
});
const plain = (s) => unescapeHTML(String(s || "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
const preview = (s) => (/^https:\/\/(?:[\w.-]+\.)?(?:steamstatic\.com|steamcontent\.com|steamusercontent\.com|akamaihd\.net)\//i.test(s || "") ? s : "");

function parseWorkshopList(html) {
  const found = new Map();
  function add(id, title, src, author = "", rating = null) {
    if (!/^\d{6,20}$/.test(id || "")) return;
    const prev = found.get(id);
    title = (title || prev?.title || "创意工坊项目 " + id).slice(0, 250);
    found.set(id, {
      id,
      url: link(id),
      title,
      name: title,
      preview: preview(unescapeHTML(src)) || prev?.preview || "",
      author: author || prev?.author || "",
      rating: rating || prev?.rating
    });
  }
  for (const block of html.split(/<div\b[^>]*class=["']workshopItem["'][^>]*>/i).slice(1)) {
    const id = block.match(/sharedfiles\/filedetails\/\?id=(\d+)/i)?.[1];
    const title = plain(block.match(/workshopItemTitle[^>]*>([\s\S]*?)<\/div>/i)?.[1]);
    const img = block.match(/<img\b[^>]*workshopItemPreviewImage[^>]*>/i)?.[0];
    const author = plain(block.match(/workshopItemAuthorName[^>]*>([\s\S]*?)<\/div>/i)?.[1]).replace(/^(?:作者[:：]?\s*|by\s+)/i, "");
    const star = block.match(/fileRating[^>]+src="[^"]*\/(\d)-star[^"]*\.png"/i)?.[1];
    add(id, title, img?.match(/src=["']([^"']+)/)?.[1], author, star ? star + "★" : null);
  }
  if (!found.size) {
    for (const match of html.matchAll(/<a\b[^>]*href=["'][^"']*\/(?:sharedfiles|workshop)\/filedetails\/?\?id=(\d+)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      const [, id, body] = match;
      const img = body.match(/<img\b[^>]*>/i)?.[0] || "";
      const title = plain(body) || unescapeHTML(img.match(/alt=["']([^"']+)/)?.[1]);
      add(id, title, img.match(/src=["']([^"']+)/)?.[1]);
      if (found.size >= 30) break;
    }
  }
  if (!found.size) {
    const decoded = unescapeHTML(html).replace(/\\+"/g, '"');
    for (const m of decoded.matchAll(/"publishedfileid"\s*:\s*"?(\d{8,20})\b/gi)) {
      add(m[1]);
      if (found.size >= 30) break;
    }
  }
  return [...found.values()].slice(0, 30);
}

function proxy() {
  const env = process.env.HTTPS_PROXY || process.env.https_proxy;
  if (env) return env;
  if (process.platform !== "win32") return "";
  try {
    const settings = execFileSync("reg", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"], { encoding: "utf8", windowsHide: true, timeout: 1400 });
    if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/.test(settings)) return "";
    const raw = settings.match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/)?.[1]?.trim() || "";
    const server = raw.includes("=") ? raw.match(/(?:^|;)https=([^;]+)/i)?.[1] : raw;
    if (server && /^(?:https?:\/\/)?[\w.-]+:\d{1,5}$/i.test(server)) return server.includes("://") ? server : "http://" + server;
  } catch { /* 忽略 */ }
  return "";
}

const agent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36";

async function request(url, body, ms, useProxy = "") {
  if (process.platform === "win32") {
    const curl = path.join(process.env.SystemRoot, "System32", "curl.exe");
    const args = [
      "-q", "--silent", "--show-error", "--fail", "--compressed", "--max-time", String(ms / 1000),
      "--proto", "=https", "--location", "--max-redirs", "3", "--proto-redir", "=https",
      "--user-agent", agent, "--header", "Accept-Language: zh-CN,zh;q=0.9,en;q=0.7"
    ];
    if (body) args.push("--data", body.toString());
    args.push(url);
    return new Promise((resolve, reject) => execFile(curl, args, {
      windowsHide: true,
      timeout: ms + 300,
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
      env: useProxy ? { ...process.env, HTTPS_PROXY: useProxy } : process.env
    }, (err, stdout) => (err ? reject(new Error("Steam 代理连接失败")) : resolve(stdout))));
  }
  const r = await fetch(url, {
    signal: AbortSignal.timeout(ms),
    method: body ? "POST" : "GET",
    body,
    headers: { "User-Agent": agent, "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.7" }
  });
  if (!r.ok) throw Error("Steam HTTP " + r.status);
  return r.text();
}

async function details(ids, ms, via) {
  const body = new URLSearchParams({ itemcount: String(ids.length) });
  ids.forEach((id, i) => body.set("publishedfileids[" + i + "]", id));
  const result = JSON.parse(await request(detailsURL, body, ms, via));
  const files = result?.response?.publishedfiledetails;
  if (!Array.isArray(files)) throw Error("Steam 项目详情返回异常");
  return files.filter((x) => x.result === 1 && Number(x.consumer_app_id) === 431960 && ids.includes(x.publishedfileid)).map((x) => {
    const id = x.publishedfileid;
    return {
      id,
      title: x.title || id,
      preview: preview(x.preview_url),
      url: link(id),
      subscriptions: x.subscriptions,
      size: Number(x.file_size) ? (x.file_size / 1048576).toFixed(1) + " MB" : null,
      created: x.time_created,
      tags: (x.tags || []).slice(0, 24).map((t) => String(t.tag).slice(0, 64))
    };
  });
}

async function load(input) {
  const { query, page } = input;
  const id = Q.itemId(query);
  const sourceURL = Q.source(input);
  const via = proxy();
  let items;
  for (let i = 0; i < 2; i++) {
    try {
      if (id) items = await details([id], i ? 9000 : 6200, via);
      else {
        const html = await request(sourceURL, undefined, i ? 7300 : 3900, via);
        items = parseWorkshopList(html);
        if (!items.length && !/no (?:matching |matching items |search )?results|no items matching|未找到|没有符合|未能找到|找不到符合|没有找到|(?:^|\s)0 (?:entries matching|个(?:项目|物品|条目|结果))/i.test(plain(html))) {
          throw Error("Steam 未返回可识别的列表");
        }
      }
      break;
    } catch (e) {
      if (i || /HTTP 4/.test(e.message)) throw e;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
  if (!id && items.length) {
    try {
      const byId = new Map((await details(items.map((x) => x.id), 4300, via)).map((x) => [x.id, x]));
      items = items.map((x) => (byId.has(x.id) ? { ...x, ...byId.get(x.id), preview: byId.get(x.id).preview || x.preview } : x));
    } catch { /* 忽略详情补充超时 */ }
  }
  return { ok: true, items, page, sourceURL, hasMore: !id && items.length >= 30 && page < 1000 };
}

function getWorkshop(query, sort, page, filters = {}) {
  const input = Q.normalize({ ...filters, query, sort, page });
  const key = Q.source(input);
  const saved = cache.get(key);
  if (saved && Date.now() - saved.time < 300000) return Promise.resolve(saved.data);
  if (pending.has(key)) return pending.get(key);
  const job = load(input).then((data) => {
    if (cache.size >= 50) cache.delete(cache.keys().next().value);
    cache.set(key, { time: Date.now(), data });
    return data;
  }).catch((err) => {
    if (saved && Date.now() - saved.time < 86400000) return { ...saved.data, stale: true };
    throw Error(/HTTP \d+/.test(err.message) ? err.message : "网络超时或页面暂时不可用");
  }).finally(() => pending.delete(key));
  pending.set(key, job);
  return job;
}

module.exports = { getWorkshop, parseWorkshopList };
