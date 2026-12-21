@echo off
setlocal
echo Public multiplayer uses Cloudflare Quick Tunnel. Share only the guest link.
powershell.exe -NoProfile -File "%~dp0start_studio.ps1" -QuickTunnel
if errorlevel 1 pause
endlocal
