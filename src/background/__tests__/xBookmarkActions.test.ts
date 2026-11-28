import { describe, expect, it, vi } from 'vitest';
import {
  extractDeleteBookmarkQueryIdFromScript,
  requestUnbookmarkOnX,
} from '../xBookmarkActions';

describe('xBookmarkActions', () => {
  it('extracts DeleteBookmark queryId from bundle scripts regardless of key order', () => {
    const pattern1 =
      'e.exports={queryId:"AbCdEf123456",operationName:"DeleteBookmark",operationType:"mutation"}';
    expect(extractDeleteBookmarkQueryIdFromScript(pattern1)).toBe('AbCdEf123456');

    const pattern2 =
      "e.exports={operationName:'DeleteBookmark',queryId:'XyZ987_654-321'}";
    expect(extractDeleteBookmarkQueryIdFromScript(pattern2)).toBe('XyZ987_654-321');

    expect(extractDeleteBookmarkQueryIdFromScript('operationName:"Bookmarks"')).toBeNull();
  });

  it('returns no_x_tab when no X tabs are open and skips sample accounts', async () => {
    const sampleRes = await requestUnbookmarkOnX({
      tweetIds: ['100'],
      expectedAccountId: 'sample_acc_1',
    });
    expect(sampleRes).toEqual({ ok: true, succeededIds: [], failedIds: [] });

    const noTabRes = await requestUnbookmarkOnX(
      { tweetIds: ['100', '200', '100'], expectedAccountId: '12345' },
      { queryTabsFn: async () => [] },
    );
    expect(noTabRes.ok).toBe(false);
    expect(noTabRes.reason).toBe('no_x_tab');
    expect(noTabRes.failedIds).toEqual(['100', '200']);
  });

  it('prefers /i/bookmarks tab, forwards command, caches discovered queryId, and handles mismatch', async () => {
    const saveCachedQidFn = vi.fn(async () => {});
    const sendTabMessageFn = vi.fn(async () => ({
      ok: true,
      succeededIds: ['100', '200'],
      failedIds: [],
      discoveredQueryId: 'FreshQid_999',
    }));

    const res = await requestUnbookmarkOnX(
      { tweetIds: ['100', '200'], expectedAccountId: '98765' },
      {
        queryTabsFn: async () =>
          [
            { id: 10, active: false, url: 'https://x.com/home' },
            { id: 20, active: false, url: 'https://x.com/i/bookmarks' },
          ] as chrome.tabs.Tab[],
        sendTabMessageFn,
        getCachedQidFn: async () => 'OldQid_111',
        saveCachedQidFn,
      },
    );

    expect(sendTabMessageFn).toHaveBeenCalledWith(20, {
      type: 'EXECUTE_X_UNBOOKMARK',
      tweetIds: ['100', '200'],
      expectedAccountId: '98765',
      cachedQueryId: 'OldQid_111',
    });
    expect(saveCachedQidFn).toHaveBeenCalledWith('FreshQid_999');
    expect(res).toEqual({
      ok: true,
      succeededIds: ['100', '200'],
      failedIds: [],
      reason: undefined,
      error: undefined,
    });

    const mismatchRes = await requestUnbookmarkOnX(
      { tweetIds: ['300'], expectedAccountId: '98765' },
      {
        queryTabsFn: async () =>
          [{ id: 10, active: true, url: 'https://x.com/home' }] as chrome.tabs.Tab[],
        sendTabMessageFn: async () => ({
          ok: false,
          succeededIds: [],
          failedIds: ['300'],
          reason: 'account_mismatch',
          error: 'ログイン中アカウントが異なります',
        }),
        getCachedQidFn: async () => null,
        saveCachedQidFn,
      },
    );
    expect(mismatchRes.ok).toBe(false);
    expect(mismatchRes.reason).toBe('account_mismatch');
    expect(mismatchRes.failedIds).toEqual(['300']);
  });
});
