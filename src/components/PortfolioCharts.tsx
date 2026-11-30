import { useMemo, useState } from 'react';
import { formatMoney, formatPct, pnlColor } from '../lib/portfolio';
import type { PortfolioColorScheme } from '../../shared/schema';

export interface DonutSlice {
  id: string;
  label: string;
  color: string;
  count: number;
  value_cny: number;
  weight_pct: number;
  subtitle?: string;
}

export function SparklineSvg({
  values,
  strokeColor,
  height = 38,
  darkSurface = false,
}: {
  values: number[];
  strokeColor: string;
  height?: number;
  darkSurface?: boolean;
}) {
  const gradId = useMemo(() => `spark_${Math.random().toString(36).slice(2, 9)}`, []);
  const w = 240;
  const h = height;
  const padY = 4;

  if (values.length < 2) {
    const mid = Math.round(h / 2);
    return (
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="w-full" style={{ height }}>
        <line
          x1={0}
          y1={mid}
          x2={w}
          y2={mid}
          stroke={darkSurface ? 'rgba(236,240,244,0.22)' : 'rgba(15,30,48,0.16)'}
          strokeDasharray="3 3"
          strokeWidth="1"
        />
        {values.length === 1 && <circle cx={w - 4} cy={mid} r="2.8" fill={strokeColor} />}
      </svg>
    );
  }

  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || Math.max(1, Math.abs(max) * 0.01);

  const coords = values.map((v, i) => {
    const x = (i / (values.length - 1)) * (w - 6) + 3;
    const y = h - padY - ((v - min) / span) * (h - padY * 2);
    return { x, y };
  });

  const linePts = coords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaPts = `${coords[0].x.toFixed(1)},${h} ${linePts} ${coords[coords.length - 1].x.toFixed(1)},${h}`;
  const last = coords[coords.length - 1];

  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="w-full overflow-visible" style={{ height }}>
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={strokeColor} stopOpacity={darkSurface ? '0.32' : '0.22'} />
          <stop offset="100%" stopColor={strokeColor} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={areaPts} fill={`url(#${gradId})`} />
      <polyline
        points={linePts}
        fill="none"
        stroke={strokeColor}
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={last.x} cy={last.y} r="2.6" fill={strokeColor} />
    </svg>
  );
}

