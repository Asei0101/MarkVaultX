import { maybeAutoSendComiketForFolders } from '../background/comiketBridge';
import {
  maybeAutoVaultForFolders,
  removeTweetMediaFromVault,
  type VaultIODeps,
} from '../background/mediaDownloader';
import {
  db,
  makeBookmarkTombstoneKey,
  makeEntityTombstoneKey,
  type MarkVaultDB,
} from './dexie';
import {
  SHARED_ACCOUNT_ID,
  type AccountBookmark,
  type Folder,
  type ReviewedScope,
  type SmartFolder,
  type Tag,
} from '../types';

export function isSharedAccount(accountId?: string | null): boolean {
  return !accountId || accountId === SHARED_ACCOUNT_ID;
}

export function matchesAccountScope(
  entityAccountId: string,
  resolvedAccountId: string | null,
): boolean {
  return (
    isSharedAccount(entityAccountId) ||
    resolvedAccountId === null ||
    entityAccountId === resolvedAccountId
  );
}

export function canAssignToAccount(
  entityAccountId: string,
  bookmarkAccountId: string,
): boolean {
  return (
    isSharedAccount(entityAccountId) || entityAccountId === bookmarkAccountId
  );
}

export function canLinkTagToFolder(
  tagAccountId: string,
  folderAccountId: string,
): boolean {
  return isSharedAccount(tagAccountId)
    ? isSharedAccount(folderAccountId)
    : canAssignToAccount(folderAccountId, tagAccountId);
}

export const PRESET_COLORS = [
  '#3B82F6',
  '#10B981',
  '#F59E0B',
  '#EF4444',
  '#8B5CF6',
  '#EC4899',
  '#06B6D4',
  '#84CC16',
] as const;

export interface OrganizationHookOptions {
  database?: MarkVaultDB;
  markReviewed?: boolean;
  reviewedScope?: ReviewedScope;
  onAutoVault?: (folderIds: string[], tweetId: string) => Promise<boolean>;
  onAutoSendComiket?: (
    accountId: string,
    tweetId: string,
    folderIds: string[],
  ) => Promise<boolean>;
}

function uniqueIds(ids: string[]): string[] {
  return Array.from(new Set(ids.filter(Boolean)));
}

