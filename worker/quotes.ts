import type { Env } from './env';
import { getBackend } from './backend';
import {
  inferAssetFromInput,
  inferCurrency,
  isLiveQuotedHolding,
  isValidAssetType,
  normalizeHoldingSymbol,
  type AssetType,
  type NavPoint,
  type QuoteItem,
  type QuoteResponse,
  type Snapshot,
} from '../shared/schema';

const QUOTE_CACHE_PREFIX = 'quote:v1:';
const FX_CACHE_KEY = 'quote:v1:fx:USDCNY';
const NAV_INDEX_KEY = 'nav:index_v1';
const SNAPSHOT_KEY = 'snapshot_v2';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

interface RequestedSymbol {
  rawKey: string;
  mode: AssetType | 'auto';
  symbol: string;
}

function decodeGbk(buf: ArrayBuffer): string {
  for (const label of ['gb18030', 'gbk', 'utf-8']) {
    try {
      return new TextDecoder(label).decode(buf);
    } catch {
      // try next encoding
    }
  }
  return new TextDecoder().decode(buf);
}

function isChinaTradingWindow(now = new Date()): boolean {
  const cstMs = now.getTime() + 8 * 3600_000;
  const cst = new Date(cstMs);
  const day = cst.getUTCDay();
  if (day === 0 || day === 6) return false;
  const hm = cst.getUTCHours() * 100 + cst.getUTCMinutes();
  return hm >= 910 && hm <= 1535;
}

function isWeekdayWindow(now = new Date()): boolean {
  const cst = new Date(now.getTime() + 8 * 3600_000);
  const day = cst.getUTCDay();
  return day >= 1 && day <= 6;
}

function quoteTtlSeconds(type: AssetType): number {
  if (type === 'fund') return 300; // 5 minutes
  if (type === 'cn') return isChinaTradingWindow() ? 60 : 1800;
  if (type === 'gold') return isWeekdayWindow() ? 60 : 1800;
  if (type === 'us') return isWeekdayWindow() ? 60 : 1800;
  return 120;
}

function cnTencentCode(symbol: string): string {
  const s = symbol.trim().toLowerCase();
  if (/^(sh|sz|bj)\d{6}$/.test(s)) return s;
  const digits = s.replace(/\D/g, '').slice(0, 6);
  if (/^(6|5|900|11)/.test(digits)) return `sh${digits}`;
  if (/^(4|8|92)/.test(digits)) return `bj${digits}`;
  return `sz${digits}`;
}

function roundNum(n: number, decimals = 4): number {
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

export async function getUsdCnyRate(env: Env, force = false): Promise<{ USD_CNY: number; updated_at: string }> {
  if (!force) {
    const cached = await env.KV.get<{ USD_CNY: number; updated_at: string }>(FX_CACHE_KEY, 'json');
    if (cached && cached.USD_CNY > 1) return cached;
  }

  // 1. Primary: Sina real-time onshore USD/CNY
  try {
    const res = await fetch('https://hq.sinajs.cn/list=fx_susdcny', {
      headers: { Referer: 'https://finance.sina.com.cn/', 'User-Agent': UA },
      signal: AbortSignal.timeout(4500),
    });
    if (res.ok) {
      const txt = decodeGbk(await res.arrayBuffer());
      const m = txt.match(/hq_str_fx_susdcny="([^"]+)"/);
      if (m && m[1]) {
        const parts = m[1].split(',');
        const rate = parseFloat(parts[8] || parts[1] || '');
        if (Number.isFinite(rate) && rate > 3 && rate < 15) {
          const out = { USD_CNY: roundNum(rate, 4), updated_at: `${parts[17] || ''} ${parts[0] || ''}`.trim() };
          await env.KV.put(FX_CACHE_KEY, JSON.stringify(out), { expirationTtl: 3600 });
          return out;
        }
      }
    }
  } catch {
    // fallback below
  }

  // 2. Fallback: frankfurter.app ECB rate
  try {
    const res = await fetch('https://api.frankfurter.app/latest?from=USD&to=CNY', {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(4500),
    });
    if (res.ok) {
      const data = (await res.json()) as { date?: string; rates?: { CNY?: number } };
      const rate = Number(data?.rates?.CNY || 0);
      if (Number.isFinite(rate) && rate > 3 && rate < 15) {
        const out = { USD_CNY: roundNum(rate, 4), updated_at: data.date || new Date().toISOString().slice(0, 10) };
        await env.KV.put(FX_CACHE_KEY, JSON.stringify(out), { expirationTtl: 3600 });
        return out;
      }
    }
  } catch {
    // final fallback
  }

  return { USD_CNY: 7.1, updated_at: 'fallback' };
}

