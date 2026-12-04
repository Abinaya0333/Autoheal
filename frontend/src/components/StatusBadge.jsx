const VARIANT_STYLES = {
  healthy: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25',
  offline: 'bg-rose-500/10 text-rose-400 border-rose-500/25',
  checking: 'bg-amber-500/10 text-amber-300 border-amber-500/25',
  neutral: 'bg-slate-800/80 text-slate-300 border-slate-700/80',
  accent: 'bg-indigo-500/10 text-indigo-300 border-indigo-500/25',
};

const DOT_STYLES = {
  healthy: 'bg-emerald-400',
  offline: 'bg-rose-400',
  checking: 'bg-amber-400 animate-pulse',
  neutral: 'bg-slate-400',
  accent: 'bg-indigo-400',
};

export default function StatusBadge({ variant = 'neutral', label, showDot = true }) {
  const style = VARIANT_STYLES[variant] || VARIANT_STYLES.neutral;
  const dotStyle = DOT_STYLES[variant] || DOT_STYLES.neutral;

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${style}`}
    >
      {showDot && <span className={`h-1.5 w-1.5 rounded-full ${dotStyle}`} />}
      {label}
    </span>
  );
}
