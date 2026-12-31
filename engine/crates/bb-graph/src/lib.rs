use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use bb_parser::{parse_source, parse_source_with_call_sites, ParsedFile};
use bb_protocol::{
    BlastRadiusResult, BlastRadiusSummary, EdgeKind, ExplodeResult, FileCategory, GraphEdge,
    GraphNode, GraphResult, GraphStats, HttpEndpoint, Language, ScannedFile, SymbolEdge,
    TraceResult, TraceStep,
};
use bb_routes::{
    extract_source_routes_with_clients, match_async_and_db_edges, match_route_edges, ClientHttpCall,
};
use bb_scanner::{
    detect_frameworks, merge_route_frameworks, normalize_canonical_path, scan_repository,
    scan_single_file, strip_bom, ArchitectureRule, BlackboxConfig, ScanError, MAX_LINE_COUNT_BYTES,
};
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
    let rust_crates = discover_rust_crates(&root_path, &path_set);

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
            rule_violation_count: 0,
            cochange_count: 0,
            hotspot_score: 0,
            is_hub: false,
            is_unreferenced: false,
            churn_count: 0,
            git_status: None,
            summary,
        });
        node_indices.insert(af.file.relative_path.clone(), idx);
    }

    let mut import_edge_idx: HashMap<(String, String), usize> = HashMap::new();
    let mut seen_route_edges: HashSet<(String, String, String)> = HashSet::new();
    let mut edges: Vec<GraphEdge> = Vec::new();
    let py_index = build_python_suffix_index(&sorted_paths);

    for af in &analyzed_files {
        let Some(&src_idx) = node_indices.get(&af.file.relative_path) else {
            continue;
        };

        for raw in &af.parsed.imports {
            if let Some(target_path) = resolve_import(
                &af.file,
                &raw.specifier,
                &path_set,
                &py_index,
                &ts_configs,
                &js_packages,
                &rust_crates,
            ) {
                if target_path == af.file.relative_path {
                    continue;
                }
                let key = (af.file.relative_path.clone(), target_path.clone());
                if let Some(&existing_i) = import_edge_idx.get(&key) {
                    // Upgrade an existing type-only edge if a runtime import also exists
                    if edges[existing_i].is_type_only && !raw.is_type_only {
                        edges[existing_i].is_type_only = false;
                        edges[existing_i].line = raw.line;
                        edges[existing_i].label = raw.specifier.clone();
                    }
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
                        is_rule_violation: false,
                        rule_violation: None,
                    };
                    graph.add_edge(src_idx, dst_idx, edge.clone());
                    graph[src_idx].outgoing_count += 1;
                    graph[dst_idx].incoming_count += 1;
                    import_edge_idx.insert(key, edges.len());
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

    // Add async queue/event/WebSocket and DB schema access edges
    let async_db_inputs: Vec<(String, String, bool)> = analyzed_files
        .iter()
        .map(|af| {
            let is_schema = af.file.category == FileCategory::DataOrSchema
                || af.file.language == Language::Sql
                || af.file.relative_path.ends_with(".prisma");
            (af.file.relative_path.clone(), af.preview_lines.join("\n"), is_schema)
        })
        .collect();
    for edge in match_async_and_db_edges(&async_db_inputs) {
        if !seen_route_edges.insert((edge.source.clone(), edge.target.clone(), edge.label.clone())) {
            continue;
        }
        if let (Some(&src_idx), Some(&dst_idx)) = (
            node_indices.get(&edge.source),
            node_indices.get(&edge.target),
        ) {
            graph.add_edge(src_idx, dst_idx, edge.clone());
            graph[src_idx].outgoing_count += 1;
            graph[dst_idx].incoming_count += 1;
            edges.push(edge);
        }
    }

    // Git status, 30-day commit churn, and temporal co-change coupling in parallel (single git log)
    let git_prefix = read_git_prefix(&root_path);
    let direct_pairs: HashSet<(String, String)> = edges
        .iter()
        .filter(|e| e.kind != EdgeKind::Cochange)
        .map(|e| canonical_pair(&e.source, &e.target))
        .collect();
    let (git_status_map, (git_churn_map, cochange_edges)) = rayon::join(
        || read_git_status(&root_path, &git_prefix),
        || read_git_churn_and_cochanges(&root_path, &git_prefix, &path_set, &direct_pairs),
    );
    let cochange_pairs = cochange_edges.len() as u32;
    edges.extend(cochange_edges);

    for weight in graph.node_weights_mut() {
        let rel = &weight.file.relative_path;
        weight.git_status = git_status_map.get(rel).cloned();
        weight.churn_count = git_churn_map.get(rel).copied().unwrap_or(0);
    }

    // Move nodes out of DiGraph instead of cloning every preview_lines buffer
    let (raw_nodes, _) = graph.into_nodes_edges();
    let nodes: Vec<GraphNode> = raw_nodes.into_iter().map(|n| n.weight).collect();
    let stats = GraphStats {
        total_nodes: nodes.len() as u32,
        hidden_files: scan.stats.hidden_files,
        total_edges: edges.len() as u32,
        total_symbols,
        rule_violations: 0,
        cochange_pairs,
        health_score: 100,
        scan_duration_ms: scan.stats.scan_duration_ms,
        parse_duration_ms,
    };

    let mut frameworks = detect_frameworks(&root_path);
    merge_route_frameworks(&mut frameworks, &all_backend_routes);

    let mut result = GraphResult {
        root_path: scan.root_path,
        nodes,
        edges,
        routes: all_backend_routes,
        frameworks,
        stats,
        warnings: scan.warnings,
    };
    // Single authoritative pass computes SCC cycles, backwards layering, rule violations, hotspots & health
    recompute_graph_metrics_with_rules(&mut result, &config.rules);
    Ok(result)
}

/// Incrementally updates a single file inside a cached `GraphResult`, recomputing edges touching it,
/// routes, SCC cycles, backwards layering edges, and summary stats without rescanning the repo.
pub fn update_file_in_graph(
    graph: &mut GraphResult,
    root: &Path,
    file_path: &str,
    include_hidden: bool,
) -> Result<(), GraphError> {
    let rel = file_path.replace('\\', "/");
    let Some(scanned) = scan_single_file(root, &rel, include_hidden) else {
        remove_file_from_graph(graph, &rel);
        return Ok(());
    };
    let root_path = PathBuf::from(&graph.root_path);
    let config = BlackboxConfig::load_from_root(&root_path);
    let extra_clients = &config.api_client_names;

    let full_path = root_path.join(&scanned.relative_path);
    let source = read_text_capped(&full_path, MAX_LINE_COUNT_BYTES).unwrap_or_default();
    let parsed = parse_source(&source, scanned.language, &scanned.relative_path).unwrap_or_default();
    let route_info = extract_source_routes_with_clients(&source, &scanned, extra_clients);
    let preview_lines = build_preview_lines(&source, 10_000, 140);

    let is_non_prod = matches!(
        scanned.category,
        FileCategory::Test | FileCategory::Config | FileCategory::Docs | FileCategory::Generated
    );
    let mut enriched_file = scanned.clone();
    if !is_non_prod {
        if !route_info.backend_routes.is_empty() {
            enriched_file.category = FileCategory::RouteOrRouter;
        } else if !route_info.client_calls.is_empty()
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
    let summary = extract_file_summary(&preview_lines, enriched_file.language);

    let new_node = GraphNode {
        file: enriched_file,
        symbols: parsed.symbols.clone(),
        imports: parsed.imports.iter().map(|i| i.specifier.clone()).collect(),
        preview_lines,
        outgoing_count: 0,
        incoming_count: 0,
        in_cycle: false,
        backwards_count: 0,
        rule_violation_count: 0,
        cochange_count: 0,
        hotspot_score: 0,
        is_hub: false,
        is_unreferenced: false,
        churn_count: 0,
        git_status: Some("M".to_string()),
        summary,
    };

    if let Some(existing) = graph
        .nodes
        .iter_mut()
        .find(|n| n.file.relative_path == scanned.relative_path)
    {
        let prev_churn = existing.churn_count;
        *existing = new_node;
        existing.churn_count = prev_churn;
    } else {
        graph.nodes.push(new_node);
    }

    graph
        .routes
        .retain(|r| r.file_path != scanned.relative_path);
    if !is_non_prod {
        graph.routes.extend(route_info.backend_routes.clone());
    }

    // Remove old import & route edges originating from this file and re-resolve them;
    // preserve undirected Cochange edges and recompute framework detections from routes.
    graph.edges.retain(|e| {
        if e.kind == EdgeKind::Cochange {
            return true;
        }
        !(e.source == scanned.relative_path
            || (e.kind == EdgeKind::RouteCall && e.target == scanned.relative_path))
    });

    let path_set: HashSet<String> = graph
        .nodes
        .iter()
        .map(|n| n.file.relative_path.clone())
        .collect();
    let mut sorted_paths: Vec<&str> = path_set.iter().map(|s| s.as_str()).collect();
    sorted_paths.sort_unstable();
    let py_index = build_python_suffix_index(&sorted_paths);
    let ts_configs = load_ts_configs(&root_path);
    let js_packages = load_js_workspace_packages(&root_path, &path_set);
    let rust_crates = discover_rust_crates(&root_path, &path_set);

    let mut import_edge_idx: HashMap<String, usize> = HashMap::new();
    for raw in &parsed.imports {
        if let Some(target_path) = resolve_import(
            &scanned,
            &raw.specifier,
            &path_set,
            &py_index,
            &ts_configs,
            &js_packages,
            &rust_crates,
        ) {
            if target_path == scanned.relative_path {
                continue;
            }
            if let Some(&idx) = import_edge_idx.get(&target_path) {
                if graph.edges[idx].is_type_only && !raw.is_type_only {
                    graph.edges[idx].is_type_only = false;
                    graph.edges[idx].line = raw.line;
                    graph.edges[idx].label = raw.specifier.clone();
                }
                continue;
            }
            import_edge_idx.insert(target_path.clone(), graph.edges.len());
            graph.edges.push(GraphEdge {
                source: scanned.relative_path.clone(),
                target: target_path,
                kind: EdgeKind::Import,
                label: raw.specifier.clone(),
                line: raw.line,
                target_line: None,
                is_type_only: raw.is_type_only,
                is_cycle_edge: false,
                is_backwards_edge: false,
                is_rule_violation: false,
                rule_violation: None,
            });
        }
    }

    if !is_non_prod {
        let mut seen_routes: HashSet<(String, String, String)> = graph
            .edges
            .iter()
            .filter(|e| e.kind == EdgeKind::RouteCall)
            .map(|e| (e.source.clone(), e.target.clone(), e.label.clone()))
            .collect();
        for edge in match_route_edges(&route_info.client_calls, &graph.routes) {
            if seen_routes.insert((edge.source.clone(), edge.target.clone(), edge.label.clone())) {
                graph.edges.push(edge);
            }
        }
        // Also rematch existing client files targeting this file's updated backend routes
        if !route_info.backend_routes.is_empty() {
            let other_calls: Vec<ClientHttpCall> = graph
                .nodes
                .iter()
                .filter(|n| n.file.relative_path != scanned.relative_path)
                .filter(|n| {
                    !matches!(
                        n.file.category,
                        FileCategory::Test
                            | FileCategory::Config
                            | FileCategory::Docs
                            | FileCategory::Generated
                    )
                })
                .flat_map(|n| {
                    let src = read_text_capped(
                        &root_path.join(&n.file.relative_path),
                        MAX_LINE_COUNT_BYTES,
                    )
                    .unwrap_or_default();
                    extract_source_routes_with_clients(&src, &n.file, extra_clients).client_calls
                })
                .collect();
            for edge in match_route_edges(&other_calls, &route_info.backend_routes) {
                if seen_routes.insert((edge.source.clone(), edge.target.clone(), edge.label.clone()))
                {
                    graph.edges.push(edge);
                }
            }
        }
    }

    bb_scanner::merge_route_frameworks(&mut graph.frameworks, &graph.routes);
    recompute_graph_metrics(graph);
    Ok(())
}

/// Removes a deleted or excluded file from a cached `GraphResult` and refreshes health metrics.
pub fn remove_file_from_graph(graph: &mut GraphResult, file_path: &str) {
    let rel = file_path.replace('\\', "/");
    graph.nodes.retain(|n| n.file.relative_path != rel);
    graph
        .edges
        .retain(|e| e.source != rel && e.target != rel);
    graph.routes.retain(|r| r.file_path != rel);
    recompute_graph_metrics(graph);
}

fn recompute_graph_metrics(graph: &mut GraphResult) {
    let config = BlackboxConfig::load_from_root(Path::new(&graph.root_path));
    recompute_graph_metrics_with_rules(graph, &config.rules);
}

fn recompute_graph_metrics_with_rules(graph: &mut GraphResult, rules: &[ArchitectureRule]) {
    let mut idx_by_path: HashMap<String, usize> = HashMap::new();
    for (i, n) in graph.nodes.iter_mut().enumerate() {
        n.incoming_count = 0;
        n.outgoing_count = 0;
        n.in_cycle = false;
        n.backwards_count = 0;
        n.rule_violation_count = 0;
        n.cochange_count = 0;
        idx_by_path.insert(n.file.relative_path.clone(), i);
    }

    let mut rt_graph: DiGraph<String, ()> = DiGraph::new();
    let mut rt_idx: HashMap<String, NodeIndex> = HashMap::new();
    for n in &graph.nodes {
        let ni = rt_graph.add_node(n.file.relative_path.clone());
        rt_idx.insert(n.file.relative_path.clone(), ni);
    }

    let mut cochange_pairs = 0u32;
    for e in &mut graph.edges {
        e.is_cycle_edge = false;
        e.is_backwards_edge = false;
        e.is_rule_violation = false;
        e.rule_violation = None;
        if e.kind == EdgeKind::Cochange {
            cochange_pairs += 1;
            if let Some(&si) = idx_by_path.get(&e.source) {
                graph.nodes[si].cochange_count += 1;
            }
            if let Some(&di) = idx_by_path.get(&e.target) {
                graph.nodes[di].cochange_count += 1;
            }
            continue;
        }
        if let Some(&si) = idx_by_path.get(&e.source) {
            graph.nodes[si].outgoing_count += 1;
        }
        if let Some(&di) = idx_by_path.get(&e.target) {
            graph.nodes[di].incoming_count += 1;
        }
        if !e.is_type_only {
            if let (Some(&s), Some(&t)) = (rt_idx.get(&e.source), rt_idx.get(&e.target)) {
                rt_graph.add_edge(s, t, ());
            }
        }
    }

    let mut scc_id: HashMap<String, usize> = HashMap::new();
    for (sid, scc) in tarjan_scc(&rt_graph).into_iter().enumerate() {
        if scc.len() > 1 {
            for ni in scc {
                let p = rt_graph[ni].clone();
                scc_id.insert(p.clone(), sid);
                if let Some(&idx) = idx_by_path.get(&p) {
                    graph.nodes[idx].in_cycle = true;
                }
            }
        }
    }

    let mut rule_violations = 0u32;
    let mut backwards_total = 0u32;
    for e in &mut graph.edges {
        if e.kind == EdgeKind::Cochange {
            continue;
        }
        if let Some(rule_label) = check_rule_violation(&e.source, &e.target, rules) {
            e.is_rule_violation = true;
            e.rule_violation = Some(rule_label);
            rule_violations += 1;
            if let Some(&si) = idx_by_path.get(&e.source) {
                graph.nodes[si].rule_violation_count += 1;
            }
        }
        if e.is_type_only {
            continue;
        }
        if let (Some(a), Some(b)) = (scc_id.get(&e.source), scc_id.get(&e.target)) {
            if a == b {
                e.is_cycle_edge = true;
            }
        }
        if let (Some(&si), Some(&di)) = (idx_by_path.get(&e.source), idx_by_path.get(&e.target)) {
            if let (Some(sr), Some(dr)) = (
                layer_rank(graph.nodes[si].file.category),
                layer_rank(graph.nodes[di].file.category),
            ) {
                if sr > dr {
                    e.is_backwards_edge = true;
                    backwards_total += 1;
                    graph.nodes[si].backwards_count += 1;
                }
            }
        }
    }

    let mut total_symbols = 0u32;
    let mut cycle_nodes = 0u32;
    let mut unused_nodes = 0u32;
    for n in &mut graph.nodes {
        total_symbols += n.symbols.len() as u32;
        if n.in_cycle {
            cycle_nodes += 1;
        }
        n.is_hub = n.incoming_count >= 8;
        n.is_unreferenced = n.incoming_count == 0
            && !is_migration_file(&n.file.relative_path)
            && !matches!(
                n.file.category,
                FileCategory::UiComponent
                    | FileCategory::PageOrEntry
                    | FileCategory::RouteOrRouter
                    | FileCategory::Config
                    | FileCategory::Test
                    | FileCategory::Docs
            );
        if n.is_unreferenced {
            unused_nodes += 1;
        }
        n.hotspot_score = compute_hotspot_score(n);
    }

    let health_score = compute_health_score(
        graph.nodes.len() as u32,
        cycle_nodes,
        backwards_total,
        rule_violations,
        unused_nodes,
    );

    graph.stats.total_nodes = graph.nodes.len() as u32;
    graph.stats.total_edges = graph.edges.len() as u32;
    graph.stats.total_symbols = total_symbols;
    graph.stats.rule_violations = rule_violations;
    graph.stats.cochange_pairs = cochange_pairs;
    graph.stats.health_score = health_score;
}

fn is_migration_file(relative_path: &str) -> bool {
    let lower = relative_path.to_lowercase();
    let base = lower.rsplit('/').next().unwrap_or(&lower);
    lower.starts_with("migrations/")
        || lower.contains("/migrations/")
        || lower.starts_with("migrate/")
        || lower.contains("/migrate/")
        || lower.contains("/alembic/versions/")
        || lower.starts_with("alembic/versions/")
        || (lower.ends_with(".sql") && base.contains("migration"))
        || base.ends_with(".migration.ts")
        || base.ends_with(".migration.js")
}

fn canonical_pair(a: &str, b: &str) -> (String, String) {
    if a <= b {
        (a.to_string(), b.to_string())
    } else {
        (b.to_string(), a.to_string())
    }
}

fn compute_hotspot_score(node: &GraphNode) -> u32 {
    let churn_pts = (node.churn_count.min(10) as f32) * 4.5; // up to 45
    let size_pts = ((node.file.line_count as f32 / 600.0).min(1.0)) * 20.0; // up to 20
    let sym_pts = ((node.symbols.len() as f32 / 25.0).min(1.0)) * 10.0; // up to 10
    let coupling_pts = ((node.outgoing_count as f32 / 15.0).min(1.0)) * 10.0; // up to 10
    let penalty = (if node.in_cycle { 10.0 } else { 0.0 })
        + (node.backwards_count.min(3) as f32) * 3.0
        + (node.rule_violation_count.min(3) as f32) * 5.0;
    (churn_pts + size_pts + sym_pts + coupling_pts + penalty)
        .round()
        .clamp(0.0, 100.0) as u32
}

fn compute_health_score(
    total_nodes: u32,
    cycle_nodes: u32,
    backwards_edges: u32,
    rule_violations: u32,
    unused_nodes: u32,
) -> u32 {
    if total_nodes == 0 {
        return 100;
    }
    let cycle_penalty = (cycle_nodes as f32 * 4.0).min(30.0);
    let backwards_penalty = (backwards_edges as f32 * 3.0).min(20.0);
    let rule_penalty = (rule_violations as f32 * 6.0).min(30.0);
    let unused_ratio = (unused_nodes as f32) / (total_nodes as f32);
    let unused_penalty = (unused_ratio * 25.0).min(20.0);
    (100.0 - cycle_penalty - backwards_penalty - rule_penalty - unused_penalty)
        .round()
        .clamp(0.0, 100.0) as u32
}

fn check_rule_violation(source: &str, target: &str, rules: &[ArchitectureRule]) -> Option<String> {
    for rule in rules {
        if matches_glob(&rule.from, source) && matches_glob(&rule.to, target) {
            if let Some(name) = rule.name.as_deref().filter(|s| !s.trim().is_empty()) {
                return Some(name.trim().to_string());
            }
            return Some(format!("{} -> {}", rule.from, rule.to));
        }
    }
    None
}

/// Simple case-insensitive glob matcher supporting `**`, `/**/` zero-directory semantics, `*`, and `?` on POSIX paths.
fn matches_glob(pattern: &str, path: &str) -> bool {
    let p = pattern.replace('\\', "/").to_lowercase();
    let s = path.replace('\\', "/").to_lowercase();
    let s_chars: Vec<char> = s.chars().collect();
    if glob_match_dp(&p.chars().collect::<Vec<char>>(), &s_chars) {
        return true;
    }
    // Support standard `/**/` matching zero directories (e.g. `src/**/*.ts` matches `src/index.ts`)
    if p.contains("/**/") {
        let collapsed = p.replace("/**/", "/");
        if glob_match_dp(&collapsed.chars().collect::<Vec<char>>(), &s_chars) {
            return true;
        }
    }
    false
}

fn glob_match_dp(p: &[char], s: &[char]) -> bool {
    let (m, n) = (p.len(), s.len());
    let mut prev = vec![false; n + 1];
    let mut curr = vec![false; n + 1];
    prev[0] = true;
    for i in 1..=m {
        let is_double_star = p[i - 1] == '*' && i >= 2 && p[i - 2] == '*';
        curr[0] = p[i - 1] == '*' && prev[0];
        for j in 1..=n {
            curr[j] = if is_double_star {
                prev[j] || curr[j - 1]
            } else if p[i - 1] == '*' {
                prev[j] || (s[j - 1] != '/' && curr[j - 1])
            } else if p[i - 1] == '?' || p[i - 1] == s[j - 1] {
                prev[j - 1]
            } else {
                false
            };
        }
        std::mem::swap(&mut prev, &mut curr);
    }
    prev[n]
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
        // Cochange edges are undirected historical git correlations, not runtime dependencies
        if edge.kind == EdgeKind::Cochange {
            continue;
        }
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
        // Cochange edges are undirected historical git correlations, not runtime dependencies
        if edge.kind == EdgeKind::Cochange {
            continue;
        }
        incoming.entry(edge.target.clone()).or_default().push(edge);
    }

    let mut steps: Vec<TraceStep> = Vec::new();
    let mut visited: HashSet<String> = HashSet::new();
    // Track expanded (router_path, child_path) pairs so shared routers can still
    // trace callers for additional controllers that reach them later.
    let mut expanded_router_children: HashSet<(String, Option<String>)> = HashSet::new();
    let mut queue: VecDeque<(String, Option<&GraphEdge>, Option<String>)> = VecDeque::new();
    let mut summary = BlastRadiusSummary::default();
    let mut total_reachable: u32 = 0;

    if node_map.contains_key(target_path) {
        visited.insert(target_path.to_string());
        queue.push_back((target_path.to_string(), None, None));
    }

    let mut counted: HashSet<String> = HashSet::new();
    while let Some((current, via_edge, from_child)) = queue.pop_front() {
        let Some(node) = node_map.get(&current) else {
            continue;
        };

        if counted.insert(current.clone()) {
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
                let src_is_router = node_map
                    .get(&edge.source)
                    .is_some_and(|n| n.file.category == FileCategory::RouteOrRouter);
                if src_is_router {
                    let key = (edge.source.clone(), Some(current.clone()));
                    if expanded_router_children.insert(key) {
                        visited.insert(edge.source.clone());
                        queue.push_back((edge.source.clone(), Some(edge), Some(current.clone())));
                    }
                } else if visited.insert(edge.source.clone()) {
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
    m.as_str()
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

fn has_git_ancestor(root: &Path) -> bool {
    let mut curr = Some(root);
    while let Some(dir) = curr {
        if dir.join(".git").exists() {
            return true;
        }
        curr = dir.parent();
    }
    false
}

fn run_git_with_timeout(root: &Path, args: &[&str], timeout: Duration) -> Option<String> {
    if !has_git_ancestor(root) {
        return None;
    }
    let mut cmd = Command::new("git");
    cmd.args(args)
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }

    let mut child = cmd.spawn().ok()?;
    let mut stdout_pipe = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout_pipe.read_to_end(&mut buf);
        buf
    });

    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let bytes = reader.join().ok()?;
                if status.success() {
                    return Some(String::from_utf8_lossy(&bytes).into_owned());
                }
                return None;
            }
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            Err(_) => return None,
        }
    }
}

