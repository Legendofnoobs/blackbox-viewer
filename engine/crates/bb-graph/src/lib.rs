use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Instant;

use bb_parser::{parse_file, ParsedFile};
use bb_protocol::{EdgeKind, GraphEdge, GraphNode, GraphResult, GraphStats, Language, ScannedFile};
use bb_scanner::{scan_repository, ScanError};
use petgraph::graph::{DiGraph, NodeIndex};
use rayon::prelude::*;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum GraphError {
    #[error(transparent)]
    Scan(#[from] ScanError),
}

/// Scans, parses in parallel with Tree-sitter, and builds a resolved import graph.
pub fn build_repository_graph(root: &Path, include_hidden: bool) -> Result<GraphResult, GraphError> {
    let scan = scan_repository(root, include_hidden)?;
    let root_path = PathBuf::from(&scan.root_path);

    let parse_start = Instant::now();
    let parsed_files: Vec<(ScannedFile, ParsedFile)> = scan
        .files
        .into_par_iter()
        .map(|file| {
            let full_path = root_path.join(&file.relative_path);
            let parsed = parse_file(&full_path, file.language).unwrap_or_default();
            (file, parsed)
        })
        .collect();
    let parse_duration_ms = parse_start.elapsed().as_millis() as u32;

    // Lookup set of all known repository relative paths
    let path_set: HashSet<String> = parsed_files
        .iter()
        .map(|(f, _)| f.relative_path.clone())
        .collect();

    let mut graph: DiGraph<GraphNode, GraphEdge> = DiGraph::new();
    let mut node_indices: HashMap<String, NodeIndex> = HashMap::new();
    let mut total_symbols: u32 = 0;

    for (file, parsed) in &parsed_files {
        total_symbols += parsed.symbols.len() as u32;
        let idx = graph.add_node(GraphNode {
            file: file.clone(),
            symbols: parsed.symbols.clone(),
            imports: parsed.imports.iter().map(|i| i.specifier.clone()).collect(),
            outgoing_count: 0,
            incoming_count: 0,
        });
        node_indices.insert(file.relative_path.clone(), idx);
    }

    let mut seen_edges: HashSet<(String, String)> = HashSet::new();
    let mut edges: Vec<GraphEdge> = Vec::new();

    for (file, parsed) in &parsed_files {
        let Some(&src_idx) = node_indices.get(&file.relative_path) else {
            continue;
        };

        for raw in &parsed.imports {
            if let Some(target_path) = resolve_import(file, &raw.specifier, &path_set) {
                if target_path == file.relative_path {
                    continue;
                }
                if !seen_edges.insert((file.relative_path.clone(), target_path.clone())) {
                    continue;
                }
                if let Some(&dst_idx) = node_indices.get(&target_path) {
                    let edge = GraphEdge {
                        source: file.relative_path.clone(),
                        target: target_path,
                        kind: EdgeKind::Import,
                        label: raw.specifier.clone(),
                        line: raw.line,
                    };
                    graph.add_edge(src_idx, dst_idx, edge.clone());
                    graph[src_idx].outgoing_count += 1;
                    graph[dst_idx].incoming_count += 1;
                    edges.push(edge);
                }
            }
        }
    }

    let nodes: Vec<GraphNode> = graph.node_weights().cloned().collect();
    let stats = GraphStats {
        total_nodes: nodes.len() as u32,
        hidden_files: scan.stats.hidden_files,
        total_edges: edges.len() as u32,
        total_symbols,
        scan_duration_ms: scan.stats.scan_duration_ms,
        parse_duration_ms,
    };

    Ok(GraphResult {
        root_path: scan.root_path,
        nodes,
        edges,
        stats,
    })
}

fn resolve_import(file: &ScannedFile, specifier: &str, known_paths: &HashSet<String>) -> Option<String> {
    match file.language {
        Language::TypeScript | Language::Tsx | Language::JavaScript | Language::Jsx => {
            resolve_js_ts_import(file, specifier, known_paths)
        }
        Language::Python => resolve_python_import(file, specifier, known_paths),
        Language::Rust => resolve_rust_import(file, specifier, known_paths),
        _ => None,
    }
}

fn resolve_js_ts_import(file: &ScannedFile, spec: &str, known: &HashSet<String>) -> Option<String> {
    if !spec.starts_with("./") && !spec.starts_with("../") {
        return None;
    }

    let base_dir = if file.directory.is_empty() {
        Path::new("")
    } else {
        Path::new(&file.directory)
    };

    let normalized = normalize_posix_path(&base_dir.join(spec));
    let extensions = ["", ".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs"];

    for ext in extensions {
        let candidate = format!("{normalized}{ext}");
        if known.contains(&candidate) {
            return Some(candidate);
        }
    }

    // Handle `.js` import pointing to `.ts` source (NodeNext ESM convention)
    if let Some(stem) = normalized.strip_suffix(".js") {
        for ext in [".ts", ".tsx"] {
            let candidate = format!("{stem}{ext}");
            if known.contains(&candidate) {
                return Some(candidate);
            }
        }
    }

    for idx in ["index.ts", "index.tsx", "index.js", "index.jsx"] {
        let candidate = format!("{normalized}/{idx}");
        if known.contains(&candidate) {
            return Some(candidate);
        }
    }

    None
}

fn resolve_python_import(file: &ScannedFile, spec: &str, known: &HashSet<String>) -> Option<String> {
    let leading_dots = spec.chars().take_while(|&c| c == '.').count();
    let rest = &spec[leading_dots..];
    let module_path = rest.replace('.', "/");

    if leading_dots > 0 {
        let mut dir_parts: Vec<&str> = if file.directory.is_empty() {
            Vec::new()
        } else {
            file.directory.split('/').collect()
        };
        // One dot = current directory; each additional dot ascends one level
        for _ in 1..leading_dots {
            dir_parts.pop();
        }
        let prefix = dir_parts.join("/");
        let base = if prefix.is_empty() {
            module_path
        } else if module_path.is_empty() {
            prefix
        } else {
            format!("{prefix}/{module_path}")
        };
        let file_cand = format!("{base}.py");
        if known.contains(&file_cand) {
            return Some(file_cand);
        }
        let init_cand = format!("{base}/__init__.py");
        if known.contains(&init_cand) {
            return Some(init_cand);
        }
    } else if !module_path.is_empty() {
        let suffix = format!("{module_path}.py");
        if known.contains(&suffix) {
            return Some(suffix);
        }
        let ends_with = format!("/{suffix}");
        return known.iter().find(|p| p.ends_with(&ends_with)).cloned();
    }

    None
}

fn resolve_rust_import(file: &ScannedFile, spec: &str, known: &HashSet<String>) -> Option<String> {
    if let Some(mod_name) = spec.strip_prefix("mod::") {
        let prefix = if file.directory.is_empty() {
            String::new()
        } else {
            format!("{}/", file.directory)
        };
        for cand in [
            format!("{prefix}{mod_name}.rs"),
            format!("{prefix}{mod_name}/mod.rs"),
        ] {
            if known.contains(&cand) {
                return Some(cand);
            }
        }
    }

    if let Some(crate_path) = spec.strip_prefix("crate::") {
        let first_seg = crate_path.split("::").next().unwrap_or("");
        if !first_seg.is_empty() {
            // Look for matching `<dir>/src/<first_seg>.rs` or `src/<first_seg>.rs`
            let pattern = format!("src/{first_seg}.rs");
            if known.contains(&pattern) {
                return Some(pattern);
            }
            let suffix = format!("/{pattern}");
            if let Some(found) = known.iter().find(|p| p.ends_with(&suffix)) {
                return Some(found.clone());
            }
        }
    }

    None
}

fn normalize_posix_path(path: &Path) -> String {
    let mut parts: Vec<String> = Vec::new();
    for comp in path.components() {
        match comp {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                parts.pop();
            }
            std::path::Component::Normal(s) => {
                parts.push(s.to_string_lossy().into_owned());
            }
            _ => {}
        }
    }
    parts.join("/")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, File};
    use std::io::Write;
    use tempfile::tempdir;

    fn write_file(root: &Path, rel: &str, content: &str) {
        let full = root.join(rel);
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let mut f = File::create(full).unwrap();
        f.write_all(content.as_bytes()).unwrap();
    }

    #[test]
    fn resolves_ts_python_and_rust_import_edges() {
        let dir = tempdir().unwrap();
        let root = dir.path();

        // TS chain
        write_file(
            root,
            "src/components/Button.tsx",
            "import { postOrder } from '../api/orders';\nexport function Button() { return postOrder(); }\n",
        );
        write_file(
            root,
            "src/api/orders.ts",
            "export function postOrder() { return fetch('/api/orders'); }\n",
        );

        // Python chain
        write_file(
            root,
            "backend/routes.py",
            "from .service import save_order\ndef handle(): return save_order()\n",
        );
        write_file(
            root,
            "backend/service.py",
            "def save_order(): pass\n",
        );

        // Rust chain
        write_file(
            root,
            "rust_svc/src/main.rs",
            "mod controller;\nfn main() {}\n",
        );
        write_file(
            root,
            "rust_svc/src/controller.rs",
            "pub fn create() {}\n",
        );

        let result = build_repository_graph(root, false).unwrap();
        assert_eq!(result.stats.total_nodes, 6);
        assert_eq!(result.stats.total_edges, 3);

        let has_edge = |src: &str, dst: &str| {
            result.edges.iter().any(|e| e.source == src && e.target == dst)
        };
        assert!(has_edge("src/components/Button.tsx", "src/api/orders.ts"));
        assert!(has_edge("backend/routes.py", "backend/service.py"));
        assert!(has_edge("rust_svc/src/main.rs", "rust_svc/src/controller.rs"));
    }
}
