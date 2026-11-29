import JSZip from 'jszip';
import { db, mergeTweetEntity, type MarkVaultDB } from '../../db/dexie';
import {
  mergeAccountBookmarkPair,
  mergeFolderPair,
  mergeTagPair,
} from '../../db/folderSync';
import {
  deleteVaultFile,
  isOpfsSupported,
  readVaultFile,
  writeVaultFile,
} from '../../db/opfsVault';
import {
  applySyncedSettings,
  extractSyncableSettings,
  getAppSettings,
  saveAppSettings,
  type SyncableAppSettings,
} from '../../db/settings';
import type {
  Account,
  AccountBookmark,
  AppSettings,
  Folder,
  MediaVaultMeta,
  SmartFolder,
  Tag,
  ThumbnailCache,
  TweetEntity,
} from '../../types';
import { triggerBlobDownload } from './mediaExport';

export interface BackupThumbnailRecord {
  key: string;
  tweetId: string;
  mediaIndex: number;
  mimeType: string;
  sizeBytes: number;
  cachedAt: number;
  zipPath: string;
}

export interface BackupManifest {
  schemaVersion: 1;
  app: 'MarkVault X';
  createdAt: string;
  accounts: Array<{ id: string; handle: string; name: string }>;
  counts: {
    accounts: number;
    tweets: number;
    accountBookmarks: number;
    folders: number;
    tags: number;
    smartFolders: number;
    thumbnails: number;
    vaultFiles: number;
  };
}

export interface BackupDatabaseJson {
  schemaVersion: 1;
  exportedAt: string;
  accounts: Account[];
  tweets: TweetEntity[];
  accountBookmarks: AccountBookmark[];
  folders: Folder[];
  tags: Tag[];
  smartFolders: SmartFolder[];
  mediaVaultMeta: MediaVaultMeta[];
  thumbnailsMeta: BackupThumbnailRecord[];
  settings?: SyncableAppSettings;
}

export interface BackupProgress {
  stage:
    | 'reading_db'
    | 'packing_thumbnails'
    | 'packing_vault'
    | 'generating_zip'
    | 'reading_zip'
    | 'restoring_db'
    | 'restoring_thumbnails'
    | 'restoring_vault';
  done: number;
  total: number;
  label: string;
}

export interface BackupVaultDeps {
  database?: MarkVaultDB;
  readVaultFileFn?: (opfsPath: string) => Promise<Blob | File | null>;
  writeVaultFileFn?: (opfsPath: string, blob: Blob) => Promise<number>;
  deleteVaultFileFn?: (opfsPath: string) => Promise<void>;
  opfsSupported?: () => boolean;
  getSettingsFn?: () => Promise<AppSettings>;
  saveSettingsFn?: (partial: Partial<AppSettings>) => Promise<AppSettings>;
}

export interface BackupZipPreview {
  valid: boolean;
  error?: string;
  manifest?: BackupManifest;
  counts: BackupManifest['counts'];
}

export interface BackupZipRestoreResult {
  accounts: number;
  tweets: number;
  accountBookmarks: number;
  folders: number;
  tags: number;
  smartFolders: number;
  restoredThumbnails: number;
  restoredVaultFiles: number;
  skippedVaultFiles: number;
  restoredSettings: boolean;
}

function getFileNameFromPath(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? normalized;
}

/**
 * IndexedDB 全データ・サムネイルキャッシュ・OPFS Media Vault を含む完全バックアップ ZIP を生成する。
 */
