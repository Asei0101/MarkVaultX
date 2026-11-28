import { db, type MarkVaultDB } from './dexie';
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

export async function cacheThumbnailForMedia(
  tweetId: string,
  media: TweetMediaItem,
  database: MarkVaultDB = db,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  const key = `${tweetId}_${media.index}`;
  if (!media.thumbnailUrl || media.thumbnailUrl.startsWith('data:')) {
    return false;
  }

  const existing = await database.thumbnailCache.get(key);
  if (existing) {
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
    return true;
  } catch {
    return false;
  }
}

interface ThumbnailJob {
  tweetId: string;
  media: TweetMediaItem;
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
      await cacheThumbnailForMedia(job.tweetId, job.media, database, fetchFn);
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
): void {
  if (!mediaList || mediaList.length === 0) return;
  for (const media of mediaList) {
    if (!media.thumbnailUrl || media.thumbnailUrl.startsWith('data:')) {
      continue;
    }
    const key = `${tweetId}_${media.index}`;
    if (pendingKeys.has(key)) continue;
    pendingKeys.add(key);
    jobQueue.push({ tweetId, media });
  }
}

export function enqueueThumbnailCaching(
  tweets: TweetEntity[],
  concurrency = 1,
  database: MarkVaultDB = db,
  fetchFn: typeof fetch = fetch,
): void {
  for (const tweet of tweets) {
    queueMediaItemsForThumbnail(tweet.id, tweet.media);
    if (tweet.quotedPost?.media && tweet.quotedPost.media.length > 0) {
      queueMediaItemsForThumbnail(tweet.quotedPost.id, tweet.quotedPost.media);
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
