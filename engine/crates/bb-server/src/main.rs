use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex};
use std::thread;

use bb_api::{compute_api_blast_radius, export_api_catalog, scan_api_catalog};
use bb_db::{
    compute_db_blast_radius, compute_git_schema_diff, export_db_schema, find_table_code_usages,
    get_db_timeline_step, scan_db_migration_timeline, scan_db_schema,
};
use bb_graph::{
    build_repository_graph, explode_file_symbols, remove_file_from_graph,
    trace_blast_radius_from_graph, trace_request_from_graph, update_file_in_graph,
};
use bb_protocol::{
    ApiBlastRadiusParams, ApiCatalogResult, ApiExportParams, ApiScanParams,
    DbBlastRadiusParams, DbCodeUsagesParams, DbDiffParams, DbExportParams, DbScanParams,
    DbSchemaResult, DbTimelineStepParams, ExplodeParams, FileMutationParams, GraphResult,
    JsonRpcRequest, JsonRpcResponse, PingResult, ScanParams, TraceParams,
};
use bb_scanner::{normalize_canonical_path, scan_repository};
use serde::Deserialize;

const PARSE_ERROR: i32 = -32700;
const INVALID_REQUEST: i32 = -32600;
const METHOD_NOT_FOUND: i32 = -32601;
const INVALID_PARAMS: i32 = -32602;
const INTERNAL_ERROR: i32 = -32603;

const MAX_CACHE_ENTRIES: usize = 2;
const MAX_LINE_BYTES: usize = 16 * 1024 * 1024;
const MAX_HEAVY_WORKERS: usize = 2;

#[derive(serde::Serialize)]
struct StreamOkResponse<'a, T: serde::Serialize> {
    jsonrpc: &'static str,
    id: &'a serde_json::Value,
    result: &'a T,
}

fn write_stream_ok<T: serde::Serialize>(
    writer: &Arc<Mutex<io::BufWriter<io::Stdout>>>,
    id: &serde_json::Value,
    result: &T,
) -> bool {
    let envelope = StreamOkResponse {
        jsonrpc: "2.0",
        id,
        result,
    };
    let mut buf = match serde_json::to_vec(&envelope) {
        Ok(b) => b,
        Err(err) => {
            eprintln!("[blackbox-engine] stdout serialize error: {err}");
            return false;
        }
    };
    buf.push(b'\n');
    let Ok(mut out) = writer.lock() else {
        return false;
    };
    if let Err(err) = out.write_all(&buf).and_then(|_| out.flush()) {
        if err.kind() == io::ErrorKind::BrokenPipe {
            return false;
        }
        eprintln!("[blackbox-engine] stdout write error: {err}");
        return false;
    }
    true
}

/// Drops `preview_lines` from cached graphs since trace/blast/mutation queries never read them.
fn strip_preview_lines(graph: &mut GraphResult) {
    for node in &mut graph.nodes {
        node.preview_lines.clear();
        node.preview_lines.shrink_to_fit();
    }
}

fn normalize_root_key(root_path: &str) -> String {
    let canon = fs::canonicalize(root_path)
        .map(normalize_canonical_path)
        .map(|p| p.display().to_string())
        .unwrap_or_else(|_| root_path.to_string());
    canon.replace('\\', "/").trim_end_matches('/').to_string()
}

fn ok_json<T: serde::Serialize>(id: serde_json::Value, value: &T) -> JsonRpcResponse {
    match serde_json::to_value(value) {
        Ok(v) => JsonRpcResponse::ok(id, v),
        Err(err) => JsonRpcResponse::err(id, INTERNAL_ERROR, format!("Serialize error: {err}")),
    }
}

struct GraphCache {
    entries: HashMap<(String, bool), GraphResult>,
    db_entries: HashMap<String, DbSchemaResult>,
    db_order: VecDeque<String>,
    api_entries: HashMap<(String, bool), ApiCatalogResult>,
    api_order: VecDeque<(String, bool)>,
    order: VecDeque<(String, bool)>,
    generations: HashMap<String, u64>,
}

impl GraphCache {
    fn new() -> Self {
        Self {
            entries: HashMap::new(),
            db_entries: HashMap::new(),
            db_order: VecDeque::new(),
            api_entries: HashMap::new(),
            api_order: VecDeque::new(),
            order: VecDeque::new(),
            generations: HashMap::new(),
        }
    }

