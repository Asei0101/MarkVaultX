import {
  extractAccountFromGraphQL,
  extractAccountFromInitialState,
  isBookmarksGraphQLUrl,
  isBookmarksPagePath,
  isPaginatedBookmarksUrl,
  isViewerGraphQLUrl,
  parseBookmarksEntries,
  toOriginalImageUrl,
  type ParsedBookmarkEntry,
} from './graphqlParser';
import {
  closeQuickOrganizerPopup,
  showQuickOrganizerPopup,
  showQuickRemovePrompt,
} from './quickOrganizerUi';
import type {
  Account,
  ExtensionMessage,
  QuickCheckBookmarkExistsResponse,
  QuickOrganizeStatePayload,
  QuickRemoveBookmarkResponse,
  SyncBookmarksResponse,
  TweetEntity,
  TweetMediaItem,
} from '../types';

const MAIN_WORLD_SOURCE = 'markvault-x-main';
const ISOLATED_WORLD_SOURCE = 'markvault-x-isolated';
const WIDGET_HOST_ID = 'markvault-x-floating-widget';
const FALLBACK_DEFAULT_ACCOUNT_ID = 'default_x_account';

type SyncWidgetStatus =
  | 'waiting_hook'
  | 'waiting_sync'
  | 'synced'
  | 'empty_parse'
  | 'sync_error';

let currentAccount: Account | null = null;
let lastKnownCookieUserId: string | null = null;
let pendingBatches: Array<{
  entries: ParsedBookmarkEntry[];
  isPaginated: boolean;
  anchorTweetId?: string;
}> = [];
let lastPageTailTweetId: string | null = null;
let lastSyncedCountForBadge = 0;
let contextInvalidated = false;
let hookReady = false;
let isFlushing = false;
let accountRetryTimer: number | null = null;
let accountRetryAttempts = 0;
let widgetStatus: SyncWidgetStatus = 'waiting_hook';
let widgetStatusDetail = 'MAIN フックの準備を待機しています';

// 自動スクロール全件同期状態（/i/bookmarks 上のみ有効）
let autoSyncRunning = false;
let autoSyncTimer: number | null = null;
let autoSyncIdleSteps = 0;
let autoSyncLastScrollHeight = 0;
let autoSyncLastBatchSerial = 0;
let autoSyncBatchSerial = 0;
let autoSyncAddedThisRun = 0;
let autoSyncStatusNote: string | null = null;

const pendingUnbookmarkRequests = new Map<
  string,
  (response: unknown) => void
>();

// 1. Cookie / DOM からのアカウント補助取得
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

function readAccountFromDomFallback(
  cookieUserId?: string | null,
): Account | null {
  const resolvedCookieId =
    cookieUserId || lastKnownCookieUserId || readTwidCookieUserId();
  if (resolvedCookieId) {
    lastKnownCookieUserId = resolvedCookieId;
  }

  const switcher = document.querySelector<HTMLElement>(
    '[data-testid="SideNav_AccountSwitcher_Button"]',
  );
  const profileLink = document.querySelector<HTMLAnchorElement>(
    'a[data-testid="AppTabBar_Profile_Link"]',
  );

  let handle = '';
  let name = '';
  let avatarUrl = '';

  if (switcher) {
    const text = switcher.innerText || '';
    const handleMatch = text.match(/@([A-Za-z0-9_]{1,30})/);
    if (handleMatch) {
      handle = handleMatch[1];
    }
    const lines = text
      .split('\n')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && !s.startsWith('@'));
    if (lines.length > 0) {
      name = lines[0];
    }
    const img = switcher.querySelector<HTMLImageElement>('img');
    if (img?.src) {
      avatarUrl = img.src;
    }
  }

  if (!handle && profileLink) {
    const hrefMatch = (profileLink.getAttribute('href') || '').match(
      /^\/([A-Za-z0-9_]{1,30})(?:\/|$)/,
    );
    if (
      hrefMatch &&
      ![
        'home',
        'explore',
        'notifications',
        'messages',
        'i',
        'settings',
      ].includes(hrefMatch[1].toLowerCase())
    ) {
      handle = hrefMatch[1];
    }
  }

  const id = resolvedCookieId || (handle ? `handle:${handle}` : '');
  if (!id) return null;

  return {
    id,
    handle,
    name: name || handle || `User ${id}`,
    avatarUrl,
    lastSyncedAt: Date.now(),
  };
}

function mergeAccountInfo(next: Account): Account {
  if (!currentAccount || currentAccount.id !== next.id) {
    currentAccount = next;
    return currentAccount;
  }
  currentAccount = {
    id: next.id,
    handle: next.handle || currentAccount.handle,
    name: next.name || currentAccount.name,
    avatarUrl: next.avatarUrl || currentAccount.avatarUrl,
    lastSyncedAt: Math.max(next.lastSyncedAt, currentAccount.lastSyncedAt),
  };
  return currentAccount;
}

