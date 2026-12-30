import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  Bookmark,
  Filter,
  Folder as FolderIcon,
  Image as ImageIcon,
  ImageOff,
  Lock,
  Play,
  RotateCcw,
  StickyNote,
  Users,
  X,
} from 'lucide-react';
import {
  getQuotedVaultMediaKey,
  toQuotedVaultMediaIndex,
} from '../../background/mediaDownloader';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock';
import { hasAnyOpenPopover } from '../utils/modalStack';
import { useThumbnailUrl } from '../hooks/useThumbnailUrl';
import {
  aggregateAuthors,
  type AuthorSortBy,
  type AuthorSummary,
} from '../utils/authorsNotesSelectors';
import { groupBookmarksByMonth } from '../utils/bookmarkSelectors';
import type { ImageGalleryMode } from './BookmarkCard';
import { MasonryGrid } from './MasonryGrid';
import { OrgSearchInput } from './OrgSearchInput';
import { Tooltip } from './Tooltip';
import type {
  AccountBookmark,
  AppSettings,
  Folder,
  LayoutMode,
  MergedBookmarkItem,
  SortBy,
  Tag,
} from '../../types';

interface AuthorsViewProps {
  items: MergedBookmarkItem[];
  hasAnyScopedBookmarks: boolean;
  layoutMode: LayoutMode;
  imageGalleryMode: ImageGalleryMode;
  settings: AppSettings;
  showAccountCountBadge: boolean;
  sortBy: SortBy;
  folderMap: Map<string, Folder>;
  tagMap: Map<string, Tag>;
  selectedTweetIds: string[];
  vaultBusyIds: Set<string>;
  comiketBusyIds?: Set<string>;
  headerOffsetPx?: number;
  hasOpenChildModal?: boolean;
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
  onFilterAuthorInBookmarks: (handle: string) => void;
  onResetFilters: () => void;
}

const INITIAL_AUTHOR_COUNT = 60;
const AUTHOR_BATCH_SIZE = 60;
const INITIAL_DRILLDOWN_COUNT = 60;
const DRILLDOWN_BATCH_SIZE = 60;

const AUTHOR_SORT_OPTIONS: Array<{ value: AuthorSortBy; label: string }> = [
  { value: 'count_desc', label: 'ブックマーク数が多い順' },
  { value: 'latest_bookmarked', label: '最近のブックマーク順' },
  { value: 'latest_tweet', label: '最新の投稿順' },
  { value: 'name_asc', label: '名前順（あ〜Z）' },
];

const AuthorAvatar = memo(function AuthorAvatar({
  avatarUrl,
  name,
  handle,
  sizeClass = 'h-11 w-11',
}: {
  avatarUrl: string;
  name: string;
  handle: string;
  sizeClass?: string;
}) {
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [avatarUrl]);

  const initial = (name || handle || '?').trim().slice(0, 1).toUpperCase();

  if (!avatarUrl || imgError) {
    return (
      <div
        className={`${sizeClass} flex shrink-0 items-center justify-center rounded-full border border-[#26262C] bg-[#1A1A20] text-sm font-bold text-[#93C5FD]`}
      >
        {initial}
      </div>
    );
  }

  return (
    <img
      src={avatarUrl}
      alt={name || handle}
      loading="lazy"
      decoding="async"
      onError={() => setImgError(true)}
      className={`${sizeClass} shrink-0 rounded-full border border-[#26262C] bg-[#0A0A0C] object-cover`}
    />
  );
});

