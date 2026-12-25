"use strict";

(() => {
  const QUICK_PRESETS = [
    { name: "哔哩哔哩", url: "https://www.bilibili.com", icon: "bili", color: "#fb7299", category: "影音" },
    { name: "GitHub", url: "https://github.com", icon: "GH", color: "#5965a8", category: "开发" },
    { name: "知乎", url: "https://www.zhihu.com", icon: "知", color: "#0785dc", category: "社区" },
    { name: "网易云音乐", url: "https://music.163.com", icon: "云", color: "#e60026", category: "音乐" },
    { name: "QQ 音乐", url: "https://y.qq.com", icon: "Q", color: "#31c27c", category: "音乐" },
    { name: "抖音", url: "https://www.douyin.com", icon: "音", color: "#1f2937", category: "影音" },
    { name: "淘宝", url: "https://www.taobao.com", icon: "淘", color: "#ff5000", category: "购物" },
    { name: "京东", url: "https://www.jd.com", icon: "JD", color: "#e1251b", category: "购物" },
    { name: "DeepSeek", url: "https://chat.deepseek.com", icon: "DS", color: "#4f6ef7", category: "效率" },
    { name: "Notion", url: "https://www.notion.so", icon: "N", color: "#374151", category: "效率" },
    { name: "微信读书", url: "https://weread.qq.com", icon: "读", color: "#32a7ed", category: "阅读" },
    { name: "稀土掘金", url: "https://juejin.cn", icon: "掘", color: "#1e80ff", category: "开发" },
    { name: "YouTube", url: "https://www.youtube.com", icon: "YT", color: "#ef4444", category: "影音" },
    { name: "Steam 商店", url: "https://store.steampowered.com", icon: "ST", color: "#1b2838", category: "游戏" },
    { name: "新浪微博", url: "https://weibo.com", icon: "微", color: "#f6c244", category: "社区" },
    { name: "Figma", url: "https://www.figma.com", icon: "Fg", color: "#a259ff", category: "设计" }
  ];

  const PALETTE = ["#38bdf8", "#34d399", "#a78bfa", "#f472b6", "#fb923c", "#60a5fa", "#2dd4bf", "#818cf8"];

  let mounted = false;
  let rootEl = null;
  let category = "all";
  let query = "";
  let searchTimer = 0;
  let dragBound = false;
  let refs = null;

  function showToast(message) {
    if (typeof window.PrismDesktop?.showToast === "function") {
      window.PrismDesktop.showToast(message);
      return;
    }
    const toast = document.getElementById("toast");
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("is-visible");
    clearTimeout(toast._prismTimer);
    toast._prismTimer = setTimeout(() => toast.classList.remove("is-visible"), 2600);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function makeSvg(pathD, size = 14) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.style.width = size + "px";
    svg.style.height = size + "px";
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", pathD);
    svg.append(path);
    return svg;
  }

  function safeUrl(raw) {
    let value = String(raw || "").trim();
    if (!value) return "";
    if (!/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(value)) value = "https://" + value;
    try {
      const parsed = new URL(value);
      if (!["http:", "https:"].includes(parsed.protocol)) return "";
      return parsed.href;
    } catch {
      return "";
    }
  }

  function normalizeHost(url) {
    try {
      return new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
    } catch {
      return "";
    }
  }

  function getStoreItems() {
    const items = window.PrismStore?.items;
    return Array.isArray(items) ? items : [];
  }

  function collectCounts(items) {
    let folders = 0;
    let links = 0;
    for (const item of items) {
      if (!item) continue;
      if (item.kind === "folder") {
        folders++;
        if (Array.isArray(item.children)) {
          links += item.children.filter((c) => c && c.kind !== "folder").length;
        }
      } else {
        links++;
      }
    }
    return { folders, links };
  }

  function collectExistingHosts(items) {
    const hosts = new Set();
    const visit = (list) => {
      for (const item of list || []) {
        if (!item) continue;
        if (item.url) {
          const host = normalizeHost(item.url);
          if (host) hosts.add(host);
        }
        if (Array.isArray(item.children)) visit(item.children);
      }
    };
    visit(items);
    return hosts;
  }

  function openAddDialog(kind) {
    if (typeof window.PrismDesktop?.openItemDialog === "function") {
      window.PrismDesktop.openItemDialog({ mode: "add", kind });
      return;
    }
    setCategory("quick-add");
    if (kind === "folder") refs?.folderName?.focus();
    else refs?.linkName?.focus();
  }

  function createFallbackTileSlot(item, opts = {}) {
    const kind = item.kind || (Array.isArray(item.children) ? "folder" : "link");
    const slot = el("div", "prism-tile-slot");
    slot.dataset.itemId = String(item.id || "");
    slot.dataset.itemKind = kind;
    if (opts.folderId) slot.dataset.folderId = String(opts.folderId);
    slot.draggable = true;

    const tile = el("div", "prism-tile" + (kind === "folder" ? " prism-tile--folder" : ""));
    tile.setAttribute("data-prism-3d", "1");
    tile.dataset.itemId = String(item.id || "");
    tile.dataset.itemKind = kind;
    tile.tabIndex = 0;
    tile.setAttribute("role", "button");
    tile.setAttribute("aria-label", item.name || "快捷方式");

    const glass = el("div", "prism-tile__glass");
    const sheen = el("div", "prism-tile__sheen");
    const content = el("div", "prism-tile__content");
    const icon = el("div", "prism-tile__icon");

    if (kind === "folder") {
      const mini = el("div", "prism-folder-mini-grid");
      const children = Array.isArray(item.children) ? item.children.slice(0, 4) : [];
      for (let i = 0; i < 4; i++) {
        const cell = el("span", "prism-folder-mini-cell");
        if (children[i]) {
          cell.textContent = String(children[i].icon || children[i].name || "•").slice(0, 2);
          cell.style.setProperty("--glyph-bg", children[i].color || "#7dd3fc");
        } else {
          cell.classList.add("is-empty");
        }
        mini.append(cell);
      }
      icon.append(mini);
    } else {
      const glyph = el("span", "prism-tile__glyph", String(item.icon || item.name || "•").slice(0, 3));
      glyph.style.setProperty("--glyph-bg", item.color || "#38bdf8");
      icon.append(glyph);
    }

    const label = el("span", "prism-tile__label", item.name || "");
    const ribbon = el("div", "prism-tile__ribbon");
    content.append(icon, label);
    tile.append(glass, sheen, content, ribbon);
    slot.append(tile);

    const activate = () => {
      if (kind === "folder") {
        window.PrismFolders?.openFolder(item.id, tile);
      } else if (item.url) {
        const href = safeUrl(item.url);
        if (href) window.open(href, "_blank", "noopener,noreferrer");
      }
    };
    tile.addEventListener("click", activate);
    tile.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        activate();
      }
    });
    return slot;
  }

  function buildTileSlot(item, opts = {}) {
    if (typeof window.PrismDesktop?.createTileSlot === "function") {
      const slot = window.PrismDesktop.createTileSlot(item, {
        context: "quick-hub",
        variant: "hub",
        ...opts
      });
      if (slot) return slot;
    }
    return createFallbackTileSlot(item, opts);
  }

  function unregisterGridTiles(container) {
    if (!container || typeof window.PrismPhysics?.unregister !== "function") return;
    container.querySelectorAll('.prism-tile[data-prism-3d="1"]').forEach((tile) => {
      window.PrismPhysics.unregister(tile);
    });
  }

  function createOriginBadge(folderName) {
    const badge = el("span", "quick-hub-origin-tag", folderName);
    badge.title = "位于文件夹：" + folderName;
    return badge;
  }

  function buildDOM() {
    const shell = el("div", "quick-hub-shell");

    // Top glass header matching styles/desktop.css (.quick-hub-header, .quick-hub-title, .quick-hub-controls, .quick-hub-tabs)
    const header = el("header", "quick-hub-header");

    const titleGroup = el("div");
    Object.assign(titleGroup.style, { display: "flex", alignItems: "center", gap: "10px" });
    const title = el("h2", "quick-hub-title", "快捷中心");
    const stats = el("span", "wp-badge-count");
    stats.id = "quickHubStats";
    titleGroup.append(title, stats);

    const controls = el("div", "quick-hub-controls");

    const searchWrap = el("div");
    Object.assign(searchWrap.style, { position: "relative", width: "220px", maxWidth: "46vw" });
    const searchInput = el("input");
    searchInput.id = "quickHubSearch";
    searchInput.type = "search";
    searchInput.autocomplete = "off";
    searchInput.placeholder = "筛选网站与文件夹…";
    searchInput.setAttribute("aria-label", "筛选快捷方式与文件夹");
    searchInput.style.paddingRight = "28px";

    const clearBtn = el("button", "prism-btn prism-btn--ghost prism-btn--sm", "×");
    clearBtn.type = "button";
    clearBtn.title = "清空筛选";
    clearBtn.setAttribute("aria-label", "清空筛选");
    clearBtn.hidden = true;
    Object.assign(clearBtn.style, {
      position: "absolute",
      right: "4px",
      top: "50%",
      transform: "translateY(-50%)",
      padding: "2px 6px"
    });
    searchWrap.append(searchInput, clearBtn);

    const tabsBar = el("nav", "quick-hub-tabs");
    tabsBar.setAttribute("role", "tablist");
    tabsBar.setAttribute("aria-label", "快捷中心分类");

    const tabDefs = [
      { id: "all", label: "全部" },
      { id: "folders", label: "文件夹" },
      { id: "links", label: "常用网站" },
      { id: "quick-add", label: "快速添加" }
    ];
    const tabButtons = new Map();
    for (const def of tabDefs) {
      const btn = el("button", "quick-hub-tab", def.label);
      btn.type = "button";
      btn.dataset.hubTab = def.id;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(def.id === category));
      if (def.id === category) btn.classList.add("is-active");
      btn.addEventListener("click", () => setCategory(def.id));
      tabsBar.append(btn);
      tabButtons.set(def.id, btn);
    }

    const newFolderBtn = el("button", "prism-btn", "新建文件夹");
    newFolderBtn.id = "quickHubAddFolder";
    newFolderBtn.type = "button";
    newFolderBtn.prepend(makeSvg("M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Zm9 4v4m-2-2h4"));

    const newLinkBtn = el("button", "prism-btn prism-btn--primary", "添加网站");
    newLinkBtn.id = "quickHubAddLink";
    newLinkBtn.type = "button";
    newLinkBtn.prepend(makeSvg("M12 5v14M5 12h14"));

    controls.append(searchWrap, tabsBar, newFolderBtn, newLinkBtn);
    header.append(titleGroup, controls);

    // Scrollable main content
    const body = el("div", "quick-hub-body");

    const statusLine = el("div", "quick-hub-status");
    statusLine.hidden = true;

    const mainGrid = el("div", "quick-hub-grid prism-tile-grid");
    mainGrid.id = "quickHubGrid";
    mainGrid.dataset.hubGrid = "1";

    const nestedSection = el("section");
    nestedSection.hidden = true;
    nestedSection.style.marginTop = "22px";
    const nestedTitle = el("h3", "quick-hub-section-title", "文件夹内的网站");
    const nestedGrid = el("div", "quick-hub-grid prism-tile-grid");
    nestedSection.append(nestedTitle, nestedGrid);

    const quickAddPanel = el("section", "quick-hub-quick-add");
    quickAddPanel.id = "quickHubQuickAdd";
    quickAddPanel.hidden = true;

    const formsRow = el("div", "quick-hub-forms-row");

    const linkCard = el("form", "quick-hub-form-card");
    const linkHeading = el("h3", "quick-hub-form-card__title", "快速添加网站");
    const linkName = el("input");
    linkName.type = "text";
    linkName.placeholder = "网站名称（如：哔哩哔哩）";
    linkName.maxLength = 24;
    linkName.required = true;
    const linkUrl = el("input");
    linkUrl.type = "text";
    linkUrl.placeholder = "网址（如：bilibili.com）";
    linkUrl.required = true;
    const linkTarget = el("select");
    linkTarget.setAttribute("aria-label", "保存位置");
    const linkSubmit = el("button", "prism-btn prism-btn--primary", "立即添加");
    linkSubmit.type = "submit";
    const linkRow = el("div");
    Object.assign(linkRow.style, { display: "grid", gridTemplateColumns: "1fr 1.2fr auto auto", gap: "8px", alignItems: "center" });
    linkRow.append(linkName, linkUrl, linkTarget, linkSubmit);
    linkCard.append(linkHeading, linkRow);

    const folderCard = el("form", "quick-hub-form-card");
    const folderHeading = el("h3", "quick-hub-form-card__title quick-hub-form-card__title--mint", "快速新建文件夹");
    const folderName = el("input");
    folderName.type = "text";
    folderName.placeholder = "文件夹名称（如：设计灵感）";
    folderName.maxLength = 20;
    folderName.required = true;
    const folderSubmit = el("button", "prism-btn", "创建文件夹");
    folderSubmit.type = "submit";
    const folderRow = el("div");
    Object.assign(folderRow.style, { display: "flex", gap: "8px", alignItems: "center" });
    folderRow.append(folderName, folderSubmit);
    folderCard.append(folderHeading, folderRow);

    formsRow.append(linkCard, folderCard);

    const presetHeading = el("h3", "quick-hub-section-title", "精选常用网站 · 一键添加到桌面");

    const presetGrid = el("div", "quick-hub-preset-grid");

    quickAddPanel.append(formsRow, presetHeading, presetGrid);
    body.append(statusLine, mainGrid, nestedSection, quickAddPanel);
    shell.append(header, body);
    rootEl.replaceChildren(shell);

    refs = {
      shell,
      stats,
      searchInput,
      clearBtn,
      newFolderBtn,
      newLinkBtn,
      tabButtons,
      statusLine,
      mainGrid,
      nestedSection,
      nestedGrid,
      quickAddPanel,
      linkCard,
      linkName,
      linkUrl,
      linkTarget,
      folderCard,
      folderName,
      presetGrid
    };

    bindEvents();
  }

  function addLinkToStore({ name, url, icon, color, targetFolderId }) {
    const store = window.PrismStore;
    if (!store || !Array.isArray(store.items)) {
      showToast("数据存储尚未就绪");
      return false;
    }
    const href = safeUrl(url);
    if (!href) {
      showToast("请输入有效的 http / https 网址");
      return false;
    }
    const cleanName = String(name || "").trim().slice(0, 24) || normalizeHost(href) || "新网站";
    const newItem = {
      id: "link-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6),
      kind: "link",
      name: cleanName,
      url: href,
      icon: (icon || cleanName.slice(0, 2)).slice(0, 4),
      color: color || PALETTE[store.items.length % PALETTE.length]
    };

    if (targetFolderId) {
      const folder = store.items.find((it) => it && it.kind === "folder" && it.id === targetFolderId);
      if (folder) {
        if (!Array.isArray(folder.children)) folder.children = [];
        folder.children.push(newItem);
      } else {
        store.items.push(newItem);
      }
    } else {
      store.items.push(newItem);
    }

    store.saveItems?.();
    showToast(`已添加「${cleanName}」`);
    return true;
  }

  function addFolderToStore(name) {
    const store = window.PrismStore;
    if (!store || !Array.isArray(store.items)) {
      showToast("数据存储尚未就绪");
      return false;
    }
    const cleanName = String(name || "").trim().slice(0, 20);
    if (!cleanName) {
      showToast("请输入文件夹名称");
      return false;
    }
    const newFolder = {
      id: "folder-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6),
      kind: "folder",
      name: cleanName,
      children: []
    };
    store.items.push(newFolder);
    store.saveItems?.();
    showToast(`已创建文件夹「${cleanName}」`);
    return true;
  }

  function bindEvents() {
    refs.newFolderBtn.addEventListener("click", () => openAddDialog("folder"));
    refs.newLinkBtn.addEventListener("click", () => openAddDialog("link"));

    refs.searchInput.addEventListener("input", () => {
      const val = refs.searchInput.value.trim();
      refs.clearBtn.hidden = !val;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        query = val.toLowerCase();
        render();
      }, 90);
    });

    refs.searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && refs.searchInput.value) {
        event.stopPropagation();
        refs.searchInput.value = "";
        refs.clearBtn.hidden = true;
        query = "";
        render();
      }
    });

    refs.clearBtn.addEventListener("click", () => {
      refs.searchInput.value = "";
      refs.clearBtn.hidden = true;
      query = "";
      render();
      refs.searchInput.focus();
    });

    refs.linkCard.addEventListener("submit", (event) => {
      event.preventDefault();
      if (addLinkToStore({
        name: refs.linkName.value,
        url: refs.linkUrl.value,
        targetFolderId: refs.linkTarget.value
      })) {
        refs.linkName.value = "";
        refs.linkUrl.value = "";
      }
    });

    refs.folderCard.addEventListener("submit", (event) => {
      event.preventDefault();
      if (addFolderToStore(refs.folderName.value)) {
        refs.folderName.value = "";
      }
    });

    attachDragSupport();
  }

  function attachDragSupport() {
    if (dragBound || !refs?.mainGrid || typeof window.PrismFolders?.attachDragToFolder !== "function") return;
    dragBound = true;
    window.PrismFolders.attachDragToFolder(refs.mainGrid, {
      onMerge() {
        render();
      },
      onReorder() {
        render();
      }
    });
  }

  function renderQuickAdd(items) {
    const prevVal = refs.linkTarget.value;
    refs.linkTarget.replaceChildren();
    refs.linkTarget.add(new Option("添加到桌面", ""));
    for (const item of items) {
      if (item?.kind === "folder") {
        refs.linkTarget.add(new Option("放入：" + item.name, item.id));
      }
    }
    if ([...refs.linkTarget.options].some((o) => o.value === prevVal)) {
      refs.linkTarget.value = prevVal;
    }

    const existingHosts = collectExistingHosts(items);
    const frag = document.createDocumentFragment();
    for (const preset of QUICK_PRESETS) {
      const added = existingHosts.has(normalizeHost(preset.url));
      const card = el("div", "quick-hub-preset-card");

      const badge = el("span", "quick-hub-preset-card__badge", preset.icon);
      badge.style.background = preset.color;

      const info = el("div", "quick-hub-preset-card__info");
      const title = el("strong", "quick-hub-preset-card__title", preset.name);
      const meta = el("span", "quick-hub-preset-card__meta", `${preset.category} · ${normalizeHost(preset.url)}`);
      info.append(title, meta);

      const btn = el("button", "prism-btn prism-btn--sm" + (added ? " prism-btn--ghost" : ""), added ? "已添加" : "+ 添加");
      btn.type = "button";
      btn.disabled = added;
      btn.addEventListener("click", () => {
        addLinkToStore({
          name: preset.name,
          url: preset.url,
          icon: preset.icon,
          color: preset.color,
          targetFolderId: refs.linkTarget.value
        });
      });

      card.append(badge, info, btn);
      frag.append(card);
    }
    refs.presetGrid.replaceChildren(frag);
  }

  function flattenSearchMatches(items, q) {
    const results = [];
    for (const item of items) {
      if (!item) continue;
      if (item.kind === "folder") {
        if (String(item.name || "").toLowerCase().includes(q)) {
          results.push({ item, parentFolder: null });
        }
        if (Array.isArray(item.children)) {
          for (const child of item.children) {
            if (!child) continue;
            const hay = `${child.name || ""} ${child.url || ""} ${child.icon || ""}`.toLowerCase();
            if (hay.includes(q)) {
              results.push({ item: child, parentFolder: item });
            }
          }
        }
      } else {
        const hay = `${item.name || ""} ${item.url || ""} ${item.icon || ""}`.toLowerCase();
        if (hay.includes(q)) {
          results.push({ item, parentFolder: null });
        }
      }
    }
    return results;
  }

  function renderEmptyState(container, title, buttonLabel, onAction) {
    const box = el("div", "wp-empty");
    const p = el("p", "", title);
    p.style.margin = "0 0 12px";
    box.append(p);
    if (buttonLabel && onAction) {
      const btn = el("button", "prism-btn prism-btn--primary", buttonLabel);
      btn.type = "button";
      btn.addEventListener("click", onAction);
      box.append(btn);
    }
    container.append(box);
  }

  function render() {
    if (!mounted || !refs) return;
    attachDragSupport();

    const items = getStoreItems();
    const counts = collectCounts(items);
    refs.stats.textContent = `${counts.folders} 文件夹 · ${counts.links} 网站`;

    for (const [id, btn] of refs.tabButtons) {
      const active = id === category;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    }

    unregisterGridTiles(refs.mainGrid);
    unregisterGridTiles(refs.nestedGrid);
    refs.mainGrid.replaceChildren();
    refs.nestedGrid.replaceChildren();
    refs.nestedSection.hidden = true;
    refs.statusLine.hidden = true;

    const isSearching = Boolean(query);

    if (!isSearching && category === "quick-add") {
      refs.mainGrid.hidden = true;
      refs.quickAddPanel.hidden = false;
      renderQuickAdd(items);
      return;
    }

    refs.mainGrid.hidden = false;
    refs.quickAddPanel.hidden = true;

    if (isSearching) {
      const matches = flattenSearchMatches(items, query);
      refs.statusLine.hidden = false;
      refs.statusLine.textContent = `搜索 “${refs.searchInput.value.trim()}” · 找到 ${matches.length} 项（含文件夹内网站）`;
      if (!matches.length) {
        renderEmptyState(refs.mainGrid, "没有找到匹配的快捷方式或文件夹", "清空筛选", () => {
          refs.searchInput.value = "";
          refs.clearBtn.hidden = true;
          query = "";
          render();
        });
        return;
      }
      const frag = document.createDocumentFragment();
      for (const entry of matches) {
        const slot = buildTileSlot(entry.item, {
          folderId: entry.parentFolder?.id || null
        });
        if (entry.parentFolder) {
          slot.append(createOriginBadge(entry.parentFolder.name));
        }
        frag.append(slot);
      }
      refs.mainGrid.append(frag);
      window.PrismPhysics?.registerContainer(refs.mainGrid);
      return;
    }

    if (category === "folders") {
      const folders = items.filter((it) => it && it.kind === "folder");
      if (!folders.length) {
        renderEmptyState(refs.mainGrid, "还没有文件夹，可将图标叠放拖拽自动建夹或点击下方按钮新建", "新建文件夹", () => openAddDialog("folder"));
        return;
      }
      const frag = document.createDocumentFragment();
      for (const folder of folders) frag.append(buildTileSlot(folder));
      refs.mainGrid.append(frag);
      window.PrismPhysics?.registerContainer(refs.mainGrid);
      return;
    }

    if (category === "links") {
      const rootLinks = items.filter((it) => it && it.kind !== "folder");
      const nestedLinks = [];
      for (const item of items) {
        if (item?.kind === "folder" && Array.isArray(item.children)) {
          for (const child of item.children) {
            if (child && child.kind !== "folder") nestedLinks.push({ item: child, folder: item });
          }
        }
      }

      if (!rootLinks.length && !nestedLinks.length) {
        renderEmptyState(refs.mainGrid, "还没有常用网站，立即添加一个吧", "添加网站", () => openAddDialog("link"));
        return;
      }

      if (rootLinks.length) {
        const frag = document.createDocumentFragment();
        for (const link of rootLinks) frag.append(buildTileSlot(link));
        refs.mainGrid.append(frag);
        window.PrismPhysics?.registerContainer(refs.mainGrid);
      } else {
        refs.mainGrid.hidden = true;
      }

      if (nestedLinks.length) {
        refs.nestedSection.hidden = false;
        const frag = document.createDocumentFragment();
        for (const entry of nestedLinks) {
          const slot = buildTileSlot(entry.item, { folderId: entry.folder.id });
          slot.append(createOriginBadge(entry.folder.name));
          frag.append(slot);
        }
        refs.nestedGrid.append(frag);
        window.PrismPhysics?.registerContainer(refs.nestedGrid);
      }
      return;
    }

    // Default "all": folders + root shortcuts
    if (!items.length) {
      renderEmptyState(refs.mainGrid, "快捷中心空空如也，去快速添加常用网站吧", "快速添加", () => setCategory("quick-add"));
      return;
    }
    const folders = items.filter((it) => it && it.kind === "folder");
    const links = items.filter((it) => it && it.kind !== "folder");
    const frag = document.createDocumentFragment();
    for (const item of [...folders, ...links]) {
      frag.append(buildTileSlot(item));
    }
    refs.mainGrid.append(frag);
    window.PrismPhysics?.registerContainer(refs.mainGrid);
  }

  function setCategory(next) {
    if (!["all", "folders", "links", "quick-add"].includes(next)) return;
    category = next;
    if (mounted) render();
  }

  function ensureMounted() {
    if (mounted) {
      render();
      return true;
    }
    rootEl = document.getElementById("pageQuickHub");
    if (!rootEl) return false;
    mounted = true;
    buildDOM();
    if (typeof window.PrismStore?.on === "function") {
      window.PrismStore.on("items-changed", render);
    }
    render();
    return true;
  }

  function isMounted() {
    return mounted;
  }

  function refresh() {
    if (mounted) render();
  }

  function focusSearch() {
    if (!mounted) ensureMounted();
    refs?.searchInput?.focus();
  }

  window.PrismQuickHub = {
    ensureMounted,
    isMounted,
    refresh,
    focusSearch,
    setCategory
  };
})();
