import { basicSetup } from 'codemirror';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { rust } from '@codemirror/lang-rust';
import { oneDark } from '@codemirror/theme-one-dark';
import type { ScreenRect } from './canvas';
import type { FileContentPayload, LiveEditPayload } from './types';

export interface EditorPortalCallbacks {
  onEdit: (relativePath: string, content: string) => void;
  onSave: (relativePath: string) => void;
  onOpenInTab: (relativePath: string) => void;
  onTrace: (relativePath: string) => void;
  onClose: (relativePath: string) => void;
}

interface ActiveEditor {
  relativePath: string;
  el: HTMLElement;
  badgeEl: HTMLElement;
  dirtyDotEl: HTMLElement;
  view: EditorView;
  suppressEmit: boolean;
  isDirty: boolean;
  debounceTimer: number | null;
  focusTimer: number | null;
  badgeTimer: number | null;
  pendingDoc: string | null;
}

const darkCardTheme = EditorView.theme(
  {
    '&': {
      height: '100%',
      backgroundColor: '#141415',
      color: '#c4c4cc',
      fontSize: '13.5px',
    },
    '.cm-scroller': {
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      lineHeight: '1.55',
    },
    '.cm-content': {
      padding: '14px 0',
    },
    '.cm-gutters': {
      backgroundColor: '#141415',
      color: '#7e7e88',
      borderRight: '1px solid #22222a',
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(255, 255, 255, 0.03)',
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'rgba(255, 255, 255, 0.04)',
      color: '#a1a1aa',
    },
  },
  { dark: true }
);

const lightCardTheme = EditorView.theme(
  {
    '&': {
      height: '100%',
      backgroundColor: '#ffffff',
      color: '#18181b',
      fontSize: '13.5px',
    },
    '.cm-scroller': {
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      lineHeight: '1.55',
    },
    '.cm-content': {
      padding: '14px 0',
    },
    '.cm-gutters': {
      backgroundColor: '#f4f4f5',
      color: '#71717a',
      borderRight: '1px solid #e4e4e7',
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(24, 24, 27, 0.04)',
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'rgba(24, 24, 27, 0.06)',
      color: '#3f3f46',
    },
  },
  { dark: false }
);

/**
 * Expands the clicked code card itself into a screen-fitting live CodeMirror 6 editor.
 */
export class EditorPortal {
  private active: ActiveEditor | null = null;
  private pendingOriginRect: ScreenRect | null = null;
  private previousFocus: HTMLElement | null = null;
  private themeCompartment = new Compartment();
  private themeMode: 'dark' | 'light' = 'dark';

  constructor(
    private readonly container: HTMLElement,
    private readonly callbacks: EditorPortalCallbacks
  ) {}

  public setTheme(mode: 'dark' | 'light'): void {
    this.themeMode = mode;
    if (this.active) {
      this.active.view.dispatch({
        effects: this.themeCompartment.reconfigure(
          mode === 'light' ? [lightCardTheme] : [oneDark, darkCardTheme]
        ),
      });
    }
  }

  public setNextOriginRect(rect: ScreenRect): void {
    this.pendingOriginRect = rect;
  }

  public isOpen(): boolean {
    return this.active !== null;
  }

