import { isPlayableVideoUrl } from '../content/graphqlParser';
import { db, type MarkVaultDB } from '../db/dexie';
import {
  deleteVaultFile,
  getExtensionFromMedia,
  writeVaultFile,
} from '../db/opfsVault';
import {
  cacheThumbnailForMedia,
  cacheThumbnailFromBlob,
} from '../db/thumbnailer';
import type { MediaVaultMeta, TweetMediaItem } from '../types';

export interface VaultIODeps {
  database?: MarkVaultDB;
  writeFile?: (opfsPath: string, blob: Blob) => Promise<number>;
  deleteFile?: (opfsPath: string) => Promise<void>;
  fetchFn?: typeof fetch;
}

export function formatDownloadFilename(
  template: string,
  params: {
    authorHandle: string;
    tweetId: string;
    index: number;
    ext: string;
  },
): string {
  const safeTemplate =
    template.trim() || '{author_handle}_{tweet_id}_{index}.{ext}';

  const replaced = safeTemplate
    .replaceAll('{author_handle}', params.authorHandle || 'unknown')
    .replaceAll('{tweet_id}', params.tweetId)
    .replaceAll('{index}', String(params.index))
    .replaceAll('{ext}', params.ext || 'bin');

  // Windows 禁止文字と制御文字を安全に置換
  return replaced.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
}

function inferMimeType(
  headerMime: string | null,
  blobType: string,
  media: TweetMediaItem,
  ext: string,
): string {
  const candidate = (blobType || headerMime || '').split(';')[0].trim();
  if (candidate) return candidate;
  if (media.type === 'video' || media.type === 'animated_gif' || ext === 'mp4') {
    return 'video/mp4';
  }
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  return 'image/jpeg';
}

export function getQuotedVaultMediaKey(
  tweetId: string,
  mediaIndex: number,
): string {
  return `${tweetId}_q_${mediaIndex}`;
}

export function toQuotedVaultMediaIndex(mediaIndex: number): number {
  return -(mediaIndex + 1);
}

export function fromQuotedVaultMediaIndex(vaultMediaIndex: number): number {
  return -(vaultMediaIndex + 1);
}

