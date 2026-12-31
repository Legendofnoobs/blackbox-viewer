use std::cell::RefCell;
use std::collections::HashSet;
use std::fs;
use std::path::Path;

use bb_protocol::{Language, SymbolInfo, SymbolKind};
use thiserror::Error;
use tree_sitter::{Node, Parser};

thread_local! {
    static TLS_PARSER: RefCell<Parser> = RefCell::new(Parser::new());
}

pub const MAX_PARSE_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Debug, Error)]
pub enum ParseError {
    #[error("Failed to read file {0}: {1}")]
    Io(String, String),
    #[error("Failed to set Tree-sitter language: {0}")]
    Language(String),
    #[error("Tree-sitter failed to parse {0}")]
    ParseFailed(String),
}

/// Extracted raw import specifier with source line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawImport {
    pub specifier: String,
    pub line: u32,
    pub is_type_only: bool,
}

/// Structural AST summary for a single source file.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ParsedFile {
    pub symbols: Vec<SymbolInfo>,
    pub imports: Vec<RawImport>,
}

/// Parse a source file from disk if its language has a Tree-sitter adapter (or HTML script tags).
pub fn parse_file(path: &Path, language: Language) -> Result<ParsedFile, ParseError> {
    let is_prisma = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("prisma"));
    if !supports_language(language) && language != Language::Html && !is_prisma {
        return Ok(ParsedFile::default());
    }
    if let Ok(meta) = fs::metadata(path) {
        if meta.len() > MAX_PARSE_BYTES {
            return Ok(ParsedFile::default());
        }
    }
    let source = fs::read_to_string(path)
        .map_err(|e| ParseError::Io(path.display().to_string(), e.to_string()))?;
    parse_source(&source, language, &path.display().to_string())
}

/// Returns true if AST/structural parsing is enabled for the given language.
pub fn supports_language(language: Language) -> bool {
    matches!(
        language,
        Language::TypeScript
            | Language::Tsx
            | Language::JavaScript
            | Language::Jsx
            | Language::Python
            | Language::Rust
            | Language::Go
            | Language::Java
            | Language::CSharp
            | Language::Sql
    )
}

/// Parse an in-memory source string using the appropriate Tree-sitter grammar or structural extractor.
pub fn parse_source(source: &str, language: Language, label: &str) -> Result<ParsedFile, ParseError> {
    let source = source.strip_prefix('\u{FEFF}').unwrap_or(source);
    if language == Language::Html {
        return Ok(extract_html_scripts(source));
    }
    if language == Language::Go {
        return Ok(extract_go_basic(source));
    }
    if language == Language::Java {
        return Ok(extract_java_basic(source));
    }
    if language == Language::CSharp {
        return Ok(extract_csharp_basic(source));
    }
    if language == Language::Sql {
        return Ok(extract_sql_basic(source));
    }
    if label
        .rsplit('.')
        .next()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("prisma"))
    {
        return Ok(extract_prisma_basic(source));
    }

    let ts_lang = match language {
        Language::TypeScript => tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
        Language::Tsx => tree_sitter_typescript::LANGUAGE_TSX.into(),
        Language::JavaScript | Language::Jsx => tree_sitter_javascript::LANGUAGE.into(),
        Language::Python => tree_sitter_python::LANGUAGE.into(),
        Language::Rust => tree_sitter_rust::LANGUAGE.into(),
        _ => return Ok(ParsedFile::default()),
    };

    let tree = TLS_PARSER.with(|cell| {
        let mut parser = cell.borrow_mut();
        parser
            .set_language(&ts_lang)
            .map_err(|e| ParseError::Language(e.to_string()))?;
        parser
            .parse(source, None)
            .ok_or_else(|| ParseError::ParseFailed(label.to_string()))
    })?;

    let bytes = source.as_bytes();
    let root = tree.root_node();
    let mut parsed = ParsedFile::default();

    match language {
        Language::TypeScript | Language::Tsx | Language::JavaScript | Language::Jsx => {
            let mut exported_names = HashSet::new();
            extract_js_ts(root, bytes, &mut parsed, false, &mut exported_names);
            extract_js_ts_dynamic_imports(root, bytes, &mut parsed);
            for sym in &mut parsed.symbols {
                if exported_names.contains(&sym.name) {
                    sym.exported = true;
                }
            }
        }
        Language::Python => {
            extract_python(root, bytes, &mut parsed);
        }
        Language::Rust => {
            extract_rust(root, bytes, &mut parsed);
        }
        _ => {}
    }

    Ok(parsed)
}

/// Parses a file once and extracts both AST symbols/imports and intra-file call sites.
pub fn parse_source_with_call_sites(
    source: &str,
    language: Language,
    label: &str,
) -> Result<(ParsedFile, Vec<(String, u32)>), ParseError> {
    let source = source.strip_prefix('\u{FEFF}').unwrap_or(source);
    let ts_lang = match language {
        Language::TypeScript => tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
        Language::Tsx => tree_sitter_typescript::LANGUAGE_TSX.into(),
        Language::JavaScript | Language::Jsx => tree_sitter_javascript::LANGUAGE.into(),
        Language::Python => tree_sitter_python::LANGUAGE.into(),
        Language::Rust => tree_sitter_rust::LANGUAGE.into(),
        _ => return Ok((parse_source(source, language, label)?, Vec::new())),
    };

    let tree = TLS_PARSER.with(|cell| {
        let mut parser = cell.borrow_mut();
        parser
            .set_language(&ts_lang)
            .map_err(|e| ParseError::Language(e.to_string()))?;
        parser
            .parse(source, None)
            .ok_or_else(|| ParseError::ParseFailed(label.to_string()))
    })?;

    let bytes = source.as_bytes();
    let root = tree.root_node();
    let mut parsed = ParsedFile::default();
    match language {
        Language::TypeScript | Language::Tsx | Language::JavaScript | Language::Jsx => {
            let mut exported_names = HashSet::new();
            extract_js_ts(root, bytes, &mut parsed, false, &mut exported_names);
            extract_js_ts_dynamic_imports(root, bytes, &mut parsed);
            for sym in &mut parsed.symbols {
                if exported_names.contains(&sym.name) {
                    sym.exported = true;
                }
            }
        }
        Language::Python => extract_python(root, bytes, &mut parsed),
        Language::Rust => extract_rust(root, bytes, &mut parsed),
        _ => {}
    }

    let mut sites = Vec::new();
    collect_call_sites(root, bytes, language, &mut sites);
    Ok((parsed, sites))
}

