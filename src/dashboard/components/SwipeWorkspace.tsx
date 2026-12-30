import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

function emitTutorialAction(action: 'swipe_card' | 'swipe_org') {
  window.dispatchEvent(
    new CustomEvent('markvault:tutorial-action', { detail: { action } }),
  );
}
import {
  animate,
  motion,
  useMotionValue,
  useTransform,
  type PanInfo,
} from 'framer-motion';
import {
  AlertTriangle,
  Archive,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleDashed,
  ExternalLink,
  EyeOff,
  Folder as FolderIcon,
  ImageOff,
  Lock,
  Plus,
  RotateCcw,
  Settings,
  Shuffle,
  SkipForward,
  Sparkles,
  Tag as TagIcon,
  Ticket,
  Undo2,
  X,
} from 'lucide-react';
import { db, toggleBookmarkReviewed } from '../../db/dexie';
import { readVaultFile } from '../../db/opfsVault';
import {
  addFoldersToBookmarks,
  addTagsToBookmarks,
  createFolder,
  createTag,
  matchesAccountScope,
  PRESET_COLORS,
  reorderFolders,
  restoreBookmarksSnapshot,
  setBookmarkTags,
  toggleBookmarkFolder,
  updateBookmarkStatus,
} from '../../db/organization';
import { saveAppSettings } from '../../db/settings';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock';
import { prefetchThumbnails, useThumbnailUrl } from '../hooks/useThumbnailUrl';
import {
  useDashboardStore,
  type SwipeQueueSource,
} from '../store/useDashboardStore';
import {
  groupTagsByFolder,
  sortFolders,
  sortTags,
  TAG_SORT_OPTIONS,
} from '../utils/orgSort';
import { matchesOrgQuery } from '../utils/orgSearch';
import { computeOrgRecommendations } from '../utils/orgRecommendations';
import { useAiOrgRecommendations } from '../hooks/useAiOrgRecommendations';
import { useSemanticMatches } from '../hooks/useSemanticMatches';
import { SmartRecommendationsStrip } from './SmartRecommendationsStrip';
import {
  hasAnyExternalModal,
  hasAnyOpenPopover,
} from '../utils/modalStack';
import { ColorWheelPicker } from './ColorWheelPicker';
import { OrgSearchInput } from './OrgSearchInput';
import { QuotedMediaPreview } from './QuotedMediaPreview';
import {
  getDefaultSwipeSlotsForAccount,
  swipeActionToValue,
  valueToSwipeAction,
} from './SettingsModal';
import { Tooltip } from './Tooltip';
import {
  SHARED_ACCOUNT_ID,
  type AccountBookmark,
  type AppSettings,
  type Folder,
  type MergedBookmarkItem,
  type SwipeAction,
  type Tag,
  type TagSortMode,
} from '../../types';

interface SwipeWorkspaceProps {
  allScopedItems: MergedBookmarkItem[];
  filteredItems: MergedBookmarkItem[];
  folders: Folder[];
  tags: Tag[];
  folderCounts: Record<string, number>;
  tagCounts: Record<string, number>;
  resolvedAccountId: string | null;
  settings: AppSettings;
  onSettingsChange: (next: AppSettings) => void;
  onNotify: (msg: string) => void;
  onExitToBookmarks: () => void;
}

type SwipeDirection = 'left' | 'right' | 'up' | 'down';

interface UndoEntry {
  cursorBefore: number;
  snapshots: AccountBookmark[];
  skippedTweetId?: string;
  description: string;
}

const LONG_PRESS_MS = 420;
const MOVE_TOLERANCE_PX = 8;

function shuffleIds(ids: string[]): string[] {
  const arr = [...ids];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function stopVideoElement(video: HTMLVideoElement | null): void {
  if (!video) return;
  try {
    video.pause();
    video.muted = true;
    video.removeAttribute('src');
    video.load();
  } catch {
    // ignore media element cleanup errors
  }
}

const SwipeMediaPreview = memo(function SwipeMediaPreview({
  item,
}: {
  item: MergedBookmarkItem;
}) {
  const [mediaIdx, setMediaIdx] = useState(0);
  const [videoSrc, setVideoSrc] = useState<string | null>(null);
  const [videoFailed, setVideoFailed] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  const videoObjUrlRef = useRef<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    setMediaIdx(0);
    setVideoFailed(false);
    setImgFailed(false);
  }, [item.tweet.id]);

  const mediaList = item.tweet.media;
  const currentMedia = mediaList[mediaIdx] ?? mediaList[0] ?? null;
  const isVideo = Boolean(
    currentMedia &&
      (currentMedia.type === 'video' || currentMedia.type === 'animated_gif'),
  );

  const { src: posterSrc } = useThumbnailUrl(
    item.tweet.id,
    currentMedia ? currentMedia.index : 0,
    currentMedia ? currentMedia.thumbnailUrl || currentMedia.url : '',
    currentMedia
      ? {
          vaultKey: `${item.tweet.id}_${currentMedia.index}`,
          mediaType: currentMedia.type,
        }
      : undefined,
  );

  useEffect(() => {
    setImgFailed(false);
  }, [item.tweet.id, mediaIdx, posterSrc]);

  useEffect(() => {
    setVideoFailed(false);
  }, [item.tweet.id, mediaIdx, videoSrc]);

  useEffect(() => {
    let cancelled = false;
    if (videoObjUrlRef.current) {
      URL.revokeObjectURL(videoObjUrlRef.current);
      videoObjUrlRef.current = null;
    }

    if (!currentMedia || !isVideo) {
      setVideoSrc(null);
      return;
    }

    void (async () => {
      const key = `${item.tweet.id}_${currentMedia.index}`;
      const meta = await db.mediaVaultMeta.get(key);
      if (cancelled) return;
      if (meta) {
        const file = await readVaultFile(meta.opfsPath);
        if (cancelled) return;
        if (file) {
          const objUrl = URL.createObjectURL(file);
          videoObjUrlRef.current = objUrl;
          setVideoSrc(objUrl);
          return;
        }
      }
      setVideoSrc(currentMedia.url || currentMedia.thumbnailUrl);
    })();

    return () => {
      cancelled = true;
      stopVideoElement(videoRef.current);
      if (videoObjUrlRef.current) {
        URL.revokeObjectURL(videoObjUrlRef.current);
        videoObjUrlRef.current = null;
      }
    };
  }, [
    item.tweet.id,
    currentMedia?.index,
    currentMedia?.url,
    currentMedia?.thumbnailUrl,
    isVideo,
  ]);

  if (!currentMedia) return null;

  const showVideoPlayer = isVideo && !videoFailed;
  const showImagePlaceholder = !posterSrc || imgFailed;

  return (
    <div className="relative overflow-hidden rounded-xl border border-[#26262C] bg-[#0A0A0C] select-none">
      {showVideoPlayer ? (
        <div onPointerDown={(e) => e.stopPropagation()}>
          <video
            ref={videoRef}
            key={videoSrc ?? currentMedia.url}
            src={videoSrc ?? currentMedia.url}
            poster={posterSrc}
            controls
            playsInline
            autoPlay={currentMedia.type === 'animated_gif'}
            loop={currentMedia.type === 'animated_gif'}
            onError={() => setVideoFailed(true)}
            className="max-h-[54vh] w-full bg-black object-contain"
          />
        </div>
      ) : showImagePlaceholder ? (
        <div className="flex min-h-[200px] flex-col items-center justify-center gap-2 bg-[#141418] px-4 py-12 text-center text-xs text-[#8E8E98]">
          <ImageOff className="h-6 w-6 text-[#8E8E98]/70" />
          <span>元メディア削除済（未キャッシュ）</span>
        </div>
      ) : (
        <div className="relative">
          <img
            src={posterSrc}
            alt=""
            draggable={false}
            onDragStart={(e) => e.preventDefault()}
            onError={() => setImgFailed(true)}
            className="max-h-[54vh] w-full object-contain select-none"
            decoding="async"
          />
          {isVideo && videoFailed && (
            <div className="absolute bottom-3 left-3 inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-black/85 px-2.5 py-1 text-[11px] text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5" />
              元メディア削除済（キャッシュ表示）
            </div>
          )}
        </div>
      )}

      {mediaList.length > 1 && (
        <>
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              setMediaIdx((prev) =>
                prev > 0 ? prev - 1 : mediaList.length - 1,
              );
            }}
            aria-label="前のメディア"
            className="absolute top-1/2 left-2.5 z-20 -translate-y-1/2 rounded-full border border-[#26262C] bg-black/75 p-2 text-white transition hover:border-[#3B82F6]"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              setMediaIdx((prev) =>
                prev < mediaList.length - 1 ? prev + 1 : 0,
              );
            }}
            aria-label="次のメディア"
            className="absolute top-1/2 right-2.5 z-20 -translate-y-1/2 rounded-full border border-[#26262C] bg-black/75 p-2 text-white transition hover:border-[#3B82F6]"
          >
            <ChevronRight className="h-4 w-4" />
          </button>

          <span className="pointer-events-none absolute top-2.5 right-2.5 rounded-full bg-black/75 px-2.5 py-0.5 text-[11px] font-semibold text-white tabular-nums">
            {mediaIdx + 1} / {mediaList.length}
          </span>

          <div className="absolute bottom-2.5 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-black/70 px-2.5 py-1">
            {mediaList.map((_, idx) => (
              <button
                key={idx}
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setMediaIdx(idx);
                }}
                aria-label={`メディア ${idx + 1}`}
                className={`h-2 w-2 rounded-full transition ${
                  idx === mediaIdx
                    ? 'bg-[#3B82F6]'
                    : 'bg-white/40 hover:bg-white/70'
                }`}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
});

function DirectionSlotCard({
  dir,
  label,
  actionLabel,
  actionIcon,
  onClick,
}: {
  dir: SwipeDirection;
  label: string;
  actionLabel: string;
  actionIcon: React.ReactNode;
  onClick: () => void;
}) {
  const Icon =
    dir === 'up'
      ? ArrowUp
      : dir === 'down'
        ? ArrowDown
        : dir === 'left'
          ? ArrowLeft
          : ArrowRight;

  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full flex-col items-start gap-2 rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 p-3 text-left transition hover:border-[#3B82F6] hover:bg-[#1A1A20]"
    >
      <div className="flex w-full items-center justify-between text-[11px] font-semibold text-[#8E8E98]">
        <span className="inline-flex items-center gap-1.5">
          <Icon className="h-3.5 w-3.5 text-[#3B82F6]" />
          {label}
        </span>
        <span className="text-[10px] text-[#3B82F6]">変更</span>
      </div>
      <div className="flex w-full items-center gap-2 rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-2 text-xs font-semibold text-[#F4F4F6]">
        {actionIcon}
        <span className="truncate">{actionLabel}</span>
      </div>
    </button>
  );
}

