@echo off
title DMX-styring
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js mangler. Hent det fra https://nodejs.org og proev igen. & pause & exit /b)
if not exist node_modules (echo Installerer... & call npm install --omit=dev)
start "" http://localhost:8080
node server.js
pause
