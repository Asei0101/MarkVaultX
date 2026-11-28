import { db, type MarkVaultDB } from './dexie';
import {
  deleteVaultFile,
  listVaultFiles,
  type VaultFileEntry,
} from './opfsVault';

export interface StorageUsageReport {
  accountCount: number;
  tweetCount: number;
  bookmarkCount: number;
  trashedBookmarkCount: number;
  thumbnailCount: number;
  thumbnailBytes: number;
  vaultMetaCount: number;
  vaultBytes: number;
  orphanTweetCount: number;
  orphanThumbnailCount: number;
  orphanThumbnailBytes: number;
  orphanVaultMetaCount: number;
  orphanVaultBytes: number;
  orphanOpfsFileCount: number;
  orphanOpfsBytes: number;
  totalReclaimableBytes: number;
  browserUsageBytes: number | null;
  browserQuotaBytes: number | null;
}

export interface CleanupOrphanedStorageOptions {
  purgeOrphanTweets?: boolean;
  purgeOrphanThumbnails?: boolean;
  purgeOrphanVault?: boolean;
}

export interface CleanupOrphanedStorageResult {
  removedTweets: number;
  removedThumbnails: number;
  removedVaultMetas: number;
  removedOrphanOpfsFiles: number;
  freedBytes: number;
}

export interface StorageStatsDeps {
  database?: MarkVaultDB;
  listVaultFilesFn?: () => Promise<VaultFileEntry[]>;
  deleteVaultFileFn?: (opfsPath: string) => Promise<void>;
  estimateStorageFn?: () => Promise<{ usage?: number; quota?: number } | null>;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

function getOpfsFileBasename(opfsPath: string): string {
  const normalized = opfsPath.replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? normalized;
}

async function defaultEstimateStorage(): Promise<{
  usage?: number;
  quota?: number;
} | null> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.storage &&
    typeof navigator.storage.estimate === 'function'
  ) {
    try {
      return await navigator.storage.estimate();
    } catch {
      return null;
    }
  }
  return null;
}

async function collectReferenceSets(database: MarkVaultDB): Promise<{
  referencedTweetIds: Set<string>;
  referencedThumbOwnerIds: Set<string>;
}> {
  const [accountBookmarks, tweets] = await Promise.all([
    database.accountBookmarks.toArray(),
    database.tweets.toArray(),
  ]);
  const referencedTweetIds = new Set(accountBookmarks.map((b) => b.tweetId));
  const referencedThumbOwnerIds = new Set(referencedTweetIds);

  for (const tweet of tweets) {
    if (referencedTweetIds.has(tweet.id) && tweet.quotedPost?.id) {
      referencedThumbOwnerIds.add(tweet.quotedPost.id);
    }
  }

  return { referencedTweetIds, referencedThumbOwnerIds };
}

export async function getStorageUsageReport(
  deps: StorageStatsDeps = {},
): Promise<StorageUsageReport> {
  const database = deps.database ?? db;
  const listVaultFilesFn = deps.listVaultFilesFn ?? listVaultFiles;
  const estimateStorageFn = deps.estimateStorageFn ?? defaultEstimateStorage;

  const [
    accountCount,
    tweets,
    accountBookmarks,
    thumbnails,
    vaultMetas,
    vaultFiles,
    storageEstimate,
  ] = await Promise.all([
    database.accounts.count(),
    database.tweets.toArray(),
    database.accountBookmarks.toArray(),
    database.thumbnailCache.toArray(),
    database.mediaVaultMeta.toArray(),
    listVaultFilesFn(),
    estimateStorageFn(),
  ]);

  const referencedTweetIds = new Set(accountBookmarks.map((b) => b.tweetId));
  const referencedThumbOwnerIds = new Set(referencedTweetIds);
  for (const tweet of tweets) {
    if (referencedTweetIds.has(tweet.id) && tweet.quotedPost?.id) {
      referencedThumbOwnerIds.add(tweet.quotedPost.id);
    }
  }

  const trashedBookmarkCount = accountBookmarks.filter(
    (b) => b.status === 'trashed',
  ).length;

  let thumbnailBytes = 0;
  let orphanThumbnailCount = 0;
  let orphanThumbnailBytes = 0;
  for (const thumb of thumbnails) {
    const size = Number.isFinite(thumb.sizeBytes) ? thumb.sizeBytes : 0;
    thumbnailBytes += size;
    if (!referencedThumbOwnerIds.has(thumb.tweetId)) {
      orphanThumbnailCount += 1;
      orphanThumbnailBytes += size;
    }
  }

  let vaultBytes = 0;
  let orphanVaultMetaCount = 0;
  let orphanVaultBytes = 0;
  const registeredBasenames = new Set<string>();
  for (const meta of vaultMetas) {
    const size = Number.isFinite(meta.sizeBytes) ? meta.sizeBytes : 0;
    vaultBytes += size;
    registeredBasenames.add(getOpfsFileBasename(meta.opfsPath));
    if (!referencedTweetIds.has(meta.tweetId)) {
      orphanVaultMetaCount += 1;
      orphanVaultBytes += size;
    }
  }

  let orphanOpfsFileCount = 0;
  let orphanOpfsBytes = 0;
  for (const file of vaultFiles) {
    if (!registeredBasenames.has(file.name)) {
      orphanOpfsFileCount += 1;
      orphanOpfsBytes += Number.isFinite(file.sizeBytes) ? file.sizeBytes : 0;
    }
  }

  let orphanTweetCount = 0;
  for (const tweet of tweets) {
    if (!referencedTweetIds.has(tweet.id)) {
      orphanTweetCount += 1;
    }
  }

  return {
    accountCount,
    tweetCount: tweets.length,
    bookmarkCount: accountBookmarks.length,
    trashedBookmarkCount,
    thumbnailCount: thumbnails.length,
    thumbnailBytes,
    vaultMetaCount: vaultMetas.length,
    vaultBytes,
    orphanTweetCount,
    orphanThumbnailCount,
    orphanThumbnailBytes,
    orphanVaultMetaCount,
    orphanVaultBytes,
    orphanOpfsFileCount,
    orphanOpfsBytes,
    totalReclaimableBytes:
      orphanThumbnailBytes + orphanVaultBytes + orphanOpfsBytes,
    browserUsageBytes:
      typeof storageEstimate?.usage === 'number'
        ? storageEstimate.usage
        : null,
    browserQuotaBytes:
      typeof storageEstimate?.quota === 'number'
        ? storageEstimate.quota
        : null,
  };
}

