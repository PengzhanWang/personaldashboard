import type { Env } from './env';
import { fetchQuotesWithCache, getUsdCnyRate } from './quotes';
import {
  TABLE_COLUMNS,
  inferCurrency,
  isLiveQuotedHolding,
  isValidAssetType,
  normalizeHoldingSymbol,
  parseCardLayout,
  parseCardLinks,
  type AssetType,
  type Mutation,
  type QuoteItem,
  type Snapshot,
  type TableName,
} from '../shared/schema';

function round2(n: number): number {
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

/**
 * Build a clean, AI/client-friendly read-only JSON view of the entire dashboard.
 * Masked/sensitive card contents are redacted unless `includeSensitive` is true.
 */
export async function buildReadonlyDashboard(
  env: Env,
  snap: Snapshot,
  opts: { withQuotes: boolean; includeSensitive: boolean },
) {
  const rawBoards = (snap.tables.Boards || [])
    .filter((b) => b.deleted !== 'TRUE')
    .sort((a, b) => Number(a.sort || '0') - Number(b.sort || '0'));

  const rawCards = (snap.tables.Cards || []).filter((c) => c.deleted !== 'TRUE');
  const rawItems = (snap.tables.Items || []).filter((i) => i.deleted !== 'TRUE');
  const rawHoldings = (snap.tables.Holdings || []).filter((h) => h.deleted !== 'TRUE');

  const activeCardIds = new Set(rawCards.map((c) => c.id));
  const activeHoldings = rawHoldings.filter((h) => h.card_id && activeCardIds.has(h.card_id));

  let quotes: Record<string, QuoteItem> = {};
  let fx = { USD_CNY: 7.1, updated_at: 'fallback' };

  if (opts.withQuotes && activeHoldings.length > 0) {
    const reqSymbols: { rawKey: string; mode: AssetType; symbol: string }[] = [];
    const seen = new Set<string>();
    for (const h of activeHoldings) {
      const type: AssetType = isValidAssetType(h.asset_type) ? h.asset_type : 'fund';
      const sym = normalizeHoldingSymbol(h.symbol || '', type);
      if (!isLiveQuotedHolding(type, sym) || !sym) continue;
      const key = `${type}:${sym}`;
      if (!seen.has(key)) {
        seen.add(key);
        reqSymbols.push({ rawKey: key, mode: type, symbol: sym });
      }
    }
    if (reqSymbols.length > 0) {
      const qRes = await fetchQuotesWithCache(env, reqSymbols, false);
      quotes = qRes.quotes;
      fx = qRes.fx;
    } else {
      fx = await getUsdCnyRate(env, false);
    }
  } else if (activeHoldings.length > 0) {
    fx = await getUsdCnyRate(env, false);
  }

  let totalAssetsCny = 0;
  let totalDebtCny = 0;
  let todayPnlCny = 0;
  let investedMarketCny = 0;
  let investedCostCny = 0;

  const holdingsByCard = new Map<string, Record<string, unknown>[]>();
  for (const h of activeHoldings) {
    const type: AssetType = isValidAssetType(h.asset_type) ? h.asset_type : 'fund';
    const sym = normalizeHoldingSymbol(h.symbol || '', type);
    const currency = h.currency === 'USD' || type === 'us' ? 'USD' : inferCurrency(type);
    const rate = currency === 'USD' ? fx.USD_CNY : 1;
    const qty = Math.max(0, parseFloat(h.quantity || '0') || 0);
    const costPrice = Math.max(0, parseFloat(h.cost_price || '0') || 0);
    const manualPrice = Math.max(0, parseFloat(h.market_price || '0') || 0);

    const isLiability = type === 'debt';
    const isCashLike = type === 'cash' || type === 'debt';
    const isLive = isLiveQuotedHolding(type, sym);
    const q = isLive ? quotes[`${type}:${sym}`] : undefined;
    const quoteOk = Boolean(q && q.ok && q.price > 0);

    let price = 1;
    let prevClose = 1;
    if (!isCashLike) {
      price = quoteOk ? q!.price : manualPrice > 0 ? manualPrice : costPrice;
      prevClose = quoteOk && q!.prev_close > 0 ? q!.prev_close : price;
    }

    const mktNative = qty * price;
    const mktCny = mktNative * rate;
    const costCny = isCashLike ? qty * rate : qty * costPrice * rate;
    const dayPnlCny = isCashLike || !quoteOk ? 0 : qty * (price - prevClose) * rate;

    if (isLiability) {
      totalDebtCny += mktCny;
    } else {
      totalAssetsCny += mktCny;
      todayPnlCny += dayPnlCny;
      if (!isCashLike) {
        investedMarketCny += mktCny;
        investedCostCny += costCny;
      }
    }

    const list = holdingsByCard.get(h.card_id) || [];
    list.push({
      id: h.id,
      asset_type: type,
      symbol: sym,
      name: (h.name || q?.name || sym || '').trim(),
      platform: (h.platform || '').trim(),
      currency,
      quantity: qty,
      cost_price: isCashLike ? 1 : costPrice,
      price,
      market_value_native: round2(mktNative),
      market_value_cny: round2(mktCny),
      today_pnl_cny: round2(dayPnlCny),
      total_pnl_cny: isCashLike ? 0 : round2(mktCny - costCny),
      note: (h.note || '').trim(),
      updated_at: q?.updated_at || h.updated_at || '',
    });
    holdingsByCard.set(h.card_id, list);
  }

  const itemsByCard = new Map<string, Record<string, unknown>[]>();
  for (const it of rawItems) {
    if (!it.card_id) continue;
    const list = itemsByCard.get(it.card_id) || [];
    list.push({
      id: it.id,
      column_id: it.column_id || '',
      title: it.title || '',
      url: it.url || '',
      item_type: it.item_type || 'task',
      note: it.note || '',
      sort: Number(it.sort || '0'),
    });
    itemsByCard.set(it.card_id, list);
  }

  const boards = rawBoards.map((b) => {
    const boardSensitive = b.sensitive === 'TRUE';
    const boardCards = rawCards
      .filter((c) => c.board_id === b.id)
      .map((c) => {
        const layout = parseCardLayout(c.layout_json);
        const isMasked = Boolean(layout.masked);
        const isSensitive = boardSensitive || c.sensitive === 'TRUE' || isMasked;
        // Only password/masked cards are redacted by default; portfolio holdings remain readable
        const redacted = isMasked && !opts.includeSensitive;
        const kind = layout.kind === 'portfolio' ? 'portfolio' : layout.columns?.length ? 'project' : 'note';
        const items = redacted
          ? []
          : (itemsByCard.get(c.id) || []).sort((x, y) => Number(x.sort) - Number(y.sort));

        return {
          id: c.id,
          title: c.title || '',
          kind,
          sensitive: isSensitive,
          masked: isMasked,
          redacted,
          content: redacted ? '[已隐藏敏感内容]' : c.content_md || '',
          links: redacted ? [] : parseCardLinks(c.links_json),
          columns: layout.columns || [],
          items,
          holdings: holdingsByCard.get(c.id) || [],
          updated_at: c.updated_at || '',
        };
      });

    return {
      id: b.id,
      name: b.name || '',
      sensitive: boardSensitive,
      cards: boardCards,
    };
  });

  return {
    generated_at: snap.generated_at,
    fx,
    portfolio_summary:
      activeHoldings.length > 0
        ? {
            total_assets_cny: round2(totalAssetsCny),
            total_debt_cny: round2(totalDebtCny),
            net_worth_cny: round2(totalAssetsCny - totalDebtCny),
            today_pnl_cny: round2(todayPnlCny),
            invested_market_cny: round2(investedMarketCny),
            invested_cost_cny: round2(investedCostCny),
            total_pnl_cny: round2(investedMarketCny - investedCostCny),
          }
        : null,
    boards,
  };
}

export interface ExternalEditInput {
  table?: string;
  op?: string;
  id?: string;
  row_id?: string;
  base_version?: string;
  fields?: Record<string, unknown>;
  patch?: Record<string, unknown>;
}

const VALID_TABLES = new Set<TableName>(['Boards', 'Cards', 'Items', 'Holdings']);
const BLOCKED_SYSTEM_FIELDS = new Set(['id', 'created_at', 'updated_at', 'updated_by', 'version', 'deleted']);

function serializeFieldValue(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  return JSON.stringify(val);
}

/**
 * Convert external AI/API edit payloads into validated internal Mutation[].
 * Accepts either simplified `{ edits: [...] }` or standard `{ mutations: [...] }`.
 */
export function normalizeExternalMutations(body: {
  edits?: ExternalEditInput[];
  mutations?: Mutation[];
}): { mutations: Mutation[]; error?: string } {
  const rawList: ExternalEditInput[] = Array.isArray(body.edits)
    ? body.edits
    : Array.isArray(body.mutations)
      ? body.mutations
      : [];

  if (!rawList.length) return { mutations: [] };
  if (rawList.length > 50) {
    return { mutations: [], error: 'too many edits in one request (max 50)' };
  }

  const now = Date.now();
  const out: Mutation[] = [];

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    const table = String(item?.table || '').trim() as TableName;
    if (!VALID_TABLES.has(table)) {
      return { mutations: [], error: `invalid table at index ${i}: ${table || '(empty)'}` };
    }

    const op = item.op === 'delete' ? 'delete' : 'upsert';
    const existingId = String(item.id || item.row_id || '').trim();
    if (op === 'delete' && !existingId) {
      return { mutations: [], error: `delete at index ${i} requires id` };
    }

    const isNew = !existingId;
    const rowId = existingId || crypto.randomUUID().replace(/-/g, '').slice(0, 16);
    const rawFields = item.fields || item.patch || {};
    const allowedCols = new Set(TABLE_COLUMNS[table]);
    const patch: Record<string, string> = {};

    for (const [k, v] of Object.entries(rawFields)) {
      if (BLOCKED_SYSTEM_FIELDS.has(k)) continue;
      if (!allowedCols.has(k)) continue;
      patch[k] = serializeFieldValue(v);
    }

    if (op === 'upsert') {
      if (isNew && table === 'Cards') {
        if (!patch.layout_json) patch.layout_json = JSON.stringify({ x: 0, y: 0, w: 4, h: 2 });
        if (!patch.finish) patch.finish = 'default';
      }
      if (isNew && table === 'Items' && !patch.type) {
        patch.type = 'task';
      }
      if (Object.keys(patch).length === 0) {
        return { mutations: [], error: `upsert at index ${i} has no valid fields` };
      }
    }

    out.push({
      mutation_id: `muse_${now}_${i}_${crypto.randomUUID().slice(0, 8)}`,
      table,
      row_id: rowId,
      op,
      base_version: String(item.base_version || '0'),
      patch,
      device: 'personal',
      client_ts: now,
    });
  }

  return { mutations: out };
}

