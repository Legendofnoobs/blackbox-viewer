use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use bb_protocol::{DbColumn, DbEnum, DbForeignKey, DbIndex, DbPolicy, DbRelation, DbTable};
use regex::Regex;

fn unquote_ident(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches(|c| matches!(c, '"' | '\'' | '`' | '[' | ']'));
    trimmed
        .split('.')
        .last()
        .unwrap_or(trimmed)
        .trim_matches(|c| matches!(c, '"' | '\'' | '`' | '[' | ']'))
        .to_string()
}

fn line_number_at(text: &str, byte_idx: usize) -> u32 {
    text[..byte_idx.min(text.len())].bytes().filter(|&b| b == b'\n').count() as u32 + 1
}

fn split_top_level_commas(text: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut depth = 0i32;
    let mut quote: Option<char> = None;
    let mut chars = text.chars().peekable();

    while let Some(ch) = chars.next() {
        if let Some(q) = quote {
            current.push(ch);
            if ch == q {
                // In ANSI SQL, doubled single quotes ('') escape a literal quote
                if q == '\'' && chars.peek() == Some(&'\'') {
                    if let Some(next) = chars.next() {
                        current.push(next);
                    }
                } else {
                    quote = None;
                }
            }
            continue;
        }
        if matches!(ch, '\'' | '"' | '`') {
            quote = Some(ch);
            current.push(ch);
            continue;
        }
        match ch {
            '(' | '{' | '[' => {
                depth += 1;
                current.push(ch);
            }
            ')' | '}' | ']' => {
                depth = (depth - 1).max(0);
                current.push(ch);
            }
            ',' if depth == 0 => {
                let t = current.trim();
                if !t.is_empty() {
                    parts.push(t.to_string());
                }
                current.clear();
            }
            _ => current.push(ch),
        }
    }
    let t = current.trim();
    if !t.is_empty() {
        parts.push(t.to_string());
    }
    parts
}

fn find_matching_delim(text: &str, open_idx: usize, open_ch: char, close_ch: char) -> Option<usize> {
    let mut depth = 0i32;
    let mut quote: Option<char> = None;
    let mut iter = text[open_idx..].char_indices().peekable();
    while let Some((rel, ch)) = iter.next() {
        if let Some(q) = quote {
            if ch == q {
                if q == '\'' && iter.peek().map(|&(_, c)| c) == Some('\'') {
                    iter.next();
                } else {
                    quote = None;
                }
            }
            continue;
        }
        if matches!(ch, '\'' | '"' | '`') {
            quote = Some(ch);
            continue;
        }
        if ch == open_ch {
            depth += 1;
        } else if ch == close_ch {
            depth -= 1;
            if depth == 0 {
                return Some(open_idx + rel);
            }
        }
    }
    None
}

fn strip_sql_single_quoted(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_sq = false;
    let mut chars = s.chars().peekable();
    while let Some(ch) = chars.next() {
        if in_sq {
            if ch == '\'' {
                if chars.peek() == Some(&'\'') {
                    chars.next();
                } else {
                    in_sq = false;
                }
            }
            continue;
        }
        if ch == '\'' {
            in_sq = true;
            continue;
        }
        out.push(ch);
    }
    out
}

fn strip_prisma_line_comment(line: &str) -> &str {
    let bytes = line.as_bytes();
    let mut in_dq = false;
    let mut i = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'"' if i == 0 || bytes[i - 1] != b'\\' => in_dq = !in_dq,
            b'/' if !in_dq && i + 1 < bytes.len() && bytes[i + 1] == b'/' => {
                return &line[..i];
            }
            _ => {}
        }
        i += 1;
    }
    line
}

fn strip_sql_comments(sql: &str) -> String {
    static RE_BLOCK_RE_1: OnceLock<Regex> = OnceLock::new();
    let block_re = RE_BLOCK_RE_1.get_or_init(|| Regex::new(r"(?s)/\*.*?\*/").unwrap());
    let without_blocks = block_re.replace_all(sql, |caps: &regex::Captures| {
        caps[0].chars().map(|c| if c == '\n' { '\n' } else { ' ' }).collect::<String>()
    });
    static RE_LINE_RE_2: OnceLock<Regex> = OnceLock::new();
    let line_re = RE_LINE_RE_2.get_or_init(|| Regex::new(r"--[^\n]*").unwrap());
    line_re.replace_all(&without_blocks, "").into_owned()
}

fn ensure_table<'a>(
    tables: &'a mut HashMap<String, DbTable>,
    name: &str,
    source_path: &str,
    line: u32,
) -> &'a mut DbTable {
    let key = name.to_lowercase();
    tables.entry(key).or_insert_with(|| DbTable {
        name: name.to_string(),
        source_path: source_path.to_string(),
        line,
        columns: Vec::new(),
        primary_key: Vec::new(),
        indexes: Vec::new(),
        comment: None,
        schema_namespace: None,
        is_join_table: false,
        rls_enabled: false,
        policies: Vec::new(),
    })
}

fn add_relation_unique(relations: &mut Vec<DbRelation>, mut rel: DbRelation) {
    let sig = format!(
        "{}({})->{}({})",
        rel.from_table.to_lowercase(),
        rel.from_columns.join(",").to_lowercase(),
        rel.to_table.to_lowercase(),
        rel.to_columns.join(",").to_lowercase()
    );
    if relations.iter().any(|r| r.id == sig) {
        return;
    }
    rel.id = sig;
    relations.push(rel);
}

pub fn detect_sql_dialect(raw_sql: &str) -> &'static str {
    let s = strip_sql_comments(raw_sql).to_uppercase();
    if s.contains("MERGETREE") || s.contains("LOWCARDINALITY(") {
        return "clickhouse";
    }
    if s.contains("NVARCHAR(") || s.contains("DATETIME2") || s.contains("IDENTITY(") || s.contains("[DBO].") {
        return "sqlserver";
    }
    if s.contains("VARCHAR2(") || s.contains("NUMBER(") {
        return "oracle";
    }
    if s.contains("AUTO_INCREMENT") || s.contains("ENGINE=INNODB") || s.contains("ENGINE = INNODB") || s.contains("UNSIGNED") {
        return "mysql";
    }
    if s.contains("AUTOINCREMENT") || s.contains("PRAGMA ") {
        return "sqlite";
    }
    static RE_PG_DIALECT: OnceLock<Regex> = OnceLock::new();
    let re_pg = RE_PG_DIALECT.get_or_init(|| {
        Regex::new(r"\b(?:SERIAL|BIGSERIAL|SMALLSERIAL|JSONB|TIMESTAMPTZ|UUID)\b|AS\s+ENUM\b").unwrap()
    });
    if re_pg.is_match(&s) {
        return "postgresql";
    }
    "sql"
}

