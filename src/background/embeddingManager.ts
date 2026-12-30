import { db } from '../db/dexie';
import {
  buildEntityEmbeddingInput,
  buildTweetEmbeddingInput,
  bulkPutEntityEmbeddings,
  bulkPutTweetEmbeddings,
  clearAllEmbeddings,
  countEmbeddingsForModel,
  DEFAULT_EMBEDDING_MODEL_ID,
  findTopKSimilarTweets,
  getAllEntityEmbeddingsForModel,
  getAllTweetEmbeddingsForModel,
  getTweetEmbedding,
  hashEmbeddingText,
  makeEntityEmbeddingKey,
  scoreEntitiesByEmbedding,
} from '../db/embeddings';
import { getAppSettings } from '../db/settings';
import type {
  EntityEmbeddingRecord,
  LocalEmbeddingSettings,
  LocalEmbeddingStatus,
  TweetEmbeddingRecord,
  TweetEntity,
} from '../types';
import type { SemanticNeighborHit } from '../dashboard/utils/orgRecommendations';

const OFFSCREEN_DOCUMENT_PATH = 'src/offscreen/embedding.html';
const BATCH_SIZE = 16;

let creatingOffscreen: Promise<void> | null = null;
let isIndexingNow = false;
let lastIndexingError: string | undefined;
let lastKnownBackend: 'webgpu' | 'wasm' | 'uninitialized' = 'uninitialized';
let lastModelReady = false;

async function hasOffscreenDocument(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.offscreen) {
    return false;
  }
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);
  if (typeof chrome.runtime.getContexts === 'function') {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT' as chrome.runtime.ContextType],
      documentUrls: [offscreenUrl],
    });
    return contexts.length > 0;
  }
  return false;
}

export async function ensureOffscreenEmbeddingDocument(): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.offscreen) {
    throw new Error('このブラウザ環境は chrome.offscreen API に対応していません');
  }
  if (await hasOffscreenDocument()) {
    return;
  }
  if (creatingOffscreen) {
    return creatingOffscreen;
  }

  creatingOffscreen = chrome.offscreen
    .createDocument({
      url: OFFSCREEN_DOCUMENT_PATH,
      reasons: ['WORKERS' as chrome.offscreen.Reason],
      justification:
        'Run local Japanese semantic embedding model (ruri-v3-30m) via WebGPU/WASM.',
    })
    .finally(() => {
      creatingOffscreen = null;
    });

  await creatingOffscreen;
}

async function requestOffscreenEmbedTexts(
  texts: string[],
  settings: LocalEmbeddingSettings,
): Promise<{ vectors: Int8Array[]; dim: number; backend: 'webgpu' | 'wasm' | 'uninitialized' }> {
  await ensureOffscreenEmbeddingDocument();
  const response = (await chrome.runtime.sendMessage({
    target: 'offscreen-embedding',
    type: 'OFFSCREEN_EMBED_TEXTS',
    texts,
    modelId: settings.modelId || DEFAULT_EMBEDDING_MODEL_ID,
    quantization: settings.quantization ?? 'q8',
  })) as
    | {
        ok: true;
        vectors: number[][];
        dim: number;
        backend: 'webgpu' | 'wasm' | 'uninitialized';
      }
    | { ok: false; error: string }
    | undefined;

  if (!response || !response.ok) {
    throw new Error(
      response && 'error' in response
        ? response.error
        : 'Offscreen Embedding Worker から応答がありませんでした',
    );
  }

  lastKnownBackend = response.backend;
  lastModelReady = true;
  lastIndexingError = undefined;
  return {
    vectors: response.vectors.map((arr) => Int8Array.from(arr)),
    dim: response.dim,
    backend: response.backend,
  };
}

