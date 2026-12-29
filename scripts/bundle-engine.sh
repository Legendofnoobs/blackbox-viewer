#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

TARGET_DIR="${CARGO_TARGET_DIR:-target}"

echo "Building release Rust engine..."
cargo build --release --workspace

mkdir -p extension/bin
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*)
    cp "$TARGET_DIR/release/blackbox-engine.exe" extension/bin/blackbox-engine.exe
    ;;
  *)
    cp "$TARGET_DIR/release/blackbox-engine" extension/bin/blackbox-engine
    chmod +x extension/bin/blackbox-engine
    ;;
esac

echo "Bundled binary into extension/bin/"
ls -lh extension/bin/
