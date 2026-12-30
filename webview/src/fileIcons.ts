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
const preloadPromises = new Map<ThemeMode, Promise<void>>();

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
 * (github.com/miguelsolorio/vscode-symbols) lazily per theme so startup only
 * decodes the active theme's 16 SVG bitmaps.
 */
export function preloadSymbolIcons(theme: ThemeMode = 'dark'): Promise<void> {
  const existing = preloadPromises.get(theme);
  if (existing) {
    return existing;
  }

  const target = theme === 'light' ? ICON_IMAGES_LIGHT : ICON_IMAGES_DARK;
  const tasks: Promise<void>[] = [];
  for (const [key, svg] of Object.entries(RAW_ICONS)) {
    tasks.push(loadSvgImage(theme === 'light' ? svg : adjustSvgForDark(svg), target, key));
  }

  const promise = Promise.all(tasks).then(() => undefined);
  preloadPromises.set(theme, promise);
  return promise;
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
  if (map.size === 0) {
    void preloadSymbolIcons(theme);
  }
  const img = map.get(resolveIconKey(language)) ?? map.get('document');
  if (img && img.complete && img.naturalWidth > 0) {
    ctx.drawImage(img, x, y, size, size);
  }
}
