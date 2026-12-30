import { matchesOrgQuery } from '../dashboard/utils/orgSearch';
import { groupTagsByFolder } from '../dashboard/utils/orgSort';
import type {
  Folder,
  QuickOrganizeStatePayload,
  QuickRecommendedItem,
  Tag,
} from '../types';

const QUICK_ORGANIZER_HOST_ID = 'markvault-x-quick-organizer';

export type QuickSortMode = 'recent' | 'count_desc' | 'custom' | 'by_folder';
export type QuickTabMode = 'all' | 'folders' | 'tags';

function sortQuickFolders(
  folders: Folder[],
  sortMode: QuickSortMode,
  folderCounts: Record<string, number>,
): Folder[] {
  return [...folders].sort((a, b) => {
    if (sortMode === 'recent') {
      const diff = (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0);
      if (diff !== 0) return diff;
      const createdDiff = b.createdAt - a.createdAt;
      return createdDiff !== 0 ? createdDiff : a.order - b.order;
    }
    if (sortMode === 'count_desc') {
      const diff = (folderCounts[b.id] ?? 0) - (folderCounts[a.id] ?? 0);
      return diff !== 0 ? diff : a.order - b.order;
    }
    return a.order - b.order;
  });
}

function sortQuickTags(
  tags: Tag[],
  sortMode: QuickSortMode,
  tagCounts: Record<string, number>,
): Tag[] {
  return [...tags].sort((a, b) => {
    const aOrder = a.order ?? a.createdAt;
    const bOrder = b.order ?? b.createdAt;
    if (sortMode === 'recent') {
      const diff = (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0);
      if (diff !== 0) return diff;
      const createdDiff = b.createdAt - a.createdAt;
      return createdDiff !== 0 ? createdDiff : aOrder - bOrder;
    }
    if (sortMode === 'count_desc') {
      const diff = (tagCounts[b.id] ?? 0) - (tagCounts[a.id] ?? 0);
      return diff !== 0 ? diff : aOrder - bOrder;
    }
    return aOrder - bOrder;
  });
}

export interface QuickOrganizerCallbacks {
  onToggleFolder: (
    folderId: string,
  ) => Promise<QuickOrganizeStatePayload | null>;
  onToggleTag: (tagId: string) => Promise<QuickOrganizeStatePayload | null>;
  onApplyRecommended: (
    folderIds: string[],
    tagIds: string[],
  ) => Promise<QuickOrganizeStatePayload | null>;
  onRunAiSuggest?: (
    forceRefresh?: boolean,
  ) => Promise<QuickOrganizeStatePayload | null>;
  onCreateAndAssign: (
    kind: 'folder' | 'tag',
    name: string,
  ) => Promise<QuickOrganizeStatePayload | null>;
  onSetReviewed: (
    isReviewed: boolean,
  ) => Promise<QuickOrganizeStatePayload | null>;
  onOpenDashboard: () => void;
}

interface ActivePopupSession {
  state: QuickOrganizeStatePayload;
  authorHandle?: string;
  tweetText?: string;
  offsetAboveWidget: boolean;
  callbacks: QuickOrganizerCallbacks;
  searchQuery: string;
  sortMode: QuickSortMode;
  tabMode: QuickTabMode;
  busy: boolean;
  aiLoading: boolean;
  statusMessage: string | null;
  hovered: boolean;
  inputFocused: boolean;
  timerId: number | null;
}

let persistedQuickSortMode: QuickSortMode | null = null;
let session: ActivePopupSession | null = null;
let shadowRootRef: ShadowRoot | null = null;
let removePromptTimerId: number | null = null;

function clearAutoHideTimer(): void {
  if (session?.timerId !== null && session?.timerId !== undefined) {
    window.clearTimeout(session.timerId);
    session.timerId = null;
  }
  if (removePromptTimerId !== null) {
    window.clearTimeout(removePromptTimerId);
    removePromptTimerId = null;
  }
}

function scheduleAutoHide(delayMs = 11000): void {
  clearAutoHideTimer();
  if (
    !session ||
    session.hovered ||
    session.inputFocused ||
    session.busy ||
    session.aiLoading
  ) {
    return;
  }
  session.timerId = window.setTimeout(() => {
    closeQuickOrganizerPopup();
  }, delayMs);
}

export function closeQuickOrganizerPopup(): void {
  clearAutoHideTimer();
  const shadowActive = shadowRootRef?.activeElement as HTMLElement | null;
  if (shadowActive && typeof shadowActive.blur === 'function') {
    shadowActive.blur();
  }
  const docActive = document.activeElement as HTMLElement | null;
  if (
    docActive &&
    docActive.id === QUICK_ORGANIZER_HOST_ID &&
    typeof docActive.blur === 'function'
  ) {
    docActive.blur();
  }
  session = null;
  shadowRootRef = null;
  popupShell = null;
  const existing = document.getElementById(QUICK_ORGANIZER_HOST_ID);
  if (existing) {
    existing.remove();
  }
}

