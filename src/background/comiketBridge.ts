import { db, type MarkVaultDB } from '../db/dexie';
import { readVaultFile } from '../db/opfsVault';
import { getAppSettings } from '../db/settings';
import type {
  AccountBookmark,
  Folder,
  Tag,
  TweetEntity,
  TweetMediaItem,
} from '../types';

export const MAX_COMIKET_CHUNK_ITEMS = 10;
export const MAX_COMIKET_CHUNK_BASE64_BYTES = 25 * 1024 * 1024;

export interface ComiketHealthResult {
  ok: boolean;
  app?: string;
  version?: string;
  activeEvent?: string;
  authMode?: string;
  authenticated?: boolean;
  userDisplayName?: string;
  error?: string;
  checkedAt: number;
}

export interface ComiketImportImage {
  index: number;
  filename: string;
  mimeType: string;
  base64: string;
}

export interface CollectedComiketImage extends ComiketImportImage {
  blob: Blob;
}

export interface ComiketImportItem {
  platform: 'x';
  tweetId: string;
  tweetUrl: string;
  sourceUrl: string;
  authorName: string;
  authorHandle: string;
  pixivUserId: null;
  createdAt: string;
  bookmarkedAt: string;
  text: string;
  folders: string[];
  tags: string[];
  note: string;
  images: ComiketImportImage[];
}

export interface ComiketImportResponse {
  ok: boolean;
  event?: string;
  // 旧形式 / 互換フィールド
  imported?: number;
  merged?: number;
  skipped?: number;
  // Comiket Planner v5/v6 レスポンスフィールド
  createdCount?: number;
  matchedCount?: number;
  pendingCount?: number;
  skippedCount?: number;
  dismissedSkippedCount?: number;
  savedImageCount?: number;
  details?: Array<{
    tweetId: string;
    action?: string;
    creatorId?: string;
    participationId?: string;
  }>;
  error?: string;
}

export interface ComiketSendResult {
  ok: boolean;
  event: string;
  imported: number;
  merged: number;
  pending: number;
  skipped: number;
  sentCount: number;
  failedCount: number;
  error?: string;
}

export function formatComiketSendSummary(res: ComiketSendResult): string {
  const eventLabel = res.event || 'コミケツール';
  const parts: string[] = [];
  if (res.imported > 0) parts.push(`新規登録 ${res.imported}件`);
  if (res.merged > 0) parts.push(`名寄せ ${res.merged}件`);
  if (res.pending > 0) parts.push(`保留 ${res.pending}件`);
  if (res.skipped > 0) parts.push(`スキップ ${res.skipped}件`);
  if (parts.length === 0) {
    parts.push(`${res.sentCount}件送信`);
  }
  const failSuffix = res.failedCount > 0 ? `（失敗 ${res.failedCount}件）` : '';
  return `${eventLabel}へ送信完了（${parts.join('・')}）${failSuffix}`;
}

export interface ComiketBridgeDeps {
  database?: MarkVaultDB;
  fetchFn?: typeof fetch;
  readVaultFileFn?: (opfsPath: string) => Promise<File | null>;
  getSettingsFn?: typeof getAppSettings;
  hasPermissionFn?: (baseUrl: string) => Promise<boolean>;
  signal?: AbortSignal;
}

export class ComiketSendAbortError extends Error {
  constructor(message = 'コミケツールへの送信をキャンセルしました') {
    super(message);
    this.name = 'ComiketSendAbortError';
  }
}

export function isComiketSendAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof ComiketSendAbortError) return true;
  if (
    typeof DOMException !== 'undefined' &&
    err instanceof DOMException &&
    err.name === 'AbortError'
  ) {
    return true;
  }
  return (
    typeof err === 'object' &&
    'name' in err &&
    (err as { name?: string }).name === 'AbortError'
  );
}

function throwIfComiketAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new ComiketSendAbortError();
  }
}

export function normalizeComiketBaseUrl(rawUrl?: string): string {
  const trimmed = (rawUrl ?? '').trim();
  const base = trimmed || 'http://localhost:3456';
  return base.replace(/\/+$/, '');
}

export function getComiketOriginPermissionPattern(baseUrl: string): string | null {
  try {
    const parsed = new URL(normalizeComiketBaseUrl(baseUrl));
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.hostname === 'localhost') {
      return 'http://localhost/*';
    }
    if (parsed.hostname === '127.0.0.1') {
      return 'http://127.0.0.1/*';
    }
    return `${parsed.origin}/*`;
  } catch {
    return null;
  }
}

