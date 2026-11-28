import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArchiveRestore,
  Check,
  Download,
  FileJson,
  FileSpreadsheet,
  HardDriveDownload,
  Loader2,
  Ticket,
  Upload,
  X,
} from 'lucide-react';
import { db, upsertAccountInfo } from '../../db/dexie';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock';
import { isTopmostExternalModal } from '../utils/modalStack';
import type { ExportImportTab } from '../store/useDashboardStore';
import {
  downloadFullBackupZip,
  inspectFullBackupZip,
  restoreFullBackupZip,
  type BackupProgress,
  type BackupZipPreview,
} from '../utils/backupZip';
import { exportComiketBundleZip } from '../utils/comiketBundleZip';
import {
  executeCsvImport,
  exportBookmarksCsv,
  previewCsvImport,
  type CsvImportPreview,
} from '../utils/csvHandler';
import {
  buildBookmarksJsonPayload,
  executeJsonImport,
  exportBookmarksJson,
  parseAndPreviewJsonImport,
  type JsonImportPreview,
} from '../utils/jsonTransfer';
import { mergeAndFilterBookmarks } from '../utils/bookmarkSelectors';
import type {
  Account,
  AccountBookmark,
  ExportScope,
  Folder,
  MergedBookmarkItem,
  SmartFolder,
  Tag,
  TweetEntity,
} from '../../types';

