import 'fake-indexeddb/auto';
import JSZip from 'jszip';
import { describe, expect, it, vi } from 'vitest';
import { MarkVaultDB } from '../../db/dexie';
import { SHARED_ACCOUNT_ID, type Folder, type MergedBookmarkItem, type Tag } from '../../types';
import { buildComiketBundleZip, type ComiketBundlePayload } from '../utils/comiketBundleZip';

describe('comiketBundleZip', () => {
  it('builds a ZIP with bundle.json and images/ files without base64 bloat in JSON', async () => {
    const dbName = `ComiketZip_${Math.random().toString(36).slice(2)}`;
    const testDb = new MarkVaultDB(dbName);
    try {
      const folderMap = new Map<string, Folder>([
        [
          'f1',
          {
            id: 'f1',
            accountId: SHARED_ACCOUNT_ID,
            name: 'お品書き',
            color: '#3B82F6',
            autoVaultMedia: false,
            autoSendToComiket: true,
            order: 0,
            createdAt: 1000,
          },
        ],
      ]);
      const tagMap = new Map<string, Tag>([
        [
          't1',
          {
            id: 't1',
            accountId: SHARED_ACCOUNT_ID,
            name: '新刊',
            color: '#10B981',
            order: 0,
            createdAt: 1000,
          },
        ],
      ]);

      const mergedItem: MergedBookmarkItem = {
        tweet: {
          id: '9001',
          url: 'https://x.com/circle_zip/status/9001',
          author: {
            id: 'u9001',
            name: 'ZipCircle',
            handle: 'circle_zip',
            avatarUrl: '',
          },
          text: '冬コミお品書き',
          media: [
            {
              index: 0,
              type: 'photo',
              url: 'https://pbs.twimg.com/media/menu.png',
              thumbnailUrl: 'https://pbs.twimg.com/media/menu.png',
              width: 1000,
              height: 1400,
            },
          ],
          hasMedia: true,
          hasThread: false,
          createdAt: 1730000000000,
          fetchedAt: 1730000000000,
        },
        bookmarks: [
          {
            accountId: 'acc1',
            tweetId: '9001',
            bookmarkedAt: 1730001000000,
            folderIds: ['f1'],
            tagIds: ['t1'],
            note: '東1 A-01a',
            isReviewed: true,
            status: 'active',
            updatedAt: 1730001000000,
          },
        ],
        primaryBookmark: {
          accountId: 'acc1',
          tweetId: '9001',
          bookmarkedAt: 1730001000000,
          folderIds: ['f1'],
          tagIds: ['t1'],
          note: '東1 A-01a',
          isReviewed: true,
          status: 'active',
          updatedAt: 1730001000000,
        },
        accountIds: ['acc1'],
        latestBookmarkedAt: 1730001000000,
        latestSortIndex: null,
        latestUpdatedAt: 1730001000000,
        vaultSavedAt: null,
        vaultMediaCount: 0,
        isFullyVaulted: false,
        effectiveReviewed: true,
      };

      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const fetchFn = vi.fn(async () =>
        new Response(pngBytes, {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        }),
      ) as unknown as typeof fetch;

      const built = await buildComiketBundleZip(
        {
          items: [mergedItem],
          folderMap,
          tagMap,
          targetEvent: 'C108',
        },
        { database: testDb, fetchFn },
      );

      expect(built.itemCount).toBe(1);
      expect(built.imageCount).toBe(1);

      const loaded = await JSZip.loadAsync(built.blob);
      const bundleEntry = loaded.file('bundle.json');
      expect(bundleEntry).not.toBeNull();

      const parsed = JSON.parse(await bundleEntry!.async('string')) as ComiketBundlePayload;
      expect(parsed.source).toBe('markvault-x');
      expect(parsed.targetEvent).toBe('C108');
      expect(parsed.items).toHaveLength(1);
      expect(parsed.items[0].platform).toBe('x');
      expect(parsed.items[0].sourceUrl).toBe('https://x.com/circle_zip/status/9001');
      expect(parsed.items[0].authorHandle).toBe('circle_zip');
      expect(parsed.items[0].folders).toEqual(['お品書き']);
      expect(parsed.items[0].tags).toEqual(['新刊']);
      expect(parsed.items[0].images).toEqual([
        {
          index: 0,
          filename: 'circle_zip_9001_0.png',
          mimeType: 'image/png',
          zipPath: 'images/circle_zip_9001_0.png',
        },
      ]);

      const imgEntry = loaded.file('images/circle_zip_9001_0.png');
      expect(imgEntry).not.toBeNull();
      const extracted = await imgEntry!.async('uint8array');
      expect(Array.from(extracted)).toEqual(Array.from(pngBytes));
    } finally {
      await testDb.delete();
    }
  });
});
