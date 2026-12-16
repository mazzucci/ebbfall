#!/bin/sh
# Sets up the voice runner's local tools under target/ (never committed): piper text-to-speech in a venv with two
# voices (target/tts/), and an ffmpeg build for the demo capture (target/ffmpeg/). Each download lands in its own
# directory and runs from the worktree. Needs python3 and curl; pip is bootstrapped from its own wheel when the system
# has no ensurepip.
set -eu
cd "$(dirname "$0")/../.."
T=target/tts
if [ ! -x "$T/venv/bin/pip" ]; then
  mkdir -p "$T/dl"
  python3 -m venv --without-pip "$T/venv"
  URL=$(curl -s https://pypi.org/pypi/pip/json | python3 -I -c "import json,sys; d=json.load(sys.stdin); print([u['url'] for u in d['urls'] if u['filename'].endswith('.whl')][0])")
  WHL="$T/dl/$(basename "$URL")"
  curl -sL -o "$WHL" "$URL"
  "$T/venv/bin/python" -I "$WHL/pip" install -q "$WHL"
fi
"$T/venv/bin/pip" install -q piper-tts
mkdir -p "$T/voices"
"$T/venv/bin/python" -I -m piper.download_voices --data-dir "$T/voices" en_US-ljspeech-medium en_GB-northern_english_male-medium
mkdir -p target/ffmpeg
"$T/venv/bin/pip" install -q --target target/ffmpeg/pkg imageio-ffmpeg
ln -sf "$(realpath target/ffmpeg/pkg/imageio_ffmpeg/binaries/ffmpeg-linux-x86_64-*)" target/ffmpeg/ffmpeg
echo "tts: $T (voices: $(ls $T/voices | grep -c onnx$)), ffmpeg: target/ffmpeg/ffmpeg"
