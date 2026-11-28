import { create } from 'zustand';
import type {
  AccountScope,
  ComiketSyncFilter,
  ExportScope,
  LayoutMode,
  MediaFilter,
  NavTab,
  ReviewedFilter,
  SmartFolder,
  SmartFolderMediaType,
  SortBy,
  SortOrder,
} from '../../types';

export type ViewStatusMode = 'normal' | 'archived' | 'hidden' | 'trashed';
export type DrawerTab = 'folders' | 'tags' | 'smart';
export type SwipeMode = 'folder' | 'tag';
export type ExportImportTab = 'export' | 'import' | 'backup';
export type SwipeQueueSource =
  | 'inbox'
  | 'unfoldered'
  | 'untagged'
  | 'unclassified'
  | 'reviewed'
  | 'filtered';

interface DashboardState {
  accountScope: AccountScope;
  layoutMode: LayoutMode;
  activeTab: NavTab;
  searchQuery: string;
  mediaFilter: MediaFilter;
  smartMediaTypes: SmartFolderMediaType[];
  vaultOnly: boolean;
  reviewedFilter: ReviewedFilter;
  selectedFolderIds: string[];
  selectedTagIds: string[];
  dateFrom: number | null;
  dateTo: number | null;
  comiketSyncState: ComiketSyncFilter;
  activeSmartFolderId: string | null;
  viewStatusMode: ViewStatusMode;
  includeArchived: boolean;
  /** セッション限定（メモリのみ保持、リロード・タブ閉鎖で必ず自動OFF） */
  showHiddenInSession: boolean;
  sortBy: SortBy;
  sortOrder: SortOrder;
  selectedTweetId: string | null;
  detailInitialMediaIndex: number;
  detailOpenLightbox: boolean;
  selectedTweetIds: string[];
  activeDrawer: DrawerTab | null;
  settingsModalOpen: boolean;
  exportImportModalOpen: boolean;
  exportImportInitialTab: ExportImportTab;
  exportImportDefaultScope: ExportScope;

  // スワイプ仕分けセッション状態（タブ移動しても保持、「最初から」でリセット）
  swipeMode: SwipeMode;
  swipeQueueSource: SwipeQueueSource;
  swipeShuffled: boolean;
  swipeSkippedTweetIds: string[];
  swipeQueueKey: string | null;
  swipeQueueIds: string[];
  swipeCursor: number;

  setAccountScope: (scope: AccountScope) => void;
  setLayoutMode: (mode: LayoutMode) => void;
  setActiveTab: (tab: NavTab) => void;
  setSearchQuery: (query: string) => void;
  setMediaFilter: (filter: MediaFilter) => void;
  setSmartMediaTypes: (types: SmartFolderMediaType[]) => void;
  setVaultOnly: (vaultOnly: boolean) => void;
  setReviewedFilter: (reviewedFilter: ReviewedFilter) => void;
  toggleFolderFilter: (folderId: string) => void;
  selectFolderFilter: (folderId: string) => void;
  clearFolderFilters: () => void;
  toggleTagFilter: (tagId: string) => void;
  clearTagFilters: () => void;
  setDateFrom: (dateFrom: number | null) => void;
  setDateTo: (dateTo: number | null) => void;
  setComiketSyncState: (state: ComiketSyncFilter) => void;
  applySmartFolder: (smartFolder: SmartFolder) => void;
  clearSmartFolder: () => void;
  setViewStatusMode: (mode: ViewStatusMode) => void;
  setIncludeArchived: (includeArchived: boolean) => void;
  setShowHiddenInSession: (show: boolean) => void;
  setSortBy: (sortBy: SortBy) => void;
  setSortOrder: (sortOrder: SortOrder) => void;
  toggleSortOrder: () => void;
  setSelectedTweetId: (tweetId: string | null) => void;
  openDetailModal: (
    tweetId: string,
    opts?: { mediaIndex?: number; openLightbox?: boolean },
  ) => void;
  closeDetailModal: () => void;
  toggleSelectTweet: (tweetId: string) => void;
  selectAllTweets: (tweetIds: string[]) => void;
  clearSelection: () => void;
  setActiveDrawer: (drawer: DrawerTab | null) => void;
  toggleDrawer: (drawer: DrawerTab) => void;
  setSettingsModalOpen: (open: boolean) => void;
  openExportImportModal: (opts?: {
    tab?: ExportImportTab;
    scope?: ExportScope;
  }) => void;
  closeExportImportModal: () => void;

