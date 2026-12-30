import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  EyeOff,
  Folder as FolderIcon,
  ImageOff,
  Loader2,
  Lock,
  Maximize2,
  Play,
  RotateCcw,
  StickyNote,
  Ticket,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { toQuotedVaultMediaIndex } from '../../background/mediaDownloader';
import { db } from '../../db/dexie';
import { readVaultFile } from '../../db/opfsVault';
import { useThumbnailUrl } from '../hooks/useThumbnailUrl';
import { QuotedMediaPreview } from './QuotedMediaPreview';
import { Tooltip } from './Tooltip';
import type {
  AccountBookmark,
  AppSettings,
  CardHoverActionId,
  Folder,
  LayoutMode,
  MergedBookmarkItem,
  Tag,
  TweetMediaItem,
} from '../../types';

export type ImageGalleryMode = 'square' | 'natural' | null;

interface BookmarkCardProps {
  item: MergedBookmarkItem;
  layoutMode: LayoutMode;
  imageGalleryMode?: ImageGalleryMode;
  showAccountCountBadge: boolean;
  showSelectCheckboxOnHover: boolean;
  cardBadgeDisplayMode: AppSettings['cardBadgeDisplayMode'];
  cardAlwaysShowMeta: boolean;
  cardHoverActions: CardHoverActionId[];
  cardHoverVideoSound: boolean;
  cardAlwaysShowVaultBadge: boolean;
  folderMap: Map<string, Folder>;
  tagMap: Map<string, Tag>;
  isSelected: boolean;
  isSelectionMode: boolean;
  isVaultBusy: boolean;
  comiketEnabled?: boolean;
  showComiketSentBadge?: boolean;
  isComiketBusy?: boolean;
  onSelect: (tweetId: string) => void;
  onSelectMedia?: (tweetId: string, mediaIndex: number) => void;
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

const DATE_FORMATTER = new Intl.DateTimeFormat('ja-JP', {
  month: 'short',
  day: 'numeric',
});

const LONG_PRESS_MS = 420;
const MOVE_TOLERANCE_PX = 8;

function formatDuration(durationMs?: number): string | null {
  if (!durationMs || durationMs <= 0) return null;
  const totalSec = Math.floor(durationMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function stripTrailingTcoUrls(text: string): string {
  return text.replace(/(?:\s*https?:\/\/t\.co\/[A-Za-z0-9]+)+\s*$/g, '').trim();
}

function isLongPostText(text: string): boolean {
  if (!text) return false;
  const lineBreaks = (text.match(/\n/g) ?? []).length;
  if (lineBreaks >= 5) return true;
  let weight = 0;
  for (const ch of text) {
    weight += (ch.codePointAt(0) ?? 0) > 0xff ? 1 : 0.5;
    if (weight > 160) return true;
  }
  return false;
}

const CardMediaTile = memo(function CardMediaTile({
  tweetId,
  media,
  layoutMode,
  imageGalleryMode,
  isPreviewActive,
  soundEnabled,
  canZoomPhoto,
  onPhotoClick,
}: {
  tweetId: string;
  media: TweetMediaItem;
  layoutMode: LayoutMode;
  imageGalleryMode?: ImageGalleryMode;
  isPreviewActive: boolean;
  soundEnabled: boolean;
  canZoomPhoto: boolean;
  onPhotoClick?: (e: React.MouseEvent) => void;
}) {
  const { src } = useThumbnailUrl(
    tweetId,
    media.index,
    media.thumbnailUrl || media.url,
    {
      vaultKey: `${tweetId}_${media.index}`,
      mediaType: media.type,
    },
  );
  const isVideo = media.type === 'video' || media.type === 'animated_gif';
  const duration = formatDuration(media.durationMs);
  const [videoSrc, setVideoSrc] = useState<string | null>(null);
  const [videoFailed, setVideoFailed] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [fallbackVaultUrl, setFallbackVaultUrl] = useState<string | null>(null);
  const [actuallyMuted, setActuallyMuted] = useState(
    !soundEnabled || media.type === 'animated_gif',
  );
  const objectUrlRef = useRef<string | null>(null);
  const fallbackObjectUrlRef = useRef<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    setImgError(false);
    setFallbackVaultUrl(null);
    if (fallbackObjectUrlRef.current) {
      URL.revokeObjectURL(fallbackObjectUrlRef.current);
      fallbackObjectUrlRef.current = null;
    }
    return () => {
      if (fallbackObjectUrlRef.current) {
        URL.revokeObjectURL(fallbackObjectUrlRef.current);
        fallbackObjectUrlRef.current = null;
      }
    };
  }, [tweetId, media.index, src]);

  const handleImgError = async () => {
    if (fallbackVaultUrl) {
      setImgError(true);
      return;
    }
    try {
      const key = `${tweetId}_${media.index}`;
      const thumb = await db.thumbnailCache.get(key);
      if (thumb?.blob) {
        const objUrl = URL.createObjectURL(thumb.blob);
        fallbackObjectUrlRef.current = objUrl;
        setFallbackVaultUrl(objUrl);
        return;
      }
      if (media.type === 'photo') {
        const meta = await db.mediaVaultMeta.get(key);
        if (meta) {
          const file = await readVaultFile(meta.opfsPath);
          if (file && file.size > 0) {
            const objUrl = URL.createObjectURL(file);
            fallbackObjectUrlRef.current = objUrl;
            setFallbackVaultUrl(objUrl);
            return;
          }
        }
      }
    } catch {
      // ignore fallback read failure
    }
    setImgError(true);
  };

  useEffect(() => {
    let cancelled = false;
    const revokeObjectUrl = () => {
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
    };

    revokeObjectUrl();
    setVideoFailed(false);

    if (!isVideo || !isPreviewActive) {
      setVideoSrc(null);
      return revokeObjectUrl;
    }

    void (async () => {
      const key = `${tweetId}_${media.index}`;
      const meta = await db.mediaVaultMeta.get(key);
      if (cancelled) return;
      if (meta) {
        const file = await readVaultFile(meta.opfsPath);
        if (cancelled) return;
        if (file) {
          const objUrl = URL.createObjectURL(file);
          objectUrlRef.current = objUrl;
          setVideoSrc(objUrl);
          return;
        }
      }
      if (media.url && media.url !== media.thumbnailUrl) {
        setVideoSrc(media.url);
      } else {
        setVideoSrc(null);
      }
    })();

    return () => {
      cancelled = true;
      revokeObjectUrl();
    };
  }, [
    tweetId,
    media.index,
    media.url,
    media.thumbnailUrl,
    isVideo,
    isPreviewActive,
  ]);

  const isSquareGallery = imageGalleryMode === 'square';
  const mediaClassName = isSquareGallery
    ? 'h-full w-full object-cover'
    : imageGalleryMode === 'natural'
      ? 'block h-auto max-h-[680px] w-full object-cover'
      : `w-full object-cover ${
          layoutMode === 'grid' ? 'h-full' : 'max-h-[420px]'
        }`;

  const playingPreview = Boolean(
    isVideo && isPreviewActive && videoSrc && !videoFailed,
  );
  const resolvedImgSrc = fallbackVaultUrl || src;
  const showImagePlaceholder = !resolvedImgSrc || imgError;

  useEffect(() => {
    const video = videoRef.current;
    if (!playingPreview || !video) return;

    const wantMuted = !soundEnabled || media.type === 'animated_gif';
    video.muted = wantMuted;
    setActuallyMuted(wantMuted);

    const playPromise = video.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      void playPromise.catch(() => {
        if (!videoRef.current) return;
        videoRef.current.muted = true;
        setActuallyMuted(true);
        void videoRef.current.play().catch(() => {});
      });
    }

    return () => {
      video.pause();
      video.muted = true;
      video.removeAttribute('src');
      video.load();
    };
  }, [playingPreview, videoSrc, soundEnabled, media.type]);

  return (
    <div
      onClick={canZoomPhoto ? onPhotoClick : undefined}
      className={`relative overflow-hidden bg-[#0A0A0C] ${
        canZoomPhoto ? 'cursor-zoom-in' : ''
      } ${
        imageGalleryMode
          ? isSquareGallery
            ? 'aspect-square w-full rounded-xl'
            : 'w-full rounded-xl'
          : `rounded-md border border-[#26262C]/70 ${
              layoutMode === 'grid' ? 'aspect-video' : ''
            }`
      }`}
    >
      {playingPreview ? (
        <video
          ref={videoRef}
          key={videoSrc}
          src={videoSrc!}
          poster={resolvedImgSrc}
          muted={!soundEnabled || media.type === 'animated_gif'}
          loop
          playsInline
          onError={() => setVideoFailed(true)}
          className={mediaClassName}
        />
      ) : showImagePlaceholder ? (
        <div
          className={`flex flex-col items-center justify-center gap-1.5 bg-[#141418] px-3 py-10 text-center text-xs text-[#8E8E98] ${
            isSquareGallery
              ? 'h-full w-full'
              : layoutMode === 'grid'
                ? 'h-full w-full'
                : 'min-h-[160px] w-full'
          }`}
        >
          <ImageOff className="h-5 w-5 text-[#8E8E98]/70" />
          <span>元メディア削除済（未キャッシュ）</span>
        </div>
      ) : (
        <img
          src={resolvedImgSrc}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => void handleImgError()}
          className={mediaClassName}
        />
      )}
      {isVideo && !playingPreview && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/20">
          <div className="flex h-10 w-10 items-center justify-center rounded-full border border-white/25 bg-black/65 text-white backdrop-blur-sm">
            <Play className="ml-0.5 h-4 w-4 fill-current" />
          </div>
          <span className="absolute right-2 bottom-2 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-semibold text-white">
            {media.type === 'animated_gif' ? 'GIF' : duration ?? '動画'}
          </span>
        </div>
      )}
      {isVideo && playingPreview && (
        <span className="pointer-events-none absolute right-2 bottom-2 inline-flex items-center gap-1 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-semibold text-[#10B981]">
          {media.type === 'video' &&
            (actuallyMuted ? (
              <VolumeX className="h-3 w-3 text-[#8E8E98]" />
            ) : (
              <Volume2 className="h-3 w-3 text-[#10B981]" />
            ))}
          <span>
            {media.type === 'animated_gif' ? 'GIF' : duration ?? 'プレビュー'}
          </span>
        </span>
      )}
    </div>
  );
});

