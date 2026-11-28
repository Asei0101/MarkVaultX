import JSZip from 'jszip';
import {
  formatDownloadFilename,
  getQuotedVaultMediaKey,
} from '../../background/mediaDownloader';
import { db, type MarkVaultDB } from '../../db/dexie';
import { getExtensionFromMedia, readVaultFile } from '../../db/opfsVault';
import { getAppSettings } from '../../db/settings';
import type {
  Account,
  Folder,
  MergedBookmarkItem,
  QuotedPost,
  Tag,
  TweetEntity,
  TweetMediaItem,
} from '../../types';

export interface ResolvedMediaBlob {
  blob: Blob;
  mimeType: string;
  ext: string;
  source: 'vault' | 'online' | 'thumbnail';
}

export class MediaZipAbortError extends Error {
  constructor(message = 'メディアZIPの作成をキャンセルしました') {
    super(message);
    this.name = 'MediaZipAbortError';
  }
}

export function isMediaZipAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof MediaZipAbortError) return true;
  if (typeof DOMException !== 'undefined' && err instanceof DOMException && err.name === 'AbortError') {
    return true;
  }
  return (
    typeof err === 'object' &&
    'name' in err &&
    (err as { name?: string }).name === 'AbortError'
  );
}

function throwIfZipAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new MediaZipAbortError();
  }
}

async function resolveMediaBlobByKeys(
  vaultKey: string,
  thumbnailKey: string,
  media: TweetMediaItem,
  database: MarkVaultDB,
  vaultReader: (opfsPath: string) => Promise<File | null>,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
): Promise<ResolvedMediaBlob | null> {
  throwIfZipAborted(signal);

  // 1. OPFS Media Vault 優先
  const vaultMeta = await database.mediaVaultMeta.get(vaultKey);
  if (vaultMeta) {
    const file = await vaultReader(vaultMeta.opfsPath);
    throwIfZipAborted(signal);
    if (file && file.size > 0) {
      const mimeType = vaultMeta.mimeType || file.type || 'application/octet-stream';
      const ext = getExtensionFromMedia(
        mimeType,
        vaultMeta.opfsPath,
        media.type,
      );
      return { blob: file, mimeType, ext, source: 'vault' };
    }
  }

  // 2. オンライン URL から直接取得
  const targetUrl = media.url || media.thumbnailUrl;
  if (targetUrl) {
    try {
      const res = await fetchFn(targetUrl, signal ? { signal } : undefined);
      throwIfZipAborted(signal);
      if (res.ok) {
        const blob = await res.blob();
        throwIfZipAborted(signal);
        if (blob.size > 0) {
          const mimeType =
            blob.type || res.headers.get('content-type') || 'application/octet-stream';
          const ext = getExtensionFromMedia(mimeType, targetUrl, media.type);
          return { blob, mimeType, ext, source: 'online' };
        }
      }
    } catch (err) {
      if (signal?.aborted || isMediaZipAbortError(err)) {
        throw err instanceof MediaZipAbortError ? err : new MediaZipAbortError();
      }
      // fallback to thumbnail cache
    }
  }

  throwIfZipAborted(signal);

  // 3. IndexedDB thumbnailCache フォールバック
  const thumb = await database.thumbnailCache.get(thumbnailKey);
  if (thumb && thumb.blob.size > 0) {
    const mimeType = thumb.blob.type || 'image/webp';
    const ext = getExtensionFromMedia(mimeType, media.thumbnailUrl, 'photo');
    return { blob: thumb.blob, mimeType, ext, source: 'thumbnail' };
  }

  return null;
}

