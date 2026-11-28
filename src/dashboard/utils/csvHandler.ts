import { db, type MarkVaultDB } from '../../db/dexie';
import { createFolder, createTag } from '../../db/organization';
import type {
  AccountBookmark,
  ExportScope,
  Folder,
  MergedBookmarkItem,
  Tag,
  TweetEntity,
  TweetMediaItem,
} from '../../types';
import { triggerBlobDownload } from './mediaExport';

export const CSV_HEADERS = [
  'id',
  'url',
  'author_name',
  'author_handle',
  'created_at',
  'text',
  'folders',
  'tags',
  'note',
  'has_media',
  'has_thread',
  'media_urls',
  'bookmarked_at',
] as const;

export interface ParsedCsvBookmarkRow {
  tweetId: string;
  recoveredId: boolean;
  url: string;
  authorName: string;
  authorHandle: string;
  createdAt: number;
  text: string;
  folderNames: string[];
  tagNames: string[];
  note: string;
  hasMedia: boolean;
  hasThread: boolean;
  mediaUrls: string[];
  bookmarkedAt: number;
}

export interface CsvImportPreview {
  totalRows: number;
  validRows: ParsedCsvBookmarkRow[];
  newCount: number;
  updateCount: number;
  skippedCount: number;
  recoveredIdCount: number;
  newFolderNames: string[];
  newTagNames: string[];
  errors: string[];
}

export interface CsvImportResult {
  addedCount: number;
  updatedCount: number;
  skippedCount: number;
  createdFolderCount: number;
  createdTagCount: number;
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * RFC 4180 準拠で 2 次元文字列配列を CSV テキストへ直列化する。
 */
export function serializeCsv(rows: string[][]): string {
  return rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
}

/**
 * RFC 4180 準拠で CSV テキストをパースする（BOM 除去・セル内改行・`""` エスケープ対応）。
 */
export function parseCsv(rawText: string): string[][] {
  const text = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ',') {
      row.push(cell);
      cell = '';
      continue;
    }
    if (ch === '\r') {
      if (text[i + 1] === '\n') {
        i += 1;
      }
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      continue;
    }
    if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      continue;
    }
    cell += ch;
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows.filter(
    (r) => !(r.length === 1 && r[0].trim() === ''),
  );
}

/**
 * Excel 等で指数表記・丸め破損した 19 桁 Tweet ID を URL (`/status/(\d+)`) から自動復元する。
 */
export function recoverTweetId(
  rawId: string,
  url: string,
): { id: string; recovered: boolean } {
  const cleanedId = rawId.trim();
  const urlMatch = url.match(/\/status\/(\d+)/);
  const urlId = urlMatch ? urlMatch[1] : '';

  if (urlId) {
    const isScientific = /[eE][+-]?\d+/.test(cleanedId);
    const isNonDigits = cleanedId.length > 0 && !/^\d+$/.test(cleanedId);
    const looksExcelRounded =
      cleanedId.length > 0 &&
      cleanedId !== urlId &&
      (cleanedId.endsWith('000') ||
        cleanedId.length !== urlId.length ||
        cleanedId.slice(0, 14) === urlId.slice(0, 14));

    if (!cleanedId || isScientific || isNonDigits || looksExcelRounded) {
      return { id: urlId, recovered: true };
    }
    return { id: cleanedId, recovered: false };
  }

  if (cleanedId && /^\d+$/.test(cleanedId)) {
    return { id: cleanedId, recovered: false };
  }

  return { id: '', recovered: false };
}

function uniqueStrings(values: string[]): string[] {
  return Array.from(
    new Set(values.map((v) => v.trim()).filter((v) => v.length > 0)),
  );
}

function splitPipeField(value: string): string[] {
  if (!value.trim()) return [];
  return uniqueStrings(value.split('|'));
}

function parseBoolField(value: string): boolean {
  const v = value.trim().toLowerCase();
  return v === 'true' || v === '1' || v === 'yes';
}

