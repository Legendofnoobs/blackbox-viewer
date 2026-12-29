use std::fs;
use std::path::Path;

use bb_protocol::{Language, SymbolInfo, SymbolKind};
use thiserror::Error;
use tree_sitter::{Node, Parser};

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
}

/// Structural AST summary for a single source file.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ParsedFile {
    pub symbols: Vec<SymbolInfo>,
    pub imports: Vec<RawImport>,
}

/// Parse a source file from disk if its language has a Tree-sitter adapter.
pub fn parse_file(path: &Path, language: Language) -> Result<ParsedFile, ParseError> {
    if !supports_language(language) {
        return Ok(ParsedFile::default());
    }
    let source = fs::read_to_string(path)
        .map_err(|e| ParseError::Io(path.display().to_string(), e.to_string()))?;
    parse_source(&source, language, &path.display().to_string())
}

/// Returns true if Tree-sitter parsing is enabled for the given language.
pub fn supports_language(language: Language) -> bool {
    matches!(
        language,
        Language::TypeScript
            | Language::Tsx
            | Language::JavaScript
            | Language::Jsx
            | Language::Python
            | Language::Rust
    )
}

/// Parse an in-memory source string using the appropriate Tree-sitter grammar.
pub fn parse_source(source: &str, language: Language, label: &str) -> Result<ParsedFile, ParseError> {
    let ts_lang = match language {
        Language::TypeScript => tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
        Language::Tsx => tree_sitter_typescript::LANGUAGE_TSX.into(),
        Language::JavaScript | Language::Jsx => tree_sitter_javascript::LANGUAGE.into(),
        Language::Python => tree_sitter_python::LANGUAGE.into(),
        Language::Rust => tree_sitter_rust::LANGUAGE.into(),
        _ => return Ok(ParsedFile::default()),
    };

    let mut parser = Parser::new();
    parser
        .set_language(&ts_lang)
        .map_err(|e| ParseError::Language(e.to_string()))?;

    let tree = parser
        .parse(source, None)
        .ok_or_else(|| ParseError::ParseFailed(label.to_string()))?;

    let bytes = source.as_bytes();
    let root = tree.root_node();
    let mut parsed = ParsedFile::default();

    match language {
        Language::TypeScript | Language::Tsx | Language::JavaScript | Language::Jsx => {
            extract_js_ts(root, bytes, &mut parsed, false);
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

fn extract_js_ts(node: Node, source: &[u8], out: &mut ParsedFile, exported: bool) {
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        match child.kind() {
            "export_statement" => {
                // Check for re-exports: `export { foo } from './bar'`
                if let Some(src_node) = child.child_by_field_name("source") {
                    let spec = unquote(node_text(src_node, source));
                    if !spec.is_empty() {
                        out.imports.push(RawImport {
                            specifier: spec,
                            line: child.start_position().row as u32 + 1,
                        });
                    }
                }
                extract_js_ts(child, source, out, true);
            }
            "import_statement" => {
                if let Some(src_node) = child.child_by_field_name("source") {
                    let spec = unquote(node_text(src_node, source));
                    if !spec.is_empty() {
                        out.imports.push(RawImport {
                            specifier: spec,
                            line: child.start_position().row as u32 + 1,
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
            }
            "interface_declaration" => {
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
                        if let Some(name_node) = decl.child_by_field_name("name") {
                            let name = node_text(name_node, source).to_string();
                            let value_kind = decl
                                .child_by_field_name("value")
                                .map(|v| v.kind())
                                .unwrap_or("");
                            let kind = if value_kind == "arrow_function" || value_kind == "function_expression" {
                                if is_pascal_case(&name) {
                                    SymbolKind::Component
                                } else {
                                    SymbolKind::Function
                                }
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
                        });
                    } else if item.kind() == "aliased_import" {
                        if let Some(name) = item.child_by_field_name("name") {
                            out.imports.push(RawImport {
                                specifier: node_text(name, source).to_string(),
                                line: child.start_position().row as u32 + 1,
                            });
                        }
                    }
                }
            }
            "import_from_statement" => {
                if let Some(mod_node) = child.child_by_field_name("module_name") {
                    out.imports.push(RawImport {
                        specifier: node_text(mod_node, source).to_string(),
                        line: child.start_position().row as u32 + 1,
                    });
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
            }
            _ => {}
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

fn extract_rust(node: Node, source: &[u8], out: &mut ParsedFile) {
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        match child.kind() {
            "use_declaration" => {
                let text = node_text(child, source)
                    .trim_start_matches("pub")
                    .trim()
                    .trim_start_matches("use")
                    .trim()
                    .trim_end_matches(';')
                    .to_string();
                if !text.is_empty() {
                    out.imports.push(RawImport {
                        specifier: text,
                        line: child.start_position().row as u32 + 1,
                    });
                }
            }
            "mod_item" => {
                // External module declaration: `mod foo;`
                if child.child_by_field_name("body").is_none() {
                    if let Some(name_node) = child.child_by_field_name("name") {
                        out.imports.push(RawImport {
                            specifier: format!("mod::{}", node_text(name_node, source)),
                            line: child.start_position().row as u32 + 1,
                        });
                    }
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
            "trait_item" => {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tsx_symbols_and_imports() {
        let code = r#"
import { useState } from 'react';
import { submitOrder } from '../api/orders';

export interface ButtonProps { label: string; }

export function CheckoutButton({ label }: ButtonProps) {
    return <button onClick={submitOrder}>{label}</button>;
}

const formatLabel = (s: string) => s.trim();
"#;
        let parsed = parse_source(code, Language::Tsx, "Button.tsx").unwrap();
        assert_eq!(parsed.imports.len(), 2);
        assert_eq!(parsed.imports[1].specifier, "../api/orders");

        let names: Vec<(&str, SymbolKind, bool)> = parsed
            .symbols
            .iter()
            .map(|s| (s.name.as_str(), s.kind, s.exported))
            .collect();
        assert!(names.contains(&("ButtonProps", SymbolKind::Interface, true)));
        assert!(names.contains(&("CheckoutButton", SymbolKind::Component, true)));
        assert!(names.contains(&("formatLabel", SymbolKind::Function, false)));
    }

    #[test]
    fn parses_python_symbols_and_imports() {
        let code = r#"
from fastapi import APIRouter
from .services.orders import create_order

class OrderPayload:
    pass

@router.post("/orders")
def post_order(payload: OrderPayload):
    return create_order(payload)
"#;
        let parsed = parse_source(code, Language::Python, "routes.py").unwrap();
        assert_eq!(parsed.imports.len(), 2);
        assert_eq!(parsed.imports[1].specifier, ".services.orders");
        assert!(parsed.symbols.iter().any(|s| s.name == "OrderPayload" && s.kind == SymbolKind::Class));
        assert!(parsed.symbols.iter().any(|s| s.name == "post_order" && s.kind == SymbolKind::Function));
    }

    #[test]
    fn parses_rust_symbols_and_imports() {
        let code = r#"
use crate::service::OrderService;
mod handlers;

pub struct OrderController;

impl OrderController {
    pub fn create_order() {}
}
"#;
        let parsed = parse_source(code, Language::Rust, "controller.rs").unwrap();
        assert_eq!(parsed.imports.len(), 2);
        assert!(parsed.symbols.iter().any(|s| s.name == "OrderController" && s.kind == SymbolKind::Struct));
        assert!(parsed.symbols.iter().any(|s| s.name == "create_order" && s.kind == SymbolKind::Method));
    }
}
