import { useEffect, useMemo, useRef, useState } from 'react';
import { isTopmostExternalModal } from '../utils/modalStack';
import {
  Archive,
  BookOpen,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  EyeOff,
  Folder as FolderIcon,
  FolderOpen,
  GripVertical,
  HardDrive,
  Info,
  Loader2,
  Lock,
  Maximize2,
  RefreshCw,
  RotateCcw,
  Settings,
  Sparkles,
  Tag as TagIcon,
  Ticket,
  Trash2,
  X,
} from 'lucide-react';
import {
  clearAiSuggestionCache,
  GEMINI_SUGGEST_MODELS,
  normalizeLocalAiBaseUrl,
  requestAiHostPermission,
  testAiSuggestConnection,
  type AiHealthCheckResult,
} from '../../background/aiSuggest';
import {
  checkComiketHealth,
  clearComiketExportFlags,
  normalizeComiketBaseUrl,
  requestComiketHostPermission,
  type ComiketHealthResult,
} from '../../background/comiketBridge';
import {
  clearSavedSyncFolderHandle,
  isFolderSyncSupported,
  pickSyncFolder,
  syncWithSavedFolder,
} from '../../db/folderSync';
import { matchesAccountScope } from '../../db/organization';
import {
  DEFAULT_CARD_HOVER_ACTIONS,
  getAppSettings,
  saveAppSettings,
} from '../../db/settings';
import {
  cleanupOrphanedStorage,
  clearAllThumbnailCache,
  formatBytes,
  getStorageUsageReport,
  type StorageUsageReport,
} from '../../db/storageStats';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock';
import { useDashboardStore } from '../store/useDashboardStore';
import type {
  Account,
  AppSettings,
  CardHoverActionId,
  ColumnWidth,
  Folder,
  LocalEmbeddingStatus,
  SwipeAction,
  Tag,
} from '../../types';

interface SettingsModalProps {
  open: boolean;
  settings: AppSettings;
  accounts: Account[];
  folders: Folder[];
  tags: Tag[];
  resolvedAccountId: string | null;
  hiddenCount: number;
  trashedCount: number;
  onSettingsChange: (next: AppSettings) => void;
  onComiketHealthChange?: (health: ComiketHealthResult | null) => void;
  onOpenBackupModal?: () => void;
  onEmptyTrash?: () => void;
  onOpenTutorial?: () => void;
  onOpenHelp?: () => void;
  onNotify?: (msg: string) => void;
  onClose: () => void;
}

const HOVER_ACTION_META: Record<
  CardHoverActionId,
  { label: string; icon: typeof Download }
> = {
  reviewed: { label: '整理済み', icon: CheckCircle2 },
  download: { label: 'DL', icon: Download },
  vault: { label: 'Vault', icon: Lock },
  comiket: { label: 'コミケ送信', icon: Ticket },
  archive: { label: 'アーカイブ', icon: Archive },
  hide: { label: '非表示', icon: EyeOff },
  open_x: { label: 'Xで開く', icon: ExternalLink },
  detail: { label: '詳細', icon: Maximize2 },
};

type DirectionKey = 'left' | 'right' | 'up' | 'down';

const DIRECTIONS: Array<{ key: DirectionKey; label: string }> = [
  { key: 'right', label: '右スワイプ (→)' },
  { key: 'up', label: '上スワイプ (↑)' },
  { key: 'left', label: '左スワイプ (←)' },
  { key: 'down', label: '下スワイプ (↓)' },
];

export function getDefaultSwipeSlotsForAccount(accountFolders: Folder[]): {
  left: SwipeAction;
  right: SwipeAction;
  up: SwipeAction;
  down: SwipeAction;
} {
  return {
    right: accountFolders[0]
      ? { type: 'assign_folder', folderId: accountFolders[0].id }
      : { type: 'mark_reviewed' },
    up: accountFolders[1]
      ? { type: 'assign_folder', folderId: accountFolders[1].id }
      : { type: 'mark_reviewed' },
    left: { type: 'skip' },
    down: { type: 'archive' },
  };
}

export function getMaxColumnCount(
  viewportWidth: number,
  columnWidth: ColumnWidth,
): number {
  const minWidth =
    columnWidth === 'narrow'
      ? 220
      : columnWidth === 'wide'
        ? 390
        : columnWidth === 'xwide'
          ? 540
          : 290;
  const cols = Math.floor(Math.max(viewportWidth - 48, 320) / minWidth);
  return Math.max(1, Math.min(8, cols));
}

export function swipeActionToValue(action: SwipeAction): string {
  if (action.type === 'assign_folder') return `folder:${action.folderId}`;
  if (action.type === 'assign_tag') return `tag:${action.tagId}`;
  return action.type;
}

export function valueToSwipeAction(value: string): SwipeAction {
  if (value.startsWith('folder:')) {
    return { type: 'assign_folder', folderId: value.slice(7) };
  }
  if (value.startsWith('tag:')) {
    return { type: 'assign_tag', tagId: value.slice(4) };
  }
  if (
    value === 'mark_reviewed' ||
    value === 'skip' ||
    value === 'archive' ||
    value === 'hide'
  ) {
    return { type: value };
  }
  return { type: 'skip' };
}

