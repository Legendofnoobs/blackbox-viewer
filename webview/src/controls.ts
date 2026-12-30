export interface SelectOption {
  value: string;
  label: string;
}

const CHEVRON_SVG = `<svg class="bb-select-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const CHECK_SVG = `<svg class="bb-select-check" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2.5 6.2L4.9 8.6L9.5 3.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

let openSelectCloseFn: (() => void) | null = null;
let globalListenersAttached = false;

function ensureGlobalListeners(): void {
  if (globalListenersAttached) return;
  globalListenersAttached = true;
  document.addEventListener('pointerdown', (e) => {
    if (!openSelectCloseFn) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('.bb-select') || target?.closest('.bb-select-menu')) return;
    openSelectCloseFn();
  }, true);
  window.addEventListener('resize', () => openSelectCloseFn?.());
  document.addEventListener('scroll', (e) => {
    if (!openSelectCloseFn) return;
    const target = e.target as HTMLElement | null;
    if (target?.classList?.contains('bb-select-menu')) return;
    openSelectCloseFn();
  }, true);
}

export class CustomSelect {
  readonly el: HTMLDivElement;
  private readonly trigger: HTMLButtonElement;
  private readonly labelEl: HTMLSpanElement;
  private readonly menu: HTMLDivElement;
  private options: SelectOption[] = [];
  private _value = '';
  private _disabled = false;
  private activeIdx = -1;
  private isOpen = false;
  private listeners = new Set<(value: string) => void>();
  private optionEls: HTMLButtonElement[] = [];

