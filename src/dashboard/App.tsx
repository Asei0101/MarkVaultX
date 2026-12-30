import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Archive,
  EyeOff,
  Folder as FolderIcon,
  Lock,
  RotateCcw,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import {
  checkComiketHealth,
  clearComiketExportFlags,
  formatComiketSendSummary,
  hasComiketHostPermission,
  isComiketSendAbortError,
  requestComiketHostPermission,
  sendBookmarksToComiket,
  type ComiketHealthResult,
} from '../background/comiketBridge';
import {
  removeTweetMediaFromVault,
  saveTweetMediaToVault,
} from '../background/mediaDownloader';
import { db } from '../db/dexie';
import { syncWithSavedFolder } from '../db/folderSync';
import { backfillMissingThumbnails } from '../db/thumbnailer';
import {
  addFoldersToBookmarks,
  addTagsToBookmarks,
  bulkSetBookmarkReviewed,
  bulkUpdateBookmarkStatus,
  createFolder,
  createTag,
  deleteBookmarksLocal,
  matchesAccountScope,
  canAssignToAccount,
  removeFoldersFromBookmarks,
  removeTagsFromBookmarks,
  restoreBookmarksSnapshot,
  updateBookmarkStatus,
} from '../db/organization';
import {
  DEFAULT_APP_SETTINGS,
  getAppSettings,
  getLastActiveAccountId,
  getTutorialCompleted,
  saveAppSettings,
  setTutorialCompleted,
} from '../db/settings';
import type { ImageGalleryMode } from './components/BookmarkCard';
import { AuthorsView } from './components/AuthorsView';
import { hasAnyOpenPopover } from './utils/modalStack';
import { BulkActionBar } from './components/BulkActionBar';
import { ConfirmDialog } from './components/ConfirmDialog';
import { DetailModal } from './components/DetailModal';
import { EmptyState } from './components/EmptyState';
import { ExportImportModal } from './components/ExportImportModal';
import { FolderTagDrawer } from './components/FolderTagDrawer';
import { Header, type CandidateTagItem } from './components/Header';
import { HelpModal } from './components/HelpModal';
import { MasonryGrid } from './components/MasonryGrid';
import { NavAndFilters } from './components/NavAndFilters';
import { NotesView } from './components/NotesView';
import { SettingsModal } from './components/SettingsModal';
import { SwipeWorkspace } from './components/SwipeWorkspace';
import { Tooltip } from './components/Tooltip';
import { TutorialOverlay } from './components/TutorialOverlay';
import {
  clearThumbnailMissingCache,
  notifyThumbnailCached,
} from './hooks/useThumbnailUrl';
import { useDashboardStore } from './store/useDashboardStore';
import {
  evaluateSmartFolderCount,
  groupBookmarksByMonth,
  mergeAndFilterBookmarks,
} from './utils/bookmarkSelectors';
import { sortFolders, sortTags } from './utils/orgSort';
import { computeOrgRecommendations } from './utils/orgRecommendations';
import {
  downloadSingleMedia,
  downloadTweetAllMedia,
  downloadTweetsAsZip,
  isMediaZipAbortError,
} from './utils/mediaExport';
import {
  SHARED_ACCOUNT_ID,
  type AccountBookmark,
  type AppSettings,
  type MediaVaultMeta,
  type MergedBookmarkItem,
  type TagSortMode,
  type UnbookmarkOnXResponse,
} from '../types';

const INITIAL_VISIBLE_COUNT = 60;
const VISIBLE_BATCH_SIZE = 60;
const EMPTY_VAULT_METAS: MediaVaultMeta[] = [];

interface ToastState {
  message: string;
  undoLabel?: string;
  onUndo?: () => Promise<void>;
}

interface GlobalUndoEntry {
  label: string;
  undo: () => Promise<void>;
}

interface XUnbookmarkPromptState {
  tweetIds: string[];
  expectedAccountId?: string;
  busy: boolean;
}

function cloneBookmarkSnapshots(
  bookmarks: AccountBookmark[],
): AccountBookmark[] {
  return bookmarks.map((b) => ({
    ...b,
    folderIds: [...(b.folderIds ?? [])],
    tagIds: [...(b.tagIds ?? [])],
  }));
}

