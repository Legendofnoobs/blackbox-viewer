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
        let group = i / 4;
        let (rel, body) = match i % 4 {
            0 => (
                format!("web/mod_{bucket}/Component_{group}.tsx"),
                format!("import {{ callApi_{group} }} from './api_{group}';\nexport function Component_{group}() {{ return callApi_{group}(); }}\n"),
            ),
            1 => (
                format!("web/mod_{bucket}/api_{group}.ts"),
                format!("export async function callApi_{group}() {{ return fetch('/api/res/{group}'); }}\n"),
            ),
            2 => (
                format!("py/mod_{bucket}/route_{group}.py"),
                format!("@router.get('/api/res/{group}')\ndef get_res_{group}():\n    return {group}\n"),
            ),
            _ => (
                format!("rs/mod_{bucket}/handler_{group}.rs"),
                format!("pub fn handle_{group}() -> i32 {{ {group} }}\n"),
            ),
        };
        let full = root.join(rel);
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let mut f = File::create(full).unwrap();
        f.write_all(body.as_bytes()).unwrap();
    }

    let prisma_dir = root.join("prisma");
    fs::create_dir_all(&prisma_dir).unwrap();
    let mut prisma_body = String::from("datasource db { provider = \"postgresql\" }\n");
    for t in 0..20 {
        prisma_body.push_str(&format!(
            "model Table_{t} {{\n  id Int @id\n  name String\n}}\n"
        ));
    }
    fs::write(prisma_dir.join("schema.prisma"), prisma_body).unwrap();

    let start = Instant::now();
    let graph = build_repository_graph(root, false).unwrap();
    let elapsed_ms = start.elapsed().as_millis();

    println!(
        "5,000-file (+schema) benchmark: nodes={}, edges={}, symbols={}, routes={}, scan={}ms, parse={}ms, total={}ms",
        graph.stats.total_nodes,
        graph.stats.total_edges,
        graph.stats.total_symbols,
        graph.routes.len(),
        graph.stats.scan_duration_ms,
        graph.stats.parse_duration_ms,
        elapsed_ms
    );

    assert_eq!(graph.stats.total_nodes, 5001);
    assert!(
        graph.stats.total_edges > 1000,
        "Expected realistic edges in scale benchmark, got {}",
        graph.stats.total_edges
    );
    assert!(
        !graph.routes.is_empty(),
        "Expected extracted routes in scale benchmark"
    );
    assert!(
        elapsed_ms < 4000,
        "Expected 5,000-file cold index < 4000ms, got {elapsed_ms}ms"
    );
}
