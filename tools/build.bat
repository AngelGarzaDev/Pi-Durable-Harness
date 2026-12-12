@echo off
rem Builds the check of src\hud_rebuild.h: build\hud_rebuild_test.exe
setlocal
set "VSWHERE=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"
set "VSDIR="
for /f "usebackq delims=" %%i in (`"%VSWHERE%" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "VSDIR=%%i"
if not defined VSDIR (
    echo No Visual Studio installation with the C++ tools was found.
    exit /b 1
)
set "PATH=%PATH%;%ProgramFiles(x86)%\Microsoft Visual Studio\Installer"
call "%VSDIR%\VC\Auxiliary\Build\vcvars64.bat" >nul || exit /b 1
cd /d "%~dp0.."
if not exist build mkdir build
cl /nologo /std:c++20 /O2 /EHsc /MD /W4 /permissive- /D_CRT_SECURE_NO_WARNINGS tools\hud_rebuild_test.cpp /Fo:build\ /Fe:build\hud_rebuild_test.exe /link /NOLOGO advapi32.lib || exit /b 1
