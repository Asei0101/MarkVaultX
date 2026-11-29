import {
  db,
  resolveCanonicalAccount,
  toggleBookmarkReviewed,
  upsertAccountInfo,
  upsertSyncedBookmarks,
} from '../db/dexie';
import {
  createFolder,
  createTag,
  deleteBookmarksLocal,
  matchesAccountScope,
  setBookmarkTags,
  toggleBookmarkFolder,
  updateBookmarkStatus,
} from '../db/organization';
import { getAppSettings, setLastActiveAccountId } from '../db/settings';
import { enqueueThumbnailCaching } from '../db/thumbnailer';
import {
  maybeAutoVaultForFolders,
  removeTweetMediaFromVault,
  saveTweetMediaToVault,
} from './mediaDownloader';
import {
  checkComiketHealth,
  maybeAutoSendComiketForFolders,
} from './comiketBridge';
import {
  requestUnbookmarkOnX,
  saveCachedDeleteBookmarkQueryId,
} from './xBookmarkActions';
import {
  SHARED_ACCOUNT_ID,
  type ExtensionMessage,
  type QuickOrganizeStatePayload,
  type SyncBookmarksResponse,
} from '../types';

const DASHBOARD_PATH = 'src/dashboard/index.html';

async function buildQuickOrganizeState(
  accountId: string,
  tweetId: string,
): Promise<QuickOrganizeStatePayload> {
  const [bm, allBookmarks, folders, tags, settings] = await Promise.all([
    db.accountBookmarks.get([accountId, tweetId]),
    db.accountBookmarks.toArray(),
    db.folders.toArray(),
    db.tags.toArray(),
    getAppSettings(),
  ]);

  const effectiveReviewed =
    settings.reviewedScope === 'shared'
      ? allBookmarks.some((b) => b.tweetId === tweetId && b.isReviewed)
      : Boolean(bm?.isReviewed);

  const scopedFolders = folders.filter((f) =>
    matchesAccountScope(f.accountId, accountId),
  );
  const scopedTags = tags.filter((t) =>
    matchesAccountScope(t.accountId, accountId),
  );

  const folderCounts: Record<string, number> = {};
  const tagCounts: Record<string, number> = {};
  for (const b of allBookmarks) {
    if (b.accountId !== accountId || b.status !== 'active') continue;
    for (const fid of b.folderIds) {
      folderCounts[fid] = (folderCounts[fid] ?? 0) + 1;
    }
    for (const tid of b.tagIds) {
      tagCounts[tid] = (tagCounts[tid] ?? 0) + 1;
    }
  }

  return {
    ok: true,
    accountId,
    tweetId,
    folderIds: bm?.folderIds ?? [],
    tagIds: bm?.tagIds ?? [],
    isReviewed: effectiveReviewed,
    folders: scopedFolders,
    tags: scopedTags,
    folderCounts,
    tagCounts,
    folderSortMode: settings.folderSortMode,
    tagSortMode: settings.tagSortMode,
  };
}

async function openOrFocusDashboard(): Promise<void> {
  const dashboardUrl = chrome.runtime.getURL(DASHBOARD_PATH);
  const existingTabs = await chrome.tabs.query({ url: dashboardUrl });

  if (existingTabs.length > 0 && existingTabs[0].id !== undefined) {
    const tab = existingTabs[0];
    await chrome.tabs.update(tab.id!, { active: true });
    if (tab.windowId !== undefined) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
    return;
  }

  await chrome.tabs.create({ url: dashboardUrl });
}

chrome.action.onClicked.addListener(() => {
  void openOrFocusDashboard();
});

