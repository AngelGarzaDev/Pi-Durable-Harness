// S1b: gapless reply playback (AudioWorklet).
//
// The reply player used to decode each TTS chunk to a WAV blob and play it
// through an <audio> element, which put an audible gap between chunks and
// could not consume a live PCM stream. This module replaces that sink with
// an AudioWorklet processor fed raw PCM16 at 24 kHz mono:
//
//   in : {type:"push", samples:Int16Array} | {type:"clear"} |
//        {type:"pause"} | {type:"resume"}
//   out: {played:<cumulative samples>} every 100ms of audio actually played
//
// PlayerCore is the pure, testable core (no worklet globals needed): the
// processor below is a thin adapter, and the page-side controller
// createWorkletSink() owns the AudioContext/node wiring. Tests drive
// PlayerCore through the same message objects the port carries, plus a
// fake-port processor, so no real AudioContext is needed.
//
// Playback model:
// - Samples queue in a Float32 queue (about 10s at 24kHz is all the page
//   ever pushes ahead; the queue simply grows to whatever was pushed).
// - Playback starts once 100ms (2400 samples) is buffered ("primed") and
//   never un-primes except on clear().
// - Gain ramps over 15ms (360 samples) whenever the target flips
//   (prime/resume -> 1, pause/clear -> 0) so starts/stops do not click.
// - Underrun (queue empty while playing) outputs silence and does NOT
//   count it as played; pause consumes nothing.
// - clear() resets the queue and the played counters (a new utterance).

const SAMPLE_RATE = 24000;
const PRIME_SAMPLES = 2400; // 100ms at 24kHz
const REPORT_EVERY = 2400; // 100ms of played audio between reports
const RAMP_SAMPLES = 360; // 15ms at 24kHz
const COMPACT_AT = 32768;

export class PlayerCore {
  constructor() {
    this.queue = new Float32Array(0);
    this.qStart = 0;
    this.primed = false;
    this.paused = false;
    this.played = 0; // cumulative samples output since last clear()
    this.reportedAt = 0; // played value at the last report
    this.gain = 0;
  }

  get buffered() {
    return this.queue.length - this.qStart;
  }

  apply(msg) {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "push") this.push(msg.samples);
    else if (msg.type === "clear") this.clear();
    else if (msg.type === "pause") this.paused = true;
    else if (msg.type === "resume") this.paused = false;
  }

  push(samples) {
    if (!samples || samples.length === 0) return;
    const n = samples.length;
    const unread = this.buffered;
    const merged = new Float32Array(unread + n);
    if (unread > 0) merged.set(this.queue.subarray(this.qStart), 0);
    for (let i = 0; i < n; i++) merged[unread + i] = samples[i] / 32768;
    this.queue = merged;
    this.qStart = 0;
    if (!this.primed && merged.length >= PRIME_SAMPLES) this.primed = true;
  }

  clear() {
    this.queue = new Float32Array(0);
    this.qStart = 0;
    this.primed = false;
    this.played = 0;
    this.reportedAt = 0;
    this.gain = 0; // next prime ramps up from silence (review F4)
  }

  processInto(out) {
    const playing = this.primed && !this.paused;
    const step = 1 / RAMP_SAMPLES;
    let consumed = 0;
    for (let i = 0; i < out.length; i++) {
      if (playing) {
        if (this.gain < 1) this.gain = Math.min(1, this.gain + step);
        if (this.qStart < this.queue.length) {
          out[i] = this.queue[this.qStart++] * this.gain;
          consumed++;
        } else {
          out[i] = 0; // underrun silence: not counted as played
        }
      } else if (this.primed && this.paused && this.gain > 0 && this.qStart < this.queue.length) {
        // Pause ramp-down (D5): fade out over 15ms, consuming and counting
        // played samples, then stop consuming once the gain reaches zero.
        this.gain = Math.max(0, this.gain - step);
        out[i] = this.queue[this.qStart++] * this.gain;
        consumed++;
      } else {
        out[i] = 0;
      }
    }
    this.played += consumed;
    if (this.qStart > 0 && (this.qStart === this.queue.length || this.qStart >= COMPACT_AT)) {
      this.queue = this.queue.slice(this.qStart);
      this.qStart = 0;
    }
    // Report every 100ms of played audio, plus one final report when the queue
    // drains so the page can signal utterance end (review F1: without it the
    // last <100ms remainder is never reported and playback appears to hang).
    const drained = consumed > 0 && this.buffered === 0 && this.played > this.reportedAt;
    if (this.played - this.reportedAt >= REPORT_EVERY || drained) {
      this.reportedAt = this.played;
      return { type: "played", samples: this.played };
    }
    return null;
  }
}

