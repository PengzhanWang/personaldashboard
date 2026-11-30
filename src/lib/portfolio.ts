import {
  ASSET_TYPES,
  inferAssetFromInput,
  inferCurrency,
  isLiveQuotedHolding,
  isValidAssetType,
  normalizeHoldingSymbol,
  type AssetType,
  type CurrencyCode,
  type NavPoint,
  type PortfolioColorScheme,
  type QuoteItem,
  type Row,
} from '../../shared/schema';

export interface ValuedHolding {
  row: Row;
  asset_type: AssetType;
  symbol: string;
  name: string;
  platform: string;
  note: string;
  currency: CurrencyCode;
  quantity: number;
  cost_price: number;
  market_price: number;
  apr: number;
  apr_date: string;
  apr_daily_cny: number;
  apr_accrued_cny: number;
  price: number;
  prev_close: number;
  day_change_pct: number;
  price_source?: 'live' | 'est' | 'nav' | 'manual';
  quote_ok: boolean;
  quote_updated_at: string;
  fx_rate: number;
  is_live: boolean;
  is_liability: boolean;
  is_cash_like: boolean;
  is_manual_valuation: boolean;
  market_value_native: number;
  cost_basis_native: number;
  market_value_cny: number;
  cost_basis_cny: number;
  today_pnl_cny: number;
  total_pnl_cny: number;
  total_pnl_pct: number;
  weight_pct: number;
}

export interface AssetAllocationItem {
  asset_type: AssetType;
  label: string;
  short: string;
  color: string;
  count: number;
  market_value_cny: number;
  cost_basis_cny: number;
  today_pnl_cny: number;
  total_pnl_cny: number;
  weight_pct: number;
}

export interface PlatformAllocationItem {
  platform: string;
  color: string;
  count: number;
  gross_assets_cny: number;
  debt_cny: number;
  net_cny: number;
  today_pnl_cny: number;
  total_pnl_cny: number;
  weight_pct: number;
}

export interface PortfolioSummary {
  holdings: ValuedHolding[];
  assets: ValuedHolding[];
  liabilities: ValuedHolding[];
  /** 总资产（不含负债扣减，折合人民币） */
  total_assets_cny: number;
  /** 总负债（折合人民币） */
  total_debt_cny: number;
  /** 净资产 = 总资产 - 总负债（折合人民币） */
  net_worth_cny: number;
  /** 兼容别名：等于 total_assets_cny */
  total_market_cny: number;
  /** 灵活现金合计（折合人民币） */
  liquid_cash_cny: number;
  /** 灵活现金占总资产比例 */
  liquid_cash_pct: number;
  /** 投资类资产当前市值（不含现金与负债） */
  invested_market_cny: number;
  /** 投资类资产投入成本（不含现金与负债） */
  invested_cost_cny: number;
  /** 兼容别名：等于 invested_cost_cny */
  total_cost_cny: number;
  today_pnl_cny: number;
  today_pnl_pct: number;
  total_pnl_cny: number;
  total_pnl_pct: number;
  cny_assets_cny: number;
  usd_assets_cny: number;
  usd_assets_usd: number;
  usd_weight_pct: number;
  allocations: AssetAllocationItem[];
  platform_allocations: PlatformAllocationItem[];
}

const PLATFORM_COLOR_PRESETS: Record<string, string> = {
  招商银行: '#B84A39',
  招行: '#B84A39',
  IBKR: '#2A7A68',
  盈透证券: '#2A7A68',
  盈透: '#2A7A68',
  支付宝: '#25548A',
  微信: '#2E7D5B',
  微信支付: '#2E7D5B',
  富途: '#D97724',
  天天基金: '#C48A2C',
  工商银行: '#9E3A3A',
  建设银行: '#2C5C97',
  中国银行: '#8C3B3B',
  农业银行: '#2F7A65',
  未分配账户: '#60768C',
};

const PLATFORM_FALLBACK_COLORS = ['#25548A', '#2A7A68', '#C48A2C', '#7C4D8B', '#4A7C9B', '#B84A39', '#5B6E9C'];