async function sendRuntimeMessage<T = unknown>(
  message: ExtensionMessage,
): Promise<T | null> {
  if (!chrome.runtime?.id) {
    contextInvalidated = true;
    widgetStatus = 'sync_error';
    widgetStatusDetail =
      '拡張機能が更新されたため X ページの再読み込みが必要です';
    updateFloatingWidgetBadge();
    return null;
  }
  try {
    return (await chrome.runtime.sendMessage(message)) as T;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/context invalidated/i.test(msg)) {
      contextInvalidated = true;
      widgetStatus = 'sync_error';
      widgetStatusDetail =
        '拡張機能が更新されたため X ページの再読み込みが必要です';
      updateFloatingWidgetBadge();
    }
    console.warn('[MarkVault X] runtime message failed:', msg);
    return null;
  }
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function resolveFallbackAccountAndFlush(): Promise<void> {
  if (pendingBatches.length === 0) return;

  if (!currentAccount) {
    const domAccount = readAccountFromDomFallback(lastKnownCookieUserId);
    if (domAccount) {
      mergeAccountInfo(domAccount);
    }
  }

  if (!currentAccount) {
    const fallbackRes = await sendRuntimeMessage<{
      ok?: boolean;
      account?: Account | null;
    }>({ type: 'GET_FALLBACK_ACCOUNT' });
    if (fallbackRes?.ok && fallbackRes.account) {
      mergeAccountInfo(fallbackRes.account);
    }
  }

  if (!currentAccount) {
    console.warn(
      '[MarkVault X] アカウントIDを特定できなかったためデフォルトアカウントで保存します',
    );
    mergeAccountInfo({
      id: FALLBACK_DEFAULT_ACCOUNT_ID,
      handle: '',
      name: 'X Account',
      avatarUrl: '',
      lastSyncedAt: Date.now(),
    });
  }

  accountRetryAttempts = 0;
  await flushPendingTweets();
}

function scheduleAccountResolutionRetry(): void {
  if (accountRetryTimer !== null || pendingBatches.length === 0) return;
  accountRetryTimer = window.setTimeout(() => {
    accountRetryTimer = null;
    if (pendingBatches.length === 0) return;

    accountRetryAttempts += 1;
    if (!currentAccount) {
      const domAccount = readAccountFromDomFallback(lastKnownCookieUserId);
      if (domAccount) {
        mergeAccountInfo(domAccount);
      }
    }

    if (currentAccount) {
      accountRetryAttempts = 0;
      void flushPendingTweets();
      return;
    }

    if (accountRetryAttempts >= 2) {
      void resolveFallbackAccountAndFlush();
    } else {
      scheduleAccountResolutionRetry();
    }
  }, 500);
}

async function flushPendingTweets(): Promise<void> {
  if (isFlushing || !currentAccount || pendingBatches.length === 0) return;
  isFlushing = true;

  try {
    while (pendingBatches.length > 0 && currentAccount) {
      const batch = pendingBatches.shift()!;
      const tweets = batch.entries.map((entry) => entry.tweet);
      const sortIndexByTweetId: Record<string, string> = {};
      for (const entry of batch.entries) {
        if (entry.sortIndex) {
          sortIndexByTweetId[entry.tweet.id] = entry.sortIndex;
        }
      }

      let res: SyncBookmarksResponse | null = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        res = await sendRuntimeMessage<SyncBookmarksResponse>({
          type: 'SYNC_BOOKMARKS',
          account: currentAccount,
          tweets,
          sortIndexByTweetId,
          isPaginated: batch.isPaginated,
          anchorTweetId: batch.anchorTweetId,
          syncedAt: Date.now(),
        });
        if (res !== null || contextInvalidated) break;
        await waitMs(350);
      }

      if (res && res.ok) {
        lastSyncedCountForBadge = res.totalForAccount;
        autoSyncBatchSerial += 1;
        if (autoSyncRunning) {
          autoSyncAddedThisRun += res.addedCount;
        }
        widgetStatus = 'synced';
        widgetStatusDetail = `同期成功: 新規${res.addedCount}件 / 更新${res.updatedCount}件 (合計${res.totalForAccount}件)`;
        console.info('[MarkVault X]', widgetStatusDetail);
        updateFloatingWidgetBadge();
      } else {
        const errText =
          res && !res.ok
            ? res.error
            : contextInvalidated
              ? '拡張機能コンテキスト失効'
              : 'Service Worker と通信できませんでした';
        widgetStatus = 'sync_error';
        widgetStatusDetail = `同期失敗: ${errText}`;
        console.warn('[MarkVault X]', widgetStatusDetail);
        updateFloatingWidgetBadge();
      }
    }
  } finally {
    isFlushing = false;
    if (pendingBatches.length > 0 && currentAccount && !contextInvalidated) {
      void flushPendingTweets();
    }
  }
}