export async function saveTweetMediaToVault(
  tweetId: string,
  deps: VaultIODeps = {},
): Promise<{ savedCount: number; skippedCount: number; failedCount: number }> {
  const database = deps.database ?? db;
  const writeFile = deps.writeFile ?? writeVaultFile;
  const fetchFn = deps.fetchFn ?? fetch;

  const tweet = await database.tweets.get(tweetId);
  const targets: Array<{
    media: TweetMediaItem;
    key: string;
    mediaIndex: number;
    opfsStem: string;
    thumbOwnerId: string;
  }> = [];

  if (tweet) {
    for (const media of tweet.media) {
      targets.push({
        media,
        key: `${tweet.id}_${media.index}`,
        mediaIndex: media.index,
        opfsStem: `${tweet.id}_${media.index}`,
        thumbOwnerId: tweet.id,
      });
    }
    for (const media of tweet.quotedPost?.media ?? []) {
      const qKey = getQuotedVaultMediaKey(tweet.id, media.index);
      targets.push({
        media,
        key: qKey,
        mediaIndex: toQuotedVaultMediaIndex(media.index),
        opfsStem: qKey,
        thumbOwnerId: tweet.quotedPost!.id,
      });
    }
  }

  if (!tweet || targets.length === 0) {
    return { savedCount: 0, skippedCount: 0, failedCount: 0 };
  }

  let savedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  for (const target of targets) {
    const { media, key, mediaIndex, opfsStem, thumbOwnerId } = target;
    const isVideoMedia =
      media.type === 'video' || media.type === 'animated_gif';
    const hasPlayableVideo = !isVideoMedia || isPlayableVideoUrl(media.url);

    const existing = await database.mediaVaultMeta.get(key);
    // 動画メディアに対して過去にサムネイル画像が誤保存されていた場合、本物のMP4が取得できていれば上書き修復する
    const existingIsDegradedVideoImage = Boolean(
      existing &&
        isVideoMedia &&
        hasPlayableVideo &&
        existing.mimeType.toLowerCase().startsWith('image/'),
    );

    if (existing && !existingIsDegradedVideoImage) {
      await cacheThumbnailForMedia(thumbOwnerId, media, database, fetchFn, {
        vaultKey: key,
      }).catch(() => false);
      skippedCount += 1;
      continue;
    }

    // 動画メディアなのに実MP4 URLが未取得（サムネURLのみ/空）の場合は、画像を動画として誤保存しない
    if (isVideoMedia && !hasPlayableVideo) {
      await cacheThumbnailForMedia(thumbOwnerId, media, database, fetchFn, {
        vaultKey: key,
      }).catch(() => false);
      failedCount += 1;
      continue;
    }

    const targetUrl = media.url || media.thumbnailUrl;
    if (!targetUrl) {
      failedCount += 1;
      continue;
    }

    try {
      const res = await fetchFn(targetUrl);
      if (!res.ok) {
        failedCount += 1;
        continue;
      }

      const blob = await res.blob();
      if (blob.size === 0) {
        failedCount += 1;
        continue;
      }

      const headerMime = res.headers.get('content-type');
      const ext = getExtensionFromMedia(
        blob.type || headerMime || '',
        targetUrl,
        media.type,
      );
      const mimeType = inferMimeType(headerMime, blob.type, media, ext);

      // 動画メディアに対してサーバーが画像(サムネ等)を返した場合は誤保存を防ぐ
      if (isVideoMedia && mimeType.toLowerCase().startsWith('image/')) {
        await cacheThumbnailForMedia(thumbOwnerId, media, database, fetchFn, {
          vaultKey: key,
        }).catch(() => false);
        failedCount += 1;
        continue;
      }

      const opfsPath = `vault/${opfsStem}.${ext}`;

      const sizeBytes = await writeFile(opfsPath, blob);
      if (existing && existing.opfsPath && existing.opfsPath !== opfsPath) {
        const deleteFile = deps.deleteFile ?? deleteVaultFile;
        await deleteFile(existing.opfsPath).catch(() => undefined);
      }
      const meta: MediaVaultMeta = {
        key,
        tweetId: tweet.id,
        mediaIndex,
        opfsPath,
        mimeType,
        sizeBytes,
        savedAt: Date.now(),
      };
      await database.mediaVaultMeta.put(meta);

      if (media.type === 'photo') {
        await cacheThumbnailFromBlob(
          thumbOwnerId,
          media.index,
          blob,
          database,
        ).catch(() => false);
      } else {
        await cacheThumbnailForMedia(
          thumbOwnerId,
          media,
          database,
          fetchFn,
        ).catch(() => false);
      }

      savedCount += 1;
    } catch {
      failedCount += 1;
    }
  }

  return { savedCount, skippedCount, failedCount };
}

export async function removeTweetMediaFromVault(
  tweetId: string,
  deps: VaultIODeps = {},
): Promise<number> {
  const database = deps.database ?? db;
  const deleteFile = deps.deleteFile ?? deleteVaultFile;

  const records = await database.mediaVaultMeta
    .where('tweetId')
    .equals(tweetId)
    .toArray();

  for (const rec of records) {
    await deleteFile(rec.opfsPath);
  }

  await database.mediaVaultMeta.where('tweetId').equals(tweetId).delete();
  return records.length;
}

/**
 * フォルダ割り当て時に autoVaultMedia が有効なフォルダが含まれていれば自動保存を実行する。
 */
export async function maybeAutoVaultForFolders(
  folderIds: string[],
  tweetId: string,
  deps: VaultIODeps = {},
): Promise<boolean> {
  if (folderIds.length === 0) return false;
  const database = deps.database ?? db;
  const folders = await database.folders.bulkGet(folderIds);
  const shouldAutoVault = folders.some((f) => Boolean(f?.autoVaultMedia));
  if (!shouldAutoVault) return false;

  await saveTweetMediaToVault(tweetId, deps);
  return true;
}
