import type { Language } from './types';
import type { ThemeMode } from './canvasTheme';

import tsSvg from './assets/symbols/ts.svg?raw';
import reactTsSvg from './assets/symbols/react-ts.svg?raw';
import reactSvg from './assets/symbols/react.svg?raw';
import jsSvg from './assets/symbols/js.svg?raw';
import pythonSvg from './assets/symbols/python.svg?raw';
import rustSvg from './assets/symbols/rust.svg?raw';
import goSvg from './assets/symbols/go.svg?raw';
import databaseSvg from './assets/symbols/database.svg?raw';
import bracketsGraySvg from './assets/symbols/brackets-gray.svg?raw';
import yamlSvg from './assets/symbols/yaml.svg?raw';
import gearSvg from './assets/symbols/gear.svg?raw';
import markdownSvg from './assets/symbols/markdown.svg?raw';
import codeBlueSvg from './assets/symbols/code-blue.svg?raw';
import codeOrangeSvg from './assets/symbols/code-orange.svg?raw';
import codeGraySvg from './assets/symbols/code-gray.svg?raw';
import documentSvg from './assets/symbols/document.svg?raw';

const RAW_ICONS: Record<string, string> = {
  ts: tsSvg,
  'react-ts': reactTsSvg,
  react: reactSvg,
  js: jsSvg,
  python: pythonSvg,
  rust: rustSvg,
  go: goSvg,
  database: databaseSvg,
  'brackets-gray': bracketsGraySvg,
  yaml: yamlSvg,
  gear: gearSvg,
  markdown: markdownSvg,
  'code-blue': codeBlueSvg,
  'code-orange': codeOrangeSvg,
  'code-gray': codeGraySvg,
  document: documentSvg,
};

const ICON_IMAGES_LIGHT = new Map<string, HTMLImageElement>();
const ICON_IMAGES_DARK = new Map<string, HTMLImageElement>();
let preloadPromise: Promise<void> | null = null;

function adjustSvgForDark(svg: string): string {
  return svg
    .replace(/#2563EB/gi, '#60A5FA')
    .replace(/#71717A/gi, '#A1A1AA')
    .replace(/#64748B/gi, '#94A3B8');
}

function loadSvgImage(svg: string, target: Map<string, HTMLImageElement>, key: string): Promise<void> {
  return new Promise<void>((resolve) => {
    const img = new Image();
    img.onload = () => {
      target.set(key, img);
      resolve();
    };
    img.onerror = () => resolve();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
}

/**
 * Preloads the bundled MIT-licensed Symbols VS Code icon theme SVGs
 * (github.com/miguelsolorio/vscode-symbols) as crisp Image bitmaps for HiDPI canvas rendering,
 * with lifted dark-mode contrast for dark-blue and muted-slate glyphs.
 */
export function preloadSymbolIcons(): Promise<void> {
  if (preloadPromise) {
    return preloadPromise;
  }

  const tasks: Promise<void>[] = [];
  for (const [key, svg] of Object.entries(RAW_ICONS)) {
    tasks.push(loadSvgImage(svg, ICON_IMAGES_LIGHT, key));
    const darkSvg = adjustSvgForDark(svg);
    if (darkSvg !== svg) {
      tasks.push(loadSvgImage(darkSvg, ICON_IMAGES_DARK, key));
    } else {
      tasks.push(loadSvgImage(svg, ICON_IMAGES_DARK, key));
    }
  }

  preloadPromise = Promise.all(tasks).then(() => undefined);
  return preloadPromise;
}

function resolveIconKey(language: Language): string {
  switch (language) {
    case 'typeScript':
      return 'ts';
    case 'tsx':
      return 'react-ts';
    case 'jsx':
      return 'react';
    case 'javaScript':
      return 'js';
    case 'python':
      return 'python';
    case 'rust':
      return 'rust';
    case 'go':
      return 'go';
    case 'sql':
      return 'database';
    case 'json':
      return 'brackets-gray';
    case 'yaml':
      return 'yaml';
    case 'toml':
      return 'gear';
    case 'markdown':
      return 'markdown';
    case 'css':
      return 'code-blue';
    case 'html':
      return 'code-orange';
    case 'java':
    case 'cSharp':
      return 'code-gray';
    default:
      return 'document';
  }
}

/**
 * Draws the exact official Symbols icon theme SVG into `(x, y, size)` on a 2D canvas.
 */
export function drawLanguageIcon(
  ctx: CanvasRenderingContext2D,
  language: Language,
  x: number,
  y: number,
  size: number,
  theme: ThemeMode = 'dark'
): void {
  const map = theme === 'light' ? ICON_IMAGES_LIGHT : ICON_IMAGES_DARK;
  const img = map.get(resolveIconKey(language)) ?? map.get('document');
  if (img && img.complete && img.naturalWidth > 0) {
    ctx.drawImage(img, x, y, size, size);
  }
}