export function normalizeOrgKeywords(
  keywords: readonly string[] | undefined,
): string[] {
  if (!Array.isArray(keywords)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of keywords) {
    const cleaned = String(raw ?? '')
      .trim()
      .replace(/^#+/, '')
      .trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

export async function createFolder(
  params: {
    accountId?: string;
    name: string;
    color?: string;
    icon?: string;
    keywords?: string[];
    autoVaultMedia?: boolean;
    autoSendToComiket?: boolean;
  },
  database: MarkVaultDB = db,
): Promise<Folder> {
  const trimmedName = params.name.trim();
  if (!trimmedName) {
    throw new Error('フォルダ名を入力してください');
  }

  const targetAccountId = params.accountId || SHARED_ACCOUNT_ID;
  const allFolders = await database.folders.toArray();
  const scopedExisting = allFolders.filter((f) =>
    isSharedAccount(targetAccountId)
      ? isSharedAccount(f.accountId)
      : f.accountId === targetAccountId || isSharedAccount(f.accountId),
  );
  const maxOrder = allFolders.reduce(
    (max, f) => (f.order > max ? f.order : max),
    -1,
  );

  const now = Date.now();
  const normalizedKeywords = normalizeOrgKeywords(params.keywords);
  const folder: Folder = {
    id: crypto.randomUUID(),
    accountId: targetAccountId,
    name: trimmedName,
    color:
      params.color ?? PRESET_COLORS[scopedExisting.length % PRESET_COLORS.length],
    icon: params.icon,
    ...(normalizedKeywords.length > 0 ? { keywords: normalizedKeywords } : {}),
    autoVaultMedia: Boolean(params.autoVaultMedia),
    autoSendToComiket: Boolean(params.autoSendToComiket),
    order: maxOrder + 1,
    createdAt: now,
    updatedAt: now,
  };

  await database.folders.add(folder);
  return folder;
}

export async function updateFolder(
  folderId: string,
  changes: Partial<
    Pick<
      Folder,
      | 'accountId'
      | 'name'
      | 'color'
      | 'icon'
      | 'keywords'
      | 'autoVaultMedia'
      | 'autoSendToComiket'
      | 'order'
    >
  >,
  database: MarkVaultDB = db,
): Promise<void> {
  const normalized: Partial<Folder> = { ...changes, updatedAt: Date.now() };
  if (typeof normalized.name === 'string') {
    const trimmed = normalized.name.trim();
    if (!trimmed) {
      throw new Error('フォルダ名を入力してください');
    }
    normalized.name = trimmed;
  }
  if (Array.isArray(normalized.keywords)) {
    normalized.keywords = normalizeOrgKeywords(normalized.keywords);
  }
  await database.folders.update(folderId, normalized);
}

export async function reorderFolders(
  orderedIds: string[],
  database: MarkVaultDB = db,
): Promise<void> {
  if (orderedIds.length === 0) return;
  const now = Date.now();
  await database.transaction('rw', database.folders, async () => {
    for (let i = 0; i < orderedIds.length; i += 1) {
      await database.folders.update(orderedIds[i], { order: i, updatedAt: now });
    }
  });
}

export async function reorderTags(
  orderedIds: string[],
  database: MarkVaultDB = db,
): Promise<void> {
  if (orderedIds.length === 0) return;
  const now = Date.now();
  await database.transaction('rw', database.tags, async () => {
    for (let i = 0; i < orderedIds.length; i += 1) {
      await database.tags.update(orderedIds[i], { order: i, updatedAt: now });
    }
  });
}

export async function deleteFolder(
  folderId: string,
  database: MarkVaultDB = db,
): Promise<void> {
  await database.transaction(
    'rw',
    [
      database.folders,
      database.tags,
      database.accountBookmarks,
      database.syncTombstones,
    ],
    async () => {
      const now = Date.now();
      await database.folders.delete(folderId);
      await database.syncTombstones.put({
        key: makeEntityTombstoneKey('folder', folderId),
        kind: 'folder',
        entityKey: folderId,
        deletedAt: now,
      });
      const affected = await database.accountBookmarks
        .where('folderIds')
        .equals(folderId)
        .toArray();
      for (const bm of affected) {
        await database.accountBookmarks.update([bm.accountId, bm.tweetId], {
          folderIds: bm.folderIds.filter((id) => id !== folderId),
          updatedAt: now,
        });
      }
      const allTags = await database.tags.toArray();
      for (const tag of allTags) {
        if (tag.autoFolderIds?.includes(folderId)) {
          await database.tags.update(tag.id, {
            autoFolderIds: tag.autoFolderIds.filter((id) => id !== folderId),
            updatedAt: now,
          });
        }
      }
    },
  );
}

export async function createTag(
  params: {
    accountId?: string;
    name: string;
    color?: string;
    keywords?: string[];
    autoFolderIds?: string[];
  },
  database: MarkVaultDB = db,
): Promise<Tag> {
  const cleaned = params.name.trim().replace(/^#+/, '');
  if (!cleaned) {
    throw new Error('タグ名を入力してください');
  }

  const targetAccountId = params.accountId || SHARED_ACCOUNT_ID;
  const allTags = await database.tags.toArray();
  const duplicate = allTags.find(
    (t) =>
      t.name.toLowerCase() === cleaned.toLowerCase() &&
      (isSharedAccount(targetAccountId)
        ? isSharedAccount(t.accountId)
        : t.accountId === targetAccountId || isSharedAccount(t.accountId)),
  );
  if (duplicate) return duplicate;

  const normalizedAutoFolders = Array.isArray(params.autoFolderIds)
    ? uniqueIds(params.autoFolderIds)
    : [];

  const now = Date.now();
  const normalizedKeywords = normalizeOrgKeywords(params.keywords);
  const tag: Tag = {
    id: crypto.randomUUID(),
    accountId: targetAccountId,
    name: cleaned,
    color: params.color ?? PRESET_COLORS[allTags.length % PRESET_COLORS.length],
    ...(normalizedKeywords.length > 0 ? { keywords: normalizedKeywords } : {}),
    ...(normalizedAutoFolders.length > 0
      ? { autoFolderIds: normalizedAutoFolders }
      : {}),
    order: allTags.length,
    createdAt: now,
    updatedAt: now,
  };

  await database.tags.add(tag);
  return tag;
}

export async function updateTag(
  tagId: string,
  changes: Partial<
    Pick<Tag, 'accountId' | 'name' | 'color' | 'keywords' | 'autoFolderIds'>
  >,
  database: MarkVaultDB = db,
): Promise<void> {
  const normalized: Partial<Tag> = { ...changes, updatedAt: Date.now() };
  if (typeof normalized.name === 'string') {
    const cleaned = normalized.name.trim().replace(/^#+/, '');
    if (!cleaned) {
      throw new Error('タグ名を入力してください');
    }
    normalized.name = cleaned;
  }
  if (Array.isArray(normalized.keywords)) {
    normalized.keywords = normalizeOrgKeywords(normalized.keywords);
  }
  if (Array.isArray(normalized.autoFolderIds)) {
    normalized.autoFolderIds = uniqueIds(normalized.autoFolderIds);
  }
  await database.tags.update(tagId, normalized);
}

export async function toggleTagAutoFolderLink(
  tagId: string,
  folderId: string,
  database: MarkVaultDB = db,
): Promise<boolean> {
  const [tag, folder] = await Promise.all([
    database.tags.get(tagId),
    database.folders.get(folderId),
  ]);
  if (!tag || !folder) return false;

  const current = tag.autoFolderIds ?? [];
  if (current.includes(folderId)) {
    await updateTag(
      tagId,
      { autoFolderIds: current.filter((id) => id !== folderId) },
      database,
    );
    return false;
  }

  if (!canLinkTagToFolder(tag.accountId, folder.accountId)) {
    return false;
  }

  await updateTag(
    tagId,
    { autoFolderIds: [...current, folderId] },
    database,
  );
  return true;
}

export async function pruneIncompatibleTagFolderLinks(
  params: { tagId?: string; folderId?: string },
  database: MarkVaultDB = db,
): Promise<void> {
  if (params.tagId) {
    const [tag, allFolders] = await Promise.all([
      database.tags.get(params.tagId),
      database.folders.toArray(),
    ]);
    if (!tag || !tag.autoFolderIds || tag.autoFolderIds.length === 0) return;
    const folderMap = new Map(allFolders.map((f) => [f.id, f]));
    const validIds = tag.autoFolderIds.filter((fid) => {
      const f = folderMap.get(fid);
      return Boolean(f && canLinkTagToFolder(tag.accountId, f.accountId));
    });
    if (validIds.length !== tag.autoFolderIds.length) {
      await updateTag(tag.id, { autoFolderIds: validIds }, database);
    }
  }

  if (params.folderId) {
    const [folder, allTags] = await Promise.all([
      database.folders.get(params.folderId),
      database.tags.toArray(),
    ]);
    if (!folder) return;
    for (const tag of allTags) {
      if (
        tag.autoFolderIds?.includes(folder.id) &&
        !canLinkTagToFolder(tag.accountId, folder.accountId)
      ) {
        await updateTag(
          tag.id,
          {
            autoFolderIds: tag.autoFolderIds.filter((id) => id !== folder.id),
          },
          database,
        );
      }
    }
  }
}

async function collectUnappliedTagAutoFolderUpdates(
  params: { tagId?: string; folderId?: string },
  database: MarkVaultDB,
): Promise<{
  bookmarkCount: number;
  targetsByFolder: Map<string, Array<{ accountId: string; tweetId: string }>>;
}> {
  const targetsByFolder = new Map<
    string,
    Array<{ accountId: string; tweetId: string }>
  >();
  const updatedBookmarkKeys = new Set<string>();

  if (params.tagId) {
    const tag = await database.tags.get(params.tagId);
    const linkedFolderIds = uniqueIds(tag?.autoFolderIds ?? []);
    if (!tag || linkedFolderIds.length === 0) {
      return { bookmarkCount: 0, targetsByFolder };
    }
    const [linkedFolders, bookmarks] = await Promise.all([
      database.folders.bulkGet(linkedFolderIds),
      database.accountBookmarks.where('tagIds').equals(params.tagId).toArray(),
    ]);
    const folderById = new Map(
      linkedFolders
        .filter((f): f is Folder => Boolean(f))
        .map((f) => [f.id, f]),
    );
    for (const bm of bookmarks) {
      if (bm.status === 'trashed') continue;
      for (const fid of linkedFolderIds) {
        const folder = folderById.get(fid);
        if (!folder) continue;
        if (
          canAssignToAccount(folder.accountId, bm.accountId) &&
          !bm.folderIds.includes(fid)
        ) {
          const list = targetsByFolder.get(fid) ?? [];
          list.push({ accountId: bm.accountId, tweetId: bm.tweetId });
          targetsByFolder.set(fid, list);
          updatedBookmarkKeys.add(`${bm.accountId}::${bm.tweetId}`);
        }
      }
    }
  } else if (params.folderId) {
    const folder = await database.folders.get(params.folderId);
    if (!folder) {
      return { bookmarkCount: 0, targetsByFolder };
    }
    const allTags = await database.tags.toArray();
    const linkedTagIds = allTags
      .filter((t) => t.autoFolderIds?.includes(folder.id))
      .map((t) => t.id);
    if (linkedTagIds.length === 0) {
      return { bookmarkCount: 0, targetsByFolder };
    }
    const bookmarks = await database.accountBookmarks
      .where('tagIds')
      .anyOf(linkedTagIds)
      .toArray();
    const list: Array<{ accountId: string; tweetId: string }> = [];
    for (const bm of bookmarks) {
      if (bm.status === 'trashed') continue;
      const key = `${bm.accountId}::${bm.tweetId}`;
      if (updatedBookmarkKeys.has(key)) continue;
      if (
        canAssignToAccount(folder.accountId, bm.accountId) &&
        !bm.folderIds.includes(folder.id)
      ) {
        list.push({ accountId: bm.accountId, tweetId: bm.tweetId });
        updatedBookmarkKeys.add(key);
      }
    }
    if (list.length > 0) {
      targetsByFolder.set(folder.id, list);
    }
  }

  return { bookmarkCount: updatedBookmarkKeys.size, targetsByFolder };
}

export async function countUnappliedTagAutoFolderBookmarks(
  params: { tagId?: string; folderId?: string },
  database: MarkVaultDB = db,
): Promise<number> {
  const { bookmarkCount } = await collectUnappliedTagAutoFolderUpdates(
    params,
    database,
  );
  return bookmarkCount;
}

export async function applyTagAutoFoldersToExistingBookmarks(
  params: { tagId?: string; folderId?: string; reviewedScope?: ReviewedScope },
  database: MarkVaultDB = db,
): Promise<number> {
  const { bookmarkCount, targetsByFolder } =
    await collectUnappliedTagAutoFolderUpdates(params, database);
  for (const [folderId, targets] of targetsByFolder.entries()) {
    await addFoldersToBookmarks(targets, [folderId], {
      database,
      markReviewed: false,
      reviewedScope: params.reviewedScope,
    });
  }
  return bookmarkCount;
}

export async function deleteTag(
  tagId: string,
  database: MarkVaultDB = db,
): Promise<void> {
  await database.transaction(
    'rw',
    [database.tags, database.accountBookmarks, database.syncTombstones],
    async () => {
      const now = Date.now();
      await database.tags.delete(tagId);
      await database.syncTombstones.put({
        key: makeEntityTombstoneKey('tag', tagId),
        kind: 'tag',
        entityKey: tagId,
        deletedAt: now,
      });
      const affected = await database.accountBookmarks
        .where('tagIds')
        .equals(tagId)
        .toArray();
      for (const bm of affected) {
        await database.accountBookmarks.update([bm.accountId, bm.tweetId], {
          tagIds: bm.tagIds.filter((id) => id !== tagId),
          updatedAt: now,
        });
      }
    },
  );
}

export async function triggerAutoVaultForFolders(
  tweetId: string,
  folderIds: string[],
  opts: Pick<OrganizationHookOptions, 'database' | 'onAutoVault'> = {},
): Promise<boolean> {
  const uniqueFolderIds = uniqueIds(folderIds);
  if (uniqueFolderIds.length === 0) return false;

  if (opts.onAutoVault) {
    return opts.onAutoVault(uniqueFolderIds, tweetId);
  }

  const database = opts.database ?? db;

  if (
    !opts.database &&
    typeof chrome !== 'undefined' &&
    chrome.runtime?.id &&
    chrome.runtime.sendMessage
  ) {
    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'AUTO_VAULT_FOLDERS',
        tweetId,
        folderIds: uniqueFolderIds,
      })) as { ok?: boolean; triggered?: boolean } | undefined;
      if (response?.ok) {
        return Boolean(response.triggered);
      }
    } catch {
      // Service Worker 応答不可時は直接実行にフォールバック
    }
  }

  return maybeAutoVaultForFolders(uniqueFolderIds, tweetId, { database });
}

export async function triggerAutoSendComiketForFolders(
  accountId: string,
  tweetId: string,
  folderIds: string[],
  opts: Pick<OrganizationHookOptions, 'database' | 'onAutoSendComiket'> = {},
): Promise<boolean> {
  const uniqueFolderIds = uniqueIds(folderIds);
  if (uniqueFolderIds.length === 0) return false;

  if (opts.onAutoSendComiket) {
    return opts.onAutoSendComiket(accountId, tweetId, uniqueFolderIds);
  }

  const database = opts.database ?? db;

  if (
    !opts.database &&
    typeof chrome !== 'undefined' &&
    chrome.runtime?.id &&
    chrome.runtime.sendMessage
  ) {
    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'AUTO_SEND_COMIKET_FOLDERS',
        accountId,
        tweetId,
        folderIds: uniqueFolderIds,
      })) as { ok?: boolean; triggered?: boolean } | undefined;
      if (response?.ok) {
        return Boolean(response.triggered);
      }
    } catch {
      // Service Worker 応答不可時は直接実行にフォールバック
    }
  }

  const res = await maybeAutoSendComiketForFolders(
    accountId,
    tweetId,
    uniqueFolderIds,
    { database },
  );
  return res.triggered;
}

