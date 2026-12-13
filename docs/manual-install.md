# Manual installation

[Back to FrameWarp](../README.md) · [Release downloads](https://github.com/chasmlol/reflex2-framewarp-reshade/releases/tag/v0.6.0)

**Updating an existing installation?** Close the game and replace `FrameWarp.addon64` in `Cyberpunk 2077\bin\x64`. Keep your existing runtime, ReShade, compiler files and settings. If the dependencies are missing, follow the steps below.

## 1. Install ReShade

Extract [FrameWarp-v0.6.0.zip](https://github.com/chasmlol/reflex2-framewarp-reshade/releases/download/v0.6.0/FrameWarp-v0.6.0.zip) to a temporary folder. Pick the named ZIP from the release assets. GitHub's automatic source archives require a build.

Install [ReShade with full add-on support](https://reshade.me/) for `Cyberpunk 2077\bin\x64\Cyberpunk2077.exe`. Select DirectX 10/11/12. ReShade 6.8.0 is the tested version. If you already use a compatible build, keep it. Check who owns any existing `dxgi.dll` before replacing it.

## 2. Get NVIDIA's Frame Warp runtime

Use `nvngx_latewarp.dll` from your own Steam copy of [THE FINALS](https://store.steampowered.com/app/2073850/). FrameWarp only runs in Cyberpunk.

**If THE FINALS is installed**, copy the file from this location under its game directory.

```text
Engine\Plugins\Runtime\Nvidia\StreamlineCore\Binaries\ThirdParty\Win64\nvngx_latewarp.dll
```

**If THE FINALS isn't installed**, add the free game to your Steam library. You can retrieve just the DLL with [DepotDownloader](https://github.com/SteamRE/DepotDownloader). Install it from PowerShell.

```powershell
winget install SteamRE.DepotDownloader
```

Open a new PowerShell window in the extracted ZIP folder and run the included script.

```powershell
.\scripts\get-frame-warp-file.cmd
```

Scan the QR code with Steam Guard and approve the sign-in you started. The script prints the location of the file under `finals-reflex2\`. It uses Steam app `2073850` and [a file filter](../scripts/frame-warp-file.txt) to request only the runtime.

The tested runtime is **310.7.0**. Run `Get-FileHash .\nvngx_latewarp.dll` from the folder containing the file. The SHA-256 used by setup is `4CD075C1602458F731480DB39C8C84965FB15C36E77C5ECC3304A6C199A893D2`. A different build from a later Steam update may behave differently.

## 3. Get the HUD compiler

If FrameWarp can find the x64 DirectX Shader Compiler in your Windows SDK, skip this step. Otherwise, run the following command from the extracted folder.

```powershell
.\scripts\get-shader-compiler.cmd
```

The script checks Microsoft's archive and extracts `dxcompiler.dll` and `dxil.dll` into `dxc\`. To do it manually, download `dxc_2026_11_26.zip` from [Microsoft's release](https://github.com/microsoft/DirectXShaderCompiler/releases/tag/v1.10.2611) and take both files from `bin\x64`.

## 4. Copy the files

With Cyberpunk closed, check that you have this layout. The two compiler files can be omitted when using the SDK.

```text
Cyberpunk 2077\bin\x64\
    Cyberpunk2077.exe
    dxgi.dll
    FrameWarp.addon64
    nvngx_latewarp.dll
    dxcompiler.dll
    dxil.dll
```

Launch Cyberpunk normally. **Turn on DLSS and DLSS Frame Generation in the game's graphics settings.** Follow [First launch](../README.md#first-launch) to choose whether FrameWarp should also display generated frames.

To uninstall, close Cyberpunk and remove `FrameWarp.addon64`. Remove only dependencies you added for FrameWarp and know no other mod uses.
