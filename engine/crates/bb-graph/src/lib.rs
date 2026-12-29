use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::time::Instant;

use bb_parser::{parse_source, ParsedFile};
use bb_protocol::{
    BlastRadiusResult, BlastRadiusSummary, EdgeKind, ExplodeResult, FileCategory, GraphEdge,
    GraphNode, GraphResult, GraphStats, HttpEndpoint, Language, ScannedFile, SymbolEdge,
    TraceResult, TraceStep,
};
use bb_routes::{extract_source_routes_with_clients, match_route_edges, ClientHttpCall};
use bb_scanner::{scan_repository, BlackboxConfig, ScanError, MAX_LINE_COUNT_BYTES};
use petgraph::algo::tarjan_scc;
use petgraph::graph::{DiGraph, NodeIndex};
use rayon::prelude::*;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum GraphError {
    #[error(transparent)]
    Scan(#[from] ScanError),
    #[error("Invalid file path: {0}")]
    InvalidPath(String),
    #[error("Failed to read file {0}: {1}")]
    Io(String, String),
}

struct AnalyzedFile {
    file: ScannedFile,
    parsed: ParsedFile,
    client_calls: Vec<ClientHttpCall>,
    backend_routes: Vec<HttpEndpoint>,
    preview_lines: Vec<String>,
}

struct TsConfigAlias {
    dir: String,
    base_url: Option<String>,
    paths: Vec<(String, Vec<String>)>,
}

struct RustCrateInfo {
    name: String,
    root_dir: String,
    lib_entry: Option<String>,
}

/// Scans, parses in parallel with Tree-sitter, and builds a resolved import graph.
pub fn build_repository_graph(root: &Path, include_hidden: bool) -> Result<GraphResult, GraphError> {
    let scan = scan_repository(root, include_hidden)?;
    let root_path = PathBuf::from(&scan.root_path);
    let config = BlackboxConfig::load_from_root(&root_path);
    let extra_clients = &config.api_client_names;

    let parse_start = Instant::now();
    let analyzed_files: Vec<AnalyzedFile> = scan
        .files
        .into_par_iter()
        .map(|file| {
            let full_path = root_path.join(&file.relative_path);
            let source = read_text_capped(&full_path, MAX_LINE_COUNT_BYTES);
            let (parsed, route_info, preview_lines) = if let Some(src) = source {
                let parsed = parse_source(&src, file.language, &file.relative_path).unwrap_or_default();
                let route_info =
                    extract_source_routes_with_clients(&src, &file, extra_clients);
                let preview_lines = build_preview_lines(&src, 10_000, 140);
                (parsed, route_info, preview_lines)
            } else {
                (ParsedFile::default(), Default::default(), Vec::new())
            };
            AnalyzedFile {
                file,
                parsed,
                client_calls: route_info.client_calls,
                backend_routes: route_info.backend_routes,
                preview_lines,
            }
        })
        .collect();
    let parse_duration_ms = parse_start.elapsed().as_millis() as u32;

    // Lookup set of all known repository relative paths
    let path_set: HashSet<String> = analyzed_files
        .iter()
        .map(|af| af.file.relative_path.clone())
        .collect();
    let mut sorted_paths: Vec<&str> = path_set.iter().map(|s| s.as_str()).collect();
    sorted_paths.sort_unstable();

    let ts_configs = load_ts_configs(&root_path);
    let js_packages = load_js_workspace_packages(&root_path, &path_set);
    let rust_crates = discover_rust_crates(&path_set);

    let mut graph: DiGraph<GraphNode, GraphEdge> = DiGraph::new();
    let mut node_indices: HashMap<String, NodeIndex> = HashMap::new();
    let mut total_symbols: u32 = 0;
    let mut all_client_calls: Vec<ClientHttpCall> = Vec::new();
    let mut all_backend_routes: Vec<HttpEndpoint> = Vec::new();

    for af in &analyzed_files {
        total_symbols += af.parsed.symbols.len() as u32;
        let is_non_prod = matches!(
            af.file.category,
            FileCategory::Test | FileCategory::Config | FileCategory::Docs | FileCategory::Generated
        );
        if !is_non_prod {
            all_client_calls.extend(af.client_calls.iter().cloned());
            all_backend_routes.extend(af.backend_routes.iter().cloned());
        }

        // Promote file role using extracted code content without clobbering entry points or non-prod files
        let mut enriched_file = af.file.clone();
        if !is_non_prod {
            if !af.backend_routes.is_empty() {
                enriched_file.category = FileCategory::RouteOrRouter;
            } else if !af.client_calls.is_empty()
                && !matches!(
                    enriched_file.category,
                    FileCategory::UiComponent
                        | FileCategory::PageOrEntry
                        | FileCategory::RouteOrRouter
                )
            {
                enriched_file.category = FileCategory::ApiClient;
            }
        }

        let summary = extract_file_summary(&af.preview_lines, enriched_file.language);
        let idx = graph.add_node(GraphNode {
            file: enriched_file,
            symbols: af.parsed.symbols.clone(),
            imports: af.parsed.imports.iter().map(|i| i.specifier.clone()).collect(),
            preview_lines: af.preview_lines.clone(),
            outgoing_count: 0,
            incoming_count: 0,
            in_cycle: false,
            backwards_count: 0,
            is_hub: false,
            is_unreferenced: false,
            churn_count: 0,
            git_status: None,
            summary,
        });
        node_indices.insert(af.file.relative_path.clone(), idx);
    }

    let mut seen_import_edges: HashSet<(String, String)> = HashSet::new();
    let mut seen_route_edges: HashSet<(String, String, String)> = HashSet::new();
    let mut edges: Vec<GraphEdge> = Vec::new();

    for af in &analyzed_files {
        let Some(&src_idx) = node_indices.get(&af.file.relative_path) else {
            continue;
        };

        for raw in &af.parsed.imports {
            if let Some(target_path) = resolve_import(
                &af.file,
                &raw.specifier,
                &path_set,
                &sorted_paths,
                &ts_configs,
                &js_packages,
                &rust_crates,
            ) {
                if target_path == af.file.relative_path {
                    continue;
                }
                if !seen_import_edges.insert((af.file.relative_path.clone(), target_path.clone())) {
                    continue;
                }
                if let Some(&dst_idx) = node_indices.get(&target_path) {
                    let edge = GraphEdge {
                        source: af.file.relative_path.clone(),
                        target: target_path,
                        kind: EdgeKind::Import,
                        label: raw.specifier.clone(),
                        line: raw.line,
                        target_line: None,
                        is_type_only: raw.is_type_only,
                        is_cycle_edge: false,
                        is_backwards_edge: false,
                    };
                    graph.add_edge(src_idx, dst_idx, edge.clone());
                    graph[src_idx].outgoing_count += 1;
                    graph[dst_idx].incoming_count += 1;
                    edges.push(edge);
                }
            }
        }
    }

    // Add cross-boundary HTTP/API route edges (deduplicated per route label)
    for route_edge in match_route_edges(&all_client_calls, &all_backend_routes) {
        if !seen_route_edges.insert((
            route_edge.source.clone(),
            route_edge.target.clone(),
            route_edge.label.clone(),
        )) {
            continue;
        }
        if let (Some(&src_idx), Some(&dst_idx)) = (
            node_indices.get(&route_edge.source),
            node_indices.get(&route_edge.target),
        ) {
            graph.add_edge(src_idx, dst_idx, route_edge.clone());
            graph[src_idx].outgoing_count += 1;
            graph[dst_idx].incoming_count += 1;
            edges.push(route_edge);
        }
    }

    // Architectural health: circular dependency detection via Tarjan SCC
    // Build a runtime-only subgraph so TypeScript `import type` edges don't trigger false runtime cycles.
    let mut runtime_graph: DiGraph<String, ()> = DiGraph::new();
    let mut rt_indices: HashMap<String, NodeIndex> = HashMap::new();
    for node in graph.node_weights() {
        let idx = runtime_graph.add_node(node.file.relative_path.clone());
        rt_indices.insert(node.file.relative_path.clone(), idx);
    }
    for edge in &edges {
        if edge.is_type_only {
            continue;
        }
        if let (Some(&s), Some(&t)) = (rt_indices.get(&edge.source), rt_indices.get(&edge.target)) {
            runtime_graph.add_edge(s, t, ());
        }
    }

    let mut scc_id_by_path: HashMap<String, usize> = HashMap::new();
    for (scc_idx, scc) in tarjan_scc(&runtime_graph).into_iter().enumerate() {
        if scc.len() > 1 {
            for rt_idx in scc {
                let p = runtime_graph[rt_idx].clone();
                scc_id_by_path.insert(p.clone(), scc_idx);
                if let Some(&g_idx) = node_indices.get(&p) {
                    graph[g_idx].in_cycle = true;
                }
            }
        }
    }

    for edge in &mut edges {
        if !edge.is_type_only {
            if let (Some(src_scc), Some(dst_scc)) = (
                scc_id_by_path.get(&edge.source),
                scc_id_by_path.get(&edge.target),
            ) {
                if src_scc == dst_scc {
                    edge.is_cycle_edge = true;
                }
            }
        }
        // Detect backwards layering edges (e.g. Service -> Controller, Data -> UI)
        if !edge.is_type_only {
            if let (Some(&src_idx), Some(&dst_idx)) = (
                node_indices.get(&edge.source),
                node_indices.get(&edge.target),
            ) {
                if let (Some(src_rank), Some(dst_rank)) = (
                    layer_rank(graph[src_idx].file.category),
                    layer_rank(graph[dst_idx].file.category),
                ) {
                    if src_rank > dst_rank {
                        edge.is_backwards_edge = true;
                        graph[src_idx].backwards_count += 1;
                    }
                }
            }
        }
    }

    // Git status & 30-day commit churn counts (handles monorepo subdirectories cleanly)
    let git_prefix = read_git_prefix(&root_path);
    let git_status_map = read_git_status(&root_path, &git_prefix);
    let git_churn_map = read_git_churn(&root_path, &git_prefix);

    for weight in graph.node_weights_mut() {
        let rel = &weight.file.relative_path;
        weight.is_hub = weight.incoming_count >= 8;
        weight.is_unreferenced = weight.incoming_count == 0
            && !matches!(
                weight.file.category,
                FileCategory::UiComponent
                    | FileCategory::PageOrEntry
                    | FileCategory::RouteOrRouter
                    | FileCategory::Config
                    | FileCategory::Test
                    | FileCategory::Docs
            );
        weight.git_status = git_status_map.get(rel).cloned();
        weight.churn_count = git_churn_map.get(rel).copied().unwrap_or(0);
    }

    let nodes: Vec<GraphNode> = graph.node_weights().cloned().collect();
    let stats = GraphStats {
        total_nodes: nodes.len() as u32,
        hidden_files: scan.stats.hidden_files,
        total_edges: edges.len() as u32,
        total_symbols,
        scan_duration_ms: scan.stats.scan_duration_ms,
        parse_duration_ms,
    };

    Ok(GraphResult {
        root_path: scan.root_path,
        nodes,
        edges,
        routes: all_backend_routes,
        stats,
    })
}

const MAX_TRACE_STEPS: usize = 16;
const MAX_BLAST_STEPS: usize = 32;

/// Traces forward dependencies from `from_path` across imports and cross-boundary HTTP routes.
pub fn trace_request_from_file(
    root: &Path,
    from_path: &str,
    include_hidden: bool,
) -> Result<TraceResult, GraphError> {
    let graph = build_repository_graph(root, include_hidden)?;
    Ok(trace_request_from_graph(&graph, from_path))
}

/// Traces forward dependencies from a pre-built `GraphResult` without re-scanning disk.
pub fn trace_request_from_graph(graph: &GraphResult, from_path: &str) -> TraceResult {
    let mut node_map: HashMap<String, &GraphNode> = HashMap::new();
    for node in &graph.nodes {
        node_map.insert(node.file.relative_path.clone(), node);
    }

    let mut outgoing: HashMap<String, Vec<&GraphEdge>> = HashMap::new();
    for edge in &graph.edges {
        outgoing.entry(edge.source.clone()).or_default().push(edge);
    }
    // Prioritize RouteCall edges first so full-stack traces bridge straight across HTTP boundaries
    for list in outgoing.values_mut() {
        list.sort_by_key(|e| if e.kind == EdgeKind::RouteCall { 0 } else { 1 });
    }

    let mut steps: Vec<TraceStep> = Vec::new();
    let mut visited: HashSet<String> = HashSet::new();
    let mut queue: VecDeque<(String, Option<&GraphEdge>)> = VecDeque::new();
    let mut matched_route: Option<HttpEndpoint> = None;
    let mut total_reachable: u32 = 0;

    if node_map.contains_key(from_path) {
        visited.insert(from_path.to_string());
        queue.push_back((from_path.to_string(), None));
    }

    while let Some((current, via_edge)) = queue.pop_front() {
        let Some(node) = node_map.get(&current) else {
            continue;
        };
        total_reachable += 1;

        let (detail, line, edge_kind) = if let Some(edge) = via_edge {
            let mut target_line = edge.target_line.unwrap_or(1);
            if edge.kind == EdgeKind::RouteCall {
                if let Some(ep) = find_route_for_edge(graph, &current, &edge.label) {
                    target_line = ep.line;
                    if matched_route.is_none() && steps.len() < MAX_TRACE_STEPS {
                        matched_route = Some(ep.clone());
                    }
                }
            }
            (edge.label.clone(), target_line, Some(edge.kind))
        } else {
            ("origin".to_string(), 1, None)
        };

        if steps.len() < MAX_TRACE_STEPS {
            steps.push(TraceStep {
                file_path: current.clone(),
                role: node.file.category,
                detail,
                line,
                edge_kind,
            });
        }

        if let Some(edges) = outgoing.get(&current) {
            for edge in edges {
                if visited.insert(edge.target.clone()) {
                    queue.push_back((edge.target.clone(), Some(edge)));
                }
            }
        }
    }

    let truncated = (total_reachable as usize) > steps.len();
    TraceResult {
        origin_path: from_path.to_string(),
        steps,
        matched_route,
        truncated,
        total_reachable,
    }
}

fn find_route_for_edge<'a>(
    graph: &'a GraphResult,
    file_path: &str,
    edge_label: &str,
) -> Option<&'a HttpEndpoint> {
    let mut parts = edge_label.splitn(2, ' ');
    let method_str = parts.next().unwrap_or("");
    let raw_path = parts.next().unwrap_or("");
    graph
        .routes
        .iter()
        .find(|r| {
            r.file_path == file_path
                && r.raw_path == raw_path
                && format!("{:?}", r.method).eq_ignore_ascii_case(method_str)
        })
        .or_else(|| graph.routes.iter().find(|r| r.file_path == file_path && r.raw_path == raw_path))
        .or_else(|| graph.routes.iter().find(|r| r.file_path == file_path))
}