async function touchFoldersLastUsed(
  database: MarkVaultDB,
  folderIds: string[],
  now: number,
): Promise<void> {
  const ids = uniqueIds(folderIds);
  if (ids.length === 0) return;
  await database.folders.where('id').anyOf(ids).modify({ lastUsedAt: now });
}

async function touchTagsLastUsed(
  database: MarkVaultDB,
  tagIds: string[],
  now: number,
): Promise<void> {
  const ids = uniqueIds(tagIds);
  if (ids.length === 0) return;
  await database.tags.where('id').anyOf(ids).modify({ lastUsedAt: now });
}

async function syncSharedReviewedForTweetIds(
  database: MarkVaultDB,
  tweetIds: string[],
  isReviewed: boolean,
  now: number,
): Promise<void> {
  const uniqueTweetIds = uniqueIds(tweetIds);
  if (uniqueTweetIds.length === 0) return;
  await database.accountBookmarks
    .where('tweetId')
    .anyOf(uniqueTweetIds)
    .modify({ isReviewed, updatedAt: now });
}

export async function setBookmarkFolders(
  accountId: string,
  tweetId: string,
  folderIds: string[],
  opts: OrganizationHookOptions = {},
): Promise<void> {
  const database = opts.database ?? db;
  const nextFolderIds = uniqueIds(folderIds);
  const existing = await database.accountBookmarks.get([accountId, tweetId]);
  if (!existing) return;

  const prevSet = new Set(existing.folderIds);
  const addedFolderIds = nextFolderIds.filter((id) => !prevSet.has(id));
  const now = Date.now();

  const changes: Partial<AccountBookmark> = {
    folderIds: nextFolderIds,
    updatedAt: now,
  };
  if (opts.markReviewed) {
    changes.isReviewed = true;
  }

  await database.accountBookmarks.update([accountId, tweetId], changes);
  if (opts.markReviewed && opts.reviewedScope === 'shared') {
    await syncSharedReviewedForTweetIds(database, [tweetId], true, now);
  }

  if (addedFolderIds.length > 0) {
    await touchFoldersLastUsed(database, addedFolderIds, now);
    void triggerAutoVaultForFolders(tweetId, addedFolderIds, opts);
    void triggerAutoSendComiketForFolders(
      accountId,
      tweetId,
      addedFolderIds,
      opts,
    );
  }
}