export function platformColor(name: string): string {
  const key = (name || '').trim() || '未分配账户';
  if (PLATFORM_COLOR_PRESETS[key]) return PLATFORM_COLOR_PRESETS[key];
  for (const [presetKey, color] of Object.entries(PLATFORM_COLOR_PRESETS)) {
    if (key.includes(presetKey)) return color;
  }
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return PLATFORM_FALLBACK_COLORS[hash % PLATFORM_FALLBACK_COLORS.length];
}

export function holdingQuoteKey(row: Record<string, string>): string {
  const type: AssetType = isValidAssetType(row.asset_type) ? row.asset_type : 'fund';
  const sym = normalizeHoldingSymbol(row.symbol || '', type);
  if (!isLiveQuotedHolding(type, sym) || !sym) return '';
  return `${type}:${sym}`;
}

export function todayCstDate(now = new Date()): string {
  return new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
}

function daysBetweenDateStrings(fromDate: string, toDate: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) return 0;
  const t1 = Date.parse(`${fromDate}T00:00:00Z`);
  const t2 = Date.parse(`${toDate}T00:00:00Z`);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 0;
  return Math.max(0, Math.floor((t2 - t1) / 86_400_000));
}

export function computePortfolioSummary(
  rows: Row[],
  quotes: Record<string, QuoteItem>,
  usdCny: number,
): PortfolioSummary {
  const fx = usdCny > 0 ? usdCny : 7.1;
  const todayStr = todayCstDate();
  const sorted = [...rows].sort(
    (a, b) => Number(a.sort || '0') - Number(b.sort || '0') || (a.created_at || '').localeCompare(b.created_at || ''),
  );

  const prelim: Omit<ValuedHolding, 'weight_pct'>[] = sorted.map((row) => {
    const type: AssetType = isValidAssetType(row.asset_type) ? row.asset_type : 'fund';
    const symbol = normalizeHoldingSymbol(row.symbol || '', type);
    const currency: CurrencyCode = row.currency === 'USD' || type === 'us' ? 'USD' : inferCurrency(type);
    const fxRate = currency === 'USD' ? fx : 1;
    const qty = Math.max(0, parseFloat(row.quantity || '0') || 0);
    const rawCost = Math.max(0, parseFloat(row.cost_price || '0') || 0);
    const rawManualPrice = Math.max(0, parseFloat(row.market_price || '0') || 0);
    const apr = Math.max(0, parseFloat(row.apr || '0') || 0);
    const aprDate = (row.apr_date || row.updated_at || '').slice(0, 10);
    const elapsedDays = apr > 0 ? daysBetweenDateStrings(aprDate, todayStr) : 0;

    const isLiability = type === 'debt';
    const isCashLike = type === 'cash' || type === 'debt';
    const isLive = isLiveQuotedHolding(type, symbol);
    const isManualValuation = !isCashLike && !isLive;

    if (isCashLike) {
      const dailyYieldNative = !isLiability && apr > 0 ? (qty * (apr / 100)) / 365 : 0;
      const accruedNative = dailyYieldNative * elapsedDays;
      const mktNative = qty + accruedNative;
      const mktCny = mktNative * fxRate;
      const costCny = qty * fxRate;
      const dailyCny = dailyYieldNative * fxRate;
      const accruedCny = accruedNative * fxRate;
      return {
        row,
        asset_type: type,
        symbol,
        name: (row.name || (isLiability ? '未命名负债' : '未命名现金账户')).trim(),
        platform: (row.platform || '').trim(),
        note: (row.note || '').trim(),
        currency,
        quantity: qty,
        cost_price: 1,
        market_price: 1,
        apr: isLiability ? 0 : apr,
        apr_date: aprDate,
        apr_daily_cny: dailyCny,
        apr_accrued_cny: accruedCny,
        price: 1,
        prev_close: 1,
        day_change_pct: 0,
        price_source: 'manual',
        quote_ok: false,
        quote_updated_at: '',
        fx_rate: fxRate,
        is_live: false,
        is_liability: isLiability,
        is_cash_like: true,
        is_manual_valuation: false,
        market_value_native: mktNative,
        cost_basis_native: qty,
        market_value_cny: mktCny,
        cost_basis_cny: costCny,
        today_pnl_cny: dailyCny,
        total_pnl_cny: accruedCny,
        total_pnl_pct: qty > 0 && accruedNative > 0 ? (accruedNative / qty) * 100 : 0,
      };
    }

    const q = isLive && symbol ? quotes[`${type}:${symbol}`] : undefined;
    const quoteOk = Boolean(q && q.ok && q.price > 0);
    const baseUnitPrice = quoteOk ? q!.price : rawManualPrice > 0 ? rawManualPrice : rawCost;
    const dailyYieldUnit = !quoteOk && apr > 0 ? (baseUnitPrice * (apr / 100)) / 365 : 0;
    const accruedUnit = dailyYieldUnit * elapsedDays;
    const price = baseUnitPrice + accruedUnit;
    const effectiveCost = rawCost > 0 ? rawCost : baseUnitPrice;
    const prevClose = quoteOk && q!.prev_close > 0 ? q!.prev_close : price;
    const dayChange = quoteOk ? price - prevClose : dailyYieldUnit;
    const dayChangePct = quoteOk
      ? Number.isFinite(q!.change_pct)
        ? q!.change_pct
        : prevClose > 0
          ? ((price - prevClose) / prevClose) * 100
          : 0
      : 0;

    const mktNative = qty * price;
    const costNative = qty * effectiveCost;
    const mktCny = mktNative * fxRate;
    const costCny = costNative * fxRate;
    const todayPnlCny = qty * dayChange * fxRate;
    const totalPnlCny = mktCny - costCny;
    const totalPnlPct = costCny > 0 ? (totalPnlCny / costCny) * 100 : 0;

    return {
      row,
      asset_type: type,
      symbol,
      name: (row.name || q?.name || symbol || '未命名资产').trim(),
      platform: (row.platform || '').trim(),
      note: (row.note || '').trim(),
      currency,
      quantity: qty,
      cost_price: effectiveCost,
      market_price: rawManualPrice > 0 ? rawManualPrice : baseUnitPrice,
      apr: isLive ? 0 : apr,
      apr_date: aprDate,
      apr_daily_cny: qty * dailyYieldUnit * fxRate,
      apr_accrued_cny: qty * accruedUnit * fxRate,
      price,
      prev_close: prevClose,
      day_change_pct: dayChangePct,
      price_source: quoteOk ? q?.price_source : 'manual',
      quote_ok: quoteOk,
      quote_updated_at: q?.updated_at || '',
      fx_rate: fxRate,
      is_live: isLive,
      is_liability: false,
      is_cash_like: false,
      is_manual_valuation: isManualValuation,
      market_value_native: mktNative,
      cost_basis_native: costNative,
      market_value_cny: mktCny,
      cost_basis_cny: costCny,
      today_pnl_cny: todayPnlCny,
      total_pnl_cny: totalPnlCny,
      total_pnl_pct: totalPnlPct,
    };
  });

  const assetPrelim = prelim.filter((h) => !h.is_liability);
  const debtPrelim = prelim.filter((h) => h.is_liability);

  const totalAssetsCny = assetPrelim.reduce((s, h) => s + h.market_value_cny, 0);
  const totalDebtCny = debtPrelim.reduce((s, h) => s + h.market_value_cny, 0);
  const netWorthCny = totalAssetsCny - totalDebtCny;

  const liquidCashCny = assetPrelim
    .filter((h) => h.asset_type === 'cash')
    .reduce((s, h) => s + h.market_value_cny, 0);
  const liquidCashPct = totalAssetsCny > 0 ? (liquidCashCny / totalAssetsCny) * 100 : 0;

  const investedPrelim = assetPrelim.filter((h) => h.asset_type !== 'cash');
  const investedMarketCny = investedPrelim.reduce((s, h) => s + h.market_value_cny, 0);
  const investedCostCny = investedPrelim.reduce((s, h) => s + h.cost_basis_cny, 0);

  // 今日盈亏包含行情波动 + 已开启年化生息的现金/理财估算日收益
  const todayPnlCny = assetPrelim.reduce((s, h) => s + h.today_pnl_cny, 0);
  const totalPnlCny = investedMarketCny - investedCostCny;
  const totalPnlPct = investedCostCny > 0 ? (totalPnlCny / investedCostCny) * 100 : 0;

  // 今日涨跌幅分母优先用昨日投资总市值，避免无波动现金过度压缩涨跌幅视觉信号
  const prevInvestedCny = investedMarketCny - todayPnlCny;
  const todayPnlPct = prevInvestedCny > 0 ? (todayPnlCny / prevInvestedCny) * 100 : 0;

  const cnyAssetsCny = assetPrelim
    .filter((h) => h.currency === 'CNY')
    .reduce((s, h) => s + h.market_value_cny, 0);
  const usdAssetsCny = assetPrelim
    .filter((h) => h.currency === 'USD')
    .reduce((s, h) => s + h.market_value_cny, 0);
  const usdAssetsUsd = assetPrelim
    .filter((h) => h.currency === 'USD')
    .reduce((s, h) => s + h.market_value_native, 0);
  const usdWeightPct = totalAssetsCny > 0 ? (usdAssetsCny / totalAssetsCny) * 100 : 0;

  const valued: ValuedHolding[] = prelim.map((h) => ({
    ...h,
    weight_pct:
      !h.is_liability && totalAssetsCny > 0 ? (h.market_value_cny / totalAssetsCny) * 100 : 0,
  }));

  const assets = valued.filter((h) => !h.is_liability);
  const liabilities = valued.filter((h) => h.is_liability);

  const allocations: AssetAllocationItem[] = ASSET_TYPES.filter((m) => !m.isLiability).map((meta) => {
    const group = assets.filter((h) => h.asset_type === meta.id);
    const mkt = group.reduce((s, h) => s + h.market_value_cny, 0);
    const cst = group.reduce((s, h) => s + h.cost_basis_cny, 0);
    const td = group.reduce((s, h) => s + h.today_pnl_cny, 0);
    const tot = meta.id === 'cash' ? 0 : mkt - cst;
    return {
      asset_type: meta.id,
      label: meta.label,
      short: meta.short,
      color: meta.color,
      count: group.length,
      market_value_cny: mkt,
      cost_basis_cny: cst,
      today_pnl_cny: td,
      total_pnl_cny: tot,
      weight_pct: totalAssetsCny > 0 ? (mkt / totalAssetsCny) * 100 : 0,
    };
  });

  // 按账户/平台汇总
  const platformMap = new Map<string, PlatformAllocationItem>();
  for (const h of valued) {
    const pName = h.platform || '未分配账户';
    let entry = platformMap.get(pName);
    if (!entry) {
      entry = {
        platform: pName,
        color: platformColor(pName),
        count: 0,
        gross_assets_cny: 0,
        debt_cny: 0,
        net_cny: 0,
        today_pnl_cny: 0,
        total_pnl_cny: 0,
        weight_pct: 0,
      };
      platformMap.set(pName, entry);
    }
    entry.count += 1;
    if (h.is_liability) {
      entry.debt_cny += h.market_value_cny;
      entry.net_cny -= h.market_value_cny;
    } else {
      entry.gross_assets_cny += h.market_value_cny;
      entry.net_cny += h.market_value_cny;
      entry.today_pnl_cny += h.today_pnl_cny;
      entry.total_pnl_cny += h.total_pnl_cny;
    }
  }

  const platformAllocations: PlatformAllocationItem[] = Array.from(platformMap.values())
    .map((p) => ({
      ...p,
      weight_pct: totalAssetsCny > 0 ? (p.gross_assets_cny / totalAssetsCny) * 100 : 0,
    }))
    .sort((a, b) => b.gross_assets_cny - a.gross_assets_cny || b.net_cny - a.net_cny);

  return {
    holdings: valued,
    assets,
    liabilities,
    total_assets_cny: totalAssetsCny,
    total_debt_cny: totalDebtCny,
    net_worth_cny: netWorthCny,
    total_market_cny: totalAssetsCny,
    liquid_cash_cny: liquidCashCny,
    liquid_cash_pct: liquidCashPct,
    invested_market_cny: investedMarketCny,
    invested_cost_cny: investedCostCny,
    total_cost_cny: investedCostCny,
    today_pnl_cny: todayPnlCny,
    today_pnl_pct: todayPnlPct,
    total_pnl_cny: totalPnlCny,
    total_pnl_pct: totalPnlPct,
    cny_assets_cny: cnyAssetsCny,
    usd_assets_cny: usdAssetsCny,
    usd_assets_usd: usdAssetsUsd,
    usd_weight_pct: usdWeightPct,
    allocations,
    platform_allocations: platformAllocations,
  };
}

