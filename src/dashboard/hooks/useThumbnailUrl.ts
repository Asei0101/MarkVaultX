import { useEffect, useMemo, useState } from 'react';
import { db } from '../../db/dexie';

interface CachedUrlEntry {
  objectUrl: string;
  refCount: number;
}

type ThumbnailListener = (objectUrl: string | null) => void;

const MISSING_TTL_MS = 10_000;
const MAX_PREFETCHED_BLOBS = 12;

const urlCache = new Map<string, CachedUrlEntry>();
const prefetchedBlobCache = new Map<string, Blob>();
const missingCache = new Map<string, number>();
const pendingResolvers = new Map<string, Set<ThumbnailListener>>();
let batchScheduled = false;

/**
 * 一覧カードで未キャッシュ時に使うフォールバック画像URLを軽量サイズ(small)へ調整する。
 */
export function toCardFallbackUrl(rawUrl: string): string {
  if (!rawUrl) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname.endsWith('twimg.com')) {
      parsed.searchParams.set('name', 'small');
      return parsed.toString();
    }
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

function retainCachedUrl(key: string): string | null {
  const entry = urlCache.get(key);
  if (entry) {
    entry.refCount += 1;
    return entry.objectUrl;
  }
  const prefetchedBlob = prefetchedBlobCache.get(key);
  if (prefetchedBlob) {
    const objectUrl = URL.createObjectURL(prefetchedBlob);
    urlCache.set(key, { objectUrl, refCount: 1 });
    return objectUrl;
  }
  return null;
}

function releaseCachedUrl(key: string): void {
  const entry = urlCache.get(key);
  if (!entry) return;
  entry.refCount -= 1;
  if (entry.refCount <= 0) {
    URL.revokeObjectURL(entry.objectUrl);
    urlCache.delete(key);
  }
}

function putPrefetchedBlob(key: string, blob: Blob): void {
  if (prefetchedBlobCache.has(key)) {
    prefetchedBlobCache.delete(key);
  }
  prefetchedBlobCache.set(key, blob);
  while (prefetchedBlobCache.size > MAX_PREFETCHED_BLOBS) {
    const oldestKey = prefetchedBlobCache.keys().next().value;
    if (oldestKey === undefined) break;
    prefetchedBlobCache.delete(oldestKey);
  }
}

export async function prefetchThumbnails(
  items: Array<{ tweetId: string; mediaIndex: number; fallbackUrl?: string }>,
): Promise<void> {
  if (items.length === 0) return;

  const missingKeys: string[] = [];
  const fallbackByKey = new Map<string, string>();
  for (const item of items) {
    const key = `${item.tweetId}_${item.mediaIndex}`;
    if (!urlCache.has(key) && !prefetchedBlobCache.has(key)) {
      missingKeys.push(key);
      if (item.fallbackUrl) {
        fallbackByKey.set(key, item.fallbackUrl);
      }
    }
  }

  if (missingKeys.length === 0) return;

  try {
    const records = await db.thumbnailCache.bulkGet(missingKeys);
    missingKeys.forEach((key, idx) => {
      const record = records[idx];
      if (record?.blob) {
        putPrefetchedBlob(key, record.blob);
      } else {
        const fallback = fallbackByKey.get(key);
        if (fallback && typeof Image !== 'undefined') {
          const img = new Image();
          img.src = toCardFallbackUrl(fallback);
        }
      }
    });
  } catch {
    // ignore prefetch failures
  }
}

async function flushThumbnailBatch(): Promise<void> {
  batchScheduled = false;
  if (pendingResolvers.size === 0) return;

  const entries = Array.from(pendingResolvers.entries());
  pendingResolvers.clear();

  const keys = entries.map(([key]) => key);

  try {
    const records = await db.thumbnailCache.bulkGet(keys);
    const now = Date.now();

    entries.forEach(([key, listeners], idx) => {
      if (listeners.size === 0) return;

      const record = records[idx];
      if (!record?.blob) {
        missingCache.set(key, now);
        listeners.forEach((listener) => listener(null));
        return;
      }

      missingCache.delete(key);
      let entry = urlCache.get(key);
      if (!entry) {
        entry = {
          objectUrl: URL.createObjectURL(record.blob),
          refCount: 0,
        };
        urlCache.set(key, entry);
      }

      listeners.forEach((listener) => listener(entry!.objectUrl));

      if (entry.refCount <= 0) {
        URL.revokeObjectURL(entry.objectUrl);
        urlCache.delete(key);
      }
    });
  } catch {
    entries.forEach(([, listeners]) => {
      listeners.forEach((listener) => listener(null));
    });
  }
}

function scheduleThumbnailLookup(
  key: string,
  listener: ThumbnailListener,
): () => void {
  let set = pendingResolvers.get(key);
  if (!set) {
    set = new Set();
    pendingResolvers.set(key, set);
  }
  set.add(listener);

  if (!batchScheduled) {
    batchScheduled = true;
    queueMicrotask(() => {
      void flushThumbnailBatch();
    });
  }

  return () => {
    const currentSet = pendingResolvers.get(key);
    if (!currentSet) return;
    currentSet.delete(listener);
    if (currentSet.size === 0) {
      pendingResolvers.delete(key);
    }
  };
}

/**
 * 一覧グリッド用サムネイル URL フック。
 * 個別 useLiveQuery サブスクリプションを使わず、マイクロタスクバッチの bulkGet + 参照カウント付き
 * ObjectURL キャッシュで高速に表示する。（OPFS には一切アクセスしない）
 */
export function useThumbnailUrl(
  tweetId: string,
  mediaIndex: number,
  fallbackUrl: string,
): { src: string; isCached: boolean } {
  const key = `${tweetId}_${mediaIndex}`;
  const [objectUrl, setObjectUrl] = useState<string | null>(() => {
    return urlCache.get(key)?.objectUrl ?? null;
  });

  useEffect(() => {
    let active = true;
    let retained = false;

    const existing = retainCachedUrl(key);
    if (existing) {
      retained = true;
      setObjectUrl(existing);
      return () => {
        active = false;
        if (retained) {
          releaseCachedUrl(key);
        }
      };
    }

    setObjectUrl(null);

    const missedAt = missingCache.get(key);
    if (missedAt && Date.now() - missedAt < MISSING_TTL_MS) {
      return () => {
        active = false;
      };
    }

    const cancelLookup = scheduleThumbnailLookup(key, (resolvedUrl) => {
      if (!active || !resolvedUrl) return;
      const acquired = retainCachedUrl(key);
      if (acquired) {
        retained = true;
        setObjectUrl(acquired);
      }
    });

    return () => {
      active = false;
      cancelLookup();
      if (retained) {
        releaseCachedUrl(key);
      }
    };
  }, [key]);

  const lightFallback = useMemo(
    () => toCardFallbackUrl(fallbackUrl),
    [fallbackUrl],
  );

  if (objectUrl) {
    return { src: objectUrl, isCached: true };
  }
  return { src: lightFallback, isCached: false };
}
