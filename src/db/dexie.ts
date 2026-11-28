import Dexie, { type Table } from 'dexie';
import {
  SHARED_ACCOUNT_ID,
  type Account,
  type AccountBookmark,
  type Folder,
  type MediaVaultMeta,
  type SmartFolder,
  type SyncStateRecord,
  type SyncTombstone,
  type Tag,
  type ThumbnailCache,
  type TombstoneKind,
  type TweetEntity,
} from '../types';

export function makeBookmarkTombstoneKey(
  accountId: string,
  tweetId: string,
): string {
  return `bookmark:${accountId}::${tweetId}`;
}

export function makeEntityTombstoneKey(
  kind: Exclude<TombstoneKind, 'bookmark'>,
  id: string,
): string {
  return `${kind}:${id}`;
}

export class MarkVaultDB extends Dexie {
  accounts!: Table<Account, string>;
  tweets!: Table<TweetEntity, string>;
  accountBookmarks!: Table<AccountBookmark, [string, string]>;
  folders!: Table<Folder, string>;
  tags!: Table<Tag, string>;
  smartFolders!: Table<SmartFolder, string>;
  thumbnailCache!: Table<ThumbnailCache, string>;
  mediaVaultMeta!: Table<MediaVaultMeta, string>;
  syncState!: Table<SyncStateRecord, string>;
  syncTombstones!: Table<SyncTombstone, string>;

