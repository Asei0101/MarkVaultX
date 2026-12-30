import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  EyeOff,
  Folder as FolderIcon,
  ImageOff,
  Loader2,
  Lock,
  Maximize2,
  Plus,
  RotateCcw,
  Tag as TagIcon,
  Ticket,
  Trash2,
  X,
} from 'lucide-react';
import {
  fromQuotedVaultMediaIndex,
  getQuotedVaultMediaKey,
  toQuotedVaultMediaIndex,
} from '../../background/mediaDownloader';
import { db, toggleBookmarkReviewed, updateBookmarkNote } from '../../db/dexie';
import { readVaultFile } from '../../db/opfsVault';
import {
  PRESET_COLORS,
  addFoldersToBookmarks,
  canAssignToAccount,
  createFolder,
  createTag,
  setBookmarkTags,
  toggleBookmarkFolder,
} from '../../db/organization';
import {
  groupTagsByFolder,
  sortFolders,
  sortTags,
  TAG_SORT_OPTIONS,
} from '../utils/orgSort';
import { matchesOrgQuery } from '../utils/orgSearch';
import {
  computeOrgRecommendations,
} from '../utils/orgRecommendations';
import { useAiOrgRecommendations } from '../hooks/useAiOrgRecommendations';
import { useSemanticMatches } from '../hooks/useSemanticMatches';
import {
  SmartRecommendationsStrip,
  type SmartRecChipItem,
} from './SmartRecommendationsStrip';
import {
  hasAnyOpenPopover,
  isTopmostExternalModal,
} from '../utils/modalStack';
import { ColorWheelPicker } from './ColorWheelPicker';
import { OrgSearchInput } from './OrgSearchInput';
import { Tooltip } from './Tooltip';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock';
import { useThumbnailUrl } from '../hooks/useThumbnailUrl';
import { QuotedMediaPreview } from './QuotedMediaPreview';
import {
  SHARED_ACCOUNT_ID,
  type Account,
  type AccountBookmark,
  type AppSettings,
  type Folder,
  type MediaVaultMeta,
  type MergedBookmarkItem,
  type OrgSortMode,
  type ReviewedScope,
  type Tag,
  type TagSortMode,
  type TweetEntity,
} from '../../types';

interface DetailModalProps {
  item: MergedBookmarkItem | null;
  initialMediaIndex?: number;
  initialLightboxOpen?: boolean;
  lightboxShowThumbnails?: boolean;
  accounts: Account[];
  folders: Folder[];
  tags: Tag[];
  folderSortMode?: OrgSortMode;
  tagSortMode?: TagSortMode;
  onTagSortModeChange?: (mode: TagSortMode) => void;
  defaultOrgCreationScope?: AppSettings['defaultOrgCreationScope'];
  reviewedScope?: ReviewedScope;
  aiSuggestSettings?: AppSettings['aiSuggest'];
  localEmbeddingEnabled?: boolean;
  allBookmarksForTweet?: AccountBookmark[];
  allAccountBookmarks?: AccountBookmark[];
  tweetsById?: ReadonlyMap<string, TweetEntity>;
  folderCounts?: Record<string, number>;
  tagCounts?: Record<string, number>;
  tweetVaultMetas: MediaVaultMeta[];
  isVaultBusy: boolean;
  comiketEnabled?: boolean;
  isComiketBusy?: boolean;
  onToggleVault: (item: MergedBookmarkItem) => void;
  onSendComiket?: (item: MergedBookmarkItem) => void;
  onClearComiketFlag?: (item: MergedBookmarkItem) => void;
  onDownloadMedia: (item: MergedBookmarkItem, mediaIndex?: number) => void;
  onSetStatus: (
    accountId: string,
    tweetId: string,
    status: AccountBookmark['status'],
  ) => void;
  onRequestDeleteLocal: (accountId: string, tweetId: string) => void;
  onRecordUndo?: (label: string, snapshots: AccountBookmark[]) => void;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

const FULL_DATE_FORMATTER = new Intl.DateTimeFormat('ja-JP', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function extractUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s<>"')]+/g);
  return matches ? Array.from(new Set(matches)) : [];
}

const URL_MATCH_RE = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g;

function splitTrailingUrlPunctuation(rawUrl: string): {
  url: string;
  trailing: string;
} {
  let url = rawUrl;
  let trailing = '';

  while (url.length > 0) {
    const last = url[url.length - 1];
    if (
      last === '.' ||
      last === ',' ||
      last === ';' ||
      last === ':' ||
      last === '!' ||
      last === '?'
    ) {
      trailing = last + trailing;
      url = url.slice(0, -1);
      continue;
    }
    if (last === ')') {
      const openCount = (url.match(/\(/g) ?? []).length;
      const closeCount = (url.match(/\)/g) ?? []).length;
      if (closeCount > openCount) {
        trailing = last + trailing;
        url = url.slice(0, -1);
        continue;
      }
    }
    if (last === ']') {
      const openCount = (url.match(/\[/g) ?? []).length;
      const closeCount = (url.match(/\]/g) ?? []).length;
      if (closeCount > openCount) {
        trailing = last + trailing;
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }

  return { url, trailing };
}

function renderTextWithLinks(text: string): ReactNode {
  if (!text) return text;
  URL_MATCH_RE.lastIndex = 0;

  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = URL_MATCH_RE.exec(text)) !== null) {
    const matchStart = match.index;
    if (matchStart > lastIndex) {
      nodes.push(text.slice(lastIndex, matchStart));
    }
    const { url, trailing } = splitTrailingUrlPunctuation(match[0]);
    if (url) {
      nodes.push(
        <a
          key={`url-${matchStart}-${url}`}
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="break-all text-[#60A5FA] underline decoration-[#60A5FA]/40 underline-offset-2 transition hover:text-[#93C5FD] hover:decoration-[#93C5FD]"
        >
          {url}
        </a>,
      );
    } else {
      nodes.push(match[0]);
    }
    if (url && trailing) {
      nodes.push(trailing);
    }
    lastIndex = matchStart + match[0].length;
  }

  if (nodes.length === 0) return text;
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

type MediaLoadState =
  | { kind: 'loading' }
  | { kind: 'vault'; url: string }
  | { kind: 'online'; url: string }
  | { kind: 'cache_fallback'; url: string }
  | { kind: 'poster_fallback'; url: string }
  | { kind: 'unavailable' };

function useResolvedDetailMedia(
  tweet: TweetEntity,
  mediaIndex: number,
  tweetVaultMetas: MediaVaultMeta[],
) {
  const [mediaLoadState, setMediaLoadState] = useState<MediaLoadState>({
    kind: 'loading',
  });
  const activeObjectUrlRef = useRef<string | null>(null);

  const revokeActiveObjectUrl = () => {
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
  };

  const isQuotedMedia = mediaIndex < 0;
  const quotedIdx = isQuotedMedia ? fromQuotedVaultMediaIndex(mediaIndex) : 0;
  const mediaList = isQuotedMedia
    ? (tweet.quotedPost?.media ?? [])
    : tweet.media;
  const displayIndex = isQuotedMedia ? quotedIdx : mediaIndex;
  const currentMedia = mediaList[displayIndex] ?? null;
  const expectedVaultIndex = currentMedia
    ? isQuotedMedia
      ? toQuotedVaultMediaIndex(currentMedia.index)
      : currentMedia.index
    : null;
  const currentVaultMeta =
    expectedVaultIndex !== null
      ? (tweetVaultMetas.find((m) => m.mediaIndex === expectedVaultIndex) ??
        null)
      : null;

  const thumbOwnerId =
    isQuotedMedia && tweet.quotedPost ? tweet.quotedPost.id : tweet.id;
  const vaultKeyForPoster = currentMedia
    ? isQuotedMedia
      ? getQuotedVaultMediaKey(tweet.id, currentMedia.index)
      : `${tweet.id}_${currentMedia.index}`
    : `${tweet.id}_0`;
  const { src: resolvedPosterUrl } = useThumbnailUrl(
    thumbOwnerId,
    currentMedia?.index ?? 0,
    currentMedia?.thumbnailUrl ?? '',
    {
      vaultKey: vaultKeyForPoster,
      mediaType: currentMedia?.type,
    },
  );

  useEffect(() => {
    let cancelled = false;
    revokeActiveObjectUrl();

    if (!currentMedia) {
      setMediaLoadState({ kind: 'loading' });
      return () => revokeActiveObjectUrl();
    }

    const load = async () => {
      if (currentVaultMeta) {
        const file = await readVaultFile(currentVaultMeta.opfsPath);
        if (cancelled) return;
        if (file) {
          const objUrl = URL.createObjectURL(file);
          activeObjectUrlRef.current = objUrl;
          setMediaLoadState({ kind: 'vault', url: objUrl });
          return;
        }
      }
      if (!cancelled) {
        const onlineUrl = currentMedia.url || currentMedia.thumbnailUrl;
        if (onlineUrl) {
          setMediaLoadState({
            kind: 'online',
            url: onlineUrl,
          });
        } else {
          setMediaLoadState({ kind: 'unavailable' });
        }
      }
    };

    setMediaLoadState({ kind: 'loading' });
    void load();

    return () => {
      cancelled = true;
      revokeActiveObjectUrl();
    };
  }, [
    tweet.id,
    isQuotedMedia,
    currentMedia?.index,
    currentMedia?.url,
    currentVaultMeta?.opfsPath,
  ]);

  const handleOnlineMediaError = async () => {
    if (!currentMedia) return;
    if (
      mediaLoadState.kind === 'cache_fallback' ||
      mediaLoadState.kind === 'unavailable'
    ) {
      return;
    }
    if (mediaLoadState.kind === 'poster_fallback') {
      setMediaLoadState({ kind: 'unavailable' });
      return;
    }

    const key = `${thumbOwnerId}_${currentMedia.index}`;
    const thumb = await db.thumbnailCache.get(key);
    if (thumb?.blob) {
      revokeActiveObjectUrl();
      const objUrl = URL.createObjectURL(thumb.blob);
      activeObjectUrlRef.current = objUrl;
      setMediaLoadState({ kind: 'cache_fallback', url: objUrl });
      return;
    }

    if (
      (currentMedia.type === 'video' || currentMedia.type === 'animated_gif') &&
      currentMedia.thumbnailUrl &&
      mediaLoadState.kind === 'online'
    ) {
      setMediaLoadState({
        kind: 'poster_fallback',
        url: currentMedia.thumbnailUrl,
      });
      return;
    }

    setMediaLoadState({ kind: 'unavailable' });
  };

  return {
    currentMedia,
    mediaList,
    displayIndex,
    isQuotedMedia,
    mediaLoadState,
    resolvedPosterUrl,
    handleOnlineMediaError,
  };
}

const DetailMediaViewer = memo(function DetailMediaViewer({
  tweet,
  mediaIndex,
  tweetVaultMetas,
  onChangeMediaIndex,
  onOpenLightbox,
}: {
  tweet: TweetEntity;
  mediaIndex: number;
  tweetVaultMetas: MediaVaultMeta[];
  onChangeMediaIndex: (idx: number) => void;
  onOpenLightbox: () => void;
}) {
  const {
    currentMedia,
    mediaLoadState,
    resolvedPosterUrl,
    handleOnlineMediaError,
  } = useResolvedDetailMedia(tweet, mediaIndex, tweetVaultMetas);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    return () => {
      if (video) {
        video.pause();
        video.muted = true;
        video.removeAttribute('src');
        video.load();
      }
    };
  }, [tweet.id, mediaIndex, mediaLoadState.kind]);

  if (!currentMedia) return null;

  const isPhotoLike =
    currentMedia.type === 'photo' ||
    mediaLoadState.kind === 'cache_fallback' ||
    mediaLoadState.kind === 'poster_fallback';

  return (
    <div className="relative flex min-h-[220px] flex-col items-center justify-center overflow-hidden rounded-xl border border-[#26262C] bg-[#141418]">
      {mediaLoadState.kind === 'loading' ? (
        <div className="flex items-center gap-2 py-16 text-xs text-[#8E8E98]">
          <Loader2 className="h-4 w-4 animate-spin text-[#3B82F6]" />
          読み込み中...
        </div>
      ) : mediaLoadState.kind === 'unavailable' ? (
        <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center text-xs text-[#8E8E98]">
          <ImageOff className="h-6 w-6 text-[#8E8E98]/70" />
          <span>
            元メディアは削除またはアカウント凍結により表示できません（未Vault・未キャッシュ）
          </span>
        </div>
      ) : isPhotoLike ? (
        <div
          onClick={onOpenLightbox}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onOpenLightbox();
            }
          }}
          className="group/zoom relative flex w-full cursor-zoom-in items-center justify-center"
        >
          <img
            src={mediaLoadState.url}
            alt=""
            decoding="async"
            onError={() => void handleOnlineMediaError()}
            className="max-h-[55vh] w-full object-contain"
          />
          {mediaLoadState.kind === 'cache_fallback' && (
            <div className="absolute bottom-3 left-3 inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-black/85 px-3 py-1.5 text-xs text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5" />
              元メディア削除済（キャッシュ表示）
            </div>
          )}
          {mediaLoadState.kind === 'poster_fallback' && (
            <div className="absolute bottom-3 left-3 rounded-lg border border-amber-500/40 bg-black/85 px-3 py-1.5 text-xs text-amber-300">
              動画を直接再生できなかったためポスター画像を表示しています
            </div>
          )}
        </div>
      ) : (
        <div className="group/zoom relative flex w-full items-center justify-center">
          <video
            ref={videoRef}
            key={mediaLoadState.url}
            src={mediaLoadState.url}
            poster={resolvedPosterUrl || currentMedia.thumbnailUrl}
            controls
            playsInline
            autoPlay={currentMedia.type === 'animated_gif'}
            loop={currentMedia.type === 'animated_gif'}
            onError={() => void handleOnlineMediaError()}
            className="max-h-[55vh] w-full bg-black object-contain"
          />
          <button
            type="button"
            onClick={onOpenLightbox}
            aria-label="動画を拡大表示"
            className="absolute top-3 right-3 inline-flex items-center gap-1 rounded-lg border border-white/15 bg-black/75 px-2.5 py-1 text-[11px] font-medium text-white opacity-90 transition hover:border-[#3B82F6] hover:opacity-100"
          >
            <Maximize2 className="h-3 w-3" />
            拡大
          </button>
        </div>
      )}