export function cardNavSeries(
  points: NavPoint[],
  cardId: string,
  liveNetWorthCny?: number,
  liveInvestCostCny?: number,
  liveInvestPnlCny?: number,
): { date: string; total_cny: number; cost_cny: number; pnl_cny: number }[] {
  const out: { date: string; total_cny: number; cost_cny: number; pnl_cny: number }[] = [];
  for (const p of points) {
    if (p.by_card) {
      const sub = p.by_card[cardId];
      if (sub) {
        out.push({
          date: p.date,
          total_cny: sub.total_cny,
          cost_cny: sub.cost_cny,
          pnl_cny: sub.pnl_cny !== undefined ? sub.pnl_cny : sub.total_cny - sub.cost_cny,
        });
      }
    } else {
      out.push({ date: p.date, total_cny: p.total_cny, cost_cny: p.cost_cny, pnl_cny: p.pnl_cny });
    }
  }

  if (liveNetWorthCny !== undefined && liveNetWorthCny !== 0) {
    const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    const cost = liveInvestCostCny ?? 0;
    const pnl = liveInvestPnlCny !== undefined ? liveInvestPnlCny : liveNetWorthCny - cost;
    const livePoint = { date: today, total_cny: liveNetWorthCny, cost_cny: cost, pnl_cny: pnl };
    if (out.length === 0 || out[out.length - 1].date < today) {
      out.push(livePoint);
    } else if (out[out.length - 1].date === today) {
      out[out.length - 1] = livePoint;
    }
  }
  return out;
}

