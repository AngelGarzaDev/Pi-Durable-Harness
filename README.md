# Frame Warp for ReShade - NVIDIA Reflex 2 Frame Warp in Cyberpunk 2077

A ReShade add-on for Cyberpunk 2077 that uses NVIDIA's Frame Warp runtime (`nvngx_latewarp.dll` from THE FINALS). It updates the view just before display using recent mouse or controller input. This can make camera turns feel more responsive.

It works in Cyberpunk 2077. It is written so that it can be adapted to other D3D12 games that use NVIDIA Streamline (DLSS), but no other game has been tried.

**Turn on DLSS and DLSS Frame Generation in Cyberpunk's graphics settings.** The separate **Frame generation** checkbox in ReShade is optional. **Movement** starts unchecked unless you already saved a preference.

## Install or update

Close Cyberpunk and choose **one** download from the [latest release](https://github.com/chasmlol/reflex2-framewarp-reshade/releases/latest). All three use the same add-on.

**Updating to v0.5.2?** Leave your existing files in place. Run the latest setup and choose **Update FrameWarp**, or replace just `FrameWarp.addon64`. If setup verifies the NVIDIA runtime in `bin\x64`, it skips Steam sign-in and downloads nothing from THE FINALS. The first-person viewmodel fix works without creating a settings file.

| Download | When to use it |
|---|---|
| [FrameWarp-Setup.exe](https://github.com/chasmlol/reflex2-framewarp-reshade/releases/latest/download/FrameWarp-Setup.exe) | Optional Windows x64 installer. Finds Cyberpunk, gets the dependencies and installs FrameWarp. |
| [FrameWarp-v0.5.2.zip](https://github.com/chasmlol/reflex2-framewarp-reshade/releases/download/v0.5.2/FrameWarp-v0.5.2.zip) | Manual installation. Includes the add-on, instructions, licence and optional download scripts. No installer required. |
| [FrameWarp.addon64](https://github.com/chasmlol/reflex2-framewarp-reshade/releases/latest/download/FrameWarp.addon64) | Already have the dependencies? Replace just this file in `Cyberpunk 2077\bin\x64`. |

### Optional installer

1. Run **FrameWarp-Setup.exe** and check the game folder. If necessary, use **Browse** to select `Cyberpunk2077.exe` in `bin\x64`.
2. Click **Install FrameWarp**. Setup reuses the tested NVIDIA DLL if present in Cyberpunk or THE FINALS. You can also select your own copy with **Use a local NVIDIA file**.
3. If prompted, add [THE FINALS](https://store.steampowered.com/app/2073850/) to your Steam library for free. Scan the QR with Steam Guard and approve the DepotDownloader sign-in you just started. Only the NVIDIA runtime is requested from the game. You can cancel or use the manual route instead.
4. Once setup finishes, start Cyberpunk normally and check the [in-game settings](#5-in-the-game). You never need to launch the game through setup.

The unsigned installer includes FrameWarp and checks GitHub for updates. It downloads ReShade 6.8.0 with full add-on support, Microsoft's x64 compiler files and, if needed, a temporary copy of [DepotDownloader](https://github.com/SteamRE/DepotDownloader). It verifies SHA-256 checksums before installing. It does not include the NVIDIA runtime or ask for your Steam password.

Run setup again to update, repair missing files or uninstall files it manages. It leaves settings, pre-existing dependencies and modified files alone. If setup reports a conflicting DLL, check which mod uses it before moving anything. For an existing compatible ReShade build with a different checksum, use the manual installation.

### Manual installation

Extract the ZIP, install [ReShade with full add-on support](https://reshade.me/) for DirectX 10/11/12, then follow [step 1](#1-get-the-frame-warp-file-from-the-finals) and [step 2](#2-the-hud-microsofts-shader-compiler). Skip the build and [copy the files](#4-install). The scripts are optional. You can also copy the DLLs yourself.

The NVIDIA runtime comes from your own copy of THE FINALS. The NGX SDK headers are fetched from NVIDIA's public Streamline repository when building from source. Two HUD shaders are modified locally from your own game.

Not affiliated with NVIDIA, Embark Studios, CD PROJEKT RED or ReShade.

**Want to discuss it or need help?** Join the Discord: https://discord.gg/zd5C6dv3y

> **Single-player only.** The add-on hooks the game's Streamline calls, reads the mouse itself, hooks a few of the game's own functions in memory (its look code and its cameras) and gives the game two of its HUD shaders back changed. Never use it in an online game or any game with anti-cheat, THE FINALS included. It is an experiment: use it at your own risk.

## What it does

- **Frame Warp.** The add-on updates the camera on eligible frames just before display. The HUD stays separate. The near-depth exclusion applies only in first person.
- **[Draw ahead](#draw-ahead)** uses one slider for first person, third person on foot and driving. It defaults to **0.70**. Page Up and Page Down change the shared value by 0.10.
- **Controller support** follows the turn reported by Cyberpunk's look code. The Controller checkbox is on by default.
- **[Third-person cameras](#third-person-cameras)** are experimental on Cyberpunk 2077 PC 2.51. When the add-on identifies the camera and its pivot, it moves and rotates the view together.
- **Input delay** (a slider, 0 by default). The warp aims where the mouse pointed a few milliseconds ago instead of where it points now. Turn it up if you would rather have fewer edge artifacts than the fastest turn.
- **Extra frames** (off by default). The game's newest frame is warped again and again to the latest view and shown between the game's own frames, on a window of the add-on's own over the game. A box at the top of the screen shows the game's own fps and the fps shown.
- **Frame generation** (a checkbox, off by default, experimental). DLSS Frame Generation runs for real, up to 6x, and the add-on attempts to warp each picture, the generated ones too. The HUD is laid on after both, so neither touches it. See [Frame generation](#frame-generation).
- **Edge blur** (a slider, off by default). Smears the strip at the screen's edge that the warp has to make up when you turn. NVIDIA's warp has nothing like it; it is an experiment. See [Fewer artifacts or a faster turn](#fewer-artifacts-or-a-faster-turn).
- **Movement** (off by default) follows the latest first-person camera position when enabled. Third-person orbit correction works independently of this setting.
- **A look at the warp itself** (the menu's Advanced part). Freeze one frame and look around in it, zoom out to see its edges, and draw black wherever the warp had nothing to show. See [Looking at the warp itself](#looking-at-the-warp-itself).

There is no guard band: the game is drawn at exactly the screen's size and field of view, and what you see at the edges when you turn fast is the runtime's own behaviour.

### What is NVIDIA's and what is not

| Part | Whose |
|---|---|
| The warp itself: every warped picture is made by `nvngx_latewarp.dll` | NVIDIA's |
| One warp per frame, just before the present, with the newest camera | The way THE FINALS uses it |
| Working out the newest camera from the mouse | The add-on's (the game does not give its next camera in time) |
| Whether the mouse is turning the view, and how far a count turns it | The game's own look code, listened to |
| Draw ahead, mouse and controller prediction, and third-person orbit correction | The add-on's |
| The gun drawn with the game's own camera in a frame drawn ahead | The add-on's (THE FINALS has its gun fixed to the camera it draws ahead with, which comes to the same picture) |
| Where the HUD is: its cover of each pixel, as one more output of the game's own two HUD shaders | The add-on's change to the game's shaders |
| Edge blur | The add-on's |
| Freezing a frame, the wider camera and the black view (Advanced) | The add-on's, done the way [reflex2-warp-lab](https://github.com/chasmlol/reflex2-warp-lab) does them |
| Input delay | The add-on's |
| Extra frames between the game's, and their window | The add-on's (THE FINALS warps each frame once) |
| Holding the game's frames back while extra frames are shown | The add-on's |
| Generating frames (DLSS Frame Generation, the game's own `nvngx_dlssg.dll`) | NVIDIA's |
| Warping the generated frames: which camera each is warped from, how their aims are spaced | The add-on's (NVIDIA says Frame Warp is not compatible with Frame Generation) |
| Under frame generation: the HUD taken out of what the game shows, and laid on each picture after the warp | The add-on's |

How the runtime itself works, and the wrapper used here to call it (`src/latewarp.h`), come from [reflex2-warp-lab](https://github.com/chasmlol/reflex2-warp-lab).

## What you need

- Windows 10/11 and a GeForce RTX card.
- Cyberpunk 2077. Tested with the Steam build of December 2026 (`Cyberpunk2077.exe` file version 3.0.5832351) at 2560x1440 on an RTX 5090.
- [ReShade](https://reshade.me) 6.8.0 or newer, **the build with full add-on support**, installed for Cyberpunk 2077 with the DirectX 10/11/12 option (it then sits in the game's `bin\x64` folder as `dxgi.dll`).
- THE FINALS in your Steam library. It is free to play and does not need to be installed.
- For the HUD: Microsoft's shader compiler, two files (step 2). Without them the add-on still works, with the HUD worked out less exactly.
- To build: Visual Studio 2022 or newer (or its Build Tools) with "Desktop development with C++", and Git for Windows (with Git LFS, which its installer includes by default).

## 1. Get the Frame Warp file from THE FINALS

The add-on needs one file: `nvngx_latewarp.dll` (under 1 MB).

### If THE FINALS is installed

Copy it from the game's folder:

```
<Steam library>\steamapps\common\THE FINALS\Engine\Plugins\Runtime\Nvidia\StreamlineCore\Binaries\ThirdParty\Win64\nvngx_latewarp.dll
```

### If it is not installed

Download just that file instead of the roughly 48 GB game, with [DepotDownloader](https://github.com/SteamRE/DepotDownloader). Install it once:

```powershell
winget install SteamRE.DepotDownloader
```

Then, in a new terminal, from this folder:

```powershell
scripts\get-frame-warp-file.cmd
```

A window opens showing a QR code. Scan it with the Steam mobile app and approve the sign-in. No password is typed. The file lands under `finals-reflex2\`, and the script prints where.

The script runs this one command, which you can also run yourself:

```powershell
DepotDownloader -app 2073850 -qr -filelist scripts\frame-warp-file.txt -dir finals-reflex2
```

- `-app 2073850` is THE FINALS.
- `-filelist` points at [scripts/frame-warp-file.txt](scripts/frame-warp-file.txt), a pattern that matches only `nvngx_latewarp.dll`. Everything else in the game is skipped.
- If the QR code will not scan in your terminal (it needs dark-on-light colours), use the script, which sets them. Or replace `-qr` with `-username <your steam name>` and DepotDownloader asks for the password and Steam Guard code itself.

### Check the file

```powershell
Get-FileHash nvngx_latewarp.dll
```

The add-on was written against v310.7.0, SHA-256 `4CD075C1602458F731480DB39C8C84965FB15C36E77C5ECC3304A6C199A893D2` (THE FINALS, 10 December 2026). A newer game build may ship a newer runtime, which may or may not behave the same.

## 2. The HUD: Microsoft's shader compiler

The warp must leave the HUD where it is, so the add-on has to know how much the HUD covers each pixel. Cyberpunk works that out inside two of its own shaders and keeps it there. The add-on makes those two shaders again with that one number as an extra output, the first time the game uses them: it takes the game's own copy apart into text, changes a few lines, and puts it together and signs it. All of that is done by Microsoft's DirectX Shader Compiler, on your machine, in about a tenth of a second at the game's start.

For that it needs two of Microsoft's files, `dxcompiler.dll` and `dxil.dll`:

- **If a Windows SDK is installed** (it comes with Visual Studio's C++ workload), there is nothing to do. The add-on finds them there.
- **Otherwise** run this from this folder. It downloads Microsoft's release of 26 November 2026 (a 32 MB zip) from [Microsoft's GitHub page](https://github.com/microsoft/DirectXShaderCompiler/releases), checks it, and puts the two files in `dxc\`:

```powershell
scripts\get-shader-compiler.cmd
```

Or download `dxc_2026_11_26.zip` from that page yourself and take `bin\x64\dxcompiler.dll` and `bin\x64\dxil.dll` out of it.

Without the two files nothing breaks. The add-on then works the HUD's cover out for itself from the game's frame with the HUD and the frame without, as it did up to v0.3.0: translucent parts of the HUD are less exact, and under frame generation the HUD can ghost or move with the picture. The menu says so under Frame generation, and `ReShade.log` has a line saying whether the two shaders were made again.

The shaders are known by their digests, from the game build this was tested with. After a game update that changes them, nothing is swapped and the add-on falls back the same way.

## 3. Build from source (optional)

```powershell
.\build.bat
```

This fetches ReShade's add-on headers, Dear ImGui and the NGX SDK into `deps\` and builds `build\FrameWarp.addon64`.

## 4. Install

Copy these into `Cyberpunk 2077\bin\x64\`, next to ReShade's `dxgi.dll`:

- `FrameWarp.addon64` from the release (or `build\FrameWarp.addon64` if you compiled it)
- `nvngx_latewarp.dll`
- `dxcompiler.dll` and `dxil.dll` (step 2; not needed if a Windows SDK is installed)

**First-person viewmodels.** Since v0.5.2, FrameWarp excludes pixels closer than **0.75 metres** from the late warp by default. This reduces jitter on hands and held items when you turn. Nearby scenery inside that distance is also excluded. Third-person views are unaffected.

To override the distance, put a number in metres in `framewarp-gun.txt` next to the add-on. Use `0` to disable the exclusion. Existing overrides are preserved. Remove the file to restore the default. The add-on checks for changes during play.

To uninstall manually, remove `FrameWarp.addon64`. Only remove dependencies you added for FrameWarp if no other mods use them.

## 5. In the game

In Cyberpunk's graphics settings:

- **DLSS on** (any mode, DLAA included). The add-on takes the frame's depth when the game runs DLSS.
- **DLSS Frame Generation on.** The game only hands over the picture without its HUD while this is on. Unless you tick Frame generation in the add-on's menu, the add-on passes the setting on to Streamline as "off" and no frames are generated; the switch just has to be on in the game's menu.

Then play. **F10** switches the warp on and off (a high beep: on, a low one: off). A small counter drawn by ReShade shows the mouse delay with and without the warp, and the fps. Advanced can hide it and show a big one in its place.

Cyberpunk's look code tells the add-on when you turn the camera and how far it turns. The **Controller** option follows the game's stick input, including its response curve. If the add-on cannot find the look code after a game update, it falls back to measuring mouse movement against camera turns. Controller prediction requires the look code.

Settings are in ReShade's menu (Home), under Add-ons, Frame Warp:

| Setting | What it does |
|---|---|
| Frame Warp (F10) | The whole thing on or off |
| Movement | Follow changes in first-person camera position. Off by default. An existing choice in ReShade.ini is preserved. |
| Controller | Follow right-stick turns for Frame Warp and Draw ahead. On by default when the game's look code is available |
| Frame generation | DLSS Frame Generation runs, with the warp applied to eligible pictures. Off by default. See below |
| Multiplier | Shown while Frame generation is on: 2x up to what your card and the game's files allow |
| Extra frames (fps) | Frames a second to show; 0 (the default) is off, all the way right is no limit. Off while Frame generation is on. See below |
| Input delay (ms) | 0 (the default) aims the warp where the mouse points now. Higher aims it where the mouse pointed that many milliseconds ago: smaller warps and fewer edge artifacts, a later turn. See below |
| Draw ahead | One value from 0 to 2 for all cameras. Default **0.70**. Set it to 0 to disable prediction. Page Up and Page Down adjust it by 0.10 |
| Edge blur | 0 (the default) is off. Higher smears the strip the warp makes up at the screen's edge further. See below |
| Advanced | Folded shut. For seeing what the warp does, not for play. See [Looking at the warp itself](#looking-at-the-warp-itself) |

Hold the mouse over a setting for a line about what it does.

The add-on writes what it is doing to `ReShade.log` in the game's folder, in lines that start with `[Frame Warp]`, every five seconds.

## Third-person cameras

**Experimental on Cyberpunk 2077 PC 2.51** (Steam file version `3.0.5832351`). The add-on follows an existing camera. It does not add a third-person walking mode. A mod that moves the first-person camera may still appear as **First person** in the overlay.

When you turn in third person, the camera travels around the subject. The add-on matches the game's camera output to the view handed to the renderer. It uses the current pivot and camera offset to move the eye as it turns, both when drawing ahead and during the late warp. The character or vehicle stays in the scene without a separate mask.

Check the camera label under **Home → Add-ons → Frame Warp**. If a camera transition or a later camera adjustment makes the match unreliable, prediction can pause. This can happen repeatedly while driving. The `Frame Warp camera` lines in `ReShade.log` show how many camera samples were usable. On an unsupported game build the add-on keeps its first-person path.

The predicted turn does not run a new collision check. Watch for artifacts close to walls, when the camera recentres or when you switch views. Generated pictures use an interpolated camera and real-frame depth. If you see drift or broken edges, compare the same turn with the add-on's Frame generation option off.

## Fewer artifacts or a faster turn

When you turn, the warp slides the picture sideways, and the strip it uncovers at the edge of the screen has nothing drawn in it. The runtime fills it with the pixels that were already there, which is the smear you see. The further a frame is warped, the wider that strip.

Three things make the warps smaller:

- **A higher base fps.** Each frame is younger when it is shown, so there is less turning to make up.
- **Draw ahead.** Higher values can shrink the strip at the edge during a steady turn. Lower values reduce overshoot when you stop or reverse. Start at **0.70** and adjust in steps of 0.10. See [Draw ahead](#draw-ahead).
- **Input delay.** At 0 the warp makes up all of the game's delay: at about 110 fps the camera turn on screen was 1 to 2 ms old, against 22 to 28 ms without the warp. Every millisecond you add is a millisecond of turning the warp no longer has to make up, so the strip gets narrower and the turn gets that much later. It never makes the turn later than the game's own picture: past the game's own delay, more changes nothing. Draw ahead shortens itself to match. How much smear a given setting removes has not been measured yet; set it by eye.

The slider only works while the add-on reads the mouse itself, which it does in Cyberpunk 2077.

**Edge blur** does not make the strip smaller; it hides it. The strip is found from the same two cameras the warp runs with: a pixel is made up where the place it came from lies outside the picture that was drawn. Those pixels, and a few next to them, are smeared along the way the picture moved with what is drawn further in. The HUD is left out. This is the add-on's own and off by default: it builds and has been looked at in play, but how much it helps is a matter of taste and nothing about it has been measured, its cost on the card included. It is not applied to extra frames. A fade over time was tried on top of it and taken out again.

## Draw ahead

**One setting applies to every camera.** The add-on reads `framewarp-ahead.txt` beside `FrameWarp.addon64` and keeps your saved value on upgrade, including 0. The default for a fresh install is **0.70**. Older per-camera test files are ignored. A value of 1 predicts for the full estimated interval until the warp, before subtracting any Input delay.

With a controller, the add-on uses the game's most recent stick turn rate. Releasing the stick abruptly can cause a correction on frames already drawn ahead. Reduce the slider if that correction is distracting.

When the game sets a frame's camera, the add-on turns that camera to where the mouse is expected to point when the card runs the warp of that frame. Only the camera the frame is drawn with changes; the game's own aim does not. The guess has two parts:

- **The mouse reports that have already come** but that the game had not read when it set the camera. These are known, not guessed. In the recording below they were about 30% of the turn the warp had to make.
- **The mouse's speed over the last 5 ms**, carried forward for the time from the camera being set to the warp. The add-on measures that time itself (17.6 ms at the median, at about 93 fps, in the recording).

The following first-person mouse measurements come from replaying a 3-minute recording (about 13,400 frames, a 1000 Hz mouse, an RTX 5090) against different ways of guessing, and measuring how much turn each left for the warp to make:

| Way of guessing | Turn left to the warp |
|---|---|
| No draw ahead | 100% (3.2 degrees a frame on average) |
| The camera's own turn over the frame before, stretched forward, at 0.5 (how it worked up to v0.2.0) | 62% |
| The same at its best setting | 47% |
| From the mouse, as above, at 1 | 33% |

The table shows the result at 1.0. The default of 0.70 trades some of that reduction for less overshoot when you stop turning. The speed is taken between the mouse's own reports, so a mouse that reports less often gets a steady guess too: with the recording thinned to a report every 8 ms (a 125 Hz mouse), 37% was left. These are figures from replaying one recording of one player; what is left in the game itself has not been measured yet. Guessing from whether the mouse is speeding up or slowing down was tried too and gained about 1%, so it is not in.

A frame is not drawn ahead while the camera looks steeply up or down or leans, or while the add-on does not know what the mouse turns. Since v0.4.0 each axis goes on its own: in the recording the game's sway of the camera while walking made the pitch untrusted on a fifth of the frames, and that stopped the drawing ahead sideways too, where nine tenths of the turning is. With the game's look code listened to, neither axis is guessed at any more.

**The gun.** The game places the gun and the arms from its own camera. A frame drawn ahead has a camera turned on from that, so up to v0.3.0 the gun was drawn pushed the other way by as much as the frame was drawn ahead, which changes with every frame: it shook while you turned. Now the game's camera for its weapon plane gets the game's own turn back, and the gun is drawn where the game put it. Advanced has a switch for it, **Gun held still**, on by default.

**Advanced → Record mouse and frames (3 min)** writes a local `framewarp-record.csv` beside the game. It includes mouse reports, camera and warp timing, third-person camera samples, and XInput stick, trigger and button states when available. Review it before sharing.

## Extra frames

With the slider above 0, the add-on opens a borderless, click-through window of its own over the game's window and shows its pictures there: each of the game's frames as soon as the card has finished it, and then the same frame warped again to wherever the mouse points, as often as you ask for. No new picture of the world is made; only the aim is newer.

What to expect, measured on an RTX 5090 at 2560x1440:

- Each extra frame is one more warp and costs the card about 1 to 2 ms, so the ceiling is roughly 400 a second while turning. Typical play showed 180 to 250. With lighter graphics settings (a base of 120 to 150 fps) 360 to 480 a second were shown, averaged over five seconds.
- With the slider all the way right there is no limit: each extra frame is sent as soon as the card has finished the one before. They run ahead of the game's own work on the card, so expect the game's own fps to drop. This setting has not been measured yet.
- A frame is only shown when the mouse has moved since the last one. The "Shown fps" number counts a moment where nothing moved as a frame too, as any fps counter does.
- The game's own fps stayed the same in one test (56 to 58 with about 270 shown) and dipped a little in another (about 96 to 90).
- Edge smear is largest on the extra frames shown late in a game frame's life, because the frame is oldest then. A higher base fps and more draw ahead both shrink it.
- While the window is shown, each of the game's frames is held back until the card has finished the one before (7 to 8 ms at 57 fps). Without that, showing extra pictures made the game queue its frames about one frame deeper, and they came out more than twice as old. Why it does is not understood yet.

Known problems:

- **Not with RivaTuner Statistics Server (MSI Afterburner's overlay) or OBS's game capture.** Both hook every swap chain in the game, the add-on's window included, and the game crashes ([issue 1](https://github.com/chasmlol/reflex2-framewarp-reshade/issues/1)). While either is hooked into the game, extra frames stay off and the menu says so. Close it, then restart the game. In OBS, Display Capture or Window Capture do not hook the game and can be used instead of Game Capture. Other overlays and recorders that hook the game the same way may crash it too; only these two have been seen. Steam's overlay and NVIDIA's were loaded during testing without a crash.
- ReShade's menu and effects are drawn on the game's own frames, which are under the window. Extra frames pause while ReShade's menu is open.
- Only 8-bit and 10-bit swap chain formats are handled; with any other, extra frames stay off.
- Borderless or windowed only; exclusive fullscreen has not been tried.

## Frame generation

NVIDIA says Frame Warp is not compatible with Frame Generation, and THE FINALS does not offer the two together. This is an experiment that runs them together anyway: with the box ticked, the add-on passes the game's DLSS Frame Generation setting on to Streamline as it is, and warps every picture that reaches the screen.

How it works:

- For each frame the game draws, frame generation shows its generated pictures first and the game's own picture last. All of them reach the add-on within about half a millisecond of each other, and the card then shows them evenly spaced.
- A generated picture is warped from the camera it stands for: that share of the way from the camera of the frame before to this frame's camera.
- The aims are spaced as the pictures are. The game's own picture is aimed where the mouse points now, and each generated picture where it pointed as long ago as it is shown before the game's own. Without that, every picture of a frame gets the same aim and turning steps at the base fps.
- The HUD is laid on last. The game writes each frame twice in one step: with its HUD, which it shows, and without, which it hands to Streamline. The add-on keeps a copy of both and then copies the second over the first, so the picture the game shows, and frame generation makes its pictures from, has no HUD in it. At each present, after the warp, the HUD is laid on from the copy: `shown = frame with HUD + (1 - the HUD's cover) x (this picture - frame without HUD)`. Neither frame generation nor the warp touches the HUD that way. It needs the HUD's cover from the game's shaders (step 2 of the setup). Up to v0.3.0 the HUD was taken off each generated picture by a guess, which left ghosts of the minimap and the HUD's glow moving with the camera.
- The multiplier asks frame generation for more pictures per frame than the game's own menu setting does, up to the most it reports for your card (6x on an RTX 5090 with the game's files of December 2026).

What to expect, measured on an RTX 5090 at 2560x1440:

- At 2x the fps shown went from 62 to 66 (frame generation off) to 107 to 127, with the game's own fps at 53 to 63. At 6x, 420 to 475 a second were shown.
- The turn is later than with extra frames. Reasoned, not measured: by the time from the first picture of a frame to its last, which is half a base frame at 2x and five sixths of one at 6x. Extra frames aim each picture about 1 ms before it is shown.
- Clicks and movement get frame generation's usual delay of about a frame. The warp only makes up for turning.
- What it gains over extra frames: the world itself (people, cars, your own walking) looks smoother, not only the turn.

Known problems:

- No extra frames while it is on.
- Movement is not in the warp of generated pictures.
- The HUD changes at the base fps: every picture of a frame gets that frame's HUD.
- The HUD is laid on in the colours the game wrote, after its own tone curve, so translucent parts of it can be a shade off on generated pictures.
- While it is on, the game's own picture has no HUD until the add-on lays it on. What that does to the game's photo mode and its own screenshots has not been checked.
- Laying the HUD on costs two copies of the screen and one pass at every present. Not measured.
- Generated pictures were looked at in play only. The add-on's own tests run the game where frame generation makes no pictures.
- At 6x about 3 in 100 of the game's frames were counted as five pictures and the next as seven, so now and then one picture is warped from the wrong point between two cameras.
- When the card cannot hold the multiplier, frame generation drops pictures and the number to a frame changes from frame to frame (in one log at 6x: 1, 5 and 6 mixed, at a base of 53 to 60 fps). The add-on tells the game's own picture by counting, so up to v0.2.0 it then took the wrong one and the whole picture broke up into ghosts. Since v0.3.0 no picture is taken for the game's own while the number does not hold. That is reasoned from the log and not yet seen at 6x in the game. Since v0.4.0 the HUD does not go by that count at all. A lower multiplier that holds is the better choice either way.
- Input delay works with it, but that has not been checked in the game since it was last changed.

## Looking at the warp itself

The Advanced part of the menu is for seeing what the warp does, not for play. It is new and little tested. Only the two counter settings are kept after a restart, and there are no extra frames while any of the first three is on.

| Setting | What it does |
|---|---|
| Freeze the frame | No new frames are shown. One frame is kept and warped at every present to wherever you look, and to where you walk if Movement is offered. The HUD and the gun freeze with it. Close the menu to look around |
| Zoom out | 0 to 70 degrees. Only the warp's aimed camera sees wider, so the frame sits inside the screen and its edges show |
| Black where nothing is warped | NVIDIA's runtime leaves the old pixel where it has nothing to warp, which cannot be told from picture. This draws those pixels black. It comes on with the two above, and can be ticked alone while you play |
| Gun held still | The gun and arms are drawn where the game put them while the world is drawn ahead. On by default. Off: the gun shakes as you turn |
| Hide the small counters | The small counter is not drawn |
| Big fps and latency | A black box at the top left with the fps and the latency in large figures. The latency is how old the camera turn on screen is: with the warp while it is warping, the game's own when it is not. With Frame generation at work it shows the base fps and the frame generation fps apart; with extra frames, the base fps and the fps shown |
| Record mouse and frames (3 min) | See [Draw ahead](#draw-ahead) |

Turning alone only uncovers the edges of the screen. Holes inside the picture come from the camera moving, when near things shift further than what is behind them, and from what is left out of the warp: the gun and the HUD stay put while the world behind them moves.

The warp in all of this is still NVIDIA's. The freeze, the wider camera and the black are the add-on's. To find the pixels nothing was warped to, a picture whose colours give each pixel's own place is warped in place of the frame. Each pixel that comes out then names the pixel it was taken from; that one is put through the same cameras with its depth, and if it does not land there, nothing was warped there and the pixel is drawn black.

## Other games

Nothing here has been tried outside Cyberpunk 2077. What the add-on relies on:

- Direct3D 12 and NVIDIA Streamline (`sl.interposer.dll`), with the game giving Streamline its camera matrices each frame.
- The game running DLSS (for the depth buffer) and handing Streamline the picture without its HUD (in Cyberpunk: only with frame generation switched on).
- A first-person camera turned by the raw mouse for the generic path. The controller and third-person paths rely on Cyberpunk-specific camera code.
- For draw ahead: one function of the game, found by its bytes (`hook_frame_camera` in `src/framewarp.cpp`). In another game it is not found and draw ahead is simply not offered.
- The game's look code, its cameras for each rendering plane and its two HUD shaders are found the same way, by their bytes or digests. In another game none is found: the mouse is measured from the camera, the gun is not held still, and the HUD's cover is worked out.

## Looking inside

Empty files next to the add-on switch on its own diagnostics; each is described in `src/framewarp.cpp`:

- `framewarp-dump.on`: writes the pictures of one warp (colour, depth, output, mask).
- `framewarp-trace.on`: a line per frame to `framewarp-trace.csv`.
- `framewarp-presents.on`: what the game does around its presents, to `framewarp-presents.csv`.
- `framewarp-selftest.on`: checks of the first frames.
- `framewarp-layer-test.txt` holding a number: tests of the extra frames (see `g_layer_test`).
- `framewarp-burst.on`: a part of each of 80 pictures in a row as they go to the screen, with notes on each, to `framewarp-burst.bin` and `.txt`.
- `framewarp-hud.on`, `framewarp-hudseq.on`: records of how the game draws its HUD. The second also writes the compute shaders it sees at work to `framewarp-shaders\`.
- `framewarp-gamecover.off`: the game's two HUD shaders are left as they are.
- `framewarp-hudlast.off`: under frame generation the HUD is not taken out and laid on last.

## Files

- `src\framewarp.cpp`: the add-on.
- `src\camera_profiles.h` contains pose matching and orbit calculations.
- `src\native_cameras.h` reads the supported Cyberpunk camera components.
- `tests\run.bat` runs offline camera and settings checks after a build. It requires Python 3 on PATH and the same C++ tools as the add-on. These checks use simulated poses and inputs.

- `src\latewarp.h/.cpp`: the wrapper around NGX feature 15, from reflex2-warp-lab.
- `src\hud_rebuild.h`: makes the game's two HUD shaders again with Microsoft's compiler. Holds what they are known by and the change, and nothing of the game's.
- `tools\hud_rebuild_test.cpp`, `tools\build.bat`: a check of that outside the game, on a shader you took from your own game.
- [`installer\`](installer/README.md) contains the optional Windows installer and its build and test instructions.
- `scripts\get-shader-compiler.cmd`: the download of Microsoft's two files.
- `scripts\get-frame-warp-file.cmd`, `scripts\frame-warp-file.txt`: the download from THE FINALS.
- `scripts\fetch-deps.bat`: fetches ReShade's headers, ImGui and the NGX SDK into `deps\`.
- `build.bat`: the build, with MSVC.

Whether you may ship NVIDIA's DLL with your own software is a question for NVIDIA's licence terms, not this repository.

## Help and discussion

Questions, help with setting it up, or just talking about Frame Warp: https://discord.gg/zd5C6dv3y

Bugs can also go in this repository's [issues](https://github.com/chasmlol/reflex2-framewarp-reshade/issues).

## Licence

MIT for the files in this repository; see [LICENSE](LICENSE).
