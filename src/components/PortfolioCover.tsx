import { useMemo } from 'react';
import type { CardLayout, Row } from '../../shared/schema';
import {
  cardNavSeries,
  computePortfolioSummary,
  formatMoney,
  formatPct,
  formatSignedMoney,
  pnlColor,
} from '../lib/portfolio';
import { useStore } from '../lib/store';
import { SparklineSvg } from './PortfolioCharts';

export function PortfolioCover({
  card,
  layout,
  boxH,
  isInk,
}: {
  card: Row;
  layout: CardLayout;
  boxH: number;
  isInk: boolean;
}) {
  const { holdings, quotes, fxUsdCny, navPoints } = useStore();

  const cardHoldings = useMemo(
    () => holdings.filter((h) => h.card_id === card.id),
    [holdings, card.id],
  );

  const summary = useMemo(
    () => computePortfolioSummary(cardHoldings, quotes, fxUsdCny),
    [cardHoldings, quotes, fxUsdCny],
  );

  const hideAmounts = Boolean(layout.hide_amounts);
  const scheme = layout.color_scheme || 'intl';

  const navSeries = useMemo(() => {
    const full = cardNavSeries(
      navPoints,
      card.id,
      summary.net_worth_cny,
      summary.invested_cost_cny,
      summary.total_pnl_cny,
    );
    return full.length > 30 ? full.slice(full.length - 30) : full;
  }, [navPoints, card.id, summary.net_worth_cny, summary.invested_cost_cny, summary.total_pnl_cny]);

  if (cardHoldings.length === 0) {
    return (
      <div className="px-4 py-3 flex-1 flex flex-col items-center justify-center text-center gap-1.5 select-none">
        <span className="nolan-label text-[10px] font-semibold muted-text text-[var(--muted-foreground)]">
          ASSETS READY
        </span>
        <p className="text-xs muted-text text-[var(--muted-foreground)]">
          点击展开个人资产工作台，录入现金 / 理财 / 基金 / 黄金 / 美股 / 负债 ↗
        </p>
      </div>
    );
  }

  const todayColor = pnlColor(summary.today_pnl_cny, scheme, isInk);
  const totalColor = pnlColor(summary.total_pnl_cny, scheme, isInk);
  const sparkValues = navSeries.map((p) => p.total_cny);
  const curveDelta =
    sparkValues.length >= 2 ? sparkValues[sparkValues.length - 1] - sparkValues[0] : summary.total_pnl_cny;
  const sparkStroke = pnlColor(curveDelta, scheme, isInk);
  const activeAllocations = summary.allocations.filter((a) => a.market_value_cny > 0);
  const topPlatforms = summary.platform_allocations.filter((p) => p.gross_assets_cny > 0);

  return (
    <div className="px-4 py-2.5 flex-1 min-h-0 flex flex-col justify-between gap-2 overflow-hidden select-none">
      <div className="flex-1 min-h-0 overflow-hidden flex flex-col gap-2">
        {/* Hero Net Worth + Today / Invest PnL */}
        <div className="flex items-end justify-between gap-2 flex-wrap">
          <div className="min-w-0">
            <div className="nolan-label text-[8.5px] muted-text text-[var(--muted-foreground)]">
              NET WORTH (CNY)
            </div>
            <div className="font-mono text-lg sm:text-xl font-bold tracking-tight leading-tight truncate">
              {formatMoney(summary.net_worth_cny, 'CNY', hideAmounts)}
            </div>
            {summary.total_debt_cny > 0 && (
              <div className="font-mono text-[10px] muted-text text-[var(--muted-foreground)] truncate">
                总资产 {formatMoney(summary.total_assets_cny, 'CNY', hideAmounts, true)} · 负债 -
                {formatMoney(summary.total_debt_cny, 'CNY', hideAmounts, true)}
              </div>
            )}
          </div>

          <div className="text-right font-mono leading-tight shrink-0">
            <div className="text-[11px] font-semibold" style={{ color: todayColor }}>
              今日 {hideAmounts ? '' : `${formatSignedMoney(summary.today_pnl_cny, 'CNY')} · `}
              {formatPct(summary.today_pnl_pct)}
            </div>
            <div className="text-[10.5px] mt-0.5" style={{ color: totalColor }}>
              投资 {hideAmounts ? '' : `${formatSignedMoney(summary.total_pnl_cny, 'CNY')} · `}
              {formatPct(summary.total_pnl_pct)}
            </div>
          </div>
        </div>

        {/* Asset Allocation Stacked Strip */}
        {activeAllocations.length > 0 && (
          <div className="space-y-1">
            <div
              className={`h-1.5 w-full rounded-[1px] overflow-hidden flex ${
                isInk ? 'bg-white/15' : 'bg-[#0F1E30]/10'
              }`}
            >
              {activeAllocations.map((a) => (
                <div
                  key={a.asset_type}
                  title={`${a.label} ${a.weight_pct.toFixed(1)}%`}
                  style={{ width: `${a.weight_pct}%`, background: a.color }}
                  className="h-full"
                />
              ))}
            </div>
            {boxH >= 3 && (
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px]">
                {activeAllocations.map((a) => (
                  <span key={a.asset_type} className="inline-flex items-center gap-1 font-mono">
                    <span className="w-1.5 h-1.5 shrink-0" style={{ background: a.color }} />
                    <span className="muted-text text-[var(--muted-foreground)]">{a.label}</span>
                    <span className="font-semibold">{a.weight_pct.toFixed(0)}%</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 30-day Mini Sparkline */}
        {boxH >= 2 && (
          <div className="pt-0.5">
            <SparklineSvg
              values={sparkValues}
              strokeColor={sparkStroke}
              height={boxH >= 3 ? 38 : 26}
              darkSurface={isInk}
            />
          </div>
        )}

        {/* Platform Accounts Preview on tall cards (h >= 4) */}
        {boxH >= 4 && topPlatforms.length > 0 && (
          <div className="space-y-1 pt-1 border-t border-[var(--hairline)] card-divider">
            {topPlatforms.slice(0, boxH >= 5 ? 4 : 2).map((p) => (
              <div key={p.platform} className="flex items-center justify-between gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1.5 truncate font-medium">
                  <span className="w-1.5 h-1.5 shrink-0" style={{ background: p.color }} />
                  <span className="truncate">{p.platform}</span>
                </span>
                <div className="flex items-center gap-2 shrink-0 font-mono text-[10.5px]">
                  <span className="opacity-70">{p.weight_pct.toFixed(1)}%</span>
                  <span className="font-semibold">{formatMoney(p.net_cny, 'CNY', hideAmounts, true)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {boxH >= 2 && (
        <div className="shrink-0 flex items-center justify-between pt-1.5 border-t border-[var(--hairline)] card-divider text-[9.5px] nolan-label muted-text text-[var(--muted-foreground)]">
          <span>
            {topPlatforms.length} ACCOUNTS · {cardHoldings.length} ITEMS
          </span>
          <span>点击展开 ↗</span>
        </div>
      )}
    </div>
  );
}