  constructor(name = 'MarkVaultXDB') {
    super(name);
    this.version(1).stores({
      accounts: 'id, handle, lastSyncedAt',
      tweets: 'id, author.handle, createdAt, fetchedAt, hasMedia',
      accountBookmarks:
        '[accountId+tweetId], accountId, tweetId, bookmarkedAt, status, isReviewed, *folderIds, *tagIds, updatedAt',
      folders: 'id, accountId, order, [accountId+order]',
      tags: 'id, accountId, [accountId+name]',
      smartFolders: 'id, accountId',
      thumbnailCache: 'key, tweetId, cachedAt',
      mediaVaultMeta: 'key, tweetId, savedAt',
    });
    this.version(2).stores({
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
    });
    this.version(3).stores({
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
    this.version(4)
      .stores({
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
      })
      .upgrade(async (tx) => {
        const foldersTable = tx.table<Folder, string>('folders');
        const tagsTable = tx.table<Tag, string>('tags');
        const bookmarksTable = tx.table<AccountBookmark, [string, string]>(
          'accountBookmarks',
        );

        const allFolders = (await foldersTable.toArray()).sort(
          (a, b) => a.order - b.order || a.createdAt - b.createdAt,
        );
        const folderCanonicalByName = new Map<string, Folder>();
        const folderIdRemap = new Map<string, string>();
        let nextFolderOrder = 0;

        for (const folder of allFolders) {
          const normName = folder.name.trim().toLowerCase();
          const canonical = folderCanonicalByName.get(normName);
          if (!canonical) {
            const updatedFolder: Folder = {
              ...folder,
              accountId: SHARED_ACCOUNT_ID,
              order: nextFolderOrder,
            };
            nextFolderOrder += 1;
            folderCanonicalByName.set(normName, updatedFolder);
            await foldersTable.put(updatedFolder);
          } else {
            folderIdRemap.set(folder.id, canonical.id);
            await foldersTable.delete(folder.id);
          }
        }

        const allTags = (await tagsTable.toArray()).sort(
          (a, b) =>
            (a.order ?? a.createdAt) - (b.order ?? b.createdAt),
        );
        const tagCanonicalByName = new Map<string, Tag>();
        const tagIdRemap = new Map<string, string>();
        let nextTagOrder = 0;

        for (const tag of allTags) {
          const normName = tag.name.trim().toLowerCase();
          const canonical = tagCanonicalByName.get(normName);
          if (!canonical) {
            const updatedTag: Tag = {
              ...tag,
              accountId: SHARED_ACCOUNT_ID,
              order: nextTagOrder,
            };
            nextTagOrder += 1;
            tagCanonicalByName.set(normName, updatedTag);
            await tagsTable.put(updatedTag);
          } else {
            tagIdRemap.set(tag.id, canonical.id);
            await tagsTable.delete(tag.id);
          }
        }

        if (folderIdRemap.size > 0 || tagIdRemap.size > 0) {
          const allBookmarks = await bookmarksTable.toArray();
          for (const bm of allBookmarks) {
            let changed = false;
            const nextFolderIds = Array.from(
              new Set(
                bm.folderIds.map((fid) => {
                  const mapped = folderIdRemap.get(fid);
                  if (mapped) changed = true;
                  return mapped ?? fid;
                }),
              ),
            );
            const nextTagIds = Array.from(
              new Set(
                bm.tagIds.map((tid) => {
                  const mapped = tagIdRemap.get(tid);
                  if (mapped) changed = true;
                  return mapped ?? tid;
                }),
              ),
            );
            if (changed) {
              await bookmarksTable.update([bm.accountId, bm.tweetId], {
                folderIds: nextFolderIds,
                tagIds: nextTagIds,
              });
            }
          }
        }
      });
  }
}

export const db = new MarkVaultDB();

const SAMPLE_ACCOUNT_PREFIX = 'sample_acc_';

export async function resolveCanonicalAccount(
  account: Account,
  database: MarkVaultDB = db,
): Promise<Account> {
  if (
    !account.id.startsWith('handle:') ||
    !account.handle ||
    account.handle.trim().length === 0
  ) {
    return account;
  }
  const normalizedHandle = account.handle.trim().toLowerCase();
  const matched = (await database.accounts.toArray()).find(
    (a) =>
      !a.id.startsWith('handle:') &&
      !a.id.startsWith(SAMPLE_ACCOUNT_PREFIX) &&
      a.handle.trim().toLowerCase() === normalizedHandle,
  );
  return matched
    ? {
        ...account,
        id: matched.id,
        handle: account.handle || matched.handle,
        name: account.name || matched.name,
        avatarUrl: account.avatarUrl || matched.avatarUrl,
      }
    : account;
}

export async function upsertAccountInfo(
  account: Account,
  database: MarkVaultDB = db,
): Promise<Account> {
  const canonical = await resolveCanonicalAccount(account, database);
  const existing = await database.accounts.get(canonical.id);
  const saved: Account = {
    id: canonical.id,
    handle: canonical.handle || existing?.handle || canonical.id,
    name:
      canonical.name || existing?.name || canonical.handle || canonical.id,
    avatarUrl: canonical.avatarUrl || existing?.avatarUrl || '',
    lastSyncedAt: Math.max(
      canonical.lastSyncedAt || 0,
      existing?.lastSyncedAt || 0,
      Date.now(),
    ),
  };
  await database.accounts.put(saved);
  return saved;
}

/**
 * 同期されたブックマークを DB へ保存する。
 * - tweets テーブルは全アカウント共有で重複排除しつつ最新情報で更新する。
 * - accountBookmarks テーブルは [accountId+tweetId] が未存在のときのみ新規作成し、
 *   既存のフォルダ・タグ・メモ・ステータス・既読状態・外部送信履歴は一切上書きしない。
 */
export async function upsertSyncedBookmarks(
  params: {
    account: Account;
    tweets: TweetEntity[];
    sortIndexByTweetId?: Record<string, string>;
    isPaginated?: boolean;
    anchorTweetId?: string;
    syncedAt?: number;
  },
  database: MarkVaultDB = db,
): Promise<{ addedCount: number; updatedCount: number; totalForAccount: number }> {
  const now = params.syncedAt ?? Date.now();
  const accountRecord: Account = {
    ...params.account,
    lastSyncedAt: now,
  };

  return database.transaction(
    'rw',
    [
      database.accounts,
      database.tweets,
      database.accountBookmarks,
      database.syncTombstones,
    ],
    async () => {
      const savedAccount = await upsertAccountInfo(accountRecord, database);

      if (params.tweets.length === 0) {
        const totalForAccount = await database.accountBookmarks
          .where('accountId')
          .equals(savedAccount.id)
          .count();
        return { addedCount: 0, updatedCount: 0, totalForAccount };
      }

      // 同一バッチ内の重複 tweetId を除去
      const uniqueTweetsMap = new Map<string, TweetEntity>();
      for (const tweet of params.tweets) {
        if (!tweet.id) continue;
        uniqueTweetsMap.set(String(tweet.id), {
          ...tweet,
          id: String(tweet.id),
        });
      }
      const uniqueTweets = Array.from(uniqueTweetsMap.values());

      await database.tweets.bulkPut(uniqueTweets);

      const accountRecords = await database.accountBookmarks
        .where('accountId')
        .equals(savedAccount.id)
        .toArray();
      const batchTweetIds = new Set(uniqueTweets.map((t) => t.id));

      let minExistingAt: number | null = null;
      let maxExistingAt: number | null = null;
      let maxNonBatchExistingAt: number | null = null;
      for (const rec of accountRecords) {
        if (minExistingAt === null || rec.bookmarkedAt < minExistingAt) {
          minExistingAt = rec.bookmarkedAt;
        }
        if (maxExistingAt === null || rec.bookmarkedAt > maxExistingAt) {
          maxExistingAt = rec.bookmarkedAt;
        }
        if (
          !batchTweetIds.has(rec.tweetId) &&
          (maxNonBatchExistingAt === null ||
            rec.bookmarkedAt > maxNonBatchExistingAt)
        ) {
          maxNonBatchExistingAt = rec.bookmarkedAt;
        }
      }

      const keys = uniqueTweets.map(
        (t) => [savedAccount.id, t.id] as [string, string],
      );
      const existingBookmarks = await database.accountBookmarks.bulkGet(keys);

      const newBookmarks: AccountBookmark[] = [];
      const updates: Array<{
        key: [string, string];
        changes: Partial<AccountBookmark>;
      }> = [];
      let updatedCount = 0;

      if (params.isPaginated) {
        const anchorBookmark = params.anchorTweetId
          ? await database.accountBookmarks.get([
              savedAccount.id,
              params.anchorTweetId,
            ])
          : undefined;
        const paginatedBaseAt = anchorBookmark
          ? anchorBookmark.bookmarkedAt - 1_000
          : minExistingAt !== null
            ? Math.min(now, minExistingAt - 60_000)
            : now;

        let existingInOrder =
          existingBookmarks.every(Boolean) && existingBookmarks.length > 0;
        if (
          existingInOrder &&
          anchorBookmark &&
          existingBookmarks[0]!.bookmarkedAt >= anchorBookmark.bookmarkedAt
        ) {
          existingInOrder = false;
        }
        if (existingInOrder) {
          for (let i = 1; i < existingBookmarks.length; i += 1) {
            if (
              existingBookmarks[i - 1]!.bookmarkedAt <=
              existingBookmarks[i]!.bookmarkedAt
            ) {
              existingInOrder = false;
              break;
            }
          }
        }

        uniqueTweets.forEach((tweet, idx) => {
          const existing = existingBookmarks[idx];
          const rawSortIndex = params.sortIndexByTweetId?.[tweet.id];
          const sortIndex =
            rawSortIndex && /^\d+$/.test(rawSortIndex)
              ? rawSortIndex
              : undefined;
          const targetAt = paginatedBaseAt - idx * 10;

          if (!existing) {
            newBookmarks.push({
              accountId: savedAccount.id,
              tweetId: tweet.id,
              bookmarkedAt: targetAt,
              sortIndex,
              folderIds: [],
              tagIds: [],
              note: '',
              isReviewed: false,
              status: 'active',
              updatedAt: 0,
            });
          } else {
            updatedCount += 1;
            const changes: Partial<AccountBookmark> = {};
            if (!existingInOrder && existing.bookmarkedAt !== targetAt) {
              changes.bookmarkedAt = targetAt;
            }
            if (sortIndex && existing.sortIndex !== sortIndex) {
              changes.sortIndex = sortIndex;
            }
            if (Object.keys(changes).length > 0) {
              updates.push({
                key: [savedAccount.id, tweet.id],
                changes,
              });
            }
          }
        });
      } else {
        const existingEntries = existingBookmarks
          .map((bm, idx) => ({ bm, idx }))
          .filter(
            (entry): entry is { bm: AccountBookmark; idx: number } =>
              Boolean(entry.bm),
          );
        let existingInOrder = existingEntries.length > 0;
        for (let i = 1; i < existingEntries.length; i += 1) {
          if (
            existingEntries[i - 1].bm.bookmarkedAt <=
            existingEntries[i].bm.bookmarkedAt
          ) {
            existingInOrder = false;
            break;
          }
        }
        if (
          existingInOrder &&
          maxNonBatchExistingAt !== null &&
          existingEntries[existingEntries.length - 1].bm.bookmarkedAt <=
            maxNonBatchExistingAt
        ) {
          existingInOrder = false;
        }

        const topBaseAt =
          existingInOrder && existingEntries.length > 0
            ? Math.max(
                now,
                existingEntries[0].bm.bookmarkedAt +
                  existingEntries[0].idx * 10,
              )
            : maxExistingAt !== null
              ? Math.max(now, maxExistingAt + uniqueTweets.length * 10 + 1_000)
              : now;

        uniqueTweets.forEach((tweet, idx) => {
          const existing = existingBookmarks[idx];
          const rawSortIndex = params.sortIndexByTweetId?.[tweet.id];
          const sortIndex =
            rawSortIndex && /^\d+$/.test(rawSortIndex)
              ? rawSortIndex
              : undefined;

          if (existing) {
            updatedCount += 1;
            const changes: Partial<AccountBookmark> = {};
            if (!existingInOrder) {
              changes.bookmarkedAt = topBaseAt - idx * 10;
            }
            if (sortIndex && existing.sortIndex !== sortIndex) {
              changes.sortIndex = sortIndex;
            }
            if (Object.keys(changes).length > 0) {
              updates.push({
                key: [savedAccount.id, tweet.id],
                changes,
              });
            }
          } else {
            const bookmarkedAt =
              existingInOrder && existingEntries.length > 0
                ? existingEntries[0].bm.bookmarkedAt +
                  (existingEntries[0].idx - idx) * 10
                : topBaseAt - idx * 10;
            newBookmarks.push({
              accountId: savedAccount.id,
              tweetId: tweet.id,
              bookmarkedAt,
              sortIndex,
              folderIds: [],
              tagIds: [],
              note: '',
              isReviewed: false,
              status: 'active',
              updatedAt: 0,
            });
          }
        });
      }

      if (newBookmarks.length > 0) {
        await database.accountBookmarks.bulkAdd(newBookmarks);
        await database.syncTombstones.bulkDelete(
          newBookmarks.map((b) =>
            makeBookmarkTombstoneKey(b.accountId, b.tweetId),
          ),
        );
      }

      for (const upd of updates) {
        await database.accountBookmarks.update(upd.key, upd.changes);
      }

      const totalForAccount = await database.accountBookmarks
        .where('accountId')
        .equals(savedAccount.id)
        .count();

      return {
        addedCount: newBookmarks.length,
        updatedCount,
        totalForAccount,
      };
    },
  );
}

export async function updateBookmarkNote(
  accountId: string,
  tweetId: string,
  note: string,
  database: MarkVaultDB = db,
): Promise<number> {
  const now = Date.now();
  const updated = await database.accountBookmarks.update([accountId, tweetId], {
    note,
    updatedAt: now,
  });
  if (updated > 0) {
    return updated;
  }
  return database.accountBookmarks
    .where('tweetId')
    .equals(tweetId)
    .and((b) => b.accountId === accountId)
    .modify({ note, updatedAt: now });
}

export async function toggleBookmarkReviewed(
  accountId: string,
  tweetId: string,
  isReviewed: boolean,
  database: MarkVaultDB = db,
  opts: { sharedAcrossAccounts?: boolean } = {},
): Promise<void> {
  const now = Date.now();
  if (opts.sharedAcrossAccounts) {
    await database.accountBookmarks
      .where('tweetId')
      .equals(tweetId)
      .modify({ isReviewed, updatedAt: now });
    return;
  }
  await database.accountBookmarks.update([accountId, tweetId], {
    isReviewed,
    updatedAt: now,
  });
}
