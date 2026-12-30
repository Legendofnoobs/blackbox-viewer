import type { ApiEndpoint, ApiSchemaField } from './types';

export interface ApiEnvPreset {
  name: string;
  baseUrl: string;
}

export interface ContractDriftItem {
  path: string;
  kind: 'missing' | 'unexpected' | 'type-mismatch';
  expected?: string;
  actual?: string;
}

const ENVS_KEY = 'blackbox.api.envs.v1';
const ACTIVE_ENV_KEY = 'blackbox.api.activeEnv.v1';

export const DEFAULT_API_ENVS: ApiEnvPreset[] = [
  { name: 'Local :3000', baseUrl: 'http://127.0.0.1:3000' },
  { name: 'Local :8000', baseUrl: 'http://127.0.0.1:8000' },
  { name: 'Local :8080', baseUrl: 'http://127.0.0.1:8080' },
];

export function loadApiEnvs(): { envs: ApiEnvPreset[]; activeName: string } {
  try {
    const raw = localStorage.getItem(ENVS_KEY);
    const parsed = raw ? (JSON.parse(raw) as ApiEnvPreset[]) : null;
    const envs = Array.isArray(parsed) && parsed.length > 0 ? parsed : DEFAULT_API_ENVS;
    const active = localStorage.getItem(ACTIVE_ENV_KEY) ?? envs[0].name;
    const activeName = envs.some((e) => e.name === active) ? active : envs[0].name;
    return { envs, activeName };
  } catch {
    return { envs: DEFAULT_API_ENVS, activeName: DEFAULT_API_ENVS[0].name };
  }
}

export function saveApiEnvs(envs: ApiEnvPreset[], activeName: string): void {
  try {
    localStorage.setItem(ENVS_KEY, JSON.stringify(envs));
    localStorage.setItem(ACTIVE_ENV_KEY, activeName);
  } catch {
    // ignore storage errors
  }
}

export function extractPathParams(ep: ApiEndpoint): string[] {
  const names = new Set<string>();
  for (const p of ep.contract.pathParams ?? []) {
    if (p.name) names.add(p.name);
  }
  const re = /:([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(ep.rawPath)) !== null) {
    const name = m[1] || m[2];
    if (name) names.add(name);
  }
  return Array.from(names);
}

export function substitutePathParams(
  rawPath: string,
  baseUrl: string,
  params: Record<string, string>
): string {
  let path = rawPath;
  for (const [k, v] of Object.entries(params)) {
    const val = v.trim();
    if (!val) continue;
    path = path.replace(new RegExp(`:${k}(?=/|$)`), encodeURIComponent(val));
    path = path.replace(new RegExp(`\\{${k}\\}`), encodeURIComponent(val));
  }
  const cleanBase = baseUrl.replace(/\/+$/, '');
  return path.startsWith('/') ? `${cleanBase}${path}` : `${cleanBase}/${path}`;
}

export function buildCurlSnippet(
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: string
): string {
  const m = method === 'ANY' ? 'GET' : method.toUpperCase();
  const parts = [`curl -X ${m} '${url}'`];
  for (const [k, v] of Object.entries(headers)) {
    if (!k.trim()) continue;
    parts.push(`  -H '${k.replace(/'/g, "'\\''")}: ${v.replace(/'/g, "'\\''")}'`);
  }
  if (m !== 'GET' && m !== 'HEAD' && m !== 'DELETE' && body && body.trim()) {
    if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
      parts.push(`  -H 'Content-Type: application/json'`);
    }
    parts.push(`  -d '${body.replace(/'/g, "'\\''")}'`);
  }
  return parts.join(' \\\n');
}

export function buildFetchSnippet(
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: string
): string {
  const m = method === 'ANY' ? 'GET' : method.toUpperCase();
  const hdrs: Record<string, string> = { ...headers };
  const hasBody = m !== 'GET' && m !== 'HEAD' && m !== 'DELETE' && body && body.trim();
  if (hasBody && !Object.keys(hdrs).some((k) => k.toLowerCase() === 'content-type')) {
    hdrs['Content-Type'] = 'application/json';
  }
  const opts: string[] = [`  method: '${m}'`];
  if (Object.keys(hdrs).length > 0) {
    opts.push(`  headers: ${JSON.stringify(hdrs, null, 2).replace(/\n/g, '\n  ')}`);
  }
  if (hasBody) {
    opts.push(`  body: JSON.stringify(${body})`);
  }
  return `const res = await fetch('${url}', {\n${opts.join(',\n')},\n});\nconst data = await res.json();`;
}

