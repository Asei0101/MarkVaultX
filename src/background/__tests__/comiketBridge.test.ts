import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarkVaultDB, upsertSyncedBookmarks } from '../../db/dexie';
import { createFolder, createTag, setBookmarkFolders, setBookmarkTags } from '../../db/organization';
import { DEFAULT_APP_SETTINGS } from '../../db/settings';
import { SHARED_ACCOUNT_ID, type Account, type AppSettings, type TweetEntity } from '../../types';
import {
  checkComiketHealth,
  chunkComiketItems,
  clearComiketExportFlags,
  collectTweetImagesForComiket,
  ComiketSendAbortError,
  formatComiketSendSummary,
  maybeAutoSendComiketForFolders,
  sendBookmarksToComiket,
  type ComiketImportItem,
} from '../comiketBridge';

describe('comiketBridge', () => {
  let testDb: MarkVaultDB;

  const accA: Account = {
    id: 'acc1',
    handle: 'creator_fan',
    name: 'Fan',
    avatarUrl: '',
    lastSyncedAt: 1000,
  };

  const makeTweet = (
    id: string,
    media: TweetEntity['media'] = [],
  ): TweetEntity => ({
    id,
    url: `https://x.com/circle_a/status/${id}`,
    author: {
      id: `u_${id}`,
      name: 'サークルA',
      handle: 'circle_a',
      avatarUrl: 'https://pbs.twimg.com/profile_images/a.jpg',
    },
    text: `お品書き ${id}`,
    media,
    hasMedia: media.length > 0,
    hasThread: false,
    createdAt: 1730000000000,
    fetchedAt: 1730000000000,
  });

  const makeSettings = (overrides?: Partial<AppSettings['comiketIntegration']>): AppSettings => ({
    ...DEFAULT_APP_SETTINGS,
    comiketIntegration: {
      ...DEFAULT_APP_SETTINGS.comiketIntegration,
      enabled: true,
      baseUrl: 'http://localhost:3456',
      defaultTargetEvent: 'C108',
      ...overrides,
    },
  });

  beforeEach(async () => {
    testDb = new MarkVaultDB(`ComiketBridge_${Math.random().toString(36).slice(2)}`);
  });

  afterEach(async () => {
    await testDb.delete();
  });

  it('checks Comiket health status on /api/health', async () => {
    const okFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({ ok: true, app: 'comiket-planner', version: '1.2.0', activeEvent: 'C108' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    ) as unknown as typeof fetch;

    const okRes = await checkComiketHealth('http://localhost:3456/', { fetchFn: okFetch });
    expect(okRes.ok).toBe(true);
    expect(okRes.activeEvent).toBe('C108');
    expect(okFetch).toHaveBeenCalledWith(
      'http://localhost:3456/api/health',
      expect.objectContaining({ method: 'GET' }),
    );

    const errFetch = vi.fn(async () => new Response('Server Error', { status: 500 })) as unknown as typeof fetch;
    const errRes = await checkComiketHealth('http://localhost:3456', { fetchFn: errFetch });
    expect(errRes.ok).toBe(false);
    expect(errRes.error).toBe('HTTP 500');

    const netErrFetch = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    const netRes = await checkComiketHealth('http://localhost:3456', { fetchFn: netErrFetch });
    expect(netRes.ok).toBe(false);
    expect(netRes.error).toContain('ECONNREFUSED');
  });

  it('chunks items by maxItems and maxBase64Bytes without dropping oversized single items', () => {
    const makeItem = (id: string, base64Size: number): ComiketImportItem => ({
      platform: 'x',
      tweetId: id,
      tweetUrl: `https://x.com/a/status/${id}`,
      sourceUrl: `https://x.com/a/status/${id}`,
      authorName: 'A',
      authorHandle: 'a',
      pixivUserId: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      bookmarkedAt: '2026-01-01T00:00:00.000Z',
      text: '',
      folders: [],
      tags: [],
      note: '',
      images: [
        {
          index: 0,
          filename: `a_${id}_0.jpg`,
          mimeType: 'image/jpeg',
          base64: 'A'.repeat(base64Size),
        },
      ],
    });

    // 10件上限での分割 (12件 -> 10 + 2)
    const manyItems = Array.from({ length: 12 }, (_, i) => makeItem(`t${i}`, 10));
    const countChunks = chunkComiketItems(manyItems);
    expect(countChunks.map((c) => c.length)).toEqual([10, 2]);

    // バイト上限分割 + 単体で上限超過するアイテムも落とさず1件チャンクとして維持
    const byteItems = [
      makeItem('small1', 60),
      makeItem('small2', 50), // 60 + 50 > 100 -> 次チャンクへ
      makeItem('huge', 180),  // 単独で > 100 -> 1件チャンク
      makeItem('small3', 30),
    ];
    const byteChunks = chunkComiketItems(byteItems, { maxItems: 10, maxBase64Bytes: 100 });
    expect(byteChunks.map((c) => c.map((x) => x.tweetId))).toEqual([
      ['small1'],
      ['small2'],
      ['huge'],
      ['small3'],
    ]);
  });

  it('collects images with 3-tier fallback (OPFS -> fetch -> thumbnailCache) and uses poster for video/gif', async () => {
    const opfsBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const fetchBytes = new Uint8Array([0xff, 0xd8, 0xff]);
    const cacheBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46]);

    await testDb.mediaVaultMeta.put({
      key: '500_0',
      tweetId: '500',
      mediaIndex: 0,
      opfsPath: 'opfs/500_0.png',
      mimeType: 'image/png',
      sizeBytes: opfsBytes.byteLength,
      savedAt: 1000,
    });
    await testDb.thumbnailCache.put({
      key: '500_2',
      tweetId: '500',
      mediaIndex: 2,
      blob: new Blob([cacheBytes], { type: 'image/webp' }),
      sizeBytes: cacheBytes.byteLength,
      cachedAt: 1000,
    });

    const tweet = makeTweet('500', [
      {
        index: 0,
        type: 'photo',
        url: 'https://pbs.twimg.com/media/opfs.jpg',
        thumbnailUrl: 'https://pbs.twimg.com/media/opfs_thumb.jpg',
        width: 100,
        height: 100,
      },
      {
        index: 1,
        type: 'photo',
        url: 'https://pbs.twimg.com/media/direct.jpg',
        thumbnailUrl: 'https://pbs.twimg.com/media/direct_thumb.jpg',
        width: 100,
        height: 100,
      },
      {
        index: 2,
        type: 'photo',
        url: 'https://pbs.twimg.com/media/deleted.jpg',
        thumbnailUrl: 'https://pbs.twimg.com/media/deleted_thumb.jpg',
        width: 100,
        height: 100,
      },
      {
        index: 3,
        type: 'video',
        url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/1280x720/clip.mp4',
        thumbnailUrl: 'https://pbs.twimg.com/ext_tw_video_thumb/poster.jpg',
        width: 1280,
        height: 720,
      },
    ]);

    const readVaultFileFn = vi.fn(async (opfsPath: string) => {
      if (opfsPath === 'opfs/500_0.png') {
        return new Blob([opfsBytes], { type: 'image/png' }) as unknown as File;
      }
      return null;
    });

    const fetchedUrls: string[] = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url === 'https://pbs.twimg.com/media/deleted.jpg') {
        return new Response('Not Found', { status: 404 });
      }
      if (url === 'https://pbs.twimg.com/media/direct.jpg') {
        return new Response(fetchBytes, {
          status: 200,
          headers: { 'Content-Type': 'image/jpeg' },
        });
      }
      if (url === 'https://pbs.twimg.com/ext_tw_video_thumb/poster.jpg') {
        return new Response(fetchBytes, {
          status: 200,
          headers: { 'Content-Type': 'image/jpeg' },
        });
      }
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;

    const images = await collectTweetImagesForComiket(tweet, {
      database: testDb,
      readVaultFileFn,
      fetchFn,
    });

    expect(images).toHaveLength(4);
    expect(images[0].filename).toBe('circle_a_500_0.png');
    expect(images[0].mimeType).toBe('image/png');
    expect(images[1].filename).toBe('circle_a_500_1.jpg');
    expect(images[2].filename).toBe('circle_a_500_2.webp');
    expect(images[3].filename).toBe('circle_a_500_3.jpg');
    expect(images[0].base64.startsWith('data:')).toBe(false);
    // 動画本体(.mp4)ではなくポスター画像を取得していること
    expect(fetchedUrls).toContain('https://pbs.twimg.com/ext_tw_video_thumb/poster.jpg');
    expect(fetchedUrls.some((u) => u.endsWith('.mp4'))).toBe(false);
  });

  it('posts formatted items to /api/import/bookmarks and persists externalExports.comiket', async () => {
    const tweet = makeTweet('700', [
      {
        index: 0,
        type: 'photo',
        url: 'https://pbs.twimg.com/media/oshinagaki.png',
        thumbnailUrl: 'https://pbs.twimg.com/media/oshinagaki.png',
        width: 800,
        height: 1200,
      },
    ]);
    await upsertSyncedBookmarks(
      { account: accA, tweets: [tweet], syncedAt: 2000 },
      testDb,
    );
    const folder = await createFolder({ accountId: SHARED_ACCOUNT_ID, name: 'C108' }, testDb);
    const tag = await createTag({ accountId: SHARED_ACCOUNT_ID, name: '東館' }, testDb);
    await setBookmarkFolders(accA.id, '700', [folder.id], { database: testDb });
    await setBookmarkTags(accA.id, '700', [tag.id], { database: testDb });

    const postedBodies: Array<{
      source?: string;
      targetEvent?: string;
      items?: ComiketImportItem[];
    }> = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://pbs.twimg.com/media/oshinagaki.png') {
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      if (url === 'http://localhost:3456/api/import/bookmarks') {
        postedBodies.push(
          JSON.parse(String(init?.body ?? '{}')) as {
            source?: string;
            targetEvent?: string;
            items?: ComiketImportItem[];
          },
        );
        return new Response(
          JSON.stringify({
            ok: true,
            event: 'C108',
            imported: 1,
            merged: 0,
            skipped: 0,
            details: [{ tweetId: '700', action: 'imported' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;

    const result = await sendBookmarksToComiket(
      { targets: [{ accountId: accA.id, tweetId: '700' }], targetEvent: 'C108' },
      {
        database: testDb,
        fetchFn,
        getSettingsFn: async () => makeSettings(),
        hasPermissionFn: async () => true,
      },
    );

    expect(result.ok).toBe(true);
    expect(result.imported).toBe(1);
    expect(result.sentCount).toBe(1);
    expect(postedBodies).toHaveLength(1);
    const postedBody = postedBodies[0];
    expect(postedBody.source).toBe('markvault-x');
    expect(postedBody.targetEvent).toBe('C108');
    const items = postedBody.items ?? [];
    expect(items).toHaveLength(1);
    expect(items[0].platform).toBe('x');
    expect(items[0].sourceUrl).toBe(tweet.url);
    expect(items[0].folders).toEqual(['C108']);
    expect(items[0].tags).toEqual(['東館']);
    expect(items[0].images[0].base64).toBe(btoa('\x01\x02\x03\x04'));

    const savedBm = await testDb.accountBookmarks.get([accA.id, '700']);
    expect(savedBm?.externalExports?.comiket?.event).toBe('C108');
    expect(typeof savedBm?.externalExports?.comiket?.exportedAt).toBe('number');
  });

  it('auto-sends on autoSendToComiket folder assignment when enabled and online, and skips silently when offline or disabled', async () => {
    const tweet = makeTweet('800');
    await upsertSyncedBookmarks({ account: accA, tweets: [tweet], syncedAt: 3000 }, testDb);
    const autoFolder = await createFolder(
      { accountId: SHARED_ACCOUNT_ID, name: 'C108巡回', autoSendToComiket: true },
      testDb,
    );
    const normalFolder = await createFolder(
      { accountId: SHARED_ACCOUNT_ID, name: '一般', autoSendToComiket: false },
      testDb,
    );

    // 0. autoSendToComiket=false の通常フォルダでは fetch せずスキップ
    const spyFetch = vi.fn() as unknown as typeof fetch;
    const normalRes = await maybeAutoSendComiketForFolders(
      accA.id,
      '800',
      [normalFolder.id],
      {
        database: testDb,
        fetchFn: spyFetch,
        getSettingsFn: async () => makeSettings({ enabled: true }),
        hasPermissionFn: async () => true,
      },
    );
    expect(normalRes).toEqual({ triggered: false });
    expect(spyFetch).not.toHaveBeenCalled();

    // 1. disabled の場合は何もしない
    const disabledRes = await maybeAutoSendComiketForFolders(
      accA.id,
      '800',
      [autoFolder.id],
      {
        database: testDb,
        getSettingsFn: async () => makeSettings({ enabled: false }),
        hasPermissionFn: async () => true,
      },
    );
    expect(disabledRes).toEqual({ triggered: false });

    // 2. offline (health error) の場合もサイレントにスキップ
    const offlineFetch = vi.fn(async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    const offlineRes = await maybeAutoSendComiketForFolders(
      accA.id,
      '800',
      [autoFolder.id],
      {
        database: testDb,
        fetchFn: offlineFetch,
        getSettingsFn: async () => makeSettings({ enabled: true }),
        hasPermissionFn: async () => true,
      },
    );
    expect(offlineRes).toEqual({ triggered: false });

    // 3. enabled & online -> 自動送信成功して externalExports.comiket を更新
    const onlineFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/health')) {
        return new Response(
          JSON.stringify({ ok: true, activeEvent: 'C108' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/import/bookmarks')) {
        return new Response(
          JSON.stringify({ ok: true, event: 'C108', imported: 1, merged: 0, skipped: 0 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;

    const onlineRes = await maybeAutoSendComiketForFolders(
      accA.id,
      '800',
      [autoFolder.id],
      {
        database: testDb,
        fetchFn: onlineFetch,
        getSettingsFn: async () => makeSettings({ enabled: true }),
        hasPermissionFn: async () => true,
      },
    );
    expect(onlineRes).toEqual({ triggered: true, event: 'C108' });
    const bm = await testDb.accountBookmarks.get([accA.id, '800']);
    expect(bm?.externalExports?.comiket?.event).toBe('C108');
  });

  it('aborts cleanly during image collection or before sending when AbortSignal is aborted', async () => {
    const t1 = makeTweet('901', [
      {
        index: 0,
        type: 'photo',
        url: 'https://pbs.twimg.com/media/p1.jpg',
        thumbnailUrl: 'https://pbs.twimg.com/media/p1.jpg',
        width: 100,
        height: 100,
      },
    ]);
    const t2 = makeTweet('902', [
      {
        index: 0,
        type: 'photo',
        url: 'https://pbs.twimg.com/media/p2.jpg',
        thumbnailUrl: 'https://pbs.twimg.com/media/p2.jpg',
        width: 100,
        height: 100,
      },
    ]);
    await upsertSyncedBookmarks({ account: accA, tweets: [t1, t2], syncedAt: 4000 }, testDb);

    // 1. 事前 abort 済みなら即中断
    const preController = new AbortController();
    preController.abort();
    const neverFetch = vi.fn() as unknown as typeof fetch;
    await expect(
      sendBookmarksToComiket(
        {
          targets: [
            { accountId: accA.id, tweetId: '901' },
            { accountId: accA.id, tweetId: '902' },
          ],
          targetEvent: 'C108',
          signal: preController.signal,
        },
        {
          database: testDb,
          fetchFn: neverFetch,
          getSettingsFn: async () => makeSettings(),
          hasPermissionFn: async () => true,
        },
      ),
    ).rejects.toBeInstanceOf(ComiketSendAbortError);
    expect(neverFetch).not.toHaveBeenCalled();

    // 2. 画像収集中に abort したら2件目や /api/import/bookmarks POST は呼ばれない
    const midController = new AbortController();
    const fetchedUrls: string[] = [];
    const midFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url === 'https://pbs.twimg.com/media/p1.jpg') {
        midController.abort();
        return new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'Content-Type': 'image/jpeg' },
        });
      }
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;

    await expect(
      sendBookmarksToComiket(
        {
          targets: [
            { accountId: accA.id, tweetId: '901' },
            { accountId: accA.id, tweetId: '902' },
          ],
          targetEvent: 'C108',
          signal: midController.signal,
        },
        {
          database: testDb,
          fetchFn: midFetch,
          getSettingsFn: async () => makeSettings(),
          hasPermissionFn: async () => true,
        },
      ),
    ).rejects.toBeInstanceOf(ComiketSendAbortError);

    expect(fetchedUrls).toEqual(['https://pbs.twimg.com/media/p1.jpg']);
  });

  it('clears externalExports.comiket flags for specific targets or all records', async () => {
    const t1 = makeTweet('951');
    const t2 = makeTweet('952');
    await upsertSyncedBookmarks({ account: accA, tweets: [t1, t2], syncedAt: 5000 }, testDb);

    await testDb.accountBookmarks.update([accA.id, '951'], {
      externalExports: { comiket: { event: 'C108', exportedAt: 5001 } },
    });
    await testDb.accountBookmarks.update([accA.id, '952'], {
      externalExports: { comiket: { event: 'C108', exportedAt: 5002 } },
    });

    // 指定した1件のみ解除
    const partialCount = await clearComiketExportFlags(
      [{ accountId: accA.id, tweetId: '951' }],
      testDb,
    );
    expect(partialCount).toBe(1);
    expect((await testDb.accountBookmarks.get([accA.id, '951']))?.externalExports).toBeUndefined();
    expect((await testDb.accountBookmarks.get([accA.id, '952']))?.externalExports?.comiket?.event).toBe('C108');

    // targets 省略時は残りの全件を解除
    const allCount = await clearComiketExportFlags(undefined, testDb);
    expect(allCount).toBe(1);
    expect((await testDb.accountBookmarks.get([accA.id, '952']))?.externalExports).toBeUndefined();
  });

  it('parses Comiket Planner v5/v6 response counts (createdCount, matchedCount, pendingCount, skippedCount) and formats summary', async () => {
    const t1 = makeTweet('961');
    const t2 = makeTweet('962');
    const t3 = makeTweet('963');
    await upsertSyncedBookmarks({ account: accA, tweets: [t1, t2, t3], syncedAt: 6000 }, testDb);

    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ok: true,
          event: 'C109',
          policy: 'pending_inbox',
          matchedCount: 1,
          createdCount: 0,
          pendingCount: 2,
          skippedCount: 0,
          dismissedSkippedCount: 0,
          savedImageCount: 3,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    ) as unknown as typeof fetch;

    const result = await sendBookmarksToComiket(
      {
        targets: [
          { accountId: accA.id, tweetId: '961' },
          { accountId: accA.id, tweetId: '962' },
          { accountId: accA.id, tweetId: '963' },
        ],
        targetEvent: 'C109',
      },
      {
        database: testDb,
        fetchFn: mockFetch,
        getSettingsFn: async () => makeSettings(),
        hasPermissionFn: async () => true,
      },
    );

    expect(result.ok).toBe(true);
    expect(result.event).toBe('C109');
    expect(result.imported).toBe(0);
    expect(result.merged).toBe(1);
    expect(result.pending).toBe(2);
    expect(result.skipped).toBe(0);
    expect(result.sentCount).toBe(3);
    expect(formatComiketSendSummary(result)).toBe('C109へ送信完了（名寄せ 1件・保留 2件）');
  });
});