// The worklet globals (AudioWorkletProcessor/registerProcessor) are not in
// the DOM lib the public tsconfig checks against, so reach them through
// globalThis (any), like capture.js reaches the vendored VAD globals.
const PdwAudioWorkletProcessor = /** @type {any} */ (globalThis).AudioWorkletProcessor;
const pdwRegisterProcessor = /** @type {any} */ (globalThis).registerProcessor;
if (typeof pdwRegisterProcessor === "function" && typeof PdwAudioWorkletProcessor === "function") {
  class PdwPlayerProcessor extends PdwAudioWorkletProcessor {
    constructor() {
      super();
      this.core = new PlayerCore();
      this.port.onmessage = (event) => this.core.apply(event.data);
    }
    process(_inputs, outputs) {
      const channels = outputs[0];
      const report = this.core.processInto(channels[0]);
      for (let c = 1; c < channels.length; c++) channels[c].set(channels[0]);
      if (report) this.port.postMessage(report);
      return true;
    }
  }
  pdwRegisterProcessor("pdw-player", PdwPlayerProcessor);
}

export async function createWorkletSink(deps = {}) {
  const makeContext =
    deps.audioContextFactory ||
    (() => new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: "interactive" }));
  const ctx = makeContext();
  if (ctx.sampleRate && ctx.sampleRate !== SAMPLE_RATE) throw new Error("AudioContext sample rate " + ctx.sampleRate + " cannot play 24 kHz PCM at speed");
  const url = deps.workletUrl || new URL("./player-worklet.js", import.meta.url).href;
  await ctx.audioWorklet.addModule(url);
  const node = new AudioWorkletNode(ctx, "pdw-player", {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [1],
  });
  let echoPc = null;
  const echoPcs = []; // tracked from construction so a negotiation failure closes every peer instead of leaking it (review F5)
  if (deps.echoFallback === true) {
    // B1 echo fallback (D-B1-4): route worklet output through a
    // MediaStreamDestination into a local RTCPeerConnection pair and play
    // the received stream in an <audio> element, so Chrome's echo canceller
    // treats playback as far-end call audio. Any failure falls back to the
    // direct destination connection below's counterpart (never double-routed).
    let destNode = null;
    try {
      destNode = ctx.createMediaStreamDestination();
      node.connect(destNode);
      const pc1 = new RTCPeerConnection();
      echoPcs.push(pc1);
      echoPc = echoPcs;
      const pc2 = new RTCPeerConnection();
      echoPcs.push(pc2);
      pc1.addEventListener("icecandidate", (e) => { if (e.candidate) pc2.addIceCandidate(e.candidate).catch(() => {}); });
      pc2.addEventListener("icecandidate", (e) => { if (e.candidate) pc1.addIceCandidate(e.candidate).catch(() => {}); });
      pc2.addEventListener("track", (e) => {
        const el = new Audio();
        el.srcObject = e.streams && e.streams[0] ? e.streams[0] : null;
        el.autoplay = true;
        const played = el.play();
        if (played && typeof played.catch === "function") played.catch(() => {});
      });
      for (const track of destNode.stream.getTracks()) pc1.addTrack(track, destNode.stream);
      const offer = await pc1.createOffer();
      await pc1.setLocalDescription(offer);
      await pc2.setRemoteDescription(pc1.localDescription ?? offer);
      const answer = await pc2.createAnswer();
      await pc2.setLocalDescription(answer);
      await pc1.setRemoteDescription(pc2.localDescription ?? answer);
    } catch {
      echoPc = null;
      for (const pc of echoPcs) { try { pc.close(); } catch { /* already gone */ } }
      try { if (destNode) node.disconnect(destNode); } catch { try { node.disconnect(); } catch { /* not connected */ } } // never double-route: drop every echo connection before the direct one
      try { node.connect(ctx.destination); } catch { /* already connected */ }
    }
  } else {
    node.connect(ctx.destination);
  }
  node.port.onmessage = (event) => {
    const played = event.data && (typeof event.data.samples === "number" ? event.data.samples : event.data.played);
    if (typeof played === "number" && deps.onPlayed) deps.onPlayed(played);
  };
  return {
    ctx,
    push(samples) { node.port.postMessage({ type: "push", samples }); },
    clear() { node.port.postMessage({ type: "clear" }); },
    pause() { node.port.postMessage({ type: "pause" }); },
    resume() { node.port.postMessage({ type: "resume" }); },
    async resumeCtx() { if (ctx.state === "suspended" || ctx.state === "interrupted") await ctx.resume(); },
    async dispose() {
      try { echoPc?.forEach((pc) => { try { pc.close(); } catch { /* already gone */ } }); } catch { /* already gone */ }
      try { node.disconnect(); } catch { /* already gone */ }
      try { await ctx.close(); } catch { /* already closed */ }
    },
  };
}