export async function toggleBookmarkFolder(
  accountId: string,
  tweetId: string,
  folderId: string,
  opts: OrganizationHookOptions = {},
): Promise<boolean> {
  const database = opts.database ?? db;
  const existing = await database.accountBookmarks.get([accountId, tweetId]);
  if (!existing) return false;

  const exists = existing.folderIds.includes(folderId);
  const nextFolderIds = exists
    ? existing.folderIds.filter((id) => id !== folderId)
    : [...existing.folderIds, folderId];
  const now = Date.now();

  const changes: Partial<AccountBookmark> = {
    folderIds: nextFolderIds,
    updatedAt: now,
  };
  if (opts.markReviewed) {
    changes.isReviewed = true;
  }

  await database.accountBookmarks.update([accountId, tweetId], changes);
  if (opts.markReviewed && opts.reviewedScope === 'shared') {
    await syncSharedReviewedForTweetIds(database, [tweetId], true, now);
  }

  if (!exists) {
    await touchFoldersLastUsed(database, [folderId], now);
    void triggerAutoVaultForFolders(tweetId, [folderId], opts);
    void triggerAutoSendComiketForFolders(
      accountId,
      tweetId,
      [folderId],
      opts,
    );
  }
  return !exists;
}

export async function addFoldersToBookmarks(
  targets: Array<{ accountId: string; tweetId: string }>,
  folderIdsToAdd: string[],
  opts: OrganizationHookOptions = {},
): Promise<void> {
  const toAdd = uniqueIds(folderIdsToAdd);
  if (targets.length === 0 || toAdd.length === 0) return;

  const database = opts.database ?? db;
  const now = Date.now();
  const autoTriggers: Array<{
    accountId: string;
    tweetId: string;
    addedFolderIds: string[];
  }> = [];

  await database.transaction('rw', database.accountBookmarks, async () => {
    const keys = targets.map((t) => [t.accountId, t.tweetId] as [string, string]);
    const existingList = await database.accountBookmarks.bulkGet(keys);

    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i];
      const existing = existingList[i];
      if (!existing) continue;

      const prevSet = new Set(existing.folderIds);
      const added = toAdd.filter((id) => !prevSet.has(id));
      const merged = uniqueIds([...existing.folderIds, ...toAdd]);

      const changes: Partial<AccountBookmark> = {
        folderIds: merged,
        updatedAt: now,
      };
      if (opts.markReviewed) {
        changes.isReviewed = true;
      }

      await database.accountBookmarks.update(
        [target.accountId, target.tweetId],
        changes,
      );

      if (added.length > 0) {
        autoTriggers.push({
          accountId: target.accountId,
          tweetId: target.tweetId,
          addedFolderIds: added,
        });
      }
    }

    if (opts.markReviewed && opts.reviewedScope === 'shared') {
      await syncSharedReviewedForTweetIds(
        database,
        targets.map((t) => t.tweetId),
        true,
        now,
      );
    }
  });

  if (autoTriggers.length > 0) {
    const allAddedFolderIds = uniqueIds(
      autoTriggers.flatMap((item) => item.addedFolderIds),
    );
    await touchFoldersLastUsed(database, allAddedFolderIds, now);
  }

  for (const item of autoTriggers) {
    void triggerAutoVaultForFolders(item.tweetId, item.addedFolderIds, opts);
    void triggerAutoSendComiketForFolders(
      item.accountId,
      item.tweetId,
      item.addedFolderIds,
      opts,
    );
  }
}