export async function buildFullBackupZip(
  options: BackupVaultDeps & {
    onProgress?: (progress: BackupProgress) => void;
  } = {},
): Promise<{ blob: Blob; manifest: BackupManifest }> {
  const database = options.database ?? db;
  const readFn = options.readVaultFileFn ?? readVaultFile;

  options.onProgress?.({
    stage: 'reading_db',
    done: 0,
    total: 1,
    label: 'データベースを読み込み中...',
  });

  const [
    accounts,
    tweets,
    accountBookmarks,
    folders,
    tags,
    smartFolders,
    thumbnails,
    mediaVaultMeta,
    currentSettings,
  ] = await Promise.all([
    database.accounts.toArray(),
    database.tweets.toArray(),
    database.accountBookmarks.toArray(),
    database.folders.toArray(),
    database.tags.toArray(),
    database.smartFolders.toArray(),
    database.thumbnailCache.toArray(),
    database.mediaVaultMeta.toArray(),
    (options.getSettingsFn ?? getAppSettings)(),
  ]);

  const zip = new JSZip();
  const thumbnailsMeta: BackupThumbnailRecord[] = [];

  for (let i = 0; i < thumbnails.length; i += 1) {
    const item = thumbnails[i];
    const zipPath = `thumbnails/${item.key}.webp`;
    const buf = await item.blob.arrayBuffer();
    zip.file(zipPath, new Uint8Array(buf), { compression: 'STORE' });
    thumbnailsMeta.push({
      key: item.key,
      tweetId: item.tweetId,
      mediaIndex: item.mediaIndex,
      mimeType: item.blob.type || 'image/webp',
      sizeBytes: item.sizeBytes,
      cachedAt: item.cachedAt,
      zipPath,
    });
    options.onProgress?.({
      stage: 'packing_thumbnails',
      done: i + 1,
      total: thumbnails.length,
      label: `サムネイルを追加中 (${i + 1} / ${thumbnails.length})`,
    });
  }

  let packedVaultCount = 0;
  const includedVaultMeta: MediaVaultMeta[] = [];
  for (let i = 0; i < mediaVaultMeta.length; i += 1) {
    const meta = mediaVaultMeta[i];
    const file = await readFn(meta.opfsPath);
    if (file && file.size > 0) {
      const fileName = getFileNameFromPath(meta.opfsPath);
      const buf = await file.arrayBuffer();
      zip.file(`vault/${fileName}`, new Uint8Array(buf), {
        compression: 'STORE',
      });
      includedVaultMeta.push(meta);
      packedVaultCount += 1;
    }
    options.onProgress?.({
      stage: 'packing_vault',
      done: i + 1,
      total: mediaVaultMeta.length,
      label: `Media Vault を追加中 (${i + 1} / ${mediaVaultMeta.length})`,
    });
  }

  const nowIso = new Date().toISOString();
  const databaseJson: BackupDatabaseJson = {
    schemaVersion: 1,
    exportedAt: nowIso,
    accounts,
    tweets,
    accountBookmarks,
    folders,
    tags,
    smartFolders,
    mediaVaultMeta: includedVaultMeta,
    thumbnailsMeta,
    settings: extractSyncableSettings(currentSettings),
  };

  const manifest: BackupManifest = {
    schemaVersion: 1,
    app: 'MarkVault X',
    createdAt: nowIso,
    accounts: accounts.map((a) => ({
      id: a.id,
      handle: a.handle,
      name: a.name,
    })),
    counts: {
      accounts: accounts.length,
      tweets: tweets.length,
      accountBookmarks: accountBookmarks.length,
      folders: folders.length,
      tags: tags.length,
      smartFolders: smartFolders.length,
      thumbnails: thumbnailsMeta.length,
      vaultFiles: packedVaultCount,
    },
  };

  zip.file('database.json', JSON.stringify(databaseJson, null, 2));
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));

  options.onProgress?.({
    stage: 'generating_zip',
    done: 0,
    total: 1,
    label: 'ZIP ファイルを生成中...',
  });

  const blob = await zip.generateAsync({ type: 'blob' });
  return { blob, manifest };
}

export async function downloadFullBackupZip(
  onProgress?: (progress: BackupProgress) => void,
): Promise<BackupManifest> {
  const { blob, manifest } = await buildFullBackupZip({ onProgress });
  const today = new Date().toISOString().slice(0, 10);
  await triggerBlobDownload(blob, `markvaultx-full-backup-${today}.zip`);
  return manifest;
}

/**
 * バックアップ ZIP ファイルを検査し、復元前のサマリ情報を返す。
 */