export function buildAxiosSnippet(
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: string
): string {
  const m = (method === 'ANY' ? 'get' : method).toLowerCase();
  const hasBody = m !== 'get' && m !== 'head' && m !== 'delete' && body && body.trim();
  const cfg = Object.keys(headers).length > 0 ? `{ headers: ${JSON.stringify(headers)} }` : '';
  if (hasBody) {
    return `const { data } = await axios.${m}('${url}', ${body}${cfg ? `, ${cfg}` : ''});`;
  }
  return `const { data } = await axios.${m}('${url}'${cfg ? `, ${cfg}` : ''});`;
}

export function buildHttpxSnippet(
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: string
): string {
  const m = (method === 'ANY' ? 'get' : method).toLowerCase();
  const args = [`"${url}"`];
  if (Object.keys(headers).length > 0) {
    args.push(`headers=${JSON.stringify(headers)}`);
  }
  if (m !== 'get' && m !== 'head' && m !== 'delete' && body && body.trim()) {
    args.push(`json=${body}`);
  }
  return `import httpx\n\nres = httpx.${m}(${args.join(', ')})\nprint(res.status_code, res.json())`;
}

function inferType(val: unknown): string {
  if (val === null) return 'null';
  if (Array.isArray(val)) return 'array';
  return typeof val;
}

function expectedTypesMatch(schemaType: string, actual: string): boolean {
  const st = schemaType.toLowerCase();
  if (actual === 'null') return st.includes('null') || st.includes('?') || st.includes('any') || st.includes('unknown');
  if (st.includes('any') || st.includes('unknown') || st === 'object') return true;
  if (st.includes('string') || st === 'str' || st === 'uuid' || st === 'date') return actual === 'string';
  if (st.includes('number') || st.includes('int') || st.includes('float') || st.includes('double')) return actual === 'number';
  if (st.includes('bool')) return actual === 'boolean';
  if (st.includes('[]') || st.includes('array') || st.includes('list')) return actual === 'array';
  return true;
}

export function checkContractDrift(
  ep: ApiEndpoint,
  status: number,
  body: string
): ContractDriftItem[] | null {
  const matching = ep.contract.responses.find((r) => r.status === status && r.schema && r.schema.fields.length > 0)
    ?? ep.contract.responses.find((r) => r.schema && r.schema.fields.length > 0);
  if (!matching?.schema) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  const sample = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!sample || typeof sample !== 'object' || Array.isArray(sample)) return null;

  const obj = sample as Record<string, unknown>;
  const items: ContractDriftItem[] = [];
  const fields: ApiSchemaField[] = matching.schema.fields;
  const known = new Set<string>();

  for (const f of fields) {
    known.add(f.name);
    if (!(f.name in obj)) {
      if (f.required) {
        items.push({ path: f.name, kind: 'missing', expected: f.fieldType });
      }
      continue;
    }
    const act = inferType(obj[f.name]);
    if (!expectedTypesMatch(f.fieldType, act)) {
      items.push({ path: f.name, kind: 'type-mismatch', expected: f.fieldType, actual: act });
    }
  }

  for (const key of Object.keys(obj)) {
    if (!known.has(key)) {
      items.push({ path: key, kind: 'unexpected', actual: inferType(obj[key]) });
    }
  }

  return items;
}

export function buildSubsetHttp(endpoints: ApiEndpoint[], baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  return endpoints
    .map((ep) => {
      const m = ep.method === 'ANY' ? 'GET' : ep.method;
      const url = ep.rawPath.startsWith('/') ? `${clean}${ep.rawPath}` : `${clean}/${ep.rawPath}`;
      return `### ${m} ${ep.rawPath}\n${m} ${url}\n`;
    })
    .join('\n');
}

export function buildSubsetMermaid(endpoints: ApiEndpoint[]): string {
  const lines = ['flowchart LR'];
  for (let i = 0; i < endpoints.length; i++) {
    const ep = endpoints[i];
    const id = `EP${i}`;
    lines.push(`  ${id}["${ep.method} ${ep.rawPath}"]`);
    for (const c of ep.callers) {
      const cid = `C_${c.filePath.replace(/[^a-zA-Z0-9]/g, '_')}`;
      lines.push(`  ${cid}["${c.filePath.split('/').pop()}"] --> ${id}`);
    }
    for (const t of ep.touchedTables) {
      const tid = `DB_${t.table.replace(/[^a-zA-Z0-9]/g, '_')}`;
      lines.push(`  ${id} --> ${tid}[("${t.table}")]`);
    }
  }
  return lines.join('\n');
}