async function resolveAutoFoldersForTags(
  database: MarkVaultDB,
  tagIds: string[],
): Promise<{
  folderMap: Map<string, Folder>;
  tagAutoFolderIds: Map<string, string[]>;
}> {
  const folderMap = new Map<string, Folder>();
  const tagAutoFolderIds = new Map<string, string[]>();
  if (tagIds.length === 0) return { folderMap, tagAutoFolderIds };

  const tagRecords = await database.tags.bulkGet(tagIds);
  const candidateFolderIds: string[] = [];
  for (const tag of tagRecords) {
    if (!tag?.autoFolderIds?.length) continue;
    tagAutoFolderIds.set(tag.id, tag.autoFolderIds);
    candidateFolderIds.push(...tag.autoFolderIds);
  }
  const uniqueFolderIds = uniqueIds(candidateFolderIds);
  if (uniqueFolderIds.length === 0) return { folderMap, tagAutoFolderIds };

  const folderRecords = await database.folders.bulkGet(uniqueFolderIds);
  for (const folder of folderRecords) {
    if (folder) {
      folderMap.set(folder.id, folder);
    }
  }
  return { folderMap, tagAutoFolderIds };
}

export async function setBookmarkTags(
  accountId: string,
  tweetId: string,
  tagIds: string[],
  opts: Pick<
    OrganizationHookOptions,
    'database' | 'markReviewed' | 'reviewedScope'
  > = {},
): Promise<void> {
  const database = opts.database ?? db;
  const nextTagIds = uniqueIds(tagIds);
  const existing = await database.accountBookmarks.get([accountId, tweetId]);
  const prevSet = new Set(existing?.tagIds ?? []);
  const addedTagIds = nextTagIds.filter((id) => !prevSet.has(id));
  const now = Date.now();
  const changes: Partial<AccountBookmark> = {
    tagIds: nextTagIds,
    updatedAt: now,
  };
  if (opts.markReviewed) {
    changes.isReviewed = true;
  }

  let newlyAddedFolderIds: string[] = [];
  if (addedTagIds.length > 0 && existing) {
    const { folderMap: autoFoldersMap } = await resolveAutoFoldersForTags(
      database,
      addedTagIds,
    );
    const assignableFolderIds = Array.from(autoFoldersMap.values())
      .filter((f) => canAssignToAccount(f.accountId, accountId))
      .map((f) => f.id);
    if (assignableFolderIds.length > 0) {
      const prevFolderSet = new Set(existing.folderIds);
      newlyAddedFolderIds = assignableFolderIds.filter(
        (fid) => !prevFolderSet.has(fid),
      );
      if (newlyAddedFolderIds.length > 0) {
        changes.folderIds = uniqueIds([
          ...existing.folderIds,
          ...newlyAddedFolderIds,
        ]);
      }
    }
  }

  await database.accountBookmarks.update([accountId, tweetId], changes);
  if (opts.markReviewed && opts.reviewedScope === 'shared') {
    await syncSharedReviewedForTweetIds(database, [tweetId], true, now);
  }
  if (addedTagIds.length > 0) {
    await touchTagsLastUsed(database, addedTagIds, now);
  }
  if (newlyAddedFolderIds.length > 0) {
    await touchFoldersLastUsed(database, newlyAddedFolderIds, now);
    const hookOpts = opts.database ? { database: opts.database } : {};
    await triggerAutoVaultForFolders(tweetId, newlyAddedFolderIds, hookOpts);
    await triggerAutoSendComiketForFolders(
      accountId,
      tweetId,
      newlyAddedFolderIds,
      hookOpts,
    );
  }
}

