use std::collections::HashMap;
use std::sync::OnceLock;

use bb_protocol::{ApiContract, ApiResponseShape, ApiSchemaField, ApiSchemaShape, ApiSourceRef};
use regex::Regex;

/// Index of named schemas parsed from TS interfaces/types, Zod, Pydantic, Rust serde structs, and OpenAPI.
#[derive(Debug, Default)]
pub struct SchemaIndex {
    pub schemas: HashMap<String, ApiSchemaShape>,
    /// OpenAPI routes keyed by `METHOD /normalized/path` -> ref string.
    pub open_api_routes: HashMap<String, String>,
    pub open_api_files: Vec<String>,
}

/// Extracts path params (`:id`, `{id}`, `[id]`, `<int:id>`) into `ApiSchemaField`s.
pub fn extract_path_params(raw_path: &str) -> Vec<ApiSchemaField> {
    static RE_PARAM: OnceLock<Regex> = OnceLock::new();
    let re = RE_PARAM.get_or_init(|| {
        Regex::new(r#":([a-zA-Z_][a-zA-Z0-9_]*)|\{([a-zA-Z_][a-zA-Z0-9_]*)(?::[^}]+)?\}|\[(?:\.\.\.)?([a-zA-Z_][a-zA-Z0-9_]*)\]|<(?:[a-zA-Z]+:)?([a-zA-Z_][a-zA-Z0-9_]*)>"#)
            .unwrap()
    });
    let mut params = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for cap in re.captures_iter(raw_path) {
        let name = cap
            .get(1)
            .or_else(|| cap.get(2))
            .or_else(|| cap.get(3))
            .or_else(|| cap.get(4))
            .map(|m| m.as_str().to_string());
        if let Some(n) = name {
            if seen.insert(n.clone()) {
                params.push(ApiSchemaField {
                    name: n,
                    field_type: "string".to_string(),
                    required: true,
                    nullable: false,
                    nested: Vec::new(),
                    source_ref: None,
                });
            }
        }
    }
    params
}

/// Builds a schema index from all scanned source files.
pub fn build_schema_index(files: &[(String, String)]) -> SchemaIndex {
    let mut index = SchemaIndex::default();
    for (rel, src) in files {
        let lower = rel.to_lowercase();
        if lower.ends_with(".ts") || lower.ends_with(".tsx") || lower.ends_with(".mts") {
            extract_ts_interfaces(src, rel, &mut index.schemas);
            extract_zod_schemas(src, rel, &mut index.schemas);
        } else if lower.ends_with(".py") {
            extract_pydantic_models(src, rel, &mut index.schemas);
        } else if lower.ends_with(".rs") {
            extract_rust_structs(src, rel, &mut index.schemas);
        } else if (lower.contains("openapi") || lower.contains("swagger"))
            && (lower.ends_with(".json") || lower.ends_with(".yaml") || lower.ends_with(".yml"))
        {
            index.open_api_files.push(rel.clone());
            extract_openapi_routes(src, rel, lower.ends_with(".json"), &mut index.open_api_routes);
        }
    }
    index
}

fn find_matching_brace(text: &str, open_idx: usize) -> Option<usize> {
    let mut depth = 0i32;
    let mut in_quote: Option<char> = None;
    let mut escaped = false;
    for (rel, ch) in text[open_idx..].char_indices() {
        if let Some(q) = in_quote {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == q {
                in_quote = None;
            }
            continue;
        }
        if matches!(ch, '"' | '\'' | '`') {
            in_quote = Some(ch);
            continue;
        }
        if ch == '{' {
            depth += 1;
        } else if ch == '}' {
            depth -= 1;
            if depth == 0 {
                return Some(open_idx + rel);
            }
        }
    }
    None
}

fn top_level_lines(body: &str) -> String {
    let mut out = String::with_capacity(body.len());
    let mut depth = 0i32;
    for line in body.lines() {
        if depth == 0 {
            out.push_str(line);
            out.push('\n');
        }
        for ch in line.chars() {
            if ch == '{' {
                depth += 1;
            } else if ch == '}' {
                depth = (depth - 1).max(0);
            }
        }
    }
    out
}

fn extract_ts_interfaces(src: &str, file_path: &str, out: &mut HashMap<String, ApiSchemaShape>) {
    static RE_IFACE: OnceLock<Regex> = OnceLock::new();
    static RE_FIELD: OnceLock<Regex> = OnceLock::new();
    let re_iface = RE_IFACE.get_or_init(|| {
        Regex::new(r#"(?m)(?:export\s+)?interface\s+([A-Z][a-zA-Z0-9_]*)\s*\{"#).unwrap()
    });
    let re_field = RE_FIELD.get_or_init(|| {
        Regex::new(r#"(?m)^\s*([a-zA-Z_][a-zA-Z0-9_]*)(\?)?\s*:\s*([^;\n,]+)"#).unwrap()
    });
    for cap in re_iface.captures_iter(src) {
        let m = cap.get(0).unwrap();
        let name = cap[1].to_string();
        let open_idx = m.end() - 1;
        let Some(close_idx) = find_matching_brace(src, open_idx) else {
            continue;
        };
        let body = top_level_lines(&src[open_idx + 1..close_idx]);
        let base_line = src[..m.start()]
            .bytes()
            .filter(|&b| b == b'\n')
            .count() as u32
            + 1;
        let mut fields = Vec::new();
        for fcap in re_field.captures_iter(&body) {
            let ftype = fcap[3].trim().trim_end_matches(';').to_string();
            let nullable = ftype.contains("null");
            fields.push(ApiSchemaField {
                name: fcap[1].to_string(),
                field_type: ftype,
                required: fcap.get(2).is_none(),
                nullable,
                nested: Vec::new(),
                source_ref: Some(ApiSourceRef {
                    file_path: file_path.to_string(),
                    line: base_line,
                }),
            });
        }
        if !fields.is_empty() {
            out.entry(name.clone()).or_insert(ApiSchemaShape {
                name: Some(name),
                source: "typescript".to_string(),
                fields,
            });
        }
    }
}

fn extract_zod_schemas(src: &str, file_path: &str, out: &mut HashMap<String, ApiSchemaShape>) {
    static RE_ZOD: OnceLock<Regex> = OnceLock::new();
    static RE_ZFIELD: OnceLock<Regex> = OnceLock::new();
    let re_zod = RE_ZOD.get_or_init(|| {
        Regex::new(r#"(?m)(?:export\s+)?const\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*z\.object\(\s*\{"#).unwrap()
    });
    let re_zfield = RE_ZFIELD.get_or_init(|| {
        Regex::new(r#"(?m)^\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*z\.([a-zA-Z]+)\([^\n]*"#).unwrap()
    });
    for cap in re_zod.captures_iter(src) {
        let m = cap.get(0).unwrap();
        let name = cap[1].to_string();
        let open_idx = m.end() - 1;
        let Some(close_idx) = find_matching_brace(src, open_idx) else {
            continue;
        };
        let body = top_level_lines(&src[open_idx + 1..close_idx]);
        let base_line = src[..m.start()]
            .bytes()
            .filter(|&b| b == b'\n')
            .count() as u32
            + 1;
        let mut fields = Vec::new();
        for fcap in re_zfield.captures_iter(&body) {
            let line_txt = fcap.get(0).map(|m| m.as_str()).unwrap_or("");
            let optional = line_txt.contains(".optional()");
            let nullable = line_txt.contains(".nullable()");
            fields.push(ApiSchemaField {
                name: fcap[1].to_string(),
                field_type: fcap[2].to_string(),
                required: !optional,
                nullable,
                nested: Vec::new(),
                source_ref: Some(ApiSourceRef {
                    file_path: file_path.to_string(),
                    line: base_line,
                }),
            });
        }
        if !fields.is_empty() {
            out.insert(
                name.clone(),
                ApiSchemaShape {
                    name: Some(name),
                    source: "zod".to_string(),
                    fields,
                },
            );
        }
    }
}

fn extract_pydantic_models(src: &str, file_path: &str, out: &mut HashMap<String, ApiSchemaShape>) {
    static RE_CLASS: OnceLock<Regex> = OnceLock::new();
    static RE_PYFIELD: OnceLock<Regex> = OnceLock::new();
    let re_class = RE_CLASS.get_or_init(|| {
        Regex::new(r#"(?m)^class\s+([A-Z][a-zA-Z0-9_]*)\s*\([^)]*BaseModel[^)]*\)\s*:"#).unwrap()
    });
    let re_pyfield = RE_PYFIELD.get_or_init(|| {
        Regex::new(r#"^\s{4}([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*([^=\n]+?)(?:\s*=\s*(.*))?$"#).unwrap()
    });

    let lines: Vec<&str> = src.lines().collect();
    for cap in re_class.captures_iter(src) {
        let name = cap[1].to_string();
        let start_line = src[..cap.get(0).map(|m| m.start()).unwrap_or(0)]
            .bytes()
            .filter(|&b| b == b'\n')
            .count();
        let mut fields = Vec::new();
        for l in lines.iter().skip(start_line + 1) {
            if !l.trim().is_empty() && !l.starts_with(' ') && !l.starts_with('\t') {
                break;
            }
            if let Some(fc) = re_pyfield.captures(l) {
                let ftype = fc[2].trim().to_string();
                let default = fc.get(3).map(|m| m.as_str().trim()).unwrap_or("");
                let nullable = ftype.contains("Optional") || ftype.contains("None");
                let required = default.is_empty() && !nullable;
                fields.push(ApiSchemaField {
                    name: fc[1].to_string(),
                    field_type: ftype,
                    required,
                    nullable,
                    nested: Vec::new(),
                    source_ref: Some(ApiSourceRef {
                        file_path: file_path.to_string(),
                        line: start_line as u32 + 1,
                    }),
                });
            }
        }
        if !fields.is_empty() {
            out.insert(
                name.clone(),
                ApiSchemaShape {
                    name: Some(name),
                    source: "pydantic".to_string(),
                    fields,
                },
            );
        }
    }
}

fn extract_rust_structs(src: &str, file_path: &str, out: &mut HashMap<String, ApiSchemaShape>) {
    static RE_STRUCT: OnceLock<Regex> = OnceLock::new();
    static RE_RSFIELD: OnceLock<Regex> = OnceLock::new();
    let re_struct = RE_STRUCT.get_or_init(|| {
        Regex::new(r#"(?m)(?:pub\s+)?struct\s+([A-Z][a-zA-Z0-9_]*)\s*\{"#).unwrap()
    });
    let re_rsfield = RE_RSFIELD.get_or_init(|| {
        Regex::new(r#"(?m)^\s*(?:pub\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*([^,\n]+)"#).unwrap()
    });
    for cap in re_struct.captures_iter(src) {
        let m = cap.get(0).unwrap();
        let name = cap[1].to_string();
        let open_idx = m.end() - 1;
        let Some(close_idx) = find_matching_brace(src, open_idx) else {
            continue;
        };
        let body = top_level_lines(&src[open_idx + 1..close_idx]);
        let base_line = src[..m.start()]
            .bytes()
            .filter(|&b| b == b'\n')
            .count() as u32
            + 1;
        let mut fields = Vec::new();
        for fc in re_rsfield.captures_iter(&body) {
            let ftype = fc[2].trim().trim_end_matches(',').to_string();
            let nullable = ftype.starts_with("Option<");
            fields.push(ApiSchemaField {
                name: fc[1].to_string(),
                field_type: ftype,
                required: !nullable,
                nullable,
                nested: Vec::new(),
                source_ref: Some(ApiSourceRef {
                    file_path: file_path.to_string(),
                    line: base_line,
                }),
            });
        }
        if !fields.is_empty() {
            out.entry(name.clone()).or_insert(ApiSchemaShape {
                name: Some(name),
                source: "serde".to_string(),
                fields,
            });
        }
    }
}

fn extract_openapi_routes(src: &str, rel: &str, is_json: bool, out: &mut HashMap<String, String>) {
    if is_json {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(src) {
            if let Some(paths) = val.get("paths").and_then(|v| v.as_object()) {
                for (path_key, item) in paths {
                    if let Some(methods) = item.as_object() {
                        for method in methods.keys() {
                            let m = method.to_uppercase();
                            if matches!(m.as_str(), "GET" | "POST" | "PUT" | "PATCH" | "DELETE") {
                                let norm = bb_routes::normalize_route_path(path_key);
                                out.insert(format!("{m} {norm}"), format!("{rel}#{path_key}"));
                            }
                        }
                    }
                }
            }
        }
    } else {
        // Lightweight YAML `paths:` scanner (handles quoted paths and indentation)
        let mut in_paths = false;
        let mut paths_indent = 0usize;
        let mut path_indent: Option<usize> = None;
        let mut current_path: Option<String> = None;
        for line in src.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            let indent = line.len() - line.trim_start().len();
            if trimmed.starts_with("paths:") && indent == 0 {
                in_paths = true;
                paths_indent = indent;
                path_indent = None;
                current_path = None;
                continue;
            }
            if !in_paths {
                continue;
            }
            if indent <= paths_indent {
                break;
            }
            if let Some(key_raw) = trimmed.strip_suffix(':') {
                let key_unq = key_raw.trim().trim_matches(|c| c == '"' || c == '\'');
                if key_unq.starts_with('/') && (path_indent.is_none() || indent == path_indent.unwrap()) {
                    path_indent = Some(indent);
                    current_path = Some(key_unq.to_string());
                    continue;
                }
                if let (Some(p), Some(pi)) = (&current_path, path_indent) {
                    if indent > pi {
                        let key = key_unq.to_uppercase();
                        if matches!(key.as_str(), "GET" | "POST" | "PUT" | "PATCH" | "DELETE") {
                            let norm = bb_routes::normalize_route_path(p);
                            out.insert(format!("{key} {norm}"), format!("{rel}#{p}"));
                        }
                    }
                }
            }
        }
    }
}

/// Attaches inferred request/response schemas and OpenAPI ref to an endpoint contract.
pub fn infer_contract_for_route(
    raw_path: &str,
    normalized_path: &str,
    method_label: &str,
    source: &str,
    line: u32,
    schema_index: &SchemaIndex,
) -> ApiContract {
    let mut contract = ApiContract {
        path_params: extract_path_params(raw_path),
        query_params: Vec::new(),
        headers: Vec::new(),
        request_body: None,
        responses: Vec::new(),
        status_codes: Vec::new(),
        open_api_ref: schema_index
            .open_api_routes
            .get(&format!("{method_label} {normalized_path}"))
            .cloned(),
    };

    // Inspect local window around route handler for schema identifiers (e.g., CreateOrderSchema.parse, Json<OrderInput>)
    let lines: Vec<&str> = source.lines().collect();
    let idx = line.saturating_sub(1) as usize;
    let start = idx.saturating_sub(2);
    let end = (idx + 20).min(lines.len());
    let window = if start < end { lines[start..end].join("\n") } else { String::new() };

    static RE_JSON_RS: OnceLock<Regex> = OnceLock::new();
    let re_json_rs = RE_JSON_RS.get_or_init(|| Regex::new(r#"Json<\s*([A-Z][a-zA-Z0-9_]*)\s*>"#).unwrap());
    if let Some(cap) = re_json_rs.captures(&window) {
        if let Some(shape) = schema_index.schemas.get(&cap[1]) {
            contract.request_body = Some(shape.clone());
        }
    }

    if contract.request_body.is_none() {
        static RE_ZOD_PARSE: OnceLock<Regex> = OnceLock::new();
        let re_zp = RE_ZOD_PARSE.get_or_init(|| Regex::new(r#"\b([a-zA-Z_][a-zA-Z0-9_]*)\.(?:safeParse|parse)\("#).unwrap());
        for cap in re_zp.captures_iter(&window) {
            if let Some(shape) = schema_index.schemas.get(&cap[1]) {
                contract.request_body = Some(shape.clone());
                break;
            }
        }
    }

    if contract.request_body.is_none() {
        static RE_PY_PARAM: OnceLock<Regex> = OnceLock::new();
        let re_py = RE_PY_PARAM.get_or_init(|| Regex::new(r#":\s*([A-Z][a-zA-Z0-9_]*)\b"#).unwrap());
        for cap in re_py.captures_iter(&window) {
            if let Some(shape) = schema_index.schemas.get(&cap[1]) {
                if shape.source == "pydantic" {
                    contract.request_body = Some(shape.clone());
                    break;
                }
            }
        }
    }

    // Response type hint (e.g. `response_model=OrderResponse` or `Promise<Order[]>`)
    static RE_RESP_MODEL: OnceLock<Regex> = OnceLock::new();
    let re_rm = RE_RESP_MODEL.get_or_init(|| Regex::new(r#"response_model\s*=\s*(?:list\[)?([A-Z][a-zA-Z0-9_]*)"#).unwrap());
    if let Some(cap) = re_rm.captures(&window) {
        if let Some(shape) = schema_index.schemas.get(&cap[1]) {
            contract.responses.push(ApiResponseShape {
                status: 200,
                schema: Some(shape.clone()),
            });
        }
    }

    contract
}
