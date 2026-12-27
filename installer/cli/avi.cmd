@echo off
setlocal
set "ELECTRON_RUN_AS_NODE=1"
"%~dp0..\Avi.exe" "%~dp0avi.mjs" %*
exit /b %ERRORLEVEL%
