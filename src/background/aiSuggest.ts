import type {
  AiSuggestSettings,
  Folder,
  Tag,
  TweetEntity,
} from '../types';
import type {
  AiRagContext,
  AiSuggestionPick,
  AiSuggestionResult,
} from '../dashboard/utils/orgRecommendations';

export const GEMINI_SUGGEST_MODELS = [
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite（最速・低コスト・推奨）',
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen（高精度バランス）',
  },
  {
    id: 'gemini-3.1-flash-lite',
    label: 'Gemini 3.1 Flash-Lite（軽量）',
  },
] as const;

export interface AiHealthCheckResult {
  ok: boolean;
  provider: AiSuggestSettings['provider'];
  model?: string;
  availableModels?: string[];
  latencyMs?: number;
  error?: string;
}

const GEMINI_INTERACTIONS_ENDPOINT =
  'https://generativelanguage.googleapis.com/v1/interactions';

const AI_SUGGEST_JSON_SCHEMA = {
  type: 'object',
  properties: {
    folders: {
      type: 'array',
      maxItems: 3,
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          confidence: { type: 'number' },
          reason: { type: 'string' },
        },
        required: ['id', 'confidence', 'reason'],
      },
    },
    tags: {
      type: 'array',
      maxItems: 5,
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          confidence: { type: 'number' },
          reason: { type: 'string' },
        },
        required: ['id', 'confidence', 'reason'],
      },
    },
  },
  required: ['folders', 'tags'],
};

const MAX_AI_CACHE_ENTRIES = 300;
const aiSuggestionCache = new Map<string, AiSuggestionResult>();
const inFlightRequests = new Map<string, Promise<AiSuggestionResult | null>>();

export function clearAiSuggestionCache(): void {
  aiSuggestionCache.clear();
}

interface BrowserLanguageModelSession {
  prompt(
    input: string,
    options?: { responseConstraint?: Record<string, unknown> },
  ): Promise<string>;
  destroy?: () => void;
}

interface BrowserLanguageModelFactory {
  availability?: (options?: Record<string, unknown>) => Promise<string>;
  create(
    options?: Record<string, unknown>,
  ): Promise<BrowserLanguageModelSession>;
}

function getBrowserLanguageModelFactory(): BrowserLanguageModelFactory | null {
  const g = globalThis as unknown as {
    LanguageModel?: BrowserLanguageModelFactory;
    ai?: { languageModel?: BrowserLanguageModelFactory };
  };
  if (g.LanguageModel && typeof g.LanguageModel.create === 'function') {
    return g.LanguageModel;
  }
  if (g.ai?.languageModel && typeof g.ai.languageModel.create === 'function') {
    return g.ai.languageModel;
  }
  return null;
}