export function pnlColor(
  value: number,
  scheme: PortfolioColorScheme = 'intl',
  darkSurface = false,
): string {
  if (!Number.isFinite(value) || Math.abs(value) < 1e-6) {
    return darkSurface ? 'rgba(236, 240, 244, 0.65)' : '#5C6F84';
  }
  const isUp = value > 0;
  if (scheme === 'intl') {
    if (isUp) return darkSurface ? '#34D399' : '#1E7F5C';
    return darkSurface ? '#F87171' : '#D94E28';
  }
  if (isUp) return darkSurface ? '#F87171' : '#D94E28';
  return darkSurface ? '#34D399' : '#1E7F5C';
}

export function currencySymbol(currency: CurrencyCode): string {
  return currency === 'USD' ? '$' : '¥';
}

export function formatMoney(amount: number, currency: CurrencyCode = 'CNY', hide = false, compact = false): string {
  if (hide) return '****';
  const sym = currencySymbol(currency);
  const abs = Math.abs(amount);
  const sign = amount < -0.005 ? '-' : '';
  if (compact && abs >= 1_000_000) {
    return `${sign}${sym}${(abs / 10_000).toFixed(1)}万`;
  }
  return `${sign}${sym}${abs.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatSignedMoney(amount: number, currency: CurrencyCode = 'CNY', hide = false): string {
  if (hide) return '****';
  const sym = currencySymbol(currency);
  const abs = Math.abs(amount);
  const sign = amount > 0.005 ? '+' : amount < -0.005 ? '-' : '';
  return `${sign}${sym}${abs.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatPrice(price: number, assetType: AssetType, currency: CurrencyCode): string {
  if (assetType === 'cash' || assetType === 'debt') return currency === 'USD' ? '$1.00' : '¥1.00';
  if (!Number.isFinite(price) || price <= 0) return '—';
  const decimals = assetType === 'fund' ? 4 : price < 10 ? 3 : 2;
  return `${currencySymbol(currency)}${price.toLocaleString('en-US', {
    minimumFractionDigits: decimals === 4 ? 4 : 2,
    maximumFractionDigits: decimals,
  })}`;
}

export function formatPct(pct: number, signed = true): string {
  if (!Number.isFinite(pct)) return '0.00%';
  const sign = signed ? (pct > 0.005 ? '+' : pct < -0.005 ? '-' : '') : pct < -0.005 ? '-' : '';
  return `${sign}${Math.abs(pct).toFixed(2)}%`;
}

export function formatQuantity(qty: number, hide = false): string {
  if (hide) return '****';
  if (!Number.isFinite(qty)) return '0';
  if (Math.abs(qty - Math.round(qty)) < 1e-4) return Math.round(qty).toLocaleString('en-US');
  return qty.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 4 });
}

