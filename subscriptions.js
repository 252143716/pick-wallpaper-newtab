"use strict";
// Runs in the extension service worker, independent of the initiating new tab.
(() => {
  const key = "prismSubscriptionsV1";
  const nativeHost = "com.pickwallpaper.prism";
  const api = chrome.runtime;
  const storage = chrome.storage.session;
  const valid = (id) => typeof id === "string" && /^[1-9]\d{7,19}$/.test(id) && BigInt(id) < 18446744073709551615n;
  const jobs = new Map();
  let running = false;
  let writes = Promise.resolve();

  function save() {
    const snapshot = Object.fromEntries(jobs);
    const result = writes.then(() => storage.set({ [key]: snapshot }));
    writes = result.catch(() => {});
    return result;
  }

  const ready = storage.get(key).then(async (data) => {
    let changed = false;
    for (const [id, job] of Object.entries(data[key] || {})) {
      if (!valid(id)) continue;
      if (job.state === "sending" || (job.state === "queued" && Date.now() - job.at > 120000)) {
        jobs.set(id, { state: "error", at: Date.now(), error: "上次请求中断，请核对 Steam 下载队列后重试。" });
        changed = true;
      } else {
        jobs.set(id, job);
      }
    }
    if (changed) await save();
  });

  function subscribe(id) {
    return new Promise((resolve, reject) => {
      let port;
      let done = false;
      const finish = (error, data) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { port?.disconnect(); } catch { /* 忽略 */ }
        if (error) reject(Error(error));
        else resolve(data);
      };
      const timer = setTimeout(() => finish("等待回执超时，请查看 Steam 下载队列。"), 32000);
      try {
        port = api.connectNative(nativeHost);
        port.onDisconnect.addListener(() => {
          const last = api.lastError;
          if (!done) finish(last ? "无法连接 Prism 本机助手，请运行 bridge/注册本机助手.bat 并重载扩展。" : "未收到订阅回执，请查看 Steam 下载队列。");
        });
        port.onMessage.addListener((data) => {
          if (data?.ok && data.subscribed === true && data.id === id) finish(null, data);
          else finish(data?.error || "未确认订阅，请查看 Steam 下载队列。");
        });
        port.postMessage({ action: "we-subscribe", id });
      } catch {
        finish("Prism 本机助手不可用，请检查安装。");
      }
    });
  }

  async function drain() {
    if (running) return;
    running = true;
    try {
      for (;;) {
        const next = [...jobs].find(([, j]) => j.state === "queued");
        if (!next) break;
        const [id] = next;
        jobs.set(id, { state: "sending", at: Date.now() });
        try {
          await save();
          const result = await subscribe(id);
          jobs.set(id, { state: "accepted", at: Date.now(), installed: !!result.installed });
        } catch (e) {
          jobs.set(id, { state: "error", at: Date.now(), error: String(e.message).slice(0, 180) });
        }
        await save();
      }
    } finally {
      running = false;
    }
  }

  async function enqueue(id) {
    await ready;
    const old = jobs.get(id);
    if (old && (old.state === "sending" || old.state === "queued" || (old.state === "accepted" && Date.now() - old.at < 1800000))) {
      return old;
    }
    for (const [k, j] of jobs) {
      if ((j.state === "accepted" || j.state === "error") && (jobs.size >= 300 || Date.now() - j.at > 1800000)) {
        jobs.delete(k);
      }
    }
    if (jobs.size >= 300) throw Error("任务较多，请稍后重试。");
    const job = { state: "queued", at: Date.now() };
    jobs.delete(id);
    jobs.set(id, job);
    try { await save(); } catch (e) { jobs.delete(id); throw e; }
    drain().catch(console.error);
    return jobs.get(id);
  }

  api.onMessage.addListener((msg, sender, reply) => {
    if (msg?.type !== "pick-subscribe") return false;
    if (sender.id !== api.id || (sender.frameId != null && sender.frameId !== 0) || !valid(msg.id)) {
      reply({ ok: false, error: "无效的订阅请求。" });
      return false;
    }
    enqueue(msg.id).then(
      (job) => reply({ ok: true, job }),
      () => reply({ ok: false, error: "无法保存订阅任务，请重试。" })
    );
    return true;
  });

  ready.then(drain).catch(console.error);
})();
