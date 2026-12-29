#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

echo "Building release Rust engine..."
cargo build --release --workspace

mkdir -p extension/bin
if [[ -f target/release/blackbox-engine.exe ]]; then
  cp target/release/blackbox-engine.exe extension/bin/blackbox-engine.exe
else
  cp target/release/blackbox-engine extension/bin/blackbox-engine
  chmod +x extension/bin/blackbox-engine
fi

echo "Bundled binary into extension/bin/"
ls -lh extension/bin/