export async function inspectFullBackupZip(
  file: Blob | ArrayBuffer,
): Promise<BackupZipPreview> {
  const emptyCounts: BackupManifest['counts'] = {
    accounts: 0,
    tweets: 0,
    accountBookmarks: 0,
    folders: 0,
    tags: 0,
    smartFolders: 0,
    thumbnails: 0,
    vaultFiles: 0,
  };

  try {
    const data = file instanceof ArrayBuffer ? file : await file.arrayBuffer();
    const zip = await JSZip.loadAsync(data);
    const dbEntry = zip.file('database.json');
    if (!dbEntry) {
      return {
        valid: false,
        error: 'バックアップ ZIP 内に database.json が見つかりません',
        counts: emptyCounts,
      };
    }

    const dbText = await dbEntry.async('string');
    const dbJson = JSON.parse(dbText) as Partial<BackupDatabaseJson>;
    if (dbJson.schemaVersion !== 1 || !Array.isArray(dbJson.tweets)) {
      return {
        valid: false,
        error: 'database.json のフォーマットが不正です',
        counts: emptyCounts,
      };
    }

    const manifestEntry = zip.file('manifest.json');
    let manifest: BackupManifest | undefined;
    if (manifestEntry) {
      manifest = JSON.parse(
        await manifestEntry.async('string'),
      ) as BackupManifest;
    }

    const thumbCount = Array.isArray(dbJson.thumbnailsMeta)
      ? dbJson.thumbnailsMeta.length
      : Object.keys(zip.files).filter((p) => p.startsWith('thumbnails/') && !zip.files[p].dir).length;
    const vaultCount = Array.isArray(dbJson.mediaVaultMeta)
      ? dbJson.mediaVaultMeta.length
      : Object.keys(zip.files).filter((p) => p.startsWith('vault/') && !zip.files[p].dir).length;

    const counts: BackupManifest['counts'] = {
      accounts: Array.isArray(dbJson.accounts) ? dbJson.accounts.length : 0,
      tweets: dbJson.tweets.length,
      accountBookmarks: Array.isArray(dbJson.accountBookmarks)
        ? dbJson.accountBookmarks.length
        : 0,
      folders: Array.isArray(dbJson.folders) ? dbJson.folders.length : 0,
      tags: Array.isArray(dbJson.tags) ? dbJson.tags.length : 0,
      smartFolders: Array.isArray(dbJson.smartFolders)
        ? dbJson.smartFolders.length
        : 0,
      thumbnails: thumbCount,
      vaultFiles: vaultCount,
    };

    return {
      valid: true,
      manifest: manifest ?? {
        schemaVersion: 1,
        app: 'MarkVault X',
        createdAt: dbJson.exportedAt ?? '',
        accounts: (dbJson.accounts ?? []).map((a) => ({
          id: a.id,
          handle: a.handle,
          name: a.name,
        })),
        counts,
      },
      counts,
    };
  } catch (err) {
    return {
      valid: false,
      error:
        err instanceof Error ? `ZIP 読み込みエラー: ${err.message}` : 'ZIP 読み込みに失敗しました',
      counts: emptyCounts,
    };
  }
}

/**
 * 完全バックアップ ZIP から IndexedDB・サムネイルキャッシュ・OPFS Media Vault を一括復元する。
 */
