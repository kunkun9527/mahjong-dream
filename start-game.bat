@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [Error] Node.js 22 is required. Please install it first.
  pause
  exit /b 1
)
for /f "delims=." %%v in ('node -p "process.versions.node"') do set "NODE_MAJOR=%%v"
if %NODE_MAJOR% LSS 22 (
  echo [Error] Node.js version is too old. Node.js 22 or later is required.
  pause
  exit /b 1
)
set "NEED_INSTALL="
if not exist "node_modules\ws\package.json" set "NEED_INSTALL=1"
if not exist "node_modules\@noble\hashes\package.json" set "NEED_INSTALL=1"
if defined NEED_INSTALL (
  echo Installing local dependencies...
  call npm install
  if errorlevel 1 (
    echo [Error] npm install failed.
    pause
    exit /b 1
  )
)
echo Close this window to stop the local game server.
node local\launcher.mjs %*
if errorlevel 1 pause
