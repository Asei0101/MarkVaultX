import { matchesOrgQuery } from './orgSearch';
import type {
  AccountBookmark,
  MergedBookmarkItem,
  TweetEntity,
} from '../../types';

export type AuthorSortBy =
  | 'count_desc'
  | 'latest_bookmarked'
  | 'latest_tweet'
  | 'name_asc';

export type NoteSortBy =
  | 'updated_desc'
  | 'bookmarked_desc'
  | 'created_desc'
  | 'note_length_desc';

export interface AuthorSummary {
  key: string;
  id: string;
  handle: string;
  name: string;
  avatarUrl: string;
  items: MergedBookmarkItem[];
  bookmarkCount: number;
  mediaTweetCount: number;
  vaultedTweetCount: number;
  noteCount: number;
  unreviewedCount: number;
  latestBookmarkedAt: number;
  latestTweetCreatedAt: number;
  topFolderIds: string[];
  topTagIds: string[];
  previewItems: MergedBookmarkItem[];
}

export interface NoteEntry {
  key: string;
  item: MergedBookmarkItem;
  bookmark: AccountBookmark;
  note: string;
  links: string[];
  updatedAt: number;
}

export function getAuthorKey(author: TweetEntity['author']): string {
  const normalizedHandle = author.handle.trim().toLowerCase();
  if (normalizedHandle) return `handle:${normalizedHandle}`;
  if (author.id) return `id:${author.id}`;
  return `name:${author.name.trim().toLowerCase() || 'unknown'}`;
}

function hasAnyMedia(tweet: TweetEntity): boolean {
  return tweet.media.length > 0 || (tweet.quotedPost?.media?.length ?? 0) > 0;
}

function topIdsByFrequency(counts: Map<string, number>, limit: number): string[] {
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([id]) => id);
}

export function aggregateAuthors(
  items: MergedBookmarkItem[],
  opts: { query?: string; sortBy?: AuthorSortBy } = {},
): AuthorSummary[] {
  const query = (opts.query ?? '').trim();
  const sortBy = opts.sortBy ?? 'count_desc';

  const groups = new Map<string, MergedBookmarkItem[]>();
  for (const item of items) {
    const key = getAuthorKey(item.tweet.author);
    const list = groups.get(key);
    if (list) {
      list.push(item);
    } else {
      groups.set(key, [item]);
    }
  }

  const summaries: AuthorSummary[] = [];

  for (const [key, groupItems] of groups.entries()) {
    const sortedByBookmarked = [...groupItems].sort(
      (a, b) =>
        b.latestBookmarkedAt - a.latestBookmarkedAt ||
        b.tweet.createdAt - a.tweet.createdAt,
    );
    const sortedByCreated = [...groupItems].sort(
      (a, b) =>
        b.tweet.createdAt - a.tweet.createdAt ||
        b.latestBookmarkedAt - a.latestBookmarkedAt,
    );

    const latestCreatedAuthor = sortedByCreated[0].tweet.author;
    const latestAvatarItem = sortedByCreated.find(
      (i) => i.tweet.author.avatarUrl.trim().length > 0,
    );

    const folderFreq = new Map<string, number>();
    const tagFreq = new Map<string, number>();
    let mediaTweetCount = 0;
    let vaultedTweetCount = 0;
    let noteCount = 0;
    let unreviewedCount = 0;

    for (const item of groupItems) {
      if (hasAnyMedia(item.tweet)) mediaTweetCount += 1;
      if (item.vaultMediaCount > 0) vaultedTweetCount += 1;
      if (item.bookmarks.some((b) => b.note.trim().length > 0)) noteCount += 1;
      if (item.bookmarks.some((b) => !b.isReviewed)) unreviewedCount += 1;

      const fSet = new Set(item.bookmarks.flatMap((b) => b.folderIds));
      for (const fid of fSet) {
        folderFreq.set(fid, (folderFreq.get(fid) ?? 0) + 1);
      }
      const tSet = new Set(item.bookmarks.flatMap((b) => b.tagIds));
      for (const tid of tSet) {
        tagFreq.set(tid, (tagFreq.get(tid) ?? 0) + 1);
      }
    }

    const previewItems = [
      ...sortedByBookmarked.filter((i) => hasAnyMedia(i.tweet)),
      ...sortedByBookmarked.filter((i) => !hasAnyMedia(i.tweet)),
    ].slice(0, 4);

    const summary: AuthorSummary = {
      key,
      id: latestCreatedAuthor.id,
      handle: latestCreatedAuthor.handle,
      name: latestCreatedAuthor.name,
      avatarUrl:
        latestAvatarItem?.tweet.author.avatarUrl ?? latestCreatedAuthor.avatarUrl,
      items: sortedByBookmarked,
      bookmarkCount: groupItems.length,
      mediaTweetCount,
      vaultedTweetCount,
      noteCount,
      unreviewedCount,
      latestBookmarkedAt: sortedByBookmarked[0].latestBookmarkedAt,
      latestTweetCreatedAt: sortedByCreated[0].tweet.createdAt,
      topFolderIds: topIdsByFrequency(folderFreq, 3),
      topTagIds: topIdsByFrequency(tagFreq, 5),
      previewItems,
    };

    if (query) {
      const matched =
        matchesOrgQuery(summary.name, query) ||
        matchesOrgQuery(summary.handle, query);
      if (!matched) continue;
    }

    summaries.push(summary);
  }

  summaries.sort((a, b) => {
    if (sortBy === 'latest_bookmarked') {
      return (
        b.latestBookmarkedAt - a.latestBookmarkedAt ||
        b.bookmarkCount - a.bookmarkCount
      );
    }
    if (sortBy === 'latest_tweet') {
      return (
        b.latestTweetCreatedAt - a.latestTweetCreatedAt ||
        b.bookmarkCount - a.bookmarkCount
      );
    }
    if (sortBy === 'name_asc') {
      const aLabel = a.name || a.handle;
      const bLabel = b.name || b.handle;
      const cmp = aLabel.localeCompare(bLabel, 'ja');
      return cmp !== 0 ? cmp : b.bookmarkCount - a.bookmarkCount;
    }
    return (
      b.bookmarkCount - a.bookmarkCount ||
      b.latestBookmarkedAt - a.latestBookmarkedAt
    );
  });

  return summaries;
}

