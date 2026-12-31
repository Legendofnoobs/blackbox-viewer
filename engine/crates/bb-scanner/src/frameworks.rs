use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::Path;

use bb_protocol::{DetectedFramework, FrameworkKind, HttpEndpoint};
use ignore::WalkBuilder;

use crate::{normalize_canonical_path, strip_bom, EXCLUDED_DIRS};

struct Rule {
    needle: &'static str,
    id: &'static str,
    name: &'static str,
    kind: FrameworkKind,
}

const JS_PACKAGES: &[Rule] = &[
    // Fullstack / meta-frameworks
    Rule { needle: "next", id: "nextjs", name: "Next.js", kind: FrameworkKind::Fullstack },
    Rule { needle: "nuxt", id: "nuxt", name: "Nuxt", kind: FrameworkKind::Fullstack },
    Rule { needle: "@sveltejs/kit", id: "sveltekit", name: "SvelteKit", kind: FrameworkKind::Fullstack },
    Rule { needle: "@remix-run/react", id: "remix", name: "Remix", kind: FrameworkKind::Fullstack },
    Rule { needle: "@remix-run/node", id: "remix", name: "Remix", kind: FrameworkKind::Fullstack },
    Rule { needle: "@remix-run/dev", id: "remix", name: "Remix", kind: FrameworkKind::Fullstack },
    Rule { needle: "astro", id: "astro", name: "Astro", kind: FrameworkKind::Fullstack },
    Rule { needle: "@solidjs/start", id: "solidstart", name: "SolidStart", kind: FrameworkKind::Fullstack },
    Rule { needle: "@builder.io/qwik-city", id: "qwik-city", name: "Qwik City", kind: FrameworkKind::Fullstack },
    Rule { needle: "react-router", id: "react-router", name: "React Router", kind: FrameworkKind::Frontend },
    // Frontend
    Rule { needle: "react", id: "react", name: "React", kind: FrameworkKind::Frontend },
    Rule { needle: "vue", id: "vue", name: "Vue", kind: FrameworkKind::Frontend },
    Rule { needle: "svelte", id: "svelte", name: "Svelte", kind: FrameworkKind::Frontend },
    Rule { needle: "@angular/core", id: "angular", name: "Angular", kind: FrameworkKind::Frontend },
    Rule { needle: "solid-js", id: "solid", name: "SolidJS", kind: FrameworkKind::Frontend },
    Rule { needle: "preact", id: "preact", name: "Preact", kind: FrameworkKind::Frontend },
    Rule { needle: "@builder.io/qwik", id: "qwik", name: "Qwik", kind: FrameworkKind::Frontend },
    // Mobile / desktop
    Rule { needle: "react-native", id: "react-native", name: "React Native", kind: FrameworkKind::Mobile },
    Rule { needle: "expo", id: "expo", name: "Expo", kind: FrameworkKind::Mobile },
    Rule { needle: "electron", id: "electron", name: "Electron", kind: FrameworkKind::Mobile },
    Rule { needle: "@tauri-apps/api", id: "tauri", name: "Tauri", kind: FrameworkKind::Mobile },
    // Backend
    Rule { needle: "express", id: "express", name: "Express", kind: FrameworkKind::Backend },
    Rule { needle: "fastify", id: "fastify", name: "Fastify", kind: FrameworkKind::Backend },
    Rule { needle: "@nestjs/core", id: "nestjs", name: "NestJS", kind: FrameworkKind::Backend },
    Rule { needle: "hono", id: "hono", name: "Hono", kind: FrameworkKind::Backend },
    Rule { needle: "koa", id: "koa", name: "Koa", kind: FrameworkKind::Backend },
    Rule { needle: "@hapi/hapi", id: "hapi", name: "Hapi", kind: FrameworkKind::Backend },
    Rule { needle: "elysia", id: "elysia", name: "Elysia", kind: FrameworkKind::Backend },
    Rule { needle: "@trpc/server", id: "trpc", name: "tRPC", kind: FrameworkKind::Backend },
    Rule { needle: "graphql", id: "graphql", name: "GraphQL", kind: FrameworkKind::Backend },
    Rule { needle: "apollo-server", id: "apollo", name: "Apollo Server", kind: FrameworkKind::Backend },
    Rule { needle: "socket.io", id: "socketio", name: "Socket.IO", kind: FrameworkKind::Backend },
    Rule { needle: "bullmq", id: "bullmq", name: "BullMQ", kind: FrameworkKind::Backend },
    // ORM / DB
    Rule { needle: "@prisma/client", id: "prisma", name: "Prisma", kind: FrameworkKind::Orm },
    Rule { needle: "prisma", id: "prisma", name: "Prisma", kind: FrameworkKind::Orm },
    Rule { needle: "drizzle-orm", id: "drizzle", name: "Drizzle", kind: FrameworkKind::Orm },
    Rule { needle: "typeorm", id: "typeorm", name: "TypeORM", kind: FrameworkKind::Orm },
    Rule { needle: "mongoose", id: "mongoose", name: "Mongoose", kind: FrameworkKind::Orm },
    Rule { needle: "sequelize", id: "sequelize", name: "Sequelize", kind: FrameworkKind::Orm },
    // Styling
    Rule { needle: "tailwindcss", id: "tailwindcss", name: "Tailwind CSS", kind: FrameworkKind::Styling },
    // Build tools
    Rule { needle: "vite", id: "vite", name: "Vite", kind: FrameworkKind::BuildTool },
    Rule { needle: "webpack", id: "webpack", name: "Webpack", kind: FrameworkKind::BuildTool },
    Rule { needle: "esbuild", id: "esbuild", name: "esbuild", kind: FrameworkKind::BuildTool },
    Rule { needle: "turbo", id: "turborepo", name: "Turborepo", kind: FrameworkKind::BuildTool },
    // Testing
    Rule { needle: "vitest", id: "vitest", name: "Vitest", kind: FrameworkKind::Testing },
    Rule { needle: "jest", id: "jest", name: "Jest", kind: FrameworkKind::Testing },
    Rule { needle: "@playwright/test", id: "playwright", name: "Playwright", kind: FrameworkKind::Testing },
    Rule { needle: "cypress", id: "cypress", name: "Cypress", kind: FrameworkKind::Testing },
    Rule { needle: "mocha", id: "mocha", name: "Mocha", kind: FrameworkKind::Testing },
];