/// Traces upstream reverse dependencies ("Blast Radius") from `target_path`.
pub fn trace_blast_radius(
    root: &Path,
    target_path: &str,
    include_hidden: bool,
) -> Result<BlastRadiusResult, GraphError> {
    let graph = build_repository_graph(root, include_hidden)?;
    Ok(trace_blast_radius_from_graph(&graph, target_path))
}

/// Computes exact upstream blast radius counts from a pre-built `GraphResult`.
pub fn trace_blast_radius_from_graph(graph: &GraphResult, target_path: &str) -> BlastRadiusResult {
    let mut node_map: HashMap<String, &GraphNode> = HashMap::new();
    for node in &graph.nodes {
        node_map.insert(node.file.relative_path.clone(), node);
    }

    let mut incoming: HashMap<String, Vec<&GraphEdge>> = HashMap::new();
    for edge in &graph.edges {
        incoming.entry(edge.target.clone()).or_default().push(edge);
    }

    let mut steps: Vec<TraceStep> = Vec::new();
    let mut visited: HashSet<String> = HashSet::new();
    let mut queue: VecDeque<(String, Option<&GraphEdge>, Option<String>)> = VecDeque::new();
    let mut summary = BlastRadiusSummary::default();
    let mut total_reachable: u32 = 0;

    if node_map.contains_key(target_path) {
        visited.insert(target_path.to_string());
        queue.push_back((target_path.to_string(), None, None));
    }

    while let Some((current, via_edge, from_child)) = queue.pop_front() {
        let Some(node) = node_map.get(&current) else {
            continue;
        };
        total_reachable += 1;

        if current != target_path {
            summary.total_files += 1;
            match node.file.category {
                FileCategory::UiComponent | FileCategory::PageOrEntry => summary.ui_components += 1,
                FileCategory::ApiClient => summary.api_clients += 1,
                FileCategory::RouteOrRouter => summary.routes += 1,
                _ => {}
            }
        }

        if steps.len() < MAX_BLAST_STEPS {
            let (detail, line, edge_kind) = if let Some(edge) = via_edge {
                (edge.label.clone(), edge.line, Some(edge.kind))
            } else {
                ("target".to_string(), 1, None)
            };

            steps.push(TraceStep {
                file_path: current.clone(),
                role: node.file.category,
                detail,
                line,
                edge_kind,
            });
        }

        // Filter shared-router RouteCall fan-in by matching handler names against the child controller's symbols
        let allowed_route_labels: Option<HashSet<String>> = if node.file.category == FileCategory::RouteOrRouter {
            if let Some(ref child_path) = from_child {
                if let Some(child_node) = node_map.get(child_path) {
                    let child_syms: HashSet<&str> =
                        child_node.symbols.iter().map(|s| s.name.as_str()).collect();
                    let labels: HashSet<String> = graph
                        .routes
                        .iter()
                        .filter(|r| {
                            r.file_path == current
                                && child_syms.iter().any(|sym| {
                                    r.handler_name == *sym
                                        || r.handler_name.ends_with(&format!(".{sym}"))
                                        || r.handler_name.ends_with(&format!("::{sym}"))
                                })
                        })
                        .map(|r| format!("{} {}", route_method_str(r.method), r.raw_path))
                        .collect();
                    if labels.is_empty() {
                        None
                    } else {
                        Some(labels)
                    }
                } else {
                    None
                }
            } else {
                None
            }
        } else {
            None
        };

        if let Some(edges) = incoming.get(&current) {
            for edge in edges {
                if edge.kind == EdgeKind::RouteCall {
                    if let Some(ref allowed) = allowed_route_labels {
                        if !allowed.contains(&edge.label) {
                            continue;
                        }
                    }
                }
                if visited.insert(edge.source.clone()) {
                    queue.push_back((edge.source.clone(), Some(edge), Some(current.clone())));
                }
            }
        }
    }

    let truncated = (total_reachable as usize) > steps.len();
    BlastRadiusResult {
        target_path: target_path.to_string(),
        steps,
        summary,
        truncated,
        total_reachable,
    }
}

