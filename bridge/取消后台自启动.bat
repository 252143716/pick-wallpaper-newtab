@echo off
chcp 65001 >nul
set "LINK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Pick Prism Bridge.lnk"
reg delete "HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.pickwallpaper.prism" /f >nul 2>nul
reg delete "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.pickwallpaper.prism" /f >nul 2>nul
if exist "%LINK%" (
  del /q "%LINK%"
  echo 已取消 Pick Prism 开机后台自启动，并清理本机助手注册表项。
) else (
  echo 未安装 Pick Prism 开机后台自启动（已清理注册表项）。
)
pause
