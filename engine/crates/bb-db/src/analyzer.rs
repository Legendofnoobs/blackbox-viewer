use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use bb_protocol::{
    DbColumn, DbDiagnostic, DbHealthPenalty, DbRelation, DbSourceFile, DbTable,
};
use regex::Regex;

fn re_block_comment() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?s)/\*.*?\*/").unwrap())
}

fn re_line_comment() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?m)--[^\n]*").unwrap())
}

fn re_add_not_null() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"(?i)ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(["'`\w.]+)\s+ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(["'`\w]+)\s+([^;,\n]+)"#).unwrap())
}

fn re_not_null() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)\bNOT\s+NULL\b").unwrap())
}

fn re_create_table() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"(?i)CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(["'`\w.]+)"#).unwrap())
}

fn re_create_index() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"(?i)CREATE\s+(UNIQUE\s+)?INDEX\s+(CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(["'`\w.]+)\s+ON\s+(["'`\w.]+)"#).unwrap())
}

fn re_alter_type() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"(?i)ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(["'`\w.]+)\s+ALTER\s+(?:COLUMN\s+)?(["'`\w]+)\s+(?:SET\s+DATA\s+)?TYPE\s+([^;,\n]+)"#).unwrap())
}

fn re_drop_table() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"(?i)DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(["'`\w.]+)"#).unwrap())
}

