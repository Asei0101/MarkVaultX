import type {
  Account,
  AccountBookmark,
  AccountScope,
  ComiketSyncFilter,
  Folder,
  MediaFilter,
  MediaVaultMeta,
  MergedBookmarkItem,
  NavTab,
  ReviewedFilter,
  ReviewedScope,
  SmartFolder,
  SmartFolderMediaType,
  SortBy,
  SortOrder,
  Tag,
  TagFilterMode,
  TweetEntity,
} from '../../types';
import type { ViewStatusMode } from '../store/useDashboardStore';
import {
  hasTweetLink,
  matchesParsedQuery,
  parseSearchQuery,
  type SearchMatchContext,
} from './searchParser';

export interface MonthBookmarkGroup {
  key: string; // YYYY-MM or 'not-vaulted'
  label: string; // e.g. "November 2026" or "Media Vault 未保存"
  items: MergedBookmarkItem[];
}

export interface SelectBookmarksInput {
  accounts: Account[];
  tweets: TweetEntity[];
  accountBookmarks: AccountBookmark[];
  mediaVaultMeta?: MediaVaultMeta[];
  folders?: Folder[];
  tags?: Tag[];
  lastActiveAccountId: string | null;
  accountScope: AccountScope;
  activeTab: NavTab;
  searchQuery: string;
  mediaFilter: MediaFilter;
  smartMediaTypes?: SmartFolderMediaType[];
  vaultOnly?: boolean;
  reviewedFilter?: ReviewedFilter;
  reviewedScope?: ReviewedScope;
  selectedFolderIds?: string[];
  selectedTagIds?: string[];
  tagFilterMode?: TagFilterMode;
  dateFrom?: number | null;
  dateTo?: number | null;
  comiketSyncState?: ComiketSyncFilter;
  comiketEnabled?: boolean;
  viewStatusMode?: ViewStatusMode;
  includeArchived?: boolean;
  showHiddenInSession?: boolean;
  sortBy?: SortBy;
  sortOrder?: SortOrder;
}

/**
 * accountScope に応じて対象となる accountId（または null = 全アカウント統合）を解決する。
 */
export function resolveScopedAccountId(
  accountScope: AccountScope,
  accounts: Account[],
  lastActiveAccountId: string | null,
): string | null {
  if (accountScope.mode === 'all') return null;
  if (accountScope.mode === 'account') return accountScope.accountId;

  if (
    lastActiveAccountId &&
    accounts.some((a) => a.id === lastActiveAccountId)
  ) {
    return lastActiveAccountId;
  }
  if (accounts.length === 0) return null;

  const sorted = [...accounts].sort((a, b) => b.lastSyncedAt - a.lastSyncedAt);
  return sorted[0].id;
}

function matchesMediaFilter(
  tweet: TweetEntity,
  mediaFilter: MediaFilter,
): boolean {
  if (mediaFilter === 'all') return true;
  if (mediaFilter === 'photo') {
    return tweet.media.some((m) => m.type === 'photo');
  }
  if (mediaFilter === 'video') {
    return tweet.media.some(
      (m) => m.type === 'video' || m.type === 'animated_gif',
    );
  }
  if (mediaFilter === 'quote') {
    return Boolean(tweet.quotedPost);
  }
  if (mediaFilter === 'link') {
    return hasTweetLink(tweet);
  }
  return true;
}

function matchesSmartMediaTypes(
  tweet: TweetEntity,
  types: SmartFolderMediaType[],
): boolean {
  if (types.length === 0) return true;
  return types.some((t) => {
    if (t === 'photo') return tweet.media.some((m) => m.type === 'photo');
    if (t === 'video') return tweet.media.some((m) => m.type === 'video');
    if (t === 'animated_gif') {
      return tweet.media.some((m) => m.type === 'animated_gif');
    }
    if (t === 'quote') return Boolean(tweet.quotedPost);
    if (t === 'link') return hasTweetLink(tweet);
    return false;
  });
}

function compareBookmarkRecencyDesc(
  a: AccountBookmark,
  b: AccountBookmark,
): number {
  return b.bookmarkedAt - a.bookmarkedAt;
}

