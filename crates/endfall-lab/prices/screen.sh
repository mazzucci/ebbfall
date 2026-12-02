#!/bin/sh
# From the workspace root. Keep both treatments paired to the same control.
set -eu
sheets=crates/endfall-lab/prices
out=target/lab/price-screen-$(git rev-parse --short HEAD)
for name in current android-450 portal-250; do
    npm run lab -- report --levels Medium,Hard --seeds 12 --seed-start 1 \
        --prices "$sheets/$name.json" --out "$out/$name.json"
done
for name in android-450 portal-250; do
    npm run lab -- compare "$out/current.json" "$out/$name.json"
done