export async function hasComiketHostPermission(
  baseUrl: string,
): Promise<boolean> {
  const pattern = getComiketOriginPermissionPattern(baseUrl);
  if (!pattern) return false;
  if (typeof chrome === 'undefined' || !chrome.permissions?.contains) {
    return true;
  }
  try {
    return await chrome.permissions.contains({ origins: [pattern] });
  } catch {
    return false;
  }
}

export async function requestComiketHostPermission(
  baseUrl: string,
): Promise<boolean> {
  const pattern = getComiketOriginPermissionPattern(baseUrl);
  if (!pattern) return false;
  if (typeof chrome === 'undefined' || !chrome.permissions?.request) {
    return true;
  }
  try {
    const already = await chrome.permissions.contains({ origins: [pattern] });
    if (already) return true;
    return await chrome.permissions.request({ origins: [pattern] });
  } catch {
    return false;
  }
}

export function buildComiketAuthHeaders(
  apiToken?: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  const trimmed = (apiToken ?? '').trim();
  if (trimmed) {
    headers.Authorization = `Bearer ${trimmed}`;
  }
  return headers;
}

export async function checkComiketHealth(
  baseUrl: string,
  deps: Pick<ComiketBridgeDeps, 'fetchFn'> & { apiToken?: string } = {},
): Promise<ComiketHealthResult> {
  const fetchFn = deps.fetchFn ?? fetch;
  const normalized = normalizeComiketBaseUrl(baseUrl);
  const checkedAt = Date.now();
  const authHeaders = buildComiketAuthHeaders(deps.apiToken);

  const controller =
    typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller
    ? globalThis.setTimeout(() => controller.abort(), 6000)
    : null;

  try {
    const res = await fetchFn(`${normalized}/api/health`, {
      method: 'GET',
      credentials: 'include',
      headers: Object.keys(authHeaders).length > 0 ? authHeaders : undefined,
      signal: controller?.signal,
    });
    if (!res.ok) {
      return {
        ok: false,
        error: `HTTP ${res.status}`,
        checkedAt,
      };
    }
    const data = (await res.json()) as {
      ok?: boolean;
      app?: string;
      version?: string;
      activeEvent?: string;
      authMode?: string;
      error?: string;
    };
    if (!data?.ok) {
      return {
        ok: false,
        error: data?.error || 'ヘルスチェック応答が不正です',
        checkedAt,
      };
    }

    // クラウド共有モード（passcode）の場合は /api/auth/me でログイン／トークン認証状態も確認
    if (data.authMode === 'passcode') {
      try {
        const meRes = await fetchFn(`${normalized}/api/auth/me`, {
          method: 'GET',
          credentials: 'include',
          headers: Object.keys(authHeaders).length > 0 ? authHeaders : undefined,
          signal: controller?.signal,
        });
        if (meRes.ok) {
          const meData = (await meRes.json()) as {
            authenticated?: boolean;
            user?: { displayName?: string } | null;
          };
          if (!meData?.authenticated) {
            return {
              ok: false,
              app: data.app,
              version: data.version,
              activeEvent: data.activeEvent,
              authMode: data.authMode,
              authenticated: false,
              error:
                '未認証です（Comiket Planner のアカウントメニューから「外部連携トークン」を発行して設定するか、このブラウザでログインしてください）',
              checkedAt,
            };
          }
          return {
            ok: true,
            app: data.app,
            version: data.version,
            activeEvent: data.activeEvent,
            authMode: data.authMode,
            authenticated: true,
            userDisplayName: meData.user?.displayName,
            checkedAt,
          };
        }
      } catch {
        // /api/auth/me 取得失敗時は後段の送信時に判定
      }
    }

    return {
      ok: true,
      app: data.app,
      version: data.version,
      activeEvent: data.activeEvent,
      authMode: data.authMode,
      authenticated: true,
      checkedAt,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      checkedAt,
    };
  } finally {
    if (timer !== null) {
      globalThis.clearTimeout(timer);
    }
  }
}

