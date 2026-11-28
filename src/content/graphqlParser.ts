import type { Account, QuotedPost, TweetEntity, TweetMediaItem } from '../types';

type AnyRecord = Record<string, unknown>;

function isRecord(value: unknown): value is AnyRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function isBookmarksPagePath(pathname: string): boolean {
  const normalized = (pathname || '').trim().toLowerCase();
  if (normalized === '/i/bookmarks' || normalized.startsWith('/i/bookmarks/')) {
    return true;
  }
  if (normalized === '/i/history' || normalized === '/i/history/') {
    return true;
  }
  return false;
}

export function isBookmarksGraphQLUrl(url: string): boolean {
  if (!url) return false;
  return (
    url.includes('/graphql/') &&
    /(?:Bookmarks|BookmarkFolderTimeline|BookmarkSearchTimeline|BookmarkTimeline)/i.test(
      url,
    )
  );
}

export function isPaginatedBookmarksUrl(url: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url, 'https://x.com');
    const rawVars = parsed.searchParams.get('variables');
    if (rawVars) {
      const vars = JSON.parse(rawVars) as Record<string, unknown>;
      if (typeof vars?.cursor === 'string' && vars.cursor.trim().length > 0) {
        return true;
      }
      return false;
    }
  } catch {
    // fallback regex below
  }
  return /(?:%22|")cursor(?:%22|")\s*:\s*(?:%22|")[^"%]+/i.test(url);
}

export function isViewerGraphQLUrl(url: string): boolean {
  if (!url) return false;
  return url.includes('/graphql/') && /\/Viewer\b/i.test(url);
}

/**
 * Xの画像URLを高画質 (name=orig) に正規化する。
 */
export function toOriginalImageUrl(rawUrl: string): string {
  if (!rawUrl) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname.endsWith('twimg.com')) {
      parsed.searchParams.set('name', 'orig');
      return parsed.toString();
    }
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

/**
 * TweetWithVisibilityResults 等のラッパーを剥がして Tweet 本体を返す。
 */
function unwrapTweetResult(raw: unknown): AnyRecord | null {
  if (!isRecord(raw)) return null;
  const typename = asString(raw.__typename);
  if (typename === 'TweetTombstone' || typename === 'TweetUnavailable') {
    return null;
  }
  if (typename === 'TweetWithVisibilityResults' && isRecord(raw.tweet)) {
    return unwrapTweetResult(raw.tweet);
  }
  if (isRecord(raw.result)) {
    return unwrapTweetResult(raw.result);
  }
  if (raw.rest_id || isRecord(raw.legacy)) {
    return raw;
  }
  return null;
}

function unwrapUserResult(raw: unknown): AnyRecord | null {
  if (!isRecord(raw)) return null;
  if (isRecord(raw.result)) {
    return unwrapUserResult(raw.result);
  }
  const typename = asString(raw.__typename);
  if (typename === 'UserUnavailable') return null;
  if (raw.rest_id || isRecord(raw.legacy) || isRecord(raw.core)) {
    return raw;
  }
  return null;
}

function extractUserFields(rawUser: unknown): {
  id: string;
  name: string;
  handle: string;
  avatarUrl: string;
} | null {
  const user = unwrapUserResult(rawUser);
  if (!user) return null;

  const core = isRecord(user.core) ? user.core : undefined;
  const legacy = isRecord(user.legacy) ? user.legacy : undefined;
  const avatar = isRecord(user.avatar) ? user.avatar : undefined;

  const id = asString(user.rest_id) ?? asString(legacy?.id_str) ?? '';
  const handle =
    asString(core?.screen_name) ?? asString(legacy?.screen_name) ?? '';
  const name = asString(core?.name) ?? asString(legacy?.name) ?? handle;
  const avatarUrl =
    asString(avatar?.image_url) ??
    asString(legacy?.profile_image_url_https) ??
    '';

  if (!id && !handle) return null;
  return {
    id: id || handle,
    name: name || handle,
    handle,
    avatarUrl,
  };
}