fn parse_sql_column_def(
    raw_def: &str,
    table: &mut DbTable,
    source_path: &str,
    line: u32,
    relations: &mut Vec<DbRelation>,
) {
    let def = raw_def.trim();
    if def.is_empty() {
        return;
    }

    static RE_PK: OnceLock<Regex> = OnceLock::new();
    let pk_re = RE_PK.get_or_init(|| Regex::new(r#"(?i)^(?:CONSTRAINT\s+["'`\w.]+\s+)?PRIMARY\s+KEY\s*\(([^)]+)\)"#).unwrap());
    if let Some(cap) = pk_re.captures(def) {
        for c in split_top_level_commas(&cap[1]).into_iter().map(|s| unquote_ident(&s)) {
            if !table.primary_key.contains(&c) {
                table.primary_key.push(c.clone());
            }
            if let Some(col) = table.columns.iter_mut().find(|col| col.name.eq_ignore_ascii_case(&c)) {
                col.primary_key = true;
                col.nullable = false;
            }
        }
        return;
    }

    static RE_UNIQ: OnceLock<Regex> = OnceLock::new();
    let uniq_re = RE_UNIQ.get_or_init(|| Regex::new(r#"(?i)^(?:CONSTRAINT\s+["'`\w.]+\s+)?UNIQUE\s*(?:INDEX|KEY)?\s*(?:["'`\w]+\s*)?\(([^)]+)\)"#).unwrap());
    if let Some(cap) = uniq_re.captures(def) {
        let cols: Vec<String> = split_top_level_commas(&cap[1]).into_iter().map(|s| unquote_ident(&s)).collect();
        if cols.len() == 1 {
            if let Some(col) = table.columns.iter_mut().find(|c| c.name.eq_ignore_ascii_case(&cols[0])) {
                col.unique = true;
            }
        }
        table.indexes.push(DbIndex {
            name: None,
            columns: cols,
            unique: true,
        });
        return;
    }

    static RE_FK: OnceLock<Regex> = OnceLock::new();
    let fk_re = RE_FK.get_or_init(|| Regex::new(r#"(?i)^(?:CONSTRAINT\s+["'`\w.]+\s+)?FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+(["'`\w.]+)\s*(?:\(([^)]+)\))?(?:\s+ON\s+DELETE\s+(CASCADE|SET\s+NULL|SET\s+DEFAULT|RESTRICT|NO\s+ACTION))?"#).unwrap());
    if let Some(cap) = fk_re.captures(def) {
        let from_cols: Vec<String> = split_top_level_commas(&cap[1]).into_iter().map(|s| unquote_ident(&s)).collect();
        let to_table = unquote_ident(&cap[2]);
        let to_cols: Vec<String> = cap
            .get(3)
            .map(|m| split_top_level_commas(m.as_str()).into_iter().map(|s| unquote_ident(&s)).collect())
            .unwrap_or_else(|| vec!["id".to_string()]);
        let on_delete = cap.get(4).map(|m| m.as_str().split_whitespace().collect::<Vec<_>>().join(" ").to_uppercase());
        for (i, fc) in from_cols.iter().enumerate() {
            if let Some(col) = table.columns.iter_mut().find(|c| c.name.eq_ignore_ascii_case(fc)) {
                col.foreign_key = Some(DbForeignKey {
                    table: to_table.clone(),
                    column: to_cols.get(i).or_else(|| to_cols.first()).cloned().unwrap_or_else(|| "id".to_string()),
                    on_delete: on_delete.clone(),
                });
            }
        }
        add_relation_unique(
            relations,
            DbRelation {
                id: String::new(),
                name: None,
                from_table: table.name.clone(),
                from_columns: from_cols,
                to_table,
                to_columns: to_cols,
                cardinality: "N:1".to_string(),
                on_delete,
                source_path: source_path.to_string(),
                line,
            },
        );
        return;
    }

    static RE_SKIP: OnceLock<Regex> = OnceLock::new();
    let skip_re = RE_SKIP.get_or_init(|| Regex::new(r"(?i)^(?:CHECK|CONSTRAINT|INDEX|KEY|FULLTEXT|SPATIAL|EXCLUDE)\b").unwrap());
    if skip_re.is_match(def) {
        return;
    }

    static RE_COL: OnceLock<Regex> = OnceLock::new();
    let col_re = RE_COL.get_or_init(|| Regex::new(r#"(?s)^("[^"]+"|`[^`]+`|\[[^\]]+\]|[^\s(]+)\s+(.+)$"#).unwrap());
    let Some(cap) = col_re.captures(def) else {
        return;
    };
    let col_name = unquote_ident(&cap[1]);
    let rest = cap[2].trim();

    static RE_TYPE_END: OnceLock<Regex> = OnceLock::new();
    let type_end_re = RE_TYPE_END.get_or_init(|| Regex::new(r"(?i)\s+(?:NOT\s+NULL|NULL|PRIMARY\s+KEY|UNIQUE|DEFAULT|REFERENCES|CHECK|CONSTRAINT|AUTO_INCREMENT|AUTOINCREMENT|GENERATED|COLLATE|COMMENT)\b").unwrap());
    let raw_type = type_end_re
        .find(rest)
        .map(|m| rest[..m.start()].trim())
        .unwrap_or(rest);
    let col_type = raw_type.split_whitespace().collect::<Vec<_>>().join(" ");
    let unquoted_rest = strip_sql_single_quoted(rest);
    let upper_rest = unquoted_rest.to_uppercase();
    static RE_IS_PK: OnceLock<Regex> = OnceLock::new();
    static RE_IS_UNIQ: OnceLock<Regex> = OnceLock::new();
    static RE_DEFAULT: OnceLock<Regex> = OnceLock::new();
    static RE_INLINE_REF: OnceLock<Regex> = OnceLock::new();
    let is_pk = RE_IS_PK.get_or_init(|| Regex::new(r"(?i)\bPRIMARY\s+KEY\b").unwrap()).is_match(&unquoted_rest);
    let is_unique = RE_IS_UNIQ.get_or_init(|| Regex::new(r"(?i)\bUNIQUE\b").unwrap()).is_match(&unquoted_rest);
    let is_not_null = upper_rest.contains("NOT NULL") || is_pk;
    let default_re = RE_DEFAULT.get_or_init(|| Regex::new(r"(?i)\bDEFAULT\s+('(?:''|[^'])*'|\([^)]*\)|[^\s,]+)").unwrap());
    let default_value = default_re.captures(rest).map(|c| c[1].to_string());

    let inline_ref_re = RE_INLINE_REF.get_or_init(|| Regex::new(r#"(?i)\bREFERENCES\s+(["'`\w.]+)\s*(?:\(([^)]+)\))?(?:\s+ON\s+DELETE\s+(CASCADE|SET\s+NULL|SET\s+DEFAULT|RESTRICT|NO\s+ACTION))?"#).unwrap());
    let foreign_key = inline_ref_re.captures(rest).map(|rc| {
        let to_table = unquote_ident(&rc[1]);
        let to_cols: Vec<String> = rc
            .get(2)
            .map(|m| split_top_level_commas(m.as_str()).into_iter().map(|s| unquote_ident(&s)).collect())
            .unwrap_or_else(|| vec!["id".to_string()]);
        let on_delete = rc.get(3).map(|m| m.as_str().split_whitespace().collect::<Vec<_>>().join(" ").to_uppercase());
        add_relation_unique(
            relations,
            DbRelation {
                id: String::new(),
                name: None,
                from_table: table.name.clone(),
                from_columns: vec![col_name.clone()],
                to_table: to_table.clone(),
                to_columns: to_cols.clone(),
                cardinality: if is_unique { "1:1" } else { "N:1" }.to_string(),
                on_delete: on_delete.clone(),
                source_path: source_path.to_string(),
                line,
            },
        );
        DbForeignKey {
            table: to_table,
            column: to_cols.first().cloned().unwrap_or_else(|| "id".to_string()),
            on_delete,
        }
    });

    let next_col = DbColumn {
        name: col_name.clone(),
        col_type: if col_type.is_empty() { "unknown".to_string() } else { col_type },
        nullable: !is_not_null,
        primary_key: is_pk,
        unique: is_unique,
        default_value,
        pii_category: None,
        foreign_key,
    };
    if let Some(idx) = table.columns.iter().position(|c| c.name.eq_ignore_ascii_case(&col_name)) {
        table.columns[idx] = next_col;
    } else {
        table.columns.push(next_col);
    }
    if is_pk && !table.primary_key.contains(&col_name) {
        table.primary_key.push(col_name);
    }
}

pub fn parse_sql_content(
    raw_sql: &str,
    source_path: &str,
    tables: &mut HashMap<String, DbTable>,
    relations: &mut Vec<DbRelation>,
    enums: &mut Vec<DbEnum>,
) {
    let sql = strip_sql_comments(raw_sql);

    static RE_ENUM_RE_3: OnceLock<Regex> = OnceLock::new();
    let enum_re = RE_ENUM_RE_3.get_or_init(|| Regex::new(r#"(?i)CREATE\s+TYPE\s+(["'`\w.]+)\s+AS\s+ENUM\s*\(([^)]*)\)"#).unwrap());
    for cap in enum_re.captures_iter(&sql) {
        let name = unquote_ident(&cap[1]);
        let values: Vec<String> = split_top_level_commas(&cap[2])
            .into_iter()
            .map(|v| v.trim().trim_matches('\'').to_string())
            .collect();
        if let Some(existing) = enums.iter_mut().find(|e| e.name.eq_ignore_ascii_case(&name)) {
            existing.values = values;
        } else {
            enums.push(DbEnum {
                name,
                values,
                source_path: source_path.to_string(),
                line: line_number_at(&sql, cap.get(0).unwrap().start()),
            });
        }
    }

    // Process CREATE TABLE and DROP TABLE in source order so `DROP TABLE x; CREATE TABLE x (...)`
    // does not destroy the newly created table.
    static RE_CREATE_RE_4: OnceLock<Regex> = OnceLock::new();
    let create_re = RE_CREATE_RE_4.get_or_init(|| Regex::new(r#"(?i)CREATE\s+(?:TEMP(?:ORARY)?\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(["'`\w.]+)\s*\("#).unwrap());
    static RE_DROP_RE_5: OnceLock<Regex> = OnceLock::new();
    let drop_re = RE_DROP_RE_5.get_or_init(|| Regex::new(r#"(?i)DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([^;]+)"#).unwrap());

    enum TableStmt {
        Create { start: usize, end: usize },
        Drop { start: usize, list: String },
    }
    let mut stmts: Vec<TableStmt> = Vec::new();
    let mut pos = 0usize;
    while let Some(cap) = create_re.captures_at(&sql, pos) {
        let m = cap.get(0).unwrap();
        let open_idx = m.end() - 1;
        let Some(close_idx) = find_matching_delim(&sql, open_idx, '(', ')') else {
            pos = m.end();
            continue;
        };
        stmts.push(TableStmt::Create { start: m.start(), end: close_idx + 1 });
        pos = close_idx + 1;
    }
    for cap in drop_re.captures_iter(&sql) {
        let m = cap.get(0).unwrap();
        stmts.push(TableStmt::Drop { start: m.start(), list: cap[1].to_string() });
    }
    stmts.sort_by_key(|s| match s {
        TableStmt::Create { start, .. } | TableStmt::Drop { start, .. } => *start,
    });
    for stmt in stmts {
        match stmt {
            TableStmt::Create { start, end } => {
                let slice = &sql[start..end];
                let Some(cap) = create_re.captures(slice) else { continue };
                let m = cap.get(0).unwrap();
                let raw_ident = cap[1].replace(['"', '\'', '`', '[', ']'], "");
                let dot_parts: Vec<&str> = raw_ident.split('.').collect();
                let namespace = if dot_parts.len() > 1 {
                    Some(dot_parts[dot_parts.len() - 2].to_string())
                } else {
                    None
                };
                let table_name = unquote_ident(&cap[1]);
                let open_idx = start + m.end() - 1;
                let close_idx = end - 1;
                let line = line_number_at(&sql, start);
                let body = &sql[open_idx + 1..close_idx];
                let table = ensure_table(tables, &table_name, source_path, line);
                if namespace.is_some() {
                    table.schema_namespace = namespace;
                }
                table.source_path = source_path.to_string();
                table.line = line;
                for def in split_top_level_commas(body) {
                    parse_sql_column_def(&def, table, source_path, line, relations);
                }
            }
            TableStmt::Drop { list, .. } => {
                for item in split_top_level_commas(&list) {
                    let first = item.split_whitespace().next().unwrap_or("");
                    if first.is_empty()
                        || first.eq_ignore_ascii_case("CASCADE")
                        || first.eq_ignore_ascii_case("RESTRICT")
                    {
                        continue;
                    }
                    let name_lower = unquote_ident(first).to_lowercase();
                    tables.remove(&name_lower);
                    relations.retain(|r| {
                        r.from_table.to_lowercase() != name_lower
                            && r.to_table.to_lowercase() != name_lower
                    });
                }
            }
        }
    }

    // RLS
    static RE_RLS_RE_6: OnceLock<Regex> = OnceLock::new();
    let rls_re = RE_RLS_RE_6.get_or_init(|| Regex::new(r#"(?i)ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(["'`\w.]+)\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY"#).unwrap());
    for cap in rls_re.captures_iter(&sql) {
        if let Some(t) = tables.get_mut(&unquote_ident(&cap[1]).to_lowercase()) {
            t.rls_enabled = true;
        }
    }
    static RE_POLICY_RE_7: OnceLock<Regex> = OnceLock::new();
    let policy_re = RE_POLICY_RE_7.get_or_init(|| Regex::new(r#"(?is)CREATE\s+POLICY\s+["'`]?([^"'`\s]+)["'`]?\s+ON\s+(["'`\w.]+)(?:\s+FOR\s+(\w+))?(?:[^;]*?USING\s*\(([^)]+)\))?"#).unwrap());
    for cap in policy_re.captures_iter(&sql) {
        if let Some(t) = tables.get_mut(&unquote_ident(&cap[2]).to_lowercase()) {
            t.rls_enabled = true;
            t.policies.push(DbPolicy {
                name: cap[1].to_string(),
                command: cap.get(3).map(|m| m.as_str().to_uppercase()),
                using: cap.get(4).map(|m| m.as_str().trim().to_string()),
            });
        }
    }

    // ALTER TABLE (allow optional EOF if last statement lacks semicolon)
    static RE_ALTER_RE_8: OnceLock<Regex> = OnceLock::new();
    let alter_re = RE_ALTER_RE_8.get_or_init(|| Regex::new(r#"(?is)ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(["'`\w.]+)\s+([^;]+)(?:;|$)"#).unwrap());
    static RE_ADD_COL_RE_9: OnceLock<Regex> = OnceLock::new();
    let add_col_re = RE_ADD_COL_RE_9.get_or_init(|| Regex::new(r"(?is)^ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(.+)$").unwrap());
    static RE_DROP_COL_RE_10: OnceLock<Regex> = OnceLock::new();
    let drop_col_re = RE_DROP_COL_RE_10.get_or_init(|| Regex::new(r#"(?i)^DROP\s+(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?(["'`\w]+)"#).unwrap());
    for cap in alter_re.captures_iter(&sql) {
        let table_key = unquote_ident(&cap[1]).to_lowercase();
        let Some(table) = tables.get_mut(&table_key) else {
            continue;
        };
        let line = line_number_at(&sql, cap.get(0).unwrap().start());
        for clause in split_top_level_commas(&cap[2]) {
            if let Some(ac) = add_col_re.captures(clause.trim()) {
                parse_sql_column_def(&ac[1], table, source_path, line, relations);
            } else if let Some(dc) = drop_col_re.captures(clause.trim()) {
                let col_name = unquote_ident(&dc[1]);
                let upper = col_name.to_ascii_uppercase();
                if !matches!(
                    upper.as_str(),
                    "CONSTRAINT" | "INDEX" | "KEY" | "PRIMARY" | "FOREIGN" | "CHECK"
                ) {
                    let lower = col_name.to_lowercase();
                    table.columns.retain(|c| c.name.to_lowercase() != lower);
                    table.primary_key.retain(|p| p.to_lowercase() != lower);
                }
            }
        }
    }

    // CREATE [UNIQUE] INDEX
    static RE_IDX_RE_11: OnceLock<Regex> = OnceLock::new();
    let idx_re = RE_IDX_RE_11.get_or_init(|| Regex::new(r#"(?i)CREATE\s+(UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(["'`\w.]+)?\s*ON\s+(?:ONLY\s+)?(["'`\w.]+)\s*(?:USING\s+\w+\s*)?\(([^)]+)\)"#).unwrap());
    for cap in idx_re.captures_iter(&sql) {
        let unique = cap.get(1).is_some();
        let idx_name = cap.get(2).map(|m| unquote_ident(m.as_str()));
        let table_key = unquote_ident(&cap[3]).to_lowercase();
        let Some(table) = tables.get_mut(&table_key) else {
            continue;
        };
        let cols: Vec<String> = split_top_level_commas(&cap[4])
            .into_iter()
            .map(|c| unquote_ident(c.split_whitespace().next().unwrap_or(&c)))
            .collect();
        if unique && cols.len() == 1 {
            if let Some(col) = table.columns.iter_mut().find(|c| c.name.eq_ignore_ascii_case(&cols[0])) {
                col.unique = true;
            }
        }
        table.indexes.push(DbIndex {
            name: idx_name,
            columns: cols,
            unique,
        });
    }
}

pub fn parse_prisma_content(
    raw: &str,
    source_path: &str,
    tables: &mut HashMap<String, DbTable>,
    relations: &mut Vec<DbRelation>,
    enums: &mut Vec<DbEnum>,
) -> Option<String> {
    static RE_DS_RE_12: OnceLock<Regex> = OnceLock::new();
    let ds_re = RE_DS_RE_12.get_or_init(|| Regex::new(r"(?s)datasource\s+\w+\s*\{([^}]*)\}").unwrap());
    static RE_PROV_RE_13: OnceLock<Regex> = OnceLock::new();
    let prov_re = RE_PROV_RE_13.get_or_init(|| Regex::new(r#"provider\s*=\s*"([^"]+)""#).unwrap());
    let dialect = ds_re
        .captures(raw)
        .and_then(|c| c.get(1))
        .and_then(|m| prov_re.captures(m.as_str()))
        .map(|c| c[1].to_string());

    let lines: Vec<&str> = raw.lines().collect();
    static RE_MODEL_HDR_RE_14: OnceLock<Regex> = OnceLock::new();
    let model_hdr_re = RE_MODEL_HDR_RE_14.get_or_init(|| Regex::new(r"^model\s+(\w+)\s*\{").unwrap());
    static RE_ENUM_HDR_RE_15: OnceLock<Regex> = OnceLock::new();
    let enum_hdr_re = RE_ENUM_HDR_RE_15.get_or_init(|| Regex::new(r"^enum\s+(\w+)\s*\{").unwrap());
    static RE_FIELD_RE_16: OnceLock<Regex> = OnceLock::new();
    let field_re = RE_FIELD_RE_16.get_or_init(|| Regex::new(r"^(\w+)\s+(\w+)(\[\]|\?)?(.*)$").unwrap());
    static RE_REL_RE_17: OnceLock<Regex> = OnceLock::new();
    let rel_re = RE_REL_RE_17.get_or_init(|| Regex::new(r"@relation\(([^)]*)\)").unwrap());
    static RE_FIELDS_RE_18: OnceLock<Regex> = OnceLock::new();
    let fields_re = RE_FIELDS_RE_18.get_or_init(|| Regex::new(r"fields\s*:\s*\[([^\]]+)\]").unwrap());
    static RE_REFS_RE_19: OnceLock<Regex> = OnceLock::new();
    let refs_re = RE_REFS_RE_19.get_or_init(|| Regex::new(r"references\s*:\s*\[([^\]]+)\]").unwrap());
    static RE_ON_DEL_RE_20: OnceLock<Regex> = OnceLock::new();
    let on_del_re = RE_ON_DEL_RE_20.get_or_init(|| Regex::new(r"onDelete\s*:\s*(\w+)").unwrap());
    static RE_NAME_RE_21: OnceLock<Regex> = OnceLock::new();
    let name_re = RE_NAME_RE_21.get_or_init(|| Regex::new(r#"^"([^"]+)"|name\s*:\s*"([^"]+)""#).unwrap());
    static RE_DEF_RE_22: OnceLock<Regex> = OnceLock::new();
    let def_re = RE_DEF_RE_22.get_or_init(|| Regex::new(r"@default\(([^)]+(?:\([^)]*\))?)\)").unwrap());
    static RE_BRACKET_RE_23: OnceLock<Regex> = OnceLock::new();
    let bracket_re = RE_BRACKET_RE_23.get_or_init(|| Regex::new(r"\[([^\]]+)\]").unwrap());

    let mut model_names: HashSet<String> = HashSet::new();
    for line in &lines {
        if let Some(c) = model_hdr_re.captures(line.trim()) {
            model_names.insert(c[1].to_string());
        }
    }

    let mut i = 0usize;
    while i < lines.len() {
        let trimmed = lines[i].trim();
        if let Some(ec) = enum_hdr_re.captures(trimmed) {
            let name = ec[1].to_string();
            let start_line = (i + 1) as u32;
            let mut values = Vec::new();
            i += 1;
            while i < lines.len() && !lines[i].trim().starts_with('}') {
                let vl = strip_prisma_line_comment(lines[i]).trim();
                if !vl.is_empty() && !vl.starts_with("@@") {
                    if let Some(first) = vl.split_whitespace().next() {
                        values.push(first.to_string());
                    }
                }
                i += 1;
            }
            if let Some(existing) = enums.iter_mut().find(|e| e.name.eq_ignore_ascii_case(&name)) {
                existing.values = values;
            } else {
                enums.push(DbEnum {
                    name,
                    values,
                    source_path: source_path.to_string(),
                    line: start_line,
                });
            }
            i += 1;
            continue;
        }

        if let Some(mc) = model_hdr_re.captures(trimmed) {
            let model_name = mc[1].to_string();
            let start_line = (i + 1) as u32;
            let table = ensure_table(tables, &model_name, source_path, start_line);
            table.source_path = source_path.to_string();
            table.line = start_line;
            let mut pending_fks: Vec<(Vec<String>, String, Vec<String>, Option<String>, Option<String>, u32)> = Vec::new();
            i += 1;
            while i < lines.len() && !lines[i].trim().starts_with('}') {
                let line_no = (i + 1) as u32;
                let body = strip_prisma_line_comment(lines[i]).trim();
                i += 1;
                if body.is_empty() {
                    continue;
                }
                if body.starts_with("@@id(") {
                    if let Some(bc) = bracket_re.captures(body) {
                        for c in bc[1].split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
                            if !table.primary_key.contains(&c) {
                                table.primary_key.push(c.clone());
                            }
                            if let Some(col) = table.columns.iter_mut().find(|col| col.name == c) {
                                col.primary_key = true;
                                col.nullable = false;
                            }
                        }
                    }
                    continue;
                }
                if body.starts_with("@@unique(") || body.starts_with("@@index(") {
                    let is_u = body.starts_with("@@unique(");
                    if let Some(bc) = bracket_re.captures(body) {
                        let cols: Vec<String> = bc[1].split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
                        if is_u && cols.len() == 1 {
                            if let Some(col) = table.columns.iter_mut().find(|col| col.name == cols[0]) {
                                col.unique = true;
                            }
                        }
                        table.indexes.push(DbIndex {
                            name: None,
                            columns: cols,
                            unique: is_u,
                        });
                    }
                    continue;
                }
                if body.starts_with("@@") {
                    continue;
                }
                if let Some(fc) = field_re.captures(body) {
                    let field_name = fc[1].to_string();
                    let base_type = fc[2].to_string();
                    let mod_str = fc.get(3).map(|m| m.as_str()).unwrap_or("");
                    let attrs = fc.get(4).map(|m| m.as_str()).unwrap_or("");

                    if model_names.contains(&base_type) {
                        if let Some(rc) = rel_re.captures(attrs) {
                            let args = &rc[1];
                            if let (Some(fm), Some(rm)) = (fields_re.captures(args), refs_re.captures(args)) {
                                let from_cols: Vec<String> = fm[1].split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
                                let to_cols: Vec<String> = rm[1].split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
                                let on_del = on_del_re.captures(args).map(|c| c[1].to_string());
                                let rname = name_re.captures(args).and_then(|c| c.get(1).or_else(|| c.get(2)).map(|m| m.as_str().to_string()));
                                pending_fks.push((from_cols, base_type, to_cols, on_del, rname, line_no));
                            }
                        }
                        continue;
                    }

                    let is_pk = attrs.contains("@id");
                    let is_unique = attrs.contains("@unique");
                    let def_val = def_re.captures(attrs).map(|c| c[1].to_string());
                    table.columns.push(DbColumn {
                        name: field_name.clone(),
                        col_type: if mod_str == "[]" { format!("{base_type}[]") } else { base_type },
                        nullable: mod_str == "?",
                        primary_key: is_pk,
                        unique: is_unique,
                        default_value: def_val,
                        pii_category: None,
                        foreign_key: None,
                    });
                    if is_pk && !table.primary_key.contains(&field_name) {
                        table.primary_key.push(field_name);
                    }
                }
            }
            for (from_cols, to_table, to_cols, on_del, rname, line_no) in pending_fks {
                let mut is_one_to_one = false;
                for (k, fc) in from_cols.iter().enumerate() {
                    if let Some(col) = table.columns.iter_mut().find(|c| c.name == *fc) {
                        col.foreign_key = Some(DbForeignKey {
                            table: to_table.clone(),
                            column: to_cols.get(k).or_else(|| to_cols.first()).cloned().unwrap_or_else(|| "id".to_string()),
                            on_delete: on_del.clone(),
                        });
                        if from_cols.len() == 1 && (col.unique || col.primary_key) {
                            is_one_to_one = true;
                        }
                    }
                }
                add_relation_unique(
                    relations,
                    DbRelation {
                        id: String::new(),
                        name: rname,
                        from_table: table.name.clone(),
                        from_columns: from_cols,
                        to_table,
                        to_columns: to_cols,
                        cardinality: if is_one_to_one { "1:1" } else { "N:1" }.to_string(),
                        on_delete: on_del,
                        source_path: source_path.to_string(),
                        line: line_no,
                    },
                );
            }
        }
        i += 1;
    }

    dialect
}

pub fn parse_drizzle_content(
    raw: &str,
    source_path: &str,
    tables: &mut HashMap<String, DbTable>,
    relations: &mut Vec<DbRelation>,
) -> Option<String> {
    let mut dialect = None;
    let mut var_to_table: HashMap<String, String> = HashMap::new();
    let mut pending: Vec<(String, String, String, String, Option<String>, bool, u32)> = Vec::new();
    static RE_TBL_RE_24: OnceLock<Regex> = OnceLock::new();
    let tbl_re = RE_TBL_RE_24.get_or_init(|| Regex::new(r#"(?:export\s+)?(?:const|let)\s+(\w+)\s*=\s*(pgTable|mysqlTable|sqliteTable)\s*\(\s*['"`]([^'"`]+)['"`]\s*,\s*\{"#).unwrap());
    static RE_COL_RE_25: OnceLock<Regex> = OnceLock::new();
    let col_re = RE_COL_RE_25.get_or_init(|| Regex::new(r"(?s)^(\w+)\s*:\s*(\w+)\s*\(([^)]*)\)(.*)$").unwrap());
    static RE_ARG_NAME_RE_26: OnceLock<Regex> = OnceLock::new();
    let arg_name_re = RE_ARG_NAME_RE_26.get_or_init(|| Regex::new(r#"^['"`]([^'"`]+)['"`]"#).unwrap());
    static RE_REF_RE_27: OnceLock<Regex> = OnceLock::new();
    let ref_re = RE_REF_RE_27.get_or_init(|| Regex::new(r#"\.references\s*\(\s*\(\)\s*=>\s*(\w+)\.(\w+)(?:\s*,\s*\{([^}]*)\})?"#).unwrap());
    static RE_ON_DEL_RE_28: OnceLock<Regex> = OnceLock::new();
    let on_del_re = RE_ON_DEL_RE_28.get_or_init(|| Regex::new(r#"onDelete\s*:\s*['"`]([^'"`]+)['"`]"#).unwrap());

    for cap in tbl_re.captures_iter(raw) {
        let m = cap.get(0).unwrap();
        let var_name = cap[1].to_string();
        let fn_name = &cap[2];
        let table_name = cap[3].to_string();
        if dialect.is_none() {
            dialect = Some(match fn_name {
                "pgTable" => "postgresql",
                "mysqlTable" => "mysql",
                _ => "sqlite",
            }.to_string());
        }
        var_to_table.insert(var_name, table_name.clone());
        let open = m.end() - 1;
        let Some(close) = find_matching_delim(raw, open, '{', '}') else {
            continue;
        };
        let line = line_number_at(raw, m.start());
        let table = ensure_table(tables, &table_name, source_path, line);
        for entry in split_top_level_commas(&raw[open + 1..close]) {
            let Some(cc) = col_re.captures(&entry) else {
                continue;
            };
            let col_name = arg_name_re
                .captures(cc[3].trim())
                .map(|c| c[1].to_string())
                .unwrap_or_else(|| cc[1].to_string());
            let chain = &cc[4];
            let is_pk = chain.contains(".primaryKey(");
            let is_unique = chain.contains(".unique(");
            let is_not_null = chain.contains(".notNull(") || is_pk;
            table.columns.push(DbColumn {
                name: col_name.clone(),
                col_type: cc[2].to_string(),
                nullable: !is_not_null,
                primary_key: is_pk,
                unique: is_unique,
                default_value: None,
                pii_category: None,
                foreign_key: None,
            });
            if is_pk && !table.primary_key.contains(&col_name) {
                table.primary_key.push(col_name.clone());
            }
            if let Some(rc) = ref_re.captures(chain) {
                let on_del = rc.get(3).and_then(|o| on_del_re.captures(o.as_str())).map(|c| c[1].to_string());
                pending.push((table_name.clone(), col_name, rc[1].to_string(), rc[2].to_string(), on_del, is_unique, line));
            }
        }
    }

    for (from_t, from_c, to_var, to_c, on_del, uniq, line) in pending {
        let to_t = var_to_table.get(&to_var).cloned().unwrap_or(to_var);
        if let Some(t) = tables.get_mut(&from_t.to_lowercase()) {
            if let Some(col) = t.columns.iter_mut().find(|c| c.name == from_c) {
                col.foreign_key = Some(DbForeignKey {
                    table: to_t.clone(),
                    column: to_c.clone(),
                    on_delete: on_del.clone(),
                });
            }
        }
        add_relation_unique(
            relations,
            DbRelation {
                id: String::new(),
                name: None,
                from_table: from_t,
                from_columns: vec![from_c],
                to_table: to_t,
                to_columns: vec![to_c],
                cardinality: if uniq { "1:1" } else { "N:1" }.to_string(),
                on_delete: on_del,
                source_path: source_path.to_string(),
                line,
            },
        );
    }
    dialect
}

fn parse_mongoose_schema_body(
    body: &str,
    table_name: &str,
    source_path: &str,
    line: u32,
    tables: &mut HashMap<String, DbTable>,
    relations: &mut Vec<DbRelation>,
) {
    static RE_FIELD: OnceLock<Regex> = OnceLock::new();
    let field_re = RE_FIELD.get_or_init(|| Regex::new(r"(?s)^(\w+)\s*:\s*(.+)$").unwrap());
    static RE_REF: OnceLock<Regex> = OnceLock::new();
    let ref_re = RE_REF.get_or_init(|| Regex::new(r#"ref\s*:\s*['"`]([^'"`]+)['"`]"#).unwrap());
    static RE_TYPE: OnceLock<Regex> = OnceLock::new();
    let type_re = RE_TYPE.get_or_init(|| Regex::new(r"type\s*:\s*([^,\s\}]+)").unwrap());
    static RE_REQUIRED: OnceLock<Regex> = OnceLock::new();
    let req_re = RE_REQUIRED.get_or_init(|| Regex::new(r"required\s*:\s*(?:\[\s*)?true\b").unwrap());
    static RE_UNIQUE: OnceLock<Regex> = OnceLock::new();
    let uniq_re = RE_UNIQUE.get_or_init(|| Regex::new(r"unique\s*:\s*(?:\[\s*)?true\b").unwrap());

    let table = ensure_table(tables, table_name, source_path, line);
    if !table.columns.iter().any(|c| c.name == "_id") {
        table.columns.push(DbColumn {
            name: "_id".to_string(),
            col_type: "ObjectId".to_string(),
            nullable: false,
            primary_key: true,
            unique: true,
            default_value: None,
            pii_category: None,
            foreign_key: None,
        });
        table.primary_key.push("_id".to_string());
    }

    for entry in split_top_level_commas(body) {
        let Some(fc) = field_re.captures(&entry) else {
            continue;
        };
        let field = fc[1].to_string();
        let rhs = fc[2].trim();
        let is_array = rhs.starts_with('[') && rhs.ends_with(']');
        let inner = if is_array {
            rhs[1..rhs.len() - 1].trim()
        } else {
            rhs
        };
        let col_type = if let Some(c) = type_re.captures(inner) {
            let base = c[1]
                .replace("mongoose.Schema.Types.", "")
                .replace("mongoose.Types.", "")
                .replace("Schema.Types.", "");
            if is_array {
                format!("{base}[]")
            } else {
                base
            }
        } else if !inner.is_empty()
            && !inner.starts_with('{')
            && inner
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '.')
        {
            let base = inner
                .replace("mongoose.Schema.Types.", "")
                .replace("mongoose.Types.", "")
                .replace("Schema.Types.", "");
            if is_array {
                format!("{base}[]")
            } else {
                base
            }
        } else if is_array {
            "Mixed[]".to_string()
        } else {
            "Mixed".to_string()
        };
        let required = req_re.is_match(rhs);
        let unique = uniq_re.is_match(rhs);
        let fk = ref_re.captures(rhs).map(|rc| {
            let target = rc[1].to_string();
            add_relation_unique(
                relations,
                DbRelation {
                    id: String::new(),
                    name: None,
                    from_table: table.name.clone(),
                    from_columns: vec![field.clone()],
                    to_table: target.clone(),
                    to_columns: vec!["_id".to_string()],
                    cardinality: if unique { "1:1" } else { "N:1" }.to_string(),
                    on_delete: None,
                    source_path: source_path.to_string(),
                    line,
                },
            );
            DbForeignKey {
                table: target,
                column: "_id".to_string(),
                on_delete: None,
            }
        });
        if !table.columns.iter().any(|c| c.name == field) {
            table.columns.push(DbColumn {
                name: field,
                col_type,
                nullable: !required,
                primary_key: false,
                unique,
                default_value: None,
                pii_category: None,
                foreign_key: fk,
            });
        }
    }
}

pub fn parse_mongoose_content(
    raw: &str,
    source_path: &str,
    tables: &mut HashMap<String, DbTable>,
    relations: &mut Vec<DbRelation>,
) -> String {
    static RE_MODEL_RE_29: OnceLock<Regex> = OnceLock::new();
    let model_re = RE_MODEL_RE_29.get_or_init(|| {
        Regex::new(r#"(?:mongoose\.)?model\s*(?:<[^>]*>)?\s*\(\s*['"`]([^'"`]+)['"`]\s*,\s*(\w+)"#)
            .unwrap()
    });
    let mut var_to_model: HashMap<String, String> = HashMap::new();
    for cap in model_re.captures_iter(raw) {
        if &cap[2] != "new" {
            var_to_model.insert(cap[2].to_string(), cap[1].to_string());
        }
    }
    static RE_SCHEMA_RE_30: OnceLock<Regex> = OnceLock::new();
    let schema_re = RE_SCHEMA_RE_30.get_or_init(|| {
        Regex::new(r"(?:export\s+)?(?:const|let|var)\s+(\w+)\s*(?::\s*[^=]+?)?\s*=\s*(?:new\s+)?(?:mongoose\.)?Schema\s*(?:<[^>]*>)?\s*\(\s*\{")
            .unwrap()
    });
    static RE_INLINE_MODEL_SCHEMA: OnceLock<Regex> = OnceLock::new();
    let inline_re = RE_INLINE_MODEL_SCHEMA.get_or_init(|| {
        Regex::new(r#"(?:mongoose\.)?model\s*(?:<[^>]*>)?\s*\(\s*['"`]([^'"`]+)['"`]\s*,\s*(?:new\s+)?(?:mongoose\.)?Schema\s*(?:<[^>]*>)?\s*\(\s*\{"#)
            .unwrap()
    });

    for cap in schema_re.captures_iter(raw) {
        let m = cap.get(0).unwrap();
        let var_name = &cap[1];
        let table_name = var_to_model
            .get(var_name)
            .cloned()
            .unwrap_or_else(|| var_name.trim_end_matches("Schema").trim_end_matches("schema").to_string());
        let open = m.end() - 1;
        let Some(close) = find_matching_delim(raw, open, '{', '}') else {
            continue;
        };
        let line = line_number_at(raw, m.start());
        parse_mongoose_schema_body(&raw[open + 1..close], &table_name, source_path, line, tables, relations);
    }

    for cap in inline_re.captures_iter(raw) {
        let m = cap.get(0).unwrap();
        let table_name = cap[1].to_string();
        let open = m.end() - 1;
        let Some(close) = find_matching_delim(raw, open, '{', '}') else {
            continue;
        };
        let line = line_number_at(raw, m.start());
        parse_mongoose_schema_body(&raw[open + 1..close], &table_name, source_path, line, tables, relations);
    }
    "mongodb".to_string()
}

pub fn collect_drizzle_var_table_map(raw: &str, map: &mut HashMap<String, String>) {
    static RE_DRZ_MAP: OnceLock<Regex> = OnceLock::new();
    let tbl_re = RE_DRZ_MAP.get_or_init(|| {
        Regex::new(r#"(?:export\s+)?(?:const|let)\s+(\w+)\s*=\s*(?:pgTable|mysqlTable|sqliteTable)\s*\(\s*['"`]([^'"`]+)['"`]"#).unwrap()
    });
    for cap in tbl_re.captures_iter(raw) {
        map.entry(cap[1].to_string()).or_insert_with(|| cap[2].to_string());
    }
}

pub fn collect_typeorm_class_table_map(raw: &str, map: &mut HashMap<String, String>) {
    static RE_TO_ENT: OnceLock<Regex> = OnceLock::new();
    static RE_TO_NAME: OnceLock<Regex> = OnceLock::new();
    let ent_re = RE_TO_ENT.get_or_init(|| {
        Regex::new(r"@Entity\s*\(([^)]*)\)\s*(?:export\s+)?class\s+(\w+)").unwrap()
    });
    let name_re = RE_TO_NAME.get_or_init(|| Regex::new(r#"['"`]([^'"`]+)['"`]"#).unwrap());
    for cap in ent_re.captures_iter(raw) {
        let cls = cap[2].to_string();
        let tbl = name_re
            .captures(&cap[1])
            .map(|c| c[1].to_string())
            .unwrap_or_else(|| cls.clone());
        map.entry(cls).or_insert(tbl);
    }
}

/// Rewrites JS/TS variable or class names left in `to_table` after per-file parsing
/// to their real SQL table names discovered across all workspace Drizzle/TypeORM files.
pub fn resolve_cross_file_orm_relations(
    tables: &mut HashMap<String, DbTable>,
    relations: &mut [DbRelation],
    drizzle_vars: &HashMap<String, String>,
    typeorm_classes: &HashMap<String, String>,
) {
    let remap = |name: &str| -> Option<String> {
        if let Some(t) = drizzle_vars.get(name) {
            if t != name {
                return Some(t.clone());
            }
        }
        if let Some(t) = typeorm_classes.get(name) {
            if t != name {
                return Some(t.clone());
            }
        }
        None
    };

    for rel in relations.iter_mut() {
        if let Some(resolved) = remap(&rel.to_table) {
            rel.to_table = resolved;
        }
    }
    for tbl in tables.values_mut() {
        for col in &mut tbl.columns {
            if let Some(ref mut fk) = col.foreign_key {
                if let Some(resolved) = remap(&fk.table) {
                    fk.table = resolved;
                }
            }
        }
    }
}

pub fn parse_typeorm_content(
    raw: &str,
    source_path: &str,
    tables: &mut HashMap<String, DbTable>,
    relations: &mut Vec<DbRelation>,
) {
    static RE_ENT: OnceLock<Regex> = OnceLock::new();
    static RE_NAME: OnceLock<Regex> = OnceLock::new();
    static RE_PROP: OnceLock<Regex> = OnceLock::new();
    static RE_REL: OnceLock<Regex> = OnceLock::new();
    static RE_JOIN_COL: OnceLock<Regex> = OnceLock::new();

    let ent_re = RE_ENT.get_or_init(|| Regex::new(r"@Entity\s*\(([^)]*)\)\s*(?:export\s+)?class\s+(\w+)").unwrap());
    let name_re = RE_NAME.get_or_init(|| Regex::new(r#"['"`]([^'"`]+)['"`]"#).unwrap());
    let prop_re = RE_PROP.get_or_init(|| Regex::new(r"((?:@[A-Za-z]\w*(?:\((?:[^()]|\([^)]*\))*\))?\s*)+)(\w+)\s*[!?]?\s*:\s*([^;=\n]+)").unwrap());
    let rel_re = RE_REL.get_or_init(|| Regex::new(r"@(ManyToOne|OneToOne)\s*\(\s*\(\)\s*=>\s*(\w+)").unwrap());
    let join_col_re = RE_JOIN_COL.get_or_init(|| Regex::new(r#"@JoinColumn\s*\(\s*\{[^}]*name\s*:\s*['"`]([^'"`]+)['"`]"#).unwrap());

    for cap in ent_re.captures_iter(raw) {
        let m = cap.get(0).unwrap();
        let table_name = name_re.captures(&cap[1]).map(|c| c[1].to_string()).unwrap_or_else(|| cap[2].to_string());
        let Some(open_rel) = raw[m.end()..].find('{') else {
            continue;
        };
        let open = m.end() + open_rel;
        let Some(close) = find_matching_delim(raw, open, '{', '}') else {
            continue;
        };
        let line = line_number_at(raw, m.start());
        let table = ensure_table(tables, &table_name, source_path, line);
        for pc in prop_re.captures_iter(&raw[open + 1..close]) {
            let dec = &pc[1];
            let field = pc[2].to_string();
            let ftype = pc[3].trim().to_string();
            let is_pk = dec.contains("@PrimaryGeneratedColumn") || dec.contains("@PrimaryColumn");
            let is_uniq = dec.contains("unique: true") || dec.contains("@OneToOne");
            let is_null = dec.contains("nullable: true");
            if let Some(rc) = rel_re.captures(dec) {
                let target = rc[2].to_string();
                let one_to_one = &rc[1] == "OneToOne";
                let fk_col_name = join_col_re
                    .captures(dec)
                    .map(|jc| jc[1].to_string())
                    .unwrap_or_else(|| field.clone());
                table.columns.push(DbColumn {
                    name: fk_col_name.clone(),
                    col_type: ftype,
                    nullable: is_null && !is_pk,
                    primary_key: is_pk,
                    unique: is_uniq,
                    default_value: None,
                    pii_category: None,
                    foreign_key: Some(DbForeignKey { table: target.clone(), column: "id".to_string(), on_delete: None }),
                });
                if is_pk && !table.primary_key.contains(&fk_col_name) {
                    table.primary_key.push(fk_col_name.clone());
                }
                add_relation_unique(
                    relations,
                    DbRelation {
                        id: String::new(),
                        name: None,
                        from_table: table.name.clone(),
                        from_columns: vec![fk_col_name],
                        to_table: target,
                        to_columns: vec!["id".to_string()],
                        cardinality: if one_to_one { "1:1" } else { "N:1" }.to_string(),
                        on_delete: None,
                        source_path: source_path.to_string(),
                        line,
                    },
                );
                continue;
            }
            if dec.contains("@OneToMany") || dec.contains("@ManyToMany") {
                continue;
            }
            if !is_pk && !dec.contains("@Column") {
                continue;
            }
            table.columns.push(DbColumn {
                name: field.clone(),
                col_type: ftype,
                nullable: is_null && !is_pk,
                primary_key: is_pk,
                unique: is_uniq,
                default_value: None,
                pii_category: None,
                foreign_key: None,
            });
            if is_pk && !table.primary_key.contains(&field) {
                table.primary_key.push(field);
            }
        }
    }
}

pub fn parse_sqlalchemy_content(
    raw: &str,
    source_path: &str,
    tables: &mut HashMap<String, DbTable>,
    relations: &mut Vec<DbRelation>,
) {
    let lines: Vec<&str> = raw.lines().collect();
    static RE_CLS_RE_34: OnceLock<Regex> = OnceLock::new();
    let cls_re = RE_CLS_RE_34.get_or_init(|| Regex::new(r"^class\s+(\w+)\s*\(([^)]*)\)\s*:").unwrap());
    static RE_TN_RE_35: OnceLock<Regex> = OnceLock::new();
    let tn_re = RE_TN_RE_35.get_or_init(|| Regex::new(r#"__tablename__\s*=\s*['"]([^'"]+)['"]"#).unwrap());
    static RE_COL_RE_36: OnceLock<Regex> = OnceLock::new();
    let col_re = RE_COL_RE_36.get_or_init(|| Regex::new(r"^\s+(\w+)\s*(?::\s*([^=]+?))?\s*=\s*(?:mapped_column|Column)\s*\((.*)\)").unwrap());
    static RE_FK_RE_37: OnceLock<Regex> = OnceLock::new();
    let fk_re = RE_FK_RE_37.get_or_init(|| Regex::new(r#"ForeignKey\s*\(\s*['"]([^'".]+)\.([^'"]+)['"]"#).unwrap());
    static RE_TYPE_RE_38: OnceLock<Regex> = OnceLock::new();
    let type_re = RE_TYPE_RE_38.get_or_init(|| Regex::new(r"^([A-Z]\w*(?:\([^)]*\))?)").unwrap());

    for (i, ln) in lines.iter().enumerate() {
        let Some(cc) = cls_re.captures(ln) else {
            continue;
        };
        let mut table_name = cc[1].to_string();
        let start_line = (i + 1) as u32;
        let mut block = Vec::new();
        for (j, bl) in lines.iter().enumerate().skip(i + 1) {
            if !bl.trim().is_empty() && !bl.starts_with(char::is_whitespace) {
                break;
            }
            if let Some(tn) = tn_re.captures(bl) {
                table_name = tn[1].to_string();
            }
            block.push((*bl, (j + 1) as u32));
        }
        if !block.iter().any(|(b, _)| b.contains("Column") || b.contains("mapped_column") || b.contains("__tablename__")) {
            continue;
        }
        let table = ensure_table(tables, &table_name, source_path, start_line);
        for (bl, lno) in block {
            let Some(cm) = col_re.captures(bl) else {
                continue;
            };
            let col_name = cm[1].to_string();
            let args = &cm[3];
            let col_type = type_re
                .captures(args.trim())
                .map(|t| t[1].to_string())
                .unwrap_or_else(|| "unknown".to_string());
            let is_pk = args.contains("primary_key=True") || args.contains("primary_key = True");
            let is_uniq = args.contains("unique=True") || args.contains("unique = True");
            let is_null = !is_pk && !args.contains("nullable=False") && !args.contains("nullable = False");
            let fk = fk_re.captures(args).map(|fc| {
                add_relation_unique(
                    relations,
                    DbRelation {
                        id: String::new(),
                        name: None,
                        from_table: table.name.clone(),
                        from_columns: vec![col_name.clone()],
                        to_table: fc[1].to_string(),
                        to_columns: vec![fc[2].to_string()],
                        cardinality: if is_uniq { "1:1" } else { "N:1" }.to_string(),
                        on_delete: None,
                        source_path: source_path.to_string(),
                        line: lno,
                    },
                );
                DbForeignKey { table: fc[1].to_string(), column: fc[2].to_string(), on_delete: None }
            });
            table.columns.push(DbColumn {
                name: col_name.clone(),
                col_type,
                nullable: is_null,
                primary_key: is_pk,
                unique: is_uniq,
                default_value: None,
                pii_category: None,
                foreign_key: fk,
            });
            if is_pk && !table.primary_key.contains(&col_name) {
                table.primary_key.push(col_name);
            }
        }
    }
}

pub fn parse_django_content(
    raw: &str,
    source_path: &str,
    tables: &mut HashMap<String, DbTable>,
    relations: &mut Vec<DbRelation>,
) {
    let lines: Vec<&str> = raw.lines().collect();
    static RE_CLS_RE_39: OnceLock<Regex> = OnceLock::new();
    let cls_re = RE_CLS_RE_39.get_or_init(|| Regex::new(r"^class\s+(\w+)\s*\([^)]*models\.Model[^)]*\)\s*:").unwrap());
    static RE_FIELD_RE_40: OnceLock<Regex> = OnceLock::new();
    let field_re = RE_FIELD_RE_40.get_or_init(|| Regex::new(r"^\s+(\w+)\s*=\s*models\.(\w+)\s*\((.*)\)").unwrap());
    static RE_TARGET_RE_41: OnceLock<Regex> = OnceLock::new();
    let target_re = RE_TARGET_RE_41.get_or_init(|| Regex::new(r#"^\s*['"]?(\w+)['"]?"#).unwrap());

    for (i, ln) in lines.iter().enumerate() {
        let Some(cc) = cls_re.captures(ln) else {
            continue;
        };
        let table = ensure_table(tables, &cc[1], source_path, (i + 1) as u32);
        if !table.columns.iter().any(|c| c.name == "id") {
            table.columns.push(DbColumn {
                name: "id".to_string(),
                col_type: "AutoField".to_string(),
                nullable: false,
                primary_key: true,
                unique: true,
                default_value: None,
                pii_category: None,
                foreign_key: None,
            });
            table.primary_key.push("id".to_string());
        }
        for (j, bl) in lines.iter().enumerate().skip(i + 1) {
            if !bl.trim().is_empty() && !bl.starts_with(char::is_whitespace) {
                break;
            }
            let Some(fm) = field_re.captures(bl) else {
                continue;
            };
            let col = fm[1].to_string();
            let ftype = &fm[2];
            let args = &fm[3];
            if ftype == "ManyToManyField" {
                continue;
            }
            let is_pk = args.contains("primary_key=True") || ftype == "AutoField" || ftype == "BigAutoField";
            let is_uniq = args.contains("unique=True") || ftype == "OneToOneField";
            let is_null = args.contains("null=True");
            if ftype == "ForeignKey" || ftype == "OneToOneField" {
                if let Some(tc) = target_re.captures(args) {
                    let target = tc[1].to_string();
                    add_relation_unique(
                        relations,
                        DbRelation {
                            id: String::new(),
                            name: None,
                            from_table: table.name.clone(),
                            from_columns: vec![col.clone()],
                            to_table: target.clone(),
                            to_columns: vec!["id".to_string()],
                            cardinality: if ftype == "OneToOneField" { "1:1" } else { "N:1" }.to_string(),
                            on_delete: None,
                            source_path: source_path.to_string(),
                            line: (j + 1) as u32,
                        },
                    );
                    table.columns.push(DbColumn {
                        name: col,
                        col_type: ftype.to_string(),
                        nullable: is_null,
                        primary_key: is_pk,
                        unique: is_uniq,
                        default_value: None,
                        pii_category: None,
                        foreign_key: Some(DbForeignKey { table: target, column: "id".to_string(), on_delete: None }),
                    });
                }
                continue;
            }
            table.columns.push(DbColumn {
                name: col.clone(),
                col_type: ftype.to_string(),
                nullable: is_null,
                primary_key: is_pk,
                unique: is_uniq,
                default_value: None,
                pii_category: None,
                foreign_key: None,
            });
            if is_pk && !table.primary_key.contains(&col) {
                table.primary_key.push(col);
            }
        }
    }
}

pub fn parse_diesel_content(
    raw: &str,
    source_path: &str,
    tables: &mut HashMap<String, DbTable>,
    relations: &mut Vec<DbRelation>,
) {
    static RE_TBL_RE_42: OnceLock<Regex> = OnceLock::new();
    let tbl_re = RE_TBL_RE_42.get_or_init(|| Regex::new(r"(?s)(?:diesel::)?table!\s*\{(.*?)\}\s*\}").unwrap());
    static RE_HDR_RE_43: OnceLock<Regex> = OnceLock::new();
    let hdr_re = RE_HDR_RE_43.get_or_init(|| Regex::new(r"(?s)([\w.]+)\s*\(([^)]+)\)\s*\{(.*)").unwrap());
    static RE_COL_RE_44: OnceLock<Regex> = OnceLock::new();
    let col_re = RE_COL_RE_44.get_or_init(|| Regex::new(r"(?m)^\s*(\w+)\s*->\s*([^,\n]+)").unwrap());
    for cap in tbl_re.captures_iter(raw) {
        let Some(hc) = hdr_re.captures(cap[1].trim()) else {
            continue;
        };
        let tname = unquote_ident(&hc[1]);
        let pks: Vec<String> = hc[2].split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
        let line = line_number_at(raw, cap.get(0).unwrap().start());
        let table = ensure_table(tables, &tname, source_path, line);
        table.primary_key = pks.clone();
        for cc in col_re.captures_iter(&hc[3]) {
            let cname = cc[1].to_string();
            let ctype = cc[2].trim().to_string();
            let is_pk = pks.contains(&cname);
            table.columns.push(DbColumn {
                name: cname,
                nullable: ctype.starts_with("Nullable<") && !is_pk,
                col_type: ctype,
                primary_key: is_pk,
                unique: false,
                default_value: None,
                pii_category: None,
                foreign_key: None,
            });
        }
    }
    static RE_JOIN_RE_45: OnceLock<Regex> = OnceLock::new();
    let join_re = RE_JOIN_RE_45.get_or_init(|| Regex::new(r"joinable!\s*\(\s*(\w+)\s*->\s*(\w+)\s*\(\s*(\w+)\s*\)\s*\)").unwrap());
    for cap in join_re.captures_iter(raw) {
        add_relation_unique(
            relations,
            DbRelation {
                id: String::new(),
                name: None,
                from_table: cap[1].to_string(),
                from_columns: vec![cap[3].to_string()],
                to_table: cap[2].to_string(),
                to_columns: vec!["id".to_string()],
                cardinality: "N:1".to_string(),
                on_delete: None,
                source_path: source_path.to_string(),
                line: line_number_at(raw, cap.get(0).unwrap().start()),
            },
        );
    }
}

pub fn parse_gorm_content(
    raw: &str,
    source_path: &str,
    tables: &mut HashMap<String, DbTable>,
    relations: &mut Vec<DbRelation>,
) {
    static RE_STRUCT_RE_46: OnceLock<Regex> = OnceLock::new();
    let struct_re = RE_STRUCT_RE_46.get_or_init(|| Regex::new(r"(?s)type\s+(\w+)\s+struct\s*\{(.*?)\n\}").unwrap());
    static RE_FIELD_RE_47: OnceLock<Regex> = OnceLock::new();
    let field_re = RE_FIELD_RE_47.get_or_init(|| Regex::new(r#"(?m)^\s+(\w+)\s+([^\s`]+)\s+`[^`]*gorm:"([^"]*)""#).unwrap());
    static RE_COL_TAG_RE_48: OnceLock<Regex> = OnceLock::new();
    let col_tag_re = RE_COL_TAG_RE_48.get_or_init(|| Regex::new(r"column:([\w]+)").unwrap());
    static RE_FK_TAG_RE_49: OnceLock<Regex> = OnceLock::new();
    let fk_tag_re = RE_FK_TAG_RE_49.get_or_init(|| Regex::new(r"(?i)foreignKey:([\w]+)").unwrap());
    for cap in struct_re.captures_iter(raw) {
        let body = &cap[2];
        if !body.contains("gorm:\"") {
            continue;
        }
        let line = line_number_at(raw, cap.get(0).unwrap().start());
        let table = ensure_table(tables, &cap[1], source_path, line);
        for fc in field_re.captures_iter(body) {
            let tag = &fc[3];
            let col = col_tag_re.captures(tag).map(|c| c[1].to_string()).unwrap_or_else(|| fc[1].to_string());
            let go_type = &fc[2];
            let is_pk = tag.to_lowercase().contains("primarykey");
            let is_uniq = tag.to_lowercase().contains("unique");
            let is_null = go_type.starts_with('*') && !tag.to_lowercase().contains("not null") && !is_pk;
            let base_type = go_type.trim_start_matches("[]").trim_start_matches('*');
            let is_assoc = fk_tag_re.is_match(tag)
                && base_type.starts_with(|c: char| c.is_ascii_uppercase())
                && !matches!(base_type, "Time");
            if !is_assoc {
                table.columns.push(DbColumn {
                    name: col.clone(),
                    col_type: go_type.trim_start_matches('*').to_string(),
                    nullable: is_null,
                    primary_key: is_pk,
                    unique: is_uniq,
                    default_value: None,
                    pii_category: None,
                    foreign_key: None,
                });
                if is_pk && !table.primary_key.contains(&col) {
                    table.primary_key.push(col);
                }
            }
            if let Some(fk) = fk_tag_re.captures(tag) {
                let target = base_type;
                if target.starts_with(|c: char| c.is_ascii_uppercase()) {
                    add_relation_unique(
                        relations,
                        DbRelation {
                            id: String::new(),
                            name: None,
                            from_table: if go_type.starts_with("[]") {
                                target.to_string()
                            } else {
                                table.name.clone()
                            },
                            from_columns: vec![fk[1].to_string()],
                            to_table: if go_type.starts_with("[]") {
                                table.name.clone()
                            } else {
                                target.to_string()
                            },
                            to_columns: vec!["id".to_string()],
                            cardinality: "N:1".to_string(),
                            on_delete: None,
                            source_path: source_path.to_string(),
                            line,
                        },
                    );
                }
            }
        }
    }
}

pub fn parse_sequelize_content(
    raw: &str,
    source_path: &str,
    tables: &mut HashMap<String, DbTable>,
    relations: &mut Vec<DbRelation>,
) {
    static RE_DEF_RE_50: OnceLock<Regex> = OnceLock::new();
    let def_re = RE_DEF_RE_50.get_or_init(|| Regex::new(r#"(?:sequelize\.define|(\w+)\.init)\s*\(\s*(?:['"`]([^'"`]+)['"`]\s*,\s*)?\{"#).unwrap());
    static RE_FIELD_RE_51: OnceLock<Regex> = OnceLock::new();
    let field_re = RE_FIELD_RE_51.get_or_init(|| Regex::new(r"(?s)^(\w+)\s*:\s*(.+)$").unwrap());
    static RE_TYPE_RE_52: OnceLock<Regex> = OnceLock::new();
    let type_re = RE_TYPE_RE_52.get_or_init(|| Regex::new(r"(?:DataTypes|Sequelize)\.([A-Z0-9_]+)").unwrap());
    static RE_REF_RE_53: OnceLock<Regex> = OnceLock::new();
    let ref_re = RE_REF_RE_53.get_or_init(|| Regex::new(r#"references\s*:\s*\{[^}]*model\s*:\s*['"`]?(\w+)['"`]?[^}]*(?:key\s*:\s*['"`]?(\w+)['"`]?)?"#).unwrap());

    for cap in def_re.captures_iter(raw) {
        let m = cap.get(0).unwrap();
        let table_name = cap
            .get(2)
            .or_else(|| cap.get(1))
            .map(|x| x.as_str().to_string())
            .unwrap_or_default();
        if table_name.is_empty() {
            continue;
        }
        let open = m.end() - 1;
        let Some(close) = find_matching_delim(raw, open, '{', '}') else {
            continue;
        };
        let line = line_number_at(raw, m.start());
        let table = ensure_table(tables, &table_name, source_path, line);
        for entry in split_top_level_commas(&raw[open + 1..close]) {
            let Some(fc) = field_re.captures(&entry) else {
                continue;
            };
            let col_name = fc[1].to_string();
            let rhs = fc[2].trim();
            let col_type = type_re.captures(rhs).map(|c| c[1].to_string()).unwrap_or_else(|| "unknown".to_string());
            let is_pk = rhs.contains("primaryKey: true") || rhs.contains("primaryKey:true");
            let is_uniq = rhs.contains("unique: true") || rhs.contains("unique:true");
            let allow_null = !is_pk && !rhs.contains("allowNull: false") && !rhs.contains("allowNull:false");
            let fk = ref_re.captures(rhs).map(|rc| {
                let target = rc[1].to_string();
                let target_col = rc.get(2).map(|x| x.as_str().to_string()).unwrap_or_else(|| "id".to_string());
                add_relation_unique(
                    relations,
                    DbRelation {
                        id: String::new(),
                        name: None,
                        from_table: table.name.clone(),
                        from_columns: vec![col_name.clone()],
                        to_table: target.clone(),
                        to_columns: vec![target_col.clone()],
                        cardinality: if is_uniq { "1:1" } else { "N:1" }.to_string(),
                        on_delete: None,
                        source_path: source_path.to_string(),
                        line,
                    },
                );
                DbForeignKey { table: target, column: target_col, on_delete: None }
            });
            table.columns.push(DbColumn {
                name: col_name.clone(),
                col_type,
                nullable: allow_null,
                primary_key: is_pk,
                unique: is_uniq,
                default_value: None,
                pii_category: None,
                foreign_key: fk,
            });
            if is_pk && !table.primary_key.contains(&col_name) {
                table.primary_key.push(col_name);
            }
        }
    }
}

pub fn parse_activerecord_content(
    raw: &str,
    source_path: &str,
    tables: &mut HashMap<String, DbTable>,
    relations: &mut Vec<DbRelation>,
) {
    static RE_AR_HDR: OnceLock<Regex> = OnceLock::new();
    static RE_AR_FK: OnceLock<Regex> = OnceLock::new();
    static RE_AR_COL_OPT: OnceLock<Regex> = OnceLock::new();
    static RE_AR_OPEN_BLOCK: OnceLock<Regex> = OnceLock::new();
    let hdr_re = RE_AR_HDR.get_or_init(|| {
        Regex::new(r#"create_table\s+['":]([\w]+)['"]?.*\bdo\s*\|\s*(\w+)\s*\|"#).unwrap()
    });
    let fk_re = RE_AR_FK.get_or_init(|| {
        Regex::new(r#"(?m)add_foreign_key\s+['"]([\w]+)['"]\s*,\s*['"]([\w]+)['"](.*)$"#).unwrap()
    });
    let col_opt_re = RE_AR_COL_OPT.get_or_init(|| Regex::new(r#"column:\s*['"]([\w]+)['"]"#).unwrap());
    let open_block_re = RE_AR_OPEN_BLOCK.get_or_init(|| {
        Regex::new(r"^\s*(?:if|unless|case|begin|while|until|for)\b|\bdo(?:\s*\|[^|]*\|)?\s*$").unwrap()
    });

    // Extract `create_table ... do |t| ... end` using Ruby block depth instead of non-greedy regex
    let lines: Vec<&str> = raw.lines().collect();
    let mut blocks: Vec<(String, String, String, u32)> = Vec::new();
    let mut i = 0usize;
    while i < lines.len() {
        if let Some(cap) = hdr_re.captures(lines[i]) {
            let table_name = cap[1].to_string();
            let t_var = cap[2].to_string();
            let start_line = (i + 1) as u32;
            let mut depth = 1i32;
            let mut body_lines = Vec::new();
            i += 1;
            while i < lines.len() {
                let l = lines[i];
                let trimmed = l.trim();
                if !trimmed.starts_with('#') {
                    if trimmed == "end" || trimmed.starts_with("end ") || trimmed.starts_with("end#") {
                        depth -= 1;
                        if depth == 0 {
                            break;
                        }
                    } else if open_block_re.is_match(trimmed) {
                        depth += 1;
                    }
                }
                body_lines.push(l);
                i += 1;
            }
            blocks.push((table_name, t_var, body_lines.join("\n"), start_line));
        }
        i += 1;
    }

    for (table_name, t_var, body, line) in blocks {
        let table = ensure_table(tables, &table_name, source_path, line);
        if !table.columns.iter().any(|c| c.name == "id") {
            table.columns.push(DbColumn {
                name: "id".to_string(),
                col_type: "bigint".to_string(),
                nullable: false,
                primary_key: true,
                unique: true,
                default_value: None,
                pii_category: None,
                foreign_key: None,
            });
            table.primary_key.push("id".to_string());
        }
        let line_re = Regex::new(&format!(r#"(?m)^\s*{}\.(\w+)\s+['":]([\w]+)['"]?(.*)$"#, regex::escape(&t_var))).unwrap();
        for lc in line_re.captures_iter(&body) {
            let col_type = &lc[1];
            let col_name = &lc[2];
            let opts = lc.get(3).map(|x| x.as_str()).unwrap_or("");
            if col_type == "index" {
                continue;
            }
            let nullable = !opts.contains("null: false");
            if col_type == "references" || col_type == "belongs_to" {
                let fk_name = format!("{col_name}_id");
                let target = if col_name.ends_with('s') {
                    col_name.to_string()
                } else {
                    format!("{col_name}s")
                };
                table.columns.push(DbColumn {
                    name: fk_name.clone(),
                    col_type: "bigint".to_string(),
                    nullable,
                    primary_key: false,
                    unique: false,
                    default_value: None,
                    pii_category: None,
                    foreign_key: Some(DbForeignKey { table: target.clone(), column: "id".to_string(), on_delete: None }),
                });
                if opts.contains("foreign_key: true") {
                    add_relation_unique(
                        relations,
                        DbRelation {
                            id: String::new(),
                            name: None,
                            from_table: table.name.clone(),
                            from_columns: vec![fk_name],
                            to_table: target,
                            to_columns: vec!["id".to_string()],
                            cardinality: "N:1".to_string(),
                            on_delete: None,
                            source_path: source_path.to_string(),
                            line,
                        },
                    );
                }
                continue;
            }
            table.columns.push(DbColumn {
                name: col_name.to_string(),
                col_type: col_type.to_string(),
                nullable,
                primary_key: false,
                unique: false,
                default_value: None,
                pii_category: None,
                foreign_key: None,
            });
        }
    }

    for cap in fk_re.captures_iter(raw) {
        let from_t = cap[1].to_string();
        let to_t = cap[2].to_string();
        let col = col_opt_re
            .captures(&cap[3])
            .map(|c| c[1].to_string())
            .unwrap_or_else(|| format!("{}_id", to_t.trim_end_matches('s')));
        add_relation_unique(
            relations,
            DbRelation {
                id: String::new(),
                name: None,
                from_table: from_t,
                from_columns: vec![col],
                to_table: to_t,
                to_columns: vec!["id".to_string()],
                cardinality: "N:1".to_string(),
                on_delete: None,
                source_path: source_path.to_string(),
                line: line_number_at(raw, cap.get(0).unwrap().start()),
            },
        );
    }
}
