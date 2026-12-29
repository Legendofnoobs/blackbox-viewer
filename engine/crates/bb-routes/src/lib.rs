use std::fs;
use std::path::Path;
use std::sync::OnceLock;

use bb_protocol::{EdgeKind, GraphEdge, HttpEndpoint, Language, RouteMethod, ScannedFile};
use regex::Regex;

/// Outgoing client HTTP call discovered inside a source file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClientHttpCall {
    pub method: RouteMethod,
    pub raw_path: String,
    pub normalized_path: String,
    pub file_path: String,
    pub line: u32,
}

/// Extracted route metadata for a single file.
#[derive(Debug, Clone, Default)]
pub struct FileRouteInfo {
    pub client_calls: Vec<ClientHttpCall>,
    pub backend_routes: Vec<HttpEndpoint>,
}

/// Normalizes a route path across JS template literals, Express, FastAPI, Axum, Next.js, and Django.
pub fn normalize_route_path(raw: &str) -> String {
    let trimmed = raw.trim();
    // Strip query string and hash
    let no_query = trimmed.split('?').next().unwrap_or(trimmed);
    let no_hash = no_query.split('#').next().unwrap_or(no_query);

    // Strip leading protocol/host if present (e.g. http://localhost:3000/api/orders)
    let path_only = if let Some(rest) = no_hash
        .strip_prefix("http://")
        .or_else(|| no_hash.strip_prefix("https://"))
    {
        if let Some(idx) = rest.find('/') {
            &rest[idx..]
        } else {
            "/"
        }
    } else {
        no_hash
    };

    // Convert JS template variable `${...}` to `:param`
    static RE_JS_TMPL: OnceLock<Regex> = OnceLock::new();
    let s = RE_JS_TMPL
        .get_or_init(|| Regex::new(r"\$\{[^}]+\}").unwrap())
        .replace_all(path_only, ":param");

    // Convert FastAPI/Flask/Actix/Axum `{id}` to `:param`
    static RE_BRACES: OnceLock<Regex> = OnceLock::new();
    let s = RE_BRACES
        .get_or_init(|| Regex::new(r"\{[^}]+\}").unwrap())
        .replace_all(&s, ":param");

    // Convert Next.js `[id]` / `[...slug]` to `:param`
    static RE_BRACKETS: OnceLock<Regex> = OnceLock::new();
    let s = RE_BRACKETS
        .get_or_init(|| Regex::new(r"\[[^\]]+\]").unwrap())
        .replace_all(&s, ":param");

    // Convert Django `<int:id>` / `<str:slug>` to `:param`
    static RE_ANGLES: OnceLock<Regex> = OnceLock::new();
    let s = RE_ANGLES
        .get_or_init(|| Regex::new(r"<[^>]+>").unwrap())
        .replace_all(&s, ":param");

    // Convert Express/Axum `:id` to `:param`
    static RE_COLON: OnceLock<Regex> = OnceLock::new();
    let s = RE_COLON
        .get_or_init(|| Regex::new(r":[a-zA-Z_][a-zA-Z0-9_]*").unwrap())
        .replace_all(&s, ":param");

    // Collapse double slashes and strip trailing slash
    let mut normalized = String::new();
    let mut prev_slash = false;
    for ch in s.chars() {
        if ch == '/' {
            if !prev_slash {
                normalized.push('/');
            }
            prev_slash = true;
        } else {
            normalized.push(ch);
            prev_slash = false;
        }
    }

    if !normalized.starts_with('/') {
        normalized.insert(0, '/');
    }
    while normalized.len() > 1 && normalized.ends_with('/') {
        normalized.pop();
    }

    // If a template started with a variable base URL like `:param/api/orders`, strip leading `:param`
    if let Some(rest) = normalized.strip_prefix("/:param/") {
        return format!("/{rest}");
    }

    normalized.to_lowercase()
}

/// Inspects a source file on disk for outgoing HTTP calls and backend route definitions.
pub fn extract_file_routes(root: &Path, file: &ScannedFile) -> FileRouteInfo {
    let full = root.join(&file.relative_path);
    let Ok(source) = fs::read_to_string(full) else {
        return FileRouteInfo::default();
    };
    extract_source_routes(&source, file)
}

