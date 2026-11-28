import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MarkVaultDB,
  resolveCanonicalAccount,
  updateBookmarkNote,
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
});
