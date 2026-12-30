import type {
  ApiBlastRadiusResult,
  ApiCatalogResult,
  ApiDiagnostic,
  ApiEndpoint,
  ApiRunResponsePayload,
  ApiSnapshotDiffResult,
  OutboundApiDep,
  RuntimeRequestEvent,
} from './types';

export interface ApiViewCallbacks {
  onOpenSource: (relativePath: string, line: number) => void;
  onQuickPeek: (relativePath: string, line: number) => void;
  onJumpToCode: (relativePath: string) => void;
  onJumpToDbTable: (table: string) => void;
  onRescan: () => void;
  onRequestBlastRadius: (endpointId: string) => void;
  onSaveNote: (endpointId: string, note: string) => void;
  onRunRequest: (req: {
    endpointId: string;
    method: string;
    url: string;
    body?: string;
    webhookSecret?: string;
    webhookStyle?: 'hmac' | 'github' | 'stripe';
  }) => void;
  onSaveSnapshot: (snap: {
    endpointId: string;
    method: string;
    url: string;
    status: number;
    durationMs: number;
    body: string;
  }) => void;
  onDiffSnapshot: (req: {
    endpointId: string;
    status: number;
    durationMs: number;
    body: string;
  }) => void;
  onExport: (format: 'openapi-json' | 'openapi-yaml' | 'http' | 'curl' | 'mermaid') => void;
  onCopyText: (text: string, label: string) => void;
}

type ApiSubView = 'spine' | 'catalog' | 'auth' | 'versions' | 'async';
type ApiFilter =
  | 'all'
  | 'dangling'
  | 'pii-exposure'
  | 'missing-auth'
  | 'orphaned-endpoint'
  | 'duplicate-route'
  | 'outbound-no-timeout';

function fileBasename(p: string): string {
  const parts = p.split('/');
  return parts[parts.length - 1] ?? p;
}

function methodClass(method: string): string {
  return `api-method api-method-${method.toLowerCase()}`;
}

function protocolBadgeLabel(protocol: string): string | null {
  switch (protocol) {
    case 'graphql': return 'GQL';
    case 'trpc': return 'tRPC';
    case 'grpc': return 'gRPC';
    case 'serverAction': return 'Action';
    case 'websocket': return 'WS';
    case 'sse': return 'SSE';
    case 'webhook': return 'Hook';
    case 'asyncQueue': return 'Queue';
    default: return null;
  }
}

function authBadgeLabel(level: string): string {
  switch (level) {
    case 'public':
      return 'Public';
    case 'authenticated':
      return 'Auth';
    case 'roleRestricted':
      return 'Role';
    case 'apiKey':
      return 'API Key';
    case 'webhookSigned':
      return 'Signed';
    default:
      return 'Unk';
  }
}

function authBadgeClass(level: string): string {
  switch (level) {
    case 'authenticated':
    case 'roleRestricted':
    case 'webhookSigned':
      return 'api-auth-ok';
    case 'apiKey':
      return 'api-auth-key';
    case 'public':
      return 'api-auth-public';
    default:
      return 'api-auth-unknown';
  }
}

export class ApiView {
  private readonly root: HTMLElement;
  private readonly toolbar: HTMLElement;
  private readonly content: HTMLElement;
  private readonly inspector: HTMLElement;
  private readonly inspectorTitle: HTMLElement;
  private readonly inspectorSub: HTMLElement;
  private readonly inspectorBody: HTMLElement;

  private catalog: ApiCatalogResult | null = null;
  private apiNotes: Record<string, string> = {};
  private activeBlast: ApiBlastRadiusResult | null = null;
  private lastResponses = new Map<string, ApiRunResponsePayload>();
  private lastDiffs = new Map<string, ApiSnapshotDiffResult>();
  private runtimeMetrics = new Map<string, { count: number; totalMs: number; errors: number; lastStatus: number }>();
  private baseUrl = 'http://127.0.0.1:3000';
  private subView: ApiSubView = 'spine';
  private activeFilter: ApiFilter = 'all';
  private serviceFilter = 'all';
  private searchQuery = '';
  private selectedId: string | null = null;

  constructor(container: HTMLElement, private readonly cb: ApiViewCallbacks) {
    this.root = container;
    this.root.innerHTML = '';

    this.toolbar = document.createElement('div');
    this.toolbar.className = 'view-subtoolbar api-subtoolbar';
    this.toolbar.setAttribute('role', 'toolbar');
    this.toolbar.setAttribute('aria-label', 'API view tools');

    this.content = document.createElement('div');
    this.content.className = 'api-content';

    this.inspector = document.createElement('aside');
    this.inspector.className = 'api-inspector hidden';
    this.inspector.setAttribute('aria-label', 'API Endpoint Inspector');

    const inspHeader = document.createElement('div');
    inspHeader.className = 'insp-header';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'insp-title-wrap';
    this.inspectorTitle = document.createElement('div');
    this.inspectorTitle.className = 'insp-filename';
    this.inspectorSub = document.createElement('div');
    this.inspectorSub.className = 'insp-path';
    titleWrap.append(this.inspectorTitle, this.inspectorSub);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'insp-close';
    closeBtn.textContent = '×';
    closeBtn.title = 'Close Inspector (Esc)';
    closeBtn.addEventListener('click', () => {
      this.selectedId = null;
      this.activeBlast = null;
      this.inspector.classList.add('hidden');
      this.renderContent();
    });
    inspHeader.append(titleWrap, closeBtn);

    this.inspectorBody = document.createElement('div');
    this.inspectorBody.className = 'insp-body';
    this.inspector.append(inspHeader, this.inspectorBody);

    this.root.append(this.toolbar, this.content, this.inspector);
    this.renderToolbar();
    this.renderContent();
  }

