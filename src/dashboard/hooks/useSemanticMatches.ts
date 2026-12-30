import { useEffect, useState } from 'react';
import type { SemanticNeighborHit } from '../utils/orgRecommendations';

export interface SemanticMatchesState {
  neighbors: SemanticNeighborHit[];
  folderScores: Record<string, number>;
  tagScores: Record<string, number>;
}

const EMPTY_MATCHES: SemanticMatchesState = {
  neighbors: [],
  folderScores: {},
  tagScores: {},
};

/**
 * ローカル埋め込みモデル（ruri-v3-30m）が有効な場合、background経由で
 * 対象ツイートの意味類似近傍ツイートおよびフォルダ/タグ類似度を非同期取得する。
 */
export function useSemanticMatches(
  tweetId: string | null | undefined,
  enabled: boolean,
): SemanticMatchesState {
  const [matches, setMatches] = useState<SemanticMatchesState>(EMPTY_MATCHES);

  useEffect(() => {
    if (!enabled || !tweetId) {
      setMatches(EMPTY_MATCHES);
      return;
    }
    if (
      typeof chrome === 'undefined' ||
      !chrome.runtime?.id ||
      !chrome.runtime.sendMessage
    ) {
      setMatches(EMPTY_MATCHES);
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        const res = (await chrome.runtime.sendMessage({
          type: 'EMBEDDING_QUERY_NEIGHBORS',
          tweetId,
          topK: 12,
        })) as
          | {
              ok: boolean;
              neighbors?: SemanticNeighborHit[];
              folderScores?: Record<string, number>;
              tagScores?: Record<string, number>;
            }
          | undefined;
        if (!cancelled && res?.ok) {
          setMatches({
            neighbors: res.neighbors ?? [],
            folderScores: res.folderScores ?? {},
            tagScores: res.tagScores ?? {},
          });
        }
      } catch {
        if (!cancelled) {
          setMatches(EMPTY_MATCHES);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [tweetId, enabled]);

  return matches;
}
