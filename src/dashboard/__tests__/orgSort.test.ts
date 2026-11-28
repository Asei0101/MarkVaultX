import { describe, expect, it } from 'vitest';
import {
  computeFolderTagCooccurrence,
  computeTagFolderCooccurrence,
  groupTagsByFolder,
  sortByCooccurrence,
  sortFolders,
  sortTags,
} from '../utils/orgSort';
import type { AccountBookmark, Folder, Tag } from '../../types';

const folders: Folder[] = [
  {
    id: 'f1',
    accountId: 'acc1',
    name: 'Beta',
    color: '#3B82F6',
    autoVaultMedia: false,
    autoSendToComiket: false,
    order: 2,
    createdAt: 100,
  },
  {
    id: 'f2',
    accountId: 'acc1',
    name: 'Alpha',
    color: '#10B981',
    autoVaultMedia: false,
    autoSendToComiket: false,
    order: 1,
    createdAt: 300,
  },
  {
    id: 'f3',
    accountId: 'acc1',
    name: 'Gamma',
    color: '#F59E0B',
    autoVaultMedia: false,
    autoSendToComiket: false,
    order: 3,
    createdAt: 200,
  },
];

const tags: Tag[] = [
  { id: 't1', accountId: 'acc1', name: 'Beta', color: '#3B82F6', order: 2, createdAt: 100 },
  { id: 't2', accountId: 'acc1', name: 'Alpha', color: '#10B981', order: 1, createdAt: 300 },
  { id: 't3', accountId: 'acc1', name: 'Gamma', color: '#F59E0B', order: 3, createdAt: 200 },
];