fn read_git_prefix(root: &Path) -> String {
    let Some(out) = run_git_with_timeout(
        root,
        &["rev-parse", "--show-prefix"],
        Duration::from_secs(3),
    ) else {
        return String::new();
    };
    out.trim().replace('\\', "/")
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
    let Some(text) = run_git_with_timeout(
        root,
        &["-c", "core.quotePath=false", "status", "--porcelain", "-uall"],
        Duration::from_secs(5),
    ) else {
        return map;
    };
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

const MAX_COCHANGE_COMMITS: usize = 250;
const MAX_FILES_PER_COMMIT: usize = 20;
const MIN_COCHANGE_COUNT: u32 = 2;
const MAX_COCHANGE_EDGES: usize = 60;

/// Single `git log` pass extracting both 30-day per-file commit churn and temporal co-change pairs.
fn read_git_churn_and_cochanges(
    root: &Path,
    git_prefix: &str,
    known_paths: &HashSet<String>,
    direct_pairs: &HashSet<(String, String)>,
) -> (HashMap<String, u32>, Vec<GraphEdge>) {
    let mut churn_map: HashMap<String, u32> = HashMap::new();
    let Some(text) = run_git_with_timeout(
        root,
        &[
            "-c",
            "core.quotePath=false",
            "log",
            "--name-only",
            "--since=30 days ago",
            "--pretty=format:___BB_COMMIT___",
        ],
        Duration::from_secs(5),
    ) else {
        return (churn_map, Vec::new());
    };

    let mut pair_counts: HashMap<(String, String), u32> = HashMap::new();
    let mut commits_seen = 0usize;

    for block in text.split("___BB_COMMIT___") {
        let mut files: Vec<String> = Vec::new();
        for raw in block.lines() {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Some(rel) = strip_git_prefix(trimmed, git_prefix) {
                *churn_map.entry(rel.clone()).or_insert(0) += 1;
                if commits_seen < MAX_COCHANGE_COMMITS && known_paths.contains(&rel) {
                    files.push(rel);
                }
            }
        }
        if commits_seen >= MAX_COCHANGE_COMMITS {
            continue;
        }
        files.sort();
        files.dedup();
        if files.len() < 2 || files.len() > MAX_FILES_PER_COMMIT {
            continue;
        }
        commits_seen += 1;
        for i in 0..files.len() {
            for j in (i + 1)..files.len() {
                let pair = canonical_pair(&files[i], &files[j]);
                if direct_pairs.contains(&pair) {
                    continue;
                }
                *pair_counts.entry(pair).or_insert(0) += 1;
            }
        }
    }

    let mut ranked: Vec<((String, String), u32)> = pair_counts
        .into_iter()
        .filter(|(_, count)| *count >= MIN_COCHANGE_COUNT)
        .collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    ranked.truncate(MAX_COCHANGE_EDGES);

    let edges = ranked
        .into_iter()
        .map(|((source, target), count)| GraphEdge {
            source,
            target,
            kind: EdgeKind::Cochange,
            label: format!("co-change ({count}x)"),
            line: 0,
            target_line: None,
            is_type_only: false,
            is_cycle_edge: false,
            is_backwards_edge: false,
            is_rule_violation: false,
            rule_violation: None,
        })
        .collect();
    (churn_map, edges)
}

/// Strips JSONC line (`//`) and block (`/* */`) comments plus trailing commas while preserving strings.
fn strip_jsonc(input: &str) -> String {
    let input = strip_bom(input);
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(chars.len());
    let mut i = 0;
    let mut in_str = false;
    while i < chars.len() {
        let c = chars[i];
        if in_str {
            out.push(c);
            if c == '\\' && i + 1 < chars.len() {
                i += 1;
                out.push(chars[i]);
            } else if c == '"' {
                in_str = false;
            }
            i += 1;
            continue;
        }
        if c == '"' {
            in_str = true;
            out.push(c);
            i += 1;
            continue;
        }
        if c == '/' && i + 1 < chars.len() && chars[i + 1] == '/' {
            i += 2;
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if c == '/' && i + 1 < chars.len() && chars[i + 1] == '*' {
            i += 2;
            while i + 1 < chars.len() && !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            i += 2;
            continue;
        }
        out.push(c);
        i += 1;
    }

    // Remove trailing commas before `}` or `]`
    let out_chars: Vec<char> = out.chars().collect();
    let mut cleaned = String::with_capacity(out_chars.len());
    let mut j = 0;
    let mut in_s = false;
    while j < out_chars.len() {
        let c = out_chars[j];
        if in_s {
            cleaned.push(c);
            if c == '\\' && j + 1 < out_chars.len() {
                j += 1;
                cleaned.push(out_chars[j]);
            } else if c == '"' {
                in_s = false;
            }
            j += 1;
            continue;
        }
        if c == '"' {
            in_s = true;
            cleaned.push(c);
            j += 1;
            continue;
        }
        if c == ',' {
            let mut k = j + 1;
            while k < out_chars.len() && out_chars[k].is_whitespace() {
                k += 1;
            }
            if k < out_chars.len() && matches!(out_chars[k], '}' | ']') {
                j += 1;
                continue;
            }
        }
        cleaned.push(c);
        j += 1;
    }
    cleaned
}

fn discover_ts_config_dirs(root: &Path, current: &Path, depth: usize, out: &mut Vec<String>) {
    if depth > 3 {
        return;
    }
    if current.join("tsconfig.json").is_file() || current.join("jsconfig.json").is_file() {
        let rel = current
            .strip_prefix(root)
            .ok()
            .map(|p| {
                p.components()
                    .map(|c| c.as_os_str().to_string_lossy())
                    .collect::<Vec<_>>()
                    .join("/")
            })
            .unwrap_or_default();
        out.push(rel);
    }
    let Ok(entries) = fs::read_dir(current) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if !ft.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if matches!(
            name.as_str(),
            ".git" | "node_modules" | "target" | "dist" | "build" | "out" | ".next" | ".turbo"
        ) {
            continue;
        }
        discover_ts_config_dirs(root, &entry.path(), depth + 1, out);
    }
}

fn read_tsconfig_compiler_options(
    cfg_path: &Path,
    depth: usize,
) -> (Option<String>, Vec<(String, Vec<String>)>) {
    if depth > 4 {
        return (None, Vec::new());
    }
    let Ok(raw) = fs::read_to_string(cfg_path) else {
        return (None, Vec::new());
    };
    let Ok(json) = serde_json::from_str::<serde_json::Value>(&strip_jsonc(&raw)) else {
        return (None, Vec::new());
    };
    let (mut base_url, mut paths) = if let Some(ext) = json.get("extends").and_then(|v| v.as_str()) {
        if ext.starts_with('.') {
            let parent_dir = cfg_path.parent().unwrap_or_else(|| Path::new(""));
            let mut ext_path = parent_dir.join(ext);
            if !ext_path.is_file() {
                ext_path = parent_dir.join(format!("{ext}.json"));
            }
            read_tsconfig_compiler_options(&ext_path, depth + 1)
        } else {
            (None, Vec::new())
        }
    } else {
        (None, Vec::new())
    };

    if let Some(co) = json.get("compilerOptions") {
        if let Some(bu) = co.get("baseUrl").and_then(|v| v.as_str()) {
            base_url = Some(bu.to_string());
        }
        if let Some(pobj) = co.get("paths").and_then(|v| v.as_object()) {
            for (pat, targets) in pobj {
                if let Some(arr) = targets.as_array() {
                    let list: Vec<String> = arr
                        .iter()
                        .filter_map(|v| v.as_str().map(|s| s.to_string()))
                        .collect();
                    if !list.is_empty() {
                        paths.retain(|(p, _)| p != pat);
                        paths.push((pat.clone(), list));
                    }
                }
            }
        }
    }
    (base_url, paths)
}

fn load_ts_configs(root: &Path) -> Vec<TsConfigAlias> {
    let mut dirs = Vec::new();
    discover_ts_config_dirs(root, root, 0, &mut dirs);
    dirs.sort();
    dirs.dedup();
    // Sort longest (most specific) config directories first so nested tsconfig.json takes precedence
    dirs.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));

    let mut configs = Vec::new();
    for rel in dirs {
        let base = if rel.is_empty() {
            root.to_path_buf()
        } else {
            root.join(&rel)
        };
        for name in ["tsconfig.json", "jsconfig.json"] {
            let cfg_path = base.join(name);
            if !cfg_path.is_file() {
                continue;
            }
            let (base_url, paths) = read_tsconfig_compiler_options(&cfg_path, 0);
            if base_url.is_some() || !paths.is_empty() {
                configs.push(TsConfigAlias {
                    dir: rel.clone(),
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
        if let Some(stem) = candidate
            .strip_suffix("/src/index.ts")
            .or_else(|| candidate.strip_suffix("/src/index.tsx"))
            .or_else(|| candidate.strip_suffix("/index.ts"))
            .or_else(|| candidate.strip_suffix("/index.js"))
        {
            let pkg_path = root.join(stem).join("package.json");
            if let Ok(raw) = fs::read_to_string(pkg_path) {
                if let Ok(json) = serde_json::from_str::<serde_json::Value>(strip_bom(&raw)) {
                    if let Some(name) = json.get("name").and_then(|v| v.as_str()) {
                        let resolved = resolve_pkg_entry(&json, stem, known)
                            .unwrap_or_else(|| candidate.clone());
                        map.entry(name.to_string()).or_insert(resolved);
                    }
                }
            }
        }
    }
    map
}

fn resolve_pkg_entry(
    json: &serde_json::Value,
    stem: &str,
    known: &HashSet<String>,
) -> Option<String> {
    let mut candidates = Vec::new();
    if let Some(exports) = json.get("exports") {
        if let Some(s) = exports.as_str() {
            candidates.push(s.to_string());
        } else if let Some(dot) = exports.get(".") {
            if let Some(s) = dot.as_str() {
                candidates.push(s.to_string());
            } else if let Some(obj) = dot.as_object() {
                for key in ["import", "default", "types", "require"] {
                    if let Some(s) = obj.get(key).and_then(|v| v.as_str()) {
                        candidates.push(s.to_string());
                    }
                }
            }
        }
    }
    if let Some(main) = json.get("main").and_then(|v| v.as_str()) {
        candidates.push(main.to_string());
    }
    for rel in candidates {
        let joined = Path::new(stem).join(rel);
        if let Some(norm) = normalize_posix_path_checked(&joined) {
            if let Some(hit) = probe_js_candidates(&norm, known) {
                return Some(hit);
            }
        }
    }
    None
}

fn parse_cargo_crate_name(cargo_toml: &Path) -> Option<String> {
    let raw = fs::read_to_string(cargo_toml).ok()?;
    let mut section = String::new();
    let mut pkg_name = None;
    let mut lib_name = None;
    for line in strip_bom(&raw).lines() {
        let trimmed = line.split('#').next().unwrap_or("").trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            section = trimmed[1..trimmed.len() - 1].trim().to_string();
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            if k.trim() == "name" {
                let val = v.trim().trim_matches(|c| c == '"' || c == '\'');
                if !val.is_empty() {
                    if section == "lib" {
                        lib_name = Some(val.replace('-', "_"));
                    } else if section == "package" {
                        pkg_name = Some(val.replace('-', "_"));
                    }
                }
            }
        }
    }
    lib_name.or(pkg_name)
}

fn discover_rust_crates(root: &Path, known: &HashSet<String>) -> Vec<RustCrateInfo> {
    let mut crates = Vec::new();
    for p in known {
        if let Some(root_dir) = p.strip_suffix("/src/lib.rs") {
            let cargo_path = root.join(root_dir).join("Cargo.toml");
            let name = parse_cargo_crate_name(&cargo_path).unwrap_or_else(|| {
                let crate_dir_name = root_dir.rsplit('/').next().unwrap_or(root_dir);
                crate_dir_name.replace('-', "_")
            });
            crates.push(RustCrateInfo {
                name,
                root_dir: root_dir.to_string(),
                lib_entry: Some(p.clone()),
            });
        } else if p == "src/lib.rs" {
            let name = parse_cargo_crate_name(&root.join("Cargo.toml")).unwrap_or_default();
            crates.push(RustCrateInfo {
                name,
                root_dir: String::new(),
                lib_entry: Some(p.clone()),
            });
        }
    }
    crates.sort_by(|a, b| a.root_dir.cmp(&b.root_dir));
    crates
}

/// Indexes Python files by their trailing module name so unresolved stdlib/third-party
/// imports fail in O(1) instead of scanning all repository paths.
fn build_python_suffix_index<'a>(sorted_paths: &[&'a str]) -> HashMap<&'a str, Vec<&'a str>> {
    let mut index: HashMap<&'a str, Vec<&'a str>> = HashMap::new();
    for &p in sorted_paths {
        if !p.ends_with(".py") {
            continue;
        }
        let key = if let Some(dir) = p.strip_suffix("/__init__.py") {
            dir.rsplit('/').next().unwrap_or(dir)
        } else if let Some(base) = p.rsplit('/').next() {
            base.strip_suffix(".py").unwrap_or(base)
        } else {
            p.strip_suffix(".py").unwrap_or(p)
        };
        if !key.is_empty() {
            index.entry(key).or_default().push(p);
        }
    }
    index
}

