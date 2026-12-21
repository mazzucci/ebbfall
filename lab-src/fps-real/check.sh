#!/bin/bash
set -eu
cd "$(dirname "$0")/../.."
export NODE_PATH=/home/mazzucci/projects/ebbfall/node_modules
export TMPDIR="$PWD/target/fps-real/tmp"
exec node lab-src/fps-real/capture.cjs "$@"
