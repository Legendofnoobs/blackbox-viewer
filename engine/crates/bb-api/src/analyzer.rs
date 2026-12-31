use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use bb_protocol::{
    ApiAsyncFlow, ApiAuthLevel, ApiBlastRadiusResult, ApiCatalogResult,
    ApiDiagnostic, ApiEndpoint, ApiHealthPenalty, ApiProtocol, ApiTableAccess,
    ApiVersionSummary, DbSchemaResult, EdgeKind, GraphResult, OutboundApiDep, RouteMethod,
    UnmatchedClientCall,
};
use regex::Regex;

pub fn method_str(m: RouteMethod) -> &'static str {
    match m {
        RouteMethod::Get => "GET",
        RouteMethod::Post => "POST",
        RouteMethod::Put => "PUT",
        RouteMethod::Patch => "PATCH",
        RouteMethod::Delete => "DELETE",
        RouteMethod::Any => "ANY",
    }
}

pub fn extract_api_version(raw_path: &str) -> Option<String> {
    static RE_VER: OnceLock<Regex> = OnceLock::new();
    let re = RE_VER.get_or_init(|| Regex::new(r#"(?i)/(v\d+)(?:/|$)"#).unwrap());
    re.captures(raw_path).map(|c| c[1].to_lowercase())
}

pub fn is_deprecated_near(source: &str, line: u32) -> bool {
    let lines: Vec<&str> = source.lines().collect();
    let idx = line.saturating_sub(1) as usize;
    let start = idx.saturating_sub(5);
    let end = (idx + 2).min(lines.len());
    if start >= end {
        return false;
    }
    let win = lines[start..end].join("\n").to_lowercase();
    win.contains("@deprecated") || win.contains("deprecated=true") || win.contains("deprecated: true")
}

pub fn infer_service_scope(file_path: &str) -> String {
    let parts: Vec<&str> = file_path.split('/').collect();
    if parts.len() >= 2 {
        for i in 0..parts.len() - 1 {
            if matches!(parts[i], "apps" | "services" | "packages") {
                return parts[i + 1].to_string();
            }
        }
        if parts[0].starts_with("backend") || parts[0] == "server" || parts[0] == "api" || parts[0] == "frontend" {
            return parts[0].to_string();
        }
    }
    "root".to_string()
}

pub fn infer_protocol(raw_path: &str, framework: &str) -> ApiProtocol {
    let lower_path = raw_path.to_lowercase();
    let lower_fw = framework.to_lowercase();
    if lower_fw.contains("graphql") {
        ApiProtocol::Graphql
    } else if lower_fw.contains("trpc") {
        ApiProtocol::Trpc
    } else if lower_fw.contains("grpc") {
        ApiProtocol::Grpc
    } else if lower_fw.contains("server-action") {
        ApiProtocol::ServerAction
    } else if lower_path.contains("/webhook") || lower_path.contains("/hooks/") {
        ApiProtocol::Webhook
    } else if lower_path.contains("/ws") || lower_path.contains("/socket") {
        ApiProtocol::Websocket
    } else if lower_path.contains("/events") || lower_path.contains("/stream") || lower_path.contains("/sse") {
        ApiProtocol::Sse
    } else {
        ApiProtocol::Rest
    }
}

/// Computes touched DB tables (and PII flags) reachable from a route file via `graph` edges.
pub fn find_touched_tables(
    route_file: &str,
    graph: &GraphResult,
    db_schema: &DbSchemaResult,
) -> Vec<ApiTableAccess> {
    let mut table_pii: HashMap<String, (String, Vec<String>)> = HashMap::new();
    for t in &db_schema.tables {
        let pii_cols: Vec<String> = t
            .columns
            .iter()
            .filter(|c| c.pii_category.is_some())
            .map(|c| c.name.clone())
            .collect();
        table_pii.insert(t.name.to_lowercase(), (t.name.clone(), pii_cols));
    }

    // BFS up to depth 3 along Import edges to find downstream service/repo files
    let mut adj: HashMap<&str, Vec<&str>> = HashMap::new();
    let mut db_edges_by_file: HashMap<&str, Vec<(&str, u32)>> = HashMap::new();
    for e in &graph.edges {
        match e.kind {
            EdgeKind::Import => {
                adj.entry(e.source.as_str()).or_default().push(e.target.as_str());
            }
            EdgeKind::DbAccess => {
                let table_name = e.label.strip_prefix("db:").unwrap_or(&e.label);
                db_edges_by_file
                    .entry(e.source.as_str())
                    .or_default()
                    .push((table_name, e.line));
            }
            _ => {}
        }
    }

    let mut visited = HashSet::new();
    let mut queue = std::collections::VecDeque::from([(route_file, 0usize)]);
    visited.insert(route_file);
    let mut results = Vec::new();
    let mut seen_tables = HashSet::new();

    while let Some((curr, depth)) = queue.pop_front() {
        if let Some(hits) = db_edges_by_file.get(curr) {
            for (raw_tbl, line) in hits {
                let key = raw_tbl.to_lowercase();
                if seen_tables.insert(key.clone()) {
                    let (canon, pii_cols) = table_pii
                        .get(&key)
                        .cloned()
                        .unwrap_or_else(|| ((*raw_tbl).to_string(), Vec::new()));
                    results.push(ApiTableAccess {
                        table: canon,
                        operation: "access".to_string(),
                        has_pii: !pii_cols.is_empty(),
                        pii_columns: pii_cols,
                        file_path: curr.to_string(),
                        line: *line,
                    });
                }
            }
        }
        if depth < 3 {
            if let Some(nexts) = adj.get(curr) {
                for n in nexts {
                    if visited.insert(*n) {
                        queue.push_back((*n, depth + 1));
                    }
                }
            }
        }
    }

    results
}

/// Computes health score, diagnostics, and version summaries for an API catalog.
pub fn analyze_catalog(
    endpoints: &[ApiEndpoint],
    unmatched_calls: &[UnmatchedClientCall],
    outbound_deps: &[OutboundApiDep],
    async_flows: &[ApiAsyncFlow],
    open_api_files: &[String],
) -> (u32, Vec<ApiHealthPenalty>, Vec<ApiDiagnostic>, Vec<ApiVersionSummary>) {
    let mut diags: Vec<ApiDiagnostic> = Vec::new();
    let mut diag_seq = 0usize;
    let mut push_diag = |kind: &str, severity: &str, endpoint_id: Option<String>, file_path: &str, line: u32, message: String, suggestion: Option<String>, related_table: Option<String>| {
        diag_seq += 1;
        diags.push(ApiDiagnostic {
            id: format!("api-diag-{diag_seq}"),
            kind: kind.to_string(),
            severity: severity.to_string(),
            endpoint_id,
            file_path: file_path.to_string(),
            line,
            message,
            suggestion,
            related_table,
        });
    };

    // 1. Dangling / mismatched client calls
    for u in unmatched_calls {
        push_diag(
            "dangling-client-call",
            "error",
            None,
            &u.file_path,
            u.line,
            format!(
                "Client calls {} {} with no matching backend route{}",
                method_str(u.method),
                u.raw_path,
                u.reason.as_deref().map(|r| format!(" ({r})")).unwrap_or_default()
            ),
            u.suggestion.clone(),
            None,
        );
    }

    // 2. Duplicate routes
    let mut route_keys: HashMap<(RouteMethod, String), Vec<&ApiEndpoint>> = HashMap::new();
    for ep in endpoints {
        route_keys
            .entry((ep.method, ep.normalized_path.clone()))
            .or_default()
            .push(ep);
    }
    for ((m, path), eps) in &route_keys {
        if eps.len() > 1 {
            // Only flag duplicates within the same service scope
            let mut by_scope: HashMap<&str, Vec<&ApiEndpoint>> = HashMap::new();
            for ep in eps {
                by_scope.entry(ep.service_scope.as_str()).or_default().push(ep);
            }
            for (_scope, scoped) in by_scope {
                if scoped.len() > 1 {
                    for ep in &scoped {
                        push_diag(
                            "duplicate-route",
                            "warning",
                            Some(ep.id.clone()),
                            &ep.file_path,
                            ep.line,
                            format!("Duplicate route definition: {} {}", method_str(*m), path),
                            Some("Consolidate into a single handler or scope under distinct prefixes.".to_string()),
                            None,
                        );
                    }
                }
            }
        }
    }

    // 3. Per-endpoint checks: orphan, missing auth on mutations, unsigned webhook, PII exposure, overfetching, OpenAPI drift
    let has_openapi = !open_api_files.is_empty();
    let mut version_map: HashMap<String, ApiVersionSummary> = HashMap::new();

    for ep in endpoints {
        if let Some(ref ver) = ep.version {
            let entry = version_map.entry(ver.clone()).or_insert(ApiVersionSummary {
                version: ver.clone(),
                endpoint_count: 0,
                deprecated_count: 0,
                caller_count: 0,
            });
            entry.endpoint_count += 1;
            if ep.deprecated {
                entry.deprecated_count += 1;
            }
            entry.caller_count += ep.callers.len() as u32;
        }

        let is_mutation = matches!(ep.method, RouteMethod::Post | RouteMethod::Put | RouteMethod::Patch | RouteMethod::Delete);
        let lower_path = ep.normalized_path.to_lowercase();

        if ep.callers.is_empty()
            && ep.protocol == ApiProtocol::Rest
            && !lower_path.contains("health")
            && !lower_path.contains("ping")
            && !lower_path.contains("webhook")
            && !lower_path.contains("callback")
        {
            push_diag(
                "orphaned-endpoint",
                "info",
                Some(ep.id.clone()),
                &ep.file_path,
                ep.line,
                format!("No internal callers detected for {} {}", method_str(ep.method), ep.raw_path),
                Some("Verify if used externally or remove dead route.".to_string()),
                None,
            );
        }

        if ep.protocol == ApiProtocol::Webhook && ep.auth.level != ApiAuthLevel::WebhookSigned {
            push_diag(
                "unsigned-webhook",
                "warning",
                Some(ep.id.clone()),
                &ep.file_path,
                ep.line,
                format!("Webhook {} {} has no detected signature verification", method_str(ep.method), ep.raw_path),
                Some("Verify HMAC / provider signature header before processing.".to_string()),
                None,
            );
        } else if is_mutation && ep.auth.level == ApiAuthLevel::Unknown {
            push_diag(
                "missing-auth",
                "warning",
                Some(ep.id.clone()),
                &ep.file_path,
                ep.line,
                format!("Mutating endpoint {} {} has no detected auth guard", method_str(ep.method), ep.raw_path),
                Some("Attach auth middleware/guard or mark as intentionally public.".to_string()),
                None,
            );
        }

        if is_mutation && !ep.auth.validated {
            push_diag(
                "missing-validation",
                "info",
                Some(ep.id.clone()),
                &ep.file_path,
                ep.line,
                format!("Mutating endpoint {} {} has no detected input schema validation", method_str(ep.method), ep.raw_path),
                Some("Validate request body with Zod, Pydantic, Serde, or equivalent.".to_string()),
                None,
            );
        }

        // Cross-layer PII exposure check
        for tbl in &ep.touched_tables {
            if tbl.has_pii && matches!(ep.auth.level, ApiAuthLevel::Public | ApiAuthLevel::Unknown) {
                push_diag(
                    "pii-exposure",
                    "error",
                    Some(ep.id.clone()),
                    &ep.file_path,
                    ep.line,
                    format!(
                        "{} {} accesses PII table `{}` ({}) without detected auth",
                        method_str(ep.method),
                        ep.raw_path,
                        tbl.table,
                        tbl.pii_columns.join(", ")
                    ),
                    Some("Protect endpoint with authentication and explicitly project non-sensitive fields.".to_string()),
                    Some(tbl.table.clone()),
                );
            }
        }

        // Overfetching check
        if let Some(resp) = ep.contract.responses.first() {
            if let Some(ref shape) = resp.schema {
                if shape.fields.len() >= 5 && !ep.callers.is_empty() {
                    let all_accessed: HashSet<&str> = ep
                        .callers
                        .iter()
                        .flat_map(|c| c.accessed_fields.iter().map(|s| s.as_str()))
                        .collect();
                    if !all_accessed.is_empty() && all_accessed.len() * 2 < shape.fields.len() {
                        push_diag(
                            "overfetching",
                            "info",
                            Some(ep.id.clone()),
                            &ep.file_path,
                            ep.line,
                            format!(
                                "{} {} returns {} fields, callers destructure only {}",
                                method_str(ep.method),
                                ep.raw_path,
                                shape.fields.len(),
                                all_accessed.len()
                            ),
                            Some("Consider returning a narrower response DTO.".to_string()),
                            None,
                        );
                    }
                }
            }
        }

        // OpenAPI drift check
        if has_openapi && ep.protocol == ApiProtocol::Rest && ep.contract.open_api_ref.is_none() {
            push_diag(
                "contract-drift",
                "info",
                Some(ep.id.clone()),
                &ep.file_path,
                ep.line,
                format!("{} {} is not documented in any OpenAPI/Swagger spec", method_str(ep.method), ep.raw_path),
                Some("Regenerate or update OpenAPI spec from API View.".to_string()),
                None,
            );
        }

        // Unhandled error states
        let emits_error = ep.contract.status_codes.iter().any(|s| s.status >= 400);
        if emits_error {
            for caller in &ep.callers {
                if !caller.handles_errors {
                    push_diag(
                        "unhandled-error",
                        "info",
                        Some(ep.id.clone()),
                        &caller.file_path,
                        caller.line,
                        format!(
                            "Caller does not appear to handle error responses from {} {}",
                            method_str(ep.method),
                            ep.raw_path
                        ),
                        Some("Add try/catch or response.ok check at the call site.".to_string()),
                        None,
                    );
                }
            }
        }
    }

    // 4. Outbound resilience hygiene
    for ext in outbound_deps {
        if !ext.has_timeout {
            push_diag(
                "outbound-no-timeout",
                "warning",
                None,
                &ext.file_path,
                ext.line,
                format!("Outbound call to {} ({}) has no detected timeout", ext.provider, ext.base_url),
                Some("Configure AbortSignal.timeout(...) or client timeout to prevent hung requests.".to_string()),
                None,
            );
        }
    }

    // 5. Async flow orphans
    for flow in async_flows {
        if flow.consumer_file.is_none() {
            push_diag(
                "unconsumed-event",
                "info",
                None,
                &flow.producer_file,
                flow.producer_line,
                format!("Async event/queue `{}` has no detected consumer", flow.key),
                None,
                None,
            );
        }
    }

    // Score calculation (mirrors bb-db capped penalty model)
    let rules: &[(&str, &str, u32, u32)] = &[
        ("dangling-client-call", "Dangling calls", 10, 30),
        ("pii-exposure", "PII exposure", 12, 30),
        ("duplicate-route", "Duplicate routes", 6, 18),
        ("unsigned-webhook", "Unsigned webhooks", 8, 16),
        ("missing-auth", "Missing auth", 4, 20),
        ("outbound-no-timeout", "Outbound no timeout", 3, 12),
        ("missing-validation", "Missing validation", 2, 10),
        ("contract-drift", "OpenAPI drift", 2, 10),
    ];

    let mut total_penalty = 0u32;
    let mut breakdown = Vec::new();
    for (kind, label, weight, cap) in rules {
        let count = diags.iter().filter(|d| d.kind == *kind).count() as u32;
        if count > 0 {
            let penalty = (count * *weight).min(*cap);
            total_penalty += penalty;
            breakdown.push(ApiHealthPenalty {
                kind: (*kind).to_string(),
                label: (*label).to_string(),
                count,
                penalty,
                cap: *cap,
            });
        }
    }

    let score = 100u32.saturating_sub(total_penalty);
    let mut versions: Vec<ApiVersionSummary> = version_map.into_values().collect();
    versions.sort_by(|a, b| a.version.cmp(&b.version));

    (score, breakdown, diags, versions)
}

/// Computes upstream UI/client callers and downstream services/DB tables for an endpoint.
pub fn compute_blast_radius(
    catalog: &ApiCatalogResult,
    graph: &GraphResult,
    endpoint_id: &str,
) -> ApiBlastRadiusResult {
    let Some(ep) = catalog.endpoints.iter().find(|e| e.id == endpoint_id) else {
        return ApiBlastRadiusResult {
            endpoint_id: endpoint_id.to_string(),
            upstream_callers: Vec::new(),
            downstream_services: Vec::new(),
            touched_tables: Vec::new(),
            affected_ui_components: Vec::new(),
        };
    };

    // Reverse BFS along Import edges from callers to find affected UI components
    let mut rev_adj: HashMap<&str, Vec<&str>> = HashMap::new();
    let mut fwd_adj: HashMap<&str, Vec<&str>> = HashMap::new();
    for e in &graph.edges {
        if e.kind == EdgeKind::Import {
            rev_adj.entry(e.target.as_str()).or_default().push(e.source.as_str());
            fwd_adj.entry(e.source.as_str()).or_default().push(e.target.as_str());
        }
    }

    let mut ui_set = HashSet::new();
    let mut visited = HashSet::new();
    let mut queue: std::collections::VecDeque<&str> = ep.callers.iter().map(|c| c.file_path.as_str()).collect();
    for q in &queue {
        visited.insert(*q);
    }
    while let Some(curr) = queue.pop_front() {
        let lower = curr.to_lowercase();
        if lower.ends_with(".tsx") || lower.ends_with(".jsx") || lower.ends_with(".vue") || lower.ends_with(".svelte") {
            ui_set.insert(curr.to_string());
        }
        if let Some(parents) = rev_adj.get(curr) {
            for p in parents {
                if visited.insert(*p) {
                    queue.push_back(*p);
                }
            }
        }
    }

    let mut downstream = Vec::new();
    let mut seen_down = HashSet::new();
    let mut fqueue = std::collections::VecDeque::from([(ep.file_path.as_str(), 0usize)]);
    seen_down.insert(ep.file_path.as_str());
    while let Some((curr, depth)) = fqueue.pop_front() {
        if depth > 0 {
            downstream.push(curr.to_string());
        }
        if depth < 3 {
            if let Some(nexts) = fwd_adj.get(curr) {
                for n in nexts {
                    if seen_down.insert(*n) {
                        fqueue.push_back((*n, depth + 1));
                    }
                }
            }
        }
    }

    let mut affected_ui: Vec<String> = ui_set.into_iter().collect();
    affected_ui.sort();

    ApiBlastRadiusResult {
        endpoint_id: ep.id.clone(),
        upstream_callers: ep.callers.clone(),
        downstream_services: downstream,
        touched_tables: ep.touched_tables.clone(),
        affected_ui_components: affected_ui,
    }
}