fn re_drop_col() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"(?i)ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(["'`\w.]+)\s+DROP\s+(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?(["'`\w]+)"#).unwrap())
}

pub fn detect_pii_category(column_name: &str) -> Option<&'static str> {
    let lower = column_name.to_lowercase();
    let tokens: Vec<&str> = lower.split('_').filter(|t| !t.is_empty()).collect();
    if matches!(lower.as_str(), "email" | "e_mail") || tokens.contains(&"email") {
        return Some("email");
    }
    if ["password", "passwd", "secret", "apikey", "api_key", "accesstoken", "access_token", "refreshtoken", "refresh_token", "privatekey", "private_key"]
        .iter()
        .any(|p| lower.contains(p))
        || tokens.contains(&"pwd")
    {
        return Some("credential");
    }
    if ["ssn", "social_security", "national_id", "tax_id", "passport"]
        .iter()
        .any(|p| lower.contains(p))
    {
        return Some("gov-id");
    }
    if ["credit_card", "creditcard", "card_number", "cvv", "iban", "routing_number", "bank_account"]
        .iter()
        .any(|p| lower.contains(p))
    {
        return Some("financial");
    }
    if ["phone", "cell_phone"].iter().any(|p| lower.contains(p))
        || (tokens.contains(&"mobile") && !tokens.contains(&"is") && !tokens.contains(&"app") && !tokens.contains(&"version"))
    {
        return Some("phone");
    }
    if ["ip_address", "ipaddress", "last_ip", "client_ip"].iter().any(|p| lower.contains(p)) {
        return Some("ip");
    }
    if ["date_of_birth", "birth_date"].iter().any(|p| lower == *p || lower.contains(p))
        || tokens.contains(&"dob")
    {
        return Some("dob");
    }
    if ["street_address", "home_address", "postal_code", "zip_code"].iter().any(|p| lower.contains(p)) {
        return Some("address");
    }
    None
}

fn is_tenant_col(name: &str) -> bool {
    matches!(
        name.to_lowercase().as_str(),
        "tenant_id" | "tenantid" | "org_id" | "orgid" | "organization_id" | "organizationid" | "workspace_id" | "workspaceid" | "account_id" | "accountid"
    )
}

fn is_snake_case(name: &str) -> bool {
    name.contains('_') && name == name.to_lowercase()
}

fn is_camel_case(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_lowercase())
        && name.chars().all(|c| c.is_ascii_alphanumeric())
        && name.chars().any(|c| c.is_ascii_uppercase())
}

fn is_index_covering_prefix(table: &DbTable, cols: &[String]) -> bool {
    if cols.is_empty() {
        return true;
    }
    let lower_cols: Vec<String> = cols.iter().map(|c| c.to_lowercase()).collect();
    let pk_lower: Vec<String> = table.primary_key.iter().map(|c| c.to_lowercase()).collect();
    if pk_lower.len() >= lower_cols.len() && lower_cols.iter().enumerate().all(|(i, c)| pk_lower[i] == *c) {
        return true;
    }
    table.indexes.iter().any(|idx| {
        let idx_lower: Vec<String> = idx.columns.iter().map(|c| c.to_lowercase()).collect();
        idx_lower.len() >= lower_cols.len() && lower_cols.iter().enumerate().all(|(i, c)| idx_lower[i] == *c)
    })
}

fn detect_cascade_chains(relations: &[DbRelation]) -> HashSet<String> {
    let mut cascade_out: HashMap<String, Vec<String>> = HashMap::new();
    for r in relations {
        if r.from_table != r.to_table {
            if let Some(ref od) = r.on_delete {
                if od.to_uppercase().contains("CASCADE") {
                    cascade_out.entry(r.to_table.clone()).or_default().push(r.from_table.clone());
                }
            }
        }
    }

    fn dfs(table: &str, depth: usize, seen: &mut HashSet<String>, map: &HashMap<String, Vec<String>>) -> usize {
        if seen.contains(table) || depth > 6 {
            return depth;
        }
        seen.insert(table.to_string());
        let mut max_d = depth;
        if let Some(children) = map.get(table) {
            for child in children {
                let mut branch = seen.clone();
                let d = dfs(child, depth + 1, &mut branch, map);
                if d > max_d {
                    max_d = d;
                }
            }
        }
        max_d
    }

    let mut risky = HashSet::new();
    for tbl in cascade_out.keys() {
        let mut seen = HashSet::new();
        if dfs(tbl, 0, &mut seen, &cascade_out) >= 2 {
            risky.insert(tbl.clone());
        }
    }
    risky
}

fn line_number_at(text: &str, byte_idx: usize) -> u32 {
    text[..byte_idx.min(text.len())].bytes().filter(|&b| b == b'\n').count() as u32 + 1
}

pub fn lint_sql_migration(raw_sql: &str, source_path: &str, dialect: Option<&str>) -> (Vec<DbDiagnostic>, String) {
    let mut diagnostics = Vec::new();
    let mut rollback: Vec<String> = Vec::new();
    let is_postgres = matches!(dialect, None | Some("postgresql") | Some("postgres") | Some("sql"));

    let without_block = re_block_comment().replace_all(raw_sql, |caps: &regex::Captures| {
        caps[0].chars().map(|c| if c == '\n' { '\n' } else { ' ' }).collect::<String>()
    });
    let cleaned = re_line_comment().replace_all(&without_block, |caps: &regex::Captures| {
        " ".repeat(caps[0].len())
    });

    for cap in re_add_not_null().captures_iter(&cleaned) {
        let m = cap.get(0).unwrap();
        let tbl = cap[1].trim_matches(|c| matches!(c, '"' | '\'' | '`'));
        let col = cap[2].trim_matches(|c| matches!(c, '"' | '\'' | '`'));
        if matches!(
            col.to_ascii_uppercase().as_str(),
            "CONSTRAINT" | "PRIMARY" | "FOREIGN" | "UNIQUE" | "CHECK" | "INDEX" | "KEY"
        ) {
            continue;
        }
        let rest = &cap[3];
        let upper = rest.to_uppercase();
        if upper.contains("NOT NULL") && !upper.contains("DEFAULT") {
            let line = line_number_at(&cleaned, m.start());
            diagnostics.push(DbDiagnostic {
                id: format!("add-not-null:{source_path}:{line}:{tbl}.{col}"),
                kind: "add-not-null-no-default".to_string(),
                severity: "error".to_string(),
                table: tbl.split('.').last().map(String::from),
                column: Some(col.to_string()),
                source_path: source_path.to_string(),
                line,
                message: format!("Adding NOT NULL column \"{col}\" to \"{tbl}\" without a DEFAULT will fail on non-empty tables or rewrite the table."),
                fix_sql: Some(format!("ALTER TABLE {tbl} ADD COLUMN {col} {};", re_not_null().replace_all(rest, "").trim())),
            });
        }
        rollback.insert(0, format!("ALTER TABLE {tbl} DROP COLUMN IF EXISTS {col};"));
    }

    for cap in re_create_table().captures_iter(&cleaned) {
        let tbl = cap[1].trim_matches(|c| matches!(c, '"' | '\'' | '`'));
        rollback.insert(0, format!("DROP TABLE IF EXISTS {tbl};"));
    }

    for cap in re_create_index().captures_iter(&cleaned) {
        let is_unique = cap.get(1).is_some();
        let is_concurrent = cap.get(2).is_some();
        let idx_name = cap[3].trim_matches(|c| matches!(c, '"' | '\'' | '`'));
        let tbl = cap[4].trim_matches(|c| matches!(c, '"' | '\'' | '`'));
        if is_postgres && !is_concurrent {
            let line = line_number_at(&cleaned, cap.get(0).unwrap().start());
            let uniq = if is_unique { "UNIQUE " } else { "" };
            diagnostics.push(DbDiagnostic {
                id: format!("idx-non-concurrent:{source_path}:{line}:{idx_name}"),
                kind: "index-not-concurrent".to_string(),
                severity: "warning".to_string(),
                table: tbl.split('.').last().map(String::from),
                column: None,
                source_path: source_path.to_string(),
                line,
                message: format!("CREATE {uniq}INDEX \"{idx_name}\" without CONCURRENTLY locks writes on \"{tbl}\" in PostgreSQL."),
                fix_sql: Some(format!("CREATE {uniq}INDEX CONCURRENTLY IF NOT EXISTS {idx_name} ON {tbl} (...);")),
            });
        }
        rollback.insert(0, format!("DROP INDEX IF EXISTS {idx_name};"));
    }

    for cap in re_alter_type().captures_iter(&cleaned) {
        let tbl = cap[1].trim_matches(|c| matches!(c, '"' | '\'' | '`'));
        let col = cap[2].trim_matches(|c| matches!(c, '"' | '\'' | '`'));
        let line = line_number_at(&cleaned, cap.get(0).unwrap().start());
        diagnostics.push(DbDiagnostic {
            id: format!("alter-type:{source_path}:{line}:{tbl}.{col}"),
            kind: "alter-column-type".to_string(),
            severity: "warning".to_string(),
            table: tbl.split('.').last().map(String::from),
            column: Some(col.to_string()),
            source_path: source_path.to_string(),
            line,
            message: format!("Changing type of \"{tbl}.{col}\" acquires an exclusive lock and may rewrite the table."),
            fix_sql: None,
        });
    }

    for cap in re_drop_table().captures_iter(&cleaned) {
        let tbl = cap[1].trim_matches(|c| matches!(c, '"' | '\'' | '`'));
        let line = line_number_at(&cleaned, cap.get(0).unwrap().start());
        diagnostics.push(DbDiagnostic {
            id: format!("drop-table:{source_path}:{line}:{tbl}"),
            kind: "destructive-drop".to_string(),
            severity: "error".to_string(),
            table: tbl.split('.').last().map(String::from),
            column: None,
            source_path: source_path.to_string(),
            line,
            message: format!("Destructive migration: DROP TABLE \"{tbl}\" permanently removes data."),
            fix_sql: None,
        });
        rollback.insert(0, format!("-- Restore table {tbl} from backup / previous migration"));
    }

    for cap in re_drop_col().captures_iter(&cleaned) {
        let col = cap[2].trim_matches(|c| matches!(c, '"' | '\'' | '`'));
        if col.eq_ignore_ascii_case("CONSTRAINT") {
            continue;
        }
        let tbl = cap[1].trim_matches(|c| matches!(c, '"' | '\'' | '`'));
        let line = line_number_at(&cleaned, cap.get(0).unwrap().start());
        diagnostics.push(DbDiagnostic {
            id: format!("drop-col:{source_path}:{line}:{tbl}.{col}"),
            kind: "destructive-drop".to_string(),
            severity: "warning".to_string(),
            table: tbl.split('.').last().map(String::from),
            column: Some(col.to_string()),
            source_path: source_path.to_string(),
            line,
            message: format!("Destructive migration: dropping column \"{tbl}.{col}\" may break running code during deploy."),
            fix_sql: None,
        });
        rollback.insert(0, format!("-- Restore column {tbl}.{col} manually"));
    }

    let rollback_sql = if rollback.is_empty() {
        "-- No automatic rollback statements inferred.".to_string()
    } else {
        rollback.join("\n")
    };
    (diagnostics, rollback_sql)
}

