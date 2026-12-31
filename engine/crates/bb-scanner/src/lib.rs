use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use bb_protocol::{FileCategory, FileVisibility, Language, ScanResult, ScanStats, ScannedFile};
use ignore::{WalkBuilder, WalkState};
use serde::Deserialize;
use thiserror::Error;

pub mod frameworks;
pub use frameworks::{detect_frameworks, merge_route_frameworks};

/// Declarative architectural boundary rule from `.blackboxrc.json`.
/// Any import or route edge matching both `from` and `to` globs is flagged as a rule violation.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchitectureRule {
    #[serde(default)]
    pub name: Option<String>,
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub reason: Option<String>,
}

/// Optional user configuration loaded from `<root>/.blackboxrc.json`.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlackboxConfig {
    #[serde(default)]
    pub exclude_dirs: Vec<String>,
    #[serde(default)]
    pub exclude_files: Vec<String>,
    #[serde(default)]
    pub hide_patterns: Vec<String>,
    #[serde(default)]
    pub api_client_names: Vec<String>,
    #[serde(default)]
    pub rules: Vec<ArchitectureRule>,
}

impl BlackboxConfig {
    pub fn load_from_root(root: &Path) -> Self {
        Self::load_from_root_with_warning(root).0
    }

    pub fn load_from_root_with_warning(root: &Path) -> (Self, Option<String>) {
        let cfg_path = root.join(".blackboxrc.json");
        let Ok(raw) = fs::read_to_string(&cfg_path) else {
            return (Self::default(), None);
        };
        let cleaned = strip_bom(&raw);
        match serde_json::from_str(cleaned) {
            Ok(cfg) => (cfg, None),
            Err(err) => {
                let msg = format!("Failed to parse {}: {err}", cfg_path.display());
                eprintln!("[blackbox-engine] Warning: {msg}");
                (Self::default(), Some(msg))
            }
        }
    }
}

/// Strips a leading UTF-8 BOM (`\u{FEFF}`) if present.
pub fn strip_bom(text: &str) -> &str {
    text.strip_prefix('\u{FEFF}').unwrap_or(text)
}

/// Strips Windows verbatim path prefixes (`\\?\` / `\\?\UNC\`) returned by `fs::canonicalize()`.
pub fn normalize_canonical_path(path: PathBuf) -> PathBuf {
    let s = path.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path
    }
}

#[derive(Debug, Error)]
pub enum ScanError {
    #[error("Root path does not exist: {0}")]
    RootNotFound(String),
    #[error("Root path is not a directory: {0}")]
    NotADirectory(String),
}

/// Directories that are always excluded and never traversed.
const EXCLUDED_DIRS: &[&str] = &[
    ".git",
    ".blackbox",
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    ".next",
    ".nuxt",
    ".turbo",
    ".cache",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    "coverage",
    ".pnpm-store",
    ".idea",
    ".vscode-test",
    "vendor",
    ".gradle",
    "pods",
    ".terraform",
    ".svelte-kit",
    ".angular",
    ".dart_tool",
    "bin",
    "obj",
];

/// Lockfiles and noisy generated artifacts that are always skipped.
const EXCLUDED_FILES: &[&str] = &[
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "bun.lockb",
    "bun.lock",
    "cargo.lock",
    "poetry.lock",
    "pipfile.lock",
    "uv.lock",
    "composer.lock",
    "gemfile.lock",
    "go.sum",
    ".ds_store",
];

/// Maximum file size (2 MB) for line counting and text analysis.
pub const MAX_LINE_COUNT_BYTES: u64 = 2 * 1024 * 1024;

