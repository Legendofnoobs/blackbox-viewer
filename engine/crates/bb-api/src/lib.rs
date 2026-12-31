pub mod analyzer;
pub mod auth;
pub mod contracts;
pub mod errors;
pub mod export;
pub mod mounts;
pub mod outbound;
pub mod protocols;

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::time::Instant;

use bb_protocol::{
    ApiAsyncFlow, ApiBlastRadiusResult, ApiCallerRef, ApiCatalogResult, ApiEndpoint,
    DbSchemaResult, EdgeKind, GraphResult, OutboundApiDep, RouteMethod, UnmatchedClientCall,
};
use bb_routes::extract_source_routes;

use analyzer::{
    analyze_catalog, compute_blast_radius, extract_api_version, find_touched_tables,
    infer_protocol, infer_service_scope, is_deprecated_near, method_str,
};
use auth::extract_route_auth;
pub use export::export_api_catalog;
use contracts::{build_schema_index, infer_contract_for_route};
use errors::{caller_accessed_fields, caller_handles_errors, extract_status_emits};
use mounts::{hops_for_path, join_mount_prefix, parse_proxy_configs, resolve_cross_file_mounts};
use outbound::extract_outbound_deps;
use protocols::extract_non_rest_endpoints;

const MAX_READ_BYTES: u64 = 512 * 1024;