  constructor(opts: {
    id?: string;
    className?: string;
    ariaLabel?: string;
    title?: string;
    options?: SelectOption[];
    value?: string;
    mount?: HTMLElement | null;
  } = {}) {
    ensureGlobalListeners();

    this.el = document.createElement('div');
    this.el.className = opts.className ? `bb-select ${opts.className}` : 'bb-select';
    if (opts.id) this.el.id = opts.id;
    if (opts.title) this.el.title = opts.title;

    this.trigger = document.createElement('button');
    this.trigger.type = 'button';
    this.trigger.className = 'bb-select-trigger';
    this.trigger.setAttribute('aria-haspopup', 'listbox');
    this.trigger.setAttribute('aria-expanded', 'false');
    if (opts.ariaLabel) this.trigger.setAttribute('aria-label', opts.ariaLabel);

    this.labelEl = document.createElement('span');
    this.labelEl.className = 'bb-select-label';
    this.trigger.appendChild(this.labelEl);
    this.trigger.insertAdjacentHTML('beforeend', CHEVRON_SVG);

    this.menu = document.createElement('div');
    this.menu.className = 'bb-select-menu hidden';
    this.menu.setAttribute('role', 'listbox');
    if (opts.ariaLabel) this.menu.setAttribute('aria-label', opts.ariaLabel);

    this.el.appendChild(this.trigger);

    if (opts.options) this.setOptions(opts.options);
    if (opts.value !== undefined) this.setValue(opts.value, true);

    this.trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this._disabled) return;
      this.toggle();
    });

    this.trigger.addEventListener('keydown', (e) => this.handleKeyDown(e));
    this.menu.addEventListener('keydown', (e) => this.handleKeyDown(e));

    if (opts.mount) {
      opts.mount.replaceWith(this.el);
    }
  }

  get value(): string {
    return this._value;
  }

  set value(v: string) {
    this.setValue(v, true);
  }

  get disabled(): boolean {
    return this._disabled;
  }

  set disabled(d: boolean) {
    this._disabled = d;
    this.trigger.disabled = d;
    if (d) this.close();
  }

  setOptions(options: SelectOption[]): void {
    this.options = options;
    this.menu.innerHTML = '';
    this.optionEls = [];

    options.forEach((opt, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bb-select-option';
      btn.setAttribute('role', 'option');
      btn.dataset.value = opt.value;
      btn.innerHTML = `<span class="bb-select-option-label"></span>${CHECK_SVG}`;
      (btn.firstElementChild as HTMLSpanElement).textContent = opt.label;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.selectIndex(idx);
      });
      btn.addEventListener('pointerenter', () => {
        this.setActiveIndex(idx);
      });
      this.menu.appendChild(btn);
      this.optionEls.push(btn);
    });

    if (this.options.length > 0 && !this.options.some((o) => o.value === this._value)) {
      this._value = this.options[0].value;
    }
    this.syncDisplay();
  }

  setValue(value: string, silent = false): void {
    const changed = this._value !== value;
    this._value = value;
    this.syncDisplay();
    if (!silent && changed) {
      this.emitChange();
    }
  }

  onChange(fn: (value: string) => void): this {
    this.listeners.add(fn);
    return this;
  }

  focus(): void {
    this.trigger.focus();
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  open(): void {
    if (this.isOpen || this._disabled || this.options.length === 0) return;
    if (openSelectCloseFn && openSelectCloseFn !== this.closeBound) {
      openSelectCloseFn();
    }
    this.isOpen = true;
    openSelectCloseFn = this.closeBound;

    document.body.appendChild(this.menu);
    this.menu.classList.remove('hidden');
    this.trigger.setAttribute('aria-expanded', 'true');
    this.el.classList.add('open');

    const selectedIdx = this.options.findIndex((o) => o.value === this._value);
    this.setActiveIndex(selectedIdx >= 0 ? selectedIdx : 0);
    this.positionMenu();
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    if (openSelectCloseFn === this.closeBound) {
      openSelectCloseFn = null;
    }
    this.menu.classList.add('hidden');
    this.menu.remove();
    this.trigger.setAttribute('aria-expanded', 'false');
    this.el.classList.remove('open');
  }

  private readonly closeBound = () => this.close();

  private positionMenu(): void {
    const rect = this.trigger.getBoundingClientRect();
    const gap = 4;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    this.menu.style.minWidth = `${Math.max(rect.width, 130)}px`;
    this.menu.style.maxHeight = `${Math.min(280, Math.max(120, vh - 24))}px`;

    // Measure after appending
    const menuRect = this.menu.getBoundingClientRect();
    let left = rect.left;
    if (left + menuRect.width > vw - 8) {
      left = Math.max(8, rect.right - menuRect.width);
    }
    let top = rect.bottom + gap;
    if (top + menuRect.height > vh - 8 && rect.top - menuRect.height - gap > 8) {
      top = rect.top - menuRect.height - gap;
    }

    this.menu.style.left = `${Math.round(left)}px`;
    this.menu.style.top = `${Math.round(top)}px`;
  }

  private setActiveIndex(idx: number): void {
    this.activeIdx = idx;
    this.optionEls.forEach((btn, i) => {
      btn.classList.toggle('is-active', i === idx);
    });
    const active = this.optionEls[idx];
    if (active && this.isOpen) {
      active.scrollIntoView({ block: 'nearest' });
    }
  }

  private selectIndex(idx: number): void {
    const opt = this.options[idx];
    if (!opt) return;
    const prev = this._value;
    this._value = opt.value;
    this.syncDisplay();
    this.close();
    this.trigger.focus();
    if (opt.value !== prev) {
      this.emitChange();
    }
  }

  private syncDisplay(): void {
    const match = this.options.find((o) => o.value === this._value) ?? this.options[0];
    this.labelEl.textContent = match?.label ?? '';
    this.optionEls.forEach((btn) => {
      const selected = btn.dataset.value === this._value;
      btn.classList.toggle('is-selected', selected);
      btn.setAttribute('aria-selected', selected ? 'true' : 'false');
    });
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (this._disabled) return;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        if (!this.isOpen) {
          this.open();
        } else {
          this.setActiveIndex((this.activeIdx + 1) % this.options.length);
        }
        break;
      case 'ArrowUp':
        e.preventDefault();
        if (!this.isOpen) {
          this.open();
        } else {
          this.setActiveIndex((this.activeIdx - 1 + this.options.length) % this.options.length);
        }
        break;
      case 'Home':
        if (this.isOpen) {
          e.preventDefault();
          this.setActiveIndex(0);
        }
        break;
      case 'End':
        if (this.isOpen) {
          e.preventDefault();
          this.setActiveIndex(this.options.length - 1);
        }
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        if (!this.isOpen) {
          this.open();
        } else if (this.activeIdx >= 0) {
          this.selectIndex(this.activeIdx);
        }
        break;
      case 'Escape':
        if (this.isOpen) {
          e.preventDefault();
          e.stopPropagation();
          this.close();
          this.trigger.focus();
        }
        break;
      case 'Tab':
        this.close();
        break;
    }
  }

  private emitChange(): void {
    for (const fn of this.listeners) fn(this._value);
  }
}

export class CustomSwitch {
  readonly el: HTMLButtonElement;
  private _checked = false;
  private listeners = new Set<(checked: boolean) => void>();