/// Scans a repository root and returns classified files sorted by relative path.
pub fn scan_repository(root: &Path, include_hidden: bool) -> Result<ScanResult, ScanError> {
    if !root.exists() {
        return Err(ScanError::RootNotFound(root.display().to_string()));
    }
    if !root.is_dir() {
        return Err(ScanError::NotADirectory(root.display().to_string()));
    }

    let start = Instant::now();
    let canonical_root =
        normalize_canonical_path(fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf()));
    let (config, config_warning) = BlackboxConfig::load_from_root_with_warning(&canonical_root);
    let mut warnings = Vec::new();
    if let Some(w) = config_warning {
        warnings.push(w);
    }
    let extra_exclude_dirs: HashSet<String> = config
        .exclude_dirs
        .iter()
        .map(|s| s.to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let extra_exclude_files: HashSet<String> = config
        .exclude_files
        .iter()
        .map(|s| s.to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let hide_patterns: Arc<Vec<String>> = Arc::new(
        config
            .hide_patterns
            .iter()
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty())
            .collect(),
    );

    let shared_acc: Arc<Mutex<(Vec<ScannedFile>, u32, u32, u32)>> =
        Arc::new(Mutex::new((Vec::new(), 0, 0, 0)));
    let canonical_root_arc = Arc::new(canonical_root.clone());

    let mut builder = WalkBuilder::new(&canonical_root);
    builder
        .hidden(false)
        .require_git(false)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .filter_entry(move |entry| {
            if entry.depth() == 0 {
                return true;
            }
            let file_name = entry.file_name().to_string_lossy().to_lowercase();
            if entry.file_type().is_some_and(|ft| ft.is_dir()) {
                return !EXCLUDED_DIRS.contains(&file_name.as_str())
                    && !extra_exclude_dirs.contains(&file_name);
            }
            !EXCLUDED_FILES.contains(&file_name.as_str())
                && !extra_exclude_files.contains(&file_name)
        });

    struct ThreadAcc {
        shared: Arc<Mutex<(Vec<ScannedFile>, u32, u32, u32)>>,
        files: Vec<ScannedFile>,
        shown: u32,
        hidden: u32,
        lines: u32,
    }
    impl Drop for ThreadAcc {
        fn drop(&mut self) {
            if let Ok(mut guard) = self.shared.lock() {
                guard.0.append(&mut self.files);
                guard.1 += self.shown;
                guard.2 += self.hidden;
                guard.3 += self.lines;
            }
        }
    }

    builder.build_parallel().run(|| {
        let mut local = ThreadAcc {
            shared: Arc::clone(&shared_acc),
            files: Vec::new(),
            shown: 0,
            hidden: 0,
            lines: 0,
        };
        let root_ref = Arc::clone(&canonical_root_arc);
        let hide_ref = Arc::clone(&hide_patterns);

        Box::new(move |result| {
            let entry = match result {
                Ok(e) => e,
                Err(_) => return WalkState::Continue,
            };
            // Do not follow symlinks that could escape the workspace root
            if !entry.file_type().is_some_and(|ft| ft.is_file()) {
                return WalkState::Continue;
            }
            let path = entry.path();
            let rel = match path.strip_prefix(root_ref.as_path()) {
                Ok(p) => p,
                Err(_) => return WalkState::Continue,
            };

            let relative_path = to_posix_string(rel);
            let name = rel
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            let directory = rel.parent().map(to_posix_string).unwrap_or_default();

            let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
            let language = detect_language(&name);
            let rel_lower = relative_path.to_lowercase();
            let (base_category, base_visibility) = classify_file(&relative_path, &name, language);
            let (category, visibility) = if hide_ref.iter().any(|p| rel_lower.contains(p)) {
                // Preserve the file's real architectural category when hidden via .blackboxrc.json
                (base_category, FileVisibility::HiddenByDefault)
            } else {
                (base_category, base_visibility)
            };

            match visibility {
                FileVisibility::Shown => local.shown += 1,
                FileVisibility::HiddenByDefault => local.hidden += 1,
            }

            if !include_hidden && visibility == FileVisibility::HiddenByDefault {
                return WalkState::Continue;
            }

            let line_count = if size_bytes <= MAX_LINE_COUNT_BYTES && is_text_language(language) {
                count_lines(path)
            } else {
                0
            };
            local.lines += line_count;

            local.files.push(ScannedFile {
                relative_path,
                name,
                directory,
                size_bytes,
                line_count,
                language,
                category,
                visibility,
            });
            WalkState::Continue
        })
    });

    let (mut files, shown_files, hidden_files, total_lines) = shared_acc
        .lock()
        .map(|mut g| (std::mem::take(&mut g.0), g.1, g.2, g.3))
        .unwrap_or_default();

    files.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));

    let stats = ScanStats {
        total_files: shown_files + hidden_files,
        shown_files,
        hidden_files,
        total_lines,
        scan_duration_ms: start.elapsed().as_millis() as u32,
    };

    Ok(ScanResult {
        root_path: canonical_root.display().to_string(),
        files,
        stats,
        warnings,
    })
}

