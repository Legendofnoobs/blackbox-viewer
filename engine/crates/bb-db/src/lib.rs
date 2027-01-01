pub mod analyzer;
pub mod parsers;

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::Path;
use std::sync::OnceLock;
use std::time::Instant;

use bb_protocol::{
    DbBlastRadiusResult, DbCodeUsage, DbColumn, DbDependentTable, DbDiagnostic, DbEnum,
    DbExportResult, DbInstance, DbMigrationStep, DbRelation, DbSchemaDiffResult,
    DbSchemaDiffSummary, DbSchemaResult, DbSourceFile, DbTable, DbTableDiff,
};
use ignore::WalkBuilder;
use rayon::prelude::*;
use regex::Regex;
use std::process::Command;

use analyzer::{analyze_db_schema, lint_sql_migration};
use parsers::{
    collect_drizzle_var_table_map, collect_typeorm_class_table_map, detect_sql_dialect,
    parse_activerecord_content, parse_diesel_content, parse_django_content, parse_drizzle_content,
    parse_gorm_content, parse_mongoose_content, parse_prisma_content, parse_sequelize_content,
    parse_sql_content, parse_sqlalchemy_content, parse_typeorm_content,
    resolve_cross_file_orm_relations,
};

const MAX_FILE_BYTES: u64 = 1024 * 1024;
const MAX_SOURCES: usize = 500;
const EXTRA_IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "out",
    "build",
    ".next",
    ".nuxt",
    ".turbo",
    "coverage",
    "__pycache__",
    ".venv",
    "venv",
];

fn is_migration_path(rel: &str) -> bool {
    let lower = rel.to_lowercase();
    lower.contains("/migrations/") || lower.starts_with("migrations/") || lower.contains("migration")
}

fn is_likely_seed_sql(rel: &str) -> bool {
    let base = rel.rsplit('/').next().unwrap_or(rel).to_lowercase();
    base == "seed.sql" || base.starts_with("seed_") || base.starts_with("seed-") || rel.to_lowercase().contains("/seeds/")
}

fn to_rel_posix(root: &Path, full: &Path) -> Option<String> {
    full.strip_prefix(root)
        .ok()
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .filter(|s| !s.is_empty())
}

pub fn discover_db_files(root: &Path) -> Vec<DbSourceFile> {
    let mut sources: Vec<DbSourceFile> = Vec::new();
    let walker = WalkBuilder::new(root)
        .max_depth(Some(8))
        .hidden(false)
        .git_ignore(true)
        .filter_entry(|entry| {
            let name = entry.file_name().to_string_lossy();
            !EXTRA_IGNORED_DIRS.iter().any(|d| *d == name)
        })
        .build();

    let mut candidates = Vec::new();
    for entry in walker.flatten() {
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let path = entry.path();
        let Some(rel) = to_rel_posix(root, path) else {
            continue;
        };
        let lower = entry.file_name().to_string_lossy().to_lowercase();
        let lower_rel = rel.to_lowercase();
        if lower.ends_with(".prisma") {
            sources.push(DbSourceFile {
                relative_path: rel,
                kind: "prisma".to_string(),
                is_migration: false,
            });
        } else if lower.ends_with(".sql") && !is_likely_seed_sql(&rel) {
            sources.push(DbSourceFile {
                is_migration: is_migration_path(&rel),
                relative_path: rel,
                kind: "sql".to_string(),
            });
        } else if lower == "schema.rb"
            || (lower.ends_with(".rb") && (lower_rel.contains("/db/") || lower_rel.contains("migrate")))
        {
            candidates.push((path.to_path_buf(), rel, lower));
        } else if lower.ends_with(".ts")
            || lower.ends_with(".js")
            || lower.ends_with(".mts")
            || lower.ends_with(".mjs")
            || lower.ends_with(".cjs")
            || lower.ends_with(".cts")
            || lower.ends_with(".py")
            || lower.ends_with(".rs")
            || lower.ends_with(".go")
        {
            if lower.ends_with(".d.ts")
                || lower.ends_with(".test.ts")
                || lower.ends_with(".spec.ts")
                || lower.ends_with("_test.py")
                || lower.ends_with("_test.go")
            {
                continue;
            }
            if lower.contains("schema")
                || lower.contains("table")
                || lower.contains("model")
                || lower.contains("entit")
                || lower_rel.starts_with("db/")
                || lower_rel.contains("/db/")
                || lower_rel.starts_with("models/")
                || lower_rel.contains("/models/")
                || lower_rel.starts_with("entities/")
                || lower_rel.contains("/entities/")
                || lower_rel.starts_with("schemas/")
                || lower_rel.contains("/schemas/")
            {
                candidates.push((path.to_path_buf(), rel, lower));
            }
        }
    }

    // Sniff candidate code files in parallel with rayon
    let detected: Vec<DbSourceFile> = candidates
        .par_iter()
        .filter_map(|(full, rel, lower)| {
            let meta = fs::metadata(full).ok()?;
            if meta.len() > MAX_FILE_BYTES {
                return None;
            }
            let text = fs::read_to_string(full).ok()?;
            let kind = if lower.ends_with(".rb") {
                if text.contains("create_table") {
                    Some("activerecord")
                } else {
                    None
                }
            } else if lower.ends_with(".py") {
                if text.contains("models.Model") {
                    Some("django")
                } else if text.contains("__tablename__") || text.contains("mapped_column") || text.contains("Column(") {
                    Some("sqlalchemy")
                } else {
                    None
                }
            } else if lower.ends_with(".rs") {
                if text.contains("table! {") || text.contains("table!{") {
                    Some("diesel")
                } else {
                    None
                }
            } else if lower.ends_with(".go") {
                if text.contains("gorm:\"") {
                    Some("gorm")
                } else {
                    None
                }
            } else if text.contains("pgTable(") || text.contains("mysqlTable(") || text.contains("sqliteTable(") {
                Some("drizzle")
            } else if text.contains("@Entity(") {
                Some("typeorm")
            } else if text.contains("mongoose.Schema")
                || text.contains("new Schema(")
                || text.contains("new Schema<")
                || text.contains("Schema({")
                || text.contains("mongoose.model(")
                || text.contains("mongoose.models.")
            {
                Some("mongoose")
            } else if text.contains("sequelize.define(") || text.contains(".init(") {
                Some("sequelize")
            } else {
                None
            }?;
            Some(DbSourceFile {
                relative_path: rel.clone(),
                kind: kind.to_string(),
                is_migration: is_migration_path(rel),
            })
        })
        .collect();

    sources.extend(detected);
    // Apply non-migration schemas first, then migrations in chronological/lexical order
    sources.sort_by(|a, b| {
        a.is_migration
            .cmp(&b.is_migration)
            .then_with(|| a.relative_path.cmp(&b.relative_path))
    });
    sources.truncate(MAX_SOURCES);
    sources
}

