import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Bookmark,
  Calendar,
  EyeOff,
  FolderArchive,
  Link2,
  Lock,
  Sparkles,
  StickyNote,
  Ticket,
  Users,
  X,
} from 'lucide-react';
import { useDashboardStore } from '../store/useDashboardStore';
import { timestampToDateInput } from './HeaderMediaFilters';
import { Tooltip } from './Tooltip';
import type { NavTab, SmartFolderMediaType, SortBy } from '../../types';

interface NavAndFiltersProps {
  totalCount: number;
  authorCount: number;
  noteCount: number;
  filteredCount: number;
  filteredMediaTweetCount: number;
  selectedCount: number;
  selectedMediaTweetCount: number;
  comiketEnabled: boolean;
  comiketBusy?: boolean;
  isZipping?: boolean;
  onZipFiltered: () => void;
  onZipSelected: () => void;
  onSendFilteredToComiket?: () => void;
}

const SORT_OPTIONS: Array<{ value: SortBy; label: string }> = [
  { value: 'bookmarkedAt', label: 'ブックマーク順' },
  { value: 'createdAt', label: '投稿日順' },
  { value: 'vaultSavedAt', label: 'Vault保存順' },
  { value: 'updatedAt', label: '更新順' },
];

const SMART_MEDIA_LABELS: Record<SmartFolderMediaType, string> = {
  photo: '画像',
  video: '動画',
  animated_gif: 'GIF',
  quote: '引用',
  link: 'リンク',
};

