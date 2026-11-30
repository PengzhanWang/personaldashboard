import React, { useEffect, useState } from 'react';
import type { IbkrStatusResponse } from '../../shared/schema';
import { apiGetIbkrStatus, apiSaveIbkrConfig, apiSyncIbkr } from '../lib/api';
import { useStore } from '../lib/store';

export function IbkrSyncModal({
  cardId,
  onClose,
}: {
  cardId: string;
  onClose: () => void;
}) {
  const { refresh, refreshQuotes, showToast } = useStore();
  const [status, setStatus] = useState<IbkrStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [token, setToken] = useState('');
  const [queryId, setQueryId] = useState('');
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    apiGetIbkrStatus()
      .then((res) => setStatus(res))
      .catch(() => undefined)
      .finally(() => setLoading(false));
  }, []);

  async function handleSaveConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!token.trim() || !queryId.trim()) {
      showToast('请同时输入 Flex Token 和 Flex Query ID');
      return;
    }
    setSaving(true);
    try {
      const next = await apiSaveIbkrConfig(token.trim(), queryId.trim());
      setStatus(next);
      setToken('');
      setQueryId('');
      showToast('IBKR Flex 凭证已安全保存，点击「立即同步」拉取最新仓位');
    } catch (err) {
      showToast((err as Error).message || '保存配置失败');
    } finally {
      setSaving(false);
    }
  }

  async function handleClearConfig() {
    setSaving(true);
    try {
      const next = await apiSaveIbkrConfig('', '');
      setStatus(next);
      showToast('已清除 KV 中保存的 IBKR 凭证');
    } catch (err) {
      showToast((err as Error).message || '清除失败');
    } finally {
      setSaving(false);
    }
  }

  async function handleSyncNow() {
    setSyncing(true);
    try {
      const res = await apiSyncIbkr(cardId);
      showToast(`IBKR 同步完成：${res.summary}`);
      await refresh(true);
      await refreshQuotes(true);
      const nextStatus = await apiGetIbkrStatus().catch(() => null);
      if (nextStatus) setStatus(nextStatus);
    } catch (err) {
      showToast((err as Error).message || 'IBKR 同步失败');
      const nextStatus = await apiGetIbkrStatus().catch(() => null);
      if (nextStatus) setStatus(nextStatus);
    } finally {
      setSyncing(false);
    }
  }

  const lastSyncLabel = status?.last_sync_at
    ? new Date(status.last_sync_at).toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '尚未同步';

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[72] bg-[#0F1E30]/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-lg bg-white border border-[var(--hairline-strong)] rounded-[3px] shadow-[0_24px_60px_-18px_rgba(15,30,48,0.35)] overflow-hidden flex flex-col max-h-[90vh]"
      >
        <div className="h-[3px] w-full bg-[#2A7A68] shrink-0" />

        <div className="px-5 py-3.5 border-b border-[var(--hairline)] bg-[#ECF0F4]/50 flex items-center justify-between gap-3">
          <div>
            <div className="nolan-label text-[9.5px] font-semibold text-[#2A7A68]">
              IBKR FLEX WEB SERVICE · READ-ONLY
            </div>
            <h2 className="nolan-title text-sm font-bold text-[#0F1E30] mt-0.5">
              盈透证券自动同步（仓位 + 美元现金）
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="dunkirk-btn bg-white px-2.5 py-1 nolan-label text-[10px] font-semibold cursor-pointer"
          >
            关闭 ESC
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {/* Status Card */}
          <div className="p-3.5 rounded-[2px] border border-[var(--hairline-strong)] bg-[#ECF0F4]/45 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span
                  className={`w-2 h-2 rounded-full ${
                    loading ? 'bg-[#25548A] animate-pulse' : status?.configured ? 'bg-[#2A7A68]' : 'bg-amber-500'
                  }`}
                />
                <span className="font-bold text-[#0F1E30]">
                  {loading
                    ? '检查连接状态…'
                    : status?.configured
                      ? `已配置（${status.source === 'env' ? 'Worker Secret' : '云端安全 KV'}）`
                      : '未配置只读凭证'}
                </span>
              </div>
              {status?.configured && (
                <button
                  type="button"
                  disabled={syncing}
                  onClick={() => void handleSyncNow()}
                  className="bg-[#2A7A68] hover:bg-[#0F1E30] text-white px-3 py-1 rounded-[2px] nolan-label text-[10px] font-semibold transition cursor-pointer disabled:opacity-50"
                >
                  {syncing ? '同步中…' : '立即同步仓位'}
                </button>
              )}
            </div>

            {status?.configured && (
              <div className="font-mono text-[11px] text-[var(--muted-foreground)] space-y-0.5">
                <div>
                  Query ID: <strong className="text-[#0F1E30]">{status.query_id_masked}</strong> · Token:{' '}
                  <strong className="text-[#0F1E30]">{status.token_masked}</strong>
                </div>
                <div>上次同步：{lastSyncLabel}</div>
                {status.last_summary && <div className="text-[#1E7F5C]">{status.last_summary}</div>}
                {status.last_error && <div className="text-[#D94E28]">最近报错：{status.last_error}</div>}
              </div>
            )}
          </div>

          {/* Setup Guide */}
          <div className="space-y-1.5 text-[11.5px] text-[var(--muted-foreground)] leading-relaxed">
            <div className="font-semibold text-[#0F1E30]">一次性开通步骤（约 1 分钟，仅只读权限、无法下单）：</div>
            <ol className="list-decimal list-inside space-y-1">
              <li>
                登录 IBKR 网页端（Client Portal）→ 顶部 <strong>业绩与报告 → Flex 查询</strong>。
              </li>
              <li>
                新建一个 <strong>活动 Flex 查询（Activity Flex Query）</strong>：格式选 <strong>XML</strong>，时间周期选 <strong>最近交易日</strong>，勾选 <strong>未平仓头寸（Open Positions，含汇总）</strong> 与 <strong>现金报告（Cash Report）</strong>，保存后记下 <strong>Query ID</strong>。
              </li>
              <li>
                在同页面展开 <strong>Flex 网络服务配置</strong>，开启服务并生成 <strong>当前令牌（Token）</strong>（建议有效期选 1 年），填入下方保存即可。
              </li>
            </ol>
            <p className="text-[11px] pt-0.5">
              配置完成后，Worker 会在每个交易日美股收盘后（05:05 CST）自动同步新增买入、减仓清仓与最新美元现金余额。
            </p>
          </div>

          {/* Credentials Form */}
          <form onSubmit={handleSaveConfig} className="space-y-3 pt-2 border-t border-[var(--hairline)]">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="font-semibold text-[#0F1E30] block">Flex Query ID</label>
                <input
                  type="text"
                  value={queryId}
                  onChange={(e) => setQueryId(e.target.value)}
                  placeholder="例如：1234567"
                  className="w-full bg-[#ECF0F4]/45 border border-[var(--hairline-strong)] rounded-[2px] px-3 py-2 font-mono focus:outline-none focus:bg-white focus:border-[#0F1E30]"
                />
              </div>
              <div className="space-y-1">
                <label className="font-semibold text-[#0F1E30] block">Flex Web Service Token</label>
                <input
                  type="password"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="粘贴 IBKR 只读 Token…"
                  className="w-full bg-[#ECF0F4]/45 border border-[var(--hairline-strong)] rounded-[2px] px-3 py-2 font-mono focus:outline-none focus:bg-white focus:border-[#0F1E30]"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              {status?.source === 'kv' ? (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleClearConfig()}
                  className="text-[11px] text-[#D94E28] hover:underline cursor-pointer"
                >
                  清除已保存凭证
                </button>
              ) : (
                <span className="text-[10.5px] text-[var(--muted-foreground)]">
                  仅保存在你的 Cloudflare KV，前端不回传明文
                </span>
              )}

              <button
                type="submit"
                disabled={saving || !token.trim() || !queryId.trim()}
                className="bg-[#0F1E30] hover:bg-[#D94E28] text-white px-4 py-1.5 rounded-[2px] nolan-label text-[10px] font-semibold transition cursor-pointer disabled:opacity-45"
              >
                {saving ? '保存中…' : status?.configured ? '更新凭证' : '保存凭证'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
