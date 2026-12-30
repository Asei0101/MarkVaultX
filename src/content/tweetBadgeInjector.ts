import type {
  GetTweetBadgesBatchResponse,
  TweetBadgeInfo,
} from '../types';

export type XTheme = 'light' | 'dim' | 'dark';

export interface ChipColorTokens {
  bg: string;
  hoverBg: string;
  border: string;
  text: string;
  icon: string;
}

export interface BadgeInsertionAnchor {
  parent: HTMLElement;
  before: Node | null;
}

export interface TweetBadgeInjectorOptions {
  fetchBadgesBatch: (
    tweetIds: string[],
  ) => Promise<GetTweetBadgesBatchResponse | null>;
  onOpenOrganizer: (tweetId: string) => void;
  isContextInvalidated?: () => boolean;
}

const BADGE_HOST_CLASS = 'mvx-inline-badge-host';
const BADGE_HOST_ATTR = 'data-mvx-inline-badge';
const MAX_VISIBLE_FOLDERS = 4;
const MAX_VISIBLE_TAGS = 6;
const MAX_BATCH_SIZE = 80;
const FALLBACK_ACCENT_HEX = '#3B82F6';

const STATUS_ID_RE = /\/status\/(\d+)/;
const NON_PERMALINK_SUFFIX_RE =
  /\/status\/\d+\/(?:photo|video|analytics|retweets|likes|quotes|history)(?:[/?#]|$)/i;

function parseRgbString(
  rgb: string,
): { r: number; g: number; b: number; a: number } | null {
  const match = rgb.match(
    /rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)/i,
  );
  if (!match) return null;
  const r = Number(match[1]);
  const g = Number(match[2]);
  const b = Number(match[3]);
  const a = match[4] !== undefined ? Number(match[4]) : 1;
  if (
    !Number.isFinite(r) ||
    !Number.isFinite(g) ||
    !Number.isFinite(b) ||
    !Number.isFinite(a)
  ) {
    return null;
  }
  return { r, g, b, a };
}

export function detectXThemeFromBg(bgColor: string): XTheme {
  const parsed = parseRgbString(bgColor);
  if (!parsed || parsed.a === 0) return 'dark';
  const luminance = 0.299 * parsed.r + 0.587 * parsed.g + 0.114 * parsed.b;
  if (luminance >= 180) return 'light';
  if (luminance < 15) return 'dark';
  return 'dim';
}

export function detectCurrentXTheme(): XTheme {
  try {
    const bodyBg = document.body
      ? window.getComputedStyle(document.body).backgroundColor
      : '';
    const bodyParsed = parseRgbString(bodyBg);
    if (bodyParsed && bodyParsed.a > 0) {
      return detectXThemeFromBg(bodyBg);
    }
    const htmlBg = document.documentElement
      ? window.getComputedStyle(document.documentElement).backgroundColor
      : '';
    return detectXThemeFromBg(htmlBg);
  } catch {
    return 'dark';
  }
}

export function parseHexColor(
  hex: string,
): { r: number; g: number; b: number } | null {
  const trimmed = (hex || '').trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(trimmed)) {
    const r = parseInt(trimmed[0] + trimmed[0], 16);
    const g = parseInt(trimmed[1] + trimmed[1], 16);
    const b = parseInt(trimmed[2] + trimmed[2], 16);
    return { r, g, b };
  }
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) {
    const r = parseInt(trimmed.slice(0, 2), 16);
    const g = parseInt(trimmed.slice(2, 4), 16);
    const b = parseInt(trimmed.slice(4, 6), 16);
    return { r, g, b };
  }
  return null;
}