pub fn scan_db_schema(root: &Path) -> DbSchemaResult {
    let started = Instant::now();
    let sources = discover_db_files(root);
    let mut tables: HashMap<String, DbTable> = HashMap::new();
    let mut relations: Vec<DbRelation> = Vec::new();
    let mut enums: Vec<DbEnum> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    let mut dialect: Option<String> = None;
    let mut migrations: Vec<(String, String)> = Vec::new();
    let mut drizzle_vars: HashMap<String, String> = HashMap::new();
    let mut typeorm_classes: HashMap<String, String> = HashMap::new();

    for src in &sources {
        let full = root.join(&src.relative_path);
        let Ok(meta) = fs::metadata(&full) else {
            continue;
        };
        if meta.len() > MAX_FILE_BYTES {
            warnings.push(format!("Skipped {} (>1MB)", src.relative_path));
            continue;
        }
        let raw = match fs::read_to_string(&full) {
            Ok(s) => s,
            Err(err) => {
                warnings.push(format!("Failed to read {}: {err}", src.relative_path));
                continue;
            }
        };

        match src.kind.as_str() {
            "prisma" => {
                if let Some(d) = parse_prisma_content(&raw, &src.relative_path, &mut tables, &mut relations, &mut enums) {
                    if dialect.is_none() {
                        dialect = Some(d);
                    }
                }
            }
            "sql" => {
                parse_sql_content(&raw, &src.relative_path, &mut tables, &mut relations, &mut enums);
                if src.is_migration {
                    migrations.push((src.relative_path.clone(), raw.clone()));
                }
                let det = detect_sql_dialect(&raw);
                if dialect.is_none() || (dialect.as_deref() == Some("sql") && det != "sql") {
                    dialect = Some(det.to_string());
                }
            }
            "drizzle" => {
                collect_drizzle_var_table_map(&raw, &mut drizzle_vars);
                if let Some(d) = parse_drizzle_content(&raw, &src.relative_path, &mut tables, &mut relations) {
                    if dialect.is_none() {
                        dialect = Some(d);
                    }
                }
            }
            "mongoose" => {
                let d = parse_mongoose_content(&raw, &src.relative_path, &mut tables, &mut relations);
                if dialect.is_none() {
                    dialect = Some(d);
                }
            }
            "typeorm" => {
                collect_typeorm_class_table_map(&raw, &mut typeorm_classes);
                parse_typeorm_content(&raw, &src.relative_path, &mut tables, &mut relations);
            }
            "sequelize" => parse_sequelize_content(&raw, &src.relative_path, &mut tables, &mut relations),
            "activerecord" => parse_activerecord_content(&raw, &src.relative_path, &mut tables, &mut relations),
            "sqlalchemy" => parse_sqlalchemy_content(&raw, &src.relative_path, &mut tables, &mut relations),
            "django" => parse_django_content(&raw, &src.relative_path, &mut tables, &mut relations),
            "diesel" => parse_diesel_content(&raw, &src.relative_path, &mut tables, &mut relations),
            "gorm" => parse_gorm_content(&raw, &src.relative_path, &mut tables, &mut relations),
            _ => {}
        }
    }

    resolve_cross_file_orm_relations(&mut tables, &mut relations, &drizzle_vars, &typeorm_classes);

    let mut table_list: Vec<DbTable> = tables.into_values().collect();
    table_list.sort_by(|a, b| a.name.cmp(&b.name));

    for t in &mut table_list {
        let fk_cols: HashSet<String> = t
            .columns
            .iter()
            .filter(|c| c.foreign_key.is_some())
            .map(|c| c.name.to_lowercase())
            .collect();
        t.is_join_table = fk_cols.len() >= 2
            && t.primary_key.len() >= 2
            && t.primary_key.iter().all(|pk| fk_cols.contains(&pk.to_lowercase()));
    }

    let tbl_idx: HashMap<String, usize> = table_list
        .iter()
        .enumerate()
        .map(|(i, t)| (t.name.to_lowercase(), i))
        .collect();
    for rel in &mut relations {
        if let Some(&idx) = tbl_idx.get(&rel.from_table.to_lowercase()) {
            let mut fk_sorted: Vec<String> = rel.from_columns.iter().map(|c| c.to_lowercase()).collect();
            fk_sorted.sort();
            let mut pk_sorted: Vec<String> = table_list[idx].primary_key.iter().map(|c| c.to_lowercase()).collect();
            pk_sorted.sort();
            let matches_pk = !pk_sorted.is_empty() && fk_sorted == pk_sorted;
            let matches_unique = matches_pk
                || table_list[idx].indexes.iter().any(|ix| {
                    if !ix.unique {
                        return false;
                    }
                    let mut ic: Vec<String> = ix.columns.iter().map(|c| c.to_lowercase()).collect();
                    ic.sort();
                    ic == fk_sorted
                });
            if matches_unique {
                rel.cardinality = "1:1".to_string();
            }
        }
    }

    let (mut diagnostics, health_score, health_breakdown) = analyze_db_schema(
        &mut table_list,
        &relations,
        &sources,
        dialect.as_deref(),
        &migrations,
    );

    // Duplicate migration sequence conflict detection (e.g., two `0042_*.sql` files after a merge)
    let seq_re = Regex::new(r"^(\d{2,})[_-]").unwrap();
    let mut seq_map: HashMap<String, Vec<String>> = HashMap::new();
    for (rel, _) in &migrations {
        let base = rel.rsplit('/').next().unwrap_or(rel);
        if let Some(cap) = seq_re.captures(base) {
            seq_map.entry(cap[1].to_string()).or_default().push(rel.clone());
        }
    }
    for (seq, files) in seq_map {
        if files.len() > 1 {
            diagnostics.push(DbDiagnostic {
                id: format!("dup-mig-seq:{seq}"),
                kind: "duplicate-migration-seq".to_string(),
                severity: "warning".to_string(),
                table: None,
                column: None,
                source_path: files[0].clone(),
                line: 1,
                message: format!("Duplicate migration sequence \"{seq}\" across: {}", files.join(", ")),
                fix_sql: None,
            });
        }
    }

    // Group detected databases for monorepo multi-DB awareness
    let mut db_counts: HashMap<String, u32> = HashMap::new();
    for t in &table_list {
        let dir = t.source_path.rsplit_once('/').map(|(d, _)| d).unwrap_or("root");
        let id = dir
            .split('/')
            .take(2)
            .collect::<Vec<_>>()
            .join("/");
        *db_counts.entry(id).or_insert(0) += 1;
    }
    let mut databases: Vec<DbInstance> = db_counts
        .into_iter()
        .map(|(id, table_count)| DbInstance {
            label: if id == "root" { "default".to_string() } else { id.clone() },
            id,
            dialect: dialect.clone(),
            table_count,
        })
        .collect();
    databases.sort_by(|a, b| b.table_count.cmp(&a.table_count).then_with(|| a.id.cmp(&b.id)));

    // Compute topological seed/insert order (referenced parent tables before dependents)
    let canonical_name: HashMap<String, String> = table_list
        .iter()
        .map(|t| (t.name.to_lowercase(), t.name.clone()))
        .collect();
    let mut in_deg: HashMap<String, usize> = table_list.iter().map(|t| (t.name.clone(), 0)).collect();
    let mut children: HashMap<String, Vec<String>> = HashMap::new();
    for r in &relations {
        let Some(from_canon) = canonical_name.get(&r.from_table.to_lowercase()) else {
            continue;
        };
        let Some(to_canon) = canonical_name.get(&r.to_table.to_lowercase()) else {
            continue;
        };
        if from_canon != to_canon {
            children.entry(to_canon.clone()).or_default().push(from_canon.clone());
            *in_deg.entry(from_canon.clone()).or_insert(0) += 1;
        }
    }
    let mut q: VecDeque<String> = table_list
        .iter()
        .filter(|t| in_deg.get(&t.name).copied().unwrap_or(0) == 0)
        .map(|t| t.name.clone())
        .collect();
    let mut seed_order: Vec<String> = Vec::with_capacity(table_list.len());
    let mut placed: HashSet<String> = HashSet::new();
    while let Some(curr) = q.pop_front() {
        if !placed.insert(curr.clone()) {
            continue;
        }
        seed_order.push(curr.clone());
        if let Some(nexts) = children.get(&curr) {
            for next in nexts {
                if let Some(d) = in_deg.get_mut(next) {
                    *d = d.saturating_sub(1);
                    if *d == 0 {
                        q.push_back(next.clone());
                    }
                }
            }
        }
    }
    for t in &table_list {
        if !placed.contains(&t.name) {
            seed_order.push(t.name.clone());
        }
    }

    DbSchemaResult {
        root_path: root.to_string_lossy().to_string(),
        dialect,
        sources,
        tables: table_list,
        relations,
        enums,
        warnings,
        scan_duration_ms: started.elapsed().as_millis() as u64,
        health_score,
        health_breakdown,
        diagnostics,
        migration_count: migrations.len() as u32,
        databases,
        seed_order,
    }
}