const PYTHON_PACKAGES: &[Rule] = &[
    Rule { needle: "fastapi", id: "fastapi", name: "FastAPI", kind: FrameworkKind::Backend },
    Rule { needle: "flask", id: "flask", name: "Flask", kind: FrameworkKind::Backend },
    Rule { needle: "django", id: "django", name: "Django", kind: FrameworkKind::Fullstack },
    Rule { needle: "starlette", id: "starlette", name: "Starlette", kind: FrameworkKind::Backend },
    Rule { needle: "litestar", id: "litestar", name: "Litestar", kind: FrameworkKind::Backend },
    Rule { needle: "tornado", id: "tornado", name: "Tornado", kind: FrameworkKind::Backend },
    Rule { needle: "sanic", id: "sanic", name: "Sanic", kind: FrameworkKind::Backend },
    Rule { needle: "celery", id: "celery", name: "Celery", kind: FrameworkKind::Backend },
    Rule { needle: "streamlit", id: "streamlit", name: "Streamlit", kind: FrameworkKind::Fullstack },
    Rule { needle: "gradio", id: "gradio", name: "Gradio", kind: FrameworkKind::Fullstack },
    Rule { needle: "sqlalchemy", id: "sqlalchemy", name: "SQLAlchemy", kind: FrameworkKind::Orm },
    Rule { needle: "sqlmodel", id: "sqlmodel", name: "SQLModel", kind: FrameworkKind::Orm },
    Rule { needle: "tortoise-orm", id: "tortoise-orm", name: "Tortoise ORM", kind: FrameworkKind::Orm },
    Rule { needle: "pydantic", id: "pydantic", name: "Pydantic", kind: FrameworkKind::Other },
    Rule { needle: "pytest", id: "pytest", name: "pytest", kind: FrameworkKind::Testing },
];