  public setCatalog(catalog: ApiCatalogResult): void {
    this.catalog = catalog;
    if (this.selectedId && !catalog.endpoints.some((e) => e.id === this.selectedId)) {
      this.selectedId = null;
      this.inspector.classList.add('hidden');
    }
    this.renderToolbar();
    this.renderContent();
    if (this.selectedId) {
      this.renderInspector();
    }
  }

  public setMetadata(apiNotes: Record<string, string>): void {
    this.apiNotes = apiNotes;
    if (this.selectedId) {
      this.renderInspector();
    }
  }

  public setBlastRadius(blast: ApiBlastRadiusResult): void {
    this.activeBlast = blast;
    if (this.selectedId === blast.endpointId) {
      this.renderInspector();
    }
  }

  public setRunResponse(res: ApiRunResponsePayload): void {
    this.lastResponses.set(res.endpointId, res);
    if (this.selectedId === res.endpointId) {
      this.renderInspector();
    }
  }

  public setSnapshotDiff(diff: ApiSnapshotDiffResult): void {
    this.lastDiffs.set(diff.endpointId, diff);
    if (this.selectedId === diff.endpointId) {
      this.renderInspector();
    }
  }

  public recordRuntimeEvent(ev: RuntimeRequestEvent): void {
    const key = `${ev.method.toUpperCase()} ${ev.normalizedPath}`;
    const prev = this.runtimeMetrics.get(key) ?? { count: 0, totalMs: 0, errors: 0, lastStatus: 200 };
    prev.count += 1;
    prev.totalMs += ev.durationMs;
    if (ev.status >= 400) prev.errors += 1;
    prev.lastStatus = ev.status;
    this.runtimeMetrics.set(key, prev);
    this.renderContent();
  }

  private getMetricForEndpoint(ep: ApiEndpoint) {
    return this.runtimeMetrics.get(`${ep.method.toUpperCase()} ${ep.normalizedPath}`) ?? null;
  }

  public setSearchQuery(query: string): void {
    this.searchQuery = query.trim().toLowerCase();
    this.renderContent();
  }

  public focusFirstMatch(): void {
    const filtered = this.filteredEndpoints();
    if (filtered.length > 0) {
      this.selectEndpoint(filtered[0].id);
    }
  }

  public focusEndpointById(id: string): void {
    if (!this.catalog?.endpoints.some((e) => e.id === id)) return;
    this.selectEndpoint(id);
  }

  public handleEscape(): boolean {
    if (this.selectedId) {
      this.selectedId = null;
      this.activeBlast = null;
      this.inspector.classList.add('hidden');
      this.renderContent();
      return true;
    }
    if (this.activeFilter !== 'all') {
      this.activeFilter = 'all';
      this.renderToolbar();
      this.renderContent();
      return true;
    }
    return false;
  }

  public handleSpaceQuickPeek(): boolean {
    const ep = this.getSelectedEndpoint();
    if (!ep) return false;
    this.cb.onQuickPeek(ep.filePath, ep.line);
    return true;
  }

  public triggerBlastForSelected(): boolean {
    const ep = this.getSelectedEndpoint();
    if (!ep) return false;
    this.cb.onRequestBlastRadius(ep.id);
    return true;
  }

  public getPaletteItems(): Array<{ label: string; detail: string; action: () => void }> {
    if (!this.catalog) return [];
    return this.catalog.endpoints.map((ep) => ({
      label: `${ep.method} ${ep.rawPath}`,
      detail: `${ep.framework} · ${ep.serviceScope} · ${fileBasename(ep.filePath)}:${ep.line}`,
      action: () => this.selectEndpoint(ep.id),
    }));
  }

  private getSelectedEndpoint(): ApiEndpoint | null {
    if (!this.catalog || !this.selectedId) return null;
    return this.catalog.endpoints.find((e) => e.id === this.selectedId) ?? null;
  }

  private selectEndpoint(id: string): void {
    this.selectedId = id;
    this.activeBlast = null;
    this.inspector.classList.remove('hidden');
    this.renderContent();
    this.renderInspector();
  }

  private diagnosticsForEndpoint(id: string): ApiDiagnostic[] {
    if (!this.catalog) return [];
    return this.catalog.diagnostics.filter((d) => d.endpointId === id);
  }

  private filteredEndpoints(): ApiEndpoint[] {
    if (!this.catalog) return [];
    return this.catalog.endpoints.filter((ep) => {
      if (this.serviceFilter !== 'all' && ep.serviceScope !== this.serviceFilter) {
        return false;
      }
      if (this.activeFilter !== 'all' && this.activeFilter !== 'dangling' && this.activeFilter !== 'outbound-no-timeout') {
        const diags = this.diagnosticsForEndpoint(ep.id);
        if (!diags.some((d) => d.kind === this.activeFilter)) {
          return false;
        }
      }
      if (this.searchQuery) {
        const hay = `${ep.method} ${ep.rawPath} ${ep.filePath} ${ep.framework} ${ep.serviceScope} ${ep.handlerName}`.toLowerCase();
        if (!hay.includes(this.searchQuery)) {
          return false;
        }
      }
      return true;
    });
  }

