import type { TweetMediaItem } from '../types';

const VAULT_DIR_NAME = 'vault';

export function isOpfsSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.storage) &&
    typeof navigator.storage.getDirectory === 'function'
  );
}

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
};

export function getExtensionFromMedia(
  mimeType: string,
  url: string,
  mediaType: TweetMediaItem['type'],
): string {
  const cleanMime = mimeType.split(';')[0].trim().toLowerCase();
  if (cleanMime && MIME_TO_EXT[cleanMime]) {
    return MIME_TO_EXT[cleanMime];
  }

  try {
    const parsed = new URL(url);
    const formatParam = parsed.searchParams.get('format')?.toLowerCase();
    if (formatParam && /^[a-z0-9]{2,5}$/.test(formatParam)) {
      return formatParam === 'jpeg' ? 'jpg' : formatParam;
    }
    const extMatch = parsed.pathname.match(/\.([a-zA-Z0-9]{2,5})$/);
    if (extMatch) {
      const ext = extMatch[1].toLowerCase();
      return ext === 'jpeg' ? 'jpg' : ext;
    }
  } catch {
    // ignore URL parse errors (e.g. data URL)
  }

  return mediaType === 'video' || mediaType === 'animated_gif' ? 'mp4' : 'jpg';
}

function resolveVaultFileName(opfsPath: string): string {
  const normalized = opfsPath.replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? normalized;
}

async function getVaultDirectory(create = false): Promise<FileSystemDirectoryHandle> {
  if (!isOpfsSupported()) {
    throw new Error('OPFS (navigator.storage.getDirectory) is not supported.');
  }
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(VAULT_DIR_NAME, { create });
}

export async function writeVaultFile(
  opfsPath: string,
  blob: Blob,
): Promise<number> {
  const dir = await getVaultDirectory(true);
  const fileName = resolveVaultFileName(opfsPath);
  const fileHandle = await dir.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(blob);
  } finally {
    await writable.close();
  }
  return blob.size;
}

export async function readVaultFile(opfsPath: string): Promise<File | null> {
  if (!isOpfsSupported()) return null;
  try {
    const dir = await getVaultDirectory(false);
    const fileName = resolveVaultFileName(opfsPath);
    const fileHandle = await dir.getFileHandle(fileName, { create: false });
    return await fileHandle.getFile();
  } catch {
    return null;
  }
}

export async function deleteVaultFile(opfsPath: string): Promise<void> {
  if (!isOpfsSupported()) return;
  try {
    const dir = await getVaultDirectory(false);
    const fileName = resolveVaultFileName(opfsPath);
    await dir.removeEntry(fileName);
  } catch {
    // ignore NotFoundError
  }
}

export interface VaultFileEntry {
  name: string;
  opfsPath: string;
  sizeBytes: number;
}

export async function listVaultFiles(): Promise<VaultFileEntry[]> {
  if (!isOpfsSupported()) return [];
  try {
    const dir = await getVaultDirectory(false);
    const iter = (
      dir as unknown as {
        entries?: () => AsyncIterableIterator<[string, FileSystemHandle]>;
      }
    ).entries?.();
    if (!iter) return [];

    const results: VaultFileEntry[] = [];
    for await (const [name, handle] of iter) {
      if (handle.kind !== 'file') continue;
      try {
        const file = await (handle as FileSystemFileHandle).getFile();
        results.push({
          name,
          opfsPath: `${VAULT_DIR_NAME}/${name}`,
          sizeBytes: file.size,
        });
      } catch {
        // ignore unreadable entries
      }
    }
    return results;
  } catch {
    return [];
  }
}
