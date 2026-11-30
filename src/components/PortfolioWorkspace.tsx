import React, { useEffect, useMemo, useState } from 'react';
import {
  ASSET_TYPES,
  CARD_FINISHES,
  parseCardLayout,
  type AssetType,
  type PortfolioColorScheme,
  type Row,
} from '../../shared/schema';
import {
  cardNavSeries,
  computePortfolioSummary,
  currencySymbol,
  formatMoney,
  formatPct,
  formatPrice,
  formatQuantity,
  formatSignedMoney,
  pnlColor,
  type ValuedHolding,
} from '../lib/portfolio';
import { useStore } from '../lib/store';
import { HoldingImportModal } from './HoldingImportModal';
import { AllocationDonut, NavHistoryChart, SparklineSvg } from './PortfolioCharts';

interface PortfolioWorkspaceProps {
  card: Row;
  viewMode: 'desktop' | 'mobile';
  onClose: () => void;
  onOpenCardSettings: (card: Row) => void;
}

type SortKey = 'default' | 'market' | 'day_pct' | 'today_pnl' | 'total_pnl' | 'total_pct' | 'weight';

export function PortfolioWorkspace({
  card,
  viewMode,
  onClose,
  onOpenCardSettings,
}: PortfolioWorkspaceProps) {
  const {
    holdings,
    quotes,
    fxUsdCny,
    quotesLoading,
    quotesUpdatedAt,
    navPoints,
    refreshQuotes,
    recordNavNow,
    upsertRow,
    deleteRow,
    showToast,
  } = useStore();

  const layout = useMemo(() => parseCardLayout(card.layout_json), [card.layout_json]);
  const motif = useMemo(
    () => CARD_FINISHES.find((f) => f.id === (card.finish || 'default')) || CARD_FINISHES[0],
    [card.finish],
  );

  const hideAmounts = Boolean(layout.hide_amounts);
  const colorScheme: PortfolioColorScheme = layout.color_scheme || 'intl';

  const [narrowScreen, setNarrowScreen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false,
  );
  useEffect(() => {
    const onResize = () => setNarrowScreen(window.innerWidth < 640);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const isMobile = viewMode === 'mobile' || narrowScreen;

  // UI states
  const [typeFilter, setTypeFilter] = useState<AssetType | 'all'>('all');
  const [grouped, setGrouped] = useState(true);
  const [sortBy, setSortBy] = useState<SortKey>('market');
  const [searchQuery, setSearchQuery] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [importModalTab, setImportModalTab] = useState<'single' | 'batch' | null>(null);
  const [confirmDeleteHolding, setConfirmDeleteHolding] = useState<ValuedHolding | null>(null);

  // Inline editing cell state
  const [editingCell, setEditingCell] = useState<{
    rowId: string;
    field: 'quantity' | 'cost_price' | 'name' | 'platform';
    val: string;
  } | null>(null);

  // Inline card title edit
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(card.title || '');
  useEffect(() => setTitleDraft(card.title || ''), [card.id, card.title]);

  // Strategy notes state
  const [notes, setNotes] = useState(card.content_md || '');
  const notesDirty = notes !== (card.content_md || '');
  useEffect(() => setNotes(card.content_md || ''), [card.id, card.content_md]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const tag = (document.activeElement as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        setEditingCell(null);
        setEditingTitle(false);
        (document.activeElement as HTMLElement).blur();
        return;
      }
      if (confirmDeleteHolding) setConfirmDeleteHolding(null);
      else if (importModalTab) setImportModalTab(null);
      else onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmDeleteHolding, importModalTab, onClose]);

  const cardHoldings = useMemo(
    () => holdings.filter((h) => h.card_id === card.id),
    [holdings, card.id],
  );

  const summary = useMemo(
    () => computePortfolioSummary(cardHoldings, quotes, fxUsdCny),
    [cardHoldings, quotes, fxUsdCny],
  );

  const navSeries = useMemo(
    () => cardNavSeries(navPoints, card.id, summary.total_market_cny, summary.total_cost_cny),
    [navPoints, card.id, summary.total_market_cny, summary.total_cost_cny],
  );

  const filteredHoldings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = summary.holdings.filter((h) => {
      if (typeFilter !== 'all' && h.asset_type !== typeFilter) return false;
      if (!q) return true;
      return `${h.name} ${h.symbol} ${h.platform} ${h.note}`.toLowerCase().includes(q);
    });

    const cmp = (a: ValuedHolding, b: ValuedHolding) => {
      if (sortBy === 'market') return b.market_value_cny - a.market_value_cny;
      if (sortBy === 'day_pct') return b.day_change_pct - a.day_change_pct;
      if (sortBy === 'today_pnl') return b.today_pnl_cny - a.today_pnl_cny;
      if (sortBy === 'total_pnl') return b.total_pnl_cny - a.total_pnl_cny;
      if (sortBy === 'total_pct') return b.total_pnl_pct - a.total_pnl_pct;
      if (sortBy === 'weight') return b.weight_pct - a.weight_pct;
      return 0;
    };
    return sortBy === 'default' ? list : [...list].sort(cmp);
  }, [summary.holdings, typeFilter, searchQuery, sortBy]);

  function toggleHideAmounts() {
    const nextLayout = { ...layout };
    if (hideAmounts) delete nextLayout.hide_amounts;
    else nextLayout.hide_amounts = true;
    void upsertRow('Cards', { layout_json: JSON.stringify(nextLayout) }, card);
  }

  function toggleColorScheme() {
    const nextScheme: PortfolioColorScheme = colorScheme === 'intl' ? 'cn' : 'intl';
    void upsertRow('Cards', { layout_json: JSON.stringify({ ...layout, color_scheme: nextScheme }) }, card);
    showToast(nextScheme === 'intl' ? '已切换为涨绿跌红（美股习惯）' : '已切换为涨红跌绿（A股习惯）');
  }

  function commitCardTitle() {
    setEditingTitle(false);
    const trimmed = titleDraft.trim();
    if (trimmed && trimmed !== card.title) {
      void upsertRow('Cards', { title: trimmed }, card);
    } else {
      setTitleDraft(card.title || '');
    }
  }

  function commitCellEdit() {
    if (!editingCell) return;
    const { rowId, field, val } = editingCell;
    setEditingCell(null);
    const target = cardHoldings.find((r) => r.id === rowId);
    if (!target) return;

    if (field === 'quantity' || field === 'cost_price') {
      const num = parseFloat(val.replace(/,/g, ''));
      if (!Number.isFinite(num) || (field === 'quantity' && num <= 0) || num < 0) return;
      const nextStr = String(num);
      if (nextStr === target[field]) return;
      void upsertRow('Holdings', { [field]: nextStr }, target);
    } else {
      const trimmed = val.trim();
      if (trimmed === (target[field] || '').trim()) return;
      void upsertRow('Holdings', { [field]: trimmed }, target);
    }
  }

  const quoteTimeLabel = quotesUpdatedAt
    ? new Date(quotesUpdatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '未拉取';

  const activeAllocations = summary.allocations.filter((a) => a.market_value_cny > 0);

  // ---- Mobile Read-only View (per investment_plan.md) ----
  if (isMobile) {
    return (
      <div className="fixed inset-0 z-50 canvas-dunkirk flex flex-col overflow-hidden">
        <div className="h-[3px] w-full shrink-0" style={{ background: motif.dot }} />
        <header className="px-4 h-13 border-b border-[var(--hairline)] bg-[#ECF0F4]/95 backdrop-blur-xl flex items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="dunkirk-btn bg-white px-2.5 py-1 nolan-label text-[10px] font-semibold cursor-pointer"
          >
            ← 返回
          </button>
          <span className="nolan-title text-sm font-bold truncate text-[#0F1E30]">
            {card.title || '投资监控'}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={toggleHideAmounts}
              className="dunkirk-btn bg-white px-2 py-1 nolan-label text-[10px] font-semibold cursor-pointer"
            >
              {hideAmounts ? '显示' : '隐藏'}
            </button>
            <button
              type="button"
              onClick={() => void refreshQuotes(true)}
              className="dunkirk-btn bg-white px-2 py-1 nolan-label text-[10px] font-semibold cursor-pointer"
            >
              {quotesLoading ? '…' : '刷新'}
            </button>
          </div>
        </header>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* Mobile Summary Card */}
          <div className="bg-white border border-[var(--hairline-strong)] rounded-[3px] p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="nolan-label text-[9px] text-[var(--muted-foreground)]">总市值 (CNY)</div>
                <div className="font-mono text-2xl font-bold text-[#0F1E30] mt-0.5">
                  {formatMoney(summary.total_market_cny, 'CNY', hideAmounts)}
                </div>
              </div>
              <span className="font-mono text-[10px] text-[var(--muted-foreground)]">
                USD/CNY {fxUsdCny.toFixed(4)}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-2 border-t border-[var(--hairline)] font-mono">
              <div>
                <div className="nolan-label text-[9px] text-[var(--muted-foreground)]">今日盈亏</div>
                <div
                  className="text-xs font-bold mt-0.5"
                  style={{ color: pnlColor(summary.today_pnl_cny, colorScheme) }}
                >
                  {formatSignedMoney(summary.today_pnl_cny, 'CNY', hideAmounts)} ({formatPct(summary.today_pnl_pct)})
                </div>
              </div>
              <div>
                <div className="nolan-label text-[9px] text-[var(--muted-foreground)]">累计盈亏</div>
                <div
                  className="text-xs font-bold mt-0.5"
                  style={{ color: pnlColor(summary.total_pnl_cny, colorScheme) }}
                >
                  {formatSignedMoney(summary.total_pnl_cny, 'CNY', hideAmounts)} ({formatPct(summary.total_pnl_pct)})
                </div>
              </div>
            </div>

            {activeAllocations.length > 0 && (
              <div className="h-1.5 w-full rounded-[1px] overflow-hidden flex bg-[#0F1E30]/10">
                {activeAllocations.map((a) => (
                  <div key={a.asset_type} style={{ width: `${a.weight_pct}%`, background: a.color }} />
                ))}
              </div>
            )}

            {navSeries.length >= 2 && (
              <SparklineSvg
                values={navSeries.map((p) => p.total_cny)}
                strokeColor={pnlColor(summary.total_pnl_cny, colorScheme)}
                height={36}
              />
            )}
          </div>

          {/* Mobile Read-Only Grouped Holdings */}
          {ASSET_TYPES.map((meta) => {
            const group = summary.holdings.filter((h) => h.asset_type === meta.id);
            if (!group.length) return null;
            const alloc = summary.allocations.find((a) => a.asset_type === meta.id)!;
            return (
              <div key={meta.id} className="bg-white border border-[var(--hairline)] rounded-[3px] overflow-hidden">
                <div className="px-3.5 py-2 bg-[#ECF0F4]/60 border-b border-[var(--hairline)] flex items-center justify-between text-xs">
                  <div className="flex items-center gap-1.5 font-bold text-[#0F1E30]">
                    <span className="w-2 h-2" style={{ background: meta.color }} />
                    <span>{meta.label}</span>
                    <span className="font-mono text-[10.5px] font-normal text-[var(--muted-foreground)]">
                      {alloc.weight_pct.toFixed(1)}%
                    </span>
                  </div>
                  <span className="font-mono text-xs font-semibold">
                    {formatMoney(alloc.market_value_cny, 'CNY', hideAmounts)}
                  </span>
                </div>
                <div className="divide-y divide-[var(--hairline)]">
                  {group.map((h) => (
                    <div key={h.row.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-semibold text-[#0F1E30] truncate">{h.name}</div>
                        <div className="font-mono text-[10.5px] text-[var(--muted-foreground)]">
                          {h.symbol} · 现价 {formatPrice(h.price, h.asset_type, h.currency)} (
                          <span style={{ color: pnlColor(h.day_change_pct, colorScheme) }}>
                            {formatPct(h.day_change_pct)}
                          </span>
                          )
                        </div>
                      </div>
                      <div className="text-right font-mono shrink-0">
                        <div className="font-semibold text-[#0F1E30]">
                          {formatMoney(h.market_value_cny, 'CNY', hideAmounts)}
                        </div>
                        <div
                          className="text-[10.5px]"
                          style={{ color: pnlColor(h.total_pnl_cny, colorScheme) }}
                        >
                          {hideAmounts ? '' : `${formatSignedMoney(h.total_pnl_cny, 'CNY')} · `}
                          {formatPct(h.total_pnl_pct)}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // ---- Desktop Full-Screen Investment Workbench ----
  const groupsToRender: { id: string; label: string; color: string; items: ValuedHolding[] }[] = grouped
    ? ASSET_TYPES.map((m) => ({
        id: m.id,
        label: m.label,
        color: m.color,
        items: filteredHoldings.filter((h) => h.asset_type === m.id),
      })).filter((g) => g.items.length > 0)
    : [{ id: 'all', label: '全部持仓', color: '#0F1E30', items: filteredHoldings }];

  return (
    <div className="fixed inset-0 z-50 canvas-dunkirk flex flex-col overflow-hidden">
      <div className="h-[3px] w-full shrink-0" style={{ background: motif.dot }} />

      {/* Workspace Top Bar */}
      <header className="px-5 h-14 border-b border-[var(--hairline)] bg-[#ECF0F4]/92 backdrop-blur-xl flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onClose}
            className="dunkirk-btn bg-white/90 hover:bg-white px-3 py-1.5 nolan-label text-[10px] font-semibold text-[#0F1E30] cursor-pointer shrink-0"
          >
            ← 画布
          </button>

          <div className="flex items-center gap-2 min-w-0">
            <span className="w-2 h-2 shrink-0" style={{ background: motif.dot }} />
            {card.tag && (
              <span className="nolan-label text-[10px] font-semibold text-[var(--muted-foreground)] shrink-0">
                {card.tag}
              </span>
            )}
            {editingTitle ? (
              <input
                type="text"
                autoFocus
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={commitCardTitle}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitCardTitle();
                }}
                className="bg-white border border-[#0F1E30] rounded-[2px] px-2 py-0.5 nolan-title text-sm font-bold text-[#0F1E30] focus:outline-none"
              />
            ) : (
              <h1
                onClick={() => setEditingTitle(true)}
                title="点击修改标题"
                className="nolan-title text-sm sm:text-base font-bold text-[#0F1E30] truncate cursor-pointer hover:underline"
              >
                {card.title || '投资监控'}
              </h1>
            )}
          </div>

          <span className="hidden lg:inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[2px] bg-white/75 border border-[var(--hairline)] font-mono text-[10.5px] text-[var(--muted-foreground)] shrink-0">
            <span className={`w-1.5 h-1.5 rounded-full ${quotesLoading ? 'bg-[#25548A] animate-pulse' : 'bg-[#2A7A68]'}`} />
            <span>{quotesLoading ? '拉取行情中…' : `行情 ${quoteTimeLabel}`}</span>
            <span>· USD/CNY {fxUsdCny.toFixed(4)}</span>
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => void refreshQuotes(true)}
            disabled={quotesLoading}
            title="强制跳过缓存拉取最新实时行情"
            className="dunkirk-btn bg-white/90 hover:bg-white px-2.5 py-1.5 nolan-label text-[10px] font-semibold text-[#0F1E30] cursor-pointer disabled:opacity-50"
          >
            {quotesLoading ? '刷新中…' : '刷新行情'}
          </button>

          <button
            type="button"
            onClick={toggleColorScheme}
            title="切换涨跌颜色习惯"
            className="dunkirk-btn bg-white/90 hover:bg-white px-2.5 py-1.5 nolan-label text-[10px] font-semibold text-[#0F1E30] cursor-pointer"
          >
            {colorScheme === 'intl' ? '涨绿跌红' : '涨红跌绿'}
          </button>

          <button
            type="button"
            onClick={toggleHideAmounts}
            title="隐藏金额与份额，保留涨跌幅与占比"
            className={`dunkirk-btn px-2.5 py-1.5 nolan-label text-[10px] font-semibold cursor-pointer ${
              hideAmounts
                ? 'bg-[#D94E28] border-[#D94E28] text-white'
                : 'bg-white/90 hover:bg-white text-[#0F1E30]'
            }`}
          >
            {hideAmounts ? '金额已隐藏' : '隐藏金额'}
          </button>

          <button
            type="button"
            onClick={() => setImportModalTab('batch')}
            className="dunkirk-btn bg-white/90 hover:bg-white px-2.5 py-1.5 nolan-label text-[10px] font-semibold text-[#25548A] cursor-pointer"
          >
            批量导入
          </button>

          <button
            type="button"
            onClick={() => setImportModalTab('single')}
            className="bg-[#0F1E30] hover:bg-[#D94E28] text-white px-3.5 py-1.5 rounded-[2px] nolan-label text-[10px] font-semibold transition cursor-pointer"
          >
            + 添加持仓
          </button>

          <button
            type="button"
            onClick={() => setSidebarOpen((v) => !v)}
            title="展开/收起右侧图表栏"
            className="dunkirk-btn bg-white/90 hover:bg-white px-2 py-1.5 nolan-label text-[10px] font-semibold cursor-pointer"
          >
            {sidebarOpen ? '收起侧栏' : '图表侧栏'}
          </button>

          <button
            type="button"
            onClick={() => onOpenCardSettings(card)}
            title="模块外观与画布设置"
            className="dunkirk-btn bg-white/90 hover:bg-white p-1.5 text-[#0F1E30] cursor-pointer"
          >
            <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
        </div>
      </header>

      {/* Summary Strip */}
      <section className="px-5 py-3.5 border-b border-[var(--hairline)] bg-white/85 grid grid-cols-1 md:grid-cols-4 gap-4 shrink-0">
        <div>
          <div className="nolan-label text-[9.5px] font-semibold text-[var(--muted-foreground)]">
            TOTAL MARKET VALUE · 总市值
          </div>
          <div className="font-mono text-2xl font-bold text-[#0F1E30] mt-0.5">
            {formatMoney(summary.total_market_cny, 'CNY', hideAmounts)}
          </div>
          <div className="font-mono text-[11px] text-[var(--muted-foreground)] mt-0.5">
            总投入成本 {formatMoney(summary.total_cost_cny, 'CNY', hideAmounts)}
          </div>
        </div>

        <div>
          <div className="nolan-label text-[9.5px] font-semibold text-[var(--muted-foreground)]">
            TODAY P&amp;L · 今日预估盈亏
          </div>
          <div
            className="font-mono text-xl font-bold mt-0.5"
            style={{ color: pnlColor(summary.today_pnl_cny, colorScheme) }}
          >
            {formatSignedMoney(summary.today_pnl_cny, 'CNY', hideAmounts)}
          </div>
          <div
            className="font-mono text-xs font-semibold mt-0.5"
            style={{ color: pnlColor(summary.today_pnl_pct, colorScheme) }}
          >
            {formatPct(summary.today_pnl_pct)}
          </div>
        </div>

        <div>
          <div className="nolan-label text-[9.5px] font-semibold text-[var(--muted-foreground)]">
            TOTAL P&amp;L · 累计持仓盈亏
          </div>
          <div
            className="font-mono text-xl font-bold mt-0.5"
            style={{ color: pnlColor(summary.total_pnl_cny, colorScheme) }}
          >
            {formatSignedMoney(summary.total_pnl_cny, 'CNY', hideAmounts)}
          </div>
          <div
            className="font-mono text-xs font-semibold mt-0.5"
            style={{ color: pnlColor(summary.total_pnl_pct, colorScheme) }}
          >
            收益率 {formatPct(summary.total_pnl_pct)}
          </div>
        </div>

        <div className="flex flex-col justify-center gap-1.5">
          <div className="flex items-center justify-between nolan-label text-[9.5px] font-semibold text-[var(--muted-foreground)]">
            <span>ALLOCATION · 类型分布</span>
            <span className="font-mono">{summary.holdings.length} 笔</span>
          </div>
          <div className="h-2.5 w-full rounded-[2px] overflow-hidden flex bg-[#0F1E30]/10">
            {activeAllocations.map((a) => (
              <div
                key={a.asset_type}
                title={`${a.label} ${a.weight_pct.toFixed(1)}%`}
                style={{ width: `${a.weight_pct}%`, background: a.color }}
                className="h-full transition-all duration-300"
              />
            ))}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10.5px] font-mono">
            {summary.allocations.map((a) => (
              <span key={a.asset_type} className="inline-flex items-center gap-1">
                <span className="w-2 h-2" style={{ background: a.color }} />
                <span className="text-[var(--muted-foreground)]">{a.label}</span>
                <span className="font-semibold text-[#0F1E30]">{a.weight_pct.toFixed(1)}%</span>
              </span>
            ))}
          </div>
        </div>
      </section>

      {/* Main Content + Right Sidebar */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left: Holdings Table */}
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
          {/* Filter & Sort Toolbar */}
          <div className="px-5 py-2.5 border-b border-[var(--hairline)] bg-[#ECF0F4]/60 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => setTypeFilter('all')}
                className={`px-2.5 py-1 rounded-[2px] nolan-label text-[10px] font-semibold cursor-pointer transition ${
                  typeFilter === 'all'
                    ? 'bg-[#0F1E30] text-white'
                    : 'bg-white border border-[var(--hairline)] text-[#0F1E30]'
                }`}
              >
                全部 {summary.holdings.length}
              </button>
              {ASSET_TYPES.map((t) => {
                const cnt = summary.holdings.filter((h) => h.asset_type === t.id).length;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTypeFilter(t.id)}
                    className={`px-2.5 py-1 rounded-[2px] text-[11px] font-medium flex items-center gap-1.5 cursor-pointer transition ${
                      typeFilter === t.id
                        ? 'bg-[#0F1E30] text-white'
                        : 'bg-white border border-[var(--hairline)] text-[#0F1E30]'
                    }`}
                  >
                    <span className="w-1.5 h-1.5" style={{ background: t.color }} />
                    <span>{t.label}</span>
                    <span className="font-mono text-[10px] opacity-70">{cnt}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2">
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="筛选名称 / 代码 / 平台…"
                className="w-40 bg-white border border-[var(--hairline-strong)] rounded-[2px] px-2.5 py-1 text-xs focus:outline-none focus:border-[#0F1E30]"
              />

              <label className="flex items-center gap-1.5 text-xs text-[#0F1E30] cursor-pointer select-none">
                <input type="checkbox" checked={grouped} onChange={(e) => setGrouped(e.target.checked)} />
                <span>按类型分组</span>
              </label>

              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortKey)}
                className="bg-white border border-[var(--hairline-strong)] rounded-[2px] px-2 py-1 text-xs text-[#0F1E30]"
              >
                <option value="market">按市值排序 ↓</option>
                <option value="weight">按仓位占比 ↓</option>
                <option value="day_pct">按今日涨跌幅 ↓</option>
                <option value="today_pnl">按今日盈亏额 ↓</option>
                <option value="total_pnl">按累计盈亏额 ↓</option>
                <option value="total_pct">按累计收益率 ↓</option>
                <option value="default">添加顺序</option>
              </select>
            </div>
          </div>

          {/* Table Scroll Container */}
          <div className="flex-1 overflow-auto p-5">
            {cardHoldings.length === 0 ? (
              <div className="h-full min-h-[280px] bg-white border border-dashed border-[var(--hairline-strong)] rounded-[3px] flex flex-col items-center justify-center text-center p-8 gap-3">
                <p className="nolan-display text-xs font-bold text-[#0F1E30]">NO POSITIONS YET</p>
                <p className="text-xs text-[var(--muted-foreground)] max-w-md leading-relaxed">
                  支持场外基金、银行黄金（Au99.99 人民币/克）、美股与 A股 / ETF。可逐条添加，也可按「代码 数量 成本」一次批量粘贴全部原始仓位。
                </p>
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setImportModalTab('batch')}
                    className="bg-[#25548A] hover:bg-[#0F1E30] text-white px-4 py-2 rounded-[2px] nolan-label text-[10px] font-semibold transition cursor-pointer"
                  >
                    批量粘贴导入
                  </button>
                  <button
                    type="button"
                    onClick={() => setImportModalTab('single')}
                    className="dunkirk-btn bg-white px-4 py-2 nolan-label text-[10px] font-semibold cursor-pointer"
                  >
                    + 单条添加
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-5">
                {groupsToRender.map((group) => {
                  const groupMarket = group.items.reduce((s, h) => s + h.market_value_cny, 0);
                  const groupToday = group.items.reduce((s, h) => s + h.today_pnl_cny, 0);
                  const groupTotal = group.items.reduce((s, h) => s + h.total_pnl_cny, 0);
                  const groupWeight =
                    summary.total_market_cny > 0 ? (groupMarket / summary.total_market_cny) * 100 : 0;

                  return (
                    <div
                      key={group.id}
                      className="bg-white border border-[var(--hairline-strong)] rounded-[3px] shadow-[var(--card-shadow)] overflow-hidden"
                    >
                      {grouped && (
                        <div className="px-4 py-2.5 bg-[#ECF0F4]/65 border-b border-[var(--hairline)] flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2">
                            <span className="w-2.5 h-2.5 rounded-[1px]" style={{ background: group.color }} />
                            <span className="font-bold text-[#0F1E30]">{group.label}</span>
                            <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                              {group.items.length} 项 · 仓位 {groupWeight.toFixed(1)}%
                            </span>
                          </div>
                          <div className="flex items-center gap-4 font-mono text-[11.5px]">
                            <span>
                              市值 <strong>{formatMoney(groupMarket, 'CNY', hideAmounts)}</strong>
                            </span>
                            <span style={{ color: pnlColor(groupToday, colorScheme) }}>
                              今日 {formatSignedMoney(groupToday, 'CNY', hideAmounts)}
                            </span>
                            <span style={{ color: pnlColor(groupTotal, colorScheme) }}>
                              累计 {formatSignedMoney(groupTotal, 'CNY', hideAmounts)}
                            </span>
                          </div>
                        </div>
                      )}

                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="border-b border-[var(--hairline)] bg-[#ECF0F4]/25 nolan-label text-[9.5px] text-[var(--muted-foreground)]">
                              <th className="py-2.5 px-3.5">名称 / 代码</th>
                              <th className="py-2.5 px-3 text-right">现价</th>
                              <th className="py-2.5 px-3 text-right">今日涨跌</th>
                              <th className="py-2.5 px-3 text-right" title="点击数字可直接修改">
                                数量 ✎
                              </th>
                              <th className="py-2.5 px-3 text-right" title="点击数字可直接修改">
                                成本单价 ✎
                              </th>
                              <th className="py-2.5 px-3 text-right">市值 (CNY)</th>
                              <th className="py-2.5 px-3 text-right">今日盈亏</th>
                              <th className="py-2.5 px-3 text-right">累计盈亏 / 收益率</th>
                              <th className="py-2.5 px-3 text-right">仓位占比</th>
                              <th className="py-2.5 px-2.5 text-right"></th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--hairline)]">
                            {group.items.map((h) => {
                              const meta = ASSET_TYPES.find((t) => t.id === h.asset_type) || ASSET_TYPES[0];
                              const isEditingQty =
                                editingCell?.rowId === h.row.id && editingCell.field === 'quantity';
                              const isEditingCost =
                                editingCell?.rowId === h.row.id && editingCell.field === 'cost_price';
                              const isEditingName =
                                editingCell?.rowId === h.row.id && editingCell.field === 'name';
                              const isEditingPlat =
                                editingCell?.rowId === h.row.id && editingCell.field === 'platform';

                              return (
                                <tr key={h.row.id} className="hover:bg-[#ECF0F4]/35 group/row transition">
                                  {/* Name + Symbol + Platform */}
                                  <td className="py-2.5 px-3.5 max-w-[230px]">
                                    <div className="flex items-center gap-1.5">
                                      {!grouped && (
                                        <span
                                          className="w-1.5 h-1.5 shrink-0"
                                          style={{ background: meta.color }}
                                          title={meta.label}
                                        />
                                      )}
                                      {isEditingName ? (
                                        <input
                                          type="text"
                                          autoFocus
                                          value={editingCell.val}
                                          onChange={(e) =>
                                            setEditingCell({ ...editingCell, val: e.target.value })
                                          }
                                          onBlur={commitCellEdit}
                                          onKeyDown={(e) => {
                                            if (e.key === 'Enter') commitCellEdit();
                                          }}
                                          className="w-full bg-white border border-[#0F1E30] rounded-[2px] px-1.5 py-0.5 text-xs font-semibold"
                                        />
                                      ) : (
                                        <span
                                          onClick={() =>
                                            setEditingCell({
                                              rowId: h.row.id,
                                              field: 'name',
                                              val: h.name,
                                            })
                                          }
                                          title="点击修改显示名称"
                                          className="font-semibold text-[#0F1E30] truncate cursor-pointer hover:underline"
                                        >
                                          {h.name}
                                        </span>
                                      )}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5 mt-0.5 font-mono text-[10.5px] text-[var(--muted-foreground)]">
                                      <span>{h.symbol}</span>
                                      {h.currency === 'USD' && (
                                        <span className="px-1 rounded-[2px] bg-[#2A7A68]/12 text-[#2A7A68] text-[9.5px] font-semibold">
                                          USD
                                        </span>
                                      )}
                                      {h.asset_type === 'fund' && h.price_source && (
                                        <span
                                          className={`px-1 rounded-[2px] text-[9.5px] ${
                                            h.price_source === 'est'
                                              ? 'bg-[#25548A]/12 text-[#25548A]'
                                              : 'bg-[#0F1E30]/8 text-[var(--muted-foreground)]'
                                          }`}
                                          title={
                                            h.price_source === 'est'
                                              ? `盘中实时估值 (${h.quote_updated_at})`
                                              : `官方单位净值 (${h.quote_updated_at})`
                                          }
                                        >
                                          {h.price_source === 'est' ? '盘中估' : '净值'}
                                        </span>
                                      )}
                                      {isEditingPlat ? (
                                        <input
                                          type="text"
                                          autoFocus
                                          value={editingCell.val}
                                          onChange={(e) =>
                                            setEditingCell({ ...editingCell, val: e.target.value })
                                          }
                                          onBlur={commitCellEdit}
                                          onKeyDown={(e) => {
                                            if (e.key === 'Enter') commitCellEdit();
                                          }}
                                          placeholder="平台…"
                                          className="w-20 bg-white border border-[#0F1E30] rounded-[2px] px-1 py-0 text-[10px]"
                                        />
                                      ) : h.platform ? (
                                        <span
                                          onClick={() =>
                                            setEditingCell({
                                              rowId: h.row.id,
                                              field: 'platform',
                                              val: h.platform,
                                            })
                                          }
                                          title="点击修改平台"
                                          className="px-1 border border-[var(--hairline)] rounded-[2px] bg-[#ECF0F4]/60 text-[10px] cursor-pointer"
                                        >
                                          {h.platform}
                                        </span>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setEditingCell({ rowId: h.row.id, field: 'platform', val: '' })
                                          }
                                          className="opacity-0 group-hover/row:opacity-70 hover:!opacity-100 text-[10px] cursor-pointer"
                                        >
                                          +平台
                                        </button>
                                      )}
                                    </div>
                                  </td>

                                  {/* Live Price */}
                                  <td className="py-2.5 px-3 text-right font-mono font-medium text-[#0F1E30]">
                                    {formatPrice(h.price, h.asset_type, h.currency)}
                                  </td>

                                  {/* Day Change % */}
                                  <td
                                    className="py-2.5 px-3 text-right font-mono font-semibold"
                                    style={{ color: pnlColor(h.day_change_pct, colorScheme) }}
                                  >
                                    {h.quote_ok ? formatPct(h.day_change_pct) : '—'}
                                  </td>

                                  {/* Quantity (inline editable) */}
                                  <td className="py-2.5 px-3 text-right font-mono">
                                    {isEditingQty ? (
                                      <input
                                        type="number"
                                        step="any"
                                        autoFocus
                                        value={editingCell.val}
                                        onChange={(e) =>
                                          setEditingCell({ ...editingCell, val: e.target.value })
                                        }
                                        onBlur={commitCellEdit}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') commitCellEdit();
                                        }}
                                        className="w-24 text-right bg-white border border-[#0F1E30] rounded-[2px] px-1.5 py-0.5 text-xs"
                                      />
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setEditingCell({
                                            rowId: h.row.id,
                                            field: 'quantity',
                                            val: String(h.quantity),
                                          })
                                        }
                                        title="点击修改持有数量"
                                        className="px-1.5 py-0.5 rounded-[2px] hover:bg-[#0F1E30]/8 cursor-pointer font-mono"
                                      >
                                        {formatQuantity(h.quantity, hideAmounts)}
                                        {!hideAmounts && (
                                          <span className="text-[10px] text-[var(--muted-foreground)] ml-0.5">
                                            {meta.unit}
                                          </span>
                                        )}
                                      </button>
                                    )}
                                  </td>

                                  {/* Cost Price (inline editable) */}
                                  <td className="py-2.5 px-3 text-right font-mono">
                                    {isEditingCost ? (
                                      <input
                                        type="number"
                                        step="any"
                                        autoFocus
                                        value={editingCell.val}
                                        onChange={(e) =>
                                          setEditingCell({ ...editingCell, val: e.target.value })
                                        }
                                        onBlur={commitCellEdit}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') commitCellEdit();
                                        }}
                                        className="w-24 text-right bg-white border border-[#0F1E30] rounded-[2px] px-1.5 py-0.5 text-xs"
                                      />
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setEditingCell({
                                            rowId: h.row.id,
                                            field: 'cost_price',
                                            val: String(h.cost_price),
                                          })
                                        }
                                        title="点击修改成本单价"
                                        className="px-1.5 py-0.5 rounded-[2px] hover:bg-[#0F1E30]/8 cursor-pointer font-mono text-[var(--muted-foreground)]"
                                      >
                                        {currencySymbol(h.currency)}
                                        {h.cost_price.toFixed(h.asset_type === 'fund' ? 4 : 2)}
                                      </button>
                                    )}
                                  </td>

                                  {/* Market Value CNY */}
                                  <td className="py-2.5 px-3 text-right font-mono">
                                    <div className="font-semibold text-[#0F1E30]">
                                      {formatMoney(h.market_value_cny, 'CNY', hideAmounts)}
                                    </div>
                                    {h.currency === 'USD' && !hideAmounts && (
                                      <div className="text-[10px] text-[var(--muted-foreground)]">
                                        {formatMoney(h.market_value_native, 'USD')}
                                      </div>
                                    )}
                                  </td>

                                  {/* Today PnL */}
                                  <td
                                    className="py-2.5 px-3 text-right font-mono font-medium"
                                    style={{ color: pnlColor(h.today_pnl_cny, colorScheme) }}
                                  >
                                    {formatSignedMoney(h.today_pnl_cny, 'CNY', hideAmounts)}
                                  </td>

                                  {/* Total PnL + Return % */}
                                  <td className="py-2.5 px-3 text-right font-mono">
                                    <div
                                      className="font-semibold"
                                      style={{ color: pnlColor(h.total_pnl_cny, colorScheme) }}
                                    >
                                      {formatSignedMoney(h.total_pnl_cny, 'CNY', hideAmounts)}
                                    </div>
                                    <div
                                      className="text-[10.5px]"
                                      style={{ color: pnlColor(h.total_pnl_pct, colorScheme) }}
                                    >
                                      {formatPct(h.total_pnl_pct)}
                                    </div>
                                  </td>

                                  {/* Weight % */}
                                  <td className="py-2.5 px-3 text-right font-mono w-24">
                                    <div className="text-[#0F1E30] font-medium">{h.weight_pct.toFixed(1)}%</div>
                                    <div className="h-1 w-14 ml-auto mt-1 rounded-[1px] bg-[#0F1E30]/10 overflow-hidden">
                                      <div
                                        className="h-full"
                                        style={{ width: `${Math.min(100, h.weight_pct)}%`, background: meta.color }}
                                      />
                                    </div>
                                  </td>

                                  {/* Delete */}
                                  <td className="py-2.5 px-2.5 text-right">
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteHolding(h)}
                                      title="删除该持仓"
                                      className="opacity-0 group-hover/row:opacity-100 px-1.5 py-0.5 rounded-[2px] text-[10px] text-[#D94E28] hover:bg-[#D94E28] hover:text-white transition cursor-pointer"
                                    >
                                      删除
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right Sidebar: Allocation Donut + Net Worth Curve + Notes */}
        {sidebarOpen && (
          <aside className="w-88 xl:w-96 border-l border-[var(--hairline)] bg-white/92 overflow-y-auto p-5 space-y-6 shrink-0">
            <div className="space-y-2.5">
              <span className="nolan-label text-[10px] font-bold text-[#0F1E30] block">
                ASSET ALLOCATION · 资产配置
              </span>
              <AllocationDonut
                allocations={summary.allocations}
                totalMarketCny={summary.total_market_cny}
                hideAmounts={hideAmounts}
              />
            </div>

            <div className="pt-4 border-t border-[var(--hairline)] space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="nolan-label text-[10px] font-bold text-[#0F1E30]">
                  NET WORTH · 净值历史
                </span>
                <button
                  type="button"
                  onClick={() => void recordNavNow()}
                  title="Worker 每个交易日 15:30 与 05:05 自动记录快照；也可点击立即记录今日净值"
                  className="text-[10.5px] text-[#25548A] hover:underline cursor-pointer"
                >
                  立即记录快照
                </button>
              </div>
              <NavHistoryChart
                series={navSeries}
                hideAmounts={hideAmounts}
                colorScheme={colorScheme}
              />
              <p className="text-[10.5px] text-[var(--muted-foreground)] leading-relaxed">
                定时快照：每个交易日 15:30（A股/黄金收盘）与次日 05:05（美股收盘及场外基金净值更新后）自动写入 KV。
              </p>
            </div>

            <div className="pt-4 border-t border-[var(--hairline)] space-y-2">
              <div className="flex items-center justify-between">
                <span className="nolan-label text-[10px] font-bold text-[#0F1E30]">
                  STRATEGY NOTES · 投资备忘
                </span>
                {notesDirty && (
                  <button
                    type="button"
                    onClick={() => {
                      void upsertRow('Cards', { content_md: notes }, card);
                      showToast('投资备忘已保存');
                    }}
                    className="px-2 py-0.5 rounded-[2px] bg-[#0F1E30] text-white nolan-label text-[9.5px] font-semibold cursor-pointer"
                  >
                    保存
                  </button>
                )}
              </div>
              <textarea
                rows={5}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    void upsertRow('Cards', { content_md: notes }, card);
                    showToast('投资备忘已保存');
                  }
                }}
                placeholder="记录目标仓位配比、定投纪律、调仓备注（Ctrl+Enter 保存）…"
                className="w-full bg-[#ECF0F4]/45 border border-[var(--hairline-strong)] rounded-[2px] p-2.5 text-xs leading-relaxed focus:outline-none focus:bg-white focus:border-[#0F1E30]"
              />
            </div>
          </aside>
        )}
      </div>

      {importModalTab && (
        <HoldingImportModal
          cardId={card.id}
          existingHoldings={cardHoldings}
          initialTab={importModalTab}
          onClose={() => setImportModalTab(null)}
        />
      )}

      {confirmDeleteHolding && (
        <div
          onClick={() => setConfirmDeleteHolding(null)}
          className="fixed inset-0 z-[75] bg-[#0F1E30]/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xs bg-white border border-[var(--hairline-strong)] rounded-[3px] shadow-2xl p-5 space-y-4"
          >
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-[#0F1E30]">移除该笔持仓？</h3>
              <p className="text-xs text-[var(--muted-foreground)]">
                将从当前组合移除「{confirmDeleteHolding.name} ({confirmDeleteHolding.symbol})」。
              </p>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteHolding(null)}
                className="dunkirk-btn bg-white px-3 py-1.5 nolan-label text-[10px] font-semibold cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = confirmDeleteHolding.row;
                  setConfirmDeleteHolding(null);
                  void deleteRow('Holdings', target);
                  showToast('持仓已移除');
                }}
                className="bg-[#D94E28] text-white px-4 py-1.5 rounded-[2px] nolan-label text-[10px] font-semibold cursor-pointer"
              >
                确认移除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
