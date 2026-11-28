import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  Check,
  CheckCircle2,
  Folder as FolderIcon,
  HardDrive,
  Layers,
  Lock,
  Maximize2,
  Minimize2,
  MousePointerClick,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Tag as TagIcon,
  Undo2,
  X,
} from 'lucide-react';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock';
import { useDashboardStore } from '../store/useDashboardStore';
import {
  TUTORIAL_POPOVER_ATTR,
  hasAnyExternalModal,
  hasAnyOpenPopover,
  hasOtherAppPopover,
} from '../utils/modalStack';

export interface TutorialOverlayProps {
  open: boolean;
  onClose: () => void;
  onStepChange?: (stepId: string) => void;
  onOpenSettings: () => void;
}

interface TutorialPoint {
  icon: ReactNode;
  title: string;
  desc: string;
}

interface TutorialStep {
  id: string;
  targetId?: string;
  scrollTopOnEnter?: boolean;
  interactiveBehind?: boolean;
  preferredDock?: 'bottom-right' | 'bottom-left';
  badge: string;
  title: string;
  description: string;
  mission?: {
    prompt: string;
    completedText: string;
  };
  icon: ReactNode;
  points: TutorialPoint[];
  shortcuts?: Array<{ keys: string[]; label: string }>;
  action?: {
    label: string;
    kind: 'open_settings';
  };
}

export interface HighlightRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

const CARD_WIDTH_MAX = 424;
const CARD_ESTIMATED_HEIGHT = 430;

export function computeRectOverlapArea(
  a: HighlightRect,
  b: HighlightRect,
): number {
  const overlapW = Math.max(
    0,
    Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left),
  );
  const overlapH = Math.max(
    0,
    Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top),
  );
  return overlapW * overlapH;
}

export function computeBestCardOrigin(params: {
  viewport: { width: number; height: number };
  cardSize: { width: number; height: number };
  targetRect: HighlightRect | null;
  preferredDock?: 'bottom-right' | 'bottom-left';
  hasExternalModal?: boolean;
}): { top: number; left: number } {
  const { viewport, cardSize, targetRect, preferredDock, hasExternalModal } =
    params;
  const MARGIN = 16;
  const GAP = 14;
  const cardW = Math.min(cardSize.width, Math.max(240, viewport.width - 16));
  const cardH = Math.min(cardSize.height, Math.max(120, viewport.height - 16));

  const maxLeft = Math.max(MARGIN, viewport.width - cardW - MARGIN);
  const maxTop = Math.max(MARGIN, viewport.height - cardH - MARGIN);

  const clampOrigin = (left: number, top: number) => ({
    left: Math.round(Math.max(MARGIN, Math.min(left, maxLeft))),
    top: Math.round(Math.max(MARGIN, Math.min(top, maxTop))),
  });

  const bottomRight = clampOrigin(
    viewport.width - cardW - MARGIN,
    viewport.height - cardH - MARGIN,
  );
  const bottomLeft = clampOrigin(MARGIN, viewport.height - cardH - MARGIN);
  const topRight = clampOrigin(viewport.width - cardW - MARGIN, MARGIN);
  const topLeft = clampOrigin(MARGIN, MARGIN);
  const centered = clampOrigin(
    (viewport.width - cardW) / 2,
    (viewport.height - cardH) / 2,
  );

  if (hasExternalModal) {
    return bottomRight;
  }

  if (!targetRect) {
    if (preferredDock === 'bottom-left') return bottomLeft;
    if (preferredDock === 'bottom-right') return bottomRight;
    return centered;
  }

  const targetCenterX = targetRect.left + targetRect.width / 2;
  const below = clampOrigin(
    targetCenterX - cardW / 2,
    targetRect.top + targetRect.height + GAP,
  );
  const above = clampOrigin(targetCenterX - cardW / 2, targetRect.top - cardH - GAP);
  const rightOf = clampOrigin(
    targetRect.left + targetRect.width + GAP,
    targetRect.top,
  );
  const leftOf = clampOrigin(targetRect.left - cardW - GAP, targetRect.top);

  const candidates =
    preferredDock === 'bottom-left'
      ? [bottomLeft, bottomRight, leftOf, rightOf, below, above, topLeft, topRight]
      : preferredDock === 'bottom-right'
        ? [bottomRight, bottomLeft, rightOf, leftOf, below, above, topRight, topLeft]
        : [below, above, rightOf, leftOf, bottomRight, bottomLeft, topRight, topLeft];

  let best = candidates[0];
  let bestArea = Infinity;

  for (const candidate of candidates) {
    const area = computeRectOverlapArea(
      { top: candidate.top, left: candidate.left, width: cardW, height: cardH },
      targetRect,
    );
    if (area < bestArea - 1) {
      bestArea = area;
      best = candidate;
      if (area === 0) break;
    }
  }

  return best;
}

