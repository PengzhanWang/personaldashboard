import {
  ASSET_TYPES,
  inferAssetFromInput,
  inferCurrency,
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
  price: number;
  prev_close: number;
  day_change_pct: number;
  price_source?: 'live' | 'est' | 'nav';
  quote_ok: boolean;
  quote_updated_at: string;
  fx_rate: number;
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

export interface PortfolioSummary {
  holdings: ValuedHolding[];
  total_market_cny: number;
  total_cost_cny: number;
  today_pnl_cny: number;
  today_pnl_pct: number;
  total_pnl_cny: number;
  total_pnl_pct: number;
  allocations: AssetAllocationItem[];
}

export function holdingQuoteKey(row: Record<string, string>): string {
  const type = (row.asset_type && ['fund', 'gold', 'us', 'cn'].includes(row.asset_type)
    ? row.asset_type
    : 'fund') as AssetType;
  const sym = normalizeHoldingSymbol(row.symbol || '', type);
  return sym ? `${type}:${sym}` : '';
}

export function computePortfolioSummary(
  rows: Row[],
  quotes: Record<string, QuoteItem>,
  usdCny: number,
): PortfolioSummary {
  const fx = usdCny > 0 ? usdCny : 7.1;
  const sorted = [...rows].sort(
    (a, b) => Number(a.sort || '0') - Number(b.sort || '0') || (a.created_at || '').localeCompare(b.created_at || ''),
  );

  const prelim: Omit<ValuedHolding, 'weight_pct'>[] = sorted.map((row) => {
    const type = (['fund', 'gold', 'us', 'cn'].includes(row.asset_type) ? row.asset_type : 'fund') as AssetType;
    const symbol = normalizeHoldingSymbol(row.symbol || '', type);
    const currency: CurrencyCode = row.currency === 'USD' || type === 'us' ? 'USD' : inferCurrency(type);
    const fxRate = currency === 'USD' ? fx : 1;
    const qty = Math.max(0, parseFloat(row.quantity || '0') || 0);
    const costPrice = Math.max(0, parseFloat(row.cost_price || '0') || 0);

    const q = symbol ? quotes[`${type}:${symbol}`] : undefined;
    const quoteOk = Boolean(q && q.ok && q.price > 0);
    const price = quoteOk ? q!.price : costPrice;
    const prevClose = quoteOk && q!.prev_close > 0 ? q!.prev_close : price;
    const dayChange = quoteOk ? price - prevClose : 0;
    const dayChangePct = quoteOk
      ? Number.isFinite(q!.change_pct)
        ? q!.change_pct
        : prevClose > 0
          ? ((price - prevClose) / prevClose) * 100
          : 0
      : 0;

    const mktNative = qty * price;
    const costNative = qty * costPrice;
    const mktCny = mktNative * fxRate;
    const costCny = costNative * fxRate;
    const todayPnlCny = qty * dayChange * fxRate;
    const totalPnlCny = mktCny - costCny;
    const totalPnlPct = costCny > 0 ? (totalPnlCny / costCny) * 100 : 0;

    return {
      row,
      asset_type: type,
      symbol,
      name: (row.name || q?.name || symbol || '未命名持仓').trim(),
      platform: (row.platform || '').trim(),
      note: (row.note || '').trim(),
      currency,
      quantity: qty,
      cost_price: costPrice,
      price,
      prev_close: prevClose,
      day_change_pct: dayChangePct,
      price_source: q?.price_source,
      quote_ok: quoteOk,
      quote_updated_at: q?.updated_at || '',
      fx_rate: fxRate,
      market_value_native: mktNative,
      cost_basis_native: costNative,
      market_value_cny: mktCny,
      cost_basis_cny: costCny,
      today_pnl_cny: todayPnlCny,
      total_pnl_cny: totalPnlCny,
      total_pnl_pct: totalPnlPct,
    };
  });

  const totalMarketCny = prelim.reduce((s, h) => s + h.market_value_cny, 0);
  const totalCostCny = prelim.reduce((s, h) => s + h.cost_basis_cny, 0);
  const todayPnlCny = prelim.reduce((s, h) => s + h.today_pnl_cny, 0);
  const totalPnlCny = totalMarketCny - totalCostCny;
  const totalPnlPct = totalCostCny > 0 ? (totalPnlCny / totalCostCny) * 100 : 0;
  const prevMarketCny = totalMarketCny - todayPnlCny;
  const todayPnlPct = prevMarketCny > 0 ? (todayPnlCny / prevMarketCny) * 100 : 0;

  const valued: ValuedHolding[] = prelim.map((h) => ({
    ...h,
    weight_pct: totalMarketCny > 0 ? (h.market_value_cny / totalMarketCny) * 100 : 0,
  }));

  const allocations: AssetAllocationItem[] = ASSET_TYPES.map((meta) => {
    const group = valued.filter((h) => h.asset_type === meta.id);
    const mkt = group.reduce((s, h) => s + h.market_value_cny, 0);
    const cst = group.reduce((s, h) => s + h.cost_basis_cny, 0);
    const td = group.reduce((s, h) => s + h.today_pnl_cny, 0);
    const tot = mkt - cst;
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
      weight_pct: totalMarketCny > 0 ? (mkt / totalMarketCny) * 100 : 0,
    };
  });

  return {
    holdings: valued,
    total_market_cny: totalMarketCny,
    total_cost_cny: totalCostCny,
    today_pnl_cny: todayPnlCny,
    today_pnl_pct: todayPnlPct,
    total_pnl_cny: totalPnlCny,
    total_pnl_pct: totalPnlPct,
    allocations,
  };
}

