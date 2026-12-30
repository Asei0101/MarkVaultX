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
  if (/^ssr:\/\/bookmarks/i.test(url)) return true;
  if (/(?:CreateBookmark|DeleteBookmark|BookmarkTweet)\b/i.test(url)) {
    return false;
  }
  return (
    url.includes('/graphql') &&
    /(?:Bookmark|HistoryBookmarks)/i.test(url)
  );
}

export function hasBookmarksTimelinePayload(json: unknown): boolean {
  if (!isRecord(json)) return false;
  const data = isRecord(json.data) ? json.data : json;
  if (!isRecord(data)) return false;
  const viewer = isRecord(data.viewer)
    ? data.viewer
    : isRecord(data.viewer_v2)
      ? data.viewer_v2
      : undefined;
  return Boolean(
    isRecord(data.bookmark_timeline_v2) ||
      isRecord(data.bookmark_timeline) ||
      isRecord(data.bookmark_collection_timeline) ||
      isRecord(data.bookmark_search_timeline) ||
      isRecord(viewer?.bookmark_timeline_v2) ||
      isRecord(viewer?.bookmark_timeline) ||
      isRecord(viewer?.bookmark_collection_timeline),
  );
}

export function isPaginatedBookmarksUrl(url: string): boolean {
  if (!url) return false;
  if (url.startsWith('ssr://')) return false;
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
  if (/^ssr:\/\/viewer/i.test(url)) return true;
  return (
    url.includes('/graphql') &&
    /(?:\/Viewer\b|earlyActiveUserRequestQuery)/i.test(url)
  );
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
  if (raw.rest_id || isRecord(raw.legacy) || isRecord(raw.details)) {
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

function getRawMediaList(tweet: AnyRecord, legacy?: AnyRecord): unknown[] {
  if (Array.isArray(tweet.media_entities2) && tweet.media_entities2.length > 0) {
    return tweet.media_entities2;
  }
  const extEntities = isRecord(legacy?.extended_entities)
    ? legacy.extended_entities
    : undefined;
  if (Array.isArray(extEntities?.media) && extEntities.media.length > 0) {
    return extEntities.media;
  }
  const entities = isRecord(legacy?.entities) ? legacy.entities : undefined;
  if (Array.isArray(entities?.media) && entities.media.length > 0) {
    return entities.media;
  }
  const details = isRecord(tweet.details) ? tweet.details : undefined;
  const detailsEntities = isRecord(details?.entities)
    ? details.entities
    : undefined;
  if (Array.isArray(detailsEntities?.media) && detailsEntities.media.length > 0) {
    return detailsEntities.media;
  }
  return [];
}

/**
 * 動画URLがサムネイル画像ではなく実際の再生可能な動画（MP4等）か判定する。
 */
export function isPlayableVideoUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('blob:')) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    if (/\.mp4$/i.test(path) || /\.m4v$/i.test(path) || /\.webm$/i.test(path)) {
      return true;
    }
    if (
      host.includes('video.twimg.com') &&
      !/\.(?:jpe?g|png|webp|gif|m3u8)$/i.test(path)
    ) {
      return true;
    }
    return false;
  } catch {
    return /\.mp4(?:\?|$)/i.test(trimmed);
  }
}

/**
 * ツイートデータがDOMフォールバック等の不完全な状態（動画MP4欠落・仮ID等）か判定する。
 */
export function isTweetEntityIncomplete(tweet: TweetEntity): boolean {
  if (!tweet) return true;
  if (
    !tweet.author.id ||
    tweet.author.id.startsWith('handle:') ||
    tweet.author.id.startsWith('tweet:')
  ) {
    return true;
  }
  if (!tweet.author.handle || tweet.author.handle === 'unknown') {
    return true;
  }
  for (const m of tweet.media) {
    if (
      (m.type === 'video' || m.type === 'animated_gif') &&
      !isPlayableVideoUrl(m.url)
    ) {
      return true;
    }
  }
  return false;
}

