import { db, mergeTweetEntity, type MarkVaultDB } from '../../db/dexie';
import {
  mergeAccountBookmarkPair,
  mergeFolderPair,
  mergeTagPair,
} from '../../db/folderSync';
import { matchesAccountScope } from '../../db/organization';
import type {
  Account,
  AccountBookmark,
  ExportScope,
  Folder,
  MergedBookmarkItem,
  SmartFolder,
  Tag,
  TweetEntity,
} from '../../types';
import { triggerBlobDownload } from './mediaExport';

export interface MarkVaultJsonExport {
  schemaVersion: 1;
  scope: ExportScope;
  exportedAt: string;
  accounts: Account[];
  tweets: TweetEntity[];
  accountBookmarks: AccountBookmark[];
  folders: Folder[];
  tags: Tag[];
  smartFolders: SmartFolder[];
}

export interface JsonImportPreview {
  valid: boolean;
  error?: string;
  payload?: MarkVaultJsonExport;
  counts: {
    accounts: number;
    tweets: number;
    accountBookmarks: number;
    folders: number;
    tags: number;
    smartFolders: number;
  };
}

export interface JsonImportResult {
  accounts: number;
  tweets: number;
  accountBookmarks: number;
  folders: number;
  tags: number;
  smartFolders: number;
}

/**
 * 指定されたスコープとアカウント対象に基づき JSON エクスポートペイロードを構築する。
 */
export function buildBookmarksJsonPayload(params: {
  scope: ExportScope;
  accountMode: 'current' | 'all';
  resolvedAccountId: string | null;
  accounts: Account[];
  tweets: TweetEntity[];
  accountBookmarks: AccountBookmark[];
  folders: Folder[];
  tags: Tag[];
  smartFolders: SmartFolder[];
  filteredItems: MergedBookmarkItem[];
  selectedItems: MergedBookmarkItem[];
}): MarkVaultJsonExport {
  const {
    scope,
    accountMode,
    resolvedAccountId,
    accounts,
    tweets,
    accountBookmarks,
    folders,
    tags,
    smartFolders,
    filteredItems,
    selectedItems,
  } = params;

  const targetAccountId =
    accountMode === 'current' ? resolvedAccountId : null;

  if (scope === 'all') {
    const scopedBookmarks =
      targetAccountId !== null
        ? accountBookmarks.filter((b) => b.accountId === targetAccountId)
        : accountBookmarks;
    const tweetIdSet = new Set(scopedBookmarks.map((b) => b.tweetId));
    const accountIdSet = new Set(scopedBookmarks.map((b) => b.accountId));
    if (targetAccountId !== null) accountIdSet.add(targetAccountId);

    return {
      schemaVersion: 1,
      scope: 'all',
      exportedAt: new Date().toISOString(),
      accounts:
        targetAccountId !== null
          ? accounts.filter((a) => accountIdSet.has(a.id))
          : accounts,
      tweets: tweets.filter((t) => tweetIdSet.has(t.id)),
      accountBookmarks: scopedBookmarks,
      folders:
        targetAccountId !== null
          ? folders.filter((f) =>
              matchesAccountScope(f.accountId, targetAccountId),
            )
          : folders,
      tags:
        targetAccountId !== null
          ? tags.filter((t) => matchesAccountScope(t.accountId, targetAccountId))
          : tags,
      smartFolders:
        targetAccountId !== null
          ? smartFolders.filter((sf) => sf.accountId === targetAccountId)
          : smartFolders,
    };
  }

  const sourceItems = scope === 'selected' ? selectedItems : filteredItems;
  const accountIdSet = new Set<string>();
  const folderIdSet = new Set<string>();
  const tagIdSet = new Set<string>();
  const exportedTweets: TweetEntity[] = [];
  const exportedBookmarks: AccountBookmark[] = [];

  for (const item of sourceItems) {
    const matchedBookmarks =
      scope === 'filtered' && targetAccountId !== null
        ? item.bookmarks.filter((b) => b.accountId === targetAccountId)
        : item.bookmarks;
    if (matchedBookmarks.length === 0) continue;

    exportedTweets.push(item.tweet);
    for (const bm of matchedBookmarks) {
      exportedBookmarks.push(bm);
      accountIdSet.add(bm.accountId);
      bm.folderIds.forEach((fid) => folderIdSet.add(fid));
      bm.tagIds.forEach((tid) => tagIdSet.add(tid));
    }
  }

  const exportedTags = tags.filter((t) => tagIdSet.has(t.id));
  for (const tag of exportedTags) {
    for (const fid of tag.autoFolderIds ?? []) {
      folderIdSet.add(fid);
    }
  }

  return {
    schemaVersion: 1,
    scope,
    exportedAt: new Date().toISOString(),
    accounts: accounts.filter((a) => accountIdSet.has(a.id)),
    tweets: exportedTweets,
    accountBookmarks: exportedBookmarks,
    folders: folders.filter((f) => folderIdSet.has(f.id)),
    tags: exportedTags,
    smartFolders: [],
  };
}

