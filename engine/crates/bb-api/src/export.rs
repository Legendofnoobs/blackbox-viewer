use bb_protocol::{ApiCatalogResult, ApiEndpoint, ApiExportResult, RouteMethod};

fn method_str(m: RouteMethod) -> &'static str {
    match m {
        RouteMethod::Get => "GET",
        RouteMethod::Post => "POST",
        RouteMethod::Put => "PUT",
        RouteMethod::Patch => "PATCH",
        RouteMethod::Delete => "DELETE",
        RouteMethod::Any => "GET",
    }
}

/// Exports the API catalog (or a single endpoint) into OpenAPI 3.1 JSON/YAML, `.http`, `curl`, or Mermaid sequenceDiagram.
pub fn export_api_catalog(
    catalog: &ApiCatalogResult,
    format: &str,
    endpoint_id: Option<&str>,
) -> ApiExportResult {
    let eps: Vec<&ApiEndpoint> = match endpoint_id {
        Some(id) => catalog.endpoints.iter().filter(|e| e.id == id).collect(),
        None => catalog.endpoints.iter().collect(),
    };

    let content = match format.to_lowercase().as_str() {
        "openapi-json" | "openapi" => export_openapi_json(&eps),
        "openapi-yaml" | "yaml" => export_openapi_yaml(&eps),
        "http" => export_http_file(&eps),
        "curl" => export_curl(&eps),
        "mermaid" => export_mermaid(&eps),
        _ => export_openapi_json(&eps),
    };

    ApiExportResult {
        format: format.to_string(),
        content,
    }
}

