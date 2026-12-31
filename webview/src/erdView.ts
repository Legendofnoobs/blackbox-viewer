import { CustomSelect, CustomSlider } from './controls';
import { fileBasename, prefersReducedMotion, SVG_NS } from './shared/domUtils';
import { WheelGestureClassifier, type NavMode } from './wheelNav';
import { exportToDbml, exportToMermaid, exportToSqlDdl } from './erdExport';
import { checkIndexCoverage, findShortestJoinPath, type JoinPathResult } from './erdQueries';
import { cloneSchemaForDraft, generateDraftMigrationSql } from './erdScratchpad';
import type {
  DbBlastRadiusResult,
  DbColumn,
  DbDiagnostic,
  DbMigrationStep,
  DbNPlusOneAlert,
  DbQueryEvent,
  DbSchemaDiffResult,
  DbSchemaResult,
  DbTable,
  LiveDbIntrospectionResult,
  LivePreviewResult,
  SavedDbView,
  TableCodeUsage,
} from './types';

interface TablePos {
  x: number;
  y: number;
}

export interface ErdCallbacks {
  onOpenSource: (relativePath: string, line: number) => void;
  onQuickPeek: (relativePath: string, line: number) => void;
  onJumpToCode: (relativePath: string) => void;
  onRescan: () => void;
  onRequestTimeline: () => void;
  onRequestDiff: (baseRef: string) => void;
  onRequestCodeUsages: (table: string) => void;
  onRequestBlastRadius: (table: string, column?: string) => void;
  onSaveNote: (table: string, note: string) => void;
  onSaveView: (name: string, tables: string[], positions?: Record<string, TablePos>) => void;
  onDeleteView: (name: string) => void;
  onExportFile: (defaultName: string, content: string, isBase64?: boolean) => void;
  onCreateMigration: (fileName: string, sql: string) => void;
  onLiveConnect: (prompt: boolean) => void;
  onLiveDisconnect: () => void;
  onLivePreview: (table: string) => void;
  onCopyText: (text: string, label: string) => void;
}

type DbFilterKind =
  | 'all'
  | 'missing-fk-index'
  | 'missing-pk'
  | 'orphan-table'
  | 'cascade-chain'
  | 'pii-column'
  | 'missing-rls'
  | 'migration';

const CARD_WIDTH = 256;
const CARD_HEADER_H = 38;
const CARD_ROW_H = 26;
const CARD_PAD_BOTTOM = 6;
const COL_GAP = 72;
const ROW_GAP = 48;