export async function blobToRawBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function inferImageExtensionAndMime(
  blob: Blob,
  sourceUrl: string,
): { ext: string; mimeType: string } {
  const rawMime = (blob.type || '').split(';')[0].trim().toLowerCase();
  if (rawMime === 'image/png') return { ext: 'png', mimeType: 'image/png' };
  if (rawMime === 'image/webp') return { ext: 'webp', mimeType: 'image/webp' };
  if (rawMime === 'image/gif') return { ext: 'gif', mimeType: 'image/gif' };
  if (rawMime === 'image/jpeg' || rawMime === 'image/jpg') {
    return { ext: 'jpg', mimeType: 'image/jpeg' };
  }

  try {
    const parsed = new URL(sourceUrl);
    const format = parsed.searchParams.get('format')?.toLowerCase();
    if (format === 'png') return { ext: 'png', mimeType: 'image/png' };
    if (format === 'webp') return { ext: 'webp', mimeType: 'image/webp' };
    if (format === 'gif') return { ext: 'gif', mimeType: 'image/gif' };
    if (parsed.pathname.toLowerCase().endsWith('.png')) {
      return { ext: 'png', mimeType: 'image/png' };
    }
    if (parsed.pathname.toLowerCase().endsWith('.webp')) {
      return { ext: 'webp', mimeType: 'image/webp' };
    }
  } catch {
    // ignore URL parse error
  }

  return { ext: 'jpg', mimeType: 'image/jpeg' };
}

function getComiketMediaFetchUrl(media: TweetMediaItem): string {
  // 動画・GIFはポスター画像のみ送信する
  if (media.type === 'photo') {
    return media.url || media.thumbnailUrl;
  }
  return media.thumbnailUrl;
}

export async function collectTweetImagesForComiket(
  tweet: TweetEntity,
  deps: Pick<
    ComiketBridgeDeps,
    'database' | 'fetchFn' | 'readVaultFileFn' | 'signal'
  > = {},
): Promise<CollectedComiketImage[]> {
  throwIfComiketAborted(deps.signal);

  const database = deps.database ?? db;
  const fetchFn = deps.fetchFn ?? fetch;
  const readVaultFileFn = deps.readVaultFileFn ?? readVaultFile;

  const safeHandle =
    (tweet.author.handle || 'unknown').replace(/[^A-Za-z0-9_-]/g, '_') ||
    'unknown';
  const collected: CollectedComiketImage[] = [];

  for (const media of tweet.media) {
    throwIfComiketAborted(deps.signal);
    let blob: Blob | null = null;
    const key = `${tweet.id}_${media.index}`;
    const sourceUrl = getComiketMediaFetchUrl(media);

    // 1. OPFS (Media Vault) のフル解像度画像（photo のみ）
    if (media.type === 'photo') {
      const vaultMeta = await database.mediaVaultMeta.get(key);
      throwIfComiketAborted(deps.signal);
      if (vaultMeta) {
        try {
          const file = await readVaultFileFn(vaultMeta.opfsPath);
          throwIfComiketAborted(deps.signal);
          if (file) {
            blob = file;
          }
        } catch (err) {
          if (deps.signal?.aborted || isComiketSendAbortError(err)) {
            throw err instanceof ComiketSendAbortError
              ? err
              : new ComiketSendAbortError();
          }
          // fallback to online fetch
        }
      }
    }

    // 2. 拡張機能権限での直接 fetch（R18 / センシティブ画像も取得可能）
    if (!blob && sourceUrl) {
      try {
        const res = await fetchFn(
          sourceUrl,
          deps.signal
            ? { credentials: 'include', signal: deps.signal }
            : { credentials: 'include' },
        );
        throwIfComiketAborted(deps.signal);
        if (res.ok) {
          const fetchedBlob = await res.blob();
          throwIfComiketAborted(deps.signal);
          if (fetchedBlob.size > 0) {
            blob = fetchedBlob;
          }
        }
      } catch (err) {
        if (deps.signal?.aborted || isComiketSendAbortError(err)) {
          throw err instanceof ComiketSendAbortError
            ? err
            : new ComiketSendAbortError();
        }
        // fallback to thumbnailCache
      }
    }

    throwIfComiketAborted(deps.signal);

    // 3. IndexedDB thumbnailCache（元ポスト削除済・オフライン時のフォールバック）
    if (!blob) {
      const cached = await database.thumbnailCache.get(key);
      throwIfComiketAborted(deps.signal);
      if (cached?.blob) {
        blob = cached.blob;
      }
    }

    if (!blob) continue;

    const { ext, mimeType } = inferImageExtensionAndMime(blob, sourceUrl);
    const base64 = await blobToRawBase64(blob);
    throwIfComiketAborted(deps.signal);
    collected.push({
      index: media.index,
      filename: `${safeHandle}_${tweet.id}_${media.index}.${ext}`,
      mimeType,
      blob,
      base64,
    });
  }

  return collected;
}

