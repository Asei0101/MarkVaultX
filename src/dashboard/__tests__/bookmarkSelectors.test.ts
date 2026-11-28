import { describe, expect, it } from 'vitest';
import {
  groupBookmarksByMonth,
  mergeAndFilterBookmarks,
} from '../utils/bookmarkSelectors';
import type {
  Account,
  AccountBookmark,
  MediaVaultMeta,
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
  {
    id: 'acc2',
    handle: 'two',
    name: 'Two',
    avatarUrl: '',
    lastSyncedAt: 1000,
  },
];

const tweets: TweetEntity[] = [
  {
    id: '100',
    url: 'https://x.com/a/status/100',
    author: { id: 'a', name: 'Alice', handle: 'alice', avatarUrl: '' },
    text: 'Comiket C109 catalog',
    media: [
      {
        index: 0,
        type: 'photo',
        url: 'https://pbs.twimg.com/a.jpg?name=orig',
        thumbnailUrl: 'https://pbs.twimg.com/a.jpg',
      },
    ],
    hasMedia: true,
    hasThread: false,
    createdAt: Date.UTC(2026, 8, 10), // Sep 2026 (oldest createdAt)
    fetchedAt: Date.UTC(2026, 10, 10),
  },
  {
    id: '200',
    url: 'https://x.com/b/status/200',
    author: { id: 'b', name: 'Bob', handle: 'bob', avatarUrl: '' },
    text: 'Motion video test',
    media: [
      {
        index: 0,
        type: 'video',
        url: 'https://video.twimg.com/b.mp4',
        thumbnailUrl: 'https://pbs.twimg.com/b.jpg',
      },
    ],
    hasMedia: true,
    hasThread: false,
    createdAt: Date.UTC(2026, 10, 15), // Nov 2026 (newest createdAt)
    fetchedAt: Date.UTC(2026, 10, 15),
  },
];

const accountBookmarks: AccountBookmark[] = [
  {
    accountId: 'acc1',
    tweetId: '100',
    bookmarkedAt: Date.UTC(2026, 10, 15),
    folderIds: [],
    tagIds: [],
    note: 'acc1 note',
    isReviewed: false,
    status: 'active',
    updatedAt: 500,
  },
  {
    accountId: 'acc2',
    tweetId: '100',
    bookmarkedAt: Date.UTC(2026, 10, 20), // newest bookmarkedAt
    folderIds: [],
    tagIds: [],
    note: 'acc2 note',
    isReviewed: true,
    status: 'active',
    updatedAt: 100,
  },
  {
    accountId: 'acc1',
    tweetId: '200',
    bookmarkedAt: Date.UTC(2026, 9, 20), // Oct 2026
    folderIds: [],
    tagIds: [],
    note: '',
    isReviewed: true,
    status: 'active',
    updatedAt: 900, // newest updatedAt
  },
];

const mediaVaultMeta: MediaVaultMeta[] = [
  {
    key: '200_0',
    tweetId: '200',
    mediaIndex: 0,
    opfsPath: 'vault/200_0.mp4',
    mimeType: 'video/mp4',
    sizeBytes: 12345,
    savedAt: Date.UTC(2026, 10, 18),
  },
];

