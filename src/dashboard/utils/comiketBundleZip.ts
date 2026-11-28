import JSZip from 'jszip';
import {
  buildComiketImportItem,
  collectTweetImagesForComiket,
  type ComiketBridgeDeps,
  type ComiketImportItem,
} from '../../background/comiketBridge';
import type { Folder, MergedBookmarkItem, Tag } from '../../types';

export interface ComiketBundleImage {
  index: number;
  filename: string;
  mimeType: string;
  zipPath: string;
}

export interface ComiketBundleItem extends Omit<ComiketImportItem, 'images'> {
  images: ComiketBundleImage[];
}

export interface ComiketBundlePayload {
  source: 'markvault-x';
  targetEvent: string;
  exportedAt: string;
  items: ComiketBundleItem[];
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function sanitizeFilenameSlug(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9_-]+/g, '-');
  return cleaned.replace(/^-+|-+$/g, '') || 'bundle';
}

export async function buildComiketBundleZip(
  params: {
    items: MergedBookmarkItem[];
    folderMap: Map<string, Folder>;
    tagMap: Map<string, Tag>;
    targetEvent?: string;
    onProgress?: (current: number, total: number) => void;
  },
  deps: Pick<
    ComiketBridgeDeps,
    'database' | 'fetchFn' | 'readVaultFileFn'
  > = {},
): Promise<{
  blob: Blob;
  payload: ComiketBundlePayload;
  itemCount: number;
  imageCount: number;
}> {
  const zip = new JSZip();
  const imagesFolder = zip.folder('images');
  const bundleItems: ComiketBundleItem[] = [];
  let imageCount = 0;
  const usedFilenames = new Set<string>();

  for (let i = 0; i < params.items.length; i += 1) {
    const merged = params.items[i];
    params.onProgress?.(i + 1, params.items.length);

    const folderNames = Array.from(
      new Set(
        merged.bookmarks
          .flatMap((b) => b.folderIds)
          .map((id) => params.folderMap.get(id)?.name)
          .filter((name): name is string => Boolean(name)),
      ),
    );
    const tagNames = Array.from(
      new Set(
        merged.bookmarks
          .flatMap((b) => b.tagIds)
          .map((id) => params.tagMap.get(id)?.name)
          .filter((name): name is string => Boolean(name)),
      ),
    );

    const collected = await collectTweetImagesForComiket(merged.tweet, deps);
    const bundleImages: ComiketBundleImage[] = [];

    for (const img of collected) {
      let filename = img.filename;
      if (usedFilenames.has(filename)) {
        const dotIdx = filename.lastIndexOf('.');
        const stem = dotIdx > 0 ? filename.slice(0, dotIdx) : filename;
        const ext = dotIdx > 0 ? filename.slice(dotIdx) : '';
        filename = `${stem}_${i}${ext}`;
      }
      usedFilenames.add(filename);

      const zipPath = `images/${filename}`;
      imagesFolder?.file(filename, img.blob);
      bundleImages.push({
        index: img.index,
        filename,
        mimeType: img.mimeType,
        zipPath,
      });
      imageCount += 1;
    }

    const baseItem = buildComiketImportItem({
      tweet: merged.tweet,
      bookmark: merged.primaryBookmark,
      folderNames,
      tagNames,
      images: [],
    });

    bundleItems.push({
      ...baseItem,
      images: bundleImages,
    });
  }

  const payload: ComiketBundlePayload = {
    source: 'markvault-x',
    targetEvent: (params.targetEvent ?? '').trim(),
    exportedAt: new Date().toISOString(),
    items: bundleItems,
  };

  zip.file('bundle.json', JSON.stringify(payload, null, 2));

  const blob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  return {
    blob,
    payload,
    itemCount: bundleItems.length,
    imageCount,
  };
}

export async function exportComiketBundleZip(
  params: {
    items: MergedBookmarkItem[];
    folderMap: Map<string, Folder>;
    tagMap: Map<string, Tag>;
    scopeSlug: string;
    targetEvent?: string;
    onProgress?: (current: number, total: number) => void;
  },
  deps?: Pick<ComiketBridgeDeps, 'database' | 'fetchFn' | 'readVaultFileFn'>,
): Promise<{ itemCount: number; imageCount: number; filename: string }> {
  const result = await buildComiketBundleZip(params, deps);
  const dateStr = new Date().toISOString().slice(0, 10);
  const slug = sanitizeFilenameSlug(params.targetEvent || params.scopeSlug);
  const filename = `markvaultx-comiket-bundle-${slug}-${dateStr}.zip`;
  triggerBlobDownload(result.blob, filename);
  return {
    itemCount: result.itemCount,
    imageCount: result.imageCount,
    filename,
  };
}