fn route_method_str(m: bb_protocol::RouteMethod) -> &'static str {
    match m {
        bb_protocol::RouteMethod::Get => "GET",
        bb_protocol::RouteMethod::Post => "POST",
        bb_protocol::RouteMethod::Put => "PUT",
        bb_protocol::RouteMethod::Patch => "PATCH",
        bb_protocol::RouteMethod::Delete => "DELETE",
        bb_protocol::RouteMethod::Any => "ANY",
    }
}

fn layer_rank(cat: FileCategory) -> Option<u8> {
    match cat {
        FileCategory::UiComponent | FileCategory::PageOrEntry => Some(0),
        FileCategory::ApiClient => Some(1),
        FileCategory::RouteOrRouter => Some(2),
        FileCategory::ControllerOrHandler => Some(3),
        FileCategory::ServiceOrDomain => Some(4),
        FileCategory::DataOrSchema => Some(5),
        _ => None,
    }
}

fn read_git_prefix(root: &Path) -> String {
    let Ok(output) = Command::new("git")
        .args(["rev-parse", "--show-prefix"])
        .current_dir(root)
        .output()
    else {
        return String::new();
    };
    if !output.status.success() {
        return String::new();
    }
    String::from_utf8_lossy(&output.stdout).trim().replace('\\', "/")
}

