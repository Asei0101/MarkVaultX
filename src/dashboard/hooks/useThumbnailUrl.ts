import { useEffect, useMemo, useState } from 'react';
import { db } from '../../db/dexie';
import { readVaultFile } from '../../db/opfsVault';
import { cacheThumbnailFromBlob } from '../../db/thumbnailer';
import type { TweetMediaItem } from '../../types';

interface CachedUrlEntry {
  objectUrl: string;
  refCount: number;
  isVaultFallback: boolean;
}

interface LookupOption {
  tweetId: string;
  mediaIndex: number;
  vaultKey: string;
  mediaType?: TweetMediaItem['type'];
}

export interface UseThumbnailUrlOptions {
  vaultKey?: string;
  mediaType?: TweetMediaItem['type'];
}

type ThumbnailListener = (entry: CachedUrlEntry | null) => void;

const MISSING_TTL_MS = 10_000;
const MAX_PREFETCHED_BLOBS = 12;

const urlCache = new Map<string, CachedUrlEntry>();
const prefetchedBlobCache = new Map<string, Blob>();
const missingCache = new Map<string, number>();
const pendingResolvers = new Map<string, Set<ThumbnailListener>>();
const pendingLookupOptions = new Map<string, LookupOption>();
const activeReloadSubscribers = new Map<string, Set<() => void>>();
let batchScheduled = false;

export function notifyThumbnailCached(key: string): void {
  missingCache.delete(key);
  const subs = activeReloadSubscribers.get(key);
  if (!subs || subs.size === 0) return;
  for (const trigger of Array.from(subs)) {
    trigger();
  }
}

export function clearThumbnailMissingCache(): void {
  missingCache.clear();
  for (const subs of activeReloadSubscribers.values()) {
    for (const trigger of Array.from(subs)) {
      trigger();
    }
  }
}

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

function retainCachedUrl(key: string): CachedUrlEntry | null {
  const entry = urlCache.get(key);
  if (entry) {
    entry.refCount += 1;
    return entry;
  }
  const prefetchedBlob = prefetchedBlobCache.get(key);
  if (prefetchedBlob) {
    const objectUrl = URL.createObjectURL(prefetchedBlob);
    const created: CachedUrlEntry = {
      objectUrl,
      refCount: 1,
      isVaultFallback: false,
    };
    urlCache.set(key, created);
    return created;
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
  const optionsSnapshot = new Map(pendingLookupOptions);
  pendingResolvers.clear();
  pendingLookupOptions.clear();

  const keys = entries.map(([key]) => key);

  try {
    const records = await db.thumbnailCache.bulkGet(keys);
    const now = Date.now();

    await Promise.all(
      entries.map(async ([key, listeners], idx) => {
        if (listeners.size === 0) return;

        let blob: Blob | null = records[idx]?.blob ?? null;
        let isVaultFallback = false;

        if (!blob) {
          const opt = optionsSnapshot.get(key);
          if (
            opt &&
            opt.mediaType !== 'video' &&
            opt.mediaType !== 'animated_gif'
          ) {
            try {
              const meta = await db.mediaVaultMeta.get(opt.vaultKey);
              if (meta) {
                const file = await readVaultFile(meta.opfsPath);
                if (file && file.size > 0) {
                  blob = file;
                  isVaultFallback = true;
                  void cacheThumbnailFromBlob(
                    opt.tweetId,
                    opt.mediaIndex,
                    file,
                  ).catch(() => false);
                }
              }
            } catch {
              // ignore OPFS fallback read errors
            }
          }
        }

        if (!blob) {
          missingCache.set(key, now);
          listeners.forEach((listener) => listener(null));
          return;
        }

        missingCache.delete(key);
        let entry = urlCache.get(key);
        if (!entry) {
          entry = {
            objectUrl: URL.createObjectURL(blob),
            refCount: 0,
            isVaultFallback,
          };
          urlCache.set(key, entry);
        }

        listeners.forEach((listener) => listener(entry!));

        if (entry.refCount <= 0) {
          URL.revokeObjectURL(entry.objectUrl);
          urlCache.delete(key);
        }
      }),
    );
  } catch {
    entries.forEach(([, listeners]) => {
      listeners.forEach((listener) => listener(null));
    });
  }
}

function scheduleThumbnailLookup(
  key: string,
  listener: ThumbnailListener,
  option?: LookupOption,
): () => void {
  let set = pendingResolvers.get(key);
  if (!set) {
    set = new Set();
    pendingResolvers.set(key, set);
  }
  set.add(listener);
  if (option && !pendingLookupOptions.has(key)) {
    pendingLookupOptions.set(key, option);
  }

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
      pendingLookupOptions.delete(key);
    }
  };
}

