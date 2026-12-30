import { db, type MarkVaultDB } from './dexie';
import type {
  EntityEmbeddingRecord,
  TweetEmbeddingRecord,
  TweetEntity,
} from '../types';

export const DEFAULT_EMBEDDING_MODEL_ID = 'onnx-community/ruri-v3-30m-ONNX';

/**
 * 浮動小数点ベクトルをL2正規化し、[-127, 127] の Int8Array へ量子化する。
 * 256次元なら1件あたり256バイトでIndexedDBに格納でき、コサイン類似度の劣化もごく小さい。
 */
export function quantizeUnitVectorToInt8(
  vec: ArrayLike<number>,
): Int8Array {
  const len = vec.length;
  const out = new Int8Array(len);
  let normSq = 0;
  for (let i = 0; i < len; i += 1) {
    const v = vec[i] ?? 0;
    normSq += v * v;
  }
  if (normSq <= 1e-12) {
    return out;
  }
  const invNorm = 1 / Math.sqrt(normSq);
  for (let i = 0; i < len; i += 1) {
    const scaled = Math.round((vec[i] ?? 0) * invNorm * 127);
    out[i] = scaled > 127 ? 127 : scaled < -127 ? -127 : scaled;
  }
  return out;
}

/**
 * Int8量子化ベクトル同士のコサイン類似度（[-1, 1]）を計算する。
 */
export function cosineSimilarityInt8(
  a: Int8Array | ArrayLike<number>,
  b: Int8Array | ArrayLike<number>,
): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / Math.sqrt(normA * normB);
}

/**
 * FNV-1a 32-bit ハッシュ。テキスト変更検知による差分インデックス作成用。
 */
