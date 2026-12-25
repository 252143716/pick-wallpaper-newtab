#!/usr/bin/env node
/**
 * Pick Prism New Tab — Independent Automated Verification Suite
 * Covers:
 *   A. Isolation & Integrity (0 edits to original extension, MV3 key -> Extension ID <-> native-host.json,
 *      0 legacy bridge references, node -c syntax check, HTML asset links, static DOM ID coverage, PickSpectrum.exe)
 *   B. Unit Tests (PrismPhysics.computeTargets + idle rAF auto-stop, PrismFolders.computeGridLayout,
 *      PrismSearch.matchLocalItems + unsafe protocol filtering)
 *   C. Live Bridge Tests on isolated temporary port PRISM_WALLPAPER_PORT=43298
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const ORIG_DIR = "C:\\Users\\q'we'r't\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\UnpackedExtensions\\Pick-Wallpaper-Edge-1.5.1_21112_134961008";
const SNAPSHOT_PATH = process.env.PRISM_ORIG_SNAPSHOT ||
  "C:\\Users\\q'we'r't\\.gemini\\antigravity\\brain\\1359d7c4-0386-4053-8ef2-f694ff852907\\scratch\\orig-baseline.json";
const TEST_PORT = Number(process.env.PRISM_TEST_PORT || 43298);

let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    failures.push({ name, message: err?.stack || String(err) });
    console.error(`  [FAIL] ${name}\n         ${err?.message || err}`);
  }
}

function walkFiles(dir, ignoreDirs = new Set(['node_modules', '.git'])) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ignoreDirs.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, ignoreDirs));
    } else {
      out.push(full);
    }
  }
  return out;
}

function computeChromeExtensionId(spkiBase64) {
  const der = Buffer.from(spkiBase64, 'base64');
  const hash = crypto.createHash('sha256').update(der).digest();
  let id = '';
  for (let i = 0; i < 16; i++) {
    const b = hash[i];
    id += String.fromCharCode(97 + ((b >> 4) & 0x0f));
    id += String.fromCharCode(97 + (b & 0x0f));
  }
  return id;
}

function walkDirSnapshot(baseDir) {
  const items = [];
  function rec(cur) {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      const st = fs.statSync(full);
      items.push({
        RelPath: full.slice(baseDir.length),
        IsDir: entry.isDirectory(),
        Length: entry.isDirectory() ? 0 : st.size,
        LastWriteTimeUtc: st.mtime.toISOString(),
      });
      if (entry.isDirectory()) rec(full);
    }
  }
  rec(baseDir);
  items.sort((a, b) => a.RelPath.localeCompare(b.RelPath, 'en'));
  return items;
}

function loadScriptInSandbox(relPath, extraGlobals = {}) {
  const code = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    URL,
    Math,
    Number,
    Date,
    Object,
    Array,
    Map,
    Set,
    WeakMap,
    Boolean,
    String,
    RegExp,
    JSON,
    ...extraGlobals,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: relPath });
  return sandbox;
}

console.log('=== A. Isolation & Integrity Checks ===');

let computedExtId = '';

await test('Original extension directory has 0 added/modified/deleted files', () => {
  assert.ok(fs.existsSync(ORIG_DIR), `Original directory missing: ${ORIG_DIR}`);
  assert.ok(fs.existsSync(SNAPSHOT_PATH), `Baseline snapshot missing: ${SNAPSHOT_PATH}`);
  const raw = fs.readFileSync(SNAPSHOT_PATH, 'utf8').replace(/^\uFEFF/, '');
  const baseline = JSON.parse(raw);
  const baseMap = new Map(baseline.map((x) => [x.RelPath.toLowerCase(), x]));
  const current = walkDirSnapshot(ORIG_DIR);
  const curMap = new Map(current.map((x) => [x.RelPath.toLowerCase(), x]));

  const added = [];
  const deleted = [];
  const modified = [];

  for (const [k, v] of curMap) {
    if (!baseMap.has(k)) {
      added.push(v.RelPath);
    } else {
      const b = baseMap.get(k);
      const bMs = Math.trunc(new Date(b.LastWriteTimeUtc).getTime());
      const cMs = Math.trunc(new Date(v.LastWriteTimeUtc).getTime());
      if (Boolean(b.IsDir) !== Boolean(v.IsDir) || Number(b.Length) !== Number(v.Length) || Math.abs(bMs - cMs) > 1000) {
        modified.push(`${v.RelPath} (size ${b.Length}->${v.Length}, mtime ${b.LastWriteTimeUtc}->${v.LastWriteTimeUtc})`);
      }
    }
  }
  for (const [k, v] of baseMap) {
    if (!curMap.has(k)) deleted.push(v.RelPath);
  }
  assert.deepEqual({ added, deleted, modified }, { added: [], deleted: [], modified: [] });
});

await test('manifest.json MV3 key -> computed Extension ID matches bridge/native-host.json 100%', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3, 'manifest_version must be 3');
  assert.ok(typeof manifest.key === 'string' && manifest.key.length > 100, 'manifest.key must be RSA SPKI base64');
  // Validate DER public key can be parsed by Node crypto
  const pubKey = crypto.createPublicKey({ key: Buffer.from(manifest.key, 'base64'), format: 'der', type: 'spki' });
  assert.equal(pubKey.asymmetricKeyType, 'rsa', 'manifest.key must be RSA public key');

  computedExtId = computeChromeExtensionId(manifest.key);
  assert.match(computedExtId, /^[a-p]{32}$/, 'Extension ID must be 32 chars in [a-p]');

  const nativeHost = JSON.parse(fs.readFileSync(path.join(ROOT, 'bridge', 'native-host.json'), 'utf8'));
  assert.equal(nativeHost.name, 'com.pickwallpaper.prism', 'native host name must be com.pickwallpaper.prism');
  assert.deepEqual(
    nativeHost.allowed_origins,
    [`chrome-extension://${computedExtId}/`],
    `allowed_origins must match computed ID ${computedExtId}`
  );
  console.log(`         Computed Extension ID: ${computedExtId}`);
});

await test('Zero files in prism-pick-newtab reference legacy "com.pickwallpaper.bridge"', () => {
  const files = walkFiles(ROOT, new Set(['node_modules', '.git', 'tests']));
  const hits = [];
  const textExts = new Set(['.js', '.mjs', '.cjs', '.json', '.html', '.css', '.cs', '.ps1', '.bat', '.vbs', '.md', '.txt']);
  for (const f of files) {
    if (!textExts.has(path.extname(f).toLowerCase())) continue;
    const text = fs.readFileSync(f, 'utf8');
    if (text.includes('com.pickwallpaper.bridge')) {
      hits.push(path.relative(ROOT, f));
    }
  }
  assert.deepEqual(hits, [], `Found legacy host references in: ${hits.join(', ')}`);
});

await test('bridge/PickSpectrum.exe exists and is a valid built PE binary', () => {
  const exePath = path.join(ROOT, 'bridge', 'PickSpectrum.exe');
  assert.ok(fs.existsSync(exePath), 'bridge/PickSpectrum.exe missing');
  const st = fs.statSync(exePath);
  assert.ok(st.size > 4096, `PickSpectrum.exe unexpectedly small (${st.size} bytes)`);
  const head = Buffer.alloc(2);
  const fd = fs.openSync(exePath, 'r');
  fs.readSync(fd, head, 0, 2, 0);
  fs.closeSync(fd);
  assert.equal(head.toString('ascii'), 'MZ', 'PickSpectrum.exe missing MZ PE header');
});

await test('All JS files pass `node -c` syntax check', () => {
  const jsFiles = walkFiles(ROOT, new Set(['node_modules', '.git', 'tests']))
    .filter((f) => /\.(js|mjs|cjs)$/i.test(f));
  assert.ok(jsFiles.length >= 20, `Expected >=20 JS files, found ${jsFiles.length}`);
  const bad = [];
  for (const f of jsFiles) {
    try {
      execFileSync(process.execPath, ['-c', f], { stdio: 'pipe' });
    } catch (err) {
      bad.push(`${path.relative(ROOT, f)}: ${err.stderr?.toString() || err.message}`);
    }
  }
  assert.deepEqual(bad, [], `JS syntax errors:\n${bad.join('\n')}`);
  console.log(`         Checked ${jsFiles.length} JS files cleanly`);
});

await test('All <script>/<link> asset paths in index.html and offscreen.html exist on disk', () => {
  for (const htmlFile of ['index.html', 'offscreen.html']) {
    const html = fs.readFileSync(path.join(ROOT, htmlFile), 'utf8');
    const refs = [];
    for (const m of html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)) refs.push(m[1]);
    for (const m of html.matchAll(/<link\b[^>]*\bhref=["']([^"']+)["']/gi)) refs.push(m[1]);
    assert.ok(refs.length > 0, `${htmlFile} should have script/link refs`);
    const missing = [];
    for (const ref of refs) {
      if (/^https?:\/\//i.test(ref)) continue;
      const target = path.resolve(ROOT, ref.split('?')[0]);
      if (!fs.existsSync(target)) missing.push(`${htmlFile} -> ${ref}`);
    }
    assert.deepEqual(missing, [], `Missing assets: ${missing.join(', ')}`);
  }
});

await test('All DOM IDs referenced across boot.js & src/*.js exist in index.html (or are dynamically rendered)', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const htmlIds = new Set();
  const dupIds = [];
  for (const m of html.matchAll(/\bid=["']([^"']+)["']/g)) {
    if (htmlIds.has(m[1])) dupIds.push(m[1]);
    htmlIds.add(m[1]);
  }
  assert.deepEqual(dupIds, [], `Duplicate IDs in index.html: ${dupIds.join(', ')}`);

  const srcFiles = [
    path.join(ROOT, 'boot.js'),
    ...fs.readdirSync(path.join(ROOT, 'src')).filter((f) => f.endsWith('.js')).map((f) => path.join(ROOT, 'src', f)),
  ];

  // Collect IDs dynamically authored in JS template literals / DOM assignments
  const dynamicIds = new Set();
  for (const f of srcFiles) {
    const text = fs.readFileSync(f, 'utf8');
    for (const m of text.matchAll(/\bid=["']([A-Za-z_][\w-]*)["']/g)) dynamicIds.add(m[1]);
    for (const m of text.matchAll(/\bid=\\["']([A-Za-z_][\w-]*)\\["']/g)) dynamicIds.add(m[1]);
    for (const m of text.matchAll(/\.id\s*=\s*["']([A-Za-z_][\w-]*)["']/g)) dynamicIds.add(m[1]);
  }

  const missing = [];
  for (const f of srcFiles) {
    const text = fs.readFileSync(f, 'utf8');
    const rel = path.relative(ROOT, f);
    for (const m of text.matchAll(/getElementById\(\s*["']([A-Za-z_][\w-]*)["']\s*\)/g)) {
      const id = m[1];
      if (!htmlIds.has(id) && !dynamicIds.has(id)) {
        missing.push(`${rel}: #${id}`);
      }
    }
    for (const m of text.matchAll(/querySelector(?:All)?\(\s*["']#([A-Za-z_][\w-]*)["']\s*\)/g)) {
      const id = m[1];
      if (!htmlIds.has(id) && !dynamicIds.has(id)) {
        missing.push(`${rel}: #${id}`);
      }
    }
  }
  assert.deepEqual(missing, [], `Unresolved DOM IDs:\n${missing.join('\n')}`);
  console.log(`         Verified ${htmlIds.size} static HTML IDs + ${dynamicIds.size} dynamic template IDs`);
});

console.log('\n=== B. Automated Unit Tests ===');

await test('PrismPhysics.computeTargets: tilt in [-8,8], follow in [-10,10], distinct glass/icon parallax, magnetic & rest', () => {
  const sb = loadScriptInSandbox('src/physics-3d.js');
  const { computeTargets } = sb.PrismPhysics;
  assert.equal(typeof computeTargets, 'function');

  const rect = { left: 100, top: 200, width: 68, height: 68, right: 168, bottom: 268 };
  const samples = [
    { x: 100, y: 200, strength: 1.5 },
    { x: 168, y: 268, strength: 1.5 },
    { x: 167, y: 201, strength: 1.5 },
    { x: 101, y: 267, strength: 1.0 },
    { x: 134, y: 234, strength: 1.0 },
    { x: 220, y: 234, strength: 1.5 }, // nearby magnetic pull
    { x: 800, y: 800, strength: 1.5 }, // far rest
  ];

  for (const s of samples) {
    const t = computeTargets(rect, { x: s.x, y: s.y, active: true }, { strength: s.strength });
    assert.ok(t.rx >= -8 && t.rx <= 8, `rx out of [-8,8]: ${t.rx}`);
    assert.ok(t.ry >= -8 && t.ry <= 8, `ry out of [-8,8]: ${t.ry}`);
    assert.ok(t.tx >= -10 && t.tx <= 10, `tx out of [-10,10]: ${t.tx}`);
    assert.ok(t.ty >= -10 && t.ty <= 10, `ty out of [-10,10]: ${t.ty}`);
    assert.ok(t.itx >= -10 && t.itx <= 10, `itx out of [-10,10]: ${t.itx}`);
    assert.ok(t.ity >= -10 && t.ity <= 10, `ity out of [-10,10]: ${t.ity}`);
  }

  // Distinct glass vs icon parallax ratio when hovered off-center
  const corner = computeTargets(rect, { x: 160, y: 210, active: true }, { strength: 1.0 });
  assert.equal(corner.hovered, true);
  assert.equal(corner.scale, 1.15);
  assert.ok(Math.abs(corner.itx) > Math.abs(corner.tx) && Math.abs(corner.tx) > 0, 'icon parallax must exceed glass parallax');
  const ratio = corner.tx / corner.itx;
  assert.ok(Math.abs(ratio - 0.55) < 0.02, `expected glass/icon parallax ratio ~0.55, got ${ratio}`);

  // Press scale
  const pressed = computeTargets(rect, { x: 134, y: 234, active: true, pressed: true }, { strength: 1.0 });
  assert.equal(pressed.scale, 0.94);

  // Nearby pull within 150px
  const nearby = computeTargets(rect, { x: 220, y: 234, active: true }, { strength: 1.0 });
  assert.equal(nearby.hovered, false);
  assert.equal(nearby.nearby, true);
  assert.ok(Math.abs(nearby.itx) > 0 && Math.abs(nearby.ry) > 0);

  // Far rest
  const far = computeTargets(rect, { x: 800, y: 800, active: true }, { strength: 1.0 });
  assert.equal(far.rx, 0);
  assert.equal(far.ry, 0);
  assert.equal(far.tx, 0);
  assert.equal(far.itx, 0);
  assert.equal(far.scale, 1);
});

await test('PrismPhysics idle rAF auto-stop settles and returns isRunning() === false', () => {
  const listeners = new Map();
  let nextRafId = 1;
  const rafQueue = new Map();
  let nowTs = 1000;

  const styleMap = new Map();
  const classSet = new Set();
  const fakeTile = {
    nodeType: 1,
    isConnected: true,
    dataset: { prism3d: '1' },
    classList: {
      toggle(c, force) { force ? classSet.add(c) : classSet.delete(c); },
      add(c) { classSet.add(c); },
      remove(c) { classSet.delete(c); },
      contains(c) { return classSet.has(c); },
    },
    style: {
      setProperty(k, v) { styleMap.set(k, v); },
      removeProperty(k) { styleMap.delete(k); },
    },
    closest() { return null; },
    getBoundingClientRect() { return { left: 100, top: 100, width: 68, height: 68, right: 168, bottom: 168 }; },
  };

  const docListeners = new Map();
  const fakeDoc = {
    hidden: false,
    documentElement: {
      dataset: { perfMode: 'normal' },
      addEventListener(e, fn) { (docListeners.get(e) || docListeners.set(e, []).get(e)).push(fn); },
    },
    addEventListener(e, fn) { (docListeners.get(e) || docListeners.set(e, []).get(e)).push(fn); },
    querySelectorAll() { return []; },
  };

  const sb = loadScriptInSandbox('src/physics-3d.js', {
    document: fakeDoc,
    innerWidth: 1440,
    innerHeight: 900,
    performance: { now: () => nowTs },
    addEventListener(e, fn) { (listeners.get(e) || listeners.set(e, []).get(e)).push(fn); },
    removeEventListener() {},
    requestAnimationFrame(cb) { const id = nextRafId++; rafQueue.set(id, cb); return id; },
    cancelAnimationFrame(id) { rafQueue.delete(id); },
  });

  sb.PrismPhysics.init();
  sb.PrismPhysics.register(fakeTile);
  assert.equal(sb.PrismPhysics.isRunning(), false, 'Should start dormant before pointer input');

  // Trigger pointermove over tile
  for (const fn of (listeners.get('pointermove') || [])) {
    fn({ clientX: 160, clientY: 110 });
  }
  assert.equal(sb.PrismPhysics.isRunning(), true, 'Should wake rAF on pointermove');

  // Step 5 frames while hovering
  for (let i = 0; i < 5; i++) {
    nowTs += 16;
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of entries) cb(nowTs);
  }
  assert.ok(styleMap.has('--rx') && styleMap.has('--itx'), 'CSS vars should update during motion');

  // Leave window -> pointer inactive, step frames until auto-stop
  for (const fn of (listeners.get('blur') || [])) fn({});
  let frames = 0;
  while (sb.PrismPhysics.isRunning() && frames < 120) {
    nowTs += 16;
    frames++;
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of entries) cb(nowTs);
  }
  assert.equal(sb.PrismPhysics.isRunning(), false, `Physics failed to auto-stop after ${frames} frames`);
  assert.ok(frames > 3 && frames < 80, `Expected settle in ~20-45 frames, settled in ${frames}`);
  console.log(`         Settled cleanly to dormant in ${frames} frames (~${frames * 16}ms)`);
});

await test('PrismFolders.computeGridLayout: 1-4 -> 2x2, 5-9 -> 3x3, 10-16 -> 4x4, 17+ -> paginated 4x4', () => {
  const sb = loadScriptInSandbox('src/folder-stage.js');
  const { computeGridLayout } = sb.PrismFolders;
  assert.equal(typeof computeGridLayout, 'function');

  for (const n of [1, 2, 3, 4]) {
    assert.deepEqual({ ...computeGridLayout(n) }, { cols: 2, rows: 2, perPage: 4, pages: 1 }, `count=${n}`);
  }
  for (const n of [5, 6, 7, 8, 9]) {
    assert.deepEqual({ ...computeGridLayout(n) }, { cols: 3, rows: 3, perPage: 9, pages: 1 }, `count=${n}`);
  }
  for (const n of [10, 12, 15, 16]) {
    assert.deepEqual({ ...computeGridLayout(n) }, { cols: 4, rows: 4, perPage: 16, pages: 1 }, `count=${n}`);
  }
  assert.deepEqual({ ...computeGridLayout(17) }, { cols: 4, rows: 4, perPage: 16, pages: 2 });
  assert.deepEqual({ ...computeGridLayout(32) }, { cols: 4, rows: 4, perPage: 16, pages: 2 });
  assert.deepEqual({ ...computeGridLayout(33) }, { cols: 4, rows: 4, perPage: 16, pages: 3 });
});

await test('PrismSearch.matchLocalItems: root shortcuts, nested folder items, rejects unsafe protocols', () => {
  const sb = loadScriptInSandbox('src/search-capsule.js');
  const { matchLocalItems } = sb.PrismSearch;
  assert.equal(typeof matchLocalItems, 'function');

  const sampleItems = [
    { id: 'gh', kind: 'link', name: 'GitHub', url: 'https://github.com' },
    { id: 'xss1', kind: 'link', name: 'GitHub Evil JS', url: 'javascript:alert(1)' },
    { id: 'xss2', kind: 'link', name: 'GitHub Data', url: 'data:text/html,<script>alert(1)</script>' },
    { id: 'xss3', kind: 'link', name: 'GitHub File', url: 'file:///C:/Windows/win.ini' },
    { id: 'xss4', kind: 'link', name: 'GitHub Chrome', url: 'chrome://settings' },
    {
      id: 'fld-media',
      kind: 'folder',
      name: '常用影音',
      children: [
        { id: 'bili', kind: 'link', name: '哔哩哔哩', url: 'https://www.bilibili.com' },
        { id: 'badchild', kind: 'link', name: '哔哩哔哩恶意', url: 'javascript:void(0)' },
      ],
    },
  ];

  // Root shortcut match + unsafe protocol rejection
  const ghHits = matchLocalItems('github', sampleItems);
  assert.equal(ghHits.length, 1, `Expected 1 safe GitHub match, got ${ghHits.length}: ${JSON.stringify(ghHits)}`);
  assert.equal(ghHits[0].id, 'gh');
  assert.equal(ghHits[0].url, 'https://github.com');

  // Nested folder item match + unsafe nested rejection
  const biliHits = matchLocalItems('哔哩', sampleItems);
  assert.equal(biliHits.length, 1, `Expected 1 safe nested Bilibili match, got ${biliHits.length}`);
  assert.equal(biliHits[0].id, 'bili');
  assert.equal(biliHits[0].folderId, 'fld-media');
  assert.equal(biliHits[0].folderName, '常用影音');

  // Folder match itself
  const folderHits = matchLocalItems('影音', sampleItems);
  assert.ok(folderHits.some((h) => h.kind === 'folder' && h.id === 'fld-media'), 'Should match folder name');
});

console.log(`\n=== C. Isolated Bridge Tests (PRISM_WALLPAPER_PORT=${TEST_PORT}) ===`);

let bridgeProc = null;
const bridgeLogs = [];

async function startTempBridge() {
  bridgeProc = spawn(process.execPath, [path.join(ROOT, 'bridge', 'wallpaper-bridge.js')], {
    cwd: ROOT,
    env: { ...process.env, PRISM_WALLPAPER_PORT: String(TEST_PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  bridgeProc.stdout.on('data', (d) => bridgeLogs.push(d.toString()));
  bridgeProc.stderr.on('data', (d) => bridgeLogs.push(d.toString()));

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (bridgeProc.exitCode !== null) {
      throw new Error(`Bridge exited early (${bridgeProc.exitCode}): ${bridgeLogs.join('')}`);
    }
    try {
      const r = await fetch(`http://127.0.0.1:${TEST_PORT}/api/status`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Bridge did not start within 8s on port ${TEST_PORT}: ${bridgeLogs.join('')}`);
}

function stopTempBridge() {
  if (bridgeProc && bridgeProc.exitCode === null) {
    try { bridgeProc.kill('SIGTERM'); } catch {}
    try { bridgeProc.kill(); } catch {}
  }
}

try {
  await startTempBridge();

  await test('GET /api/status returns 200 JSON', async () => {
    const res = await fetch(`http://127.0.0.1:${TEST_PORT}/api/status`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(Number(data.port || TEST_PORT), TEST_PORT);
  });

  await test('GET /api/wallpapers returns 200 JSON catalog', async () => {
    const res = await fetch(`http://127.0.0.1:${TEST_PORT}/api/wallpapers`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(Array.isArray(data.items || data.wallpapers || data), 'wallpapers response should include array');
  });

  await test('GET /api/downloads returns 200 JSON download statuses', async () => {
    const res = await fetch(`http://127.0.0.1:${TEST_PORT}/api/downloads`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.ok(data.downloads && typeof data.downloads === 'object', 'downloads should be an object/map');
  });

  await test('GET /api/music/search?platform=netease&q=周杰伦 returns structured JSON', async () => {
    const res = await fetch(`http://127.0.0.1:${TEST_PORT}/api/music/search?platform=netease&q=${encodeURIComponent('周杰伦')}&limit=5`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.platform, 'netease');
    assert.ok(Array.isArray(data.items), 'music search must return items array');
    assert.equal(typeof data.ok, 'boolean');
    console.log(`         Music search returned ok=${data.ok}, items=${data.items.length}`);
  });

  await test('GET /api/music/playlist?platform=netease&id=3778678 returns graceful structured JSON', async () => {
    const res = await fetch(`http://127.0.0.1:${TEST_PORT}/api/music/playlist?platform=netease&id=3778678`);
    assert.ok(res.status === 200 || res.status === 502, `Unexpected status ${res.status}`);
    const data = await res.json();
    assert.equal(data.platform, 'netease');
    assert.equal(typeof data.ok, 'boolean');
    if (data.ok && data.playlist) {
      assert.ok(Array.isArray(data.playlist.tracks), 'playlist.tracks must be array');
      console.log(`         Playlist returned "${data.playlist.name}" with ${data.playlist.tracks.length} tracks`);
    } else {
      console.log(`         Playlist returned graceful fallback ok=${data.ok}, error=${data.error || 'none'}`);
    }
  });

  await test('Cross-site Origin: https://evil.example.com is rejected with 403', async () => {
    const resGet = await fetch(`http://127.0.0.1:${TEST_PORT}/api/status`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(resGet.status, 403, `Expected 403 for evil GET, got ${resGet.status}`);

    const resPost = await fetch(`http://127.0.0.1:${TEST_PORT}/api/media-control`, {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example.com',
        'Content-Type': 'application/json',
        'X-Pick-Wallpaper': '1',
      },
      body: JSON.stringify({ action: 'playpause' }),
    });
    assert.equal(resPost.status, 403, `Expected 403 for evil POST, got ${resPost.status}`);
  });

  await test('Trusted extension Origin matches native-host.json and is allowed (200)', async () => {
    const res = await fetch(`http://127.0.0.1:${TEST_PORT}/api/status`, {
      headers: { Origin: `chrome-extension://${computedExtId}` },
    });
    assert.equal(res.status, 200, `Expected 200 for trusted extension origin, got ${res.status}`);
  });
} finally {
  stopTempBridge();
}

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) {
  process.exitCode = 1;
}
