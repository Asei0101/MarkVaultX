import type { UnbookmarkOnXResponse } from '../types';

export const DELETE_BOOKMARK_QID_STORAGE_KEY = 'markvault_x_delete_bookmark_qid';
export const DEFAULT_DELETE_BOOKMARK_QID = 'Wlmlj2-xzyS1GN3a6cj-mQ';

export function extractDeleteBookmarkQueryIdFromScript(
  scriptText: string,
): string | null {
  if (!scriptText) return null;
  const qidFirst = scriptText.match(
    /queryId\s*:\s*["']([A-Za-z0-9_-]{8,})["']\s*,\s*operationName\s*:\s*["']DeleteBookmark["']/,
  );
  if (qidFirst?.[1]) return qidFirst[1];

  const opFirst = scriptText.match(
    /operationName\s*:\s*["']DeleteBookmark["']\s*,\s*queryId\s*:\s*["']([A-Za-z0-9_-]{8,})["']/,
  );
  if (opFirst?.[1]) return opFirst[1];

  return null;
}

export async function getCachedDeleteBookmarkQueryId(): Promise<string | null> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return null;
  }
  try {
    const res = await chrome.storage.local.get(DELETE_BOOKMARK_QID_STORAGE_KEY);
    const val = res[DELETE_BOOKMARK_QID_STORAGE_KEY];
    return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
  } catch {
    return null;
  }
}

export async function saveCachedDeleteBookmarkQueryId(
  queryId: string,
): Promise<void> {
  const cleaned = queryId.trim();
  if (!cleaned) return;
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return;
  }
  try {
    await chrome.storage.local.set({
      [DELETE_BOOKMARK_QID_STORAGE_KEY]: cleaned,
    });
  } catch {
    // ignore storage errors
  }
}

export interface XTabExecuteResult extends UnbookmarkOnXResponse {
  discoveredQueryId?: string;
}

export interface XBookmarkActionDeps {
  queryTabsFn?: (
    queryInfo: chrome.tabs.QueryInfo,
  ) => Promise<chrome.tabs.Tab[]>;
  sendTabMessageFn?: (
    tabId: number,
    message: unknown,
  ) => Promise<XTabExecuteResult>;
  getCachedQidFn?: () => Promise<string | null>;
  saveCachedQidFn?: (queryId: string) => Promise<void>;
}

function isBookmarksPagePathLocal(pathname: string): boolean {
  const normalized = (pathname || '').trim().toLowerCase();
  if (normalized === '/i/bookmarks' || normalized.startsWith('/i/bookmarks/')) {
    return true;
  }
  return normalized === '/i/history' || normalized === '/i/history/';
}

function isTabBookmarksPage(tab: chrome.tabs.Tab): boolean {
  if (!tab.url) return false;
  try {
    return isBookmarksPagePathLocal(new URL(tab.url).pathname);
  } catch {
    return false;
  }
}

function pickPreferredXTab(tabs: chrome.tabs.Tab[]): chrome.tabs.Tab | null {
  const withId = tabs.filter((t) => typeof t.id === 'number');
  if (withId.length === 0) return null;

  const activeBookmarksTab = withId.find(
    (t) => t.active && isTabBookmarksPage(t),
  );
  if (activeBookmarksTab) return activeBookmarksTab;

  const bookmarksTab = withId.find((t) => isTabBookmarksPage(t));
  if (bookmarksTab) return bookmarksTab;

  const activeTab = withId.find((t) => t.active);
  return activeTab ?? withId[0];
}

export async function requestUnbookmarkOnX(
  params: {
    tweetIds: string[];
    expectedAccountId?: string;
  },
  deps: XBookmarkActionDeps = {},
): Promise<UnbookmarkOnXResponse> {
  const uniqueTweetIds = Array.from(
    new Set(params.tweetIds.map((id) => id.trim()).filter(Boolean)),
  );
  if (uniqueTweetIds.length === 0) {
    return { ok: true, succeededIds: [], failedIds: [] };
  }

  if (params.expectedAccountId?.startsWith('sample_acc_')) {
    return { ok: true, succeededIds: [], failedIds: [] };
  }

  const queryTabsFn =
    deps.queryTabsFn ??
    ((q) =>
      typeof chrome !== 'undefined' && chrome.tabs?.query
        ? chrome.tabs.query(q)
        : Promise.resolve([]));
  const sendTabMessageFn =
    deps.sendTabMessageFn ??
    ((tabId, msg) =>
      typeof chrome !== 'undefined' && chrome.tabs?.sendMessage
        ? (chrome.tabs.sendMessage(tabId, msg) as Promise<XTabExecuteResult>)
        : Promise.reject(new Error('tabs API unavailable')));
  const getCachedQidFn = deps.getCachedQidFn ?? getCachedDeleteBookmarkQueryId;
  const saveCachedQidFn =
    deps.saveCachedQidFn ?? saveCachedDeleteBookmarkQueryId;

  const tabs = await queryTabsFn({
    url: ['https://x.com/*', 'https://twitter.com/*'],
  });
  const targetTab = pickPreferredXTab(tabs);

  if (!targetTab || targetTab.id === undefined) {
    return {
      ok: false,
      succeededIds: [],
      failedIds: uniqueTweetIds,
      reason: 'no_x_tab',
      error:
        'X (x.com) のタブが開かれていません。X を開いた状態で再度お試しください。',
    };
  }

  const cachedQueryId = await getCachedQidFn();

  try {
    const res = await sendTabMessageFn(targetTab.id, {
      type: 'EXECUTE_X_UNBOOKMARK',
      tweetIds: uniqueTweetIds,
      expectedAccountId: params.expectedAccountId,
      cachedQueryId,
    });

    if (res?.discoveredQueryId) {
      await saveCachedQidFn(res.discoveredQueryId);
    }

    if (!res || !Array.isArray(res.succeededIds)) {
      return {
        ok: false,
        succeededIds: [],
        failedIds: uniqueTweetIds,
        reason: 'api_error',
        error: 'X タブからの応答を取得できませんでした。X ページを再読み込みしてください。',
      };
    }

    return {
      ok: Boolean(res.ok),
      succeededIds: res.succeededIds,
      failedIds: Array.isArray(res.failedIds) ? res.failedIds : [],
      reason: res.reason,
      error: res.error,
    };
  } catch (err) {
    return {
      ok: false,
      succeededIds: [],
      failedIds: uniqueTweetIds,
      reason: 'api_error',
      error:
        err instanceof Error
          ? err.message
          : 'X タブと通信できませんでした。X ページを再読み込みしてください。',
    };
  }
}
