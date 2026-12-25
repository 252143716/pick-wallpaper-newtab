"use strict";

(() => {
  const BRIDGE_PRIMARY = "http://127.0.0.1:43198";
  const BRIDGE_FALLBACK = "http://127.0.0.1:43197";
  const NATIVE_HOST = "com.pickwallpaper.prism";
  const SUB_KEY = "prismSubscriptionsV1";

  const STORAGE_KEYS = {
    SETTINGS: "prism-settings",
    DESKTOP: "prism-desktop",
    ITEMS: "prism-items",
    PROFILES: "prism-profiles",
    STEAM_CATALOG: "prism-steam-catalog",
    STEAM_REV: "prism-steam-rev",
    ACTIVE_POSTER: "pick-active-poster",
    VIEWPORT: "prism-viewport"
  };

  const ENGINES = {
    bing: {
      id: "bing",
      name: "Bing",
      url: "https://www.bing.com/search?q=",
      placeholder: "在 Bing 搜索，或输入网站 / 快捷方式…"
    },
    baidu: {
      id: "baidu",
      name: "百度",
      url: "https://www.baidu.com/s?wd=",
      placeholder: "在百度搜索，或输入网站 / 快捷方式…"
    },
    google: {
      id: "google",
      name: "Google",
      url: "https://www.google.com/search?q=",
      placeholder: "在 Google 搜索，或输入网站 / 快捷方式…"
    }
  };

  const BUILTINS = [
    {
      id: "forest",
      name: "森林晨光",
      type: "image",
      css: "radial-gradient(ellipse at 68% 20%,#f4df93aa,transparent 43%),radial-gradient(ellipse at 20% 85%,#195875,transparent 50%),linear-gradient(125deg,#0a2c34 5%,#226444 42%,#759663 75%,#bed19b)"
    },
    {
      id: "aurora",
      name: "极地极光",
      type: "image",
      css: "radial-gradient(ellipse at 50% 110%,#19365f 0%,transparent 55%),radial-gradient(ellipse at 20% 0%,#43d9ad99,transparent 45%),radial-gradient(ellipse at 80% 5%,#715db899,transparent 50%),linear-gradient(145deg,#071626,#102b49 55%,#07101f)"
    },
    {
      id: "sunset",
      name: "落日余晖",
      type: "image",
      css: "radial-gradient(circle at 72% 38%,#ffd6a5 0%,#ff977766 15%,transparent 40%),linear-gradient(160deg,#42356d 0%,#bd6277 45%,#f3a66f 70%,#303c5c 100%)"
    },
    {
      id: "ocean",
      name: "深海蓝调",
      type: "image",
      css: "radial-gradient(ellipse at 15% 15%,#19b5c455,transparent 50%),radial-gradient(ellipse at 85% 75%,#145eb077,transparent 55%),linear-gradient(135deg,#031522,#075576 50%,#061b39)"
    }
  ];

  const TUNING_KEYS = [
    "fit", "brightness", "blur", "overlay",
    "speed", "sound", "fps", "quality", "renderDpr",
    "spectrum", "mediaInfo"
  ];

  const DEFAULT_SETTINGS = {
    // Pick UI & Motion
    glassTheme: "ultra-clear",
    glassBlur: 11,
    glassAlpha: 0.13,
    textColorMode: "auto",
    customTextColor: "#ffffff",
    uiColorMode: "auto",
    customUiBgColor: "#ffffff",
    customUiAccentColor: "#7dd3fc",
    lastWallpaperTone: "dark",
    mouseFollowStrength: 1.0,
    wheelPaging: true,
    perfMode: "normal",
    layoutMode: "prism",
    onlineSuggest: true,
    weatherCity: { name: "北京", lat: 39.9042, lon: 116.4074 },
    musicEnabled: true,
    clockSeconds: false,
    // Search & Classic
    engine: "bing",
    showBookmarks: true,
    // Wallpaper Engine Core
    activeWallpaper: "forest",
    fit: "cover",
    brightness: 100,
    blur: 0,
    overlay: 18,
    speed: 1,
    sound: false,
    fps: 60,
    quality: "auto",
    renderDpr: 0,
    spectrum: false,
    mediaInfo: false,
    timelineMode: "auto",
    favorites: [],
    wallpaperOverrides: {},
    rotateMode: "off",
    rotateScope: "all",
    lastRotation: 0,
    librarySort: "favorite"
  };

  const DEFAULT_WIDGETS = {
    "clock-weather": { x: 2.5, y: 11, w: 320, h: 152, opacity: 1, locked: false, hidden: false },
    shortcuts: { x: 2.5, y: 31, w: 320, h: 256, opacity: 1, locked: false, hidden: false },
    music: { x: 2.5, y: 63, w: 320, h: 144, opacity: 1, locked: false, hidden: false },
    folders: { x: 75, y: 11, w: 320, h: 248, opacity: 1, locked: false, hidden: false },
    "quick-widgets": { x: 75, y: 42, w: 320, h: 224, opacity: 1, locked: false, hidden: false },
    dock: { x: 75, y: 74, w: 320, h: 72, opacity: 1, locked: false, hidden: false }
  };

  const DEFAULT_ITEMS = [
    { id: "bilibili", kind: "link", name: "哔哩哔哩", url: "https://www.bilibili.com", icon: "bili", color: "#fb7299" },
    { id: "github", kind: "link", name: "GitHub", url: "https://github.com", icon: "GH", color: "#5965a8" },
    { id: "zhihu", kind: "link", name: "知乎", url: "https://www.zhihu.com", icon: "知", color: "#0785dc" },
    { id: "taobao", kind: "link", name: "淘宝", url: "https://www.taobao.com", icon: "淘", color: "#ff5000" },
    { id: "jd", kind: "link", name: "京东", url: "https://www.jd.com", icon: "JD", color: "#e1251b" },
    { id: "weibo", kind: "link", name: "新浪微博", url: "https://weibo.com", icon: "微", color: "#f6c244" },
    { id: "weread", kind: "link", name: "微信读书", url: "https://weread.qq.com", icon: "读", color: "#32a7ed" },
    { id: "steam", kind: "link", name: "Steam 商店", url: "https://store.steampowered.com", icon: "ST", color: "#1b2838" },
    {
      id: "folder-media",
      kind: "folder",
      name: "常用影音",
      icon: "影",
      color: "#38bdf8",
      children: [
        { id: "netease", kind: "link", name: "网易云音乐", url: "https://music.163.com", icon: "云", color: "#e60026" },
        { id: "qqmusic", kind: "link", name: "QQ 音乐", url: "https://y.qq.com", icon: "Q", color: "#31c27c" },
        { id: "kugou", kind: "link", name: "酷狗音乐", url: "https://www.kugou.com", icon: "K", color: "#f6b93b" },
        { id: "douyin", kind: "link", name: "抖音", url: "https://www.douyin.com", icon: "音", color: "#111827" },
        { id: "iqiyi", kind: "link", name: "爱奇艺", url: "https://www.iqiyi.com", icon: "爱", color: "#64a70b" },
        { id: "douyu", kind: "link", name: "斗鱼直播", url: "https://www.douyu.com", icon: "鱼", color: "#ff7700" }
      ]
    },
    {
      id: "folder-tools",
      kind: "folder",
      name: "效率工具",
      icon: "效",
      color: "#a78bfa",
      children: [
        { id: "deepseek", kind: "link", name: "DeepSeek", url: "https://chat.deepseek.com", icon: "DS", color: "#4f6ef7" },
        { id: "notion", kind: "link", name: "Notion", url: "https://www.notion.so", icon: "N", color: "#374151" },
        { id: "figma", kind: "link", name: "Figma", url: "https://www.figma.com", icon: "Fg", color: "#a259ff" },
        { id: "juejin", kind: "link", name: "稀土掘金", url: "https://juejin.cn", icon: "掘", color: "#1e80ff" },
        { id: "mdn", kind: "link", name: "MDN 文档", url: "https://developer.mozilla.org", icon: "M", color: "#0ea5e9" }
      ]
    }
  ];

  const DEFAULT_TOOLS = [
    { id: "random-wp", icon: "✦", label: "随机换壁纸", action: "random-wallpaper" },
    { id: "quick-hub", icon: "⊞", label: "快捷中心", action: "open-hub" },
    { id: "music-hub", icon: "♪", label: "搜歌 / 歌单", action: "open-music" },
    { id: "add-item", icon: "＋", label: "添加快捷方式", action: "add-shortcut" }
  ];

  const CITY_PRESETS = [
    { name: "北京", lat: 39.9042, lon: 116.4074 },
    { name: "上海", lat: 31.2304, lon: 121.4737 },
    { name: "广州", lat: 23.1291, lon: 113.2644 },
    { name: "深圳", lat: 22.5431, lon: 114.0579 },
    { name: "杭州", lat: 30.2741, lon: 120.1551 },
    { name: "成都", lat: 30.5728, lon: 104.0668 },
    { name: "武汉", lat: 30.5928, lon: 114.3055 },
    { name: "南京", lat: 32.0603, lon: 118.7969 },
    { name: "西安", lat: 34.3416, lon: 108.9398 },
    { name: "重庆", lat: 29.5630, lon: 106.5516 }
  ];

  const PrismConfig = Object.freeze({
    BRIDGE_PRIMARY,
    BRIDGE_FALLBACK,
    NATIVE_HOST,
    SUB_KEY,
    STORAGE_KEYS,
    ENGINES,
    BUILTINS,
    TUNING_KEYS,
    DEFAULT_SETTINGS,
    DEFAULT_WIDGETS,
    DEFAULT_ITEMS,
    DEFAULT_TOOLS,
    CITY_PRESETS
  });

  if (typeof window !== "undefined") window.PrismConfig = PrismConfig;
  if (typeof module !== "undefined" && module.exports) module.exports = PrismConfig;
})();
