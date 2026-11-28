import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MarkVaultDB, upsertSyncedBookmarks } from '../../db/dexie';
import { createFolder, createTag } from '../../db/organization';
import {
  buildBookmarksCsv,
  CSV_HEADERS,
  executeCsvImport,
  parseCsv,
  previewCsvImport,
  recoverTweetId,
} from '../utils/csvHandler';
import type {
  Account,
  Folder,
  MergedBookmarkItem,
  Tag,
  TweetEntity,
} from '../../types';

describe('csvHandler', () => {
  let testDb: MarkVaultDB;

  const acc1: Account = {
    id: 'acc1',
    handle: 'sakura',
    name: 'Sakura',
    avatarUrl: '',
    lastSyncedAt: 1000,
  };

  beforeEach(async () => {
    testDb = new MarkVaultDB(`CsvTest_${Math.random().toString(36).slice(2)}`);
    await testDb.accounts.put(acc1);
  });

  afterEach(async () => {
    await testDb.delete();
  });

  it('builds RFC 4180 BOM UTF-8 13-column CSV preserving 19-digit IDs and multiline text', () => {
    const folder: Folder = {
      id: 'f1',
      accountId: 'acc1',
      name: '冬コミ',
      color: '#3B82F6',
      autoVaultMedia: false,
      autoSendToComiket: false,
      order: 0,
      createdAt: 1,
    };
    const tag: Tag = {
      id: 't1',
      accountId: 'acc1',
      name: 'お品書き',
      color: '#10B981',
      createdAt: 1,
    };

    const tweet: TweetEntity = {
      id: '2118641103071273016',
      url: 'https://x.com/mimmi_sak/status/2118641103071273016',
      author: {
        id: '1',
        name: 'Sak, "Test"',
        handle: 'mimmi_sak',
        avatarUrl: '',
      },
      text: '1行目\n"2行目", カンマあり',
      media: [
        {
          index: 0,
          type: 'photo',
          url: 'https://pbs.twimg.com/a.jpg',
          thumbnailUrl: 'https://pbs.twimg.com/a.jpg',
        },
      ],
      hasMedia: true,
      hasThread: false,
      createdAt: Date.UTC(2026, 10, 6, 9, 46, 16),
      fetchedAt: Date.UTC(2026, 10, 20),
    };

    const item: MergedBookmarkItem = {
      tweet,
      bookmarks: [
        {
          accountId: 'acc1',
          tweetId: tweet.id,
          bookmarkedAt: Date.UTC(2026, 10, 20, 12, 0, 0),
          folderIds: ['f1'],
          tagIds: ['t1'],
          note: 'メモ"テスト"',
          isReviewed: true,
          status: 'active',
          updatedAt: 1,
        },
      ],
      primaryBookmark: {
        accountId: 'acc1',
        tweetId: tweet.id,
        bookmarkedAt: Date.UTC(2026, 10, 20, 12, 0, 0),
        folderIds: ['f1'],
        tagIds: ['t1'],
        note: 'メモ"テスト"',
        isReviewed: true,
        status: 'active',
        updatedAt: 1,
      },
      accountIds: ['acc1'],
      latestBookmarkedAt: Date.UTC(2026, 10, 20, 12, 0, 0),
      latestSortIndex: null,
      latestUpdatedAt: 1,
      vaultSavedAt: null,
      vaultMediaCount: 0,
      isFullyVaulted: false,
    };

    const { csv, rowCount } = buildBookmarksCsv({
      items: [item],
      folderMap: new Map([[folder.id, folder]]),
      tagMap: new Map([[tag.id, tag]]),
    });

    expect(rowCount).toBe(1);
    expect(csv.startsWith('\uFEFF')).toBe(true);

    const parsed = parseCsv(csv);
    expect(parsed[0]).toEqual(Array.from(CSV_HEADERS));
    expect(parsed[1][0]).toBe('2118641103071273016');
    expect(parsed[1][2]).toBe('Sak, "Test"');
    expect(parsed[1][5]).toBe('1行目\n"2行目", カンマあり');
    expect(parsed[1][6]).toBe('冬コミ');
    expect(parsed[1][7]).toBe('お品書き');
    expect(parsed[1][8]).toBe('メモ"テスト"');
  });

  it('recovers scientific/rounded 19-digit IDs from URL and protects existing fields on empty CSV cells', async () => {
    expect(
      recoverTweetId(
        '2.11864E+18',
        'https://x.com/user/status/2118641103071273016',
      ),
    ).toEqual({ id: '2118641103071273016', recovered: true });

    expect(
      recoverTweetId(
        '2118641103071270000',
        'https://x.com/user/status/2118641103071273016',
      ),
    ).toEqual({ id: '2118641103071273016', recovered: true });

    const existingFolder = await createFolder(
      { accountId: 'acc1', name: '既存フォルダ' },
      testDb,
    );
    const existingTag = await createTag(
      { accountId: 'acc1', name: '既存タグ' },
      testDb,
    );

    await upsertSyncedBookmarks(
      {
        account: acc1,
        tweets: [
          {
            id: '2118641103071273016',
            url: 'https://x.com/mimmi_sak/status/2118641103071273016',
            author: {
              id: 'u1',
              name: 'Sak',
              handle: 'mimmi_sak',
              avatarUrl: '',
            },
            text: 'Existing tweet',
            media: [],
            hasMedia: false,
            hasThread: false,
            createdAt: 1700000000000,
            fetchedAt: 1700000000000,
          },
        ],
      },
      testDb,
    );
    await testDb.accountBookmarks.update(['acc1', '2118641103071273016'], {
      folderIds: [existingFolder.id],
      tagIds: [existingTag.id],
      note: '大切な既存メモ',
    });

    // 11列旧形式CSV（folders/tags/note が空、19桁ID破損 + 新規1件）
    const legacyCsv = [
      'id,url,author_name,author_handle,created_at,text,folders,tags,note,has_media,has_thread',
      '2.11864E+18,https://x.com/mimmi_sak/status/2118641103071273016,Sak,mimmi_sak,2026-11-06T09:46:16.000Z,Existing tweet,,,,false,false',
      '2118641103071279999,https://x.com/new/status/2118641103071279999,NewUser,new_user,2026-11-07T09:46:16.000Z,New post,新規フォルダ,新規タグ1|新規タグ2,新規メモ,false,false',
    ].join('\n');

    const preview = await previewCsvImport({
      csvText: legacyCsv,
      targetAccountId: 'acc1',
      database: testDb,
    });

    expect(preview.newCount).toBe(1);
    expect(preview.updateCount).toBe(1);
    expect(preview.recoveredIdCount).toBe(1);
    expect(preview.newFolderNames).toEqual(['新規フォルダ']);
    expect(preview.newTagNames).toEqual(['新規タグ1', '新規タグ2']);

    const result = await executeCsvImport({
      preview,
      targetAccountId: 'acc1',
      database: testDb,
    });
    expect(result.addedCount).toBe(1);
    expect(result.updatedCount).toBe(1);

    // 既存ブックマークの空欄保護を確認
    const existingBm = await testDb.accountBookmarks.get([
      'acc1',
      '2118641103071273016',
    ]);
    expect(existingBm?.folderIds).toEqual([existingFolder.id]);
    expect(existingBm?.tagIds).toEqual([existingTag.id]);
    expect(existingBm?.note).toBe('大切な既存メモ');

    // 新規ブックマークの取り込みを確認
    const newBm = await testDb.accountBookmarks.get([
      'acc1',
      '2118641103071279999',
    ]);
    expect(newBm?.note).toBe('新規メモ');
    expect(newBm?.folderIds).toHaveLength(1);
    expect(newBm?.tagIds).toHaveLength(2);
  });
});
