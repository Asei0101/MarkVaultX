import JSZip from 'jszip';
import { describe, expect, it, vi } from 'vitest';
import { buildMediaZipBlob, MediaZipAbortError } from '../utils/mediaExport';
import type { TweetEntity } from '../../types';

describe('mediaExport', () => {
  it('bundles multiple tweet media into a ZIP with formatted filenames', async () => {
    const tweets: TweetEntity[] = [
      {
        id: '2118641103071273016',
        url: 'https://x.com/sak/status/2118641103071273016',
        author: { id: '1', name: 'Sak', handle: 'mimmi_sak', avatarUrl: '' },
        text: 'Post 1',
        media: [
          {
            index: 0,
            type: 'photo',
            url: 'https://pbs.twimg.com/a.jpg',
            thumbnailUrl: 'https://pbs.twimg.com/a.jpg',
          },
          {
            index: 1,
            type: 'video',
            url: 'https://video.twimg.com/b.mp4',
            thumbnailUrl: 'https://pbs.twimg.com/b.jpg',
          },
        ],
        hasMedia: true,
        hasThread: false,
        createdAt: 1700000000000,
        fetchedAt: 1700000000000,
      },
      {
        id: '2118641103071273999',
        url: 'https://x.com/other/status/2118641103071273999',
        author: { id: '2', name: 'Other', handle: 'other_user', avatarUrl: '' },
        text: 'Post 2',
        media: [
          {
            index: 0,
            type: 'photo',
            url: 'https://pbs.twimg.com/c.png',
            thumbnailUrl: 'https://pbs.twimg.com/c.png',
          },
        ],
        hasMedia: true,
        hasThread: false,
        createdAt: 1700000001000,
        fetchedAt: 1700000001000,
      },
    ];

    const progressEvents: Array<[number, number]> = [];
    const { blob, fileCount, failedCount } = await buildMediaZipBlob(tweets, {
      onProgress: (done, total) => progressEvents.push([done, total]),
      resolveBlobFn: async (tweet, media) => {
        if (tweet.id === '2118641103071273999') return null; // 1件失敗ケース
        const ext = media.type === 'video' ? 'mp4' : 'jpg';
        return {
          blob: new Blob([`payload-${tweet.id}-${media.index}`]),
          mimeType: media.type === 'video' ? 'video/mp4' : 'image/jpeg',
          ext,
          source: 'vault',
        };
      },
    });

    expect(fileCount).toBe(2);
    expect(failedCount).toBe(1);
    expect(progressEvents).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);

    const loaded = await JSZip.loadAsync(await blob.arrayBuffer());
    const names = Object.keys(loaded.files).sort();
    expect(names).toEqual([
      'mimmi_sak_2118641103071273016_0.jpg',
      'mimmi_sak_2118641103071273016_1.mp4',
    ]);

    const content0 = await loaded.files['mimmi_sak_2118641103071273016_0.jpg'].async(
      'string',
    );
    expect(content0).toBe('payload-2118641103071273016-0');
  });

  it('aborts cleanly before collection, mid-collection, and during ZIP compression', async () => {
    const tweets: TweetEntity[] = [
      {
        id: '100',
        url: 'https://x.com/u/status/100',
        author: { id: '1', name: 'U', handle: 'user_a', avatarUrl: '' },
        text: 'post 1',
        media: [
          {
            index: 0,
            type: 'photo',
            url: 'https://pbs.twimg.com/1.jpg',
            thumbnailUrl: 'https://pbs.twimg.com/1.jpg',
          },
          {
            index: 1,
            type: 'photo',
            url: 'https://pbs.twimg.com/2.jpg',
            thumbnailUrl: 'https://pbs.twimg.com/2.jpg',
          },
        ],
        hasMedia: true,
        hasThread: false,
        createdAt: 1700000000000,
        fetchedAt: 1700000000000,
      },
    ];

    // 1. 事前 abort 済みなら resolveBlobFn を1度も呼ばず即中止
    const preAborted = new AbortController();
    preAborted.abort();
    const neverCalledSpy = vi.fn();
    await expect(
      buildMediaZipBlob(tweets, {
        signal: preAborted.signal,
        resolveBlobFn: neverCalledSpy,
      }),
    ).rejects.toBeInstanceOf(MediaZipAbortError);
    expect(neverCalledSpy).not.toHaveBeenCalled();

    // 2. 収集途中で abort したら残りのメディアは処理しない
    const midController = new AbortController();
    const resolveSpy = vi.fn(async () => {
      midController.abort();
      return {
        blob: new Blob(['img']),
        mimeType: 'image/jpeg',
        ext: 'jpg',
        source: 'vault' as const,
      };
    });
    await expect(
      buildMediaZipBlob(tweets, {
        signal: midController.signal,
        resolveBlobFn: resolveSpy,
      }),
    ).rejects.toBeInstanceOf(MediaZipAbortError);
    expect(resolveSpy).toHaveBeenCalledTimes(1);

    // 3. ZIP圧縮中（onCompressProgress内）で abort したら中断される
    const compressController = new AbortController();
    await expect(
      buildMediaZipBlob(tweets, {
        signal: compressController.signal,
        onCompressProgress: () => {
          compressController.abort();
        },
        resolveBlobFn: async () => ({
          blob: new Blob([new Uint8Array(1024).fill(65)]),
          mimeType: 'image/jpeg',
          ext: 'jpg',
          source: 'vault' as const,
        }),
      }),
    ).rejects.toBeInstanceOf(MediaZipAbortError);
  });
});