    fn canonical_key(root_path: &str, include_hidden: bool) -> (String, bool) {
        (normalize_root_key(root_path), include_hidden)
    }

    fn bump_generation(&mut self, root_path: &str) -> u64 {
        let root_key = normalize_root_key(root_path);
        let gen = self.generations.entry(root_key).or_insert(0);
        *gen += 1;
        *gen
    }

    fn is_latest_generation(&self, root_path: &str, gen: u64) -> bool {
        let root_key = normalize_root_key(root_path);
        self.generations.get(&root_key).copied().unwrap_or(0) == gen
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

    fn insert(&mut self, key: (String, bool), mut value: GraphResult) {
        strip_preview_lines(&mut value);
        self.order.retain(|k| k != &key);
        self.order.push_back(key.clone());
        self.entries.insert(key, value);
        while self.order.len() > MAX_CACHE_ENTRIES {
            if let Some(oldest) = self.order.pop_front() {
                self.entries.remove(&oldest);
            }
        }
    }

    fn insert_db(&mut self, key: String, value: DbSchemaResult) {
        self.db_order.retain(|k| k != &key);
        self.db_order.push_back(key.clone());
        self.db_entries.insert(key, value);
        while self.db_order.len() > MAX_CACHE_ENTRIES {
            if let Some(oldest) = self.db_order.pop_front() {
                self.db_entries.remove(&oldest);
            }
        }
    }

    fn insert_api(&mut self, key: (String, bool), value: ApiCatalogResult) {
        self.api_order.retain(|k| k != &key);
        self.api_order.push_back(key.clone());
        self.api_entries.insert(key, value);
        while self.api_order.len() > MAX_CACHE_ENTRIES {
            if let Some(oldest) = self.api_order.pop_front() {
                self.api_entries.remove(&oldest);
            }
        }
    }

    fn invalidate_derived(&mut self, root_path: &str) {
        let canon = normalize_root_key(root_path);
        self.api_entries.retain(|(r, _), _| r != &canon);
        self.api_order.retain(|(r, _)| r != &canon);
        self.db_entries.remove(&canon);
        self.db_order.retain(|r| r != &canon);
    }

    fn invalidate_root(&mut self, root_path: &str) {
        let canon = normalize_root_key(root_path);
        self.entries.retain(|(r, _), _| r != &canon);
        self.api_entries.retain(|(r, _), _| r != &canon);
        self.db_entries.remove(&canon);
        self.order.retain(|(r, _)| r != &canon);
    }
}

struct HeavyPool {
    queue: Arc<(Mutex<(VecDeque<Box<dyn FnOnce() + Send>>, bool)>, Condvar)>,
    handles: Vec<thread::JoinHandle<()>>,
}

impl HeavyPool {
    fn new(size: usize) -> Self {
        let queue = Arc::new((Mutex::new((VecDeque::<Box<dyn FnOnce() + Send>>::new(), false)), Condvar::new()));
        let mut handles = Vec::with_capacity(size);
        for _ in 0..size {
            let q = Arc::clone(&queue);
            handles.push(thread::spawn(move || loop {
                let job = {
                    let (lock, cv) = &*q;
                    let mut guard = match lock.lock() {
                        Ok(g) => g,
                        Err(_) => break,
                    };
                    while guard.0.is_empty() && !guard.1 {
                        guard = match cv.wait(guard) {
                            Ok(g) => g,
                            Err(_) => return,
                        };
                    }
                    if guard.0.is_empty() && guard.1 {
                        break;
                    }
                    guard.0.pop_front()
                };
                if let Some(task) = job {
                    task();
                }
            }));
        }
        Self { queue, handles }
    }

    fn submit(&self, job: Box<dyn FnOnce() + Send>) {
        let (lock, cv) = &*self.queue;
        if let Ok(mut guard) = lock.lock() {
            guard.0.push_back(job);
            cv.notify_one();
        }
    }

