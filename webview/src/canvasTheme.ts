import type { FileCategory } from './types';

export type ThemeMode = 'dark' | 'light';

export interface CanvasPalette {
  mode: ThemeMode;

  // Neutral surfaces & hairlines
  bgDeep: string;
  bgDeepNum: number;
  cardBody: string;
  cardBodyNum: number;
  cardChrome: string; // header, footer, macro/folder card body
  cardChromeNum: number;
  cardRaised: string; // folder header, collapsed buttons
  cardRaisedNum: number;
  cardSummary: string;
  hairline: string;
  hairlineNum: number;
  hairlineStrong: string;
  hairlineStrongNum: number;
  gutterDivider: string;
  borderRestNum: number;
  selectedBorderNum: number;
  selectedGlowAlpha: number;
  topSheen: string;
  shadowAlpha: number;
  hoverLineColorNum: number;
  hoverLineAlpha: number;
  sectionZoneFillNum: number;
  sectionZoneStroke: [number, number, number];
  sectionHeaderRuleNum: number;
  sectionBtnFillNum: number;
  sectionBtnStrokeNum: number;
  sectionBtnIconNum: number;
  sectionLabelNum: number;
  pillBg: string;
  pillBorder: string;
  pillText: string;
  scrollThumb: string;
  scrollThumbHover: string;
  fadeStopZero: string;
  fadeStopFull: string;

  // Text roles (WCAG-checked against cardBody / cardChrome)
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  textGutter: string;
  textGutterFade: string;
  exportRowBg: string;

  // Semantic tokens (aligned with styles.css --accent, --positive, --negative, --warning, --blast)
  accent: string; // forward trace, modified line, notes
  accentNum: number;
  accentSoft: string;
  positive: string; // live edit, added line, git status, LSP definition
  positiveNum: number;
  positiveSoft: string;
  negative: string; // errors, runtime >= 400
  negativeNum: number;
  negativeText: string;
  negativeSoft: string;
  negativeBorder: string;
  warning: string; // diagnostic warnings
  warningNum: number;
  warningText: string;
  warningSoft: string;
  warningBorder: string;
  blast: string; // blast-radius trace (unified across border, edges, dots, CSS)
  blastNum: number;
  cycle: string; // circular dependencies (rose, distinct from blast orange)
  cycleNum: number;
  cycleSoft: string;
  route: string; // HTTP routes
  routeNum: number;
  routeText: string;
  routeSoft: string;
  routeBorder: string;
  backwardsNum: number; // backwards architectural edges
  incomingNum: number; // incoming hover edges / LSP references
  incoming: string;
  edgeRestNum: number;
  edgeOriginFillNum: number;
  unusedBg: string;
  unusedText: string;

  // Heat map (churn)
  heatHighNum: number;
  heatHigh: string;
  heatMedNum: number;
  heatMed: string;
  heatLowNum: number;
  heatLow: string;
  heatNoneNum: number;

  // Scope lenses
  lensColors: [string, string, string];

  // Syntax highlighting
  syntax: {
    default: string;
    keyword: string;
    string: string;
    comment: string;
    type: string;
    number: string;
    fn: string;
  };

  // Minimap
  minimap: {
    defaultFill: string;
    searchFill: string;
    viewportStroke: string;
    viewportFill: string;
  };
}

