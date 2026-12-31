use std::collections::HashMap;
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

    // Strip a leading JS variable base URL like `${API_BASE}/api/orders` BEFORE collapsing params,
    // so legitimate leading-parameter routes like `/:tenant/orders` or `/{org}/users` stay intact.
    static RE_JS_BASE_VAR: OnceLock<Regex> = OnceLock::new();
    let without_base = RE_JS_BASE_VAR
        .get_or_init(|| Regex::new(r"^\$\{[^}]+\}/").unwrap())
        .replace(path_only, "/");

    // Convert JS template variable `${...}` to `:param`
    static RE_JS_TMPL: OnceLock<Regex> = OnceLock::new();
    let s = RE_JS_TMPL
        .get_or_init(|| Regex::new(r"\$\{[^}]+\}").unwrap())
        .replace_all(&without_base, ":param");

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

    normalized.to_lowercase()
}

/// Inspects a source file on disk for outgoing HTTP calls and backend route definitions.
pub fn extract_file_routes(root: &Path, file: &ScannedFile) -> FileRouteInfo {
    extract_file_routes_with_clients(root, file, &[])
}

/// Inspects a source file on disk with optional custom API client identifiers from `.blackboxrc.json`.
pub fn extract_file_routes_with_clients(
    root: &Path,
    file: &ScannedFile,
    extra_client_names: &[String],
) -> FileRouteInfo {
    let full = root.join(&file.relative_path);
    let Ok(source) = fs::read_to_string(full) else {
        return FileRouteInfo::default();
    };
    extract_source_routes_with_clients(&source, file, extra_client_names)
}

/// Extracts outgoing HTTP calls and backend route definitions from source text.
pub fn extract_source_routes(source: &str, file: &ScannedFile) -> FileRouteInfo {
    extract_source_routes_with_clients(source, file, &[])
}

/// Extracts outgoing HTTP calls and backend route definitions with optional custom API client names.
pub fn extract_source_routes_with_clients(
    source: &str,
    file: &ScannedFile,
    extra_client_names: &[String],
) -> FileRouteInfo {
    let source = source.strip_prefix('\u{FEFF}').unwrap_or(source);
    let mut info = FileRouteInfo::default();

    match file.language {
        Language::TypeScript | Language::Tsx | Language::JavaScript | Language::Jsx => {
            extract_js_ts_client_calls(
                source,
                &file.relative_path,
                extra_client_names,
                &mut info.client_calls,
            );
            extract_js_ts_backend_routes(source, &file.relative_path, &mut info.backend_routes);
        }
        Language::Python => {
            extract_python_client_calls(source, &file.relative_path, &mut info.client_calls);
            extract_python_routes(source, &file.relative_path, &mut info.backend_routes);
        }
        Language::Rust => {
            extract_rust_client_calls(source, &file.relative_path, &mut info.client_calls);
            extract_rust_routes(source, &file.relative_path, &mut info.backend_routes);
        }
        Language::Go => {
            extract_go_routes(source, &file.relative_path, &mut info.backend_routes);
        }
        Language::Java => {
            extract_java_routes(source, &file.relative_path, &mut info.backend_routes);
        }
        Language::CSharp => {
            extract_csharp_routes(source, &file.relative_path, &mut info.backend_routes);
        }
        _ => {}
    }

    info
}

/// Returns the app-scoping prefix for route matching inside monorepos (e.g. `fixtures/showcase-app`).
/// Recognizes both `<monorepo>/frontend/...` and `<monorepo>/apps/web/...` layouts.
fn app_scope_prefix(file_path: &str) -> &str {
    // Handle `.../apps/<app>/...` and `.../packages/<pkg>/...` so sibling web/api apps stay paired
    for group in ["apps/", "packages/", "services/"] {
        if let Some(pos) = file_path.find(group) {
            if pos == 0 || file_path.as_bytes()[pos - 1] == b'/' {
                return file_path[..pos].trim_end_matches('/');
            }
        }
    }
    for marker in [
        "/frontend/",
        "/backend-",
        "/backend/",
        "/server/",
        "/client/",
        "/api/",
        "/web/",
        "/src/",
    ] {
        if let Some(idx) = file_path.find(marker) {
            return &file_path[..idx];
        }
    }
    ""
}