export function App() {
  const {
    accountScope,
    layoutMode,
    activeTab,
    searchQuery,
    mediaFilter,
    smartMediaTypes,
    vaultOnly,
    reviewedFilter,
    selectedFolderIds,
    selectedTagIds,
    dateFrom,
    dateTo,
    comiketSyncState,
    activeSmartFolderId,
    viewStatusMode,
    includeArchived,
    showHiddenInSession,
    sortBy,
    sortOrder,
    selectedTweetId,
    detailInitialMediaIndex,
    detailOpenLightbox,
    selectedTweetIds,
    activeDrawer,
    settingsModalOpen,
    exportImportModalOpen,
    exportImportInitialTab,
    exportImportDefaultScope,
    openDetailModal,
    closeDetailModal,
    setSelectedTweetId,
    setActiveTab,
    setViewStatusMode,
    toggleSelectTweet,
    selectAllTweets,
    clearSelection,
    clearFolderFilters,
    clearSmartFolder,
    setActiveDrawer,
    setSettingsModalOpen,
    openExportImportModal,
    closeExportImportModal,
    resetFilters,
  } = useDashboardStore();

  const deferredSearchQuery = useDeferredValue(searchQuery);

  const [lastActiveAccountId, setLastActiveAccountId] = useState<string | null>(
    null,
  );
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_COUNT);
  const [vaultBusyIds, setVaultBusyIds] = useState<Set<string>>(new Set());
  const [comiketBusyIds, setComiketBusyIds] = useState<Set<string>>(new Set());
  const [comiketBatchBusy, setComiketBatchBusy] = useState(false);
  const [comiketHealth, setComiketHealth] =
    useState<ComiketHealthResult | null>(null);
  const [comiketHealthBusy, setComiketHealthBusy] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkProgressText, setBulkProgressText] = useState<string | null>(null);
  const [isZipping, setIsZipping] = useState(false);
  const zipAbortRef = useRef<AbortController | null>(null);
  const comiketAbortRef = useRef<AbortController | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [xUnbookmarkPrompt, setXUnbookmarkPrompt] =
    useState<XUnbookmarkPromptState | null>(null);
  const xUnbookmarkTimerRef = useRef<number | null>(null);
  const globalUndoStackRef = useRef<GlobalUndoEntry[]>([]);
  const [folderSyncBusy, setFolderSyncBusy] = useState(false);
  const folderSyncBusyRef = useRef(false);
  const startupAutoSyncRanRef = useRef(false);
  const skipNextAutoSyncRef = useRef(false);
  const prevAutoSyncSigRef = useRef<string | null>(null);
  const lastAutoSyncAtRef = useRef(0);

  // スクロール連動ヘッダー（下スクロールで隠し、少し上スクロールで表示）
  // & スクロール中はヘッダーホバー時のみナビ・絞り込みメニューを展開
  const [headerHidden, setHeaderHidden] = useState(false);
  const [isScrolled, setIsScrolled] = useState(false);
  const [headerHovered, setHeaderHovered] = useState(false);
  const [collapsibleHeight, setCollapsibleHeight] = useState(0);
  const [authorModalTopPx, setAuthorModalTopPx] = useState(0);
  const stickyHeaderRef = useRef<HTMLDivElement>(null);
  const collapsibleRef = useRef<HTMLDivElement>(null);
  const navFlowRef = useRef<HTMLDivElement>(null);
  const lastScrollYRef = useRef(0);
  const upScrollAccumRef = useRef(0);

  // 削除確認ダイアログ
  const [deleteDialogTargets, setDeleteDialogTargets] = useState<Array<{
    accountId: string;
    tweetId: string;
  }> | null>(null);
  const [deleteDialogMode, setDeleteDialogMode] = useState<
    'selected' | 'empty_trash'
  >('selected');
  const [deleteOrphanVaultMedia, setDeleteOrphanVaultMedia] = useState(true);
  const [vaultDeleteTarget, setVaultDeleteTarget] =
    useState<MergedBookmarkItem | null>(null);
  const [tutorialOpen, setTutorialOpen] = useState(false);
  const [helpModalOpen, setHelpModalOpen] = useState(false);
  const tutorialOpenRef = useRef(tutorialOpen);
  tutorialOpenRef.current = tutorialOpen;
  const tutorialCheckedRef = useRef(false);
  const tutorialReturnViewRef = useRef<{
    activeTab: typeof activeTab;
    viewStatusMode: typeof viewStatusMode;
  } | null>(null);

  useEffect(() => {
    if (tutorialOpen) {
      setHeaderHidden(false);
    }
  }, [tutorialOpen]);

  const handleOpenTutorial = useCallback(() => {
    setSettingsModalOpen(false);
    setHelpModalOpen(false);
    closeExportImportModal();
    closeDetailModal();
    const store = useDashboardStore.getState();
    if (store.activeDrawer !== null) {
      store.setActiveDrawer(null);
    }
    if (!tutorialReturnViewRef.current) {
      tutorialReturnViewRef.current = {
        activeTab: store.activeTab,
        viewStatusMode: store.viewStatusMode,
      };
    }
    setViewStatusMode('normal');
    setActiveTab('bookmarks');
    setTutorialOpen(true);
  }, [
    setSettingsModalOpen,
    closeExportImportModal,
    closeDetailModal,
    setActiveTab,
    setViewStatusMode,
  ]);

  const handleTutorialStepChange = useCallback(
    (stepId: string) => {
      const store = useDashboardStore.getState();
      if (stepId !== 'org-open' && store.activeDrawer !== null) {
        store.setActiveDrawer(null);
      }
      if (stepId.startsWith('swipe')) {
        if (!tutorialReturnViewRef.current) {
          tutorialReturnViewRef.current = {
            activeTab: store.activeTab,
            viewStatusMode: store.viewStatusMode,
          };
        }
        setViewStatusMode('normal');
        setActiveTab('swipe');
      } else {
        setViewStatusMode('normal');
        setActiveTab('bookmarks');
      }
    },
    [setActiveTab, setViewStatusMode],
  );

  const handleCloseTutorial = useCallback(() => {
    if (tutorialReturnViewRef.current) {
      const ret = tutorialReturnViewRef.current;
      tutorialReturnViewRef.current = null;
      setViewStatusMode(ret.viewStatusMode);
      setActiveTab(ret.activeTab);
    }
    setTutorialOpen(false);
    void setTutorialCompleted(true);
  }, [setActiveTab, setViewStatusMode]);

  useEffect(() => {
    if (!tutorialCheckedRef.current) {
      tutorialCheckedRef.current = true;
      void getTutorialCompleted().then((completed) => {
        if (!completed) {
          setTutorialOpen(true);
        }
      });
    }
    void getLastActiveAccountId().then(setLastActiveAccountId);
    void getAppSettings().then((loaded) => {
      setSettings(loaded);
      if (
        !startupAutoSyncRanRef.current &&
        loaded.folderSync.enabled &&
        loaded.folderSync.autoSyncOnOpen
      ) {
        startupAutoSyncRanRef.current = true;
        folderSyncBusyRef.current = true;
        setFolderSyncBusy(true);
        void syncWithSavedFolder({
          includeVaultMedia: loaded.folderSync.includeVaultMedia,
          interactive: false,
        })
          .then((res) => {
            lastAutoSyncAtRef.current = Date.now();
            if (res.ok) {
              skipNextAutoSyncRef.current = true;
              clearThumbnailMissingCache();
              void getAppSettings().then(setSettings);
            }
          })
          .finally(() => {
            folderSyncBusyRef.current = false;
            setFolderSyncBusy(false);
          });
      }
    });

    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      const handleStorageChange = (
        changes: Record<string, chrome.storage.StorageChange>,
        areaName: string,
      ) => {
        if (areaName !== 'local') return;
        if (changes.markvault_last_active_account_id) {
          const nextVal = changes.markvault_last_active_account_id.newValue;
          setLastActiveAccountId(
            typeof nextVal === 'string' && nextVal.length > 0 ? nextVal : null,
          );
        }
        if (changes.markvault_app_settings) {
          void getAppSettings().then(setSettings);
        }
      };
      chrome.storage.onChanged.addListener(handleStorageChange);
      return () => chrome.storage.onChanged.removeListener(handleStorageChange);
    }
  }, []);

  useEffect(() => {
    const el = collapsibleRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      setCollapsibleHeight(el.offsetHeight);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    lastScrollYRef.current = typeof window !== 'undefined' ? window.scrollY : 0;
    const handleScroll = () => {
      const y = window.scrollY;
      const delta = y - lastScrollYRef.current;
      lastScrollYRef.current = y;

      const headerBottom = collapsibleRef.current?.offsetHeight ?? 80;
      const navRect = navFlowRef.current?.getBoundingClientRect();
      const navScrolledPast =
        navRect !== undefined ? navRect.bottom <= headerBottom + 4 : y > 80;
      setIsScrolled(navScrolledPast);
      if (!navScrolledPast) {
        setHeaderHovered(false);
      }

      if (y <= 16) {
        setHeaderHidden(false);
        upScrollAccumRef.current = 0;
        return;
      }

      if (delta > 0) {
        upScrollAccumRef.current = 0;
        if (
          !tutorialOpenRef.current &&
          y > 48 &&
          !collapsibleRef.current?.contains(document.activeElement)
        ) {
          setHeaderHidden(true);
          setHeaderHovered(false);
        }
      } else if (delta < 0) {
        upScrollAccumRef.current += -delta;
        if (upScrollAccumRef.current >= 28) {
          setHeaderHidden(false);
        }
      }
    };
    handleScroll();
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  useEffect(() => {
    setVisibleCount(INITIAL_VISIBLE_COUNT);
  }, [
    accountScope,
    activeTab,
    deferredSearchQuery,
    mediaFilter,
    smartMediaTypes,
    vaultOnly,
    reviewedFilter,
    selectedFolderIds,
    selectedTagIds,
    dateFrom,
    dateTo,
    comiketSyncState,
    viewStatusMode,
    includeArchived,
    showHiddenInSession,
    sortBy,
    sortOrder,
  ]);

  const showToast = useCallback(
    (
      message: string,
      undoOpts?: { label?: string; onUndo: () => Promise<void> },
    ) => {
      const next: ToastState = {
        message,
        undoLabel: undoOpts?.label ?? '元に戻す',
        onUndo: undoOpts?.onUndo,
      };
      setToast(next);
      window.setTimeout(
        () => {
          setToast((curr) => (curr === next ? null : curr));
        },
        undoOpts ? 5000 : 3200,
      );
    },
    [],
  );

  const pushUndoSnapshots = useCallback(
    (label: string, snapshots: AccountBookmark[]) => {
      if (snapshots.length === 0) return;
      const cloned = cloneBookmarkSnapshots(snapshots);
      globalUndoStackRef.current = [
        ...globalUndoStackRef.current.slice(-29),
        {
          label,
          undo: async () => {
            await restoreBookmarksSnapshot(cloned);
          },
        },
      ];
    },
    [],
  );

  const handleUndoGlobal = useCallback(async () => {
    const stack = globalUndoStackRef.current;
    if (stack.length === 0) return;
    const last = stack[stack.length - 1];
    globalUndoStackRef.current = stack.slice(0, -1);
    await last.undo();
    showToast(`元に戻しました: ${last.label}`);
  }, [showToast]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (activeTab === 'swipe') return;
      if (
        settingsModalOpen ||
        exportImportModalOpen ||
        helpModalOpen ||
        deleteDialogTargets !== null ||
        tutorialOpen ||
        activeDrawer !== null ||
        hasAnyOpenPopover()
      ) {
        return;
      }
      if (e.altKey || e.shiftKey || !(e.ctrlKey || e.metaKey)) return;
      if (e.key.toLowerCase() !== 'z') return;

      const target = e.target as HTMLElement | null;
      const active = document.activeElement as HTMLElement | null;
      const isEditable = (el: HTMLElement | null) =>
        Boolean(
          el &&
            (el.tagName === 'INPUT' ||
              el.tagName === 'TEXTAREA' ||
              el.tagName === 'SELECT' ||
              el.isContentEditable),
        );
      if (isEditable(target) || isEditable(active)) {
        return;
      }

      if (globalUndoStackRef.current.length === 0) return;
      e.preventDefault();
      void handleUndoGlobal();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    activeTab,
    activeDrawer,
    deleteDialogTargets,
    exportImportModalOpen,
    handleUndoGlobal,
    helpModalOpen,
    settingsModalOpen,
    tutorialOpen,
  ]);

  const accounts = useLiveQuery(() => db.accounts.toArray(), [], []);
  const tweets = useLiveQuery(() => db.tweets.toArray(), [], []);
  const accountBookmarks = useLiveQuery(
    () => db.accountBookmarks.toArray(),
    [],
    [],
  );
  const mediaVaultMeta = useLiveQuery(
    () => db.mediaVaultMeta.toArray(),
    [],
    [],
  );
  const folders = useLiveQuery(() => db.folders.toArray(), [], []);
  const tags = useLiveQuery(() => db.tags.toArray(), [], []);
  const smartFolders = useLiveQuery(() => db.smartFolders.toArray(), [], []);
  const thumbnailCount = useLiveQuery(() => db.thumbnailCache.count(), [], 0);

  // 未キャッシュのサムネイルをダッシュボード表示中にバックグラウンド補完する
  useEffect(() => {
    if (tweets.length === 0) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void backfillMissingThumbnails(tweets, {
        concurrency: 2,
        signal: controller.signal,
        onCached: notifyThumbnailCached,
      }).catch(() => {});
    }, 1500);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [tweets]);

  const accountMap = useMemo(
    () => new Map(accounts.map((a) => [a.id, a])),
    [accounts],
  );
  const folderMap = useMemo(
    () => new Map(folders.map((f) => [f.id, f])),
    [folders],
  );
  const tagMap = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags]);

  const isAuthorsView = viewStatusMode === 'normal' && activeTab === 'authors';
  const isNotesView = viewStatusMode === 'normal' && activeTab === 'notes';
  const isSwipeWorkspace =
    viewStatusMode === 'normal' && activeTab === 'swipe';
  const comiketEnabled = settings.comiketIntegration.enabled;

  useEffect(() => {
    if (!comiketEnabled) {
      setComiketHealth(null);
      if (comiketSyncState !== 'all') {
        useDashboardStore.getState().setComiketSyncState('all');
      }
      return;
    }

    let cancelled = false;
    void (async () => {
      const permitted = await hasComiketHostPermission(
        settings.comiketIntegration.baseUrl,
      );
      if (!permitted || cancelled) {
        if (!cancelled) setComiketHealth(null);
        return;
      }
      setComiketHealthBusy(true);
      try {
        const res = await checkComiketHealth(
          settings.comiketIntegration.baseUrl,
          { apiToken: settings.comiketIntegration.apiToken },
        );
        if (!cancelled) {
          setComiketHealth(res);
        }
      } finally {
        if (!cancelled) {
          setComiketHealthBusy(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [comiketEnabled, settings.comiketIntegration.baseUrl, comiketSyncState]);

  const {
    items,
    resolvedAccountId,
    scopedTotalCount,
    scopedAuthorCount,
    scopedNoteCount,
    archivedCount,
    hiddenCount,
    trashedCount,
    folderCounts,
    tagCounts,
    displayedTagCounts,
  } = useMemo(
    () =>
      mergeAndFilterBookmarks({
        accounts,
        tweets,
        accountBookmarks,
        mediaVaultMeta,
        folders,
        tags,
        lastActiveAccountId,
        accountScope,
        activeTab,
        searchQuery: deferredSearchQuery,
        mediaFilter,
        smartMediaTypes,
        vaultOnly,
        reviewedFilter,
        reviewedScope: settings.reviewedScope,
        selectedFolderIds,
        selectedTagIds,
        tagFilterMode: settings.tagFilterMode,
        dateFrom,
        dateTo,
        comiketSyncState,
        comiketEnabled,
        viewStatusMode,
        includeArchived,
        showHiddenInSession,
        sortBy,
        sortOrder,
      }),
    [
      accounts,
      tweets,
      accountBookmarks,
      mediaVaultMeta,
      folders,
      tags,
      lastActiveAccountId,
      accountScope,
      activeTab,
      deferredSearchQuery,
      mediaFilter,
      smartMediaTypes,
      vaultOnly,
      reviewedFilter,
      settings.reviewedScope,
      selectedFolderIds,
      selectedTagIds,
      settings.tagFilterMode,
      dateFrom,
      dateTo,
      comiketSyncState,
      comiketEnabled,
      viewStatusMode,
      includeArchived,
      showHiddenInSession,
      sortBy,
      sortOrder,
    ],
  );

  // スワイプ仕分け用のフィルタ前 active 一覧（スワイプ画面表示時のみ算出）
  const allActiveScopedResult = useMemo(() => {
    if (!isSwipeWorkspace) {
      return { items: [] as MergedBookmarkItem[] };
    }
    return mergeAndFilterBookmarks({
      accounts,
      tweets,
      accountBookmarks,
      mediaVaultMeta,
      lastActiveAccountId,
      accountScope,
      activeTab: 'bookmarks',
      searchQuery: '',
      mediaFilter: 'all',
      reviewedScope: settings.reviewedScope,
      comiketEnabled,
      sortBy,
      sortOrder,
    });
  }, [
    isSwipeWorkspace,
    accounts,
    tweets,
    accountBookmarks,
    mediaVaultMeta,
    lastActiveAccountId,
    accountScope,
    settings.reviewedScope,
    comiketEnabled,
    sortBy,
    sortOrder,
  ]);

  const visibleItems = useMemo(
    () => items.slice(0, visibleCount),
    [items, visibleCount],
  );
  const hasMoreItems = visibleCount < items.length;
  const remainingCount = Math.max(0, items.length - visibleItems.length);

  const handleLoadMore = useCallback(() => {
    setVisibleCount((prev) => prev + VISIBLE_BATCH_SIZE);
  }, []);

  const monthGroups = useMemo(() => {
    if (!settings.showMonthHeaders) {
      return visibleItems.length > 0
        ? [{ key: 'all', label: '', items: visibleItems }]
        : [];
    }
    return groupBookmarksByMonth(visibleItems, sortBy);
  }, [visibleItems, sortBy, settings.showMonthHeaders]);

  const selectedItem = useMemo(
    () => items.find((item) => item.tweet.id === selectedTweetId) ?? null,
    [items, selectedTweetId],
  );

  const selectedTweetVaultMetas = useMemo(() => {
    if (!selectedTweetId) return EMPTY_VAULT_METAS;
    return mediaVaultMeta.filter((m) => m.tweetId === selectedTweetId);
  }, [mediaVaultMeta, selectedTweetId]);

  const filteredMediaTweets = useMemo(
    () =>
      items
        .filter(
          (i) =>
            i.tweet.media.length > 0 ||
            (i.tweet.quotedPost?.media?.length ?? 0) > 0,
        )
        .map((i) => i.tweet),
    [items],
  );

  const selectedItems = useMemo(() => {
    const idSet = new Set(selectedTweetIds);
    return items.filter((i) => idSet.has(i.tweet.id));
  }, [items, selectedTweetIds]);

  const selectedMediaTweets = useMemo(
    () =>
      selectedItems
        .filter(
          (i) =>
            i.tweet.media.length > 0 ||
            (i.tweet.quotedPost?.media?.length ?? 0) > 0,
        )
        .map((i) => i.tweet),
    [selectedItems],
  );

  const allSelectedReviewed = useMemo(
    () =>
      selectedItems.length > 0 &&
      selectedItems.every((i) =>
        settings.reviewedScope === 'shared'
          ? Boolean(
              i.effectiveReviewed ?? i.bookmarks.every((b) => b.isReviewed),
            )
          : i.bookmarks.every((b) => b.isReviewed),
      ),
    [selectedItems, settings.reviewedScope],
  );

  const {
    commonSelectedFolderIds,
    commonSelectedTagIds,
    selectedFolderCounts,
    selectedTagCounts,
  } = useMemo(() => {
    if (selectedItems.length === 0) {
      return {
        commonSelectedFolderIds: [] as string[],
        commonSelectedTagIds: [] as string[],
        selectedFolderCounts: {} as Record<string, number>,
        selectedTagCounts: {} as Record<string, number>,
      };
    }
    const fCounts: Record<string, number> = {};
    const tCounts: Record<string, number> = {};
    const total = selectedItems.length;

    for (const item of selectedItems) {
      const itemFolders = new Set(item.bookmarks.flatMap((b) => b.folderIds));
      for (const fid of itemFolders) {
        fCounts[fid] = (fCounts[fid] ?? 0) + 1;
      }
      const itemTags = new Set(item.bookmarks.flatMap((b) => b.tagIds));
      for (const tid of itemTags) {
        tCounts[tid] = (tCounts[tid] ?? 0) + 1;
      }
    }

    return {
      commonSelectedFolderIds: Object.keys(fCounts).filter(
        (id) => fCounts[id] === total,
      ),
      commonSelectedTagIds: Object.keys(tCounts).filter(
        (id) => tCounts[id] === total,
      ),
      selectedFolderCounts: fCounts,
      selectedTagCounts: tCounts,
    };
  }, [selectedItems]);

  const imageGalleryMode: ImageGalleryMode = useMemo(() => {
    if (mediaFilter !== 'photo' && mediaFilter !== 'video') return null;
    if (layoutMode === 'grid') return 'square';
    if (layoutMode === 'masonry') return 'natural';
    return null;
  }, [mediaFilter, layoutMode]);

  const scopedFolders = useMemo(() => {
    const list = folders.filter((f) =>
      matchesAccountScope(f.accountId, resolvedAccountId),
    );
    return sortFolders(list, settings.folderSortMode, folderCounts);
  }, [folders, resolvedAccountId, settings.folderSortMode, folderCounts]);

  const scopedTags = useMemo(() => {
    const list = tags.filter((t) =>
      matchesAccountScope(t.accountId, resolvedAccountId),
    );
    return sortTags(list, settings.tagSortMode, tagCounts, scopedFolders);
  }, [tags, resolvedAccountId, settings.tagSortMode, tagCounts, scopedFolders]);

  const handleTagSortModeChange = useCallback((nextSort: TagSortMode) => {
    void saveAppSettings({ tagSortMode: nextSort }).then(setSettings);
  }, []);

  const bulkAvailableFolders = useMemo(() => {
    if (
      settings.folderSortMode !== 'count_desc' ||
      selectedItems.length === 0
    ) {
      return scopedFolders;
    }
    return [...scopedFolders].sort(
      (a, b) =>
        (selectedFolderCounts[b.id] ?? 0) - (selectedFolderCounts[a.id] ?? 0),
    );
  }, [
    scopedFolders,
    settings.folderSortMode,
    selectedItems.length,
    selectedFolderCounts,
  ]);

  const bulkAvailableTags = useMemo(() => {
    if (settings.tagSortMode !== 'count_desc' || selectedItems.length === 0) {
      return scopedTags;
    }
    return [...scopedTags].sort(
      (a, b) => (selectedTagCounts[b.id] ?? 0) - (selectedTagCounts[a.id] ?? 0),
    );
  }, [
    scopedTags,
    settings.tagSortMode,
    selectedItems.length,
    selectedTagCounts,
  ]);

  const tweetsById = useMemo(
    () => new Map(tweets.map((t) => [t.id, t])),
    [tweets],
  );

  const bulkRecommendations = useMemo(() => {
    if (selectedItems.length === 0) {
      return { recommendedFolders: [], recommendedTags: [] };
    }
    const targetAccount =
      resolvedAccountId ?? selectedItems[0]?.primaryBookmark.accountId ?? null;
    const scopedHistory = targetAccount
      ? accountBookmarks.filter((b) => b.accountId === targetAccount)
      : accountBookmarks;
    return computeOrgRecommendations({
      bookmarks: scopedHistory,
      currentFolderIds: commonSelectedFolderIds,
      currentTagIds: commonSelectedTagIds,
      folders: scopedFolders,
      tags: scopedTags,
      targetTweets: selectedItems.slice(0, 20).map((i) => i.tweet),
      tweetsById,
      excludeTweetIds: new Set(selectedItems.map((i) => i.tweet.id)),
      maxFolders: 3,
      maxTags: 5,
    });
  }, [
    selectedItems,
    resolvedAccountId,
    accountBookmarks,
    commonSelectedFolderIds,
    commonSelectedTagIds,
    scopedFolders,
    scopedTags,
    tweetsById,
  ]);

  const scopedSmartFolders = useMemo(() => {
    return resolvedAccountId !== null
      ? smartFolders.filter((sf) => sf.accountId === resolvedAccountId)
      : smartFolders;
  }, [smartFolders, resolvedAccountId]);

  const smartFolderCounts = useMemo(() => {
    if (activeDrawer !== 'smart') return {};
    const counts: Record<string, number> = {};
    for (const sf of scopedSmartFolders) {
      counts[sf.id] = evaluateSmartFolderCount(sf, {
        accounts,
        tweets,
        accountBookmarks,
        mediaVaultMeta,
        folders,
        tags,
        lastActiveAccountId,
        accountScope,
        tagFilterMode: settings.tagFilterMode,
        reviewedScope: settings.reviewedScope,
        comiketEnabled,
        includeArchived,
        showHiddenInSession,
      });
    }
    return counts;
  }, [
    activeDrawer,
    scopedSmartFolders,
    accounts,
    tweets,
    accountBookmarks,
    mediaVaultMeta,
    folders,
    tags,
    lastActiveAccountId,
    accountScope,
    settings.tagFilterMode,
    settings.reviewedScope,
    comiketEnabled,
    includeArchived,
    showHiddenInSession,
  ]);

  const candidateTags = useMemo<CandidateTagItem[]>(() => {
    if (isSwipeWorkspace) return [];
    const selectedSet = new Set(selectedTagIds);
    return scopedTags
      .filter((t) => !selectedSet.has(t.id) && (displayedTagCounts[t.id] ?? 0) > 0)
      .map((t) => ({ tag: t, count: displayedTagCounts[t.id] ?? 0 }))
      .sort((a, b) => b.count - a.count);
  }, [
    isSwipeWorkspace,
    scopedTags,
    selectedTagIds,
    displayedTagCounts,
  ]);

  const notedFilteredCount = useMemo(
    () =>
      items.filter((i) => i.bookmarks.some((b) => b.note.trim().length > 0))
        .length,
    [items],
  );

  const handleFilterAuthorInBookmarks = useCallback(
    (handle: string) => {
      useDashboardStore.getState().setSearchQuery(handle ? `@${handle}` : '');
      setViewStatusMode('normal');
      setActiveTab('bookmarks');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [setActiveTab, setViewStatusMode],
  );

  const runBackgroundFolderSync = useCallback(async () => {
    if (
      folderSyncBusyRef.current ||
      !settings.folderSync.enabled ||
      !settings.folderSync.autoSyncOnOpen
    ) {
      return;
    }
    folderSyncBusyRef.current = true;
    setFolderSyncBusy(true);
    try {
      const res = await syncWithSavedFolder({
        includeVaultMedia: settings.folderSync.includeVaultMedia,
        interactive: false,
      });
      lastAutoSyncAtRef.current = Date.now();
      if (res.ok) {
        skipNextAutoSyncRef.current = true;
        clearThumbnailMissingCache();
        const updated = await getAppSettings();
        setSettings(updated);
      }
    } finally {
      folderSyncBusyRef.current = false;
      setFolderSyncBusy(false);
    }
  }, [
    settings.folderSync.autoSyncOnOpen,
    settings.folderSync.enabled,
    settings.folderSync.includeVaultMedia,
  ]);

  const autoFolderSyncSignature = useMemo(() => {
    if (!settings.folderSync.enabled || !settings.folderSync.autoSyncOnOpen) {
      return '';
    }
    let maxBmUpdated = 0;
    for (const b of accountBookmarks) {
      if (b.updatedAt > maxBmUpdated) maxBmUpdated = b.updatedAt;
    }
    let maxFolderTs = 0;
    for (const f of folders) {
      const ts = Math.max(f.createdAt, f.lastUsedAt ?? 0);
      if (ts > maxFolderTs) maxFolderTs = ts;
    }
    let maxTagTs = 0;
    for (const t of tags) {
      const ts = Math.max(t.createdAt, t.lastUsedAt ?? 0);
      if (ts > maxTagTs) maxTagTs = ts;
    }
    let maxSmartTs = 0;
    for (const sf of smartFolders) {
      const ts = sf.updatedAt ?? sf.createdAt ?? 0;
      if (ts > maxSmartTs) maxSmartTs = ts;
    }
    let maxAccTs = 0;
    for (const a of accounts) {
      if (a.lastSyncedAt > maxAccTs) maxAccTs = a.lastSyncedAt;
    }
    const { folderSync: _ignored, ...syncableSettings } = settings;
    return [
      accounts.length,
      maxAccTs,
      accountBookmarks.length,
      maxBmUpdated,
      folders.length,
      maxFolderTs,
      tags.length,
      maxTagTs,
      smartFolders.length,
      maxSmartTs,
      JSON.stringify(syncableSettings),
    ].join('|');
  }, [accountBookmarks, accounts, folders, settings, smartFolders, tags]);

  // 更新検知時の自動フォルダ同期（デバウンス 4 秒）
  useEffect(() => {
    if (
      !settings.folderSync.enabled ||
      !settings.folderSync.autoSyncOnOpen ||
      !autoFolderSyncSignature
    ) {
      prevAutoSyncSigRef.current = null;
      return;
    }
    if (prevAutoSyncSigRef.current === null) {
      prevAutoSyncSigRef.current = autoFolderSyncSignature;
      return;
    }
    if (prevAutoSyncSigRef.current === autoFolderSyncSignature) {
      return;
    }
    prevAutoSyncSigRef.current = autoFolderSyncSignature;

    if (skipNextAutoSyncRef.current) {
      skipNextAutoSyncRef.current = false;
      return;
    }

    const timer = window.setTimeout(() => {
      void runBackgroundFolderSync();
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [
    autoFolderSyncSignature,
    runBackgroundFolderSync,
    settings.folderSync.autoSyncOnOpen,
    settings.folderSync.enabled,
  ]);

  // 定期バックグラウンド同期（3分ごと）＆タブ復帰時同期
  useEffect(() => {
    if (!settings.folderSync.enabled || !settings.folderSync.autoSyncOnOpen) {
      return;
    }
    const intervalId = window.setInterval(() => {
      if (Date.now() - lastAutoSyncAtRef.current < 30_000) return;
      void runBackgroundFolderSync();
    }, 180_000);

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastAutoSyncAtRef.current < 30_000) return;
      void runBackgroundFolderSync();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [
    runBackgroundFolderSync,
    settings.folderSync.autoSyncOnOpen,
    settings.folderSync.enabled,
  ]);

  const handleTriggerFolderSync = useCallback(async () => {
    if (folderSyncBusyRef.current) return;
    folderSyncBusyRef.current = true;
    setFolderSyncBusy(true);
    try {
      const res = await syncWithSavedFolder({
        includeVaultMedia: settings.folderSync.includeVaultMedia,
        interactive: true,
      });
      lastAutoSyncAtRef.current = Date.now();
      if (res.ok) {
        skipNextAutoSyncRef.current = true;
        clearThumbnailMissingCache();
        const updated = await getAppSettings();
        setSettings(updated);
        showToast(
          `同期完了: ${res.folderName}（${res.bookmarkCount}件` +
            (res.vaultFilesSynced > 0
              ? ` / Vault ${res.vaultFilesSynced}件`
              : '') +
            '）',
        );
      } else {
        showToast(res.error);
      }
    } finally {
      folderSyncBusyRef.current = false;
      setFolderSyncBusy(false);
    }
  }, [settings.folderSync.includeVaultMedia, showToast]);

  const handleToggleShowMonthHeaders = useCallback(() => {
    void saveAppSettings({ showMonthHeaders: !settings.showMonthHeaders }).then(
      setSettings,
    );
  }, [settings.showMonthHeaders]);

  const handleSelectTweet = useCallback(
    (tweetId: string) => {
      openDetailModal(tweetId);
    },
    [openDetailModal],
  );

  const handleSelectMedia = useCallback(
    (tweetId: string, mediaIndex: number) => {
      openDetailModal(tweetId, { mediaIndex, openLightbox: true });
    },
    [openDetailModal],
  );

  const handleSyncFromX = useCallback(() => {
    window.dispatchEvent(
      new CustomEvent('markvault:tutorial-action', {
        detail: { action: 'sync_x' },
      }),
    );
    const url = 'https://x.com/i/bookmarks';
    if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
      void chrome.tabs.create({ url });
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }, []);

  const handleToggleVault = useCallback(
    async (item: MergedBookmarkItem) => {
      if (item.vaultMediaCount > 0) {
        setVaultDeleteTarget(item);
        return;
      }
      const id = item.tweet.id;
      setVaultBusyIds((prev) => new Set(prev).add(id));
      try {
        const res = await saveTweetMediaToVault(id);
        if (res.savedCount > 0) {
          showToast(`Vault へ ${res.savedCount}件保存しました`);
        } else if (res.failedCount > 0) {
          showToast('一部のメディア保存に失敗しました（未取得または404）');
        }
      } finally {
        setVaultBusyIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    },
    [showToast],
  );

  const handleConfirmRemoveVault = useCallback(async () => {
    const target = vaultDeleteTarget;
    if (!target) return;
    setVaultDeleteTarget(null);
    const id = target.tweet.id;
    setVaultBusyIds((prev) => new Set(prev).add(id));
    try {
      await removeTweetMediaFromVault(id);
      showToast('Vault から削除しました');
    } finally {
      setVaultBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }, [vaultDeleteTarget, showToast]);

  const handleToggleCardReviewed = useCallback(
    (item: MergedBookmarkItem) => {
      void (async () => {
        const isShared = settings.reviewedScope === 'shared';
        const currentlyReviewed = isShared
          ? (item.effectiveReviewed ?? item.bookmarks.every((b) => b.isReviewed))
          : item.bookmarks.every((b) => b.isReviewed);
        const nextReviewed = !currentlyReviewed;
        const snapshotSource = isShared
          ? accountBookmarks.filter((b) => b.tweetId === item.tweet.id)
          : item.bookmarks;
        const targets = item.bookmarks.map((b) => ({
          accountId: b.accountId,
          tweetId: b.tweetId,
        }));
        if (targets.length === 0) return;
        const snapshots = cloneBookmarkSnapshots(snapshotSource);
        await bulkSetBookmarkReviewed(targets, nextReviewed, db, {
          sharedAcrossAccounts: isShared,
        });
        pushUndoSnapshots(
          nextReviewed ? '整理済みにする' : '未整理にする',
          snapshots,
        );
        showToast(nextReviewed ? '整理済みにしました' : '未整理に戻しました');
      })();
    },
    [
      settings.reviewedScope,
      accountBookmarks,
      pushUndoSnapshots,
      showToast,
    ],
  );

  const handleDownloadTweetMedia = useCallback(
    async (item: MergedBookmarkItem, mediaIndex?: number) => {
      if (typeof mediaIndex === 'number') {
        const ok = await downloadSingleMedia(item.tweet, mediaIndex);
        showToast(
          ok ? 'ダウンロードを開始しました' : 'メディアの取得に失敗しました',
        );
        return;
      }
      const res = await downloadTweetAllMedia(item.tweet);
      if (res.downloadedCount > 0) {
        showToast(`${res.downloadedCount}件のダウンロードを開始しました`);
      } else {
        showToast('ダウンロード可能なメディアがありませんでした');
      }
    },
    [showToast],
  );

  const handleToggleVaultCard = useCallback(
    (item: MergedBookmarkItem) => {
      void handleToggleVault(item);
    },
    [handleToggleVault],
  );

  const handleDownloadTweetCard = useCallback(
    (item: MergedBookmarkItem) => {
      void handleDownloadTweetMedia(item);
    },
    [handleDownloadTweetMedia],
  );

  const handleDetailDownloadMedia = useCallback(
    (item: MergedBookmarkItem, idx?: number) => {
      void handleDownloadTweetMedia(item, idx);
    },
    [handleDownloadTweetMedia],
  );

  const handleCloseDetailModal = useCallback(() => {
    closeDetailModal();
  }, [closeDetailModal]);

  const handleNotify = useCallback(
    (msg: string) => {
      showToast(msg);
    },
    [showToast],
  );

  useEffect(() => {
    if (!xUnbookmarkPrompt || xUnbookmarkPrompt.busy) {
      if (xUnbookmarkTimerRef.current !== null) {
        window.clearTimeout(xUnbookmarkTimerRef.current);
        xUnbookmarkTimerRef.current = null;
      }
      return;
    }
    xUnbookmarkTimerRef.current = window.setTimeout(() => {
      xUnbookmarkTimerRef.current = null;
      setXUnbookmarkPrompt(null);
    }, 12000);
    return () => {
      if (xUnbookmarkTimerRef.current !== null) {
        window.clearTimeout(xUnbookmarkTimerRef.current);
        xUnbookmarkTimerRef.current = null;
      }
    };
  }, [xUnbookmarkPrompt]);

  const executeUnbookmarkOnX = useCallback(
    async (tweetIds: string[], expectedAccountId?: string): Promise<boolean> => {
      if (tweetIds.length === 0) return false;
      if (
        typeof chrome === 'undefined' ||
        !chrome.runtime?.sendMessage
      ) {
        showToast('X 本体のブックマーク解除は拡張機能環境でのみ実行できます');
        return false;
      }

      try {
        const res = (await chrome.runtime.sendMessage({
          type: 'UNBOOKMARK_ON_X',
          tweetIds,
          expectedAccountId,
        })) as UnbookmarkOnXResponse | undefined;

        if (res?.ok && res.succeededIds.length > 0) {
          showToast(
            `X 本体からも ${res.succeededIds.length}件のブックマークを解除しました`,
          );
          return true;
        }

        if (res && res.succeededIds.length > 0 && res.failedIds.length > 0) {
          showToast(
            `X 本体の解除: ${res.succeededIds.length}件成功 / ${res.failedIds.length}件失敗`,
          );
          return false;
        }

        if (res?.reason === 'no_x_tab') {
          showToast(
            'X (x.com) のタブが開かれていません。X を開いた状態で再度お試しください',
            {
              label: 'Xを開く',
              onUndo: async () => {
                handleSyncFromX();
              },
            },
          );
          return false;
        }

        if (res?.reason === 'account_mismatch') {
          showToast(
            'X で現在ログイン中のアカウントが異なるため解除を中止しました',
          );
          return false;
        }

        showToast(
          `X 本体のブックマーク解除に失敗しました: ${res?.error || '通信エラー'}`,
        );
        return false;
      } catch (err) {
        showToast(
          `X 本体のブックマーク解除に失敗しました: ${err instanceof Error ? err.message : String(err)}`,
        );
        return false;
      }
    },
    [handleSyncFromX, showToast],
  );

  const handleAfterLocalRemove = useCallback(
    (targets: Array<{ accountId: string; tweetId: string }>) => {
      const nonSample = targets.filter(
        (t) => !t.accountId.startsWith('sample_'),
      );
      const uniqueTweetIds = Array.from(
        new Set(nonSample.map((t) => t.tweetId).filter(Boolean)),
      );
      if (uniqueTweetIds.length === 0) return;

      const numericAccountIds = Array.from(
        new Set(
          nonSample
            .map((t) => t.accountId)
            .filter((id) => /^\d+$/.test(id)),
        ),
      );
      const expectedAccountId =
        numericAccountIds.length === 1 ? numericAccountIds[0] : undefined;

      if (settings.deleteFromXOnRemove) {
        void executeUnbookmarkOnX(uniqueTweetIds, expectedAccountId);
        return;
      }

      setXUnbookmarkPrompt({
        tweetIds: uniqueTweetIds,
        expectedAccountId,
        busy: false,
      });
    },
    [executeUnbookmarkOnX, settings.deleteFromXOnRemove],
  );

  const handleSetCardStatus = useCallback(
    (item: MergedBookmarkItem, status: AccountBookmark['status']) => {
      const targets = item.bookmarks.map((b) => ({
        accountId: b.accountId,
        tweetId: b.tweetId,
      }));
      const snapshots = cloneBookmarkSnapshots(item.bookmarks);
      void bulkUpdateBookmarkStatus(targets, status).then(() => {
        pushUndoSnapshots(
          status === 'trashed'
            ? 'ゴミ箱へ移動'
            : status === 'archived'
              ? 'アーカイブ'
              : status === 'hidden'
                ? '非表示'
                : '一覧へ戻す',
          snapshots,
        );
        if (status === 'trashed') {
          handleAfterLocalRemove(targets);
          showToast('ゴミ箱へ移動しました', {
            onUndo: async () => {
              await restoreBookmarksSnapshot(snapshots);
              showToast('ゴミ箱への移動を取り消しました');
            },
          });
          return;
        }
        showToast(
          status === 'archived'
            ? 'アーカイブしました'
            : status === 'hidden'
              ? '非表示にしました'
              : '一覧へ戻しました',
        );
      });
    },
    [handleAfterLocalRemove, pushUndoSnapshots, showToast],
  );

  const handleSetSingleBookmarkStatus = useCallback(
    (
      accountId: string,
      tweetId: string,
      status: AccountBookmark['status'],
    ) => {
      const prevBm = accountBookmarks.find(
        (b) => b.accountId === accountId && b.tweetId === tweetId,
      );
      const snapshot = prevBm ? cloneBookmarkSnapshots([prevBm])[0] : null;
      void updateBookmarkStatus(accountId, tweetId, status).then(() => {
        if (snapshot) {
          pushUndoSnapshots(
            status === 'trashed'
              ? 'ゴミ箱へ移動'
              : status === 'archived'
                ? 'アーカイブ'
                : status === 'hidden'
                  ? '非表示'
                  : '一覧へ戻す',
            [snapshot],
          );
        }
        if (status === 'trashed') {
          if (selectedTweetId === tweetId) {
            setSelectedTweetId(null);
          }
          handleAfterLocalRemove([{ accountId, tweetId }]);
          showToast(
            'ゴミ箱へ移動しました',
            snapshot
              ? {
                  onUndo: async () => {
                    await restoreBookmarksSnapshot([snapshot]);
                    showToast('ゴミ箱への移動を取り消しました');
                  },
                }
              : undefined,
          );
          return;
        }
        showToast(
          status === 'archived'
            ? 'アーカイブしました'
            : status === 'hidden'
              ? '非表示にしました'
              : '一覧へ戻しました',
        );
      });
    },
    [
      accountBookmarks,
      handleAfterLocalRemove,
      pushUndoSnapshots,
      selectedTweetId,
      setSelectedTweetId,
      showToast,
    ],
  );

  const scopedTrashedBookmarks = useMemo(
    () =>
      accountBookmarks.filter(
        (b) =>
          b.status === 'trashed' &&
          (resolvedAccountId === null || b.accountId === resolvedAccountId),
      ),
    [accountBookmarks, resolvedAccountId],
  );

  const handleRequestDeleteSingleLocal = useCallback(
    (accountId: string, tweetId: string) => {
      setDeleteOrphanVaultMedia(true);
      setDeleteDialogMode('selected');
      setDeleteDialogTargets([{ accountId, tweetId }]);
    },
    [],
  );

  const handleRequestEmptyTrash = useCallback(() => {
    const targets = scopedTrashedBookmarks.map((b) => ({
      accountId: b.accountId,
      tweetId: b.tweetId,
    }));
    if (targets.length === 0) return;
    setDeleteOrphanVaultMedia(true);
    setDeleteDialogMode('empty_trash');
    setDeleteDialogTargets(targets);
  }, [scopedTrashedBookmarks]);

  const handleRestoreAllTrash = useCallback(async () => {
    if (scopedTrashedBookmarks.length === 0) return;
    const snapshots = cloneBookmarkSnapshots(scopedTrashedBookmarks);
    const targets = scopedTrashedBookmarks.map((b) => ({
      accountId: b.accountId,
      tweetId: b.tweetId,
    }));
    await bulkUpdateBookmarkStatus(targets, 'active');
    pushUndoSnapshots('ゴミ箱からすべて復元', snapshots);
    clearSelection();
    const restoredCount = new Set(targets.map((t) => t.tweetId)).size;
    showToast(`${restoredCount}件をゴミ箱から復元しました`);
  }, [scopedTrashedBookmarks, pushUndoSnapshots, clearSelection, showToast]);

  const handleConfirmDeleteBookmarks = async () => {
    if (!deleteDialogTargets || deleteDialogTargets.length === 0) return;
    const targets = deleteDialogTargets;
    const shouldPurgeVault = deleteOrphanVaultMedia;
    setDeleteDialogTargets(null);

    const snapshots = await deleteBookmarksLocal(targets, {
      deleteOrphanVaultMedia: shouldPurgeVault,
    });

    if (
      selectedTweetId &&
      targets.some((t) => t.tweetId === selectedTweetId)
    ) {
      setSelectedTweetId(null);
    }
    clearSelection();

    const deletedTweetCount = new Set(targets.map((t) => t.tweetId)).size;
    handleAfterLocalRemove(targets);
    if (shouldPurgeVault) {
      showToast(
        `${deletedTweetCount}件を完全に削除しました（未使用 Vault データ含む）`,
      );
    } else {
      pushUndoSnapshots('ローカル削除', snapshots);
      showToast(`${deletedTweetCount}件を完全に削除しました`, {
        onUndo: async () => {
          await restoreBookmarksSnapshot(snapshots);
          showToast('削除を取り消しました');
        },
      });
    }
  };

  const handleBulkVaultSave = async () => {
    if (selectedMediaTweets.length === 0) return;
    setBulkBusy(true);
    let savedTotal = 0;
    let failedTotal = 0;
    try {
      for (let i = 0; i < selectedMediaTweets.length; i += 1) {
        setBulkProgressText(
          `Vault保存中 ${i + 1} / ${selectedMediaTweets.length}`,
        );
        const res = await saveTweetMediaToVault(selectedMediaTweets[i].id);
        savedTotal += res.savedCount;
        failedTotal += res.failedCount;
      }
      showToast(
        `一括Vault保存完了: ${savedTotal}件保存` +
          (failedTotal > 0 ? `（失敗 ${failedTotal}件）` : ''),
      );
    } finally {
      setBulkBusy(false);
      setBulkProgressText(null);
    }
  };

  const handleCancelZip = useCallback(() => {
    const controller = zipAbortRef.current;
    if (controller && !controller.signal.aborted) {
      controller.abort();
      setBulkProgressText('メディアZIPを中止しています...');
    }
  }, []);

  const handleZipTweets = async (targetTweets: typeof filteredMediaTweets) => {
    if (zipAbortRef.current) {
      handleCancelZip();
      return;
    }
    if (bulkBusy || targetTweets.length === 0) return;

    const controller = new AbortController();
    zipAbortRef.current = controller;
    setIsZipping(true);
    setBulkBusy(true);
    setBulkProgressText('メディアZIP生成準備中...');
    try {
      const res = await downloadTweetsAsZip(targetTweets, {
        signal: controller.signal,
        onProgress: (done, total) => {
          setBulkProgressText(`メディアZIP収集中 ${done} / ${total}`);
        },
        onCompressProgress: (percent) => {
          setBulkProgressText(`メディアZIP圧縮中 ${percent}%`);
        },
      });
      if (res.fileCount > 0) {
        showToast(
          `メディアZIPダウンロード開始 (${res.fileCount}ファイル` +
            (res.failedCount > 0 ? ` / 失敗 ${res.failedCount}` : '') +
            ')',
        );
      } else {
        showToast('メディアZIPに含められるメディアが見つかりませんでした');
      }
    } catch (err) {
      if (isMediaZipAbortError(err) || controller.signal.aborted) {
        showToast('メディアZIP作成をキャンセルしました');
      } else {
        showToast(
          `メディアZIP作成に失敗しました: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } finally {
      if (zipAbortRef.current === controller) {
        zipAbortRef.current = null;
      }
      setIsZipping(false);
      setBulkBusy(false);
      setBulkProgressText(null);
    }
  };

  const handleRefreshComiketHealth = useCallback(async () => {
    if (!comiketEnabled || comiketHealthBusy) return;
    setComiketHealthBusy(true);
    try {
      const granted = await requestComiketHostPermission(
        settings.comiketIntegration.baseUrl,
      );
      if (!granted) {
        setComiketHealth({
          ok: false,
          error: 'ローカルホスト接続権限が拒否されました',
          checkedAt: Date.now(),
        });
        showToast('ローカルホスト接続権限が拒否されました');
        return;
      }
      const res = await checkComiketHealth(settings.comiketIntegration.baseUrl, {
        apiToken: settings.comiketIntegration.apiToken,
      });
      setComiketHealth(res);
      if (res.ok) {
        showToast(
          `コミケツール接続OK (${res.activeEvent || 'イベント未設定'})`,
        );
      } else {
        showToast(
          `コミケツール未接続: ${res.error || 'サーバーを起動してください'}`,
        );
      }
    } finally {
      setComiketHealthBusy(false);
    }
  }, [comiketEnabled, comiketHealthBusy, settings.comiketIntegration.baseUrl, showToast]);

  const handleSendSingleToComiket = useCallback(
    async (item: MergedBookmarkItem) => {
      if (!comiketEnabled) return;
      const granted = await requestComiketHostPermission(
        settings.comiketIntegration.baseUrl,
      );
      if (!granted) {
        showToast('ローカルホストへの接続権限が許可されませんでした');
        return;
      }
      const id = item.tweet.id;
      setComiketBusyIds((prev) => new Set(prev).add(id));
      try {
        const res = await sendBookmarksToComiket({
          targets: [
            {
              accountId: item.primaryBookmark.accountId,
              tweetId: item.tweet.id,
            },
          ],
          baseUrl: settings.comiketIntegration.baseUrl,
          apiToken: settings.comiketIntegration.apiToken,
          targetEvent: settings.comiketIntegration.defaultTargetEvent,
        });
        if (res.ok) {
          showToast(formatComiketSendSummary(res));
          const health = await checkComiketHealth(
            settings.comiketIntegration.baseUrl,
            { apiToken: settings.comiketIntegration.apiToken },
          );
          setComiketHealth(health);
        } else {
          showToast(
            `コミケツール送信エラー: ${res.error || 'サーバーを確認してください'}`,
          );
        }
      } finally {
        setComiketBusyIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    },
    [
      comiketEnabled,
      settings.comiketIntegration.baseUrl,
      settings.comiketIntegration.defaultTargetEvent,
      showToast,
    ],
  );

  const handleCancelComiketSend = useCallback(() => {
    const controller = comiketAbortRef.current;
    if (controller && !controller.signal.aborted) {
      controller.abort();
      setBulkProgressText('コミケツール送信を中止しています...');
    }
  }, []);

  const handleSendBatchToComiket = useCallback(
    async (targetItems: MergedBookmarkItem[]) => {
      if (comiketAbortRef.current) {
        handleCancelComiketSend();
        return;
      }
      if (!comiketEnabled || targetItems.length === 0 || bulkBusy) {
        return;
      }
      const granted = await requestComiketHostPermission(
        settings.comiketIntegration.baseUrl,
      );
      if (!granted) {
        showToast('ローカルホストへの接続権限が許可されませんでした');
        return;
      }

      const controller = new AbortController();
      comiketAbortRef.current = controller;
      setComiketBatchBusy(true);
      setBulkBusy(true);
      setBulkProgressText('コミケツール送信準備中...');
      try {
        const res = await sendBookmarksToComiket({
          targets: targetItems.map((item) => ({
            accountId: item.primaryBookmark.accountId,
            tweetId: item.tweet.id,
          })),
          baseUrl: settings.comiketIntegration.baseUrl,
          apiToken: settings.comiketIntegration.apiToken,
          targetEvent: settings.comiketIntegration.defaultTargetEvent,
          signal: controller.signal,
          onProgress: (info) => {
            setBulkProgressText(info.message);
          },
        });
        if (res.sentCount > 0) {
          showToast(formatComiketSendSummary(res));
          const health = await checkComiketHealth(
            settings.comiketIntegration.baseUrl,
            { apiToken: settings.comiketIntegration.apiToken },
          );
          setComiketHealth(health);
        } else {
          showToast(
            `コミケツール送信エラー: ${res.error || 'サーバーを確認してください'}`,
          );
        }
      } catch (err) {
        if (isComiketSendAbortError(err) || controller.signal.aborted) {
          showToast('コミケツール送信をキャンセルしました');
        } else {
          showToast(
            `コミケツール送信エラー: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      } finally {
        if (comiketAbortRef.current === controller) {
          comiketAbortRef.current = null;
        }
        setComiketBatchBusy(false);
        setBulkBusy(false);
        setBulkProgressText(null);
      }
    },
    [
      comiketEnabled,
      bulkBusy,
      handleCancelComiketSend,
      settings.comiketIntegration.baseUrl,
      settings.comiketIntegration.defaultTargetEvent,
      showToast,
    ],
  );

  const handleClearComiketFlags = useCallback(
    async (targetItems: MergedBookmarkItem[]) => {
      if (targetItems.length === 0) return;
      const targets = targetItems.flatMap((item) =>
        item.bookmarks.map((b) => ({
          accountId: b.accountId,
          tweetId: b.tweetId,
        })),
      );
      const count = await clearComiketExportFlags(targets);
      showToast(
        count > 0
          ? `${count}件のコミケ送信済みフラグを解除しました`
          : '解除対象の送信済みフラグはありませんでした',
      );
    },
    [showToast],
  );

  const handleBulkAssignFolder = async (folderId: string) => {
    const folder = folderMap.get(folderId);
    const matchedBookmarks = selectedItems.flatMap((item) =>
      item.bookmarks.filter(
        (b) => !folder || canAssignToAccount(folder.accountId, b.accountId),
      ),
    );
    const targets = matchedBookmarks.map((b) => ({
      accountId: b.accountId,
      tweetId: b.tweetId,
    }));
    if (targets.length === 0) {
      showToast('選択中のポストは対象フォルダのアカウントと一致しません');
      return;
    }
    const snapshots = cloneBookmarkSnapshots(matchedBookmarks);
    await addFoldersToBookmarks(targets, [folderId]);
    pushUndoSnapshots(
      `フォルダ「${folder?.name ?? 'フォルダ'}」へ追加`,
      snapshots,
    );
    showToast(
      `「${folder?.name ?? 'フォルダ'}」へ ${targets.length}件追加しました`,
    );
  };

  const handleBulkRemoveFolder = async (folderId: string) => {
    const folder = folderMap.get(folderId);
    const allBookmarks = selectedItems.flatMap((item) => item.bookmarks);
    const targets = allBookmarks.map((b) => ({
      accountId: b.accountId,
      tweetId: b.tweetId,
    }));
    if (targets.length === 0) return;
    const snapshots = cloneBookmarkSnapshots(allBookmarks);
    await removeFoldersFromBookmarks(targets, [folderId]);
    pushUndoSnapshots(
      `フォルダ「${folder?.name ?? 'フォルダ'}」から解除`,
      snapshots,
    );
    showToast(
      `「${folder?.name ?? 'フォルダ'}」から ${selectedItems.length}件解除しました`,
    );
  };

  const handleBulkCreateAndAssignFolder = async (
    folderName: string,
    color?: string,
  ) => {
    const targetAccId =
      resolvedAccountId ?? selectedItems[0]?.primaryBookmark.accountId ?? null;
    const createAccountId =
      settings.defaultOrgCreationScope === 'current_account' && targetAccId
        ? targetAccId
        : SHARED_ACCOUNT_ID;
    const folder = await createFolder({
      name: folderName,
      color,
      accountId: createAccountId,
    });
    const matchedBookmarks = selectedItems.flatMap((item) =>
      item.bookmarks.filter((b) =>
        canAssignToAccount(folder.accountId, b.accountId),
      ),
    );
    const targets = matchedBookmarks.map((b) => ({
      accountId: b.accountId,
      tweetId: b.tweetId,
    }));
    if (targets.length === 0) {
      showToast(`フォルダ「${folder.name}」を作成しました`);
      return;
    }
    const snapshots = cloneBookmarkSnapshots(matchedBookmarks);
    await addFoldersToBookmarks(targets, [folder.id]);
    pushUndoSnapshots(`フォルダ「${folder.name}」を作成し追加`, snapshots);
    showToast(
      `フォルダ「${folder.name}」を作成し ${targets.length}件へ追加しました`,
    );
  };

  const handleBulkAssignTag = async (tagId: string) => {
    const tag = tagMap.get(tagId);
    const matchedBookmarks = selectedItems.flatMap((item) =>
      item.bookmarks.filter(
        (b) => !tag || canAssignToAccount(tag.accountId, b.accountId),
      ),
    );
    const targets = matchedBookmarks.map((b) => ({
      accountId: b.accountId,
      tweetId: b.tweetId,
    }));
    if (targets.length === 0) {
      showToast('選択中のポストは対象タグのアカウントと一致しません');
      return;
    }
    const snapshots = cloneBookmarkSnapshots(matchedBookmarks);
    await addTagsToBookmarks(targets, [tagId]);
    pushUndoSnapshots(`#${tag?.name ?? 'タグ'} を付与`, snapshots);
    showToast(`#${tag?.name ?? 'タグ'} を ${targets.length}件へ付与しました`);
  };

  const handleBulkRemoveTag = async (tagId: string) => {
    const tag = tagMap.get(tagId);
    const allBookmarks = selectedItems.flatMap((item) => item.bookmarks);
    const targets = allBookmarks.map((b) => ({
      accountId: b.accountId,
      tweetId: b.tweetId,
    }));
    if (targets.length === 0) return;
    const snapshots = cloneBookmarkSnapshots(allBookmarks);
    await removeTagsFromBookmarks(targets, [tagId]);
    pushUndoSnapshots(`#${tag?.name ?? 'タグ'} を解除`, snapshots);
    showToast(
      `#${tag?.name ?? 'タグ'} を ${selectedItems.length}件から解除しました`,
    );
  };

  const handleBulkCreateAndAssignTag = async (
    tagName: string,
    color?: string,
  ) => {
    const targetAccId =
      resolvedAccountId ?? selectedItems[0]?.primaryBookmark.accountId ?? null;
    const createAccountId =
      settings.defaultOrgCreationScope === 'current_account' && targetAccId
        ? targetAccId
        : SHARED_ACCOUNT_ID;
    const tag = await createTag({
      name: tagName,
      color,
      accountId: createAccountId,
    });
    const matchedBookmarks = selectedItems.flatMap((item) =>
      item.bookmarks.filter((b) =>
        canAssignToAccount(tag.accountId, b.accountId),
      ),
    );
    const targets = matchedBookmarks.map((b) => ({
      accountId: b.accountId,
      tweetId: b.tweetId,
    }));
    if (targets.length === 0) {
      showToast(`#${tag.name} を作成しました`);
      return;
    }
    const snapshots = cloneBookmarkSnapshots(matchedBookmarks);
    await addTagsToBookmarks(targets, [tag.id]);
    pushUndoSnapshots(`#${tag.name} を作成し付与`, snapshots);
    showToast(`#${tag.name} を作成し ${targets.length}件へ付与しました`);
  };

  const handleBulkSetReviewed = async (isReviewed: boolean) => {
    const isShared = settings.reviewedScope === 'shared';
    const selectedTweetIdSet = new Set(selectedItems.map((i) => i.tweet.id));
    const allBookmarks = isShared
      ? accountBookmarks.filter((b) => selectedTweetIdSet.has(b.tweetId))
      : selectedItems.flatMap((item) => item.bookmarks);
    const targets = selectedItems.flatMap((item) =>
      item.bookmarks.map((b) => ({
        accountId: b.accountId,
        tweetId: b.tweetId,
      })),
    );
    if (targets.length === 0) return;
    const snapshots = cloneBookmarkSnapshots(allBookmarks);
    await bulkSetBookmarkReviewed(targets, isReviewed, db, {
      sharedAcrossAccounts: isShared,
    });
    pushUndoSnapshots(
      isReviewed ? '整理済みにする' : '未整理にする',
      snapshots,
    );
    showToast(
      isReviewed
        ? `${selectedItems.length}件を整理済みにしました`
        : `${selectedItems.length}件を未整理にしました`,
    );
  };

  const handleBulkSetStatus = async (status: AccountBookmark['status']) => {
    const allBookmarks = selectedItems.flatMap((item) => item.bookmarks);
    const targets = allBookmarks.map((b) => ({
      accountId: b.accountId,
      tweetId: b.tweetId,
    }));
    if (targets.length === 0) return;
    const snapshots = cloneBookmarkSnapshots(allBookmarks);
    await bulkUpdateBookmarkStatus(targets, status);
    pushUndoSnapshots(
      status === 'trashed'
        ? '一括ゴミ箱移動'
        : status === 'archived'
          ? '一括アーカイブ'
          : status === 'hidden'
            ? '一括非表示'
            : '一括復元',
      snapshots,
    );
    clearSelection();
    if (status === 'trashed') {
      handleAfterLocalRemove(targets);
      showToast(`${selectedItems.length}件をゴミ箱へ移動しました`, {
        onUndo: async () => {
          await restoreBookmarksSnapshot(snapshots);
          showToast('ゴミ箱への移動を取り消しました');
        },
      });
      return;
    }
    showToast(
      status === 'archived'
        ? `${selectedItems.length}件をアーカイブしました`
        : status === 'hidden'
          ? `${selectedItems.length}件を非表示にしました`
          : `${selectedItems.length}件を一覧へ戻しました`,
    );
  };

  const handleRequestBulkDeleteLocal = useCallback(() => {
    const targets = selectedItems.flatMap((item) =>
      item.bookmarks.map((b) => ({
        accountId: b.accountId,
        tweetId: b.tweetId,
      })),
    );
    if (targets.length === 0) return;
    if (viewStatusMode === 'trashed') {
      setDeleteOrphanVaultMedia(true);
      setDeleteDialogMode('selected');
      setDeleteDialogTargets(targets);
      return;
    }
    void handleBulkSetStatus('trashed');
  }, [selectedItems, viewStatusMode]);

  const handleBulkExportSelected = () => {
    openExportImportModal({ tab: 'export', scope: 'selected' });
  };

  const handleClearSelectionWithBlur = useCallback(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    clearSelection();
  }, [clearSelection]);

  const activeFolder =
    selectedFolderIds.length > 0
      ? folderMap.get(selectedFolderIds[0]) ?? null
      : null;

  const activeSmartFolder =
    activeSmartFolderId !== null
      ? smartFolders.find((sf) => sf.id === activeSmartFolderId) ?? null
      : null;

  const showStickyBanner =
    !isSwipeWorkspace &&
    (viewStatusMode !== 'normal' ||
      activeFolder !== null ||
      activeSmartFolder !== null);

  useEffect(() => {
    const updateAuthorModalTop = () => {
      const stickyHeight =
        stickyHeaderRef.current?.offsetHeight ?? collapsibleHeight;
      const visibleStickyBottom = Math.max(
        0,
        stickyHeight - (headerHidden ? collapsibleHeight : 0),
      );
      const visibleNavBottom = Math.max(
        0,
        navFlowRef.current?.getBoundingClientRect().bottom ?? 0,
      );
      setAuthorModalTopPx(
        Math.round(Math.max(visibleStickyBottom, visibleNavBottom)),
      );
    };

    updateAuthorModalTop();
    window.addEventListener('scroll', updateAuthorModalTop, { passive: true });
    window.addEventListener('resize', updateAuthorModalTop, { passive: true });
    return () => {
      window.removeEventListener('scroll', updateAuthorModalTop);
      window.removeEventListener('resize', updateAuthorModalTop);
    };
  }, [headerHidden, collapsibleHeight, showStickyBanner, isScrolled, activeTab]);

  return (
    <div className="min-h-screen bg-[#0A0A0C] text-[#F4F4F6]">
      {/* スクロール連動ヘッダー（下スクロールで隠し、少し上スクロールで表示。フォルダ/アーカイブバナーは常時上部に固定） */}
      <div
        ref={stickyHeaderRef}
        className="sticky top-0 z-40 transition-transform duration-200 ease-out will-change-transform"
        style={{
          transform:
            headerHidden && collapsibleHeight > 0
              ? `translateY(-${collapsibleHeight}px)`
              : 'translateY(0px)',
        }}
      >
        <div
          ref={collapsibleRef}
          onMouseEnter={() => {
            if (isScrolled && !headerHidden) {
              setHeaderHovered(true);
            }
          }}
          onMouseLeave={() => setHeaderHovered(false)}
          className="relative"
        >
          <Header
            accounts={accounts}
            resolvedAccountId={resolvedAccountId}
            filteredCount={isNotesView ? notedFilteredCount : items.length}
            folderCount={scopedFolders.length}
            tagCount={scopedTags.length}
            smartFolderCount={scopedSmartFolders.length}
            tagMap={tagMap}
            candidateTags={candidateTags}
            showTagBar={!isSwipeWorkspace}
            archivedCount={archivedCount}
            hiddenCount={hiddenCount}
            showMonthHeaders={settings.showMonthHeaders}
            onToggleShowMonthHeaders={handleToggleShowMonthHeaders}
            folderSyncEnabled={settings.folderSync.enabled}
            folderSyncBusy={folderSyncBusy}
            onTriggerFolderSync={() => void handleTriggerFolderSync()}
            comiketEnabled={comiketEnabled}
            comiketHealth={comiketHealth}
            comiketHealthBusy={comiketHealthBusy}
            onRefreshComiketHealth={() => void handleRefreshComiketHealth()}
            onOpenExportImport={() =>
              openExportImportModal({ tab: 'import', scope: 'filtered' })
            }
            onSyncFromX={handleSyncFromX}
            onOpenTutorial={handleOpenTutorial}
          />

          {/* スクロール中のみヘッダーへカーソルを合わせたときにナビ・絞り込みを展開 */}
          {isScrolled && !headerHidden && headerHovered && (
            <div className="absolute top-full right-0 left-0 z-40 shadow-2xl">
              <NavAndFilters
                totalCount={scopedTotalCount}
                authorCount={scopedAuthorCount}
                noteCount={scopedNoteCount}
                filteredCount={items.length}
                filteredMediaTweetCount={filteredMediaTweets.length}
                selectedCount={selectedItems.length}
                selectedMediaTweetCount={selectedMediaTweets.length}
                comiketEnabled={comiketEnabled}
                comiketBusy={comiketBatchBusy}
                isZipping={isZipping}
                onZipFiltered={() => void handleZipTweets(filteredMediaTweets)}
                onZipSelected={() => void handleZipTweets(selectedMediaTweets)}
                onSendFilteredToComiket={() =>
                  void handleSendBatchToComiket(items)
                }
              />
            </div>
          )}
        </div>

        {/* 常時固定コンテキストバナー（フォルダ / アーカイブ / 非表示） */}
        {showStickyBanner && (
          <div className="border-b border-[#26262C]/80 bg-[#0A0A0C]/95 backdrop-blur-md">
            <div className="mx-auto max-w-[1680px] px-4 py-2.5 sm:px-6">
              {viewStatusMode === 'archived' ? (
                <div className="flex items-center justify-between gap-3 rounded-2xl border border-amber-500/40 bg-[#141418] px-4 py-2.5 shadow-sm">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-amber-500/35 bg-[#0A0A0C]">
                      <Archive className="h-5 w-5 text-amber-400" />
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <h2 className="truncate text-base font-bold text-[#F4F4F6]">
                        アーカイブ
                      </h2>
                      <span className="rounded-full border border-[#26262C] bg-[#0A0A0C] px-2 py-0.5 text-xs font-semibold text-[#8E8E98] tabular-nums">
                        {items.length}件
                      </span>
                    </div>
                  </div>

                  <Tooltip label="アーカイブ表示を閉じる" position="bottom">
                    <button
                      type="button"
                      onClick={() => setViewStatusMode('normal')}
                      aria-label="アーカイブ表示を閉じる"
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#26262C] bg-[#0A0A0C] text-[#8E8E98] transition hover:border-amber-500/60 hover:bg-[#1A1A20] hover:text-[#F4F4F6]"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </Tooltip>
                </div>
              ) : viewStatusMode === 'hidden' ? (
                <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#26262C] bg-[#141418] px-4 py-2.5 shadow-sm">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#26262C] bg-[#0A0A0C]">
                      <EyeOff className="h-5 w-5 text-[#8E8E98]" />
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <h2 className="truncate text-base font-bold text-[#F4F4F6]">
                        非表示
                      </h2>
                      <span className="rounded-full border border-[#26262C] bg-[#0A0A0C] px-2 py-0.5 text-xs font-semibold text-[#8E8E98] tabular-nums">
                        {items.length}件
                      </span>
                    </div>
                  </div>

                  <Tooltip label="非表示一覧を閉じる" position="bottom">
                    <button
                      type="button"
                      onClick={() => setViewStatusMode('normal')}
                      aria-label="非表示一覧を閉じる"
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#26262C] bg-[#0A0A0C] text-[#8E8E98] transition hover:border-[#3B82F6]/60 hover:bg-[#1A1A20] hover:text-[#F4F4F6]"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </Tooltip>
                </div>
              ) : viewStatusMode === 'trashed' ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-500/40 bg-[#141418] px-4 py-2.5 shadow-sm">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-red-500/35 bg-[#0A0A0C]">
                      <Trash2 className="h-5 w-5 text-red-400" />
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <h2 className="truncate text-base font-bold text-[#F4F4F6]">
                        ゴミ箱
                      </h2>
                      <span className="rounded-full border border-[#26262C] bg-[#0A0A0C] px-2 py-0.5 text-xs font-semibold text-[#8E8E98] tabular-nums">
                        {trashedCount}件
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {trashedCount > 0 && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleRestoreAllTrash()}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#10B981]/40 bg-[#10B981]/15 px-2.5 py-1.5 text-xs font-medium text-[#10B981] transition hover:bg-[#10B981]/25"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          すべて復元
                        </button>
                        <button
                          type="button"
                          onClick={handleRequestEmptyTrash}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/15 px-2.5 py-1.5 text-xs font-semibold text-red-300 transition hover:bg-red-500/25"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          すべて削除
                        </button>
                      </>
                    )}
                    <Tooltip label="ゴミ箱を閉じる" position="bottom">
                      <button
                        type="button"
                        onClick={() => setViewStatusMode('normal')}
                        aria-label="ゴミ箱を閉じる"
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#26262C] bg-[#0A0A0C] text-[#8E8E98] transition hover:border-red-500/60 hover:bg-[#1A1A20] hover:text-[#F4F4F6]"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </Tooltip>
                  </div>
                </div>
              ) : activeSmartFolder ? (
                <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#3B82F6]/45 bg-[#141418] px-4 py-2.5 shadow-sm">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#3B82F6]/35 bg-[#3B82F6]/15">
                      <Zap className="h-5 w-5 text-[#93C5FD]" />
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <h2 className="truncate text-base font-bold text-[#F4F4F6]">
                        {activeSmartFolder.name}
                      </h2>
                      <span className="rounded-full border border-[#26262C] bg-[#0A0A0C] px-2 py-0.5 text-xs font-semibold text-[#8E8E98] tabular-nums">
                        {items.length}件
                      </span>
                      {activeSmartFolder.query && (
                        <code className="rounded bg-[#0A0A0C] px-2 py-0.5 text-[11px] text-[#93C5FD]">
                          {activeSmartFolder.query}
                        </code>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setActiveDrawer('smart')}
                      className="rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1 text-[11px] font-medium text-[#8E8E98] transition hover:border-[#3B82F6]/60 hover:text-[#F4F4F6]"
                    >
                      スマートフォルダ一覧
                    </button>
                    <Tooltip label="スマートフォルダを解除" position="bottom">
                      <button
                        type="button"
                        onClick={clearSmartFolder}
                        aria-label="スマートフォルダを解除"
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#26262C] bg-[#0A0A0C] text-[#8E8E98] transition hover:border-[#3B82F6]/60 hover:bg-[#1A1A20] hover:text-[#F4F4F6]"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </Tooltip>
                  </div>
                </div>
              ) : activeFolder ? (
                <div
                  className="flex items-center justify-between gap-3 rounded-2xl border bg-[#141418] px-4 py-2.5 shadow-sm"
                  style={{ borderColor: `${activeFolder.color}55` }}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <div
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#26262C] bg-[#0A0A0C]"
                      style={{ borderColor: `${activeFolder.color}40` }}
                    >
                      <FolderIcon
                        className="h-5 w-5 fill-current/20"
                        style={{ color: activeFolder.color }}
                      />
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <h2 className="truncate text-base font-bold text-[#F4F4F6]">
                        {activeFolder.name}
                      </h2>
                      <span className="rounded-full border border-[#26262C] bg-[#0A0A0C] px-2 py-0.5 text-xs font-semibold text-[#8E8E98] tabular-nums">
                        {items.length}件
                      </span>
                      {activeFolder.autoVaultMedia && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[#10B981]/15 px-2 py-0.5 text-[10px] font-medium text-[#10B981]">
                          <Lock className="h-2.5 w-2.5" />
                          自動Vault保存
                        </span>
                      )}
                    </div>
                  </div>

                  <Tooltip label="フォルダ絞り込みを解除" position="bottom">
                    <button
                      type="button"
                      onClick={clearFolderFilters}
                      aria-label="フォルダ絞り込みを解除"
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#26262C] bg-[#0A0A0C] text-[#8E8E98] transition hover:border-[#3B82F6]/60 hover:bg-[#1A1A20] hover:text-[#F4F4F6]"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </Tooltip>
                </div>
              ) : null}
            </div>
          </div>
        )}
      </div>

      <div ref={navFlowRef} className="relative z-30">
        <NavAndFilters
          totalCount={scopedTotalCount}
          authorCount={scopedAuthorCount}
          noteCount={scopedNoteCount}
          filteredCount={items.length}
          filteredMediaTweetCount={filteredMediaTweets.length}
          selectedCount={selectedItems.length}
          selectedMediaTweetCount={selectedMediaTweets.length}
          comiketEnabled={comiketEnabled}
          comiketBusy={comiketBatchBusy}
          isZipping={isZipping}
          onZipFiltered={() => void handleZipTweets(filteredMediaTweets)}
          onZipSelected={() => void handleZipTweets(selectedMediaTweets)}
          onSendFilteredToComiket={() => void handleSendBatchToComiket(items)}
        />
      </div>

      <main className="relative z-10 mx-auto max-w-[1680px] px-4 py-6 sm:px-6">

        {isSwipeWorkspace ? (
          <SwipeWorkspace
            allScopedItems={allActiveScopedResult.items}
            filteredItems={items}
            folders={folders}
            tags={tags}
            folderCounts={folderCounts}
            tagCounts={tagCounts}
            resolvedAccountId={resolvedAccountId}
            settings={settings}
            onSettingsChange={setSettings}
            onNotify={handleNotify}
            onExitToBookmarks={() => setActiveTab('bookmarks')}
          />
        ) : isAuthorsView ? (
          <AuthorsView
            items={items}
            hasAnyScopedBookmarks={scopedTotalCount > 0}
            layoutMode={layoutMode}
            imageGalleryMode={imageGalleryMode}
            settings={settings}
            showAccountCountBadge={accountScope.mode === 'all'}
            sortBy={sortBy}
            folderMap={folderMap}
            tagMap={tagMap}
            selectedTweetIds={selectedTweetIds}
            vaultBusyIds={vaultBusyIds}
            comiketBusyIds={comiketBusyIds}
            headerOffsetPx={authorModalTopPx}
            hasOpenChildModal={
              Boolean(selectedTweetId) ||
              activeDrawer !== null ||
              settingsModalOpen ||
              exportImportModalOpen ||
              tutorialOpen ||
              helpModalOpen
            }
            onSelectTweet={handleSelectTweet}
            onSelectMedia={handleSelectMedia}
            onToggleSelect={toggleSelectTweet}
            onToggleReviewed={handleToggleCardReviewed}
            onToggleVault={handleToggleVaultCard}
            onSendComiket={(item) => void handleSendSingleToComiket(item)}
            onDownloadTweet={handleDownloadTweetCard}
            onSetStatus={handleSetCardStatus}
            onFilterAuthorInBookmarks={handleFilterAuthorInBookmarks}
            onResetFilters={resetFilters}
          />
        ) : isNotesView ? (
          <NotesView
            items={items}
            hasAnyScopedBookmarks={scopedTotalCount > 0}
            totalScopedNoteCount={scopedNoteCount}
            showAccountBadge={
              accountScope.mode === 'all' || accounts.length > 1
            }
            accountMap={accountMap}
            folderMap={folderMap}
            tagMap={tagMap}
            onSelectTweet={handleSelectTweet}
            onSelectMedia={handleSelectMedia}
            onRecordUndo={pushUndoSnapshots}
            onNotify={handleNotify}
            onResetFilters={resetFilters}
            onBackToBookmarks={() => setActiveTab('bookmarks')}
          />
        ) : items.length === 0 ? (
          <EmptyState
            hasAnyBookmarks={accountBookmarks.length > 0}
            onSyncFromX={handleSyncFromX}
            onResetFilters={resetFilters}
            onOpenTutorial={handleOpenTutorial}
          />
        ) : (
          <MasonryGrid
            groups={monthGroups}
            layoutMode={layoutMode}
            imageGalleryMode={imageGalleryMode}
            showMonthHeaders={settings.showMonthHeaders}
            columnWidth={settings.columnWidth}
            columnCountSetting={settings.columnCount}
            showAccountCountBadge={accountScope.mode === 'all'}
            showCardSelectCheckboxOnHover={
              settings.showCardSelectCheckboxOnHover
            }
            cardBadgeDisplayMode={settings.cardBadgeDisplayMode}
            cardAlwaysShowMeta={settings.cardAlwaysShowMeta}
            cardHoverActions={settings.cardHoverActions}
            cardHoverVideoSound={settings.cardHoverVideoSound}
            cardAlwaysShowVaultBadge={settings.cardAlwaysShowVaultBadge}
            folderMap={folderMap}
            tagMap={tagMap}
            selectedTweetIds={selectedTweetIds}
            vaultBusyIds={vaultBusyIds}
            comiketEnabled={comiketEnabled}
            showComiketSentBadge={settings.comiketIntegration.showSentBadgeOnCard}
            comiketBusyIds={comiketBusyIds}
            hasMore={hasMoreItems}
            remainingCount={remainingCount}
            onLoadMore={handleLoadMore}
            onSelectTweet={handleSelectTweet}
            onSelectMedia={handleSelectMedia}
            onToggleSelect={toggleSelectTweet}
            onToggleReviewed={handleToggleCardReviewed}
            onToggleVault={handleToggleVaultCard}
            onSendComiket={(item) => void handleSendSingleToComiket(item)}
            onDownloadTweet={handleDownloadTweetCard}
            onSetStatus={handleSetCardStatus}
          />
        )}
      </main>

      <FolderTagDrawer
        accounts={accounts}
        resolvedAccountId={resolvedAccountId}
        accountBookmarks={accountBookmarks}
        folders={folders}
        tags={tags}
        smartFolders={smartFolders}
        folderCounts={folderCounts}
        tagCounts={tagCounts}
        smartFolderCounts={smartFolderCounts}
        settings={settings}
        onSettingsChange={setSettings}
        onNotify={handleNotify}
      />

      {(xUnbookmarkPrompt ||
        (bulkProgressText && selectedItems.length === 0)) && (
        <div
          className={`pointer-events-none fixed right-6 z-[85] flex flex-col items-end gap-2 ${
            selectedItems.length > 0 ? 'bottom-24' : 'bottom-6'
          }`}
        >
          {xUnbookmarkPrompt && (
            <div className="pointer-events-auto flex flex-wrap items-center gap-2.5 rounded-xl border border-[#26262C] bg-[#141418]/95 px-3.5 py-2.5 text-xs text-[#F4F4F6] shadow-2xl backdrop-blur-md">
              <span className="text-[#8E8E98]">
                X 本体のブックマークも解除しますか？
                <span className="ml-1 font-semibold text-[#F4F4F6] tabular-nums">
                  ({xUnbookmarkPrompt.tweetIds.length}件)
                </span>
              </span>
              <button
                type="button"
                disabled={xUnbookmarkPrompt.busy}
                onClick={() => {
                  const current = xUnbookmarkPrompt;
                  if (!current || current.busy) return;
                  setXUnbookmarkPrompt({ ...current, busy: true });
                  void executeUnbookmarkOnX(
                    current.tweetIds,
                    current.expectedAccountId,
                  ).finally(() => {
                    setXUnbookmarkPrompt(null);
                  });
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-500/50 bg-rose-500/15 px-2.5 py-1 text-[11px] font-semibold text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-50"
              >
                {xUnbookmarkPrompt.busy
                  ? '解除中...'
                  : 'Xのブックマークも解除する'}
              </button>
              <button
                type="button"
                aria-label="X本体ブックマーク解除の通知を閉じる"
                disabled={xUnbookmarkPrompt.busy}
                onClick={() => setXUnbookmarkPrompt(null)}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[#8E8E98] transition hover:bg-[#1A1A20] hover:text-[#F4F4F6] disabled:opacity-40"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {bulkProgressText && selectedItems.length === 0 && (
            <div className="pointer-events-auto flex items-center gap-2.5 rounded-xl border border-[#3B82F6]/40 bg-[#141418]/95 px-4 py-2.5 text-xs font-medium text-[#93C5FD] shadow-2xl backdrop-blur-md">
              <span>{bulkProgressText}</span>
              {(isZipping || comiketBatchBusy) && (
                <button
                  type="button"
                  onClick={isZipping ? handleCancelZip : handleCancelComiketSend}
                  className="rounded-md border border-rose-500/50 bg-rose-500/15 px-2 py-0.5 text-[11px] font-semibold text-rose-300 transition hover:bg-rose-500/25"
                >
                  中止
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {toast && (
        <div className="fixed top-16 right-6 z-[85] flex items-center gap-3 rounded-xl border border-[#26262C] bg-[#141418]/95 px-4 py-2.5 text-xs font-medium text-[#F4F4F6] shadow-2xl backdrop-blur-md">
          <span>{toast.message}</span>
          {toast.onUndo && (
            <button
              type="button"
              onClick={() => {
                const undo = toast.onUndo;
                setToast(null);
                if (undo) void undo();
              }}
              className="rounded-md bg-[#3B82F6]/20 px-2 py-0.5 font-semibold text-[#93C5FD] hover:bg-[#3B82F6]/30"
            >
              {toast.undoLabel}
            </button>
          )}
        </div>
      )}

      <BulkActionBar
        selectedCount={selectedItems.length}
        visibleCount={items.length}
        selectedMediaTweetCount={selectedMediaTweets.length}
        allSelectedReviewed={allSelectedReviewed}
        isNonActiveView={viewStatusMode !== 'normal'}
        isTrashView={viewStatusMode === 'trashed'}
        availableFolders={bulkAvailableFolders}
        availableTags={bulkAvailableTags}
        tagSortMode={settings.tagSortMode}
        onChangeTagSortMode={handleTagSortModeChange}
        assignedFolderIds={commonSelectedFolderIds}
        assignedTagIds={commonSelectedTagIds}
        recommendedFolders={bulkRecommendations.recommendedFolders}
        recommendedTags={bulkRecommendations.recommendedTags}
        progressText={bulkProgressText}
        isBusy={bulkBusy}
        isZipping={isZipping}
        comiketBusy={comiketBatchBusy}
        comiketEnabled={comiketEnabled}
        selectedComiketSentCount={
          selectedItems.filter((item) =>
            item.bookmarks.some((b) => Boolean(b.externalExports?.comiket)),
          ).length
        }
        onSelectAll={() => selectAllTweets(items.map((i) => i.tweet.id))}
        onClearSelection={handleClearSelectionWithBlur}
        onBulkVaultSave={() => void handleBulkVaultSave()}
        onBulkSendComiket={() => void handleSendBatchToComiket(selectedItems)}
        onBulkClearComiketFlag={() => void handleClearComiketFlags(selectedItems)}
        onBulkZipDownload={() => void handleZipTweets(selectedMediaTweets)}
        onBulkExport={handleBulkExportSelected}
        onBulkAssignFolder={(fid) => void handleBulkAssignFolder(fid)}
        onBulkRemoveFolder={(fid) => void handleBulkRemoveFolder(fid)}
        onBulkCreateAndAssignFolder={(name, color) =>
          void handleBulkCreateAndAssignFolder(name, color)
        }
        onBulkAssignTag={(tid) => void handleBulkAssignTag(tid)}
        onBulkRemoveTag={(tid) => void handleBulkRemoveTag(tid)}
        onBulkCreateAndAssignTag={(name, color) =>
          void handleBulkCreateAndAssignTag(name, color)
        }
        onBulkSetReviewed={(rev) => void handleBulkSetReviewed(rev)}
        onBulkSetStatus={(st) => void handleBulkSetStatus(st)}
        onRequestBulkDeleteLocal={handleRequestBulkDeleteLocal}
      />

      <DetailModal
        item={selectedItem}
        initialMediaIndex={detailInitialMediaIndex}
        initialLightboxOpen={detailOpenLightbox}
        lightboxShowThumbnails={settings.lightboxShowThumbnails}
        accounts={accounts}
        folders={folders}
        tags={tags}
        folderSortMode={settings.folderSortMode}
        tagSortMode={settings.tagSortMode}
        onTagSortModeChange={handleTagSortModeChange}
        defaultOrgCreationScope={settings.defaultOrgCreationScope}
        reviewedScope={settings.reviewedScope}
        aiSuggestSettings={settings.aiSuggest}
        localEmbeddingEnabled={settings.localEmbedding.enabled}
        allBookmarksForTweet={
          selectedItem
            ? accountBookmarks.filter((b) => b.tweetId === selectedItem.tweet.id)
            : undefined
        }
        allAccountBookmarks={accountBookmarks}
        tweetsById={tweetsById}
        folderCounts={folderCounts}
        tagCounts={tagCounts}
        tweetVaultMetas={selectedTweetVaultMetas}
        isVaultBusy={
          selectedItem ? vaultBusyIds.has(selectedItem.tweet.id) : false
        }
        comiketEnabled={comiketEnabled}
        isComiketBusy={
          selectedItem ? comiketBusyIds.has(selectedItem.tweet.id) : false
        }
        onToggleVault={handleToggleVaultCard}
        onSendComiket={(item) => void handleSendSingleToComiket(item)}
        onClearComiketFlag={(item) => void handleClearComiketFlags([item])}
        onDownloadMedia={handleDetailDownloadMedia}
        onSetStatus={handleSetSingleBookmarkStatus}
        onRequestDeleteLocal={handleRequestDeleteSingleLocal}
        onRecordUndo={pushUndoSnapshots}
        onNotify={handleNotify}
        onClose={handleCloseDetailModal}
      />

      <SettingsModal
        open={settingsModalOpen}
        settings={settings}
        accounts={accounts}
        folders={folders}
        tags={tags}
        resolvedAccountId={resolvedAccountId}
        hiddenCount={hiddenCount}
        trashedCount={trashedCount}
        onSettingsChange={setSettings}
        onComiketHealthChange={setComiketHealth}
        onOpenBackupModal={() => {
          setSettingsModalOpen(false);
          openExportImportModal({ tab: 'backup' });
        }}
        onEmptyTrash={handleRequestEmptyTrash}
        onOpenTutorial={handleOpenTutorial}
        onOpenHelp={() => setHelpModalOpen(true)}
        onNotify={handleNotify}
        onClose={() => setSettingsModalOpen(false)}
      />

      <ExportImportModal
        open={exportImportModalOpen}
        initialTab={exportImportInitialTab}
        defaultScope={exportImportDefaultScope}
        accounts={accounts}
        tweets={tweets}
        accountBookmarks={accountBookmarks}
        folders={folders}
        tags={tags}
        smartFolders={smartFolders}
        resolvedAccountId={resolvedAccountId}
        lastActiveAccountId={lastActiveAccountId}
        filteredItems={items}
        selectedItems={selectedItems}
        thumbnailCount={thumbnailCount}
        vaultMetaCount={mediaVaultMeta.length}
        comiketEnabled={comiketEnabled}
        comiketTargetEvent={
          settings.comiketIntegration.defaultTargetEvent ||
          comiketHealth?.activeEvent ||
          ''
        }
        onSettingsRestored={() => void getAppSettings().then(setSettings)}
        onNotify={handleNotify}
        onClose={closeExportImportModal}
      />

      <ConfirmDialog
        open={deleteDialogTargets !== null}
        title={
          deleteDialogMode === 'empty_trash'
            ? `ゴミ箱の ${
                deleteDialogTargets
                  ? new Set(deleteDialogTargets.map((t) => t.tweetId)).size
                  : 0
              } 件をすべて完全に削除しますか？`
            : deleteDialogTargets && deleteDialogTargets.length > 1
              ? `選択中の ${new Set(deleteDialogTargets.map((t) => t.tweetId)).size} 件を完全に削除しますか？`
              : 'このブックマークを完全に削除しますか？'
        }
        description={
          'MarkVault X 内のブックマーク情報および同期データが完全に削除されます。\n（X 本体のブックマークは維持されるため、X を再同期すると再び取り込まれます）'
        }
        confirmLabel={
          deleteDialogMode === 'empty_trash'
            ? 'すべて完全に削除'
            : '完全に削除する'
        }
        checkboxLabel="他アカウントで使用されていない Vault 保存メディア・キャッシュも削除する"
        checkboxChecked={deleteOrphanVaultMedia}
        onCheckboxChange={setDeleteOrphanVaultMedia}
        onConfirm={() => void handleConfirmDeleteBookmarks()}
        onCancel={() => setDeleteDialogTargets(null)}
      />

      <ConfirmDialog
        open={vaultDeleteTarget !== null}
        title={
          vaultDeleteTarget
            ? `Vault 保存メディア（${vaultDeleteTarget.vaultMediaCount}件）を削除しますか？`
            : 'Vault 保存メディアを削除しますか？'
        }
        description={
          'ローカルの Media Vault から原本メディアを削除します。\n\n元のポストやアカウントが削除・凍結されている場合、削除すると二度と再取得できません。削除前に「Xで開く」等で元ポストが残っているか確認することをおすすめします。'
        }
        confirmLabel="Vault から削除する"
        cancelLabel="キャンセル"
        danger={true}
        onConfirm={() => void handleConfirmRemoveVault()}
        onCancel={() => setVaultDeleteTarget(null)}
      />

      <TutorialOverlay
        open={tutorialOpen}
        onClose={handleCloseTutorial}
        onStepChange={handleTutorialStepChange}
        onOpenSettings={() => setSettingsModalOpen(true)}
      />

      <HelpModal
        open={helpModalOpen}
        onClose={() => setHelpModalOpen(false)}
        onOpenTutorial={handleOpenTutorial}
      />
    </div>
  );
}
export default App;
