import Dexie, { type Table } from 'dexie';
import { isPlayableVideoUrl } from '../content/graphqlParser';
import {
  SHARED_ACCOUNT_ID,
  type Account,
  type AccountBookmark,
  type EntityEmbeddingRecord,
  type Folder,
  type MediaVaultMeta,
  type SmartFolder,
  type SyncStateRecord,
  type SyncTombstone,
  type Tag,
  type ThumbnailCache,
  type TombstoneKind,
  type TweetEmbeddingRecord,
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
  tweetEmbeddings!: Table<TweetEmbeddingRecord, string>;
  entityEmbeddings!: Table<EntityEmbeddingRecord, string>;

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
    this.version(5).stores({    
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
      tweetEmbeddings: 'tweetId, modelId, updatedAt',
      entityEmbeddings: 'key, kind, entityId, modelId, updatedAt',
    });
  }
}

export const db = new MarkVaultDB();

const SAMPLE_ACCOUNT_PREFIX = 'sample_acc_';

function isPlaceholderUserId(id: string): boolean {
  return !id || id.startsWith('handle:') || id.startsWith('tweet:');
}

function mergeQuotedPost(
  existing: TweetEntity['quotedPost'],
  incoming: TweetEntity['quotedPost'],
): TweetEntity['quotedPost'] {
  if (!incoming) return existing;
  if (!existing) return incoming;
  if (existing.id && incoming.id && existing.id !== incoming.id) {
    return incoming;
  }
  const mergedMedia =
    incoming.media && incoming.media.length > 0
      ? incoming.media
      : existing.media;
  return {
    id: incoming.id || existing.id,
    authorName: incoming.authorName || existing.authorName,
    authorHandle: incoming.authorHandle || existing.authorHandle,
    text: incoming.text.trim().length > 0 ? incoming.text : existing.text,
    url: incoming.url || existing.url,
    ...(mergedMedia && mergedMedia.length > 0 ? { media: mergedMedia } : {}),
  };
}

function mergeTweetMedia(
  existingMedia: TweetEntity['media'],
  incomingMedia: TweetEntity['media'],
  incomingLooksDegraded: boolean,
): TweetEntity['media'] {
  if (incomingMedia.length === 0) {
    return existingMedia;
  }
  if (existingMedia.length === 0) {
    return incomingMedia;
  }

  // DOMフォールバック等の簡易データで、既存の複数枚メディアや実動画MP4を劣化させない
  if (incomingLooksDegraded && incomingMedia.length < existingMedia.length) {
    return existingMedia;
  }

  const existingByIndex = new Map(existingMedia.map((m) => [m.index, m]));
  return incomingMedia.map((inc, idx) => {
    const prev = existingByIndex.get(inc.index) ?? existingMedia[idx];
    if (!prev) return inc;

    const prevIsVideo =
      prev.type === 'video' || prev.type === 'animated_gif';
    const incIsVideo =
      inc.type === 'video' || inc.type === 'animated_gif';
    const prevHasMp4 = prevIsVideo && isPlayableVideoUrl(prev.url);
    const incHasMp4 = incIsVideo && isPlayableVideoUrl(inc.url);

    if (prevHasMp4 && !incHasMp4 && incomingMedia.length <= existingMedia.length) {
      return {
        ...prev,
        thumbnailUrl: inc.thumbnailUrl || prev.thumbnailUrl,
        width: inc.width ?? prev.width,
        height: inc.height ?? prev.height,
        durationMs: inc.durationMs ?? prev.durationMs,
      };
    }

    // 既存がDOMフォールバック由来の画像・サムネのみ動画で、新規に本物のMP4が来た場合は確実に昇格
    if (incHasMp4) {
      return {
        ...inc,
        thumbnailUrl: inc.thumbnailUrl || prev.thumbnailUrl,
        width: inc.width ?? prev.width,
        height: inc.height ?? prev.height,
        durationMs: inc.durationMs ?? prev.durationMs,
      };
    }

    return {
      ...inc,
      url: inc.url || prev.url,
      thumbnailUrl: inc.thumbnailUrl || prev.thumbnailUrl,
      width: inc.width ?? prev.width,
      height: inc.height ?? prev.height,
      durationMs: inc.durationMs ?? prev.durationMs,
    };
  });
}

/**
 * 既存の TweetEntity と新規取得の TweetEntity を非破壊でマージする。
 * 再同期時に引用元の削除・凍結等で欠落した情報を既存レコードから保護する。
 */
