"use strict";

// Pick Prism 的 Steam Wallpaper Engine 本地桥接服务（独立端口 43198）。
// 不上传数据，不修改 Steam / Wallpaper Engine 文件，仅监听 127.0.0.1。
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");

const runtime = require("./runtime-host");
const workshopQuery = require("../lib/workshop-query");
const { getWorkshop } = require("./workshop");
const musicApi = require("./music-api");

const PORT = Number(process.env.PRISM_WALLPAPER_PORT || 43198);
const HOST = "127.0.0.1";
const BRIDGE_VERSION = "2.0.0";
const VIDEO_EXTENSIONS = new Set([".mp4", ".webm", ".mov", ".m4v", ".ogv"]);
const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif"]);
const MIME = {
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".m4v": "video/mp4", ".ogv": "video/ogg",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif",
  ".bmp": "image/bmp", ".avif": "image/avif", ".json": "application/json; charset=utf-8",
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml",
  ".wasm": "application/wasm", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf",
  ".pkg": "application/octet-stream", ".tex": "application/octet-stream", ".xml": "application/xml; charset=utf-8"
};

let catalog = new Map();
const projectEntryCache = new Map();
let rootsFound = [];
let cachedRoots = null;
let cachedRootsAt = 0;
let lastRootsSig = "";
let lastCatalogResult = null;
let catalogRev = "";
let lastScan = 0;

function uniquePaths(items) {
  const normalized = new Map();
  for (const item of items.filter(Boolean)) {
    const absolute = path.resolve(item);
    normalized.set(process.platform === "win32" ? absolute.toLowerCase() : absolute, absolute);
  }
  return [...normalized.values()];
}

function registrySteamPath() {
  try {
    const output = execFileSync("reg", ["query", "HKCU\\Software\\Valve\\Steam", "/v", "SteamPath"], { encoding: "utf8", windowsHide: true });
    const match = output.match(/SteamPath\s+REG_SZ\s+(.+)/);
    return match ? match[1].trim() : null;
  } catch { return null; }
}

function steamLibraries() {
  const initial = uniquePaths([
    registrySteamPath(),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, "Steam"),
    process.env["ProgramFiles(x86)"] && path.join(process.env["ProgramFiles(x86)"], "Steam")
  ]);
  const libraries = [...initial];
  for (const steam of initial) {
    const vdf = path.join(steam, "steamapps", "libraryfolders.vdf");
    try {
      const content = fs.readFileSync(vdf, "utf8");
      for (const match of content.matchAll(/"path"\s+"([^"]+)"/g)) {
        libraries.push(match[1].replace(/\\\\/g, "\\"));
      }
    } catch { /* 该候选目录不是有效 Steam 库 */ }
  }
  return uniquePaths(libraries).filter((item) => fs.existsSync(item));
}

function wallpaperRoots(force = false) {
  if (!force && cachedRoots && Date.now() - cachedRootsAt < 300000) return cachedRoots;
  const roots = [];
  for (const library of steamLibraries()) {
    roots.push(
      path.join(library, "steamapps", "workshop", "content", "431960"),
      path.join(library, "steamapps", "common", "wallpaper_engine", "projects", "myprojects")
    );
  }
  cachedRoots = uniquePaths(roots).filter((item) => fs.existsSync(item));
  cachedRootsAt = Date.now();
  return cachedRoots;
}

function rootsSignature(roots) {
  return roots.map((root) => {
    try { return `${root}:${Math.trunc(fs.statSync(root).mtimeMs)}`; }
    catch { return `${root}:0`; }
  }).join("|");
}

function safeProjectFile(projectDir, relativeFile) {
  if (!relativeFile || typeof relativeFile !== "string") return null;
  const absolute = path.resolve(projectDir, relativeFile.replace(/\\/g, "/"));
  const relative = path.relative(projectDir, absolute);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  try {
    if (!fs.statSync(absolute).isFile()) return null;
    const target = path.relative(fs.realpathSync.native(projectDir), fs.realpathSync.native(absolute));
    return target.startsWith("..") || path.isAbsolute(target) ? null : absolute;
  } catch { return null; }
}

function mediaKind(file) {
  const extension = path.extname(file).toLowerCase();
  if (VIDEO_EXTENSIONS.has(extension)) return "video";
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  return null;
}

