// フォルダ・タグの「全アカウント共通」を表す accountId
export const SHARED_ACCOUNT_ID = '__shared__';

// 1. アカウント情報（IndexedDB: accounts）
export interface Account {
  id: string; // XのユーザーID (rest_id, 文字列)
  handle: string; // @抜きのscreen_name
  name: string; // 表示名
  avatarUrl: string;
  lastSyncedAt: number;
}

export interface TweetMediaItem {
  index: number;
  type: 'photo' | 'video' | 'animated_gif';
  url: string; // 画像orig URL または 最高ビットレートMP4 URL
  thumbnailUrl: string; // ポスター画像 / サムネイルURL
  width?: number;
  height?: number;
  durationMs?: number;
}

export interface QuotedPost {
  id: string;
  authorName: string;
  authorHandle: string;
  text: string;
  url: string;
  media?: TweetMediaItem[];
}

// 2. ポスト本体（IndexedDB: tweets — 全アカウント共有で重複排除）
export interface TweetEntity {
  id: string; // 19桁のTweet ID（主キー・文字列）
  url: string;
  author: {
    id: string;
    name: string;
    handle: string;
    avatarUrl: string;
  };
  text: string;
  media: TweetMediaItem[];
  quotedPost?: QuotedPost;
  hasMedia: boolean;
  hasThread: boolean;
  createdAt: number; // 投稿日時 (Unix ms)
  fetchedAt: number; // 最終取得日時 (Unix ms)
}

// 3. アカウント別ブックマーク整理データ（IndexedDB: accountBookmarks）
// 複合主キー: [accountId+tweetId]
export interface AccountBookmark {
  accountId: string;
  tweetId: string;
  bookmarkedAt: number; // 取り込み・ブックマーク日時 (Unix ms)
  sortIndex?: string; // X GraphQL entry.sortIndex（降順の数値文字列）
  folderIds: string[]; // 所属フォルダ（複数可）
  tagIds: string[]; // 付与タグ（複数可）
  note: string; // 個人メモ (Markdown)
  isReviewed: boolean; // Inbox消化済みフラグ
  status: 'active' | 'archived' | 'hidden' | 'trashed';
  externalExports?: {
    comiket?: {
      event: string; // 例: "C109"
      exportedAt: number; // 最終送信日時 (Unix ms)
    };
  };
  updatedAt: number;
}

// 4. フォルダ定義（IndexedDB: folders — アカウント別分離）
export interface Folder {
  id: string; // UUID
  accountId: string;
  name: string;
  color: string;
  icon?: string;
  keywords?: string[]; // サジェスト精度向上用の関連キーワード・エイリアス
  autoVaultMedia: boolean; // true時、分類されたポストのメディアを自動でMedia Vaultへ保存
  autoSendToComiket: boolean; // true時、分類されたポストをバックグラウンドでコミケツールへ自動送信
  order: number;
  createdAt: number;
  updatedAt?: number;
  lastUsedAt?: number;
}

// 5. タグ定義（IndexedDB: tags — アカウント別分離）
export interface Tag {
  id: string; // UUID
  accountId: string;
  name: string;
  color: string;
  keywords?: string[]; // サジェスト精度向上用の関連キーワード・エイリアス
  autoFolderIds?: string[]; // このタグを付与したとき自動的に追加するフォルダID一覧
  order?: number;
  createdAt: number;
  updatedAt?: number;
  lastUsedAt?: number;
}

// 6. スマートフォルダ（IndexedDB: smartFolders — アカウント別分離）
export type SmartFolderMediaType =
  | 'photo'
  | 'video'
  | 'animated_gif'
  | 'quote'
  | 'link';

export type ComiketSyncFilter = 'all' | 'sent' | 'unsent';

export type ExportScope = 'all' | 'filtered' | 'selected';

export interface SmartFolder {
  id: string;
  accountId: string;
  name: string;
  query: string;
  filters: {
    mediaTypes?: SmartFolderMediaType[];
    folderIds?: string[];
    tagIds?: string[];
    dateFrom?: number;
    dateTo?: number;
    unreviewedOnly?: boolean;
    vaultOnly?: boolean;
    comiketSyncState?: ComiketSyncFilter;
  };
  createdAt?: number;
  updatedAt?: number;
}

// 7. 軽量サムネイルキャッシュ（IndexedDB: thumbnailCache — 全アカウント共有）
export interface ThumbnailCache {
  key: string; // `${tweetId}_${mediaIndex}`
  tweetId: string;
  mediaIndex: number;
  blob: Blob; // WebP (長辺600px, quality ~0.75)
  sizeBytes: number;
  cachedAt: number;
}

