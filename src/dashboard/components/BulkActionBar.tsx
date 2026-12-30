import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Archive,
  CheckCircle2,
  CheckSquare,
  CircleDashed,
  EyeOff,
  Folder,
  FolderArchive,
  Loader2,
  Lock,
  Plus,
  RotateCcw,
  Tag as TagIcon,
  Ticket,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { PRESET_COLORS } from '../../db/organization';
import { COLOR_PICKER_ATTR, hasOpenColorPicker } from '../utils/modalStack';
import { matchesOrgQuery } from '../utils/orgSearch';
import type {
  RecommendedFolder,
  RecommendedTag,
} from '../utils/orgRecommendations';
import { TAG_SORT_OPTIONS } from '../utils/orgSort';
import {
  SmartRecommendationsStrip,
  type SmartRecChipItem,
} from './SmartRecommendationsStrip';
import { ColorWheelPicker } from './ColorWheelPicker';
import { OrgSearchInput } from './OrgSearchInput';
import { Tooltip } from './Tooltip';
import type {
  AccountBookmark,
  Folder as FolderType,
  Tag as TagType,
  TagSortMode,
} from '../../types';

interface BulkActionBarProps {
  selectedCount: number;
  visibleCount: number;
  selectedMediaTweetCount: number;
  allSelectedReviewed: boolean;
  isNonActiveView: boolean;
  isTrashView?: boolean;
  availableFolders: FolderType[];
  availableTags: TagType[];
  tagSortMode?: TagSortMode;
  onChangeTagSortMode?: (mode: TagSortMode) => void;
  assignedFolderIds?: string[];
  assignedTagIds?: string[];
  recommendedFolders?: RecommendedFolder[];
  recommendedTags?: RecommendedTag[];
  progressText: string | null;
  isBusy: boolean;
  isZipping?: boolean;
  comiketBusy?: boolean;
  comiketEnabled?: boolean;
  selectedComiketSentCount?: number;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onBulkVaultSave: () => void;
  onBulkSendComiket?: () => void;
  onBulkClearComiketFlag?: () => void;
  onBulkZipDownload: () => void;
  onBulkExport: () => void;
  onBulkAssignFolder: (folderId: string) => void;
  onBulkRemoveFolder?: (folderId: string) => void;
  onBulkCreateAndAssignFolder: (folderName: string, color?: string) => void;
  onBulkAssignTag: (tagId: string) => void;
  onBulkRemoveTag?: (tagId: string) => void;
  onBulkCreateAndAssignTag: (tagName: string, color?: string) => void;
  onBulkSetReviewed: (isReviewed: boolean) => void;
  onBulkSetStatus: (status: AccountBookmark['status']) => void;
  onRequestBulkDeleteLocal: () => void;
}

