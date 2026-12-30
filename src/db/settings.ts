import type {
  AppSettings,
  CardHoverActionId,
  OrgSortMode,
  TagSortMode,
} from '../types';

const SETTINGS_KEY = 'markvault_app_settings';
const SETTINGS_UPDATED_AT_KEY = 'markvault_app_settings_updated_at';
const LAST_ACTIVE_ACCOUNT_KEY = 'markvault_last_active_account_id';
const TUTORIAL_COMPLETED_KEY = 'markvault_tutorial_completed';

export type SyncableAppSettings = Omit<AppSettings, 'folderSync'>;

export const DEFAULT_CARD_HOVER_ACTIONS: CardHoverActionId[] = [
  'reviewed',
  'download',
  'vault',
  'comiket',
  'archive',
  'hide',
  'open_x',
  'detail',
];

export const DEFAULT_APP_SETTINGS: AppSettings = {
  cardBadgeDisplayMode: 'hover',
  cardAlwaysShowMeta: false,
  cardAlwaysShowVaultBadge: false,
  showBadgesOnX: true,
  cardHoverActions: [...DEFAULT_CARD_HOVER_ACTIONS],
  cardHoverActionOrder: [...DEFAULT_CARD_HOVER_ACTIONS],
  showCardSelectCheckboxOnHover: false,
  cardHoverVideoSound: true,
  lightboxShowThumbnails: true,
  showMonthHeaders: true,
  tagFilterMode: 'and',
  folderSortMode: 'custom',
  tagSortMode: 'custom',
  defaultOrgCreationScope: 'shared',
  reviewedScope: 'shared',
  deleteFromXOnRemove: false,
  columnWidth: 'medium',
  columnCount: 'auto',
  downloadFilenameTemplate: '{author_handle}_{tweet_id}_{index}.{ext}',
  folderSync: {
    enabled: false,
    includeVaultMedia: false,
    autoSyncOnOpen: true,
    lastSyncedAt: null,
    folderName: '',
  },
  swipeSlotsByAccount: {},
  comiketIntegration: {
    enabled: false,
    baseUrl: 'http://localhost:3456',
    apiToken: '',
    defaultTargetEvent: '',
    showSentBadgeOnCard: true,
  },
  aiSuggest: {
    provider: 'off',
    triggerMode: 'auto',
    geminiApiKey: '',
    geminiModel: 'gemini-3.5-flash-lite',
    localBaseUrl: 'http://localhost:11434/v1',
    localModel: '',
    localApiKey: '',
  },
  localEmbedding: {
    enabled: false,
    modelId: 'onnx-community/ruri-v3-30m-ONNX',
    quantization: 'q8',
  },
};

function hasChromeStorage(): boolean {
  return (
    typeof chrome !== 'undefined' &&
    Boolean(chrome.storage) &&
    Boolean(chrome.storage.local)
  );
}

function hasLocalStorage(): boolean {
  return (
    typeof localStorage !== 'undefined' &&
    typeof localStorage.getItem === 'function' &&
    typeof localStorage.setItem === 'function'
  );
}

export async function getAppSettings(): Promise<AppSettings> {
  if (hasChromeStorage()) {
    const result = await chrome.storage.local.get(SETTINGS_KEY);
    const stored = result[SETTINGS_KEY] as Partial<AppSettings> | undefined;
    return mergeWithDefaults(stored);
  }

  if (hasLocalStorage()) {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        return mergeWithDefaults(JSON.parse(raw) as Partial<AppSettings>);
      }
    } catch {
      // ignore parse errors
    }
  }
  return structuredClone(DEFAULT_APP_SETTINGS);
}

export async function getSettingsUpdatedAt(): Promise<number> {
  if (hasChromeStorage()) {
    const result = await chrome.storage.local.get(SETTINGS_UPDATED_AT_KEY);
    const val = result[SETTINGS_UPDATED_AT_KEY];
    return typeof val === 'number' && Number.isFinite(val) ? val : 0;
  }
  if (hasLocalStorage()) {
    try {
      const raw = localStorage.getItem(SETTINGS_UPDATED_AT_KEY);
      const parsed = raw ? Number(raw) : 0;
      return Number.isFinite(parsed) ? parsed : 0;
    } catch {
      return 0;
    }
  }
  return 0;
}

