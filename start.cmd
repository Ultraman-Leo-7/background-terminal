@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
    echo Install Node.js 22 or newer, then run this file again.
    pause
    exit /b 1
)
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)"
if errorlevel 1 (
    echo Install Node.js 22 or newer, then run this file again.
    pause
    exit /b 1
)
if not exist node_modules\.background-terminal-ready goto install
node -e "for (const name of Object.keys(require('./package.json').dependencies)) require.resolve(name)" >nul 2>&1
if not errorlevel 1 goto launch

:install
call npm.cmd install --no-audit --no-fund
if errorlevel 1 (
    pause
    exit /b 1
)
type nul > node_modules\.background-terminal-ready

:launch
node launch.mjs
if errorlevel 1 (
    pause
    exit /b 1
)