function buildStyles(): string {
  return `
    :host {
      all: initial;
    }
    * {
      box-sizing: border-box;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    @keyframes qoFadeIn {
      from {
        opacity: 0;
        transform: translateY(10px) scale(0.98);
      }
      to {
        opacity: 1;
        transform: translateY(0) scale(1);
      }
    }
    @keyframes qoPulse {
      0%, 100% { opacity: 0.55; }
      50% { opacity: 1; }
    }
    .qo-card {
      width: 100%;
      max-height: min(78vh, 560px);
      display: flex;
      flex-direction: column;
      border-radius: 16px;
      background: rgba(18, 18, 22, 0.97);
      backdrop-filter: blur(18px);
      border: 1px solid rgba(255, 255, 255, 0.09);
      color: #F4F4F6;
      box-shadow:
        0 24px 56px rgba(0, 0, 0, 0.72),
        0 0 0 1px rgba(59, 130, 246, 0.08);
      overflow: hidden;
      animation: qoFadeIn 0.18s cubic-bezier(0.22, 1, 0.36, 1);
    }

    /* Header */
    .qo-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 10px 12px 8px;
      background: linear-gradient(180deg, rgba(28, 28, 34, 0.9) 0%, rgba(18, 18, 22, 0) 100%);
    }
    .qo-title-wrap {
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 7px;
    }
    .qo-title {
      font-size: 12px;
      font-weight: 700;
      color: #F4F4F6;
      letter-spacing: -0.01em;
      white-space: nowrap;
    }
    .qo-header-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .qo-rev-btn {
      border-radius: 9999px;
      padding: 3px 9px;
      font-size: 10.5px;
      font-weight: 600;
      cursor: pointer;
      border: 1px solid rgba(255, 255, 255, 0.1);
      background: rgba(255, 255, 255, 0.04);
      color: #A1A1AA;
      transition: all 0.14s ease;
    }
    .qo-rev-btn:hover {
      border-color: rgba(16, 185, 129, 0.55);
      color: #F4F4F6;
    }
    .qo-rev-btn.is-active {
      border-color: rgba(16, 185, 129, 0.55);
      background: rgba(16, 185, 129, 0.16);
      color: #6EE7B7;
    }
    .qo-close {
      width: 24px;
      height: 24px;
      border-radius: 8px;
      border: 1px solid transparent;
      background: rgba(255, 255, 255, 0.04);
      color: #8E8E98;
      font-size: 14px;
      line-height: 1;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: all 0.14s ease;
    }
    .qo-close:hover {
      background: rgba(255, 255, 255, 0.1);
      color: #F4F4F6;
    }

    /* Raindrop-style Context Preview Card */
    .qo-preview-card {
      margin: 0 12px 8px;
      padding: 8px 9px;
      border-radius: 11px;
      border: 1px solid rgba(255, 255, 255, 0.07);
      background: rgba(10, 10, 14, 0.72);
      display: flex;
      align-items: flex-start;
      gap: 9px;
    }
    .qo-preview-thumb {
      width: 42px;
      height: 42px;
      border-radius: 8px;
      object-fit: cover;
      flex-shrink: 0;
      border: 1px solid rgba(255, 255, 255, 0.08);
      background: #18181F;
    }
    .qo-preview-main {
      min-width: 0;
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .qo-preview-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .qo-handle {
      font-size: 11px;
      font-weight: 600;
      color: #93C5FD;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .qo-preview-badges {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }
    .qo-media-badge {
      border-radius: 5px;
      padding: 1px 5px;
      font-size: 9px;
      font-weight: 700;
      background: rgba(59, 130, 246, 0.14);
      color: #93C5FD;
      border: 1px solid rgba(59, 130, 246, 0.3);
      white-space: nowrap;
    }
    .qo-media-badge.is-video {
      background: rgba(16, 185, 129, 0.14);
      color: #6EE7B7;
      border-color: rgba(16, 185, 129, 0.32);
    }
    .qo-preview-text {
      font-size: 11px;
      line-height: 1.4;
      color: #D4D4D8;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      word-break: break-word;
    }

    /* Assigned Pills Strip */
    .qo-assigned-bar {
      margin: 0 12px 8px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 5px;
    }
    .qo-assigned-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      max-width: 100%;
      border-radius: 9999px;
      border: 1px solid rgba(59, 130, 246, 0.55);
      background: rgba(59, 130, 246, 0.18);
      color: #FFFFFF;
      padding: 3px 8px 3px 7px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.12s ease;
    }
    .qo-assigned-pill:hover {
      border-color: rgba(239, 68, 68, 0.65);
      background: rgba(239, 68, 68, 0.18);
    }
    .qo-assigned-x {
      font-size: 11px;
      color: #93C5FD;
      margin-left: 1px;
    }
    .qo-assigned-pill:hover .qo-assigned-x {
      color: #FCA5A5;
    }

    /* Raycast-style Command Search Input */
    .qo-search-wrap {
      padding: 0 12px 8px;
      display: flex;
      flex-direction: column;
      gap: 7px;
    }
    .qo-input-box {
      position: relative;
      display: flex;
      align-items: center;
    }
    .qo-search-icon {
      position: absolute;
      left: 10px;
      color: #71717A;
      font-size: 12px;
      pointer-events: none;
    }
    .qo-input {
      width: 100%;
      border-radius: 10px;
      border: 1px solid rgba(255, 255, 255, 0.09);
      background: rgba(10, 10, 14, 0.88);
      color: #F4F4F6;
      padding: 7px 34px 7px 28px;
      font-size: 12px;
      outline: none;
      transition: border-color 0.14s ease, box-shadow 0.14s ease;
    }
    .qo-input::placeholder {
      color: #71717A;
    }
    .qo-input:focus {
      border-color: #3B82F6;
      box-shadow: 0 0 0 2px rgba(59, 130, 246, 0.18);
    }
    .qo-search-clear {
      position: absolute;
      right: 7px;
      width: 20px;
      height: 20px;
      border-radius: 999px;
      border: none;
      background: rgba(255, 255, 255, 0.1);
      color: #A1A1AA;
      font-size: 13px;
      line-height: 1;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      padding: 0;
      transition: background 0.12s ease, color 0.12s ease;
    }
    .qo-search-clear:hover {
      background: rgba(255, 255, 255, 0.2);
      color: #FFFFFF;
    }

    /* Body */
    .qo-body {
      flex: 1;
      min-height: 0;
      padding: 0 12px 10px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
      scrollbar-width: thin;
      scrollbar-color: #2E2E36 transparent;
    }
    .qo-body::-webkit-scrollbar {
      width: 5px;
    }
    .qo-body::-webkit-scrollbar-thumb {
      background: #2E2E36;
      border-radius: 9999px;
    }

    /* Smart Suggestions Card */
    .qo-recommend-box {
      padding: 9px 10px;
      border-radius: 12px;
      border: 1px solid rgba(59, 130, 246, 0.3);
      background: linear-gradient(145deg, rgba(59, 130, 246, 0.11) 0%, rgba(16, 185, 129, 0.05) 100%);
      display: flex;
      flex-direction: column;
      gap: 7px;
    }
    .qo-recommend-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .qo-recommend-title {
      font-size: 10.5px;
      font-weight: 700;
      color: #93C5FD;
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .qo-recommend-actions {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .qo-apply-all-btn {
      border-radius: 7px;
      border: 1px solid rgba(59, 130, 246, 0.55);
      background: rgba(59, 130, 246, 0.22);
      color: #EFF6FF;
      font-size: 10px;
      font-weight: 700;
      padding: 2.5px 8px;
      cursor: pointer;
      transition: all 0.12s ease;
    }
    .qo-apply-all-btn:hover {
      background: #3B82F6;
      color: #FFFFFF;
    }
    .qo-ai-btn {
      border-radius: 7px;
      border: 1px solid rgba(168, 85, 247, 0.45);
      background: rgba(168, 85, 247, 0.14);
      color: #E9D5FF;
      font-size: 10px;
      font-weight: 600;
      padding: 2.5px 7px;
      cursor: pointer;
      transition: all 0.12s ease;
    }
    .qo-ai-btn:hover:not(:disabled) {
      background: rgba(168, 85, 247, 0.28);
      border-color: rgba(168, 85, 247, 0.75);
    }
    .qo-ai-btn:disabled {
      opacity: 0.65;
      cursor: default;
      animation: qoPulse 1.2s ease-in-out infinite;
    }
    .qo-chip-recommend {
      border-color: rgba(59, 130, 246, 0.35);
      background: rgba(16, 16, 22, 0.92);
      color: #F4F4F6;
    }
    .qo-chip-recommend.is-ai {
      border-color: rgba(192, 132, 252, 0.55);
    }
    .qo-chip-recommend:hover {
      border-color: #60A5FA;
      background: rgba(59, 130, 246, 0.26);
      transform: translateY(-0.5px);
    }
    .qo-reason-mini {
      font-size: 9px;
      font-weight: 600;
      color: #93C5FD;
      opacity: 0.85;
      flex-shrink: 0;
    }
    .qo-reason-mini.is-ai {
      color: #D8B4FE;
    }

    /* Segmented Tabs + Compact Sort */
    .qo-list-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding-top: 2px;
    }
    .qo-tabs {
      display: inline-flex;
      gap: 2px;
      padding: 2px;
      border-radius: 8px;
      border: 1px solid rgba(255, 255, 255, 0.08);
      background: rgba(10, 10, 14, 0.85);
    }
    .qo-tab-btn {
      border: none;
      background: transparent;
      color: #8E8E98;
      font-size: 10.5px;
      font-weight: 600;
      padding: 3px 8px;
      border-radius: 6px;
      cursor: pointer;
      transition: all 0.12s ease;
    }
    .qo-tab-btn:hover {
      color: #F4F4F6;
    }
    .qo-tab-btn.is-active {
      background: #27272F;
      color: #FFFFFF;
    }
    .qo-sort-select {
      border-radius: 7px;
      border: 1px solid rgba(255, 255, 255, 0.08);
      background: rgba(10, 10, 14, 0.85);
      color: #A1A1AA;
      font-size: 10.5px;
      font-weight: 600;
      padding: 3px 6px;
      outline: none;
      cursor: pointer;
    }
    .qo-sort-select:focus {
      border-color: #3B82F6;
      color: #F4F4F6;
    }

    /* Sections & Chips */
    .qo-section-title {
      font-size: 10px;
      font-weight: 700;
      color: #71717A;
      margin-bottom: 5px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      letter-spacing: 0.02em;
    }
    .qo-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
    }
    .qo-chip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      max-width: 100%;
      border-radius: 8px;
      border: 1px solid rgba(255, 255, 255, 0.08);
      background: rgba(255, 255, 255, 0.03);
      color: #E4E4E7;
      padding: 4.5px 8.5px;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.12s ease;
    }
    .qo-chip:hover {
      border-color: rgba(59, 130, 246, 0.55);
      background: rgba(59, 130, 246, 0.12);
      color: #FFFFFF;
    }
    .qo-chip.is-selected {
      border-color: #3B82F6;
      background: rgba(59, 130, 246, 0.22);
      color: #FFFFFF;
      font-weight: 600;
    }
    .qo-chip.is-key-active {
      border-color: #60A5FA;
      box-shadow: 0 0 0 1.5px rgba(96, 165, 250, 0.55);
      background: rgba(59, 130, 246, 0.2);
      color: #FFFFFF;
    }
    .qo-dot {
      width: 7px;
      height: 7px;
      border-radius: 9999px;
      flex-shrink: 0;
    }
    .qo-chip-label {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 155px;
    }
    .qo-chip-count {
      font-size: 10px;
      color: #71717A;
      font-variant-numeric: tabular-nums;
    }
    .qo-vault-icon {
      font-size: 9px;
      color: #10B981;
      flex-shrink: 0;
    }
    .qo-folder-groups {
      display: flex;
      flex-direction: column;
      gap: 7px;
    }
    .qo-folder-group {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 6px 7px;
      border-radius: 9px;
      border: 1px solid rgba(255, 255, 255, 0.06);
      background: rgba(10, 10, 14, 0.55);
    }
    .qo-folder-group-header {
      display: flex;
      align-items: center;
      gap: 5px;
      font-size: 10px;
      font-weight: 700;
      color: #A1A1AA;
    }
    .qo-folder-group-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 240px;
    }
    .qo-folder-group-count {
      margin-left: auto;
      font-size: 9px;
      color: #71717A;
      font-variant-numeric: tabular-nums;
    }
    .qo-create-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .qo-create-btn {
      flex: 1 1 auto;
      border-radius: 8px;
      border: 1px dashed rgba(59, 130, 246, 0.55);
      background: rgba(59, 130, 246, 0.12);
      color: #93C5FD;
      padding: 6px 8px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      text-align: center;
      transition: all 0.12s ease;
    }
    .qo-create-btn:hover,
    .qo-create-btn.is-key-active {
      background: rgba(59, 130, 246, 0.24);
      border-color: #60A5FA;
      color: #FFFFFF;
    }
    .qo-empty {
      font-size: 11px;
      color: #71717A;
    }

    /* Footer */
    .qo-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 7px 12px;
      border-top: 1px solid rgba(255, 255, 255, 0.07);
      background: rgba(14, 14, 18, 0.95);
      font-size: 10.5px;
    }
    .qo-status {
      color: #6EE7B7;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .qo-open-btn {
      border: none;
      background: transparent;
      color: #93C5FD;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      padding: 2px 4px;
      flex-shrink: 0;
    }
    .qo-open-btn:hover {
      text-decoration: underline;
    }
  `;
}

