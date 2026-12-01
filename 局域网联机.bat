@echo off
rem Curvature LAN room server. Double-click to start.
rem Serve release/index.html and the room WebSocket on the same port.
chcp 65001 >nul
cd /d "%~dp0"

if not exist "release\index.html" (
  echo [x] release\index.html not found.
  echo     Run: npm install  then  npm run build:single
  pause
  exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
  echo [x] Node.js not found. Install Node 18+ first.
  pause
  exit /b 1
)

node "server\lan-server.mjs" %1
pause