export function NavAndFilters({
  totalCount,
  authorCount,
  noteCount,
  filteredCount,
  filteredMediaTweetCount,
  selectedCount,
  selectedMediaTweetCount,
  comiketEnabled,
  comiketBusy = false,
  isZipping = false,
  onZipFiltered,
  onZipSelected,
  onSendFilteredToComiket,
}: NavAndFiltersProps) {
  const {
    activeTab,
    setActiveTab,
    mediaFilter,
    setMediaFilter,
    smartMediaTypes,
    setSmartMediaTypes,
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
    clearFolderFilters,
    viewStatusMode,
    setViewStatusMode,
    showHiddenInSession,
    setShowHiddenInSession,
    sortBy,
    setSortBy,
    sortOrder,
    toggleSortOrder,
  } = useDashboardStore();

  const navItems: Array<{
    id: NavTab;
    label: string;
    icon: typeof Bookmark;
    badge?: number;
  }> = [
    { id: 'bookmarks', label: 'ブックマーク', icon: Bookmark, badge: totalCount },
    { id: 'swipe', label: 'スワイプ仕分け', icon: Sparkles },
    { id: 'authors', label: '投稿者', icon: Users, badge: authorCount },
    { id: 'notes', label: 'メモ', icon: StickyNote, badge: noteCount },
  ];

  const showSortControls =
    viewStatusMode !== 'normal' ||
    activeTab === 'bookmarks' ||
    activeTab === 'inbox';

  const hasActiveChips =
    mediaFilter === 'quote' ||
    mediaFilter === 'link' ||
    smartMediaTypes.length > 0 ||
    vaultOnly ||
    reviewedFilter !== 'all' ||
    dateFrom !== null ||
    dateTo !== null ||
    Boolean(comiketEnabled && comiketSyncState !== 'all') ||
    showHiddenInSession;

  return (
    <div className="border-b border-[#26262C]/80 bg-[#0A0A0C]/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1680px] flex-col gap-2.5 px-4 py-3 xl:flex-row xl:items-center xl:justify-between xl:px-6">
        {/* ナビゲーションピル */}
        <nav
          data-tutorial-id="nav-tabs"
          className="flex flex-wrap items-center gap-1.5"
        >
          {navItems.map(({ id, label, icon: Icon, badge }) => {
            const isActive = activeTab === id && viewStatusMode === 'normal';
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setActiveTab(id);
                  if (viewStatusMode !== 'normal') {
                    setViewStatusMode('normal');
                  }
                  if (id === 'bookmarks') {
                    clearFolderFilters();
                    setMediaFilter('all');
                  }
                }}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                  isActive
                    ? 'bg-[#3B82F6] text-white shadow-sm'
                    : 'border border-[#26262C] bg-[#141418] text-[#8E8E98] hover:bg-[#1A1A20] hover:text-[#F4F4F6]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{label}</span>
                {typeof badge === 'number' && badge > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                      isActive
                        ? 'bg-white/20 text-white'
                        : 'bg-[#26262C] text-[#F4F4F6]'
                    }`}
                  >
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* ソートコントロール & メディアZIP */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            {showSortControls && (
              <>
                <select
                  aria-label="並び替え基準"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortBy)}
                  className="rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1 text-xs text-[#F4F4F6] outline-none transition hover:border-[#3B82F6]/50 focus:border-[#3B82F6]"
                >
                  {SORT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>

                <Tooltip
                  label={
                    sortOrder === 'desc'
                      ? '降順（新しい順）— クリックで古い順へ'
                      : '昇順（古い順）— クリックで新しい順へ'
                  }
                  position="bottom"
                >
                  <button
                    type="button"
                    onClick={toggleSortOrder}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#26262C] bg-[#141418] px-2 py-1 text-xs text-[#8E8E98] transition hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]"
                  >
                    {sortOrder === 'desc' ? (
                      <>
                        <ArrowDownWideNarrow className="h-3.5 w-3.5 text-[#3B82F6]" />
                        <span className="hidden sm:inline">新しい順</span>
                      </>
                    ) : (
                      <>
                        <ArrowUpNarrowWide className="h-3.5 w-3.5 text-[#3B82F6]" />
                        <span className="hidden sm:inline">古い順</span>
                      </>
                    )}
                  </button>
                </Tooltip>
              </>
            )}

            {selectedCount > 0 ? (
              <Tooltip
                label={
                  isZipping
                    ? 'クリックでメディアZIP作成を中止'
                    : selectedMediaTweetCount > 0
                      ? `選択中のメディア付きポスト（${selectedMediaTweetCount}件）の画像・動画をメディアZIPでダウンロード`
                      : '選択中のポストにメディアZIPへ含められる画像・動画がありません'
                }
                position="bottom"
              >
                <button
                  type="button"
                  disabled={!isZipping && selectedMediaTweetCount === 0}
                  onClick={onZipSelected}
                  className={
                    isZipping
                      ? 'inline-flex items-center gap-1 rounded-lg border border-rose-500/60 bg-rose-500/15 px-2.5 py-1 text-xs font-medium text-rose-300 transition hover:bg-rose-500/25'
                      : 'inline-flex items-center gap-1 rounded-lg border border-[#3B82F6]/60 bg-[#3B82F6]/15 px-2.5 py-1 text-xs font-medium text-[#93C5FD] transition hover:bg-[#3B82F6]/25 disabled:cursor-not-allowed disabled:opacity-40'
                  }
                >
                  {isZipping ? (
                    <>
                      <X className="h-3.5 w-3.5" />
                      <span>ZIP中止</span>
                    </>
                  ) : (
                    <>
                      <FolderArchive className="h-3.5 w-3.5" />
                      <span>選択をメディアZIP ({selectedMediaTweetCount})</span>
                    </>
                  )}
                </button>
              </Tooltip>
            ) : (
              (filteredMediaTweetCount > 0 || isZipping) && (
                <Tooltip
                  label={
                    isZipping
                      ? 'クリックでメディアZIP作成を中止'
                      : `表示中のメディア付きポスト（${filteredMediaTweetCount}件）の画像・動画をメディアZIPで一括ダウンロード`
                  }
                  position="bottom"
                >
                  <button
                    type="button"
                    onClick={onZipFiltered}
                    className={
                      isZipping
                        ? 'inline-flex items-center gap-1 rounded-lg border border-rose-500/60 bg-rose-500/15 px-2.5 py-1 text-xs font-medium text-rose-300 transition hover:bg-rose-500/25'
                        : 'inline-flex items-center gap-1 rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1 text-xs text-[#8E8E98] transition hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]'
                    }
                  >
                    {isZipping ? (
                      <>
                        <X className="h-3.5 w-3.5" />
                        <span className="hidden md:inline">ZIP中止</span>
                      </>
                    ) : (
                      <>
                        <FolderArchive className="h-3.5 w-3.5" />
                        <span className="hidden md:inline">一括メディアZIP</span>
                      </>
                    )}
                  </button>
                </Tooltip>
              )
            )}

            {comiketEnabled &&
              onSendFilteredToComiket &&
              (filteredCount > 0 || comiketBusy) &&
              activeTab !== 'swipe' && (
                <Tooltip
                  label={
                    comiketBusy
                      ? 'クリックでコミケツール送信を中止'
                      : `現在の絞り込み結果（${filteredCount}件）をコミケツールへ一括送信`
                  }
                  position="bottom"
                >
                  <button
                    type="button"
                    onClick={onSendFilteredToComiket}
                    className={
                      comiketBusy
                        ? 'inline-flex items-center gap-1 rounded-lg border border-rose-500/60 bg-rose-500/15 px-2.5 py-1 text-xs font-medium text-rose-300 transition hover:bg-rose-500/25'
                        : 'inline-flex items-center gap-1 rounded-lg border border-[#10B981]/50 bg-[#10B981]/15 px-2.5 py-1 text-xs font-medium text-[#10B981] transition hover:bg-[#10B981]/25 disabled:cursor-not-allowed disabled:opacity-40'
                    }
                  >
                    {comiketBusy ? (
                      <>
                        <X className="h-3.5 w-3.5" />
                        <span className="hidden md:inline">送信中止</span>
                      </>
                    ) : (
                      <>
                        <Ticket className="h-3.5 w-3.5" />
                        <span className="hidden md:inline">コミケツールへ送信</span>
                      </>
                    )}
                  </button>
                </Tooltip>
              )}
          </div>
        </div>
      </div>

      {/* アクティブ詳細絞り込みチップ行 */}
      {hasActiveChips && (
        <div className="mx-auto flex max-w-[1680px] flex-wrap items-center gap-1.5 px-4 pb-2.5 sm:px-6">
          {reviewedFilter !== 'all' && (
            <button
              type="button"
              onClick={() => setReviewedFilter('all')}
              className="inline-flex items-center gap-1 rounded-full border border-[#3B82F6]/40 bg-[#3B82F6]/15 px-2.5 py-0.5 text-[11px] text-[#93C5FD]"
            >
              {reviewedFilter === 'unreviewed' ? '未整理のみ' : '整理済みのみ'}
              <X className="h-3 w-3" />
            </button>
          )}

          {mediaFilter === 'quote' && (
            <button
              type="button"
              onClick={() => setMediaFilter('all')}
              className="inline-flex items-center gap-1 rounded-full border border-[#3B82F6]/40 bg-[#3B82F6]/15 px-2.5 py-0.5 text-[11px] text-[#93C5FD]"
            >
              引用ポストのみ
              <X className="h-3 w-3" />
            </button>
          )}

          {mediaFilter === 'link' && (
            <button
              type="button"
              onClick={() => setMediaFilter('all')}
              className="inline-flex items-center gap-1 rounded-full border border-[#3B82F6]/40 bg-[#3B82F6]/15 px-2.5 py-0.5 text-[11px] text-[#93C5FD]"
            >
              <Link2 className="h-3 w-3" />
              リンク付きのみ
              <X className="h-3 w-3" />
            </button>
          )}

          {smartMediaTypes.length > 0 && (
            <button
              type="button"
              onClick={() => setSmartMediaTypes([])}
              className="inline-flex items-center gap-1 rounded-full border border-[#3B82F6]/40 bg-[#3B82F6]/15 px-2.5 py-0.5 text-[11px] text-[#93C5FD]"
            >
              メディア:{' '}
              {smartMediaTypes.map((t) => SMART_MEDIA_LABELS[t]).join(' / ')}
              <X className="h-3 w-3" />
            </button>
          )}

          {(dateFrom !== null || dateTo !== null) && (
            <button
              type="button"
              onClick={() => {
                setDateFrom(null);
                setDateTo(null);
              }}
              className="inline-flex items-center gap-1 rounded-full border border-[#3B82F6]/40 bg-[#3B82F6]/15 px-2.5 py-0.5 text-[11px] text-[#93C5FD]"
            >
              <Calendar className="h-3 w-3" />
              {timestampToDateInput(dateFrom) || '指定なし'} 〜{' '}
              {timestampToDateInput(dateTo) || '指定なし'}
              <X className="h-3 w-3" />
            </button>
          )}

          {comiketEnabled && comiketSyncState !== 'all' && (
            <button
              type="button"
              onClick={() => setComiketSyncState('all')}
              className="inline-flex items-center gap-1 rounded-full border border-[#3B82F6]/40 bg-[#3B82F6]/15 px-2.5 py-0.5 text-[11px] text-[#93C5FD]"
            >
              <Ticket className="h-3 w-3" />
              コミケ: {comiketSyncState === 'sent' ? '送信済のみ' : '未送信のみ'}
              <X className="h-3 w-3" />
            </button>
          )}

          {vaultOnly && (
            <button
              type="button"
              onClick={() => setVaultOnly(false)}
              className="inline-flex items-center gap-1 rounded-full border border-[#10B981]/40 bg-[#10B981]/15 px-2.5 py-0.5 text-[11px] text-[#10B981]"
            >
              <Lock className="h-3 w-3" />
              Vault保存済のみ
              <X className="h-3 w-3" />
            </button>
          )}

          {showHiddenInSession && (
            <button
              type="button"
              onClick={() => setShowHiddenInSession(false)}
              className="inline-flex items-center gap-1 rounded-full border border-[#26262C] bg-[#141418] px-2.5 py-0.5 text-[11px] text-[#8E8E98] hover:text-[#F4F4F6]"
            >
              <EyeOff className="h-3 w-3" />
              非表示を含む
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