interface PopupShell {
  revBtn: HTMLButtonElement;
  previewCard: HTMLDivElement;
  assignedBar: HTMLDivElement;
  input: HTMLInputElement;
  clearBtn: HTMLButtonElement;
  body: HTMLDivElement;
  statusEl: HTMLSpanElement;
  isComposing: () => boolean;
}

let popupShell: PopupShell | null = null;

function executeStateMutation(
  op: Promise<QuickOrganizeStatePayload | null>,
  doneMsg: string,
  clearSearch = false,
): void {
  if (!session || session.busy) return;
  session.busy = true;
  session.statusMessage = '保存中...';
  renderPopup();
  void op.then((nextState) => {
    if (!session) return;
    session.busy = false;
    if (nextState?.ok) {
      session.state = nextState;
      if (clearSearch) {
        session.searchQuery = '';
      }
      session.statusMessage = doneMsg;
    } else {
      session.statusMessage = nextState?.error ?? '保存に失敗しました';
    }
    renderPopup();
    scheduleAutoHide(9000);
  });
}

function triggerAiSuggestInPopup(forceRefresh = false): void {
  if (!session || session.aiLoading || !session.callbacks.onRunAiSuggest) return;
  session.aiLoading = true;
  session.statusMessage = '✨ AI で本文を分析中...';
  clearAutoHideTimer();
  renderPopup();
  void session.callbacks.onRunAiSuggest(forceRefresh).then((nextState) => {
    if (!session) return;
    session.aiLoading = false;
    if (nextState?.ok) {
      session.state = nextState;
      session.statusMessage = nextState.aiApplied
        ? '✨ AIサジェストを反映しました'
        : 'AIサジェストを取得できませんでした';
    } else {
      session.statusMessage = 'AIサジェストを取得できませんでした';
    }
    renderPopup();
    scheduleAutoHide(9000);
  });
}

