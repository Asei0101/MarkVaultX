import { describe, expect, it } from 'vitest';
import {
  aggregateAuthors,
  extractNoteEntries,
  extractNoteLinks,
  getAuthorKey,
} from '../utils/authorsNotesSelectors';
import type {
  AccountBookmark,
  MergedBookmarkItem,
  TweetEntity,
} from '../../types';

function makeBookmark(
  accountId: string,
  tweetId: string,
  overrides: Partial<AccountBookmark> = {},
): AccountBookmark {
  return {
    accountId,
    tweetId,
    bookmarkedAt: 1000,
    folderIds: [],
    tagIds: [],
    note: '',
    isReviewed: true,
    status: 'active',
    updatedAt: 1000,
    ...overrides,
  };
}

function makeTweet(
  id: string,
  author: Partial<TweetEntity['author']>,
  overrides: Partial<TweetEntity> = {},
): TweetEntity {
  return {
    id,
    url: `https://x.com/${author.handle ?? 'user'}/status/${id}`,
    author: {
      id: author.id ?? `uid_${id}`,
      name: author.name ?? 'User',
      handle: author.handle ?? 'user',
      avatarUrl: author.avatarUrl ?? '',
    },
    text: overrides.text ?? `Post ${id}`,
    media: overrides.media ?? [],
    quotedPost: overrides.quotedPost,
    hasMedia: (overrides.media?.length ?? 0) > 0,
    hasThread: false,
    createdAt: overrides.createdAt ?? 1000,
    fetchedAt: 1000,
  };
}

function makeMerged(
  tweet: TweetEntity,
  bookmarks: AccountBookmark[],
  overrides: Partial<MergedBookmarkItem> = {},
): MergedBookmarkItem {
  const latestBookmarkedAt = Math.max(...bookmarks.map((b) => b.bookmarkedAt));
  const latestUpdatedAt = Math.max(...bookmarks.map((b) => b.updatedAt));
  return {
    tweet,
    bookmarks,
    primaryBookmark: bookmarks[0],
    accountIds: bookmarks.map((b) => b.accountId),
    latestBookmarkedAt,
    latestSortIndex: null,
    latestUpdatedAt,
    vaultSavedAt: overrides.vaultSavedAt ?? null,
    vaultMediaCount: overrides.vaultMediaCount ?? 0,
    isFullyVaulted: overrides.isFullyVaulted ?? false,
  };
}

