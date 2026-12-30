import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MarkVaultDB,
  resolveCanonicalAccount,
  updateBookmarkNote,
  upsertAccountInfo,
  upsertSyncedBookmarks,
} from '../dexie';
import type { Account, TweetEntity } from '../../types';

describe('dexieSync', () => {
  let testDb: MarkVaultDB;

  beforeEach(() => {
    testDb = new MarkVaultDB(`MarkVaultTest_${Math.random().toString(36).slice(2)}`);
  });

  afterEach(async () => {
    await testDb.delete();
  });

  const makeTweet = (id: string, text: string): TweetEntity => ({
    id,
    url: `https://x.com/author/status/${id}`,
    author: {
      id: 'u1',
      name: 'Author',
      handle: 'author',
      avatarUrl: '',
    },
    text,
    media: [],
    hasMedia: false,
    hasThread: false,
    createdAt: 1700000000000,
    fetchedAt: 1700000000000,
  });

  it('shares tweets across accounts while isolating accountBookmarks', async () => {
    const accA: Account = {
      id: 'accA',
      handle: 'alpha',
      name: 'Alpha',
      avatarUrl: '',
      lastSyncedAt: 1000,
    };
    const accB: Account = {
      id: 'accB',
      handle: 'beta',
      name: 'Beta',
      avatarUrl: '',
      lastSyncedAt: 2000,
    };

    const sharedTweet = makeTweet('2118641103071273016', 'Shared post');

    const resA = await upsertSyncedBookmarks(
      { account: accA, tweets: [sharedTweet], syncedAt: 1000 },
      testDb,
    );
    expect(resA).toEqual({
      addedCount: 1,
      updatedCount: 0,
      totalForAccount: 1,
    });

    const resB = await upsertSyncedBookmarks(
      { account: accB, tweets: [sharedTweet], syncedAt: 2000 },
      testDb,
    );
    expect(resB).toEqual({
      addedCount: 1,
      updatedCount: 0,
      totalForAccount: 1,
    });

    expect(await testDb.tweets.count()).toBe(1);
    expect(await testDb.accountBookmarks.count()).toBe(2);
    expect(await testDb.accounts.count()).toBe(2);
  });

  it('preserves existing notes, folders, tags, and status on re-sync', async () => {
    const accA: Account = {
      id: 'accA',
      handle: 'alpha',
      name: 'Alpha',
      avatarUrl: '',
      lastSyncedAt: 1000,
    };

    const tweet = makeTweet('2118641103071273099', 'Initial text');
    await upsertSyncedBookmarks(
      { account: accA, tweets: [tweet], syncedAt: 1000 },
      testDb,
    );

    await updateBookmarkNote('accA', tweet.id, '重要なメモ', testDb);
    await testDb.accountBookmarks.update(['accA', tweet.id], {
      folderIds: ['f1'],
      tagIds: ['t1'],
      isReviewed: true,
      status: 'archived',
    });

    const updatedTweet = makeTweet('2118641103071273099', 'Updated text');
    const res = await upsertSyncedBookmarks(
      { account: accA, tweets: [updatedTweet], syncedAt: 5000 },
      testDb,
    );
    expect(res).toEqual({
      addedCount: 0,
      updatedCount: 1,
      totalForAccount: 1,
    });

    const savedTweet = await testDb.tweets.get(tweet.id);
    expect(savedTweet?.text).toBe('Updated text');

    const savedBookmark = await testDb.accountBookmarks.get(['accA', tweet.id]);
    expect(savedBookmark?.note).toBe('重要なメモ');
    expect(savedBookmark?.folderIds).toEqual(['f1']);
    expect(savedBookmark?.tagIds).toEqual(['t1']);
    expect(savedBookmark?.isReviewed).toBe(true);
    expect(savedBookmark?.status).toBe('archived');
  });

  it('stores sortIndex and backfills on re-sync without overwriting organization fields', async () => {
    const accA: Account = {
      id: 'accA',
      handle: 'alpha',
      name: 'Alpha',
      avatarUrl: '',
      lastSyncedAt: 1000,
    };

    const page1Tweet = makeTweet('2118641103071273100', 'Newer bookmark');
    const page2Tweet = makeTweet('2118641103071273050', 'Older bookmark');

    // ページ1を先に同期（大きい sortIndex）
    await upsertSyncedBookmarks(
      {
        account: accA,
        tweets: [page1Tweet],
        sortIndexByTweetId: { [page1Tweet.id]: '2119000000000000000' },
        syncedAt: Date.UTC(2026, 10, 21, 10, 0),
      },
      testDb,
    );

    // ページ2を後から（大きい syncedAt で）同期（小さい sortIndex）
    await upsertSyncedBookmarks(
      {
        account: accA,
        tweets: [page2Tweet],
        sortIndexByTweetId: { [page2Tweet.id]: '2118000000000000000' },
        syncedAt: Date.UTC(2026, 10, 21, 10, 5),
      },
      testDb,
    );

    const bm1 = await testDb.accountBookmarks.get(['accA', page1Tweet.id]);
    const bm2 = await testDb.accountBookmarks.get(['accA', page2Tweet.id]);
    expect(bm1?.sortIndex).toBe('2119000000000000000');
    expect(bm2?.sortIndex).toBe('2118000000000000000');
    expect(BigInt(bm1!.sortIndex!) > BigInt(bm2!.sortIndex!)).toBe(true);

    // 既存ブックマーク（sortIndexなし）へ整理データを付けたあとに再同期でsortIndexだけバックフィル
    const legacyTweet = makeTweet('2118641103071273010', 'Legacy');
    await upsertSyncedBookmarks(
      { account: accA, tweets: [legacyTweet], syncedAt: Date.UTC(2026, 10, 21, 10, 0) },
      testDb,
    );
    await testDb.accountBookmarks.update(['accA', legacyTweet.id], {
      folderIds: ['f-keep'],
      note: 'keep-note',
    });

    await upsertSyncedBookmarks(
      {
        account: accA,
        tweets: [legacyTweet],
        sortIndexByTweetId: { [legacyTweet.id]: '2117000000000000000' },
        syncedAt: Date.UTC(2026, 10, 21, 11, 0),
      },
      testDb,
    );

    const backfilled = await testDb.accountBookmarks.get(['accA', legacyTweet.id]);
    expect(backfilled?.sortIndex).toBe('2117000000000000000');
    expect(backfilled?.folderIds).toEqual(['f-keep']);
    expect(backfilled?.note).toBe('keep-note');
  });

  it('keeps paginated older bookmarks below existing bookmarks even without sortIndex', async () => {
    const accA: Account = {
      id: 'accA',
      handle: 'alpha',
      name: 'Alpha',
      avatarUrl: '',
      lastSyncedAt: 1000,
    };

    const page1 = makeTweet('2118641103071273200', 'Page 1 newest');
    const page2 = makeTweet('2118641103071273100', 'Page 2 older');

    await upsertSyncedBookmarks(
      {
        account: accA,
        tweets: [page1],
        isPaginated: false,
        syncedAt: Date.UTC(2026, 10, 21, 10, 0),
      },
      testDb,
    );

    // 10秒後にスクロールして2ページ目を受信（sortIndex なし）
    await upsertSyncedBookmarks(
      {
        account: accA,
        tweets: [page2],
        isPaginated: true,
        syncedAt: Date.UTC(2026, 10, 21, 10, 10),
      },
      testDb,
    );

    const bm1 = await testDb.accountBookmarks.get(['accA', page1.id]);
    const bm2 = await testDb.accountBookmarks.get(['accA', page2.id]);
    expect(bm2!.bookmarkedAt).toBeLessThan(bm1!.bookmarkedAt);
  });

  it('anchors paginated batches below anchorTweetId and resolves handle:* to canonical accounts', async () => {
    const canonicalAcc: Account = {
      id: '9001',
      handle: 'AlphaUser',
      name: 'Alpha Canonical',
      avatarUrl: 'https://example.com/a.png',
      lastSyncedAt: 1000,
    };

    const t1 = makeTweet('2118641103071273300', 'Top 1');
    const t2 = makeTweet('2118641103071273200', 'Top 2 (anchor)');
    const t3 = makeTweet('2118641103071273100', 'Page 2 item');

    await upsertSyncedBookmarks(
      {
        account: canonicalAcc,
        tweets: [t1, t2],
        isPaginated: false,
        syncedAt: Date.UTC(2026, 10, 21, 10, 0),
      },
      testDb,
    );

    const tempHandleAccount: Account = {
      id: 'handle:alphauser',
      handle: 'alphauser',
      name: 'alphauser',
      avatarUrl: '',
      lastSyncedAt: Date.UTC(2026, 10, 21, 10, 5),
    };
    const resolved = await resolveCanonicalAccount(tempHandleAccount, testDb);
    expect(resolved.id).toBe('9001');

    await upsertSyncedBookmarks(
      {
        account: tempHandleAccount,
        tweets: [t3],
        isPaginated: true,
        anchorTweetId: t2.id,
        syncedAt: Date.UTC(2026, 10, 21, 10, 5),
      },
      testDb,
    );

    const bm1 = await testDb.accountBookmarks.get(['9001', t1.id]);
    const bm2 = await testDb.accountBookmarks.get(['9001', t2.id]);
    const bm3 = await testDb.accountBookmarks.get(['9001', t3.id]);
    expect(bm1!.bookmarkedAt).toBeGreaterThan(bm2!.bookmarkedAt);
    expect(bm2!.bookmarkedAt).toBeGreaterThan(bm3!.bookmarkedAt);
  });

  it('updates and clears bookmark notes reliably via updateBookmarkNote', async () => {
    const acc: Account = {
      id: 'accNote',
      handle: 'note_user',
      name: 'Note User',
      avatarUrl: '',
      lastSyncedAt: 1000,
    };
    const tweet = makeTweet('2118641103071273999', 'Note target');

    await upsertSyncedBookmarks(
      {
        account: acc,
        tweets: [tweet],
        syncedAt: 1000,
      },
      testDb,
    );

    const added = await updateBookmarkNote(
      acc.id,
      tweet.id,
      '初回メモ https://example.com',
      testDb,
    );
    expect(added).toBe(1);
    expect((await testDb.accountBookmarks.get([acc.id, tweet.id]))?.note).toBe(
      '初回メモ https://example.com',
    );

    const edited = await updateBookmarkNote(acc.id, tweet.id, '編集後メモ', testDb);
    expect(edited).toBe(1);
    expect((await testDb.accountBookmarks.get([acc.id, tweet.id]))?.note).toBe(
      '編集後メモ',
    );

    const cleared = await updateBookmarkNote(acc.id, tweet.id, '', testDb);
    expect(cleared).toBe(1);
    expect((await testDb.accountBookmarks.get([acc.id, tweet.id]))?.note).toBe(
      '',
    );

    const missing = await updateBookmarkNote(acc.id, 'non_existent', 'x', testDb);
    expect(missing).toBe(0);
  });

  it('keeps deleted or suspended bookmarks in their original order when re-syncing without them', async () => {
    const acc: Account = {
      id: 'accOrder',
      handle: 'order_user',
      name: 'Order User',
      avatarUrl: '',
      lastSyncedAt: 1000,
    };

    const t1 = makeTweet('2118641103071273500', 'Post 1 (newest)');
    const t2 = makeTweet('2118641103071273400', 'Post 2 (will be deleted)');
    const t3 = makeTweet('2118641103071273300', 'Post 3');
    const t4 = makeTweet('2118641103071273200', 'Post 4 (page 2, will be deleted)');
    const t5 = makeTweet('2118641103071273100', 'Post 5 (page 2)');

    // 初回同期: 1ページ目 (t1, t2, t3) と 2ページ目 (t4, t5)
    await upsertSyncedBookmarks(
      {
        account: acc,
        tweets: [t1, t2, t3],
        isPaginated: false,
        syncedAt: Date.UTC(2026, 10, 20, 10, 0),
      },
      testDb,
    );
    await upsertSyncedBookmarks(
      {
        account: acc,
        tweets: [t4, t5],
        isPaginated: true,
        anchorTweetId: t3.id,
        syncedAt: Date.UTC(2026, 10, 20, 10, 1),
      },
      testDb,
    );

    const beforeBms = await testDb.accountBookmarks.bulkGet([
      [acc.id, t1.id],
      [acc.id, t2.id],
      [acc.id, t3.id],
      [acc.id, t4.id],
      [acc.id, t5.id],
    ]);
    const origAt = beforeBms.map((b) => b!.bookmarkedAt);
    expect(origAt[0]).toBeGreaterThan(origAt[1]);
    expect(origAt[1]).toBeGreaterThan(origAt[2]);
    expect(origAt[2]).toBeGreaterThan(origAt[3]);
    expect(origAt[3]).toBeGreaterThan(origAt[4]);

    // t2, t4 がX側で削除・凍結され、新着 t0 が追加された状態で再同期
    const t0 = makeTweet('2118641103071273600', 'Post 0 (brand new)');
    await upsertSyncedBookmarks(
      {
        account: acc,
        tweets: [t0, t1, t3],
        isPaginated: false,
        syncedAt: Date.UTC(2026, 10, 25, 12, 0),
      },
      testDb,
    );
    await upsertSyncedBookmarks(
      {
        account: acc,
        tweets: [t5],
        isPaginated: true,
        anchorTweetId: t3.id,
        syncedAt: Date.UTC(2026, 10, 25, 12, 1),
      },
      testDb,
    );

    const afterBms = await testDb.accountBookmarks.bulkGet([
      [acc.id, t0.id],
      [acc.id, t1.id],
      [acc.id, t2.id],
      [acc.id, t3.id],
      [acc.id, t4.id],
      [acc.id, t5.id],
    ]);

    expect(afterBms[1]!.bookmarkedAt).toBe(origAt[0]);
    expect(afterBms[2]!.bookmarkedAt).toBe(origAt[1]);
    expect(afterBms[3]!.bookmarkedAt).toBe(origAt[2]);
    expect(afterBms[4]!.bookmarkedAt).toBe(origAt[3]);
    expect(afterBms[5]!.bookmarkedAt).toBe(origAt[4]);
    expect(afterBms[0]!.bookmarkedAt).toBeGreaterThan(afterBms[1]!.bookmarkedAt);
  });

  it('preserves existing quotedPost, media, text, and avatarUrl on partial/degraded re-sync', async () => {
    const acc: Account = {
      id: 'accMerge',
      handle: 'merge_user',
      name: 'Merge User',
      avatarUrl: '',
      lastSyncedAt: 1000,
    };

    const richTweet: TweetEntity = {
      id: '2118641103071273777',
      url: 'https://x.com/artist/status/2118641103071273777',
      author: {
        id: '999',
        name: 'Artist',
        handle: 'artist',
        avatarUrl: 'https://pbs.twimg.com/profile_images/artist.jpg',
      },
      text: '元の本文テキスト',
      media: [
        {
          index: 0,
          type: 'video',
          url: 'https://video.twimg.com/high.mp4',
          thumbnailUrl: 'https://pbs.twimg.com/media/poster.jpg',
          durationMs: 12000,
        },
      ],
      quotedPost: {
        id: '2118641103071273001',
        authorName: 'Quoted Author',
        authorHandle: 'quoted_author',
        text: '引用元テキスト（後で削除される）',
        url: 'https://x.com/quoted_author/status/2118641103071273001',
        media: [
          {
            index: 0,
            type: 'photo',
            url: 'https://pbs.twimg.com/media/q.jpg?name=orig',
            thumbnailUrl: 'https://pbs.twimg.com/media/q.jpg',
          },
        ],
      },
      hasMedia: true,
      hasThread: true,
      createdAt: 1700000000000,
      fetchedAt: 1700000000000,
    };

    await upsertSyncedBookmarks(
      { account: acc, tweets: [richTweet], syncedAt: 1000 },
      testDb,
    );

    // 引用元が削除されて quotedPost が欠落し、DOMフォールバック相当の簡易データが来た場合
    const degradedTweet: TweetEntity = {
      id: richTweet.id,
      url: `https://x.com/i/web/status/${richTweet.id}`,
      author: {
        id: 'handle:artist',
        name: 'X Post',
        handle: 'unknown',
        avatarUrl: '',
      },
      text: '',
      media: [
        {
          index: 0,
          type: 'video',
          url: 'https://pbs.twimg.com/media/poster.jpg',
          thumbnailUrl: 'https://pbs.twimg.com/media/poster.jpg',
        },
      ],
      quotedPost: undefined,
      hasMedia: true,
      hasThread: false,
      createdAt: 1700000000000,
      fetchedAt: 5000,
    };

    await upsertSyncedBookmarks(
      { account: acc, tweets: [degradedTweet], syncedAt: 5000 },
      testDb,
    );

    const saved = await testDb.tweets.get(richTweet.id);
    expect(saved?.quotedPost?.id).toBe('2118641103071273001');
    expect(saved?.quotedPost?.text).toBe('引用元テキスト（後で削除される）');
    expect(saved?.text).toBe('元の本文テキスト');
    expect(saved?.author.id).toBe('999');
    expect(saved?.author.handle).toBe('artist');
    expect(saved?.author.avatarUrl).toBe(
      'https://pbs.twimg.com/profile_images/artist.jpg',
    );
    expect(saved?.media[0].url).toBe('https://video.twimg.com/high.mp4');
    expect(saved?.hasThread).toBe(true);
  });

  it('migrates handle:* placeholder account data into canonical numeric account', async () => {
    const placeholderAcc: Account = {
      id: 'handle:sak_user',
      handle: 'sak_user',
      name: 'sak_user',
      avatarUrl: '',
      lastSyncedAt: 1000,
    };
    const t1 = makeTweet('2118641103071273801', 'Saved under placeholder');
    const t2 = makeTweet('2118641103071273802', 'Shared tweet');

    await upsertSyncedBookmarks(
      { account: placeholderAcc, tweets: [t1, t2], syncedAt: 1000 },
      testDb,
    );
    await testDb.accountBookmarks.update([placeholderAcc.id, t1.id], {
      folderIds: ['f-placeholder'],
      tagIds: ['tag-placeholder'],
      note: '仮アカウント時のメモ',
      isReviewed: true,
      updatedAt: 2000,
    });
    await testDb.folders.add({
      id: 'f-placeholder',
      accountId: placeholderAcc.id,
      name: 'MyFolder',
      color: '#3B82F6',
      autoVaultMedia: false,
      autoSendToComiket: false,
      order: 0,
      createdAt: 1000,
    });
    await testDb.tags.add({
      id: 'tag-placeholder',
      accountId: placeholderAcc.id,
      name: 'MyTag',
      color: '#10B981',
      order: 0,
      createdAt: 1000,
    });

    const canonicalAcc: Account = {
      id: '1234567890',
      handle: 'sak_user',
      name: 'Sak Real',
      avatarUrl: 'https://example.com/av.png',
      lastSyncedAt: 5000,
    };
    await upsertAccountInfo(canonicalAcc, testDb);

    expect(await testDb.accounts.get(placeholderAcc.id)).toBeUndefined();
    expect((await testDb.accounts.get(canonicalAcc.id))?.name).toBe('Sak Real');

    const migratedBm1 = await testDb.accountBookmarks.get([
      canonicalAcc.id,
      t1.id,
    ]);
    expect(migratedBm1?.folderIds).toEqual(['f-placeholder']);
    expect(migratedBm1?.tagIds).toEqual(['tag-placeholder']);
    expect(migratedBm1?.note).toBe('仮アカウント時のメモ');
    expect(migratedBm1?.isReviewed).toBe(true);

    expect(
      (await testDb.folders.get('f-placeholder'))?.accountId,
    ).toBe(canonicalAcc.id);
    expect(
      (await testDb.tags.get('tag-placeholder'))?.accountId,
    ).toBe(canonicalAcc.id);
  });

  it('upgrades incomplete DOM fallback tweets with rich GraphQL data while refusing degraded overwrites', async () => {
    const acc: Account = {
      id: 'accEnrich',
      handle: 'enrich_user',
      name: 'Enrich User',
      avatarUrl: '',
      lastSyncedAt: 1000,
    };

    const domTweet: TweetEntity = {
      id: '2118641103071273900',
      url: 'https://x.com/artist/status/2118641103071273900',
      author: {
        id: 'handle:artist',
        name: 'Artist',
        handle: 'artist',
        avatarUrl: '',
      },
      text: '省略された本文...',
      media: [
        {
          index: 0,
          type: 'video',
          url: '',
          thumbnailUrl: 'https://pbs.twimg.com/ext_tw_video_thumb/1/p.jpg',
        },
      ],
      hasMedia: true,
      hasThread: false,
      createdAt: 1700000000000,
      fetchedAt: 1000,
    };

    await upsertSyncedBookmarks(
      { account: acc, tweets: [domTweet], syncedAt: 1000 },
      testDb,
    );

    const richTweet: TweetEntity = {
      ...domTweet,
      author: {
        id: '99887766',
        name: 'Artist Real',
        handle: 'artist',
        avatarUrl: 'https://pbs.twimg.com/profile_images/real.jpg',
      },
      text: '省略されていない完全な長文ノートツイート本文です。詳細はこちら https://example.com',
      media: [
        {
          index: 0,
          type: 'video',
          url: 'https://video.twimg.com/ext_tw_video/1/hd.mp4',
          thumbnailUrl: 'https://pbs.twimg.com/ext_tw_video_thumb/1/p.jpg',
          durationMs: 18500,
        },
        {
          index: 1,
          type: 'photo',
          url: 'https://pbs.twimg.com/media/second.jpg?name=orig',
          thumbnailUrl: 'https://pbs.twimg.com/media/second.jpg',
        },
      ],
      fetchedAt: 2000,
    };

    await upsertSyncedBookmarks(
      { account: acc, tweets: [richTweet], syncedAt: 2000 },
      testDb,
    );

    const upgraded = await testDb.tweets.get(domTweet.id);
    expect(upgraded?.author.id).toBe('99887766');
    expect(upgraded?.text).toBe(richTweet.text);
    expect(upgraded?.media).toHaveLength(2);
    expect(upgraded?.media[0].url).toBe(
      'https://video.twimg.com/ext_tw_video/1/hd.mp4',
    );

    // 後から再び不完全な DOM データが来ても劣化させない
    await upsertSyncedBookmarks(
      { account: acc, tweets: [domTweet], syncedAt: 3000 },
      testDb,
    );

    const protectedTweet = await testDb.tweets.get(domTweet.id);
    expect(protectedTweet?.text).toBe(richTweet.text);
    expect(protectedTweet?.media).toHaveLength(2);
    expect(protectedTweet?.media[0].url).toBe(
      'https://video.twimg.com/ext_tw_video/1/hd.mp4',
    );
  });
});