function compareMergedItems(
  a: MergedBookmarkItem,
  b: MergedBookmarkItem,
  sortBy: SortBy,
  sortOrder: SortOrder,
): number {
  const dir = sortOrder === 'desc' ? -1 : 1;
  const fallbackDesc = b.latestBookmarkedAt - a.latestBookmarkedAt;

  if (sortBy === 'createdAt') {
    const diff = (a.tweet.createdAt - b.tweet.createdAt) * dir;
    return diff !== 0 ? diff : fallbackDesc;
  }

  if (sortBy === 'updatedAt') {
    const diff = (a.latestUpdatedAt - b.latestUpdatedAt) * dir;
    return diff !== 0 ? diff : fallbackDesc;
  }

  if (sortBy === 'vaultSavedAt') {
    const aSaved = a.vaultSavedAt;
    const bSaved = b.vaultSavedAt;
    if (aSaved === null && bSaved === null) {
      return fallbackDesc;
    }
    if (aSaved === null) return 1;
    if (bSaved === null) return -1;
    const diff = (aSaved - bSaved) * dir;
    return diff !== 0 ? diff : fallbackDesc;
  }

  // default: bookmarkedAt
  const diff = (a.latestBookmarkedAt - b.latestBookmarkedAt) * dir;
  return diff !== 0 ? diff : b.tweet.createdAt - a.tweet.createdAt;
}