pub fn scan_db_migration_timeline(root: &Path) -> Vec<DbMigrationStep> {
    let sources: Vec<DbSourceFile> = discover_db_files(root)
        .into_iter()
        .filter(|s| s.kind == "sql" && s.is_migration)
        .collect();
    if sources.is_empty() {
        return Vec::new();
    }

    let mut tables: HashMap<String, DbTable> = HashMap::new();
    let mut relations: Vec<DbRelation> = Vec::new();
    let mut enums: Vec<DbEnum> = Vec::new();
    let mut dialect: Option<String> = None;
    let mut steps = Vec::new();

    for (i, src) in sources.iter().enumerate() {
        let Ok(raw) = fs::read_to_string(root.join(&src.relative_path)) else {
            continue;
        };
        let before_names: HashSet<String> = tables.values().map(|t| t.name.clone()).collect();
        let before_sigs: HashMap<String, Vec<(String, String, bool, bool, Option<String>)>> = tables
            .values()
            .map(|t| {
                let sig = t
                    .columns
                    .iter()
                    .map(|c| {
                        (
                            c.name.to_lowercase(),
                            c.col_type.to_lowercase(),
                            c.nullable,
                            c.primary_key,
                            c.default_value.clone(),
                        )
                    })
                    .collect();
                (t.name.clone(), sig)
            })
            .collect();

        parse_sql_content(&raw, &src.relative_path, &mut tables, &mut relations, &mut enums);
        let det = detect_sql_dialect(&raw);
        if dialect.is_none() || (dialect.as_deref() == Some("sql") && det != "sql") {
            dialect = Some(det.to_string());
        }

        let mut after_list: Vec<DbTable> = tables.values().cloned().collect();
        after_list.sort_by(|a, b| a.name.cmp(&b.name));
        let after_names: HashSet<String> = after_list.iter().map(|t| t.name.clone()).collect();

        let added_tables: Vec<String> = after_list
            .iter()
            .filter(|t| !before_names.contains(&t.name))
            .map(|t| t.name.clone())
            .collect();
        let dropped_tables: Vec<String> = before_names
            .iter()
            .filter(|n| !after_names.contains(*n))
            .cloned()
            .collect();
        let modified_tables: Vec<String> = after_list
            .iter()
            .filter(|t| {
                if !before_names.contains(&t.name) {
                    return false;
                }
                let after_sig: Vec<(String, String, bool, bool, Option<String>)> = t
                    .columns
                    .iter()
                    .map(|c| {
                        (
                            c.name.to_lowercase(),
                            c.col_type.to_lowercase(),
                            c.nullable,
                            c.primary_key,
                            c.default_value.clone(),
                        )
                    })
                    .collect();
                before_sigs.get(&t.name) != Some(&after_sig)
            })
            .map(|t| t.name.clone())
            .collect();

        let (_, rollback_sql) = lint_sql_migration(&raw, &src.relative_path, dialect.as_deref());
        let label = src.relative_path.rsplit('/').next().unwrap_or(&src.relative_path).to_string();

        steps.push(DbMigrationStep {
            index: (i + 1) as u32,
            relative_path: src.relative_path.clone(),
            label,
            added_tables,
            dropped_tables,
            modified_tables,
            rollback_sql,
            snapshot: DbSchemaResult {
                root_path: root.to_string_lossy().to_string(),
                dialect: dialect.clone(),
                sources: sources[..=i].to_vec(),
                tables: after_list,
                relations: relations.clone(),
                enums: enums.clone(),
                warnings: Vec::new(),
                scan_duration_ms: 0,
                health_score: 100,
                health_breakdown: Vec::new(),
                diagnostics: Vec::new(),
                migration_count: (i + 1) as u32,
                databases: Vec::new(),
                seed_order: Vec::new(),
            },
        });
    }
    steps
}

