use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::thread;

use bb_graph::{
    build_repository_graph, explode_file_symbols, trace_blast_radius_from_graph,
    trace_request_from_graph,
};
use bb_protocol::{
    ExplodeParams, GraphResult, JsonRpcRequest, JsonRpcResponse, PingResult, ScanParams,
    TraceParams,
};
use bb_scanner::scan_repository;
use serde::Deserialize;

const PARSE_ERROR: i32 = -32700;
const INVALID_REQUEST: i32 = -32600;
const METHOD_NOT_FOUND: i32 = -32601;
const INVALID_PARAMS: i32 = -32602;
const INTERNAL_ERROR: i32 = -32603;

const MAX_CACHE_ENTRIES: usize = 4;

struct GraphCache {
    entries: HashMap<(String, bool), GraphResult>,
    order: VecDeque<(String, bool)>,
}

impl GraphCache {
    fn new() -> Self {
        Self {
            entries: HashMap::new(),
            order: VecDeque::new(),
        }
    }

    fn canonical_key(root_path: &str, include_hidden: bool) -> (String, bool) {
        let canon = fs::canonicalize(root_path)
            .map(|p| p.display().to_string())
            .unwrap_or_else(|_| root_path.trim_end_matches('/').to_string());
        (canon, include_hidden)
    }

    fn get(&mut self, key: &(String, bool)) -> Option<GraphResult> {
        if let Some(val) = self.entries.get(key).cloned() {
            self.order.retain(|k| k != key);
            self.order.push_back(key.clone());
            Some(val)
        } else {
            None
        }
    }

    fn insert(&mut self, key: (String, bool), value: GraphResult) {
        self.order.retain(|k| k != &key);
        self.order.push_back(key.clone());
        self.entries.insert(key, value);
        while self.order.len() > MAX_CACHE_ENTRIES {
            if let Some(oldest) = self.order.pop_front() {
                self.entries.remove(&oldest);
            }
        }
    }

