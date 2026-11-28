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

function isTargetGraphQLUrl(url: string): boolean {
  if (!url || !url.includes('/graphql/')) return false;
  if (/(?:CreateBookmark|DeleteBookmark)\b/i.test(url)) return false;
  return /(?:Bookmark|\/Viewer\b)/i.test(url);
}

function isCreateBookmarkUrl(url: string): boolean {
  return Boolean(
    url &&
      /\/graphql\/[^/]+\/(?:CreateBookmark|BookmarkTweet)(?:\?|$)/i.test(url),
  );
}

function isDeleteBookmarkUrl(url: string): boolean {
  return Boolean(url && /\/graphql\/[^/]+\/DeleteBookmark(?:\?|$)/i.test(url));
}

function extractTweetIdFromBody(body: unknown): string | null {
  let text = '';
  if (typeof body === 'string') {
    text = body;
  } else if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
    text = body.toString();
  } else if (body instanceof ArrayBuffer) {
    try {
      text = new TextDecoder('utf-8').decode(body);
    } catch {
      return null;
    }
  } else if (ArrayBuffer.isView(body)) {
    try {
      text = new TextDecoder('utf-8').decode(body);
    } catch {
      return null;
    }
  }
  if (!text) return null;

  try {
    const parsed = JSON.parse(text) as { variables?: { tweet_id?: unknown } };
    const tid = parsed?.variables?.tweet_id;
    if (typeof tid === 'string' && tid.trim().length > 0) return tid.trim();
    if (typeof tid === 'number' && Number.isFinite(tid)) return String(tid);
  } catch {
    // ignore JSON parse errors
  }
  const match = text.match(/["']tweet_id["']\s*:\s*["'](\d+)["']/);
  return match?.[1] ?? null;
}

function captureDeleteBookmarkQueryIdFromUrl(url: string): void {
  if (!url) return;
  const match = url.match(/\/graphql\/([A-Za-z0-9_-]+)\/DeleteBookmark(?:\?|$)/);
  if (match?.[1]) {
    capturedDeleteBookmarkQid = match[1];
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

function emitInitialAccountHint(): void {
  const cookieUserId = readTwidCookieUserId();
  const accountHint = extractAccountHintFromInitialState(win.__INITIAL_STATE__);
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

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window) return;
    const data = event.data as
      | {
          source?: string;
          type?: string;
          payload?: {
            requestId?: string;
            tweetIds?: string[];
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
    captureDeleteBookmarkQueryIdFromUrl(url);
    const isCreate = isCreateBookmarkUrl(url);
    const isDelete = isDeleteBookmarkUrl(url);
    let createBookmarkTweetId = isCreate
      ? extractTweetIdFromBody(init?.body)
      : null;
    let deleteBookmarkTweetId = isDelete
      ? extractTweetIdFromBody(init?.body)
      : null;
    let clonedReqForBody: Request | null = null;
    if (
      ((isCreate && !createBookmarkTweetId) ||
        (isDelete && !deleteBookmarkTweetId)) &&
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
    const hasCursorInBody = isTarget ? hasCursorInRequestBody(init?.body) : false;
    const promise = originalFetch(input, init);

    if (isCreate || isDelete) {
      promise
        .then(async (response) => {
          if (!response.ok) return;
          if (clonedReqForBody) {
            try {
              const reqText = await clonedReqForBody.text();
              if (isCreate && !createBookmarkTweetId) {
                createBookmarkTweetId = extractTweetIdFromBody(reqText);
              }
              if (isDelete && !deleteBookmarkTweetId) {
                deleteBookmarkTweetId = extractTweetIdFromBody(reqText);
              }
            } catch {
              // ignore request body read failure
            }
          }
          if (isCreate && createBookmarkTweetId) {
            postToIsolated('BOOKMARK_CREATED', {
              tweetId: createBookmarkTweetId,
            });
          }
          if (isDelete && deleteBookmarkTweetId) {
            postToIsolated('BOOKMARK_REMOVED', {
              tweetId: deleteBookmarkTweetId,
            });
          }
        })
        .catch(() => {
          // ignore fetch errors
        });
    }

    if (isTarget) {
      promise
        .then((response) => {
          try {
            response
              .clone()
              .json()
              .then((json: unknown) => {
                enqueueOrPostGraphql(url, json, hasCursorInBody);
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
    captureDeleteBookmarkQueryIdFromUrl(url);
    const createBookmarkTweetId = isCreateBookmarkUrl(url)
      ? extractTweetIdFromBody(body)
      : null;
    const deleteBookmarkTweetId = isDeleteBookmarkUrl(url)
      ? extractTweetIdFromBody(body)
      : null;
    if (createBookmarkTweetId || deleteBookmarkTweetId) {
      this.addEventListener('load', () => {
        if (this.status >= 200 && this.status < 300) {
          if (createBookmarkTweetId) {
            postToIsolated('BOOKMARK_CREATED', {
              tweetId: createBookmarkTweetId,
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
    if (isTargetGraphQLUrl(url)) {
      xhrCursorMap.set(this, hasCursorInRequestBody(body));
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
            enqueueOrPostGraphql(url, parsed, Boolean(xhrCursorMap.get(this)));
          }
        } catch {
          // ignore parse errors
        }
      });
    }
    originalSend.call(this, body);
  };

  // 3. HOOK_READY & __INITIAL_STATE__ / Cookie からのログインアカウント通知
  postToIsolated('HOOK_READY', { url: location.href });
  emitInitialAccountHint();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', emitInitialAccountHint, {
      once: true,
    });
  }
  window.addEventListener('load', emitInitialAccountHint, { once: true });
}
