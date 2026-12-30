import type { DetectedFramework } from './types';

interface IconSpec {
  svg: string;
  color?: string;
}

const FRAMEWORK_ICONS: Record<string, IconSpec> = {
  // JS / TS fullstack & frontend
  nextjs: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.5"/><path d="M9 15.5V8.5l7.5 9.5"/><path d="M15 8.5v4.5"/></svg>',
  },
  react: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/><ellipse cx="12" cy="12" rx="9.5" ry="3.8"/><ellipse cx="12" cy="12" rx="9.5" ry="3.8" transform="rotate(60 12 12)"/><ellipse cx="12" cy="12" rx="9.5" ry="3.8" transform="rotate(120 12 12)"/></svg>',
    color: '#61dafb',
  },
  'react-router': {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.5 18h7M8 16l8-8"/></svg>',
    color: '#f44250',
  },
  'react-native': {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/><ellipse cx="12" cy="12" rx="9.5" ry="3.8"/><ellipse cx="12" cy="12" rx="9.5" ry="3.8" transform="rotate(60 12 12)"/><ellipse cx="12" cy="12" rx="9.5" ry="3.8" transform="rotate(120 12 12)"/></svg>',
    color: '#61dafb',
  },
  vue: {
    svg: '<svg viewBox="0 0 24 24" fill="none"><path d="M2 4h4l6 10.4L18 4h4L12 21 2 4z" fill="#41b883"/><path d="M6 4h3.7L12 8l2.3-4H18l-6 10.4L6 4z" fill="#35495e"/></svg>',
  },
  nuxt: {
    svg: '<svg viewBox="0 0 24 24" fill="none"><path d="M13.6 19h6.9L14.8 8.4a1.2 1.2 0 0 0-2.1 0L9.9 13.3 7.2 8.9a1.2 1.2 0 0 0-2 0L1.5 19h6.2" stroke="#00dc82" stroke-width="2" stroke-linejoin="round"/></svg>',
  },
  svelte: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16.5 4.5a4 4 0 0 0-5.4-.8L6.8 6.4a4 4 0 0 0-1.1 5.3c.3.5.7.9 1.1 1.2l5 3a2 2 0 0 1-2.1 3.3l-2.3-1.4"/><path d="M7.5 19.5a4 4 0 0 0 5.4.8l4.3-2.7a4 4 0 0 0 1.1-5.3c-.3-.5-.7-.9-1.1-1.2l-5-3a2 2 0 0 1 2.1-3.3l2.3 1.4"/></svg>',
    color: '#ff3e00',
  },
  sveltekit: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16.5 4.5a4 4 0 0 0-5.4-.8L6.8 6.4a4 4 0 0 0-1.1 5.3c.3.5.7.9 1.1 1.2l5 3a2 2 0 0 1-2.1 3.3l-2.3-1.4"/><path d="M7.5 19.5a4 4 0 0 0 5.4.8l4.3-2.7a4 4 0 0 0 1.1-5.3c-.3-.5-.7-.9-1.1-1.2l-5-3a2 2 0 0 1 2.1-3.3l2.3 1.4"/></svg>',
    color: '#ff3e00',
  },
  angular: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="M12 2.5L3.5 5.6l1.3 11L12 21.5l7.2-4.9 1.3-11L12 2.5z"/><path d="M8.6 15.5L12 7.5l3.4 8M9.9 13h4.2"/></svg>',
    color: '#dd0031',
  },
  astro: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l6.5 14-3.8-1.3L12 19l-2.7-3.3L5.5 17 12 3z"/><path d="M9.7 12.2h4.6"/></svg>',
    color: '#ff5d01',
  },
  remix: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 20V5h7a4 4 0 0 1 0 8H6"/><path d="M13 13l5 7"/></svg>',
    color: '#3992ff',
  },
  solid: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="M4 9l8-4 8 4-8 4-8-4z"/><path d="M4 15l8 4 8-4"/></svg>',
    color: '#4f88c6',
  },
  solidstart: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="M4 9l8-4 8 4-8 4-8-4z"/><path d="M4 15l8 4 8-4"/></svg>',
    color: '#4f88c6',
  },
  // Styling & build tools
  tailwindcss: {
    svg: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 6.5c-2.67 0-4.33 1.33-5 4 1-1.33 2.17-1.83 3.5-1.5.76.19 1.31.74 1.91 1.35.98 1 2.09 2.15 4.59 2.15 2.67 0 4.33-1.33 5-4-1 1.33-2.17 1.83-3.5 1.5-.76-.19-1.3-.74-1.91-1.35C15.61 7.65 14.5 6.5 12 6.5zM7 12.5c-2.67 0-4.33 1.33-5 4 1-1.33 2.17-1.83 3.5-1.5.76.19 1.31.74 1.91 1.35.98 1 2.09 2.15 4.59 2.15 2.67 0 4.33-1.33 5-4-1 1.33-2.17 1.83-3.5 1.5-.76-.19-1.3-.74-1.91-1.35C10.61 13.65 9.5 12.5 7 12.5z"/></svg>',
    color: '#38bdf8',
  },
  vite: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="M3.5 5.5L12 20.5 20.5 5.5 12 8.2 3.5 5.5z"/><path d="M13 3.5l-2.5 6.5h3.5l-2.5 5.5" stroke="#ffd02f" stroke-linecap="round"/></svg>',
    color: '#a855f7',
  },
  esbuild: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2.5L4.5 13h7l-1 8.5L19.5 11h-7l.5-8.5z"/></svg>',
    color: '#ffcf00',
  },
  webpack: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 2.5l8.2 4.7v9.6L12 21.5l-8.2-4.7V7.2L12 2.5z"/><path d="M12 7l4.3 2.5v5L12 17l-4.3-2.5v-5L12 7z"/></svg>',
    color: '#8dd6f9',
  },
  turborepo: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 3a9 9 0 0 1 9 9M12 21a9 9 0 0 1-9-9"/></svg>',
    color: '#ef4444',
  },
  // Testing
  vitest: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="M3.5 6l8.5 14.5L20.5 6l-5 1.5L12 4.5 8.5 7.5 3.5 6z"/></svg>',
    color: '#729b1b',
  },
  jest: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3h6l-1 6.5a5 5 0 0 1 4 4.9c0 3.2-2.7 6.1-6 6.1s-6-2.9-6-6.1a5 5 0 0 1 4-4.9L9 3z"/></svg>',
    color: '#c21325',
  },
  playwright: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5c2.5 1 5.5 1 8 0s5.5-1 8 0v5.5c0 5.5-3.8 9-8 10-4.2-1-8-4.5-8-10V5.5z"/><circle cx="9.2" cy="10.5" r="1" fill="currentColor" stroke="none"/><circle cx="14.8" cy="10.5" r="1" fill="currentColor" stroke="none"/><path d="M9 14.5c1.5 1.3 4.5 1.3 6 0"/></svg>',
    color: '#45ba4b',
  },
  pytest: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 5v14M10 5v14M14 5v14M18 5v10"/><path d="M4 9h16"/></svg>',
    color: '#0a9edc',
  },
  // Backend JS/TS
  express: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 17V7h6M4 12h5M13 10l6 7M19 10l-6 7"/></svg>',
    color: '#a1a1aa',
  },
  fastify: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h12M13 6l6 6-6 6"/><path d="M6 7h5M6 17h4"/></svg>',
    color: '#e5e7eb',
  },
  nestjs: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5c-4.5 0-8 3.2-8 7.6 0 4.8 3.5 9.4 8 9.4s8-4.6 8-9.4c0-4.4-3.5-7.6-8-7.6z"/><path d="M8.5 12c1.2-2.2 5.8-2.2 7 0"/><circle cx="9.5" cy="9.5" r=".9" fill="currentColor" stroke="none"/><circle cx="14.5" cy="9.5" r=".9" fill="currentColor" stroke="none"/></svg>',
    color: '#e0234e',
  },
  hono: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12.5 3c1.5 3.5 5.5 5.6 5.5 10a6 6 0 0 1-12 0c0-2.5 1.3-4.6 3-6.2.1 2.2 1.2 3.3 2.5 3.5-.3-2.5.1-5 1-7.3z"/></svg>',
    color: '#f97316',
  },
  graphql: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><polygon points="12,3 20,7.5 20,16.5 12,21 4,16.5 4,7.5"/><polygon points="12,3 20,16.5 4,16.5"/></svg>',
    color: '#e535ab',
  },
  // Python
  fastapi: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M13 6.5l-4.5 6h3.5l-1 5 4.5-6H12l1-5z" fill="currentColor" stroke="none"/></svg>',
    color: '#009688',
  },
  flask: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3h6M10 3v5.5l-5 9.2A1.8 1.8 0 0 0 6.6 20h10.8a1.8 1.8 0 0 0 1.6-2.3l-5-9.2V3"/><path d="M7.5 15h9"/></svg>',
    color: '#d4d4d8',
  },
  django: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4v11.5a3 3 0 0 1-3 3 2.5 2.5 0 0 1-2.5-2.5 2.5 2.5 0 0 1 2.5-2.5H11"/><path d="M16 9v7.5a3.5 3.5 0 0 1-2 3.2"/><circle cx="16" cy="5.5" r="1" fill="currentColor" stroke="none"/></svg>',
    color: '#44b78b',
  },
  // Rust
  axum: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><path d="M12 4v3M12 17v3M4 12h3M17 12h3M6.3 6.3l2.1 2.1M15.6 15.6l2.1 2.1M17.7 6.3l-2.1 2.1M8.4 15.6l-2.1 2.1"/></svg>',
    color: '#f97316',
  },
  actix: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><path d="M12 4v3M12 17v3M4 12h3M17 12h3M6.3 6.3l2.1 2.1M15.6 15.6l2.1 2.1M17.7 6.3l-2.1 2.1M8.4 15.6l-2.1 2.1"/></svg>',
    color: '#f97316',
  },
  rocket: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3c3.5 2 5 6 5 10l-5 5-5-5c0-4 1.5-8 5-10z"/><circle cx="12" cy="10" r="1.5"/></svg>',
    color: '#fb7185',
  },
  tokio: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2.5L4.5 13h7l-1 8.5L19.5 11h-7l.5-8.5z"/></svg>',
    color: '#e2e8f0',
  },
  // ORMs / DB
  prisma: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="M12 3L4.5 17.5 12 21l7.5-3.5L12 3z"/><path d="M12 3v18"/></svg>',
    color: '#5a67d8',
  },
  drizzle: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M7 14l2.5-4.5M12 16l3.5-6.5M16.5 13l1.5-3"/></svg>',
    color: '#c5f74f',
  },
  // Desktop / mobile
  electron: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/><ellipse cx="12" cy="12" rx="9" ry="4" transform="rotate(35 12 12)"/><ellipse cx="12" cy="12" rx="9" ry="4" transform="rotate(-35 12 12)"/></svg>',
    color: '#9feaf9',
  },
  tauri: {
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8.5 15.5a5 5 0 1 1 6.5-6.5"/><path d="M15.5 8.5a5 5 0 1 1-6.5 6.5"/></svg>',
    color: '#24c8db',
  },
};