export function hashEmbeddingText(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function stripUrls(text: string): string {
  return text.replace(/https?:\/\/\S+/gi, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * cl-nagoya/ruri-v3 仕様に合わせたツイート埋め込み用テキストを生成する。
 * 文書側プレフィックス「検索文書: 」を付与する。
 */
export function buildTweetEmbeddingInput(tweet: TweetEntity): string {
  const parts: string[] = [];
  if (tweet.author.name) {
    parts.push(`${tweet.author.name} (@${tweet.author.handle})`);
  } else if (tweet.author.handle) {
    parts.push(`@${tweet.author.handle}`);
  }
  const cleanText = stripUrls(tweet.text || '');
  if (cleanText) {
    parts.push(cleanText);
  }
  if (tweet.quotedPost?.text) {
    const cleanQuote = stripUrls(tweet.quotedPost.text);
    if (cleanQuote) {
      parts.push(`引用: ${cleanQuote}`);
    }
  }
  const body = parts.join('\n').slice(0, 600);
  return `検索文書: ${body}`;
}

/**
 * フォルダ/タグ名（エイリアス含む）用の埋め込みテキストを生成する。
 * クエリ側プレフィックス「検索クエリ: 」を付与してゼロショット照合に使う。
 */
export function buildEntityEmbeddingInput(
  kind: 'folder' | 'tag',
  name: string,
  aliases?: string[],
): string {
  const label = kind === 'folder' ? 'フォルダ' : 'タグ';
  const aliasPart =
    aliases && aliases.length > 0 ? ` (${aliases.join(', ')})` : '';
  return `検索クエリ: ${label} ${name.trim()}${aliasPart}`.slice(0, 200);
}

export function makeEntityEmbeddingKey(
  kind: 'folder' | 'tag',
  entityId: string,
): string {
  return `${kind}:${entityId}`;
}

/**
 * 線形スキャンによる厳密 Top-K コサイン類似検索。
 * Int8 256次元なら1万件でも数ms以内で完了するため、ANNインデックス不要で高い精度を保てる。
 */
export function findTopKSimilarTweets(
  queryVector: Int8Array,
  candidates: TweetEmbeddingRecord[],
  opts?: {
    excludeTweetId?: string;
    topK?: number;
    minSimilarity?: number;
  },
): Array<{ tweetId: string; similarity: number }> {
  const topK = opts?.topK ?? 12;
  const minSimilarity = opts?.minSimilarity ?? 0.62;
  const excludeTweetId = opts?.excludeTweetId;

  const hits: Array<{ tweetId: string; similarity: number }> = [];
  for (const cand of candidates) {
    if (excludeTweetId && cand.tweetId === excludeTweetId) continue;
    if (!cand.vector || cand.vector.length === 0) continue;
    const sim = cosineSimilarityInt8(queryVector, cand.vector);
    if (sim >= minSimilarity) {
      hits.push({ tweetId: cand.tweetId, similarity: sim });
    }
  }

  hits.sort((a, b) => b.similarity - a.similarity);
  return hits.slice(0, topK);
}

/**
 * 対象ツイートの埋め込みと全フォルダ・タグ埋め込みのコサイン類似度を算出する。
 */
export function scoreEntitiesByEmbedding(
  queryVector: Int8Array,
  entities: EntityEmbeddingRecord[],
  opts?: { minSimilarity?: number },
): {
  folderScores: Record<string, number>;
  tagScores: Record<string, number>;
} {
  const minSimilarity = opts?.minSimilarity ?? 0.68;
  const folderScores: Record<string, number> = {};
  const tagScores: Record<string, number> = {};

  for (const entity of entities) {
    if (!entity.vector || entity.vector.length === 0) continue;
    const sim = cosineSimilarityInt8(queryVector, entity.vector);
    if (sim < minSimilarity) continue;
    if (entity.kind === 'folder') {
      folderScores[entity.entityId] = sim;
    } else {
      tagScores[entity.entityId] = sim;
    }
  }

  return { folderScores, tagScores };
}

// --- Dexie CRUD ヘルパー ---

export async function getTweetEmbedding(
  tweetId: string,
  modelId: string,
  database: MarkVaultDB = db,
): Promise<TweetEmbeddingRecord | undefined> {
  const rec = await database.tweetEmbeddings.get(tweetId);
  if (!rec || rec.modelId !== modelId) return undefined;
  return rec;
}

export async function bulkPutTweetEmbeddings(
  records: TweetEmbeddingRecord[],
  database: MarkVaultDB = db,
): Promise<void> {
  if (records.length === 0) return;
  await database.tweetEmbeddings.bulkPut(records);
}

export async function getAllTweetEmbeddingsForModel(
  modelId: string,
  database: MarkVaultDB = db,
): Promise<TweetEmbeddingRecord[]> {
  return database.tweetEmbeddings.where('modelId').equals(modelId).toArray();
}

export async function bulkPutEntityEmbeddings(
  records: EntityEmbeddingRecord[],
  database: MarkVaultDB = db,
): Promise<void> {
  if (records.length === 0) return;
  await database.entityEmbeddings.bulkPut(records);
}

export async function getAllEntityEmbeddingsForModel(
  modelId: string,
  database: MarkVaultDB = db,
): Promise<EntityEmbeddingRecord[]> {
  return database.entityEmbeddings.where('modelId').equals(modelId).toArray();
}

export async function countEmbeddingsForModel(
  modelId: string,
  database: MarkVaultDB = db,
): Promise<{ tweets: number; entities: number }> {
  const [tweets, entities] = await Promise.all([
    database.tweetEmbeddings.where('modelId').equals(modelId).count(),
    database.entityEmbeddings.where('modelId').equals(modelId).count(),
  ]);
  return { tweets, entities };
}

export async function clearAllEmbeddings(
  database: MarkVaultDB = db,
): Promise<void> {
  await database.transaction(
    'rw',
    [database.tweetEmbeddings, database.entityEmbeddings],
    async () => {
      await database.tweetEmbeddings.clear();
      await database.entityEmbeddings.clear();
    },
  );
}