function sendBridgeReady(): void {
  window.postMessage(
    {
      source: ISOLATED_WORLD_SOURCE,
      type: 'BRIDGE_READY',
    },
    '*',
  );
}

async function resolveAccountForQuickAction(): Promise<Account> {
  if (currentAccount) return currentAccount;
  const domAccount = readAccountFromDomFallback(lastKnownCookieUserId);
  if (domAccount) {
    return mergeAccountInfo(domAccount);
  }
  const fallbackRes = await sendRuntimeMessage<{
    ok?: boolean;
    account?: Account | null;
  }>({ type: 'GET_FALLBACK_ACCOUNT' });
  if (fallbackRes?.ok && fallbackRes.account) {
    return mergeAccountInfo(fallbackRes.account);
  }
  return mergeAccountInfo({
    id: FALLBACK_DEFAULT_ACCOUNT_ID,
    handle: '',
    name: 'X Account',
    avatarUrl: '',
    lastSyncedAt: Date.now(),
  });
}

function extractDomTweetFallback(tweetId: string): TweetEntity {
  const articles = Array.from(
    document.querySelectorAll<HTMLElement>('article[data-testid="tweet"]'),
  );
  const statusRegex = new RegExp(`/status/${tweetId}(?:[/?#]|$)`);
  let matchedArticle: HTMLElement | null = null;
  let matchedHref = '';

  for (const article of articles) {
    const links = Array.from(
      article.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]'),
    );
    const hit = links.find((a) => statusRegex.test(a.getAttribute('href') || ''));
    if (hit) {
      matchedArticle = article;
      matchedHref = hit.getAttribute('href') || '';
      break;
    }
  }

  if (
    !matchedArticle &&
    articles.length > 0 &&
    new RegExp(`/status/${tweetId}(?:[/?#]|$)`).test(location.pathname)
  ) {
    matchedArticle = articles[0];
    matchedHref = location.pathname;
  }

  let handle = '';
  let name = '';
  let avatarUrl = '';
  let text = '';
  let createdAt = Date.now();
  const media: TweetMediaItem[] = [];

  if (matchedArticle) {
    const handleMatch = matchedHref.match(/^\/([A-Za-z0-9_]{1,30})\/status\//);
    if (handleMatch?.[1]) {
      handle = handleMatch[1];
    }

    const userNameEl = matchedArticle.querySelector<HTMLElement>(
      '[data-testid="User-Name"]',
    );
    if (userNameEl) {
      const userText = userNameEl.innerText || '';
      if (!handle) {
        const atMatch = userText.match(/@([A-Za-z0-9_]{1,30})/);
        if (atMatch?.[1]) handle = atMatch[1];
      }
      const firstLine = userText
        .split('\n')
        .map((s) => s.trim())
        .find((s) => s.length > 0 && !s.startsWith('@'));
      if (firstLine) name = firstLine;
    }

    const avatarImg = matchedArticle.querySelector<HTMLImageElement>(
      '[data-testid="Tweet-User-Avatar"] img',
    );
    if (avatarImg?.src) {
      avatarUrl = avatarImg.src;
    }

    const textEl = matchedArticle.querySelector<HTMLElement>(
      '[data-testid="tweetText"]',
    );
    if (textEl?.innerText) {
      text = textEl.innerText.trim();
    }

    const timeEl = matchedArticle.querySelector<HTMLTimeElement>('time[datetime]');
    const dt = timeEl?.getAttribute('datetime');
    if (dt) {
      const parsedDt = Date.parse(dt);
      if (Number.isFinite(parsedDt)) {
        createdAt = parsedDt;
      }
    }

    const photoImgs = Array.from(
      matchedArticle.querySelectorAll<HTMLImageElement>(
        '[data-testid="tweetPhoto"] img',
      ),
    );
    photoImgs.forEach((img) => {
      const src = img.src || '';
      if (!src) return;
      media.push({
        index: media.length,
        type: 'photo',
        url: toOriginalImageUrl(src),
        thumbnailUrl: src,
      });
    });

    const videoEls = Array.from(
      matchedArticle.querySelectorAll<HTMLVideoElement>('video[poster]'),
    );
    videoEls.forEach((video) => {
      const poster = video.poster || '';
      if (!poster) return;
      if (media.some((m) => m.thumbnailUrl === poster)) return;
      media.push({
        index: media.length,
        type: 'video',
        url: poster,
        thumbnailUrl: poster,
      });
    });
  }

  const authorHandle = handle || 'unknown';
  const url =
    handle && matchedHref
      ? `https://x.com/${handle}/status/${tweetId}`
      : `https://x.com/i/web/status/${tweetId}`;

  return {
    id: tweetId,
    url,
    author: {
      id: handle ? `handle:${handle}` : `tweet:${tweetId}`,
      name: name || (handle ? `@${handle}` : 'X Post'),
      handle: authorHandle,
      avatarUrl,
    },
    text,
    media,
    hasMedia: media.length > 0,
    hasThread: false,
    createdAt,
    fetchedAt: Date.now(),
  };
}