export async function checkBrowserBuiltinAiAvailability(): Promise<{
  available: boolean;
  status: string;
  message: string;
}> {
  const factory = getBrowserLanguageModelFactory();
  if (!factory) {
    return {
      available: false,
      status: 'unavailable',
      message:
        'このブラウザ環境では Built-in Prompt API（Gemini Nano / Edge Aion Instruct）が利用できません',
    };
  }
  try {
    if (typeof factory.availability === 'function') {
      const status = await factory.availability({
        expectedInputs: [{ type: 'text', languages: ['ja'] }],
        expectedOutputs: [{ type: 'text', languages: ['ja'] }],
      });
      if (status === 'available' || status === 'readily') {
        return {
          available: true,
          status,
          message: 'ブラウザ内蔵AI（Prompt API）は利用可能です',
        };
      }
      if (status === 'downloadable' || status === 'downloading' || status === 'after-download') {
        return {
          available: true,
          status,
          message:
            '初回実行時にブラウザ内蔵AIモデルが自動ダウンロードされます（要空き容量）',
        };
      }
      return {
        available: false,
        status,
        message: `ブラウザ内蔵AIは利用不可です (status: ${status})`,
      };
    }
    return {
      available: true,
      status: 'available',
      message: 'ブラウザ内蔵AI（Prompt API）が検出されました',
    };
  } catch (err) {
    return {
      available: false,
      status: 'error',
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export function isAiSuggestConfigured(settings?: AiSuggestSettings): boolean {
  if (!settings || settings.provider === 'off') return false;
  if (settings.provider === 'browser_builtin') return true;
  if (settings.provider === 'gemini') {
    return settings.geminiApiKey.trim().length > 0;
  }
  if (settings.provider === 'openai_compatible') {
    return (
      settings.localBaseUrl.trim().length > 0 &&
      settings.localModel.trim().length > 0
    );
  }
  return false;
}

export function normalizeLocalAiBaseUrl(raw: string): string {
  const trimmed = (raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return 'http://localhost:11434/v1';
  if (/\/v1$/i.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (!parsed.pathname || parsed.pathname === '/') {
      return `${parsed.origin}/v1`;
    }
    return trimmed;
  } catch {
    return trimmed;
  }
}

export function getAiOriginPattern(settings: AiSuggestSettings): string | null {
  if (settings.provider === 'gemini') {
    return 'https://generativelanguage.googleapis.com/*';
  }
  if (settings.provider === 'openai_compatible') {
    try {
      const parsed = new URL(normalizeLocalAiBaseUrl(settings.localBaseUrl));
      return `${parsed.protocol}//${parsed.hostname}/*`;
    } catch {
      return null;
    }
  }
  return null;
}

export async function requestAiHostPermission(
  settings: AiSuggestSettings,
): Promise<boolean> {
  const origin = getAiOriginPattern(settings);
  if (!origin) return false;
  if (typeof chrome === 'undefined' || !chrome.permissions) {
    return true;
  }
  try {
    const already = await chrome.permissions.contains({ origins: [origin] });
    if (already) return true;
    return await chrome.permissions.request({ origins: [origin] });
  } catch {
    // すでに host_permissions に含まれているか、テスト環境等
    return true;
  }
}

function buildTaxonomyHash(
  folders: readonly Folder[],
  tags: readonly Tag[],
): string {
  const fSig = folders
    .map((f) => `${f.id}:${f.name}:${(f.keywords ?? []).join(',')}`)
    .join('|');
  const tSig = tags
    .map((t) => `${t.id}:${t.name}:${(t.keywords ?? []).join(',')}`)
    .join('|');
  // 軽量ハッシュ
  const combined = `${fSig}##${tSig}`;
  let h = 2166136261;
  for (let i = 0; i < combined.length; i += 1) {
    h ^= combined.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function buildCacheKey(
  tweetId: string,
  settings: AiSuggestSettings,
  folders: readonly Folder[],
  tags: readonly Tag[],
): string {
  const model =
    settings.provider === 'browser_builtin'
      ? 'browser-prompt-api'
      : settings.provider === 'gemini'
        ? settings.geminiModel || 'gemini-3.5-flash-lite'
        : `${normalizeLocalAiBaseUrl(settings.localBaseUrl)}::${settings.localModel}`;
  return `${settings.provider}|${model}|${tweetId}|${buildTaxonomyHash(folders, tags)}`;
}

export function getCachedAiSuggestion(
  tweetId: string,
  settings: AiSuggestSettings,
  folders: readonly Folder[],
  tags: readonly Tag[],
): AiSuggestionResult | null {
  if (!isAiSuggestConfigured(settings)) return null;
  const key = buildCacheKey(tweetId, settings, folders, tags);
  return aiSuggestionCache.get(key) ?? null;
}

function setCachedAiSuggestion(key: string, value: AiSuggestionResult): void {
  aiSuggestionCache.delete(key);
  aiSuggestionCache.set(key, value);
  if (aiSuggestionCache.size > MAX_AI_CACHE_ENTRIES) {
    const oldest = aiSuggestionCache.keys().next().value;
    if (oldest !== undefined) aiSuggestionCache.delete(oldest);
  }
}

const SYSTEM_INSTRUCTION = [
  'あなたは X (Twitter) ブックマーク整理の専門分類アシスタントです。',
  '与えられたポストの【本文の内容】を最優先に意味理解し、ユーザーの既存フォルダ一覧・既存タグ一覧の中から本当にふさわしい候補だけを厳選してJSONで返してください。',
  'ルール:',
  '1. 必ず候補リストに存在する id のみを選び、存在しないIDや新しい名前を作らないこと。',
  '2. 本文のトピック・意図・対象を最優先し、関連性が薄い候補や無理やり当てはめた候補は出力しないこと（該当なしなら空配列）。',
  '3. 類似する過去ブックマークの分類例が与えられた場合、ユーザーの既存タグ付け方針（略称・愛称・ジャンル区分など）の参考として再利用し、無関係な例は無視すること。',
  '4. folders は最大3件、tags は最大5件、confidence は 0.0〜1.0 の数値（0.55未満は出力しない）。',
  '5. reason は15文字以内の簡潔な日本語（例: "Figmaプラグインの解説", "コミケ新刊のお品書き"）。',
  '6. 出力は純粋な JSON オブジェクト {"folders":[...],"tags":[...]} のみとすること。',
].join('\n');

export function buildUserPrompt(
  tweet: TweetEntity,
  folders: readonly Folder[],
  tags: readonly Tag[],
  ragContext?: AiRagContext,
): string {
  const mediaDesc =
    tweet.media.length > 0
      ? tweet.media.map((m) => m.type).join(', ')
      : 'なし';

  const effectiveFolders =
    ragContext && ragContext.candidateFolders.length > 0
      ? ragContext.candidateFolders
      : folders.slice(0, 120);
  const effectiveTags =
    ragContext && ragContext.candidateTags.length > 0
      ? ragContext.candidateTags
      : tags.slice(0, 180);

  const folderLines = effectiveFolders.map((f) => {
    const kw = f.keywords?.length ? ` (関連語: ${f.keywords.join(', ')})` : '';
    return `- id: "${f.id}" | 名前: "${f.name}"${kw}`;
  });
  const tagLines = effectiveTags.map((t) => {
    const kw = t.keywords?.length ? ` (関連語: ${t.keywords.join(', ')})` : '';
    return `- id: "${t.id}" | 名前: "#${t.name}"${kw}`;
  });

  const sections: string[] = [
    '【対象ポスト】',
    `本文:\n${(tweet.text || '(本文なし)').slice(0, 1200)}`,
    `投稿者: ${tweet.author.name} (@${tweet.author.handle})`,
    `メディア: ${mediaDesc}`,
  ];
  if (tweet.quotedPost?.text) {
    sections.push(
      `引用ポスト (@${tweet.quotedPost.authorHandle}):\n${tweet.quotedPost.text.slice(0, 500)}`,
    );
  }

  if (ragContext?.authorHistorySummary) {
    sections.push('', '【投稿者の過去分類傾向】', ragContext.authorHistorySummary);
  }

  if (ragContext && ragContext.similarExamples.length > 0) {
    const exampleLines = ragContext.similarExamples.map((ex, idx) => {
      const labels: string[] = [];
      if (ex.folderNames.length > 0) {
        labels.push(`フォルダ: ${ex.folderNames.join(', ')}`);
      }
      if (ex.tagNames.length > 0) {
        labels.push(`タグ: ${ex.tagNames.map((n) => `#${n}`).join(', ')}`);
      }
      const simLabel =
        typeof ex.similarity === 'number'
          ? ` [類似度 ${Math.round(ex.similarity * 100)}%]`
          : '';
      return `${idx + 1}. @${ex.authorHandle}${simLabel}: "${ex.textSnippet}" => ${labels.join(' / ')}`;
    });
    sections.push(
      '',
      '【類似する過去ブックマークの分類例（既存語彙再利用の参考）】',
      ...exampleLines,
    );
  }

  sections.push(
    '',
    '【既存フォルダ候補】',
    folderLines.length > 0 ? folderLines.join('\n') : '(なし)',
    '',
    '【既存タグ候補】',
    tagLines.length > 0 ? tagLines.join('\n') : '(なし)',
  );

  return sections.join('\n');
}

function extractJsonTextFromModelOutput(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    return fenced[1].trim();
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

export function parseAiSuggestionJson(
  rawText: string,
  validFolderIds: ReadonlySet<string>,
  validTagIds: ReadonlySet<string>,
): AiSuggestionResult {
  const jsonText = extractJsonTextFromModelOutput(rawText);
  const parsed = JSON.parse(jsonText) as {
    folders?: unknown[];
    tags?: unknown[];
  };

  const sanitizePicks = (
    list: unknown,
    validIds: ReadonlySet<string>,
    maxCount: number,
  ): AiSuggestionPick[] => {
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    const out: AiSuggestionPick[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id.trim() : '';
      if (!id || !validIds.has(id) || seen.has(id)) continue;
      const confRaw =
        typeof rec.confidence === 'number'
          ? rec.confidence
          : Number(rec.confidence ?? 0.7);
      const confidence = Number.isFinite(confRaw)
        ? Math.max(0, Math.min(1, confRaw))
        : 0.7;
      if (confidence < 0.5) continue;
      const reason =
        typeof rec.reason === 'string' ? rec.reason.trim().slice(0, 40) : '';
      seen.add(id);
      out.push({ id, confidence, reason });
    }
    return out
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, maxCount);
  };

  return {
    folders: sanitizePicks(parsed?.folders, validFolderIds, 3),
    tags: sanitizePicks(parsed?.tags, validTagIds, 5),
  };
}

function extractTextFromGeminiInteraction(json: unknown): string {
  if (!json || typeof json !== 'object') return '';
  const rec = json as Record<string, unknown>;
  if (typeof rec.output_text === 'string' && rec.output_text.trim()) {
    return rec.output_text;
  }
  const steps = Array.isArray(rec.steps) ? rec.steps : [];
  const textParts: string[] = [];
  for (const step of steps) {
    if (!step || typeof step !== 'object') continue;
    const s = step as Record<string, unknown>;
    if (s.type !== 'model_output') continue;
    const content = Array.isArray(s.content) ? s.content : [];
    for (const part of content) {
      if (!part || typeof part !== 'object') continue;
      const p = part as Record<string, unknown>;
      if (p.type === 'text' && typeof p.text === 'string') {
        textParts.push(p.text);
      }
    }
  }
  if (textParts.length > 0) return textParts.join('');

  // outputs フィールド形式フォールバック
  const outputs = Array.isArray(rec.outputs) ? rec.outputs : [];
  for (const out of outputs) {
    if (out && typeof out === 'object') {
      const o = out as Record<string, unknown>;
      if (typeof o.text === 'string') textParts.push(o.text);
    }
  }
  return textParts.join('');
}

async function callGeminiSuggest(
  settings: AiSuggestSettings,
  prompt: string,
  fetchFn: typeof fetch,
): Promise<string> {
  const model = settings.geminiModel.trim() || 'gemini-3.5-flash-lite';
  const apiKey = settings.geminiApiKey.trim();
  const res = await fetchFn(GEMINI_INTERACTIONS_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      model,
      system_instruction: SYSTEM_INSTRUCTION,
      input: prompt,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: AI_SUGGEST_JSON_SCHEMA,
      },
      generation_config: {
        temperature: 0.1,
        max_output_tokens: 512,
      },
    }),
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(
      `Gemini API エラー (HTTP ${res.status})${errBody ? `: ${errBody.slice(0, 140)}` : ''}`,
    );
  }
  const json: unknown = await res.json();
  return extractTextFromGeminiInteraction(json);
}

async function callOpenAiCompatibleSuggest(
  settings: AiSuggestSettings,
  prompt: string,
  fetchFn: typeof fetch,
): Promise<string> {
  const baseUrl = normalizeLocalAiBaseUrl(settings.localBaseUrl);
  const endpoint = `${baseUrl}/chat/completions`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (settings.localApiKey?.trim()) {
    headers.Authorization = `Bearer ${settings.localApiKey.trim()}`;
  }

  const makeBody = (withJsonMode: boolean) =>
    JSON.stringify({
      model: settings.localModel.trim(),
      temperature: 0.1,
      max_tokens: 512,
      ...(withJsonMode ? { response_format: { type: 'json_object' } } : {}),
      messages: [
        { role: 'system', content: SYSTEM_INSTRUCTION },
        { role: 'user', content: prompt },
      ],
    });

  let res = await fetchFn(endpoint, {
    method: 'POST',
    headers,
    body: makeBody(true),
  });

  // response_format 非対応のローカルLLMサーバーの場合はプレーンモードで自動リトライ
  if (res.status === 400 || res.status === 422) {
    res = await fetchFn(endpoint, {
      method: 'POST',
      headers,
      body: makeBody(false),
    });
  }

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(
      `ローカルLLM API エラー (HTTP ${res.status})${errBody ? `: ${errBody.slice(0, 140)}` : ''}`,
    );
  }

  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return json.choices?.[0]?.message?.content ?? '';
}

async function callBrowserBuiltinSuggest(prompt: string): Promise<string> {
  const factory = getBrowserLanguageModelFactory();
  if (!factory) {
    throw new Error(
      'ブラウザ内蔵AI（Prompt API）がこの環境では利用できません',
    );
  }
  const session = await factory.create({
    expectedInputs: [{ type: 'text', languages: ['ja'] }],
    expectedOutputs: [{ type: 'text', languages: ['ja'] }],
    initialPrompts: [{ role: 'system', content: SYSTEM_INSTRUCTION }],
  });
  try {
    try {
      return await session.prompt(prompt, {
        responseConstraint: AI_SUGGEST_JSON_SCHEMA,
      });
    } catch {
      // responseConstraint 非対応ビルドへのフォールバック
      return await session.prompt(prompt);
    }
  } finally {
    session.destroy?.();
  }
}

export async function runAiSuggestForTweet(params: {
  tweet: TweetEntity;
  folders: readonly Folder[];
  tags: readonly Tag[];
  settings: AiSuggestSettings;
  ragContext?: AiRagContext;
  forceRefresh?: boolean;
  fetchFn?: typeof fetch;
}): Promise<AiSuggestionResult | null> {
  const {
    tweet,
    folders,
    tags,
    settings,
    ragContext,
    forceRefresh = false,
  } = params;
  if (!isAiSuggestConfigured(settings)) return null;
  if (folders.length === 0 && tags.length === 0) return null;

  const cacheKey = buildCacheKey(tweet.id, settings, folders, tags);
  if (!forceRefresh) {
    const cached = aiSuggestionCache.get(cacheKey);
    if (cached) return cached;
  }

  const existingFlight = inFlightRequests.get(cacheKey);
  if (existingFlight && !forceRefresh) {
    return existingFlight;
  }

  const fetchFn = params.fetchFn ?? fetch;
  const prompt = buildUserPrompt(tweet, folders, tags, ragContext);
  const validFolderIds = new Set(folders.map((f) => f.id));
  const validTagIds = new Set(tags.map((t) => t.id));

  const task = (async (): Promise<AiSuggestionResult | null> => {
    try {
      const rawText =
        settings.provider === 'browser_builtin'
          ? await callBrowserBuiltinSuggest(prompt)
          : settings.provider === 'gemini'
            ? await callGeminiSuggest(settings, prompt, fetchFn)
            : await callOpenAiCompatibleSuggest(settings, prompt, fetchFn);
      if (!rawText.trim()) return null;
      const result = parseAiSuggestionJson(
        rawText,
        validFolderIds,
        validTagIds,
      );
      setCachedAiSuggestion(cacheKey, result);
      return result;
    } catch (err) {
      console.warn('[MarkVault X] AI suggest failed:', err);
      return null;
    } finally {
      inFlightRequests.delete(cacheKey);
    }
  })();

  inFlightRequests.set(cacheKey, task);
  return task;
}

export async function testAiSuggestConnection(
  settings: AiSuggestSettings,
  fetchFn: typeof fetch = fetch,
): Promise<AiHealthCheckResult> {
  const startedAt = Date.now();
  if (settings.provider === 'off') {
    return { ok: false, provider: 'off', error: 'AI連携がOFFになっています' };
  }

  if (settings.provider === 'browser_builtin') {
    const check = await checkBrowserBuiltinAiAvailability();
    return check.available
      ? {
          ok: true,
          provider: 'browser_builtin',
          model: `Prompt API (${check.status})`,
          latencyMs: Date.now() - startedAt,
        }
      : {
          ok: false,
          provider: 'browser_builtin',
          error: check.message,
        };
  }

  if (settings.provider === 'gemini') {
    const apiKey = settings.geminiApiKey.trim();
    const model = settings.geminiModel.trim() || 'gemini-3.5-flash-lite';
    if (!apiKey) {
      return {
        ok: false,
        provider: 'gemini',
        error: 'Gemini API キーを入力してください',
      };
    }
    try {
      const res = await fetchFn(GEMINI_INTERACTIONS_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          model,
          input: 'Reply with OK.',
          store: false,
          generation_config: { max_output_tokens: 16 },
        }),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        return {
          ok: false,
          provider: 'gemini',
          model,
          error: `HTTP ${res.status}${body ? `: ${body.slice(0, 120)}` : ''}`,
        };
      }
      return {
        ok: true,
        provider: 'gemini',
        model,
        latencyMs: Date.now() - startedAt,
      };
    } catch (err) {
      return {
        ok: false,
        provider: 'gemini',
        model,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  // openai_compatible (Ollama / LM Studio 等)
  const baseUrl = normalizeLocalAiBaseUrl(settings.localBaseUrl);
  const headers: Record<string, string> = {};
  if (settings.localApiKey?.trim()) {
    headers.Authorization = `Bearer ${settings.localApiKey.trim()}`;
  }
  try {
    const modelsRes = await fetchFn(`${baseUrl}/models`, {
      method: 'GET',
      headers,
    });
    if (modelsRes.ok) {
      const json = (await modelsRes.json()) as {
        data?: Array<{ id?: string }>;
        models?: Array<{ name?: string; id?: string }>;
      };
      const ids = Array.isArray(json.data)
        ? json.data
            .map((m) => (typeof m.id === 'string' ? m.id : ''))
            .filter(Boolean)
        : Array.isArray(json.models)
          ? json.models
              .map((m) =>
                typeof m.id === 'string'
                  ? m.id
                  : typeof m.name === 'string'
                    ? m.name
                    : '',
              )
              .filter(Boolean)
          : [];
      return {
        ok: true,
        provider: 'openai_compatible',
        model: settings.localModel.trim() || ids[0],
        availableModels: ids.slice(0, 20),
        latencyMs: Date.now() - startedAt,
      };
    }
    return {
      ok: false,
      provider: 'openai_compatible',
      error: `モデル一覧取得失敗 (HTTP ${modelsRes.status})`,
    };
  } catch (err) {
    return {
      ok: false,
      provider: 'openai_compatible',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