export async function resolveMediaBlob(
  tweet: TweetEntity,
  media: TweetMediaItem,
  database: MarkVaultDB = db,
  vaultReader: (opfsPath: string) => Promise<File | null> = readVaultFile,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<ResolvedMediaBlob | null> {
  const key = `${tweet.id}_${media.index}`;
  return resolveMediaBlobByKeys(key, key, media, database, vaultReader, fetchFn, signal);
}

export async function resolveQuotedMediaBlob(
  parentTweetId: string,
  quotedPost: QuotedPost,
  media: TweetMediaItem,
  database: MarkVaultDB = db,
  vaultReader: (opfsPath: string) => Promise<File | null> = readVaultFile,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<ResolvedMediaBlob | null> {
  return resolveMediaBlobByKeys(
    getQuotedVaultMediaKey(parentTweetId, media.index),
    `${quotedPost.id}_${media.index}`,
    media,
    database,
    vaultReader,
    fetchFn,
    signal,
  );
}

export async function triggerBlobDownload(
  blob: Blob,
  filename: string,
): Promise<void> {
  const objectUrl = URL.createObjectURL(blob);

  if (typeof chrome !== 'undefined' && chrome.downloads?.download) {
    try {
      await chrome.downloads.download({
        url: objectUrl,
        filename,
        conflictAction: 'uniquify',
        saveAs: false,
      });
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 15000);
    }
    return;
  }

  try {
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
  }
}

export async function downloadSingleMedia(
  tweet: TweetEntity,
  mediaIndex: number,
  template?: string,
): Promise<boolean> {
  const media = tweet.media.find((m) => m.index === mediaIndex) ?? tweet.media[0];
  if (!media) return false;

  const resolved = await resolveMediaBlob(tweet, media);
  if (!resolved) return false;

  const activeTemplate =
    template ?? (await getAppSettings()).downloadFilenameTemplate;
  const filename = formatDownloadFilename(activeTemplate, {
    authorHandle: tweet.author.handle,
    tweetId: tweet.id,
    index: media.index,
    ext: resolved.ext,
  });

  await triggerBlobDownload(resolved.blob, filename);
  return true;
}

export async function downloadTweetAllMedia(
  tweet: TweetEntity,
  template?: string,
): Promise<{ downloadedCount: number; failedCount: number }> {
  const quotedMedia = tweet.quotedPost?.media ?? [];
  if (tweet.media.length === 0 && quotedMedia.length === 0) {
    return { downloadedCount: 0, failedCount: 0 };
  }

  const activeTemplate =
    template ?? (await getAppSettings()).downloadFilenameTemplate;

  let downloadedCount = 0;
  let failedCount = 0;

  for (const media of tweet.media) {
    const ok = await downloadSingleMedia(tweet, media.index, activeTemplate);
    if (ok) {
      downloadedCount += 1;
    } else {
      failedCount += 1;
    }
  }

  if (tweet.quotedPost && quotedMedia.length > 0) {
    for (const media of quotedMedia) {
      const resolved = await resolveQuotedMediaBlob(
        tweet.id,
        tweet.quotedPost,
        media,
      );
      if (!resolved) {
        failedCount += 1;
        continue;
      }
      const filename = formatDownloadFilename(activeTemplate, {
        authorHandle: tweet.quotedPost.authorHandle || tweet.author.handle,
        tweetId: tweet.quotedPost.id,
        index: media.index,
        ext: resolved.ext,
      });
      await triggerBlobDownload(resolved.blob, filename);
      downloadedCount += 1;
    }
  }

  return { downloadedCount, failedCount };
}

export interface BuildMediaZipOptions {
  template?: string;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  onCompressProgress?: (percent: number) => void;
  resolveBlobFn?: (
    tweet: TweetEntity,
    media: TweetMediaItem,
  ) => Promise<ResolvedMediaBlob | null>;
}

export async function buildMediaZipBlob(
  tweets: TweetEntity[],
  options: BuildMediaZipOptions = {},
): Promise<{ blob: Blob; fileCount: number; failedCount: number }> {
  throwIfZipAborted(options.signal);

  const template =
    options.template ?? '{author_handle}_{tweet_id}_{index}.{ext}';

  const tasks: Array<{
    tweet: TweetEntity;
    quotedPost?: QuotedPost;
    media: TweetMediaItem;
    authorHandle: string;
    tweetIdForName: string;
  }> = [];
  for (const tweet of tweets) {
    for (const media of tweet.media) {
      tasks.push({
        tweet,
        media,
        authorHandle: tweet.author.handle,
        tweetIdForName: tweet.id,
      });
    }
    if (tweet.quotedPost?.media && tweet.quotedPost.media.length > 0) {
      for (const media of tweet.quotedPost.media) {
        tasks.push({
          tweet,
          quotedPost: tweet.quotedPost,
          media,
          authorHandle: tweet.quotedPost.authorHandle || tweet.author.handle,
          tweetIdForName: tweet.quotedPost.id,
        });
      }
    }
  }

  const zip = new JSZip();
  let fileCount = 0;
  let failedCount = 0;
  let done = 0;
  const usedNames = new Set<string>();

  for (const task of tasks) {
    throwIfZipAborted(options.signal);
    const resolved = options.resolveBlobFn
      ? await options.resolveBlobFn(task.tweet, task.media)
      : task.quotedPost
        ? await resolveQuotedMediaBlob(
            task.tweet.id,
            task.quotedPost,
            task.media,
            db,
            readVaultFile,
            fetch,
            options.signal,
          )
        : await resolveMediaBlob(
            task.tweet,
            task.media,
            db,
            readVaultFile,
            fetch,
            options.signal,
          );
    throwIfZipAborted(options.signal);
    if (resolved) {
      let filename = formatDownloadFilename(template, {
        authorHandle: task.authorHandle,
        tweetId: task.tweetIdForName,
        index: task.media.index,
        ext: resolved.ext,
      });
      if (usedNames.has(filename)) {
        const dotIdx = filename.lastIndexOf('.');
        const base = dotIdx >= 0 ? filename.slice(0, dotIdx) : filename;
        const ext = dotIdx >= 0 ? filename.slice(dotIdx) : '';
        let suffix = 2;
        while (usedNames.has(`${base}_${suffix}${ext}`)) suffix += 1;
        filename = `${base}_${suffix}${ext}`;
      }
      usedNames.add(filename);
      zip.file(filename, resolved.blob);
      fileCount += 1;
    } else {
      failedCount += 1;
    }
    done += 1;
    options.onProgress?.(done, tasks.length);
  }

  throwIfZipAborted(options.signal);
  const blob = await zip.generateAsync({ type: 'blob' }, (metadata) => {
    if (options.signal?.aborted) {
      throw new MediaZipAbortError();
    }
    options.onCompressProgress?.(Math.round(metadata.percent));
  });
  throwIfZipAborted(options.signal);
  return { blob, fileCount, failedCount };
}

export interface DownloadTweetsAsZipOptions {
  onProgress?: (done: number, total: number) => void;
  onCompressProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

export async function downloadTweetsAsZip(
  tweets: TweetEntity[],
  onProgressOrOptions?:
    | ((done: number, total: number) => void)
    | DownloadTweetsAsZipOptions,
): Promise<{ fileCount: number; failedCount: number }> {
  const opts: DownloadTweetsAsZipOptions =
    typeof onProgressOrOptions === 'function'
      ? { onProgress: onProgressOrOptions }
      : (onProgressOrOptions ?? {});

  throwIfZipAborted(opts.signal);
  const settings = await getAppSettings();
  const { blob, fileCount, failedCount } = await buildMediaZipBlob(tweets, {
    template: settings.downloadFilenameTemplate,
    signal: opts.signal,
    onProgress: opts.onProgress,
    onCompressProgress: opts.onCompressProgress,
  });

  throwIfZipAborted(opts.signal);
  if (fileCount > 0) {
    const today = new Date().toISOString().slice(0, 10);
    await triggerBlobDownload(blob, `markvaultx-media-${today}.zip`);
  }

  return { fileCount, failedCount };
}

export async function exportSelectedBookmarksJson(params: {
  selectedItems: MergedBookmarkItem[];
  accounts: Account[];
  folders: Folder[];
  tags: Tag[];
}): Promise<number> {
  const { selectedItems, accounts, folders, tags } = params;
  if (selectedItems.length === 0) return 0;

  const accountIdSet = new Set<string>();
  const folderIdSet = new Set<string>();
  const tagIdSet = new Set<string>();
  const tweets: TweetEntity[] = [];
  const accountBookmarks = selectedItems.flatMap((item) => {
    tweets.push(item.tweet);
    for (const bm of item.bookmarks) {
      accountIdSet.add(bm.accountId);
      bm.folderIds.forEach((id) => folderIdSet.add(id));
      bm.tagIds.forEach((id) => tagIdSet.add(id));
    }
    return item.bookmarks;
  });

  const payload = {
    schemaVersion: 1,
    scope: 'selected' as const,
    exportedAt: new Date().toISOString(),
    accounts: accounts.filter((a) => accountIdSet.has(a.id)),
    tweets,
    accountBookmarks,
    folders: folders.filter((f) => folderIdSet.has(f.id)),
    tags: tags.filter((t) => tagIdSet.has(t.id)),
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json',
  });
  const today = new Date().toISOString().slice(0, 10);
  await triggerBlobDownload(blob, `markvaultx-bookmarks-selected-${today}.json`);
  return selectedItems.length;
}