const RUST_CRATES: &[Rule] = &[
    Rule { needle: "axum", id: "axum", name: "Axum", kind: FrameworkKind::Backend },
    Rule { needle: "actix-web", id: "actix", name: "Actix Web", kind: FrameworkKind::Backend },
    Rule { needle: "rocket", id: "rocket", name: "Rocket", kind: FrameworkKind::Backend },
    Rule { needle: "warp", id: "warp", name: "Warp", kind: FrameworkKind::Backend },
    Rule { needle: "poem", id: "poem", name: "Poem", kind: FrameworkKind::Backend },
    Rule { needle: "tide", id: "tide", name: "Tide", kind: FrameworkKind::Backend },
    Rule { needle: "tonic", id: "tonic", name: "Tonic (gRPC)", kind: FrameworkKind::Backend },
    Rule { needle: "tokio", id: "tokio", name: "Tokio", kind: FrameworkKind::Other },
    Rule { needle: "sqlx", id: "sqlx", name: "SQLx", kind: FrameworkKind::Orm },
    Rule { needle: "diesel", id: "diesel", name: "Diesel", kind: FrameworkKind::Orm },
    Rule { needle: "sea-orm", id: "sea-orm", name: "SeaORM", kind: FrameworkKind::Orm },
    Rule { needle: "leptos", id: "leptos", name: "Leptos", kind: FrameworkKind::Fullstack },
    Rule { needle: "yew", id: "yew", name: "Yew", kind: FrameworkKind::Frontend },
    Rule { needle: "dioxus", id: "dioxus", name: "Dioxus", kind: FrameworkKind::Fullstack },
    Rule { needle: "tauri", id: "tauri", name: "Tauri", kind: FrameworkKind::Mobile },
    Rule { needle: "bevy", id: "bevy", name: "Bevy", kind: FrameworkKind::Other },
    Rule { needle: "tree-sitter", id: "tree-sitter", name: "Tree-sitter", kind: FrameworkKind::Other },
];

const GO_MODULES: &[Rule] = &[
    Rule { needle: "github.com/gin-gonic/gin", id: "gin", name: "Gin", kind: FrameworkKind::Backend },
    Rule { needle: "github.com/labstack/echo", id: "echo", name: "Echo", kind: FrameworkKind::Backend },
    Rule { needle: "github.com/gofiber/fiber", id: "fiber", name: "Fiber", kind: FrameworkKind::Backend },
    Rule { needle: "github.com/go-chi/chi", id: "chi", name: "Chi", kind: FrameworkKind::Backend },
    Rule { needle: "github.com/gorilla/mux", id: "gorilla-mux", name: "Gorilla Mux", kind: FrameworkKind::Backend },
    Rule { needle: "google.golang.org/grpc", id: "grpc-go", name: "gRPC", kind: FrameworkKind::Backend },
    Rule { needle: "gorm.io/gorm", id: "gorm", name: "GORM", kind: FrameworkKind::Orm },
    Rule { needle: "entgo.io/ent", id: "ent", name: "Ent", kind: FrameworkKind::Orm },
    Rule { needle: "github.com/jmoiron/sqlx", id: "sqlx-go", name: "sqlx", kind: FrameworkKind::Orm },
    Rule { needle: "github.com/stretchr/testify", id: "testify", name: "Testify", kind: FrameworkKind::Testing },
];

const JAVA_ARTIFACTS: &[Rule] = &[
    Rule { needle: "spring-boot", id: "spring-boot", name: "Spring Boot", kind: FrameworkKind::Backend },
    Rule { needle: "org.springframework", id: "spring", name: "Spring", kind: FrameworkKind::Backend },
    Rule { needle: "io.quarkus", id: "quarkus", name: "Quarkus", kind: FrameworkKind::Backend },
    Rule { needle: "io.micronaut", id: "micronaut", name: "Micronaut", kind: FrameworkKind::Backend },
    Rule { needle: "io.ktor", id: "ktor", name: "Ktor", kind: FrameworkKind::Backend },
    Rule { needle: "io.vertx", id: "vertx", name: "Vert.x", kind: FrameworkKind::Backend },
    Rule { needle: "io.dropwizard", id: "dropwizard", name: "Dropwizard", kind: FrameworkKind::Backend },
    Rule { needle: "hibernate", id: "hibernate", name: "Hibernate", kind: FrameworkKind::Orm },
    Rule { needle: "junit", id: "junit", name: "JUnit", kind: FrameworkKind::Testing },
];

