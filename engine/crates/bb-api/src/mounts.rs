use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::OnceLock;

use bb_protocol::{ApiHop, GraphEdge};
use regex::Regex;

/// Represents a resolved proxy / rewrite rule (e.g. from `next.config`, `vercel.json`, `vite.config`, `nginx.conf`).
#[derive(Debug, Clone)]
pub struct ProxyRule {
    pub source_prefix: String,
    pub target_url: String,
    pub config_path: String,
    pub line: u32,
}

/// Discovers cross-file router mount prefixes (`app.use('/v1', router)`, `include_router(router, prefix='/v1')`,
/// `axum::nest('/v1', router)`, Django `include(...)`) using the import graph to map target files to prefixes.
pub fn resolve_cross_file_mounts(
    files: &[(String, String)],
    import_edges: &[GraphEdge],
) -> HashMap<String, String> {
    static RE_JS_IMPORT: OnceLock<Regex> = OnceLock::new();
    static RE_JS_USE: OnceLock<Regex> = OnceLock::new();
    static RE_FASTAPI_INC: OnceLock<Regex> = OnceLock::new();
    static RE_AXUM_NEST: OnceLock<Regex> = OnceLock::new();

    let re_js_import = RE_JS_IMPORT.get_or_init(|| {
        Regex::new(r#"import\s+(?:\{\s*)?([a-zA-Z0-9_$]+)(?:\s+as\s+[a-zA-Z0-9_$]+)?(?:\s*\})?\s+from\s+['"]([^'"]+)['"]"#)
            .unwrap()
    });
    let re_js_use = RE_JS_USE.get_or_init(|| {
        Regex::new(r#"\b(?:app|server|fastify|api)\.(?:use|route)\(\s*['"`](/[^'"`]*)['"`]\s*,\s*([a-zA-Z0-9_$]+)"#)
            .unwrap()
    });
    let re_py_inc = RE_FASTAPI_INC.get_or_init(|| {
        Regex::new(r#"include_router\(\s*([a-zA-Z0-9_.]+)(?:\s*,\s*prefix\s*=\s*['"]([^'"]+)['"])?"#)
            .unwrap()
    });
    let re_axum_nest = RE_AXUM_NEST.get_or_init(|| {
        Regex::new(r#"\.nest\(\s*"(/[^"]*)"\s*,\s*([a-zA-Z0-9_:]+)"#).unwrap()
    });

    // Map source_file -> list of imported target files
    let mut outgoing_imports: HashMap<&str, Vec<&str>> = HashMap::new();
    for edge in import_edges {
        outgoing_imports
            .entry(edge.source.as_str())
            .or_default()
            .push(edge.target.as_str());
    }

    let mut prefixes: HashMap<String, String> = HashMap::new();

    for (rel, src) in files {
        let targets = outgoing_imports
            .get(rel.as_str())
            .map(|v| v.as_slice())
            .unwrap_or(&[]);
        if targets.is_empty() {
            continue;
        }

        // JS/TS: map identifier -> imported file suffix
        let mut ident_to_target: HashMap<String, String> = HashMap::new();
        for cap in re_js_import.captures_iter(src) {
            let ident = cap[1].to_string();
            let spec = cap[2].trim_start_matches("./").trim_start_matches("../");
            if let Some(target) = targets.iter().find(|t| {
                let no_ext = t.rsplit_once('.').map(|(a, _)| a).unwrap_or(t);
                no_ext.ends_with(spec) || t.contains(spec)
            }) {
                ident_to_target.insert(ident, (*target).to_string());
            }
        }

        for cap in re_js_use.captures_iter(src) {
            let prefix = cap[1].trim().to_string();
            let ident = &cap[2];
            if prefix == "/" || prefix.is_empty() {
                continue;
            }
            if let Some(target) = ident_to_target.get(ident) {
                prefixes.entry(target.clone()).or_insert(prefix);
            }
        }

        // Python FastAPI `include_router(orders_router, prefix='/v1')`
        for cap in re_py_inc.captures_iter(src) {
            let ident = &cap[1];
            let Some(prefix) = cap.get(2).map(|m| m.as_str().trim().to_string()) else {
                continue;
            };
            if prefix == "/" || prefix.is_empty() {
                continue;
            }
            let stem = ident.split('.').next().unwrap_or(ident).replace("_router", "");
            if let Some(target) = targets.iter().find(|t| t.to_lowercase().contains(&stem.to_lowercase())) {
                prefixes.entry((*target).to_string()).or_insert(prefix);
            }
        }

        // Rust Axum `.nest("/api/v1", orders::router())`
        for cap in re_axum_nest.captures_iter(src) {
            let prefix = cap[1].trim().to_string();
            let mod_hint = cap[2].split("::").next().unwrap_or("").to_lowercase();
            if prefix == "/" || prefix.is_empty() || mod_hint.is_empty() {
                continue;
            }
            if let Some(target) = targets.iter().find(|t| t.to_lowercase().contains(&mod_hint)) {
                prefixes.entry((*target).to_string()).or_insert(prefix);
            }
        }
    }

    prefixes
}

/// Joins a mount prefix and a sub-route path cleanly.
pub fn join_mount_prefix(prefix: &str, raw_path: &str) -> String {
    let p = prefix.trim().trim_end_matches('/');
    let r = raw_path.trim();
    if p.is_empty() || p == "/" {
        return r.to_string();
    }
    if r == p || r.starts_with(&format!("{p}/")) {
        return r.to_string();
    }
    let sub = r.trim_start_matches('/');
    if sub.is_empty() {
        p.to_string()
    } else {
        format!("{p}/{sub}")
    }
}

/// Parses proxy / rewrite rules from `vercel.json`, `next.config.*`, `vite.config.*`, and `nginx*.conf`.
pub fn parse_proxy_configs(root: &Path) -> Vec<ProxyRule> {
    let mut rules = Vec::new();

    // 1. vercel.json rewrites
    for rel in ["vercel.json", "apps/web/vercel.json", "frontend/vercel.json"] {
        let full = root.join(rel);
        if let Ok(text) = fs::read_to_string(&full) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) {
                if let Some(arr) = val.get("rewrites").and_then(|v| v.as_array()) {
                    for item in arr {
                        if let (Some(src), Some(dst)) = (
                            item.get("source").and_then(|v| v.as_str()),
                            item.get("destination").and_then(|v| v.as_str()),
                        ) {
                            rules.push(ProxyRule {
                                source_prefix: src.split("/:").next().unwrap_or(src).to_string(),
                                target_url: dst.to_string(),
                                config_path: rel.to_string(),
                                line: 1,
                            });
                        }
                    }
                }
            }
        }
    }

    // 2. vite.config.{ts,js,mts,mjs} proxy entries
    static RE_VITE_PROXY: OnceLock<Regex> = OnceLock::new();
    let re_vite = RE_VITE_PROXY.get_or_init(|| {
        Regex::new(r#"['"](/[^'"]+)['"]\s*:\s*(?:\{[^}]*target\s*:\s*)?['"](https?://[^'"]+)['"]"#)
            .unwrap()
    });
    for rel in [
        "vite.config.ts",
        "vite.config.js",
        "vite.config.mts",
        "frontend/vite.config.ts",
        "frontend/vite.config.js",
        "apps/web/vite.config.ts",
    ] {
        let full = root.join(rel);
        if let Ok(text) = fs::read_to_string(&full) {
            for cap in re_vite.captures_iter(&text) {
                let line = text[..cap.get(0).map(|m| m.start()).unwrap_or(0)]
                    .bytes()
                    .filter(|&b| b == b'\n')
                    .count() as u32
                    + 1;
                rules.push(ProxyRule {
                    source_prefix: cap[1].to_string(),
                    target_url: cap[2].to_string(),
                    config_path: rel.to_string(),
                    line,
                });
            }
        }
    }

    // 3. next.config.{js,mjs,ts} rewrites
    static RE_NEXT_REWRITE: OnceLock<Regex> = OnceLock::new();
    let re_next = RE_NEXT_REWRITE.get_or_init(|| {
        Regex::new(r#"source\s*:\s*['"](/[^'"]+)['"][\s\S]{0,120}?destination\s*:\s*['"]([^'"]+)['"]"#)
            .unwrap()
    });
    for rel in [
        "next.config.js",
        "next.config.mjs",
        "next.config.ts",
        "frontend/next.config.ts",
        "apps/web/next.config.ts",
    ] {
        let full = root.join(rel);
        if let Ok(text) = fs::read_to_string(&full) {
            for cap in re_next.captures_iter(&text) {
                let line = text[..cap.get(0).map(|m| m.start()).unwrap_or(0)]
                    .bytes()
                    .filter(|&b| b == b'\n')
                    .count() as u32
                    + 1;
                rules.push(ProxyRule {
                    source_prefix: cap[1].split("/:").next().unwrap_or(&cap[1]).to_string(),
                    target_url: cap[2].to_string(),
                    config_path: rel.to_string(),
                    line,
                });
            }
        }
    }

    rules
}

/// Builds proxy hops matching an endpoint's path.
pub fn hops_for_path(raw_path: &str, rules: &[ProxyRule], service_scope: &str) -> Vec<ApiHop> {
    let mut hops = Vec::new();
    for rule in rules {
        let p = rule.source_prefix.trim_end_matches('*');
        if !p.is_empty() && raw_path.starts_with(p) {
            hops.push(ApiHop {
                from: rule.source_prefix.clone(),
                to: if service_scope.is_empty() {
                    rule.target_url.clone()
                } else {
                    service_scope.to_string()
                },
                kind: "proxy".to_string(),
                source_path: Some(rule.config_path.clone()),
                line: Some(rule.line),
            });
        }
    }
    hops
}
