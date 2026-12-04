export default function MetricSparklineChart({
  title,
  unit = '%',
  color = '#6366f1',
  samples = [],
  subtitle,
}) {
  const width = 460;
  const height = 140;
  const padX = 12;
  const padY = 14;

  const values = samples.map((s) => Number(s.value || 0));
  const latest = values.length > 0 ? values[values.length - 1] : null;
  const maxVal = Math.max(100, ...values, 1);

  const points = values.map((val, idx) => {
    const x =
      values.length === 1
        ? width / 2
        : padX + (idx / (values.length - 1)) * (width - padX * 2);
    const ratio = Math.min(1, Math.max(0, val / maxVal));
    const y = height - padY - ratio * (height - padY * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const polyline = points.join(' ');
  const areaPoints =
    points.length > 1
      ? `${padX},${height - padY} ${polyline} ${width - padX},${height - padY}`
      : '';

  return (
    <div className="rounded-xl border border-slate-800/80 bg-surface-950/75 p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-slate-400">{title}</p>
          {subtitle && <p className="mt-0.5 text-[11px] text-slate-500">{subtitle}</p>}
        </div>
        <span className="font-mono text-lg font-semibold text-slate-100">
          {latest !== null ? `${latest.toFixed(1)}${unit}` : '—'}
        </span>
      </div>

      {values.length === 0 ? (
        <div className="mt-4 flex h-[120px] items-center justify-center rounded-lg border border-dashed border-slate-800 text-xs text-slate-500">
          Waiting for telemetry samples...
        </div>
      ) : (
        <div className="mt-3">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="h-32 w-full overflow-visible"
            role="img"
            aria-label={`${title} telemetry chart`}
          >
            {/* Horizontal grid lines */}
            {[0.25, 0.5, 0.75].map((pct) => {
              const y = padY + pct * (height - padY * 2);
              return (
                <line
                  key={pct}
                  x1={padX}
                  x2={width - padX}
                  y1={y}
                  y2={y}
                  stroke="#1e293b"
                  strokeDasharray="3 3"
                  strokeWidth="1"
                />
              );
            })}

            {areaPoints && (
              <polygon
                points={areaPoints}
                fill={color}
                fillOpacity="0.12"
              />
            )}

            {points.length > 1 ? (
              <polyline
                fill="none"
                stroke={color}
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={polyline}
              />
            ) : (
              <circle
                cx={width / 2}
                cy={height - padY - Math.min(1, values[0] / maxVal) * (height - padY * 2)}
                r="4"
                fill={color}
              />
            )}
          </svg>

          <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-slate-500">
            <span>{samples[0]?.label || ''}</span>
            <span>{samples.length} samples</span>
            <span>{samples[samples.length - 1]?.label || ''}</span>
          </div>
        </div>
      )}
    </div>
  );
}