const CSHARP_PACKAGES: &[Rule] = &[
    Rule { needle: "microsoft.aspnetcore", id: "aspnet", name: "ASP.NET Core", kind: FrameworkKind::Backend },
    Rule { needle: "microsoft.net.sdk.web", id: "aspnet", name: "ASP.NET Core", kind: FrameworkKind::Backend },
    Rule { needle: "microsoft.net.sdk.blazorwebassembly", id: "blazor", name: "Blazor", kind: FrameworkKind::Frontend },
    Rule { needle: "microsoft.maui", id: "maui", name: ".NET MAUI", kind: FrameworkKind::Mobile },
    Rule { needle: "microsoft.entityframeworkcore", id: "ef-core", name: "Entity Framework Core", kind: FrameworkKind::Orm },
    Rule { needle: "dapper", id: "dapper", name: "Dapper", kind: FrameworkKind::Orm },
    Rule { needle: "mediatr", id: "mediatr", name: "MediatR", kind: FrameworkKind::Backend },
    Rule { needle: "xunit", id: "xunit", name: "xUnit", kind: FrameworkKind::Testing },
    Rule { needle: "nunit", id: "nunit", name: "NUnit", kind: FrameworkKind::Testing },
    Rule { needle: "mstest", id: "mstest", name: "MSTest", kind: FrameworkKind::Testing },
];

const RUBY_GEMS: &[Rule] = &[
    Rule { needle: "rails", id: "rails", name: "Ruby on Rails", kind: FrameworkKind::Fullstack },
    Rule { needle: "sinatra", id: "sinatra", name: "Sinatra", kind: FrameworkKind::Backend },
    Rule { needle: "hanami", id: "hanami", name: "Hanami", kind: FrameworkKind::Fullstack },
    Rule { needle: "sidekiq", id: "sidekiq", name: "Sidekiq", kind: FrameworkKind::Backend },
    Rule { needle: "activerecord", id: "activerecord", name: "ActiveRecord", kind: FrameworkKind::Orm },
    Rule { needle: "rspec", id: "rspec", name: "RSpec", kind: FrameworkKind::Testing },
];

const PHP_PACKAGES: &[Rule] = &[
    Rule { needle: "laravel/framework", id: "laravel", name: "Laravel", kind: FrameworkKind::Fullstack },
    Rule { needle: "symfony/framework-bundle", id: "symfony", name: "Symfony", kind: FrameworkKind::Fullstack },
    Rule { needle: "slim/slim", id: "slim", name: "Slim", kind: FrameworkKind::Backend },
    Rule { needle: "laravel/lumen-framework", id: "lumen", name: "Lumen", kind: FrameworkKind::Backend },
    Rule { needle: "cakephp/cakephp", id: "cakephp", name: "CakePHP", kind: FrameworkKind::Fullstack },
    Rule { needle: "codeigniter4/framework", id: "codeigniter", name: "CodeIgniter", kind: FrameworkKind::Fullstack },
    Rule { needle: "doctrine/orm", id: "doctrine", name: "Doctrine ORM", kind: FrameworkKind::Orm },
    Rule { needle: "illuminate/database", id: "eloquent", name: "Eloquent", kind: FrameworkKind::Orm },
    Rule { needle: "phpunit/phpunit", id: "phpunit", name: "PHPUnit", kind: FrameworkKind::Testing },
    Rule { needle: "pestphp/pest", id: "pest", name: "Pest", kind: FrameworkKind::Testing },
];

const MAX_MANIFEST_BYTES: u64 = 512 * 1024;
const MAX_MANIFEST_DEPTH: usize = 4;

