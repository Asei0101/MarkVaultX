import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Folder as FolderIcon,
  Link2,
  Lock,
  Pencil,
  Plus,
  Tag as TagIcon,
  Ticket,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import {
  applyTagAutoFoldersToExistingBookmarks,
  canLinkTagToFolder,
  countUnappliedTagAutoFolderBookmarks,
  createFolder,
  createSmartFolder,
  createTag,
  deleteFolder,
  deleteSmartFolder,
  deleteTag,
  isSharedAccount,
  matchesAccountScope,
  PRESET_COLORS,
  pruneIncompatibleTagFolderLinks,
  reorderFolders,
  reorderTags,
  toggleTagAutoFolderLink,
  updateFolder,
  updateSmartFolder,
  updateTag,
} from '../../db/organization';
import { saveAppSettings } from '../../db/settings';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock';
import {
  hasAnyOpenPopover,
  isTopmostExternalModal,
} from '../utils/modalStack';
import { useDashboardStore, type DrawerTab } from '../store/useDashboardStore';
import {
  computeFolderTagCooccurrence,
  computeTagFolderCooccurrence,
  groupTagsByFolder,
  sortByCooccurrence,
  sortFolders,
  sortTags,
  TAG_SORT_OPTIONS,
} from '../utils/orgSort';
import { matchesOrgQuery } from '../utils/orgSearch';
import { ColorWheelPicker } from './ColorWheelPicker';
import { ConfirmDialog } from './ConfirmDialog';
import { OrgSearchInput } from './OrgSearchInput';
import {
  SHARED_ACCOUNT_ID,
  type Account,
  type AccountBookmark,
  type AppSettings,
  type ComiketSyncFilter,
  type Folder,
  type OrgSortMode,
  type SmartFolder,
  type SmartFolderMediaType,
  type Tag,
  type TagSortMode,
} from '../../types';

interface FolderTagDrawerProps {
  accounts: Account[];
  resolvedAccountId: string | null;
  accountBookmarks: AccountBookmark[];
  folders: Folder[];
  tags: Tag[];
  smartFolders: SmartFolder[];
  folderCounts: Record<string, number>;
  tagCounts: Record<string, number>;
  smartFolderCounts: Record<string, number>;
  settings: AppSettings;
  onSettingsChange: (next: AppSettings) => void;
  onNotify: (msg: string) => void;
}

type FolderIconSize = 'lg' | 'md' | 'sm';

const SMART_MEDIA_OPTIONS: Array<{
  id: SmartFolderMediaType;
  label: string;
}> = [
  { id: 'photo', label: '画像' },
  { id: 'video', label: '動画' },
  { id: 'animated_gif', label: 'GIF' },
  { id: 'quote', label: '引用' },
  { id: 'link', label: 'リンク' },
];