function extractMediaItems(legacy: AnyRecord): TweetMediaItem[] {
  const extEntities = isRecord(legacy.extended_entities)
    ? legacy.extended_entities
    : undefined;
  const entities = isRecord(legacy.entities) ? legacy.entities : undefined;

  const rawMediaList = Array.isArray(extEntities?.media)
    ? extEntities.media
    : Array.isArray(entities?.media)
      ? entities.media
      : [];

  const items: TweetMediaItem[] = [];

  rawMediaList.forEach((rawItem, idx) => {
    if (!isRecord(rawItem)) return;
    const rawType = asString(rawItem.type);
    const thumbnailUrl = asString(rawItem.media_url_https) ?? '';
    if (!thumbnailUrl && !rawItem.video_info) return;

    const originalInfo = isRecord(rawItem.original_info)
      ? rawItem.original_info
      : undefined;
    const width = asNumber(originalInfo?.width);
    const height = asNumber(originalInfo?.height);

    if (rawType === 'video' || rawType === 'animated_gif') {
      const videoInfo = isRecord(rawItem.video_info)
        ? rawItem.video_info
        : undefined;
      const variants = Array.isArray(videoInfo?.variants)
        ? videoInfo.variants
        : [];

      let bestMp4Url = '';
      let bestBitrate = -1;

      for (const variant of variants) {
        if (!isRecord(variant)) continue;
        if (asString(variant.content_type) !== 'video/mp4') continue;
        const url = asString(variant.url);
        if (!url) continue;
        const bitrate = asNumber(variant.bitrate) ?? 0;
        if (bitrate > bestBitrate) {
          bestBitrate = bitrate;
          bestMp4Url = url;
        }
      }

      if (!bestMp4Url && !thumbnailUrl) return;

      items.push({
        index: idx,
        type: rawType,
        url: bestMp4Url || thumbnailUrl,
        thumbnailUrl: thumbnailUrl || bestMp4Url,
        width,
        height,
        durationMs: asNumber(videoInfo?.duration_millis),
      });
      return;
    }

    // photo (デフォルト)
    items.push({
      index: idx,
      type: 'photo',
      url: toOriginalImageUrl(thumbnailUrl),
      thumbnailUrl,
      width,
      height,
    });
  });

  return items;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collectMediaTcoUrls(legacy: AnyRecord): Set<string> {
  const urls = new Set<string>();
  const extEntities = isRecord(legacy.extended_entities)
    ? legacy.extended_entities
    : undefined;
  const entities = isRecord(legacy.entities) ? legacy.entities : undefined;

  for (const mediaList of [extEntities?.media, entities?.media]) {
    if (!Array.isArray(mediaList)) continue;
    for (const rawItem of mediaList) {
      if (!isRecord(rawItem)) continue;
      const shortUrl = asString(rawItem.url);
      if (shortUrl) urls.add(shortUrl);
    }
  }
  return urls;
}

function collectUrlMapping(
  tweet: AnyRecord,
  legacy: AnyRecord,
  mediaTcoUrls: Set<string>,
): Map<string, string> {
  const urlMap = new Map<string, string>();
  const entities = isRecord(legacy.entities) ? legacy.entities : undefined;
  const noteTweet = isRecord(tweet.note_tweet) ? tweet.note_tweet : undefined;
  const noteResults = isRecord(noteTweet?.note_tweet_results)
    ? noteTweet.note_tweet_results
    : undefined;
  const noteResult = isRecord(noteResults?.result)
    ? noteResults.result
    : undefined;
  const noteEntitySet = isRecord(noteResult?.entity_set)
    ? noteResult.entity_set
    : undefined;

  for (const rawUrlList of [entities?.urls, noteEntitySet?.urls]) {
    if (!Array.isArray(rawUrlList)) continue;
    for (const rawUrl of rawUrlList) {
      if (!isRecord(rawUrl)) continue;
      const shortUrl = asString(rawUrl.url);
      const expandedUrl = asString(rawUrl.expanded_url);
      if (shortUrl && expandedUrl && !mediaTcoUrls.has(shortUrl)) {
        urlMap.set(shortUrl, expandedUrl);
      }
    }
  }

  return urlMap;
}

function extractTweetText(
  tweet: AnyRecord,
  legacy: AnyRecord,
  quotedPostId?: string,
): string {
  const noteTweet = isRecord(tweet.note_tweet) ? tweet.note_tweet : undefined;
  const noteResults = isRecord(noteTweet?.note_tweet_results)
    ? noteTweet.note_tweet_results
    : undefined;
  const noteResult = isRecord(noteResults?.result)
    ? noteResults.result
    : undefined;
  const noteText = asString(noteResult?.text);
  let text = noteText || asString(legacy.full_text) || asString(legacy.text) || '';
  if (!text) return '';

  const mediaTcoUrls = collectMediaTcoUrls(legacy);
  for (const mediaUrl of mediaTcoUrls) {
    text = text.replace(new RegExp(`[ \\t]*${escapeRegExp(mediaUrl)}`, 'g'), '');
  }

  const urlMap = collectUrlMapping(tweet, legacy, mediaTcoUrls);

  if (quotedPostId) {
    const quotedUrlRe = new RegExp(
      `^https?:\\/\\/(?:(?:www|mobile)\\.)?(?:twitter|x)\\.com\\/[^/]+\\/status\\/${escapeRegExp(quotedPostId)}(?:\\/|\\?|$)`,
      'i',
    );
    for (const [shortUrl, expandedUrl] of urlMap.entries()) {
      if (quotedUrlRe.test(expandedUrl)) {
        text = text.replace(
          new RegExp(`[ \\t\\n]*${escapeRegExp(shortUrl)}[ \\t\\n]*$`),
          '',
        );
      }
    }
  }

  for (const [shortUrl, expandedUrl] of urlMap.entries()) {
    if (text.includes(shortUrl)) {
      text = text.split(shortUrl).join(expandedUrl);
    }
  }

  return text.trim();
}

function extractQuotedPost(tweet: AnyRecord): QuotedPost | undefined {
  const quotedContainer = isRecord(tweet.quoted_status_result)
    ? tweet.quoted_status_result
    : undefined;
  if (!quotedContainer) return undefined;

  const quotedTweet = unwrapTweetResult(quotedContainer.result);
  if (!quotedTweet) return undefined;

  const quotedLegacy = isRecord(quotedTweet.legacy)
    ? quotedTweet.legacy
    : undefined;
  const quotedCore = isRecord(quotedTweet.core) ? quotedTweet.core : undefined;
  const quotedUser = extractUserFields(
    quotedCore?.user_results ?? quotedCore?.user_result,
  );

  const id =
    asString(quotedTweet.rest_id) ?? asString(quotedLegacy?.id_str) ?? '';
  if (!id || !quotedLegacy) return undefined;

  const authorHandle = quotedUser?.handle ?? '';
  const authorName = quotedUser?.name ?? authorHandle;
  const text = extractTweetText(quotedTweet, quotedLegacy);
  const media = extractMediaItems(quotedLegacy);
  const url = authorHandle
    ? `https://x.com/${authorHandle}/status/${id}`
    : `https://x.com/i/web/status/${id}`;

  return {
    id,
    authorName,
    authorHandle,
    text,
    url,
    ...(media.length > 0 ? { media } : {}),
  };
}

function parseSingleTweetResult(
  rawResult: unknown,
  fetchedAt: number,
): TweetEntity | null {
  const tweet = unwrapTweetResult(rawResult);
  if (!tweet) return null;

  const legacy = isRecord(tweet.legacy) ? tweet.legacy : undefined;
  if (!legacy) return null;

  const id = asString(tweet.rest_id) ?? asString(legacy.id_str);
  if (!id) return null;

  const core = isRecord(tweet.core) ? tweet.core : undefined;
  const author = extractUserFields(core?.user_results ?? core?.user_result);
  if (!author) return null;

  const media = extractMediaItems(legacy);
  const quotedPost = extractQuotedPost(tweet);
  const text = extractTweetText(tweet, legacy, quotedPost?.id);

  const createdAtRaw = asString(legacy.created_at);
  const parsedCreatedAt = createdAtRaw ? Date.parse(createdAtRaw) : NaN;
  const createdAt = Number.isFinite(parsedCreatedAt)
    ? parsedCreatedAt
    : fetchedAt;

  const selfThread = isRecord(legacy.self_thread)
    ? legacy.self_thread
    : undefined;
  const inReplyToUserId = asString(legacy.in_reply_to_user_id_str);
  const hasThread =
    Boolean(selfThread?.id_str) ||
    (Boolean(inReplyToUserId) && inReplyToUserId === author.id);

  const url = author.handle
    ? `https://x.com/${author.handle}/status/${id}`
    : `https://x.com/i/web/status/${id}`;

  return {
    id,
    url,
    author,
    text,
    media,
    quotedPost,
    hasMedia: media.length > 0,
    hasThread,
    createdAt,
    fetchedAt,
  };
}

function isBookmarkInstruction(value: unknown): value is AnyRecord {
  if (!isRecord(value)) return false;
  const type = asString(value.type);
  return type === 'TimelineAddEntries' || type === 'TimelineAddToModule';
}

function collectInstructionsRecursiveFallback(
  root: unknown,
  maxDepth = 8,
): AnyRecord[] {
  const found: AnyRecord[] = [];
  const visited = new WeakSet<object>();

  const walk = (node: unknown, depth: number): void => {
    if (depth > maxDepth || node === null || typeof node !== 'object') return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (const item of node) {
        walk(item, depth + 1);
      }
      return;
    }

    const rec = node as AnyRecord;
    if (Array.isArray(rec.instructions)) {
      const matched = rec.instructions.filter(isBookmarkInstruction);
      if (matched.length > 0) {
        found.push(...matched);
      }
    }

    for (const child of Object.values(rec)) {
      if (child && typeof child === 'object') {
        walk(child, depth + 1);
      }
    }
  };

  walk(root, 0);
  return found;
}