      {mediaLoadState.kind === 'vault' && (
        <span className="absolute top-3 left-3 inline-flex items-center gap-1 rounded-full border border-[#10B981]/50 bg-black/80 px-2.5 py-1 text-[11px] font-semibold text-[#10B981]">
          <Lock className="h-3 w-3" />
          Vault から表示中
        </span>
      )}

      {tweet.media.length > 1 && (
        <>
          <button
            type="button"
            onClick={() =>
              onChangeMediaIndex(
                mediaIndex > 0 ? mediaIndex - 1 : tweet.media.length - 1,
              )
            }
            aria-label="前のメディア"
            className="absolute top-1/2 left-3 -translate-y-1/2 rounded-full border border-[#26262C] bg-black/75 p-2 text-white transition hover:border-[#3B82F6]"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() =>
              onChangeMediaIndex(
                mediaIndex < tweet.media.length - 1 ? mediaIndex + 1 : 0,
              )
            }
            aria-label="次のメディア"
            className="absolute top-1/2 right-3 -translate-y-1/2 rounded-full border border-[#26262C] bg-black/75 p-2 text-white transition hover:border-[#3B82F6]"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          <div className="absolute bottom-3 flex items-center gap-1.5 rounded-full bg-black/70 px-2.5 py-1">
            {tweet.media.map((_, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => onChangeMediaIndex(idx)}
                aria-label={`メディア ${idx + 1}`}
                className={`h-2 w-2 rounded-full transition ${
                  idx === mediaIndex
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

const LightboxThumbButton = memo(function LightboxThumbButton({
  tweetId,
  vaultKey,
  media,
  vaultMeta,
  active,
  index,
  onSelect,
}: {
  tweetId: string;
  vaultKey: string;
  media: TweetEntity['media'][number];
  vaultMeta?: MediaVaultMeta;
  active: boolean;
  index: number;
  onSelect: () => void;
}) {
  const fallbackSrc = media.thumbnailUrl ?? media.url;
  const { src: thumbSrc } = useThumbnailUrl(tweetId, media.index, fallbackSrc, {
    vaultKey,
    mediaType: media.type,
  });
  const [vaultUrl, setVaultUrl] = useState<string | null>(null);
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;

    setVaultUrl(null);
    setImgError(false);

    if (media.type === 'photo' && vaultMeta?.opfsPath) {
      void readVaultFile(vaultMeta.opfsPath).then((file) => {
        if (cancelled || !file) return;
        objectUrl = URL.createObjectURL(file);
        setVaultUrl(objectUrl);
      });
    }

    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [fallbackSrc, media.type, vaultMeta?.opfsPath]);

  const resolvedSrc = vaultUrl || thumbSrc;

  useEffect(() => {
    setImgError(false);
  }, [resolvedSrc]);

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      aria-label={`メディア ${index + 1} を表示`}
      aria-current={active ? 'true' : undefined}
      className={`relative h-12 w-12 shrink-0 overflow-hidden rounded-lg border-2 transition ${
        active
          ? 'scale-105 border-[#3B82F6] opacity-100 ring-2 ring-[#3B82F6]/40'
          : 'border-white/20 opacity-60 hover:border-white/50 hover:opacity-100'
      }`}
    >
      {!resolvedSrc || imgError ? (
        <div className="flex h-full w-full items-center justify-center bg-[#141418] text-[#8E8E98]/70">
          <ImageOff className="h-4 w-4" />
        </div>
      ) : (
        <img
          src={resolvedSrc}
          alt=""
          onError={() => setImgError(true)}
          className="h-full w-full object-cover select-none"
          draggable={false}
        />
      )}
      {media.type !== 'photo' && (
        <span className="absolute right-0.5 bottom-0.5 rounded bg-black/75 px-1 py-0.5 text-[8px] font-semibold text-white">
          {media.type === 'animated_gif' ? 'GIF' : '動画'}
        </span>
      )}
    </button>
  );
});

const DetailLightbox = memo(function DetailLightbox({
  tweet,
  mediaIndex,
  tweetVaultMetas,
  showThumbnails = true,
  onChangeMediaIndex,
  onClose,
}: {
  tweet: TweetEntity;
  mediaIndex: number;
  tweetVaultMetas: MediaVaultMeta[];
  showThumbnails?: boolean;
  onChangeMediaIndex: (idx: number) => void;
  onClose: () => void;
}) {
  const {
    currentMedia,
    mediaList,
    displayIndex,
    isQuotedMedia,
    mediaLoadState,
    resolvedPosterUrl,
    handleOnlineMediaError,
  } = useResolvedDetailMedia(tweet, mediaIndex, tweetVaultMetas);

  if (!currentMedia) return null;

  const toTargetIndex = (nextDisplayIdx: number) =>
    isQuotedMedia ? toQuotedVaultMediaIndex(nextDisplayIdx) : nextDisplayIdx;
  const thumbOwnerId =
    isQuotedMedia && tweet.quotedPost ? tweet.quotedPost.id : tweet.id;
  const hasThumbnailStrip = showThumbnails && mediaList.length > 1;
  const mediaMaxHeightClass = hasThumbnailStrip
    ? 'max-h-[calc(92vh-5.5rem)]'
    : 'max-h-[92vh]';

  return (
    <div
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="メディア拡大表示"
      className="fixed inset-0 z-[70] flex flex-col items-center justify-center gap-3 bg-black/95 p-4"
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        aria-label="拡大表示を閉じる"
        className="absolute top-4 right-4 z-20 rounded-full border border-white/20 bg-black/70 p-2.5 text-white transition hover:border-[#3B82F6] hover:bg-black"
      >
        <X className="h-5 w-5" />
      </button>

      {mediaList.length > 1 && (
        <span className="absolute top-4 left-4 z-20 rounded-full border border-white/15 bg-black/70 px-3 py-1 text-xs font-semibold text-white tabular-nums">
          {displayIndex + 1} / {mediaList.length}
        </span>
      )}

      <div
        onClick={(e) => e.stopPropagation()}
        className={`relative flex ${mediaMaxHeightClass} max-w-[94vw] flex-1 items-center justify-center`}
      >
        {mediaLoadState.kind === 'loading' ? (
          <div className="flex items-center gap-2 text-sm text-[#8E8E98]">
            <Loader2 className="h-5 w-5 animate-spin text-[#3B82F6]" />
            読み込み中...
          </div>
        ) : mediaLoadState.kind === 'unavailable' ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-white/10 bg-[#141418] px-8 py-12 text-center text-sm text-[#8E8E98]">
            <ImageOff className="h-7 w-7 text-[#8E8E98]/70" />
            <span>
              元メディアは削除またはアカウント凍結により表示できません（未Vault・未キャッシュ）
            </span>
          </div>
        ) : currentMedia.type === 'photo' ||
          mediaLoadState.kind === 'cache_fallback' ||
          mediaLoadState.kind === 'poster_fallback' ? (
          <img
            src={mediaLoadState.url}
            alt=""
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            onError={() => void handleOnlineMediaError()}
            className={`${mediaMaxHeightClass} max-w-[94vw] cursor-zoom-out rounded-lg object-contain select-none`}
          />
        ) : (
          <video
            key={mediaLoadState.url}
            src={mediaLoadState.url}
            poster={resolvedPosterUrl || currentMedia.thumbnailUrl}
            controls
            playsInline
            autoPlay
            loop={currentMedia.type === 'animated_gif'}
            onError={() => void handleOnlineMediaError()}
            className={`${mediaMaxHeightClass} max-w-[94vw] rounded-lg bg-black object-contain`}
          />
        )}
      </div>

      {hasThumbnailStrip && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="z-20 flex max-w-[92vw] items-center gap-2 overflow-x-auto rounded-2xl border border-white/15 bg-black/75 px-3 py-2 backdrop-blur-sm"
        >
          {mediaList.map((media, idx) => {
            const targetIdx = toTargetIndex(idx);
            const vaultKey = isQuotedMedia
              ? getQuotedVaultMediaKey(tweet.id, media.index)
              : `${tweet.id}_${media.index}`;
            const vaultMeta = tweetVaultMetas.find(
              (m) => m.mediaIndex === targetIdx,
            );
            return (
              <LightboxThumbButton
                key={`${media.url}-${idx}`}
                tweetId={thumbOwnerId}
                vaultKey={vaultKey}
                media={media}
                vaultMeta={vaultMeta}
                active={idx === displayIndex}
                index={idx}
                onSelect={() => onChangeMediaIndex(targetIdx)}
              />
            );
          })}
        </div>
      )}

      {mediaList.length > 1 && (
        <>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChangeMediaIndex(
                toTargetIndex(
                  displayIndex > 0 ? displayIndex - 1 : mediaList.length - 1,
                ),
              );
            }}
            aria-label="前のメディア"
            className="absolute top-1/2 left-4 z-20 -translate-y-1/2 rounded-full border border-white/20 bg-black/75 p-3 text-white transition hover:border-[#3B82F6]"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChangeMediaIndex(
                toTargetIndex(
                  displayIndex < mediaList.length - 1 ? displayIndex + 1 : 0,
                ),
              );
            }}
            aria-label="次のメディア"
            className="absolute top-1/2 right-4 z-20 -translate-y-1/2 rounded-full border border-white/20 bg-black/75 p-3 text-white transition hover:border-[#3B82F6]"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        </>
      )}
    </div>
  );
});

export const DetailModal = memo(function DetailModal({
  item,
  initialMediaIndex = 0,
  initialLightboxOpen = false,
  lightboxShowThumbnails = true,
  accounts,
  folders,
  tags,
  folderSortMode = 'custom',
  tagSortMode = 'custom',
  onTagSortModeChange,
  defaultOrgCreationScope = 'shared',
  reviewedScope = 'shared',
  aiSuggestSettings,
  localEmbeddingEnabled = false,
  allBookmarksForTweet,
  allAccountBookmarks = [],
  tweetsById,
  folderCounts = {},
  tagCounts = {},
  tweetVaultMetas,
  isVaultBusy,
  comiketEnabled = false,
  isComiketBusy = false,
  onToggleVault,
  onSendComiket,
  onClearComiketFlag,
  onDownloadMedia,
  onSetStatus,
  onRequestDeleteLocal,
  onRecordUndo,
  onNotify,
  onClose,
}: DetailModalProps) {
  useBodyScrollLock(Boolean(item));

  const [mediaIndex, setMediaIndex] = useState(
    initialMediaIndex >= 0 ? initialMediaIndex : 0,
  );
  const [lightboxMediaIndex, setLightboxMediaIndex] =
    useState(initialMediaIndex);
  const [lightboxOpen, setLightboxOpen] = useState(initialLightboxOpen);
  const [directLightboxOnly, setDirectLightboxOnly] =
    useState(initialLightboxOpen);
  const [activeAccountId, setActiveAccountId] = useState<string>('');
  const [noteDraft, setNoteDraft] = useState('');
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [noteSaveState, setNoteSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [newFolderInput, setNewFolderInput] = useState('');
  const [newFolderColor, setNewFolderColor] = useState<string>(PRESET_COLORS[0]);
  const [tagInput, setTagInput] = useState('');
  const [newTagColor, setNewTagColor] = useState<string>(PRESET_COLORS[1]);
  const [avatarError, setAvatarError] = useState(false);

  useEffect(() => {
    setAvatarError(false);
  }, [item?.tweet.author.avatarUrl]);

  const noteComposingRef = useRef(false);
  const noteFocusedRef = useRef(false);
  const noteDebounceTimerRef = useRef<number | null>(null);
  const noteSavedTimerRef = useRef<number | null>(null);
  const noteUndoRecordedForKeyRef = useRef<string | null>(null);
  const dirtyNoteRef = useRef<{
    tweetId: string;
    accountId: string;
    initialBookmark: AccountBookmark;
    draft: string;
  } | null>(null);
  const lastSyncedNoteRef = useRef<{ key: string; value: string }>({
    key: '',
    value: '',
  });
  const activeTweetIdRef = useRef<string | null>(null);
  const detailDialogRef = useRef<HTMLDivElement>(null);
  const onRecordUndoRef = useRef(onRecordUndo);
  onRecordUndoRef.current = onRecordUndo;

  const tweetId = item?.tweet.id ?? null;
  activeTweetIdRef.current = tweetId;
  const currentMedia = item?.tweet.media[mediaIndex] ?? null;

  const flushDirtyNote = useCallback(async () => {
    if (noteDebounceTimerRef.current !== null) {
      window.clearTimeout(noteDebounceTimerRef.current);
      noteDebounceTimerRef.current = null;
    }
    const dirty = dirtyNoteRef.current;
    if (!dirty) return;
    dirtyNoteRef.current = null;

    const key = `${dirty.accountId}::${dirty.tweetId}`;
    if (
      dirty.draft === dirty.initialBookmark.note &&
      noteUndoRecordedForKeyRef.current !== key
    ) {
      return;
    }

    if (noteUndoRecordedForKeyRef.current !== key) {
      onRecordUndoRef.current?.('メモを更新', [dirty.initialBookmark]);
      noteUndoRecordedForKeyRef.current = key;
    }

    lastSyncedNoteRef.current = { key, value: dirty.draft };
    if (noteSavedTimerRef.current !== null) {
      window.clearTimeout(noteSavedTimerRef.current);
      noteSavedTimerRef.current = null;
    }
    setNoteSaveState('saving');
    await updateBookmarkNote(dirty.accountId, dirty.tweetId, dirty.draft);
    if (activeTweetIdRef.current === dirty.tweetId) {
      setNoteSaveState('saved');
      noteSavedTimerRef.current = window.setTimeout(() => {
        setNoteSaveState('idle');
        noteSavedTimerRef.current = null;
      }, 1800);
    }
  }, []);

  const scheduleDebouncedNoteSave = useCallback(() => {
    if (noteDebounceTimerRef.current !== null) {
      window.clearTimeout(noteDebounceTimerRef.current);
    }
    noteDebounceTimerRef.current = window.setTimeout(() => {
      noteDebounceTimerRef.current = null;
      void flushDirtyNote();
    }, 600);
  }, [flushDirtyNote]);

  const handleRequestClose = useCallback(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    void flushDirtyNote();
    noteUndoRecordedForKeyRef.current = null;
    onClose();
  }, [flushDirtyNote, onClose]);

  useEffect(() => {
    const mediaLen = item?.tweet.media.length ?? 0;
    const quotedMediaLen = item?.tweet.quotedPost?.media?.length ?? 0;

    if (initialMediaIndex < 0) {
      const rawQuotedIdx = fromQuotedVaultMediaIndex(initialMediaIndex);
      const clampedQuotedIdx =
        quotedMediaLen > 0
          ? Math.max(0, Math.min(rawQuotedIdx, quotedMediaLen - 1))
          : 0;
      const targetQuotedMedia =
        item?.tweet.quotedPost?.media?.[clampedQuotedIdx];
      const nextLightboxIdx = toQuotedVaultMediaIndex(clampedQuotedIdx);
      const direct = Boolean(initialLightboxOpen && targetQuotedMedia);
      setMediaIndex(0);
      setLightboxMediaIndex(nextLightboxIdx);
      setLightboxOpen(direct);
      setDirectLightboxOnly(direct);
    } else {
      const clampedIdx =
        mediaLen > 0
          ? Math.max(0, Math.min(initialMediaIndex, mediaLen - 1))
          : 0;
      setMediaIndex(clampedIdx);
      setLightboxMediaIndex(clampedIdx);
      const targetMedia = item?.tweet.media[clampedIdx];
      const direct = Boolean(initialLightboxOpen && targetMedia);
      setLightboxOpen(direct);
      setDirectLightboxOnly(direct);
    }

    setCopiedUrl(false);
    setNoteSaveState('idle');
    setNewFolderInput('');
    setTagInput('');
    noteComposingRef.current = false;
    noteFocusedRef.current = false;
    dirtyNoteRef.current = null;
    noteUndoRecordedForKeyRef.current = null;
    if (noteSavedTimerRef.current !== null) {
      window.clearTimeout(noteSavedTimerRef.current);
      noteSavedTimerRef.current = null;
    }

    if (item && item.bookmarks.length > 0) {
      const firstBm = item.primaryBookmark;
      setActiveAccountId(firstBm.accountId);
      setNoteDraft(firstBm.note);
      lastSyncedNoteRef.current = {
        key: `${firstBm.accountId}::${item.tweet.id}`,
        value: firstBm.note,
      };
    } else {
      setNoteDraft('');
      lastSyncedNoteRef.current = { key: '', value: '' };
    }

    return () => {
      if (noteDebounceTimerRef.current !== null) {
        window.clearTimeout(noteDebounceTimerRef.current);
        noteDebounceTimerRef.current = null;
      }
      if (noteSavedTimerRef.current !== null) {
        window.clearTimeout(noteSavedTimerRef.current);
        noteSavedTimerRef.current = null;
      }
      void flushDirtyNote();
    };
  }, [tweetId, initialMediaIndex, initialLightboxOpen, flushDirtyNote]);

  const handleCloseLightbox = () => {
    (document.activeElement as HTMLElement | null)?.blur();
    setLightboxOpen(false);
    if (directLightboxOnly) {
      setDirectLightboxOnly(false);
      handleRequestClose();
    }
  };

  useEffect(() => {
    if (!item) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        if (hasAnyOpenPopover()) return;
        if (lightboxOpen) {
          setLightboxOpen(false);
          if (directLightboxOnly) {
            setDirectLightboxOnly(false);
            handleRequestClose();
          }
        } else if (isTopmostExternalModal(detailDialogRef.current)) {
          handleRequestClose();
        }
      } else if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        document.activeElement instanceof HTMLInputElement ||
        document.activeElement instanceof HTMLTextAreaElement
      ) {
        return;
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const isLeft = e.key === 'ArrowLeft';
        if (lightboxOpen && lightboxMediaIndex < 0) {
          const qLen = item.tweet.quotedPost?.media?.length ?? 0;
          if (qLen > 1) {
            setLightboxMediaIndex((prev) => {
              const curr = fromQuotedVaultMediaIndex(prev);
              const next = isLeft
                ? curr > 0
                  ? curr - 1
                  : qLen - 1
                : curr < qLen - 1
                  ? curr + 1
                  : 0;
              return toQuotedVaultMediaIndex(next);
            });
          }
          return;
        }
        if (item.tweet.media.length > 1) {
          setMediaIndex((prev) => {
            const next = isLeft
              ? prev > 0
                ? prev - 1
                : item.tweet.media.length - 1
              : prev < item.tweet.media.length - 1
                ? prev + 1
                : 0;
            setLightboxMediaIndex(next);
            return next;
          });
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [item, lightboxOpen, lightboxMediaIndex, directLightboxOnly, handleRequestClose]);

  const activeBookmark =
    item?.bookmarks.find((b) => b.accountId === activeAccountId) ??
    item?.primaryBookmark ??
    null;

  useEffect(() => {
    if (!activeBookmark || !tweetId) return;
    const key = `${activeBookmark.accountId}::${tweetId}`;
    if (
      !noteFocusedRef.current &&
      !dirtyNoteRef.current &&
      (lastSyncedNoteRef.current.key !== key ||
        lastSyncedNoteRef.current.value !== activeBookmark.note)
    ) {
      lastSyncedNoteRef.current = { key, value: activeBookmark.note };
      setNoteDraft(activeBookmark.note);
    }
  }, [activeBookmark?.accountId, activeBookmark?.note, tweetId]);

  const accountFolders = useMemo(() => {
    if (!activeBookmark) return [];
    const list = folders.filter((f) =>
      canAssignToAccount(f.accountId, activeBookmark.accountId),
    );
    return sortFolders(list, folderSortMode, folderCounts);
  }, [folders, activeBookmark, folderSortMode, folderCounts]);

  const accountTags = useMemo(() => {
    if (!activeBookmark) return [];
    const list = tags.filter((t) =>
      canAssignToAccount(t.accountId, activeBookmark.accountId),
    );
    return sortTags(list, tagSortMode, tagCounts, accountFolders);
  }, [tags, activeBookmark, tagSortMode, tagCounts, accountFolders]);

  const trimmedFolderInput = newFolderInput.trim();
  const folderQuery = trimmedFolderInput.toLowerCase();
  const trimmedTagInput = tagInput.trim().replace(/^#+/, '');
  const tagQuery = trimmedTagInput.toLowerCase();

  const { matchingFolders, assignedOtherFolders } = useMemo(() => {
    if (!activeBookmark) {
      return { matchingFolders: [] as Folder[], assignedOtherFolders: [] as Folder[] };
    }
    const assignedSet = new Set(activeBookmark.folderIds);
    const sortAssignedFirst = (list: Folder[]) =>
      [...list].sort((a, b) => {
        const aAssigned = assignedSet.has(a.id) ? 0 : 1;
        const bAssigned = assignedSet.has(b.id) ? 0 : 1;
        return aAssigned - bAssigned;
      });

    if (!folderQuery) {
      return {
        matchingFolders: sortAssignedFirst(accountFolders),
        assignedOtherFolders: [] as Folder[],
      };
    }
    const matching: Folder[] = [];
    const assignedOther: Folder[] = [];
    for (const f of accountFolders) {
      if (matchesOrgQuery(f.name, folderQuery)) {
        matching.push(f);
      } else if (assignedSet.has(f.id)) {
        assignedOther.push(f);
      }
    }
    return {
      matchingFolders: sortAssignedFirst(matching),
      assignedOtherFolders: assignedOther,
    };
  }, [accountFolders, activeBookmark, folderQuery]);

  const { matchingTags, assignedOtherTags } = useMemo(() => {
    if (!activeBookmark) {
      return { matchingTags: [] as Tag[], assignedOtherTags: [] as Tag[] };
    }
    const assignedSet = new Set(activeBookmark.tagIds);
    const sortAssignedFirst = (list: Tag[]) =>
      [...list].sort((a, b) => {
        const aAssigned = assignedSet.has(a.id) ? 0 : 1;
        const bAssigned = assignedSet.has(b.id) ? 0 : 1;
        return aAssigned - bAssigned;
      });

    if (!tagQuery) {
      return {
        matchingTags: sortAssignedFirst(accountTags),
        assignedOtherTags: [] as Tag[],
      };
    }
    const matching: Tag[] = [];
    const assignedOther: Tag[] = [];
    for (const t of accountTags) {
      if (matchesOrgQuery(t.name, tagQuery)) {
        matching.push(t);
      } else if (assignedSet.has(t.id)) {
        assignedOther.push(t);
      }
    }
    return {
      matchingTags: sortAssignedFirst(matching),
      assignedOtherTags: assignedOther,
    };
  }, [accountTags, activeBookmark, tagQuery]);

  const hasMatchingFolder = !folderQuery || matchingFolders.length > 0;
  const hasMatchingTag = !tagQuery || matchingTags.length > 0;

  const semanticMatches = useSemanticMatches(
    item?.tweet.id,
    localEmbeddingEnabled,
  );

  const localRecommendations = useMemo(() => {
    if (!activeBookmark || !item) {
      return { recommendedFolders: [], recommendedTags: [] };
    }
    const scopedBookmarks = allAccountBookmarks.filter(
      (b) => b.accountId === activeBookmark.accountId,
    );
    return computeOrgRecommendations({
      bookmarks: scopedBookmarks,
      currentFolderIds: activeBookmark.folderIds,
      currentTagIds: activeBookmark.tagIds,
      folders: accountFolders,
      tags: accountTags,
      targetTweet: item.tweet,
      tweetsById,
      excludeTweetId: item.tweet.id,
      maxFolders: 3,
      maxTags: 5,
      semanticNeighbors: semanticMatches.neighbors,
      semanticFolderScores: semanticMatches.folderScores,
      semanticTagScores: semanticMatches.tagScores,
    });
  }, [
    activeBookmark,
    item,
    allAccountBookmarks,
    tweetsById,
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
    targetTweet: item?.tweet ?? null,
    bookmarks: allAccountBookmarks,
    tweetsById,
    folders: accountFolders,
    tags: accountTags,
    currentFolderIds: activeBookmark?.folderIds ?? [],
    currentTagIds: activeBookmark?.tagIds ?? [],
    aiSettings: aiSuggestSettings,
    semanticNeighbors: semanticMatches.neighbors,
    maxFolders: 3,
    maxTags: 5,
  });

  const handleApplyAllRecommendedFolders = async () => {
    if (!item || !activeBookmark || recommendedFolders.length === 0) return;
    const fIds = recommendedFolders.map((r) => r.folder.id);
    onRecordUndo?.(`おすすめフォルダ ${fIds.length}件を適用`, [activeBookmark]);
    await addFoldersToBookmarks(
      [{ accountId: activeBookmark.accountId, tweetId: item.tweet.id }],
      fIds,
      { reviewedScope },
    );
    onNotify(`おすすめフォルダ ${fIds.length}件を適用しました`);
  };

  const handleApplyAllRecommendedTags = async () => {
    if (!item || !activeBookmark || recommendedTags.length === 0) return;
    const nextTagIds = Array.from(
      new Set([
        ...activeBookmark.tagIds,
        ...recommendedTags.map((r) => r.tag.id),
      ]),
    );
    onRecordUndo?.(`おすすめタグ ${recommendedTags.length}件を適用`, [
      activeBookmark,
    ]);
    await setBookmarkTags(activeBookmark.accountId, item.tweet.id, nextTagIds, {
      reviewedScope,
    });
    onNotify(`おすすめタグ ${recommendedTags.length}件を適用しました`);
  };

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

  const noteLinks = useMemo(() => extractUrls(noteDraft), [noteDraft]);

  const handleSelectAccountTab = (accId: string) => {
    void flushDirtyNote();
    noteUndoRecordedForKeyRef.current = null;
    setActiveAccountId(accId);
    const found = item?.bookmarks.find((b) => b.accountId === accId);
    const nextNote = found?.note ?? '';
    setNoteDraft(nextNote);
    if (found && tweetId) {
      lastSyncedNoteRef.current = {
        key: `${found.accountId}::${tweetId}`,
        value: nextNote,
      };
    }
    setNoteSaveState('idle');
    setNewFolderInput('');
    setTagInput('');
  };

  const updateDirtyNote = (next: string) => {
    if (!tweetId || !activeBookmark) return;
    const existing = dirtyNoteRef.current;
    if (
      existing &&
      existing.tweetId === tweetId &&
      existing.accountId === activeBookmark.accountId
    ) {
      existing.draft = next;
    } else {
      dirtyNoteRef.current = {
        tweetId,
        accountId: activeBookmark.accountId,
        initialBookmark: activeBookmark,
        draft: next,
      };
    }
  };

  const handleToggleReviewed = async () => {
    if (!item || !activeBookmark) return;
    const isShared = reviewedScope === 'shared';
    const currentReviewed = isShared
      ? (item.effectiveReviewed ?? activeBookmark.isReviewed)
      : activeBookmark.isReviewed;
    onRecordUndo?.(
      currentReviewed ? '未整理にする' : '整理済みにする',
      isShared ? (allBookmarksForTweet ?? item.bookmarks) : [activeBookmark],
    );
    await toggleBookmarkReviewed(
      activeBookmark.accountId,
      item.tweet.id,
      !currentReviewed,
      db,
      { sharedAcrossAccounts: isShared },
    );
  };

  const handleToggleFolder = async (folder: Folder) => {
    if (!item || !activeBookmark) return;
    const isRemoving = activeBookmark.folderIds.includes(folder.id);
    onRecordUndo?.(
      isRemoving
        ? `フォルダ「${folder.name}」から解除`
        : `フォルダ「${folder.name}」へ追加`,
      [activeBookmark],
    );
    const added = await toggleBookmarkFolder(
      activeBookmark.accountId,
      item.tweet.id,
      folder.id,
      { reviewedScope },
    );
    const hasAnyTweetMedia =
      item.tweet.media.length > 0 ||
      (item.tweet.quotedPost?.media?.length ?? 0) > 0;
    if (added && folder.autoVaultMedia && hasAnyTweetMedia) {
      onNotify(`「${folder.name}」の自動Vault保存を開始しました`);
    } else if (added && comiketEnabled && folder.autoSendToComiket) {
      onNotify(`「${folder.name}」の自動コミケ送信を開始しました`);
    }
  };

  const handleSubmitFolderInput = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!item || !activeBookmark || !trimmedFolderInput) return;
    const hasAnyTweetMedia =
      item.tweet.media.length > 0 ||
      (item.tweet.quotedPost?.media?.length ?? 0) > 0;
    if (exactFolderMatch) {
      if (!activeBookmark.folderIds.includes(exactFolderMatch.id)) {
        onRecordUndo?.(`フォルダ「${exactFolderMatch.name}」へ追加`, [
          activeBookmark,
        ]);
        await addFoldersToBookmarks(
          [{ accountId: activeBookmark.accountId, tweetId: item.tweet.id }],
          [exactFolderMatch.id],
          { reviewedScope },
        );
        if (exactFolderMatch.autoVaultMedia && hasAnyTweetMedia) {
          onNotify(`「${exactFolderMatch.name}」の自動Vault保存を開始しました`);
        } else if (comiketEnabled && exactFolderMatch.autoSendToComiket) {
          onNotify(`「${exactFolderMatch.name}」の自動コミケ送信を開始しました`);
        }
      }
      setNewFolderInput('');
      return;
    }
    onRecordUndo?.(`フォルダ「${trimmedFolderInput}」を作成し追加`, [
      activeBookmark,
    ]);
    const created = await createFolder({
      name: trimmedFolderInput,
      color: newFolderColor,
      accountId:
        defaultOrgCreationScope === 'current_account'
          ? activeBookmark.accountId
          : SHARED_ACCOUNT_ID,
    });
    await addFoldersToBookmarks(
      [{ accountId: activeBookmark.accountId, tweetId: item.tweet.id }],
      [created.id],
      { reviewedScope },
    );
    setNewFolderInput('');
    onNotify(`フォルダ「${created.name}」を作成し追加しました`);
  };

  const handleToggleTag = async (tag: Tag) => {
    if (!item || !activeBookmark) return;
    if (activeBookmark.tagIds.includes(tag.id)) {
      onRecordUndo?.(`#${tag.name} を解除`, [activeBookmark]);
      await setBookmarkTags(
        activeBookmark.accountId,
        item.tweet.id,
        activeBookmark.tagIds.filter((id) => id !== tag.id),
        { reviewedScope },
      );
      return;
    }
    onRecordUndo?.(`#${tag.name} を付与`, [activeBookmark]);
    await setBookmarkTags(
      activeBookmark.accountId,
      item.tweet.id,
      [...activeBookmark.tagIds, tag.id],
      { reviewedScope },
    );
  };

  const handleSubmitTagInput = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!item || !activeBookmark || !trimmedTagInput) return;
    if (exactTagMatch) {
      if (!activeBookmark.tagIds.includes(exactTagMatch.id)) {
        onRecordUndo?.(`#${exactTagMatch.name} を付与`, [activeBookmark]);
        await setBookmarkTags(
          activeBookmark.accountId,
          item.tweet.id,
          [...activeBookmark.tagIds, exactTagMatch.id],
          { reviewedScope },
        );
      }
      setTagInput('');
      return;
    }
    onRecordUndo?.(`#${trimmedTagInput} を作成し付与`, [activeBookmark]);
    const created = await createTag({
      name: trimmedTagInput,
      color: newTagColor,
      accountId:
        defaultOrgCreationScope === 'current_account'
          ? activeBookmark.accountId
          : SHARED_ACCOUNT_ID,
    });
    if (!activeBookmark.tagIds.includes(created.id)) {
      await setBookmarkTags(
        activeBookmark.accountId,
        item.tweet.id,
        [...activeBookmark.tagIds, created.id],
        { reviewedScope },
      );
    }
    setTagInput('');
    onNotify(`タグ「#${created.name}」を作成し追加しました`);
  };