export async function addTagsToBookmarks(
  targets: Array<{ accountId: string; tweetId: string }>,
  tagIdsToAdd: string[],
  opts: Pick<
    OrganizationHookOptions,
    'database' | 'markReviewed' | 'reviewedScope'
  > = {},
): Promise<void> {
  const toAdd = uniqueIds(tagIdsToAdd);
  if (targets.length === 0 || toAdd.length === 0) return;

  const database = opts.database ?? db;
  const now = Date.now();
  const addedTagIdSet = new Set<string>();
  const { folderMap: autoFoldersMap, tagAutoFolderIds } =
    await resolveAutoFoldersForTags(database, toAdd);
  const autoFolderList = Array.from(autoFoldersMap.values());
  const addedFolderIdSet = new Set<string>();
  const folderAddedTargets: Array<{
    accountId: string;
    tweetId: string;
    folderIds: string[];
  }> = [];

  await database.transaction('rw', database.accountBookmarks, async () => {
    const keys = targets.map((t) => [t.accountId, t.tweetId] as [string, string]);
    const existingList = await database.accountBookmarks.bulkGet(keys);

    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i];
      const existing = existingList[i];
      if (!existing) continue;

      const prevSet = new Set(existing.tagIds);
      const newlyAddedForTarget: string[] = [];
      for (const id of toAdd) {
        if (!prevSet.has(id)) {
          addedTagIdSet.add(id);
          newlyAddedForTarget.push(id);
        }
      }

      const merged = uniqueIds([...existing.tagIds, ...toAdd]);
      const changes: Partial<AccountBookmark> = {
        tagIds: merged,
        updatedAt: now,
      };
      if (opts.markReviewed) {
        changes.isReviewed = true;
      }

      if (newlyAddedForTarget.length > 0 && autoFolderList.length > 0) {
        const wantedFolderIds = uniqueIds(
          newlyAddedForTarget.flatMap((tid) => tagAutoFolderIds.get(tid) ?? []),
        );
        const prevFolderSet = new Set(existing.folderIds);
        const newFoldersForTarget = wantedFolderIds.filter((fid) => {
          const f = autoFoldersMap.get(fid);
          return (
            f !== undefined &&
            canAssignToAccount(f.accountId, target.accountId) &&
            !prevFolderSet.has(fid)
          );
        });
        if (newFoldersForTarget.length > 0) {
          changes.folderIds = uniqueIds([
            ...existing.folderIds,
            ...newFoldersForTarget,
          ]);
          for (const fid of newFoldersForTarget) {
            addedFolderIdSet.add(fid);
          }
          folderAddedTargets.push({
            accountId: target.accountId,
            tweetId: target.tweetId,
            folderIds: newFoldersForTarget,
          });
        }
      }

      await database.accountBookmarks.update(
        [target.accountId, target.tweetId],
        changes,
      );
    }

    if (opts.markReviewed && opts.reviewedScope === 'shared') {
      await syncSharedReviewedForTweetIds(
        database,
        targets.map((t) => t.tweetId),
        true,
        now,
      );
    }
  });

  if (addedTagIdSet.size > 0) {
    await touchTagsLastUsed(database, Array.from(addedTagIdSet), now);
  }
  if (addedFolderIdSet.size > 0) {
    const addedFolderIds = Array.from(addedFolderIdSet);
    await touchFoldersLastUsed(database, addedFolderIds, now);
    const hookOpts = opts.database ? { database: opts.database } : {};
    const vaultFoldersByTweet = new Map<string, Set<string>>();
    for (const item of folderAddedTargets) {
      let set = vaultFoldersByTweet.get(item.tweetId);
      if (!set) {
        set = new Set<string>();
        vaultFoldersByTweet.set(item.tweetId, set);
      }
      for (const fid of item.folderIds) set.add(fid);
    }
    for (const [tid, fset] of vaultFoldersByTweet) {
      await triggerAutoVaultForFolders(tid, Array.from(fset), hookOpts);
    }
    for (const item of folderAddedTargets) {
      await triggerAutoSendComiketForFolders(
        item.accountId,
        item.tweetId,
        item.folderIds,
        hookOpts,
      );
    }
  }
}