function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export class ErdView {
  private readonly root: HTMLElement;
  private readonly viewport: HTMLElement;
  private readonly world: HTMLElement;
  private readonly edgesSvg: SVGSVGElement;
  private readonly cardsLayer: HTMLElement;
  private readonly edgeTooltip: HTMLElement;
  private readonly emptyState: HTMLElement;
  private readonly dock: HTMLElement;
  private readonly zoomLabel: HTMLButtonElement;
  private readonly statsLabel: HTMLElement;
  private readonly toolbar: HTMLElement;
  private readonly timelineBar: HTMLElement;
  private readonly inspector: HTMLElement;
  private readonly inspectorTitle: HTMLElement;
  private readonly inspectorSub: HTMLElement;
  private readonly inspectorBody: HTMLElement;
  private readonly minimapWrap: HTMLElement;
  private readonly minimapSvg: SVGSVGElement;
  private readonly minimapToggle: HTMLButtonElement;
  private readonly modalBackdrop: HTMLElement;

  private baselineSchema: DbSchemaResult | null = null;
  private activeSchema: DbSchemaResult | null = null;
  private draftSchema: DbSchemaResult | null = null;
  private draftMode = false;
  private compactMode = false;
  private showEnums = false;
  private focusDepth: 'all' | '1' | '2' = 'all';
  private edgeMode: 'always' | 'focus' | 'off' = 'always';
  private activeFilter: DbFilterKind = 'all';
  private activeViewName: string | null = null;
  private filtersOpen = false;

  private dbNotes: Record<string, string> = {};
  private dbViews: SavedDbView[] = [];
  private migrationSteps: DbMigrationStep[] = [];
  private timelineIndex = -1;
  private timelineOpen = false;
  private timelineTimer: number | null = null;
  private schemaDiff: DbSchemaDiffResult | null = null;
  private liveInfo: LiveDbIntrospectionResult | null = null;
  private usagesByTable = new Map<string, TableCodeUsage[]>();
  private activeBlast: DbBlastRadiusResult | null = null;
  private activeJoinPath: JoinPathResult | null = null;
  private queryPulses = new Map<string, { op: DbQueryEvent['operation']; ms: number; timer: number }>();
  private nPlusOneByTable = new Map<string, DbNPlusOneAlert>();

  private positions = new Map<string, TablePos>();
  private cardElements = new Map<string, HTMLElement>();
  private edgePaths = new Map<string, { path: SVGPathElement; hit: SVGPathElement; marker: SVGGElement; rel: DbSchemaResult['relations'][number] }>();
  private selectedTable: string | null = null;
  private hoveredTable: string | null = null;
  private searchQuery = '';

  private camX = 48;
  private camY = 76;
  private zoom = 1;
  private targetCamX = 48;
  private targetCamY = 76;
  private targetZoom = 1;
  private animRafId: number | null = null;
  private minimapRafId: number | null = null;
  private savedCamera: { x: number; y: number; zoom: number } | null = null;
  private minimapBounds = { minX: 0, minY: 0, scale: 1, w: 180, h: 120 };
  private minimapPanning = false;
  private minimapCollapsed = false;

  private isPanning = false;
  private wheelNav = new WheelGestureClassifier();
  private wheelZoomRafId: number | null = null;
  private wheelZoomTarget: { clientX: number; clientY: number; zoom: number } | null = null;
  private panStartX = 0;
  private panStartY = 0;
  private panOriginX = 0;
  private panOriginY = 0;
  private dragTable: string | null = null;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragOriginX = 0;
  private dragOriginY = 0;
  private dragMoved = false;

  constructor(container: HTMLElement, private readonly callbacks: ErdCallbacks) {
    this.root = container;
    this.root.innerHTML = '';

    this.viewport = document.createElement('div');
    this.viewport.className = 'erd-viewport';

    this.world = document.createElement('div');
    this.world.className = 'erd-world';

    this.edgesSvg = document.createElementNS(SVG_NS, 'svg');
    this.edgesSvg.classList.add('erd-edges');
    this.edgesSvg.setAttribute('width', '4000');
    this.edgesSvg.setAttribute('height', '4000');
    this.edgesSvg.style.overflow = 'visible';

    this.cardsLayer = document.createElement('div');
    this.cardsLayer.className = 'erd-cards';

    this.world.append(this.edgesSvg, this.cardsLayer);
    this.viewport.appendChild(this.world);

    this.edgeTooltip = document.createElement('div');
    this.edgeTooltip.className = 'erd-edge-tooltip hidden';

    this.toolbar = document.createElement('div');
    this.toolbar.className = 'erd-toolbar';
    this.buildToolbar();

    this.timelineBar = document.createElement('div');
    this.timelineBar.className = 'erd-timeline hidden';

    this.emptyState = document.createElement('div');
    this.emptyState.className = 'erd-empty hidden';
    this.emptyState.innerHTML = `
      <div class="erd-empty-title">No database schemas found</div>
      <div class="erd-empty-desc">
        Supports SQL schemas &amp; migrations (PostgreSQL, MySQL, SQLite, SQL Server, Oracle, ClickHouse),
        Prisma, Drizzle, TypeORM, Mongoose/MongoDB, Sequelize, SQLAlchemy, Django, Rails ActiveRecord, Diesel, and GORM.
      </div>
    `;
    const emptyBtn = document.createElement('button');
    emptyBtn.type = 'button';
    emptyBtn.className = 'hud-btn';
    emptyBtn.textContent = 'Scan again';
    emptyBtn.addEventListener('click', () => this.callbacks.onRescan());
    this.emptyState.appendChild(emptyBtn);

    this.inspector = document.createElement('aside');
    this.inspector.className = 'inspector erd-inspector hidden';
    this.inspector.setAttribute('aria-label', 'Table Inspector');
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
    closeBtn.addEventListener('click', () => this.handleEscape());
    inspHeader.append(titleWrap, closeBtn);
    this.inspectorBody = document.createElement('div');
    this.inspectorBody.className = 'insp-body';
    this.inspector.append(inspHeader, this.inspectorBody);

    this.dock = document.createElement('div');
    this.dock.className = 'dock-bottom-left erd-dock';
    const zoomGroup = document.createElement('div');
    zoomGroup.className = 'zoom-controls';
    const btnOut = document.createElement('button');
    btnOut.type = 'button';
    btnOut.textContent = '−';
    btnOut.title = 'Zoom out';
    btnOut.addEventListener('click', () => this.zoomBy(0.85));
    this.zoomLabel = document.createElement('button');
    this.zoomLabel.type = 'button';
    this.zoomLabel.className = 'zoom-btn';
    this.zoomLabel.textContent = '100%';
    this.zoomLabel.title = 'Reset zoom to 100%';
    this.zoomLabel.addEventListener('click', () => this.resetZoom());
    const btnIn = document.createElement('button');
    btnIn.type = 'button';
    btnIn.textContent = '+';
    btnIn.title = 'Zoom in';
    btnIn.addEventListener('click', () => this.zoomBy(1.18));
    zoomGroup.append(btnOut, this.zoomLabel, btnIn);

    const btnFit = document.createElement('button');
    btnFit.type = 'button';
    btnFit.className = 'dock-btn';
    btnFit.textContent = 'Fit';
    btnFit.title = 'Fit all tables in view';
    btnFit.addEventListener('click', () => this.fitToView());

    const btnLayout = document.createElement('button');
    btnLayout.type = 'button';
    btnLayout.className = 'dock-btn';
    btnLayout.textContent = 'Arrange';
    btnLayout.title = 'Reset table layout';
    btnLayout.addEventListener('click', () => {
      if (!this.activeSchema) return;
      this.computeLayout(this.activeSchema);
      this.renderAll();
      this.fitToView();
    });

    this.statsLabel = document.createElement('span');
    this.statsLabel.className = 'spatial-breadcrumb erd-stats';
    this.dock.append(zoomGroup, btnFit, btnLayout, this.statsLabel);

    this.minimapWrap = document.createElement('div');
    this.minimapWrap.className = 'minimap-wrap erd-minimap';
    this.minimapToggle = document.createElement('button');
    this.minimapToggle.type = 'button';
    this.minimapToggle.className = 'minimap-toggle';
    this.minimapToggle.textContent = '×';
    this.minimapToggle.title = 'Collapse minimap';
    this.minimapToggle.addEventListener('click', () => {
      this.minimapCollapsed = !this.minimapCollapsed;
      this.minimapWrap.classList.toggle('collapsed', this.minimapCollapsed);
      this.minimapToggle.textContent = this.minimapCollapsed ? 'Map' : '×';
      this.minimapToggle.title = this.minimapCollapsed ? 'Show minimap' : 'Collapse minimap';
    });
    this.minimapSvg = document.createElementNS(SVG_NS, 'svg');
    this.minimapSvg.classList.add('erd-minimap-svg');
    this.minimapSvg.setAttribute('width', '180');
    this.minimapSvg.setAttribute('height', '120');
    this.minimapWrap.append(this.minimapSvg, this.minimapToggle);

    this.modalBackdrop = document.createElement('div');
    this.modalBackdrop.className = 'prompt-backdrop hidden';
    this.modalBackdrop.addEventListener('click', (e) => {
      if (e.target === this.modalBackdrop) this.modalBackdrop.classList.add('hidden');
    });

    this.root.append(
      this.viewport,
      this.toolbar,
      this.timelineBar,
      this.edgeTooltip,
      this.emptyState,
      this.inspector,
      this.dock,
      this.minimapWrap,
      this.modalBackdrop
    );
    this.bindEvents();
    this.applyTransform();
  }

  private buildToolbar(): void {
    this.toolbar.innerHTML = '';

    // Compact toggle
    const btnCompact = document.createElement('button');
    btnCompact.type = 'button';
    btnCompact.className = 'erd-tool-btn';
    btnCompact.textContent = this.compactMode ? 'Compact' : 'Full';
    btnCompact.title = 'Toggle full columns vs keys-only compact cards';
    btnCompact.classList.toggle('active', this.compactMode);
    btnCompact.addEventListener('click', () => {
      this.compactMode = !this.compactMode;
      this.buildToolbar();
      this.renderAll();
    });

    // Focus depth selector
    const depthSel = new CustomSelect({
      className: 'erd-tool-select',
      title: 'Focus neighborhood depth',
      ariaLabel: 'Focus neighborhood depth',
      value: this.focusDepth,
      options: [
        { value: 'all', label: 'Depth: All' },
        { value: '1', label: '1-hop' },
        { value: '2', label: '2-hop' },
      ],
    }).onChange((v) => {
      this.focusDepth = v as 'all' | '1' | '2';
      this.applyHighlight();
    });

    // Filter selector
    const filterSel = new CustomSelect({
      className: 'erd-tool-select',
      title: 'Filter tables by health or security issue',
      ariaLabel: 'Filter tables',
      value: this.activeFilter,
      options: [
        { value: 'all', label: 'Filter: All' },
        { value: 'missing-fk-index', label: 'Missing FK Index' },
        { value: 'missing-pk', label: 'No Primary Key' },
        { value: 'orphan-table', label: 'Orphans' },
        { value: 'cascade-chain', label: 'Cascade Risk' },
        { value: 'pii-column', label: 'PII Surface' },
        { value: 'missing-rls', label: 'No RLS' },
        { value: 'migration', label: 'Migration Risks' },
      ],
    }).onChange((v) => {
      this.activeFilter = v as DbFilterKind;
      this.applyHighlight();
    });

    // Enums toggle
    const btnEnums = document.createElement('button');
    btnEnums.type = 'button';
    btnEnums.className = 'erd-tool-btn';
    btnEnums.textContent = 'Enums';
    btnEnums.classList.toggle('active', this.showEnums);
    btnEnums.addEventListener('click', () => {
      this.showEnums = !this.showEnums;
      this.buildToolbar();
      this.renderAll();
    });

    // Git diff selector
    const diffSel = new CustomSelect({
      className: 'erd-tool-select',
      title: 'Compare schema against git ref',
      ariaLabel: 'Compare schema against git ref',
      value: this.schemaDiff?.baseRef ?? '',
      options: [
        { value: '', label: 'Diff: Off' },
        { value: 'HEAD', label: 'vs HEAD' },
        { value: 'main', label: 'vs main' },
      ],
    }).onChange((v) => {
      if (!v) {
        this.schemaDiff = null;
        this.renderAll();
      } else {
        this.callbacks.onRequestDiff(v);
      }
    });

    // Saved sub-diagram views
    const viewSel = new CustomSelect({
      className: 'erd-tool-select',
      title: 'Switch saved DB sub-diagram',
      ariaLabel: 'Saved DB sub-diagram',
      value: this.activeViewName ?? '',
      options: [
        { value: '', label: 'View: All Tables' },
        ...this.dbViews.map((v) => ({ value: v.name, label: v.name })),
      ],
    }).onChange((v) => {
      this.activeViewName = v || null;
      const view = this.dbViews.find((item) => item.name === this.activeViewName);
      if (view?.positions) {
        for (const [k, p] of Object.entries(view.positions)) {
          this.positions.set(k, { x: p.x, y: p.y });
        }
      }
      this.renderAll();
      this.fitToView();
    });

    const btnSaveView = document.createElement('button');
    btnSaveView.type = 'button';
    btnSaveView.className = 'erd-tool-btn';
    btnSaveView.textContent = 'Save View';
    btnSaveView.title = 'Save current table layout as a named sub-diagram';
    btnSaveView.addEventListener('click', () => this.openSaveViewModal());

    // Export selector
    const expSel = new CustomSelect({
      className: 'erd-tool-select',
      title: 'Export ERD',
      ariaLabel: 'Export ERD',
      value: '',
      options: [
        { value: '', label: 'Export…' },
        { value: 'mermaid', label: 'Mermaid (.mmd)' },
        { value: 'dbml', label: 'DBML (.dbml)' },
        { value: 'sql', label: 'SQL DDL (.sql)' },
        { value: 'copy-mermaid', label: 'Copy Mermaid' },
      ],
    }).onChange((mode) => {
      expSel.setValue('', true);
      if (!this.activeSchema || !mode) return;
      if (mode === 'mermaid') this.callbacks.onExportFile('schema.mmd', exportToMermaid(this.activeSchema));
      else if (mode === 'copy-mermaid') this.callbacks.onCopyText(exportToMermaid(this.activeSchema), 'Mermaid ERD');
      else if (mode === 'dbml') this.callbacks.onExportFile('schema.dbml', exportToDbml(this.activeSchema));
      else if (mode === 'sql') this.callbacks.onExportFile('schema.sql', exportToSqlDdl(this.activeSchema));
    });

    // Live DB button
    const btnLive = document.createElement('button');
    btnLive.type = 'button';
    btnLive.className = 'erd-tool-btn';
    btnLive.classList.toggle('active', Boolean(this.liveInfo && !this.liveInfo.error));
    btnLive.textContent = this.liveInfo && !this.liveInfo.error ? `Live: ${this.liveInfo.dialect}` : 'Live DB';
    btnLive.title = 'Connect read-only live database for row counts, drift & preview';
    btnLive.addEventListener('click', () => {
      if (this.liveInfo && !this.liveInfo.error) {
        this.callbacks.onLiveDisconnect();
      } else {
        this.callbacks.onLiveConnect(true);
      }
    });

    // Draft / Scratchpad toggle
    const btnDraft = document.createElement('button');
    btnDraft.type = 'button';
    btnDraft.className = 'erd-tool-btn';
    btnDraft.classList.toggle('active', this.draftMode);
    btnDraft.textContent = this.draftMode ? 'Draft: On' : 'Draft';
    btnDraft.title = 'Visual schema scratchpad — add tables/columns and generate migration SQL';
    btnDraft.addEventListener('click', () => this.toggleDraftMode());

    // Filters popover button (matching Code View)
    const filtersWrap = document.createElement('div');
    filtersWrap.className = 'popover-anchor';
    const hasActiveDbFilter = this.focusDepth !== 'all' || this.activeFilter !== 'all';
    const btnFilters = document.createElement('button');
    btnFilters.type = 'button';
    btnFilters.className = 'erd-tool-btn';
    btnFilters.setAttribute('aria-expanded', String(this.filtersOpen));
    btnFilters.innerHTML = `Filters${hasActiveDbFilter ? ' <span class="filter-dot"></span>' : ''}`;
    btnFilters.title = 'Filter tables and focus depth';
    btnFilters.addEventListener('click', (e) => {
      e.stopPropagation();
      this.filtersOpen = !this.filtersOpen;
      this.buildToolbar();
    });
    filtersWrap.appendChild(btnFilters);

    if (this.filtersOpen) {
      const pop = document.createElement('div');
      pop.className = 'popover-panel popover-left';
      const sec = document.createElement('div');
      sec.className = 'popover-section';
      const t0 = document.createElement('div');
      t0.className = 'popover-title';
      t0.textContent = 'Relation Edges';
      const eSeg = document.createElement('div');
      eSeg.className = 'seg-control';
      for (const [m, lbl] of [
        ['always', 'Always'],
        ['focus', 'Focus'],
        ['off', 'Off'],
      ] as const) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = lbl;
        b.classList.toggle('active', this.edgeMode === m);
        b.addEventListener('click', () => {
          this.edgeMode = m;
          this.buildToolbar();
          this.applyHighlight();
        });
        eSeg.appendChild(b);
      }
      const t1 = document.createElement('div');
      t1.className = 'popover-title';
      t1.style.marginTop = '10px';
      t1.textContent = 'Focus Depth';
      const t2 = document.createElement('div');
      t2.className = 'popover-title';
      t2.style.marginTop = '10px';
      t2.textContent = 'Table Filter';
      sec.append(t0, eSeg, t1, depthSel.el, t2, filterSel.el);
      pop.appendChild(sec);
      filtersWrap.appendChild(pop);
    }

    this.toolbar.append(filtersWrap, btnCompact, btnEnums, diffSel.el, viewSel.el, btnSaveView, expSel.el, btnLive, btnDraft);

    if (this.draftMode) {
      const btnAddTable = document.createElement('button');
      btnAddTable.type = 'button';
      btnAddTable.className = 'erd-tool-btn';
      btnAddTable.textContent = '+ Table';
      btnAddTable.addEventListener('click', () => this.openAddTableModal());

      const btnGenMig = document.createElement('button');
      btnGenMig.type = 'button';
      btnGenMig.className = 'erd-tool-btn active';
      btnGenMig.textContent = 'Gen SQL';
      btnGenMig.addEventListener('click', () => this.openGeneratedMigrationModal());
      this.toolbar.append(btnAddTable, btnGenMig);
    }

    const migCount = Math.max(this.migrationSteps.length, this.baselineSchema?.migrationCount ?? 0);
    if (migCount >= 2) {
      const btnMig = document.createElement('button');
      btnMig.type = 'button';
      btnMig.className = 'erd-tool-btn';
      btnMig.classList.toggle('active', this.timelineOpen);
      btnMig.textContent = `Migrations (${migCount})`;
      btnMig.title = 'Toggle migration time-travel scrubber';
      btnMig.addEventListener('click', () => {
        this.timelineOpen = !this.timelineOpen;
        if (this.timelineOpen && this.migrationSteps.length < 2) {
          this.callbacks.onRequestTimeline();
        }
        this.buildToolbar();
        this.renderTimelineBar();
      });
      this.toolbar.appendChild(btnMig);
    }

    if (this.baselineSchema && typeof this.baselineSchema.healthScore === 'number') {
      const score = this.baselineSchema.healthScore;
      const diags = this.baselineSchema.diagnostics ?? [];
      const errors = diags.filter((d) => d.severity === 'error').length;
      const warnings = diags.filter((d) => d.severity === 'warning').length;
      const infos = diags.filter((d) => d.severity === 'info').length;
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = `erd-health-pill ${score >= 80 ? 'good' : score >= 55 ? 'warn' : 'bad'}`;
      pill.textContent = `Health ${score}`;
      pill.title = `${errors} error(s) · ${warnings} warning(s) · ${infos} info — click for breakdown`;
      pill.addEventListener('click', () => this.openHealthBreakdownModal());
      this.toolbar.appendChild(pill);
    }
  }

  private toggleDraftMode(): void {
    this.draftMode = !this.draftMode;
    if (this.draftMode && this.baselineSchema) {
      this.draftSchema = cloneSchemaForDraft(this.baselineSchema);
      this.activeSchema = this.draftSchema;
    } else {
      this.draftSchema = null;
      this.activeSchema = this.baselineSchema;
    }
    this.buildToolbar();
    this.renderAll();
  }

  private bindEvents(): void {
    this.viewport.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('.erd-card')) return;
      this.isPanning = true;
      this.panStartX = e.clientX;
      this.panStartY = e.clientY;
      this.panOriginX = this.camX;
      this.panOriginY = this.camY;
      this.viewport.classList.add('panning');
      this.viewport.setPointerCapture(e.pointerId);
      if (this.selectedTable) {
        this.selectTable(null);
      }
    });

    this.viewport.addEventListener('pointermove', (e) => {
      if (this.dragTable) {
        const dx = (e.clientX - this.dragStartX) / this.zoom;
        const dy = (e.clientY - this.dragStartY) / this.zoom;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) this.dragMoved = true;
        const next: TablePos = { x: this.dragOriginX + dx, y: this.dragOriginY + dy };
        this.positions.set(this.dragTable, next);
        const card = this.cardElements.get(this.dragTable);
        if (card) {
          card.style.left = `${next.x}px`;
          card.style.top = `${next.y}px`;
        }
        this.updateEdgePaths();
        return;
      }
      if (!this.isPanning) return;
      this.camX = this.panOriginX + (e.clientX - this.panStartX);
      this.camY = this.panOriginY + (e.clientY - this.panStartY);
      this.syncTargetToCurrent();
      this.applyTransform();
    });

    const endDrag = () => {
      if (this.dragTable) {
        const clickedTable = !this.dragMoved ? this.dragTable : null;
        this.dragTable = null;
        if (clickedTable) {
          this.selectTable(clickedTable === this.selectedTable ? null : clickedTable);
        } else {
          this.scheduleMinimapRender();
        }
      }
      this.isPanning = false;
      this.viewport.classList.remove('panning');
    };
    this.viewport.addEventListener('pointerup', endDrag);
    this.viewport.addEventListener('pointercancel', endDrag);

    this.viewport.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (this.wheelNav.isTrackpadPan(e)) {
          const deltaX = e.deltaMode === 1 ? e.deltaX * 16 : e.deltaX;
          const deltaY = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
          this.wheelZoomTarget = null;
          this.targetCamX -= deltaX;
          this.targetCamY -= deltaY;
          this.camX = this.targetCamX;
          this.camY = this.targetCamY;
          this.applyTransform();
          return;
        }
        const clampedDelta = Math.max(-100, Math.min(100, e.deltaY));
        const sensitivity = e.ctrlKey || e.metaKey ? 0.006 : 0.0018;
        const factor = Math.exp(-clampedDelta * sensitivity);
        if (e.ctrlKey || e.metaKey) {
          this.wheelZoomTarget = null;
          this.zoomAt(e.clientX, e.clientY, factor);
        } else {
          const baseZoom = this.wheelZoomTarget ? this.wheelZoomTarget.zoom : this.zoom;
          const nextZoom = Math.max(0.2, Math.min(3, baseZoom * factor));
          this.wheelZoomTarget = { clientX: e.clientX, clientY: e.clientY, zoom: nextZoom };
          if (this.wheelZoomRafId === null) {
            const stepZoom = () => {
              const target = this.wheelZoomTarget;
              if (!target) {
                this.wheelZoomRafId = null;
                return;
              }
              const diff = target.zoom - this.zoom;
              if (Math.abs(diff) < 0.0015 * target.zoom) {
                this.zoomAt(target.clientX, target.clientY, target.zoom / this.zoom);
                this.wheelZoomTarget = null;
                this.wheelZoomRafId = null;
              } else {
                const next = this.zoom + diff * 0.35;
                this.zoomAt(target.clientX, target.clientY, next / this.zoom);
                this.wheelZoomRafId = requestAnimationFrame(stepZoom);
              }
            };
            this.wheelZoomRafId = requestAnimationFrame(stepZoom);
          }
        }
      },
      { passive: false }
    );

    const panFromMinimap = (e: PointerEvent) => {
      const rect = this.minimapSvg.getBoundingClientRect();
      const { minX, minY, scale } = this.minimapBounds;
      if (scale <= 0) return;
      const worldX = (e.clientX - rect.left) / scale + minX;
      const worldY = (e.clientY - rect.top) / scale + minY;
      this.camX = this.viewport.clientWidth / 2 - worldX * this.zoom;
      this.camY = this.viewport.clientHeight / 2 - worldY * this.zoom;
      this.syncTargetToCurrent();
      this.applyTransform();
    };
    this.minimapSvg.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      this.minimapPanning = true;
      this.minimapSvg.setPointerCapture(e.pointerId);
      panFromMinimap(e);
    });
    this.minimapSvg.addEventListener('pointermove', (e) => {
      if (this.minimapPanning) panFromMinimap(e);
    });
    const endMini = () => { this.minimapPanning = false; };
    this.minimapSvg.addEventListener('pointerup', endMini);
    this.minimapSvg.addEventListener('pointercancel', endMini);
  }

  public setNavMode(mode: NavMode): void {
    this.wheelNav.setNavMode(mode);
  }

  public setSchema(schema: DbSchemaResult): void {
    const isFirst = this.baselineSchema === null || this.baselineSchema.rootPath !== schema.rootPath;
    const prevTables = new Map(this.baselineSchema?.tables.map((t) => [t.name, t.columns.length]) ?? []);
    this.baselineSchema = schema;
    if (!this.draftMode) {
      this.activeSchema = schema;
    }

    if (schema.tables.length === 0) {
      this.cardsLayer.innerHTML = '';
      this.edgesSvg.innerHTML = '';
      this.cardElements.clear();
      this.edgePaths.clear();
      this.emptyState.classList.remove('hidden');
      this.inspector.classList.add('hidden');
      this.minimapWrap.classList.add('hidden');
      this.statsLabel.textContent = '0 tables';
      this.buildToolbar();
      return;
    }

    this.emptyState.classList.add('hidden');
    this.minimapWrap.classList.remove('hidden');

    if (isFirst) {
      this.computeLayout(this.activeSchema!);
    } else {
      const missing = this.activeSchema!.tables.filter((t) => !this.positions.has(t.name));
      if (missing.length > 0) {
        let maxX = 0;
        for (const p of this.positions.values()) maxX = Math.max(maxX, p.x);
        missing.forEach((t, i) => {
          this.positions.set(t.name, { x: maxX + CARD_WIDTH + COL_GAP, y: i * 240 });
        });
      }
    }

    this.buildToolbar();
    this.renderAll();

    // Live edit pulse for newly added/changed tables
    if (!isFirst) {
      for (const t of schema.tables) {
        const prevCount = prevTables.get(t.name);
        if (prevCount === undefined || prevCount !== t.columns.length) {
          const el = this.cardElements.get(t.name);
          if (el) {
            el.classList.add('live-pulse');
            window.setTimeout(() => el.classList.remove('live-pulse'), 1600);
          }
        }
      }
    }

    if (this.selectedTable && !this.activeSchema!.tables.some((t) => t.name === this.selectedTable)) {
      this.selectTable(null);
    } else if (this.selectedTable) {
      this.renderInspector(this.selectedTable);
    }

    if (isFirst) {
      requestAnimationFrame(() => this.fitToView());
    }
  }

  public setTimeline(steps: DbMigrationStep[]): void {
    this.migrationSteps = steps;
    this.timelineIndex = steps.length - 1;
    if (steps.length < 2) {
      this.timelineOpen = false;
    }
    this.buildToolbar();
    this.renderTimelineBar();
  }

  public setSchemaDiff(diff: DbSchemaDiffResult | null): void {
    this.schemaDiff = diff;
    this.buildToolbar();
    this.renderAll();
  }

  public setMetadata(dbNotes: Record<string, string>, dbViews: SavedDbView[]): void {
    this.dbNotes = dbNotes;
    this.dbViews = dbViews;
    this.buildToolbar();
    this.renderAll();
    if (this.selectedTable) this.renderInspector(this.selectedTable);
  }

  public setCodeUsages(table: string, usages: TableCodeUsage[]): void {
    this.usagesByTable.set(table, usages);
    if (this.selectedTable === table) this.renderInspector(table);
  }

  public setBlastRadius(blast: DbBlastRadiusResult | null): void {
    this.activeBlast = blast;
    this.applyHighlight();
    if (blast && this.selectedTable) this.renderInspector(this.selectedTable);
  }

  public setLiveResult(res: LiveDbIntrospectionResult | null): void {
    this.liveInfo = res;
    this.buildToolbar();
    this.renderAll();
    if (this.selectedTable) this.renderInspector(this.selectedTable);
  }

  public showLivePreview(preview: LivePreviewResult): void {
    const body = document.createElement('div');
    if (preview.error) {
      body.textContent = preview.error;
    } else if (preview.rows.length === 0) {
      body.textContent = 'Table is empty (0 rows).';
    } else {
      const wrap = document.createElement('div');
      wrap.className = 'erd-preview-table-wrap';
      const tbl = document.createElement('table');
      tbl.className = 'erd-preview-table';
      const thead = document.createElement('thead');
      const hr = document.createElement('tr');
      for (const col of preview.columns) {
        const th = document.createElement('th');
        th.textContent = col;
        hr.appendChild(th);
      }
      thead.appendChild(hr);
      const tbody = document.createElement('tbody');
      for (const row of preview.rows) {
        const tr = document.createElement('tr');
        for (const col of preview.columns) {
          const td = document.createElement('td');
          const v = row[col];
          td.textContent = v === null || v === undefined ? 'NULL' : typeof v === 'object' ? JSON.stringify(v) : String(v);
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      tbl.append(thead, tbody);
      wrap.appendChild(tbl);
      body.appendChild(wrap);
    }
    this.openModal(`Preview: ${preview.table} (top 20 rows)`, body, []);
  }

  public recordQueryEvent(ev: DbQueryEvent): void {
    const key = ev.table.toLowerCase();
    const prev = this.queryPulses.get(key);
    if (prev) window.clearTimeout(prev.timer);
    const el = this.findCardByLowerName(key);
    if (el) {
      el.classList.remove('pulse-select', 'pulse-insert', 'pulse-update', 'pulse-delete');
      const cls = `pulse-${ev.operation.toLowerCase()}`;
      el.classList.add(cls);
      const timer = window.setTimeout(() => {
        el.classList.remove(cls);
        this.queryPulses.delete(key);
      }, 900);
      this.queryPulses.set(key, { op: ev.operation, ms: ev.durationMs, timer });
    }
  }

  public recordNPlusOne(alert: DbNPlusOneAlert): void {
    this.nPlusOneByTable.set(alert.table.toLowerCase(), alert);
    this.renderAll();
  }

  public focusTableByName(tableName: string): void {
    if (!this.activeSchema) return;
    const found = this.activeSchema.tables.find((t) => t.name.toLowerCase() === tableName.toLowerCase());
    if (found) this.selectTable(found.name);
  }

  public getPaletteItems(): Array<{ label: string; meta: string; run: () => void }> {
    const items: Array<{ label: string; meta: string; run: () => void }> = [
      { label: 'Rescan DB schemas', meta: 'DB', run: () => this.callbacks.onRescan() },
      { label: 'Fit all tables', meta: 'View', run: () => this.fitToView() },
      {
        label: 'Arrange table layout',
        meta: 'Layout',
        run: () => {
          if (!this.activeSchema) return;
          this.computeLayout(this.activeSchema);
          this.renderAll();
          this.fitToView();
        },
      },
      {
        label: this.compactMode ? 'Show full columns (Full mode)' : 'Show keys only (Compact mode)',
        meta: 'View',
        run: () => {
          this.compactMode = !this.compactMode;
          this.buildToolbar();
          this.renderAll();
        },
      },
      {
        label: this.showEnums ? 'Hide enum cards' : 'Show enum cards',
        meta: 'View',
        run: () => {
          this.showEnums = !this.showEnums;
          this.buildToolbar();
          this.renderAll();
        },
      },
      {
        label: 'Show DB Health Breakdown',
        meta: 'Health',
        run: () => this.openHealthBreakdownModal(),
      },
      {
        label: this.draftMode ? 'Exit Draft mode' : 'Enter Draft mode (scratchpad)',
        meta: 'Draft',
        run: () => this.toggleDraftMode(),
      },
      {
        label: 'Save current sub-diagram view',
        meta: 'View',
        run: () => this.openSaveViewModal(),
      },
      {
        label: 'Compare schema vs HEAD',
        meta: 'Diff',
        run: () => this.callbacks.onRequestDiff('HEAD'),
      },
      {
        label: 'Compare schema vs main',
        meta: 'Diff',
        run: () => this.callbacks.onRequestDiff('main'),
      },
      {
        label: this.liveInfo && !this.liveInfo.error ? 'Disconnect live DB' : 'Connect live read-only DB',
        meta: 'Live DB',
        run: () => {
          if (this.liveInfo && !this.liveInfo.error) {
            this.callbacks.onLiveDisconnect();
          } else {
            this.callbacks.onLiveConnect(true);
          }
        },
      },
    ];

    if (this.migrationSteps.length >= 2) {
      items.push({
        label: this.timelineOpen ? 'Hide migration timeline' : `Open migration timeline (${this.migrationSteps.length})`,
        meta: 'Migrations',
        run: () => {
          this.timelineOpen = !this.timelineOpen;
          this.buildToolbar();
          this.renderTimelineBar();
        },
      });
    }

    if (this.activeSchema) {
      const schema = this.activeSchema;
      items.push(
        { label: 'Copy Mermaid ERD', meta: 'Export', run: () => this.callbacks.onCopyText(exportToMermaid(schema), 'Mermaid ERD') },
        { label: 'Export Mermaid (.mmd)', meta: 'Export', run: () => this.callbacks.onExportFile('schema.mmd', exportToMermaid(schema)) },
        { label: 'Export DBML (.dbml)', meta: 'Export', run: () => this.callbacks.onExportFile('schema.dbml', exportToDbml(schema)) },
        { label: 'Export SQL DDL (.sql)', meta: 'Export', run: () => this.callbacks.onExportFile('schema.sql', exportToSqlDdl(schema)) }
      );
      if (this.selectedTable) {
        const tbl = this.selectedTable;
        items.push(
          { label: `Blast radius: ${tbl}`, meta: 'Table', run: () => this.callbacks.onRequestBlastRadius(tbl) },
          { label: `Quick peek schema: ${tbl}`, meta: 'Table', run: () => this.handleSpaceQuickPeek() }
        );
      }
      if (this.schemaDiff) {
        items.push({
          label: 'Clear schema diff overlay',
          meta: 'Diff',
          run: () => {
            this.schemaDiff = null;
            this.buildToolbar();
            this.renderAll();
          },
        });
      }
      for (const f of [
        { kind: 'all' as DbFilterKind, label: 'Filter: All tables' },
        { kind: 'missing-fk-index' as DbFilterKind, label: 'Filter: Missing FK indexes' },
        { kind: 'missing-pk' as DbFilterKind, label: 'Filter: Tables without PK' },
        { kind: 'orphan-table' as DbFilterKind, label: 'Filter: Orphan tables' },
        { kind: 'cascade-chain' as DbFilterKind, label: 'Filter: Cascade risk' },
        { kind: 'pii-column' as DbFilterKind, label: 'Filter: PII surface' },
        { kind: 'missing-rls' as DbFilterKind, label: 'Filter: Tables without RLS' },
        { kind: 'migration' as DbFilterKind, label: 'Filter: Migration risks' },
      ]) {
        items.push({
          label: f.label,
          meta: 'Filter',
          run: () => {
            this.activeFilter = f.kind;
            this.buildToolbar();
            this.applyHighlight();
          },
        });
      }
      for (const v of this.dbViews) {
        items.push({
          label: `Open view: ${v.name}`,
          meta: 'Sub-diagram',
          run: () => {
            this.activeViewName = v.name;
            if (v.positions) {
              for (const [k, p] of Object.entries(v.positions)) {
                this.positions.set(k, { x: p.x, y: p.y });
              }
            }
            this.buildToolbar();
            this.renderAll();
            this.fitToView();
          },
        });
      }
      for (const t of schema.tables) {
        items.push({
          label: t.name,
          meta: `${t.columns.length} cols · ${fileBasename(t.sourcePath)}`,
          run: () => this.selectTable(t.name),
        });
      }
    }

    return items;
  }

  public handleSpaceQuickPeek(): boolean {
    if (!this.selectedTable || !this.activeSchema) return false;
    const table = this.activeSchema.tables.find((t) => t.name === this.selectedTable);
    if (!table) return false;
    this.callbacks.onQuickPeek(table.sourcePath, table.line);
    return true;
  }

  public triggerBlastForSelected(): boolean {
    if (!this.selectedTable) return false;
    this.callbacks.onRequestBlastRadius(this.selectedTable);
    return true;
  }

  private findCardByLowerName(lower: string): HTMLElement | undefined {
    for (const [name, el] of this.cardElements.entries()) {
      if (name.toLowerCase() === lower) return el;
    }
    return undefined;
  }

  private renderTimelineBar(): void {
    if (this.migrationSteps.length < 2 || !this.timelineOpen) {
      this.timelineBar.classList.add('hidden');
      return;
    }
    this.timelineBar.innerHTML = '';
    const idx = Math.max(0, Math.min(this.migrationSteps.length - 1, this.timelineIndex));
    const step = this.migrationSteps[idx];

    const btnPrev = document.createElement('button');
    btnPrev.type = 'button';
    btnPrev.className = 'erd-tool-btn';
    btnPrev.textContent = '◀';
    btnPrev.title = 'Previous migration';
    btnPrev.disabled = idx === 0;
    btnPrev.addEventListener('click', () => this.applyTimelineStep(idx - 1));

    const slider = new CustomSlider({
      className: 'erd-timeline-slider',
      min: 0,
      max: this.migrationSteps.length - 1,
      step: 1,
      value: idx,
      ariaLabel: 'Migration timeline step',
    }).onInput((val) => this.applyTimelineStep(val));

    const btnNext = document.createElement('button');
    btnNext.type = 'button';
    btnNext.className = 'erd-tool-btn';
    btnNext.textContent = '▶';
    btnNext.title = 'Next migration';
    btnNext.disabled = idx >= this.migrationSteps.length - 1;
    btnNext.addEventListener('click', () => this.applyTimelineStep(idx + 1));

    const btnPlay = document.createElement('button');
    btnPlay.type = 'button';
    btnPlay.className = 'erd-tool-btn';
    btnPlay.textContent = this.timelineTimer !== null ? 'Pause' : 'Play';
    btnPlay.addEventListener('click', () => {
      if (this.timelineTimer !== null) {
        window.clearInterval(this.timelineTimer);
        this.timelineTimer = null;
        this.renderTimelineBar();
        return;
      }
      if (this.timelineIndex >= this.migrationSteps.length - 1) this.applyTimelineStep(0);
      this.timelineTimer = window.setInterval(() => {
        if (this.timelineIndex < this.migrationSteps.length - 1) {
          this.applyTimelineStep(this.timelineIndex + 1);
        } else {
          window.clearInterval(this.timelineTimer!);
          this.timelineTimer = null;
          this.renderTimelineBar();
        }
      }, 1100);
      this.renderTimelineBar();
    });

    const label = document.createElement('span');
    label.className = 'erd-timeline-label';
    label.textContent = `${step.index}/${this.migrationSteps.length} · ${step.label}`;
    label.title = step.relativePath;

    const btnRollback = document.createElement('button');
    btnRollback.type = 'button';
    btnRollback.className = 'erd-tool-btn';
    btnRollback.textContent = 'Rollback';
    btnRollback.title = 'Preview rollback SQL';
    btnRollback.addEventListener('click', () => {
      const pre = document.createElement('pre');
      pre.className = 'erd-code-block';
      pre.textContent = step.rollbackSql;
      this.openModal(`Rollback for ${step.label}`, pre, [
        { label: 'Copy SQL', primary: true, run: () => this.callbacks.onCopyText(step.rollbackSql, 'Rollback SQL') },
      ]);
    });

    const btnClose = document.createElement('button');
    btnClose.type = 'button';
    btnClose.className = 'erd-tool-btn erd-timeline-close';
    btnClose.textContent = '×';
    btnClose.title = 'Hide migration timeline';
    btnClose.addEventListener('click', () => {
      this.timelineOpen = false;
      if (this.timelineTimer !== null) {
        window.clearInterval(this.timelineTimer);
        this.timelineTimer = null;
      }
      this.buildToolbar();
      this.renderTimelineBar();
    });

    this.timelineBar.append(btnPrev, slider.el, btnNext, btnPlay, label, btnRollback, btnClose);
    this.timelineBar.classList.remove('hidden');
  }

  private applyTimelineStep(index: number): void {
    const clamped = Math.max(0, Math.min(this.migrationSteps.length - 1, index));
    this.timelineIndex = clamped;
    const step = this.migrationSteps[clamped];
    this.activeSchema = clamped === this.migrationSteps.length - 1 && this.baselineSchema
      ? this.baselineSchema
      : step.snapshot;
    this.renderTimelineBar();
    this.renderAll();
  }

  private renderAll(): void {
    if (!this.activeSchema) return;
    const parts = [
      this.activeSchema.dialect ? this.activeSchema.dialect : null,
      `${this.activeSchema.tables.length} ${this.activeSchema.tables.length === 1 ? 'table' : 'tables'}`,
      `${this.activeSchema.relations.length} ${this.activeSchema.relations.length === 1 ? 'relation' : 'relations'}`,
      this.activeSchema.enums.length > 0 ? `${this.activeSchema.enums.length} enums` : null,
      `${this.activeSchema.sources.length} files`,
    ].filter(Boolean);
    this.statsLabel.textContent = parts.join(' · ');
    this.renderCards();
    this.renderEdges();
    this.applyHighlight();
    this.scheduleMinimapRender();
  }

  private visibleColumns(table: DbTable): DbColumn[] {
    if (!this.compactMode) return table.columns;
    return table.columns.filter((c) => c.primaryKey || Boolean(c.foreignKey) || c.unique);
  }

  private estimateHeight(table: DbTable): number {
    return CARD_HEADER_H + Math.max(1, this.visibleColumns(table).length) * CARD_ROW_H + CARD_PAD_BOTTOM;
  }

  public setSearchQuery(query: string): void {
    this.searchQuery = query.trim().toLowerCase();
    this.applyHighlight();
  }

  public focusFirstMatch(): void {
    if (!this.searchQuery || !this.activeSchema) return;
    const match = this.activeSchema.tables.find((t) => this.matchesQuery(t));
    if (match) this.selectTable(match.name);
  }

  private matchesQuery(table: DbTable): boolean {
    if (!this.searchQuery) return true;
    return (
      table.name.toLowerCase().includes(this.searchQuery) ||
      table.columns.some((c) => c.name.toLowerCase().includes(this.searchQuery))
    );
  }

  private computeLayout(schema: DbSchemaResult): void {
    this.positions.clear();
    const tables = schema.tables;
    if (tables.length === 0) return;

    const inDegree = new Map<string, number>();
    const outgoing = new Map<string, Set<string>>();
    for (const t of tables) {
      inDegree.set(t.name, 0);
      outgoing.set(t.name, new Set());
    }
    for (const r of schema.relations) {
      if (r.fromTable === r.toTable || !inDegree.has(r.fromTable) || !inDegree.has(r.toTable)) continue;
      const set = outgoing.get(r.toTable)!;
      if (!set.has(r.fromTable)) {
        set.add(r.fromTable);
        inDegree.set(r.fromTable, (inDegree.get(r.fromTable) ?? 0) + 1);
      }
    }

    const layerOf = new Map<string, number>();
    const queue: string[] = [];
    for (const t of tables) {
      if ((inDegree.get(t.name) ?? 0) === 0) {
        layerOf.set(t.name, 0);
        queue.push(t.name);
      }
    }
    const visited = new Set<string>(queue);
    while (queue.length > 0) {
      const curr = queue.shift()!;
      const currLayer = layerOf.get(curr) ?? 0;
      for (const next of outgoing.get(curr) ?? []) {
        layerOf.set(next, Math.min(4, Math.max(layerOf.get(next) ?? 0, currLayer + 1)));
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    for (const t of tables) {
      if (!layerOf.has(t.name)) layerOf.set(t.name, 0);
    }

    const layers = new Map<number, DbTable[]>();
    for (const t of tables) {
      const l = layerOf.get(t.name) ?? 0;
      const list = layers.get(l) ?? [];
      list.push(t);
      layers.set(l, list);
    }

    const layerKeys = Array.from(layers.keys()).sort((a, b) => a - b);
    const targetRows = Math.max(2, Math.min(3, Math.ceil(Math.sqrt(tables.length * 0.7))));
    let cursorX = 0;
    const colGroups: { names: string[]; height: number }[] = [];
    let globalMaxY = 0;

    for (const lk of layerKeys) {
      const group = (layers.get(lk) ?? []).sort((a, b) => a.name.localeCompare(b.name));
      const subCols = Math.max(1, Math.ceil(group.length / targetRows));
      const colHeights = new Array<number>(subCols).fill(0);
      const colNames: string[][] = Array.from({ length: subCols }, () => []);

      for (const t of group) {
        let bestCol = 0;
        for (let c = 1; c < subCols; c++) {
          if (colHeights[c] < colHeights[bestCol]) bestCol = c;
        }
        this.positions.set(t.name, { x: cursorX + bestCol * (CARD_WIDTH + COL_GAP), y: colHeights[bestCol] });
        colHeights[bestCol] += this.estimateHeight(t) + ROW_GAP;
        colNames[bestCol].push(t.name);
      }
      for (let c = 0; c < subCols; c++) {
        const h = Math.max(0, colHeights[c] - ROW_GAP);
        colGroups.push({ names: colNames[c], height: h });
        globalMaxY = Math.max(globalMaxY, h);
      }
      cursorX += subCols * (CARD_WIDTH + COL_GAP) + (layerKeys.length > 1 ? 28 : 0);
    }

    for (const cg of colGroups) {
      const offsetY = Math.round((globalMaxY - cg.height) / 2);
      if (offsetY > 0) {
        for (const name of cg.names) {
          const p = this.positions.get(name);
          if (p) p.y += offsetY;
        }
      }
    }
  }

  private renderCards(): void {
    this.cardsLayer.innerHTML = '';
    this.cardElements.clear();
    if (!this.activeSchema) return;

    const savedView = this.activeViewName ? this.dbViews.find((v) => v.name === this.activeViewName) : undefined;
    const allowedSet = savedView && savedView.tables.length > 0 ? new Set(savedView.tables) : null;
    const diagsByTable = new Map<string, DbDiagnostic[]>();
    for (const d of this.activeSchema.diagnostics ?? []) {
      if (!d.table) continue;
      const list = diagsByTable.get(d.table.toLowerCase()) ?? [];
      list.push(d);
      diagsByTable.set(d.table.toLowerCase(), list);
    }
    const diffByTable = new Map(this.schemaDiff?.tables.map((d) => [d.table.toLowerCase(), d]) ?? []);
    const liveByTable = new Map(this.liveInfo?.tables.map((t) => [t.name.toLowerCase(), t]) ?? []);
    const driftByTable = new Map(this.liveInfo?.drift.map((d) => [d.table.toLowerCase(), d]) ?? []);

    for (const table of this.activeSchema.tables) {
      if (allowedSet && !allowedSet.has(table.name)) continue;
      const pos = this.positions.get(table.name) ?? { x: 0, y: 0 };
      const card = document.createElement('div');
      card.className = 'erd-card';
      if (this.draftMode) card.classList.add('is-draft');
      card.dataset.table = table.name;
      card.style.left = `${pos.x}px`;
      card.style.top = `${pos.y}px`;
      card.style.width = `${CARD_WIDTH}px`;

      const diff = diffByTable.get(table.name.toLowerCase());
      if (diff) card.classList.add(`diff-${diff.status}`);

      const header = document.createElement('div');
      header.className = 'erd-card-header';
      const title = document.createElement('span');
      title.className = 'erd-card-title';
      title.textContent = table.name;
      title.title = table.schemaNamespace ? `${table.schemaNamespace}.${table.name}` : table.name;

      const badges = document.createElement('span');
      badges.className = 'erd-card-badges';
      if (table.isJoinTable) {
        const b = document.createElement('span');
        b.className = 'erd-mini-badge badge-mn';
        b.textContent = 'M:N';
        badges.appendChild(b);
      }
      if (table.rlsEnabled) {
        const b = document.createElement('span');
        b.className = 'erd-mini-badge badge-rls';
        b.textContent = 'RLS';
        b.title = `Row-Level Security enabled (${table.policies?.length ?? 0} policies)`;
        badges.appendChild(b);
      }
      if (this.dbNotes[table.name]) {
        const b = document.createElement('span');
        b.className = 'erd-mini-badge badge-note';
        b.textContent = 'N';
        b.title = this.dbNotes[table.name];
        badges.appendChild(b);
      }
      const npo = this.nPlusOneByTable.get(table.name.toLowerCase());
      if (npo) {
        const b = document.createElement('span');
        b.className = 'erd-mini-badge badge-warn';
        b.textContent = `N+1 ${npo.count}x`;
        badges.appendChild(b);
      }
      const lt = liveByTable.get(table.name.toLowerCase());
      if (lt) {
        const b = document.createElement('span');
        b.className = 'erd-mini-badge badge-rows';
        b.textContent = formatCount(lt.rowCount);
        b.title = `${lt.rowCount.toLocaleString()} live rows`;
        badges.appendChild(b);
      }
      if (driftByTable.has(table.name.toLowerCase())) {
        const b = document.createElement('span');
        b.className = 'erd-mini-badge badge-warn';
        b.textContent = 'DRIFT';
        badges.appendChild(b);
      }
      const tableDiags = (diagsByTable.get(table.name.toLowerCase()) ?? []).filter((d) => d.severity !== 'info');
      if (tableDiags.length > 0) {
        const b = document.createElement('span');
        b.className = 'erd-mini-badge badge-warn';
        b.textContent = `!${tableDiags.length}`;
        b.title = tableDiags.map((d) => d.message).join('\n');
        badges.appendChild(b);
      }
      if (badges.childElementCount === 0) {
        const src = document.createElement('span');
        src.className = 'erd-card-src';
        src.textContent = fileBasename(table.sourcePath);
        src.title = `${table.sourcePath}:${table.line}`;
        badges.appendChild(src);
      }
      header.append(title, badges);

      const body = document.createElement('div');
      body.className = 'erd-card-body';
      for (const col of this.visibleColumns(table)) {
        const row = document.createElement('div');
        row.className = 'erd-col-row';
        row.dataset.col = col.name;
        if (diff?.addedColumns.includes(col.name)) row.classList.add('col-added');
        if (diff?.modifiedColumns.includes(col.name)) row.classList.add('col-modified');

        const keyBadge = document.createElement('span');
        keyBadge.className = 'erd-col-key';
        if (col.primaryKey && col.foreignKey) {
          keyBadge.textContent = 'PF';
          keyBadge.classList.add('key-pk');
        } else if (col.primaryKey) {
          keyBadge.textContent = 'PK';
          keyBadge.classList.add('key-pk');
        } else if (col.foreignKey) {
          keyBadge.textContent = 'FK';
          keyBadge.classList.add('key-fk');
        } else if (col.unique) {
          keyBadge.textContent = 'UQ';
          keyBadge.classList.add('key-uq');
        }

        const nameEl = document.createElement('span');
        nameEl.className = 'erd-col-name';
        nameEl.textContent = col.piiCategory ? `🔒 ${col.name}` : col.name;
        if (col.piiCategory) nameEl.title = `Sensitive PII (${col.piiCategory})`;

        const typeEl = document.createElement('span');
        typeEl.className = 'erd-col-type';
        typeEl.textContent = col.nullable ? `${col.type}?` : col.type;

        row.append(keyBadge, nameEl, typeEl);
        body.appendChild(row);
      }

      card.append(header, body);
      card.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        this.dragTable = table.name;
        this.dragStartX = e.clientX;
        this.dragStartY = e.clientY;
        const p = this.positions.get(table.name) ?? { x: 0, y: 0 };
        this.dragOriginX = p.x;
        this.dragOriginY = p.y;
        this.dragMoved = false;
        this.viewport.setPointerCapture(e.pointerId);
      });
      card.addEventListener('mouseenter', () => {
        this.hoveredTable = table.name;
        this.applyHighlight();
      });
      card.addEventListener('mouseleave', () => {
        if (this.hoveredTable === table.name) {
          this.hoveredTable = null;
          this.applyHighlight();
        }
      });

      this.cardsLayer.appendChild(card);
      this.cardElements.set(table.name, card);
    }

    // Optional Enum cards
    if (this.showEnums && this.activeSchema.enums.length > 0) {
      let maxX = 0;
      for (const p of this.positions.values()) maxX = Math.max(maxX, p.x);
      this.activeSchema.enums.forEach((en, idx) => {
        const card = document.createElement('div');
        card.className = 'erd-card erd-enum-card';
        card.style.left = `${maxX + CARD_WIDTH + COL_GAP}px`;
        card.style.top = `${idx * 140}px`;
        card.style.width = '180px';
        const header = document.createElement('div');
        header.className = 'erd-card-header';
        header.innerHTML = `<span class="erd-card-title"></span><span class="erd-mini-badge badge-mn">ENUM</span>`;
        header.querySelector('.erd-card-title')!.textContent = en.name;
        const body = document.createElement('div');
        body.className = 'erd-card-body';
        for (const v of en.values.slice(0, 8)) {
          const r = document.createElement('div');
          r.className = 'erd-enum-val';
          r.textContent = v;
          body.appendChild(r);
        }
        card.append(header, body);
        this.cardsLayer.appendChild(card);
      });
    }
  }

  private renderEdges(): void {
    this.edgesSvg.innerHTML = '';
    this.edgePaths.clear();
    if (!this.activeSchema) return;

    for (const rel of this.activeSchema.relations) {
      if (!this.cardElements.has(rel.fromTable) || !this.cardElements.has(rel.toTable)) continue;
      const pathEl = document.createElementNS(SVG_NS, 'path');
      pathEl.classList.add('erd-edge');
      const hitEl = document.createElementNS(SVG_NS, 'path');
      hitEl.classList.add('erd-edge-hit');
      const marker = document.createElementNS(SVG_NS, 'g');
      marker.classList.add('erd-edge-markers');

      hitEl.addEventListener('pointerenter', (e) => {
        pathEl.classList.add('hovered');
        marker.classList.add('active');
        this.highlightEdgeColumns(rel, true);
        this.edgeTooltip.textContent = `${rel.fromTable}.${rel.fromColumns.join(',')} → ${rel.toTable}.${rel.toColumns.join(',')} · ${rel.cardinality}${rel.onDelete ? ` · ON DELETE ${rel.onDelete}` : ''}`;
        this.edgeTooltip.style.left = `${e.clientX + 12}px`;
        this.edgeTooltip.style.top = `${e.clientY - 28}px`;
        this.edgeTooltip.classList.remove('hidden');
      });
      hitEl.addEventListener('pointermove', (e) => {
        this.edgeTooltip.style.left = `${e.clientX + 12}px`;
        this.edgeTooltip.style.top = `${e.clientY - 28}px`;
      });
      hitEl.addEventListener('pointerleave', () => {
        pathEl.classList.remove('hovered');
        marker.classList.remove('active');
        this.highlightEdgeColumns(rel, false);
        this.edgeTooltip.classList.add('hidden');
      });

      this.edgesSvg.append(pathEl, marker, hitEl);
      this.edgePaths.set(rel.id, { path: pathEl, hit: hitEl, marker, rel });
    }
    this.updateEdgePaths();
  }

  private highlightEdgeColumns(rel: DbSchemaResult['relations'][number], on: boolean): void {
    const fromCard = this.cardElements.get(rel.fromTable);
    const toCard = this.cardElements.get(rel.toTable);
    fromCard?.querySelectorAll('.erd-col-row').forEach((row) => {
      if (rel.fromColumns.includes((row as HTMLElement).dataset.col ?? '')) {
        row.classList.toggle('edge-col-active', on);
      }
    });
    toCard?.querySelectorAll('.erd-col-row').forEach((row) => {
      if (rel.toColumns.includes((row as HTMLElement).dataset.col ?? '')) {
        row.classList.toggle('edge-col-active', on);
      }
    });
  }

  private getColumnAnchorY(table: DbTable, colName: string | undefined): number {
    const cols = this.visibleColumns(table);
    if (!colName) return CARD_HEADER_H + CARD_ROW_H / 2;
    const idx = cols.findIndex((c) => c.name.toLowerCase() === colName.toLowerCase());
    if (idx < 0) return CARD_HEADER_H + CARD_ROW_H / 2;
    return CARD_HEADER_H + idx * CARD_ROW_H + CARD_ROW_H / 2;
  }

  private updateEdgePaths(): void {
    if (!this.activeSchema) return;
    const tableByName = new Map(this.activeSchema.tables.map((t) => [t.name, t]));
    for (const { path, hit, marker, rel } of this.edgePaths.values()) {
      const fromPos = this.positions.get(rel.fromTable);
      const toPos = this.positions.get(rel.toTable);
      const fromTable = tableByName.get(rel.fromTable);
      const toTable = tableByName.get(rel.toTable);
      if (!fromPos || !toPos || !fromTable || !toTable) continue;

      const y1 = fromPos.y + this.getColumnAnchorY(fromTable, rel.fromColumns[0]);
      const y2 = toPos.y + this.getColumnAnchorY(toTable, rel.toColumns[0]);
      marker.innerHTML = '';

      if (rel.fromTable === rel.toTable) {
        const x = fromPos.x + CARD_WIDTH;
        const d = `M ${x} ${y1} C ${x + 44} ${y1}, ${x + 44} ${y2}, ${x} ${y2}`;
        path.setAttribute('d', d);
        hit.setAttribute('d', d);
        this.drawCardinality(marker, x, y1, 1, rel.cardinality === '1:1' ? 'one' : 'many');
        this.drawCardinality(marker, x, y2, 1, 'one');
        continue;
      }

      const fromRight = toPos.x + CARD_WIDTH / 2 >= fromPos.x + CARD_WIDTH / 2;
      const x1 = fromRight ? fromPos.x + CARD_WIDTH : fromPos.x;
      const x2 = fromRight ? toPos.x : toPos.x + CARD_WIDTH;
      const dir1 = fromRight ? 1 : -1;
      const dir2 = fromRight ? -1 : 1;
      const dx = Math.max(48, Math.abs(x2 - x1) * 0.45);
      const d = `M ${x1} ${y1} C ${x1 + dir1 * dx} ${y1}, ${x2 + dir2 * dx} ${y2}, ${x2} ${y2}`;
      path.setAttribute('d', d);
      hit.setAttribute('d', d);
      this.drawCardinality(marker, x1, y1, dir1, rel.cardinality === '1:1' ? 'one' : 'many');
      this.drawCardinality(marker, x2, y2, dir2, 'one');
    }
  }

  private drawCardinality(group: SVGGElement, x: number, y: number, dir: number, kind: 'one' | 'many'): void {
    const line = (x1: number, y1: number, x2: number, y2: number) => {
      const l = document.createElementNS(SVG_NS, 'line');
      l.setAttribute('x1', String(x1));
      l.setAttribute('y1', String(y1));
      l.setAttribute('x2', String(x2));
      l.setAttribute('y2', String(y2));
      group.appendChild(l);
    };
    if (kind === 'one') {
      line(x + dir * 8, y - 5, x + dir * 8, y + 5);
    } else {
      line(x + dir * 10, y, x, y - 5);
      line(x + dir * 10, y, x, y);
      line(x + dir * 10, y, x, y + 5);
    }
  }

  public handleEscape(): boolean {
    if (!this.modalBackdrop.classList.contains('hidden')) {
      this.modalBackdrop.classList.add('hidden');
      return true;
    }
    if (!this.selectedTable && !this.savedCamera && !this.activeBlast && !this.activeJoinPath) {
      return false;
    }
    this.selectedTable = null;
    this.activeBlast = null;
    this.activeJoinPath = null;
    this.inspector.classList.add('hidden');
    this.applyHighlight();
    if (this.savedCamera) {
      const prev = this.savedCamera;
      this.savedCamera = null;
      this.animateTo(prev.x, prev.y, prev.zoom);
    } else {
      this.scheduleMinimapRender();
    }
    return true;
  }

  private selectTable(name: string | null): void {
    const prevSelected = this.selectedTable;
    if (name && !prevSelected && !this.savedCamera) {
      this.savedCamera = { x: this.targetCamX, y: this.targetCamY, zoom: this.targetZoom };
    }
    this.selectedTable = name;
    this.activeBlast = null;
    this.activeJoinPath = null;
    this.applyHighlight();
    if (!name) {
      this.inspector.classList.add('hidden');
      this.scheduleMinimapRender();
      return;
    }
    this.renderInspector(name);
    this.focusTable(name, true);
    this.callbacks.onRequestCodeUsages(name);
  }

  private computeNeighborhood(root: string, maxDepth: number): Set<string> {
    const seen = new Set<string>([root]);
    const queue: Array<{ n: string; d: number }> = [{ n: root, d: 0 }];
    while (queue.length > 0 && this.activeSchema) {
      const { n, d } = queue.shift()!;
      if (d >= maxDepth) continue;
      for (const r of this.activeSchema.relations) {
        const other = r.fromTable === n ? r.toTable : r.toTable === n ? r.fromTable : null;
        if (other && !seen.has(other)) {
          seen.add(other);
          queue.push({ n: other, d: d + 1 });
        }
      }
    }
    return seen;
  }

  private getFilterMatches(): Set<string> | null {
    if (this.activeFilter === 'all' || !this.activeSchema) return null;
    const set = new Set<string>();
    for (const d of this.activeSchema.diagnostics ?? []) {
      if (!d.table) continue;
      if (this.activeFilter === 'migration') {
        if (['add-not-null-no-default', 'index-not-concurrent', 'alter-column-type', 'destructive-drop'].includes(d.kind)) {
          set.add(d.table);
        }
      } else if (d.kind === this.activeFilter) {
        set.add(d.table);
      }
    }
    return set;
  }

  private applyHighlight(): void {
    const focus = this.selectedTable ?? this.hoveredTable;
    const maxDepth = this.focusDepth === '1' ? 1 : this.focusDepth === '2' ? 2 : 1;
    const connected = focus ? this.computeNeighborhood(focus, maxDepth) : new Set<string>();
    const blastSet = this.activeBlast
      ? new Set([this.activeBlast.table, ...this.activeBlast.dependentTables.map((d) => d.table)])
      : null;
    const joinSet = this.activeJoinPath ? new Set(this.activeJoinPath.tables) : null;
    const joinEdges = this.activeJoinPath ? new Set(this.activeJoinPath.steps.map((s) => s.relationId)) : null;
    const filterSet = this.getFilterMatches();
    const hasSearch = this.searchQuery.length > 0;
    const tableByName = new Map(this.activeSchema?.tables.map((t) => [t.name, t]) ?? []);

    for (const [name, el] of this.cardElements.entries()) {
      const t = tableByName.get(name);
      const isSearchMatch = !hasSearch || (t ? this.matchesQuery(t) : false);
      const isFilterMatch = !filterSet || filterSet.has(name);
      const isBlast = blastSet?.has(name) ?? false;
      const isJoin = joinSet?.has(name) ?? false;

      el.classList.toggle('selected', name === this.selectedTable);
      el.classList.toggle('blast', isBlast && name !== this.selectedTable);
      el.classList.toggle('join-path', isJoin);
      el.classList.toggle('matched', hasSearch && isSearchMatch);
      const dim =
        (focus !== null && !connected.has(name) && !isBlast && !isJoin) ||
        (hasSearch && !isSearchMatch) ||
        (filterSet !== null && !isFilterMatch);
      el.classList.toggle('dimmed', dim);
    }

    for (const { path, marker, rel } of this.edgePaths.values()) {
      const isJoinEdge = joinEdges?.has(rel.id) ?? false;
      const isBlastEdge =
        blastSet !== null && blastSet.has(rel.fromTable) && blastSet.has(rel.toTable);
      const active =
        isJoinEdge || isBlastEdge || (focus !== null && (rel.fromTable === focus || rel.toTable === focus));
      const dimmed = focus !== null && !active;
      path.classList.toggle('active', active);
      path.classList.toggle('blast', isBlastEdge);
      path.classList.toggle('join-path', isJoinEdge);
      if (this.edgeMode === 'off') {
        path.style.display = 'none';
        marker.style.display = 'none';
      } else if (this.edgeMode === 'focus') {
        const show = active && focus !== null;
        path.style.display = show ? '' : 'none';
        marker.style.display = show ? '' : 'none';
        path.classList.remove('dimmed');
        marker.classList.remove('dimmed');
      } else {
        path.style.display = '';
        marker.style.display = '';
        path.classList.toggle('dimmed', dimmed);
        marker.classList.toggle('dimmed', dimmed);
      }
    }
  }

  private renderInspector(tableName: string): void {
    if (!this.activeSchema) return;
    const table = this.activeSchema.tables.find((t) => t.name === tableName);
    if (!table) {
      this.inspector.classList.add('hidden');
      return;
    }
    this.inspectorTitle.textContent = table.name;
    this.inspectorSub.textContent = `${table.sourcePath}:${table.line}`;
    this.inspectorBody.innerHTML = '';

    // Primary actions
    const actions = document.createElement('div');
    actions.className = 'insp-actions';
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'insp-primary';
    openBtn.textContent = 'Open';
    openBtn.addEventListener('click', () => this.callbacks.onOpenSource(table.sourcePath, table.line));
    const peekBtn = document.createElement('button');
    peekBtn.type = 'button';
    peekBtn.textContent = 'Peek';
    peekBtn.title = 'Quick peek schema (Space)';
    peekBtn.addEventListener('click', () => this.callbacks.onQuickPeek(table.sourcePath, table.line));
    const blastBtn = document.createElement('button');
    blastBtn.type = 'button';
    blastBtn.textContent = 'Blast';
    blastBtn.title = 'Show cascading tables & affected code (B)';
    blastBtn.addEventListener('click', () => this.callbacks.onRequestBlastRadius(table.name));
    actions.append(openBtn, peekBtn, blastBtn);
    if (this.liveInfo && !this.liveInfo.error) {
      const prevBtn = document.createElement('button');
      prevBtn.type = 'button';
      prevBtn.textContent = 'Rows';
      prevBtn.addEventListener('click', () => this.callbacks.onLivePreview(table.name));
      actions.appendChild(prevBtn);
    }
    this.inspectorBody.appendChild(actions);

    // Draft column editing
    if (this.draftMode) {
      const addColBtn = document.createElement('button');
      addColBtn.type = 'button';
      addColBtn.className = 'insp-row-btn';
      addColBtn.textContent = '+ Add draft column';
      addColBtn.addEventListener('click', () => this.openAddColumnModal(table));
      this.inspectorBody.appendChild(addColBtn);
    }

    // Blast radius summary
    if (this.activeBlast && this.activeBlast.table === table.name) {
      const sec = document.createElement('div');
      sec.className = 'insp-section';
      sec.innerHTML = `<div class="insp-sec-title">Blast Radius (${this.activeBlast.dependentTables.length} tables · ${this.activeBlast.affectedFiles.length} files)</div>`;
      for (const dt of this.activeBlast.dependentTables) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'insp-row-btn';
        b.textContent = `→ ${dt.table} via ${dt.viaColumn}${dt.onDelete ? ` (${dt.onDelete})` : ''}`;
        b.addEventListener('click', () => this.selectTable(dt.table));
        sec.appendChild(b);
      }
      this.inspectorBody.appendChild(sec);
    }

    // Code Usages
    const usages = this.usagesByTable.get(table.name) ?? [];
    if (usages.length > 0) {
      const sec = document.createElement('div');
      sec.className = 'insp-section';
      sec.innerHTML = `<div class="insp-sec-title">Code Usages (${usages.length})</div>`;
      for (const u of usages.slice(0, 10)) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'insp-row-btn';
        const tag = u.accessKind === 'both' ? 'R/W' : u.accessKind === 'write' ? 'W' : u.accessKind === 'schema' ? 'DEF' : 'R';
        b.textContent = `[${tag}] ${u.relativePath}`;
        b.addEventListener('click', () => this.callbacks.onJumpToCode(u.relativePath));
        sec.appendChild(b);
      }
      this.inspectorBody.appendChild(sec);
    }

    // Diagnostics
    const diags = (this.activeSchema.diagnostics ?? []).filter((d) => d.table === table.name);
    if (diags.length > 0) {
      const sec = document.createElement('div');
      sec.className = 'insp-section';
      sec.innerHTML = `<div class="insp-sec-title">Diagnostics (${diags.length})</div>`;
      for (const d of diags) {
        const item = document.createElement('div');
        item.className = `erd-diag-item sev-${d.severity}`;
        const msg = document.createElement('div');
        msg.textContent = d.message;
        item.appendChild(msg);
        if (d.fixSql) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'erd-mini-action';
          btn.textContent = 'Copy fix SQL';
          btn.addEventListener('click', () => this.callbacks.onCopyText(d.fixSql!, 'Fix SQL'));
          item.appendChild(btn);
        }
        sec.appendChild(item);
      }
      this.inspectorBody.appendChild(sec);
    }

    // Shortest Join Path Finder
    const joinSec = document.createElement('div');
    joinSec.className = 'insp-section';
    joinSec.innerHTML = `<div class="insp-sec-title">Join Path Finder</div>`;
    const joinSel = new CustomSelect({
      className: 'bb-select-full',
      ariaLabel: `Join ${table.name} to table`,
      value: '',
      options: [
        { value: '', label: `Join ${table.name} to…` },
        ...this.activeSchema.tables
          .filter((t) => t.name !== table.name)
          .map((t) => ({ value: t.name, label: t.name })),
      ],
    }).onChange((target) => {
      if (!target || !this.activeSchema) {
        this.activeJoinPath = null;
        this.applyHighlight();
        return;
      }
      const res = findShortestJoinPath(this.activeSchema, table.name, target);
      this.activeJoinPath = res;
      this.applyHighlight();
      if (!res) {
        this.openModal('Join Path', document.createTextNode(`No FK path found between ${table.name} and ${target}.`), []);
        return;
      }
      const pre = document.createElement('pre');
      pre.className = 'erd-code-block';
      pre.textContent = res.sql;
      this.openModal(`Join: ${res.tables.join(' → ')}`, pre, [
        { label: 'SQL', run: () => { pre.textContent = res.sql; } },
        { label: 'Prisma', run: () => { pre.textContent = res.prisma; } },
        { label: 'Drizzle', run: () => { pre.textContent = res.drizzle; } },
        { label: 'Copy', primary: true, run: () => this.callbacks.onCopyText(pre.textContent ?? '', 'Join snippet') },
      ]);
    });
    joinSec.appendChild(joinSel.el);
    this.inspectorBody.appendChild(joinSec);

    // Index Coverage Simulator
    if (table.columns.length > 0) {
      const idxCheckSec = document.createElement('div');
      idxCheckSec.className = 'insp-section';
      idxCheckSec.innerHTML = `<div class="insp-sec-title">Index Check</div>`;
      const row = document.createElement('div');
      row.style.display = 'flex';
      row.style.gap = '4px';
      const whereSel = new CustomSelect({
        className: 'bb-select-flex',
        ariaLabel: 'Column to check index coverage',
        value: table.columns[0].name,
        options: table.columns.map((c) => ({ value: c.name, label: `WHERE ${c.name}` })),
      });
      const checkBtn = document.createElement('button');
      checkBtn.type = 'button';
      checkBtn.textContent = 'Check';
      const resultEl = document.createElement('div');
      resultEl.className = 'erd-index-result';
      checkBtn.addEventListener('click', () => {
        const res = checkIndexCoverage(table, [whereSel.value], undefined, this.activeSchema?.dialect ?? null);
        resultEl.innerHTML = '';
        if (res.covered) {
          resultEl.textContent = `✓ Covered by ${res.indexLabel}`;
          resultEl.className = 'erd-index-result good';
        } else {
          resultEl.textContent = `✗ Missing index`;
          resultEl.className = 'erd-index-result bad';
          if (res.suggestionSql) {
            const copy = document.createElement('button');
            copy.type = 'button';
            copy.className = 'erd-mini-action';
            copy.textContent = 'Copy CREATE INDEX';
            copy.addEventListener('click', () => this.callbacks.onCopyText(res.suggestionSql!, 'CREATE INDEX SQL'));
            resultEl.appendChild(copy);
          }
        }
      });
      row.append(whereSel.el, checkBtn);
      idxCheckSec.append(row, resultEl);
      this.inspectorBody.appendChild(idxCheckSec);
    }

    // Persistent Table Notes
    const noteSec = document.createElement('div');
    noteSec.className = 'insp-section';
    noteSec.innerHTML = `<div class="insp-sec-title">Note</div>`;
    const noteBox = document.createElement('textarea');
    noteBox.className = 'insp-note-box';
    noteBox.rows = 2;
    noteBox.placeholder = 'Data dictionary note, PII owner, retention…';
    noteBox.value = this.dbNotes[table.name] ?? '';
    noteBox.addEventListener('blur', () => {
      if (noteBox.value.trim() !== (this.dbNotes[table.name] ?? '')) {
        this.callbacks.onSaveNote(table.name, noteBox.value);
      }
    });
    noteSec.appendChild(noteBox);
    this.inspectorBody.appendChild(noteSec);

    // Columns
    const colSec = document.createElement('div');
    colSec.className = 'insp-section';
    colSec.innerHTML = `<div class="insp-sec-title">Columns (${table.columns.length})</div>`;
    for (const col of table.columns) {
      const r = document.createElement('div');
      r.className = 'erd-insp-col';
      const left = document.createElement('span');
      left.className = 'erd-insp-col-name';
      const flags = [col.primaryKey ? 'PK' : '', col.foreignKey ? 'FK' : '', col.unique && !col.primaryKey ? 'UQ' : ''].filter(Boolean);
      left.textContent = flags.length > 0 ? `${col.name} (${flags.join(',')})` : col.name;
      const right = document.createElement('span');
      right.className = 'erd-col-type';
      right.textContent = col.nullable ? `${col.type}?` : col.type;
      r.append(left, right);
      colSec.appendChild(r);
    }
    this.inspectorBody.appendChild(colSec);

    this.inspector.classList.remove('hidden');
  }

  private openModal(
    title: string,
    bodyNode: Node,
    actions: Array<{ label: string; primary?: boolean; run: () => void }>
  ): void {
    this.modalBackdrop.innerHTML = '';
    const dlg = document.createElement('div');
    dlg.className = 'prompt-dialog erd-modal';
    const header = document.createElement('div');
    header.className = 'popover-row-between';
    const t = document.createElement('div');
    t.className = 'prompt-title';
    t.textContent = title;
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'insp-close';
    x.textContent = '×';
    x.addEventListener('click', () => this.modalBackdrop.classList.add('hidden'));
    header.append(t, x);

    const footer = document.createElement('div');
    footer.className = 'prompt-actions';
    for (const act of actions) {
      const b = document.createElement('button');
      b.type = 'button';
      if (act.primary) b.className = 'prompt-ok';
      b.textContent = act.label;
      b.addEventListener('click', () => act.run());
      footer.appendChild(b);
    }
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => this.modalBackdrop.classList.add('hidden'));
    footer.appendChild(closeBtn);

    dlg.append(header, bodyNode, footer);
    this.modalBackdrop.appendChild(dlg);
    this.modalBackdrop.classList.remove('hidden');
  }

  private openHealthBreakdownModal(): void {
    if (!this.baselineSchema) return;
    const score = this.baselineSchema.healthScore ?? 100;
    const breakdown = this.baselineSchema.healthBreakdown ?? [];
    const diagnostics = this.baselineSchema.diagnostics ?? [];

    const container = document.createElement('div');
    container.className = 'erd-health-modal-body';

    const formula = document.createElement('div');
    formula.className = 'erd-health-formula';
    const totalPenalty = breakdown.reduce((s, b) => s + b.penalty, 0);
    formula.textContent =
      totalPenalty === 0
        ? '100 / 100 — No schema or security deductions.'
        : `100 − ${totalPenalty} pts = ${score} / 100`;
    container.appendChild(formula);

    if (breakdown.length > 0) {
      const list = document.createElement('div');
      list.className = 'erd-health-list';
      for (const item of breakdown) {
        const row = document.createElement('div');
        row.className = 'erd-health-row';

        const left = document.createElement('div');
        left.className = 'erd-health-row-label';
        left.textContent = `${item.label} (${item.count})`;

        const right = document.createElement('div');
        right.className = 'erd-health-row-pts';
        right.textContent = item.penalty >= item.cap ? `-${item.penalty} pts (cap)` : `-${item.penalty} pts`;

        row.append(left, right);
        list.appendChild(row);
      }
      container.appendChild(list);
    }

    const actionable = diagnostics.filter((d) => d.severity !== 'info');
    if (actionable.length > 0) {
      const heading = document.createElement('div');
      heading.className = 'insp-sec-title';
      heading.textContent = `Findings (${actionable.length}${actionable.length > 40 ? ', showing first 40' : ''})`;
      container.appendChild(heading);

      const findings = document.createElement('div');
      findings.className = 'erd-health-findings';
      for (const d of actionable.slice(0, 40)) {
        const item = document.createElement('div');
        item.className = `erd-diag-item sev-${d.severity}`;

        const msg = document.createElement('div');
        msg.textContent = d.message;
        item.appendChild(msg);

        const actions = document.createElement('div');
        actions.className = 'erd-health-actions';
        if (d.table && this.activeSchema?.tables.some((t) => t.name === d.table)) {
          const jump = document.createElement('button');
          jump.type = 'button';
          jump.className = 'erd-mini-action';
          jump.textContent = `Focus ${d.table}`;
          jump.addEventListener('click', () => {
            this.modalBackdrop.classList.add('hidden');
            this.selectTable(d.table!);
          });
          actions.appendChild(jump);
        }
        const openSrc = document.createElement('button');
        openSrc.type = 'button';
        openSrc.className = 'erd-mini-action';
        openSrc.textContent = `${fileBasename(d.sourcePath)}:${d.line}`;
        openSrc.addEventListener('click', () => this.callbacks.onOpenSource(d.sourcePath, d.line));
        actions.appendChild(openSrc);

        if (d.fixSql) {
          const copy = document.createElement('button');
          copy.type = 'button';
          copy.className = 'erd-mini-action';
          copy.textContent = 'Copy fix SQL';
          copy.addEventListener('click', () => this.callbacks.onCopyText(d.fixSql!, 'Fix SQL'));
          actions.appendChild(copy);
        }
        item.appendChild(actions);
        findings.appendChild(item);
      }
      container.appendChild(findings);
    }

    this.openModal(`DB Health Breakdown (${score}/100)`, container, []);
  }

  private openSaveViewModal(): void {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'prompt-input';
    input.placeholder = 'e.g. Billing, Auth, Core';
    this.openModal('Save Sub-Diagram View', input, [
      {
        label: 'Save',
        primary: true,
        run: () => {
          const name = input.value.trim();
          if (!name || !this.activeSchema) return;
          const posObj: Record<string, TablePos> = {};
          for (const [k, v] of this.positions.entries()) posObj[k] = v;
          const tables = this.selectedTable
            ? Array.from(this.computeNeighborhood(this.selectedTable, 2))
            : this.activeSchema.tables.map((t) => t.name);
          this.activeViewName = name;
          this.callbacks.onSaveView(name, tables, posObj);
          this.modalBackdrop.classList.add('hidden');
        },
      },
    ]);
    setTimeout(() => input.focus(), 10);
  }

  private openAddTableModal(): void {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'prompt-input';
    input.placeholder = 'Table name (e.g. invoices)';
    this.openModal('Add Draft Table', input, [
      {
        label: 'Add',
        primary: true,
        run: () => {
          const name = input.value.trim().replace(/[^a-zA-Z0-9_]/g, '');
          if (!name || !this.draftSchema) return;
          const t: DbTable = {
            name,
            sourcePath: 'draft',
            line: 1,
            primaryKey: ['id'],
            indexes: [],
            columns: [{ name: 'id', type: 'UUID', nullable: false, primaryKey: true, unique: true }],
          };
          this.draftSchema.tables.push(t);
          this.positions.set(name, { x: 40, y: 40 });
          this.renderAll();
          this.selectTable(name);
          this.modalBackdrop.classList.add('hidden');
        },
      },
    ]);
    setTimeout(() => input.focus(), 10);
  }

  private openAddColumnModal(table: DbTable): void {
    const wrap = document.createElement('div');
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.gap = '8px';
    const nameIn = document.createElement('input');
    nameIn.className = 'prompt-input';
    nameIn.placeholder = 'Column name (e.g. total_cents)';
    const typeIn = document.createElement('input');
    typeIn.className = 'prompt-input';
    typeIn.value = 'TEXT';
    wrap.append(nameIn, typeIn);
    this.openModal(`Add Column to ${table.name}`, wrap, [
      {
        label: 'Add',
        primary: true,
        run: () => {
          const colName = nameIn.value.trim().replace(/[^a-zA-Z0-9_]/g, '');
          if (!colName) return;
          table.columns.push({
            name: colName,
            type: typeIn.value.trim() || 'TEXT',
            nullable: true,
            primaryKey: false,
            unique: false,
          });
          this.renderAll();
          this.renderInspector(table.name);
          this.modalBackdrop.classList.add('hidden');
        },
      },
    ]);
    setTimeout(() => nameIn.focus(), 10);
  }

  private openGeneratedMigrationModal(): void {
    if (!this.baselineSchema || !this.draftSchema) return;
    const sql = generateDraftMigrationSql(this.baselineSchema, this.draftSchema);
    const pre = document.createElement('pre');
    pre.className = 'erd-code-block';
    pre.textContent = sql;
    this.openModal('Generated Migration SQL', pre, [
      { label: 'Copy SQL', run: () => this.callbacks.onCopyText(sql, 'Migration SQL') },
      {
        label: 'Create File',
        primary: true,
        run: () => {
          const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
          this.callbacks.onCreateMigration(`${stamp}_draft.sql`, sql);
          this.modalBackdrop.classList.add('hidden');
        },
      },
    ]);
  }

  private focusTable(name: string, zoomIn = false): void {
    const pos = this.positions.get(name);
    const table = this.activeSchema?.tables.find((t) => t.name === name);
    if (!pos || !table) return;
    const h = this.estimateHeight(table);
    const nextZoom = zoomIn && this.targetZoom < 1 ? Math.min(1.15, Math.max(0.95, this.targetZoom * 1.6)) : this.targetZoom;
    const inspectorOpen = !this.inspector.classList.contains('hidden');
    const usableW = Math.max(240, this.viewport.clientWidth - (inspectorOpen ? 300 : 0));
    const usableH = Math.max(200, this.viewport.clientHeight);
    this.animateTo(usableW / 2 - (pos.x + CARD_WIDTH / 2) * nextZoom, usableH / 2 - (pos.y + h / 2) * nextZoom, nextZoom);
  }

  public fitToView(): void {
    if (!this.activeSchema || this.activeSchema.tables.length === 0) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const t of this.activeSchema.tables) {
      if (!this.cardElements.has(t.name)) continue;
      const p = this.positions.get(t.name);
      if (!p) continue;
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + CARD_WIDTH);
      maxY = Math.max(maxY, p.y + this.estimateHeight(t));
    }
    if (!Number.isFinite(minX)) return;
    const padX = 64, padTop = 104, padBottom = 84;
    const vw = Math.max(200, this.viewport.clientWidth - padX * 2);
    const vh = Math.max(200, this.viewport.clientHeight - padTop - padBottom);
    const bw = Math.max(100, maxX - minX);
    const bh = Math.max(100, maxY - minY);
    const nextZoom = Math.max(0.25, Math.min(1.25, Math.min(vw / bw, vh / bh)));
    this.animateTo(padX + (vw - bw * nextZoom) / 2 - minX * nextZoom, padTop + (vh - bh * nextZoom) / 2 - minY * nextZoom, nextZoom);
  }

  public zoomBy(factor: number): void {
    this.zoomAt(this.viewport.clientWidth / 2, this.viewport.clientHeight / 2, factor);
  }

  private zoomAt(screenX: number, screenY: number, factor: number): void {
    const next = Math.max(0.08, Math.min(3.5, this.targetZoom * factor));
    const ratio = next / this.targetZoom;
    this.animateTo(screenX - (screenX - this.targetCamX) * ratio, screenY - (screenY - this.targetCamY) * ratio, next);
  }

  public resetZoom(): void {
    const cx = this.viewport.clientWidth / 2;
    const cy = this.viewport.clientHeight / 2;
    const ratio = 1 / this.targetZoom;
    this.animateTo(cx - (cx - this.targetCamX) * ratio, cy - (cy - this.targetCamY) * ratio, 1);
  }

  private syncTargetToCurrent(): void {
    if (this.animRafId !== null) {
      cancelAnimationFrame(this.animRafId);
      this.animRafId = null;
    }
    this.targetCamX = this.camX;
    this.targetCamY = this.camY;
    this.targetZoom = this.zoom;
  }

  private animateTo(x: number, y: number, zoom: number): void {
    this.targetCamX = x;
    this.targetCamY = y;
    this.targetZoom = zoom;
    if (prefersReducedMotion()) {
      this.syncTargetToCurrent();
      this.camX = x;
      this.camY = y;
      this.zoom = zoom;
      this.applyTransform();
      return;
    }
    if (this.animRafId !== null) return;
    const tick = () => {
      const ease = 0.24;
      const dx = this.targetCamX - this.camX;
      const dy = this.targetCamY - this.camY;
      const dz = this.targetZoom - this.zoom;
      if (Math.abs(dx) < 0.35 && Math.abs(dy) < 0.35 && Math.abs(dz) < 0.001) {
        this.camX = this.targetCamX;
        this.camY = this.targetCamY;
        this.zoom = this.targetZoom;
        this.animRafId = null;
        this.applyTransform();
        return;
      }
      this.camX += dx * ease;
      this.camY += dy * ease;
      this.zoom += dz * ease;
      this.applyTransform();
      this.animRafId = requestAnimationFrame(tick);
    };
    this.animRafId = requestAnimationFrame(tick);
  }

  private scheduleMinimapRender(): void {
    if (this.minimapRafId !== null) return;
    this.minimapRafId = requestAnimationFrame(() => {
      this.minimapRafId = null;
      this.renderMinimap();
    });
  }

  private applyTransform(): void {
    this.world.style.transform = `translate3d(${this.camX}px, ${this.camY}px, 0) scale(${this.zoom})`;
    this.zoomLabel.textContent = `${Math.round(this.zoom * 100)}%`;
    this.scheduleMinimapRender();
  }

  private renderMinimap(): void {
    if (!this.activeSchema || this.activeSchema.tables.length === 0 || this.minimapCollapsed) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const t of this.activeSchema.tables) {
      if (!this.cardElements.has(t.name)) continue;
      const p = this.positions.get(t.name);
      if (!p) continue;
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + CARD_WIDTH);
      maxY = Math.max(maxY, p.y + this.estimateHeight(t));
    }
    if (!Number.isFinite(minX)) return;
    const w = 180, h = 120, pad = 80;
    const worldW = Math.max(200, maxX - minX + pad * 2);
    const worldH = Math.max(150, maxY - minY + pad * 2);
    const scale = Math.min(w / worldW, h / worldH);
    const effMinX = minX - pad - (w - worldW * scale) / 2 / scale;
    const effMinY = minY - pad - (h - worldH * scale) / 2 / scale;
    this.minimapBounds = { minX: effMinX, minY: effMinY, scale, w, h };

    this.minimapSvg.innerHTML = '';
    for (const r of this.activeSchema.relations) {
      if (!this.cardElements.has(r.fromTable) || !this.cardElements.has(r.toTable)) continue;
      const fp = this.positions.get(r.fromTable), tp = this.positions.get(r.toTable);
      if (!fp || !tp) continue;
      const l = document.createElementNS(SVG_NS, 'line');
      l.setAttribute('x1', String((fp.x + CARD_WIDTH / 2 - effMinX) * scale));
      l.setAttribute('y1', String((fp.y + 40 - effMinY) * scale));
      l.setAttribute('x2', String((tp.x + CARD_WIDTH / 2 - effMinX) * scale));
      l.setAttribute('y2', String((tp.y + 40 - effMinY) * scale));
      l.setAttribute('class', 'erd-mini-edge');
      this.minimapSvg.appendChild(l);
    }
    for (const t of this.activeSchema.tables) {
      if (!this.cardElements.has(t.name)) continue;
      const p = this.positions.get(t.name);
      if (!p) continue;
      const rect = document.createElementNS(SVG_NS, 'rect');
      rect.setAttribute('x', String((p.x - effMinX) * scale));
      rect.setAttribute('y', String((p.y - effMinY) * scale));
      rect.setAttribute('width', String(Math.max(4, CARD_WIDTH * scale)));
      rect.setAttribute('height', String(Math.max(3, this.estimateHeight(t) * scale)));
      rect.setAttribute('rx', '2');
      rect.setAttribute('class', t.name === this.selectedTable ? 'erd-mini-node selected' : 'erd-mini-node');
      this.minimapSvg.appendChild(rect);
    }
    if (this.viewport.clientWidth > 0 && this.viewport.clientHeight > 0) {
      const vp = document.createElementNS(SVG_NS, 'rect');
      vp.setAttribute('x', String((-this.camX / this.zoom - effMinX) * scale));
      vp.setAttribute('y', String((-this.camY / this.zoom - effMinY) * scale));
      vp.setAttribute('width', String(Math.max(8, (this.viewport.clientWidth / this.zoom) * scale)));
      vp.setAttribute('height', String(Math.max(8, (this.viewport.clientHeight / this.zoom) * scale)));
      vp.setAttribute('rx', '2');
      vp.setAttribute('class', 'erd-mini-viewport');
      this.minimapSvg.appendChild(vp);
    }
  }
}