// 8. Media Vault メタ情報（IndexedDB: mediaVaultMeta — 実体はOPFSに保存）
export interface MediaVaultMeta {
  key: string; // `${tweetId}_${mediaIndex}`
  tweetId: string;
  mediaIndex: number;
  opfsPath: string; // 例: `vault/${tweetId}_${mediaIndex}.mp4`
  mimeType: string;
  sizeBytes: number;
  savedAt: number;
}

export type SwipeAction =
  | { type: 'assign_folder'; folderId: string }
  | { type: 'assign_tag'; tagId: string }
  | { type: 'mark_reviewed' }
  | { type: 'skip' }
  | { type: 'archive' }
  | { type: 'hide' };

export type CardHoverActionId =
  | 'reviewed'
  | 'download'
  | 'vault'
  | 'comiket'
  | 'archive'
  | 'hide'
  | 'open_x'
  | 'detail';

export type ColumnWidth = 'narrow' | 'medium' | 'wide' | 'xwide';

export type ReviewedFilter = 'all' | 'unreviewed' | 'reviewed';

export type ReviewedScope = 'shared' | 'per_account';

export type OrgSortMode =
  | 'custom'
  | 'recent'
  | 'count_desc'
  | 'newest'
  | 'name_asc';

export type TagSortMode = OrgSortMode | 'by_folder';

export type TagFilterMode = 'or' | 'and';

export interface FolderSyncSettings {
  enabled: boolean;
  includeVaultMedia: boolean;
  autoSyncOnOpen: boolean;
  lastSyncedAt: number | null;
  folderName: string;
}

export interface SyncStateRecord {
  key: string;
  handle: FileSystemDirectoryHandle;
  folderName: string;
  updatedAt: number;
}

export type TombstoneKind = 'bookmark' | 'folder' | 'tag' | 'smartFolder';

export interface SyncTombstone {
  key: string; // e.g. "bookmark:${accountId}::${tweetId}", "folder:${id}", "tag:${id}", "smartFolder:${id}"
  kind: TombstoneKind;
  entityKey: string; // "${accountId}::${tweetId}" for bookmark, id for others
  deletedAt: number;
}

export type AiSuggestProvider =
  | 'off'
  | 'browser_builtin'
  | 'gemini'
  | 'openai_compatible';

export type AiSuggestTriggerMode = 'auto' | 'manual';

export interface AiSuggestSettings {
  provider: AiSuggestProvider;
  triggerMode: AiSuggestTriggerMode;
  geminiApiKey: string;
  geminiModel: string; // デフォルト: "gemini-3.5-flash-lite"
  localBaseUrl: string; // デフォルト: "http://localhost:11434/v1"
  localModel: string; // 例: "gemma3:4b", "qwen2.5:7b"
  localApiKey?: string;
}

export interface LocalEmbeddingSettings {
  enabled: boolean;
  modelId: string; // デフォルト: "onnx-community/ruri-v3-30m-ONNX"
  quantization: 'q8' | 'fp32';
}

export interface TweetEmbeddingRecord {
  tweetId: string;
  modelId: string;
  dim: number;
  textHash: string;
  vector: Int8Array;
  updatedAt: number;
}

export interface EntityEmbeddingRecord {
  key: string; // "folder:<id>" or "tag:<id>"
  kind: 'folder' | 'tag';
  entityId: string;
  modelId: string;
  dim: number;
  textHash: string;
  vector: Int8Array;
  updatedAt: number;
}

export interface LocalEmbeddingStatus {
  enabled: boolean;
  modelId: string;
  modelReady: boolean;
  indexing: boolean;
  indexedTweets: number;
  totalTweets: number;
  indexedEntities: number;
  backend?: 'webgpu' | 'wasm' | 'uninitialized';
  lastError?: string;
}