function collectInstructions(json: unknown): AnyRecord[] {
  if (!isRecord(json)) return [];
  const data = isRecord(json.data) ? json.data : json;
  if (!isRecord(data)) return [];

  const candidateTimelines: unknown[] = [
    isRecord(data.bookmark_timeline_v2)
      ? data.bookmark_timeline_v2.timeline
      : undefined,
    isRecord(data.bookmark_timeline)
      ? data.bookmark_timeline.timeline
      : undefined,
    isRecord(data.bookmark_collection_timeline)
      ? data.bookmark_collection_timeline.timeline
      : undefined,
    isRecord(data.bookmark_search_timeline)
      ? data.bookmark_search_timeline.timeline
      : undefined,
    isRecord(data.search_by_raw_query) &&
    isRecord(data.search_by_raw_query.search_timeline)
      ? data.search_by_raw_query.search_timeline.timeline
      : undefined,
  ];

  const instructions: AnyRecord[] = [];
  for (const tl of candidateTimelines) {
    if (isRecord(tl) && Array.isArray(tl.instructions)) {
      for (const inst of tl.instructions) {
        if (isRecord(inst)) instructions.push(inst);
      }
    }
  }
  return instructions.length > 0
    ? instructions
    : collectInstructionsRecursiveFallback(data, 8);
}

