import { startTransition, useEffect, useRef, useState } from "react";
import {
  ArrowDownUp,
  ChevronDown,
  Columns3,
  Folder,
  HardDrive,
  HelpCircle,
  LayoutGrid,
  LayoutList,
  RefreshCw,
  Search,
  Settings,
  Tag,
  Users,
  X,
  Zap,
} from "lucide-react";
import { useDashboardStore } from "../store/useDashboardStore";
import { hasOpenColorPicker } from "../utils/modalStack";
import { HeaderMediaFilters } from "./HeaderMediaFilters";
import { Tooltip } from "./Tooltip";
import type { ComiketHealthResult } from "../../background/comiketBridge";
import type { Account, LayoutMode, Tag as TagModel } from "../../types";

export interface CandidateTagItem {
  tag: TagModel;
  count: number;
}

function estimateTextPx(text: string): number {
  let w = 0;
  for (let i = 0; i < text.length; i += 1) {
    w += text.charCodeAt(i) > 0x7f ? 12.2 : 7.2;
  }
  return w;
}

const SEARCH_OPERATOR_EXAMPLES: Array<{ syntax: string; desc: string }> = [
  { syntax: "A OR B", desc: "いずれかに一致 (AND / 空白で両方一致)" },
  { syntax: "(A OR B) C", desc: "括弧でグルーピング (-(...) でグループ除外)" },
  { syntax: '"完全一致"', desc: "フレーズ検索" },
  { syntax: "-除外ワード", desc: "指定語・演算子を除外" },
  { syntax: "@username", desc: "投稿者ハンドル指定 (from: も可)" },
  { syntax: "#tag", desc: "タグ / ハッシュタグ (tag: は付与タグのみ)" },
  { syntax: "folder:フォルダ名", desc: "所属フォルダ名で絞り込み" },
  {
    syntax: "has:media",
    desc: "メディアあり (photo/video/gif/vault/note/quote/link/thread)",
  },
  {
    syntax: "is:unreviewed",
    desc: "未整理のみ (reviewed/quote/vault/archived/hidden)",
  },
  { syntax: "after:2026-11-01", desc: "指定日以降の投稿 (before: で以前)" },
  {
    syntax: "sent:comiket",
    desc: "コミケツール送信済 (-sent:comiket で未送信)",
  },
];

interface HeaderProps {
  accounts: Account[];
  resolvedAccountId: string | null;
  filteredCount: number;
  folderCount: number;
  tagCount: number;
  smartFolderCount: number;
  tagMap: Map<string, TagModel>;
  candidateTags: CandidateTagItem[];
  showTagBar: boolean;
  archivedCount: number;
  hiddenCount: number;
  showMonthHeaders: boolean;
  onToggleShowMonthHeaders: () => void;
  folderSyncEnabled: boolean;
  folderSyncBusy: boolean;
  onTriggerFolderSync: () => void;
  comiketEnabled: boolean;
  comiketHealth: ComiketHealthResult | null;
  comiketHealthBusy?: boolean;
  onRefreshComiketHealth?: () => void;
  onOpenExportImport: () => void;
  onSyncFromX: () => void;
  onOpenTutorial: () => void;
}