describe('authorsNotesSelectors', () => {
  it('generates stable author keys with handle normalization and fallbacks', () => {
    expect(
      getAuthorKey({ id: '1', name: 'Alice', handle: ' Alice ', avatarUrl: '' }),
    ).toBe('handle:alice');
    expect(
      getAuthorKey({ id: '99', name: 'NoHandle', handle: '  ', avatarUrl: '' }),
    ).toBe('id:99');
    expect(
      getAuthorKey({ id: '', name: ' 名無し ', handle: '', avatarUrl: '' }),
    ).toBe('name:名無し');
  });

  it('aggregates authors, picks latest profile/avatar, computes counts/top orgs/previews, and sorts/searches', () => {
    const aliceOld = makeMerged(
      makeTweet(
        '1',
        {
          id: 'u1',
          name: 'アリス旧',
          handle: 'Alice_Art',
          avatarUrl: 'https://pbs.twimg.com/old.jpg',
        },
        {
          createdAt: 100,
          media: [
            {
              index: 0,
              type: 'photo',
              url: 'https://pbs.twimg.com/m1.jpg',
              thumbnailUrl: 'https://pbs.twimg.com/m1.jpg',
            },
          ],
        },
      ),
      [
        makeBookmark('acc1', '1', {
          bookmarkedAt: 500,
          folderIds: ['f1', 'f2'],
          tagIds: ['t1', 't2'],
          note: 'お品書き確認',
          isReviewed: false,
        }),
      ],
      { vaultMediaCount: 1, isFullyVaulted: true },
    );

    const aliceNewNoAvatar = makeMerged(
      makeTweet(
        '2',
        {
          id: 'u1',
          name: 'アリス新',
          handle: 'alice_art',
          avatarUrl: '',
        },
        { createdAt: 300 },
      ),
      [
        makeBookmark('acc1', '2', {
          bookmarkedAt: 900,
          folderIds: ['f1'],
          tagIds: ['t1', 't3'],
        }),
      ],
    );

    const bob = makeMerged(
      makeTweet(
        '3',
        {
          id: 'u2',
          name: 'ボブ',
          handle: 'bob_dev',
          avatarUrl: 'https://pbs.twimg.com/bob.jpg',
        },
        {
          createdAt: 500,
          quotedPost: {
            id: 'q3',
            authorName: 'Q',
            authorHandle: 'q',
            text: 'quoted',
            url: 'https://x.com/q/status/q3',
            media: [
              {
                index: 0,
                type: 'photo',
                url: 'https://pbs.twimg.com/q3.jpg',
                thumbnailUrl: 'https://pbs.twimg.com/q3.jpg',
              },
            ],
          },
        },
      ),
      [
        makeBookmark('acc1', '3', {
          bookmarkedAt: 700,
          folderIds: ['f2'],
          tagIds: ['t2'],
        }),
      ],
    );

    const items = [aliceOld, aliceNewNoAvatar, bob];

    const byCount = aggregateAuthors(items, { sortBy: 'count_desc' });
    expect(byCount).toHaveLength(2);
    expect(byCount[0].key).toBe('handle:alice_art');
    expect(byCount[0].name).toBe('アリス新');
    expect(byCount[0].avatarUrl).toBe('https://pbs.twimg.com/old.jpg');
    expect(byCount[0].bookmarkCount).toBe(2);
    expect(byCount[0].mediaTweetCount).toBe(1);
    expect(byCount[0].vaultedTweetCount).toBe(1);
    expect(byCount[0].noteCount).toBe(1);
    expect(byCount[0].unreviewedCount).toBe(1);
    expect(byCount[0].topFolderIds).toEqual(['f1', 'f2']);
    expect(byCount[0].topTagIds).toEqual(['t1', 't2', 't3']);
    // メディア付き (aliceOld) が先頭に来る
    expect(byCount[0].previewItems.map((i) => i.tweet.id)).toEqual(['1', '2']);

    expect(byCount[1].mediaTweetCount).toBe(1); // quoted media counted

    const byLatestTweet = aggregateAuthors(items, { sortBy: 'latest_tweet' });
    expect(byLatestTweet.map((a) => a.key)).toEqual([
      'handle:bob_dev',
      'handle:alice_art',
    ]);

    const byLatestBookmarked = aggregateAuthors(items, {
      sortBy: 'latest_bookmarked',
    });
    expect(byLatestBookmarked.map((a) => a.key)).toEqual([
      'handle:alice_art',
      'handle:bob_dev',
    ]);

    const byName = aggregateAuthors(items, { sortBy: 'name_asc' });
    expect(byName.map((a) => a.key)).toEqual([
      'handle:alice_art',
      'handle:bob_dev',
    ]);

    // かな/ローマ字検索
    expect(aggregateAuthors(items, { query: 'ありす' })).toHaveLength(1);
    expect(aggregateAuthors(items, { query: 'bobu' })).toHaveLength(1);
    expect(aggregateAuthors(items, { query: 'ALICE_ART' })).toHaveLength(1);
  });

  it('extracts deduplicated links and filters/sorts account-separated note entries', () => {
    expect(
      extractNoteLinks(
        '参考: https://example.com/a?x=1、および (https://example.com/b/) と https://example.com/a?x=1。',
      ),
    ).toEqual(['https://example.com/a?x=1', 'https://example.com/b/']);

    const item1 = makeMerged(
      makeTweet(
        '10',
        { id: 'u1', name: 'さくら', handle: 'sakura' },
        { text: '新刊情報', createdAt: 300 },
      ),
      [
        makeBookmark('acc1', '10', {
          note: '短いメモ',
          bookmarkedAt: 2000,
          updatedAt: 5000,
        }),
        makeBookmark('acc2', '10', {
          note: 'かなり長い別アカウントメモ https://melonbooks.co.jp/detail/123',
          bookmarkedAt: 1000,
          updatedAt: 2000,
        }),
      ],
    );

    const item2 = makeMerged(
      makeTweet(
        '20',
        { id: 'u2', name: 'たろう', handle: 'taro' },
        { text: '委託なし', createdAt: 900 },
      ),
      [
        makeBookmark('acc1', '20', {
          note: '   ',
          bookmarkedAt: 9000,
          updatedAt: 9000,
        }),
      ],
    );

    const item3 = makeMerged(
      makeTweet(
        '30',
        { id: 'u3', name: 'みどり', handle: 'midori' },
        { text: 'サンプル', createdAt: 600 },
      ),
      [
        makeBookmark('acc1', '30', {
          note: 'ツウハンリンク https://booth.pm/ja/items/1',
          bookmarkedAt: 4000,
          updatedAt: 3000,
        }),
      ],
    );

    const all = extractNoteEntries([item1, item2, item3]);
    expect(all.map((e) => e.key)).toEqual([
      'acc1::10',
      'acc1::30',
      'acc2::10',
    ]);

    const byBookmarked = extractNoteEntries([item1, item2, item3], {
      sortBy: 'bookmarked_desc',
    });
    expect(byBookmarked.map((e) => e.key)).toEqual([
      'acc1::30',
      'acc1::10',
      'acc2::10',
    ]);

    const byCreated = extractNoteEntries([item1, item2, item3], {
      sortBy: 'created_desc',
    });
    expect(byCreated.map((e) => e.key)).toEqual([
      'acc1::30',
      'acc1::10',
      'acc2::10',
    ]);

    const byLength = extractNoteEntries([item1, item2, item3], {
      sortBy: 'note_length_desc',
    });
    expect(byLength[0].key).toBe('acc2::10');

    const linksOnly = extractNoteEntries([item1, item2, item3], {
      linksOnly: true,
    });
    expect(linksOnly.map((e) => e.key)).toEqual(['acc1::30', 'acc2::10']);

    const kanaMatched = extractNoteEntries([item1, item2, item3], {
      query: 'つうはん',
    });
    expect(kanaMatched.map((e) => e.key)).toEqual(['acc1::30']);

    const tweetTextKanaMatched = extractNoteEntries([item1, item2, item3], {
      query: 'sanpuru',
    });
    expect(tweetTextKanaMatched.map((e) => e.key)).toEqual(['acc1::30']);
  });
});