/// Extracts intra-file call targets (identifier, member, or JSX tag) using Tree-sitter AST nodes
/// so comments and string literals never produce false edges.
pub fn extract_call_sites(source: &str, language: Language) -> Vec<(String, u32)> {
    let source = source.strip_prefix('\u{FEFF}').unwrap_or(source);
    let ts_lang = match language {
        Language::TypeScript => tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
        Language::Tsx => tree_sitter_typescript::LANGUAGE_TSX.into(),
        Language::JavaScript | Language::Jsx => tree_sitter_javascript::LANGUAGE.into(),
        Language::Python => tree_sitter_python::LANGUAGE.into(),
        Language::Rust => tree_sitter_rust::LANGUAGE.into(),
        _ => return Vec::new(),
    };

    let Some(tree) = TLS_PARSER.with(|cell| {
        let mut parser = cell.borrow_mut();
        if parser.set_language(&ts_lang).is_err() {
            return None;
        }
        parser.parse(source, None)
    }) else {
        return Vec::new();
    };
    let mut sites = Vec::new();
    collect_call_sites(tree.root_node(), source.as_bytes(), language, &mut sites);
    sites
}

fn collect_call_sites(node: Node, source: &[u8], language: Language, out: &mut Vec<(String, u32)>) {
    let kind = node.kind();
    match language {
        Language::TypeScript | Language::Tsx | Language::JavaScript | Language::Jsx => {
            if kind == "call_expression" {
                if let Some(func) = node.child_by_field_name("function") {
                    let name = match func.kind() {
                        "identifier" => Some(node_text(func, source)),
                        "member_expression" => func
                            .child_by_field_name("property")
                            .map(|p| node_text(p, source)),
                        _ => None,
                    };
                    if let Some(n) = name.filter(|s| s.len() >= 2) {
                        out.push((n.to_string(), func.start_position().row as u32 + 1));
                    }
                }
            } else if matches!(kind, "jsx_opening_element" | "jsx_self_closing_element") {
                if let Some(name_node) = node.child_by_field_name("name") {
                    let name = node_text(name_node, source);
                    let root = name.split('.').next().unwrap_or(name);
                    if root.len() >= 2 && is_pascal_case(root) {
                        out.push((root.to_string(), name_node.start_position().row as u32 + 1));
                    }
                }
            }
        }
        Language::Python => {
            if kind == "call" {
                if let Some(func) = node.child_by_field_name("function") {
                    let name = match func.kind() {
                        "identifier" => Some(node_text(func, source)),
                        "attribute" => func
                            .child_by_field_name("attribute")
                            .map(|p| node_text(p, source)),
                        _ => None,
                    };
                    if let Some(n) = name.filter(|s| s.len() >= 2) {
                        out.push((n.to_string(), func.start_position().row as u32 + 1));
                    }
                }
            }
        }
        Language::Rust => {
            if kind == "call_expression" {
                if let Some(func) = node.child_by_field_name("function") {
                    let name = match func.kind() {
                        "identifier" => Some(node_text(func, source)),
                        "field_expression" => func
                            .child_by_field_name("field")
                            .map(|p| node_text(p, source)),
                        "scoped_identifier" => func
                            .child_by_field_name("name")
                            .map(|p| node_text(p, source)),
                        "generic_function" => func
                            .child_by_field_name("function")
                            .and_then(|f| match f.kind() {
                                "identifier" => Some(node_text(f, source)),
                                "field_expression" => f
                                    .child_by_field_name("field")
                                    .map(|p| node_text(p, source)),
                                "scoped_identifier" => f
                                    .child_by_field_name("name")
                                    .map(|p| node_text(p, source)),
                                _ => None,
                            }),
                        _ => None,
                    };
                    if let Some(n) = name.filter(|s| s.len() >= 2) {
                        out.push((n.to_string(), func.start_position().row as u32 + 1));
                    }
                }
            }
        }
        _ => {}
    }

    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        collect_call_sites(child, source, language, out);
    }
}

