import { describe, expect, it } from 'vitest';
import {
  buildTweetBadgesMap,
  getEffectiveTweetOrgState,
  mergeActiveBookmarksByTweetId,
} from '../sharedOrgScope';
import {
  SHARED_ACCOUNT_ID,
  type AccountBookmark,
  type Folder,
  type Tag,
} from '../../types';

function makeBookmark(
  accountId: string,
  tweetId: string,
  overrides: Partial<AccountBookmark> = {},
): AccountBookmark {
  return {
    accountId,
    tweetId,
    bookmarkedAt: 1000,
    folderIds: [],
    tagIds: [],
    note: '',
    isReviewed: false,
    status: 'active',
    updatedAt: 1000,
    ...overrides,
  };
}

const F_SHARED: Folder = {
  id: 'f_shared',
  accountId: SHARED_ACCOUNT_ID,
  name: 'イラスト',
  color: '#3B82F6',
  autoVaultMedia: false,
  autoSendToComiket: false,
  order: 0,
  createdAt: 100,
  updatedAt: 100,
};

const T_SHARED: Tag = {
  id: 't_shared',
  accountId: SHARED_ACCOUNT_ID,
  name: '久川凪',
  color: '#10B981',
  order: 0,
  createdAt: 100,
  updatedAt: 100,
};

const T_ACC_A: Tag = {
  id: 't_acc_a',
  accountId: 'acc_a',
  name: 'サブメモ',
  color: '#F59E0B',
  order: 1,
  createdAt: 200,
  updatedAt: 200,
};

describe('sharedOrgScope helpers', () => {
  it('shows badges from another account on X when sharedOrgScope is true', () => {
    const bookmarks: AccountBookmark[] = [
      makeBookmark('acc_a', 'tw1', {
        folderIds: ['f_shared'],
        tagIds: ['t_shared', 't_acc_a'],
        isReviewed: true,
      }),
    ];

    const sharedBadges = buildTweetBadgesMap({
      tweetIds: ['tw1'],
      bookmarks,
      allFolders: [F_SHARED],
      allTags: [T_SHARED, T_ACC_A],
      accounts: [
        { id: 'acc_a', handle: 'sub_account', name: 'サブ垢' },
        { id: 'acc_b', handle: 'main_account', name: '本垢' },
      ],
      resolvedAccountId: 'acc_b',
      sharedOrgScope: true,
      reviewedScope: 'shared',
    });

    expect(sharedBadges['tw1']).toBeDefined();
    expect(sharedBadges['tw1'].bookmarked).toBe(true);
    expect(sharedBadges['tw1'].isReviewed).toBe(true);
    expect(sharedBadges['tw1'].folders.map((f) => f.id)).toEqual(['f_shared']);
    expect(sharedBadges['tw1'].tags.map((t) => t.id)).toEqual([
      't_shared',
      't_acc_a',
    ]);
    // ログイン中(acc_b)にはブックマークが無く acc_a にのみ存在するため、アカウント名が付く
    expect(sharedBadges['tw1'].sourceAccountLabels).toEqual(['@sub_account']);

    // ログイン中(acc_b)自身にもブックマークがある場合は、別アカウント名を出さず通常表示のまま
    const ownAlsoBadges = buildTweetBadgesMap({
      tweetIds: ['tw1'],
      bookmarks: [
        ...bookmarks,
        makeBookmark('acc_b', 'tw1', {
          folderIds: ['f_shared'],
          tagIds: ['t_shared'],
        }),
      ],
      allFolders: [F_SHARED],
      allTags: [T_SHARED, T_ACC_A],
      accounts: [
        { id: 'acc_a', handle: 'sub_account', name: 'サブ垢' },
        { id: 'acc_b', handle: 'main_account', name: '本垢' },
      ],
      resolvedAccountId: 'acc_b',
      sharedOrgScope: true,
      reviewedScope: 'shared',
    });
    expect(ownAlsoBadges['tw1'].sourceAccountLabels).toBeUndefined();

    const perAccountBadges = buildTweetBadgesMap({
      tweetIds: ['tw1'],
      bookmarks,
      allFolders: [F_SHARED],
      allTags: [T_SHARED, T_ACC_A],
      resolvedAccountId: 'acc_b',
      sharedOrgScope: false,
      reviewedScope: 'per_account',
    });

    expect(perAccountBadges['tw1']).toBeUndefined();
  });

  it('merges folders and tags across accounts without duplicating tweet entries', () => {
    const bookmarks: AccountBookmark[] = [
      makeBookmark('acc_a', 'tw1', {
        folderIds: ['f_shared'],
        tagIds: ['t_shared'],
        isReviewed: true,
      }),
      makeBookmark('acc_b', 'tw1', {
        folderIds: [],
        tagIds: ['t_acc_a'],
        isReviewed: false,
      }),
      makeBookmark('acc_a', 'tw2', {
        status: 'trashed',
        tagIds: ['t_shared'],
      }),
    ];

    const merged = mergeActiveBookmarksByTweetId(bookmarks);
    expect(merged).toHaveLength(1);
    expect(merged[0].tweetId).toBe('tw1');
    expect(merged[0].folderIds).toEqual(['f_shared']);
    expect(merged[0].tagIds).toEqual(['t_shared', 't_acc_a']);
    expect(merged[0].isReviewed).toBe(true);

    const state = getEffectiveTweetOrgState({
      allBookmarks: bookmarks,
      accountId: 'acc_b',
      tweetId: 'tw1',
      sharedOrgScope: true,
    });
    expect(state.targetBookmarks).toHaveLength(2);
    expect(state.folderIds).toEqual(['f_shared']);
    expect(state.tagIds).toEqual(['t_shared', 't_acc_a']);
  });
});
