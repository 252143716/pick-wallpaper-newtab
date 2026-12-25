@echo off
chcp 65001 >nul
set "NATIVE_JSON=%~dp0native-host.json"
reg add "HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.pickwallpaper.prism" /ve /t REG_SZ /d "%NATIVE_JSON%" /f >nul 2>nul
reg add "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.pickwallpaper.prism" /ve /t REG_SZ /d "%NATIVE_JSON%" /f >nul 2>nul
echo 已为 Edge 与 Chrome 注册 Pick 本机助手（com.pickwallpaper.prism）。
echo 路径：%NATIVE_JSON%
echo 请在浏览器扩展页面重新加载「Pick」以立即生效。
pause