export async function setSettingsUpdatedAt(ts: number): Promise<void> {
  if (hasChromeStorage()) {
    await chrome.storage.local.set({ [SETTINGS_UPDATED_AT_KEY]: ts });
    return;
  }
  if (hasLocalStorage()) {
    try {
      localStorage.setItem(SETTINGS_UPDATED_AT_KEY, String(ts));
    } catch {
      // ignore storage errors
    }
  }
}

export async function saveAppSettings(
  partial: Partial<AppSettings>,
): Promise<AppSettings> {
  const current = await getAppSettings();
  const next = mergeWithDefaults({ ...current, ...partial });

  if (hasChromeStorage()) {
    await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  } else if (hasLocalStorage()) {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  }

  const hasNonFolderSyncKeys = Object.keys(partial).some(
    (k) => k !== 'folderSync',
  );
  if (hasNonFolderSyncKeys) {
    await setSettingsUpdatedAt(Date.now());
  }

  return next;
}

export function extractSyncableSettings(
  settings: AppSettings,
): SyncableAppSettings {
  const { folderSync: _ignored, ...rest } = settings;
  const cloned = structuredClone(rest);
  // フォルダ同期JSONへAPIキーを平文保存しないようマスクして除外
  if (cloned.aiSuggest) {
    cloned.aiSuggest.geminiApiKey = '';
    cloned.aiSuggest.localApiKey = '';
  }
  if (cloned.comiketIntegration) {
    cloned.comiketIntegration.apiToken = '';
  }
  return cloned;
}

export function mergeSyncableSettings(
  base: SyncableAppSettings,
  incoming: Partial<SyncableAppSettings>,
  mode: 'merge' | 'overwrite' = 'merge',
): SyncableAppSettings {
  const merged = mergeWithDefaults({
    ...base,
    ...incoming,
    swipeSlotsByAccount:
      mode === 'merge'
        ? {
            ...(base.swipeSlotsByAccount ?? {}),
            ...(incoming.swipeSlotsByAccount ?? {}),
          }
        : { ...(incoming.swipeSlotsByAccount ?? {}) },
    comiketIntegration: {
      ...(base.comiketIntegration ?? DEFAULT_APP_SETTINGS.comiketIntegration),
      ...(incoming.comiketIntegration ?? {}),
      apiToken:
        incoming.comiketIntegration?.apiToken ||
        base.comiketIntegration?.apiToken ||
        '',
    },
    aiSuggest: {
      ...(base.aiSuggest ?? DEFAULT_APP_SETTINGS.aiSuggest),
      ...(incoming.aiSuggest ?? {}),
      // ローカル端末のAPIキーを同期データ（空文字）で消さない
      geminiApiKey:
        incoming.aiSuggest?.geminiApiKey ||
        base.aiSuggest?.geminiApiKey ||
        '',
      localApiKey:
        incoming.aiSuggest?.localApiKey ||
        base.aiSuggest?.localApiKey ||
        '',
    },
  });
  return extractSyncableSettings(merged);
}

export async function applySyncedSettings(
  incoming: Partial<SyncableAppSettings>,
  opts: {
    mode?: 'merge' | 'overwrite';
    getFn?: () => Promise<AppSettings>;
    saveFn?: (partial: Partial<AppSettings>) => Promise<AppSettings>;
  } = {},
): Promise<AppSettings> {
  const getFn = opts.getFn ?? getAppSettings;
  const saveFn = opts.saveFn ?? saveAppSettings;
  const current = await getFn();
  const currentSyncable = extractSyncableSettings(current);
  const nextSyncable = mergeSyncableSettings(
    currentSyncable,
    incoming,
    opts.mode ?? 'merge',
  );
  return saveFn({
    ...nextSyncable,
    folderSync: current.folderSync,
  });
}

export async function getLastActiveAccountId(): Promise<string | null> {
  if (hasChromeStorage()) {
    const result = await chrome.storage.local.get(LAST_ACTIVE_ACCOUNT_KEY);
    const val = result[LAST_ACTIVE_ACCOUNT_KEY];
    return typeof val === 'string' && val.length > 0 ? val : null;
  }
  if (hasLocalStorage()) {
    return localStorage.getItem(LAST_ACTIVE_ACCOUNT_KEY);
  }
  return null;
}

