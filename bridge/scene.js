"use strict";
(() => {
  // Opaque sandbox frames cannot open CacheStorage. WebWallGL has a memory fallback.
  Object.defineProperty(window,"caches",{value:undefined});
  let port, engine, paused=false, lastTune={};
  let spectrum = new Float32Array(128);
  const audio={snapshot:()=>({left:spectrum.subarray(0,64), right:spectrum.subarray(64)})};
  const media=WebWallGL.createMediaSource({hasMedia:false});
  const resolveDpr=(val)=>Number(val)>0?Number(val):Math.min(1.5,window.devicePixelRatio||1);
  async function mount(m) {
    paused=m.paused;
    const t=lastTune=m.tune;
    const item=m.item;
    const buildOptions=(source)=>({
      source,audio,media,volume:t.sound?1:0,fit:t.fit==="fill"?"stretch":t.fit,
      autoplay:true,autoQuality:false,quality:t.qualityConfig,fps:t.fps,
      properties:t.properties||{},renderDpr:resolveDpr(t.renderDpr),mountTimeoutMs:45000,
      onDiagnostic:(msg,level)=>{if(level==="error"||level==="warn")console.warn("Scene",msg);},
      onError:err=>{
        console.warn("Scene",err);
        if(err&&err.name==="ContextLostError")port?.postMessage({type:"error",message:"WebGL 上下文丢失"});
      }
    });
    const hostEl=document.getElementById("scene");
    let usedPkg=false;
    let source;
    if (item.pkgURL && item.projectMeta) {
      try {
        const response=await fetch(item.pkgURL);
        if(!response.ok) throw Error("场景包读取失败 HTTP "+response.status);
        const bytes=new Uint8Array(await response.arrayBuffer());
        source=WebWallGL.bytesSource(bytes,item.projectMeta,item.projectURL.replace(/\/+$/,""));
        usedPkg=true;
      } catch(pkgErr) {
        if(!item.projectURL) throw pkgErr;
        console.warn("Scene pkg fallback to httpSource:",pkgErr);
        source=WebWallGL.httpSource(item.projectURL);
      }
    } else source=WebWallGL.httpSource(item.projectURL);

    try {
      const options=buildOptions(source);
      engine=WebWallGL.createScene(hostEl,options);
      await engine.__applyOptions(options);
    } catch(firstErr) {
      if(!usedPkg||!item.projectURL) throw firstErr;
      try{engine?.destroy();}catch{}
      engine=null;
      hostEl.replaceChildren();
      const fallbackOpts=buildOptions(WebWallGL.httpSource(item.projectURL));
      engine=WebWallGL.createScene(hostEl,fallbackOpts);
      await engine.__applyOptions(fallbackOpts);
    }
    if(paused) engine.pause();
    port.postMessage({type:"ready",properties:engine.getProperties?.()});
  }
  async function handle({data:m}) {
    switch(m.type) {
      case "init": await mount(m); break;
      case "paused": paused=m.value; if (engine) paused?engine.pause():engine.resume(); break;
      case "pointer": engine?.pushPointer?.(m.u,m.v,m.buttons); break;
      case "leave": engine?.pointerLeave?.(); break;
      case "props": engine?.setProperties(m.props); break;
      case "audio": spectrum=m.values; break;
      case "media": media.set(m.value); break;
      case "stats": port.postMessage({type:"stats",fps:engine?.stats?.fps,layers:engine?.info?.layerCount});break;
      case "tune": {
        if(!engine) break;
        const t=m.tune, prev=lastTune; lastTune=t;
        if(prev.fit!==t.fit)engine.setFit(t.fit==="fill"?"stretch":t.fit);
        if(prev.sound!==t.sound)engine.setVolume(t.sound?1:0);
        if(prev.fps!==t.fps)engine.setFps(t.fps);
        if(prev.quality!==t.quality)engine.setQuality(t.qualityConfig);
        if(prev.renderDpr!==t.renderDpr)await engine.setRenderDpr(resolveDpr(t.renderDpr));
        break;
      }
    }
  }
  window.addEventListener("message",function connect(event){
    if(event.source!==parent || event.data!=="pick-connect" || !event.ports[0])return;
    window.removeEventListener("message",connect);
    port=event.ports[0];
    port.onmessage=event=>handle(event).catch(error=>{
      console.error("Scene runtime",error);
      if(event.data.type==="init")port.postMessage({type:"error",message:String(error?.message||error||"Scene 初始化失败")});
    });
    port.postMessage({type:"init"});
  });
  window.addEventListener("pagehide",()=>engine?.destroy());
  parent.postMessage("pick-runtime","*");
})();