/// Parallel repo-wide code usage lookup powered by `rayon` (no 500-file cap!).
pub fn find_table_code_usages(root: &Path, schema: &DbSchemaResult, table_name: &str) -> Vec<DbCodeUsage> {
    find_tables_code_usages(root, schema, &[table_name.to_string()])
}

fn find_tables_code_usages(root: &Path, schema: &DbSchemaResult, table_names: &[String]) -> Vec<DbCodeUsage> {
    let source_paths: HashSet<&str> = schema.sources.iter().map(|s| s.relative_path.as_str()).collect();
    let mut patterns: Vec<Regex> = Vec::with_capacity(table_names.len() * 5);
    let mut target_tables: Vec<&str> = Vec::with_capacity(table_names.len());
    for table_name in table_names {
        let target = schema
            .tables
            .iter()
            .find(|t| t.name.eq_ignore_ascii_case(table_name))
            .map(|t| t.name.as_str())
            .unwrap_or(table_name.as_str());
        target_tables.push(target);
        let escaped = regex::escape(target);
        let mut lower_first = target.to_string();
        if let Some(first) = lower_first.chars().next() {
            lower_first = format!("{}{}", first.to_lowercase(), &lower_first[first.len_utf8()..]);
        }
        let esc_lower = regex::escape(&lower_first);

        patterns.push(Regex::new(&format!(r#"(?i)\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+["'`\[]?(?:\w+\.)?{escaped}["'`\]]?\b"#)).unwrap());
        patterns.push(Regex::new(&format!(r"\b(?:prisma|tx|db)\.{esc_lower}\b")).unwrap());
        patterns.push(Regex::new(&format!(r"\b{escaped}\.(?:findMany|findUnique|findFirst|findOne|find|create|update|upsert|delete|destroy|count|query|init)\b")).unwrap());
        patterns.push(Regex::new(&format!(r"\bgetRepository\(\s*{escaped}\s*\)")).unwrap());
        patterns.push(Regex::new(&format!(r"\b(?:from|into|update)\(\s*{esc_lower}s?\s*\)")).unwrap());
    }
    static READ_RE: OnceLock<Regex> = OnceLock::new();
    static WRITE_RE: OnceLock<Regex> = OnceLock::new();
    let read_re = READ_RE.get_or_init(|| {
        Regex::new(r"(?i)\b(?:SELECT|FROM|JOIN|findMany|findUnique|findFirst|count|aggregate|groupBy|getRepository|findOne|find)\b").unwrap()
    });
    let write_re = WRITE_RE.get_or_init(|| {
        Regex::new(r"(?i)\b(?:INSERT|INTO|UPDATE|DELETE|create|createMany|update|updateMany|upsert|delete|deleteMany|save|remove|insert)\b").unwrap()
    });

    let walker = WalkBuilder::new(root)
        .hidden(false)
        .git_ignore(true)
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            let name = entry.file_name().to_string_lossy();
            !EXTRA_IGNORED_DIRS.iter().any(|d| *d == name)
        })
        .build();

    let files: Vec<(std::path::PathBuf, String)> = walker
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
        .filter_map(|e| {
            let p = e.path();
            let rel = to_rel_posix(root, p)?;
            let lower = rel.to_lowercase();
            if [".ts", ".tsx", ".js", ".jsx", ".mjs", ".mts", ".py", ".rs", ".go", ".sql", ".prisma"]
                .iter()
                .any(|ext| lower.ends_with(ext))
            {
                Some((p.to_path_buf(), rel))
            } else {
                None
            }
        })
        .collect();

    let mut usages: Vec<DbCodeUsage> = files
        .par_iter()
        .filter_map(|(full, rel)| {
            let meta = fs::metadata(full).ok()?;
            if meta.len() > 512 * 1024 {
                return None;
            }
            let content = fs::read_to_string(full).ok()?;
            let is_schema = source_paths.contains(rel.as_str());
            let mut matched = Vec::new();
            let mut has_read = false;
            let mut has_write = false;
            for (idx, line) in content.lines().enumerate() {
                if patterns.iter().any(|re| re.is_match(line)) {
                    if matched.len() < 12 {
                        matched.push((idx + 1) as u32);
                    }
                    if !is_schema {
                        if read_re.is_match(line) {
                            has_read = true;
                        }
                        if write_re.is_match(line) {
                            has_write = true;
                        }
                    }
                }
            }
            if matched.is_empty() {
                return None;
            }
            let access_kind = if is_schema {
                "schema"
            } else if has_read && has_write {
                "both"
            } else if has_write {
                "write"
            } else {
                "read"
            };
            Some(DbCodeUsage {
                relative_path: rel.clone(),
                lines: matched,
                access_kind: access_kind.to_string(),
            })
        })
        .collect();

    for target in target_tables {
        if let Some(tbl) = schema.tables.iter().find(|t| t.name.eq_ignore_ascii_case(target)) {
            if !usages.iter().any(|u| u.relative_path == tbl.source_path) {
                usages.push(DbCodeUsage {
                    relative_path: tbl.source_path.clone(),
                    lines: vec![tbl.line],
                    access_kind: "schema".to_string(),
                });
            }
        }
    }

    usages.sort_by(|a, b| {
        (a.access_kind == "schema")
            .cmp(&(b.access_kind == "schema"))
            .then_with(|| a.relative_path.cmp(&b.relative_path))
    });
    usages
}

pub fn compute_db_blast_radius(
    root: &Path,
    schema: &DbSchemaResult,
    table_name: &str,
    column: Option<&str>,
) -> DbBlastRadiusResult {
    let mut dependent_tables: Vec<DbDependentTable> = Vec::new();
    let mut visited: HashSet<String> = HashSet::new();
    visited.insert(table_name.to_lowercase());
    let mut queue: VecDeque<(String, u32)> = VecDeque::new();
    queue.push_back((table_name.to_string(), 0));

    while let Some((curr, depth)) = queue.pop_front() {
        for rel in &schema.relations {
            if !rel.to_table.eq_ignore_ascii_case(&curr) {
                continue;
            }
            if depth == 0 {
                if let Some(col) = column {
                    if !rel.to_columns.iter().any(|c| c.eq_ignore_ascii_case(col)) {
                        continue;
                    }
                }
            }
            let next_key = rel.from_table.to_lowercase();
            if !visited.insert(next_key) {
                continue;
            }
            dependent_tables.push(DbDependentTable {
                table: rel.from_table.clone(),
                via_column: rel.from_columns.join(", "),
                on_delete: rel.on_delete.clone(),
                depth: depth + 1,
            });
            if depth + 1 < 4 {
                queue.push_back((rel.from_table.clone(), depth + 1));
            }
        }
    }

    let mut all_tables = vec![table_name.to_string()];
    all_tables.extend(dependent_tables.iter().map(|d| d.table.clone()));
    let mut merged: HashMap<String, DbCodeUsage> = HashMap::new();
    for u in find_tables_code_usages(root, schema, &all_tables) {
        merged
            .entry(u.relative_path.clone())
            .and_modify(|e| {
                if e.access_kind != u.access_kind {
                    e.access_kind = "both".to_string();
                }
                for ln in &u.lines {
                    if !e.lines.contains(ln) && e.lines.len() < 12 {
                        e.lines.push(*ln);
                    }
                }
            })
            .or_insert(u);
    }

    let mut affected_files: Vec<DbCodeUsage> = merged.into_values().collect();
    affected_files.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));

    DbBlastRadiusResult {
        table: table_name.to_string(),
        column: column.map(String::from),
        dependent_tables,
        affected_files,
    }
}

