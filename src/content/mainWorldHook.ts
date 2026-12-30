// MAIN World スクリプト: chrome.* API は一切使用不可（自己完結・export禁止）

const MAIN_WORLD_SOURCE = 'markvault-x-main';
const ISOLATED_WORLD_SOURCE = 'markvault-x-isolated';

interface MainWorldWindow extends Window {
  __MARKVAULT_X_HOOKED__?: boolean;
  __INITIAL_STATE__?: unknown;
}

const win = window as MainWorldWindow;
let bridgeReady = false;
const bufferedGraphqlResponses: Array<{
  url: string;
  data: unknown;
  hasCursorInBody: boolean;
}> = [];

function postToIsolated(type: string, payload: unknown): void {
  try {
    window.postMessage(
      {
        source: MAIN_WORLD_SOURCE,
        type,
        payload,
      },
      '*',
    );
  } catch {
    // postMessage serialisation failures must never break X's page scripts
  }
}

function enqueueOrPostGraphql(
  url: string,
  data: unknown,
  hasCursorInBody: boolean,
): void {
  if (!bridgeReady) {
    if (bufferedGraphqlResponses.length >= 30) {
      bufferedGraphqlResponses.shift();
    }
    bufferedGraphqlResponses.push({ url, data, hasCursorInBody });
    return;
  }
  postToIsolated('GRAPHQL_RESPONSE', { url, data, hasCursorInBody });
}

const X_WEB_BEARER_TOKEN =
  'Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';
const DEFAULT_DELETE_BOOKMARK_QID = 'Wlmlj2-xzyS1GN3a6cj-mQ';
let capturedDeleteBookmarkQid: string | null = null;
const capturedOperationQids = new Map<string, string>();
const scannedScriptUrls = new Set<string>();

// 閲覧中に通過した GraphQL / SSR レスポンスから抽出した生 Tweet オブジェクトの軽量 LRU キャッシュ
const MAX_CACHED_RAW_TWEETS = 800;
const cachedRawTweetsById = new Map<string, unknown>();

function scoreRawTweetRichness(obj: Record<string, unknown>): number {
  let score = 0;
  const legacy =
    obj.legacy && typeof obj.legacy === 'object'
      ? (obj.legacy as Record<string, unknown>)
      : null;
  const details =
    obj.details && typeof obj.details === 'object'
      ? (obj.details as Record<string, unknown>)
      : null;
  if (obj.core && typeof obj.core === 'object') score += 2;
  if (legacy) score += 2;
  if (details) score += 2;
  if (obj.note_tweet && typeof obj.note_tweet === 'object') score += 3;
  if (Array.isArray(obj.media_entities2) && obj.media_entities2.length > 0) {
    score += 4;
  }
  const ext =
    legacy?.extended_entities && typeof legacy.extended_entities === 'object'
      ? (legacy.extended_entities as Record<string, unknown>)
      : null;
  if (Array.isArray(ext?.media) && ext.media.length > 0) {
    score += 4;
    for (const m of ext.media) {
      if (m && typeof m === 'object' && (m as Record<string, unknown>).video_info) {
        score += 3;
      }
    }
  }
  if (obj.quoted_status_result || obj.quoted_tweet_results) score += 2;
  return score;
}

function cacheRawTweetObject(id: string, tweetObj: Record<string, unknown>): void {
  if (!id || !/^\d{5,24}$/.test(id)) return;
  const existing = cachedRawTweetsById.get(id);
  if (existing && typeof existing === 'object') {
    const prevScore = scoreRawTweetRichness(existing as Record<string, unknown>);
    const nextScore = scoreRawTweetRichness(tweetObj);
    if (prevScore > nextScore) {
      // 既存のほうがリッチなら位置だけ最新化
      cachedRawTweetsById.delete(id);
      cachedRawTweetsById.set(id, existing);
      return;
    }
  }
  cachedRawTweetsById.delete(id);
  cachedRawTweetsById.set(id, tweetObj);
  if (cachedRawTweetsById.size > MAX_CACHED_RAW_TWEETS) {
    const oldestKey = cachedRawTweetsById.keys().next().value;
    if (oldestKey !== undefined) {
      cachedRawTweetsById.delete(oldestKey);
    }
  }
}

function harvestTweetsFromPayload(root: unknown): void {
  if (!root || typeof root !== 'object') return;
  const visited = new WeakSet<object>();
  let inspectedNodes = 0;
  const MAX_NODES = 12000;

  const walk = (node: unknown, depth: number): void => {
    if (
      depth > 18 ||
      inspectedNodes > MAX_NODES ||
      !node ||
      typeof node !== 'object'
    ) {
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);
    inspectedNodes += 1;

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        walk(node[i], depth + 1);
      }
      return;
    }

    const rec = node as Record<string, unknown>;
    const typename = typeof rec.__typename === 'string' ? rec.__typename : '';
    if (typename === 'TweetWithVisibilityResults' && rec.tweet && typeof rec.tweet === 'object') {
      walk(rec.tweet, depth + 1);
      return;
    }

    const restId =
      typeof rec.rest_id === 'string'
        ? rec.rest_id
        : typeof rec.rest_id === 'number' && Number.isFinite(rec.rest_id)
          ? String(rec.rest_id)
          : '';
    const hasTweetShape = Boolean(
      restId &&
        (rec.legacy || rec.details || rec.note_tweet || Array.isArray(rec.media_entities2)) &&
        (rec.core || rec.user_results || rec.author_results),
    );
    if (hasTweetShape) {
      cacheRawTweetObject(restId, rec);
    }

    for (const key in rec) {
      if (!Object.prototype.hasOwnProperty.call(rec, key)) continue;
      // ユーザープロフィールや巨大メタ情報の不要な探索を省く
      if (
        key === 'core' ||
        key === 'card' ||
        key === 'unified_card' ||
        key === 'clientEventInfo' ||
        key === 'feedbackInfo' ||
        key === 'edit_control' ||
        key === 'views'
      ) {
        continue;
      }
      const child = rec[key];
      if (child && typeof child === 'object') {
        walk(child, depth + 1);
      }
    }
  };

  try {
    walk(root, 0);
  } catch {
    // harvesting must never break page execution
  }
}

