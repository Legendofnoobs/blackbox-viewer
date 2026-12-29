use std::fs::{self, File};
use std::io::Write;
use std::time::Instant;

use bb_graph::build_repository_graph;
use tempfile::tempdir;

#[test]
#[ignore = "run explicitly with: cargo test --release -p bb-graph --test scale_bench -- --ignored --nocapture"]
fn indexes_5000_files_within_budget() {
    let dir = tempdir().unwrap();
    let root = dir.path();

    for i in 0..5000 {
        let bucket = i / 50;
        let (rel, body) = match i % 4 {
            0 => (
                format!("web/mod_{bucket}/Component_{i}.tsx"),
                format!("import {{ callApi_{i} }} from './api_{i}';\nexport function Component_{i}() {{ return callApi_{i}(); }}\n"),
            ),
            1 => (
                format!("web/mod_{bucket}/api_{i}.ts"),
                format!("export async function callApi_{i}() {{ return fetch('/api/res/{i}'); }}\n"),
            ),
            2 => (
                format!("py/mod_{bucket}/route_{i}.py"),
                format!("@router.get('/api/res/{i}')\ndef get_res_{i}():\n    return {i}\n"),
            ),
            _ => (
                format!("rs/mod_{bucket}/handler_{i}.rs"),
                format!("pub fn handle_{i}() -> i32 {{ {i} }}\n"),
            ),
        };
        let full = root.join(rel);
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let mut f = File::create(full).unwrap();
        f.write_all(body.as_bytes()).unwrap();
    }

    let start = Instant::now();
    let graph = build_repository_graph(root, false).unwrap();
    let elapsed_ms = start.elapsed().as_millis();

    println!(
        "5,000-file benchmark: nodes={}, edges={}, symbols={}, routes={}, scan={}ms, parse={}ms, total={}ms",
        graph.stats.total_nodes,
        graph.stats.total_edges,
        graph.stats.total_symbols,
        graph.routes.len(),
        graph.stats.scan_duration_ms,
        graph.stats.parse_duration_ms,
        elapsed_ms
    );

    assert_eq!(graph.stats.total_nodes, 5000);
    assert!(
        elapsed_ms < 4000,
        "Expected 5,000-file cold index < 4000ms, got {elapsed_ms}ms"
    );
}