export function mergeTweetEntity(
  existing: TweetEntity | undefined,
  incoming: TweetEntity,
): TweetEntity {
  const normalizedIncoming: TweetEntity = {
    ...incoming,
    id: String(incoming.id),
  };
  if (!existing) {
    return normalizedIncoming;
  }

  const incomingIsDegraded =
    isPlaceholderUserId(normalizedIncoming.author.id) ||
    !normalizedIncoming.author.handle ||
    normalizedIncoming.author.handle === 'unknown';
  const existingIsRich =
    !isPlaceholderUserId(existing.author.id) &&
    Boolean(existing.author.handle) &&
    existing.author.handle !== 'unknown';

  const incomingAuthorId = normalizedIncoming.author.id;
  const authorId = !isPlaceholderUserId(incomingAuthorId)
    ? incomingAuthorId
    : existing.author.id || incomingAuthorId;

  const incomingHandle = normalizedIncoming.author.handle;
  const authorHandle =
    incomingHandle && incomingHandle !== 'unknown'
      ? incomingHandle
      : existing.author.handle || incomingHandle;

  const incomingName = normalizedIncoming.author.name;
  const authorName =
    incomingName && incomingName !== 'X Post'
      ? incomingName
      : existing.author.name || incomingName;

  const avatarUrl =
    normalizedIncoming.author.avatarUrl || existing.author.avatarUrl;

  const url =
    normalizedIncoming.url &&
    !normalizedIncoming.url.includes('/i/web/status/')
      ? normalizedIncoming.url
      : existing.url || normalizedIncoming.url;

  const incomingText = normalizedIncoming.text.trim();
  const existingText = existing.text.trim();
  // DOMフォールバック等の簡易データが既存の長い完全本文（note_tweet等）を短縮上書きしないよう保護
  const text =
    incomingText.length === 0
      ? existing.text
      : incomingIsDegraded &&
          existingIsRich &&
          existingText.length > incomingText.length
        ? existing.text
        : normalizedIncoming.text;

  const media = mergeTweetMedia(
    existing.media,
    normalizedIncoming.media,
    incomingIsDegraded && existingIsRich,
  );
  const quotedPost = mergeQuotedPost(
    existing.quotedPost,
    normalizedIncoming.quotedPost,
  );

  return {
    id: String(normalizedIncoming.id || existing.id),
    url,
    author: {
      id: authorId,
      name: authorName,
      handle: authorHandle,
      avatarUrl,
    },
    text,
    media,
    ...(quotedPost ? { quotedPost } : {}),
    hasMedia: media.length > 0 || existing.hasMedia,
    hasThread: normalizedIncoming.hasThread || existing.hasThread,
    createdAt: normalizedIncoming.createdAt || existing.createdAt,
    fetchedAt: Math.max(
      existing.fetchedAt || 0,
      normalizedIncoming.fetchedAt || 0,
    ),
  };
}

function mergeMigratedBookmark(
  canonical: AccountBookmark | undefined,
  placeholder: AccountBookmark,
  canonicalAccountId: string,
): AccountBookmark {
  if (!canonical) {
    return {
      ...placeholder,
      accountId: canonicalAccountId,
    };
  }
  const canonicalUpdated = canonical.updatedAt || 0;
  const placeholderUpdated = placeholder.updatedAt || 0;
  let status: AccountBookmark['status'];
  if (placeholderUpdated > canonicalUpdated) {
    status = placeholder.status;
  } else if (canonicalUpdated > placeholderUpdated) {
    status = canonical.status;
  } else {
    status =
      canonical.status !== 'active' ? canonical.status : placeholder.status;
  }

  const note =
    placeholder.note.trim().length > 0 && canonical.note.trim().length === 0
      ? placeholder.note
      : canonical.note.trim().length > 0 &&
          placeholder.note.trim().length === 0
        ? canonical.note
        : placeholderUpdated > canonicalUpdated
          ? placeholder.note
          : canonical.note;

  return {
    ...canonical,
    accountId: canonicalAccountId,
    bookmarkedAt: Math.max(canonical.bookmarkedAt, placeholder.bookmarkedAt),
    sortIndex: canonical.sortIndex ?? placeholder.sortIndex,
    folderIds: Array.from(
      new Set([...canonical.folderIds, ...placeholder.folderIds]),
    ),
    tagIds: Array.from(new Set([...canonical.tagIds, ...placeholder.tagIds])),
    note,
    isReviewed: canonical.isReviewed || placeholder.isReviewed,
    status,
    externalExports:
      canonical.externalExports || placeholder.externalExports
        ? {
            ...placeholder.externalExports,
            ...canonical.externalExports,
          }
        : undefined,
    updatedAt: Math.max(canonicalUpdated, placeholderUpdated),
  };
}

/**
 * handle:* 仮アカウントで保存されたデータを正規の数値IDアカウントへ統合する。
 */
