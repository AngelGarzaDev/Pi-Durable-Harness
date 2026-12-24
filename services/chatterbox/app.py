"""Original Chatterbox TTS sidecar (TTS-VOICE-CLONE).

Minimal OpenAI-compatible audio-speech server around ResembleAI/chatterbox (the 500M
original model, which can clone a voice from a short reference sample):

  GET    /health                 {ok, modelLoaded}
  GET    /voices                 {voices:[{name,fileName,bytes}]}
  POST   /voices                 multipart {name, file} enrol a named voice sample
  DELETE /voices/{name}          remove an enrolled voice
  POST   /v1/audio/speech        JSON {input, voice?, exaggeration?, cfg_weight?,
                                 temperature?} -> 24 kHz mono 16-bit WAV

Stdlib HTTP server only (the turn service pattern); the model itself comes from the
chatterbox-tts package and is loaded lazily, once, under a lock. Speech is generated
per chunk (<=280 chars) and always returned as one WAV file: the app parses WAV on
both its whole-file and streaming speech paths. Unknown voices are a JSON 404.
Cloned speech carries the upstream PerTh watermark (unavoidable, upstream behaviour).
"""
import email.policy
import io
import json
import os
import re
import threading
import uuid
import wave
from email.parser import BytesParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlparse

HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "8000"))
VOICES_DIR = os.environ.get("VOICES_DIR", "/voices")
DEVICE = os.environ.get("CHATTERBOX_DEVICE", "cpu")
MODEL_NAME = os.environ.get("CHATTERBOX_MODEL_NAME", "chatterbox")
SAMPLE_RATE = 24000
MAX_BODY_BYTES = 16 * 1024 * 1024
MAX_CHARS = 280
VOICE_NAME_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
VOICE_EXTS = (".wav", ".mp3", ".ogg", ".m4a")

_model = None
_model_lock = threading.Lock()
_generate_lock = threading.Lock()
# voice path -> ((mtime_ns, size, exaggeration), (t3_cond, s3gen_cond))
_cond_cache = {}


class BodyTooLarge(Exception):
    """Content-Length exceeds MAX_BODY_BYTES; the caller answers 413 and closes."""


def get_model():
    global _model
    if _model is not None:
        return _model
    with _model_lock:
        if _model is None:
            from chatterbox.tts import ChatterboxTTS
            _model = ChatterboxTTS.from_pretrained(device=DEVICE)
    return _model


def valid_voice_name(name):
    return bool(VOICE_NAME_RE.match(name or "")) and name not in (".", "..")


def voice_file_for(name):
    if not valid_voice_name(name):
        return None
    try:
        entries = sorted(os.listdir(VOICES_DIR))
    except FileNotFoundError:
        return None
    for entry in entries:
        stem, ext = os.path.splitext(entry)
        if stem == name and ext.lower() in VOICE_EXTS:
            return os.path.join(VOICES_DIR, entry)
    return None


def list_voices():
    voices = []
    try:
        entries = sorted(os.listdir(VOICES_DIR))
    except FileNotFoundError:
        return voices
    for entry in entries:
        stem, ext = os.path.splitext(entry)
        if ext.lower() in VOICE_EXTS and valid_voice_name(stem):
            path = os.path.join(VOICES_DIR, entry)
            try:
                size = os.path.getsize(path)
            except OSError:
                continue
            voices.append({"name": stem, "fileName": entry, "bytes": size})
    return voices


def remove_voice_files(name):
    removed = False
    try:
        entries = os.listdir(VOICES_DIR)
    except FileNotFoundError:
        return False
    for entry in entries:
        stem, ext = os.path.splitext(entry)
        if stem == name and ext.lower() in VOICE_EXTS:
            os.remove(os.path.join(VOICES_DIR, entry))
            removed = True
    return removed