pub fn get_db_timeline_step(root: &Path, index: u32) -> Option<DbMigrationStep> {
    let steps = scan_db_migration_timeline(root);
    let idx = if index == 0 { 0 } else { (index - 1) as usize };
    steps.into_iter().nth(idx)
}

fn cols_equal(a: &DbColumn, b: &DbColumn) -> bool {
    a.col_type == b.col_type
        && a.nullable == b.nullable
        && a.primary_key == b.primary_key
        && a.unique == b.unique
        && a.default_value == b.default_value
        && a.foreign_key.as_ref().map(|f| (&f.table, &f.column))
            == b.foreign_key.as_ref().map(|f| (&f.table, &f.column))
}

pub fn diff_db_schemas(base_tables: &[DbTable], curr_tables: &[DbTable], base_ref: &str) -> DbSchemaDiffResult {
    let base_map: HashMap<String, &DbTable> = base_tables.iter().map(|t| (t.name.to_lowercase(), t)).collect();
    let curr_map: HashMap<String, &DbTable> = curr_tables.iter().map(|t| (t.name.to_lowercase(), t)).collect();
    let mut keys: Vec<String> = base_map.keys().chain(curr_map.keys()).cloned().collect();
    keys.sort();
    keys.dedup();

    let mut tables = Vec::new();
    let (mut added, mut removed, mut modified, mut destructive) = (0u32, 0u32, 0u32, 0u32);

    for k in keys {
        match (base_map.get(&k), curr_map.get(&k)) {
            (None, Some(c)) => {
                added += 1;
                tables.push(DbTableDiff {
                    table: c.name.clone(),
                    status: "added".to_string(),
                    added_columns: c.columns.iter().map(|x| x.name.clone()).collect(),
                    removed_columns: Vec::new(),
                    modified_columns: Vec::new(),
                    renamed_columns: Vec::new(),
                    destructive: false,
                });
            }
            (Some(b), None) => {
                removed += 1;
                destructive += 1;
                tables.push(DbTableDiff {
                    table: b.name.clone(),
                    status: "removed".to_string(),
                    added_columns: Vec::new(),
                    removed_columns: b.columns.iter().map(|x| x.name.clone()).collect(),
                    modified_columns: Vec::new(),
                    renamed_columns: Vec::new(),
                    destructive: true,
                });
            }
            (Some(b), Some(c)) => {
                let b_cols: HashMap<String, &DbColumn> = b.columns.iter().map(|x| (x.name.to_lowercase(), x)).collect();
                let c_cols: HashMap<String, &DbColumn> = c.columns.iter().map(|x| (x.name.to_lowercase(), x)).collect();
                let mut add_c = Vec::new();
                let mut rem_c = Vec::new();
                let mut mod_c = Vec::new();
                let mut is_dest = false;

                for (ck, col) in &c_cols {
                    match b_cols.get(ck) {
                        None => {
                            add_c.push(col.name.clone());
                            if !col.nullable && col.default_value.is_none() {
                                is_dest = true;
                            }
                        }
                        Some(prev) if !cols_equal(prev, col) => {
                            mod_c.push(col.name.clone());
                            if prev.col_type != col.col_type || (prev.nullable && !col.nullable) {
                                is_dest = true;
                            }
                        }
                        _ => {}
                    }
                }
                for (bk, col) in &b_cols {
                    if !c_cols.contains_key(bk) {
                        rem_c.push(col.name.clone());
                        is_dest = true;
                    }
                }
                // Heuristic column rename detection: require same type, nullability, AND name similarity
                // so unrelated drop+add pairs (e.g. `bio` + `avatar_url`) are never disguised as renames.
                let mut renamed_columns = Vec::new();
                let mut unmatched_rem = Vec::new();
                for rem_name in &rem_c {
                    let rem_norm = rem_name.to_lowercase().replace(['_', '-'], "");
                    let rem_col = b_cols.get(&rem_name.to_lowercase()).copied();
                    let found_idx = rem_col.and_then(|rc| {
                        add_c.iter().position(|an| {
                            let add_norm = an.to_lowercase().replace(['_', '-'], "");
                            let similar = add_norm == rem_norm
                                || (add_norm.len() >= 3
                                    && rem_norm.len() >= 3
                                    && (add_norm.contains(&rem_norm)
                                        || rem_norm.contains(&add_norm)));
                            similar
                                && c_cols
                                    .get(&an.to_lowercase())
                                    .map(|ac| ac.col_type == rc.col_type && ac.nullable == rc.nullable)
                                    .unwrap_or(false)
                        })
                    });
                    if let Some(idx) = found_idx {
                        let new_name = add_c.remove(idx);
                        renamed_columns.push(format!("{rem_name} -> {new_name}"));
                    } else {
                        unmatched_rem.push(rem_name.clone());
                    }
                }
                rem_c = unmatched_rem;
                if rem_c.is_empty()
                    && modified_columns_is_safe(&b_cols, &c_cols, &mod_c)
                    && add_c
                        .iter()
                        .all(|an| c_cols.get(&an.to_lowercase()).map(|c| c.nullable || c.default_value.is_some()).unwrap_or(true))
                {
                    is_dest = false;
                }

                if !add_c.is_empty() || !rem_c.is_empty() || !mod_c.is_empty() || !renamed_columns.is_empty() {
                    modified += 1;
                    if is_dest {
                        destructive += 1;
                    }
                    tables.push(DbTableDiff {
                        table: c.name.clone(),
                        status: "modified".to_string(),
                        added_columns: add_c,
                        removed_columns: rem_c,
                        modified_columns: mod_c,
                        renamed_columns,
                        destructive: is_dest,
                    });
                }
            }
            (None, None) => {}
        }
    }

    DbSchemaDiffResult {
        base_ref: base_ref.to_string(),
        tables,
        summary: DbSchemaDiffSummary { added, removed, modified, destructive },
    }
}

