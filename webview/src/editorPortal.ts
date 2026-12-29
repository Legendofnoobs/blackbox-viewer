import { basicSetup } from 'codemirror';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { rust } from '@codemirror/lang-rust';
import { oneDark } from '@codemirror/theme-one-dark';
import type { FileContentPayload, LiveEditPayload } from './types';

export interface EditorPortalCallbacks {
  onEdit: (relativePath: string, content: string) => void;
  onSave: (relativePath: string) => void;
  onOpenInTab: (relativePath: string) => void;
  onTrace: (relativePath: string) => void;
}

interface FloatingEditor {
  relativePath: string;
  el: HTMLElement;
  badgeEl: HTMLElement;
  view: EditorView;
  suppressEmit: boolean;
  debounceTimer: number | null;
  lastUsed: number;
}

const MAX_EDITORS = 3;

export class EditorPortal {
  private editors = new Map<string, FloatingEditor>();
  private zIndexCounter = 30;

  constructor(
    private readonly container: HTMLElement,
    private readonly callbacks: EditorPortalCallbacks
  ) {}

  public openOrFocus(payload: FileContentPayload): void {
    const existing = this.editors.get(payload.relativePath);
    if (existing) {
      this.focusEditor(existing);
      this.applyExternalContent(existing, payload.content);
      return;
    }

    if (this.editors.size >= MAX_EDITORS) {
      let oldest: FloatingEditor | null = null;
      for (const ed of this.editors.values()) {
        if (!oldest || ed.lastUsed < oldest.lastUsed) {
          oldest = ed;
        }
      }
      if (oldest) {
        this.close(oldest.relativePath);
      }
    }

    const el = document.createElement('div');
    el.className = 'floating-editor';
    const offset = this.editors.size * 28;
    el.style.right = `${20 + offset}px`;
    el.style.bottom = `${20 + offset}px`;
    el.style.zIndex = String(++this.zIndexCounter);

    const header = document.createElement('div');
    header.className = 'fe-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'fe-title-wrap';

    const title = document.createElement('span');
    title.className = 'fe-title';
    title.textContent = payload.relativePath;
    titleWrap.appendChild(title);

    const badgeEl = document.createElement('span');
    badgeEl.className = 'fe-badge hidden';
    titleWrap.appendChild(badgeEl);

    const actions = document.createElement('div');
    actions.className = 'fe-actions';

    const traceBtn = document.createElement('button');
    traceBtn.className = 'fe-trace-btn';
    traceBtn.textContent = 'Trace ↗';
    traceBtn.title = 'Trace full-stack request flow from this file';
    traceBtn.addEventListener('click', () => this.callbacks.onTrace(payload.relativePath));

    const saveBtn = document.createElement('button');
    saveBtn.textContent = 'Save';
    saveBtn.title = 'Save file (Cmd/Ctrl+S)';
    saveBtn.addEventListener('click', () => this.callbacks.onSave(payload.relativePath));

    const tabBtn = document.createElement('button');
    tabBtn.textContent = 'Tab ↗';
    tabBtn.title = 'Open in VS Code tab';
    tabBtn.addEventListener('click', () => this.callbacks.onOpenInTab(payload.relativePath));

    const closeBtn = document.createElement('button');
    closeBtn.textContent = '×';
    closeBtn.title = 'Close inline editor';
    closeBtn.addEventListener('click', () => this.close(payload.relativePath));

    actions.append(traceBtn, saveBtn, tabBtn, closeBtn);
    header.append(titleWrap, actions);

    const body = document.createElement('div');
    body.className = 'fe-body';

    el.append(header, body);
    this.container.appendChild(el);

    const editorRef: Partial<FloatingEditor> = {
      relativePath: payload.relativePath,
      el,
      badgeEl,
      suppressEmit: false,
      debounceTimer: null,
      lastUsed: Date.now(),
    };

    const view = new EditorView({
      state: EditorState.create({
        doc: payload.content,
        extensions: [
          basicSetup,
          oneDark,
          languageExtension(payload.relativePath),
          keymap.of([
            {
              key: 'Mod-s',
              run: () => {
                this.callbacks.onSave(payload.relativePath);
                return true;
              },
            },
          ]),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged || editorRef.suppressEmit) {
              return;
            }
            if (editorRef.debounceTimer !== null) {
              window.clearTimeout(editorRef.debounceTimer);
            }
            const nextDoc = update.state.doc.toString();
            editorRef.debounceTimer = window.setTimeout(() => {
              this.callbacks.onEdit(payload.relativePath, nextDoc);
            }, 180);
          }),
        ],
      }),
      parent: body,
    });

    editorRef.view = view;
    const editor = editorRef as FloatingEditor;
    this.editors.set(payload.relativePath, editor);

    el.addEventListener('mousedown', () => this.focusEditor(editor));
    this.enableDragging(el, header);
  }

  public applyLiveEdit(payload: LiveEditPayload): void {
    const editor = this.editors.get(payload.relativePath);
    if (!editor) {
      return;
    }
    this.applyExternalContent(editor, payload.content);
    editor.badgeEl.textContent =
      payload.source === 'disk'
        ? `AI +${payload.addedLines} -${payload.removedLines}`
        : `LIVE +${payload.addedLines} -${payload.removedLines}`;
    editor.badgeEl.classList.remove('hidden');
    window.setTimeout(() => {
      editor.badgeEl.classList.add('hidden');
    }, 3500);
  }

  public close(relativePath: string): void {
    const editor = this.editors.get(relativePath);
    if (!editor) {
      return;
    }
    if (editor.debounceTimer !== null) {
      window.clearTimeout(editor.debounceTimer);
    }
    editor.view.destroy();
    editor.el.remove();
    this.editors.delete(relativePath);
  }

  private focusEditor(editor: FloatingEditor): void {
    editor.lastUsed = Date.now();
    editor.el.style.zIndex = String(++this.zIndexCounter);
  }

  private applyExternalContent(editor: FloatingEditor, nextContent: string): void {
    const current = editor.view.state.doc.toString();
    if (current === nextContent) {
      return;
    }
    editor.suppressEmit = true;
    try {
      const sel = editor.view.state.selection.main;
      const clampedAnchor = Math.min(sel.anchor, nextContent.length);
      const clampedHead = Math.min(sel.head, nextContent.length);
      editor.view.dispatch({
        changes: { from: 0, to: current.length, insert: nextContent },
        selection: { anchor: clampedAnchor, head: clampedHead },
      });
    } finally {
      editor.suppressEmit = false;
    }
  }

  private enableDragging(el: HTMLElement, handle: HTMLElement): void {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    handle.addEventListener('mousedown', (e) => {
      if ((e.target as HTMLElement).tagName === 'BUTTON') {
        return;
      }
      dragging = true;
      const rect = el.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      el.style.left = `${origLeft}px`;
      el.style.top = `${origTop}px`;
      el.style.right = 'auto';
      el.style.bottom = 'auto';
      e.preventDefault();
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) {
        return;
      }
      el.style.left = `${origLeft + (e.clientX - startX)}px`;
      el.style.top = `${Math.max(64, origTop + (e.clientY - startY))}px`;
    });

    window.addEventListener('mouseup', () => {
      dragging = false;
    });
  }
}

function languageExtension(relativePath: string): Extension {
  const lower = relativePath.toLowerCase();
  if (lower.endsWith('.ts') || lower.endsWith('.tsx')) {
    return javascript({ typescript: true, jsx: lower.endsWith('.tsx') });
  }
  if (lower.endsWith('.js') || lower.endsWith('.jsx') || lower.endsWith('.mjs')) {
    return javascript({ typescript: false, jsx: lower.endsWith('.jsx') });
  }
  if (lower.endsWith('.py')) {
    return python();
  }
  if (lower.endsWith('.rs')) {
    return rust();
  }
  return [];
}