export const BookmarkCard = memo(function BookmarkCard({
  item,
  layoutMode,
  imageGalleryMode = null,
  showAccountCountBadge,
  showSelectCheckboxOnHover,
  cardBadgeDisplayMode,
  cardAlwaysShowMeta,
  cardHoverActions,
  cardHoverVideoSound,
  cardAlwaysShowVaultBadge,
  folderMap,
  tagMap,
  isSelected,
  isSelectionMode,
  isVaultBusy,
  comiketEnabled = false,
  showComiketSentBadge = true,
  isComiketBusy = false,
  onSelect,
  onSelectMedia,
  onToggleSelect,
  onToggleReviewed,
  onToggleVault,
  onSendComiket,
  onDownloadTweet,
  onSetStatus,
}: BookmarkCardProps) {
  const { tweet, primaryBookmark, accountIds, bookmarks, vaultMediaCount } = item;
  const isList = layoutMode === 'list';
  const hasNote = bookmarks.some((b) => b.note.trim().length > 0);
  const isReviewed =
    item.effectiveReviewed ?? bookmarks.every((b) => b.isReviewed);
  const hasVaultMedia = vaultMediaCount > 0;
  const comiketExport = comiketEnabled
    ? (bookmarks.find((b) => b.externalExports?.comiket)?.externalExports
        ?.comiket ?? null)
    : null;
  const isNonActive = bookmarks.every((b) => b.status !== 'active');
  const primaryStatus = primaryBookmark.status;

  const [mediaIndex, setMediaIndex] = useState(0);
  const [previewActive, setPreviewActive] = useState(false);
  const [textExpanded, setTextExpanded] = useState(false);
  const [avatarError, setAvatarError] = useState(false);
  const hoverPreviewTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setMediaIndex(0);
    setPreviewActive(false);
    setTextExpanded(false);
  }, [tweet.id]);

  useEffect(() => {
    setAvatarError(false);
  }, [tweet.author.avatarUrl]);

  const clearHoverPreviewTimer = () => {
    if (hoverPreviewTimerRef.current !== null) {
      window.clearTimeout(hoverPreviewTimerRef.current);
      hoverPreviewTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => clearHoverPreviewTimer();
  }, []);

  const mediaCount = tweet.media.length;
  const quotedMediaCount = tweet.quotedPost?.media?.length ?? 0;
  const hasAnyMedia = mediaCount > 0 || quotedMediaCount > 0;
  const currentMedia =
    mediaCount > 0 ? tweet.media[Math.min(mediaIndex, mediaCount - 1)] : null;
  const isGalleryOnly = Boolean(imageGalleryMode) && mediaCount > 0;
  const cleanText = useMemo(() => stripTrailingTcoUrls(tweet.text), [tweet.text]);
  const displayText = mediaCount > 0 ? cleanText : tweet.text;

  const resolvedFolders = useMemo(() => {
    const seen = new Set<string>();
    const list: Folder[] = [];
    for (const bm of bookmarks) {
      for (const fid of bm.folderIds) {
        if (seen.has(fid)) continue;
        seen.add(fid);
        const f = folderMap.get(fid);
        if (f) list.push(f);
      }
    }
    return list;
  }, [bookmarks, folderMap]);

  const resolvedTags = useMemo(() => {
    const seen = new Set<string>();
    const list: Tag[] = [];
    for (const bm of bookmarks) {
      for (const tid of bm.tagIds) {
        if (seen.has(tid)) continue;
        seen.add(tid);
        const t = tagMap.get(tid);
        if (t) list.push(t);
      }
    }
    return list;
  }, [bookmarks, tagMap]);

  const showFoldersAlways =
    !isGalleryOnly &&
    (cardBadgeDisplayMode === 'folders_only' ||
      cardBadgeDisplayMode === 'both');
  const showTagsAlways =
    !isGalleryOnly &&
    (cardBadgeDisplayMode === 'tags_only' || cardBadgeDisplayMode === 'both');

  const hasMetaBadges =
    hasNote ||
    tweet.hasThread ||
    (showAccountCountBadge && accountIds.length > 1);
  const showMetaAlways = !isGalleryOnly && cardAlwaysShowMeta && hasMetaBadges;
  const showMetaOnHover = !cardAlwaysShowMeta && hasMetaBadges;

  const hoverOnlyFolders = showFoldersAlways ? [] : resolvedFolders;
  const hoverOnlyTags = showTagsAlways ? [] : resolvedTags;
  const hasHoverOverlayItems =
    hoverOnlyFolders.length > 0 ||
    hoverOnlyTags.length > 0 ||
    showMetaOnHover;

  const cardBorderClass = isSelected
    ? hasVaultMedia
      ? 'border-[#10B981] bg-[#1A1A20] ring-1 ring-[#10B981]/50'
      : 'border-[#3B82F6] bg-[#1A1A20] ring-1 ring-[#3B82F6]/40'
    : hasVaultMedia
      ? cardAlwaysShowVaultBadge
        ? 'border-[#10B981]/80 bg-[#141418] ring-1 ring-[#10B981]/30 hover:z-20 hover:border-[#10B981] hover:bg-[#1A1A20] hover:ring-[#10B981]/50'
        : 'border-[#26262C] bg-[#141418] hover:z-20 hover:border-[#10B981] hover:bg-[#1A1A20] hover:ring-1 hover:ring-[#10B981]/40'
      : 'border-[#26262C] bg-[#141418] hover:z-20 hover:border-[#3B82F6]/40 hover:bg-[#1A1A20]';

  const longPressTimerRef = useRef<number | null>(null);
  const pointerOriginRef = useRef<{ x: number; y: number } | null>(null);
  const longPressTriggeredRef = useRef(false);

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    pointerOriginRef.current = null;
  };

  useEffect(() => {
    return () => {
      clearLongPressTimer();
    };
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a')) return;

    clearLongPressTimer();
    longPressTriggeredRef.current = false;
    pointerOriginRef.current = { x: e.clientX, y: e.clientY };

    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      pointerOriginRef.current = null;
      longPressTriggeredRef.current = true;
      if (isSelectionMode) {
        onSelect(tweet.id);
      } else {
        onToggleSelect(tweet.id);
      }
    }, LONG_PRESS_MS);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const origin = pointerOriginRef.current;
    if (!origin || longPressTimerRef.current === null) return;
    const dx = Math.abs(e.clientX - origin.x);
    const dy = Math.abs(e.clientY - origin.y);
    if (dx > MOVE_TOLERANCE_PX || dy > MOVE_TOLERANCE_PX) {
      clearLongPressTimer();
    }
  };

  const handleCardClick = () => {
    if (longPressTriggeredRef.current) {
      longPressTriggeredRef.current = false;
      return;
    }
    const selectionText = window.getSelection?.()?.toString() ?? '';
    if (selectionText.length > 0) return;

    if (isSelectionMode) {
      onToggleSelect(tweet.id);
    } else {
      onSelect(tweet.id);
    }
  };

  const initials = (tweet.author.name || tweet.author.handle || 'X')
    .slice(0, 1)
    .toUpperCase();

  const authorProfileUrl = tweet.author.handle
    ? `https://x.com/${tweet.author.handle}`
    : null;

  const showSelectCheckbox =
    isSelected || isSelectionMode || showSelectCheckboxOnHover;

  const renderHoverActions = () => {
    let restoreRendered = false;
    return cardHoverActions.map((actionId) => {
      if (actionId === 'reviewed') {
        if (!onToggleReviewed) return null;
        const reviewedLabel = isReviewed ? '未整理に戻す' : '整理済みにする';
        return (
          <Tooltip key="reviewed" label={reviewedLabel} position="top">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleReviewed(item);
              }}
              aria-label={reviewedLabel}
              className={`rounded-lg border p-1.5 transition ${
                isReviewed
                  ? 'border-[#10B981]/50 bg-[#10B981]/20 text-[#10B981] hover:bg-[#10B981]/30'
                  : 'border-[#26262C] bg-[#0A0A0C]/90 text-[#8E8E98] hover:border-[#10B981]/60 hover:text-[#10B981]'
              }`}
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
            </button>
          </Tooltip>
        );
      }

      if (actionId === 'download') {
        if (!hasAnyMedia) return null;
        return (
          <Tooltip key="download" label="ダウンロード" position="top">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDownloadTweet(item);
              }}
              aria-label="ダウンロード"
              className="rounded-lg border border-[#26262C] bg-[#0A0A0C]/90 p-1.5 text-[#8E8E98] transition hover:border-[#3B82F6]/60 hover:text-[#F4F4F6]"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
          </Tooltip>
        );
      }

      if (actionId === 'vault') {
        if (!hasAnyMedia) return null;
        const vaultLabel = hasVaultMedia
          ? 'Vault保存済み（クリックで削除確認）'
          : 'Vault保存';
        return (
          <Tooltip key="vault" label={vaultLabel} position="top">
            <button
              type="button"
              disabled={isVaultBusy}
              onClick={(e) => {
                e.stopPropagation();
                onToggleVault(item);
              }}
              aria-label={vaultLabel}
              className={`rounded-lg border p-1.5 transition ${
                hasVaultMedia
                  ? 'border-[#10B981]/50 bg-[#10B981]/20 text-[#10B981] hover:bg-[#10B981]/30'
                  : 'border-[#26262C] bg-[#0A0A0C]/90 text-[#8E8E98] hover:border-[#10B981]/60 hover:text-[#10B981]'
              }`}
            >
              {isVaultBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Lock className="h-3.5 w-3.5" />
              )}
            </button>
          </Tooltip>
        );
      }

      if (actionId === 'comiket') {
        if (!comiketEnabled || !onSendComiket) return null;
        const comiketLabel = comiketExport
          ? `コミケツールへ再送信 (${comiketExport.event || '送信済'})`
          : 'コミケツールへ送信';
        return (
          <Tooltip key="comiket" label={comiketLabel} position="top">
            <button
              type="button"
              disabled={isComiketBusy}
              onClick={(e) => {
                e.stopPropagation();
                onSendComiket(item);
              }}
              aria-label={comiketLabel}
              className={`rounded-lg border p-1.5 transition ${
                comiketExport
                  ? 'border-[#10B981]/50 bg-[#10B981]/20 text-[#10B981] hover:bg-[#10B981]/30'
                  : 'border-[#26262C] bg-[#0A0A0C]/90 text-[#8E8E98] hover:border-[#10B981]/60 hover:text-[#10B981]'
              }`}
            >
              {isComiketBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Ticket className="h-3.5 w-3.5" />
              )}
            </button>
          </Tooltip>
        );
      }

      if (actionId === 'archive' || actionId === 'hide') {
        if (isNonActive) {
          if (restoreRendered) return null;
          restoreRendered = true;
          const restoreLabel =
            primaryStatus === 'archived' || primaryStatus === 'trashed'
              ? '復元'
              : '非表示解除';
          return (
            <Tooltip key="restore" label={restoreLabel} position="top">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSetStatus(item, 'active');
                }}
                aria-label={restoreLabel}
                className="rounded-lg border border-[#26262C] bg-[#0A0A0C]/90 p-1.5 text-[#10B981] transition hover:border-[#10B981]/60"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          );
        }

        if (actionId === 'archive') {
          return (
            <Tooltip key="archive" label="アーカイブ" position="top">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSetStatus(item, 'archived');
                }}
                aria-label="アーカイブ"
                className="rounded-lg border border-[#26262C] bg-[#0A0A0C]/90 p-1.5 text-[#8E8E98] transition hover:border-amber-500/60 hover:text-amber-300"
              >
                <Archive className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          );
        }

        return (
          <Tooltip key="hide" label="非表示にする" position="top">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSetStatus(item, 'hidden');
              }}
              aria-label="非表示にする"
              className="rounded-lg border border-[#26262C] bg-[#0A0A0C]/90 p-1.5 text-[#8E8E98] transition hover:border-[#3B82F6]/60 hover:text-[#F4F4F6]"
            >
              <EyeOff className="h-3.5 w-3.5" />
            </button>
          </Tooltip>
        );
      }

      if (actionId === 'open_x') {
        return (
          <Tooltip key="open_x" label="Xで開く" position="top">
            <a
              href={tweet.url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              aria-label="Xで開く"
              className="inline-flex rounded-lg border border-[#26262C] bg-[#0A0A0C]/90 p-1.5 text-[#8E8E98] transition hover:border-[#3B82F6]/60 hover:text-[#F4F4F6]"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </Tooltip>
        );
      }

      if (actionId === 'detail') {
        return (
          <Tooltip key="detail" label="詳細を開く" position="top">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSelect(tweet.id);
              }}
              aria-label="詳細を開く"
              className="rounded-lg border border-[#26262C] bg-[#0A0A0C]/90 p-1.5 text-[#8E8E98] transition hover:border-[#3B82F6]/60 hover:text-[#F4F4F6]"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          </Tooltip>
        );
      }

      return null;
    });
  };

  const renderMediaViewer = (containerClass: string) => {
    if (!currentMedia) return null;
    const canZoomPhoto =
      !isSelectionMode &&
      Boolean(onSelectMedia);

    return (
      <div className={`group/media relative ${containerClass}`}>
        <CardMediaTile
          tweetId={tweet.id}
          media={currentMedia}
          layoutMode={layoutMode}
          imageGalleryMode={imageGalleryMode}
          isPreviewActive={previewActive}
          soundEnabled={cardHoverVideoSound}
          canZoomPhoto={canZoomPhoto}
          onPhotoClick={(e) => {
            if (longPressTriggeredRef.current) {
              longPressTriggeredRef.current = false;
              return;
            }
            const selectionText = window.getSelection?.()?.toString() ?? '';
            if (selectionText.length > 0) return;
            e.stopPropagation();
            onSelectMedia?.(tweet.id, mediaIndex);
          }}
        />
        {mediaCount > 1 && (
          <>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setMediaIndex((prev) => (prev > 0 ? prev - 1 : mediaCount - 1));
              }}
              aria-label="前のメディア"
              className="absolute top-1/2 left-2 z-20 -translate-y-1/2 rounded-full border border-[#26262C] bg-black/75 p-1 text-white opacity-0 transition group-hover:opacity-100 hover:border-[#3B82F6]"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setMediaIndex((prev) => (prev < mediaCount - 1 ? prev + 1 : 0));
              }}
              aria-label="次のメディア"
              className="absolute top-1/2 right-2 z-20 -translate-y-1/2 rounded-full border border-[#26262C] bg-black/75 p-1 text-white opacity-0 transition group-hover:opacity-100 hover:border-[#3B82F6]"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
            <span className="pointer-events-none absolute top-2.5 left-2.5 z-10 rounded-full bg-black/75 px-2 py-0.5 text-[10px] font-semibold text-white tabular-nums">
              {mediaIndex + 1}/{mediaCount}
            </span>
          </>
        )}
      </div>
    );
  };

  return (
    <article
      onMouseEnter={() => {
        if (
          currentMedia &&
          (currentMedia.type === 'video' ||
            currentMedia.type === 'animated_gif')
        ) {
          clearHoverPreviewTimer();
          hoverPreviewTimerRef.current = window.setTimeout(() => {
            hoverPreviewTimerRef.current = null;
            setPreviewActive(true);
          }, 150);
        }
      }}
      onMouseLeave={() => {
        clearHoverPreviewTimer();
        setPreviewActive(false);
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={clearLongPressTimer}
      onPointerCancel={clearLongPressTimer}
      onPointerLeave={clearLongPressTimer}
      onClick={handleCardClick}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (isSelectionMode) {
            onToggleSelect(tweet.id);
          } else {
            onSelect(tweet.id);
          }
        }
      }}
      className={`group relative cursor-pointer rounded-xl border transition duration-150 focus-visible:ring-2 focus-visible:ring-[#3B82F6]/60 focus:outline-none ${
        isGalleryOnly ? 'p-0' : 'p-4'
      } ${cardBorderClass} ${
        isList
          ? 'flex flex-col gap-4 sm:flex-row sm:items-start'
          : isGalleryOnly
            ? 'block'
            : 'flex flex-col gap-3'
      }`}
    >
      {/* 選択チェックボックス（左上） */}
      {showSelectCheckbox && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect(tweet.id);
          }}
          aria-label={isSelected ? '選択解除' : '選択する'}
          className={`absolute top-3 left-3 z-20 flex h-5 w-5 items-center justify-center rounded-md border transition ${
            isSelected
              ? hasVaultMedia
                ? 'border-[#10B981] bg-[#10B981] text-white opacity-100'
                : 'border-[#3B82F6] bg-[#3B82F6] text-white opacity-100'
              : isSelectionMode
                ? hasVaultMedia
                  ? 'border-[#10B981]/60 bg-[#0A0A0C]/90 text-transparent opacity-70 group-hover:opacity-100 hover:border-[#10B981]'
                  : 'border-[#3B82F6]/60 bg-[#0A0A0C]/90 text-transparent opacity-70 group-hover:opacity-100 hover:border-[#3B82F6]'
                : hasVaultMedia
                  ? 'border-[#26262C] bg-[#0A0A0C]/90 text-transparent opacity-0 group-hover:opacity-100 hover:border-[#10B981]'
                  : 'border-[#26262C] bg-[#0A0A0C]/90 text-transparent opacity-0 group-hover:opacity-100 hover:border-[#3B82F6]'
          }`}
        >
          <Check className="h-3.5 w-3.5" />
        </button>
      )}

      {/* ホバー時右上クイック操作 */}
      {cardHoverActions.length > 0 && (
        <div className="pointer-events-none absolute top-3 right-3 z-20 flex items-center gap-1 opacity-0 transition group-hover:pointer-events-auto group-hover:opacity-100">
          {renderHoverActions()}
        </div>
      )}

      {/* 画像・動画ギャラリー特化モード */}
      {isGalleryOnly ? (
        <div className="relative overflow-hidden rounded-xl">
          {renderMediaViewer('w-full')}
          <div
            onClick={(e) => {
              e.stopPropagation();
              if (longPressTriggeredRef.current) {
                longPressTriggeredRef.current = false;
                return;
              }
              const selectionText = window.getSelection?.()?.toString() ?? '';
              if (selectionText.length > 0) return;
              if (isSelectionMode) {
                onToggleSelect(tweet.id);
              } else {
                onSelect(tweet.id);
              }
            }}
            className="absolute inset-x-0 bottom-0 z-10 flex cursor-pointer flex-col gap-1.5 bg-gradient-to-t from-black/95 via-black/80 to-transparent px-3 pt-8 pb-3 opacity-0 transition hover:opacity-100"
          >
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-white">
              <span className="truncate">
                {tweet.author.name || tweet.author.handle}
              </span>
              <span className="truncate font-normal text-[#A1A1AA]">
                @{tweet.author.handle}
              </span>
            </div>
            {cleanText && (
              <p className="line-clamp-3 text-[11px] leading-snug text-white/90">
                {cleanText}
              </p>
            )}
            {hasHoverOverlayItems && (
              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                {hoverOnlyFolders.map((folder) => (
                  <span
                    key={folder.id}
                    className="inline-flex items-center gap-1 rounded-md border border-[#26262C] bg-[#141418]/90 px-1.5 py-0.5 text-[10px] font-medium text-[#F4F4F6]"
                  >
                    <FolderIcon
                      className="h-2.5 w-2.5 shrink-0"
                      style={{ color: folder.color }}
                    />
                    {folder.name}
                  </span>
                ))}
                {hoverOnlyTags.map((tag) => (
                  <span
                    key={tag.id}
                    className="inline-flex items-center rounded-md border border-[#26262C] bg-[#141418]/90 px-1.5 py-0.5 text-[10px] text-[#93C5FD]"
                  >
                    #{tag.name}
                  </span>
                ))}
                {showMetaOnHover && hasNote && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-[#26262C] bg-[#141418]/90 px-1.5 py-0.5 text-[10px] text-[#F4F4F6]">
                    <StickyNote className="h-2.5 w-2.5 text-[#3B82F6]" />
                    メモあり
                  </span>
                )}
                {showMetaOnHover && tweet.hasThread && (
                  <span className="rounded-md border border-[#26262C] bg-[#141418]/90 px-1.5 py-0.5 text-[10px] text-[#F4F4F6]">
                    スレッド
                  </span>
                )}
                {showMetaOnHover &&
                  showAccountCountBadge &&
                  accountIds.length > 1 && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-[#3B82F6]/30 bg-[#141418]/90 px-1.5 py-0.5 text-[10px] text-[#93C5FD]">
                      <Users className="h-2.5 w-2.5" />
                      {accountIds.length}アカウント
                    </span>
                  )}
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* メインコンテンツ部 */}
          <div className={isList ? 'min-w-0 flex-1 space-y-2.5' : 'space-y-3'}>
            {/* 投稿者ヘッダー */}
            <div
              className={`flex items-center gap-2.5 pr-1 transition-all ${
                isSelected || isSelectionMode
                  ? 'pl-6'
                  : showSelectCheckboxOnHover
                    ? 'group-hover:pl-6'
                    : ''
              }`}
            >
              {authorProfileUrl ? (
                <a
                  href={authorProfileUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="shrink-0 rounded-full transition hover:opacity-85"
                >
                  {tweet.author.avatarUrl && !avatarError ? (
                    <img
                      src={tweet.author.avatarUrl}
                      alt={tweet.author.handle}
                      loading="lazy"
                      decoding="async"
                      onError={() => setAvatarError(true)}
                      className="h-9 w-9 rounded-full border border-[#26262C] object-cover"
                    />
                  ) : (
                    <div className="flex h-9 w-9 items-center justify-center rounded-full border border-[#26262C] bg-[#1A1A20] text-xs font-bold text-[#3B82F6]">
                      {initials}
                    </div>
                  )}
                </a>
              ) : tweet.author.avatarUrl && !avatarError ? (
                <img
                  src={tweet.author.avatarUrl}
                  alt={tweet.author.handle}
                  loading="lazy"
                  decoding="async"
                  onError={() => setAvatarError(true)}
                  className="h-9 w-9 shrink-0 rounded-full border border-[#26262C] object-cover"
                />
              ) : (
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#26262C] bg-[#1A1A20] text-xs font-bold text-[#3B82F6]">
                  {initials}
                </div>
              )}

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  {authorProfileUrl ? (
                    <a
                      href={authorProfileUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="truncate text-sm font-semibold text-[#F4F4F6] hover:text-[#93C5FD] hover:underline"
                    >
                      {tweet.author.name || tweet.author.handle}
                    </a>
                  ) : (
                    <span className="truncate text-sm font-semibold text-[#F4F4F6]">
                      {tweet.author.name || tweet.author.handle}
                    </span>
                  )}
                  {isReviewed && (
                    <CheckCircle2
                      className="h-3.5 w-3.5 shrink-0 text-[#10B981]"
                      aria-label="整理済み"
                    />
                  )}
                  {comiketEnabled && showComiketSentBadge && comiketExport && (
                    <span
                      title={`コミケツール送信済 (${comiketExport.event || 'Comiket'})`}
                      className="inline-flex shrink-0 items-center gap-0.5 rounded bg-[#10B981]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#10B981]"
                    >
                      <Ticket className="h-2.5 w-2.5" />
                      {comiketExport.event || '送信済'}
                    </span>
                  )}
                  {primaryStatus === 'archived' && (
                    <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                      アーカイブ
                    </span>
                  )}
                  {primaryStatus === 'hidden' && (
                    <span className="rounded bg-[#26262C] px-1.5 py-0.5 text-[10px] font-medium text-[#8E8E98]">
                      非表示
                    </span>
                  )}
                  {primaryStatus === 'trashed' && (
                    <span className="rounded bg-red-500/20 px-1.5 py-0.5 text-[10px] font-medium text-red-300">
                      ゴミ箱
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5 text-xs text-[#8E8E98]">
                  {authorProfileUrl ? (
                    <a
                      href={authorProfileUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="truncate hover:text-[#93C5FD] hover:underline"
                    >
                      @{tweet.author.handle}
                    </a>
                  ) : (
                    <span className="truncate">@{tweet.author.handle}</span>
                  )}
                  <span>·</span>
                  <time
                    dateTime={new Date(tweet.createdAt).toISOString()}
                    className="shrink-0 whitespace-nowrap"
                  >
                    {DATE_FORMATTER.format(tweet.createdAt)}
                  </time>
                </div>
              </div>
            </div>

            {/* 本文テキスト */}
            {displayText && (
              <div className="space-y-1">
                <p
                  className={`text-sm leading-relaxed whitespace-pre-wrap break-words text-[#F4F4F6]/90 ${
                    textExpanded
                      ? ''
                      : layoutMode === 'grid'
                        ? 'line-clamp-4'
                        : isLongPostText(displayText)
                          ? 'line-clamp-6'
                          : ''
                  }`}
                >
                  {displayText}
                </p>
                {isLongPostText(displayText) && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setTextExpanded((prev) => !prev);
                    }}
                    className="text-xs font-medium text-[#3B82F6] hover:text-[#93C5FD] hover:underline"
                  >
                    {textExpanded ? '折りたたむ' : 'さらに表示'}
                  </button>
                )}
              </div>
            )}

            {/* 引用ポスト簡易枠 */}
            {tweet.quotedPost && (
              <div className="flex items-start gap-2.5 rounded-lg border border-[#26262C] bg-[#0A0A0C]/60 p-3">
                <div className="min-w-0 flex-1">
                  <div className="mb-1 flex items-center gap-1.5 text-xs">
                    <span className="truncate font-semibold text-[#F4F4F6]">
                      {tweet.quotedPost.authorName || tweet.quotedPost.authorHandle}
                    </span>
                    {tweet.quotedPost.authorHandle && (
                      <span className="truncate text-[#8E8E98]">
                        @{tweet.quotedPost.authorHandle}
                      </span>
                    )}
                  </div>
                  {tweet.quotedPost.text && (
                    <p className="line-clamp-3 text-xs leading-relaxed text-[#8E8E98]">
                      {tweet.quotedPost.text}
                    </p>
                  )}
                </div>
                <QuotedMediaPreview
                  quotedPost={tweet.quotedPost}
                  size="sm"
                  onClick={
                    !isSelectionMode &&
                    Boolean(tweet.quotedPost.media?.[0]) &&
                    Boolean(onSelectMedia)
                      ? (e) => {
                          if (longPressTriggeredRef.current) {
                            longPressTriggeredRef.current = false;
                            return;
                          }
                          const selectionText =
                            window.getSelection?.()?.toString() ?? '';
                          if (selectionText.length > 0) return;
                          e.stopPropagation();
                          onSelectMedia?.(tweet.id, toQuotedVaultMediaIndex(0));
                        }
                      : undefined
                  }
                />
              </div>
            )}
          </div>

          {/* メディアサムネイル（カード内カルーセル） */}
          {mediaCount > 0 &&
            renderMediaViewer(
              `overflow-hidden rounded-lg ${isList ? 'w-full shrink-0 sm:w-56' : ''}`,
            )}

          {/* 常時表示フォルダ・タグピル */}
          {((showFoldersAlways && resolvedFolders.length > 0) ||
            (showTagsAlways && resolvedTags.length > 0)) && (
            <div className="flex flex-wrap items-center gap-1.5 pr-12">
              {showFoldersAlways &&
                resolvedFolders.map((folder) => (
                  <span
                    key={folder.id}
                    className="inline-flex items-center gap-1 rounded-md border border-[#26262C] bg-[#0A0A0C] px-2 py-0.5 text-[11px] font-medium text-[#F4F4F6]"
                  >
                    <FolderIcon
                      className="h-2.5 w-2.5 shrink-0"
                      style={{ color: folder.color }}
                    />
                    {folder.name}
                  </span>
                ))}
              {showTagsAlways &&
                resolvedTags.map((tag) => (
                  <span
                    key={tag.id}
                    className="inline-flex items-center gap-1 rounded-md border border-[#26262C] bg-[#0A0A0C] px-2 py-0.5 text-[11px] text-[#93C5FD]"
                  >
                    #{tag.name}
                  </span>
                ))}
            </div>
          )}

          {/* 常時表示メタ（設定 ON 時） */}
          {showMetaAlways && !isList && (
            <div className="flex flex-wrap items-center gap-2 pt-0.5 pr-14 text-[11px] text-[#8E8E98]">
              {hasNote && (
                <span className="inline-flex items-center gap-1 rounded-md border border-[#26262C] bg-[#0A0A0C] px-2 py-0.5 text-[#8E8E98]">
                  <StickyNote className="h-3 w-3 text-[#3B82F6]" />
                  メモあり
                </span>
              )}
              {tweet.hasThread && (
                <span className="rounded-md border border-[#26262C] bg-[#0A0A0C] px-2 py-0.5">
                  スレッド
                </span>
              )}
              {showAccountCountBadge && accountIds.length > 1 && (
                <span className="inline-flex items-center gap-1 rounded-md border border-[#3B82F6]/30 bg-[#3B82F6]/10 px-2 py-0.5 text-[#93C5FD]">
                  <Users className="h-3 w-3" />
                  {accountIds.length}アカウント
                </span>
              )}
            </div>
          )}

          {/* ホバー時のみ表示のオーバーレイ（カード下部） */}
          {hasHoverOverlayItems && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex flex-wrap items-center gap-1 rounded-b-xl bg-gradient-to-t from-[#0A0A0C]/95 via-[#0A0A0C]/85 to-transparent px-3 pt-4 pb-2.5 pr-16 opacity-0 transition group-hover:opacity-100">
              {hoverOnlyFolders.map((folder) => (
                <span
                  key={folder.id}
                  className="inline-flex items-center gap-1 rounded-md border border-[#26262C] bg-[#141418]/95 px-2 py-0.5 text-[10px] font-medium text-[#F4F4F6]"
                >
                  <FolderIcon
                    className="h-2.5 w-2.5 shrink-0"
                    style={{ color: folder.color }}
                  />
                  {folder.name}
                </span>
              ))}
              {hoverOnlyTags.map((tag) => (
                <span
                  key={tag.id}
                  className="inline-flex items-center rounded-md border border-[#26262C] bg-[#141418]/95 px-2 py-0.5 text-[10px] text-[#93C5FD]"
                >
                  #{tag.name}
                </span>
              ))}
              {showMetaOnHover && hasNote && (
                <span className="inline-flex items-center gap-1 rounded-md border border-[#26262C] bg-[#141418]/95 px-2 py-0.5 text-[10px] text-[#F4F4F6]">
                  <StickyNote className="h-2.5 w-2.5 text-[#3B82F6]" />
                  メモあり
                </span>
              )}
              {showMetaOnHover && tweet.hasThread && (
                <span className="rounded-md border border-[#26262C] bg-[#141418]/95 px-2 py-0.5 text-[10px] text-[#F4F4F6]">
                  スレッド
                </span>
              )}
              {showMetaOnHover &&
                showAccountCountBadge &&
                accountIds.length > 1 && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-[#3B82F6]/30 bg-[#141418]/95 px-2 py-0.5 text-[10px] text-[#93C5FD]">
                    <Users className="h-2.5 w-2.5" />
                    {accountIds.length}アカウント
                  </span>
                )}
            </div>
          )}
        </>
      )}
    </article>
  );
});
