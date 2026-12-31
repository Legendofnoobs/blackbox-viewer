use std::sync::OnceLock;

use bb_protocol::{
    ApiAuthInfo, ApiAuthLevel, ApiContract, ApiEndpoint, ApiProtocol, ApiSchemaField,
    ApiSchemaShape, RouteMethod,
};
use regex::Regex;

/// Extracts non-REST API endpoints from a single source file:
/// - GraphQL SDL (`.graphql` / `.gql`)
/// - gRPC protobuf definitions (`.proto`)
/// - tRPC routers (`publicProcedure` / `protectedProcedure`)
/// - Next.js Server Actions (`'use server'` exported async functions)
pub fn extract_non_rest_endpoints(
    rel_path: &str,
    source: &str,
    service_scope: &str,
) -> Vec<ApiEndpoint> {
    let lower = rel_path.to_lowercase();
    let mut out = Vec::new();

    if lower.ends_with(".graphql") || lower.ends_with(".gql") {
        extract_graphql_sdl(rel_path, source, service_scope, &mut out);
    } else if lower.ends_with(".proto") {
        extract_grpc_proto(rel_path, source, service_scope, &mut out);
    } else if lower.ends_with(".ts")
        || lower.ends_with(".tsx")
        || lower.ends_with(".js")
        || lower.ends_with(".jsx")
        || lower.ends_with(".mts")
    {
        extract_trpc_procedures(rel_path, source, service_scope, &mut out);
        extract_server_actions(rel_path, source, service_scope, &mut out);
    }

    out
}

fn line_of_offset(src: &str, offset: usize) -> u32 {
    src[..offset].bytes().filter(|&b| b == b'\n').count() as u32 + 1
}

