use std::collections::HashSet;
use std::sync::OnceLock;

use bb_protocol::ApiStatusEmit;
use regex::Regex;

/// Scans a source file (within a handler window or whole file) for emitted HTTP status codes.
pub fn extract_status_emits(source: &str, file_path: &str, start_line: u32, window_lines: usize) -> Vec<ApiStatusEmit> {
    static RE_JS_STATUS: OnceLock<Regex> = OnceLock::new();
    static RE_NEXT_STATUS: OnceLock<Regex> = OnceLock::new();
    static RE_PY_STATUS: OnceLock<Regex> = OnceLock::new();
    static RE_RS_STATUS: OnceLock<Regex> = OnceLock::new();

    let re_js = RE_JS_STATUS
        .get_or_init(|| Regex::new(r#"\.(?:status|code|sendStatus)\(\s*(\d{3})\s*\)"#).unwrap());
    let re_next = RE_NEXT_STATUS
        .get_or_init(|| Regex::new(r#"status\s*:\s*(\d{3})\b"#).unwrap());
    let re_py = RE_PY_STATUS
        .get_or_init(|| Regex::new(r#"(?:status_code\s*=\s*|HTTPException\(\s*)(\d{3})\b"#).unwrap());
    let re_rs = RE_RS_STATUS.get_or_init(|| {
        Regex::new(r#"StatusCode::([A-Z_]+)"#).unwrap()
    });

    let lines: Vec<&str> = source.lines().collect();
    let idx = start_line.saturating_sub(1) as usize;
    let end = (idx + window_lines).min(lines.len());
    let slice = if idx < lines.len() { &lines[idx..end] } else { &lines[..] };

    let mut seen = HashSet::new();
    let mut emits = Vec::new();

    let push_emit = |emits: &mut Vec<ApiStatusEmit>, seen: &mut HashSet<(u16, u32)>, status: u16, line: u32, detail: Option<String>| {
        if (100..=599).contains(&status) && seen.insert((status, line)) {
            emits.push(ApiStatusEmit {
                status,
                file_path: file_path.to_string(),
                line,
                detail,
            });
        }
    };

    static RE_ROUTE_BOUNDARY: OnceLock<Regex> = OnceLock::new();
    let re_boundary = RE_ROUTE_BOUNDARY.get_or_init(|| {
        Regex::new(r#"(?i)^\s*(?:(?:app|router|fastify|server)\.(?:get|post|put|patch|delete)\(|@(?:app|router)\.(?:get|post|put|patch|delete|route)\(|@(?:Get|Post|Put|Patch|Delete)Mapping\(|@(?:Get|Post|Put|Patch|Delete)\(|export\s+(?:async\s+)?(?:function|const)\s+(?:GET|POST|PUT|PATCH|DELETE)\b|#\[(?:get|post|put|patch|delete)\()"#).unwrap()
    });

    for (offset, raw_line) in slice.iter().enumerate() {
        let line_no = idx as u32 + offset as u32 + 1;
        let trimmed = raw_line.trim();
        if trimmed.starts_with("//") || trimmed.starts_with('#') {
            continue;
        }
        // Stop scanning at the next route handler declaration to avoid bleeding statuses across routes
        if offset > 0 && re_boundary.is_match(raw_line) {
            break;
        }
        for cap in re_js.captures_iter(raw_line) {
            if let Ok(code) = cap[1].parse::<u16>() {
                push_emit(&mut emits, &mut seen, code, line_no, Some(trimmed.chars().take(80).collect()));
            }
        }
        for cap in re_next.captures_iter(raw_line) {
            if let Ok(code) = cap[1].parse::<u16>() {
                push_emit(&mut emits, &mut seen, code, line_no, Some(trimmed.chars().take(80).collect()));
            }
        }
        for cap in re_py.captures_iter(raw_line) {
            if let Ok(code) = cap[1].parse::<u16>() {
                push_emit(&mut emits, &mut seen, code, line_no, Some(trimmed.chars().take(80).collect()));
            }
        }
        for cap in re_rs.captures_iter(raw_line) {
            if let Some(code) = rust_status_code(&cap[1]) {
                push_emit(&mut emits, &mut seen, code, line_no, Some(format!("StatusCode::{}", &cap[1])));
            }
        }
    }

    emits
}

fn rust_status_code(name: &str) -> Option<u16> {
    match name {
        "OK" => Some(200),
        "CREATED" => Some(201),
        "ACCEPTED" => Some(202),
        "NO_CONTENT" => Some(204),
        "BAD_REQUEST" => Some(400),
        "UNAUTHORIZED" => Some(401),
        "FORBIDDEN" => Some(403),
        "NOT_FOUND" => Some(404),
        "METHOD_NOT_ALLOWED" => Some(405),
        "CONFLICT" => Some(409),
        "UNPROCESSABLE_ENTITY" => Some(422),
        "TOO_MANY_REQUESTS" => Some(429),
        "INTERNAL_SERVER_ERROR" => Some(500),
        "BAD_GATEWAY" => Some(502),
        "SERVICE_UNAVAILABLE" => Some(503),
        "GATEWAY_TIMEOUT" => Some(504),
        _ => None,
    }
}

/// Heuristic check for whether a client call site handles HTTP errors (`try/catch`, `.catch`, `!res.ok`, `raise_for_status`).
pub fn caller_handles_errors(source: &str, call_line: u32) -> bool {
    let lines: Vec<&str> = source.lines().collect();
    let idx = call_line.saturating_sub(1) as usize;
    let start = idx.saturating_sub(8);
    let end = (idx + 8).min(lines.len());
    if start >= end {
        return false;
    }
    let win = lines[start..end].join("\n").to_lowercase();
    win.contains("catch")
        || win.contains("except")
        || win.contains("res.ok")
        || win.contains("response.ok")
        || win.contains("raise_for_status")
        || win.contains("status >=")
        || win.contains("status_code")
        || win.contains("error_for_status")
        || win.contains(".is_err()")
}

/// Heuristic extraction of response fields accessed on a client call site (for overfetching analysis).
pub fn caller_accessed_fields(source: &str, call_line: u32) -> Vec<String> {
    static RE_DESTRUCTURE: OnceLock<Regex> = OnceLock::new();
    let re = RE_DESTRUCTURE.get_or_init(|| {
        Regex::new(r#"(?:const|let)\s*\{\s*([^}]+)\s*\}\s*=\s*(?:await\s+)?(?:res|response|data|json|body|result)"#).unwrap()
    });
    let lines: Vec<&str> = source.lines().collect();
    let idx = call_line.saturating_sub(1) as usize;
    let end = (idx + 12).min(lines.len());
    if idx >= end {
        return Vec::new();
    }
    let win = lines[idx..end].join("\n");
    let mut fields = Vec::new();
    for cap in re.captures_iter(&win) {
        for part in cap[1].split(',') {
            let clean = part.split(':').next().unwrap_or("").split('=').next().unwrap_or("").trim();
            if !clean.is_empty() && clean.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') && !fields.contains(&clean.to_string()) {
                fields.push(clean.to_string());
            }
        }
    }
    fields
}
