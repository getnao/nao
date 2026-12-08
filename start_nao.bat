@echo off
setlocal
title nao local startup
echo [nao] Starting local services...
cd /d "%~dp0"
if errorlevel 1 (
    echo [nao] Could not enter the project folder.
    pause
    exit /b 1
)
where.exe pwsh.exe >nul 2>nul
if errorlevel 1 (
    echo [nao] PowerShell 7 was not found. Install pwsh.exe and retry.
    pause
    exit /b 1
)
echo [nao] Running the PowerShell 7 launcher. Progress will appear below.
pwsh.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0start_nao.ps1"
set "exitCode=%ERRORLEVEL%"
if "%exitCode%"=="0" (
    echo.
    echo [nao] Startup complete.
) else (
    echo.
    echo [nao] Startup failed with exit code %exitCode%.
)
if exist "%LOCALAPPDATA%\nao-local\frontend.port" set /p frontendPort=<"%LOCALAPPDATA%\nao-local\frontend.port"
if defined frontendPort echo Frontend: http://localhost:%frontendPort%/
echo Backend health: http://localhost:5005/api/health
echo.
pause
exit /b %exitCode%