const DARK_PALETTE: CanvasPalette = {
  mode: 'dark',

  bgDeep: '#0a0a0c',
  bgDeepNum: 0x0a0a0c,
  cardBody: '#17171b',
  cardBodyNum: 0x17171b,
  cardChrome: '#1d1d22',
  cardChromeNum: 0x1d1d22,
  cardRaised: '#26262c',
  cardRaisedNum: 0x26262c,
  cardSummary: '#19191f',
  hairline: '#282832',
  hairlineNum: 0x282832,
  hairlineStrong: '#363646',
  hairlineStrongNum: 0x363646,
  gutterDivider: '#262630',
  borderRestNum: 0x363646,
  selectedBorderNum: 0xededed,
  selectedGlowAlpha: 0.96,
  topSheen: 'rgba(255, 255, 255, 0.08)',
  shadowAlpha: 0.5,
  hoverLineColorNum: 0xffffff,
  hoverLineAlpha: 0.06,
  sectionZoneFillNum: 0x16161c,
  sectionZoneStroke: [0x3c3c4c, 0x323240, 0x282834],
  sectionHeaderRuleNum: 0x2f2f3c,
  sectionBtnFillNum: 0x232325,
  sectionBtnStrokeNum: 0x3a3a42,
  sectionBtnIconNum: 0xb4b4bc,
  sectionLabelNum: 0x94949c,
  pillBg: 'rgba(255, 255, 255, 0.05)',
  pillBorder: '#34343f',
  pillText: '#b4b4bc',
  scrollThumb: 'rgba(255, 255, 255, 0.22)',
  scrollThumbHover: 'rgba(237, 237, 237, 0.42)',
  fadeStopZero: 'rgba(20, 20, 21, 0)',
  fadeStopFull: 'rgba(20, 20, 21, 0.94)',

  textPrimary: '#f4f4f5',
  textSecondary: '#b4b4bc',
  textMuted: '#8f8f99',
  textGutter: '#7e7e88', // >= 4.5:1 on #141415
  textGutterFade: '#75757f',
  exportRowBg: 'rgba(255, 255, 255, 0.03)',

  accent: '#38bdf8',
  accentNum: 0x38bdf8,
  accentSoft: 'rgba(56, 189, 248, 0.13)',
  positive: '#4cc38a',
  positiveNum: 0x4cc38a,
  positiveSoft: 'rgba(76, 195, 138, 0.14)',
  negative: '#e5484d',
  negativeNum: 0xe5484d,
  negativeText: '#ff8588',
  negativeSoft: 'rgba(229, 72, 77, 0.16)',
  negativeBorder: 'rgba(229, 72, 77, 0.45)',
  warning: '#e5a93b',
  warningNum: 0xe5a93b,
  warningText: '#f0c05a',
  warningSoft: 'rgba(229, 169, 59, 0.14)',
  warningBorder: 'rgba(229, 169, 59, 0.45)',
  blast: '#e07a47',
  blastNum: 0xe07a47,
  cycle: '#f43f5e',
  cycleNum: 0xf43f5e,
  cycleSoft: 'rgba(244, 63, 94, 0.16)',
  route: '#f59e0b',
  routeNum: 0xf59e0b,
  routeText: '#fbbf24',
  routeSoft: 'rgba(245, 158, 11, 0.14)',
  routeBorder: 'rgba(245, 158, 11, 0.42)',
  backwardsNum: 0xd97706,
  incomingNum: 0xa78bfa,
  incoming: '#a78bfa',
  edgeRestNum: 0x6b6b76,
  edgeOriginFillNum: 0x141415,
  unusedBg: 'rgba(255, 255, 255, 0.08)',
  unusedText: '#b4b4bc',

  heatHighNum: 0xe5484d,
  heatHigh: '#e5484d',
  heatMedNum: 0xe5a93b,
  heatMed: '#e5a93b',
  heatLowNum: 0x38bdf8,
  heatLow: '#38bdf8',
  heatNoneNum: 0x2e2e38,

  lensColors: ['#38bdf8', '#4cc38a', '#e5a93b'],

  syntax: {
    default: '#c4c4cc',
    keyword: '#e06c75',
    string: '#d8a679',
    comment: '#82828d', // >= 4.7:1 on #141415
    type: '#d4c59e',
    number: '#c69f6f',
    fn: '#9ccfd8',
  },

  minimap: {
    defaultFill: 'rgba(130, 130, 141, 0.58)',
    searchFill: '#e5e7eb',
    viewportStroke: 'rgba(228, 228, 231, 0.8)',
    viewportFill: 'rgba(255, 255, 255, 0.06)',
  },
};

