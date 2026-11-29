import {
  db,
  makeBookmarkTombstoneKey,
  makeEntityTombstoneKey,
  mergeTweetEntity,
} from './dexie';
import { readVaultFile, writeVaultFile } from './opfsVault';
import {
  applySyncedSettings,
  extractSyncableSettings,
  getAppSettings,
  getSettingsUpdatedAt,
  mergeSyncableSettings,
  saveAppSettings,
  setSettingsUpdatedAt,
  type SyncableAppSettings,
} from './settings';
import type {
  Account,
  AccountBookmark,
  Folder,
  MediaVaultMeta,
  SmartFolder,
  SyncStateRecord,
  SyncTombstone,
  Tag,
  TweetEntity,
} from '../types';

const SYNC_HANDLE_KEY = 'folderHandle';
const SYNC_FILENAME = 'markvault-sync-v1.json';
const VAULT_SUBDIR = 'vault';
const THUMBNAILS_SUBDIR = 'thumbnails';

export interface FolderSyncPayload {
  version: 1;
  exportedAt: number;
  accounts: Account[];
  tweets: TweetEntity[];
  accountBookmarks: AccountBookmark[];
  folders: Folder[];
  tags: Tag[];
  smartFolders: SmartFolder[];
  mediaVaultMeta?: MediaVaultMeta[];
  tombstones?: SyncTombstone[];
  settings?: SyncableAppSettings;
  settingsUpdatedAt?: number;
}

export type FolderSyncResult =
  | {
      ok: true;
      folderName: string;
      bookmarkCount: number;
      folderCount: number;
      tagCount: number;
      vaultFilesSynced: number;
      syncedAt: number;
    }
  | {
      ok: false;
      reason: 'unsupported' | 'no_folder' | 'permission_denied' | 'error';
      error: string;
    };

type PermissionStateValue = 'granted' | 'prompt' | 'denied';

interface PermissionCapableHandle extends FileSystemDirectoryHandle {
  queryPermission?: (desc?: {
    mode?: 'read' | 'readwrite';
  }) => Promise<PermissionStateValue>;
  requestPermission?: (desc?: {
    mode?: 'read' | 'readwrite';
  }) => Promise<PermissionStateValue>;
  values?: () => AsyncIterableIterator<FileSystemHandle>;
}

interface DirectoryPickerWindow extends Window {
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: 'read' | 'readwrite';
    startIn?: 'desktop' | 'documents' | 'downloads' | 'music' | 'pictures' | 'videos';
  }) => Promise<FileSystemDirectoryHandle>;
}

export function isFolderSyncSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as DirectoryPickerWindow).showDirectoryPicker === 'function'
  );
}

function mergeArrayUnique(a: string[], b: string[]): string[] {
  return Array.from(new Set([...a, ...b]));
}

export function mergeFolderPair(
  local: Folder,
  remote: Folder,
  remotePayloadIsNewer = false,
): Folder {
  const localUpdated = local.updatedAt ?? 0;
  const remoteUpdated = remote.updatedAt ?? 0;
  const primary =
    remoteUpdated > localUpdated
      ? remote
      : localUpdated > remoteUpdated
        ? local
        : remotePayloadIsNewer
          ? remote
          : local;
  const maxLastUsed = Math.max(local.lastUsedAt ?? 0, remote.lastUsedAt ?? 0);
  const maxUpdated = Math.max(localUpdated, remoteUpdated);
  return {
    ...primary,
    ...(maxLastUsed > 0 ? { lastUsedAt: maxLastUsed } : {}),
    ...(maxUpdated > 0 ? { updatedAt: maxUpdated } : {}),
  };
}

