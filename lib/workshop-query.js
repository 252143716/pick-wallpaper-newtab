"use strict";
// Shared by the extension and the native host. Only Steam's Wallpaper Engine
// workshop is addressable. User input is never used as a URL or command.
const WorkshopQuery = (() => {
  const genres = {
    Anime: "动漫", Landscape: "风景", Game: "游戏", Nature: "自然", "Sci-Fi": "科幻", Cyberpunk: "赛博朋克",
    "Pixel art": "像素", Music: "音乐", Animal: "动物", Fantasy: "奇幻", Vehicle: "载具", Technology: "科技",
    Abstract: "抽象", Cartoon: "卡通", CGI: "CGI", Girls: "女生", Guys: "男生", Medieval: "中世纪", Memes: "表情包",
    MMD: "MMD", Relaxing: "治愈", Retro: "复古", Sports: "运动", Television: "影视", Unspecified: "未分类"
  };
  const ratings = { Everyone: "全年龄", Questionable: "需注意", Mature: "成人" };
  function rating(tags) {
    // When multiple tags disagree, prefer the more restrictive classification.
    const values = Array.isArray(tags) ? tags : [tags];
    return ["Mature", "Questionable", "Everyone"].find((key) => values.some((t) => String(t).toLowerCase() === key.toLowerCase())) || "Unknown";
  }
  const ratingText = (key) => ratings[rating(key)] || "未分级";
  const types = { Scene: "场景", Video: "视频", Web: "网页" };
  const features = { "Audio responsive": "音频响应", "Media Integration": "媒体信息", Customizable: "可自定义", Approved: "官方精选", "3D": "3D", HDR: "HDR" };
  const sorts = { trend: "热门", mostrecent: "最新", toprated: "好评", totaluniquesubscribers: "订阅最多" };
  const periods = { 1: "今天", 7: "近一周", 30: "近一月", 365: "近一年", "-1": "全部时间" };
  const itemURL = (id) => "https://steamcommunity.com/sharedfiles/filedetails/?id=" + id;
  const valid = (options, key, other = "") => (typeof key === "string" && Object.hasOwn(options, key) ? key : other);
  function itemId(value) {
    if (/^\d{8,20}$/.test(value)) return value;
    try {
      const url = new URL(value.replace(/^steam:\/\/openurl\//i, ""));
      const id = url.searchParams.get("id");
      if (url.hostname === "steamcommunity.com" && /^\/(sharedfiles|workshop)\/filedetails\/?$/i.test(url.pathname) && /^\d{8,20}$/.test(id)) {
        return id;
      }
    } catch { /* 忽略 */ }
    return "";
  }
  function normalize(input = {}) {
    const raw = String(input.query || "").trim().slice(0, 512);
    const id = itemId(raw);
    const sort = valid(sorts, input.sort, "trend");
    return {
      query: id || raw.slice(0, 100),
      sort,
      page: id ? 1 : Math.max(1, Math.min(1000, Math.trunc(Number(input.page)) || 1)),
      days: sort === "trend" ? valid(periods, String(input.days), "7") : "-1",
      genre: valid(genres, input.genre),
      type: valid(types, input.type),
      feature: valid(features, input.feature),
      age: valid(ratings, input.age)
    };
  }
  function source(input) {
    const q = normalize(input);
    if (itemId(q.query)) return itemURL(q.query);
    const params = new URLSearchParams({
      appid: "431960",
      browsesort: q.sort,
      actualsort: q.sort,
      section: "readytouseitems",
      days: q.days,
      p: String(q.page),
      numperpage: "30",
      l: "schinese"
    });
    if (q.query) params.set("searchtext", q.query);
    for (const tag of [q.genre, q.type, q.feature, q.age]) if (tag) params.append("requiredtags[]", tag);
    return "https://steamcommunity.com/workshop/browse/?" + params;
  }
  return { genres, types, features, ratings, rating, ratingText, sorts, periods, itemURL, itemId, normalize, source };
})();
if (typeof window !== "undefined") window.WorkshopQuery = WorkshopQuery;
if (typeof module !== "undefined") module.exports = WorkshopQuery;