  public openExpanded(payload: FileContentPayload): void {
    if (this.active && this.active.relativePath === payload.relativePath) {
      this.applyExternalContent(this.active, payload.content);
      return;
    }

    // Flush any pending debounced edits from the previous file before replacing it
    this.flushPendingEdit();
    if (!this.active && document.activeElement instanceof HTMLElement) {
      this.previousFocus = document.activeElement;
    }
    this.destroyActive();

    const origin = this.pendingOriginRect;
    this.pendingOriginRect = null;

    const el = document.createElement('div');
    el.className = 'expanded-node-editor';
    // Prevent Escape inside Quick View from bubbling to window and clearing the selected node
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      }
    });

    const header = document.createElement('div');
    header.className = 'fe-header';

    const leftMeta = document.createElement('div');
    leftMeta.className = 'fe-left';

    const backBtn = document.createElement('button');
    backBtn.className = 'fe-back-btn';
    backBtn.textContent = '← Canvas';
    backBtn.title = 'Return to canvas (Esc)';
    backBtn.addEventListener('click', () => this.close());
    leftMeta.appendChild(backBtn);

    const badgeEl = document.createElement('span');
    badgeEl.className = 'fe-badge hidden';
    leftMeta.appendChild(badgeEl);

    const title = document.createElement('span');
    title.className = 'fe-title';
    const dirtyDotEl = document.createElement('span');
    dirtyDotEl.className = 'fe-dirty hidden';
    dirtyDotEl.textContent = '●';
    dirtyDotEl.title = 'Unsaved changes (kept safely open in VS Code buffer)';
    const titleText = document.createElement('span');
    titleText.textContent = payload.relativePath.split('/').pop() ?? payload.relativePath;
    title.append(dirtyDotEl, titleText);
    title.title = payload.relativePath;

    const actions = document.createElement('div');
    actions.className = 'fe-actions';

    const traceBtn = document.createElement('button');
    traceBtn.className = 'fe-trace-btn';
    traceBtn.textContent = 'Trace ↗';
    traceBtn.title = 'Trace full-stack request flow from this file';
    traceBtn.addEventListener('click', () => {
      this.flushPendingEdit();
      this.callbacks.onTrace(payload.relativePath);
    });

    const saveBtn = document.createElement('button');
    saveBtn.textContent = 'Save';
    saveBtn.title = 'Save file (Cmd/Ctrl+S)';
    saveBtn.addEventListener('click', () => {
      this.flushPendingEdit();
      this.callbacks.onSave(payload.relativePath);
    });

    const tabBtn = document.createElement('button');
    tabBtn.textContent = 'Tab ↗';
    tabBtn.title = 'Open in VS Code tab';
    tabBtn.addEventListener('click', () => {
      this.flushPendingEdit();
      this.callbacks.onOpenInTab(payload.relativePath);
    });

    const closeBtn = document.createElement('button');
    closeBtn.textContent = '×';
    closeBtn.title = 'Close editor (Esc)';
    closeBtn.addEventListener('click', () => this.close());

    actions.append(traceBtn, saveBtn, tabBtn, closeBtn);
    header.append(leftMeta, title, actions);

    const body = document.createElement('div');
    body.className = 'fe-body';

    el.append(header, body);
    this.container.appendChild(el);
    this.container.classList.add('portal-open');

    const editorRef: Partial<ActiveEditor> = {
      relativePath: payload.relativePath,
      el,
      badgeEl,
      dirtyDotEl,
      suppressEmit: false,
      isDirty: false,
      debounceTimer: null,
      focusTimer: null,
      badgeTimer: null,
      pendingDoc: null,
    };

    const view = new EditorView({
      state: EditorState.create({
        doc: payload.content,
        extensions: [
          basicSetup,
          this.themeCompartment.of(
            this.themeMode === 'light' ? [lightCardTheme] : [oneDark, darkCardTheme]
          ),
          languageExtension(payload.relativePath),
          keymap.of([
            {
              key: 'Mod-s',
              run: () => {
                this.flushPendingEdit();
                this.callbacks.onSave(payload.relativePath);
                return true;
              },
            },
            {
              key: 'Escape',
              run: () => {
                this.close();
                return true;
              },
            },
          ]),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged || editorRef.suppressEmit) {
              return;
            }
            editorRef.isDirty = true;
            dirtyDotEl.classList.remove('hidden');
            const nextDoc = update.state.doc.toString();
            editorRef.pendingDoc = nextDoc;
            if (editorRef.debounceTimer !== null) {
              window.clearTimeout(editorRef.debounceTimer);
            }
            editorRef.debounceTimer = window.setTimeout(() => {
              editorRef.debounceTimer = null;
              editorRef.pendingDoc = null;
              this.callbacks.onEdit(payload.relativePath, nextDoc);
            }, 180);
          }),
        ],
      }),
      parent: body,
    });

    editorRef.view = view;
    this.active = editorRef as ActiveEditor;

    if (origin) {
      const targetRect = el.getBoundingClientRect();
      const scaleX = Math.max(0.2, origin.width / Math.max(1, targetRect.width));
      const scaleY = Math.max(0.2, origin.height / Math.max(1, targetRect.height));
      const dx = origin.left + origin.width / 2 - (targetRect.left + targetRect.width / 2);
      const dy = origin.top + origin.height / 2 - (targetRect.top + targetRect.height / 2);

      el.style.transition = 'none';
      el.style.opacity = '0.65';
      el.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${scaleX}, ${scaleY})`;

      requestAnimationFrame(() => {
        el.style.transition =
          'transform 260ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease-out';
        el.style.opacity = '1';
        el.style.transform = 'translate3d(0, 0, 0) scale(1, 1)';
      });
    } else {
      el.style.opacity = '1';
      el.style.transform = 'translate3d(0, 0, 0) scale(1, 1)';
    }

    editorRef.focusTimer = window.setTimeout(() => {
      editorRef.focusTimer = null;
      if (this.active === editorRef) {
        view.focus();
      }
    }, 180);
  }

  private showBadge(editor: ActiveEditor, text: string, durationMs: number): void {
    if (editor.badgeTimer !== null) {
      window.clearTimeout(editor.badgeTimer);
      editor.badgeTimer = null;
    }
    editor.badgeEl.textContent = text;
    editor.badgeEl.classList.remove('hidden');
    editor.badgeTimer = window.setTimeout(() => {
      editor.badgeTimer = null;
      if (this.active === editor) {
        editor.badgeEl.classList.add('hidden');
      }
    }, durationMs);
  }

  public applyLiveEdit(payload: LiveEditPayload): void {
    if (!this.active || this.active.relativePath !== payload.relativePath) {
      return;
    }
    // Cancel any stale pending debounced emit so we never overwrite newer external content
    if (this.active.debounceTimer !== null) {
      window.clearTimeout(this.active.debounceTimer);
      this.active.debounceTimer = null;
    }
    this.active.pendingDoc = null;
    this.applyExternalContent(this.active, payload.content);
    const label =
      payload.source === 'disk'
        ? `AI +${payload.addedLines} -${payload.removedLines}`
        : `LIVE +${payload.addedLines} -${payload.removedLines}`;
    this.showBadge(this.active, label, 3500);
  }

  public markSaved(relativePath: string): void {
    if (!this.active || this.active.relativePath !== relativePath) {
      return;
    }
    this.active.isDirty = false;
    this.active.dirtyDotEl.classList.add('hidden');
    this.showBadge(this.active, 'Saved', 1800);
  }

  public flushPendingEdit(): void {
    if (!this.active) {
      return;
    }
    if (this.active.debounceTimer !== null) {
      window.clearTimeout(this.active.debounceTimer);
      this.active.debounceTimer = null;
    }
    if (this.active.pendingDoc !== null) {
      const doc = this.active.pendingDoc;
      const rel = this.active.relativePath;
      this.active.pendingDoc = null;
      this.callbacks.onEdit(rel, doc);
    }
  }

  public close(): void {
    if (!this.active) {
      return;
    }
    this.flushPendingEdit();
    const closingPath = this.active.relativePath;
    const prev = this.previousFocus;
    this.previousFocus = null;
    this.destroyActive();
    if (prev && prev.isConnected) {
      prev.focus();
    }
    this.callbacks.onClose(closingPath);
  }

  private destroyActive(): void {
    if (!this.active) {
      return;
    }
    if (this.active.debounceTimer !== null) {
      window.clearTimeout(this.active.debounceTimer);
      this.active.debounceTimer = null;
    }
    if (this.active.focusTimer !== null) {
      window.clearTimeout(this.active.focusTimer);
      this.active.focusTimer = null;
    }
    if (this.active.badgeTimer !== null) {
      window.clearTimeout(this.active.badgeTimer);
      this.active.badgeTimer = null;
    }
    this.active.view.destroy();
    this.active.el.remove();
    this.active = null;
    this.container.classList.remove('portal-open');
  }

  private applyExternalContent(editor: ActiveEditor, nextContent: string): void {
    const current = editor.view.state.doc.toString();
    if (current === nextContent) {
      return;
    }
    const minLen = Math.min(current.length, nextContent.length);
    let start = 0;
    while (start < minLen && current.charCodeAt(start) === nextContent.charCodeAt(start)) {
      start++;
    }
    let oldEnd = current.length;
    let newEnd = nextContent.length;
    while (
      oldEnd > start &&
      newEnd > start &&
      current.charCodeAt(oldEnd - 1) === nextContent.charCodeAt(newEnd - 1)
    ) {
      oldEnd--;
      newEnd--;
    }
    editor.suppressEmit = true;
    try {
      editor.view.dispatch({
        changes: { from: start, to: oldEnd, insert: nextContent.slice(start, newEnd) },
      });
    } finally {
      editor.suppressEmit = false;
    }
  }
}

function languageExtension(relativePath: string): Extension {
  const lower = relativePath.toLowerCase();
  if (lower.endsWith('.ts') || lower.endsWith('.tsx') || lower.endsWith('.mts') || lower.endsWith('.cts')) {
    return javascript({ typescript: true, jsx: lower.endsWith('.tsx') });
  }
  if (lower.endsWith('.js') || lower.endsWith('.jsx') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return javascript({ typescript: false, jsx: lower.endsWith('.jsx') });
  }
  if (lower.endsWith('.py') || lower.endsWith('.pyi')) {
    return python();
  }
  if (lower.endsWith('.rs')) {
    return rust();
  }
  return [];
}
