import type {
  IbkrStatusResponse,
  IbkrSyncResponse,
  MutateResponse,
  Mutation,
  NavHistoryResponse,
  NavPoint,
  QuoteResponse,
  SnapshotResponse,
  UnfurlResponse,
  UploadImageRequest,
  UploadImageResponse,
} from '../../shared/schema';
import type { DeviceMode } from './storage';

export class AuthError extends Error {
  constructor(message = '登录已过期，请重新登录') {
    super(message);
    this.name = 'AuthError';
  }
}

const HEADERS = { 'Content-Type': 'application/json', 'X-LifeOS': '1' };

async function parseJson<T>(res: Response): Promise<T> {
  const ct = res.headers.get('Content-Type') || '';
  if (res.status === 401) throw new AuthError();
  if (!ct.includes('application/json')) {
    throw new Error(`服务端返回非 JSON 响应 (HTTP ${res.status})`);
  }
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || `请求失败 (HTTP ${res.status})`);
  return data;
}

export async function apiLogin(password: string, device: DeviceMode): Promise<{ ok: true; device: DeviceMode }> {
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: HEADERS,
    body: JSON.stringify({ password, device }),
  });
  return parseJson(res);
}

export async function apiLogout(): Promise<void> {
  await fetch('/api/logout', { method: 'POST', headers: HEADERS }).catch(() => undefined);
}

export async function apiMe(): Promise<{ device: DeviceMode; exp: number; backend: 'gas' | 'mock' }> {
  const res = await fetch('/api/me', { headers: { 'X-LifeOS': '1' } });
  return parseJson(res);
}

export async function apiGetSnapshot(
  etag?: string | null,
): Promise<{ notModified: true; stale: boolean } | { notModified: false; data: SnapshotResponse; etag: string | null }> {
  const headers: Record<string, string> = { 'X-LifeOS': '1' };
  if (etag) headers['If-None-Match'] = etag;
  const res = await fetch('/api/snapshot', { headers });
  if (res.status === 401) throw new AuthError();
  if (res.status === 304) {
    return { notModified: true, stale: res.headers.get('X-Stale') === 'true' };
  }
  const data = await parseJson<SnapshotResponse>(res);
  return { notModified: false, data, etag: res.headers.get('ETag') };
}

export async function apiForceRefresh(): Promise<SnapshotResponse> {
  const res = await fetch('/api/refresh', { method: 'POST', headers: HEADERS });
  return parseJson<SnapshotResponse>(res);
}

export async function apiMutate(mutations: Mutation[]): Promise<MutateResponse> {
  const res = await fetch('/api/mutate', {
    method: 'POST',
    headers: HEADERS,
    body: JSON.stringify({ mutations }),
  });
  return parseJson<MutateResponse>(res);
}

export async function apiUploadImage(req: UploadImageRequest): Promise<UploadImageResponse> {
  const res = await fetch('/api/upload', {
    method: 'POST',
    headers: HEADERS,
    body: JSON.stringify(req),
  });
  return parseJson<UploadImageResponse>(res);
}

export async function apiUnfurl(urls: string[]): Promise<UnfurlResponse> {
  const res = await fetch('/api/unfurl', {
    method: 'POST',
    headers: HEADERS,
    body: JSON.stringify({ urls }),
  });
  return parseJson<UnfurlResponse>(res);
}

export async function apiGetQuotes(list: string[], force = false): Promise<QuoteResponse> {
  const params = new URLSearchParams();
  params.set('list', list.join(','));
  if (force) params.set('force', '1');
  const res = await fetch(`/api/quote?${params.toString()}`, { headers: { 'X-LifeOS': '1' } });
  return parseJson<QuoteResponse>(res);
}

export async function apiGetNavHistory(days = 180): Promise<NavHistoryResponse> {
  const res = await fetch(`/api/nav?days=${days}`, { headers: { 'X-LifeOS': '1' } });
  return parseJson<NavHistoryResponse>(res);
}

export async function apiRecordNavSnapshot(): Promise<{ point: NavPoint | null; points: NavPoint[] }> {
  const res = await fetch('/api/nav/snapshot', { method: 'POST', headers: HEADERS });
  return parseJson<{ point: NavPoint | null; points: NavPoint[] }>(res);
}

export async function apiGetIbkrStatus(): Promise<IbkrStatusResponse> {
  const res = await fetch('/api/ibkr/status', { headers: { 'X-LifeOS': '1' } });
  return parseJson<IbkrStatusResponse>(res);
}

export async function apiSaveIbkrConfig(token: string, queryId: string): Promise<IbkrStatusResponse> {
  const res = await fetch('/api/ibkr/config', {
    method: 'POST',
    headers: HEADERS,
    body: JSON.stringify({ token, query_id: queryId }),
  });
  return parseJson<IbkrStatusResponse>(res);
}

export async function apiSyncIbkr(cardId?: string): Promise<IbkrSyncResponse> {
  const res = await fetch('/api/ibkr/sync', {
    method: 'POST',
    headers: HEADERS,
    body: JSON.stringify({ card_id: cardId }),
  });
  return parseJson<IbkrSyncResponse>(res);
}
