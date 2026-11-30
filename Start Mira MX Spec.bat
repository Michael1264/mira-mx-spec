@echo off
setlocal
title Mira MX Spec Launcher
rem Run from the folder this file is in (the Mira MX Spec folder)
cd /d "%~dp0"

rem The ports Mira MX Spec's server uses: 8652, or 8654 if another program
rem has 8652. They differ from Mira MX's 8642 and 8644, so both
rem programs can run at once. To use other ports, change them here and in the
rem Stop file. Save your settings to a file first: the browser keeps them for
rem each address, including the port.
set "PORTS=8652 8654"

where node >nul 2>&1 || goto nonode

rem The server listens on 127.0.0.1 only, so use that address for both the
rem checks and the browser ("localhost" can reach a different program on the
rem IPv6 address ::1).
for %%p in (%PORTS%) do (
  call :tryPort %%p
  if not errorlevel 1 exit /b 0
  if errorlevel 2 exit /b 1
)

echo.
echo Other programs are using every port Mira MX Spec can use (%PORTS%),
echo so its server can't start. Their process IDs (PID) are in the last column:
for %%p in (%PORTS%) do netstat -ano | findstr /r /c:":%%p .*LISTENING"
echo.
echo Close one of those programs, or change PORTS near the top of this file
echo and in "Stop Mira MX Spec.bat".
pause
exit /b 1

:nonode
echo.
echo Node.js was not found. Mira MX Spec needs Node.js 18 or later:
echo get it from https://nodejs.org, then run this file again.
pause
exit /b 1

rem Use one port. Ends with 0 when Mira MX Spec is open in the browser,
rem 1 when another program has the port, and 2 when the server failed.
:tryPort
set "PORT=%~1"
set "URL=http://127.0.0.1:%PORT%/"

rem Already running? If a page is open, say so; if not, open one.
call :isMira && goto running

rem Is some other program on the port?
curl --silent --output nul --max-time 2 %URL% && exit /b 1

echo Starting Mira MX Spec...
rem --exit-when-closed: the server stops by itself 15 seconds after the last
rem Mira MX Spec page is closed, and its minimized window closes with it. If
rem the server fails to start, its window stays open to show why.
start "Mira MX Spec Server" /min cmd /c "title Mira MX Spec Server && node server.js %PORT% --exit-when-closed || pause"

echo Waiting for the server at %URL% ...
set /a tries=0
:wait
timeout /t 1 /nobreak >nul
call :isMira && goto open
set /a tries+=1
if %tries% lss 60 goto wait

echo.
echo The server did not respond within 60 seconds.
echo Check the Mira MX Spec Server window (on the taskbar) for errors.
pause
exit /b 2

:open
start "" "%URL%"
exit /b 0

:running
call :pagesOpen || goto open
echo Mira MX Spec is already running and open in your browser
echo at %URL%
echo This window closes in a few seconds.
timeout /t 4 >nul
exit /b 0

rem Succeeds when at least one Mira MX Spec page is open in a browser.
:pagesOpen
curl --silent --fail --max-time 2 %URL%proxy-status 2>nul | findstr /r /c:"pages.:[1-9]" >nul
exit /b %errorlevel%

rem Succeeds when Mira MX Spec's own server answers on the port.
:isMira
curl --silent --fail --max-time 2 %URL%proxy-status 2>nul | findstr /c:"\"proxy\":true" >nul
exit /b %errorlevel%
