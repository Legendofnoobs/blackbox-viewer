use std::sync::OnceLock;

use bb_protocol::{OutboundApiDep, RouteMethod};
use regex::Regex;

/// Detects outbound third-party HTTP URLs and SDK calls in a source file,
/// auditing each for timeout, retry, and error handling hygiene.
pub fn extract_outbound_deps(source: &str, file_path: &str) -> Vec<OutboundApiDep> {
    static RE_EXT_URL: OnceLock<Regex> = OnceLock::new();
    static RE_METHOD: OnceLock<Regex> = OnceLock::new();

    let re_url = RE_EXT_URL.get_or_init(|| {
        Regex::new(r#"['"`](https://(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}(?:/[^'"`\s?#)]*)?)['"`]"#)
            .unwrap()
    });
    let re_method = RE_METHOD.get_or_init(|| {
        Regex::new(r#"(?i)\.(get|post|put|patch|delete)\(|method\s*:\s*['"](GET|POST|PUT|PATCH|DELETE)['"]"#)
            .unwrap()
    });

    let lines: Vec<&str> = source.lines().collect();
    let mut deps = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if trimmed.starts_with("//") || trimmed.starts_with('#') || trimmed.starts_with('*') {
            continue;
        }
        let line_no = idx as u32 + 1;

        for cap in re_url.captures_iter(line) {
            let url = &cap[1];
            let lower = url.to_lowercase();
            // Skip localhost, example domains, XML/SVG namespaces, and doc links
            if lower.contains("localhost")
                || lower.contains("127.0.0.1")
                || lower.contains("example.com")
                || lower.contains("w3.org")
                || lower.contains("schemas.")
                || lower.contains("json-schema.org")
                || lower.contains("xmlns")
                || lower.contains("fonts.googleapis.com")
                || lower.contains("reactjs.org")
                || lower.contains("developer.mozilla.org")
                || lower.contains("github.com/") && !lower.contains("api.github.com")
            {
                continue;
            }
            // Must look like an API call context
            if !lower.contains("api.")
                && !line.contains("fetch")
                && !line.contains("axios")
                && !line.contains("requests")
                && !line.contains("httpx")
                && !line.contains("reqwest")
                && !line.contains("http.")
            {
                continue;
            }

            let without_scheme = url.strip_prefix("https://").unwrap_or(url);
            let (host, path) = match without_scheme.find('/') {
                Some(i) => (&without_scheme[..i], &without_scheme[i..]),
                None => (without_scheme, "/"),
            };
            let provider = classify_provider(host);
            let key = format!("{provider}:{host}:{path}");
            if !seen.insert((file_path.to_string(), key)) {
                continue;
            }

            let start = idx.saturating_sub(4);
            let end = (idx + 8).min(lines.len());
            let window = lines[start..end].join("\n").to_lowercase();

            let method = re_method
                .captures(&window)
                .and_then(|c| c.get(1).or_else(|| c.get(2)))
                .map(|m| parse_method(m.as_str()))
                .unwrap_or(RouteMethod::Get);

            let has_timeout = window.contains("timeout") || window.contains("abortsignal");
            let has_retry = window.contains("retry") || window.contains("backoff") || window.contains("retries");
            let has_error_handling = window.contains("catch")
                || window.contains("except")
                || window.contains(".ok")
                || window.contains("error_for_status")
                || window.contains("raise_for_status");

            let id_slug: String = path
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
                .take(24)
                .collect();
            let id_suffix = if id_slug.is_empty() { "root" } else { &id_slug };
            deps.push(OutboundApiDep {
                id: format!("ext:{provider}:{file_path}:{line_no}:{id_suffix}"),
                provider,
                base_url: format!("https://{host}"),
                method,
                path: path.to_string(),
                file_path: file_path.to_string(),
                line: line_no,
                has_timeout,
                has_retry,
                has_error_handling,
                called_by_endpoints: Vec::new(),
            });
        }
    }

    // Detect well-known SDK usages (when not already matched via URL), skipping comment lines
    let active_src: String = source
        .lines()
        .map(|l| {
            let t = l.trim();
            if t.starts_with("//") || t.starts_with('*') || t.starts_with('#') {
                ""
            } else {
                l
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    let lower_src = active_src.to_lowercase();
    for (needle, provider, base_url) in [
        ("stripe.charges.", "Stripe", "https://api.stripe.com"),
        ("stripe.paymentintents.", "Stripe", "https://api.stripe.com"),
        ("stripe.checkout.", "Stripe", "https://api.stripe.com"),
        ("stripe.customers.", "Stripe", "https://api.stripe.com"),
        ("openai.chat.completions", "OpenAI", "https://api.openai.com"),
        ("openai.responses.", "OpenAI", "https://api.openai.com"),
        ("anthropic.messages.", "Anthropic", "https://api.anthropic.com"),
        ("resend.emails.send", "Resend", "https://api.resend.com"),
        ("sgmail.send", "SendGrid", "https://api.sendgrid.com"),
        ("twilio.messages.create", "Twilio", "https://api.twilio.com"),
    ] {
        if let Some(pos) = lower_src.find(needle) {
            let line_no = active_src[..pos].bytes().filter(|&b| b == b'\n').count() as u32 + 1;
            let key = format!("sdk:{provider}");
            if seen.insert((file_path.to_string(), key)) {
                let idx = line_no.saturating_sub(1) as usize;
                let start = idx.saturating_sub(4);
                let end = (idx + 8).min(lines.len());
                let window = lines[start..end].join("\n").to_lowercase();
                deps.push(OutboundApiDep {
                    id: format!("ext:{provider}:{file_path}:{line_no}"),
                    provider: provider.to_string(),
                    base_url: base_url.to_string(),
                    method: RouteMethod::Post,
                    path: format!("(SDK: {needle})"),
                    file_path: file_path.to_string(),
                    line: line_no,
                    has_timeout: window.contains("timeout") || window.contains("abortsignal"),
                    has_retry: window.contains("retry") || window.contains("maxretries"),
                    has_error_handling: window.contains("catch") || window.contains("except"),
                    called_by_endpoints: Vec::new(),
                });
            }
        }
    }

    deps
}

fn classify_provider(host: &str) -> String {
    let h = host.to_lowercase();
    if h.contains("stripe") {
        "Stripe".to_string()
    } else if h.contains("openai") {
        "OpenAI".to_string()
    } else if h.contains("anthropic") {
        "Anthropic".to_string()
    } else if h.contains("github") {
        "GitHub".to_string()
    } else if h.contains("slack") {
        "Slack".to_string()
    } else if h.contains("twilio") {
        "Twilio".to_string()
    } else if h.contains("sendgrid") {
        "SendGrid".to_string()
    } else if h.contains("resend") {
        "Resend".to_string()
    } else if h.contains("amazonaws") {
        "AWS".to_string()
    } else if h.contains("googleapis") {
        "Google".to_string()
    } else if h.contains("supabase") {
        "Supabase".to_string()
    } else if h.contains("clerk") {
        "Clerk".to_string()
    } else if h.contains("shopify") {
        "Shopify".to_string()
    } else if h.contains("paypal") {
        "PayPal".to_string()
    } else {
        host.trim_start_matches("api.").to_string()
    }
}

fn parse_method(s: &str) -> RouteMethod {
    match s.to_ascii_lowercase().as_str() {
        "get" => RouteMethod::Get,
        "post" => RouteMethod::Post,
        "put" => RouteMethod::Put,
        "patch" => RouteMethod::Patch,
        "delete" => RouteMethod::Delete,
        _ => RouteMethod::Any,
    }
}