    fn shutdown(self) {
        {
            let (lock, cv) = &*self.queue;
            if let Ok(mut guard) = lock.lock() {
                guard.1 = true;
                cv.notify_all();
            }
        }
        for h in self.handles {
            let _ = h.join();
        }
    }
}

/// Reads a single newline-delimited line up to `max_bytes` so malicious/corrupt stdin can't OOM.
fn read_line_capped<R: BufRead>(reader: &mut R, max_bytes: usize) -> io::Result<Option<Result<String, ()>>> {
    let mut buf = Vec::new();
    let mut overflow = false;
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            if buf.is_empty() && !overflow {
                return Ok(None);
            }
            break;
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            let take = &available[..pos];
            if !overflow && buf.len() + take.len() <= max_bytes {
                buf.extend_from_slice(take);
            } else {
                overflow = true;
            }
            reader.consume(pos + 1);
            break;
        } else {
            let len = available.len();
            if !overflow && buf.len() + len <= max_bytes {
                buf.extend_from_slice(available);
            } else {
                overflow = true;
            }
            reader.consume(len);
        }
    }
    if overflow {
        return Ok(Some(Err(())));
    }
    let s = String::from_utf8_lossy(&buf).into_owned();
    Ok(Some(Ok(s)))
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
    let mut buf = match serde_json::to_vec(response) {
        Ok(b) => b,
        Err(err) => {
            eprintln!("[blackbox-engine] stdout serialize error: {err}");
            return false;
        }
    };
    buf.push(b'\n');
    if let Err(err) = out.write_all(&buf).and_then(|_| out.flush()) {
        if err.kind() == io::ErrorKind::BrokenPipe {
            return false;
        }
        eprintln!("[blackbox-engine] stdout write error: {err}");
        return false;
    }
    true
}

fn run_check_cli(args: &[String]) -> i32 {
    let mut root = ".".to_string();
    let mut fail_on_cycles = false;
    let mut fail_on_backwards = false;
    let mut fail_on_rules = false;
    let mut include_hidden = false;
    let mut json_output = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--root" => {
                if let Some(val) = args.get(i + 1) {
                    root = val.clone();
                    i += 1;
                } else {
                    eprintln!("Error: --root requires a path");
                    return 2;
                }
            }
            "--fail-on-cycles" => fail_on_cycles = true,
            "--fail-on-backwards" => fail_on_backwards = true,
            "--fail-on-rules" => fail_on_rules = true,
            "--include-hidden" => include_hidden = true,
            "--json" => json_output = true,
            "--help" | "-h" => {
                println!(
                    "Usage: blackbox-engine check [--root <path>] [--fail-on-cycles] [--fail-on-backwards] [--fail-on-rules] [--include-hidden] [--json]"
                );
                return 0;
            }
            other => {
                eprintln!("Unknown option: {other}");
                return 2;
            }
        }
        i += 1;
    }

    let graph = match build_repository_graph(Path::new(&root), include_hidden) {
        Ok(g) => g,
        Err(err) => {
            eprintln!("Error building graph: {err}");
            return 2;
        }
    };

    let cycle_files: Vec<String> = graph
        .nodes
        .iter()
        .filter(|n| n.in_cycle)
        .map(|n| n.file.relative_path.clone())
        .collect();
    let backwards_edges: Vec<String> = graph
        .edges
        .iter()
        .filter(|e| e.is_backwards_edge)
        .map(|e| format!("{} -> {}", e.source, e.target))
        .collect();
    let rule_violations: Vec<String> = graph
        .edges
        .iter()
        .filter(|e| e.is_rule_violation)
        .map(|e| {
            let rule = e.rule_violation.as_deref().unwrap_or("rule");
            format!("{} -> {} ({})", e.source, e.target, rule)
        })
        .collect();
    let cochange_pairs: Vec<String> = graph
        .edges
        .iter()
        .filter(|e| e.kind == bb_protocol::EdgeKind::Cochange)
        .map(|e| format!("{} <-> {} ({})", e.source, e.target, e.label))
        .collect();

    if json_output {
        let payload = serde_json::json!({
            "rootPath": graph.root_path,
            "healthScore": graph.stats.health_score,
            "stats": graph.stats,
            "frameworks": graph.frameworks,
            "cycles": cycle_files,
            "backwardsEdges": backwards_edges,
            "ruleViolations": rule_violations,
            "cochangePairs": cochange_pairs,
            "warnings": graph.warnings,
        });
        println!("{}", serde_json::to_string_pretty(&payload).unwrap_or_default());
    } else {
        println!(
            "Blackbox check: {} files, {} edges, {} symbols, {} routes (health {}/100)",
            graph.stats.total_nodes,
            graph.stats.total_edges,
            graph.stats.total_symbols,
            graph.routes.len(),
            graph.stats.health_score
        );
        if !graph.frameworks.is_empty() {
            let names: Vec<String> = graph
                .frameworks
                .iter()
                .map(|f| match &f.version {
                    Some(v) => format!("{} ({v})", f.name),
                    None => f.name.clone(),
                })
                .collect();
            println!("Frameworks ({}): {}", graph.frameworks.len(), names.join(", "));
        }
        println!("Cycles: {} files", cycle_files.len());
        for f in &cycle_files {
            println!("  [cycle] {f}");
        }
        println!("Backwards layering edges: {}", backwards_edges.len());
        for e in &backwards_edges {
            println!("  [backwards] {e}");
        }
        println!("Architecture rule violations: {}", rule_violations.len());
        for v in &rule_violations {
            println!("  [rule] {v}");
        }
        println!("Temporal co-change pairs: {}", cochange_pairs.len());
        for p in &cochange_pairs {
            println!("  [cochange] {p}");
        }
        for w in &graph.warnings {
            eprintln!("  [warning] {w}");
        }
    }

    if (fail_on_cycles && !cycle_files.is_empty())
        || (fail_on_backwards && !backwards_edges.is_empty())
        || (fail_on_rules && !rule_violations.is_empty())
    {
        1
    } else {
        0
    }
}

