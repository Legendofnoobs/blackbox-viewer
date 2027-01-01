# Changelog

All notable changes to **Blackbox Viewer** will be documented in this file.

## [0.1.2] - 2027-01-01

### Fixed
- Mongoose/MongoDB schema detection now supports TypeScript type annotations on schema declarations (e.g. `const ConsultationSchema: Schema = new Schema(...)`).

## [0.1.1] - 2026-12-31

### Added
- Activity Bar **Blackbox Viewer** launcher button (`blackbox.launcher`) with quick-launch actions.
- Unified scroll-wheel zoom across Code, API, and DB views.

### Fixed
- Root-level MongoDB/Mongoose model discovery and shorthand schema parsing.
- Migration files excluded from the unreferenced files count.
- Broadened frontend caller detection and `/api` prefix matching in API view.
- Smoother API view panning and zooming with GPU compositing and cached minimap geometry.

## [0.1.0] - 2026-12-31

### Added
- Native Rust sidecar engine (`blackbox-engine`) with parallel Tree-sitter parsing, cross-boundary route matching, cycle/layering detection, and incremental updates.
- PixiJS v8 WebGL Code Canvas with Auto, Flow, Groups, and Treemap layouts plus lazy-loaded CodeMirror 6 Quick Peek editor.
- Database ERD view (`bb-db`) supporting SQL and 10 ORMs, migration timeline, linting, PII detection, code usages, blast radius, git schema diff, and live read-only Postgres/SQLite introspection.
- API Catalog & Workbench (`bb-api`) with cross-file mount resolution, multi-protocol support, contract/auth inference, HTTP runner with snapshot diffing, and OpenAPI/HTTP/Mermaid/cURL exports.
- Opt-in localhost Runtime/OTLP listener and MCP server (trusted workspaces only).
