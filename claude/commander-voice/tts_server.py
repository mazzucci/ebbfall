"""A persistent local text-to-speech server for the voice runner: one piper voice loaded once, then JSON lines in
({"id": ..., "text": ...}) and JSON lines out ({"id": ..., "rate": 22050, "pcm": base64 PCM16 mono}). Run by tts.mjs
with the venv under target/tts/ (README.md), as: python -I tts_server.py <voice.onnx>."""
import base64
import json
import sys

try:
    from piper_tts import PiperVoice
except ImportError:  # (older piper-tts)
    from piper import PiperVoice


def main():
    voice = PiperVoice.load(sys.argv[1])
    rate = voice.config.sample_rate
    print(json.dumps({"ready": True, "rate": rate}), flush=True)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req = json.loads(line)
        pcm = b"".join(chunk.audio_int16_bytes for chunk in voice.synthesize(req["text"]))
        out = {"id": req.get("id"), "rate": rate, "pcm": base64.b64encode(pcm).decode("ascii")}
        print(json.dumps(out), flush=True)


if __name__ == "__main__":
    main()