function isBareGraphQLUrl(url: string): boolean {
  if (!url) return false;
  return /\/graphql\/?(?:\?|$)/i.test(url);
}

function isAccountListUrl(url: string): boolean {
  return Boolean(url && /\/1\.1\/account\/multi\/list\.json(?:\?|$)/i.test(url));
}

function isTweetBearingGraphQLUrl(url: string): boolean {
  if (!url || !url.includes('/graphql')) return false;
  if (/(?:CreateBookmark|DeleteBookmark|BookmarkTweet|FavoriteTweet|CreateRetweet)\b/i.test(url)) {
    return false;
  }
  return true;
}

function isTargetGraphQLUrl(url: string): boolean {
  if (!url) return false;
  if (isAccountListUrl(url)) return true;
  if (!url.includes('/graphql')) return false;
  if (/(?:CreateBookmark|DeleteBookmark|BookmarkTweet)\b/i.test(url)) {
    return false;
  }
  if (isBareGraphQLUrl(url)) return true;
  return /(?:Bookmark|HistoryBookmarks|\/Viewer\b|earlyActiveUserRequestQuery)/i.test(
    url,
  );
}

function hasBookmarkTimelineInJson(json: unknown): boolean {
  if (!json || typeof json !== 'object') return false;
  const root = json as Record<string, unknown>;
  const data =
    root.data && typeof root.data === 'object'
      ? (root.data as Record<string, unknown>)
      : root;
  const viewer =
    data.viewer && typeof data.viewer === 'object'
      ? (data.viewer as Record<string, unknown>)
      : data.viewer_v2 && typeof data.viewer_v2 === 'object'
        ? (data.viewer_v2 as Record<string, unknown>)
        : null;
  return Boolean(
    data.bookmark_timeline_v2 ||
      data.bookmark_timeline ||
      data.bookmark_collection_timeline ||
      data.bookmark_search_timeline ||
      viewer?.bookmark_timeline_v2 ||
      viewer?.bookmark_timeline ||
      viewer?.bookmark_collection_timeline,
  );
}

function hasViewerAccountInJson(json: unknown): boolean {
  if (!json || typeof json !== 'object') return false;
  const root = json as Record<string, unknown>;
  const data =
    root.data && typeof root.data === 'object'
      ? (root.data as Record<string, unknown>)
      : root;
  const viewer =
    data.viewer && typeof data.viewer === 'object'
      ? (data.viewer as Record<string, unknown>)
      : data.viewer_v2 && typeof data.viewer_v2 === 'object'
        ? (data.viewer_v2 as Record<string, unknown>)
        : null;
  return Boolean(viewer && (viewer.user_results || viewer.user_result));
}

function isCreateBookmarkUrl(url: string): boolean {
  return Boolean(
    url &&
      /\/graphql\/[^/]+\/(?:CreateBookmark|BookmarkTweet|BookmarkCreate|AddBookmark|createBookmark|addBookmark)[A-Za-z0-9_]*(?:\?|$)/i.test(
        url,
      ),
  );
}

function isDeleteBookmarkUrl(url: string): boolean {
  return Boolean(
    url &&
      /\/graphql\/[^/]+\/(?:DeleteBookmark|BookmarkDelete|RemoveBookmark|Unbookmark|deleteBookmark|removeBookmark|unbookmark)[A-Za-z0-9_]*(?:\?|$)/i.test(
        url,
      ),
  );
}

function bodyToText(body: unknown): string {
  if (typeof body === 'string') return body;
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
    return body.toString();
  }
  if (body instanceof ArrayBuffer) {
    try {
      return new TextDecoder('utf-8').decode(body);
    } catch {
      return '';
    }
  }
  if (ArrayBuffer.isView(body)) {
    try {
      return new TextDecoder('utf-8').decode(body);
    } catch {
      return '';
    }
  }
  return '';
}

function detectBookmarkMutationKind(
  url: string,
  bodyText?: string,
): 'create' | 'delete' | null {
  if (isCreateBookmarkUrl(url)) return 'create';
  if (isDeleteBookmarkUrl(url)) return 'delete';
  if (isBareGraphQLUrl(url) && bodyText) {
    if (
      /["']operationName["']\s*:\s*["'](?:CreateBookmark|BookmarkTweet|BookmarkCreate|AddBookmark|createBookmark|addBookmark)[A-Za-z0-9_]*["']/i.test(
        bodyText,
      )
    ) {
      return 'create';
    }
    if (
      /["']operationName["']\s*:\s*["'](?:DeleteBookmark|BookmarkDelete|RemoveBookmark|Unbookmark|deleteBookmark|removeBookmark|unbookmark)[A-Za-z0-9_]*["']/i.test(
        bodyText,
      )
    ) {
      return 'delete';
    }
  }
  return null;
}