export async function setLastActiveAccountId(
  accountId: string | null,
): Promise<void> {
  if (hasChromeStorage()) {
    if (accountId) {
      await chrome.storage.local.set({ [LAST_ACTIVE_ACCOUNT_KEY]: accountId });
    } else {
      await chrome.storage.local.remove(LAST_ACTIVE_ACCOUNT_KEY);
    }
    return;
  }
  if (hasLocalStorage()) {
    if (accountId) {
      localStorage.setItem(LAST_ACTIVE_ACCOUNT_KEY, accountId);
    } else {
      localStorage.removeItem(LAST_ACTIVE_ACCOUNT_KEY);
    }
  }
}

export async function getTutorialCompleted(): Promise<boolean> {
  if (hasChromeStorage()) {
    const result = await chrome.storage.local.get(TUTORIAL_COMPLETED_KEY);
    return Boolean(result[TUTORIAL_COMPLETED_KEY]);
  }
  if (hasLocalStorage()) {
    try {
      return localStorage.getItem(TUTORIAL_COMPLETED_KEY) === '1';
    } catch {
      return false;
    }
  }
  return false;
}

export async function setTutorialCompleted(completed: boolean): Promise<void> {
  if (hasChromeStorage()) {
    await chrome.storage.local.set({ [TUTORIAL_COMPLETED_KEY]: completed });
    return;
  }
  if (hasLocalStorage()) {
    try {
      localStorage.setItem(TUTORIAL_COMPLETED_KEY, completed ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }
}

export function normalizeHoverActionOrder(
  order?: CardHoverActionId[],
  actions?: CardHoverActionId[],
): CardHoverActionId[] {
  const source = Array.isArray(order)
    ? order
    : Array.isArray(actions)
      ? actions
      : DEFAULT_CARD_HOVER_ACTIONS;
  const result: CardHoverActionId[] = [];
  for (const id of source) {
    if (DEFAULT_CARD_HOVER_ACTIONS.includes(id) && !result.includes(id)) {
      result.push(id);
    }
  }
  for (const id of DEFAULT_CARD_HOVER_ACTIONS) {
    if (!result.includes(id)) {
      result.push(id);
    }
  }
  return result;
}

function normalizeOrgSortMode(value: unknown): OrgSortMode {
  return value === 'recent' ||
    value === 'count_desc' ||
    value === 'newest' ||
    value === 'name_asc' ||
    value === 'custom'
    ? value
    : 'custom';
}

function normalizeTagSortMode(value: unknown): TagSortMode {
  if (value === 'by_folder') return 'by_folder';
  return normalizeOrgSortMode(value);
}

function mergeWithDefaults(stored?: Partial<AppSettings>): AppSettings {
  const cardHoverActionOrder = normalizeHoverActionOrder(
    stored?.cardHoverActionOrder,
    stored?.cardHoverActions,
  );
  const hadReviewedInStoredOrder =
    Array.isArray(stored?.cardHoverActionOrder) &&
    stored.cardHoverActionOrder.includes('reviewed');
  const mergedCardHoverActions: CardHoverActionId[] = Array.isArray(
    stored?.cardHoverActions,
  )
    ? !hadReviewedInStoredOrder && !stored.cardHoverActions.includes('reviewed')
      ? ['reviewed', ...stored.cardHoverActions]
      : stored.cardHoverActions
    : [...DEFAULT_CARD_HOVER_ACTIONS];
  return {
    ...DEFAULT_APP_SETTINGS,
    ...stored,
    cardAlwaysShowMeta: Boolean(stored?.cardAlwaysShowMeta ?? false),
    cardAlwaysShowVaultBadge: Boolean(stored?.cardAlwaysShowVaultBadge ?? false),
    showBadgesOnX: stored?.showBadgesOnX ?? true,
    cardHoverActionOrder,
    cardHoverActions: mergedCardHoverActions,
    showCardSelectCheckboxOnHover: Boolean(
      stored?.showCardSelectCheckboxOnHover ?? false,
    ),
    cardHoverVideoSound: stored?.cardHoverVideoSound ?? true,
    lightboxShowThumbnails: stored?.lightboxShowThumbnails ?? true,
    showMonthHeaders: stored?.showMonthHeaders ?? true,
    tagFilterMode: stored?.tagFilterMode === 'or' ? 'or' : 'and',
    folderSortMode: normalizeOrgSortMode(stored?.folderSortMode),
    tagSortMode: normalizeTagSortMode(stored?.tagSortMode),
    defaultOrgCreationScope:
      stored?.defaultOrgCreationScope === 'current_account'
        ? 'current_account'
        : 'shared',
    reviewedScope:
      stored?.reviewedScope === 'per_account' ? 'per_account' : 'shared',
    deleteFromXOnRemove:
      typeof stored?.deleteFromXOnRemove === 'boolean'
        ? stored.deleteFromXOnRemove
        : DEFAULT_APP_SETTINGS.deleteFromXOnRemove,
    folderSync: {
      enabled: Boolean(stored?.folderSync?.enabled ?? false),
      includeVaultMedia: Boolean(stored?.folderSync?.includeVaultMedia ?? false),
      autoSyncOnOpen: stored?.folderSync?.autoSyncOnOpen ?? true,
      lastSyncedAt:
        typeof stored?.folderSync?.lastSyncedAt === 'number' &&
        Number.isFinite(stored.folderSync.lastSyncedAt)
          ? stored.folderSync.lastSyncedAt
          : null,
      folderName:
        typeof stored?.folderSync?.folderName === 'string'
          ? stored.folderSync.folderName
          : '',
    },
    columnWidth:
      stored?.columnWidth === 'narrow' ||
      stored?.columnWidth === 'wide' ||
      stored?.columnWidth === 'xwide' ||
      stored?.columnWidth === 'medium'
        ? stored.columnWidth
        : 'medium',
    columnCount:
      stored?.columnCount === 'auto' ||
      (typeof stored?.columnCount === 'number' &&
        Number.isFinite(stored.columnCount) &&
        stored.columnCount >= 1)
        ? stored.columnCount
        : 'auto',
    swipeSlotsByAccount: {
      ...DEFAULT_APP_SETTINGS.swipeSlotsByAccount,
      ...(stored?.swipeSlotsByAccount ?? {}),
    },
    comiketIntegration: {
      ...DEFAULT_APP_SETTINGS.comiketIntegration,
      ...(stored?.comiketIntegration ?? {}),
    },
    aiSuggest: {
      provider:
        stored?.aiSuggest?.provider === 'browser_builtin' ||
        stored?.aiSuggest?.provider === 'gemini' ||
        stored?.aiSuggest?.provider === 'openai_compatible'
          ? stored.aiSuggest.provider
          : 'off',
      triggerMode:
        stored?.aiSuggest?.triggerMode === 'manual' ? 'manual' : 'auto',
      geminiApiKey:
        typeof stored?.aiSuggest?.geminiApiKey === 'string'
          ? stored.aiSuggest.geminiApiKey
          : '',
      geminiModel:
        typeof stored?.aiSuggest?.geminiModel === 'string' &&
        stored.aiSuggest.geminiModel.trim()
          ? stored.aiSuggest.geminiModel.trim()
          : DEFAULT_APP_SETTINGS.aiSuggest.geminiModel,
      localBaseUrl:
        typeof stored?.aiSuggest?.localBaseUrl === 'string' &&
        stored.aiSuggest.localBaseUrl.trim()
          ? stored.aiSuggest.localBaseUrl.trim()
          : DEFAULT_APP_SETTINGS.aiSuggest.localBaseUrl,
      localModel:
        typeof stored?.aiSuggest?.localModel === 'string'
          ? stored.aiSuggest.localModel.trim()
          : '',
      localApiKey:
        typeof stored?.aiSuggest?.localApiKey === 'string'
          ? stored.aiSuggest.localApiKey
          : '',
    },
    localEmbedding: {
      enabled: Boolean(stored?.localEmbedding?.enabled ?? false),
      modelId:
        typeof stored?.localEmbedding?.modelId === 'string' &&
        stored.localEmbedding.modelId.trim()
          ? stored.localEmbedding.modelId.trim()
          : DEFAULT_APP_SETTINGS.localEmbedding.modelId,
      quantization:
        stored?.localEmbedding?.quantization === 'fp32' ? 'fp32' : 'q8',
    },
  };
}
