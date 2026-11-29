import { db, type MarkVaultDB } from './dexie';
import { readVaultFile } from './opfsVault';
import type { TweetEntity, TweetMediaItem } from '../types';

export async function resizeImageToWebP(
  blob: Blob,
  maxDimension = 600,
  quality = 0.75,
): Promise<Blob> {
  if (
    typeof createImageBitmap !== 'function' ||
    typeof OffscreenCanvas !== 'function'
  ) {
    return blob;
  }

  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(blob);
    const { width, height } = bitmap;
    if (width <= 0 || height <= 0) return blob;

    const longest = Math.max(width, height);
    const scale = longest > maxDimension ? maxDimension / longest : 1;
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    const canvas = new OffscreenCanvas(targetW, targetH);
    const ctx = canvas.getContext('2d');
    if (!ctx) return blob;

    ctx.drawImage(bitmap, 0, 0, targetW, targetH);
    return await canvas.convertToBlob({
      type: 'image/webp',
      quality,
    });
  } catch {
    return blob;
  } finally {
    bitmap?.close();
  }
}

export interface CacheThumbnailOptions {
  vaultKey?: string;
  readVaultFileFn?: (opfsPath: string) => Promise<File | null>;
  onCached?: (key: string) => void;
}

export async function cacheThumbnailFromBlob(
  tweetId: string,
  mediaIndex: number,
  blob: Blob,
  database: MarkVaultDB = db,
): Promise<boolean> {
  if (!blob || blob.size === 0) return false;
  const key = `${tweetId}_${mediaIndex}`;
  const existing = await database.thumbnailCache.get(key);
  if (existing) return false;

  const webpBlob = await resizeImageToWebP(blob, 600, 0.75);
  await database.thumbnailCache.put({
    key,
    tweetId,
    mediaIndex,
    blob: webpBlob,
    sizeBytes: webpBlob.size,
    cachedAt: Date.now(),
  });
  return true;
}

export async function cacheThumbnailForMedia(
  tweetId: string,
  media: TweetMediaItem,
  database: MarkVaultDB = db,
  fetchFn: typeof fetch = fetch,
  options?: CacheThumbnailOptions,
): Promise<boolean> {
  const key = `${tweetId}_${media.index}`;
  if (media.thumbnailUrl?.startsWith('data:')) {
    return false;
  }

  const existing = await database.thumbnailCache.get(key);
  if (existing) {
    return false;
  }

  // 写真メディアが既に OPFS Media Vault に保存されていれば、ネットワーク不要でサムネを生成する
  if (media.type === 'photo') {
    try {
      const vaultKey = options?.vaultKey ?? key;
      const meta = await database.mediaVaultMeta.get(vaultKey);
      if (meta) {
        const readFn = options?.readVaultFileFn ?? readVaultFile;
        const file = await readFn(meta.opfsPath);
        if (file && file.size > 0) {
          const webpBlob = await resizeImageToWebP(file, 600, 0.75);
          await database.thumbnailCache.put({
            key,
            tweetId,
            mediaIndex: media.index,
            blob: webpBlob,
            sizeBytes: webpBlob.size,
            cachedAt: Date.now(),
          });
          options?.onCached?.(key);
          return true;
        }
      }
    } catch {
      // fallback to network fetch below
    }
  }

  if (!media.thumbnailUrl) {
    return false;
  }

  try {
    const res = await fetchFn(media.thumbnailUrl);
    if (!res.ok) return false;
    const rawBlob = await res.blob();
    if (rawBlob.size === 0) return false;

    const webpBlob = await resizeImageToWebP(rawBlob, 600, 0.75);
    await database.thumbnailCache.put({
      key,
      tweetId,
      mediaIndex: media.index,
      blob: webpBlob,
      sizeBytes: webpBlob.size,
      cachedAt: Date.now(),
    });
    options?.onCached?.(key);
    return true;
  } catch {
    return false;
  }
}

interface ThumbnailJob {
  tweetId: string;
  media: TweetMediaItem;
  vaultKey?: string;
}

const pendingKeys = new Set<string>();
const jobQueue: ThumbnailJob[] = [];
let activeWorkers = 0;

