import 'fake-indexeddb/auto';
import { describe, expect, it, beforeEach } from 'vitest';
import { MarkVaultDB } from '../dexie';
import {
  buildEntityEmbeddingInput,
  buildTweetEmbeddingInput,
  clearAllEmbeddings,
  cosineSimilarityInt8,
  countEmbeddingsForModel,
  DEFAULT_EMBEDDING_MODEL_ID,
  findTopKSimilarTweets,
  getAllTweetEmbeddingsForModel,
  hashEmbeddingText,
  makeEntityEmbeddingKey,
  quantizeUnitVectorToInt8,
  scoreEntitiesByEmbedding,
  bulkPutTweetEmbeddings,
  bulkPutEntityEmbeddings,
} from '../embeddings';
import type {
  EntityEmbeddingRecord,
  TweetEmbeddingRecord,
  TweetEntity,
} from '../../types';

function makeTweet(id: string, text: string): TweetEntity {
  return {
    id,
    url: '',
    author: {
      id: 'u1',
      name: 'テスト投稿者',
      handle: 'tester',
      avatarUrl: '',
    },
    text,
    media: [],
    hasMedia: false,
    hasThread: false,
    createdAt: 1000,
    fetchedAt: 1000,
  };
}

describe('embeddings storage and vector math', () => {
  let testDb: MarkVaultDB;

  beforeEach(async () => {
    testDb = new MarkVaultDB(`MarkVaultTest_Emb_${Math.random().toString(36).slice(2)}`);
    await testDb.open();
  });

  it('quantizes float vectors to Int8 while preserving cosine similarity closely', () => {
    const a = new Float32Array([0.6, 0.8, 0.0, -0.2]);
    const b = new Float32Array([0.55, 0.82, 0.05, -0.15]);
    const c = new Float32Array([-0.7, 0.1, 0.6, 0.3]);

    const qa = quantizeUnitVectorToInt8(a);
    const qb = quantizeUnitVectorToInt8(b);
    const qc = quantizeUnitVectorToInt8(c);

    expect(cosineSimilarityInt8(qa, qa)).toBeCloseTo(1.0, 2);
    expect(cosineSimilarityInt8(qa, qb)).toBeGreaterThan(0.98);
    expect(cosineSimilarityInt8(qa, qc)).toBeLessThan(0.1);
  });

  it('formats ruri-v3 instruction prefixes and deterministic hashes', () => {
    const tweetInput = buildTweetEmbeddingInput(
      makeTweet('1', 'TypeScriptの型推論テクニック'),
    );
    expect(tweetInput.startsWith('検索文書: ')).toBe(true);
    expect(tweetInput).toContain('TypeScriptの型推論テクニック');

    const entityInput = buildEntityEmbeddingInput('tag', '久川凪', ['凪']);
    expect(entityInput).toBe('検索クエリ: タグ 久川凪 (凪)');

    expect(hashEmbeddingText(tweetInput)).toBe(hashEmbeddingText(tweetInput));
    expect(hashEmbeddingText('a')).not.toBe(hashEmbeddingText('b'));
  });

  it('finds top-K similar tweets and scores matching entities', () => {
    const queryVec = quantizeUnitVectorToInt8([1, 0, 0, 0]);
    const candidates: TweetEmbeddingRecord[] = [
      {
        tweetId: 'self',
        modelId: DEFAULT_EMBEDDING_MODEL_ID,
        dim: 4,
        textHash: 'h0',
        vector: quantizeUnitVectorToInt8([1, 0, 0, 0]),
        updatedAt: 100,
      },
      {
        tweetId: 'near',
        modelId: DEFAULT_EMBEDDING_MODEL_ID,
        dim: 4,
        textHash: 'h1',
        vector: quantizeUnitVectorToInt8([0.92, 0.39, 0, 0]),
        updatedAt: 100,
      },
      {
        tweetId: 'far',
        modelId: DEFAULT_EMBEDDING_MODEL_ID,
        dim: 4,
        textHash: 'h2',
        vector: quantizeUnitVectorToInt8([0, 1, 0, 0]),
        updatedAt: 100,
      },
    ];

    const hits = findTopKSimilarTweets(queryVec, candidates, {
      excludeTweetId: 'self',
      minSimilarity: 0.7,
    });
    expect(hits).toHaveLength(1);
    expect(hits[0].tweetId).toBe('near');
    expect(hits[0].similarity).toBeGreaterThan(0.9);

    const entities: EntityEmbeddingRecord[] = [
      {
        key: makeEntityEmbeddingKey('tag', 't1'),
        kind: 'tag',
        entityId: 't1',
        modelId: DEFAULT_EMBEDDING_MODEL_ID,
        dim: 4,
        textHash: 'e1',
        vector: quantizeUnitVectorToInt8([0.95, 0.3, 0, 0]),
        updatedAt: 100,
      },
      {
        key: makeEntityEmbeddingKey('folder', 'f1'),
        kind: 'folder',
        entityId: 'f1',
        modelId: DEFAULT_EMBEDDING_MODEL_ID,
        dim: 4,
        textHash: 'e2',
        vector: quantizeUnitVectorToInt8([0.1, 0.99, 0, 0]),
        updatedAt: 100,
      },
    ];
    const scored = scoreEntitiesByEmbedding(queryVec, entities, {
      minSimilarity: 0.7,
    });
    expect(scored.tagScores['t1']).toBeGreaterThan(0.9);
    expect(scored.folderScores['f1']).toBeUndefined();
  });

  it('stores, counts, filters by modelId, and clears embeddings in Dexie v5', async () => {
    await bulkPutTweetEmbeddings(
      [
        {
          tweetId: 't1',
          modelId: DEFAULT_EMBEDDING_MODEL_ID,
          dim: 4,
          textHash: 'h1',
          vector: quantizeUnitVectorToInt8([1, 0, 0, 0]),
          updatedAt: 10,
        },
        {
          tweetId: 't2',
          modelId: 'other-model',
          dim: 4,
          textHash: 'h2',
          vector: quantizeUnitVectorToInt8([0, 1, 0, 0]),
          updatedAt: 10,
        },
      ],
      testDb,
    );
    await bulkPutEntityEmbeddings(
      [
        {
          key: 'tag:tag1',
          kind: 'tag',
          entityId: 'tag1',
          modelId: DEFAULT_EMBEDDING_MODEL_ID,
          dim: 4,
          textHash: 'e1',
          vector: quantizeUnitVectorToInt8([1, 0, 0, 0]),
          updatedAt: 10,
        },
      ],
      testDb,
    );

    const counts = await countEmbeddingsForModel(DEFAULT_EMBEDDING_MODEL_ID, testDb);
    expect(counts).toEqual({ tweets: 1, entities: 1 });

    const list = await getAllTweetEmbeddingsForModel(DEFAULT_EMBEDDING_MODEL_ID, testDb);
    expect(list.map((r) => r.tweetId)).toEqual(['t1']);

    await clearAllEmbeddings(testDb);
    const afterClear = await countEmbeddingsForModel(DEFAULT_EMBEDDING_MODEL_ID, testDb);
    expect(afterClear).toEqual({ tweets: 0, entities: 0 });
  });
});