export function mergeTagPair(
  local: Tag,
  remote: Tag,
  remotePayloadIsNewer = false,
): Tag {
  const localUpdated = local.updatedAt ?? 0;
  const remoteUpdated = remote.updatedAt ?? 0;
  const primary =
    remoteUpdated > localUpdated
      ? remote
      : localUpdated > remoteUpdated
        ? local
        : remotePayloadIsNewer
          ? remote
          : local;

  let mergedAutoFolderIds: string[] | undefined;
  if (remoteUpdated > localUpdated) {
    mergedAutoFolderIds = Array.isArray(remote.autoFolderIds)
      ? Array.from(new Set(remote.autoFolderIds))
      : undefined;
  } else if (localUpdated > remoteUpdated) {
    mergedAutoFolderIds = Array.isArray(local.autoFolderIds)
      ? Array.from(new Set(local.autoFolderIds))
      : undefined;
  } else if (
    Array.isArray(local.autoFolderIds) &&
    Array.isArray(remote.autoFolderIds)
  ) {
    mergedAutoFolderIds = mergeArrayUnique(
      local.autoFolderIds,
      remote.autoFolderIds,
    );
  } else if (Array.isArray(remote.autoFolderIds)) {
    mergedAutoFolderIds = Array.from(new Set(remote.autoFolderIds));
  } else if (Array.isArray(local.autoFolderIds)) {
    mergedAutoFolderIds = Array.from(new Set(local.autoFolderIds));
  }

  const maxLastUsed = Math.max(local.lastUsedAt ?? 0, remote.lastUsedAt ?? 0);
  const maxUpdated = Math.max(localUpdated, remoteUpdated);
  const result: Tag = {
    ...primary,
    ...(maxLastUsed > 0 ? { lastUsedAt: maxLastUsed } : {}),
    ...(maxUpdated > 0 ? { updatedAt: maxUpdated } : {}),
  };
  if (mergedAutoFolderIds !== undefined) {
    result.autoFolderIds = mergedAutoFolderIds;
  } else {
    delete result.autoFolderIds;
  }
  return result;
}

/**
 * 自動同期で取り込まれただけの未編集ブックマークかどうかを判定する。
 */
export function isPristineAutoSyncedBookmark(bm: AccountBookmark): boolean {
  const isPristineFields =
    bm.folderIds.length === 0 &&
    bm.tagIds.length === 0 &&
    bm.note.trim().length === 0 &&
    !bm.isReviewed &&
    bm.status === 'active' &&
    !bm.externalExports?.comiket;
  if (!isPristineFields) return false;
  return (
    bm.updatedAt === 0 ||
    Math.abs(bm.updatedAt - bm.bookmarkedAt) <= 60_000
  );
}

/**
 * 2つの AccountBookmark をマージする。
 * - 未編集の自動同期レコードが編集済みレコードを上書きするのを防ぐ
 * - 双方編集済みの場合は新しい updatedAt の isReviewed / status を優先する
 */
export function mergeAccountBookmarkPair(
  local: AccountBookmark,
  incoming: AccountBookmark,
  options: { unionOrgOnConflict?: boolean } = {},
): AccountBookmark {
  const localPristine = isPristineAutoSyncedBookmark(local);
  const incomingPristine = isPristineAutoSyncedBookmark(incoming);
  const mergedBookmarkedAt = Math.max(local.bookmarkedAt, incoming.bookmarkedAt);

  if (localPristine && !incomingPristine) {
    return {
      ...incoming,
      bookmarkedAt: mergedBookmarkedAt,
      sortIndex: incoming.sortIndex ?? local.sortIndex,
    };
  }
  if (!localPristine && incomingPristine) {
    return {
      ...local,
      bookmarkedAt: mergedBookmarkedAt,
      sortIndex: local.sortIndex ?? incoming.sortIndex,
    };
  }

  if (incoming.updatedAt > local.updatedAt) {
    if (!options.unionOrgOnConflict) {
      return {
        ...incoming,
        bookmarkedAt: mergedBookmarkedAt,
        sortIndex: incoming.sortIndex ?? local.sortIndex,
      };
    }
    return {
      ...incoming,
      bookmarkedAt: mergedBookmarkedAt,
      sortIndex: incoming.sortIndex ?? local.sortIndex,
      folderIds: mergeArrayUnique(local.folderIds, incoming.folderIds),
      tagIds: mergeArrayUnique(local.tagIds, incoming.tagIds),
      note: incoming.note.trim() ? incoming.note : local.note,
    };
  }

  if (local.updatedAt > incoming.updatedAt) {
    if (!options.unionOrgOnConflict) {
      return {
        ...local,
        bookmarkedAt: mergedBookmarkedAt,
        sortIndex: local.sortIndex ?? incoming.sortIndex,
      };
    }
    return {
      ...local,
      bookmarkedAt: mergedBookmarkedAt,
      sortIndex: local.sortIndex ?? incoming.sortIndex,
      folderIds: mergeArrayUnique(local.folderIds, incoming.folderIds),
      tagIds: mergeArrayUnique(local.tagIds, incoming.tagIds),
      note: local.note.trim() ? local.note : incoming.note,
    };
  }

  return {
    ...local,
    bookmarkedAt: mergedBookmarkedAt,
    sortIndex: local.sortIndex ?? incoming.sortIndex,
    folderIds: mergeArrayUnique(local.folderIds, incoming.folderIds),
    tagIds: mergeArrayUnique(local.tagIds, incoming.tagIds),
    note: incoming.note.length > local.note.length ? incoming.note : local.note,
    isReviewed: local.isReviewed || incoming.isReviewed,
    status: local.status === 'active' ? incoming.status : local.status,
  };
}

