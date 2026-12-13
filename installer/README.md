# FrameWarp Setup

This optional WPF installer targets Windows x64. Players can [download a release](https://github.com/chasmlol/reflex2-framewarp-reshade/releases/latest) or use the manual ZIP. The self-contained EXE runs without installing a separate .NET runtime.

## Build and test

Use Windows and the .NET 10 SDK. Run these commands from the repository root.

```powershell
dotnet publish installer -c Release -o build/publish
dotnet run -c Release --project tests/setup
dotnet run -c Release --project tests/setup -- --qr
dotnet run -c Release --project tests/setup -- --lifecycle
```

The default build downloads the pinned add-on or a newer verified stable release from GitHub. The first test checks package downloads and hashes. The QR test starts DepotDownloader, checks three corner patterns and cancels before sign-in. The lifecycle test needs a detectable Cyberpunk install and a verified copy of `nvngx_latewarp.dll` beside the game or at the path in `FRAMEWARP_TEST_RUNTIME`. It copies only the executable to a temporary folder and simulates the running and closed game states there. It checks that both manual and managed upgrades skip runtime acquisition, then removes the test folder.

For a visual check, pass a full path to a test game folder as the sole argument to `FrameWarp-Setup.exe`. The folder must contain the original Cyberpunk executable. This only selects a target. Installation still requires a click.

## Packaging a release

1. Build and test the C++ add-on. Use the SHA-256 of the **exact file to publish** for `Packages.Baseline`, keep the previous release hash in `Setup.Legacy`, and update the project version and README links. Local rebuilds can have different hashes.
2. Bundle this same add-on into the installer. For v0.6.0 the release build uses the following commands.

```powershell
$addon = (Resolve-Path build/FrameWarp.addon64).Path
dotnet publish installer -c Release -o build/publish "-p:ReleaseAddon=$addon" -p:RuntimeFrameworkVersion=10.0.16 -warnaserror
dotnet build tests/setup -c Release "-p:ReleaseAddon=$addon" -warnaserror
dotnet run -c Release --no-build --project tests/setup -- --lifecycle
```

3. Publish the standalone add-on, manual ZIP and setup EXE together. The ZIP contains the add-on, README, licence, linked guides, the two download scripts and their file filter. Publish the optional `00-FrameWarp-NGX-Compat.addon64` helper separately. Leave it out of the installer and ZIP. Keep game files, third-party add-ons, dependency archives and test data out of the release.
4. Compare the published digests and test a download from the release. Setup checks the embedded add-on against its pinned SHA-256 and uses GitHub's asset digest for newer stable versions. A missing or malformed release falls back to the pinned version. The bundled build can upgrade known older releases without a network connection when all dependencies are already verified. It refuses to overwrite an unrecognised or potentially newer add-on.

## File handling

Setup stages the downloads and verifies them before committing changes to the selected game directory. It uses a fixed file list and records checksums in `FrameWarp.setup.json`. It protects unknown files, restores moved files on ordinary commit errors and keeps changed or shared dependencies when uninstalling. If the computer loses power during a file operation, check for a leftover `.framewarp-*` folder with backups before retrying.

ReShade's ZIP offset, the x64 compiler paths and the Steam QR reader are specific to the pinned packages. Retest them when bumping dependencies. A new THE FINALS runtime needs compatibility testing and a checksum update. Setup deliberately stops on an unknown runtime.
