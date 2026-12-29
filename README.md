# Blackbox Viewer

A **VS Code extension powered by a native Rust core engine** that turns any repository into a zoomable, noise-filtered infinite canvas.

## Monorepo Layout

- `engine/` — Native Rust sidecar (`blackbox-engine`)
  - `bb-protocol`: JSON-RPC 2.0 protocol types + `ts-rs` TypeScript schema exports
  - `bb-scanner`: Gitignore-aware repository scanner & noise/role classifier
  - `bb-server`: Stdio JSON-RPC 2.0 server daemon
- `extension/` — Thin VS Code Extension Host bridge (TypeScript)
- `webview/` — Custom PixiJS v8 WebGL infinite canvas UI (TypeScript)

## Phase 1 Quick Start

```bash
# Build & test the Rust engine
cargo test --workspace
cargo build --workspace

# Install Node dependencies & build extension + webview
pnpm install
pnpm build:webview
pnpm build:extension
```

Then open this folder in VS Code and press `F5` (or run the Extension Development Host) and execute **Blackbox: Open Canvas**.
