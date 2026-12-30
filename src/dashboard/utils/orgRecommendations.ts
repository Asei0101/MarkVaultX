import type {
  AccountBookmark,
  Folder,
  QuickRecommendedItem,
  Tag,
  TweetEntity,
} from '../../types';
import { kanaToRomaji, normalizeRomaji, toHiragana } from './orgSearch';

export type RecommendationReason =
  | 'ai'
  | 'keyword_match'
  | 'text_match'
  | 'synonym_match'
  | 'learned_alias'
  | 'semantic_match'
  | 'content_profile'
  | 'similar_posts'
  | 'quoted_match'
  | 'author_history'
  | 'auto_link'
  | 'folder_co'
  | 'tag_co'
  | 'media_match';

export const RECOMMENDATION_REASON_LABELS: Record<RecommendationReason, string> =
  {
    ai: 'AI',
    keyword_match: 'キーワード',
    text_match: '本文',
    synonym_match: '関連語',
    learned_alias: '履歴学習',
    semantic_match: '意味類似',
    content_profile: '本文傾向',
    similar_posts: '類似',
    quoted_match: '引用',
    author_history: '投稿者',
    auto_link: '連動',
    folder_co: '共起',
    tag_co: '共起',
    media_match: 'メディア',
  };

export interface RecommendedFolder {
  folder: Folder;
  score: number;
  tier: 1 | 2 | 3;
  coCount: number;
  reason: RecommendationReason;
  detail: string;
  source: 'local' | 'ai';
}

export interface RecommendedTag {
  tag: Tag;
  score: number;
  tier: 1 | 2 | 3;
  coCount: number;
  reason: RecommendationReason;
  detail: string;
  source: 'local' | 'ai';
}

export interface OrgRecommendationsResult {
  recommendedFolders: RecommendedFolder[];
  recommendedTags: RecommendedTag[];
}

export interface SemanticNeighborHit {
  tweetId: string;
  similarity: number; // 0..1
}

export interface ComputeOrgRecommendationsParams {
  bookmarks: ReadonlyArray<
    Pick<AccountBookmark, 'tweetId' | 'folderIds' | 'tagIds' | 'status'>
  >;
  currentFolderIds: readonly string[];
  currentTagIds: readonly string[];
  folders: readonly Folder[];
  tags: readonly Tag[];
  targetTweet?: TweetEntity | null;
  targetTweets?: ReadonlyArray<TweetEntity>;
  tweetsById?: ReadonlyMap<string, TweetEntity>;
  semanticNeighbors?: ReadonlyArray<SemanticNeighborHit>;
  semanticFolderScores?: ReadonlyMap<string, number> | Record<string, number>;
  semanticTagScores?: ReadonlyMap<string, number> | Record<string, number>;
  excludeTweetId?: string;
  excludeTweetIds?: ReadonlySet<string>;
  maxFolders?: number;
  maxTags?: number;
}

const URL_RE = /https?:\/\/[^\s<>"')]+/gi;
const HASHTAG_RE =
  /(?:^|[\s\u3000([{「『【（])#([A-Za-z0-9_\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF\u3400-\u4DBF々ー]+)/g;
const EN_WORD_RE = /[a-z0-9][a-z0-9_+#.-]{1,}/gi;
const KANJI_RUN_RE = /[\u4E00-\u9FFF\u3400-\u4DBF々]{2,}/g;
const KATAKANA_RUN_RE = /[\u30A1-\u30FC]{2,}/g;
const HIRAGANA_RUN_RE = /[\u3041-\u3096ー]{3,}/g;

const GENERIC_DOMAINS = new Set([
  'x.com',
  'twitter.com',
  'mobile.twitter.com',
  't.co',
  'pic.twitter.com',
  'pbs.twimg.com',
  'video.twimg.com',
  'www.x.com',
  'www.twitter.com',
]);

const ENGLISH_STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'that',
  'with',
  'this',
  'from',
  'have',
  'are',
  'was',
  'were',
  'will',
  'your',
  'you',
  'not',
  'but',
  'can',
  'all',
  'out',
  'one',
  'two',
  'new',
  'more',
  'just',
  'like',
  'about',
  'what',
  'when',
  'how',
  'why',
  'who',
  'http',
  'https',
  'www',
  'com',
  'org',
  'net',
  'status',
  'post',
  'tweet',
]);

const JAPANESE_STOP_WORDS = new Set([
  'これ',
  'それ',
  'あれ',
  'こちら',
  'こと',
  'もの',
  'ため',
  'よう',
  'さん',
  'ちゃん',
  'くん',
  '自分',
  '今日',
  '明日',
  '昨日',
  '今回',
  '最近',
  '本当',
  '最高',
  '感じ',
  '気持',
  '時間',
  '以上',
  '以下',
  '部分',
  '場合',
  '方法',
  '内容',
  '紹介',
  '投稿',
  '画像',
  '写真',
  '動画',
  'ツイート',
  'ポスト',
  'リポスト',
  'フォロー',
  'ブックマーク',
  'ありがとう',
  'ありがとうございます',
  'よろしく',
  'おねがい',
  'おねがいします',
  'しました',
  'します',
  'している',
  'していた',
  'できます',
  'できる',
  'なった',
  'なって',
  'みたい',
  'だけど',
  'けれど',
  'ながら',
  'について',
  'という',
  'ところ',
  'みんな',
  'とても',
  'かなり',
  'ちょっと',
  'やっぱり',
  'ほんと',
  'すごい',
  'やばい',
]);

/**
 * 独立した1文字漢字を履歴特徴トークンとして抽出する際の汎用ストップ漢字。
 * 固有名詞の略称・1文字名（例: 「凪」「凛」「猫」等）は残しつつ、一般動詞・代名詞・助数詞を除外する。
 */
const SINGLE_KANJI_STOP_WORDS = new Set([
  '人', '日', '月', '年', '時', '分', '秒', '中', '上', '下', '前', '後', '内', '外',
  '大', '小', '高', '低', '多', '少', '新', '旧', '初', '全', '最', '今', '何', '誰',
  '私', '僕', '俺', '君', '彼', '方', '事', '物', '所', '場', '感', '的', '回', '度',
  '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '百', '千', '万', '億',
  '見', '行', '来', '出', '入', '言', '思', '知', '書', '読', '作', '使', '買', '食',
  '飲', '撮', '描', '着', '持', '待', '走', '立', '開', '閉', '始', '終', '好', '良',
  '悪', '強', '弱', '長', '短', '早', '遅', '近', '遠', '広', '狭', '重', '軽', '絵',
  '図', '本', '話', '目', '手', '足', '心', '気', '力', '声', '音', '色', '顔', '姿',
  '家', '店', '社', '校', '駅', '街', '道', '空', '海', '山', '川', '雨', '雪', '風',
]);

/**
 * 純粋な双方向同義語クラスタ辞書（表記ゆれ・日英訳・略称など「同一概念」のみ）。
 * 兄弟語（例: C108 と C109、ブルアカ と ウマ娘、React と Vue）を混ぜないことで
 * 無関係な兄弟タグ・フォルダへの誤推薦を防ぐ。
 */
const SYNONYM_CLUSTERS: ReadonlyArray<readonly string[]> = [
  ['イラスト', '絵', 'illustration', 'illust', 'art', 'artwork', 'fanart', 'ファンアート'],
  ['デザイン', 'design', 'uiux'],
  ['開発', 'dev', 'development', 'programming', 'プログラミング', 'コーディング', 'coding'],
  ['フロントエンド', 'frontend'],
  ['ai', '生成ai', '人工知能'],
  ['コミケ', 'comiket', 'コミックマーケット'],
  ['コミティア', 'comitia'],
  ['動画', 'video', 'movie', '映像', 'ムービー'],
  ['アニメ', 'anime', 'animation', 'アニメーション'],
  ['3d', '3dcg', 'cg'],
  ['ゲーム', 'game', 'gaming', 'ゲーミング'],
  ['ブルアカ', 'ブルーアーカイブ', 'bluearchive'],
  ['学マス', '学園アイドルマスター', 'gakumas'],
  ['デレマス', 'アイドルマスターシンデレラガールズ', 'デレステ'],
  ['ウマ娘', 'umamusume'],
  ['原神', 'genshin'],
  ['崩壊スターレイル', 'スタレ', 'honkaistarrail'],
  ['ゼンゼロ', 'ゼンレスゾーンゼロ', 'zzz'],
  ['音楽', 'music', 'bgm'],
  ['料理', 'レシピ', 'recipe', 'cooking'],
  ['旅行', 'travel', 'trip', '観光'],
  ['ガジェット', 'gadget', 'デバイス', 'device'],
  ['ファッション', 'fashion', 'コーデ', 'コーディネート'],
  ['漫画', 'マンガ', 'manga', 'comic', 'コミック'],
  ['小説', '読書', '書籍', 'book', 'books'],
  ['写真', 'photo', 'photography', 'カメラ', 'camera'],
  ['素材', 'フリー素材'],
  ['勉強', '学習', 'study', 'learn'],
  ['ツール', 'tool', 'tools', 'アプリ', 'app'],
  ['仕事', 'ビジネス', 'business'],
  ['vtuber', 'ブイチューバー'],
  ['ホロライブ', 'hololive'],
  ['にじさんじ', 'nijisanji'],
  ['コスプレ', 'cosplay'],
  ['猫', 'ねこ', 'ネコ', 'cat'],
  ['犬', 'いぬ', 'イヌ', 'dog'],
  ['ニュース', 'news', '速報'],
  ['買い物', 'ショッピング', 'shopping'],
  ['nextjs', 'next.js'],
  ['typescript', 'ts'],
];

/**
 * 一方向の上位概念（子トリガー → 親カテゴリ）ルール。
 * 本文に子語（例: C109 / お品書き / ウマ娘 / React）があれば親カテゴリ（コミケ / ゲーム / フロントエンド）
 * だけを推薦し、兄弟語（C107 / ブルアカ / Vue 等）には絶対に波及させない。
 */
interface HypernymRule {
  parents: readonly string[];
  triggers: readonly string[];
  triggerPatterns?: readonly RegExp[];
}

const HYPERNYM_RULES: ReadonlyArray<HypernymRule> = [
  {
    parents: ['コミケ', 'comiket', 'コミックマーケット'],
    triggers: ['冬コミ', '夏コミ', 'お品書き', '新刊', '既刊', '同人誌', '同人', '即売会', 'サークル', '頒布', 'スペース', 'コミティア', 'comitia', '例大祭', 'メロンブックス', 'booth'],
    triggerPatterns: [/(?:^|[^a-z0-9])c(?:9\d|10\d|11\d)(?:$|[^a-z0-9])/i],
  },
  {
    parents: ['イラスト', '絵', 'illustration', 'illust', 'art', 'artwork', 'fanart', 'ファンアート'],
    triggers: ['二次創作', '描き下ろし', '落書き', 'らくがき', '厚塗り', '線画', '絵師', 'pixiv'],
  },
  {
    parents: ['デザイン', 'design', 'uiux'],
    triggers: ['ui', 'ux', 'figma', 'タイポグラフィ', 'typography', 'ロゴ', 'logo', 'レイアウト', '配色', 'カラーパレット', 'バナー', 'webデザイン'],
  },
  {
    parents: ['開発', 'dev', 'development', 'programming', 'プログラミング', 'コーディング', 'coding'],
    triggers: ['エンジニア', 'engineer', 'コード', 'code', 'github', 'opensource', 'oss', 'ライブラリ', 'フレームワーク', 'sdk', 'api'],
  },
  {
    parents: ['フロントエンド', 'frontend'],
    triggers: ['react', 'nextjs', 'vue', 'svelte', 'typescript', 'javascript', 'css', 'tailwind', 'html', 'vite'],
  },
  {
    parents: ['ai', '生成ai', '人工知能'],
    triggers: ['llm', 'chatgpt', 'openai', 'claude', 'anthropic', 'gemini', 'プロンプト', 'prompt', 'mcp', 'agent', 'エージェント', '機械学習', 'comfyui', 'stablediffusion', 'lora', 'midjourney'],
  },
  {
    parents: ['動画', 'video', 'movie', '映像', 'ムービー'],
    triggers: ['クリップ', 'clip', 'reel', '切り抜き', 'youtube', 'モーショングラフィックス', 'aftereffects', 'premiere', 'davinci'],
  },
  {
    parents: ['アニメ', 'anime', 'animation', 'アニメーション'],
    triggers: ['作画', '原画', 'sakuga', '声優'],
  },
  {
    parents: ['3d', '3dcg', 'cg'],
    triggers: ['blender', 'maya', 'zbrush', 'unity', 'unreal', 'ue5', 'shader', 'シェーダー', 'モデリング', 'レンダリング', 'vrm', 'vrchat', 'mmd'],
  },
  {
    parents: ['ゲーム', 'game', 'gaming', 'ゲーミング'],
    triggers: ['steam', 'nintendo', 'switch', 'ps5', 'indiegame', 'インディーゲーム', 'gamedev', 'ゲーム制作', '攻略', 'ブルアカ', 'ブルーアーカイブ', '学マス', '学園アイドルマスター', 'デレマス', '原神', '崩壊スターレイル', 'ゼンゼロ', 'fgo', 'ウマ娘', 'ポケモン', 'モンハン'],
  },
  {
    parents: ['音楽', 'music', 'bgm'],
    triggers: ['dtm', '作曲', '編曲', 'ボーカロイド', 'ボカロ', 'vocaloid', '歌ってみた', 'mv', 'soundcloud', 'spotify', 'ライブ', 'コンサート'],
  },
  {
    parents: ['料理', 'レシピ', 'recipe', 'cooking'],
    triggers: ['グルメ', 'ごはん', 'ご飯', 'ランチ', 'ディナー', 'カフェ', 'cafe', 'スイーツ', 'ラーメン', 'お菓子', '居酒屋', 'レストラン', '食べログ'],
  },
  {
    parents: ['旅行', 'travel', 'trip', '観光'],
    triggers: ['ホテル', 'hotel', '温泉', '宿', 'お出かけ', 'スポット', '絶景', '聖地巡礼'],
  },
  {
    parents: ['ガジェット', 'gadget', 'デバイス', 'device'],
    triggers: ['キーボード', 'keyboard', 'マウス', 'モニター', 'デスク', 'desksetup', 'デスクツアー', 'iphone', 'ipad', 'macbook', 'apple', '自作pc', 'イヤホン', 'ヘッドホン'],
  },
  {
    parents: ['ファッション', 'fashion', 'コーデ', 'コーディネート'],
    triggers: ['アパレル', 'スニーカー', 'コスメ', 'メイク', '美容', 'スキンケア'],
  },
  {
    parents: ['漫画', 'マンガ', 'manga', 'comic', 'コミック'],
    triggers: ['創作漫画', 'web漫画', '4コマ', '単行本'],
  },
  {
    parents: ['小説', '読書', '書籍', 'book', 'books'],
    triggers: ['kindle', 'ライトノベル', 'ラノベ', 'エッセイ'],
  },
  {
    parents: ['写真', 'photo', 'photography', 'カメラ', 'camera'],
    triggers: ['レンズ', '一眼', 'スナップ', '現像', 'lightroom'],
  },
  {
    parents: ['素材', 'フリー素材'],
    triggers: ['テクスチャ', 'texture', 'ブラシ', 'brush', 'フォント', 'font', 'アイコン', 'icon', '背景素材', '効果音'],
  },
  {
    parents: ['勉強', '学習', 'study', 'learn'],
    triggers: ['講座', 'チュートリアル', 'tutorial', '解説', 'ノウハウ', 'tips', '入門', '教科書', '論文', 'arxiv', '研究'],
  },
  {
    parents: ['ツール', 'tool', 'tools', 'アプリ', 'app'],
    triggers: ['サービス', 'saas', '拡張機能', 'extension', 'chrome拡張', 'ショートカット', '自動化', 'ワークフロー'],
  },
  {
    parents: ['仕事', 'ビジネス', 'business'],
    triggers: ['キャリア', '転職', 'マネジメント', 'マーケティング', '資料', 'スライド', 'プレゼン', 'notion', 'obsidian'],
  },
  {
    parents: ['vtuber', 'ブイチューバー'],
    triggers: ['配信', 'ホロライブ', 'hololive', 'にじさんじ', 'nijisanji', 'ぶいすぽ'],
  },
  {
    parents: ['動物', 'ペット'],
    triggers: ['猫', 'ねこ', 'ネコ', 'cat', '犬', 'いぬ', 'イヌ', 'dog'],
  },
  {
    parents: ['買い物', 'ショッピング', 'shopping'],
    triggers: ['欲しい', 'ほしい', '購入', 'セール', 'sale', 'amazon', '楽天', 'グッズ', 'フィギュア', 'figure', '予約'],
  },
];

// 単語 -> 所属クラスタID一覧の逆引きインデックスを事前構築
const TERM_TO_CLUSTER_IDS = new Map<string, number[]>();
const NORMALIZED_CLUSTERS: string[][] = SYNONYM_CLUSTERS.map((cluster, idx) => {
  const normList = cluster.map((term) => toHiragana(term));
  for (const norm of normList) {
    const existing = TERM_TO_CLUSTER_IDS.get(norm);
    if (existing) {
      if (!existing.includes(idx)) existing.push(idx);
    } else {
      TERM_TO_CLUSTER_IDS.set(norm, [idx]);
    }
  }
  return normList;
});

const PARENT_TERM_TO_HYPERNYM_IDS = new Map<string, number[]>();
const NORMALIZED_HYPERNYM_RULES = HYPERNYM_RULES.map((rule, idx) => {
  const parents = rule.parents.map((p) => toHiragana(p));
  const triggers = rule.triggers.map((t) => toHiragana(t));
  for (const p of parents) {
    const existing = PARENT_TERM_TO_HYPERNYM_IDS.get(p);
    if (existing) {
      if (!existing.includes(idx)) existing.push(idx);
    } else {
      PARENT_TERM_TO_HYPERNYM_IDS.set(p, [idx]);
    }
  }
  return { parents, triggers, triggerPatterns: rule.triggerPatterns ?? [] };
});

const MEDIA_HINT_KEYWORDS: Array<{
  kind: 'video' | 'gif' | 'link' | 'thread';
  patterns: string[];
}> = [
  {
    kind: 'video',
    patterns: ['動画', 'ビデオ', 'ムービー', '映像', '切り抜き', 'video', 'movie', 'clip', 'reel'],
  },
  {
    kind: 'gif',
    patterns: ['gif', 'アニメgif'],
  },
  {
    kind: 'link',
    patterns: ['リンク', '記事', 'まとめ', 'ブログ', 'サイト', 'url', 'link', 'article', 'blog'],
  },
  {
    kind: 'thread',
    patterns: ['スレッド', 'ツリー', 'thread'],
  },
];

function isPlaceholderUserId(id: string | undefined): boolean {
  if (!id) return true;
  return id.startsWith('handle:') || id.startsWith('tweet:');
}

function normalizeHandle(handle: string | undefined): string {
  const cleaned = (handle ?? '').trim().replace(/^@+/, '').toLowerCase();
  return cleaned && cleaned !== 'unknown' ? cleaned : '';
}

function extractDomainsFromText(text: string): string[] {
  if (!text) return [];
  const domains: string[] = [];
  URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_RE.exec(text)) !== null) {
    try {
      const parsed = new URL(match[0]);
      const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
      if (host && !GENERIC_DOMAINS.has(host)) {
        domains.push(host);
      }
    } catch {
      // ignore invalid url
    }
  }
  return Array.from(new Set(domains));
}

function extractDomainRoot(host: string): string {
  const parts = host.split('.').filter(Boolean);
  if (parts.length <= 1) return host;
  const last = parts[parts.length - 1];
  const secondLast = parts[parts.length - 2];
  if (
    parts.length >= 3 &&
    last.length === 2 &&
    ['co', 'ne', 'or', 'ac', 'go', 'ed', 'gr', 'com', 'org', 'net'].includes(
      secondLast,
    )
  ) {
    return parts[parts.length - 3];
  }
  return secondLast;
}

function extractHashtags(text: string): string[] {
  if (!text) return [];
  const tags: string[] = [];
  HASHTAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = HASHTAG_RE.exec(text)) !== null) {
    const cleaned = toHiragana(match[1].trim());
    if (cleaned.length > 0) {
      tags.push(cleaned);
    }
  }
  return Array.from(new Set(tags));
}

