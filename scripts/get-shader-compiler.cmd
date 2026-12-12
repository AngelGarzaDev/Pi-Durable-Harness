@echo off
rem Downloads Microsoft's DirectX Shader Compiler (its release of 26 November 2026, a 32 MB zip, from
rem Microsoft's own GitHub page) and takes the two files the add-on uses out of it:
rem     dxc\dxcompiler.dll and dxc\dxil.dll
rem Copy both next to FrameWarp.addon64 in the game's folder. The add-on makes the game's two HUD
rem shaders again with them (see the README). Not needed on a machine with a Windows SDK installed.
setlocal
set "DIR=%~dp0..\dxc"
set "URL=https://github.com/microsoft/DirectXShaderCompiler/releases/download/v1.10.2611/dxc_2026_11_26.zip"
set "SHA=C3A3A2AE487B80907671EB2B141749A875FE316F50DE228D1BF20EB96374F113"
if not exist "%DIR%" mkdir "%DIR%"
echo Downloading %URL% ...
curl.exe -L --fail --silent --show-error -o "%DIR%\dxc.zip" "%URL%" || (echo The download failed. & exit /b 1)
set "GOT="
for /f "usebackq delims=" %%h in (`powershell -NoProfile -Command "(Get-FileHash -Algorithm SHA256 -LiteralPath '%DIR%\dxc.zip').Hash"`) do set "GOT=%%h"
if /i not "%GOT%"=="%SHA%" (
    echo The zip is not the one this script was written for, so it is not used:
    echo     expected %SHA%
    echo     got      %GOT%
    del "%DIR%\dxc.zip"
    exit /b 1
)
powershell -NoProfile -Command "Expand-Archive -Force -LiteralPath '%DIR%\dxc.zip' -DestinationPath '%DIR%\all'" || (echo The zip could not be opened. & exit /b 1)
copy /y "%DIR%\all\bin\x64\dxcompiler.dll" "%DIR%\" >nul || exit /b 1
copy /y "%DIR%\all\bin\x64\dxil.dll" "%DIR%\" >nul || exit /b 1
rmdir /s /q "%DIR%\all"
del "%DIR%\dxc.zip"
echo.
echo Done. Copy these two next to FrameWarp.addon64 in the game's folder:
for %%f in ("%DIR%\dxcompiler.dll" "%DIR%\dxil.dll") do echo     %%~ff
