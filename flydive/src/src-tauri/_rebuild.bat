@echo off
cd /d D:\DXT-Projects\dxtcli\plugins\flyDive\apps\tauri-widget\src-tauri
cargo build --release > _rebuild_1226.log 2>&1
echo EXITCODE=%ERRORLEVEL% >> _rebuild_1226.log