  private renderToolbar(): void {
    this.toolbar.innerHTML = '';

    // View mode switch
    const seg = document.createElement('div');
    seg.className = 'layout-switch';
    for (const [id, label] of [
      ['spine', 'Spine'],
      ['catalog', 'Catalog'],
      ['auth', 'Auth Matrix'],
      ['versions', 'Versions'],
      ['async', 'Async'],
    ] as const) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.classList.toggle('active', this.subView === id);
      btn.addEventListener('click', () => {
        this.subView = id;
        this.renderToolbar();
        this.renderContent();
      });
      seg.appendChild(btn);
    }
    this.toolbar.appendChild(seg);

    // Health score pill
    if (this.catalog) {
      const score = this.catalog.healthScore;
      const pill = document.createElement('span');
      pill.className = `api-health-pill ${score >= 85 ? 'good' : score >= 60 ? 'warn' : 'bad'}`;
      pill.textContent = `Health ${score}`;
      const tips = this.catalog.healthBreakdown
        .map((b) => `${b.label}: ${b.count} (-${b.penalty})`)
        .join('\n');
      pill.title = tips || 'No API diagnostics detected';
      this.toolbar.appendChild(pill);

      // Service scope pills if multiple scopes exist
      const scopes = Array.from(new Set(this.catalog.endpoints.map((e) => e.serviceScope))).sort();
      if (scopes.length > 1) {
        const scopeSel = document.createElement('div');
        scopeSel.className = 'api-filter-row';
        for (const sc of ['all', ...scopes]) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = `chip ${this.serviceFilter === sc ? 'active' : ''}`;
          b.textContent = sc === 'all' ? 'All services' : sc;
          b.addEventListener('click', () => {
            this.serviceFilter = sc;
            this.renderToolbar();
            this.renderContent();
          });
          scopeSel.appendChild(b);
        }
        this.toolbar.appendChild(scopeSel);
      }