  constructor(opts: {
    id?: string;
    checked?: boolean;
    ariaLabel?: string;
    mount?: HTMLElement | null;
  } = {}) {
    if (opts.mount && opts.mount.tagName === 'BUTTON') {
      this.el = opts.mount as HTMLButtonElement;
    } else {
      this.el = document.createElement('button');
      if (opts.mount) opts.mount.replaceWith(this.el);
    }

    this.el.type = 'button';
    this.el.className = 'bb-switch';
    this.el.setAttribute('role', 'switch');
    if (opts.id) this.el.id = opts.id;
    if (opts.ariaLabel) this.el.setAttribute('aria-label', opts.ariaLabel);
    if (!this.el.querySelector('.bb-switch-thumb')) {
      const thumb = document.createElement('span');
      thumb.className = 'bb-switch-thumb';
      thumb.setAttribute('aria-hidden', 'true');
      this.el.appendChild(thumb);
    }

    const initial = opts.checked ?? (this.el.getAttribute('aria-checked') === 'true');
    this.setChecked(initial, true);

    this.el.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.toggle();
    });

    // Clicking the enclosing .switch-row toggles the switch cleanly
    const row = this.el.closest('.switch-row');
    if (row) {
      row.addEventListener('click', (e) => {
        if (e.target === this.el || this.el.contains(e.target as Node)) return;
        e.preventDefault();
        this.toggle();
      });
    }
  }

  get checked(): boolean {
    return this._checked;
  }

  set checked(val: boolean) {
    this.setChecked(val, true);
  }

  setChecked(val: boolean, silent = false): void {
    const changed = this._checked !== val;
    this._checked = val;
    this.el.setAttribute('aria-checked', val ? 'true' : 'false');
    this.el.classList.toggle('is-checked', val);
    if (!silent && changed) {
      for (const fn of this.listeners) fn(val);
    }
  }

  toggle(): void {
    this.setChecked(!this._checked, false);
  }

  onChange(fn: (checked: boolean) => void): this {
    this.listeners.add(fn);
    return this;
  }
}

export class CustomSlider {
  readonly el: HTMLDivElement;
  private readonly fill: HTMLDivElement;
  private readonly thumb: HTMLDivElement;
  private _min: number;
  private _max: number;
  private _step: number;
  private _value: number;
  private inputListeners = new Set<(val: number) => void>();
  private changeListeners = new Set<(val: number) => void>();
  private dragging = false;

  constructor(opts: {
    id?: string;
    className?: string;
    min?: number;
    max?: number;
    step?: number;
    value?: number;
    ariaLabel?: string;
    mount?: HTMLElement | null;
  } = {}) {
    this._min = opts.min ?? 0;
    this._max = opts.max ?? 100;
    this._step = opts.step ?? 1;
    this._value = this.clamp(opts.value ?? this._min);

    if (opts.mount && opts.mount.tagName === 'DIV') {
      this.el = opts.mount as HTMLDivElement;
    } else {
      this.el = document.createElement('div');
      if (opts.mount) opts.mount.replaceWith(this.el);
    }

    this.el.className = opts.className ? `bb-slider ${opts.className}` : 'bb-slider';
    if (opts.id) this.el.id = opts.id;
    this.el.tabIndex = 0;
    this.el.setAttribute('role', 'slider');
    if (opts.ariaLabel) this.el.setAttribute('aria-label', opts.ariaLabel);

    this.el.innerHTML = '';
    const track = document.createElement('div');
    track.className = 'bb-slider-track';
    this.fill = document.createElement('div');
    this.fill.className = 'bb-slider-fill';
    track.appendChild(this.fill);
    this.thumb = document.createElement('div');
    this.thumb.className = 'bb-slider-thumb';
    this.el.append(track, this.thumb);

    this.render();

    this.el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.dragging = true;
      this.el.setPointerCapture(e.pointerId);
      this.updateFromClientX(e.clientX, true);
    });
    this.el.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      this.updateFromClientX(e.clientX, true);
    });
    const finishDrag = (e: PointerEvent) => {
      if (!this.dragging) return;
      this.dragging = false;
      try { this.el.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      this.emitChange();
    };
    this.el.addEventListener('pointerup', finishDrag);
    this.el.addEventListener('pointercancel', finishDrag);

    this.el.addEventListener('keydown', (e) => {
      let next = this._value;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next += this._step;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next -= this._step;
      else if (e.key === 'Home') next = this._min;
      else if (e.key === 'End') next = this._max;
      else return;
      e.preventDefault();
      const clamped = this.clamp(next);
      if (clamped !== this._value) {
        this._value = clamped;
        this.render();
        this.emitInput();
        this.emitChange();
      }
    });
  }

  get value(): number {
    return this._value;
  }

  set value(v: number) {
    this._value = this.clamp(v);
    this.render();
  }

  get min(): number {
    return this._min;
  }

  set min(v: number) {
    this._min = v;
    this._value = this.clamp(this._value);
    this.render();
  }

  get max(): number {
    return this._max;
  }

  set max(v: number) {
    this._max = v;
    this._value = this.clamp(this._value);
    this.render();
  }

  get step(): number {
    return this._step;
  }

  set step(v: number) {
    this._step = v > 0 ? v : 1;
    this._value = this.clamp(this._value);
    this.render();
  }

  onInput(fn: (val: number) => void): this {
    this.inputListeners.add(fn);
    return this;
  }

  onChange(fn: (val: number) => void): this {
    this.changeListeners.add(fn);
    return this;
  }

  private clamp(v: number): number {
    if (!Number.isFinite(v)) return this._min;
    const min = this._min;
    const max = Math.max(min, this._max);
    const stepped = min + Math.round((v - min) / this._step) * this._step;
    return Math.min(max, Math.max(min, Number(stepped.toFixed(6))));
  }

  private updateFromClientX(clientX: number, emit: boolean): void {
    const rect = this.el.getBoundingClientRect();
    const ratio = rect.width > 0 ? (clientX - rect.left) / rect.width : 0;
    const clampedRatio = Math.min(1, Math.max(0, ratio));
    const raw = this._min + clampedRatio * (this._max - this._min);
    const next = this.clamp(raw);
    if (next !== this._value) {
      this._value = next;
      this.render();
      if (emit) this.emitInput();
    }
  }

  private render(): void {
    const span = this._max - this._min;
    const pct = span > 0 ? ((this._value - this._min) / span) * 100 : 0;
    this.fill.style.width = `${pct}%`;
    this.thumb.style.left = `${pct}%`;
    this.el.setAttribute('aria-valuemin', String(this._min));
    this.el.setAttribute('aria-valuemax', String(this._max));
    this.el.setAttribute('aria-valuenow', String(this._value));
  }

  private emitInput(): void {
    for (const fn of this.inputListeners) fn(this._value);
  }

  private emitChange(): void {
    for (const fn of this.changeListeners) fn(this._value);
  }
}