const AuthorMiniThumb = memo(function AuthorMiniThumb({
  item,
  onSelectMedia,
}: {
  item: MergedBookmarkItem;
  onSelectMedia: (tweetId: string, mediaIndex: number) => void;
}) {
  const primaryMedia = item.tweet.media[0];
  const quotedMedia = item.tweet.quotedPost?.media?.[0];
  const targetMedia = primaryMedia ?? quotedMedia;
  const thumbOwnerId =
    !primaryMedia && item.tweet.quotedPost
      ? item.tweet.quotedPost.id
      : item.tweet.id;
  const vaultKey =
    !primaryMedia && item.tweet.quotedPost
      ? getQuotedVaultMediaKey(item.tweet.id, targetMedia?.index ?? 0)
      : `${item.tweet.id}_${targetMedia?.index ?? 0}`;

  const { src } = useThumbnailUrl(
    thumbOwnerId,
    targetMedia?.index ?? 0,
    targetMedia?.thumbnailUrl || targetMedia?.url || '',
    targetMedia
      ? {
          vaultKey,
          mediaType: targetMedia.type,
        }
      : undefined,
  );
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [src]);

  if (!targetMedia) {
    return (
      <div className="flex aspect-square items-center justify-center rounded-lg border border-[#26262C] bg-[#0A0A0C] p-1.5 text-center text-[10px] leading-tight text-[#8E8E98]">
        <span className="line-clamp-3">{item.tweet.text || 'テキストのみ'}</span>
      </div>
    );
  }

  const isVideo =
    targetMedia.type === 'video' || targetMedia.type === 'animated_gif';
  const mediaIndex = primaryMedia ? 0 : toQuotedVaultMediaIndex(0);

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onSelectMedia(item.tweet.id, mediaIndex);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.stopPropagation();
        }
      }}
      aria-label="メディアを拡大表示"
      className="group/thumb relative aspect-square w-full cursor-zoom-in overflow-hidden rounded-lg border border-[#26262C] bg-[#0A0A0C] transition hover:border-[#3B82F6]/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#3B82F6]"
    >
      {!src || imgError ? (
        <div className="flex h-full w-full items-center justify-center bg-[#141418] text-[#8E8E98]/70">
          <ImageOff className="h-4 w-4" />
        </div>
      ) : (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setImgError(true)}
          className="h-full w-full object-cover transition-transform duration-200 group-hover/thumb:scale-105"
        />
      )}
      {isVideo && (
        <span className="absolute right-1 bottom-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/75 text-white">
          <Play className="h-2.5 w-2.5 fill-current" />
        </span>
      )}
    </button>
  );
});