export interface ParsedHoldingDraft {
  id: string;
  rawCode: string;
  asset_type: AssetType;
  symbol: string;
  currency: CurrencyCode;
  ambiguous?: boolean;
  name: string;
  quantity: number;
  cost_price: number;
  market_price?: number;
  apr?: number;
  platform: string;
  note?: string;
  price?: number;
  quote_ok?: boolean;
}

const CASH_KEYWORDS = new Set(['现金', '活期', '活钱', '存款', 'CASH', 'DEPOSIT']);
const WEALTH_KEYWORDS = new Set(['理财', '稳健', '稳健理财', '固收', '定期', 'WEALTH', 'FIXED']);
const MANUAL_FUND_KEYWORDS = new Set(['手动基金', '基金汇总', '基金组合', '偏股', 'MANUAL_FUND']);
const DEBT_KEYWORDS = new Set(['负债', '应还', '信用卡', '欠款', '贷款', 'DEBT', 'LIABILITY']);

function parseCleanNumber(raw?: string): number {
  if (!raw) return NaN;
  const cleaned = raw.replace(/[,¥$元克份股]/g, '').trim();
  if (!cleaned) return NaN;
  return Number(cleaned);
}

function isCurrencyToken(raw?: string): raw is CurrencyCode {
  if (!raw) return false;
  const u = raw.trim().toUpperCase();
  return u === 'CNY' || u === 'USD' || u === 'RMB' || u === '美元' || u === '人民币';
}