function getFallbackSvg(kind: DetectedFramework['kind']): IconSpec {
  switch (kind) {
    case 'frontend':
    case 'fullstack':
      return {
        svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/></svg>',
        color: '#7dd3fc',
      };
    case 'backend':
      return {
        svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="7" rx="1.5"/><rect x="3" y="13" width="18" height="7" rx="1.5"/><circle cx="7" cy="7.5" r="1" fill="currentColor" stroke="none"/><circle cx="7" cy="16.5" r="1" fill="currentColor" stroke="none"/></svg>',
        color: '#86efac',
      };
    case 'orm':
      return {
        svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.66 3.58 3 8 3s8-1.34 8-3V6"/><path d="M4 12v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6"/></svg>',
        color: '#fcd34d',
      };
    case 'styling':
      return {
        svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.8H20l-4.9 3.6 1.9 5.8L12 14.6l-5 3.6 1.9-5.8L4 8.8h6.1L12 3z"/></svg>',
        color: '#67e8f9',
      };
    case 'testing':
      return {
        svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3h6M10 3v5l-5 9.5A1.7 1.7 0 0 0 6.5 20h11a1.7 1.7 0 0 0 1.5-2.5L14 8V3"/></svg>',
        color: '#c084fc',
      };
    case 'buildTool':
      return {
        svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-2.4 2.6-2.6z"/></svg>',
        color: '#f59e0b',
      };
    case 'mobile':
      return {
        svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2.5" width="12" height="19" rx="2"/><circle cx="12" cy="18" r="0.8" fill="currentColor" stroke="none"/></svg>',
        color: '#a78bfa',
      };
    default:
      return {
        svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.5l8.2 4.7v9.6L12 21.5l-8.2-4.7V7.2L12 2.5z"/></svg>',
        color: '#a1a1aa',
      };
  }
}

export function createFrameworkIcon(fw: DetectedFramework, size = 14): HTMLElement {
  const wrap = document.createElement('span');
  wrap.className = `stack-icon kind-${fw.kind}`;
  const spec = FRAMEWORK_ICONS[fw.id] ?? getFallbackSvg(fw.kind);
  wrap.innerHTML = spec.svg;
  const svg = wrap.firstElementChild as SVGElement | null;
  if (svg) {
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('aria-hidden', 'true');
  }
  if (spec.color) {
    wrap.style.color = spec.color;
  }
  return wrap;
}