function resolveVideoVariantRank(variant: AnyRecord, url: string): number {
  const bitrate = asNumber(variant.bitrate);
  if (bitrate !== undefined && bitrate >= 0) {
    return bitrate + 1_000_000;
  }
  const dimMatch = url.match(/\/(\d{2,4})x(\d{2,4})\//);
  if (dimMatch) {
    const w = Number(dimMatch[1]);
    const h = Number(dimMatch[2]);
    if (Number.isFinite(w) && Number.isFinite(h)) {
      return w * h;
    }
  }
  return 1;
}

function extractMediaItems(
  tweet: AnyRecord,
  legacy?: AnyRecord,
): TweetMediaItem[] {
  const rawMediaList = getRawMediaList(tweet, legacy);

  const items: TweetMediaItem[] = [];

  rawMediaList.forEach((rawItem, idx) => {
    if (!isRecord(rawItem)) return;
    const mediaInfo = isRecord(rawItem.media_info)
      ? rawItem.media_info
      : undefined;
    const rawType = (
      asString(rawItem.type) ??
      asString(mediaInfo?.__typename) ??
      asString(rawItem.__typename) ??
      ''
    ).toLowerCase();
    const thumbnailUrl =
      asString(rawItem.media_url_https) ??
      asString(rawItem.media_url) ??
      asString(mediaInfo?.preview_image_url) ??
      '';
    const videoInfo = isRecord(rawItem.video_info)
      ? rawItem.video_info
      : isRecord(mediaInfo?.video_info)
        ? mediaInfo.video_info
        : undefined;
    const variants = Array.isArray(videoInfo?.variants)
      ? videoInfo.variants
      : Array.isArray(mediaInfo?.variants)
        ? mediaInfo.variants
        : Array.isArray(rawItem.variants)
          ? rawItem.variants
          : [];

    if (!thumbnailUrl && !videoInfo && variants.length === 0) return;

    const originalInfo = isRecord(rawItem.original_info)
      ? rawItem.original_info
      : undefined;
    const width =
      asNumber(originalInfo?.width) ?? asNumber(mediaInfo?.original_img_width);
    const height =
      asNumber(originalInfo?.height) ?? asNumber(mediaInfo?.original_img_height);

    const isGif = rawType === 'animated_gif' || rawType.includes('gif');
    const isVideo =
      rawType === 'video' ||
      rawType.includes('video') ||
      Boolean(videoInfo) ||
      variants.length > 0;

    if (isVideo || isGif) {
      let bestMp4Url = '';
      let bestRank = -1;

      for (const variant of variants) {
        if (!isRecord(variant)) continue;
        const contentType = (asString(variant.content_type) ?? '').toLowerCase();
        const url = asString(variant.url);
        if (!url) continue;
        const isMp4 =
          contentType === 'video/mp4' ||
          (!contentType && /\.mp4(?:\?|$)/i.test(url));
        if (!isMp4) continue;
        const rank = resolveVideoVariantRank(variant, url);
        if (rank > bestRank) {
          bestRank = rank;
          bestMp4Url = url;
        }
      }

      if (!bestMp4Url && !thumbnailUrl) return;

      items.push({
        index: idx,
        type: isGif ? 'animated_gif' : 'video',
        url: bestMp4Url || thumbnailUrl,
        thumbnailUrl: thumbnailUrl || bestMp4Url,
        width,
        height,
        durationMs:
          asNumber(videoInfo?.duration_millis) ??
          asNumber(mediaInfo?.duration_millis),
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

function collectMediaTcoUrls(
  tweet: AnyRecord,
  legacy: AnyRecord | undefined,
  baseFullText: string,
): Set<string> {
  const urls = new Set<string>();
  const extEntities = isRecord(legacy?.extended_entities)
    ? legacy.extended_entities
    : undefined;
  const entities = isRecord(legacy?.entities) ? legacy.entities : undefined;
  const details = isRecord(tweet.details) ? tweet.details : undefined;
  const detailsEntities = isRecord(details?.entities)
    ? details.entities
    : undefined;

  for (const mediaList of [
    tweet.media_entities2,
    extEntities?.media,
    entities?.media,
    detailsEntities?.media,
  ]) {
    if (!Array.isArray(mediaList)) continue;
    for (const rawItem of mediaList) {
      if (!isRecord(rawItem)) continue;
      const shortUrl = asString(rawItem.url);
      if (shortUrl) {
        urls.add(shortUrl);
        continue;
      }
      if (
        baseFullText &&
        Array.isArray(rawItem.indices) &&
        rawItem.indices.length >= 2
      ) {
        const start = asNumber(rawItem.indices[0]);
        const end = asNumber(rawItem.indices[1]);
        if (
          start !== undefined &&
          end !== undefined &&
          start >= 0 &&
          end > start &&
          end <= baseFullText.length
        ) {
          const slice = baseFullText.slice(start, end).trim();
          if (
            (slice.startsWith('https://') || slice.startsWith('http://')) &&
            slice.includes('t.co/')
          ) {
            urls.add(slice);
          }
        }
      }
    }
  }
  return urls;
}

function collectUrlMapping(
  tweet: AnyRecord,
  legacy: AnyRecord | undefined,
  mediaTcoUrls: Set<string>,
): Map<string, string> {
  const urlMap = new Map<string, string>();
  const entities = isRecord(legacy?.entities) ? legacy.entities : undefined;
  const details = isRecord(tweet.details) ? tweet.details : undefined;
  const detailsEntities = isRecord(details?.entities)
    ? details.entities
    : undefined;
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

  for (const rawUrlList of [
    entities?.urls,
    detailsEntities?.urls,
    noteEntitySet?.urls,
  ]) {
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
  legacy: AnyRecord | undefined,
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
  const details = isRecord(tweet.details) ? tweet.details : undefined;
  const baseFullText =
    asString(details?.full_text) ||
    asString(details?.text) ||
    asString(legacy?.full_text) ||
    asString(legacy?.text) ||
    '';
  let text = noteText || baseFullText;
  if (!text) return '';

  const mediaTcoUrls = collectMediaTcoUrls(tweet, legacy, baseFullText);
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
  const quotedContainer = isRecord(tweet.quoted_tweet_results)
    ? tweet.quoted_tweet_results
    : isRecord(tweet.quoted_status_result)
      ? tweet.quoted_status_result
      : undefined;
  if (!quotedContainer) return undefined;

  const quotedTweet = unwrapTweetResult(
    quotedContainer.result ?? quotedContainer,
  );
  if (!quotedTweet) return undefined;

  const quotedLegacy = isRecord(quotedTweet.legacy)
    ? quotedTweet.legacy
    : undefined;
  const quotedDetails = isRecord(quotedTweet.details)
    ? quotedTweet.details
    : undefined;
  const quotedCore = isRecord(quotedTweet.core) ? quotedTweet.core : undefined;
  const quotedUser = extractUserFields(
    quotedCore?.user_results ?? quotedCore?.user_result,
  );

  const id =
    asString(quotedTweet.rest_id) ??
    asString(quotedLegacy?.id_str) ??
    asString(quotedDetails?.id_str) ??
    '';
  if (!id || (!quotedLegacy && !quotedDetails)) return undefined;

  const authorHandle = quotedUser?.handle ?? '';
  const authorName = quotedUser?.name ?? authorHandle;
  const text = extractTweetText(quotedTweet, quotedLegacy);
  const media = extractMediaItems(quotedTweet, quotedLegacy);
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

function parseTweetCreatedAt(
  tweet: AnyRecord,
  legacy: AnyRecord | undefined,
  id: string,
  fetchedAt: number,
): number {
  const details = isRecord(tweet.details) ? tweet.details : undefined;
  const rawMs = details?.created_at_ms;
  if (typeof rawMs === 'number' && Number.isFinite(rawMs) && rawMs > 0) {
    return rawMs;
  }
  if (typeof rawMs === 'string' && /^\d{10,16}$/.test(rawMs.trim())) {
    const num = Number(rawMs.trim());
    if (Number.isFinite(num) && num > 0) return num;
  }
  const createdAtRaw = asString(legacy?.created_at) ?? asString(details?.created_at);
  if (createdAtRaw) {
    const parsedCreatedAt = Date.parse(createdAtRaw);
    if (Number.isFinite(parsedCreatedAt)) {
      return parsedCreatedAt;
    }
  }
  return estimateTimestampFromSortIndex(id, fetchedAt) ?? fetchedAt;
}

function parseSingleTweetResult(
  rawResult: unknown,
  fetchedAt: number,
): TweetEntity | null {
  const tweet = unwrapTweetResult(rawResult);
  if (!tweet) return null;

  const legacy = isRecord(tweet.legacy) ? tweet.legacy : undefined;
  const details = isRecord(tweet.details) ? tweet.details : undefined;
  if (
    !legacy &&
    !details &&
    !isRecord(tweet.note_tweet) &&
    !Array.isArray(tweet.media_entities2)
  ) {
    return null;
  }

  const id =
    asString(tweet.rest_id) ??
    asString(legacy?.id_str) ??
    asString(details?.id_str);
  if (!id) return null;

  const core = isRecord(tweet.core) ? tweet.core : undefined;
  const author = extractUserFields(
    core?.user_results ??
      core?.user_result ??
      tweet.user_results ??
      tweet.author_results,
  );
  if (!author) return null;

  const media = extractMediaItems(tweet, legacy);
  const quotedPost = extractQuotedPost(tweet);
  const text = extractTweetText(tweet, legacy, quotedPost?.id);
  const createdAt = parseTweetCreatedAt(tweet, legacy, id, fetchedAt);

  const selfThread = isRecord(legacy?.self_thread)
    ? legacy.self_thread
    : undefined;
  const inReplyToUserId = asString(legacy?.in_reply_to_user_id_str);
  const replyToUser = extractUserFields(tweet.reply_to_user_results);
  const hasThread =
    Boolean(selfThread?.id_str) ||
    (Boolean(inReplyToUserId) && inReplyToUserId === author.id) ||
    (Boolean(replyToUser?.id) && replyToUser?.id === author.id);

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

function getInstructionType(value: AnyRecord): string | undefined {
  return asString(value.type) ?? asString(value.__typename);
}

function isBookmarkInstruction(value: unknown): value is AnyRecord {
  if (!isRecord(value)) return false;
  const type = getInstructionType(value);
  if (type === 'TimelineAddEntries' || type === 'TimelineAddToModule') {
    return true;
  }
  return (
    Array.isArray(value.entries) ||
    Array.isArray(value.moduleItems) ||
    Array.isArray(value.module_items)
  );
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

  const viewer = isRecord(data.viewer)
    ? data.viewer
    : isRecord(data.viewer_v2)
      ? data.viewer_v2
      : undefined;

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
    isRecord(viewer?.bookmark_timeline_v2)
      ? viewer.bookmark_timeline_v2.timeline
      : undefined,
    isRecord(viewer?.bookmark_timeline)
      ? viewer.bookmark_timeline.timeline
      : undefined,
    isRecord(viewer?.bookmark_collection_timeline)
      ? viewer.bookmark_collection_timeline.timeline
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

function extractTweetFromItemContainer(
  container: AnyRecord,
  fetchedAt: number,
): TweetEntity | null {
  const candidate =
    container.tweet_results ??
    container.tweet_result ??
    container.post_results ??
    container.post_result ??
    container.tweetResults ??
    container.tweetResult ??
    container.tweet;
  if (!candidate) return null;
  return parseSingleTweetResult(candidate, fetchedAt);
}

function extractTweetFromEntryContent(
  content: unknown,
  fetchedAt: number,
  out: TweetEntity[],
): void {
  if (!isRecord(content)) return;

  // TimelineTimelineItem (旧版 camelCase / 新版 snake_case / 直接ネスト対応)
  const itemContent = isRecord(content.itemContent)
    ? content.itemContent
    : isRecord(content.item_content)
      ? content.item_content
      : isRecord(content.content)
        ? content.content
        : undefined;
  if (itemContent) {
    const tweet = extractTweetFromItemContainer(itemContent, fetchedAt);
    if (tweet) out.push(tweet);
  } else {
    const directTweet = extractTweetFromItemContainer(content, fetchedAt);
    if (directTweet) out.push(directTweet);
  }

  // TimelineTimelineModule (会話スレッド等)
  const moduleItems = Array.isArray(content.items)
    ? content.items
    : Array.isArray(content.moduleItems)
      ? content.moduleItems
      : Array.isArray(content.module_items)
        ? content.module_items
        : undefined;
  if (moduleItems) {
    for (const moduleItem of moduleItems) {
      if (!isRecord(moduleItem)) continue;
      extractTweetFromEntryContent(
        isRecord(moduleItem.item) ? moduleItem.item : moduleItem,
        fetchedAt,
        out,
      );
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
const SKIP_RECURSIVE_TWEET_KEYS = new Set([
  'quoted_status_result',
  'quoted_tweet_results',
  'quoted_status',
  'retweeted_status_result',
  'retweeted_status_results',
  'reply_to_results',
]);

function collectTweetsRecursiveFallback(
  root: unknown,
  fetchedAt: number,
  pushUnique: (tweet: TweetEntity, sortIndex?: string) => void,
): void {
  const visited = new WeakSet<object>();
  const walk = (node: unknown, depth: number, inheritedSort?: string): void => {
    if (depth > 16 || node === null || typeof node !== 'object') return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (const item of node) {
        walk(item, depth + 1, inheritedSort);
      }
      return;
    }

    const rec = node as AnyRecord;
    const sortIndex =
      normalizeSortIndex(rec.sortIndex) ??
      normalizeSortIndex(rec.sort_index) ??
      inheritedSort;

    const typename = asString(rec.__typename);
    if (typename === 'Tweet' || typename === 'TweetWithVisibilityResults') {
      const tweet = parseSingleTweetResult(rec, fetchedAt);
      if (tweet) {
        pushUnique(tweet, sortIndex);
        return;
      }
    }

    const directTweet = extractTweetFromItemContainer(rec, fetchedAt);
    if (directTweet) {
      pushUnique(directTweet, sortIndex);
      return;
    }

    for (const [key, child] of Object.entries(rec)) {
      if (SKIP_RECURSIVE_TWEET_KEYS.has(key)) continue;
      if (child && typeof child === 'object') {
        walk(child, depth + 1, sortIndex);
      }
    }
  };

  walk(root, 0, undefined);
}

export function parseBookmarksEntries(
  json: unknown,
  fetchedAt = Date.now(),
): ParsedBookmarkEntry[] {
  const results: ParsedBookmarkEntry[] = [];
  const seenIds = new Set<string>();

  const pushUnique = (tweet: TweetEntity, sortIndex?: string) => {
    if (seenIds.has(tweet.id)) return;
    seenIds.add(tweet.id);
    results.push(sortIndex ? { tweet, sortIndex } : { tweet });
  };

  const instructions = collectInstructions(json);
  for (const instruction of instructions) {
    const type = getInstructionType(instruction);
    const entries = Array.isArray(instruction.entries)
      ? instruction.entries
      : undefined;
    const moduleItems = Array.isArray(instruction.moduleItems)
      ? instruction.moduleItems
      : Array.isArray(instruction.module_items)
        ? instruction.module_items
        : undefined;

    if (entries && (!type || type === 'TimelineAddEntries')) {
      for (const entry of entries) {
        if (!isRecord(entry)) continue;
        const sortIndex =
          normalizeSortIndex(entry.sortIndex) ??
          normalizeSortIndex(entry.sort_index) ??
          (isRecord(entry.content)
            ? normalizeSortIndex(entry.content.sortIndex) ??
              normalizeSortIndex(entry.content.sort_index)
            : undefined);
        const extracted: TweetEntity[] = [];
        extractTweetFromEntryContent(
          entry.content ?? entry,
          fetchedAt,
          extracted,
        );
        extracted.forEach((tweet) => pushUnique(tweet, sortIndex));
      }
    } else if (moduleItems && (!type || type === 'TimelineAddToModule')) {
      for (const moduleItem of moduleItems) {
        if (!isRecord(moduleItem)) continue;
        const sortIndex =
          normalizeSortIndex(moduleItem.sortIndex) ??
          normalizeSortIndex(moduleItem.sort_index);
        const extracted: TweetEntity[] = [];
        extractTweetFromEntryContent(
          isRecord(moduleItem.item) ? moduleItem.item : moduleItem,
          fetchedAt,
          extracted,
        );
        extracted.forEach((tweet) => pushUnique(tweet, sortIndex));
      }
    }
  }

  if (results.length === 0) {
    collectTweetsRecursiveFallback(json, fetchedAt, pushUnique);
  }

  return results;
}

/**
 * 単体の Tweet GraphQL オブジェクト（または TweetResultByRestId / TweetDetail レスポンス）から
 * 指定 tweetId（省略時は最初に見つかった Tweet）の TweetEntity を抽出する。
 */
export function parseTweetFromRawGraphQL(
  raw: unknown,
  targetTweetId?: string,
  fetchedAt = Date.now(),
): TweetEntity | null {
  const direct = parseSingleTweetResult(raw, fetchedAt);
  if (direct && (!targetTweetId || direct.id === targetTweetId)) {
    return direct;
  }

  if (isRecord(raw)) {
    const data = isRecord(raw.data) ? raw.data : raw;
    const tweetResultContainer =
      data.tweetResult ??
      data.tweet_result ??
      data.tweet_results ??
      data.post_results;
    if (tweetResultContainer) {
      const fromContainer = parseSingleTweetResult(
        tweetResultContainer,
        fetchedAt,
      );
      if (
        fromContainer &&
        (!targetTweetId || fromContainer.id === targetTweetId)
      ) {
        return fromContainer;
      }
    }
  }

  const entries = parseBookmarksEntries(raw, fetchedAt);
  if (targetTweetId) {
    const exact = entries.find((e) => e.tweet.id === targetTweetId);
    if (exact) return exact.tweet;
  }
  return entries[0]?.tweet ?? null;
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