fn extract_graphql_sdl(
    rel_path: &str,
    source: &str,
    service_scope: &str,
    out: &mut Vec<ApiEndpoint>,
) {
    static RE_TYPE_BLOCK: OnceLock<Regex> = OnceLock::new();
    static RE_FIELD: OnceLock<Regex> = OnceLock::new();
    let re_block = RE_TYPE_BLOCK.get_or_init(|| {
        Regex::new(r#"(?m)^(?:extend\s+)?type\s+(Query|Mutation|Subscription)\s*\{([^}]*)\}"#).unwrap()
    });
    let re_field = RE_FIELD.get_or_init(|| {
        Regex::new(r#"(?m)^\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:\(([^)]*)\))?\s*:\s*([^\s#]+)"#).unwrap()
    });

    for bcap in re_block.captures_iter(source) {
        let op_type = &bcap[1];
        let body = &bcap[2];
        let body_start = bcap.get(2).map(|m| m.start()).unwrap_or(0);
        let method = match op_type {
            "Query" => RouteMethod::Get,
            "Mutation" => RouteMethod::Post,
            _ => RouteMethod::Any,
        };
        for fcap in re_field.captures_iter(body) {
            let name = &fcap[1];
            let args = fcap.get(2).map(|m| m.as_str()).unwrap_or("");
            let ret_type = fcap[3].trim().to_string();
            let line = line_of_offset(source, body_start + fcap.get(0).map(|m| m.start()).unwrap_or(0));
            let raw_path = format!("graphql:{op_type}.{name}");
            let mut req_fields = Vec::new();
            for part in args.split(',') {
                let p = part.trim();
                if let Some((aname, atype)) = p.split_once(':') {
                    let clean_type = atype.trim().to_string();
                    req_fields.push(ApiSchemaField {
                        name: aname.trim().to_string(),
                        field_type: clean_type.clone(),
                        required: clean_type.ends_with('!'),
                        nullable: !clean_type.ends_with('!'),
                        nested: Vec::new(),
                        source_ref: None,
                    });
                }
            }
            out.push(ApiEndpoint {
                id: format!("{} {} ({}:{})", op_type.to_uppercase(), name, rel_path, line),
                method,
                raw_path: raw_path.clone(),
                normalized_path: raw_path.to_lowercase(),
                file_path: rel_path.to_string(),
                line,
                handler_name: name.to_string(),
                framework: "graphql".to_string(),
                protocol: ApiProtocol::Graphql,
                version: None,
                deprecated: source.lines().nth(line.saturating_sub(1) as usize).map(|l| l.contains("@deprecated")).unwrap_or(false),
                service_scope: service_scope.to_string(),
                auth: ApiAuthInfo {
                    level: ApiAuthLevel::Unknown,
                    roles: Vec::new(),
                    middlewares: Vec::new(),
                    validated: !req_fields.is_empty(),
                    rate_limited: false,
                },
                contract: ApiContract {
                    request_body: if req_fields.is_empty() {
                        None
                    } else {
                        Some(ApiSchemaShape {
                            name: Some(format!("{op_type}.{name}Args")),
                            source: "graphql".to_string(),
                            fields: req_fields,
                        })
                    },
                    responses: vec![bb_protocol::ApiResponseShape {
                        status: 200,
                        schema: Some(ApiSchemaShape {
                            name: Some(ret_type),
                            source: "graphql".to_string(),
                            fields: Vec::new(),
                        }),
                    }],
                    ..ApiContract::default()
                },
                callers: Vec::new(),
                touched_tables: Vec::new(),
                outbound_deps: Vec::new(),
                hop_chain: Vec::new(),
            });
        }
    }
}

fn extract_grpc_proto(
    rel_path: &str,
    source: &str,
    service_scope: &str,
    out: &mut Vec<ApiEndpoint>,
) {
    static RE_SERVICE: OnceLock<Regex> = OnceLock::new();
    static RE_RPC: OnceLock<Regex> = OnceLock::new();
    let re_svc = RE_SERVICE.get_or_init(|| {
        Regex::new(r#"(?m)service\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{([^}]*)\}"#).unwrap()
    });
    let re_rpc = RE_RPC.get_or_init(|| {
        Regex::new(r#"(?m)rpc\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*(?:stream\s+)?([A-Za-z0-9_.]+)\s*\)\s*returns\s*\(\s*(?:stream\s+)?([A-Za-z0-9_.]+)\s*\)"#).unwrap()
    });

    for scap in re_svc.captures_iter(source) {
        let svc_name = &scap[1];
        let body = &scap[2];
        let body_start = scap.get(2).map(|m| m.start()).unwrap_or(0);
        for rcap in re_rpc.captures_iter(body) {
            let rpc_name = &rcap[1];
            let req_type = rcap[2].to_string();
            let resp_type = rcap[3].to_string();
            let line = line_of_offset(source, body_start + rcap.get(0).map(|m| m.start()).unwrap_or(0));
            let raw_path = format!("/{svc_name}/{rpc_name}");
            out.push(ApiEndpoint {
                id: format!("GRPC {} ({}:{})", raw_path, rel_path, line),
                method: RouteMethod::Post,
                raw_path: raw_path.clone(),
                normalized_path: raw_path.to_lowercase(),
                file_path: rel_path.to_string(),
                line,
                handler_name: rpc_name.to_string(),
                framework: "grpc".to_string(),
                protocol: ApiProtocol::Grpc,
                version: None,
                deprecated: false,
                service_scope: service_scope.to_string(),
                auth: ApiAuthInfo {
                    level: ApiAuthLevel::Unknown,
                    roles: Vec::new(),
                    middlewares: Vec::new(),
                    validated: true,
                    rate_limited: false,
                },
                contract: ApiContract {
                    request_body: Some(ApiSchemaShape {
                        name: Some(req_type),
                        source: "protobuf".to_string(),
                        fields: Vec::new(),
                    }),
                    responses: vec![bb_protocol::ApiResponseShape {
                        status: 200,
                        schema: Some(ApiSchemaShape {
                            name: Some(resp_type),
                            source: "protobuf".to_string(),
                            fields: Vec::new(),
                        }),
                    }],
                    ..ApiContract::default()
                },
                callers: Vec::new(),
                touched_tables: Vec::new(),
                outbound_deps: Vec::new(),
                hop_chain: Vec::new(),
            });
        }
    }
}

fn extract_trpc_procedures(
    rel_path: &str,
    source: &str,
    service_scope: &str,
    out: &mut Vec<ApiEndpoint>,
) {
    if !source.contains("Procedure") && !source.contains("trpc") {
        return;
    }
    static RE_TRPC_HDR: OnceLock<Regex> = OnceLock::new();
    static RE_TRPC_OP: OnceLock<Regex> = OnceLock::new();
    let re_hdr = RE_TRPC_HDR.get_or_init(|| {
        Regex::new(r#"(?m)^\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*([a-zA-Z_]*(?:public|protected|admin|auth)?[Pp]rocedure)\b"#).unwrap()
    });
    let re_op = RE_TRPC_OP.get_or_init(|| Regex::new(r#"\.(query|mutation)\s*\("#).unwrap());

    for cap in re_hdr.captures_iter(source) {
        let m = cap.get(0).unwrap();
        let name = &cap[1];
        let proc_kind = &cap[2];
        // Scan forward up to the next sibling procedure key or balanced object end (max 2,000 chars)
        let tail_end = (m.end() + 2000).min(source.len());
        let tail = source.get(m.end()..tail_end).unwrap_or("");
        let mut depth = 0i32;
        let mut seg_end = tail.len();
        for (off, ch) in tail.char_indices() {
            match ch {
                '(' | '{' | '[' => depth += 1,
                ')' | '}' | ']' => {
                    if depth == 0 {
                        seg_end = off;
                        break;
                    }
                    depth -= 1;
                }
                ',' if depth == 0 => {
                    seg_end = off;
                    break;
                }
                _ => {}
            }
        }
        let body = &tail[..seg_end];
        let Some(op_cap) = re_op.captures(body) else {
            continue;
        };
        let op = &op_cap[1];
        let line = line_of_offset(source, m.start());
        let lower_proc = proc_kind.to_lowercase();
        let auth_level = if lower_proc.contains("admin") {
            ApiAuthLevel::RoleRestricted
        } else if lower_proc.contains("protected") || lower_proc.contains("auth") {
            ApiAuthLevel::Authenticated
        } else if lower_proc.contains("public") {
            ApiAuthLevel::Public
        } else {
            ApiAuthLevel::Unknown
        };
        let validated = body.contains(".input(");
        let raw_path = format!("trpc.{name}");
        out.push(ApiEndpoint {
            id: format!("TRPC {} ({}:{})", name, rel_path, line),
            method: if op == "query" { RouteMethod::Get } else { RouteMethod::Post },
            raw_path: raw_path.clone(),
            normalized_path: raw_path.to_lowercase(),
            file_path: rel_path.to_string(),
            line,
            handler_name: name.to_string(),
            framework: "trpc".to_string(),
            protocol: ApiProtocol::Trpc,
            version: None,
            deprecated: false,
            service_scope: service_scope.to_string(),
            auth: ApiAuthInfo {
                level: auth_level,
                roles: if auth_level == ApiAuthLevel::RoleRestricted {
                    vec!["admin".to_string()]
                } else {
                    Vec::new()
                },
                middlewares: vec![proc_kind.to_string()],
                validated,
                rate_limited: false,
            },
            contract: ApiContract::default(),
            callers: Vec::new(),
            touched_tables: Vec::new(),
            outbound_deps: Vec::new(),
            hop_chain: Vec::new(),
        });
    }
}

fn extract_server_actions(
    rel_path: &str,
    source: &str,
    service_scope: &str,
    out: &mut Vec<ApiEndpoint>,
) {
    let head: String = source.lines().take(5).collect::<Vec<_>>().join("\n");
    let has_file_directive = head.contains("'use server'") || head.contains("\"use server\"");
    if !has_file_directive && !source.contains("'use server'") && !source.contains("\"use server\"") {
        return;
    }
    static RE_ACTION: OnceLock<Regex> = OnceLock::new();
    let re = RE_ACTION.get_or_init(|| {
        Regex::new(r#"(?m)^export\s+(?:async\s+function\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(|const\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*async\s*(?:\([^)]*\)|[a-zA-Z_][a-zA-Z0-9_]*)\s*=>)"#).unwrap()
    });
    for cap in re.captures_iter(source) {
        let m = cap.get(0).unwrap();
        if !has_file_directive {
            // For inline server actions, require `'use server'` within the next 5 lines
            let tail: String = source[m.start()..].lines().take(6).collect::<Vec<_>>().join("\n");
            if !tail.contains("'use server'") && !tail.contains("\"use server\"") {
                continue;
            }
        }
        let name = cap.get(1).or_else(|| cap.get(2)).map(|x| x.as_str()).unwrap_or("");
        if name.is_empty() {
            continue;
        }
        let line = line_of_offset(source, m.start());
        let raw_path = format!("action:{name}");
        out.push(ApiEndpoint {
            id: format!("ACTION {} ({}:{})", name, rel_path, line),
            method: RouteMethod::Post,
            raw_path: raw_path.clone(),
            normalized_path: raw_path.to_lowercase(),
            file_path: rel_path.to_string(),
            line,
            handler_name: name.to_string(),
            framework: "server-action".to_string(),
            protocol: ApiProtocol::ServerAction,
            version: None,
            deprecated: false,
            service_scope: service_scope.to_string(),
            auth: ApiAuthInfo {
                level: ApiAuthLevel::Unknown,
                roles: Vec::new(),
                middlewares: Vec::new(),
                validated: false,
                rate_limited: false,
            },
            contract: ApiContract::default(),
            callers: Vec::new(),
            touched_tables: Vec::new(),
            outbound_deps: Vec::new(),
            hop_chain: Vec::new(),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_graphql_grpc_trpc_and_server_actions() {
        let gql = "type Query {\n  user(id: ID!): User\n}\ntype Mutation {\n  createOrder(input: OrderInput!): Order\n}";
        let gql_eps = extract_non_rest_endpoints("schema.graphql", gql, "api");
        assert_eq!(gql_eps.len(), 2);
        assert_eq!(gql_eps[0].protocol, ApiProtocol::Graphql);
        assert_eq!(gql_eps[0].method, RouteMethod::Get);
        assert_eq!(gql_eps[1].method, RouteMethod::Post);

        let proto = "service Billing {\n  rpc Charge (ChargeReq) returns (ChargeResp);\n}";
        let grpc_eps = extract_non_rest_endpoints("billing.proto", proto, "billing");
        assert_eq!(grpc_eps.len(), 1);
        assert_eq!(grpc_eps[0].protocol, ApiProtocol::Grpc);
        assert_eq!(grpc_eps[0].raw_path, "/Billing/Charge");

        let trpc = "export const appRouter = router({\n  getOrders: protectedProcedure.input(OrderFilter).query(async () => []),\n  ping: publicProcedure.query(() => 'ok'),\n});";
        let trpc_eps = extract_non_rest_endpoints("server/router.ts", trpc, "server");
        assert_eq!(trpc_eps.len(), 2);
        assert_eq!(trpc_eps[0].auth.level, ApiAuthLevel::Authenticated);
        assert!(trpc_eps[0].auth.validated);
        assert_eq!(trpc_eps[1].auth.level, ApiAuthLevel::Public);

        let action = "'use server';\nexport async function submitCheckout(formData: FormData) {}";
        let act_eps = extract_non_rest_endpoints("app/actions.ts", action, "web");
        assert_eq!(act_eps.len(), 1);
        assert_eq!(act_eps[0].protocol, ApiProtocol::ServerAction);
    }
}