function normalizeCurrencyToken(raw: string): CurrencyCode {
  const u = raw.trim().toUpperCase();
  return u === 'USD' || u === '美元' ? 'USD' : 'CNY';
}

function extractAprToken(parts: string[]): { apr?: number; rest: string[] } {
  const rest: string[] = [];
  let apr: number | undefined;
  for (const tok of parts) {
    const m = tok.match(/^(?:APR|年化)\s*[:=：]?\s*(\d+(?:\.\d+)?)%?$/i);
    if (m) {
      const n = parseFloat(m[1]);
      if (Number.isFinite(n) && n > 0 && n < 100) {
        apr = n;
        continue;
      }
    }
    rest.push(tok);
  }
  return { apr, rest };
}

/**
 * 解析批量粘贴文本，支持全量个人资产格式：
 * 1) 现金/活期：`现金 名称 金额 [CNY|USD] [平台] [APR=1.97]`
 * 2) 稳健理财：`理财 名称 当前市值 [投入本金] [平台] [APR=2.3]`
 * 3) 手动基金汇总：`手动基金 名称 当前市值 [投入本金] [平台]`
 * 4) 负债/应还：`负债 名称 应还金额 [CNY|USD] [平台]`
 * 5) 实时行情标的：`代码 数量 成本单价 [平台] [名称]`
 */
