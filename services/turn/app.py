"""Smart Turn end-of-turn service (V0-4).

POST /v1/turn  raw 16 kHz mono PCM16 (any length up to the body cap; the last 8 s are used,
               zero-padded at the start when shorter — upstream truncate_audio_to_last_n_seconds)
               -> {"done": bool, "probability": float in 0..1}; done is probability > 0.5.
GET  /health   -> {"status": "ok"} once the model is loaded (the model loads before listen).

Model: Pipecat Smart Turn v3 CPU int8 ONNX, fetched at image build from a pinned Hugging Face
revision and sha256-verified (see Dockerfile / README.md). Never committed as a blob.

Inference mirrors upstream pipecat-ai/smart-turn inference.py at the pinned GitHub revision
(recorded in README.md): truncate/pad to 8 s, Whisper log-mel feature extraction
(chunk_length=8), one ONNX run. The feature extraction here is a numpy reimplementation
(no transformers/torch in the image); the service test compares its output shape/finiteness
on real clips and the pinned numbers are recorded in README.md.
"""

import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
import onnxruntime as ort

SAMPLE_RATE = 16000
WINDOW_SAMPLES = 8 * SAMPLE_RATE            # model window: last 8 s
N_FFT = 400
HOP_LENGTH = 160
N_MELS = 80
MAX_BODY_BYTES = 1_048_576                  # internal service; legit calls are <= 256000 bytes
MODEL_PATH = os.environ.get("TURN_MODEL_PATH", "/app/model.onnx")

_predict_lock = threading.Lock()


def _mel_filterbank() -> np.ndarray:
    """Slaney-style mel filterbank, 80 filters over 0..8000 Hz at 200 FFT bins (400-point FFT).

    Matches the filterbank construction used by transformers' WhisperFeatureExtractor
    (librosa-style slaney mel with triangular filters normalised by bandwidth).
    """
    fmin, fmax = 0.0, SAMPLE_RATE / 2
    # Slaney mel scale: linear below 1000 Hz, logarithmic above.
    def hz_to_mel(f: np.ndarray) -> np.ndarray:
        f_sp = 200.0 / 3.0
        mel = f / f_sp
        min_log_hz = 1000.0
        min_log_mel = min_log_hz / f_sp
        logstep = np.log(6.4) / 27.0
        log_t = f >= min_log_hz
        mel[log_t] = min_log_mel + np.log(f[log_t] / min_log_hz) / logstep
        return mel

    def mel_to_hz(m: np.ndarray) -> np.ndarray:
        f_sp = 200.0 / 3.0
        min_log_hz = 1000.0
        min_log_mel = min_log_hz / f_sp
        logstep = np.log(6.4) / 27.0
        f = m * f_sp
        log_t = m >= min_log_mel
        f[log_t] = min_log_hz * np.exp(logstep * (m[log_t] - min_log_mel))
        return f

    n_fft_bins = N_FFT // 2 + 1
    fft_freqs = np.linspace(0, SAMPLE_RATE / 2, n_fft_bins)
    mel_min = hz_to_mel(np.array([fmin], dtype=np.float64))[0]
    mel_max = hz_to_mel(np.array([fmax], dtype=np.float64))[0]
    mel_points = np.linspace(mel_min, mel_max, N_MELS + 2)
    freq_points = mel_to_hz(mel_points)
    fb = np.zeros((N_MELS, n_fft_bins), dtype=np.float64)
    for i in range(N_MELS):
        left, centre, right = freq_points[i], freq_points[i + 1], freq_points[i + 2]
        up = (fft_freqs - left) / (centre - left)
        down = (right - fft_freqs) / (right - centre)
        enorm = 2.0 / (right - left)
        fb[i] = np.maximum(0.0, np.minimum(up, down)) * enorm
    return fb.astype(np.float32)


_MEL_FILTERS = _mel_filterbank()
_WINDOW = np.hanning(N_FFT + 1)[:-1].astype(np.float32)  # periodic Hann, as torch.hann_window default