/// Scans and classifies a single file relative to `root`, returning `None` if excluded/missing.
pub fn scan_single_file(
    root: &Path,
    relative_path: &str,
    include_hidden: bool,
) -> Option<ScannedFile> {
    let canonical_root =
        normalize_canonical_path(fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf()));
    let rel = Path::new(relative_path);
    if rel.is_absolute()
        || rel.components().any(|c| {
            matches!(
                c,
                std::path::Component::ParentDir
                    | std::path::Component::RootDir
                    | std::path::Component::Prefix(_)
            )
        })
    {
        return None;
    }
    let full = canonical_root.join(rel);
    if !full.is_file() {
        return None;
    }
    let canon_file = normalize_canonical_path(fs::canonicalize(&full).ok()?);
    if !canon_file.starts_with(&canonical_root) {
        return None;
    }
    let config = BlackboxConfig::load_from_root(&canonical_root);
    let extra_exclude_dirs: Vec<String> = config
        .exclude_dirs
        .iter()
        .map(|s| s.to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let extra_exclude_files: Vec<String> = config
        .exclude_files
        .iter()
        .map(|s| s.to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let hide_patterns: Vec<String> = config
        .hide_patterns
        .iter()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();

    let clean_rel = canon_file.strip_prefix(&canonical_root).ok()?;
    let rel_posix = to_posix_string(clean_rel);
    let name = clean_rel
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let name_lower = name.to_lowercase();
    if EXCLUDED_FILES.contains(&name_lower.as_str())
        || extra_exclude_files.iter().any(|f| f == &name_lower)
    {
        return None;
    }
    let directory = clean_rel.parent().map(to_posix_string).unwrap_or_default();
    for seg in directory.split('/').filter(|s| !s.is_empty()) {
        let seg_lower = seg.to_lowercase();
        if EXCLUDED_DIRS.contains(&seg_lower.as_str())
            || extra_exclude_dirs.iter().any(|d| d == &seg_lower)
        {
            return None;
        }
    }

    let size_bytes = fs::metadata(&canon_file).map(|m| m.len()).unwrap_or(0);
    let language = detect_language(&name);
    let rel_lower = rel_posix.to_lowercase();
    let (base_category, base_visibility) = classify_file(&rel_posix, &name, language);
    let (category, visibility) = if hide_patterns.iter().any(|p| rel_lower.contains(p)) {
        (base_category, FileVisibility::HiddenByDefault)
    } else {
        (base_category, base_visibility)
    };
    if !include_hidden && visibility == FileVisibility::HiddenByDefault {
        return None;
    }
    let line_count = if size_bytes <= MAX_LINE_COUNT_BYTES && is_text_language(language) {
        count_lines(&canon_file)
    } else {
        0
    };
    Some(ScannedFile {
        relative_path: rel_posix,
        name,
        directory,
        size_bytes,
        line_count,
        language,
        category,
        visibility,
    })
}

fn to_posix_string(path: &Path) -> String {
    path.components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

fn detect_language(filename: &str) -> Language {
    let lower = filename.to_lowercase();
    if let Some((_, ext)) = lower.rsplit_once('.') {
        match ext {
            "ts" | "mts" | "cts" => Language::TypeScript,
            "tsx" => Language::Tsx,
            "js" | "mjs" | "cjs" => Language::JavaScript,
            "jsx" => Language::Jsx,
            "py" | "pyi" => Language::Python,
            "rs" => Language::Rust,
            "go" => Language::Go,
            "java" => Language::Java,
            "cs" => Language::CSharp,
            "json" | "jsonc" => Language::Json,
            "yml" | "yaml" => Language::Yaml,
            "toml" => Language::Toml,
            "md" | "mdx" => Language::Markdown,
            "css" | "scss" | "sass" | "less" => Language::Css,
            "html" | "htm" => Language::Html,
            "sql" => Language::Sql,
            _ => Language::Other,
        }
    } else {
        Language::Other
    }
}

fn is_text_language(lang: Language) -> bool {
    !matches!(lang, Language::Other)
}

fn in_dir(rel_lower: &str, dir: &str) -> bool {
    let needle = format!("/{dir}/");
    let prefix = format!("{dir}/");
    rel_lower.starts_with(&prefix) || rel_lower.contains(&needle)
}

fn classify_file(relative_path: &str, name: &str, language: Language) -> (FileCategory, FileVisibility) {
    let rel_lower = relative_path.to_lowercase();
    let name_lower = name.to_lowercase();

    // Generated files
    if in_dir(&rel_lower, "bindings")
        || name_lower.ends_with(".d.ts")
        || name_lower.ends_with(".pb.go")
        || name_lower.ends_with("_pb2.py")
        || name_lower.ends_with(".generated.ts")
        || name_lower.ends_with(".min.js")
        || name_lower.ends_with(".min.css")
        || name_lower.ends_with(".map")
    {
        return (FileCategory::Generated, FileVisibility::HiddenByDefault);
    }

    // Documentation
    if language == Language::Markdown
        || name_lower == "license"
        || name_lower.starts_with("license.")
        || name_lower.starts_with("readme")
        || name_lower.starts_with("changelog")
    {
        return (FileCategory::Docs, FileVisibility::HiddenByDefault);
    }

    // Config & setup files
    if is_config_file(&name_lower, language) {
        return (FileCategory::Config, FileVisibility::HiddenByDefault);
    }

    // Test files
    if is_test_file(&rel_lower, &name_lower) {
        return (FileCategory::Test, FileVisibility::HiddenByDefault);
    }

    // Non-code assets
    if matches!(language, Language::Other | Language::Css) {
        if name_lower.ends_with(".prisma") {
            return (FileCategory::DataOrSchema, FileVisibility::Shown);
        }
        return (FileCategory::Asset, FileVisibility::HiddenByDefault);
    }

    // Architectural role classification for application source files
    let role = classify_source_role(&rel_lower, &name_lower, language);
    (role, FileVisibility::Shown)
}

fn is_config_file(name_lower: &str, language: Language) -> bool {
    if name_lower.starts_with('.')
        || name_lower == "dockerfile"
        || name_lower.starts_with("dockerfile.")
        || name_lower == "makefile"
        || name_lower.starts_with("makefile.")
        || name_lower == "procfile"
        || name_lower == "justfile"
        || matches!(language, Language::Json | Language::Yaml | Language::Toml)
    {
        return true;
    }

    if name_lower.contains(".config.")
        || (name_lower.starts_with("tsconfig") && name_lower.ends_with(".json"))
        || (name_lower.starts_with("jsconfig") && name_lower.ends_with(".json"))
        || name_lower.starts_with("eslint.config.")
        || name_lower.starts_with("prettier.config.")
        || name_lower == "setup.py"
        || name_lower == "conftest.py"
        || name_lower == "build.rs"
    {
        return true;
    }

    false
}

fn is_test_file(rel_lower: &str, name_lower: &str) -> bool {
    in_dir(rel_lower, "__tests__")
        || in_dir(rel_lower, "tests")
        || name_lower.contains(".test.")
        || name_lower.contains(".spec.")
        || name_lower.ends_with("_test.py")
        || name_lower.starts_with("test_")
        || name_lower.ends_with("_test.go")
        || name_lower.ends_with("_test.rs")
}

fn classify_source_role(rel_lower: &str, name_lower: &str, language: Language) -> FileCategory {
    if matches!(language, Language::Sql)
        || in_dir(rel_lower, "models")
        || in_dir(rel_lower, "schema")
        || in_dir(rel_lower, "schemas")
        || in_dir(rel_lower, "entities")
        || name_lower.contains("schema.")
        || name_lower.contains("model.")
    {
        return FileCategory::DataOrSchema;
    }

    if in_dir(rel_lower, "routes")
        || in_dir(rel_lower, "routers")
        || name_lower == "route.ts"
        || name_lower == "route.js"
        || name_lower == "urls.py"
        || name_lower.contains("router.")
        || name_lower.contains("routes.")
    {
        return FileCategory::RouteOrRouter;
    }

    if in_dir(rel_lower, "controllers")
        || in_dir(rel_lower, "handlers")
        || name_lower.contains("controller.")
        || name_lower.contains("handler.")
    {
        return FileCategory::ControllerOrHandler;
    }

    if in_dir(rel_lower, "api")
        || in_dir(rel_lower, "clients")
        || name_lower.ends_with("api.ts")
        || name_lower.ends_with("api.tsx")
        || name_lower.ends_with("api.js")
        || name_lower.ends_with("api.jsx")
        || name_lower.ends_with("apiclient.ts")
        || name_lower.ends_with("apiclient.js")
        || name_lower == "client.ts"
        || name_lower == "client.js"
        || name_lower == "api.ts"
        || name_lower == "api.js"
    {
        return FileCategory::ApiClient;
    }

    if in_dir(rel_lower, "services") || name_lower.contains("service.") {
        return FileCategory::ServiceOrDomain;
    }

    if in_dir(rel_lower, "components") || matches!(language, Language::Tsx | Language::Jsx) {
        let is_next_entry = in_dir(rel_lower, "app")
            && (name_lower.starts_with("page.")
                || name_lower.starts_with("layout.")
                || name_lower.starts_with("loading.")
                || name_lower.starts_with("error.")
                || name_lower.starts_with("not-found.")
                || name_lower.starts_with("template."));
        if in_dir(rel_lower, "pages") || is_next_entry {
            return FileCategory::PageOrEntry;
        }
        return FileCategory::UiComponent;
    }

    // Shared library/barrel files stay Source (not PageOrEntry rank 0) to avoid false backwards edges
    if matches!(
        name_lower,
        "main.rs"
            | "main.py"
            | "app.py"
            | "server.ts"
            | "server.js"
            | "main.ts"
            | "main.go"
            | "extension.ts"
            | "extension.js"
            | "index.html"
    ) || in_dir(rel_lower, "pages")
    {
        return FileCategory::PageOrEntry;
    }

    if in_dir(rel_lower, "utils")
        || in_dir(rel_lower, "helpers")
        || in_dir(rel_lower, "lib")
        || name_lower.contains("util.")
        || name_lower.contains("helper.")
    {
        return FileCategory::Utility;
    }

    FileCategory::Source
}

fn count_lines(path: &Path) -> u32 {
    match fs::read(path) {
        Ok(bytes) => {
            if bytes.is_empty() {
                return 0;
            }
            let newlines = bytes.iter().filter(|&&b| b == b'\n').count() as u32;
            if *bytes.last().unwrap() == b'\n' {
                newlines
            } else {
                newlines + 1
            }
        }
        Err(_) => 0,
    }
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
    fn filters_noise_and_classifies_roles() {
        let dir = tempdir().unwrap();
        let root = dir.path();

        // Always excluded
        write_file(root, "node_modules/react/index.js", "module.exports = {};");
        write_file(root, "target/debug/app", "binary");
        write_file(root, "pnpm-lock.yaml", "lockfileVersion: '9.0'");
        write_file(root, ".blackbox/workspace.json", "{}");

        // Hidden by default
        write_file(root, "package.json", "{\"name\":\"demo\"}\n");
        write_file(root, "tsconfig.json", "{}\n");
        write_file(root, "vite.config.ts", "export default {};\n");
        write_file(root, "Dockerfile.prod", "FROM node:20\n");
        write_file(root, "README.md", "# Demo\n");
        write_file(root, "src/utils/math.test.ts", "test('ok', () => {});\n");

        // Shown by default (including root-level architectural dirs)
        write_file(root, "src/components/Button.tsx", "export function Button() {}\nline2\n");
        write_file(root, "src/app/components/Card.tsx", "export function Card() {}\n");
        write_file(root, "src/api/orders.ts", "export const fetchOrders = () => {};\n");
        write_file(root, "routes/orders.py", "def get_orders(): pass\n");
        write_file(root, "backend/controllers/order_controller.rs", "pub fn create() {}\n");
        write_file(root, "backend/services/order_service.ts", "export class OrderService {}\n");
        write_file(root, "src/eslint_runner.ts", "export function run() {}\n");
        write_file(root, "src/lib.rs", "pub fn helper() {}\n");

        let shown_only = scan_repository(root, false).unwrap();
        assert_eq!(shown_only.stats.shown_files, 8);
        assert_eq!(shown_only.stats.hidden_files, 6);
        assert_eq!(shown_only.files.len(), 8);

        let button = shown_only.files.iter().find(|f| f.name == "Button.tsx").unwrap();
        assert_eq!(button.category, FileCategory::UiComponent);
        assert_eq!(button.language, Language::Tsx);
        assert_eq!(button.line_count, 2);

        let card = shown_only.files.iter().find(|f| f.name == "Card.tsx").unwrap();
        assert_eq!(card.category, FileCategory::UiComponent);

        let routes = shown_only.files.iter().find(|f| f.relative_path == "routes/orders.py").unwrap();
        assert_eq!(routes.category, FileCategory::RouteOrRouter);

        let lib = shown_only.files.iter().find(|f| f.relative_path == "src/lib.rs").unwrap();
        assert_eq!(lib.category, FileCategory::Source);

        let with_hidden = scan_repository(root, true).unwrap();
        assert_eq!(with_hidden.files.len(), 14);
    }

    #[test]
    fn respects_blackboxrc_config_and_preserves_category() {
        let dir = tempdir().unwrap();
        let root = dir.path();

        write_file(
            root,
            ".blackboxrc.json",
            r#"{"excludeDirs":["storybook-static"],"hidePatterns":["migrations/",""]}"#,
        );
        write_file(root, "storybook-static/bundle.js", "console.log(1);");
        write_file(root, "db/migrations/001.sql", "CREATE TABLE t (id INT);");
        write_file(root, "src/app.ts", "export const ok = true;");

        let shown = scan_repository(root, false).unwrap();
        assert_eq!(shown.files.len(), 1);
        assert_eq!(shown.files[0].relative_path, "src/app.ts");
        assert!(shown.warnings.is_empty());

        let all = scan_repository(root, true).unwrap();
        assert!(!all.files.iter().any(|f| f.relative_path.contains("storybook-static")));
        let mig = all.files.iter().find(|f| f.relative_path == "db/migrations/001.sql").unwrap();
        assert_eq!(mig.category, FileCategory::DataOrSchema);
        assert_eq!(mig.visibility, FileVisibility::HiddenByDefault);
    }

    #[test]
    fn respects_gitignore_without_git_and_warns_on_bad_config() {
        let dir = tempdir().unwrap();
        let root = dir.path();

        write_file(root, ".gitignore", "ignored_dir/\n");
        write_file(root, "ignored_dir/skip.ts", "export const nope = 1;");
        write_file(root, ".blackboxrc.json", "{ invalid json");
        write_file(root, "vendor/lib.go", "package vendor");
        write_file(root, "src/keep.ts", "export const yes = 1;");

        let res = scan_repository(root, true).unwrap();
        assert!(!res.files.iter().any(|f| f.relative_path.contains("ignored_dir")));
        assert!(!res.files.iter().any(|f| f.relative_path.contains("vendor/")));
        assert!(res.files.iter().any(|f| f.relative_path == "src/keep.ts"));
        assert_eq!(res.warnings.len(), 1);
        assert!(res.warnings[0].contains(".blackboxrc.json"));
    }
}