async function removeIdsFromBookmarks(
  targets: Array<{ accountId: string; tweetId: string }>,
  idsToRemove: string[],
  field: 'folderIds' | 'tagIds',
  opts: Pick<OrganizationHookOptions, 'database'> = {},
): Promise<void> {
  const removeSet = new Set(uniqueIds(idsToRemove));
  if (targets.length === 0 || removeSet.size === 0) return;

  const database = opts.database ?? db;
  const now = Date.now();

  await database.transaction('rw', database.accountBookmarks, async () => {
    const keys = targets.map((t) => [t.accountId, t.tweetId] as [string, string]);
    const existingList = await database.accountBookmarks.bulkGet(keys);

    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i];
      const existing = existingList[i];
      if (!existing) continue;

      const currentIds = existing[field];
      const nextIds = currentIds.filter((id) => !removeSet.has(id));
      if (nextIds.length === currentIds.length) continue;

      await database.accountBookmarks.update(
        [target.accountId, target.tweetId],
        field === 'folderIds'
          ? { folderIds: nextIds, updatedAt: now }
          : { tagIds: nextIds, updatedAt: now },
      );
    }
  });
}

export async function removeFoldersFromBookmarks(
  targets: Array<{ accountId: string; tweetId: string }>,
  folderIdsToRemove: string[],
  opts: Pick<OrganizationHookOptions, 'database'> = {},
): Promise<void> {
  return removeIdsFromBookmarks(targets, folderIdsToRemove, 'folderIds', opts);
}

export async function removeTagsFromBookmarks(
  targets: Array<{ accountId: string; tweetId: string }>,
  tagIdsToRemove: string[],
  opts: Pick<OrganizationHookOptions, 'database'> = {},
): Promise<void> {
  return removeIdsFromBookmarks(targets, tagIdsToRemove, 'tagIds', opts);
}

export async function updateBookmarkStatus(
  accountId: string,
  tweetId: string,
  status: AccountBookmark['status'],
  database: MarkVaultDB = db,
): Promise<void> {
  await database.accountBookmarks.update([accountId, tweetId], {
    status,
    updatedAt: Date.now(),
  });
}

export async function bulkUpdateBookmarkStatus(
  targets: Array<{ accountId: string; tweetId: string }>,
  status: AccountBookmark['status'],
  database: MarkVaultDB = db,
): Promise<void> {
  if (targets.length === 0) return;
  const now = Date.now();
  await database.transaction('rw', database.accountBookmarks, async () => {
    for (const target of targets) {
      await database.accountBookmarks.update(
        [target.accountId, target.tweetId],
        { status, updatedAt: now },
      );
    }
  });
}

export async function bulkSetBookmarkReviewed(
  targets: Array<{ accountId: string; tweetId: string }>,
  isReviewed: boolean,
  database: MarkVaultDB = db,
  opts: { sharedAcrossAccounts?: boolean } = {},
): Promise<void> {
  if (targets.length === 0) return;
  const now = Date.now();
  await database.transaction('rw', database.accountBookmarks, async () => {
    if (opts.sharedAcrossAccounts) {
      await syncSharedReviewedForTweetIds(
        database,
        targets.map((t) => t.tweetId),
        isReviewed,
        now,
      );
      return;
    }
    for (const target of targets) {
      await database.accountBookmarks.update(
        [target.accountId, target.tweetId],
        { isReviewed, updatedAt: now },
      );
    }
  });
}

