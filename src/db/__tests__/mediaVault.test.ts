import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  formatDownloadFilename,
  maybeAutoVaultForFolders,
  removeTweetMediaFromVault,
  saveTweetMediaToVault,
} from '../../background/mediaDownloader';
import {
  backfillMissingThumbnails,
  cacheThumbnailForMedia,
  resetFailedThumbnailCacheKeys,
} from '../thumbnailer';
import { MarkVaultDB } from '../dexie';
import type { Folder, TweetEntity } from '../../types';

describe('mediaDownloader & Media Vault', () => {
  let testDb: MarkVaultDB;

  beforeEach(() => {
    testDb = new MarkVaultDB(`VaultTest_${Math.random().toString(36).slice(2)}`);
  });

  afterEach(async () => {
    await testDb.delete();
  });

  const sampleTweet: TweetEntity = {
    id: '2118641103071273016',
    url: 'https://x.com/mimmi_sak/status/2118641103071273016',
    author: {
      id: 'u1',
      name: 'Sak',
      handle: 'mimmi_sak',
      avatarUrl: '',
    },
    text: 'お品書き',
    media: [
      {
        index: 0,
        type: 'photo',
        url: 'https://pbs.twimg.com/media/img0.jpg?name=orig',
        thumbnailUrl: 'https://pbs.twimg.com/media/img0.jpg',
      },
      {
        index: 1,
        type: 'video',
        url: 'https://video.twimg.com/clip1.mp4',
        thumbnailUrl: 'https://pbs.twimg.com/media/poster1.jpg',
      },
    ],
    hasMedia: true,
    hasThread: false,
    createdAt: 1700000000000,
    fetchedAt: 1700000000000,
  };

  it('formats download filenames and sanitizes forbidden Windows characters', () => {
    const normal = formatDownloadFilename(
      '{author_handle}_{tweet_id}_{index}.{ext}',
      {
        authorHandle: 'mimmi_sak',
        tweetId: '2118641103071273016',
        index: 0,
        ext: 'jpg',
      },
    );
    expect(normal).toBe('mimmi_sak_2118641103071273016_0.jpg');

    const sanitized = formatDownloadFilename(
      'sub/{author_handle}:*{tweet_id}?_{index}.{ext}',
      {
        authorHandle: 'bad<handle>',
        tweetId: '123',
        index: 1,
        ext: 'mp4',
      },
    );
    expect(sanitized).toBe('sub_bad_handle___123__1.mp4');
  });

  it('saves and removes tweet media in OPFS and mediaVaultMeta', async () => {
    await testDb.tweets.put(sampleTweet);

    const writtenFiles = new Map<string, Blob>();
    const writeFile = vi.fn(async (opfsPath: string, blob: Blob) => {
      writtenFiles.set(opfsPath, blob);
      return blob.size;
    });
    const deleteFile = vi.fn(async (opfsPath: string) => {
      writtenFiles.delete(opfsPath);
    });
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('.mp4')) {
        return new Response(new Blob(['mp4-bytes'], { type: 'video/mp4' }), {
          status: 200,
          headers: { 'content-type': 'video/mp4' },
        });
      }
      return new Response(new Blob(['jpg-bytes'], { type: 'image/jpeg' }), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    }) as unknown as typeof fetch;

    const res = await saveTweetMediaToVault(sampleTweet.id, {
      database: testDb,
      writeFile,
      fetchFn,
    });
    expect(res).toEqual({ savedCount: 2, skippedCount: 0, failedCount: 0 });
    expect(writtenFiles.has('vault/2118641103071273016_0.jpg')).toBe(true);
    expect(writtenFiles.has('vault/2118641103071273016_1.mp4')).toBe(true);
    expect(await testDb.mediaVaultMeta.count()).toBe(2);

    // 2回目の実行では既存スキップされる
    const res2 = await saveTweetMediaToVault(sampleTweet.id, {
      database: testDb,
      writeFile,
      fetchFn,
    });
    expect(res2).toEqual({ savedCount: 0, skippedCount: 2, failedCount: 0 });

    const removed = await removeTweetMediaFromVault(sampleTweet.id, {
      database: testDb,
      deleteFile,
    });
    expect(removed).toBe(2);
    expect(writtenFiles.size).toBe(0);
    expect(await testDb.mediaVaultMeta.count()).toBe(0);
  });

  it('auto-vaults only when an assigned folder has autoVaultMedia enabled', async () => {
    await testDb.tweets.put(sampleTweet);

    const folders: Folder[] = [
      {
        id: 'f-normal',
        accountId: 'acc1',
        name: 'Normal',
        color: '#3B82F6',
        autoVaultMedia: false,
        autoSendToComiket: false,
        order: 0,
        createdAt: 1000,
      },
      {
        id: 'f-vault',
        accountId: 'acc1',
        name: 'Keep Forever',
        color: '#10B981',
        autoVaultMedia: true,
        autoSendToComiket: false,
        order: 1,
        createdAt: 2000,
      },
    ];
    await testDb.folders.bulkPut(folders);

    const writeFile = vi.fn(async (_p: string, b: Blob) => b.size);
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('.mp4')) {
        return new Response(new Blob(['video-data'], { type: 'video/mp4' }), {
          status: 200,
          headers: { 'content-type': 'video/mp4' },
        });
      }
      return new Response(new Blob(['data'], { type: 'image/jpeg' }), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    }) as unknown as typeof fetch;

    const triggeredOff = await maybeAutoVaultForFolders(
      ['f-normal'],
      sampleTweet.id,
      { database: testDb, writeFile, fetchFn },
    );
    expect(triggeredOff).toBe(false);
    expect(writeFile).not.toHaveBeenCalled();

    const triggeredOn = await maybeAutoVaultForFolders(
      ['f-normal', 'f-vault'],
      sampleTweet.id,
      { database: testDb, writeFile, fetchFn },
    );
    expect(triggeredOn).toBe(true);
    expect(writeFile).toHaveBeenCalledTimes(2);
    expect(await testDb.mediaVaultMeta.count()).toBe(2);
  });

  it('saves and removes quoted post media alongside parent tweet media in Vault', async () => {
    const quoteTweetWithOwnMedia: TweetEntity = {
      ...sampleTweet,
      id: '2119000000000000100',
      media: [
        {
          index: 0,
          type: 'photo',
          url: 'https://pbs.twimg.com/media/parent0.jpg?name=orig',
          thumbnailUrl: 'https://pbs.twimg.com/media/parent0.jpg',
        },
      ],
      quotedPost: {
        id: '2118000000000000055',
        authorName: 'Quoted',
        authorHandle: 'quoted_user',
        text: '引用元テキスト',
        url: 'https://x.com/quoted_user/status/2118000000000000055',
        media: [
          {
            index: 0,
            type: 'photo',
            url: 'https://pbs.twimg.com/media/q0.png?name=orig',
            thumbnailUrl: 'https://pbs.twimg.com/media/q0.png',
          },
        ],
      },
    };
    const quoteOnlyMediaTweet: TweetEntity = {
      ...sampleTweet,
      id: '2119000000000000200',
      media: [],
      hasMedia: false,
      quotedPost: {
        id: '2118000000000000066',
        authorName: 'Quoted Video',
        authorHandle: 'quoted_vid',
        text: '引用動画',
        url: 'https://x.com/quoted_vid/status/2118000000000000066',
        media: [
          {
            index: 0,
            type: 'video',
            url: 'https://video.twimg.com/qclip.mp4',
            thumbnailUrl: 'https://pbs.twimg.com/media/qposter.jpg',
          },
        ],
      },
    };

    await testDb.tweets.bulkPut([quoteTweetWithOwnMedia, quoteOnlyMediaTweet]);

    const writtenFiles = new Map<string, Blob>();
    const writeFile = vi.fn(async (opfsPath: string, blob: Blob) => {
      writtenFiles.set(opfsPath, blob);
      return blob.size;
    });
    const deleteFile = vi.fn(async (opfsPath: string) => {
      writtenFiles.delete(opfsPath);
    });
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('.mp4')) {
        return new Response(new Blob(['qmp4'], { type: 'video/mp4' }), {
          status: 200,
          headers: { 'content-type': 'video/mp4' },
        });
      }
      if (url.includes('.png')) {
        return new Response(new Blob(['qpng'], { type: 'image/png' }), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response(new Blob(['jpg'], { type: 'image/jpeg' }), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    }) as unknown as typeof fetch;

    const res1 = await saveTweetMediaToVault(quoteTweetWithOwnMedia.id, {
      database: testDb,
      writeFile,
      fetchFn,
    });
    expect(res1).toEqual({ savedCount: 2, skippedCount: 0, failedCount: 0 });
    expect(writtenFiles.has('vault/2119000000000000100_0.jpg')).toBe(true);
    expect(writtenFiles.has('vault/2119000000000000100_q_0.png')).toBe(true);

    const quotedMeta = await testDb.mediaVaultMeta.get('2119000000000000100_q_0');
    expect(quotedMeta?.mediaIndex).toBe(-1);

    const res2 = await saveTweetMediaToVault(quoteOnlyMediaTweet.id, {
      database: testDb,
      writeFile,
      fetchFn,
    });
    expect(res2).toEqual({ savedCount: 1, skippedCount: 0, failedCount: 0 });
    expect(writtenFiles.has('vault/2119000000000000200_q_0.mp4')).toBe(true);

    const removed1 = await removeTweetMediaFromVault(quoteTweetWithOwnMedia.id, {
      database: testDb,
      deleteFile,
    });
    expect(removed1).toBe(2);
    expect(writtenFiles.has('vault/2119000000000000100_0.jpg')).toBe(false);
    expect(writtenFiles.has('vault/2119000000000000100_q_0.png')).toBe(false);
    expect(writtenFiles.has('vault/2119000000000000200_q_0.mp4')).toBe(true);
  });

  it('populates thumbnailCache when saving media to Vault and restores photo thumbnails from OPFS on 404', async () => {
    await testDb.tweets.put(sampleTweet);

    const writtenFiles = new Map<string, Blob>();
    const writeFile = vi.fn(async (opfsPath: string, blob: Blob) => {
      writtenFiles.set(opfsPath, blob);
      return blob.size;
    });
    const readVaultFileFn = vi.fn(async (opfsPath: string) => {
      const b = writtenFiles.get(opfsPath);
      return b ? new File([b], 'cached.jpg', { type: b.type }) : null;
    });
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('.mp4')) {
        return new Response(new Blob(['mp4-bytes'], { type: 'video/mp4' }), {
          status: 200,
          headers: { 'content-type': 'video/mp4' },
        });
      }
      return new Response(new Blob(['jpg-bytes'], { type: 'image/jpeg' }), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    }) as unknown as typeof fetch;

    await saveTweetMediaToVault(sampleTweet.id, {
      database: testDb,
      writeFile,
      fetchFn,
    });

    // 写真・動画ポスター双方の thumbnailCache が生成される
    expect(
      await testDb.thumbnailCache.get(`${sampleTweet.id}_0`),
    ).toBeDefined();
    expect(
      await testDb.thumbnailCache.get(`${sampleTweet.id}_1`),
    ).toBeDefined();

    // 写真サムネキャッシュだけ消えて元URLが404でも、OPFS Vault からサムネを復元できる
    await testDb.thumbnailCache.delete(`${sampleTweet.id}_0`);
    const failingFetch = vi.fn(
      async () => new Response(null, { status: 404 }),
    ) as unknown as typeof fetch;

    const restored = await cacheThumbnailForMedia(
      sampleTweet.id,
      sampleTweet.media[0],
      testDb,
      failingFetch,
      { readVaultFileFn },
    );
    expect(restored).toBe(true);
    expect(failingFetch).not.toHaveBeenCalled();
    expect(
      await testDb.thumbnailCache.get(`${sampleTweet.id}_0`),
    ).toBeDefined();
  });

  it('backfills missing thumbnails once and avoids retrying 404 keys within the same session', async () => {
    resetFailedThumbnailCacheKeys();
    const tOk: TweetEntity = {
      ...sampleTweet,
      id: '3000000000000000001',
      media: [
        {
          index: 0,
          type: 'photo',
          url: 'https://pbs.twimg.com/media/ok.jpg?name=orig',
          thumbnailUrl: 'https://pbs.twimg.com/media/ok.jpg',
        },
      ],
    };
    const t404: TweetEntity = {
      ...sampleTweet,
      id: '3000000000000000002',
      media: [
        {
          index: 0,
          type: 'photo',
          url: 'https://pbs.twimg.com/media/gone.jpg?name=orig',
          thumbnailUrl: 'https://pbs.twimg.com/media/gone.jpg',
        },
      ],
    };

    await testDb.tweets.bulkPut([tOk, t404]);
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('gone.jpg')) {
        return new Response(null, { status: 404 });
      }
      return new Response(new Blob(['ok-img'], { type: 'image/jpeg' }), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    }) as unknown as typeof fetch;

    const cachedKeys: string[] = [];
    const res1 = await backfillMissingThumbnails([tOk, t404], {
      database: testDb,
      fetchFn,
      onCached: (k) => cachedKeys.push(k),
    });
    expect(res1).toEqual({ cachedCount: 1, skippedCount: 0, failedCount: 1 });
    expect(cachedKeys).toEqual([`${tOk.id}_0`]);
    expect(fetchFn).toHaveBeenCalledTimes(2);

    // 2回目は既存キャッシュも404失敗済みキーも再fetchしない
    const res2 = await backfillMissingThumbnails([tOk, t404], {
      database: testDb,
      fetchFn,
    });
    expect(res2).toEqual({ cachedCount: 0, skippedCount: 1, failedCount: 0 });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('refuses to save thumbnail images as video Vault files and repairs previously degraded video entries once real MP4 arrives', async () => {
    const degradedVideoTweet: TweetEntity = {
      ...sampleTweet,
      id: '3000000000000000099',
      media: [
        {
          index: 0,
          type: 'video',
          url: 'https://pbs.twimg.com/ext_tw_video_thumb/99/poster.jpg',
          thumbnailUrl: 'https://pbs.twimg.com/ext_tw_video_thumb/99/poster.jpg',
        },
      ],
    };
    await testDb.tweets.put(degradedVideoTweet);

    const writtenFiles = new Map<string, Blob>();
    const deletedFiles: string[] = [];
    const writeFile = vi.fn(async (opfsPath: string, blob: Blob) => {
      writtenFiles.set(opfsPath, blob);
      return blob.size;
    });
    const deleteFile = vi.fn(async (opfsPath: string) => {
      deletedFiles.push(opfsPath);
      writtenFiles.delete(opfsPath);
    });
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('.mp4')) {
        return new Response(new Blob(['real-mp4-bytes'], { type: 'video/mp4' }), {
          status: 200,
          headers: { 'content-type': 'video/mp4' },
        });
      }
      return new Response(new Blob(['poster-bytes'], { type: 'image/jpeg' }), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    }) as unknown as typeof fetch;

    // サムネURLしかない動画は Vault に誤保存しない（サムネキャッシュのみ作成）
    const resDegraded = await saveTweetMediaToVault(degradedVideoTweet.id, {
      database: testDb,
      writeFile,
      deleteFile,
      fetchFn,
    });
    expect(resDegraded).toEqual({ savedCount: 0, skippedCount: 0, failedCount: 1 });
    expect(writtenFiles.size).toBe(0);
    expect(await testDb.mediaVaultMeta.count()).toBe(0);

    // 過去に誤保存された image/jpeg の Vault メタが存在しても、本物の MP4 が入れば自動修復される
    await testDb.mediaVaultMeta.put({
      key: `${degradedVideoTweet.id}_0`,
      tweetId: degradedVideoTweet.id,
      mediaIndex: 0,
      opfsPath: `vault/${degradedVideoTweet.id}_0.jpg`,
      mimeType: 'image/jpeg',
      sizeBytes: 12,
      savedAt: 1000,
    });
    await testDb.tweets.put({
      ...degradedVideoTweet,
      media: [
        {
          index: 0,
          type: 'video',
          url: 'https://video.twimg.com/ext_tw_video/99/vid.mp4',
          thumbnailUrl: 'https://pbs.twimg.com/ext_tw_video_thumb/99/poster.jpg',
        },
      ],
    });

    const resRepaired = await saveTweetMediaToVault(degradedVideoTweet.id, {
      database: testDb,
      writeFile,
      deleteFile,
      fetchFn,
    });
    expect(resRepaired).toEqual({ savedCount: 1, skippedCount: 0, failedCount: 0 });
    expect(deletedFiles).toContain(`vault/${degradedVideoTweet.id}_0.jpg`);
    const meta = await testDb.mediaVaultMeta.get(`${degradedVideoTweet.id}_0`);
    expect(meta?.mimeType).toBe('video/mp4');
    expect(meta?.opfsPath).toBe(`vault/${degradedVideoTweet.id}_0.mp4`);
  });
});
