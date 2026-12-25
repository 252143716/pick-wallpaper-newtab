#!/usr/bin/env node
/**
 * Pick Prism New Tab — Real Browser (Edge Headless CDP) Interactive & Visual Verification
 * Viewport: 1440x900 full window (zero crops).
 * Screenshots saved directly to verifier's artifact directory.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const ARTIFACT_DIR = process.env.PRISM_ARTIFACT_DIR || path.join(os.tmpdir(), "pick-newtab-screenshots");
fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];
const BROWSER_BIN = EDGE_CANDIDATES.find((p) => fs.existsSync(p));
if (!BROWSER_BIN) {
  console.error('No Chromium/Edge executable found.');
  process.exit(1);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const full = path.resolve(ROOT, rel);
      if (!full.startsWith(ROOT)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      fs.readFile(full, (err, data) => {
        if (err) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        const ext = path.extname(full).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(data);
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

class CDPClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = new Map();
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
          else p.resolve(msg.result);
        }
      } else if (msg.method) {
        const list = this.eventHandlers.get(msg.method);
        if (list) for (const fn of list) fn(msg.params);
      }
    };
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  on(method, fn) {
    if (!this.eventHandlers.has(method)) this.eventHandlers.set(method, []);
    this.eventHandlers.get(method).push(fn);
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval exception: ${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description || ''}`);
    }
    return res.result?.value;
  }
  async screenshot(filename) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    const outPath = path.join(ARTIFACT_DIR, filename);
    fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
    return outPath;
  }
  async moveMouse(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, pointerType: 'mouse' });
  }
  async clickAt(x, y) {
    await this.moveMouse(x, y);
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1, pointerType: 'mouse' });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1, pointerType: 'mouse' });
  }
  async wheelAt(x, y, deltaY) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY, pointerType: 'mouse' });
  }
  async pressEscape() {
    await this.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
const screenshots = [];

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}\n         ${err?.message || err}`);
  }
}

async function launchBrowser() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-browser-verify-'));
  const proc = spawn(BROWSER_BIN, [
    '--headless=new',
    '--disable-gpu-sandbox',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    '--user-data-dir=' + profile,
    '--window-size=1440,900',
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  const wsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Browser DevTools startup timeout')), 15000);
    proc.stderr.on('data', (d) => {
      const m = d.toString().match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Browser exited early with code ${code}`));
    });
  });

  const debugPort = new URL(wsUrl).port;
  const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  const pageTarget = list.find((t) => t.type === 'page');
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });

  const cdp = new CDPClient(ws);
  return {
    cdp,
    close: async () => {
      try { ws.close(); } catch {}
      try { proc.kill(); } catch {}
      await sleep(300);
      try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
    },
  };
}

console.log('=== D. Real Browser Visual & Interactive Verification (1440x900) ===');

const { server, port } = await startStaticServer();
const browser = await launchBrowser();
const { cdp } = browser;

const uncaughtExceptions = [];
const consoleErrors = [];
const networkUrls = [];

try {
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });

  cdp.on('Runtime.exceptionThrown', (params) => {
    const desc = params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || JSON.stringify(params);
    uncaughtExceptions.push(desc);
  });
  cdp.on('Runtime.consoleAPICalled', (params) => {
    if (params.type === 'error') {
      const txt = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
      consoleErrors.push(txt);
    }
  });
  cdp.on('Network.requestWillBeSent', (params) => {
    if (params.request?.url) networkUrls.push(params.request.url);
  });

  const loadDone = new Promise((resolve) => cdp.on('Page.loadEventFired', resolve));
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/index.html` });
  await loadDone;
  await sleep(1200);

  // 1. Zero console errors & Lazy-Loading check
  await test('1. Zero uncaught JS errors on load & Page 2/3 initially empty (lazy-loaded)', async () => {
    assert.deepEqual(uncaughtExceptions, [], `Uncaught exceptions: ${uncaughtExceptions.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `Console errors: ${consoleErrors.join(' | ')}`);

    const state = await cdp.eval(`(() => ({
      vw: window.innerWidth,
      vh: window.innerHeight,
      theme: document.documentElement.dataset.glassTheme,
      perf: document.documentElement.dataset.perfMode,
      layout: document.documentElement.dataset.layoutMode,
      p1Empty: document.getElementById('pageQuickHub').childElementCount === 0,
      p2Empty: document.getElementById('pageWallpaperCenter').childElementCount === 0,
      p0Active: document.getElementById('pageDesktop').classList.contains('is-active'),
      clock: document.getElementById('clockTime').textContent.trim(),
      date: document.getElementById('clockDate').textContent.trim(),
      weatherText: document.getElementById('weatherBadge').textContent.trim().replace(/\\s+/g, ' ')
    }))()`);

    assert.equal(state.vw, 1440);
    assert.equal(state.vh, 900);
    assert.equal(state.theme, 'ultra-clear');
    assert.equal(state.layout, 'prism');
    assert.equal(state.p0Active, true);
    assert.equal(state.p1Empty, true, 'Page 2 (#pageQuickHub) must be empty at startup');
    assert.equal(state.p2Empty, true, 'Page 3 (#pageWallpaperCenter) must be empty at startup');
    assert.match(state.clock, /\d{2}:\d{2}/, `Clock not populated: ${state.clock}`);
    console.log(`         Clock=${state.clock} | Weather="${state.weatherText}"`);
  });

  // 2. Left-right open-center layout + non-blocking weather auto-refresh
  await test('2. Left-right glass layout leaves center open & weather triggers auto-refresh', async () => {
    const layoutInfo = await cdp.eval(`(() => {
      const widgets = [...document.querySelectorAll('#desktopCanvas .glass-widget')].map(el => {
        const r = el.getBoundingClientRect();
        return { id: el.dataset.widgetId, left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) };
      });
      // Check pairwise overlap
      const overlaps = [];
      for (let i = 0; i < widgets.length; i++) {
        for (let j = i + 1; j < widgets.length; j++) {
          const a = widgets[i], b = widgets[j];
          const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (ox > 2 && oy > 2) overlaps.push(a.id + ' vs ' + b.id);
        }
      }
      // Check center wallpaper area (x in [520..920], y in [180..740])
      const centerBlocked = widgets.filter(w => w.right > 520 && w.left < 920 && w.bottom > 180 && w.top < 740).map(w => w.id);
      return { widgets, overlaps, centerBlocked };
    })()`);

    assert.equal(layoutInfo.widgets.length, 6, 'Expected 6 glass widgets');
    assert.deepEqual(layoutInfo.overlaps, [], `Widget overlaps detected: ${layoutInfo.overlaps.join(', ')}`);
    assert.deepEqual(layoutInfo.centerBlocked, [], `Center wallpaper blocked by: ${layoutInfo.centerBlocked.join(', ')}`);

    const weatherRequested = networkUrls.some((u) => u.includes('api.open-meteo.com/v1/forecast'));
    assert.equal(weatherRequested, true, 'Weather auto-refresh request to api.open-meteo.com was not triggered on open');

    const shot1 = await cdp.screenshot('prism-01-desktop-ultraclear.png');
    screenshots.push({ path: shot1, desc: 'Page 1 Ultra-Clear Glass Desktop (1440x900)' });
    console.log(`         Widgets verified (0 overlaps, center open); weather auto-fetch triggered`);
  });

  // 3 & 4. Hover expansion zero-jump + 3D follow & magnetic + rAF settle
  await test('3-4. Zero-jump hover expansion + rainbow ribbon + 3D parallax + rAF auto-stop', async () => {
    // Move mouse away first so tiles are at rest
    await cdp.moveMouse(720, 450);
    await sleep(450);

    const before = await cdp.eval(`(() => {
      const slots = [...document.querySelectorAll('#desktopShortcutsGrid .prism-tile-slot')];
      return slots.map((s, idx) => {
        const r = s.getBoundingClientRect();
        return { idx, left: r.left, top: r.top, width: r.width, height: r.height };
      });
    })()`);
    assert.ok(before.length >= 2, 'Need >= 2 shortcut slots to verify zero sibling jump');

    // Hover off-center of first tile (right-upper quadrant inside slot 0)
    const targetX = before[0].left + before[0].width * 0.78;
    const targetY = before[0].top + before[0].height * 0.22;
    await cdp.moveMouse(targetX, targetY);
    await sleep(360);

    const during = await cdp.eval(`(() => {
      const slots = [...document.querySelectorAll('#desktopShortcutsGrid .prism-tile-slot')];
      const slotRects = slots.map((s, idx) => {
        const r = s.getBoundingClientRect();
        return { idx, left: r.left, top: r.top, width: r.width, height: r.height };
      });
      const tile = slots[0].querySelector('.prism-tile');
      const tileRect = tile.getBoundingClientRect();
      const label = tile.querySelector('.prism-tile__label');
      const ribbon = tile.querySelector('.prism-tile__ribbon');
      const csTile = getComputedStyle(tile);
      const csLabel = getComputedStyle(label);
      const csRibbon = getComputedStyle(ribbon);
      return {
        slotRects,
        tileWidth: tileRect.width,
        slotWidth: slotRects[0].width,
        isHoveredClass: tile.classList.contains('is-hovered'),
        rx: tile.style.getPropertyValue('--rx'),
        ry: tile.style.getPropertyValue('--ry'),
        tx: tile.style.getPropertyValue('--tx'),
        ty: tile.style.getPropertyValue('--ty'),
        itx: tile.style.getPropertyValue('--itx'),
        ity: tile.style.getPropertyValue('--ity'),
        mx: tile.style.getPropertyValue('--mx'),
        my: tile.style.getPropertyValue('--my'),
        labelOpacity: parseFloat(csLabel.opacity),
        ribbonOpacity: parseFloat(csRibbon.opacity),
        transform: csTile.transform,
      };
    })()`);

    // Assert 0px displacement on ALL slots (siblings + own slot)
    for (let i = 0; i < before.length; i++) {
      const dx = Math.abs(during.slotRects[i].left - before[i].left);
      const dy = Math.abs(during.slotRects[i].top - before[i].top);
      const dw = Math.abs(during.slotRects[i].width - before[i].width);
      assert.ok(dx < 0.5 && dy < 0.5 && dw < 0.5, `Slot ${i} jumped! before=${JSON.stringify(before[i])} during=${JSON.stringify(during.slotRects[i])}`);
    }

    // Assert hover expansion + label + ribbon visible
    assert.equal(during.isHoveredClass, true, 'Hovered tile missing .is-hovered');
    assert.ok(during.tileWidth >= during.slotWidth + 60, `Tile did not expand: ${during.tileWidth} vs slot ${during.slotWidth}`);
    assert.ok(during.labelOpacity >= 0.85, `Label did not fade in: opacity=${during.labelOpacity}`);
    assert.ok(during.ribbonOpacity >= 0.5, `Rainbow ribbon not visible: opacity=${during.ribbonOpacity}`);

    // Assert 3D tilt, follow & dual parallax vars active
    const rxVal = parseFloat(during.rx);
    const ryVal = parseFloat(during.ry);
    const txVal = parseFloat(during.tx);
    const itxVal = parseFloat(during.itx);
    assert.ok(Math.abs(rxVal) > 0.5 && Math.abs(rxVal) <= 8, `Unexpected --rx: ${during.rx}`);
    assert.ok(Math.abs(ryVal) > 0.5 && Math.abs(ryVal) <= 8, `Unexpected --ry: ${during.ry}`);
    assert.ok(Math.abs(itxVal) > Math.abs(txVal) && Math.abs(txVal) > 0.2, `Parallax inactive: tx=${during.tx}, itx=${during.itx}`);
    assert.ok(during.mx && during.mx !== '50%', `Specular --mx not updated: ${during.mx}`);

    const shot2 = await cdp.screenshot('prism-02-hover-expansion.png');
    screenshots.push({ path: shot2, desc: 'Zero-Jump Icon Hover Expansion + 3D Tilt & Rainbow Ribbon' });

    // Move mouse away to center & verify spring settles back to 0 and rAF auto-stops!
    await cdp.moveMouse(720, 450);
    await sleep(750);

    const after = await cdp.eval(`(() => {
      const tile = document.querySelector('#desktopShortcutsGrid .prism-tile');
      return {
        rx: tile.style.getPropertyValue('--rx'),
        ry: tile.style.getPropertyValue('--ry'),
        tx: tile.style.getPropertyValue('--tx'),
        ty: tile.style.getPropertyValue('--ty'),
        itx: tile.style.getPropertyValue('--itx'),
        ity: tile.style.getPropertyValue('--ity'),
        isHovered: tile.classList.contains('is-hovered'),
        running: window.PrismPhysics.isRunning(),
      };
    })()`);

    assert.equal(after.isHovered, false, 'Tile stuck in .is-hovered after mouse left');
    assert.equal(after.rx, '0deg', `--rx did not settle to 0deg: ${after.rx}`);
    assert.equal(after.ry, '0deg', `--ry did not settle to 0deg: ${after.ry}`);
    assert.equal(after.tx, '0px', `--tx did not settle to 0px: ${after.tx}`);
    assert.equal(after.itx, '0px', `--itx did not settle to 0px: ${after.itx}`);
    assert.equal(after.running, false, 'PrismPhysics.isRunning() must be false after settling');
    console.log(`         Hover expanded ${Math.round(during.slotWidth)}px -> ${Math.round(during.tileWidth)}px (0px sibling jump), rx=${during.rx}, ry=${during.ry}, tx=${during.tx}, itx=${during.itx}, settled running=false`);
  });

  // 5. Folder FLIP expansion + Escape close
  await test('5. Folder FLIP expansion fades columns, shows centered grid, Esc closes cleanly', async () => {
    const folderPos = await cdp.eval(`(() => {
      const slot = document.querySelector('#desktopFoldersGrid .prism-tile-slot[data-item-kind="folder"]');
      if (!slot) return null;
      const r = slot.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    assert.ok(folderPos, 'No starter folder found in #desktopFoldersGrid');

    await cdp.clickAt(folderPos.x, folderPos.y);
    await sleep(500);

    const openInfo = await cdp.eval(`(() => {
      const stage = document.getElementById('folderStage');
      const panel = document.getElementById('folderPanel');
      const grid = document.getElementById('folderGrid');
      const canvas = document.getElementById('desktopCanvas');
      const pr = panel.getBoundingClientRect();
      return {
        bodyOpen: document.body.classList.contains('is-folder-open'),
        stageHidden: stage.hidden,
        canvasOpacity: parseFloat(getComputedStyle(canvas).opacity),
        cols: grid.dataset.cols,
        childCount: grid.querySelectorAll('.prism-tile-slot').length,
        panelCenterX: pr.left + pr.width / 2,
        title: document.getElementById('folderTitleInput').value,
      };
    })()`);

    assert.equal(openInfo.bodyOpen, true, 'body.is-folder-open not set');
    assert.equal(openInfo.stageHidden, false, '#folderStage still hidden');
    assert.ok(openInfo.canvasOpacity < 0.1, `Desktop columns did not fade out: opacity=${openInfo.canvasOpacity}`);
    assert.ok(['2', '3', '4'].includes(openInfo.cols), `Unexpected folder cols: ${openInfo.cols}`);
    assert.ok(openInfo.childCount > 0, 'Folder grid has no tiles');
    assert.ok(Math.abs(openInfo.panelCenterX - 720) < 40, `Folder panel not centered: centerX=${openInfo.panelCenterX}`);

    const shot3 = await cdp.screenshot('prism-03-folder-stage.png');
    screenshots.push({ path: shot3, desc: 'Folder Center FLIP Expansion Grid' });

    await cdp.pressEscape();
    await sleep(500);

    const closedInfo = await cdp.eval(`(() => ({
      bodyOpen: document.body.classList.contains('is-folder-open'),
      stageHidden: document.getElementById('folderStage').hidden,
    }))()`);
    assert.equal(closedInfo.bodyOpen, false, 'body.is-folder-open remained true after Escape');
    assert.equal(closedInfo.stageHidden, true, '#folderStage did not hide after Escape');
    console.log(`         Opened folder "${openInfo.title}" (${openInfo.childCount} items, ${openInfo.cols}x${openInfo.cols}) & closed cleanly via Esc`);
  });

  // 6. Wheel 3-page flip + lazy mount + untouched wallpaper + wheel lock toggle
  await test('6. Wheel 3-page flip mounts Page 2 & Page 3 lazily, wallpaper untouched, wheel lock works', async () => {
    await cdp.eval(`window.__wpNodeRef = document.querySelector('.wallpaper');`);

    // Wheel down -> Page 1 (Quick Hub)
    await cdp.wheelAt(720, 450, 140);
    await sleep(550);

    const p1 = await cdp.eval(`(() => ({
      page: window.PrismPager.getCurrentPage(),
      p1Active: document.getElementById('pageQuickHub').classList.contains('is-active'),
      p1Count: document.getElementById('pageQuickHub').childElementCount,
      p2Count: document.getElementById('pageWallpaperCenter').childElementCount,
      wpSame: document.querySelector('.wallpaper') === window.__wpNodeRef,
    }))()`);
    assert.equal(p1.page, 1, `Expected Page 1 after wheel down, got ${p1.page}`);
    assert.equal(p1.p1Active, true);
    assert.ok(p1.p1Count > 0, 'Quick Hub failed to lazy-mount on Page 1');
    assert.equal(p1.p2Count, 0, 'Wallpaper Center should still be unmounted before visiting Page 2');
    assert.equal(p1.wpSame, true, '.wallpaper element changed during paging');

    // Wheel down -> Page 2 (Wallpaper Center)
    await cdp.wheelAt(720, 450, 140);
    await sleep(600);

    const p2 = await cdp.eval(`(() => ({
      page: window.PrismPager.getCurrentPage(),
      p2Active: document.getElementById('pageWallpaperCenter').classList.contains('is-active'),
      p2Count: document.getElementById('pageWallpaperCenter').childElementCount,
      wpSame: document.querySelector('.wallpaper') === window.__wpNodeRef,
      cards: document.querySelectorAll('#pageWallpaperCenter .wp-card').length,
    }))()`);
    assert.equal(p2.page, 2, `Expected Page 2 after second wheel down, got ${p2.page}`);
    assert.equal(p2.p2Active, true);
    assert.ok(p2.p2Count > 0, 'Wallpaper Center failed to lazy-mount on Page 2');
    assert.equal(p2.wpSame, true, '.wallpaper element changed on Page 2');

    const shot4 = await cdp.screenshot('prism-04-wallpaper-center.png');
    screenshots.push({ path: shot4, desc: 'Page 3 Unified Glass Wallpaper Center' });

    // Return to Page 0 via pager nav click (so scroll arbitration inside Wallpaper Center doesn't interfere)
    await cdp.eval(`document.querySelector('#pagerNav [data-page-target="0"]').click();`);
    await sleep(500);
    assert.equal(await cdp.eval(`window.PrismPager.getCurrentPage()`), 0);

    // Toggle wheel lock OFF via #dockWheelLock
    await cdp.eval(`document.getElementById('dockWheelLock').click();`);
    await sleep(150);
    assert.equal(await cdp.eval(`window.PrismStore.settings.wheelPaging`), false, 'Wheel lock toggle failed to set wheelPaging=false');

    // Wheel down should now be blocked!
    await cdp.wheelAt(720, 450, 160);
    await sleep(500);
    assert.equal(await cdp.eval(`window.PrismPager.getCurrentPage()`), 0, 'Wheel flip occurred even though wheel lock was enabled');

    // Re-enable wheel paging
    await cdp.eval(`document.getElementById('dockWheelLock').click();`);
    await sleep(150);
    assert.equal(await cdp.eval(`window.PrismStore.settings.wheelPaging`), true);
    console.log(`         Flipped 0->1->2 lazily (${p2.cards} wallpaper cards), .wallpaper untouched, wheel lock verified`);
  });

  // 7. Liquid Glass Theme + Music Search & Account Playlist Import Modal
  await test('7. Liquid Glass theme + Music Search & Account Playlist Import modal tabs', async () => {
    // Switch to liquid theme via settings drawer UI
    await cdp.eval(`document.getElementById('dockSettings').click();`);
    await sleep(250);
    await cdp.eval(`document.querySelector('#settingsDrawer [data-set-theme="liquid"]').click();`);
    await sleep(200);
    await cdp.pressEscape();
    await sleep(250);
    assert.equal(await cdp.eval(`document.documentElement.dataset.glassTheme`), 'liquid');

    // Open music modal via #musicOpenSearch
    await cdp.eval(`document.getElementById('musicOpenSearch').click();`);
    await sleep(300);

    const musicSearchInfo = await cdp.eval(`(() => {
      const modal = document.getElementById('musicModal');
      const chips = [...modal.querySelectorAll('[data-music-platform]')].map(el => ({
        id: el.dataset.musicPlatform,
        label: el.textContent.trim(),
      }));
      const tabs = [...modal.querySelectorAll('[data-music-tab]')].map(el => ({
        id: el.dataset.musicTab,
        label: el.textContent.trim(),
      }));
      return {
        hidden: modal.hidden,
        chips,
        tabs,
        hasSearchInput: Boolean(modal.querySelector('#musicSearchInput')),
      };
    })()`);

    assert.equal(musicSearchInfo.hidden, false, '#musicModal did not open');
    assert.equal(musicSearchInfo.hasSearchInput, true);
    const chipIds = musicSearchInfo.chips.map((c) => c.id);
    for (const p of ['netease', 'qq', 'kugou', 'bilibili']) {
      assert.ok(chipIds.includes(p), `Missing music platform chip: ${p}`);
    }

    const shot5 = await cdp.screenshot('prism-05-liquid-music-modal.png');
    screenshots.push({ path: shot5, desc: 'Liquid Glass Theme + Music Search Modal' });

    // Switch to Account Playlist Import tab
    await cdp.eval(`document.querySelector('#musicModal [data-music-tab="import"]').click();`);
    await sleep(250);
    const importInfo = await cdp.eval(`(() => {
      const pane = document.querySelector('#musicModal [data-music-pane="import"]');
      return {
        hidden: pane.hidden,
        hasNeteaseInput: Boolean(document.getElementById('neteaseImportInput')),
        hasNeteaseUidRadio: Boolean(pane.querySelector('input[name="neteaseImportMode"][value="user"]')),
        text: pane.textContent,
      };
    })()`);
    assert.equal(importInfo.hidden, false, 'Playlist import tab did not become visible');
    assert.equal(importInfo.hasNeteaseInput, true, 'Missing NetEase playlist/UID input');
    assert.equal(importInfo.hasNeteaseUidRadio, true, 'Missing NetEase account UID mode option');
    assert.ok(importInfo.text.includes('QQ'), 'Missing QQ Music playlist import section');

    // Close music modal via Esc
    await cdp.pressEscape();
    await sleep(250);
    assert.equal(await cdp.eval(`document.getElementById('musicModal').hidden`), true);
    console.log(`         Verified 4 platforms (${chipIds.join('/')}) + Account Playlist Import tab`);
  });

  // 8. Minimal Theme, Low Perf Mode, and Classic Mode (One-Click Restore & Return)
  await test('8. Themes (minimal), low perf mode, and one-click Classic Mode restore & return', async () => {
    await cdp.eval(`document.getElementById('dockSettings').click();`);
    await sleep(250);

    // Switch to minimal
    await cdp.eval(`document.querySelector('#settingsDrawer [data-set-theme="minimal"]').click();`);
    await sleep(180);
    const minState = await cdp.eval(`(() => ({
      theme: document.documentElement.dataset.glassTheme,
      backdrop: getComputedStyle(document.getElementById('widgetClockWeather')).backdropFilter,
    }))()`);
    assert.equal(minState.theme, 'minimal');
    assert.equal(minState.backdrop, 'none', `Expected backdrop-filter:none in minimal theme, got ${minState.backdrop}`);

    // Enable low perf mode
    await cdp.eval(`(() => { const cb = document.getElementById('chkLowPerf'); cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await sleep(150);
    assert.equal(await cdp.eval(`document.documentElement.dataset.perfMode`), 'low');
    assert.equal(await cdp.eval(`window.PrismPhysics.isRunning()`), false);

    // Disable low perf mode & restore ultra-clear
    await cdp.eval(`(() => { const cb = document.getElementById('chkLowPerf'); cb.checked = false; cb.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await cdp.eval(`document.querySelector('#settingsDrawer [data-set-theme="ultra-clear"]').click();`);
    await sleep(180);
    assert.equal(await cdp.eval(`document.documentElement.dataset.perfMode`), 'normal');
    assert.equal(await cdp.eval(`document.documentElement.dataset.glassTheme`), 'ultra-clear');

    // One-click Classic Mode
    await cdp.eval(`document.getElementById('btnSwitchClassic').click();`);
    await sleep(300);
    const classicState = await cdp.eval(`(() => ({
      layoutMode: document.documentElement.dataset.layoutMode,
      classicHidden: document.getElementById('classicShell').hidden,
      prismDisplay: getComputedStyle(document.getElementById('prismViewport')).display,
      bookmarksCount: document.querySelectorAll('#classicShell [data-classic-bookmarks] > *').length,
    }))()`);
    assert.equal(classicState.layoutMode, 'classic');
    assert.equal(classicState.classicHidden, false, '#classicShell should be visible in classic mode');
    assert.equal(classicState.prismDisplay, 'none', '#prismViewport should be hidden in classic mode');
    assert.ok(classicState.bookmarksCount > 0, 'Classic mode bookmarks did not render');

    // Switch back to Prism Desktop
    await cdp.eval(`document.getElementById('exitClassicMode').click();`);
    await sleep(300);
    const prismBack = await cdp.eval(`(() => ({
      layoutMode: document.documentElement.dataset.layoutMode,
      classicHidden: document.getElementById('classicShell').hidden,
      prismDisplay: getComputedStyle(document.getElementById('prismViewport')).display,
    }))()`);
    assert.equal(prismBack.layoutMode, 'prism');
    assert.equal(prismBack.classicHidden, true);
    assert.notEqual(prismBack.prismDisplay, 'none');

    // Final error check across entire interactive session
    assert.deepEqual(uncaughtExceptions, [], `Uncaught exceptions during session: ${uncaughtExceptions.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `Console errors during session: ${consoleErrors.join(' | ')}`);
    console.log(`         All themes, low-perf, and Classic <-> Prism round-trip passed with 0 console errors`);
  });
} finally {
  await browser.close();
  server.close();
}

console.log(`\nBrowser Summary: ${passed} passed, ${failed} failed.`);
for (const s of screenshots) {
  console.log(`Screenshot: ${s.path} | ${s.desc}`);
}
if (failed > 0) {
  process.exitCode = 1;
}
