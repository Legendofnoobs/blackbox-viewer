use std::fs;
use std::path::Path;
use std::time::Instant;

use bb_protocol::{FileCategory, FileVisibility, Language, ScanResult, ScanStats, ScannedFile};
use ignore::WalkBuilder;
use serde::Deserialize;
use thiserror::Error;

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
}

impl BlackboxConfig {
    pub fn load_from_root(root: &Path) -> Self {
        let cfg_path = root.join(".blackboxrc.json");
        let Ok(raw) = fs::read_to_string(cfg_path) else {
            return Self::default();
        };
        serde_json::from_str(&raw).unwrap_or_default()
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

/// Maximum file size (2 MB) for line counting.
const MAX_LINE_COUNT_BYTES: u64 = 2 * 1024 * 1024;

/// Scans a repository root and returns classified files sorted by relative path.
pub fn scan_repository(root: &Path, include_hidden: bool) -> Result<ScanResult, ScanError> {
    if !root.exists() {
        return Err(ScanError::RootNotFound(root.display().to_string()));
    }
    if !root.is_dir() {
        return Err(ScanError::NotADirectory(root.display().to_string()));
    }

    let start = Instant::now();
    let canonical_root = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let config = BlackboxConfig::load_from_root(&canonical_root);
    let extra_exclude_dirs: Vec<String> = config
        .exclude_dirs
        .iter()
        .map(|s| s.to_lowercase())
        .collect();
    let extra_exclude_files: Vec<String> = config
        .exclude_files
        .iter()
        .map(|s| s.to_lowercase())
        .collect();
    let hide_patterns: Vec<String> = config
        .hide_patterns
        .iter()
        .map(|s| s.to_lowercase())
        .collect();

    let walker = WalkBuilder::new(&canonical_root)
        .hidden(false)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .filter_entry(move |entry| {
            let file_name = entry.file_name().to_string_lossy().to_lowercase();
            if entry.file_type().is_some_and(|ft| ft.is_dir()) {
                return !EXCLUDED_DIRS.contains(&file_name.as_str())
                    && !extra_exclude_dirs.iter().any(|d| d == &file_name);
            }
            !EXCLUDED_FILES.contains(&file_name.as_str())
                && !extra_exclude_files.iter().any(|f| f == &file_name)
        })
        .build();

    let mut files = Vec::new();
    let mut shown_files: u32 = 0;
    let mut hidden_files: u32 = 0;
    let mut total_lines: u32 = 0;

    for result in walker.flatten() {
        let path = result.path();
        if !path.is_file() {
            continue;
        }

        let rel = match path.strip_prefix(&canonical_root) {
            Ok(p) => p,
            Err(_) => continue,
        };

        let relative_path = to_posix_string(rel);
        let name = rel
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let directory = rel
            .parent()
            .map(to_posix_string)
            .unwrap_or_default();

        let size_bytes = result.metadata().map(|m| m.len()).unwrap_or(0);
        let language = detect_language(&name);
        let rel_lower = relative_path.to_lowercase();
        let (category, visibility) = if hide_patterns.iter().any(|p| rel_lower.contains(p)) {
            (FileCategory::Generated, FileVisibility::HiddenByDefault)
        } else {
            classify_file(&relative_path, &name, language)
        };

        match visibility {
            FileVisibility::Shown => shown_files += 1,
            FileVisibility::HiddenByDefault => hidden_files += 1,
        }

        if !include_hidden && visibility == FileVisibility::HiddenByDefault {
            continue;
        }

        let line_count = if size_bytes <= MAX_LINE_COUNT_BYTES && is_text_language(language) {
            count_lines(path)
        } else {
            0
        };
        total_lines += line_count;

        files.push(ScannedFile {
            relative_path,
            name,
            directory,
            size_bytes,
            line_count,
            language,
            category,
            visibility,
        });
    }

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

fn classify_file(relative_path: &str, name: &str, language: Language) -> (FileCategory, FileVisibility) {
    let rel_lower = relative_path.to_lowercase();
    let name_lower = name.to_lowercase();

    // Generated files
    if rel_lower.contains("/bindings/")
        || rel_lower.starts_with("bindings/")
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
        return (FileCategory::Asset, FileVisibility::HiddenByDefault);
    }

    // Architectural role classification for application source files
    let role = classify_source_role(&rel_lower, &name_lower, language);
    (role, FileVisibility::Shown)
}

fn is_config_file(name_lower: &str, language: Language) -> bool {
    if name_lower.starts_with('.')
        || name_lower == "dockerfile"
        || name_lower == "makefile"
        || name_lower == "procfile"
        || name_lower == "justfile"
        || matches!(language, Language::Json | Language::Yaml | Language::Toml)
    {
        return true;
    }

    let config_markers = [
        ".config.",
        "tsconfig",
        "eslint",
        "prettier",
        "vite.config",
        "vitest.config",
        "jest.config",
        "webpack.config",
        "rollup.config",
        "tailwind.config",
        "postcss.config",
        "next.config",
        "babel.config",
        "tsup.config",
        "setup.py",
        "conftest.py",
        "build.rs",
    ];

    config_markers.iter().any(|m| name_lower.contains(m))
}

fn is_test_file(rel_lower: &str, name_lower: &str) -> bool {
    rel_lower.contains("/__tests__/")
        || rel_lower.starts_with("__tests__/")
        || rel_lower.contains("/tests/")
        || rel_lower.starts_with("tests/")
        || name_lower.contains(".test.")
        || name_lower.contains(".spec.")
        || name_lower.ends_with("_test.py")
        || name_lower.starts_with("test_")
        || name_lower.ends_with("_test.go")
        || name_lower.ends_with("_test.rs")
}

fn classify_source_role(rel_lower: &str, name_lower: &str, language: Language) -> FileCategory {
    if matches!(language, Language::Sql)
        || rel_lower.contains("/models/")
        || rel_lower.contains("/schema/")
        || rel_lower.contains("/schemas/")
        || rel_lower.contains("/entities/")
        || name_lower.contains("schema.")
        || name_lower.contains("model.")
    {
        return FileCategory::DataOrSchema;
    }

    if rel_lower.contains("/routes/")
        || rel_lower.contains("/routers/")
        || name_lower == "route.ts"
        || name_lower == "route.js"
        || name_lower == "urls.py"
        || name_lower.contains("router.")
        || name_lower.contains("routes.")
    {
        return FileCategory::RouteOrRouter;
    }

    if rel_lower.contains("/controllers/")
        || rel_lower.contains("/handlers/")
        || name_lower.contains("controller.")
        || name_lower.contains("handler.")
    {
        return FileCategory::ControllerOrHandler;
    }

    if rel_lower.contains("/api/")
        || rel_lower.contains("/clients/")
        || name_lower.contains("client.")
        || name_lower.contains("api.")
    {
        return FileCategory::ApiClient;
    }

    if rel_lower.contains("/services/")
        || name_lower.contains("service.")
    {
        return FileCategory::ServiceOrDomain;
    }

    if rel_lower.contains("/components/")
        || matches!(language, Language::Tsx | Language::Jsx)
    {
        if rel_lower.contains("/pages/") || rel_lower.contains("/app/") || name_lower.starts_with("page.") || name_lower.starts_with("layout.") {
            return FileCategory::PageOrEntry;
        }
        return FileCategory::UiComponent;
    }

    if matches!(
        name_lower,
        "main.rs" | "lib.rs" | "main.py" | "app.py" | "index.ts" | "index.js" | "server.ts" | "server.js" | "main.ts" | "main.go"
    ) || rel_lower.contains("/pages/")
    {
        return FileCategory::PageOrEntry;
    }

    if rel_lower.contains("/utils/")
        || rel_lower.contains("/helpers/")
        || rel_lower.contains("/lib/")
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

        // Hidden by default
        write_file(root, "package.json", "{\"name\":\"demo\"}\n");
        write_file(root, "tsconfig.json", "{}\n");
        write_file(root, "vite.config.ts", "export default {};\n");
        write_file(root, "README.md", "# Demo\n");
        write_file(root, "src/utils/math.test.ts", "test('ok', () => {});\n");

        // Shown by default
        write_file(root, "src/components/Button.tsx", "export function Button() {}\nline2\n");
        write_file(root, "src/api/orders.ts", "export const fetchOrders = () => {};\n");
        write_file(root, "backend/routes/orders.py", "def get_orders(): pass\n");
        write_file(root, "backend/controllers/order_controller.rs", "pub fn create() {}\n");
        write_file(root, "backend/services/order_service.ts", "export class OrderService {}\n");

        let shown_only = scan_repository(root, false).unwrap();
        assert_eq!(shown_only.stats.shown_files, 5);
        assert_eq!(shown_only.stats.hidden_files, 5);
        assert_eq!(shown_only.files.len(), 5);

        let paths: Vec<&str> = shown_only.files.iter().map(|f| f.relative_path.as_str()).collect();
        assert!(paths.contains(&"src/components/Button.tsx"));
        assert!(paths.contains(&"src/api/orders.ts"));
        assert!(paths.contains(&"backend/routes/orders.py"));
        assert!(paths.contains(&"backend/controllers/order_controller.rs"));
        assert!(paths.contains(&"backend/services/order_service.ts"));

        let button = shown_only.files.iter().find(|f| f.name == "Button.tsx").unwrap();
        assert_eq!(button.category, FileCategory::UiComponent);
        assert_eq!(button.language, Language::Tsx);
        assert_eq!(button.line_count, 2);

        let with_hidden = scan_repository(root, true).unwrap();
        assert_eq!(with_hidden.files.len(), 10);
    }

    #[test]
    fn respects_blackboxrc_config() {
        let dir = tempdir().unwrap();
        let root = dir.path();

        write_file(
            root,
            ".blackboxrc.json",
            r#"{"excludeDirs":["storybook-static"],"hidePatterns":["migrations/"]}"#,
        );
        write_file(root, "storybook-static/bundle.js", "console.log(1);");
        write_file(root, "db/migrations/001.sql", "CREATE TABLE t (id INT);");
        write_file(root, "src/app.ts", "export const ok = true;");

        let shown = scan_repository(root, false).unwrap();
        assert_eq!(shown.files.len(), 1);
        assert_eq!(shown.files[0].relative_path, "src/app.ts");

        let all = scan_repository(root, true).unwrap();
        assert!(!all.files.iter().any(|f| f.relative_path.contains("storybook-static")));
        assert!(all.files.iter().any(|f| f.relative_path == "db/migrations/001.sql"));
    }
}
