import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CARD_FINISHES,
  COLUMN_TEMPLATES,
  ITEM_TYPES,
  parseCardImages,
  parseCardLayout,
  parseCardLinks,
  type CardFinish,
  type CardLayout,
  type LinkKind,
  type Row,
} from '../../shared/schema';
import { PortfolioCover } from './PortfolioCover';

const GAP = 14;
const ROW_H = 92;
const COLS_DESKTOP = 12;

export interface LayoutEntry {
  row: Row;
  layout: CardLayout;
}

function overlaps(a: CardLayout, b: CardLayout): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function resolveLayout(entries: LayoutEntry[], anchorId: string): Map<string, CardLayout> {
  const map = new Map<string, CardLayout>();
  for (const e of entries) map.set(e.row.id, { ...e.layout });
  const anchor = map.get(anchorId);
  if (!anchor) return map;

  const others = entries
    .filter((e) => e.row.id !== anchorId)
    .map((e) => ({ id: e.row.id, box: map.get(e.row.id)! }))
    .sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);

  const placed: CardLayout[] = [anchor];
  for (const item of others) {
    let moved = true;
    let guard = 0;
    while (moved && guard < 40) {
      moved = false;
      guard++;
      for (const p of placed) {
        if (overlaps(item.box, p)) {
          item.box.y = p.y + p.h;
          moved = true;
        }
      }
    }
    placed.push(item.box);
  }

  const all = entries
    .map((e) => ({ id: e.row.id, box: map.get(e.row.id)! }))
    .sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);

  for (const item of all) {
    if (item.id === anchorId) continue;
    while (item.box.y > 0) {
      const candidate = { ...item.box, y: item.box.y - 1 };
      if (!all.some((o) => o.id !== item.id && overlaps(candidate, o.box))) {
        item.box.y--;
      } else {
        break;
      }
    }
  }
  return map;
}