  const handleCopyUrl = async () => {
    if (!item) return;
    try {
      await navigator.clipboard.writeText(item.tweet.url);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      // ignore clipboard error
    }
  };

  if (!item || !activeBookmark) return null;

  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const totalVaultSizeBytes = tweetVaultMetas.reduce(
    (sum, m) => sum + m.sizeBytes,
    0,
  );
  const quotedMediaList = item.tweet.quotedPost?.media ?? [];
  const totalMediaCount = item.tweet.media.length + quotedMediaList.length;
  const hasAnyMedia = totalMediaCount > 0;
  const firstQuotedVaultMeta =
    quotedMediaList.length > 0
      ? (tweetVaultMetas.find(
          (m) =>
            m.mediaIndex ===
            toQuotedVaultMediaIndex(quotedMediaList[0].index),
        ) ?? null)
      : null;
  const hasVaultMedia = tweetVaultMetas.length > 0;
  const authorProfileUrl = item.tweet.author.handle
    ? `https://x.com/${item.tweet.author.handle}`
    : null;

  return (
    <>
      {!(directLightboxOnly && lightboxOpen) && (
        <div
          onClick={handleRequestClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-3 sm:p-6"
        >
          <div
            ref={detailDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="ブックマーク詳細"
            onClick={(e) => e.stopPropagation()}
            className="relative flex max-h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-[#26262C] bg-[#141418] shadow-2xl lg:flex-row"
          >
            {/* 閉じるボタン */}
            <button
              type="button"
              onClick={handleRequestClose}
              aria-label="モーダルを閉じる"
              className="absolute top-3 right-3 z-20 rounded-full border border-[#26262C] bg-[#0A0A0C]/90 p-2 text-[#8E8E98] transition hover:border-[#3B82F6]/60 hover:text-[#F4F4F6]"
            >
              <X className="h-4 w-4" />
            </button>

            {/* 左ペイン (約65%): メディア・本文・アクションバー */}
            <div className="flex min-h-0 flex-1 flex-col border-b border-[#26262C] bg-[#0A0A0C] lg:w-[65%] lg:flex-none lg:border-r lg:border-b-0">
              <div className="flex-1 space-y-4 overflow-y-auto p-5 sm:p-6">
                <DetailMediaViewer
                  tweet={item.tweet}
                  mediaIndex={mediaIndex}
                  tweetVaultMetas={tweetVaultMetas}
                  onChangeMediaIndex={(idx) => {
                    setMediaIndex(idx);
                    setLightboxMediaIndex(idx);
                  }}
                  onOpenLightbox={() => {
                    setLightboxMediaIndex(mediaIndex);
                    setDirectLightboxOnly(false);
                    setLightboxOpen(true);
                  }}
                />

            {/* 投稿者 & 本文 */}
            <div className="space-y-3 rounded-xl border border-[#26262C] bg-[#141418] p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                {authorProfileUrl ? (
                  <a
                    href={authorProfileUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0 transition hover:opacity-85"
                  >
                    {item.tweet.author.avatarUrl && !avatarError ? (
                      <img
                        src={item.tweet.author.avatarUrl}
                        alt={item.tweet.author.handle}
                        onError={() => setAvatarError(true)}
                        className="h-10 w-10 rounded-full border border-[#26262C] object-cover"
                      />
                    ) : (
                      <div className="flex h-10 w-10 items-center justify-center rounded-full border border-[#26262C] bg-[#1A1A20] text-sm font-bold text-[#3B82F6]">
                        {(
                          item.tweet.author.name ||
                          item.tweet.author.handle ||
                          'X'
                        )
                          .slice(0, 1)
                          .toUpperCase()}
                      </div>
                    )}
                  </a>
                ) : item.tweet.author.avatarUrl && !avatarError ? (
                  <img
                    src={item.tweet.author.avatarUrl}
                    alt={item.tweet.author.handle}
                    onError={() => setAvatarError(true)}
                    className="h-10 w-10 rounded-full border border-[#26262C] object-cover"
                  />
                ) : (
                  <div className="flex h-10 w-10 items-center justify-center rounded-full border border-[#26262C] bg-[#1A1A20] text-sm font-bold text-[#3B82F6]">
                    {(
                      item.tweet.author.name ||
                      item.tweet.author.handle ||
                      'X'
                    )
                      .slice(0, 1)
                      .toUpperCase()}
                  </div>
                )}

                <div>
                  {authorProfileUrl ? (
                    <a
                      href={authorProfileUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block text-sm font-semibold text-[#F4F4F6] hover:text-[#93C5FD] hover:underline"
                    >
                      {item.tweet.author.name}
                    </a>
                  ) : (
                    <div className="text-sm font-semibold text-[#F4F4F6]">
                      {item.tweet.author.name}
                    </div>
                  )}
                  {authorProfileUrl ? (
                    <a
                      href={authorProfileUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs text-[#8E8E98] hover:text-[#93C5FD] hover:underline"
                    >
                      @{item.tweet.author.handle}
                    </a>
                  ) : (
                    <div className="text-xs text-[#8E8E98]">
                      @{item.tweet.author.handle}
                    </div>
                  )}
                </div>
                </div>

                <Tooltip label="Xで開く" position="top">
                  <a
                    href={item.tweet.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="Xで開く"
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#26262C] bg-[#0A0A0C] text-[#8E8E98] transition hover:border-[#3B82F6]/60 hover:bg-[#1A1A20] hover:text-[#F4F4F6]"
                  >
                    <ExternalLink className="h-4 w-4" />
                  </a>
                </Tooltip>
              </div>

              {item.tweet.text && (
                <p className="text-sm leading-relaxed whitespace-pre-wrap break-words text-[#F4F4F6]">
                  {renderTextWithLinks(item.tweet.text)}
                </p>
              )}

              {item.tweet.quotedPost && (
                <div
                  role="link"
                  tabIndex={0}
                  onClick={(e) => {
                    const target = e.target as HTMLElement | null;
                    if (target?.closest('a, button')) return;
                    const selectionText =
                      window.getSelection?.()?.toString() ?? '';
                    if (selectionText.length > 0) return;
                    window.open(
                      item.tweet.quotedPost!.url,
                      '_blank',
                      'noopener,noreferrer',
                    );
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      window.open(
                        item.tweet.quotedPost!.url,
                        '_blank',
                        'noopener,noreferrer',
                      );
                    }
                  }}
                  className="flex cursor-pointer items-start gap-3 rounded-lg border border-[#26262C] bg-[#0A0A0C] p-3.5 transition hover:border-[#3B82F6]/50"
                >
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex items-center gap-1.5 text-xs">
                      <span className="truncate font-semibold text-[#F4F4F6]">
                        {item.tweet.quotedPost.authorName}
                      </span>
                      <span className="truncate text-[#8E8E98]">
                        @{item.tweet.quotedPost.authorHandle}
                      </span>
                    </div>
                    {item.tweet.quotedPost.text && (
                      <p className="text-xs leading-relaxed whitespace-pre-wrap break-words text-[#8E8E98]">
                        {renderTextWithLinks(item.tweet.quotedPost.text)}
                      </p>
                    )}
                  </div>
                  <QuotedMediaPreview
                    quotedPost={item.tweet.quotedPost}
                    vaultMeta={firstQuotedVaultMeta}
                    size="md"
                    onClick={
                      item.tweet.quotedPost.media?.[0]?.type === 'photo'
                        ? (e) => {
                            e.stopPropagation();
                            setLightboxMediaIndex(toQuotedVaultMediaIndex(0));
                            setDirectLightboxOnly(false);
                            setLightboxOpen(true);
                          }
                        : undefined
                    }
                  />
                </div>
              )}
            </div>
          </div>

          {/* 下部アクションバー */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#26262C] bg-[#141418] px-5 py-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {hasAnyMedia && (
                <>
                  {item.tweet.media.length > 0 ? (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          onDownloadMedia(
                            item,
                            currentMedia ? currentMedia.index : undefined,
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1.5 text-xs font-medium text-[#F4F4F6] transition hover:border-[#3B82F6]/60 hover:bg-[#1A1A20]"
                      >
                        <Download className="h-3.5 w-3.5" />
                        ダウンロード
                      </button>

                      {totalMediaCount > 1 && (
                        <button
                          type="button"
                          onClick={() => onDownloadMedia(item)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1.5 text-xs font-medium text-[#8E8E98] transition hover:border-[#3B82F6]/60 hover:text-[#F4F4F6]"
                        >
                          全{totalMediaCount}枚DL
                        </button>
                      )}
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onDownloadMedia(item)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1.5 text-xs font-medium text-[#F4F4F6] transition hover:border-[#3B82F6]/60 hover:bg-[#1A1A20]"
                    >
                      <Download className="h-3.5 w-3.5" />
                      ダウンロード
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={isVaultBusy}
                    onClick={() => onToggleVault(item)}
                    title={
                      hasVaultMedia
                        ? 'Vault保存済み（クリックで削除確認）'
                        : '原本メディアをローカル Vault へ保存'
                    }
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                      hasVaultMedia
                        ? 'border-[#10B981]/50 bg-[#10B981]/15 text-[#10B981] hover:border-red-500/40 hover:bg-red-500/15 hover:text-red-400'
                        : 'border-[#26262C] bg-[#0A0A0C] text-[#F4F4F6] hover:border-[#10B981]/60 hover:text-[#10B981]'
                    }`}
                  >
                    {isVaultBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Lock className="h-3.5 w-3.5" />
                    )}
                    {hasVaultMedia ? 'Vault保存済' : 'Vault保存'}
                  </button>
                </>
              )}

              {comiketEnabled && onSendComiket && (
                <button
                  type="button"
                  disabled={isComiketBusy}
                  onClick={() => onSendComiket(item)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
                    activeBookmark.externalExports?.comiket
                      ? 'border-[#10B981]/50 bg-[#10B981]/15 text-[#10B981] hover:bg-[#10B981]/25'
                      : 'border-[#26262C] bg-[#0A0A0C] text-[#F4F4F6] hover:border-[#10B981]/60 hover:text-[#10B981]'
                  }`}
                >
                  {isComiketBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Ticket className="h-3.5 w-3.5" />
                  )}
                  {activeBookmark.externalExports?.comiket
                    ? `コミケ再送信 (${activeBookmark.externalExports.comiket.event || '済'})`
                    : 'コミケツールへ送信'}
                </button>
              )}

              <button
                type="button"
                onClick={handleCopyUrl}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1.5 text-xs font-medium text-[#F4F4F6] transition hover:border-[#3B82F6]/60 hover:bg-[#1A1A20]"
              >
                {copiedUrl ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-[#10B981]" />
                    コピー済み
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    URL
                  </>
                )}
              </button>

              {activeBookmark.status !== 'active' ? (
                <button
                  type="button"
                  onClick={() =>
                    onSetStatus(
                      activeBookmark.accountId,
                      item.tweet.id,
                      'active',
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#10B981]/50 bg-[#10B981]/15 px-2.5 py-1.5 text-xs font-medium text-[#10B981] transition hover:bg-[#10B981]/25"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {activeBookmark.status === 'archived' ||
                  activeBookmark.status === 'trashed'
                    ? '復元'
                    : '非表示解除'}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      onSetStatus(
                        activeBookmark.accountId,
                        item.tweet.id,
                        'archived',
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1.5 text-xs font-medium text-[#8E8E98] transition hover:border-amber-500/50 hover:text-amber-300"
                  >
                    <Archive className="h-3.5 w-3.5" />
                    アーカイブ
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onSetStatus(
                        activeBookmark.accountId,
                        item.tweet.id,
                        'hidden',
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1.5 text-xs font-medium text-[#8E8E98] transition hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]"
                  >
                    <EyeOff className="h-3.5 w-3.5" />
                    非表示
                  </button>
                </>
              )}

              {activeBookmark.status === 'trashed' ? (
                <button
                  type="button"
                  onClick={() =>
                    onRequestDeleteLocal(activeBookmark.accountId, item.tweet.id)
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-500/15 px-2.5 py-1.5 text-xs font-medium text-red-300 transition hover:bg-red-500/25"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  完全削除
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    onSetStatus(
                      activeBookmark.accountId,
                      item.tweet.id,
                      'trashed',
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1.5 text-xs font-medium text-[#8E8E98] transition hover:border-red-500/50 hover:text-red-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  削除
                </button>
              )}
            </div>

            {(() => {
              const displayReviewed =
                reviewedScope === 'shared'
                  ? (item.effectiveReviewed ?? activeBookmark.isReviewed)
                  : activeBookmark.isReviewed;
              return (
                <button
                  type="button"
                  onClick={handleToggleReviewed}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    displayReviewed
                      ? 'border border-[#10B981]/40 bg-[#10B981]/15 text-[#10B981]'
                      : 'border border-[#26262C] bg-[#0A0A0C] text-[#8E8E98] hover:border-[#3B82F6]/60 hover:text-[#F4F4F6]'
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {displayReviewed ? '整理済み' : '未整理'}
                </button>
              );
            })()}
          </div>
        </div>

        {/* 右ペイン (約35%) */}
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-[#141418] p-5 sm:p-6 lg:w-[35%] lg:flex-none">
          <div className="space-y-4">
            <div className="pr-8">
              <h3 className="text-xs font-semibold tracking-wider text-[#8E8E98] uppercase">
                アカウント別整理データ
              </h3>
              {item.bookmarks.length > 1 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {item.bookmarks.map((bm) => {
                    const acc = accountMap.get(bm.accountId);
                    const isSelected = bm.accountId === activeBookmark.accountId;
                    return (
                      <button
                        key={bm.accountId}
                        type="button"
                        onClick={() => handleSelectAccountTab(bm.accountId)}
                        className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                          isSelected
                            ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#F4F4F6]'
                            : 'border-[#26262C] bg-[#0A0A0C] text-[#8E8E98] hover:text-[#F4F4F6]'
                        }`}
                      >
                        @{acc?.handle || bm.accountId}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* フォルダ・タグ着脱（検索・新規作成統合） */}
            {(
              [
                {
                  key: 'folder',
                  icon: <FolderIcon className="h-3.5 w-3.5 text-[#3B82F6]" />,
                  title: 'フォルダ',
                  assignedCount: accountFolders.filter((f) =>
                    activeBookmark.folderIds.includes(f.id),
                  ).length,
                  totalCount: accountFolders.length,
                  inputValue: newFolderInput,
                  onInputChange: setNewFolderInput,
                  placeholder: 'フォルダを検索・新規作成...',
                  color: newFolderColor,
                  onColorChange: setNewFolderColor,
                  canCreate: canCreateFolder,
                  hasQueryMatch: hasMatchingFolder,
                  trimmedQuery: trimmedFolderInput,
                  onSubmit: handleSubmitFolderInput,
                  emptyMessage: 'フォルダがありません（上の欄から作成）',
                  recommendedItems: !trimmedFolderInput
                    ? recommendedFolders.map(
                        ({ folder, tier, reason, detail, source }): SmartRecChipItem => ({
                          id: folder.id,
                          kind: 'folder',
                          label: folder.name,
                          color: folder.color,
                          tier,
                          reason,
                          detail,
                          source,
                          autoVaultMedia: folder.autoVaultMedia,
                          onClick: () => void handleToggleFolder(folder),
                        }),
                      )
                    : [],
                  onApplyAllRecommended: () =>
                    void handleApplyAllRecommendedFolders(),
                  items: matchingFolders.map((folder) => ({
                    id: folder.id,
                    label: folder.name,
                    color: folder.color,
                    assigned: activeBookmark.folderIds.includes(folder.id),
                    autoVaultMedia: folder.autoVaultMedia,
                    onClick: () => void handleToggleFolder(folder),
                  })),
                  assignedOtherItems: assignedOtherFolders.map((folder) => ({
                    id: folder.id,
                    label: folder.name,
                    color: folder.color,
                    assigned: true,
                    autoVaultMedia: folder.autoVaultMedia,
                    onClick: () => void handleToggleFolder(folder),
                  })),
                },
                {
                  key: 'tag',
                  icon: <TagIcon className="h-3.5 w-3.5 text-[#3B82F6]" />,
                  title: 'タグ',
                  assignedCount: accountTags.filter((t) =>
                    activeBookmark.tagIds.includes(t.id),
                  ).length,
                  totalCount: accountTags.length,
                  inputValue: tagInput,
                  onInputChange: setTagInput,
                  placeholder: 'タグを検索・新規作成...',
                  color: newTagColor,
                  onColorChange: setNewTagColor,
                  canCreate: canCreateTag,
                  hasQueryMatch: hasMatchingTag,
                  trimmedQuery: trimmedTagInput,
                  onSubmit: handleSubmitTagInput,
                  emptyMessage: 'タグがありません（上の欄から作成）',
                  recommendedItems: !trimmedTagInput
                    ? recommendedTags.map(
                        ({ tag, tier, reason, detail, source }): SmartRecChipItem => ({
                          id: tag.id,
                          kind: 'tag',
                          label: `#${tag.name}`,
                          color: tag.color,
                          tier,
                          reason,
                          detail,
                          source,
                          autoVaultMedia: false,
                          onClick: () => void handleToggleTag(tag),
                        }),
                      )
                    : [],
                  onApplyAllRecommended: () =>
                    void handleApplyAllRecommendedTags(),
                  items: matchingTags.map((tag) => ({
                    id: tag.id,
                    label: `#${tag.name}`,
                    color: tag.color,
                    assigned: activeBookmark.tagIds.includes(tag.id),
                    autoVaultMedia: false,
                    onClick: () => void handleToggleTag(tag),
                  })),
                  assignedOtherItems: assignedOtherTags.map((tag) => ({
                    id: tag.id,
                    label: `#${tag.name}`,
                    color: tag.color,
                    assigned: true,
                    autoVaultMedia: false,
                    onClick: () => void handleToggleTag(tag),
                  })),
                },
              ] as const
            ).map((section) => (
              <div
                key={section.key}
                className="space-y-2.5 rounded-xl border border-[#26262C] bg-[#0A0A0C]/40 p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F4F4F6]">
                    {section.icon}
                    <span>{section.title}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    {section.key === 'tag' && onTagSortModeChange && (
                      <select
                        value={tagSortMode}
                        onChange={(e) =>
                          onTagSortModeChange(e.target.value as TagSortMode)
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
                    )}
                    <span className="text-[11px] text-[#8E8E98]">
                      {section.assignedCount > 0
                        ? `${section.assignedCount} / ${section.totalCount}`
                        : `${section.totalCount}件`}
                    </span>
                  </div>
                </div>

                <form
                  onSubmit={(e) => void section.onSubmit(e)}
                  className="flex items-center gap-1.5"
                >
                  <OrgSearchInput
                    value={section.inputValue}
                    onChange={section.onInputChange}
                    placeholder={section.placeholder}
                  />

                  <ColorWheelPicker
                    value={section.color}
                    onChange={section.onColorChange}
                    size="xs"
                  />
                  <button
                    type="submit"
                    aria-disabled={!section.canCreate}
                    onMouseDown={(e) => e.preventDefault()}
                    title="新規作成して追加"
                    className={`inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#3B82F6] px-2.5 py-1.5 text-xs font-medium text-white transition ${
                      section.canCreate
                        ? 'hover:bg-[#2563EB]'
                        : 'cursor-not-allowed opacity-40'
                    }`}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    作成
                  </button>
                </form>

                <div
                  className={`${
                    section.key === 'tag' && tagSortMode === 'by_folder'
                      ? 'max-h-56'
                      : 'max-h-44'
                  } space-y-1.5 overflow-y-auto rounded-lg border border-[#26262C]/80 bg-[#0A0A0C] p-2`}
                >
                  {!section.trimmedQuery &&
                    (section.recommendedItems.length > 0 || aiEnabled) && (
                      <SmartRecommendationsStrip
                        title={
                          section.key === 'folder'
                            ? 'おすすめフォルダ'
                            : 'おすすめタグ'
                        }
                        items={section.recommendedItems}
                        aiEnabled={aiEnabled}
                        aiLoading={aiLoading}
                        aiApplied={aiApplied}
                        onRunAiSuggest={() => void runAiSuggest(aiApplied)}
                        onApplyAll={section.onApplyAllRecommended}
                        compact
                      />
                    )}
                  {section.items.length > 0 &&
                    (section.key === 'tag' && tagSortMode === 'by_folder' ? (
                      <div className="space-y-2">
                        {groupTagsByFolder(matchingTags, accountFolders).map(
                          (group) => (
                            <div
                              key={group.key}
                              className="space-y-1.5 rounded-lg border border-[#26262C]/70 bg-[#141418]/45 p-1.5"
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
                                {group.tags.map((tag) => {
                                  const assigned =
                                    activeBookmark.tagIds.includes(tag.id);
                                  return (
                                    <button
                                      key={`${group.key}::${tag.id}`}
                                      type="button"
                                      onClick={() => void handleToggleTag(tag)}
                                      className={`group/chip inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                                        assigned
                                          ? 'border-[#3B82F6] bg-[#3B82F6]/20 text-[#F4F4F6] hover:border-red-500/50 hover:bg-red-500/10'
                                          : 'border-[#26262C] bg-[#141418] text-[#8E8E98] hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]'
                                      }`}
                                    >
                                      <span
                                        className="h-2 w-2 shrink-0 rounded-full"
                                        style={{ backgroundColor: tag.color }}
                                      />
                                      <span className="max-w-[180px] truncate">
                                        #{tag.name}
                                      </span>
                                      {assigned && (
                                        <X className="h-3 w-3 shrink-0 text-[#8E8E98] group-hover/chip:text-red-400" />
                                      )}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          ),
                        )}
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {section.items.map((chip) => (
                          <button
                            key={chip.id}
                            type="button"
                            onClick={chip.onClick}
                            className={`group/chip inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                              chip.assigned
                                ? 'border-[#3B82F6] bg-[#3B82F6]/20 text-[#F4F4F6] hover:border-red-500/50 hover:bg-red-500/10'
                                : 'border-[#26262C] bg-[#141418] text-[#8E8E98] hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]'
                            }`}
                          >
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: chip.color }}
                            />
                            <span className="max-w-[180px] truncate">
                              {chip.label}
                            </span>
                            {chip.autoVaultMedia && (
                              <Lock className="h-2.5 w-2.5 shrink-0 text-[#10B981]" />
                            )}
                            {chip.assigned && (
                              <X className="h-3 w-3 shrink-0 text-[#8E8E98] group-hover/chip:text-red-400" />
                            )}
                          </button>
                        ))}
                      </div>
                    ))}
                  {!section.hasQueryMatch && section.canCreate && (
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => void section.onSubmit()}
                      className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-[#3B82F6]/50 bg-[#3B82F6]/10 px-2.5 py-2 text-xs font-medium text-[#93C5FD] transition hover:bg-[#3B82F6]/20"
                    >
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: section.color }}
                      />
                      <Plus className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">
                        「{section.trimmedQuery}」を新規作成して追加
                      </span>
                    </button>
                  )}
                  {section.assignedOtherItems.length > 0 && (
                    <div className="space-y-1 border-t border-[#26262C]/80 pt-1.5">
                      <div className="text-[10px] font-medium text-[#8E8E98]">
                        付与済み
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {section.assignedOtherItems.map((chip) => (
                          <button
                            key={chip.id}
                            type="button"
                            onClick={chip.onClick}
                            className="group/chip inline-flex max-w-full items-center gap-1.5 rounded-lg border border-[#3B82F6] bg-[#3B82F6]/20 px-2.5 py-1 text-xs font-medium text-[#F4F4F6] transition hover:border-red-500/50 hover:bg-red-500/10"
                          >
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: chip.color }}
                            />
                            <span className="max-w-[180px] truncate">
                              {chip.label}
                            </span>
                            {chip.autoVaultMedia && (
                              <Lock className="h-2.5 w-2.5 shrink-0 text-[#10B981]" />
                            )}
                            <X className="h-3 w-3 shrink-0 text-[#8E8E98] group-hover/chip:text-red-400" />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {section.items.length === 0 &&
                    section.assignedOtherItems.length === 0 &&
                    !section.canCreate && (
                      <p className="py-2 text-center text-[11px] text-[#8E8E98]">
                        {section.emptyMessage}
                      </p>
                    )}
                </div>
              </div>
            ))}

            {/* 個人メモ */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="mvx-note-textarea"
                  className="text-xs font-semibold text-[#F4F4F6]"
                >
                  個人メモ
                </label>
                {noteSaveState === 'saving' ? (
                  <span className="text-[11px] text-[#8E8E98]">保存中...</span>
                ) : noteSaveState === 'saved' ? (
                  <span className="text-[11px] font-medium text-[#10B981]">
                    保存済
                  </span>
                ) : null}
              </div>
              <textarea
                id="mvx-note-textarea"
                value={noteDraft}
                onFocus={() => {
                  noteFocusedRef.current = true;
                  noteComposingRef.current = false;
                }}
                onCompositionStart={() => {
                  noteComposingRef.current = true;
                  if (noteDebounceTimerRef.current !== null) {
                    window.clearTimeout(noteDebounceTimerRef.current);
                    noteDebounceTimerRef.current = null;
                  }
                }}
                onCompositionEnd={(e) => {
                  noteComposingRef.current = false;
                  const next = e.currentTarget.value;
                  setNoteDraft(next);
                  updateDirtyNote(next);
                  scheduleDebouncedNoteSave();
                }}
                onChange={(e) => {
                  const next = e.target.value;
                  setNoteDraft(next);
                  updateDirtyNote(next);
                  if (!noteComposingRef.current) {
                    scheduleDebouncedNoteSave();
                  }
                }}
                onBlur={() => {
                  noteFocusedRef.current = false;
                  noteComposingRef.current = false;
                  void flushDirtyNote();
                  noteUndoRecordedForKeyRef.current = null;
                }}
                rows={4}
                placeholder="このブックマークに関するメモを入力（入力終了後に自動保存されます）..."
                className="w-full rounded-xl border border-[#26262C] bg-[#0A0A0C] p-3 text-sm text-[#F4F4F6] placeholder-[#8E8E98] outline-none transition focus:border-[#3B82F6]"
              />
              {noteLinks.length > 0 && (
                <div className="space-y-1 rounded-lg border border-[#26262C] bg-[#0A0A0C]/60 p-2">
                  <div className="text-[10px] font-semibold text-[#8E8E98]">
                    メモ内リンク
                  </div>
                  {noteLinks.map((url) => (
                    <a
                      key={url}
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block truncate text-[11px] text-[#93C5FD] hover:underline"
                    >
                      {url}
                    </a>
                  ))}
                </div>
              )}
            </div>

            {/* メタデータ */}
            <div className="space-y-2 border-t border-[#26262C] pt-4 text-xs">
              <h4 className="font-semibold tracking-wider text-[#8E8E98] uppercase">
                メタデータ
              </h4>
              <dl className="space-y-2">
                <div className="flex justify-between gap-2">
                  <dt className="text-[#8E8E98]">ポストID</dt>
                  <dd className="font-mono text-[#F4F4F6]">{item.tweet.id}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-[#8E8E98]">投稿日時</dt>
                  <dd className="text-[#F4F4F6]">
                    {FULL_DATE_FORMATTER.format(item.tweet.createdAt)}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-[#8E8E98]">取り込み日時</dt>
                  <dd className="text-[#F4F4F6]">
                    {FULL_DATE_FORMATTER.format(activeBookmark.bookmarkedAt)}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-[#8E8E98]">Vault</dt>
                  <dd className="text-[#F4F4F6]">
                    {hasVaultMedia ? (
                      <span className="text-[#10B981]">
                        保存済 ({tweetVaultMetas.length}/{totalMediaCount} ·{' '}
                        {formatBytes(totalVaultSizeBytes)})
                      </span>
                    ) : (
                      <span className="text-[#8E8E98]">未保存</span>
                    )}
                  </dd>
                </div>
                {item.vaultSavedAt && (
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#8E8E98]">Vault保存日時</dt>
                    <dd className="text-[#F4F4F6]">
                      {FULL_DATE_FORMATTER.format(item.vaultSavedAt)}
                    </dd>
                  </div>
                )}
                {comiketEnabled && (
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#8E8E98]">コミケ連携</dt>
                    <dd className="flex items-center gap-2 text-[#F4F4F6]">
                      {activeBookmark.externalExports?.comiket ? (
                        <>
                          <span className="text-[#10B981]">
                            {activeBookmark.externalExports.comiket.event || '送信済'} ·{' '}
                            {FULL_DATE_FORMATTER.format(
                              activeBookmark.externalExports.comiket.exportedAt,
                            )}
                          </span>
                          {onClearComiketFlag && (
                            <button
                              type="button"
                              onClick={() => onClearComiketFlag(item)}
                              className="rounded border border-rose-500/40 bg-rose-500/10 px-1.5 py-0.5 text-[10px] font-medium text-rose-300 transition hover:bg-rose-500/20"
                            >
                              解除
                            </button>
                          )}
                        </>
                      ) : (
                        <span className="text-[#8E8E98]">未送信</span>
                      )}
                    </dd>
                  </div>
                )}
                <div className="flex flex-col gap-1 pt-1">
                  <dt className="text-[#8E8E98]">保存先アカウント</dt>
                  <dd className="flex flex-wrap gap-1">
                    {item.accountIds.map((id) => {
                      const acc = accountMap.get(id);
                      return (
                        <span
                          key={id}
                          className="rounded-md border border-[#26262C] bg-[#0A0A0C] px-2 py-0.5 text-[11px] text-[#F4F4F6]"
                        >
                          @{acc?.handle || id}
                        </span>
                      );
                    })}
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        </div>
          </div>
        </div>
      )}

      {lightboxOpen && (
        <DetailLightbox
          tweet={item.tweet}
          mediaIndex={lightboxMediaIndex}
          tweetVaultMetas={tweetVaultMetas}
          showThumbnails={lightboxShowThumbnails}
          onChangeMediaIndex={(nextIdx) => {
            setLightboxMediaIndex(nextIdx);
            if (nextIdx >= 0) {
              setMediaIndex(nextIdx);
            }
          }}
          onClose={handleCloseLightbox}
        />
      )}
    </>
  );
});