fn main() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(|s| s.as_str()) == Some("check") {
        let code = run_check_cli(&args[2..]);
        std::process::exit(code);
    }

    let stdin = io::stdin();
    let mut reader = io::BufReader::new(stdin.lock());
    let stdout = Arc::new(Mutex::new(io::BufWriter::new(io::stdout())));
    let cache = Arc::new(Mutex::new(GraphCache::new()));
    let pool = HeavyPool::new(MAX_HEAVY_WORKERS);

    loop {
        let line_res = match read_line_capped(&mut reader, MAX_LINE_BYTES) {
            Ok(Some(res)) => res,
            Ok(None) => break,
            Err(err) => {
                eprintln!("[blackbox-engine] stdin read error: {err}");
                break;
            }
        };

        let line = match line_res {
            Ok(l) => l,
            Err(()) => {
                let resp = JsonRpcResponse::err(
                    serde_json::Value::Null,
                    INVALID_REQUEST,
                    format!("Request exceeds {MAX_LINE_BYTES} byte limit"),
                );
                if !write_response(&stdout, &resp) {
                    break;
                }
                continue;
            }
        };

        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let raw = trimmed.to_string();
        let req_val = serde_json::from_str::<serde_json::Value>(&raw).ok();
        let req_method = req_val
            .as_ref()
            .and_then(|v| v.get("method").and_then(|m| m.as_str()).map(|s| s.to_string()));

        // Run heavy graph/scan requests on a bounded worker pool so pings/explodes stay responsive.
        // Bump generation on the main stdin loop BEFORE submitting so out-of-order workers cannot
        // overwrite a newer request's cache entry.
        if matches!(req_method.as_deref(), Some("repo/graph") | Some("repo/scan")) {
            let pre_gen = if req_method.as_deref() == Some("repo/graph") {
                req_val
                    .as_ref()
                    .and_then(|v| v.get("params"))
                    .and_then(|p| p.get("rootPath").or_else(|| p.get("root_path")))
                    .and_then(|r| r.as_str())
                    .and_then(|root_path| cache.lock().ok().map(|mut c| c.bump_generation(root_path)))
            } else {
                None
            };
            let stdout_ref = Arc::clone(&stdout);
            let cache_ref = Arc::clone(&cache);
            pool.submit(Box::new(move || {
                handle_heavy_streaming(&raw, &cache_ref, &stdout_ref, pre_gen);
            }));
        } else if let Some(resp) = handle_line_with_cache(&raw, &cache) {
            if !write_response(&stdout, &resp) {
                break;
            }
        }
    }

    pool.shutdown();
    Ok(())
}