export class CustomStepper {
  readonly el: HTMLDivElement;
  private readonly input: HTMLInputElement;
  private readonly btnDec: HTMLButtonElement;
  private readonly btnInc: HTMLButtonElement;
  private _min: number;
  private _max: number;
  private _step: number;
  private listeners = new Set<(val: number) => void>();

  constructor(opts: {
    id?: string;
    min?: number;
    max?: number;
    step?: number;
    value?: number;
    ariaLabel?: string;
    mount?: HTMLElement | null;
  } = {}) {
    this._min = opts.min ?? 0;
    this._max = opts.max ?? 9999;
    this._step = opts.step ?? 1;

    this.el = document.createElement('div');
    this.el.className = 'bb-stepper';
    if (opts.id) this.el.id = opts.id;

    this.btnDec = document.createElement('button');
    this.btnDec.type = 'button';
    this.btnDec.className = 'bb-stepper-btn';
    this.btnDec.textContent = '−';
    this.btnDec.setAttribute('aria-label', 'Decrease value');

    this.input = document.createElement('input');
    this.input.type = 'text';
    this.input.inputMode = 'numeric';
    this.input.className = 'bb-stepper-input';
    this.input.autocomplete = 'off';
    if (opts.ariaLabel) this.input.setAttribute('aria-label', opts.ariaLabel);
    this.input.value = String(this.clamp(opts.value ?? this._min));

    this.btnInc = document.createElement('button');
    this.btnInc.type = 'button';
    this.btnInc.className = 'bb-stepper-btn';
    this.btnInc.textContent = '+';
    this.btnInc.setAttribute('aria-label', 'Increase value');

    this.el.append(this.btnDec, this.input, this.btnInc);

    if (opts.mount) {
      opts.mount.replaceWith(this.el);
    }

    this.btnDec.addEventListener('click', (e) => {
      e.stopPropagation();
      this.nudge(-this._step);
    });
    this.btnInc.addEventListener('click', (e) => {
      e.stopPropagation();
      this.nudge(this._step);
    });
    this.input.addEventListener('change', () => {
      this.commit();
    });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        this.nudge(this._step);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.nudge(-this._step);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        this.commit();
      }
    });
  }

  get value(): number {
    return this.clamp(Number(this.input.value) || this._min);
  }

  set value(v: number) {
    this.input.value = String(this.clamp(v));
  }

  focusAndSelect(): void {
    this.input.focus();
    this.input.select();
  }

  onChange(fn: (val: number) => void): this {
    this.listeners.add(fn);
    return this;
  }

  private clamp(v: number): number {
    return Math.max(this._min, Math.min(this._max, Math.round(v)));
  }

  private nudge(delta: number): void {
    const next = this.clamp(this.value + delta);
    this.input.value = String(next);
    this.emit(next);
  }

  private commit(): void {
    const next = this.clamp(Number(this.input.value) || this._min);
    this.input.value = String(next);
    this.emit(next);
  }

  private emit(val: number): void {
    for (const fn of this.listeners) fn(val);
  }
}