function stripUrls(text: string): string {
  return text.replace(URL_RE, ' ');
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isAsciiAlnumOnly(str: string): boolean {
  return /^[a-z0-9_+#.-]+$/i.test(str);
}

/**
 * ツイート本文から特徴トークン（重み付き）を抽出する。
 * ハッシュタグ・ドメイン・英数字・カタカナ・漢字・漢字2-gram・意味のあるひらがな語を対象とする。
 */
export function extractTweetFeatureTokens(
  tweet: TweetEntity,
  opts: { includeAuthor?: boolean; includeQuoted?: boolean } = {},
): Map<string, number> {
  const weights = new Map<string, number>();
  const addToken = (key: string, weight: number) => {
    const prev = weights.get(key) ?? 0;
    if (weight > prev) {
      weights.set(key, weight);
    }
  };

  const addTextTokens = (rawText: string, factor: number) => {
    if (!rawText) return;

    // 1. ハッシュタグ（高信頼度）
    for (const ht of extractHashtags(rawText)) {
      if (ht.length >= 1) {
        addToken(`ht:${ht}`, 2.6 * factor);
      }
    }

    // 2. URLドメイン（高信頼度）
    for (const host of extractDomainsFromText(rawText)) {
      addToken(`dom:${host}`, 2.3 * factor);
      const root = extractDomainRoot(host);
      if (root.length >= 2 && root !== host) {
        addToken(`domr:${root}`, 1.7 * factor);
      }
    }

    const body = stripUrls(rawText).normalize('NFKC');

    // 3. 英数字トークン
    EN_WORD_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = EN_WORD_RE.exec(body)) !== null) {
      const word = m[0].toLowerCase().replace(/^[._-]+|[._-]+$/g, '');
      if (word.length < 2 || word.length > 32) continue;
      if (/^\d+$/.test(word)) continue;
      if (ENGLISH_STOP_WORDS.has(word)) continue;
      addToken(`en:${word}`, 1.4 * factor);
    }

    // 4. カタカナ連続語
    KATAKANA_RUN_RE.lastIndex = 0;
    while ((m = KATAKANA_RUN_RE.exec(body)) !== null) {
      const word = toHiragana(m[0]);
      if (word.length < 2 || JAPANESE_STOP_WORDS.has(word)) continue;
      addToken(`jp:${word}`, 1.55 * factor);
    }

    // 5. 漢字連続語＋複合語2-gram（3文字以上の複合漢字にも対応）
    KANJI_RUN_RE.lastIndex = 0;
    while ((m = KANJI_RUN_RE.exec(body)) !== null) {
      const run = m[0];
      if (!JAPANESE_STOP_WORDS.has(run)) {
        addToken(`jp:${run}`, 1.5 * factor);
      }
      if (run.length >= 3 && run.length <= 14) {
        for (let i = 0; i <= run.length - 2; i += 1) {
          const gram = run.slice(i, i + 2);
          if (!JAPANESE_STOP_WORDS.has(gram)) {
            addToken(`jp2:${gram}`, 0.85 * factor);
          }
        }
      }
    }

    // 5-B. 独立した1文字漢字（前後に漢字が隣接しない場合のみ、履歴からの暗黙エイリアス学習用）
    const singleKanjiRe =
      /(?<![\u4E00-\u9FFF\u3400-\u4DBF々])[\u4E00-\u9FFF\u3400-\u4DBF々](?![\u4E00-\u9FFF\u3400-\u4DBF々])/g;
    while ((m = singleKanjiRe.exec(body)) !== null) {
      const ch = m[0];
      if (!SINGLE_KANJI_STOP_WORDS.has(ch)) {
        addToken(`k1:${ch}`, 1.15 * factor);
      }
    }

    // 6. ひらがな語（3〜8文字、ストップワード除外）
    HIRAGANA_RUN_RE.lastIndex = 0;
    while ((m = HIRAGANA_RUN_RE.exec(body)) !== null) {
      const word = m[0];
      if (word.length < 3 || word.length > 8) continue;
      if (JAPANESE_STOP_WORDS.has(word)) continue;
      // 動詞・助動詞の語尾パターン（〜してい、〜ました等）を除外
      if (/(?:まし|でし|てい|ない|ある|いる|する|れる|られ|った|って|けど|から|ので)$/.test(word)) {
        continue;
      }
      addToken(`hira:${word}`, 0.9 * factor);
    }
  };

  addTextTokens(tweet.text, 1.0);
  if (opts.includeQuoted !== false && tweet.quotedPost?.text) {
    addTextTokens(tweet.quotedPost.text, 0.55);
  }
  if (opts.includeAuthor && tweet.author?.name) {
    addTextTokens(tweet.author.name, 0.45);
  }

  return weights;
}

function displayTokenLabel(tokenKey: string): string {
  const idx = tokenKey.indexOf(':');
  return idx >= 0 ? tokenKey.slice(idx + 1) : tokenKey;
}

const SINGLE_KANJI_RE = /^[\u4E00-\u9FFF\u3400-\u4DBF々]$/;
const KANJI_ONLY_RE = /^[\u4E00-\u9FFF\u3400-\u4DBF々]+$/;
const KANA_ONLY_RE = /^[\u3041-\u3096\u30A1-\u30FCー]+$/;
const WEAK_KANA_PART_RE =
  /(?:まし|でし|てい|ない|ある|いる|する|れる|られ|った|って|けど|から|ので)$/;