export function buildComiketImportItem(params: {
  tweet: TweetEntity;
  bookmark: AccountBookmark;
  folderNames: string[];
  tagNames: string[];
  images: ComiketImportImage[];
}): ComiketImportItem {
  const { tweet, bookmark, folderNames, tagNames, images } = params;
  return {
    platform: 'x',
    tweetId: tweet.id,
    tweetUrl: tweet.url,
    sourceUrl: tweet.url,
    authorName: tweet.author.name,
    authorHandle: tweet.author.handle,
    pixivUserId: null,
    createdAt: new Date(tweet.createdAt).toISOString(),
    bookmarkedAt: new Date(bookmark.bookmarkedAt).toISOString(),
    text: tweet.text,
    folders: folderNames,
    tags: tagNames,
    note: bookmark.note,
    images,
  };
}

export function chunkComiketItems(
  items: ComiketImportItem[],
  opts: { maxItems?: number; maxBase64Bytes?: number } = {},
): ComiketImportItem[][] {
  const maxItems = opts.maxItems ?? MAX_COMIKET_CHUNK_ITEMS;
  const maxBase64Bytes = opts.maxBase64Bytes ?? MAX_COMIKET_CHUNK_BASE64_BYTES;

  const chunks: ComiketImportItem[][] = [];
  let currentChunk: ComiketImportItem[] = [];
  let currentBytes = 0;

  for (const item of items) {
    const itemBytes = item.images.reduce(
      (sum, img) => sum + img.base64.length,
      0,
    );

    if (
      currentChunk.length > 0 &&
      (currentChunk.length >= maxItems ||
        currentBytes + itemBytes > maxBase64Bytes)
    ) {
      chunks.push(currentChunk);
      currentChunk = [];
      currentBytes = 0;
    }

    currentChunk.push(item);
    currentBytes += itemBytes;
  }

  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  return chunks;
}