      // Diagnostic filter chips
      const filters: Array<[ApiFilter, string, number]> = [
        ['all', 'All', this.catalog.endpoints.length],
        ['dangling', 'Dangling', this.catalog.unmatchedCalls.length],
        ['pii-exposure', 'PII', this.catalog.diagnostics.filter((d) => d.kind === 'pii-exposure').length],
        ['missing-auth', 'No Auth', this.catalog.diagnostics.filter((d) => d.kind === 'missing-auth').length],
        ['orphaned-endpoint', 'Orphans', this.catalog.diagnostics.filter((d) => d.kind === 'orphaned-endpoint').length],
        ['outbound-no-timeout', 'Outbound', this.catalog.outboundDeps.length],
      ];
      const fRow = document.createElement('div');
      fRow.className = 'api-filter-row';
      for (const [id, label, count] of filters) {
        if (id !== 'all' && count === 0) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `chip ${this.activeFilter === id ? 'active' : ''}`;
        btn.textContent = `${label} ${count}`;
        btn.addEventListener('click', () => {
          this.activeFilter = id;
          this.renderToolbar();
          this.renderContent();
        });
        fRow.appendChild(btn);
      }
      this.toolbar.appendChild(fRow);
    }

    const rescanBtn = document.createElement('button');
    rescanBtn.type = 'button';
    rescanBtn.className = 'erd-tool-btn';
    rescanBtn.textContent = 'Rescan';
    rescanBtn.addEventListener('click', () => this.cb.onRescan());
    this.toolbar.appendChild(rescanBtn);

    if (this.catalog) {
      for (const [fmt, label] of [
        ['openapi-json', 'OpenAPI'],
        ['http', '.http'],
        ['mermaid', 'Mermaid'],
      ] as const) {
        const eb = document.createElement('button');
        eb.type = 'button';
        eb.className = 'erd-tool-btn';
        eb.textContent = label;
        eb.title = `Export API catalog as ${label}`;
        eb.addEventListener('click', () => this.cb.onExport(fmt));
        this.toolbar.appendChild(eb);
      }
    }
  }

  private renderContent(): void {
    this.content.innerHTML = '';
    if (!this.catalog) {
      const empty = document.createElement('div');
      empty.className = 'api-empty';
      empty.textContent = 'Scanning API endpoints, contracts, callers, and DB links…';
      this.content.appendChild(empty);
      return;
    }

    if (this.activeFilter === 'dangling') {
      this.renderDanglingList();
      return;
    }
    if (this.activeFilter === 'outbound-no-timeout') {
      this.renderOutboundList(this.catalog.outboundDeps);
      return;
    }

    switch (this.subView) {
      case 'spine':
        this.renderSpineView();
        break;
      case 'catalog':
        this.renderCatalogView();
        break;
      case 'auth':
        this.renderAuthMatrixView();
        break;
      case 'versions':
        this.renderVersionsView();
        break;
      case 'async':
        this.renderAsyncFlowsView();
        break;
    }
  }

  private renderDanglingList(): void {
    const wrap = document.createElement('div');
    wrap.className = 'api-section-list';
    const title = document.createElement('h3');
    title.className = 'api-section-title';
    title.textContent = `Dangling / Unmatched Client Calls (${this.catalog!.unmatchedCalls.length})`;
    wrap.appendChild(title);

    for (const u of this.catalog!.unmatchedCalls) {
      const card = document.createElement('div');
      card.className = 'api-ep-card api-card-error';
      const top = document.createElement('div');
      top.className = 'api-ep-top';
      const m = document.createElement('span');
      m.className = methodClass(u.method);
      m.textContent = u.method;
      const p = document.createElement('span');
      p.className = 'api-ep-path';
      p.textContent = u.rawPath;
      top.append(m, p);
      const sub = document.createElement('div');
      sub.className = 'api-ep-meta';
      sub.textContent = `${fileBasename(u.filePath)}:${u.line} · ${u.reason ?? 'no matching route'}`;
      card.append(top, sub);
      card.addEventListener('click', () => this.cb.onOpenSource(u.filePath, u.line));
      wrap.appendChild(card);
    }
    this.content.appendChild(wrap);
  }

  private renderOutboundList(deps: OutboundApiDep[]): void {
    const wrap = document.createElement('div');
    wrap.className = 'api-section-list';
    const title = document.createElement('h3');
    title.className = 'api-section-title';
    title.textContent = `Outbound Third-Party APIs (${deps.length})`;
    wrap.appendChild(title);

    for (const d of deps) {
      const card = document.createElement('div');
      card.className = `api-ep-card ${d.hasTimeout ? '' : 'api-card-warn'}`;
      const top = document.createElement('div');
      top.className = 'api-ep-top';
      const prov = document.createElement('span');
      prov.className = 'api-badge api-badge-ext';
      prov.textContent = d.provider;
      const path = document.createElement('span');
      path.className = 'api-ep-path';
      path.textContent = `${d.method} ${d.baseUrl}${d.path}`;
      top.append(prov, path);
      const meta = document.createElement('div');
      meta.className = 'api-ep-meta';
      meta.textContent = `${fileBasename(d.filePath)}:${d.line} · ${d.hasTimeout ? 'timeout ✓' : 'no timeout ⚠'} · ${d.hasRetry ? 'retry ✓' : 'no retry'} · ${d.hasErrorHandling ? 'error handled ✓' : 'unhandled'}`;
      card.append(top, meta);
      card.addEventListener('click', () => this.cb.onOpenSource(d.filePath, d.line));
      wrap.appendChild(card);
    }
    this.content.appendChild(wrap);
  }

  private renderSpineView(): void {
    const endpoints = this.filteredEndpoints();
    if (endpoints.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'api-empty';
      empty.textContent = 'No API endpoints match the current filter.';
      this.content.appendChild(empty);
      return;
    }

    const spine = document.createElement('div');
    spine.className = 'api-spine';

    // Column 1: Callers (UI / Client files)
    const colCallers = document.createElement('div');
    colCallers.className = 'api-spine-col';
    const cHead = document.createElement('div');
    cHead.className = 'api-col-header';
    cHead.textContent = 'Frontend Callers';
    colCallers.appendChild(cHead);

    // Column 2: Endpoints
    const colEps = document.createElement('div');
    colEps.className = 'api-spine-col api-spine-center';
    const eHead = document.createElement('div');
    eHead.className = 'api-col-header';
    eHead.textContent = `Endpoints (${endpoints.length})`;
    colEps.appendChild(eHead);

    // Column 3: DB Tables & External APIs
    const colDown = document.createElement('div');
    colDown.className = 'api-spine-col';
    const dHead = document.createElement('div');
    dHead.className = 'api-col-header';
    dHead.textContent = 'DB Tables & External APIs';
    colDown.appendChild(dHead);

    const activeEp = this.getSelectedEndpoint();
    const callerFiles = new Map<string, { file: string; line: number; count: number; linked: boolean }>();
    const dbTargets = new Map<string, { table: string; hasPii: boolean; linked: boolean }>();
    const extTargets = new Map<string, { dep: OutboundApiDep; linked: boolean }>();

    for (const ep of endpoints) {
      const isActive = activeEp?.id === ep.id;
      for (const c of ep.callers) {
        const prev = callerFiles.get(c.filePath);
        callerFiles.set(c.filePath, {
          file: c.filePath,
          line: prev?.line ?? c.line,
          count: (prev?.count ?? 0) + 1,
          linked: (prev?.linked ?? false) || isActive,
        });
      }
      for (const t of ep.touchedTables) {
        const prev = dbTargets.get(t.table);
        dbTargets.set(t.table, {
          table: t.table,
          hasPii: (prev?.hasPii ?? false) || t.hasPii,
          linked: (prev?.linked ?? false) || isActive,
        });
      }
      for (const depId of ep.outboundDeps) {
        const dep = this.catalog?.outboundDeps.find((d) => d.id === depId);
        if (dep) {
          const prev = extTargets.get(dep.id);
          extTargets.set(dep.id, { dep, linked: (prev?.linked ?? false) || isActive });
        }
      }

      const diags = this.diagnosticsForEndpoint(ep.id);
      const hasErr = diags.some((d) => d.severity === 'error');
      const hasWarn = diags.some((d) => d.severity === 'warning');

      const card = document.createElement('button');
      card.type = 'button';
      card.className = `api-ep-card ${ep.id === this.selectedId ? 'selected' : ''} ${hasErr ? 'api-card-error' : hasWarn ? 'api-card-warn' : ''}`;
      const top = document.createElement('div');
      top.className = 'api-ep-top';
      const m = document.createElement('span');
      m.className = methodClass(ep.method);
      m.textContent = ep.method;
      const p = document.createElement('span');
      p.className = 'api-ep-path';
      p.textContent = ep.rawPath;
      const auth = document.createElement('span');
      auth.className = `api-badge ${authBadgeClass(ep.auth.level)}`;
      auth.textContent = authBadgeLabel(ep.auth.level);
      top.append(m);
      const protoLabel = protocolBadgeLabel(ep.protocol);
      if (protoLabel) {
        const pb = document.createElement('span');
        pb.className = 'api-badge api-badge-proto';
        pb.textContent = protoLabel;
        top.append(pb);
      }
      top.append(p, auth);

      const meta = document.createElement('div');
      meta.className = 'api-ep-meta';
      const bits = [ep.framework, `${ep.callers.length} caller${ep.callers.length === 1 ? '' : 's'}`];
      if (ep.touchedTables.length > 0) bits.push(`${ep.touchedTables.length} table${ep.touchedTables.length === 1 ? '' : 's'}`);
      if (ep.outboundDeps.length > 0) bits.push(`${ep.outboundDeps.length} ext`);
      if (ep.deprecated) bits.push('deprecated');
      const mStat = this.getMetricForEndpoint(ep);
      if (mStat) {
        const avg = Math.round(mStat.totalMs / mStat.count);
        bits.push(`live ${mStat.count} req · ${avg}ms${mStat.errors > 0 ? ` · ${mStat.errors} err` : ''}`);
      }
      meta.textContent = bits.join(' · ');

      card.append(top, meta);
      card.addEventListener('click', () => this.selectEndpoint(ep.id));
      colEps.appendChild(card);
    }

    // Populate Callers column
    for (const item of callerFiles.values()) {
      const node = document.createElement('button');
      node.type = 'button';
      node.className = `api-side-card ${activeEp ? (item.linked ? 'linked' : 'dimmed') : ''}`;
      node.innerHTML = `<span class="api-side-title">${fileBasename(item.file)}</span><span class="api-side-sub">${item.file} · ${item.count} call${item.count === 1 ? '' : 's'}</span>`;
      node.addEventListener('click', () => this.cb.onJumpToCode(item.file));
      colCallers.appendChild(node);
    }
    if (callerFiles.size === 0) {
      const empty = document.createElement('div');
      empty.className = 'api-col-empty';
      empty.textContent = 'No internal callers matched';
      colCallers.appendChild(empty);
    }

    // Populate Downstream DB & External column
    for (const t of dbTargets.values()) {
      const node = document.createElement('button');
      node.type = 'button';
      node.className = `api-side-card api-side-db ${activeEp ? (t.linked ? 'linked' : 'dimmed') : ''}`;
      node.innerHTML = `<span class="api-side-title">DB: ${t.table}${t.hasPii ? ' <span class="api-pii-tag">PII</span>' : ''}</span><span class="api-side-sub">Click to open in DB View</span>`;
      node.addEventListener('click', () => this.cb.onJumpToDbTable(t.table));
      colDown.appendChild(node);
    }
    for (const e of extTargets.values()) {
      const node = document.createElement('button');
      node.type = 'button';
      node.className = `api-side-card api-side-ext ${activeEp ? (e.linked ? 'linked' : 'dimmed') : ''}`;
      node.innerHTML = `<span class="api-side-title">${e.dep.provider}</span><span class="api-side-sub">${e.dep.baseUrl}${e.dep.hasTimeout ? '' : ' · no timeout'}</span>`;
      node.addEventListener('click', () => this.cb.onOpenSource(e.dep.filePath, e.dep.line));
      colDown.appendChild(node);
    }
    if (dbTargets.size === 0 && extTargets.size === 0) {
      const empty = document.createElement('div');
      empty.className = 'api-col-empty';
      empty.textContent = 'No DB or external API links detected';
      colDown.appendChild(empty);
    }

    spine.append(colCallers, colEps, colDown);
    this.content.appendChild(spine);
  }

  private renderCatalogView(): void {
    const endpoints = this.filteredEndpoints();
    const table = document.createElement('table');
    table.className = 'api-table';
    table.innerHTML = `<thead><tr>
      <th>Method</th><th>Path</th><th>Auth</th><th>Framework</th><th>Service</th><th>Callers</th><th>DB</th><th>Issues</th>
    </tr></thead>`;
    const tbody = document.createElement('tbody');
    for (const ep of endpoints) {
      const tr = document.createElement('tr');
      tr.className = ep.id === this.selectedId ? 'selected' : '';
      const diags = this.diagnosticsForEndpoint(ep.id);
      tr.innerHTML = `
        <td><span class="${methodClass(ep.method)}">${ep.method}</span></td>
        <td class="api-td-path">${ep.rawPath}${ep.deprecated ? ' <span class="api-pii-tag">deprecated</span>' : ''}</td>
        <td><span class="api-badge ${authBadgeClass(ep.auth.level)}">${authBadgeLabel(ep.auth.level)}</span></td>
        <td>${ep.framework}</td>
        <td>${ep.serviceScope}</td>
        <td>${ep.callers.length}</td>
        <td>${ep.touchedTables.length}</td>
        <td>${diags.length > 0 ? diags.length : '—'}</td>
      `;
      tr.addEventListener('click', () => this.selectEndpoint(ep.id));
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    this.content.appendChild(table);
  }

  private renderAuthMatrixView(): void {
    const endpoints = this.filteredEndpoints();
    const levels = ['public', 'authenticated', 'roleRestricted', 'apiKey', 'webhookSigned', 'unknown'] as const;
    const labels = ['Public', 'Auth', 'Role', 'API Key', 'Webhook Sig', 'Unknown'];
    const table = document.createElement('table');
    table.className = 'api-table api-auth-matrix';
    table.innerHTML = `<thead><tr><th>Endpoint</th>${labels.map((l) => `<th class="center">${l}</th>`).join('')}<th>Validated</th></tr></thead>`;
    const tbody = document.createElement('tbody');
    for (const ep of endpoints) {
      const tr = document.createElement('tr');
      tr.className = ep.id === this.selectedId ? 'selected' : '';
      const cells = levels
        .map((lvl) => {
          const match = ep.auth.level === lvl;
          const warn = match && lvl === 'unknown' && ep.method !== 'GET';
          return `<td class="center">${match ? `<span class="api-matrix-dot ${warn ? 'warn' : 'on'}">●</span>` : ''}</td>`;
        })
        .join('');
      tr.innerHTML = `<td><span class="${methodClass(ep.method)}">${ep.method}</span> <span class="api-td-path">${ep.rawPath}</span></td>${cells}<td class="center">${ep.auth.validated ? '✓' : '—'}</td>`;
      tr.addEventListener('click', () => this.selectEndpoint(ep.id));
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    this.content.appendChild(table);
  }

  private renderVersionsView(): void {
    const wrap = document.createElement('div');
    wrap.className = 'api-section-list';
    const versions = this.catalog?.versions ?? [];
    if (versions.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'api-empty';
      empty.textContent = 'No versioned route prefixes (/v1/, /v2/, …) detected.';
      wrap.appendChild(empty);
      this.content.appendChild(wrap);
      return;
    }
    for (const v of versions) {
      const card = document.createElement('div');
      card.className = 'api-ep-card';
      card.innerHTML = `<div class="api-ep-top"><span class="api-badge api-auth-key">${v.version}</span><span class="api-ep-path">${v.endpointCount} endpoints</span></div>
        <div class="api-ep-meta">${v.callerCount} internal callers · ${v.deprecatedCount} deprecated</div>`;
      wrap.appendChild(card);
    }
    this.content.appendChild(wrap);
  }

  private renderAsyncFlowsView(): void {
    const wrap = document.createElement('div');
    wrap.className = 'api-section-list';
    const flows = this.catalog?.asyncFlows ?? [];
    if (flows.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'api-empty';
      empty.textContent = 'No async queue, pub/sub, WebSocket, or Celery event flows detected.';
      wrap.appendChild(empty);
      this.content.appendChild(wrap);
      return;
    }
    const title = document.createElement('h3');
    title.className = 'api-section-title';
    title.textContent = `Async & Event Flows (${flows.length})`;
    wrap.appendChild(title);
    for (const f of flows) {
      const card = document.createElement('div');
      card.className = `api-ep-card ${f.consumerFile ? '' : 'api-card-warn'}`;
      card.innerHTML = `<div class="api-ep-top"><span class="api-badge api-badge-proto">${f.kind}</span><span class="api-ep-path">${f.key}</span></div>
        <div class="api-ep-meta">${fileBasename(f.producerFile)}:${f.producerLine} → ${f.consumerFile ? `${fileBasename(f.consumerFile)}:${f.consumerLine ?? 1}` : 'no consumer detected'}</div>`;
      card.addEventListener('click', () => this.cb.onOpenSource(f.producerFile, f.producerLine));
      wrap.appendChild(card);
    }
    this.content.appendChild(wrap);
  }

  private renderInspector(): void {
    const ep = this.getSelectedEndpoint();
    if (!ep) return;
    this.inspectorTitle.textContent = `${ep.method} ${ep.rawPath}`;
    this.inspectorSub.textContent = `${ep.filePath}:${ep.line} · ${ep.framework}`;
    this.inspectorBody.innerHTML = '';

    // Actions row
    const actions = document.createElement('div');
    actions.className = 'api-insp-actions';
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'erd-tool-btn';
    openBtn.textContent = 'Open Source';
    openBtn.addEventListener('click', () => this.cb.onOpenSource(ep.filePath, ep.line));

    const blastBtn = document.createElement('button');
    blastBtn.type = 'button';
    blastBtn.className = 'erd-tool-btn';
    blastBtn.textContent = 'Blast Radius';
    blastBtn.addEventListener('click', () => this.cb.onRequestBlastRadius(ep.id));

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'erd-tool-btn';
    copyBtn.textContent = 'Copy Path';
    copyBtn.addEventListener('click', () => this.cb.onCopyText(`${ep.method} ${ep.rawPath}`, 'endpoint'));
    actions.append(openBtn, blastBtn, copyBtn);
    this.inspectorBody.appendChild(actions);

    // Blast radius summary if loaded
    if (this.activeBlast && this.activeBlast.endpointId === ep.id) {
      const bSec = document.createElement('div');
      bSec.className = 'insp-section';
      bSec.innerHTML = `<div class="insp-sec-title">Blast Radius</div>
        <div class="api-insp-kv">${this.activeBlast.affectedUiComponents.length} UI components · ${this.activeBlast.downstreamServices.length} downstream files · ${this.activeBlast.touchedTables.length} DB tables</div>`;
      this.inspectorBody.appendChild(bSec);
    }

    // Auth & Middleware
    const authSec = document.createElement('div');
    authSec.className = 'insp-section';
    authSec.innerHTML = `<div class="insp-sec-title">Auth &amp; Security</div>
      <div class="api-insp-kv">Level: <strong>${authBadgeLabel(ep.auth.level)}</strong> · Validated: ${ep.auth.validated ? 'Yes' : 'No'} · Rate limited: ${ep.auth.rateLimited ? 'Yes' : 'No'}</div>
      ${ep.auth.roles.length > 0 ? `<div class="api-insp-kv">Roles: ${ep.auth.roles.join(', ')}</div>` : ''}
      ${ep.auth.middlewares.length > 0 ? `<div class="api-insp-kv">Middleware: ${ep.auth.middlewares.join(', ')}</div>` : ''}`;
    this.inspectorBody.appendChild(authSec);

    // Diagnostics
    const diags = this.diagnosticsForEndpoint(ep.id);
    if (diags.length > 0) {
      const dSec = document.createElement('div');
      dSec.className = 'insp-section';
      const title = document.createElement('div');
      title.className = 'insp-sec-title';
      title.textContent = `Diagnostics (${diags.length})`;
      dSec.appendChild(title);
      for (const d of diags) {
        const row = document.createElement('div');
        row.className = `insp-row-btn ${d.severity === 'error' ? 'insp-diag-err' : 'insp-diag-warn'}`;
        row.textContent = d.message;
        dSec.appendChild(row);
      }
      this.inspectorBody.appendChild(dSec);
    }

    // Contract
    if (ep.contract.pathParams.length > 0 || ep.contract.requestBody || ep.contract.statusCodes.length > 0) {
      const cSec = document.createElement('div');
      cSec.className = 'insp-section';
      const t = document.createElement('div');
      t.className = 'insp-sec-title';
      t.textContent = 'Contract & Status Codes';
      cSec.appendChild(t);
      if (ep.contract.pathParams.length > 0) {
        const p = document.createElement('div');
        p.className = 'api-insp-kv';
        p.textContent = `Path params: ${ep.contract.pathParams.map((f) => f.name).join(', ')}`;
        cSec.appendChild(p);
      }
      if (ep.contract.requestBody) {
        const b = document.createElement('div');
        b.className = 'api-insp-kv';
        b.textContent = `Request (${ep.contract.requestBody.source}): ${ep.contract.requestBody.fields.map((f) => `${f.name}:${f.fieldType}`).join(', ')}`;
        cSec.appendChild(b);
      }
      if (ep.contract.statusCodes.length > 0) {
        const s = document.createElement('div');
        s.className = 'api-insp-kv';
        s.textContent = `Statuses: ${Array.from(new Set(ep.contract.statusCodes.map((x) => x.status))).sort().join(', ')}`;
        cSec.appendChild(s);
      }
      this.inspectorBody.appendChild(cSec);
    }

    // Callers
    if (ep.callers.length > 0) {
      const clSec = document.createElement('div');
      clSec.className = 'insp-section';
      const t = document.createElement('div');
      t.className = 'insp-sec-title';
      t.textContent = `Callers (${ep.callers.length})`;
      clSec.appendChild(t);
      for (const c of ep.callers) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'insp-row-btn';
        btn.textContent = `${fileBasename(c.filePath)}:${c.line}${c.handlesErrors ? '' : ' (no error handling)'}`;
        btn.addEventListener('click', () => this.cb.onJumpToCode(c.filePath));
        clSec.appendChild(btn);
      }
      this.inspectorBody.appendChild(clSec);
    }

    // DB Tables
    if (ep.touchedTables.length > 0) {
      const dbSec = document.createElement('div');
      dbSec.className = 'insp-section';
      const t = document.createElement('div');
      t.className = 'insp-sec-title';
      t.textContent = `DB Tables (${ep.touchedTables.length})`;
      dbSec.appendChild(t);
      for (const tbl of ep.touchedTables) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'insp-row-btn';
        btn.textContent = `${tbl.table}${tbl.hasPii ? ` (PII: ${tbl.piiColumns.join(', ')})` : ''}`;
        btn.addEventListener('click', () => this.cb.onJumpToDbTable(tbl.table));
        dbSec.appendChild(btn);
      }
      this.inspectorBody.appendChild(dbSec);
    }

    // Try It & Golden Snapshots
    const trySec = document.createElement('div');
    trySec.className = 'insp-section';
    const tryTitle = document.createElement('div');
    tryTitle.className = 'insp-sec-title';
    tryTitle.textContent = 'Try It & Snapshot';
    trySec.appendChild(tryTitle);

    const urlInput = document.createElement('input');
    urlInput.type = 'text';
    urlInput.className = 'api-input';
    urlInput.value = ep.rawPath.startsWith('/') ? `${this.baseUrl}${ep.rawPath}` : `${this.baseUrl}/${ep.rawPath}`;
    trySec.appendChild(urlInput);

    let bodyArea: HTMLTextAreaElement | null = null;
    if (ep.method !== 'GET' && ep.method !== 'DELETE') {
      bodyArea = document.createElement('textarea');
      bodyArea.className = 'insp-note-box api-body-box';
      const sampleObj: Record<string, unknown> = {};
      for (const f of ep.contract.requestBody?.fields ?? []) {
        const ft = f.fieldType.toLowerCase();
        sampleObj[f.name] = ft.includes('num') || ft.includes('int') ? 0 : ft.includes('bool') ? false : '';
      }
      bodyArea.value = Object.keys(sampleObj).length > 0 ? JSON.stringify(sampleObj, null, 2) : '{}';
      trySec.appendChild(bodyArea);
    }

    const sendRow = document.createElement('div');
    sendRow.className = 'api-insp-actions';
    sendRow.style.marginTop = '6px';
    const sendBtn = document.createElement('button');
    sendBtn.type = 'button';
    sendBtn.className = 'erd-tool-btn api-send-btn';
    sendBtn.textContent = `Send ${ep.method}`;
    sendBtn.addEventListener('click', () => {
      this.cb.onRunRequest({
        endpointId: ep.id,
        method: ep.method === 'ANY' ? 'GET' : ep.method,
        url: urlInput.value.trim(),
        body: bodyArea?.value,
      });
    });
    sendRow.appendChild(sendBtn);

    const lastRes = this.lastResponses.get(ep.id);
    if (lastRes) {
      const saveSnapBtn = document.createElement('button');
      saveSnapBtn.type = 'button';
      saveSnapBtn.className = 'erd-tool-btn';
      saveSnapBtn.textContent = 'Save Snap';
      saveSnapBtn.addEventListener('click', () => {
        this.cb.onSaveSnapshot({
          endpointId: ep.id,
          method: ep.method,
          url: urlInput.value.trim(),
          status: lastRes.status,
          durationMs: lastRes.durationMs,
          body: lastRes.body,
        });
      });

      const diffSnapBtn = document.createElement('button');
      diffSnapBtn.type = 'button';
      diffSnapBtn.className = 'erd-tool-btn';
      diffSnapBtn.textContent = 'Diff Snap';
      diffSnapBtn.addEventListener('click', () => {
        this.cb.onDiffSnapshot({
          endpointId: ep.id,
          status: lastRes.status,
          durationMs: lastRes.durationMs,
          body: lastRes.body,
        });
      });
      sendRow.append(saveSnapBtn, diffSnapBtn);
    }
    trySec.appendChild(sendRow);

    if (lastRes) {
      const resBox = document.createElement('pre');
      resBox.className = `api-res-box ${lastRes.ok ? 'ok' : 'err'}`;
      let pretty = lastRes.body;
      try {
        pretty = JSON.stringify(JSON.parse(lastRes.body), null, 2);
      } catch {
        // leave plain text
      }
      const head = lastRes.error
        ? `ERROR · ${lastRes.durationMs}ms\n${lastRes.error}`
        : `${lastRes.status} ${lastRes.statusText} · ${lastRes.durationMs}ms\n${pretty.slice(0, 1500)}`;
      resBox.textContent = head;
      trySec.appendChild(resBox);
    }

    const lastDiff = this.lastDiffs.get(ep.id);
    if (lastDiff) {
      const dBox = document.createElement('div');
      dBox.className = 'api-insp-kv';
      dBox.textContent = !lastDiff.hasSnapshot
        ? 'No saved snapshot yet — click Save Snap first.'
        : lastDiff.entries.length === 0 && !lastDiff.statusChanged
          ? `Matches snapshot (${lastDiff.afterStatus}, Δ${lastDiff.latencyDeltaMs ?? 0}ms)`
          : `Diff vs snapshot: status ${lastDiff.beforeStatus}→${lastDiff.afterStatus}, ${lastDiff.entries.length} field change(s)`;
      trySec.appendChild(dBox);
    }
    this.inspectorBody.appendChild(trySec);

    // Notes
    const nSec = document.createElement('div');
    nSec.className = 'insp-section';
    const nt = document.createElement('div');
    nt.className = 'insp-sec-title';
    nt.textContent = 'Note';
    const area = document.createElement('textarea');
    area.className = 'insp-note-box';
    area.placeholder = 'Add an architectural note for this endpoint…';
    area.value = this.apiNotes[ep.id] ?? '';
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'erd-tool-btn';
    saveBtn.style.marginTop = '6px';
    saveBtn.textContent = 'Save Note';
    saveBtn.addEventListener('click', () => this.cb.onSaveNote(ep.id, area.value));
    nSec.append(nt, area, saveBtn);
    this.inspectorBody.appendChild(nSec);
  }
}
