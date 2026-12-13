# Base FPS timing

The cap controls how often Cyberpunk starts a real frame. Use a fixed frame generation multiplier when comparing it with other limiters. For instance, at 80 base FPS the budget is 12.5 ms regardless of whether frame generation shows one, two or four pictures. The GPU and display still determine how many pictures actually reach the screen.

## Why limit here?

[RTSS developer Unwinder's explanation in CapFrameX](https://github.com/CXWorld/CapFrameX/releases/tag/v1.7.4) distinguishes two goals. Async and back-edge limiting target regular frame starts, which is useful for controlling the interval between input samples. Front-edge limiting targets regular presents. An even graph at one point can hide jitter at the other.

[Special K's Latent Sync documentation](https://wiki.special-k.info/en/Advanced/Video) describes the tradeoff between delaying the next frame and timing a present for scanout. [Its limiter implementation](https://github.com/SpecialKO/SpecialK/blob/main/src/framerate.cpp) also shows why fractional clock ticks, missed deadlines and the cost of spinning matter. FrameWarp uses its own timing code focused on game frame starts. It does not implement scanline sync or replace NVIDIA's queue management.

## Where the time goes

1. Run the game's [Streamline Reflex sleep](https://github.com/NVIDIA-RTX/Streamline/blob/v2.14.1/docs/ProgrammingGuideReflex.md) once and keep its result. Wait only for the part of the base frame budget still left when it returns. If that call is absent, use the simulation-start marker. Ignore duplicate tokens and suppress the fallback while Reflex sleep is active.
2. Track deadlines with [QueryPerformanceCounter](https://learn.microsoft.com/en-us/windows/win32/sysinfo/acquiring-high-resolution-time-stamps). Carry fractional ticks forward. If a frame is over 0.1 ms late, start the next interval from its actual release time. This avoids a burst of short frames after a hitch.
3. Use a [high-resolution waitable timer](https://learn.microsoft.com/en-us/windows/win32/api/synchapi/nf-synchapi-createwaitabletimerexw) for the long wait. Adjust the final spin allowance from 0.2 to 0.9 ms based on recent wake times. A timer failure falls back to whole-millisecond sleep plus the remaining short wait. No changes to system timer resolution or thread priorities are needed for the cap.

The limiter never waits in Present, on a generated frame, or in the late mouse update. The simulation fallback may run later in input processing. Check `Frame Warp base cap` in `ReShade.log` for the active path. A late arrival means the game reached the limiter over 0.1 ms past its deadline. The reported mean wait covers just the time FrameWarp added.

**Dynamic Multi Frame Generation** has different timing requirements. [NVIDIA recommends its Reflex frame rate limiter for Dynamic MFG](https://github.com/NVIDIA-RTX/Streamline/blob/main/docs/ProgrammingGuideDLSS_G.md). Leave this cap off with Dynamic MFG. The settings here target fixed multipliers.

## How to compare

Run `tests\run.bat --bench` to check the scheduler and measure 400 real CPU intervals at each of four rates after warmup. A separate timer simulates variable work from 10% to 60% of each budget. The benchmark measures the pacing thread, with no game rendering or display latency measurement.

For a game comparison, keep Reflex, refresh rate, VRR, graphics settings, multiplier and camera route the same. Pick a base FPS the game can sustain. Warm up the same save, then collect repeated runs with one cap active at a time. Verify the actual base rate in each run because external tools can count generated pictures. Compare frame-start intervals and displayed intervals separately, including the 99th percentile. For input latency, use a click-to-photon instrument or a high-speed camera. Neither average FPS nor the time spent waiting measures end-to-end latency.