fn extract_html_scripts(source: &str) -> ParsedFile {
    let mut parsed = ParsedFile::default();
    let lower = source.to_ascii_lowercase();
    let mut search_from = 0;
    while let Some(pos) = lower[search_from..].find("<script") {
        let start = search_from + pos;
        // Skip HTML comments containing "<script"
        if let Some(comment_start) = lower[..start].rfind("<!--") {
            let comment_end = lower[comment_start + 4..start].find("-->");
            if comment_end.is_none() {
                if let Some(end_rel) = lower[start..].find("-->") {
                    search_from = start + end_rel + 3;
                    continue;
                }
                break;
            }
        }
        let rest_lower = &lower[start..];
        let Some(gt_rel) = rest_lower.find('>') else {
            break;
        };
        let tag_lower = &rest_lower[..gt_rel];
        let tag_orig = &source[start..start + gt_rel];
        let line_no = source[..start].bytes().filter(|&b| b == b'\n').count() as u32 + 1;

        // Find whitespace-delimited `src` attribute
        let mut attr_from = 0;
        while let Some(rel_pos) = tag_lower[attr_from..].find("src") {
            let src_pos = attr_from + rel_pos;
            let before_ok = src_pos > 0
                && tag_lower.as_bytes()[src_pos - 1].is_ascii_whitespace();
            if before_ok {
                let after_src = tag_orig[src_pos + 3..].trim_start();
                if let Some(after_eq) = after_src.strip_prefix('=') {
                    let after_eq = after_eq.trim_start();
                    if let Some(q) = after_eq.chars().next().filter(|&c| c == '"' || c == '\'') {
                        let inner = &after_eq[1..];
                        if let Some(end_q) = inner.find(q) {
                            let src = inner[..end_q].trim();
                            if src.starts_with("./") || src.starts_with("../") {
                                parsed.imports.push(RawImport {
                                    specifier: src.to_string(),
                                    line: line_no,
                                    is_type_only: false,
                                });
                            }
                            break;
                        }
                    }
                }
            }
            attr_from = src_pos + 3;
        }
        search_from = start + gt_rel + 1;
    }
    parsed
}

fn node_text<'a>(node: Node, source: &'a [u8]) -> &'a str {
    node.utf8_text(source).unwrap_or("")
}

fn unquote(s: &str) -> String {
    s.trim()
        .trim_matches(|c| c == '"' || c == '\'' || c == '`')
        .to_string()
}

fn is_pascal_case(name: &str) -> bool {
    name.chars().next().is_some_and(|c| c.is_ascii_uppercase())
}

fn is_js_type_only_stmt(node: Node, source: &[u8]) -> bool {
    let text = node_text(node, source).trim_start();
    text.starts_with("import type ")
        || text.starts_with("import type{")
        || text.starts_with("export type ")
        || text.starts_with("export type{")
}