async function runWorker(
  database: MarkVaultDB,
  fetchFn: typeof fetch,
): Promise<void> {
  while (jobQueue.length > 0) {
    const job = jobQueue.shift();
    if (!job) break;
    const key = `${job.tweetId}_${job.media.index}`;
    try {
      await cacheThumbnailForMedia(job.tweetId, job.media, database, fetchFn, {
        vaultKey: job.vaultKey,
      });
    } catch {
      // ignore thumbnail caching failure so sync never breaks
    } finally {
      pendingKeys.delete(key);
    }
    if (jobQueue.length > 0 && typeof setTimeout === 'function') {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

function queueMediaItemsForThumbnail(
  tweetId: string,
  mediaList: TweetMediaItem[] | undefined,
  buildVaultKey?: (mediaIndex: number) => string,
): void {
  if (!mediaList || mediaList.length === 0) return;
  for (const media of mediaList) {
    if (!media.thumbnailUrl || media.thumbnailUrl.startsWith('data:')) {
      continue;
    }
    const key = `${tweetId}_${media.index}`;
    if (pendingKeys.has(key)) continue;
    pendingKeys.add(key);
    jobQueue.push({
      tweetId,
      media,
      vaultKey: buildVaultKey ? buildVaultKey(media.index) : key,
    });
  }
}

export function enqueueThumbnailCaching(
  tweets: TweetEntity[],
  concurrency = 3,
  database: MarkVaultDB = db,
  fetchFn: typeof fetch = fetch,
): void {
  for (const tweet of tweets) {
    queueMediaItemsForThumbnail(tweet.id, tweet.media);
    if (tweet.quotedPost?.media && tweet.quotedPost.media.length > 0) {
      queueMediaItemsForThumbnail(
        tweet.quotedPost.id,
        tweet.quotedPost.media,
        (idx) => `${tweet.id}_q_${idx}`,
      );
    }
  }

  const limit = Math.max(1, concurrency);
  while (activeWorkers < limit && jobQueue.length > 0) {
    activeWorkers += 1;
    void runWorker(database, fetchFn).finally(() => {
      activeWorkers -= 1;
    });
  }
}

const sessionFailedThumbKeys = new Set<string>();

export function resetFailedThumbnailCacheKeys(): void {
  sessionFailedThumbKeys.clear();
}

export interface BackfillThumbnailsOptions {
  database?: MarkVaultDB;
  fetchFn?: typeof fetch;
  readVaultFileFn?: (opfsPath: string) => Promise<File | null>;
  concurrency?: number;
  signal?: AbortSignal;
  onCached?: (key: string) => void;
}

/**
 * 未キャッシュのメディアサムネイルを一括検出し、バックグラウンドで補完保存する。
 * 同一セッション内で 404 等により失敗したキーは再試行を抑制する。
 */
export async function backfillMissingThumbnails(
  tweets: TweetEntity[],
  options: BackfillThumbnailsOptions = {},
): Promise<{ cachedCount: number; skippedCount: number; failedCount: number }> {
  const database = options.database ?? db;
  const fetchFn = options.fetchFn ?? fetch;
  const concurrency = Math.max(1, options.concurrency ?? 2);

  if (options.signal?.aborted || tweets.length === 0) {
    return { cachedCount: 0, skippedCount: 0, failedCount: 0 };
  }

  const candidateMap = new Map<
    string,
    { ownerTweetId: string; media: TweetMediaItem; vaultKey: string }
  >();

  for (const tweet of tweets) {
    for (const media of tweet.media) {
      if (media.thumbnailUrl?.startsWith('data:')) continue;
      if (!media.thumbnailUrl && media.type !== 'photo') continue;
      const key = `${tweet.id}_${media.index}`;
      if (sessionFailedThumbKeys.has(key) || candidateMap.has(key)) continue;
      candidateMap.set(key, {
        ownerTweetId: tweet.id,
        media,
        vaultKey: key,
      });
    }
    if (tweet.quotedPost && tweet.quotedPost.media?.length) {
      for (const media of tweet.quotedPost.media) {
        if (media.thumbnailUrl?.startsWith('data:')) continue;
        if (!media.thumbnailUrl && media.type !== 'photo') continue;
        const key = `${tweet.quotedPost.id}_${media.index}`;
        if (sessionFailedThumbKeys.has(key) || candidateMap.has(key)) continue;
        candidateMap.set(key, {
          ownerTweetId: tweet.quotedPost.id,
          media,
          vaultKey: `${tweet.id}_q_${media.index}`,
        });
      }
    }
  }

  const candidateKeys = Array.from(candidateMap.keys());
  if (candidateKeys.length === 0) {
    return { cachedCount: 0, skippedCount: 0, failedCount: 0 };
  }

  const existingRecords = await database.thumbnailCache.bulkGet(candidateKeys);
  const queue: Array<{
    key: string;
    ownerTweetId: string;
    media: TweetMediaItem;
    vaultKey: string;
  }> = [];
  let skippedCount = 0;

  candidateKeys.forEach((key, idx) => {
    if (existingRecords[idx]) {
      skippedCount += 1;
      return;
    }
    const item = candidateMap.get(key);
    if (item) {
      queue.push({ key, ...item });
    }
  });

  if (queue.length === 0) {
    return { cachedCount: 0, skippedCount, failedCount: 0 };
  }

  let cachedCount = 0;
  let failedCount = 0;
  let cursor = 0;

  const runBackfillWorker = async () => {
    while (cursor < queue.length) {
      if (options.signal?.aborted) break;
      const job = queue[cursor];
      cursor += 1;
      if (!job) break;

      const ok = await cacheThumbnailForMedia(
        job.ownerTweetId,
        job.media,
        database,
        fetchFn,
        {
          vaultKey: job.vaultKey,
          readVaultFileFn: options.readVaultFileFn,
          onCached: options.onCached,
        },
      );
      if (ok) {
        cachedCount += 1;
      } else {
        const nowExists = await database.thumbnailCache.get(job.key);
        if (nowExists) {
          skippedCount += 1;
        } else {
          sessionFailedThumbKeys.add(job.key);
          failedCount += 1;
        }
      }

      if (
        cursor < queue.length &&
        !options.signal?.aborted &&
        typeof setTimeout === 'function'
      ) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
  };

  const workerCount = Math.min(concurrency, queue.length);
  await Promise.all(Array.from({ length: workerCount }, () => runBackfillWorker()));

  return { cachedCount, skippedCount, failedCount };
}