const recentlyTriggeredQuickOrganize = new Map<string, number>();

async function handleBookmarkCreatedOnX(tweetId: string): Promise<void> {
  if (!tweetId || contextInvalidated) return;
  const now = Date.now();
  const lastAt = recentlyTriggeredQuickOrganize.get(tweetId) ?? 0;
  if (now - lastAt < 3000) {
    return;
  }
  recentlyTriggeredQuickOrganize.set(tweetId, now);
  console.info('[MarkVault X] quick organizer triggered for tweet:', tweetId);
  const account = await resolveAccountForQuickAction();
  const tweet = extractDomTweetFallback(tweetId);
  const initState = await sendRuntimeMessage<QuickOrganizeStatePayload>({
    type: 'QUICK_BOOKMARK_INIT',
    account,
    tweet,
  });

  if (!initState?.ok || !initState.accountId || !initState.tweetId) {
    return;
  }

  const resolvedAccountId = initState.accountId;
  const resolvedTweetId = initState.tweetId;
  const offsetAboveWidget = isBookmarksPagePath(location.pathname);

  showQuickOrganizerPopup({
    state: initState,
    tweetPreview: {
      authorHandle:
        tweet.author.handle && tweet.author.handle !== 'unknown'
          ? tweet.author.handle
          : undefined,
      text: tweet.text,
    },
    offsetAboveWidget,
    callbacks: {
      onToggleFolder: (folderId) =>
        sendRuntimeMessage<QuickOrganizeStatePayload>({
          type: 'QUICK_ORGANIZE_TOGGLE_FOLDER',
          accountId: resolvedAccountId,
          tweetId: resolvedTweetId,
          folderId,
          autoMarkReviewed: true,
        }),
      onToggleTag: (tagId) =>
        sendRuntimeMessage<QuickOrganizeStatePayload>({
          type: 'QUICK_ORGANIZE_TOGGLE_TAG',
          accountId: resolvedAccountId,
          tweetId: resolvedTweetId,
          tagId,
          autoMarkReviewed: true,
        }),
      onCreateAndAssign: (kind, name) =>
        sendRuntimeMessage<QuickOrganizeStatePayload>({
          type: 'QUICK_ORGANIZE_CREATE_AND_ASSIGN',
          kind,
          accountId: resolvedAccountId,
          tweetId: resolvedTweetId,
          name,
        }),
      onSetReviewed: (isReviewed) =>
        sendRuntimeMessage<QuickOrganizeStatePayload>({
          type: 'QUICK_ORGANIZE_SET_REVIEWED',
          accountId: resolvedAccountId,
          tweetId: resolvedTweetId,
          isReviewed,
        }),
      onOpenDashboard: () => {
        closeQuickOrganizerPopup();
        void sendRuntimeMessage({ type: 'OPEN_DASHBOARD' });
      },
    },
  });
}

const recentlyTriggeredQuickRemove = new Map<string, number>();

async function handleBookmarkRemovedOnX(tweetId: string): Promise<void> {
  if (!tweetId || contextInvalidated) return;
  const now = Date.now();
  const lastAt = recentlyTriggeredQuickRemove.get(tweetId) ?? 0;
  if (now - lastAt < 3000) {
    return;
  }
  recentlyTriggeredQuickRemove.set(tweetId, now);

  const account = await resolveAccountForQuickAction();
  const checkRes = await sendRuntimeMessage<QuickCheckBookmarkExistsResponse>({
    type: 'QUICK_CHECK_BOOKMARK_EXISTS',
    account,
    tweetId,
  });

  if (!checkRes?.ok || !checkRes.exists || !checkRes.accountId) {
    return;
  }

  const resolvedAccountId = checkRes.accountId;
  const tweet = extractDomTweetFallback(tweetId);
  const offsetAboveWidget = isBookmarksPagePath(location.pathname);

  showQuickRemovePrompt({
    authorHandle:
      tweet.author.handle && tweet.author.handle !== 'unknown'
        ? tweet.author.handle
        : undefined,
    tweetText: tweet.text,
    offsetAboveWidget,
    onTrash: async () => {
      const res = await sendRuntimeMessage<QuickRemoveBookmarkResponse>({
        type: 'QUICK_REMOVE_BOOKMARK',
        accountId: resolvedAccountId,
        tweetId,
        mode: 'trash',
      });
      return Boolean(res?.ok);
    },
    onPermanentDelete: async () => {
      const res = await sendRuntimeMessage<QuickRemoveBookmarkResponse>({
        type: 'QUICK_REMOVE_BOOKMARK',
        accountId: resolvedAccountId,
        tweetId,
        mode: 'permanent',
      });
      return Boolean(res?.ok);
    },
  });
}

