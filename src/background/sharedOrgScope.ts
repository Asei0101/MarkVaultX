import { matchesAccountScope } from '../db/organization';
import type {
  Account,
  AccountBookmark,
  AppSettings,
  Folder,
  ReviewedScope,
  Tag,
  TweetBadgeInfo,
} from '../types';

export function isSharedOrgScope(
  settings: Pick<AppSettings, 'defaultOrgCreationScope'>,
): boolean {
  return settings.defaultOrgCreationScope !== 'current_account';
}

/**
 * 全アカウント共通モード時に、同一 tweetId の複数アカウントブックマークを1件に統合する。
 * フォルダ・タグ件数の二重カウントや推薦スコアの偏りを防ぐために使う。
 */
export function mergeActiveBookmarksByTweetId(
  bookmarks: AccountBookmark[],
): AccountBookmark[] {
  const byTweet = new Map<string, AccountBookmark>();
  for (const bm of bookmarks) {
    if (bm.status === 'trashed') continue;
    const existing = byTweet.get(bm.tweetId);
    if (!existing) {
      byTweet.set(bm.tweetId, {
        ...bm,
        folderIds: Array.from(new Set(bm.folderIds)),
        tagIds: Array.from(new Set(bm.tagIds)),
      });
      continue;
    }
    byTweet.set(bm.tweetId, {
      ...existing,
      status: existing.status === 'active' || bm.status === 'active'
        ? 'active'
        : existing.status,
      bookmarkedAt: Math.max(existing.bookmarkedAt, bm.bookmarkedAt),
      updatedAt: Math.max(existing.updatedAt, bm.updatedAt),
      isReviewed: existing.isReviewed || bm.isReviewed,
      folderIds: Array.from(new Set([...existing.folderIds, ...bm.folderIds])),
      tagIds: Array.from(new Set([...existing.tagIds, ...bm.tagIds])),
    });
  }
  return Array.from(byTweet.values());
}

/**
 * 対象ツイートに紐づくフォルダ・タグと更新対象ブックマーク一覧を解決する。
 * sharedOrgScope === true のときは他アカウントのブックマークも含めて統合する。
 */
export function getEffectiveTweetOrgState(params: {
  allBookmarks: AccountBookmark[];
  accountId: string;
  tweetId: string;
  sharedOrgScope: boolean;
}): {
  folderIds: string[];
  tagIds: string[];
  targetBookmarks: AccountBookmark[];
} {
  const { allBookmarks, accountId, tweetId, sharedOrgScope } = params;
  if (!sharedOrgScope) {
    const own = allBookmarks.find(
      (b) =>
        b.accountId === accountId &&
        b.tweetId === tweetId &&
        b.status !== 'trashed',
    );
    return {
      folderIds: own ? Array.from(new Set(own.folderIds)) : [],
      tagIds: own ? Array.from(new Set(own.tagIds)) : [],
      targetBookmarks: own ? [own] : [],
    };
  }

  const targetBookmarks = allBookmarks.filter(
    (b) => b.tweetId === tweetId && b.status !== 'trashed',
  );
  const folderIds = Array.from(
    new Set(targetBookmarks.flatMap((b) => b.folderIds)),
  );
  const tagIds = Array.from(new Set(targetBookmarks.flatMap((b) => b.tagIds)));
  return { folderIds, tagIds, targetBookmarks };
}

/**
 * X上のインラインバッジ表示用マップを組み立てる。
 * sharedOrgScope === true のときは他アカウントでブックマーク・仕分け済みのポストの
 * フォルダ・タグも統合して表示する。
 */
function formatAccountBadgeLabel(
  account: Pick<Account, 'id' | 'handle' | 'name'> | undefined,
  fallbackId: string,
): string {
  const rawHandle = (account?.handle || '').trim().replace(/^@+/, '');
  if (rawHandle && rawHandle !== 'unknown' && rawHandle !== fallbackId) {
    return `@${rawHandle}`;
  }
  const rawName = (account?.name || '').trim();
  if (rawName && rawName !== fallbackId) {
    return rawName;
  }
  if (fallbackId.startsWith('handle:')) {
    return `@${fallbackId.slice('handle:'.length)}`;
  }
  return fallbackId;
}