function extractTweetFromEntryContent(
  content: unknown,
  fetchedAt: number,
  out: TweetEntity[],
): void {
  if (!isRecord(content)) return;

  // TimelineTimelineItem
  if (isRecord(content.itemContent)) {
    const itemContent = content.itemContent;
    if (isRecord(itemContent.tweet_results)) {
      const tweet = parseSingleTweetResult(
        itemContent.tweet_results.result,
        fetchedAt,
      );
      if (tweet) out.push(tweet);
    }
  }

  // TimelineTimelineModule (会話スレッド等)
  if (Array.isArray(content.items)) {
    for (const moduleItem of content.items) {
      if (!isRecord(moduleItem)) continue;
      if (isRecord(moduleItem.item)) {
        extractTweetFromEntryContent(moduleItem.item, fetchedAt, out);
      }
    }
  }
}

export interface ParsedBookmarkEntry {
  tweet: TweetEntity;
  sortIndex?: string;
}

const TWITTER_EPOCH_MS = 1288834974657n;
const MIN_VALID_BOOKMARK_MS = Date.UTC(2015, 0, 1);

/**
 * X GraphQL の entry.sortIndex（Snowflake系数値文字列）から推定タイムスタンプ(ms)を算出する。
 */
export function estimateTimestampFromSortIndex(
  sortIndex?: string,
  now = Date.now(),
): number | null {
  if (!sortIndex || !/^\d{15,22}$/.test(sortIndex)) {
    return null;
  }
  try {
    const ms = Number((BigInt(sortIndex) >> 22n) + TWITTER_EPOCH_MS);
    if (
      !Number.isFinite(ms) ||
      ms < MIN_VALID_BOOKMARK_MS ||
      ms > now + 86_400_000
    ) {
      return null;
    }
    return ms;
  } catch {
    return null;
  }
}

function normalizeSortIndex(value: unknown): string | undefined {
  const str = asString(value);
  if (!str || !/^\d+$/.test(str)) return undefined;
  return str;
}

/**
 * X の Bookmarks GraphQL JSON レスポンスを正規化して ParsedBookmarkEntry[] を返す。
 */