    fn invalidate_root(&mut self, root_path: &str) {
        let canon = fs::canonicalize(root_path)
            .map(|p| p.display().to_string())
            .unwrap_or_else(|_| root_path.trim_end_matches('/').to_string());
        self.entries.retain(|(r, _), _| r != &canon);
        self.order.retain(|(r, _)| r != &canon);
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InvalidateParams {
    root_path: String,
}

fn write_response(writer: &Arc<Mutex<io::BufWriter<io::Stdout>>>, response: &JsonRpcResponse) -> bool {
    let Ok(mut out) = writer.lock() else {
        return false;
    };
    if let Err(err) = serde_json::to_writer(&mut *out, response) {
        if err.io_error_kind() == Some(io::ErrorKind::BrokenPipe) {
            return false;
        }
        eprintln!("[blackbox-engine] stdout serialize error: {err}");
        return false;
    }
    if let Err(err) = out.write_all(b"\n").and_then(|_| out.flush()) {
        if err.kind() == io::ErrorKind::BrokenPipe {
            return false;
        }
        eprintln!("[blackbox-engine] stdout write error: {err}");
        return false;
    }
    true
}

fn main() -> anyhow::Result<()> {
    let stdin = io::stdin();
    let stdout = Arc::new(Mutex::new(io::BufWriter::new(io::stdout())));
    let cache = Arc::new(Mutex::new(GraphCache::new()));
    let mut workers: Vec<thread::JoinHandle<()>> = Vec::new();

    for line in stdin.lock().lines() {
        let line = match line {
            Ok(l) => l,
            Err(err) => {
                eprintln!("[blackbox-engine] stdin read error: {err}");
                break;
            }
        };

        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let raw = trimmed.to_string();
        let req_meta = serde_json::from_str::<serde_json::Value>(&raw)
            .ok()
            .and_then(|v| v.get("method").and_then(|m| m.as_str()).map(|s| s.to_string()));

        // Run heavy graph/scan requests on a worker thread so fast pings/explodes stay responsive
        if matches!(req_meta.as_deref(), Some("repo/graph") | Some("repo/scan")) {
            let stdout_ref = Arc::clone(&stdout);
            let cache_ref = Arc::clone(&cache);
            workers.retain(|h| !h.is_finished());
            workers.push(thread::spawn(move || {
                if let Some(resp) = handle_line_with_cache(&raw, &cache_ref) {
                    let _ = write_response(&stdout_ref, &resp);
                }
            }));
        } else if let Some(resp) = handle_line_with_cache(&raw, &cache) {
            if !write_response(&stdout, &resp) {
                break;
            }
        }
    }

    for handle in workers {
        let _ = handle.join();
    }

    Ok(())
}

#[cfg(test)]
fn handle_line(raw: &str) -> Option<JsonRpcResponse> {
    let cache = Arc::new(Mutex::new(GraphCache::new()));
    handle_line_with_cache(raw, &cache)
}

fn handle_line_with_cache(raw: &str, cache: &Arc<Mutex<GraphCache>>) -> Option<JsonRpcResponse> {
    // First validate JSON syntax vs JSON-RPC request shape
    let raw_val: serde_json::Value = match serde_json::from_str(raw) {
        Ok(v) => v,
        Err(err) => {
            return Some(JsonRpcResponse::err(
                serde_json::Value::Null,
                PARSE_ERROR,
                format!("Invalid JSON: {err}"),
            ));
        }
    };

    let req: JsonRpcRequest = match serde_json::from_value(raw_val) {
        Ok(r) => r,
        Err(err) => {
            return Some(JsonRpcResponse::err(
                serde_json::Value::Null,
                INVALID_REQUEST,
                format!("Invalid JSON-RPC request: {err}"),
            ));
        }
    };

    let is_notification = req.id.is_none();
    let id = req.id.unwrap_or(serde_json::Value::Null);

    if req.jsonrpc != "2.0" {
        return (!is_notification).then(|| {
            JsonRpcResponse::err(id, INVALID_REQUEST, "Expected jsonrpc version \"2.0\"")
        });
    }

    let response = match req.method.as_str() {
        "engine/ping" => {
            let result = PingResult {
                engine: "blackbox-engine".to_string(),
                version: env!("CARGO_PKG_VERSION").to_string(),
                status: "ready".to_string(),
            };
            JsonRpcResponse::ok(id, serde_json::to_value(result).unwrap())
        }
        "repo/invalidate" => {
            let params: InvalidateParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return (!is_notification).then(|| {
                        JsonRpcResponse::err(
                            id,
                            INVALID_PARAMS,
                            format!("Invalid repo/invalidate params: {err}"),
                        )
                    });
                }
            };
            if let Ok(mut c) = cache.lock() {
                c.invalidate_root(&params.root_path);
            }
            JsonRpcResponse::ok(id, serde_json::json!({ "ok": true }))
        }
        "repo/scan" => {
            let params: ScanParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return (!is_notification).then(|| {
                        JsonRpcResponse::err(
                            id,
                            INVALID_PARAMS,
                            format!("Invalid repo/scan params: {err}"),
                        )
                    });
                }
            };