export interface DeleteBookmarksLocalOptions extends VaultIODeps {
  database?: MarkVaultDB;
  deleteOrphanVaultMedia?: boolean;
}

export async function deleteBookmarksLocal(
  targets: Array<{ accountId: string; tweetId: string }>,
  databaseOrOpts: MarkVaultDB | DeleteBookmarksLocalOptions = db,
): Promise<AccountBookmark[]> {
  if (targets.length === 0) return [];
  const isDbInstance = 'accountBookmarks' in databaseOrOpts;
  const database = isDbInstance
    ? databaseOrOpts
    : (databaseOrOpts.database ?? db);
  const deleteOrphanVaultMedia = isDbInstance
    ? false
    : Boolean(databaseOrOpts.deleteOrphanVaultMedia);
  const vaultDeps: VaultIODeps = isDbInstance
    ? { database }
    : {
        database,
        writeFile: databaseOrOpts.writeFile,
        deleteFile: databaseOrOpts.deleteFile,
        fetchFn: databaseOrOpts.fetchFn,
      };

  const keys = targets.map((t) => [t.accountId, t.tweetId] as [string, string]);
  const snapshots = (await database.accountBookmarks.bulkGet(keys)).filter(
    (b): b is AccountBookmark => Boolean(b),
  );
  await database.accountBookmarks.bulkDelete(keys);

  const deletedAt = Date.now();
  await database.syncTombstones.bulkPut(
    targets.map((t) => ({
      key: makeBookmarkTombstoneKey(t.accountId, t.tweetId),
      kind: 'bookmark' as const,
      entityKey: `${t.accountId}::${t.tweetId}`,
      deletedAt,
    })),
  );

  if (deleteOrphanVaultMedia) {
    const candidateTweetIds = Array.from(
      new Set(targets.map((t) => t.tweetId)),
    );
    for (const tweetId of candidateTweetIds) {
      const remaining = await database.accountBookmarks
        .where('tweetId')
        .equals(tweetId)
        .count();
      if (remaining === 0) {
        await removeTweetMediaFromVault(tweetId, vaultDeps);
        await database.thumbnailCache.where('tweetId').equals(tweetId).delete();
      }
    }
  }

  return snapshots;
}

export async function restoreBookmarksSnapshot(
  bookmarks: AccountBookmark[],
  database: MarkVaultDB = db,
): Promise<void> {
  if (bookmarks.length === 0) return;
  const now = Date.now();
  await database.transaction(
    'rw',
    [database.accountBookmarks, database.syncTombstones],
    async () => {
      await database.accountBookmarks.bulkPut(
        bookmarks.map((b) => ({
          ...b,
          updatedAt: Math.max(b.updatedAt, now),
        })),
      );
      await database.syncTombstones.bulkDelete(
        bookmarks.map((b) => makeBookmarkTombstoneKey(b.accountId, b.tweetId)),
      );
    },
  );
}

/**
 * スマートフォルダを新規作成する。
 */
export async function createSmartFolder(
  params: Omit<SmartFolder, 'id'>,
  database: MarkVaultDB = db,
): Promise<SmartFolder> {
  const trimmedName = params.name.trim();
  if (!trimmedName) {
    throw new Error('スマートフォルダ名を入力してください');
  }

  const now = Date.now();
  const smartFolder: SmartFolder = {
    id: crypto.randomUUID(),
    accountId: params.accountId,
    name: trimmedName,
    query: params.query.trim(),
    filters: { ...params.filters },
    createdAt: params.createdAt ?? now,
    updatedAt: params.updatedAt ?? now,
  };

  await database.smartFolders.add(smartFolder);
  return smartFolder;
}

/**
 * 既存のスマートフォルダを更新する。
 */
export async function updateSmartFolder(
  smartFolderId: string,
  changes: Partial<Omit<SmartFolder, 'id' | 'accountId'>>,
  database: MarkVaultDB = db,
): Promise<void> {
  const normalized: Partial<Omit<SmartFolder, 'id' | 'accountId'>> = {
    ...changes,
    updatedAt: Date.now(),
  };
  if (typeof normalized.name === 'string') {
    const trimmed = normalized.name.trim();
    if (!trimmed) {
      throw new Error('スマートフォルダ名を入力してください');
    }
    normalized.name = trimmed;
  }
  if (typeof normalized.query === 'string') {
    normalized.query = normalized.query.trim();
  }
  await database.smartFolders.update(smartFolderId, normalized);
}

/**
 * スマートフォルダを削除する。
 */
export async function deleteSmartFolder(
  smartFolderId: string,
  database: MarkVaultDB = db,
): Promise<void> {
  await database.transaction(
    'rw',
    [database.smartFolders, database.syncTombstones],
    async () => {
      await database.smartFolders.delete(smartFolderId);
      await database.syncTombstones.put({
        key: makeEntityTombstoneKey('smartFolder', smartFolderId),
        kind: 'smartFolder',
        entityKey: smartFolderId,
        deletedAt: Date.now(),
      });
    },
  );
}
