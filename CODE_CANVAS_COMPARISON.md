# Code Canvas vs. Blackbox Viewer Comparison

A feature-by-feature comparison between **Code Canvas** (based on its user guide) and **Blackbox Viewer** (grounded in this repository's `engine/`, `extension/`, and `webview/` implementation).

## High-Level Summary

- **Code Canvas** focuses on deep interactive code exploration, spatial polish (3D mode, Figma-style tools, rich LSP call-chain stepping, UML-style Classes lens), broad language coverage (20+ languages/frameworks), and standalone distribution.
- **Blackbox Viewer** focuses on **MIT open-source, 100% free full-stack architecture analysis** inside VS Code — covering Code, Database ERD (`bb-db`), API Spine (`bb-api`), Runtime/OTLP live tracing, and CI architectural checks.

---

## Feature Comparison

| Category | Feature | Code Canvas | Blackbox Viewer | Notes |
|---|---|---|---|---|
| **Platform & Setup** | VS Code extension | ✅ | ✅ | Both run inside VS Code |
| | Native desktop app | ✅ Mac | ❌ | Windows/Linux planned for Code Canvas |
| | Browser app + local engine CLI | ✅ `v3.codecanvas.app` + `npx code-canvas-engine` | ❌ | Local WebSocket bridge in Code Canvas |
| | Headless CI CLI check | ❌ | ✅ `blackbox-engine check` | `--fail-on-cycles`, `--fail-on-backwards`, `--json` |
| | 100% local code reading | ✅ | ✅ | Neither uploads source code |
| | Business model / license | Public GitHub free; local folders, private repos, commits & PRs require Pro (2-week trial) | MIT open source (everything free locally) | |
| **Opening Code & Repos** | Open current VS Code workspace | ✅ | ✅ | Both support multi-root |
| | Add arbitrary local folders / whole disk | ✅ (`Scan root`, drag-and-drop) | ❌ | Code Canvas acts like a disk explorer |
| | Open multiple folders/repos side-by-side | ✅ | ❌ | Blackbox switches one workspace root at a time |
| | Open public/private GitHub repos directly | ✅ (`owner/repo@branch` / URL) | ❌ | No local clone required in Code Canvas |
| | Auto-detect git repos inside folder tree | ✅ (`Repos` tab + highlight) | ❌ | |
| | Isolate / remove folder from canvas | ✅ | ❌ | |
| **Language Support (AST)** | TypeScript / JavaScript / TSX / JSX | ✅ Tree-sitter | ✅ Tree-sitter | |
| | Python | ✅ Tree-sitter | ✅ Tree-sitter | |
| | Rust | ✅ Tree-sitter | ✅ Tree-sitter | |
| | Go / Java / C# | ✅ Full syntax deps | ⚠️ Basic extractor | Blackbox falls back to LSP for symbols |
| | SQL / Prisma | ❌ | ✅ Structural + `bb-db` | Blackbox parses full DB schemas & ORMs |
| | HTML | ✅ | ✅ Basic script extraction | |
| | Kotlin, Swift, C, C++, Objective-C, PHP, Ruby, Shell, Zig, WGSL/WESL | ✅ | ❌ | |
| | Vue, Svelte, Astro, MDX, CSS, Markdown, JSON config (`tsconfig`/Schema) | ✅ | ❌ | |
| | Whole-module / package-level edges | ✅ (Go packages, Swift targets, Astro collections) | ❌ | Connect to folder header |
| | Embed/include asset & config edges | ✅ `include_str!`, `@embedFile`, `//go:embed`, `compile_commands.json`, Composer, Rails/Zeitwerk | ⚠️ Imports & HTTP routes | |
| **Canvas & Navigation** | 2D pan/zoom + Fit all | ✅ | ✅ | |
| | Minimap & spatial breadcrumb | ❌ | ✅ | |
| | 3D camera mode (extruded folders, orbit) | ✅ (`Alt+drag`, arrows) | ❌ | Perspective & isometric toggles, top-down `T` |
| | Select (`V`) vs. Move (`M`) tool switch | ✅ (`Space` to hold) | ❌ | Figma-style tool model |
| | Multi-select (`Cmd+click`, `Shift+click`, box drag) | ✅ | ❌ | |
| | Zoom to pointer (`F`) | ✅ | ⚠️ Wheel zoom toward cursor | No dedicated full-zoom-at-pointer key |
| | Undo / Redo (`Cmd+Z` / `Cmd+Shift+Z`) | ✅ | ❌ | Tracks canvas edits, notes, renames |
| | Active filter glow & stacked dismissible notice (`+2`) | ✅ | ⚠️ Empty-filter banner + dot | Hovering notice fans out all active filters |
| | Performance HUD & LOD tiers | ❌ | ✅ | `MACRO` / `MESO` / `MICRO` |
| **Tree Map View** | File-size area-weighted map | ✅ | ✅ (`Map` layout) | |
| | Non-code file types shown | ✅ | ⚠️ Hidden by default | Toggle `Configs & Tests` in Blackbox |
| | Shape, packed/nested, sort & detail sliders | ✅ | ❌ | |
| | Per-folder custom sort override (right-click) | ✅ | ❌ | |
| | Dot / hidden folders toggles | ✅ | ❌ | |
| | Cloud-only ghost files (iCloud/OneDrive) | ✅ | ❌ | Rendered without downloading |
| | Finder colour tags & colour legend | ✅ | ❌ | |
| | Custom skip-as-code rules UI + right-click `Skip as code` | ✅ | ⚠️ `.blackboxrc.json` | File-based config in Blackbox |
| | Cursor tooltip (name, size, path) | ✅ | ❌ | |
| **Folders & Hierarchy** | Compound folder groups + collapse/expand | ✅ | ✅ (`Groups` layout) | |
| | Recursive level-by-level collapse/expand (`R`/`E`/`Shift+R`/`Shift+E`) | ✅ | ❌ | Scoped to hovered folder in Code Canvas |
| | Click folder name directly to toggle open/close | ✅ | ⚠️ Click `−` / `+` or double-click | |
| | Double-click empty space inside open folder to zoom to it | ✅ | ❌ | Without selecting |
| | Edge merging on collapsed folder with thickness scaling | ✅ | ❌ | |
| | Animated folder open/close | ✅ | ❌ | |
| | Arrange by namespaces (C#, Java, Kotlin, PHP, C++) | ✅ Purple namespace groups | ❌ | |
| | Squash empty single-child folders (`src/main/java/`) | ✅ (separate tree & canvas settings) | ❌ | |
| | `Alt+click` in file tree to isolate folder or expand/collapse subtree | ✅ | ❌ | |
| | Fold individual file cards / long files | ✅ (`Collapse long files`) | ✅ (`F` + line limit setting) | |
| | File operations on canvas (rename, copy, cut, paste, trash, terminal, Finder) | ✅ | ❌ | Blackbox opens file / split / copies path |
| | `Copy relative path` (vs. full path) | ✅ | ⚠️ Copy path | |
| **Edges & Layout** | Left-to-right dependency layout | ✅ | ✅ (`Flow` layout) | |
| | Connected islands layout | ❌ | ✅ (`Auto` layout) | |
| | Cycle / backwards edge detection | ✅ | ✅ (Tarjan SCC) | |
| | Backwards edges split (within folder vs. between folders) | ✅ | ❌ | Independent toggles |
| | Edge display modes (`Always` / `Focus` / `Off`) | ⚠️ Filter & opacity | ✅ | |
| | Per-edge-kind include (layout) vs. eye (visual hide) | ✅ Drag-to-toggle + hover | ❌ | |
| | Toggle type-only, re-exports, and barrel pairs | ✅ | ❌ | |
| | Arrowheads, thickness, fading & crowding thinning | ✅ | ❌ | |
| | Off-screen edge rendering & dependency/symbol edge labels | ✅ | ❌ | |
| | Layout alignment, spacing sliders & **Break ranks** | ✅ | ❌ | |
| | Side-by-side multi-root arrangement | ✅ (packed / row / column) | ❌ | |
| **LSP & Symbol Exploration** | Live definition & reference lookup | ✅ | ✅ (`extension/src/lspBridge.ts`) | Blackbox reuses VS Code's built-in LSP |
| | Multi-colour LSP edges on canvas (calls, types, impls) | ✅ | ❌ | |
| | Multi-symbol selection (`Shift+click`) | ✅ | ❌ | |
| | Selected Symbols panel with per-place checkboxes & "Only" | ✅ | ❌ | |
| | Interactive call-chain stepping ("Ask" caller/callee) | ✅ | ❌ | |
| | "Show only connected files" + "Fold unlit lines" | ✅ | ⚠️ Trace / Blast / Focus neighbors | No unlit-line folding |
| | Dotted ghost outlines inside closed folders | ✅ | ❌ | |
| | Language servers status & install panel | ✅ | ❌ | Uses VS Code's servers automatically |
| | Zero-build Java LSP indexing (persists index, skips Gradle/Maven) | ✅ | ⚠️ Relies on VS Code Java extension | |
| | Fallback call-graph inference when LSP lacks call hierarchy | ✅ (e.g. Zig) | ❌ | |
| | Built-in browser TS/JS/Python servers | ✅ | ❌ | |
| **Symbol Outlines & Lenses** | Coloured syntax outline boxes over code | ✅ | ✅ Settings toggle | |
| | Configurable outline nesting depth & node kinds | ✅ (`Symbol highlights` panel) | ❌ | Single on/off switch in Blackbox |
| | **Classes lens** (UML-style types/members/visibility) | ✅ | ❌ | `+ # ~ -`, sticky zoomed-out labels, `«interface»` |
| | Hide private members / collapse other lines / hide empty files | ✅ | ❌ | |
| | Bidirectional hover highlight (panel ↔ canvas) | ✅ | ❌ | |
| **Diffs & Git History** | Changed/modified file filter | ✅ | ✅ | |
| | Git commit history browser | ✅ | ✅ Modal | |
| | In-card unified & split diff modes (`D` / `Shift+D`) | ✅ | ❌ | Blackbox opens diffs in a modal |
| | Gutter-only vs. full-width changed-line highlight bar | ✅ (`Highlight changed lines`) | ❌ | |
| | Collapse unchanged lines with context slider (`C`) | ✅ | ❌ | |
| | "Only files with changes" layout mode | ✅ | ⚠️ Filter chip | |
| | Added / removed dependency edges in green / red | ✅ | ❌ | |
| | GitHub PR browser & multi-commit snapshot time-travel | ✅ | ⚠️ PR base diff selector | |
| | Off-screen file change edge notifications | ✅ | ❌ | |
| **Search** | Go to file / symbol | ✅ (`Cmd+P`) | ✅ (`/` or `Cmd/Ctrl+F`) | |
| | Glob (`*.png`), regex (`.*`), OR (`a|b`) patterns | ✅ | ❌ | |
| | "Show only results" layout filter | ✅ | ❌ | |
| | Find inside selected file card (`Cmd+F`) | ✅ | ❌ | |
| | Full-text grep across all code (`Cmd+Shift+F`) | ✅ | ❌ | |
| **Agent Notes & MCP** | Built-in local MCP server | ✅ | ✅ (`extension/src/mcpServer.ts`) | Bearer token + Host/Origin checks in Blackbox |
| | Rich markdown notes with linked file/symbol beacons | ✅ | ❌ | Dotted hover connectors + inline comment dots |
| | Update existing note in place (`agentNotes:updateNote`) | ✅ | ⚠️ Overwrites per-file note | |
| | Switch notes between **On hover** vs. **As comments** dots | ✅ | ❌ | |
| | Plain-text notes attached to file cards | ⚠️ Superseded by markdown notes | ✅ | |
| | Agent can run any command palette action | ✅ | ❌ | |
| | Agent can chain LSP calls & fold canvas | ✅ | ❌ | |
| | Structured DB / API / Health / Trace MCP tools | ❌ | ✅ (12 tools) | |
| **Architecture Views (Blackbox Strengths)** | Database ERD visualizer (`bb-db`) | ❌ | ✅ | Multi-ORM, migrations, linting, PII, live PG/SQLite |
| | API Spine visualizer (`bb-api`) | ❌ | ✅ | REST/GraphQL/tRPC/WS/SSE, contracts, runner, snapshots |
| | Request Flow Trace & Blast Radius | ⚠️ Via LSP chaining | ✅ (`T` / `B` / `E`) | Cross-boundary UI → API → Service → DB |
| | Function control flow overlay | ❌ | ✅ | |
| | Runtime / OTLP live trace listener & replay scrubber | ❌ | ✅ | `POST /event` & `POST /v1/traces` |
| | Churn / Hotspots / Agent heatmaps & Health score | ❌ | ✅ | |
| | Dead-code & unused-file quick filters | ❌ | ✅ | |
| | Exports (OpenAPI, Mermaid, cURL, Structurizr, SVG, PNG) | ❌ | ✅ | |
| | Quick Peek inline editor (CodeMirror 6) | ❌ | ✅ (`Space`) | |
| | Guided tour | ❌ | ✅ | |
| **Side Panels, Rescan & Polish** | Collapsible left/right icon sidebars (`Cmd+.`) | ✅ | ❌ | Popovers + floating Inspector in Blackbox |
| | Per-panel settings reset | ✅ | ❌ | |
| | Prioritized rescan (code first, rest second) + folder progress bar & glow | ✅ | ❌ | Single spinner overlay in Blackbox |
| | Post-rescan "new files" flash highlight | ✅ | ❌ | |
| | Configure which file types render as code vs. picture vs. block | ✅ (`settings:fileTypes`) | ❌ | |
| | Toggle to hide bottom-left canvas controls | ✅ (`settings:canvasControls`) | ❌ | |
| | Command palette | ✅ (`Cmd+K`) | ✅ (`Cmd/Ctrl+Shift+K`) | |
| | Help / Legend / Shortcuts dialog | ✅ | ✅ | |
| | Hover button to locate control in UI | ✅ | ⚠️ Jump-to-control in Guide tab | Code Canvas does it on every palette/shortcut row |
| | Slide-up persistent interactive Guide | ✅ (`Cmd+Shift+/`) | ❌ | Modal dialog in Blackbox |
| | In-app Feedback form w/ screenshots & redacted logs | ✅ | ⚠️ `Copy Diagnostic Info` command | |
| | Code colour schemes, equal file sizes, zoom sensitivity, rescan-on-start | ✅ | ⚠️ Theme, max zoom, nav mode, line limit | |
| | Built-in Discord / Contact / Website links in help menu | ✅ | ❌ | |