export function parseBatchHoldingsText(
  text: string,
  costMode: 'unit' | 'total' = 'unit',
  forcedType: AssetType | 'auto' = 'auto',
): ParsedHoldingDraft[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('//'));

  const out: ParsedHoldingDraft[] = [];

  lines.forEach((line, idx) => {
    const hasExplicitDelim = /[\t|｜,，;；]/.test(line);
    const rawParts = (hasExplicitDelim ? line.split(/[\t|｜,，;；]+/) : line.split(/\s+/))
      .map((s) => s.trim())
      .filter(Boolean);
    const { apr, rest: parts } = extractAprToken(rawParts);
    if (parts.length < 2) return;

    // 跳过表头行
    if (idx === 0 && /代码|类型|symbol|品种|名称/i.test(parts[0]) && Number.isNaN(parseCleanNumber(parts[1])) && Number.isNaN(parseCleanNumber(parts[2]))) {
      return;
    }

    const headUpper = parts[0].toUpperCase();
    const isCashLine = forcedType === 'cash' || (forcedType === 'auto' && CASH_KEYWORDS.has(headUpper));
    const isDebtLine = forcedType === 'debt' || (forcedType === 'auto' && DEBT_KEYWORDS.has(headUpper));
    const isWealthLine = forcedType === 'wealth' || (forcedType === 'auto' && WEALTH_KEYWORDS.has(headUpper));
    const isManualFundLine = forcedType === 'auto' && MANUAL_FUND_KEYWORDS.has(headUpper);

    // 现金或负债格式：[关键字] 名称 金额 [币种] [平台]
    if (isCashLine || isDebtLine) {
      const start = CASH_KEYWORDS.has(headUpper) || DEBT_KEYWORDS.has(headUpper) ? 1 : 0;
      const name = parts[start] || '';
      const amount = parseCleanNumber(parts[start + 1]);
      if (!name || !Number.isFinite(amount) || amount <= 0) return;

      let currency: CurrencyCode = 'CNY';
      let platformStart = start + 2;
      if (isCurrencyToken(parts[start + 2])) {
        currency = normalizeCurrencyToken(parts[start + 2]);
        platformStart = start + 3;
      } else if (/USD|\$|美元/i.test(`${name} ${parts[start + 1] || ''}`)) {
        currency = 'USD';
      }
      const platform = parts.slice(platformStart).join(' ').trim();
      const assetType: AssetType = isDebtLine ? 'debt' : 'cash';

      out.push({
        id: `d_${idx}_${assetType}_${name}`,
        rawCode: assetType.toUpperCase(),
        asset_type: assetType,
        symbol: assetType.toUpperCase(),
        currency,
        name,
        quantity: Number(amount.toFixed(2)),
        cost_price: 1,
        market_price: 1,
        ...(assetType === 'cash' && apr ? { apr } : {}),
        platform,
        price: 1,
        quote_ok: false,
      });
      return;
    }

    // 稳健理财 / 无代码汇总基金格式：[关键字] 名称 当前市值 [投入本金] [币种] [平台]
    if (isWealthLine || isManualFundLine) {
      const start = WEALTH_KEYWORDS.has(headUpper) || MANUAL_FUND_KEYWORDS.has(headUpper) ? 1 : 0;
      const name = parts[start] || '';
      const marketVal = parseCleanNumber(parts[start + 1]);
      if (!name || !Number.isFinite(marketVal) || marketVal <= 0) return;

      let cursor = start + 2;
      let costVal = marketVal;
      const maybeCost = parseCleanNumber(parts[cursor]);
      if (Number.isFinite(maybeCost) && maybeCost > 0) {
        costVal = maybeCost;
        cursor += 1;
      }

      let currency: CurrencyCode = 'CNY';
      if (isCurrencyToken(parts[cursor])) {
        currency = normalizeCurrencyToken(parts[cursor]);
        cursor += 1;
      }
      const platform = parts.slice(cursor).join(' ').trim();
      const assetType: AssetType = isManualFundLine ? 'fund' : 'wealth';
      const symbol = isManualFundLine ? 'MANUAL' : 'WEALTH';

      out.push({
        id: `d_${idx}_${assetType}_${name}`,
        rawCode: symbol,
        asset_type: assetType,
        symbol,
        currency,
        name,
        quantity: 1,
        cost_price: Number(costVal.toFixed(4)),
        market_price: Number(marketVal.toFixed(4)),
        ...(apr ? { apr } : {}),
        platform,
        price: Number(marketVal.toFixed(4)),
        quote_ok: false,
      });
      return;
    }

    // 标准行情持仓格式：代码 数量 成本 [平台] [名称]
    const rawCode = parts[0];
    const qty = parseCleanNumber(parts[1]);
    const rawCost = parseCleanNumber(parts[2]);
    if (!Number.isFinite(qty) || qty <= 0) return;
    const validRawCost = Number.isFinite(rawCost) && rawCost >= 0 ? rawCost : 0;

    const costPrice = costMode === 'total' && qty > 0 ? validRawCost / qty : validRawCost;
    const platform = (parts[3] || '').trim();
    const explicitName = parts.slice(4).join(' ').trim();

    if (forcedType !== 'auto') {
      const symbol = normalizeHoldingSymbol(rawCode, forcedType);
      out.push({
        id: `d_${idx}_${symbol}`,
        rawCode,
        asset_type: forcedType,
        symbol,
        currency: inferCurrency(forcedType),
        name:
          explicitName ||
          (forcedType === 'gold' && symbol === 'AU9999' && rawCode !== 'AU9999' ? rawCode : ''),
        quantity: qty,
        cost_price: Number(costPrice.toFixed(4)),
        platform,
      });
    } else {
      const det = inferAssetFromInput(rawCode);
      out.push({
        id: `d_${idx}_${det.symbol}`,
        rawCode,
        asset_type: det.asset_type,
        symbol: det.symbol,
        currency: det.currency,
        ambiguous: det.ambiguous,
        name:
          explicitName ||
          (det.asset_type === 'gold' && /[\u4e00-\u9fa5]/.test(rawCode) ? rawCode : ''),
        quantity: qty,
        cost_price: Number(costPrice.toFixed(4)),
        platform,
      });
    }
  });

  return out;
}