// 2. MAIN World からの postMessage 受信
window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window) return;
  const data = event.data as
    | { source?: string; type?: string; payload?: unknown }
    | undefined;
  if (!data || data.source !== MAIN_WORLD_SOURCE) return;

  if (data.type === 'BOOKMARK_CREATED') {
    const payload = data.payload as { tweetId?: string } | undefined;
    if (payload?.tweetId) {
      void handleBookmarkCreatedOnX(payload.tweetId);
    }
    return;
  }

  if (data.type === 'BOOKMARK_REMOVED') {
    const payload = data.payload as { tweetId?: string } | undefined;
    if (payload?.tweetId) {
      void handleBookmarkRemovedOnX(payload.tweetId);
    }
    return;
  }

  if (data.type === 'DELETE_BOOKMARK_QID_CAPTURED') {
    const payload = data.payload as { queryId?: string } | undefined;
    if (payload?.queryId) {
      void sendRuntimeMessage({
        type: 'CACHE_DELETE_BOOKMARK_QID',
        queryId: payload.queryId,
      });
    }
    return;
  }

  if (data.type === 'X_UNBOOKMARK_RESULT') {
    const payload = data.payload as { requestId?: string } | undefined;
    if (payload?.requestId) {
      const resolver = pendingUnbookmarkRequests.get(payload.requestId);
      if (resolver) {
        pendingUnbookmarkRequests.delete(payload.requestId);
        resolver(payload);
      }
    }
    return;
  }

  if (data.type === 'HOOK_READY') {
    if (!hookReady) {
      hookReady = true;
      if (widgetStatus === 'waiting_hook') {
        widgetStatus = 'waiting_sync';
        widgetStatusDetail = 'X のブックマーク通信を監視中です';
      }
      console.info('[MarkVault X] MAIN hook ready');
      updateFloatingWidgetBadge();
    }
    return;
  }

  if (data.type === 'INITIAL_STATE_ACCOUNT') {
    const payload = data.payload as
      | {
          accountHint?: Account | null;
          initialState?: unknown;
          cookieUserId?: string | null;
        }
      | undefined;
    if (payload?.cookieUserId) {
      lastKnownCookieUserId = payload.cookieUserId;
    }
    const hint =
      payload?.accountHint && payload.accountHint.id
        ? payload.accountHint
        : null;
    const fromState = hint
      ? null
      : extractAccountFromInitialState(payload?.initialState);
    const resolved =
      hint ?? fromState ?? readAccountFromDomFallback(payload?.cookieUserId);
    if (resolved) {
      const merged = mergeAccountInfo(resolved);
      console.info('[MarkVault X] account resolved:', merged.id, merged.handle);
      void sendRuntimeMessage({ type: 'UPSERT_ACCOUNT', account: merged });
      void flushPendingTweets();
    }
    return;
  }

  if (data.type === 'GRAPHQL_RESPONSE') {
    if (!hookReady) {
      hookReady = true;
    }
    const payload = data.payload as
      | { url?: string; data?: unknown; hasCursorInBody?: boolean }
      | undefined;
    const url = payload?.url ?? '';
    const json = payload?.data;

    if (isViewerGraphQLUrl(url)) {
      const viewerAccount = extractAccountFromGraphQL(json);
      if (viewerAccount) {
        const merged = mergeAccountInfo(viewerAccount);
        console.info('[MarkVault X] viewer account:', merged.id, merged.handle);
        void sendRuntimeMessage({ type: 'UPSERT_ACCOUNT', account: merged });
        void flushPendingTweets();
      }
      return;
    }

    if (isBookmarksGraphQLUrl(url)) {
      const entries = parseBookmarksEntries(json);
      if (entries.length === 0) {
        console.warn(
          '[MarkVault X] Bookmarks GraphQL intercepted but parsed 0 entries:',
          url,
        );
        if (lastSyncedCountForBadge === 0) {
          widgetStatus = 'empty_parse';
          widgetStatusDetail =
            'ブックマーク応答を受信しましたが対象ポストが0件でした';
          updateFloatingWidgetBadge();
        }
        return;
      }

      const tailTweetId = entries[entries.length - 1].tweet.id;
      const isPaginated =
        Boolean(payload?.hasCursorInBody) || isPaginatedBookmarksUrl(url);
      const anchorTweetId = isPaginated
        ? (lastPageTailTweetId ?? undefined)
        : undefined;
      lastPageTailTweetId = tailTweetId;

      if (!currentAccount) {
        const fallback = readAccountFromDomFallback(lastKnownCookieUserId);
        if (fallback) {
          mergeAccountInfo(fallback);
        }
      }

      pendingBatches.push({ entries, isPaginated, anchorTweetId });
      if (!currentAccount) {
        scheduleAccountResolutionRetry();
        return;
      }

      void flushPendingTweets();
    }
  }
});

// MAIN World への握手（HOOK が既に起動している場合にバッファをフラッシュさせる）
sendBridgeReady();
window.setTimeout(() => {
  if (!hookReady) sendBridgeReady();
}, 300);
window.setTimeout(() => {
  if (!hookReady) sendBridgeReady();
}, 1500);

