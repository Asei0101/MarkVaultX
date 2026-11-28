import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarkVaultDB, upsertSyncedBookmarks } from '../dexie';
import {
  cleanupOrphanedStorage,
  clearAllThumbnailCache,
  formatBytes,
  getStorageUsageReport,
} from '../storageStats';
import type { Account, TweetEntity } from '../../types';

describe('storageStats', () => {
  let testDb: MarkVaultDB;

  const accA: Account = {
    id: 'acc1',
    handle: 'alpha',
    name: 'Alpha',
    avatarUrl: '',
    lastSyncedAt: 1000,
  };

  const makeTweet = (id: string, quotedId?: string): TweetEntity => ({
    id,
    url: `https://x.com/alpha/status/${id}`,
    author: { id: 'u1', name: 'Alpha', handle: 'alpha', avatarUrl: '' },
    text: `tweet ${id}`,
    media: [],
    hasMedia: false,
    hasThread: false,
    ...(quotedId
      ? {
          quotedPost: {
            id: quotedId,
            authorName: 'Quoted',
            authorHandle: 'quoted',
            text: 'quoted text',
            url: `https://x.com/quoted/status/${quotedId}`,
          },
        }
      : {}),
    createdAt: 1700000000000,
    fetchedAt: 1700000000000,
  });

  beforeEach(async () => {
    testDb = new MarkVaultDB(`StorageStats_${Math.random().toString(36).slice(2)}`);
  });

  afterEach(async () => {
    await testDb.delete();
  });

  it('formats bytes cleanly', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(2 * 1024 * 1024)).toBe('2.0 MB');
  });

  it('computes active vs orphaned usage while preserving quotedPost thumbnails', async () => {
    await upsertSyncedBookmarks(
      { account: accA, tweets: [makeTweet('100', 'q100')], syncedAt: 1000 },
      testDb,
    );
    // 孤立ツイート
    await testDb.tweets.put(makeTweet('999'));

    // サムネイル: 本体(100)、引用元(q100)、孤立(999)
    await testDb.thumbnailCache.bulkPut([
      {
        key: '100_0',
        tweetId: '100',
        mediaIndex: 0,
        blob: new Blob(['a']),
        sizeBytes: 1000,
        cachedAt: 1000,
      },
      {
        key: 'q100_0',
        tweetId: 'q100',
        mediaIndex: 0,
        blob: new Blob(['b']),
        sizeBytes: 2000,
        cachedAt: 1000,
      },
      {
        key: '999_0',
        tweetId: '999',
        mediaIndex: 0,
        blob: new Blob(['c']),
        sizeBytes: 4000,
        cachedAt: 1000,
      },
    ]);

    // Media Vault: 本体(100)、孤立メタ(999)
    await testDb.mediaVaultMeta.bulkPut([
      {
        key: '100_0',
        tweetId: '100',
        mediaIndex: 0,
        opfsPath: 'vault/100_0.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 10000,
        savedAt: 1000,
      },
      {
        key: '999_0',
        tweetId: '999',
        mediaIndex: 0,
        opfsPath: 'vault/999_0.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 8000,
        savedAt: 1000,
      },
    ]);

    const opfsFiles = [
      { name: '100_0.jpg', opfsPath: 'vault/100_0.jpg', sizeBytes: 10000 },
      { name: '999_0.jpg', opfsPath: 'vault/999_0.jpg', sizeBytes: 8000 },
      { name: 'stray.mp4', opfsPath: 'vault/stray.mp4', sizeBytes: 5000 },
    ];

    const report = await getStorageUsageReport({
      database: testDb,
      listVaultFilesFn: async () => opfsFiles,
      estimateStorageFn: async () => ({ usage: 50000, quota: 1000000 }),
    });

    expect(report.accountCount).toBe(1);
    expect(report.tweetCount).toBe(2);
    expect(report.orphanTweetCount).toBe(1);
    expect(report.thumbnailCount).toBe(3);
    expect(report.thumbnailBytes).toBe(7000);
    expect(report.orphanThumbnailCount).toBe(1);
    expect(report.orphanThumbnailBytes).toBe(4000);
    expect(report.vaultMetaCount).toBe(2);
    expect(report.vaultBytes).toBe(18000);
    expect(report.orphanVaultMetaCount).toBe(1);
    expect(report.orphanVaultBytes).toBe(8000);
    expect(report.orphanOpfsFileCount).toBe(1);
    expect(report.orphanOpfsBytes).toBe(5000);
    expect(report.totalReclaimableBytes).toBe(17000);
    expect(report.browserUsageBytes).toBe(50000);
    expect(report.browserQuotaBytes).toBe(1000000);
  });

  it('cleans up only orphaned items and clears thumbnails safely', async () => {
    await upsertSyncedBookmarks(
      { account: accA, tweets: [makeTweet('100', 'q100')], syncedAt: 1000 },
      testDb,
    );
    await testDb.tweets.put(makeTweet('999'));
    await testDb.thumbnailCache.bulkPut([
      {
        key: '100_0',
        tweetId: '100',
        mediaIndex: 0,
        blob: new Blob(['a']),
        sizeBytes: 1000,
        cachedAt: 1000,
      },
      {
        key: 'q100_0',
        tweetId: 'q100',
        mediaIndex: 0,
        blob: new Blob(['b']),
        sizeBytes: 2000,
        cachedAt: 1000,
      },
      {
        key: '999_0',
        tweetId: '999',
        mediaIndex: 0,
        blob: new Blob(['c']),
        sizeBytes: 4000,
        cachedAt: 1000,
      },
    ]);
    await testDb.mediaVaultMeta.bulkPut([
      {
        key: '100_0',
        tweetId: '100',
        mediaIndex: 0,
        opfsPath: 'vault/100_0.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 10000,
        savedAt: 1000,
      },
      {
        key: '999_0',
        tweetId: '999',
        mediaIndex: 0,
        opfsPath: 'vault/999_0.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 8000,
        savedAt: 1000,
      },
    ]);

    let currentOpfsFiles = [
      { name: '100_0.jpg', opfsPath: 'vault/100_0.jpg', sizeBytes: 10000 },
      { name: '999_0.jpg', opfsPath: 'vault/999_0.jpg', sizeBytes: 8000 },
      { name: 'stray.mp4', opfsPath: 'vault/stray.mp4', sizeBytes: 5000 },
    ];
    const deleteVaultFileFn = vi.fn(async (opfsPath: string) => {
      currentOpfsFiles = currentOpfsFiles.filter((f) => f.opfsPath !== opfsPath);
    });

    const cleanupRes = await cleanupOrphanedStorage(undefined, {
      database: testDb,
      listVaultFilesFn: async () => currentOpfsFiles,
      deleteVaultFileFn,
    });

    expect(cleanupRes.removedTweets).toBe(1);
    expect(cleanupRes.removedThumbnails).toBe(1);
    expect(cleanupRes.removedVaultMetas).toBe(1);
    expect(cleanupRes.removedOrphanOpfsFiles).toBe(1); // stray.mp4 (999_0.jpg は上の orphanMetas で削除済み)
    expect(cleanupRes.freedBytes).toBe(17000);
    expect(deleteVaultFileFn).toHaveBeenCalledTimes(2); // 999_0.jpg, stray.mp4

    // 参照中データはそのまま残る
    expect(await testDb.tweets.get('100')).toBeTruthy();
    expect(await testDb.tweets.get('999')).toBeUndefined();
    expect(await testDb.thumbnailCache.get('100_0')).toBeTruthy();
    expect(await testDb.thumbnailCache.get('q100_0')).toBeTruthy();
    expect(await testDb.mediaVaultMeta.get('100_0')).toBeTruthy();
    expect(currentOpfsFiles.map((f) => f.name)).toEqual(['100_0.jpg']);

    // サムネキャッシュ全クリアは Vault とツイートを残す
    const cleared = await clearAllThumbnailCache({ database: testDb });
    expect(cleared).toEqual({ removedCount: 2, freedBytes: 3000 });
    expect(await testDb.thumbnailCache.count()).toBe(0);
    expect(await testDb.mediaVaultMeta.count()).toBe(1);
    expect(await testDb.tweets.count()).toBe(1);
  });
});