// 9. UI・動作設定（chrome.storage.local）
export interface AppSettings {
  cardBadgeDisplayMode: 'hover' | 'tags_only' | 'folders_only' | 'both';
  cardAlwaysShowMeta: boolean;
  cardAlwaysShowVaultBadge: boolean;
  showBadgesOnX: boolean;
  cardHoverActions: CardHoverActionId[];
  cardHoverActionOrder: CardHoverActionId[];
  showCardSelectCheckboxOnHover: boolean;
  cardHoverVideoSound: boolean;
  lightboxShowThumbnails: boolean;
  showMonthHeaders: boolean;
  tagFilterMode: TagFilterMode;
  folderSortMode: OrgSortMode;
  tagSortMode: TagSortMode;
  defaultOrgCreationScope: 'shared' | 'current_account';
  reviewedScope: ReviewedScope;
  deleteFromXOnRemove: boolean;
  columnWidth: ColumnWidth;
  columnCount: 'auto' | number;
  downloadFilenameTemplate: string; // 例: "{author_handle}_{tweet_id}_{index}.{ext}"
  folderSync: FolderSyncSettings;
  swipeSlotsByAccount: Record<
    string,
    {
      left: SwipeAction;
      right: SwipeAction;
      up: SwipeAction;
      down: SwipeAction;
    }
  >;
  comiketIntegration: {
    enabled: boolean;
    baseUrl: string; // デフォルト: "http://localhost:3456"
    apiToken?: string; // クラウド版（AUTH_MODE=passcode）用の外部連携トークン（任意）
    defaultTargetEvent?: string; // 空欄時は /api/health の activeEvent を使用
    showSentBadgeOnCard: boolean;
  };
  aiSuggest: AiSuggestSettings;
  localEmbedding: LocalEmbeddingSettings;
}

// --- アプリ内 UI・メッセージング用型定義 ---

export type AccountScope =
  | { mode: 'current' }
  | { mode: 'all' }
  | { mode: 'account'; accountId: string };

export type LayoutMode = 'masonry' | 'grid' | 'list';

export type NavTab = 'bookmarks' | 'inbox' | 'swipe' | 'authors' | 'notes';

export type MediaFilter = 'all' | 'photo' | 'video' | 'quote' | 'link';

export type SortBy = 'bookmarkedAt' | 'createdAt' | 'vaultSavedAt' | 'updatedAt';

export type SortOrder = 'desc' | 'asc';

export interface MergedBookmarkItem {
  tweet: TweetEntity;
  bookmarks: AccountBookmark[];
  primaryBookmark: AccountBookmark;
  accountIds: string[];
  latestBookmarkedAt: number;
  latestSortIndex: string | null;
  latestUpdatedAt: number;
  vaultSavedAt: number | null;
  vaultMediaCount: number;
  isFullyVaulted: boolean;
  effectiveReviewed?: boolean;
}

export type ExtensionMessage =
  | {
      type: 'SYNC_BOOKMARKS';
      account: Account;
      tweets: TweetEntity[];
      sortIndexByTweetId?: Record<string, string>;
      isPaginated?: boolean;
      anchorTweetId?: string;
      syncedAt?: number;
    }
  | {
      type: 'UPSERT_ACCOUNT';
      account: Account;
    }
  | {
      type: 'GET_FALLBACK_ACCOUNT';
    }
  | {
      type: 'OPEN_DASHBOARD';
    }
  | {
      type: 'GET_STATS';
      accountId?: string;
    }
  | {
      type: 'SAVE_TO_VAULT';
      tweetId: string;
    }
  | {
      type: 'REMOVE_FROM_VAULT';
      tweetId: string;
    }
  | {
      type: 'CACHE_THUMBNAILS';
      tweetIds: string[];
    }
  | {
      type: 'AUTO_VAULT_FOLDERS';
      tweetId: string;
      folderIds: string[];
    }
  | {
      type: 'COMIKET_HEALTH_CHECK';
      baseUrl: string;
    }
  | {
      type: 'AUTO_SEND_COMIKET_FOLDERS';
      accountId: string;
      tweetId: string;
      folderIds: string[];
    }
  | {
      type: 'UNBOOKMARK_ON_X';
      tweetIds: string[];
      expectedAccountId?: string;
    }
  | {
      type: 'CACHE_DELETE_BOOKMARK_QID';
      queryId: string;
    }
  | {
      type: 'QUICK_BOOKMARK_INIT';
      account: Account;
      tweet: TweetEntity;
      bumpOnExisting?: boolean;
    }
  | {
      type: 'QUICK_ENRICH_TWEET';
      accountId: string;
      tweet: TweetEntity;
    }
  | {
      type: 'QUICK_ORGANIZE_TOGGLE_FOLDER';
      accountId: string;
      tweetId: string;
      folderId: string;
      autoMarkReviewed?: boolean;
    }
  | {
      type: 'QUICK_ORGANIZE_TOGGLE_TAG';
      accountId: string;
      tweetId: string;
      tagId: string;
      autoMarkReviewed?: boolean;
    }
  | {
      type: 'QUICK_ORGANIZE_CREATE_AND_ASSIGN';
      kind: 'folder' | 'tag';
      accountId: string;
      tweetId: string;
      name: string;
    }
  | {
      type: 'QUICK_ORGANIZE_SET_REVIEWED';
      accountId: string;
      tweetId: string;
      isReviewed: boolean;
    }
  | {
      type: 'QUICK_ORGANIZE_APPLY_RECOMMENDED';
      accountId: string;
      tweetId: string;
      folderIds: string[];
      tagIds: string[];
    }
  | {
      type: 'QUICK_ORGANIZE_AI_SUGGEST';
      accountId: string;
      tweetId: string;
      forceRefresh?: boolean;
    }
  | {
      type: 'AI_SUGGEST_HEALTH_CHECK';
      aiSuggest: AiSuggestSettings;
    }
  | {
      type: 'QUICK_CHECK_BOOKMARK_EXISTS';
      account: Account;
      tweetId: string;
    }
  | {
      type: 'QUICK_REMOVE_BOOKMARK';
      accountId: string;
      tweetId: string;
      mode: 'trash' | 'permanent' | 'restore';
    }
  | {
      type: 'GET_TWEET_BADGES_BATCH';
      account?: Account | null;
      tweetIds: string[];
    }
  | {
      type: 'EMBEDDING_GET_STATUS';
    }
  | {
      type: 'EMBEDDING_INDEX_ALL';
      forceReindex?: boolean;
    }
  | {
      type: 'EMBEDDING_CLEAR';
    }
  | {
      type: 'EMBEDDING_QUERY_NEIGHBORS';
      tweetId: string;
      topK?: number;
    };