export async function exportBookmarksJson(
  payload: MarkVaultJsonExport,
): Promise<number> {
  if (payload.tweets.length === 0 && payload.accountBookmarks.length === 0) {
    return 0;
  }
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json',
  });
  const today = new Date().toISOString().slice(0, 10);
  await triggerBlobDownload(
    blob,
    `markvaultx-bookmarks-${payload.scope}-${today}.json`,
  );
  return payload.tweets.length;
}

/**
 * JSON インポートファイルの構造を検証しプレビューを返す。
 */
export function parseAndPreviewJsonImport(rawText: string): JsonImportPreview {
  const emptyCounts = {
    accounts: 0,
    tweets: 0,
    accountBookmarks: 0,
    folders: 0,
    tags: 0,
    smartFolders: 0,
  };

  let parsed: Record<string, unknown>;
  try {
    const data = JSON.parse(rawText) as unknown;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return {
        valid: false,
        error: 'JSON オブジェクト形式ではありません',
        counts: emptyCounts,
      };
    }
    parsed = data as Record<string, unknown>;
  } catch (err) {
    return {
      valid: false,
      error:
        err instanceof Error ? `JSON パースエラー: ${err.message}` : 'JSON パースに失敗しました',
      counts: emptyCounts,
    };
  }

  const version = parsed.schemaVersion ?? parsed.version;
  if (version !== 1) {
    return {
      valid: false,
      error: `未対応の schemaVersion です (${String(version ?? '未指定')})`,
      counts: emptyCounts,
    };
  }

  if (!Array.isArray(parsed.tweets) || !Array.isArray(parsed.accountBookmarks)) {
    return {
      valid: false,
      error: '必須配列 (tweets / accountBookmarks) が見つかりません',
      counts: emptyCounts,
    };
  }

  const accounts = (Array.isArray(parsed.accounts) ? parsed.accounts : [])
    .filter((a): a is Account => Boolean(a && typeof a === 'object'))
    .map((a) => ({ ...a, id: String(a.id) }));

  const tweets = (parsed.tweets as unknown[])
    .filter((t): t is TweetEntity => Boolean(t && typeof t === 'object'))
    .map((t) => ({ ...t, id: String(t.id) }));

  const accountBookmarks: AccountBookmark[] = (parsed.accountBookmarks as unknown[])
    .filter((b): b is AccountBookmark => Boolean(b && typeof b === 'object'))
    .map((b) => {
      const status: AccountBookmark['status'] =
        b.status === 'archived' ||
        b.status === 'hidden' ||
        b.status === 'trashed'
          ? b.status
          : 'active';
      return {
        ...b,
        accountId: String(b.accountId),
        tweetId: String(b.tweetId),
        folderIds: Array.isArray(b.folderIds) ? b.folderIds.map(String) : [],
        tagIds: Array.isArray(b.tagIds) ? b.tagIds.map(String) : [],
        note: typeof b.note === 'string' ? b.note : '',
        isReviewed: Boolean(b.isReviewed),
        status,
      };
    });

  const folders = (Array.isArray(parsed.folders) ? parsed.folders : [])
    .filter((f): f is Folder => Boolean(f && typeof f === 'object'))
    .map((f) => ({ ...f, id: String(f.id), accountId: String(f.accountId) }));

  const tags = (Array.isArray(parsed.tags) ? parsed.tags : [])
    .filter((t): t is Tag => Boolean(t && typeof t === 'object'))
    .map((t) => ({
      ...t,
      id: String(t.id),
      accountId: String(t.accountId),
      ...(Array.isArray(t.autoFolderIds)
        ? { autoFolderIds: Array.from(new Set(t.autoFolderIds.map(String))) }
        : {}),
    }));

  const smartFolders = (
    Array.isArray(parsed.smartFolders) ? parsed.smartFolders : []
  )
    .filter((sf): sf is SmartFolder => Boolean(sf && typeof sf === 'object'))
    .map((sf) => ({
      ...sf,
      id: String(sf.id),
      accountId: String(sf.accountId),
      query: typeof sf.query === 'string' ? sf.query : '',
      filters: sf.filters ?? {},
    }));

  const rawScope = parsed.scope;
  const scope: ExportScope =
    rawScope === 'filtered' || rawScope === 'selected' ? rawScope : 'all';

  const normalized: MarkVaultJsonExport = {
    schemaVersion: 1,
    scope,
    exportedAt:
      typeof parsed.exportedAt === 'string'
        ? parsed.exportedAt
        : new Date().toISOString(),
    accounts,
    tweets,
    accountBookmarks,
    folders,
    tags,
    smartFolders,
  };

  return {
    valid: true,
    payload: normalized,
    counts: {
      accounts: accounts.length,
      tweets: tweets.length,
      accountBookmarks: accountBookmarks.length,
      folders: folders.length,
      tags: tags.length,
      smartFolders: smartFolders.length,
    },
  };
}

