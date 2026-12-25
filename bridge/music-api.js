"use strict";

// Server-side music search, playlist import, and playable URL resolver for Pick Prism.
// Fetches only public endpoints of mainstream platforms (NetEase, QQ, Kugou, Bilibili) with strict timeouts.

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CACHE_TTL_MS = 120000;
const CACHE_MAX_ENTRIES = 80;
const responseCache = new Map();

function getCached(key) {
  const hit = responseCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    responseCache.delete(key);
    return null;
  }
  return hit.value;
}

function setCached(key, value) {
  if (responseCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = responseCache.keys().next().value;
    if (oldest !== undefined) responseCache.delete(oldest);
  }
  responseCache.set(key, { at: Date.now(), value });
}

function webSearchFallback(platform, query) {
  const q = encodeURIComponent(query || "");
  switch (platform) {
    case "qq": return `https://y.qq.com/n/ryqq/search?w=${q}`;
    case "kugou": return `https://www.kugou.com/yy/html/search.html#searchType=song&searchKeyWord=${q}`;
    case "bilibili": return `https://search.bilibili.com/all?keyword=${q}`;
    case "netease":
    default: return `https://music.163.com/#/search/m/?s=${q}&type=1`;
  }
}

function cleanHttpUrl(url) {
  const s = String(url || "").trim();
  if (!s) return "";
  if (s.startsWith("//")) return "https:" + s;
  if (s.startsWith("http://")) return "https://" + s.slice(7);
  return /^https:\/\//i.test(s) ? s : "";
}

function stripTags(str) {
  return String(str || "").replace(/<[^>]*>/g, "").trim();
}