// Service Worker からの X 本体ブックマーク解除要求を MAIN World へ中継
if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener(
    (
      message: {
        type?: string;
        tweetIds?: string[];
        expectedAccountId?: string;
        cachedQueryId?: string | null;
      },
      _sender,
      sendResponse,
    ) => {
      if (message?.type !== 'EXECUTE_X_UNBOOKMARK') {
        return false;
      }

      const requestId = `unbm_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      const timer = window.setTimeout(() => {
        if (pendingUnbookmarkRequests.delete(requestId)) {
          sendResponse({
            ok: false,
            succeededIds: [],
            failedIds: message.tweetIds ?? [],
            reason: 'api_error',
            error: 'X ページの応答がタイムアウトしました',
          });
        }
      }, 25000);

      pendingUnbookmarkRequests.set(requestId, (result) => {
        window.clearTimeout(timer);
        sendResponse(result);
      });

      window.postMessage(
        {
          source: ISOLATED_WORLD_SOURCE,
          type: 'RUN_X_UNBOOKMARK',
          payload: {
            requestId,
            tweetIds: message.tweetIds ?? [],
            expectedAccountId: message.expectedAccountId,
            cachedQueryId: message.cachedQueryId ?? null,
          },
        },
        '*',
      );
      return true;
    },
  );
}

// 3. X /i/bookmarks 上の軽量フローティング UI (Shadow DOM)
let badgeCountEl: HTMLSpanElement | null = null;
let pillButtonEl: HTMLButtonElement | null = null;
let autoSyncButtonEl: HTMLButtonElement | null = null;

function stopAutoScrollSync(note?: string): void {
  if (autoSyncTimer !== null) {
    window.clearTimeout(autoSyncTimer);
    autoSyncTimer = null;
  }
  const wasRunning = autoSyncRunning;
  autoSyncRunning = false;
  autoSyncIdleSteps = 0;
  if (note) {
    autoSyncStatusNote = note;
  } else if (wasRunning) {
    autoSyncStatusNote =
      autoSyncAddedThisRun > 0
        ? `停止 (+${autoSyncAddedThisRun}件取得)`
        : '停止しました';
  }
  updateFloatingWidgetBadge();
}

function scheduleNextAutoScrollStep(): void {
  if (!autoSyncRunning) return;
  const jitterDelay = 950 + Math.floor(Math.random() * 500);
  autoSyncTimer = window.setTimeout(() => {
    autoSyncTimer = null;
    if (
      !autoSyncRunning ||
      contextInvalidated ||
      !isBookmarksPagePath(location.pathname)
    ) {
      stopAutoScrollSync();
      return;
    }

    const scrollStep = Math.max(Math.round(window.innerHeight * 0.85), 650);
    window.scrollBy({ top: scrollStep, behavior: 'smooth' });

    const currentHeight = document.documentElement.scrollHeight;
    const atBottom =
      window.innerHeight + window.scrollY >= currentHeight - 80;
    const gotNewHeight = currentHeight > autoSyncLastScrollHeight + 20;
    const gotNewBatch = autoSyncBatchSerial > autoSyncLastBatchSerial;

    if (gotNewHeight || gotNewBatch) {
      autoSyncLastScrollHeight = currentHeight;
      autoSyncLastBatchSerial = autoSyncBatchSerial;
      autoSyncIdleSteps = 0;
    } else if (atBottom || autoSyncIdleSteps > 0) {
      autoSyncIdleSteps += 1;
    } else {
      autoSyncIdleSteps += 1;
    }

    updateFloatingWidgetBadge();

    if (autoSyncIdleSteps >= 4) {
      stopAutoScrollSync(
        autoSyncAddedThisRun > 0
          ? `全件同期完了 (+${autoSyncAddedThisRun}件)`
          : '末尾に到達しました',
      );
      return;
    }

    scheduleNextAutoScrollStep();
  }, jitterDelay);
}

function startAutoScrollSync(): void {
  if (
    autoSyncRunning ||
    contextInvalidated ||
    !isBookmarksPagePath(location.pathname)
  ) {
    return;
  }
  autoSyncRunning = true;
  autoSyncIdleSteps = 0;
  autoSyncAddedThisRun = 0;
  autoSyncStatusNote = null;
  autoSyncLastScrollHeight = document.documentElement.scrollHeight;
  autoSyncLastBatchSerial = autoSyncBatchSerial;
  updateFloatingWidgetBadge();
  scheduleNextAutoScrollStep();
}

function applyFloatingWidgetHostStyles(host: HTMLElement): void {
  host.style.cssText =
    'all: initial !important; position: fixed !important; right: clamp(20px, calc(100vw - 280px), 96px) !important; bottom: 20px !important; z-index: 2147483647 !important; display: block !important; visibility: visible !important; opacity: 1 !important; pointer-events: auto !important;';
}

function ensureFloatingWidget(): void {
  const isBookmarksPage = isBookmarksPagePath(location.pathname);
  const existing = document.getElementById(WIDGET_HOST_ID);
  const mountRoot = document.documentElement || document.body;

  if (!isBookmarksPage) {
    if (autoSyncRunning) {
      stopAutoScrollSync();
    }
    if (existing) existing.remove();
    badgeCountEl = null;
    pillButtonEl = null;
    autoSyncButtonEl = null;
    return;
  }

  if (!mountRoot) return;

  if (existing) {
    if (
      existing.parentNode === mountRoot &&
      existing.shadowRoot &&
      badgeCountEl &&
      pillButtonEl &&
      autoSyncButtonEl
    ) {
      applyFloatingWidgetHostStyles(existing);
      return;
    }
    existing.remove();
    badgeCountEl = null;
    pillButtonEl = null;
    autoSyncButtonEl = null;
  }

  const host = document.createElement('div');
  host.id = WIDGET_HOST_ID;
  applyFloatingWidgetHostStyles(host);

  const shadow = host.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = `
    .mvx-container {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px;
      border-radius: 9999px;
      background: rgba(14, 14, 18, 0.92);
      backdrop-filter: blur(12px);
      border: 1px solid #26262C;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
      font-family: system-ui, -apple-system, sans-serif;
    }
    .mvx-pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 6px 12px;
      border-radius: 9999px;
      background: transparent;
      border: 1px solid transparent;
      color: #F4F4F6;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      transition: background 0.15s ease, border-color 0.15s ease;
    }
    .mvx-pill:hover {
      background: #1A1A20;
      border-color: rgba(59, 130, 246, 0.6);
    }
    .mvx-sync-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 11px;
      border-radius: 9999px;
      background: rgba(16, 185, 129, 0.14);
      border: 1px solid rgba(16, 185, 129, 0.45);
      color: #6EE7B7;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      transition: background 0.15s ease, border-color 0.15s ease;
    }
    .mvx-sync-btn:hover {
      background: rgba(16, 185, 129, 0.25);
    }
    .mvx-sync-btn.is-running {
      background: rgba(239, 68, 68, 0.18);
      border-color: rgba(239, 68, 68, 0.55);
      color: #FCA5A5;
    }
    .mvx-sync-btn.is-running:hover {
      background: rgba(239, 68, 68, 0.28);
    }
    .mvx-dot {
      width: 7px;
      height: 7px;
      border-radius: 9999px;
      background: #10B981;
      flex-shrink: 0;
    }
    .mvx-badge {
      padding: 2px 7px;
      border-radius: 9999px;
      background: rgba(59, 130, 246, 0.18);
      color: #93C5FD;
      font-size: 11px;
      font-weight: 600;
    }
  `;

  const container = document.createElement('div');
  container.className = 'mvx-container';

  const syncBtn = document.createElement('button');
  syncBtn.type = 'button';
  syncBtn.className = 'mvx-sync-btn';
  syncBtn.textContent = '全件同期';
  syncBtn.title = '自動スクロールしてすべてのブックマークを順次取得します';
  syncBtn.addEventListener('click', () => {
    if (autoSyncRunning) {
      stopAutoScrollSync();
    } else {
      startAutoScrollSync();
    }
  });
  autoSyncButtonEl = syncBtn;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'mvx-pill';
  pillButtonEl = button;

  const dot = document.createElement('span');
  dot.className = 'mvx-dot';

  const label = document.createElement('span');
  label.textContent = 'MarkVault X';

  const badge = document.createElement('span');
  badge.className = 'mvx-badge';
  badgeCountEl = badge;

  button.append(dot, label, badge);
  button.addEventListener('click', () => {
    void sendRuntimeMessage({ type: 'OPEN_DASHBOARD' });
  });

  container.append(syncBtn, button);
  shadow.append(style, container);
  mountRoot.appendChild(host);
  updateFloatingWidgetBadge();
}

function updateFloatingWidgetBadge(): void {
  if (autoSyncButtonEl) {
    if (autoSyncRunning) {
      autoSyncButtonEl.textContent = '同期停止';
      autoSyncButtonEl.classList.add('is-running');
      autoSyncButtonEl.title = '自動スクロール全件同期を停止します';
    } else {
      autoSyncButtonEl.textContent = '全件同期';
      autoSyncButtonEl.classList.remove('is-running');
      autoSyncButtonEl.title =
        autoSyncStatusNote ??
        '自動スクロールしてすべてのブックマークを順次取得します';
    }
  }

  if (pillButtonEl) {
    const noteSuffix = autoSyncStatusNote ? ` · ${autoSyncStatusNote}` : '';
    pillButtonEl.title = `MarkVault X ダッシュボードを開く (${widgetStatusDetail}${noteSuffix})`;
  }
  if (!badgeCountEl) return;

  if (contextInvalidated) {
    badgeCountEl.textContent = '要リロード';
    badgeCountEl.style.background = 'rgba(239, 68, 68, 0.22)';
    badgeCountEl.style.color = '#FCA5A5';
    return;
  }

  if (widgetStatus === 'sync_error') {
    badgeCountEl.textContent = '同期エラー';
    badgeCountEl.style.background = 'rgba(239, 68, 68, 0.22)';
    badgeCountEl.style.color = '#FCA5A5';
    return;
  }

  if (autoSyncRunning) {
    badgeCountEl.textContent =
      lastSyncedCountForBadge > 0
        ? `同期中 ${lastSyncedCountForBadge}件`
        : '自動同期中...';
    badgeCountEl.style.background = 'rgba(16, 185, 129, 0.22)';
    badgeCountEl.style.color = '#6EE7B7';
    return;
  }

  if (lastSyncedCountForBadge > 0) {
    badgeCountEl.textContent = autoSyncStatusNote
      ? `${lastSyncedCountForBadge}件 · ${autoSyncStatusNote}`
      : `${lastSyncedCountForBadge}件`;
    badgeCountEl.style.background = 'rgba(59, 130, 246, 0.18)';
    badgeCountEl.style.color = '#93C5FD';
    return;
  }

  if (!hookReady) {
    badgeCountEl.textContent = 'フック待機';
    badgeCountEl.style.background = 'rgba(245, 158, 11, 0.2)';
    badgeCountEl.style.color = '#FCD34D';
    return;
  }

  if (widgetStatus === 'empty_parse') {
    badgeCountEl.textContent = '解析0件';
    badgeCountEl.style.background = 'rgba(245, 158, 11, 0.2)';
    badgeCountEl.style.color = '#FCD34D';
    return;
  }

  badgeCountEl.textContent = '同期待機';
  badgeCountEl.style.background = 'rgba(59, 130, 246, 0.18)';
  badgeCountEl.style.color = '#93C5FD';
}

function extractTweetIdFromBookmarkButton(
  bookmarkBtn: Element,
): string | null {
  const article = bookmarkBtn.closest('article[data-testid="tweet"]');
  if (article) {
    const links = Array.from(
      article.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]'),
    );
    for (const link of links) {
      const href = link.getAttribute('href') || '';
      const match = href.match(/\/status\/(\d+)/);
      if (match?.[1]) return match[1];
    }
  }
  const pageMatch = location.pathname.match(/\/status\/(\d+)/);
  return pageMatch?.[1] ?? null;
}

function initWidgetLifecycle(): void {
  ensureFloatingWidget();

  let lastPath = location.pathname;
  const checkRoute = () => {
    if (document.hidden && pendingBatches.length === 0) {
      return;
    }
    if (location.pathname !== lastPath) {
      lastPath = location.pathname;
      if (!isBookmarksPagePath(lastPath)) {
        lastPageTailTweetId = null;
      }
    }
    if (pendingBatches.length > 0) {
      if (!currentAccount) {
        const fallback = readAccountFromDomFallback(lastKnownCookieUserId);
        if (fallback) {
          mergeAccountInfo(fallback);
        }
      }
      if (currentAccount) {
        void flushPendingTweets();
      }
    }
    ensureFloatingWidget();
  };

  window.addEventListener('popstate', checkRoute);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      checkRoute();
    }
  });
  window.setInterval(checkRoute, 1000);

  // X の DOM 再構築でウィジェットが外された場合は即座に再マウントする
  if (typeof MutationObserver !== 'undefined' && document.documentElement) {
    let remountScheduled = false;
    const observer = new MutationObserver(() => {
      if (!isBookmarksPagePath(location.pathname)) return;
      if (!document.getElementById(WIDGET_HOST_ID) && !remountScheduled) {
        remountScheduled = true;
        window.requestAnimationFrame(() => {
          remountScheduled = false;
          ensureFloatingWidget();
        });
      }
    });
    observer.observe(document.documentElement, { childList: true });
  }

  // CreateBookmark / DeleteBookmark ネットワーク傍受を取りこぼした場合の DOM クリックフォールバック
  document.addEventListener(
    'click',
    (e: MouseEvent) => {
      const target = e.target as Element | null;
      const addBtn = target?.closest?.('[data-testid="bookmark"]');
      if (addBtn) {
        const tweetId = extractTweetIdFromBookmarkButton(addBtn);
        if (tweetId) {
          window.setTimeout(() => {
            void handleBookmarkCreatedOnX(tweetId);
          }, 450);
        }
        return;
      }

      const removeBtn = target?.closest?.('[data-testid="removeBookmark"]');
      if (removeBtn) {
        const tweetId = extractTweetIdFromBookmarkButton(removeBtn);
        if (tweetId) {
          window.setTimeout(() => {
            void handleBookmarkRemovedOnX(tweetId);
          }, 450);
        }
      }
    },
    true,
  );
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initWidgetLifecycle, {
    once: true,
  });
} else {
  initWidgetLifecycle();
}