export async function restoreFullBackupZip(
  params: BackupVaultDeps & {
    file: Blob | ArrayBuffer;
    mode: 'merge' | 'overwrite';
    onProgress?: (progress: BackupProgress) => void;
  },
): Promise<BackupZipRestoreResult> {
  const database = params.database ?? db;
  const writeFn = params.writeVaultFileFn ?? writeVaultFile;
  const deleteFn = params.deleteVaultFileFn ?? deleteVaultFile;
  const canUseOpfs = params.opfsSupported ?? isOpfsSupported;

  params.onProgress?.({
    stage: 'reading_zip',
    done: 0,
    total: 1,
    label: 'バックアップ ZIP を展開中...',
  });

  const data =
    params.file instanceof ArrayBuffer
      ? params.file
      : await params.file.arrayBuffer();
  const zip = await JSZip.loadAsync(data);
  const dbEntry = zip.file('database.json');
  if (!dbEntry) {
    throw new Error('バックアップ ZIP 内に database.json が見つかりません');
  }

  const dbJson = JSON.parse(
    await dbEntry.async('string'),
  ) as BackupDatabaseJson;
  if (dbJson.schemaVersion !== 1 || !Array.isArray(dbJson.tweets)) {
    throw new Error('未対応または破損したバックアップ形式です');
  }

  const accounts = (dbJson.accounts ?? []).map((a) => ({
    ...a,
    id: String(a.id),
  }));
  const tweets = (dbJson.tweets ?? []).map((t) => ({
    ...t,
    id: String(t.id),
  }));
  const accountBookmarks = (dbJson.accountBookmarks ?? []).map((b) => ({
    ...b,
    accountId: String(b.accountId),
    tweetId: String(b.tweetId),
    folderIds: Array.isArray(b.folderIds) ? b.folderIds.map(String) : [],
    tagIds: Array.isArray(b.tagIds) ? b.tagIds.map(String) : [],
  }));
  const folders = (dbJson.folders ?? []).map((f) => ({
    ...f,
    id: String(f.id),
    accountId: String(f.accountId),
  }));
  const tags = (dbJson.tags ?? []).map((t) => ({
    ...t,
    id: String(t.id),
    accountId: String(t.accountId),
    ...(Array.isArray(t.autoFolderIds)
      ? { autoFolderIds: Array.from(new Set(t.autoFolderIds.map(String))) }
      : {}),
  }));
  const smartFolders = (dbJson.smartFolders ?? []).map((sf) => ({
    ...sf,
    id: String(sf.id),
    accountId: String(sf.accountId),
  }));
  const incomingVaultMeta = (dbJson.mediaVaultMeta ?? []).map((m) => ({
    ...m,
    tweetId: String(m.tweetId),
  }));
  const thumbnailsMeta = dbJson.thumbnailsMeta ?? [];

  if (params.mode === 'overwrite') {
    const oldVaultMetas = await database.mediaVaultMeta.toArray();
    for (const oldMeta of oldVaultMetas) {
      try {
        await deleteFn(oldMeta.opfsPath);
      } catch {
        // ignore OPFS cleanup failure
      }
    }
  }

  params.onProgress?.({
    stage: 'restoring_db',
    done: 0,
    total: 1,
    label: 'メタデータを復元中...',
  });

  await database.transaction(
    'rw',
    [
      database.accounts,
      database.tweets,
      database.accountBookmarks,
      database.folders,
      database.tags,
      database.smartFolders,
      database.thumbnailCache,
      database.mediaVaultMeta,
      database.syncTombstones,
    ],
    async () => {
      if (params.mode === 'overwrite') {
        await Promise.all([
          database.accounts.clear(),
          database.tweets.clear(),
          database.accountBookmarks.clear(),
          database.folders.clear(),
          database.tags.clear(),
          database.smartFolders.clear(),
          database.thumbnailCache.clear(),
          database.mediaVaultMeta.clear(),
          database.syncTombstones.clear(),
        ]);

        if (accounts.length > 0) await database.accounts.bulkPut(accounts);
        if (tweets.length > 0) await database.tweets.bulkPut(tweets);
        if (accountBookmarks.length > 0) {
          await database.accountBookmarks.bulkPut(accountBookmarks);
        }
        if (folders.length > 0) await database.folders.bulkPut(folders);
        if (tags.length > 0) await database.tags.bulkPut(tags);
        if (smartFolders.length > 0) {
          await database.smartFolders.bulkPut(smartFolders);
        }
        return;
      }

      if (accounts.length > 0) await database.accounts.bulkPut(accounts);
      if (tweets.length > 0) {
        const existingTweets = await database.tweets.bulkGet(
          tweets.map((t) => t.id),
        );
        const mergedTweets = tweets.map((incoming, idx) => {
          const prev = existingTweets[idx];
          if (!prev) return incoming;
          return (incoming.fetchedAt || 0) >= (prev.fetchedAt || 0)
            ? mergeTweetEntity(prev, incoming)
            : mergeTweetEntity(incoming, prev);
        });
        await database.tweets.bulkPut(mergedTweets);
      }
      if (folders.length > 0) {
        const existingFolders = await database.folders.bulkGet(
          folders.map((f) => f.id),
        );
        const mergedFolders = folders.map((incoming, idx) => {
          const prev = existingFolders[idx];
          return prev ? mergeFolderPair(prev, incoming, true) : incoming;
        });
        await database.folders.bulkPut(mergedFolders);
      }
      if (tags.length > 0) {
        const existingTags = await database.tags.bulkGet(
          tags.map((t) => t.id),
        );
        const mergedTags = tags.map((incoming, idx) => {
          const prev = existingTags[idx];
          return prev ? mergeTagPair(prev, incoming, true) : incoming;
        });
        await database.tags.bulkPut(mergedTags);
      }
      if (smartFolders.length > 0) {
        await database.smartFolders.bulkPut(smartFolders);
      }
      if (accountBookmarks.length > 0) {
        const keys = accountBookmarks.map(
          (b) => [b.accountId, b.tweetId] as [string, string],
        );
        const existing = await database.accountBookmarks.bulkGet(keys);
        const merged = accountBookmarks.map((incoming, idx) => {
          const prev = existing[idx];
          if (!prev) return incoming;
          return mergeAccountBookmarkPair(prev, incoming, {
            unionOrgOnConflict: true,
          });
        });
        await database.accountBookmarks.bulkPut(merged);
      }
    },
  );

  // サムネイルキャッシュの復元
  let restoredThumbnails = 0;
  const thumbRecords: ThumbnailCache[] = [];
  for (let i = 0; i < thumbnailsMeta.length; i += 1) {
    const meta = thumbnailsMeta[i];
    const entry = zip.file(meta.zipPath);
    if (entry) {
      const ab = await entry.async('arraybuffer');
      const blob = new Blob([ab], { type: meta.mimeType || 'image/webp' });
      thumbRecords.push({
        key: meta.key,
        tweetId: String(meta.tweetId),
        mediaIndex: meta.mediaIndex,
        blob,
        sizeBytes: blob.size,
        cachedAt: meta.cachedAt,
      });
      restoredThumbnails += 1;
    }
    optionsProgress(params.onProgress, {
      stage: 'restoring_thumbnails',
      done: i + 1,
      total: thumbnailsMeta.length,
      label: `サムネイルを復元中 (${i + 1} / ${thumbnailsMeta.length})`,
    });
  }
  if (thumbRecords.length > 0) {
    await database.thumbnailCache.bulkPut(thumbRecords);
  }

  // OPFS Media Vault 実体とメタ情報の復元
  let restoredVaultFiles = 0;
  let skippedVaultFiles = 0;
  const restoredVaultMetas: MediaVaultMeta[] = [];
  const opfsReady = params.writeVaultFileFn ? true : canUseOpfs();

  for (let i = 0; i < incomingVaultMeta.length; i += 1) {
    const meta = incomingVaultMeta[i];
    const fileName = getFileNameFromPath(meta.opfsPath);
    const entry = zip.file(`vault/${fileName}`);

    if (!entry || !opfsReady) {
      skippedVaultFiles += 1;
    } else {
      try {
        const ab = await entry.async('arraybuffer');
        const blob = new Blob([ab], {
          type: meta.mimeType || 'application/octet-stream',
        });
        const writtenSize = await writeFn(meta.opfsPath, blob);
        restoredVaultMetas.push({
          ...meta,
          sizeBytes: writtenSize || meta.sizeBytes,
        });
        restoredVaultFiles += 1;
      } catch {
        skippedVaultFiles += 1;
      }
    }

    optionsProgress(params.onProgress, {
      stage: 'restoring_vault',
      done: i + 1,
      total: incomingVaultMeta.length,
      label: `Media Vault を復元中 (${i + 1} / ${incomingVaultMeta.length})`,
    });
  }

  if (restoredVaultMetas.length > 0) {
    await database.mediaVaultMeta.bulkPut(restoredVaultMetas);
  }

  let restoredSettings = false;
  if (dbJson.settings && typeof dbJson.settings === 'object') {
    await applySyncedSettings(dbJson.settings, {
      mode: params.mode,
      getFn: params.getSettingsFn ?? getAppSettings,
      saveFn: params.saveSettingsFn ?? saveAppSettings,
    });
    restoredSettings = true;
  }

  return {
    accounts: accounts.length,
    tweets: tweets.length,
    accountBookmarks: accountBookmarks.length,
    folders: folders.length,
    tags: tags.length,
    smartFolders: smartFolders.length,
    restoredThumbnails,
    restoredVaultFiles,
    skippedVaultFiles,
    restoredSettings,
  };
}

function optionsProgress(
  cb: ((progress: BackupProgress) => void) | undefined,
  progress: BackupProgress,
): void {
  if (cb) cb(progress);
}