export async function migrateHandlePlaceholderAccount(
  canonicalAccount: Account,
  database: MarkVaultDB = db,
): Promise<number> {
  if (
    canonicalAccount.id.startsWith('handle:') ||
    canonicalAccount.id.startsWith(SAMPLE_ACCOUNT_PREFIX) ||
    !canonicalAccount.handle ||
    canonicalAccount.handle.trim().length === 0
  ) {
    return 0;
  }

  const normalizedHandle = canonicalAccount.handle.trim().toLowerCase();
  const allAccounts = await database.accounts.toArray();
  const placeholders = allAccounts.filter(
    (a) =>
      a.id.startsWith('handle:') &&
      a.handle.trim().toLowerCase() === normalizedHandle,
  );
  if (placeholders.length === 0) return 0;

  let migratedCount = 0;

  await database.transaction(
    'rw',
    [
      database.accounts,
      database.accountBookmarks,
      database.folders,
      database.tags,
      database.smartFolders,
      database.syncTombstones,
    ],
    async () => {
      for (const placeholder of placeholders) {
        const placeholderBms = await database.accountBookmarks
          .where('accountId')
          .equals(placeholder.id)
          .toArray();
        for (const bm of placeholderBms) {
          const existingCanonical = await database.accountBookmarks.get([
            canonicalAccount.id,
            bm.tweetId,
          ]);
          const merged = mergeMigratedBookmark(
            existingCanonical,
            bm,
            canonicalAccount.id,
          );
          await database.accountBookmarks.put(merged);
          await database.accountBookmarks.delete([placeholder.id, bm.tweetId]);
          await database.syncTombstones.delete(
            makeBookmarkTombstoneKey(placeholder.id, bm.tweetId),
          );
          migratedCount += 1;
        }

        const placeholderFolders = await database.folders
          .where('accountId')
          .equals(placeholder.id)
          .toArray();
        for (const f of placeholderFolders) {
          await database.folders.update(f.id, {
            accountId: canonicalAccount.id,
          });
        }

        const placeholderTags = await database.tags
          .where('accountId')
          .equals(placeholder.id)
          .toArray();
        for (const t of placeholderTags) {
          await database.tags.update(t.id, {
            accountId: canonicalAccount.id,
          });
        }

        const placeholderSmarts = await database.smartFolders
          .where('accountId')
          .equals(placeholder.id)
          .toArray();
        for (const sf of placeholderSmarts) {
          await database.smartFolders.update(sf.id, {
            accountId: canonicalAccount.id,
          });
        }

        await database.accounts.delete(placeholder.id);
      }
    },
  );

  return migratedCount;
}

function isPlaceholderAccountName(
  name: string | undefined,
  id: string,
): boolean {
  const trimmed = (name || '').trim();
  if (!trimmed) return true;
  if (trimmed === id) return true;
  return /^User \d+$/i.test(trimmed);
}

function pickBestAccountName(
  preferredName: string | undefined,
  fallbackName: string | undefined,
  handle: string | undefined,
  id: string,
): string {
  if (!isPlaceholderAccountName(preferredName, id)) {
    return preferredName!.trim();
  }
  if (!isPlaceholderAccountName(fallbackName, id)) {
    return fallbackName!.trim();
  }
  if (handle && handle.trim().length > 0 && handle.trim() !== id) {
    return handle.trim();
  }
  return (preferredName || fallbackName || id).trim();
}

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
        name: pickBestAccountName(
          account.name,
          matched.name,
          account.handle || matched.handle,
          matched.id,
        ),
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
  const resolvedHandle = canonical.handle || existing?.handle || canonical.id;
  const saved: Account = {
    id: canonical.id,
    handle: resolvedHandle,
    name: pickBestAccountName(
      canonical.name,
      existing?.name,
      resolvedHandle,
      canonical.id,
    ),
    avatarUrl: canonical.avatarUrl || existing?.avatarUrl || '',
    lastSyncedAt: Math.max(
      canonical.lastSyncedAt || 0,
      existing?.lastSyncedAt || 0,
      Date.now(),
    ),
  };
  await database.accounts.put(saved);
  await migrateHandlePlaceholderAccount(saved, database);
  return saved;
}

function computeInterpolatedBookmarkedAt(
  idx: number,
  existingEntries: Array<{ bm: AccountBookmark; idx: number }>,
  opts: {
    now: number;
    fallbackBaseAt: number;
    isPaginated: boolean;
    anchorBookmark?: AccountBookmark;
  },
): number {
  if (existingEntries.length === 0) {
    return opts.fallbackBaseAt - idx * 10;
  }

  const first = existingEntries[0];
  if (idx < first.idx) {
    if (opts.isPaginated && opts.anchorBookmark) {
      const upper = opts.anchorBookmark.bookmarkedAt;
      const lower = first.bm.bookmarkedAt;
      const span = first.idx + 1;
      const offset = idx + 1;
      if (upper > lower + 1) {
        return Math.max(
          lower + 1,
          upper - Math.max(1, Math.floor(((upper - lower) * offset) / span)),
        );
      }
      return lower + (first.idx - idx);
    }
    const topStart = Math.max(opts.now, first.bm.bookmarkedAt + first.idx * 10);
    return topStart - idx * 10;
  }

  for (let i = 0; i < existingEntries.length - 1; i += 1) {
    const prevEntry = existingEntries[i];
    const nextEntry = existingEntries[i + 1];
    if (idx > prevEntry.idx && idx < nextEntry.idx) {
      const upper = prevEntry.bm.bookmarkedAt;
      const lower = nextEntry.bm.bookmarkedAt;
      const span = nextEntry.idx - prevEntry.idx;
      const offset = idx - prevEntry.idx;
      if (upper > lower + 1) {
        return Math.max(
          lower + 1,
          upper - Math.max(1, Math.floor(((upper - lower) * offset) / span)),
        );
      }
      return lower;
    }
  }

  const last = existingEntries[existingEntries.length - 1];
  return last.bm.bookmarkedAt - (idx - last.idx) * 10;
}

