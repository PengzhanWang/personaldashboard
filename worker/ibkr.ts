import type { Env } from './env';
import { getBackend } from './backend';
import {
  normalizeHoldingSymbol,
  parseCardLayout,
  type IbkrStatusResponse,
  type IbkrSyncResponse,
  type Mutation,
  type Row,
  type Snapshot,
} from '../shared/schema';

const IBKR_CONFIG_KEY = 'config:ibkr_flex_v1';
const IBKR_META_KEY = 'ibkr:sync_meta_v1';
const SNAPSHOT_KEY = 'snapshot_v2';

const SEND_REQUEST_URL = 'https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest';
const DEFAULT_GET_STATEMENT_URL = 'https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement';

interface StoredIbkrConfig {
  token: string;
  query_id: string;
  updated_at: string;
}

interface StoredIbkrMeta {
  last_sync_at?: string;
  last_summary?: string;
  last_error?: string;
}

export interface ParsedIbkrPosition {
  symbol: string;
  name: string;
  quantity: number;
  cost_price: number;
  currency: 'USD' | 'CNY';
}

export interface ParsedIbkrStatement {
  positions: ParsedIbkrPosition[];
  cash_usd: number | null;
}

function maskSecret(val: string, keep = 4): string {
  const s = val.trim();
  if (!s) return '';
  if (s.length <= keep) return '****';
  return `${'•'.repeat(Math.min(8, s.length - keep))}${s.slice(-keep)}`;
}

async function resolveIbkrCredentials(
  env: Env,
): Promise<{ token: string; query_id: string; source: 'env' | 'kv' | 'none' }> {
  const envToken = (env.IBKR_FLEX_TOKEN || '').trim();
  const envQuery = (env.IBKR_FLEX_QUERY_ID || '').trim();
  if (envToken && envQuery) {
    return { token: envToken, query_id: envQuery, source: 'env' };
  }
  const kvCfg = await env.KV.get<StoredIbkrConfig>(IBKR_CONFIG_KEY, 'json');
  if (kvCfg && kvCfg.token && kvCfg.query_id) {
    return { token: kvCfg.token.trim(), query_id: kvCfg.query_id.trim(), source: 'kv' };
  }
  return { token: '', query_id: '', source: 'none' };
}

export async function getIbkrStatus(env: Env): Promise<IbkrStatusResponse> {
  const [creds, meta] = await Promise.all([
    resolveIbkrCredentials(env),
    env.KV.get<StoredIbkrMeta>(IBKR_META_KEY, 'json'),
  ]);
  return {
    configured: creds.source !== 'none',
    source: creds.source,
    query_id_masked: creds.query_id ? maskSecret(creds.query_id, 4) : undefined,
    token_masked: creds.token ? maskSecret(creds.token, 4) : undefined,
    last_sync_at: meta?.last_sync_at,
    last_summary: meta?.last_summary,
    last_error: meta?.last_error,
  };
}

export async function saveIbkrConfig(
  env: Env,
  token: string,
  queryId: string,
): Promise<IbkrStatusResponse> {
  const t = token.trim();
  const q = queryId.trim();
  if (!t && !q) {
    await env.KV.delete(IBKR_CONFIG_KEY);
    return getIbkrStatus(env);
  }
  if (!t || !q) {
    throw new Error('请同时填写 Flex Token 和 Flex Query ID');
  }
  const cfg: StoredIbkrConfig = {
    token: t,
    query_id: q,
    updated_at: new Date().toISOString(),
  };
  await env.KV.put(IBKR_CONFIG_KEY, JSON.stringify(cfg));
  return getIbkrStatus(env);
}