/// Extracts outgoing HTTP calls and backend route definitions from source text.
pub fn extract_source_routes(source: &str, file: &ScannedFile) -> FileRouteInfo {
    let mut info = FileRouteInfo::default();

    match file.language {
        Language::TypeScript | Language::Tsx | Language::JavaScript | Language::Jsx => {
            extract_js_ts_client_calls(source, &file.relative_path, &mut info.client_calls);
            extract_js_ts_backend_routes(source, &file.relative_path, &mut info.backend_routes);
        }
        Language::Python => {
            extract_python_routes(source, &file.relative_path, &mut info.backend_routes);
        }
        Language::Rust => {
            extract_rust_routes(source, &file.relative_path, &mut info.backend_routes);
        }
        _ => {}
    }

    info
}

/// Matches frontend HTTP client calls against backend routes to emit `RouteCall` graph edges.
pub fn match_route_edges(
    client_calls: &[ClientHttpCall],
    backend_routes: &[HttpEndpoint],
) -> Vec<GraphEdge> {
    let mut edges = Vec::new();
    for call in client_calls {
        for route in backend_routes {
            if call.file_path == route.file_path {
                continue;
            }
            let method_matches = call.method == RouteMethod::Any
                || route.method == RouteMethod::Any
                || call.method == route.method;
            if !method_matches {
                continue;
            }
            if call.normalized_path == route.normalized_path {
                edges.push(GraphEdge {
                    source: call.file_path.clone(),
                    target: route.file_path.clone(),
                    kind: EdgeKind::RouteCall,
                    label: format!("{} {}", method_label(route.method), route.raw_path),
                    line: call.line,
                    is_cycle_edge: false,
                    is_backwards_edge: false,
                });
            }
        }
    }
    edges
}

fn method_label(m: RouteMethod) -> &'static str {
    match m {
        RouteMethod::Get => "GET",
        RouteMethod::Post => "POST",
        RouteMethod::Put => "PUT",
        RouteMethod::Patch => "PATCH",
        RouteMethod::Delete => "DELETE",
        RouteMethod::Any => "ANY",
    }
}

fn parse_method(s: &str) -> RouteMethod {
    match s.to_ascii_lowercase().as_str() {
        "get" => RouteMethod::Get,
        "post" => RouteMethod::Post,
        "put" => RouteMethod::Put,
        "patch" => RouteMethod::Patch,
        "delete" | "del" => RouteMethod::Delete,
        _ => RouteMethod::Any,
    }
}