export function mergeFolderSyncPayloads(
  local: FolderSyncPayload,
  remote: FolderSyncPayload,
): FolderSyncPayload {
  const remoteIsNewer = remote.exportedAt > local.exportedAt;

  // 0. tombstones (merge by key keeping latest deletedAt)
  const tombstoneMap = new Map<string, SyncTombstone>();
  for (const t of [...(local.tombstones ?? []), ...(remote.tombstones ?? [])]) {
    const prev = tombstoneMap.get(t.key);
    if (!prev || t.deletedAt > prev.deletedAt) {
      tombstoneMap.set(t.key, t);
    }
  }

  // 1. accounts (prefer newer lastSyncedAt, keep non-empty strings)
  const accountMap = new Map<string, Account>();
  for (const acc of local.accounts) {
    accountMap.set(acc.id, { ...acc });
  }
  for (const acc of remote.accounts) {
    const prev = accountMap.get(acc.id);
    if (!prev) {
      accountMap.set(acc.id, { ...acc });
      continue;
    }
    const pickRemote = acc.lastSyncedAt >= prev.lastSyncedAt;
    const primary = pickRemote ? acc : prev;
    const secondary = pickRemote ? prev : acc;
    accountMap.set(acc.id, {
      id: primary.id,
      handle: primary.handle || secondary.handle,
      name: primary.name || secondary.name,
      avatarUrl: primary.avatarUrl || secondary.avatarUrl,
      lastSyncedAt: Math.max(prev.lastSyncedAt, acc.lastSyncedAt),
    });
  }

  // 2. tweets (非破壊マージで古い方の欠損情報を保護しつつ新しい fetchedAt を優先)
  const tweetMap = new Map<string, TweetEntity>();
  for (const tw of local.tweets) {
    tweetMap.set(tw.id, tw);
  }
  for (const tw of remote.tweets) {
    const prev = tweetMap.get(tw.id);
    if (!prev) {
      tweetMap.set(tw.id, tw);
    } else if ((tw.fetchedAt || 0) >= (prev.fetchedAt || 0)) {
      tweetMap.set(tw.id, mergeTweetEntity(prev, tw));
    } else {
      tweetMap.set(tw.id, mergeTweetEntity(tw, prev));
    }
  }

  // 3. folders / tags / smartFolders (merge per-item by updatedAt, fallback to payload exportedAt, then apply tombstones)
  const folderMap = new Map<string, Folder>();
  for (const f of local.folders) folderMap.set(f.id, f);
  for (const f of remote.folders) {
    const prev = folderMap.get(f.id);
    folderMap.set(f.id, prev ? mergeFolderPair(prev, f, remoteIsNewer) : f);
  }
  const deletedFolderIds = new Set<string>();
  for (const [fid, f] of folderMap.entries()) {
    const t = tombstoneMap.get(makeEntityTombstoneKey('folder', fid));
    if (t && t.deletedAt >= f.createdAt) {
      folderMap.delete(fid);
      deletedFolderIds.add(fid);
    }
  }

  const tagMap = new Map<string, Tag>();
  for (const t of local.tags) tagMap.set(t.id, t);
  for (const t of remote.tags) {
    const prev = tagMap.get(t.id);
    tagMap.set(t.id, prev ? mergeTagPair(prev, t, remoteIsNewer) : t);
  }
  const deletedTagIds = new Set<string>();
  for (const [tid, tag] of tagMap.entries()) {
    const t = tombstoneMap.get(makeEntityTombstoneKey('tag', tid));
    if (t && t.deletedAt >= tag.createdAt) {
      tagMap.delete(tid);
      deletedTagIds.add(tid);
    }
  }
  if (deletedFolderIds.size > 0) {
    for (const [tid, tag] of tagMap.entries()) {
      if (tag.autoFolderIds?.some((fid) => deletedFolderIds.has(fid))) {
        tagMap.set(tid, {
          ...tag,
          autoFolderIds: tag.autoFolderIds.filter(
            (fid) => !deletedFolderIds.has(fid),
          ),
        });
      }
    }
  }

  const smartMap = new Map<string, SmartFolder>();
  for (const sf of local.smartFolders) smartMap.set(sf.id, sf);
  for (const sf of remote.smartFolders) {
    if (!smartMap.has(sf.id) || remoteIsNewer) {
      smartMap.set(sf.id, sf);
    }
  }
  for (const [sfId, sf] of smartMap.entries()) {
    const t = tombstoneMap.get(makeEntityTombstoneKey('smartFolder', sfId));
    const sfTs = sf.updatedAt ?? sf.createdAt ?? 0;
    if (t && t.deletedAt >= sfTs) {
      smartMap.delete(sfId);
    }
  }

  // 4. accountBookmarks (protect pristine auto-synced items, respect newer updatedAt, and apply tombstones)
  const bmMap = new Map<string, AccountBookmark>();
  for (const bm of local.accountBookmarks) {
    bmMap.set(`${bm.accountId}::${bm.tweetId}`, bm);
  }
  for (const bm of remote.accountBookmarks) {
    const key = `${bm.accountId}::${bm.tweetId}`;
    const prev = bmMap.get(key);
    if (!prev) {
      bmMap.set(key, bm);
      continue;
    }
    bmMap.set(key, mergeAccountBookmarkPair(prev, bm, { unionOrgOnConflict: false }));
  }

  for (const [mapKey, bm] of bmMap.entries()) {
    const tKey = makeBookmarkTombstoneKey(bm.accountId, bm.tweetId);
    const t = tombstoneMap.get(tKey);
    const aliveTs = Math.max(bm.updatedAt, bm.bookmarkedAt);
    if (t) {
      if (t.deletedAt >= aliveTs) {
        bmMap.delete(mapKey);
        continue;
      }
      tombstoneMap.delete(tKey);
    }
    if (deletedFolderIds.size > 0 || deletedTagIds.size > 0) {
      bmMap.set(mapKey, {
        ...bm,
        folderIds: bm.folderIds.filter((fid) => !deletedFolderIds.has(fid)),
        tagIds: bm.tagIds.filter((tid) => !deletedTagIds.has(tid)),
      });
    }
  }

  // 5. mediaVaultMeta
  const hasVaultMeta =
    (local.mediaVaultMeta && local.mediaVaultMeta.length > 0) ||
    (remote.mediaVaultMeta && remote.mediaVaultMeta.length > 0);
  let mergedVaultMeta: MediaVaultMeta[] | undefined;
  if (hasVaultMeta) {
    const vaultMap = new Map<string, MediaVaultMeta>();
    for (const m of local.mediaVaultMeta ?? []) vaultMap.set(m.key, m);
    for (const m of remote.mediaVaultMeta ?? []) {
      const prev = vaultMap.get(m.key);
      if (!prev || m.savedAt >= prev.savedAt) {
        vaultMap.set(m.key, m);
      }
    }
    mergedVaultMeta = Array.from(vaultMap.values());
  }

  // 6. settings (pick newer settingsUpdatedAt; fallback to exportedAt)
  let mergedSettings: SyncableAppSettings | undefined;
  let mergedSettingsUpdatedAt: number | undefined;
  if (local.settings || remote.settings) {
    const localTs = local.settingsUpdatedAt ?? (local.settings ? local.exportedAt : 0);
    const remoteTs = remote.settingsUpdatedAt ?? (remote.settings ? remote.exportedAt : 0);
    if (local.settings && remote.settings) {
      mergedSettings =
        remoteTs >= localTs
          ? mergeSyncableSettings(local.settings, remote.settings, 'merge')
          : mergeSyncableSettings(remote.settings, local.settings, 'merge');
      mergedSettingsUpdatedAt = Math.max(localTs, remoteTs);
    } else if (remote.settings) {
      mergedSettings = remote.settings;
      mergedSettingsUpdatedAt = remoteTs;
    } else {
      mergedSettings = local.settings;
      mergedSettingsUpdatedAt = localTs;
    }
  }

  return {
    version: 1,
    exportedAt: Math.max(local.exportedAt, remote.exportedAt, Date.now()),
    accounts: Array.from(accountMap.values()),
    tweets: Array.from(tweetMap.values()),
    accountBookmarks: Array.from(bmMap.values()),
    folders: Array.from(folderMap.values()),
    tags: Array.from(tagMap.values()),
    smartFolders: Array.from(smartMap.values()),
    ...(mergedVaultMeta ? { mediaVaultMeta: mergedVaultMeta } : {}),
    ...(tombstoneMap.size > 0
      ? { tombstones: Array.from(tombstoneMap.values()) }
      : {}),
    ...(mergedSettings ? { settings: mergedSettings } : {}),
    ...(mergedSettingsUpdatedAt !== undefined
      ? { settingsUpdatedAt: mergedSettingsUpdatedAt }
      : {}),
  };
}