function ensurePopupShell(root: ShadowRoot): PopupShell {
  if (popupShell && root.contains(popupShell.input)) {
    return popupShell;
  }

  root.innerHTML = '';
  const styleEl = document.createElement('style');
  styleEl.textContent = buildStyles();
  root.appendChild(styleEl);

  const card = document.createElement('div');
  card.className = 'qo-card';
  card.addEventListener('mouseenter', () => {
    if (!session) return;
    session.hovered = true;
    clearAutoHideTimer();
  });
  card.addEventListener('mouseleave', () => {
    if (!session) return;
    session.hovered = false;
    scheduleAutoHide(6500);
  });

  // Header
  const header = document.createElement('div');
  header.className = 'qo-header';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'qo-title-wrap';

  const brandIcon = document.createElement('span');
  brandIcon.style.cssText =
    'width:18px;height:18px;border-radius:5px;flex-shrink:0;display:inline-flex;align-items:center;justify-content:center;background:linear-gradient(140deg,#3b82f6 0%,#2563eb 55%,#10b981 100%);box-shadow:inset 0 0 0 1px rgba(255,255,255,0.18);';
  brandIcon.innerHTML =
    '<svg width="11" height="11" viewBox="0 0 24 24" fill="none"><path d="M6 4.5C6 3.67 6.67 3 7.5 3H16.5C17.33 3 18 3.67 18 4.5V20.2C18 20.84 17.27 21.21 16.75 20.83L12 17.35L7.25 20.83C6.73 21.21 6 20.84 6 20.2V4.5Z" fill="#fff"/><path d="M9.4 9.5L11.2 11.3L14.9 7.6" stroke="#1d4ed8" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  const titleEl = document.createElement('span');
  titleEl.className = 'qo-title';
  titleEl.textContent = 'ブックマークを整理';
  titleWrap.append(brandIcon, titleEl);

  const headerActions = document.createElement('div');
  headerActions.className = 'qo-header-actions';

  const revBtn = document.createElement('button');
  revBtn.type = 'button';
  revBtn.title = '整理済み状態を切り替え';
  revBtn.addEventListener('click', () => {
    if (!session || session.busy) return;
    const nextVal = !session.state.isReviewed;
    executeStateMutation(
      session.callbacks.onSetReviewed(nextVal),
      nextVal ? '整理済みにしました' : '未整理に戻しました',
    );
  });

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'qo-close';
  closeBtn.textContent = '×';
  closeBtn.setAttribute('aria-label', '閉じる');
  closeBtn.addEventListener('click', closeQuickOrganizerPopup);

  headerActions.append(revBtn, closeBtn);
  header.append(titleWrap, headerActions);

  // Preview Card (Raindrop style)
  const previewCard = document.createElement('div');
  previewCard.className = 'qo-preview-card';
  previewCard.style.display = 'none';

  // Assigned Pills Bar
  const assignedBar = document.createElement('div');
  assignedBar.className = 'qo-assigned-bar';
  assignedBar.style.display = 'none';

  // Command Search Bar (Raycast style)
  const searchWrap = document.createElement('div');
  searchWrap.className = 'qo-search-wrap';

  const inputBox = document.createElement('div');
  inputBox.className = 'qo-input-box';

  const searchIcon = document.createElement('span');
  searchIcon.className = 'qo-search-icon';
  searchIcon.textContent = '⌕';

  let composing = false;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'qo-input';
  input.placeholder = 'フォルダ・タグを検索または作成...';

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'qo-search-clear';
  clearBtn.textContent = '×';
  clearBtn.setAttribute('aria-label', '検索をクリア');
  clearBtn.title = '検索をクリア';
  clearBtn.style.display = 'none';
  clearBtn.addEventListener('mousedown', (e) => {
    e.preventDefault();
  });
  clearBtn.addEventListener('click', () => {
    if (!session) return;
    input.value = '';
    session.searchQuery = '';
    clearBtn.style.display = 'none';
    renderPopup();
    input.focus();
  });

  input.addEventListener('focus', () => {
    if (!session) return;
    session.inputFocused = true;
    clearAutoHideTimer();
  });
  input.addEventListener('blur', () => {
    if (!session) return;
    session.inputFocused = false;
    scheduleAutoHide(6500);
  });
  input.addEventListener('compositionstart', () => {
    composing = true;
  });
  input.addEventListener('compositionend', () => {
    composing = false;
    if (!session) return;
    session.searchQuery = input.value;
    clearBtn.style.display = input.value.length > 0 ? 'inline-flex' : 'none';
    renderPopup();
  });
  input.addEventListener('input', () => {
    if (!session) return;
    session.searchQuery = input.value;
    clearBtn.style.display = input.value.length > 0 ? 'inline-flex' : 'none';
    if (!composing) {
      renderPopup();
    }
  });
  // X本体のキーボードショートカットへ入力キーが漏れないようにのみ抑止
  input.addEventListener('keydown', (e) => e.stopPropagation());
  input.addEventListener('keyup', (e) => e.stopPropagation());
  input.addEventListener('keypress', (e) => e.stopPropagation());

  inputBox.append(searchIcon, input, clearBtn);
  searchWrap.appendChild(inputBox);

  const body = document.createElement('div');
  body.className = 'qo-body';

  // Footer
  const footer = document.createElement('div');
  footer.className = 'qo-footer';
  const statusEl = document.createElement('span');
  statusEl.className = 'qo-status';

  const openBtn = document.createElement('button');
  openBtn.type = 'button';
  openBtn.className = 'qo-open-btn';
  openBtn.textContent = 'MarkVault X を開く →';
  openBtn.addEventListener('click', () => {
    session?.callbacks.onOpenDashboard();
  });

  footer.append(statusEl, openBtn);

  card.append(header, previewCard, assignedBar, searchWrap, body, footer);
  root.appendChild(card);

  popupShell = {
    revBtn,
    previewCard,
    assignedBar,
    input,
    clearBtn,
    body,
    statusEl,
    isComposing: () => composing,
  };
  return popupShell;
}

function buildRecommendedEntries(
  state: QuickOrganizeStatePayload,
  folders: Folder[],
  tags: Tag[],
  assignedFolders: Set<string>,
  assignedTags: Set<string>,
): Array<{
  kind: 'folder' | 'tag';
  id: string;
  label: string;
  rawName: string;
  color: string;
  score: number;
  tier: 1 | 2 | 3;
  reasonLabel: string;
  detail: string;
  source: 'local' | 'ai';
  autoVaultMedia: boolean;
}> {
  const folderById = new Map(folders.map((f) => [f.id, f]));
  const tagById = new Map(tags.map((t) => [t.id, t]));
  const result: Array<{
    kind: 'folder' | 'tag';
    id: string;
    label: string;
    rawName: string;
    color: string;
    score: number;
    tier: 1 | 2 | 3;
    reasonLabel: string;
    detail: string;
    source: 'local' | 'ai';
    autoVaultMedia: boolean;
  }> = [];

  const recFolders: QuickRecommendedItem[] =
    state.recommendedFolders ??
    (state.recommendedFolderIds ?? []).map((id) => ({
      id,
      score: 1,
      tier: 2 as const,
      reason: 'folder_co',
      reasonLabel: state.recommendedFolderReasons?.[id] ?? '関連',
      detail: state.recommendedFolderReasons?.[id] ?? '関連候補',
      source: 'local' as const,
    }));

  const recTags: QuickRecommendedItem[] =
    state.recommendedTags ??
    (state.recommendedTagIds ?? []).map((id) => ({
      id,
      score: 1,
      tier: 2 as const,
      reason: 'tag_co',
      reasonLabel: state.recommendedTagReasons?.[id] ?? '関連',
      detail: state.recommendedTagReasons?.[id] ?? '関連候補',
      source: 'local' as const,
    }));

  for (const rf of recFolders) {
    if (assignedFolders.has(rf.id)) continue;
    const f = folderById.get(rf.id);
    if (!f) continue;
    result.push({
      kind: 'folder',
      id: f.id,
      label: `📁 ${f.name}`,
      rawName: f.name,
      color: f.color,
      score: rf.score,
      tier: rf.tier,
      reasonLabel: rf.reasonLabel,
      detail: rf.detail,
      source: rf.source,
      autoVaultMedia: f.autoVaultMedia,
    });
  }

  for (const rt of recTags) {
    if (assignedTags.has(rt.id)) continue;
    const t = tagById.get(rt.id);
    if (!t) continue;
    result.push({
      kind: 'tag',
      id: t.id,
      label: `#${t.name}`,
      rawName: t.name,
      color: t.color,
      score: rt.score,
      tier: rt.tier,
      reasonLabel: rt.reasonLabel,
      detail: rt.detail,
      source: rt.source,
      autoVaultMedia: false,
    });
  }

  // 本文一致(Tier 1) → スコア順に並べ、最有力候補が先頭に来るようにする
  return result.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    return b.score - a.score;
  });
}