fn extract_js_ts_client_calls(source: &str, file_path: &str, out: &mut Vec<ClientHttpCall>) {
    static RE_FETCH: OnceLock<Regex> = OnceLock::new();
    static RE_AXIOS: OnceLock<Regex> = OnceLock::new();
    static RE_METHOD_OPT: OnceLock<Regex> = OnceLock::new();

    let re_fetch = RE_FETCH
        .get_or_init(|| Regex::new(r#"\bfetch\(\s*['"`]([^'"`]+)['"`]"#).unwrap());
    let re_axios = RE_AXIOS.get_or_init(|| {
        Regex::new(r#"\b(?:axios|apiClient|http|client)\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]"#).unwrap()
    });
    let re_method = RE_METHOD_OPT
        .get_or_init(|| Regex::new(r#"method\s*:\s*['"](GET|POST|PUT|PATCH|DELETE)['"]"#).unwrap());

    let lines: Vec<&str> = source.lines().collect();
    for (idx, line) in lines.iter().enumerate() {
        let line_no = idx as u32 + 1;

        for cap in re_fetch.captures_iter(line) {
            let raw = cap[1].to_string();
            if !looks_like_route(&raw) {
                continue;
            }
            // Look ahead a few lines for `{ method: 'POST' }`
            let window_end = (idx + 5).min(lines.len());
            let window = lines[idx..window_end].join(" ");
            let method = re_method
                .captures(&window)
                .map(|m| parse_method(&m[1]))
                .unwrap_or(RouteMethod::Get);

            out.push(ClientHttpCall {
                method,
                normalized_path: normalize_route_path(&raw),
                raw_path: raw,
                file_path: file_path.to_string(),
                line: line_no,
            });
        }

        for cap in re_axios.captures_iter(line) {
            let method = parse_method(&cap[1]);
            let raw = cap[2].to_string();
            if !looks_like_route(&raw) {
                continue;
            }
            out.push(ClientHttpCall {
                method,
                normalized_path: normalize_route_path(&raw),
                raw_path: raw,
                file_path: file_path.to_string(),
                line: line_no,
            });
        }
    }
}

fn extract_js_ts_backend_routes(source: &str, file_path: &str, out: &mut Vec<HttpEndpoint>) {
    static RE_EXPRESS: OnceLock<Regex> = OnceLock::new();
    static RE_NEST_CTRL: OnceLock<Regex> = OnceLock::new();
    static RE_NEST_VERB: OnceLock<Regex> = OnceLock::new();
    static RE_NEXT_HANDLER: OnceLock<Regex> = OnceLock::new();

    let re_express = RE_EXPRESS.get_or_init(|| {
        Regex::new(r#"\b(?:app|router|fastify|server)\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`](?:\s*,\s*([a-zA-Z0-9_$.]+))?"#).unwrap()
    });
    let re_nest_ctrl = RE_NEST_CTRL
        .get_or_init(|| Regex::new(r#"@Controller\(\s*['"]([^'"]*)['"]\s*\)"#).unwrap());
    let re_nest_verb = RE_NEST_VERB.get_or_init(|| {
        Regex::new(r#"@(Get|Post|Put|Patch|Delete)\(\s*(?:['"]([^'"]*)['"])?\s*\)"#).unwrap()
    });
    let re_next_handler = RE_NEXT_HANDLER
        .get_or_init(|| Regex::new(r#"export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b"#).unwrap());

    // Next.js App Router: `.../app/api/orders/[id]/route.ts`
    let lower_path = file_path.to_ascii_lowercase();
    if lower_path.ends_with("/route.ts") || lower_path.ends_with("/route.js") {
        if let Some(api_idx) = lower_path.find("/api/") {
            let route_raw = &file_path[api_idx..file_path.len() - "/route.ts".len()];
            for (idx, line) in source.lines().enumerate() {
                if let Some(cap) = re_next_handler.captures(line) {
                    let method = parse_method(&cap[1]);
                    out.push(HttpEndpoint {
                        method,
                        raw_path: route_raw.to_string(),
                        normalized_path: normalize_route_path(route_raw),
                        file_path: file_path.to_string(),
                        line: idx as u32 + 1,
                        handler_name: cap[1].to_string(),
                        framework: "nextjs".to_string(),
                    });
                }
            }
        }
    }

    let nest_prefix = re_nest_ctrl
        .captures(source)
        .map(|c| c[1].trim().to_string())
        .unwrap_or_default();

    for (idx, line) in source.lines().enumerate() {
        let line_no = idx as u32 + 1;

        for cap in re_express.captures_iter(line) {
            let method = parse_method(&cap[1]);
            let raw = cap[2].to_string();
            let handler = cap
                .get(3)
                .map(|m| m.as_str().to_string())
                .unwrap_or_else(|| "handler".to_string());
            out.push(HttpEndpoint {
                method,
                normalized_path: normalize_route_path(&raw),
                raw_path: raw,
                file_path: file_path.to_string(),
                line: line_no,
                handler_name: handler,
                framework: "express/fastify".to_string(),
            });
        }

        if let Some(cap) = re_nest_verb.captures(line) {
            let method = parse_method(&cap[1]);
            let sub = cap.get(2).map(|m| m.as_str()).unwrap_or("");
            let combined = format!("/{nest_prefix}/{sub}");
            out.push(HttpEndpoint {
                method,
                normalized_path: normalize_route_path(&combined),
                raw_path: normalize_route_path(&combined),
                file_path: file_path.to_string(),
                line: line_no,
                handler_name: format!("@{}({})", &cap[1], sub),
                framework: "nestjs".to_string(),
            });
        }
    }
}

fn extract_python_routes(source: &str, file_path: &str, out: &mut Vec<HttpEndpoint>) {
    static RE_FASTAPI: OnceLock<Regex> = OnceLock::new();
    static RE_FLASK: OnceLock<Regex> = OnceLock::new();
    static RE_DJANGO: OnceLock<Regex> = OnceLock::new();

    let re_fastapi = RE_FASTAPI.get_or_init(|| {
        Regex::new(r#"@[a-zA-Z0-9_]+\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]"#).unwrap()
    });
    let re_flask = RE_FLASK.get_or_init(|| {
        Regex::new(r#"@[a-zA-Z0-9_]+\.route\(\s*['"]([^'"]+)['"](?:.*methods=\[([^\]]+)\])?"#).unwrap()
    });
    let re_django = RE_DJANGO.get_or_init(|| {
        Regex::new(r#"\bpath\(\s*['"]([^'"]+)['"]\s*,\s*([a-zA-Z0-9_.]+)"#).unwrap()
    });

    let lines: Vec<&str> = source.lines().collect();
    for (idx, line) in lines.iter().enumerate() {
        let line_no = idx as u32 + 1;

        if let Some(cap) = re_fastapi.captures(line) {
            let handler = next_python_def_name(&lines, idx + 1);
            let raw = cap[2].to_string();
            out.push(HttpEndpoint {
                method: parse_method(&cap[1]),
                normalized_path: normalize_route_path(&raw),
                raw_path: raw,
                file_path: file_path.to_string(),
                line: line_no,
                handler_name: handler,
                framework: "fastapi".to_string(),
            });
            continue;
        }

        if let Some(cap) = re_flask.captures(line) {
            let raw = cap[1].to_string();
            let handler = next_python_def_name(&lines, idx + 1);
            let method = cap
                .get(2)
                .and_then(|m| {
                    let s = m.as_str().replace(['\'', '"', ' '], "");
                    s.split(',').next().map(parse_method)
                })
                .unwrap_or(RouteMethod::Get);
            out.push(HttpEndpoint {
                method,
                normalized_path: normalize_route_path(&raw),
                raw_path: raw,
                file_path: file_path.to_string(),
                line: line_no,
                handler_name: handler,
                framework: "flask".to_string(),
            });
            continue;
        }

        if let Some(cap) = re_django.captures(line) {
            let raw = cap[1].to_string();
            out.push(HttpEndpoint {
                method: RouteMethod::Any,
                normalized_path: normalize_route_path(&raw),
                raw_path: raw,
                file_path: file_path.to_string(),
                line: line_no,
                handler_name: cap[2].to_string(),
                framework: "django".to_string(),
            });
        }
    }
}

fn next_python_def_name(lines: &[&str], start: usize) -> String {
    static RE_DEF: OnceLock<Regex> = OnceLock::new();
    let re = RE_DEF.get_or_init(|| Regex::new(r#"(?:async\s+)?def\s+([a-zA-Z0-9_]+)"#).unwrap());
    for line in lines.iter().skip(start).take(3) {
        if let Some(cap) = re.captures(line) {
            return cap[1].to_string();
        }
    }
    "handler".to_string()
}

fn extract_rust_routes(source: &str, file_path: &str, out: &mut Vec<HttpEndpoint>) {
    static RE_AXUM: OnceLock<Regex> = OnceLock::new();
    static RE_ACTIX: OnceLock<Regex> = OnceLock::new();

    let re_axum = RE_AXUM.get_or_init(|| {
        Regex::new(r#"\.route\(\s*"([^"]+)"\s*,\s*(get|post|put|patch|delete)\(\s*([a-zA-Z0-9_:]+)\s*\)"#).unwrap()
    });
    let re_actix = RE_ACTIX.get_or_init(|| {
        Regex::new(r#"#\[(get|post|put|patch|delete)\(\s*"([^"]+)"\s*\)\]"#).unwrap()
    });

    let lines: Vec<&str> = source.lines().collect();
    for (idx, line) in lines.iter().enumerate() {
        let line_no = idx as u32 + 1;

        for cap in re_axum.captures_iter(line) {
            let raw = cap[1].to_string();
            out.push(HttpEndpoint {
                method: parse_method(&cap[2]),
                normalized_path: normalize_route_path(&raw),
                raw_path: raw,
                file_path: file_path.to_string(),
                line: line_no,
                handler_name: cap[3].to_string(),
                framework: "axum".to_string(),
            });
        }

        if let Some(cap) = re_actix.captures(line) {
            let raw = cap[2].to_string();
            out.push(HttpEndpoint {
                method: parse_method(&cap[1]),
                normalized_path: normalize_route_path(&raw),
                raw_path: raw,
                file_path: file_path.to_string(),
                line: line_no,
                handler_name: next_rust_fn_name(&lines, idx + 1),
                framework: "actix".to_string(),
            });
        }
    }
}

fn next_rust_fn_name(lines: &[&str], start: usize) -> String {
    static RE_FN: OnceLock<Regex> = OnceLock::new();
    let re = RE_FN.get_or_init(|| Regex::new(r#"\bfn\s+([a-zA-Z0-9_]+)"#).unwrap());
    for line in lines.iter().skip(start).take(3) {
        if let Some(cap) = re.captures(line) {
            return cap[1].to_string();
        }
    }
    "handler".to_string()
}

fn looks_like_route(raw: &str) -> bool {
    raw.starts_with('/') || raw.contains("/api/") || raw.starts_with("http://") || raw.starts_with("https://")
}

#[cfg(test)]
mod tests {
    use super::*;
    use bb_protocol::{FileCategory, FileVisibility};

    fn dummy_file(path: &str, lang: Language) -> ScannedFile {
        ScannedFile {
            relative_path: path.to_string(),
            name: path.split('/').next_back().unwrap_or(path).to_string(),
            directory: String::new(),
            size_bytes: 0,
            line_count: 10,
            language: lang,
            category: FileCategory::Source,
            visibility: FileVisibility::Shown,
        }
    }

    #[test]
    fn normalizes_paths_across_frameworks() {
        assert_eq!(normalize_route_path("/api/users/${userId}/orders/"), "/api/users/:param/orders");
        assert_eq!(normalize_route_path("/api/users/:id/orders"), "/api/users/:param/orders");
        assert_eq!(normalize_route_path("/api/users/{user_id}/orders"), "/api/users/:param/orders");
        assert_eq!(normalize_route_path("/api/users/[id]/orders"), "/api/users/:param/orders");
        assert_eq!(normalize_route_path("api/users/<int:id>/orders/"), "/api/users/:param/orders");
    }

    #[test]
    fn matches_frontend_fetch_to_express_fastapi_and_axum() {
        let client_file = dummy_file("web/src/api/orders.ts", Language::TypeScript);
        let client_src = r#"
export function createOrder(payload: unknown) {
  return fetch('/api/v1/orders', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
"#;
        let express_file = dummy_file("server/routes/orders.ts", Language::TypeScript);
        let express_src = r#"router.post('/api/v1/orders', orderController.create);"#;

        let fastapi_file = dummy_file("py/routes/orders.py", Language::Python);
        let fastapi_src = "@router.post('/api/v1/orders')\nasync def create_order():\n    pass\n";

        let axum_file = dummy_file("rs/src/main.rs", Language::Rust);
        let axum_src = r#"let app = Router::new().route("/api/v1/orders", post(create_order));"#;

        let c_info = extract_source_routes(client_src, &client_file);
        assert_eq!(c_info.client_calls.len(), 1);
        assert_eq!(c_info.client_calls[0].method, RouteMethod::Post);

        let mut routes = Vec::new();
        routes.extend(extract_source_routes(express_src, &express_file).backend_routes);
        routes.extend(extract_source_routes(fastapi_src, &fastapi_file).backend_routes);
        routes.extend(extract_source_routes(axum_src, &axum_file).backend_routes);
        assert_eq!(routes.len(), 3);

        let edges = match_route_edges(&c_info.client_calls, &routes);
        assert_eq!(edges.len(), 3);
        assert!(edges.iter().all(|e| e.kind == EdgeKind::RouteCall));
    }
}