function tsToDateInput(ts?: number | null): string {
  if (!ts) return '';
  const d = new Date(ts);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function dateInputToTs(
  val: string,
  bound: 'start' | 'end',
): number | undefined {
  if (!val) return undefined;
  const match = val.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return undefined;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  return bound === 'start'
    ? Date.UTC(y, m - 1, d, 0, 0, 0, 0)
    : Date.UTC(y, m - 1, d, 23, 59, 59, 999);
}

interface SmartFolderDraft {
  id: string | null;
  name: string;
  query: string;
  mediaTypes: SmartFolderMediaType[];
  folderIds: string[];
  tagIds: string[];
  dateFrom: string;
  dateTo: string;
  unreviewedOnly: boolean;
  vaultOnly: boolean;
  comiketSyncState: ComiketSyncFilter;
}

function createEmptySmartDraft(): SmartFolderDraft {
  return {
    id: null,
    name: '',
    query: '',
    mediaTypes: [],
    folderIds: [],
    tagIds: [],
    dateFrom: '',
    dateTo: '',
    unreviewedOnly: false,
    vaultOnly: false,
    comiketSyncState: 'all',
  };
}

const LONG_PRESS_MS = 420;
const MOVE_TOLERANCE_PX = 8;

export function FolderTagDrawer({
  accounts,
  resolvedAccountId,
  accountBookmarks,
  folders,
  tags,
  smartFolders,
  folderCounts,
  tagCounts,
  smartFolderCounts,
  settings,
  onSettingsChange,
  onNotify,
}: FolderTagDrawerProps) {
  const {
    activeDrawer,
    setActiveDrawer,
    selectedFolderIds,
    selectFolderFilter,
    clearFolderFilters,
    selectedTagIds,
    toggleTagFilter,
    clearTagFilters,
    searchQuery,
    mediaFilter,
    smartMediaTypes,
    vaultOnly,
    reviewedFilter,
    dateFrom,
    dateTo,
    comiketSyncState,
    activeSmartFolderId,
    applySmartFolder,
    clearSmartFolder,
    setActiveTab,
    setViewStatusMode,
  } = useDashboardStore();

  useBodyScrollLock(activeDrawer !== null);

  const currentTab: DrawerTab = activeDrawer ?? 'folders';
  const [manageAccountId, setManageAccountId] = useState<string>(
    resolvedAccountId ?? accounts[0]?.id ?? '',
  );

  useEffect(() => {
    if (resolvedAccountId) {
      setManageAccountId(resolvedAccountId);
    } else if (!manageAccountId && accounts[0]?.id) {
      setManageAccountId(accounts[0].id);
    }
  }, [resolvedAccountId, accounts, manageAccountId]);

  const targetAccountId = resolvedAccountId ?? manageAccountId;

  const folderSortMode = settings.folderSortMode;
  const tagSortMode = settings.tagSortMode;
  const comiketEnabled = settings.comiketIntegration.enabled;
  const [folderIconSize, setFolderIconSize] = useState<FolderIconSize>('lg');

  const updateFolderSortSetting = (nextSort: OrgSortMode) => {
    void saveAppSettings({ folderSortMode: nextSort }).then(onSettingsChange);
  };
  const updateTagSortSetting = (nextSort: TagSortMode) => {
    void saveAppSettings({ tagSortMode: nextSort }).then(onSettingsChange);
  };

  // 新規フォルダフォーム
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderColor, setNewFolderColor] = useState<string>(PRESET_COLORS[0]);
  const [newFolderAutoVault, setNewFolderAutoVault] = useState(false);
  const [newFolderAutoComiket, setNewFolderAutoComiket] = useState(false);
  const [newFolderAccountId, setNewFolderAccountId] =
    useState<string>(SHARED_ACCOUNT_ID);

  // 新規タグフォーム
  const [newTagName, setNewTagName] = useState('');
  const [newTagColor, setNewTagColor] = useState<string>(PRESET_COLORS[1]);
  const [newTagAccountId, setNewTagAccountId] =
    useState<string>(SHARED_ACCOUNT_ID);
  const [newTagAutoFolderIds, setNewTagAutoFolderIds] = useState<string[]>([]);

  // ドラッグ並び替え中のID
  const [draggedId, setDraggedId] = useState<string | null>(null);

  // モーダル編集（即時自動保存）
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [editFolderName, setEditFolderName] = useState('');
  const [folderKeywordInput, setFolderKeywordInput] = useState('');
  const [folderModalTagSearch, setFolderModalTagSearch] = useState('');
  const [folderUnappliedCount, setFolderUnappliedCount] = useState(0);

  const [editingTagId, setEditingTagId] = useState<string | null>(null);
  const [editTagName, setEditTagName] = useState('');
  const [tagKeywordInput, setTagKeywordInput] = useState('');
  const [tagModalFolderSearch, setTagModalFolderSearch] = useState('');
  const [tagUnappliedCount, setTagUnappliedCount] = useState(0);
  const [applyingLink, setApplyingLink] = useState(false);

  // スマートフォルダフォーム
  const [quickSmartName, setQuickSmartName] = useState('');
  const [smartDraft, setSmartDraft] = useState<SmartFolderDraft | null>(null);

  // 削除確認ダイアログ
  const [pendingDelete, setPendingDelete] = useState<
    | { kind: 'folder'; folder: Folder }
    | { kind: 'tag'; tag: Tag }
    | { kind: 'smart'; smartFolder: SmartFolder }
    | null
  >(null);

  // 長押し検知用 ref・編集オートセーブ用 ref
  const longPressTimerRef = useRef<number | null>(null);
  const pointerOriginRef = useRef<{ x: number; y: number } | null>(null);
  const longPressTriggeredRef = useRef(false);
  const editFolderInputRef = useRef<HTMLInputElement | null>(null);
  const editTagInputRef = useRef<HTMLInputElement | null>(null);
  const smartNameInputRef = useRef<HTMLInputElement | null>(null);
  const drawerDialogRef = useRef<HTMLDivElement | null>(null);
  const folderEditDialogRef = useRef<HTMLDivElement | null>(null);
  const tagEditDialogRef = useRef<HTMLDivElement | null>(null);
  const smartEditDialogRef = useRef<HTMLFormElement | null>(null);
  const pendingFolderNameRef = useRef<{ id: string; name: string } | null>(
    null,
  );
  const pendingTagNameRef = useRef<{ id: string; name: string } | null>(null);
  const folderNameTimerRef = useRef<number | null>(null);
  const tagNameTimerRef = useRef<number | null>(null);
  const folderModalTagOrderRef = useRef<{
    key: string;
    orderMap: Map<string, number>;
  } | null>(null);
  const tagModalFolderOrderRef = useRef<{
    key: string;
    orderMap: Map<string, number>;
  } | null>(null);

  const editingFolder = useMemo(
    () =>
      editingFolderId
        ? folders.find((f) => f.id === editingFolderId) ?? null
        : null,
    [folders, editingFolderId],
  );
  const editingTag = useMemo(
    () =>
      editingTagId ? tags.find((t) => t.id === editingTagId) ?? null : null,
    [tags, editingTagId],
  );

  const folderModalTagCooccurrence = useMemo(
    () =>
      editingFolder
        ? computeFolderTagCooccurrence(
            editingFolder.id,
            accountBookmarks,
            resolvedAccountId,
          )
        : {},
    [editingFolder, accountBookmarks, resolvedAccountId],
  );

  const tagModalFolderCooccurrence = useMemo(
    () =>
      editingTag
        ? computeTagFolderCooccurrence(
            editingTag.id,
            accountBookmarks,
            resolvedAccountId,
          )
        : {},
    [editingTag, accountBookmarks, resolvedAccountId],
  );

  const flushFolderName = useCallback(async () => {
    if (folderNameTimerRef.current !== null) {
      window.clearTimeout(folderNameTimerRef.current);
      folderNameTimerRef.current = null;
    }
    const pending = pendingFolderNameRef.current;
    pendingFolderNameRef.current = null;
    if (!pending) return;
    const trimmed = pending.name.trim();
    if (!trimmed) return;
    const current = folders.find((f) => f.id === pending.id);
    if (current && current.name === trimmed) return;
    await updateFolder(pending.id, { name: trimmed });
  }, [folders]);

  const flushTagName = useCallback(async () => {
    if (tagNameTimerRef.current !== null) {
      window.clearTimeout(tagNameTimerRef.current);
      tagNameTimerRef.current = null;
    }
    const pending = pendingTagNameRef.current;
    pendingTagNameRef.current = null;
    if (!pending) return;
    const trimmed = pending.name.trim().replace(/^#+/, '').trim();
    if (!trimmed) return;
    const current = tags.find((t) => t.id === pending.id);
    if (current && current.name === trimmed) return;
    await updateTag(pending.id, { name: trimmed });
  }, [tags]);

  const closeFolderEditor = useCallback(() => {
    void flushFolderName();
    folderModalTagOrderRef.current = null;
    setEditingFolderId(null);
  }, [flushFolderName]);

  const closeTagEditor = useCallback(() => {
    void flushTagName();
    tagModalFolderOrderRef.current = null;
    setEditingTagId(null);
  }, [flushTagName]);

  useEffect(() => {
    if (!editingFolderId) {
      setEditFolderName('');
      setFolderKeywordInput('');
      setFolderModalTagSearch('');
      setFolderUnappliedCount(0);
      folderModalTagOrderRef.current = null;
      return;
    }
    const target = folders.find((f) => f.id === editingFolderId);
    if (target) {
      setEditFolderName(target.name);
      pendingFolderNameRef.current = { id: target.id, name: target.name };
    }
    setFolderKeywordInput('');
    setFolderModalTagSearch('');
    const frame = window.requestAnimationFrame(() => {
      editFolderInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingFolderId]);

  useEffect(() => {
    if (!editingTagId) {
      setEditTagName('');
      setTagKeywordInput('');
      setTagModalFolderSearch('');
      setTagUnappliedCount(0);
      tagModalFolderOrderRef.current = null;
      return;
    }
    const target = tags.find((t) => t.id === editingTagId);
    if (target) {
      setEditTagName(target.name);
      pendingTagNameRef.current = { id: target.id, name: target.name };
    }
    setTagKeywordInput('');
    setTagModalFolderSearch('');
    const frame = window.requestAnimationFrame(() => {
      editTagInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingTagId]);

  useEffect(() => {
    if (!editingFolderId) return;
    let cancelled = false;
    void countUnappliedTagAutoFolderBookmarks({
      folderId: editingFolderId,
    }).then((cnt) => {
      if (!cancelled) setFolderUnappliedCount(cnt);
    });
    return () => {
      cancelled = true;
    };
  }, [editingFolderId, folders, tags]);

  useEffect(() => {
    if (!editingTagId) return;
    let cancelled = false;
    void countUnappliedTagAutoFolderBookmarks({ tagId: editingTagId }).then(
      (cnt) => {
        if (!cancelled) setTagUnappliedCount(cnt);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [editingTagId, folders, tags]);

  useEffect(() => {
    if (!smartDraft) return;
    const frame = window.requestAnimationFrame(() => {
      smartNameInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [Boolean(smartDraft)]);

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    pointerOriginRef.current = null;
  };

  useEffect(() => {
    return () => {
      clearLongPress();
      if (folderNameTimerRef.current !== null) {
        window.clearTimeout(folderNameTimerRef.current);
      }
      if (tagNameTimerRef.current !== null) {
        window.clearTimeout(tagNameTimerRef.current);
      }
    };
  }, []);

  const isOpen = activeDrawer !== null;
  useEffect(() => {
    if (!isOpen) {
      void flushFolderName();
      void flushTagName();
      folderModalTagOrderRef.current = null;
      tagModalFolderOrderRef.current = null;
      setEditingFolderId(null);
      setEditingTagId(null);
      setSmartDraft(null);
      setNewFolderName('');
      setNewTagName('');
      setNewTagAutoFolderIds([]);
    }
  }, [isOpen, flushFolderName, flushTagName]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key !== 'Escape') return;
      if (hasAnyOpenPopover() || pendingDelete !== null) return;

      if (editingFolderId !== null) {
        if (isTopmostExternalModal(folderEditDialogRef.current)) {
          e.preventDefault();
          closeFolderEditor();
        }
        return;
      }
      if (editingTagId !== null) {
        if (isTopmostExternalModal(tagEditDialogRef.current)) {
          e.preventDefault();
          closeTagEditor();
        }
        return;
      }
      if (smartDraft !== null) {
        if (isTopmostExternalModal(smartEditDialogRef.current)) {
          e.preventDefault();
          setSmartDraft(null);
        }
        return;
      }
      if (isTopmostExternalModal(drawerDialogRef.current)) {
        e.preventDefault();
        setActiveDrawer(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isOpen,
    pendingDelete,
    editingFolderId,
    editingTagId,
    smartDraft,
    closeFolderEditor,
    closeTagEditor,
    setActiveDrawer,
  ]);

  const startLongPress = (
    e: React.PointerEvent<HTMLElement>,
    onLongPress: () => void,
  ) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button[data-action-btn="true"], input')) return;

    clearLongPress();
    longPressTriggeredRef.current = false;
    pointerOriginRef.current = { x: e.clientX, y: e.clientY };

    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      pointerOriginRef.current = null;
      longPressTriggeredRef.current = true;
      onLongPress();
    }, LONG_PRESS_MS);
  };

  const moveLongPress = (e: React.PointerEvent<HTMLElement>) => {
    const origin = pointerOriginRef.current;
    if (!origin || longPressTimerRef.current === null) return;
    if (
      Math.abs(e.clientX - origin.x) > MOVE_TOLERANCE_PX ||
      Math.abs(e.clientY - origin.y) > MOVE_TOLERANCE_PX
    ) {
      clearLongPress();
    }
  };

  const accountMap = useMemo(
    () => new Map(accounts.map((a) => [a.id, a])),
    [accounts],
  );

  const visibleFolders = useMemo(() => {
    const filtered = folders.filter((f) =>
      matchesAccountScope(f.accountId, resolvedAccountId),
    );
    return sortFolders(filtered, folderSortMode, folderCounts);
  }, [folders, resolvedAccountId, folderSortMode, folderCounts]);

  const visibleTags = useMemo(() => {
    const filtered = tags.filter((t) =>
      matchesAccountScope(t.accountId, resolvedAccountId),
    );
    return sortTags(filtered, tagSortMode, tagCounts, visibleFolders);
  }, [tags, resolvedAccountId, tagSortMode, tagCounts, visibleFolders]);

  const trimmedFolderQuery = newFolderName.trim();
  const normalizedFolderQuery = trimmedFolderQuery.toLowerCase();
  const exactFolderMatch = useMemo(
    () =>
      trimmedFolderQuery
        ? visibleFolders.find(
            (f) => f.name.toLowerCase() === normalizedFolderQuery,
          ) ?? null
        : null,
    [visibleFolders, trimmedFolderQuery, normalizedFolderQuery],
  );
  const displayedFolders = useMemo(
    () =>
      trimmedFolderQuery
        ? visibleFolders.filter((f) => matchesOrgQuery(f.name, trimmedFolderQuery))
        : visibleFolders,
    [visibleFolders, trimmedFolderQuery],
  );
  const canCreateFolder = Boolean(trimmedFolderQuery) && !exactFolderMatch;

  const trimmedTagQuery = newTagName.trim().replace(/^#+/, '').trim();
  const normalizedTagQuery = trimmedTagQuery.toLowerCase();
  const exactTagMatch = useMemo(
    () =>
      trimmedTagQuery
        ? visibleTags.find(
            (t) => t.name.toLowerCase() === normalizedTagQuery,
          ) ?? null
        : null,
    [visibleTags, trimmedTagQuery, normalizedTagQuery],
  );
  const displayedTags = useMemo(
    () =>
      trimmedTagQuery
        ? visibleTags.filter((t) => matchesOrgQuery(t.name, trimmedTagQuery))
        : visibleTags,
    [visibleTags, trimmedTagQuery],
  );
  const canCreateTag = Boolean(trimmedTagQuery) && !exactTagMatch;

  const visibleSmartFolders = useMemo(() => {
    return resolvedAccountId !== null
      ? smartFolders.filter((sf) => sf.accountId === resolvedAccountId)
      : smartFolders;
  }, [smartFolders, resolvedAccountId]);

  const targetAccountFolders = useMemo(
    () =>
      folders
        .filter((f) => matchesAccountScope(f.accountId, targetAccountId || null))
        .sort((a, b) => a.order - b.order),
    [folders, targetAccountId],
  );

  const targetAccountTags = useMemo(
    () =>
      tags.filter((t) =>
        matchesAccountScope(t.accountId, targetAccountId || null),
      ),
    [tags, targetAccountId],
  );

  const folderNameById = useMemo(
    () => new Map(folders.map((f) => [f.id, f.name])),
    [folders],
  );
  const tagNameById = useMemo(
    () => new Map(tags.map((t) => [t.id, t.name])),
    [tags],
  );

  const linkedTagsByFolderId = useMemo(() => {
    const map = new Map<string, Tag[]>();
    for (const tag of visibleTags) {
      for (const fid of tag.autoFolderIds ?? []) {
        const list = map.get(fid) ?? [];
        list.push(tag);
        map.set(fid, list);
      }
    }
    return map;
  }, [visibleTags]);

  const closeModal = () => {
    void flushFolderName();
    void flushTagName();
    setActiveDrawer(null);
  };

  const switchTab = (tab: DrawerTab) => {
    setActiveDrawer(tab);
  };

  const handleFolderNameChange = (folderId: string, nextValue: string) => {
    setEditFolderName(nextValue);
    pendingFolderNameRef.current = { id: folderId, name: nextValue };
    if (folderNameTimerRef.current !== null) {
      window.clearTimeout(folderNameTimerRef.current);
    }
    folderNameTimerRef.current = window.setTimeout(() => {
      void flushFolderName();
    }, 300);
  };

  const handleTagNameChange = (tagId: string, nextValue: string) => {
    setEditTagName(nextValue);
    pendingTagNameRef.current = { id: tagId, name: nextValue };
    if (tagNameTimerRef.current !== null) {
      window.clearTimeout(tagNameTimerRef.current);
    }
    tagNameTimerRef.current = window.setTimeout(() => {
      void flushTagName();
    }, 300);
  };

  const handleApplyExistingAutoFolders = async (params: {
    tagId?: string;
    folderId?: string;
  }) => {
    if (applyingLink) return;
    setApplyingLink(true);
    try {
      const updatedCount = await applyTagAutoFoldersToExistingBookmarks({
        ...params,
        reviewedScope: settings.reviewedScope,
      });
      if (params.folderId) {
        setFolderUnappliedCount(0);
      }
      if (params.tagId) {
        setTagUnappliedCount(0);
      }
      onNotify(
        updatedCount > 0
          ? `${updatedCount}件の既存ポストを自動分類しました`
          : '反映対象のポストはありませんでした',
      );
    } finally {
      setApplyingLink(false);
    }
  };

  const handleCreateFolder = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!trimmedFolderQuery) return;
    if (exactFolderMatch) {
      selectFolderFilter(exactFolderMatch.id);
      setNewFolderName('');
      closeModal();
      return;
    }
    try {
      await createFolder({
        accountId: newFolderAccountId,
        name: trimmedFolderQuery,
        color: newFolderColor,
        autoVaultMedia: newFolderAutoVault,
        autoSendToComiket: comiketEnabled ? newFolderAutoComiket : false,
      });
      setNewFolderName('');
      setNewFolderAutoVault(false);
      setNewFolderAutoComiket(false);
      setNewFolderAccountId(SHARED_ACCOUNT_ID);
      onNotify('フォルダを作成しました');
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'フォルダ作成に失敗しました',
      );
    }
  };

  const handleCreateTag = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!trimmedTagQuery) return;
    if (exactTagMatch) {
      toggleTagFilter(exactTagMatch.id);
      setNewTagName('');
      return;
    }
    try {
      await createTag({
        accountId: newTagAccountId,
        name: trimmedTagQuery,
        color: newTagColor,
        autoFolderIds: newTagAutoFolderIds,
      });
      setNewTagName('');
      setNewTagAccountId(SHARED_ACCOUNT_ID);
      setNewTagAutoFolderIds([]);
      onNotify('タグを作成しました');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'タグ作成に失敗しました');
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    if (pendingDelete.kind === 'folder') {
      const folder = pendingDelete.folder;
      await deleteFolder(folder.id);
      if (editingFolderId === folder.id) {
        setEditingFolderId(null);
      }
      if (selectedFolderIds.includes(folder.id)) {
        clearFolderFilters();
      }
      onNotify(`フォルダ「${folder.name}」を削除しました`);
    } else if (pendingDelete.kind === 'tag') {
      const tag = pendingDelete.tag;
      await deleteTag(tag.id);
      if (editingTagId === tag.id) {
        setEditingTagId(null);
      }
      if (selectedTagIds.includes(tag.id)) {
        toggleTagFilter(tag.id);
      }
      onNotify(`タグ「#${tag.name}」を削除しました`);
    } else {
      const sf = pendingDelete.smartFolder;
      await deleteSmartFolder(sf.id);
      if (activeSmartFolderId === sf.id) {
        clearSmartFolder();
      }
      onNotify(`スマートフォルダ「${sf.name}」を削除しました`);
    }
    setPendingDelete(null);
  };

  const buildCurrentMediaTypes = (): SmartFolderMediaType[] => {
    if (smartMediaTypes.length > 0) return [...smartMediaTypes];
    if (
      mediaFilter === 'photo' ||
      mediaFilter === 'video' ||
      mediaFilter === 'quote' ||
      mediaFilter === 'link'
    ) {
      return [mediaFilter];
    }
    return [];
  };

  const handleSaveCurrentAsSmartFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetAccountId || !quickSmartName.trim()) return;
    const mediaTypes = buildCurrentMediaTypes();
    try {
      const created = await createSmartFolder({
        accountId: targetAccountId,
        name: quickSmartName,
        query: searchQuery,
        filters: {
          ...(mediaTypes.length > 0 ? { mediaTypes } : {}),
          ...(selectedFolderIds.length > 0
            ? { folderIds: [...selectedFolderIds] }
            : {}),
          ...(selectedTagIds.length > 0 ? { tagIds: [...selectedTagIds] } : {}),
          ...(dateFrom !== null ? { dateFrom } : {}),
          ...(dateTo !== null ? { dateTo } : {}),
          ...(reviewedFilter === 'unreviewed' ? { unreviewedOnly: true } : {}),
          ...(vaultOnly ? { vaultOnly: true } : {}),
          ...(comiketEnabled && comiketSyncState !== 'all'
            ? { comiketSyncState }
            : {}),
        },
      });
      setQuickSmartName('');
      applySmartFolder(created);
      onNotify(`スマートフォルダ「${created.name}」を保存しました`);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'スマートフォルダ作成に失敗しました',
      );
    }
  };

  const handleSaveSmartDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!smartDraft || !smartDraft.name.trim()) return;
    const filters: SmartFolder['filters'] = {
      ...(smartDraft.mediaTypes.length > 0
        ? { mediaTypes: [...smartDraft.mediaTypes] }
        : {}),
      ...(smartDraft.folderIds.length > 0
        ? { folderIds: [...smartDraft.folderIds] }
        : {}),
      ...(smartDraft.tagIds.length > 0 ? { tagIds: [...smartDraft.tagIds] } : {}),
      ...(dateInputToTs(smartDraft.dateFrom, 'start') !== undefined
        ? { dateFrom: dateInputToTs(smartDraft.dateFrom, 'start') }
        : {}),
      ...(dateInputToTs(smartDraft.dateTo, 'end') !== undefined
        ? { dateTo: dateInputToTs(smartDraft.dateTo, 'end') }
        : {}),
      ...(smartDraft.unreviewedOnly ? { unreviewedOnly: true } : {}),
      ...(smartDraft.vaultOnly ? { vaultOnly: true } : {}),
      ...(comiketEnabled && smartDraft.comiketSyncState !== 'all'
        ? { comiketSyncState: smartDraft.comiketSyncState }
        : {}),
    };

    try {
      if (smartDraft.id) {
        await updateSmartFolder(smartDraft.id, {
          name: smartDraft.name,
          query: smartDraft.query,
          filters,
        });
        if (activeSmartFolderId === smartDraft.id) {
          applySmartFolder({
            id: smartDraft.id,
            accountId: targetAccountId,
            name: smartDraft.name.trim(),
            query: smartDraft.query.trim(),
            filters,
          });
        }
        onNotify('スマートフォルダを更新しました');
      } else {
        if (!targetAccountId) return;
        const created = await createSmartFolder({
          accountId: targetAccountId,
          name: smartDraft.name,
          query: smartDraft.query,
          filters,
        });
        onNotify(`スマートフォルダ「${created.name}」を作成しました`);
      }
      setSmartDraft(null);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'スマートフォルダ保存に失敗しました',
      );
    }
  };

  const handleDropFolder = async (targetFolderId: string) => {
    if (!draggedId || draggedId === targetFolderId) return;
    const ordered = visibleFolders.map((f) => f.id);
    const fromIdx = ordered.indexOf(draggedId);
    const toIdx = ordered.indexOf(targetFolderId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = ordered.splice(fromIdx, 1);
    ordered.splice(toIdx, 0, moved);
    setDraggedId(null);
    updateFolderSortSetting('custom');
    await reorderFolders(ordered);
  };

  const handleDropTag = async (targetTagId: string) => {
    if (!draggedId || draggedId === targetTagId) return;
    const ordered = visibleTags.map((t) => t.id);
    const fromIdx = ordered.indexOf(draggedId);
    const toIdx = ordered.indexOf(targetTagId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = ordered.splice(fromIdx, 1);
    ordered.splice(toIdx, 0, moved);
    setDraggedId(null);
    updateTagSortSetting('custom');
    await reorderTags(ordered);
  };

  if (!isOpen) {
    return null;
  }

  const folderGridClass =
    folderIconSize === 'lg'
      ? 'grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4'
      : folderIconSize === 'md'
        ? 'grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5'
        : 'grid-cols-3 gap-2 sm:grid-cols-5 md:grid-cols-6';

  const folderIconClass =
    folderIconSize === 'lg'
      ? 'h-12 w-12'
      : folderIconSize === 'md'
        ? 'h-8 w-8'
        : 'h-6 w-6';

  const modalBody = (
    <div className="flex h-full flex-col bg-[#141418] text-[#F4F4F6]">
      {/* ヘッダータブ */}
      <div className="flex shrink-0 items-center justify-between border-b border-[#26262C] px-4 py-3">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              switchTab('folders');
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              currentTab === 'folders'
                ? 'bg-[#3B82F6]/20 text-[#93C5FD]'
                : 'text-[#8E8E98] hover:bg-[#1A1A20] hover:text-[#F4F4F6]'
            }`}
          >
            <FolderIcon className="h-3.5 w-3.5" />
            フォルダ
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              switchTab('tags');
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              currentTab === 'tags'
                ? 'bg-[#3B82F6]/20 text-[#93C5FD]'
                : 'text-[#8E8E98] hover:bg-[#1A1A20] hover:text-[#F4F4F6]'
            }`}
          >
            <TagIcon className="h-3.5 w-3.5" />
            タグ
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              switchTab('smart');
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              currentTab === 'smart'
                ? 'bg-[#3B82F6]/20 text-[#93C5FD]'
                : 'text-[#8E8E98] hover:bg-[#1A1A20] hover:text-[#F4F4F6]'
            }`}
          >
            <Zap className="h-3.5 w-3.5" />
            スマート
          </button>
        </div>

        <button
          type="button"
          onClick={closeModal}
          aria-label="閉じる"
          className="rounded-lg p-1.5 text-[#8E8E98] transition hover:bg-[#26262C] hover:text-[#F4F4F6]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {currentTab === 'smart' &&
        resolvedAccountId === null &&
        accounts.length > 0 && (
        <div className="shrink-0 border-b border-[#26262C] bg-[#0A0A0C]/50 px-4 py-2">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-semibold text-[#8E8E98]">
              作成先アカウント:
            </span>
            <select
              value={targetAccountId}
              onChange={(e) => setManageAccountId(e.target.value)}
              className="rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1 text-xs text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  @{a.handle || a.id}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {currentTab === 'folders' && (
          <>
            {/* 検索・新規フォルダフォーム */}
            <form
              onSubmit={(e) => void handleCreateFolder(e)}
              onClick={(e) => e.stopPropagation()}
              className="space-y-2 rounded-xl border border-[#26262C] bg-[#0A0A0C]/60 p-3"
            >
              <div className="flex items-center gap-2">
                <OrgSearchInput
                  value={newFolderName}
                  onChange={setNewFolderName}
                  placeholder="検索 / 新規フォルダ名..."
                  inputClassName="w-full rounded-lg border border-[#26262C] bg-[#141418] py-1.5 pr-7 pl-8 text-xs text-[#F4F4F6] placeholder-[#8E8E98] outline-none focus:border-[#3B82F6]"
                />
                <ColorWheelPicker
                  value={newFolderColor}
                  onChange={setNewFolderColor}
                  size="sm"
                />
                <button
                  type="submit"
                  aria-disabled={!canCreateFolder}
                  onMouseDown={(e) => e.preventDefault()}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#3B82F6] px-3 py-1.5 text-xs font-semibold text-white transition ${
                    canCreateFolder
                      ? 'hover:bg-[#2563EB]'
                      : 'cursor-not-allowed opacity-40'
                  }`}
                >
                  <Plus className="h-3.5 w-3.5" />
                  作成
                </button>
              </div>
              {canCreateFolder && (
                <div className="flex flex-wrap items-center gap-2">
                  {accounts.length > 0 && (
                    <select
                      value={newFolderAccountId}
                      onChange={(e) => setNewFolderAccountId(e.target.value)}
                      aria-label="フォルダの対象アカウント"
                      className="rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1.5 text-xs text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
                    >
                      <option value={SHARED_ACCOUNT_ID}>全アカウント共通</option>
                      {accounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          @{a.handle || a.id} 専用
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    type="button"
                    onClick={() => setNewFolderAutoVault((prev) => !prev)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                      newFolderAutoVault
                        ? 'border-[#10B981] bg-[#10B981]/15 text-[#10B981]'
                        : 'border-[#26262C] bg-[#141418] text-[#8E8E98] hover:text-[#F4F4F6]'
                    }`}
                  >
                    <Lock className="h-3.5 w-3.5" />
                    自動Vault保存
                  </button>
                  {comiketEnabled && (
                    <button
                      type="button"
                      onClick={() => setNewFolderAutoComiket((prev) => !prev)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                        newFolderAutoComiket
                          ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#93C5FD]'
                          : 'border-[#26262C] bg-[#141418] text-[#8E8E98] hover:text-[#F4F4F6]'
                      }`}
                    >
                      <Ticket className="h-3.5 w-3.5" />
                      自動コミケ送信
                    </button>
                  )}
                </div>
              )}
            </form>

            {/* フォルダ一覧ヘッダー */}
            <div
              onClick={(e) => e.stopPropagation()}
              className="flex flex-wrap items-center justify-between gap-2 px-1"
            >
              <span className="text-[11px] text-[#8E8E98]">
                {displayedFolders.length}件 · 右クリック/長押しで編集 ·
                ドラッグで並び替え
              </span>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center rounded-lg border border-[#26262C] bg-[#0A0A0C] p-0.5 text-[10px]">
                  {(
                    [
                      { id: 'lg', label: '大' },
                      { id: 'md', label: '中' },
                      { id: 'sm', label: '小' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setFolderIconSize(opt.id)}
                      className={`rounded px-2 py-0.5 font-medium transition ${
                        folderIconSize === opt.id
                          ? 'bg-[#3B82F6] text-white'
                          : 'text-[#8E8E98] hover:text-[#F4F4F6]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <select
                  value={folderSortMode}
                  onChange={(e) =>
                    updateFolderSortSetting(e.target.value as OrgSortMode)
                  }
                  aria-label="フォルダ並び替え"
                  className="rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2 py-1 text-[11px] text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
                >
                  <option value="custom">カスタム順</option>
                  <option value="recent">最近使用した順</option>
                  <option value="count_desc">件数が多い順</option>
                  <option value="newest">新しい順</option>
                  <option value="name_asc">名前順</option>
                </select>

                {selectedFolderIds.length > 0 && (
                  <button
                    type="button"
                    onClick={clearFolderFilters}
                    className="text-[11px] text-[#3B82F6] hover:underline"
                  >
                    絞り込み解除
                  </button>
                )}
              </div>
            </div>

            {displayedFolders.length === 0 ? (
              canCreateFolder ? (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleCreateFolder();
                  }}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-[#3B82F6]/50 bg-[#3B82F6]/10 px-3 py-3 text-xs font-medium text-[#93C5FD] transition hover:bg-[#3B82F6]/20"
                >
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: newFolderColor }}
                  />
                  <Plus className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    「{trimmedFolderQuery}」を新規作成
                  </span>
                </button>
              ) : (
                <p className="py-10 text-center text-xs text-[#8E8E98]">
                  まだフォルダがありません
                </p>
              )
            ) : (
              <div className={`grid ${folderGridClass}`}>
                {displayedFolders.map((folder) => {
                  const isActive = selectedFolderIds.includes(folder.id);
                  const count = folderCounts[folder.id] ?? 0;
                  const acc = accountMap.get(folder.accountId);
                  const isDragging = draggedId === folder.id;

                  return (
                    <div
                      key={folder.id}
                      draggable
                      onDragStart={() => {
                        clearLongPress();
                        setDraggedId(folder.id);
                      }}
                      onDragOver={(e) => {
                        if (draggedId) e.preventDefault();
                      }}
                      onDrop={() => void handleDropFolder(folder.id)}
                      onDragEnd={() => setDraggedId(null)}
                      onPointerDown={(e) =>
                        startLongPress(e, () => setEditingFolderId(folder.id))
                      }
                      onPointerMove={moveLongPress}
                      onPointerUp={clearLongPress}
                      onPointerCancel={clearLongPress}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        clearLongPress();
                        setEditingFolderId(folder.id);
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (longPressTriggeredRef.current) {
                          longPressTriggeredRef.current = false;
                          return;
                        }
                        setActiveTab('bookmarks');
                        setViewStatusMode('normal');
                        selectFolderFilter(folder.id);
                        setActiveDrawer(null);
                      }}
                      role="button"
                      tabIndex={0}
                      className={`relative flex flex-col items-center justify-center gap-2 rounded-2xl border p-4 text-center transition select-none ${
                        isDragging
                          ? 'cursor-grabbing border-[#3B82F6] bg-[#3B82F6]/20 opacity-60 ring-2 ring-[#3B82F6]/40'
                          : isActive
                            ? 'cursor-pointer border-[#3B82F6] bg-[#3B82F6]/15 ring-1 ring-[#3B82F6]/40'
                            : 'cursor-pointer border-[#26262C] bg-[#0A0A0C]/60 hover:border-[#3B82F6]/50 hover:bg-[#1A1A20]'
                      }`}
                    >
                      <span className="absolute top-2.5 right-2.5 rounded-full bg-[#141418] px-2 py-0.5 text-[10px] font-semibold text-[#8E8E98] tabular-nums">
                        {count}
                      </span>
                      {(folder.autoVaultMedia ||
                        (comiketEnabled && folder.autoSendToComiket)) && (
                        <span className="absolute top-2.5 left-2.5 inline-flex items-center gap-1">
                          {folder.autoVaultMedia && (
                            <Lock className="h-3.5 w-3.5 text-[#10B981]" />
                          )}
                          {comiketEnabled && folder.autoSendToComiket && (
                            <Ticket className="h-3.5 w-3.5 text-[#3B82F6]" />
                          )}
                        </span>
                      )}

                      <FolderIcon
                        className={`${folderIconClass} fill-current/15`}
                        style={{ color: folder.color }}
                      />
                      <div className="w-full space-y-0.5">
                        <div className="truncate text-xs font-semibold text-[#F4F4F6]">
                          {folder.name}
                        </div>
                        {!isSharedAccount(folder.accountId) && acc && (
                          <div className="truncate text-[10px] text-[#8E8E98]">
                            @{acc.handle} 専用
                          </div>
                        )}
                      </div>

                      {(() => {
                        const linkedTags =
                          linkedTagsByFolderId.get(folder.id) ?? [];
                        if (linkedTags.length === 0) return null;
                        const label =
                          linkedTags.length === 1
                            ? `#${linkedTags[0].name}`
                            : `#${linkedTags[0].name} +${linkedTags.length - 1}`;
                        return (
                          <button
                            type="button"
                            data-action-btn="true"
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditingFolderId(folder.id);
                            }}
                            title={`自動分類タグ: ${linkedTags.map((t) => `#${t.name}`).join(', ')}（クリックで編集）`}
                            className="inline-flex max-w-full items-center gap-1 rounded-full border border-[#3B82F6]/35 bg-[#3B82F6]/12 px-2 py-0.5 text-[10px] font-medium text-[#93C5FD] transition hover:border-[#3B82F6] hover:bg-[#3B82F6]/25"
                          >
                            <Link2 className="h-2.5 w-2.5 shrink-0" />
                            <span className="truncate">{label}</span>
                          </button>
                        );
                      })()}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {currentTab === 'tags' && (
          <>
            <form
              onSubmit={(e) => void handleCreateTag(e)}
              onClick={(e) => e.stopPropagation()}
              className="space-y-2 rounded-xl border border-[#26262C] bg-[#0A0A0C]/60 p-3"
            >
              <div className="flex items-center gap-2">
                <OrgSearchInput
                  value={newTagName}
                  onChange={setNewTagName}
                  placeholder="検索 / 新規タグ名..."
                  inputClassName="w-full rounded-lg border border-[#26262C] bg-[#141418] py-1.5 pr-7 pl-8 text-xs text-[#F4F4F6] placeholder-[#8E8E98] outline-none focus:border-[#3B82F6]"
                />
                <ColorWheelPicker
                  value={newTagColor}
                  onChange={setNewTagColor}
                  size="sm"
                />
                <button
                  type="submit"
                  aria-disabled={!canCreateTag}
                  onMouseDown={(e) => e.preventDefault()}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#3B82F6] px-3 py-1.5 text-xs font-semibold text-white transition ${
                    canCreateTag
                      ? 'hover:bg-[#2563EB]'
                      : 'cursor-not-allowed opacity-40'
                  }`}
                >
                  <Plus className="h-3.5 w-3.5" />
                  作成
                </button>
              </div>
              {canCreateTag && (
                <div className="space-y-2 border-t border-[#26262C]/80 pt-2">
                  {accounts.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={newTagAccountId}
                        onChange={(e) => {
                          const nextAcc = e.target.value;
                          setNewTagAccountId(nextAcc);
                          setNewTagAutoFolderIds((prev) =>
                            prev.filter((fid) => {
                              const folder = folders.find((f) => f.id === fid);
                              return Boolean(
                                folder &&
                                  canLinkTagToFolder(nextAcc, folder.accountId),
                              );
                            }),
                          );
                        }}
                        aria-label="タグの対象アカウント"
                        className="rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1.5 text-xs text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
                      >
                        <option value={SHARED_ACCOUNT_ID}>
                          全アカウント共通
                        </option>
                        {accounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            @{a.handle || a.id} 専用
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  {(() => {
                    const candidateFolders = sortFolders(
                      folders.filter((f) =>
                        canLinkTagToFolder(newTagAccountId, f.accountId),
                      ),
                      folderSortMode,
                      folderCounts,
                    );
                    if (candidateFolders.length === 0) return null;
                    return (
                      <div className="space-y-1">
                        <div className="flex items-center gap-1 text-[10px] font-medium text-[#8E8E98]">
                          <Link2 className="h-3 w-3 text-[#3B82F6]" />
                          <span>
                            作成と同時に自動追加先フォルダを設定（任意）
                          </span>
                        </div>
                        <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
                          {candidateFolders.map((folder) => {
                            const linked = newTagAutoFolderIds.includes(
                              folder.id,
                            );
                            return (
                              <button
                                key={folder.id}
                                type="button"
                                onClick={() =>
                                  setNewTagAutoFolderIds((prev) =>
                                    prev.includes(folder.id)
                                      ? prev.filter((id) => id !== folder.id)
                                      : [...prev, folder.id],
                                  )
                                }
                                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition ${
                                  linked
                                    ? 'border-[#3B82F6] bg-[#3B82F6]/20 text-[#93C5FD]'
                                    : 'border-[#26262C] bg-[#141418] text-[#8E8E98] hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]'
                                }`}
                              >
                                <FolderIcon
                                  className="h-2.5 w-2.5 shrink-0"
                                  style={{ color: folder.color }}
                                />
                                <span>{folder.name}</span>
                                {linked && <Check className="h-2.5 w-2.5" />}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}
            </form>

            <div
              onClick={(e) => e.stopPropagation()}
              className="flex flex-wrap items-center justify-between gap-2 px-1"
            >
              <span className="text-[11px] text-[#8E8E98]">
                {displayedTags.length}件 · 右クリック/長押しで編集 ·
                ドラッグで並び替え
              </span>

              <div className="flex items-center gap-2">
                <select
                  value={tagSortMode}
                  onChange={(e) =>
                    updateTagSortSetting(e.target.value as TagSortMode)
                  }
                  aria-label="タグ並び替え"
                  className="rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2 py-1 text-[11px] text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
                >
                  {TAG_SORT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                {selectedTagIds.length > 0 && (
                  <button
                    type="button"
                    onClick={clearTagFilters}
                    className="text-[11px] text-[#3B82F6] hover:underline"
                  >
                    絞り込み解除
                  </button>
                )}
              </div>
            </div>

            {displayedTags.length === 0 ? (
              canCreateTag ? (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleCreateTag();
                  }}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-[#3B82F6]/50 bg-[#3B82F6]/10 px-3 py-3 text-xs font-medium text-[#93C5FD] transition hover:bg-[#3B82F6]/20"
                >
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: newTagColor }}
                  />
                  <Plus className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    「{trimmedTagQuery}」を新規作成
                  </span>
                </button>
              ) : (
                <p className="py-10 text-center text-xs text-[#8E8E98]">
                  まだタグがありません
                </p>
              )
            ) : (() => {
              const renderTagChip = (
                tag: Tag,
                keyPrefix: string,
                hideFolderId?: string,
              ) => {
                const isActive = selectedTagIds.includes(tag.id);
                const count = tagCounts[tag.id] ?? 0;
                const isDragging = draggedId === tag.id;
                const linkedFolders = (tag.autoFolderIds ?? [])
                  .map((fid) => folders.find((f) => f.id === fid))
                  .filter((f): f is Folder => Boolean(f));
                const showLinkedBadge =
                  linkedFolders.length > 0 &&
                  !(
                    hideFolderId &&
                    linkedFolders.length === 1 &&
                    linkedFolders[0].id === hideFolderId
                  );

                return (
                  <div
                    key={`${keyPrefix}::${tag.id}`}
                    draggable
                    onDragStart={() => {
                      clearLongPress();
                      setDraggedId(tag.id);
                    }}
                    onDragOver={(e) => {
                      if (draggedId) e.preventDefault();
                    }}
                    onDrop={() => void handleDropTag(tag.id)}
                    onDragEnd={() => setDraggedId(null)}
                    onPointerDown={(e) =>
                      startLongPress(e, () => setEditingTagId(tag.id))
                    }
                    onPointerMove={moveLongPress}
                    onPointerUp={clearLongPress}
                    onPointerCancel={clearLongPress}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      clearLongPress();
                      setEditingTagId(tag.id);
                    }}
                    onClick={(e) => e.stopPropagation()}
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 transition select-none ${
                      isDragging
                        ? 'cursor-grabbing border-[#3B82F6] bg-[#3B82F6]/20 opacity-60 ring-1 ring-[#3B82F6]/40'
                        : isActive
                          ? 'border-[#3B82F6] bg-[#3B82F6]/20 text-[#F4F4F6]'
                          : 'border-[#26262C] bg-[#0A0A0C]/70 text-[#F4F4F6]/90 hover:border-[#3B82F6]/50 hover:bg-[#1A1A20]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (longPressTriggeredRef.current) {
                          longPressTriggeredRef.current = false;
                          return;
                        }
                        setActiveTab('bookmarks');
                        setViewStatusMode('normal');
                        toggleTagFilter(tag.id);
                      }}
                      className="inline-flex items-center gap-1.5 text-xs font-medium"
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: tag.color }}
                      />
                      <span>#{tag.name}</span>
                      {!isSharedAccount(tag.accountId) && (
                        <span className="text-[10px] text-[#8E8E98]">
                          @{accountMap.get(tag.accountId)?.handle || tag.accountId}
                        </span>
                      )}
                      <span className="rounded-full bg-[#141418] px-1.5 py-0.5 text-[10px] text-[#8E8E98] tabular-nums">
                        {count}
                      </span>
                    </button>

                    {showLinkedBadge && (
                      <button
                        type="button"
                        data-action-btn="true"
                        onClick={() => setEditingTagId(tag.id)}
                        title={`自動追加先: ${linkedFolders.map((f) => f.name).join(', ')}（クリックで関連付けを編集）`}
                        className="inline-flex items-center gap-0.5 rounded bg-[#3B82F6]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#93C5FD] transition hover:bg-[#3B82F6]/30"
                      >
                        <FolderIcon className="h-2.5 w-2.5" />
                        {linkedFolders.length === 1
                          ? linkedFolders[0].name
                          : `${linkedFolders[0].name} +${linkedFolders.length - 1}`}
                      </button>
                    )}
                  </div>
                );
              };

              if (tagSortMode === 'by_folder') {
                const groups = groupTagsByFolder(displayedTags, visibleFolders);
                return (
                  <div className="space-y-2.5">
                    {groups.map((group) => (
                      <div
                        key={group.key}
                        onClick={(e) => e.stopPropagation()}
                        className="space-y-2 rounded-xl border border-[#26262C]/80 bg-[#0A0A0C]/40 p-2.5"
                      >
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#D4D4D8]">
                          <FolderIcon
                            className="h-3.5 w-3.5 shrink-0 fill-current/15"
                            style={{ color: group.folder?.color ?? '#8E8E98' }}
                          />
                          <span className="min-w-0 flex-1 truncate">
                            {group.label}
                          </span>
                          <span className="rounded-full bg-[#141418] px-1.5 py-0.5 text-[10px] font-normal text-[#8E8E98] tabular-nums">
                            {group.tags.length}件
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {group.tags.map((tag) =>
                            renderTagChip(tag, group.key, group.folder?.id),
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                );
              }

              return (
                <div className="flex flex-wrap gap-2">
                  {displayedTags.map((tag) => renderTagChip(tag, 'flat'))}
                </div>
              );
            })()}
          </>
        )}

        {currentTab === 'smart' && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="space-y-4"
          >
            {/* 現在の検索・絞り込み条件をワンクリック保存 */}
            {targetAccountId ? (
              <div className="space-y-2.5 rounded-xl border border-[#26262C] bg-[#0A0A0C]/60 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[#F4F4F6]">
                    現在の検索・絞り込み条件をスマートフォルダとして保存
                  </span>
                  <button
                    type="button"
                    onClick={() => setSmartDraft(createEmptySmartDraft())}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1 text-[11px] font-medium text-[#93C5FD] transition hover:border-[#3B82F6]/60"
                  >
                    <Plus className="h-3 w-3" />
                    詳細条件で新規作成
                  </button>
                </div>

                <form
                  onSubmit={(e) => void handleSaveCurrentAsSmartFolder(e)}
                  className="flex flex-wrap items-center gap-2"
                >
                  <input
                    type="text"
                    value={quickSmartName}
                    onChange={(e) => setQuickSmartName(e.target.value)}
                    placeholder="スマートフォルダ名（例: C109 未送信のお品書き）..."
                    className="min-w-[180px] flex-1 rounded-lg border border-[#26262C] bg-[#141418] px-3 py-1.5 text-xs text-[#F4F4F6] placeholder-[#8E8E98] outline-none focus:border-[#3B82F6]"
                  />
                  <button
                    type="submit"
                    disabled={!quickSmartName.trim()}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#3B82F6] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#2563EB] disabled:opacity-40"
                  >
                    <Zap className="h-3.5 w-3.5" />
                    現在の条件を保存
                  </button>
                </form>

                <div className="flex flex-wrap gap-1.5 text-[10px] text-[#8E8E98]">
                  {searchQuery && (
                    <span className="rounded bg-[#141418] px-2 py-0.5 text-[#93C5FD]">
                      クエリ: {searchQuery}
                    </span>
                  )}
                  {buildCurrentMediaTypes().length > 0 && (
                    <span className="rounded bg-[#141418] px-2 py-0.5">
                      メディア: {buildCurrentMediaTypes().join(', ')}
                    </span>
                  )}
                  {selectedFolderIds.length > 0 && (
                    <span className="rounded bg-[#141418] px-2 py-0.5">
                      フォルダ {selectedFolderIds.length}件
                    </span>
                  )}
                  {selectedTagIds.length > 0 && (
                    <span className="rounded bg-[#141418] px-2 py-0.5">
                      タグ {selectedTagIds.length}件
                    </span>
                  )}
                  {vaultOnly && (
                    <span className="rounded bg-[#10B981]/15 px-2 py-0.5 text-[#10B981]">
                      Vault保存済
                    </span>
                  )}
                  {reviewedFilter === 'unreviewed' && (
                    <span className="rounded bg-[#141418] px-2 py-0.5">
                      未整理のみ
                    </span>
                  )}
                  {!searchQuery &&
                    buildCurrentMediaTypes().length === 0 &&
                    selectedFolderIds.length === 0 &&
                    selectedTagIds.length === 0 &&
                    !vaultOnly &&
                    reviewedFilter !== 'unreviewed' &&
                    dateFrom === null &&
                    dateTo === null &&
                    comiketSyncState === 'all' && (
                      <span>現在フィルタなし（全件ビューとして保存されます）</span>
                    )}
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-[#26262C] p-3 text-xs text-[#8E8E98]">
                アカウント同期後にスマートフォルダを作成できます。
              </div>
            )}

            {/* 保存済みスマートフォルダ一覧 */}
            <div className="flex items-center justify-between px-1">
              <span className="text-[11px] text-[#8E8E98]">
                {visibleSmartFolders.length}件のスマートフォルダ
              </span>
              {activeSmartFolderId && (
                <button
                  type="button"
                  onClick={clearSmartFolder}
                  className="text-[11px] text-[#3B82F6] hover:underline"
                >
                  適用中のスマートフォルダを解除
                </button>
              )}
            </div>

            {visibleSmartFolders.length === 0 ? (
              <div className="flex min-h-[180px] flex-col items-center justify-center rounded-xl border border-dashed border-[#26262C] bg-[#0A0A0C]/40 p-6 text-center">
                <Zap className="h-7 w-7 text-[#3B82F6]" />
                <div className="mt-2 text-xs font-semibold text-[#F4F4F6]">
                  スマートフォルダはまだありません
                </div>
                <p className="mt-1 max-w-sm text-[11px] text-[#8E8E98]">
                  検索演算子やメディア種別・フォルダ・日付範囲の組み合わせを保存して、ワンクリックで再実行できます。
                </p>
              </div>
            ) : (
              <div className="grid gap-2.5 sm:grid-cols-2">
                {visibleSmartFolders.map((sf) => {
                  const isActive = activeSmartFolderId === sf.id;
                  const count = smartFolderCounts[sf.id] ?? 0;
                  const acc = accountMap.get(sf.accountId);
                  const folderNames = (sf.filters.folderIds ?? [])
                    .map((fid) => folderNameById.get(fid))
                    .filter((n): n is string => Boolean(n));
                  const tagNames = (sf.filters.tagIds ?? [])
                    .map((tid) => tagNameById.get(tid))
                    .filter((n): n is string => Boolean(n));

                  return (
                    <div
                      key={sf.id}
                      onClick={() => {
                        applySmartFolder(sf);
                        setActiveDrawer(null);
                      }}
                      role="button"
                      tabIndex={0}
                      className={`group flex cursor-pointer flex-col justify-between gap-2.5 rounded-2xl border p-3.5 transition ${
                        isActive
                          ? 'border-[#3B82F6] bg-[#3B82F6]/15 ring-1 ring-[#3B82F6]/40'
                          : 'border-[#26262C] bg-[#0A0A0C]/60 hover:border-[#3B82F6]/50 hover:bg-[#1A1A20]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#3B82F6]/35 bg-[#3B82F6]/15 text-[#93C5FD]">
                            <Zap className="h-3.5 w-3.5" />
                          </div>
                          <div className="min-w-0">
                            <div className="truncate text-xs font-semibold text-[#F4F4F6]">
                              {sf.name}
                            </div>
                            {resolvedAccountId === null && acc && (
                              <div className="truncate text-[10px] text-[#8E8E98]">
                                @{acc.handle}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <span className="rounded-full bg-[#141418] px-2 py-0.5 text-[10px] font-semibold text-[#F4F4F6] tabular-nums">
                            {count}件
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSmartDraft({
                                id: sf.id,
                                name: sf.name,
                                query: sf.query ?? '',
                                mediaTypes: [...(sf.filters.mediaTypes ?? [])],
                                folderIds: [...(sf.filters.folderIds ?? [])],
                                tagIds: [...(sf.filters.tagIds ?? [])],
                                dateFrom: tsToDateInput(sf.filters.dateFrom),
                                dateTo: tsToDateInput(sf.filters.dateTo),
                                unreviewedOnly: Boolean(
                                  sf.filters.unreviewedOnly,
                                ),
                                vaultOnly: Boolean(sf.filters.vaultOnly),
                                comiketSyncState:
                                  sf.filters.comiketSyncState ?? 'all',
                              });
                            }}
                            aria-label="スマートフォルダを編集"
                            className="rounded-md p-1 text-[#8E8E98] transition hover:bg-[#26262C] hover:text-[#F4F4F6]"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setPendingDelete({
                                kind: 'smart',
                                smartFolder: sf,
                              });
                            }}
                            aria-label="スマートフォルダを削除"
                            className="rounded-md p-1 text-[#8E8E98] transition hover:bg-red-500/20 hover:text-red-400"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-1 text-[10px]">
                        {sf.query && (
                          <code className="rounded bg-[#141418] px-1.5 py-0.5 text-[#93C5FD]">
                            {sf.query}
                          </code>
                        )}
                        {(sf.filters.mediaTypes ?? []).map((mt) => (
                          <span
                            key={mt}
                            className="rounded bg-[#141418] px-1.5 py-0.5 text-[#8E8E98]"
                          >
                            {SMART_MEDIA_OPTIONS.find((o) => o.id === mt)?.label ??
                              mt}
                          </span>
                        ))}
                        {folderNames.map((fn) => (
                          <span
                            key={fn}
                            className="rounded bg-[#141418] px-1.5 py-0.5 text-[#F4F4F6]"
                          >
                            📁 {fn}
                          </span>
                        ))}
                        {tagNames.map((tn) => (
                          <span
                            key={tn}
                            className="rounded bg-[#141418] px-1.5 py-0.5 text-[#F4F4F6]"
                          >
                            #{tn}
                          </span>
                        ))}
                        {sf.filters.vaultOnly && (
                          <span className="rounded bg-[#10B981]/15 px-1.5 py-0.5 text-[#10B981]">
                            Vault済
                          </span>
                        )}
                        {sf.filters.unreviewedOnly && (
                          <span className="rounded bg-[#141418] px-1.5 py-0.5 text-[#8E8E98]">
                            未整理
                          </span>
                        )}
                        {(sf.filters.dateFrom || sf.filters.dateTo) && (
                          <span className="rounded bg-[#141418] px-1.5 py-0.5 text-[#8E8E98]">
                            {tsToDateInput(sf.filters.dateFrom) || '…'}〜
                            {tsToDateInput(sf.filters.dateTo) || '…'}
                          </span>
                        )}
                        {comiketEnabled &&
                          sf.filters.comiketSyncState &&
                          sf.filters.comiketSyncState !== 'all' && (
                            <span className="rounded bg-[#141418] px-1.5 py-0.5 text-[#8E8E98]">
                              コミケ:
                              {sf.filters.comiketSyncState === 'sent'
                                ? '送信済'
                                : '未送信'}
                            </span>
                          )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {editingFolder !== null && (
        <div
          onClick={closeFolderEditor}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        >
          <div
            ref={folderEditDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="フォルダを編集"
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[86vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[#26262C] bg-[#141418] text-[#F4F4F6] shadow-2xl"
          >
            <div className="flex shrink-0 items-center justify-between border-b border-[#26262C] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <FolderIcon
                  className="h-4 w-4"
                  style={{ color: editingFolder.color }}
                />
                <h3 className="text-sm font-bold text-[#F4F4F6]">
                  フォルダを編集
                </h3>
              </div>
              <button
                type="button"
                onClick={closeFolderEditor}
                aria-label="閉じる"
                className="rounded-lg p-1 text-[#8E8E98] hover:bg-[#26262C] hover:text-[#F4F4F6]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
              <div className="flex items-center gap-2.5">
                <ColorWheelPicker
                  value={editingFolder.color}
                  onChange={(color) =>
                    void updateFolder(editingFolder.id, { color })
                  }
                />
                <input
                  ref={editFolderInputRef}
                  type="text"
                  value={editFolderName}
                  onChange={(e) =>
                    handleFolderNameChange(editingFolder.id, e.target.value)
                  }
                  onBlur={() => void flushFolderName()}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void flushFolderName();
                      e.currentTarget.blur();
                    }
                  }}
                  placeholder="フォルダ名"
                  className="min-w-0 flex-1 rounded-xl border border-[#26262C] bg-[#0A0A0C] px-3 py-2 text-xs text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
                />
              </div>

              {accounts.length > 0 && (
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-[#8E8E98]">
                    対象アカウント
                  </label>
                  <select
                    value={editingFolder.accountId || SHARED_ACCOUNT_ID}
                    onChange={(e) => {
                      const nextAcc = e.target.value;
                      void (async () => {
                        await updateFolder(editingFolder.id, {
                          accountId: nextAcc,
                        });
                        await pruneIncompatibleTagFolderLinks({
                          folderId: editingFolder.id,
                        });
                      })();
                    }}
                    className="w-full rounded-xl border border-[#26262C] bg-[#0A0A0C] px-3 py-2 text-xs text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
                  >
                    <option value={SHARED_ACCOUNT_ID}>全アカウント共通</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        @{a.handle || a.id} 専用
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() =>
                    void updateFolder(editingFolder.id, {
                      autoVaultMedia: !editingFolder.autoVaultMedia,
                    })
                  }
                  className={`flex w-full items-center justify-between rounded-xl border px-3 py-2 text-xs transition ${
                    editingFolder.autoVaultMedia
                      ? 'border-[#10B981] bg-[#10B981]/15 text-[#10B981]'
                      : 'border-[#26262C] bg-[#0A0A0C] text-[#8E8E98]'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <Lock className="h-3.5 w-3.5" />
                    自動Vault保存
                  </span>
                  <span className="text-[11px]">
                    {editingFolder.autoVaultMedia ? 'ON' : 'OFF'}
                  </span>
                </button>
                {comiketEnabled && (
                  <button
                    type="button"
                    onClick={() =>
                      void updateFolder(editingFolder.id, {
                        autoSendToComiket: !editingFolder.autoSendToComiket,
                      })
                    }
                    className={`flex w-full items-center justify-between rounded-xl border px-3 py-2 text-xs transition ${
                      editingFolder.autoSendToComiket
                        ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#93C5FD]'
                        : 'border-[#26262C] bg-[#0A0A0C] text-[#8E8E98]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <Ticket className="h-3.5 w-3.5" />
                      コミケ自動送信
                    </span>
                    <span className="text-[11px]">
                      {editingFolder.autoSendToComiket ? 'ON' : 'OFF'}
                    </span>
                  </button>
                )}
              </div>

              {/* 関連キーワード（エイリアス）登録 */}
              <div className="space-y-2 rounded-xl border border-[#26262C] bg-[#0A0A0C]/60 p-3">
                <div>
                  <div className="text-[11px] font-semibold text-[#F4F4F6]">
                    サジェスト用 関連キーワード（任意）
                  </div>
                  <p className="mt-0.5 text-[10px] text-[#8E8E98]">
                    本文やハッシュタグにこれらの語が含まれると、このフォルダが最優先でサジェストされます（カンマ・Enterで追加）
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={folderKeywordInput}
                    onChange={(e) => setFolderKeywordInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const parts = folderKeywordInput
                          .split(/[,、，\s\u3000]+/)
                          .map((s) => s.trim().replace(/^#+/, ''))
                          .filter(Boolean);
                        if (parts.length > 0) {
                          void updateFolder(editingFolder.id, {
                            keywords: [
                              ...(editingFolder.keywords ?? []),
                              ...parts,
                            ],
                          });
                          setFolderKeywordInput('');
                        }
                      }
                    }}
                    placeholder="例: C109, 新刊, お品書き"
                    className="min-w-0 flex-1 rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1.5 text-xs text-[#F4F4F6] placeholder-[#6B6B76] outline-none focus:border-[#3B82F6]"
                  />
                  <button
                    type="button"
                    disabled={!folderKeywordInput.trim()}
                    onClick={() => {
                      const parts = folderKeywordInput
                        .split(/[,、，\s\u3000]+/)
                        .map((s) => s.trim().replace(/^#+/, ''))
                        .filter(Boolean);
                      if (parts.length === 0) return;
                      void updateFolder(editingFolder.id, {
                        keywords: [
                          ...(editingFolder.keywords ?? []),
                          ...parts,
                        ],
                      });
                      setFolderKeywordInput('');
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#3B82F6] px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-[#2563EB] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    追加
                  </button>
                </div>
                {(editingFolder.keywords?.length ?? 0) > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {(editingFolder.keywords ?? []).map((kw) => (
                      <span
                        key={kw}
                        className="inline-flex items-center gap-1 rounded-full border border-[#3B82F6]/35 bg-[#3B82F6]/12 px-2 py-0.5 text-[11px] text-[#BFDBFE]"
                      >
                        <span>{kw}</span>
                        <button
                          type="button"
                          onClick={() =>
                            void updateFolder(editingFolder.id, {
                              keywords: (editingFolder.keywords ?? []).filter(
                                (k) => k !== kw,
                              ),
                            })
                          }
                          aria-label={`${kw}を削除`}
                          className="text-[#93C5FD] hover:text-red-300"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* 双方向関連付け：このフォルダへ自動分類するタグ */}
              {(() => {
                const folderAcc = editingFolder.accountId || SHARED_ACCOUNT_ID;
                const baseLinkableTags = sortTags(
                  tags.filter((t) => canLinkTagToFolder(t.accountId, folderAcc)),
                  tagSortMode === 'by_folder' ? 'custom' : tagSortMode,
                  tagCounts,
                  visibleFolders,
                );
                const orderKey = `${editingFolder.id}::${folderAcc}::${resolvedAccountId ?? 'all'}`;
                if (folderModalTagOrderRef.current?.key !== orderKey) {
                  const initialOrdered = sortByCooccurrence(
                    baseLinkableTags,
                    folderModalTagCooccurrence,
                  );
                  folderModalTagOrderRef.current = {
                    key: orderKey,
                    orderMap: new Map(
                      initialOrdered.map((t, idx) => [t.id, idx]),
                    ),
                  };
                }
                const orderMap = folderModalTagOrderRef.current.orderMap;
                const stableLinkableTags = [...baseLinkableTags].sort(
                  (a, b) =>
                    (orderMap.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
                    (orderMap.get(b.id) ?? Number.MAX_SAFE_INTEGER),
                );
                const linkedTagCount = stableLinkableTags.filter((t) =>
                  t.autoFolderIds?.includes(editingFolder.id),
                ).length;
                const trimmedSearch = folderModalTagSearch
                  .trim()
                  .replace(/^#+/, '')
                  .trim();
                const filteredLinkableTags = trimmedSearch
                  ? stableLinkableTags.filter((t) =>
                      matchesOrgQuery(t.name, trimmedSearch),
                    )
                  : stableLinkableTags;
                const exactTag = trimmedSearch
                  ? stableLinkableTags.find(
                      (t) =>
                        t.name.toLowerCase() === trimmedSearch.toLowerCase(),
                    ) ?? null
                  : null;

                return (
                  <div className="space-y-2.5 border-t border-[#26262C] pt-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F4F4F6]">
                          <Link2 className="h-3.5 w-3.5 text-[#3B82F6]" />
                          <span>このフォルダへ自動分類するタグ</span>
                        </div>
                        <p className="mt-0.5 text-[10px] text-[#8E8E98]">
                          選んだタグがポストに付くと、自動でこのフォルダに入ります（共起件数が多い順）
                        </p>
                      </div>
                      <span className="shrink-0 rounded-full border border-[#26262C] bg-[#0A0A0C] px-2 py-0.5 text-[10px] font-semibold text-[#93C5FD] tabular-nums">
                        {linkedTagCount}件連動
                      </span>
                    </div>

                    <OrgSearchInput
                      value={folderModalTagSearch}
                      onChange={setFolderModalTagSearch}
                      placeholder="タグを検索・新規作成して関連付け..."
                    />

                    <div className="max-h-44 space-y-2 overflow-y-auto rounded-xl border border-[#26262C]/80 bg-[#0A0A0C]/70 p-2.5">
                      {filteredLinkableTags.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {filteredLinkableTags.map((tag) => {
                            const linked = Boolean(
                              tag.autoFolderIds?.includes(editingFolder.id),
                            );
                            const coCount =
                              folderModalTagCooccurrence[tag.id] ?? 0;
                            return (
                              <button
                                key={tag.id}
                                type="button"
                                onClick={() =>
                                  void toggleTagAutoFolderLink(
                                    tag.id,
                                    editingFolder.id,
                                  )
                                }
                                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                                  linked
                                    ? 'border-[#3B82F6] bg-[#3B82F6]/20 text-[#F4F4F6]'
                                    : 'border-[#26262C] bg-[#141418] text-[#8E8E98] hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]'
                                }`}
                              >
                                <span
                                  className="h-2 w-2 shrink-0 rounded-full"
                                  style={{ backgroundColor: tag.color }}
                                />
                                <span>#{tag.name}</span>
                                {coCount > 0 && (
                                  <span
                                    title={`このフォルダ内で #${tag.name} が付いている件数: ${coCount}件`}
                                    className={`rounded-full px-1.5 py-0 text-[10px] tabular-nums ${
                                      linked
                                        ? 'bg-[#3B82F6]/30 text-[#BFDBFE]'
                                        : 'bg-[#26262C] text-[#A1A1AA]'
                                    }`}
                                  >
                                    {coCount}
                                  </span>
                                )}
                                {linked && (
                                  <Check className="h-3 w-3 shrink-0 text-[#3B82F6]" />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {trimmedSearch && !exactTag && (
                        <button
                          type="button"
                          onClick={() => {
                            void (async () => {
                              try {
                                const created = await createTag({
                                  accountId: folderAcc,
                                  name: trimmedSearch,
                                  autoFolderIds: [editingFolder.id],
                                });
                                setFolderModalTagSearch('');
                                onNotify(
                                  `タグ「#${created.name}」を作成し関連付けました`,
                                );
                              } catch (err) {
                                onNotify(
                                  err instanceof Error
                                    ? err.message
                                    : 'タグ作成に失敗しました',
                                );
                              }
                            })();
                          }}
                          className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-[#3B82F6]/50 bg-[#3B82F6]/10 px-2.5 py-1.5 text-xs font-medium text-[#93C5FD] transition hover:bg-[#3B82F6]/20"
                        >
                          <Plus className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate">
                            「#{trimmedSearch}」を新規作成して関連付け
                          </span>
                        </button>
                      )}

                      {filteredLinkableTags.length === 0 && !trimmedSearch && (
                        <p className="py-3 text-center text-[11px] text-[#8E8E98]">
                          関連付け可能なタグがありません（上の欄から作成できます）
                        </p>
                      )}
                    </div>

                    {folderUnappliedCount > 0 && (
                      <button
                        type="button"
                        disabled={applyingLink}
                        onClick={() =>
                          void handleApplyExistingAutoFolders({
                            folderId: editingFolder.id,
                          })
                        }
                        className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-[#10B981]/45 bg-[#10B981]/12 px-3 py-2 text-xs font-semibold text-[#6EE7B7] transition hover:bg-[#10B981]/20 disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" />
                        <span>
                          関連タグが付いた既存ポスト {folderUnappliedCount}{' '}
                          件にも今すぐ反映
                        </span>
                      </button>
                    )}
                  </div>
                );
              })()}
            </div>

            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[#26262C] bg-[#0A0A0C]/60 px-5 py-2.5">
              <button
                type="button"
                onClick={() =>
                  setPendingDelete({ kind: 'folder', folder: editingFolder })
                }
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium text-red-400 transition hover:bg-red-500/15"
              >
                <Trash2 className="h-3 w-3" />
                削除
              </button>
              <span className="text-[10px] text-[#8E8E98]">
                変更は自動保存されます（外側クリック・Escで閉じる）
              </span>
            </div>
          </div>
        </div>
      )}

      {editingTag !== null && (
        <div
          onClick={closeTagEditor}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        >
          <div
            ref={tagEditDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="タグを編集"
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[86vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[#26262C] bg-[#141418] text-[#F4F4F6] shadow-2xl"
          >
            <div className="flex shrink-0 items-center justify-between border-b border-[#26262C] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <TagIcon
                  className="h-4 w-4"
                  style={{ color: editingTag.color }}
                />
                <h3 className="text-sm font-bold text-[#F4F4F6]">タグを編集</h3>
              </div>
              <button
                type="button"
                onClick={closeTagEditor}
                aria-label="閉じる"
                className="rounded-lg p-1 text-[#8E8E98] hover:bg-[#26262C] hover:text-[#F4F4F6]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
              <div className="flex items-center gap-2.5">
                <ColorWheelPicker
                  value={editingTag.color}
                  onChange={(color) => void updateTag(editingTag.id, { color })}
                />
                <input
                  ref={editTagInputRef}
                  type="text"
                  value={editTagName}
                  onChange={(e) =>
                    handleTagNameChange(editingTag.id, e.target.value)
                  }
                  onBlur={() => void flushTagName()}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void flushTagName();
                      e.currentTarget.blur();
                    }
                  }}
                  placeholder="タグ名"
                  className="min-w-0 flex-1 rounded-xl border border-[#26262C] bg-[#0A0A0C] px-3 py-2 text-xs text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
                />
              </div>

              {accounts.length > 0 && (
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-[#8E8E98]">
                    対象アカウント
                  </label>
                  <select
                    value={editingTag.accountId || SHARED_ACCOUNT_ID}
                    onChange={(e) => {
                      const nextAcc = e.target.value;
                      void (async () => {
                        await updateTag(editingTag.id, { accountId: nextAcc });
                        await pruneIncompatibleTagFolderLinks({
                          tagId: editingTag.id,
                        });
                      })();
                    }}
                    className="w-full rounded-xl border border-[#26262C] bg-[#0A0A0C] px-3 py-2 text-xs text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
                  >
                    <option value={SHARED_ACCOUNT_ID}>全アカウント共通</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        @{a.handle || a.id} 専用
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* 関連キーワード（エイリアス）登録 */}
              <div className="space-y-2 rounded-xl border border-[#26262C] bg-[#0A0A0C]/60 p-3">
                <div>
                  <div className="text-[11px] font-semibold text-[#F4F4F6]">
                    サジェスト用 関連キーワード（任意）
                  </div>
                  <p className="mt-0.5 text-[10px] text-[#8E8E98]">
                    本文やハッシュタグにこれらの語が含まれると、このタグが最優先でサジェストされます（カンマ・Enterで追加）
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={tagKeywordInput}
                    onChange={(e) => setTagKeywordInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const parts = tagKeywordInput
                          .split(/[,、，\s\u3000]+/)
                          .map((s) => s.trim().replace(/^#+/, ''))
                          .filter(Boolean);
                        if (parts.length > 0) {
                          void updateTag(editingTag.id, {
                            keywords: [...(editingTag.keywords ?? []), ...parts],
                          });
                          setTagKeywordInput('');
                        }
                      }
                    }}
                    placeholder="例: LLM, Claude, プロンプト"
                    className="min-w-0 flex-1 rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1.5 text-xs text-[#F4F4F6] placeholder-[#6B6B76] outline-none focus:border-[#3B82F6]"
                  />
                  <button
                    type="button"
                    disabled={!tagKeywordInput.trim()}
                    onClick={() => {
                      const parts = tagKeywordInput
                        .split(/[,、，\s\u3000]+/)
                        .map((s) => s.trim().replace(/^#+/, ''))
                        .filter(Boolean);
                      if (parts.length === 0) return;
                      void updateTag(editingTag.id, {
                        keywords: [...(editingTag.keywords ?? []), ...parts],
                      });
                      setTagKeywordInput('');
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#3B82F6] px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-[#2563EB] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    追加
                  </button>
                </div>
                {(editingTag.keywords?.length ?? 0) > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {(editingTag.keywords ?? []).map((kw) => (
                      <span
                        key={kw}
                        className="inline-flex items-center gap-1 rounded-full border border-[#3B82F6]/35 bg-[#3B82F6]/12 px-2 py-0.5 text-[11px] text-[#BFDBFE]"
                      >
                        <span>{kw}</span>
                        <button
                          type="button"
                          onClick={() =>
                            void updateTag(editingTag.id, {
                              keywords: (editingTag.keywords ?? []).filter(
                                (k) => k !== kw,
                              ),
                            })
                          }
                          aria-label={`${kw}を削除`}
                          className="text-[#93C5FD] hover:text-red-300"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* 双方向関連付け：自動追加先フォルダ */}
              {(() => {
                const tagAcc = editingTag.accountId || SHARED_ACCOUNT_ID;
                const baseLinkableFolders = sortFolders(
                  folders.filter((f) => canLinkTagToFolder(tagAcc, f.accountId)),
                  folderSortMode,
                  folderCounts,
                );
                const orderKey = `${editingTag.id}::${tagAcc}::${resolvedAccountId ?? 'all'}`;
                if (tagModalFolderOrderRef.current?.key !== orderKey) {
                  const initialOrdered = sortByCooccurrence(
                    baseLinkableFolders,
                    tagModalFolderCooccurrence,
                  );
                  tagModalFolderOrderRef.current = {
                    key: orderKey,
                    orderMap: new Map(
                      initialOrdered.map((f, idx) => [f.id, idx]),
                    ),
                  };
                }
                const orderMap = tagModalFolderOrderRef.current.orderMap;
                const stableLinkableFolders = [...baseLinkableFolders].sort(
                  (a, b) =>
                    (orderMap.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
                    (orderMap.get(b.id) ?? Number.MAX_SAFE_INTEGER),
                );
                const linkedIds = new Set(editingTag.autoFolderIds ?? []);
                const linkedCount = stableLinkableFolders.filter((f) =>
                  linkedIds.has(f.id),
                ).length;
                const trimmedSearch = tagModalFolderSearch.trim();
                const filteredLinkableFolders = trimmedSearch
                  ? stableLinkableFolders.filter((f) =>
                      matchesOrgQuery(f.name, trimmedSearch),
                    )
                  : stableLinkableFolders;
                const exactFolder = trimmedSearch
                  ? stableLinkableFolders.find(
                      (f) =>
                        f.name.toLowerCase() === trimmedSearch.toLowerCase(),
                    ) ?? null
                  : null;

                return (
                  <div className="space-y-2.5 border-t border-[#26262C] pt-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F4F4F6]">
                          <FolderIcon className="h-3.5 w-3.5 text-[#3B82F6]" />
                          <span>自動追加先フォルダ</span>
                        </div>
                        <p className="mt-0.5 text-[10px] text-[#8E8E98]">
                          このタグを付けた瞬間に、選んだフォルダへ自動で分類されます（共起件数が多い順）
                        </p>
                      </div>
                      <span className="shrink-0 rounded-full border border-[#26262C] bg-[#0A0A0C] px-2 py-0.5 text-[10px] font-semibold text-[#93C5FD] tabular-nums">
                        {linkedCount}件選択
                      </span>
                    </div>

                    <OrgSearchInput
                      value={tagModalFolderSearch}
                      onChange={setTagModalFolderSearch}
                      placeholder="フォルダを検索・新規作成して関連付け..."
                    />

                    <div className="max-h-52 space-y-2 overflow-y-auto rounded-xl border border-[#26262C]/80 bg-[#0A0A0C]/70 p-2.5">
                      {filteredLinkableFolders.length > 0 && (
                        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                          {filteredLinkableFolders.map((folder) => {
                            const linked = linkedIds.has(folder.id);
                            const coCount =
                              tagModalFolderCooccurrence[folder.id] ?? 0;
                            return (
                              <button
                                key={folder.id}
                                type="button"
                                onClick={() =>
                                  void toggleTagAutoFolderLink(
                                    editingTag.id,
                                    folder.id,
                                  )
                                }
                                title={folder.name}
                                className={`flex items-center gap-2 rounded-xl border px-2.5 py-2 text-left text-[11px] font-medium transition ${
                                  linked
                                    ? 'border-[#3B82F6] bg-[#3B82F6]/20 text-[#F4F4F6]'
                                    : 'border-[#26262C] bg-[#141418] text-[#8E8E98] hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]'
                                }`}
                              >
                                <FolderIcon
                                  className="h-3.5 w-3.5 shrink-0 fill-current/15"
                                  style={{ color: folder.color }}
                                />
                                <span className="min-w-0 flex-1 truncate">
                                  {folder.name}
                                </span>
                                {coCount > 0 && (
                                  <span
                                    title={`#${editingTag.name} が付いていてこのフォルダに入っている件数: ${coCount}件`}
                                    className={`shrink-0 rounded-full px-1.5 py-0 text-[10px] tabular-nums ${
                                      linked
                                        ? 'bg-[#3B82F6]/30 text-[#BFDBFE]'
                                        : 'bg-[#26262C] text-[#A1A1AA]'
                                    }`}
                                  >
                                    {coCount}
                                  </span>
                                )}
                                {folder.autoVaultMedia && (
                                  <Lock className="h-2.5 w-2.5 shrink-0 text-[#10B981]" />
                                )}
                                {linked && (
                                  <Check className="h-3 w-3 shrink-0 text-[#3B82F6]" />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {trimmedSearch && !exactFolder && (
                        <button
                          type="button"
                          onClick={() => {
                            void (async () => {
                              try {
                                const created = await createFolder({
                                  accountId: tagAcc,
                                  name: trimmedSearch,
                                });
                                await toggleTagAutoFolderLink(
                                  editingTag.id,
                                  created.id,
                                );
                                setTagModalFolderSearch('');
                                onNotify(
                                  `フォルダ「${created.name}」を作成し関連付けました`,
                                );
                              } catch (err) {
                                onNotify(
                                  err instanceof Error
                                    ? err.message
                                    : 'フォルダ作成に失敗しました',
                                );
                              }
                            })();
                          }}
                          className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-[#3B82F6]/50 bg-[#3B82F6]/10 px-2.5 py-1.5 text-xs font-medium text-[#93C5FD] transition hover:bg-[#3B82F6]/20"
                        >
                          <Plus className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate">
                            「{trimmedSearch}」を新規作成して関連付け
                          </span>
                        </button>
                      )}

                      {filteredLinkableFolders.length === 0 && !trimmedSearch && (
                        <p className="py-3 text-center text-[11px] text-[#8E8E98]">
                          関連付け可能なフォルダがありません（上の欄から作成できます）
                        </p>
                      )}
                    </div>

                    {tagUnappliedCount > 0 && (
                      <button
                        type="button"
                        disabled={applyingLink}
                        onClick={() =>
                          void handleApplyExistingAutoFolders({
                            tagId: editingTag.id,
                          })
                        }
                        className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-[#10B981]/45 bg-[#10B981]/12 px-3 py-2 text-xs font-semibold text-[#6EE7B7] transition hover:bg-[#10B981]/20 disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" />
                        <span>
                          このタグが付いた既存ポスト {tagUnappliedCount}{' '}
                          件にも今すぐ反映
                        </span>
                      </button>
                    )}
                  </div>
                );
              })()}
            </div>

            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[#26262C] bg-[#0A0A0C]/60 px-5 py-2.5">
              <button
                type="button"
                onClick={() =>
                  setPendingDelete({ kind: 'tag', tag: editingTag })
                }
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium text-red-400 transition hover:bg-red-500/15"
              >
                <Trash2 className="h-3 w-3" />
                削除
              </button>
              <span className="text-[10px] text-[#8E8E98]">
                変更は自動保存されます（外側クリック・Escで閉じる）
              </span>
            </div>
          </div>
        </div>
      )}

      {smartDraft !== null && (
        <div
          onClick={() => setSmartDraft(null)}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        >
          <form
            ref={smartEditDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={
              smartDraft.id ? 'スマートフォルダを編集' : 'スマートフォルダを作成'
            }
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleSaveSmartDraft(e)}
            className="max-h-[85vh] w-full max-w-lg space-y-3.5 overflow-y-auto rounded-2xl border border-[#26262C] bg-[#141418] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#F4F4F6]">
                {smartDraft.id
                  ? 'スマートフォルダを編集'
                  : 'スマートフォルダを作成'}
              </h3>
              <button
                type="button"
                onClick={() => setSmartDraft(null)}
                aria-label="閉じる"
                className="rounded-lg p-1 text-[#8E8E98] hover:bg-[#26262C] hover:text-[#F4F4F6]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-[#8E8E98]">
                名前
              </label>
              <input
                ref={smartNameInputRef}
                type="text"
                value={smartDraft.name}
                onChange={(e) =>
                  setSmartDraft((prev) =>
                    prev ? { ...prev, name: e.target.value } : prev,
                  )
                }
                placeholder="例: Vault済みの高画質イラスト"
                className="w-full rounded-xl border border-[#26262C] bg-[#0A0A0C] px-3 py-2 text-xs text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-[#8E8E98]">
                検索クエリ（演算子対応）
              </label>
              <input
                type="text"
                value={smartDraft.query}
                onChange={(e) =>
                  setSmartDraft((prev) =>
                    prev ? { ...prev, query: e.target.value } : prev,
                  )
                }
                placeholder={
                  comiketEnabled
                    ? '例: has:vault -sent:comiket #イラスト'
                    : '例: has:vault has:media #イラスト'
                }
                className="w-full rounded-xl border border-[#26262C] bg-[#0A0A0C] px-3 py-2 text-xs text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold text-[#8E8E98]">
                メディア種別（複数選択でいずれかに一致）
              </label>
              <div className="flex flex-wrap gap-1.5">
                {SMART_MEDIA_OPTIONS.map((opt) => {
                  const selected = smartDraft.mediaTypes.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() =>
                        setSmartDraft((prev) => {
                          if (!prev) return prev;
                          const next = selected
                            ? prev.mediaTypes.filter((m) => m !== opt.id)
                            : [...prev.mediaTypes, opt.id];
                          return { ...prev, mediaTypes: next };
                        })
                      }
                      className={`rounded-lg border px-2.5 py-1 text-[11px] transition ${
                        selected
                          ? 'border-[#3B82F6] bg-[#3B82F6]/20 text-[#93C5FD]'
                          : 'border-[#26262C] bg-[#0A0A0C] text-[#8E8E98] hover:text-[#F4F4F6]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {targetAccountFolders.length > 0 && (
              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold text-[#8E8E98]">
                  フォルダ条件
                </label>
                <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
                  {targetAccountFolders.map((f) => {
                    const selected = smartDraft.folderIds.includes(f.id);
                    return (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() =>
                          setSmartDraft((prev) => {
                            if (!prev) return prev;
                            const next = selected
                              ? prev.folderIds.filter((id) => id !== f.id)
                              : [...prev.folderIds, f.id];
                            return { ...prev, folderIds: next };
                          })
                        }
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition ${
                          selected
                            ? 'border-[#3B82F6] bg-[#3B82F6]/20 text-[#93C5FD]'
                            : 'border-[#26262C] bg-[#0A0A0C] text-[#8E8E98]'
                        }`}
                      >
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: f.color }}
                        />
                        {f.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {targetAccountTags.length > 0 && (
              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold text-[#8E8E98]">
                  タグ条件
                </label>
                <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
                  {targetAccountTags.map((t) => {
                    const selected = smartDraft.tagIds.includes(t.id);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() =>
                          setSmartDraft((prev) => {
                            if (!prev) return prev;
                            const next = selected
                              ? prev.tagIds.filter((id) => id !== t.id)
                              : [...prev.tagIds, t.id];
                            return { ...prev, tagIds: next };
                          })
                        }
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition ${
                          selected
                            ? 'border-[#3B82F6] bg-[#3B82F6]/20 text-[#93C5FD]'
                            : 'border-[#26262C] bg-[#0A0A0C] text-[#8E8E98]'
                        }`}
                      >
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: t.color }}
                        />
                        #{t.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-[#8E8E98]">
                  開始日
                </label>
                <input
                  type="date"
                  value={smartDraft.dateFrom}
                  onChange={(e) =>
                    setSmartDraft((prev) =>
                      prev ? { ...prev, dateFrom: e.target.value } : prev,
                    )
                  }
                  className="w-full rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1.5 text-xs text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-[#8E8E98]">
                  終了日
                </label>
                <input
                  type="date"
                  value={smartDraft.dateTo}
                  onChange={(e) =>
                    setSmartDraft((prev) =>
                      prev ? { ...prev, dateTo: e.target.value } : prev,
                    )
                  }
                  className="w-full rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1.5 text-xs text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="flex cursor-pointer items-center justify-between rounded-xl border border-[#26262C] bg-[#0A0A0C] px-3 py-2 text-xs">
                <span>未整理のみ</span>
                <input
                  type="checkbox"
                  checked={smartDraft.unreviewedOnly}
                  onChange={(e) =>
                    setSmartDraft((prev) =>
                      prev
                        ? { ...prev, unreviewedOnly: e.target.checked }
                        : prev,
                    )
                  }
                  className="rounded border-[#26262C] bg-[#141418] text-[#3B82F6]"
                />
              </label>
              <label className="flex cursor-pointer items-center justify-between rounded-xl border border-[#26262C] bg-[#0A0A0C] px-3 py-2 text-xs">
                <span>Vault保存済のみ</span>
                <input
                  type="checkbox"
                  checked={smartDraft.vaultOnly}
                  onChange={(e) =>
                    setSmartDraft((prev) =>
                      prev ? { ...prev, vaultOnly: e.target.checked } : prev,
                    )
                  }
                  className="rounded border-[#26262C] bg-[#141418] text-[#10B981]"
                />
              </label>
            </div>

            {comiketEnabled && (
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-[#8E8E98]">
                  コミケ送信状態
                </label>
                <select
                  value={smartDraft.comiketSyncState}
                  onChange={(e) =>
                    setSmartDraft((prev) =>
                      prev
                        ? {
                            ...prev,
                            comiketSyncState: e.target.value as ComiketSyncFilter,
                          }
                        : prev,
                    )
                  }
                  className="w-full rounded-xl border border-[#26262C] bg-[#0A0A0C] px-3 py-2 text-xs text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
                >
                  <option value="all">すべて</option>
                  <option value="sent">送信済のみ</option>
                  <option value="unsent">未送信のみ</option>
                </select>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setSmartDraft(null)}
                className="rounded-xl px-3.5 py-2 text-xs font-medium text-[#8E8E98] hover:bg-[#26262C]"
              >
                キャンセル
              </button>
              <button
                type="submit"
                disabled={!smartDraft.name.trim()}
                className="inline-flex items-center gap-1 rounded-xl bg-[#3B82F6] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2563EB] disabled:opacity-40"
              >
                <Check className="h-3.5 w-3.5" />
                保存
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        title={
          pendingDelete?.kind === 'folder'
            ? `フォルダ「${pendingDelete.folder.name}」を削除しますか？`
            : pendingDelete?.kind === 'tag'
              ? `タグ「#${pendingDelete.tag.name}」を削除しますか？`
              : pendingDelete?.kind === 'smart'
                ? `スマートフォルダ「${pendingDelete.smartFolder.name}」を削除しますか？`
                : ''
        }
        description={
          pendingDelete?.kind === 'smart'
            ? '保存された検索条件が削除されます。ブックマーク自体は削除されません。'
            : 'このフォルダ・タグに分類されていたポスト自体は削除されず、分類の紐付けのみが解除されます。'
        }
        confirmLabel="削除する"
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );

  return (
    <div
      onClick={closeModal}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    >
      <div
        ref={drawerDialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="フォルダ・タグ管理"
        onClick={(e) => e.stopPropagation()}
        className="flex h-[78vh] w-[92vw] max-w-5xl flex-col overflow-hidden rounded-2xl border border-[#26262C] shadow-2xl"
      >
        {modalBody}
      </div>
    </div>
  );
}
