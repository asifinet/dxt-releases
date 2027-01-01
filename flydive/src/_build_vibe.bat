@echo off
set "CI="
cd /d D:\dxt-projects\dxtcli\plugins\flyDive\apps\tauri-widget
echo BUILD_START %DATE% %TIME% > _build_vibe.log
call npm run tauri build >> _build_vibe.log 2>&1
echo BUILD_EXIT %ERRORLEVEL% %DATE% %TIME% >> _build_vibe.log
