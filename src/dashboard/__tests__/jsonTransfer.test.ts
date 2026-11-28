import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MarkVaultDB } from '../../db/dexie';
import {
  buildBookmarksJsonPayload,
  executeJsonImport,
  parseAndPreviewJsonImport,
} from '../utils/jsonTransfer';
import type {
  Account,
  AccountBookmark,
  Folder,
  MergedBookmarkItem,
  SmartFolder,
  Tag,
  TweetEntity,
} from '../../types';

describe('jsonTransfer', () => {
  let testDb: MarkVaultDB;

  const accounts: Account[] = [
    { id: 'acc1', handle: 'one', name: 'One', avatarUrl: '', lastSyncedAt: 100 },
    { id: 'acc2', handle: 'two', name: 'Two', avatarUrl: '', lastSyncedAt: 200 },
  ];

  const tweets: TweetEntity[] = [
    {
      id: '2118641103071273001',
      url: 'https://x.com/u/status/2118641103071273001',
      author: { id: 'u', name: 'U', handle: 'u', avatarUrl: '' },
      text: 't1',
      media: [],
      hasMedia: false,
      hasThread: false,
      createdAt: 1000,
      fetchedAt: 1000,
    },
    {
      id: '2118641103071273002',
      url: 'https://x.com/u/status/2118641103071273002',
      author: { id: 'u', name: 'U', handle: 'u', avatarUrl: '' },
      text: 't2',
      media: [],
      hasMedia: false,
      hasThread: false,
      createdAt: 2000,
      fetchedAt: 2000,
    },
  ];

  const folders: Folder[] = [
    {
      id: 'f1',
      accountId: 'acc1',
      name: 'F1',
      color: '#3B82F6',
      autoVaultMedia: false,
      autoSendToComiket: false,
      order: 0,
      createdAt: 1,
    },
    {
      id: 'f2',
      accountId: 'acc2',
      name: 'F2',
      color: '#10B981',
      autoVaultMedia: false,
      autoSendToComiket: false,
      order: 0,
      createdAt: 1,
    },
  ];

  const tags: Tag[] = [
    { id: 't1', accountId: 'acc1', name: 'T1', color: '#3B82F6', createdAt: 1 },
  ];

  const smartFolders: SmartFolder[] = [
    { id: 'sf1', accountId: 'acc1', name: 'SF1', query: 'has:media', filters: {} },
  ];

  const accountBookmarks: AccountBookmark[] = [
    {
      accountId: 'acc1',
      tweetId: '2118641103071273001',
      bookmarkedAt: 1000,
      folderIds: ['f1'],
      tagIds: ['t1'],
      note: 'n1',
      isReviewed: true,
      status: 'active',
      updatedAt: 500,
    },
    {
      accountId: 'acc2',
      tweetId: '2118641103071273002',
      bookmarkedAt: 2000,
      folderIds: ['f2'],
      tagIds: [],
      note: 'n2',
      isReviewed: false,
      status: 'active',
      updatedAt: 500,
    },
  ];

  beforeEach(async () => {
    testDb = new MarkVaultDB(`JsonTest_${Math.random().toString(36).slice(2)}`);
  });

  afterEach(async () => {
    await testDb.delete();
  });

  it('builds scoped JSON payloads for all, filtered, and selected', () => {
    const item1: MergedBookmarkItem = {
      tweet: tweets[0],
      bookmarks: [accountBookmarks[0]],
      primaryBookmark: accountBookmarks[0],
      accountIds: ['acc1'],
      latestBookmarkedAt: 1000,
      latestSortIndex: null,
      latestUpdatedAt: 500,
      vaultSavedAt: null,
      vaultMediaCount: 0,
      isFullyVaulted: false,
    };

    const allCurrent = buildBookmarksJsonPayload({
      scope: 'all',
      accountMode: 'current',
      resolvedAccountId: 'acc1',
      accounts,
      tweets,
      accountBookmarks,
      folders,
      tags,
      smartFolders,
      filteredItems: [item1],
      selectedItems: [],
    });
    expect(allCurrent.accounts.map((a) => a.id)).toEqual(['acc1']);
    expect(allCurrent.tweets.map((t) => t.id)).toEqual(['2118641103071273001']);
    expect(allCurrent.smartFolders.map((s) => s.id)).toEqual(['sf1']);

    const tagsWithLink: Tag[] = [
      {
        id: 't1',
        accountId: 'acc1',
        name: 'T1',
        color: '#3B82F6',
        autoFolderIds: ['f2'],
        createdAt: 1,
        updatedAt: 500,
      },
    ];
    const filtered = buildBookmarksJsonPayload({
      scope: 'filtered',
      accountMode: 'all',
      resolvedAccountId: 'acc1',
      accounts,
      tweets,
      accountBookmarks,
      folders,
      tags: tagsWithLink,
      smartFolders,
      filteredItems: [item1],
      selectedItems: [],
    });
    expect(filtered.folders.map((f) => f.id)).toEqual(['f1', 'f2']);
    expect(filtered.tags.map((t) => t.id)).toEqual(['t1']);
    expect(filtered.tags[0]?.autoFolderIds).toEqual(['f2']);
    expect(filtered.smartFolders).toEqual([]);
  });

  it('imports JSON in merge and overwrite modes', async () => {
    const tagsWithLink: Tag[] = [
      {
        ...tags[0],
        autoFolderIds: ['f1'],
        updatedAt: 900,
      },
    ];
    const incomingPayload = buildBookmarksJsonPayload({
      scope: 'all',
      accountMode: 'all',
      resolvedAccountId: null,
      accounts,
      tweets,
      accountBookmarks,
      folders,
      tags: tagsWithLink,
      smartFolders,
      filteredItems: [],
      selectedItems: [],
    });

    const preview = parseAndPreviewJsonImport(JSON.stringify(incomingPayload));
    expect(preview.valid).toBe(true);
    expect(preview.counts.tweets).toBe(2);

    // 既存レコードがある状態で merge 実行
    await testDb.tags.put({
      ...tags[0],
      autoFolderIds: ['f_stale'],
      updatedAt: 100,
    });
    await testDb.accountBookmarks.put({
      accountId: 'acc1',
      tweetId: '2118641103071273001',
      bookmarkedAt: 900,
      folderIds: ['f_old'],
      tagIds: [],
      note: 'old note',
      isReviewed: false,
      status: 'active',
      updatedAt: 100,
    });

    await executeJsonImport({
      payload: preview.payload!,
      mode: 'merge',
      database: testDb,
    });

    const mergedTag = await testDb.tags.get('t1');
    expect(mergedTag?.autoFolderIds).toEqual(['f1']);

    const mergedBm = await testDb.accountBookmarks.get([
      'acc1',
      '2118641103071273001',
    ]);
    expect(mergedBm?.folderIds).toEqual(['f_old', 'f1']);
    expect(mergedBm?.tagIds).toEqual(['t1']);
    expect(mergedBm?.note).toBe('n1');
    expect(mergedBm?.isReviewed).toBe(true);

    // overwrite モードでは別データが置き換わる
    const acc1OnlyPayload = buildBookmarksJsonPayload({
      scope: 'all',
      accountMode: 'current',
      resolvedAccountId: 'acc1',
      accounts,
      tweets,
      accountBookmarks,
      folders,
      tags,
      smartFolders,
      filteredItems: [],
      selectedItems: [],
    });

    await executeJsonImport({
      payload: acc1OnlyPayload,
      mode: 'overwrite',
      database: testDb,
    });

    expect(await testDb.accountBookmarks.count()).toBe(1);
    expect(await testDb.tweets.count()).toBe(1);
  });
});