export async function getSavedSyncFolderHandle(): Promise<SyncStateRecord | null> {
  const rec = await db.syncState.get(SYNC_HANDLE_KEY);
  return rec ?? null;
}

export async function saveSyncFolderHandle(
  handle: FileSystemDirectoryHandle,
): Promise<SyncStateRecord> {
  const rec: SyncStateRecord = {
    key: SYNC_HANDLE_KEY,
    handle,
    folderName: handle.name,
    updatedAt: Date.now(),
  };
  await db.syncState.put(rec);
  return rec;
}

export async function clearSavedSyncFolderHandle(): Promise<void> {
  await db.syncState.delete(SYNC_HANDLE_KEY);
  const current = await getAppSettings();
  await saveAppSettings({
    folderSync: {
      ...current.folderSync,
      enabled: false,
      folderName: '',
    },
  });
}

export async function pickSyncFolder(): Promise<SyncStateRecord> {
  if (!isFolderSyncSupported()) {
    throw new Error(
      'このブラウザはローカルフォルダ選択 API（showDirectoryPicker）に対応していないか無効になっています',
    );
  }
  const picker = (window as DirectoryPickerWindow).showDirectoryPicker!;
  let handle: FileSystemDirectoryHandle;
  try {
    handle = await picker({
      id: 'markvault-sync',
      mode: 'readwrite',
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw err;
    }
    try {
      handle = await picker({ mode: 'readwrite' });
    } catch (err2) {
      if (err2 instanceof Error && err2.name === 'AbortError') {
        throw err2;
      }
      try {
        handle = await picker();
      } catch (err3) {
        if (err3 instanceof Error && err3.name === 'AbortError') {
          throw err3;
        }
        const detail = err3 instanceof Error ? err3.message : String(err3);
        throw new Error(`フォルダ選択を開けませんでした (${detail})`);
      }
    }
  }
  const saved = await saveSyncFolderHandle(handle);
  const current = await getAppSettings();
  await saveAppSettings({
    folderSync: {
      ...current.folderSync,
      enabled: true,
      folderName: handle.name,
    },
  });
  return saved;
}

export async function querySyncFolderPermission(
  handle: FileSystemDirectoryHandle,
): Promise<PermissionStateValue> {
  const h = handle as PermissionCapableHandle;
  if (typeof h.queryPermission === 'function') {
    return await h.queryPermission({ mode: 'readwrite' });
  }
  return 'granted';
}

export async function ensureSyncFolderPermission(
  handle: FileSystemDirectoryHandle,
  interactive: boolean,
): Promise<boolean> {
  const current = await querySyncFolderPermission(handle);
  if (current === 'granted') return true;
  if (!interactive) return false;
  const h = handle as PermissionCapableHandle;
  if (typeof h.requestPermission === 'function') {
    const res = await h.requestPermission({ mode: 'readwrite' });
    return res === 'granted';
  }
  return false;
}

function resolveVaultFileName(opfsPath: string): string {
  const normalized = opfsPath.replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? normalized;
}

async function readRemotePayload(
  dir: FileSystemDirectoryHandle,
): Promise<FolderSyncPayload | null> {
  try {
    const fileHandle = await dir.getFileHandle(SYNC_FILENAME, { create: false });
    const file = await fileHandle.getFile();
    const text = await file.text();
    if (!text.trim()) return null;
    const parsed = JSON.parse(text) as Partial<FolderSyncPayload>;
    if (parsed.version !== 1 || !Array.isArray(parsed.accountBookmarks)) {
      return null;
    }
    return {
      version: 1,
      exportedAt: typeof parsed.exportedAt === 'number' ? parsed.exportedAt : 0,
      accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
      tweets: Array.isArray(parsed.tweets) ? parsed.tweets : [],
      accountBookmarks: parsed.accountBookmarks,
      folders: Array.isArray(parsed.folders) ? parsed.folders : [],
      tags: Array.isArray(parsed.tags)
        ? parsed.tags.map((t) =>
            Array.isArray(t?.autoFolderIds)
              ? {
                  ...t,
                  autoFolderIds: Array.from(
                    new Set(t.autoFolderIds.map(String)),
                  ),
                }
              : t,
          )
        : [],
      smartFolders: Array.isArray(parsed.smartFolders)
        ? parsed.smartFolders
        : [],
      mediaVaultMeta: Array.isArray(parsed.mediaVaultMeta)
        ? parsed.mediaVaultMeta
        : undefined,
      tombstones: Array.isArray(parsed.tombstones)
        ? parsed.tombstones.filter(
            (t): t is SyncTombstone =>
              Boolean(
                t &&
                  typeof t === 'object' &&
                  typeof t.key === 'string' &&
                  typeof t.kind === 'string' &&
                  typeof t.entityKey === 'string' &&
                  typeof t.deletedAt === 'number',
              ),
          )
        : undefined,
      settings:
        parsed.settings && typeof parsed.settings === 'object'
          ? parsed.settings
          : undefined,
      settingsUpdatedAt:
        typeof parsed.settingsUpdatedAt === 'number' &&
        Number.isFinite(parsed.settingsUpdatedAt)
          ? parsed.settingsUpdatedAt
          : undefined,
    };
  } catch {
    return null;
  }
}

async function writeRemotePayload(
  dir: FileSystemDirectoryHandle,
  payload: FolderSyncPayload,
): Promise<void> {
  const fileHandle = await dir.getFileHandle(SYNC_FILENAME, { create: true });
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(JSON.stringify(payload, null, 2));
  } finally {
    await writable.close();
  }
}