fn strip_git_prefix(path_str: &str, prefix: &str) -> Option<String> {
    let normalized = path_str.replace('\\', "/");
    if prefix.is_empty() {
        Some(normalized)
    } else {
        normalized.strip_prefix(prefix).map(|s| s.to_string())
    }
}

fn read_git_status(root: &Path, git_prefix: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Ok(output) = Command::new("git")
        .args(["-c", "core.quotePath=false", "status", "--porcelain", "-uall"])
        .current_dir(root)
        .output()
    else {
        return map;
    };
    if !output.status.success() {
        return map;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    for line in text.lines() {
        if line.len() < 4 {
            continue;
        }
        let code = line.get(..2).unwrap_or("").trim();
        let raw_path = line.get(3..).unwrap_or("").trim();
        let file_part = if let Some((_, new_path)) = raw_path.split_once(" -> ") {
            new_path.trim()
        } else {
            raw_path
        };
        if file_part.is_empty() {
            continue;
        }
        let Some(rel) = strip_git_prefix(file_part, git_prefix) else {
            continue;
        };
        let short = if code == "??" {
            "?"
        } else if code.contains('A') {
            "A"
        } else {
            "M"
        };
        map.insert(rel, short.to_string());
    }
    map
}

fn read_git_churn(root: &Path, git_prefix: &str) -> HashMap<String, u32> {
    let mut map = HashMap::new();
    let Ok(output) = Command::new("git")
        .args([
            "-c",
            "core.quotePath=false",
            "log",
            "--name-only",
            "--since=30 days ago",
            "--pretty=format:",
        ])
        .current_dir(root)
        .output()
    else {
        return map;
    };
    if !output.status.success() {
        return map;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(rel) = strip_git_prefix(trimmed, git_prefix) {
            *map.entry(rel).or_insert(0) += 1;
        }
    }
    map
}

fn load_ts_configs(root: &Path) -> Vec<TsConfigAlias> {
    let mut configs = Vec::new();
    for rel in ["", "web", "frontend", "client", "app", "extension", "webview"] {
        let base = if rel.is_empty() {
            root.to_path_buf()
        } else {
            root.join(rel)
        };
        for name in ["tsconfig.json", "jsconfig.json"] {
            let cfg_path = base.join(name);
            let Ok(raw) = fs::read_to_string(&cfg_path) else {
                continue;
            };
            let Ok(json) = serde_json::from_str::<serde_json::Value>(&raw) else {
                continue;
            };
            let Some(co) = json.get("compilerOptions") else {
                continue;
            };
            let base_url = co
                .get("baseUrl")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let mut paths = Vec::new();
            if let Some(pobj) = co.get("paths").and_then(|v| v.as_object()) {
                for (pat, targets) in pobj {
                    if let Some(arr) = targets.as_array() {
                        let list: Vec<String> = arr
                            .iter()
                            .filter_map(|v| v.as_str().map(|s| s.to_string()))
                            .collect();
                        if !list.is_empty() {
                            paths.push((pat.clone(), list));
                        }
                    }
                }
            }
            if base_url.is_some() || !paths.is_empty() {
                configs.push(TsConfigAlias {
                    dir: rel.to_string(),
                    base_url,
                    paths,
                });
            }
        }
    }
    configs
}

fn load_js_workspace_packages(root: &Path, known: &HashSet<String>) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for candidate in known {
        if let Some(stem) = candidate.strip_suffix("/src/index.ts")
            .or_else(|| candidate.strip_suffix("/src/index.tsx"))
            .or_else(|| candidate.strip_suffix("/index.ts"))
            .or_else(|| candidate.strip_suffix("/index.js"))
        {
            let pkg_path = root.join(stem).join("package.json");
            if let Ok(raw) = fs::read_to_string(pkg_path) {
                if let Ok(json) = serde_json::from_str::<serde_json::Value>(&raw) {
                    if let Some(name) = json.get("name").and_then(|v| v.as_str()) {
                        map.entry(name.to_string()).or_insert_with(|| candidate.clone());
                    }
                }
            }
        }
    }
    map
}

fn discover_rust_crates(known: &HashSet<String>) -> Vec<RustCrateInfo> {
    let mut crates = Vec::new();
    for p in known {
        if let Some(root_dir) = p.strip_suffix("/src/lib.rs") {
            let crate_dir_name = root_dir.rsplit('/').next().unwrap_or(root_dir);
            let name = crate_dir_name.replace('-', "_");
            crates.push(RustCrateInfo {
                name,
                root_dir: root_dir.to_string(),
                lib_entry: Some(p.clone()),
            });
        } else if p == "src/lib.rs" {
            crates.push(RustCrateInfo {
                name: String::new(),
                root_dir: String::new(),
                lib_entry: Some(p.clone()),
            });
        }
    }
    crates.sort_by(|a, b| a.root_dir.cmp(&b.root_dir));
    crates
}

