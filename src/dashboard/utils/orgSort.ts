import type {
  AccountBookmark,
  Folder,
  OrgSortMode,
  Tag,
  TagSortMode,
} from '../../types';

export const TAG_SORT_OPTIONS: ReadonlyArray<{
  value: TagSortMode;
  label: string;
}> = [
  { value: 'custom', label: 'カスタム順' },
  { value: 'by_folder', label: 'フォルダ別' },
  { value: 'recent', label: '最近使用した順' },
  { value: 'count_desc', label: '件数が多い順' },
  { value: 'newest', label: '新しい順' },
  { value: 'name_asc', label: '名前順' },
];

export interface TagFolderGroup {
  key: string;
  folder: Folder | null;
  label: string;
  tags: Tag[];
}

export function groupTagsByFolder(
  tags: Tag[],
  folders: Folder[],
): TagFolderGroup[] {
  if (tags.length === 0) return [];
  const byFolderId = new Map<string, Tag[]>();
  const validFolderIds = new Set<string>();
  for (const folder of folders) {
    validFolderIds.add(folder.id);
    byFolderId.set(folder.id, []);
  }

  const unlinked: Tag[] = [];
  for (const tag of tags) {
    const matchedIds = Array.from(
      new Set((tag.autoFolderIds ?? []).filter((fid) => validFolderIds.has(fid))),
    );
    if (matchedIds.length === 0) {
      unlinked.push(tag);
    } else {
      for (const fid of matchedIds) {
        byFolderId.get(fid)?.push(tag);
      }
    }
  }

  const groups: TagFolderGroup[] = [];
  for (const folder of folders) {
    const groupTags = byFolderId.get(folder.id);
    if (groupTags && groupTags.length > 0) {
      groups.push({
        key: folder.id,
        folder,
        label: folder.name,
        tags: groupTags,
      });
    }
  }

  if (unlinked.length > 0) {
    groups.push({
      key: '__unlinked__',
      folder: null,
      label: '未関連付け',
      tags: unlinked,
    });
  }

  return groups;
}

export function sortFolders(
  folders: Folder[],
  sortMode: OrgSortMode,
  folderCounts: Record<string, number>,
): Folder[] {
  return [...folders].sort((a, b) => {
    if (sortMode === 'recent') {
      const diff = (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0);
      if (diff !== 0) return diff;
      const createdDiff = b.createdAt - a.createdAt;
      return createdDiff !== 0 ? createdDiff : a.order - b.order;
    }
    if (sortMode === 'count_desc') {
      const diff = (folderCounts[b.id] ?? 0) - (folderCounts[a.id] ?? 0);
      return diff !== 0 ? diff : a.order - b.order;
    }
    if (sortMode === 'newest') {
      return b.createdAt - a.createdAt;
    }
    if (sortMode === 'name_asc') {
      return a.name.localeCompare(b.name, 'ja');
    }
    return a.order - b.order;
  });
}

export function sortTags(
  tags: Tag[],
  sortMode: TagSortMode,
  tagCounts: Record<string, number>,
  folders?: Folder[],
): Tag[] {
  const folderRank =
    sortMode === 'by_folder'
      ? new Map((folders ?? []).map((f, idx) => [f.id, idx]))
      : null;

  const getPrimaryFolderRank = (tag: Tag): number => {
    if (!folderRank || !tag.autoFolderIds?.length) {
      return Number.POSITIVE_INFINITY;
    }
    let minRank = Number.POSITIVE_INFINITY;
    for (const fid of tag.autoFolderIds) {
      const r = folderRank.get(fid);
      if (r !== undefined && r < minRank) {
        minRank = r;
      }
    }
    return minRank;
  };

  return [...tags].sort((a, b) => {
    const aOrder = a.order ?? a.createdAt;
    const bOrder = b.order ?? b.createdAt;
    if (sortMode === 'by_folder') {
      const rankA = getPrimaryFolderRank(a);
      const rankB = getPrimaryFolderRank(b);
      if (rankA !== rankB) return rankA - rankB;
      const orderDiff = aOrder - bOrder;
      return orderDiff !== 0 ? orderDiff : a.createdAt - b.createdAt;
    }
    if (sortMode === 'recent') {
      const diff = (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0);
      if (diff !== 0) return diff;
      const createdDiff = b.createdAt - a.createdAt;
      return createdDiff !== 0 ? createdDiff : aOrder - bOrder;
    }
    if (sortMode === 'count_desc') {
      const diff = (tagCounts[b.id] ?? 0) - (tagCounts[a.id] ?? 0);
      return diff !== 0 ? diff : aOrder - bOrder;
    }
    if (sortMode === 'newest') {
      return b.createdAt - a.createdAt;
    }
    if (sortMode === 'name_asc') {
      return a.name.localeCompare(b.name, 'ja');
    }
    return aOrder - bOrder;
  });
}

/**
 * 指定タグが付いたアクティブなブックマークを集計し、
 * 同時に所属しているフォルダ別の共起件数を返す。
 */
export function computeTagFolderCooccurrence(
  tagId: string,
  accountBookmarks: AccountBookmark[],
  resolvedAccountId: string | null,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const bm of accountBookmarks) {
    if (bm.status !== 'active') continue;
    if (resolvedAccountId !== null && bm.accountId !== resolvedAccountId) {
      continue;
    }
    if (!bm.tagIds.includes(tagId)) continue;
    for (const fid of new Set(bm.folderIds)) {
      counts[fid] = (counts[fid] ?? 0) + 1;
    }
  }
  return counts;
}

/**
 * 指定フォルダに所属するアクティブなブックマークを集計し、
 * 同時に付与されているタグ別の共起件数を返す。
 */
export function computeFolderTagCooccurrence(
  folderId: string,
  accountBookmarks: AccountBookmark[],
  resolvedAccountId: string | null,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const bm of accountBookmarks) {
    if (bm.status !== 'active') continue;
    if (resolvedAccountId !== null && bm.accountId !== resolvedAccountId) {
      continue;
    }
    if (!bm.folderIds.includes(folderId)) continue;
    for (const tid of new Set(bm.tagIds)) {
      counts[tid] = (counts[tid] ?? 0) + 1;
    }
  }
  return counts;
}

/**
 * 共起件数の降順（同数は元の並び順を維持）で候補リストを並び替える。
 */
export function sortByCooccurrence<T extends { id: string }>(
  items: T[],
  cooccurrenceCounts: Record<string, number>,
): T[] {
  return [...items].sort(
    (a, b) => (cooccurrenceCounts[b.id] ?? 0) - (cooccurrenceCounts[a.id] ?? 0),
  );
}