function computeMobileRects(entries: LayoutEntry[]): Map<string, CardLayout> {
  const ordered = [...entries].sort((a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x);
  const placed: CardLayout[] = [];
  const rects = new Map<string, CardLayout>();
  for (const e of ordered) {
    const w = e.layout.w >= 4 ? 2 : 1;
    const h = Math.max(2, Math.min(3, e.layout.h));
    let x = 0;
    let y = 0;
    outer: for (let row = 0; row < 200; row++) {
      for (let col = 0; col <= 2 - w; col++) {
        const box = { x: col, y: row, w, h };
        if (!placed.some((p) => overlaps(box, p))) {
          x = col;
          y = row;
          placed.push(box);
          break outer;
        }
      }
    }
    rects.set(e.row.id, { x, y, w, h });
  }
  return rects;
}

function linkDotColor(kind: LinkKind): string {
  if (kind === 'gsheet') return '#2A7A68';
  if (kind === 'gdoc') return '#25548A';
  if (kind === 'gdrive') return '#D94E28';
  return '#60768C';
}

interface ContextMenuState {
  card: Row;
  x: number;
  y: number;
}

interface InlineEditState {
  cardId: string;
  lineIdx: number;
  prefix: string;
  value: string;
  original: string;
}

interface InlineItemEditState {
  cardId: string;
  itemId: string;
  value: string;
  original: string;
}

export function BentoCanvas({
  cards,
  boards,
  items,
  viewMode,
  onOpenWorkspace,
  onEditCard,
  onUpdateCard,
  onUpdateItem,
  onMoveCardToBoard,
  onDuplicateCard,
  onDeleteCard,
  onCommitLayouts,
  onOpenLightbox,
  onNotify,
}: {
  cards: Row[];
  boards: Row[];
  items: Row[];
  viewMode: 'desktop' | 'mobile';
  onOpenWorkspace: (card: Row) => void;
  onEditCard: (card: Row) => void;
  onUpdateCard: (card: Row, patch: Record<string, string>) => void;
  onUpdateItem: (item: Row, patch: Record<string, string>) => void;
  onMoveCardToBoard: (card: Row, targetBoardId: string) => void;
  onDuplicateCard: (card: Row) => void;
  onDeleteCard: (card: Row) => void;
  onCommitLayouts: (updates: { row: Row; layout: CardLayout }[]) => void;
  onOpenLightbox: (src: string) => void;
  onNotify?: (msg: string) => void;
}) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const placeholderRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef(new Map<string, HTMLDivElement>());

  const itemsByCardId = useMemo(() => {
    const map = new Map<string, Row[]>();
    for (const it of items) {
      if (!it.card_id) continue;
      let list = map.get(it.card_id);
      if (!list) {
        list = [];
        map.set(it.card_id, list);
      }
      list.push(it);
    }
    for (const list of map.values()) {
      list.sort(
        (a, b) => Number(a.sort || '0') - Number(b.sort || '0') || (a.created_at || '').localeCompare(b.created_at || ''),
      );
    }
    return map;
  }, [items]);
  const [stageWidth, setStageWidth] = useState(1040);
  const [quickInputs, setQuickInputs] = useState<Record<string, string>>({});
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});
  const [inlineEdit, setInlineEdit] = useState<InlineEditState | null>(null);
  const [inlineItemEdit, setInlineItemEdit] = useState<InlineItemEditState | null>(null);
  const inlineTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const inlineItemInputRef = useRef<HTMLInputElement | null>(null);
  const inlineEditCommittedRef = useRef(false);
  const inlineItemCommittedRef = useRef(false);
  const justEndedEditRef = useRef<string | null>(null);
  const revealTimersRef = useRef(new Map<string, number>());
  const justDraggedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!inlineEdit) return;
    const el = inlineTextareaRef.current;
    if (!el) return;
    el.focus();
    const len = el.value.length;
    el.setSelectionRange(len, len);
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [inlineEdit?.cardId, inlineEdit?.lineIdx]);

  useEffect(() => {
    if (!inlineItemEdit) return;
    const el = inlineItemInputRef.current;
    if (!el) return;
    el.focus();
    const len = el.value.length;
    el.setSelectionRange(len, len);
  }, [inlineItemEdit?.itemId]);

  const [narrowScreen, setNarrowScreen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false,
  );

  useEffect(() => {
    const onResize = () => setNarrowScreen(window.innerWidth < 640);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Auto re-hide all revealed masked cards when switching tabs or minimizing window
  useEffect(() => {
    const hideAll = () => {
      if (document.hidden) {
        for (const t of revealTimersRef.current.values()) window.clearTimeout(t);
        revealTimersRef.current.clear();
        setRevealedIds({});
      }
    };
    document.addEventListener('visibilitychange', hideAll);
    return () => {
      document.removeEventListener('visibilitychange', hideAll);
      for (const t of revealTimersRef.current.values()) window.clearTimeout(t);
      revealTimersRef.current.clear();
    };
  }, []);

  function toggleRevealCard(cardId: string) {
    setRevealedIds((prev) => {
      const nextVal = !prev[cardId];
      const existingTimer = revealTimersRef.current.get(cardId);
      if (existingTimer) {
        window.clearTimeout(existingTimer);
        revealTimersRef.current.delete(cardId);
      }
      if (nextVal) {
        const timer = window.setTimeout(() => {
          revealTimersRef.current.delete(cardId);
          setRevealedIds((cur) => {
            if (!cur[cardId]) return cur;
            const copy = { ...cur };
            delete copy[cardId];
            return copy;
          });
        }, 30_000);
        revealTimersRef.current.set(cardId, timer);
      }
      return { ...prev, [cardId]: nextVal };
    });
  }

  function toggleCardMasked(card: Row) {
    const cur = parseCardLayout(card.layout_json);
    const nextMasked = !cur.masked;
    const nextLayout: CardLayout = { ...cur };
    if (nextMasked) nextLayout.masked = true;
    else delete nextLayout.masked;
    onUpdateCard(card, { layout_json: JSON.stringify(nextLayout) });
    if (nextMasked) {
      setRevealedIds((prev) => {
        if (!prev[card.id]) return prev;
        const copy = { ...prev };
        delete copy[card.id];
        return copy;
      });
      onNotify?.('已设为默认隐藏内容');
    } else {
      onNotify?.('已取消内容隐藏');
    }
  }

  async function copySecretLine(e: React.MouseEvent, rawLine: string) {
    e.stopPropagation();
    // If formatted as "密码：xxx" or "Key: xxx", copy just the value part
    const match = rawLine.match(/^[^:：]{1,24}[:：]\s*(.+)$/);
    const text = (match ? match[1] : rawLine).trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      onNotify?.(match ? '已复制值到剪贴板' : '已复制到剪贴板');
    } catch {
      onNotify?.('复制失败，请手动选中复制');
    }
  }

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

  const isMobile = viewMode === 'mobile' || narrowScreen;

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    setStageWidth(el.clientWidth || 1040);
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 0) setStageWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [isMobile, cards.length]);

  const entries = useMemo<LayoutEntry[]>(
    () => cards.map((row) => ({ row, layout: parseCardLayout(row.layout_json) })),
    [cards],
  );

  const cols = isMobile ? 2 : COLS_DESKTOP;
  const colW = (stageWidth - GAP * (cols - 1)) / cols;

  const gridToPx = (b: CardLayout) => ({
    left: b.x * (colW + GAP),
    top: b.y * (ROW_H + GAP),
    width: b.w * colW + (b.w - 1) * GAP,
    height: b.h * ROW_H + (b.h - 1) * GAP,
  });

  const mobileRects = useMemo(() => (isMobile ? computeMobileRects(entries) : null), [entries, isMobile]);

  const stageHeight = useMemo(() => {
    let maxBottom = 0;
    for (const e of entries) {
      const box = isMobile ? mobileRects?.get(e.row.id) || e.layout : e.layout;
      const bottom = box.y * (ROW_H + GAP) + (box.h * ROW_H + (box.h - 1) * GAP);
      if (bottom > maxBottom) maxBottom = bottom;
    }
    return Math.max(420, maxBottom + 48);
  }, [entries, isMobile, mobileRects]);

  function applyDomPositions(layoutMap: Map<string, CardLayout>, skipId?: string) {
    let maxBottom = 0;
    for (const [id, box] of layoutMap.entries()) {
      const r = gridToPx(box);
      if (r.top + r.height > maxBottom) maxBottom = r.top + r.height;
      if (id === skipId) continue;
      const node = itemRefs.current.get(id);
      if (node) {
        node.style.transform = `translate3d(${r.left}px, ${r.top}px, 0)`;
        node.style.width = `${r.width}px`;
        node.style.height = `${r.height}px`;
      }
    }
    if (stageRef.current) {
      stageRef.current.style.height = `${Math.max(420, maxBottom + 48)}px`;
    }
  }

  function commitDiff(resolved: Map<string, CardLayout>) {
    const changed: { row: Row; layout: CardLayout }[] = [];
    for (const e of entries) {
      const next = resolved.get(e.row.id);
      if (!next) continue;
      if (next.x !== e.layout.x || next.y !== e.layout.y || next.w !== e.layout.w || next.h !== e.layout.h) {
        changed.push({ row: e.row, layout: next });
      }
    }
    if (changed.length) onCommitLayouts(changed);
  }

  function startPointerInteraction(e: React.PointerEvent, entry: LayoutEntry) {
    if (e.button !== 0 || isMobile) return;
    const target = e.target as HTMLElement;
    if (
      target.closest('[data-no-drag]') ||
      target.closest('[data-text-content]') ||
      target.closest('[data-check]') ||
      target.closest('[data-lightbox]') ||
      target.closest('a') ||
      target.closest('button') ||
      target.closest('input') ||
      target.closest('textarea')
    ) {
      return;
    }

    const el = itemRefs.current.get(entry.row.id);
    const placeholder = placeholderRef.current;
    if (!el || !placeholder) return;

    const isResize = Boolean(target.closest('[data-resize]'));
    const startX = e.clientX;
    const startY = e.clientY;
    const startBox: CardLayout = { ...entry.layout };
    const startRect = gridToPx(startBox);

    let liveMap = new Map<string, CardLayout>(entries.map((item) => [item.row.id, { ...item.layout }]));
    let started = false;
    let rafId: number | null = null;
    let lastEvent: PointerEvent | null = null;

    const updatePlaceholder = (box: CardLayout) => {
      const r = gridToPx(box);
      placeholder.style.transform = `translate3d(${r.left}px, ${r.top}px, 0)`;
      placeholder.style.width = `${r.width}px`;
      placeholder.style.height = `${r.height}px`;
      placeholder.classList.add('visible');
    };

    const onMove = (ev: PointerEvent) => {
      lastEvent = ev;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;

      if (!started) {
        if (Math.hypot(dx, dy) < 5) return;
        started = true;
        setContextMenu(null);
        el.classList.add(isResize ? 'is-resizing' : 'is-dragging');
        document.body.classList.add('no-select');
        updatePlaceholder(startBox);
      }

      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (!lastEvent) return;
        const curDx = lastEvent.clientX - startX;
        const curDy = lastEvent.clientY - startY;
        const curAnchor = liveMap.get(entry.row.id)!;

        if (!isResize) {
          const liveLeft = Math.max(-16, Math.min(stageWidth - startRect.width + 16, startRect.left + curDx));
          const liveTop = Math.max(-12, startRect.top + curDy);
          el.style.transform = `translate3d(${liveLeft}px, ${liveTop}px, 0)`;

          const targetX = Math.max(0, Math.min(COLS_DESKTOP - curAnchor.w, Math.round(liveLeft / (colW + GAP))));
          const targetY = Math.max(0, Math.round(liveTop / (ROW_H + GAP)));

          if (targetX !== curAnchor.x || targetY !== curAnchor.y) {
            curAnchor.x = targetX;
            curAnchor.y = targetY;
            const nextEntries = entries.map((item) => ({ row: item.row, layout: liveMap.get(item.row.id)! }));
            liveMap = resolveLayout(nextEntries, entry.row.id);
            updatePlaceholder(liveMap.get(entry.row.id)!);
            applyDomPositions(liveMap, entry.row.id);
          }
        } else {
          const minW = colW * 2 + GAP;
          const maxW = stageWidth - startRect.left;
          const liveW = Math.max(minW, Math.min(maxW, startRect.width + curDx));
          const liveH = Math.max(ROW_H, Math.min(ROW_H * 7 + GAP * 6, startRect.height + curDy));
          el.style.width = `${liveW}px`;
          el.style.height = `${liveH}px`;

          const targetW = Math.max(2, Math.min(COLS_DESKTOP - curAnchor.x, Math.round((liveW + GAP) / (colW + GAP))));
          const targetH = Math.max(1, Math.min(7, Math.round((liveH + GAP) / (ROW_H + GAP))));

          if (targetW !== curAnchor.w || targetH !== curAnchor.h) {
            curAnchor.w = targetW;
            curAnchor.h = targetH;
            const nextEntries = entries.map((item) => ({ row: item.row, layout: liveMap.get(item.row.id)! }));
            liveMap = resolveLayout(nextEntries, entry.row.id);
            updatePlaceholder(liveMap.get(entry.row.id)!);
            applyDomPositions(liveMap, entry.row.id);
          }
        }
      });
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (rafId !== null) cancelAnimationFrame(rafId);

      if (started) {
        el.classList.remove('is-dragging', 'is-resizing');
        document.body.classList.remove('no-select');
        placeholder.classList.remove('visible');
        applyDomPositions(liveMap);
        commitDiff(liveMap);
        justDraggedRef.current = entry.row.id;
        window.setTimeout(() => {
          if (justDraggedRef.current === entry.row.id) justDraggedRef.current = null;
        }, 120);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  function toggleChecklistLine(e: React.MouseEvent, card: Row, lineIdx: number) {
    e.stopPropagation();
    const lines = (card.content_md || '').split('\n');
    const line = lines[lineIdx] || '';
    if (/^\s*-\s*\[ \]/.test(line)) lines[lineIdx] = line.replace(/^(\s*-\s*)\[ \]/, '$1[x]');
    else if (/^\s*-\s*\[[xX]\]/.test(line)) lines[lineIdx] = line.replace(/^(\s*-\s*)\[[xX]\]/, '$1[ ]');
    else return;
    onUpdateCard(card, { content_md: lines.join('\n') });
  }

  function startInlineEdit(e: React.MouseEvent, card: Row, lineIdx: number, prefix: string, text: string) {
    e.stopPropagation();
    // 若用户刚划选了文字准备复制，不进入编辑态
    const selectedText = window.getSelection()?.toString();
    if (selectedText && selectedText.length > 0) return;
    inlineEditCommittedRef.current = false;
    setInlineEdit({
      cardId: card.id,
      lineIdx,
      prefix,
      value: text,
      original: text,
    });
  }

  function commitInlineEdit(card: Row, cancel = false) {
    if (inlineEditCommittedRef.current) return;
    inlineEditCommittedRef.current = true;
    const current = inlineEdit;
    setInlineEdit(null);
    justEndedEditRef.current = card.id;
    window.setTimeout(() => {
      if (justEndedEditRef.current === card.id) justEndedEditRef.current = null;
    }, 180);
    if (cancel || !current || current.cardId !== card.id) return;
    if (current.value === current.original) return;
    const nextLines = (card.content_md || '').split('\n');
    if (current.lineIdx < 0 || current.lineIdx >= nextLines.length) return;
    if (current.value.trim() === '') {
      nextLines.splice(current.lineIdx, 1);
    } else {
      nextLines[current.lineIdx] = current.prefix ? `${current.prefix}${current.value}` : current.value;
    }
    onUpdateCard(card, { content_md: nextLines.join('\n') });
  }

  function startInlineItemEdit(e: React.MouseEvent, card: Row, item: Row) {
    e.stopPropagation();
    const selectedText = window.getSelection()?.toString();
    if (selectedText && selectedText.length > 0) return;
    inlineItemCommittedRef.current = false;
    const curTitle = item.title || '';
    setInlineItemEdit({
      cardId: card.id,
      itemId: item.id,
      value: curTitle,
      original: curTitle,
    });
  }

  function commitInlineItemEdit(card: Row, item: Row, cancel = false) {
    if (inlineItemCommittedRef.current) return;
    inlineItemCommittedRef.current = true;
    const current = inlineItemEdit;
    setInlineItemEdit(null);
    justEndedEditRef.current = card.id;
    window.setTimeout(() => {
      if (justEndedEditRef.current === card.id) justEndedEditRef.current = null;
    }, 180);
    if (cancel || !current || current.itemId !== item.id) return;
    const nextTitle = current.value.trim();
    if (!nextTitle || nextTitle === current.original) return;
    onUpdateItem(item, { title: nextTitle });
  }

  function commitQuickInput(card: Row) {
    const val = (quickInputs[card.id] || '').trim();
    if (!val) return;
    const next = (card.content_md ? card.content_md.trimEnd() + '\n' : '') + `- [ ] ${val}`;
    onUpdateCard(card, { content_md: next });
    setQuickInputs((prev) => ({ ...prev, [card.id]: '' }));
  }

  function openContextMenu(e: React.MouseEvent, card: Row) {
    e.preventDefault();
    e.stopPropagation();
    const menuW = 224;
    const menuH = 320;
    const x = Math.min(e.clientX, window.innerWidth - menuW - 12);
    const y = Math.min(e.clientY, window.innerHeight - menuH - 12);
    setContextMenu({ card, x: Math.max(12, x), y: Math.max(12, y) });
  }

  if (entries.length === 0) {
    return (
      <div className="min-h-[420px] flex flex-col items-center justify-center text-center px-6 select-none">
        <div className="flex items-center gap-2 mb-3">
          <span className="w-2.5 h-2.5 bg-[#0F1E30]" />
          <span className="w-2.5 h-2.5 bg-[#25548A]" />
          <span className="w-2.5 h-2.5 bg-[#D94E28]" />
        </div>
        <p className="nolan-display text-xs font-bold text-[#0F1E30]">EMPTY CANVAS</p>
        <p className="text-xs text-[var(--muted-foreground)] mt-2">从下方工具栏选择清单、笔记、图片或关联文档开始记录</p>
      </div>
    );
  }

  const activeMenuCard = contextMenu ? cards.find((c) => c.id === contextMenu.card.id) || contextMenu.card : null;
  const activeMenuLayout = activeMenuCard ? parseCardLayout(activeMenuCard.layout_json) : null;

  return (
    <>
      <div style={{ maxWidth: viewMode === 'mobile' ? '400px' : '100%' }} className="mx-auto transition-all duration-300">
        <div ref={stageRef} className="bento-stage" style={{ height: `${stageHeight}px` }}>
          <div ref={placeholderRef} className="bento-placeholder" />

          {entries.map((entry) => {
            const { row: card, layout } = entry;
            const box = isMobile ? mobileRects?.get(card.id) || layout : layout;
            const rect = gridToPx(box);
            const images = parseCardImages(card.images_json);
            const links = parseCardLinks(card.links_json);
            const lines = (card.content_md || '').split('\n');
            const quickVal = quickInputs[card.id] || '';
            const motif = CARD_FINISHES.find((f) => f.id === (card.finish || 'default')) || CARD_FINISHES[0];
            const isInk = motif.id === 'ink';
            const isPortfolio = layout.kind === 'portfolio';
            const isMasked = Boolean(layout.masked);
            const isRevealed = Boolean(revealedIds[card.id]);
            const isLocked = isMasked && !isRevealed;

            const cardItems = itemsByCardId.get(card.id) || [];
            const hasWorkspaceItems = cardItems.length > 0;
            const wsCols = layout.columns ?? (hasWorkspaceItems ? COLUMN_TEMPLATES[0].columns : []);
            const doneColId = wsCols.length >= 2 ? wsCols[wsCols.length - 1].id : null;
            const wsDoneCount = doneColId ? cardItems.filter((it) => it.column_id === doneColId).length : 0;
            const wsPct = hasWorkspaceItems && doneColId ? Math.round((wsDoneCount / cardItems.length) * 100) : 0;

            let checkTotal = 0;
            let checkDone = 0;
            if (!hasWorkspaceItems) {
              for (const l of lines) {
                if (/^\s*-\s*\[[ xX]\]/.test(l)) {
                  checkTotal++;
                  if (/^\s*-\s*\[[xX]\]/.test(l)) checkDone++;
                }
              }
            }

            // Type breakdown & next-up preview for Project Cover
            const typeCounts: Record<string, number> = {};
            let nextColName = '';
            let nextItems: Row[] = [];
            if (hasWorkspaceItems) {
              for (const it of cardItems) {
                const t = it.type || 'task';
                typeCounts[t] = (typeCounts[t] || 0) + 1;
              }
              const colIdSet = new Set(wsCols.map((c) => c.id));
              const activeCols = doneColId ? wsCols.filter((c) => c.id !== doneColId) : wsCols;
              for (const col of activeCols) {
                const matches = cardItems.filter(
                  (it) => it.column_id === col.id || (!colIdSet.has(it.column_id) && col.id === wsCols[0]?.id),
                );
                if (matches.length > 0) {
                  nextColName = col.name;
                  const maxNext = box.h >= 4 ? 5 : box.h >= 3 ? 3 : box.h === 2 ? 1 : 0;
                  nextItems = matches.slice(0, maxNext);
                  break;
                }
              }
            }

            return (
              <div
                key={card.id}
                ref={(node) => {
                  if (node) itemRefs.current.set(card.id, node);
                  else itemRefs.current.delete(card.id);
                }}
                style={{
                  transform: `translate3d(${rect.left}px, ${rect.top}px, 0)`,
                  width: `${rect.width}px`,
                  height: `${rect.height}px`,
                }}
                onPointerDown={(e) => startPointerInteraction(e, entry)}
                onContextMenu={(e) => openContextMenu(e, card)}
                onClick={(e) => {
                  if (justDraggedRef.current === card.id) return;
                  if (justEndedEditRef.current === card.id) return;
                  if (inlineEdit?.cardId === card.id || inlineItemEdit?.cardId === card.id) return;
                  const selectedText = window.getSelection()?.toString().trim();
                  if (selectedText) return;
                  const t = e.target as HTMLElement;
                  if (
                    t.closest('[data-text-content]') ||
                    t.closest('[data-check]') ||
                    t.closest('[data-lightbox]') ||
                    t.closest('a') ||
                    t.closest('button') ||
                    t.closest('input') ||
                    t.closest('textarea') ||
                    t.closest('[data-no-drag]')
                  ) {
                    return;
                  }
                  if (document.activeElement instanceof HTMLInputElement && document.activeElement.dataset.quickInput) {
                    document.activeElement.blur();
                    return;
                  }
                  if (isLocked) {
                    toggleRevealCard(card.id);
                    return;
                  }
                  onOpenWorkspace(card);
                }}
                className="bento-item"
              >
                <div className={`bento-card-inner ${isInk ? 'finish-ink' : ''}`}>
                  {/* Subtle 2px Editorial Accent Top Hairline */}
                  <div className="h-[2.5px] w-full shrink-0" style={{ background: isInk ? '#D94E28' : motif.dot }} />

                  {/* Card Header */}
                  <div className="px-4 pt-3 pb-2.5 flex items-start justify-between gap-2 border-b border-[var(--hairline)] card-divider no-select">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-1.5 h-1.5 inline-block shrink-0"
                          style={{ background: isInk ? '#D94E28' : motif.dot }}
                        />
                        {card.tag && (
                          <span className="nolan-label text-[9.5px] font-semibold muted-text text-[var(--muted-foreground)]">
                            {card.tag}
                          </span>
                        )}
                        {hasWorkspaceItems && !isLocked && (
                          <span className="font-mono text-[10px] muted-text text-[var(--muted-foreground)]">
                            {doneColId ? `${wsDoneCount}/${cardItems.length}` : `${cardItems.length} 项`}
                          </span>
                        )}
                        {!hasWorkspaceItems && checkTotal > 0 && !isLocked && (
                          <span className="font-mono text-[10px] muted-text text-[var(--muted-foreground)]">
                            {checkDone}/{checkTotal}
                          </span>
                        )}
                        {isMasked && (
                          <span
                            className={`nolan-label text-[9px] px-1 border ${
                              isRevealed ? 'border-[#D94E28] text-[#D94E28]' : 'border-current/35 opacity-75'
                            }`}
                          >
                            {isRevealed ? '已显示' : '已隐藏'}
                          </span>
                        )}
                        {card.sensitive === 'TRUE' && (
                          <span className="nolan-label text-[9px] px-1 border border-current/35 opacity-75">
                            敏感
                          </span>
                        )}
                      </div>
                      <h3 className="nolan-title font-bold text-[13.5px] truncate mt-1">{card.title || '未命名模块'}</h3>
                    </div>

                    <div data-no-drag="1" className="flex items-center gap-1 shrink-0">
                      {isPortfolio && !isLocked && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            const nextLayout: CardLayout = { ...layout };
                            if (layout.hide_amounts) delete nextLayout.hide_amounts;
                            else nextLayout.hide_amounts = true;
                            onUpdateCard(card, { layout_json: JSON.stringify(nextLayout) });
                          }}
                          title={layout.hide_amounts ? '显示持仓金额' : '隐藏持仓金额（保留百分比）'}
                          className={`px-1.5 py-0.5 rounded-[2px] border nolan-label text-[8.5px] font-semibold cursor-pointer transition ${
                            layout.hide_amounts
                              ? 'border-[#D94E28] text-[#D94E28] hover:bg-[#D94E28] hover:text-white'
                              : 'border-current/20 opacity-70 hover:opacity-100 hover:border-current'
                          }`}
                        >
                          {layout.hide_amounts ? '****' : '¥'}
                        </button>
                      )}
                      {isMasked && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleRevealCard(card.id);
                          }}
                          title={isRevealed ? '立即隐藏内容（30 秒后也会自动隐藏）' : '点击显示隐藏内容'}
                          className={`p-1 rounded-[2px] border cursor-pointer transition ${
                            isRevealed
                              ? 'border-[#D94E28] text-[#D94E28] hover:bg-[#D94E28] hover:text-white'
                              : 'border-current/25 opacity-75 hover:opacity-100 hover:border-current'
                          }`}
                        >
                          {isRevealed ? (
                            <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                              <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                              <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                              <line x1="1" y1="1" x2="23" y2="23" />
                            </svg>
                          ) : (
                            <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                              <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                              <circle cx="12" cy="12" r="3" />
                            </svg>
                          )}
                        </button>
                      )}

                      {!isLocked && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenWorkspace(card);
                          }}
                          title="查看详情 / 打开全屏工作台"
                          className={`px-1.5 py-0.5 rounded-[2px] border nolan-label text-[9px] font-semibold cursor-pointer transition shrink-0 ${
                            isInk
                              ? 'border-white/25 text-white/80 hover:bg-[#ECF0F4] hover:text-[#0F1E30] hover:border-[#ECF0F4]'
                              : 'border-[var(--hairline)] text-[var(--muted-foreground)] hover:bg-[#0F1E30] hover:text-white hover:border-[#0F1E30]'
                          }`}
                        >
                          详情 ↗
                        </button>
                      )}

                      <div className={`flex items-center gap-1 ${isMobile ? '' : 'hover-controls'}`}>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onEditCard(card);
                          }}
                          title="编辑模块"
                          className="px-1.5 py-0.5 nolan-label text-[9.5px] font-semibold opacity-70 hover:opacity-100 cursor-pointer"
                        >
                          EDIT
                        </button>
                        <button
                          type="button"
                          onClick={(e) => openContextMenu(e, card)}
                          title="更多操作（也可右键卡片）"
                          className="p-1 rounded-[2px] border border-current/20 hover:border-current/60 cursor-pointer"
                        >
                          <svg className="w-3 h-3" viewBox="0 0 24 24" fill="currentColor">
                            <circle cx="5" cy="12" r="2" />
                            <circle cx="12" cy="12" r="2" />
                            <circle cx="19" cy="12" r="2" />
                          </svg>
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Card Content Surface */}
                  {isLocked ? (
                    <div
                      data-no-drag="1"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleRevealCard(card.id);
                      }}
                      className="px-4 py-4 flex-1 flex flex-col items-center justify-center gap-2.5 text-center cursor-pointer select-none group/mask"
                    >
                      <div className="w-full max-w-[180px] space-y-1.5 opacity-25">
                        <div className="h-1.5 w-4/5 mx-auto bg-current rounded-[1px]" />
                        <div className="h-1.5 w-3/5 mx-auto bg-current rounded-[1px]" />
                      </div>
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-[2px] border border-current/25 group-hover/mask:border-[#D94E28] group-hover/mask:text-[#D94E28] nolan-label text-[10px] font-semibold transition">
                        <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <rect x="3" y="11" width="18" height="11" rx="2" />
                          <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                        </svg>
                        <span>点击显示内容</span>
                      </span>
                      <span className="text-[10px] muted-text text-[var(--muted-foreground)] opacity-75">
                        显示 30 秒或切页后自动重新隐藏
                      </span>
                    </div>
                  ) : isPortfolio ? (
                    <PortfolioCover card={card} layout={layout} boxH={box.h} isInk={isInk} />
                  ) : hasWorkspaceItems ? (
                    <div className="px-4 py-2.5 flex-1 min-h-0 flex flex-col justify-between gap-2 overflow-hidden">
                      <div className="flex-1 min-h-0 overflow-hidden space-y-2">
                        {/* Progress bar */}
                        {doneColId && (
                          <div className="space-y-1 select-none">
                            <div className="flex items-center justify-between text-[10px] font-mono">
                              <span className="nolan-label text-[9px] muted-text text-[var(--muted-foreground)]">
                                PROGRESS
                              </span>
                              <span className="font-semibold">
                                {wsDoneCount}/{cardItems.length} · {wsPct}%
                              </span>
                            </div>
                            <div
                              className={`h-1.5 w-full rounded-[1px] overflow-hidden ${
                                isInk ? 'bg-white/15' : 'bg-[#0F1E30]/10'
                              }`}
                            >
                              <div
                                className="h-full transition-all duration-300"
                                style={{
                                  width: `${wsPct}%`,
                                  background: wsPct === 100 ? '#2A7A68' : isInk ? '#D94E28' : motif.dot,
                                }}
                              />
                            </div>
                          </div>
                        )}

                        {/* Resource Type Pills */}
                        <div className="flex flex-wrap gap-1 select-none">
                          {ITEM_TYPES.map((t) => {
                            const cnt = typeCounts[t.id] || 0;
                            if (!cnt) return null;
                            return (
                              <span
                                key={t.id}
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[2px] border text-[10px] font-medium ${
                                  isInk
                                    ? 'border-white/20 bg-white/10 text-white'
                                    : 'border-[var(--hairline)] bg-[#ECF0F4]/70 text-[#0F1E30]'
                                }`}
                              >
                                <span
                                  className="w-1.5 h-1.5 shrink-0"
                                  style={{ background: isInk ? '#D94E28' : t.color }}
                                />
                                <span>{t.label}</span>
                                <span className="font-mono opacity-75">{cnt}</span>
                              </span>
                            );
                          })}
                        </div>

                        {/* Next-up Preview */}
                        {nextItems.length > 0 ? (
                          <div className="space-y-1">
                            <div className="nolan-label text-[8.5px] font-semibold muted-text text-[var(--muted-foreground)] select-none">
                              NEXT · {nextColName}
                            </div>
                            {nextItems.map((ni) => {
                              const tMeta = ITEM_TYPES.find((t) => t.id === ni.type) || ITEM_TYPES[0];
                              const isEditingItem = inlineItemEdit?.itemId === ni.id;
                              return (
                                <div key={ni.id} className="flex items-center gap-1.5 text-[11.5px] leading-snug">
                                  <span
                                    className="w-1 h-1 shrink-0 select-none"
                                    style={{ background: isInk ? '#ECF0F4' : tMeta.color }}
                                  />
                                  {isEditingItem ? (
                                    <input
                                      ref={inlineItemInputRef}
                                      type="text"
                                      data-no-drag="1"
                                      value={inlineItemEdit.value}
                                      onClick={(e) => e.stopPropagation()}
                                      onChange={(e) => {
                                        const val = e.target.value;
                                        setInlineItemEdit((prev) => (prev ? { ...prev, value: val } : prev));
                                      }}
                                      onBlur={() => commitInlineItemEdit(card, ni)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          commitInlineItemEdit(card, ni);
                                        } else if (e.key === 'Escape') {
                                          e.preventDefault();
                                          commitInlineItemEdit(card, ni, true);
                                        }
                                      }}
                                      className="flex-1 min-w-0 bg-current/[0.06] text-[11.5px] leading-snug rounded-[2px] px-1 -mx-1 focus:outline-none ring-1 ring-[#25548A]/50"
                                    />
                                  ) : (
                                    <span
                                      data-text-content="1"
                                      onClick={(e) => startInlineItemEdit(e, card, ni)}
                                      title="划选可复制，单击直接编辑"
                                      className="flex-1 min-w-0 truncate select-text cursor-text rounded-[2px] px-1 -mx-1 hover:bg-current/[0.04] transition"
                                    >
                                      {ni.title || '未命名条目'}
                                    </span>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        ) : !nextColName && box.h >= 2 ? (
                          <div className="text-[11px] font-semibold text-[#2A7A68] pt-0.5 select-none">
                            全部完成 ✓
                          </div>
                        ) : null}
                      </div>

                      {box.h >= 2 && (
                        <div className="shrink-0 flex items-center justify-between pt-1.5 border-t border-[var(--hairline)] card-divider text-[9.5px] nolan-label muted-text text-[var(--muted-foreground)] select-none cursor-pointer">
                          <span>WORKSPACE</span>
                          <span>点击展开 ↗</span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="px-4 py-3 flex-1 flex flex-col gap-1 overflow-y-auto card-scroll">
                      <div className="space-y-1">
                        {lines.map((line, idx) => {
                          const isEditingThisLine = inlineEdit?.cardId === card.id && inlineEdit.lineIdx === idx;
                          const unchecked = line.match(/^(\s*-\s*\[ \]\s*)(.*)$/);
                          if (unchecked) {
                            return (
                              <div key={idx} className="flex items-start gap-2.5 py-0.5">
                                <button
                                  type="button"
                                  data-check="1"
                                  onClick={(e) => toggleChecklistLine(e, card, idx)}
                                  title="切换完成状态"
                                  className="check-box cursor-pointer"
                                />
                                {isEditingThisLine ? (
                                  <textarea
                                    ref={inlineTextareaRef}
                                    rows={1}
                                    data-no-drag="1"
                                    value={inlineEdit.value}
                                    onClick={(e) => e.stopPropagation()}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setInlineEdit((prev) => (prev ? { ...prev, value: val } : prev));
                                      e.target.style.height = 'auto';
                                      e.target.style.height = `${e.target.scrollHeight}px`;
                                    }}
                                    onBlur={() => commitInlineEdit(card)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter' && !e.shiftKey) {
                                        e.preventDefault();
                                        commitInlineEdit(card);
                                      } else if (e.key === 'Escape') {
                                        e.preventDefault();
                                        commitInlineEdit(card, true);
                                      }
                                    }}
                                    className="flex-1 min-w-0 bg-current/[0.06] text-[12.5px] leading-snug rounded-[2px] px-1 -mx-1 py-0 focus:outline-none ring-1 ring-[#25548A]/50 resize-none overflow-hidden"
                                  />
                                ) : (
                                  <span
                                    data-text-content="1"
                                    onClick={(e) => startInlineEdit(e, card, idx, unchecked[1], unchecked[2])}
                                    title="划选可复制，单击直接编辑"
                                    className="flex-1 min-w-0 text-[12.5px] leading-snug break-words select-text cursor-text rounded-[2px] px-1 -mx-1 hover:bg-current/[0.04] transition"
                                  >
                                    {unchecked[2]}
                                  </span>
                                )}
                              </div>
                            );
                          }
                          const checked = line.match(/^(\s*-\s*\[[xX]\]\s*)(.*)$/);
                          if (checked) {
                            return (
                              <div key={idx} className="flex items-start gap-2.5 py-0.5 opacity-45">
                                <button
                                  type="button"
                                  data-check="1"
                                  onClick={(e) => toggleChecklistLine(e, card, idx)}
                                  title="取消完成"
                                  className="check-box checked cursor-pointer"
                                >
                                  <svg className="w-2.5 h-2.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
                                    <polyline points="20 6 9 17 4 12" />
                                  </svg>
                                </button>
                                {isEditingThisLine ? (
                                  <textarea
                                    ref={inlineTextareaRef}
                                    rows={1}
                                    data-no-drag="1"
                                    value={inlineEdit.value}
                                    onClick={(e) => e.stopPropagation()}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setInlineEdit((prev) => (prev ? { ...prev, value: val } : prev));
                                      e.target.style.height = 'auto';
                                      e.target.style.height = `${e.target.scrollHeight}px`;
                                    }}
                                    onBlur={() => commitInlineEdit(card)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter' && !e.shiftKey) {
                                        e.preventDefault();
                                        commitInlineEdit(card);
                                      } else if (e.key === 'Escape') {
                                        e.preventDefault();
                                        commitInlineEdit(card, true);
                                      }
                                    }}
                                    className="flex-1 min-w-0 bg-current/[0.06] text-[12.5px] leading-snug rounded-[2px] px-1 -mx-1 py-0 focus:outline-none ring-1 ring-[#25548A]/50 resize-none overflow-hidden"
                                  />
                                ) : (
                                  <span
                                    data-text-content="1"
                                    onClick={(e) => startInlineEdit(e, card, idx, checked[1], checked[2])}
                                    title="划选可复制，单击直接编辑"
                                    className="flex-1 min-w-0 text-[12.5px] leading-snug line-through break-words select-text cursor-text rounded-[2px] px-1 -mx-1 hover:bg-current/[0.04] transition"
                                  >
                                    {checked[2]}
                                  </span>
                                )}
                              </div>
                            );
                          }
                          if (!line.trim() && !isEditingThisLine) return null;
                          if (isMasked) {
                            return (
                              <div
                                key={idx}
                                className="group/line flex items-start justify-between gap-2 py-0.5 rounded-[2px] hover:bg-current/[0.05] px-1 -mx-1"
                              >
                                {isEditingThisLine ? (
                                  <textarea
                                    ref={inlineTextareaRef}
                                    rows={1}
                                    data-no-drag="1"
                                    value={inlineEdit.value}
                                    onClick={(e) => e.stopPropagation()}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setInlineEdit((prev) => (prev ? { ...prev, value: val } : prev));
                                      e.target.style.height = 'auto';
                                      e.target.style.height = `${e.target.scrollHeight}px`;
                                    }}
                                    onBlur={() => commitInlineEdit(card)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter' && !e.shiftKey) {
                                        e.preventDefault();
                                        commitInlineEdit(card);
                                      } else if (e.key === 'Escape') {
                                        e.preventDefault();
                                        commitInlineEdit(card, true);
                                      }
                                    }}
                                    className="flex-1 min-w-0 bg-current/[0.08] text-[12.5px] font-mono leading-relaxed rounded-[2px] px-1 -mx-1 focus:outline-none ring-1 ring-[#25548A]/50 resize-none overflow-hidden"
                                  />
                                ) : (
                                  <p
                                    data-text-content="1"
                                    onClick={(e) => startInlineEdit(e, card, idx, '', line)}
                                    title="划选可复制，单击直接编辑"
                                    className="flex-1 min-w-0 text-[12.5px] font-mono leading-relaxed break-all select-text cursor-text"
                                  >
                                    {line}
                                  </p>
                                )}
                                <button
                                  type="button"
                                  data-no-drag="1"
                                  onClick={(e) => void copySecretLine(e, line)}
                                  title="一键复制（含冒号时自动只复制冒号后的值）"
                                  className="opacity-0 group-hover/line:opacity-100 focus:opacity-100 shrink-0 px-1.5 py-0.5 rounded-[2px] border border-current/25 hover:border-[#D94E28] hover:text-[#D94E28] nolan-label text-[9px] font-semibold cursor-pointer transition"
                                >
                                  COPY
                                </button>
                              </div>
                            );
                          }
                          if (isEditingThisLine) {
                            return (
                              <textarea
                                key={idx}
                                ref={inlineTextareaRef}
                                rows={1}
                                data-no-drag="1"
                                value={inlineEdit.value}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setInlineEdit((prev) => (prev ? { ...prev, value: val } : prev));
                                  e.target.style.height = 'auto';
                                  e.target.style.height = `${e.target.scrollHeight}px`;
                                }}
                                onBlur={() => commitInlineEdit(card)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' && !e.shiftKey) {
                                    e.preventDefault();
                                    commitInlineEdit(card);
                                  } else if (e.key === 'Escape') {
                                    e.preventDefault();
                                    commitInlineEdit(card, true);
                                  }
                                }}
                                className="w-full bg-current/[0.06] text-[12.5px] leading-relaxed rounded-[2px] px-1 -mx-1 focus:outline-none ring-1 ring-[#25548A]/50 resize-none overflow-hidden"
                              />
                            );
                          }
                          return (
                            <p
                              key={idx}
                              data-text-content="1"
                              onClick={(e) => startInlineEdit(e, card, idx, '', line)}
                              title="划选可复制，单击直接编辑"
                              className="text-[12.5px] muted-text text-[var(--muted-foreground)] leading-relaxed break-words select-text cursor-text rounded-[2px] px-1 -mx-1 hover:bg-current/[0.04] transition"
                            >
                              {line}
                            </p>
                          );
                        })}
                      </div>

                      {/* Images Grid */}
                      {images.length > 0 && (
                        <div className={`grid ${images.length === 1 ? 'grid-cols-1' : 'grid-cols-2'} gap-2 mt-2`}>
                          {images.slice(0, 4).map((im) => {
                            const fullUrl = `/api/image/${encodeURIComponent(im.file_id)}`;
                            return (
                              <div
                                key={im.id}
                                data-lightbox="1"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onOpenLightbox(fullUrl);
                                }}
                                style={
                                  im.thumb
                                    ? { backgroundImage: `url(${im.thumb})`, backgroundSize: 'cover', backgroundPosition: 'center' }
                                    : undefined
                                }
                                className="relative overflow-hidden rounded-[2px] border border-[var(--hairline)] h-24 cursor-zoom-in group/img bg-[#ECF0F4]"
                              >
                                <img
                                  src={fullUrl}
                                  alt={im.caption || ''}
                                  loading="lazy"
                                  draggable={false}
                                  className="w-full h-full object-cover group-hover/img:scale-105 transition duration-300"
                                />
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {/* Quick inline checklist add */}
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          commitQuickInput(card);
                        }}
                        data-no-drag="1"
                        className="mt-1 flex items-center gap-1"
                      >
                        <input
                          type="text"
                          data-quick-input="1"
                          value={quickVal}
                          onChange={(e) => setQuickInputs((prev) => ({ ...prev, [card.id]: e.target.value }))}
                          onBlur={() => commitQuickInput(card)}
                          placeholder="+ 快速加一条清单（回车确认）…"
                          className="flex-1 bg-transparent text-[11px] py-1 focus:outline-none placeholder:opacity-45 border-b border-transparent focus:border-current/40 min-w-0"
                        />
                        {quickVal.trim() && (
                          <button
                            type="submit"
                            onMouseDown={(e) => e.preventDefault()}
                            className="px-1.5 py-0.5 rounded-[2px] bg-[#0F1E30] text-white font-mono text-[10px] cursor-pointer shrink-0"
                          >
                            ↵
                          </button>
                        )}
                      </form>

                      {/* Linked Docs / Sheets Chips */}
                      {links.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-2.5 mt-auto border-t border-[var(--hairline)] card-divider">
                          {links.map((l) => (
                            <a
                              key={l.id}
                              href={l.url}
                              target="_blank"
                              rel="noreferrer"
                              data-no-drag="1"
                              className="subtle-pill inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[2px] text-[11px] border border-[var(--hairline-strong)] bg-[#ECF0F4]/50 hover:bg-[#0F1E30] hover:text-white hover:border-[#0F1E30] transition max-w-full"
                            >
                              <span className="w-1.5 h-1.5 shrink-0" style={{ background: linkDotColor(l.kind) }} />
                              <span className="truncate font-medium">{l.title}</span>
                              <span className="opacity-55 shrink-0">↗</span>
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Desktop Corner Resize Grip */}
                  {!isMobile && (
                    <div
                      data-resize="1"
                      title="拖拽缩放尺寸"
                      className="no-select absolute right-0.5 bottom-0.5 w-4 h-4 text-current opacity-35 hover:opacity-85 font-mono text-[9px] flex items-center justify-center cursor-nwse-resize transition"
                    >
                      ◢
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Editorial Right-Click Context Menu */}
      {contextMenu && activeMenuCard && activeMenuLayout && (
        <div
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-56 bg-white/95 backdrop-blur-xl border border-[var(--hairline-strong)] rounded-[3px] shadow-[0_18px_40px_-14px_rgba(15,30,48,0.28)] p-1.5 text-xs space-y-1"
        >
          <button
            type="button"
            onClick={() => {
              onOpenWorkspace(activeMenuCard);
              setContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 rounded-[2px] hover:bg-[#0F1E30] hover:text-white font-semibold flex items-center justify-between cursor-pointer transition"
          >
            <span>打开全屏工作台</span>
            <span className="nolan-label text-[9.5px] opacity-60">OPEN</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onEditCard(activeMenuCard);
              setContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 rounded-[2px] hover:bg-[#0F1E30] hover:text-white font-medium flex items-center justify-between cursor-pointer transition"
          >
            <span>编辑模块</span>
            <span className="nolan-label text-[9.5px] opacity-60">EDIT</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onDuplicateCard(activeMenuCard);
              setContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 rounded-[2px] hover:bg-[#0F1E30] hover:text-white font-medium cursor-pointer transition"
          >
            复制副本
          </button>

          {/* Tone Swatches */}
          <div className="px-3 py-2 border-t border-[var(--hairline)] flex items-center justify-between">
            <span className="nolan-label text-[10px] text-[var(--muted-foreground)]">TONE</span>
            <div className="flex items-center gap-1.5">
              {CARD_FINISHES.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  title={f.label}
                  onClick={() => {
                    onUpdateCard(activeMenuCard, { finish: f.id as CardFinish });
                    setContextMenu(null);
                  }}
                  style={{ background: f.dot }}
                  className={`w-4 h-4 rounded-[2px] border border-[#0F1E30]/25 cursor-pointer ${
                    (activeMenuCard.finish || 'default') === f.id ? 'ring-2 ring-offset-1 ring-[#D94E28]' : ''
                  }`}
                />
              ))}
            </div>
          </div>

          {/* Move to another board */}
          {boards.length > 1 && (
            <div className="px-3 py-1.5 border-t border-[var(--hairline)] space-y-1">
              <span className="nolan-label text-[9.5px] text-[var(--muted-foreground)] block">MOVE TO BOARD</span>
              <div className="flex flex-wrap gap-1">
                {boards
                  .filter((b) => b.id !== (activeMenuCard.board_id || 'main'))
                  .map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => {
                        onMoveCardToBoard(activeMenuCard, b.id);
                        setContextMenu(null);
                      }}
                      className="px-2 py-0.5 rounded-[2px] bg-[#ECF0F4]/70 border border-[var(--hairline)] hover:bg-[#0F1E30] hover:text-white cursor-pointer transition"
                    >
                      {b.title}
                    </button>
                  ))}
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              toggleCardMasked(activeMenuCard);
              setContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 rounded-[2px] hover:bg-[#0F1E30] hover:text-white border-t border-[var(--hairline)] cursor-pointer transition"
          >
            {activeMenuLayout.masked ? '取消默认隐藏内容' : '默认隐藏内容（账号 / 密码）'}
          </button>

          <button
            type="button"
            onClick={() => {
              onUpdateCard(activeMenuCard, {
                sensitive: activeMenuCard.sensitive === 'TRUE' ? 'FALSE' : 'TRUE',
              });
              setContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 rounded-[2px] hover:bg-[#0F1E30] hover:text-white cursor-pointer transition"
          >
            {activeMenuCard.sensitive === 'TRUE' ? '取消敏感标记' : '设为敏感（公司隐藏）'}
          </button>

          <button
            type="button"
            onClick={() => {
              onDeleteCard(activeMenuCard);
              setContextMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 rounded-[2px] hover:bg-[#D94E28] hover:text-white text-[#D94E28] font-semibold cursor-pointer transition"
          >
            删除模块
          </button>
        </div>
      )}
    </>
  );
}