export function buildTweetBadgesMap(params: {
  tweetIds: string[];
  bookmarks: AccountBookmark[];
  allFolders: Folder[];
  allTags: Tag[];
  accounts?: ReadonlyArray<Pick<Account, 'id' | 'handle' | 'name'>>;
  resolvedAccountId: string | null;
  sharedOrgScope: boolean;
  reviewedScope: ReviewedScope;
}): Record<string, TweetBadgeInfo> {
  const {
    tweetIds,
    bookmarks,
    allFolders,
    allTags,
    accounts = [],
    resolvedAccountId,
    sharedOrgScope,
    reviewedScope,
  } = params;

  const accountById = new Map(accounts.map((a) => [a.id, a]));

  const requestedSet = new Set(tweetIds);
  const folderMap = new Map(
    (sharedOrgScope
      ? allFolders
      : allFolders.filter((f) =>
          matchesAccountScope(f.accountId, resolvedAccountId),
        )
    ).map((f) => [f.id, f]),
  );
  const tagMap = new Map(
    (sharedOrgScope
      ? allTags
      : allTags.filter((t) =>
          matchesAccountScope(t.accountId, resolvedAccountId),
        )
    ).map((t) => [t.id, t]),
  );

  const groupedByTweet = new Map<string, AccountBookmark[]>();
  for (const bm of bookmarks) {
    if (!bm || bm.status === 'trashed') continue;
    if (!requestedSet.has(bm.tweetId)) continue;
    if (!sharedOrgScope && bm.accountId !== resolvedAccountId) continue;
    const list = groupedByTweet.get(bm.tweetId);
    if (list) {
      list.push(bm);
    } else {
      groupedByTweet.set(bm.tweetId, [bm]);
    }
  }

  const badges: Record<string, TweetBadgeInfo> = {};
  for (const [tweetId, group] of groupedByTweet) {
    const mergedFolderIds = Array.from(
      new Set(group.flatMap((b) => b.folderIds)),
    );
    const mergedTagIds = Array.from(new Set(group.flatMap((b) => b.tagIds)));

    const folders = mergedFolderIds
      .map((id) => folderMap.get(id))
      .filter((f): f is Folder => Boolean(f))
      .sort((a, b) => a.order - b.order)
      .map((f) => ({ id: f.id, name: f.name, color: f.color }));

    const tags = mergedTagIds
      .map((id) => tagMap.get(id))
      .filter((t): t is Tag => Boolean(t))
      .sort((a, b) => (a.order ?? a.createdAt) - (b.order ?? b.createdAt))
      .map((t) => ({ id: t.id, name: t.name, color: t.color }));

    const ownBm = resolvedAccountId
      ? group.find((b) => b.accountId === resolvedAccountId)
      : undefined;
    const isReviewed =
      reviewedScope === 'shared' || !ownBm
        ? group.some((b) => b.isReviewed)
        : ownBm.isReviewed;

    // ログイン中アカウントにブックマークが無く、別アカウントのみに存在する場合のみアカウント名を付与
    let sourceAccountLabels: string[] | undefined;
    if (sharedOrgScope && resolvedAccountId && !ownBm) {
      const taggedGroup = group.filter(
        (b) => b.folderIds.length > 0 || b.tagIds.length > 0,
      );
      const sourceGroup = taggedGroup.length > 0 ? taggedGroup : group;
      const labels = Array.from(
        new Set(
          sourceGroup.map((b) =>
            formatAccountBadgeLabel(accountById.get(b.accountId), b.accountId),
          ),
        ),
      );
      if (labels.length > 0) {
        sourceAccountLabels = labels;
      }
    }

    badges[tweetId] = {
      tweetId,
      bookmarked: true,
      isReviewed,
      folders,
      tags,
      ...(sourceAccountLabels ? { sourceAccountLabels } : {}),
    };
  }

  return badges;
}