export async function cleanupOrphanedStorage(
  opts: CleanupOrphanedStorageOptions = {},
  deps: StorageStatsDeps = {},
): Promise<CleanupOrphanedStorageResult> {
  const database = deps.database ?? db;
  const listVaultFilesFn = deps.listVaultFilesFn ?? listVaultFiles;
  const deleteVaultFileFn = deps.deleteVaultFileFn ?? deleteVaultFile;

  const purgeOrphanTweets = opts.purgeOrphanTweets ?? true;
  const purgeOrphanThumbnails = opts.purgeOrphanThumbnails ?? true;
  const purgeOrphanVault = opts.purgeOrphanVault ?? true;

  const { referencedTweetIds, referencedThumbOwnerIds } =
    await collectReferenceSets(database);

  let removedTweets = 0;
  let removedThumbnails = 0;
  let removedVaultMetas = 0;
  let removedOrphanOpfsFiles = 0;
  let freedBytes = 0;

  if (purgeOrphanVault) {
    const allVaultMetas = await database.mediaVaultMeta.toArray();
    const orphanMetas = allVaultMetas.filter(
      (m) => !referencedTweetIds.has(m.tweetId),
    );
    const orphanMetaKeys = orphanMetas.map((m) => m.key);
    const orphanMetaNames = new Set<string>();

    for (const meta of orphanMetas) {
      await deleteVaultFileFn(meta.opfsPath);
      orphanMetaNames.add(getOpfsFileBasename(meta.opfsPath));
      freedBytes += Number.isFinite(meta.sizeBytes) ? meta.sizeBytes : 0;
    }
    if (orphanMetaKeys.length > 0) {
      await database.mediaVaultMeta.bulkDelete(orphanMetaKeys);
      removedVaultMetas = orphanMetaKeys.length;
    }

    const remainingBasenames = new Set(
      allVaultMetas
        .filter((m) => referencedTweetIds.has(m.tweetId))
        .map((m) => getOpfsFileBasename(m.opfsPath)),
    );
    const vaultFiles = await listVaultFilesFn();
    for (const file of vaultFiles) {
      if (!remainingBasenames.has(file.name)) {
        await deleteVaultFileFn(file.opfsPath);
        if (!orphanMetaNames.has(file.name)) {
          freedBytes += Number.isFinite(file.sizeBytes) ? file.sizeBytes : 0;
        }
        removedOrphanOpfsFiles += 1;
      }
    }
  }

  if (purgeOrphanThumbnails) {
    const allThumbnails = await database.thumbnailCache.toArray();
    const orphanThumbnails = allThumbnails.filter(
      (t) => !referencedThumbOwnerIds.has(t.tweetId),
    );
    if (orphanThumbnails.length > 0) {
      for (const thumb of orphanThumbnails) {
        freedBytes += Number.isFinite(thumb.sizeBytes) ? thumb.sizeBytes : 0;
      }
      await database.thumbnailCache.bulkDelete(
        orphanThumbnails.map((t) => t.key),
      );
      removedThumbnails = orphanThumbnails.length;
    }
  }

  if (purgeOrphanTweets) {
    const allTweets = await database.tweets.toArray();
    const orphanTweetIds = allTweets
      .filter((t) => !referencedTweetIds.has(t.id))
      .map((t) => t.id);
    if (orphanTweetIds.length > 0) {
      await database.tweets.bulkDelete(orphanTweetIds);
      removedTweets = orphanTweetIds.length;
    }
  }

  return {
    removedTweets,
    removedThumbnails,
    removedVaultMetas,
    removedOrphanOpfsFiles,
    freedBytes,
  };
}

export async function clearAllThumbnailCache(
  deps: Pick<StorageStatsDeps, 'database'> = {},
): Promise<{ removedCount: number; freedBytes: number }> {
  const database = deps.database ?? db;
  const allThumbnails = await database.thumbnailCache.toArray();
  const freedBytes = allThumbnails.reduce(
    (sum, t) => sum + (Number.isFinite(t.sizeBytes) ? t.sizeBytes : 0),
    0,
  );
  if (allThumbnails.length > 0) {
    await database.thumbnailCache.clear();
  }
  return {
    removedCount: allThumbnails.length,
    freedBytes,
  };
}