def save_voice(name, file_name, data):
    ext = os.path.splitext(file_name or "")[1].lower()
    if ext not in VOICE_EXTS:
        ext = ".wav"
    os.makedirs(VOICES_DIR, exist_ok=True)
    tmp_path = os.path.join(VOICES_DIR, name + ".upload-" + uuid.uuid4().hex + ext)
    final_path = os.path.join(VOICES_DIR, name + ext)
    with open(tmp_path, "wb") as fh:
        fh.write(data)
    try:
        import librosa
        audio, _sr = librosa.load(tmp_path, sr=SAMPLE_RATE, mono=True)
        if audio is None or len(audio) == 0:
            raise ValueError("empty audio")
    except Exception:
        try:
            os.remove(tmp_path)
        except OSError:
            pass
        raise
    with _generate_lock:
        remove_voice_files(name)
        os.replace(tmp_path, final_path)
        for key in list(_cond_cache):
            if os.path.splitext(os.path.basename(key))[0] == name:
                _cond_cache.pop(key, None)


def parse_multipart(body, content_type):
    """Parse multipart/form-data {name, file} enrolment posts with the stdlib email parser.

    The email parser splits parts on real boundaries only, so file bytes that happen to
    contain the boundary string cannot corrupt the fields the way a naive body split could.
    Returns {field_name: (filename_or_None, data)}; {} when the body is not parseable.
    """
    try:
        head = ("Content-Type: %s\r\n\r\n" % (content_type or "")).encode("utf-8", "ignore")
        msg = BytesParser(policy=email.policy.default).parsebytes(head + body)
        fields = {}
        for part in msg.iter_parts():
            name = part.get_param("name", header="content-disposition")
            if not name:
                continue
            filename = part.get_param("filename", header="content-disposition")
            fields[name] = (filename, part.get_payload(decode=True) or b"")
        return fields
    except Exception:
        return {}


def chunk_text(text):
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", text.strip()) if s.strip()] or [text.strip()]
    chunks = []
    current = ""
    for sentence in sentences:
        pieces = [sentence[i:i + MAX_CHARS] for i in range(0, len(sentence), MAX_CHARS)] or [sentence]
        for piece in pieces:
            if current and len(current) + 1 + len(piece) > MAX_CHARS:
                chunks.append(current)
                current = piece
            else:
                current = (current + " " + piece).strip() if current else piece
    if current:
        chunks.append(current)
    return chunks


def tensor_to_pcm16(wav):
    import numpy as np
    if hasattr(wav, "detach"):
        wav = wav.detach().cpu()
    if hasattr(wav, "numpy"):
        wav = wav.numpy()
    arr = np.asarray(wav, dtype=np.float32).reshape(-1)
    arr = np.clip(arr, -1.0, 1.0)
    return (arr * 32767.0).astype("<i2").tobytes()


def synthesize(text, voice_path, exaggeration, cfg_weight, temperature):
    model = get_model()
    kwargs = {"exaggeration": exaggeration, "cfg_weight": cfg_weight, "temperature": temperature}
    with _generate_lock:
        if voice_path:
            stat = os.stat(voice_path)
            key = (stat.st_mtime_ns, stat.st_size, exaggeration)
            cached = _cond_cache.get(voice_path)
            if cached is not None and cached[0] == key:
                t3_cond, s3gen_cond = cached[1]
            else:
                try:
                    prepared = model.prepare_conditionals(voice_path, exaggeration=exaggeration)
                    t3_cond, s3gen_cond = prepared[0], prepared[1]
                    _cond_cache[voice_path] = (key, (t3_cond, s3gen_cond))
                except Exception:
                    return model.generate(text, audio_prompt_path=voice_path, **kwargs)
            try:
                return model.generate(text, t3_cond=t3_cond, s3gen_cond=s3gen_cond, **kwargs)
            except TypeError:
                return model.generate(text, audio_prompt_path=voice_path, **kwargs)
        return model.generate(text, **kwargs)


def clamp_float(value, default, low, high):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    return max(low, min(high, number))


