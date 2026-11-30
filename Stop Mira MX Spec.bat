@echo off
setlocal
title Stop Mira MX Spec

rem The ports Mira MX Spec's server uses: the same as in "Start Mira MX Spec.bat".
set "PORTS=8652 8654"

echo Stopping Mira MX Spec...

rem The server window started by "Start Mira MX Spec.bat"
taskkill /FI "WINDOWTITLE eq Mira MX Spec Server" /T /F >nul 2>&1
timeout /t 1 /nobreak >nul

rem A server started another way (for example npm start): find the program
rem listening on each port, and stop it only if it is Mira MX Spec's server.
set "failed="
for %%p in (%PORTS%) do call :stopPort %%p
if defined failed goto failed

echo Mira MX Spec is not running.
timeout /t 2 /nobreak >nul
exit /b 0

:failed
echo Mira MX Spec could not be stopped. Close its server window by hand.
pause
exit /b 1

:stopPort
set "URL=http://127.0.0.1:%~1/"
call :isMira || exit /b 0
for /f "tokens=5" %%i in ('netstat -ano ^| findstr /r /c:":%~1 .*LISTENING"') do taskkill /PID %%i /T /F >nul 2>&1
timeout /t 1 /nobreak >nul
call :isMira && set "failed=1"
exit /b 0

rem Succeeds when Mira MX Spec's own server answers on the port.
:isMira
curl --silent --fail --max-time 2 %URL%proxy-status 2>nul | findstr /c:"\"proxy\":true" >nul
exit /b %errorlevel%