function extractTweetIdFromBody(body: unknown): string | null {
  const text = bodyToText(body);
  if (!text) return null;

  try {
    const parsed = JSON.parse(text) as {
      variables?: Record<string, unknown>;
    };
    const vars = parsed?.variables;
    const tid =
      vars?.tweet_id ??
      vars?.tweetId ??
      vars?.post_id ??
      vars?.postId ??
      vars?.rest_id ??
      vars?.restId;
    if (typeof tid === 'string' && tid.trim().length > 0) return tid.trim();
    if (typeof tid === 'number' && Number.isFinite(tid)) return String(tid);
  } catch {
    // ignore JSON parse errors
  }
  const match = text.match(
    /["'](?:tweet_id|tweetId|post_id|postId|rest_id|restId)["']\s*:\s*["']?(\d+)["']?/,
  );
  return match?.[1] ?? null;
}

function captureOperationQueryIdFromUrl(url: string): void {
  if (!url) return;
  const match = url.match(/\/graphql\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_]+)(?:\?|$)/);
  if (!match?.[1] || !match?.[2]) return;
  const [, qid, opName] = match;
  if (
    opName === 'DeleteBookmark' ||
    opName === 'TweetResultByRestId' ||
    opName === 'TweetDetail' ||
    opName === 'Bookmarks'
  ) {
    capturedOperationQids.set(opName, qid);
  }
  if (opName === 'DeleteBookmark') {
    capturedDeleteBookmarkQid = qid;
    postToIsolated('DELETE_BOOKMARK_QID_CAPTURED', {
      queryId: capturedDeleteBookmarkQid,
    });
  }
}

