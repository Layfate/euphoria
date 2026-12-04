@echo off
rem Starts Euphoria without leaving a console window open.
cd /d "%~dp0"
if not exist "dist\main\main.js" call npm run build
set ELECTRON_RUN_AS_NODE=
start "" "node_modules\electron\dist\electron.exe" .
