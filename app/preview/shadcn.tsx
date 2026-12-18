// Small Tailwind versions of the shadcn/ui components, for artifacts that import "@/components/ui/…".
import * as React from 'react';

type P = React.HTMLAttributes<HTMLElement> & { className?: string; children?: React.ReactNode; [k: string]: any };
export const cn = (...c: any[]) => c.flat(Infinity).filter((x) => typeof x === 'string' && x).join(' ');
const el = (tag: string, base: string, name: string) => {
  const C = React.forwardRef<any, P>(({ className, ...p }, ref) => React.createElement(tag, { ref, className: cn(base, className), ...p }));
  C.displayName = name;
  return C;
};

const BTN: Record<string, string> = {
  default: 'bg-slate-900 text-white hover:bg-slate-800',
  destructive: 'bg-red-600 text-white hover:bg-red-700',
  outline: 'border border-slate-300 bg-white hover:bg-slate-100 text-slate-900',
  secondary: 'bg-slate-100 text-slate-900 hover:bg-slate-200',
  ghost: 'hover:bg-slate-100 text-slate-900',
  link: 'text-slate-900 underline-offset-4 hover:underline',
};
const SIZE: Record<string, string> = { default: 'h-10 px-4 py-2', sm: 'h-9 px-3', lg: 'h-11 px-8', icon: 'h-10 w-10' };
export const Button = React.forwardRef<HTMLButtonElement, P & { variant?: string; size?: string }>(({ className, variant = 'default', size = 'default', ...p }, ref) => (
  <button ref={ref} className={cn('inline-flex items-center justify-center gap-2 rounded-md text-sm font-medium transition-colors disabled:opacity-50 disabled:pointer-events-none', BTN[variant] ?? BTN.default, SIZE[size] ?? SIZE.default, className)} {...p} />
));
export const Card = el('div', 'rounded-xl border border-slate-200 bg-white text-slate-900 shadow-sm', 'Card');
export const CardHeader = el('div', 'flex flex-col space-y-1.5 p-6', 'CardHeader');
export const CardTitle = el('h3', 'text-2xl font-semibold leading-none tracking-tight', 'CardTitle');
export const CardDescription = el('p', 'text-sm text-slate-500', 'CardDescription');
export const CardContent = el('div', 'p-6 pt-0', 'CardContent');
export const CardFooter = el('div', 'flex items-center p-6 pt-0', 'CardFooter');
export const Input = el('input', 'flex h-10 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-400', 'Input');
export const Textarea = el('textarea', 'flex min-h-[80px] w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-400', 'Textarea');
export const Label = el('label', 'text-sm font-medium leading-none', 'Label');
export const Separator = el('div', 'h-px w-full bg-slate-200', 'Separator');
export const Badge = ({ className, variant = 'default', ...p }: P & { variant?: string }) => (
  <span className={cn('inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold', variant === 'outline' ? 'border border-slate-300 text-slate-900' : variant === 'secondary' ? 'bg-slate-100 text-slate-900' : variant === 'destructive' ? 'bg-red-600 text-white' : 'bg-slate-900 text-white', className)} {...p} />
);
export const Alert = el('div', 'relative w-full rounded-lg border border-slate-200 p-4', 'Alert');
export const AlertTitle = el('h5', 'mb-1 font-medium leading-none tracking-tight', 'AlertTitle');
export const AlertDescription = el('div', 'text-sm', 'AlertDescription');
export const Progress = ({ value = 0, className }: P & { value?: number }) => (
  <div className={cn('relative h-4 w-full overflow-hidden rounded-full bg-slate-200', className)}>
    <div className="h-full bg-slate-900 transition-all" style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
  </div>
);
export const Switch = ({ checked, onCheckedChange, className }: P & { checked?: boolean; onCheckedChange?: (v: boolean) => void }) => (
  <button role="switch" aria-checked={!!checked} onClick={() => onCheckedChange?.(!checked)} className={cn('relative inline-flex h-6 w-11 items-center rounded-full transition-colors', checked ? 'bg-slate-900' : 'bg-slate-300', className)}>
    <span className={cn('inline-block h-5 w-5 rounded-full bg-white shadow transition-transform', checked ? 'translate-x-5' : 'translate-x-0.5')} />
  </button>
);
export const Checkbox = ({ checked, onCheckedChange, className, ...p }: P & { checked?: boolean; onCheckedChange?: (v: boolean) => void }) => (
  <input type="checkbox" checked={!!checked} onChange={(e) => onCheckedChange?.(e.target.checked)} className={cn('h-4 w-4 accent-slate-900', className)} {...p} />
);
export const Slider = ({ value = [0], onValueChange, min = 0, max = 100, step = 1, className }: P & { value?: number[]; onValueChange?: (v: number[]) => void; min?: number; max?: number; step?: number }) => (
  <input type="range" min={min} max={max} step={step} value={value[0]} onChange={(e) => onValueChange?.([Number(e.target.value)])} className={cn('w-full accent-slate-900', className)} />
);