/// Matches frontend HTTP client calls against backend routes to emit `RouteCall` graph edges.
/// Indexed by `normalized_path` (`O(C + R)`) and scoped to matching app roots inside monorepos.
pub fn match_route_edges(
    client_calls: &[ClientHttpCall],
    backend_routes: &[HttpEndpoint],
) -> Vec<GraphEdge> {
    let mut by_path: HashMap<&str, Vec<&HttpEndpoint>> = HashMap::new();
    for route in backend_routes {
        by_path
            .entry(route.normalized_path.as_str())
            .or_default()
            .push(route);
    }

    let mut edges = Vec::new();
    for call in client_calls {
        let Some(candidates) = by_path.get(call.normalized_path.as_str()) else {
            continue;
        };
        let call_scope = app_scope_prefix(&call.file_path);
        let has_same_scope = !call_scope.is_empty()
            && candidates
                .iter()
                .any(|r| app_scope_prefix(&r.file_path) == call_scope);

        for route in candidates {
            if call.file_path == route.file_path {
                continue;
            }
            if has_same_scope && app_scope_prefix(&route.file_path) != call_scope {
                continue;
            }
            let method_matches = call.method == RouteMethod::Any
                || route.method == RouteMethod::Any
                || call.method == route.method;
            if !method_matches {
                continue;
            }
            edges.push(GraphEdge {
                source: call.file_path.clone(),
                target: route.file_path.clone(),
                kind: EdgeKind::RouteCall,
                label: format!("{} {}", method_label(route.method), route.raw_path),
                line: call.line,
                target_line: Some(route.line),
                is_type_only: false,
                is_cycle_edge: false,
                is_backwards_edge: false,
                is_rule_violation: false,
                rule_violation: None,
            });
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

fn is_comment_line(line: &str, is_python: bool) -> bool {
    let t = line.trim_start();
    if is_python {
        t.starts_with('#')
    } else {
        t.starts_with("//") || t.starts_with("/*") || t.starts_with("* ") || t == "*"
    }
}

fn extract_js_ts_client_calls(
    source: &str,
    file_path: &str,
    extra_client_names: &[String],
    out: &mut Vec<ClientHttpCall>,
) {
    static RE_FETCH: OnceLock<Regex> = OnceLock::new();
    static RE_AXIOS: OnceLock<Regex> = OnceLock::new();
    static RE_METHOD_OPT: OnceLock<Regex> = OnceLock::new();

    let re_fetch = RE_FETCH
        .get_or_init(|| Regex::new(r#"\bfetch\(\s*['"`]([^'"`]+)['"`]"#).unwrap());
    let re_axios = RE_AXIOS.get_or_init(|| {
        Regex::new(r#"\b(?:axios|apiClient|http|client)\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]"#).unwrap()
    });
    let re_method = RE_METHOD_OPT.get_or_init(|| {
        Regex::new(r#"(?i)method\s*:\s*['"](GET|POST|PUT|PATCH|DELETE)['"]"#).unwrap()
    });

    let extra_re = if extra_client_names.is_empty() {
        None
    } else {
        const BUILTIN_CLIENTS: &[&str] = &["axios", "apiClient", "http", "client"];
        let escaped: Vec<String> = extra_client_names
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty() && !BUILTIN_CLIENTS.contains(s))
            .map(regex::escape)
            .collect();
        if escaped.is_empty() {
            None
        } else {
            Regex::new(&format!(
                r#"\b(?:{})\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]"#,
                escaped.join("|")
            ))
            .ok()
        }
    };

    let lines: Vec<&str> = source.lines().collect();
    for (idx, line) in lines.iter().enumerate() {
        if is_comment_line(line, false) {
            continue;
        }
        let line_no = idx as u32 + 1;

        // Capture both single-line `fetch('/x')` and multi-line `fetch(\n  '/x',\n  { method: 'POST' }\n)`
        let mut matched_fetch = false;
        for cap in re_fetch.captures_iter(line) {
            matched_fetch = true;
            let raw = cap[1].to_string();
            if !looks_like_route(&raw) {
                continue;
            }
            let call_start = cap.get(0).map(|m| m.start()).unwrap_or(0);
            let method = extract_fetch_method(&lines, idx, call_start, re_method);
            out.push(ClientHttpCall {
                method,
                normalized_path: normalize_route_path(&raw),
                raw_path: raw,
                file_path: file_path.to_string(),
                line: line_no,
            });
        }
        if !matched_fetch {
            let trimmed_end = line.trim_end();
            if let Some(before) = trimmed_end.strip_suffix("fetch(") {
                let boundary_ok = before
                    .chars()
                    .next_back()
                    .is_none_or(|c| !c.is_alphanumeric() && c != '_' && c != '$');
                if boundary_ok {
                    if let Some(next_line) = lines.get(idx + 1) {
                        static RE_QUOTED_FIRST: OnceLock<Regex> = OnceLock::new();
                        let re_q = RE_QUOTED_FIRST
                            .get_or_init(|| Regex::new(r#"^\s*['"`]([^'"`]+)['"`]"#).unwrap());
                        if let Some(cap) = re_q.captures(next_line) {
                            let raw = cap[1].to_string();
                            if looks_like_route(&raw) {
                                let call_start = before.len();
                                let method = extract_fetch_method(&lines, idx, call_start, re_method);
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
                }
            }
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

        if let Some(ref re) = extra_re {
            for cap in re.captures_iter(line) {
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

        // Generic fetch wrapper helpers: e.g. `request<Project>('/api/projects', { method: 'POST' })`,
        // `apiFetch('/api/users')`, `fetchJson('/api/tasks')`, `fetcher('/api/items')`
        static RE_WRAPPER: OnceLock<Regex> = OnceLock::new();
        let re_wrapper = RE_WRAPPER.get_or_init(|| {
            Regex::new(r#"\b(?:request|apiFetch|fetchJson|httpRequest|httpFetch|apiCall|apiRequest|fetcher)(?:<[^>\n]+>)?\(\s*['"`]([^'"`]+)['"`]"#).unwrap()
        });
        for cap in re_wrapper.captures_iter(line) {
            let raw = cap[1].to_string();
            if !looks_like_route(&raw) {
                continue;
            }
            let call_start = cap.get(0).map(|m| m.start()).unwrap_or(0);
            let method = extract_fetch_method(&lines, idx, call_start, re_method);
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

fn extract_fetch_method(lines: &[&str], idx: usize, call_start: usize, re_method: &Regex) -> RouteMethod {
    let window_end = (idx + 8).min(lines.len());
    let mut window = String::new();
    let mut depth = 0i32;
    let mut started = false;
    let mut done = false;
    let mut in_quote: Option<char> = None;
    let mut in_block_comment = false;
    for (w_off, wline) in lines[idx..window_end].iter().enumerate() {
        let slice = if w_off == 0 {
            wline.get(call_start..).unwrap_or(wline)
        } else {
            *wline
        };
        let mut chars = slice.chars().peekable();
        let mut escaped = false;
        while let Some(ch) = chars.next() {
            if in_block_comment {
                if ch == '*' && chars.peek() == Some(&'/') {
                    chars.next();
                    in_block_comment = false;
                }
                continue;
            }
            if let Some(q) = in_quote {
                window.push(ch);
                if escaped {
                    escaped = false;
                } else if ch == '\\' {
                    escaped = true;
                } else if ch == q {
                    in_quote = None;
                }
                continue;
            }
            if ch == '/' && chars.peek() == Some(&'/') {
                break;
            }
            if ch == '/' && chars.peek() == Some(&'*') {
                chars.next();
                in_block_comment = true;
                continue;
            }
            if ch == '\'' || ch == '"' || ch == '`' {
                in_quote = Some(ch);
                window.push(ch);
                continue;
            }
            window.push(ch);
            if ch == '(' {
                started = true;
                depth += 1;
            } else if ch == ')' && started {
                depth -= 1;
                if depth == 0 {
                    done = true;
                    break;
                }
            }
        }
        window.push(' ');
        if done {
            break;
        }
    }
    re_method
        .captures(&window)
        .map(|m| parse_method(&m[1]))
        .unwrap_or(RouteMethod::Get)
}

fn extract_python_client_calls(source: &str, file_path: &str, out: &mut Vec<ClientHttpCall>) {
    static RE_PY_HTTP: OnceLock<Regex> = OnceLock::new();
    let re = RE_PY_HTTP.get_or_init(|| {
        Regex::new(r#"\b(?:requests|httpx|client|session)\.(get|post|put|patch|delete)\(\s*[fFrR]?['"]([^'"]+)['"]"#)
            .unwrap()
    });
    for (idx, line) in source.lines().enumerate() {
        if is_comment_line(line, true) {
            continue;
        }
        for cap in re.captures_iter(line) {
            let raw = cap[2].to_string();
            if !looks_like_route(&raw) {
                continue;
            }
            out.push(ClientHttpCall {
                method: parse_method(&cap[1]),
                normalized_path: normalize_route_path(&raw),
                raw_path: raw,
                file_path: file_path.to_string(),
                line: idx as u32 + 1,
            });
        }
    }
}

fn extract_rust_client_calls(source: &str, file_path: &str, out: &mut Vec<ClientHttpCall>) {
    static RE_REQWEST: OnceLock<Regex> = OnceLock::new();
    let re = RE_REQWEST.get_or_init(|| {
        Regex::new(r#"\.(get|post|put|patch|delete)\(\s*(?:format!\(\s*)?"([^"]+)""#).unwrap()
    });
    let active = strip_rust_test_section(source);
    for (idx, line) in active.lines().enumerate() {
        if is_comment_line(line, false) {
            continue;
        }
        if !line.contains("http") && !line.contains("client") && !line.contains("reqwest") && !line.contains("/api/") {
            continue;
        }
        for cap in re.captures_iter(line) {
            let raw = cap[2].to_string();
            if !looks_like_route(&raw) {
                continue;
            }
            out.push(ClientHttpCall {
                method: parse_method(&cap[1]),
                normalized_path: normalize_route_path(&raw),
                raw_path: raw,
                file_path: file_path.to_string(),
                line: idx as u32 + 1,
            });
        }
    }
}

fn strip_nextjs_route_groups(route_path: &str) -> String {
    let segs: Vec<&str> = route_path
        .split('/')
        .filter(|s| {
            !s.is_empty()
                && !(s.starts_with('(') && s.ends_with(')'))
                && !s.starts_with('@')
        })
        .collect();
    if segs.is_empty() {
        "/".to_string()
    } else {
        format!("/{}", segs.join("/"))
    }
}

fn join_route_prefix(prefix: &str, sub: &str) -> String {
    let p = prefix.trim().trim_end_matches('/');
    let s = sub.trim().trim_start_matches('/');
    if p.is_empty() {
        if s.is_empty() {
            "/".to_string()
        } else {
            format!("/{s}")
        }
    } else if s.is_empty() {
        if p.starts_with('/') {
            p.to_string()
        } else {
            format!("/{p}")
        }
    } else {
        let joined = format!("{p}/{s}");
        if joined.starts_with('/') {
            joined
        } else {
            format!("/{joined}")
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
        .get_or_init(|| Regex::new(r#"@Controller\(\s*(?:['"]([^'"]*)['"])?\s*\)"#).unwrap());
    let re_nest_verb = RE_NEST_VERB.get_or_init(|| {
        Regex::new(r#"@(Get|Post|Put|Patch|Delete)\(\s*(?:['"]([^'"]*)['"])?\s*\)"#).unwrap()
    });
    let re_next_handler = RE_NEXT_HANDLER.get_or_init(|| {
        Regex::new(r#"export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b"#)
            .unwrap()
    });

    // Next.js App Router: `.../app/**/route.ts` (strip `(group)` and `@slot` segments)
    let lower_path = file_path.to_ascii_lowercase();
    let suffix_len = if lower_path.ends_with("/route.ts") || lower_path.ends_with("/route.js") {
        "/route.ts".len()
    } else {
        0
    };
    if suffix_len > 0 {
        let base_route = if let Some(after) = lower_path.strip_prefix("app/") {
            let end = after.len() + "app".len() - suffix_len;
            Some(strip_nextjs_route_groups(&file_path["app".len()..end]))
        } else if let Some(app_idx) = lower_path.find("/app/") {
            let after_app = &file_path[app_idx + "/app".len()..file_path.len() - suffix_len];
            Some(strip_nextjs_route_groups(after_app))
        } else if lower_path.starts_with("api/") {
            Some(strip_nextjs_route_groups(
                &file_path[..file_path.len() - suffix_len],
            ))
        } else if let Some(api_idx) = lower_path.find("/api/") {
            Some(strip_nextjs_route_groups(
                &file_path[api_idx..file_path.len() - suffix_len],
            ))
        } else {
            None
        };
        if let Some(route_raw) = base_route {
            for (idx, line) in source.lines().enumerate() {
                if is_comment_line(line, false) {
                    continue;
                }
                if let Some(cap) = re_next_handler.captures(line) {
                    let method = parse_method(&cap[1]);
                    out.push(HttpEndpoint {
                        method,
                        raw_path: route_raw.clone(),
                        normalized_path: normalize_route_path(&route_raw),
                        file_path: file_path.to_string(),
                        line: idx as u32 + 1,
                        handler_name: cap[1].to_string(),
                        framework: "nextjs".to_string(),
                    });
                }
            }
        }
    }

    // SvelteKit endpoints: `.../src/routes/**/+server.ts` (strip `(group)` segments)
    if lower_path.ends_with("/+server.ts") || lower_path.ends_with("/+server.js") {
        let svelte_suffix = "/+server.ts".len();
        let route_raw = if lower_path.starts_with("routes/") {
            let after_routes = &file_path["routes".len()..file_path.len() - svelte_suffix];
            strip_nextjs_route_groups(after_routes)
        } else if let Some(routes_idx) = lower_path.find("/routes/") {
            let after_routes =
                &file_path[routes_idx + "/routes".len()..file_path.len() - svelte_suffix];
            strip_nextjs_route_groups(after_routes)
        } else {
            "/".to_string()
        };
        for (idx, line) in source.lines().enumerate() {
            if is_comment_line(line, false) {
                continue;
            }
            if let Some(cap) = re_next_handler.captures(line) {
                let method = parse_method(&cap[1]);
                out.push(HttpEndpoint {
                    method,
                    raw_path: route_raw.clone(),
                    normalized_path: normalize_route_path(&route_raw),
                    file_path: file_path.to_string(),
                    line: idx as u32 + 1,
                    handler_name: cap[1].to_string(),
                    framework: "sveltekit".to_string(),
                });
            }
        }
    }

    // Remix resource routes: `.../routes/*.ts(x)` exporting `loader` / `action`
    let is_remix_file = source.contains("@remix-run/");
    let remix_routes_after = if lower_path.starts_with("routes/") {
        Some(&file_path["routes".len()..])
    } else {
        lower_path
            .find("/routes/")
            .map(|routes_idx| &file_path[routes_idx + "/routes".len()..])
    };
    if is_remix_file {
        if let Some(after) = remix_routes_after {
        static RE_REMIX_EXPORT: OnceLock<Regex> = OnceLock::new();
        let re_remix = RE_REMIX_EXPORT.get_or_init(|| {
            Regex::new(r#"export\s+(?:async\s+)?(?:function|const)\s+(loader|action)\b"#).unwrap()
        });
        let trimmed = after
            .rsplit_once('.')
            .map(|(stem, _)| stem)
            .unwrap_or(after)
            .replace('.', "/");
        let route_raw = if trimmed.ends_with("/_index") || trimmed == "/_index" {
            "/".to_string()
        } else {
            trimmed.replace('$', ":")
        };
        for (idx, line) in source.lines().enumerate() {
            if is_comment_line(line, false) {
                continue;
            }
            if let Some(cap) = re_remix.captures(line) {
                let method = if &cap[1] == "loader" {
                    RouteMethod::Get
                } else {
                    RouteMethod::Post
                };
                out.push(HttpEndpoint {
                    method,
                    raw_path: route_raw.clone(),
                    normalized_path: normalize_route_path(&route_raw),
                    file_path: file_path.to_string(),
                    line: idx as u32 + 1,
                    handler_name: cap[1].to_string(),
                    framework: "remix".to_string(),
                });
            }
        }
        }
    }

    let is_hono = source.contains("from 'hono'")
        || source.contains("from \"hono\"")
        || source.contains("new Hono(");
    let express_or_hono = if is_hono { "hono" } else { "express/fastify" };

    // Collect Express/Fastify `app.use('/prefix', router)` mount prefixes declared in the same file
    static RE_USE_MOUNT: OnceLock<Regex> = OnceLock::new();
    let re_use_mount = RE_USE_MOUNT.get_or_init(|| {
        Regex::new(r#"\b(?:app|server|fastify)\.use\(\s*['"`](/[^'"`]*)['"`]\s*,\s*([a-zA-Z0-9_$]+)"#)
            .unwrap()
    });
    let mut router_prefixes: HashMap<String, String> = HashMap::new();
    for line in source.lines() {
        if is_comment_line(line, false) {
            continue;
        }
        if let Some(cap) = re_use_mount.captures(line) {
            router_prefixes.insert(cap[2].to_string(), cap[1].to_string());
        }
    }

    let custom_express_re = {
        let mut names: Vec<String> = router_prefixes
            .keys()
            .filter(|k| !matches!(k.as_str(), "app" | "router" | "fastify" | "server"))
            .map(|k| regex::escape(k))
            .collect();
        names.sort();
        if names.is_empty() {
            None
        } else {
            Regex::new(&format!(
                r#"\b(?:{})\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`](?:\s*,\s*([a-zA-Z0-9_$.]+))?"#,
                names.join("|")
            ))
            .ok()
        }
    };

    let mut current_nest_prefix = String::new();
    for (idx, line) in source.lines().enumerate() {
        if is_comment_line(line, false) {
            continue;
        }
        let line_no = idx as u32 + 1;

        if let Some(ctrl_cap) = re_nest_ctrl.captures(line) {
            current_nest_prefix = ctrl_cap
                .get(1)
                .map(|m| m.as_str().trim().to_string())
                .unwrap_or_default();
        }

        let mut handle_express_cap = |cap: regex::Captures<'_>| {
            let method = parse_method(&cap[1]);
            let raw_sub = cap[2].to_string();
            // Skip Express config getters like `app.get('port')` or `app.get('env')`
            if !looks_like_route(&raw_sub) {
                return;
            }
            let full_match = cap.get(0).map(|m| m.as_str()).unwrap_or("");
            let receiver = full_match.split('.').next().unwrap_or("");
            let raw = if let Some(prefix) = router_prefixes.get(receiver) {
                join_route_prefix(prefix, &raw_sub)
            } else {
                raw_sub
            };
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
                framework: express_or_hono.to_string(),
            });
        };
        for cap in re_express.captures_iter(line) {
            handle_express_cap(cap);
        }
        if let Some(ref re_custom) = custom_express_re {
            for cap in re_custom.captures_iter(line) {
                handle_express_cap(cap);
            }
        }

        if let Some(cap) = re_nest_verb.captures(line) {
            let method = parse_method(&cap[1]);
            let sub = cap.get(2).map(|m| m.as_str()).unwrap_or("");
            let combined = join_route_prefix(&current_nest_prefix, sub);
            out.push(HttpEndpoint {
                method,
                normalized_path: normalize_route_path(&combined),
                raw_path: combined,
                file_path: file_path.to_string(),
                line: line_no,
                handler_name: format!("@{}({})", &cap[1], sub),
                framework: "nestjs".to_string(),
            });
        }
    }
}

fn extract_python_routes(source: &str, file_path: &str, out: &mut Vec<HttpEndpoint>) {
    static RE_ROUTER_PREFIX: OnceLock<Regex> = OnceLock::new();
    static RE_FASTAPI: OnceLock<Regex> = OnceLock::new();
    static RE_FLASK: OnceLock<Regex> = OnceLock::new();
    static RE_DJANGO: OnceLock<Regex> = OnceLock::new();

    let re_prefix = RE_ROUTER_PREFIX.get_or_init(|| {
        Regex::new(r#"([a-zA-Z0-9_]+)\s*=\s*APIRouter\([^)]*prefix\s*=\s*['"]([^'"]+)['"]"#)
            .unwrap()
    });
    let re_fastapi = RE_FASTAPI.get_or_init(|| {
        Regex::new(r#"@([a-zA-Z0-9_]+)\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]"#).unwrap()
    });
    let re_flask = RE_FLASK.get_or_init(|| {
        Regex::new(r#"@[a-zA-Z0-9_]+\.route\(\s*['"]([^'"]+)['"](?:.*methods=\[([^\]]+)\])?"#).unwrap()
    });
    let re_django = RE_DJANGO.get_or_init(|| {
        Regex::new(r#"\bpath\(\s*['"]([^'"]+)['"]\s*,\s*([a-zA-Z0-9_.]+)"#).unwrap()
    });

    let mut router_prefixes: HashMap<String, String> = HashMap::new();
    for cap in re_prefix.captures_iter(source) {
        router_prefixes.insert(cap[1].to_string(), cap[2].trim().to_string());
    }
    let is_django_urls = file_path.to_ascii_lowercase().ends_with("urls.py")
        || source.contains("django.urls");

    let lines: Vec<&str> = source.lines().collect();
    for (idx, line) in lines.iter().enumerate() {
        if is_comment_line(line, true) {
            continue;
        }
        let line_no = idx as u32 + 1;

        if let Some(cap) = re_fastapi.captures(line) {
            let handler = next_python_def_name(&lines, idx + 1);
            let receiver = &cap[1];
            let sub = cap[3].to_string();
            let raw = match router_prefixes.get(receiver) {
                Some(prefix) if !prefix.is_empty() => join_route_prefix(prefix, &sub),
                _ => sub,
            };
            out.push(HttpEndpoint {
                method: parse_method(&cap[2]),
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
            let methods: Vec<RouteMethod> = cap
                .get(2)
                .map(|m| {
                    m.as_str()
                        .replace(['\'', '"', ' '], "")
                        .split(',')
                        .filter(|s| !s.is_empty())
                        .map(parse_method)
                        .collect()
                })
                .filter(|v: &Vec<RouteMethod>| !v.is_empty())
                .unwrap_or_else(|| vec![RouteMethod::Get]);
            for method in methods {
                out.push(HttpEndpoint {
                    method,
                    normalized_path: normalize_route_path(&raw),
                    raw_path: raw.clone(),
                    file_path: file_path.to_string(),
                    line: line_no,
                    handler_name: handler.clone(),
                    framework: "flask".to_string(),
                });
            }
            continue;
        }

        if is_django_urls {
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

fn strip_rust_test_section(source: &str) -> String {
    // Strip only `#[cfg(test)]` modules/items by tracking brace depth, preserving
    // any production code that appears after a mid-file test block.
    let mut out = String::with_capacity(source.len());
    let mut skip_pending = false;
    let mut skipping = false;
    let mut brace_depth = 0i32;
    let mut saw_open_brace = false;

    for line in source.lines() {
        let trimmed = line.trim();
        if skipping {
            for ch in line.chars() {
                if ch == '{' {
                    brace_depth += 1;
                    saw_open_brace = true;
                } else if ch == '}' {
                    brace_depth -= 1;
                }
            }
            if saw_open_brace && brace_depth <= 0 {
                skipping = false;
                saw_open_brace = false;
                brace_depth = 0;
            }
            out.push('\n');
            continue;
        }
        if skip_pending {
            if trimmed.is_empty() || trimmed.starts_with("//") || trimmed.starts_with("#[") {
                out.push('\n');
                continue;
            }
            skip_pending = false;
            if trimmed.contains('{') {
                skipping = true;
                for ch in line.chars() {
                    if ch == '{' {
                        brace_depth += 1;
                        saw_open_brace = true;
                    } else if ch == '}' {
                        brace_depth -= 1;
                    }
                }
                if saw_open_brace && brace_depth <= 0 {
                    skipping = false;
                    saw_open_brace = false;
                    brace_depth = 0;
                }
                out.push('\n');
                continue;
            }
            if trimmed.ends_with(';') {
                out.push('\n');
                continue;
            }
        }
        if trimmed == "#[cfg(test)]" || trimmed.starts_with("#[cfg(test)] ") {
            skip_pending = true;
            if let Some(rest) = trimmed.strip_prefix("#[cfg(test)] ") {
                if rest.contains('{') {
                    skip_pending = false;
                    skipping = true;
                    for ch in rest.chars() {
                        if ch == '{' {
                            brace_depth += 1;
                            saw_open_brace = true;
                        } else if ch == '}' {
                            brace_depth -= 1;
                        }
                    }
                    if saw_open_brace && brace_depth <= 0 {
                        skipping = false;
                        saw_open_brace = false;
                        brace_depth = 0;
                    }
                } else if rest.ends_with(';') {
                    skip_pending = false;
                }
            }
            out.push('\n');
            continue;
        }
        out.push_str(line);
        out.push('\n');
    }
    out
}

fn extract_rust_routes(source: &str, file_path: &str, out: &mut Vec<HttpEndpoint>) {
    static RE_AXUM: OnceLock<Regex> = OnceLock::new();
    static RE_AXUM_VERB: OnceLock<Regex> = OnceLock::new();
    static RE_ACTIX: OnceLock<Regex> = OnceLock::new();

    let re_axum = RE_AXUM
        .get_or_init(|| Regex::new(r#"\.route\(\s*"([^"]+)"\s*,\s*([^;\n]+)"#).unwrap());
    let re_axum_verb = RE_AXUM_VERB
        .get_or_init(|| Regex::new(r#"\b(get|post|put|patch|delete)\(\s*([a-zA-Z0-9_:]+)\s*\)"#).unwrap());
    let re_actix = RE_ACTIX.get_or_init(|| {
        Regex::new(r#"#\[(get|post|put|patch|delete)\(\s*"([^"]+)"\s*\)\]"#).unwrap()
    });

    let active_source = strip_rust_test_section(source);
    let lines: Vec<&str> = active_source.lines().collect();
    for (idx, line) in lines.iter().enumerate() {
        if is_comment_line(line, false) {
            continue;
        }
        let line_no = idx as u32 + 1;

        for cap in re_axum.captures_iter(line) {
            let raw = cap[1].to_string();
            let chain = &cap[2];
            for vcap in re_axum_verb.captures_iter(chain) {
                out.push(HttpEndpoint {
                    method: parse_method(&vcap[1]),
                    normalized_path: normalize_route_path(&raw),
                    raw_path: raw.clone(),
                    file_path: file_path.to_string(),
                    line: line_no,
                    handler_name: vcap[2].to_string(),
                    framework: "axum".to_string(),
                });
            }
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

fn extract_go_routes(source: &str, file_path: &str, out: &mut Vec<HttpEndpoint>) {
    static RE_GIN: OnceLock<Regex> = OnceLock::new();
    static RE_CHI: OnceLock<Regex> = OnceLock::new();

    let re_gin = RE_GIN.get_or_init(|| {
        Regex::new(r#"\.\b(GET|POST|PUT|PATCH|DELETE)\(\s*"([^"]+)"(?:\s*,\s*([a-zA-Z0-9_.]+))?"#)
            .unwrap()
    });
    let re_chi = RE_CHI.get_or_init(|| {
        Regex::new(r#"\.\b(Get|Post|Put|Patch|Delete)\(\s*"([^"]+)"(?:\s*,\s*([a-zA-Z0-9_.]+))?"#)
            .unwrap()
    });

    for (idx, line) in source.lines().enumerate() {
        if is_comment_line(line, false) {
            continue;
        }
        let line_no = idx as u32 + 1;
        for cap in re_gin.captures_iter(line) {
            let raw = cap[2].to_string();
            if !looks_like_route(&raw) {
                continue;
            }
            out.push(HttpEndpoint {
                method: parse_method(&cap[1]),
                normalized_path: normalize_route_path(&raw),
                raw_path: raw,
                file_path: file_path.to_string(),
                line: line_no,
                handler_name: cap.get(3).map(|m| m.as_str().to_string()).unwrap_or_else(|| "handler".to_string()),
                framework: "gin".to_string(),
            });
        }
        for cap in re_chi.captures_iter(line) {
            let raw = cap[2].to_string();
            if !looks_like_route(&raw) {
                continue;
            }
            out.push(HttpEndpoint {
                method: parse_method(&cap[1]),
                normalized_path: normalize_route_path(&raw),
                raw_path: raw,
                file_path: file_path.to_string(),
                line: line_no,
                handler_name: cap.get(3).map(|m| m.as_str().to_string()).unwrap_or_else(|| "handler".to_string()),
                framework: "chi".to_string(),
            });
        }
    }
}

fn extract_java_routes(source: &str, file_path: &str, out: &mut Vec<HttpEndpoint>) {
    static RE_REQ_MAP: OnceLock<Regex> = OnceLock::new();
    static RE_VERB_MAP: OnceLock<Regex> = OnceLock::new();
    static RE_JAVA_METHOD: OnceLock<Regex> = OnceLock::new();

    let re_req_map = RE_REQ_MAP.get_or_init(|| {
        Regex::new(r#"@RequestMapping\(\s*(?:value\s*=\s*|path\s*=\s*)?"([^"]*)""#).unwrap()
    });
    let re_verb_map = RE_VERB_MAP.get_or_init(|| {
        Regex::new(r#"@(Get|Post|Put|Patch|Delete)Mapping\(\s*(?:(?:value|path)\s*=\s*)?"([^"]*)""#)
            .unwrap()
    });
    let re_java_method = RE_JAVA_METHOD
        .get_or_init(|| Regex::new(r#"\b([a-zA-Z_][a-zA-Z0-9_]*)\s*\("#).unwrap());

    let mut class_prefix = String::new();
    let mut saw_class = false;
    let lines: Vec<&str> = source.lines().collect();
    for (idx, line) in lines.iter().enumerate() {
        if is_comment_line(line, false) {
            continue;
        }
        let line_no = idx as u32 + 1;
        let trimmed = line.trim();
        if trimmed.contains(" class ") || trimmed.starts_with("class ") {
            saw_class = true;
        }
        if let Some(cap) = re_req_map.captures(line) {
            // Only class-level @RequestMapping sets class_prefix; method-level ones must not overwrite it.
            if !saw_class {
                class_prefix = cap[1].trim().to_string();
            } else {
                let sub = cap[1].trim();
                let raw = join_route_prefix(&class_prefix, sub);
                let upper_line = line.to_ascii_uppercase();
                let method = if upper_line.contains("REQUESTMETHOD.POST") {
                    RouteMethod::Post
                } else if upper_line.contains("REQUESTMETHOD.PUT") {
                    RouteMethod::Put
                } else if upper_line.contains("REQUESTMETHOD.PATCH") {
                    RouteMethod::Patch
                } else if upper_line.contains("REQUESTMETHOD.DELETE") {
                    RouteMethod::Delete
                } else {
                    RouteMethod::Get
                };
                out.push(HttpEndpoint {
                    method,
                    normalized_path: normalize_route_path(&raw),
                    raw_path: raw,
                    file_path: file_path.to_string(),
                    line: line_no,
                    handler_name: "handler".to_string(),
                    framework: "spring".to_string(),
                });
            }
            continue;
        }
        if let Some(cap) = re_verb_map.captures(line) {
            let sub = cap[2].trim();
            let raw = join_route_prefix(&class_prefix, sub);
            let handler = lines
                .iter()
                .skip(idx + 1)
                .take(4)
                .find_map(|l| {
                    let t = l.trim();
                    if t.starts_with('@') || t.is_empty() {
                        None
                    } else {
                        re_java_method.captures(t).map(|c| c[1].to_string())
                    }
                })
                .unwrap_or_else(|| "handler".to_string());
            out.push(HttpEndpoint {
                method: parse_method(&cap[1]),
                normalized_path: normalize_route_path(&raw),
                raw_path: raw,
                file_path: file_path.to_string(),
                line: line_no,
                handler_name: handler,
                framework: "spring".to_string(),
            });
        }
    }
}

fn extract_csharp_routes(source: &str, file_path: &str, out: &mut Vec<HttpEndpoint>) {
    static RE_ROUTE_ATTR: OnceLock<Regex> = OnceLock::new();
    static RE_HTTP_ATTR: OnceLock<Regex> = OnceLock::new();
    static RE_MINIMAL: OnceLock<Regex> = OnceLock::new();

    let re_route_attr = RE_ROUTE_ATTR
        .get_or_init(|| Regex::new(r#"\[Route\(\s*"([^"]+)"\s*\)\]"#).unwrap());
    let re_http_attr = RE_HTTP_ATTR.get_or_init(|| {
        Regex::new(r#"\[Http(Get|Post|Put|Patch|Delete)(?:\(\s*"([^"]*)"\s*\))?\]"#).unwrap()
    });
    let re_minimal = RE_MINIMAL.get_or_init(|| {
        Regex::new(r#"\.Map(Get|Post|Put|Patch|Delete)\(\s*"([^"]+)""#).unwrap()
    });

    static RE_CS_CLASS: OnceLock<Regex> = OnceLock::new();
    let re_cs_class = RE_CS_CLASS
        .get_or_init(|| Regex::new(r#"\bclass\s+([A-Za-z_][A-Za-z0-9_]*)"#).unwrap());
    let controller_name = re_cs_class.captures(source).and_then(|c| {
        let cls = &c[1];
        let stripped = cls
            .strip_suffix("Controller")
            .or_else(|| cls.strip_suffix("controller"))
            .unwrap_or(cls);
        (!stripped.is_empty()).then(|| stripped.to_ascii_lowercase())
    });

    let mut ctrl_prefix = String::new();
    for (idx, line) in source.lines().enumerate() {
        if is_comment_line(line, false) {
            continue;
        }
        let line_no = idx as u32 + 1;
        if let Some(cap) = re_route_attr.captures(line) {
            let mut prefix = cap[1].trim().to_string();
            if let Some(ref cname) = controller_name {
                // Replace case-insensitive `[controller]` token before normalization
                let lower = prefix.to_ascii_lowercase();
                if let Some(pos) = lower.find("[controller]") {
                    prefix = format!(
                        "{}{}{}",
                        &prefix[..pos],
                        cname,
                        &prefix[pos + "[controller]".len()..]
                    );
                }
            }
            ctrl_prefix = prefix;
            continue;
        }
        if let Some(cap) = re_http_attr.captures(line) {
            let sub = cap.get(2).map(|m| m.as_str()).unwrap_or("");
            let raw = join_route_prefix(&ctrl_prefix, sub);
            out.push(HttpEndpoint {
                method: parse_method(&cap[1]),
                normalized_path: normalize_route_path(&raw),
                raw_path: raw,
                file_path: file_path.to_string(),
                line: line_no,
                handler_name: format!("Http{}", &cap[1]),
                framework: "aspnet".to_string(),
            });
            continue;
        }
        for cap in re_minimal.captures_iter(line) {
            let raw = cap[2].to_string();
            if !looks_like_route(&raw) {
                continue;
            }
            out.push(HttpEndpoint {
                method: parse_method(&cap[1]),
                normalized_path: normalize_route_path(&raw),
                raw_path: raw,
                file_path: file_path.to_string(),
                line: line_no,
                handler_name: format!("Map{}", &cap[1]),
                framework: "aspnet".to_string(),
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
    raw.starts_with('/')
        || raw.starts_with("${")
        || raw.contains("/api/")
        || raw.starts_with("http://")
        || raw.starts_with("https://")
}

/// Extracts async queue/event/WebSocket producers and consumers and links matching pairs
/// across files (BullMQ / Redis pub-sub / Socket.IO / Celery).
pub fn match_async_and_db_edges(files: &[(String, String, bool)]) -> Vec<GraphEdge> {
    // files: (relative_path, source_text, is_db_schema_file)
    static RE_QUEUE_PRODUCER: OnceLock<Regex> = OnceLock::new();
    static RE_QUEUE_CONSUMER: OnceLock<Regex> = OnceLock::new();
    static RE_REDIS_PUB: OnceLock<Regex> = OnceLock::new();
    static RE_REDIS_SUB: OnceLock<Regex> = OnceLock::new();
    static RE_SOCKET_EMIT: OnceLock<Regex> = OnceLock::new();
    static RE_SOCKET_ON: OnceLock<Regex> = OnceLock::new();
    static RE_CELERY_TASK: OnceLock<Regex> = OnceLock::new();
    static RE_CELERY_CALL: OnceLock<Regex> = OnceLock::new();
    static RE_DB_DEF_PRISMA: OnceLock<Regex> = OnceLock::new();
    static RE_DB_DEF_DRIZZLE: OnceLock<Regex> = OnceLock::new();
    static RE_DB_DEF_SQLA: OnceLock<Regex> = OnceLock::new();
    static RE_DB_DEF_SQL: OnceLock<Regex> = OnceLock::new();

    let re_qp = RE_QUEUE_PRODUCER.get_or_init(|| Regex::new(r#"new\s+Queue\s*\(\s*['"]([^'"]+)['"]"#).unwrap());
    let re_qc = RE_QUEUE_CONSUMER.get_or_init(|| Regex::new(r#"new\s+Worker\s*\(\s*['"]([^'"]+)['"]"#).unwrap());
    let re_rp = RE_REDIS_PUB.get_or_init(|| Regex::new(r#"\.publish\s*\(\s*['"]([^'"]+)['"]"#).unwrap());
    let re_rs = RE_REDIS_SUB.get_or_init(|| Regex::new(r#"\.subscribe\s*\(\s*['"]([^'"]+)['"]"#).unwrap());
    let re_se = RE_SOCKET_EMIT.get_or_init(|| Regex::new(r#"\.emit\s*\(\s*['"]([^'"]+)['"]"#).unwrap());
    let re_so = RE_SOCKET_ON.get_or_init(|| Regex::new(r#"(?:socket|io)\.on\s*\(\s*['"]([^'"]+)['"]"#).unwrap());
    let re_ct = RE_CELERY_TASK.get_or_init(|| Regex::new(r#"@(?:celery\.task|shared_task)[^\n]*\n\s*def\s+([A-Za-z_]\w*)"#).unwrap());
    let re_cc = RE_CELERY_CALL.get_or_init(|| Regex::new(r#"\b([A-Za-z_]\w*)\.(?:delay|apply_async)\s*\("#).unwrap());

    let re_prisma = RE_DB_DEF_PRISMA.get_or_init(|| Regex::new(r"(?m)^\s*model\s+([A-Za-z_]\w*)\s*\{").unwrap());
    let re_drizzle = RE_DB_DEF_DRIZZLE.get_or_init(|| Regex::new(r#"\b(?:pgTable|mysqlTable|sqliteTable)\s*\(\s*['"]([A-Za-z_]\w*)['"]"#).unwrap());
    let re_sqla = RE_DB_DEF_SQLA.get_or_init(|| Regex::new(r#"__tablename__\s*=\s*['"]([A-Za-z_]\w*)['"]"#).unwrap());
    let re_sql = RE_DB_DEF_SQL.get_or_init(|| Regex::new(r#"(?i)CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`\[]?([A-Za-z_]\w*)"#).unwrap());

    let mut producers: HashMap<String, Vec<(String, u32)>> = HashMap::new();
    let mut consumers: HashMap<String, Vec<(String, u32)>> = HashMap::new();
    let mut db_tables: HashMap<String, Vec<(String, u32)>> = HashMap::new();

    for (rel, src, _) in files {
        let newlines: Vec<usize> = src
            .bytes()
            .enumerate()
            .filter_map(|(i, b)| (b == b'\n').then_some(i))
            .collect();
        let line_of = |offset: usize| newlines.partition_point(|&i| i < offset) as u32 + 1;
        for (re, prefix, is_prod) in [
            (re_qp, "queue", true),
            (re_qc, "queue", false),
            (re_rp, "pubsub", true),
            (re_rs, "pubsub", false),
            (re_se, "ws", true),
            (re_so, "ws", false),
            (re_ct, "task", false),
            (re_cc, "task", true),
        ] {
            for cap in re.captures_iter(src) {
                let Some(m) = cap.get(1) else { continue };
                let ln = line_of(m.start());
                let line_text = src.lines().nth(ln as usize - 1).unwrap_or("");
                if is_comment_line(line_text, rel.ends_with(".py")) {
                    continue;
                }
                let key = format!("{prefix}:{}", m.as_str().to_lowercase());
                let target = if is_prod { &mut producers } else { &mut consumers };
                target.entry(key).or_default().push((rel.clone(), ln));
            }
        }
        for re in [re_prisma, re_drizzle, re_sqla, re_sql] {
            for cap in re.captures_iter(src) {
                let Some(m) = cap.get(1) else { continue };
                let name = m.as_str().to_lowercase();
                if name.len() >= 3 {
                    db_tables.entry(name).or_default().push((rel.clone(), line_of(m.start())));
                }
            }
        }
    }

    let mut edges = Vec::new();
    for (key, prod_list) in &producers {
        let Some(cons_list) = consumers.get(key) else { continue };
        for (src_path, src_line) in prod_list {
            for (dst_path, dst_line) in cons_list {
                if src_path == dst_path {
                    continue;
                }
                edges.push(GraphEdge {
                    source: src_path.clone(),
                    target: dst_path.clone(),
                    kind: EdgeKind::AsyncEvent,
                    label: key.clone(),
                    line: *src_line,
                    target_line: Some(*dst_line),
                    is_type_only: false,
                    is_cycle_edge: false,
                    is_backwards_edge: false,
                    is_rule_violation: false,
                    rule_violation: None,
                });
            }
        }
    }

    // Link controllers/services/repositories to DB schema/migration files they reference
    // Precompute lowercase needles once per table with word-boundary checking and real line numbers.
    if !db_tables.is_empty() {
        let needles: Vec<(&str, &Vec<(String, u32)>, String, String, String, String)> = db_tables
            .iter()
            .map(|(table, defs)| {
                (
                    table.as_str(),
                    defs,
                    format!("prisma.{table}."),
                    format!("from {table}"),
                    format!("into {table}"),
                    format!("update {table}"),
                )
            })
            .collect();
        let find_word_bounded = |haystack: &str, needle: &str, require_after_boundary: bool| -> Option<usize> {
            let mut from = 0;
            while let Some(pos) = haystack[from..].find(needle) {
                let abs = from + pos;
                let end = abs + needle.len();
                let before_ok = abs == 0
                    || !haystack.as_bytes()[abs - 1].is_ascii_alphanumeric()
                        && haystack.as_bytes()[abs - 1] != b'_';
                let after_ok = !require_after_boundary
                    || end == haystack.len()
                    || (!haystack.as_bytes()[end].is_ascii_alphanumeric()
                        && haystack.as_bytes()[end] != b'_');
                if before_ok && after_ok {
                    return Some(abs);
                }
                from = abs + 1;
            }
            None
        };
        for (rel, src, is_schema) in files {
            if *is_schema {
                continue;
            }
            let is_py = rel.ends_with(".py");
            let uncommented: String = src
                .lines()
                .map(|l| if is_comment_line(l, is_py) { "" } else { l })
                .collect::<Vec<_>>()
                .join("\n");
            let lower = uncommented.to_lowercase();
            let newlines: Vec<usize> = lower
                .bytes()
                .enumerate()
                .filter_map(|(i, b)| (b == b'\n').then_some(i))
                .collect();
            for (table, defs, prisma_ref, sql_from, sql_into, sql_update) in &needles {
                let matched_offset = find_word_bounded(&lower, prisma_ref.as_str(), false)
                    .or_else(|| find_word_bounded(&lower, sql_from.as_str(), true))
                    .or_else(|| find_word_bounded(&lower, sql_into.as_str(), true))
                    .or_else(|| find_word_bounded(&lower, sql_update.as_str(), true));
                if let Some(off) = matched_offset {
                    let src_line = newlines.partition_point(|&i| i < off) as u32 + 1;
                    for (def_path, def_line) in *defs {
                        if def_path != rel {
                            edges.push(GraphEdge {
                                source: rel.clone(),
                                target: def_path.clone(),
                                kind: EdgeKind::DbAccess,
                                label: format!("db:{table}"),
                                line: src_line,
                                target_line: Some(*def_line),
                                is_type_only: false,
                                is_cycle_edge: false,
                                is_backwards_edge: false,
                                is_rule_violation: false,
                                rule_violation: None,
                            });
                        }
                    }
                }
            }
        }
    }

    edges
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
    fn extracts_generic_fetch_wrapper_calls() {
        let src = r#"
export const api = {
  getProjects: () => request<Project[]>('/api/projects'),
  createProject: (d: unknown) => request<Project>('/api/projects', { method: 'POST', body: JSON.stringify(d) }),
  updateProject: (id: string, d: unknown) => request<Project>(`/api/projects/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(d),
  }),
  deleteProject: (id: string) => apiFetch<void>(`/api/projects/${id}`, { method: 'DELETE' }),
};
"#;
        let info = extract_source_routes(src, &dummy_file("client/src/api.ts", Language::TypeScript));
        assert_eq!(info.client_calls.len(), 4);
        assert_eq!(info.client_calls[0].method, RouteMethod::Get);
        assert_eq!(info.client_calls[0].normalized_path, "/api/projects");
        assert_eq!(info.client_calls[1].method, RouteMethod::Post);
        assert_eq!(info.client_calls[2].method, RouteMethod::Patch);
        assert_eq!(info.client_calls[2].normalized_path, "/api/projects/:param");
        assert_eq!(info.client_calls[3].method, RouteMethod::Delete);
    }

    #[test]
    fn normalizes_paths_across_frameworks() {
        assert_eq!(normalize_route_path("/api/users/${userId}/orders/"), "/api/users/:param/orders");
        assert_eq!(normalize_route_path("/api/users/:id/orders"), "/api/users/:param/orders");
        assert_eq!(normalize_route_path("/api/users/{user_id}/orders"), "/api/users/:param/orders");
        assert_eq!(normalize_route_path("/api/users/[id]/orders"), "/api/users/:param/orders");
        assert_eq!(normalize_route_path("api/users/<int:id>/orders/"), "/api/users/:param/orders");
        // Base URL variable stripped and still lowercased
        assert_eq!(normalize_route_path("${API_BASE}/Api/Orders"), "/api/orders");
        // Legitimate leading parameter route preserved
        assert_eq!(normalize_route_path("/:tenant/orders"), "/:param/orders");
        assert_eq!(normalize_route_path("/{org}/users"), "/:param/users");
    }

    #[test]
    fn matches_frontend_fetch_to_express_fastapi_and_axum() {
        let client_file = dummy_file("web/src/api/orders.ts", Language::TypeScript);
        let client_src = r#"
export function listUsers() {
  return fetch('/api/v1/users');
}
export function createOrder(payload: unknown) {
  return fetch('/api/v1/orders', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
"#;
        let express_file = dummy_file("server/routes/orders.ts", Language::TypeScript);
        let express_src = r#"
app.get('port');
router.post('/api/v1/orders', orderController.create);
"#;

        let fastapi_file = dummy_file("py/routes/orders.py", Language::Python);
        let fastapi_src = "@router.post('/api/v1/orders')\nasync def create_order():\n    pass\n";

        let axum_file = dummy_file("rs/src/main.rs", Language::Rust);
        let axum_src = r#"let app = Router::new().route("/api/v1/orders", get(list_orders).post(create_order));"#;

        let c_info = extract_source_routes(client_src, &client_file);
        assert_eq!(c_info.client_calls.len(), 2);
        // GET fetch before POST fetch must NOT bleed POST method
        assert_eq!(c_info.client_calls[0].method, RouteMethod::Get);
        assert_eq!(c_info.client_calls[1].method, RouteMethod::Post);

        let mut routes = Vec::new();
        routes.extend(extract_source_routes(express_src, &express_file).backend_routes);
        routes.extend(extract_source_routes(fastapi_src, &fastapi_file).backend_routes);
        routes.extend(extract_source_routes(axum_src, &axum_file).backend_routes);
        // Express app.get('port') skipped; Axum chained get+post both extracted
        assert_eq!(routes.len(), 4);

        let edges = match_route_edges(&c_info.client_calls, &routes);
        assert_eq!(edges.len(), 3);
        assert!(edges.iter().all(|e| e.kind == EdgeKind::RouteCall));
    }

    #[test]
    fn strips_nextjs_route_groups_and_supports_multiline_and_clients() {
        let next_file = dummy_file("apps/web/app/(auth)/@modal/api/login/route.ts", Language::TypeScript);
        let next_info = extract_source_routes("export async function POST() {}\n", &next_file);
        assert_eq!(next_info.backend_routes.len(), 1);
        assert_eq!(next_info.backend_routes[0].normalized_path, "/api/login");

        let client_file = dummy_file("apps/web/src/login.ts", Language::TypeScript);
        let client_src = "fetch(\n  '/api/login',\n  {\n    method: 'POST',\n  }\n);\n";
        let client_info = extract_source_routes(client_src, &client_file);
        assert_eq!(client_info.client_calls.len(), 1);
        assert_eq!(client_info.client_calls[0].method, RouteMethod::Post);

        let edges = match_route_edges(&client_info.client_calls, &next_info.backend_routes);
        assert_eq!(edges.len(), 1);

        let py_file = dummy_file("apps/api/client.py", Language::Python);
        let py_info = extract_source_routes("requests.post('http://localhost:3000/api/login')\n", &py_file);
        assert_eq!(py_info.client_calls.len(), 1);
        assert_eq!(py_info.client_calls[0].normalized_path, "/api/login");
    }

    #[test]
    fn extracts_hono_sveltekit_remix_gin_chi_spring_and_aspnet() {
        let hono = extract_source_routes(
            "import { Hono } from 'hono';\nconst app = new Hono();\napp.get('/api/ping', (c) => c.text('ok'));\n",
            &dummy_file("src/index.ts", Language::TypeScript),
        );
        assert_eq!(hono.backend_routes.len(), 1);
        assert_eq!(hono.backend_routes[0].framework, "hono");

        let svelte = extract_source_routes(
            "export async function GET() { return new Response('ok'); }\n",
            &dummy_file("src/routes/(app)/api/items/+server.ts", Language::TypeScript),
        );
        assert_eq!(svelte.backend_routes.len(), 1);
        assert_eq!(svelte.backend_routes[0].framework, "sveltekit");
        assert_eq!(svelte.backend_routes[0].normalized_path, "/api/items");

        let remix = extract_source_routes(
            "import { json } from '@remix-run/node';\nexport async function loader() { return json({}); }\n",
            &dummy_file("app/routes/users.$id.tsx", Language::Tsx),
        );
        assert_eq!(remix.backend_routes.len(), 1);
        assert_eq!(remix.backend_routes[0].framework, "remix");
        assert_eq!(remix.backend_routes[0].normalized_path, "/users/:param");

        let gin = extract_source_routes(
            "r.GET(\"/api/health\", healthHandler)\n",
            &dummy_file("main.go", Language::Go),
        );
        assert_eq!(gin.backend_routes.len(), 1);
        assert_eq!(gin.backend_routes[0].framework, "gin");

        let chi = extract_source_routes(
            "r.Post(\"/api/orders\", createOrder)\n",
            &dummy_file("routes.go", Language::Go),
        );
        assert_eq!(chi.backend_routes.len(), 1);
        assert_eq!(chi.backend_routes[0].framework, "chi");

        let spring = extract_source_routes(
            "@RequestMapping(\"/api/orders\")\npublic class OrderCtrl {\n  @GetMapping(\"/{id}\")\n  public Order getOrder() { return null; }\n}\n",
            &dummy_file("OrderCtrl.java", Language::Java),
        );
        assert_eq!(spring.backend_routes.len(), 1);
        assert_eq!(spring.backend_routes[0].framework, "spring");
        assert_eq!(spring.backend_routes[0].normalized_path, "/api/orders/:param");

        let aspnet = extract_source_routes(
            "[Route(\"api/users\")]\npublic class UsersController {\n  [HttpGet(\"{id}\")]\n  public IActionResult Get() => Ok();\n}\n",
            &dummy_file("UsersController.cs", Language::CSharp),
        );
        assert_eq!(aspnet.backend_routes.len(), 1);
        assert_eq!(aspnet.backend_routes[0].framework, "aspnet");
        assert_eq!(aspnet.backend_routes[0].normalized_path, "/api/users/:param");
    }
}