function IconActionButton({
  tooltip,
  disabled,
  onClick,
  className,
  children,
}: {
  tooltip: string;
  disabled?: boolean;
  onClick: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Tooltip label={tooltip} position="top">
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        aria-label={tooltip}
        className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition disabled:cursor-not-allowed disabled:opacity-40 ${
          className ??
          'border-[#26262C] bg-[#0A0A0C] text-[#F4F4F6] hover:border-[#3B82F6]/60 hover:bg-[#1A1A20]'
        }`}
      >
        {children}
      </button>
    </Tooltip>
  );
}

interface BulkOrgMenuConfig {
  title: string;
  headerRight?: ReactNode;
  groupByFolders?: FolderType[];
  placeholder: string;
  emptyMessage: string;
  inputValue: string;
  onInputChange: (val: string) => void;
  color: string;
  onColorChange: (color: string) => void;
  items: Array<{
    id: string;
    name: string;
    label: string;
    color: string;
    autoVaultMedia?: boolean;
    autoSendToComiket?: boolean;
    autoFolderIds?: string[];
  }>;
  recommendedItems?: SmartRecChipItem[];
  onApplyAllRecommended?: () => void;
  assignedIds: Set<string>;
  stripLeadingHash?: boolean;
  closeOnSelect?: boolean;
  onAssign: (id: string) => void;
  onRemove?: (id: string) => void;
  onCreateAndAssign: (name: string, color: string) => void;
  onCloseMenu: () => void;
  positionClassName: string;
}

function BulkOrgMenuPopover({ config }: { config: BulkOrgMenuConfig }) {
  const rawTrimmed = config.inputValue.trim();
  const trimmed = config.stripLeadingHash
    ? rawTrimmed.replace(/^#+/, '').trim()
    : rawTrimmed;
  const normalized = trimmed.toLowerCase();
  const exactMatch = trimmed
    ? config.items.find((item) => item.name.toLowerCase() === normalized) ?? null
    : null;

  const sortAssignedFirst = (list: BulkOrgMenuConfig['items']) =>
    [...list].sort((a, b) => {
      const aAssigned = config.assignedIds.has(a.id) ? 0 : 1;
      const bAssigned = config.assignedIds.has(b.id) ? 0 : 1;
      return aAssigned - bAssigned;
    });

  let matchingItems: BulkOrgMenuConfig['items'] = [];
  let assignedOtherItems: BulkOrgMenuConfig['items'] = [];
  if (!trimmed) {
    matchingItems = sortAssignedFirst(config.items);
  } else {
    const matched: BulkOrgMenuConfig['items'] = [];
    const assignedOther: BulkOrgMenuConfig['items'] = [];
    for (const item of config.items) {
      if (matchesOrgQuery(item.name, trimmed)) {
        matched.push(item);
      } else if (config.assignedIds.has(item.id)) {
        assignedOther.push(item);
      }
    }
    matchingItems = sortAssignedFirst(matched);
    assignedOtherItems = assignedOther;
  }

  const hasQueryMatch = !trimmed || matchingItems.length > 0;
  const canCreate = Boolean(trimmed) && !exactMatch;
  const shouldCloseOnSelect = config.closeOnSelect ?? true;

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!trimmed) return;
    if (exactMatch) {
      if (config.assignedIds.has(exactMatch.id) && config.onRemove) {
        config.onRemove(exactMatch.id);
      } else {
        config.onAssign(exactMatch.id);
        if (shouldCloseOnSelect) config.onCloseMenu();
      }
    } else {
      config.onCreateAndAssign(trimmed, config.color);
      if (shouldCloseOnSelect) config.onCloseMenu();
    }
    config.onInputChange('');
  };

  const renderChip = (
    item: BulkOrgMenuConfig['items'][number],
    assigned: boolean,
    keyPrefix = 'flat',
  ) => (
    <button
      key={`${keyPrefix}::${item.id}`}
      type="button"
      onClick={() => {
        if (assigned && config.onRemove) {
          config.onRemove(item.id);
        } else {
          config.onAssign(item.id);
          if (shouldCloseOnSelect) config.onCloseMenu();
        }
      }}
      className={`group/chip inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
        assigned
          ? 'border-[#3B82F6] bg-[#3B82F6]/20 text-[#F4F4F6] hover:border-red-500/50 hover:bg-red-500/10'
          : 'border-[#26262C] bg-[#141418] text-[#8E8E98] hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]'
      }`}
    >
      <span
        className="h-2 w-2 shrink-0 rounded-full"
        style={{ backgroundColor: item.color }}
      />
      <span className="max-w-[180px] truncate">{item.label}</span>
      {item.autoVaultMedia && (
        <Lock className="h-2.5 w-2.5 shrink-0 text-[#10B981]" />
      )}
      {item.autoSendToComiket && (
        <Ticket className="h-2.5 w-2.5 shrink-0 text-[#3B82F6]" />
      )}
      {assigned && config.onRemove && (
        <X className="h-3 w-3 shrink-0 text-[#8E8E98] group-hover/chip:text-red-400" />
      )}
    </button>
  );

  const groupedMatchingItems = (() => {
    if (!config.groupByFolders || matchingItems.length === 0) return null;
    const folderIds = new Set(config.groupByFolders.map((f) => f.id));
    const byFolderId = new Map<string, BulkOrgMenuConfig['items']>();
    for (const f of config.groupByFolders) {
      byFolderId.set(f.id, []);
    }
    const unlinked: BulkOrgMenuConfig['items'] = [];
    for (const item of matchingItems) {
      const matched = Array.from(
        new Set((item.autoFolderIds ?? []).filter((fid) => folderIds.has(fid))),
      );
      if (matched.length === 0) {
        unlinked.push(item);
      } else {
        for (const fid of matched) {
          byFolderId.get(fid)?.push(item);
        }
      }
    }
    const groups: Array<{
      key: string;
      folder: FolderType | null;
      label: string;
      items: BulkOrgMenuConfig['items'];
    }> = [];
    for (const f of config.groupByFolders) {
      const groupItems = byFolderId.get(f.id);
      if (groupItems && groupItems.length > 0) {
        groups.push({
          key: f.id,
          folder: f,
          label: f.name,
          items: groupItems,
        });
      }
    }
    if (unlinked.length > 0) {
      groups.push({
        key: '__unlinked__',
        folder: null,
        label: '未関連付け',
        items: unlinked,
      });
    }
    return groups;
  })();

  return (
    <div
      data-app-popover="true"
      className={`absolute left-1/2 z-50 w-72 max-w-[calc(100vw-2rem)] -translate-x-1/2 space-y-2 rounded-xl border border-[#26262C] bg-[#141418] p-2.5 shadow-2xl ${config.positionClassName}`}
    >
      <div className="flex items-center justify-between gap-2 px-0.5 text-[11px] font-semibold text-[#8E8E98]">
        <span className="truncate">{config.title}</span>
        <div className="flex shrink-0 items-center gap-1.5">
          {config.headerRight}
          <span>
            {config.assignedIds.size > 0
              ? `${config.assignedIds.size} / ${config.items.length}`
              : `${config.items.length}件`}
          </span>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="flex items-center gap-1.5">
        <OrgSearchInput
          value={config.inputValue}
          onChange={config.onInputChange}
          placeholder={config.placeholder}
        />

        <ColorWheelPicker
          value={config.color}
          onChange={config.onColorChange}
          size="xs"
        />
        <button
          type="submit"
          aria-disabled={!canCreate}
          onMouseDown={(e) => e.preventDefault()}
          title="新規作成して追加"
          className={`inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#3B82F6] px-2.5 py-1.5 text-xs font-medium text-white transition ${
            canCreate ? 'hover:bg-[#2563EB]' : 'cursor-not-allowed opacity-40'
          }`}
        >
          <Plus className="h-3.5 w-3.5" />
          作成
        </button>
      </form>

      <div
        className={`${
          groupedMatchingItems ? 'max-h-60' : 'max-h-48'
        } space-y-2 overflow-y-auto rounded-lg border border-[#26262C]/80 bg-[#0A0A0C] p-2`}
      >
        {!trimmed &&
          config.recommendedItems &&
          config.recommendedItems.length > 0 && (
            <SmartRecommendationsStrip
              title="おすすめ"
              items={config.recommendedItems}
              onApplyAll={config.onApplyAllRecommended}
              compact
            />
          )}
        {groupedMatchingItems ? (
          <div className="space-y-2">
            {groupedMatchingItems.map((group) => (
              <div
                key={group.key}
                className="space-y-1.5 rounded-lg border border-[#26262C]/70 bg-[#141418]/45 p-1.5"
              >
                <div className="flex items-center gap-1.5 text-[10px] font-semibold text-[#A1A1AA]">
                  <Folder
                    className="h-3 w-3 shrink-0 fill-current/15"
                    style={{ color: group.folder?.color ?? '#8E8E98' }}
                  />
                  <span className="min-w-0 flex-1 truncate">{group.label}</span>
                  <span className="text-[10px] font-normal text-[#71717A] tabular-nums">
                    {group.items.length}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {group.items.map((item) =>
                    renderChip(item, config.assignedIds.has(item.id), group.key),
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          matchingItems.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {matchingItems.map((item) =>
                renderChip(item, config.assignedIds.has(item.id)),
              )}
            </div>
          )
        )}

        {!hasQueryMatch && canCreate && (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => handleSubmit()}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-[#3B82F6]/50 bg-[#3B82F6]/10 px-2.5 py-2 text-xs font-medium text-[#93C5FD] transition hover:bg-[#3B82F6]/20"
          >
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: config.color }}
            />
            <Plus className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">「{trimmed}」を新規作成して追加</span>
          </button>
        )}

        {assignedOtherItems.length > 0 && (
          <div className="space-y-1 border-t border-[#26262C]/80 pt-1.5">
            <div className="text-[10px] font-medium text-[#8E8E98]">
              付与済み
            </div>
            <div className="flex flex-wrap gap-1.5">
              {assignedOtherItems.map((item) => renderChip(item, true))}
            </div>
          </div>
        )}

        {matchingItems.length === 0 &&
          assignedOtherItems.length === 0 &&
          !canCreate && (
            <p className="py-2 text-center text-[11px] text-[#8E8E98]">
              {config.emptyMessage}
            </p>
          )}
      </div>
    </div>
  );
}

export function BulkActionBar({
  selectedCount,
  visibleCount,
  selectedMediaTweetCount,
  allSelectedReviewed,
  isNonActiveView,
  isTrashView = false,
  availableFolders,
  availableTags,
  tagSortMode = 'custom',
  onChangeTagSortMode,
  assignedFolderIds = [],
  assignedTagIds = [],
  recommendedFolders = [],
  recommendedTags = [],
  progressText,
  isBusy,
  isZipping = false,
  comiketBusy = false,
  comiketEnabled = false,
  selectedComiketSentCount = 0,
  onSelectAll,
  onClearSelection,
  onBulkVaultSave,
  onBulkSendComiket,
  onBulkClearComiketFlag,
  onBulkZipDownload,
  onBulkExport,
  onBulkAssignFolder,
  onBulkRemoveFolder,
  onBulkCreateAndAssignFolder,
  onBulkAssignTag,
  onBulkRemoveTag,
  onBulkCreateAndAssignTag,
  onBulkSetReviewed,
  onBulkSetStatus,
  onRequestBulkDeleteLocal,
}: BulkActionBarProps) {
  const [openMenu, setOpenMenu] = useState<'folder' | 'tag' | null>(null);
  const [folderInput, setFolderInput] = useState('');
  const [folderColor, setFolderColor] = useState<string>(PRESET_COLORS[0]);
  const [tagInput, setTagInput] = useState('');
  const [tagColor, setTagColor] = useState<string>(PRESET_COLORS[1]);
  const folderMenuRef = useRef<HTMLDivElement | null>(null);
  const tagMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (selectedCount === 0) {
      setOpenMenu(null);
      setFolderInput('');
      setTagInput('');
    }
  }, [selectedCount]);

  useEffect(() => {
    if (!openMenu) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (
        target instanceof Element &&
        target.closest(`[${COLOR_PICKER_ATTR}="true"]`)
      ) {
        return;
      }
      const activeContainer =
        openMenu === 'folder' ? folderMenuRef.current : tagMenuRef.current;
      if (activeContainer && !activeContainer.contains(target)) {
        setOpenMenu(null);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        if (hasOpenColorPicker()) return;
        setOpenMenu(null);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openMenu]);

  if (selectedCount === 0) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-5 z-40 flex justify-center px-4">
      <div className="pointer-events-auto relative grid w-fit max-w-[calc(100vw-2rem)] grid-cols-[1fr_auto_1fr] items-center gap-2 rounded-2xl border border-[#3B82F6]/40 bg-[#141418]/95 px-3 py-2 shadow-2xl backdrop-blur-md">
        {/* 左グループ（右寄せ：タグボタンの左側に配置） */}
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <span className="px-1 text-xs font-semibold whitespace-nowrap text-[#F4F4F6] tabular-nums">
            {selectedCount}件選択中
          </span>

          {progressText && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#3B82F6]/15 px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap text-[#93C5FD]">
              <Loader2 className="h-3 w-3 animate-spin" />
              {progressText}
            </span>
          )}

          <div className="h-4 w-px bg-[#26262C]" />

          {selectedCount < visibleCount && (
            <IconActionButton
              tooltip={`表示中を全選択 (${visibleCount})`}
              disabled={isBusy}
              onClick={onSelectAll}
            >
              <CheckSquare className="h-3.5 w-3.5" />
            </IconActionButton>
          )}

          <IconActionButton
            tooltip={allSelectedReviewed ? '未整理にする' : '整理済みにする'}
            disabled={isBusy}
            onClick={() => onBulkSetReviewed(!allSelectedReviewed)}
            className={
              allSelectedReviewed
                ? 'border-[#26262C] bg-[#0A0A0C] text-[#8E8E98] hover:border-[#3B82F6]/60 hover:text-[#F4F4F6]'
                : 'border-[#10B981]/50 bg-[#10B981]/15 text-[#10B981] hover:bg-[#10B981]/25'
            }
          >
            {allSelectedReviewed ? (
              <CircleDashed className="h-3.5 w-3.5" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5" />
            )}
          </IconActionButton>

          <IconActionButton
            tooltip={
              isZipping
                ? 'クリックでメディアZIP作成を中止'
                : 'メディアZIPダウンロード'
            }
            disabled={isZipping ? false : isBusy || selectedMediaTweetCount === 0}
            onClick={onBulkZipDownload}
            className={
              isZipping
                ? 'border-rose-500/60 bg-rose-500/20 text-rose-300 hover:bg-rose-500/30'
                : 'border-[#3B82F6]/60 bg-[#3B82F6]/20 text-[#93C5FD] hover:bg-[#3B82F6]/30'
            }
          >
            {isZipping ? (
              <X className="h-3.5 w-3.5" />
            ) : (
              <FolderArchive className="h-3.5 w-3.5" />
            )}
          </IconActionButton>

          <IconActionButton
            tooltip="選択をエクスポート (CSV / JSON)"
            disabled={isBusy}
            onClick={onBulkExport}
          >
            <Upload className="h-3.5 w-3.5" />
          </IconActionButton>

          <div className="mx-0.5 hidden h-4 w-px bg-[#26262C] sm:block" />

          <div ref={folderMenuRef} className="relative">
            <IconActionButton
              tooltip="フォルダに追加"
              disabled={isBusy}
              onClick={() =>
                setOpenMenu((prev) => (prev === 'folder' ? null : 'folder'))
              }
            >
              <Folder className="h-3.5 w-3.5 text-[#3B82F6]" />
            </IconActionButton>

            {openMenu === 'folder' && (
              <BulkOrgMenuPopover
                config={{
                  title: '一括でフォルダに追加',
                  placeholder: '検索 / 新規フォルダ名...',
                  emptyMessage: 'フォルダがありません',
                  inputValue: folderInput,
                  onInputChange: setFolderInput,
                  color: folderColor,
                  onColorChange: setFolderColor,
                  items: availableFolders.map((f) => ({
                    id: f.id,
                    name: f.name,
                    label: f.name,
                    color: f.color,
                    autoVaultMedia: f.autoVaultMedia,
                    autoSendToComiket: comiketEnabled && f.autoSendToComiket,
                  })),
                  recommendedItems: recommendedFolders
                    .filter((r) => !assignedFolderIds.includes(r.folder.id))
                    .map(({ folder, tier, reason, detail, source }) => ({
                      id: folder.id,
                      kind: 'folder' as const,
                      label: folder.name,
                      color: folder.color,
                      tier,
                      reason,
                      detail,
                      source,
                      autoVaultMedia: folder.autoVaultMedia,
                      onClick: () => {
                        onBulkAssignFolder(folder.id);
                        setOpenMenu(null);
                      },
                    })),
                  onApplyAllRecommended: () => {
                    for (const r of recommendedFolders) {
                      if (!assignedFolderIds.includes(r.folder.id)) {
                        onBulkAssignFolder(r.folder.id);
                      }
                    }
                    setOpenMenu(null);
                  },
                  assignedIds: new Set(assignedFolderIds),
                  onAssign: onBulkAssignFolder,
                  onRemove: onBulkRemoveFolder,
                  onCreateAndAssign: onBulkCreateAndAssignFolder,
                  onCloseMenu: () => setOpenMenu(null),
                  positionClassName: 'bottom-12',
                }}
              />
            )}
          </div>
        </div>

        {/* 中央：タグボタン（常にバー＝画面の真ん中） */}
        <div
          ref={tagMenuRef}
          className="relative flex items-center justify-center px-1"
        >
          <Tooltip label="タグを付与" position="top">
            <button
              type="button"
              disabled={isBusy}
              onClick={() =>
                setOpenMenu((prev) => (prev === 'tag' ? null : 'tag'))
              }
              aria-label="タグを付与"
              className="-my-3.5 inline-flex h-12 w-12 items-center justify-center rounded-full border-2 border-[#60A5FA]/70 bg-[#3B82F6] text-white shadow-xl ring-4 ring-[#141418] transition hover:scale-105 hover:bg-[#2563EB] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <TagIcon className="h-5 w-5" />
            </button>
          </Tooltip>

          {openMenu === 'tag' && (
            <BulkOrgMenuPopover
              config={{
                title: '一括でタグを付与',
                headerRight: onChangeTagSortMode ? (
                  <select
                    value={tagSortMode}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) =>
                      onChangeTagSortMode(e.target.value as TagSortMode)
                    }
                    aria-label="タグ並び替え"
                    className="rounded border border-[#26262C] bg-[#0A0A0C] px-1.5 py-0.5 text-[10px] font-medium text-[#F4F4F6] outline-none focus:border-[#3B82F6]"
                  >
                    {TAG_SORT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                ) : undefined,
                groupByFolders:
                  tagSortMode === 'by_folder' ? availableFolders : undefined,
                placeholder: '検索 / 新規タグ名...',
                emptyMessage: 'タグがありません',
                inputValue: tagInput,
                onInputChange: setTagInput,
                color: tagColor,
                onColorChange: setTagColor,
                items: availableTags.map((t) => ({
                  id: t.id,
                  name: t.name,
                  label: `#${t.name}`,
                  color: t.color,
                  autoFolderIds: t.autoFolderIds,
                })),
                recommendedItems: recommendedTags
                  .filter((r) => !assignedTagIds.includes(r.tag.id))
                  .map(({ tag, tier, reason, detail, source }) => ({
                    id: tag.id,
                    kind: 'tag' as const,
                    label: `#${tag.name}`,
                    color: tag.color,
                    tier,
                    reason,
                    detail,
                    source,
                    onClick: () => onBulkAssignTag(tag.id),
                  })),
                onApplyAllRecommended: () => {
                  for (const r of recommendedTags) {
                    if (!assignedTagIds.includes(r.tag.id)) {
                      onBulkAssignTag(r.tag.id);
                    }
                  }
                },
                assignedIds: new Set(assignedTagIds),
                stripLeadingHash: true,
                closeOnSelect: false,
                onAssign: onBulkAssignTag,
                onRemove: onBulkRemoveTag,
                onCreateAndAssign: onBulkCreateAndAssignTag,
                onCloseMenu: () => setOpenMenu(null),
                positionClassName: 'bottom-14',
              }}
            />
          )}
        </div>

        {/* 右グループ（左寄せ：タグボタンの右側に配置） */}
        <div className="flex flex-wrap items-center justify-start gap-1.5">
          <IconActionButton
            tooltip="Vault保存"
            disabled={isBusy || selectedMediaTweetCount === 0}
            onClick={onBulkVaultSave}
            className="border-[#10B981]/50 bg-[#10B981]/15 text-[#10B981] hover:bg-[#10B981]/25"
          >
            <Lock className="h-3.5 w-3.5" />
          </IconActionButton>

          {comiketEnabled && onBulkSendComiket && (
            <IconActionButton
              tooltip={
                comiketBusy
                  ? 'クリックでコミケツール送信を中止'
                  : '選択中をコミケツールへ送信'
              }
              disabled={comiketBusy ? false : isBusy}
              onClick={onBulkSendComiket}
              className={
                comiketBusy
                  ? 'border-rose-500/60 bg-rose-500/20 text-rose-300 hover:bg-rose-500/30'
                  : 'border-[#10B981]/50 bg-[#10B981]/15 text-[#10B981] hover:bg-[#10B981]/25'
              }
            >
              {comiketBusy ? (
                <X className="h-3.5 w-3.5" />
              ) : (
                <Ticket className="h-3.5 w-3.5" />
              )}
            </IconActionButton>
          )}

          {comiketEnabled &&
            onBulkClearComiketFlag &&
            selectedComiketSentCount > 0 && (
              <IconActionButton
                tooltip={`選択中のコミケ送信済みフラグを解除 (${selectedComiketSentCount}件)`}
                disabled={isBusy}
                onClick={onBulkClearComiketFlag}
                className="border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/25"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </IconActionButton>
            )}

          <div className="mx-0.5 hidden h-4 w-px bg-[#26262C] sm:block" />

          {isNonActiveView ? (
            <IconActionButton
              tooltip="一覧に戻す（復元）"
              disabled={isBusy}
              onClick={() => onBulkSetStatus('active')}
              className="border-[#10B981]/50 bg-[#10B981]/15 text-[#10B981] hover:bg-[#10B981]/25"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </IconActionButton>
          ) : (
            <>
              <IconActionButton
                tooltip="アーカイブ"
                disabled={isBusy}
                onClick={() => onBulkSetStatus('archived')}
                className="border-[#26262C] bg-[#0A0A0C] text-[#8E8E98] hover:border-amber-500/50 hover:text-amber-300"
              >
                <Archive className="h-3.5 w-3.5" />
              </IconActionButton>
              <IconActionButton
                tooltip="非表示にする"
                disabled={isBusy}
                onClick={() => onBulkSetStatus('hidden')}
                className="border-[#26262C] bg-[#0A0A0C] text-[#8E8E98] hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]"
              >
                <EyeOff className="h-3.5 w-3.5" />
              </IconActionButton>
            </>
          )}

          <IconActionButton
            tooltip={isTrashView ? '完全に削除' : 'ゴミ箱へ移動'}
            disabled={isBusy}
            onClick={onRequestBulkDeleteLocal}
            className="border-[#26262C] bg-[#0A0A0C] text-[#8E8E98] hover:border-red-500/50 hover:text-red-400"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </IconActionButton>

          <IconActionButton
            tooltip="選択解除"
            disabled={isBusy}
            onClick={onClearSelection}
            className="ml-2 border-red-500/45 bg-red-500/15 text-red-400 hover:border-red-500/70 hover:bg-red-500/25 hover:text-red-300"
          >
            <X className="h-4 w-4" />
          </IconActionButton>
        </div>
      </div>
    </div>
  );
}