async function syncVaultFilesBidirectional(
  dir: FileSystemDirectoryHandle,
  metas: MediaVaultMeta[],
): Promise<number> {
  let syncedCount = 0;
  const vaultDir = await dir.getDirectoryHandle(VAULT_SUBDIR, { create: true });

  // Build map of existing files in sync folder's vault/
  const remoteFiles = new Map<string, FileSystemFileHandle>();
  const iterableDir = vaultDir as PermissionCapableHandle;
  if (typeof iterableDir.values === 'function') {
    for await (const entry of iterableDir.values()) {
      if (entry.kind === 'file') {
        remoteFiles.set(entry.name, entry as FileSystemFileHandle);
      }
    }
  }

  for (const meta of metas) {
    const fileName = resolveVaultFileName(meta.opfsPath);
    if (!fileName) continue;

    const localFile = await readVaultFile(meta.opfsPath);
    const remoteHandle = remoteFiles.get(fileName);

    if (localFile && !remoteHandle) {
      const targetHandle = await vaultDir.getFileHandle(fileName, {
        create: true,
      });
      const writable = await targetHandle.createWritable();
      try {
        await writable.write(localFile);
        syncedCount += 1;
      } finally {
        await writable.close();
      }
    } else if (!localFile && remoteHandle) {
      const remoteFile = await remoteHandle.getFile();
      if (remoteFile.size > 0) {
        await writeVaultFile(meta.opfsPath, remoteFile);
        syncedCount += 1;
      }
    }
  }

  return syncedCount;
}