async function fetchJSON(url, { method = "GET", headers = {}, body, timeoutMs = 7000 } = {}) {
  const res = await fetch(url, {
    method,
    headers: { "User-Agent": UA, "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.7", ...headers },
    body,
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    // Handle JSONP wrapper if returned by QQ/Kugou
    const match = text.match(/^[a-zA-Z0-9_$.]+\(([\s\S]+)\)\s*;?\s*$/);
    if (match) return JSON.parse(match[1]);
    throw new Error("返回内容不是有效 JSON");
  }
}

async function searchNetease(q, limit) {
  const form = new URLSearchParams({ s: q, type: "1", offset: "0", limit: String(limit), total: "true" });
  let data = null;
  try {
    data = await fetchJSON("https://music.163.com/api/cloudsearch/pc", {
      method: "POST",
      headers: {
        Referer: "https://music.163.com/",
        Origin: "https://music.163.com",
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: "os=pc; appver=2.9.7"
      },
      body: form.toString()
    });
  } catch {
    data = await fetchJSON(`https://music.163.com/api/search/get/web?${form.toString()}`, {
      headers: { Referer: "https://music.163.com/" }
    });
  }
  const songs = data?.result?.songs;
  if (!Array.isArray(songs)) return [];
  return songs.slice(0, limit).map((s) => {
    const id = String(s.id || "");
    const artists = Array.isArray(s.ar || s.artists) ? (s.ar || s.artists).map((a) => a.name).filter(Boolean).join(" / ") : "";
    const albumObj = s.al || s.album || {};
    const cover = cleanHttpUrl(albumObj.picUrl || albumObj.blurPicUrl || "");
    const durationMs = Number(s.dt || s.duration || 0);
    return {
      id,
      title: String(s.name || ""),
      artist: artists || "未知歌手",
      album: String(albumObj.name || ""),
      cover: cover ? (cover.includes("?") ? cover : `${cover}?param=180y180`) : "",
      duration: Math.round(durationMs / 1000),
      platform: "netease",
      webUrl: `https://music.163.com/#/song?id=${encodeURIComponent(id)}`,
      streamUrl: id ? `https://music.163.com/song/media/outer/url?id=${encodeURIComponent(id)}.mp3` : ""
    };
  }).filter((item) => item.id && item.title);
}

async function searchQQ(q, limit) {
  let list = [];
  try {
    const payload = {
      comm: { ct: "19", cv: "1859", uin: "0" },
      req: {
        method: "DoSearchForQQMusicDesktop",
        module: "music.search.SearchCgiService",
        param: { grp: 1, num_per_page: limit, page_num: 1, query: q, search_type: 0 }
      }
    };
    const data = await fetchJSON("https://u.y.qq.com/cgi-bin/musicu.fcg", {
      method: "POST",
      headers: { Referer: "https://y.qq.com/", Origin: "https://y.qq.com", "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    list = data?.req?.data?.body?.song?.list || [];
  } catch {
    const data = await fetchJSON(
      `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=${encodeURIComponent(q)}&format=json&p=1&n=${limit}`,
      { headers: { Referer: "https://y.qq.com/" } }
    );
    list = data?.data?.song?.list || [];
  }
  if (!Array.isArray(list)) return [];
  return list.slice(0, limit).map((s) => {
    const mid = String(s.mid || s.songmid || s.id || "");
    const albumMid = String(s.album?.mid || s.albummid || "");
    const artists = Array.isArray(s.singer) ? s.singer.map((a) => a.name).filter(Boolean).join(" / ") : "";
    return {
      id: mid,
      title: stripTags(s.title || s.name || s.songname || ""),
      artist: artists || "未知歌手",
      album: stripTags(s.album?.name || s.albumname || ""),
      cover: albumMid ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${encodeURIComponent(albumMid)}.jpg` : "",
      duration: Math.round(Number(s.interval || 0)),
      platform: "qq",
      webUrl: mid ? `https://y.qq.com/n/ryqq/songDetail/${encodeURIComponent(mid)}` : webSearchFallback("qq", q),
      streamUrl: ""
    };
  }).filter((item) => item.id && item.title);
}

async function searchKugou(q, limit) {
  let list = [];
  try {
    const data = await fetchJSON(
      `https://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword=${encodeURIComponent(q)}&page=1&pagesize=${limit}&showtype=1`,
      { headers: { Referer: "https://www.kugou.com/" } }
    );
    list = data?.data?.info || [];
  } catch {
    const data = await fetchJSON(
      `https://songsearch.kugou.com/song_search_v2?keyword=${encodeURIComponent(q)}&page=1&pagesize=${limit}&platform=WebFilter`,
      { headers: { Referer: "https://www.kugou.com/" } }
    );
    list = data?.data?.lists || [];
  }
  if (!Array.isArray(list)) return [];
  return list.slice(0, limit).map((s) => {
    const hash = String(s.hash || s.FileHash || "");
    const audioId = String(s.album_audio_id || s.MixSongID || "");
    const title = stripTags(s.songname || s.SongName || s.filename || "");
    const artist = stripTags(s.singername || s.SingerName || "") || "未知歌手";
    const cover = cleanHttpUrl(String(s.trans_param?.union_cover || s.img || "").replace("{size}", "240"));
    return {
      id: hash || audioId,
      title,
      artist,
      album: stripTags(s.album_name || s.AlbumName || ""),
      cover,
      duration: Math.round(Number(s.duration || s.Duration || 0)),
      platform: "kugou",
      webUrl: audioId
        ? `https://www.kugou.com/mixsong/${encodeURIComponent(audioId)}.html`
        : webSearchFallback("kugou", `${title} ${artist}`),
      streamUrl: ""
    };
  }).filter((item) => item.id && item.title);
}

async function searchBilibili(q, limit) {
  let items = [];
  try {
    const data = await fetchJSON(
      `https://api.bilibili.com/audio/music-service-c/s?search_type=music&page=1&pagesize=${limit}&keyword=${encodeURIComponent(q)}`,
      { headers: { Referer: "https://www.bilibili.com/" } }
    );
    const list = data?.data?.result || [];
    if (Array.isArray(list) && list.length) {
      items = list.slice(0, limit).map((s) => {
        const id = String(s.id || "");
        return {
          id,
          title: stripTags(s.title || ""),
          artist: stripTags(s.author || s.up_name || "") || "B站音乐人",
          album: "Bilibili 音频",
          cover: cleanHttpUrl(s.cover || ""),
          duration: Math.round(Number(s.duration || 0)),
          platform: "bilibili",
          webUrl: `https://www.bilibili.com/audio/au${encodeURIComponent(id)}`,
          streamUrl: ""
        };
      }).filter((item) => item.id && item.title);
    }
  } catch { /* 回退到 B 站音乐区视频搜索 */ }

  if (!items.length) {
    try {
      const data = await fetchJSON(
        `https://api.bilibili.com/x/web-interface/search/type?search_type=video&tids=3&keyword=${encodeURIComponent(q)}&page=1&page_size=${limit}`,
        { headers: { Referer: "https://www.bilibili.com/", Cookie: "buvid3=PRISM-NEWTAB-GUEST" } }
      );
      const list = data?.data?.result || [];
      if (Array.isArray(list)) {
        items = list.slice(0, limit).map((v) => {
          const bvid = String(v.bvid || "");
          const durParts = String(v.duration || "0:0").split(":").map(Number);
          const duration = durParts.length === 2 ? durParts[0] * 60 + durParts[1] : 0;
          return {
            id: bvid || String(v.aid || ""),
            title: stripTags(v.title || ""),
            artist: stripTags(v.author || "") || "UP主",
            album: "B站音乐区",
            cover: cleanHttpUrl(v.pic || ""),
            duration: Number.isFinite(duration) ? duration : 0,
            platform: "bilibili",
            webUrl: bvid ? `https://www.bilibili.com/video/${encodeURIComponent(bvid)}` : webSearchFallback("bilibili", q),
            streamUrl: ""
          };
        }).filter((item) => item.id && item.title);
      }
    } catch { /* 静默返回空列表 */ }
  }
  return items;
}

async function searchMusic({ platform = "netease", q = "", limit = 15 } = {}) {
  const plat = ["netease", "qq", "kugou", "bilibili"].includes(String(platform).toLowerCase())
    ? String(platform).toLowerCase()
    : "netease";
  const query = String(q || "").trim().slice(0, 120);
  const count = Math.max(1, Math.min(30, Math.trunc(Number(limit)) || 15));
  const webSearchUrl = webSearchFallback(plat, query);
  if (!query) {
    return { ok: true, platform: plat, query: "", items: [], webSearchUrl };
  }
  const cacheKey = `search|${plat}|${query.toLowerCase()}|${count}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;
  try {
    let items = [];
    if (plat === "netease") items = await searchNetease(query, count);
    else if (plat === "qq") items = await searchQQ(query, count);
    else if (plat === "kugou") items = await searchKugou(query, count);
    else if (plat === "bilibili") items = await searchBilibili(query, count);
    const out = { ok: true, platform: plat, query, items, webSearchUrl };
    if (items.length) setCached(cacheKey, out);
    return out;
  } catch (err) {
    return {
      ok: false,
      platform: plat,
      query,
      items: [],
      webSearchUrl,
      error: `搜索暂时受限（${err?.message || "网络超时"}），可点击直达官网搜索`
    };
  }
}

async function resolveShortLink(raw) {
  const str = String(raw || "").trim();
  const urlMatch = str.match(/https?:\/\/[^\s]+/i);
  if (!urlMatch) return str;
  try {
    const parsed = new URL(urlMatch[0]);
    if (!["163cn.tv", "c6.y.qq.com"].includes(parsed.hostname.toLowerCase())) return parsed.href;
    const res = await fetch(parsed.href, {
      method: "GET",
      redirect: "manual",
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(4500)
    });
    const loc = res.headers.get("location");
    if (loc && /^https?:\/\/(?:[\w.-]+\.)?(?:music\.163\.com|y\.qq\.com)\//i.test(loc)) return loc;
  } catch { /* 忽略 */ }
  return urlMatch[0];
}

function parseNumericId(input, platform, mode) {
  const s = String(input || "").trim();
  if (/^\d{4,20}$/.test(s)) return s;
  try {
    const clean = s.replace("/#/", "/");
    const u = new URL(clean);
    const qid = u.searchParams.get("id") || u.searchParams.get("disstid") || u.searchParams.get("uid");
    if (qid && /^\d{4,20}$/.test(qid)) return qid;
    const pathMatch = u.pathname.match(/\/(?:playlist|details|user\/home)\/(\d{4,20})/i) || u.pathname.match(/(\d{5,20})/);
    if (pathMatch) return pathMatch[1];
  } catch { /* 非 URL 尝试直接提取 */ }
  const paramMatch = s.match(/(?:[?&#](?:id|disstid|uid)=|playlist\/|user\/home\?id=)(\d{4,20})/i);
  if (paramMatch) return paramMatch[1];
  if (mode === "user" || platform === "netease" || platform === "qq") {
    const loose = s.match(/\b(\d{5,20})\b/);
    if (loose) return loose[1];
  }
  return "";
}

async function fetchNeteasePlaylistDetail(pid) {
  let pl = null;
  try {
    const data = await fetchJSON(`https://music.163.com/api/v6/playlist/detail?id=${encodeURIComponent(pid)}&n=200`, {
      headers: { Referer: "https://music.163.com/", Cookie: "os=pc; appver=2.9.7" }
    });
    pl = data?.playlist || null;
  } catch { /* 回退旧版接口 */ }

  if (!pl) {
    const data = await fetchJSON(`https://music.163.com/api/playlist/detail?id=${encodeURIComponent(pid)}`, {
      headers: { Referer: "https://music.163.com/" }
    });
    pl = data?.result || data?.playlist || null;
  }
  if (!pl) throw new Error("未找到该网易云歌单，请确认歌单已公开");

  const rawTracks = Array.isArray(pl.tracks) ? pl.tracks : [];
  const tracks = rawTracks.slice(0, 200).map((s) => {
    const id = String(s.id || "");
    const artists = Array.isArray(s.ar || s.artists) ? (s.ar || s.artists).map((a) => a.name).filter(Boolean).join(" / ") : "";
    const albumObj = s.al || s.album || {};
    const cover = cleanHttpUrl(albumObj.picUrl || "");
    return {
      id,
      title: String(s.name || ""),
      artist: artists || "未知歌手",
      album: String(albumObj.name || ""),
      cover: cover ? (cover.includes("?") ? cover : `${cover}?param=180y180`) : "",
      duration: Math.round(Number(s.dt || s.duration || 0) / 1000),
      platform: "netease",
      webUrl: `https://music.163.com/#/song?id=${encodeURIComponent(id)}`,
      streamUrl: id ? `https://music.163.com/song/media/outer/url?id=${encodeURIComponent(id)}.mp3` : ""
    };
  }).filter((t) => t.id && t.title);

  return {
    id: String(pl.id || pid),
    name: String(pl.name || `网易云歌单 ${pid}`),
    cover: cleanHttpUrl(pl.coverImgUrl || ""),
    creator: String(pl.creator?.nickname || ""),
    trackCount: Number(pl.trackCount || tracks.length),
    tracks
  };
}

async function fetchNeteaseUserPlaylists(uid, selectedPlaylistId = "") {
  const data = await fetchJSON(
    `https://music.163.com/api/user/playlist?uid=${encodeURIComponent(uid)}&limit=30&offset=0`,
    { headers: { Referer: "https://music.163.com/", Cookie: "os=pc; appver=2.9.7" } }
  );
  const rawList = data?.playlist;
  if (!Array.isArray(rawList) || !rawList.length) {
    throw new Error("未找到该网易云用户的公开歌单（请确认 UID 正确且主页公开）");
  }
  const playlists = rawList.map((p) => ({
    id: String(p.id || ""),
    name: String(p.name || ""),
    cover: cleanHttpUrl(p.coverImgUrl || ""),
    creator: String(p.creator?.nickname || ""),
    trackCount: Number(p.trackCount || 0)
  })).filter((p) => p.id);

  const targetId = selectedPlaylistId && playlists.some((p) => p.id === selectedPlaylistId)
    ? selectedPlaylistId
    : playlists[0]?.id;
  let playlist = null;
  if (targetId) {
    try { playlist = await fetchNeteasePlaylistDetail(targetId); } catch { playlist = null; }
  }
  return { uid, playlists, playlist };
}

async function fetchQQPlaylistDetail(pid) {
  let cd = null;
  const endpoints = [
    `https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&disstid=${encodeURIComponent(pid)}&format=json`,
    `https://i.y.qq.com/qzone-music/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&disstid=${encodeURIComponent(pid)}&format=json`
  ];
  for (const ep of endpoints) {
    try {
      const data = await fetchJSON(ep, { headers: { Referer: "https://y.qq.com/", Origin: "https://y.qq.com" } });
      if (Array.isArray(data?.cdlist) && data.cdlist[0]) {
        cd = data.cdlist[0];
        break;
      }
    } catch { /* 尝试下一个端点 */ }
  }
  if (!cd) throw new Error("未找到该 QQ 音乐歌单，请确认歌单链接或 ID 正确且已公开");

  const rawTracks = Array.isArray(cd.songlist) ? cd.songlist : [];
  const tracks = rawTracks.slice(0, 200).map((s) => {
    const mid = String(s.songmid || s.mid || s.songid || "");
    const albumMid = String(s.albummid || s.album?.mid || "");
    const artists = Array.isArray(s.singer) ? s.singer.map((a) => a.name).filter(Boolean).join(" / ") : "";
    return {
      id: mid,
      title: stripTags(s.songname || s.name || s.title || ""),
      artist: artists || "未知歌手",
      album: stripTags(s.albumname || s.album?.name || ""),
      cover: albumMid ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${encodeURIComponent(albumMid)}.jpg` : "",
      duration: Math.round(Number(s.interval || 0)),
      platform: "qq",
      webUrl: mid ? `https://y.qq.com/n/ryqq/songDetail/${encodeURIComponent(mid)}` : `https://y.qq.com/n/ryqq/playlist/${encodeURIComponent(pid)}`,
      streamUrl: ""
    };
  }).filter((t) => t.id && t.title);

  return {
    id: String(cd.disstid || pid),
    name: stripTags(cd.dissname || `QQ 歌单 ${pid}`),
    cover: cleanHttpUrl(cd.logo || ""),
    creator: stripTags(cd.nickname || ""),
    trackCount: Number(cd.songnum || tracks.length),
    tracks
  };
}

async function fetchPlaylist({ platform = "netease", id = "", mode = "playlist", playlistId = "" } = {}) {
  const plat = ["netease", "qq"].includes(String(platform).toLowerCase()) ? String(platform).toLowerCase() : "netease";
  const resolvedMode = mode === "user" && plat === "netease" ? "user" : "playlist";
  try {
    const expanded = await resolveShortLink(id);
    const numericId = parseNumericId(expanded, plat, resolvedMode);
    if (!numericId) {
      return {
        ok: false,
        platform: plat,
        mode: resolvedMode,
        playlist: null,
        playlists: [],
        error: resolvedMode === "user" ? "请输入有效的网易云用户 UID 或个人主页链接" : "请输入有效的歌单 ID 或分享链接"
      };
    }
    const targetPlaylistKey = parseNumericId(playlistId, "netease", "playlist");
    const cacheKey = `playlist|${plat}|${resolvedMode}|${numericId}|${targetPlaylistKey}`;
    const cached = getCached(cacheKey);
    if (cached) return cached;
    if (plat === "netease" && resolvedMode === "user") {
      const userRes = await fetchNeteaseUserPlaylists(numericId, targetPlaylistKey);
      const out = { ok: true, platform: plat, mode: resolvedMode, ...userRes };
      setCached(cacheKey, out);
      return out;
    }
    if (plat === "netease") {
      const playlist = await fetchNeteasePlaylistDetail(numericId);
      const out = { ok: true, platform: plat, mode: resolvedMode, playlist };
      setCached(cacheKey, out);
      return out;
    }
    const playlist = await fetchQQPlaylistDetail(numericId);
    const out = { ok: true, platform: plat, mode: resolvedMode, playlist };
    setCached(cacheKey, out);
    return out;
  } catch (err) {
    return {
      ok: false,
      platform: plat,
      mode: resolvedMode,
      playlist: null,
      playlists: [],
      error: err?.message || "歌单导入失败，请稍后重试"
    };
  }
}

async function resolveSongUrl({ platform = "netease", id = "" } = {}) {
  const plat = ["netease", "qq", "kugou", "bilibili"].includes(String(platform).toLowerCase())
    ? String(platform).toLowerCase()
    : "netease";
  const songId = String(id || "").trim().slice(0, 80);
  if (!songId) return { ok: false, playable: false, error: "缺少歌曲 ID" };

  if (plat === "netease") {
    const webUrl = `https://music.163.com/#/song?id=${encodeURIComponent(songId)}`;
    const outerUrl = `https://music.163.com/song/media/outer/url?id=${encodeURIComponent(songId)}.mp3`;
    try {
      const res = await fetch(outerUrl, {
        method: "HEAD",
        redirect: "manual",
        headers: { "User-Agent": UA, Referer: "https://music.163.com/" },
        signal: AbortSignal.timeout(5000)
      });
      const loc = res.headers.get("location") || "";
      if (loc && !/\/404/i.test(loc) && /^https?:\/\//i.test(loc)) {
        return { ok: true, platform: plat, id: songId, playable: true, url: cleanHttpUrl(loc) || outerUrl, webUrl };
      }
      if (res.ok && String(res.headers.get("content-type") || "").startsWith("audio/")) {
        return { ok: true, platform: plat, id: songId, playable: true, url: outerUrl, webUrl };
      }
    } catch { /* 回退网页播放 */ }
    return { ok: true, platform: plat, id: songId, playable: false, webUrl };
  }

  if (plat === "bilibili") {
    if (/^\d+$/.test(songId)) {
      const webUrl = `https://www.bilibili.com/audio/au${encodeURIComponent(songId)}`;
      try {
        const data = await fetchJSON(
          `https://www.bilibili.com/audio/music-service-c/web/url?sid=${encodeURIComponent(songId)}&privilege=2&quality=2`,
          { headers: { Referer: "https://www.bilibili.com/" }, timeoutMs: 5500 }
        );
        const cdnUrl = cleanHttpUrl(data?.data?.cdns?.[0] || "");
        if (cdnUrl) return { ok: true, platform: plat, id: songId, playable: true, url: cdnUrl, webUrl };
      } catch { /* 回退网页播放 */ }
      return { ok: true, platform: plat, id: songId, playable: false, webUrl };
    }
    return { ok: true, platform: plat, id: songId, playable: false, webUrl: `https://www.bilibili.com/video/${encodeURIComponent(songId)}` };
  }

  if (plat === "kugou") {
    const webUrl = `https://www.kugou.com/yy/html/search.html#searchType=song&searchKeyWord=${encodeURIComponent(songId)}`;
    try {
      const data = await fetchJSON(
        `https://wwwapi.kugou.com/yy/index.php?r=play/getdata&hash=${encodeURIComponent(songId)}`,
        { headers: { Referer: "https://www.kugou.com/", Cookie: "kg_mid=prism2026newtab000000000000000001" }, timeoutMs: 5500 }
      );
      const playUrl = cleanHttpUrl(data?.data?.play_url || "");
      if (playUrl) return { ok: true, platform: plat, id: songId, playable: true, url: playUrl, webUrl };
    } catch { /* 回退网页播放 */ }
    return { ok: true, platform: plat, id: songId, playable: false, webUrl };
  }

  return {
    ok: true,
    platform: plat,
    id: songId,
    playable: false,
    webUrl: `https://y.qq.com/n/ryqq/songDetail/${encodeURIComponent(songId)}`
  };
}

module.exports = { searchMusic, fetchPlaylist, resolveSongUrl };
