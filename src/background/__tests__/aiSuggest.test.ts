import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearAiSuggestionCache,
  normalizeLocalAiBaseUrl,
  parseAiSuggestionJson,
  runAiSuggestForTweet,
} from '../aiSuggest';
import type { AiSuggestSettings, Folder, Tag, TweetEntity } from '../../types';

const sampleFolders: Folder[] = [
  {
    id: 'f1',
    accountId: '__shared__',
    name: 'デザイン',
    color: '#3B82F6',
    autoVaultMedia: false,
    autoSendToComiket: false,
    order: 0,
    createdAt: 1000,
  },
  {
    id: 'f2',
    accountId: '__shared__',
    name: '開発',
    color: '#10B981',
    autoVaultMedia: false,
    autoSendToComiket: false,
    order: 1,
    createdAt: 1001,
  },
];

const sampleTags: Tag[] = [
  {
    id: 't1',
    accountId: '__shared__',
    name: 'Figma',
    color: '#3B82F6',
    createdAt: 1000,
  },
  {
    id: 't2',
    accountId: '__shared__',
    name: 'React',
    color: '#10B981',
    createdAt: 1001,
  },
];

const sampleTweet: TweetEntity = {
  id: '9000000000000000001',
  url: 'https://x.com/dev/status/9000000000000000001',
  author: { id: 'u1', name: 'Dev', handle: 'dev', avatarUrl: '' },
  text: 'FigmaのコンポーネントをReactへ変換する新しいプラグインを試してみた',
  media: [],
  hasMedia: false,
  hasThread: false,
  createdAt: 1700000000000,
  fetchedAt: 1700000000000,
};