export function AllocationDonut({
  slices,
  totalValueCny,
  hideAmounts,
  centerLabel = 'ASSETS',
}: {
  slices: DonutSlice[];
  totalValueCny: number;
  hideAmounts: boolean;
  centerLabel?: string;
}) {
  const active = slices.filter((a) => a.value_cny > 0);
  const r = 42;
  const cx = 56;
  const cy = 56;
  const circumference = 2 * Math.PI * r;

  let accPct = 0;

  return (
    <div className="flex items-center gap-4">
      <div className="relative w-28 h-28 shrink-0">
        <svg viewBox="0 0 112 112" className="w-full h-full -rotate-90">
          <circle cx={cx} cy={cy} r={r} fill="none" stroke="rgba(15,30,48,0.08)" strokeWidth="14" />
          {active.map((a) => {
            const len = (a.weight_pct / 100) * circumference;
            const offset = -(accPct / 100) * circumference;
            accPct += a.weight_pct;
            return (
              <circle
                key={a.id}
                cx={cx}
                cy={cy}
                r={r}
                fill="none"
                stroke={a.color}
                strokeWidth="14"
                strokeDasharray={`${Math.max(0, len - 1.2)} ${circumference}`}
                strokeDashoffset={offset}
              />
            );
          })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
          <span className="nolan-label text-[8.5px] text-[var(--muted-foreground)]">{centerLabel}</span>
          <span className="font-mono text-[11px] font-bold text-[#0F1E30]">
            {active.reduce((s, a) => s + a.count, 0)} 项
          </span>
        </div>
      </div>

      <div className="flex-1 min-w-0 space-y-1.5 text-[11px]">
        {(active.length > 0 ? active : slices).map((a) => (
          <div key={a.id} className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="w-2 h-2 shrink-0 rounded-[1px]" style={{ background: a.color }} />
              <span className="truncate font-medium text-[#0F1E30]">{a.label}</span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0 font-mono text-[10.5px]">
              <span className="text-[var(--muted-foreground)]">
                {totalValueCny > 0 ? `${a.weight_pct.toFixed(1)}%` : '0.0%'}
              </span>
              <span className="font-semibold text-[#0F1E30] min-w-[68px] text-right">
                {formatMoney(a.value_cny, 'CNY', hideAmounts, true)}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function NavHistoryChart({
  series,
  hideAmounts,
  colorScheme,
}: {
  series: { date: string; total_cny: number; cost_cny: number; pnl_cny: number }[];
  hideAmounts: boolean;
  colorScheme: PortfolioColorScheme;
}) {
  const [range, setRange] = useState<'30' | '90' | 'all'>('30');
  const [metric, setMetric] = useState<'total' | 'pnl'>('total');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const gradId = useMemo(() => `nav_${Math.random().toString(36).slice(2, 9)}`, []);

  const sliced = useMemo(() => {
    if (range === 'all') return series;
    const n = range === '30' ? 30 : 90;
    return series.length > n ? series.slice(series.length - n) : series;
  }, [series, range]);

  const w = 320;
  const h = 136;
  const padX = 8;
  const padTop = 12;
  const padBottom = 20;
  const plotW = w - padX * 2;
  const plotH = h - padTop - padBottom;

  const values = sliced.map((p) => (metric === 'total' ? p.total_cny : p.pnl_cny));
  const firstVal = values[0] ?? 0;
  const lastVal = values[values.length - 1] ?? 0;
  const delta = values.length >= 2 ? lastVal - firstVal : lastVal;
  const stroke =
    metric === 'pnl'
      ? pnlColor(lastVal, colorScheme)
      : values.length >= 2
        ? pnlColor(delta, colorScheme)
        : '#25548A';

  const min = values.length ? Math.min(...values) : 0;
  const max = values.length ? Math.max(...values) : 1;
  const span = max - min || Math.max(1, Math.abs(max) * 0.02);

  const coords = sliced.map((pt, i) => {
    const val = metric === 'total' ? pt.total_cny : pt.pnl_cny;
    const x = sliced.length === 1 ? w / 2 : padX + (i / (sliced.length - 1)) * plotW;
    const y = padTop + plotH - ((val - min) / span) * plotH;
    return { x, y, pt, val };
  });

  const activePoint = hoverIdx !== null && coords[hoverIdx] ? coords[hoverIdx] : coords[coords.length - 1];

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex rounded-[2px] border border-[var(--hairline-strong)] overflow-hidden text-[10px] font-mono">
          {(['total', 'pnl'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMetric(m)}
              className={`px-2 py-0.5 cursor-pointer transition ${
                metric === m ? 'bg-[#0F1E30] text-white' : 'bg-white text-[var(--muted-foreground)] hover:text-[#0F1E30]'
              }`}
            >
              {m === 'total' ? '净资产' : '投资盈亏'}
            </button>
          ))}
        </div>

        <div className="inline-flex rounded-[2px] border border-[var(--hairline-strong)] overflow-hidden text-[10px] font-mono">
          {(['30', '90', 'all'] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRange(r)}
              className={`px-2 py-0.5 cursor-pointer transition ${
                range === r ? 'bg-[#0F1E30] text-white' : 'bg-white text-[var(--muted-foreground)] hover:text-[#0F1E30]'
              }`}
            >
              {r === 'all' ? 'ALL' : `${r}D`}
            </button>
          ))}
        </div>
      </div>

      {activePoint && (
        <div className="flex items-baseline justify-between text-[11px] font-mono px-0.5">
          <span className="text-[var(--muted-foreground)]">{activePoint.pt.date}</span>
          <div className="flex items-center gap-2">
            <span className="font-bold text-[#0F1E30]">
              {formatMoney(activePoint.val, 'CNY', hideAmounts)}
            </span>
            {metric === 'pnl' && activePoint.pt.cost_cny > 0 && (
              <span
                style={{
                  color: pnlColor(
                    (activePoint.pt.pnl_cny / activePoint.pt.cost_cny) * 100,
                    colorScheme,
                  ),
                }}
              >
                {formatPct((activePoint.pt.pnl_cny / activePoint.pt.cost_cny) * 100)}
              </span>
            )}
          </div>
        </div>
      )}

      {sliced.length === 0 ? (
        <div className="h-32 border border-dashed border-[var(--hairline-strong)] rounded-[2px] bg-[#ECF0F4]/40 flex items-center justify-center text-[11px] text-[var(--muted-foreground)]">
          添加资产账户后自动生成每日净资产曲线
        </div>
      ) : (
        <svg
          viewBox={`0 0 ${w} ${h}`}
          className="w-full h-34 bg-[#ECF0F4]/45 border border-[var(--hairline)] rounded-[2px] select-none"
          onMouseLeave={() => setHoverIdx(null)}
          onMouseMove={(e) => {
            if (coords.length < 2) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const relX = ((e.clientX - rect.left) / rect.width) * w;
            let best = 0;
            let bestDist = Infinity;
            coords.forEach((c, idx) => {
              const d = Math.abs(c.x - relX);
              if (d < bestDist) {
                bestDist = d;
                best = idx;
              }
            });
            setHoverIdx(best);
          }}
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={stroke} stopOpacity="0.22" />
              <stop offset="100%" stopColor={stroke} stopOpacity="0.01" />
            </linearGradient>
          </defs>

          <line
            x1={padX}
            y1={padTop + plotH / 2}
            x2={w - padX}
            y2={padTop + plotH / 2}
            stroke="rgba(15,30,48,0.08)"
            strokeDasharray="3 3"
          />

          {coords.length >= 2 ? (
            <>
              <polygon
                points={`${coords[0].x.toFixed(1)},${padTop + plotH} ${coords
                  .map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`)
                  .join(' ')} ${coords[coords.length - 1].x.toFixed(1)},${padTop + plotH}`}
                fill={`url(#${gradId})`}
              />
              <polyline
                points={coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ')}
                fill="none"
                stroke={stroke}
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </>
          ) : (
            <line
              x1={padX}
              y1={coords[0].y}
              x2={w - padX}
              y2={coords[0].y}
              stroke={stroke}
              strokeDasharray="4 3"
              strokeWidth="1.4"
            />
          )}

          {activePoint && (
            <>
              <line
                x1={activePoint.x}
                y1={padTop}
                x2={activePoint.x}
                y2={padTop + plotH}
                stroke="rgba(15,30,48,0.25)"
                strokeWidth="1"
                strokeDasharray="2 2"
              />
              <circle cx={activePoint.x} cy={activePoint.y} r="3.4" fill={stroke} stroke="#FFFFFF" strokeWidth="1.4" />
            </>
          )}

          <text x={padX} y={h - 5} fontSize="9" fill="#5C6F84" fontFamily="monospace">
            {sliced[0].date.slice(5)}
          </text>
          {sliced.length > 1 && (
            <text x={w - padX} y={h - 5} fontSize="9" fill="#5C6F84" fontFamily="monospace" textAnchor="end">
              {sliced[sliced.length - 1].date.slice(5)}
            </text>
          )}
        </svg>
      )}
    </div>
  );
}