function readCt0Cookie(): string | null {
  try {
    const match = document.cookie.match(/(?:^|;\s*)ct0=([^;]+)/);
    return match?.[1] ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

function readTwidCookieUserId(): string | null {
  try {
    const match = document.cookie.match(/(?:^|;\s*)twid=([^;]+)/);
    if (!match) return null;
    const decoded = decodeURIComponent(match[1]);
    const idMatch = decoded.match(/u=(\d+)/);
    return idMatch ? idMatch[1] : null;
  } catch {
    return null;
  }
}

function extractAccountHintFromInitialState(initialState: unknown): {
  id: string;
  handle: string;
  name: string;
  avatarUrl: string;
  lastSyncedAt: number;
} | null {
  if (!initialState || typeof initialState !== 'object') return null;
  const state = initialState as Record<string, unknown>;
  const session =
    state.session && typeof state.session === 'object'
      ? (state.session as Record<string, unknown>)
      : null;
  const rawUserId = session?.user_id;
  const userId =
    typeof rawUserId === 'string'
      ? rawUserId
      : typeof rawUserId === 'number' && Number.isFinite(rawUserId)
        ? String(rawUserId)
        : '';
  if (!userId) return null;

  const entities =
    state.entities && typeof state.entities === 'object'
      ? (state.entities as Record<string, unknown>)
      : null;
  const users =
    entities?.users && typeof entities.users === 'object'
      ? (entities.users as Record<string, unknown>)
      : null;
  const userEntities =
    users?.entities && typeof users.entities === 'object'
      ? (users.entities as Record<string, unknown>)
      : null;
  const rawUser =
    userEntities &&
    userEntities[userId] &&
    typeof userEntities[userId] === 'object'
      ? (userEntities[userId] as Record<string, unknown>)
      : null;

  const handle =
    rawUser && typeof rawUser.screen_name === 'string'
      ? rawUser.screen_name
      : '';
  const name =
    rawUser && typeof rawUser.name === 'string'
      ? rawUser.name
      : handle || `User ${userId}`;
  const avatarUrl =
    rawUser && typeof rawUser.profile_image_url_https === 'string'
      ? rawUser.profile_image_url_https
      : '';

  return {
    id: userId,
    handle,
    name,
    avatarUrl,
    lastSyncedAt: Date.now(),
  };
}

let cachedMultiListAccountHint: {
  id: string;
  handle: string;
  name: string;
  avatarUrl: string;
  lastSyncedAt: number;
} | null = null;

function emitAccountFromMultiList(json: unknown): void {
  if (!json || typeof json !== 'object') return;
  const users = (json as { users?: unknown }).users;
  if (!Array.isArray(users) || users.length === 0) return;
  const cookieUid = readTwidCookieUserId();
  const matched =
    users.find(
      (u) =>
        u &&
        typeof u === 'object' &&
        cookieUid &&
        String((u as Record<string, unknown>).user_id ?? '') === cookieUid,
    ) ??
    users.find(
      (u) =>
        u &&
        typeof u === 'object' &&
        (u as Record<string, unknown>).is_auth_valid === true,
    ) ??
    users[0];
  if (!matched || typeof matched !== 'object') return;
  const rec = matched as Record<string, unknown>;
  const id = String(rec.user_id ?? cookieUid ?? '').trim();
  const handle = typeof rec.screen_name === 'string' ? rec.screen_name : '';
  const name = typeof rec.name === 'string' ? rec.name : '';
  const avatarUrl =
    typeof rec.avatar_image_url === 'string' ? rec.avatar_image_url : '';
  if (!id && !handle) return;
  cachedMultiListAccountHint = {
    id: id || `handle:${handle}`,
    handle,
    name: name || handle || `User ${id}`,
    avatarUrl,
    lastSyncedAt: Date.now(),
  };
  if (bridgeReady) {
    postToIsolated('INITIAL_STATE_ACCOUNT', {
      accountHint: cachedMultiListAccountHint,
      cookieUserId: cookieUid,
    });
  }
}

function emitInitialAccountHint(): void {
  const cookieUserId = readTwidCookieUserId();
  const accountHint =
    cachedMultiListAccountHint ??
    extractAccountHintFromInitialState(win.__INITIAL_STATE__);
  if (accountHint || cookieUserId) {
    postToIsolated('INITIAL_STATE_ACCOUNT', {
      accountHint,
      cookieUserId,
    });
  }
}

function hasCursorInRequestBody(body: unknown): boolean {
  if (typeof body !== 'string' || body.length === 0) return false;
  try {
    const parsed = JSON.parse(body) as { variables?: { cursor?: unknown } };
    if (
      typeof parsed?.variables?.cursor === 'string' &&
      parsed.variables.cursor.trim().length > 0
    ) {
      return true;
    }
  } catch {
    // ignore JSON parse error and fallback to regex
  }
  return /(?:%22|")cursor(?:%22|")\s*:\s*(?:%22|")[^"%]+/i.test(body);
}

function flushOnBridgeReady(): void {
  postToIsolated('HOOK_READY', { url: location.href });
  emitInitialAccountHint();
  while (bufferedGraphqlResponses.length > 0) {
    const item = bufferedGraphqlResponses.shift();
    if (item) {
      postToIsolated('GRAPHQL_RESPONSE', item);
    }
  }
}

if (!win.__MARKVAULT_X_HOOKED__) {
  win.__MARKVAULT_X_HOOKED__ = true;

  // 1. window.fetch フック
  const originalFetch = window.fetch.bind(window);

  async function discoverDeleteBookmarkQueryIdFromScripts(): Promise<
    string | null
  > {
    try {
      const scripts = Array.from(
        document.querySelectorAll<HTMLScriptElement>('script[src]'),
      )
        .map((s) => s.src)
        .filter((src) => /\/responsive-web\/client-web(?:-legacy)?\/main\./i.test(src));

      for (const src of scripts.slice(0, 3)) {
        try {
          const res = await originalFetch(src, { credentials: 'omit' });
          if (!res.ok) continue;
          const text = await res.text();
          const m1 = text.match(
            /queryId\s*:\s*["']([A-Za-z0-9_-]{8,})["']\s*,\s*operationName\s*:\s*["']DeleteBookmark["']/,
          );
          if (m1?.[1]) return m1[1];
          const m2 = text.match(
            /operationName\s*:\s*["']DeleteBookmark["']\s*,\s*queryId\s*:\s*["']([A-Za-z0-9_-]{8,})["']/,
          );
          if (m2?.[1]) return m2[1];
        } catch {
          // ignore individual script fetch failures
        }
      }
    } catch {
      // ignore DOM query failures
    }
    return null;
  }

  async function executeDeleteBookmarksInMainWorld(req: {
    requestId: string;
    tweetIds: string[];
    expectedAccountId?: string;
    cachedQueryId?: string | null;
  }): Promise<void> {
    const tweetIds = Array.isArray(req.tweetIds) ? req.tweetIds : [];
    const ct0 = readCt0Cookie();
    if (!ct0) {
      postToIsolated('X_UNBOOKMARK_RESULT', {
        requestId: req.requestId,
        ok: false,
        succeededIds: [],
        failedIds: tweetIds,
        reason: 'missing_csrf',
        error: 'X のログインセッション（ct0トークン）を取得できませんでした',
      });
      return;
    }

    const loggedInUserId = readTwidCookieUserId();
    if (
      req.expectedAccountId &&
      /^\d+$/.test(req.expectedAccountId) &&
      loggedInUserId &&
      loggedInUserId !== req.expectedAccountId
    ) {
      postToIsolated('X_UNBOOKMARK_RESULT', {
        requestId: req.requestId,
        ok: false,
        succeededIds: [],
        failedIds: tweetIds,
        reason: 'account_mismatch',
        error:
          '現在 X でログイン中のアカウントが削除対象のアカウントと異なります',
      });
      return;
    }

    let queryId =
      capturedDeleteBookmarkQid ||
      (typeof req.cachedQueryId === 'string' && req.cachedQueryId.trim()
        ? req.cachedQueryId.trim()
        : null) ||
      (await discoverDeleteBookmarkQueryIdFromScripts()) ||
      DEFAULT_DELETE_BOOKMARK_QID;

    let discoveredRediscovery = false;
    const succeededIds: string[] = [];
    const failedIds: string[] = [];
    let lastError: string | undefined;

    for (let i = 0; i < tweetIds.length; i += 1) {
      const tweetId = tweetIds[i];
      if (i > 0) {
        await new Promise((r) => window.setTimeout(r, 300));
      }

      let done = false;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const res = await originalFetch(
            `https://x.com/i/api/graphql/${queryId}/DeleteBookmark`,
            {
              method: 'POST',
              credentials: 'include',
              headers: {
                authorization: X_WEB_BEARER_TOKEN,
                'x-csrf-token': ct0,
                'x-twitter-active-user': 'yes',
                'x-twitter-auth-type': 'OAuth2Session',
                'x-twitter-client-language': document.documentElement.lang || 'ja',
                'content-type': 'application/json',
              },
              body: JSON.stringify({
                variables: { tweet_id: tweetId },
                queryId,
              }),
            },
          );

          if (res.status === 404 && !discoveredRediscovery) {
            discoveredRediscovery = true;
            const freshQid = await discoverDeleteBookmarkQueryIdFromScripts();
            if (freshQid && freshQid !== queryId) {
              queryId = freshQid;
              capturedDeleteBookmarkQid = freshQid;
              continue;
            }
          }

          if (res.ok) {
            capturedDeleteBookmarkQid = queryId;
            succeededIds.push(tweetId);
            done = true;
            break;
          }

          lastError = `HTTP ${res.status}`;
          break;
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
          break;
        }
      }

      if (!done) {
        failedIds.push(tweetId);
      }
    }

    postToIsolated('X_UNBOOKMARK_RESULT', {
      requestId: req.requestId,
      ok: failedIds.length === 0,
      succeededIds,
      failedIds,
      discoveredQueryId: capturedDeleteBookmarkQid || queryId,
      reason: failedIds.length > 0 ? 'api_error' : undefined,
      error: lastError,
    });
  }

  const TWEET_DETAIL_FEATURES: Record<string, boolean> = {
    rweb_video_screen_enabled: false,
    payments_enabled: false,
    profile_label_improvements_pcf_label_in_post_enabled: true,
    rweb_tipjar_consumption_enabled: true,
    verified_phone_label_enabled: false,
    creator_subscriptions_tweet_preview_api_enabled: true,
    responsive_web_graphql_timeline_navigation_enabled: true,
    responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
    premium_content_api_read_enabled: false,
    communities_web_enable_tweet_community_results_fetch: true,
    c9s_tweet_anatomy_moderator_badge_enabled: true,
    responsive_web_grok_analyze_button_fetch_trends_enabled: false,
    responsive_web_grok_analyze_post_followups_enabled: false,
    responsive_web_jetfuel_frame: false,
    responsive_web_grok_share_attachment_enabled: true,
    articles_preview_enabled: true,
    responsive_web_edit_tweet_api_enabled: true,
    graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
    view_counts_everywhere_api_enabled: true,
    longform_notetweets_consumption_enabled: true,
    responsive_web_twitter_article_tweet_consumption_enabled: true,
    tweet_awards_web_tipping_enabled: false,
    responsive_web_grok_show_grok_translated_post: false,
    responsive_web_grok_analysis_button_from_backend: false,
    creator_subscriptions_quote_tweet_preview_enabled: false,
    freedom_of_speech_not_reach_fetch_enabled: true,
    standardized_nudges_misinfo: true,
    tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
    longform_notetweets_rich_text_read_enabled: true,
    longform_notetweets_inline_media_enabled: true,
    responsive_web_grok_image_annotation_enabled: true,
    responsive_web_enhance_cards_enabled: false,
  };

  const TWEET_DETAIL_FIELD_TOGGLES: Record<string, boolean> = {
    withArticleRichContentState: true,
    withArticlePlainText: false,
    withGrokAnalyze: false,
    withDisallowedReplyControls: false,
  };

  async function discoverOperationQueryIdsFromScripts(
    opNames: string[],
  ): Promise<void> {
    if (opNames.every((op) => capturedOperationQids.has(op))) return;
    try {
      const scripts = Array.from(
        document.querySelectorAll<HTMLScriptElement>('script[src]'),
      )
        .map((s) => s.src)
        .filter(
          (src) =>
            !scannedScriptUrls.has(src) &&
            (/\/responsive-web\/client-web(?:-legacy)?\/(?:main|api|shared|bundle)\./i.test(
              src,
            ) ||
              /\/assets\/.*\.js(?:\?|$)/i.test(src)),
        );

      for (const src of scripts.slice(0, 6)) {
        scannedScriptUrls.add(src);
        try {
          const res = await originalFetch(src, { credentials: 'omit' });
          if (!res.ok) continue;
          const text = await res.text();
          for (const opName of opNames) {
            if (capturedOperationQids.has(opName)) continue;
            const m1 = text.match(
              new RegExp(
                `queryId\\s*:\\s*["']([A-Za-z0-9_-]{8,})["']\\s*,\\s*operationName\\s*:\\s*["']${opName}["']`,
              ),
            );
            if (m1?.[1]) {
              capturedOperationQids.set(opName, m1[1]);
              continue;
            }
            const m2 = text.match(
              new RegExp(
                `operationName\\s*:\\s*["']${opName}["']\\s*,\\s*queryId\\s*:\\s*["']([A-Za-z0-9_-]{8,})["']`,
              ),
            );
            if (m2?.[1]) {
              capturedOperationQids.set(opName, m2[1]);
            }
          }
          if (opNames.every((op) => capturedOperationQids.has(op))) {
            break;
          }
        } catch {
          // ignore individual script fetch errors
        }
      }
    } catch {
      // ignore DOM query errors
    }
  }

  async function callGraphQLGet(
    opName: string,
    qid: string,
    variables: Record<string, unknown>,
  ): Promise<unknown | null> {
    const ct0 = readCt0Cookie();
    if (!ct0) return null;
    const params = new URLSearchParams({
      variables: JSON.stringify(variables),
      features: JSON.stringify(TWEET_DETAIL_FEATURES),
      fieldToggles: JSON.stringify(TWEET_DETAIL_FIELD_TOGGLES),
    });
    const res = await originalFetch(
      `https://x.com/i/api/graphql/${qid}/${opName}?${params.toString()}`,
      {
        method: 'GET',
        credentials: 'include',
        headers: {
          authorization: X_WEB_BEARER_TOKEN,
          'x-csrf-token': ct0,
          'x-twitter-active-user': 'yes',
          'x-twitter-auth-type': 'OAuth2Session',
          'x-twitter-client-language': document.documentElement.lang || 'ja',
        },
      },
    );
    if (!res.ok) return null;
    return res.json();
  }

  async function fetchTweetDetailInMainWorld(req: {
    requestId: string;
    tweetId: string;
    forceFetch?: boolean;
  }): Promise<void> {
    const tweetId = String(req.tweetId || '').trim();
    if (!tweetId) {
      postToIsolated('TWEET_DETAIL_RESULT', {
        requestId: req.requestId,
        tweetId,
        ok: false,
        rawTweet: null,
      });
      return;
    }

    if (!req.forceFetch && cachedRawTweetsById.has(tweetId)) {
      postToIsolated('TWEET_DETAIL_RESULT', {
        requestId: req.requestId,
        tweetId,
        ok: true,
        rawTweet: cachedRawTweetsById.get(tweetId) ?? null,
      });
      return;
    }

    const neededOps = ['TweetResultByRestId', 'TweetDetail', 'Bookmarks'];
    if (neededOps.some((op) => !capturedOperationQids.has(op))) {
      await discoverOperationQueryIdsFromScripts(neededOps);
    }

    const attempts: Array<{
      opName: string;
      variables: Record<string, unknown>;
    }> = [
      {
        opName: 'TweetResultByRestId',
        variables: {
          tweetId,
          withCommunity: false,
          includePromotedContent: false,
          withVoice: false,
        },
      },
      {
        opName: 'TweetDetail',
        variables: {
          focalTweetId: tweetId,
          with_rux_injections: false,
          rankingMode: 'Relevance',
          includePromotedContent: true,
          withCommunity: true,
          withQuickPromoteEligibilityTweetFields: true,
          withBirdwatchNotes: true,
          withVoice: true,
        },
      },
      {
        opName: 'Bookmarks',
        variables: {
          count: 10,
          includePromotedContent: false,
        },
      },
    ];

    let matchedRawTweet: unknown = null;
    let fallbackPayload: unknown = null;

    for (const attempt of attempts) {
      const qid = capturedOperationQids.get(attempt.opName);
      if (!qid) continue;
      try {
        const json = await callGraphQLGet(
          attempt.opName,
          qid,
          attempt.variables,
        );
        if (!json || typeof json !== 'object') continue;
        harvestTweetsFromPayload(json);
        const found = cachedRawTweetsById.get(tweetId);
        if (found) {
          matchedRawTweet = found;
          break;
        }
        if (!fallbackPayload) {
          fallbackPayload = json;
        }
      } catch {
        // try next fallback endpoint
      }
    }

    postToIsolated('TWEET_DETAIL_RESULT', {
      requestId: req.requestId,
      tweetId,
      ok: Boolean(matchedRawTweet || fallbackPayload),
      rawTweet: matchedRawTweet,
      rawPayload: matchedRawTweet ? null : fallbackPayload,
    });
  }

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window) return;
    const data = event.data as
      | {
          source?: string;
          type?: string;
          payload?: {
            requestId?: string;
            tweetId?: string;
            tweetIds?: string[];
            forceFetch?: boolean;
            expectedAccountId?: string;
            cachedQueryId?: string | null;
          };
        }
      | undefined;
    if (!data || data.source !== ISOLATED_WORLD_SOURCE) return;
    if (data.type === 'BRIDGE_READY') {
      bridgeReady = true;
      flushOnBridgeReady();
      return;
    }
    if (data.type === 'GET_CACHED_TWEET' && data.payload?.requestId) {
      const tid = String(data.payload.tweetId ?? '').trim();
      postToIsolated('CACHED_TWEET_RESULT', {
        requestId: data.payload.requestId,
        tweetId: tid,
        rawTweet: tid ? (cachedRawTweetsById.get(tid) ?? null) : null,
      });
      return;
    }
    if (data.type === 'FETCH_TWEET_DETAIL' && data.payload?.requestId) {
      void fetchTweetDetailInMainWorld({
        requestId: data.payload.requestId,
        tweetId: String(data.payload.tweetId ?? ''),
        forceFetch: Boolean(data.payload.forceFetch),
      });
      return;
    }
    if (data.type === 'RUN_X_UNBOOKMARK' && data.payload?.requestId) {
      void executeDeleteBookmarksInMainWorld({
        requestId: data.payload.requestId,
        tweetIds: data.payload.tweetIds ?? [],
        expectedAccountId: data.payload.expectedAccountId,
        cachedQueryId: data.payload.cachedQueryId,
      });
    }
  });

  window.fetch = (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    captureOperationQueryIdFromUrl(url);
    const initBodyText = bodyToText(init?.body);
    let mutationKind = detectBookmarkMutationKind(url, initBodyText);
    let createBookmarkTweetId =
      mutationKind === 'create' ? extractTweetIdFromBody(initBodyText) : null;
    let deleteBookmarkTweetId =
      mutationKind === 'delete' ? extractTweetIdFromBody(initBodyText) : null;
    let clonedReqForBody: Request | null = null;
    const mightBeBareMutation =
      isBareGraphQLUrl(url) && !mutationKind && !initBodyText;
    if (
      (mightBeBareMutation ||
        (mutationKind === 'create' && !createBookmarkTweetId) ||
        (mutationKind === 'delete' && !deleteBookmarkTweetId)) &&
      typeof Request !== 'undefined' &&
      input instanceof Request
    ) {
      try {
        clonedReqForBody = input.clone();
      } catch {
        clonedReqForBody = null;
      }
    }

    const isTarget = isTargetGraphQLUrl(url);
    const shouldHarvest = isTweetBearingGraphQLUrl(url);
    const hasCursorInBody = isTarget ? hasCursorInRequestBody(init?.body) : false;
    const promise = originalFetch(input, init);

    if (mutationKind || mightBeBareMutation) {
      promise
        .then(async (response) => {
          if (!response.ok) return;
          if (clonedReqForBody) {
            try {
              const reqText = await clonedReqForBody.text();
              if (!mutationKind) {
                mutationKind = detectBookmarkMutationKind(url, reqText);
              }
              if (mutationKind === 'create' && !createBookmarkTweetId) {
                createBookmarkTweetId = extractTweetIdFromBody(reqText);
              }
              if (mutationKind === 'delete' && !deleteBookmarkTweetId) {
                deleteBookmarkTweetId = extractTweetIdFromBody(reqText);
              }
            } catch {
              // ignore request body read failure
            }
          }
          if (mutationKind === 'create' && createBookmarkTweetId) {
            postToIsolated('BOOKMARK_CREATED', {
              tweetId: createBookmarkTweetId,
              rawTweet: cachedRawTweetsById.get(createBookmarkTweetId) ?? null,
            });
          }
          if (mutationKind === 'delete' && deleteBookmarkTweetId) {
            postToIsolated('BOOKMARK_REMOVED', {
              tweetId: deleteBookmarkTweetId,
            });
          }
        })
        .catch(() => {
          // ignore fetch errors
        });
    }

    const forwardGraphqlIfRelevant = (
      targetUrl: string,
      json: unknown,
      cursorInBody: boolean,
    ): void => {
      if (isAccountListUrl(targetUrl)) {
        emitAccountFromMultiList(json);
        return;
      }
      if (isBareGraphQLUrl(targetUrl)) {
        if (
          !hasBookmarkTimelineInJson(json) &&
          !hasViewerAccountInJson(json)
        ) {
          return;
        }
      }
      enqueueOrPostGraphql(targetUrl, json, cursorInBody);
    };

    if (isTarget || shouldHarvest) {
      promise
        .then((response) => {
          try {
            response
              .clone()
              .json()
              .then((json: unknown) => {
                if (shouldHarvest) {
                  harvestTweetsFromPayload(json);
                }
                if (isTarget) {
                  forwardGraphqlIfRelevant(url, json, hasCursorInBody);
                }
              })
              .catch(() => {
                // ignore non-JSON responses
              });
          } catch {
            // ignore clone failures
          }
        })
        .catch(() => {
          // ignore fetch failures
        });
    }

    return promise;
  };

  // 2. XMLHttpRequest フック
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  const xhrUrlMap = new WeakMap<XMLHttpRequest, string>();
  const xhrCursorMap = new WeakMap<XMLHttpRequest, boolean>();

  XMLHttpRequest.prototype.open = function (
    _method: string,
    url: string | URL,
  ): void {
    const urlStr = typeof url === 'string' ? url : url.toString();
    xhrUrlMap.set(this, urlStr);
    originalOpen.apply(
      this,
      arguments as unknown as Parameters<typeof XMLHttpRequest.prototype.open>,
    );
  };

  XMLHttpRequest.prototype.send = function (
    body?: Document | XMLHttpRequestBodyInit | null,
  ): void {
    const url = xhrUrlMap.get(this) ?? '';
    captureOperationQueryIdFromUrl(url);
    const bodyText = bodyToText(body);
    const mutationKind = detectBookmarkMutationKind(url, bodyText);
    const createBookmarkTweetId =
      mutationKind === 'create' ? extractTweetIdFromBody(bodyText) : null;
    const deleteBookmarkTweetId =
      mutationKind === 'delete' ? extractTweetIdFromBody(bodyText) : null;
    if (createBookmarkTweetId || deleteBookmarkTweetId) {
      this.addEventListener('load', () => {
        if (this.status >= 200 && this.status < 300) {
          if (createBookmarkTweetId) {
            postToIsolated('BOOKMARK_CREATED', {
              tweetId: createBookmarkTweetId,
              rawTweet: cachedRawTweetsById.get(createBookmarkTweetId) ?? null,
            });
          }
          if (deleteBookmarkTweetId) {
            postToIsolated('BOOKMARK_REMOVED', {
              tweetId: deleteBookmarkTweetId,
            });
          }
        }
      });
    }
    const isTarget = isTargetGraphQLUrl(url);
    const shouldHarvest = isTweetBearingGraphQLUrl(url);
    if (isTarget || shouldHarvest) {
      if (isTarget) {
        xhrCursorMap.set(this, hasCursorInRequestBody(body));
      }
      this.addEventListener('load', () => {
        try {
          let parsed: unknown = null;
          if (this.responseType === 'json') {
            parsed = this.response;
          } else if (
            this.responseType === 'arraybuffer' &&
            this.response instanceof ArrayBuffer
          ) {
            const text = new TextDecoder('utf-8').decode(this.response);
            if (text.length > 0) {
              parsed = JSON.parse(text);
            }
          } else if (
            (this.responseType === '' || this.responseType === 'text') &&
            typeof this.responseText === 'string' &&
            this.responseText.length > 0
          ) {
            parsed = JSON.parse(this.responseText);
          }
          if (parsed != null) {
            if (shouldHarvest) {
              harvestTweetsFromPayload(parsed);
            }
            if (isTarget) {
              if (isAccountListUrl(url)) {
                emitAccountFromMultiList(parsed);
              } else if (
                !isBareGraphQLUrl(url) ||
                hasBookmarkTimelineInJson(parsed) ||
                hasViewerAccountInJson(parsed)
              ) {
                enqueueOrPostGraphql(
                  url,
                  parsed,
                  Boolean(xhrCursorMap.get(this)),
                );
              }
            }
          }
        } catch {
          // ignore parse errors
        }
      });
    }
    originalSend.call(this, body);
  };

  // 3. 新版 X (x-web / TanStack Start + Relay) のストリーミング SSR ($R.tsr) フック
  const seenSsrObjects = new WeakSet<object>();
  const wrappedStreamNodes = new WeakSet<object>();
  const seenSsrPayloadKeys = new Set<string>();

  function isOnBookmarksRoute(): boolean {
    const path = (location.pathname || '').trim().toLowerCase();
    return (
      path === '/i/bookmarks' ||
      path.startsWith('/i/bookmarks/') ||
      path === '/i/history' ||
      path === '/i/history/'
    );
  }

  function dispatchParsedSsrJson(parsed: unknown, rawHint?: string): void {
    if (!parsed || typeof parsed !== 'object') return;
    harvestTweetsFromPayload(parsed);
    if (hasViewerAccountInJson(parsed)) {
      enqueueOrPostGraphql('ssr://viewer', parsed, false);
    }
    if (hasBookmarkTimelineInJson(parsed)) {
      enqueueOrPostGraphql('ssr://bookmarks', parsed, false);
      return;
    }
    if (
      isOnBookmarksRoute() &&
      rawHint &&
      /bookmark/i.test(rawHint) &&
      rawHint.includes('tweet_results')
    ) {
      enqueueOrPostGraphql('ssr://bookmarks', parsed, false);
    }
  }

  function inspectSsrPayloadString(raw: string): void {
    if (raw.length < 20) return;
    const looksRelevant =
      raw.includes('bookmark_timeline') ||
      raw.includes('bookmark_collection') ||
      raw.includes('viewer_v2') ||
      raw.includes('"viewer"') ||
      raw.includes('tweet_results') ||
      raw.includes('media_entities2');
    if (!looksRelevant) return;
    const dedupeKey = `${raw.length}:${raw.slice(0, 120)}:${raw.slice(-60)}`;
    if (seenSsrPayloadKeys.has(dedupeKey)) return;
    seenSsrPayloadKeys.add(dedupeKey);
    if (seenSsrPayloadKeys.size > 200) {
      seenSsrPayloadKeys.clear();
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      dispatchParsedSsrJson(parsed, raw);
    } catch {
      // ignore non-JSON strings
    }
  }

  function inspectSsrValue(value: unknown, depth = 0): void {
    if (depth > 3 || value == null) return;
    if (typeof value === 'string') {
      inspectSsrPayloadString(value);
      return;
    }
    if (typeof value !== 'object') return;
    if (seenSsrObjects.has(value)) return;
    seenSsrObjects.add(value);

    const rec = value as Record<string, unknown>;
    if (typeof rec.next === 'function' && !wrappedStreamNodes.has(value)) {
      wrappedStreamNodes.add(value);
      const origNext = rec.next as (...args: unknown[]) => unknown;
      try {
        rec.next = function (...args: unknown[]) {
          if (args.length > 0) {
            inspectSsrValue(args[0], 0);
          }
          return origNext.apply(this, args);
        };
      } catch {
        // ignore read-only next property
      }
    }

    if (typeof rec.value === 'string') {
      inspectSsrPayloadString(rec.value);
    } else if (rec.value && typeof rec.value === 'object') {
      inspectSsrValue(rec.value, depth + 1);
    }

    if (rec.result && typeof rec.result === 'object') {
      inspectSsrValue(rec.result, depth + 1);
    }

    if (rec.data && typeof rec.data === 'object') {
      dispatchParsedSsrJson(rec);
    }
  }

  function installSsrTsrHook(): void {
    try {
      const globalObj = window as unknown as Record<string, unknown>;
      const root =
        globalObj.$R && typeof globalObj.$R === 'object'
          ? (globalObj.$R as Record<string, unknown>)
          : (globalObj.$R = {} as Record<string, unknown>);

      const wrappedProxies = new WeakSet<object>();
      const wrapTsrArray = (arr: unknown): unknown => {
        if (!arr || typeof arr !== 'object') return arr;
        if (wrappedProxies.has(arr)) return arr;
        if (Array.isArray(arr)) {
          for (let i = 0; i < arr.length; i += 1) {
            inspectSsrValue(arr[i], 0);
          }
        }
        const proxy = new Proxy(arr as Record<PropertyKey, unknown>, {
          set(target, prop, value, receiver) {
            inspectSsrValue(value, 0);
            return Reflect.set(target, prop, value, receiver);
          },
        });
        wrappedProxies.add(proxy);
        return proxy;
      };

      const prevDesc = Object.getOwnPropertyDescriptor(root, 'tsr');
      let currentTsr: unknown =
        prevDesc && typeof prevDesc.get === 'function'
          ? prevDesc.get.call(root)
          : root.tsr;
      if (currentTsr !== undefined) {
        currentTsr = wrapTsrArray(currentTsr);
      }

      Object.defineProperty(root, 'tsr', {
        configurable: true,
        enumerable: true,
        get() {
          if (prevDesc && typeof prevDesc.get === 'function') {
            const val = prevDesc.get.call(root);
            return val === undefined ? currentTsr : wrapTsrArray(val);
          }
          return currentTsr;
        },
        set(value: unknown) {
          const wrapped = wrapTsrArray(value);
          currentTsr = wrapped;
          if (prevDesc && typeof prevDesc.set === 'function') {
            prevDesc.set.call(root, wrapped);
          }
        },
      });
    } catch {
      // SSR hook failure must never break X's page scripts
    }
  }

  installSsrTsrHook();

  // 4. HOOK_READY & __INITIAL_STATE__ / Cookie からのログインアカウント通知
  postToIsolated('HOOK_READY', { url: location.href });
  emitInitialAccountHint();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', emitInitialAccountHint, {
      once: true,
    });
  }
  window.addEventListener('load', emitInitialAccountHint, { once: true });
}