export async function sendBookmarksToComiket(
  params: {
    targets: Array<{ accountId: string; tweetId: string }>;
    baseUrl?: string;
    apiToken?: string;
    targetEvent?: string;
    signal?: AbortSignal;
    onProgress?: (info: {
      phase: 'preparing' | 'sending';
      current: number;
      total: number;
      message: string;
    }) => void;
  },
  deps: ComiketBridgeDeps = {},
): Promise<ComiketSendResult> {
  const signal = params.signal ?? deps.signal;
  throwIfComiketAborted(signal);

  const database = deps.database ?? db;
  const fetchFn = deps.fetchFn ?? fetch;
  const getSettingsFn = deps.getSettingsFn ?? getAppSettings;

  const settings = await getSettingsFn();
  const baseUrl = normalizeComiketBaseUrl(
    params.baseUrl ?? settings.comiketIntegration.baseUrl,
  );
  const apiToken = (
    params.apiToken ??
    settings.comiketIntegration.apiToken ??
    ''
  ).trim();

  let resolvedEvent = (
    params.targetEvent ??
    settings.comiketIntegration.defaultTargetEvent ??
    ''
  ).trim();

  if (!resolvedEvent) {
    const health = await checkComiketHealth(baseUrl, { fetchFn, apiToken });
    if (!health.ok) {
      return {
        ok: false,
        event: '',
        imported: 0,
        merged: 0,
        pending: 0,
        skipped: 0,
        sentCount: 0,
        failedCount: params.targets.length,
        error: health.error || 'コミケツールへ接続できません',
      };
    }
    resolvedEvent = (health.activeEvent ?? '').trim();
  }

  // ユニーク化
  const uniqueTargets: Array<{ accountId: string; tweetId: string }> = [];
  const seenKeys = new Set<string>();
  for (const t of params.targets) {
    const key = `${t.accountId}::${t.tweetId}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      uniqueTargets.push(t);
    }
  }

  if (uniqueTargets.length === 0) {
    return {
      ok: true,
      event: resolvedEvent,
      imported: 0,
      merged: 0,
      pending: 0,
      skipped: 0,
      sentCount: 0,
      failedCount: 0,
    };
  }

  const [allFolders, allTags] = await Promise.all([
    database.folders.toArray(),
    database.tags.toArray(),
  ]);
  const folderNameById = new Map<string, string>(
    allFolders.map((f: Folder) => [f.id, f.name]),
  );
  const tagNameById = new Map<string, string>(
    allTags.map((t: Tag) => [t.id, t.name]),
  );

  const prepared: Array<{
    target: { accountId: string; tweetId: string };
    bookmark: AccountBookmark;
    payloadItem: ComiketImportItem;
  }> = [];
  let preSkipped = 0;

  for (let i = 0; i < uniqueTargets.length; i += 1) {
    throwIfComiketAborted(signal);
    const target = uniqueTargets[i];
    params.onProgress?.({
      phase: 'preparing',
      current: i + 1,
      total: uniqueTargets.length,
      message: `画像を収集中 (${i + 1}/${uniqueTargets.length})...`,
    });

    const [bm, tweet] = await Promise.all([
      database.accountBookmarks.get([target.accountId, target.tweetId]),
      database.tweets.get(target.tweetId),
    ]);
    throwIfComiketAborted(signal);

    if (!bm || !tweet) {
      preSkipped += 1;
      continue;
    }

    const collected = await collectTweetImagesForComiket(tweet, {
      ...deps,
      signal,
    });
    throwIfComiketAborted(signal);
    const images: ComiketImportImage[] = collected.map(
      ({ index, filename, mimeType, base64 }) => ({
        index,
        filename,
        mimeType,
        base64,
      }),
    );

    const folderNames = bm.folderIds
      .map((id) => folderNameById.get(id))
      .filter((name): name is string => Boolean(name));
    const tagNames = bm.tagIds
      .map((id) => tagNameById.get(id))
      .filter((name): name is string => Boolean(name));

    prepared.push({
      target,
      bookmark: bm,
      payloadItem: buildComiketImportItem({
        tweet,
        bookmark: bm,
        folderNames,
        tagNames,
        images,
      }),
    });
  }

  if (prepared.length === 0) {
    return {
      ok: false,
      event: resolvedEvent,
      imported: 0,
      merged: 0,
      pending: 0,
      skipped: preSkipped,
      sentCount: 0,
      failedCount: 0,
      error: '送信可能なブックマークが見つかりませんでした',
    };
  }

  const entryByTweetId = new Map(
    prepared.map((p) => [p.target.tweetId, p]),
  );
  const chunks = chunkComiketItems(prepared.map((p) => p.payloadItem));

  let totalImported = 0;
  let totalMerged = 0;
  let totalPending = 0;
  let totalSkipped = preSkipped;
  let sentCount = 0;
  let failedCount = 0;
  let finalEvent = resolvedEvent;
  let lastError: string | undefined;

  for (let cIdx = 0; cIdx < chunks.length; cIdx += 1) {
    throwIfComiketAborted(signal);
    const chunk = chunks[cIdx];
    params.onProgress?.({
      phase: 'sending',
      current: cIdx + 1,
      total: chunks.length,
      message: `コミケツールへ送信中 (${cIdx + 1}/${chunks.length} チャンク)...`,
    });

    try {
      const res = await fetchFn(`${baseUrl}/api/import/bookmarks`, {
        method: 'POST',
        credentials: 'include',
        headers: buildComiketAuthHeaders(apiToken, {
          'Content-Type': 'application/json',
        }),
        signal,
        body: JSON.stringify({
          source: 'markvault-x',
          targetEvent: resolvedEvent,
          items: chunk,
        }),
      });
      throwIfComiketAborted(signal);

      if (!res.ok) {
        failedCount += chunk.length;
        lastError =
          res.status === 401
            ? '認証エラー (HTTP 401): 設定画面で「外部連携トークン」を入力するか、ブラウザでクラウド版へログインしてください'
            : `HTTP ${res.status}`;
        continue;
      }

      const data = (await res.json()) as ComiketImportResponse;
      if (!data?.ok) {
        failedCount += chunk.length;
        lastError = data?.error || '送信に失敗しました';
        continue;
      }

      const chunkEvent = (data.event || resolvedEvent || 'Comiket').trim();
      finalEvent = chunkEvent;
      totalImported +=
        typeof data.imported === 'number'
          ? data.imported
          : (data.createdCount ?? 0);
      totalMerged +=
        typeof data.merged === 'number'
          ? data.merged
          : (data.matchedCount ?? 0);
      totalPending += data.pendingCount ?? 0;
      totalSkipped +=
        typeof data.skipped === 'number'
          ? data.skipped
          : (data.skippedCount ?? 0) + (data.dismissedSkippedCount ?? 0);

      const exportedAt = Date.now();
      const succeededIds = new Set<string>();
      if (Array.isArray(data.details) && data.details.length > 0) {
        for (const d of data.details) {
          if (d.tweetId && d.action !== 'skipped' && d.action !== 'failed') {
            succeededIds.add(d.tweetId);
          }
        }
      } else {
        for (const item of chunk) {
          succeededIds.add(item.tweetId);
        }
      }

      // 送信成功したブックマークの externalExports.comiket を更新
      await database.transaction('rw', database.accountBookmarks, async () => {
        for (const item of chunk) {
          if (!succeededIds.has(item.tweetId)) continue;
          const entry = entryByTweetId.get(item.tweetId);
          if (!entry) continue;
          const current = await database.accountBookmarks.get([
            entry.target.accountId,
            entry.target.tweetId,
          ]);
          if (!current) continue;

          await database.accountBookmarks.update(
            [entry.target.accountId, entry.target.tweetId],
            {
              externalExports: {
                ...(current.externalExports ?? {}),
                comiket: {
                  event: chunkEvent,
                  exportedAt,
                },
              },
              updatedAt: exportedAt,
            },
          );
          sentCount += 1;
        }
      });
    } catch (err) {
      if (signal?.aborted || isComiketSendAbortError(err)) {
        throw err instanceof ComiketSendAbortError
          ? err
          : new ComiketSendAbortError();
      }
      failedCount += chunk.length;
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    ok: sentCount > 0 && failedCount === 0,
    event: finalEvent,
    imported: totalImported,
    merged: totalMerged,
    pending: totalPending,
    skipped: totalSkipped,
    sentCount,
    failedCount,
    error: lastError,
  };
}

export async function maybeAutoSendComiketForFolders(
  accountId: string,
  tweetId: string,
  folderIds: string[],
  deps: ComiketBridgeDeps = {},
): Promise<{ triggered: boolean; event?: string }> {
  if (folderIds.length === 0) return { triggered: false };

  const database = deps.database ?? db;
  const getSettingsFn = deps.getSettingsFn ?? getAppSettings;
  const fetchFn = deps.fetchFn ?? fetch;
  const hasPermissionFn = deps.hasPermissionFn ?? hasComiketHostPermission;

  const settings = await getSettingsFn();
  if (!settings.comiketIntegration.enabled) {
    return { triggered: false };
  }

  const folders = await database.folders.bulkGet(folderIds);
  const hasAutoSend = folders.some((f) => Boolean(f?.autoSendToComiket));
  if (!hasAutoSend) {
    return { triggered: false };
  }

  const baseUrl = normalizeComiketBaseUrl(settings.comiketIntegration.baseUrl);
  const apiToken = (settings.comiketIntegration.apiToken ?? '').trim();
  const permitted = await hasPermissionFn(baseUrl);
  if (!permitted) {
    return { triggered: false };
  }

  const health = await checkComiketHealth(baseUrl, { fetchFn, apiToken });
  if (!health.ok) {
    // サーバー未起動時はエラーにせず未送信のまま保持
    return { triggered: false };
  }

  const targetEvent =
    (settings.comiketIntegration.defaultTargetEvent ?? '').trim() ||
    (health.activeEvent ?? '').trim();

  const res = await sendBookmarksToComiket(
    {
      targets: [{ accountId, tweetId }],
      baseUrl,
      apiToken,
      targetEvent,
    },
    deps,
  );

  return {
    triggered: res.ok,
    event: res.event || undefined,
  };
}

export async function clearComiketExportFlags(
  targets?: Array<{ accountId: string; tweetId: string }>,
  database: MarkVaultDB = db,
): Promise<number> {
  const now = Date.now();
  let clearedCount = 0;

  await database.transaction('rw', database.accountBookmarks, async () => {
    const records: AccountBookmark[] = targets
      ? (
          await database.accountBookmarks.bulkGet(
            targets.map((t) => [t.accountId, t.tweetId] as [string, string]),
          )
        ).filter((b): b is AccountBookmark => Boolean(b))
      : await database.accountBookmarks.toArray();

    for (const bm of records) {
      if (!bm.externalExports?.comiket) continue;
      const nextExports = { ...(bm.externalExports ?? {}) };
      delete nextExports.comiket;
      const hasRemaining = Object.keys(nextExports).length > 0;
      await database.accountBookmarks.update([bm.accountId, bm.tweetId], {
        externalExports: hasRemaining ? nextExports : undefined,
        updatedAt: now,
      });
      clearedCount += 1;
    }
  });

  return clearedCount;
}