describe('orgSort', () => {
  it('sorts folders by custom, count_desc, newest, and name_asc', () => {
    const counts = { f1: 10, f2: 5, f3: 20 };
    expect(sortFolders(folders, 'custom', counts).map((f) => f.id)).toEqual([
      'f2',
      'f1',
      'f3',
    ]);
    expect(sortFolders(folders, 'count_desc', counts).map((f) => f.id)).toEqual([
      'f3',
      'f1',
      'f2',
    ]);
    expect(sortFolders(folders, 'newest', counts).map((f) => f.id)).toEqual([
      'f2',
      'f3',
      'f1',
    ]);
    expect(sortFolders(folders, 'name_asc', counts).map((f) => f.id)).toEqual([
      'f2',
      'f1',
      'f3',
    ]);
  });

  it('sorts tags by custom, count_desc, newest, and name_asc', () => {
    const counts = { t1: 10, t2: 5, t3: 20 };
    expect(sortTags(tags, 'custom', counts).map((t) => t.id)).toEqual([
      't2',
      't1',
      't3',
    ]);
    expect(sortTags(tags, 'count_desc', counts).map((t) => t.id)).toEqual([
      't3',
      't1',
      't2',
    ]);
    expect(sortTags(tags, 'newest', counts).map((t) => t.id)).toEqual([
      't2',
      't3',
      't1',
    ]);
    expect(sortTags(tags, 'name_asc', counts).map((t) => t.id)).toEqual([
      't2',
      't1',
      't3',
    ]);
  });

  it('sorts folders and tags by recent (lastUsedAt desc with createdAt fallback)', () => {
    const foldersWithRecent: Folder[] = [
      { ...folders[0], lastUsedAt: 500 },
      { ...folders[1] }, // lastUsedAt undefined, createdAt: 300
      { ...folders[2], lastUsedAt: 900 },
    ];
    expect(sortFolders(foldersWithRecent, 'recent', {}).map((f) => f.id)).toEqual([
      'f3',
      'f1',
      'f2',
    ]);

    const tagsWithRecent: Tag[] = [
      { ...tags[0], lastUsedAt: 200 },
      { ...tags[1], lastUsedAt: 800 },
      { ...tags[2] },
    ];
    expect(sortTags(tagsWithRecent, 'recent', {}).map((t) => t.id)).toEqual([
      't2',
      't1',
      't3',
    ]);
  });

  it('sorts and groups tags by linked folders with unlinked group last', () => {
    const orderedFolders = sortFolders(folders, 'custom', {}); // f2, f1, f3
    const linkedTags: Tag[] = [
      { ...tags[0], autoFolderIds: ['f1'] }, // t1 (Beta, order 2) -> f1
      { ...tags[1], autoFolderIds: [] }, // t2 (Alpha, order 1) -> unlinked
      { ...tags[2], autoFolderIds: ['f2', 'f1'] }, // t3 (Gamma, order 3) -> f2 & f1
      {
        id: 't4',
        accountId: 'acc1',
        name: 'Delta',
        color: '#EC4899',
        order: 0,
        createdAt: 400,
        autoFolderIds: ['missing-folder'],
      },
    ];

    expect(
      sortTags(linkedTags, 'by_folder', {}, orderedFolders).map((t) => t.id),
    ).toEqual(['t3', 't1', 't4', 't2']);

    const groups = groupTagsByFolder(
      sortTags(linkedTags, 'custom', {}, orderedFolders),
      orderedFolders,
    );
    expect(groups.map((g) => g.key)).toEqual(['f2', 'f1', '__unlinked__']);
    expect(groups[0]?.tags.map((t) => t.id)).toEqual(['t3']);
    expect(groups[1]?.tags.map((t) => t.id)).toEqual(['t1', 't3']);
    expect(groups[2]?.folder).toBeNull();
    expect(groups[2]?.label).toBe('未関連付け');
    expect(groups[2]?.tags.map((t) => t.id)).toEqual(['t4', 't2']);
    expect(groupTagsByFolder([], orderedFolders)).toEqual([]);
  });

  it('computes tag-folder & folder-tag cooccurrence from active scoped bookmarks and sorts stably', () => {
    const bms: AccountBookmark[] = [
      {
        accountId: 'acc1',
        tweetId: '1',
        bookmarkedAt: 100,
        folderIds: ['f1', 'f2'],
        tagIds: ['t1'],
        note: '',
        isReviewed: false,
        status: 'active',
        updatedAt: 100,
      },
      {
        accountId: 'acc1',
        tweetId: '2',
        bookmarkedAt: 200,
        folderIds: ['f1'],
        tagIds: ['t1', 't3'],
        note: '',
        isReviewed: false,
        status: 'active',
        updatedAt: 200,
      },
      {
        accountId: 'acc1',
        tweetId: '3',
        bookmarkedAt: 300,
        folderIds: ['f1'],
        tagIds: ['t3'],
        note: '',
        isReviewed: false,
        status: 'active',
        updatedAt: 300,
      },
      {
        accountId: 'acc1',
        tweetId: '4',
        bookmarkedAt: 400,
        folderIds: ['f3'],
        tagIds: ['t1'],
        note: '',
        isReviewed: false,
        status: 'trashed', // 非activeは集計しない
        updatedAt: 400,
      },
      {
        accountId: 'acc2',
        tweetId: '5',
        bookmarkedAt: 500,
        folderIds: ['f3'],
        tagIds: ['t1'],
        note: '',
        isReviewed: false,
        status: 'active',
        updatedAt: 500,
      },
    ];

    // acc1 スコープ：t1 の共起は f1: 2, f2: 1（f3 は trashed / 別アカウントなので 0）
    const coFoldersAcc1 = computeTagFolderCooccurrence('t1', bms, 'acc1');
    expect(coFoldersAcc1).toEqual({ f1: 2, f2: 1 });
    expect(
      sortByCooccurrence(sortFolders(folders, 'custom', {}), coFoldersAcc1).map(
        (f) => f.id,
      ),
    ).toEqual(['f1', 'f2', 'f3']);

    // 全アカウントスコープ：f3 に acc2 の active 分が 1 件加算される
    const coFoldersAll = computeTagFolderCooccurrence('t1', bms, null);
    expect(coFoldersAll).toEqual({ f1: 2, f2: 1, f3: 1 });

    // acc1 スコープ：f1 の共起は t1: 2, t3: 2（同数の場合は元の custom 順 t1 -> t3 を維持）
    const coTagsF1 = computeFolderTagCooccurrence('f1', bms, 'acc1');
    expect(coTagsF1).toEqual({ t1: 2, t3: 2 });
    expect(
      sortByCooccurrence(sortTags(tags, 'custom', {}), coTagsF1).map(
        (t) => t.id,
      ),
    ).toEqual(['t1', 't3', 't2']);
  });
});