fn to_openapi_path(raw: &str) -> String {
    // Convert Express `:id` path params to OpenAPI `{id}` format
    raw.split('/')
        .map(|seg| {
            if let Some(name) = seg.strip_prefix(':') {
                if !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                    return format!("{{{name}}}");
                }
            }
            seg.to_string()
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn mermaid_safe_id(raw: &str) -> String {
    raw.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect()
}

fn export_openapi_json(eps: &[&ApiEndpoint]) -> String {
    let mut paths = serde_json::Map::new();
    for ep in eps {
        if !ep.raw_path.starts_with('/') {
            continue;
        }
        let path_key = to_openapi_path(&ep.raw_path);
        let method_key = method_str(ep.method).to_lowercase();
        let entry = paths
            .entry(path_key)
            .or_insert_with(|| serde_json::Value::Object(serde_json::Map::new()));
        if let Some(obj) = entry.as_object_mut() {
            let mut op = serde_json::Map::new();
            op.insert("summary".into(), serde_json::Value::String(ep.handler_name.clone()));
            op.insert(
                "tags".into(),
                serde_json::Value::Array(vec![serde_json::Value::String(ep.service_scope.clone())]),
            );
            if ep.deprecated {
                op.insert("deprecated".into(), serde_json::Value::Bool(true));
            }
            let mut responses = serde_json::Map::new();
            responses.insert(
                "200".into(),
                serde_json::json!({ "description": "OK" }),
            );
            op.insert("responses".into(), serde_json::Value::Object(responses));
            obj.insert(method_key, serde_json::Value::Object(op));
        }
    }

    let doc = serde_json::json!({
        "openapi": "3.1.0",
        "info": {
            "title": "Blackbox Discovered API",
            "version": "1.0.0"
        },
        "paths": paths
    });
    serde_json::to_string_pretty(&doc).unwrap_or_else(|_| "{}".to_string())
}

fn export_openapi_yaml(eps: &[&ApiEndpoint]) -> String {
    let mut out = String::from("openapi: 3.1.0\ninfo:\n  title: Blackbox Discovered API\n  version: 1.0.0\npaths:\n");
    for ep in eps {
        if !ep.raw_path.starts_with('/') {
            continue;
        }
        let path_key = to_openapi_path(&ep.raw_path);
        let path_yaml = if path_key.contains([':', '#', '{', '}', ' ']) {
            format!("\"{path_key}\"")
        } else {
            path_key
        };
        let summary_escaped = ep.handler_name.replace('"', "\\\"");
        out.push_str(&format!("  {path_yaml}:\n"));
        out.push_str(&format!("    {}:\n", method_str(ep.method).to_lowercase()));
        out.push_str(&format!("      summary: \"{summary_escaped}\"\n"));
        out.push_str("      responses:\n        '200':\n          description: OK\n");
    }
    out
}

fn export_http_file(eps: &[&ApiEndpoint]) -> String {
    let mut out = String::from("@baseUrl = http://127.0.0.1:3000\n\n");
    for ep in eps {
        let path = if ep.raw_path.starts_with('/') {
            ep.raw_path.as_str()
        } else {
            continue;
        };
        out.push_str(&format!("### {} {}\n", method_str(ep.method), path));
        out.push_str(&format!("{} {{{{baseUrl}}}}{}\n", method_str(ep.method), path));
        if matches!(ep.method, RouteMethod::Post | RouteMethod::Put | RouteMethod::Patch) {
            out.push_str("Content-Type: application/json\n\n{}\n");
        }
        out.push('\n');
    }
    out
}

fn export_curl(eps: &[&ApiEndpoint]) -> String {
    let mut lines = Vec::new();
    for ep in eps {
        if !ep.raw_path.starts_with('/') {
            continue;
        }
        let m = method_str(ep.method);
        if matches!(ep.method, RouteMethod::Post | RouteMethod::Put | RouteMethod::Patch) {
            lines.push(format!(
                "curl -X {m} http://127.0.0.1:3000{} -H 'Content-Type: application/json' -d '{{}}'",
                ep.raw_path
            ));
        } else {
            lines.push(format!("curl -X {m} http://127.0.0.1:3000{}", ep.raw_path));
        }
    }
    lines.join("\n")
}

fn export_mermaid(eps: &[&ApiEndpoint]) -> String {
    let mut out = String::from("sequenceDiagram\n");
    for ep in eps {
        let api_node = format!("API_{}", ep.method_safe_id());
        let label = format!("{} {}", method_str(ep.method), ep.raw_path);
        if ep.callers.is_empty() {
            out.push_str(&format!("  Client->>+{api_node}: {label}\n"));
        } else {
            for c in &ep.callers {
                let cname = mermaid_safe_id(c.file_path.rsplit('/').next().unwrap_or(&c.file_path));
                out.push_str(&format!("  {cname}->>+{api_node}: {label}\n"));
            }
        }
        for t in &ep.touched_tables {
            out.push_str(&format!("  {api_node}->>DB_{}: query\n", mermaid_safe_id(&t.table)));
        }
        out.push_str(&format!("  deactivate {api_node}\n"));
    }
    out
}

trait ApiSafeId {
    fn method_safe_id(&self) -> String;
}

impl ApiSafeId for ApiEndpoint {
    fn method_safe_id(&self) -> String {
        self.raw_path
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bb_protocol::{ApiAuthInfo, ApiAuthLevel, ApiContract, ApiProtocol, ApiTableAccess};

    #[test]
    fn exports_openapi_http_curl_and_mermaid() {
        let cat = ApiCatalogResult {
            root_path: ".".into(),
            endpoints: vec![ApiEndpoint {
                id: "ep1".into(),
                method: RouteMethod::Post,
                raw_path: "/api/orders".into(),
                normalized_path: "/api/orders".into(),
                file_path: "routes/orders.ts".into(),
                line: 10,
                handler_name: "createOrder".into(),
                framework: "express".into(),
                protocol: ApiProtocol::Rest,
                version: None,
                deprecated: false,
                service_scope: "backend".into(),
                auth: ApiAuthInfo {
                    level: ApiAuthLevel::Authenticated,
                    roles: vec![],
                    middlewares: vec![],
                    validated: true,
                    rate_limited: false,
                },
                contract: ApiContract::default(),
                callers: vec![],
                touched_tables: vec![ApiTableAccess {
                    table: "orders".into(),
                    operation: "access".into(),
                    has_pii: false,
                    pii_columns: vec![],
                    file_path: "services/orders.ts".into(),
                    line: 4,
                }],
                outbound_deps: vec![],
                hop_chain: vec![],
            }],
            unmatched_calls: vec![],
            outbound_deps: vec![],
            async_flows: vec![],
            versions: vec![],
            health_score: 100,
            health_breakdown: vec![],
            diagnostics: vec![],
            open_api_files: vec![],
            scan_duration_ms: 1,
        };

        assert!(export_api_catalog(&cat, "openapi-json", None).content.contains("\"openapi\": \"3.1.0\""));
        assert!(export_api_catalog(&cat, "openapi-yaml", None).content.contains("/api/orders:"));
        assert!(export_api_catalog(&cat, "http", None).content.contains("POST {{baseUrl}}/api/orders"));
        assert!(export_api_catalog(&cat, "curl", None).content.contains("curl -X POST"));
        assert!(export_api_catalog(&cat, "mermaid", None).content.contains("sequenceDiagram"));
    }
}