pub fn analyze_db_schema(
    tables: &mut [DbTable],
    relations: &[DbRelation],
    _sources: &[DbSourceFile],
    dialect: Option<&str>,
    migrations: &[(String, String)],
) -> (Vec<DbDiagnostic>, u32, Vec<DbHealthPenalty>) {
    let mut diagnostics = Vec::new();
    let mut connected: HashSet<String> = HashSet::new();
    for r in relations {
        connected.insert(r.from_table.to_lowercase());
        connected.insert(r.to_table.to_lowercase());
    }

    let any_rls = tables.iter().any(|t| t.rls_enabled);
    let tenant_tables = tables
        .iter()
        .filter(|t| t.columns.iter().any(|c| is_tenant_col(&c.name)))
        .count();
    let check_tenant = tables.len() >= 3 && (tenant_tables as f64 / tables.len() as f64) >= 0.4;
    let cascade_risk = detect_cascade_chains(relations);

    let mut snake_count = 0usize;
    let mut camel_count = 0usize;
    for t in tables.iter() {
        for c in &t.columns {
            if is_snake_case(&c.name) {
                snake_count += 1;
            } else if is_camel_case(&c.name) {
                camel_count += 1;
            }
        }
    }
    let mixed_naming = snake_count >= 3 && camel_count >= 3;
    let dominant_snake = snake_count >= camel_count;

    let table_count = tables.len();
    for table in tables.iter_mut() {
        for col in &mut table.columns {
            if let Some(pii) = detect_pii_category(&col.name) {
                col.pii_category = Some(pii.to_string());
                diagnostics.push(DbDiagnostic {
                    id: format!("pii:{}.{}", table.name, col.name),
                    kind: "pii-column".to_string(),
                    severity: "info".to_string(),
                    table: Some(table.name.clone()),
                    column: Some(col.name.clone()),
                    source_path: table.source_path.clone(),
                    line: table.line,
                    message: format!("Column \"{}.{}\" looks like sensitive PII ({pii}).", table.name, col.name),
                    fix_sql: None,
                });
            }
        }

        if table.primary_key.is_empty() {
            diagnostics.push(DbDiagnostic {
                id: format!("missing-pk:{}", table.name),
                kind: "missing-pk".to_string(),
                severity: "error".to_string(),
                table: Some(table.name.clone()),
                column: None,
                source_path: table.source_path.clone(),
                line: table.line,
                message: format!("Table \"{}\" has no primary key.", table.name),
                fix_sql: None,
            });
        }

        if table_count > 1 && !connected.contains(&table.name.to_lowercase()) {
            diagnostics.push(DbDiagnostic {
                id: format!("orphan:{}", table.name),
                kind: "orphan-table".to_string(),
                severity: "info".to_string(),
                table: Some(table.name.clone()),
                column: None,
                source_path: table.source_path.clone(),
                line: table.line,
                message: format!("Table \"{}\" has no foreign key relationships.", table.name),
                fix_sql: None,
            });
        }

        for rel in relations.iter().filter(|r| r.from_table == table.name) {
            if !is_index_covering_prefix(table, &rel.from_columns) {
                let idx_name = format!(
                    "idx_{}_{}",
                    table.name.to_lowercase(),
                    rel.from_columns.join("_").to_lowercase()
                );
                let conc = if matches!(dialect, Some("postgresql") | Some("postgres")) {
                    "CONCURRENTLY "
                } else {
                    ""
                };
                diagnostics.push(DbDiagnostic {
                    id: format!("missing-fk-idx:{}:{}", table.name, rel.from_columns.join(",")),
                    kind: "missing-fk-index".to_string(),
                    severity: "warning".to_string(),
                    table: Some(table.name.clone()),
                    column: rel.from_columns.first().cloned(),
                    source_path: table.source_path.clone(),
                    line: table.line,
                    message: format!(
                        "Foreign key ({}) on \"{}\" has no covering index.",
                        rel.from_columns.join(", "),
                        table.name
                    ),
                    fix_sql: Some(format!(
                        "CREATE INDEX {conc}{idx_name} ON {} ({});",
                        table.name,
                        rel.from_columns.join(", ")
                    )),
                });
            }
        }

        if cascade_risk.contains(&table.name) {
            diagnostics.push(DbDiagnostic {
                id: format!("cascade-chain:{}", table.name),
                kind: "cascade-chain".to_string(),
                severity: "warning".to_string(),
                table: Some(table.name.clone()),
                column: None,
                source_path: table.source_path.clone(),
                line: table.line,
                message: format!("Deleting from \"{}\" triggers a multi-level ON DELETE CASCADE chain.", table.name),
                fix_sql: None,
            });
        }

        if table.columns.len() > 25 {
            diagnostics.push(DbDiagnostic {
                id: format!("wide:{}", table.name),
                kind: "wide-table".to_string(),
                severity: "info".to_string(),
                table: Some(table.name.clone()),
                column: None,
                source_path: table.source_path.clone(),
                line: table.line,
                message: format!("Table \"{}\" is wide ({} columns).", table.name, table.columns.len()),
                fix_sql: None,
            });
        }

        if mixed_naming {
            let off_style: Vec<&DbColumn> = table
                .columns
                .iter()
                .filter(|c| if dominant_snake { is_camel_case(&c.name) } else { is_snake_case(&c.name) })
                .collect();
            if !off_style.is_empty() && off_style.len() < table.columns.len() {
                let dom = if dominant_snake { "snake_case" } else { "camelCase" };
                diagnostics.push(DbDiagnostic {
                    id: format!("naming:{}", table.name),
                    kind: "naming-mismatch".to_string(),
                    severity: "info".to_string(),
                    table: Some(table.name.clone()),
                    column: Some(off_style[0].name.clone()),
                    source_path: table.source_path.clone(),
                    line: table.line,
                    message: format!("Table \"{}\" mixes camelCase and snake_case (dominant: {dom}).", table.name),
                    fix_sql: None,
                });
            }
        }

        if any_rls && !table.rls_enabled {
            diagnostics.push(DbDiagnostic {
                id: format!("missing-rls:{}", table.name),
                kind: "missing-rls".to_string(),
                severity: "warning".to_string(),
                table: Some(table.name.clone()),
                column: None,
                source_path: table.source_path.clone(),
                line: table.line,
                message: format!(
                    "Row-Level Security (RLS) is not enabled on \"{}\" while other tables use RLS.",
                    table.name
                ),
                fix_sql: Some(format!("ALTER TABLE {} ENABLE ROW LEVEL SECURITY;", table.name)),
            });
        }

        let is_tenant_root = matches!(
            table.name.to_lowercase().as_str(),
            "tenant" | "tenants" | "org" | "orgs" | "organization" | "organizations" | "workspace" | "workspaces"
        );
        if check_tenant && !is_tenant_root && !table.columns.iter().any(|c| is_tenant_col(&c.name)) {
            diagnostics.push(DbDiagnostic {
                id: format!("missing-tenant:{}", table.name),
                kind: "missing-tenant".to_string(),
                severity: "warning".to_string(),
                table: Some(table.name.clone()),
                column: None,
                source_path: table.source_path.clone(),
                line: table.line,
                message: format!(
                    "Table \"{}\" is missing a tenant/org isolation column (present on {tenant_tables}/{table_count} tables).",
                    table.name
                ),
                fix_sql: None,
            });
        }
    }

    for (src, content) in migrations {
        let (mig_diags, _) = lint_sql_migration(content, src, dialect);
        diagnostics.extend(mig_diags);
    }

    // Redundant index detection (index covered by PK or a wider index with matching leading prefix)
    for table in tables.iter() {
        let pk_lower: Vec<String> = table.primary_key.iter().map(|c| c.to_lowercase()).collect();
        for (i, idx) in table.indexes.iter().enumerate() {
            let cols_lower: Vec<String> = idx.columns.iter().map(|c| c.to_lowercase()).collect();
            if cols_lower.is_empty() {
                continue;
            }
            let covered_by_pk = pk_lower.len() >= cols_lower.len()
                && cols_lower.iter().enumerate().all(|(k, c)| pk_lower[k] == *c);
            let covered_by_other = table.indexes.iter().enumerate().any(|(j, other)| {
                if i == j {
                    return false;
                }
                // Never flag a UNIQUE index as redundant when covered only by a non-unique index
                if idx.unique && !other.unique {
                    return false;
                }
                let o_lower: Vec<String> = other.columns.iter().map(|c| c.to_lowercase()).collect();
                (o_lower.len() > cols_lower.len() || (o_lower.len() == cols_lower.len() && j < i))
                    && cols_lower.iter().enumerate().all(|(k, c)| o_lower[k] == *c)
            });
            if covered_by_pk || covered_by_other {
                let idx_label = idx.name.clone().unwrap_or_else(|| format!("({})", idx.columns.join(", ")));
                diagnostics.push(DbDiagnostic {
                    id: format!("redundant-idx:{}:{idx_label}", table.name),
                    kind: "redundant-index".to_string(),
                    severity: "info".to_string(),
                    table: Some(table.name.clone()),
                    column: idx.columns.first().cloned(),
                    source_path: table.source_path.clone(),
                    line: table.line,
                    message: format!("Index \"{idx_label}\" on \"{}\" is redundant (already covered by PK or a wider index prefix).", table.name),
                    fix_sql: idx.name.as_ref().map(|n| format!("DROP INDEX IF EXISTS {n};")),
                });
            }
        }
    }

    // Circular FK dependency detection (excluding direct self-relations)
    let canonical_tbl: HashMap<String, String> = tables
        .iter()
        .map(|t| (t.name.to_lowercase(), t.name.clone()))
        .collect();
    let mut adj: HashMap<String, Vec<String>> = HashMap::new();
    for r in relations {
        let Some(from_c) = canonical_tbl.get(&r.from_table.to_lowercase()) else {
            continue;
        };
        let Some(to_c) = canonical_tbl.get(&r.to_table.to_lowercase()) else {
            continue;
        };
        if from_c != to_c {
            adj.entry(from_c.clone()).or_default().push(to_c.clone());
        }
    }
    let mut state: HashMap<String, u8> = HashMap::new(); // 0=unvisited, 1=visiting, 2=done
    let mut cycle_tables: HashSet<String> = HashSet::new();
    let mut stack: Vec<String> = Vec::new();
    fn dfs_cycle(
        node: &str,
        adj: &HashMap<String, Vec<String>>,
        state: &mut HashMap<String, u8>,
        stack: &mut Vec<String>,
        cycle_tables: &mut HashSet<String>,
    ) {
        state.insert(node.to_string(), 1);
        stack.push(node.to_string());
        if let Some(nexts) = adj.get(node) {
            for next in nexts {
                match state.get(next).copied().unwrap_or(0) {
                    1 => {
                        if let Some(pos) = stack.iter().position(|x| x == next) {
                            for member in &stack[pos..] {
                                cycle_tables.insert(member.clone());
                            }
                        } else {
                            cycle_tables.insert(node.to_string());
                            cycle_tables.insert(next.clone());
                        }
                    }
                    0 => dfs_cycle(next, adj, state, stack, cycle_tables),
                    _ => {}
                }
            }
        }
        stack.pop();
        state.insert(node.to_string(), 2);
    }
    for t in tables.iter() {
        if state.get(&t.name).copied().unwrap_or(0) == 0 {
            dfs_cycle(&t.name, &adj, &mut state, &mut stack, &mut cycle_tables);
        }
    }
    for tbl in cycle_tables {
        if let Some(t) = tables.iter().find(|x| x.name == tbl) {
            diagnostics.push(DbDiagnostic {
                id: format!("fk-cycle:{tbl}"),
                kind: "fk-cycle".to_string(),
                severity: "warning".to_string(),
                table: Some(tbl.clone()),
                column: None,
                source_path: t.source_path.clone(),
                line: t.line,
                message: format!("Table \"{tbl}\" participates in a circular foreign key dependency."),
                fix_sql: None,
            });
        }
    }

    // Per-category capped penalties so large schemas / historical migrations stay meaningful.
    let mut buckets: HashMap<String, DbHealthPenalty> = HashMap::new();
    let mut add_capped = |kind: &str, label: &str, amount: u32, cap: u32| {
        let entry = buckets.entry(kind.to_string()).or_insert(DbHealthPenalty {
            kind: kind.to_string(),
            label: label.to_string(),
            count: 0,
            penalty: 0,
            cap,
        });
        entry.count += 1;
        entry.penalty = (entry.penalty + amount).min(cap);
    };

    for d in &diagnostics {
        match d.kind.as_str() {
            "missing-pk" => add_capped("missing-pk", "Tables missing a primary key", 10, 25),
            "missing-fk-index" => add_capped("missing-fk-index", "Foreign keys without a covering index", 3, 20),
            "cascade-chain" => add_capped("cascade-chain", "Deep ON DELETE CASCADE chains", 4, 12),
            "missing-rls" => add_capped("missing-rls", "Tables without Row-Level Security (RLS)", 4, 16),
            "missing-tenant" => add_capped("missing-tenant", "Tables missing tenant/org isolation column", 3, 12),
            "add-not-null-no-default" | "index-not-concurrent" | "alter-column-type" | "destructive-drop" => {
                add_capped("migrations", "Historical migration safety advisories", 1, 10);
            }
            _ => {}
        }
    }

    let mut breakdown: Vec<DbHealthPenalty> = buckets.into_values().collect();
    breakdown.sort_by(|a, b| b.penalty.cmp(&a.penalty).then_with(|| a.kind.cmp(&b.kind)));
    let total_penalty: u32 = breakdown.iter().map(|b| b.penalty).sum();
    let health_score = 100u32.saturating_sub(total_penalty);
    (diagnostics, health_score, breakdown)
}
