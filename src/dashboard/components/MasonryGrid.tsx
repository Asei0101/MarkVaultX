import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookmarkCard, type ImageGalleryMode } from './BookmarkCard';
import type { MonthBookmarkGroup } from '../utils/bookmarkSelectors';
import type {
  AccountBookmark,
  AppSettings,
  CardHoverActionId,
  ColumnWidth,
  Folder,
  LayoutMode,
  MergedBookmarkItem,
  Tag,
} from '../../types';

interface MasonryGridProps {
  groups: MonthBookmarkGroup[];
  layoutMode: LayoutMode;
  imageGalleryMode?: ImageGalleryMode;
  showMonthHeaders: boolean;
  columnWidth: ColumnWidth;
  columnCountSetting: 'auto' | number;
  showAccountCountBadge: boolean;
  showCardSelectCheckboxOnHover: boolean;
  cardBadgeDisplayMode: AppSettings['cardBadgeDisplayMode'];
  cardAlwaysShowMeta: boolean;
  cardHoverActions: CardHoverActionId[];
  cardHoverVideoSound: boolean;
  cardAlwaysShowVaultBadge: boolean;
  folderMap: Map<string, Folder>;
  tagMap: Map<string, Tag>;
  selectedTweetIds: string[];
  vaultBusyIds: Set<string>;
  comiketEnabled?: boolean;
  showComiketSentBadge?: boolean;
  comiketBusyIds?: Set<string>;
  scrollRoot?: HTMLElement | null;
  hasMore: boolean;
  remainingCount: number;
  onLoadMore: () => void;
  onSelectTweet: (tweetId: string) => void;
  onSelectMedia: (tweetId: string, mediaIndex: number) => void;
  onToggleSelect: (tweetId: string) => void;
  onToggleReviewed?: (item: MergedBookmarkItem) => void;
  onToggleVault: (item: MergedBookmarkItem) => void;
  onSendComiket?: (item: MergedBookmarkItem) => void;
  onDownloadTweet: (item: MergedBookmarkItem) => void;
  onSetStatus: (
    item: MergedBookmarkItem,
    status: AccountBookmark['status'],
  ) => void;
}

function getTrackMaxWidth(
  columnWidth: ColumnWidth,
  isSquareGallery: boolean,
): number {
  if (isSquareGallery) {
    if (columnWidth === 'narrow') return 250;
    if (columnWidth === 'wide') return 460;
    if (columnWidth === 'xwide') return 620;
    return 340;
  }
  if (columnWidth === 'narrow') return 320;
  if (columnWidth === 'wide') return 600;
  if (columnWidth === 'xwide') return 800;
  return 440;
}

function estimateItemHeight(
  item: MergedBookmarkItem,
  colPixelWidth: number,
  imageGalleryMode: ImageGalleryMode,
): number {
  const tweet = item.tweet;
  const media = tweet.media[0];
  let mediaHeight = 0;

  if (media) {
    if (imageGalleryMode === 'square') {
      mediaHeight = colPixelWidth;
    } else if (media.width && media.height && media.width > 0) {
      const scaled = Math.round((colPixelWidth * media.height) / media.width);
      const maxH = imageGalleryMode === 'natural' ? 680 : 420;
      mediaHeight = Math.min(maxH, Math.max(120, scaled));
    } else {
      mediaHeight = imageGalleryMode === 'natural' ? 280 : 220;
    }
  }

  if (imageGalleryMode && tweet.media.length > 0) {
    return mediaHeight + 12;
  }

  // 本文は長文でも折りたたみ上限（約6行分）で評価
  const textLen = Math.min(tweet.text.length, 220);
  const charsPerLine = Math.max(16, Math.floor(colPixelWidth / 13));
  const textLines = Math.min(6, Math.ceil(textLen / charsPerLine));
  const textHeight = tweet.text ? textLines * 22 + 12 : 0;
  const quoteHeight = tweet.quotedPost ? 90 : 0;

  return 96 + textHeight + quoteHeight + mediaHeight;
}

function getAutoColumnCount(
  containerWidth: number,
  columnWidth: ColumnWidth,
  isSquareGallery: boolean,
): number {
  const baseWidth =
    columnWidth === 'narrow'
      ? 230
      : columnWidth === 'wide'
        ? 400
        : columnWidth === 'xwide'
          ? 550
          : 300;
  const targetWidth = isSquareGallery
    ? Math.round(columnWidth === 'xwide' ? baseWidth * 0.92 : baseWidth * 0.78)
    : baseWidth;
  const count = Math.floor(Math.max(containerWidth, 260) / targetWidth);
  return Math.max(1, Math.min(8, count));
}

