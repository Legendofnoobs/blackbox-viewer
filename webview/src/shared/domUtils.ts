export const SVG_NS = 'http://www.w3.org/2000/svg';
export const MIN_ZOOM = 0.08;
export const MAX_ZOOM = 3.5;

export type EdgeMode = 'always' | 'focus' | 'off';

export function fileBasename(p: string): string {
  const parts = p.split('/');
  return parts[parts.length - 1] ?? p;
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
}
