import { describe, expect, it } from 'vitest';
import {
  evaluateSmartFolderCount,
  mergeAndFilterBookmarks,
} from '../utils/bookmarkSelectors';
import {
  matchesParsedQuery,
  parseSearchQuery,
  tokenizeSearchQuery,
  type SearchMatchContext,
} from '../utils/searchParser';
import type {
  Account,
  AccountBookmark,
  Folder,
  MediaVaultMeta,
  MergedBookmarkItem,
  SmartFolder,
  Tag,
  TweetEntity,
} from '../../types';

const accounts: Account[] = [
  {
    id: 'acc1',
    handle: 'one',
    name: 'One',
    avatarUrl: '',
    lastSyncedAt: 2000,
  },
];

const folders: Folder[] = [
  {
    id: 'f1',
    accountId: 'acc1',
    name: '冬 コミ',
    color: '#3B82F6',
    autoVaultMedia: false,
    autoSendToComiket: false,
    order: 0,
    createdAt: 1000,
  },
];

const tags: Tag[] = [
  {
    id: 't1',
    accountId: 'acc1',
    name: 'お品書き',
    color: '#10B981',
    createdAt: 1000,
  },
];

const tweets: TweetEntity[] = [
  {
    id: '2118641103071273001',
    url: 'https://x.com/alice_art/status/2118641103071273001',
    author: { id: 'a', name: 'Alice', handle: 'alice_art', avatarUrl: '' },
    text: '新刊セットのお品書きです！ https://example.com/catalog #C109',
    media: [
      {
        index: 0,
        type: 'photo',
        url: 'https://pbs.twimg.com/a.jpg',
        thumbnailUrl: 'https://pbs.twimg.com/a.jpg',
      },
    ],
    hasMedia: true,
    hasThread: true,
    createdAt: Date.UTC(2026, 10, 10, 12, 0, 0),
    fetchedAt: Date.UTC(2026, 10, 11),
  },
  {
    id: '2118641103071273002',
    url: 'https://x.com/bob_dev/status/2118641103071273002',
    author: { id: 'b', name: 'Bob', handle: 'bob_dev', avatarUrl: '' },
    text: 'Animation shader demo without url',
    media: [
      {
        index: 0,
        type: 'video',
        url: 'https://video.twimg.com/b.mp4',
        thumbnailUrl: 'https://pbs.twimg.com/b.jpg',
      },
    ],
    quotedPost: {
      id: '999',
      authorName: 'QuotedUser',
      authorHandle: 'quoted',
      text: 'Original reference post',
      url: 'https://x.com/quoted/status/999',
    },
    hasMedia: true,
    hasThread: false,
    createdAt: Date.UTC(2026, 8, 5, 9, 0, 0),
    fetchedAt: Date.UTC(2026, 10, 12),
  },
];

const accountBookmarks: AccountBookmark[] = [
  {
    accountId: 'acc1',
    tweetId: '2118641103071273001',
    bookmarkedAt: Date.UTC(2026, 10, 15),
    folderIds: ['f1'],
    tagIds: ['t1'],
    note: '東ホール優先',
    isReviewed: true,
    status: 'active',
    externalExports: {
      comiket: { event: 'C109', exportedAt: Date.UTC(2026, 10, 16) },
    },
    updatedAt: 1000,
  },
  {
    accountId: 'acc1',
    tweetId: '2118641103071273002',
    bookmarkedAt: Date.UTC(2026, 10, 14),
    folderIds: [],
    tagIds: [],
    note: '',
    isReviewed: false,
    status: 'active',
    updatedAt: 900,
  },
];

const mediaVaultMeta: MediaVaultMeta[] = [
  {
    key: '2118641103071273002_0',
    tweetId: '2118641103071273002',
    mediaIndex: 0,
    opfsPath: 'vault/2118641103071273002_0.mp4',
    mimeType: 'video/mp4',
    sizeBytes: 5000,
    savedAt: Date.UTC(2026, 10, 16),
  },
];

