'use strict';
// Only the extension's private Native Messaging port can request a removal.
// Never accept a path or a command from a message, a web page or a project file.
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {wallpaperRoots,safeProjectFile}=require('./wallpaper-bridge');
const ps=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
const noMatch='找不到匹配的源文件，或文件已经更改。请重新扫描后再试。';
const unsafe='此路径包含链接，或不属于允许的壁纸目录，已停止删除。';
class Refusal extends Error {}
function check(ok,msg=noMatch){if(!ok)throw new Refusal(msg)}
function shell(script,env={}){
  return execFileSync(ps,['-NoProfile','-NonInteractive','-STA','-EncodedCommand',
    Buffer.from("$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.Encoding]::UTF8;"+script,'utf16le').toString('base64')],
    {windowsHide:true,encoding:'utf8',timeout:180000,env:{...process.env,...env},stdio:['ignore','pipe','pipe']}).trim();
}
function pickFile(){
  return shell([
    'Add-Type -AssemblyName System.Windows.Forms',
    '$d=New-Object System.Windows.Forms.OpenFileDialog',
    '$d.Title="选择导入时的原文件，核对后再确认删除"',
    '$d.Filter="图片和视频|*.jpg;*.jpeg;*.webp;*.bmp;*.png;*.gif;*.svg;*.avif;*.mp4;*.mov;*.m4v;*.webm;*.ogv;*.avi;*.mkv;*.wmv;*.heic;*.tiff;*.tif"',
    '$d.DereferenceLinks=$false',
    'if($d.ShowDialog() -eq "OK"){[Console]::Write($d.FileName)}'
  ].join(';'));
}
function localStat(file){
  check(/^[a-z]:\\/i.test(file) && !file.slice(2).includes(':') &&
    !/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/u.test(file),unsafe);
  const st=fs.lstatSync(file);
  check(!st.isSymbolicLink() && fs.realpathSync.native(file).toLowerCase()===file.toLowerCase(),unsafe);
  return st;
}
function project(message,roots=wallpaperRoots(true)){
  check(/^steam-[0-9a-f]{16}$/.test(message.id));
  const matches=[];
  for(const root of roots){
    const workshop=/\\steamapps\\workshop\\content\\431960$/i.test(root);
    if(!workshop&&!/\\steamapps\\common\\wallpaper_engine\\projects\\myprojects$/i.test(root))continue;
    for(const d of fs.readdirSync(root,{withFileTypes:true})){
      if(!d.isDirectory())continue;
      const dir=path.join(root,d.name);
      const key='steam-'+crypto.createHash('sha1').update(dir.toLowerCase()).digest('hex').slice(0,16);
      if(key!==message.id)continue;
      check(path.dirname(dir)===root && localStat(root).isDirectory() && localStat(dir).isDirectory(),unsafe);
      check(workshop ? /^\d+$/.test(d.name) && d.name===message.workshopId : message.workshopId==null);
      const file=path.join(dir,'project.json');
      check(localStat(file).isFile());
      const raw=fs.readFileSync(file,'utf8'), meta=JSON.parse(raw);
      let media=safeProjectFile(dir,meta.file);
      if(!media && String(meta.type).toLowerCase()==='scene')
        media=['scene.pkg','scenes/scene.pkg','gifscene.pkg'].map(n=>safeProjectFile(dir,n)).find(Boolean);
      check(media && media.toLowerCase()!==file.toLowerCase() && (meta.title||d.name)===message.name);
      const st=localStat(media);
      check(st.isFile() && st.size===message.size && Math.trunc(st.mtimeMs)===message.mtime);
      const digest=crypto.createHash('sha256').update(raw);
      let count=0,bytes=0;
      function walk(folder){
        const s=fs.lstatSync(folder);
        digest.update(JSON.stringify([folder,s.ino,s.mtimeMs,s.birthtimeMs]));
        for(const entry of fs.readdirSync(folder).sort()){
          const child=path.join(folder,entry), f=fs.lstatSync(child);
          check(!f.isSymbolicLink(),unsafe);
          if(f.isDirectory()){walk(child);continue}
          check(f.isFile(),unsafe);
          count++;bytes+=f.size;
          digest.update(JSON.stringify([child,f.ino,f.mtimeMs,f.size,f.ctimeMs]));
        }
      }
      walk(dir);
      matches.push({target:dir,kind:workshop?'workshop':'project',bytes,count,mark:digest.digest('hex')});
    }
  }
  check(matches.length===1);
  return matches[0];
}
function imported(message,file){
  const st=localStat(file);
  check(st.isFile() && /\.(jpe?g|webp|bmp|png|gif|svg|avif|mp4|mov|m4v|webm|ogv|avi|mkv|wmv|heic|tiff?)$/i.test(file)
    && path.basename(file)===message.filename && st.size===message.size,'文件名或大小与导入时不一致，未删除任何文件。');
  const digest=crypto.createHash('sha256'), block=Buffer.alloc(4*1024*1024);
  const fd=fs.openSync(file,'r');
  try{
    for(let pos=0;pos<st.size;pos+=block.length){
      const len=Math.min(block.length,st.size-pos);
      check(fs.readSync(fd,block,0,len,pos)===len);
      digest.update(crypto.createHash('sha256').update(block.subarray(0,len)).digest());
    }
  }finally{fs.closeSync(fd)}
  check(digest.digest('hex')===message.digest,'文件内容与导入时不一致，未删除任何文件。');
  return {target:file,kind:'file',bytes:st.size,count:1,mark:[st.ino,st.mtimeMs,st.birthtimeMs].join('/')};
}
function recycle(item){
  const method=item.kind==='file'?'DeleteFile':'DeleteDirectory';
  shell([
    'Add-Type -AssemblyName Microsoft.VisualBasic',
    '$p=$env:PICK_RECYCLE_ITEM',
    '$drive=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($p))',
    'if($drive.DriveType -ne "Fixed"){throw "Only local fixed drives are supported"}',
    '$item=Get-Item -LiteralPath $p -Force',
    'if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw "Link"}',
    '[Microsoft.VisualBasic.FileIO.FileSystem]::'+method+'($p,[Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,[Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin,[Microsoft.VisualBasic.FileIO.UICancelOption]::ThrowException)'
  ].join(';'),{PICK_RECYCLE_ITEM:item.target});
  check(!fs.existsSync(item.target),'源文件仍存在，请关闭正在使用它的程序后重试。');
}
async function handle(message,send,read){
  try{
    let inspect;
    if(message.kind==='steam')inspect=()=>project(message);
    else{
      check(message.kind==='file' && /^[a-f0-9]{64}$/.test(message.digest));
      const file=pickFile();
      if(!file)return {ok:false,cancelled:true};
      inspect=()=>imported(message,file);
    }
    const snapshot=inspect(), token=crypto.randomUUID();
    const {mark,...details}=snapshot;
    send({ok:true,...details,token});
    const reply=await read(120000);
    check(reply?.action==='confirm-removal' && reply.token===token,'确认已取消或超时，请重试。');
    check(JSON.stringify(inspect())===JSON.stringify(snapshot),'文件已发生变化，请重新确认。');
    recycle(snapshot);
    return {ok:true,removed:true};
  }catch(e){
    return {ok:false,error:e instanceof Refusal?e.message:'操作未完成。请检查文件是否被占用、所在磁盘是否为本地磁盘，或重新扫描壁纸库。'};
  }
}
module.exports={handle,project,imported,recycle};