fn resolve_import(
    file: &ScannedFile,
    specifier: &str,
    known_paths: &HashSet<String>,
    py_index: &HashMap<&str, Vec<&str>>,
    ts_configs: &[TsConfigAlias],
    js_packages: &HashMap<String, String>,
    rust_crates: &[RustCrateInfo],
) -> Option<String> {
    match file.language {
        Language::TypeScript | Language::Tsx | Language::JavaScript | Language::Jsx | Language::Html => {
            resolve_js_ts_import(file, specifier, known_paths, ts_configs, js_packages)
        }
        Language::Python => resolve_python_import(file, specifier, known_paths, py_index),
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

    // Check tsconfig paths & baseUrl aliases (path-boundary safe, deepest config first)
    for cfg in ts_configs {
        if !cfg.dir.is_empty()
            && file.directory != cfg.dir
            && !file.directory.starts_with(&format!("{}/", cfg.dir))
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
    py_index: &HashMap<&str, Vec<&str>>,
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
        let last_seg = module_path.rsplit('/').next().unwrap_or(&module_path);
        let candidates = py_index.get(last_seg)?;
        let ends_py = format!("/{py_cand}");
        let ends_init = format!("/{init_cand}");
        // Deterministic match over pre-sorted candidate bucket
        return candidates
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

    if let Some(mut rest) = spec.strip_prefix("super::") {
        // In Rust 2018+ layout (`src/foo.rs` + `src/foo/bar.rs`), `super::` from `bar.rs`
        // points to `src/foo/` (its own directory). Only `mod.rs` pops an extra directory.
        let mut cur_dir = file.directory.as_str();
        if file.name == "mod.rs" {
            cur_dir = cur_dir.rsplit_once('/').map(|(p, _)| p).unwrap_or("");
        }
        while let Some(next_rest) = rest.strip_prefix("super::") {
            cur_dir = cur_dir.rsplit_once('/').map(|(p, _)| p).unwrap_or("");
            rest = next_rest;
        }
        let first_seg = rest.split("::").next().unwrap_or("");
        if !first_seg.is_empty() {
            let prefix = if cur_dir.is_empty() {
                String::new()
            } else {
                format!("{cur_dir}/")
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
    let canon_root = normalize_canonical_path(
        fs::canonicalize(root)
            .map_err(|e| GraphError::Io(root.display().to_string(), e.to_string()))?,
    );
    let candidate = canon_root.join(rel);
    let canon_target = normalize_canonical_path(
        fs::canonicalize(&candidate)
            .map_err(|e| GraphError::Io(file_path.to_string(), e.to_string()))?,
    );
    if !canon_target.starts_with(&canon_root) {
        return Err(GraphError::InvalidPath(format!(
            "Path escapes workspace root: {file_path}"
        )));
    }
    Ok(canon_target)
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
    let (parsed, call_sites) = parse_source_with_call_sites(&source, language, file_path).unwrap_or_default();

    // Build lookup from symbol name to matching symbols inside this file
    let mut by_name: HashMap<&str, Vec<&bb_protocol::SymbolInfo>> = HashMap::new();
    for sym in &parsed.symbols {
        if sym.name.len() >= 2 {
            by_name.entry(sym.name.as_str()).or_default().push(sym);
        }
    }

    let mut seen: HashSet<(u32, u32)> = HashSet::new();
    let mut edges: Vec<SymbolEdge> = Vec::new();

    for (callee_name, line_no) in call_sites {
        let Some(targets) = by_name.get(callee_name.as_str()) else {
            continue;
        };
        // Find the innermost enclosing symbol whose body contains this call site
        let caller = parsed
            .symbols
            .iter()
            .filter(|s| line_no >= s.start_line && line_no <= s.end_line)
            .min_by_key(|s| s.end_line.saturating_sub(s.start_line));
        let Some(sym) = caller else {
            continue;
        };
        for target in targets {
            if target.start_line == sym.start_line && target.name == sym.name {
                continue;
            }
            if seen.insert((sym.start_line, target.start_line)) {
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
    let text = fs::read_to_string(path).ok()?;
    Some(strip_bom(&text).to_string())
}

fn build_preview_lines(content: &str, max_lines: usize, max_chars: usize) -> Vec<String> {
    content
        .lines()
        .take(max_lines)
        .map(|line| {
            let has_tab = line.as_bytes().contains(&b'\t');
            if !has_tab && line.len() <= max_chars {
                return line.to_string();
            }
            let expanded = if has_tab {
                line.replace('\t', "  ")
            } else {
                line.to_string()
            };
            if expanded.len() <= max_chars || expanded.chars().count() <= max_chars {
                expanded
            } else {
                expanded.chars().take(max_chars).collect()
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
            rule_violation_count: 0,
            cochange_count: 0,
            hotspot_score: 0,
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
                rule_violation_count: 0,
                cochange_count: 0,
                hotspot_score: 0,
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
                is_rule_violation: false,
                rule_violation: None,
            });
        }
        let graph = GraphResult {
            root_path: "/tmp".to_string(),
            nodes,
            edges,
            routes: Vec::new(),
            frameworks: Vec::new(),
            stats: GraphStats::default(),
            warnings: Vec::new(),
        };
        let blast = trace_blast_radius_from_graph(&graph, &target);
        assert!(blast.truncated);
        assert_eq!(blast.total_reachable, 41);
        assert_eq!(blast.steps.len(), MAX_BLAST_STEPS);
        assert_eq!(blast.summary.total_files, 40);
        assert_eq!(blast.summary.ui_components, 40);
    }

    #[test]
    fn runtime_import_upgrades_type_only_edge() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        write_file(
            root,
            "src/a.ts",
            "import type { User } from './b';\nimport { saveUser } from './b';\nexport const run = saveUser;\n",
        );
        write_file(
            root,
            "src/b.ts",
            "import { run } from './a';\nexport interface User { id: string }\nexport function saveUser() { return run; }\n",
        );

        let graph = build_repository_graph(root, false).unwrap();
        let ab = graph
            .edges
            .iter()
            .find(|e| e.source == "src/a.ts" && e.target == "src/b.ts")
            .unwrap();
        assert!(!ab.is_type_only, "runtime import must upgrade prior type-only edge");
        assert!(ab.is_cycle_edge, "upgraded runtime edge should trigger cycle detection");
    }

    #[test]
    fn reads_cargo_toml_crate_name_and_jsonc_tsconfig() {
        let dir = tempdir().unwrap();
        let root = dir.path();

        write_file(
            root,
            "crates/core-dir/Cargo.toml",
            "[package]\nname = \"actual_core\"\nversion = \"0.1.0\"\n",
        );
        write_file(root, "crates/core-dir/src/lib.rs", "pub fn ping() {}\n");
        write_file(root, "crates/app/src/main.rs", "use actual_core::ping;\nfn main() { ping(); }\n");

        write_file(
            root,
            "apps/web/tsconfig.json",
            "{\n  // comment\n  \"compilerOptions\": {\n    \"baseUrl\": \".\",\n    \"paths\": {\n      \"@/*\": [\"src/*\",],\n    },\n  },\n}\n",
        );
        write_file(root, "apps/web/src/util.ts", "export const ok = true;\n");
        write_file(root, "apps/web/src/index.ts", "import { ok } from '@/util';\nexport { ok };\n");

        let graph = build_repository_graph(root, false).unwrap();
        assert!(graph
            .edges
            .iter()
            .any(|e| e.source == "crates/app/src/main.rs" && e.target == "crates/core-dir/src/lib.rs"));
        assert!(graph
            .edges
            .iter()
            .any(|e| e.source == "apps/web/src/index.ts" && e.target == "apps/web/src/util.ts"));
    }

    #[test]
    fn incrementally_updates_and_removes_single_file() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        write_file(root, "src/a.ts", "export const a = 1;\n");
        write_file(root, "src/b.ts", "export const b = 2;\n");

        let mut graph = build_repository_graph(root, false).unwrap();
        assert_eq!(graph.stats.total_nodes, 2);
        assert_eq!(graph.stats.total_edges, 0);

        write_file(root, "src/a.ts", "import { b } from './b';\nexport const a = b;\n");
        update_file_in_graph(&mut graph, root, "src/a.ts", false).unwrap();
        assert_eq!(graph.stats.total_edges, 1);

        remove_file_from_graph(&mut graph, "src/b.ts");
        assert_eq!(graph.stats.total_nodes, 1);
        assert_eq!(graph.stats.total_edges, 0);
    }

    #[test]
    fn explode_ignores_calls_in_comments_and_strings() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        write_file(
            root,
            "src/sample.ts",
            "export function target() { return 1; }\nexport function caller() {\n  // target()\n  const msg = 'target()';\n  return msg;\n}\n",
        );
        let res = explode_file_symbols(root, "src/sample.ts").unwrap();
        assert!(res.edges.is_empty(), "comment/string mentions must not produce call edges");
    }

    #[test]
    fn migration_files_are_not_marked_unreferenced() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        write_file(root, "db/migrations/001_init.sql", "CREATE TABLE users (id INT PRIMARY KEY);\n");
        write_file(root, "migrations/20260101_add_posts.ts", "export async function up() {}\n");
        write_file(root, "src/unused_helper.ts", "export const orphan = 1;\n");

        let graph = build_repository_graph(root, false).unwrap();
        for rel in ["db/migrations/001_init.sql", "migrations/20260101_add_posts.ts"] {
            if let Some(node) = graph.nodes.iter().find(|n| n.file.relative_path == rel) {
                assert!(!node.is_unreferenced, "{rel} should not be flagged as unreferenced");
            }
        }
        let unused = graph.nodes.iter().find(|n| n.file.relative_path == "src/unused_helper.ts").unwrap();
        assert!(unused.is_unreferenced, "ordinary unimported helper should stay unreferenced");
    }
}