async function syncThumbnailCacheBidirectional(
  dir: FileSystemDirectoryHandle,
  referencedThumbOwnerIds: Set<string>,
): Promise<number> {
  let syncedCount = 0;
  const thumbsDir = await dir.getDirectoryHandle(THUMBNAILS_SUBDIR, {
    create: true,
  });

  const remoteFiles = new Map<string, FileSystemFileHandle>();
  const iterableDir = thumbsDir as PermissionCapableHandle;
  if (typeof iterableDir.values === 'function') {
    for await (const entry of iterableDir.values()) {
      if (entry.kind === 'file') {
        remoteFiles.set(entry.name, entry as FileSystemFileHandle);
      }
    }
  }

  const localThumbs = await db.thumbnailCache.toArray();
  const localKeys = new Set<string>();

  for (const rec of localThumbs) {
    localKeys.add(rec.key);
    if (!referencedThumbOwnerIds.has(rec.tweetId) || rec.blob.size === 0) {
      continue;
    }
    const fileName = `${rec.key}.webp`;
    if (remoteFiles.has(fileName)) continue;

    const targetHandle = await thumbsDir.getFileHandle(fileName, {
      create: true,
    });
    const writable = await targetHandle.createWritable();
    try {
      await writable.write(rec.blob);
      syncedCount += 1;
    } finally {
      await writable.close();
    }
  }

  for (const [fileName, remoteHandle] of remoteFiles.entries()) {
    const match = fileName.match(/^(.+)_(\d+)\.webp$/i);
    if (!match) continue;
    const tweetId = match[1];
    const mediaIndex = Number(match[2]);
    if (!Number.isInteger(mediaIndex) || mediaIndex < 0) continue;
    const key = `${tweetId}_${mediaIndex}`;
    if (localKeys.has(key) || !referencedThumbOwnerIds.has(tweetId)) continue;

    const remoteFile = await remoteHandle.getFile();
    if (remoteFile.size > 0) {
      await db.thumbnailCache.put({
        key,
        tweetId,
        mediaIndex,
        blob: remoteFile,
        sizeBytes: remoteFile.size,
        cachedAt: remoteFile.lastModified || Date.now(),
      });
      localKeys.add(key);
      syncedCount += 1;
    }
  }

  return syncedCount;
}