/// Detects frameworks across JS/TS, Python, Rust, Go, Java, C#, Ruby, and PHP manifests.
pub fn detect_frameworks(root: &Path) -> Vec<DetectedFramework> {
    let canonical_root =
        normalize_canonical_path(fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf()));

    let mut found: BTreeMap<String, DetectedFramework> = BTreeMap::new();

    let walker = WalkBuilder::new(&canonical_root)
        .hidden(false)
        .max_depth(Some(MAX_MANIFEST_DEPTH))
        .require_git(false)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            if entry.file_type().is_some_and(|ft| ft.is_dir()) {
                let name = entry.file_name().to_string_lossy().to_lowercase();
                return !EXCLUDED_DIRS.contains(&name.as_str());
            }
            true
        })
        .build();

    for entry in walker.flatten() {
        if !entry.file_type().is_some_and(|ft| ft.is_file()) {
            continue;
        }
        let path = entry.path();
        let Ok(rel) = path.strip_prefix(&canonical_root) else {
            continue;
        };
        let rel_posix = rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
        let name_lower = path
            .file_name()
            .map(|n| n.to_string_lossy().to_lowercase())
            .unwrap_or_default();

        let is_manifest = name_lower == "package.json"
            || name_lower == "cargo.toml"
            || name_lower == "pyproject.toml"
            || name_lower == "pipfile"
            || name_lower == "setup.py"
            || name_lower == "setup.cfg"
            || (name_lower.starts_with("requirements") && name_lower.ends_with(".txt"))
            || name_lower == "go.mod"
            || name_lower == "pom.xml"
            || name_lower == "build.gradle"
            || name_lower == "build.gradle.kts"
            || name_lower.ends_with(".csproj")
            || name_lower.ends_with(".fsproj")
            || name_lower == "directory.packages.props"
            || name_lower == "gemfile"
            || name_lower == "composer.json";

        if !is_manifest {
            continue;
        }

        let meta_len = entry.metadata().map(|m| m.len()).unwrap_or(0);
        if meta_len == 0 || meta_len > MAX_MANIFEST_BYTES {
            continue;
        }
        let Ok(raw) = fs::read_to_string(path) else {
            continue;
        };
        let text = strip_bom(&raw);

        if name_lower == "package.json" {
            parse_package_json(text, &rel_posix, &mut found);
        } else if name_lower == "cargo.toml" {
            parse_cargo_toml(text, &rel_posix, &mut found);
        } else if name_lower == "pyproject.toml"
            || name_lower == "pipfile"
            || name_lower == "setup.py"
            || name_lower == "setup.cfg"
            || (name_lower.starts_with("requirements") && name_lower.ends_with(".txt"))
        {
            parse_python_manifest(text, &rel_posix, &mut found);
        } else if name_lower == "go.mod" {
            parse_go_mod(text, &rel_posix, &mut found);
        } else if name_lower == "pom.xml"
            || name_lower == "build.gradle"
            || name_lower == "build.gradle.kts"
        {
            parse_java_manifest(text, &rel_posix, &mut found);
        } else if name_lower.ends_with(".csproj")
            || name_lower.ends_with(".fsproj")
            || name_lower == "directory.packages.props"
        {
            parse_csharp_manifest(text, &rel_posix, &mut found);
        } else if name_lower == "gemfile" {
            parse_ruby_gemfile(text, &rel_posix, &mut found);
        } else if name_lower == "composer.json" {
            parse_composer_json(text, &rel_posix, &mut found);
        }
    }

    sort_frameworks(found.into_values().collect())
}

/// Merges frameworks inferred from extracted HTTP routes into the manifest-detected list.
pub fn merge_route_frameworks(
    frameworks: &mut Vec<DetectedFramework>,
    routes: &[HttpEndpoint],
) {
    let mut seen: BTreeMap<String, usize> = frameworks
        .iter()
        .enumerate()
        .map(|(i, f)| (f.id.clone(), i))
        .collect();

    for route in routes {
        let fw = route.framework.trim().to_ascii_lowercase();
        if fw.is_empty() {
            continue;
        }
        let entries: &[(&str, &str, FrameworkKind, &str)] = match fw.as_str() {
            "nextjs" => &[("nextjs", "Next.js", FrameworkKind::Fullstack, "js/ts")],
            "express/fastify" => {
                // Skip adding generic placeholder if express or fastify is already detected
                if seen.contains_key("express") || seen.contains_key("fastify") {
                    continue;
                }
                &[("express", "Express", FrameworkKind::Backend, "js/ts")]
            }
            "nestjs" => &[("nestjs", "NestJS", FrameworkKind::Backend, "js/ts")],
            "hono" => &[("hono", "Hono", FrameworkKind::Backend, "js/ts")],
            "sveltekit" => &[("sveltekit", "SvelteKit", FrameworkKind::Fullstack, "js/ts")],
            "remix" => &[("remix", "Remix", FrameworkKind::Fullstack, "js/ts")],
            "fastapi" => &[("fastapi", "FastAPI", FrameworkKind::Backend, "python")],
            "flask" => &[("flask", "Flask", FrameworkKind::Backend, "python")],
            "django" => &[("django", "Django", FrameworkKind::Fullstack, "python")],
            "axum" => &[("axum", "Axum", FrameworkKind::Backend, "rust")],
            "actix" => &[("actix", "Actix Web", FrameworkKind::Backend, "rust")],
            "gin" => &[("gin", "Gin", FrameworkKind::Backend, "go")],
            "chi" => &[("chi", "Chi", FrameworkKind::Backend, "go")],
            "spring" => {
                if seen.contains_key("spring") {
                    continue;
                }
                &[("spring-boot", "Spring Boot", FrameworkKind::Backend, "java")]
            }
            "aspnet" => &[("aspnet", "ASP.NET Core", FrameworkKind::Backend, "csharp")],
            _ => continue,
        };
        for &(id, name, kind, ecosystem) in entries {
            if !seen.contains_key(id) {
                let idx = frameworks.len();
                frameworks.push(DetectedFramework {
                    id: id.to_string(),
                    name: name.to_string(),
                    kind,
                    ecosystem: ecosystem.to_string(),
                    source: route.file_path.clone(),
                    version: None,
                });
                seen.insert(id.to_string(), idx);
            }
        }
    }

    let sorted = sort_frameworks(std::mem::take(frameworks));
    *frameworks = sorted;
}

