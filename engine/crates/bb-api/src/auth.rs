use std::sync::OnceLock;

use bb_protocol::{ApiAuthInfo, ApiAuthLevel};
use regex::Regex;

/// Infers authentication, RBAC roles, middleware names, validation, and rate-limiting
/// around a route definition line by inspecting a local window above and at the handler.
pub fn extract_route_auth(source: &str, line: u32, raw_path: &str) -> ApiAuthInfo {
    static RE_ROUTE_BOUNDARY: OnceLock<Regex> = OnceLock::new();
    let re_boundary = RE_ROUTE_BOUNDARY.get_or_init(|| {
        Regex::new(r#"(?i)^\s*(?:(?:app|router|fastify|server)\.(?:get|post|put|patch|delete)\(|@(?:app|router)\.(?:get|post|put|patch|delete|route)\(|@(?:Get|Post|Put|Patch|Delete)Mapping\(|@(?:Get|Post|Put|Patch|Delete)\(|export\s+(?:async\s+)?(?:function|const)\s+(?:GET|POST|PUT|PATCH|DELETE)\b|#\[(?:get|post|put|patch|delete)\()"#).unwrap()
    });
    let lines: Vec<&str> = source.lines().collect();
    let idx = line.saturating_sub(1) as usize;
    let mut start = idx.saturating_sub(6);
    for back in (start..idx).rev() {
        if re_boundary.is_match(lines[back]) {
            start = back + 1;
            break;
        }
    }
    let mut end = (idx + 8).min(lines.len());
    for fwd in (idx + 1)..end {
        if re_boundary.is_match(lines[fwd]) {
            end = fwd;
            break;
        }
    }
    let window = if start < end {
        lines[start..end].join("\n")
    } else {
        String::new()
    };
    let lower_win = window.to_lowercase();
    let lower_path = raw_path.to_lowercase();

    let mut middlewares = Vec::new();
    let mut roles = Vec::new();
    let mut validated = false;
    let mut rate_limited = false;
    let mut has_auth = false;
    let mut has_api_key = false;
    let mut has_webhook_sig = false;
    let mut is_explicit_public = false;

    static RE_ROLES_ATTR: OnceLock<Regex> = OnceLock::new();
    let re_roles = RE_ROLES_ATTR.get_or_init(|| {
        Regex::new(r#"(?i)(?:@Roles|requireRole|hasRole|authorize|@PreAuthorize)\(\s*([^)]+)\)"#).unwrap()
    });
    for cap in re_roles.captures_iter(&window) {
        let inner = &cap[1];
        static RE_STR: OnceLock<Regex> = OnceLock::new();
        let re_s = RE_STR.get_or_init(|| Regex::new(r#"['"]([a-zA-Z0-9_:-]+)['"]"#).unwrap());
        for sc in re_s.captures_iter(inner) {
            let role = sc[1].to_string();
            if !roles.contains(&role) {
                roles.push(role);
            }
        }
    }

    static RE_DEPENDS: OnceLock<Regex> = OnceLock::new();
    let re_depends = RE_DEPENDS.get_or_init(|| Regex::new(r#"Depends\(\s*([a-zA-Z0-9_.]+)"#).unwrap());
    for cap in re_depends.captures_iter(&window) {
        let dep = cap[1].to_string();
        if !middlewares.contains(&dep) {
            middlewares.push(dep);
        }
    }

    static RE_USE_GUARDS: OnceLock<Regex> = OnceLock::new();
    let re_guards = RE_USE_GUARDS.get_or_init(|| Regex::new(r#"@UseGuards\(\s*([^)]+)\)"#).unwrap());
    for cap in re_guards.captures_iter(&window) {
        for part in cap[1].split(',') {
            let name = part.trim().to_string();
            if !name.is_empty() && !middlewares.contains(&name) {
                middlewares.push(name);
            }
        }
    }

    for kw in [
        "requireauth",
        "authenticate",
        "authmiddleware",
        "authguard",
        "jwtauthguard",
        "verifytoken",
        "verifyjwt",
        "get_current_user",
        "currentuser",
        "protectedprocedure",
        "login_required",
        "isauthenticated",
        "checkauth",
        "ensureauth",
        "bearerauth",
        "auth_required",
        "require_auth",
        "authuser",
        "getsession",
        "session.user",
        "withauth",
        "fromrequest",
        "claims",
    ] {
        if lower_win.contains(kw) {
            has_auth = true;
            let label = kw.to_string();
            if !middlewares.contains(&label) {
                middlewares.push(label);
            }
        }
    }

    for kw in ["apikey", "api_key", "x-api-key", "verifyapikey", "requireapikey"] {
        if lower_win.contains(kw) {
            has_api_key = true;
            if !middlewares.iter().any(|m| m.eq_ignore_ascii_case("apiKey")) {
                middlewares.push("apiKey".to_string());
            }
        }
    }

    for kw in [
        "constructevent",
        "stripe-signature",
        "x-hub-signature",
        "verifywebhook",
        "verify_signature",
        "hmac",
        "timingSafeEqual",
        "timingsafeequal",
        "svix",
    ] {
        if lower_win.contains(&kw.to_lowercase()) {
            has_webhook_sig = true;
            if !middlewares.iter().any(|m| m.eq_ignore_ascii_case("webhookSig")) {
                middlewares.push("webhookSig".to_string());
            }
        }
    }

    for kw in [
        "zod",
        ".safeparse(",
        "validate(",
        "validator",
        "validationpipe",
        "joi.",
        "yup.",
        "valibot",
        "basemodel",
        "valid<",
        "json<",
        "classvalidator",
    ] {
        if lower_win.contains(kw) {
            validated = true;
        }
    }

    for kw in [
        "ratelimit",
        "rate_limit",
        "throttle",
        "slowapi",
        "upstash/ratelimit",
        "limiter",
    ] {
        if lower_win.contains(kw) {
            rate_limited = true;
        }
    }

    for kw in [
        "@public",
        "publicprocedure",
        "allowany",
        "allow_anonymous",
        "allowanonymous",
        "skipauth",
    ] {
        if lower_win.contains(kw) {
            is_explicit_public = true;
        }
    }

    if lower_path == "/health"
        || lower_path == "/api/health"
        || lower_path == "/healthz"
        || lower_path == "/ready"
        || lower_path == "/ping"
        || lower_path.contains("/auth/login")
        || lower_path.contains("/auth/register")
        || lower_path.contains("/auth/signup")
    {
        is_explicit_public = true;
    }

    let level = if has_webhook_sig {
        ApiAuthLevel::WebhookSigned
    } else if !roles.is_empty() {
        ApiAuthLevel::RoleRestricted
    } else if has_api_key {
        ApiAuthLevel::ApiKey
    } else if has_auth {
        ApiAuthLevel::Authenticated
    } else if is_explicit_public {
        ApiAuthLevel::Public
    } else {
        ApiAuthLevel::Unknown
    };

    ApiAuthInfo {
        level,
        roles,
        middlewares,
        validated,
        rate_limited,
    }
}