fn resolve_import(
    file: &ScannedFile,
    specifier: &str,
    known_paths: &HashSet<String>,
    sorted_paths: &[&str],
    ts_configs: &[TsConfigAlias],
    js_packages: &HashMap<String, String>,
    rust_crates: &[RustCrateInfo],
) -> Option<String> {
    match file.language {
        Language::TypeScript | Language::Tsx | Language::JavaScript | Language::Jsx | Language::Html => {
            resolve_js_ts_import(file, specifier, known_paths, ts_configs, js_packages)
        }
        Language::Python => resolve_python_import(file, specifier, known_paths, sorted_paths),
        Language::Rust => resolve_rust_import(file, specifier, known_paths, rust_crates),
        _ => None,
    }
}

fn probe_js_candidates(normalized: &str, known: &HashSet<String>) -> Option<String> {
    let extensions = ["", ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
    for ext in extensions {
        let candidate = format!("{normalized}{ext}");
        if known.contains(&candidate) {
            return Some(candidate);
        }
    }

    // Handle NodeNext ESM extension mapping (`.js` -> `.ts`/`.tsx`, `.mjs` -> `.mts`, etc.)
    for (from_ext, to_exts) in [
        (".js", &[".ts", ".tsx"][..]),
        (".jsx", &[".tsx"][..]),
        (".mjs", &[".mts"][..]),
        (".cjs", &[".cts"][..]),
    ] {
        if let Some(stem) = normalized.strip_suffix(from_ext) {
            for to_ext in to_exts {
                let candidate = format!("{stem}{to_ext}");
                if known.contains(&candidate) {
                    return Some(candidate);
                }
            }
        }
    }

    for idx in ["index.ts", "index.tsx", "index.js", "index.jsx"] {
        let candidate = if normalized.is_empty() {
            idx.to_string()
        } else {
            format!("{normalized}/{idx}")
        };
        if known.contains(&candidate) {
            return Some(candidate);
        }
    }
    None
}

fn resolve_js_ts_import(
    file: &ScannedFile,
    spec: &str,
    known: &HashSet<String>,
    ts_configs: &[TsConfigAlias],
    js_packages: &HashMap<String, String>,
) -> Option<String> {
    if spec == "." || spec == ".." || spec.starts_with("./") || spec.starts_with("../") {
        let base_dir = if file.directory.is_empty() {
            Path::new("")
        } else {
            Path::new(&file.directory)
        };
        let normalized = normalize_posix_path_checked(&base_dir.join(spec))?;
        return probe_js_candidates(&normalized, known);
    }

    // Check tsconfig paths & baseUrl aliases
    for cfg in ts_configs {
        if !cfg.dir.is_empty()
            && !file.directory.starts_with(&cfg.dir)
            && file.directory != cfg.dir
        {
            continue;
        }
        let cfg_base = match (&cfg.dir, &cfg.base_url) {
            (d, Some(bu)) if !d.is_empty() && bu != "." => format!("{d}/{bu}"),
            (d, _) if !d.is_empty() => d.clone(),
            (_, Some(bu)) if bu != "." => bu.clone(),
            _ => String::new(),
        };
        for (pattern, targets) in &cfg.paths {
            if let Some(prefix) = pattern.strip_suffix('*') {
                if let Some(matched) = spec.strip_prefix(prefix) {
                    for t in targets {
                        let replaced = if let Some(tp) = t.strip_suffix('*') {
                            format!("{tp}{matched}")
                        } else {
                            t.clone()
                        };
                        let joined = if cfg_base.is_empty() {
                            PathBuf::from(&replaced)
                        } else {
                            Path::new(&cfg_base).join(&replaced)
                        };
                        if let Some(norm) = normalize_posix_path_checked(&joined) {
                            if let Some(hit) = probe_js_candidates(&norm, known) {
                                return Some(hit);
                            }
                        }
                    }
                }
            } else if pattern == spec {
                for t in targets {
                    let joined = if cfg_base.is_empty() {
                        PathBuf::from(t)
                    } else {
                        Path::new(&cfg_base).join(t)
                    };
                    if let Some(norm) = normalize_posix_path_checked(&joined) {
                        if let Some(hit) = probe_js_candidates(&norm, known) {
                            return Some(hit);
                        }
                    }
                }
            }
        }
        if cfg.base_url.is_some() {
            let joined = if cfg_base.is_empty() {
                PathBuf::from(spec)
            } else {
                Path::new(&cfg_base).join(spec)
            };
            if let Some(norm) = normalize_posix_path_checked(&joined) {
                if let Some(hit) = probe_js_candidates(&norm, known) {
                    return Some(hit);
                }
            }
        }
    }

    // Check monorepo workspace package imports
    if let Some(entry) = js_packages.get(spec) {
        return Some(entry.clone());
    }

    None
}

fn resolve_python_import(
    file: &ScannedFile,
    spec: &str,
    known: &HashSet<String>,
    sorted_paths: &[&str],
) -> Option<String> {
    let leading_dots = spec.chars().take_while(|&c| c == '.').count();
    let rest = &spec[leading_dots..];
    let module_path = rest.replace('.', "/");

    if leading_dots > 0 {
        let mut dir_parts: Vec<&str> = if file.directory.is_empty() {
            Vec::new()
        } else {
            file.directory.split('/').collect()
        };
        // One dot = current directory; each additional dot ascends one level
        for _ in 1..leading_dots {
            dir_parts.pop()?;
        }
        let prefix = dir_parts.join("/");
        let base = if prefix.is_empty() {
            module_path
        } else if module_path.is_empty() {
            prefix
        } else {
            format!("{prefix}/{module_path}")
        };
        if !base.is_empty() {
            let file_cand = format!("{base}.py");
            if known.contains(&file_cand) {
                return Some(file_cand);
            }
            let init_cand = format!("{base}/__init__.py");
            if known.contains(&init_cand) {
                return Some(init_cand);
            }
        } else if known.contains("__init__.py") {
            return Some("__init__.py".to_string());
        }
    } else if !module_path.is_empty() {
        let py_cand = format!("{module_path}.py");
        if known.contains(&py_cand) {
            return Some(py_cand);
        }
        let init_cand = format!("{module_path}/__init__.py");
        if known.contains(&init_cand) {
            return Some(init_cand);
        }
        let ends_py = format!("/{py_cand}");
        let ends_init = format!("/{init_cand}");
        // Deterministic match over sorted paths
        return sorted_paths
            .iter()
            .find(|p| p.ends_with(&ends_py) || p.ends_with(&ends_init))
            .map(|s| (*s).to_string());
    }

    None
}

fn find_enclosing_crate_root(file_path: &str) -> Option<&str> {
    if let Some(pos) = file_path.rfind("/src/") {
        Some(&file_path[..pos])
    } else if file_path.starts_with("src/") {
        Some("")
    } else {
        None
    }
}

fn resolve_rust_import(
    file: &ScannedFile,
    spec: &str,
    known: &HashSet<String>,
    rust_crates: &[RustCrateInfo],
) -> Option<String> {
    if let Some(mod_name) = spec.strip_prefix("mod::") {
        let prefix = if file.directory.is_empty() {
            String::new()
        } else {
            format!("{}/", file.directory)
        };
        let is_root_mod = matches!(file.name.as_str(), "lib.rs" | "main.rs" | "mod.rs");
        let stem = file.name.strip_suffix(".rs").unwrap_or(&file.name);
        let candidates = if is_root_mod {
            vec![
                format!("{prefix}{mod_name}.rs"),
                format!("{prefix}{mod_name}/mod.rs"),
            ]
        } else {
            vec![
                format!("{prefix}{stem}/{mod_name}.rs"),
                format!("{prefix}{stem}/{mod_name}/mod.rs"),
                format!("{prefix}{mod_name}.rs"),
                format!("{prefix}{mod_name}/mod.rs"),
            ]
        };
        for cand in candidates {
            if known.contains(&cand) {
                return Some(cand);
            }
        }
        return None;
    }

    if let Some(crate_path) = spec.strip_prefix("crate::") {
        let first_seg = crate_path.split("::").next().unwrap_or("");
        if !first_seg.is_empty() {
            let crate_root = find_enclosing_crate_root(&file.relative_path).unwrap_or("");
            let src_prefix = if crate_root.is_empty() {
                "src".to_string()
            } else {
                format!("{crate_root}/src")
            };
            for cand in [
                format!("{src_prefix}/{first_seg}.rs"),
                format!("{src_prefix}/{first_seg}/mod.rs"),
            ] {
                if known.contains(&cand) {
                    return Some(cand);
                }
            }
        }
        return None;
    }

    if let Some(super_path) = spec.strip_prefix("super::") {
        let first_seg = super_path.split("::").next().unwrap_or("");
        if !first_seg.is_empty() {
            let parent_dir = file
                .directory
                .rsplit_once('/')
                .map(|(p, _)| p)
                .unwrap_or("");
            let prefix = if parent_dir.is_empty() {
                String::new()
            } else {
                format!("{parent_dir}/")
            };
            for cand in [
                format!("{prefix}{first_seg}.rs"),
                format!("{prefix}{first_seg}/mod.rs"),
            ] {
                if known.contains(&cand) {
                    return Some(cand);
                }
            }
        }
        return None;
    }

    if let Some(self_path) = spec.strip_prefix("self::") {
        let first_seg = self_path.split("::").next().unwrap_or("");
        if !first_seg.is_empty() {
            let prefix = if file.directory.is_empty() {
                String::new()
            } else {
                format!("{}/", file.directory)
            };
            for cand in [
                format!("{prefix}{first_seg}.rs"),
                format!("{prefix}{first_seg}/mod.rs"),
            ] {
                if known.contains(&cand) {
                    return Some(cand);
                }
            }
        }
        return None;
    }

    // Sibling Cargo workspace crate imports (e.g. `use bb_protocol::GraphNode;`)
    let first_seg = spec.split("::").next().unwrap_or("");
    if !first_seg.is_empty() {
        for cr in rust_crates {
            if cr.name == first_seg {
                if let Some(ref entry) = cr.lib_entry {
                    return Some(entry.clone());
                }
            }
        }
    }

    None
}

fn extract_file_summary(lines: &[String], language: Language) -> Option<String> {
    let mut collected = String::new();
    match language {
        Language::Rust => {
            for line in lines.iter().take(12) {
                let t = line.trim();
                if let Some(rest) = t.strip_prefix("//!") {
                    collected.push_str(rest.trim());
                    collected.push(' ');
                } else if t.is_empty() && collected.is_empty() {
                    continue;
                } else if (t.is_empty() && !collected.is_empty()) || !t.starts_with("//") {
                    break;
                }
            }
        }
        Language::Python => {
            let mut in_doc = false;
            let mut quote = "";
            for line in lines.iter().take(12) {
                let t = line.trim();
                if !in_doc {
                    if let Some((q, rest)) = t
                        .strip_prefix("\"\"\"")
                        .map(|r| ("\"\"\"", r))
                        .or_else(|| t.strip_prefix("'''").map(|r| ("'''", r)))
                    {
                        if let Some(end_idx) = rest.find(q) {
                            let cleaned = rest[..end_idx].trim();
                            if !cleaned.is_empty() {
                                collected.push_str(cleaned);
                            }
                            break;
                        }
                        if !rest.trim().is_empty() {
                            collected.push_str(rest.trim());
                            collected.push(' ');
                        }
                        quote = q;
                        in_doc = true;
                    } else if !t.is_empty() && !t.starts_with('#') {
                        break;
                    }
                } else if let Some(end_idx) = t.find(quote) {
                    collected.push_str(t[..end_idx].trim());
                    break;
                } else {
                    collected.push_str(t);
                    collected.push(' ');
                }
            }
        }
        _ => {
            let mut in_jsdoc = false;
            for line in lines.iter().take(14) {
                let t = line.trim();
                if !in_jsdoc {
                    if let Some(rest) = t.strip_prefix("/**") {
                        if let Some(end_idx) = rest.find("*/") {
                            let cleaned = rest[..end_idx].trim();
                            if !cleaned.is_empty() {
                                collected.push_str(cleaned);
                            }
                            break;
                        }
                        if !rest.trim().is_empty() {
                            collected.push_str(rest.trim());
                            collected.push(' ');
                        }
                        in_jsdoc = true;
                    } else if !t.is_empty() {
                        break;
                    }
                } else if let Some(end_idx) = t.find("*/") {
                    let cleaned = t[..end_idx].trim_start_matches('*').trim();
                    if !cleaned.is_empty() {
                        collected.push_str(cleaned);
                    }
                    break;
                } else {
                    let cleaned = t.trim_start_matches('*').trim();
                    if !cleaned.is_empty() && !cleaned.starts_with('@') {
                        collected.push_str(cleaned);
                        collected.push(' ');
                    }
                }
            }
        }
    }

    let trimmed = collected.trim();
    if trimmed.is_empty() {
        return None;
    }
    let first_sentence = trimmed.split(". ").next().unwrap_or(trimmed).trim();
    if first_sentence.chars().count() > 74 {
        Some(format!("{}…", first_sentence.chars().take(72).collect::<String>()))
    } else {
        Some(first_sentence.to_string())
    }
}

fn resolve_safe_child(root: &Path, file_path: &str) -> Result<PathBuf, GraphError> {
    if file_path.is_empty() || file_path.contains('\0') {
        return Err(GraphError::InvalidPath("Empty or invalid file path".to_string()));
    }
    let rel = Path::new(file_path);
    if rel.is_absolute() {
        return Err(GraphError::InvalidPath(format!(
            "Absolute path is not allowed: {file_path}"
        )));
    }
    for comp in rel.components() {
        if matches!(comp, Component::ParentDir | Component::RootDir | Component::Prefix(_)) {
            return Err(GraphError::InvalidPath(format!(
                "Path escapes workspace root: {file_path}"
            )));
        }
    }
    let canon_root = fs::canonicalize(root)
        .map_err(|e| GraphError::Io(root.display().to_string(), e.to_string()))?;
    let candidate = canon_root.join(rel);
    let canon_target = fs::canonicalize(&candidate)
        .map_err(|e| GraphError::Io(file_path.to_string(), e.to_string()))?;
    if !canon_target.starts_with(&canon_root) {
        return Err(GraphError::InvalidPath(format!(
            "Path escapes workspace root: {file_path}"
        )));
    }
    Ok(canon_target)
}

fn line_contains_symbol_call(line: &str, target: &str, is_component: bool) -> bool {
    let trimmed = line.trim_start();
    if trimmed.starts_with("//") || trimmed.starts_with("/*") || trimmed.starts_with('#') {
        return false;
    }
    let bytes = line.as_bytes();
    let tbytes = target.as_bytes();
    let tlen = tbytes.len();
    if tlen < 2 || bytes.len() <= tlen {
        return false;
    }
    let is_ident = |b: u8| b.is_ascii_alphanumeric() || b == b'_' || b == b'$';

    let mut i = 0;
    while i + tlen <= bytes.len() {
        if &bytes[i..i + tlen] == tbytes {
            let before_ok = i == 0 || !is_ident(bytes[i - 1]);
            let after = bytes.get(i + tlen).copied();
            let call_after = after == Some(b'(')
                || (after == Some(b'<') && bytes[i + tlen..].contains(&b'('))
                || (after == Some(b':')
                    && bytes.get(i + tlen + 1) == Some(&b':')
                    && bytes.get(i + tlen + 2) == Some(&b'<'));
            let jsx_before = is_component && i > 0 && bytes[i - 1] == b'<';
            let jsx_after = matches!(after, Some(b' ') | Some(b'/') | Some(b'>'));
            if (before_ok && call_after) || (jsx_before && jsx_after) {
                return true;
            }
        }
        i += 1;
    }
    false
}

/// Breaks a file open into its AST symbols and intra-file call edges.
pub fn explode_file_symbols(root: &Path, file_path: &str) -> Result<ExplodeResult, GraphError> {
    let full = resolve_safe_child(root, file_path)?;
    let language = match Path::new(file_path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "ts" | "mts" | "cts" => Language::TypeScript,
        "tsx" => Language::Tsx,
        "js" | "mjs" | "cjs" => Language::JavaScript,
        "jsx" => Language::Jsx,
        "py" | "pyi" => Language::Python,
        "rs" => Language::Rust,
        _ => Language::Other,
    };

    let source = read_text_capped(&full, MAX_LINE_COUNT_BYTES)
        .ok_or_else(|| GraphError::Io(file_path.to_string(), "File unreadable or exceeds size cap".to_string()))?;
    let parsed = parse_source(&source, language, file_path).unwrap_or_default();
    let lines: Vec<&str> = source.lines().collect();

    let mut seen: HashSet<(u32, u32)> = HashSet::new();
    let mut edges: Vec<SymbolEdge> = Vec::new();

    for sym in &parsed.symbols {
        let start = (sym.start_line.saturating_sub(1) as usize).min(lines.len());
        let end = (sym.end_line as usize).min(lines.len()).max(start);
        for (offset, line) in lines[start..end].iter().enumerate() {
            let line_no = (start + offset + 1) as u32;
            // Skip declaration header line so `fn dry_run()` doesn't falsely match `run()`
            if line_no == sym.start_line {
                continue;
            }
            for target in &parsed.symbols {
                if target.start_line == sym.start_line && target.name == sym.name {
                    continue;
                }
                if target.name.len() < 2 {
                    continue;
                }
                let is_comp = target.kind == bb_protocol::SymbolKind::Component;
                if line_contains_symbol_call(line, &target.name, is_comp)
                    && seen.insert((sym.start_line, target.start_line))
                {
                    edges.push(SymbolEdge {
                        from_symbol: sym.name.clone(),
                        to_symbol: target.name.clone(),
                        line: line_no,
                        from_line: sym.start_line,
                        to_line: target.start_line,
                    });
                }
            }
        }
    }

    Ok(ExplodeResult {
        file_path: file_path.to_string(),
        symbols: parsed.symbols,
        edges,
    })
}

fn read_text_capped(path: &Path, max_bytes: u64) -> Option<String> {
    if let Ok(meta) = fs::metadata(path) {
        if meta.len() > max_bytes {
            return None;
        }
    }
    fs::read_to_string(path).ok()
}

fn build_preview_lines(content: &str, max_lines: usize, max_chars: usize) -> Vec<String> {
    content
        .lines()
        .take(max_lines)
        .map(|line| {
            let expanded = line.replace('\t', "  ");
            if expanded.chars().count() > max_chars {
                expanded.chars().take(max_chars).collect()
            } else {
                expanded
            }
        })
        .collect()
}

fn normalize_posix_path_checked(path: &Path) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                parts.pop()?;
            }
            Component::Normal(s) => {
                parts.push(s.to_string_lossy().into_owned());
            }
            _ => return None,
        }
    }
    Some(parts.join("/"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, File};
    use std::io::Write;
    use tempfile::tempdir;

    fn write_file(root: &Path, rel: &str, content: &str) {
        let full = root.join(rel);
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let mut f = File::create(full).unwrap();
        f.write_all(content.as_bytes()).unwrap();
    }

    #[test]
    fn resolves_ts_python_and_rust_import_edges() {
        let dir = tempdir().unwrap();
        let root = dir.path();

        write_file(
            root,
            "src/components/Button.tsx",
            "import { postOrder } from '../api/orders';\nexport function Button() { return postOrder(); }\n",
        );
        write_file(
            root,
            "src/api/orders.ts",
            "export function postOrder() { return fetch('/api/orders'); }\n",
        );
        write_file(
            root,
            "backend/routes.py",
            "from .service import save_order\ndef handle(): return save_order()\n",
        );
        write_file(root, "backend/service.py", "def save_order(): pass\n");
        write_file(root, "rust_svc/src/main.rs", "mod controller;\nfn main() {}\n");
        write_file(root, "rust_svc/src/controller.rs", "pub fn create() {}\n");

        let result = build_repository_graph(root, false).unwrap();
        assert_eq!(result.stats.total_nodes, 6);
        assert_eq!(result.stats.total_edges, 3);

        let has_edge = |src: &str, dst: &str| {
            result.edges.iter().any(|e| e.source == src && e.target == dst)
        };
        assert!(has_edge("src/components/Button.tsx", "src/api/orders.ts"));
        assert!(has_edge("backend/routes.py", "backend/service.py"));
        assert!(has_edge("rust_svc/src/main.rs", "rust_svc/src/controller.rs"));
    }

    #[test]
    fn detects_import_cycles_per_scc_and_ignores_bridge_edges() {
        let dir = tempdir().unwrap();
        let root = dir.path();

        write_file(root, "src/a.ts", "import { b } from './b';\nexport const a = b;\n");
        write_file(
            root,
            "src/b.ts",
            "import { a } from './a';\nimport { c } from './c';\nexport const b = a + c;\n",
        );
        write_file(root, "src/c.ts", "import { d } from './d';\nexport const c = d;\n");
        write_file(root, "src/d.ts", "import { c } from './c';\nexport const d = c;\n");

        let graph = build_repository_graph(root, false).unwrap();
        let bridge = graph
            .edges
            .iter()
            .find(|e| e.source == "src/b.ts" && e.target == "src/c.ts")
            .unwrap();
        assert!(!bridge.is_cycle_edge, "one-way bridge between distinct SCCs must not be a cycle edge");
        assert!(graph
            .edges
            .iter()
            .find(|e| e.source == "src/a.ts" && e.target == "src/b.ts")
            .unwrap()
            .is_cycle_edge);
    }

    #[test]
    fn rejects_path_traversal_in_explode_file_symbols() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        write_file(root, "src/a.ts", "export function run() {}\n");

        assert!(explode_file_symbols(root, "../outside.ts").is_err());
        assert!(explode_file_symbols(root, "/etc/passwd").is_err());
    }

    #[test]
    fn reports_exact_reachable_and_truncation_for_large_fanin() {
        let mut nodes = Vec::new();
        let mut edges = Vec::new();
        let target = "src/core.ts".to_string();
        nodes.push(GraphNode {
            file: ScannedFile {
                relative_path: target.clone(),
                name: "core.ts".to_string(),
                directory: "src".to_string(),
                size_bytes: 10,
                line_count: 10,
                language: Language::TypeScript,
                category: FileCategory::Utility,
                visibility: bb_protocol::FileVisibility::Shown,
            },
            symbols: Vec::new(),
            imports: Vec::new(),
            preview_lines: Vec::new(),
            outgoing_count: 0,
            incoming_count: 40,
            in_cycle: false,
            backwards_count: 0,
            is_hub: true,
            is_unreferenced: false,
            churn_count: 0,
            git_status: None,
            summary: None,
        });
        for i in 0..40 {
            let p = format!("src/caller_{i}.ts");
            nodes.push(GraphNode {
                file: ScannedFile {
                    relative_path: p.clone(),
                    name: format!("caller_{i}.ts"),
                    directory: "src".to_string(),
                    size_bytes: 10,
                    line_count: 5,
                    language: Language::TypeScript,
                    category: FileCategory::UiComponent,
                    visibility: bb_protocol::FileVisibility::Shown,
                },
                symbols: Vec::new(),
                imports: Vec::new(),
                preview_lines: Vec::new(),
                outgoing_count: 1,
                incoming_count: 0,
                in_cycle: false,
                backwards_count: 0,
                is_hub: false,
                is_unreferenced: false,
                churn_count: 0,
                git_status: None,
                summary: None,
            });
            edges.push(GraphEdge {
                source: p,
                target: target.clone(),
                kind: EdgeKind::Import,
                label: "./core".to_string(),
                line: 1,
                target_line: None,
                is_type_only: false,
                is_cycle_edge: false,
                is_backwards_edge: false,
            });
        }
        let graph = GraphResult {
            root_path: "/tmp".to_string(),
            nodes,
            edges,
            routes: Vec::new(),
            stats: GraphStats::default(),
        };
        let blast = trace_blast_radius_from_graph(&graph, &target);
        assert!(blast.truncated);
        assert_eq!(blast.total_reachable, 41);
        assert_eq!(blast.steps.len(), MAX_BLAST_STEPS);
        assert_eq!(blast.summary.total_files, 40);
        assert_eq!(blast.summary.ui_components, 40);
    }
}