  setSwipeMode: (mode: SwipeMode) => void;
  setSwipeQueueSource: (source: SwipeQueueSource) => void;
  setSwipeShuffled: (shuffled: boolean) => void;
  addSwipeSkippedTweetId: (tweetId: string) => void;
  removeSwipeSkippedTweetId: (tweetId: string) => void;
  clearSwipeSkipped: () => void;
  setSwipeQueueState: (
    queueKey: string,
    queueIds: string[],
    cursor?: number,
  ) => void;
  setSwipeCursor: (cursor: number) => void;
  resetSwipeQueue: () => void;

  resetFilters: () => void;
}

export const useDashboardStore = create<DashboardState>((set) => ({
  accountScope: { mode: 'current' },
  layoutMode: 'masonry',
  activeTab: 'bookmarks',
  searchQuery: '',
  mediaFilter: 'all',
  smartMediaTypes: [],
  vaultOnly: false,
  reviewedFilter: 'all',
  selectedFolderIds: [],
  selectedTagIds: [],
  dateFrom: null,
  dateTo: null,
  comiketSyncState: 'all',
  activeSmartFolderId: null,
  viewStatusMode: 'normal',
  includeArchived: false,
  showHiddenInSession: false,
  sortBy: 'bookmarkedAt',
  sortOrder: 'desc',
  selectedTweetId: null,
  detailInitialMediaIndex: 0,
  detailOpenLightbox: false,
  selectedTweetIds: [],
  activeDrawer: null,
  settingsModalOpen: false,
  exportImportModalOpen: false,
  exportImportInitialTab: 'export',
  exportImportDefaultScope: 'filtered',

  swipeMode: 'folder',
  swipeQueueSource: 'inbox',
  swipeShuffled: false,
  swipeSkippedTweetIds: [],
  swipeQueueKey: null,
  swipeQueueIds: [],
  swipeCursor: 0,

  setAccountScope: (accountScope) =>
    set({
      accountScope,
      selectedFolderIds: [],
      selectedTagIds: [],
      activeSmartFolderId: null,
    }),
  setLayoutMode: (layoutMode) => set({ layoutMode }),
  setActiveTab: (activeTab) => set({ activeTab }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setMediaFilter: (mediaFilter) =>
    set({ mediaFilter, smartMediaTypes: [] }),
  setSmartMediaTypes: (smartMediaTypes) => set({ smartMediaTypes }),
  setVaultOnly: (vaultOnly) => set({ vaultOnly }),
  setReviewedFilter: (reviewedFilter) => set({ reviewedFilter }),
  toggleFolderFilter: (folderId) =>
    set((state) => ({
      selectedFolderIds: state.selectedFolderIds.includes(folderId)
        ? state.selectedFolderIds.filter((id) => id !== folderId)
        : [...state.selectedFolderIds, folderId],
    })),
  selectFolderFilter: (folderId) =>
    set((state) => ({
      selectedFolderIds:
        state.selectedFolderIds.length === 1 &&
        state.selectedFolderIds[0] === folderId
          ? []
          : [folderId],
    })),
  clearFolderFilters: () => set({ selectedFolderIds: [] }),
  toggleTagFilter: (tagId) =>
    set((state) => ({
      selectedTagIds: state.selectedTagIds.includes(tagId)
        ? state.selectedTagIds.filter((id) => id !== tagId)
        : [...state.selectedTagIds, tagId],
    })),
  clearTagFilters: () => set({ selectedTagIds: [] }),
  setDateFrom: (dateFrom) => set({ dateFrom }),
  setDateTo: (dateTo) => set({ dateTo }),
  setComiketSyncState: (comiketSyncState) => set({ comiketSyncState }),
  applySmartFolder: (smartFolder) => {
    const types = smartFolder.filters.mediaTypes ?? [];
    let mediaFilter: MediaFilter = 'all';
    let smartMediaTypes: SmartFolderMediaType[] = [];
    if (
      types.length === 1 &&
      (types[0] === 'photo' ||
        types[0] === 'video' ||
        types[0] === 'quote' ||
        types[0] === 'link')
    ) {
      mediaFilter = types[0];
    } else if (types.length > 0) {
      smartMediaTypes = [...types];
    }

    set({
      activeSmartFolderId: smartFolder.id,
      activeTab: 'bookmarks',
      viewStatusMode: 'normal',
      searchQuery: smartFolder.query ?? '',
      mediaFilter,
      smartMediaTypes,
      selectedFolderIds: [...(smartFolder.filters.folderIds ?? [])],
      selectedTagIds: [...(smartFolder.filters.tagIds ?? [])],
      dateFrom: smartFolder.filters.dateFrom ?? null,
      dateTo: smartFolder.filters.dateTo ?? null,
      reviewedFilter: smartFolder.filters.unreviewedOnly ? 'unreviewed' : 'all',
      vaultOnly: Boolean(smartFolder.filters.vaultOnly),
      comiketSyncState: smartFolder.filters.comiketSyncState ?? 'all',
    });
  },
  clearSmartFolder: () =>
    set({
      searchQuery: '',
      mediaFilter: 'all',
      smartMediaTypes: [],
      vaultOnly: false,
      reviewedFilter: 'all',
      selectedFolderIds: [],
      selectedTagIds: [],
      dateFrom: null,
      dateTo: null,
      comiketSyncState: 'all',
      activeSmartFolderId: null,
      includeArchived: false,
      viewStatusMode: 'normal',
    }),
  setViewStatusMode: (viewStatusMode) => set({ viewStatusMode }),
  setIncludeArchived: (includeArchived) => set({ includeArchived }),
  setShowHiddenInSession: (showHiddenInSession) => set({ showHiddenInSession }),
  setSortBy: (sortBy) => set({ sortBy }),
  setSortOrder: (sortOrder) => set({ sortOrder }),
  toggleSortOrder: () =>
    set((state) => ({
      sortOrder: state.sortOrder === 'desc' ? 'asc' : 'desc',
    })),
  setSelectedTweetId: (selectedTweetId) =>
    set({
      selectedTweetId,
      detailInitialMediaIndex: 0,
      detailOpenLightbox: false,
    }),
  openDetailModal: (tweetId, opts) =>
    set({
      selectedTweetId: tweetId,
      detailInitialMediaIndex: opts?.mediaIndex ?? 0,
      detailOpenLightbox: Boolean(opts?.openLightbox),
    }),
  closeDetailModal: () =>
    set({
      selectedTweetId: null,
      detailInitialMediaIndex: 0,
      detailOpenLightbox: false,
    }),
  toggleSelectTweet: (tweetId) =>
    set((state) => {
      const exists = state.selectedTweetIds.includes(tweetId);
      return {
        selectedTweetIds: exists
          ? state.selectedTweetIds.filter((id) => id !== tweetId)
          : [...state.selectedTweetIds, tweetId],
      };
    }),
  selectAllTweets: (tweetIds) =>
    set({ selectedTweetIds: Array.from(new Set(tweetIds)) }),
  clearSelection: () => set({ selectedTweetIds: [] }),
  setActiveDrawer: (activeDrawer) => set({ activeDrawer }),
  toggleDrawer: (drawer) =>
    set((state) => ({
      activeDrawer: state.activeDrawer === drawer ? null : drawer,
    })),
  setSettingsModalOpen: (settingsModalOpen) => set({ settingsModalOpen }),
  openExportImportModal: (opts) =>
    set({
      exportImportModalOpen: true,
      exportImportInitialTab: opts?.tab ?? 'export',
      exportImportDefaultScope: opts?.scope ?? 'filtered',
    }),
  closeExportImportModal: () => set({ exportImportModalOpen: false }),

  setSwipeMode: (swipeMode) => set({ swipeMode }),
  setSwipeQueueSource: (swipeQueueSource) => set({ swipeQueueSource }),
  setSwipeShuffled: (swipeShuffled) => set({ swipeShuffled }),
  addSwipeSkippedTweetId: (tweetId) =>
    set((state) => ({
      swipeSkippedTweetIds: state.swipeSkippedTweetIds.includes(tweetId)
        ? state.swipeSkippedTweetIds
        : [...state.swipeSkippedTweetIds, tweetId],
    })),
  removeSwipeSkippedTweetId: (tweetId) =>
    set((state) => ({
      swipeSkippedTweetIds: state.swipeSkippedTweetIds.filter(
        (id) => id !== tweetId,
      ),
    })),
  clearSwipeSkipped: () => set({ swipeSkippedTweetIds: [] }),
  setSwipeQueueState: (swipeQueueKey, swipeQueueIds, swipeCursor = 0) =>
    set({ swipeQueueKey, swipeQueueIds, swipeCursor }),
  setSwipeCursor: (swipeCursor) => set({ swipeCursor }),
  resetSwipeQueue: () =>
    set({ swipeQueueKey: null, swipeQueueIds: [], swipeCursor: 0 }),

  resetFilters: () =>
    set({
      searchQuery: '',
      mediaFilter: 'all',
      smartMediaTypes: [],
      vaultOnly: false,
      reviewedFilter: 'all',
      selectedFolderIds: [],
      selectedTagIds: [],
      dateFrom: null,
      dateTo: null,
      comiketSyncState: 'all',
      activeSmartFolderId: null,
      includeArchived: false,
      viewStatusMode: 'normal',
    }),
}));
