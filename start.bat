@echo off
setlocal
cd /d "%~dp0"
title Auditoria - online lessons

where node >nul 2>nul
if errorlevel 1 goto nonode

if exist node_modules goto run
echo Installing dependencies (first run only)...
call npm install --no-audit --no-fund
if errorlevel 1 goto failed

:run
if exist tools\cloudflared.exe goto server
echo Downloading cloudflared from Cloudflare (free, about 55 MB, first run only).
echo It gives the site a free https address on the internet.
if not exist tools mkdir tools
curl -L --fail --progress-bar -o tools\cloudflared.part https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe
if errorlevel 1 goto nocf
move /y tools\cloudflared.part tools\cloudflared.exe >nul
goto server
:nocf
if exist tools\cloudflared.part del tools\cloudflared.part
echo Could not download cloudflared. The site will work only on this computer for now.
echo.
:server
echo Starting server. Keep this window open while lessons are running.
echo To stop the server, close this window or press Ctrl+C.
echo.
start "" /min cmd /c "timeout /t 2 /nobreak >nul & start "" http://localhost:3000"
node server.js
echo.
echo The server has stopped.
pause
exit /b 0

:nonode
echo Node.js is not installed. Download it from https://nodejs.org and run this file again.
pause
exit /b 1

:failed
echo Could not install dependencies. Check your internet connection and try again.
pause
exit /b 1