def wav_bytes(pcm):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(SAMPLE_RATE)
        out.writeframes(pcm)
    return buf.getvalue()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def send_json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        if self.close_connection:
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def send_speech_error(self, status, message):
        self.send_json(status, {"error": {"message": message}})

    def read_body(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except (TypeError, ValueError):
            raise ValueError("bad Content-Length")
        if length < 0:
            raise ValueError("bad Content-Length")
        if length > MAX_BODY_BYTES:
            raise BodyTooLarge("body too large")
        return self.rfile.read(length) if length else b""

    def do_GET(self):
        path = urlparse(self.path).path
        try:
            if path == "/health":
                self.send_json(200, {"ok": True, "modelLoaded": _model is not None})
            elif path == "/v1/models":
                self.send_json(200, {"object": "list", "data": [{"id": MODEL_NAME, "object": "model", "owned_by": "pi-durable-web"}]})
            elif path == "/voices":
                self.send_json(200, {"voices": list_voices()})
            else:
                self.send_speech_error(404, "not found")
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True
        except Exception as exc:
            self.send_speech_error(500, "server error: %s" % exc)

    def do_DELETE(self):
        path = urlparse(self.path).path
        if path.startswith("/voices/"):
            name = unquote(path[len("/voices/"):])
            if not valid_voice_name(name):
                self.send_json(400, {"ok": False, "error": "invalid voice name"})
                return
            with _generate_lock:
                removed = remove_voice_files(name)
                if removed:
                    for key in list(_cond_cache):
                        if os.path.splitext(os.path.basename(key))[0] == name:
                            _cond_cache.pop(key, None)
            if removed:
                self.send_json(200, {"ok": True})
            else:
                self.send_json(404, {"ok": False, "error": "unknown voice"})
            return
        self.send_speech_error(404, "not found")

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            body = self.read_body()
        except BodyTooLarge:
            # The unread body would desync a keep-alive connection: close it instead of
            # leaving the leftover bytes to be parsed as the next request.
            self.close_connection = True
            self.send_speech_error(413, "request body too large")
            return
        except ValueError:
            self.close_connection = True
            self.send_speech_error(400, "bad Content-Length")
            return
        if path == "/voices":
            self.handle_enrol(body)
        elif path == "/v1/audio/speech":
            self.handle_speech(body)
        else:
            self.send_speech_error(404, "not found")

    def handle_enrol(self, body):
        fields = parse_multipart(body, self.headers.get("Content-Type", ""))
        name_field = fields.get("name")
        name = (name_field[1].decode("utf-8", "ignore").strip() if name_field else "") or "default"
        file_field = fields.get("file")
        if not valid_voice_name(name):
            self.send_json(400, {"ok": False, "error": "invalid voice name"})
            return
        if not file_field or not file_field[1]:
            self.send_json(400, {"ok": False, "error": "missing voice file"})
            return
        file_name, data = file_field
        try:
            save_voice(name, file_name or "voice-sample.wav", data)
        except Exception as exc:
            self.send_json(400, {"ok": False, "error": "could not read that audio file: %s" % exc})
            return
        stored = voice_file_for(name)
        self.send_json(200, {"ok": True, "name": name, "fileName": os.path.basename(stored) if stored else None})

    def handle_speech(self, body):
        try:
            payload = json.loads(body.decode("utf-8") or "{}")
        except Exception:
            self.send_speech_error(400, "invalid JSON body")
            return
        if not isinstance(payload, dict):
            self.send_speech_error(400, "JSON body must be an object")
            return
        if not isinstance(payload.get("input"), str):
            self.send_speech_error(400, "input is required")
            return
        text = payload["input"].strip()
        if not text:
            self.send_speech_error(400, "input is required")
            return
        voice = payload.get("voice")
        voice_path = None
        if voice:
            voice = str(voice)
            voice_path = voice_file_for(voice)
            if voice_path is None:
                self.send_speech_error(404, "unknown voice: %s" % voice)
                return
        exaggeration = clamp_float(payload.get("exaggeration"), 0.5, 0.25, 2.0)
        cfg_weight = clamp_float(payload.get("cfg_weight"), 0.5, 0.0, 1.0)
        temperature = clamp_float(payload.get("temperature"), 0.8, 0.05, 2.0)
        try:
            pcm_parts = []
            for chunk in chunk_text(text):
                wav = synthesize(chunk, voice_path, exaggeration, cfg_weight, temperature)
                pcm_parts.append(tensor_to_pcm16(wav))
        except Exception as exc:
            self.send_speech_error(500, "speech generation failed: %s" % exc)
            return
        audio = wav_bytes(b"".join(pcm_parts))
        self.send_response(200)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Content-Length", str(len(audio)))
        self.end_headers()
        self.wfile.write(audio)


if __name__ == "__main__":
    os.makedirs(VOICES_DIR, exist_ok=True)
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print("chatterbox sidecar listening on %s:%d (voices: %s, device: %s)" % (HOST, PORT, VOICES_DIR, DEVICE), flush=True)
    server.serve_forever()