export function SettingsModal({
  open,
  settings,
  accounts,
  folders,
  tags,
  resolvedAccountId,
  hiddenCount,
  trashedCount,
  onSettingsChange,
  onComiketHealthChange,
  onOpenBackupModal,
  onEmptyTrash,
  onOpenTutorial,
  onOpenHelp,
  onNotify,
  onClose,
}: SettingsModalProps) {
  useBodyScrollLock(open);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape' && isTopmostExternalModal(dialogRef.current)) {
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  const {
    showHiddenInSession,
    setShowHiddenInSession,
    setViewStatusMode,
    setActiveTab,
  } = useDashboardStore();

  const [slotAccountId, setSlotAccountId] = useState<string>(
    resolvedAccountId ?? accounts[0]?.id ?? '',
  );
  const [draggingActionId, setDraggingActionId] =
    useState<CardHoverActionId | null>(null);
  const [columnCountInfoOpen, setColumnCountInfoOpen] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncStatusMsg, setSyncStatusMsg] = useState<string | null>(null);
  const [comiketBaseUrlDraft, setComiketBaseUrlDraft] = useState(
    settings.comiketIntegration.baseUrl,
  );
  const [comiketApiTokenDraft, setComiketApiTokenDraft] = useState(
    settings.comiketIntegration.apiToken ?? '',
  );
  const [comiketTargetEventDraft, setComiketTargetEventDraft] = useState(
    settings.comiketIntegration.defaultTargetEvent ?? '',
  );
  const [comiketTesting, setComiketTesting] = useState(false);
  const [comiketTestResult, setComiketTestResult] =
    useState<ComiketHealthResult | null>(null);
  const [comiketResetConfirm, setComiketResetConfirm] = useState(false);
  const [comiketResetBusy, setComiketResetBusy] = useState(false);
  const [storageReport, setStorageReport] = useState<StorageUsageReport | null>(
    null,
  );
  const [storageBusy, setStorageBusy] = useState(false);
  const [clearThumbsConfirm, setClearThumbsConfirm] = useState(false);
  const [aiApiKeyDraft, setAiApiKeyDraft] = useState(
    settings.aiSuggest.geminiApiKey,
  );
  const [aiLocalUrlDraft, setAiLocalUrlDraft] = useState(
    settings.aiSuggest.localBaseUrl,
  );
  const [aiLocalModelDraft, setAiLocalModelDraft] = useState(
    settings.aiSuggest.localModel,
  );
  const [aiLocalKeyDraft, setAiLocalKeyDraft] = useState(
    settings.aiSuggest.localApiKey ?? '',
  );
  const [aiTesting, setAiTesting] = useState(false);
  const [aiTestResult, setAiTestResult] = useState<AiHealthCheckResult | null>(
    null,
  );
  const [embeddingStatus, setEmbeddingStatus] =
    useState<LocalEmbeddingStatus | null>(null);
  const [embeddingBusy, setEmbeddingBusy] = useState(false);

  const loadStorageReport = async () => {
    setStorageBusy(true);
    try {
      const report = await getStorageUsageReport();
      setStorageReport(report);
    } finally {
      setStorageBusy(false);
    }
  };

  const loadEmbeddingStatus = async () => {
    if (
      typeof chrome === 'undefined' ||
      !chrome.runtime?.id ||
      !chrome.runtime.sendMessage
    ) {
      return;
    }
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'EMBEDDING_GET_STATUS',
      })) as { ok: boolean; status?: LocalEmbeddingStatus } | undefined;
      if (res?.ok && res.status) {
        setEmbeddingStatus(res.status);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (!open) return;
    setComiketResetConfirm(false);
    setClearThumbsConfirm(false);
    void loadStorageReport();
    void loadEmbeddingStatus();
    setComiketBaseUrlDraft(settings.comiketIntegration.baseUrl);
    setComiketApiTokenDraft(settings.comiketIntegration.apiToken ?? '');
    setComiketTargetEventDraft(
      settings.comiketIntegration.defaultTargetEvent ?? '',
    );
    setAiApiKeyDraft(settings.aiSuggest.geminiApiKey);
    setAiLocalUrlDraft(settings.aiSuggest.localBaseUrl);
    setAiLocalModelDraft(settings.aiSuggest.localModel);
    setAiLocalKeyDraft(settings.aiSuggest.localApiKey ?? '');
  }, [
    open,
    settings.comiketIntegration.baseUrl,
    settings.comiketIntegration.apiToken,
    settings.comiketIntegration.defaultTargetEvent,
    settings.aiSuggest.geminiApiKey,
    settings.aiSuggest.localBaseUrl,
    settings.aiSuggest.localModel,
    settings.aiSuggest.localApiKey,
  ]);

  useEffect(() => {
    if (resolvedAccountId) {
      setSlotAccountId(resolvedAccountId);
    } else if (!slotAccountId && accounts[0]?.id) {
      setSlotAccountId(accounts[0].id);
    }
  }, [resolvedAccountId, accounts, slotAccountId]);

  const accountFolders = useMemo(
    () =>
      folders
        .filter((f) => matchesAccountScope(f.accountId, slotAccountId || null))
        .sort((a, b) => a.order - b.order),
    [folders, slotAccountId],
  );

  const accountTags = useMemo(
    () =>
      tags
        .filter((t) => matchesAccountScope(t.accountId, slotAccountId || null))
        .sort(
          (a, b) => (a.order ?? a.createdAt) - (b.order ?? b.createdAt),
        ),
    [tags, slotAccountId],
  );

  const currentSlots = useMemo(() => {
    const saved = settings.swipeSlotsByAccount[slotAccountId];
    return saved ?? getDefaultSwipeSlotsForAccount(accountFolders);
  }, [settings.swipeSlotsByAccount, slotAccountId, accountFolders]);

  const actionOrder = settings.cardHoverActionOrder ?? DEFAULT_CARD_HOVER_ACTIONS;

  if (!open) return null;

  const updateSettings = async (partial: Partial<AppSettings>) => {
    const next = await saveAppSettings(partial);
    onSettingsChange(next);
  };

  const showFoldersAlways =
    settings.cardBadgeDisplayMode === 'folders_only' ||
    settings.cardBadgeDisplayMode === 'both';
  const showTagsAlways =
    settings.cardBadgeDisplayMode === 'tags_only' ||
    settings.cardBadgeDisplayMode === 'both';

  const handleBadgeCheckboxChange = (
    nextFolders: boolean,
    nextTags: boolean,
  ) => {
    const mode: AppSettings['cardBadgeDisplayMode'] =
      nextFolders && nextTags
        ? 'both'
        : nextFolders
          ? 'folders_only'
          : nextTags
            ? 'tags_only'
            : 'hover';
    void updateSettings({ cardBadgeDisplayMode: mode });
  };

  const handleToggleHoverAction = (id: CardHoverActionId) => {
    const activeSet = new Set(settings.cardHoverActions);
    if (activeSet.has(id)) {
      activeSet.delete(id);
    } else {
      activeSet.add(id);
    }
    const nextActions = actionOrder.filter((actionId) =>
      activeSet.has(actionId),
    );
    void updateSettings({ cardHoverActions: nextActions });
  };

  const handleDropHoverAction = (targetId: CardHoverActionId) => {
    if (!draggingActionId || draggingActionId === targetId) return;
    const nextOrder = [...actionOrder];
    const fromIdx = nextOrder.indexOf(draggingActionId);
    const toIdx = nextOrder.indexOf(targetId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = nextOrder.splice(fromIdx, 1);
    nextOrder.splice(toIdx, 0, moved);

    const activeSet = new Set(settings.cardHoverActions);
    const nextActions = nextOrder.filter((id) => activeSet.has(id));
    setDraggingActionId(null);
    void updateSettings({
      cardHoverActionOrder: nextOrder,
      cardHoverActions: nextActions,
    });
  };

  const handleColumnWidthChange = (nextWidth: ColumnWidth) => {
    void updateSettings({
      columnWidth: nextWidth,
    });
  };

  const handlePickSyncFolder = async () => {
    setSyncBusy(true);
    setSyncStatusMsg(null);
    try {
      const rec = await pickSyncFolder();
      const updated = await getAppSettings();
      onSettingsChange(updated);
      const msg = `同期フォルダ「${rec.folderName}」を設定しました`;
      setSyncStatusMsg(msg);
      onNotify?.(msg);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return;
      }
      setSyncStatusMsg(
        err instanceof Error ? err.message : 'フォルダ選択に失敗しました',
      );
    } finally {
      setSyncBusy(false);
    }
  };

  const handleSyncFolderNow = async () => {
    setSyncBusy(true);
    setSyncStatusMsg(null);
    try {
      const res = await syncWithSavedFolder({
        includeVaultMedia: settings.folderSync.includeVaultMedia,
        interactive: true,
      });
      const updated = await getAppSettings();
      onSettingsChange(updated);
      if (res.ok) {
        const msg =
          `同期完了（${res.bookmarkCount}件` +
          (res.vaultFilesSynced > 0
            ? ` / Vault ${res.vaultFilesSynced}件`
            : '') +
          '）';
        setSyncStatusMsg(msg);
        onNotify?.(msg);
      } else {
        setSyncStatusMsg(res.error);
      }
    } finally {
      setSyncBusy(false);
    }
  };

  const handleDisconnectSyncFolder = async () => {
    await clearSavedSyncFolderHandle();
    const updated = await getAppSettings();
    onSettingsChange(updated);
    setSyncStatusMsg('フォルダ同期を解除しました');
  };

  const handleSlotChange = async (dir: DirectionKey, value: string) => {
    if (!slotAccountId) return;
    const nextSlots = {
      ...currentSlots,
      [dir]: valueToSwipeAction(value),
    };
    await updateSettings({
      swipeSlotsByAccount: {
        ...settings.swipeSlotsByAccount,
        [slotAccountId]: nextSlots,
      },
    });
  };

  const handleSafeClose = () => {
    (document.activeElement as HTMLElement | null)?.blur();
    onClose();
  };

  return (
    <div
      onClick={handleSafeClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="MarkVault X 設定"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#26262C] bg-[#141418] text-[#F4F4F6] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[#26262C] px-5 py-4">
          <div className="flex items-center gap-2">
            <Settings className="h-4 w-4 text-[#3B82F6]" />
            <h2 className="text-sm font-bold">MarkVault X 設定</h2>
          </div>
          <button
            type="button"
            onClick={handleSafeClose}
            aria-label="設定を閉じる"
            className="rounded-lg p-1.5 text-[#8E8E98] transition hover:bg-[#26262C] hover:text-[#F4F4F6]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-6 overflow-y-auto p-5">
          {/* 1. 一覧表示・レイアウト設定 */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold tracking-wider text-[#8E8E98] uppercase">
              一覧表示・レイアウト設定
            </h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5 rounded-xl border border-[#26262C] bg-[#0A0A0C]/60 p-3">
                <div className="text-[11px] font-semibold text-[#8E8E98]">
                  列の幅
                </div>
                <div className="grid grid-cols-4 gap-1 rounded-lg border border-[#26262C] bg-[#141418] p-1">
                  {(
                    [
                      { id: 'narrow', label: '狭い' },
                      { id: 'medium', label: '標準' },
                      { id: 'wide', label: '広い' },
                      { id: 'xwide', label: '特大' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handleColumnWidthChange(opt.id)}
                      className={`rounded-md py-1 text-xs font-medium transition ${
                        settings.columnWidth === opt.id
                          ? 'bg-[#3B82F6] text-white'
                          : 'text-[#8E8E98] hover:text-[#F4F4F6]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5 rounded-xl border border-[#26262C] bg-[#0A0A0C]/60 p-3">
                <div className="relative flex items-center justify-between text-[11px] font-semibold text-[#8E8E98]">
                  <span>表示列数</span>
                  <div
                    onMouseEnter={() => setColumnCountInfoOpen(true)}
                    onMouseLeave={() => setColumnCountInfoOpen(false)}
                    className="relative inline-flex"
                  >
                    <button
                      type="button"
                      onClick={() => setColumnCountInfoOpen((prev) => !prev)}
                      aria-label="表示列数についての説明"
                      className="rounded-full p-0.5 text-[#8E8E98] transition hover:text-[#F4F4F6]"
                    >
                      <Info className="h-3.5 w-3.5" />
                    </button>
                    {columnCountInfoOpen && (
                      <div className="absolute right-0 bottom-full z-30 mb-1.5 w-60 rounded-lg border border-[#26262C] bg-[#141418] p-2 text-[10px] leading-relaxed font-normal text-[#F4F4F6] shadow-xl">
                        画面幅と「列の幅」設定によっては、指定した列数より少なく表示される場合があります。
                      </div>
                    )}
                  </div>
                </div>
                <select
                  value={String(settings.columnCount)}
                  onChange={(e) => {
                    const val = e.target.value;
                    void updateSettings({
                      columnCount: val === 'auto' ? 'auto' : Number(val),
                    });
                  }}
                  className="w-full rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1.5 text-xs text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
                >
                  <option value="auto">自動（画面幅に合わせる）</option>
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((cols) => (
                    <option key={cols} value={String(cols)}>
                      {cols} 列
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <label className="flex cursor-pointer items-center justify-between rounded-xl border border-[#26262C] bg-[#0A0A0C]/60 px-3.5 py-2.5 text-xs">
              <span>
                通常時にもカード左上の選択ボタンをホバー表示する
                <span className="block text-[10px] text-[#8E8E98]">
                  OFF でもカード長押しや選択モード中は常に選択ボタンが表示されます
                </span>
              </span>
              <input
                type="checkbox"
                checked={settings.showCardSelectCheckboxOnHover}
                onChange={(e) =>
                  void updateSettings({
                    showCardSelectCheckboxOnHover: e.target.checked,
                  })
                }
                className="rounded border-[#26262C] bg-[#141418] text-[#3B82F6]"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between rounded-xl border border-[#26262C] bg-[#0A0A0C]/60 px-3.5 py-2.5 text-xs">
              <span>
                月別ヘッダーで区切って表示する
                <span className="block text-[10px] text-[#8E8E98]">
                  OFF にすると投稿日順などでも月見出しを出さず画像・カードを連続表示します
                </span>
              </span>
              <input
                type="checkbox"
                checked={settings.showMonthHeaders}
                onChange={(e) =>
                  void updateSettings({
                    showMonthHeaders: e.target.checked,
                  })
                }
                className="rounded border-[#26262C] bg-[#141418] text-[#3B82F6]"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between rounded-xl border border-[#26262C] bg-[#0A0A0C]/60 px-3.5 py-2.5 text-xs">
              <span>
                カードホバー時の動画プレビューで音声を再生する
                <span className="block text-[10px] text-[#8E8E98]">
                  ブラウザの自動再生制限で無操作時にブロックされた場合は自動でミュート再生します
                </span>
              </span>
              <input
                type="checkbox"
                checked={settings.cardHoverVideoSound}
                onChange={(e) =>
                  void updateSettings({
                    cardHoverVideoSound: e.target.checked,
                  })
                }
                className="rounded border-[#26262C] bg-[#141418] text-[#3B82F6]"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between rounded-xl border border-[#26262C] bg-[#0A0A0C]/60 px-3.5 py-2.5 text-xs">
              <span>
                画像拡大表示時に画面下へ画像一覧を表示する
                <span className="block text-[10px] text-[#8E8E98]">
                  複数メディアがある投稿を拡大表示したとき、画面下部に小さなサムネイル一覧を表示して切り替えられます
                </span>
              </span>
              <input
                type="checkbox"
                checked={settings.lightboxShowThumbnails}
                onChange={(e) =>
                  void updateSettings({
                    lightboxShowThumbnails: e.target.checked,
                  })
                }
                className="rounded border-[#26262C] bg-[#141418] text-[#3B82F6]"
              />
            </label>
          </section>

          {/* 2. カード上のフォルダ・タグ・詳細表示 */}
          <section className="space-y-3">
            <div>
              <h3 className="text-xs font-semibold tracking-wider text-[#8E8E98] uppercase">
                カード上のフォルダ・タグ・詳細表示
              </h3>
              <p className="mt-0.5 text-[11px] text-[#8E8E98]">
                選択した項目をカード上に常時表示します（OFF の項目はホバー時のみ表示）。
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <button
                type="button"
                onClick={() =>
                  handleBadgeCheckboxChange(!showFoldersAlways, showTagsAlways)
                }
                className={`flex items-center justify-between rounded-xl border p-3 text-left transition ${
                  showFoldersAlways
                    ? 'border-[#3B82F6] bg-[#3B82F6]/15 shadow-sm'
                    : 'border-[#26262C] bg-[#0A0A0C]/60 hover:border-[#3B82F6]/40'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <div
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                      showFoldersAlways
                        ? 'bg-[#3B82F6] text-white'
                        : 'bg-[#141418] text-[#8E8E98]'
                    }`}
                  >
                    <FolderIcon className="h-3.5 w-3.5" />
                  </div>
                  <div className="truncate text-xs font-semibold text-[#F4F4F6]">
                    フォルダ
                  </div>
                </div>
                <span
                  className={`flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full border ${
                    showFoldersAlways
                      ? 'border-[#3B82F6] bg-[#3B82F6] text-white'
                      : 'border-[#26262C] text-transparent'
                  }`}
                >
                  <Check className="h-3 w-3" />
                </span>
              </button>

              <button
                type="button"
                onClick={() =>
                  handleBadgeCheckboxChange(showFoldersAlways, !showTagsAlways)
                }
                className={`flex items-center justify-between rounded-xl border p-3 text-left transition ${
                  showTagsAlways
                    ? 'border-[#3B82F6] bg-[#3B82F6]/15 shadow-sm'
                    : 'border-[#26262C] bg-[#0A0A0C]/60 hover:border-[#3B82F6]/40'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <div
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                      showTagsAlways
                        ? 'bg-[#3B82F6] text-white'
                        : 'bg-[#141418] text-[#8E8E98]'
                    }`}
                  >
                    <TagIcon className="h-3.5 w-3.5" />
                  </div>
                  <div className="truncate text-xs font-semibold text-[#F4F4F6]">
                    タグ
                  </div>
                </div>
                <span
                  className={`flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full border ${
                    showTagsAlways
                      ? 'border-[#3B82F6] bg-[#3B82F6] text-white'
                      : 'border-[#26262C] text-transparent'
                  }`}
                >
                  <Check className="h-3 w-3" />
                </span>
              </button>

              <button
                type="button"
                onClick={() =>
                  void updateSettings({
                    cardAlwaysShowMeta: !settings.cardAlwaysShowMeta,
                  })
                }
                className={`flex items-center justify-between rounded-xl border p-3 text-left transition ${
                  settings.cardAlwaysShowMeta
                    ? 'border-[#3B82F6] bg-[#3B82F6]/15 shadow-sm'
                    : 'border-[#26262C] bg-[#0A0A0C]/60 hover:border-[#3B82F6]/40'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <div
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                      settings.cardAlwaysShowMeta
                        ? 'bg-[#3B82F6] text-white'
                        : 'bg-[#141418] text-[#8E8E98]'
                    }`}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                  </div>
                  <div className="truncate text-xs font-semibold text-[#F4F4F6]">
                    メモ・詳細
                  </div>
                </div>
                <span
                  className={`flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full border ${
                    settings.cardAlwaysShowMeta
                      ? 'border-[#3B82F6] bg-[#3B82F6] text-white'
                      : 'border-[#26262C] text-transparent'
                  }`}
                >
                  <Check className="h-3 w-3" />
                </span>
              </button>

              <button
                type="button"
                onClick={() =>
                  void updateSettings({
                    cardAlwaysShowVaultBadge: !settings.cardAlwaysShowVaultBadge,
                  })
                }
                className={`flex items-center justify-between rounded-xl border p-3 text-left transition ${
                  settings.cardAlwaysShowVaultBadge
                    ? 'border-[#10B981] bg-[#10B981]/15 shadow-sm'
                    : 'border-[#26262C] bg-[#0A0A0C]/60 hover:border-[#10B981]/40'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <div
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                      settings.cardAlwaysShowVaultBadge
                        ? 'bg-[#10B981] text-white'
                        : 'bg-[#141418] text-[#8E8E98]'
                    }`}
                  >
                    <Lock className="h-3.5 w-3.5" />
                  </div>
                  <div className="truncate text-xs font-semibold text-[#F4F4F6]">
                    Vault 緑枠
                  </div>
                </div>
                <span
                  className={`flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full border ${
                    settings.cardAlwaysShowVaultBadge
                      ? 'border-[#10B981] bg-[#10B981] text-white'
                      : 'border-[#26262C] text-transparent'
                  }`}
                >
                  <Check className="h-3 w-3" />
                </span>
              </button>
            </div>

            <button
              type="button"
              onClick={() =>
                void updateSettings({
                  showBadgesOnX: !settings.showBadgesOnX,
                })
              }
              className={`mt-2 flex w-full items-center justify-between rounded-xl border p-3 text-left transition ${
                settings.showBadgesOnX
                  ? 'border-[#3B82F6] bg-[#3B82F6]/15 shadow-sm'
                  : 'border-[#26262C] bg-[#0A0A0C]/60 hover:border-[#3B82F6]/40'
              }`}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <div
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                    settings.showBadgesOnX
                      ? 'bg-[#3B82F6] text-white'
                      : 'bg-[#141418] text-[#8E8E98]'
                  }`}
                >
                  <TagIcon className="h-3.5 w-3.5" />
                </div>
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-[#F4F4F6]">
                    本家 X のポスト上にフォルダ・タグを表示
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#8E8E98]">
                    X のタイムラインや詳細画面で、ブックマーク済みポストに整理済みフォルダ・タグを馴染むデザインで表示します（クリックで即編集可）。
                  </div>
                </div>
              </div>
              <span
                className={`ml-3 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full border ${
                  settings.showBadgesOnX
                    ? 'border-[#3B82F6] bg-[#3B82F6] text-white'
                    : 'border-[#26262C] text-transparent'
                }`}
              >
                <Check className="h-3 w-3" />
              </span>
            </button>
          </section>

          {/* 2. ホバー時クイックボタン（D&D 並び替え＋クリック ON/OFF） */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold tracking-wider text-[#8E8E98] uppercase">
                  カードホバー時のクイックボタン
                </h3>
                <p className="mt-0.5 text-[11px] text-[#8E8E98]">
                  クリックで表示/非表示を切り替え、ドラッグ＆ドロップで並び替えできます。
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  void updateSettings({
                    cardHoverActionOrder: [...DEFAULT_CARD_HOVER_ACTIONS],
                    cardHoverActions: [...DEFAULT_CARD_HOVER_ACTIONS],
                  })
                }
                className="inline-flex items-center gap-1 rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1 text-[11px] text-[#8E8E98] hover:text-[#F4F4F6]"
              >
                <RotateCcw className="h-3 w-3" />
                初期化
              </button>
            </div>

            <div
              className={`grid grid-cols-3 gap-2 rounded-xl border border-[#26262C] bg-[#0A0A0C]/60 p-3 ${
                settings.comiketIntegration.enabled
                  ? 'sm:grid-cols-7'
                  : 'sm:grid-cols-6'
              }`}
            >
              {actionOrder
                .filter(
                  (id) => settings.comiketIntegration.enabled || id !== 'comiket',
                )
                .map((id) => {
                  const enabled = settings.cardHoverActions.includes(id);
                  const meta = HOVER_ACTION_META[id];
                  const Icon = meta.icon;
                  return (
                    <button
                      key={id}
                      type="button"
                      draggable
                      onDragStart={() => setDraggingActionId(id)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={() => handleDropHoverAction(id)}
                      onDragEnd={() => setDraggingActionId(null)}
                      onClick={() => handleToggleHoverAction(id)}
                      className={`relative flex cursor-grab flex-col items-center justify-center gap-1.5 rounded-xl border px-2 py-3 transition active:cursor-grabbing ${
                        enabled
                          ? 'border-[#3B82F6]/70 bg-[#3B82F6]/15 text-[#F4F4F6] shadow-sm'
                          : 'border-[#26262C] bg-[#141418]/50 text-[#8E8E98]/45 opacity-50 hover:opacity-75'
                      }`}
                    >
                      <GripVertical className="absolute top-1.5 right-1.5 h-3 w-3 opacity-40" />
                      <Icon className="h-4 w-4" />
                      <span className="text-[10px] font-medium">
                        {meta.label}
                      </span>
                    </button>
                  );
                })}
            </div>
          </section>

          {/* 4. フォルダ・タグ・整理設定 */}
          <section className="space-y-3 border-t border-[#26262C] pt-4">
            <h3 className="text-xs font-semibold tracking-wider text-[#8E8E98] uppercase">
              フォルダ・タグ・整理設定
            </h3>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#26262C] bg-[#0A0A0C]/60 px-3.5 py-2.5 text-xs">
              <span>
                複数タグ選択時の絞り込み条件
                <span className="block text-[10px] text-[#8E8E98]">
                  OR はいずれかのタグを含むポスト、AND は選択したすべてのタグを含むポストを表示します
                </span>
              </span>
              <div className="flex items-center gap-1 rounded-lg border border-[#26262C] bg-[#141418] p-1">
                <button
                  type="button"
                  onClick={() => void updateSettings({ tagFilterMode: 'and' })}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                    settings.tagFilterMode === 'and'
                      ? 'bg-[#3B82F6] text-white'
                      : 'text-[#8E8E98] hover:text-[#F4F4F6]'
                  }`}
                >
                  AND
                </button>
                <button
                  type="button"
                  onClick={() => void updateSettings({ tagFilterMode: 'or' })}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                    settings.tagFilterMode === 'or'
                      ? 'bg-[#3B82F6] text-white'
                      : 'text-[#8E8E98] hover:text-[#F4F4F6]'
                  }`}
                >
                  OR
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#26262C] bg-[#0A0A0C]/60 px-3 py-2.5 text-xs">
              <span className="text-[#F4F4F6]">
                フォルダ・タグのデフォルト作成先
                <span className="block text-[10px] text-[#8E8E98]">
                  新規作成時の保存先に加えて、「全アカウント共通」の場合は X 上のバッジ表示やクイック仕分けも他アカウントのブックマークと統合されます
                </span>
              </span>
              <div className="flex items-center gap-1 rounded-lg border border-[#26262C] bg-[#141418] p-1">
                <button
                  type="button"
                  onClick={() =>
                    void updateSettings({ defaultOrgCreationScope: 'shared' })
                  }
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                    settings.defaultOrgCreationScope === 'shared'
                      ? 'bg-[#3B82F6] text-white'
                      : 'text-[#8E8E98] hover:text-[#F4F4F6]'
                  }`}
                >
                  全アカウント共通
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void updateSettings({
                      defaultOrgCreationScope: 'current_account',
                    })
                  }
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                    settings.defaultOrgCreationScope === 'current_account'
                      ? 'bg-[#3B82F6] text-white'
                      : 'text-[#8E8E98] hover:text-[#F4F4F6]'
                  }`}
                >
                  現在のアカウント固有
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#26262C] bg-[#0A0A0C]/60 px-3 py-2.5 text-xs">
              <span className="text-[#F4F4F6]">
                整理済み状態の扱い
                <span className="block text-[10px] text-[#8E8E98]">
                  同じポストを複数アカウントでブックマークした際、整理済みフラグを共通にするかアカウント別に分けるかを選びます
                </span>
              </span>
              <div className="flex items-center gap-1 rounded-lg border border-[#26262C] bg-[#141418] p-1">
                <button
                  type="button"
                  onClick={() =>
                    void updateSettings({ reviewedScope: 'shared' })
                  }
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                    settings.reviewedScope === 'shared'
                      ? 'bg-[#3B82F6] text-white'
                      : 'text-[#8E8E98] hover:text-[#F4F4F6]'
                  }`}
                >
                  全アカウント共通
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void updateSettings({ reviewedScope: 'per_account' })
                  }
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                    settings.reviewedScope === 'per_account'
                      ? 'bg-[#3B82F6] text-white'
                      : 'text-[#8E8E98] hover:text-[#F4F4F6]'
                  }`}
                >
                  アカウントごとに分ける
                </button>
              </div>
            </div>
          </section>

          {/* 5. ダウンロードファイル名規則 */}
          <section className="space-y-2">
            <h3 className="text-xs font-semibold tracking-wider text-[#8E8E98] uppercase">
              ダウンロードファイル名テンプレート
            </h3>
            <input
              type="text"
              value={settings.downloadFilenameTemplate}
              onChange={(e) =>
                void updateSettings({
                  downloadFilenameTemplate: e.target.value,
                })
              }
              className="w-full rounded-xl border border-[#26262C] bg-[#0A0A0C] px-3 py-2 font-mono text-xs text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
            />
            <p className="text-[11px] text-[#8E8E98]">
              利用可能変数: <code>{'{author_handle}'}</code>,{' '}
              <code>{'{tweet_id}'}</code>, <code>{'{index}'}</code>,{' '}
              <code>{'{ext}'}</code>
            </p>
          </section>

          {/* 5. スワイプ仕分け 4方向スロット設定 */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider text-[#8E8E98] uppercase">
                <Sparkles className="h-3.5 w-3.5 text-[#3B82F6]" />
                スワイプ仕分け（フォルダ分けモード）割り当て
              </h3>
              {accounts.length > 0 && (
                <select
                  value={slotAccountId}
                  onChange={(e) => setSlotAccountId(e.target.value)}
                  className="rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1 text-xs text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      @{a.handle || a.id}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {slotAccountId ? (
              <div className="grid gap-2.5 sm:grid-cols-2">
                {DIRECTIONS.map(({ key, label }) => (
                  <div
                    key={key}
                    className="space-y-1.5 rounded-xl border border-[#26262C] bg-[#0A0A0C]/60 p-3"
                  >
                    <label className="block text-[11px] font-semibold text-[#8E8E98]">
                      {label}
                    </label>
                    <select
                      value={swipeActionToValue(currentSlots[key])}
                      onChange={(e) => void handleSlotChange(key, e.target.value)}
                      className="w-full rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1.5 text-xs text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
                    >
                      <option value="mark_reviewed">整理済みにする</option>
                      <option value="skip">スキップ</option>
                      <option value="archive">アーカイブ</option>
                      <option value="hide">非表示</option>
                      {accountFolders.length > 0 && (
                        <optgroup label="フォルダに分類">
                          {accountFolders.map((f) => (
                            <option key={f.id} value={`folder:${f.id}`}>
                              {f.name}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {accountTags.length > 0 && (
                        <optgroup label="タグを付与">
                          {accountTags.map((t) => (
                            <option key={t.id} value={`tag:${t.id}`}>
                              #{t.name}
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-[#8E8E98]">
                アカウント登録後にスワイプスロットを設定できます。
              </p>
            )}
          </section>

          {/* 6. ローカル共有フォルダ同期（複数ブラウザ・PC間） */}
          <section className="space-y-3 border-t border-[#26262C] pt-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider text-[#8E8E98] uppercase">
                <HardDrive className="h-3.5 w-3.5 text-[#10B981]" />
                ローカル共有フォルダ同期（複数ブラウザ・PC間）
              </h3>
              {settings.folderSync.enabled && (
                <span className="rounded-full border border-[#10B981]/40 bg-[#10B981]/15 px-2 py-0.5 text-[10px] font-semibold text-[#10B981]">
                  連携中
                </span>
              )}
            </div>

            <div className="space-y-3 rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 p-3.5 text-xs">
              <p className="text-[11px] leading-relaxed text-[#8E8E98]">
                Chrome・Edge など複数のブラウザから同じローカルフォルダを指定すると、ブックマークやフォルダ・タグ・メモ・設定を差分マージで同期できます。
                OneDrive / Google Drive / Dropbox などのクラウド同期フォルダ内を保存先に選ぶと、他の PC とも同期できます。
                <span className="mt-1 block text-[10px] text-[#6B6B76]">
                  ※ ブラウザのセキュリティ仕様上、拡張機能自身のフォルダは保存先に指定できないため、ドキュメント配下やクラウド同期フォルダ内に専用フォルダ（例: MarkVaultX-Sync）を作成して選択してください。
                </span>
              </p>

              {!isFolderSyncSupported() && (
                <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-amber-200">
                  このブラウザではローカルフォルダ選択 API（showDirectoryPicker）が無効または非対応です。
                  Brave 等をお使いの場合は <code className="rounded bg-black/30 px-1">brave://flags/#file-system-access-api</code> を有効にして再起動するか、「完全バックアップ」の ZIP 復元をご利用ください。
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#26262C] bg-[#141418] px-3 py-2">
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium text-[#F4F4F6]">
                    保存先: {settings.folderSync.folderName || '未設定'}
                  </div>
                  <div className="text-[10px] text-[#8E8E98]">
                    {settings.folderSync.lastSyncedAt
                      ? `最終同期: ${new Date(settings.folderSync.lastSyncedAt).toLocaleString('ja-JP')}`
                      : 'まだ同期されていません'}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={syncBusy || !isFolderSyncSupported()}
                    onClick={() => void handlePickSyncFolder()}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1.5 text-[11px] font-medium text-[#F4F4F6] transition hover:border-[#3B82F6] disabled:opacity-40"
                  >
                    <FolderOpen className="h-3.5 w-3.5 text-[#3B82F6]" />
                    {settings.folderSync.enabled ? '変更' : 'フォルダを選択'}
                  </button>

                  {settings.folderSync.enabled && (
                    <>
                      <button
                        type="button"
                        disabled={syncBusy}
                        onClick={() => void handleSyncFolderNow()}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#10B981] px-2.5 py-1.5 text-[11px] font-semibold text-white transition hover:bg-[#059669] disabled:opacity-40"
                      >
                        {syncBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        今すぐ同期
                      </button>
                      <button
                        type="button"
                        disabled={syncBusy}
                        onClick={() => void handleDisconnectSyncFolder()}
                        className="rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2 py-1.5 text-[11px] text-[#8E8E98] transition hover:border-red-500/40 hover:text-red-400"
                      >
                        解除
                      </button>
                    </>
                  )}
                </div>
              </div>

              <label className="flex cursor-pointer items-center justify-between gap-2 text-xs">
                <span>
                  起動時・更新時・定期的に自動同期する
                  <span className="block text-[10px] text-[#8E8E98]">
                    フォルダへのアクセスが許可済みのとき、起動時・データ更新直後・定期的（約3分ごと）にバックグラウンドで差分マージします
                  </span>
                </span>
                <input
                  type="checkbox"
                  checked={settings.folderSync.autoSyncOnOpen}
                  onChange={(e) =>
                    void updateSettings({
                      folderSync: {
                        ...settings.folderSync,
                        autoSyncOnOpen: e.target.checked,
                      },
                    })
                  }
                  className="rounded border-[#26262C] bg-[#141418] text-[#10B981]"
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between gap-2 text-xs">
                <span>
                  Media Vault（保存済み画像・動画）も同期に含める
                  <span className="block text-[10px] text-[#8E8E98]">
                    通常はメタデータのみ同期します。別PCへの移行など実体ごと揃えたいときに ON にしてください
                  </span>
                </span>
                <input
                  type="checkbox"
                  checked={settings.folderSync.includeVaultMedia}
                  onChange={(e) =>
                    void updateSettings({
                      folderSync: {
                        ...settings.folderSync,
                        includeVaultMedia: e.target.checked,
                      },
                    })
                  }
                  className="rounded border-[#26262C] bg-[#141418] text-[#10B981]"
                />
              </label>

              {syncStatusMsg && (
                <div className="rounded-lg border border-[#26262C] bg-[#141418] px-3 py-1.5 text-[11px] text-[#93C5FD]">
                  {syncStatusMsg}
                </div>
              )}
            </div>
          </section>

          {/* 7.2 インポート / エクスポート・完全バックアップ */}
          {onOpenBackupModal && (
            <section className="space-y-2.5 border-t border-[#26262C] pt-4">
              <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider text-[#8E8E98] uppercase">
                <Download className="h-3.5 w-3.5 text-[#3B82F6]" />
                インポート / エクスポート・完全バックアップ
              </h3>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 p-3.5 text-xs">
                <div className="min-w-0 flex-1 text-[11px] text-[#8E8E98]">
                  CSV・JSON のインポート／エクスポート、および Media Vault（OPFS フル解像度画像・動画）や設定を含む完全バックアップ ZIP の書き出し・復元を行います。
                </div>
                <button
                  type="button"
                  onClick={onOpenBackupModal}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#3B82F6] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#2563EB]"
                >
                  <Download className="h-3.5 w-3.5" />
                  バックアップ / 復元を開く
                </button>
              </div>
            </section>
          )}

          {/* 6.8 ストレージ使用量 & 孤立キャッシュ掃除 */}
          <section className="space-y-3 border-t border-[#26262C] pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider text-[#8E8E98] uppercase">
                <HardDrive className="h-3.5 w-3.5 text-[#3B82F6]" />
                ストレージ使用量 ＆ 孤立キャッシュ掃除
              </h3>
              <button
                type="button"
                disabled={storageBusy}
                onClick={() => void loadStorageReport()}
                className="inline-flex items-center gap-1 rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1 text-[11px] font-medium text-[#8E8E98] transition hover:border-[#3B82F6]/50 hover:text-[#F4F4F6] disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3 w-3 ${storageBusy ? 'animate-spin' : ''}`}
                />
                再計測
              </button>
            </div>

            {storageReport ? (
              <div className="space-y-3 rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 p-3.5">
                {storageReport.browserUsageBytes !== null &&
                  storageReport.browserQuotaBytes !== null &&
                  storageReport.browserQuotaBytes > 0 && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-[#8E8E98]">
                          拡張機能ストレージ使用量（ブラウザ割り当て）
                        </span>
                        <span className="font-semibold text-[#F4F4F6] tabular-nums">
                          {formatBytes(storageReport.browserUsageBytes)} /{' '}
                          {formatBytes(storageReport.browserQuotaBytes)}
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-[#141418]">
                        <div
                          className="h-full rounded-full bg-[#3B82F6] transition-all"
                          style={{
                            width: `${Math.min(
                              100,
                              Math.max(
                                1,
                                (storageReport.browserUsageBytes /
                                  storageReport.browserQuotaBytes) *
                                  100,
                              ),
                            ).toFixed(1)}%`,
                          }}
                        />
                      </div>
                    </div>
                  )}

                <div className="grid gap-2.5 sm:grid-cols-3">
                  <div className="rounded-lg border border-[#26262C] bg-[#141418] p-2.5">
                    <div className="text-[10px] text-[#8E8E98]">
                      Media Vault (OPFS)
                    </div>
                    <div className="mt-0.5 text-sm font-bold text-[#10B981] tabular-nums">
                      {formatBytes(storageReport.vaultBytes)}
                    </div>
                    <div className="text-[10px] text-[#8E8E98] tabular-nums">
                      {storageReport.vaultMetaCount} ファイル
                    </div>
                  </div>

                  <div className="rounded-lg border border-[#26262C] bg-[#141418] p-2.5">
                    <div className="text-[10px] text-[#8E8E98]">
                      サムネキャッシュ (IDB)
                    </div>
                    <div className="mt-0.5 text-sm font-bold text-[#93C5FD] tabular-nums">
                      {formatBytes(storageReport.thumbnailBytes)}
                    </div>
                    <div className="text-[10px] text-[#8E8E98] tabular-nums">
                      {storageReport.thumbnailCount} 枚
                    </div>
                  </div>

                  <div className="rounded-lg border border-[#26262C] bg-[#141418] p-2.5">
                    <div className="text-[10px] text-[#8E8E98]">
                      孤立データ（解放可能）
                    </div>
                    <div
                      className={`mt-0.5 text-sm font-bold tabular-nums ${
                        storageReport.totalReclaimableBytes > 0 ||
                        storageReport.orphanTweetCount > 0
                          ? 'text-amber-300'
                          : 'text-[#8E8E98]'
                      }`}
                    >
                      {formatBytes(storageReport.totalReclaimableBytes)}
                    </div>
                    <div className="text-[10px] text-[#8E8E98] tabular-nums">
                      投稿 {storageReport.orphanTweetCount} / サムネ{' '}
                      {storageReport.orphanThumbnailCount} / OPFS{' '}
                      {storageReport.orphanVaultMetaCount +
                        storageReport.orphanOpfsFileCount}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#26262C] pt-2.5">
                  <p className="min-w-0 flex-1 text-[11px] text-[#8E8E98]">
                    どのアカウントからも参照されなくなった投稿・サムネ・OPFSファイルを安全に削除します。
                  </p>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={
                        storageBusy ||
                        (storageReport.orphanTweetCount === 0 &&
                          storageReport.orphanThumbnailCount === 0 &&
                          storageReport.orphanVaultMetaCount === 0 &&
                          storageReport.orphanOpfsFileCount === 0)
                      }
                      onClick={async () => {
                        setStorageBusy(true);
                        try {
                          const res = await cleanupOrphanedStorage();
                          await loadStorageReport();
                          const totalRemoved =
                            res.removedTweets +
                            res.removedThumbnails +
                            res.removedVaultMetas +
                            res.removedOrphanOpfsFiles;
                          onNotify?.(
                            totalRemoved > 0
                              ? `孤立データを掃除しました（${formatBytes(res.freedBytes)} 解放 / 投稿${res.removedTweets}・サムネ${res.removedThumbnails}・Vault${res.removedVaultMetas + res.removedOrphanOpfsFiles}）`
                              : '掃除対象の孤立データはありませんでした',
                          );
                        } finally {
                          setStorageBusy(false);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-[11px] font-semibold text-amber-200 transition hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      孤立キャッシュを掃除
                    </button>

                    {clearThumbsConfirm ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={storageBusy}
                          onClick={async () => {
                            setStorageBusy(true);
                            try {
                              const res = await clearAllThumbnailCache();
                              setClearThumbsConfirm(false);
                              await loadStorageReport();
                              onNotify?.(
                                `サムネキャッシュ ${res.removedCount}件（${formatBytes(res.freedBytes)}）を削除しました`,
                              );
                            } finally {
                              setStorageBusy(false);
                            }
                          }}
                          className="rounded-lg bg-rose-600 px-2.5 py-1.5 text-[11px] font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
                        >
                          本当に削除
                        </button>
                        <button
                          type="button"
                          disabled={storageBusy}
                          onClick={() => setClearThumbsConfirm(false)}
                          className="rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1.5 text-[11px] text-[#8E8E98] transition hover:text-[#F4F4F6]"
                        >
                          戻る
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={
                          storageBusy || storageReport.thumbnailCount === 0
                        }
                        onClick={() => setClearThumbsConfirm(true)}
                        className="rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1.5 text-[11px] font-medium text-[#8E8E98] transition hover:border-rose-500/50 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        サムネ全クリア
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 p-3.5 text-xs text-[#8E8E98]">
                ストレージ使用量を計測中...
              </div>
            )}
          </section>

          {/* 7.5. AI サジェスト連携（任意） */}
          <section className="space-y-3 border-t border-[#26262C] pt-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider text-[#8E8E98] uppercase">
                <Sparkles className="h-3.5 w-3.5 text-purple-400" />
                AI サジェスト連携（任意）
              </h3>
              {settings.aiSuggest.provider !== 'off' && aiTestResult?.ok && (
                <span className="rounded-full border border-purple-400/40 bg-purple-500/15 px-2 py-0.5 text-[10px] font-semibold text-purple-200">
                  接続確認済{aiTestResult.latencyMs ? ` (${aiTestResult.latencyMs}ms)` : ''}
                </span>
              )}
            </div>

            <div className="space-y-3 rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 p-3.5 text-xs">
              <p className="text-[11px] leading-relaxed text-[#8E8E98]">
                ローカル高速サジェストに加えて、ブラウザ内蔵AI（Chrome Gemini Nano / Edge Prompt API）、Gemini API、またはローカルLLM（Ollama / LM Studio 等）でポスト本文の意味理解を補強します。過去の類似分類例も自動でコンテキスト注入します。
              </p>

              <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-[#26262C] bg-[#141418] p-1 sm:grid-cols-4">
                {(
                  [
                    { id: 'off', label: 'OFF（ローカルのみ）' },
                    { id: 'browser_builtin', label: 'ブラウザ内蔵AI' },
                    { id: 'gemini', label: 'Gemini API' },
                    { id: 'openai_compatible', label: 'ローカルLLM' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      clearAiSuggestionCache();
                      setAiTestResult(null);
                      void updateSettings({
                        aiSuggest: {
                          ...settings.aiSuggest,
                          provider: opt.id,
                        },
                      });
                    }}
                    className={`rounded-md py-1.5 text-[11px] font-semibold transition ${
                      settings.aiSuggest.provider === opt.id
                        ? opt.id === 'off'
                          ? 'bg-[#26262C] text-[#F4F4F6]'
                          : 'bg-purple-600 text-white'
                        : 'text-[#8E8E98] hover:text-[#F4F4F6]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {settings.aiSuggest.provider !== 'off' && (
                <div className="space-y-3 border-t border-[#26262C] pt-3">
                  {/* 実行タイミング */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[#8E8E98]">
                      AI分析の実行タイミング
                    </span>
                    <div className="flex items-center gap-1 rounded-lg border border-[#26262C] bg-[#141418] p-1">
                      {(
                        [
                          { id: 'auto', label: '自動ハイブリッド（推奨）' },
                          { id: 'manual', label: '手動ボタンのみ' },
                        ] as const
                      ).map((mode) => (
                        <button
                          key={mode.id}
                          type="button"
                          onClick={() =>
                            void updateSettings({
                              aiSuggest: {
                                ...settings.aiSuggest,
                                triggerMode: mode.id,
                              },
                            })
                          }
                          className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                            settings.aiSuggest.triggerMode === mode.id
                              ? 'bg-[#3B82F6] text-white'
                              : 'text-[#8E8E98] hover:text-[#F4F4F6]'
                          }`}
                        >
                          {mode.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {settings.aiSuggest.provider === 'browser_builtin' ? (
                    <div className="rounded-lg border border-[#26262C] bg-[#141418]/90 px-3 py-2.5 text-[11px] leading-relaxed text-[#A1A1AA]">
                      Chrome / Edge に組み込まれたオンデバイス LLM（Prompt API / Gemini Nano 等）を使用します。APIキー不要・完全無料・端末外へデータ送信なしで動作します。下の「接続テスト」で利用可否を確認できます。
                    </div>
                  ) : settings.aiSuggest.provider === 'gemini' ? (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-[#8E8E98]">
                          Gemini API キー
                        </label>
                        <input
                          type="password"
                          value={aiApiKeyDraft}
                          onChange={(e) => setAiApiKeyDraft(e.target.value)}
                          onBlur={() => {
                            const trimmed = aiApiKeyDraft.trim();
                            if (trimmed !== settings.aiSuggest.geminiApiKey) {
                              clearAiSuggestionCache();
                              void updateSettings({
                                aiSuggest: {
                                  ...settings.aiSuggest,
                                  geminiApiKey: trimmed,
                                },
                              });
                            }
                          }}
                          placeholder="AIza..."
                          className="w-full rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1.5 text-xs text-[#F4F4F6] placeholder-[#6B6B76] outline-none focus:border-purple-400"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-[#8E8E98]">
                          使用モデル
                        </label>
                        <select
                          value={settings.aiSuggest.geminiModel}
                          onChange={(e) => {
                            clearAiSuggestionCache();
                            void updateSettings({
                              aiSuggest: {
                                ...settings.aiSuggest,
                                geminiModel: e.target.value,
                              },
                            });
                          }}
                          className="w-full rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1.5 text-xs text-[#F4F4F6] outline-none focus:border-purple-400"
                        >
                          {GEMINI_SUGGEST_MODELS.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="space-y-1">
                          <label className="block text-[11px] font-medium text-[#8E8E98]">
                            エンドポイント URL（OpenAI互換）
                          </label>
                          <input
                            type="text"
                            value={aiLocalUrlDraft}
                            onChange={(e) => setAiLocalUrlDraft(e.target.value)}
                            onBlur={() => {
                              const normalized =
                                normalizeLocalAiBaseUrl(aiLocalUrlDraft);
                              setAiLocalUrlDraft(normalized);
                              if (
                                normalized !== settings.aiSuggest.localBaseUrl
                              ) {
                                clearAiSuggestionCache();
                                void updateSettings({
                                  aiSuggest: {
                                    ...settings.aiSuggest,
                                    localBaseUrl: normalized,
                                  },
                                });
                              }
                            }}
                            placeholder="http://localhost:11434/v1"
                            className="w-full rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1.5 text-xs text-[#F4F4F6] placeholder-[#6B6B76] outline-none focus:border-purple-400"
                          />
                        </div>

                        <div className="space-y-1">
                          <label className="block text-[11px] font-medium text-[#8E8E98]">
                            モデル名（Ollama / LM Studio）
                          </label>
                          <input
                            type="text"
                            value={aiLocalModelDraft}
                            onChange={(e) =>
                              setAiLocalModelDraft(e.target.value)
                            }
                            onBlur={() => {
                              const trimmed = aiLocalModelDraft.trim();
                              if (trimmed !== settings.aiSuggest.localModel) {
                                clearAiSuggestionCache();
                                void updateSettings({
                                  aiSuggest: {
                                    ...settings.aiSuggest,
                                    localModel: trimmed,
                                  },
                                });
                              }
                            }}
                            placeholder="例: gemma3:4b, qwen2.5:7b"
                            className="w-full rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1.5 text-xs text-[#F4F4F6] placeholder-[#6B6B76] outline-none focus:border-purple-400"
                          />
                        </div>
                      </div>

                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-[#8E8E98]">
                          API キー（必要なサーバーのみ・任意）
                        </label>
                        <input
                          type="password"
                          value={aiLocalKeyDraft}
                          onChange={(e) => setAiLocalKeyDraft(e.target.value)}
                          onBlur={() => {
                            const trimmed = aiLocalKeyDraft.trim();
                            if (
                              trimmed !== (settings.aiSuggest.localApiKey ?? '')
                            ) {
                              void updateSettings({
                                aiSuggest: {
                                  ...settings.aiSuggest,
                                  localApiKey: trimmed,
                                },
                              });
                            }
                          }}
                          placeholder="通常は空欄のままでOK"
                          className="w-full rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1.5 text-xs text-[#F4F4F6] placeholder-[#6B6B76] outline-none focus:border-purple-400"
                        />
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[10px] text-[#8E8E98]">
                      ※ 結果はポストごとにキャッシュされ、無駄な再送信を抑えます
                    </span>
                    <button
                      type="button"
                      disabled={aiTesting}
                      onClick={() => {
                        void (async () => {
                          setAiTesting(true);
                          try {
                            const draftConfig = {
                              ...settings.aiSuggest,
                              geminiApiKey: aiApiKeyDraft.trim(),
                              localBaseUrl:
                                normalizeLocalAiBaseUrl(aiLocalUrlDraft),
                              localModel: aiLocalModelDraft.trim(),
                              localApiKey: aiLocalKeyDraft.trim(),
                            };
                            setAiLocalUrlDraft(draftConfig.localBaseUrl);
                            const granted =
                              await requestAiHostPermission(draftConfig);
                            if (!granted) {
                              setAiTestResult({
                                ok: false,
                                provider: draftConfig.provider,
                                error: 'ホスト接続権限が許可されませんでした',
                              });
                              return;
                            }
                            await updateSettings({ aiSuggest: draftConfig });
                            let res: AiHealthCheckResult | null = null;
                            if (
                              typeof chrome !== 'undefined' &&
                              chrome.runtime?.id &&
                              chrome.runtime.sendMessage
                            ) {
                              res = (await chrome.runtime.sendMessage({
                                type: 'AI_SUGGEST_HEALTH_CHECK',
                                aiSuggest: draftConfig,
                              })) as AiHealthCheckResult | null;
                            }
                            if (!res) {
                              res = await testAiSuggestConnection(draftConfig);
                            }
                            setAiTestResult(res);
                          } finally {
                            setAiTesting(false);
                          }
                        })();
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-purple-400/50 bg-purple-500/15 px-3 py-1.5 text-xs font-medium text-purple-200 transition hover:bg-purple-500/25 disabled:opacity-50"
                    >
                      {aiTesting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      接続テスト
                    </button>
                  </div>

                  {aiTestResult && (
                    <div
                      className={`space-y-1.5 rounded-lg border px-3 py-2 text-[11px] ${
                        aiTestResult.ok
                          ? 'border-purple-400/40 bg-purple-500/10 text-purple-200'
                          : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                      }`}
                    >
                      <div>
                        {aiTestResult.ok
                          ? `接続成功${aiTestResult.model ? ` (モデル: ${aiTestResult.model})` : ''}${aiTestResult.latencyMs ? ` · ${aiTestResult.latencyMs}ms` : ''}`
                          : `接続できませんでした: ${aiTestResult.error ?? 'エラー'}`}
                      </div>
                      {aiTestResult.availableModels &&
                        aiTestResult.availableModels.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1 pt-0.5">
                            <span className="text-[10px] text-[#A1A1AA]">
                              検出モデル（クリックで設定）:
                            </span>
                            {aiTestResult.availableModels
                              .slice(0, 8)
                              .map((m) => (
                                <button
                                  key={m}
                                  type="button"
                                  onClick={() => {
                                    setAiLocalModelDraft(m);
                                    clearAiSuggestionCache();
                                    void updateSettings({
                                      aiSuggest: {
                                        ...settings.aiSuggest,
                                        localModel: m,
                                      },
                                    });
                                  }}
                                  className="rounded border border-purple-400/35 bg-[#141418] px-1.5 py-0.5 text-[10px] text-purple-200 hover:border-purple-300"
                                >
                                  {m}
                                </button>
                              ))}
                          </div>
                        )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>

          {/* 7.6. ローカル意味検索・埋め込みモデル（ruri-v3-30m / 任意） */}
          <section className="space-y-3 border-t border-[#26262C] pt-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider text-[#8E8E98] uppercase">
                <HardDrive className="h-3.5 w-3.5 text-cyan-400" />
                ローカル意味検索エンジン（ruri-v3-30m・任意）
              </h3>
              {settings.localEmbedding.enabled && embeddingStatus && (
                <span className="rounded-full border border-cyan-400/40 bg-cyan-500/15 px-2 py-0.5 text-[10px] font-semibold text-cyan-200">
                  {embeddingStatus.indexing
                    ? 'インデックス作成中...'
                    : `${embeddingStatus.indexedTweets} / ${embeddingStatus.totalTweets} 件済`}
                </span>
              )}
            </div>

            <div className="space-y-3 rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 p-3.5 text-xs">
              <label className="flex cursor-pointer items-center justify-between gap-2">
                <span>
                  <span className="font-medium text-[#F4F4F6]">
                    日本語埋め込みモデル（ruri-v3-30m INT8）を有効にする
                  </span>
                  <span className="mt-0.5 block text-[10px] leading-relaxed text-[#8E8E98]">
                    初回のみ約38MBのモデルを取得し、ブラウザ内の Offscreen Document（WebGPU/WASM）で完全ローカル推論します。意味が近い過去ブックマークからタグ・フォルダ候補を補強します。
                  </span>
                </span>
                <input
                  type="checkbox"
                  checked={settings.localEmbedding.enabled}
                  onChange={(e) => {
                    const enabled = e.target.checked;
                    void updateSettings({
                      localEmbedding: {
                        ...settings.localEmbedding,
                        enabled,
                      },
                    }).then(() => loadEmbeddingStatus());
                  }}
                  className="h-4 w-4 accent-cyan-500"
                />
              </label>

              {settings.localEmbedding.enabled && (
                <div className="space-y-3 border-t border-[#26262C] pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[#8E8E98]">
                      量子化モード
                    </span>
                    <div className="flex items-center gap-1 rounded-lg border border-[#26262C] bg-[#141418] p-1">
                      {(
                        [
                          { id: 'q8', label: 'INT8（推奨・軽量）' },
                          { id: 'fp32', label: 'FP32（高精度）' },
                        ] as const
                      ).map((q) => (
                        <button
                          key={q.id}
                          type="button"
                          onClick={() =>
                            void updateSettings({
                              localEmbedding: {
                                ...settings.localEmbedding,
                                quantization: q.id,
                              },
                            })
                          }
                          className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                            settings.localEmbedding.quantization === q.id
                              ? 'bg-cyan-600 text-white'
                              : 'text-[#8E8E98] hover:text-[#F4F4F6]'
                          }`}
                        >
                          {q.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {embeddingStatus && (
                    <div className="grid grid-cols-3 gap-2 rounded-lg border border-[#26262C] bg-[#141418] p-2.5 text-[11px]">
                      <div>
                        <div className="text-[10px] text-[#8E8E98]">推論バックエンド</div>
                        <div className="font-semibold text-[#F4F4F6]">
                          {embeddingStatus.backend === 'webgpu'
                            ? 'WebGPU'
                            : embeddingStatus.backend === 'wasm'
                              ? 'WASM (CPU)'
                              : '待機中'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-[#8E8E98]">ツイート</div>
                        <div className="font-semibold text-[#F4F4F6]">
                          {embeddingStatus.indexedTweets} / {embeddingStatus.totalTweets}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-[#8E8E98]">フォルダ/タグ</div>
                        <div className="font-semibold text-[#F4F4F6]">
                          {embeddingStatus.indexedEntities} 件
                        </div>
                      </div>
                    </div>
                  )}

                  {embeddingStatus?.lastError && (
                    <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                      エラー: {embeddingStatus.lastError}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={embeddingBusy || embeddingStatus?.indexing}
                      onClick={() => {
                        void (async () => {
                          setEmbeddingBusy(true);
                          try {
                            const res = (await chrome.runtime.sendMessage({
                              type: 'EMBEDDING_INDEX_ALL',
                              forceReindex: false,
                            })) as { ok: boolean; status?: LocalEmbeddingStatus } | undefined;
                            if (res?.ok && res.status) {
                              setEmbeddingStatus(res.status);
                            }
                          } finally {
                            setEmbeddingBusy(false);
                          }
                        })();
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/50 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 transition hover:bg-cyan-500/25 disabled:opacity-50"
                    >
                      {embeddingBusy || embeddingStatus?.indexing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      未登録分をインデックス作成
                    </button>
                    <button
                      type="button"
                      disabled={embeddingBusy || embeddingStatus?.indexing}
                      onClick={() => {
                        void (async () => {
                          setEmbeddingBusy(true);
                          try {
                            const res = (await chrome.runtime.sendMessage({
                              type: 'EMBEDDING_CLEAR',
                            })) as { ok: boolean; status?: LocalEmbeddingStatus } | undefined;
                            if (res?.ok && res.status) {
                              setEmbeddingStatus(res.status);
                            }
                          } finally {
                            setEmbeddingBusy(false);
                          }
                        })();
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#26262C] bg-[#141418] px-3 py-1.5 text-xs font-medium text-[#A1A1AA] transition hover:border-red-500/40 hover:text-red-300 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      インデックス消去
                    </button>
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* 8. 外部連携（Comiket Planner） */}
          <section className="space-y-3 border-t border-[#26262C] pt-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider text-[#8E8E98] uppercase">
                <Ticket className="h-3.5 w-3.5 text-[#10B981]" />
                コミケツール連携（Comiket Planner）
              </h3>
              {settings.comiketIntegration.enabled && comiketTestResult?.ok && (
                <span className="rounded-full border border-[#10B981]/40 bg-[#10B981]/15 px-2 py-0.5 text-[10px] font-semibold text-[#10B981]">
                  接続確認済 {comiketTestResult.activeEvent ? `(${comiketTestResult.activeEvent})` : ''}
                </span>
              )}
            </div>

            <div className="space-y-3 rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 p-3.5 text-xs">
              <label className="flex cursor-pointer items-center justify-between gap-2">
                <span>
                  <span className="font-medium text-[#F4F4F6]">
                    コミケツールと連携する
                  </span>
                  <span className="mt-0.5 block text-[10px] text-[#8E8E98]">
                    有効にした場合のみ、コミケツール送信ボタン・送信済バッジ・差分絞り込み・画像同梱ZIPが表示されます
                  </span>
                </span>
                <input
                  type="checkbox"
                  checked={settings.comiketIntegration.enabled}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    void (async () => {
                      if (!checked) {
                        useDashboardStore.getState().setComiketSyncState('all');
                        setComiketTestResult(null);
                        onComiketHealthChange?.(null);
                        await updateSettings({
                          comiketIntegration: {
                            ...settings.comiketIntegration,
                            enabled: false,
                          },
                        });
                        return;
                      }
                      const base = normalizeComiketBaseUrl(comiketBaseUrlDraft);
                      const granted = await requestComiketHostPermission(base);
                      if (!granted) {
                        onNotify?.('指定URLへの接続権限が許可されませんでした');
                        return;
                      }
                      const trimmedToken = comiketApiTokenDraft.trim();
                      await updateSettings({
                        comiketIntegration: {
                          ...settings.comiketIntegration,
                          enabled: true,
                          baseUrl: base,
                          apiToken: trimmedToken,
                        },
                      });
                      const health = await checkComiketHealth(base, {
                        apiToken: trimmedToken,
                      });
                      setComiketTestResult(health);
                      onComiketHealthChange?.(health);
                    })();
                  }}
                  className="rounded border-[#26262C] bg-[#141418] text-[#10B981]"
                />
              </label>

              {settings.comiketIntegration.enabled && (
                <div className="space-y-3 border-t border-[#26262C] pt-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-[#8E8E98]">
                        ベース URL
                      </label>
                      <input
                        type="text"
                        value={comiketBaseUrlDraft}
                        onChange={(e) => setComiketBaseUrlDraft(e.target.value)}
                        onBlur={() => {
                          const normalized =
                            normalizeComiketBaseUrl(comiketBaseUrlDraft);
                          setComiketBaseUrlDraft(normalized);
                          if (normalized !== settings.comiketIntegration.baseUrl) {
                            void updateSettings({
                              comiketIntegration: {
                                ...settings.comiketIntegration,
                                baseUrl: normalized,
                              },
                            });
                          }
                        }}
                        placeholder="https://comiket-planner-production.up.railway.app または http://localhost:3456"
                        className="w-full rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1.5 text-xs text-[#F4F4F6] placeholder-[#6B6B76] outline-none focus:border-[#3B82F6]"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-[#8E8E98]">
                        対象イベント名オーバーライド（任意）
                      </label>
                      <input
                        type="text"
                        value={comiketTargetEventDraft}
                        onChange={(e) =>
                          setComiketTargetEventDraft(e.target.value)
                        }
                        onBlur={() => {
                          const trimmed = comiketTargetEventDraft.trim();
                          if (
                            trimmed !==
                            (settings.comiketIntegration.defaultTargetEvent ?? '')
                          ) {
                            void updateSettings({
                              comiketIntegration: {
                                ...settings.comiketIntegration,
                                defaultTargetEvent: trimmed,
                              },
                            });
                          }
                        }}
                        placeholder="空欄時は接続先の activeEvent を自動採用"
                        className="w-full rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1.5 text-xs text-[#F4F4F6] placeholder-[#6B6B76] outline-none focus:border-[#3B82F6]"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] font-medium text-[#8E8E98]">
                      外部連携トークン（クラウド版用・任意）
                    </label>
                    <input
                      type="password"
                      value={comiketApiTokenDraft}
                      onChange={(e) => setComiketApiTokenDraft(e.target.value)}
                      onBlur={() => {
                        const trimmed = comiketApiTokenDraft.trim();
                        if (trimmed !== (settings.comiketIntegration.apiToken ?? '')) {
                          void updateSettings({
                            comiketIntegration: {
                              ...settings.comiketIntegration,
                              apiToken: trimmed,
                            },
                          });
                        }
                      }}
                      placeholder="cpk_...（Comiket Planner のアカウントメニュー → 外部連携トークンで発行）"
                      className="w-full rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1.5 font-mono text-xs text-[#F4F4F6] placeholder-[#6B6B76] outline-none focus:border-[#3B82F6]"
                    />
                    <p className="text-[10px] text-[#8E8E98]">
                      クラウド版（共有モード）へ送信する際の認証に使います（同じブラウザでログイン済みなら空欄でも動作する場合があります）。同期JSONには出力されません。
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-[#F4F4F6]">
                      <input
                        type="checkbox"
                        checked={settings.comiketIntegration.showSentBadgeOnCard}
                        onChange={(e) =>
                          void updateSettings({
                            comiketIntegration: {
                              ...settings.comiketIntegration,
                              showSentBadgeOnCard: e.target.checked,
                            },
                          })
                        }
                        className="rounded border-[#26262C] bg-[#141418] text-[#10B981]"
                      />
                      <span>カードに送信済バッジ（🎫 イベント名）を表示</span>
                    </label>

                    <button
                      type="button"
                      disabled={comiketTesting}
                      onClick={() => {
                        void (async () => {
                          setComiketTesting(true);
                          try {
                            const base =
                              normalizeComiketBaseUrl(comiketBaseUrlDraft);
                            setComiketBaseUrlDraft(base);
                            const granted =
                              await requestComiketHostPermission(base);
                            if (!granted) {
                              const fail: ComiketHealthResult = {
                                ok: false,
                                error: 'ホスト接続権限が拒否されました',
                                checkedAt: Date.now(),
                              };
                              setComiketTestResult(fail);
                              onComiketHealthChange?.(fail);
                              return;
                            }
                            const trimmedToken = comiketApiTokenDraft.trim();
                            if (
                              base !== settings.comiketIntegration.baseUrl ||
                              trimmedToken !== (settings.comiketIntegration.apiToken ?? '')
                            ) {
                              await updateSettings({
                                comiketIntegration: {
                                  ...settings.comiketIntegration,
                                  baseUrl: base,
                                  apiToken: trimmedToken,
                                },
                              });
                            }
                            const res = await checkComiketHealth(base, {
                              apiToken: trimmedToken,
                            });
                            setComiketTestResult(res);
                            onComiketHealthChange?.(res);
                          } finally {
                            setComiketTesting(false);
                          }
                        })();
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#10B981]/50 bg-[#10B981]/15 px-3 py-1.5 text-xs font-medium text-[#10B981] transition hover:bg-[#10B981]/25 disabled:opacity-50"
                    >
                      {comiketTesting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      接続テスト
                    </button>
                  </div>

                  {comiketTestResult && (
                    <div
                      className={`rounded-lg border px-3 py-2 text-[11px] ${
                        comiketTestResult.ok
                          ? 'border-[#10B981]/40 bg-[#10B981]/10 text-[#10B981]'
                          : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                      }`}
                    >
                      {comiketTestResult.ok
                        ? `接続成功: ${comiketTestResult.app || 'comiket-planner'} ${comiketTestResult.version ? `v${comiketTestResult.version}` : ''} / アクティブイベント: ${comiketTestResult.activeEvent || '未設定'}${comiketTestResult.userDisplayName ? ` / 認証済: ${comiketTestResult.userDisplayName}` : ''}`
                        : `接続できませんでした: ${comiketTestResult.error || 'サーバー未起動'}`}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#26262C] pt-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium text-[#F4F4F6]">
                        送信済みフラグのリセット
                      </div>
                      <p className="text-[10px] text-[#8E8E98]">
                        MarkVault X 側の送信済みマーク（🎫）のみを解除して未送信に戻します（コミケツール側のデータは削除されません）
                      </p>
                    </div>
                    {comiketResetConfirm ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={comiketResetBusy}
                          onClick={async () => {
                            setComiketResetBusy(true);
                            try {
                              const count = await clearComiketExportFlags();
                              setComiketResetConfirm(false);
                              onNotify?.(
                                count > 0
                                  ? `${count}件のコミケ送信済みフラグを解除しました`
                                  : '解除対象の送信済みフラグはありませんでした',
                              );
                            } finally {
                              setComiketResetBusy(false);
                            }
                          }}
                          className="rounded-lg bg-rose-600 px-2.5 py-1.5 text-[11px] font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
                        >
                          {comiketResetBusy ? '解除中...' : '本当に全件解除'}
                        </button>
                        <button
                          type="button"
                          disabled={comiketResetBusy}
                          onClick={() => setComiketResetConfirm(false)}
                          className="rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1.5 text-[11px] text-[#8E8E98] transition hover:text-[#F4F4F6]"
                        >
                          戻る
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setComiketResetConfirm(true)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-[11px] font-medium text-rose-300 transition hover:bg-rose-500/20"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        全件の送信済みフラグを解除
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* 9. 最下部: 削除オプション・非表示アイテム・ゴミ箱管理 */}
          <section className="space-y-2.5 border-t border-[#26262C] pt-4">
            <h3 className="text-xs font-semibold tracking-wider text-[#8E8E98] uppercase">
              詳細・プライバシー（削除設定・非表示・ゴミ箱）
            </h3>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 p-3.5">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="text-xs font-medium text-[#F4F4F6]">
                  拡張機能側で削除したときの X 本体ブックマークの扱い
                </div>
                <p className="text-[11px] text-[#8E8E98]">
                  「MarkVault X からのみ削除」を選ぶと、削除直後に画面右下の通知から任意で X 本体のブックマークも解除できます。
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1 rounded-lg border border-[#26262C] bg-[#141418] p-1">
                <button
                  type="button"
                  onClick={() =>
                    void updateSettings({ deleteFromXOnRemove: false })
                  }
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                    !settings.deleteFromXOnRemove
                      ? 'bg-[#3B82F6] text-white'
                      : 'text-[#8E8E98] hover:text-[#F4F4F6]'
                  }`}
                >
                  MarkVault X からのみ削除
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void updateSettings({ deleteFromXOnRemove: true })
                  }
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                    settings.deleteFromXOnRemove
                      ? 'bg-rose-600 text-white'
                      : 'text-[#8E8E98] hover:text-[#F4F4F6]'
                  }`}
                >
                  X 本体からも自動解除
                </button>
              </div>
            </div>
            <div className="space-y-2 rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 p-3.5">
              <label className="flex cursor-pointer items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-2 font-medium text-[#F4F4F6]">
                  <EyeOff className="h-3.5 w-3.5 text-[#8E8E98]" />
                  非表示アイテムを表示（このセッションのみ）
                </span>
                <input
                  type="checkbox"
                  checked={showHiddenInSession}
                  onChange={(e) => setShowHiddenInSession(e.target.checked)}
                  className="rounded border-[#26262C] bg-[#141418] text-[#3B82F6]"
                />
              </label>
              <p className="text-[11px] text-[#8E8E98]">
                ページのリロードまたはタブを閉じると、自動的に OFF にリセットされます。
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('bookmarks');
                    setViewStatusMode('hidden');
                    onClose();
                  }}
                  className="rounded-lg border border-[#26262C] bg-[#141418] px-3 py-1.5 text-xs font-medium text-[#8E8E98] transition hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]"
                >
                  非表示一覧を開く ({hiddenCount}件)
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 p-3.5">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[#F4F4F6]">
                  <Trash2 className="h-3.5 w-3.5 text-red-400" />
                  <span>ゴミ箱</span>
                  <span className="rounded-full border border-[#26262C] bg-[#141418] px-2 py-0.5 text-[10px] font-semibold text-[#8E8E98] tabular-nums">
                    {trashedCount}件
                  </span>
                </div>
                <p className="text-[11px] text-[#8E8E98]">
                  削除したブックマークはまずゴミ箱へ移動します。元の状態へ復元したり、完全に削除したりできます。
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('bookmarks');
                    setViewStatusMode('trashed');
                    onClose();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#26262C] bg-[#141418] px-3 py-1.5 text-xs font-medium text-[#F4F4F6] transition hover:border-red-500/50 hover:text-red-300"
                >
                  <Trash2 className="h-3.5 w-3.5 text-red-400" />
                  ゴミ箱を開く ({trashedCount}件)
                </button>
                {trashedCount > 0 && onEmptyTrash && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onEmptyTrash();
                    }}
                    className="rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-1.5 text-xs font-semibold text-red-300 transition hover:bg-red-500/25"
                  >
                    すべて削除
                  </button>
                )}
              </div>
            </div>
          </section>

          {/* 10. ヘルプ・使い方ガイド */}
          {(onOpenHelp || onOpenTutorial) && (
            <section className="space-y-2.5 border-t border-[#26262C] pt-4">
              <h3 className="text-xs font-semibold tracking-wider text-[#8E8E98] uppercase">
                ヘルプ・使い方ガイド
              </h3>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 p-3.5">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#F4F4F6]">
                    <BookOpen className="h-3.5 w-3.5 text-[#3B82F6]" />
                    <span>詳しい使い方・仕様 / チュートリアル</span>
                  </div>
                  <p className="text-[11px] text-[#8E8E98]">
                    検索演算子や長押し操作、自動同期など、MarkVault X の詳しい使い方・仕様を確認できます。
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {onOpenHelp && (
                    <button
                      type="button"
                      onClick={() => {
                        handleSafeClose();
                        onOpenHelp();
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#3B82F6] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#2563EB]"
                    >
                      <BookOpen className="h-3.5 w-3.5" />
                      ヘルプページを開く
                    </button>
                  )}
                  {onOpenTutorial && (
                    <button
                      type="button"
                      onClick={() => {
                        handleSafeClose();
                        onOpenTutorial();
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#26262C] bg-[#141418] px-3 py-1.5 text-xs font-medium text-[#F4F4F6] transition hover:border-[#3B82F6]/50"
                    >
                      チュートリアル
                    </button>
                  )}
                </div>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