/** 将当前持仓/资产导出为可直接二次粘贴导入的结构化文本 */
export function exportHoldingsToBatchText(holdings: ValuedHolding[]): string {
  const lines: string[] = ['# 个人资产管理看板导出（可直接粘贴回「批量导入」）'];
  for (const h of holdings) {
    const plat = h.platform || '';
    const aprTag = h.apr > 0 ? `APR=${h.apr}` : '';
    if (h.asset_type === 'cash') {
      lines.push(['现金', h.name, h.market_value_native.toFixed(2), h.currency, plat, aprTag].filter(Boolean).join(' | '));
    } else if (h.asset_type === 'debt') {
      lines.push(['负债', h.name, h.quantity.toFixed(2), h.currency, plat].filter(Boolean).join(' | '));
    } else if (h.asset_type === 'wealth') {
      lines.push(
        ['理财', h.name, h.market_value_native.toFixed(2), h.cost_basis_native.toFixed(2), plat, aprTag]
          .filter(Boolean)
          .join(' | '),
      );
    } else if (h.asset_type === 'fund' && !h.is_live) {
      lines.push(
        ['手动基金', h.name, h.market_value_native.toFixed(2), h.cost_basis_native.toFixed(2), plat, aprTag]
          .filter(Boolean)
          .join(' | '),
      );
    } else {
      const cols = [h.symbol, String(h.quantity), String(h.cost_price), plat];
      if (h.asset_type === 'gold' && h.name) cols.push(h.name);
      lines.push(cols.filter(Boolean).join(' | '));
    }
  }
  return lines.join('\n');
}