/// Scans the repository and combines `GraphResult` + `DbSchemaResult` into a rich `ApiCatalogResult`.
pub fn scan_api_catalog(
    root: &Path,
    graph: &GraphResult,
    db_schema: &DbSchemaResult,
) -> ApiCatalogResult {
    let started = Instant::now();

    // Load source text for nodes in the graph (+ any openapi/swagger spec files at root/subfolders)
    let mut source_map: HashMap<String, String> = HashMap::new();
    let mut files_vec: Vec<(String, String)> = Vec::new();
    for node in &graph.nodes {
        let rel = &node.file.relative_path;
        let full = root.join(rel);
        if let Ok(meta) = fs::metadata(&full) {
            if meta.len() > MAX_READ_BYTES {
                continue;
            }
        }
        if let Ok(src) = fs::read_to_string(&full) {
            files_vec.push((rel.clone(), src.clone()));
            source_map.insert(rel.clone(), src);
        }
    }

    // Discover OpenAPI / Swagger specs even if hidden by default
    for candidate in [
        "openapi.yaml",
        "openapi.yml",
        "openapi.json",
        "swagger.yaml",
        "swagger.yml",
        "swagger.json",
        "docs/openapi.yaml",
        "docs/openapi.json",
        "api/openapi.yaml",
        "api/openapi.json",
    ] {
        if source_map.contains_key(candidate) {
            continue;
        }
        let full = root.join(candidate);
        if let Ok(src) = fs::read_to_string(&full) {
            files_vec.push((candidate.to_string(), src.clone()));
            source_map.insert(candidate.to_string(), src);
        }
    }

    // 1. Cross-file router mounts & proxy rules
    let mount_prefixes = resolve_cross_file_mounts(&files_vec, &graph.edges);
    let proxy_rules = parse_proxy_configs(root);

    // 2. Schema index (TS interfaces, Zod, Pydantic, Rust serde, OpenAPI)
    let schema_index = build_schema_index(&files_vec);

    // 3. Collect all client HTTP calls across files for unmatched call detection & caller enrichment
    let mut all_client_calls = Vec::new();
    for node in &graph.nodes {
        if let Some(src) = source_map.get(&node.file.relative_path) {
            let info = extract_source_routes(src, &node.file);
            for c in info.client_calls {
                all_client_calls.push(c);
            }
        }
    }

    // 4. Collect outbound 3rd-party API deps
    let mut outbound_deps: Vec<OutboundApiDep> = Vec::new();
    for (rel, src) in &files_vec {
        let lower = rel.to_lowercase();
        if lower.ends_with(".json") || lower.ends_with(".yaml") || lower.ends_with(".yml") {
            continue;
        }
        outbound_deps.extend(extract_outbound_deps(src, rel));
    }

    // 5. Build enriched ApiEndpoint list
    let mut import_adj: HashMap<&str, Vec<&str>> = HashMap::new();
    for e in &graph.edges {
        if e.kind == EdgeKind::Import {
            import_adj
                .entry(e.source.as_str())
                .or_default()
                .push(e.target.as_str());
        }
    }
    let mut endpoints: Vec<ApiEndpoint> = Vec::new();
    let mut matched_call_keys: HashSet<(String, u32)> = HashSet::new();

    for r in &graph.routes {
        let src = source_map.get(&r.file_path).map(|s| s.as_str()).unwrap_or("");
        let raw_path = if let Some(prefix) = mount_prefixes.get(&r.file_path) {
            join_mount_prefix(prefix, &r.raw_path)
        } else {
            r.raw_path.clone()
        };
        let normalized_path = bb_routes::normalize_route_path(&raw_path);
        let method_label = method_str(r.method);
        let id = format!("{} {} ({}:{})", method_label, normalized_path, r.file_path, r.line);

        let auth = extract_route_auth(src, r.line, &raw_path);
        let mut contract = infer_contract_for_route(
            &raw_path,
            &normalized_path,
            method_label,
            src,
            r.line,
            &schema_index,
        );
        contract.status_codes = extract_status_emits(src, &r.file_path, r.line, 40);

        let service_scope = infer_service_scope(&r.file_path);
        let protocol = infer_protocol(&raw_path, &r.framework);
        let version = extract_api_version(&raw_path);
        let deprecated = is_deprecated_near(src, r.line);
        let hop_chain = hops_for_path(&raw_path, &proxy_rules, &service_scope);

        // Match callers from extracted client calls against this endpoint
        // Supports exact normalized path match plus `/api` / `/api/vN` prefix tolerance
        // for clients configured with `baseURL: '/api'` or unresolved router mounts.
        let mut callers: Vec<ApiCallerRef> = Vec::new();
        let stripped_ep = strip_api_prefix(&normalized_path);
        let stripped_raw = strip_api_prefix(&r.normalized_path);
        for c in &all_client_calls {
            let stripped_call = strip_api_prefix(&c.normalized_path);
            let norm_match = c.normalized_path == normalized_path
                || c.normalized_path == r.normalized_path
                || (stripped_call.len() > 1
                    && (stripped_call == stripped_ep || stripped_call == stripped_raw));
            if !norm_match {
                continue;
            }
            let method_ok = c.method == RouteMethod::Any || r.method == RouteMethod::Any || c.method == r.method;
            if !method_ok {
                continue;
            }
            matched_call_keys.insert((c.file_path.clone(), c.line));
            let csrc = source_map.get(&c.file_path).map(|s| s.as_str()).unwrap_or("");
            callers.push(ApiCallerRef {
                file_path: c.file_path.clone(),
                line: c.line,
                method: c.method,
                handles_errors: caller_handles_errors(csrc, c.line),
                accessed_fields: caller_accessed_fields(csrc, c.line),
            });
        }

        // Cross-layer DB table correlation
        let touched_tables = find_touched_tables(&r.file_path, graph, db_schema);

        // Link outbound deps across the route file and its import graph (BFS depth 3, matching find_touched_tables)
        let mut ep_outbound = Vec::new();
        let mut reachable_files: HashSet<&str> = HashSet::new();
        let mut bfs = std::collections::VecDeque::from([(r.file_path.as_str(), 0usize)]);
        reachable_files.insert(r.file_path.as_str());
        while let Some((curr, depth)) = bfs.pop_front() {
            if depth >= 3 {
                continue;
            }
            if let Some(nexts) = import_adj.get(curr) {
                for n in nexts {
                    if reachable_files.insert(*n) {
                        bfs.push_back((*n, depth + 1));
                    }
                }
            }
        }
        for dep in outbound_deps.iter_mut() {
            if reachable_files.contains(dep.file_path.as_str()) {
                ep_outbound.push(dep.id.clone());
                if !dep.called_by_endpoints.contains(&id) {
                    dep.called_by_endpoints.push(id.clone());
                }
            }
        }

        endpoints.push(ApiEndpoint {
            id,
            method: r.method,
            raw_path,
            normalized_path,
            file_path: r.file_path.clone(),
            line: r.line,
            handler_name: r.handler_name.clone(),
            framework: r.framework.clone(),
            protocol,
            version,
            deprecated,
            service_scope,
            auth,
            contract,
            callers,
            touched_tables,
            outbound_deps: ep_outbound,
            hop_chain,
        });
    }

    // 5b. Extract non-REST endpoints (GraphQL, gRPC, tRPC, Next.js Server Actions)
    for (rel, src) in &files_vec {
        let scope = infer_service_scope(rel);
        let mut extra = extract_non_rest_endpoints(rel, src, &scope);
        for ep in &mut extra {
            ep.touched_tables = find_touched_tables(&ep.file_path, graph, db_schema);
        }
        endpoints.extend(extra);
    }

    // 6. Unmatched / dangling client calls
    let mut unmatched_calls: Vec<UnmatchedClientCall> = Vec::new();
    let route_norms: HashSet<&str> = endpoints.iter().map(|e| e.normalized_path.as_str()).collect();
    for c in all_client_calls {
        if matched_call_keys.contains(&(c.file_path.clone(), c.line)) {
            continue;
        }
        // Skip external full URLs (those belong in outboundDeps)
        if c.raw_path.starts_with("http://") || c.raw_path.starts_with("https://") {
            continue;
        }
        let reason = if route_norms.contains(c.normalized_path.as_str()) {
            Some("HTTP method mismatch".to_string())
        } else {
            Some("no matching backend route".to_string())
        };
        unmatched_calls.push(UnmatchedClientCall {
            method: c.method,
            raw_path: c.raw_path,
            normalized_path: c.normalized_path,
            file_path: c.file_path,
            line: c.line,
            reason,
            suggestion: None,
        });
    }

    // 7. Upgrade AsyncEvent edges into ApiAsyncFlow entries, and report unconsumed producers
    // so `unconsumed-event` diagnostics fire when a producer has no matching consumer.
    let mut async_flows: Vec<ApiAsyncFlow> = Vec::new();
    let mut matched_async_keys: HashSet<String> = HashSet::new();
    for (i, e) in graph.edges.iter().enumerate() {
        if e.kind == EdgeKind::AsyncEvent {
            let kind = e.label.split(':').next().unwrap_or("event").to_string();
            matched_async_keys.insert(e.label.to_lowercase());
            async_flows.push(ApiAsyncFlow {
                id: format!("async-{i}"),
                key: e.label.clone(),
                kind,
                producer_file: e.source.clone(),
                producer_line: e.line,
                consumer_file: Some(e.target.clone()),
                consumer_line: e.target_line,
                touched_tables: Vec::new(),
            });
        }
    }

    static RE_QUEUE_PROD: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    static RE_PUB_PROD: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    static RE_TASK_PROD: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re_qp = RE_QUEUE_PROD.get_or_init(|| regex::Regex::new(r#"new\s+Queue\s*\(\s*['"]([^'"]+)['"]"#).unwrap());
    let re_rp = RE_PUB_PROD.get_or_init(|| regex::Regex::new(r#"\.publish\s*\(\s*['"]([^'"]+)['"]"#).unwrap());
    let re_tp = RE_TASK_PROD.get_or_init(|| regex::Regex::new(r#"\b([A-Za-z_]\w*)\.(?:delay|apply_async)\s*\("#).unwrap());

    let mut seen_unconsumed: HashSet<(String, String)> = HashSet::new();
    for (rel, src) in &files_vec {
        for (re, prefix) in [(re_qp, "queue"), (re_rp, "pubsub"), (re_tp, "task")] {
            for cap in re.captures_iter(src) {
                let Some(m) = cap.get(1) else { continue };
                let key = format!("{prefix}:{}", m.as_str().to_lowercase());
                if matched_async_keys.contains(&key) {
                    continue;
                }
                if !seen_unconsumed.insert((rel.clone(), key.clone())) {
                    continue;
                }
                let line = src[..m.start()].bytes().filter(|&b| b == b'\n').count() as u32 + 1;
                async_flows.push(ApiAsyncFlow {
                    id: format!("async-unconsumed-{}-{}", rel, line),
                    key,
                    kind: prefix.to_string(),
                    producer_file: rel.clone(),
                    producer_line: line,
                    consumer_file: None,
                    consumer_line: None,
                    touched_tables: Vec::new(),
                });
            }
        }
    }

    let (health_score, health_breakdown, diagnostics, versions) = analyze_catalog(
        &endpoints,
        &unmatched_calls,
        &outbound_deps,
        &async_flows,
        &schema_index.open_api_files,
    );

    ApiCatalogResult {
        root_path: root.to_string_lossy().to_string(),
        endpoints,
        unmatched_calls,
        outbound_deps,
        async_flows,
        versions,
        health_score,
        health_breakdown,
        diagnostics,
        open_api_files: schema_index.open_api_files,
        scan_duration_ms: started.elapsed().as_millis() as u32,
    }
}

/// Strips a leading `/api` or `/api/vN` prefix when followed by `/...`,
/// so clients using `baseURL: '/api'` (calling `/users`) match `/api/users` and vice versa.
fn strip_api_prefix(path: &str) -> &str {
    if let Some(rest) = path.strip_prefix("/api/") {
        if let Some(after_v) = rest.strip_prefix('v') {
            let digits_len = after_v.bytes().take_while(|b| b.is_ascii_digit()).count();
            if digits_len > 0 {
                if let Some(tail) = after_v[digits_len..].strip_prefix('/') {
                    return &path[path.len() - tail.len() - 1..];
                }
            }
        }
        return &path[4..]; // keep leading '/'
    }
    path
}

/// Computes the blast radius for a specific API endpoint id.
pub fn compute_api_blast_radius(
    catalog: &ApiCatalogResult,
    graph: &GraphResult,
    endpoint_id: &str,
) -> ApiBlastRadiusResult {
    compute_blast_radius(catalog, graph, endpoint_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use bb_protocol::{
        DbColumn, DbTable, FileCategory, FileVisibility, GraphNode, GraphStats, HttpEndpoint,
        Language, ScannedFile,
    };

    #[test]
    fn analyzes_auth_pii_and_dangling_calls() {
        let dir = std::env::temp_dir().join(format!("bb-api-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("backend/routes")).unwrap();
        fs::create_dir_all(dir.join("frontend")).unwrap();

        fs::write(
            dir.join("backend/routes/users.ts"),
            r#"
app.post('/api/v1/users', async (req, res) => {
  return res.status(201).json({ id: 1 });
});
app.post('/api/v1/webhooks/stripe', async (req, res) => {
  return res.status(200).json({ ok: true });
});
"#,
        )
        .unwrap();

        fs::write(
            dir.join("frontend/client.ts"),
            r#"
export async function load() {
  await fetch('/api/v1/missing-endpoint');
  await fetch('https://api.stripe.com/v1/charges');
}
"#,
        )
        .unwrap();

        let graph = GraphResult {
            root_path: dir.to_string_lossy().to_string(),
            nodes: vec![
                GraphNode {
                    file: ScannedFile {
                        relative_path: "backend/routes/users.ts".to_string(),
                        name: "users.ts".to_string(),
                        directory: "backend/routes".to_string(),
                        size_bytes: 120,
                        line_count: 10,
                        language: Language::TypeScript,
                        category: FileCategory::RouteOrRouter,
                        visibility: FileVisibility::Shown,
                    },
                    symbols: vec![],
                    imports: vec![],
                    preview_lines: vec![],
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
                    summary: None,
                },
                GraphNode {
                    file: ScannedFile {
                        relative_path: "frontend/client.ts".to_string(),
                        name: "client.ts".to_string(),
                        directory: "frontend".to_string(),
                        size_bytes: 100,
                        line_count: 6,
                        language: Language::TypeScript,
                        category: FileCategory::ApiClient,
                        visibility: FileVisibility::Shown,
                    },
                    symbols: vec![],
                    imports: vec![],
                    preview_lines: vec![],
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
                    summary: None,
                },
            ],
            edges: vec![bb_protocol::GraphEdge {
                source: "backend/routes/users.ts".to_string(),
                target: "db/schema.prisma".to_string(),
                kind: EdgeKind::DbAccess,
                label: "db:users".to_string(),
                line: 2,
                target_line: Some(1),
                is_type_only: false,
                is_cycle_edge: false,
                is_backwards_edge: false,
                is_rule_violation: false,
                rule_violation: None,
            }],
            routes: vec![
                HttpEndpoint {
                    method: RouteMethod::Post,
                    raw_path: "/api/v1/users".to_string(),
                    normalized_path: "/api/v1/users".to_string(),
                    file_path: "backend/routes/users.ts".to_string(),
                    line: 2,
                    handler_name: "handler".to_string(),
                    framework: "express/fastify".to_string(),
                },
                HttpEndpoint {
                    method: RouteMethod::Post,
                    raw_path: "/api/v1/webhooks/stripe".to_string(),
                    normalized_path: "/api/v1/webhooks/stripe".to_string(),
                    file_path: "backend/routes/users.ts".to_string(),
                    line: 5,
                    handler_name: "handler".to_string(),
                    framework: "express/fastify".to_string(),
                },
            ],
            frameworks: vec![],
            stats: GraphStats::default(),
            warnings: vec![],
        };

        let db_schema = DbSchemaResult {
            root_path: dir.to_string_lossy().to_string(),
            dialect: Some("postgresql".to_string()),
            sources: vec![],
            tables: vec![DbTable {
                name: "users".to_string(),
                source_path: "db/schema.prisma".to_string(),
                line: 1,
                columns: vec![DbColumn {
                    name: "email".to_string(),
                    col_type: "text".to_string(),
                    nullable: false,
                    primary_key: false,
                    unique: true,
                    default_value: None,
                    pii_category: Some("email".to_string()),
                    foreign_key: None,
                }],
                primary_key: vec![],
                indexes: vec![],
                comment: None,
                schema_namespace: None,
                is_join_table: false,
                rls_enabled: false,
                policies: vec![],
            }],
            relations: vec![],
            enums: vec![],
            warnings: vec![],
            scan_duration_ms: 0,
            health_score: 100,
            health_breakdown: vec![],
            diagnostics: vec![],
            migration_count: 0,
            databases: vec![],
            seed_order: vec![],
        };

        let cat = scan_api_catalog(&dir, &graph, &db_schema);
        assert_eq!(cat.endpoints.len(), 2);
        assert_eq!(cat.unmatched_calls.len(), 1);
        assert_eq!(cat.outbound_deps.len(), 1);
        assert_eq!(cat.outbound_deps[0].provider, "Stripe");
        assert!(cat.diagnostics.iter().any(|d| d.kind == "dangling-client-call"));
        assert!(cat.diagnostics.iter().any(|d| d.kind == "pii-exposure"));
        assert!(cat.diagnostics.iter().any(|d| d.kind == "unsigned-webhook"));
        assert!(cat.health_score < 100);

        let _ = fs::remove_dir_all(&dir);
    }
}