fn sort_frameworks(mut list: Vec<DetectedFramework>) -> Vec<DetectedFramework> {
    list.sort_by(|a, b| {
        a.kind
            .cmp(&b.kind)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    list
}

fn insert_framework(
    found: &mut BTreeMap<String, DetectedFramework>,
    rule: &Rule,
    ecosystem: &str,
    source: &str,
    version: Option<String>,
) {
    let entry = found.entry(rule.id.to_string()).or_insert_with(|| DetectedFramework {
        id: rule.id.to_string(),
        name: rule.name.to_string(),
        kind: rule.kind,
        ecosystem: ecosystem.to_string(),
        source: source.to_string(),
        version: version.clone(),
    });
    if entry.version.is_none() && version.is_some() {
        entry.version = version;
    }
    // Prefer root-level manifest as source over nested ones
    if source.matches('/').count() < entry.source.matches('/').count() {
        entry.source = source.to_string();
    }
}

fn parse_package_json(
    text: &str,
    rel: &str,
    found: &mut BTreeMap<String, DetectedFramework>,
) {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(text) else {
        return;
    };
    let mut deps: HashMap<String, String> = HashMap::new();
    for section in [
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "optionalDependencies",
    ] {
        if let Some(obj) = val.get(section).and_then(|v| v.as_object()) {
            for (k, v) in obj {
                let ver = v.as_str().map(|s| s.to_string()).unwrap_or_default();
                deps.entry(k.to_lowercase()).or_insert(ver);
            }
        }
    }

    for rule in JS_PACKAGES {
        if let Some(ver) = deps.get(rule.needle) {
            let version = (!ver.is_empty()).then(|| ver.clone());
            insert_framework(found, rule, "js/ts", rel, version);
        }
    }
}

fn parse_cargo_toml(
    text: &str,
    rel: &str,
    found: &mut BTreeMap<String, DetectedFramework>,
) {
    let mut in_deps = false;
    let mut table_dep: Option<String> = None;
    for raw_line in text.lines() {
        let line = raw_line.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            let header = line[1..line.len() - 1].trim().to_ascii_lowercase();
            table_dep = None;
            in_deps = header == "dependencies"
                || header == "dev-dependencies"
                || header == "build-dependencies"
                || header == "workspace.dependencies"
                || header.ends_with(".dependencies")
                || header.ends_with(".dev-dependencies")
                || header.ends_with(".build-dependencies");
            if !in_deps {
                for marker in [
                    "dependencies.",
                    "dev-dependencies.",
                    "build-dependencies.",
                ] {
                    if let Some(pos) = header.rfind(marker) {
                        let before = &header[..pos];
                        if before.is_empty() || before.ends_with('.') {
                            let crate_name = header[pos + marker.len()..].trim_matches('"');
                            if !crate_name.is_empty() && !crate_name.contains('.') {
                                table_dep = Some(crate_name.to_string());
                            }
                            break;
                        }
                    }
                }
            }
            continue;
        }
        let Some((lhs, rhs)) = line.split_once('=') else {
            continue;
        };
        let key = lhs.trim().trim_matches('"').to_ascii_lowercase();
        if let Some(ref crate_name) = table_dep {
            if key == "version" {
                let ver = extract_toml_version(rhs);
                for rule in RUST_CRATES {
                    if crate_name == rule.needle {
                        insert_framework(found, rule, "rust", rel, ver.clone());
                    }
                }
            }
            continue;
        }
        if !in_deps {
            continue;
        }
        let dep_name = key.split('.').next().unwrap_or(&key);
        for rule in RUST_CRATES {
            if dep_name == rule.needle {
                let ver = extract_toml_version(rhs);
                insert_framework(found, rule, "rust", rel, ver);
            }
        }
    }
}

fn extract_toml_version(rhs: &str) -> Option<String> {
    let trimmed = rhs.trim();
    if let Some(stripped) = trimmed.strip_prefix('"') {
        let end = stripped.find('"')?;
        return Some(stripped[..end].to_string());
    }
    if let Some(inner) = trimmed.strip_prefix('{') {
        let inner = inner.rsplit_once('}').map(|(a, _)| a).unwrap_or(inner);
        for entry in inner.split(',') {
            if let Some((k, v)) = entry.split_once('=') {
                if k.trim().trim_matches('"') == "version" {
                    let val = v.trim();
                    if let Some(stripped) = val.strip_prefix('"') {
                        let end = stripped.find('"')?;
                        return Some(stripped[..end].to_string());
                    }
                }
            }
        }
    }
    None
}

fn parse_python_manifest(
    text: &str,
    rel: &str,
    found: &mut BTreeMap<String, DetectedFramework>,
) {
    let stripped: String = text
        .lines()
        .map(|l| l.split('#').next().unwrap_or(""))
        .collect::<Vec<_>>()
        .join("\n");
    let lower = stripped.to_ascii_lowercase();
    for rule in PYTHON_PACKAGES {
        if has_package_token(&lower, rule.needle) {
            insert_framework(found, rule, "python", rel, None);
        }
    }
}

fn has_package_token(haystack_lower: &str, pkg_lower: &str) -> bool {
    let mut start = 0;
    while let Some(pos) = haystack_lower[start..].find(pkg_lower) {
        let abs = start + pos;
        let before = haystack_lower[..abs].chars().next_back();
        let after = haystack_lower[abs + pkg_lower.len()..].chars().next();
        let valid_before = before.is_none_or(|c| !c.is_ascii_alphanumeric() && c != '_' && c != '-');
        let valid_after = after.is_none_or(|c| !c.is_ascii_alphanumeric() && c != '_' && c != '-');
        if valid_before && valid_after {
            return true;
        }
        start = abs + pkg_lower.len();
    }
    false
}

fn parse_go_mod(text: &str, rel: &str, found: &mut BTreeMap<String, DetectedFramework>) {
    for raw_line in text.lines() {
        let line = raw_line.split("//").next().unwrap_or("").trim();
        if line.is_empty() || line.starts_with("module ") || line.starts_with("go ") {
            continue;
        }
        let line = line.strip_prefix("require ").map(str::trim).unwrap_or(line);
        let mut parts = line.split_whitespace();
        let Some(mod_path) = parts.next() else {
            continue;
        };
        let lower_mod = mod_path.to_ascii_lowercase();
        let ver = parts.next().map(|s| s.to_string());
        for rule in GO_MODULES {
            if lower_mod == rule.needle || lower_mod.starts_with(&format!("{}/", rule.needle)) {
                insert_framework(found, rule, "go", rel, ver.clone());
            }
        }
    }
}

fn parse_java_manifest(
    text: &str,
    rel: &str,
    found: &mut BTreeMap<String, DetectedFramework>,
) {
    let lower = text.to_ascii_lowercase();
    for rule in JAVA_ARTIFACTS {
        if lower.contains(rule.needle) {
            insert_framework(found, rule, "java", rel, None);
        }
    }
}

fn parse_csharp_manifest(
    text: &str,
    rel: &str,
    found: &mut BTreeMap<String, DetectedFramework>,
) {
    let lower = text.to_ascii_lowercase();
    for rule in CSHARP_PACKAGES {
        if lower.contains(rule.needle) {
            insert_framework(found, rule, "csharp", rel, None);
        }
    }
}

fn parse_ruby_gemfile(
    text: &str,
    rel: &str,
    found: &mut BTreeMap<String, DetectedFramework>,
) {
    for raw_line in text.lines() {
        let line = raw_line.split('#').next().unwrap_or("").trim();
        if !line.starts_with("gem ") && !line.starts_with("gem(") {
            continue;
        }
        let lower = line.to_ascii_lowercase();
        for rule in RUBY_GEMS {
            let single = format!("'{}'", rule.needle);
            let double = format!("\"{}\"", rule.needle);
            if lower.contains(&single) || lower.contains(&double) {
                insert_framework(found, rule, "ruby", rel, None);
            }
        }
    }
}

fn parse_composer_json(
    text: &str,
    rel: &str,
    found: &mut BTreeMap<String, DetectedFramework>,
) {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(text) else {
        return;
    };
    let mut deps: HashMap<String, String> = HashMap::new();
    for section in ["require", "require-dev"] {
        if let Some(obj) = val.get(section).and_then(|v| v.as_object()) {
            for (k, v) in obj {
                let ver = v.as_str().map(|s| s.to_string()).unwrap_or_default();
                deps.entry(k.to_lowercase()).or_insert(ver);
            }
        }
    }
    for rule in PHP_PACKAGES {
        if let Some(ver) = deps.get(rule.needle) {
            let version = (!ver.is_empty()).then(|| ver.clone());
            insert_framework(found, rule, "php", rel, version);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;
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
    fn detects_frameworks_across_all_major_ecosystems() {
        let dir = tempdir().unwrap();
        let root = dir.path();

        write_file(
            root,
            "package.json",
            r#"{"dependencies":{"next":"^15.0.0","react":"^19.0.0","tailwindcss":"^4.0.0"},"devDependencies":{"vitest":"^2.0.0"}}"#,
        );
        write_file(
            root,
            "api/pyproject.toml",
            "[project]\ndependencies = [\"fastapi>=0.115\", \"sqlalchemy>=2.0\"]\n",
        );
        write_file(
            root,
            "engine/Cargo.toml",
            "[dependencies]\naxum = \"0.7\"\ntokio = { version = \"1.40\", features = [\"full\"] }\n",
        );
        write_file(
            root,
            "svc/go.mod",
            "module example.com/svc\n\ngo 1.23\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.10.0\n\tgorm.io/gorm v1.25.0\n)\n",
        );
        write_file(
            root,
            "java/pom.xml",
            "<project><dependencies><dependency><artifactId>spring-boot-starter-web</artifactId></dependency></dependencies></project>",
        );
        write_file(
            root,
            "dotnet/App.csproj",
            "<Project Sdk=\"Microsoft.NET.Sdk.Web\"><ItemGroup><PackageReference Include=\"Microsoft.EntityFrameworkCore\" Version=\"8.0.0\" /></ItemGroup></Project>",
        );
        write_file(
            root,
            "ruby/Gemfile",
            "source 'https://rubygems.org'\ngem 'rails', '~> 7.1'\ngem 'rspec'\n",
        );
        write_file(
            root,
            "php/composer.json",
            r#"{"require":{"laravel/framework":"^11.0"}}"#,
        );

        let fws = detect_frameworks(root);
        let ids: Vec<&str> = fws.iter().map(|f| f.id.as_str()).collect();

        for expected in [
            "nextjs",
            "react",
            "tailwindcss",
            "vitest",
            "fastapi",
            "sqlalchemy",
            "axum",
            "tokio",
            "gin",
            "gorm",
            "spring-boot",
            "aspnet",
            "ef-core",
            "rails",
            "rspec",
            "laravel",
        ] {
            assert!(ids.contains(&expected), "Missing {expected} in {ids:?}");
        }

        let next = fws.iter().find(|f| f.id == "nextjs").unwrap();
        assert_eq!(next.version.as_deref(), Some("^15.0.0"));
        assert_eq!(next.source, "package.json");

        let axum = fws.iter().find(|f| f.id == "axum").unwrap();
        assert_eq!(axum.version.as_deref(), Some("0.7"));

        let gin = fws.iter().find(|f| f.id == "gin").unwrap();
        assert_eq!(gin.version.as_deref(), Some("v1.10.0"));
    }

    #[test]
    fn avoids_false_positives_in_python_and_ruby() {
        let dir = tempdir().unwrap();
        let root = dir.path();

        write_file(root, "requirements.txt", "my-fastapi-helper==1.0.0\n");
        write_file(root, "Gemfile", "# gem 'rails'\ngem 'rails-helper'\n");

        let fws = detect_frameworks(root);
        assert!(fws.is_empty(), "Expected no false positives, got {fws:?}");
    }
}