export async function getLocalEmbeddingStatus(): Promise<LocalEmbeddingStatus> {
  const settings = await getAppSettings();
  const modelId = settings.localEmbedding.modelId || DEFAULT_EMBEDDING_MODEL_ID;
  const [counts, totalTweets] = await Promise.all([
    countEmbeddingsForModel(modelId),
    db.tweets.count(),
  ]);

  if (await hasOffscreenDocument()) {
    try {
      const res = (await chrome.runtime.sendMessage({
        target: 'offscreen-embedding',
        type: 'OFFSCREEN_EMBED_STATUS',
      })) as
        | {
            ok: true;
            modelReady: boolean;
            backend: 'webgpu' | 'wasm' | 'uninitialized';
          }
        | undefined;
      if (res?.ok) {
        lastModelReady = res.modelReady;
        lastKnownBackend = res.backend;
      }
    } catch {
      // ignore transient status errors
    }
  }

  return {
    enabled: settings.localEmbedding.enabled,
    modelId,
    modelReady: lastModelReady,
    indexing: isIndexingNow,
    indexedTweets: counts.tweets,
    totalTweets,
    indexedEntities: counts.entities,
    backend: lastKnownBackend,
    ...(lastIndexingError ? { lastError: lastIndexingError } : {}),
  };
}

/**
 * 未インデックスのツイートおよびフォルダ・タグをバッチで埋め込み生成してIndexedDBへ保存する。
 */
export async function indexAllLocalEmbeddings(opts?: {
  force?: boolean;
}): Promise<LocalEmbeddingStatus> {
  if (isIndexingNow) {
    return getLocalEmbeddingStatus();
  }

  const settings = await getAppSettings();
  if (!settings.localEmbedding.enabled) {
    return getLocalEmbeddingStatus();
  }

  const modelId = settings.localEmbedding.modelId || DEFAULT_EMBEDDING_MODEL_ID;
  isIndexingNow = true;
  lastIndexingError = undefined;

  try {
    const [allTweets, allFolders, allTags, existingTweets, existingEntities] =
      await Promise.all([
        db.tweets.toArray(),
        db.folders.toArray(),
        db.tags.toArray(),
        getAllTweetEmbeddingsForModel(modelId),
        getAllEntityEmbeddingsForModel(modelId),
      ]);

    const existingTweetHash = new Map(
      existingTweets.map((r) => [r.tweetId, r.textHash]),
    );
    const pendingTweets: Array<{
      tweetId: string;
      input: string;
      textHash: string;
    }> = [];

    for (const tweet of allTweets) {
      const input = buildTweetEmbeddingInput(tweet);
      const textHash = hashEmbeddingText(input);
      if (!opts?.force && existingTweetHash.get(tweet.id) === textHash) {
        continue;
      }
      pendingTweets.push({ tweetId: tweet.id, input, textHash });
    }

    for (let i = 0; i < pendingTweets.length; i += BATCH_SIZE) {
      const batch = pendingTweets.slice(i, i + BATCH_SIZE);
      const { vectors, dim } = await requestOffscreenEmbedTexts(
        batch.map((b) => b.input),
        settings.localEmbedding,
      );
      const now = Date.now();
      const records: TweetEmbeddingRecord[] = batch.map((item, idx) => ({
        tweetId: item.tweetId,
        modelId,
        dim,
        textHash: item.textHash,
        vector: vectors[idx] ?? new Int8Array(dim),
        updatedAt: now,
      }));
      await bulkPutTweetEmbeddings(records);
    }

    const existingEntityHash = new Map(
      existingEntities.map((r) => [r.key, r.textHash]),
    );
    const pendingEntities: Array<{
      key: string;
      kind: 'folder' | 'tag';
      entityId: string;
      input: string;
      textHash: string;
    }> = [];

    for (const folder of allFolders) {
      const key = makeEntityEmbeddingKey('folder', folder.id);
      const input = buildEntityEmbeddingInput('folder', folder.name, folder.keywords);
      const textHash = hashEmbeddingText(input);
      if (!opts?.force && existingEntityHash.get(key) === textHash) continue;
      pendingEntities.push({
        key,
        kind: 'folder',
        entityId: folder.id,
        input,
        textHash,
      });
    }
    for (const tag of allTags) {
      const key = makeEntityEmbeddingKey('tag', tag.id);
      const input = buildEntityEmbeddingInput('tag', tag.name, tag.keywords);
      const textHash = hashEmbeddingText(input);
      if (!opts?.force && existingEntityHash.get(key) === textHash) continue;
      pendingEntities.push({
        key,
        kind: 'tag',
        entityId: tag.id,
        input,
        textHash,
      });
    }

    for (let i = 0; i < pendingEntities.length; i += BATCH_SIZE) {
      const batch = pendingEntities.slice(i, i + BATCH_SIZE);
      const { vectors, dim } = await requestOffscreenEmbedTexts(
        batch.map((b) => b.input),
        settings.localEmbedding,
      );
      const now = Date.now();
      const records: EntityEmbeddingRecord[] = batch.map((item, idx) => ({
        key: item.key,
        kind: item.kind,
        entityId: item.entityId,
        modelId,
        dim,
        textHash: item.textHash,
        vector: vectors[idx] ?? new Int8Array(dim),
        updatedAt: now,
      }));
      await bulkPutEntityEmbeddings(records);
    }
  } catch (err) {
    lastIndexingError = err instanceof Error ? err.message : String(err);
  } finally {
    isIndexingNow = false;
  }

  return getLocalEmbeddingStatus();
}