async function fetchTencentQuotes(
  items: { key: string; asset_type: 'cn' | 'us'; symbol: string; queryCode: string }[],
): Promise<Map<string, QuoteItem>> {
  const out = new Map<string, QuoteItem>();
  if (!items.length) return out;

  const chunks: (typeof items)[] = [];
  for (let i = 0; i < items.length; i += 40) chunks.push(items.slice(i, i + 40));

  for (const chunk of chunks) {
    try {
      const qList = chunk.map((it) => it.queryCode).join(',');
      const res = await fetch(`https://qt.gtimg.cn/q=${encodeURIComponent(qList)}`, {
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(5500),
      });
      if (!res.ok) continue;
      const text = decodeGbk(await res.arrayBuffer());
      const byQuery = new Map<string, string>();
      const re = /v_([A-Za-z0-9_.]+)="([^"]*)";/g;
      let match: RegExpExecArray | null;
      while ((match = re.exec(text)) !== null) {
        byQuery.set(match[1].toLowerCase(), match[2]);
      }

      for (const item of chunk) {
        const raw = byQuery.get(item.queryCode.toLowerCase());
        if (!raw) continue;
        const p = raw.split('~');
        if (p.length < 33) continue;
        const name = (p[1] || '').trim();
        const price = parseFloat(p[3] || '0');
        const prevClose = parseFloat(p[4] || '0') || price;
        if (!name || !Number.isFinite(price) || price <= 0) continue;
        const change = Number.isFinite(parseFloat(p[31])) ? parseFloat(p[31]) : roundNum(price - prevClose, 4);
        const changePct = Number.isFinite(parseFloat(p[32]))
          ? parseFloat(p[32])
          : prevClose > 0
            ? roundNum(((price - prevClose) / prevClose) * 100, 2)
            : 0;
        const rawTs = (p[30] || '').trim();
        const updatedAt = /^\d{14}$/.test(rawTs)
          ? `${rawTs.slice(0, 4)}-${rawTs.slice(4, 6)}-${rawTs.slice(6, 8)} ${rawTs.slice(8, 10)}:${rawTs.slice(10, 12)}`
          : rawTs;

        out.set(item.key, {
          key: item.key,
          asset_type: item.asset_type,
          symbol: item.symbol,
          name,
          price: roundNum(price, 4),
          prev_close: roundNum(prevClose, 4),
          change: roundNum(change, 4),
          change_pct: roundNum(changePct, 2),
          currency: inferCurrency(item.asset_type),
          updated_at: updatedAt,
          price_source: 'live',
          ok: true,
        });
      }
    } catch {
      // ignore chunk error, unresolved items handled by caller
    }
  }
  return out;
}