/**
 * JSON ペイロードをマージまたは上書き復元で IndexedDB へ反映する。
 */
export async function executeJsonImport(params: {
  payload: MarkVaultJsonExport;
  mode: 'merge' | 'overwrite';
  database?: MarkVaultDB;
}): Promise<JsonImportResult> {
  const database = params.database ?? db;
  const { payload, mode } = params;

  await database.transaction(
    'rw',
    [
      database.accounts,
      database.tweets,
      database.accountBookmarks,
      database.folders,
      database.tags,
      database.smartFolders,
      database.syncTombstones,
    ],
    async () => {
      if (mode === 'overwrite') {
        await Promise.all([
          database.accounts.clear(),
          database.tweets.clear(),
          database.accountBookmarks.clear(),
          database.folders.clear(),
          database.tags.clear(),
          database.smartFolders.clear(),
          database.syncTombstones.clear(),
        ]);

        if (payload.accounts.length > 0) {
          await database.accounts.bulkPut(payload.accounts);
        }
        if (payload.tweets.length > 0) {
          await database.tweets.bulkPut(payload.tweets);
        }
        if (payload.accountBookmarks.length > 0) {
          await database.accountBookmarks.bulkPut(payload.accountBookmarks);
        }
        if (payload.folders.length > 0) {
          await database.folders.bulkPut(payload.folders);
        }
        if (payload.tags.length > 0) {
          await database.tags.bulkPut(payload.tags);
        }
        if (payload.smartFolders.length > 0) {
          await database.smartFolders.bulkPut(payload.smartFolders);
        }
        return;
      }

      // マージモード
      if (payload.accounts.length > 0) {
        const existing = await database.accounts.bulkGet(
          payload.accounts.map((a) => a.id),
        );
        const mergedAccounts = payload.accounts.map((incoming, idx) => {
          const prev = existing[idx];
          if (!prev) return incoming;
          const pickIncoming = incoming.lastSyncedAt >= prev.lastSyncedAt;
          const primary = pickIncoming ? incoming : prev;
          const secondary = pickIncoming ? prev : incoming;
          return {
            ...primary,
            handle: primary.handle || secondary.handle,
            name: primary.name || secondary.name,
            avatarUrl: primary.avatarUrl || secondary.avatarUrl,
            lastSyncedAt: Math.max(prev.lastSyncedAt, incoming.lastSyncedAt),
          };
        });
        await database.accounts.bulkPut(mergedAccounts);
      }

      if (payload.tweets.length > 0) {
        const existing = await database.tweets.bulkGet(
          payload.tweets.map((t) => t.id),
        );
        const mergedTweets = payload.tweets.map((incoming, idx) => {
          const prev = existing[idx];
          if (!prev) return incoming;
          return (incoming.fetchedAt || 0) >= (prev.fetchedAt || 0)
            ? mergeTweetEntity(prev, incoming)
            : mergeTweetEntity(incoming, prev);
        });
        await database.tweets.bulkPut(mergedTweets);
      }

      if (payload.folders.length > 0) {
        const existingFolders = await database.folders.bulkGet(
          payload.folders.map((f) => f.id),
        );
        const mergedFolders = payload.folders.map((incoming, idx) => {
          const prev = existingFolders[idx];
          return prev ? mergeFolderPair(prev, incoming, true) : incoming;
        });
        await database.folders.bulkPut(mergedFolders);
      }
      if (payload.tags.length > 0) {
        const existingTags = await database.tags.bulkGet(
          payload.tags.map((t) => t.id),
        );
        const mergedTags = payload.tags.map((incoming, idx) => {
          const prev = existingTags[idx];
          return prev ? mergeTagPair(prev, incoming, true) : incoming;
        });
        await database.tags.bulkPut(mergedTags);
      }
      if (payload.smartFolders.length > 0) {
        await database.smartFolders.bulkPut(payload.smartFolders);
      }

      if (payload.accountBookmarks.length > 0) {
        const keys = payload.accountBookmarks.map(
          (b) => [b.accountId, b.tweetId] as [string, string],
        );
        const existing = await database.accountBookmarks.bulkGet(keys);
        const mergedBms = payload.accountBookmarks.map((incoming, idx) => {
          const prev = existing[idx];
          if (!prev) return incoming;
          return mergeAccountBookmarkPair(prev, incoming, {
            unionOrgOnConflict: true,
          });
        });
        await database.accountBookmarks.bulkPut(mergedBms);
      }
    },
  );

  return {
    accounts: payload.accounts.length,
    tweets: payload.tweets.length,
    accountBookmarks: payload.accountBookmarks.length,
    folders: payload.folders.length,
    tags: payload.tags.length,
    smartFolders: payload.smartFolders.length,
  };
}