fn handle_heavy_streaming(
    raw: &str,
    cache: &Arc<Mutex<GraphCache>>,
    stdout: &Arc<Mutex<io::BufWriter<io::Stdout>>>,
    pre_bumped_gen: Option<u64>,
) {
    let raw_val: serde_json::Value = match serde_json::from_str(raw) {
        Ok(v) => v,
        Err(err) => {
            let _ = write_response(
                stdout,
                &JsonRpcResponse::err(serde_json::Value::Null, PARSE_ERROR, format!("Invalid JSON: {err}")),
            );
            return;
        }
    };
    let req: JsonRpcRequest = match serde_json::from_value(raw_val) {
        Ok(r) => r,
        Err(err) => {
            let _ = write_response(
                stdout,
                &JsonRpcResponse::err(serde_json::Value::Null, INVALID_REQUEST, format!("Invalid JSON-RPC request: {err}")),
            );
            return;
        }
    };
    let is_notification = req.id.is_none();
    let id = req.id.unwrap_or(serde_json::Value::Null);
    if req.jsonrpc != "2.0" {
        if !is_notification {
            let _ = write_response(
                stdout,
                &JsonRpcResponse::err(id, INVALID_REQUEST, "Expected jsonrpc version \"2.0\""),
            );
        }
        return;
    }

    match req.method.as_str() {
        "repo/graph" => {
            let params: ScanParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    if !is_notification {
                        let _ = write_response(
                            stdout,
                            &JsonRpcResponse::err(id, INVALID_PARAMS, format!("Invalid repo/graph params: {err}")),
                        );
                    }
                    return;
                }
            };
            let req_gen = pre_bumped_gen.unwrap_or_else(|| {
                cache
                    .lock()
                    .map(|mut c| c.bump_generation(&params.root_path))
                    .unwrap_or(0)
            });
            match build_repository_graph(Path::new(&params.root_path), params.include_hidden) {
                Ok(result) => {
                    // Stream straight to stdout without building a serde_json::Value DOM tree
                    if !is_notification {
                        let _ = write_stream_ok(stdout, &id, &result);
                    }
                    let key = GraphCache::canonical_key(&params.root_path, params.include_hidden);
                    if let Ok(mut c) = cache.lock() {
                        if c.is_latest_generation(&params.root_path, req_gen) {
                            c.invalidate_root(&params.root_path);
                            c.insert(key, result);
                        }
                    }
                }
                Err(err) => {
                    if !is_notification {
                        let _ = write_response(stdout, &JsonRpcResponse::err(id, INTERNAL_ERROR, err.to_string()));
                    }
                }
            }
        }
        "repo/scan" => {
            let params: ScanParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    if !is_notification {
                        let _ = write_response(
                            stdout,
                            &JsonRpcResponse::err(id, INVALID_PARAMS, format!("Invalid repo/scan params: {err}")),
                        );
                    }
                    return;
                }
            };
            match scan_repository(Path::new(&params.root_path), params.include_hidden) {
                Ok(result) => {
                    if let Ok(mut c) = cache.lock() {
                        c.bump_generation(&params.root_path);
                        c.invalidate_root(&params.root_path);
                    }
                    if !is_notification {
                        let _ = write_stream_ok(stdout, &id, &result);
                    }
                }
                Err(err) => {
                    if !is_notification {
                        let _ = write_response(stdout, &JsonRpcResponse::err(id, INTERNAL_ERROR, err.to_string()));
                    }
                }
            }
        }
        _ => {
            if let Some(resp) = handle_line_with_cache(raw, cache) {
                let _ = write_response(stdout, &resp);
            }
        }
    }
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
            ok_json(id, &result)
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
                c.bump_generation(&params.root_path);
                c.invalidate_root(&params.root_path);
                let db_key = normalize_root_key(&params.root_path);
                c.db_entries.remove(&db_key);
            }
            JsonRpcResponse::ok(id, serde_json::json!({ "ok": true }))
        }
        "db/getSchema" => {
            let params: DbScanParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return (!is_notification).then(|| {
                        JsonRpcResponse::err(id, INVALID_PARAMS, format!("Invalid db/getSchema params: {err}"))
                    });
                }
            };
            let key = normalize_root_key(&params.root_path);
            if let Ok(c) = cache.lock() {
                if let Some(hit) = c.db_entries.get(&key) {
                    return (!is_notification).then(|| ok_json(id, hit));
                }
            }
            let result = scan_db_schema(Path::new(&params.root_path));
            if let Ok(mut c) = cache.lock() {
                c.insert_db(key, result.clone());
            }
            ok_json(id, &result)
        }
        "db/getTimeline" => {
            let params: DbScanParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return (!is_notification).then(|| {
                        JsonRpcResponse::err(id, INVALID_PARAMS, format!("Invalid db/getTimeline params: {err}"))
                    });
                }
            };
            let steps = scan_db_migration_timeline(Path::new(&params.root_path));
            ok_json(id, &steps)
        }
        "db/codeUsages" => {
            let params: DbCodeUsagesParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return (!is_notification).then(|| {
                        JsonRpcResponse::err(id, INVALID_PARAMS, format!("Invalid db/codeUsages params: {err}"))
                    });
                }
            };
            let key = normalize_root_key(&params.root_path);
            let schema = cache
                .lock()
                .ok()
                .and_then(|c| c.db_entries.get(&key).cloned())
                .unwrap_or_else(|| {
                    let s = scan_db_schema(Path::new(&params.root_path));
                    if let Ok(mut c) = cache.lock() {
                        c.insert_db(key.clone(), s.clone());
                    }
                    s
                });
            let usages = find_table_code_usages(Path::new(&params.root_path), &schema, &params.table);
            ok_json(id, &usages)
        }
        "db/blastRadius" => {
            let params: DbBlastRadiusParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return (!is_notification).then(|| {
                        JsonRpcResponse::err(id, INVALID_PARAMS, format!("Invalid db/blastRadius params: {err}"))
                    });
                }
            };
            let key = normalize_root_key(&params.root_path);
            let schema = cache
                .lock()
                .ok()
                .and_then(|c| c.db_entries.get(&key).cloned())
                .unwrap_or_else(|| {
                    let s = scan_db_schema(Path::new(&params.root_path));
                    if let Ok(mut c) = cache.lock() {
                        c.insert_db(key.clone(), s.clone());
                    }
                    s
                });
            let res = compute_db_blast_radius(
                Path::new(&params.root_path),
                &schema,
                &params.table,
                params.column.as_deref(),
            );
            ok_json(id, &res)
        }
        "db/diff" => {
            let params: DbDiffParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return (!is_notification).then(|| {
                        JsonRpcResponse::err(id, INVALID_PARAMS, format!("Invalid db/diff params: {err}"))
                    });
                }
            };
            let key = normalize_root_key(&params.root_path);
            let schema = cache
                .lock()
                .ok()
                .and_then(|c| c.db_entries.get(&key).cloned())
                .unwrap_or_else(|| {
                    let s = scan_db_schema(Path::new(&params.root_path));
                    if let Ok(mut c) = cache.lock() {
                        c.insert_db(key.clone(), s.clone());
                    }
                    s
                });
            let base_ref = params.base_ref.as_deref().unwrap_or("HEAD");
            let res = compute_git_schema_diff(Path::new(&params.root_path), &schema, base_ref);
            ok_json(id, &res)
        }
        "db/getTimelineStep" => {
            let params: DbTimelineStepParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return (!is_notification).then(|| {
                        JsonRpcResponse::err(id, INVALID_PARAMS, format!("Invalid db/getTimelineStep params: {err}"))
                    });
                }
            };
            match get_db_timeline_step(Path::new(&params.root_path), params.index) {
                Some(step) => ok_json(id, &step),
                None => JsonRpcResponse::err(id, INVALID_PARAMS, format!("Timeline step {} not found", params.index)),
            }
        }
        "db/export" => {
            let params: DbExportParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return (!is_notification).then(|| {
                        JsonRpcResponse::err(id, INVALID_PARAMS, format!("Invalid db/export params: {err}"))
                    });
                }
            };
            let key = normalize_root_key(&params.root_path);
            let schema = cache
                .lock()
                .ok()
                .and_then(|c| c.db_entries.get(&key).cloned())
                .unwrap_or_else(|| {
                    let s = scan_db_schema(Path::new(&params.root_path));
                    if let Ok(mut c) = cache.lock() {
                        c.insert_db(key.clone(), s.clone());
                    }
                    s
                });
            let res = export_db_schema(&schema, &params.format);
            ok_json(id, &res)
        }
        "api/getCatalog" => {
            let params: ApiScanParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return (!is_notification).then(|| {
                        JsonRpcResponse::err(id, INVALID_PARAMS, format!("Invalid api/getCatalog params: {err}"))
                    });
                }
            };
            let gkey = GraphCache::canonical_key(&params.root_path, params.include_hidden);
            if let Ok(c) = cache.lock() {
                if let Some(hit) = c.api_entries.get(&gkey) {
                    return (!is_notification).then(|| ok_json(id, hit));
                }
            }
            let root_path = Path::new(&params.root_path);
            let graph = match cache.lock().ok().and_then(|mut c| c.get(&gkey)) {
                Some(g) => g,
                None => match build_repository_graph(root_path, params.include_hidden) {
                    Ok(g) => {
                        if let Ok(mut c) = cache.lock() {
                            c.insert(gkey.clone(), g.clone());
                        }
                        g
                    }
                    Err(err) => {
                        return (!is_notification)
                            .then(|| JsonRpcResponse::err(id, INTERNAL_ERROR, err.to_string()));
                    }
                },
            };
            let db_key = normalize_root_key(&params.root_path);
            let db_schema = cache
                .lock()
                .ok()
                .and_then(|c| c.db_entries.get(&db_key).cloned())
                .unwrap_or_else(|| {
                    let s = scan_db_schema(root_path);
                    if let Ok(mut c) = cache.lock() {
                        c.insert_db(db_key.clone(), s.clone());
                    }
                    s
                });
            let result = scan_api_catalog(root_path, &graph, &db_schema);
            if let Ok(mut c) = cache.lock() {
                c.insert_api(gkey, result.clone());
            }
            ok_json(id, &result)
        }
        "api/blastRadius" => {
            let params: ApiBlastRadiusParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return (!is_notification).then(|| {
                        JsonRpcResponse::err(id, INVALID_PARAMS, format!("Invalid api/blastRadius params: {err}"))
                    });
                }
            };
            let gkey = GraphCache::canonical_key(&params.root_path, params.include_hidden);
            let root_path = Path::new(&params.root_path);
            let graph = match cache.lock().ok().and_then(|mut c| c.get(&gkey)) {
                Some(g) => g,
                None => match build_repository_graph(root_path, params.include_hidden) {
                    Ok(g) => {
                        if let Ok(mut c) = cache.lock() {
                            c.insert(gkey.clone(), g.clone());
                        }
                        g
                    }
                    Err(err) => {
                        return (!is_notification)
                            .then(|| JsonRpcResponse::err(id, INTERNAL_ERROR, err.to_string()));
                    }
                },
            };
            let catalog = match cache.lock().ok().and_then(|c| c.api_entries.get(&gkey).cloned()) {
                Some(cat) => cat,
                None => {
                    let db_key = normalize_root_key(&params.root_path);
                    let db_schema = cache
                        .lock()
                        .ok()
                        .and_then(|c| c.db_entries.get(&db_key).cloned())
                        .unwrap_or_else(|| scan_db_schema(root_path));
                    let cat = scan_api_catalog(root_path, &graph, &db_schema);
                    if let Ok(mut c) = cache.lock() {
                        c.insert_api(gkey.clone(), cat.clone());
                    }
                    cat
                }
            };
            let res = compute_api_blast_radius(&catalog, &graph, &params.endpoint_id);
            ok_json(id, &res)
        }
        "api/export" => {
            let params: ApiExportParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return (!is_notification).then(|| {
                        JsonRpcResponse::err(id, INVALID_PARAMS, format!("Invalid api/export params: {err}"))
                    });
                }
            };
            let gkey = GraphCache::canonical_key(&params.root_path, false);
            let root_path = Path::new(&params.root_path);
            let catalog = match cache.lock().ok().and_then(|c| c.api_entries.get(&gkey).cloned()) {
                Some(cat) => cat,
                None => {
                    let graph = match get_or_build_graph(cache, &gkey, &params.root_path, false) {
                        Ok(g) => g,
                        Err(err) => {
                            return (!is_notification)
                                .then(|| JsonRpcResponse::err(id, INTERNAL_ERROR, err));
                        }
                    };
                    let db_key = normalize_root_key(&params.root_path);
                    let db_schema = cache
                        .lock()
                        .ok()
                        .and_then(|c| c.db_entries.get(&db_key).cloned())
                        .unwrap_or_else(|| {
                            let s = scan_db_schema(root_path);
                            if let Ok(mut c) = cache.lock() {
                                c.insert_db(db_key.clone(), s.clone());
                            }
                            s
                        });
                    let cat = scan_api_catalog(root_path, &graph, &db_schema);
                    if let Ok(mut c) = cache.lock() {
                        c.insert_api(gkey, cat.clone());
                    }
                    cat
                }
            };
            let res = export_api_catalog(&catalog, &params.format, params.endpoint_id.as_deref());
            ok_json(id, &res)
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
                        c.bump_generation(&params.root_path);
                        c.invalidate_root(&params.root_path);
                    }
                    ok_json(id, &result)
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

            let req_gen = cache
                .lock()
                .map(|mut c| c.bump_generation(&params.root_path))
                .unwrap_or(0);

            match build_repository_graph(Path::new(&params.root_path), params.include_hidden) {
                Ok(result) => {
                    let key = GraphCache::canonical_key(&params.root_path, params.include_hidden);
                    let resp = ok_json(id, &result);
                    if let Ok(mut c) = cache.lock() {
                        if c.is_latest_generation(&params.root_path, req_gen) {
                            c.invalidate_root(&params.root_path);
                            c.insert(key, result);
                        }
                    }
                    resp
                }
                Err(err) => JsonRpcResponse::err(id, INTERNAL_ERROR, err.to_string()),
            }
        }
        "repo/updateFile" => {
            let params: FileMutationParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return (!is_notification).then(|| {
                        JsonRpcResponse::err(
                            id,
                            INVALID_PARAMS,
                            format!("Invalid repo/updateFile params: {err}"),
                        )
                    });
                }
            };

            let key = GraphCache::canonical_key(&params.root_path, params.include_hidden);
            let mut graph = match get_or_build_graph(cache, &key, &params.root_path, params.include_hidden) {
                Ok(g) => g,
                Err(err) => {
                    return (!is_notification)
                        .then(|| JsonRpcResponse::err(id, INTERNAL_ERROR, err));
                }
            };
            match update_file_in_graph(
                &mut graph,
                Path::new(&params.root_path),
                &params.file_path,
                params.include_hidden,
            ) {
                Ok(()) => {
                    strip_preview_lines(&mut graph);
                    let resp = ok_json(id, &graph);
                    if let Ok(mut c) = cache.lock() {
                        c.bump_generation(&params.root_path);
                        c.invalidate_derived(&params.root_path);
                        c.insert(key, graph);
                    }
                    resp
                }
                Err(err) => JsonRpcResponse::err(id, INTERNAL_ERROR, err.to_string()),
            }
        }
        "repo/removeFile" => {
            let params: FileMutationParams = match serde_json::from_value(req.params) {
                Ok(p) => p,
                Err(err) => {
                    return (!is_notification).then(|| {
                        JsonRpcResponse::err(
                            id,
                            INVALID_PARAMS,
                            format!("Invalid repo/removeFile params: {err}"),
                        )
                    });
                }
            };

            let key = GraphCache::canonical_key(&params.root_path, params.include_hidden);
            let existing = cache.lock().ok().and_then(|mut c| c.get(&key));
            let Some(mut graph) = existing else {
                return (!is_notification)
                    .then(|| JsonRpcResponse::ok(id, serde_json::json!({ "ok": true })));
            };
            remove_file_from_graph(&mut graph, &params.file_path);
            let resp = ok_json(id, &graph);
            if let Ok(mut c) = cache.lock() {
                c.bump_generation(&params.root_path);
                c.invalidate_derived(&params.root_path);
                c.insert(key, graph);
            }
            resp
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
            ok_json(id, &result)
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
            ok_json(id, &result)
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
                Ok(result) => ok_json(id, &result),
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

    #[test]
    fn check_cli_detects_cycles_and_exits_nonzero() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(root.join("src/a.ts"), "import { b } from './b';\nexport const a = b;\n").unwrap();
        fs::write(root.join("src/b.ts"), "import { a } from './a';\nexport const b = a;\n").unwrap();

        let args = vec![
            "--root".to_string(),
            root.display().to_string(),
            "--fail-on-cycles".to_string(),
        ];
        assert_eq!(run_check_cli(&args), 1);

        let pass_args = vec!["--root".to_string(), root.display().to_string()];
        assert_eq!(run_check_cli(&pass_args), 0);
    }
}