export function mergeAndFilterBookmarks(
  input: SelectBookmarksInput,
): {
  items: MergedBookmarkItem[];
  resolvedAccountId: string | null;
  inboxCount: number;
  scopedTotalCount: number;
  scopedAuthorCount: number;
  scopedNoteCount: number;
  archivedCount: number;
  hiddenCount: number;
  trashedCount: number;
  folderCounts: Record<string, number>;
  tagCounts: Record<string, number>;
  contextualTagCounts: Record<string, number>;
  displayedTagCounts: Record<string, number>;
} {
  const sortBy = input.sortBy ?? 'bookmarkedAt';
  const sortOrder = input.sortOrder ?? 'desc';
  const vaultOnly = input.vaultOnly ?? false;
  const selectedFolderIds = input.selectedFolderIds ?? [];
  const selectedTagIds = input.selectedTagIds ?? [];
  const smartMediaTypes = input.smartMediaTypes ?? [];
  const dateFrom = input.dateFrom ?? null;
  const dateTo = input.dateTo ?? null;
  const comiketSyncState = input.comiketSyncState ?? 'all';
  const comiketEnabled = input.comiketEnabled ?? true;
  const reviewedFilter = input.reviewedFilter ?? 'all';
  const reviewedScope = input.reviewedScope ?? 'shared';
  const viewStatusMode = input.viewStatusMode ?? 'normal';
  const includeArchived = input.includeArchived ?? false;
  const showHiddenInSession = input.showHiddenInSession ?? false;

  const parsedTokens = parseSearchQuery(input.searchQuery);
  const searchContext: SearchMatchContext = {
    folderNameById: new Map((input.folders ?? []).map((f) => [f.id, f.name])),
    tagNameById: new Map((input.tags ?? []).map((t) => [t.id, t.name])),
  };

  const tweetMap = new Map<string, TweetEntity>();
  for (const tweet of input.tweets) {
    tweetMap.set(tweet.id, tweet);
  }

  // tweetId 単位で mediaVaultMeta を集計
  const vaultMap = new Map<
    string,
    { count: number; latestSavedAt: number }
  >();
  for (const meta of input.mediaVaultMeta ?? []) {
    const prev = vaultMap.get(meta.tweetId);
    if (prev) {
      prev.count += 1;
      if (meta.savedAt > prev.latestSavedAt) {
        prev.latestSavedAt = meta.savedAt;
      }
    } else {
      vaultMap.set(meta.tweetId, { count: 1, latestSavedAt: meta.savedAt });
    }
  }

  const resolvedAccountId = resolveScopedAccountId(
    input.accountScope,
    input.accounts,
    input.lastActiveAccountId,
  );

  // 全アカウント共通モード時は、全アカウントの非ゴミ箱レコードから整理済み tweetId を集約
  const sharedReviewedTweetIds = new Set<string>();
  if (reviewedScope === 'shared') {
    for (const bm of input.accountBookmarks) {
      if (bm.status !== 'trashed' && bm.isReviewed) {
        sharedReviewedTweetIds.add(bm.tweetId);
      }
    }
  }

  // まず現在のアカウントスコープで絞り込む
  const allInAccountScope = input.accountBookmarks.filter((b) => {
    if (resolvedAccountId !== null && b.accountId !== resolvedAccountId) {
      return false;
    }
    return tweetMap.has(b.tweetId);
  });

  // ステータス別カウント・Inbox件数・フォルダ/タグ件数（active のみ集計）
  const activeTweetIds = new Set<string>();
  const inboxTweetIds = new Set<string>();
  const activeAuthorKeys = new Set<string>();
  const activeNotedTweetIds = new Set<string>();
  const archivedTweetIds = new Set<string>();
  const hiddenTweetIds = new Set<string>();
  const trashedTweetIds = new Set<string>();
  const activeFoldersByTweet = new Map<string, Set<string>>();
  const activeTagsByTweet = new Map<string, Set<string>>();

  for (const bm of allInAccountScope) {
    if (bm.status === 'active') {
      activeTweetIds.add(bm.tweetId);
      const isItemReviewed =
        reviewedScope === 'shared'
          ? sharedReviewedTweetIds.has(bm.tweetId)
          : bm.isReviewed;
      if (!isItemReviewed) {
        inboxTweetIds.add(bm.tweetId);
      }
      const tweet = tweetMap.get(bm.tweetId);
      if (tweet) {
        const normalizedHandle = tweet.author.handle.trim().toLowerCase();
        const authorKey = normalizedHandle
          ? `handle:${normalizedHandle}`
          : tweet.author.id
            ? `id:${tweet.author.id}`
            : `name:${tweet.author.name.trim().toLowerCase() || 'unknown'}`;
        activeAuthorKeys.add(authorKey);
      }
      if (bm.note.trim().length > 0) {
        activeNotedTweetIds.add(bm.tweetId);
      }
      let fSet = activeFoldersByTweet.get(bm.tweetId);
      if (!fSet) {
        fSet = new Set();
        activeFoldersByTweet.set(bm.tweetId, fSet);
      }
      bm.folderIds.forEach((fid) => fSet!.add(fid));

      let tSet = activeTagsByTweet.get(bm.tweetId);
      if (!tSet) {
        tSet = new Set();
        activeTagsByTweet.set(bm.tweetId, tSet);
      }
      bm.tagIds.forEach((tid) => tSet!.add(tid));
    } else if (bm.status === 'archived') {
      archivedTweetIds.add(bm.tweetId);
    } else if (bm.status === 'hidden') {
      hiddenTweetIds.add(bm.tweetId);
    } else if (bm.status === 'trashed') {
      trashedTweetIds.add(bm.tweetId);
    }
  }

  const folderCounts: Record<string, number> = {};
  for (const fSet of activeFoldersByTweet.values()) {
    for (const fid of fSet) {
      folderCounts[fid] = (folderCounts[fid] ?? 0) + 1;
    }
  }

  const tagCounts: Record<string, number> = {};
  for (const tSet of activeTagsByTweet.values()) {
    for (const tid of tSet) {
      tagCounts[tid] = (tagCounts[tid] ?? 0) + 1;
    }
  }

  // 表示対象の status 判定
  const scopedBookmarks = allInAccountScope.filter((b) => {
    if (viewStatusMode === 'archived') {
      return b.status === 'archived';
    }
    if (viewStatusMode === 'hidden') {
      return b.status === 'hidden';
    }
    if (viewStatusMode === 'trashed') {
      return b.status === 'trashed';
    }
    if (input.activeTab === 'inbox') {
      return b.status === 'active';
    }
    if (b.status === 'active') return true;
    if (b.status === 'archived' && includeArchived) return true;
    if (b.status === 'hidden' && showHiddenInSession) return true;
    return false;
  });

  // tweetId 単位でグルーピング（all 時は重複統合、単一時は 1件）
  const groupedByTweet = new Map<string, AccountBookmark[]>();
  for (const bm of scopedBookmarks) {
    const arr = groupedByTweet.get(bm.tweetId);
    if (arr) {
      arr.push(bm);
    } else {
      groupedByTweet.set(bm.tweetId, [bm]);
    }
  }

  const allMerged: MergedBookmarkItem[] = [];

  for (const [tweetId, bookmarks] of groupedByTweet.entries()) {
    const tweet = tweetMap.get(tweetId);
    if (!tweet) continue;

    const sortedBms = [...bookmarks].sort(compareBookmarkRecencyDesc);
    const primaryBookmark = sortedBms[0];

    const latestUpdatedAt = sortedBms.reduce(
      (max, b) => (b.updatedAt > max ? b.updatedAt : max),
      0,
    );

    const vaultInfo = vaultMap.get(tweetId);
    const vaultMediaCount = vaultInfo?.count ?? 0;
    const vaultSavedAt = vaultInfo ? vaultInfo.latestSavedAt : null;
    const isFullyVaulted =
      tweet.media.length > 0 && vaultMediaCount >= tweet.media.length;

    const effectiveReviewed =
      reviewedScope === 'shared'
        ? sharedReviewedTweetIds.has(tweetId)
        : sortedBms.every((b) => b.isReviewed);

    allMerged.push({
      tweet,
      bookmarks: sortedBms,
      primaryBookmark: sortedBms[0],
      accountIds: sortedBms.map((b) => b.accountId),
      latestBookmarkedAt: primaryBookmark.bookmarkedAt,
      latestSortIndex: primaryBookmark.sortIndex ?? null,
      latestUpdatedAt,
      vaultSavedAt,
      vaultMediaCount,
      isFullyVaulted,
      effectiveReviewed,
    });
  }

  const contextualTagCounts: Record<string, number> = {};
  const displayedTagCounts: Record<string, number> = {};
  const filtered: MergedBookmarkItem[] = [];

  for (const item of allMerged) {
    const isItemReviewed =
      reviewedScope === 'shared'
        ? Boolean(item.effectiveReviewed)
        : item.bookmarks.every((b) => b.isReviewed);
    const hasUnreviewedInScope =
      reviewedScope === 'shared'
        ? !item.effectiveReviewed
        : item.bookmarks.some((b) => !b.isReviewed);

    if (
      viewStatusMode === 'normal' &&
      input.activeTab === 'inbox' &&
      !hasUnreviewedInScope
    ) {
      continue;
    }
    if (
      viewStatusMode === 'normal' &&
      reviewedFilter === 'unreviewed' &&
      !hasUnreviewedInScope
    ) {
      continue;
    }
    if (
      viewStatusMode === 'normal' &&
      reviewedFilter === 'reviewed' &&
      !isItemReviewed
    ) {
      continue;
    }
    if (vaultOnly && item.vaultMediaCount === 0) {
      continue;
    }
    if (selectedFolderIds.length > 0) {
      const itemFolders = new Set(item.bookmarks.flatMap((b) => b.folderIds));
      if (!selectedFolderIds.every((fid) => itemFolders.has(fid))) {
        continue;
      }
    }
    if (!matchesMediaFilter(item.tweet, input.mediaFilter)) {
      continue;
    }
    if (!matchesSmartMediaTypes(item.tweet, smartMediaTypes)) {
      continue;
    }
    if (dateFrom !== null && item.tweet.createdAt < dateFrom) {
      continue;
    }
    if (dateTo !== null && item.tweet.createdAt > dateTo) {
      continue;
    }
    if (comiketEnabled && comiketSyncState !== 'all') {
      const hasComiketExport = item.bookmarks.some((b) =>
        Boolean(b.externalExports?.comiket),
      );
      if (comiketSyncState === 'sent' && !hasComiketExport) continue;
      if (comiketSyncState === 'unsent' && hasComiketExport) continue;
    }
    if (!matchesParsedQuery(item, parsedTokens, searchContext)) {
      continue;
    }

    // タグ絞り込み以外の条件を満たしたアイテムから候補タグ件数を集計
    const itemTags = new Set(item.bookmarks.flatMap((b) => b.tagIds));
    for (const tid of itemTags) {
      contextualTagCounts[tid] = (contextualTagCounts[tid] ?? 0) + 1;
    }

    if (selectedTagIds.length > 0) {
      const tagMode = input.tagFilterMode ?? 'and';
      const matched =
        tagMode === 'and'
          ? selectedTagIds.every((tid) => itemTags.has(tid))
          : selectedTagIds.some((tid) => itemTags.has(tid));
      if (!matched) {
        continue;
      }
    }

    for (const tid of itemTags) {
      displayedTagCounts[tid] = (displayedTagCounts[tid] ?? 0) + 1;
    }
    filtered.push(item);
  }

  filtered.sort((a, b) => compareMergedItems(a, b, sortBy, sortOrder));

  return {
    items: filtered,
    resolvedAccountId,
    inboxCount: inboxTweetIds.size,
    scopedTotalCount: activeTweetIds.size,
    scopedAuthorCount: activeAuthorKeys.size,
    scopedNoteCount: activeNotedTweetIds.size,
    archivedCount: archivedTweetIds.size,
    hiddenCount: hiddenTweetIds.size,
    trashedCount: trashedTweetIds.size,
    folderCounts,
    tagCounts,
    contextualTagCounts,
    displayedTagCounts,
  };
}

