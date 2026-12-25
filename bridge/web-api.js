"use strict";
(() => {
  // Runs inside a unique-origin frame. Only this wallpaper's preferences cross the boundary.
  let port, callback, paused=false, muted=true, dirty=false, ready=false;
  const mediaHandlers = new Map();
  let prefs = {};
  try { prefs = JSON.parse(window.name || "{}"); } catch {}
  window.name = "";
  function storage(initial, persistent) {
    const data=new Map(Object.entries(initial));
    const sync=() => {
      if (!persistent) return;
      dirty=true;
      if (!port) return;
      const json=JSON.stringify(Object.fromEntries(data));
      if (json.length<=131072) port.postMessage({type:"prefs",json});
      dirty=false;
    };
    const api={
      get length(){return data.size;},
      key(i){return [...data.keys()][i] ?? null;},
      getItem(k){return data.get(String(k)) ?? null;},
      setItem(k,v){ data.set(String(k),String(v)); sync(); },
      removeItem(k){data.delete(String(k)); sync();},
      clear(){data.clear();sync();}
    };
    if (persistent) flush=sync;
    return new Proxy(api,{
      get:(o,k)=>k in o ? o[k] : data.get(k),
      set(o,k,v){o.setItem(k,v);return true;},
      deleteProperty(o,k){o.removeItem(k);return true;}
    });
  }
  let flush;
  Object.defineProperty(window,"localStorage",{configurable:true,value:storage(prefs,true)});
  Object.defineProperty(window,"sessionStorage",{configurable:true,value:storage({},false)});
  try {
    let memCookie="";
    Object.defineProperty(document,"cookie",{configurable:true,get:()=>memCookie,set:v=>{memCookie=String(v||"");}});
  } catch {}
  try {
    const safeHistory=fn=>function(){try{return fn.apply(this,arguments);}catch{}};
    if (window.history?.replaceState) window.history.replaceState=safeHistory(window.history.replaceState);
    if (window.history?.pushState) window.history.pushState=safeHistory(window.history.pushState);
  } catch {}
  window.wallpaperPropertyListener={};
  window.wallpaperRegisterAudioListener=fn=>{callback=typeof fn==="function"?fn:null;};
  window.wallpaperMediaIntegration={PLAYBACK_STOPPED:0,PLAYBACK_PLAYING:1,PLAYBACK_PAUSED:2};
  for (const part of ["Properties","Playback","Timeline","Status","Thumbnail"]) {
    window["wallpaperRegisterMedia"+part+"Listener"]=fn=>{
      if(typeof fn==="function") mediaHandlers.set(part,fn);
    };
  }
  const receive=(part,event)=>mediaHandlers.get(part)?.(event);
  const silence=new Float32Array(128);
  const savedMute=new WeakMap();
  function setMute(el) {
    if (muted && !savedMute.has(el)) { savedMute.set(el,el.muted); el.muted=true; }
    else if (!muted && savedMute.has(el)) { el.muted=savedMute.get(el); savedMute.delete(el); }
  }
  document.addEventListener("play",event=>{if(event.target instanceof HTMLMediaElement)setMute(event.target);},true);
  document.addEventListener("keydown",event=>{
    if(event.key==="Escape")port?.postMessage({type:"escape"});
  },true);
  function handle({data:m}) {
    const listener=window.wallpaperPropertyListener;
    switch(m.type) {
      case "init":
        listener?.applyGeneralProperties?.({fps:m.tune.fps,language:"zh-chs"});
        listener?.applyUserProperties?.(m.props);
        receive("Status",{enabled:m.tune.mediaInfo});
        if (!m.tune.spectrum) callback?.(Array.from(silence));
        paused=m.paused;
        listener?.setPaused?.(paused);
        muted=!m.tune.sound;
        document.querySelectorAll("audio,video").forEach(setMute);
        port.postMessage({type:"ready"});
        break;
      case "props": listener?.applyUserProperties?.(m.props); break;
      case "tune":
        muted=!m.tune.sound;
        document.querySelectorAll("audio,video").forEach(setMute);
        listener?.applyGeneralProperties?.({fps:m.tune.fps,language:"zh-chs"});
        receive("Status",{enabled:m.tune.mediaInfo});
        break;
      case "paused": paused=m.value; listener?.setPaused?.(paused); break;
      case "audio": if (!paused) callback?.(Array.from(m.values)); break;
      case "media":
        receive("Properties",m.value);
        receive("Playback",{state:m.value.state||0});
        receive("Timeline",{position:m.value.position||0,duration:m.value.duration||0});
        break;
    }
  }
  window.addEventListener("message",function connect(event){
    if(event.source!==parent || event.data!=="pick-connect" || !event.ports[0])return;
    window.removeEventListener("message",connect);
    port=event.ports[0];
    port.onmessage=event=>{
      try {handle(event);} catch(error) {
        console.warn("Wallpaper API",error);
        if(event.data.type==="init")port.postMessage({type:"ready"});
      }
    };
    if(dirty)flush();
    if(ready)port.postMessage({type:"init"});
  });
  const start=()=>{if(ready)return;ready=true;port?.postMessage({type:"init"});};
  window.addEventListener("load",start,{once:true});
  document.addEventListener("DOMContentLoaded",()=>setTimeout(()=>{if(!ready)start();},1200),{once:true});
  parent.postMessage("pick-runtime","*");
})();
