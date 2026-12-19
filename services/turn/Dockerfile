# Smart Turn end-of-turn service (V0-4): Python 3.12-slim, model fetched at build from a pinned
# revision and sha256-verified. No model blob is committed.
#   HF repo: https://huggingface.co/pipecat-ai/smart-turn-v3 (BSD-2-Clause)
#   revision: f766f81d3cfdf7737ac64aad813d91bbfd56bf93
#   file: smart-turn-v3.2-cpu.onnx (8679182 bytes, int8 CPU)
#   sha256: 2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f
# Upstream inference reference: pipecat-ai/smart-turn @ 4e12f2bbef04e47c348836f57100885f6973a5ae
# (inference.py) — see README.md.
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    TURN_MODEL_PATH=/app/model.onnx \
    TURN_HOST=0.0.0.0 \
    TURN_PORT=8000

WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt
COPY app.py .

RUN python3 -c "import urllib.request; urllib.request.urlretrieve('https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93/smart-turn-v3.2-cpu.onnx', '/app/model.onnx')" \
    && echo "2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f  /app/model.onnx" | sha256sum -c -

RUN useradd --create-home --uid 10001 turn \
    && chown -R turn /app
USER turn

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
    CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=3)"
CMD ["python3", "app.py"]