function xmlTagValue(xml: string, tag: string): string {
  const re = new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`, 'i');
  const m = xml.match(re);
  return m ? m[1].trim() : '';
}

function parseXmlAttributes(attrStr: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrStr)) !== null) {
    out[m[1]] = m[2]
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');
  }
  return out;
}

/** 解析 IBKR Flex Statement XML，提取未平仓美股/ETF头寸与美元现金余额 */
export function parseIbkrFlexXml(xml: string): ParsedIbkrStatement {
  const rawOpenPositions: Record<string, string>[] = [];
  const openPosRe = /<OpenPosition\b([^>]*?)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = openPosRe.exec(xml)) !== null) {
    rawOpenPositions.push(parseXmlAttributes(m[1]));
  }

  // 若同时包含 SUMMARY 与 LOT，仅保留 SUMMARY 避免重复累计
  const hasSummary = rawOpenPositions.some((a) => (a.levelOfDetail || '').toUpperCase() === 'SUMMARY');
  const filteredPos = hasSummary
    ? rawOpenPositions.filter((a) => {
        const lod = (a.levelOfDetail || '').toUpperCase();
        return !lod || lod === 'SUMMARY';
      })
    : rawOpenPositions;

  const aggMap = new Map<
    string,
    { symbol: string; name: string; qty: number; totalCost: number; currency: 'USD' | 'CNY' }
  >();

  for (const attr of filteredPos) {
    const category = (attr.assetCategory || '').toUpperCase();
    // 仅同步股票/ETF（STK），排除外汇现金头寸或期权以免污染现货列表
    if (category && category !== 'STK' && category !== 'ETF') continue;

    const rawSymbol = (attr.symbol || '').trim();
    if (!rawSymbol) continue;
    const symbol = normalizeHoldingSymbol(rawSymbol, 'us');
    const qty = parseFloat(attr.position || attr.quantity || '0') || 0;
    if (qty <= 0) continue;

    const costPriceRaw = parseFloat(attr.costBasisPrice || '0') || 0;
    const costMoneyRaw = Math.abs(parseFloat(attr.costBasisMoney || '0') || 0);
    const totalCost = costMoneyRaw > 0 ? costMoneyRaw : costPriceRaw * qty;
    const currency: 'USD' | 'CNY' = (attr.currency || 'USD').toUpperCase() === 'CNY' ? 'CNY' : 'USD';
    const name = (attr.description || '').trim();

    const prev = aggMap.get(symbol);
    if (prev) {
      prev.qty += qty;
      prev.totalCost += totalCost;
    } else {
      aggMap.set(symbol, { symbol, name, qty, totalCost, currency });
    }
  }

  const positions: ParsedIbkrPosition[] = Array.from(aggMap.values()).map((it) => ({
    symbol: it.symbol,
    name: it.name || it.symbol,
    quantity: Number(it.qty.toFixed(6)),
    cost_price: it.qty > 0 ? Number((it.totalCost / it.qty).toFixed(4)) : 0,
    currency: it.currency,
  }));

  // 提取美元现金（优先 CashReportCurrency currency="USD"）
  let cashUsd: number | null = null;
  const cashRe = /<CashReportCurrency\b([^>]*?)\/?>/gi;
  while ((m = cashRe.exec(xml)) !== null) {
    const attr = parseXmlAttributes(m[1]);
    const cur = (attr.currency || '').toUpperCase();
    if (cur === 'USD') {
      const val = parseFloat(attr.endingCash ?? attr.endingSettledCash ?? '');
      if (Number.isFinite(val)) {
        cashUsd = Number(val.toFixed(2));
        break;
      }
    }
  }

  // 兜底：若只勾选了 BASE_SUMMARY 或 EquitySummaryByReportDateInBase
  if (cashUsd === null) {
    const eqRe = /<EquitySummaryByReportDateInBase\b([^>]*?)\/?>/gi;
    let lastCash: number | null = null;
    while ((m = eqRe.exec(xml)) !== null) {
      const attr = parseXmlAttributes(m[1]);
      if ((attr.currency || 'USD').toUpperCase() === 'USD') {
        const val = parseFloat(attr.cash ?? '');
        if (Number.isFinite(val)) lastCash = Number(val.toFixed(2));
      }
    }
    cashUsd = lastCash;
  }

  return { positions, cash_usd: cashUsd };
}

async function fetchIbkrStatementXml(token: string, queryId: string): Promise<string> {
  const reqUrl = `${SEND_REQUEST_URL}?t=${encodeURIComponent(token)}&q=${encodeURIComponent(queryId)}&v=3`;
  const initRes = await fetch(reqUrl, {
    headers: { 'User-Agent': 'LifeOSDashboard/1.0' },
    signal: AbortSignal.timeout(10_000),
  });
  const initXml = await initRes.text();
  const status = xmlTagValue(initXml, 'Status');
  if (status !== 'Success') {
    const code = xmlTagValue(initXml, 'ErrorCode');
    const msg = xmlTagValue(initXml, 'ErrorMessage') || initXml.slice(0, 160);
    throw new Error(`IBKR Flex 请求失败${code ? ` (${code})` : ''}：${msg}`);
  }

  const refCode = xmlTagValue(initXml, 'ReferenceCode');
  const getUrl = xmlTagValue(initXml, 'Url') || DEFAULT_GET_STATEMENT_URL;
  if (!refCode) {
    throw new Error('IBKR Flex 未返回 ReferenceCode');
  }

  const stmtUrl = `${getUrl}?q=${encodeURIComponent(refCode)}&t=${encodeURIComponent(token)}&v=3`;
  for (let attempt = 0; attempt < 6; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, 1800));
    }
    const stmtRes = await fetch(stmtUrl, {
      headers: { 'User-Agent': 'LifeOSDashboard/1.0' },
      signal: AbortSignal.timeout(12_000),
    });
    const stmtXml = await stmtRes.text();
    if (stmtXml.includes('<FlexQueryResponse') || stmtXml.includes('<FlexStatements')) {
      return stmtXml;
    }
    const errCode = xmlTagValue(stmtXml, 'ErrorCode');
    if (errCode === '1019' || errCode === '1018') {
      continue; // 报表生成中或短暂限流，继续重试
    }
    const errMsg = xmlTagValue(stmtXml, 'ErrorMessage') || stmtXml.slice(0, 160);
    throw new Error(`IBKR Flex 报表拉取失败${errCode ? ` (${errCode})` : ''}：${errMsg}`);
  }

  throw new Error('IBKR Flex 报表生成超时，请稍后再试');
}

function makeMutationId(): string {
  return `ibkr_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`;
}

function isIbkrPlatform(platform?: string): boolean {
  const p = (platform || '').trim().toUpperCase();
  return p === 'IBKR' || p.includes('盈透');
}

export async function syncIbkrHoldings(
  env: Env,
  explicitCardId?: string,
): Promise<IbkrSyncResponse> {
  const creds = await resolveIbkrCredentials(env);
  if (creds.source === 'none') {
    throw new Error('尚未配置 IBKR Flex Token 与 Query ID');
  }

  try {
    const backend = getBackend(env);
    const snap: Snapshot = await backend.snapshot();
    const cards = (snap.tables.Cards || []).filter((c) => c.deleted !== 'TRUE');
    const allHoldings = (snap.tables.Holdings || []).filter((h) => h.deleted !== 'TRUE');

    let targetCardId = explicitCardId?.trim() || '';
    if (!targetCardId) {
      const existingIbkr = allHoldings.find((h) => isIbkrPlatform(h.platform));
      if (existingIbkr?.card_id) {
        targetCardId = existingIbkr.card_id;
      } else {
        const firstPortfolio = cards.find((c) => parseCardLayout(c.layout_json).kind === 'portfolio');
        targetCardId = firstPortfolio?.id || '';
      }
    }
    if (!targetCardId) {
      throw new Error('未找到个人资产管理看板卡片，请先创建资产模块');
    }

    const xml = await fetchIbkrStatementXml(creds.token, creds.query_id);
    const parsed = parseIbkrFlexXml(xml);

    const cardHoldings = allHoldings.filter((h) => h.card_id === targetCardId);
    const ibkrHoldings = cardHoldings.filter((h) => isIbkrPlatform(h.platform));
    const existingUsBySym = new Map<string, Row>();
    for (const h of ibkrHoldings) {
      if (h.asset_type === 'us') {
        const sym = normalizeHoldingSymbol(h.symbol || '', 'us');
        if (sym) existingUsBySym.set(sym, h);
      }
    }

    const mutations: Mutation[] = [];
    const now = Date.now();
    let updated = 0;
    let added = 0;
    let removed = 0;
    let unchanged = 0;
    let sortCursor = cardHoldings.length;

    const seenSymbols = new Set<string>();

    for (const pos of parsed.positions) {
      seenSymbols.add(pos.symbol);
      const existing = existingUsBySym.get(pos.symbol);
      if (existing) {
        const oldQty = parseFloat(existing.quantity || '0') || 0;
        const oldCost = parseFloat(existing.cost_price || '0') || 0;
        const qtyChanged = Math.abs(oldQty - pos.quantity) > 1e-4;
        const costChanged = pos.cost_price > 0 && Math.abs(oldCost - pos.cost_price) > 1e-4;
        if (qtyChanged || costChanged) {
          mutations.push({
            mutation_id: makeMutationId(),
            table: 'Holdings',
            row_id: existing.id,
            op: 'upsert',
            base_version: existing.version || '0',
            patch: {
              quantity: String(pos.quantity),
              ...(pos.cost_price > 0 ? { cost_price: String(pos.cost_price) } : {}),
            },
            device: 'personal',
            client_ts: now,
          });
          updated++;
        } else {
          unchanged++;
        }
      } else {
        mutations.push({
          mutation_id: makeMutationId(),
          table: 'Holdings',
          row_id: `ibkr_${pos.symbol}_${now.toString(36)}`,
          op: 'upsert',
          base_version: '0',
          patch: {
            card_id: targetCardId,
            asset_type: 'us',
            symbol: pos.symbol,
            name: pos.name,
            quantity: String(pos.quantity),
            cost_price: String(pos.cost_price),
            market_price: '',
            currency: pos.currency,
            platform: 'IBKR',
            sort: String(sortCursor++),
            note: 'IBKR Flex 自动同步',
          },
          device: 'personal',
          client_ts: now,
        });
        added++;
      }
    }

    // 仅当本次报表确实包含头寸数据时，才清理已清仓的旧 IBKR 美股行
    if (parsed.positions.length > 0) {
      for (const [sym, row] of existingUsBySym.entries()) {
        if (!seenSymbols.has(sym)) {
          mutations.push({
            mutation_id: makeMutationId(),
            table: 'Holdings',
            row_id: row.id,
            op: 'delete',
            base_version: row.version || '0',
            patch: { deleted: 'TRUE' },
            device: 'personal',
            client_ts: now,
          });
          removed++;
        }
      }
    }

    // 同步 IBKR USD 现金
    if (parsed.cash_usd !== null && parsed.cash_usd >= 0) {
      const existingCash = ibkrHoldings.find((h) => h.asset_type === 'cash' && h.currency === 'USD');
      if (existingCash) {
        const oldCash = parseFloat(existingCash.quantity || '0') || 0;
        if (Math.abs(oldCash - parsed.cash_usd) > 0.005) {
          mutations.push({
            mutation_id: makeMutationId(),
            table: 'Holdings',
            row_id: existingCash.id,
            op: 'upsert',
            base_version: existingCash.version || '0',
            patch: { quantity: String(parsed.cash_usd) },
            device: 'personal',
            client_ts: now,
          });
          updated++;
        } else {
          unchanged++;
        }
      } else if (parsed.cash_usd > 0) {
        mutations.push({
          mutation_id: makeMutationId(),
          table: 'Holdings',
          row_id: `ibkr_cash_usd_${now.toString(36)}`,
          op: 'upsert',
          base_version: '0',
          patch: {
            card_id: targetCardId,
            asset_type: 'cash',
            symbol: 'CASH',
            name: 'IBKR美元现金',
            quantity: String(parsed.cash_usd),
            cost_price: '1',
            market_price: '1',
            currency: 'USD',
            platform: 'IBKR',
            sort: String(sortCursor++),
            note: 'IBKR Flex 自动同步',
          },
          device: 'personal',
          client_ts: now,
        });
        added++;
      }
    }

    if (mutations.length > 0) {
      await backend.mutate(mutations);
      const freshSnap = await backend.snapshot();
      await env.KV.put(SNAPSHOT_KEY, JSON.stringify(freshSnap), {
        metadata: { generated_at: freshSnap.generated_at },
      });
    }

    const syncedAt = new Date().toISOString();
    const summary = `同步 ${parsed.positions.length} 只美股${
      parsed.cash_usd !== null ? ` + $${parsed.cash_usd.toFixed(2)} 现金` : ''
    }（新增 ${added} / 更新 ${updated} / 清仓 ${removed}）`;

    await env.KV.put(
      IBKR_META_KEY,
      JSON.stringify({ last_sync_at: syncedAt, last_summary: summary } satisfies StoredIbkrMeta),
    );

    return {
      ok: true,
      card_id: targetCardId,
      updated,
      added,
      removed,
      unchanged,
      cash_usd: parsed.cash_usd,
      positions_count: parsed.positions.length,
      synced_at: syncedAt,
      summary,
    };
  } catch (err) {
    const msg = (err as Error).message || 'IBKR 同步失败';
    const prev = (await env.KV.get<StoredIbkrMeta>(IBKR_META_KEY, 'json')) || {};
    await env.KV.put(
      IBKR_META_KEY,
      JSON.stringify({ ...prev, last_error: msg } satisfies StoredIbkrMeta),
    );
    throw err;
  }
}
