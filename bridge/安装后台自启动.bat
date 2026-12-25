@echo off
chcp 65001 >nul
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "LINK=%STARTUP%\Pick Prism Bridge.lnk"
set "BRIDGE_DIR=%~dp0"
set "BRIDGE_VBS=%~dp0后台启动桥接.vbs"
set "NATIVE_JSON=%~dp0native-host.json"
reg add "HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.pickwallpaper.prism" /ve /t REG_SZ /d "%NATIVE_JSON%" /f >nul 2>nul
reg add "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.pickwallpaper.prism" /ve /t REG_SZ /d "%NATIVE_JSON%" /f >nul 2>nul
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ws=New-Object -ComObject WScript.Shell; $s=$ws.CreateShortcut($env:LINK); $s.TargetPath=$env:BRIDGE_VBS; $s.WorkingDirectory=$env:BRIDGE_DIR; $s.WindowStyle=7; $s.Description='Pick Prism 本地桥接'; $s.Save()"
set "LINK="
set "BRIDGE_DIR="
set "BRIDGE_VBS="
set "NATIVE_JSON="
if exist "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Pick Prism Bridge.lnk" (
  echo 已安装 Pick Prism 开机后台自启动，无需管理员权限。
  start "" wscript.exe "%~dp0后台启动桥接.vbs"
  echo Prism 本地桥接（端口 43198）已静默启动。
) else (
  echo 安装失败，请检查目录是否可写。
)
pause