chrome.runtime.onMessage.addListener(
  (
    message: ExtensionMessage,
    _sender,
    sendResponse: (response?: unknown) => void,
  ) => {
    if (!message || typeof message.type !== 'string') {
      return false;
    }

    if (message.type === 'OPEN_DASHBOARD') {
      void openOrFocusDashboard().then(() => sendResponse({ ok: true }));
      return true;
    }

    if (message.type === 'UPSERT_ACCOUNT') {
      void (async () => {
        try {
          const saved = await upsertAccountInfo(message.account);
          await setLastActiveAccountId(saved.id);
          sendResponse({ ok: true, accountId: saved.id });
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    if (message.type === 'GET_FALLBACK_ACCOUNT') {
      void (async () => {
        try {
          const accounts = (await db.accounts.toArray())
            .filter((acc) => !acc.id.startsWith('sample_acc_'))
            .sort((a, b) => b.lastSyncedAt - a.lastSyncedAt);
          sendResponse({ ok: true, account: accounts[0] ?? null });
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    if (message.type === 'SYNC_BOOKMARKS') {
      void (async () => {
        try {
          const canonicalAccount = await resolveCanonicalAccount(
            message.account,
          );
          const result = await upsertSyncedBookmarks({
            account: canonicalAccount,
            tweets: message.tweets,
            sortIndexByTweetId: message.sortIndexByTweetId,
            isPaginated: message.isPaginated,
            anchorTweetId: message.anchorTweetId,
            syncedAt: message.syncedAt,
          });
          await setLastActiveAccountId(canonicalAccount.id);

          // 同期レスポンスをブロックせず、バックグラウンドでサムネイルWebPキャッシュを開始
          enqueueThumbnailCaching(message.tweets, 3);

          const response: SyncBookmarksResponse = {
            ok: true,
            addedCount: result.addedCount,
            updatedCount: result.updatedCount,
            totalForAccount: result.totalForAccount,
          };
          sendResponse(response);
        } catch (err) {
          const response: SyncBookmarksResponse = {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          };
          sendResponse(response);
        }
      })();
      return true;
    }

    if (message.type === 'CACHE_THUMBNAILS') {
      void (async () => {
        try {
          const tweets = (await db.tweets.bulkGet(message.tweetIds)).filter(
            (t): t is NonNullable<typeof t> => Boolean(t),
          );
          enqueueThumbnailCaching(tweets, 3);
          sendResponse({ ok: true, queuedCount: tweets.length });
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    if (message.type === 'SAVE_TO_VAULT') {
      void (async () => {
        try {
          const result = await saveTweetMediaToVault(message.tweetId);
          sendResponse({ ok: true, ...result });
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    if (message.type === 'REMOVE_FROM_VAULT') {
      void (async () => {
        try {
          const removedCount = await removeTweetMediaFromVault(message.tweetId);
          sendResponse({ ok: true, removedCount });
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    if (message.type === 'AUTO_VAULT_FOLDERS') {
      void (async () => {
        try {
          const triggered = await maybeAutoVaultForFolders(
            message.folderIds,
            message.tweetId,
          );
          sendResponse({ ok: true, triggered });
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    if (message.type === 'COMIKET_HEALTH_CHECK') {
      void (async () => {
        try {
          const result = await checkComiketHealth(message.baseUrl);
          sendResponse(result);
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            checkedAt: Date.now(),
          });
        }
      })();
      return true;
    }

    if (message.type === 'AUTO_SEND_COMIKET_FOLDERS') {
      void (async () => {
        try {
          const result = await maybeAutoSendComiketForFolders(
            message.accountId,
            message.tweetId,
            message.folderIds,
          );
          sendResponse({ ok: true, ...result });
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    if (message.type === 'UNBOOKMARK_ON_X') {
      void (async () => {
        try {
          const result = await requestUnbookmarkOnX({
            tweetIds: message.tweetIds,
            expectedAccountId: message.expectedAccountId,
          });
          sendResponse(result);
        } catch (err) {
          sendResponse({
            ok: false,
            succeededIds: [],
            failedIds: message.tweetIds,
            reason: 'api_error',
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    if (message.type === 'CACHE_DELETE_BOOKMARK_QID') {
      void saveCachedDeleteBookmarkQueryId(message.queryId).then(() => {
        sendResponse({ ok: true });
      });
      return true;
    }

    if (message.type === 'QUICK_BOOKMARK_INIT') {
      void (async () => {
        try {
          const canonicalAccount = await resolveCanonicalAccount(
            message.account,
          );
          const [existingTweet, existingBm] = await Promise.all([
            db.tweets.get(message.tweet.id),
            db.accountBookmarks.get([canonicalAccount.id, message.tweet.id]),
          ]);
          if (!existingTweet || !existingBm) {
            const targetTweet = existingTweet ?? message.tweet;
            await upsertSyncedBookmarks({
              account: canonicalAccount,
              tweets: [targetTweet],
              syncedAt: Date.now(),
            });
            enqueueThumbnailCaching([targetTweet], 3);
          }
          await setLastActiveAccountId(canonicalAccount.id);
          const state = await buildQuickOrganizeState(
            canonicalAccount.id,
            message.tweet.id,
          );
          sendResponse(state);
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    if (message.type === 'QUICK_ORGANIZE_TOGGLE_FOLDER') {
      void (async () => {
        try {
          const settings = await getAppSettings();
          await toggleBookmarkFolder(
            message.accountId,
            message.tweetId,
            message.folderId,
            {
              markReviewed: message.autoMarkReviewed ?? true,
              reviewedScope: settings.reviewedScope,
            },
          );
          const state = await buildQuickOrganizeState(
            message.accountId,
            message.tweetId,
          );
          sendResponse(state);
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    if (message.type === 'QUICK_ORGANIZE_TOGGLE_TAG') {
      void (async () => {
        try {
          const [settings, bm] = await Promise.all([
            getAppSettings(),
            db.accountBookmarks.get([message.accountId, message.tweetId]),
          ]);
          if (bm) {
            const exists = bm.tagIds.includes(message.tagId);
            const nextTagIds = exists
              ? bm.tagIds.filter((id) => id !== message.tagId)
              : [...bm.tagIds, message.tagId];
            await setBookmarkTags(
              message.accountId,
              message.tweetId,
              nextTagIds,
              {
                markReviewed: !exists && (message.autoMarkReviewed ?? true),
                reviewedScope: settings.reviewedScope,
              },
            );
          }
          const state = await buildQuickOrganizeState(
            message.accountId,
            message.tweetId,
          );
          sendResponse(state);
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    if (message.type === 'QUICK_ORGANIZE_CREATE_AND_ASSIGN') {
      void (async () => {
        try {
          const settings = await getAppSettings();
          const ownerAccountId =
            settings.defaultOrgCreationScope === 'current_account'
              ? message.accountId
              : SHARED_ACCOUNT_ID;

          if (message.kind === 'folder') {
            const created = await createFolder({
              accountId: ownerAccountId,
              name: message.name,
            });
            const bm = await db.accountBookmarks.get([
              message.accountId,
              message.tweetId,
            ]);
            if (bm && !bm.folderIds.includes(created.id)) {
              await toggleBookmarkFolder(
                message.accountId,
                message.tweetId,
                created.id,
                {
                  markReviewed: true,
                  reviewedScope: settings.reviewedScope,
                },
              );
            }
          } else {
            const created = await createTag({
              accountId: ownerAccountId,
              name: message.name,
            });
            const bm = await db.accountBookmarks.get([
              message.accountId,
              message.tweetId,
            ]);
            if (bm) {
              const nextTagIds = bm.tagIds.includes(created.id)
                ? bm.tagIds
                : [...bm.tagIds, created.id];
              await setBookmarkTags(
                message.accountId,
                message.tweetId,
                nextTagIds,
                {
                  markReviewed: true,
                  reviewedScope: settings.reviewedScope,
                },
              );
            }
          }

          const state = await buildQuickOrganizeState(
            message.accountId,
            message.tweetId,
          );
          sendResponse(state);
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    if (message.type === 'QUICK_ORGANIZE_SET_REVIEWED') {
      void (async () => {
        try {
          const settings = await getAppSettings();
          await toggleBookmarkReviewed(
            message.accountId,
            message.tweetId,
            message.isReviewed,
            db,
            { sharedAcrossAccounts: settings.reviewedScope === 'shared' },
          );
          const state = await buildQuickOrganizeState(
            message.accountId,
            message.tweetId,
          );
          sendResponse(state);
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    if (message.type === 'QUICK_CHECK_BOOKMARK_EXISTS') {
      void (async () => {
        try {
          const canonicalAccount = await resolveCanonicalAccount(
            message.account,
          );
          const bm = await db.accountBookmarks.get([
            canonicalAccount.id,
            message.tweetId,
          ]);
          const exists = Boolean(bm && bm.status !== 'trashed');
          sendResponse({
            ok: true,
            exists,
            accountId: canonicalAccount.id,
            tweetId: message.tweetId,
          });
        } catch (err) {
          sendResponse({
            ok: false,
            exists: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    if (message.type === 'QUICK_REMOVE_BOOKMARK') {
      void (async () => {
        try {
          if (message.mode === 'permanent') {
            await deleteBookmarksLocal(
              [{ accountId: message.accountId, tweetId: message.tweetId }],
              { deleteOrphanVaultMedia: true },
            );
          } else {
            await updateBookmarkStatus(
              message.accountId,
              message.tweetId,
              'trashed',
            );
          }
          sendResponse({ ok: true });
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    if (message.type === 'GET_STATS') {
      void (async () => {
        try {
          const [accountCount, tweetCount, accountBookmarkCount] =
            await Promise.all([
              db.accounts.count(),
              db.tweets.count(),
              message.accountId
                ? db.accountBookmarks
                    .where('accountId')
                    .equals(message.accountId)
                    .count()
                : db.accountBookmarks.count(),
            ]);
          sendResponse({
            ok: true,
            accountCount,
            tweetCount,
            accountBookmarkCount,
          });
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    return false;
  },
);
