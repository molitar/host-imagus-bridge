@echo off
rem HIB FFmpeg Companion - one-time setup for the current Windows user.
rem Registers hib_companion.py with Firefox / Floorp so that the HIB add-on can start it (nothing is installed system-wide).
cd /d "%~dp0"
set PY=
where python >nul 2>nul && set PY=python
if not defined PY where py >nul 2>nul && set PY=py -3
if not defined PY (
  echo Python 3 was not found. Install it from https://www.python.org/downloads/ ^(tick "Add python.exe to PATH"^) and run this file again.
  echo.
  pause
  exit /b 1
)
%PY% "%~dp0hib_companion.py" --install
echo.
pause