function renderPopup(): void {
  if (!session || !shadowRootRef) return;
  const current = session;
  const shell = ensurePopupShell(shadowRootRef);

  const folders = current.state.folders ?? [];
  const tags = current.state.tags ?? [];
  const folderCounts = current.state.folderCounts ?? {};
  const tagCounts = current.state.tagCounts ?? {};
  const assignedFolders = new Set(current.state.folderIds ?? []);
  const assignedTags = new Set(current.state.tagIds ?? []);
  const folderById = new Map(folders.map((f) => [f.id, f]));
  const tagById = new Map(tags.map((t) => [t.id, t]));

  const sortedFolders = sortQuickFolders(
    folders,
    current.sortMode,
    folderCounts,
  );
  const sortedTags = sortQuickTags(tags, current.sortMode, tagCounts);

  const qRaw = current.searchQuery.trim();
  const qLower = qRaw.replace(/^#+/, '').toLowerCase();

  const filteredFolders = qRaw
    ? sortedFolders.filter((f) => matchesOrgQuery(f.name, qRaw))
    : sortedFolders;
  const filteredTags = qRaw
    ? sortedTags.filter((t) => matchesOrgQuery(t.name, qRaw))
    : sortedTags;

  const exactFolderExists =
    qLower.length > 0 && folders.some((f) => f.name.toLowerCase() === qLower);
  const exactTagExists =
    qLower.length > 0 && tags.some((t) => t.name.toLowerCase() === qLower);

  // 検索欄とクリアボタンの表示同期
  if (!shell.isComposing() && shell.input.value !== current.searchQuery) {
    shell.input.value = current.searchQuery;
  }
  shell.clearBtn.style.display =
    current.searchQuery.length > 0 ? 'inline-flex' : 'none';

  // 1. Header reviewed toggle
  shell.revBtn.className = `qo-rev-btn${current.state.isReviewed ? ' is-active' : ''}`;
  shell.revBtn.textContent = current.state.isReviewed ? '✓ 整理済' : '未整理';

  // 2. Raindrop-style Preview Card
  const summary = current.state.tweetSummary;
  const displayHandle = summary?.authorHandle ?? current.authorHandle;
  const displayText = (summary?.text ?? current.tweetText ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  const thumbUrl = summary?.thumbnailUrl || summary?.authorAvatarUrl || '';
  const mediaTypes = summary?.mediaTypes ?? [];
  const hasQuoted = Boolean(summary?.hasQuotedPost);
  const photoCount = mediaTypes.filter((m) => m === 'photo').length;
  const videoCount = mediaTypes.filter((m) => m === 'video').length;
  const gifCount = mediaTypes.filter((m) => m === 'animated_gif').length;

  if (displayHandle || displayText || thumbUrl || mediaTypes.length > 0) {
    shell.previewCard.replaceChildren();
    if (thumbUrl) {
      const img = document.createElement('img');
      img.className = 'qo-preview-thumb';
      img.src = thumbUrl;
      img.alt = '';
      img.addEventListener('error', () => {
        img.style.display = 'none';
      });
      shell.previewCard.appendChild(img);
    }

    const main = document.createElement('div');
    main.className = 'qo-preview-main';

    const metaRow = document.createElement('div');
    metaRow.className = 'qo-preview-meta';
    const handleSpan = document.createElement('span');
    handleSpan.className = 'qo-handle';
    handleSpan.textContent = displayHandle ? `@${displayHandle}` : 'X ポスト';
    metaRow.appendChild(handleSpan);

    if (mediaTypes.length > 0 || hasQuoted) {
      const badges = document.createElement('span');
      badges.className = 'qo-preview-badges';
      if (videoCount > 0) {
        const b = document.createElement('span');
        b.className = 'qo-media-badge is-video';
        b.textContent = summary?.hasPlayableVideo
          ? videoCount > 1
            ? `🎬 ×${videoCount}`
            : '🎬 動画'
          : '🎬 取得中';
        badges.appendChild(b);
      }
      if (gifCount > 0) {
        const b = document.createElement('span');
        b.className = 'qo-media-badge is-video';
        b.textContent = '🎞 GIF';
        badges.appendChild(b);
      }
      if (photoCount > 0) {
        const b = document.createElement('span');
        b.className = 'qo-media-badge';
        b.textContent = photoCount > 1 ? `🖼 ×${photoCount}` : '🖼 画像';
        badges.appendChild(b);
      }
      if (hasQuoted) {
        const b = document.createElement('span');
        b.className = 'qo-media-badge';
        b.textContent = '💬 引用';
        badges.appendChild(b);
      }
      metaRow.appendChild(badges);
    }

    main.appendChild(metaRow);

    if (displayText) {
      const textEl = document.createElement('div');
      textEl.className = 'qo-preview-text';
      textEl.textContent = displayText;
      textEl.title = displayText;
      main.appendChild(textEl);
    }

    shell.previewCard.appendChild(main);
    shell.previewCard.style.display = 'flex';
  } else {
    shell.previewCard.style.display = 'none';
  }

  // 3. Assigned Pills Strip (one-click remove)
  const assignedItems: Array<{
    kind: 'folder' | 'tag';
    id: string;
    label: string;
    color: string;
  }> = [];
  for (const fid of current.state.folderIds ?? []) {
    const f = folderById.get(fid);
    if (f) {
      assignedItems.push({
        kind: 'folder',
        id: f.id,
        label: `📁 ${f.name}`,
        color: f.color,
      });
    }
  }
  for (const tid of current.state.tagIds ?? []) {
    const t = tagById.get(tid);
    if (t) {
      assignedItems.push({
        kind: 'tag',
        id: t.id,
        label: `#${t.name}`,
        color: t.color,
      });
    }
  }

  if (assignedItems.length > 0) {
    shell.assignedBar.replaceChildren();
    for (const item of assignedItems) {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'qo-assigned-pill';
      pill.title = 'クリックで解除';
      const dot = document.createElement('span');
      dot.className = 'qo-dot';
      dot.style.backgroundColor = item.color;
      const lbl = document.createElement('span');
      lbl.className = 'qo-chip-label';
      lbl.textContent = item.label;
      const x = document.createElement('span');
      x.className = 'qo-assigned-x';
      x.textContent = '×';
      pill.append(dot, lbl, x);
      pill.addEventListener('click', () => {
        if (!session || session.busy) return;
        const op =
          item.kind === 'folder'
            ? session.callbacks.onToggleFolder(item.id)
            : session.callbacks.onToggleTag(item.id);
        executeStateMutation(op, `${item.label} を解除しました`);
      });
      shell.assignedBar.appendChild(pill);
    }
    shell.assignedBar.style.display = 'flex';
  } else {
    shell.assignedBar.replaceChildren();
    shell.assignedBar.style.display = 'none';
  }

  // Input sync without disturbing IME
  if (!shell.isComposing() && shell.input.value !== current.searchQuery) {
    shell.input.value = current.searchQuery;
  }

  // 4. Body
  const body = shell.body;
  body.replaceChildren();

  // Create buttons when searching
  if (qLower.length > 0 && (!exactFolderExists || !exactTagExists)) {
    const createRow = document.createElement('div');
    createRow.className = 'qo-create-row';
    const cleanName = qRaw.replace(/^#+/, '').trim();
    if (!exactTagExists) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'qo-create-btn';
      btn.textContent = `+ タグ「#${cleanName}」`;
      btn.addEventListener('click', () => {
        if (!session) return;
        executeStateMutation(
          session.callbacks.onCreateAndAssign('tag', cleanName),
          `タグ「#${cleanName}」を追加`,
          true,
        );
      });
      createRow.appendChild(btn);
    }
    if (!exactFolderExists) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'qo-create-btn';
      btn.textContent = `+ フォルダ「${cleanName}」`;
      btn.addEventListener('click', () => {
        if (!session) return;
        executeStateMutation(
          session.callbacks.onCreateAndAssign('folder', cleanName),
          `フォルダ「${cleanName}」を追加`,
          true,
        );
      });
      createRow.appendChild(btn);
    }
    body.appendChild(createRow);
  }

  // Smart Suggestions Box (always top priority when search is empty)
  if (qLower.length === 0) {
    const recEntries = buildRecommendedEntries(
      current.state,
      folders,
      tags,
      assignedFolders,
      assignedTags,
    );
    const showAiButton =
      Boolean(current.state.aiSuggestEnabled) &&
      Boolean(current.callbacks.onRunAiSuggest);

    if (recEntries.length > 0 || showAiButton) {
      const recBox = document.createElement('div');
      recBox.className = 'qo-recommend-box';

      const recHeader = document.createElement('div');
      recHeader.className = 'qo-recommend-header';

      const recTitle = document.createElement('div');
      recTitle.className = 'qo-recommend-title';
      recTitle.textContent = current.state.aiApplied
        ? '✨ おすすめ（AI反映済）'
        : '✨ おすすめ';

      const recActions = document.createElement('div');
      recActions.className = 'qo-recommend-actions';

      if (showAiButton) {
        const aiBtn = document.createElement('button');
        aiBtn.type = 'button';
        aiBtn.className = 'qo-ai-btn';
        aiBtn.disabled = current.aiLoading;
        aiBtn.textContent = current.aiLoading
          ? 'AI分析中...'
          : current.state.aiApplied
            ? '↻ AI再分析'
            : '✨ AI分析';
        aiBtn.addEventListener('click', () => {
          triggerAiSuggestInPopup(Boolean(current.state.aiApplied));
        });
        recActions.appendChild(aiBtn);
      }

      if (recEntries.length >= 2) {
        const applyAllBtn = document.createElement('button');
        applyAllBtn.type = 'button';
        applyAllBtn.className = 'qo-apply-all-btn';
        applyAllBtn.textContent = `まとめて適用 (${recEntries.length})`;
        applyAllBtn.title = 'おすすめ候補をすべて一括付与します';
        applyAllBtn.addEventListener('click', () => {
          if (!session) return;
          const fIds = recEntries
            .filter((r) => r.kind === 'folder')
            .map((r) => r.id);
          const tIds = recEntries
            .filter((r) => r.kind === 'tag')
            .map((r) => r.id);
          executeStateMutation(
            session.callbacks.onApplyRecommended(fIds, tIds),
            `おすすめ ${recEntries.length}件を適用しました`,
          );
        });
        recActions.appendChild(applyAllBtn);
      }

      recHeader.append(recTitle, recActions);
      recBox.appendChild(recHeader);

      if (recEntries.length > 0) {
        const recChips = document.createElement('div');
        recChips.className = 'qo-chips';
        recEntries.forEach((item) => {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = `qo-chip qo-chip-recommend${
            item.source === 'ai' ? ' is-ai' : ''
          }`;
          chip.title = item.detail || `おすすめ理由: ${item.reasonLabel}`;

          const dot = document.createElement('span');
          dot.className = 'qo-dot';
          dot.style.backgroundColor = item.color;

          const lbl = document.createElement('span');
          lbl.className = 'qo-chip-label';
          lbl.textContent = item.label;

          chip.append(dot, lbl);

          const mini = document.createElement('span');
          mini.className = `qo-reason-mini${item.source === 'ai' ? ' is-ai' : ''}`;
          mini.textContent = item.reasonLabel;
          chip.appendChild(mini);

          if (item.autoVaultMedia) {
            const lock = document.createElement('span');
            lock.className = 'qo-vault-icon';
            lock.textContent = '🔒';
            chip.appendChild(lock);
          }

          chip.addEventListener('click', () => {
            if (!session) return;
            const op =
              item.kind === 'folder'
                ? session.callbacks.onToggleFolder(item.id)
                : session.callbacks.onToggleTag(item.id);
            executeStateMutation(op, `${item.label} を適用しました`);
          });
          recChips.appendChild(chip);
        });
        recBox.appendChild(recChips);
      } else {
        const emptyHint = document.createElement('div');
        emptyHint.className = 'qo-empty';
        emptyHint.textContent = current.aiLoading
          ? '本文から最適な候補を分析しています...'
          : 'ローカル一致候補なし（AI分析で意味分類できます）';
        recBox.appendChild(emptyHint);
      }

      body.appendChild(recBox);
    }
  }

  // Segmented Tabs + Compact Sort Toolbar
  const toolbar = document.createElement('div');
  toolbar.className = 'qo-list-toolbar';

  const tabsEl = document.createElement('div');
  tabsEl.className = 'qo-tabs';
  const tabs: Array<{ id: QuickTabMode; label: string }> = [
    { id: 'all', label: 'すべて' },
    { id: 'folders', label: `フォルダ (${filteredFolders.length})` },
    { id: 'tags', label: `タグ (${filteredTags.length})` },
  ];
  for (const tab of tabs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `qo-tab-btn${current.tabMode === tab.id ? ' is-active' : ''}`;
    btn.textContent = tab.label;
    btn.addEventListener('click', () => {
      if (!session) return;
      session.tabMode = tab.id;
      renderPopup();
    });
    tabsEl.appendChild(btn);
  }

  const sortSelect = document.createElement('select');
  sortSelect.className = 'qo-sort-select';
  sortSelect.setAttribute('aria-label', '並び替え');
  const sortOptions: Array<{ id: QuickSortMode; label: string }> = [
    { id: 'recent', label: '最近使用' },
    { id: 'count_desc', label: '多い順' },
    { id: 'custom', label: 'カスタム' },
    { id: 'by_folder', label: 'フォルダ別' },
  ];
  for (const opt of sortOptions) {
    const el = document.createElement('option');
    el.value = opt.id;
    el.textContent = opt.label;
    el.selected = current.sortMode === opt.id;
    sortSelect.appendChild(el);
  }
  sortSelect.addEventListener('change', () => {
    if (!session) return;
    const next = sortSelect.value as QuickSortMode;
    persistedQuickSortMode = next;
    session.sortMode = next;
    renderPopup();
  });

  toolbar.append(tabsEl, sortSelect);
  body.appendChild(toolbar);

  // Folders list
  if (current.tabMode === 'all' || current.tabMode === 'folders') {
    const folderSec = document.createElement('div');
    if (current.tabMode === 'all') {
      const folderTitle = document.createElement('div');
      folderTitle.className = 'qo-section-title';
      folderTitle.textContent = `フォルダ (${filteredFolders.length})`;
      folderSec.appendChild(folderTitle);
    }
    if (filteredFolders.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'qo-empty';
      empty.textContent = qLower
        ? '一致するフォルダなし'
        : 'フォルダがありません';
      folderSec.appendChild(empty);
    } else {
      const chips = document.createElement('div');
      chips.className = 'qo-chips';
      for (const f of filteredFolders) {
        const isSelected = assignedFolders.has(f.id);
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `qo-chip${isSelected ? ' is-selected' : ''}`;
        const dot = document.createElement('span');
        dot.className = 'qo-dot';
        dot.style.backgroundColor = f.color;
        const lbl = document.createElement('span');
        lbl.className = 'qo-chip-label';
        lbl.textContent = `${isSelected ? '✓ ' : ''}${f.name}`;
        chip.append(dot, lbl);
        if (f.autoVaultMedia) {
          const lock = document.createElement('span');
          lock.className = 'qo-vault-icon';
          lock.textContent = '🔒';
          lock.title = '自動Media Vault保存';
          chip.appendChild(lock);
        }
        if (current.sortMode === 'count_desc') {
          const cnt = document.createElement('span');
          cnt.className = 'qo-chip-count';
          cnt.textContent = String(folderCounts[f.id] ?? 0);
          chip.appendChild(cnt);
        }
        chip.addEventListener('click', () => {
          if (!session) return;
          executeStateMutation(
            session.callbacks.onToggleFolder(f.id),
            `フォルダ「${f.name}」を更新しました`,
          );
        });
        chips.appendChild(chip);
      }
      folderSec.appendChild(chips);
    }
    body.appendChild(folderSec);
  }

  // Tags list
  if (current.tabMode === 'all' || current.tabMode === 'tags') {
    const tagSec = document.createElement('div');
    if (current.tabMode === 'all') {
      const tagTitle = document.createElement('div');
      tagTitle.className = 'qo-section-title';
      tagTitle.textContent = `タグ (${filteredTags.length})`;
      tagSec.appendChild(tagTitle);
    }

    if (filteredTags.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'qo-empty';
      empty.textContent = qLower ? '一致するタグなし' : 'タグがありません';
      tagSec.appendChild(empty);
    } else {
      const createTagChip = (t: Tag): HTMLButtonElement => {
        const isSelected = assignedTags.has(t.id);
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `qo-chip${isSelected ? ' is-selected' : ''}`;
        const dot = document.createElement('span');
        dot.className = 'qo-dot';
        dot.style.backgroundColor = t.color;
        const lbl = document.createElement('span');
        lbl.className = 'qo-chip-label';
        lbl.textContent = `${isSelected ? '✓ ' : ''}#${t.name}`;
        chip.append(dot, lbl);
        if (current.sortMode === 'count_desc') {
          const cnt = document.createElement('span');
          cnt.className = 'qo-chip-count';
          cnt.textContent = String(tagCounts[t.id] ?? 0);
          chip.appendChild(cnt);
        }
        chip.addEventListener('click', () => {
          if (!session) return;
          executeStateMutation(
            session.callbacks.onToggleTag(t.id),
            `#${t.name} を更新しました`,
          );
        });
        return chip;
      };

      if (current.sortMode === 'by_folder') {
        const groups = groupTagsByFolder(filteredTags, sortedFolders);
        const groupsEl = document.createElement('div');
        groupsEl.className = 'qo-folder-groups';
        for (const group of groups) {
          const groupEl = document.createElement('div');
          groupEl.className = 'qo-folder-group';

          const headerEl = document.createElement('div');
          headerEl.className = 'qo-folder-group-header';
          const dot = document.createElement('span');
          dot.className = 'qo-dot';
          dot.style.backgroundColor = group.folder?.color ?? '#71717A';
          const nameEl = document.createElement('span');
          nameEl.className = 'qo-folder-group-name';
          nameEl.textContent = group.folder ? `📁 ${group.label}` : '未関連付け';
          const countEl = document.createElement('span');
          countEl.className = 'qo-folder-group-count';
          countEl.textContent = String(group.tags.length);
          headerEl.append(dot, nameEl, countEl);

          const chips = document.createElement('div');
          chips.className = 'qo-chips';
          for (const t of group.tags) {
            chips.appendChild(createTagChip(t));
          }

          groupEl.append(headerEl, chips);
          groupsEl.appendChild(groupEl);
        }
        tagSec.appendChild(groupsEl);
      } else {
        const chips = document.createElement('div');
        chips.className = 'qo-chips';
        for (const t of filteredTags) {
          chips.appendChild(createTagChip(t));
        }
        tagSec.appendChild(chips);
      }
    }
    body.appendChild(tagSec);
  }

  // Footer status
  shell.statusEl.textContent =
    current.statusMessage ?? 'ブックマークを同期しました';
}

function applyQuickPopupHostStyles(host: HTMLElement, bottomPx: number): void {
  host.style.setProperty('all', 'initial', 'important');
  host.style.setProperty('position', 'fixed', 'important');
  host.style.setProperty(
    'right',
    'clamp(20px, calc(100vw - 400px), 96px)',
    'important',
  );
  host.style.setProperty('bottom', `${bottomPx}px`, 'important');
  host.style.setProperty('z-index', '2147483647', 'important');
  host.style.setProperty(
    'width',
    'min(380px, calc(100vw - 32px))',
    'important',
  );
  host.style.setProperty('display', 'block', 'important');
  host.style.setProperty('visibility', 'visible', 'important');
  host.style.setProperty('opacity', '1', 'important');
  host.style.setProperty('pointer-events', 'auto', 'important');
}

export function setQuickOrganizerAiLoading(
  tweetId: string,
  loading: boolean,
): void {
  if (!session || session.state.tweetId !== tweetId) return;
  session.aiLoading = loading;
  if (loading && !session.busy) {
    session.statusMessage = '✨ AI で本文を分析中...';
  }
  renderPopup();
  if (!loading) {
    scheduleAutoHide(9000);
  }
}

export function updateQuickOrganizerPopupState(
  nextState: QuickOrganizeStatePayload,
  opts?: { statusMessage?: string; aiLoading?: boolean },
): void {
  if (!session || !nextState.ok) return;
  if (
    session.state.tweetId &&
    nextState.tweetId &&
    session.state.tweetId !== nextState.tweetId
  ) {
    return;
  }
  session.state = nextState;
  if (opts?.aiLoading !== undefined) {
    session.aiLoading = opts.aiLoading;
  }
  if (nextState.tweetSummary?.authorHandle) {
    session.authorHandle = nextState.tweetSummary.authorHandle;
  }
  if (nextState.tweetSummary?.text) {
    session.tweetText = nextState.tweetSummary.text;
  }
  if (opts?.statusMessage && !session.busy) {
    session.statusMessage = opts.statusMessage;
  }
  renderPopup();
  scheduleAutoHide(9000);
}

export function showQuickOrganizerPopup(params: {
  state: QuickOrganizeStatePayload;
  tweetPreview?: { authorHandle?: string; text?: string };
  initialStatusMessage?: string;
  offsetAboveWidget: boolean;
  callbacks: QuickOrganizerCallbacks;
}): void {
  const mountRoot = document.documentElement || document.body;
  if (!mountRoot) return;

  clearAutoHideTimer();

  const bottomPx = params.offsetAboveWidget ? 72 : 20;
  let host = document.getElementById(QUICK_ORGANIZER_HOST_ID);
  if (host && host.parentNode !== mountRoot) {
    mountRoot.appendChild(host);
  }
  if (!host) {
    host = document.createElement('div');
    host.id = QUICK_ORGANIZER_HOST_ID;
    mountRoot.appendChild(host);
    shadowRootRef = host.attachShadow({ mode: 'open' });
  } else if (!shadowRootRef) {
    shadowRootRef = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  }

  applyQuickPopupHostStyles(host, bottomPx);

  const rawTagSort = params.state.tagSortMode;
  const initialSortMode: QuickSortMode =
    persistedQuickSortMode !== null
      ? persistedQuickSortMode
      : rawTagSort === 'recent' ||
          rawTagSort === 'count_desc' ||
          rawTagSort === 'custom' ||
          rawTagSort === 'by_folder'
        ? rawTagSort
        : 'recent';

  session = {
    state: params.state,
    authorHandle: params.tweetPreview?.authorHandle,
    tweetText: params.tweetPreview?.text,
    offsetAboveWidget: params.offsetAboveWidget,
    callbacks: params.callbacks,
    searchQuery: '',
    sortMode: initialSortMode,
    tabMode: 'all',
    busy: false,
    aiLoading: false,
    statusMessage:
      params.initialStatusMessage ?? 'X ブックマークを同期しました',
    hovered: false,
    inputFocused: false,
    timerId: null,
  };

  renderPopup();
  scheduleAutoHide(11000);
}

export function showQuickRemovePrompt(params: {
  authorHandle?: string;
  tweetText?: string;
  offsetAboveWidget: boolean;
  onKeep: () => Promise<boolean>;
  onPermanentDelete: () => Promise<boolean>;
}): void {
  const mountRoot = document.documentElement || document.body;
  if (!mountRoot) return;

  clearAutoHideTimer();
  session = null;

  const bottomPx = params.offsetAboveWidget ? 72 : 20;
  let host = document.getElementById(QUICK_ORGANIZER_HOST_ID);
  if (host && host.parentNode !== mountRoot) {
    mountRoot.appendChild(host);
  }
  if (!host) {
    host = document.createElement('div');
    host.id = QUICK_ORGANIZER_HOST_ID;
    mountRoot.appendChild(host);
    shadowRootRef = host.attachShadow({ mode: 'open' });
  } else if (!shadowRootRef) {
    shadowRootRef = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  }

  applyQuickPopupHostStyles(host, bottomPx);

  let busy = false;
  let hovered = false;

  const scheduleRemoveAutoHide = (delayMs = 10000) => {
    if (removePromptTimerId !== null) {
      window.clearTimeout(removePromptTimerId);
      removePromptTimerId = null;
    }
    if (hovered || busy) return;
    removePromptTimerId = window.setTimeout(() => {
      closeQuickOrganizerPopup();
    }, delayMs);
  };

  const root = shadowRootRef;
  root.innerHTML = '';
  const styleEl = document.createElement('style');
  styleEl.textContent = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    .qr-card {
      width: 100%;
      border-radius: 14px;
      background: rgba(20, 20, 24, 0.96);
      backdrop-filter: blur(14px);
      border: 1px solid #2E2E36;
      color: #F4F4F6;
      box-shadow: 0 18px 42px rgba(0, 0, 0, 0.62);
      padding: 12px 13px;
      display: flex;
      flex-direction: column;
      gap: 9px;
    }
    .qr-top {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 8px;
    }
    .qr-title {
      font-size: 12px;
      font-weight: 700;
      color: #F4F4F6;
      line-height: 1.4;
    }
    .qr-sub {
      font-size: 11px;
      color: #A1A1AA;
      line-height: 1.4;
    }
    .qr-handle {
      color: #93C5FD;
      font-weight: 600;
    }
    .qr-close {
      width: 22px;
      height: 22px;
      border-radius: 7px;
      border: 1px solid #26262C;
      background: #0A0A0C;
      color: #8E8E98;
      font-size: 13px;
      line-height: 1;
      cursor: pointer;
      flex-shrink: 0;
    }
    .qr-close:hover {
      border-color: rgba(59, 130, 246, 0.6);
      color: #F4F4F6;
    }
    .qr-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      justify-content: flex-end;
    }
    .qr-btn {
      border-radius: 8px;
      padding: 5px 10px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      border: 1px solid #26262C;
      background: #0A0A0C;
      color: #D4D4D8;
      transition: all 0.12s ease;
    }
    .qr-btn:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }
    .qr-btn-keep:hover:not(:disabled) {
      border-color: #3B82F6;
      color: #FFFFFF;
    }
    .qr-btn-trash {
      border-color: rgba(245, 158, 11, 0.45);
      background: rgba(245, 158, 11, 0.14);
      color: #FCD34D;
    }
    .qr-btn-trash:hover:not(:disabled) {
      background: rgba(245, 158, 11, 0.24);
    }
    .qr-btn-perm {
      border-color: rgba(239, 68, 68, 0.55);
      background: rgba(239, 68, 68, 0.18);
      color: #FCA5A5;
    }
    .qr-btn-perm:hover:not(:disabled) {
      background: rgba(239, 68, 68, 0.3);
    }
  `;

  const card = document.createElement('div');
  card.className = 'qr-card';
  card.addEventListener('mouseenter', () => {
    hovered = true;
    if (removePromptTimerId !== null) {
      window.clearTimeout(removePromptTimerId);
      removePromptTimerId = null;
    }
  });
  card.addEventListener('mouseleave', () => {
    hovered = false;
    scheduleRemoveAutoHide(5000);
  });

  const top = document.createElement('div');
  top.className = 'qr-top';

  const textWrap = document.createElement('div');
  const titleEl = document.createElement('div');
  titleEl.className = 'qr-title';
  titleEl.textContent = 'ゴミ箱へ移動しました';

  const subEl = document.createElement('div');
  subEl.className = 'qr-sub';
  if (params.authorHandle) {
    const handleSpan = document.createElement('span');
    handleSpan.className = 'qr-handle';
    handleSpan.textContent = `@${params.authorHandle} `;
    subEl.appendChild(handleSpan);
  }
  const msgSpan = document.createElement('span');
  msgSpan.textContent = 'X のブックマーク解除に合わせて移動しました';
  subEl.appendChild(msgSpan);

  textWrap.append(titleEl, subEl);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'qr-close';
  closeBtn.textContent = '×';
  closeBtn.setAttribute('aria-label', '閉じる');
  closeBtn.addEventListener('click', closeQuickOrganizerPopup);

  top.append(textWrap, closeBtn);

  const actions = document.createElement('div');
  actions.className = 'qr-actions';

  const keepBtn = document.createElement('button');
  keepBtn.type = 'button';
  keepBtn.className = 'qr-btn qr-btn-keep';
  keepBtn.textContent = '残す（元に戻す）';

  const permBtn = document.createElement('button');
  permBtn.type = 'button';
  permBtn.className = 'qr-btn qr-btn-perm';
  permBtn.textContent = '完全に削除';

  const setButtonsBusy = (nextBusy: boolean) => {
    busy = nextBusy;
    keepBtn.disabled = nextBusy;
    permBtn.disabled = nextBusy;
  };

  keepBtn.addEventListener('click', () => {
    if (busy) return;
    setButtonsBusy(true);
    keepBtn.textContent = '復元中...';
    void params.onKeep().then((ok) => {
      if (ok) {
        closeQuickOrganizerPopup();
      } else {
        setButtonsBusy(false);
        keepBtn.textContent = '残す（元に戻す）';
      }
    });
  });

  permBtn.addEventListener('click', () => {
    if (busy) return;
    setButtonsBusy(true);
    permBtn.textContent = '削除中...';
    void params.onPermanentDelete().then((ok) => {
      if (ok) {
        closeQuickOrganizerPopup();
      } else {
        setButtonsBusy(false);
        permBtn.textContent = '完全に削除';
      }
    });
  });

  actions.append(keepBtn, permBtn);
  card.append(top, actions);
  root.append(styleEl, card);
  scheduleRemoveAutoHide(10000);
}
