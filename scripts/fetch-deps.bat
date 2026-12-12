@echo off
rem Fetches the third-party pieces the build needs into deps\ (not kept in this repository):
rem   - ReShade 6.8.0's add-on headers (BSD 3-Clause), from its own repository. Only the include folder.
rem   - Dear ImGui (MIT) at the commit ReShade 6.8.0 is built with (1.92.5, docking branch).
rem     ReShade's overlay header refuses any other version of imgui.h.
rem   - the NGX SDK headers and import library, from NVIDIA's public Streamline repository (v2.12.0).
rem     Only the external/ngx-sdk folder is checked out. It is NVIDIA's code under NVIDIA's licence.
setlocal
set "DEPS=%~dp0..\deps"

where git >nul 2>nul || (echo Git was not found. Install Git for Windows. & exit /b 1)

if not exist "%DEPS%\reshade\include\reshade.hpp" (
    echo Fetching ReShade 6.8.0's add-on headers ...
    git clone --quiet --depth 1 --branch v6.8.0 --filter=blob:none --sparse -c advice.detachedHead=false -c core.longpaths=true https://github.com/crosire/reshade.git "%DEPS%\reshade" || exit /b 1
    git -C "%DEPS%\reshade" sparse-checkout set include || exit /b 1
)

if not exist "%DEPS%\imgui\imgui.h" (
    echo Fetching Dear ImGui 1.92.5 ...
    git init --quiet "%DEPS%\imgui" || exit /b 1
    git -C "%DEPS%\imgui" config core.longpaths true || exit /b 1
    git -C "%DEPS%\imgui" fetch --quiet --depth 1 https://github.com/ocornut/imgui.git 3912b3d9a9c1b3f17431aebafd86d2f40ee6e59c || exit /b 1
    git -C "%DEPS%\imgui" -c advice.detachedHead=false checkout --quiet FETCH_HEAD || exit /b 1
)

set "NGX=%DEPS%\Streamline\external\ngx-sdk"
if not exist "%NGX%\include\nvsdk_ngx.h" (
    echo Fetching the NGX SDK from NVIDIA's Streamline repository ...
    git lfs version >nul 2>nul || (echo Git LFS was not found. Install it ^(it ships with Git for Windows^) and run again. & exit /b 1)
    git clone --quiet --depth 1 --branch v2.12.0 --filter=blob:none --sparse -c advice.detachedHead=false -c core.longpaths=true https://github.com/NVIDIA-RTX/Streamline.git "%DEPS%\Streamline" || exit /b 1
    git -C "%DEPS%\Streamline" sparse-checkout set external/ngx-sdk || exit /b 1
)

rem The .lib is stored with Git LFS. Without LFS the file is a 130-byte pointer and linking fails.
for %%f in ("%NGX%\lib\Windows_x86_64\nvsdk_ngx_d.lib") do set "LIBSIZE=%%~zf"
if not defined LIBSIZE (echo %NGX%\lib\Windows_x86_64\nvsdk_ngx_d.lib is missing. Delete deps\Streamline and run again. & exit /b 1)
if %LIBSIZE% LSS 10000 (
    echo nvsdk_ngx_d.lib is a Git LFS pointer, not the real file.
    echo Install Git LFS, run "git lfs install", delete deps\Streamline and run again.
    exit /b 1
)
exit /b 0