export function TutorialOverlay({
  open,
  onClose,
  onStepChange,
  onOpenSettings,
}: TutorialOverlayProps) {
  const activeDrawer = useDashboardStore((s) => s.activeDrawer);
  const searchQuery = useDashboardStore((s) => s.searchQuery);

  const [stepIndex, setStepIndex] = useState(0);
  const [targetRect, setTargetRect] = useState<HighlightRect | null>(null);
  const [hasExternalModal, setHasExternalModal] = useState(false);
  const [hasOtherPopover, setHasOtherPopover] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [completedSteps, setCompletedSteps] = useState<Record<string, boolean>>(
    {},
  );
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const dragStateRef = useRef<{
    startX: number;
    startY: number;
    baseX: number;
    baseY: number;
    minDx: number;
    maxDx: number;
    minDy: number;
    maxDy: number;
  } | null>(null);
  const spotlightRootRef = useRef<HTMLDivElement>(null);
  const cardRootRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [cardSize, setCardSize] = useState<{ width: number; height: number }>({
    width: CARD_WIDTH_MAX,
    height: CARD_ESTIMATED_HEIGHT,
  });
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));

  const steps = useMemo<TutorialStep[]>(
    () => [
      {
        id: 'welcome',
        badge: 'STEP 1 / 7 ・ はじめに',
        title: 'MarkVault X へようこそ！',
        description:
          'X のブックマークを完全ローカル環境で整理・検索・保全するための専用ワークスペースです。実際の画面を触りながら基本操作を体験しましょう。',
        icon: <Bookmark className="h-5 w-5 text-[#3B82F6]" />,
        points: [
          {
            icon: <RefreshCw className="h-4 w-4 text-[#3B82F6]" />,
            title: 'X を開くだけで自動保存',
            desc: 'X のブックマークを見るだけで自動取り込み。複数アカウントの切り替えや統合表示も自由自在です。',
          },
          {
            icon: <FolderIcon className="h-4 w-4 text-[#10B981]" />,
            title: 'フォルダ・タグ・スワイプでサクサク整理',
            desc: '自由なフォルダやタグ、個人メモに加えて、直感的なスワイプ仕分けで一気に片付きます！',
          },
          {
            icon: <Lock className="h-4 w-4 text-amber-400" />,
            title: '元ポストが消えてもローカルでずっと残る',
            desc: 'データはすべてブラウザ内に保存。画像・動画までフル画質でローカル保全できるので安心です。',
          },
        ],
      },
      {
        id: 'sync-x',
        targetId: 'sync-x-btn',
        scrollTopOnEnter: true,
        interactiveBehind: true,
        badge: 'STEP 2 / 7 ・ X 連携 & 同期',
        title: 'X からブックマークを取り込もう',
        description:
          'ハイライトされた「Xで同期」ボタンをクリックすると別タブで X のブックマーク画面が開き、自動で保存が始まります。',
        mission: {
          prompt: 'ハイライトされた「Xで同期」ボタンをクリックしてみよう',
          completedText: 'X を開きました！そのまま「次へ」へ進めます',
        },
        icon: <RefreshCw className="h-5 w-5 text-[#3B82F6]" />,
        points: [
          {
            icon: <RefreshCw className="h-4 w-4 text-[#3B82F6]" />,
            title: '「全件同期」で過去のブクマも一気に取得',
            desc: 'X の画面から「全件同期」を押すと、過去のブックマークも自動で遡ってまとめて取り込めます！',
          },
          {
            icon: <TagIcon className="h-4 w-4 text-[#10B981]" />,
            title: 'X 上でブクマした瞬間にその場で整理',
            desc: 'X でブックマークするとポップアップが出現。ローマ字検索や最近使った順ですぐ仕分けできます。',
          },
          {
            icon: <Lock className="h-4 w-4 text-amber-400" />,
            title: 'X 側で解除しても消えないから安心',
            desc: 'ブックマークを外しても自動では消えず確認ポップアップが出るので、ローカルの保存データを守れます。',
          },
        ],
      },
      {
        id: 'power-search',
        targetId: 'search-bar',
        scrollTopOnEnter: true,
        interactiveBehind: true,
        preferredDock: 'bottom-right',
        badge: 'STEP 3 / 7 ・ 検索 & 絞り込み',
        title: '検索バーで絞り込んでみよう',
        description:
          'ハイライトされた検索バーに文字を入力したり、「？」ボタンで演算子一覧を開いたりして動作を試してみましょう。',
        mission: {
          prompt: 'ハイライトされた検索バーに入力するか「？」を押してみよう',
          completedText: '検索できました！よく使う条件はスマートフォルダに保存できます',
        },
        icon: <Search className="h-5 w-5 text-[#3B82F6]" />,
        points: [
          {
            icon: <Search className="h-4 w-4 text-[#3B82F6]" />,
            title: '演算子検索 & かな／ローマ字対応',
            desc: 'OR / AND / 括弧 / 除外 / @投稿者 / #タグ / folder:名 / has:video などに対応。フォルダ・タグはローマ字入力でもヒットします。',
          },
          {
            icon: <Lock className="h-4 w-4 text-amber-400" />,
            title: 'リロードで隠れる非表示 & ゴミ箱保護',
            desc: '非表示アイテムの一時表示はリロードで自動 OFF になります。削除もまずはゴミ箱に入るので誤削除を防げます。',
          },
        ],
      },
      {
        id: 'swipe-org',
        targetId: 'swipe-org-panel',
        scrollTopOnEnter: true,
        interactiveBehind: true,
        preferredDock: 'bottom-left',
        badge: 'STEP 4 / 7 ・ スワイプ仕分け ①',
        title: 'スワイプ仕分け ①：フォルダ・タグを準備しよう',
        description:
          'スワイプする前に、振り分け先のフォルダやタグを用意しておきましょう。作成したフォルダやタグは上下左右のスワイプ先にも割り当てられます。',
        mission: {
          prompt: 'ハイライトされたエリアでフォルダやタグを作成、または選択してみよう',
          completedText: '準備できました！次は実際にスワイプしてみましょう',
        },
        icon: <FolderIcon className="h-5 w-5 text-[#10B981]" />,
        points: [
          {
            icon: <FolderIcon className="h-4 w-4 text-[#3B82F6]" />,
            title: 'フォルダ作成・タイルクリック & 「+」複数選択',
            desc: '検索欄から色を選んでフォルダを作成し、クリックで即振り分け。「+」で複数フォルダ同時付与や長押し/右クリックで並び替えもできます。',
          },
          {
            icon: <TagIcon className="h-4 w-4 text-[#10B981]" />,
            title: 'タグ作成 & 1〜9 キーで爆速タグ付け',
            desc: 'タグもここから検索・新規作成でき、数字キー（1〜9）で切り替えられます。',
          },
          {
            icon: <SlidersHorizontal className="h-4 w-4 text-amber-400" />,
            title: '作成したフォルダ・タグはスワイプ先にも設定可能',
            desc: '上下左右のスロットボタンを長押し・右クリックすると、各方向へ割り当てるフォルダ・タグを自由に選べます。',
          },
        ],
        shortcuts: [
          { keys: ['1〜9'], label: 'タグ切替' },
        ],
      },
      {
        id: 'swipe-card',
        targetId: 'swipe-card-area',
        scrollTopOnEnter: true,
        interactiveBehind: true,
        preferredDock: 'bottom-right',
        badge: 'STEP 5 / 7 ・ スワイプ仕分け ②',
        title: 'スワイプ仕分け ②：4方向スワイプを試そう！',
        description:
          'ハイライトされたエリアのカードを上下左右へドラッグするか、方向ボタン・矢印キーで振り分けてみましょう。',
        mission: {
          prompt: 'ハイライトされたエリアでスワイプ、または方向ボタン／矢印キーを操作してみよう',
          completedText: '振り分けできました！Z キーですぐ元に戻せます',
        },
        icon: <Layers className="h-5 w-5 text-[#3B82F6]" />,
        points: [
          {
            icon: <SlidersHorizontal className="h-4 w-4 text-[#3B82F6]" />,
            title: '方向ボタンの長押し／右クリックで割り当て変更',
            desc: 'よく使うフォルダやタグ、アーカイブ・スキップを上下左右のスロットに設定すると、ワンアクションで仕分けられます。',
          },
          {
            icon: <Undo2 className="h-4 w-4 text-amber-400" />,
            title: 'Z / Ctrl + Z でやり直し & 投稿者・メモ見返し',
            desc: '間違えても Z キーですぐ戻せるので安心です。整理後は「投稿者」「メモ」タブからまとめて見返せます。',
          },
        ],
        shortcuts: [
          { keys: ['←', '→', '↑', '↓'], label: 'スワイプ' },
          { keys: ['Z'], label: '戻す' },
        ],
      },
      {
        id: 'org-open',
        targetId: 'org-buttons',
        scrollTopOnEnter: true,
        interactiveBehind: true,
        badge: 'STEP 6 / 7 ・ フォルダ & タグ管理',
        title: 'フォルダ・タグを開いて管理してみよう',
        description:
          'ハイライトされた「フォルダ」または「タグ」ボタンをクリックすると、作成したフォルダ・タグでの絞り込みや詳細設定パネルが開きます。',
        mission: {
          prompt: 'ハイライトされた「フォルダ」または「タグ」ボタンをクリックしよう',
          completedText:
            '開けました！項目を長押し／右クリックすると編集や並び替えができます',
        },
        icon: <FolderIcon className="h-5 w-5 text-[#3B82F6]" />,
        points: [
          {
            icon: <SlidersHorizontal className="h-4 w-4 text-[#3B82F6]" />,
            title: '長押し／右クリックで編集 & ドラッグ並び替え',
            desc: '作成したフォルダやタグを長押し・右クリックすると、編集・削除とドラッグでの順番変更ができます。',
          },
          {
            icon: <TagIcon className="h-4 w-4 text-[#10B981]" />,
            title: 'タグを付けるだけで指定フォルダへ自動分類',
            desc: 'タグ編集で「自動追加先フォルダ」を設定しておけば、そのタグを付けた瞬間に自動でフォルダに入ります。',
          },
          {
            icon: <Lock className="h-4 w-4 text-amber-400" />,
            title: 'フォルダに入れたら自動でフル画質保全',
            desc: 'フォルダ設定で「自動ローカル保存」を ON にすると、分類した瞬間に画像・動画を自動で Media Vault へ保存します。',
          },
        ],
      },
      {
        id: 'finish',
        targetId: 'export-settings',
        scrollTopOnEnter: true,
        interactiveBehind: true,
        badge: 'STEP 7 / 7 ・ 一括操作 & 保全・同期',
        title: '一括選択・Media Vault & 自動同期',
        description:
          '最後に便利な管理・保全機能をご紹介します！準備ができたらそのまま使い始めましょう。',
        icon: <HardDrive className="h-5 w-5 text-[#10B981]" />,
        points: [
          {
            icon: <MousePointerClick className="h-4 w-4 text-[#3B82F6]" />,
            title: 'カード長押しで一括選択 & Ctrl + Z',
            desc: '一覧カードを長押しすると選択モードになり、フォルダ移動・タグ付与・ZIP 書き出しを一気に実行できます。',
          },
          {
            icon: <Lock className="h-4 w-4 text-[#10B981]" />,
            title: 'OPFS Media Vault & ストレージ掃除',
            desc: 'フル解像度画像・最高画質 MP4 を保存して元ポスト削除後も再生可能。設定のストレージ管理から孤立キャッシュも掃除できます。',
          },
          {
            icon: <HardDrive className="h-4 w-4 text-amber-400" />,
            title: '更新時・定期の自動同期 & 完全バックアップ ZIP',
            desc: '共有フォルダを指定すれば起動時・更新時・定期実行で自動差分マージ。詳しい仕様はハイライトされた設定内のヘルプページから読めます。',
          },
        ],
        action: {
          label: '設定画面を開く',
          kind: 'open_settings',
        },
      },
    ],
    [],
  );

  const currentStep = steps[stepIndex] ?? steps[0];
  const isInteractiveBehind = Boolean(currentStep?.interactiveBehind);
  const currentMission = currentStep?.mission;
  const isMissionDone = Boolean(completedSteps[currentStep.id]);

  useBodyScrollLock(open && !isInteractiveBehind);

  const markCompleted = useCallback((stepId: string) => {
    setCompletedSteps((prev) => (prev[stepId] ? prev : { ...prev, [stepId]: true }));
  }, []);

  const safeClose = useCallback(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (open) {
      setStepIndex(0);
      setCompletedSteps({});
      setDragOffset({ x: 0, y: 0 });
      setCollapsed(false);
    }
  }, [open]);

  useEffect(() => {
    setDragOffset({ x: 0, y: 0 });
    setCollapsed(false);
  }, [currentStep?.id]);

  useEffect(() => {
    if (open && currentStep?.id) {
      onStepChange?.(currentStep.id);
    }
  }, [open, currentStep?.id, onStepChange]);

  // 操作完了イベントの購読
  useEffect(() => {
    if (!open) return;
    const handleTutorialAction = (e: Event) => {
      const detail = (e as CustomEvent<{ action?: string }>).detail;
      const act = detail?.action;
      if (act === 'sync_x') markCompleted('sync-x');
      if (act === 'search') markCompleted('power-search');
      if (act === 'swipe_card') markCompleted('swipe-card');
      if (act === 'swipe_org') markCompleted('swipe-org');
    };
    window.addEventListener('markvault:tutorial-action', handleTutorialAction);
    return () => {
      window.removeEventListener(
        'markvault:tutorial-action',
        handleTutorialAction,
      );
    };
  }, [open, markCompleted]);

  // ストア状態変化での達成判定
  useEffect(() => {
    if (!open) return;
    if (currentStep.id === 'org-open' && activeDrawer !== null) {
      markCompleted('org-open');
    }
    if (currentStep.id === 'power-search' && searchQuery.trim().length > 0) {
      markCompleted('power-search');
    }
  }, [open, currentStep.id, activeDrawer, searchQuery, markCompleted]);

  const observedTargetsRef = useRef<HTMLElement[]>([]);
  const targetResizeObserverRef = useRef<ResizeObserver | null>(null);

  const syncObservedTargets = useCallback((nextEls: HTMLElement[]) => {
    const observer = targetResizeObserverRef.current;
    if (!observer) return;
    const prevEls = observedTargetsRef.current;
    const same =
      prevEls.length === nextEls.length &&
      prevEls.every((el, idx) => el === nextEls[idx]);
    if (same) return;
    observer.disconnect();
    for (const el of nextEls) {
      observer.observe(el);
    }
    observedTargetsRef.current = nextEls;
  }, []);

  const measureTarget = useCallback(() => {
    if (!open) return;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    setViewport((prev) =>
      prev.width === vw && prev.height === vh ? prev : { width: vw, height: vh },
    );

    const extModal = hasAnyExternalModal();
    setHasExternalModal((prev) => (prev === extModal ? prev : extModal));

    const otherPopover = hasOtherAppPopover(currentStep?.targetId);
    setHasOtherPopover((prev) => (prev === otherPopover ? prev : otherPopover));

    if (!currentStep?.targetId) {
      syncObservedTargets([]);
      setTargetRect((prev) => (prev === null ? prev : null));
      return;
    }

    const candidates = Array.from(
      document.querySelectorAll<HTMLElement>(
        `[data-tutorial-id="${currentStep.targetId}"]`,
      ),
    );
    const visibleEls = candidates.filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });

    if (visibleEls.length === 0) {
      syncObservedTargets([]);
      setTargetRect((prev) => (prev === null ? prev : null));
      return;
    }

    const baseRects = visibleEls.map((el) => el.getBoundingClientRect());
    const anyBaseInViewport = baseRects.some(
      (r) => r.bottom >= 0 && r.top <= vh && r.right >= 0 && r.left <= vw,
    );
    if (!anyBaseInViewport) {
      syncObservedTargets(visibleEls);
      setTargetRect((prev) => (prev === null ? prev : null));
      return;
    }

    const popoverCandidates = Array.from(
      document.querySelectorAll<HTMLElement>(
        `[${TUTORIAL_POPOVER_ATTR}="${currentStep.targetId}"]`,
      ),
    );
    const visiblePopoverEls = popoverCandidates.filter((el) => {
      const r = el.getBoundingClientRect();
      return (
        r.width > 0 &&
        r.height > 0 &&
        r.bottom >= 0 &&
        r.top <= vh &&
        r.right >= 0 &&
        r.left <= vw
      );
    });

    const allEls = [...visibleEls, ...visiblePopoverEls];
    syncObservedTargets(allEls);

    const rects = allEls.map((el) => el.getBoundingClientRect());
    const minLeft = Math.min(...rects.map((r) => r.left));
    const minTop = Math.min(...rects.map((r) => r.top));
    const maxRight = Math.max(...rects.map((r) => r.right));
    const maxBottom = Math.max(...rects.map((r) => r.bottom));

    const pad = 6;
    const left = Math.max(4, Math.round(minLeft - pad));
    const top = Math.max(4, Math.round(minTop - pad));
    const right = Math.min(vw - 4, Math.round(maxRight + pad));
    const bottom = Math.min(vh - 4, Math.round(maxBottom + pad));
    const width = Math.max(0, right - left);
    const height = Math.max(0, bottom - top);

    if (width === 0 || height === 0) {
      setTargetRect((prev) => (prev === null ? prev : null));
      return;
    }

    const nextRect: HighlightRect = { top, left, width, height };
    setTargetRect((prev) =>
      prev &&
      prev.top === nextRect.top &&
      prev.left === nextRect.left &&
      prev.width === nextRect.width &&
      prev.height === nextRect.height
        ? prev
        : nextRect,
    );
  }, [open, currentStep, syncObservedTargets]);

  useEffect(() => {
    if (!open) return;

    if (currentStep?.scrollTopOnEnter && window.scrollY > 12) {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }

    let rafId: number | null = null;
    const scheduleMeasure = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        measureTarget();
      });
    };

    const targetResizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(scheduleMeasure)
        : null;
    targetResizeObserverRef.current = targetResizeObserver;

    const bodyResizeObserver =
      typeof ResizeObserver !== 'undefined' && document.body
        ? new ResizeObserver(scheduleMeasure)
        : null;
    bodyResizeObserver?.observe(document.body);

    const mutationObserver =
      typeof MutationObserver !== 'undefined' && document.body
        ? new MutationObserver((mutations) => {
            const isSelfOnly = mutations.every((m) => {
              const t = m.target;
              return (
                Boolean(spotlightRootRef.current?.contains(t)) ||
                Boolean(cardRootRef.current?.contains(t))
              );
            });
            if (!isSelfOnly) {
              scheduleMeasure();
            }
          })
        : null;
    if (mutationObserver && document.body) {
      mutationObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
          'class',
          'style',
          'aria-modal',
          'data-tutorial-popover',
          'data-app-popover',
          'data-color-picker-popover',
        ],
      });
    }

    scheduleMeasure();
    const timer = window.setTimeout(scheduleMeasure, 120);
    const timer2 = window.setTimeout(scheduleMeasure, 260);

    window.addEventListener('resize', scheduleMeasure, { passive: true });
    window.addEventListener('scroll', scheduleMeasure, {
      passive: true,
      capture: true,
    });
    window.addEventListener('transitionend', scheduleMeasure, { passive: true });

    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      window.clearTimeout(timer);
      window.clearTimeout(timer2);
      targetResizeObserver?.disconnect();
      targetResizeObserverRef.current = null;
      observedTargetsRef.current = [];
      bodyResizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener('resize', scheduleMeasure);
      window.removeEventListener('scroll', scheduleMeasure, { capture: true });
      window.removeEventListener('transitionend', scheduleMeasure);
    };
  }, [open, currentStep, measureTarget]);

  // ガイドカード実測サイズの監視
  useEffect(() => {
    if (!open) return;
    const el = cardRef.current;
    if (!el) return;

    const updateCardSize = () => {
      const r = el.getBoundingClientRect();
      const w = Math.round(r.width);
      const h = Math.round(r.height);
      if (w > 0 && h > 0) {
        setCardSize((prev) =>
          prev.width === w && prev.height === h ? prev : { width: w, height: h },
        );
      }
    };

    updateCardSize();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateCardSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, collapsed, currentStep?.id]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        if (hasAnyExternalModal() || hasAnyOpenPopover()) return;
        e.preventDefault();
        safeClose();
      } else if (
        !isInteractiveBehind &&
        !hasAnyExternalModal() &&
        !hasAnyOpenPopover() &&
        e.key === 'ArrowRight'
      ) {
        e.preventDefault();
        setStepIndex((prev) => (prev < steps.length - 1 ? prev + 1 : prev));
      } else if (
        !isInteractiveBehind &&
        !hasAnyExternalModal() &&
        !hasAnyOpenPopover() &&
        e.key === 'ArrowLeft'
      ) {
        e.preventDefault();
        setStepIndex((prev) => (prev > 0 ? prev - 1 : prev));
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, safeClose, steps.length, isInteractiveBehind]);

  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      const st = dragStateRef.current;
      if (!st) return;
      const nextX = Math.max(
        st.minDx,
        Math.min(st.maxDx, st.baseX + (e.clientX - st.startX)),
      );
      const nextY = Math.max(
        st.minDy,
        Math.min(st.maxDy, st.baseY + (e.clientY - st.startY)),
      );
      setDragOffset({ x: nextX, y: nextY });
    };
    const handlePointerUp = () => {
      dragStateRef.current = null;
    };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, []);

  if (!open) return null;

  const isFirst = stepIndex === 0;
  const isLast = stepIndex === steps.length - 1;
  const shouldShowSpotlight =
    isInteractiveBehind &&
    !hasExternalModal &&
    !hasOtherPopover &&
    targetRect !== null;
  const isSwipeTargetMissing =
    (currentStep.id === 'swipe-org' || currentStep.id === 'swipe-card') &&
    targetRect === null &&
    !hasExternalModal;

  const cardWidth = Math.min(CARD_WIDTH_MAX, Math.max(240, viewport.width - 32));
  const measuredHeight = collapsed
    ? Math.min(cardSize.height, 140)
    : cardSize.height;
  const baseOrigin = computeBestCardOrigin({
    viewport,
    cardSize: { width: cardWidth, height: measuredHeight },
    targetRect: shouldShowSpotlight ? targetRect : null,
    preferredDock: currentStep.preferredDock,
    hasExternalModal,
  });

  const DRAG_MARGIN = 8;
  const clampWidth = Math.min(cardWidth, Math.max(240, viewport.width - 16));
  const clampHeight = Math.min(
    cardSize.height,
    Math.max(88, viewport.height - 16),
  );
  const finalLeft = Math.round(
    Math.max(
      DRAG_MARGIN,
      Math.min(
        baseOrigin.left + dragOffset.x,
        Math.max(DRAG_MARGIN, viewport.width - clampWidth - DRAG_MARGIN),
      ),
    ),
  );
  const finalTop = Math.round(
    Math.max(
      DRAG_MARGIN,
      Math.min(
        baseOrigin.top + dragOffset.y,
        Math.max(DRAG_MARGIN, viewport.height - clampHeight - DRAG_MARGIN),
      ),
    ),
  );

  const cardStyle: React.CSSProperties = {
    position: 'fixed',
    top: finalTop,
    left: finalLeft,
    width: cardWidth,
  };

  const handleStepAction = () => {
    const action = currentStep.action;
    if (!action) return;
    safeClose();
    if (action.kind === 'open_settings') {
      onOpenSettings();
    }
  };

  return (
    <>
      {/* スポットライト（ヘッダーより上・全モーダルより下の専用レイヤー） */}
      {shouldShowSpotlight && targetRect && (
        <div
          ref={spotlightRootRef}
          data-tutorial-root="true"
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-[45]"
        >
          <div
            style={{
              top: targetRect.top,
              left: targetRect.left,
              width: targetRect.width,
              height: targetRect.height,
              boxShadow:
                '0 0 0 9999px rgba(0, 0, 0, 0.36), 0 0 0 2px rgba(59, 130, 246, 0.95), 0 0 24px rgba(59, 130, 246, 0.55)',
            }}
            className="pointer-events-none fixed rounded-xl transition-all duration-200"
          />
        </div>
      )}

      {/* ガイドカード本体（常にモーダル上の操作可能なフローティングレイヤー） */}
      <div
        ref={cardRootRef}
        data-tutorial-root="true"
        className={`fixed inset-0 z-[80] ${isInteractiveBehind ? 'pointer-events-none' : ''}`}
        role="dialog"
        aria-modal={!isInteractiveBehind}
        aria-label="MarkVault X 使い方ガイド"
      >
        {!isInteractiveBehind && (
          <div
            onClick={safeClose}
            className="fixed inset-0 bg-black/45"
            aria-hidden="true"
          />
        )}

        <div
          ref={cardRef}
          style={cardStyle}
          onClick={(e) => e.stopPropagation()}
          className="pointer-events-auto flex max-h-[82vh] w-full max-w-[424px] flex-col overflow-hidden rounded-2xl border border-[#3B82F6]/60 bg-[#141418]/98 text-[#F4F4F6] shadow-2xl"
        >
          {/* ヘッダー（ドラッグで移動可） */}
          <div
            onPointerDown={(e) => {
              if ((e.target as HTMLElement).closest('button')) return;
              const minDx = DRAG_MARGIN - baseOrigin.left;
              const maxDx =
                Math.max(
                  DRAG_MARGIN,
                  viewport.width - clampWidth - DRAG_MARGIN,
                ) - baseOrigin.left;
              const minDy = DRAG_MARGIN - baseOrigin.top;
              const maxDy =
                Math.max(
                  DRAG_MARGIN,
                  viewport.height - clampHeight - DRAG_MARGIN,
                ) - baseOrigin.top;
              dragStateRef.current = {
                startX: e.clientX,
                startY: e.clientY,
                baseX: finalLeft - baseOrigin.left,
                baseY: finalTop - baseOrigin.top,
                minDx,
                maxDx,
                minDy,
                maxDy,
              };
            }}
            className="flex cursor-grab items-center justify-between gap-2 border-b border-[#26262C] bg-[#0A0A0C]/85 px-4 py-2.5 active:cursor-grabbing"
          >
            <div className="flex min-w-0 items-center gap-2">
              <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-[#3B82F6]/30 bg-[#3B82F6]/15">
                {currentStep.icon}
              </span>
              <span className="truncate text-[11px] font-semibold tracking-wide text-[#93C5FD]">
                {currentStep.badge}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => setCollapsed((prev) => !prev)}
                aria-label={collapsed ? 'ガイドを展開' : 'ガイドを折りたたむ'}
                title={collapsed ? 'ガイドを展開' : 'ガイドを折りたたむ'}
                className="rounded-lg p-1 text-[#8E8E98] transition hover:bg-[#26262C] hover:text-[#F4F4F6]"
              >
                {collapsed ? (
                  <Maximize2 className="h-3.5 w-3.5" />
                ) : (
                  <Minimize2 className="h-3.5 w-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={safeClose}
                aria-label="ガイドを閉じる"
                className="rounded-lg p-1 text-[#8E8E98] transition hover:bg-[#26262C] hover:text-[#F4F4F6]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* コンテンツ */}
          {!collapsed && (
            <div className="space-y-3 overflow-y-auto px-4 py-3.5">
              <div className="space-y-1">
                <h2 className="text-[15px] font-bold text-[#F4F4F6]">
                  {currentStep.title}
                </h2>
                <p className="text-xs leading-relaxed text-[#A1A1AA]">
                  {currentStep.description}
                </p>
              </div>

              {isSwipeTargetMissing ? (
                <div className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  <span>
                    現在仕分け対象のポストがありません。上のプルダウンから対象を切り替えるか、X で同期するとここで体験できます（そのまま次へ進めます）。
                  </span>
                </div>
              ) : (
                currentMission && (
                  <div
                    className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium transition ${
                      isMissionDone
                        ? 'border-[#10B981]/60 bg-[#10B981]/15 text-[#6EE7B7]'
                        : 'border-[#3B82F6]/60 bg-[#3B82F6]/15 text-[#93C5FD]'
                    }`}
                  >
                    {isMissionDone ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-[#10B981]" />
                    ) : (
                      <span className="h-2.5 w-2.5 shrink-0 animate-ping rounded-full bg-[#3B82F6]" />
                    )}
                    <span>
                      {isMissionDone
                        ? currentMission.completedText
                        : currentMission.prompt}
                    </span>
                  </div>
                )
              )}

              <div className="space-y-2">
                {currentStep.points.map((pt, idx) => (
                  <div
                    key={idx}
                    className="flex items-start gap-2 rounded-xl border border-[#26262C] bg-[#0A0A0C]/75 px-3 py-2"
                  >
                    <div className="mt-0.5 shrink-0">{pt.icon}</div>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="text-xs font-semibold text-[#F4F4F6]">
                        {pt.title}
                      </div>
                      <p className="text-[11px] leading-relaxed text-[#8E8E98]">
                        {pt.desc}
                      </p>
                    </div>
                  </div>
                ))}
              </div>

              {currentStep.shortcuts && currentStep.shortcuts.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#26262C]/80 bg-[#0A0A0C]/50 px-3 py-2">
                  {currentStep.shortcuts.map((sc, idx) => (
                    <div
                      key={idx}
                      className="inline-flex items-center gap-1 text-[11px] text-[#8E8E98]"
                    >
                      {sc.keys.map((k) => (
                        <kbd
                          key={k}
                          className="rounded border border-[#2E2E36] bg-[#141418] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#F4F4F6]"
                        >
                          {k}
                        </kbd>
                      ))}
                      <span>{sc.label}</span>
                    </div>
                  ))}
                </div>
              )}

              {currentStep.action && (
                <div className="pt-0.5">
                  <button
                    type="button"
                    onClick={handleStepAction}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[#3B82F6]/40 bg-[#3B82F6]/15 px-3.5 py-2 text-xs font-semibold text-[#93C5FD] transition hover:bg-[#3B82F6]/25"
                  >
                    <Settings className="h-3.5 w-3.5" />
                    <span>{currentStep.action.label}</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* フッター */}
          <div className="flex items-center justify-between gap-2 border-t border-[#26262C] bg-[#0A0A0C]/60 px-4 py-2.5">
            <div className="flex items-center gap-1.5">
              {steps.map((st, idx) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setStepIndex(idx)}
                  aria-label={`ステップ ${idx + 1}: ${st.title}`}
                  className={`h-2 rounded-full transition-all ${
                    idx === stepIndex
                      ? 'w-5 bg-[#3B82F6]'
                      : completedSteps[st.id]
                        ? 'w-2 bg-[#10B981]'
                        : 'w-2 bg-[#26262C] hover:bg-[#8E8E98]'
                  }`}
                />
              ))}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {isFirst ? (
                <button
                  type="button"
                  onClick={safeClose}
                  className="shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-medium whitespace-nowrap text-[#8E8E98] transition hover:bg-[#26262C] hover:text-[#F4F4F6]"
                >
                  スキップ
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setStepIndex((prev) => Math.max(0, prev - 1))}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#26262C] bg-[#141418] px-3 py-1.5 text-xs font-medium whitespace-nowrap text-[#F4F4F6] transition hover:border-[#3B82F6]/60"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  戻る
                </button>
              )}

              {isLast ? (
                <button
                  type="button"
                  onClick={safeClose}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#3B82F6] px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap text-white transition hover:bg-[#2563EB]"
                >
                  <Check className="h-3.5 w-3.5" />
                  はじめる
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    setStepIndex((prev) => Math.min(steps.length - 1, prev + 1))
                  }
                  className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap text-white transition ${
                    isMissionDone
                      ? 'bg-[#10B981] hover:bg-[#059669]'
                      : 'bg-[#3B82F6] hover:bg-[#2563EB]'
                  }`}
                >
                  {isFirst ? '始める' : '次へ'}
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
