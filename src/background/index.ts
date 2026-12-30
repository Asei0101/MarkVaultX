import {
  db,
  mergeTweetEntity,
  resolveCanonicalAccount,
  toggleBookmarkReviewed,
  upsertAccountInfo,
  upsertSyncedBookmarks,
} from '../db/dexie';
import {
  addFoldersToBookmarks,
  addTagsToBookmarks,
  createFolder,
  createTag,
  deleteBookmarksLocal,
  matchesAccountScope,
  setBookmarkTags,
  toggleBookmarkFolder,
  updateBookmarkStatus,
} from '../db/organization';
import {
  getAppSettings,
  getLastActiveAccountId,
  setLastActiveAccountId,
} from '../db/settings';
import { enqueueThumbnailCaching } from '../db/thumbnailer';
import {
  buildAiRagContext,
  computeOrgRecommendations,
  mergeRecommendationsWithAi,
  RECOMMENDATION_REASON_LABELS,
  toQuickRecommendedItems,
} from '../dashboard/utils/orgRecommendations';
import { isPlayableVideoUrl } from '../content/graphqlParser';
import {
  getCachedAiSuggestion,
  isAiSuggestConfigured,
  runAiSuggestForTweet,
  testAiSuggestConnection,
} from './aiSuggest';
import {
  clearLocalEmbeddings,
  getLocalEmbeddingStatus,
  indexAllLocalEmbeddings,
  querySemanticMatchesForTweet,
} from './embeddingManager';
import {
  buildTweetBadgesMap,
  getEffectiveTweetOrgState,
  isSharedOrgScope,
  mergeActiveBookmarksByTweetId,
} from './sharedOrgScope';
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
  type GetTweetBadgesBatchResponse,
  type QuickOrganizeStatePayload,
  type SyncBookmarksResponse,
} from '../types';

const DASHBOARD_PATH = 'src/dashboard/index.html';