// Parse Valve VDF/ACF nested blocks safely for appworkshop_431960.acf
function parseVdf(text) {
  const root = {};
  const stack = [root];
  let pendingKey = null;
  const tokenRegex = /"((?:\\.|[^"\\])*)"|([{}])/g;
  let match;
  while ((match = tokenRegex.exec(text)) !== null) {
    if (match[2] === "{") {
      const obj = {};
      if (pendingKey !== null) {
        stack[stack.length - 1][pendingKey] = obj;
        pendingKey = null;
      }
      stack.push(obj);
    } else if (match[2] === "}") {
      if (stack.length > 1) stack.pop();
      pendingKey = null;
    } else {
      const val = match[1].replace(/\\\\/g, "\\").replace(/\\"/g, '"');
      if (pendingKey === null) {
        pendingKey = val;
      } else {
        stack[stack.length - 1][pendingKey] = val;
        pendingKey = null;
      }
    }
  }
  return root;
}

function sumDirBytes(dirPath, budget = { files: 0, limit: 400 }) {
  let total = 0;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (++budget.files > budget.limit) break;
      const full = path.join(dirPath, entry.name);
      try {
        if (entry.isDirectory()) total += sumDirBytes(full, budget);
        else if (entry.isFile()) total += fs.statSync(full).size;
      } catch { /* 忽略瞬时占用文件 */ }
    }
  } catch { /* 忽略 */ }
  return total;
}

function scanWorkshopDownloads(filterIds = []) {
  const items = {};
  const downloading = [];
  let installedCount = 0;

  for (const library of steamLibraries()) {
    const workshopDir = path.join(library, "steamapps", "workshop");
    const acfPath = path.join(workshopDir, "appworkshop_431960.acf");
    const downloadsDir = path.join(workshopDir, "downloads", "431960");
    const contentDir = path.join(workshopDir, "content", "431960");

    let installedMeta = {};
    let detailsMeta = {};
    try {
      if (fs.existsSync(acfPath)) {
        const parsed = parseVdf(fs.readFileSync(acfPath, "utf8"));
        const appWorkshop = parsed.AppWorkshop || parsed;
        installedMeta = appWorkshop.WorkshopItemsInstalled || {};
        detailsMeta = appWorkshop.WorkshopItemDetails || {};
      }
    } catch { /* ACF 可能正在被 Steam 写入 */ }

    // 1. Active downloads directory
    const activeDownloadIds = new Set();
    try {
      if (fs.existsSync(downloadsDir)) {
        for (const entry of fs.readdirSync(downloadsDir, { withFileTypes: true })) {
          if (entry.isDirectory() && /^\d{6,20}$/.test(entry.name)) {
            const id = entry.name;
            activeDownloadIds.add(id);
            const bytesDownloaded = sumDirBytes(path.join(downloadsDir, id));
            const metaSize = Number(installedMeta[id]?.size || detailsMeta[id]?.size || 0);
            const bytesTotal = metaSize > 0 ? metaSize : 0;
            const progress = bytesTotal > 0 ? Math.min(99, Math.max(1, Math.round((bytesDownloaded / bytesTotal) * 100))) : null;
            const rec = {
              id,
              workshopId: id,
              status: "downloading",
              downloaded: bytesDownloaded,
              bytesDownloaded,
              total: bytesTotal,
              bytesTotal,
              progress,
              percent: progress,
              updatedAt: Number(detailsMeta[id]?.timeupdated || 0)
            };
            items[id] = rec;
            downloading.push(rec);
          }
        }
      }
    } catch { /* 忽略 */ }

    // 2. Installed content directories
    const contentIds = new Set();
    try {
      if (fs.existsSync(contentDir)) {
        for (const entry of fs.readdirSync(contentDir, { withFileTypes: true })) {
          if (entry.isDirectory() && /^\d{6,20}$/.test(entry.name)) {
            contentIds.add(entry.name);
            installedCount++;
            if (!activeDownloadIds.has(entry.name)) {
              const size = Number(installedMeta[entry.name]?.size || 0);
              items[entry.name] = {
                id: entry.name,
                workshopId: entry.name,
                status: "installed",
                downloaded: size,
                bytesDownloaded: size,
                total: size,
                bytesTotal: size,
                progress: 100,
                percent: 100,
                updatedAt: Number(installedMeta[entry.name]?.timeupdated || 0)
              };
            }
          }
        }
      }
    } catch { /* 忽略 */ }

    // 3. Queued items in ACF WorkshopItemDetails not yet installed or updating
    for (const [id, detail] of Object.entries(detailsMeta)) {
      if (!/^\d{6,20}$/.test(id) || activeDownloadIds.has(id)) continue;
      const inst = installedMeta[id];
      const needsDownload = !contentIds.has(id) || (detail.latest_manifest && inst?.manifest && detail.latest_manifest !== inst.manifest);
      if (needsDownload && !items[id]) {
        const size = Number(inst?.size || 0);
        const rec = {
          id,
          workshopId: id,
          status: "queued",
          downloaded: 0,
          bytesDownloaded: 0,
          total: size,
          bytesTotal: size,
          progress: 0,
          percent: 0,
          updatedAt: Number(detail.latest_timeupdated || detail.timeupdated || 0)
        };
        items[id] = rec;
        downloading.push(rec);
      }
    }
  }

  // If caller asked for specific workshop IDs, filter response to those (plus unknown ones marked queued if not found)
  if (filterIds.length) {
    const filtered = {};
    for (const id of filterIds) {
      if (!/^\d{6,20}$/.test(id)) continue;
      filtered[id] = items[id] || {
        id,
        workshopId: id,
        status: "queued",
        downloaded: 0,
        bytesDownloaded: 0,
        total: 0,
        bytesTotal: 0,
        progress: null,
        percent: null,
        updatedAt: 0
      };
    }
    const list = Object.values(filtered);
    return {
      ok: true,
      downloads: list,
      items: list,
      byId: filtered,
      downloading: list.filter((x) => x.status !== "installed"),
      installedCount,
      timestamp: Date.now()
    };
  }

  const allList = Object.values(items);
  return {
    ok: true,
    downloads: allList,
    items: allList,
    byId: items,
    downloading,
    installedCount,
    timestamp: Date.now()
  };
}