const EXPLICIT_SEPARATOR_RE = /[\s\u3000/・|_＆&+()「」【】『』（）\-]/;
const SCRIPT_SEGMENT_RE =
  /[\u4E00-\u9FFF\u3400-\u4DBF々]+|[\u30A1-\u30FC]+|[\u3041-\u3096ー]+|[a-z0-9_+#]+/gi;

function toCompactSearchText(text: string): string {
  return text.replace(/[\s\u3000・._\-/|＆&]+/g, '');
}

/**
 * 記号区切りに加えて、漢字 / カタカナ / ひらがな / 英数字の文字種境界でも意味チャンクへ分割する。
 * 例: "橘ノゾミ" -> ["橘", "のぞみ"], "AI開発ツール" -> ["ai", "開発", "つーる"], "藤田ことね" -> ["藤田", "ことね"]
 */
export function splitSemanticParts(rawTerm: string): string[] {
  const cleaned = rawTerm.trim().replace(/^#+/, '');
  if (!cleaned) return [];
  const roughParts = cleaned
    .normalize('NFKC')
    .split(/[\s\u3000/・|_＆&+()「」【】『』（）\-]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const result: string[] = [];
  const seen = new Set<string>();
  const pushPart = (p: string) => {
    const norm = toHiragana(p);
    if (!norm || seen.has(norm)) return;
    seen.add(norm);
    result.push(norm);
  };

  for (const chunk of roughParts) {
    const scriptMatches = chunk.match(SCRIPT_SEGMENT_RE);
    if (scriptMatches && scriptMatches.length >= 2) {
      for (const seg of scriptMatches) {
        pushPart(seg);
      }
    } else {
      pushPart(chunk);
    }
  }
  return result;
}

function matchTermInText(
  normalizedText: string,
  normalizedTerm: string,
  romajiText: string | null,
  compactText?: string | null,
): 'exact_word' | 'substring' | 'prefix' | 'single_kanji' | 'romaji' | null {
  if (!normalizedTerm || !normalizedText) return null;

  if (isAsciiAlnumOnly(normalizedTerm)) {
    if (normalizedTerm.length < 2) return null;
    const exactRe = new RegExp(
      `(?:^|[^a-z0-9_])${escapeRegExp(normalizedTerm)}(?:$|[^a-z0-9_])`,
      'i',
    );
    if (exactRe.test(normalizedText)) {
      return 'exact_word';
    }
    // 4文字以上の英単語は単数/複数・派生語（shader -> shaders, illust -> illustration）を前方一致で拾う
    if (normalizedTerm.length >= 4) {
      const prefixRe = new RegExp(
        `(?:^|[^a-z0-9_])${escapeRegExp(normalizedTerm)}[a-z]{1,8}(?:$|[^a-z0-9_])`,
        'i',
      );
      if (prefixRe.test(normalizedText)) {
        return 'prefix';
      }
    }
    return null;
  }

  if (normalizedTerm.length === 1) {
    // 漢字1文字は前後が「非漢字」であれば独立語としてマッチ（「絵を描いた」「猫かわいい」はOK、「絵画」「愛猫家」は除外）
    if (SINGLE_KANJI_RE.test(normalizedTerm)) {
      const re = new RegExp(
        `(?:^|[^\\u4E00-\\u9FFF\\u3400-\\u4DBF々])${escapeRegExp(normalizedTerm)}(?:$|[^\\u4E00-\\u9FFF\\u3400-\\u4DBF々])`,
      );
      return re.test(normalizedText) ? 'single_kanji' : null;
    }
    const re = new RegExp(
      `(?:^|[\\s\\u3000#「『【（(\\[/・,、。])${escapeRegExp(normalizedTerm)}(?:$|[\\s\\u3000」』】）)\\]/・,、。])`,
    );
    return re.test(normalizedText) ? 'exact_word' : null;
  }

  if (normalizedText.includes(normalizedTerm)) {
    return 'substring';
  }

  // 末尾長音符のゆれ吸収（例: シェーダー ⇔ シェーダ, サーバー ⇔ サーバ）
  if (normalizedTerm.length >= 3 && normalizedTerm.endsWith('ー')) {
    const trimmedLong = normalizedTerm.slice(0, -1);
    if (trimmedLong.length >= 2 && normalizedText.includes(trimmedLong)) {
      return 'substring';
    }
  }

  // 空白・中黒・ドット差の吸収（例: "橘 ノゾミ" ⇔ "橘ノゾミ", "Next js" ⇔ "Next.js"）
  if (compactText && normalizedTerm.length >= 3) {
    const compactTerm = toCompactSearchText(normalizedTerm);
    if (compactTerm.length >= 3 && compactText.includes(compactTerm)) {
      return 'substring';
    }
  }

  if (romajiText && normalizedTerm.length >= 3) {
    const termRomaji = normalizeRomaji(kanaToRomaji(normalizedTerm, 'drop'));
    if (termRomaji.length >= 3 && /^[a-z]+$/.test(termRomaji)) {
      const re = new RegExp(`(?:^|[^a-z])${escapeRegExp(termRomaji)}(?:$|[^a-z])`);
      if (re.test(romajiText)) {
        return 'romaji';
      }
    }
  }

  return null;
}

function findMatchingClusterIdsForName(rawName: string, normName: string): number[] {
  const matched = new Set<number>();
  const direct = TERM_TO_CLUSTER_IDS.get(normName);
  if (direct) {
    for (const cid of direct) matched.add(cid);
  }
  const semanticParts = splitSemanticParts(rawName);
  for (const part of semanticParts) {
    if (part.length < 2 && !SINGLE_KANJI_RE.test(part)) continue;
    const hits = TERM_TO_CLUSTER_IDS.get(part);
    if (hits) {
      for (const cid of hits) matched.add(cid);
    }
  }
  return Array.from(matched);
}

function findMatchingHypernymIdsForName(rawName: string, normName: string): number[] {
  const matched = new Set<number>();
  const direct = PARENT_TERM_TO_HYPERNYM_IDS.get(normName);
  if (direct) {
    for (const hid of direct) matched.add(hid);
  }
  const semanticParts = splitSemanticParts(rawName);
  for (const part of semanticParts) {
    if (part.length < 2 && !SINGLE_KANJI_RE.test(part)) continue;
    const hits = PARENT_TERM_TO_HYPERNYM_IDS.get(part);
    if (hits) {
      for (const hid of hits) matched.add(hid);
    }
  }
  return Array.from(matched);
}

interface TargetTweetSignals {
  tweets: TweetEntity[];
  authorIds: Set<string>;
  authorHandles: Set<string>;
  quotedAuthorHandles: Set<string>;
  hashtags: Set<string>;
  domains: Set<string>;
  domainRoots: Set<string>;
  normalizedBody: string;
  compactBody: string;
  normalizedAuthorMeta: string;
  compactAuthorMeta: string;
  normalizedQuotedBody: string;
  compactQuotedBody: string;
  romajiBody: string;
  bodyClusterHits: Map<number, string>; // clusterId -> 本文中で一致した語
  bodyHypernymHits: Map<number, string>; // hypernymRuleId -> 本文中で一致した子トリガー語
  bodyTokens: Map<string, number>;
  hasVideo: boolean;
  hasGif: boolean;
  hasPhoto: boolean;
  hasQuote: boolean;
  hasLink: boolean;
  hasThread: boolean;
}

function buildTargetTweetSignals(
  tweets: ReadonlyArray<TweetEntity>,
): TargetTweetSignals {
  const authorIds = new Set<string>();
  const authorHandles = new Set<string>();
  const quotedAuthorHandles = new Set<string>();
  const hashtags = new Set<string>();
  const domains = new Set<string>();
  const domainRoots = new Set<string>();
  const bodyParts: string[] = [];
  const authorParts: string[] = [];
  const quotedParts: string[] = [];
  const mergedTokens = new Map<string, number>();

  let hasVideo = false;
  let hasGif = false;
  let hasPhoto = false;
  let hasQuote = false;
  let hasLink = false;
  let hasThread = false;

  for (const tweet of tweets) {
    if (!isPlaceholderUserId(tweet.author?.id)) {
      authorIds.add(tweet.author.id);
    }
    const handle = normalizeHandle(tweet.author?.handle);
    if (handle) {
      authorHandles.add(handle);
      authorParts.push(handle);
    }
    if (tweet.author?.name) {
      authorParts.push(tweet.author.name);
    }

    if (tweet.text) {
      bodyParts.push(stripUrls(tweet.text));
      for (const ht of extractHashtags(tweet.text)) hashtags.add(ht);
      for (const dom of extractDomainsFromText(tweet.text)) {
        domains.add(dom);
        domainRoots.add(extractDomainRoot(dom));
        hasLink = true;
      }
      if (!hasLink && URL_RE.test(tweet.text)) {
        hasLink = true;
      }
      URL_RE.lastIndex = 0;
    }

    if (tweet.quotedPost) {
      hasQuote = true;
      const qHandle = normalizeHandle(tweet.quotedPost.authorHandle);
      if (qHandle) {
        quotedAuthorHandles.add(qHandle);
        quotedParts.push(qHandle);
      }
      if (tweet.quotedPost.authorName) {
        quotedParts.push(tweet.quotedPost.authorName);
      }
      if (tweet.quotedPost.text) {
        quotedParts.push(stripUrls(tweet.quotedPost.text));
        for (const ht of extractHashtags(tweet.quotedPost.text)) hashtags.add(ht);
        for (const dom of extractDomainsFromText(tweet.quotedPost.text)) {
          domains.add(dom);
          domainRoots.add(extractDomainRoot(dom));
        }
      }
    }

    for (const m of tweet.media ?? []) {
      if (m.type === 'video') hasVideo = true;
      else if (m.type === 'animated_gif') hasGif = true;
      else if (m.type === 'photo') hasPhoto = true;
    }
    if (tweet.hasThread) hasThread = true;

    const tweetTokens = extractTweetFeatureTokens(tweet, {
      includeAuthor: false,
      includeQuoted: true,
    });
    for (const [tok, w] of tweetTokens) {
      const prev = mergedTokens.get(tok) ?? 0;
      mergedTokens.set(tok, prev + w / tweets.length);
    }
  }

  const normalizedBody = toHiragana(bodyParts.join('\n'));
  const compactBody = toCompactSearchText(normalizedBody);
  const normalizedAuthorMeta = toHiragana(authorParts.join(' '));
  const compactAuthorMeta = toCompactSearchText(normalizedAuthorMeta);
  const normalizedQuotedBody = toHiragana(quotedParts.join('\n'));
  const compactQuotedBody = toCompactSearchText(normalizedQuotedBody);
  const romajiBody = normalizeRomaji(kanaToRomaji(normalizedBody, 'drop'));

  // 本文・ハッシュタグ・ドメインが該当する同義語クラスタを事前検出
  const bodyClusterHits = new Map<number, string>();
  for (let cid = 0; cid < NORMALIZED_CLUSTERS.length; cid += 1) {
    const terms = NORMALIZED_CLUSTERS[cid];
    for (const term of terms) {
      if (
        hashtags.has(term) ||
        domainRoots.has(term) ||
        matchTermInText(normalizedBody, term, null, compactBody) !== null
      ) {
        bodyClusterHits.set(cid, term);
        break;
      }
    }
  }

  // 本文・ハッシュタグ・ドメインが該当する上位概念ルール（子→親の一方向）を事前検出
  const bodyHypernymHits = new Map<number, string>();
  for (let hid = 0; hid < NORMALIZED_HYPERNYM_RULES.length; hid += 1) {
    const rule = NORMALIZED_HYPERNYM_RULES[hid];
    let hitTerm: string | null = null;
    for (const trigger of rule.triggers) {
      if (
        hashtags.has(trigger) ||
        domainRoots.has(trigger) ||
        matchTermInText(normalizedBody, trigger, null, compactBody) !== null
      ) {
        hitTerm = trigger;
        break;
      }
    }
    if (!hitTerm && rule.triggerPatterns.length > 0) {
      for (const re of rule.triggerPatterns) {
        const m = normalizedBody.match(re);
        if (m) {
          hitTerm = m[0].trim();
          break;
        }
      }
    }
    if (hitTerm) {
      bodyHypernymHits.set(hid, hitTerm);
    }
  }

  return {
    tweets: [...tweets],
    authorIds,
    authorHandles,
    quotedAuthorHandles,
    hashtags,
    domains,
    domainRoots,
    normalizedBody,
    compactBody,
    normalizedAuthorMeta,
    compactAuthorMeta,
    normalizedQuotedBody,
    compactQuotedBody,
    romajiBody,
    bodyClusterHits,
    bodyHypernymHits,
    bodyTokens: mergedTokens,
    hasVideo,
    hasGif,
    hasPhoto,
    hasQuote,
    hasLink,
    hasThread,
  };
}

interface ContentMatchHit {
  score: number;
  tier: 1 | 2 | 3;
  reason: RecommendationReason;
  detail: string;
}

/**
 * 1つの語句（フォルダ名・タグ名または登録キーワード）がポスト内容に一致するか評価する。
 */
function scoreSingleTermMatch(
  rawTerm: string,
  signals: TargetTweetSignals,
  isUserKeyword: boolean,
): ContentMatchHit | null {
  const cleanedRaw = rawTerm.trim().replace(/^#+/, '');
  const normTerm = toHiragana(cleanedRaw);
  if (!normTerm) return null;

  const baseReason: RecommendationReason = isUserKeyword
    ? 'keyword_match'
    : 'text_match';
  const boost = isUserKeyword ? 1.12 : 1.0;

  let best: ContentMatchHit | null = null;
  const consider = (hit: ContentMatchHit) => {
    if (
      !best ||
      hit.tier < best.tier ||
      (hit.tier === best.tier && hit.score > best.score)
    ) {
      best = hit;
    }
  };

  // 1. ハッシュタグ直接一致・部分一致（Tier 1 最高確度）
  const compactNormTerm = toCompactSearchText(normTerm);
  for (const ht of signals.hashtags) {
    if (ht === normTerm || (compactNormTerm.length >= 2 && ht === compactNormTerm)) {
      consider({
        score: 8.6 * boost,
        tier: 1,
        reason: baseReason,
        detail: isUserKeyword
          ? `登録キーワード一致: #${cleanedRaw}`
          : `ハッシュタグ一致: #${cleanedRaw}`,
      });
    } else if (normTerm.length >= 2 && ht.length >= 2) {
      const htContainsTerm =
        ht.includes(normTerm) ||
        (compactNormTerm.length >= 2 && ht.includes(compactNormTerm));
      const termContainsHt =
        normTerm.includes(ht) ||
        (compactNormTerm.length >= 2 && compactNormTerm.includes(ht));
      if (htContainsTerm || termContainsHt) {
        const ratio =
          Math.min(ht.length, normTerm.length) /
          Math.max(ht.length, normTerm.length);
        const isStrongKanjiOrLongTerm =
          (htContainsTerm &&
            (normTerm.length >= 3 || KANJI_ONLY_RE.test(normTerm))) ||
          (termContainsHt && (ht.length >= 3 || KANJI_ONLY_RE.test(ht)));
        const minRatio = isStrongKanjiOrLongTerm ? 0.25 : 0.5;
        if (ratio >= minRatio) {
          consider({
            score: (5.2 + ratio * 1.8) * boost,
            tier: 1,
            reason: baseReason,
            detail: `ハッシュタグ部分一致: #${ht}`,
          });
        }
      }
    }
  }

  // 2. URLドメイン一致（Tier 1）
  for (const dom of signals.domains) {
    if (dom === normTerm) {
      consider({
        score: 7.4 * boost,
        tier: 1,
        reason: baseReason,
        detail: `URLドメイン一致: ${dom}`,
      });
    }
  }
  for (const root of signals.domainRoots) {
    if (root.length >= 3 && root === normTerm) {
      consider({
        score: 6.8 * boost,
        tier: 1,
        reason: baseReason,
        detail: `URLサイト一致: ${root}`,
      });
    }
  }

  // 3. ポスト本文の直接一致（Tier 1 最優先）
  const bodyHit = matchTermInText(
    signals.normalizedBody,
    normTerm,
    signals.romajiBody,
    signals.compactBody,
  );
  if (bodyHit === 'exact_word') {
    consider({
      score: 7.2 * boost,
      tier: 1,
      reason: baseReason,
      detail: isUserKeyword
        ? `登録キーワード一致: "${cleanedRaw}"`
        : `本文一致: "${cleanedRaw}"`,
    });
  } else if (bodyHit === 'substring') {
    consider({
      score: (normTerm.length >= 3 ? 6.8 : 5.4) * boost,
      tier: 1,
      reason: baseReason,
      detail: isUserKeyword
        ? `登録キーワード一致: "${cleanedRaw}"`
        : `本文一致: "${cleanedRaw}"`,
    });
  } else if (bodyHit === 'prefix') {
    consider({
      score: 5.1 * boost,
      tier: 1,
      reason: baseReason,
      detail: isUserKeyword
        ? `登録キーワード前方一致: "${cleanedRaw}"`
        : `本文部分一致: "${cleanedRaw}"`,
    });
  } else if (bodyHit === 'single_kanji') {
    consider({
      score: 4.3 * boost,
      tier: 1,
      reason: baseReason,
      detail: isUserKeyword
        ? `登録キーワード一致: "${cleanedRaw}"`
        : `本文一致: "${cleanedRaw}"`,
    });
  } else if (bodyHit === 'romaji') {
    consider({
      score: 4.8 * boost,
      tier: 1,
      reason: baseReason,
      detail: `読み一致: "${cleanedRaw}"`,
    });
  }

  // 4. 日英・定番同義語クラスタ一致（双方向）＆上位概念一致（子→親の一方向）（Tier 1）
  const clusterIds = findMatchingClusterIdsForName(cleanedRaw, normTerm);
  for (const cid of clusterIds) {
    const matchedBodyTerm = signals.bodyClusterHits.get(cid);
    if (matchedBodyTerm) {
      consider({
        score: 5.2 * boost,
        tier: 1,
        reason: isUserKeyword ? 'keyword_match' : 'synonym_match',
        detail: `関連語一致: "${cleanedRaw}" ⇔ "${matchedBodyTerm}"`,
      });
    }
  }
  const hypernymIds = findMatchingHypernymIdsForName(cleanedRaw, normTerm);
  for (const hid of hypernymIds) {
    const matchedTrigger = signals.bodyHypernymHits.get(hid);
    if (matchedTrigger) {
      consider({
        score: 5.0 * boost,
        tier: 1,
        reason: isUserKeyword ? 'keyword_match' : 'synonym_match',
        detail: `上位カテゴリ一致: "${cleanedRaw}" ← "${matchedTrigger}"`,
      });
    }
  }

  // 5. 複合名（記号区切り＋漢字/カナ/英字の文字種境界分割）の部分一致（Tier 1）
  // 「学マス」→ ["学", "ます"] のような2文字かな断片が「持っていきます」等の丁寧語・一般語に
  // 誤爆するのを防ぐため、かな単体パーツは3文字以上かつ動詞/助動詞語尾でないもののみ有効とする。
  const rawSemanticParts = splitSemanticParts(cleanedRaw);
  const hasExplicitSeparator = EXPLICIT_SEPARATOR_RE.test(
    cleanedRaw.normalize('NFKC'),
  );
  const meaningfulParts = rawSemanticParts.filter((p) => {
    if (JAPANESE_STOP_WORDS.has(p) || ENGLISH_STOP_WORDS.has(p)) return false;
    if (KANA_ONLY_RE.test(p)) {
      return p.length >= 3 && !WEAK_KANA_PART_RE.test(p);
    }
    return p.length >= 2;
  });
  if (rawSemanticParts.length >= 2 && meaningfulParts.length > 0) {
    const matchedWords: string[] = [];
    for (const part of meaningfulParts) {
      const partHit =
        signals.hashtags.has(part) ||
        signals.domainRoots.has(part) ||
        Array.from(signals.hashtags).some(
          (ht) => part.length >= 2 && ht.includes(part),
        ) ||
        matchTermInText(
          signals.normalizedBody,
          part,
          signals.romajiBody,
          signals.compactBody,
        ) !== null;
      if (partHit) {
        matchedWords.push(part);
      }
    }
    if (matchedWords.length > 0) {
      const ratio = matchedWords.length / meaningfulParts.length;
      if (
        matchedWords.length === meaningfulParts.length &&
        meaningfulParts.length >= 2
      ) {
        consider({
          score: 6.4 * boost,
          tier: 1,
          reason: baseReason,
          detail: `本文一致: "${matchedWords.join(' / ')}"`,
        });
      } else {
        const hasStrongPart = matchedWords.some(
          (w) => w.length >= 3 || (KANJI_ONLY_RE.test(w) && w.length >= 2),
        );
        const canSinglePartMatch =
          hasStrongPart &&
          (hasExplicitSeparator ||
            matchedWords[0].length >= 3 ||
            (KANJI_ONLY_RE.test(matchedWords[0]) && matchedWords[0].length >= 2));
        if (
          (ratio >= 0.5 && hasStrongPart) ||
          (meaningfulParts.length === 1 && canSinglePartMatch)
        ) {
          const partScore =
            meaningfulParts.length === 1
              ? // 例: "橘ノゾミ" -> ["橘", "のぞみ"] で "のぞみ"(3文字) が一致
                matchedWords[0].length >= 3
                  ? 4.7
                  : 3.9
              : 3.8 + ratio * 1.4;
          consider({
            score: partScore * boost,
            tier: 1,
            reason: baseReason,
            detail: `本文部分一致: "${matchedWords.join(' / ')}"`,
          });
        }
      }
    }
  }

  // 5-B. 長い漢字複合語（4文字以上の漢字連続）の部分一致（例: タグ「機械学習」⇔ 本文「学習」）
  const currentBest = best as ContentMatchHit | null;
  if (!currentBest || currentBest.score < 4.2 * boost) {
    const kanjiRuns = cleanedRaw.match(/[\u4E00-\u9FFF\u3400-\u4DBF々]{4,}/g) ?? [];
    for (const run of kanjiRuns) {
      const matchedSubKanji: string[] = [];
      for (let len = 3; len >= 2; len -= 1) {
        for (let i = 0; i <= run.length - len; i += 1) {
          const sub = run.slice(i, i + len);
          if (JAPANESE_STOP_WORDS.has(sub)) continue;
          if (matchedSubKanji.some((existing) => existing.includes(sub))) {
            continue;
          }
          if (signals.normalizedBody.includes(sub)) {
            matchedSubKanji.push(sub);
          }
        }
      }
      if (matchedSubKanji.length > 0) {
        const longest = Math.max(...matchedSubKanji.map((s) => s.length));
        const coveredChars = Math.min(
          run.length,
          matchedSubKanji.reduce((sum, s) => sum + s.length, 0),
        );
        const coverage = coveredChars / run.length;
        if (longest >= 3 || coverage >= 0.5) {
          consider({
            score: (longest >= 3 ? 4.4 : 3.7 + coverage * 0.6) * boost,
            tier: 1,
            reason: baseReason,
            detail: `漢字部分一致: "${matchedSubKanji.slice(0, 2).join(' / ')}"`,
          });
        }
      }
    }
  }

  // 6. 投稿者名・ハンドル一致（Tier 2：本文より1段下）
  if (signals.normalizedAuthorMeta) {
    const authorHit = matchTermInText(
      signals.normalizedAuthorMeta,
      normTerm,
      null,
      signals.compactAuthorMeta,
    );
    if (authorHit) {
      consider({
        score: 4.0 * boost,
        tier: 2,
        reason: 'author_history',
        detail: `投稿者名に一致: "${cleanedRaw}"`,
      });
    }
  }

  // 7. 引用ポスト本文一致（Tier 2）
  if (signals.normalizedQuotedBody) {
    const quotedHit = matchTermInText(
      signals.normalizedQuotedBody,
      normTerm,
      null,
      signals.compactQuotedBody,
    );
    if (quotedHit) {
      consider({
        score: 3.6 * boost,
        tier: 2,
        reason: 'quoted_match',
        detail: `引用ポストに一致: "${cleanedRaw}"`,
      });
    }
  }

  // 8. フォルダ/タグ名自体がメディア種別（「動画」「GIF」「スレッド」等）を示す場合
  if (!isUserKeyword) {
    for (const hint of MEDIA_HINT_KEYWORDS) {
      const active =
        (hint.kind === 'video' && signals.hasVideo) ||
        (hint.kind === 'gif' && signals.hasGif) ||
        (hint.kind === 'link' && signals.hasLink) ||
        (hint.kind === 'thread' && signals.hasThread);
      if (!active) continue;
      if (
        hint.patterns.some((pat) => {
          const normPat = toHiragana(pat);
          return normTerm === normPat || normTerm.includes(normPat);
        })
      ) {
        consider({
          score: 3.0,
          tier: 2,
          reason: 'media_match',
          detail: `メディア種別一致: "${cleanedRaw}"`,
        });
      }
    }
  }

  return best;
}

function scoreEntityContentMatch(
  entity: { name: string; keywords?: string[] },
  signals: TargetTweetSignals,
): ContentMatchHit | null {
  let best = scoreSingleTermMatch(entity.name, signals, false);
  for (const kw of entity.keywords ?? []) {
    const hit = scoreSingleTermMatch(kw, signals, true);
    if (
      hit &&
      (!best ||
        hit.tier < best.tier ||
        (hit.tier === best.tier && hit.score > best.score))
    ) {
      best = hit;
    }
  }
  return best;
}

interface ScoreEntry {
  score: number;
  tier: 1 | 2 | 3;
  coCount: number;
  reason: RecommendationReason;
  detail: string;
  bestSignal: number;
  bestTier: 1 | 2 | 3;
}

function addScore(
  map: Map<string, ScoreEntry>,
  id: string,
  delta: number,
  tier: 1 | 2 | 3,
  coCountDelta: number,
  reason: RecommendationReason,
  detail: string,
): void {
  if (delta <= 0) return;
  const prev = map.get(id);
  if (!prev) {
    map.set(id, {
      score: delta,
      tier,
      coCount: coCountDelta,
      reason,
      detail,
      bestSignal: delta,
      bestTier: tier,
    });
  } else {
    prev.score += delta;
    prev.coCount += coCountDelta;
    if (tier < prev.tier) {
      prev.tier = tier;
    }
    // より上位のTier（例: 本文一致）が理由として優先される
    if (
      tier < prev.bestTier ||
      (tier === prev.bestTier && delta > prev.bestSignal)
    ) {
      prev.bestTier = tier;
      prev.bestSignal = delta;
      prev.reason = reason;
      prev.detail = detail;
    }
  }
}

/**
 * Empirical Bayes / Beta-Binomial 平滑化による事後確率推定。
 * 少数サンプル（1/1 = 100%等）での過学習を防ぎ、全体ベースレートへ緩やかに引き戻す。
 */
export function empiricalBayesRate(
  positiveCount: number,
  totalCount: number,
  priorRate: number,
  smoothingStrength = 2.0,
): number {
  if (totalCount <= 0) return priorRate;
  const clampedPrior = Math.max(0.01, Math.min(0.95, priorRate));
  return (
    (positiveCount + smoothingStrength * clampedPrior) /
    (totalCount + smoothingStrength)
  );
}

export function computeOrgRecommendations({
  bookmarks,
  currentFolderIds,
  currentTagIds,
  folders,
  tags,
  targetTweet,
  targetTweets,
  tweetsById,
  semanticNeighbors,
  semanticFolderScores,
  semanticTagScores,
  excludeTweetId,
  excludeTweetIds,
  maxFolders = 3,
  maxTags = 5,
}: ComputeOrgRecommendationsParams): OrgRecommendationsResult {
  const effectiveTargetTweets: TweetEntity[] = [];
  if (targetTweets && targetTweets.length > 0) {
    effectiveTargetTweets.push(...targetTweets);
  } else if (targetTweet) {
    effectiveTargetTweets.push(targetTweet);
  }

  if (
    currentFolderIds.length === 0 &&
    currentTagIds.length === 0 &&
    effectiveTargetTweets.length === 0
  ) {
    return { recommendedFolders: [], recommendedTags: [] };
  }

  const excludedIds = new Set<string>();
  if (excludeTweetId) excludedIds.add(excludeTweetId);
  if (excludeTweetIds) {
    for (const id of excludeTweetIds) excludedIds.add(id);
  }
  for (const t of effectiveTargetTweets) {
    if (t.id) excludedIds.add(t.id);
  }

  const currentFolderSet = new Set(currentFolderIds);
  const currentTagSet = new Set(currentTagIds);
  const folderById = new Map(folders.map((f) => [f.id, f]));
  const tagById = new Map(tags.map((t) => [t.id, t]));

  const tagScores = new Map<string, ScoreEntry>();
  const folderScores = new Map<string, ScoreEntry>();

  const signals =
    effectiveTargetTweets.length > 0
      ? buildTargetTweetSignals(effectiveTargetTweets)
      : null;

  // -----------------------------------------------------------------------
  // Pass 1: 過去ブックマークの集計（クラス別特徴語プロファイル・投稿者履歴・共起）
  // -----------------------------------------------------------------------
  const folderTotal = new Map<string, number>();
  const tagTotal = new Map<string, number>();
  const folderClassCount = new Map<string, number>();
  const tagClassCount = new Map<string, number>();

  const folderToTag = new Map<string, Map<string, number>>();
  const tagToTag = new Map<string, Map<string, number>>();
  const tagToFolder = new Map<string, Map<string, number>>();
  const folderToFolder = new Map<string, Map<string, number>>();

  const incNested = (
    outer: Map<string, Map<string, number>>,
    src: string,
    dst: string,
  ) => {
    let inner = outer.get(src);
    if (!inner) {
      inner = new Map<string, number>();
      outer.set(src, inner);
    }
    inner.set(dst, (inner.get(dst) ?? 0) + 1);
  };

  let sameAuthorTotal = 0;
  const sameAuthorFolderCounts = new Map<string, number>();
  const sameAuthorTagCounts = new Map<string, number>();

  let quotedAuthorTotal = 0;
  const quotedAuthorFolderCounts = new Map<string, number>();
  const quotedAuthorTagCounts = new Map<string, number>();

  const folderVideoCounts = new Map<string, number>();
  const tagVideoCounts = new Map<string, number>();

  // クラス別トークン頻度（PMI × IDF 特徴語学習用）
  // token -> folderId/tagId -> count
  const tokenFolderFreq = new Map<string, Map<string, number>>();
  const tokenTagFreq = new Map<string, Map<string, number>>();
  const docFreq = new Map<string, number>();
  let totalTokenizedDocs = 0;

  // ターゲットに存在するトークンだけクラス集計すると計算量・メモリが極小かつ超高速！
  const targetTokenSet = signals ? new Set(signals.bodyTokens.keys()) : null;
  const candidateHistory: Array<{
    bm: Pick<AccountBookmark, 'tweetId' | 'folderIds' | 'tagIds' | 'status'>;
    tokens: Map<string, number>;
  }> = [];
  const needTextLearning = Boolean(
    signals && tweetsById && tweetsById.size > 0 && signals.bodyTokens.size > 0,
  );

  for (const bm of bookmarks) {
    if (bm.status === 'trashed') continue;
    if (excludedIds.has(bm.tweetId)) continue;

    const bmFolders = bm.folderIds;
    const bmTags = bm.tagIds;
    const hasOrg = bmFolders.length > 0 || bmTags.length > 0;

    for (const fid of bmFolders) {
      if (folderById.has(fid)) {
        folderClassCount.set(fid, (folderClassCount.get(fid) ?? 0) + 1);
      }
    }
    for (const tid of bmTags) {
      if (tagById.has(tid)) {
        tagClassCount.set(tid, (tagClassCount.get(tid) ?? 0) + 1);
      }
    }

    // 共起集計
    if (currentFolderSet.size > 0) {
      for (const fid of bmFolders) {
        if (!currentFolderSet.has(fid)) continue;
        folderTotal.set(fid, (folderTotal.get(fid) ?? 0) + 1);
        for (const tid of bmTags) {
          if (!currentTagSet.has(tid) && tagById.has(tid)) {
            incNested(folderToTag, fid, tid);
          }
        }
        for (const otherFid of bmFolders) {
          if (
            otherFid !== fid &&
            !currentFolderSet.has(otherFid) &&
            folderById.has(otherFid)
          ) {
            incNested(folderToFolder, fid, otherFid);
          }
        }
      }
    }

    if (currentTagSet.size > 0) {
      for (const tid of bmTags) {
        if (!currentTagSet.has(tid)) continue;
        tagTotal.set(tid, (tagTotal.get(tid) ?? 0) + 1);
        for (const otherTid of bmTags) {
          if (
            otherTid !== tid &&
            !currentTagSet.has(otherTid) &&
            tagById.has(otherTid)
          ) {
            incNested(tagToTag, tid, otherTid);
          }
        }
        for (const fid of bmFolders) {
          if (!currentFolderSet.has(fid) && folderById.has(fid)) {
            incNested(tagToFolder, tid, fid);
          }
        }
      }
    }

    if (signals && tweetsById && hasOrg) {
      const histTweet = tweetsById.get(bm.tweetId);
      if (!histTweet) continue;

      const histAuthorId = histTweet.author?.id;
      const histHandle = normalizeHandle(histTweet.author?.handle);

      const isSameAuthor =
        (!isPlaceholderUserId(histAuthorId) &&
          signals.authorIds.has(histAuthorId)) ||
        (histHandle !== '' && signals.authorHandles.has(histHandle));

      if (isSameAuthor) {
        sameAuthorTotal += 1;
        for (const fid of bmFolders) {
          if (!currentFolderSet.has(fid) && folderById.has(fid)) {
            sameAuthorFolderCounts.set(
              fid,
              (sameAuthorFolderCounts.get(fid) ?? 0) + 1,
            );
          }
        }
        for (const tid of bmTags) {
          if (!currentTagSet.has(tid) && tagById.has(tid)) {
            sameAuthorTagCounts.set(
              tid,
              (sameAuthorTagCounts.get(tid) ?? 0) + 1,
            );
          }
        }
      } else if (
        histHandle !== '' &&
        signals.quotedAuthorHandles.has(histHandle)
      ) {
        quotedAuthorTotal += 1;
        for (const fid of bmFolders) {
          if (!currentFolderSet.has(fid) && folderById.has(fid)) {
            quotedAuthorFolderCounts.set(
              fid,
              (quotedAuthorFolderCounts.get(fid) ?? 0) + 1,
            );
          }
        }
        for (const tid of bmTags) {
          if (!currentTagSet.has(tid) && tagById.has(tid)) {
            quotedAuthorTagCounts.set(
              tid,
              (quotedAuthorTagCounts.get(tid) ?? 0) + 1,
            );
          }
        }
      }

      if (
        signals.hasVideo &&
        histTweet.media?.some(
          (m) => m.type === 'video' || m.type === 'animated_gif',
        )
      ) {
        for (const fid of bmFolders) {
          if (folderById.has(fid)) {
            folderVideoCounts.set(fid, (folderVideoCounts.get(fid) ?? 0) + 1);
          }
        }
        for (const tid of bmTags) {
          if (tagById.has(tid)) {
            tagVideoCounts.set(tid, (tagVideoCounts.get(tid) ?? 0) + 1);
          }
        }
      }

      if (needTextLearning && targetTokenSet) {
        const histTokens = extractTweetFeatureTokens(histTweet, {
          includeAuthor: false,
          includeQuoted: true,
        });
        if (histTokens.size > 0) {
          totalTokenizedDocs += 1;
          let hasOverlap = false;
          for (const tok of histTokens.keys()) {
            docFreq.set(tok, (docFreq.get(tok) ?? 0) + 1);
            if (targetTokenSet.has(tok)) {
              hasOverlap = true;
              for (const fid of bmFolders) {
                if (!currentFolderSet.has(fid) && folderById.has(fid)) {
                  incNested(tokenFolderFreq, tok, fid);
                }
              }
              for (const tid of bmTags) {
                if (!currentTagSet.has(tid) && tagById.has(tid)) {
                  incNested(tokenTagFreq, tok, tid);
                }
              }
            }
          }
          if (hasOverlap) {
            candidateHistory.push({ bm, tokens: histTokens });
          }
        }
      }
    }
  }

  // -----------------------------------------------------------------------
  // Tier 1-A: ポスト本文・ハッシュタグ・ドメイン・登録キーワード・同義語一致（最優先！）
  // -----------------------------------------------------------------------
  if (signals) {
    for (const folder of folders) {
      if (currentFolderSet.has(folder.id)) continue;
      const hit = scoreEntityContentMatch(folder, signals);
      if (hit) {
        addScore(
          folderScores,
          folder.id,
          hit.score,
          hit.tier,
          1,
          hit.reason,
          hit.detail,
        );
      }
    }

    for (const tag of tags) {
      if (currentTagSet.has(tag.id)) continue;
      const hit = scoreEntityContentMatch(tag, signals);
      if (hit) {
        addScore(
          tagScores,
          tag.id,
          hit.score,
          hit.tier,
          1,
          hit.reason,
          hit.detail,
        );
      }
    }
  }

  // -----------------------------------------------------------------------
  // Stage 1/2: Smoothed PPMI（暗黙エイリアス学習）＋ Complement Naive Bayes（CNB）
  // 1) Smoothed PPMI: 過去の分類履歴で特定タグ・フォルダと繰り返し共起する語（略称・愛称・固有名詞等）を汎用学習
  // 2) Complement Naive Bayes (CNB): 使用頻度の偏りが大きいタグ群でも破綻しない複数語プロファイル分類
  // -----------------------------------------------------------------------
  if (signals && needTextLearning && totalTokenizedDocs > 0) {
    const vocabSize = Math.max(docFreq.size, 10);
    const scoreClassProfile = (
      tokenClassFreq: Map<string, Map<string, number>>,
      classCounts: Map<string, number>,
      targetScores: Map<string, ScoreEntry>,
    ) => {
      const cnbAccum = new Map<
        string,
        { sum: number; count: number; topWords: Array<{ w: string; s: number }> }
      >();
      const aliasBest = new Map<
        string,
        { score: number; count: number; tokenLabel: string; ppmi: number }
      >();

      for (const [tok, queryWeight] of signals.bodyTokens) {
        const classMap = tokenClassFreq.get(tok);
        if (!classMap) continue;
        const df = docFreq.get(tok) ?? 0;
        if (df === 0) continue;
        // 全体の 55% 以上に出現する超汎用語はノイズなので除外
        if (totalTokenizedDocs >= 8 && df / totalTokenizedDocs > 0.55) continue;

        const idf = Math.log(1 + (totalTokenizedDocs + 1) / (df + 1));
        const isHighTrustToken = tok.startsWith('ht:') || tok.startsWith('dom:');
        const ebStrength = isHighTrustToken ? 1.2 : 1.8;

        for (const [cid, countInClass] of classMap) {
          const classSize = classCounts.get(cid) ?? 1;
          const baseRate = classSize / Math.max(totalTokenizedDocs, 1);
          // Empirical Bayes 事後確率 P(class | token)
          const ebPrecision = empiricalBayesRate(
            countInClass,
            df,
            baseRate,
            ebStrength,
          );
          // Smoothed Positive PMI (α=1 相当の平滑化リフト)
          const rawRatio = ebPrecision / Math.max(baseRate, 0.02);
          const ppmi = rawRatio > 1 ? Math.log2(rawRatio) : 0;

          // 1) 暗黙エイリアス学習（Smoothed PPMI）:
          //    過去2件以上で高い事後確率（>=0.55）と2倍以上のリフト（PPMI >= 1.0）を持つ語を略称・関連語として自動学習
          if (countInClass >= 2 && ebPrecision >= 0.55 && ppmi >= 1.0) {
            const aliasScore = Math.min(
              3.6 + ppmi * 0.45 + Math.min(countInClass, 6) * 0.16,
              5.2,
            );
            const prevAlias = aliasBest.get(cid);
            if (!prevAlias || aliasScore > prevAlias.score) {
              aliasBest.set(cid, {
                score: aliasScore,
                count: countInClass,
                tokenLabel: displayTokenLabel(tok),
                ppmi,
              });
            }
          }

          // 2) Complement Naive Bayes (CNB): 対象クラス vs 補集合クラスの対数尤度比
          const compDocs = Math.max(totalTokenizedDocs - classSize, 0);
          const countInComp = Math.max(df - countInClass, 0);
          const alpha = 1.0;
          const inClassProb =
            (countInClass + alpha) / (classSize + alpha * vocabSize * 0.15);
          const compProb =
            (countInComp + alpha) / (compDocs + alpha * vocabSize * 0.15);
          const cnbLlr = Math.log(inClassProb / Math.max(compProb, 1e-6));

          if (cnbLlr <= 0.35 || ebPrecision < 0.45) continue;

          const tokScore =
            queryWeight * Math.min(cnbLlr, 2.5) * ebPrecision * Math.min(idf, 2.2) * 0.65;
          if (tokScore < 0.38) continue;

          let entry = cnbAccum.get(cid);
          if (!entry) {
            entry = { sum: 0, count: 0, topWords: [] };
            cnbAccum.set(cid, entry);
          }
          entry.sum += tokScore;
          entry.count += 1;
          entry.topWords.push({ w: displayTokenLabel(tok), s: tokScore });
        }
      }

      // 暗黙エイリアス（履歴学習）スコア反映（Tier 1）
      for (const [cid, alias] of aliasBest) {
        addScore(
          targetScores,
          cid,
          alias.score,
          1,
          alias.count,
          'learned_alias',
          `過去分類から学習: "${alias.tokenLabel}" (${alias.count}件)`,
        );
      }

      // CNB 本文傾向スコア反映（Tier 2・複数特徴語必須で誤爆を抑制）
      for (const [cid, info] of cnbAccum) {
        if (info.count < 2) continue;
        const finalScore = info.sum + Math.min(info.count, 5) * 0.16;
        if (finalScore < 2.2) continue;
        const topLabels = info.topWords
          .sort((a, b) => b.s - a.s)
          .slice(0, 3)
          .map((x) => x.w);
        const cappedScore = Math.min(finalScore, 3.4);
        addScore(
          targetScores,
          cid,
          cappedScore,
          2,
          info.count,
          'content_profile',
          `本文の特徴語が過去分類と一致: ${topLabels.join(', ')}`,
        );
      }
    };

    scoreClassProfile(tokenFolderFreq, folderClassCount, folderScores);
    scoreClassProfile(tokenTagFreq, tagClassCount, tagScores);

    // 補助: 個別ポストとの高類似度 Top-K（完全一致に近い複数語一致の補強）
    if (candidateHistory.length > 0) {
      const targetWeighted = new Map<string, number>();
      let targetNormSq = 0;
      for (const [tok, rawWeight] of signals.bodyTokens) {
        const df = docFreq.get(tok) ?? 0;
        if (df === 0) continue;
        const idf = Math.log(1 + (totalTokenizedDocs + 1) / (df + 1)) + 0.3;
        const w = rawWeight * idf;
        targetWeighted.set(tok, w);
        targetNormSq += w * w;
      }

      if (targetNormSq > 0) {
        const targetNorm = Math.sqrt(targetNormSq);
        const neighbors: Array<{
          sim: number;
          bm: Pick<AccountBookmark, 'tweetId' | 'folderIds' | 'tagIds' | 'status'>;
        }> = [];

        for (const entry of candidateHistory) {
          let dot = 0;
          for (const [tok, qWeight] of targetWeighted) {
            const histRaw = entry.tokens.get(tok);
            if (histRaw === undefined) continue;
            const df = docFreq.get(tok) ?? 1;
            const idf = Math.log(1 + (totalTokenizedDocs + 1) / (df + 1)) + 0.3;
            dot += qWeight * (histRaw * idf);
          }
          if (dot <= 0) continue;
          let docNormSq = 0;
          for (const [tok, histRaw] of entry.tokens) {
            const df = docFreq.get(tok) ?? 1;
            const idf = Math.log(1 + (totalTokenizedDocs + 1) / (df + 1)) + 0.3;
            const w = histRaw * idf;
            docNormSq += w * w;
          }
          if (docNormSq <= 0) continue;
          const sim = dot / (targetNorm * Math.sqrt(docNormSq));
          if (sim >= 0.34) {
            neighbors.push({ sim, bm: entry.bm });
          }
        }

        if (neighbors.length > 0) {
          neighbors.sort((a, b) => b.sim - a.sim);
          const topK = neighbors.slice(0, 10);
          const fVotes = new Map<string, { sum: number; count: number; maxSim: number }>();
          const tVotes = new Map<string, { sum: number; count: number; maxSim: number }>();

          for (const { sim, bm } of topK) {
            const vote = sim * sim * 2.2;
            for (const fid of bm.folderIds) {
              if (currentFolderSet.has(fid) || !folderById.has(fid)) continue;
              const cur = fVotes.get(fid) ?? { sum: 0, count: 0, maxSim: 0 };
              cur.sum += vote;
              cur.count += 1;
              if (sim > cur.maxSim) cur.maxSim = sim;
              fVotes.set(fid, cur);
            }
            for (const tid of bm.tagIds) {
              if (currentTagSet.has(tid) || !tagById.has(tid)) continue;
              const cur = tVotes.get(tid) ?? { sum: 0, count: 0, maxSim: 0 };
              cur.sum += vote;
              cur.count += 1;
              if (sim > cur.maxSim) cur.maxSim = sim;
              tVotes.set(tid, cur);
            }
          }

          // 類似ポスト投票は表層トークン重複（お品書き・新刊など汎用語）で別ジャンルを拾いやすいため
          // Tier 2（投稿者履歴と同格以下）に配置し、高い一致度・複数件の裏付けを要求する。
          for (const [fid, { sum, count, maxSim }] of fVotes) {
            if (sum < 0.75 || (count < 2 && maxSim < 0.52)) continue;
            addScore(
              folderScores,
              fid,
              Math.min(sum, 2.8),
              2,
              count,
              'similar_posts',
              `類似ポスト ${count}件（一致度 ${Math.round(maxSim * 100)}%）`,
            );
          }
          for (const [tid, { sum, count, maxSim }] of tVotes) {
            if (sum < 0.75 || (count < 2 && maxSim < 0.52)) continue;
            addScore(
              tagScores,
              tid,
              Math.min(sum, 2.8),
              2,
              count,
              'similar_posts',
              `類似ポスト ${count}件（一致度 ${Math.round(maxSim * 100)}%）`,
            );
          }
        }
      }
    }
  }

  // -----------------------------------------------------------------------
  // Tier 2-A: 同一投稿者の過去分類履歴（Empirical Bayes / Beta-Binomial 平滑化）
  // -----------------------------------------------------------------------
  const totalActiveBookmarks = Math.max(
    bookmarks.filter((b) => b.status !== 'trashed' && !excludedIds.has(b.tweetId)).length,
    1,
  );

  if (sameAuthorTotal > 0) {
    for (const [fid, count] of sameAuthorFolderCounts) {
      const prior = (folderClassCount.get(fid) ?? 1) / totalActiveBookmarks;
      const ebRate = empiricalBayesRate(count, sameAuthorTotal, prior, 2.0);
      if (ebRate < 0.28 && count < 2) continue;
      const score = ebRate * 3.8 + Math.min(count, 5) * 0.3;
      addScore(
        folderScores,
        fid,
        score,
        2,
        count,
        'author_history',
        `同じ投稿者の過去分類 (${count}/${sameAuthorTotal}件)`,
      );
    }
    for (const [tid, count] of sameAuthorTagCounts) {
      const prior = (tagClassCount.get(tid) ?? 1) / totalActiveBookmarks;
      const ebRate = empiricalBayesRate(count, sameAuthorTotal, prior, 2.0);
      if (ebRate < 0.28 && count < 2) continue;
      const score = ebRate * 3.8 + Math.min(count, 5) * 0.3;
      addScore(
        tagScores,
        tid,
        score,
        2,
        count,
        'author_history',
        `同じ投稿者の過去分類 (${count}/${sameAuthorTotal}件)`,
      );
    }
  }

  if (quotedAuthorTotal > 0) {
    for (const [fid, count] of quotedAuthorFolderCounts) {
      const prior = (folderClassCount.get(fid) ?? 1) / totalActiveBookmarks;
      const ebRate = empiricalBayesRate(count, quotedAuthorTotal, prior, 2.5);
      if (ebRate < 0.3) continue;
      addScore(
        folderScores,
        fid,
        ebRate * 2.1 + Math.min(count, 3) * 0.15,
        2,
        count,
        'author_history',
        `引用元投稿者の過去分類 (${count}件)`,
      );
    }
    for (const [tid, count] of quotedAuthorTagCounts) {
      const prior = (tagClassCount.get(tid) ?? 1) / totalActiveBookmarks;
      const ebRate = empiricalBayesRate(count, quotedAuthorTotal, prior, 2.5);
      if (ebRate < 0.3) continue;
      addScore(
        tagScores,
        tid,
        ebRate * 2.1 + Math.min(count, 3) * 0.15,
        2,
        count,
        'author_history',
        `引用元投稿者の過去分類 (${count}件)`,
      );
    }
  }

  // -----------------------------------------------------------------------
  // Tier 2-B: 選択済み項目との連動（autoFolderIds）＆共起
  // -----------------------------------------------------------------------
  for (const tag of tags) {
    if (currentTagSet.has(tag.id)) continue;
    if (!tag.autoFolderIds || tag.autoFolderIds.length === 0) continue;
    for (const autoFid of tag.autoFolderIds) {
      if (currentFolderSet.has(autoFid)) {
        const folderName = folderById.get(autoFid)?.name ?? 'フォルダ';
        addScore(
          tagScores,
          tag.id,
          4.0,
          2,
          1,
          'auto_link',
          `選択中フォルダ「${folderName}」に連動`,
        );
      }
    }
  }

  for (const tid of currentTagIds) {
    const tag = tagById.get(tid);
    if (!tag?.autoFolderIds) continue;
    for (const autoFid of tag.autoFolderIds) {
      if (!currentFolderSet.has(autoFid) && folderById.has(autoFid)) {
        addScore(
          folderScores,
          autoFid,
          4.0,
          2,
          1,
          'auto_link',
          `選択中タグ #${tag.name} に連動`,
        );
      }
    }
  }

  for (const [srcFid, counts] of folderToTag) {
    const total = folderTotal.get(srcFid) ?? 0;
    const srcName = folderById.get(srcFid)?.name ?? 'フォルダ';
    for (const [tid, coCount] of counts) {
      const ratio = coCount / (total + 2);
      if (ratio < 0.15) continue;
      const score = ratio * 3.0 + Math.min(coCount, 5) * 0.3;
      addScore(
        tagScores,
        tid,
        score,
        2,
        coCount,
        'folder_co',
        `「${srcName}」とよく併用 (${coCount}件)`,
      );
    }
  }

  for (const [srcTid, counts] of tagToTag) {
    const total = tagTotal.get(srcTid) ?? 0;
    const srcName = tagById.get(srcTid)?.name ?? 'タグ';
    for (const [tid, coCount] of counts) {
      const ratio = coCount / (total + 2);
      if (ratio < 0.15) continue;
      const score = ratio * 3.4 + Math.min(coCount, 5) * 0.35;
      addScore(
        tagScores,
        tid,
        score,
        2,
        coCount,
        'tag_co',
        `#${srcName} とよく併用 (${coCount}件)`,
      );
    }
  }

  for (const [srcTid, counts] of tagToFolder) {
    const total = tagTotal.get(srcTid) ?? 0;
    const srcName = tagById.get(srcTid)?.name ?? 'タグ';
    for (const [fid, coCount] of counts) {
      const ratio = coCount / (total + 2);
      if (ratio < 0.15) continue;
      const score = ratio * 3.4 + Math.min(coCount, 5) * 0.35;
      addScore(
        folderScores,
        fid,
        score,
        2,
        coCount,
        'tag_co',
        `#${srcName} とよく併用 (${coCount}件)`,
      );
    }
  }

  for (const [srcFid, counts] of folderToFolder) {
    const total = folderTotal.get(srcFid) ?? 0;
    const srcName = folderById.get(srcFid)?.name ?? 'フォルダ';
    for (const [fid, coCount] of counts) {
      const ratio = coCount / (total + 2);
      if (ratio < 0.15) continue;
      const score = ratio * 2.4 + Math.min(coCount, 5) * 0.25;
      addScore(
        folderScores,
        fid,
        score,
        2,
        coCount,
        'folder_co',
        `「${srcName}」とよく併用 (${coCount}件)`,
      );
    }
  }

  // -----------------------------------------------------------------------
  // Tier 1-C: 高確度な本文マッチタグの autoFolderIds への波及ボーナス
  // -----------------------------------------------------------------------
  for (const [tid, entry] of tagScores) {
    if (entry.tier !== 1 || entry.score < 3.5) continue;
    const tag = tagById.get(tid);
    if (!tag?.autoFolderIds?.length) continue;
    for (const autoFid of tag.autoFolderIds) {
      if (!currentFolderSet.has(autoFid) && folderById.has(autoFid)) {
        addScore(
          folderScores,
          autoFid,
          Math.min(entry.score * 0.55, 3.6),
          1,
          1,
          'auto_link',
          `有力タグ #${tag.name} の連動フォルダ`,
        );
      }
    }
  }

  // -----------------------------------------------------------------------
  // Stage 2: ローカルEmbedding 意味近傍 k-NN 投票 ＆ ゼロショットラベル類似度（Phase 3 連携）
  // 生コサイン類似度単体でのノイズを防ぐため、Tier 2 リランキング枠で履歴シグナルと統合する。
  // -----------------------------------------------------------------------
  if (semanticNeighbors && semanticNeighbors.length > 0) {
    const bmByTweetId = new Map<
      string,
      Pick<AccountBookmark, 'tweetId' | 'folderIds' | 'tagIds' | 'status'>
    >();
    for (const bm of bookmarks) {
      if (bm.status === 'trashed' || excludedIds.has(bm.tweetId)) continue;
      bmByTweetId.set(bm.tweetId, bm);
    }

    const fVotes = new Map<string, { sum: number; count: number; maxSim: number }>();
    const tVotes = new Map<string, { sum: number; count: number; maxSim: number }>();

    for (const neighbor of semanticNeighbors.slice(0, 12)) {
      if (neighbor.similarity < 0.52) continue;
      const bm = bmByTweetId.get(neighbor.tweetId);
      if (!bm) continue;
      const vote = Math.pow(neighbor.similarity, 2) * 1.45;
      for (const fid of bm.folderIds) {
        if (currentFolderSet.has(fid) || !folderById.has(fid)) continue;
        const cur = fVotes.get(fid) ?? { sum: 0, count: 0, maxSim: 0 };
        cur.sum += vote;
        cur.count += 1;
        if (neighbor.similarity > cur.maxSim) cur.maxSim = neighbor.similarity;
        fVotes.set(fid, cur);
      }
      for (const tid of bm.tagIds) {
        if (currentTagSet.has(tid) || !tagById.has(tid)) continue;
        const cur = tVotes.get(tid) ?? { sum: 0, count: 0, maxSim: 0 };
        cur.sum += vote;
        cur.count += 1;
        if (neighbor.similarity > cur.maxSim) cur.maxSim = neighbor.similarity;
        tVotes.set(tid, cur);
      }
    }

    for (const [fid, { sum, count, maxSim }] of fVotes) {
      if (count < 2 && maxSim < 0.72) continue;
      addScore(
        folderScores,
        fid,
        Math.min(sum, 3.6),
        2,
        count,
        'semantic_match',
        `意味が近い過去ポスト ${count}件（類似度 ${Math.round(maxSim * 100)}%）`,
      );
    }
    for (const [tid, { sum, count, maxSim }] of tVotes) {
      if (count < 2 && maxSim < 0.72) continue;
      addScore(
        tagScores,
        tid,
        Math.min(sum, 3.6),
        2,
        count,
        'semantic_match',
        `意味が近い過去ポスト ${count}件（類似度 ${Math.round(maxSim * 100)}%）`,
      );
    }
  }

  const semanticFolderEntries: Array<[string, number]> = semanticFolderScores
    ? semanticFolderScores instanceof Map
      ? Array.from(semanticFolderScores.entries())
      : Object.entries(semanticFolderScores)
    : [];
  for (const [fid, sim] of semanticFolderEntries) {
    if (currentFolderSet.has(fid) || !folderById.has(fid)) continue;
    if (sim < 0.72) continue;
    addScore(
      folderScores,
      fid,
      Math.min((sim - 0.5) * 6.0, 2.6),
      2,
      1,
      'semantic_match',
      `フォルダ名と意味類似 (${Math.round(sim * 100)}%)`,
    );
  }

  const semanticTagEntries: Array<[string, number]> = semanticTagScores
    ? semanticTagScores instanceof Map
      ? Array.from(semanticTagScores.entries())
      : Object.entries(semanticTagScores)
    : [];
  for (const [tid, sim] of semanticTagEntries) {
    if (currentTagSet.has(tid) || !tagById.has(tid)) continue;
    if (sim < 0.72) continue;
    addScore(
      tagScores,
      tid,
      Math.min((sim - 0.5) * 6.0, 2.6),
      2,
      1,
      'semantic_match',
      `タグ名と意味類似 (${Math.round(sim * 100)}%)`,
    );
  }

  // -----------------------------------------------------------------------
  // Tier 3: メディア種別傾向（単体ノイズを避け、動画比率85%以上の専用枠または既存候補の後押しのみ）
  // -----------------------------------------------------------------------
  if (signals?.hasVideo) {
    for (const [fid, videoCount] of folderVideoCounts) {
      if (currentFolderSet.has(fid)) continue;
      const total = folderClassCount.get(fid) ?? 0;
      const ebRate = empiricalBayesRate(videoCount, total, 0.25, 3.0);
      if (total >= 3 && videoCount / total >= 0.85 && ebRate >= 0.6) {
        const alreadyCandidate = folderScores.has(fid);
        addScore(
          folderScores,
          fid,
          alreadyCandidate ? 0.9 : 1.45,
          3,
          videoCount,
          'media_match',
          `動画比率 ${Math.round((videoCount / total) * 100)}% のフォルダ`,
        );
      }
    }
    for (const [tid, videoCount] of tagVideoCounts) {
      if (currentTagSet.has(tid)) continue;
      const total = tagClassCount.get(tid) ?? 0;
      const ebRate = empiricalBayesRate(videoCount, total, 0.25, 3.0);
      if (total >= 3 && videoCount / total >= 0.85 && ebRate >= 0.6) {
        const alreadyCandidate = tagScores.has(tid);
        addScore(
          tagScores,
          tid,
          alreadyCandidate ? 0.9 : 1.45,
          3,
          videoCount,
          'media_match',
          `動画比率 ${Math.round((videoCount / total) * 100)}% のタグ`,
        );
      }
    }
  }

  // -----------------------------------------------------------------------
  // 厳密な優先度ソート（Tier 1 本文最優先 > Tier 2 文脈 > Tier 3 補助）＋相対ノイズカット
  // -----------------------------------------------------------------------
  const hasSelection = currentFolderIds.length > 0 || currentTagIds.length > 0;
  const hasTargetContext = effectiveTargetTweets.length > 0;
  const minScoreThreshold = hasSelection ? (hasTargetContext ? 0.95 : 0.45) : 1.35;

  const finalizeList = <T extends { lastUsedAt?: number }>(
    scores: Map<string, ScoreEntry>,
    entityById: Map<string, T>,
    maxCount: number,
  ): Array<{
    entity: T;
    score: number;
    tier: 1 | 2 | 3;
    coCount: number;
    reason: RecommendationReason;
    detail: string;
  }> => {
    const candidates = Array.from(scores.entries())
      .map(([id, entry]) => {
        const entity = entityById.get(id);
        if (!entity) return null;
        return {
          entity,
          score: entry.score,
          tier: entry.tier,
          coCount: entry.coCount,
          reason: entry.reason,
          detail: entry.detail,
        };
      })
      .filter(
        (item): item is NonNullable<typeof item> =>
          item !== null && item.score >= minScoreThreshold,
      )
      .sort((a, b) => {
        // 最重要: Tier 1（本文・内容ベース）を常に Tier 2（投稿者・共起）より上に配置
        if (a.tier !== b.tier) return a.tier - b.tier;
        if (b.score !== a.score) return b.score - a.score;
        if (b.coCount !== a.coCount) return b.coCount - a.coCount;
        return (b.entity.lastUsedAt ?? 0) - (a.entity.lastUsedAt ?? 0);
      });

    if (candidates.length === 0) return [];

    // ノイズカット:
    // - Tier 1 の強い候補が存在するとき、Tier 3 の弱い補助候補や弱い Tier 2 候補は切る
    // - Tier 1 同士で 1位の 35% 未満の低確度候補は切る
    // - ポスト文脈ありの Tier 2 同士でも 1位の 30% 未満の弱い候補（auto_link 以外）は切る
    const top = candidates[0];
    const filtered = candidates.filter((item, idx) => {
      if (idx === 0) return true;
      if (top.tier === 1 && item.tier === 3) return false;
      if (top.tier === 1 && item.tier === 2 && item.score < 2.2) return false;
      if (top.tier === 1 && item.tier === 1 && item.score < top.score * 0.35) {
        return false;
      }
      if (
        item.tier === top.tier &&
        item.reason !== 'auto_link' &&
        (!hasSelection || hasTargetContext) &&
        item.score < top.score * (hasSelection ? 0.3 : 0.35)
      ) {
        return false;
      }
      return true;
    });

    return filtered.slice(0, maxCount);
  };

  const recommendedFolders: RecommendedFolder[] = finalizeList(
    folderScores,
    folderById,
    maxFolders,
  ).map((x) => ({
    folder: x.entity,
    score: x.score,
    tier: x.tier,
    coCount: x.coCount,
    reason: x.reason,
    detail: x.detail,
    source: 'local',
  }));

  const recommendedTags: RecommendedTag[] = finalizeList(
    tagScores,
    tagById,
    maxTags,
  ).map((x) => ({
    tag: x.entity,
    score: x.score,
    tier: x.tier,
    coCount: x.coCount,
    reason: x.reason,
    detail: x.detail,
    source: 'local',
  }));

  return { recommendedFolders, recommendedTags };
}

export interface AiSuggestionPick {
  id: string;
  confidence: number; // 0..1
  reason?: string;
}

export interface AiSuggestionResult {
  folders: AiSuggestionPick[];
  tags: AiSuggestionPick[];
}

/**
 * ローカル推薦結果と AI 推薦結果を統合して高精度な最終リストを生成する。
 */
export function mergeRecommendationsWithAi(params: {
  local: OrgRecommendationsResult;
  ai: AiSuggestionResult;
  folders: readonly Folder[];
  tags: readonly Tag[];
  currentFolderIds: readonly string[];
  currentTagIds: readonly string[];
  maxFolders?: number;
  maxTags?: number;
}): OrgRecommendationsResult {
  const maxFolders = params.maxFolders ?? 3;
  const maxTags = params.maxTags ?? 5;
  const currentFolderSet = new Set(params.currentFolderIds);
  const currentTagSet = new Set(params.currentTagIds);
  const folderById = new Map(params.folders.map((f) => [f.id, f]));
  const tagById = new Map(params.tags.map((t) => [t.id, t]));

  const mergedFoldersMap = new Map<string, RecommendedFolder>();
  for (const item of params.local.recommendedFolders) {
    if (!currentFolderSet.has(item.folder.id)) {
      mergedFoldersMap.set(item.folder.id, { ...item });
    }
  }
  for (const pick of params.ai.folders) {
    if (currentFolderSet.has(pick.id) || pick.confidence < 0.5) continue;
    const folder = folderById.get(pick.id);
    if (!folder) continue;
    const aiScore = 5.0 + pick.confidence * 5.0; // 7.5 〜 10.0
    const existing = mergedFoldersMap.get(pick.id);
    const aiDetail = pick.reason?.trim()
      ? `AI分析: ${pick.reason.trim()}`
      : `AI分析 (確度 ${Math.round(pick.confidence * 100)}%)`;
    if (existing) {
      mergedFoldersMap.set(pick.id, {
        ...existing,
        score: existing.score + aiScore * 0.75,
        tier: 1,
        reason: existing.reason === 'keyword_match' ? existing.reason : 'ai',
        detail:
          existing.reason === 'keyword_match'
            ? `${existing.detail} / ${aiDetail}`
            : aiDetail,
        source: 'ai',
      });
    } else {
      mergedFoldersMap.set(pick.id, {
        folder,
        score: aiScore,
        tier: 1,
        coCount: 1,
        reason: 'ai',
        detail: aiDetail,
        source: 'ai',
      });
    }
  }

  const mergedTagsMap = new Map<string, RecommendedTag>();
  for (const item of params.local.recommendedTags) {
    if (!currentTagSet.has(item.tag.id)) {
      mergedTagsMap.set(item.tag.id, { ...item });
    }
  }
  for (const pick of params.ai.tags) {
    if (currentTagSet.has(pick.id) || pick.confidence < 0.5) continue;
    const tag = tagById.get(pick.id);
    if (!tag) continue;
    const aiScore = 5.0 + pick.confidence * 5.0;
    const existing = mergedTagsMap.get(pick.id);
    const aiDetail = pick.reason?.trim()
      ? `AI分析: ${pick.reason.trim()}`
      : `AI分析 (確度 ${Math.round(pick.confidence * 100)}%)`;
    if (existing) {
      mergedTagsMap.set(pick.id, {
        ...existing,
        score: existing.score + aiScore * 0.75,
        tier: 1,
        reason: existing.reason === 'keyword_match' ? existing.reason : 'ai',
        detail:
          existing.reason === 'keyword_match'
            ? `${existing.detail} / ${aiDetail}`
            : aiDetail,
        source: 'ai',
      });
    } else {
      mergedTagsMap.set(pick.id, {
        tag,
        score: aiScore,
        tier: 1,
        coCount: 1,
        reason: 'ai',
        detail: aiDetail,
        source: 'ai',
      });
    }
  }

  const sortRecs = <T extends { tier: 1 | 2 | 3; score: number }>(arr: T[]): T[] =>
    arr.sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      return b.score - a.score;
    });

  return {
    recommendedFolders: sortRecs(Array.from(mergedFoldersMap.values())).slice(
      0,
      maxFolders,
    ),
    recommendedTags: sortRecs(Array.from(mergedTagsMap.values())).slice(
      0,
      maxTags,
    ),
  };
}

export function toQuickRecommendedItems(
  recs: OrgRecommendationsResult,
): {
  recommendedFolders: QuickRecommendedItem[];
  recommendedTags: QuickRecommendedItem[];
} {
  return {
    recommendedFolders: recs.recommendedFolders.map((r) => ({
      id: r.folder.id,
      score: r.score,
      tier: r.tier,
      reason: r.reason,
      reasonLabel: RECOMMENDATION_REASON_LABELS[r.reason],
      detail: r.detail,
      source: r.source,
    })),
    recommendedTags: recs.recommendedTags.map((r) => ({
      id: r.tag.id,
      score: r.score,
      tier: r.tier,
      reason: r.reason,
      reasonLabel: RECOMMENDATION_REASON_LABELS[r.reason],
      detail: r.detail,
      source: r.source,
    })),
  };
}

export interface AiRagSimilarExample {
  tweetId: string;
  authorHandle: string;
  textSnippet: string;
  folderNames: string[];
  tagNames: string[];
  similarity?: number;
}

export interface AiRagContext {
  candidateFolders: Folder[];
  candidateTags: Tag[];
  similarExamples: AiRagSimilarExample[];
  authorHistorySummary?: string;
}

/**
 * Karakeep方式のRAGコンテキストを構築する。
 * Stage 1のローカル候補・使用頻度・類似過去ブックマーク（意味近傍または語彙/投稿者近傍）を集約し、
 * LLMプロンプトへ渡す候補語彙と過去分類例を厳選する。
 */
export function buildAiRagContext(params: {
  targetTweet: TweetEntity;
  bookmarks: ReadonlyArray<
    Pick<AccountBookmark, 'tweetId' | 'folderIds' | 'tagIds' | 'status'>
  >;
  folders: readonly Folder[];
  tags: readonly Tag[];
  tweetsById?: ReadonlyMap<string, TweetEntity>;
  localRecommendations?: OrgRecommendationsResult;
  semanticNeighbors?: ReadonlyArray<SemanticNeighborHit>;
  maxCandidateFolders?: number;
  maxCandidateTags?: number;
  maxSimilarExamples?: number;
}): AiRagContext {
  const {
    targetTweet,
    bookmarks,
    folders,
    tags,
    tweetsById,
    localRecommendations,
    semanticNeighbors,
    maxCandidateFolders = 30,
    maxCandidateTags = 45,
    maxSimilarExamples = 5,
  } = params;

  const folderById = new Map(folders.map((f) => [f.id, f]));
  const tagById = new Map(tags.map((t) => [t.id, t]));
  const folderUsage = new Map<string, number>();
  const tagUsage = new Map<string, number>();
  const bmByTweetId = new Map<
    string,
    Pick<AccountBookmark, 'tweetId' | 'folderIds' | 'tagIds' | 'status'>
  >();

  const targetHandle = normalizeHandle(targetTweet.author?.handle);
  const targetAuthorId = targetTweet.author?.id;
  const authorFolderCounts = new Map<string, number>();
  const authorTagCounts = new Map<string, number>();
  let authorPostCount = 0;

  for (const bm of bookmarks) {
    if (bm.status === 'trashed' || bm.tweetId === targetTweet.id) continue;
    bmByTweetId.set(bm.tweetId, bm);
    for (const fid of bm.folderIds) {
      folderUsage.set(fid, (folderUsage.get(fid) ?? 0) + 1);
    }
    for (const tid of bm.tagIds) {
      tagUsage.set(tid, (tagUsage.get(tid) ?? 0) + 1);
    }
    const histTweet = tweetsById?.get(bm.tweetId);
    if (histTweet && (bm.folderIds.length > 0 || bm.tagIds.length > 0)) {
      const hHandle = normalizeHandle(histTweet.author?.handle);
      const sameAuthor =
        (!isPlaceholderUserId(histTweet.author?.id) &&
          histTweet.author?.id === targetAuthorId) ||
        (targetHandle !== '' && hHandle === targetHandle);
      if (sameAuthor) {
        authorPostCount += 1;
        for (const fid of bm.folderIds) {
          authorFolderCounts.set(fid, (authorFolderCounts.get(fid) ?? 0) + 1);
        }
        for (const tid of bm.tagIds) {
          authorTagCounts.set(tid, (authorTagCounts.get(tid) ?? 0) + 1);
        }
      }
    }
  }

  // 1. 類似過去ブックマーク（意味近傍を最優先、不足分は語彙オーバーラップ・同一投稿者で補完）
  const similarExamples: AiRagSimilarExample[] = [];
  const addedExampleIds = new Set<string>();
  const neighborBoostFolderIds = new Set<string>();
  const neighborBoostTagIds = new Set<string>();

  const pushExample = (tweetId: string, similarity?: number) => {
    if (similarExamples.length >= maxSimilarExamples) return;
    if (addedExampleIds.has(tweetId)) return;
    const bm = bmByTweetId.get(tweetId);
    const histTweet = tweetsById?.get(tweetId);
    if (!bm || !histTweet) return;
    if (bm.folderIds.length === 0 && bm.tagIds.length === 0) return;

    const folderNames = bm.folderIds
      .map((id) => {
        neighborBoostFolderIds.add(id);
        return folderById.get(id)?.name;
      })
      .filter((n): n is string => Boolean(n));
    const tagNames = bm.tagIds
      .map((id) => {
        neighborBoostTagIds.add(id);
        return tagById.get(id)?.name;
      })
      .filter((n): n is string => Boolean(n));
    if (folderNames.length === 0 && tagNames.length === 0) return;

    addedExampleIds.add(tweetId);
    similarExamples.push({
      tweetId,
      authorHandle: histTweet.author?.handle || 'unknown',
      textSnippet: (histTweet.text || '').replace(/\s+/g, ' ').trim().slice(0, 140),
      folderNames,
      tagNames,
      similarity,
    });
  };

  if (semanticNeighbors && semanticNeighbors.length > 0) {
    for (const hit of semanticNeighbors) {
      if (hit.similarity < 0.45) continue;
      pushExample(hit.tweetId, hit.similarity);
    }
  }

  // 語彙オーバーラップによる補完（Embedding未使用時や件数不足時）
  if (similarExamples.length < maxSimilarExamples && tweetsById) {
    const targetTokens = extractTweetFeatureTokens(targetTweet, {
      includeAuthor: false,
      includeQuoted: true,
    });
    if (targetTokens.size > 0) {
      const scored: Array<{ tweetId: string; score: number }> = [];
      for (const [tid, bm] of bmByTweetId) {
        if (addedExampleIds.has(tid)) continue;
        if (bm.folderIds.length === 0 && bm.tagIds.length === 0) continue;
        const histTweet = tweetsById.get(tid);
        if (!histTweet) continue;
        const histTokens = extractTweetFeatureTokens(histTweet, {
          includeAuthor: false,
          includeQuoted: true,
        });
        let overlap = 0;
        for (const [tok, w] of targetTokens) {
          const hw = histTokens.get(tok);
          if (hw !== undefined) overlap += Math.min(w, hw);
        }
        if (overlap > 0) {
          scored.push({ tweetId: tid, score: overlap });
        }
      }
      scored.sort((a, b) => b.score - a.score);
      for (const item of scored) {
        pushExample(item.tweetId);
        if (similarExamples.length >= maxSimilarExamples) break;
      }
    }
  }

  // 2. 候補フォルダ・タグの優先順位付け（Stage 1 候補 → 近傍例タグ → 投稿者履歴 → 使用頻度順）
  const prioritizeEntities = <T extends { id: string; lastUsedAt?: number }>(
    all: readonly T[],
    localIds: readonly string[],
    neighborIds: ReadonlySet<string>,
    authorCounts: ReadonlyMap<string, number>,
    usageCounts: ReadonlyMap<string, number>,
    limit: number,
  ): T[] => {
    if (all.length <= limit) return [...all];
    const priorityScore = (id: string, lastUsedAt?: number): number => {
      let s = 0;
      const localIdx = localIds.indexOf(id);
      if (localIdx >= 0) s += 1000 - localIdx * 20;
      if (neighborIds.has(id)) s += 400;
      const aCount = authorCounts.get(id) ?? 0;
      if (aCount > 0) s += 200 + Math.min(aCount, 10) * 10;
      s += Math.min(usageCounts.get(id) ?? 0, 50) * 2;
      if (lastUsedAt) s += 1;
      return s;
    };
    return [...all]
      .sort((a, b) => priorityScore(b.id, b.lastUsedAt) - priorityScore(a.id, a.lastUsedAt))
      .slice(0, limit);
  };

  const candidateFolders = prioritizeEntities(
    folders,
    localRecommendations?.recommendedFolders.map((r) => r.folder.id) ?? [],
    neighborBoostFolderIds,
    authorFolderCounts,
    folderUsage,
    maxCandidateFolders,
  );
  const candidateTags = prioritizeEntities(
    tags,
    localRecommendations?.recommendedTags.map((r) => r.tag.id) ?? [],
    neighborBoostTagIds,
    authorTagCounts,
    tagUsage,
    maxCandidateTags,
  );

  // 3. 投稿者履歴サマリー
  let authorHistorySummary: string | undefined;
  if (authorPostCount > 0 && targetHandle) {
    const topF = Array.from(authorFolderCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([id, c]) => `${folderById.get(id)?.name ?? id}(${c}件)`);
    const topT = Array.from(authorTagCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([id, c]) => `#${tagById.get(id)?.name ?? id}(${c}件)`);
    const parts: string[] = [];
    if (topF.length > 0) parts.push(`フォルダ: ${topF.join(', ')}`);
    if (topT.length > 0) parts.push(`タグ: ${topT.join(', ')}`);
    if (parts.length > 0) {
      authorHistorySummary = `@${targetHandle} の過去分類 (${authorPostCount}件): ${parts.join(' / ')}`;
    }
  }

  return {
    candidateFolders,
    candidateTags,
    similarExamples,
    authorHistorySummary,
  };
}