const MONTH_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  year: 'numeric',
});

export function groupBookmarksByMonth(
  items: MergedBookmarkItem[],
  sortBy: SortBy = 'bookmarkedAt',
): MonthBookmarkGroup[] {
  const groups = new Map<string, MonthBookmarkGroup>();

  for (const item of items) {
    let timestamp: number | null = item.latestBookmarkedAt;
    if (sortBy === 'createdAt') {
      timestamp = item.tweet.createdAt;
    } else if (sortBy === 'updatedAt') {
      timestamp =
        item.latestUpdatedAt > 0
          ? item.latestUpdatedAt
          : item.latestBookmarkedAt;
    } else if (sortBy === 'vaultSavedAt') {
      timestamp = item.vaultSavedAt;
    }

    if (timestamp === null) {
      const key = 'not-vaulted';
      let group = groups.get(key);
      if (!group) {
        group = {
          key,
          label: 'Vault 未保存',
          items: [],
        };
        groups.set(key, group);
      }
      group.items.push(item);
      continue;
    }

    const date = new Date(timestamp);
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const key = `${year}-${month}`;

    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        label: MONTH_FORMATTER.format(date),
        items: [],
      };
      groups.set(key, group);
    }
    group.items.push(item);
  }

  return Array.from(groups.values());
}