function scanCatalog(force = false) {
  const started = Date.now();
  const nextCatalog = new Map();
  const seenDirs = new Set();
  rootsFound = wallpaperRoots(force);
  let unsupported = 0;
  for (const root of rootsFound) {
    let directories = [];
    try { directories = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()); }
    catch { continue; }
    for (const directory of directories) {
      const projectDir = path.join(root, directory.name);
      const dirKey = projectDir.toLowerCase();
      seenDirs.add(dirKey);
      const projectFile = path.join(projectDir, "project.json");
      let projectStat = null;
      try { projectStat = fs.statSync(projectFile); }
      catch { projectEntryCache.delete(dirKey); continue; }
      const projectMtime = Math.trunc(projectStat.mtimeMs);
      const cachedEntry = !force ? projectEntryCache.get(dirKey) : null;
      if (cachedEntry && cachedEntry.projectMtime === projectMtime) {
        if (cachedEntry.unsupported) {
          unsupported++;
          continue;
        }
        let mediaStillValid = false;
        try {
          const st = fs.statSync(cachedEntry.item.media);
          mediaStillValid = st.isFile() && Math.trunc(st.mtimeMs) === cachedEntry.item.mtime && st.size === cachedEntry.item.size;
        } catch { mediaStillValid = false; }
        if (mediaStillValid) {
          nextCatalog.set(cachedEntry.item.id, cachedEntry.item);
          continue;
        }
      }

      let project;
      try { project = JSON.parse(fs.readFileSync(projectFile, "utf8")); }
      catch { projectEntryCache.delete(dirKey); continue; }
      const declaredType = String(project.type || "unknown").toLowerCase();
      let media = safeProjectFile(projectDir, project.file);
      if (declaredType === "scene" && !media) {
        media = ["scene.pkg", "scenes/scene.pkg", "gifscene.pkg"]
          .map((candidate) => safeProjectFile(projectDir, candidate)).find(Boolean) || null;
      }
      const mediaType = media ? mediaKind(media) : null;
      const projectType = String(project.type || mediaType || "unknown").toLowerCase();
      const renderType = mediaType || (["scene", "web"].includes(projectType) ? projectType : null);
      if (!media || !renderType) {
        projectEntryCache.set(dirKey, { projectMtime, unsupported: true, item: null });
        unsupported++;
        continue;
      }
      const id = `steam-${crypto.createHash("sha1").update(dirKey).digest("hex").slice(0, 16)}`;
      const preview = safeProjectFile(projectDir, project.preview);
      let mediaStat = null;
      try { mediaStat = fs.statSync(media); } catch { /* 忽略瞬时读取错误 */ }
      const mediaMtime = mediaStat ? Math.trunc(mediaStat.mtimeMs) : 0;
      const mediaSize = mediaStat ? mediaStat.size : 0;
      let previewMtime = 0;
      try { if (preview) previewMtime = Math.trunc(fs.statSync(preview).mtimeMs); } catch { /* 忽略 */ }
      const relMedia = path.relative(projectDir, media).replace(/\\/g, "/");
      const sceneMode = renderType === "scene" ? (path.extname(media).toLowerCase() === ".pkg" ? "pkg" : "loose") : null;
      const pkgURL = sceneMode === "pkg"
        ? `http://${HOST}:${PORT}/project/${encodeURIComponent(id)}/${relMedia.split("/").map(encodeURIComponent).join("/")}?v=${mediaMtime}`
        : null;
      const properties = project.general && project.general.properties && typeof project.general.properties === "object" ? project.general.properties : {};
      const projectMeta = renderType === "scene" ? {
        file: project.file || relMedia,
        type: project.type || "scene",
        title: project.title || directory.name,
        general: {
          properties,
          supportsaudioprocessing: Boolean(project.general && project.general.supportsaudioprocessing)
        }
      } : null;
      const web = renderType === "web";
      const supportsAudio = Boolean(project.general?.supportsaudioprocessing);
      const isolated = web || (renderType === "scene" && (supportsAudio || runtime.needsScripts(media)));
      const entryItem = {
        projectMtime,
        isolated,
        supportsAudio,
        contentRating: workshopQuery.rating(project.contentrating),
        tags: Array.isArray(project.tags) ? project.tags.filter((x) => typeof x === "string").slice(0, 32) : [],
        labels: web ? project.general?.localization?.["zh-chs"] || {} : undefined,
        webEntry: web ? relMedia.split("/").map(encodeURIComponent).join("/") : null,
        id,
        name: project.title || directory.name,
        title: project.title || directory.name,
        type: renderType,
        projectType,
        source: "Steam Wallpaper Engine",
        steam: true,
        compatible: true,
        url: mediaType ? `http://${HOST}:${PORT}/media?id=${encodeURIComponent(id)}&v=${mediaMtime}` : null,
        projectURL: ["scene", "web"].includes(renderType) ? `http://${HOST}:${PORT}/project/${encodeURIComponent(id)}/` : null,
        previewURL: preview && IMAGE_EXTENSIONS.has(path.extname(preview).toLowerCase()) ? `http://${HOST}:${PORT}/preview?id=${encodeURIComponent(id)}&v=${previewMtime}` : null,
        pkgURL,
        sceneMode,
        mtime: mediaMtime,
        size: mediaSize,
        projectMeta,
        properties,
        media,
        preview,
        directory: projectDir,
        workshopId: root.includes(`${path.sep}workshop${path.sep}`) ? directory.name : null
      };
      projectEntryCache.set(dirKey, { projectMtime, unsupported: false, item: entryItem });
      nextCatalog.set(id, entryItem);
    }
  }
  for (const cachedDir of projectEntryCache.keys()) {
    if (!seenDirs.has(cachedDir)) projectEntryCache.delete(cachedDir);
  }
  catalog = nextCatalog;
  lastScan = Date.now();
  lastRootsSig = rootsSignature(rootsFound);
  const revHash = crypto.createHash("sha1");
  for (const item of catalog.values()) {
    revHash.update(`${item.id}:${item.projectMtime}:${item.mtime}:${item.size}|`);
  }
  catalogRev = `p${PORT}-v4-${catalog.size}-${revHash.digest("hex").slice(0, 12)}`;
  const result = {
    ok: true,
    version: BRIDGE_VERSION,
    app: "Pick Steam Bridge",
    appId: 431960,
    port: PORT,
    libraryCount: rootsFound.length,
    count: catalog.size,
    unsupported,
    catalogRev,
    scanMilliseconds: Date.now() - started,
    wallpapers: [...catalog.values()].map(publicItem)
  };
  lastCatalogResult = result;
  console.log(`[${new Date().toLocaleTimeString()}] 扫描完成：${catalog.size} 个浏览器可运行项目，${unsupported} 个应用程序/未知项目不兼容（耗时 ${result.scanMilliseconds}ms）。`);
  return result;
}