describe('aiSuggest', () => {
  beforeEach(() => {
    clearAiSuggestionCache();
  });

  it('normalizes local OpenAI-compatible base URLs', () => {
    expect(normalizeLocalAiBaseUrl('http://localhost:11434')).toBe(
      'http://localhost:11434/v1',
    );
    expect(normalizeLocalAiBaseUrl('http://127.0.0.1:1234/v1/')).toBe(
      'http://127.0.0.1:1234/v1',
    );
  });

  it('parses fenced JSON, filters unknown IDs and low confidence picks', () => {
    const raw = [
      '```json',
      JSON.stringify({
        folders: [
          { id: 'f1', confidence: 0.9, reason: 'Figma関連' },
          { id: 'unknown_id', confidence: 0.99, reason: '存在しない' },
          { id: 'f2', confidence: 0.3, reason: '低確度' },
        ],
        tags: [
          { id: 't1', confidence: 0.95, reason: 'Figmaプラグイン' },
          { id: 't2', confidence: 0.8, reason: 'React変換' },
        ],
      }),
      '```',
    ].join('\n');

    const parsed = parseAiSuggestionJson(
      raw,
      new Set(['f1', 'f2']),
      new Set(['t1', 't2']),
    );
    expect(parsed.folders).toEqual([
      { id: 'f1', confidence: 0.9, reason: 'Figma関連' },
    ]);
    expect(parsed.tags).toHaveLength(2);
    expect(parsed.tags[0].id).toBe('t1');
  });

  it('calls Gemini Interactions API and caches results per tweet and taxonomy', async () => {
    const settings: AiSuggestSettings = {
      provider: 'gemini',
      triggerMode: 'auto',
      geminiApiKey: 'test-key',
      geminiModel: 'gemini-3.5-flash-lite',
      localBaseUrl: 'http://localhost:11434/v1',
      localModel: '',
    };

    const fetchFn = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'int_1',
          status: 'completed',
          steps: [
            {
              type: 'model_output',
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    folders: [{ id: 'f1', confidence: 0.88, reason: 'UIデザイン' }],
                    tags: [{ id: 't1', confidence: 0.94, reason: 'Figma解説' }],
                  }),
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const first = await runAiSuggestForTweet({
      tweet: sampleTweet,
      folders: sampleFolders,
      tags: sampleTags,
      settings,
      fetchFn,
    });
    expect(first?.folders[0].id).toBe('f1');
    expect(first?.tags[0].id).toBe('t1');
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // 2回目はキャッシュヒットし通信しない
    const second = await runAiSuggestForTweet({
      tweet: sampleTweet,
      folders: sampleFolders,
      tags: sampleTags,
      settings,
      fetchFn,
    });
    expect(second).toEqual(first);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('supports OpenAI-compatible local LLM endpoints with fallback retry when response_format is unsupported', async () => {
    const settings: AiSuggestSettings = {
      provider: 'openai_compatible',
      triggerMode: 'auto',
      geminiApiKey: '',
      geminiModel: 'gemini-3.5-flash-lite',
      localBaseUrl: 'http://localhost:11434',
      localModel: 'gemma3:4b',
    };

    let callCount = 0;
    const fetchFn = vi.fn(async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response('response_format unsupported', { status: 400 });
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '{"folders":[{"id":"f2","confidence":0.85,"reason":"開発プラグイン"}],"tags":[{"id":"t2","confidence":0.9,"reason":"React連携"}]}',
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const res = await runAiSuggestForTweet({
      tweet: sampleTweet,
      folders: sampleFolders,
      tags: sampleTags,
      settings,
      fetchFn,
    });
    expect(callCount).toBe(2);
    expect(res?.folders[0].id).toBe('f2');
    expect(res?.tags[0].id).toBe('t2');
  });

  it('injects Karakeep-style RAG similar examples and author history into prompt and supports Browser Built-in AI (LanguageModel)', async () => {
    const promptSpy = vi.fn(async (promptText: string) => {
      expect(promptText).toContain('【投稿者の過去分類傾向】');
      expect(promptText).toContain('【類似する過去ブックマークの分類例（既存語彙再利用の参考）】');
      expect(promptText).toContain('Figmaコンポーネント変換メモ');
      return JSON.stringify({
        folders: [{ id: 'f1', confidence: 0.91, reason: 'Figma関連' }],
        tags: [{ id: 't1', confidence: 0.93, reason: '既存タグ再利用' }],
      });
    });
    const destroySpy = vi.fn();
    const createSpy = vi.fn(async () => ({
      prompt: promptSpy,
      destroy: destroySpy,
    }));
    const g = globalThis as unknown as {
      LanguageModel?: {
        availability: () => Promise<string>;
        create: typeof createSpy;
      };
    };
    const prevLanguageModel = g.LanguageModel;
    g.LanguageModel = {
      availability: async () => 'available',
      create: createSpy,
    };

    try {
      const settings: AiSuggestSettings = {
        provider: 'browser_builtin',
        triggerMode: 'auto',
        geminiApiKey: '',
        geminiModel: 'gemini-3.5-flash-lite',
        localBaseUrl: 'http://localhost:11434/v1',
        localModel: '',
      };
      const res = await runAiSuggestForTweet({
        tweet: sampleTweet,
        folders: sampleFolders,
        tags: sampleTags,
        settings,
        ragContext: {
          candidateFolders: sampleFolders,
          candidateTags: sampleTags,
          authorHistorySummary: '@dev の過去分類 (3件): フォルダ: デザイン(2件) / タグ: #Figma(3件)',
          similarExamples: [
            {
              tweetId: 'past_1',
              authorHandle: 'dev',
              textSnippet: 'Figmaコンポーネント変換メモ',
              folderNames: ['デザイン'],
              tagNames: ['Figma'],
              similarity: 0.88,
            },
          ],
        },
      });
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(promptSpy).toHaveBeenCalledTimes(1);
      expect(destroySpy).toHaveBeenCalledTimes(1);
      expect(res?.folders[0].id).toBe('f1');
      expect(res?.tags[0].id).toBe('t1');
    } finally {
      g.LanguageModel = prevLanguageModel;
    }
  });
});
