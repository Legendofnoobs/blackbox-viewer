# Blackbox Viewer

A **VS Code extension powered by a native Rust core engine** that turns any repository into a zoomable, noise-filtered infinite canvas. Everything runs **100% locally** — no source code leaves your machine.

## Architecture

- `engine/` — Native Rust sidecar (`blackbox-engine`)
  - `bb-protocol`: JSON-RPC 2.0 protocol types + `ts-rs` TypeScript schema exports
  - `bb-scanner`: Gitignore-aware repository scanner (works with or without `.git`) & noise/role classifier
  - `bb-parser`: Parallel Tree-sitter AST parser for TypeScript/TSX, JavaScript/JSX, Python, and Rust
  - `bb-routes`: Cross-boundary HTTP route extractor (Express/Fastify, NestJS, Next.js App Router, FastAPI, Flask, Django, Axum, Actix) & client call matcher (`fetch`, `axios`, `requests`/`httpx`, `reqwest`)
  - `bb-graph`: Import graph resolver (`tsconfig.json`/JSONC, `Cargo.toml` crate names, workspace packages), Tarjan SCC cycle detection, backwards layering analysis, git status/churn, request tracing, blast radius, and incremental single-file updates
  - `bb-db`: Multi-dialect SQL & ORM schema parser (SQL, Prisma, Drizzle, Mongoose, TypeORM, SQLAlchemy, Django, Diesel, GORM, Sequelize, ActiveRecord), migration timeline, linting, PII detection, code usages, blast radius, git schema diff, and exports
  - `bb-api`: API catalog scanner, cross-file mount & proxy resolution, GraphQL/tRPC/Server Actions/WS/SSE protocol support, auth/status/contract inference, outbound deps, blast radius, and OpenAPI/HTTP/Mermaid/cURL exports
  - `bb-server`: Bounded stdio JSON-RPC 2.0 daemon + headless `check` CLI
- `extension/` — Thin VS Code Extension Host bridge (TypeScript)
  - Document sync, diagnostics bridge, LSP references bridge, git diff viewer, workspace metadata store (`.blackbox/workspace.json`), live DB introspection (Postgres/SQLite), API runner & response snapshot diffing, opt-in localhost Runtime/OTLP listener, and opt-in localhost MCP server
- `webview/` — Custom PixiJS v8 WebGL infinite canvas UI with Code, ERD, and API views plus lazy-loaded CodeMirror 6 Quick Peek editor

## Quick Start

```bash
# Build & test the Rust engine
cargo test --workspace
cargo build --workspace

# Install Node dependencies & build webview + extension
pnpm install
pnpm typecheck
pnpm build:webview
pnpm build:extension
```

Open this folder in VS Code and press `F5` to launch the Extension Development Host, then run **Blackbox: Open Canvas**.

## Repository Configuration (`.blackboxrc.json`)

Optional JSON config at your workspace root (schema-validated automatically in VS Code):

```json
{
  "excludeDirs": ["storybook-static"],
  "excludeFiles": ["generated.json"],
  "hidePatterns": ["migrations/"],
  "apiClientNames": ["httpClient"]
}
```

## Headless CLI Check

Run architectural checks directly from the command line or CI:

```bash
blackbox-engine check --root . --fail-on-cycles --fail-on-backwards --json
```

## Opt-In Localhost Servers (Trusted Workspaces Only)

- **Runtime / OTLP Listener** (`blackbox.runtimePort`, default `4319`): accepts `POST /event` and OTLP/HTTP JSON `POST /v1/traces` with rate limiting and event batching.
- **MCP Server** (`blackbox.mcpPort`, default `4320`): exposes graph, trace, blast radius, notes, focus, and diagnostics to AI agents on `http://127.0.0.1:4320/mcp` protected by a per-session Bearer token and Host/Origin checks.

## Key Shortcuts

| Action | Shortcut |
|---|---|
| Command palette | `Cmd/Ctrl+Shift+K` |
| Search files & symbols | `Cmd/Ctrl+F` or `/` |
| Fit all files in view | `0` |
| Zoom in / out | `+` / `-` |
| Pan canvas | `Arrow keys` (`Shift` for faster) or drag |
| Quick Peek editor | `Space` (with a file selected) |
| Trace flow / Blast radius / Exports | `T` / `B` / `E` |
| Fold card / Focus neighbors | `F` / `N` |
| Return to canvas from editor | `Cmd/Ctrl+Alt+B` |
| Close overlay / clear trace | `Esc` |

## Commands

- **Blackbox: Open Canvas**
- **Blackbox: Back to Canvas**
- **Blackbox: Trace Request Flow**
- **Blackbox: Show Engine Logs**
- **Blackbox: Restart Engine**
- **Blackbox: Copy Diagnostic Info**

## Development Commands

```bash
pnpm build          # Debug build: Rust engine + webview + extension
pnpm build:release  # Release build + bundle engine into extension/bin/
pnpm test:engine    # cargo test --workspace
pnpm typecheck      # TypeScript check for webview + extension
pnpm bench:scale    # 5,000-file release benchmark
```
