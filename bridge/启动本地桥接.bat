@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Pick Prism - 本地壁纸与音乐桥接服务 (43198)
where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js。
  echo 请先安装 Node.js LTS：https://nodejs.org/
  echo 安装后重新双击本文件。
  pause
  exit /b 1
)
node "%~dp0wallpaper-bridge.js"
if errorlevel 1 pause
