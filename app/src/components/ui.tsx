// Small building blocks: buttons, modal, menu, tooltip-ish titles, toggles.
import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode, ButtonHTMLAttributes } from 'react';
import clsx from 'clsx';
import { X } from 'lucide-react';
import { useRoom } from '../lib/room';

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' | 'outline' | 'danger' | 'soft'; size?: 'sm' | 'md' | 'icon' | 'iconSm' };

export function Button({ variant = 'outline', size = 'md', className, ...p }: BtnProps) {
  return (
    <button
      {...p}
      className={clsx(
        'inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-colors select-none disabled:opacity-45 disabled:pointer-events-none whitespace-nowrap',
        size === 'md' && 'h-8.5 px-3 text-[13.5px]',
        size === 'sm' && 'h-7 px-2.5 text-[12.5px]',
        size === 'icon' && 'h-8 w-8',
        size === 'iconSm' && 'h-6.5 w-6.5',
        variant === 'primary' && 'bg-accent text-white hover:bg-accent-2',
        variant === 'outline' && 'border border-line-2 bg-card hover:bg-hover text-fg',
        variant === 'ghost' && 'text-fg-2 hover:bg-hover hover:text-fg',
        variant === 'soft' && 'bg-hover text-fg hover:bg-line',
        variant === 'danger' && 'bg-err/90 text-white hover:bg-err',
        className,
      )}
    />
  );
}

// open dialogs, newest last: Escape closes only the top one (a dialog opened from Settings, not Settings with it)
const modalStack: symbol[] = [];
let openMenus = 0; // a menu open inside a dialog takes Escape first

