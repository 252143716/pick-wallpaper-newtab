"use strict";

// SharedWorker 极速通道代理：把每个新标签页的 MessagePort 直连到常驻 offscreen 渲染器。
let rendererPort = null;
const pendingClientPorts = [];

self.addEventListener("connect", (event) => {
  const controlPort = event.ports[0];
  if (!controlPort) return;
  controlPort.onmessage = (msgEvent) => {
    const data = msgEvent.data;
    if (!data) return;
    if (data.role === "renderer") {
      rendererPort = controlPort;
      rendererPort.postMessage({ type: "registered" });
      while (pendingClientPorts.length) {
        const queued = pendingClientPorts.shift();
        try {
          rendererPort.postMessage({ type: "client-port" }, [queued]);
        } catch { /* 忽略已关闭端口 */ }
      }
      return;
    }
    if (data.role === "client" && msgEvent.ports && msgEvent.ports[0]) {
      const directPort = msgEvent.ports[0];
      if (rendererPort) {
        try {
          rendererPort.postMessage({ type: "client-port" }, [directPort]);
          return;
        } catch {
          rendererPort = null;
        }
      }
      pendingClientPorts.push(directPort);
      if (pendingClientPorts.length > 16) {
        const dropped = pendingClientPorts.shift();
        try { dropped.close(); } catch { /* 忽略 */ }
      }
    }
  };
  controlPort.start();
});
