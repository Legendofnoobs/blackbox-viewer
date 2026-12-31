# Blackbox Viewer

A **VS Code extension powered by a native Rust core engine** that turns any repository into a zoomable, noise-filtered infinite canvas. Everything runs **100% locally** — no source code leaves your machine.

## Features

- **Code Canvas (PixiJS v8 WebGL):** Parallel Tree-sitter AST parsing (TypeScript/TSX, JavaScript/JSX, Python, Rust), cross-boundary HTTP route matching, Tarjan SCC cycle detection, backwards layering analysis, git status/churn overlays, request flow tracing, blast radius, and lazy-loaded CodeMirror 6 Quick Peek editor.
- **Database ERD View (`bb-db`):** Multi-dialect SQL & ORM schema parser (SQL, Prisma, Drizzle, Mongoose, TypeORM, SQLAlchemy, Django, Diesel, GORM, Sequelize, ActiveRecord), migration timeline, linting, PII detection, code usages, blast radius, git schema diff, and live read-only Postgres/SQLite introspection.
- **API Catalog & Workbench (`bb-api`):** Endpoint catalog, cross-file mount & proxy resolution, GraphQL/tRPC/Server Actions/WS/SSE support, auth/status/contract inference, HTTP runner with snapshot diffing, and OpenAPI/HTTP/Mermaid/cURL exports.
- **Opt-In Localhost Servers (Trusted Workspaces Only):**
  - **Runtime / OTLP Listener** (`blackbox.runtimePort`, default `4319`): accepts `POST /event` and OTLP/HTTP JSON `POST /v1/traces`.
  - **MCP Server** (`blackbox.mcpPort`, default `4320`): exposes graph, trace, blast radius, notes, focus, and diagnostics to AI agents on `http://127.0.0.1:4320/mcp` with a per-session Bearer token.

## Quick Start

1. Open any repository in VS Code.
2. Run **Blackbox: Open Canvas** from the Command Palette (`Cmd/Ctrl+Shift+P`).

## Key Shortcuts

| Action | Shortcut |
| --- | --- |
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

## Configuration (`.blackboxrc.json`)

Optional JSON config at your workspace root (schema-validated automatically in VS Code):

```json
{
  "excludeDirs": ["storybook-static"],
  "excludeFiles": ["generated.json"],
  "hidePatterns": ["migrations/"],
  "apiClientNames": ["httpClient"]
}
```

## Privacy & Security

- All scanning, parsing, and analysis run locally in the bundled `blackbox-engine` binary.
- In untrusted workspaces, localhost Runtime/MCP listeners and git history subprocesses are disabled.

## License

MIT — see [LICENSE](LICENSE).