fn collect_js_binding_names(node: Node, source: &[u8], out: &mut Vec<String>) {
    match node.kind() {
        "identifier" => {
            let name = node_text(node, source).to_string();
            if !name.is_empty() {
                out.push(name);
            }
        }
        "object_pattern" | "array_pattern" => {
            let mut c = node.walk();
            for child in node.children(&mut c) {
                match child.kind() {
                    "pair_pattern" => {
                        if let Some(val) = child.child_by_field_name("value") {
                            collect_js_binding_names(val, source, out);
                        }
                    }
                    "assignment_pattern" => {
                        if let Some(left) = child.child_by_field_name("left") {
                            collect_js_binding_names(left, source, out);
                        }
                    }
                    "rest_pattern" | "shorthand_property_identifier_pattern" | "identifier" => {
                        if child.kind() == "rest_pattern" {
                            collect_js_binding_names(child, source, out);
                        } else {
                            let name = node_text(child, source).to_string();
                            if !name.is_empty() {
                                out.push(name);
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
        "rest_pattern" => {
            let mut c = node.walk();
            for child in node.children(&mut c) {
                if child.kind() == "identifier" {
                    out.push(node_text(child, source).to_string());
                }
            }
        }
        _ => {}
    }
}

fn is_react_hoc_call(node: Node, source: &[u8]) -> bool {
    if node.kind() != "call_expression" {
        return false;
    }
    let Some(func) = node.child_by_field_name("function") else {
        return false;
    };
    let text = node_text(func, source);
    matches!(
        text,
        "memo" | "React.memo" | "forwardRef" | "React.forwardRef" | "observer"
    )
}

fn extract_js_ts(
    node: Node,
    source: &[u8],
    out: &mut ParsedFile,
    exported: bool,
    exported_names: &mut HashSet<String>,
) {
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        match child.kind() {
            "export_statement" => {
                let is_type = is_js_type_only_stmt(child, source);
                if let Some(src_node) = child.child_by_field_name("source") {
                    let spec = unquote(node_text(src_node, source));
                    if !spec.is_empty() {
                        out.imports.push(RawImport {
                            specifier: spec,
                            line: child.start_position().row as u32 + 1,
                            is_type_only: is_type,
                        });
                    }
                } else {
                    // Track post-declaration exports: `export default Foo;` or `export { a, b };`
                    let mut ec = child.walk();
                    for ec_child in child.children(&mut ec) {
                        if ec_child.kind() == "identifier" {
                            exported_names.insert(node_text(ec_child, source).to_string());
                        } else if ec_child.kind() == "export_clause" {
                            let mut cc = ec_child.walk();
                            for spec in ec_child.children(&mut cc) {
                                if spec.kind() == "export_specifier" {
                                    if let Some(name_node) = spec.child_by_field_name("name") {
                                        exported_names.insert(node_text(name_node, source).to_string());
                                    }
                                }
                            }
                        }
                    }
                }
                extract_js_ts(child, source, out, true, exported_names);
            }
            "import_statement" => {
                if let Some(src_node) = child.child_by_field_name("source") {
                    let spec = unquote(node_text(src_node, source));
                    if !spec.is_empty() {
                        out.imports.push(RawImport {
                            specifier: spec,
                            line: child.start_position().row as u32 + 1,
                            is_type_only: is_js_type_only_stmt(child, source),
                        });
                    }
                }
            }
            "function_declaration" | "generator_function_declaration" => {
                if let Some(name_node) = child.child_by_field_name("name") {
                    let name = node_text(name_node, source).to_string();
                    let kind = if is_pascal_case(&name) {
                        SymbolKind::Component
                    } else {
                        SymbolKind::Function
                    };
                    out.symbols.push(SymbolInfo {
                        name,
                        kind,
                        start_line: child.start_position().row as u32 + 1,
                        end_line: child.end_position().row as u32 + 1,
                        exported,
                    });
                }
            }
            "class_declaration" | "abstract_class_declaration" => {
                if let Some(name_node) = child.child_by_field_name("name") {
                    out.symbols.push(SymbolInfo {
                        name: node_text(name_node, source).to_string(),
                        kind: SymbolKind::Class,
                        start_line: child.start_position().row as u32 + 1,
                        end_line: child.end_position().row as u32 + 1,
                        exported,
                    });
                }
                // Extract class methods
                if let Some(body) = child.child_by_field_name("body") {
                    let mut bc = body.walk();
                    for member in body.children(&mut bc) {
                        if matches!(member.kind(), "method_definition" | "public_field_definition") {
                            let is_method = member.kind() == "method_definition"
                                || member
                                    .child_by_field_name("value")
                                    .is_some_and(|v| matches!(v.kind(), "arrow_function" | "function_expression"));
                            if !is_method {
                                continue;
                            }
                            if let Some(mname) = member.child_by_field_name("name") {
                                let name = node_text(mname, source).to_string();
                                if name == "constructor" {
                                    continue;
                                }
                                out.symbols.push(SymbolInfo {
                                    name,
                                    kind: SymbolKind::Method,
                                    start_line: member.start_position().row as u32 + 1,
                                    end_line: member.end_position().row as u32 + 1,
                                    exported: exported && !node_text(member, source).trim_start().starts_with("private "),
                                });
                            }
                        }
                    }
                }
            }
            "interface_declaration" | "type_alias_declaration" => {
                if let Some(name_node) = child.child_by_field_name("name") {
                    out.symbols.push(SymbolInfo {
                        name: node_text(name_node, source).to_string(),
                        kind: SymbolKind::Interface,
                        start_line: child.start_position().row as u32 + 1,
                        end_line: child.end_position().row as u32 + 1,
                        exported,
                    });
                }
            }
            "enum_declaration" => {
                if let Some(name_node) = child.child_by_field_name("name") {
                    out.symbols.push(SymbolInfo {
                        name: node_text(name_node, source).to_string(),
                        kind: SymbolKind::Enum,
                        start_line: child.start_position().row as u32 + 1,
                        end_line: child.end_position().row as u32 + 1,
                        exported,
                    });
                }
            }
            "lexical_declaration" | "variable_declaration" => {
                let mut decl_cursor = child.walk();
                for decl in child.children(&mut decl_cursor) {
                    if decl.kind() == "variable_declarator" {
                        let Some(name_node) = decl.child_by_field_name("name") else {
                            continue;
                        };
                        let value_node = decl.child_by_field_name("value");
                        let value_kind = value_node.map(|v| v.kind()).unwrap_or("");
                        let is_hoc = value_node.is_some_and(|v| is_react_hoc_call(v, source));
                        let mut names = Vec::new();
                        collect_js_binding_names(name_node, source, &mut names);
                        for name in names {
                            let kind = if value_kind == "arrow_function"
                                || value_kind == "function_expression"
                            {
                                if is_pascal_case(&name) {
                                    SymbolKind::Component
                                } else {
                                    SymbolKind::Function
                                }
                            } else if is_hoc && is_pascal_case(&name) {
                                SymbolKind::Component
                            } else if exported {
                                SymbolKind::Const
                            } else {
                                continue;
                            };
                            out.symbols.push(SymbolInfo {
                                name,
                                kind,
                                start_line: decl.start_position().row as u32 + 1,
                                end_line: decl.end_position().row as u32 + 1,
                                exported,
                            });
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

fn extract_js_ts_dynamic_imports(node: Node, source: &[u8], out: &mut ParsedFile) {
    if node.kind() == "call_expression" {
        if let Some(func) = node.child_by_field_name("function") {
            let fkind = func.kind();
            let ftext = node_text(func, source);
            if fkind == "import" || (fkind == "identifier" && ftext == "require") {
                if let Some(args) = node.child_by_field_name("arguments") {
                    let mut ac = args.walk();
                    let first_opt = args.named_children(&mut ac).next();
                    if let Some(first_arg) = first_opt {
                        if matches!(first_arg.kind(), "string" | "template_string") {
                            let spec = unquote(node_text(first_arg, source));
                            if !spec.is_empty() && !spec.contains("${") {
                                out.imports.push(RawImport {
                                    specifier: spec,
                                    line: node.start_position().row as u32 + 1,
                                    is_type_only: false,
                                });
                            }
                        }
                    };
                }
            }
        }
    }
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        extract_js_ts_dynamic_imports(child, source, out);
    }
}

fn extract_python(node: Node, source: &[u8], out: &mut ParsedFile) {
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        match child.kind() {
            "import_statement" => {
                let mut c = child.walk();
                for item in child.children(&mut c) {
                    if item.kind() == "dotted_name" {
                        out.imports.push(RawImport {
                            specifier: node_text(item, source).to_string(),
                            line: child.start_position().row as u32 + 1,
                            is_type_only: false,
                        });
                    } else if item.kind() == "aliased_import" {
                        if let Some(name) = item.child_by_field_name("name") {
                            out.imports.push(RawImport {
                                specifier: node_text(name, source).to_string(),
                                line: child.start_position().row as u32 + 1,
                                is_type_only: false,
                            });
                        }
                    }
                }
            }
            "import_from_statement" => {
                let mod_text = child
                    .child_by_field_name("module_name")
                    .map(|m| node_text(m, source).to_string())
                    .unwrap_or_default();
                let line = child.start_position().row as u32 + 1;
                if !mod_text.is_empty() {
                    // Handle `from . import service` where module_name is just "."
                    let trimmed_dots = mod_text.trim_start_matches('.');
                    if trimmed_dots.is_empty() {
                        let mut nc = child.walk();
                        let mut added = false;
                        for item in child.children_by_field_name("name", &mut nc) {
                            let target = match item.kind() {
                                "aliased_import" => item
                                    .child_by_field_name("name")
                                    .map(|n| node_text(n, source))
                                    .unwrap_or(""),
                                _ => node_text(item, source),
                            };
                            if !target.is_empty() && target != "*" {
                                out.imports.push(RawImport {
                                    specifier: format!("{mod_text}{target}"),
                                    line,
                                    is_type_only: false,
                                });
                                added = true;
                            }
                        }
                        if !added {
                            out.imports.push(RawImport {
                                specifier: mod_text,
                                line,
                                is_type_only: false,
                            });
                        }
                    } else {
                        out.imports.push(RawImport {
                            specifier: mod_text,
                            line,
                            is_type_only: false,
                        });
                    }
                }
            }
            "function_definition" | "decorated_definition" => {
                let target = if child.kind() == "decorated_definition" {
                    child.child_by_field_name("definition")
                } else {
                    Some(child)
                };
                if let Some(def) = target {
                    if let Some(name_node) = def.child_by_field_name("name") {
                        let name = node_text(name_node, source).to_string();
                        let kind = match def.kind() {
                            "class_definition" => SymbolKind::Class,
                            _ => SymbolKind::Function,
                        };
                        out.symbols.push(SymbolInfo {
                            name: name.clone(),
                            kind,
                            start_line: def.start_position().row as u32 + 1,
                            end_line: def.end_position().row as u32 + 1,
                            exported: !name.starts_with('_'),
                        });
                        if def.kind() == "class_definition" {
                            extract_python_class_methods(def, source, out);
                        }
                    }
                }
            }
            "class_definition" => {
                if let Some(name_node) = child.child_by_field_name("name") {
                    let name = node_text(name_node, source).to_string();
                    out.symbols.push(SymbolInfo {
                        name: name.clone(),
                        kind: SymbolKind::Class,
                        start_line: child.start_position().row as u32 + 1,
                        end_line: child.end_position().row as u32 + 1,
                        exported: !name.starts_with('_'),
                    });
                }
                extract_python_class_methods(child, source, out);
            }
            "if_statement" | "try_statement" => {
                let is_type_checking = child.kind() == "if_statement"
                    && child
                        .child_by_field_name("condition")
                        .is_some_and(|c| node_text(c, source).contains("TYPE_CHECKING"));
                if let Some(body) = child.child_by_field_name("body") {
                    let before_len = out.imports.len();
                    extract_python_imports_only(body, source, out, is_type_checking);
                    if child.kind() == "try_statement" {
                        let mut ec = child.walk();
                        for sub in child.children(&mut ec) {
                            if matches!(sub.kind(), "except_clause" | "else_clause" | "finally_clause") {
                                if let Some(sb) = sub.child_by_field_name("body") {
                                    extract_python_imports_only(sb, source, out, false);
                                }
                            }
                        }
                    }
                    let _ = before_len;
                }
            }
            _ => {}
        }
    }
}

fn extract_python_imports_only(node: Node, source: &[u8], out: &mut ParsedFile, is_type_only: bool) {
    let before = out.imports.len();
    let mut temp = ParsedFile::default();
    extract_python(node, source, &mut temp);
    for mut imp in temp.imports {
        if is_type_only {
            imp.is_type_only = true;
        }
        out.imports.push(imp);
    }
    let _ = before;
}

fn extract_python_class_methods(class_node: Node, source: &[u8], out: &mut ParsedFile) {
    let Some(body) = class_node.child_by_field_name("body") else {
        return;
    };
    let mut bc = body.walk();
    for member in body.children(&mut bc) {
        let target = if member.kind() == "decorated_definition" {
            member.child_by_field_name("definition")
        } else if member.kind() == "function_definition" {
            Some(member)
        } else {
            None
        };
        if let Some(def) = target {
            if def.kind() == "function_definition" {
                if let Some(name_node) = def.child_by_field_name("name") {
                    let name = node_text(name_node, source).to_string();
                    out.symbols.push(SymbolInfo {
                        name: name.clone(),
                        kind: SymbolKind::Method,
                        start_line: def.start_position().row as u32 + 1,
                        end_line: def.end_position().row as u32 + 1,
                        exported: !name.starts_with('_'),
                    });
                }
            }
        }
    }
}

fn is_rust_pub(node: Node, source: &[u8]) -> bool {
    let mut cursor = node.walk();
    let found = node
        .children(&mut cursor)
        .any(|c| c.kind() == "visibility_modifier" && node_text(c, source).starts_with("pub"));
    found
}

fn has_cfg_test_attr(node: Node, source: &[u8]) -> bool {
    let mut prev = node.prev_sibling();
    while let Some(sib) = prev {
        if sib.kind() == "attribute_item" {
            let text = node_text(sib, source);
            if text.contains("cfg(test)") {
                return true;
            }
            prev = sib.prev_sibling();
        } else {
            break;
        }
    }
    false
}

fn flatten_rust_use_arg(node: Node, source: &[u8], prefix: &str, out: &mut Vec<String>) {
    match node.kind() {
        "scoped_identifier" | "identifier" | "crate" | "super" | "self" => {
            let seg = node_text(node, source).trim();
            if !seg.is_empty() {
                if prefix.is_empty() {
                    out.push(seg.to_string());
                } else {
                    out.push(format!("{prefix}::{seg}"));
                }
            }
        }
        "use_as_clause" => {
            if let Some(p) = node.child_by_field_name("path") {
                flatten_rust_use_arg(p, source, prefix, out);
            }
        }
        "use_wildcard" => {
            if let Some(p) = node.named_child(0) {
                flatten_rust_use_arg(p, source, prefix, out);
            } else if !prefix.is_empty() {
                out.push(prefix.to_string());
            }
        }
        "scoped_use_list" => {
            let sub_prefix = node
                .child_by_field_name("path")
                .map(|p| node_text(p, source).trim())
                .unwrap_or("");
            let combined = match (prefix.is_empty(), sub_prefix.is_empty()) {
                (true, true) => String::new(),
                (true, false) => sub_prefix.to_string(),
                (false, true) => prefix.to_string(),
                (false, false) => format!("{prefix}::{sub_prefix}"),
            };
            if let Some(list) = node.child_by_field_name("list") {
                let mut lc = list.walk();
                for item in list.named_children(&mut lc) {
                    flatten_rust_use_arg(item, source, &combined, out);
                }
            }
        }
        "use_list" => {
            let mut lc = node.walk();
            for item in node.named_children(&mut lc) {
                flatten_rust_use_arg(item, source, prefix, out);
            }
        }
        _ => {}
    }
}

fn extract_rust(node: Node, source: &[u8], out: &mut ParsedFile) {
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        if has_cfg_test_attr(child, source) {
            continue;
        }
        match child.kind() {
            "use_declaration" => {
                let line = child.start_position().row as u32 + 1;
                if let Some(arg) = child.child_by_field_name("argument") {
                    let mut paths = Vec::new();
                    flatten_rust_use_arg(arg, source, "", &mut paths);
                    for p in paths {
                        out.imports.push(RawImport {
                            specifier: p,
                            line,
                            is_type_only: false,
                        });
                    }
                }
            }
            "mod_item" => {
                if let Some(body) = child.child_by_field_name("body") {
                    extract_rust(body, source, out);
                } else if let Some(name_node) = child.child_by_field_name("name") {
                    out.imports.push(RawImport {
                        specifier: format!("mod::{}", node_text(name_node, source)),
                        line: child.start_position().row as u32 + 1,
                        is_type_only: false,
                    });
                }
            }
            "function_item" => {
                if let Some(name_node) = child.child_by_field_name("name") {
                    out.symbols.push(SymbolInfo {
                        name: node_text(name_node, source).to_string(),
                        kind: SymbolKind::Function,
                        start_line: child.start_position().row as u32 + 1,
                        end_line: child.end_position().row as u32 + 1,
                        exported: is_rust_pub(child, source),
                    });
                }
            }
            "struct_item" => {
                if let Some(name_node) = child.child_by_field_name("name") {
                    out.symbols.push(SymbolInfo {
                        name: node_text(name_node, source).to_string(),
                        kind: SymbolKind::Struct,
                        start_line: child.start_position().row as u32 + 1,
                        end_line: child.end_position().row as u32 + 1,
                        exported: is_rust_pub(child, source),
                    });
                }
            }
            "enum_item" => {
                if let Some(name_node) = child.child_by_field_name("name") {
                    out.symbols.push(SymbolInfo {
                        name: node_text(name_node, source).to_string(),
                        kind: SymbolKind::Enum,
                        start_line: child.start_position().row as u32 + 1,
                        end_line: child.end_position().row as u32 + 1,
                        exported: is_rust_pub(child, source),
                    });
                }
            }
            "trait_item" | "type_item" => {
                if let Some(name_node) = child.child_by_field_name("name") {
                    out.symbols.push(SymbolInfo {
                        name: node_text(name_node, source).to_string(),
                        kind: SymbolKind::Interface,
                        start_line: child.start_position().row as u32 + 1,
                        end_line: child.end_position().row as u32 + 1,
                        exported: is_rust_pub(child, source),
                    });
                }
            }
            "impl_item" => {
                if let Some(body) = child.child_by_field_name("body") {
                    let mut bc = body.walk();
                    for item in body.children(&mut bc) {
                        if item.kind() == "function_item" {
                            if let Some(name_node) = item.child_by_field_name("name") {
                                out.symbols.push(SymbolInfo {
                                    name: node_text(name_node, source).to_string(),
                                    kind: SymbolKind::Method,
                                    start_line: item.start_position().row as u32 + 1,
                                    end_line: item.end_position().row as u32 + 1,
                                    exported: is_rust_pub(item, source),
                                });
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

/// Strip `/* ... */` block comments across lines, returning the code portions on the line.
fn strip_block_comments_line<'a>(line: &'a str, in_block: &mut bool) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    loop {
        if *in_block {
            if let Some(end) = rest.find("*/") {
                *in_block = false;
                rest = &rest[end + 2..];
            } else {
                break;
            }
        } else if let Some(start) = rest.find("/*") {
            // Do not treat `/*` after `//` as a block comment start
            if let Some(sl) = rest[..start].find("//") {
                out.push_str(&rest[..sl]);
                break;
            }
            out.push_str(&rest[..start]);
            *in_block = true;
            rest = &rest[start + 2..];
        } else if let Some(sl) = rest.find("//") {
            out.push_str(&rest[..sl]);
            break;
        } else {
            out.push_str(rest);
            break;
        }
    }
    out
}

fn parse_decl_ident<'a>(line: &'a str, kw: &str) -> Option<&'a str> {
    let idx = line.find(kw)?;
    // Require `kw` to appear at start of line or after whitespace (declaration prefix only)
    let prefix = &line[..idx];
    if !prefix.is_empty() && !prefix.ends_with(' ') && !prefix.ends_with('\t') {
        return None;
    }
    // Reject keywords that appear inside quotes
    if prefix.contains('"') || prefix.contains('\'') || prefix.contains('`') {
        return None;
    }
    let rest = line[idx + kw.len()..].trim_start();
    let end = rest
        .find(|c: char| !c.is_alphanumeric() && c != '_')
        .unwrap_or(rest.len());
    if end > 0 {
        Some(&rest[..end])
    } else {
        None
    }
}

fn extract_go_basic(source: &str) -> ParsedFile {
    let mut parsed = ParsedFile::default();
    let mut in_import_block = false;
    let mut in_block_comment = false;
    for (idx, raw) in source.lines().enumerate() {
        let line_no = (idx + 1) as u32;
        let cleaned = strip_block_comments_line(raw, &mut in_block_comment);
        let line = cleaned.trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with("import (") {
            if let Some(close_idx) = line.find(')') {
                let inner = &line["import (".len()..close_idx];
                if let Some(spec) = inner.split('"').nth(1) {
                    parsed.imports.push(RawImport {
                        specifier: spec.to_string(),
                        line: line_no,
                        is_type_only: false,
                    });
                }
            } else {
                in_import_block = true;
            }
            continue;
        }
        if in_import_block {
            if line.starts_with(')') || line.ends_with(')') {
                if let Some(before) = line.split(')').next() {
                    if let Some(spec) = before.split('"').nth(1) {
                        parsed.imports.push(RawImport {
                            specifier: spec.to_string(),
                            line: line_no,
                            is_type_only: false,
                        });
                    }
                }
                in_import_block = false;
                continue;
            }
            if let Some(spec) = line.split('"').nth(1) {
                parsed.imports.push(RawImport {
                    specifier: spec.to_string(),
                    line: line_no,
                    is_type_only: false,
                });
            }
            continue;
        }
        if line.starts_with("import ") {
            if let Some(spec) = line.split('"').nth(1) {
                parsed.imports.push(RawImport {
                    specifier: spec.to_string(),
                    line: line_no,
                    is_type_only: false,
                });
            }
        }
        if let Some(name) = line.strip_prefix("func ").and_then(|rest| {
            let after_recv = if rest.starts_with('(') {
                rest.find(')').map(|i| rest[i + 1..].trim_start()).unwrap_or(rest)
            } else {
                rest
            };
            let end = after_recv
                .find(|c: char| !c.is_alphanumeric() && c != '_')
                .unwrap_or(after_recv.len());
            if end > 0 { Some(&after_recv[..end]) } else { None }
        }) {
            let exported = name.chars().next().is_some_and(|c| c.is_uppercase());
            parsed.symbols.push(SymbolInfo {
                name: name.to_string(),
                kind: SymbolKind::Function,
                start_line: line_no,
                end_line: line_no,
                exported,
            });
        } else if line.starts_with("type ") {
            if let Some(name) = parse_decl_ident(line, "type ") {
                let kind = if line.contains("interface") {
                    SymbolKind::Interface
                } else {
                    SymbolKind::Struct
                };
                let exported = name.chars().next().is_some_and(|c| c.is_uppercase());
                parsed.symbols.push(SymbolInfo {
                    name: name.to_string(),
                    kind,
                    start_line: line_no,
                    end_line: line_no,
                    exported,
                });
            }
        }
    }
    parsed
}

fn extract_java_basic(source: &str) -> ParsedFile {
    let mut parsed = ParsedFile::default();
    let mut in_block_comment = false;
    for (idx, raw) in source.lines().enumerate() {
        let line_no = (idx + 1) as u32;
        let cleaned = strip_block_comments_line(raw, &mut in_block_comment);
        let line = cleaned.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix("import ") {
            let rest = rest.trim().strip_prefix("static ").unwrap_or(rest.trim());
            let spec = rest.trim_end_matches(';').trim().to_string();
            if !spec.is_empty() {
                parsed.imports.push(RawImport {
                    specifier: spec,
                    line: line_no,
                    is_type_only: false,
                });
            }
            continue;
        }
        let exported = line.starts_with("public ");
        if let Some(name) = parse_decl_ident(line, "class ") {
            parsed.symbols.push(SymbolInfo {
                name: name.to_string(),
                kind: SymbolKind::Class,
                start_line: line_no,
                end_line: line_no,
                exported,
            });
        } else if let Some(name) = parse_decl_ident(line, "interface ") {
            parsed.symbols.push(SymbolInfo {
                name: name.to_string(),
                kind: SymbolKind::Interface,
                start_line: line_no,
                end_line: line_no,
                exported,
            });
        } else if let Some(name) = parse_decl_ident(line, "enum ") {
            parsed.symbols.push(SymbolInfo {
                name: name.to_string(),
                kind: SymbolKind::Enum,
                start_line: line_no,
                end_line: line_no,
                exported,
            });
        } else if let Some(name) = parse_decl_ident(line, "record ") {
            parsed.symbols.push(SymbolInfo {
                name: name.to_string(),
                kind: SymbolKind::Struct,
                start_line: line_no,
                end_line: line_no,
                exported,
            });
        }
    }
    parsed
}

fn extract_csharp_basic(source: &str) -> ParsedFile {
    let mut parsed = ParsedFile::default();
    let mut in_block_comment = false;
    for (idx, raw) in source.lines().enumerate() {
        let line_no = (idx + 1) as u32;
        let cleaned = strip_block_comments_line(raw, &mut in_block_comment);
        let line = cleaned.trim();
        if line.is_empty() {
            continue;
        }
        let using_rest = line
            .strip_prefix("global using ")
            .or_else(|| line.strip_prefix("using "));
        if let Some(rest) = using_rest {
            let trimmed = rest.trim();
            // Skip `using var ... = ...;` and `using (...)` disposable statements
            if !trimmed.starts_with("var ") && !trimmed.contains('(') && !trimmed.contains('=') {
                let trimmed = trimmed.strip_prefix("static ").unwrap_or(trimmed);
                let spec = trimmed.trim_end_matches(';').trim().to_string();
                if !spec.is_empty() {
                    parsed.imports.push(RawImport {
                        specifier: spec,
                        line: line_no,
                        is_type_only: false,
                    });
                }
            }
            continue;
        }
        let exported = line.starts_with("public ");
        for (kw, kind) in [
            ("class ", SymbolKind::Class),
            ("interface ", SymbolKind::Interface),
            ("struct ", SymbolKind::Struct),
            ("record ", SymbolKind::Struct),
            ("enum ", SymbolKind::Enum),
        ] {
            if let Some(name) = parse_decl_ident(line, kw) {
                parsed.symbols.push(SymbolInfo {
                    name: name.to_string(),
                    kind,
                    start_line: line_no,
                    end_line: line_no,
                    exported,
                });
                break;
            }
        }
    }
    parsed
}

fn extract_sql_basic(source: &str) -> ParsedFile {
    let mut parsed = ParsedFile::default();
    for (idx, raw) in source.lines().enumerate() {
        let line_no = (idx + 1) as u32;
        let line = raw.trim();
        let lower = line.to_lowercase();
        if lower.starts_with("create table ") {
            let after = line[13..].trim_start();
            let after = if after.to_lowercase().starts_with("if not exists ") {
                after[14..].trim_start()
            } else {
                after
            };
            let cleaned = after.trim_start_matches(['"', '`', '[']);
            let end = cleaned
                .find(|c: char| !c.is_alphanumeric() && c != '_' && c != '.')
                .unwrap_or(cleaned.len());
            if end > 0 {
                parsed.symbols.push(SymbolInfo {
                    name: cleaned[..end].to_string(),
                    kind: SymbolKind::Struct,
                    start_line: line_no,
                    end_line: line_no,
                    exported: true,
                });
            }
        }
    }
    parsed
}

fn extract_prisma_basic(source: &str) -> ParsedFile {
    let mut parsed = ParsedFile::default();
    for (idx, raw) in source.lines().enumerate() {
        let line_no = (idx + 1) as u32;
        let line = raw.trim();
        if let Some(name) = line.strip_prefix("model ").and_then(|r| r.split_whitespace().next()) {
            parsed.symbols.push(SymbolInfo {
                name: name.to_string(),
                kind: SymbolKind::Struct,
                start_line: line_no,
                end_line: line_no,
                exported: true,
            });
        } else if let Some(name) = line.strip_prefix("enum ").and_then(|r| r.split_whitespace().next()) {
            parsed.symbols.push(SymbolInfo {
                name: name.to_string(),
                kind: SymbolKind::Enum,
                start_line: line_no,
                end_line: line_no,
                exported: true,
            });
        }
    }
    parsed
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tsx_symbols_and_imports() {
        let code = r#"
import { useState } from 'react';
import type { User } from './user';
import { submitOrder } from '../api/orders';
export type ShippingTier = 'STANDARD' | 'EXPRESS';

export interface ButtonProps { label: string; }

export function CheckoutButton({ label }: ButtonProps) {
    return <button onClick={submitOrder}>{label}</button>;
}

const formatLabel = (s: string) => s.trim();
const MemoCard = React.memo(() => <div />);
export { formatLabel };
"#;
        let parsed = parse_source(code, Language::Tsx, "Button.tsx").unwrap();
        assert_eq!(parsed.imports.len(), 3);
        assert!(parsed.imports[1].is_type_only);
        assert!(!parsed.imports[2].is_type_only);
        assert_eq!(parsed.imports[2].specifier, "../api/orders");

        let names: Vec<(&str, SymbolKind, bool)> = parsed
            .symbols
            .iter()
            .map(|s| (s.name.as_str(), s.kind, s.exported))
            .collect();
        assert!(names.contains(&("ShippingTier", SymbolKind::Interface, true)));
        assert!(names.contains(&("ButtonProps", SymbolKind::Interface, true)));
        assert!(names.contains(&("CheckoutButton", SymbolKind::Component, true)));
        assert!(names.contains(&("formatLabel", SymbolKind::Function, true)));
        assert!(names.contains(&("MemoCard", SymbolKind::Component, false)));
    }

    #[test]
    fn parses_python_symbols_and_imports() {
        let code = r#"
from fastapi import APIRouter
from . import service
from .services.orders import create_order

class OrderPayload:
    def validate(self):
        pass

@router.post("/orders")
def post_order(payload: OrderPayload):
    return create_order(payload)
"#;
        let parsed = parse_source(code, Language::Python, "routes.py").unwrap();
        assert!(parsed.imports.iter().any(|i| i.specifier == ".service"));
        assert!(parsed.imports.iter().any(|i| i.specifier == ".services.orders"));
        assert!(parsed.symbols.iter().any(|s| s.name == "OrderPayload" && s.kind == SymbolKind::Class));
        assert!(parsed.symbols.iter().any(|s| s.name == "validate" && s.kind == SymbolKind::Method));
        assert!(parsed.symbols.iter().any(|s| s.name == "post_order" && s.kind == SymbolKind::Function));
    }

    #[test]
    fn parses_rust_symbols_and_imports() {
        let code = r#"
pub(crate) use crate::{service::OrderService, model::Order};
mod handlers;

pub struct OrderController;

impl OrderController {
    pub fn create_order() {}
}

#[cfg(test)]
mod tests {
    use super::*;
    fn helper() {}
}
"#;
        let parsed = parse_source(code, Language::Rust, "controller.rs").unwrap();
        assert!(parsed.imports.iter().any(|i| i.specifier == "crate::service::OrderService"));
        assert!(parsed.imports.iter().any(|i| i.specifier == "crate::model::Order"));
        assert!(parsed.imports.iter().any(|i| i.specifier == "mod::handlers"));
        assert!(parsed.symbols.iter().any(|s| s.name == "OrderController" && s.kind == SymbolKind::Struct));
        assert!(parsed.symbols.iter().any(|s| s.name == "create_order" && s.kind == SymbolKind::Method));
        assert!(!parsed.symbols.iter().any(|s| s.name == "helper"));
    }
}