describe('searchParser & power search integration', () => {
  it('tokenizes quoted phrases and operator quotes cleanly', () => {
    expect(
      tokenizeSearchQuery('"exact phrase" -folder:"冬 コミ" has:vault'),
    ).toEqual(['"exact phrase"', '-folder:"冬 コミ"', 'has:vault']);
  });

  it('evaluates all power search operators and negations', () => {
    const res = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks,
      mediaVaultMeta,
      folders,
      tags,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'current' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
    });
    const ctx: SearchMatchContext = {
      folderNameById: new Map(folders.map((f) => [f.id, f.name])),
      tagNameById: new Map(tags.map((t) => [t.id, t.name])),
    };

    const matchIds = (q: string) =>
      res.items
        .filter((item: MergedBookmarkItem) =>
          matchesParsedQuery(item, parseSearchQuery(q), ctx),
        )
        .map((i) => i.tweet.id);

    expect(matchIds('from:alice_art')).toEqual(['2118641103071273001']);
    expect(matchIds('-from:alice_art')).toEqual(['2118641103071273002']);
    expect(matchIds('folder:"冬 コミ"')).toEqual(['2118641103071273001']);
    expect(matchIds('tag:お品書き')).toEqual(['2118641103071273001']);
    expect(matchIds('#C109')).toEqual(['2118641103071273001']);
    expect(matchIds('has:vault')).toEqual(['2118641103071273002']);
    expect(matchIds('has:note')).toEqual(['2118641103071273001']);
    expect(matchIds('has:link')).toEqual(['2118641103071273001']);
    expect(matchIds('has:thread')).toEqual(['2118641103071273001']);
    expect(matchIds('is:quote')).toEqual(['2118641103071273002']);
    expect(matchIds('is:unreviewed')).toEqual(['2118641103071273002']);
    expect(matchIds('sent:comiket')).toEqual(['2118641103071273001']);
    expect(matchIds('-sent:comiket')).toEqual(['2118641103071273002']);
    expect(matchIds('after:2026-10-01')).toEqual(['2118641103071273001']);
    expect(matchIds('before:2026-10-01')).toEqual(['2118641103071273002']);
    expect(matchIds('"shader demo"')).toEqual(['2118641103071273002']);
  });

  it('filters by dateFrom/dateTo, comiketSyncState, mediaFilter=link, and evaluates SmartFolder counts', () => {
    const linkOnly = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks,
      mediaVaultMeta,
      folders,
      tags,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'current' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'link',
    });
    expect(linkOnly.items.map((i) => i.tweet.id)).toEqual([
      '2118641103071273001',
    ]);

    const sf: SmartFolder = {
      id: 'sf1',
      accountId: 'acc1',
      name: '未送信Vault動画',
      query: '-sent:comiket',
      filters: {
        mediaTypes: ['video'],
        vaultOnly: true,
        unreviewedOnly: true,
      },
    };
    const count = evaluateSmartFolderCount(sf, {
      accounts,
      tweets,
      accountBookmarks,
      mediaVaultMeta,
      folders,
      tags,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'current' },
    });
    expect(count).toBe(1);
  });

  it('supports OR, AND, parentheses grouping, and negated groups', () => {
    const res = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks,
      mediaVaultMeta,
      folders,
      tags,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'current' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
    });
    const ctx: SearchMatchContext = {
      folderNameById: new Map(folders.map((f) => [f.id, f.name])),
      tagNameById: new Map(tags.map((t) => [t.id, t.name])),
    };
    const matchIds = (q: string) =>
      res.items
        .filter((item: MergedBookmarkItem) =>
          matchesParsedQuery(item, parseSearchQuery(q), ctx),
        )
        .map((i) => i.tweet.id);

    expect(matchIds('from:alice_art OR has:vault')).toEqual([
      '2118641103071273001',
      '2118641103071273002',
    ]);
    expect(matchIds('from:alice_art AND has:note')).toEqual([
      '2118641103071273001',
    ]);
    expect(matchIds('(from:alice_art OR has:vault) is:unreviewed')).toEqual([
      '2118641103071273002',
    ]);
    expect(matchIds('-(has:vault OR is:quote)')).toEqual([
      '2118641103071273001',
    ]);
    expect(matchIds('has:note OR')).toEqual(['2118641103071273001']);
    expect(matchIds('((from:alice_art OR has:vault)')).toEqual([
      '2118641103071273001',
      '2118641103071273002',
    ]);
  });
});
