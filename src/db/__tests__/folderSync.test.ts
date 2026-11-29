import { describe, expect, it } from 'vitest';
import {
  mergeFolderSyncPayloads,
  type FolderSyncPayload,
} from '../folderSync';
import {
  DEFAULT_APP_SETTINGS,
  extractSyncableSettings,
} from '../settings';
import type { AccountBookmark, Folder, Tag } from '../../types';

const makeFolder = (id: string, name: string): Folder => ({
  id,
  accountId: 'acc1',
  name,
  color: '#3B82F6',
  autoVaultMedia: false,
  autoSendToComiket: false,
  order: 0,
  createdAt: 1000,
});

const makeTag = (id: string, name: string): Tag => ({
  id,
  accountId: 'acc1',
  name,
  color: '#10B981',
  order: 0,
  createdAt: 1000,
});

const makeBookmark = (
  tweetId: string,
  overrides: Partial<AccountBookmark> = {},
): AccountBookmark => ({
  accountId: 'acc1',
  tweetId,
  bookmarkedAt: 1000,
  folderIds: [],
  tagIds: [],
  note: '',
  isReviewed: false,
  status: 'active',
  updatedAt: 1000,
  ...overrides,
});

describe('folderSync mergeFolderSyncPayloads', () => {
  it('merges disjoint bookmarks, folders, and tags cleanly', () => {
    const local: FolderSyncPayload = {
      version: 1,
      exportedAt: 1000,
      accounts: [
        { id: 'acc1', handle: 'one', name: 'One', avatarUrl: '', lastSyncedAt: 1000 },
      ],
      tweets: [],
      accountBookmarks: [makeBookmark('100', { folderIds: ['f1'] })],
      folders: [makeFolder('f1', 'LocalFolder')],
      tags: [makeTag('t1', 'LocalTag')],
      smartFolders: [],
    };
    const remote: FolderSyncPayload = {
      version: 1,
      exportedAt: 2000,
      accounts: [
        { id: 'acc1', handle: 'one', name: 'One', avatarUrl: 'https://a.png', lastSyncedAt: 2000 },
      ],
      tweets: [],
      accountBookmarks: [makeBookmark('200', { tagIds: ['t2'] })],
      folders: [makeFolder('f2', 'RemoteFolder')],
      tags: [makeTag('t2', 'RemoteTag')],
      smartFolders: [],
    };

    const merged = mergeFolderSyncPayloads(local, remote);
    expect(merged.accountBookmarks.map((b) => b.tweetId)).toEqual(['100', '200']);
    expect(merged.folders.map((f) => f.id)).toEqual(['f1', 'f2']);
    expect(merged.tags.map((t) => t.id)).toEqual(['t1', 't2']);
    expect(merged.accounts[0].avatarUrl).toBe('https://a.png');
  });

  it('picks newer updatedAt on conflict and unions folders/tags on equal updatedAt', () => {
    const local: FolderSyncPayload = {
      version: 1,
      exportedAt: 2000,
      accounts: [],
      tweets: [],
      accountBookmarks: [
        makeBookmark('100', { folderIds: ['f_old'], updatedAt: 100 }),
        makeBookmark('200', { folderIds: ['f1'], tagIds: ['t1'], note: 'short', updatedAt: 500 }),
      ],
      folders: [],
      tags: [],
      smartFolders: [],
    };
    const remote: FolderSyncPayload = {
      version: 1,
      exportedAt: 3000,
      accounts: [],
      tweets: [],
      accountBookmarks: [
        makeBookmark('100', { folderIds: ['f_new'], updatedAt: 900 }),
        makeBookmark('200', { folderIds: ['f2'], tagIds: ['t2'], note: 'longer note', updatedAt: 500 }),
      ],
      folders: [],
      tags: [],
      smartFolders: [],
    };

    const merged = mergeFolderSyncPayloads(local, remote);
    const bm100 = merged.accountBookmarks.find((b) => b.tweetId === '100')!;
    const bm200 = merged.accountBookmarks.find((b) => b.tweetId === '200')!;
    expect(bm100.folderIds).toEqual(['f_new']);
    expect(bm200.folderIds).toEqual(['f1', 'f2']);
    expect(bm200.tagIds).toEqual(['t1', 't2']);
    expect(bm200.note).toBe('longer note');
  });

  it('merges mediaVaultMeta when present', () => {
    const local: FolderSyncPayload = {
      version: 1,
      exportedAt: 1000,
      accounts: [],
      tweets: [],
      accountBookmarks: [],
      folders: [],
      tags: [],
      smartFolders: [],
      mediaVaultMeta: [
        { key: '100_0', tweetId: '100', mediaIndex: 0, opfsPath: 'vault/100_0.jpg', mimeType: 'image/jpeg', sizeBytes: 100, savedAt: 1000 },
      ],
    };
    const remote: FolderSyncPayload = {
      version: 1,
      exportedAt: 2000,
      accounts: [],
      tweets: [],
      accountBookmarks: [],
      folders: [],
      tags: [],
      smartFolders: [],
      mediaVaultMeta: [
        { key: '200_0', tweetId: '200', mediaIndex: 0, opfsPath: 'vault/200_0.mp4', mimeType: 'video/mp4', sizeBytes: 500, savedAt: 2000 },
      ],
    };

    const merged = mergeFolderSyncPayloads(local, remote);
    expect(merged.mediaVaultMeta?.map((m) => m.key)).toEqual(['100_0', '200_0']);
  });

  it('merges settings preferring newer settingsUpdatedAt and combining swipeSlotsByAccount', () => {
    const baseSyncable = extractSyncableSettings(DEFAULT_APP_SETTINGS);
    const local: FolderSyncPayload = {
      version: 1,
      exportedAt: 1000,
      accounts: [],
      tweets: [],
      accountBookmarks: [],
      folders: [],
      tags: [],
      smartFolders: [],
      settingsUpdatedAt: 100,
      settings: {
        ...baseSyncable,
        columnWidth: 'narrow',
        swipeSlotsByAccount: {
          acc1: {
            left: { type: 'skip' },
            right: { type: 'archive' },
            up: { type: 'mark_reviewed' },
            down: { type: 'hide' },
          },
        },
      },
    };
    const remote: FolderSyncPayload = {
      version: 1,
      exportedAt: 2000,
      accounts: [],
      tweets: [],
      accountBookmarks: [],
      folders: [],
      tags: [],
      smartFolders: [],
      settingsUpdatedAt: 500,
      settings: {
        ...baseSyncable,
        columnWidth: 'xwide',
        showMonthHeaders: false,
        swipeSlotsByAccount: {
          acc2: {
            left: { type: 'hide' },
            right: { type: 'mark_reviewed' },
            up: { type: 'skip' },
            down: { type: 'archive' },
          },
        },
      },
    };

    const merged = mergeFolderSyncPayloads(local, remote);
    expect(merged.settingsUpdatedAt).toBe(500);
    expect(merged.settings?.columnWidth).toBe('xwide');
    expect(merged.settings?.showMonthHeaders).toBe(false);
    expect(merged.settings?.swipeSlotsByAccount.acc1).toBeDefined();
    expect(merged.settings?.swipeSlotsByAccount.acc2).toBeDefined();
  });

  it('prevents pristine auto-synced bookmarks from overwriting reviewed state across browsers, while respecting explicit newer toggles', () => {
    const localReviewed = makeBookmark('100', {
      isReviewed: true,
      bookmarkedAt: 1000,
      updatedAt: 2000,
    });
    // 別ブラウザで後から X 同期しただけの未編集レコード（updatedAt: 0 や bookmarkedAt と同値の新しい時刻）
    const remotePristineZero = makeBookmark('100', {
      isReviewed: false,
      bookmarkedAt: 9000,
      updatedAt: 0,
    });
    const remotePristineSameTs = makeBookmark('100', {
      isReviewed: false,
      bookmarkedAt: 9000,
      updatedAt: 9000,
    });

    const resZero = mergeFolderSyncPayloads(
      {
        version: 1,
        exportedAt: 2000,
        accounts: [],
        tweets: [],
        accountBookmarks: [localReviewed],
        folders: [],
        tags: [],
        smartFolders: [],
      },
      {
        version: 1,
        exportedAt: 9500,
        accounts: [],
        tweets: [],
        accountBookmarks: [remotePristineZero],
        folders: [],
        tags: [],
        smartFolders: [],
      },
    );
    expect(resZero.accountBookmarks[0].isReviewed).toBe(true);

    const resSameTs = mergeFolderSyncPayloads(
      {
        version: 1,
        exportedAt: 2000,
        accounts: [],
        tweets: [],
        accountBookmarks: [localReviewed],
        folders: [],
        tags: [],
        smartFolders: [],
      },
      {
        version: 1,
        exportedAt: 9500,
        accounts: [],
        tweets: [],
        accountBookmarks: [remotePristineSameTs],
        folders: [],
        tags: [],
        smartFolders: [],
      },
    );
    expect(resSameTs.accountBookmarks[0].isReviewed).toBe(true);

    // ユーザーが明示的に「未整理」へ戻した場合は updatedAt > bookmarkedAt + 60s かつより新しいため反映される
    const remoteExplicitUnreview = makeBookmark('100', {
      isReviewed: false,
      bookmarkedAt: 1000,
      updatedAt: 200_000,
    });
    const resExplicit = mergeFolderSyncPayloads(
      {
        version: 1,
        exportedAt: 2000,
        accounts: [],
        tweets: [],
        accountBookmarks: [localReviewed],
        folders: [],
        tags: [],
        smartFolders: [],
      },
      {
        version: 1,
        exportedAt: 210_000,
        accounts: [],
        tweets: [],
        accountBookmarks: [remoteExplicitUnreview],
        folders: [],
        tags: [],
        smartFolders: [],
      },
    );
    expect(resExplicit.accountBookmarks[0].isReviewed).toBe(false);
  });

  it('propagates bookmark, folder, tag, and smartFolder deletions via tombstones and revives if re-saved later', () => {
    const localWithTombstones: FolderSyncPayload = {
      version: 1,
      exportedAt: 5000,
      accounts: [],
      tweets: [],
      accountBookmarks: [
        makeBookmark('200', { folderIds: ['f_del', 'f_keep'], tagIds: ['t_del', 't_keep'], updatedAt: 1000 }),
        makeBookmark('300', { bookmarkedAt: 6000, updatedAt: 6000 }), // 削除(4000)より後に再取得/復元された
      ],
      folders: [makeFolder('f_keep', 'KeepFolder')],
      tags: [makeTag('t_keep', 'KeepTag')],
      smartFolders: [],
      tombstones: [
        { key: 'bookmark:acc1::100', kind: 'bookmark', entityKey: 'acc1::100', deletedAt: 4000 },
        { key: 'bookmark:acc1::300', kind: 'bookmark', entityKey: 'acc1::300', deletedAt: 4000 },
        { key: 'folder:f_del', kind: 'folder', entityKey: 'f_del', deletedAt: 4000 },
        { key: 'tag:t_del', kind: 'tag', entityKey: 't_del', deletedAt: 4000 },
        { key: 'smartFolder:sf_del', kind: 'smartFolder', entityKey: 'sf_del', deletedAt: 4000 },
      ],
    };

    const remoteStale: FolderSyncPayload = {
      version: 1,
      exportedAt: 4500,
      accounts: [],
      tweets: [],
      accountBookmarks: [
        makeBookmark('100', { bookmarkedAt: 1000, updatedAt: 2000 }),
        makeBookmark('200', { folderIds: ['f_del'], tagIds: ['t_del'], updatedAt: 500 }),
      ],
      folders: [makeFolder('f_del', 'DeletedFolder')],
      tags: [makeTag('t_del', 'DeletedTag')],
      smartFolders: [
        { id: 'sf_del', accountId: 'acc1', name: 'DeletedSmart', query: 'has:media', filters: {}, createdAt: 1000 },
      ],
    };

    const merged = mergeFolderSyncPayloads(localWithTombstones, remoteStale);

    // 100 は復活しない、200 の削除済みフォルダ・タグ参照も除去、300 は再保存時刻の方が新しいので生存
    expect(merged.accountBookmarks.map((b) => b.tweetId)).toEqual(['200', '300']);
    const bm200 = merged.accountBookmarks.find((b) => b.tweetId === '200')!;
    expect(bm200.folderIds).toEqual(['f_keep']);
    expect(bm200.tagIds).toEqual(['t_keep']);

    expect(merged.folders.map((f) => f.id)).toEqual(['f_keep']);
    expect(merged.tags.map((t) => t.id)).toEqual(['t_keep']);
    expect(merged.smartFolders).toEqual([]);

    // 300 の古い tombstone は除去され、他の tombstone は他ブラウザ伝播用に保持される
    expect(merged.tombstones?.map((t) => t.key).sort()).toEqual([
      'bookmark:acc1::100',
      'folder:f_del',
      'smartFolder:sf_del',
      'tag:t_del',
    ]);
  });

  it('syncs Tag.autoFolderIds across devices using item updatedAt and prunes tombstoned folders', () => {
    const localTagUpdatedLater: Tag = {
      ...makeTag('t1', 'LocalUpdated'),
      autoFolderIds: ['f1', 'f_del'],
      updatedAt: 5000,
    };
    const remoteTagStale: Tag = {
      ...makeTag('t1', 'RemoteStale'),
      autoFolderIds: ['f2'],
      updatedAt: 2000,
    };

    const localTagStale: Tag = {
      ...makeTag('t2', 'LocalStale'),
      autoFolderIds: ['f1'],
      updatedAt: 1000,
    };
    const remoteTagClearedNewer: Tag = {
      ...makeTag('t2', 'RemoteCleared'),
      autoFolderIds: [],
      updatedAt: 9000,
    };

    // ローカルの exportedAt がリモートより大きくても、t2 はリモートの updatedAt(9000) が新しいため上書きされる
    const merged = mergeFolderSyncPayloads(
      {
        version: 1,
        exportedAt: 100_000,
        accounts: [],
        tweets: [],
        accountBookmarks: [],
        folders: [makeFolder('f1', 'F1'), makeFolder('f2', 'F2')],
        tags: [localTagUpdatedLater, localTagStale],
        smartFolders: [],
        tombstones: [
          {
            key: 'folder:f_del',
            kind: 'folder',
            entityKey: 'f_del',
            deletedAt: 6000,
          },
        ],
      },
      {
        version: 1,
        exportedAt: 50_000,
        accounts: [],
        tweets: [],
        accountBookmarks: [],
        folders: [makeFolder('f_del', 'Deleted')],
        tags: [remoteTagStale, remoteTagClearedNewer],
        smartFolders: [],
      },
    );

    const t1 = merged.tags.find((t) => t.id === 't1')!;
    const t2 = merged.tags.find((t) => t.id === 't2')!;
    // t1 はローカルの方が新しい (5000 > 2000) が、削除済み f_del は autoFolderIds から除去される
    expect(t1.autoFolderIds).toEqual(['f1']);
    // t2 はリモートの明示解除 (updatedAt 9000 > 1000) が反映される
    expect(t2.autoFolderIds).toEqual([]);
    expect(t2.name).toBe('RemoteCleared');

    // updatedAt が双方未設定のレガシーデータでは autoFolderIds をユニオン保持する
    const legacyMerged = mergeFolderSyncPayloads(
      {
        version: 1,
        exportedAt: 2000,
        accounts: [],
        tweets: [],
        accountBookmarks: [],
        folders: [],
        tags: [{ ...makeTag('t_legacy', 'Legacy'), autoFolderIds: ['f1'] }],
        smartFolders: [],
      },
      {
        version: 1,
        exportedAt: 3000,
        accounts: [],
        tweets: [],
        accountBookmarks: [],
        folders: [],
        tags: [{ ...makeTag('t_legacy', 'Legacy'), autoFolderIds: ['f2'] }],
        smartFolders: [],
      },
    );
    expect(legacyMerged.tags[0]?.autoFolderIds).toEqual(['f1', 'f2']);
  });

  it('preserves quotedPost when merging a newer tweet payload where quotedPost was dropped', () => {
    const olderWithQuote = {
      id: '9001',
      url: 'https://x.com/u/status/9001',
      author: {
        id: 'u1',
        name: 'User',
        handle: 'u',
        avatarUrl: 'https://pbs.twimg.com/a.jpg',
      },
      text: '本文',
      media: [],
      quotedPost: {
        id: '8001',
        authorName: 'Quoted',
        authorHandle: 'q',
        text: '削除前の引用テキスト',
        url: 'https://x.com/q/status/8001',
      },
      hasMedia: false,
      hasThread: false,
      createdAt: 1000,
      fetchedAt: 2000,
    };
    const newerWithoutQuote = {
      ...olderWithQuote,
      quotedPost: undefined,
      fetchedAt: 5000,
    };

    const merged = mergeFolderSyncPayloads(
      {
        version: 1,
        exportedAt: 2000,
        accounts: [],
        tweets: [olderWithQuote],
        accountBookmarks: [],
        folders: [],
        tags: [],
        smartFolders: [],
      },
      {
        version: 1,
        exportedAt: 5000,
        accounts: [],
        tweets: [newerWithoutQuote],
        accountBookmarks: [],
        folders: [],
        tags: [],
        smartFolders: [],
      },
    );

    expect(merged.tweets).toHaveLength(1);
    expect(merged.tweets[0].quotedPost?.id).toBe('8001');
    expect(merged.tweets[0].quotedPost?.text).toBe('削除前の引用テキスト');
    expect(merged.tweets[0].fetchedAt).toBe(5000);
  });
});
