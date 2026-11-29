import { matchesOrgQuery } from "../dashboard/utils/orgSearch";
import { groupTagsByFolder } from "../dashboard/utils/orgSort";
import type { Folder, QuickOrganizeStatePayload, Tag } from "../types";

const QUICK_ORGANIZER_HOST_ID = "markvault-x-quick-organizer";

export type QuickSortMode = "recent" | "count_desc" | "custom" | "by_folder";

function sortQuickFolders(
  folders: Folder[],
  sortMode: QuickSortMode,
  folderCounts: Record<string, number>,
): Folder[] {
  return [...folders].sort((a, b) => {
    if (sortMode === "recent") {
      const diff = (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0);
      if (diff !== 0) return diff;
      const createdDiff = b.createdAt - a.createdAt;
      return createdDiff !== 0 ? createdDiff : a.order - b.order;
    }
    if (sortMode === "count_desc") {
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
    if (sortMode === "recent") {
      const diff = (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0);
      if (diff !== 0) return diff;
      const createdDiff = b.createdAt - a.createdAt;
      return createdDiff !== 0 ? createdDiff : aOrder - bOrder;
    }
    if (sortMode === "count_desc") {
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
  onCreateAndAssign: (
    kind: "folder" | "tag",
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
  busy: boolean;
  statusMessage: string | null;
  hovered: boolean;
  inputFocused: boolean;
  timerId: number | null;
}

let persistedQuickSortMode: QuickSortMode | null = null;
let session: ActivePopupSession | null = null;
let shadowRootRef: ShadowRoot | null = null;
let escListenerBound = false;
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

function scheduleAutoHide(delayMs = 10000): void {
  clearAutoHideTimer();
  if (!session || session.hovered || session.inputFocused || session.busy) {
    return;
  }
  session.timerId = window.setTimeout(() => {
    closeQuickOrganizerPopup();
  }, delayMs);
}

function handleEscapeKey(e: KeyboardEvent): void {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === "Escape" && document.getElementById(QUICK_ORGANIZER_HOST_ID)) {
    closeQuickOrganizerPopup();
  }
}

export function closeQuickOrganizerPopup(): void {
  clearAutoHideTimer();
  const shadowActive = shadowRootRef?.activeElement as HTMLElement | null;
  if (shadowActive && typeof shadowActive.blur === "function") {
    shadowActive.blur();
  }
  const docActive = document.activeElement as HTMLElement | null;
  if (
    docActive &&
    docActive.id === QUICK_ORGANIZER_HOST_ID &&
    typeof docActive.blur === "function"
  ) {
    docActive.blur();
  }
  session = null;
  shadowRootRef = null;
  popupShell = null;
  if (escListenerBound) {
    window.removeEventListener("keydown", handleEscapeKey);
    escListenerBound = false;
  }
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
    .qo-card {
      width: 100%;
      height: min(76vh, 500px);
      display: flex;
      flex-direction: column;
      border-radius: 16px;
      background: rgba(20, 20, 24, 0.96);
      backdrop-filter: blur(14px);
      border: 1px solid #2E2E36;
      color: #F4F4F6;
      box-shadow: 0 18px 42px rgba(0, 0, 0, 0.62);
      overflow: hidden;
    }
    .qo-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 10px 12px;
      border-bottom: 1px solid #26262C;
      background: #141418;
    }
    .qo-title-wrap {
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .qo-title {
      font-size: 12px;
      font-weight: 700;
      color: #F4F4F6;
      white-space: nowrap;
    }
    .qo-handle {
      font-size: 11px;
      color: #93C5FD;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 115px;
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
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      border: 1px solid #26262C;
      background: #0A0A0C;
      color: #8E8E98;
      transition: all 0.14s ease;
    }
    .qo-rev-btn:hover {
      border-color: rgba(16, 185, 129, 0.6);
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
      border: 1px solid #26262C;
      background: #0A0A0C;
      color: #8E8E98;
      font-size: 14px;
      line-height: 1;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .qo-close:hover {
      border-color: rgba(59, 130, 246, 0.6);
      color: #F4F4F6;
    }
    .qo-controls {
      padding: 8px 12px;
      border-bottom: 1px solid #26262C;
      display: flex;
      flex-direction: column;
      gap: 7px;
      background: #101014;
    }
    .qo-input {
      width: 100%;
      border-radius: 9px;
      border: 1px solid #26262C;
      background: #0A0A0C;
      color: #F4F4F6;
      padding: 6px 10px;
      font-size: 12px;
      outline: none;
    }
    .qo-input:focus {
      border-color: #3B82F6;
    }
    .qo-sort-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 6px;
    }
    .qo-sort-pills {
      display: inline-flex;
      flex-wrap: wrap;
      gap: 2px;
      padding: 2px;
      border-radius: 8px;
      border: 1px solid #26262C;
      background: #0A0A0C;
    }
    .qo-sort-btn {
      border: none;
      background: transparent;
      color: #8E8E98;
      font-size: 10px;
      font-weight: 600;
      padding: 3px 6px;
      border-radius: 6px;
      cursor: pointer;
      white-space: nowrap;
    }
    .qo-sort-btn:hover {
      color: #F4F4F6;
    }
    .qo-sort-btn.is-active {
      background: #3B82F6;
      color: #FFFFFF;
    }
    .qo-body {
      flex: 1;
      min-height: 0;
      padding: 10px 12px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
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
      border: 1px solid #26262C;
      background: rgba(10, 10, 12, 0.55);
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
    .qo-section-title {
      font-size: 10px;
      font-weight: 700;
      color: #8E8E98;
      margin-bottom: 5px;
      display: flex;
      align-items: center;
      justify-content: space-between;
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
      border: 1px solid #26262C;
      background: #0A0A0C;
      color: #E4E4E7;
      padding: 4px 8px;
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.12s ease;
    }
    .qo-chip:hover {
      border-color: rgba(59, 130, 246, 0.6);
      background: #1A1A20;
    }
    .qo-chip.is-selected {
      border-color: #3B82F6;
      background: rgba(59, 130, 246, 0.22);
      color: #FFFFFF;
      font-weight: 600;
    }
    .qo-chip-recent {
      border-color: rgba(16, 185, 129, 0.32);
    }
    .qo-chip-recent.is-selected {
      border-color: #10B981;
      background: rgba(16, 185, 129, 0.22);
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
      max-width: 145px;
    }
    .qo-chip-count {
      font-size: 10px;
      color: #8E8E98;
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
      padding: 5px 8px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      text-align: center;
    }
    .qo-create-btn:hover {
      background: rgba(59, 130, 246, 0.22);
    }
    .qo-empty {
      font-size: 11px;
      color: #71717A;
    }
    .qo-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 7px 12px;
      border-top: 1px solid #26262C;
      background: #141418;
      font-size: 11px;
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

function getRecentQuickStrip(
  folders: Folder[],
  tags: Tag[],
): Array<{
  kind: "folder" | "tag";
  id: string;
  label: string;
  color: string;
  lastUsedAt: number;
}> {
  const combined: Array<{
    kind: "folder" | "tag";
    id: string;
    label: string;
    color: string;
    lastUsedAt: number;
  }> = [];

  for (const f of folders) {
    if ((f.lastUsedAt ?? 0) > 0) {
      combined.push({
        kind: "folder",
        id: f.id,
        label: f.name,
        color: f.color,
        lastUsedAt: f.lastUsedAt ?? 0,
      });
    }
  }
  for (const t of tags) {
    if ((t.lastUsedAt ?? 0) > 0) {
      combined.push({
        kind: "tag",
        id: t.id,
        label: `#${t.name}`,
        color: t.color,
        lastUsedAt: t.lastUsedAt ?? 0,
      });
    }
  }

  return combined.sort((a, b) => b.lastUsedAt - a.lastUsedAt).slice(0, 6);
}

interface PopupShell {
  handleEl: HTMLSpanElement;
  revBtn: HTMLButtonElement;
  input: HTMLInputElement;
  sortPills: HTMLDivElement;
  body: HTMLDivElement;
  statusEl: HTMLSpanElement;
  isComposing: () => boolean;
}

let popupShell: PopupShell | null = null;

function ensurePopupShell(root: ShadowRoot): PopupShell {
  if (popupShell && root.contains(popupShell.input)) {
    return popupShell;
  }

  root.innerHTML = "";
  const styleEl = document.createElement("style");
  styleEl.textContent = buildStyles();
  root.appendChild(styleEl);

  const card = document.createElement("div");
  card.className = "qo-card";
  card.addEventListener("mouseenter", () => {
    if (!session) return;
    session.hovered = true;
    clearAutoHideTimer();
  });
  card.addEventListener("mouseleave", () => {
    if (!session) return;
    session.hovered = false;
    scheduleAutoHide(6000);
  });

  // Header
  const header = document.createElement("div");
  header.className = "qo-header";

  const titleWrap = document.createElement("div");
  titleWrap.className = "qo-title-wrap";

  const brandIcon = document.createElement("span");
  brandIcon.style.cssText =
    "width:18px;height:18px;border-radius:5px;flex-shrink:0;display:inline-flex;align-items:center;justify-content:center;background:linear-gradient(140deg,#3b82f6 0%,#2563eb 55%,#10b981 100%);box-shadow:inset 0 0 0 1px rgba(255,255,255,0.18);";
  brandIcon.innerHTML =
    '<svg width="11" height="11" viewBox="0 0 24 24" fill="none"><path d="M6 4.5C6 3.67 6.67 3 7.5 3H16.5C17.33 3 18 3.67 18 4.5V20.2C18 20.84 17.27 21.21 16.75 20.83L12 17.35L7.25 20.83C6.73 21.21 6 20.84 6 20.2V4.5Z" fill="#fff"/><path d="M9.4 9.5L11.2 11.3L14.9 7.6" stroke="#1d4ed8" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  const titleEl = document.createElement("span");
  titleEl.className = "qo-title";
  titleEl.textContent = "ブックマークを整理";
  const handleEl = document.createElement("span");
  handleEl.className = "qo-handle";
  titleWrap.append(brandIcon, titleEl, handleEl);

  const headerActions = document.createElement("div");
  headerActions.className = "qo-header-actions";

  const revBtn = document.createElement("button");
  revBtn.type = "button";
  revBtn.title = "整理済み状態を切り替え";
  revBtn.addEventListener("click", () => {
    if (!session || session.busy) return;
    const nextVal = !session.state.isReviewed;
    session.busy = true;
    session.statusMessage = "更新中...";
    renderPopup();
    void session.callbacks.onSetReviewed(nextVal).then((nextState) => {
      if (!session) return;
      session.busy = false;
      if (nextState?.ok) {
        session.state = nextState;
        session.statusMessage = nextState.isReviewed
          ? "整理済みにしました"
          : "未整理に戻しました";
      } else {
        session.statusMessage = nextState?.error ?? "更新に失敗しました";
      }
      renderPopup();
      scheduleAutoHide(8000);
    });
  });

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "qo-close";
  closeBtn.textContent = "×";
  closeBtn.setAttribute("aria-label", "閉じる");
  closeBtn.addEventListener("click", closeQuickOrganizerPopup);

  headerActions.append(revBtn, closeBtn);
  header.append(titleWrap, headerActions);

  // Controls (Search + Sort tabs)
  const controls = document.createElement("div");
  controls.className = "qo-controls";

  let composing = false;
  const input = document.createElement("input");
  input.type = "text";
  input.className = "qo-input";
  input.placeholder = "フォルダ / タグを検索または新規作成...";
  input.addEventListener("focus", () => {
    if (!session) return;
    session.inputFocused = true;
    clearAutoHideTimer();
  });
  input.addEventListener("blur", () => {
    if (!session) return;
    session.inputFocused = false;
    scheduleAutoHide(6000);
  });
  input.addEventListener("compositionstart", () => {
    composing = true;
  });
  input.addEventListener("compositionend", () => {
    composing = false;
    if (!session) return;
    session.searchQuery = input.value;
    renderPopup();
  });
  input.addEventListener("input", () => {
    if (!session) return;
    session.searchQuery = input.value;
    if (!composing) {
      renderPopup();
    }
  });
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.isComposing || composing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      closeQuickOrganizerPopup();
    }
  });
  input.addEventListener("keyup", (e) => e.stopPropagation());
  input.addEventListener("keypress", (e) => e.stopPropagation());

  const sortRow = document.createElement("div");
  sortRow.className = "qo-sort-row";
  const sortLabel = document.createElement("span");
  sortLabel.className = "qo-empty";
  sortLabel.textContent = "並び順:";

  const sortPills = document.createElement("div");
  sortPills.className = "qo-sort-pills";
  const sortModes: Array<{ id: QuickSortMode; label: string }> = [
    { id: "recent", label: "最近使用" },
    { id: "count_desc", label: "多い順" },
    { id: "custom", label: "カスタム" },
    { id: "by_folder", label: "フォルダ別" },
  ];
  for (const mode of sortModes) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.sortMode = mode.id;
    btn.className = "qo-sort-btn";
    btn.textContent = mode.label;
    btn.addEventListener("click", () => {
      if (!session) return;
      persistedQuickSortMode = mode.id;
      session.sortMode = mode.id;
      renderPopup();
    });
    sortPills.appendChild(btn);
  }
  sortRow.append(sortLabel, sortPills);
  controls.append(input, sortRow);

  const body = document.createElement("div");
  body.className = "qo-body";

  // Footer
  const footer = document.createElement("div");
  footer.className = "qo-footer";
  const statusEl = document.createElement("span");
  statusEl.className = "qo-status";

  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.className = "qo-open-btn";
  openBtn.textContent = "MarkVault X を開く";
  openBtn.addEventListener("click", () => {
    session?.callbacks.onOpenDashboard();
  });

  footer.append(statusEl, openBtn);

  card.append(header, controls, body, footer);
  root.appendChild(card);

  popupShell = {
    handleEl,
    revBtn,
    input,
    sortPills,
    body,
    statusEl,
    isComposing: () => composing,
  };
  return popupShell;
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

  const sortedFolders = sortQuickFolders(
    folders,
    current.sortMode,
    folderCounts,
  );
  const sortedTags = sortQuickTags(tags, current.sortMode, tagCounts);

  const qRaw = current.searchQuery.trim();
  const qLower = qRaw.replace(/^#+/, "").toLowerCase();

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

  const recentQuick =
    current.sortMode !== "recent" && qLower.length === 0
      ? getRecentQuickStrip(folders, tags)
      : [];

  // Header updates
  if (current.authorHandle) {
    shell.handleEl.textContent = `@${current.authorHandle}`;
    shell.handleEl.style.display = "";
  } else {
    shell.handleEl.textContent = "";
    shell.handleEl.style.display = "none";
  }

  shell.revBtn.className = `qo-rev-btn${current.state.isReviewed ? " is-active" : ""}`;
  shell.revBtn.textContent = current.state.isReviewed ? "✓ 整理済" : "未整理";

  // Input sync without disturbing active IME composition
  if (!shell.isComposing() && shell.input.value !== current.searchQuery) {
    shell.input.value = current.searchQuery;
  }

  // Sort button active state
  for (const btn of shell.sortPills.querySelectorAll<HTMLButtonElement>(
    ".qo-sort-btn",
  )) {
    const isActive = btn.dataset.sortMode === current.sortMode;
    btn.classList.toggle("is-active", isActive);
  }

  // Body rebuild (input remains untouched in DOM)
  const body = shell.body;
  body.replaceChildren();

  if (qLower.length > 0 && (!exactFolderExists || !exactTagExists)) {
    const createRow = document.createElement("div");
    createRow.className = "qo-create-row";
    if (!exactFolderExists) {
      const cleanName = qRaw.replace(/^#+/, "").trim();
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "qo-create-btn";
      btn.textContent = `+ フォルダ「${cleanName}」`;
      btn.addEventListener("click", () => {
        if (!session || session.busy) return;
        session.busy = true;
        session.statusMessage = "フォルダを作成中...";
        renderPopup();
        void session.callbacks
          .onCreateAndAssign("folder", cleanName)
          .then((nextState) => {
            if (!session) return;
            session.busy = false;
            if (nextState?.ok) {
              session.state = nextState;
              session.searchQuery = "";
              session.statusMessage = `フォルダ「${cleanName}」を追加`;
            } else {
              session.statusMessage = nextState?.error ?? "作成に失敗しました";
            }
            renderPopup();
            scheduleAutoHide(8000);
          });
      });
      createRow.appendChild(btn);
    }
    if (!exactTagExists) {
      const cleanName = qRaw.replace(/^#+/, "").trim();
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "qo-create-btn";
      btn.textContent = `+ タグ「#${cleanName}」`;
      btn.addEventListener("click", () => {
        if (!session || session.busy) return;
        session.busy = true;
        session.statusMessage = "タグを作成中...";
        renderPopup();
        void session.callbacks
          .onCreateAndAssign("tag", cleanName)
          .then((nextState) => {
            if (!session) return;
            session.busy = false;
            if (nextState?.ok) {
              session.state = nextState;
              session.searchQuery = "";
              session.statusMessage = `タグ「#${cleanName}」を追加`;
            } else {
              session.statusMessage = nextState?.error ?? "作成に失敗しました";
            }
            renderPopup();
            scheduleAutoHide(8000);
          });
      });
      createRow.appendChild(btn);
    }
    body.appendChild(createRow);
  }

  // Recent quick strip when viewing count_desc or custom
  if (recentQuick.length > 0) {
    const sec = document.createElement("div");
    const secTitle = document.createElement("div");
    secTitle.className = "qo-section-title";
    secTitle.textContent = "最近使用（クイック）";
    sec.appendChild(secTitle);

    const chips = document.createElement("div");
    chips.className = "qo-chips";
    for (const item of recentQuick) {
      const isSelected =
        item.kind === "folder"
          ? assignedFolders.has(item.id)
          : assignedTags.has(item.id);
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `qo-chip qo-chip-recent${isSelected ? " is-selected" : ""}`;
      const dot = document.createElement("span");
      dot.className = "qo-dot";
      dot.style.backgroundColor = item.color;
      const lbl = document.createElement("span");
      lbl.className = "qo-chip-label";
      lbl.textContent =
        item.kind === "folder" ? `📁 ${item.label}` : item.label;
      chip.append(dot, lbl);
      chip.addEventListener("click", () => {
        if (!session || session.busy) return;
        session.busy = true;
        session.statusMessage = "保存中...";
        renderPopup();
        const op =
          item.kind === "folder"
            ? session.callbacks.onToggleFolder(item.id)
            : session.callbacks.onToggleTag(item.id);
        void op.then((nextState) => {
          if (!session) return;
          session.busy = false;
          if (nextState?.ok) {
            session.state = nextState;
            session.statusMessage = "保存しました";
          } else {
            session.statusMessage = nextState?.error ?? "保存に失敗しました";
          }
          renderPopup();
          scheduleAutoHide(8000);
        });
      });
      chips.appendChild(chip);
    }
    sec.appendChild(chips);
    body.appendChild(sec);
  }

  // Folders section
  const folderSec = document.createElement("div");
  const folderTitle = document.createElement("div");
  folderTitle.className = "qo-section-title";
  folderTitle.textContent = `フォルダ (${filteredFolders.length})`;
  folderSec.appendChild(folderTitle);

  if (filteredFolders.length === 0) {
    const empty = document.createElement("div");
    empty.className = "qo-empty";
    empty.textContent = qLower
      ? "一致するフォルダなし"
      : "フォルダがありません";
    folderSec.appendChild(empty);
  } else {
    const chips = document.createElement("div");
    chips.className = "qo-chips";
    for (const f of filteredFolders.slice(0, 18)) {
      const isSelected = assignedFolders.has(f.id);
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `qo-chip${isSelected ? " is-selected" : ""}`;
      const dot = document.createElement("span");
      dot.className = "qo-dot";
      dot.style.backgroundColor = f.color;
      const lbl = document.createElement("span");
      lbl.className = "qo-chip-label";
      lbl.textContent = `${isSelected ? "✓ " : ""}${f.name}`;
      chip.append(dot, lbl);
      if (current.sortMode === "count_desc") {
        const cnt = document.createElement("span");
        cnt.className = "qo-chip-count";
        cnt.textContent = String(folderCounts[f.id] ?? 0);
        chip.appendChild(cnt);
      }
      chip.addEventListener("click", () => {
        if (!session || session.busy) return;
        session.busy = true;
        session.statusMessage = "保存中...";
        renderPopup();
        void session.callbacks.onToggleFolder(f.id).then((nextState) => {
          if (!session) return;
          session.busy = false;
          if (nextState?.ok) {
            session.state = nextState;
            session.statusMessage = "フォルダを更新しました";
          } else {
            session.statusMessage = nextState?.error ?? "更新に失敗しました";
          }
          renderPopup();
          scheduleAutoHide(8000);
        });
      });
      chips.appendChild(chip);
    }
    folderSec.appendChild(chips);
  }
  body.appendChild(folderSec);

  // Tags section
  const tagSec = document.createElement("div");
  const tagTitle = document.createElement("div");
  tagTitle.className = "qo-section-title";
  tagTitle.textContent = `タグ (${filteredTags.length})`;
  tagSec.appendChild(tagTitle);

  if (filteredTags.length === 0) {
    const empty = document.createElement("div");
    empty.className = "qo-empty";
    empty.textContent = qLower ? "一致するタグなし" : "タグがありません";
    tagSec.appendChild(empty);
  } else {
    const createTagChip = (t: Tag): HTMLButtonElement => {
      const isSelected = assignedTags.has(t.id);
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `qo-chip${isSelected ? " is-selected" : ""}`;
      const dot = document.createElement("span");
      dot.className = "qo-dot";
      dot.style.backgroundColor = t.color;
      const lbl = document.createElement("span");
      lbl.className = "qo-chip-label";
      lbl.textContent = `${isSelected ? "✓ " : ""}#${t.name}`;
      chip.append(dot, lbl);
      if (current.sortMode === "count_desc") {
        const cnt = document.createElement("span");
        cnt.className = "qo-chip-count";
        cnt.textContent = String(tagCounts[t.id] ?? 0);
        chip.appendChild(cnt);
      }
      chip.addEventListener("click", () => {
        if (!session || session.busy) return;
        session.busy = true;
        session.statusMessage = "保存中...";
        renderPopup();
        void session.callbacks.onToggleTag(t.id).then((nextState) => {
          if (!session) return;
          session.busy = false;
          if (nextState?.ok) {
            session.state = nextState;
            session.statusMessage = "タグを更新しました";
          } else {
            session.statusMessage = nextState?.error ?? "更新に失敗しました";
          }
          renderPopup();
          scheduleAutoHide(8000);
        });
      });
      return chip;
    };

    if (current.sortMode === "by_folder") {
      const groups = groupTagsByFolder(filteredTags, sortedFolders);
      const groupsEl = document.createElement("div");
      groupsEl.className = "qo-folder-groups";
      for (const group of groups) {
        const groupEl = document.createElement("div");
        groupEl.className = "qo-folder-group";

        const headerEl = document.createElement("div");
        headerEl.className = "qo-folder-group-header";
        const dot = document.createElement("span");
        dot.className = "qo-dot";
        dot.style.backgroundColor = group.folder?.color ?? "#71717A";
        const nameEl = document.createElement("span");
        nameEl.className = "qo-folder-group-name";
        nameEl.textContent = group.folder ? `📁 ${group.label}` : "未関連付け";
        const countEl = document.createElement("span");
        countEl.className = "qo-folder-group-count";
        countEl.textContent = String(group.tags.length);
        headerEl.append(dot, nameEl, countEl);

        const chips = document.createElement("div");
        chips.className = "qo-chips";
        for (const t of group.tags) {
          chips.appendChild(createTagChip(t));
        }

        groupEl.append(headerEl, chips);
        groupsEl.appendChild(groupEl);
      }
      tagSec.appendChild(groupsEl);
    } else {
      const chips = document.createElement("div");
      chips.className = "qo-chips";
      for (const t of filteredTags.slice(0, 20)) {
        chips.appendChild(createTagChip(t));
      }
      tagSec.appendChild(chips);
    }
  }
  body.appendChild(tagSec);

  // Footer status update
  shell.statusEl.textContent =
    current.statusMessage ?? "ブックマークを同期しました";
}

function applyQuickPopupHostStyles(host: HTMLElement, bottomPx: number): void {
  host.style.setProperty("all", "initial", "important");
  host.style.setProperty("position", "fixed", "important");
  host.style.setProperty(
    "right",
    "clamp(20px, calc(100vw - 380px), 96px)",
    "important",
  );
  host.style.setProperty("bottom", `${bottomPx}px`, "important");
  host.style.setProperty("z-index", "2147483647", "important");
  host.style.setProperty(
    "width",
    "min(360px, calc(100vw - 32px))",
    "important",
  );
  host.style.setProperty("display", "block", "important");
  host.style.setProperty("visibility", "visible", "important");
  host.style.setProperty("opacity", "1", "important");
  host.style.setProperty("pointer-events", "auto", "important");
}

export function showQuickOrganizerPopup(params: {
  state: QuickOrganizeStatePayload;
  tweetPreview?: { authorHandle?: string; text?: string };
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
    host = document.createElement("div");
    host.id = QUICK_ORGANIZER_HOST_ID;
    mountRoot.appendChild(host);
    shadowRootRef = host.attachShadow({ mode: "open" });
  } else if (!shadowRootRef) {
    shadowRootRef = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  }

  applyQuickPopupHostStyles(host, bottomPx);

  const rawTagSort = params.state.tagSortMode;
  const initialSortMode: QuickSortMode =
    persistedQuickSortMode !== null
      ? persistedQuickSortMode
      : rawTagSort === "recent" ||
          rawTagSort === "count_desc" ||
          rawTagSort === "custom" ||
          rawTagSort === "by_folder"
        ? rawTagSort
        : "recent";

  session = {
    state: params.state,
    authorHandle: params.tweetPreview?.authorHandle,
    tweetText: params.tweetPreview?.text,
    offsetAboveWidget: params.offsetAboveWidget,
    callbacks: params.callbacks,
    searchQuery: "",
    sortMode: initialSortMode,
    busy: false,
    statusMessage: "X ブックマークを同期しました",
    hovered: false,
    inputFocused: false,
    timerId: null,
  };

  if (!escListenerBound) {
    window.addEventListener("keydown", handleEscapeKey);
    escListenerBound = true;
  }

  renderPopup();
  scheduleAutoHide(10000);
}

export function showQuickRemovePrompt(params: {
  authorHandle?: string;
  tweetText?: string;
  offsetAboveWidget: boolean;
  onTrash: () => Promise<boolean>;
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
    host = document.createElement("div");
    host.id = QUICK_ORGANIZER_HOST_ID;
    mountRoot.appendChild(host);
    shadowRootRef = host.attachShadow({ mode: "open" });
  } else if (!shadowRootRef) {
    shadowRootRef = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  }

  applyQuickPopupHostStyles(host, bottomPx);

  if (!escListenerBound) {
    window.addEventListener("keydown", handleEscapeKey);
    escListenerBound = true;
  }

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
  root.innerHTML = "";
  const styleEl = document.createElement("style");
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

  const card = document.createElement("div");
  card.className = "qr-card";
  card.addEventListener("mouseenter", () => {
    hovered = true;
    if (removePromptTimerId !== null) {
      window.clearTimeout(removePromptTimerId);
      removePromptTimerId = null;
    }
  });
  card.addEventListener("mouseleave", () => {
    hovered = false;
    scheduleRemoveAutoHide(5000);
  });

  const top = document.createElement("div");
  top.className = "qr-top";

  const textWrap = document.createElement("div");
  const titleEl = document.createElement("div");
  titleEl.className = "qr-title";
  titleEl.textContent = "X のブックマークを解除しました";

  const subEl = document.createElement("div");
  subEl.className = "qr-sub";
  if (params.authorHandle) {
    const handleSpan = document.createElement("span");
    handleSpan.className = "qr-handle";
    handleSpan.textContent = `@${params.authorHandle} `;
    subEl.appendChild(handleSpan);
  }
  const msgSpan = document.createElement("span");
  msgSpan.textContent = "MarkVault X からも削除しますか？";
  subEl.appendChild(msgSpan);

  textWrap.append(titleEl, subEl);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "qr-close";
  closeBtn.textContent = "×";
  closeBtn.setAttribute("aria-label", "閉じる");
  closeBtn.addEventListener("click", closeQuickOrganizerPopup);

  top.append(textWrap, closeBtn);

  const actions = document.createElement("div");
  actions.className = "qr-actions";

  const keepBtn = document.createElement("button");
  keepBtn.type = "button";
  keepBtn.className = "qr-btn qr-btn-keep";
  keepBtn.textContent = "残す";
  keepBtn.addEventListener("click", closeQuickOrganizerPopup);

  const trashBtn = document.createElement("button");
  trashBtn.type = "button";
  trashBtn.className = "qr-btn qr-btn-trash";
  trashBtn.textContent = "ゴミ箱へ移動";

  const permBtn = document.createElement("button");
  permBtn.type = "button";
  permBtn.className = "qr-btn qr-btn-perm";
  permBtn.textContent = "完全に削除";

  const setButtonsBusy = (nextBusy: boolean) => {
    busy = nextBusy;
    keepBtn.disabled = nextBusy;
    trashBtn.disabled = nextBusy;
    permBtn.disabled = nextBusy;
  };

  trashBtn.addEventListener("click", () => {
    if (busy) return;
    setButtonsBusy(true);
    trashBtn.textContent = "移動中...";
    void params.onTrash().then((ok) => {
      if (ok) {
        closeQuickOrganizerPopup();
      } else {
        setButtonsBusy(false);
        trashBtn.textContent = "ゴミ箱へ移動";
      }
    });
  });

  permBtn.addEventListener("click", () => {
    if (busy) return;
    setButtonsBusy(true);
    permBtn.textContent = "削除中...";
    void params.onPermanentDelete().then((ok) => {
      if (ok) {
        closeQuickOrganizerPopup();
      } else {
        setButtonsBusy(false);
        permBtn.textContent = "完全に削除";
      }
    });
  });

  actions.append(keepBtn, trashBtn, permBtn);
  card.append(top, actions);
  root.append(styleEl, card);
  scheduleRemoveAutoHide(10000);
}
