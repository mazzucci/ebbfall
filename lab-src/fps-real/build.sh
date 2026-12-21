#!/bin/bash
set -eu
cd "$(dirname "$0")/../.."
out="$PWD/target/fps-real"
export BLENDER_USER_CONFIG="$out/config" BLENDER_USER_SCRIPTS="$out/scripts" TMPDIR="$out/tmp"
export FPS_BATCH=1 XDG_CONFIG_HOME="$out/config" BLENDER_USER_EXTENSIONS="$out/extensions" PYTHONDONTWRITEBYTECODE=1
mkdir -p "$BLENDER_USER_CONFIG" "$BLENDER_USER_SCRIPTS" "$TMPDIR" public/lab/fps-real/models
exec ~/tools/blender/blender -b -noaudio --factory-startup --python-exit-code 1 -P lab-src/fps-real/blender/build.py -- "$@"