/**
 * 一覧グリッド用サムネイル URL フック。
 * 個別 useLiveQuery サブスクリプションを使わず、マイクロタスクバッチの bulkGet + 参照カウント付き
 * ObjectURL キャッシュで高速に表示する。未キャッシュ時は写真の OPFS Vault フォールバックも行う。
 */
export function useThumbnailUrl(
  tweetId: string,
  mediaIndex: number,
  fallbackUrl: string,
  options?: UseThumbnailUrlOptions,
): { src: string; isCached: boolean; isVaultFallback: boolean } {
  const key = `${tweetId}_${mediaIndex}`;
  const vaultKey = options?.vaultKey ?? key;
  const mediaType = options?.mediaType;
  const [resolved, setResolved] = useState<{
    objectUrl: string | null;
    isVaultFallback: boolean;
  }>(() => {
    const existing = urlCache.get(key);
    return existing
      ? {
          objectUrl: existing.objectUrl,
          isVaultFallback: existing.isVaultFallback,
        }
      : { objectUrl: null, isVaultFallback: false };
  });

  useEffect(() => {
    let active = true;
    let retained = false;
    let cancelLookup: (() => void) | null = null;

    const runLookup = () => {
      if (!active || retained) return;

      const existing = retainCachedUrl(key);
      if (existing) {
        retained = true;
        setResolved({
          objectUrl: existing.objectUrl,
          isVaultFallback: existing.isVaultFallback,
        });
        return;
      }

      const missedAt = missingCache.get(key);
      if (missedAt && Date.now() - missedAt < MISSING_TTL_MS) {
        return;
      }

      cancelLookup?.();
      cancelLookup = scheduleThumbnailLookup(
        key,
        (resolvedEntry) => {
          if (!active || !resolvedEntry) return;
          const acquired = retainCachedUrl(key);
          if (acquired) {
            retained = true;
            setResolved({
              objectUrl: acquired.objectUrl,
              isVaultFallback: acquired.isVaultFallback,
            });
          }
        },
        {
          tweetId,
          mediaIndex,
          vaultKey,
          mediaType,
        },
      );
    };

    const existingNow = retainCachedUrl(key);
    if (existingNow) {
      retained = true;
      setResolved({
        objectUrl: existingNow.objectUrl,
        isVaultFallback: existingNow.isVaultFallback,
      });
      return () => {
        active = false;
        if (retained) {
          releaseCachedUrl(key);
        }
      };
    }

    setResolved({ objectUrl: null, isVaultFallback: false });

    let subs = activeReloadSubscribers.get(key);
    if (!subs) {
      subs = new Set();
      activeReloadSubscribers.set(key, subs);
    }
    subs.add(runLookup);

    runLookup();

    return () => {
      active = false;
      cancelLookup?.();
      const currentSubs = activeReloadSubscribers.get(key);
      if (currentSubs) {
        currentSubs.delete(runLookup);
        if (currentSubs.size === 0) {
          activeReloadSubscribers.delete(key);
        }
      }
      if (retained) {
        releaseCachedUrl(key);
      }
    };
  }, [key, tweetId, mediaIndex, vaultKey, mediaType]);

  const lightFallback = useMemo(
    () => toCardFallbackUrl(fallbackUrl),
    [fallbackUrl],
  );

  if (resolved.objectUrl) {
    return {
      src: resolved.objectUrl,
      isCached: true,
      isVaultFallback: resolved.isVaultFallback,
    };
  }
  return { src: lightFallback, isCached: false, isVaultFallback: false };
}
