import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getCachedAiSuggestion,
  isAiSuggestConfigured,
  runAiSuggestForTweet,
} from '../../background/aiSuggest';
import {
  buildAiRagContext,
  mergeRecommendationsWithAi,
  type AiSuggestionResult,
  type OrgRecommendationsResult,
  type SemanticNeighborHit,
} from '../utils/orgRecommendations';
import type {
  AccountBookmark,
  AiSuggestSettings,
  Folder,
  Tag,
  TweetEntity,
} from '../../types';

export interface UseAiOrgRecommendationsParams {
  local: OrgRecommendationsResult;
  targetTweet?: TweetEntity | null;
  bookmarks?: ReadonlyArray<
    Pick<AccountBookmark, 'tweetId' | 'folderIds' | 'tagIds' | 'status'>
  >;
  tweetsById?: ReadonlyMap<string, TweetEntity>;
  semanticNeighbors?: ReadonlyArray<SemanticNeighborHit>;
  folders: readonly Folder[];
  tags: readonly Tag[];
  currentFolderIds: readonly string[];
  currentTagIds: readonly string[];
  aiSettings?: AiSuggestSettings;
  maxFolders?: number;
  maxTags?: number;
}

export function useAiOrgRecommendations({
  local,
  targetTweet,
  bookmarks,
  tweetsById,
  semanticNeighbors,
  folders,
  tags,
  currentFolderIds,
  currentTagIds,
  aiSettings,
  maxFolders = 3,
  maxTags = 5,
}: UseAiOrgRecommendationsParams) {
  const aiEnabled = Boolean(
    targetTweet && aiSettings && isAiSuggestConfigured(aiSettings),
  );
  const triggerMode = aiSettings?.triggerMode ?? 'auto';

  const [aiResult, setAiResult] = useState<AiSuggestionResult | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const activeTweetIdRef = useRef<string | null>(null);

  const tweetId = targetTweet?.id ?? null;

  const ragContext = useMemo(() => {
    if (!targetTweet || !bookmarks || bookmarks.length === 0) return undefined;
    return buildAiRagContext({
      targetTweet,
      bookmarks,
      folders,
      tags,
      tweetsById,
      localRecommendations: local,
      semanticNeighbors,
    });
  }, [targetTweet, bookmarks, folders, tags, tweetsById, local, semanticNeighbors]);

  // 対象ツイート切り替え時にキャッシュを確認
  useEffect(() => {
    activeTweetIdRef.current = tweetId;
    if (!tweetId || !aiEnabled || !aiSettings) {
      setAiResult(null);
      setAiLoading(false);
      return;
    }

    const cached = getCachedAiSuggestion(tweetId, aiSettings, folders, tags);
    if (cached) {
      setAiResult(cached);
      setAiLoading(false);
      return;
    }

    setAiResult(null);
    if (triggerMode !== 'auto' || !targetTweet) {
      setAiLoading(false);
      return;
    }

    let cancelled = false;
    setAiLoading(true);
    void runAiSuggestForTweet({
      tweet: targetTweet,
      folders,
      tags,
      settings: aiSettings,
      ragContext,
      forceRefresh: false,
    })
      .then((res) => {
        if (cancelled || activeTweetIdRef.current !== tweetId) return;
        setAiResult(res);
      })
      .finally(() => {
        if (!cancelled && activeTweetIdRef.current === tweetId) {
          setAiLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [tweetId, aiEnabled, triggerMode, aiSettings, targetTweet, folders, tags, ragContext]);

  const runAiSuggest = useCallback(
    async (forceRefresh = false) => {
      if (!targetTweet || !aiSettings || !isAiSuggestConfigured(aiSettings)) {
        return;
      }
      const runForId = targetTweet.id;
      setAiLoading(true);
      try {
        const res = await runAiSuggestForTweet({
          tweet: targetTweet,
          folders,
          tags,
          settings: aiSettings,
          ragContext,
          forceRefresh,
        });
        if (activeTweetIdRef.current === runForId) {
          setAiResult(res);
        }
      } finally {
        if (activeTweetIdRef.current === runForId) {
          setAiLoading(false);
        }
      }
    },
    [targetTweet, aiSettings, folders, tags, ragContext],
  );

  const merged = useMemo<OrgRecommendationsResult>(() => {
    if (!aiResult) return local;
    return mergeRecommendationsWithAi({
      local,
      ai: aiResult,
      folders,
      tags,
      currentFolderIds,
      currentTagIds,
      maxFolders,
      maxTags,
    });
  }, [
    local,
    aiResult,
    folders,
    tags,
    currentFolderIds,
    currentTagIds,
    maxFolders,
    maxTags,
  ]);

  return {
    recommendedFolders: merged.recommendedFolders,
    recommendedTags: merged.recommendedTags,
    aiEnabled,
    aiLoading,
    aiApplied: Boolean(aiResult),
    runAiSuggest,
  };
}