describe('bookmarkSelectors', () => {
  it('deduplicates same tweetId when accountScope is all', () => {
    const result = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks,
      mediaVaultMeta,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'all' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
    });

    expect(result.items).toHaveLength(2);
    expect(result.items[0].tweet.id).toBe('100');
    expect(result.items[0].accountIds).toEqual(['acc2', 'acc1']);
    expect(result.items[0].latestBookmarkedAt).toBe(Date.UTC(2026, 10, 20));
    expect(result.scopedAuthorCount).toBe(2);
    expect(result.scopedNoteCount).toBe(1);
  });

  it('filters by single account, inbox, searchQuery, vaultOnly, and groups by month', () => {
    const acc2Only = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'account', accountId: 'acc2' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
    });
    expect(acc2Only.items).toHaveLength(1);
    expect(acc2Only.items[0].tweet.id).toBe('100');
    expect(acc2Only.scopedAuthorCount).toBe(1);
    expect(acc2Only.scopedNoteCount).toBe(1);

    const inboxOnly = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'current' },
      activeTab: 'inbox',
      searchQuery: '',
      mediaFilter: 'all',
      reviewedScope: 'per_account',
    });
    expect(inboxOnly.items).toHaveLength(1);
    expect(inboxOnly.items[0].tweet.id).toBe('100');

    const searchResult = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'all' },
      activeTab: 'bookmarks',
      searchQuery: '@bob video',
      mediaFilter: 'video',
    });
    expect(searchResult.items).toHaveLength(1);
    expect(searchResult.items[0].tweet.id).toBe('200');

    const vaultFiltered = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks,
      mediaVaultMeta,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'all' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      vaultOnly: true,
    });
    expect(vaultFiltered.items).toHaveLength(1);
    expect(vaultFiltered.items[0].tweet.id).toBe('200');
    expect(vaultFiltered.items[0].isFullyVaulted).toBe(true);
  });

  it('sorts by createdAt, bookmarkedAt, updatedAt, and vaultSavedAt (with unvaulted last)', () => {
    const byCreatedDesc = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks,
      mediaVaultMeta,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'all' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      sortBy: 'createdAt',
      sortOrder: 'desc',
    });
    expect(byCreatedDesc.items.map((i) => i.tweet.id)).toEqual(['200', '100']);

    const byCreatedAsc = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks,
      mediaVaultMeta,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'all' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      sortBy: 'createdAt',
      sortOrder: 'asc',
    });
    expect(byCreatedAsc.items.map((i) => i.tweet.id)).toEqual(['100', '200']);
    const createdAscGroups = groupBookmarksByMonth(
      byCreatedAsc.items,
      'createdAt',
    );
    expect(createdAscGroups.map((g) => g.key)).toEqual(['2026-09', '2026-11']);

    const byBookmarkedAsc = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks,
      mediaVaultMeta,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'all' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      sortBy: 'bookmarkedAt',
      sortOrder: 'asc',
    });
    expect(byBookmarkedAsc.items.map((i) => i.tweet.id)).toEqual([
      '200',
      '100',
    ]);

    const byUpdatedDesc = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks,
      mediaVaultMeta,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'all' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      sortBy: 'updatedAt',
      sortOrder: 'desc',
    });
    expect(byUpdatedDesc.items.map((i) => i.tweet.id)).toEqual(['200', '100']);

    // vaultSavedAt: asc でも未保存(100)は常に末尾、保存済み(200)が先頭
    const byVaultAsc = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks,
      mediaVaultMeta,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'all' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      sortBy: 'vaultSavedAt',
      sortOrder: 'asc',
    });
    expect(byVaultAsc.items.map((i) => i.tweet.id)).toEqual(['200', '100']);

    const vaultGroups = groupBookmarksByMonth(
      byVaultAsc.items,
      'vaultSavedAt',
    );
    expect(vaultGroups).toHaveLength(2);
    expect(vaultGroups[0].key).toBe('2026-11');
    expect(vaultGroups[1]).toMatchObject({
      key: 'not-vaulted',
      label: 'Vault 未保存',
    });
  });

  it('sorts by bookmarkedAt and filters by reviewedFilter', () => {
    const mixedReviewedBookmarks: AccountBookmark[] = [
      {
        accountId: 'acc1',
        tweetId: '100',
        bookmarkedAt: Date.UTC(2026, 10, 1),
        sortIndex: '2119000000000000005',
        folderIds: [],
        tagIds: [],
        note: '',
        isReviewed: true,
        status: 'active',
        updatedAt: 100,
      },
      {
        accountId: 'acc1',
        tweetId: '200',
        bookmarkedAt: Date.UTC(2026, 10, 20),
        sortIndex: '2118000000000000001',
        folderIds: [],
        tagIds: [],
        note: '',
        isReviewed: false,
        status: 'active',
        updatedAt: 200,
      },
    ];

    const desc = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks: mixedReviewedBookmarks,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'current' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      sortBy: 'bookmarkedAt',
      sortOrder: 'desc',
    });
    expect(desc.items.map((i) => i.tweet.id)).toEqual(['200', '100']);

    const asc = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks: mixedReviewedBookmarks,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'current' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      sortBy: 'bookmarkedAt',
      sortOrder: 'asc',
    });
    expect(asc.items.map((i) => i.tweet.id)).toEqual(['100', '200']);

    const unreviewedOnly = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks: mixedReviewedBookmarks,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'current' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      reviewedFilter: 'unreviewed',
    });
    expect(unreviewedOnly.items.map((i) => i.tweet.id)).toEqual(['200']);

    const reviewedOnly = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks: mixedReviewedBookmarks,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'current' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      reviewedFilter: 'reviewed',
    });
    expect(reviewedOnly.items.map((i) => i.tweet.id)).toEqual(['100']);
  });

  it('filters folders, tags, archived, and hidden status accurately', () => {
    const mixedBookmarks: AccountBookmark[] = [
      {
        accountId: 'acc1',
        tweetId: '100',
        bookmarkedAt: Date.UTC(2026, 10, 10),
        folderIds: ['f1'],
        tagIds: ['t1'],
        note: '',
        isReviewed: false,
        status: 'active',
        updatedAt: 100,
      },
      {
        accountId: 'acc1',
        tweetId: '200',
        bookmarkedAt: Date.UTC(2026, 10, 20),
        folderIds: ['f1', 'f2'],
        tagIds: [],
        note: '',
        isReviewed: false,
        status: 'archived',
        updatedAt: 200,
      },
    ];

    const hiddenBookmark: AccountBookmark = {
      accountId: 'acc2',
      tweetId: '200',
      bookmarkedAt: Date.UTC(2026, 10, 21),
      folderIds: [],
      tagIds: ['t2'],
      note: '',
      isReviewed: false,
      status: 'hidden',
      updatedAt: 300,
    };

    const trashedBookmark: AccountBookmark = {
      accountId: 'acc1',
      tweetId: '200',
      bookmarkedAt: 2000,
      folderIds: [],
      tagIds: [],
      note: '',
      isReviewed: false,
      status: 'trashed',
      updatedAt: 2000,
    };

    const normal = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks: [...mixedBookmarks, hiddenBookmark],
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'all' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
    });
    // 通常時は active の 100 のみ
    expect(normal.items.map((i) => i.tweet.id)).toEqual(['100']);
    expect(normal.archivedCount).toBe(1);
    expect(normal.hiddenCount).toBe(1);
    expect(normal.trashedCount).toBe(0);
    expect(normal.folderCounts).toEqual({ f1: 1 });
    expect(normal.tagCounts).toEqual({ t1: 1 });

    // trashed は通常表示・アーカイブ・非表示から除外され trashedCount に集計される
    const withTrashed = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks: [...mixedBookmarks, hiddenBookmark, trashedBookmark],
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'all' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      includeArchived: true,
      showHiddenInSession: true,
    });
    expect(withTrashed.items.map((i) => i.tweet.id)).toEqual(['200', '100']);
    expect(withTrashed.trashedCount).toBe(1);

    const trashedOnly = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks: [...mixedBookmarks, hiddenBookmark, trashedBookmark],
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'all' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      viewStatusMode: 'trashed',
    });
    expect(trashedOnly.items.map((i) => i.tweet.id)).toEqual(['200']);

    // includeArchived + showHiddenInSession で合流
    const mergedWithHidden = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks: [...mixedBookmarks, hiddenBookmark],
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'all' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      includeArchived: true,
      showHiddenInSession: true,
    });
    expect(mergedWithHidden.items.map((i) => i.tweet.id)).toEqual(['200', '100']);

    // viewStatusMode: 'archived' / 'hidden'
    const archivedOnly = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks: [...mixedBookmarks, hiddenBookmark],
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'all' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      viewStatusMode: 'archived',
    });
    expect(archivedOnly.items.map((i) => i.tweet.id)).toEqual(['200']);

    const hiddenOnly = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks: [...mixedBookmarks, hiddenBookmark],
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'all' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      viewStatusMode: 'hidden',
    });
    expect(hiddenOnly.items.map((i) => i.tweet.id)).toEqual(['200']);

    // フォルダ・タグ絞り込み
    const folderFiltered = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks: [...mixedBookmarks, hiddenBookmark],
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'all' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      selectedFolderIds: ['f1'],
      selectedTagIds: ['t1'],
    });
    expect(folderFiltered.items.map((i) => i.tweet.id)).toEqual(['100']);
  });

  it('filters multiple tags by AND by default and OR when tagFilterMode is or, and computes displayedTagCounts', () => {
    const taggedBookmarks: AccountBookmark[] = [
      {
        accountId: 'acc1',
        tweetId: '100',
        bookmarkedAt: Date.UTC(2026, 10, 10),
        folderIds: [],
        tagIds: ['t1'],
        note: '',
        isReviewed: false,
        status: 'active',
        updatedAt: 100,
      },
      {
        accountId: 'acc1',
        tweetId: '200',
        bookmarkedAt: Date.UTC(2026, 10, 20),
        folderIds: [],
        tagIds: ['t1', 't2'],
        note: '',
        isReviewed: false,
        status: 'active',
        updatedAt: 200,
      },
    ];

    const andDefault = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks: taggedBookmarks,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'current' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      selectedTagIds: ['t1', 't2'],
    });
    expect(andDefault.items.map((i) => i.tweet.id)).toEqual(['200']);
    expect(andDefault.contextualTagCounts).toEqual({ t1: 2, t2: 1 });
    expect(andDefault.displayedTagCounts).toEqual({ t1: 1, t2: 1 });

    const orExplicit = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks: taggedBookmarks,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'current' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      selectedTagIds: ['t1', 't2'],
      tagFilterMode: 'or',
    });
    expect(orExplicit.items.map((i) => i.tweet.id)).toEqual(['200', '100']);
    expect(orExplicit.displayedTagCounts).toEqual({ t1: 2, t2: 1 });
  });

  it('shares reviewed state across accounts when reviewedScope is shared and gates comiket filter when disabled', () => {
    const sharedBookmarks = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'current' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      reviewedScope: 'shared',
    });
    const item100 = sharedBookmarks.items.find((i) => i.tweet.id === '100');
    expect(item100?.effectiveReviewed).toBe(true);

    const sharedInbox = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'current' },
      activeTab: 'inbox',
      searchQuery: '',
      mediaFilter: 'all',
      reviewedScope: 'shared',
    });
    // tweet 100 is reviewed in acc2 so shared mode excludes it from inbox too
    expect(sharedInbox.items).toHaveLength(0);

    const comiketDisabled = mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks,
      lastActiveAccountId: 'acc1',
      accountScope: { mode: 'all' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      comiketSyncState: 'sent',
      comiketEnabled: false,
    });
    // When comiketEnabled is false, comiketSyncState filter is ignored
    expect(comiketDisabled.items).toHaveLength(2);
  });
});