pub fn compute_git_schema_diff(root: &Path, current: &DbSchemaResult, base_ref: &str) -> DbSchemaDiffResult {
    let mut base_sources: Vec<DbSourceFile> = current.sources.clone();
    let seen_paths: HashSet<String> = base_sources.iter().map(|s| s.relative_path.clone()).collect();
    if let Ok(deleted_out) = Command::new("git")
        .args(["diff", "--name-only", "--diff-filter=D", base_ref])
        .current_dir(root)
        .output()
    {
        if deleted_out.status.success() {
            if let Ok(text) = String::from_utf8(deleted_out.stdout) {
                for line in text.lines() {
                    let rel = line.trim().replace('\\', "/");
                    if rel.is_empty() || seen_paths.contains(&rel) {
                        continue;
                    }
                    let lower = rel.to_lowercase();
                    let kind = if lower.ends_with(".prisma") {
                        "prisma"
                    } else if lower.ends_with(".sql") {
                        "sql"
                    } else {
                        continue;
                    };
                    base_sources.push(DbSourceFile {
                        relative_path: rel,
                        kind: kind.to_string(),
                        is_migration: lower.contains("migration"),
                    });
                }
            }
        }
    }

    let git_contents: Vec<(&DbSourceFile, String)> = base_sources
        .par_iter()
        .filter_map(|src| {
            let output = Command::new("git")
                .args(["show", &format!("{base_ref}:./{}", src.relative_path)])
                .current_dir(root)
                .output()
                .ok()?;
            if !output.status.success() {
                return None;
            }
            Some((src, String::from_utf8(output.stdout).ok()?))
        })
        .collect();

    let mut tables: HashMap<String, DbTable> = HashMap::new();
    let mut relations: Vec<DbRelation> = Vec::new();
    let mut enums: Vec<DbEnum> = Vec::new();
    for (src, raw) in git_contents {
        match src.kind.as_str() {
            "prisma" => { parse_prisma_content(&raw, &src.relative_path, &mut tables, &mut relations, &mut enums); }
            "sql" => parse_sql_content(&raw, &src.relative_path, &mut tables, &mut relations, &mut enums),
            "drizzle" => { parse_drizzle_content(&raw, &src.relative_path, &mut tables, &mut relations); }
            "mongoose" => { parse_mongoose_content(&raw, &src.relative_path, &mut tables, &mut relations); }
            "typeorm" => parse_typeorm_content(&raw, &src.relative_path, &mut tables, &mut relations),
            "sequelize" => parse_sequelize_content(&raw, &src.relative_path, &mut tables, &mut relations),
            "activerecord" => parse_activerecord_content(&raw, &src.relative_path, &mut tables, &mut relations),
            "sqlalchemy" => parse_sqlalchemy_content(&raw, &src.relative_path, &mut tables, &mut relations),
            "django" => parse_django_content(&raw, &src.relative_path, &mut tables, &mut relations),
            "diesel" => parse_diesel_content(&raw, &src.relative_path, &mut tables, &mut relations),
            "gorm" => parse_gorm_content(&raw, &src.relative_path, &mut tables, &mut relations),
            _ => {}
        }
    }

    let base_list: Vec<DbTable> = tables.into_values().collect();
    diff_db_schemas(&base_list, &current.tables, base_ref)
}

fn modified_columns_is_safe(
    base: &HashMap<String, &DbColumn>,
    curr: &HashMap<String, &DbColumn>,
    mod_cols: &[String],
) -> bool {
    mod_cols.iter().all(|name| {
        let k = name.to_lowercase();
        match (base.get(&k), curr.get(&k)) {
            (Some(b), Some(c)) => b.col_type == c.col_type && !(b.nullable && !c.nullable),
            _ => true,
        }
    })
}

fn sanitize_id(name: &str) -> String {
    name.chars().map(|c| if c.is_ascii_alphanumeric() || c == '_' { c } else { '_' }).collect()
}