export async function syncWithSavedFolder(options: {
  includeVaultMedia: boolean;
  interactive: boolean;
}): Promise<FolderSyncResult> {
  if (!isFolderSyncSupported()) {
    return {
      ok: false,
      reason: 'unsupported',
      error: 'このブラウザはローカルフォルダ同期に対応していません',
    };
  }

  const record = await getSavedSyncFolderHandle();
  if (!record) {
    return {
      ok: false,
      reason: 'no_folder',
      error: '同期先フォルダが未設定です',
    };
  }

  try {
    const granted = await ensureSyncFolderPermission(
      record.handle,
      options.interactive,
    );
    if (!granted) {
      return {
        ok: false,
        reason: 'permission_denied',
        error: '同期先フォルダへのアクセス許可が必要です',
      };
    }

    const [
      accounts,
      tweets,
      accountBookmarks,
      folders,
      tags,
      smartFolders,
      mediaVaultMeta,
      tombstones,
      currentSettings,
      settingsUpdatedAt,
    ] = await Promise.all([
      db.accounts.toArray(),
      db.tweets.toArray(),
      db.accountBookmarks.toArray(),
      db.folders.toArray(),
      db.tags.toArray(),
      db.smartFolders.toArray(),
      options.includeVaultMedia ? db.mediaVaultMeta.toArray() : Promise.resolve([]),
      db.syncTombstones.toArray(),
      getAppSettings(),
      getSettingsUpdatedAt(),
    ]);

    const localPayload: FolderSyncPayload = {
      version: 1,
      exportedAt: Date.now(),
      accounts,
      tweets,
      accountBookmarks,
      folders,
      tags,
      smartFolders,
      ...(options.includeVaultMedia ? { mediaVaultMeta } : {}),
      ...(tombstones.length > 0 ? { tombstones } : {}),
      settings: extractSyncableSettings(currentSettings),
      settingsUpdatedAt,
    };

    const remotePayload = await readRemotePayload(record.handle);
    const merged = remotePayload
      ? mergeFolderSyncPayloads(localPayload, remotePayload)
      : localPayload;

    const survivingBookmarkKeys = new Set(
      merged.accountBookmarks.map((b) => `${b.accountId}::${b.tweetId}`),
    );
    const survivingFolderIds = new Set(merged.folders.map((f) => f.id));
    const survivingTagIds = new Set(merged.tags.map((t) => t.id));
    const survivingSmartIds = new Set(merged.smartFolders.map((s) => s.id));

    const bookmarkKeysToDelete: Array<[string, string]> = [];
    const folderIdsToDelete: string[] = [];
    const tagIdsToDelete: string[] = [];
    const smartIdsToDelete: string[] = [];

    for (const t of merged.tombstones ?? []) {
      if (t.kind === 'bookmark' && !survivingBookmarkKeys.has(t.entityKey)) {
        const sepIdx = t.entityKey.indexOf('::');
        if (sepIdx > 0) {
          bookmarkKeysToDelete.push([
            t.entityKey.slice(0, sepIdx),
            t.entityKey.slice(sepIdx + 2),
          ]);
        }
      } else if (t.kind === 'folder' && !survivingFolderIds.has(t.entityKey)) {
        folderIdsToDelete.push(t.entityKey);
      } else if (t.kind === 'tag' && !survivingTagIds.has(t.entityKey)) {
        tagIdsToDelete.push(t.entityKey);
      } else if (
        t.kind === 'smartFolder' &&
        !survivingSmartIds.has(t.entityKey)
      ) {
        smartIdsToDelete.push(t.entityKey);
      }
    }

    await db.transaction(
      'rw',
      [
        db.accounts,
        db.tweets,
        db.accountBookmarks,
        db.folders,
        db.tags,
        db.smartFolders,
        db.mediaVaultMeta,
        db.syncTombstones,
      ],
      async () => {
        if (merged.accounts.length > 0) {
          await db.accounts.bulkPut(merged.accounts);
        }
        if (merged.tweets.length > 0) {
          await db.tweets.bulkPut(merged.tweets);
        }
        if (merged.accountBookmarks.length > 0) {
          await db.accountBookmarks.bulkPut(merged.accountBookmarks);
        }
        if (merged.folders.length > 0) {
          await db.folders.bulkPut(merged.folders);
        }
        if (merged.tags.length > 0) {
          await db.tags.bulkPut(merged.tags);
        }
        if (merged.smartFolders.length > 0) {
          await db.smartFolders.bulkPut(merged.smartFolders);
        }
        if (merged.mediaVaultMeta && merged.mediaVaultMeta.length > 0) {
          await db.mediaVaultMeta.bulkPut(merged.mediaVaultMeta);
        }

        if (bookmarkKeysToDelete.length > 0) {
          await db.accountBookmarks.bulkDelete(bookmarkKeysToDelete);
        }
        if (folderIdsToDelete.length > 0) {
          await db.folders.bulkDelete(folderIdsToDelete);
        }
        if (tagIdsToDelete.length > 0) {
          await db.tags.bulkDelete(tagIdsToDelete);
        }
        if (smartIdsToDelete.length > 0) {
          await db.smartFolders.bulkDelete(smartIdsToDelete);
        }

        await db.syncTombstones.clear();
        if (merged.tombstones && merged.tombstones.length > 0) {
          await db.syncTombstones.bulkPut(merged.tombstones);
        }
      },
    );

    let vaultFilesSynced = 0;
    if (
      options.includeVaultMedia &&
      merged.mediaVaultMeta &&
      merged.mediaVaultMeta.length > 0
    ) {
      vaultFilesSynced = await syncVaultFilesBidirectional(
        record.handle,
        merged.mediaVaultMeta,
      );
    }

    try {
      const referencedThumbOwnerIds = new Set(
        merged.accountBookmarks.map((b) => b.tweetId),
      );
      for (const tw of merged.tweets) {
        if (referencedThumbOwnerIds.has(tw.id) && tw.quotedPost?.id) {
          referencedThumbOwnerIds.add(tw.quotedPost.id);
        }
      }
      await syncThumbnailCacheBidirectional(
        record.handle,
        referencedThumbOwnerIds,
      );
    } catch {
      // ignore thumbnail sync failures so metadata/vault sync succeeds
    }

    if (merged.settings) {
      await applySyncedSettings(merged.settings, { mode: 'merge' });
      if (typeof merged.settingsUpdatedAt === 'number') {
        await setSettingsUpdatedAt(merged.settingsUpdatedAt);
      }
    }

    await writeRemotePayload(record.handle, merged);

    const syncedAt = Date.now();
    const latestSettings = await getAppSettings();
    await saveAppSettings({
      folderSync: {
        ...latestSettings.folderSync,
        enabled: true,
        folderName: record.handle.name,
        lastSyncedAt: syncedAt,
      },
    });

    return {
      ok: true,
      folderName: record.handle.name,
      bookmarkCount: merged.accountBookmarks.length,
      folderCount: merged.folders.length,
      tagCount: merged.tags.length,
      vaultFilesSynced,
      syncedAt,
    };
  } catch (err) {
    return {
      ok: false,
      reason: 'error',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
