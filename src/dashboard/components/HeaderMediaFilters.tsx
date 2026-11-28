import { useEffect, useRef, useState } from 'react';
import {
  Archive,
  Calendar,
  ChevronDown,
  ChevronRight,
  EyeOff,
  Filter,
  Image,
  Layers,
  Link2,
  Lock,
  MessageSquareQuote,
  Ticket,
  Video,
  Zap,
} from 'lucide-react';
import { useDashboardStore } from '../store/useDashboardStore';
import { hasOpenColorPicker } from '../utils/modalStack';
import { Tooltip } from './Tooltip';
import type { ComiketSyncFilter, MediaFilter } from '../../types';

interface HeaderMediaFiltersProps {
  archivedCount: number;
  hiddenCount: number;
  showMonthHeaders: boolean;
  comiketEnabled?: boolean;
  onToggleShowMonthHeaders: () => void;
}

export function timestampToDateInput(ts: number | null): string {
  if (ts === null) return '';
  const d = new Date(ts);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function dateInputToUtcTimestamp(
  value: string,
  bound: 'start' | 'end',
): number | null {
  if (!value) return null;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  return bound === 'start'
    ? Date.UTC(y, m - 1, d, 0, 0, 0, 0)
    : Date.UTC(y, m - 1, d, 23, 59, 59, 999);
}

const FILTER_CHIPS: Array<{
  id: MediaFilter;
  label: string;
  icon: typeof Layers;
}> = [
  { id: 'all', label: 'すべて', icon: Layers },
  { id: 'photo', label: '画像', icon: Image },
  { id: 'video', label: '動画 / GIF', icon: Video },
];

export function HeaderMediaFilters({
  archivedCount,
  hiddenCount,
  showMonthHeaders,
  comiketEnabled = false,
  onToggleShowMonthHeaders,
}: HeaderMediaFiltersProps) {
  const {
    setActiveTab,
    mediaFilter,
    setMediaFilter,
    smartMediaTypes,
    vaultOnly,
    setVaultOnly,
    reviewedFilter,
    setReviewedFilter,
    dateFrom,
    setDateFrom,
    dateTo,
    setDateTo,
    comiketSyncState,
    setComiketSyncState,
    setActiveDrawer,
    viewStatusMode,
    setViewStatusMode,
    showHiddenInSession,
    setShowHiddenInSession,
  } = useDashboardStore();

  const [detailOpen, setDetailOpen] = useState(false);
  const [hiddenSectionExpanded, setHiddenSectionExpanded] = useState(false);
  const detailRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (detailRef.current && !detailRef.current.contains(e.target as Node)) {
        setDetailOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (!detailOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        if (hasOpenColorPicker()) return;
        setDetailOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [detailOpen]);

  const hasDetailFilterActive =
    mediaFilter === 'quote' ||
    mediaFilter === 'link' ||
    smartMediaTypes.length > 0 ||
    vaultOnly ||
    reviewedFilter !== 'all' ||
    dateFrom !== null ||
    dateTo !== null ||
    Boolean(comiketEnabled && comiketSyncState !== 'all') ||
    viewStatusMode === 'archived' ||
    showHiddenInSession;

  return (
    <div className="flex items-center gap-1.5">
      <div className="flex items-center rounded-lg border border-[#26262C] bg-[#141418] p-0.5">
        {FILTER_CHIPS.map(({ id, label, icon: Icon }) => {
          const isActive = mediaFilter === id;
          return (
            <Tooltip key={id} label={label} position="bottom">
              <button
                type="button"
                onClick={() => setMediaFilter(id)}
                aria-label={label}
                className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition ${
                  isActive
                    ? 'bg-[#3B82F6]/20 text-[#93C5FD]'
                    : 'text-[#8E8E98] hover:bg-[#1A1A20] hover:text-[#F4F4F6]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          );
        })}
      </div>

      {/* 詳細フィルタメニュー */}
      <div className="relative" ref={detailRef}>
        <button
          type="button"
          onClick={() => setDetailOpen((prev) => !prev)}
          className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs transition ${
            hasDetailFilterActive
              ? 'border-[#3B82F6]/60 bg-[#3B82F6]/15 text-[#93C5FD]'
              : 'border-[#26262C] bg-[#141418] text-[#8E8E98] hover:border-[#3B82F6]/50 hover:bg-[#1A1A20] hover:text-[#F4F4F6]'
          }`}
        >
          <Filter className="h-3.5 w-3.5" />
          <span>詳細</span>
          <ChevronDown className="h-3 w-3" />
        </button>

        {detailOpen && (
          <div
            data-app-popover="true"
            className="absolute right-0 z-50 mt-2 w-80 rounded-xl border border-[#26262C] bg-[#141418] p-3 shadow-2xl"
          >
            {/* 整理状態 */}
            <div className="space-y-1.5 pb-2.5">
              <div className="text-[10px] font-semibold tracking-wider text-[#8E8E98] uppercase">
                整理状態
              </div>
              <div className="grid grid-cols-3 gap-1 rounded-lg border border-[#26262C] bg-[#0A0A0C] p-1">
                {(
                  [
                    { id: 'all', label: 'すべて' },
                    { id: 'unreviewed', label: '未整理' },
                    { id: 'reviewed', label: '整理済み' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setReviewedFilter(opt.id)}
                    className={`rounded-md py-1 text-[11px] font-medium transition ${
                      reviewedFilter === opt.id
                        ? 'bg-[#3B82F6] text-white'
                        : 'text-[#8E8E98] hover:text-[#F4F4F6]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* 引用・Vault・アーカイブ */}
            <div className="space-y-1 border-t border-[#26262C] py-2">
              <label className="flex cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-xs hover:bg-[#1A1A20]">
                <span className="inline-flex items-center gap-2 text-[#F4F4F6]">
                  <MessageSquareQuote className="h-3.5 w-3.5 text-[#3B82F6]" />
                  引用ポストのみ
                </span>
                <input
                  type="checkbox"
                  checked={mediaFilter === 'quote'}
                  onChange={(e) =>
                    setMediaFilter(e.target.checked ? 'quote' : 'all')
                  }
                  className="rounded border-[#26262C] bg-[#0A0A0C] text-[#3B82F6]"
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-xs hover:bg-[#1A1A20]">
                <span className="inline-flex items-center gap-2 text-[#F4F4F6]">
                  <Link2 className="h-3.5 w-3.5 text-[#3B82F6]" />
                  リンク付きのみ
                </span>
                <input
                  type="checkbox"
                  checked={mediaFilter === 'link'}
                  onChange={(e) =>
                    setMediaFilter(e.target.checked ? 'link' : 'all')
                  }
                  className="rounded border-[#26262C] bg-[#0A0A0C] text-[#3B82F6]"
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-xs hover:bg-[#1A1A20]">
                <span className="inline-flex items-center gap-2 text-[#F4F4F6]">
                  <Lock className="h-3.5 w-3.5 text-[#10B981]" />
                  Vault保存済のみ
                </span>
                <input
                  type="checkbox"
                  checked={vaultOnly}
                  onChange={(e) => setVaultOnly(e.target.checked)}
                  className="rounded border-[#26262C] bg-[#0A0A0C] text-[#10B981]"
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-xs hover:bg-[#1A1A20]">
                <span className="inline-flex items-center gap-2 text-[#F4F4F6]">
                  <Layers className="h-3.5 w-3.5 text-[#8E8E98]" />
                  月別ヘッダーを表示
                </span>
                <input
                  type="checkbox"
                  checked={showMonthHeaders}
                  onChange={onToggleShowMonthHeaders}
                  className="rounded border-[#26262C] bg-[#0A0A0C] text-[#3B82F6]"
                />
              </label>

              <button
                type="button"
                onClick={() => {
                  setActiveTab('bookmarks');
                  setViewStatusMode(
                    viewStatusMode === 'archived' ? 'normal' : 'archived',
                  );
                  setDetailOpen(false);
                }}
                className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs transition ${
                  viewStatusMode === 'archived'
                    ? 'bg-amber-500/15 text-amber-200'
                    : 'text-[#F4F4F6] hover:bg-[#1A1A20]'
                }`}
              >
                <span className="inline-flex items-center gap-2">
                  <Archive className="h-3.5 w-3.5 text-amber-400" />
                  アーカイブを表示 ({archivedCount})
                </span>
                <span className="text-[10px] text-[#8E8E98]">
                  {viewStatusMode === 'archived' ? '表示中' : '開く'}
                </span>
              </button>
            </div>

            {/* 投稿日範囲・コミケ送信状態・スマートフォルダ保存 */}
            <div className="space-y-2 border-t border-[#26262C] py-2.5">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold tracking-wider text-[#8E8E98] uppercase">
                  <Calendar className="h-3 w-3" />
                  投稿日範囲
                </span>
                {(dateFrom !== null || dateTo !== null) && (
                  <button
                    type="button"
                    onClick={() => {
                      setDateFrom(null);
                      setDateTo(null);
                    }}
                    className="text-[10px] text-[#3B82F6] hover:underline"
                  >
                    クリア
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="date"
                  aria-label="開始日"
                  value={timestampToDateInput(dateFrom)}
                  onChange={(e) =>
                    setDateFrom(dateInputToUtcTimestamp(e.target.value, 'start'))
                  }
                  className="rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2 py-1 text-[11px] text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
                />
                <input
                  type="date"
                  aria-label="終了日"
                  value={timestampToDateInput(dateTo)}
                  onChange={(e) =>
                    setDateTo(dateInputToUtcTimestamp(e.target.value, 'end'))
                  }
                  className="rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2 py-1 text-[11px] text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
                />
              </div>

              {comiketEnabled && (
                <div className="space-y-1 pt-1">
                  <div className="inline-flex items-center gap-1 text-[10px] font-semibold tracking-wider text-[#8E8E98] uppercase">
                    <Ticket className="h-3 w-3" />
                    コミケ送信状態
                  </div>
                  <div className="grid grid-cols-3 gap-1 rounded-lg border border-[#26262C] bg-[#0A0A0C] p-1">
                    {(
                      [
                        { id: 'all', label: 'すべて' },
                        { id: 'sent', label: '送信済' },
                        { id: 'unsent', label: '未送信' },
                      ] as Array<{ id: ComiketSyncFilter; label: string }>
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setComiketSyncState(opt.id)}
                        className={`rounded-md py-1 text-[11px] font-medium transition ${
                          comiketSyncState === opt.id
                            ? 'bg-[#3B82F6] text-white'
                            : 'text-[#8E8E98] hover:text-[#F4F4F6]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={() => {
                  setDetailOpen(false);
                  setActiveDrawer('smart');
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#3B82F6]/40 bg-[#3B82F6]/10 px-2.5 py-1.5 text-[11px] font-medium text-[#93C5FD] transition hover:bg-[#3B82F6]/20"
              >
                <Zap className="h-3.5 w-3.5" />
                現在の条件をスマートフォルダに保存
              </button>
            </div>

            {/* 最下部: 折りたたみ詳細オプション (非表示アイテム制御) */}
            <div className="border-t border-[#26262C] pt-2">
              <button
                type="button"
                onClick={() => setHiddenSectionExpanded((prev) => !prev)}
                className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-[11px] font-medium text-[#8E8E98] transition hover:bg-[#1A1A20] hover:text-[#F4F4F6]"
              >
                <span>詳細オプション</span>
                {hiddenSectionExpanded ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </button>

              {hiddenSectionExpanded && (
                <div className="mt-1.5 space-y-1.5 rounded-lg bg-[#0A0A0C]/70 p-2">
                  <label className="flex cursor-pointer items-center justify-between gap-2 text-xs text-[#F4F4F6]">
                    <span className="inline-flex items-center gap-1.5">
                      <EyeOff className="h-3.5 w-3.5 text-[#8E8E98]" />
                      非表示アイテムを表示
                    </span>
                    <input
                      type="checkbox"
                      checked={showHiddenInSession}
                      onChange={(e) => setShowHiddenInSession(e.target.checked)}
                      className="rounded border-[#26262C] bg-[#141418] text-[#3B82F6]"
                    />
                  </label>
                  <p className="text-[10px] text-[#8E8E98]">
                    リロードまたはタブを閉じると自動で OFF に戻ります。
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('bookmarks');
                      setViewStatusMode('hidden');
                      setDetailOpen(false);
                    }}
                    className="w-full rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1.5 text-left text-[11px] font-medium text-[#8E8E98] transition hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]"
                  >
                    非表示一覧を開く ({hiddenCount}件)
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