interface ExportImportModalProps {
  open: boolean;
  initialTab: ExportImportTab;
  defaultScope: ExportScope;
  accounts: Account[];
  tweets: TweetEntity[];
  accountBookmarks: AccountBookmark[];
  folders: Folder[];
  tags: Tag[];
  smartFolders: SmartFolder[];
  resolvedAccountId: string | null;
  lastActiveAccountId: string | null;
  filteredItems: MergedBookmarkItem[];
  selectedItems: MergedBookmarkItem[];
  thumbnailCount: number;
  vaultMetaCount: number;
  comiketEnabled?: boolean;
  comiketTargetEvent?: string;
  onSettingsRestored?: () => void;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

export function ExportImportModal({
  open,
  initialTab,
  defaultScope,
  accounts,
  tweets,
  accountBookmarks,
  folders,
  tags,
  smartFolders,
  resolvedAccountId,
  lastActiveAccountId,
  filteredItems,
  selectedItems,
  thumbnailCount,
  vaultMetaCount,
  comiketEnabled = false,
  comiketTargetEvent = '',
  onSettingsRestored,
  onNotify,
  onClose,
}: ExportImportModalProps) {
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

  const [activeTab, setActiveTab] = useState<ExportImportTab>(initialTab);
  const [exportScope, setExportScope] = useState<ExportScope>(defaultScope);
  const [exportAccountMode, setExportAccountMode] = useState<'current' | 'all'>(
    resolvedAccountId ? 'current' : 'all',
  );
  const [busy, setBusy] = useState(false);

  // CSV / JSON インポート状態
  const [importKind, setImportKind] = useState<'csv' | 'json' | null>(null);
  const [importFilename, setImportFilename] = useState<string>('');
  const [csvPreview, setCsvPreview] = useState<CsvImportPreview | null>(null);
  const [jsonPreview, setJsonPreview] = useState<JsonImportPreview | null>(null);
  const [csvTargetAccountId, setCsvTargetAccountId] = useState<string>(
    resolvedAccountId ?? accounts[0]?.id ?? '',
  );
  const [jsonImportMode, setJsonImportMode] = useState<'merge' | 'overwrite'>(
    'merge',
  );

  // 完全バックアップ ZIP 状態
  const [backupProgress, setBackupProgress] = useState<BackupProgress | null>(
    null,
  );
  const [backupFile, setBackupFile] = useState<File | null>(null);
  const [backupPreview, setBackupPreview] = useState<BackupZipPreview | null>(
    null,
  );
  const [backupRestoreMode, setBackupRestoreMode] = useState<
    'merge' | 'overwrite'
  >('merge');

  const importFileRef = useRef<HTMLInputElement>(null);
  const backupFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setExportScope(
      defaultScope === 'selected' && selectedItems.length === 0
        ? 'filtered'
        : defaultScope,
    );
    setExportAccountMode(resolvedAccountId ? 'current' : 'all');
    setCsvTargetAccountId(resolvedAccountId ?? accounts[0]?.id ?? '');
    setImportKind(null);
    setImportFilename('');
    setCsvPreview(null);
    setJsonPreview(null);
    setBackupProgress(null);
    setBackupFile(null);
    setBackupPreview(null);
  }, [
    open,
    initialTab,
    defaultScope,
    selectedItems.length,
    resolvedAccountId,
    accounts,
  ]);

  const folderMap = useMemo(
    () => new Map(folders.map((f) => [f.id, f])),
    [folders],
  );
  const tagMap = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags]);

  const allLibraryItems = useMemo(() => {
    if (!open) return [];
    return mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks,
      lastActiveAccountId,
      accountScope:
        exportAccountMode === 'current' && resolvedAccountId
          ? { mode: 'account', accountId: resolvedAccountId }
          : { mode: 'all' },
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      includeArchived: true,
      showHiddenInSession: true,
    }).items;
  }, [
    open,
    accounts,
    tweets,
    accountBookmarks,
    lastActiveAccountId,
    exportAccountMode,
    resolvedAccountId,
  ]);

  const scopedItemsForCsv = useMemo(() => {
    if (exportScope === 'selected') return selectedItems;
    if (exportScope === 'filtered') return filteredItems;
    return allLibraryItems;
  }, [exportScope, selectedItems, filteredItems, allLibraryItems]);

  if (!open) return null;

  const handleExportCsv = async () => {
    if (scopedItemsForCsv.length === 0 || busy) return;
    setBusy(true);
    try {
      const count = await exportBookmarksCsv({
        scope: exportScope,
        items: scopedItemsForCsv,
        folderMap,
        tagMap,
      });
      onNotify(`${count}件のブックマークを CSV エクスポートしました`);
    } finally {
      setBusy(false);
    }
  };

  const handleExportJson = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const payload = buildBookmarksJsonPayload({
        scope: exportScope,
        accountMode: exportAccountMode,
        resolvedAccountId,
        accounts,
        tweets,
        accountBookmarks,
        folders,
        tags,
        smartFolders,
        filteredItems,
        selectedItems,
      });
      const count = await exportBookmarksJson(payload);
      if (count > 0) {
        onNotify(`${count}件のブックマークを JSON エクスポートしました`);
      } else {
        onNotify('エクスポート対象のブックマークがありませんでした');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleExportComiketBundle = async () => {
    if (scopedItemsForCsv.length === 0 || busy) return;
    setBusy(true);
    try {
      const res = await exportComiketBundleZip({
        items: scopedItemsForCsv,
        folderMap,
        tagMap,
        scopeSlug: exportScope,
        targetEvent: comiketTargetEvent,
      });
      onNotify(
        `コミケ同梱ZIP (${res.itemCount}件 / 画像${res.imageCount}枚) を出力しました`,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSelectImportFile = async (file: File) => {
    setImportFilename(file.name);
    setCsvPreview(null);
    setJsonPreview(null);
    const text = await file.text();
    const isJson =
      file.name.toLowerCase().endsWith('.json') || text.trimStart().startsWith('{');

    if (isJson) {
      setImportKind('json');
      setJsonPreview(parseAndPreviewJsonImport(text));
      return;
    }

    setImportKind('csv');
    const previewTargetId =
      csvTargetAccountId || resolvedAccountId || accounts[0]?.id || 'local_import';
    const preview = await previewCsvImport({
      csvText: text,
      targetAccountId: previewTargetId,
      database: db,
    });
    setCsvPreview(preview);
  };

  const handleRecomputeCsvPreview = async (
    fileText: string,
    targetId: string,
  ) => {
    const preview = await previewCsvImport({
      csvText: fileText,
      targetAccountId: targetId,
      database: db,
    });
    setCsvPreview(preview);
  };

  const handleExecuteCsvImport = async () => {
    if (!csvPreview || csvPreview.validRows.length === 0 || busy) return;
    setBusy(true);
    try {
      let targetAccId = csvTargetAccountId || resolvedAccountId || accounts[0]?.id;
      if (!targetAccId) {
        const created = await upsertAccountInfo({
          id: 'local_import',
          handle: 'local_import',
          name: 'ローカルインポート',
          avatarUrl: '',
          lastSyncedAt: Date.now(),
        });
        targetAccId = created.id;
      }

      const result = await executeCsvImport({
        preview: csvPreview,
        targetAccountId: targetAccId,
        database: db,
      });
      onNotify(
        `CSV インポート完了: 新規 ${result.addedCount}件 / 更新 ${result.updatedCount}件` +
          (result.skippedCount > 0 ? ` / スキップ ${result.skippedCount}件` : ''),
      );
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const handleExecuteJsonImport = async () => {
    if (!jsonPreview?.valid || !jsonPreview.payload || busy) return;
    setBusy(true);
    try {
      const result = await executeJsonImport({
        payload: jsonPreview.payload,
        mode: jsonImportMode,
        database: db,
      });
      onNotify(
        `JSON インポート完了 (${jsonImportMode === 'overwrite' ? '上書き' : 'マージ'}): ${result.accountBookmarks}件`,
      );
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const handleCreateFullBackup = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const manifest = await downloadFullBackupZip((p) => setBackupProgress(p));
      onNotify(
        `完全バックアップ ZIP を出力しました（ポスト ${manifest.counts.tweets}件 / Vault ${manifest.counts.vaultFiles}件）`,
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'バックアップ作成に失敗しました',
      );
    } finally {
      setBusy(false);
      setBackupProgress(null);
    }
  };

  const handleSelectBackupFile = async (file: File) => {
    setBackupFile(file);
    setBackupPreview(await inspectFullBackupZip(file));
  };

  const handleRestoreBackup = async () => {
    if (!backupFile || !backupPreview?.valid || busy) return;
    setBusy(true);
    try {
      const res = await restoreFullBackupZip({
        file: backupFile,
        mode: backupRestoreMode,
        onProgress: (p) => setBackupProgress(p),
      });
      if (res.restoredSettings) {
        onSettingsRestored?.();
      }
      onNotify(
        `バックアップ復元完了: ブックマーク ${res.accountBookmarks}件 / サムネ ${res.restoredThumbnails}件 / Vault ${res.restoredVaultFiles}件` +
          (res.restoredSettings ? '（設定も復元）' : ''),
      );
      onClose();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'バックアップ復元に失敗しました',
      );
    } finally {
      setBusy(false);
      setBackupProgress(null);
    }
  };

  const progressRatio =
    backupProgress && backupProgress.total > 0
      ? Math.min(100, Math.round((backupProgress.done / backupProgress.total) * 100))
      : 0;

  const handleSafeClose = () => {
    (document.activeElement as HTMLElement | null)?.blur();
    onClose();
  };

  return (
    <div
      onClick={handleSafeClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="インポート / エクスポート・完全バックアップ"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#26262C] bg-[#141418] text-[#F4F4F6] shadow-2xl"
      >
        {/* ヘッダー */}
        <div className="flex items-center justify-between border-b border-[#26262C] px-5 py-4">
          <div className="flex items-center gap-2">
            <HardDriveDownload className="h-4 w-4 text-[#3B82F6]" />
            <h2 className="text-sm font-bold">
              インポート / エクスポート・完全バックアップ
            </h2>
          </div>
          <button
            type="button"
            onClick={handleSafeClose}
            aria-label="閉じる"
            className="rounded-lg p-1 text-[#8E8E98] hover:bg-[#26262C] hover:text-[#F4F4F6]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* タブ */}
        <div className="flex gap-1 border-b border-[#26262C] bg-[#0A0A0C]/50 px-5 py-2.5">
          {(
            [
              { id: 'import', label: 'インポート', icon: Download },
              { id: 'export', label: 'エクスポート', icon: Upload },
              { id: 'backup', label: '完全バックアップ', icon: ArchiveRestore },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === id
                  ? 'bg-[#3B82F6]/20 text-[#93C5FD]'
                  : 'text-[#8E8E98] hover:bg-[#1A1A20] hover:text-[#F4F4F6]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>

        {/* コンテンツ */}
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
          {activeTab === 'export' && (
            <div className="space-y-4">
              <div className="space-y-2">
                <div className="text-xs font-semibold text-[#8E8E98]">
                  1. 対象範囲を選択
                </div>
                <div className="grid gap-2 sm:grid-cols-3">
                  {(
                    [
                      {
                        id: 'all' as ExportScope,
                        title: 'ライブラリ全体',
                        count: allLibraryItems.length,
                        disabled: allLibraryItems.length === 0,
                      },
                      {
                        id: 'filtered' as ExportScope,
                        title: '現在の検索・絞り込み',
                        count: filteredItems.length,
                        disabled: filteredItems.length === 0,
                      },
                      {
                        id: 'selected' as ExportScope,
                        title: '選択中のポストのみ',
                        count: selectedItems.length,
                        disabled: selectedItems.length === 0,
                      },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={opt.disabled}
                      onClick={() => setExportScope(opt.id)}
                      className={`flex flex-col items-start rounded-xl border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-40 ${
                        exportScope === opt.id
                          ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#F4F4F6]'
                          : 'border-[#26262C] bg-[#0A0A0C]/60 text-[#8E8E98] hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]'
                      }`}
                    >
                      <span className="text-xs font-semibold">{opt.title}</span>
                      <span className="mt-0.5 text-[11px] tabular-nums">
                        {opt.count}件
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-[#8E8E98]">
                  2. 対象アカウント
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={!resolvedAccountId || exportScope === 'selected'}
                    onClick={() => setExportAccountMode('current')}
                    className={`rounded-xl border px-3 py-2 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-45 ${
                      exportAccountMode === 'current' &&
                      exportScope !== 'selected'
                        ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#F4F4F6]'
                        : 'border-[#26262C] bg-[#0A0A0C]/60 text-[#8E8E98] hover:text-[#F4F4F6]'
                    }`}
                  >
                    現在選択中のアカウント
                  </button>
                  <button
                    type="button"
                    onClick={() => setExportAccountMode('all')}
                    className={`rounded-xl border px-3 py-2 text-xs font-medium transition ${
                      exportAccountMode === 'all' || exportScope === 'selected'
                        ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#F4F4F6]'
                        : 'border-[#26262C] bg-[#0A0A0C]/60 text-[#8E8E98] hover:text-[#F4F4F6]'
                    }`}
                  >
                    全アカウント
                  </button>
                </div>
                {exportScope === 'selected' && (
                  <p className="text-[11px] text-[#8E8E98]">
                    ※「選択中のポストのみ」指定時は、選択中ポストに紐づくアカウントデータを出力します。
                  </p>
                )}
              </div>

              <div className="grid gap-3 pt-2 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={busy || scopedItemsForCsv.length === 0}
                  onClick={() => void handleExportCsv()}
                  className="flex flex-col items-start gap-1 rounded-xl border border-[#10B981]/50 bg-[#10B981]/15 p-4 text-left transition hover:bg-[#10B981]/25 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <span className="inline-flex items-center gap-2 text-xs font-bold text-[#10B981]">
                    <FileSpreadsheet className="h-4 w-4" />
                    CSV でエクスポート
                  </span>
                  <span className="text-[11px] text-[#8E8E98]">
                    13列・BOM付き UTF-8（Excel 文字化け防止 / RFC 4180 準拠）
                  </span>
                </button>

                <button
                  type="button"
                  disabled={busy || scopedItemsForCsv.length === 0}
                  onClick={() => void handleExportJson()}
                  className="flex flex-col items-start gap-1 rounded-xl border border-[#3B82F6]/50 bg-[#3B82F6]/15 p-4 text-left transition hover:bg-[#3B82F6]/25 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <span className="inline-flex items-center gap-2 text-xs font-bold text-[#93C5FD]">
                    <FileJson className="h-4 w-4" />
                    JSON でエクスポート
                  </span>
                  <span className="text-[11px] text-[#8E8E98]">
                    schemaVersion: 1（フォルダ・タグ・整理状態を含む完全データ）
                  </span>
                </button>
              </div>

              {comiketEnabled && (
                <button
                  type="button"
                  disabled={busy || scopedItemsForCsv.length === 0}
                  onClick={() => void handleExportComiketBundle()}
                  className="flex w-full flex-col items-start gap-1 rounded-xl border border-amber-500/45 bg-amber-500/10 p-4 text-left transition hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <span className="inline-flex items-center gap-2 text-xs font-bold text-amber-300">
                    <Ticket className="h-4 w-4" />
                    コミケツール向け画像同梱 ZIP を出力
                  </span>
                  <span className="text-[11px] text-[#8E8E98]">
                    bundle.json（platform: &quot;x&quot;）＋ images/ 実体（OPFS / 高画質fetch / サムネキャッシュ）をオフライン連携用にパッケージ化します
                  </span>
                </button>
              )}
            </div>
          )}

          {activeTab === 'import' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-dashed border-[#26262C] bg-[#0A0A0C]/60 p-5 text-center">
                <input
                  ref={importFileRef}
                  type="file"
                  accept=".csv,.json,text/csv,application/json"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleSelectImportFile(file);
                  }}
                />
                <Download className="mx-auto h-6 w-6 text-[#3B82F6]" />
                <div className="mt-2 text-xs font-semibold text-[#F4F4F6]">
                  {importFilename || 'CSV または JSON ファイルを選択'}
                </div>
                <p className="mt-1 text-[11px] text-[#8E8E98]">
                  13列 / 旧11列 CSV（Excel 丸め ID 自動復元対応）および MarkVault JSON に対応
                </p>
                <button
                  type="button"
                  onClick={() => importFileRef.current?.click()}
                  className="mt-3 rounded-lg border border-[#26262C] bg-[#141418] px-3.5 py-1.5 text-xs font-medium text-[#F4F4F6] transition hover:border-[#3B82F6]"
                >
                  ファイルを選択
                </button>
              </div>

              {importKind === 'csv' && csvPreview && (
                <div className="space-y-3 rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 p-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[#F4F4F6]">
                      CSV インポートプレビュー
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-[#8E8E98]">
                        取り込み先アカウント:
                      </span>
                      {accounts.length > 0 ? (
                        <select
                          value={csvTargetAccountId}
                          onChange={(e) => {
                            const nextId = e.target.value;
                            setCsvTargetAccountId(nextId);
                            const file = importFileRef.current?.files?.[0];
                            if (file) {
                              void file
                                .text()
                                .then((t) =>
                                  handleRecomputeCsvPreview(t, nextId),
                                );
                            }
                          }}
                          className="rounded-lg border border-[#26262C] bg-[#141418] px-2 py-1 text-xs text-[#F4F4F6]"
                        >
                          {accounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              @{a.handle || a.id}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="rounded bg-[#141418] px-2 py-0.5 text-[11px] text-[#93C5FD]">
                          ローカルインポート (新規作成)
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div className="rounded-lg bg-[#141418] p-2.5">
                      <div className="text-[10px] text-[#8E8E98]">新規</div>
                      <div className="text-sm font-bold text-[#10B981]">
                        {csvPreview.newCount}件
                      </div>
                    </div>
                    <div className="rounded-lg bg-[#141418] p-2.5">
                      <div className="text-[10px] text-[#8E8E98]">更新マージ</div>
                      <div className="text-sm font-bold text-[#93C5FD]">
                        {csvPreview.updateCount}件
                      </div>
                    </div>
                    <div className="rounded-lg bg-[#141418] p-2.5">
                      <div className="text-[10px] text-[#8E8E98]">スキップ</div>
                      <div className="text-sm font-bold text-[#8E8E98]">
                        {csvPreview.skippedCount}件
                      </div>
                    </div>
                    <div className="rounded-lg bg-[#141418] p-2.5">
                      <div className="text-[10px] text-[#8E8E98]">ID自動復元</div>
                      <div className="text-sm font-bold text-amber-300">
                        {csvPreview.recoveredIdCount}件
                      </div>
                    </div>
                  </div>

                  {(csvPreview.newFolderNames.length > 0 ||
                    csvPreview.newTagNames.length > 0) && (
                    <div className="text-[11px] text-[#8E8E98]">
                      新規作成予定: フォルダ {csvPreview.newFolderNames.length}件 / タグ{' '}
                      {csvPreview.newTagNames.length}件
                    </div>
                  )}

                  {csvPreview.errors.length > 0 && (
                    <div className="max-h-24 overflow-y-auto rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-[11px] text-amber-200">
                      {csvPreview.errors.slice(0, 5).map((err, idx) => (
                        <div key={idx}>{err}</div>
                      ))}
                    </div>
                  )}

                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={busy || csvPreview.validRows.length === 0}
                      onClick={() => void handleExecuteCsvImport()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#3B82F6] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#2563EB] disabled:opacity-40"
                    >
                      {busy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Check className="h-3.5 w-3.5" />
                      )}
                      CSV をインポート
                    </button>
                  </div>
                </div>
              )}

              {importKind === 'json' && jsonPreview && (
                <div className="space-y-3 rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 p-4 text-xs">
                  {!jsonPreview.valid ? (
                    <div className="flex items-center gap-2 text-red-400">
                      <AlertTriangle className="h-4 w-4" />
                      <span>{jsonPreview.error}</span>
                    </div>
                  ) : (
                    <>
                      <div className="font-semibold text-[#F4F4F6]">
                        JSON インポートプレビュー
                      </div>
                      <div className="grid grid-cols-3 gap-2 text-[11px]">
                        <div className="rounded-lg bg-[#141418] p-2">
                          ポスト: {jsonPreview.counts.tweets}件
                        </div>
                        <div className="rounded-lg bg-[#141418] p-2">
                          ブックマーク: {jsonPreview.counts.accountBookmarks}件
                        </div>
                        <div className="rounded-lg bg-[#141418] p-2">
                          フォルダ/タグ: {jsonPreview.counts.folders}/
                          {jsonPreview.counts.tags}件
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => setJsonImportMode('merge')}
                          className={`rounded-xl border p-2.5 text-left text-xs transition ${
                            jsonImportMode === 'merge'
                              ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#F4F4F6]'
                              : 'border-[#26262C] bg-[#141418] text-[#8E8E98]'
                          }`}
                        >
                          <div className="font-semibold">マージ（重複統合）</div>
                          <div className="text-[10px] text-[#8E8E98]">
                            既存データを残しつつ追加・更新します
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => setJsonImportMode('overwrite')}
                          className={`rounded-xl border p-2.5 text-left text-xs transition ${
                            jsonImportMode === 'overwrite'
                              ? 'border-amber-500/70 bg-amber-500/15 text-amber-200'
                              : 'border-[#26262C] bg-[#141418] text-[#8E8E98]'
                          }`}
                        >
                          <div className="font-semibold">上書き復元</div>
                          <div className="text-[10px] text-[#8E8E98]">
                            現在のメタデータを消去して置き換えます
                          </div>
                        </button>
                      </div>

                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleExecuteJsonImport()}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#3B82F6] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#2563EB] disabled:opacity-40"
                        >
                          {busy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Check className="h-3.5 w-3.5" />
                          )}
                          JSON をインポート
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {activeTab === 'backup' && (
            <div className="space-y-4">
              {/* 現在のローカルデータ概要 */}
              <div className="rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 p-4">
                <div className="text-xs font-semibold text-[#F4F4F6]">
                  現在のローカルデータ（完全バックアップ対象）
                </div>
                <div className="mt-2.5 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
                  <div className="rounded-lg bg-[#141418] p-2.5">
                    <div className="text-[#8E8E98]">ブックマーク</div>
                    <div className="font-bold text-[#F4F4F6]">
                      {accountBookmarks.length}件
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#141418] p-2.5">
                    <div className="text-[#8E8E98]">フォルダ/タグ</div>
                    <div className="font-bold text-[#F4F4F6]">
                      {folders.length} / {tags.length}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#141418] p-2.5">
                    <div className="text-[#8E8E98]">サムネイル</div>
                    <div className="font-bold text-[#F4F4F6]">
                      {thumbnailCount}件
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#141418] p-2.5">
                    <div className="text-[#8E8E98]">Media Vault</div>
                    <div className="font-bold text-[#10B981]">
                      {vaultMetaCount}件
                    </div>
                  </div>
                </div>
              </div>

              {/* 進捗バー */}
              {backupProgress && (
                <div className="space-y-1.5 rounded-xl border border-[#3B82F6]/40 bg-[#3B82F6]/10 p-3">
                  <div className="flex items-center justify-between text-xs text-[#93C5FD]">
                    <span className="inline-flex items-center gap-1.5">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      {backupProgress.label}
                    </span>
                    <span className="tabular-nums">{progressRatio}%</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-[#0A0A0C]">
                    <div
                      className="h-full bg-[#3B82F6] transition-all"
                      style={{ width: `${progressRatio}%` }}
                    />
                  </div>
                </div>
              )}

              {/* 書き出し */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#26262C] bg-[#0A0A0C]/60 p-4">
                <div>
                  <div className="text-xs font-semibold text-[#F4F4F6]">
                    完全バックアップZIP を書き出す
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#8E8E98]">
                    database.json / 設定 / サムネイル / Media Vault（OPFS フル解像度画像・MP4）を移行・保全用に一括保存します
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCreateFullBackup()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#10B981] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#059669] disabled:opacity-40"
                >
                  <Upload className="h-3.5 w-3.5" />
                  完全バックアップZIP を保存
                </button>
              </div>

              {/* 復元 */}
              <div className="space-y-3 rounded-xl border border-[#26262C] bg-[#0A0A0C]/60 p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold text-[#F4F4F6]">
                      完全バックアップZIP から復元する
                    </div>
                    <div className="mt-0.5 text-[11px] text-[#8E8E98]">
                      PC 移行や拡張機能再インストール後の復元に利用できます
                    </div>
                  </div>
                  <input
                    ref={backupFileRef}
                    type="file"
                    accept=".zip,application/zip"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void handleSelectBackupFile(file);
                    }}
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => backupFileRef.current?.click()}
                    className="rounded-lg border border-[#26262C] bg-[#141418] px-3 py-1.5 text-xs font-medium text-[#F4F4F6] transition hover:border-[#3B82F6]"
                  >
                    完全バックアップZIP を選択
                  </button>
                </div>

                {backupPreview && (
                  <div className="space-y-3 border-t border-[#26262C] pt-3 text-xs">
                    {!backupPreview.valid ? (
                      <div className="flex items-center gap-2 text-red-400">
                        <AlertTriangle className="h-4 w-4" />
                        <span>{backupPreview.error}</span>
                      </div>
                    ) : (
                      <>
                        <div className="text-[11px] text-[#8E8E98]">
                          ファイル: {backupFile?.name} ・ ポスト{' '}
                          {backupPreview.counts.tweets}件 / ブックマーク{' '}
                          {backupPreview.counts.accountBookmarks}件 / サムネ{' '}
                          {backupPreview.counts.thumbnails}件 / Vault{' '}
                          {backupPreview.counts.vaultFiles}件
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => setBackupRestoreMode('merge')}
                            className={`rounded-xl border p-2.5 text-left transition ${
                              backupRestoreMode === 'merge'
                                ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#F4F4F6]'
                                : 'border-[#26262C] bg-[#141418] text-[#8E8E98]'
                            }`}
                          >
                            <div className="font-semibold">マージ復元</div>
                            <div className="text-[10px] text-[#8E8E98]">
                              既存データを保持して統合します
                            </div>
                          </button>
                          <button
                            type="button"
                            onClick={() => setBackupRestoreMode('overwrite')}
                            className={`rounded-xl border p-2.5 text-left transition ${
                              backupRestoreMode === 'overwrite'
                                ? 'border-amber-500/70 bg-amber-500/15 text-amber-200'
                                : 'border-[#26262C] bg-[#141418] text-[#8E8E98]'
                            }`}
                          >
                            <div className="font-semibold">完全上書き復元</div>
                            <div className="text-[10px] text-[#8E8E98]">
                              現在の DB / Vault を置き換えます
                            </div>
                          </button>
                        </div>

                        <div className="flex justify-end">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRestoreBackup()}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[#3B82F6] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#2563EB] disabled:opacity-40"
                          >
                            <ArchiveRestore className="h-3.5 w-3.5" />
                            完全バックアップZIP から復元を実行
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