function rgbToHsl(
  r: number,
  g: number,
  b: number,
): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;

  if (d !== 0) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
        break;
    }
    h /= 6;
  }

  return {
    h: Math.round(h * 360),
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

export function computeChipColors(
  hex: string,
  theme: XTheme,
  kind: 'folder' | 'tag',
): ChipColorTokens {
  const rgb = parseHexColor(hex) ?? parseHexColor(FALLBACK_ACCENT_HEX)!;
  const { h, s, l } = rgbToHsl(rgb.r, rgb.g, rgb.b);

  if (theme === 'light') {
    const bgAlpha = kind === 'folder' ? 0.1 : 0.08;
    const hoverAlpha = kind === 'folder' ? 0.17 : 0.14;
    const borderAlpha = kind === 'folder' ? 0.26 : 0.22;
    const textL = Math.min(l, 36);
    const textS = s < 15 ? s : Math.max(s, 48);
    const iconL = Math.min(l, 42);
    return {
      bg: `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${bgAlpha})`,
      hoverBg: `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${hoverAlpha})`,
      border: `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${borderAlpha})`,
      text: `hsl(${h}, ${textS}%, ${textL}%)`,
      icon: `hsl(${h}, ${textS}%, ${iconL}%)`,
    };
  }

  // dim / dark
  const bgAlpha =
    kind === 'folder'
      ? theme === 'dim'
        ? 0.15
        : 0.14
      : theme === 'dim'
        ? 0.11
        : 0.1;
  const hoverAlpha = kind === 'folder' ? 0.24 : 0.19;
  const borderAlpha = kind === 'folder' ? 0.28 : 0.22;
  const textL = Math.max(73, Math.min(86, l < 55 ? 77 : l + 16));
  const textS = s < 15 ? s : Math.min(92, Math.max(s, 62));
  const iconL = Math.max(66, Math.min(80, l < 55 ? 70 : l + 10));

  return {
    bg: `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${bgAlpha})`,
    hoverBg: `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${hoverAlpha})`,
    border: `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${borderAlpha})`,
    text: `hsl(${h}, ${textS}%, ${textL}%)`,
    icon: `hsl(${h}, ${textS}%, ${iconL}%)`,
  };
}

export function buildBadgeRenderSignature(
  info: TweetBadgeInfo,
  theme: XTheme,
): string {
  const f = info.folders
    .map((item) => `${item.id}:${item.name}:${item.color}`)
    .join('|');
  const t = info.tags
    .map((item) => `${item.id}:${item.name}:${item.color}`)
    .join('|');
  const acc = (info.sourceAccountLabels ?? []).join(',');
  return `${theme}::${info.tweetId}::${info.isReviewed ? 1 : 0}::A[${acc}]::F[${f}]::T[${t}]`;
}

function isInsideQuotedTweet(el: Element, article: HTMLElement): boolean {
  const embedded = el.closest('[data-slot="embedded-tweet-frame"]');
  if (embedded && article.contains(embedded)) return true;

  // 旧 X DOM では引用ポストが role="link" かつ内部に別の avatar / tweetText を持つコンテナになる
  let cur: Element | null = el.parentElement;
  while (cur && cur !== article) {
    if (
      cur.getAttribute('role') === 'link' &&
      cur.tagName !== 'A' &&
      (cur.querySelector('[data-testid="Tweet-User-Avatar"]') ||
        cur.querySelector('[data-testid="User-Name"]'))
    ) {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

export function extractTweetIdFromArticle(
  article: HTMLElement,
  pathname = typeof location !== 'undefined' ? location.pathname : '',
): string | null {
  // 1. 新版 x-web の data-href ラッパー
  const dataHrefWrapper = article.closest('[data-href*="/status/"]');
  const wrapperHref = dataHrefWrapper?.getAttribute('data-href') || '';
  const wrapperMatch = wrapperHref.match(STATUS_ID_RE);
  if (wrapperMatch?.[1]) return wrapperMatch[1];

  // 2. <time> を包むパーマリンク <a>（タイムライン上で最も確実）
  const timeEls = Array.from(article.querySelectorAll('time'));
  for (const timeEl of timeEls) {
    if (isInsideQuotedTweet(timeEl, article)) continue;
    const anchor = timeEl.closest('a[href*="/status/"]');
    if (!anchor) continue;
    const match = (anchor.getAttribute('href') || '').match(STATUS_ID_RE);
    if (match?.[1]) return match[1];
  }

  // 3. 引用枠外の /status/ リンク（写真/動画/アナリティクス以外の本体URLを優先）
  const links = Array.from(
    article.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]'),
  ).filter((a) => !isInsideQuotedTweet(a, article));

  for (const link of links) {
    const href = link.getAttribute('href') || '';
    if (NON_PERMALINK_SUFFIX_RE.test(href)) continue;
    const match = href.match(STATUS_ID_RE);
    if (match?.[1]) return match[1];
  }

  for (const link of links) {
    const href = link.getAttribute('href') || '';
    const match = href.match(STATUS_ID_RE);
    if (match?.[1]) return match[1];
  }

  // 4. ポスト詳細ページのメインポスト（リンクが無い構造のフォールバック）
  const pageMatch = pathname.match(STATUS_ID_RE);
  if (pageMatch?.[1]) {
    const allArticles = document.querySelectorAll('article');
    if (allArticles.length > 0 && allArticles[0] === article) {
      return pageMatch[1];
    }
  }

  return null;
}

export function findBadgeInsertionAnchor(
  article: HTMLElement,
): BadgeInsertionAnchor | null {
  // 1. アクションバー（[role="group"] で返信・いいね・ブックマークを含むもの）のすぐ上
  const groups = Array.from(
    article.querySelectorAll<HTMLElement>('[role="group"]'),
  );
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    const group = groups[i];
    if (isInsideQuotedTweet(group, article)) continue;
    const hasActionButton = Boolean(
      group.querySelector(
        '[data-testid="bookmark"], [data-testid="removeBookmark"], [data-testid="like"], [data-testid="unlike"], [data-testid="reply"], [data-engagement-action="bookmark"], [data-engagement-action="removeBookmark"]',
      ),
    );
    if (hasActionButton && group.parentElement) {
      return { parent: group.parentElement, before: group };
    }
  }

  // 2. 新版 x-web 等で role="group" が無い場合: ブックマークボタンの親コンテナの直前
  const bmBtn = article.querySelector<HTMLElement>(
    '[data-testid="bookmark"], [data-testid="removeBookmark"], [data-engagement-action="bookmark"], [data-engagement-action="removeBookmark"]',
  );
  if (bmBtn && !isInsideQuotedTweet(bmBtn, article)) {
    let container: HTMLElement | null = bmBtn.parentElement;
    while (
      container &&
      container.parentElement &&
      container.parentElement !== article &&
      container.children.length < 3
    ) {
      container = container.parentElement;
    }
    if (container && container.parentElement) {
      return { parent: container.parentElement, before: container };
    }
  }

  return null;
}

function getNeutralThemeTokens(theme: XTheme): {
  subtleText: string;
  subtleBg: string;
  subtleHoverBg: string;
  subtleBorder: string;
  plusColor: string;
  plusHoverBg: string;
} {
  if (theme === 'light') {
    return {
      subtleText: '#536471',
      subtleBg: 'rgba(15, 20, 25, 0.04)',
      subtleHoverBg: 'rgba(15, 20, 25, 0.09)',
      subtleBorder: 'rgba(15, 20, 25, 0.13)',
      plusColor: '#536471',
      plusHoverBg: 'rgba(15, 20, 25, 0.08)',
    };
  }
  if (theme === 'dim') {
    return {
      subtleText: '#8B98A5',
      subtleBg: 'rgba(255, 255, 255, 0.05)',
      subtleHoverBg: 'rgba(255, 255, 255, 0.11)',
      subtleBorder: 'rgba(255, 255, 255, 0.14)',
      plusColor: '#8B98A5',
      plusHoverBg: 'rgba(255, 255, 255, 0.1)',
    };
  }
  return {
    subtleText: '#71767B',
    subtleBg: 'rgba(255, 255, 255, 0.05)',
    subtleHoverBg: 'rgba(255, 255, 255, 0.11)',
    subtleBorder: 'rgba(255, 255, 255, 0.14)',
    plusColor: '#71767B',
    plusHoverBg: 'rgba(255, 255, 255, 0.1)',
  };
}

function buildShadowStyles(theme: XTheme): string {
  const neutral = getNeutralThemeTokens(theme);
  return `
    :host {
      display: block !important;
      width: 100% !important;
      box-sizing: border-box !important;
      margin: 8px 0 2px !important;
      font-family: "TwitterChirp", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif !important;
      line-height: 1 !important;
      -webkit-font-smoothing: antialiased !important;
    }
    .mvx-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 5px;
      min-height: 22px;
    }
    .mvx-chip {
      all: unset;
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      height: 21px;
      padding: 0 8px;
      border-radius: 9999px;
      font-size: 11.5px;
      font-weight: 500;
      letter-spacing: 0.01em;
      line-height: 1;
      max-width: 156px;
      cursor: pointer;
      user-select: none;
      border: 1px solid var(--chip-border, ${neutral.subtleBorder});
      background: var(--chip-bg, ${neutral.subtleBg});
      color: var(--chip-text, ${neutral.subtleText});
      transition: background-color 0.14s ease, border-color 0.14s ease, opacity 0.14s ease;
    }
    .mvx-chip:hover {
      background: var(--chip-hover-bg, ${neutral.subtleHoverBg});
    }
    .mvx-chip:focus-visible {
      outline: 2px solid #1D9BF0;
      outline-offset: 1px;
    }
    .mvx-chip-icon {
      width: 11px;
      height: 11px;
      flex-shrink: 0;
      color: var(--chip-icon, currentColor);
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .mvx-chip-hash {
      font-weight: 700;
      font-size: 11px;
      opacity: 0.85;
      color: var(--chip-icon, currentColor);
      flex-shrink: 0;
      margin-right: -1px;
    }
    .mvx-chip-label {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .mvx-chip-unorganized {
      opacity: 0.72;
      padding: 0 7px;
      font-size: 11px;
      border-style: dashed;
    }
    .mvx-chip-unorganized:hover {
      opacity: 1;
    }
    .mvx-chip-more {
      padding: 0 7px;
      font-size: 11px;
      font-weight: 600;
      color: ${neutral.subtleText};
      background: ${neutral.subtleBg};
      border-color: ${neutral.subtleBorder};
    }
    .mvx-chip-more:hover {
      background: ${neutral.subtleHoverBg};
    }
    .mvx-account-pill {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      height: 21px;
      padding: 0 7px;
      border-radius: 9999px;
      font-size: 11px;
      font-weight: 600;
      line-height: 1;
      max-width: 148px;
      user-select: none;
      color: ${neutral.subtleText};
      background: ${neutral.subtleBg};
      border: 1px dashed ${neutral.subtleBorder};
    }
    .mvx-edit-btn {
      all: unset;
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 21px;
      height: 21px;
      border-radius: 9999px;
      color: ${neutral.plusColor};
      cursor: pointer;
      opacity: 0.42;
      transition: opacity 0.14s ease, background-color 0.14s ease, color 0.14s ease;
    }
    .mvx-row:hover .mvx-edit-btn,
    .mvx-edit-btn:focus-visible {
      opacity: 0.92;
    }
    .mvx-edit-btn:hover {
      background: ${neutral.plusHoverBg};
      opacity: 1;
    }
    .mvx-edit-btn:focus-visible {
      outline: 2px solid #1D9BF0;
      outline-offset: 1px;
    }
  `;
}

const FOLDER_SVG =
  '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>';

const BOOKMARK_SVG =
  '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/></svg>';

const PLUS_SVG =
  '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>';

const USER_SVG =
  '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>';

export class TweetBadgeInjector {
  private readonly options: TweetBadgeInjectorOptions;
  private enabled = true;
  private started = false;
  private currentTheme: XTheme = 'dark';
  private cache = new Map<string, TweetBadgeInfo | null>();
  private inFlightIds = new Set<string>();
  private pendingQueryIds = new Set<string>();
  private scanTimer: number | null = null;
  private fetchTimer: number | null = null;
  private domObserver: MutationObserver | null = null;
  private themeObserver: MutationObserver | null = null;

  constructor(options: TweetBadgeInjectorOptions) {
    this.options = options;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.currentTheme = detectCurrentXTheme();

    if (typeof MutationObserver !== 'undefined') {
      const target = document.body || document.documentElement;
      if (target) {
        this.domObserver = new MutationObserver((mutations) => {
          if (!this.enabled) return;
          let shouldScan = false;
          for (const m of mutations) {
            if (m.addedNodes.length === 0) continue;
            for (const node of Array.from(m.addedNodes)) {
              if (
                node instanceof HTMLElement &&
                node.hasAttribute(BADGE_HOST_ATTR)
              ) {
                continue;
              }
              shouldScan = true;
              break;
            }
            if (shouldScan) break;
          }
          if (shouldScan) {
            this.scheduleScan();
          }
        });
        this.domObserver.observe(target, { childList: true, subtree: true });
      }

      if (document.body) {
        this.themeObserver = new MutationObserver(() => {
          const nextTheme = detectCurrentXTheme();
          if (nextTheme !== this.currentTheme) {
            this.currentTheme = nextTheme;
            this.rerenderAllMountedBadges();
          }
        });
        this.themeObserver.observe(document.body, {
          attributes: true,
          attributeFilter: ['style', 'class'],
        });
      }
    }

    this.scheduleScan(50);
  }

  stop(): void {
    this.started = false;
    if (this.scanTimer !== null) {
      window.clearTimeout(this.scanTimer);
      this.scanTimer = null;
    }
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.domObserver?.disconnect();
    this.domObserver = null;
    this.themeObserver?.disconnect();
    this.themeObserver = null;
    this.removeAllBadges();
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (!enabled) {
      this.removeAllBadges();
    } else {
      this.scheduleScan(30);
    }
  }

  updateTweetBadge(tweetId: string, info: TweetBadgeInfo | null): void {
    if (!tweetId) return;
    this.cache.set(tweetId, info);
    if (!this.enabled) return;
    this.applyBadgeToMatchingArticles(tweetId, info);
  }

  refreshVisibleTweets(opts: { clearCache?: boolean } = {}): void {
    if (opts.clearCache) {
      this.cache.clear();
    }
    if (!this.enabled) return;
    const articles = this.collectArticles();
    const visibleIds: string[] = [];
    for (const article of articles) {
      const tweetId = extractTweetIdFromArticle(article);
      if (tweetId) {
        visibleIds.push(tweetId);
      }
    }
    if (visibleIds.length === 0) return;
    for (const id of visibleIds) {
      this.pendingQueryIds.add(id);
    }
    this.scheduleFetch(20);
  }

  private scheduleScan(delayMs = 100): void {
    if (!this.enabled) return;
    if (this.options.isContextInvalidated?.()) return;
    if (this.scanTimer !== null) return;
    this.scanTimer = window.setTimeout(() => {
      this.scanTimer = null;
      this.scanDom();
    }, delayMs);
  }

  private scheduleFetch(delayMs = 60): void {
    if (!this.enabled) return;
    if (this.options.isContextInvalidated?.()) return;
    if (this.fetchTimer !== null) return;
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      void this.flushPendingQueries();
    }, delayMs);
  }

  private collectArticles(): HTMLElement[] {
    const legacy = Array.from(
      document.querySelectorAll<HTMLElement>('article[data-testid="tweet"]'),
    );
    if (legacy.length > 0) return legacy;
    return Array.from(document.querySelectorAll<HTMLElement>('article')).filter(
      (a) => !a.closest('[data-slot="embedded-tweet-frame"]'),
    );
  }

  private scanDom(): void {
    if (!this.enabled || this.options.isContextInvalidated?.()) return;
    const nextTheme = detectCurrentXTheme();
    if (nextTheme !== this.currentTheme) {
      this.currentTheme = nextTheme;
    }

    const articles = this.collectArticles();
    for (const article of articles) {
      const tweetId = extractTweetIdFromArticle(article);
      if (!tweetId) continue;

      if (this.cache.has(tweetId)) {
        const cached = this.cache.get(tweetId) ?? null;
        this.renderBadgeOnArticle(article, tweetId, cached);
      } else if (!this.inFlightIds.has(tweetId)) {
        this.pendingQueryIds.add(tweetId);
      }
    }

    if (this.pendingQueryIds.size > 0) {
      this.scheduleFetch(50);
    }
  }

  private async flushPendingQueries(): Promise<void> {
    if (!this.enabled || this.options.isContextInvalidated?.()) return;
    if (this.pendingQueryIds.size === 0) return;

    const batch: string[] = [];
    for (const id of this.pendingQueryIds) {
      if (this.inFlightIds.has(id)) continue;
      batch.push(id);
      this.pendingQueryIds.delete(id);
      this.inFlightIds.add(id);
      if (batch.length >= MAX_BATCH_SIZE) break;
    }

    if (batch.length === 0) return;

    try {
      const res = await this.options.fetchBadgesBatch(batch);
      if (!res || !res.ok) return;

      if (!res.enabled) {
        this.enabled = false;
        this.removeAllBadges();
        return;
      }

      for (const id of batch) {
        const info = res.badges[id] ?? null;
        this.cache.set(id, info);
      }

      const articles = this.collectArticles();
      const batchSet = new Set(batch);
      for (const article of articles) {
        const tweetId = extractTweetIdFromArticle(article);
        if (!tweetId || !batchSet.has(tweetId)) continue;
        this.renderBadgeOnArticle(
          article,
          tweetId,
          this.cache.get(tweetId) ?? null,
        );
      }
    } finally {
      for (const id of batch) {
        this.inFlightIds.delete(id);
      }
      if (this.pendingQueryIds.size > 0) {
        this.scheduleFetch(60);
      }
    }
  }

  private applyBadgeToMatchingArticles(
    tweetId: string,
    info: TweetBadgeInfo | null,
  ): void {
    const articles = this.collectArticles();
    for (const article of articles) {
      const id = extractTweetIdFromArticle(article);
      if (id === tweetId) {
        this.renderBadgeOnArticle(article, tweetId, info);
      }
    }
  }

  private rerenderAllMountedBadges(): void {
    if (!this.enabled) return;
    const articles = this.collectArticles();
    for (const article of articles) {
      const tweetId = extractTweetIdFromArticle(article);
      if (!tweetId || !this.cache.has(tweetId)) continue;
      this.renderBadgeOnArticle(
        article,
        tweetId,
        this.cache.get(tweetId) ?? null,
      );
    }
  }

  private removeAllBadges(): void {
    const hosts = document.querySelectorAll(`[${BADGE_HOST_ATTR}]`);
    hosts.forEach((el) => el.remove());
  }

  private renderBadgeOnArticle(
    article: HTMLElement,
    tweetId: string,
    info: TweetBadgeInfo | null,
  ): void {
    const existingHost = article.querySelector<HTMLElement>(
      `[${BADGE_HOST_ATTR}]`,
    );

    if (!info || !info.bookmarked) {
      if (existingHost) {
        existingHost.remove();
      }
      return;
    }

    const signature = buildBadgeRenderSignature(info, this.currentTheme);
    if (
      existingHost &&
      existingHost.getAttribute('data-mvx-signature') === signature
    ) {
      return;
    }

    const anchor = findBadgeInsertionAnchor(article);
    if (!anchor) return;

    let host = existingHost;
    if (!host) {
      host = document.createElement('div');
      host.className = BADGE_HOST_CLASS;
      host.setAttribute(BADGE_HOST_ATTR, 'true');
      host.attachShadow({ mode: 'open' });
      anchor.parent.insertBefore(host, anchor.before);
    } else if (host.parentElement !== anchor.parent) {
      anchor.parent.insertBefore(host, anchor.before);
    }

    host.setAttribute('data-mvx-tweet-id', tweetId);
    host.setAttribute('data-mvx-signature', signature);

    const shadow = host.shadowRoot;
    if (!shadow) return;

    const style = document.createElement('style');
    style.textContent = buildShadowStyles(this.currentTheme);

    const row = document.createElement('div');
    row.className = 'mvx-row';
    row.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    const openOrganizer = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      this.options.onOpenOrganizer(tweetId);
    };

    const sourceAccounts = info.sourceAccountLabels ?? [];
    if (sourceAccounts.length > 0) {
      const accPill = document.createElement('span');
      accPill.className = 'mvx-account-pill';
      accPill.title = `別アカウント (${sourceAccounts.join(', ')}) のブックマーク・タグ`;

      const icon = document.createElement('span');
      icon.className = 'mvx-chip-icon';
      icon.innerHTML = USER_SVG;

      const label = document.createElement('span');
      label.className = 'mvx-chip-label';
      label.textContent =
        sourceAccounts.length === 1
          ? sourceAccounts[0]
          : `${sourceAccounts[0]} +${sourceAccounts.length - 1}`;

      accPill.append(icon, label);
      row.appendChild(accPill);
    }

    const hasOrg = info.folders.length > 0 || info.tags.length > 0;

    if (!hasOrg) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'mvx-chip mvx-chip-unorganized';
      chip.title = 'MarkVault X でブックマーク済み（クリックしてフォルダ・タグを整理）';
      chip.addEventListener('click', openOrganizer);

      const icon = document.createElement('span');
      icon.className = 'mvx-chip-icon';
      icon.innerHTML = BOOKMARK_SVG;

      const label = document.createElement('span');
      label.className = 'mvx-chip-label';
      label.textContent = '未整理';

      chip.append(icon, label);
      row.appendChild(chip);
    } else {
      const visibleFolders = info.folders.slice(0, MAX_VISIBLE_FOLDERS);
      const visibleTags = info.tags.slice(0, MAX_VISIBLE_TAGS);
      const hiddenCount =
        info.folders.length -
        visibleFolders.length +
        (info.tags.length - visibleTags.length);

      for (const folder of visibleFolders) {
        const tokens = computeChipColors(
          folder.color,
          this.currentTheme,
          'folder',
        );
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'mvx-chip mvx-chip-folder';
        chip.style.setProperty('--chip-bg', tokens.bg);
        chip.style.setProperty('--chip-hover-bg', tokens.hoverBg);
        chip.style.setProperty('--chip-border', tokens.border);
        chip.style.setProperty('--chip-text', tokens.text);
        chip.style.setProperty('--chip-icon', tokens.icon);
        chip.title = `フォルダ: ${folder.name}（クリックして編集）`;
        chip.addEventListener('click', openOrganizer);

        const icon = document.createElement('span');
        icon.className = 'mvx-chip-icon';
        icon.innerHTML = FOLDER_SVG;

        const label = document.createElement('span');
        label.className = 'mvx-chip-label';
        label.textContent = folder.name;

        chip.append(icon, label);
        row.appendChild(chip);
      }

      for (const tag of visibleTags) {
        const tokens = computeChipColors(tag.color, this.currentTheme, 'tag');
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'mvx-chip mvx-chip-tag';
        chip.style.setProperty('--chip-bg', tokens.bg);
        chip.style.setProperty('--chip-hover-bg', tokens.hoverBg);
        chip.style.setProperty('--chip-border', tokens.border);
        chip.style.setProperty('--chip-text', tokens.text);
        chip.style.setProperty('--chip-icon', tokens.icon);
        chip.title = `タグ: #${tag.name}（クリックして編集）`;
        chip.addEventListener('click', openOrganizer);

        const hash = document.createElement('span');
        hash.className = 'mvx-chip-hash';
        hash.textContent = '#';

        const label = document.createElement('span');
        label.className = 'mvx-chip-label';
        label.textContent = tag.name;

        chip.append(hash, label);
        row.appendChild(chip);
      }

      if (hiddenCount > 0) {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'mvx-chip mvx-chip-more';
        const allNames = [
          ...info.folders.map((f) => `📁 ${f.name}`),
          ...info.tags.map((t) => `#${t.name}`),
        ].join(' / ');
        more.title = `${allNames}（クリックして編集）`;
        more.textContent = `+${hiddenCount}`;
        more.addEventListener('click', openOrganizer);
        row.appendChild(more);
      }

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'mvx-edit-btn';
      editBtn.title = 'フォルダ・タグを編集';
      editBtn.setAttribute('aria-label', 'MarkVault X でフォルダ・タグを編集');
      editBtn.innerHTML = PLUS_SVG;
      editBtn.addEventListener('click', openOrganizer);
      row.appendChild(editBtn);
    }

    shadow.replaceChildren(style, row);
  }
}
