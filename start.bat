@echo off
setlocal
cd /d "%~dp0"

set "PYTHON="
py -3 -c "" >nul 2>nul && set "PYTHON=py -3"
if not defined PYTHON python -c "import sys; sys.exit(sys.version_info[0] < 3)" >nul 2>nul && set "PYTHON=python"

if not defined PYTHON (
    echo Python 3 is required to run the 1GR-FE Explorer.
    echo Install Python from https://www.python.org/downloads/ and enable "Add Python to PATH".
    echo Then double-click start.bat again.
    pause
    exit /b 1
)

echo Starting 1GR-FE Explorer at http://localhost:8123
%PYTHON% serve.py --open
if errorlevel 1 (
    echo.
    echo The server stopped. See the message above, then try again.
    pause
)
endlocal