const LIGHT_PALETTE: CanvasPalette = {
  mode: 'light',

  bgDeep: '#e8e8ed',
  bgDeepNum: 0xe8e8ed,
  cardBody: '#ffffff',
  cardBodyNum: 0xffffff,
  cardChrome: '#f7f7fa',
  cardChromeNum: 0xf7f7fa,
  cardRaised: '#e4e4ea',
  cardRaisedNum: 0xe4e4ea,
  cardSummary: '#f2f2f6',
  hairline: '#dcdce4',
  hairlineNum: 0xdcdce4,
  hairlineStrong: '#c4c4ce',
  hairlineStrongNum: 0xc4c4ce,
  gutterDivider: '#dcdce4',
  borderRestNum: 0xc4c4ce,
  selectedBorderNum: 0x18181b,
  selectedGlowAlpha: 0.92,
  topSheen: 'rgba(255, 255, 255, 0.8)',
  shadowAlpha: 0.14,
  hoverLineColorNum: 0x18181b,
  hoverLineAlpha: 0.045,
  sectionZoneFillNum: 0xdcdcE4,
  sectionZoneStroke: [0xb8b8c4, 0xc6c6d0, 0xd0d0da],
  sectionHeaderRuleNum: 0xc6c6d0,
  sectionBtnFillNum: 0xececef,
  sectionBtnStrokeNum: 0xd4d4d8,
  sectionBtnIconNum: 0x52525b,
  sectionLabelNum: 0x52525b,
  pillBg: 'rgba(24, 24, 27, 0.05)',
  pillBorder: '#d4d4d8',
  pillText: '#52525b',
  scrollThumb: 'rgba(24, 24, 27, 0.18)',
  scrollThumbHover: 'rgba(24, 24, 27, 0.36)',
  fadeStopZero: 'rgba(255, 255, 255, 0)',
  fadeStopFull: 'rgba(255, 255, 255, 0.94)',

  textPrimary: '#18181b',
  textSecondary: '#52525b',
  textMuted: '#62626b',
  textGutter: '#6b6b76', // >= 5.1:1 on #ffffff
  textGutterFade: '#62626b',
  exportRowBg: 'rgba(24, 24, 27, 0.028)',

  accent: '#0284c7',
  accentNum: 0x0284c7,
  accentSoft: 'rgba(2, 132, 199, 0.1)',
  positive: '#15803d',
  positiveNum: 0x15803d,
  positiveSoft: 'rgba(21, 128, 61, 0.11)',
  negative: '#dc2626',
  negativeNum: 0xdc2626,
  negativeText: '#b91c1c',
  negativeSoft: 'rgba(220, 38, 38, 0.11)',
  negativeBorder: 'rgba(220, 38, 38, 0.4)',
  warning: '#b45309',
  warningNum: 0xb45309,
  warningText: '#92400e',
  warningSoft: 'rgba(180, 83, 9, 0.1)',
  warningBorder: 'rgba(180, 83, 9, 0.38)',
  blast: '#c2410c',
  blastNum: 0xc2410c,
  cycle: '#e11d48',
  cycleNum: 0xe11d48,
  cycleSoft: 'rgba(225, 29, 72, 0.11)',
  route: '#b45309',
  routeNum: 0xb45309,
  routeText: '#92400e',
  routeSoft: 'rgba(180, 83, 9, 0.1)',
  routeBorder: 'rgba(180, 83, 9, 0.36)',
  backwardsNum: 0xc2410c,
  incomingNum: 0x7c3aed,
  incoming: '#7c3aed',
  edgeRestNum: 0x71717a,
  edgeOriginFillNum: 0xffffff,
  unusedBg: 'rgba(24, 24, 27, 0.06)',
  unusedText: '#52525b',

  heatHighNum: 0xdc2626,
  heatHigh: '#dc2626',
  heatMedNum: 0xb45309,
  heatMed: '#b45309',
  heatLowNum: 0x0284c7,
  heatLow: '#0284c7',
  heatNoneNum: 0xd4d4d8,

  lensColors: ['#0284c7', '#15803d', '#b45309'],

  syntax: {
    default: '#27272a',
    keyword: '#be123c', // rose-red
    string: '#15803d', // forest green (distinct from keyword/type)
    comment: '#6b6b76', // >= 5.1:1 on #ffffff
    type: '#6d28d9', // violet
    number: '#b45309', // amber-brown
    fn: '#0369a1', // ocean blue
  },

  minimap: {
    defaultFill: 'rgba(82, 82, 91, 0.38)',
    searchFill: '#18181b',
    viewportStroke: 'rgba(24, 24, 27, 0.72)',
    viewportFill: 'rgba(24, 24, 27, 0.06)',
  },
};

export const ROLE_ACCENTS_DARK: Record<FileCategory, number> = {
  uiComponent: 0x3b82f6,
  pageOrEntry: 0x6366f1,
  apiClient: 0x06b6d4,
  routeOrRouter: 0xf59e0b,
  controllerOrHandler: 0xf97316,
  serviceOrDomain: 0x10b981,
  dataOrSchema: 0xa855f7,
  utility: 0x7a8ca3,
  source: 0x71717a,
  config: 0x71717a,
  test: 0x22c55e,
  generated: 0x5c5c66,
  asset: 0x8b8b96,
  docs: 0x8b5cf6,
};

export const ROLE_ACCENTS_LIGHT: Record<FileCategory, number> = {
  uiComponent: 0x2563eb,
  pageOrEntry: 0x4f46e5,
  apiClient: 0x0891b2,
  routeOrRouter: 0xd97706,
  controllerOrHandler: 0xea580c,
  serviceOrDomain: 0x059669,
  dataOrSchema: 0x9333ea,
  utility: 0x475569,
  source: 0x52525b,
  config: 0x52525b,
  test: 0x16a34a,
  generated: 0x71717a,
  asset: 0x64748b,
  docs: 0x7c3aed,
};

export function getCanvasPalette(mode: ThemeMode): CanvasPalette {
  return mode === 'light' ? LIGHT_PALETTE : DARK_PALETTE;
}

export function getRoleAccent(category: FileCategory, mode: ThemeMode): number {
  const table = mode === 'light' ? ROLE_ACCENTS_LIGHT : ROLE_ACCENTS_DARK;
  return table[category] ?? (mode === 'light' ? 0x52525b : 0x71717a);
}

export function hexNumToCss(color: number): string {
  return `#${color.toString(16).padStart(6, '0')}`;
}
