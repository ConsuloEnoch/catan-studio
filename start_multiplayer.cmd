@echo off
setlocal
powershell.exe -NoProfile -File "%~dp0start_studio.ps1" -Lan
if errorlevel 1 pause
endlocal