export function parseBookmarksEntries(
  json: unknown,
  fetchedAt = Date.now(),
): ParsedBookmarkEntry[] {
  const instructions = collectInstructions(json);
  if (instructions.length === 0) return [];

  const results: ParsedBookmarkEntry[] = [];
  const seenIds = new Set<string>();

  const pushUnique = (tweet: TweetEntity, sortIndex?: string) => {
    if (seenIds.has(tweet.id)) return;
    seenIds.add(tweet.id);
    results.push(sortIndex ? { tweet, sortIndex } : { tweet });
  };

  for (const instruction of instructions) {
    const type = asString(instruction.type);
    if (type === 'TimelineAddEntries' && Array.isArray(instruction.entries)) {
      for (const entry of instruction.entries) {
        if (!isRecord(entry)) continue;
        const sortIndex =
          normalizeSortIndex(entry.sortIndex) ??
          (isRecord(entry.content)
            ? normalizeSortIndex(entry.content.sortIndex)
            : undefined);
        const extracted: TweetEntity[] = [];
        extractTweetFromEntryContent(entry.content, fetchedAt, extracted);
        extracted.forEach((tweet) => pushUnique(tweet, sortIndex));
      }
    } else if (
      type === 'TimelineAddToModule' &&
      Array.isArray(instruction.moduleItems)
    ) {
      for (const moduleItem of instruction.moduleItems) {
        if (!isRecord(moduleItem)) continue;
        const sortIndex = normalizeSortIndex(moduleItem.sortIndex);
        const extracted: TweetEntity[] = [];
        if (isRecord(moduleItem.item)) {
          extractTweetFromEntryContent(moduleItem.item, fetchedAt, extracted);
        }
        extracted.forEach((tweet) => pushUnique(tweet, sortIndex));
      }
    }
  }

  return results;
}

/**
 * X の Bookmarks GraphQL JSON レスポンスを正規化して TweetEntity[] を返す。
 */
export function parseBookmarksResponse(
  json: unknown,
  fetchedAt = Date.now(),
): TweetEntity[] {
  return parseBookmarksEntries(json, fetchedAt).map((entry) => entry.tweet);
}

/**
 * Viewer / viewer_v2 GraphQL レスポンスから現在ログイン中の Account を抽出する。
 */
export function extractAccountFromGraphQL(
  json: unknown,
  now = Date.now(),
): Account | null {
  if (!isRecord(json)) return null;
  const data = isRecord(json.data) ? json.data : json;
  if (!isRecord(data)) return null;

  const viewer = isRecord(data.viewer)
    ? data.viewer
    : isRecord(data.viewer_v2)
      ? data.viewer_v2
      : undefined;
  if (!viewer) return null;

  const userResults = isRecord(viewer.user_results)
    ? viewer.user_results
    : isRecord(viewer.user_result)
      ? viewer.user_result
      : undefined;
  if (!userResults) return null;

  const user = extractUserFields(userResults.result ?? userResults);
  if (!user || !user.id) return null;

  return {
    id: user.id,
    handle: user.handle,
    name: user.name,
    avatarUrl: user.avatarUrl,
    lastSyncedAt: now,
  };
}

/**
 * X ページの window.__INITIAL_STATE__ から現在ログイン中の Account を抽出する。
 */
export function extractAccountFromInitialState(
  initialState: unknown,
  now = Date.now(),
): Account | null {
  if (!isRecord(initialState)) return null;
  const session = isRecord(initialState.session)
    ? initialState.session
    : undefined;
  const userId = asString(session?.user_id);
  if (!userId) return null;

  const entities = isRecord(initialState.entities)
    ? initialState.entities
    : undefined;
  const users = isRecord(entities?.users) ? entities.users : undefined;
  const userEntities = isRecord(users?.entities) ? users.entities : undefined;
  const rawUser = userEntities && isRecord(userEntities[userId])
    ? userEntities[userId]
    : undefined;

  if (!rawUser) {
    return {
      id: userId,
      handle: '',
      name: `User ${userId}`,
      avatarUrl: '',
      lastSyncedAt: now,
    };
  }

  const handle = asString(rawUser.screen_name) ?? '';
  const name = asString(rawUser.name) ?? (handle || userId);
  const avatarUrl = asString(rawUser.profile_image_url_https) ?? '';

  return {
    id: userId,
    handle,
    name,
    avatarUrl,
    lastSyncedAt: now,
  };
}