async function fetchYahooUsQuotes(
  items: { key: string; symbol: string }[],
): Promise<Map<string, QuoteItem>> {
  const out = new Map<string, QuoteItem>();
  if (!items.length) return out;

  await Promise.all(
    items.map(async (item) => {
      const yahooSym = item.symbol.trim().toUpperCase().replace(/\./g, '-');
      if (!yahooSym) return;
      try {
        const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
          yahooSym,
        )}?interval=1d&range=1d&includePrePost=true`;
        const res = await fetch(url, {
          headers: { 'User-Agent': UA, Accept: 'application/json' },
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) return;
        const json = (await res.json()) as {
          chart?: {
            result?: {
              meta?: {
                shortName?: string;
                longName?: string;
                regularMarketPrice?: number;
                regularMarketTime?: number;
                regularMarketChangePercent?: number;
                chartPreviousClose?: number;
                previousClose?: number;
                fulldayPrice?: number;
                fulldayChange?: number;
                fulldayChangePercent?: number;
              };
            }[];
          };
        };
        const meta = json?.chart?.result?.[0]?.meta;
        if (!meta) return;

        const hasFullday = typeof meta.fulldayPrice === 'number' && meta.fulldayPrice > 0;
        const regPrice = typeof meta.regularMarketPrice === 'number' ? meta.regularMarketPrice : 0;
        const price = hasFullday ? meta.fulldayPrice! : regPrice;
        if (!Number.isFinite(price) || price <= 0) return;

        const prevCloseRaw = meta.chartPreviousClose ?? meta.previousClose ?? regPrice ?? price;
        const prevClose = Number.isFinite(prevCloseRaw) && prevCloseRaw > 0 ? prevCloseRaw : price;

        const change =
          hasFullday && typeof meta.fulldayChange === 'number' && Number.isFinite(meta.fulldayChange)
            ? meta.fulldayChange
            : price - prevClose;
        const changePct =
          hasFullday && typeof meta.fulldayChangePercent === 'number' && Number.isFinite(meta.fulldayChangePercent)
            ? meta.fulldayChangePercent
            : prevClose > 0
              ? ((price - prevClose) / prevClose) * 100
              : 0;

        const isExtended = hasFullday && regPrice > 0 && Math.abs(price - regPrice) > 1e-6;
        const tsMs = isExtended
          ? Date.now()
          : typeof meta.regularMarketTime === 'number' && meta.regularMarketTime > 0
            ? meta.regularMarketTime * 1000
            : Date.now();
        const updatedAt = new Date(tsMs + 8 * 3600_000).toISOString().replace('T', ' ').slice(0, 16);

        const name = (meta.shortName || meta.longName || item.symbol).trim();
        out.set(item.key, {
          key: item.key,
          asset_type: 'us',
          symbol: item.symbol,
          name,
          price: roundNum(price, 4),
          prev_close: roundNum(prevClose, 4),
          change: roundNum(change, 4),
          change_pct: roundNum(changePct, 2),
          currency: 'USD',
          updated_at: updatedAt,
          price_source: 'live',
          ok: true,
        });
      } catch {
        // fallback to Tencent handled by caller
      }
    }),
  );

  return out;
}

async function fetchGoldQuotes(
  items: { key: string; symbol: string }[],
  usdCny: number,
): Promise<Map<string, QuoteItem>> {
  const out = new Map<string, QuoteItem>();
  if (!items.length) return out;

  let auQuote: Omit<QuoteItem, 'key' | 'symbol'> | null = null;

  // 1. Primary SGE Au99.99 (RMB/g): Eastmoney push2
  try {
    const res = await fetch(
      'https://push2.eastmoney.com/api/qt/stock/get?secid=118.AU9999&fields=f43,f57,f58,f59,f60,f86,f169,f170',
      {
        headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/' },
        signal: AbortSignal.timeout(4500),
      },
    );
    if (res.ok) {
      const json = (await res.json()) as {
        data?: { f43?: number; f58?: string; f59?: number; f60?: number; f86?: number; f169?: number; f170?: number };
      };
      const d = json.data;
      if (d && typeof d.f43 === 'number' && d.f43 > 0) {
        const scale = 10 ** (typeof d.f59 === 'number' ? d.f59 : 2);
        const price = d.f43 / scale;
        const prevClose = (d.f60 || d.f43) / scale;
        const change = typeof d.f169 === 'number' ? d.f169 / scale : price - prevClose;
        const changePct =
          typeof d.f170 === 'number' ? d.f170 / 100 : prevClose > 0 ? ((price - prevClose) / prevClose) * 100 : 0;
        const ts = d.f86
          ? new Date(d.f86 * 1000 + 8 * 3600_000).toISOString().replace('T', ' ').slice(0, 16)
          : new Date().toISOString().slice(0, 10);
        auQuote = {
          asset_type: 'gold',
          name: '黄金 Au99.99',
          price: roundNum(price, 2),
          prev_close: roundNum(prevClose, 2),
          change: roundNum(change, 2),
          change_pct: roundNum(changePct, 2),
          currency: 'CNY',
          updated_at: ts,
          price_source: 'live',
          ok: true,
        };
      }
    }
  } catch {
    // fallback to Sina SGE_AU9999
  }

  // 2. Fallback SGE Au99.99: Sina SGE_AU9999
  if (!auQuote) {
    try {
      const res = await fetch('https://hq.sinajs.cn/list=SGE_AU9999', {
        headers: { Referer: 'https://finance.sina.com.cn/', 'User-Agent': UA },
        signal: AbortSignal.timeout(4500),
      });
      if (res.ok) {
        const txt = decodeGbk(await res.arrayBuffer());
        const m = txt.match(/hq_str_SGE_AU9999="([^"]+)"/);
        if (m && m[1]) {
          const p = m[1].split(',');
          const rawLast = parseFloat(p[3] || '0');
          const prevClose = parseFloat(p[5] || '0');
          const price = rawLast > 0 ? rawLast : prevClose;
          if (price > 0) {
            const base = prevClose > 0 ? prevClose : price;
            const change = price - base;
            const changePct = base > 0 ? (change / base) * 100 : 0;
            auQuote = {
              asset_type: 'gold',
              name: '黄金 Au99.99',
              price: roundNum(price, 2),
              prev_close: roundNum(base, 2),
              change: roundNum(change, 2),
              change_pct: roundNum(changePct, 2),
              currency: 'CNY',
              updated_at: (p[16] || '').trim(),
              price_source: 'live',
              ok: true,
            };
          }
        }
      }
    } catch {
      // ignore
    }
  }

  for (const item of items) {
    if (item.symbol === 'XAU') {
      // Spot London Gold converted to CNY/gram if explicitly requested as XAU
      try {
        const res = await fetch('https://hq.sinajs.cn/list=hf_XAU', {
          headers: { Referer: 'https://finance.sina.com.cn/', 'User-Agent': UA },
          signal: AbortSignal.timeout(4500),
        });
        if (res.ok) {
          const txt = decodeGbk(await res.arrayBuffer());
          const m = txt.match(/hq_str_hf_XAU="([^"]+)"/);
          if (m && m[1]) {
            const p = m[1].split(',');
            const usdOz = parseFloat(p[0] || '0');
            const prevUsdOz = parseFloat(p[7] || '0') || usdOz;
            if (usdOz > 0) {
              const price = (usdOz * usdCny) / 31.1034768;
              const prevClose = (prevUsdOz * usdCny) / 31.1034768;
              const change = price - prevClose;
              const changePct = prevClose > 0 ? (change / prevClose) * 100 : 0;
              out.set(item.key, {
                key: item.key,
                asset_type: 'gold',
                symbol: 'XAU',
                name: '伦敦金 (折合人民币/克)',
                price: roundNum(price, 2),
                prev_close: roundNum(prevClose, 2),
                change: roundNum(change, 2),
                change_pct: roundNum(changePct, 2),
                currency: 'CNY',
                updated_at: `${p[12] || ''} ${p[6] || ''}`.trim(),
                price_source: 'live',
                ok: true,
              });
              continue;
            }
          }
        }
      } catch {
        // fall through to Au99.99 if hf_XAU fails
      }
    }
    if (auQuote) {
      out.set(item.key, { ...auQuote, key: item.key, symbol: item.symbol });
    }
  }
  return out;
}

async function fetchFundQuotes(items: { key: string; symbol: string }[]): Promise<Map<string, QuoteItem>> {
  const out = new Map<string, QuoteItem>();
  if (!items.length) return out;

  const codes = Array.from(new Set(items.map((it) => it.symbol).filter((c) => /^\d{6}$/.test(c))));
  if (!codes.length) return out;

  interface EmFundInfo {
    name: string;
    nav: number;
    navDate: string;
    navChgPct: number;
    estPrice: number;
    estPct: number;
    estTime: string;
  }

  const emMap = new Map<string, EmFundInfo>();
  const sinaEstMap = new Map<
    string,
    { name: string; estPrice: number; prevNav: number; estPct: number; estDate: string; estTime: string }
  >();
  const sinaNavMap = new Map<string, { name: string; nav: number; prevNav: number; navDate: string }>();

  // Fetch Eastmoney mobile batch API + Sina fund valuation/NAV in parallel
  await Promise.all([
    (async () => {
      try {
        const url = `https://fundmobapi.eastmoney.com/FundMNewApi/FundMNFInfo?pageIndex=1&pageSize=${Math.max(
          50,
          codes.length + 5,
        )}&plat=Android&appType=ttjj&product=EFund&Version=1&deviceid=lifeos&Fcodes=${codes.join(',')}`;
        const res = await fetch(url, {
          headers: { 'User-Agent': UA },
          signal: AbortSignal.timeout(5500),
        });
        if (!res.ok) return;
        const json = (await res.json()) as {
          Datas?: {
            FCODE?: string;
            SHORTNAME?: string;
            PDATE?: string;
            NAV?: string;
            NAVCHGRT?: string;
            GSZ?: string | null;
            GSZZL?: string | null;
            GZTIME?: string | null;
          }[];
        };
        for (const row of json.Datas || []) {
          const code = String(row.FCODE || '').trim();
          if (!code) continue;
          emMap.set(code, {
            name: String(row.SHORTNAME || '').trim(),
            nav: parseFloat(String(row.NAV || '0')) || 0,
            navDate: String(row.PDATE || '').trim(),
            navChgPct: parseFloat(String(row.NAVCHGRT || '0')) || 0,
            estPrice: parseFloat(String(row.GSZ || '0')) || 0,
            estPct: parseFloat(String(row.GSZZL || '0')) || 0,
            estTime: String(row.GZTIME || '').trim(),
          });
        }
      } catch {
        // fallback to Sina
      }
    })(),
    (async () => {
      try {
        const sinaCodes = codes.flatMap((c) => [`fu_${c}`, `f_${c}`]).join(',');
        const res = await fetch(`https://hq.sinajs.cn/list=${sinaCodes}`, {
          headers: { Referer: 'https://finance.sina.com.cn/', 'User-Agent': UA },
          signal: AbortSignal.timeout(5500),
        });
        if (!res.ok) return;
        const txt = decodeGbk(await res.arrayBuffer());
        const re = /hq_str_(fu|f)_(\d{6})="([^"]*)"/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(txt)) !== null) {
          const kind = m[1];
          const code = m[2];
          const body = m[3];
          if (!body) continue;
          const p = body.split(',');
          if (kind === 'fu' && p.length >= 8) {
            sinaEstMap.set(code, {
              name: (p[0] || '').trim(),
              estTime: (p[1] || '').trim(),
              estPrice: parseFloat(p[2] || '0') || 0,
              prevNav: parseFloat(p[3] || '0') || 0,
              estPct: parseFloat(p[6] || '0') || 0,
              estDate: (p[7] || '').trim(),
            });
          } else if (kind === 'f' && p.length >= 5) {
            sinaNavMap.set(code, {
              name: (p[0] || '').trim(),
              nav: parseFloat(p[1] || '0') || 0,
              prevNav: parseFloat(p[3] || '0') || 0,
              navDate: (p[4] || '').trim(),
            });
          }
        }
      } catch {
        // ignore
      }
    })(),
  ]);

  for (const item of items) {
    const code = item.symbol;
    const em = emMap.get(code);
    const sEst = sinaEstMap.get(code);
    const sNav = sinaNavMap.get(code);

    const name = em?.name || sEst?.name || sNav?.name || '';
    const officialNav = em?.nav || sNav?.nav || 0;
    const officialDate = em?.navDate || sNav?.navDate || '';
    const officialPct =
      em && Number.isFinite(em.navChgPct) && em.nav > 0
        ? em.navChgPct
        : sNav && sNav.nav > 0 && sNav.prevNav > 0
          ? ((sNav.nav - sNav.prevNav) / sNav.prevNav) * 100
          : 0;

    const estPrice = (em?.estPrice && em.estPrice > 0 ? em.estPrice : sEst?.estPrice) || 0;
    const estDate = em?.estTime ? em.estTime.slice(0, 10) : sEst?.estDate || '';
    const estFullTime = em?.estTime || (sEst ? `${sEst.estDate} ${sEst.estTime}`.trim() : '');
    const estBaseNav = officialNav > 0 ? officialNav : sEst?.prevNav || estPrice;

    if (!name && officialNav <= 0 && estPrice <= 0) continue;

    // Use intraday valuation only when valuation date is strictly newer than published official NAV date
    const useEst = estPrice > 0 && (!officialDate || (estDate && estDate > officialDate));

    if (useEst) {
      const prevClose = estBaseNav > 0 ? estBaseNav : estPrice;
      const change = estPrice - prevClose;
      const changePct = prevClose > 0 ? (change / prevClose) * 100 : sEst?.estPct || 0;
      out.set(item.key, {
        key: item.key,
        asset_type: 'fund',
        symbol: code,
        name: name || code,
        price: roundNum(estPrice, 4),
        prev_close: roundNum(prevClose, 4),
        change: roundNum(change, 4),
        change_pct: roundNum(changePct, 2),
        currency: 'CNY',
        updated_at: estFullTime || estDate,
        price_source: 'est',
        ok: true,
      });
    } else if (officialNav > 0) {
      const prevClose =
        sNav && sNav.prevNav > 0 && sNav.navDate === officialDate
          ? sNav.prevNav
          : officialPct !== -100
            ? officialNav / (1 + officialPct / 100)
            : officialNav;
      const change = officialNav - prevClose;
      out.set(item.key, {
        key: item.key,
        asset_type: 'fund',
        symbol: code,
        name: name || code,
        price: roundNum(officialNav, 4),
        prev_close: roundNum(prevClose, 4),
        change: roundNum(change, 4),
        change_pct: roundNum(officialPct, 2),
        currency: 'CNY',
        updated_at: officialDate,
        price_source: 'nav',
        ok: true,
      });
    }
  }

  return out;
}