/**
 * スマートフォルダ定義に対する現在の該当件数を算出する。
 */
export function evaluateSmartFolderCount(
  smartFolder: SmartFolder,
  base: Omit<
    SelectBookmarksInput,
    | 'activeTab'
    | 'searchQuery'
    | 'mediaFilter'
    | 'smartMediaTypes'
    | 'selectedFolderIds'
    | 'selectedTagIds'
    | 'dateFrom'
    | 'dateTo'
    | 'reviewedFilter'
    | 'vaultOnly'
    | 'comiketSyncState'
    | 'viewStatusMode'
  >,
): number {
  const effectiveScope: AccountScope =
    base.accountScope.mode === 'all' && smartFolder.accountId
      ? { mode: 'account', accountId: smartFolder.accountId }
      : base.accountScope;

  const res = mergeAndFilterBookmarks({
    ...base,
    accountScope: effectiveScope,
    activeTab: 'bookmarks',
    viewStatusMode: 'normal',
    searchQuery: smartFolder.query,
    mediaFilter: 'all',
    smartMediaTypes: smartFolder.filters.mediaTypes ?? [],
    selectedFolderIds: smartFolder.filters.folderIds ?? [],
    selectedTagIds: smartFolder.filters.tagIds ?? [],
    dateFrom: smartFolder.filters.dateFrom ?? null,
    dateTo: smartFolder.filters.dateTo ?? null,
    reviewedFilter: smartFolder.filters.unreviewedOnly ? 'unreviewed' : 'all',
    vaultOnly: Boolean(smartFolder.filters.vaultOnly),
    comiketSyncState: smartFolder.filters.comiketSyncState ?? 'all',
  });
  return res.items.length;
}