export const URL_MATCH_RE =
  /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g;

export function splitTrailingUrlPunctuation(rawUrl: string): {
  url: string;
  trailing: string;
} {
  let url = rawUrl;
  let trailing = '';

  while (url.length > 0) {
    const last = url[url.length - 1];
    if (
      last === '.' ||
      last === ',' ||
      last === ';' ||
      last === ':' ||
      last === '!' ||
      last === '?'
    ) {
      trailing = last + trailing;
      url = url.slice(0, -1);
      continue;
    }
    if (last === ')') {
      const openCount = (url.match(/\(/g) ?? []).length;
      const closeCount = (url.match(/\)/g) ?? []).length;
      if (closeCount > openCount) {
        trailing = last + trailing;
        url = url.slice(0, -1);
        continue;
      }
    }
    if (last === ']') {
      const openCount = (url.match(/\[/g) ?? []).length;
      const closeCount = (url.match(/\]/g) ?? []).length;
      if (closeCount > openCount) {
        trailing = last + trailing;
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }

  return { url, trailing };
}

export function extractNoteLinks(text: string): string[] {
  if (!text) return [];
  const matches = text.match(URL_MATCH_RE);
  if (!matches) return [];
  const unique = new Set<string>();
  for (const raw of matches) {
    const { url } = splitTrailingUrlPunctuation(raw);
    if (url) unique.add(url);
  }
  return Array.from(unique);
}

function matchesNoteQuery(text: string, query: string): boolean {
  if (!text) return false;
  if (matchesOrgQuery(text, query)) return true;
  return text.toLowerCase().includes(query.toLowerCase());
}

export function extractNoteEntries(
  items: MergedBookmarkItem[],
  opts: { query?: string; linksOnly?: boolean; sortBy?: NoteSortBy } = {},
): NoteEntry[] {
  const query = (opts.query ?? '').trim();
  const linksOnly = opts.linksOnly ?? false;
  const sortBy = opts.sortBy ?? 'updated_desc';

  const entries: NoteEntry[] = [];

  for (const item of items) {
    for (const bookmark of item.bookmarks) {
      if (bookmark.note.trim().length === 0) continue;

      const links = extractNoteLinks(bookmark.note);
      if (linksOnly && links.length === 0) continue;

      if (query) {
        const matched =
          matchesNoteQuery(bookmark.note, query) ||
          matchesNoteQuery(item.tweet.text, query) ||
          matchesNoteQuery(item.tweet.author.name, query) ||
          matchesNoteQuery(item.tweet.author.handle, query);
        if (!matched) continue;
      }

      entries.push({
        key: `${bookmark.accountId}::${item.tweet.id}`,
        item,
        bookmark,
        note: bookmark.note,
        links,
        updatedAt:
          bookmark.updatedAt > 0 ? bookmark.updatedAt : bookmark.bookmarkedAt,
      });
    }
  }

  entries.sort((a, b) => {
    if (sortBy === 'bookmarked_desc') {
      return (
        b.bookmark.bookmarkedAt - a.bookmark.bookmarkedAt ||
        b.updatedAt - a.updatedAt
      );
    }
    if (sortBy === 'created_desc') {
      return (
        b.item.tweet.createdAt - a.item.tweet.createdAt ||
        b.updatedAt - a.updatedAt
      );
    }
    if (sortBy === 'note_length_desc') {
      return b.note.length - a.note.length || b.updatedAt - a.updatedAt;
    }
    return (
      b.updatedAt - a.updatedAt ||
      b.bookmark.bookmarkedAt - a.bookmark.bookmarkedAt
    );
  });

  return entries;
}
