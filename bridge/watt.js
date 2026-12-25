"use strict";
// This module is reachable only from the registered native messaging host.
// No command, path or option is taken from a page or from a workshop item.
const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");
const {promisify}=require("node:util");
const windows = process.platform==="win32";
const root = process.env.SystemRoot || "C:\\Windows";
const storeId = "4651ED44255E.47979655102CE_k6txddmbb6c52";
const appAlias = path.join(process.env.LOCALAPPDATA || "", "Microsoft", "WindowsApps", "Steam++.exe");
const packageDir = path.join(process.env.LOCALAPPDATA || "", "Packages", storeId);

function installed() {
  // A Windows App Execution Alias is a reparse point. existsSync follows
  // it and may report false even when the alias is registered.
  return windows && fs.existsSync(packageDir) && !!fs.lstatSync(appAlias,{throwIfNoEntry:false});
}
async function status() {
  const available=installed();
  let running=false;
  if (available) {
    try {
      const {stdout}=await promisify(cp.execFile)(path.join(root,"System32","tasklist.exe"),
        ["/FI","IMAGENAME eq Steam++*","/FO","CSV","/NH"],{windowsHide:true,timeout:2200});
      running=/^"Steam\+\+\.exe"/im.test(stdout);
    } catch {}
  }
  return {ok:true,available,running,canOpen:windows && fs.existsSync(packageDir)};
}
function launch(exe,args) {
  return new Promise((resolve,reject)=>{
    const child=cp.spawn(exe,args,{cwd:root,windowsHide:true,detached:true,stdio:"ignore",shell:false});
    child.once("error",reject);
    child.once("spawn",()=>{child.unref();resolve({ok:true,requested:true});});
  });
}
// Use Windows ShellExecute for the Store's app execution alias. The direct
// CreateProcess path used by Node can fail with EACCES on that reparse point.
// This is a fixed script: no page content, search text or path is interpolated.
const startScript=[
  "$ErrorActionPreference='Stop'",
  "try {",
  "  $info = New-Object System.Diagnostics.ProcessStartInfo",
  "  $info.FileName = Join-Path $env:LOCALAPPDATA 'Microsoft\\WindowsApps\\Steam++.exe'",
  "  $info.Arguments = '-clt proxy -on'",
  "  $info.WorkingDirectory = $env:SystemRoot",
  "  $info.UseShellExecute = $true",
  "  $info.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden",
  "  $proc = [System.Diagnostics.Process]::Start($info)",
  "  if ($null -ne $proc -and $proc.WaitForExit(3000)) {",
  "    if ($proc.ExitCode -ne 0) { Write-Output ('EXIT ' + $proc.ExitCode); exit 0 }",
  "    Write-Output 'OK EXITED'",
  "  } else { Write-Output 'OK SENT' }",
  "} catch {",
  "  $reason = $_.Exception.GetBaseException()",
  "  if ($reason -is [ComponentModel.Win32Exception]) { Write-Output ('WIN32 ' + $reason.NativeErrorCode) }",
  "  else { Write-Output ('ERROR ' + $reason.HResult) }",
  "}"
].join("\n");

function launchError(code){
  const messages={
    "WIN32 5":"Windows 拒绝启动 Watt",
    "WIN32 2":"找不到 Watt 启动入口",
    "WIN32 3":"找不到 Watt 安装路径",
    "WIN32 1223":"Watt 启动已取消",
    "WIN32 740":"Watt 需要在应用中确认权限",
    "EACCES":"Windows 拒绝启动本地程序",
    "ENOENT":"找不到本地启动程序",
    "TIMEOUT":"等待 Watt 响应超时",
    "ALIAS":"未启用 Steam++.exe 应用执行别名"
  };
  const safe=/^(?:(?:WIN32|ERROR|EXIT) -?\d{1,11}|[A-Z_]{2,24})$/.test(code)?code:"UNKNOWN";
  const reason=messages[safe] || (safe.startsWith("EXIT ")?"Watt 命令执行失败":"无法发送 Watt 加速请求");
  return {ok:false,error:reason+"（"+safe+"），请点「打开 Watt」检查 Steam 社区加速。"};
}

async function startAcceleration(){
  const shell=path.join(root,"System32","WindowsPowerShell","v1.0","powershell.exe");
  const {stdout}=await promisify(cp.execFile)(shell,
    ["-NoLogo","-NoProfile","-NonInteractive","-WindowStyle","Hidden","-Command",startScript],
    {cwd:root,windowsHide:true,timeout:12000,shell:false,encoding:"utf8",maxBuffer:8192});
  const result=stdout.trim();
  if(result==="OK SENT" || result==="OK EXITED")return {ok:true,requested:true};
  return launchError(result);
}

async function handle(action) {
  if(action==="watt-status")return status();
  if(!windows || !fs.existsSync(packageDir))return {ok:false,error:"未检测到微软商店版 Watt Toolkit"};
  try {
    if(action==="watt-open")return await launch(path.join(root,"explorer.exe"),["shell:AppsFolder\\"+storeId+"!App"]);
    if(action==="watt-start")return installed()?await startAcceleration():launchError("ALIAS");
  } catch (error) {
    return launchError(error.killed?"TIMEOUT":String(error.code||"UNKNOWN"));
  }
  return {ok:false,error:"不支持的操作"};
}
module.exports={handle};