export function Modal({ title, onClose, children, width = 560, footer, bare }: { title?: ReactNode; onClose: () => void; children: ReactNode; width?: number; footer?: ReactNode; bare?: boolean }) {
  const close = useRef(onClose);
  close.current = onClose;
  const box = useRef<HTMLDivElement>(null);
  const before = useRef(document.activeElement as HTMLElement | null);
  const label = useId();
  const wrote = useRef(false);
  useEffect(() => {
    const id = Symbol('modal');
    modalStack.push(id);
    if (!box.current?.contains(document.activeElement)) box.current?.focus();
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Tab' && !openMenus && modalStack[modalStack.length - 1] === id) {
        // Tab stays inside the dialog
        const all = [...(box.current?.querySelectorAll<HTMLElement>('a[href],button,input,textarea,select,summary,iframe,[tabindex="0"]') ?? [])].filter((x) => !(x as any).disabled && x.offsetParent !== null);
        const at = document.activeElement as HTMLElement;
        const edge = e.shiftKey ? all[0] : all.at(-1);
        if (all.length && (at === edge || at === box.current || !box.current?.contains(at))) (e.preventDefault(), (e.shiftKey ? all.at(-1) : all[0])!.focus());
        return;
      }
      if (e.key !== 'Escape' || openMenus > 0 || modalStack[modalStack.length - 1] !== id) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      close.current();
    };
    window.addEventListener('keydown', k, true);
    return () => {
      window.removeEventListener('keydown', k, true);
      modalStack.splice(modalStack.indexOf(id), 1);
      // back to where the user was, unless something else has taken over (not on touch: it would open the keyboard)
      if (!document.documentElement.classList.contains('touch') && (document.activeElement === document.body || box.current?.contains(document.activeElement)) && before.current?.isConnected) before.current.focus();
    };
  }, []);
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 px-4 pt-[8vh] backdrop-blur-[1px] [html[data-device=phone]_&]:p-0"
      onMouseDown={(e) => {
        // a click beside the dialog closes it, but not with something written in it
        if (e.target === e.currentTarget && !wrote.current) onClose();
      }}
    >
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? label : undefined}
        tabIndex={-1}
        onInput={(e) => e.target instanceof HTMLTextAreaElement && e.target.closest('[role=dialog]') === box.current && (wrote.current = !!e.target.value.trim())}
        className="fade-in flex max-h-[84vh] w-full outline-none flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-pop [html[data-device=phone]_&]:h-full [html[data-device=phone]_&]:max-h-none [html[data-device=phone]_&]:!max-w-none [html[data-device=phone]_&]:rounded-none [html[data-device=phone]_&]:border-0 [html[data-device=phone]_&]:pt-[env(safe-area-inset-top)] [html[data-device=phone]_&]:pb-[env(safe-area-inset-bottom)]"
        style={{ maxWidth: width }}
      >
        {!bare && (
          <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
            <div id={label} className="min-w-0 text-[15px] font-semibold break-words">{title}</div>
            <Button variant="ghost" size="iconSm" onClick={onClose} aria-label="Close">
              <X size={16} />
            </Button>
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

export type MenuItem = { label: ReactNode; icon?: ReactNode; onClick?: () => void; danger?: boolean; hint?: string; divider?: boolean; disabled?: boolean; checked?: boolean };

/** A button that opens a small menu. */
export function Menu({ trigger, items, align = 'left', up = false, className, width = 220 }: { trigger: (open: boolean) => ReactNode; items: MenuItem[] | (() => MenuItem[]); align?: 'left' | 'right'; up?: boolean; className?: string; width?: number }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as any) && setOpen(false);
    // Escape closes the menu and nothing else (not the dialog it's in, and not the reply that's streaming)
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    openMenus++;
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', key, true);
    return () => {
      openMenus--;
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', key, true);
    };
  }, [open]);
  const list = typeof items === 'function' ? (open ? items() : []) : items;
  const room = useRoom(ref, open, up, 10 + list.reduce((n, it) => n + (it.divider ? 9 : it.hint && it.hint.length > 12 ? 52 : 33), 0));
  return (
    <div ref={ref} className={clsx('relative', className)}>
      <div onClick={(e) => (e.stopPropagation(), setOpen(!open))}>{trigger(open)}</div>
      {open && (
        <div
          className={clsx('fade-in absolute z-40 overflow-y-auto rounded-xl border border-line bg-card p-1 shadow-pop', align === 'right' ? 'right-0' : 'left-0', room.up ? 'bottom-full mb-1.5' : 'top-full mt-1.5')}
          style={{ width, maxWidth: "calc(100vw - 1.5rem)", maxHeight: room.max }}
        >
          {list.map((it, i) =>
            it.divider ? (
              <div key={i} className="my-1 border-t border-line" />
            ) : (
              <button
                key={i}
                disabled={it.disabled}
                onClick={(e) => {
                  e.stopPropagation();
                  setOpen(false);
                  it.onClick?.();
                }}
                className={clsx('flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-hover disabled:opacity-40', it.danger ? 'text-err' : 'text-fg')}
              >
                {it.icon && <span className="flex w-4 shrink-0 justify-center text-fg-2">{it.icon}</span>}
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{it.label}</span>
                  {it.hint && it.hint.length > 12 && <span className="block text-[11px] leading-snug text-muted">{it.hint}</span>}
                </span>
                {it.checked && <span className="text-accent">✓</span>}
                {it.hint && it.hint.length <= 12 && <span className="text-[11px] text-muted">{it.hint}</span>}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <button onClick={() => onChange(!on)} className="inline-flex items-center gap-2 text-[13px]" role="switch" aria-checked={on}>
      <span className={clsx('relative h-5 w-9 rounded-full transition-colors', on ? 'bg-accent' : 'bg-line-2')}>
        <span className={clsx('absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all', on ? 'left-[18px]' : 'left-0.5')} />
      </span>
      {label}
    </button>
  );
}

export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <div className="mb-1.5 text-[12.5px] font-medium text-fg-2">{label}</div>
      {children}
      {hint && <div className="mt-1 text-[11.5px] leading-snug text-muted">{hint}</div>}
    </label>
  );
}

export const inputCls = 'w-full rounded-lg border border-line-2 bg-bg px-3 py-1.5 text-[13.5px] outline-none placeholder:text-muted focus:border-accent';

export function Spinner({ size = 14 }: { size?: number }) {
  return <span className="spin inline-block rounded-full border-2 border-current border-t-transparent" style={{ width: size, height: size }} />;
}

export function Dot({ state }: { state: 'ok' | 'err' | 'wait' | 'off' }) {
  return <span className={clsx('inline-block h-2 w-2 shrink-0 rounded-full', state === 'ok' && 'bg-ok', state === 'err' && 'bg-err', state === 'wait' && 'pulse bg-warn', state === 'off' && 'bg-muted')} />;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-line-2 bg-bg-2 px-1.5 py-px font-mono text-[11px] text-fg-2">{children}</kbd>;
}

export function CruzMark({ size = 22 }: { size?: number }) {
  return <img src="/cruz.svg" width={size} height={size} alt="" className="shrink-0" draggable={false} />;
}

export const fmtBytes = (n?: number) => (n === undefined ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(1)} GB`);
export const fmtCtx = (n?: number) => (!n ? '' : n >= 1000 ? `${Math.round(n / 1024)}K` : String(n));

export async function copyText(t: string) {
  try {
    await navigator.clipboard.writeText(t);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = t;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}