export function SwipeWorkspace({
  allScopedItems,
  filteredItems,
  folders,
  tags,
  folderCounts,
  tagCounts,
  resolvedAccountId,
  settings,
  onSettingsChange,
  onNotify,
  onExitToBookmarks,
}: SwipeWorkspaceProps) {
  const {
    swipeQueueSource: queueSource,
    setSwipeQueueSource: setQueueSource,
    swipeShuffled: shuffled,
    setSwipeShuffled: setShuffled,
    swipeSkippedTweetIds,
    addSwipeSkippedTweetId,
    removeSwipeSkippedTweetId,
    clearSwipeSkipped,
    swipeQueueKey,
    swipeQueueIds: queueIds,
    swipeCursor: cursor,
    setSwipeQueueState,
    setSwipeCursor: setCursor,
  } = useDashboardStore();

  const [undoStack, setUndoStack] = useState<UndoEntry[]>([]);
  const [subFolderIds, setSubFolderIds] = useState<string[]>([]);
  const [draftTagIds, setDraftTagIds] = useState<string[]>([]);
  const [tagSearch, setTagSearch] = useState('');
  const [newTagColor, setNewTagColor] = useState<string>(PRESET_COLORS[1]);
  const cardAreaRef = useRef<HTMLDivElement | null>(null);

  // フォルダ検索・直接作成
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderColor, setNewFolderColor] = useState<string>(PRESET_COLORS[0]);
  const [folderTileSize, setFolderTileSize] = useState<'sm' | 'md' | 'lg'>(
    () => {
      try {
        const saved = localStorage.getItem('markvault_swipe_folder_tile_size');
        if (saved === 'sm' || saved === 'md' || saved === 'lg') return saved;
      } catch {
        // ignore
      }
      return 'md';
    },
  );
  const handleChangeFolderTileSize = useCallback(
    (next: 'sm' | 'md' | 'lg') => {
      setFolderTileSize(next);
      try {
        localStorage.setItem('markvault_swipe_folder_tile_size', next);
      } catch {
        // ignore
      }
    },
    [],
  );
  const folderTileGridClass =
    folderTileSize === 'lg'
      ? 'grid-cols-2 gap-2.5 sm:grid-cols-3'
      : folderTileSize === 'md'
        ? 'grid-cols-3 gap-2 sm:grid-cols-4 xl:grid-cols-5'
        : 'grid-cols-4 gap-1.5 sm:grid-cols-5 xl:grid-cols-6';
  const folderTileIconClass =
    folderTileSize === 'lg'
      ? 'h-6 w-6 shrink-0'
      : folderTileSize === 'md'
        ? 'h-5 w-5 shrink-0'
        : 'h-4 w-4 shrink-0';
  const folderTileNameClass =
    folderTileSize === 'lg'
      ? 'line-clamp-2 w-full text-xs leading-tight font-medium break-words'
      : folderTileSize === 'md'
        ? 'line-clamp-2 w-full text-[11px] leading-tight font-medium break-words'
        : 'line-clamp-2 w-full text-[10px] leading-tight font-medium break-words';

  // 方向設定モーダル
  const [directionModalOpen, setDirectionModalOpen] = useState(false);
  useBodyScrollLock(directionModalOpen);
  const [editingDirection, setEditingDirection] =
    useState<SwipeDirection | null>(null);
  const [directDirectionPick, setDirectDirectionPick] = useState(false);
  const [pickerTab, setPickerTab] = useState<'folder' | 'tag'>('folder');

  // フォルダ長押し並び替え
  const [reorderFolderId, setReorderFolderId] = useState<string | null>(null);
  const [draggedFolderId, setDraggedFolderId] = useState<string | null>(null);

  const folderPressTimerRef = useRef<number | null>(null);
  const folderPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const folderPressTriggeredRef = useRef(false);

  const clearFolderLongPress = () => {
    if (folderPressTimerRef.current !== null) {
      window.clearTimeout(folderPressTimerRef.current);
      folderPressTimerRef.current = null;
    }
    folderPressOriginRef.current = null;
  };

  const dirPressTimerRef = useRef<number | null>(null);
  const dirPressTriggeredRef = useRef(false);

  const clearDirLongPress = () => {
    if (dirPressTimerRef.current !== null) {
      window.clearTimeout(dirPressTimerRef.current);
      dirPressTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearDirLongPress();
      clearFolderLongPress();
    };
  }, []);

  const dragX = useMotionValue(0);
  const dragY = useMotionValue(0);
  const dragOpacity = useMotionValue(1);
  const cardRotate = useTransform(dragX, [-240, 0, 240], [-10, 0, 10]);

  const resetDragMotion = useCallback(() => {
    dragX.set(0);
    dragY.set(0);
    dragOpacity.set(1);
  }, [dragX, dragY, dragOpacity]);

  const rightOpacity = useTransform([dragX, dragY], ([x, y]: number[]) =>
    Math.abs(x) >= Math.abs(y) && x > 24 ? Math.min(1, (x - 24) / 90) : 0,
  );
  const leftOpacity = useTransform([dragX, dragY], ([x, y]: number[]) =>
    Math.abs(x) >= Math.abs(y) && x < -24 ? Math.min(1, (-x - 24) / 90) : 0,
  );
  const upOpacity = useTransform([dragX, dragY], ([x, y]: number[]) =>
    Math.abs(y) > Math.abs(x) && y < -24 ? Math.min(1, (-y - 24) / 80) : 0,
  );
  const downOpacity = useTransform([dragX, dragY], ([x, y]: number[]) =>
    Math.abs(y) > Math.abs(x) && y > 24 ? Math.min(1, (y - 24) / 80) : 0,
  );

  const busyRef = useRef(false);

  const itemByTweetId = useMemo(() => {
    const map = new Map<string, MergedBookmarkItem>();
    for (const item of allScopedItems) {
      map.set(item.tweet.id, item);
    }
    for (const item of filteredItems) {
      map.set(item.tweet.id, item);
    }
    return map;
  }, [allScopedItems, filteredItems]);

  const folderMap = useMemo(
    () => new Map(folders.map((f) => [f.id, f])),
    [folders],
  );
  const tagMap = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags]);

  const stopActiveVideos = useCallback(() => {
    const container = cardAreaRef.current;
    if (!container) return;
    container.querySelectorAll('video').forEach((video) => {
      stopVideoElement(video);
    });
  }, []);

  const buildSourceIds = useCallback(
    (overrideSkippedIds?: string[]): string[] => {
      const skippedSet = new Set(overrideSkippedIds ?? swipeSkippedTweetIds);
      let base: MergedBookmarkItem[] = [];
      if (queueSource === 'inbox') {
        base = allScopedItems.filter((i) =>
          settings.reviewedScope === 'shared'
            ? !(i.effectiveReviewed ?? i.bookmarks.some((b) => b.isReviewed))
            : i.bookmarks.some((b) => !b.isReviewed),
        );
      } else if (queueSource === 'unfoldered') {
        base = allScopedItems.filter((i) =>
          i.bookmarks.every((b) => b.folderIds.length === 0),
        );
      } else if (queueSource === 'untagged') {
        base = allScopedItems.filter((i) =>
          i.bookmarks.every((b) => b.tagIds.length === 0),
        );
      } else if (queueSource === 'unclassified') {
        base = allScopedItems.filter((i) =>
          i.bookmarks.some(
            (b) => b.folderIds.length === 0 || b.tagIds.length === 0,
          ),
        );
      } else if (queueSource === 'reviewed') {
        base = allScopedItems.filter((i) =>
          settings.reviewedScope === 'shared'
            ? Boolean(
                i.effectiveReviewed ?? i.bookmarks.every((b) => b.isReviewed),
              )
            : i.bookmarks.every((b) => b.isReviewed),
        );
      } else {
        base = filteredItems;
      }
      const ids = base
        .map((i) => i.tweet.id)
        .filter((id) => !skippedSet.has(id));
      return shuffled ? shuffleIds(ids) : ids;
    },
    [
      queueSource,
      allScopedItems,
      filteredItems,
      shuffled,
      swipeSkippedTweetIds,
      settings.reviewedScope,
    ],
  );

  const desiredQueueKey = `${resolvedAccountId ?? 'all'}|${queueSource}|${shuffled ? '1' : '0'}`;

  const rebuildQueueKeepingSkipped = useCallback(
    (targetKey: string) => {
      const ids = buildSourceIds();
      setSwipeQueueState(targetKey, ids, 0);
      setUndoStack([]);
      setSubFolderIds([]);
      resetDragMotion();
    },
    [buildSourceIds, setSwipeQueueState, resetDragMotion],
  );

  const handleRestartFromBeginning = useCallback(() => {
    stopActiveVideos();
    clearSwipeSkipped();
    const ids = buildSourceIds([]);
    setSwipeQueueState(desiredQueueKey, ids, 0);
    setUndoStack([]);
    setSubFolderIds([]);
    resetDragMotion();
    onNotify('スキップ履歴をリセットして最初から再開します');
  }, [
    stopActiveVideos,
    clearSwipeSkipped,
    buildSourceIds,
    setSwipeQueueState,
    desiredQueueKey,
    resetDragMotion,
    onNotify,
  ]);

  // ソースやシャッフル・アカウント変更時のみキューを再構築（タブ遷移して戻った場合は保持）
  useEffect(() => {
    if (swipeQueueKey !== desiredQueueKey) {
      rebuildQueueKeepingSkipped(desiredQueueKey);
    }
  }, [swipeQueueKey, desiredQueueKey, rebuildQueueKeepingSkipped]);

  // 初回ロード直後にデータが遅れて到着したときの補完
  useEffect(() => {
    if (
      swipeQueueKey === desiredQueueKey &&
      queueIds.length === 0 &&
      allScopedItems.length > 0 &&
      undoStack.length === 0
    ) {
      const ids = buildSourceIds();
      if (ids.length > 0) {
        setSwipeQueueState(desiredQueueKey, ids, 0);
      }
    }
  }, [
    swipeQueueKey,
    desiredQueueKey,
    allScopedItems.length,
    queueIds.length,
    undoStack.length,
    buildSourceIds,
    setSwipeQueueState,
  ]);

  const currentTweetId = queueIds[cursor] ?? null;
  const currentItem = currentTweetId
    ? itemByTweetId.get(currentTweetId) ?? null
    : null;
  const [avatarError, setAvatarError] = useState(false);

  useEffect(() => {
    setAvatarError(false);
  }, [currentItem?.tweet.author.avatarUrl]);

  // 現在カーソル位置のカードが非表示・アーカイブ等で一覧から消えていた場合は次の有効カードへ自動スキップ
  useEffect(() => {
    if (busyRef.current) return;
    if (
      swipeQueueKey === desiredQueueKey &&
      currentTweetId !== null &&
      !itemByTweetId.has(currentTweetId)
    ) {
      let nextIdx = cursor + 1;
      while (nextIdx < queueIds.length && !itemByTweetId.has(queueIds[nextIdx])) {
        nextIdx += 1;
      }
      resetDragMotion();
      setCursor(nextIdx);
    }
  }, [
    swipeQueueKey,
    desiredQueueKey,
    currentTweetId,
    itemByTweetId,
    cursor,
    queueIds,
    resetDragMotion,
    setCursor,
  ]);

  // 次 2カードのサムネイル先読み
  useEffect(() => {
    const prefetchItems: Array<{
      tweetId: string;
      mediaIndex: number;
      fallbackUrl?: string;
    }> = [];
    for (let offset = 1; offset <= 2; offset += 1) {
      const nextId = queueIds[cursor + offset];
      if (!nextId) continue;
      const nextItem = itemByTweetId.get(nextId);
      if (nextItem) {
        for (const m of nextItem.tweet.media.slice(0, 2)) {
          prefetchItems.push({
            tweetId: nextItem.tweet.id,
            mediaIndex: m.index,
            fallbackUrl: m.thumbnailUrl || m.url,
          });
        }
      }
    }
    if (prefetchItems.length > 0) {
      void prefetchThumbnails(prefetchItems);
    }
  }, [cursor, queueIds, itemByTweetId]);

  const targetAccountId =
    resolvedAccountId ??
    currentItem?.primaryBookmark.accountId ??
    allScopedItems[0]?.primaryBookmark.accountId ??
    folders[0]?.accountId ??
    '';

  const accountFolders = useMemo(() => {
    const scopeId = resolvedAccountId ?? (targetAccountId || null);
    const list = folders.filter((f) => matchesAccountScope(f.accountId, scopeId));
    return sortFolders(list, settings.folderSortMode, folderCounts);
  }, [
    folders,
    resolvedAccountId,
    targetAccountId,
    settings.folderSortMode,
    folderCounts,
  ]);

  const accountTags = useMemo(() => {
    const scopeId = resolvedAccountId ?? (targetAccountId || null);
    const list = tags.filter((t) => matchesAccountScope(t.accountId, scopeId));
    return sortTags(list, settings.tagSortMode, tagCounts, accountFolders);
  }, [
    tags,
    resolvedAccountId,
    targetAccountId,
    settings.tagSortMode,
    tagCounts,
    accountFolders,
  ]);

  const handleTagSortModeChange = (nextSort: TagSortMode) => {
    void saveAppSettings({ tagSortMode: nextSort }).then(onSettingsChange);
  };

  const currentBookmarkForAccount = currentItem
    ? currentItem.bookmarks.find((b) => b.accountId === targetAccountId) ??
      currentItem.primaryBookmark
    : null;

  const assignedFolderIdSet = useMemo(
    () => new Set(currentBookmarkForAccount?.folderIds ?? []),
    [currentBookmarkForAccount],
  );

  const trimmedFolderInput = newFolderName.trim();
  const folderQuery = trimmedFolderInput.toLowerCase();
  const trimmedTagInput = tagSearch.trim().replace(/^#+/, '');
  const tagQuery = trimmedTagInput.toLowerCase();

  const { matchingFolders, assignedOtherFolders } = useMemo(() => {
    if (!folderQuery) {
      return { matchingFolders: accountFolders, assignedOtherFolders: [] as Folder[] };
    }
    const assignedSet = new Set([
      ...(currentBookmarkForAccount?.folderIds ?? []),
      ...subFolderIds,
    ]);
    const matching: Folder[] = [];
    const assignedOther: Folder[] = [];
    for (const f of accountFolders) {
      if (matchesOrgQuery(f.name, folderQuery)) {
        matching.push(f);
      } else if (assignedSet.has(f.id)) {
        assignedOther.push(f);
      }
    }
    return { matchingFolders: matching, assignedOtherFolders: assignedOther };
  }, [accountFolders, currentBookmarkForAccount, subFolderIds, folderQuery]);

  const { matchingTags, assignedOtherTags } = useMemo(() => {
    if (!tagQuery) {
      return { matchingTags: accountTags, assignedOtherTags: [] as Tag[] };
    }
    const assignedSet = new Set(draftTagIds);
    const matching: Tag[] = [];
    const assignedOther: Tag[] = [];
    for (const t of accountTags) {
      if (matchesOrgQuery(t.name, tagQuery)) {
        matching.push(t);
      } else if (assignedSet.has(t.id)) {
        assignedOther.push(t);
      }
    }
    return { matchingTags: matching, assignedOtherTags: assignedOther };
  }, [accountTags, draftTagIds, tagQuery]);

  const hasMatchingFolder = !folderQuery || matchingFolders.length > 0;
  const hasMatchingTag = !tagQuery || matchingTags.length > 0;

  const tweetsById = useMemo(() => {
    const map = new Map<string, MergedBookmarkItem['tweet']>();
    for (const it of allScopedItems) {
      map.set(it.tweet.id, it.tweet);
    }
    return map;
  }, [allScopedItems]);

  const activeFolderIdsForRec = useMemo(
    () => Array.from(new Set([...assignedFolderIdSet, ...subFolderIds])),
    [assignedFolderIdSet, subFolderIds],
  );

  const semanticMatches = useSemanticMatches(
    currentItem?.tweet.id,
    Boolean(settings.localEmbedding?.enabled),
  );

  const localRecommendations = useMemo(() => {
    if (!currentItem) {
      return { recommendedFolders: [], recommendedTags: [] };
    }
    const scopedBookmarks = allScopedItems.flatMap((it) =>
      it.bookmarks.filter((b) => b.accountId === targetAccountId),
    );
    return computeOrgRecommendations({
      bookmarks: scopedBookmarks,
      currentFolderIds: activeFolderIdsForRec,
      currentTagIds: draftTagIds,
      folders: accountFolders,
      tags: accountTags,
      targetTweet: currentItem.tweet,
      tweetsById,
      excludeTweetId: currentItem.tweet.id,
      maxFolders: 3,
      maxTags: 5,
      semanticNeighbors: semanticMatches.neighbors,
      semanticFolderScores: semanticMatches.folderScores,
      semanticTagScores: semanticMatches.tagScores,
    });
  }, [
    currentItem,
    activeFolderIdsForRec,
    draftTagIds,
    allScopedItems,
    tweetsById,
    targetAccountId,
    accountFolders,
    accountTags,
    semanticMatches,
  ]);

  const {
    recommendedFolders,
    recommendedTags,
    aiEnabled,
    aiLoading,
    aiApplied,
    runAiSuggest,
  } = useAiOrgRecommendations({
    local: localRecommendations,
    targetTweet: currentItem?.tweet ?? null,
    bookmarks: allScopedItems.map((it) => it.primaryBookmark),
    tweetsById,
    folders: accountFolders,
    tags: accountTags,
    currentFolderIds: activeFolderIdsForRec,
    currentTagIds: draftTagIds,
    aiSettings: settings.aiSuggest,
    semanticNeighbors: semanticMatches.neighbors,
    maxFolders: 3,
    maxTags: 5,
  });

  const handleApplyAllRecommendedTagsInSwipe = useCallback(async () => {
    if (!currentItem || recommendedTags.length === 0) return;
    const toAdd = recommendedTags.map((r) => r.tag.id);
    const targetBms = currentItem.bookmarks;
    await addTagsToBookmarks(
      targetBms.map((b) => ({ accountId: b.accountId, tweetId: b.tweetId })),
      toAdd,
      { reviewedScope: settings.reviewedScope },
    );
    setDraftTagIds((prev) => Array.from(new Set([...prev, ...toAdd])));
    emitTutorialAction('swipe_org');
    onNotify(`おすすめタグ ${toAdd.length}件を適用しました`);
  }, [currentItem, recommendedTags, settings.reviewedScope, onNotify]);

  const handleApplyAllRecommendedFoldersInSwipe = useCallback(async () => {
    if (!currentItem || recommendedFolders.length === 0) return;
    const toAdd = recommendedFolders.map((r) => r.folder.id);
    const targetBms = currentItem.bookmarks;
    await addFoldersToBookmarks(
      targetBms.map((b) => ({ accountId: b.accountId, tweetId: b.tweetId })),
      toAdd,
      { reviewedScope: settings.reviewedScope },
    );
    emitTutorialAction('swipe_org');
    onNotify(`おすすめフォルダ ${toAdd.length}件を適用しました`);
  }, [currentItem, recommendedFolders, settings.reviewedScope, onNotify]);

  const exactFolderMatch = useMemo(
    () =>
      folderQuery
        ? (accountFolders.find((f) => f.name.toLowerCase() === folderQuery) ??
          null)
        : null,
    [accountFolders, folderQuery],
  );

  const exactTagMatch = useMemo(
    () =>
      tagQuery
        ? (accountTags.find((t) => t.name.toLowerCase() === tagQuery) ?? null)
        : null,
    [accountTags, tagQuery],
  );

  const canCreateFolder = Boolean(trimmedFolderInput && !exactFolderMatch);
  const canCreateTag = Boolean(trimmedTagInput && !exactTagMatch);

  useEffect(() => {
    resetDragMotion();
    if (!currentItem) {
      setDraftTagIds([]);
      setSubFolderIds([]);
      return;
    }
    const targetBm =
      currentItem.bookmarks.find((b) => b.accountId === targetAccountId) ??
      currentItem.primaryBookmark;
    setDraftTagIds(targetBm.tagIds);
    setSubFolderIds([]);
  }, [currentItem?.tweet.id, targetAccountId, resetDragMotion]);

  const slots = useMemo(() => {
    const saved = settings.swipeSlotsByAccount[targetAccountId];
    return saved ?? getDefaultSwipeSlotsForAccount(accountFolders);
  }, [settings.swipeSlotsByAccount, targetAccountId, accountFolders]);

  const describeAction = useCallback(
    (action: SwipeAction): string => {
      if (action.type === 'assign_folder') {
        const f = folderMap.get(action.folderId);
        return f ? f.name : 'フォルダ分類';
      }
      if (action.type === 'assign_tag') {
        const t = tagMap.get(action.tagId);
        return t ? `#${t.name}` : 'タグ付与';
      }
      if (action.type === 'mark_reviewed') return '整理済み';
      if (action.type === 'skip') return 'スキップ';
      if (action.type === 'archive') return 'アーカイブ';
      return '非表示';
    },
    [folderMap, tagMap],
  );

  const getActionAccentColor = useCallback(
    (action: SwipeAction): string => {
      if (action.type === 'assign_folder') {
        return folderMap.get(action.folderId)?.color ?? '#3B82F6';
      }
      if (action.type === 'assign_tag') {
        return tagMap.get(action.tagId)?.color ?? '#3B82F6';
      }
      if (action.type === 'mark_reviewed') return '#10B981';
      if (action.type === 'archive') return '#F59E0B';
      if (action.type === 'hide') return '#94A3B8';
      return '#8E8E98';
    },
    [folderMap, tagMap],
  );

  const renderActionIcon = useCallback(
    (action: SwipeAction) => {
      if (action.type === 'assign_folder') {
        const f = folderMap.get(action.folderId);
        return (
          <FolderIcon
            className="h-3.5 w-3.5 shrink-0"
            style={{ color: f?.color ?? '#3B82F6' }}
          />
        );
      }
      if (action.type === 'assign_tag') {
        const t = tagMap.get(action.tagId);
        return (
          <TagIcon
            className="h-3.5 w-3.5 shrink-0"
            style={{ color: t?.color ?? '#3B82F6' }}
          />
        );
      }
      if (action.type === 'mark_reviewed') {
        return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#10B981]" />;
      }
      if (action.type === 'skip') {
        return <SkipForward className="h-3.5 w-3.5 shrink-0 text-[#8E8E98]" />;
      }
      if (action.type === 'archive') {
        return <Archive className="h-3.5 w-3.5 shrink-0 text-amber-400" />;
      }
      return <EyeOff className="h-3.5 w-3.5 shrink-0 text-[#94A3B8]" />;
    },
    [folderMap, tagMap],
  );

  const animateCardOut = useCallback(
    async (direction: SwipeDirection) => {
      const targetX =
        direction === 'right' ? 420 : direction === 'left' ? -420 : 0;
      const targetY =
        direction === 'down' ? 320 : direction === 'up' ? -320 : 0;
      const animPromise = Promise.all([
        animate(dragX, targetX, { duration: 0.16, ease: 'easeOut' }).finished,
        animate(dragY, targetY, { duration: 0.16, ease: 'easeOut' }).finished,
        animate(dragOpacity, 0, { duration: 0.14, ease: 'easeOut' }).finished,
      ]).catch(() => {});
      const fallbackTimer = new Promise<void>((resolve) => {
        window.setTimeout(resolve, 220);
      });
      await Promise.race([animPromise, fallbackTimer]);
    },
    [dragX, dragY, dragOpacity],
  );

  const advanceCard = useCallback(
    (handledTweetId?: string) => {
      let nextIdx = cursor + 1;
      while (nextIdx < queueIds.length) {
        const candidateId = queueIds[nextIdx];
        if (
          candidateId !== handledTweetId &&
          itemByTweetId.has(candidateId)
        ) {
          break;
        }
        nextIdx += 1;
      }
      resetDragMotion();
      setCursor(nextIdx);
    },
    [cursor, queueIds, itemByTweetId, resetDragMotion, setCursor],
  );

  const buildItemSnapshots = useCallback(
    (item: MergedBookmarkItem, targetBm: AccountBookmark): AccountBookmark[] => {
      const list =
        settings.reviewedScope === 'shared' ? item.bookmarks : [targetBm];
      return list.map((b) => ({
        ...b,
        folderIds: [...b.folderIds],
        tagIds: [...b.tagIds],
      }));
    },
    [settings.reviewedScope],
  );

  const assignDirectFolder = useCallback(
    async (folder: Folder) => {
      if (!currentItem || busyRef.current) return;
      stopActiveVideos();
      busyRef.current = true;
      try {
        const targetBm =
          currentItem.bookmarks.find((b) => b.accountId === targetAccountId) ??
          currentItem.primaryBookmark;
        const snapshots = buildItemSnapshots(currentItem, targetBm);

        const allFolderIds = Array.from(
          new Set([folder.id, ...subFolderIds]),
        );
        await addFoldersToBookmarks(
          [{ accountId: targetBm.accountId, tweetId: currentItem.tweet.id }],
          allFolderIds,
          { markReviewed: true, reviewedScope: settings.reviewedScope },
        );

        if (folder.autoVaultMedia && currentItem.tweet.media.length > 0) {
          onNotify(`「${folder.name}」へ分類＆自動Vault保存しました`);
        } else if (
          settings.comiketIntegration.enabled &&
          folder.autoSendToComiket
        ) {
          onNotify(`「${folder.name}」へ分類＆自動コミケ送信しました`);
        }

        setUndoStack((prev) => [
          ...prev,
          {
            cursorBefore: cursor,
            snapshots,
            description: folder.name,
          },
        ]);
        advanceCard(currentItem.tweet.id);
        emitTutorialAction('swipe_org');
      } finally {
        busyRef.current = false;
      }
    },
    [
      currentItem,
      targetAccountId,
      subFolderIds,
      cursor,
      advanceCard,
      onNotify,
      stopActiveVideos,
      buildItemSnapshots,
      settings.reviewedScope,
      settings.comiketIntegration.enabled,
    ],
  );

  const handleRemoveAssignedFolder = useCallback(
    async (folderId: string) => {
      if (!currentItem || busyRef.current) return;
      const targetBm =
        currentItem.bookmarks.find((b) => b.accountId === targetAccountId) ??
        currentItem.primaryBookmark;
      const snapshot = buildItemSnapshots(currentItem, targetBm)[0];
      if (!targetBm.folderIds.includes(folderId)) return;

      await toggleBookmarkFolder(
        targetBm.accountId,
        currentItem.tweet.id,
        folderId,
      );
      setSubFolderIds((prev) => prev.filter((id) => id !== folderId));
      const folderName = folderMap.get(folderId)?.name ?? 'フォルダ';
      if (snapshot) {
        setUndoStack((prev) => [
          ...prev,
          {
            cursorBefore: cursor,
            snapshots: [snapshot],
            description: `フォルダ「${folderName}」を解除`,
          },
        ]);
      }
      emitTutorialAction('swipe_org');
    },
    [currentItem, targetAccountId, buildItemSnapshots, folderMap, cursor],
  );

  const executeDirectBasicAction = useCallback(
    async (actionType: 'skip' | 'mark_reviewed' | 'archive' | 'hide') => {
      if (!currentItem || busyRef.current) return;
      stopActiveVideos();
      busyRef.current = true;
      try {
        const targetBm =
          currentItem.bookmarks.find((b) => b.accountId === targetAccountId) ??
          currentItem.primaryBookmark;
        const snapshots = buildItemSnapshots(currentItem, targetBm);
        let skippedTweetId: string | undefined;

        if (actionType === 'skip') {
          addSwipeSkippedTweetId(currentItem.tweet.id);
          skippedTweetId = currentItem.tweet.id;
        } else if (actionType === 'mark_reviewed') {
          if (subFolderIds.length > 0) {
            await addFoldersToBookmarks(
              [
                {
                  accountId: targetBm.accountId,
                  tweetId: currentItem.tweet.id,
                },
              ],
              subFolderIds,
              { markReviewed: true, reviewedScope: settings.reviewedScope },
            );
          } else {
            await toggleBookmarkReviewed(
              targetBm.accountId,
              currentItem.tweet.id,
              true,
              db,
              { sharedAcrossAccounts: settings.reviewedScope === 'shared' },
            );
          }
        } else if (actionType === 'archive') {
          await updateBookmarkStatus(
            targetBm.accountId,
            currentItem.tweet.id,
            'archived',
          );
        } else if (actionType === 'hide') {
          await updateBookmarkStatus(
            targetBm.accountId,
            currentItem.tweet.id,
            'hidden',
          );
        }

        setUndoStack((prev) => [
          ...prev,
          {
            cursorBefore: cursor,
            snapshots: actionType === 'skip' ? [] : snapshots,
            skippedTweetId,
            description: describeAction({ type: actionType }),
          },
        ]);
        advanceCard(currentItem.tweet.id);
        emitTutorialAction('swipe_card');
      } finally {
        busyRef.current = false;
      }
    },
    [
      currentItem,
      targetAccountId,
      subFolderIds,
      cursor,
      advanceCard,
      describeAction,
      addSwipeSkippedTweetId,
      stopActiveVideos,
      buildItemSnapshots,
      settings.reviewedScope,
    ],
  );

  const executeFolderModeAction = useCallback(
    async (direction: SwipeDirection) => {
      if (!currentItem || busyRef.current) return;
      stopActiveVideos();
      busyRef.current = true;
      try {
        const action = slots[direction];
        const targetBm =
          currentItem.bookmarks.find((b) => b.accountId === targetAccountId) ??
          currentItem.primaryBookmark;
        const snapshots = buildItemSnapshots(currentItem, targetBm);

        let skippedTweetId: string | undefined;

        await animateCardOut(direction);

        if (action.type === 'assign_folder') {
          const allFolderIds = Array.from(
            new Set([action.folderId, ...subFolderIds]),
          );
          await addFoldersToBookmarks(
            [{ accountId: targetBm.accountId, tweetId: currentItem.tweet.id }],
            allFolderIds,
            { markReviewed: true, reviewedScope: settings.reviewedScope },
          );
          const f = folderMap.get(action.folderId);
          if (f?.autoVaultMedia && currentItem.tweet.media.length > 0) {
            onNotify(`「${f.name}」へ分類＆自動Vault保存しました`);
          } else if (
            settings.comiketIntegration.enabled &&
            f?.autoSendToComiket
          ) {
            onNotify(`「${f.name}」へ分類＆自動コミケ送信しました`);
          }
        } else if (action.type === 'assign_tag') {
          await addTagsToBookmarks(
            [{ accountId: targetBm.accountId, tweetId: currentItem.tweet.id }],
            [action.tagId],
            { markReviewed: true, reviewedScope: settings.reviewedScope },
          );
          if (subFolderIds.length > 0) {
            await addFoldersToBookmarks(
              [
                {
                  accountId: targetBm.accountId,
                  tweetId: currentItem.tweet.id,
                },
              ],
              subFolderIds,
              { markReviewed: true, reviewedScope: settings.reviewedScope },
            );
          }
        } else if (action.type === 'mark_reviewed') {
          if (subFolderIds.length > 0) {
            await addFoldersToBookmarks(
              [
                {
                  accountId: targetBm.accountId,
                  tweetId: currentItem.tweet.id,
                },
              ],
              subFolderIds,
              { markReviewed: true, reviewedScope: settings.reviewedScope },
            );
          } else {
            await toggleBookmarkReviewed(
              targetBm.accountId,
              currentItem.tweet.id,
              true,
              db,
              { sharedAcrossAccounts: settings.reviewedScope === 'shared' },
            );
          }
        } else if (action.type === 'archive') {
          await updateBookmarkStatus(
            targetBm.accountId,
            currentItem.tweet.id,
            'archived',
          );
        } else if (action.type === 'hide') {
          await updateBookmarkStatus(
            targetBm.accountId,
            currentItem.tweet.id,
            'hidden',
          );
        } else if (action.type === 'skip') {
          addSwipeSkippedTweetId(currentItem.tweet.id);
          skippedTweetId = currentItem.tweet.id;
        }

        setUndoStack((prev) => [
          ...prev,
          {
            cursorBefore: cursor,
            snapshots: action.type === 'skip' ? [] : snapshots,
            skippedTweetId,
            description: describeAction(action),
          },
        ]);
        advanceCard(currentItem.tweet.id);
        emitTutorialAction('swipe_card');
      } finally {
        busyRef.current = false;
      }
    },
    [
      currentItem,
      slots,
      targetAccountId,
      subFolderIds,
      folderMap,
      cursor,
      describeAction,
      animateCardOut,
      advanceCard,
      onNotify,
      addSwipeSkippedTweetId,
      stopActiveVideos,
      buildItemSnapshots,
      settings.reviewedScope,
      settings.comiketIntegration.enabled,
    ],
  );

  const executeMarkUnreviewed = useCallback(async () => {
    if (!currentItem || busyRef.current) return;
    busyRef.current = true;
    try {
      const targetBm =
        currentItem.bookmarks.find((b) => b.accountId === targetAccountId) ??
        currentItem.primaryBookmark;
      const snapshots = buildItemSnapshots(currentItem, targetBm);

      await toggleBookmarkReviewed(
        targetBm.accountId,
        currentItem.tweet.id,
        false,
        db,
        { sharedAcrossAccounts: settings.reviewedScope === 'shared' },
      );
      setUndoStack((prev) => [
        ...prev,
        {
          cursorBefore: cursor,
          snapshots,
          description: '未整理に戻す',
        },
      ]);
      onNotify('未整理に戻しました');
      if (queueSource === 'reviewed') {
        advanceCard();
      }
    } finally {
      busyRef.current = false;
    }
  }, [
    currentItem,
    targetAccountId,
    cursor,
    queueSource,
    advanceCard,
    onNotify,
    buildItemSnapshots,
    settings.reviewedScope,
  ]);

  const handleToggleTagInstant = useCallback(
    async (tagId: string) => {
      if (!currentItem) return;
      const targetBm =
        currentItem.bookmarks.find((b) => b.accountId === targetAccountId) ??
        currentItem.primaryBookmark;
      const snapshot: AccountBookmark = {
        ...targetBm,
        folderIds: [...targetBm.folderIds],
        tagIds: [...targetBm.tagIds],
      };
      const isRemoving = draftTagIds.includes(tagId);
      const nextTags = isRemoving
        ? draftTagIds.filter((id) => id !== tagId)
        : [...draftTagIds, tagId];
      setDraftTagIds(nextTags);
      await setBookmarkTags(
        targetBm.accountId,
        currentItem.tweet.id,
        nextTags,
      );
      const tagName = tagMap.get(tagId)?.name ?? 'タグ';
      setUndoStack((prev) => [
        ...prev,
        {
          cursorBefore: cursor,
          snapshots: [snapshot],
          description: isRemoving ? `#${tagName} を解除` : `#${tagName} を付与`,
        },
      ]);
      emitTutorialAction('swipe_org');
    },
    [currentItem, targetAccountId, draftTagIds, tagMap, cursor],
  );

  const handleUndo = useCallback(async () => {
    if (undoStack.length === 0 || busyRef.current) return;
    stopActiveVideos();
    busyRef.current = true;
    try {
      const last = undoStack[undoStack.length - 1];
      if (last.snapshots.length > 0) {
        await restoreBookmarksSnapshot(last.snapshots);
      }
      if (last.skippedTweetId) {
        removeSwipeSkippedTweetId(last.skippedTweetId);
      }
      setUndoStack((prev) => prev.slice(0, -1));
      resetDragMotion();
      setCursor(last.cursorBefore);
      onNotify(`取り消しました（${last.description}）`);
    } finally {
      busyRef.current = false;
    }
  }, [
    undoStack,
    resetDragMotion,
    onNotify,
    removeSwipeSkippedTweetId,
    setCursor,
    stopActiveVideos,
  ]);

  // キーボード操作
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;

      if (directionModalOpen) {
        if (e.key === 'Escape' && !hasAnyOpenPopover()) {
          setDirectionModalOpen(false);
        }
        return;
      }

      if (hasAnyOpenPopover() || hasAnyExternalModal()) return;
      if (
        typeof document !== 'undefined' &&
        document.querySelector('[aria-modal="true"]') !== null
      ) {
        return;
      }

      const target = (e.target as HTMLElement | null) ?? null;
      const active = (document.activeElement as HTMLElement | null) ?? null;
      const checkEditable = (el: HTMLElement | null) =>
        Boolean(
          el &&
            (el instanceof HTMLInputElement ||
              el instanceof HTMLTextAreaElement ||
              el instanceof HTMLSelectElement ||
              el.isContentEditable),
        );
      const isEditing = checkEditable(target) || checkEditable(active);

      if (isEditing) return;

      if (
        (e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey)) ||
        e.key.toLowerCase() === 'z'
      ) {
        e.preventDefault();
        void handleUndo();
        return;
      }

      if (!currentItem) return;

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        void executeFolderModeAction('right');
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        void executeFolderModeAction('left');
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        void executeFolderModeAction('up');
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        void executeFolderModeAction('down');
      } else if (/^[1-9]$/.test(e.key)) {
        const idx = Number(e.key) - 1;
        const targetTag = accountTags[idx];
        if (targetTag) {
          e.preventDefault();
          void handleToggleTagInstant(targetTag.id);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    directionModalOpen,
    currentItem,
    accountTags,
    handleUndo,
    executeFolderModeAction,
    handleToggleTagInstant,
  ]);

  const handleDragEnd = (
    _event: MouseEvent | TouchEvent | PointerEvent,
    info: PanInfo,
  ) => {
    const { offset, velocity } = info;
    const isHorizontal = Math.abs(offset.x) >= Math.abs(offset.y);

    if (isHorizontal) {
      if (offset.x > 100 || velocity.x > 500) {
        void executeFolderModeAction('right');
        return;
      }
      if (offset.x < -100 || velocity.x < -500) {
        void executeFolderModeAction('left');
        return;
      }
    } else {
      if (offset.y < -90 || velocity.y < -500) {
        void executeFolderModeAction('up');
        return;
      }
      if (offset.y > 90 || velocity.y > 500) {
        void executeFolderModeAction('down');
        return;
      }
    }

    animate(dragX, 0, { type: 'spring', stiffness: 450, damping: 32 });
    animate(dragY, 0, { type: 'spring', stiffness: 450, damping: 32 });
  };

  const handleSubmitTagInput = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!trimmedTagInput) return;
    if (exactTagMatch) {
      if (!draftTagIds.includes(exactTagMatch.id)) {
        await handleToggleTagInstant(exactTagMatch.id);
      }
      setTagSearch('');
      return;
    }
    const created = await createTag({
      name: trimmedTagInput,
      color: newTagColor,
      accountId:
        settings.defaultOrgCreationScope === 'current_account' && targetAccountId
          ? targetAccountId
          : SHARED_ACCOUNT_ID,
    });
    if (!draftTagIds.includes(created.id) && currentItem) {
      const nextTags = [...draftTagIds, created.id];
      setDraftTagIds(nextTags);
      const targetBm =
        currentItem.bookmarks.find((b) => b.accountId === targetAccountId) ??
        currentItem.primaryBookmark;
      await setBookmarkTags(
        targetBm.accountId,
        currentItem.tweet.id,
        nextTags,
      );
    }
    setTagSearch('');
    onNotify(`タグ「#${created.name}」を作成し追加しました`);
    emitTutorialAction('swipe_org');
  };

  const handleCreateFolderOnly = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmedFolderInput || exactFolderMatch) return;
    const created = await createFolder({
      name: trimmedFolderInput,
      color: newFolderColor,
      accountId:
        settings.defaultOrgCreationScope === 'current_account' && targetAccountId
          ? targetAccountId
          : SHARED_ACCOUNT_ID,
    });
    setNewFolderName('');
    onNotify(`フォルダ「${created.name}」を作成しました`);
    emitTutorialAction('swipe_org');
  };

  const handleCreateAndAssignFolder = async () => {
    if (!trimmedFolderInput || exactFolderMatch) return;
    const created = await createFolder({
      name: trimmedFolderInput,
      color: newFolderColor,
      accountId:
        settings.defaultOrgCreationScope === 'current_account' && targetAccountId
          ? targetAccountId
          : SHARED_ACCOUNT_ID,
    });
    setNewFolderName('');
    onNotify(`フォルダ「${created.name}」を作成し追加しました`);
    await assignDirectFolder(created);
  };

  const handleSlotChange = async (dir: SwipeDirection, value: string) => {
    if (!targetAccountId) return;
    const nextSlots = {
      ...slots,
      [dir]: valueToSwipeAction(value),
    };
    const next = await saveAppSettings({
      swipeSlotsByAccount: {
        ...settings.swipeSlotsByAccount,
        [targetAccountId]: nextSlots,
      },
    });
    onSettingsChange(next);
    emitTutorialAction('swipe_org');
    emitTutorialAction('swipe_card');
  };

  const openDirectionOverviewModal = () => {
    setEditingDirection(null);
    setDirectDirectionPick(false);
    setDirectionModalOpen(true);
  };

  const openSingleDirectionPicker = (dir: SwipeDirection) => {
    const slotAction = slots[dir];
    setPickerTab(slotAction.type === 'assign_tag' ? 'tag' : 'folder');
    setEditingDirection(dir);
    setDirectDirectionPick(true);
    setDirectionModalOpen(true);
  };

  const handleFolderPointerDown = (
    e: React.PointerEvent<HTMLElement>,
    folderId: string,
  ) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    clearFolderLongPress();
    folderPressTriggeredRef.current = false;
    folderPressOriginRef.current = { x: e.clientX, y: e.clientY };
    folderPressTimerRef.current = window.setTimeout(() => {
      folderPressTimerRef.current = null;
      folderPressOriginRef.current = null;
      folderPressTriggeredRef.current = true;
      setReorderFolderId((prev) => (prev === folderId ? null : folderId));
    }, LONG_PRESS_MS);
  };

  const handleFolderPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const origin = folderPressOriginRef.current;
    if (!origin || folderPressTimerRef.current === null) return;
    if (
      Math.abs(e.clientX - origin.x) > MOVE_TOLERANCE_PX ||
      Math.abs(e.clientY - origin.y) > MOVE_TOLERANCE_PX
    ) {
      clearFolderLongPress();
    }
  };

  const handleDropFolder = async (targetFolderId: string) => {
    if (!draggedFolderId || draggedFolderId === targetFolderId) return;
    const ordered = accountFolders.map((f) => f.id);
    const fromIdx = ordered.indexOf(draggedFolderId);
    const toIdx = ordered.indexOf(targetFolderId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = ordered.splice(fromIdx, 1);
    ordered.splice(toIdx, 0, moved);
    setDraggedFolderId(null);
    if (settings.folderSortMode !== 'custom') {
      const nextSettings = await saveAppSettings({ folderSortMode: 'custom' });
      onSettingsChange(nextSettings);
    }
    await reorderFolders(ordered);
  };

  const createDirectionButtonProps = (dir: SwipeDirection) => ({
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      clearDirLongPress();
      dirPressTriggeredRef.current = false;
      dirPressTimerRef.current = window.setTimeout(() => {
        dirPressTimerRef.current = null;
        dirPressTriggeredRef.current = true;
        openSingleDirectionPicker(dir);
      }, LONG_PRESS_MS);
    },
    onPointerUp: clearDirLongPress,
    onPointerLeave: clearDirLongPress,
    onPointerCancel: clearDirLongPress,
    onContextMenu: (e: React.MouseEvent<HTMLButtonElement>) => {
      e.preventDefault();
      openSingleDirectionPicker(dir);
    },
    onClick: () => {
      if (dirPressTriggeredRef.current) {
        dirPressTriggeredRef.current = false;
        return;
      }
      void executeFolderModeAction(dir);
    },
  });

  const totalCount = queueIds.length;
  const completedCount = Math.min(cursor, totalCount);
  const progressPct =
    totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 100;

  const authorProfileUrl = currentItem?.tweet.author.handle
    ? `https://x.com/${currentItem.tweet.author.handle}`
    : null;

  const basicActions: Array<{
    type: 'skip' | 'mark_reviewed' | 'archive' | 'hide';
    label: string;
  }> = [
    { type: 'skip', label: 'スキップ' },
    { type: 'mark_reviewed', label: '整理済み' },
    { type: 'archive', label: 'アーカイブ' },
    { type: 'hide', label: '非表示' },
  ];

  const upColor = getActionAccentColor(slots.up);
  const downColor = getActionAccentColor(slots.down);
  const leftColor = getActionAccentColor(slots.left);
  const rightColor = getActionAccentColor(slots.right);

  return (
    <div ref={cardAreaRef} className="mx-auto max-w-[1480px] space-y-4 pb-28">
      {/* 上部コントロールバー */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#26262C] bg-[#141418] p-3.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-[#F4F4F6]">
          <Sparkles className="h-4 w-4 text-[#3B82F6]" />
          <span>フォルダ・タグ仕分け</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={queueSource}
            onChange={(e) =>
              setQueueSource(e.target.value as SwipeQueueSource)
            }
            aria-label="仕分け対象"
            className="rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1.5 text-xs text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
          >
            <option value="inbox">未整理のみ</option>
            <option value="unfoldered">フォルダ未分類のみ</option>
            <option value="untagged">タグ未設定のみ</option>
            <option value="unclassified">フォルダ/タグ未設定あり</option>
            <option value="reviewed">整理済みのみ</option>
            <option value="filtered">現在の絞り込み結果</option>
          </select>

          <button
            type="button"
            onClick={() => setShuffled(!shuffled)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs transition ${
              shuffled
                ? 'border-[#3B82F6]/60 bg-[#3B82F6]/15 text-[#93C5FD]'
                : 'border-[#26262C] bg-[#0A0A0C] text-[#8E8E98] hover:text-[#F4F4F6]'
            }`}
          >
            <Shuffle className="h-3.5 w-3.5" />
            シャッフル
          </button>

          <Tooltip
            label="スキップしたポストも含めて最初からやり直す"
            position="bottom"
          >
            <button
              type="button"
              onClick={handleRestartFromBeginning}
              className="inline-flex items-center gap-1 rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1.5 text-xs text-[#8E8E98] transition hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              最初から
              {swipeSkippedTweetIds.length > 0 && (
                <span className="rounded-full bg-[#26262C] px-1.5 text-[10px] text-[#F4F4F6]">
                  {swipeSkippedTweetIds.length}
                </span>
              )}
            </button>
          </Tooltip>

          <Tooltip
            label="直前の操作を取り消す (Z / Ctrl+Z)"
            position="bottom"
          >
            <button
              type="button"
              disabled={undoStack.length === 0}
              onClick={() => void handleUndo()}
              className="inline-flex items-center gap-1 rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1.5 text-xs text-[#F4F4F6] transition hover:border-[#3B82F6]/50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Undo2 className="h-3.5 w-3.5" />
              戻す ({undoStack.length})
            </button>
          </Tooltip>

          <button
            type="button"
            onClick={openDirectionOverviewModal}
            className="inline-flex items-center gap-1 rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1.5 text-xs text-[#8E8E98] transition hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]"
          >
            <Settings className="h-3.5 w-3.5 text-[#3B82F6]" />
            方向設定
          </button>
        </div>
      </div>

      {/* プログレスバー */}
      <div className="space-y-1.5 px-1">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#8E8E98]">
          <span>
            進捗:{' '}
            <strong className="text-[#F4F4F6] tabular-nums">
              {completedCount} / {totalCount} 完了
            </strong>
          </span>
          <span className="text-[11px]">
            矢印キー: 4方向 · 1〜9: タグ切替 · Z / Ctrl+Z: 戻す
          </span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-[#141418]">
          <div
            className="h-full rounded-full bg-[#3B82F6] transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      {/* メインエリア */}
      {!currentItem ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-[#26262C] bg-[#141418] px-6 py-20 text-center">
          <Sparkles className="h-10 w-10 text-[#10B981]" />
          <h2 className="mt-4 text-base font-bold text-[#F4F4F6]">
            {totalCount === 0
              ? 'この対象に仕分け可能なポストがありません'
              : 'すべて仕分け完了しました！'}
          </h2>
          <p className="mt-1.5 text-xs text-[#8E8E98]">
            別の対象を選ぶか、「最初から」「戻す」から再開できます。
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            {undoStack.length > 0 && (
              <button
                type="button"
                onClick={() => void handleUndo()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#26262C] bg-[#0A0A0C] px-4 py-2 text-xs font-medium text-[#F4F4F6] hover:border-[#3B82F6]/50"
              >
                <Undo2 className="h-3.5 w-3.5" />
                直前を戻す
              </button>
            )}
            <button
              type="button"
              onClick={handleRestartFromBeginning}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#26262C] bg-[#0A0A0C] px-4 py-2 text-xs font-medium text-[#8E8E98] hover:text-[#F4F4F6]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              最初から
            </button>
            <button
              type="button"
              onClick={onExitToBookmarks}
              className="rounded-lg bg-[#3B82F6] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2563EB]"
            >
              ブックマーク一覧に戻る
            </button>
          </div>
        </div>
      ) : (
        /* 統合スワイプ画面: 4方向スワイプ + フォルダ＆タグ同時整理 */
        <div className="grid items-start gap-5 lg:grid-cols-12">
          {/* 左7列: 大きなスワイプカード領域 */}
          <div
            data-tutorial-id="swipe-card-area"
            className="flex min-h-[62vh] min-w-0 flex-col justify-center space-y-3 lg:col-span-7"
          >
            {/* 上スロットボタン */}
            <div className="flex justify-center">
              <Tooltip
                label="長押し／右クリックで上方向の割り当てを変更"
                position="top"
              >
                <button
                  type="button"
                  {...createDirectionButtonProps('up')}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#26262C] bg-[#141418] px-4 py-1.5 text-xs text-[#F4F4F6] transition hover:border-[#3B82F6]"
                >
                  <ArrowUp className="h-3.5 w-3.5" style={{ color: upColor }} />
                  {renderActionIcon(slots.up)}
                  <span>{describeAction(slots.up)}</span>
                </button>
              </Tooltip>
            </div>

            <div className="flex min-w-0 items-center gap-3">
              {/* 左ボタン */}
              <Tooltip
                label="長押し／右クリックで左方向の割り当てを変更"
                position="top"
                className="hidden shrink-0 sm:inline-flex"
              >
                <button
                  type="button"
                  {...createDirectionButtonProps('left')}
                  className="flex shrink-0 flex-col items-center gap-1.5 rounded-xl border border-[#26262C] bg-[#141418] px-3 py-4 text-xs text-[#F4F4F6] transition hover:border-[#3B82F6]"
                >
                  <ArrowLeft className="h-4 w-4" style={{ color: leftColor }} />
                  <span className="inline-flex items-center gap-1 whitespace-nowrap">
                    {renderActionIcon(slots.left)}
                    <span className="max-w-[92px] truncate">
                      {describeAction(slots.left)}
                    </span>
                  </span>
                </button>
              </Tooltip>

              {/* ドラッグカード */}
              <motion.div
                key={currentItem.tweet.id}
                drag
                dragMomentum={false}
                initial={{ scale: 0.97 }}
                animate={{ scale: 1 }}
                transition={{ duration: 0.14 }}
                style={{
                  x: dragX,
                  y: dragY,
                  rotate: cardRotate,
                  opacity: dragOpacity,
                  willChange: 'transform',
                }}
                onDragStart={stopActiveVideos}
                onDragEnd={handleDragEnd}
                className="relative flex min-h-[400px] min-w-0 flex-1 cursor-grab flex-col justify-center gap-3.5 rounded-2xl border border-[#26262C] bg-[#141418] p-5 shadow-lg select-none active:cursor-grabbing sm:p-6"
              >
                <motion.div
                  style={{
                    opacity: rightOpacity,
                    borderColor: rightColor,
                    color: rightColor,
                    backgroundColor: 'rgba(10, 10, 12, 0.88)',
                    boxShadow: `0 0 0 1px ${rightColor}33 inset`,
                  }}
                  className="pointer-events-none absolute top-4 left-4 z-30 inline-flex items-center gap-1.5 rounded-lg border-2 px-3 py-1 text-xs font-bold"
                >
                  <ArrowRight className="h-3.5 w-3.5" />
                  {renderActionIcon(slots.right)}
                  <span>{describeAction(slots.right)}</span>
                </motion.div>
                <motion.div
                  style={{
                    opacity: leftOpacity,
                    borderColor: leftColor,
                    color: leftColor,
                    backgroundColor: 'rgba(10, 10, 12, 0.88)',
                    boxShadow: `0 0 0 1px ${leftColor}33 inset`,
                  }}
                  className="pointer-events-none absolute top-4 right-4 z-30 inline-flex items-center gap-1.5 rounded-lg border-2 px-3 py-1 text-xs font-bold"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  {renderActionIcon(slots.left)}
                  <span>{describeAction(slots.left)}</span>
                </motion.div>
                <motion.div
                  style={{
                    opacity: upOpacity,
                    borderColor: upColor,
                    color: upColor,
                    backgroundColor: 'rgba(10, 10, 12, 0.88)',
                    boxShadow: `0 0 0 1px ${upColor}33 inset`,
                  }}
                  className="pointer-events-none absolute bottom-4 left-1/2 z-30 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-lg border-2 px-3 py-1 text-xs font-bold"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                  {renderActionIcon(slots.up)}
                  <span>{describeAction(slots.up)}</span>
                </motion.div>
                <motion.div
                  style={{
                    opacity: downOpacity,
                    borderColor: downColor,
                    color: downColor,
                    backgroundColor: 'rgba(10, 10, 12, 0.88)',
                    boxShadow: `0 0 0 1px ${downColor}33 inset`,
                  }}
                  className="pointer-events-none absolute top-4 left-1/2 z-30 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-lg border-2 px-3 py-1 text-xs font-bold"
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                  {renderActionIcon(slots.down)}
                  <span>{describeAction(slots.down)}</span>
                </motion.div>

                {/* 右上：Xで開く */}
                <div className="absolute top-3 right-3 z-20">
                  <Tooltip label="Xで開く" position="top">
                    <a
                      href={currentItem.tweet.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                      aria-label="Xで開く"
                      className="inline-flex rounded-lg border border-[#26262C] bg-[#0A0A0C]/90 p-1.5 text-[#8E8E98] transition hover:border-[#3B82F6]/60 hover:text-[#F4F4F6]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </Tooltip>
                </div>

                {/* 投稿者ヘッダー + 未整理に戻すボタン */}
                <div className="flex items-center justify-between gap-2 pr-10">
                  <div className="flex min-w-0 items-center gap-2.5">
                    {authorProfileUrl ? (
                      <a
                        href={authorProfileUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => e.stopPropagation()}
                        className="shrink-0"
                      >
                        {currentItem.tweet.author.avatarUrl && !avatarError ? (
                          <img
                            src={currentItem.tweet.author.avatarUrl}
                            alt={currentItem.tweet.author.handle}
                            draggable={false}
                            onError={() => setAvatarError(true)}
                            className="h-10 w-10 rounded-full border border-[#26262C] object-cover"
                          />
                        ) : (
                          <div className="flex h-10 w-10 items-center justify-center rounded-full border border-[#26262C] bg-[#1A1A20] text-xs font-bold text-[#3B82F6]">
                            {(currentItem.tweet.author.handle || 'X')
                              .slice(0, 1)
                              .toUpperCase()}
                          </div>
                        )}
                      </a>
                    ) : null}
                    <div className="min-w-0">
                      {authorProfileUrl ? (
                        <a
                          href={authorProfileUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => e.stopPropagation()}
                          className="block truncate text-sm font-semibold text-[#F4F4F6] hover:text-[#93C5FD] hover:underline"
                        >
                          {currentItem.tweet.author.name}
                        </a>
                      ) : (
                        <div className="truncate text-sm font-semibold text-[#F4F4F6]">
                          {currentItem.tweet.author.name}
                        </div>
                      )}
                      <div className="truncate text-xs text-[#8E8E98]">
                        @{currentItem.tweet.author.handle}
                      </div>
                    </div>
                  </div>

                  {(settings.reviewedScope === 'shared'
                    ? (currentItem.effectiveReviewed ??
                      currentBookmarkForAccount?.isReviewed)
                    : currentBookmarkForAccount?.isReviewed) && (
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        void executeMarkUnreviewed();
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1 text-[11px] font-medium text-[#8E8E98] transition hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]"
                    >
                      <CircleDashed className="h-3.5 w-3.5" />
                      未整理に戻す
                    </button>
                  )}
                </div>

                {currentItem.tweet.text && (
                  <p className="max-h-44 overflow-y-auto text-sm leading-relaxed break-words whitespace-pre-wrap text-[#F4F4F6]/90">
                    {currentItem.tweet.text}
                  </p>
                )}

                {currentItem.tweet.quotedPost && (
                  <a
                    href={currentItem.tweet.quotedPost.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                    className="flex items-start gap-2.5 rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 p-3 transition hover:border-[#3B82F6]/50"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="mb-1 flex items-center gap-1.5 text-xs">
                        <span className="truncate font-semibold text-[#F4F4F6]">
                          {currentItem.tweet.quotedPost.authorName}
                        </span>
                        <span className="truncate text-[#8E8E98]">
                          @{currentItem.tweet.quotedPost.authorHandle}
                        </span>
                      </div>
                      {currentItem.tweet.quotedPost.text && (
                        <p className="line-clamp-3 text-xs leading-relaxed text-[#8E8E98]">
                          {currentItem.tweet.quotedPost.text}
                        </p>
                      )}
                    </div>
                    <QuotedMediaPreview
                      quotedPost={currentItem.tweet.quotedPost}
                      size="sm"
                    />
                  </a>
                )}

                <SwipeMediaPreview item={currentItem} />

                {((currentBookmarkForAccount &&
                  currentBookmarkForAccount.folderIds.length > 0) ||
                  draftTagIds.length > 0) && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {currentBookmarkForAccount &&
                      currentBookmarkForAccount.folderIds.map((fid) => {
                        const f = folderMap.get(fid);
                        if (!f) return null;
                        return (
                          <span
                            key={`f-${fid}`}
                            className="inline-flex items-center gap-1 rounded-md border border-[#26262C] bg-[#0A0A0C] px-2 py-0.5 text-[11px] text-[#F4F4F6]"
                          >
                            <FolderIcon
                              className="h-2.5 w-2.5"
                              style={{ color: f.color }}
                            />
                            {f.name}
                          </span>
                        );
                      })}
                    {draftTagIds.map((tid) => {
                      const t = tagMap.get(tid);
                      if (!t) return null;
                      return (
                        <button
                          key={`t-${tid}`}
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleToggleTagInstant(tid);
                          }}
                          title="クリックでタグを解除"
                          className="inline-flex items-center gap-1 rounded-full border border-[#3B82F6]/50 bg-[#3B82F6]/15 px-2 py-0.5 text-[11px] text-[#93C5FD] transition hover:border-red-500/50 hover:bg-red-500/15 hover:text-red-300"
                        >
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: t.color }}
                          />
                          #{t.name}
                          <X className="h-2.5 w-2.5" />
                        </button>
                      );
                    })}
                  </div>
                )}
              </motion.div>

              {/* 右ボタン */}
              <Tooltip
                label="長押し／右クリックで右方向の割り当てを変更"
                position="top"
                className="hidden shrink-0 sm:inline-flex"
              >
                <button
                  type="button"
                  {...createDirectionButtonProps('right')}
                  className="flex shrink-0 flex-col items-center gap-1.5 rounded-xl border border-[#26262C] bg-[#141418] px-3 py-4 text-xs text-[#F4F4F6] transition hover:border-[#10B981]"
                >
                  <ArrowRight
                    className="h-4 w-4"
                    style={{ color: rightColor }}
                  />
                  <span className="inline-flex items-center gap-1 whitespace-nowrap">
                    {renderActionIcon(slots.right)}
                    <span className="max-w-[92px] truncate">
                      {describeAction(slots.right)}
                    </span>
                  </span>
                </button>
              </Tooltip>
            </div>

            {/* 下ボタン + モバイル向け */}
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                {...createDirectionButtonProps('left')}
                className="inline-flex items-center gap-1 rounded-full border border-[#26262C] bg-[#141418] px-3 py-1 text-xs text-[#8E8E98] sm:hidden"
              >
                <ArrowLeft className="h-3.5 w-3.5" style={{ color: leftColor }} />
                {renderActionIcon(slots.left)}
                <span>{describeAction(slots.left)}</span>
              </button>
              <Tooltip
                label="長押し／右クリックで下方向の割り当てを変更"
                position="bottom"
              >
                <button
                  type="button"
                  {...createDirectionButtonProps('down')}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#26262C] bg-[#141418] px-4 py-1.5 text-xs text-[#F4F4F6] transition hover:border-amber-500"
                >
                  <ArrowDown
                    className="h-3.5 w-3.5"
                    style={{ color: downColor }}
                  />
                  {renderActionIcon(slots.down)}
                  <span>{describeAction(slots.down)}</span>
                </button>
              </Tooltip>
              <button
                type="button"
                {...createDirectionButtonProps('right')}
                className="inline-flex items-center gap-1 rounded-full border border-[#26262C] bg-[#141418] px-3 py-1 text-xs text-[#10B981] sm:hidden"
              >
                {renderActionIcon(slots.right)}
                <span>{describeAction(slots.right)}</span>
                <ArrowRight
                  className="h-3.5 w-3.5"
                  style={{ color: rightColor }}
                />
              </button>
            </div>
          </div>

          {/* 右5列: 基本アクション + フォルダ + タグ統合分類 */}
          <div
            data-tutorial-id="swipe-org-panel"
            className="min-w-0 space-y-3 lg:col-span-5"
          >
            <div className="space-y-2 rounded-2xl border border-[#26262C] bg-[#141418] p-3.5">
              <h3 className="text-[11px] font-semibold tracking-wider text-[#8E8E98] uppercase">
                基本アクション
              </h3>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4">
                {basicActions.map((act) => (
                  <button
                    key={act.type}
                    type="button"
                    onClick={() => void executeDirectBasicAction(act.type)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#26262C] bg-[#0A0A0C]/80 px-2.5 py-2 text-xs font-medium text-[#F4F4F6] transition hover:border-[#3B82F6] hover:bg-[#1A1A20]"
                  >
                    {renderActionIcon({ type: act.type })}
                    <span className="truncate">{act.label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2.5 rounded-2xl border border-[#26262C] bg-[#141418] p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F4F4F6]">
                  <FolderIcon className="h-3.5 w-3.5 text-[#3B82F6]" />
                  <span>フォルダ</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="flex items-center rounded-md border border-[#26262C] bg-[#0A0A0C] p-0.5 text-[10px]">
                    {(
                      [
                        { id: 'lg', label: '大' },
                        { id: 'md', label: '中' },
                        { id: 'sm', label: '小' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handleChangeFolderTileSize(opt.id)}
                        className={`rounded px-1.5 py-0.5 font-medium transition ${
                          folderTileSize === opt.id
                            ? 'bg-[#3B82F6] text-white'
                            : 'text-[#8E8E98] hover:text-[#F4F4F6]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <span className="text-[11px] text-[#8E8E98]">
                    {(() => {
                      const selectedCount = new Set([
                        ...(currentBookmarkForAccount?.folderIds ?? []),
                        ...subFolderIds,
                      ]).size;
                      return selectedCount > 0
                        ? `${selectedCount} / ${accountFolders.length}`
                        : `${accountFolders.length}件`;
                    })()}
                  </span>
                </div>
              </div>

              <form
                onSubmit={(e) => void handleCreateFolderOnly(e)}
                className="flex items-center gap-1.5"
              >
                <OrgSearchInput
                  value={newFolderName}
                  onChange={setNewFolderName}
                  placeholder="フォルダを検索・新規作成..."
                />

                <ColorWheelPicker
                  value={newFolderColor}
                  onChange={setNewFolderColor}
                  size="xs"
                />
                <button
                  type="submit"
                  aria-disabled={!canCreateFolder}
                  onMouseDown={(e) => e.preventDefault()}
                  title="フォルダを作成"
                  className={`inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#3B82F6] px-2.5 py-1.5 text-xs font-medium text-white transition ${
                    canCreateFolder
                      ? 'hover:bg-[#2563EB]'
                      : 'cursor-not-allowed opacity-40'
                  }`}
                >
                  <Plus className="h-3.5 w-3.5" />
                  作成
                </button>
              </form>

              <div
                onClick={() => {
                  if (reorderFolderId) setReorderFolderId(null);
                }}
                className="max-h-72 space-y-2.5 overflow-y-auto rounded-lg border border-[#26262C]/80 bg-[#0A0A0C] p-2.5"
              >
                {!folderQuery && (recommendedFolders.length > 0 || aiEnabled) && (
                  <SmartRecommendationsStrip
                    title="おすすめフォルダ"
                    items={recommendedFolders.map(
                      ({ folder, tier, reason, detail, source }) => ({
                        id: folder.id,
                        kind: 'folder' as const,
                        label: folder.name,
                        color: folder.color,
                        tier,
                        reason,
                        detail,
                        source,
                        autoVaultMedia: folder.autoVaultMedia,
                        onClick: () => void assignDirectFolder(folder),
                      }),
                    )}
                    aiEnabled={aiEnabled}
                    aiLoading={aiLoading}
                    aiApplied={aiApplied}
                    onRunAiSuggest={() => void runAiSuggest(aiApplied)}
                    onApplyAll={() =>
                      void handleApplyAllRecommendedFoldersInSwipe()
                    }
                    compact
                  />
                )}
                {matchingFolders.length > 0 && (
                  <div className={`grid ${folderTileGridClass}`}>
                    {matchingFolders.map((folder) => {
                      const isAssigned = assignedFolderIdSet.has(folder.id);
                      const isSubChecked = subFolderIds.includes(folder.id);
                      const isSelected = isAssigned || isSubChecked;
                      const isReordering = reorderFolderId === folder.id;
                      return (
                        <div
                          key={folder.id}
                          draggable={isReordering}
                          onDragStart={() => setDraggedFolderId(folder.id)}
                          onDragOver={(e) => {
                            if (draggedFolderId) e.preventDefault();
                          }}
                          onDrop={() => void handleDropFolder(folder.id)}
                          onDragEnd={() => setDraggedFolderId(null)}
                          onPointerDown={(e) =>
                            handleFolderPointerDown(e, folder.id)
                          }
                          onPointerMove={handleFolderPointerMove}
                          onPointerUp={clearFolderLongPress}
                          onPointerCancel={clearFolderLongPress}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setReorderFolderId((prev) =>
                              prev === folder.id ? null : folder.id,
                            );
                          }}
                          className="relative aspect-square"
                        >
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (folderPressTriggeredRef.current) {
                                folderPressTriggeredRef.current = false;
                                return;
                              }
                              if (reorderFolderId) {
                                setReorderFolderId(null);
                                return;
                              }
                              void assignDirectFolder(folder);
                            }}
                            title={folder.name}
                            className={`flex h-full w-full flex-col items-center justify-center gap-1.5 rounded-xl border p-2 text-center text-[#F4F4F6] transition ${
                              isReordering
                                ? 'cursor-grab border-[#3B82F6] bg-[#3B82F6]/20 ring-1 ring-[#3B82F6]/50 active:cursor-grabbing'
                                : isSelected
                                  ? 'border-[#3B82F6]/70 bg-[#3B82F6]/15 hover:border-[#3B82F6] hover:bg-[#3B82F6]/25'
                                  : 'border-[#26262C] bg-[#141418] hover:border-[#3B82F6] hover:bg-[#1A1A20]'
                            }`}
                          >
                            {(folder.autoVaultMedia ||
                              (settings.comiketIntegration.enabled &&
                                folder.autoSendToComiket)) && (
                              <span className="pointer-events-none absolute top-1.5 left-1.5 flex items-center gap-0.5">
                                {folder.autoVaultMedia && (
                                  <Lock className="h-2.5 w-2.5 text-[#10B981]" />
                                )}
                                {settings.comiketIntegration.enabled &&
                                  folder.autoSendToComiket && (
                                    <Ticket className="h-2.5 w-2.5 text-[#3B82F6]" />
                                  )}
                              </span>
                            )}
                            <FolderIcon
                              className={folderTileIconClass}
                              style={{ color: folder.color }}
                            />
                            <span className={folderTileNameClass}>
                              {folder.name}
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (isAssigned) {
                                void handleRemoveAssignedFolder(folder.id);
                                return;
                              }
                              setSubFolderIds((prev) =>
                                prev.includes(folder.id)
                                  ? prev.filter((id) => id !== folder.id)
                                  : [...prev, folder.id],
                              );
                              emitTutorialAction('swipe_org');
                            }}
                            aria-label={
                              isAssigned
                                ? `${folder.name} を付与済みから解除`
                                : isSubChecked
                                  ? `${folder.name} を複数選択から外す`
                                  : `${folder.name} を複数選択に追加`
                            }
                            title={
                              isAssigned
                                ? '付与済み（クリックで解除）'
                                : isSubChecked
                                  ? '複数選択から外す'
                                  : '複数選択に追加'
                            }
                            className={`absolute top-1 right-1 z-10 flex h-5 w-5 items-center justify-center rounded-md border transition ${
                              isAssigned
                                ? 'border-[#3B82F6] bg-[#3B82F6] text-white hover:border-red-500 hover:bg-red-500'
                                : isSubChecked
                                  ? 'border-[#3B82F6] bg-[#3B82F6] text-white'
                                  : 'border-[#26262C] bg-[#0A0A0C]/90 text-[#8E8E98] hover:border-[#3B82F6] hover:text-[#F4F4F6]'
                            }`}
                          >
                            {isSelected ? (
                              <Check className="h-3 w-3" />
                            ) : (
                              <Plus className="h-3 w-3" />
                            )}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
                {!hasMatchingFolder && canCreateFolder && (
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => void handleCreateAndAssignFolder()}
                    className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-[#3B82F6]/50 bg-[#3B82F6]/10 px-2.5 py-2 text-xs font-medium text-[#93C5FD] transition hover:bg-[#3B82F6]/20"
                  >
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: newFolderColor }}
                    />
                    <Plus className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">
                      「{trimmedFolderInput}」を新規作成して追加
                    </span>
                  </button>
                )}
                {assignedOtherFolders.length > 0 && (
                  <div className="space-y-2 border-t border-[#26262C]/80 pt-2.5">
                    <div className="text-[10px] font-medium text-[#8E8E98]">
                      付与済み
                    </div>
                    <div className={`grid ${folderTileGridClass}`}>
                      {assignedOtherFolders.map((folder) => {
                        const isAssigned = assignedFolderIdSet.has(folder.id);
                        const isSubChecked = subFolderIds.includes(folder.id);
                        const isSelected = isAssigned || isSubChecked;
                        return (
                          <div key={folder.id} className="relative aspect-square">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void assignDirectFolder(folder);
                              }}
                              title={folder.name}
                              className={`flex h-full w-full flex-col items-center justify-center gap-1.5 rounded-xl border p-2 text-center text-[#F4F4F6] transition ${
                                isSelected
                                  ? 'border-[#3B82F6]/70 bg-[#3B82F6]/15 hover:border-[#3B82F6] hover:bg-[#3B82F6]/25'
                                  : 'border-[#26262C] bg-[#141418] hover:border-[#3B82F6] hover:bg-[#1A1A20]'
                              }`}
                            >
                              {(folder.autoVaultMedia ||
                                (settings.comiketIntegration.enabled &&
                                  folder.autoSendToComiket)) && (
                                <span className="pointer-events-none absolute top-1.5 left-1.5 flex items-center gap-0.5">
                                  {folder.autoVaultMedia && (
                                    <Lock className="h-2.5 w-2.5 text-[#10B981]" />
                                  )}
                                  {settings.comiketIntegration.enabled &&
                                    folder.autoSendToComiket && (
                                      <Ticket className="h-2.5 w-2.5 text-[#3B82F6]" />
                                    )}
                                </span>
                              )}
                              <FolderIcon
                                className={folderTileIconClass}
                                style={{ color: folder.color }}
                              />
                              <span className={folderTileNameClass}>
                                {folder.name}
                              </span>
                            </button>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (isAssigned) {
                                  void handleRemoveAssignedFolder(folder.id);
                                  return;
                                }
                                setSubFolderIds((prev) =>
                                  prev.includes(folder.id)
                                    ? prev.filter((id) => id !== folder.id)
                                    : [...prev, folder.id],
                                );
                                emitTutorialAction('swipe_org');
                              }}
                              aria-label={
                                isAssigned
                                  ? `${folder.name} を付与済みから解除`
                                  : isSubChecked
                                    ? `${folder.name} を複数選択から外す`
                                    : `${folder.name} を複数選択に追加`
                              }
                              title={
                                isAssigned
                                  ? '付与済み（クリックで解除）'
                                  : isSubChecked
                                    ? '複数選択から外す'
                                    : '複数選択に追加'
                              }
                              className={`absolute top-1 right-1 z-10 flex h-5 w-5 items-center justify-center rounded-md border transition ${
                                isAssigned
                                  ? 'border-[#3B82F6] bg-[#3B82F6] text-white hover:border-red-500 hover:bg-red-500'
                                  : isSubChecked
                                    ? 'border-[#3B82F6] bg-[#3B82F6] text-white'
                                    : 'border-[#26262C] bg-[#0A0A0C]/90 text-[#8E8E98] hover:border-[#3B82F6] hover:text-[#F4F4F6]'
                              }`}
                            >
                              {isSelected ? (
                                <Check className="h-3 w-3" />
                              ) : (
                                <Plus className="h-3 w-3" />
                              )}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
                {matchingFolders.length === 0 &&
                  assignedOtherFolders.length === 0 &&
                  !canCreateFolder && (
                    <p className="py-2 text-center text-[11px] text-[#8E8E98]">
                      フォルダがありません（上の欄から作成）
                    </p>
                  )}
              </div>
            </div>

            {/* タグ（検索・新規作成統合） */}
            <div className="space-y-2.5 rounded-2xl border border-[#26262C] bg-[#141418] p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F4F4F6]">
                  <TagIcon className="h-3.5 w-3.5 text-[#3B82F6]" />
                  <span>タグ</span>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={settings.tagSortMode}
                    onChange={(e) =>
                      handleTagSortModeChange(e.target.value as TagSortMode)
                    }
                    aria-label="タグ並び替え"
                    className="rounded-md border border-[#26262C] bg-[#0A0A0C] px-1.5 py-0.5 text-[10px] text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
                  >
                    {TAG_SORT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <span className="text-[11px] text-[#8E8E98]">
                    {draftTagIds.length > 0
                      ? `${
                          accountTags.filter((t) => draftTagIds.includes(t.id))
                            .length
                        } / ${accountTags.length}`
                      : `${accountTags.length}件`}
                  </span>
                </div>
              </div>

              <form
                onSubmit={(e) => void handleSubmitTagInput(e)}
                className="flex items-center gap-1.5"
              >
                <OrgSearchInput
                  value={tagSearch}
                  onChange={setTagSearch}
                  placeholder="タグを検索・新規作成..."
                />

                <ColorWheelPicker
                  value={newTagColor}
                  onChange={setNewTagColor}
                  size="xs"
                />
                <button
                  type="submit"
                  aria-disabled={!canCreateTag}
                  onMouseDown={(e) => e.preventDefault()}
                  title="新規作成して追加"
                  className={`inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#3B82F6] px-2.5 py-1.5 text-xs font-medium text-white transition ${
                    canCreateTag
                      ? 'hover:bg-[#2563EB]'
                      : 'cursor-not-allowed opacity-40'
                  }`}
                >
                  <Plus className="h-3.5 w-3.5" />
                  作成
                </button>
              </form>

              <div className="max-h-56 space-y-2 overflow-y-auto rounded-lg border border-[#26262C]/80 bg-[#0A0A0C] p-2">
                {!tagQuery && (recommendedTags.length > 0 || aiEnabled) && (
                  <SmartRecommendationsStrip
                    title="おすすめタグ"
                    items={recommendedTags.map(
                      ({ tag, tier, reason, detail, source }) => ({
                        id: tag.id,
                        kind: 'tag' as const,
                        label: `#${tag.name}`,
                        color: tag.color,
                        tier,
                        reason,
                        detail,
                        source,
                        onClick: () => void handleToggleTagInstant(tag.id),
                      }),
                    )}
                    aiEnabled={aiEnabled}
                    aiLoading={aiLoading}
                    aiApplied={aiApplied}
                    onRunAiSuggest={() => void runAiSuggest(aiApplied)}
                    onApplyAll={() =>
                      void handleApplyAllRecommendedTagsInSwipe()
                    }
                    compact
                  />
                )}
                {matchingTags.length > 0 &&
                  (() => {
                    const renderTagBtn = (tag: Tag, keyPrefix: string) => {
                      const selected = draftTagIds.includes(tag.id);
                      const shortcutIdx = accountTags.findIndex(
                        (t) => t.id === tag.id,
                      );
                      const shortcutKey =
                        shortcutIdx >= 0 && shortcutIdx < 9
                          ? shortcutIdx + 1
                          : null;

                      return (
                        <button
                          key={`${keyPrefix}::${tag.id}`}
                          type="button"
                          onClick={() => void handleToggleTagInstant(tag.id)}
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                            selected
                              ? 'border-[#3B82F6] bg-[#3B82F6]/20 text-[#F4F4F6]'
                              : 'border-[#26262C] bg-[#141418] text-[#8E8E98] hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]'
                          }`}
                        >
                          {shortcutKey && (
                            <span className="rounded bg-[#26262C] px-1 text-[10px] font-bold text-[#F4F4F6]">
                              {shortcutKey}
                            </span>
                          )}
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: tag.color }}
                          />
                          <span>#{tag.name}</span>
                          {selected && (
                            <Check className="h-3 w-3 text-[#10B981]" />
                          )}
                        </button>
                      );
                    };

                    if (settings.tagSortMode === 'by_folder') {
                      const groups = groupTagsByFolder(
                        matchingTags,
                        accountFolders,
                      );
                      return (
                        <div className="space-y-2">
                          {groups.map((group) => (
                            <div
                              key={group.key}
                              className="space-y-1.5 rounded-lg border border-[#26262C]/70 bg-[#141418]/45 p-2"
                            >
                              <div className="flex items-center gap-1.5 text-[10px] font-semibold text-[#A1A1AA]">
                                <FolderIcon
                                  className="h-3 w-3 shrink-0 fill-current/15"
                                  style={{
                                    color: group.folder?.color ?? '#8E8E98',
                                  }}
                                />
                                <span className="min-w-0 flex-1 truncate">
                                  {group.label}
                                </span>
                                <span className="text-[10px] font-normal text-[#71717A] tabular-nums">
                                  {group.tags.length}
                                </span>
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {group.tags.map((tag) =>
                                  renderTagBtn(tag, group.key),
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      );
                    }

                    return (
                      <div className="flex flex-wrap gap-1.5">
                        {matchingTags.map((tag) => renderTagBtn(tag, 'flat'))}
                      </div>
                    );
                  })()}
                {!hasMatchingTag && canCreateTag && (
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => void handleSubmitTagInput()}
                    className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-[#3B82F6]/50 bg-[#3B82F6]/10 px-2.5 py-2 text-xs font-medium text-[#93C5FD] transition hover:bg-[#3B82F6]/20"
                  >
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: newTagColor }}
                    />
                    <Plus className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">
                      「{trimmedTagInput}」を新規作成して追加
                    </span>
                  </button>
                )}
                {assignedOtherTags.length > 0 && (
                  <div className="space-y-1 border-t border-[#26262C]/80 pt-1.5">
                    <div className="text-[10px] font-medium text-[#8E8E98]">
                      付与済み
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {assignedOtherTags.map((tag) => {
                        const shortcutIdx = accountTags.findIndex(
                          (t) => t.id === tag.id,
                        );
                        const shortcutKey =
                          shortcutIdx >= 0 && shortcutIdx < 9
                            ? shortcutIdx + 1
                            : null;

                        return (
                          <button
                            key={tag.id}
                            type="button"
                            onClick={() => void handleToggleTagInstant(tag.id)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#3B82F6] bg-[#3B82F6]/20 px-2.5 py-1.5 text-xs font-medium text-[#F4F4F6] transition"
                          >
                            {shortcutKey && (
                              <span className="rounded bg-[#26262C] px-1 text-[10px] font-bold text-[#F4F4F6]">
                                {shortcutKey}
                              </span>
                            )}
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: tag.color }}
                            />
                            <span>#{tag.name}</span>
                            <Check className="h-3 w-3 text-[#10B981]" />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                {matchingTags.length === 0 &&
                  assignedOtherTags.length === 0 &&
                  !canCreateTag && (
                    <p className="py-2 text-center text-[11px] text-[#8E8E98]">
                      タグがありません（上の欄から作成）
                    </p>
                  )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 4方向スワイプ設定モーダル */}
      {directionModalOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            onClick={() => setDirectionModalOpen(false)}
            className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4"
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="スワイプ方向の割り当て設定"
              onClick={(e) => e.stopPropagation()}
              className="flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#26262C] bg-[#141418] p-5 text-[#F4F4F6] shadow-2xl"
            >
            <div className="mb-4 flex shrink-0 items-center justify-between border-b border-[#26262C] pb-3">
              <div className="flex items-center gap-2">
                {editingDirection && !directDirectionPick && (
                  <button
                    type="button"
                    onClick={() => setEditingDirection(null)}
                    aria-label="4方向設定に戻る"
                    className="rounded-lg border border-[#26262C] bg-[#0A0A0C] p-1 text-[#8E8E98] hover:text-[#F4F4F6]"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                )}
                <Settings className="h-4 w-4 text-[#3B82F6]" />
                <h3 className="text-sm font-bold">
                  {editingDirection
                    ? `${
                        editingDirection === 'up'
                          ? '上スワイプ (↑)'
                          : editingDirection === 'down'
                            ? '下スワイプ (↓)'
                            : editingDirection === 'left'
                              ? '左スワイプ (←)'
                              : '右スワイプ (→)'
                      } の割り当てを選択`
                    : 'スワイプ方向の割り当て設定'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDirectionModalOpen(false)}
                aria-label="閉じる"
                className="rounded-lg p-1 text-[#8E8E98] hover:bg-[#26262C] hover:text-[#F4F4F6]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {editingDirection ? (
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
                {(() => {
                  const currentVal = swipeActionToValue(
                    slots[editingDirection],
                  );
                  const selectValue = (val: string) => {
                    void handleSlotChange(editingDirection, val);
                    if (directDirectionPick) {
                      setDirectionModalOpen(false);
                    } else {
                      setEditingDirection(null);
                    }
                  };
                  const basicActions = [
                    {
                      value: 'mark_reviewed',
                      label: '整理済みにする',
                      desc: '分類せず整理済みへ移動',
                      icon: CheckCircle2,
                      iconClass: 'text-[#10B981]',
                    },
                    {
                      value: 'skip',
                      label: 'スキップ',
                      desc: 'あとで確認するため飛ばす',
                      icon: SkipForward,
                      iconClass: 'text-[#8E8E98]',
                    },
                    {
                      value: 'archive',
                      label: 'アーカイブ',
                      desc: '一覧からアーカイブへ移す',
                      icon: Archive,
                      iconClass: 'text-amber-400',
                    },
                    {
                      value: 'hide',
                      label: '非表示',
                      desc: '通常の一覧から隠す',
                      icon: EyeOff,
                      iconClass: 'text-[#94A3B8]',
                    },
                  ];

                  return (
                    <>
                      <div className="space-y-2">
                        <div className="text-[11px] font-semibold tracking-wider text-[#8E8E98] uppercase">
                          基本アクション
                        </div>
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                          {basicActions.map((act) => {
                            const Icon = act.icon;
                            const isActive = currentVal === act.value;
                            return (
                              <button
                                key={act.value}
                                type="button"
                                onClick={() => selectValue(act.value)}
                                className={`flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition ${
                                  isActive
                                    ? 'border-[#3B82F6] bg-[#3B82F6]/20 ring-1 ring-[#3B82F6]/50'
                                    : 'border-[#26262C] bg-[#0A0A0C]/70 hover:border-[#3B82F6]/50 hover:bg-[#1A1A20]'
                                }`}
                              >
                                <Icon className={`h-4 w-4 ${act.iconClass}`} />
                                <div className="text-xs font-semibold text-[#F4F4F6]">
                                  {act.label}
                                </div>
                                <div className="text-[10px] leading-tight text-[#8E8E98]">
                                  {act.desc}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="space-y-3 border-t border-[#26262C] pt-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1 rounded-lg border border-[#26262C] bg-[#0A0A0C] p-1">
                            <button
                              type="button"
                              onClick={() => setPickerTab('folder')}
                              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-semibold transition ${
                                pickerTab === 'folder'
                                  ? 'bg-[#3B82F6] text-white'
                                  : 'text-[#8E8E98] hover:text-[#F4F4F6]'
                              }`}
                            >
                              <FolderIcon className="h-3.5 w-3.5" />
                              フォルダ ({accountFolders.length})
                            </button>
                            <button
                              type="button"
                              onClick={() => setPickerTab('tag')}
                              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-semibold transition ${
                                pickerTab === 'tag'
                                  ? 'bg-[#3B82F6] text-white'
                                  : 'text-[#8E8E98] hover:text-[#F4F4F6]'
                              }`}
                            >
                              <TagIcon className="h-3.5 w-3.5" />
                              タグ ({accountTags.length})
                            </button>
                          </div>
                          {pickerTab === 'tag' && (
                            <select
                              value={settings.tagSortMode}
                              onChange={(e) =>
                                handleTagSortModeChange(
                                  e.target.value as TagSortMode,
                                )
                              }
                              aria-label="タグ並び替え"
                              className="rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2 py-1 text-[11px] text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
                            >
                              {TAG_SORT_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>

                        {pickerTab === 'folder' ? (
                          accountFolders.length === 0 ? (
                            <p className="rounded-xl border border-dashed border-[#26262C] py-8 text-center text-xs text-[#8E8E98]">
                              まだフォルダがありません
                            </p>
                          ) : (
                            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                              {accountFolders.map((folder) => {
                                const val = `folder:${folder.id}`;
                                const isActive = currentVal === val;
                                return (
                                  <button
                                    key={folder.id}
                                    type="button"
                                    onClick={() => selectValue(val)}
                                    className={`flex items-center gap-2.5 rounded-xl border p-3 text-left transition ${
                                      isActive
                                        ? 'border-[#3B82F6] bg-[#3B82F6]/20 ring-1 ring-[#3B82F6]/50'
                                        : 'border-[#26262C] bg-[#0A0A0C]/70 hover:border-[#3B82F6]/50 hover:bg-[#1A1A20]'
                                    }`}
                                  >
                                    <FolderIcon
                                      className="h-5 w-5 shrink-0 fill-current/15"
                                      style={{ color: folder.color }}
                                    />
                                    <span className="min-w-0 flex-1 truncate text-xs font-semibold text-[#F4F4F6]">
                                      {folder.name}
                                    </span>
                                    {folder.autoVaultMedia && (
                                      <Lock className="h-3 w-3 shrink-0 text-[#10B981]" />
                                    )}
                                    {settings.comiketIntegration.enabled &&
                                      folder.autoSendToComiket && (
                                        <Ticket className="h-3 w-3 shrink-0 text-[#3B82F6]" />
                                      )}
                                  </button>
                                );
                              })}
                            </div>
                          )
                        ) : accountTags.length === 0 ? (
                          <p className="rounded-xl border border-dashed border-[#26262C] py-8 text-center text-xs text-[#8E8E98]">
                            まだタグがありません
                          </p>
                        ) : settings.tagSortMode === 'by_folder' ? (
                          <div className="space-y-3">
                            {groupTagsByFolder(accountTags, accountFolders).map(
                              (group) => (
                                <div
                                  key={group.key}
                                  className="space-y-2 rounded-xl border border-[#26262C]/80 bg-[#0A0A0C]/50 p-3"
                                >
                                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#A1A1AA]">
                                    <FolderIcon
                                      className="h-3.5 w-3.5 shrink-0 fill-current/15"
                                      style={{
                                        color: group.folder?.color ?? '#8E8E98',
                                      }}
                                    />
                                    <span className="min-w-0 flex-1 truncate">
                                      {group.label}
                                    </span>
                                    <span className="text-[10px] font-normal text-[#71717A] tabular-nums">
                                      {group.tags.length}件
                                    </span>
                                  </div>
                                  <div className="flex flex-wrap gap-2">
                                    {group.tags.map((tag) => {
                                      const val = `tag:${tag.id}`;
                                      const isActive = currentVal === val;
                                      return (
                                        <button
                                          key={`${group.key}::${tag.id}`}
                                          type="button"
                                          onClick={() => selectValue(val)}
                                          className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition ${
                                            isActive
                                              ? 'border-[#3B82F6] bg-[#3B82F6]/20 text-[#F4F4F6] ring-1 ring-[#3B82F6]/50'
                                              : 'border-[#26262C] bg-[#0A0A0C]/70 text-[#F4F4F6]/90 hover:border-[#3B82F6]/50 hover:bg-[#1A1A20]'
                                          }`}
                                        >
                                          <span
                                            className="h-2.5 w-2.5 rounded-full"
                                            style={{ backgroundColor: tag.color }}
                                          />
                                          <span>#{tag.name}</span>
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              ),
                            )}
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            {accountTags.map((tag) => {
                              const val = `tag:${tag.id}`;
                              const isActive = currentVal === val;
                              return (
                                <button
                                  key={tag.id}
                                  type="button"
                                  onClick={() => selectValue(val)}
                                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition ${
                                    isActive
                                      ? 'border-[#3B82F6] bg-[#3B82F6]/20 text-[#F4F4F6] ring-1 ring-[#3B82F6]/50'
                                      : 'border-[#26262C] bg-[#0A0A0C]/70 text-[#F4F4F6]/90 hover:border-[#3B82F6]/50 hover:bg-[#1A1A20]'
                                  }`}
                                >
                                  <span
                                    className="h-2.5 w-2.5 rounded-full"
                                    style={{ backgroundColor: tag.color }}
                                  />
                                  <span>#{tag.name}</span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </>
                  );
                })()}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-center">
                <div className="sm:col-start-2">
                  <DirectionSlotCard
                    dir="up"
                    label="上スワイプ (↑)"
                    actionLabel={describeAction(slots.up)}
                    actionIcon={renderActionIcon(slots.up)}
                    onClick={() => {
                      setPickerTab(
                        slots.up.type === 'assign_tag' ? 'tag' : 'folder',
                      );
                      setEditingDirection('up');
                    }}
                  />
                </div>

                <div className="sm:col-start-1 sm:row-start-2">
                  <DirectionSlotCard
                    dir="left"
                    label="左スワイプ (←)"
                    actionLabel={describeAction(slots.left)}
                    actionIcon={renderActionIcon(slots.left)}
                    onClick={() => {
                      setPickerTab(
                        slots.left.type === 'assign_tag' ? 'tag' : 'folder',
                      );
                      setEditingDirection('left');
                    }}
                  />
                </div>

                <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#3B82F6]/40 bg-[#0A0A0C]/80 p-4 sm:col-start-2 sm:row-start-2">
                  <div className="w-full max-w-[160px] space-y-2 rounded-xl border border-[#26262C] bg-[#141418] p-3">
                    <div className="flex items-center gap-2">
                      <div className="h-5 w-5 rounded-full bg-[#3B82F6]/30" />
                      <div className="h-2 w-16 rounded bg-[#26262C]" />
                    </div>
                    <div className="space-y-1">
                      <div className="h-2 w-full rounded bg-[#26262C]" />
                      <div className="h-2 w-4/5 rounded bg-[#26262C]" />
                    </div>
                    <div className="h-14 w-full rounded-lg bg-[#26262C]/60" />
                  </div>
                  <span className="mt-2 text-[10px] text-[#8E8E98]">
                    各方向をクリックして一覧から選択
                  </span>
                </div>

                <div className="sm:col-start-3 sm:row-start-2">
                  <DirectionSlotCard
                    dir="right"
                    label="右スワイプ (→)"
                    actionLabel={describeAction(slots.right)}
                    actionIcon={renderActionIcon(slots.right)}
                    onClick={() => {
                      setPickerTab(
                        slots.right.type === 'assign_tag' ? 'tag' : 'folder',
                      );
                      setEditingDirection('right');
                    }}
                  />
                </div>

                <div className="sm:col-start-2 sm:row-start-3">
                  <DirectionSlotCard
                    dir="down"
                    label="下スワイプ (↓)"
                    actionLabel={describeAction(slots.down)}
                    actionIcon={renderActionIcon(slots.down)}
                    onClick={() => {
                      setPickerTab(
                        slots.down.type === 'assign_tag' ? 'tag' : 'folder',
                      );
                      setEditingDirection('down');
                    }}
                  />
                </div>
              </div>
            )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
