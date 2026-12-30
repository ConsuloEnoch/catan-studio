@echo off
setlocal
cd /d "%~dp0"
set "PYTHONUTF8=1"
where py.exe >nul 2>nul
if errorlevel 1 goto :system
py -3 -m venv .venv
if errorlevel 1 goto :system
goto :install
:system
python -m venv .venv
if errorlevel 1 goto :fail
:install
".venv\Scripts\python.exe" -m pip install -r requirements-play.txt
if errorlevel 1 goto :fail
echo Ready. Use start_sea.cmd, start_multiplayer.cmd, or start_public.cmd.
pause
exit /b 0
:fail
echo Setup failed. Check Python 3.11+ and network access.
pause
exit /b 1