function parseTimestampField(value: string, fallback: number): number {
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function inferMediaItem(url: string, index: number): TweetMediaItem {
  const isVideo = /\.mp4(\?|$)/i.test(url) || url.includes('video.twimg.com');
  return {
    index,
    type: isVideo ? 'video' : 'photo',
    url,
    thumbnailUrl: isVideo ? '' : url,
  };
}

/**
 * 表示アイテム群を仕様書 5.2 準拠（13列・BOM付き UTF-8）CSV へ変換する。
 */
export function buildBookmarksCsv(params: {
  items: MergedBookmarkItem[];
  folderMap: Map<string, Folder>;
  tagMap: Map<string, Tag>;
}): { csv: string; rowCount: number } {
  const { items, folderMap, tagMap } = params;
  const rows: string[][] = [Array.from(CSV_HEADERS)];

  for (const item of items) {
    const { tweet, bookmarks, primaryBookmark } = item;

    const folderNames = uniqueStrings(
      bookmarks.flatMap((b) =>
        b.folderIds.map((fid) => folderMap.get(fid)?.name ?? ''),
      ),
    );
    const tagNames = uniqueStrings(
      bookmarks.flatMap((b) =>
        b.tagIds.map((tid) => tagMap.get(tid)?.name ?? ''),
      ),
    );

    const notes = uniqueStrings(bookmarks.map((b) => b.note));
    const note = primaryBookmark.note.trim() || notes.join('\n---\n');

    const mediaUrls = tweet.media
      .map((m) => m.url || m.thumbnailUrl)
      .filter((u) => u.length > 0);

    rows.push([
      String(tweet.id),
      tweet.url || `https://x.com/${tweet.author.handle || 'i'}/status/${tweet.id}`,
      tweet.author.name,
      tweet.author.handle.replace(/^@+/, ''),
      new Date(tweet.createdAt).toISOString(),
      tweet.text,
      folderNames.join('|'),
      tagNames.join('|'),
      note,
      String(Boolean(tweet.hasMedia || tweet.media.length > 0)),
      String(Boolean(tweet.hasThread)),
      mediaUrls.join('|'),
      new Date(item.latestBookmarkedAt).toISOString(),
    ]);
  }

  return {
    csv: `\uFEFF${serializeCsv(rows)}`,
    rowCount: items.length,
  };
}

export async function exportBookmarksCsv(params: {
  scope: ExportScope;
  items: MergedBookmarkItem[];
  folderMap: Map<string, Folder>;
  tagMap: Map<string, Tag>;
}): Promise<number> {
  if (params.items.length === 0) return 0;
  const { csv, rowCount } = buildBookmarksCsv(params);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const today = new Date().toISOString().slice(0, 10);
  await triggerBlobDownload(
    blob,
    `markvaultx-bookmarks-${params.scope}-${today}.csv`,
  );
  return rowCount;
}

/**
 * CSV インポート前の検証・プレビュー生成（13列および 11列旧形式の後方互換対応）。
 */
export async function previewCsvImport(params: {
  csvText: string;
  targetAccountId: string;
  database?: MarkVaultDB;
}): Promise<CsvImportPreview> {
  const database = params.database ?? db;
  const rows = parseCsv(params.csvText);
  if (rows.length < 2) {
    return {
      totalRows: 0,
      validRows: [],
      newCount: 0,
      updateCount: 0,
      skippedCount: 0,
      recoveredIdCount: 0,
      newFolderNames: [],
      newTagNames: [],
      errors: ['CSV にデータ行が含まれていません'],
    };
  }

  const headerIndex = new Map<string, number>();
  rows[0].forEach((h, idx) => {
    headerIndex.set(h.trim().toLowerCase(), idx);
  });

  if (!headerIndex.has('id') && !headerIndex.has('url')) {
    return {
      totalRows: rows.length - 1,
      validRows: [],
      newCount: 0,
      updateCount: 0,
      skippedCount: rows.length - 1,
      recoveredIdCount: 0,
      newFolderNames: [],
      newTagNames: [],
      errors: ['必須列 "id" または "url" が見つかりません'],
    };
  }

  const getCell = (r: string[], col: string): string => {
    const idx = headerIndex.get(col);
    return idx !== undefined && idx < r.length ? r[idx] : '';
  };

  const now = Date.now();
  const validRows: ParsedCsvBookmarkRow[] = [];
  const errors: string[] = [];
  let skippedCount = 0;
  let recoveredIdCount = 0;

  for (let i = 1; i < rows.length; i += 1) {
    const r = rows[i];
    const rawId = getCell(r, 'id');
    const rawUrl = getCell(r, 'url').trim();
    const { id: tweetId, recovered } = recoverTweetId(rawId, rawUrl);

    if (!tweetId) {
      skippedCount += 1;
      errors.push(`${i + 1}行目: 有効な Tweet ID / URL を特定できませんでした`);
      continue;
    }

    if (recovered) {
      recoveredIdCount += 1;
    }

    const authorHandle = getCell(r, 'author_handle').trim().replace(/^@+/, '');
    const authorName = getCell(r, 'author_name').trim() || authorHandle;
    const url =
      rawUrl || `https://x.com/${authorHandle || 'i'}/status/${tweetId}`;
    const createdAt = parseTimestampField(getCell(r, 'created_at'), now);
    const bookmarkedAt = parseTimestampField(
      getCell(r, 'bookmarked_at'),
      createdAt,
    );
    const mediaUrls = splitPipeField(getCell(r, 'media_urls'));
    const hasMedia =
      parseBoolField(getCell(r, 'has_media')) || mediaUrls.length > 0;

    validRows.push({
      tweetId,
      recoveredId: recovered,
      url,
      authorName,
      authorHandle,
      createdAt,
      text: getCell(r, 'text'),
      folderNames: splitPipeField(getCell(r, 'folders')),
      tagNames: splitPipeField(getCell(r, 'tags')),
      note: getCell(r, 'note'),
      hasMedia,
      hasThread: parseBoolField(getCell(r, 'has_thread')),
      mediaUrls,
      bookmarkedAt,
    });
  }

  const existingKeys = validRows.map(
    (row) => [params.targetAccountId, row.tweetId] as [string, string],
  );
  const existingBookmarks =
    existingKeys.length > 0
      ? await database.accountBookmarks.bulkGet(existingKeys)
      : [];

  let newCount = 0;
  let updateCount = 0;
  const seenTweetIds = new Set<string>();
  for (let i = 0; i < validRows.length; i += 1) {
    const tid = validRows[i].tweetId;
    if (seenTweetIds.has(tid)) continue;
    seenTweetIds.add(tid);
    if (existingBookmarks[i]) {
      updateCount += 1;
    } else {
      newCount += 1;
    }
  }

  const existingFolders = await database.folders
    .where('accountId')
    .equals(params.targetAccountId)
    .toArray();
  const existingFolderLower = new Set(
    existingFolders.map((f) => f.name.toLowerCase()),
  );
  const existingTags = await database.tags
    .where('accountId')
    .equals(params.targetAccountId)
    .toArray();
  const existingTagLower = new Set(existingTags.map((t) => t.name.toLowerCase()));

  const newFolderNames = uniqueStrings(
    validRows.flatMap((row) => row.folderNames),
  ).filter((name) => !existingFolderLower.has(name.toLowerCase()));
  const newTagNames = uniqueStrings(
    validRows.flatMap((row) => row.tagNames),
  ).filter((name) => !existingTagLower.has(name.toLowerCase()));

  return {
    totalRows: rows.length - 1,
    validRows,
    newCount,
    updateCount,
    skippedCount,
    recoveredIdCount,
    newFolderNames,
    newTagNames,
    errors,
  };
}

/**
 * プレビュー済み CSV データを対象アカウントへインポートする。
 * 重複ブックマークでは、CSV 側の folders/tags/note が空欄なら既存データを上書き消去せず保護する。
 */
export async function executeCsvImport(params: {
  preview: CsvImportPreview;
  targetAccountId: string;
  database?: MarkVaultDB;
}): Promise<CsvImportResult> {
  const database = params.database ?? db;
  const { validRows } = params.preview;
  if (validRows.length === 0) {
    return {
      addedCount: 0,
      updatedCount: 0,
      skippedCount: params.preview.skippedCount,
      createdFolderCount: 0,
      createdTagCount: 0,
    };
  }

  const existingFolders = await database.folders
    .where('accountId')
    .equals(params.targetAccountId)
    .toArray();
  const folderByName = new Map<string, Folder>();
  existingFolders.forEach((f) => folderByName.set(f.name.toLowerCase(), f));

  let createdFolderCount = 0;
  for (const name of params.preview.newFolderNames) {
    if (!folderByName.has(name.toLowerCase())) {
      const created = await createFolder(
        { accountId: params.targetAccountId, name },
        database,
      );
      folderByName.set(created.name.toLowerCase(), created);
      createdFolderCount += 1;
    }
  }

  const existingTags = await database.tags
    .where('accountId')
    .equals(params.targetAccountId)
    .toArray();
  const tagByName = new Map<string, Tag>();
  existingTags.forEach((t) => tagByName.set(t.name.toLowerCase(), t));

  let createdTagCount = 0;
  for (const name of params.preview.newTagNames) {
    if (!tagByName.has(name.toLowerCase())) {
      const created = await createTag(
        { accountId: params.targetAccountId, name },
        database,
      );
      tagByName.set(created.name.toLowerCase(), created);
      createdTagCount += 1;
    }
  }

  let addedCount = 0;
  let updatedCount = 0;
  const now = Date.now();

  await database.transaction(
    'rw',
    [database.tweets, database.accountBookmarks],
    async () => {
      const tweetIds = validRows.map((r) => r.tweetId);
      const existingTweets = await database.tweets.bulkGet(tweetIds);
      const existingTweetMap = new Map<string, TweetEntity>();
      existingTweets.forEach((tw) => {
        if (tw) existingTweetMap.set(tw.id, tw);
      });

      const tweetsToPut: TweetEntity[] = [];
      for (const row of validRows) {
        const existingTweet = existingTweetMap.get(row.tweetId);
        if (!existingTweet) {
          const media = row.mediaUrls.map((u, idx) => inferMediaItem(u, idx));
          const created: TweetEntity = {
            id: row.tweetId,
            url: row.url,
            author: {
              id: row.authorHandle || row.tweetId,
              name: row.authorName || row.authorHandle || 'Unknown',
              handle: row.authorHandle,
              avatarUrl: '',
            },
            text: row.text,
            media,
            hasMedia: row.hasMedia || media.length > 0,
            hasThread: row.hasThread,
            createdAt: row.createdAt,
            fetchedAt: now,
          };
          tweetsToPut.push(created);
          existingTweetMap.set(row.tweetId, created);
        } else {
          const media =
            existingTweet.media.length > 0
              ? existingTweet.media
              : row.mediaUrls.map((u, idx) => inferMediaItem(u, idx));
          const updated: TweetEntity = {
            ...existingTweet,
            url: existingTweet.url || row.url,
            text: existingTweet.text || row.text,
            author: {
              ...existingTweet.author,
              name: existingTweet.author.name || row.authorName,
              handle: existingTweet.author.handle || row.authorHandle,
            },
            media,
            hasMedia: existingTweet.hasMedia || row.hasMedia || media.length > 0,
            hasThread: existingTweet.hasThread || row.hasThread,
          };
          tweetsToPut.push(updated);
          existingTweetMap.set(row.tweetId, updated);
        }
      }
      if (tweetsToPut.length > 0) {
        await database.tweets.bulkPut(tweetsToPut);
      }

      const bmKeys = validRows.map(
        (r) => [params.targetAccountId, r.tweetId] as [string, string],
      );
      const existingBookmarks = await database.accountBookmarks.bulkGet(bmKeys);
      const existingBmMap = new Map<string, AccountBookmark>();
      existingBookmarks.forEach((bm) => {
        if (bm) existingBmMap.set(bm.tweetId, bm);
      });

      const toPutBookmarks: AccountBookmark[] = [];
      for (const row of validRows) {
        const folderIds = uniqueStrings(
          row.folderNames.map((n) => folderByName.get(n.toLowerCase())?.id ?? ''),
        );
        const tagIds = uniqueStrings(
          row.tagNames.map((n) => tagByName.get(n.toLowerCase())?.id ?? ''),
        );

        const existing = existingBmMap.get(row.tweetId);
        if (!existing) {
          const createdBm: AccountBookmark = {
            accountId: params.targetAccountId,
            tweetId: row.tweetId,
            bookmarkedAt: row.bookmarkedAt,
            folderIds,
            tagIds,
            note: row.note,
            isReviewed: false,
            status: 'active',
            updatedAt: now,
          };
          toPutBookmarks.push(createdBm);
          existingBmMap.set(row.tweetId, createdBm);
          addedCount += 1;
        } else {
          // CSV 側が空欄のフィールドは既存データを消去せず保護してマージする
          const mergedFolders =
            folderIds.length > 0
              ? uniqueStrings([...existing.folderIds, ...folderIds])
              : existing.folderIds;
          const mergedTags =
            tagIds.length > 0
              ? uniqueStrings([...existing.tagIds, ...tagIds])
              : existing.tagIds;
          const mergedNote =
            row.note.trim().length > 0 ? row.note : existing.note;

          const updatedBm: AccountBookmark = {
            ...existing,
            folderIds: mergedFolders,
            tagIds: mergedTags,
            note: mergedNote,
            updatedAt: now,
          };
          toPutBookmarks.push(updatedBm);
          existingBmMap.set(row.tweetId, updatedBm);
          updatedCount += 1;
        }
      }

      if (toPutBookmarks.length > 0) {
        await database.accountBookmarks.bulkPut(toPutBookmarks);
      }
    },
  );

  return {
    addedCount,
    updatedCount,
    skippedCount: params.preview.skippedCount,
    createdFolderCount,
    createdTagCount,
  };
}