export function Header({
  accounts,
  resolvedAccountId,
  filteredCount,
  folderCount,
  tagCount,
  smartFolderCount,
  tagMap,
  candidateTags,
  showTagBar,
  archivedCount,
  hiddenCount,
  showMonthHeaders,
  onToggleShowMonthHeaders,
  folderSyncEnabled,
  folderSyncBusy,
  onTriggerFolderSync,
  comiketEnabled,
  comiketHealth,
  comiketHealthBusy = false,
  onRefreshComiketHealth,
  onOpenExportImport,
  onSyncFromX,
  onOpenTutorial,
}: HeaderProps) {
  const {
    accountScope,
    setAccountScope,
    layoutMode,
    setLayoutMode,
    searchQuery,
    setSearchQuery,
    setSettingsModalOpen,
    setActiveTab,
    setViewStatusMode,
    clearFolderFilters,
    clearTagFilters,
    toggleTagFilter,
    activeDrawer,
    toggleDrawer,
    selectedFolderIds,
    selectedTagIds,
    activeSmartFolderId,
    resetFilters,
  } = useDashboardStore();

  const [menuOpen, setMenuOpen] = useState(false);
  const [searchHelpOpen, setSearchHelpOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchHelpRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchClearBtnRef = useRef<HTMLButtonElement>(null);
  const searchComposingRef = useRef(false);
  const prevSearchQueryRef = useRef(searchQuery);
  const innerRowRef = useRef<HTMLDivElement>(null);
  const searchGroupRef = useRef<HTMLDivElement>(null);
  const rightControlsRef = useRef<HTMLDivElement>(null);

  const syncSearchClearButton = (hasText: boolean) => {
    const btn = searchClearBtnRef.current;
    if (!btn) return;
    if (hasText) {
      btn.classList.remove("pointer-events-none", "opacity-0");
      btn.classList.add("opacity-100");
      btn.tabIndex = 0;
      btn.setAttribute("aria-hidden", "false");
    } else {
      btn.classList.remove("opacity-100");
      btn.classList.add("pointer-events-none", "opacity-0");
      btn.tabIndex = -1;
      btn.setAttribute("aria-hidden", "true");
    }
  };

  useEffect(() => {
    if (prevSearchQueryRef.current === searchQuery) return;
    prevSearchQueryRef.current = searchQuery;
    const el = searchInputRef.current;
    if (!el) return;
    if (searchQuery === "") {
      searchComposingRef.current = false;
      if (el.value !== "") {
        el.value = "";
      }
      syncSearchClearButton(false);
    } else if (!searchComposingRef.current && el.value !== searchQuery) {
      el.value = searchQuery;
      syncSearchClearButton(true);
    }
  }, [searchQuery]);
  const [tagBandMetrics, setTagBandMetrics] = useState({
    leftOffset: 0,
    baseWidth: 0,
    innerContentWidth: 0,
    rightControlsWidth: 0,
    isWideLayout: false,
  });

  useEffect(() => {
    const inner = innerRowRef.current;
    const searchGroup = searchGroupRef.current;
    const rightControls = rightControlsRef.current;
    if (!inner || !searchGroup) return;

    const update = () => {
      const innerRect = inner.getBoundingClientRect();
      const searchRect = searchGroup.getBoundingClientRect();
      const rightRect = rightControls?.getBoundingClientRect();
      const style = window.getComputedStyle(inner);
      const padLeft = parseFloat(style.paddingLeft) || 0;
      const padRight = parseFloat(style.paddingRight) || 0;
      const innerContentWidth = Math.max(
        0,
        innerRect.width - padLeft - padRight,
      );
      setTagBandMetrics({
        leftOffset: Math.max(0, searchRect.left - (innerRect.left + padLeft)),
        baseWidth: Math.max(0, searchRect.width),
        innerContentWidth,
        rightControlsWidth: rightRect ? Math.max(0, rightRect.width) : 0,
        isWideLayout:
          window.innerWidth >= 768 && innerContentWidth > searchRect.width + 24,
      });
    };

    update();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(inner);
    observer.observe(searchGroup);
    if (rightControls) {
      observer.observe(rightControls);
    }
    return () => observer.disconnect();
  }, [showTagBar]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
      if (
        searchHelpRef.current &&
        !searchHelpRef.current.contains(e.target as Node)
      ) {
        setSearchHelpOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    if (!searchHelpOpen && !menuOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        if (hasOpenColorPicker()) return;
        setSearchHelpOpen(false);
        setMenuOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [searchHelpOpen, menuOpen]);

  const currentAccount =
    accounts.find((a) => a.id === resolvedAccountId) ?? null;

  const accountButtonLabel =
    accountScope.mode === "all"
      ? `すべて統合 (${accounts.length})`
      : accountScope.mode === "account"
        ? currentAccount
          ? `@${currentAccount.handle || currentAccount.id}`
          : "アカウント選択"
        : currentAccount
          ? `@${currentAccount.handle || currentAccount.id}`
          : "現在のアカウント";

  const layoutOptions: Array<{
    mode: LayoutMode;
    label: string;
    icon: typeof Columns3;
  }> = [
    { mode: "masonry", label: "自由グリッド", icon: Columns3 },
    { mode: "grid", label: "グリッド", icon: LayoutGrid },
    { mode: "list", label: "リスト", icon: LayoutList },
  ];

  const handleBrandClick = () => {
    setActiveTab("bookmarks");
    setViewStatusMode("normal");
    clearFolderFilters();
    clearTagFilters();
    resetFilters();
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const appendSearchOperator = (syntax: string) => {
    const base = searchQuery.trimEnd();
    setSearchQuery(base ? `${base} ${syntax}` : syntax);
    setSearchHelpOpen(false);
  };

  const selectedTagObjects = selectedTagIds
    .map((tid) => tagMap.get(tid))
    .filter((tag): tag is TagModel => tag !== undefined);

  const reservedRightWidth =
    tagBandMetrics.isWideLayout && tagBandMetrics.rightControlsWidth > 0
      ? tagBandMetrics.rightControlsWidth + 12
      : 0;
  const availableRowWidth =
    tagBandMetrics.innerContentWidth > 0
      ? Math.max(0, tagBandMetrics.innerContentWidth - reservedRightWidth)
      : 1024;
  const maxAllowedTagWidth = availableRowWidth;
  const rowMaxWidth =
    tagBandMetrics.innerContentWidth > 0 ? maxAllowedTagWidth : 640;
  const GAP_PX = 6;

  const selectedItemWidths = selectedTagObjects.map(
    (tag) => estimateTextPx(tag.name) + 50,
  );
  if (selectedTagObjects.length > 0) {
    selectedItemWidths.push(68);
  }

  let lineCount = 1;
  let currentLineWidth = 0;
  for (const w of selectedItemWidths) {
    const needed = currentLineWidth === 0 ? w : GAP_PX + w;
    if (currentLineWidth > 0 && currentLineWidth + needed > rowMaxWidth) {
      lineCount += 1;
      currentLineWidth = w;
    } else {
      currentLineWidth += needed;
    }
  }

  const dividerWidth = selectedTagObjects.length > 0 ? 18 : 0;
  const remainingWidthOnLastLine = Math.max(
    0,
    rowMaxWidth - currentLineWidth - dividerWidth - 12,
  );

  const visibleCandidates: CandidateTagItem[] = [];
  let estimatedCandidateWidth = 0;
  for (const entry of candidateTags) {
    const pillWidth =
      estimateTextPx(entry.tag.name) + estimateTextPx(String(entry.count)) + 54;
    const needed =
      visibleCandidates.length > 0 ? GAP_PX + pillWidth : pillWidth;
    if (estimatedCandidateWidth + needed <= remainingWidthOnLastLine) {
      visibleCandidates.push(entry);
      estimatedCandidateWidth += needed;
    } else {
      break;
    }
  }

  const estimatedLastLineWidth =
    currentLineWidth +
    (visibleCandidates.length > 0 ? dividerWidth + estimatedCandidateWidth : 0);
  const baseForTag =
    tagBandMetrics.baseWidth > 0
      ? Math.min(tagBandMetrics.baseWidth, maxAllowedTagWidth)
      : Math.min(672, maxAllowedTagWidth);
  const computedTagWidth =
    lineCount > 1
      ? maxAllowedTagWidth
      : tagBandMetrics.baseWidth > 0
        ? Math.min(
            maxAllowedTagWidth,
            Math.max(baseForTag, estimatedLastLineWidth + 6),
          )
        : Math.min(672, maxAllowedTagWidth);
  const tagOverflowWidth = Math.max(0, computedTagWidth - baseForTag);
  const tagMarginLeft =
    lineCount === 1 && tagBandMetrics.isWideLayout
      ? Math.min(
          Math.max(0, tagBandMetrics.leftOffset - tagOverflowWidth / 2),
          Math.max(0, availableRowWidth - computedTagWidth),
        )
      : 0;

  return (
    <header className="relative z-50 border-b border-[#26262C] bg-[#0A0A0C]/95 backdrop-blur-md">
      <div
        ref={innerRowRef}
        className="mx-auto flex max-w-[1680px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6"
      >
        {/* 左：ブランドロゴ */}
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={handleBrandClick}
            className="flex items-center gap-2.5 rounded-lg py-0.5 pr-1 text-left transition hover:opacity-90"
          >
            <div
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px]"
              style={{
                background:
                  "linear-gradient(140deg, #3b82f6 0%, #2563eb 55%, #10b981 100%)",
                boxShadow:
                  "inset 0 0 0 1px rgba(255, 255, 255, 0.18), 0 4px 14px rgba(59, 130, 246, 0.35)",
              }}
            >
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M6 4.5C6 3.67157 6.67157 3 7.5 3H16.5C17.3284 3 18 3.67157 18 4.5V20.2C18 20.84 17.27 21.21 16.75 20.83L12 17.35L7.25 20.83C6.73 21.21 6 20.84 6 20.2V4.5Z"
                  fill="#ffffff"
                  fillOpacity="0.96"
                />
                <path
                  d="M9.4 9.5L11.2 11.3L14.9 7.6"
                  stroke="#1d4ed8"
                  strokeWidth="2.25"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[15px] font-extrabold tracking-tight text-[#F4F4F6]">
                MarkVault{" "}
                <span className="bg-gradient-to-r from-[#60a5fa] to-[#34d399] bg-clip-text text-transparent">
                  X
                </span>
              </span>
            </div>
          </button>
        </div>

        {/* 中央：角丸インクリメンタル検索バー + フォルダ/タグ/スマートショートカット */}
        <div
          ref={searchGroupRef}
          data-tutorial-id="search-and-org"
          className="order-3 flex w-full items-center gap-2 md:order-2 md:max-w-2xl md:flex-1"
        >
          <div
            ref={searchHelpRef}
            data-tutorial-id="search-bar"
            className="relative flex min-w-0 flex-1 items-center"
          >
            <Search className="pointer-events-none absolute left-3.5 h-4 w-4 text-[#8E8E98]" />
            <input
              ref={searchInputRef}
              type="text"
              defaultValue={searchQuery}
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              onCompositionStart={() => {
                searchComposingRef.current = true;
              }}
              onCompositionEnd={(e) => {
                searchComposingRef.current = false;
                const next = e.currentTarget.value;
                prevSearchQueryRef.current = next;
                syncSearchClearButton(Boolean(next));
                setSearchQuery(next);
              }}
              onChange={(e) => {
                const next = e.target.value;
                prevSearchQueryRef.current = next;
                syncSearchClearButton(Boolean(next));
                startTransition(() => {
                  setSearchQuery(next);
                });
              }}
              onKeyDown={(e) => {
                if (
                  e.nativeEvent.isComposing ||
                  e.keyCode === 229 ||
                  searchComposingRef.current
                ) {
                  if (e.key === "Enter") {
                    e.preventDefault();
                  }
                }
              }}
              placeholder="検索... (例: @user #tag folder:名 has:vault -除外)"
              className="w-full rounded-full border border-[#26262C] bg-[#141418] py-2 pr-28 pl-10 text-sm text-[#F4F4F6] placeholder-[#8E8E98] outline-none transition focus:border-[#3B82F6] focus:bg-[#1A1A20]"
            />
            <div className="absolute right-2.5 flex items-center gap-1">
              <button
                ref={searchClearBtnRef}
                type="button"
                tabIndex={searchQuery ? 0 : -1}
                aria-hidden={!searchQuery}
                onClick={() => {
                  searchComposingRef.current = false;
                  prevSearchQueryRef.current = "";
                  if (searchInputRef.current) {
                    searchInputRef.current.value = "";
                    searchInputRef.current.focus();
                  }
                  syncSearchClearButton(false);
                  setSearchQuery("");
                }}
                aria-label="検索をクリア"
                className={`rounded-full p-1 text-[#8E8E98] transition hover:bg-[#26262C] hover:text-[#F4F4F6] ${
                  searchQuery ? "opacity-100" : "pointer-events-none opacity-0"
                }`}
              >
                <X className="h-3.5 w-3.5" />
              </button>
              <Tooltip label="検索演算子ヘルプ" position="bottom">
                <button
                  type="button"
                  onClick={() =>
                    setSearchHelpOpen((prev) => {
                      const next = !prev;
                      if (next) {
                        window.dispatchEvent(
                          new CustomEvent("markvault:tutorial-action", {
                            detail: { action: "search" },
                          }),
                        );
                      }
                      return next;
                    })
                  }
                  aria-label="検索演算子ヘルプ"
                  className={`rounded-full p-1 transition ${
                    searchHelpOpen
                      ? "bg-[#3B82F6]/20 text-[#93C5FD]"
                      : "text-[#8E8E98] hover:bg-[#26262C] hover:text-[#F4F4F6]"
                  }`}
                >
                  <HelpCircle className="h-3.5 w-3.5" />
                </button>
              </Tooltip>
              <span className="rounded-full border border-[#26262C] bg-[#0A0A0C] px-2 py-0.5 text-[11px] font-medium text-[#8E8E98] tabular-nums">
                {filteredCount}件
              </span>
            </div>

            {searchHelpOpen && (
              <div
                data-tutorial-popover="search-bar"
                className="absolute top-full right-0 left-0 z-50 mt-2 max-h-[70vh] overflow-y-auto rounded-2xl border border-[#26262C] bg-[#141418] p-3 shadow-2xl"
              >
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-[#F4F4F6]">
                    Power Search 演算子（クリックで検索欄に追加）
                  </span>
                  <button
                    type="button"
                    onClick={() => setSearchHelpOpen(false)}
                    className="rounded p-0.5 text-[#8E8E98] hover:bg-[#26262C] hover:text-[#F4F4F6]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="grid gap-1 sm:grid-cols-2">
                  {SEARCH_OPERATOR_EXAMPLES.filter(
                    (op) => comiketEnabled || !op.syntax.includes("comiket"),
                  ).map((op) => (
                    <button
                      key={op.syntax}
                      type="button"
                      onClick={() => appendSearchOperator(op.syntax)}
                      className="flex flex-col items-start rounded-lg border border-[#26262C] bg-[#0A0A0C]/70 px-2.5 py-1.5 text-left transition hover:border-[#3B82F6]/60 hover:bg-[#1A1A20]"
                    >
                      <code className="text-[11px] font-semibold text-[#93C5FD]">
                        {op.syntax}
                      </code>
                      <span className="text-[10px] text-[#8E8E98]">
                        {op.desc}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div
            data-tutorial-id="org-buttons"
            className="flex shrink-0 items-center gap-1"
          >
            <Tooltip label={`フォルダ (${folderCount})`} position="bottom">
              <button
                type="button"
                onClick={() => toggleDrawer("folders")}
                aria-label="フォルダ"
                className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition ${
                  activeDrawer === "folders" || selectedFolderIds.length > 0
                    ? "border-[#3B82F6]/70 bg-[#3B82F6]/20 text-[#93C5FD]"
                    : "border-[#26262C] bg-[#141418] text-[#8E8E98] hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]"
                }`}
              >
                <Folder className="h-4 w-4" />
              </button>
            </Tooltip>

            <Tooltip label={`タグ (${tagCount})`} position="bottom">
              <button
                type="button"
                onClick={() => toggleDrawer("tags")}
                aria-label="タグ"
                className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition ${
                  activeDrawer === "tags" || selectedTagIds.length > 0
                    ? "border-[#3B82F6]/70 bg-[#3B82F6]/20 text-[#93C5FD]"
                    : "border-[#26262C] bg-[#141418] text-[#8E8E98] hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]"
                }`}
              >
                <Tag className="h-4 w-4" />
              </button>
            </Tooltip>

            <Tooltip
              label={`スマートフォルダ (${smartFolderCount})`}
              position="bottom"
            >
              <button
                type="button"
                onClick={() => toggleDrawer("smart")}
                aria-label="スマートフォルダ"
                className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition ${
                  activeDrawer === "smart" || activeSmartFolderId !== null
                    ? "border-[#3B82F6]/70 bg-[#3B82F6]/20 text-[#93C5FD]"
                    : "border-[#26262C] bg-[#141418] text-[#8E8E98] hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]"
                }`}
              >
                <Zap className="h-4 w-4" />
              </button>
            </Tooltip>
          </div>
        </div>

        {/* 右：ローカル連携ランプ・アカウント切替・操作ボタン */}
        <div className="order-2 flex items-center gap-2 md:order-3">
          {comiketEnabled && (
            <Tooltip
              label={
                comiketHealth?.ok
                  ? `コミケツール接続中 (${comiketHealth.activeEvent || "イベント未設定"}) — クリックで再確認`
                  : "コミケツール未接続 — クリックで再確認"
              }
              position="bottom"
            >
              <button
                type="button"
                disabled={comiketHealthBusy}
                onClick={onRefreshComiketHealth}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
                  comiketHealth?.ok
                    ? "border-[#10B981]/45 bg-[#10B981]/15 text-[#10B981] hover:bg-[#10B981]/25"
                    : "border-[#26262C] bg-[#141418] text-[#8E8E98] hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]"
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    comiketHealthBusy
                      ? "animate-pulse bg-amber-400"
                      : comiketHealth?.ok
                        ? "bg-[#10B981]"
                        : "bg-[#6B6B76]"
                  }`}
                />
                <span className="max-w-[90px] truncate">
                  {comiketHealth?.ok
                    ? comiketHealth.activeEvent || "Comiket"
                    : "未接続"}
                </span>
              </button>
            </Tooltip>
          )}

          {/* 使い方ガイド（控えめな「？」アイコン） */}
          <Tooltip label="使い方ガイド（チュートリアル）" position="bottom">
            <button
              type="button"
              onClick={onOpenTutorial}
              aria-label="使い方ガイド（チュートリアル）"
              className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[#8E8E98]/65 transition hover:bg-[#1A1A20] hover:text-[#F4F4F6]"
            >
              <HelpCircle className="h-3.5 w-3.5" />
            </button>
          </Tooltip>

          {/* アカウント切替メニュー */}
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => setMenuOpen((prev) => !prev)}
              className="inline-flex items-center gap-2 rounded-lg border border-[#26262C] bg-[#141418] px-3 py-1.5 text-xs font-medium text-[#F4F4F6] transition hover:border-[#3B82F6]/60 hover:bg-[#1A1A20]"
            >
              {accountScope.mode === "all" ? (
                <Users className="h-3.5 w-3.5 text-[#3B82F6]" />
              ) : currentAccount?.avatarUrl ? (
                <img
                  src={currentAccount.avatarUrl}
                  alt={currentAccount.handle}
                  className="h-4 w-4 rounded-full object-cover"
                />
              ) : (
                <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#3B82F6]/20 text-[10px] font-bold text-[#3B82F6]">
                  {currentAccount?.handle?.slice(0, 1).toUpperCase() ?? "X"}
                </span>
              )}
              <span className="max-w-[130px] truncate">
                {accountButtonLabel}
              </span>
              <ChevronDown className="h-3.5 w-3.5 text-[#8E8E98]" />
            </button>

            {menuOpen && (
              <div
                data-app-popover="true"
                className="absolute right-0 z-50 mt-2 w-64 rounded-xl border border-[#26262C] bg-[#141418] p-1.5 shadow-2xl"
              >
                <button
                  type="button"
                  onClick={() => {
                    setAccountScope({ mode: "current" });
                    setMenuOpen(false);
                  }}
                  className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs transition ${
                    accountScope.mode === "current"
                      ? "bg-[#3B82F6]/15 text-[#F4F4F6]"
                      : "text-[#8E8E98] hover:bg-[#1A1A20] hover:text-[#F4F4F6]"
                  }`}
                >
                  <span>現在のアカウント（最新同期）</span>
                  {accountScope.mode === "current" && (
                    <span className="h-1.5 w-1.5 rounded-full bg-[#3B82F6]" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setAccountScope({ mode: "all" });
                    setMenuOpen(false);
                  }}
                  className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs transition ${
                    accountScope.mode === "all"
                      ? "bg-[#3B82F6]/15 text-[#F4F4F6]"
                      : "text-[#8E8E98] hover:bg-[#1A1A20] hover:text-[#F4F4F6]"
                  }`}
                >
                  <span>すべてのアカウント（統合表示）</span>
                  {accountScope.mode === "all" && (
                    <span className="h-1.5 w-1.5 rounded-full bg-[#3B82F6]" />
                  )}
                </button>

                {accounts.length > 0 && (
                  <div className="my-1.5 border-t border-[#26262C] pt-1.5">
                    <div className="px-3 pb-1 text-[10px] font-semibold tracking-wider text-[#8E8E98] uppercase">
                      登録アカウント
                    </div>
                    {accounts.map((acc) => {
                      const isSelected =
                        accountScope.mode === "account" &&
                        accountScope.accountId === acc.id;
                      return (
                        <button
                          key={acc.id}
                          type="button"
                          onClick={() => {
                            setAccountScope({
                              mode: "account",
                              accountId: acc.id,
                            });
                            setMenuOpen(false);
                          }}
                          className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-1.5 text-left text-xs transition ${
                            isSelected
                              ? "bg-[#3B82F6]/15 text-[#F4F4F6]"
                              : "text-[#F4F4F6]/85 hover:bg-[#1A1A20]"
                          }`}
                        >
                          {acc.avatarUrl ? (
                            <img
                              src={acc.avatarUrl}
                              alt={acc.handle}
                              className="h-5 w-5 rounded-full object-cover"
                            />
                          ) : (
                            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#26262C] text-[10px] font-bold text-[#F4F4F6]">
                              {(acc.handle || acc.name || "X")
                                .slice(0, 1)
                                .toUpperCase()}
                            </span>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium">
                              {acc.name || acc.handle}
                            </div>
                            <div className="truncate text-[11px] text-[#8E8E98]">
                              @{acc.handle || acc.id}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* ローカルフォルダ同期ボタン（有効時） */}
          {folderSyncEnabled && (
            <Tooltip label="ローカル共有フォルダと同期" position="bottom">
              <button
                type="button"
                disabled={folderSyncBusy}
                onClick={onTriggerFolderSync}
                aria-label="ローカル共有フォルダと同期"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#10B981]/40 bg-[#10B981]/10 text-[#10B981] transition hover:bg-[#10B981]/20 disabled:opacity-50"
              >
                <HardDrive
                  className={`h-4 w-4 ${folderSyncBusy ? "animate-pulse" : ""}`}
                />
              </button>
            </Tooltip>
          )}

          {/* インポート / エクスポート・ガイド・設定 */}
          <div
            data-tutorial-id="export-settings"
            className="flex items-center gap-1.5"
          >
            <Tooltip
              label="インポート / エクスポート・完全バックアップ"
              position="bottom"
            >
              <button
                type="button"
                onClick={onOpenExportImport}
                aria-label="インポート / エクスポート・完全バックアップ"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#26262C] bg-[#141418] text-[#8E8E98] transition hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]"
              >
                <ArrowDownUp className="h-4 w-4" />
              </button>
            </Tooltip>

            <Tooltip label="設定" position="bottom">
              <button
                type="button"
                onClick={() => setSettingsModalOpen(true)}
                aria-label="設定"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#26262C] bg-[#141418] text-[#8E8E98] transition hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]"
              >
                <Settings className="h-4 w-4" />
              </button>
            </Tooltip>
          </div>

          {/* X 同期ボタン */}
          <button
            type="button"
            data-tutorial-id="sync-x-btn"
            onClick={onSyncFromX}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#3B82F6] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#2563EB]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Xで同期</span>
          </button>
        </div>
      </div>

      {/* タグバー（選択済みタグ & 表示中ポストの多い順候補タグ）+ 右下メディア/詳細フィルタ */}
      {showTagBar && (
        <div className="mx-auto flex max-w-[1680px] flex-wrap items-center justify-between gap-2 px-4 pb-2.5 sm:px-6">
          <div className="min-w-0 flex-1">
            {(selectedTagObjects.length > 0 ||
              visibleCandidates.length > 0) && (
              <div
                className={`flex flex-wrap items-center gap-1.5 ${
                  lineCount === 1 && tagOverflowWidth > 0
                    ? "justify-center"
                    : "justify-start"
                }`}
                style={
                  tagBandMetrics.isWideLayout
                    ? {
                        marginLeft: `${tagMarginLeft}px`,
                        width: `${computedTagWidth}px`,
                        maxWidth: "100%",
                      }
                    : undefined
                }
              >
                {selectedTagObjects.map((tag) => (
                  <button
                    key={tag.id}
                    type="button"
                    onClick={() => toggleTagFilter(tag.id)}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#10B981]/50 bg-[#10B981]/20 px-2.5 py-0.5 text-[11px] font-medium text-[#F4F4F6] transition hover:bg-[#10B981]/30"
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: tag.color }}
                    />
                    <span>#{tag.name}</span>
                    <X className="h-3 w-3 text-[#8E8E98]" />
                  </button>
                ))}

                {selectedTagObjects.length > 0 && (
                  <button
                    type="button"
                    onClick={clearTagFilters}
                    className="inline-flex items-center gap-1 rounded-full border border-[#26262C] bg-[#141418] px-2.5 py-0.5 text-[11px] font-medium text-[#8E8E98] transition hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]"
                  >
                    <X className="h-3 w-3" />
                    <span>クリア</span>
                  </button>
                )}

                {selectedTagObjects.length > 0 &&
                  visibleCandidates.length > 0 && (
                    <div className="mx-0.5 h-3.5 w-px bg-[#26262C]" />
                  )}

                {visibleCandidates.map(({ tag, count }) => (
                  <button
                    key={tag.id}
                    type="button"
                    onClick={() => toggleTagFilter(tag.id)}
                    className="inline-flex items-center gap-1 rounded-full border border-[#26262C] bg-[#141418] px-2.5 py-0.5 text-[11px] text-[#8E8E98] transition hover:border-[#3B82F6]/50 hover:bg-[#1A1A20] hover:text-[#F4F4F6]"
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: tag.color }}
                    />
                    <span>#{tag.name}</span>
                    <span className="text-[10px] text-[#6B6B76] tabular-nums">
                      {count}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div
            ref={rightControlsRef}
            className="ml-auto flex shrink-0 items-center gap-1.5"
          >
            {/* レイアウト切替 */}
            <div className="flex items-center rounded-lg border border-[#26262C] bg-[#141418] p-0.5">
              {layoutOptions.map(({ mode, label, icon: Icon }) => (
                <Tooltip key={mode} label={label} position="bottom">
                  <button
                    type="button"
                    onClick={() => setLayoutMode(mode)}
                    aria-label={label}
                    className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition ${
                      layoutMode === mode
                        ? "bg-[#26262C] text-[#F4F4F6]"
                        : "text-[#8E8E98] hover:text-[#F4F4F6]"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                  </button>
                </Tooltip>
              ))}
            </div>

            <HeaderMediaFilters
              archivedCount={archivedCount}
              hiddenCount={hiddenCount}
              showMonthHeaders={showMonthHeaders}
              comiketEnabled={comiketEnabled}
              onToggleShowMonthHeaders={onToggleShowMonthHeaders}
            />
          </div>
        </div>
      )}
    </header>
  );
}