export function parseQuoteListParam(rawList: string): RequestedSymbol[] {
  const tokens = rawList
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 80);

  const seen = new Set<string>();
  const out: RequestedSymbol[] = [];

  for (const tok of tokens) {
    const colonIdx = tok.indexOf(':');
    if (colonIdx !== -1) {
      const prefix = tok.slice(0, colonIdx).trim().toLowerCase();
      const rest = tok.slice(colonIdx + 1).trim();
      if (!rest) continue;
      if (prefix === 'fund' || prefix === 'gold' || prefix === 'us' || prefix === 'cn') {
        const sym = normalizeHoldingSymbol(rest, prefix);
        const key = `${prefix}:${sym}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ rawKey: key, mode: prefix, symbol: sym });
        }
        continue;
      }
      if (prefix === 'auto') {
        const key = `auto:${rest.toUpperCase()}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ rawKey: key, mode: 'auto', symbol: rest });
        }
        continue;
      }
    }
    const inferred = inferAssetFromInput(tok);
    if (inferred.ambiguous) {
      const key = `auto:${inferred.symbol}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ rawKey: key, mode: 'auto', symbol: inferred.symbol });
      }
    } else {
      const key = `${inferred.asset_type}:${inferred.symbol}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ rawKey: key, mode: inferred.asset_type, symbol: inferred.symbol });
      }
    }
  }
  return out;
}

