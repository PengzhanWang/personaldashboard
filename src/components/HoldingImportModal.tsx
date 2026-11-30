import React, { useEffect, useState } from 'react';
import {
  ASSET_TYPES,
  inferAssetFromInput,
  inferCurrency,
  isLiveQuotedHolding,
  normalizeHoldingSymbol,
  type AssetType,
  type CurrencyCode,
  type Row,
} from '../../shared/schema';
import { apiGetQuotes } from '../lib/api';
import {
  currencySymbol,
  formatMoney,
  formatPrice,
  parseBatchHoldingsText,
  todayCstDate,
  type ParsedHoldingDraft,
} from '../lib/portfolio';
import { useStore } from '../lib/store';

export interface HoldingImportModalProps {
  cardId: string;
  existingHoldings: Row[];
  initialTab?: 'single' | 'batch';
  onClose: () => void;
}

export function HoldingImportModal({
  cardId,
  existingHoldings,
  initialTab = 'single',
  onClose,
}: HoldingImportModalProps) {
  const { upsertRow, mutateBatch, refreshQuotes, showToast } = useStore();
  const [tab, setTab] = useState<'single' | 'batch'>(initialTab);

  // ---- Single Add state ----
  const [typeChoice, setTypeChoice] = useState<AssetType | 'auto'>('auto');
  const [symbolInput, setSymbolInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [currencyChoice, setCurrencyChoice] = useState<CurrencyCode>('CNY');
  const [qtyInput, setQtyInput] = useState('');
  const [costInput, setCostInput] = useState('');
  const [marketValInput, setMarketValInput] = useState('');
  const [aprInput, setAprInput] = useState('');
  const [singleCostMode, setSingleCostMode] = useState<'unit' | 'total'>('unit');
  const [fundManualMode, setFundManualMode] = useState(false);
  const [platformInput, setPlatformInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [resolvedQuote, setResolvedQuote] = useState<{
    asset_type: AssetType;
    symbol: string;
    name: string;
    price: number;
  } | null>(null);

  // ---- Batch Import state ----
  const [batchText, setBatchText] = useState('');
  const [batchCostMode, setBatchCostMode] = useState<'unit' | 'total'>('unit');
  const [batchTypeHint, setBatchTypeHint] = useState<AssetType | 'auto'>('auto');
  const [mergeExisting, setMergeExisting] = useState(true);
  const [previewRows, setPreviewRows] = useState<ParsedHoldingDraft[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const effectiveSingleType: AssetType =
    typeChoice !== 'auto'
      ? typeChoice
      : resolvedQuote?.asset_type || inferAssetFromInput(symbolInput || '110022').asset_type;

  const isCashOrDebt = effectiveSingleType === 'cash' || effectiveSingleType === 'debt';
  const isManualValType =
    effectiveSingleType === 'wealth' || (effectiveSingleType === 'fund' && fundManualMode);

  const effectiveCurrency: CurrencyCode =
    isCashOrDebt || effectiveSingleType === 'wealth' ? currencyChoice : inferCurrency(effectiveSingleType);
  const typeMeta = ASSET_TYPES.find((t) => t.id === effectiveSingleType) || ASSET_TYPES[0];

  async function lookupSingleSymbol(rawCode?: string, explicitType?: AssetType | 'auto') {
    const code = (rawCode ?? symbolInput).trim();
    const chosen = explicitType ?? typeChoice;
    if (!code) return;
    if (chosen === 'cash' || chosen === 'wealth' || chosen === 'debt') return;
    if (chosen === 'fund' && fundManualMode) return;
    setLookingUp(true);
    try {
      let queryToken: string;
      if (chosen !== 'auto') {
        queryToken = `${chosen}:${normalizeHoldingSymbol(code, chosen)}`;
      } else {
        const det = inferAssetFromInput(code);
        queryToken = det.ambiguous ? `auto:${det.symbol}` : `${det.asset_type}:${det.symbol}`;
      }
      const res = await apiGetQuotes([queryToken]);
      const item = res.quotes[queryToken] || Object.values(res.quotes)[0];
      if (item && item.ok && item.price > 0) {
        setResolvedQuote({
          asset_type: item.asset_type,
          symbol: item.symbol,
          name: item.name,
          price: item.price,
        });
        if (!nameInput.trim() && item.name) {
          setNameInput(item.name);
        }
      }
    } catch {
      // ignore lookup error
    } finally {
      setLookingUp(false);
    }
  }

  async function handleSaveSingle(e: React.FormEvent) {
    e.preventDefault();
    const finalType: AssetType =
      typeChoice !== 'auto'
        ? typeChoice
        : resolvedQuote?.asset_type || inferAssetFromInput(symbolInput.trim() || '110022').asset_type;

    const nextSort = String(existingHoldings.length);

    // 1. 现金 / 活期 或 负债 / 应还
    if (finalType === 'cash' || finalType === 'debt') {
      const amount = parseFloat(qtyInput.replace(/,/g, '')) || 0;
      const finalName = nameInput.trim();
      const aprVal = finalType === 'cash' ? parseFloat(aprInput.replace(/[%％]/g, '')) || 0 : 0;
      if (!finalName) {
        showToast(finalType === 'debt' ? '请输入负债名称（如：招行信用卡本月应还）' : '请输入现金账户名称（如：微信零钱）');
        return;
      }
      if (amount <= 0) {
        showToast('请输入大于 0 的金额');
        return;
      }
      setSaving(true);
      try {
        await upsertRow('Holdings', {
          card_id: cardId,
          asset_type: finalType,
          symbol: finalType.toUpperCase(),
          name: finalName,
          quantity: String(Number(amount.toFixed(2))),
          cost_price: '1',
          market_price: '1',
          apr: aprVal > 0 ? String(aprVal) : '',
          apr_date: aprVal > 0 ? todayCstDate() : '',
          currency: currencyChoice,
          platform: platformInput.trim(),
          sort: nextSort,
          note: noteInput.trim(),
        });
        showToast(`已添加${finalType === 'debt' ? '负债' : '现金账户'}「${finalName}」`);
        void refreshQuotes(false);
        onClose();
      } finally {
        setSaving(false);
      }
      return;
    }

    // 2. 稳健理财 或 手动估值基金汇总
    if (finalType === 'wealth' || (finalType === 'fund' && fundManualMode)) {
      const finalName = nameInput.trim();
      const mkt = parseFloat(marketValInput.replace(/,/g, '')) || 0;
      const rawCost = parseFloat(costInput.replace(/,/g, ''));
      const cost = Number.isFinite(rawCost) && rawCost > 0 ? rawCost : mkt;
      const aprVal = parseFloat(aprInput.replace(/[%％]/g, '')) || 0;
      if (!finalName) {
        showToast('请输入产品或组合名称（如：招行月月宝 / 支付宝稳健理财）');
        return;
      }
      if (mkt <= 0) {
        showToast('请输入大于 0 的当前市值');
        return;
      }
      setSaving(true);
      try {
        await upsertRow('Holdings', {
          card_id: cardId,
          asset_type: finalType,
          symbol: finalType === 'wealth' ? 'WEALTH' : 'MANUAL',
          name: finalName,
          quantity: '1',
          cost_price: String(Number(cost.toFixed(4))),
          market_price: String(Number(mkt.toFixed(4))),
          apr: aprVal > 0 ? String(aprVal) : '',
          apr_date: aprVal > 0 ? todayCstDate() : '',
          currency: finalType === 'wealth' ? currencyChoice : 'CNY',
          platform: platformInput.trim(),
          sort: nextSort,
          note: noteInput.trim(),
        });
        showToast(`已添加「${finalName}」`);
        void refreshQuotes(false);
        onClose();
      } finally {
        setSaving(false);
      }
      return;
    }

    // 3. 标准行情标的（场外基金 / 黄金 / 美股 / A股）
    const rawSym = symbolInput.trim() || (finalType === 'gold' ? 'AU9999' : '');
    if (!rawSym) {
      showToast('请输入标的代码（黄金可直接填 AU9999）');
      return;
    }
    const qty = parseFloat(qtyInput.replace(/,/g, '')) || 0;
    const rawCost = parseFloat(costInput.replace(/,/g, '')) || 0;
    if (qty <= 0) {
      showToast('请输入大于 0 的持有数量');
      return;
    }

    const finalSymbol = normalizeHoldingSymbol(rawSym, finalType);
    const unitCost = singleCostMode === 'total' ? rawCost / qty : rawCost;
    const currency = inferCurrency(finalType);
    const finalName =
      nameInput.trim() ||
      resolvedQuote?.name ||
      (finalType === 'gold' && finalSymbol === 'AU9999' ? '银行黄金' : '');

    setSaving(true);
    try {
      await upsertRow('Holdings', {
        card_id: cardId,
        asset_type: finalType,
        symbol: finalSymbol,
        name: finalName,
        quantity: String(qty),
        cost_price: String(Number(unitCost.toFixed(6))),
        market_price: '',
        currency,
        platform: platformInput.trim(),
        sort: nextSort,
        note: noteInput.trim(),
      });
      showToast(`已添加持仓 ${finalName || finalSymbol}`);
      void refreshQuotes(false);
      onClose();
    } finally {
      setSaving(false);
    }
  }

  async function handleParseAndPreview() {
    const parsed = parseBatchHoldingsText(batchText, batchCostMode, batchTypeHint);
    if (!parsed.length) {
      showToast('未识别到有效资产，请检查格式后重试');
      return;
    }
    setPreviewRows(parsed);

    const liveRows = parsed.filter((r) => isLiveQuotedHolding(r.asset_type, r.symbol));
    if (!liveRows.length) return;

    setPreviewLoading(true);
    try {
      const tokens = liveRows.map((r) => (r.ambiguous ? `auto:${r.symbol}` : `${r.asset_type}:${r.symbol}`));
      const res = await apiGetQuotes(tokens);
      setPreviewRows((prev) =>
        prev.map((row) => {
          if (!isLiveQuotedHolding(row.asset_type, row.symbol)) return row;
          const key = row.ambiguous ? `auto:${row.symbol}` : `${row.asset_type}:${row.symbol}`;
          const q = res.quotes[key] || res.quotes[`${row.asset_type}:${row.symbol}`];
          if (!q || !q.ok) return { ...row, quote_ok: false };
          return {
            ...row,
            asset_type: q.asset_type,
            symbol: q.symbol,
            currency: q.currency,
            ambiguous: false,
            name: row.name || q.name || row.symbol,
            price: q.price,
            quote_ok: true,
          };
        }),
      );
    } catch {
      showToast('行情预览获取失败，仍可直接导入资产');
    } finally {
      setPreviewLoading(false);
    }
  }

  async function cyclePreviewType(idx: number) {
    const order: AssetType[] = ['cash', 'wealth', 'fund', 'gold', 'us', 'cn', 'debt'];
    const cur = previewRows[idx];
    if (!cur) return;
    const nextType = order[(order.indexOf(cur.asset_type) + 1) % order.length];
    const nextSymbol = normalizeHoldingSymbol(cur.rawCode, nextType);
    const nextCurrency = nextType === 'cash' || nextType === 'wealth' || nextType === 'debt' ? cur.currency : inferCurrency(nextType);

    setPreviewRows((prev) =>
      prev.map((r, i) =>
        i === idx
          ? { ...r, asset_type: nextType, symbol: nextSymbol, currency: nextCurrency, quote_ok: undefined }
          : r,
      ),
    );

    if (!isLiveQuotedHolding(nextType, nextSymbol)) return;

    try {
      const token = `${nextType}:${nextSymbol}`;
      const res = await apiGetQuotes([token]);
      const q = res.quotes[token];
      if (q && q.ok) {
        setPreviewRows((prev) =>
          prev.map((r, i) =>
            i === idx ? { ...r, name: q.name || r.name, price: q.price, quote_ok: true } : r,
          ),
        );
      }
    } catch {
      // ignore
    }
  }

  async function handleConfirmBatchImport() {
    if (!previewRows.length) return;
    setSaving(true);
    try {
      let sortCursor = existingHoldings.length;
      const ops: {
        table: 'Holdings';
        op: 'upsert';
        row?: Row;
        patch: Record<string, string>;
      }[] = [];

      for (const item of previewRows) {
        if (item.quantity <= 0) continue;
        const isLive = isLiveQuotedHolding(item.asset_type, item.symbol);

        const match = mergeExisting
          ? existingHoldings.find((h) => {
              if (h.asset_type !== item.asset_type) return false;
              if ((h.platform || '').trim() !== item.platform.trim()) return false;
              if (isLive) {
                return normalizeHoldingSymbol(h.symbol || '', item.asset_type) === item.symbol;
              }
              return (h.name || '').trim() === item.name.trim();
            })
          : undefined;

        ops.push({
          table: 'Holdings',
          op: 'upsert',
          ...(match ? { row: match } : {}),
          patch: {
            card_id: cardId,
            asset_type: item.asset_type,
            symbol: item.symbol,
            name: item.name || (item.asset_type === 'gold' ? '银行黄金' : ''),
            quantity: String(item.quantity),
            cost_price: String(Number(item.cost_price.toFixed(6))),
            market_price:
              item.market_price !== undefined ? String(Number(item.market_price.toFixed(4))) : match?.market_price || '',
            apr: item.apr !== undefined ? String(item.apr) : match?.apr || '',
            apr_date:
              item.apr !== undefined || (match?.apr && parseFloat(match.apr) > 0)
                ? todayCstDate()
                : match?.apr_date || '',
            currency: item.currency,
            platform: item.platform,
            sort: match ? match.sort || '0' : String(sortCursor++),
            note: item.note || match?.note || '',
          },
        });
      }

      await mutateBatch(ops);
      showToast(`已成功导入 ${ops.length} 项资产/负债`);
      void refreshQuotes(false);
      onClose();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[70] bg-[#0F1E30]/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-3xl bg-white border border-[var(--hairline-strong)] rounded-[3px] shadow-[0_24px_60px_-18px_rgba(15,30,48,0.35)] overflow-hidden flex flex-col max-h-[90vh]"
      >
        <div className="h-[3px] w-full bg-[#25548A] shrink-0" />

        {/* Header & Mode Tabs */}
        <div className="px-5 py-3.5 border-b border-[var(--hairline)] bg-[#ECF0F4]/50 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setTab('single')}
              className={`px-3 py-1.5 rounded-[2px] nolan-label text-[10px] font-semibold cursor-pointer transition ${
                tab === 'single'
                  ? 'bg-[#0F1E30] text-white'
                  : 'bg-white border border-[var(--hairline-strong)] text-[#0F1E30]'
              }`}
            >
              单条添加
            </button>
            <button
              type="button"
              onClick={() => setTab('batch')}
              className={`px-3 py-1.5 rounded-[2px] nolan-label text-[10px] font-semibold cursor-pointer transition ${
                tab === 'batch'
                  ? 'bg-[#0F1E30] text-white'
                  : 'bg-white border border-[var(--hairline-strong)] text-[#0F1E30]'
              }`}
            >
              批量粘贴导入
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="dunkirk-btn bg-white px-2.5 py-1 nolan-label text-[10px] font-semibold cursor-pointer"
          >
            关闭 ESC
          </button>
        </div>

        {tab === 'single' ? (
          <form onSubmit={handleSaveSingle} className="p-5 overflow-y-auto space-y-4 text-xs">
            {/* Asset Type Selector */}
            <div className="space-y-1.5">
              <span className="nolan-label text-[10px] font-semibold text-[var(--muted-foreground)] block">
                资产 / 负债类型 ASSET CLASS
              </span>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setTypeChoice('auto');
                    setFundManualMode(false);
                  }}
                  className={`px-2.5 py-1 rounded-[2px] border text-[11px] font-medium cursor-pointer transition ${
                    typeChoice === 'auto'
                      ? 'bg-[#0F1E30] border-[#0F1E30] text-white'
                      : 'bg-white border-[var(--hairline-strong)] text-[#0F1E30]'
                  }`}
                >
                  自动识别
                </button>
                {ASSET_TYPES.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setTypeChoice(t.id);
                      if (t.id !== 'fund') setFundManualMode(false);
                      if (t.id === 'us') setCurrencyChoice('USD');
                      else if (t.id === 'gold' || t.id === 'cn' || t.id === 'fund') setCurrencyChoice('CNY');
                      if (t.id === 'gold' && !symbolInput.trim()) {
                        setSymbolInput('AU9999');
                        if (!nameInput.trim()) setNameInput('银行黄金');
                        void lookupSingleSymbol('AU9999', 'gold');
                      }
                    }}
                    className={`px-2.5 py-1 rounded-[2px] border text-[11px] font-medium flex items-center gap-1.5 cursor-pointer transition ${
                      typeChoice === t.id
                        ? 'bg-[#0F1E30] border-[#0F1E30] text-white'
                        : 'bg-white border-[var(--hairline-strong)] text-[#0F1E30]'
                    }`}
                  >
                    <span className="w-2 h-2 rounded-[1px]" style={{ background: t.color }} />
                    <span>{t.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {effectiveSingleType === 'fund' && (
              <label className="inline-flex items-center gap-2 text-[11px] text-[#25548A] cursor-pointer">
                <input
                  type="checkbox"
                  checked={fundManualMode}
                  onChange={(e) => setFundManualMode(e.target.checked)}
                />
                <span>按平台汇总金额记账（无 6 位单只基金代码，如支付宝偏股组合）</span>
              </label>
            )}

            {/* Mode A: Cash / Debt */}
            {isCashOrDebt ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-semibold text-[#0F1E30] block">
                    {effectiveSingleType === 'debt' ? '负债名称' : '账户名称'}
                  </label>
                  <input
                    type="text"
                    autoFocus
                    required
                    value={nameInput}
                    onChange={(e) => setNameInput(e.target.value)}
                    placeholder={
                      effectiveSingleType === 'debt'
                        ? '如：招行信用卡本月应还 / 花呗'
                        : '如：微信零钱 / 招行活期存款 / IBKR 美元现金'
                    }
                    className="w-full bg-[#ECF0F4]/45 border border-[var(--hairline-strong)] rounded-[2px] px-3 py-2 focus:outline-none focus:bg-white focus:border-[#0F1E30]"
                  />
                </div>
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label className="font-semibold text-[#0F1E30]">
                      {effectiveSingleType === 'debt' ? '应还金额' : '当前余额'}（{currencySymbol(currencyChoice)}{' '}
                      {currencyChoice}）
                    </label>
                    <div className="inline-flex rounded-[2px] border border-[var(--hairline-strong)] overflow-hidden text-[10px]">
                      {(['CNY', 'USD'] as const).map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={() => setCurrencyChoice(c)}
                          className={`px-2 py-0.5 cursor-pointer ${
                            currencyChoice === c ? 'bg-[#0F1E30] text-white' : 'bg-white text-[#0F1E30]'
                          }`}
                        >
                          {c}
                        </button>
                      ))}
                    </div>
                  </div>
                  <input
                    type="number"
                    step="any"
                    required
                    value={qtyInput}
                    onChange={(e) => setQtyInput(e.target.value)}
                    placeholder="输入金额…"
                    className="w-full bg-[#ECF0F4]/45 border border-[var(--hairline-strong)] rounded-[2px] px-3 py-2 font-mono focus:outline-none focus:bg-white focus:border-[#0F1E30]"
                  />
                </div>
              </div>
            ) : isManualValType ? (
              /* Mode B: Wealth / Manual Fund */
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-semibold text-[#0F1E30] block">产品 / 组合名称</label>
                    <input
                      type="text"
                      autoFocus
                      required
                      value={nameInput}
                      onChange={(e) => setNameInput(e.target.value)}
                      placeholder="如：招行月月宝 / 支付宝稳健理财 / 支付宝进阶-偏股"
                      className="w-full bg-[#ECF0F4]/45 border border-[var(--hairline-strong)] rounded-[2px] px-3 py-2 focus:outline-none focus:bg-white focus:border-[#0F1E30]"
                    />
                  </div>
                  {effectiveSingleType === 'wealth' && (
                    <div className="space-y-1">
                      <label className="font-semibold text-[#0F1E30] block">币种</label>
                      <div className="inline-flex rounded-[2px] border border-[var(--hairline-strong)] overflow-hidden text-xs">
                        {(['CNY', 'USD'] as const).map((c) => (
                          <button
                            key={c}
                            type="button"
                            onClick={() => setCurrencyChoice(c)}
                            className={`px-4 py-2 font-mono cursor-pointer ${
                              currencyChoice === c ? 'bg-[#0F1E30] text-white' : 'bg-white text-[#0F1E30]'
                            }`}
                          >
                            {c === 'CNY' ? '¥ CNY' : '$ USD'}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-semibold text-[#0F1E30] block">
                      当前持仓金额（{currencySymbol(effectiveCurrency)} {effectiveCurrency}）
                    </label>
                    <input
                      type="number"
                      step="any"
                      required
                      value={marketValInput}
                      onChange={(e) => setMarketValInput(e.target.value)}
                      placeholder="输入最新市值 / 持仓金额…"
                      className="w-full bg-[#ECF0F4]/45 border border-[var(--hairline-strong)] rounded-[2px] px-3 py-2 font-mono focus:outline-none focus:bg-white focus:border-[#0F1E30]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-[#0F1E30] block">
                      投入本金（可选，留空默认等于当前金额）
                    </label>
                    <input
                      type="number"
                      step="any"
                      value={costInput}
                      onChange={(e) => setCostInput(e.target.value)}
                      placeholder="用于计算累计收益…"
                      className="w-full bg-[#ECF0F4]/45 border border-[var(--hairline-strong)] rounded-[2px] px-3 py-2 font-mono focus:outline-none focus:bg-white focus:border-[#0F1E30]"
                    />
                  </div>
                </div>
              </div>
            ) : (
              /* Mode C: Live Quoted Holdings */
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-semibold text-[#0F1E30] block">
                      代码 SYMBOL{' '}
                      <span className="font-normal text-[var(--muted-foreground)]">
                        （如 110022 / AU9999 / NVDA / 600519）
                      </span>
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        autoFocus
                        value={symbolInput}
                        onChange={(e) => {
                          setSymbolInput(e.target.value);
                          setResolvedQuote(null);
                        }}
                        onBlur={() => void lookupSingleSymbol()}
                        placeholder={typeChoice === 'gold' ? 'AU9999（上金所人民币/克）' : '输入代码后失焦自动查行情'}
                        className="flex-1 bg-[#ECF0F4]/45 border border-[var(--hairline-strong)] rounded-[2px] px-3 py-2 font-mono focus:outline-none focus:bg-white focus:border-[#0F1E30]"
                      />
                      <button
                        type="button"
                        onClick={() => void lookupSingleSymbol()}
                        disabled={lookingUp}
                        className="dunkirk-btn bg-white px-2.5 py-2 nolan-label text-[10px] font-semibold cursor-pointer shrink-0"
                      >
                        {lookingUp ? '查询中…' : '查行情'}
                      </button>
                    </div>
                    {resolvedQuote && (
                      <p className="text-[11px] font-mono text-[#1E7F5C]">
                        已匹配：{resolvedQuote.name} · 现价{' '}
                        {formatPrice(
                          resolvedQuote.price,
                          resolvedQuote.asset_type,
                          inferCurrency(resolvedQuote.asset_type),
                        )}
                      </p>
                    )}
                  </div>

                  <div className="space-y-1">
                    <label className="font-semibold text-[#0F1E30] block">名称（留空则自动填充）</label>
                    <input
                      type="text"
                      value={nameInput}
                      onChange={(e) => setNameInput(e.target.value)}
                      placeholder="如：招行黄金账户 / 英伟达 / 易方达消费行业"
                      className="w-full bg-[#ECF0F4]/45 border border-[var(--hairline-strong)] rounded-[2px] px-3 py-2 focus:outline-none focus:bg-white focus:border-[#0F1E30]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="font-semibold text-[#0F1E30] block">
                      持有数量（单位：{typeMeta.unit}）
                    </label>
                    <input
                      type="number"
                      step="any"
                      required
                      value={qtyInput}
                      onChange={(e) => setQtyInput(e.target.value)}
                      placeholder={`输入持有${typeMeta.unit}数…`}
                      className="w-full bg-[#ECF0F4]/45 border border-[var(--hairline-strong)] rounded-[2px] px-3 py-2 font-mono focus:outline-none focus:bg-white focus:border-[#0F1E30]"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <label className="font-semibold text-[#0F1E30]">
                        {singleCostMode === 'unit' ? '成本单价' : '持仓总成本'}（{currencySymbol(effectiveCurrency)}{' '}
                        {effectiveCurrency}）
                      </label>
                      <button
                        type="button"
                        onClick={() => setSingleCostMode((m) => (m === 'unit' ? 'total' : 'unit'))}
                        className="text-[10.5px] text-[#25548A] hover:underline cursor-pointer"
                      >
                        切换为{singleCostMode === 'unit' ? '总成本' : '成本单价'}
                      </button>
                    </div>
                    <input
                      type="number"
                      step="any"
                      required
                      value={costInput}
                      onChange={(e) => setCostInput(e.target.value)}
                      placeholder={
                        singleCostMode === 'unit' ? '每份/每股/每克成本均价…' : '投入总金额（自动除以数量）…'
                      }
                      className="w-full bg-[#ECF0F4]/45 border border-[var(--hairline-strong)] rounded-[2px] px-3 py-2 font-mono focus:outline-none focus:bg-white focus:border-[#0F1E30]"
                    />
                    {singleCostMode === 'total' && parseFloat(qtyInput) > 0 && parseFloat(costInput) > 0 && (
                      <p className="text-[11px] font-mono text-[var(--muted-foreground)]">
                        折算成本单价：{currencySymbol(effectiveCurrency)}
                        {(parseFloat(costInput) / parseFloat(qtyInput)).toFixed(4)}
                      </p>
                    )}
                  </div>
                </div>
              </>
            )}

            {/* Platform + Note (+ optional APR for cash/wealth) */}
            {(effectiveSingleType === 'cash' || isManualValType) && (
              <div className="space-y-1">
                <label className="font-semibold text-[#0F1E30] block">
                  参考年化收益率 APR%（可选，填写后按日自动估算收益与滚动市值）
                </label>
                <input
                  type="number"
                  step="any"
                  value={aprInput}
                  onChange={(e) => setAprInput(e.target.value)}
                  placeholder="如：朝朝宝填 1.97，月月宝填 2.30（留空不计息）"
                  className="w-full bg-[#ECF0F4]/45 border border-[var(--hairline-strong)] rounded-[2px] px-3 py-2 font-mono focus:outline-none focus:bg-white focus:border-[#0F1E30]"
                />
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="font-semibold text-[#0F1E30] block">所属账户 / 平台（用于按平台汇总）</label>
                <input
                  type="text"
                  value={platformInput}
                  onChange={(e) => setPlatformInput(e.target.value)}
                  placeholder="如：招商银行 / IBKR / 支付宝 / 微信"
                  className="w-full bg-[#ECF0F4]/45 border border-[var(--hairline-strong)] rounded-[2px] px-3 py-2 focus:outline-none focus:bg-white focus:border-[#0F1E30]"
                />
              </div>
              <div className="space-y-1">
                <label className="font-semibold text-[#0F1E30] block">备注（可选）</label>
                <input
                  type="text"
                  value={noteInput}
                  onChange={(e) => setNoteInput(e.target.value)}
                  placeholder="如：工资卡 / 备用金 / 长期持有…"
                  className="w-full bg-[#ECF0F4]/45 border border-[var(--hairline-strong)] rounded-[2px] px-3 py-2 focus:outline-none focus:bg-white focus:border-[#0F1E30]"
                />
              </div>
            </div>

            <div className="pt-2 border-t border-[var(--hairline)] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="dunkirk-btn bg-white px-4 py-2 nolan-label text-[10px] font-semibold cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving}
                className="bg-[#0F1E30] hover:bg-[#D94E28] text-white px-5 py-2 rounded-[2px] nolan-label text-[10px] font-semibold transition cursor-pointer disabled:opacity-50"
              >
                {saving ? '保存中…' : '+ 添加到资产看板'}
              </button>
            </div>
          </form>
        ) : (
          <div className="p-5 overflow-y-auto space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-[#0F1E30]">行情标的成本列：</span>
                <div className="inline-flex rounded-[2px] border border-[var(--hairline-strong)] overflow-hidden text-[11px]">
                  <button
                    type="button"
                    onClick={() => setBatchCostMode('unit')}
                    className={`px-2.5 py-1 cursor-pointer ${
                      batchCostMode === 'unit' ? 'bg-[#0F1E30] text-white' : 'bg-white text-[#0F1E30]'
                    }`}
                  >
                    成本单价
                  </button>
                  <button
                    type="button"
                    onClick={() => setBatchCostMode('total')}
                    className={`px-2.5 py-1 border-l border-[var(--hairline)] cursor-pointer ${
                      batchCostMode === 'total' ? 'bg-[#0F1E30] text-white' : 'bg-white text-[#0F1E30]'
                    }`}
                  >
                    持仓总成本
                  </button>
                </div>
              </div>

              <label className="flex items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]">
                <span>默认类型</span>
                <select
                  value={batchTypeHint}
                  onChange={(e) => setBatchTypeHint(e.target.value as AssetType | 'auto')}
                  className="bg-[#ECF0F4]/60 border border-[var(--hairline-strong)] rounded-[2px] px-2 py-1 text-[#0F1E30]"
                >
                  <option value="auto">智能识别全部类型</option>
                  {ASSET_TYPES.map((t) => (
                    <option key={t.id} value={t.id}>
                      仅 {t.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <textarea
              rows={7}
              autoFocus
              value={batchText}
              onChange={(e) => setBatchText(e.target.value)}
              placeholder={`每行一条（支持 |、Tab、逗号或空格分隔）：\n现金 | 微信零钱 | 50000 | CNY | 微信\n现金 | IBKR美元现金 | 2000 | USD | IBKR\n理财 | 招行月月宝 | 100629.60 | 99990.32 | 招商银行\n手动基金 | 支付宝进阶-偏股 | 7697.01 | 7697.01 | 支付宝\nAU9999 | 70.6315 | 945.57 | 招商银行 | 招行黄金账户\nNVDA | 50 | 162.32 | IBKR\n负债 | 招行信用卡应还 | 702.25 | CNY | 招商银行`}
              className="w-full bg-[#ECF0F4]/45 border border-[var(--hairline-strong)] rounded-[2px] p-3 font-mono text-xs leading-relaxed focus:outline-none focus:bg-white focus:border-[#0F1E30]"
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 cursor-pointer text-[var(--muted-foreground)]">
                <input
                  type="checkbox"
                  checked={mergeExisting}
                  onChange={(e) => setMergeExisting(e.target.checked)}
                />
                <span>同名 / 同代码 + 同平台已存在时直接更新余额与成本</span>
              </label>

              <button
                type="button"
                disabled={previewLoading || !batchText.trim()}
                onClick={() => void handleParseAndPreview()}
                className="bg-[#25548A] hover:bg-[#0F1E30] text-white px-4 py-1.5 rounded-[2px] nolan-label text-[10px] font-semibold transition cursor-pointer disabled:opacity-45"
              >
                {previewLoading ? '正在解析并拉取行情…' : '解析并预览'}
              </button>
            </div>

            {previewRows.length > 0 && (
              <div className="space-y-3 pt-2 border-t border-[var(--hairline)]">
                <div className="flex items-center justify-between">
                  <span className="nolan-label text-[10px] font-semibold text-[var(--muted-foreground)]">
                    PREVIEW · 共 {previewRows.length} 项（点击类型胶囊可手动切换）
                  </span>
                </div>

                <div className="border border-[var(--hairline-strong)] rounded-[2px] overflow-x-auto max-h-64 overflow-y-auto">
                  <table className="w-full text-left border-collapse text-[11.5px]">
                    <thead>
                      <tr className="bg-[#ECF0F4]/70 border-b border-[var(--hairline)] nolan-label text-[9.5px] text-[var(--muted-foreground)]">
                        <th className="py-2 px-2.5">类型</th>
                        <th className="py-2 px-2.5">名称 / 代码 / 平台</th>
                        <th className="py-2 px-2.5 text-right">数量 / 余额</th>
                        <th className="py-2 px-2.5 text-right">成本 / 本金</th>
                        <th className="py-2 px-2.5 text-right">现价 / 估值</th>
                        <th className="py-2 px-2.5 text-right">金额(原币)</th>
                        <th className="py-2 px-2"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--hairline)]">
                      {previewRows.map((row, idx) => {
                        const meta = ASSET_TYPES.find((t) => t.id === row.asset_type) || ASSET_TYPES[0];
                        const isCashOrDebtRow = row.asset_type === 'cash' || row.asset_type === 'debt';
                        const isLive = isLiveQuotedHolding(row.asset_type, row.symbol);
                        const unitPrice =
                          isCashOrDebtRow
                            ? 1
                            : row.price && row.price > 0
                              ? row.price
                              : row.market_price && row.market_price > 0
                                ? row.market_price
                                : row.cost_price;
                        const mkt = row.quantity * unitPrice;

                        return (
                          <tr key={row.id} className="hover:bg-[#ECF0F4]/35">
                            <td className="py-2 px-2.5">
                              <button
                                type="button"
                                onClick={() => void cyclePreviewType(idx)}
                                title="点击切换资产类型"
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[2px] border border-[var(--hairline-strong)] bg-white text-[10px] font-semibold cursor-pointer hover:border-[#0F1E30]"
                              >
                                <span className="w-1.5 h-1.5" style={{ background: meta.color }} />
                                <span>{meta.label}</span>
                              </button>
                            </td>
                            <td className="py-2 px-2.5">
                              <div className="font-semibold text-[#0F1E30]">
                                {row.name || (previewLoading && isLive ? '查询中…' : row.symbol)}
                              </div>
                              <div className="font-mono text-[10.5px] text-[var(--muted-foreground)]">
                                {isLive ? row.symbol : row.currency}
                                {row.platform ? ` · ${row.platform}` : ''}
                                {row.apr ? ` · 年化 ${row.apr}%` : ''}
                              </div>
                            </td>
                            <td className="py-2 px-2.5 text-right font-mono">
                              {isCashOrDebtRow
                                ? formatMoney(row.quantity, row.currency)
                                : !isLive && row.quantity === 1
                                  ? '按金额'
                                  : row.quantity}
                            </td>
                            <td className="py-2 px-2.5 text-right font-mono">
                              {isCashOrDebtRow
                                ? '—'
                                : `${currencySymbol(row.currency)}${row.cost_price.toFixed(
                                    row.asset_type === 'fund' && isLive ? 4 : 2,
                                  )}`}
                            </td>
                            <td className="py-2 px-2.5 text-right font-mono">
                              {isCashOrDebtRow
                                ? '1:1'
                                : isLive
                                  ? row.price
                                    ? formatPrice(row.price, row.asset_type, row.currency)
                                    : '—'
                                  : formatMoney(unitPrice, row.currency)}
                            </td>
                            <td
                              className={`py-2 px-2.5 text-right font-mono font-semibold ${
                                row.asset_type === 'debt' ? 'text-[#B84A39]' : 'text-[#0F1E30]'
                              }`}
                            >
                              {row.asset_type === 'debt' ? '-' : ''}
                              {formatMoney(mkt, row.currency)}
                            </td>
                            <td className="py-2 px-2 text-right">
                              <button
                                type="button"
                                onClick={() => setPreviewRows((prev) => prev.filter((_, i) => i !== idx))}
                                className="text-[#D94E28] hover:underline text-[11px] cursor-pointer"
                              >
                                移除
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={onClose}
                    className="dunkirk-btn bg-white px-4 py-2 nolan-label text-[10px] font-semibold cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleConfirmBatchImport()}
                    className="bg-[#0F1E30] hover:bg-[#D94E28] text-white px-5 py-2 rounded-[2px] nolan-label text-[10px] font-semibold transition cursor-pointer disabled:opacity-50"
                  >
                    {saving ? '导入中…' : `确认导入 ${previewRows.length} 项资产`}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