pub fn export_db_schema(schema: &DbSchemaResult, format: &str) -> DbExportResult {
    let content = match format.to_lowercase().as_str() {
        "mermaid" | "mmd" => {
            let mut lines = vec!["erDiagram".to_string()];
            for r in &schema.relations {
                let op = if r.cardinality == "1:1" { "||--||" } else { "}o--||" };
                lines.push(format!("  {} {op} {} : \"{}\"", sanitize_id(&r.from_table), sanitize_id(&r.to_table), r.from_columns.join(",")));
            }
            for t in &schema.tables {
                lines.push(format!("  {} {{", sanitize_id(&t.name)));
                for c in &t.columns {
                    let mut flags = Vec::new();
                    if c.primary_key { flags.push("PK"); }
                    if c.foreign_key.is_some() { flags.push("FK"); }
                    if c.unique && !c.primary_key { flags.push("UK"); }
                    let suffix = if flags.is_empty() { String::new() } else { format!(" {}", flags.join(",")) };
                    lines.push(format!("    {} {}{suffix}", sanitize_id(&c.col_type), sanitize_id(&c.name)));
                }
                lines.push("  }".to_string());
            }
            lines.join("\n")
        }
        "dbml" => {
            let mut blocks = Vec::new();
            for en in &schema.enums {
                let mut lines = vec![format!("Enum {} {{", sanitize_id(&en.name))];
                for v in &en.values {
                    lines.push(format!("  {}", sanitize_id(v)));
                }
                lines.push("}".to_string());
                blocks.push(lines.join("\n"));
            }
            for t in &schema.tables {
                let mut lines = vec![format!("Table {} {{", sanitize_id(&t.name))];
                for c in &t.columns {
                    let mut settings = Vec::new();
                    if c.primary_key { settings.push("pk".to_string()); }
                    if c.unique && !c.primary_key { settings.push("unique".to_string()); }
                    if !c.nullable && !c.primary_key { settings.push("not null".to_string()); }
                    if let Some(ref d) = c.default_value { settings.push(format!("default: `{d}`")); }
                    let suffix = if settings.is_empty() { String::new() } else { format!(" [{}]", settings.join(", ")) };
                    lines.push(format!("  {} {}{suffix}", sanitize_id(&c.name), c.col_type.replace(' ', "_")));
                }
                lines.push("}".to_string());
                blocks.push(lines.join("\n"));
            }
            for r in &schema.relations {
                let op = if r.cardinality == "1:1" { "-" } else { ">" };
                let from = format!("{}.{}", sanitize_id(&r.from_table), sanitize_id(r.from_columns.first().map(|s| s.as_str()).unwrap_or("id")));
                let to = format!("{}.{}", sanitize_id(&r.to_table), sanitize_id(r.to_columns.first().map(|s| s.as_str()).unwrap_or("id")));
                let on_del = r.on_delete.as_ref().map(|d| format!(" [delete: {}]", d.to_lowercase())).unwrap_or_default();
                blocks.push(format!("Ref: {from} {op} {to}{on_del}"));
            }
            blocks.join("\n\n")
        }
        _ => {
            let mut blocks = Vec::new();
            for en in &schema.enums {
                let vals = en.values.iter().map(|v| format!("'{}'", v.replace('\'', "''"))).collect::<Vec<_>>().join(", ");
                blocks.push(format!("CREATE TYPE {} AS ENUM ({vals});", sanitize_id(&en.name)));
            }
            for t in &schema.tables {
                let mut col_lines = Vec::new();
                for c in &t.columns {
                    let mut parts = vec![format!("  {}", c.name), c.col_type.clone()];
                    if !c.nullable && !c.primary_key { parts.push("NOT NULL".to_string()); }
                    if c.primary_key && t.primary_key.len() == 1 { parts.push("PRIMARY KEY".to_string()); }
                    if c.unique && !c.primary_key { parts.push("UNIQUE".to_string()); }
                    if let Some(ref d) = c.default_value { parts.push(format!("DEFAULT {d}")); }
                    col_lines.push(parts.join(" "));
                }
                if t.primary_key.len() > 1 {
                    col_lines.push(format!("  PRIMARY KEY ({})", t.primary_key.join(", ")));
                }
                for r in schema.relations.iter().filter(|r| r.from_table == t.name) {
                    let on_del = r.on_delete.as_ref().map(|d| format!(" ON DELETE {d}")).unwrap_or_default();
                    col_lines.push(format!("  FOREIGN KEY ({}) REFERENCES {}({}){on_del}", r.from_columns.join(", "), r.to_table, r.to_columns.join(", ")));
                }
                blocks.push(format!("CREATE TABLE {} (\n{}\n);", t.name, col_lines.join(",\n")));
            }
            blocks.join("\n\n")
        }
    };
    DbExportResult {
        format: format.to_string(),
        content,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn scans_sql_migrations_and_health_breakdown() {
        let dir = tempfile::tempdir().unwrap();
        let mig = dir.path().join("migrations");
        fs::create_dir_all(&mig).unwrap();
        fs::write(
            mig.join("001_init.sql"),
            "CREATE TABLE users (id UUID PRIMARY KEY, email TEXT NOT NULL UNIQUE);\n\
             CREATE TABLE orders (id UUID PRIMARY KEY, user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE);\n",
        )
        .unwrap();
        fs::write(
            mig.join("002_idx.sql"),
            "ALTER TABLE orders ADD COLUMN note TEXT NOT NULL;\n\
             CREATE INDEX idx_orders_user ON orders (user_id);\n",
        )
        .unwrap();

        let schema = scan_db_schema(dir.path());
        assert_eq!(schema.dialect.as_deref(), Some("postgresql"));
        assert_eq!(schema.tables.len(), 2);
        assert_eq!(schema.relations.len(), 1);
        assert!(schema.diagnostics.iter().any(|d| d.kind == "pii-column"));
        assert!(schema.diagnostics.iter().any(|d| d.kind == "add-not-null-no-default"));
        assert!(schema.health_score < 100);
        assert!(!schema.health_breakdown.is_empty());

        let timeline = scan_db_migration_timeline(dir.path());
        assert_eq!(timeline.len(), 2);
        assert_eq!(timeline[0].added_tables.len(), 2);
        assert_eq!(timeline[1].modified_tables, vec!["orders"]);
        assert!(!schema.databases.is_empty());
        assert_eq!(schema.seed_order.len(), 2);
        // Parent table (`users`) must come before dependent (`orders`)
        assert_eq!(schema.seed_order[0], "users");
        assert_eq!(schema.seed_order[1], "orders");
    }

    #[test]
    fn detects_column_renames_and_duplicate_migration_sequences() {
        let base = vec![DbTable {
            name: "users".to_string(),
            source_path: "schema.sql".to_string(),
            line: 1,
            columns: vec![DbColumn {
                name: "user_name".to_string(),
                col_type: "TEXT".to_string(),
                nullable: false,
                primary_key: false,
                unique: false,
                default_value: None,
                pii_category: None,
                foreign_key: None,
            }],
            primary_key: Vec::new(),
            indexes: Vec::new(),
            comment: None,
            schema_namespace: None,
            is_join_table: false,
            rls_enabled: false,
            policies: Vec::new(),
        }];
        let curr = vec![DbTable {
            name: "users".to_string(),
            source_path: "schema.sql".to_string(),
            line: 1,
            columns: vec![DbColumn {
                name: "username".to_string(),
                col_type: "TEXT".to_string(),
                nullable: false,
                primary_key: false,
                unique: false,
                default_value: None,
                pii_category: None,
                foreign_key: None,
            }],
            primary_key: Vec::new(),
            indexes: Vec::new(),
            comment: None,
            schema_namespace: None,
            is_join_table: false,
            rls_enabled: false,
            policies: Vec::new(),
        }];
        let diff = diff_db_schemas(&base, &curr, "HEAD");
        assert_eq!(diff.tables[0].renamed_columns, vec!["user_name -> username"]);
        assert!(!diff.tables[0].destructive);
    }

    #[test]
    fn discovers_and_parses_mongoose_models_at_root() {
        let dir = tempfile::tempdir().unwrap();
        let models = dir.path().join("models");
        fs::create_dir_all(&models).unwrap();
        fs::write(
            models.join("user.js"),
            r#"
            const mongoose = require('mongoose');
            const userSchema = new mongoose.Schema({
                name: String,
                email: { type: String, required: [true, 'Email is required'], unique: true },
                roles: [String],
                team: { type: mongoose.Schema.Types.ObjectId, ref: 'Team', required: true },
            }, { timestamps: true });
            module.exports = mongoose.model('User', userSchema);
            "#,
        )
        .unwrap();
        fs::write(
            models.join("post.ts"),
            r#"
            import mongoose, { Schema } from 'mongoose';
            interface IPost { title: string; author: mongoose.Types.ObjectId; }
            const postSchema = new Schema<IPost>({
                title: { type: String, required: true },
                author: { type: Schema.Types.ObjectId, ref: 'User' },
                tags: [{ type: String }],
            });
            export default mongoose.models.Post || mongoose.model<IPost>('Post', postSchema);
            "#,
        )
        .unwrap();
        fs::write(
            models.join("team.cjs"),
            r#"
            const { model, Schema } = require('mongoose');
            module.exports = model('Team', new Schema({
                title: String,
                members: [{ type: Schema.Types.ObjectId, ref: 'User' }],
            }));
            "#,
        )
        .unwrap();

        let schema = scan_db_schema(dir.path());
        assert_eq!(schema.dialect.as_deref(), Some("mongodb"));
        let names: Vec<&str> = schema.tables.iter().map(|t| t.name.as_str()).collect();
        assert!(names.contains(&"User"), "missing User in {names:?}");
        assert!(names.contains(&"Post"), "missing Post in {names:?}");
        assert!(names.contains(&"Team"), "missing Team in {names:?}");

        let user = schema.tables.iter().find(|t| t.name == "User").unwrap();
        let name_col = user.columns.iter().find(|c| c.name == "name").unwrap();
        assert_eq!(name_col.col_type, "String");
        let email_col = user.columns.iter().find(|c| c.name == "email").unwrap();
        assert!(!email_col.nullable);
        assert!(email_col.unique);
        let roles_col = user.columns.iter().find(|c| c.name == "roles").unwrap();
        assert_eq!(roles_col.col_type, "String[]");

        assert!(schema.relations.iter().any(|r| r.from_table == "User" && r.to_table == "Team"));
        assert!(schema.relations.iter().any(|r| r.from_table == "Post" && r.to_table == "User"));
        assert!(schema.relations.iter().any(|r| r.from_table == "Team" && r.to_table == "User"));
    }

    #[test]
    fn parses_mongoose_schema_with_ts_type_annotation() {
        let dir = tempfile::tempdir().unwrap();
        let models = dir.path().join("models");
        fs::create_dir_all(&models).unwrap();
        fs::write(
            models.join("consultation.ts"),
            r#"
            import mongoose, { Schema, Document } from 'mongoose';

            export interface IConsultation extends Document {
              fullName: string;
              phone: string;
              email?: string;
              service: string;
              message?: string;
              status: 'new' | 'contacted' | 'resolved';
              notes?: string;
              createdAt: Date;
            }

            const ConsultationSchema: Schema = new Schema(
              {
                fullName: { type: String, required: true, trim: true },
                phone: { type: String, required: true, trim: true },
                email: { type: String, trim: true, default: '' },
                service: { type: String, required: true, trim: true },
                message: { type: String, default: '' },
                status: {
                  type: String,
                  enum: ['new', 'contacted', 'resolved'],
                  default: 'new',
                },
                notes: { type: String, default: '' },
              },
              {
                timestamps: true,
              }
            );

            ConsultationSchema.index({ createdAt: -1 });
            ConsultationSchema.index({ status: 1, createdAt: -1 });

            export const Consultation =
              mongoose.models.Consultation ||
              mongoose.model<IConsultation>('Consultation', ConsultationSchema);
            "#,
        )
        .unwrap();

        let schema = scan_db_schema(dir.path());
        assert_eq!(schema.dialect.as_deref(), Some("mongodb"));
        let consultation = schema
            .tables
            .iter()
            .find(|t| t.name == "Consultation")
            .expect("Consultation table not detected");
        assert!(consultation.columns.iter().any(|c| c.name == "fullName"));
        assert!(consultation.columns.iter().any(|c| c.name == "status"));
    }
}