export interface InlineBadgeFolder {
  id: string;
  name: string;
  color: string;
}

export interface InlineBadgeTag {
  id: string;
  name: string;
  color: string;
}

export interface TweetBadgeInfo {
  tweetId: string;
  bookmarked: boolean;
  isReviewed: boolean;
  folders: InlineBadgeFolder[];
  tags: InlineBadgeTag[];
  sourceAccountLabels?: string[];
}

export interface GetTweetBadgesBatchResponse {
  ok: boolean;
  enabled: boolean;
  accountId?: string;
  badges: Record<string, TweetBadgeInfo>;
  error?: string;
}

export interface QuickCheckBookmarkExistsResponse {
  ok: boolean;
  exists: boolean;
  accountId?: string;
  tweetId?: string;
  error?: string;
}

export interface QuickRemoveBookmarkResponse {
  ok: boolean;
  error?: string;
}

export interface QuickRecommendedItem {
  id: string;
  score: number;
  tier: 1 | 2 | 3;
  reason: string;
  reasonLabel: string;
  detail: string;
  source: 'local' | 'ai';
}

export interface QuickOrganizeStatePayload {
  ok: boolean;
  accountId?: string;
  tweetId?: string;
  folderIds?: string[];
  tagIds?: string[];
  isReviewed?: boolean;
  folders?: Folder[];
  tags?: Tag[];
  folderCounts?: Record<string, number>;
  tagCounts?: Record<string, number>;
  folderSortMode?: OrgSortMode;
  tagSortMode?: TagSortMode;
  recommendedFolderIds?: string[];
  recommendedTagIds?: string[];
  recommendedFolderReasons?: Record<string, string>;
  recommendedTagReasons?: Record<string, string>;
  recommendedFolders?: QuickRecommendedItem[];
  recommendedTags?: QuickRecommendedItem[];
  aiSuggestEnabled?: boolean;
  aiTriggerMode?: AiSuggestTriggerMode;
  aiApplied?: boolean;
  tweetSummary?: {
    authorName?: string;
    authorHandle?: string;
    authorAvatarUrl?: string;
    text?: string;
    thumbnailUrl?: string;
    mediaTypes: Array<'photo' | 'video' | 'animated_gif'>;
    hasQuotedPost?: boolean;
    hasPlayableVideo?: boolean;
  };
  error?: string;
}

export interface UnbookmarkOnXResponse {
  ok: boolean;
  succeededIds: string[];
  failedIds: string[];
  reason?: 'no_x_tab' | 'account_mismatch' | 'missing_csrf' | 'api_error';
  error?: string;
}

export type SyncBookmarksResponse =
  | {
      ok: true;
      addedCount: number;
      updatedCount: number;
      totalForAccount: number;
    }
  | {
      ok: false;
      error: string;
    };
