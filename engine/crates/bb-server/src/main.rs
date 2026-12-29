use std::collections::HashMap;
use std::io::{self, BufRead, Write};
use std::path::Path;

use bb_graph::{
    build_repository_graph, explode_file_symbols, trace_blast_radius_from_graph,
    trace_request_from_graph,
};
use bb_protocol::{
    ExplodeParams, GraphResult, JsonRpcRequest, JsonRpcResponse, PingResult, ScanParams,
    TraceParams,
};
use bb_scanner::scan_repository;

const PARSE_ERROR: i32 = -32700;
const INVALID_PARAMS: i32 = -32602;
const METHOD_NOT_FOUND: i32 = -32601;
const INTERNAL_ERROR: i32 = -32603;

type GraphCache = HashMap<(String, bool), GraphResult>;

fn main() -> anyhow::Result<()> {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());
    let mut cache: GraphCache = HashMap::new();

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

        let response = handle_line_with_cache(trimmed, &mut cache);
        serde_json::to_writer(&mut out, &response)?;
        out.write_all(b"\n")?;
        out.flush()?;
    }

    Ok(())
}

#[cfg(test)]
fn handle_line(raw: &str) -> JsonRpcResponse {
    let mut cache = GraphCache::new();
    handle_line_with_cache(raw, &mut cache)
}

fn handle_line_with_cache(raw: &str, cache: &mut GraphCache) -> JsonRpcResponse {
    let req: JsonRpcRequest = match serde_json::from_str(raw) {
        Ok(r) => r,
        Err(err) => {
            return JsonRpcResponse::err(
                serde_json::Value::Null,
                PARSE_ERROR,
                format!("Invalid JSON-RPC request: {err}"),
            );
        }
    };

    if req.jsonrpc != "2.0" {
        return JsonRpcResponse::err(req.id, PARSE_ERROR, "Expected jsonrpc version \"2.0\"");
    }

    match req.method.as_str() {
        "engine/ping" => {
            let result = PingResult {
                engine: "blackbox-engine".to_string(),
                version: env!("CARGO_PKG_VERSION").to_string(),
                status: "ready".to_string(),
            };
            JsonRpcResponse::ok(req.id, serde_json::to_value(result).unwrap())
        }
        "repo/scan" => {
            let params: ScanParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return JsonRpcResponse::err(
                        req.id,
                        INVALID_PARAMS,
                        format!("Invalid repo/scan params: {err}"),
                    );
                }
            };

            match scan_repository(Path::new(&params.root_path), params.include_hidden) {
                Ok(result) => JsonRpcResponse::ok(req.id, serde_json::to_value(result).unwrap()),
                Err(err) => JsonRpcResponse::err(req.id, INTERNAL_ERROR, err.to_string()),
            }
        }
        "repo/graph" => {
            let params: ScanParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return JsonRpcResponse::err(
                        req.id,
                        INVALID_PARAMS,
                        format!("Invalid repo/graph params: {err}"),
                    );
                }
            };

            match build_repository_graph(Path::new(&params.root_path), params.include_hidden) {
                Ok(result) => {
                    let key = (params.root_path.clone(), params.include_hidden);
                    let payload = serde_json::to_value(&result).unwrap();
                    cache.insert(key, result);
                    JsonRpcResponse::ok(req.id, payload)
                }
                Err(err) => JsonRpcResponse::err(req.id, INTERNAL_ERROR, err.to_string()),
            }
        }
        "trace/fromFile" => {
            let params: TraceParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return JsonRpcResponse::err(
                        req.id,
                        INVALID_PARAMS,
                        format!("Invalid trace/fromFile params: {err}"),
                    );
                }
            };

            let key = (params.root_path.clone(), params.include_hidden);
            if !cache.contains_key(&key) {
                match build_repository_graph(Path::new(&params.root_path), params.include_hidden) {
                    Ok(g) => {
                        cache.insert(key.clone(), g);
                    }
                    Err(err) => {
                        return JsonRpcResponse::err(req.id, INTERNAL_ERROR, err.to_string());
                    }
                }
            }
            let result = trace_request_from_graph(&cache[&key], &params.from_path);
            JsonRpcResponse::ok(req.id, serde_json::to_value(result).unwrap())
        }
        "trace/blastRadius" => {
            let params: TraceParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return JsonRpcResponse::err(
                        req.id,
                        INVALID_PARAMS,
                        format!("Invalid trace/blastRadius params: {err}"),
                    );
                }
            };

            let key = (params.root_path.clone(), params.include_hidden);
            if !cache.contains_key(&key) {
                match build_repository_graph(Path::new(&params.root_path), params.include_hidden) {
                    Ok(g) => {
                        cache.insert(key.clone(), g);
                    }
                    Err(err) => {
                        return JsonRpcResponse::err(req.id, INTERNAL_ERROR, err.to_string());
                    }
                }
            }
            let result = trace_blast_radius_from_graph(&cache[&key], &params.from_path);
            JsonRpcResponse::ok(req.id, serde_json::to_value(result).unwrap())
        }
        "symbol/explode" => {
            let params: ExplodeParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return JsonRpcResponse::err(
                        req.id,
                        INVALID_PARAMS,
                        format!("Invalid symbol/explode params: {err}"),
                    );
                }
            };

            match explode_file_symbols(Path::new(&params.root_path), &params.file_path) {
                Ok(result) => JsonRpcResponse::ok(req.id, serde_json::to_value(result).unwrap()),
                Err(err) => JsonRpcResponse::err(req.id, INTERNAL_ERROR, err.to_string()),
            }
        }
        other => JsonRpcResponse::err(
            req.id,
            METHOD_NOT_FOUND,
            format!("Method not found: {other}"),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handles_ping_and_unknown_method() {
        let ping = r#"{"jsonrpc":"2.0","id":1,"method":"engine/ping","params":{}}"#;
        let resp = handle_line(ping);
        assert!(resp.error.is_none());
        let val = resp.result.unwrap();
        assert_eq!(val["engine"], "blackbox-engine");
        assert_eq!(val["status"], "ready");

        let unknown = r#"{"jsonrpc":"2.0","id":2,"method":"does/not/exist","params":{}}"#;
        let err_resp = handle_line(unknown);
        assert_eq!(err_resp.error.unwrap().code, METHOD_NOT_FOUND);
    }
}