function getCatalog({ force = false } = {}) {
  if (!force && lastCatalogResult && catalog.size > 0) {
    const roots = wallpaperRoots(false);
    if (rootsSignature(roots) === lastRootsSig && Date.now() - lastScan < 300000) {
      return { ...lastCatalogResult, cached: true, scanMilliseconds: 0 };
    }
  }
  return scanCatalog(force);
}

function publicItem(item) {
  return {
    id: item.id, name: item.name, title: item.title, type: item.type,
    projectType: item.projectType, source: item.source, steam: true,
    contentRating: item.contentRating, tags: item.tags,
    compatible: item.compatible, url: item.url, projectURL: item.projectURL, previewURL: item.previewURL,
    pkgURL: item.pkgURL, sceneMode: item.sceneMode, mtime: item.mtime, size: item.size, projectMeta: item.projectMeta,
    properties: item.properties || {},
    isolated: item.isolated, supportsAudio: item.supportsAudio, labels: item.labels, webEntry: item.webEntry,
    workshopId: item.workshopId
  };
}

function allowedRequest(req, res, pathname = "") {
  if (req.headers.host !== HOST + ":" + PORT) { res.writeHead(403); res.end(); return false; }
  const origin = req.headers.origin;
  const referer = req.headers.referer || "";
  const secFetchSite = req.headers["sec-fetch-site"] || "";
  const isApiRoute = pathname.startsWith("/api/");
  const isExtensionOrigin = Boolean(origin && /^chrome-extension:\/\/[a-z]+$/i.test(origin));
  const isExternalWebReferer = /^https?:\/\//i.test(referer) && !referer.startsWith(`http://${HOST}:${PORT}/`);

  // 拒绝普通网页及网页内嵌沙箱 iframe（Origin: null + cross-site）刺探 /api/* 接口
  if (
    isExternalWebReferer ||
    (origin && !isExtensionOrigin && origin !== "null") ||
    (isApiRoute && (origin === "null" || (!isExtensionOrigin && Boolean(secFetchSite) && secFetchSite !== "none")))
  ) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("仅允许浏览器扩展访问");
    return false;
  }
  res.setHeader("Access-Control-Allow-Origin", isExtensionOrigin ? origin : (origin === "null" ? "null" : "*"));
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS, POST");
  res.setHeader("Access-Control-Allow-Headers", "Range, Content-Type, If-None-Match, If-Modified-Since, X-Pick-Wallpaper");
  res.setHeader("Access-Control-Allow-Private-Network", "true");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  res.setHeader("X-Content-Type-Options", "nosniff");
  return true;
}