export async function fetchQuotesWithCache(
  env: Env,
  requested: RequestedSymbol[],
  force = false,
): Promise<QuoteResponse> {
  const fx = await getUsdCnyRate(env, force);
  const quotes: Record<string, QuoteItem> = {};
  if (!requested.length) {
    return { quotes, fx, fetched_at: Date.now() };
  }

  // Expand `auto` items into concrete candidate fetches
  interface ConcreteTask {
    canonicalKey: string;
    asset_type: AssetType;
    symbol: string;
  }

  const taskMap = new Map<string, ConcreteTask>();
  const autoResolution = new Map<
    string,
    { rawInput: string; candidates: { canonicalKey: string; asset_type: AssetType; symbol: string }[] }
  >();

  for (const req of requested) {
    if (req.mode !== 'auto') {
      const canonicalKey = `${req.mode}:${req.symbol}`;
      taskMap.set(canonicalKey, { canonicalKey, asset_type: req.mode, symbol: req.symbol });
    } else {
      const guessed = inferAssetFromInput(req.symbol);
      const candidates: { canonicalKey: string; asset_type: AssetType; symbol: string }[] = [
        {
          canonicalKey: `${guessed.asset_type}:${guessed.symbol}`,
          asset_type: guessed.asset_type,
          symbol: guessed.symbol,
        },
      ];
      if (/^\d{6}$/.test(guessed.symbol)) {
        const altType: AssetType = guessed.asset_type === 'fund' ? 'cn' : 'fund';
        candidates.push({
          canonicalKey: `${altType}:${guessed.symbol}`,
          asset_type: altType,
          symbol: guessed.symbol,
        });
      }
      autoResolution.set(req.rawKey, { rawInput: req.symbol, candidates });
      for (const c of candidates) taskMap.set(c.canonicalKey, c);
    }
  }

  const resolvedMap = new Map<string, QuoteItem>();
  const misses: ConcreteTask[] = [];

  if (!force) {
    await Promise.all(
      Array.from(taskMap.values()).map(async (task) => {
        const hit = await env.KV.get<QuoteItem>(`${QUOTE_CACHE_PREFIX}${task.canonicalKey}`, 'json');
        if (hit && hit.ok && hit.price > 0) {
          resolvedMap.set(task.canonicalKey, hit);
        } else {
          misses.push(task);
        }
      }),
    );
  } else {
    misses.push(...taskMap.values());
  }

  if (misses.length > 0) {
    const cnTasks = misses
      .filter((t): t is ConcreteTask & { asset_type: 'cn' } => t.asset_type === 'cn')
      .map((t) => ({
        key: t.canonicalKey,
        asset_type: t.asset_type,
        symbol: t.symbol,
        queryCode: cnTencentCode(t.symbol),
      }));
    const usTasks = misses
      .filter((t) => t.asset_type === 'us')
      .map((t) => ({
        key: t.canonicalKey,
        symbol: t.symbol,
      }));
    const goldTasks = misses
      .filter((t) => t.asset_type === 'gold')
      .map((t) => ({ key: t.canonicalKey, symbol: t.symbol }));
    const fundTasks = misses
      .filter((t) => t.asset_type === 'fund')
      .map((t) => ({ key: t.canonicalKey, symbol: t.symbol }));

    const [cnRes, usYahooRes, goldRes, fundRes] = await Promise.all([
      fetchTencentQuotes(cnTasks),
      fetchYahooUsQuotes(usTasks),
      fetchGoldQuotes(goldTasks, fx.USD_CNY),
      fetchFundQuotes(fundTasks),
    ]);

    // Fallback to Tencent for any US symbol that Yahoo failed to resolve
    const usFallbackTasks = usTasks
      .filter((t) => !usYahooRes.has(t.key))
      .map((t) => ({
        key: t.key,
        asset_type: 'us' as const,
        symbol: t.symbol,
        queryCode: `us${t.symbol}`,
      }));
    const usFallbackRes = usFallbackTasks.length ? await fetchTencentQuotes(usFallbackTasks) : new Map<string, QuoteItem>();

    const freshItems: QuoteItem[] = [
      ...cnRes.values(),
      ...usYahooRes.values(),
      ...usFallbackRes.values(),
      ...goldRes.values(),
      ...fundRes.values(),
    ];
    await Promise.all(
      freshItems.map(async (item) => {
        resolvedMap.set(item.key, item);
        await env.KV.put(`${QUOTE_CACHE_PREFIX}${item.key}`, JSON.stringify(item), {
          expirationTtl: quoteTtlSeconds(item.asset_type),
        });
      }),
    );
  }

  for (const req of requested) {
    if (req.mode !== 'auto') {
      const hit = resolvedMap.get(req.rawKey);
      quotes[req.rawKey] =
        hit || {
          key: req.rawKey,
          asset_type: req.mode,
          symbol: req.symbol,
          name: '',
          price: 0,
          prev_close: 0,
          change: 0,
          change_pct: 0,
          currency: inferCurrency(req.mode),
          updated_at: '',
          ok: false,
        };
    } else {
      const info = autoResolution.get(req.rawKey)!;
      let chosen: QuoteItem | undefined;
      for (const c of info.candidates) {
        const hit = resolvedMap.get(c.canonicalKey);
        if (hit && hit.ok && hit.price > 0) {
          chosen = hit;
          break;
        }
      }
      if (chosen) {
        quotes[req.rawKey] = chosen;
        quotes[chosen.key] = chosen;
      } else {
        const fallback = info.candidates[0];
        quotes[req.rawKey] = {
          key: fallback.canonicalKey,
          asset_type: fallback.asset_type,
          symbol: fallback.symbol,
          name: '',
          price: 0,
          prev_close: 0,
          change: 0,
          change_pct: 0,
          currency: inferCurrency(fallback.asset_type),
          updated_at: '',
          ok: false,
        };
      }
    }
  }

  return { quotes, fx, fetched_at: Date.now() };
}