def log_mel_spectrogram(audio: np.ndarray) -> np.ndarray:
    """Whisper log-mel features for exactly 8 s of 16 kHz audio -> float32 array (80, 800).

    Centered STFT (reflect padding of n_fft//2 on both sides, hop 160) gives 801 frames;
    the last frame is dropped (800 frames), matching upstream. Log compression: log10 with
    ceiling at (max - 8), then do_normalize (subtract mean / divide by std over the whole
    spectrogram), matching WhisperFeatureExtractor(do_normalize=True).
    """
    padded = np.pad(audio, N_FFT // 2, mode="reflect")
    frames = np.lib.stride_tricks.sliding_window_view(padded, N_FFT)[::HOP_LENGTH][:800]
    frames = frames * _WINDOW
    spectrum = np.fft.rfft(frames, n=N_FFT, axis=-1)
    power = (spectrum.real ** 2 + spectrum.imag ** 2).T  # (fft bins, frames)
    mel = _MEL_FILTERS @ power
    log_spec = np.log10(np.maximum(mel, 1e-10))
    log_spec = np.maximum(log_spec, log_spec.max() - 8.0)
    log_spec = (log_spec - log_spec.mean()) / (log_spec.std() if log_spec.std() > 0 else 1.0)
    return log_spec.astype(np.float32)


def predict(pcm: bytes, session: ort.InferenceSession) -> tuple[bool, float]:
    if len(pcm) == 0:
        raise ValueError("empty audio")
    if len(pcm) % 2 != 0:
        raise ValueError("PCM16 audio has odd byte length")
    audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
    # Last 8 s at most, zero-padded at the beginning when shorter (upstream behaviour).
    if audio.shape[0] > WINDOW_SAMPLES:
        audio = audio[-WINDOW_SAMPLES:]
    elif audio.shape[0] < WINDOW_SAMPLES:
        audio = np.pad(audio, (WINDOW_SAMPLES - audio.shape[0], 0))
    features = np.expand_dims(log_mel_spectrogram(audio), axis=0)
    with _predict_lock:
        outputs = session.run(None, {"input_features": features})
    probability = float(np.asarray(outputs[0]).reshape(-1)[0])
    probability = min(1.0, max(0.0, probability))
    return probability > 0.5, probability


def build_session(model_path: str) -> ort.InferenceSession:
    opts = ort.SessionOptions()
    opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    opts.inter_op_num_threads = 1
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    return ort.InferenceSession(model_path, sess_options=opts)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    session: ort.InferenceSession  # set in main before serving

    def log_message(self, fmt: str, *args) -> None:  # one short line per request, no audio data
        sys.stderr.write("%s %s\n" % (self.address_string(), fmt % args))
        sys.stderr.flush()

    def _json(self, status: int, obj: dict) -> None:
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        if self.path == "/health":
            self._json(200, {"status": "ok"})
        else:
            self._json(404, {"error": "not found"})

    def do_POST(self) -> None:
        if self.path != "/v1/turn":
            self._json(404, {"error": "not found"})
            return
        raw_length = self.headers.get("Content-Length")
        try:
            length = int(raw_length) if raw_length is not None else -1
        except ValueError:
            length = -1
        if length < 0:
            self._json(400, {"error": "missing or invalid Content-Length"})
            return
        if length > MAX_BODY_BYTES:
            self._json(413, {"error": "audio too large"})
            return
        pcm = self.rfile.read(length) if length > 0 else b""
        try:
            done, probability = predict(pcm, self.session)
        except ValueError as e:
            self._json(400, {"error": str(e)})
            return
        except Exception:
            import traceback
            traceback.print_exc()  # server log only; the client gets a generic 500
            self._json(500, {"error": "inference failed"})
            return
        self._json(200, {"done": done, "probability": probability})


def main() -> None:
    host = os.environ.get("TURN_HOST", "0.0.0.0")
    port = int(os.environ.get("TURN_PORT", "8000"))
    if not os.path.exists(MODEL_PATH):
        sys.stderr.write(f"model not found at {MODEL_PATH} (fetched at image build; see README.md)\n")
        sys.exit(1)
    Handler.session = build_session(MODEL_PATH)
    server = ThreadingHTTPServer((host, port), Handler)
    server.daemon_threads = True
    sys.stderr.write(f"smart-turn service listening on {host}:{port} model={MODEL_PATH}\n")
    sys.stderr.flush()
    server.serve_forever()


if __name__ == "__main__":
    main()
