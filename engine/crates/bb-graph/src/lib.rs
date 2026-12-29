use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Instant;

use bb_parser::{parse_file, ParsedFile};
use bb_protocol::{
    BlastRadiusResult, BlastRadiusSummary, EdgeKind, ExplodeResult, FileCategory, GraphEdge,
    GraphNode, GraphResult, GraphStats, HttpEndpoint, Language, ScannedFile, SymbolEdge,
    TraceResult, TraceStep,
};
use bb_routes::{extract_file_routes, match_route_edges, ClientHttpCall};
use bb_scanner::{scan_repository, ScanError};
use petgraph::algo::tarjan_scc;
use petgraph::graph::{DiGraph, NodeIndex};
use rayon::prelude::*;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum GraphError {
    #[error(transparent)]
    Scan(#[from] ScanError),
}

/// Scans, parses in parallel with Tree-sitter, and builds a resolved import graph.
pub fn build_repository_graph(root: &Path, include_hidden: bool) -> Result<GraphResult, GraphError> {
    let scan = scan_repository(root, include_hidden)?;
    let root_path = PathBuf::from(&scan.root_path);

    let parse_start = Instant::now();
    let parsed_files: Vec<(ScannedFile, ParsedFile, Vec<ClientHttpCall>, Vec<HttpEndpoint>, Vec<String>)> = scan
        .files
        .into_par_iter()
        .map(|file| {
            let full_path = root_path.join(&file.relative_path);
            let parsed = parse_file(&full_path, file.language).unwrap_or_default();
            let route_info = extract_file_routes(&root_path, &file);
            let preview_lines = read_preview_lines(&full_path, 400, 140);
            (file, parsed, route_info.client_calls, route_info.backend_routes, preview_lines)
        })
        .collect();
    let parse_duration_ms = parse_start.elapsed().as_millis() as u32;

    // Lookup set of all known repository relative paths
    let path_set: HashSet<String> = parsed_files
        .iter()
        .map(|(f, _, _, _, _)| f.relative_path.clone())
        .collect();

    let mut graph: DiGraph<GraphNode, GraphEdge> = DiGraph::new();
    let mut node_indices: HashMap<String, NodeIndex> = HashMap::new();
    let mut total_symbols: u32 = 0;
    let mut all_client_calls: Vec<ClientHttpCall> = Vec::new();
    let mut all_backend_routes: Vec<HttpEndpoint> = Vec::new();

    for (file, parsed, client_calls, backend_routes, preview_lines) in &parsed_files {
        total_symbols += parsed.symbols.len() as u32;
        all_client_calls.extend(client_calls.iter().cloned());
        all_backend_routes.extend(backend_routes.iter().cloned());

        // Promote file role using real extracted code content (beats filename heuristics!)
        let mut enriched_file = file.clone();
        if !backend_routes.is_empty() {
            enriched_file.category = bb_protocol::FileCategory::RouteOrRouter;
        } else if !client_calls.is_empty()
            && !matches!(
                enriched_file.category,
                bb_protocol::FileCategory::UiComponent | bb_protocol::FileCategory::RouteOrRouter
            )
        {
            enriched_file.category = bb_protocol::FileCategory::ApiClient;
        }

        let summary = extract_file_summary(&preview_lines, enriched_file.language);
        let idx = graph.add_node(GraphNode {
            file: enriched_file,
            symbols: parsed.symbols.clone(),
            imports: parsed.imports.iter().map(|i| i.specifier.clone()).collect(),
            preview_lines: preview_lines.clone(),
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
        node_indices.insert(file.relative_path.clone(), idx);
    }

    let mut seen_edges: HashSet<(String, String, EdgeKind)> = HashSet::new();
    let mut edges: Vec<GraphEdge> = Vec::new();

    for (file, parsed, _, _, _) in &parsed_files {
        let Some(&src_idx) = node_indices.get(&file.relative_path) else {
            continue;
        };

        for raw in &parsed.imports {
            if let Some(target_path) = resolve_import(file, &raw.specifier, &path_set) {
                if target_path == file.relative_path {
                    continue;
                }
                if !seen_edges.insert((file.relative_path.clone(), target_path.clone(), EdgeKind::Import)) {
                    continue;
                }
                if let Some(&dst_idx) = node_indices.get(&target_path) {
                    let edge = GraphEdge {
                        source: file.relative_path.clone(),
                        target: target_path,
                        kind: EdgeKind::Import,
                        label: raw.specifier.clone(),
                        line: raw.line,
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

    // Add cross-boundary HTTP/API route edges
    for route_edge in match_route_edges(&all_client_calls, &all_backend_routes) {
        if !seen_edges.insert((route_edge.source.clone(), route_edge.target.clone(), EdgeKind::RouteCall)) {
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
    let mut cycle_nodes: HashSet<String> = HashSet::new();
    for scc in tarjan_scc(&graph) {
        if scc.len() > 1 {
            for idx in scc {
                graph[idx].in_cycle = true;
                cycle_nodes.insert(graph[idx].file.relative_path.clone());
            }
        }
    }
    for edge in &mut edges {
        if cycle_nodes.contains(&edge.source) && cycle_nodes.contains(&edge.target) {
            edge.is_cycle_edge = true;
        }
        // Detect backwards layering edges (e.g. Service -> Controller, Data -> UI)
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

    // Git status & 30-day commit churn counts (gracefully empty outside git repos)
    let git_status_map = read_git_status(&root_path);
    let git_churn_map = read_git_churn(&root_path);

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
            if edge.kind == EdgeKind::RouteCall && matched_route.is_none() {
                matched_route = graph
                    .routes
                    .iter()
                    .find(|r| r.file_path == current)
                    .cloned();
            }
            (edge.label.clone(), edge.line, Some(edge.kind))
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
    let mut queue: VecDeque<(String, Option<&GraphEdge>)> = VecDeque::new();
    let mut summary = BlastRadiusSummary::default();
    let mut total_reachable: u32 = 0;

    if node_map.contains_key(target_path) {
        visited.insert(target_path.to_string());
        queue.push_back((target_path.to_string(), None));
    }

    while let Some((current, via_edge)) = queue.pop_front() {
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

        if let Some(edges) = incoming.get(&current) {
            for edge in edges {
                if visited.insert(edge.source.clone()) {
                    queue.push_back((edge.source.clone(), Some(edge)));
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

fn read_git_status(root: &Path) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Ok(output) = Command::new("git")
        .args(["status", "--porcelain"])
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
        let code = line[..2].trim();
        let file = line[3..].trim().replace('\\', "/");
        if file.is_empty() {
            continue;
        }
        let short = if code == "??" {
            "?"
        } else if code.contains('A') {
            "A"
        } else {
            "M"
        };
        map.insert(file, short.to_string());
    }
    map
}

fn read_git_churn(root: &Path) -> HashMap<String, u32> {
    let mut map = HashMap::new();
    let Ok(output) = Command::new("git")
        .args(["log", "--name-only", "--since=30 days ago", "--pretty=format:"])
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
        if !trimmed.is_empty() {
            *map.entry(trimmed.replace('\\', "/")).or_insert(0) += 1;
        }
    }
    map
}

fn resolve_import(file: &ScannedFile, specifier: &str, known_paths: &HashSet<String>) -> Option<String> {
    match file.language {
        Language::TypeScript | Language::Tsx | Language::JavaScript | Language::Jsx => {
            resolve_js_ts_import(file, specifier, known_paths)
        }
        Language::Python => resolve_python_import(file, specifier, known_paths),
        Language::Rust => resolve_rust_import(file, specifier, known_paths),
        _ => None,
    }
}

fn resolve_js_ts_import(file: &ScannedFile, spec: &str, known: &HashSet<String>) -> Option<String> {
    if !spec.starts_with("./") && !spec.starts_with("../") {
        return None;
    }

    let base_dir = if file.directory.is_empty() {
        Path::new("")
    } else {
        Path::new(&file.directory)
    };

    let normalized = normalize_posix_path(&base_dir.join(spec));
    let extensions = ["", ".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs"];

    for ext in extensions {
        let candidate = format!("{normalized}{ext}");
        if known.contains(&candidate) {
            return Some(candidate);
        }
    }

    // Handle `.js` import pointing to `.ts` source (NodeNext ESM convention)
    if let Some(stem) = normalized.strip_suffix(".js") {
        for ext in [".ts", ".tsx"] {
            let candidate = format!("{stem}{ext}");
            if known.contains(&candidate) {
                return Some(candidate);
            }
        }
    }

    for idx in ["index.ts", "index.tsx", "index.js", "index.jsx"] {
        let candidate = format!("{normalized}/{idx}");
        if known.contains(&candidate) {
            return Some(candidate);
        }
    }

    None
}

fn resolve_python_import(file: &ScannedFile, spec: &str, known: &HashSet<String>) -> Option<String> {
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
            dir_parts.pop();
        }
        let prefix = dir_parts.join("/");
        let base = if prefix.is_empty() {
            module_path
        } else if module_path.is_empty() {
            prefix
        } else {
            format!("{prefix}/{module_path}")
        };
        let file_cand = format!("{base}.py");
        if known.contains(&file_cand) {
            return Some(file_cand);
        }
        let init_cand = format!("{base}/__init__.py");
        if known.contains(&init_cand) {
            return Some(init_cand);
        }
    } else if !module_path.is_empty() {
        let suffix = format!("{module_path}.py");
        if known.contains(&suffix) {
            return Some(suffix);
        }
        let ends_with = format!("/{suffix}");
        return known.iter().find(|p| p.ends_with(&ends_with)).cloned();
    }

    None
}

fn resolve_rust_import(file: &ScannedFile, spec: &str, known: &HashSet<String>) -> Option<String> {
    if let Some(mod_name) = spec.strip_prefix("mod::") {
        let prefix = if file.directory.is_empty() {
            String::new()
        } else {
            format!("{}/", file.directory)
        };
        for cand in [
            format!("{prefix}{mod_name}.rs"),
            format!("{prefix}{mod_name}/mod.rs"),
        ] {
            if known.contains(&cand) {
                return Some(cand);
            }
        }
    }

    if let Some(crate_path) = spec.strip_prefix("crate::") {
        let first_seg = crate_path.split("::").next().unwrap_or("");
        if !first_seg.is_empty() {
            // Look for matching `<dir>/src/<first_seg>.rs` or `src/<first_seg>.rs`
            let pattern = format!("src/{first_seg}.rs");
            if known.contains(&pattern) {
                return Some(pattern);
            }
            let suffix = format!("/{pattern}");
            if let Some(found) = known.iter().find(|p| p.ends_with(&suffix)) {
                return Some(found.clone());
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
                } else if t.is_empty() && !collected.is_empty() {
                    break;
                } else if !t.starts_with("//") {
                    break;
                }
            }
        }
        Language::Python => {
            let mut in_doc = false;
            for line in lines.iter().take(12) {
                let t = line.trim();
                if !in_doc {
                    if let Some(rest) = t.strip_prefix("\"\"\"").or_else(|| t.strip_prefix("'''")) {
                        let cleaned = rest.trim_end_matches("\"\"\"").trim_end_matches("'''").trim();
                        if !cleaned.is_empty() {
                            collected.push_str(cleaned);
                            collected.push(' ');
                        }
                        if rest.ends_with("\"\"\"") || rest.ends_with("'''") {
                            break;
                        }
                        in_doc = true;
                    } else if !t.is_empty() && !t.starts_with('#') {
                        break;
                    }
                } else {
                    if t.ends_with("\"\"\"") || t.ends_with("'''") {
                        collected.push_str(t.trim_end_matches("\"\"\"").trim_end_matches("'''").trim());
                        break;
                    }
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
                        let cleaned = rest.trim_end_matches("*/").trim();
                        if !cleaned.is_empty() {
                            collected.push_str(cleaned);
                            collected.push(' ');
                        }
                        if rest.ends_with("*/") {
                            break;
                        }
                        in_jsdoc = true;
                    } else if !t.is_empty() {
                        break;
                    }
                } else {
                    if t.contains("*/") {
                        let cleaned = t.split("*/").next().unwrap_or("").trim_start_matches('*').trim();
                        if !cleaned.is_empty() {
                            collected.push_str(cleaned);
                        }
                        break;
                    }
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

/// Breaks a file open into its AST symbols and intra-file call edges.
pub fn explode_file_symbols(root: &Path, file_path: &str) -> Result<ExplodeResult, GraphError> {
    let full = root.join(file_path);
    let language = match Path::new(file_path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "ts" | "mts" => Language::TypeScript,
        "tsx" => Language::Tsx,
        "js" | "mjs" => Language::JavaScript,
        "jsx" => Language::Jsx,
        "py" => Language::Python,
        "rs" => Language::Rust,
        _ => Language::Other,
    };

    let parsed = parse_file(&full, language).unwrap_or_default();
    let source = std::fs::read_to_string(&full).unwrap_or_default();
    let lines: Vec<&str> = source.lines().collect();

    let sym_names: Vec<String> = parsed.symbols.iter().map(|s| s.name.clone()).collect();
    let mut seen: HashSet<(String, String)> = HashSet::new();
    let mut edges: Vec<SymbolEdge> = Vec::new();

    for sym in &parsed.symbols {
        let start = sym.start_line.saturating_sub(1) as usize;
        let end = (sym.end_line as usize).min(lines.len());
        for (offset, line) in lines[start..end].iter().enumerate() {
            let line_no = (start + offset + 1) as u32;
            for target in &sym_names {
                if target == &sym.name || target.len() < 2 {
                    continue;
                }
                let call_pattern = format!("{target}(");
                if line.contains(&call_pattern) && seen.insert((sym.name.clone(), target.clone())) {
                    edges.push(SymbolEdge {
                        from_symbol: sym.name.clone(),
                        to_symbol: target.clone(),
                        line: line_no,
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

fn read_preview_lines(path: &Path, max_lines: usize, max_chars: usize) -> Vec<String> {
    let Ok(content) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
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

fn normalize_posix_path(path: &Path) -> String {
    let mut parts: Vec<String> = Vec::new();
    for comp in path.components() {
        match comp {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                parts.pop();
            }
            std::path::Component::Normal(s) => {
                parts.push(s.to_string_lossy().into_owned());
            }
            _ => {}
        }
    }
    parts.join("/")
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

        // TS chain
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

        // Python chain
        write_file(
            root,
            "backend/routes.py",
            "from .service import save_order\ndef handle(): return save_order()\n",
        );
        write_file(
            root,
            "backend/service.py",
            "def save_order(): pass\n",
        );

        // Rust chain
        write_file(
            root,
            "rust_svc/src/main.rs",
            "mod controller;\nfn main() {}\n",
        );
        write_file(
            root,
            "rust_svc/src/controller.rs",
            "pub fn create() {}\n",
        );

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
    fn detects_import_cycles_and_blast_radius() {
        let dir = tempdir().unwrap();
        let root = dir.path();

        write_file(root, "src/a.ts", "import { b } from './b';\nexport const a = b;\n");
        write_file(root, "src/b.ts", "import { a } from './a';\nexport const b = a;\n");
        write_file(root, "src/ui/Page.tsx", "import { a } from '../a';\nexport function Page() { return a; }\n");

        let graph = build_repository_graph(root, false).unwrap();
        let a_node = graph.nodes.iter().find(|n| n.file.name == "a.ts").unwrap();
        let b_node = graph.nodes.iter().find(|n| n.file.name == "b.ts").unwrap();
        assert!(a_node.in_cycle);
        assert!(b_node.in_cycle);
        assert!(graph.edges.iter().any(|e| e.is_cycle_edge));

        let blast = trace_blast_radius(root, "src/b.ts", false).unwrap();
        let paths: Vec<&str> = blast.steps.iter().map(|s| s.file_path.as_str()).collect();
        assert!(paths.contains(&"src/a.ts"));
        assert!(paths.contains(&"src/ui/Page.tsx"));
        assert_eq!(blast.summary.ui_components, 1);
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