export function cardNavSeries(
  points: NavPoint[],
  cardId: string,
  liveTotalCny?: number,
  liveCostCny?: number,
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
          pnl_cny: sub.total_cny - sub.cost_cny,
        });
      }
    } else {
      out.push({ date: p.date, total_cny: p.total_cny, cost_cny: p.cost_cny, pnl_cny: p.pnl_cny });
    }
  }

  if (liveTotalCny !== undefined && liveTotalCny > 0) {
    const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    const cost = liveCostCny ?? 0;
    const livePoint = { date: today, total_cny: liveTotalCny, cost_cny: cost, pnl_cny: liveTotalCny - cost };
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
    // 美股习惯：涨绿跌红
    if (isUp) return darkSurface ? '#34D399' : '#1E7F5C';
    return darkSurface ? '#F87171' : '#D94E28';
  }
  // A股习惯：涨红跌绿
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
  platform: string;
  price?: number;
  quote_ok?: boolean;
}

/**
 * Parse batch-pasted lines: `代码 数量 成本单价 [平台]` (space, tab, or comma separated).
 * `costMode === 'total'` treats column 3 as total cost basis and divides by quantity.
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
    const parts = line
      .split(/[\t,，;；]+|\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length < 2) return;
    // Skip accidental header row like "代码 数量 成本"
    if (idx === 0 && /代码|symbol|品种/i.test(parts[0]) && isNaN(parseFloat(parts[1]))) return;

    const rawCode = parts[0];
    const cleanNum = (s?: string) => parseFloat((s || '0').replace(/[,¥$元克份股]/g, '')) || 0;
    const qty = cleanNum(parts[1]);
    const rawCost = cleanNum(parts[2]);
    if (qty <= 0) return;

    const costPrice = costMode === 'total' && qty > 0 ? rawCost / qty : rawCost;
    const platform = parts.slice(3).join(' ').trim();

    if (forcedType !== 'auto') {
      const symbol = normalizeHoldingSymbol(rawCode, forcedType);
      out.push({
        id: `d_${idx}_${symbol}`,
        rawCode,
        asset_type: forcedType,
        symbol,
        currency: inferCurrency(forcedType),
        name: forcedType === 'gold' && symbol === 'AU9999' && rawCode !== 'AU9999' ? rawCode : '',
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
        name: det.asset_type === 'gold' && /[\u4e00-\u9fa5]/.test(rawCode) ? rawCode : '',
        quantity: qty,
        cost_price: Number(costPrice.toFixed(4)),
        platform,
      });
    }
  });
  return out;
}
