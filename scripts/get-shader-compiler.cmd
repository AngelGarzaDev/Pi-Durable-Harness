@echo off
rem Downloads Microsoft's DirectX Shader Compiler (its release of 26 November 2026, a 32 MB zip, from
rem Microsoft's own GitHub page) and takes the two files the add-on uses out of it:
rem     dxc\dxcompiler.dll and dxc\dxil.dll
rem Copy both next to FrameWarp.addon64 in the game's folder. The add-on makes the game's two HUD
rem shaders again with them (see the README). Not needed on a machine with a Windows SDK installed.
setlocal
rem Use Windows PowerShell's own built-in modules even when launched from pwsh.
set "PSModulePath=%SystemRoot%\System32\WindowsPowerShell\v1.0\Modules"
set "DIR=%~dp0..\dxc"
set "URL=https://github.com/microsoft/DirectXShaderCompiler/releases/download/v1.10.2611/dxc_2026_11_26.zip"
set "SHA=C3A3A2AE487B80907671EB2B141749A875FE316F50DE228D1BF20EB96374F113"
if not exist "%DIR%" (mkdir "%DIR%" || exit /b 1)
set "ARCHIVE=%DIR%\dxc-%RANDOM%-%RANDOM%.zip"
if exist "%ARCHIVE%" exit /b 1
echo Downloading %URL% ...
curl.exe -L --fail --silent --show-error -o "%ARCHIVE%" "%URL%" || (echo The download failed. & exit /b 1)
set "GOT="
for /f "usebackq delims=" %%h in (`powershell -NoProfile -Command "(Get-FileHash -Algorithm SHA256 -LiteralPath $env:ARCHIVE).Hash"`) do set "GOT=%%h"
if /i not "%GOT%"=="%SHA%" (
    echo The zip is not the one this script was written for, so it is not used:
    echo     expected %SHA%
    echo     got      %GOT%
    del "%ARCHIVE%"
    exit /b 1
)
rem Take just the two x64 files. Leave any existing dxc\all folder alone.
powershell -NoProfile -Command "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; $zip=[IO.Compression.ZipFile]::OpenRead($env:ARCHIVE); try { foreach($name in 'dxcompiler.dll','dxil.dll') { $entry=$zip.Entries | Where-Object { $_.FullName.Replace('\','/') -eq ('bin/x64/'+$name) }; [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,(Join-Path $env:DIR $name),$true) } } finally { $zip.Dispose() }" || (echo Could not extract the compiler files. & exit /b 1)
del "%ARCHIVE%"
echo.
echo Done. Copy these two next to FrameWarp.addon64 in the game's folder:
for %%f in ("%DIR%\dxcompiler.dll" "%DIR%\dxil.dll") do echo     %%~ff