const AuthorCard = memo(function AuthorCard({
  author,
  folderMap,
  tagMap,
  onSelectAuthor,
  onSelectMedia,
  onFilterAuthorInBookmarks,
}: {
  author: AuthorSummary;
  folderMap: Map<string, Folder>;
  tagMap: Map<string, Tag>;
  onSelectAuthor: (key: string) => void;
  onSelectMedia: (tweetId: string, mediaIndex: number) => void;
  onFilterAuthorInBookmarks: (handle: string) => void;
}) {
  const topFolders = author.topFolderIds
    .map((id) => folderMap.get(id))
    .filter((f): f is Folder => Boolean(f));
  const topTags = author.topTagIds
    .map((id) => tagMap.get(id))
    .filter((t): t is Tag => Boolean(t));

  const orgPills: Array<{
    key: string;
    label: string;
    color: string;
    kind: 'folder' | 'tag';
  }> = [
    ...topFolders.map((f) => ({
      key: `f:${f.id}`,
      label: f.name,
      color: f.color,
      kind: 'folder' as const,
    })),
    ...topTags.map((t) => ({
      key: `t:${t.id}`,
      label: `#${t.name}`,
      color: t.color,
      kind: 'tag' as const,
    })),
  ].slice(0, 4);

  const hasPreviewMedia = author.previewItems.some(
    (item) =>
      item.tweet.media.length > 0 ||
      (item.tweet.quotedPost?.media?.length ?? 0) > 0,
  );

  const profileUrl = author.handle
    ? `https://x.com/${author.handle}`
    : null;

  const displayName =
    author.name || (author.handle ? `@${author.handle}` : '不明な投稿者');
  const displayHandle = author.handle
    ? `@${author.handle}`
    : author.id || 'ID不明';

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onSelectAuthor(author.key)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelectAuthor(author.key);
        }
      }}
      className="group flex h-full cursor-pointer flex-col gap-3 rounded-2xl border border-[#26262C] bg-[#141418] p-4 text-left transition hover:border-[#3B82F6]/60 hover:bg-[#1A1A20] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#3B82F6]"
    >
      {/* ヘッダー */}
      <div className="flex items-start justify-between gap-2.5">
        <div className="flex min-w-0 items-center gap-3">
          {profileUrl ? (
            <a
              href={profileUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              aria-label={`${displayName} のXプロフィールを開く`}
              className="shrink-0 rounded-full transition hover:opacity-85"
            >
              <AuthorAvatar
                avatarUrl={author.avatarUrl}
                name={author.name}
                handle={author.handle}
              />
            </a>
          ) : (
            <AuthorAvatar
              avatarUrl={author.avatarUrl}
              name={author.name}
              handle={author.handle}
            />
          )}
          <div className="min-w-0">
            {profileUrl ? (
              <a
                href={profileUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="block truncate text-sm font-semibold text-[#F4F4F6] transition hover:text-[#93C5FD] hover:underline"
              >
                {displayName}
              </a>
            ) : (
              <div className="truncate text-sm font-semibold text-[#F4F4F6] group-hover:text-white">
                {displayName}
              </div>
            )}
            <div className="flex items-center gap-1.5 text-xs text-[#8E8E98]">
              {profileUrl ? (
                <a
                  href={profileUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="truncate transition hover:text-[#93C5FD] hover:underline"
                >
                  {displayHandle}
                </a>
              ) : (
                <span className="truncate">{displayHandle}</span>
              )}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 flex-col items-end gap-1">
          <div className="flex items-center gap-1.5">
            <span className="inline-flex items-center gap-1 rounded-full border border-[#3B82F6]/40 bg-[#3B82F6]/15 px-2.5 py-0.5 text-xs font-semibold text-[#93C5FD] tabular-nums">
              <Bookmark className="h-3 w-3" />
              {author.bookmarkCount}
            </span>
            {author.handle && (
              <Tooltip
                label={`ブックマーク一覧で @${author.handle} に絞り込む`}
                position="bottom"
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onFilterAuthorInBookmarks(author.handle);
                  }}
                  aria-label="ブックマーク一覧で絞り込む"
                  className="inline-flex h-6 w-6 items-center justify-center rounded-lg border border-[#26262C] bg-[#0A0A0C] text-[#93C5FD] transition hover:border-[#3B82F6]/60 hover:bg-[#3B82F6]/15"
                >
                  <Filter className="h-3 w-3" />
                </button>
              </Tooltip>
            )}
          </div>

          <div className="flex items-center gap-2 text-[11px] text-[#8E8E98]">
            <Tooltip
              label={`メディア付きポスト ${author.mediaTweetCount}件`}
              position="bottom"
            >
              <span className="inline-flex items-center gap-1 tabular-nums">
                <ImageIcon className="h-3 w-3 shrink-0" />
                {author.mediaTweetCount}
              </span>
            </Tooltip>
            {author.vaultedTweetCount > 0 && (
              <Tooltip
                label={`Vault保存済 ${author.vaultedTweetCount}件`}
                position="bottom"
              >
                <span className="inline-flex items-center gap-1 text-[#10B981] tabular-nums">
                  <Lock className="h-3 w-3 shrink-0" />
                  {author.vaultedTweetCount}
                </span>
              </Tooltip>
            )}
            {author.noteCount > 0 && (
              <Tooltip
                label={`メモ付き ${author.noteCount}件`}
                position="bottom"
              >
                <span className="inline-flex items-center gap-1 text-[#F4F4F6] tabular-nums">
                  <StickyNote className="h-3 w-3 shrink-0 text-[#3B82F6]" />
                  {author.noteCount}
                </span>
              </Tooltip>
            )}
          </div>
        </div>
      </div>

      {/* 上位フォルダ・タグ（有無にかかわらず高さを確保して画像位置を揃える） */}
      <div className="flex min-h-[24px] flex-1 flex-wrap content-start gap-1">
        {orgPills.map((pill) => (
          <span
            key={pill.key}
            className="inline-flex max-w-[140px] items-center gap-1 rounded-md border border-[#26262C] bg-[#0A0A0C] px-1.5 py-0.5 text-[10px] text-[#F4F4F6]"
          >
            {pill.kind === 'folder' ? (
              <FolderIcon
                className="h-2.5 w-2.5 shrink-0"
                style={{ color: pill.color }}
              />
            ) : (
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: pill.color }}
              />
            )}
            <span className="truncate">{pill.label}</span>
          </span>
        ))}
      </div>

      {/* プレビュー（底面揃え） */}
      <div className="mt-auto">
        {hasPreviewMedia ? (
          <div className="grid grid-cols-4 gap-1.5">
            {author.previewItems.map((item) => (
              <AuthorMiniThumb
                key={item.tweet.id}
                item={item}
                onSelectMedia={onSelectMedia}
              />
            ))}
          </div>
        ) : (
          <div className="flex aspect-[4/1] min-h-[64px] items-center rounded-xl border border-[#26262C]/80 bg-[#0A0A0C]/70 p-2.5 text-xs leading-relaxed text-[#8E8E98]">
            <p className="line-clamp-2">
              {author.items[0]?.tweet.text || '本文なし'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
});

export function AuthorsView({
  items,
  hasAnyScopedBookmarks,
  layoutMode,
  imageGalleryMode,
  settings,
  showAccountCountBadge,
  sortBy,
  folderMap,
  tagMap,
  selectedTweetIds,
  vaultBusyIds,
  comiketBusyIds,
  headerOffsetPx = 0,
  hasOpenChildModal = false,
  onSelectTweet,
  onSelectMedia,
  onToggleSelect,
  onToggleReviewed,
  onToggleVault,
  onSendComiket,
  onDownloadTweet,
  onSetStatus,
  onFilterAuthorInBookmarks,
  onResetFilters,
}: AuthorsViewProps) {
  const [authorQuery, setAuthorQuery] = useState('');
  const deferredAuthorQuery = useDeferredValue(authorQuery);
  const [authorSortBy, setAuthorSortBy] = useState<AuthorSortBy>('count_desc');
  const [selectedAuthorKey, setSelectedAuthorKey] = useState<string | null>(
    null,
  );
  const [visibleAuthorCount, setVisibleAuthorCount] =
    useState(INITIAL_AUTHOR_COUNT);
  const [drilldownVisibleCount, setDrilldownVisibleCount] = useState(
    INITIAL_DRILLDOWN_COUNT,
  );
  const [modalScrollEl, setModalScrollEl] = useState<HTMLDivElement | null>(
    null,
  );
  const [modalHeaderEl, setModalHeaderEl] = useState<HTMLDivElement | null>(
    null,
  );
  const [modalHeaderHeight, setModalHeaderHeight] = useState(68);
  const [modalPanelEl, setModalPanelEl] = useState<HTMLDivElement | null>(null);
  const [modalPanelHeight, setModalPanelHeight] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(() =>
    typeof window !== 'undefined' ? window.innerHeight : 900,
  );
  const authorSentinelRef = useRef<HTMLDivElement | null>(null);
  const lastLoadedAuthorCountRef = useRef<number>(-1);

  const authors = useMemo(
    () =>
      aggregateAuthors(items, {
        query: deferredAuthorQuery,
        sortBy: authorSortBy,
      }),
    [items, deferredAuthorQuery, authorSortBy],
  );

  useEffect(() => {
    setVisibleAuthorCount(INITIAL_AUTHOR_COUNT);
    lastLoadedAuthorCountRef.current = -1;
  }, [deferredAuthorQuery, authorSortBy]);

  useEffect(() => {
    setDrilldownVisibleCount(INITIAL_DRILLDOWN_COUNT);
    if (modalScrollEl) {
      modalScrollEl.scrollTop = 0;
    }
  }, [selectedAuthorKey, modalScrollEl]);

  useEffect(() => {
    if (
      selectedAuthorKey &&
      !authors.some((a) => a.key === selectedAuthorKey)
    ) {
      setSelectedAuthorKey(null);
    }
  }, [authors, selectedAuthorKey]);

  const handleOpenAuthor = useCallback((key: string) => {
    setSelectedAuthorKey(key);
  }, []);

  const handleCloseAuthorModal = useCallback(() => {
    setSelectedAuthorKey(null);
  }, []);

  const selectedAuthor = useMemo(
    () =>
      selectedAuthorKey
        ? authors.find((a) => a.key === selectedAuthorKey) ?? null
        : null,
    [authors, selectedAuthorKey],
  );

  useBodyScrollLock(Boolean(selectedAuthor));

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setViewportHeight(window.innerHeight);
    onResize();
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!modalHeaderEl) return;
    const measure = () => {
      const h = modalHeaderEl.offsetHeight;
      if (h > 0) setModalHeaderHeight(h);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(modalHeaderEl);
    return () => observer.disconnect();
  }, [modalHeaderEl]);

  useEffect(() => {
    if (!modalPanelEl) return;
    const measure = () => {
      const h = modalPanelEl.offsetHeight;
      if (h > 0) setModalPanelHeight(h);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(modalPanelEl);
    return () => observer.disconnect();
  }, [modalPanelEl]);

  useEffect(() => {
    if (!selectedAuthor || hasOpenChildModal) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape' && !hasAnyOpenPopover()) {
        if (
          typeof document !== 'undefined' &&
          document.querySelector('[aria-modal="true"][data-tutorial-root="true"]') !==
            null
        ) {
          return;
        }
        (document.activeElement as HTMLElement | null)?.blur();
        handleCloseAuthorModal();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedAuthor, hasOpenChildModal, handleCloseAuthorModal]);

  const visibleAuthors = useMemo(
    () => authors.slice(0, visibleAuthorCount),
    [authors, visibleAuthorCount],
  );
  const hasMoreAuthors = visibleAuthors.length < authors.length;

  const loadMoreAuthors = useCallback(() => {
    if (!hasMoreAuthors) return;
    if (lastLoadedAuthorCountRef.current === visibleAuthors.length) return;
    lastLoadedAuthorCountRef.current = visibleAuthors.length;
    setVisibleAuthorCount((prev) => prev + AUTHOR_BATCH_SIZE);
  }, [hasMoreAuthors, visibleAuthors.length]);

  useEffect(() => {
    if (selectedAuthorKey !== null || !hasMoreAuthors) return;
    const sentinel = authorSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          loadMoreAuthors();
        }
      },
      { rootMargin: '1200px 0px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [selectedAuthorKey, hasMoreAuthors, loadMoreAuthors, visibleAuthors.length]);

  const drilldownVisibleItems = useMemo(() => {
    if (!selectedAuthor) return [];
    return selectedAuthor.items.slice(0, drilldownVisibleCount);
  }, [selectedAuthor, drilldownVisibleCount]);

  const drilldownGroups = useMemo(() => {
    if (drilldownVisibleItems.length === 0) return [];
    if (!settings.showMonthHeaders) {
      return [{ key: 'all', label: '', items: drilldownVisibleItems }];
    }
    return groupBookmarksByMonth(drilldownVisibleItems, sortBy);
  }, [drilldownVisibleItems, settings.showMonthHeaders, sortBy]);

  const hasMoreDrilldown = selectedAuthor
    ? drilldownVisibleCount < selectedAuthor.items.length
    : false;
  const remainingDrilldown = selectedAuthor
    ? Math.max(0, selectedAuthor.items.length - drilldownVisibleItems.length)
    : 0;
  const selectedAuthorProfileUrl = selectedAuthor?.handle
    ? `https://x.com/${selectedAuthor.handle}`
    : null;

  return (
    <div className="space-y-5">
      {/* ツールバー */}
      <div className="flex flex-col gap-3 rounded-2xl border border-[#26262C] bg-[#141418] p-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2 text-xs text-[#8E8E98]">
          <Users className="h-4 w-4 text-[#3B82F6]" />
          <span className="font-semibold text-[#F4F4F6] tabular-nums">
            {authors.length}人
          </span>
          <span>の投稿者（対象ポスト {items.length}件）</span>
        </div>

        <div className="flex flex-1 flex-wrap items-center justify-end gap-2 sm:max-w-xl">
          <OrgSearchInput
            value={authorQuery}
            onChange={setAuthorQuery}
            placeholder="投稿者名・@handle で検索..."
          />
          <select
            aria-label="投稿者の並び替え"
            value={authorSortBy}
            onChange={(e) => setAuthorSortBy(e.target.value as AuthorSortBy)}
            className="rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1.5 text-xs text-[#F4F4F6] outline-none transition hover:border-[#3B82F6]/50 focus:border-[#3B82F6]"
          >
            {AUTHOR_SORT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {authors.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-[#26262C] bg-[#141418] px-6 py-16 text-center">
          <Users className="h-9 w-9 text-[#8E8E98]" />
          <h3 className="mt-3 text-sm font-semibold text-[#F4F4F6]">
            {hasAnyScopedBookmarks
              ? '条件に一致する投稿者がいません'
              : '表示できる投稿者がまだありません'}
          </h3>
          <p className="mt-1.5 max-w-md text-xs text-[#8E8E98]">
            {authorQuery
              ? '投稿者検索キーワードや現在のフィルタ条件を変更してみてください。'
              : 'X でブックマークを同期するか、現在のフィルタ条件をリセットしてください。'}
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {authorQuery && (
              <button
                type="button"
                onClick={() => setAuthorQuery('')}
                className="rounded-lg border border-[#26262C] bg-[#0A0A0C] px-3.5 py-1.5 text-xs font-medium text-[#F4F4F6] transition hover:border-[#3B82F6]/60"
              >
                投稿者検索をクリア
              </button>
            )}
            {hasAnyScopedBookmarks && (
              <button
                type="button"
                onClick={onResetFilters}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#3B82F6] px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-[#2563EB]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                フィルタをリセット
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {visibleAuthors.map((author) => (
              <AuthorCard
                key={author.key}
                author={author}
                folderMap={folderMap}
                tagMap={tagMap}
                onSelectAuthor={handleOpenAuthor}
                onSelectMedia={onSelectMedia}
                onFilterAuthorInBookmarks={onFilterAuthorInBookmarks}
              />
            ))}
          </div>

          {hasMoreAuthors && (
            <div
              ref={authorSentinelRef}
              className="flex flex-col items-center justify-center gap-2 pt-2"
            >
              <button
                type="button"
                onClick={loadMoreAuthors}
                className="rounded-xl border border-[#26262C] bg-[#141418] px-5 py-2 text-xs font-medium text-[#8E8E98] transition hover:border-[#3B82F6]/60 hover:bg-[#1A1A20] hover:text-[#F4F4F6]"
              >
                さらに表示（残り {authors.length - visibleAuthors.length}人）
              </button>
            </div>
          )}
        </>
      )}

      {selectedAuthor &&
        typeof document !== 'undefined' &&
        (() => {
          const minTop = Math.max(headerOffsetPx + 12, 16);
          const bottomMargin = 20;
          const modalMaxHeight = Math.max(
            240,
            viewportHeight - minTop - bottomMargin,
          );
          const effectivePanelHeight =
            modalPanelHeight > 0
              ? Math.min(modalPanelHeight, modalMaxHeight)
              : modalMaxHeight;
          const idealTop =
            viewportHeight / 2 - (effectivePanelHeight + modalHeaderHeight) / 2;
          const maxAllowedTop = Math.max(
            minTop,
            viewportHeight - bottomMargin - effectivePanelHeight,
          );
          const modalTop = Math.round(
            Math.max(minTop, Math.min(idealTop, maxAllowedTop)),
          );

          return createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`${selectedAuthor.name || `@${selectedAuthor.handle}`} の投稿一覧`}
              onClick={(e) => {
                if (e.target === e.currentTarget) {
                  handleCloseAuthorModal();
                }
              }}
              style={{ paddingTop: modalTop, paddingBottom: bottomMargin }}
              className="fixed inset-0 z-[35] flex items-start justify-center bg-black/75 px-3 backdrop-blur-sm sm:px-6"
            >
              <div
                ref={setModalPanelEl}
                style={{
                  maxHeight: `${modalMaxHeight}px`,
                }}
                className="flex w-full max-w-[1440px] flex-col overflow-hidden rounded-2xl border border-[#26262C] bg-[#0F0F13] shadow-2xl"
              >
            {/* モーダルヘッダー */}
            <div
              ref={setModalHeaderEl}
              className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[#26262C] bg-[#141418] px-5 py-3.5"
            >
              <div className="flex min-w-0 items-center gap-3">
                {selectedAuthorProfileUrl ? (
                  <a
                    href={selectedAuthorProfileUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`${selectedAuthor.name || `@${selectedAuthor.handle}`} のXプロフィールを開く`}
                    className="shrink-0 rounded-full transition hover:opacity-85"
                  >
                    <AuthorAvatar
                      avatarUrl={selectedAuthor.avatarUrl}
                      name={selectedAuthor.name}
                      handle={selectedAuthor.handle}
                      sizeClass="h-10 w-10"
                    />
                  </a>
                ) : (
                  <AuthorAvatar
                    avatarUrl={selectedAuthor.avatarUrl}
                    name={selectedAuthor.name}
                    handle={selectedAuthor.handle}
                    sizeClass="h-10 w-10"
                  />
                )}

                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    {selectedAuthorProfileUrl ? (
                      <a
                        href={selectedAuthorProfileUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="truncate text-sm font-bold text-[#F4F4F6] transition hover:text-[#93C5FD] hover:underline"
                      >
                        {selectedAuthor.name || `@${selectedAuthor.handle}`}
                      </a>
                    ) : (
                      <h2 className="truncate text-sm font-bold text-[#F4F4F6]">
                        {selectedAuthor.name || `@${selectedAuthor.handle}`}
                      </h2>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5 text-xs text-[#8E8E98]">
                    {selectedAuthor.handle &&
                      (selectedAuthorProfileUrl ? (
                        <a
                          href={selectedAuthorProfileUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="transition hover:text-[#93C5FD] hover:underline"
                        >
                          @{selectedAuthor.handle}
                        </a>
                      ) : (
                        <span>@{selectedAuthor.handle}</span>
                      ))}
                    <span className="tabular-nums">
                      {selectedAuthor.bookmarkCount}件
                    </span>
                    <span className="tabular-nums">
                      メディア {selectedAuthor.mediaTweetCount}
                    </span>
                    {selectedAuthor.vaultedTweetCount > 0 && (
                      <span className="text-[#10B981] tabular-nums">
                        Vault {selectedAuthor.vaultedTweetCount}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {selectedAuthor.handle && (
                  <button
                    type="button"
                    onClick={() => {
                      handleCloseAuthorModal();
                      onFilterAuthorInBookmarks(selectedAuthor.handle);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#3B82F6]/50 bg-[#3B82F6]/15 px-3 py-2 text-xs font-medium text-[#93C5FD] transition hover:bg-[#3B82F6]/25"
                  >
                    <Filter className="h-3.5 w-3.5" />
                    ブックマーク一覧で @{selectedAuthor.handle} 検索
                  </button>
                )}

                <Tooltip label="閉じる (Esc)" position="bottom">
                  <button
                    type="button"
                    onClick={handleCloseAuthorModal}
                    aria-label="投稿者詳細モーダルを閉じる"
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#26262C] bg-[#0A0A0C] text-[#8E8E98] transition hover:border-[#3B82F6]/60 hover:bg-[#1A1A20] hover:text-[#F4F4F6]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </Tooltip>
              </div>
            </div>

            {/* モーダルボディ（横長スクロールエリア） */}
            <div
              ref={setModalScrollEl}
              className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6"
            >
              <MasonryGrid
                groups={drilldownGroups}
                layoutMode={layoutMode}
                imageGalleryMode={imageGalleryMode}
                showMonthHeaders={settings.showMonthHeaders}
                columnWidth={settings.columnWidth}
                columnCountSetting={settings.columnCount}
                showAccountCountBadge={showAccountCountBadge}
                showCardSelectCheckboxOnHover={
                  settings.showCardSelectCheckboxOnHover
                }
                cardBadgeDisplayMode={settings.cardBadgeDisplayMode}
                cardAlwaysShowMeta={settings.cardAlwaysShowMeta}
                cardHoverActions={settings.cardHoverActions}
                cardHoverVideoSound={settings.cardHoverVideoSound}
                cardAlwaysShowVaultBadge={settings.cardAlwaysShowVaultBadge}
                folderMap={folderMap}
                tagMap={tagMap}
                selectedTweetIds={selectedTweetIds}
                vaultBusyIds={vaultBusyIds}
                comiketEnabled={settings.comiketIntegration.enabled}
                showComiketSentBadge={
                  settings.comiketIntegration.showSentBadgeOnCard
                }
                comiketBusyIds={comiketBusyIds}
                scrollRoot={modalScrollEl}
                hasMore={hasMoreDrilldown}
                remainingCount={remainingDrilldown}
                onLoadMore={() =>
                  setDrilldownVisibleCount(
                    (prev) => prev + DRILLDOWN_BATCH_SIZE,
                  )
                }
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
            </div>
          </div>,
            document.body,
          );
        })()}
    </div>
  );
}
