@echo off
setlocal
cd /d "%~dp0"
set "PYTHONUTF8=1"
set "PYTHONDONTWRITEBYTECODE=1"
set "OMP_NUM_THREADS=1"
set "OPENBLAS_NUM_THREADS=1"
set "PY="
if exist "%~dp0runtime\python\python.exe" set "PY=%~dp0runtime\python\python.exe"
if not defined PY if exist "%~dp0.venv\Scripts\python.exe" set "PY=%~dp0.venv\Scripts\python.exe"
if not defined PY if exist "%~dp0..\.venv\Scripts\python.exe" set "PY=%~dp0..\.venv\Scripts\python.exe"
if not defined PY set "PY=python"
"%PY%" -B -s -X utf8 -c "import importlib.util as u; assert all(u.find_spec(x) for x in ('flask','waitress','numpy','lightgbm'))" >nul 2>nul
if errorlevel 1 goto :setup
:run
"%PY%" -B -s -X utf8 -m voyage %*
if errorlevel 1 pause
exit /b %errorlevel%
:setup
echo This launcher needs Python 3.11 or newer and the dependencies in requirements-play.txt.
echo Install them into a local environment with setup_sea.cmd, then try again.
pause
exit /b 1