async function buildQuickOrganizeState(
  accountId: string,
  tweetId: string,
): Promise<QuickOrganizeStatePayload> {
  const [bm, allBookmarks, allTweets, folders, tags, settings] =
    await Promise.all([
      db.accountBookmarks.get([accountId, tweetId]),
      db.accountBookmarks.toArray(),
      db.tweets.toArray(),
      db.folders.toArray(),
      db.tags.toArray(),
      getAppSettings(),
    ]);

  const sharedMode = isSharedOrgScope(settings);
  const effectiveOrg = getEffectiveTweetOrgState({
    allBookmarks,
    accountId,
    tweetId,
    sharedOrgScope: sharedMode,
  });
  const effectiveFolderIds = effectiveOrg.folderIds;
  const effectiveTagIds = effectiveOrg.tagIds;

  const effectiveReviewed =
    settings.reviewedScope === 'shared' || sharedMode
      ? allBookmarks.some(
          (b) => b.tweetId === tweetId && b.status !== 'trashed' && b.isReviewed,
        )
      : Boolean(bm?.isReviewed);

  const scopedFolders = folders.filter(
    (f) =>
      matchesAccountScope(f.accountId, accountId) ||
      (sharedMode && effectiveFolderIds.includes(f.id)),
  );
  const scopedTags = tags.filter(
    (t) =>
      matchesAccountScope(t.accountId, accountId) ||
      (sharedMode && effectiveTagIds.includes(t.id)),
  );

  const folderCounts: Record<string, number> = {};
  const tagCounts: Record<string, number> = {};
  const scopedBookmarks = sharedMode
    ? mergeActiveBookmarksByTweetId(allBookmarks)
    : allBookmarks.filter((b) => b.accountId === accountId);
  for (const b of scopedBookmarks) {
    if (b.status !== 'active') continue;
    for (const fid of b.folderIds) {
      folderCounts[fid] = (folderCounts[fid] ?? 0) + 1;
    }
    for (const tid of b.tagIds) {
      tagCounts[tid] = (tagCounts[tid] ?? 0) + 1;
    }
  }

  const tweetsById = new Map(allTweets.map((t) => [t.id, t]));
  const targetTweet = tweetsById.get(tweetId) ?? null;

  const semanticMatches =
    targetTweet && settings.localEmbedding.enabled
      ? await querySemanticMatchesForTweet({
          tweet: targetTweet,
          settings: settings.localEmbedding,
          allowOnDemandEmbed: true,
        }).catch(() => ({
          neighbors: [],
          folderScores: {},
          tagScores: {},
        }))
      : { neighbors: [], folderScores: {}, tagScores: {} };

  const localRecommendations = computeOrgRecommendations({
    bookmarks: scopedBookmarks,
    currentFolderIds: effectiveFolderIds,
    currentTagIds: effectiveTagIds,
    folders: scopedFolders,
    tags: scopedTags,
    targetTweet,
    tweetsById,
    excludeTweetId: tweetId,
    maxFolders: 3,
    maxTags: 5,
    semanticNeighbors: semanticMatches.neighbors,
    semanticFolderScores: semanticMatches.folderScores,
    semanticTagScores: semanticMatches.tagScores,
  });

  const aiEnabled = isAiSuggestConfigured(settings.aiSuggest);
  const cachedAi =
    aiEnabled && targetTweet
      ? getCachedAiSuggestion(
          targetTweet.id,
          settings.aiSuggest,
          scopedFolders,
          scopedTags,
        )
      : null;

  const recommendations = cachedAi
    ? mergeRecommendationsWithAi({
        local: localRecommendations,
        ai: cachedAi,
        folders: scopedFolders,
        tags: scopedTags,
        currentFolderIds: effectiveFolderIds,
        currentTagIds: effectiveTagIds,
        maxFolders: 3,
        maxTags: 5,
      })
    : localRecommendations;

  const quickRecs = toQuickRecommendedItems(recommendations);

  const recommendedFolderReasons: Record<string, string> = {};
  for (const rec of recommendations.recommendedFolders) {
    recommendedFolderReasons[rec.folder.id] =
      RECOMMENDATION_REASON_LABELS[rec.reason];
  }
  const recommendedTagReasons: Record<string, string> = {};
  for (const rec of recommendations.recommendedTags) {
    recommendedTagReasons[rec.tag.id] = RECOMMENDATION_REASON_LABELS[rec.reason];
  }

  const mediaTypes = (targetTweet?.media ?? []).map((m) => m.type);
  const hasPlayableVideo = (targetTweet?.media ?? []).some(
    (m) =>
      (m.type === 'video' || m.type === 'animated_gif') &&
      isPlayableVideoUrl(m.url),
  );
  const previewThumb =
    targetTweet?.media?.[0]?.thumbnailUrl ||
    targetTweet?.media?.[0]?.url ||
    targetTweet?.quotedPost?.media?.[0]?.thumbnailUrl ||
    undefined;

  return {
    ok: true,
    accountId,
    tweetId,
    folderIds: effectiveFolderIds,
    tagIds: effectiveTagIds,
    isReviewed: effectiveReviewed,
    folders: scopedFolders,
    tags: scopedTags,
    folderCounts,
    tagCounts,
    folderSortMode: settings.folderSortMode,
    tagSortMode: settings.tagSortMode,
    recommendedFolderIds: recommendations.recommendedFolders.map(
      (r) => r.folder.id,
    ),
    recommendedTagIds: recommendations.recommendedTags.map((r) => r.tag.id),
    recommendedFolderReasons,
    recommendedTagReasons,
    recommendedFolders: quickRecs.recommendedFolders,
    recommendedTags: quickRecs.recommendedTags,
    aiSuggestEnabled: aiEnabled,
    aiTriggerMode: settings.aiSuggest.triggerMode,
    aiApplied: Boolean(cachedAi),
    tweetSummary: targetTweet
      ? {
          authorName: targetTweet.author.name,
          authorHandle:
            targetTweet.author.handle &&
            targetTweet.author.handle !== 'unknown'
              ? targetTweet.author.handle
              : undefined,
          authorAvatarUrl: targetTweet.author.avatarUrl || undefined,
          text: targetTweet.text,
          thumbnailUrl: previewThumb,
          mediaTypes,
          hasQuotedPost: Boolean(targetTweet.quotedPost),
          hasPlayableVideo,
        }
      : undefined,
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
          const settings = await getAppSettings();
          const result = await checkComiketHealth(message.baseUrl, {
            apiToken: settings.comiketIntegration.apiToken,
          });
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
          const [existingTweet, existingBm, settings, sameTweetBms] =
            await Promise.all([
              db.tweets.get(message.tweet.id),
              db.accountBookmarks.get([canonicalAccount.id, message.tweet.id]),
              getAppSettings(),
              db.accountBookmarks
                .where('tweetId')
                .equals(message.tweet.id)
                .toArray(),
            ]);
          const sharedMode = isSharedOrgScope(settings);
          const otherActiveBms = sameTweetBms.filter(
            (b) => b.accountId !== canonicalAccount.id && b.status !== 'trashed',
          );
          const mergedTweet = mergeTweetEntity(existingTweet, message.tweet);
          let stateAccountId = canonicalAccount.id;

          if (!existingBm) {
            if (
              !message.bumpOnExisting &&
              sharedMode &&
              otherActiveBms.length > 0
            ) {
              // 他アカウントでブックマーク済みのバッジから開いた場合は新規ブクマを作らず既存側で仕分け
              await db.tweets.put(mergedTweet);
              stateAccountId = otherActiveBms[0].accountId;
            } else {
              await upsertSyncedBookmarks({
                account: canonicalAccount,
                tweets: [mergedTweet],
                syncedAt: Date.now(),
              });
              if (sharedMode && otherActiveBms.length > 0) {
                const inheritedFolderIds = Array.from(
                  new Set(otherActiveBms.flatMap((b) => b.folderIds)),
                );
                const inheritedTagIds = Array.from(
                  new Set(otherActiveBms.flatMap((b) => b.tagIds)),
                );
                const inheritedReviewed = otherActiveBms.some(
                  (b) => b.isReviewed,
                );
                if (
                  inheritedFolderIds.length > 0 ||
                  inheritedTagIds.length > 0 ||
                  inheritedReviewed
                ) {
                  await db.accountBookmarks.update(
                    [canonicalAccount.id, message.tweet.id],
                    {
                      folderIds: inheritedFolderIds,
                      tagIds: inheritedTagIds,
                      isReviewed: inheritedReviewed,
                      updatedAt: Date.now(),
                    },
                  );
                }
              }
            }
          } else {
            await db.tweets.put(mergedTweet);
            if (message.bumpOnExisting) {
              const now = Date.now();
              const accountBms = await db.accountBookmarks
                .where('accountId')
                .equals(canonicalAccount.id)
                .toArray();
              let maxBookmarkedAt = 0;
              for (const b of accountBms) {
                if (b.bookmarkedAt > maxBookmarkedAt) {
                  maxBookmarkedAt = b.bookmarkedAt;
                }
              }
              const nextBookmarkedAt =
                maxBookmarkedAt >= now ? maxBookmarkedAt + 10 : now;
              const changes: Partial<typeof existingBm> = {
                bookmarkedAt: nextBookmarkedAt,
              };
              if (existingBm.status === 'trashed') {
                changes.status = 'active';
                changes.updatedAt = now;
              }
              await db.accountBookmarks.update(
                [canonicalAccount.id, message.tweet.id],
                changes,
              );
            }
          }
          enqueueThumbnailCaching([mergedTweet], 3);
          await setLastActiveAccountId(canonicalAccount.id);
          const state = await buildQuickOrganizeState(
            stateAccountId,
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

    if (message.type === 'QUICK_ENRICH_TWEET') {
      void (async () => {
        try {
          const existingTweet = await db.tweets.get(message.tweet.id);
          const mergedTweet = mergeTweetEntity(existingTweet, message.tweet);
          await db.tweets.put(mergedTweet);
          enqueueThumbnailCaching([mergedTweet], 3);

          const bm = await db.accountBookmarks.get([
            message.accountId,
            mergedTweet.id,
          ]);
          if (bm && bm.folderIds.length > 0) {
            void maybeAutoVaultForFolders(bm.folderIds, mergedTweet.id);
          }

          const state = await buildQuickOrganizeState(
            message.accountId,
            mergedTweet.id,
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
          const [settings, sameTweetBms] = await Promise.all([
            getAppSettings(),
            db.accountBookmarks
              .where('tweetId')
              .equals(message.tweetId)
              .toArray(),
          ]);
          const sharedMode = isSharedOrgScope(settings);
          if (sharedMode) {
            const targets = sameTweetBms.filter((b) => b.status !== 'trashed');
            const currentlyHas = targets.some((b) =>
              b.folderIds.includes(message.folderId),
            );
            if (currentlyHas) {
              for (const t of targets) {
                if (t.folderIds.includes(message.folderId)) {
                  await toggleBookmarkFolder(
                    t.accountId,
                    t.tweetId,
                    message.folderId,
                    {
                      markReviewed: false,
                      reviewedScope: settings.reviewedScope,
                    },
                  );
                }
              }
            } else if (targets.length > 0) {
              await addFoldersToBookmarks(
                targets.map((t) => ({
                  accountId: t.accountId,
                  tweetId: t.tweetId,
                })),
                [message.folderId],
                {
                  markReviewed: message.autoMarkReviewed ?? true,
                  reviewedScope: settings.reviewedScope,
                },
              );
            }
          } else {
            await toggleBookmarkFolder(
              message.accountId,
              message.tweetId,
              message.folderId,
              {
                markReviewed: message.autoMarkReviewed ?? true,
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

    if (message.type === 'QUICK_ORGANIZE_TOGGLE_TAG') {
      void (async () => {
        try {
          const [settings, sameTweetBms] = await Promise.all([
            getAppSettings(),
            db.accountBookmarks
              .where('tweetId')
              .equals(message.tweetId)
              .toArray(),
          ]);
          const sharedMode = isSharedOrgScope(settings);
          if (sharedMode) {
            const targets = sameTweetBms.filter((b) => b.status !== 'trashed');
            const currentlyHas = targets.some((b) =>
              b.tagIds.includes(message.tagId),
            );
            if (currentlyHas) {
              for (const t of targets) {
                if (t.tagIds.includes(message.tagId)) {
                  await setBookmarkTags(
                    t.accountId,
                    t.tweetId,
                    t.tagIds.filter((id) => id !== message.tagId),
                    {
                      markReviewed: false,
                      reviewedScope: settings.reviewedScope,
                    },
                  );
                }
              }
            } else if (targets.length > 0) {
              await addTagsToBookmarks(
                targets.map((t) => ({
                  accountId: t.accountId,
                  tweetId: t.tweetId,
                })),
                [message.tagId],
                {
                  markReviewed: message.autoMarkReviewed ?? true,
                  reviewedScope: settings.reviewedScope,
                },
              );
            }
          } else {
            const bm = sameTweetBms.find(
              (b) => b.accountId === message.accountId,
            );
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
          const [settings, sameTweetBms] = await Promise.all([
            getAppSettings(),
            db.accountBookmarks
              .where('tweetId')
              .equals(message.tweetId)
              .toArray(),
          ]);
          const sharedMode = isSharedOrgScope(settings);
          const ownerAccountId = sharedMode
            ? SHARED_ACCOUNT_ID
            : message.accountId;
          const targets = sharedMode
            ? sameTweetBms
                .filter((b) => b.status !== 'trashed')
                .map((b) => ({ accountId: b.accountId, tweetId: b.tweetId }))
            : [{ accountId: message.accountId, tweetId: message.tweetId }];

          if (message.kind === 'folder') {
            const created = await createFolder({
              accountId: ownerAccountId,
              name: message.name,
            });
            if (targets.length > 0) {
              await addFoldersToBookmarks(targets, [created.id], {
                markReviewed: true,
                reviewedScope: settings.reviewedScope,
              });
            }
          } else {
            const created = await createTag({
              accountId: ownerAccountId,
              name: message.name,
            });
            if (targets.length > 0) {
              await addTagsToBookmarks(targets, [created.id], {
                markReviewed: true,
                reviewedScope: settings.reviewedScope,
              });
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
            {
              sharedAcrossAccounts:
                settings.reviewedScope === 'shared' ||
                isSharedOrgScope(settings),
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

    if (message.type === 'QUICK_ORGANIZE_APPLY_RECOMMENDED') {
      void (async () => {
        try {
          const [settings, sameTweetBms] = await Promise.all([
            getAppSettings(),
            db.accountBookmarks
              .where('tweetId')
              .equals(message.tweetId)
              .toArray(),
          ]);
          const sharedMode = isSharedOrgScope(settings);
          const sharedTargets = sameTweetBms
            .filter((b) => b.status !== 'trashed')
            .map((b) => ({ accountId: b.accountId, tweetId: b.tweetId }));
          const target =
            sharedMode && sharedTargets.length > 0
              ? sharedTargets
              : [{ accountId: message.accountId, tweetId: message.tweetId }];
          if (message.folderIds.length > 0) {
            await addFoldersToBookmarks(target, message.folderIds, {
              markReviewed: true,
              reviewedScope: settings.reviewedScope,
            });
          }
          if (message.tagIds.length > 0) {
            await addTagsToBookmarks(target, message.tagIds, {
              markReviewed: true,
              reviewedScope: settings.reviewedScope,
            });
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

    if (message.type === 'QUICK_ORGANIZE_AI_SUGGEST') {
      void (async () => {
        try {
          const [tweet, folders, tags, allBookmarks, allTweets, settings] =
            await Promise.all([
              db.tweets.get(message.tweetId),
              db.folders.toArray(),
              db.tags.toArray(),
              db.accountBookmarks.toArray(),
              db.tweets.toArray(),
              getAppSettings(),
            ]);
          const scopedFolders = folders.filter((f) =>
            matchesAccountScope(f.accountId, message.accountId),
          );
          const scopedTags = tags.filter((t) =>
            matchesAccountScope(t.accountId, message.accountId),
          );
          if (tweet && isAiSuggestConfigured(settings.aiSuggest)) {
            const sharedMode = isSharedOrgScope(settings);
            const accountScopedBookmarks = sharedMode
              ? mergeActiveBookmarksByTweetId(allBookmarks)
              : allBookmarks.filter((b) => b.accountId === message.accountId);
            const tweetsById = new Map(allTweets.map((t) => [t.id, t]));
            const semanticMatches = settings.localEmbedding.enabled
              ? await querySemanticMatchesForTweet({
                  tweet,
                  settings: settings.localEmbedding,
                  allowOnDemandEmbed: true,
                }).catch(() => ({
                  neighbors: [],
                  folderScores: {},
                  tagScores: {},
                }))
              : { neighbors: [], folderScores: {}, tagScores: {} };
            const ragContext = buildAiRagContext({
              targetTweet: tweet,
              bookmarks: accountScopedBookmarks,
              tweetsById,
              folders: scopedFolders,
              tags: scopedTags,
              semanticNeighbors: semanticMatches.neighbors,
            });
            await runAiSuggestForTweet({
              tweet,
              folders: scopedFolders,
              tags: scopedTags,
              settings: settings.aiSuggest,
              forceRefresh: Boolean(message.forceRefresh),
              ragContext,
            });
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

    if (message.type === 'AI_SUGGEST_HEALTH_CHECK') {
      void (async () => {
        try {
          const result = await testAiSuggestConnection(message.aiSuggest);
          sendResponse(result);
        } catch (err) {
          sendResponse({
            ok: false,
            provider: message.aiSuggest.provider,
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
          } else if (message.mode === 'restore') {
            await updateBookmarkStatus(
              message.accountId,
              message.tweetId,
              'active',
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

    if (message.type === 'GET_TWEET_BADGES_BATCH') {
      void (async () => {
        try {
          const settings = await getAppSettings();
          if (!settings.showBadgesOnX) {
            const disabledRes: GetTweetBadgesBatchResponse = {
              ok: true,
              enabled: false,
              badges: {},
            };
            sendResponse(disabledRes);
            return;
          }

          const uniqueTweetIds = Array.from(
            new Set(
              (message.tweetIds ?? []).filter(
                (id): id is string => typeof id === 'string' && id.length > 0,
              ),
            ),
          );

          if (uniqueTweetIds.length === 0) {
            const emptyRes: GetTweetBadgesBatchResponse = {
              ok: true,
              enabled: true,
              badges: {},
            };
            sendResponse(emptyRes);
            return;
          }

          let resolvedAccountId: string | null = null;
          if (message.account?.id) {
            const canonical = await resolveCanonicalAccount(message.account);
            resolvedAccountId = canonical.id;
          } else {
            resolvedAccountId = await getLastActiveAccountId();
            if (!resolvedAccountId) {
              const accounts = (await db.accounts.toArray())
                .filter((acc) => !acc.id.startsWith('sample_acc_'))
                .sort((a, b) => b.lastSyncedAt - a.lastSyncedAt);
              resolvedAccountId = accounts[0]?.id ?? null;
            }
          }

          const sharedMode = isSharedOrgScope(settings);
          if (!sharedMode && !resolvedAccountId) {
            const noAccountRes: GetTweetBadgesBatchResponse = {
              ok: true,
              enabled: true,
              badges: {},
            };
            sendResponse(noAccountRes);
            return;
          }

          const [bookmarks, allFolders, allTags, allAccounts] = await Promise.all([
            sharedMode
              ? db.accountBookmarks
                  .where('tweetId')
                  .anyOf(uniqueTweetIds)
                  .toArray()
              : db.accountBookmarks
                  .bulkGet(
                    uniqueTweetIds.map(
                      (tweetId) => [resolvedAccountId!, tweetId] as [string, string],
                    ),
                  )
                  .then((rows) =>
                    rows.filter((b): b is NonNullable<typeof b> => Boolean(b)),
                  ),
            db.folders.toArray(),
            db.tags.toArray(),
            sharedMode ? db.accounts.toArray() : Promise.resolve([]),
          ]);

          const badges = buildTweetBadgesMap({
            tweetIds: uniqueTweetIds,
            bookmarks,
            allFolders,
            allTags,
            accounts: allAccounts,
            resolvedAccountId,
            sharedOrgScope: sharedMode,
            reviewedScope: settings.reviewedScope,
          });

          const response: GetTweetBadgesBatchResponse = {
            ok: true,
            enabled: true,
            accountId: resolvedAccountId ?? undefined,
            badges,
          };
          sendResponse(response);
        } catch (err) {
          const errRes: GetTweetBadgesBatchResponse = {
            ok: false,
            enabled: true,
            badges: {},
            error: err instanceof Error ? err.message : String(err),
          };
          sendResponse(errRes);
        }
      })();
      return true;
    }

    if (message.type === 'EMBEDDING_GET_STATUS') {
      void (async () => {
        try {
          const status = await getLocalEmbeddingStatus();
          sendResponse({ ok: true, status });
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    if (message.type === 'EMBEDDING_INDEX_ALL') {
      void (async () => {
        try {
          const status = await indexAllLocalEmbeddings({
            force: Boolean(message.forceReindex),
          });
          sendResponse({ ok: true, status });
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    if (message.type === 'EMBEDDING_CLEAR') {
      void (async () => {
        try {
          const status = await clearLocalEmbeddings();
          sendResponse({ ok: true, status });
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    if (message.type === 'EMBEDDING_QUERY_NEIGHBORS') {
      void (async () => {
        try {
          const [tweet, settings] = await Promise.all([
            db.tweets.get(message.tweetId),
            getAppSettings(),
          ]);
          if (!tweet || !settings.localEmbedding.enabled) {
            sendResponse({
              ok: true,
              neighbors: [],
              folderScores: {},
              tagScores: {},
            });
            return;
          }
          const matches = await querySemanticMatchesForTweet({
            tweet,
            settings: settings.localEmbedding,
            topK: message.topK ?? 12,
            allowOnDemandEmbed: true,
          });
          sendResponse({ ok: true, ...matches });
        } catch (err) {
          sendResponse({
            ok: false,
            neighbors: [],
            folderScores: {},
            tagScores: {},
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