/**
 * 同期されたブックマークを DB へ保存する。
 * - tweets テーブルは全アカウント共有で重複排除しつつ非破壊マージで更新する。
 * - accountBookmarks テーブルは [accountId+tweetId] が未存在のときのみ新規作成し、
 *   既存のフォルダ・タグ・メモ・ステータス・既読状態・外部送信履歴・元の並び順は上書きしない。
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
      database.folders,
      database.tags,
      database.smartFolders,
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

      const existingTweets = await database.tweets.bulkGet(
        uniqueTweets.map((t) => t.id),
      );
      const mergedTweets = uniqueTweets.map((tweet, idx) =>
        mergeTweetEntity(existingTweets[idx], tweet),
      );
      await database.tweets.bulkPut(mergedTweets);

      const accountRecords = await database.accountBookmarks
        .where('accountId')
        .equals(savedAccount.id)
        .toArray();

      let minExistingAt: number | null = null;
      let maxExistingAt: number | null = null;
      for (const rec of accountRecords) {
        if (minExistingAt === null || rec.bookmarkedAt < minExistingAt) {
          minExistingAt = rec.bookmarkedAt;
        }
        if (maxExistingAt === null || rec.bookmarkedAt > maxExistingAt) {
          maxExistingAt = rec.bookmarkedAt;
        }
      }

      const keys = uniqueTweets.map(
        (t) => [savedAccount.id, t.id] as [string, string],
      );
      const existingBookmarks = await database.accountBookmarks.bulkGet(keys);

      const existingEntries = existingBookmarks
        .map((bm, idx) => ({ bm, idx }))
        .filter(
          (entry): entry is { bm: AccountBookmark; idx: number } =>
            Boolean(entry.bm),
        );

      let entriesStrictlyDesc = existingEntries.length > 0;
      for (let i = 1; i < existingEntries.length; i += 1) {
        if (
          existingEntries[i - 1].bm.bookmarkedAt <=
          existingEntries[i].bm.bookmarkedAt
        ) {
          entriesStrictlyDesc = false;
          break;
        }
      }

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

        let existingInOrder = entriesStrictlyDesc;
        if (
          existingInOrder &&
          anchorBookmark &&
          existingEntries[0].bm.bookmarkedAt >= anchorBookmark.bookmarkedAt
        ) {
          existingInOrder = false;
        }

        uniqueTweets.forEach((tweet, idx) => {
          const existing = existingBookmarks[idx];
          const rawSortIndex = params.sortIndexByTweetId?.[tweet.id];
          const sortIndex =
            rawSortIndex && /^\d+$/.test(rawSortIndex)
              ? rawSortIndex
              : undefined;

          if (!existing) {
            const targetAt = existingInOrder
              ? computeInterpolatedBookmarkedAt(idx, existingEntries, {
                  now,
                  fallbackBaseAt: paginatedBaseAt,
                  isPaginated: true,
                  anchorBookmark,
                })
              : paginatedBaseAt - idx * 10;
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
            const targetAt = paginatedBaseAt - idx * 10;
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
        const existingInOrder = entriesStrictlyDesc;
        const topBaseAt =
          existingEntries.length === 0
            ? maxExistingAt !== null
              ? Math.max(now, maxExistingAt + uniqueTweets.length * 10 + 1_000)
              : now
            : existingInOrder
              ? Math.max(
                  now,
                  existingEntries[0].bm.bookmarkedAt +
                    existingEntries[0].idx * 10,
                )
              : Math.max(
                  existingEntries[0].idx > 0 ? now : 0,
                  Math.max(...existingEntries.map((e) => e.bm.bookmarkedAt)) +
                    existingEntries[0].idx * 10,
                );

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
            const bookmarkedAt = existingInOrder
              ? computeInterpolatedBookmarkedAt(idx, existingEntries, {
                  now,
                  fallbackBaseAt: topBaseAt,
                  isPaginated: false,
                })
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
