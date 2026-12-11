@echo off
rem Downloads only NVIDIA's Frame Warp runtime (nvngx_latewarp.dll, under 1 MB) of THE FINALS
rem (Steam app 2073850) into finals-reflex2\, instead of the whole game. THE FINALS must be in
rem your Steam library; it does not need to be installed. Sign-in is by QR code, so no password
rem is typed anywhere.
setlocal

set "DD="
for /f "delims=" %%i in ('where DepotDownloader 2^>nul') do if not defined DD set "DD=%%i"
if not defined DD for /d %%d in ("%LOCALAPPDATA%\Microsoft\WinGet\Packages\SteamRE.DepotDownloader*") do if exist "%%d\DepotDownloader.exe" set "DD=%%d\DepotDownloader.exe"
if not defined DD (
    echo DepotDownloader was not found. Install it with:
    echo.
    echo     winget install SteamRE.DepotDownloader
    echo.
    echo then open a new terminal and run this script again.
    pause
    exit /b 1
)

rem Black-on-white console: the QR code only scans with normal polarity.
color F0
mode con: cols=110 lines=60
title Steam sign-in - scan with the Steam mobile app
echo Downloading NVIDIA's Frame Warp runtime from THE FINALS.
echo Scan the QR code below with the Steam mobile app and approve the sign-in.
echo.
"%DD%" -app 2073850 -qr -filelist "%~dp0frame-warp-file.txt" -dir "%~dp0..\finals-reflex2"
set "RC=%errorlevel%"
echo.
echo Finished with exit code %RC%. The file, if it came:
dir /s /b "%~dp0..\finals-reflex2\nvngx_latewarp.dll" 2>nul
pause
exit /b %RC%