            match scan_repository(Path::new(&params.root_path), params.include_hidden) {
                Ok(result) => {
                    if let Ok(mut c) = cache.lock() {
                        c.invalidate_root(&params.root_path);
                    }
                    JsonRpcResponse::ok(id, serde_json::to_value(result).unwrap())
                }
                Err(err) => JsonRpcResponse::err(id, INTERNAL_ERROR, err.to_string()),
            }
        }
        "repo/graph" => {
            let params: ScanParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return (!is_notification).then(|| {
                        JsonRpcResponse::err(
                            id,
                            INVALID_PARAMS,
                            format!("Invalid repo/graph params: {err}"),
                        )
                    });
                }
            };

            match build_repository_graph(Path::new(&params.root_path), params.include_hidden) {
                Ok(result) => {
                    let key = GraphCache::canonical_key(&params.root_path, params.include_hidden);
                    let payload = serde_json::to_value(&result).unwrap();
                    if let Ok(mut c) = cache.lock() {
                        c.invalidate_root(&params.root_path);
                        c.insert(key, result);
                    }
                    JsonRpcResponse::ok(id, payload)
                }
                Err(err) => JsonRpcResponse::err(id, INTERNAL_ERROR, err.to_string()),
            }
        }
        "trace/fromFile" => {
            let params: TraceParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return (!is_notification).then(|| {
                        JsonRpcResponse::err(
                            id,
                            INVALID_PARAMS,
                            format!("Invalid trace/fromFile params: {err}"),
                        )
                    });
                }
            };

            let key = GraphCache::canonical_key(&params.root_path, params.include_hidden);
            let graph = match get_or_build_graph(cache, &key, &params.root_path, params.include_hidden) {
                Ok(g) => g,
                Err(err) => {
                    return (!is_notification)
                        .then(|| JsonRpcResponse::err(id, INTERNAL_ERROR, err));
                }
            };
            let result = trace_request_from_graph(&graph, &params.from_path);
            JsonRpcResponse::ok(id, serde_json::to_value(result).unwrap())
        }
        "trace/blastRadius" => {
            let params: TraceParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return (!is_notification).then(|| {
                        JsonRpcResponse::err(
                            id,
                            INVALID_PARAMS,
                            format!("Invalid trace/blastRadius params: {err}"),
                        )
                    });
                }
            };

            let key = GraphCache::canonical_key(&params.root_path, params.include_hidden);
            let graph = match get_or_build_graph(cache, &key, &params.root_path, params.include_hidden) {
                Ok(g) => g,
                Err(err) => {
                    return (!is_notification)
                        .then(|| JsonRpcResponse::err(id, INTERNAL_ERROR, err));
                }
            };
            let result = trace_blast_radius_from_graph(&graph, &params.from_path);
            JsonRpcResponse::ok(id, serde_json::to_value(result).unwrap())
        }
        "symbol/explode" => {
            let params: ExplodeParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return (!is_notification).then(|| {
                        JsonRpcResponse::err(
                            id,
                            INVALID_PARAMS,
                            format!("Invalid symbol/explode params: {err}"),
                        )
                    });
                }
            };

            match explode_file_symbols(Path::new(&params.root_path), &params.file_path) {
                Ok(result) => JsonRpcResponse::ok(id, serde_json::to_value(result).unwrap()),
                Err(err) => JsonRpcResponse::err(id, INTERNAL_ERROR, err.to_string()),
            }
        }
        other => JsonRpcResponse::err(id, METHOD_NOT_FOUND, format!("Method not found: {other}")),
    };

    (!is_notification).then_some(response)
}

fn get_or_build_graph(
    cache: &Arc<Mutex<GraphCache>>,
    key: &(String, bool),
    root_path: &str,
    include_hidden: bool,
) -> Result<GraphResult, String> {
    if let Ok(mut c) = cache.lock() {
        if let Some(g) = c.get(key) {
            return Ok(g);
        }
    }
    let built = build_repository_graph(Path::new(root_path), include_hidden)
        .map_err(|e| e.to_string())?;
    if let Ok(mut c) = cache.lock() {
        c.insert(key.clone(), built.clone());
    }
    Ok(built)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handles_ping_and_unknown_method() {
        let ping = r#"{"jsonrpc":"2.0","id":1,"method":"engine/ping","params":{}}"#;
        let resp = handle_line(ping).unwrap();
        assert!(resp.error.is_none());
        let val = resp.result.unwrap();
        assert_eq!(val["engine"], "blackbox-engine");
        assert_eq!(val["status"], "ready");

        let unknown = r#"{"jsonrpc":"2.0","id":2,"method":"does/not/exist","params":{}}"#;
        let err_resp = handle_line(unknown).unwrap();
        assert_eq!(err_resp.error.unwrap().code, METHOD_NOT_FOUND);
    }

    #[test]
    fn returns_invalid_request_and_ignores_notifications() {
        let bad_ver = r#"{"jsonrpc":"1.0","id":1,"method":"engine/ping"}"#;
        let resp = handle_line(bad_ver).unwrap();
        assert_eq!(resp.error.unwrap().code, INVALID_REQUEST);

        let bad_json = r#"{not json"#;
        let resp = handle_line(bad_json).unwrap();
        assert_eq!(resp.error.unwrap().code, PARSE_ERROR);

        let notification = r#"{"jsonrpc":"2.0","method":"repo/invalidate","params":{"rootPath":"/tmp"}}"#;
        assert!(handle_line(notification).is_none());
    }
}