export const MasonryGrid = memo(function MasonryGrid({
  groups,
  layoutMode,
  imageGalleryMode = null,
  showMonthHeaders,
  columnWidth,
  columnCountSetting,
  showAccountCountBadge,
  showCardSelectCheckboxOnHover,
  cardBadgeDisplayMode,
  cardAlwaysShowMeta,
  cardHoverActions,
  cardHoverVideoSound,
  cardAlwaysShowVaultBadge,
  folderMap,
  tagMap,
  selectedTweetIds,
  vaultBusyIds,
  comiketEnabled = false,
  showComiketSentBadge = true,
  comiketBusyIds,
  scrollRoot = null,
  hasMore,
  remainingCount,
  onLoadMore,
  onSelectTweet,
  onSelectMedia,
  onToggleSelect,
  onToggleReviewed,
  onToggleVault,
  onSendComiket,
  onDownloadTweet,
  onSetStatus,
}: MasonryGridProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const lastLoadedCountRef = useRef<number>(-1);
  const [containerWidth, setContainerWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280,
  );

  const selectedSet = useMemo(
    () => new Set(selectedTweetIds),
    [selectedTweetIds],
  );
  const isSelectionMode = selectedTweetIds.length > 0;
  const totalVisibleItems = useMemo(
    () => groups.reduce((sum, g) => sum + g.items.length, 0),
    [groups],
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;

    const update = () => {
      if (el.clientWidth > 0) {
        setContainerWidth(el.clientWidth);
      }
    };
    update();

    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const isSquareGallery = imageGalleryMode === 'square';
  const columnCount = useMemo(() => {
    const autoMaxCols = getAutoColumnCount(
      containerWidth,
      columnWidth,
      isSquareGallery,
    );
    if (typeof columnCountSetting === 'number') {
      return Math.max(1, Math.min(columnCountSetting, autoMaxCols));
    }
    return autoMaxCols;
  }, [columnCountSetting, containerWidth, columnWidth, isSquareGallery]);

  const triggerLoadMoreIfNeeded = useCallback(() => {
    if (!hasMore) return;
    if (lastLoadedCountRef.current === totalVisibleItems) return;
    lastLoadedCountRef.current = totalVisibleItems;
    onLoadMore();
  }, [hasMore, totalVisibleItems, onLoadMore]);

  useEffect(() => {
    const container = containerRef.current;
    const sentinel = sentinelRef.current;
    if (!hasMore || typeof IntersectionObserver === 'undefined') {
      return;
    }

    const targets: Element[] = [];
    if (sentinel) targets.push(sentinel);
    if (container && layoutMode === 'masonry') {
      container
        .querySelectorAll('[data-masonry-col-end="true"]')
        .forEach((el) => targets.push(el));
    }
    if (targets.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          triggerLoadMoreIfNeeded();
        }
      },
      { root: scrollRoot ?? null, rootMargin: '1200px 0px' },
    );
    targets.forEach((t) => observer.observe(t));
    return () => observer.disconnect();
  }, [hasMore, triggerLoadMoreIfNeeded, totalVisibleItems, columnCount, layoutMode, scrollRoot]);

  useEffect(() => {
    if (!hasMore || typeof window === 'undefined') return;

    const checkNearBottom = () => {
      const sentinel = sentinelRef.current;
      if (scrollRoot) {
        const nearRootBottom =
          scrollRoot.scrollTop + scrollRoot.clientHeight >=
          scrollRoot.scrollHeight - 450;
        const rootBottom = scrollRoot.getBoundingClientRect().bottom;
        const nearSentinel = sentinel
          ? sentinel.getBoundingClientRect().top <= rootBottom + 450
          : false;
        if (nearRootBottom || nearSentinel) {
          triggerLoadMoreIfNeeded();
        }
        return;
      }

      const nearDocBottom =
        window.innerHeight + window.scrollY >=
        document.documentElement.scrollHeight - 450;
      const nearSentinel = sentinel
        ? sentinel.getBoundingClientRect().top <= window.innerHeight + 450
        : false;
      if (nearDocBottom || nearSentinel) {
        triggerLoadMoreIfNeeded();
      }
    };

    const handleWheel = (e: WheelEvent) => {
      if (e.deltaY > 0) {
        checkNearBottom();
      }
    };

    const rafId = window.requestAnimationFrame(checkNearBottom);
    const scrollTarget: HTMLElement | Window = scrollRoot ?? window;
    scrollTarget.addEventListener('scroll', checkNearBottom, { passive: true });
    scrollTarget.addEventListener('wheel', handleWheel as EventListener, {
      passive: true,
    });
    return () => {
      window.cancelAnimationFrame(rafId);
      scrollTarget.removeEventListener('scroll', checkNearBottom);
      scrollTarget.removeEventListener('wheel', handleWheel as EventListener);
    };
  }, [hasMore, totalVisibleItems, triggerLoadMoreIfNeeded, scrollRoot]);

  const gapPx = isSquareGallery ? 10 : imageGalleryMode ? 12 : 16;
  const maxGridWidth = useMemo(() => {
    if (typeof columnCountSetting !== 'number' || layoutMode === 'list') {
      return undefined;
    }
    const trackMax = getTrackMaxWidth(columnWidth, isSquareGallery);
    return columnCount * trackMax + Math.max(0, columnCount - 1) * gapPx;
  }, [columnCountSetting, layoutMode, columnWidth, isSquareGallery, columnCount, gapPx]);

  const colPixelWidth = useMemo(() => {
    const effectiveContainer = maxGridWidth
      ? Math.min(containerWidth, maxGridWidth)
      : containerWidth;
    const totalGap = Math.max(0, columnCount - 1) * gapPx;
    return Math.max(180, Math.floor((effectiveContainer - totalGap) / columnCount));
  }, [maxGridWidth, containerWidth, columnCount, gapPx]);

  return (
    <div ref={containerRef} className="space-y-10 pb-24">
      {groups.map((group, groupIdx) => {
        const isLastGroup = groupIdx === groups.length - 1;
        return (
          <section key={group.key} className="space-y-4">
            {/* 月別区切りヘッダー */}
            {showMonthHeaders && group.label && (
              <div className="flex items-center gap-3">
                <h2 className="text-sm font-semibold tracking-wide text-[#F4F4F6]">
                  {group.label}
                </h2>
                <span className="rounded-full border border-[#26262C] bg-[#141418] px-2 py-0.5 text-[11px] font-medium text-[#8E8E98] tabular-nums">
                  {group.items.length}
                </span>
                <div className="h-px flex-1 bg-[#26262C]" />
              </div>
            )}

            {layoutMode === 'masonry' ? (
              <div
                className={maxGridWidth ? 'mx-auto w-full' : undefined}
                style={maxGridWidth ? { maxWidth: `${maxGridWidth}px` } : undefined}
              >
                <MasonryColumns
                  group={group}
                  columnCount={columnCount}
                  colPixelWidth={colPixelWidth}
                  imageGalleryMode={imageGalleryMode}
                  showAccountCountBadge={showAccountCountBadge}
                  showCardSelectCheckboxOnHover={showCardSelectCheckboxOnHover}
                  cardBadgeDisplayMode={cardBadgeDisplayMode}
                  cardAlwaysShowMeta={cardAlwaysShowMeta}
                  cardHoverActions={cardHoverActions}
                  cardHoverVideoSound={cardHoverVideoSound}
                  cardAlwaysShowVaultBadge={cardAlwaysShowVaultBadge}
                  folderMap={folderMap}
                  tagMap={tagMap}
                  selectedSet={selectedSet}
                  isSelectionMode={isSelectionMode}
                  vaultBusyIds={vaultBusyIds}
                  comiketEnabled={comiketEnabled}
                  showComiketSentBadge={showComiketSentBadge}
                  comiketBusyIds={comiketBusyIds}
                  renderColSentinels={hasMore && isLastGroup}
                  onSelectTweet={onSelectTweet}
                  onSelectMedia={onSelectMedia}
                  onToggleSelect={onToggleSelect}
                  onToggleReviewed={onToggleReviewed}
                  onToggleVault={onToggleVault}
                  onSendComiket={onSendComiket}
                  onDownloadTweet={onDownloadTweet}
                  onSetStatus={onSetStatus}
                />
              </div>
            ) : layoutMode === 'grid' ? (
              <div
                className={`grid ${isSquareGallery ? 'gap-2.5' : 'gap-4'} ${
                  maxGridWidth ? 'mx-auto w-full' : ''
                }`}
                style={{
                  gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))`,
                  ...(maxGridWidth ? { maxWidth: `${maxGridWidth}px` } : {}),
                }}
              >
                {group.items.map((item) => (
                  <BookmarkCard
                    key={item.tweet.id}
                    item={item}
                    layoutMode="grid"
                    imageGalleryMode={imageGalleryMode}
                    showAccountCountBadge={showAccountCountBadge}
                    showSelectCheckboxOnHover={showCardSelectCheckboxOnHover}
                    cardBadgeDisplayMode={cardBadgeDisplayMode}
                    cardAlwaysShowMeta={cardAlwaysShowMeta}
                    cardHoverActions={cardHoverActions}
                    cardHoverVideoSound={cardHoverVideoSound}
                    cardAlwaysShowVaultBadge={cardAlwaysShowVaultBadge}
                    folderMap={folderMap}
                    tagMap={tagMap}
                    isSelected={selectedSet.has(item.tweet.id)}
                    isSelectionMode={isSelectionMode}
                    isVaultBusy={vaultBusyIds.has(item.tweet.id)}
                    comiketEnabled={comiketEnabled}
                    showComiketSentBadge={showComiketSentBadge}
                    isComiketBusy={Boolean(comiketBusyIds?.has(item.tweet.id))}
                    onSelect={onSelectTweet}
                    onSelectMedia={onSelectMedia}
                    onToggleSelect={onToggleSelect}
                    onToggleReviewed={onToggleReviewed}
                    onToggleVault={onToggleVault}
                    onSendComiket={onSendComiket}
                    onDownloadTweet={onDownloadTweet}
                    onSetStatus={onSetStatus}
                  />
                ))}
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                {group.items.map((item) => (
                  <BookmarkCard
                    key={item.tweet.id}
                    item={item}
                    layoutMode="list"
                    imageGalleryMode={imageGalleryMode}
                    showAccountCountBadge={showAccountCountBadge}
                    showSelectCheckboxOnHover={showCardSelectCheckboxOnHover}
                    cardBadgeDisplayMode={cardBadgeDisplayMode}
                    cardAlwaysShowMeta={cardAlwaysShowMeta}
                    cardHoverActions={cardHoverActions}
                    cardHoverVideoSound={cardHoverVideoSound}
                    cardAlwaysShowVaultBadge={cardAlwaysShowVaultBadge}
                    folderMap={folderMap}
                    tagMap={tagMap}
                    isSelected={selectedSet.has(item.tweet.id)}
                    isSelectionMode={isSelectionMode}
                    isVaultBusy={vaultBusyIds.has(item.tweet.id)}
                    comiketEnabled={comiketEnabled}
                    showComiketSentBadge={showComiketSentBadge}
                    isComiketBusy={Boolean(comiketBusyIds?.has(item.tweet.id))}
                    onSelect={onSelectTweet}
                    onSelectMedia={onSelectMedia}
                    onToggleSelect={onToggleSelect}
                    onToggleReviewed={onToggleReviewed}
                    onToggleVault={onToggleVault}
                    onSendComiket={onSendComiket}
                    onDownloadTweet={onDownloadTweet}
                    onSetStatus={onSetStatus}
                  />
                ))}
              </div>
            )}
          </section>
        );
      })}

      {hasMore && (
        <div
          ref={sentinelRef}
          className="flex flex-col items-center justify-center gap-2 pt-2"
        >
          <button
            type="button"
            onClick={onLoadMore}
            className="rounded-xl border border-[#26262C] bg-[#141418] px-5 py-2 text-xs font-medium text-[#8E8E98] transition hover:border-[#3B82F6]/60 hover:bg-[#1A1A20] hover:text-[#F4F4F6]"
          >
            さらに表示（残り {remainingCount} 件）
          </button>
        </div>
      )}
    </div>
  );
});

function MasonryColumns({
  group,
  columnCount,
  colPixelWidth,
  imageGalleryMode,
  showAccountCountBadge,
  showCardSelectCheckboxOnHover,
  cardBadgeDisplayMode,
  cardAlwaysShowMeta,
  cardHoverActions,
  cardHoverVideoSound,
  cardAlwaysShowVaultBadge,
  folderMap,
  tagMap,
  selectedSet,
  isSelectionMode,
  vaultBusyIds,
  comiketEnabled,
  showComiketSentBadge,
  comiketBusyIds,
  renderColSentinels,
  onSelectTweet,
  onSelectMedia,
  onToggleSelect,
  onToggleReviewed,
  onToggleVault,
  onSendComiket,
  onDownloadTweet,
  onSetStatus,
}: {
  group: MonthBookmarkGroup;
  columnCount: number;
  colPixelWidth: number;
  imageGalleryMode: ImageGalleryMode;
  showAccountCountBadge: boolean;
  showCardSelectCheckboxOnHover: boolean;
  cardBadgeDisplayMode: AppSettings['cardBadgeDisplayMode'];
  cardAlwaysShowMeta: boolean;
  cardHoverActions: CardHoverActionId[];
  cardHoverVideoSound: boolean;
  cardAlwaysShowVaultBadge: boolean;
  folderMap: Map<string, Folder>;
  tagMap: Map<string, Tag>;
  selectedSet: Set<string>;
  isSelectionMode: boolean;
  vaultBusyIds: Set<string>;
  comiketEnabled: boolean;
  showComiketSentBadge: boolean;
  comiketBusyIds?: Set<string>;
  renderColSentinels: boolean;
  onSelectTweet: (tweetId: string) => void;
  onSelectMedia: (tweetId: string, mediaIndex: number) => void;
  onToggleSelect: (tweetId: string) => void;
  onToggleReviewed?: (item: MergedBookmarkItem) => void;
  onToggleVault: (item: MergedBookmarkItem) => void;
  onSendComiket?: (item: MergedBookmarkItem) => void;
  onDownloadTweet: (item: MergedBookmarkItem) => void;
  onSetStatus: (
    item: MergedBookmarkItem,
    status: AccountBookmark['status'],
  ) => void;
}) {
  const columns = useMemo(() => {
    const cols: Array<typeof group.items> = Array.from(
      { length: columnCount },
      () => [],
    );
    const heights = new Array<number>(columnCount).fill(0);

    for (const item of group.items) {
      let shortestIdx = 0;
      for (let i = 1; i < columnCount; i += 1) {
        if (heights[i] < heights[shortestIdx]) {
          shortestIdx = i;
        }
      }
      cols[shortestIdx].push(item);
      heights[shortestIdx] += estimateItemHeight(
        item,
        colPixelWidth,
        imageGalleryMode,
      );
    }
    return cols;
  }, [group.items, columnCount, colPixelWidth, imageGalleryMode]);

  return (
    <div
      className={`grid items-start ${imageGalleryMode ? 'gap-3' : 'gap-4'}`}
      style={{
        gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))`,
      }}
    >
      {columns.map((colItems, colIdx) => (
        <div
          key={`${group.key}_col_${colIdx}`}
          className={`flex flex-col ${imageGalleryMode ? 'gap-3' : 'gap-4'}`}
        >
          {colItems.map((item) => (
            <BookmarkCard
              key={item.tweet.id}
              item={item}
              layoutMode="masonry"
              imageGalleryMode={imageGalleryMode}
              showAccountCountBadge={showAccountCountBadge}
              showSelectCheckboxOnHover={showCardSelectCheckboxOnHover}
              cardBadgeDisplayMode={cardBadgeDisplayMode}
              cardAlwaysShowMeta={cardAlwaysShowMeta}
              cardHoverActions={cardHoverActions}
              cardHoverVideoSound={cardHoverVideoSound}
              cardAlwaysShowVaultBadge={cardAlwaysShowVaultBadge}
              folderMap={folderMap}
              tagMap={tagMap}
              isSelected={selectedSet.has(item.tweet.id)}
              isSelectionMode={isSelectionMode}
              isVaultBusy={vaultBusyIds.has(item.tweet.id)}
              comiketEnabled={comiketEnabled}
              showComiketSentBadge={showComiketSentBadge}
              isComiketBusy={Boolean(comiketBusyIds?.has(item.tweet.id))}
              onSelect={onSelectTweet}
              onSelectMedia={onSelectMedia}
              onToggleSelect={onToggleSelect}
              onToggleReviewed={onToggleReviewed}
              onToggleVault={onToggleVault}
              onSendComiket={onSendComiket}
              onDownloadTweet={onDownloadTweet}
              onSetStatus={onSetStatus}
            />
          ))}
          {renderColSentinels && (
            <div data-masonry-col-end="true" className="h-px w-full" />
          )}
        </div>
      ))}
    </div>
  );
}