function sendJSON(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body)
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 8192) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error("Payload too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function serveFile(req, res, file, url) {
  if (!file || !fs.existsSync(file)) return sendJSON(res, 404, { error: "文件不存在或已被移动" });
  const stat = fs.statSync(file);
  const extension = path.extname(file).toLowerCase();
  const etag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
  const cacheControl = url && url.searchParams.get("v")
    ? "public, max-age=31536000, immutable"
    : "public, max-age=3600";
  const headers = {
    "Content-Type": MIME[extension] || "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Content-Disposition": "inline",
    "Cache-Control": cacheControl,
    ETag: etag,
    "Last-Modified": stat.mtime.toUTCString()
  };
  if (!req.headers.range && req.headers["if-none-match"] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match) { res.writeHead(416, { "Content-Range": `bytes */${stat.size}` }); return res.end(); }
    let start = match[1] ? Number(match[1]) : Math.max(0, stat.size - Number(match[2] || 0));
    let end = match[1] && match[2] ? Number(match[2]) : stat.size - 1;
    end = Math.min(end, stat.size - 1);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= stat.size) {
      res.writeHead(416, { "Content-Range": `bytes */${stat.size}` }); return res.end();
    }
    res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${stat.size}`, "Content-Length": end - start + 1 });
    if (req.method === "HEAD") return res.end();
    const stream = fs.createReadStream(file, { start, end });
    res.on("close", () => stream.destroy());
    stream.on("error", () => res.destroy()).pipe(res);
  } else {
    res.writeHead(200, { ...headers, "Content-Length": stat.size });
    if (req.method === "HEAD") return res.end();
    const stream = fs.createReadStream(file);
    res.on("close", () => stream.destroy());
    stream.on("error", () => res.destroy()).pipe(res);
  }
}

const POST_ROUTES = new Set(["/api/audio", "/api/media", "/api/media-control"]);

const server = http.createServer(async (req, res) => {
  req.on("error", () => {});
  try {
    res.on("error", () => {});
    let url;
    try {
      url = new URL(req.url, `http://${HOST}:${PORT}`);
    } catch {
      return sendJSON(res, 400, { error: "Invalid URL" });
    }
    if (!allowedRequest(req, res, url.pathname)) return;
    if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
    if (!["GET", "HEAD"].includes(req.method) && !(req.method === "POST" && POST_ROUTES.has(url.pathname))) {
      return sendJSON(res, 405, { error: "Method not allowed" });
    }

    if (url.pathname === "/api/status") {
      const roots = wallpaperRoots(false);
      if (rootsSignature(roots) !== lastRootsSig || Date.now() - lastScan > 300000) scanCatalog(false);
      return sendJSON(res, 200, {
        ok: true,
        version: BRIDGE_VERSION,
        app: "Pick Steam Bridge",
        appId: 431960,
        port: PORT,
        features: ["wallpapers", "workshop", "downloads", "audio", "media", "media-control", "music"],
        count: catalog.size,
        libraryCount: rootsFound.length,
        catalogRev,
        lastScan
      });
    }

    if (url.pathname === "/api/wallpapers") {
      const force = url.searchParams.get("refresh") === "1";
      try {
        const data = getCatalog({ force });
        const etag = `W/"${data.catalogRev}"`;
        if (!force && req.headers["if-none-match"] === etag) {
          res.writeHead(304, { ETag: etag, "Cache-Control": "no-cache" });
          return res.end();
        }
        const body = JSON.stringify(data);
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-cache",
          ETag: etag,
          "Content-Length": Buffer.byteLength(body)
        });
        return res.end(body);
      } catch (error) {
        return sendJSON(res, 500, { ok: false, error: error.message });
      }
    }

    if (url.pathname === "/api/downloads") {
      const rawIds = url.searchParams.get("ids") || "";
      const filterIds = rawIds ? rawIds.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 100) : [];
      try {
        return sendJSON(res, 200, scanWorkshopDownloads(filterIds));
      } catch (error) {
        return sendJSON(res, 500, { ok: false, error: error.message, items: {}, downloading: [] });
      }
    }

    if (url.pathname === "/api/workshop") {
      const input = workshopQuery.normalize(Object.fromEntries(url.searchParams));
      try {
        return sendJSON(res, 200, await getWorkshop(input.query, input.sort, input.page, input));
      } catch (error) {
        return sendJSON(res, 502, {
          ok: false,
          error: `无法连接 Steam 创意工坊：${error.message}`,
          sourceURL: "https://steamcommunity.com/app/431960/workshop/"
        });
      }
    }

    if (url.pathname === "/api/audio" || url.pathname === "/api/media") {
      return runtime.subscribe(req, res, url.pathname.slice(5));
    }

    if (url.pathname === "/api/media-control") {
      if (!runtime.isTrustedExtensionRequest(req)) {
        return sendJSON(res, 403, { ok: false, error: "仅允许受信任的 Pick 扩展控制媒体播放" });
      }
      try {
        const body = await readJsonBody(req, 4096);
        const action = String(body?.action || "").trim().toLowerCase();
        if (!["playpause", "next", "prev"].includes(action)) {
          return sendJSON(res, 400, { ok: false, error: "无效的 action，仅支持 playpause / next / prev" });
        }
        const result = await runtime.controlMedia(action);
        return sendJSON(res, 200, result);
      } catch (error) {
        return sendJSON(res, 400, { ok: false, error: error?.message || "请求体无效" });
      }
    }

    if (url.pathname === "/api/music/search") {
      const platform = url.searchParams.get("platform") || "netease";
      const q = url.searchParams.get("q") || "";
      const limit = url.searchParams.get("limit") || "15";
      const result = await musicApi.searchMusic({ platform, q, limit });
      return sendJSON(res, 200, result);
    }

    if (url.pathname === "/api/music/playlist") {
      const platform = url.searchParams.get("platform") || "netease";
      const id = url.searchParams.get("id") || "";
      const mode = url.searchParams.get("mode") || "playlist";
      const playlistId = url.searchParams.get("playlistId") || "";
      const result = await musicApi.fetchPlaylist({ platform, id, mode, playlistId });
      return sendJSON(res, 200, result);
    }

    if (url.pathname === "/api/music/url") {
      const platform = url.searchParams.get("platform") || "netease";
      const id = url.searchParams.get("id") || "";
      const result = await musicApi.resolveSongUrl({ platform, id });
      return sendJSON(res, 200, result);
    }

    if (url.pathname.startsWith("/runtime/")) {
      const file = url.pathname.slice(9);
      if (!["web-api.js", "scene.html", "scene.js", "webwallgl.global.min.js"].includes(file)) {
        return sendJSON(res, 404, { error: "未知组件" });
      }
      if (file === "scene.html") {
        const base = "http://" + HOST + ":" + PORT;
        res.setHeader(
          "Content-Security-Policy",
          "sandbox allow-scripts; default-src 'none'; script-src " + base + "/runtime/ 'unsafe-eval'; connect-src " + base + "/project/ blob: data:; style-src 'unsafe-inline'; font-src blob: data: " + base + "; img-src blob: data: " + base + "; media-src blob: " + base + "; worker-src blob:; base-uri 'none'"
        );
      }
      const targetPath = file.startsWith("webwallgl")
        ? path.join(__dirname, "..", "vendor", file)
        : path.join(__dirname, file);
      return serveFile(req, res, targetPath, url);
    }

    const projectMatch = url.pathname.match(/^\/project\/([^/]+)(?:\/(.*))?$/);
    if (projectMatch) {
      try {
        const item = catalog.get(decodeURIComponent(projectMatch[1]));
        if (!item) return sendJSON(res, 404, { error: "项目不在目录中，请重新扫描" });
        const relativeFile = projectMatch[2] ? decodeURIComponent(projectMatch[2]) : "project.json";
        const file = safeProjectFile(item.directory, relativeFile);
        if (!file) return sendJSON(res, 404, { error: "项目资源不存在" });
        if (item.type === "web" && file === item.media && url.searchParams.get("pick") === "web") {
          return runtime.webEntry(res, item, "http://" + HOST + ":" + PORT);
        }
        if (/\.(?:html?|svg)$/i.test(file)) res.setHeader("Content-Security-Policy", "sandbox allow-scripts");
        return serveFile(req, res, file, url);
      } catch { return sendJSON(res, 400, { error: "项目地址无效" }); }
    }

    if (url.pathname === "/media" || url.pathname === "/preview") {
      const item = catalog.get(url.searchParams.get("id"));
      if (!item) return sendJSON(res, 404, { error: "壁纸不在目录中，请重新扫描" });
      const file = url.pathname === "/media" ? item.media : item.preview;
      if (!file || !mediaKind(file)) return sendJSON(res, 404, { error: "无此媒体" });
      return serveFile(req, res, file, url);
    }

    sendJSON(res, 404, { error: "Not found" });
  } catch {
    if (!res.headersSent) sendJSON(res, 500, { error: "本地资源暂不可用" });
    else res.destroy();
  }
});

// The native host shares the exact same Steam library discovery and containment checks.
if (require.main !== module) {
  module.exports = { wallpaperRoots, safeProjectFile, scanWorkshopDownloads, parseVdf };
} else {
  let listening = false;
  process.on("uncaughtException", (error) => {
    console.error("[Prism 桥接异常保护] 未捕获异常：", error?.message || error);
    if (!listening) process.exit(1);
  });
  process.on("unhandledRejection", (reason) => {
    console.error("[Prism 桥接异常保护] 未处理 Promise 拒绝：", reason);
  });

  server.on("error", (error) => {
    console.error(`Prism 桥接服务启动失败：${error.message}`);
    if (error.code === "EADDRINUSE") console.error(`端口 ${PORT} 已被占用；若扩展能连接，可能已有 Prism 桥接服务正在运行。`);
    process.exitCode = 1;
  });

  server.listen(PORT, HOST, () => {
    listening = true;
    console.log("============================================================");
    console.log(" Pick - 本地壁纸 & 音乐桥接服务已启动");
    console.log(` 地址：http://${HOST}:${PORT}`);
    console.log(" 仅监听本机；独立于原版端口运行。");
    console.log("============================================================");
    scanCatalog();
  });
}
