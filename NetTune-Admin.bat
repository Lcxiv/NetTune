@echo off
title NetTune (Admin)
cd /d "%~dp0"
:: Re-launch as Administrator
net session >nul 2>&1
if %errorlevel% neq 0 (
    powershell -Command "Start-Process cmd -ArgumentList '/k cd /d \"%~dp0\" && npm start' -Verb RunAs"
    exit /b
)
call npm start