/**
 * Determine the effective portfolio snapshot date (YYYY-MM-DD in China Standard Time,
 * rolling 00:00–05:59 CST back to the previous calendar day so the 05:05 CST post-US-close
 * cron updates that trading day's final NAV).
 */
function effectiveTradingDate(now = new Date()): string {
  const shifted = new Date(now.getTime() + (8 - 6) * 3600_000);
  return shifted.toISOString().slice(0, 10);
}

export async function getNavHistory(env: Env, days = 180): Promise<NavPoint[]> {
  const list = (await env.KV.get<NavPoint[]>(NAV_INDEX_KEY, 'json')) || [];
  if (days <= 0 || list.length <= days) return list;
  return list.slice(list.length - days);
}

function todayCstDateString(now = new Date()): string {
  return new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
}

function daysBetweenDateStrings(fromDate: string, toDate: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) return 0;
  const t1 = Date.parse(`${fromDate}T00:00:00Z`);
  const t2 = Date.parse(`${toDate}T00:00:00Z`);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 0;
  return Math.max(0, Math.floor((t2 - t1) / 86_400_000));
}

export async function recordPortfolioNavSnapshot(env: Env, forceQuotes = false): Promise<NavPoint | null> {
  let snap = await env.KV.get<Snapshot>(SNAPSHOT_KEY, 'json');
  if (!snap) {
    try {
      snap = await getBackend(env).snapshot();
    } catch {
      return null;
    }
  }

  const activeCardIds = new Set((snap.tables.Cards || []).filter((c) => c.deleted !== 'TRUE').map((c) => c.id));
  const holdings = (snap.tables.Holdings || []).filter(
    (h) => h.deleted !== 'TRUE' && h.card_id && activeCardIds.has(h.card_id) && parseFloat(h.quantity || '0') > 0,
  );

  if (!holdings.length) return null;

  const reqSymbols: RequestedSymbol[] = [];
  const seen = new Set<string>();
  for (const h of holdings) {
    const type: AssetType = isValidAssetType(h.asset_type) ? h.asset_type : 'fund';
    const sym = normalizeHoldingSymbol(h.symbol || '', type);
    if (!isLiveQuotedHolding(type, sym) || !sym) continue;
    const key = `${type}:${sym}`;
    if (!seen.has(key)) {
      seen.add(key);
      reqSymbols.push({ rawKey: key, mode: type, symbol: sym });
    }
  }

  const { quotes, fx } = await fetchQuotesWithCache(env, reqSymbols, forceQuotes);

  let netWorthCny = 0;
  let investCostCny = 0;
  let investPnlCny = 0;
  const byCard: Record<string, { total_cny: number; cost_cny: number; pnl_cny: number }> = {};

  const todayCst = todayCstDateString();

  for (const h of holdings) {
    const type: AssetType = isValidAssetType(h.asset_type) ? h.asset_type : 'fund';
    const sym = normalizeHoldingSymbol(h.symbol || '', type);
    const qty = parseFloat(h.quantity || '0') || 0;
    const costPrice = parseFloat(h.cost_price || '0') || 0;
    const manualPrice = parseFloat(h.market_price || '0') || 0;
    const apr = Math.max(0, parseFloat(h.apr || '0') || 0);
    const baseDate = (h.apr_date || h.updated_at || '').slice(0, 10);
    const elapsedDays = apr > 0 ? daysBetweenDateStrings(baseDate, todayCst) : 0;
    if (qty <= 0) continue;

    const currency = h.currency === 'USD' || type === 'us' ? 'USD' : 'CNY';
    const rate = currency === 'USD' ? fx.USD_CNY : 1;
    const bucket = (byCard[h.card_id] ||= { total_cny: 0, cost_cny: 0, pnl_cny: 0 });

    if (type === 'cash') {
      const accrued = apr > 0 ? qty * (apr / 100) * (elapsedDays / 365) : 0;
      const valCny = (qty + accrued) * rate;
      netWorthCny += valCny;
      bucket.total_cny = roundNum(bucket.total_cny + valCny, 2);
      continue;
    }

    if (type === 'debt') {
      const debtCny = qty * rate;
      netWorthCny -= debtCny;
      bucket.total_cny = roundNum(bucket.total_cny - debtCny, 2);
      continue;
    }

    const q = isLiveQuotedHolding(type, sym) && sym ? quotes[`${type}:${sym}`] : undefined;
    const rawUnitPrice =
      q && q.ok && q.price > 0 ? q.price : manualPrice > 0 ? manualPrice : costPrice;
    const accruedUnit = !q?.ok && apr > 0 ? rawUnitPrice * (apr / 100) * (elapsedDays / 365) : 0;
    const unitPrice = rawUnitPrice + accruedUnit;
    const effectiveCost = costPrice > 0 ? costPrice : rawUnitPrice;

    const mkt = qty * unitPrice * rate;
    const cst = qty * effectiveCost * rate;
    const pnl = mkt - cst;

    netWorthCny += mkt;
    investCostCny += cst;
    investPnlCny += pnl;

    bucket.total_cny = roundNum(bucket.total_cny + mkt, 2);
    bucket.cost_cny = roundNum(bucket.cost_cny + cst, 2);
    bucket.pnl_cny = roundNum(bucket.pnl_cny + pnl, 2);
  }

  const date = effectiveTradingDate();
  const point: NavPoint = {
    date,
    total_cny: roundNum(netWorthCny, 2),
    cost_cny: roundNum(investCostCny, 2),
    pnl_cny: roundNum(investPnlCny, 2),
    by_card: byCard,
  };

  await env.KV.put(`nav:${date}`, JSON.stringify(point));

  const existing = (await env.KV.get<NavPoint[]>(NAV_INDEX_KEY, 'json')) || [];
  const idx = existing.findIndex((p) => p.date === date);
  if (idx !== -1) existing[idx] = point;
  else existing.push(point);
  existing.sort((a, b) => a.date.localeCompare(b.date));
  const trimmed = existing.length > 365 ? existing.slice(existing.length - 365) : existing;
  await env.KV.put(NAV_INDEX_KEY, JSON.stringify(trimmed));

  return point;
}