const TabsCtx = React.createContext<{ value: string; set: (v: string) => void }>({ value: '', set: () => {} });
export const Tabs = ({ defaultValue = '', value, onValueChange, className, children }: P & { defaultValue?: string; value?: string; onValueChange?: (v: string) => void }) => {
  const [v, setV] = React.useState(defaultValue);
  const cur = value ?? v;
  return <TabsCtx.Provider value={{ value: cur, set: (x) => (setV(x), onValueChange?.(x)) }}><div className={className}>{children}</div></TabsCtx.Provider>;
};
export const TabsList = el('div', 'inline-flex h-10 items-center justify-center rounded-md bg-slate-100 p-1 text-slate-500', 'TabsList');
export const TabsTrigger = ({ value, className, children }: P & { value: string }) => {
  const c = React.useContext(TabsCtx);
  return <button onClick={() => c.set(value)} className={cn('inline-flex items-center justify-center rounded-sm px-3 py-1.5 text-sm font-medium', c.value === value ? 'bg-white text-slate-900 shadow-sm' : '', className)}>{children}</button>;
};
export const TabsContent = ({ value, className, children }: P & { value: string }) => {
  const c = React.useContext(TabsCtx);
  return c.value === value ? <div className={cn('mt-2', className)}>{children}</div> : null;
};

const SelCtx = React.createContext<{ value: string; set: (v: string) => void; items: Map<string, React.ReactNode>; open: boolean; setOpen: (o: boolean) => void }>(null as any);
export const Select = ({ value, defaultValue = '', onValueChange, children }: P & { value?: string; defaultValue?: string; onValueChange?: (v: string) => void }) => {
  const [v, setV] = React.useState(defaultValue);
  const [open, setOpen] = React.useState(false);
  const items = React.useRef(new Map<string, React.ReactNode>()).current;
  return (
    <SelCtx.Provider value={{ value: value ?? v, set: (x) => (setV(x), onValueChange?.(x), setOpen(false)), items, open, setOpen }}>
      <div className="relative inline-block w-full">{children}</div>
    </SelCtx.Provider>
  );
};
export const SelectTrigger = ({ className, children }: P) => {
  const c = React.useContext(SelCtx);
  return <button onClick={() => c.setOpen(!c.open)} className={cn('flex h-10 w-full items-center justify-between rounded-md border border-slate-300 bg-white px-3 py-2 text-sm', className)}>{children}<span>▾</span></button>;
};
export const SelectValue = ({ placeholder }: { placeholder?: string }) => {
  const c = React.useContext(SelCtx);
  return <span>{c.items.get(c.value) ?? c.value ?? placeholder}</span>;
};
export const SelectContent = ({ children, className }: P) => {
  const c = React.useContext(SelCtx);
  return <div className={cn('absolute z-50 mt-1 w-full rounded-md border border-slate-200 bg-white p-1 shadow-md', c.open ? '' : 'hidden', className)}>{children}</div>;
};
export const SelectItem = ({ value, children, className }: P & { value: string }) => {
  const c = React.useContext(SelCtx);
  c.items.set(value, children);
  return <div onClick={() => c.set(value)} className={cn('cursor-default rounded-sm px-2 py-1.5 text-sm hover:bg-slate-100', c.value === value && 'font-medium', className)}>{children}</div>;
};
export const Avatar = el('span', 'relative flex h-10 w-10 shrink-0 overflow-hidden rounded-full bg-slate-200', 'Avatar');
export const AvatarImage = el('img', 'aspect-square h-full w-full', 'AvatarImage');
export const AvatarFallback = el('span', 'flex h-full w-full items-center justify-center text-sm', 'AvatarFallback');
export const ScrollArea = el('div', 'overflow-auto', 'ScrollArea');
export const Table = el('table', 'w-full caption-bottom text-sm', 'Table');
export const TableHeader = el('thead', '[&_tr]:border-b', 'TableHeader');
export const TableBody = el('tbody', '[&_tr:last-child]:border-0', 'TableBody');
export const TableRow = el('tr', 'border-b border-slate-200 hover:bg-slate-50', 'TableRow');
export const TableHead = el('th', 'h-12 px-4 text-left align-middle font-medium text-slate-500', 'TableHead');
export const TableCell = el('td', 'p-4 align-middle', 'TableCell');
