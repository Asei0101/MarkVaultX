import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Dexie from 'dexie';
import { MarkVaultDB, toggleBookmarkReviewed, upsertSyncedBookmarks } from '../dexie';
import {
  addFoldersToBookmarks,
  addTagsToBookmarks,
  applyTagAutoFoldersToExistingBookmarks,
  bulkSetBookmarkReviewed,
  bulkUpdateBookmarkStatus,
  canAssignToAccount,
  canLinkTagToFolder,
  countUnappliedTagAutoFolderBookmarks,
  createFolder,
  createSmartFolder,
  createTag,
  deleteBookmarksLocal,
  deleteFolder,
  deleteSmartFolder,
  deleteTag,
  matchesAccountScope,
  pruneIncompatibleTagFolderLinks,
  reorderFolders,
  reorderTags,
  restoreBookmarksSnapshot,
  setBookmarkFolders,
  setBookmarkTags,
  toggleBookmarkFolder,
  toggleTagAutoFolderLink,
  updateBookmarkStatus,
  updateFolder,
  updateSmartFolder,
  updateTag,
} from '../organization';
import { SHARED_ACCOUNT_ID, type Account, type TweetEntity } from '../../types';

describe('organization', () => {
  let testDb: MarkVaultDB;

  const accA: Account = {
    id: 'accA',
    handle: 'alpha',
    name: 'Alpha',
    avatarUrl: '',
    lastSyncedAt: 1000,
  };

  const makeTweet = (id: string): TweetEntity => ({
    id,
    url: `https://x.com/alpha/status/${id}`,
    author: { id: 'u1', name: 'Alpha', handle: 'alpha', avatarUrl: '' },
    text: `tweet ${id}`,
    media: [],
    hasMedia: false,
    hasThread: false,
    createdAt: 1700000000000,
    fetchedAt: 1700000000000,
  });

  beforeEach(async () => {
    testDb = new MarkVaultDB(`OrgTest_${Math.random().toString(36).slice(2)}`);
    await upsertSyncedBookmarks(
      {
        account: accA,
        tweets: [makeTweet('100'), makeTweet('200')],
        syncedAt: 1000,
      },
      testDb,
    );
  });

  afterEach(async () => {
    await testDb.delete();
  });

  it('creates folders/tags and cleans up bookmark references on delete', async () => {
    const folder = await createFolder(
      { accountId: 'accA', name: 'C109', autoVaultMedia: true },
      testDb,
    );
    const tag = await createTag({ accountId: 'accA', name: '#ブルアカ' }, testDb);
    expect(tag.name).toBe('ブルアカ');

    // 大文字小文字違いの同名タグは既存を再利用
    const duplicateTag = await createTag(
      { accountId: 'accA', name: 'ブルアカ' },
      testDb,
    );
    expect(duplicateTag.id).toBe(tag.id);

    await setBookmarkFolders('accA', '100', [folder.id], {
      database: testDb,
      markReviewed: true,
      onAutoVault: async () => true,
    });
    await setBookmarkTags('accA', '100', [tag.id], { database: testDb });

    let bm = await testDb.accountBookmarks.get(['accA', '100']);
    expect(bm?.folderIds).toEqual([folder.id]);
    expect(bm?.tagIds).toEqual([tag.id]);
    expect(bm?.isReviewed).toBe(true);

    await deleteFolder(folder.id, testDb);
    await deleteTag(tag.id, testDb);

    bm = await testDb.accountBookmarks.get(['accA', '100']);
    expect(bm?.folderIds).toEqual([]);
    expect(bm?.tagIds).toEqual([]);
  });

  it('triggers onAutoVault only for newly added folders', async () => {
    const folder1 = await createFolder(
      { accountId: 'accA', name: 'F1', autoVaultMedia: true },
      testDb,
    );
    const folder2 = await createFolder(
      { accountId: 'accA', name: 'F2', autoVaultMedia: false },
      testDb,
    );

    const onAutoVault = vi.fn(async () => true);

    await addFoldersToBookmarks(
      [{ accountId: 'accA', tweetId: '100' }],
      [folder1.id],
      { database: testDb, onAutoVault },
    );
    expect(onAutoVault).toHaveBeenCalledTimes(1);
    expect(onAutoVault).toHaveBeenCalledWith([folder1.id], '100');

    // すでに所属済みの folder1 を再指定しても追加分(folder2)だけが渡る
    await setBookmarkFolders('accA', '100', [folder1.id, folder2.id], {
      database: testDb,
      onAutoVault,
    });
    expect(onAutoVault).toHaveBeenCalledTimes(2);
    expect(onAutoVault).toHaveBeenLastCalledWith([folder2.id], '100');
  });

  it('updates status, deletes locally, and restores snapshot for undo', async () => {
    await updateBookmarkStatus('accA', '100', 'archived', testDb);
    await bulkUpdateBookmarkStatus(
      [{ accountId: 'accA', tweetId: '200' }],
      'hidden',
      testDb,
    );

    expect((await testDb.accountBookmarks.get(['accA', '100']))?.status).toBe(
      'archived',
    );
    expect((await testDb.accountBookmarks.get(['accA', '200']))?.status).toBe(
      'hidden',
    );

    const snapshots = await deleteBookmarksLocal(
      [{ accountId: 'accA', tweetId: '100' }],
      testDb,
    );
    expect(snapshots).toHaveLength(1);
    expect(await testDb.accountBookmarks.get(['accA', '100'])).toBeUndefined();

    await restoreBookmarksSnapshot(snapshots, testDb);
    const restored = await testDb.accountBookmarks.get(['accA', '100']);
    expect(restored?.status).toBe('archived');
  });

  it('toggles folder, bulk sets reviewed, and purges orphan vault media on delete', async () => {
    const folder = await createFolder({ accountId: 'accA', name: 'Art' }, testDb);

    const added = await toggleBookmarkFolder('accA', '100', folder.id, {
      database: testDb,
      onAutoVault: async () => false,
    });
    expect(added).toBe(true);
    expect((await testDb.accountBookmarks.get(['accA', '100']))?.folderIds).toEqual([
      folder.id,
    ]);

    const removed = await toggleBookmarkFolder('accA', '100', folder.id, {
      database: testDb,
      onAutoVault: async () => false,
    });
    expect(removed).toBe(false);
    expect((await testDb.accountBookmarks.get(['accA', '100']))?.folderIds).toEqual([]);

    await bulkSetBookmarkReviewed(
      [
        { accountId: 'accA', tweetId: '100' },
        { accountId: 'accA', tweetId: '200' },
      ],
      true,
      testDb,
    );
    expect((await testDb.accountBookmarks.get(['accA', '100']))?.isReviewed).toBe(true);
    expect((await testDb.accountBookmarks.get(['accA', '200']))?.isReviewed).toBe(true);

    // 孤立 Vault メディア削除の検証（accB が 200 を保持していれば 200 は残り、100 だけ削除される）
    const accB: Account = {
      id: 'accB',
      handle: 'beta',
      name: 'Beta',
      avatarUrl: '',
      lastSyncedAt: 2000,
    };
    await upsertSyncedBookmarks(
      { account: accB, tweets: [makeTweet('200')], syncedAt: 2000 },
      testDb,
    );

    await testDb.mediaVaultMeta.bulkPut([
      {
        key: '100_0',
        tweetId: '100',
        mediaIndex: 0,
        opfsPath: 'vault/100_0.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 100,
        savedAt: 1,
      },
      {
        key: '200_0',
        tweetId: '200',
        mediaIndex: 0,
        opfsPath: 'vault/200_0.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 200,
        savedAt: 1,
      },
    ]);

    const deleteFile = vi.fn(async () => {});
    await deleteBookmarksLocal(
      [
        { accountId: 'accA', tweetId: '100' },
        { accountId: 'accA', tweetId: '200' },
      ],
      {
        database: testDb,
        deleteOrphanVaultMedia: true,
        deleteFile,
      },
    );

    expect(deleteFile).toHaveBeenCalledTimes(1);
    expect(deleteFile).toHaveBeenCalledWith('vault/100_0.jpg');
    expect(await testDb.mediaVaultMeta.get('100_0')).toBeUndefined();
    expect(await testDb.mediaVaultMeta.get('200_0')).toBeDefined();
  });

  it('reorders folders and tags by orderedIds', async () => {
    const f1 = await createFolder({ accountId: 'accA', name: 'First' }, testDb);
    const f2 = await createFolder({ accountId: 'accA', name: 'Second' }, testDb);
    const f3 = await createFolder({ accountId: 'accA', name: 'Third' }, testDb);

    await reorderFolders([f3.id, f1.id, f2.id], testDb);
    expect((await testDb.folders.get(f3.id))?.order).toBe(0);
    expect((await testDb.folders.get(f1.id))?.order).toBe(1);
    expect((await testDb.folders.get(f2.id))?.order).toBe(2);

    const t1 = await createTag({ accountId: 'accA', name: 'T1' }, testDb);
    const t2 = await createTag({ accountId: 'accA', name: 'T2' }, testDb);
    expect(t1.order).toBe(0);
    expect(t2.order).toBe(1);

    await reorderTags([t2.id, t1.id], testDb);
    expect((await testDb.tags.get(t2.id))?.order).toBe(0);
    expect((await testDb.tags.get(t1.id))?.order).toBe(1);
  });

  it('creates, updates, and deletes smart folders', async () => {
    const sf = await createSmartFolder(
      {
        accountId: 'accA',
        name: 'Vault済み動画',
        query: 'has:video',
        filters: { vaultOnly: true },
      },
      testDb,
    );
    expect(sf.id).toBeTruthy();
    expect(sf.name).toBe('Vault済み動画');

    await updateSmartFolder(
      sf.id,
      {
        name: 'Vault済みメディア',
        query: 'has:media',
        filters: { vaultOnly: true, unreviewedOnly: true },
      },
      testDb,
    );

    const updated = await testDb.smartFolders.get(sf.id);
    expect(updated?.name).toBe('Vault済みメディア');
    expect(updated?.query).toBe('has:media');
    expect(updated?.filters.unreviewedOnly).toBe(true);

    await deleteSmartFolder(sf.id, testDb);
    expect(await testDb.smartFolders.get(sf.id)).toBeUndefined();
    expect(await testDb.syncTombstones.get(`smartFolder:${sf.id}`)).toBeDefined();
  });

  it('records tombstones on delete and clears them on snapshot restore', async () => {
    const f = await createFolder({ accountId: 'accA', name: 'TempF' }, testDb);
    const t = await createTag({ accountId: 'accA', name: 'TempT' }, testDb);

    await deleteFolder(f.id, testDb);
    await deleteTag(t.id, testDb);
    expect(await testDb.syncTombstones.get(`folder:${f.id}`)).toBeDefined();
    expect(await testDb.syncTombstones.get(`tag:${t.id}`)).toBeDefined();

    const snapshots = await deleteBookmarksLocal(
      [{ accountId: 'accA', tweetId: '100' }],
      testDb,
    );
    expect(
      await testDb.syncTombstones.get('bookmark:accA::100'),
    ).toBeDefined();

    await restoreBookmarksSnapshot(snapshots, testDb);
    expect(
      await testDb.syncTombstones.get('bookmark:accA::100'),
    ).toBeUndefined();
  });

  it('creates shared folders/tags by default and supports scope switching', async () => {
    const sharedFolder = await createFolder({ name: '共通イラスト' }, testDb);
    const sharedTag = await createTag({ name: 'お気に入り' }, testDb);
    expect(sharedFolder.accountId).toBe(SHARED_ACCOUNT_ID);
    expect(sharedTag.accountId).toBe(SHARED_ACCOUNT_ID);

    expect(matchesAccountScope(sharedFolder.accountId, 'accA')).toBe(true);
    expect(matchesAccountScope(sharedFolder.accountId, 'accB')).toBe(true);
    expect(canAssignToAccount(sharedFolder.accountId, 'accA')).toBe(true);

    await updateFolder(sharedFolder.id, { accountId: 'accA' }, testDb);
    await updateTag(sharedTag.id, { accountId: 'accB' }, testDb);
    expect(matchesAccountScope('accA', 'accA')).toBe(true);
    expect(matchesAccountScope('accA', 'accB')).toBe(false);
    expect(canAssignToAccount('accB', 'accA')).toBe(false);
  });

  it('migrates existing per-account folders/tags to shared and deduplicates same names on v4 upgrade', async () => {
    const dbName = `OrgUpgradeTest_${Math.random().toString(36).slice(2)}`;
    const legacyDb = new Dexie(dbName);
    legacyDb.version(3).stores({
      accounts: 'id, handle, lastSyncedAt',
      tweets: 'id, author.handle, createdAt, fetchedAt, hasMedia',
      accountBookmarks:
        '[accountId+tweetId], accountId, tweetId, bookmarkedAt, status, isReviewed, *folderIds, *tagIds, updatedAt',
      folders: 'id, accountId, order, [accountId+order]',
      tags: 'id, accountId, [accountId+name]',
      smartFolders: 'id, accountId',
      thumbnailCache: 'key, tweetId, cachedAt',
      mediaVaultMeta: 'key, tweetId, savedAt',
      syncState: 'key',
      syncTombstones: 'key, kind, deletedAt',
    });
    await legacyDb.open();
    await legacyDb.table('folders').bulkPut([
      {
        id: 'fA',
        accountId: 'accA',
        name: '参考',
        color: '#3B82F6',
        autoVaultMedia: false,
        autoSendToComiket: false,
        order: 0,
        createdAt: 1000,
      },
      {
        id: 'fB',
        accountId: 'accB',
        name: '参考',
        color: '#10B981',
        autoVaultMedia: false,
        autoSendToComiket: false,
        order: 0,
        createdAt: 2000,
      },
      {
        id: 'fUnique',
        accountId: 'accB',
        name: '資料',
        color: '#F59E0B',
        autoVaultMedia: false,
        autoSendToComiket: false,
        order: 1,
        createdAt: 3000,
      },
    ]);
    await legacyDb.table('tags').bulkPut([
      {
        id: 'tA',
        accountId: 'accA',
        name: '背景',
        color: '#3B82F6',
        order: 0,
        createdAt: 1000,
      },
      {
        id: 'tB',
        accountId: 'accB',
        name: '背景',
        color: '#EF4444',
        order: 0,
        createdAt: 2000,
      },
    ]);
    await legacyDb.table('accountBookmarks').put({
      accountId: 'accB',
      tweetId: '100',
      bookmarkedAt: 1000,
      folderIds: ['fB', 'fUnique'],
      tagIds: ['tB'],
      note: '',
      isReviewed: false,
      status: 'active',
      updatedAt: 1000,
    });
    legacyDb.close();

    const upgradedDb = new MarkVaultDB(dbName);
    await upgradedDb.open();

    const folders = await upgradedDb.folders.toArray();
    const tags = await upgradedDb.tags.toArray();
    expect(folders).toHaveLength(2);
    expect(folders.every((f) => f.accountId === SHARED_ACCOUNT_ID)).toBe(true);
    expect(tags).toHaveLength(1);
    expect(tags[0].accountId).toBe(SHARED_ACCOUNT_ID);

    const bm = await upgradedDb.accountBookmarks.get(['accB', '100']);
    expect(bm?.folderIds).toEqual(['fA', 'fUnique']);
    expect(bm?.tagIds).toEqual(['tA']);

    await upgradedDb.delete();
  });

  it('syncs reviewed state across accounts when sharedAcrossAccounts / reviewedScope=shared is enabled', async () => {
    const accB: Account = {
      id: 'accB',
      handle: 'beta',
      name: 'Beta',
      avatarUrl: '',
      lastSyncedAt: 1000,
    };
    await upsertSyncedBookmarks(
      {
        account: accB,
        tweets: [makeTweet('100'), makeTweet('200')],
        syncedAt: 1500,
      },
      testDb,
    );

    // per_account: accA のみ更新され、accB は false のまま
    await toggleBookmarkReviewed('accA', '100', true, testDb, {
      sharedAcrossAccounts: false,
    });
    expect((await testDb.accountBookmarks.get(['accA', '100']))?.isReviewed).toBe(true);
    expect((await testDb.accountBookmarks.get(['accB', '100']))?.isReviewed).toBe(false);

    // sharedAcrossAccounts: true -> 同一 tweetId の全アカウントに反映
    await toggleBookmarkReviewed('accA', '100', false, testDb, {
      sharedAcrossAccounts: true,
    });
    expect((await testDb.accountBookmarks.get(['accA', '100']))?.isReviewed).toBe(false);
    expect((await testDb.accountBookmarks.get(['accB', '100']))?.isReviewed).toBe(false);

    // bulkSetBookmarkReviewed (sharedAcrossAccounts: true)
    await bulkSetBookmarkReviewed(
      [{ accountId: 'accA', tweetId: '100' }],
      true,
      testDb,
      { sharedAcrossAccounts: true },
    );
    expect((await testDb.accountBookmarks.get(['accA', '100']))?.isReviewed).toBe(true);
    expect((await testDb.accountBookmarks.get(['accB', '100']))?.isReviewed).toBe(true);

    // setBookmarkTags (markReviewed: true, reviewedScope: 'shared')
    const tag = await createTag({ accountId: SHARED_ACCOUNT_ID, name: '構図' }, testDb);
    await setBookmarkTags('accA', '200', [tag.id], {
      database: testDb,
      markReviewed: true,
      reviewedScope: 'shared',
    });
    expect((await testDb.accountBookmarks.get(['accA', '200']))?.isReviewed).toBe(true);
    expect((await testDb.accountBookmarks.get(['accB', '200']))?.isReviewed).toBe(true);
  });

  it('triggers onAutoSendComiket only for newly added folders', async () => {
    const autoFolder = await createFolder(
      { accountId: SHARED_ACCOUNT_ID, name: 'C108', autoSendToComiket: true },
      testDb,
    );
    const secondFolder = await createFolder(
      { accountId: SHARED_ACCOUNT_ID, name: '資料', autoSendToComiket: false },
      testDb,
    );

    const calls: Array<{ accountId: string; tweetId: string; folderIds: string[] }> = [];
    const onAutoSendComiket = vi.fn(
      async (accountId: string, tweetId: string, folderIds: string[]) => {
        calls.push({ accountId, tweetId, folderIds });
        return true;
      },
    );

    await setBookmarkFolders('accA', '100', [autoFolder.id], {
      database: testDb,
      onAutoSendComiket,
    });
    expect(onAutoSendComiket).toHaveBeenCalledTimes(1);
    expect(calls[0]).toEqual({
      accountId: 'accA',
      tweetId: '100',
      folderIds: [autoFolder.id],
    });

    // すでに所属済みのフォルダだけを再保存しても再発火しない
    await setBookmarkFolders('accA', '100', [autoFolder.id], {
      database: testDb,
      onAutoSendComiket,
    });
    expect(onAutoSendComiket).toHaveBeenCalledTimes(1);

    // 新規追加分(secondFolder)だけが追加で渡る
    await addFoldersToBookmarks(
      [{ accountId: 'accA', tweetId: '100' }],
      [autoFolder.id, secondFolder.id],
      { database: testDb, onAutoSendComiket },
    );
    expect(onAutoSendComiket).toHaveBeenCalledTimes(2);
    expect(calls[1]).toEqual({
      accountId: 'accA',
      tweetId: '100',
      folderIds: [secondFolder.id],
    });
  });

  it('updates lastUsedAt on newly assigned folders and tags', async () => {
    const f1 = await createFolder({ accountId: SHARED_ACCOUNT_ID, name: 'F_Unused' }, testDb);
    const f2 = await createFolder({ accountId: SHARED_ACCOUNT_ID, name: 'F_Used' }, testDb);
    const t1 = await createTag({ accountId: SHARED_ACCOUNT_ID, name: 'T_Unused' }, testDb);
    const t2 = await createTag({ accountId: SHARED_ACCOUNT_ID, name: 'T_Used' }, testDb);

    await setBookmarkFolders('accA', '100', [f2.id], { database: testDb });
    await setBookmarkTags('accA', '100', [t2.id], { database: testDb });

    expect((await testDb.folders.get(f1.id))?.lastUsedAt).toBeUndefined();
    expect((await testDb.folders.get(f2.id))?.lastUsedAt).toBeGreaterThan(0);
    expect((await testDb.tags.get(t1.id))?.lastUsedAt).toBeUndefined();
    expect((await testDb.tags.get(t2.id))?.lastUsedAt).toBeGreaterThan(0);

    const prevF2UsedAt = (await testDb.folders.get(f2.id))!.lastUsedAt!;
    await new Promise((r) => setTimeout(r, 5));
    await toggleBookmarkFolder('accA', '200', f2.id, { database: testDb });
    expect((await testDb.folders.get(f2.id))!.lastUsedAt!).toBeGreaterThan(prevF2UsedAt);
  });

  it('auto-assigns linked folders when a tag with autoFolderIds is added, and cleans up on deleteFolder', async () => {
    const sharedFolder = await createFolder(
      { accountId: SHARED_ACCOUNT_ID, name: 'AutoTarget' },
      testDb,
    );
    const accBOnlyFolder = await createFolder(
      { accountId: 'accB', name: 'AccBOnly' },
      testDb,
    );
    const linkedTag = await createTag(
      { accountId: SHARED_ACCOUNT_ID, name: 'AutoTag' },
      testDb,
    );

    await updateTag(
      linkedTag.id,
      { autoFolderIds: [sharedFolder.id, accBOnlyFolder.id] },
      testDb,
    );

    await setBookmarkTags('accA', '100', [linkedTag.id], { database: testDb });
    const bmA = await testDb.accountBookmarks.get(['accA', '100']);
    expect(bmA?.tagIds).toEqual([linkedTag.id]);
    expect(bmA?.folderIds).toEqual([sharedFolder.id]);

    await addTagsToBookmarks(
      [{ accountId: 'accA', tweetId: '200' }],
      [linkedTag.id],
      { database: testDb },
    );
    const bmA2 = await testDb.accountBookmarks.get(['accA', '200']);
    expect(bmA2?.folderIds).toEqual([sharedFolder.id]);

    await deleteFolder(sharedFolder.id, testDb);
    const updatedTag = await testDb.tags.get(linkedTag.id);
    expect(updatedTag?.autoFolderIds).toEqual([accBOnlyFolder.id]);
  });

  it('validates account compatibility via canLinkTagToFolder', () => {
    expect(canLinkTagToFolder(SHARED_ACCOUNT_ID, SHARED_ACCOUNT_ID)).toBe(true);
    expect(canLinkTagToFolder(SHARED_ACCOUNT_ID, 'accA')).toBe(false);
    expect(canLinkTagToFolder('accA', SHARED_ACCOUNT_ID)).toBe(true);
    expect(canLinkTagToFolder('accA', 'accA')).toBe(true);
    expect(canLinkTagToFolder('accA', 'accB')).toBe(false);
  });

  it('toggles tag-folder links and prunes incompatible links on account change', async () => {
    const sharedFolder = await createFolder(
      { accountId: SHARED_ACCOUNT_ID, name: 'SharedF' },
      testDb,
    );
    const accAFolder = await createFolder(
      { accountId: 'accA', name: 'AccAF' },
      testDb,
    );
    const accBFolder = await createFolder(
      { accountId: 'accB', name: 'AccBF' },
      testDb,
    );
    const tagA = await createTag(
      {
        accountId: 'accA',
        name: 'TagA',
        autoFolderIds: [sharedFolder.id],
      },
      testDb,
    );
    expect(tagA.autoFolderIds).toEqual([sharedFolder.id]);

    // 追加と解除
    expect(await toggleTagAutoFolderLink(tagA.id, accAFolder.id, testDb)).toBe(true);
    expect((await testDb.tags.get(tagA.id))?.autoFolderIds).toEqual([
      sharedFolder.id,
      accAFolder.id,
    ]);
    // 不整合（accAタグ × accBフォルダ）は拒否される
    expect(await toggleTagAutoFolderLink(tagA.id, accBFolder.id, testDb)).toBe(false);
    // 解除
    expect(await toggleTagAutoFolderLink(tagA.id, sharedFolder.id, testDb)).toBe(false);
    expect((await testDb.tags.get(tagA.id))?.autoFolderIds).toEqual([accAFolder.id]);

    // tagA を共通化すると accAFolder が自動で外れる
    await updateTag(tagA.id, { accountId: SHARED_ACCOUNT_ID }, testDb);
    await pruneIncompatibleTagFolderLinks({ tagId: tagA.id }, testDb);
    expect((await testDb.tags.get(tagA.id))?.autoFolderIds).toEqual([]);

    // 共有タグ×共有フォルダを関連付けたあと、フォルダを accA 専用に変えるとタグ側のリンクも自動除去
    await toggleTagAutoFolderLink(tagA.id, sharedFolder.id, testDb);
    await updateFolder(sharedFolder.id, { accountId: 'accA' }, testDb);
    await pruneIncompatibleTagFolderLinks({ folderId: sharedFolder.id }, testDb);
    expect((await testDb.tags.get(tagA.id))?.autoFolderIds).toEqual([]);
  });

  it('counts and applies unapplied tag auto-folders to existing active bookmarks', async () => {
    const accB: Account = {
      id: 'accB',
      handle: 'beta',
      name: 'Beta',
      avatarUrl: '',
      lastSyncedAt: 2000,
    };
    await upsertSyncedBookmarks(
      { account: accB, tweets: [makeTweet('100')], syncedAt: 2000 },
      testDb,
    );

    const sharedFolder = await createFolder(
      { accountId: SHARED_ACCOUNT_ID, name: 'BulkTarget' },
      testDb,
    );
    const sharedTag = await createTag(
      { accountId: SHARED_ACCOUNT_ID, name: 'BulkTag' },
      testDb,
    );

    // リンク前に 100(accA), 200(accA), 100(accB) にタグ付与。200 はゴミ箱へ移動
    await setBookmarkTags('accA', '100', [sharedTag.id], { database: testDb });
    await setBookmarkTags('accA', '200', [sharedTag.id], { database: testDb });
    await setBookmarkTags('accB', '100', [sharedTag.id], { database: testDb });
    await updateBookmarkStatus('accA', '200', 'trashed', testDb);

    // 後から関連付け
    await toggleTagAutoFolderLink(sharedTag.id, sharedFolder.id, testDb);

    // ゴミ箱以外の 2件 が対象としてカウントされる
    expect(
      await countUnappliedTagAutoFolderBookmarks({ folderId: sharedFolder.id }, testDb),
    ).toBe(2);
    expect(
      await countUnappliedTagAutoFolderBookmarks({ tagId: sharedTag.id }, testDb),
    ).toBe(2);

    const applied = await applyTagAutoFoldersToExistingBookmarks(
      { folderId: sharedFolder.id },
      testDb,
    );
    expect(applied).toBe(2);

    expect((await testDb.accountBookmarks.get(['accA', '100']))?.folderIds).toEqual([
      sharedFolder.id,
    ]);
    expect((await testDb.accountBookmarks.get(['accB', '100']))?.folderIds).toEqual([
      sharedFolder.id,
    ]);
    expect((await testDb.accountBookmarks.get(['accA', '200']))?.folderIds).toEqual([]);

    expect(
      await countUnappliedTagAutoFolderBookmarks({ folderId: sharedFolder.id }, testDb),
    ).toBe(0);
    expect(
      await countUnappliedTagAutoFolderBookmarks({ tagId: sharedTag.id }, testDb),
    ).toBe(0);
  });
});