/**
 * 対象ツイートに意味的に近い過去ツイートとフォルダ/タグ類似度を返す。
 * ローカル埋め込みが無効または未準備の場合は安全に空結果を返し、レコメンド本体をブロックしない。
 */
export async function querySemanticMatchesForTweet(params: {
  tweet: TweetEntity;
  settings: LocalEmbeddingSettings;
  topK?: number;
  allowOnDemandEmbed?: boolean;
}): Promise<{
  neighbors: SemanticNeighborHit[];
  folderScores: Record<string, number>;
  tagScores: Record<string, number>;
}> {
  const empty = { neighbors: [], folderScores: {}, tagScores: {} };
  if (!params.settings.enabled) {
    return empty;
  }

  const modelId = params.settings.modelId || DEFAULT_EMBEDDING_MODEL_ID;
  const input = buildTweetEmbeddingInput(params.tweet);
  const textHash = hashEmbeddingText(input);

  let targetRec = await getTweetEmbedding(params.tweet.id, modelId);

  if (!targetRec || targetRec.textHash !== textHash) {
    if (params.allowOnDemandEmbed === false) {
      return empty;
    }
    try {
      const { vectors, dim } = await requestOffscreenEmbedTexts(
        [input],
        params.settings,
      );
      if (vectors[0] && dim > 0) {
        targetRec = {
          tweetId: params.tweet.id,
          modelId,
          dim,
          textHash,
          vector: vectors[0],
          updatedAt: Date.now(),
        };
        await bulkPutTweetEmbeddings([targetRec]);
      }
    } catch {
      return empty;
    }
  }

  if (!targetRec) return empty;

  const [allTweetEmbeddings, allEntityEmbeddings] = await Promise.all([
    getAllTweetEmbeddingsForModel(modelId),
    getAllEntityEmbeddingsForModel(modelId),
  ]);

  const neighbors = findTopKSimilarTweets(targetRec.vector, allTweetEmbeddings, {
    excludeTweetId: params.tweet.id,
    topK: params.topK ?? 12,
    minSimilarity: 0.62,
  });

  const { folderScores, tagScores } = scoreEntitiesByEmbedding(
    targetRec.vector,
    allEntityEmbeddings,
    { minSimilarity: 0.72 },
  );

  return { neighbors, folderScores, tagScores };
}

export async function clearLocalEmbeddings(): Promise<LocalEmbeddingStatus> {
  await clearAllEmbeddings();
  lastIndexingError = undefined;
  return getLocalEmbeddingStatus();
}
