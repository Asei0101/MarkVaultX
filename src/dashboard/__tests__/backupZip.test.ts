import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MarkVaultDB } from '../../db/dexie';
import { DEFAULT_APP_SETTINGS } from '../../db/settings';
import {
  buildFullBackupZip,
  inspectFullBackupZip,
  restoreFullBackupZip,
} from '../utils/backupZip';
import type { AppSettings } from '../../types';

describe('backupZip', () => {
  let sourceDb: MarkVaultDB;
  let targetDb: MarkVaultDB;
  let sourceVaultStore: Map<string, Blob>;
  let targetVaultStore: Map<string, Blob>;

  beforeEach(async () => {
    sourceDb = new MarkVaultDB(`BackupSrc_${Math.random().toString(36).slice(2)}`);
    targetDb = new MarkVaultDB(`BackupDst_${Math.random().toString(36).slice(2)}`);
    sourceVaultStore = new Map();
    targetVaultStore = new Map();
  });

  afterEach(async () => {
    await sourceDb.delete();
    await targetDb.delete();
  });

  it('builds a full backup ZIP with thumbnails & OPFS vault files and restores in overwrite/merge modes', async () => {
    await sourceDb.accounts.put({
      id: 'acc1',
      handle: 'sakura',
      name: 'Sakura',
      avatarUrl: '',
      lastSyncedAt: 1000,
    });
    await sourceDb.tweets.put({
      id: '2118641103071273016',
      url: 'https://x.com/sakura/status/2118641103071273016',
      author: { id: '1', name: 'Sakura', handle: 'sakura', avatarUrl: '' },
      text: 'Backup test tweet',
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
      createdAt: 1700000000000,
      fetchedAt: 1700000000000,
    });
    await sourceDb.accountBookmarks.put({
      accountId: 'acc1',
      tweetId: '2118641103071273016',
      bookmarkedAt: 1700000001000,
      folderIds: ['f1'],
      tagIds: ['t1'],
      note: '大事なメモ',
      isReviewed: true,
      status: 'active',
      updatedAt: 500,
    });
    await sourceDb.folders.put({
      id: 'f1',
      accountId: 'acc1',
      name: 'イラスト',
      color: '#3B82F6',
      autoVaultMedia: true,
      autoSendToComiket: false,
      order: 0,
      createdAt: 1,
    });
    await sourceDb.tags.put({
      id: 't1',
      accountId: 'acc1',
      name: '保存',
      color: '#10B981',
      autoFolderIds: ['f1'],
      createdAt: 1,
      updatedAt: 500,
    });
    await sourceDb.smartFolders.put({
      id: 'sf1',
      accountId: 'acc1',
      name: 'Vault済',
      query: 'has:vault',
      filters: { vaultOnly: true },
    });

    const thumbBlob = new Blob(['webp-thumb-bytes'], { type: 'image/webp' });
    await sourceDb.thumbnailCache.put({
      key: '2118641103071273016_0',
      tweetId: '2118641103071273016',
      mediaIndex: 0,
      blob: thumbBlob,
      sizeBytes: thumbBlob.size,
      cachedAt: 1700000002000,
    });

    const vaultPayload = new Blob(['full-resolution-image-bytes'], {
      type: 'image/jpeg',
    });
    sourceVaultStore.set('vault/2118641103071273016_0.jpg', vaultPayload);
    await sourceDb.mediaVaultMeta.put({
      key: '2118641103071273016_0',
      tweetId: '2118641103071273016',
      mediaIndex: 0,
      opfsPath: 'vault/2118641103071273016_0.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: vaultPayload.size,
      savedAt: 1700000003000,
    });

    let sourceSettings: AppSettings = structuredClone({
      ...DEFAULT_APP_SETTINGS,
      columnWidth: 'wide',
      cardAlwaysShowVaultBadge: true,
      folderSync: {
        enabled: true,
        includeVaultMedia: true,
        autoSyncOnOpen: true,
        lastSyncedAt: 9999,
        folderName: 'SourceSync',
      },
    });
    let targetSettings: AppSettings = structuredClone({
      ...DEFAULT_APP_SETTINGS,
      columnWidth: 'medium',
      folderSync: {
        enabled: false,
        includeVaultMedia: false,
        autoSyncOnOpen: true,
        lastSyncedAt: null,
        folderName: '',
      },
    });

    const { blob, manifest } = await buildFullBackupZip({
      database: sourceDb,
      readVaultFileFn: async (opfsPath) => sourceVaultStore.get(opfsPath) ?? null,
      getSettingsFn: async () => sourceSettings,
    });

    expect(manifest.counts).toEqual({
      accounts: 1,
      tweets: 1,
      accountBookmarks: 1,
      folders: 1,
      tags: 1,
      smartFolders: 1,
      thumbnails: 1,
      vaultFiles: 1,
    });

    const preview = await inspectFullBackupZip(blob);
    expect(preview.valid).toBe(true);
    expect(preview.counts.vaultFiles).toBe(1);
    expect(preview.counts.thumbnails).toBe(1);

    // ターゲット DB にダミー既存データを入れた状態で overwrite 復元
    await targetDb.tweets.put({
      id: '999',
      url: 'https://x.com/old/status/999',
      author: { id: 'old', name: 'Old', handle: 'old', avatarUrl: '' },
      text: 'old',
      media: [],
      hasMedia: false,
      hasThread: false,
      createdAt: 1,
      fetchedAt: 1,
    });
    targetVaultStore.set('vault/old.jpg', new Blob(['old']));
    await targetDb.mediaVaultMeta.put({
      key: '999_0',
      tweetId: '999',
      mediaIndex: 0,
      opfsPath: 'vault/old.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 3,
      savedAt: 1,
    });

    const restoreResult = await restoreFullBackupZip({
      file: blob,
      mode: 'overwrite',
      database: targetDb,
      writeVaultFileFn: async (opfsPath, fileBlob) => {
        targetVaultStore.set(opfsPath, fileBlob);
        return fileBlob.size;
      },
      deleteVaultFileFn: async (opfsPath) => {
        targetVaultStore.delete(opfsPath);
      },
      getSettingsFn: async () => targetSettings,
      saveSettingsFn: async (partial) => {
        targetSettings = { ...targetSettings, ...partial };
        return targetSettings;
      },
    });

    expect(restoreResult.tweets).toBe(1);
    expect(restoreResult.restoredThumbnails).toBe(1);
    expect(restoreResult.restoredVaultFiles).toBe(1);
    expect(restoreResult.skippedVaultFiles).toBe(0);
    expect(restoreResult.restoredSettings).toBe(true);
    expect(targetSettings.columnWidth).toBe('wide');
    expect(targetSettings.cardAlwaysShowVaultBadge).toBe(true);
    expect(targetSettings.folderSync.folderName).toBe('');

    expect(await targetDb.tweets.get('999')).toBeUndefined();
    expect(targetVaultStore.has('vault/old.jpg')).toBe(false);
    expect(await targetDb.smartFolders.count()).toBe(1);
    expect((await targetDb.tags.get('t1'))?.autoFolderIds).toEqual(['f1']);

    const restoredThumb = await targetDb.thumbnailCache.get(
      '2118641103071273016_0',
    );
    expect(await restoredThumb?.blob.text()).toBe('webp-thumb-bytes');

    const restoredVault = targetVaultStore.get('vault/2118641103071273016_0.jpg');
    expect(await restoredVault?.text()).toBe('full-resolution-image-bytes');
  });
});
