import type { MergedBookmarkItem, TweetEntity } from '../../types';

export interface SearchMatchContext {
  folderNameById: Map<string, string>;
  tagNameById: Map<string, string>;
}

export type HasSearchKind =
  | 'media'
  | 'photo'
  | 'video'
  | 'gif'
  | 'vault'
  | 'note'
  | 'quote'
  | 'link'
  | 'thread';

export type IsSearchKind =
  | 'quote'
  | 'reviewed'
  | 'unreviewed'
  | 'vault'
  | 'archived'
  | 'hidden';

export type SearchToken =
  | { type: 'text'; value: string; negated: boolean }
  | { type: 'author'; value: string; negated: boolean }
  | { type: 'tag'; value: string; strictTagOnly: boolean; negated: boolean }
  | { type: 'folder'; value: string; negated: boolean }
  | { type: 'has'; kind: HasSearchKind; negated: boolean }
  | { type: 'is'; kind: IsSearchKind; negated: boolean }
  | { type: 'sent'; target: string; negated: boolean }
  | { type: 'date'; op: 'before' | 'after'; timestamp: number; negated: boolean };

export type SearchExpr =
  | { type: 'token'; token: SearchToken }
  | { type: 'not'; expr: SearchExpr }
  | { type: 'and'; items: SearchExpr[] }
  | { type: 'or'; items: SearchExpr[] };

const URL_REGEX = /https?:\/\/\S+/i;

/**
 * ツイート本文に HTTP/HTTPS リンクが含まれるか判定する。
 */
export function hasTweetLink(tweet: TweetEntity): boolean {
  return URL_REGEX.test(tweet.text);
}

/**
 * クエリ文字列を空白・括弧区切りでトークン化する（`"..."` および `op:"..."` を1トークンとして保持）。
 */
export function tokenizeSearchQuery(rawQuery: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < rawQuery.length; i += 1) {
    const ch = rawQuery[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
      continue;
    }
    if (!inQuotes) {
      if (ch === '(') {
        if (current === '-') {
          tokens.push('-(');
          current = '';
          continue;
        }
        if (current.length > 0) {
          tokens.push(current);
          current = '';
        }
        tokens.push('(');
        continue;
      }
      if (ch === ')') {
        if (current.length > 0) {
          tokens.push(current);
          current = '';
        }
        tokens.push(')');
        continue;
      }
      if (/\s/.test(ch)) {
        if (current.length > 0) {
          tokens.push(current);
          current = '';
        }
        continue;
      }
    }
    current += ch;
  }

  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function unquote(value: string): string {
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    return value.slice(1, -1);
  }
  if (value.startsWith('"')) {
    return value.slice(1);
  }
  return value;
}

function parseDateBound(
  rawDate: string,
  bound: 'before' | 'after',
): number | null {
  const match = rawDate.trim().match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }

  return bound === 'after'
    ? Date.UTC(year, month - 1, day, 0, 0, 0, 0)
    : Date.UTC(year, month - 1, day, 23, 59, 59, 999);
}

function parseSingleToken(rawToken: string): SearchToken | null {
  if (!rawToken) return null;

  let negated = false;
  let body = rawToken;
  if (body.startsWith('-') && body.length > 1) {
    negated = true;
    body = body.slice(1);
  }

  // フレーズ検索: "..."
  if (body.startsWith('"')) {
    const phrase = unquote(body).trim().toLowerCase();
    return phrase ? { type: 'text', value: phrase, negated } : null;
  }

  // @username
  if (body.startsWith('@') && body.length > 1) {
    const handle = body.slice(1).toLowerCase();
    return handle ? { type: 'author', value: handle, negated } : null;
  }

  // #tag
  if (body.startsWith('#') && body.length > 1) {
    const tagName = body.slice(1).toLowerCase();
    return tagName
      ? { type: 'tag', value: tagName, strictTagOnly: false, negated }
      : null;
  }

  const colonIdx = body.indexOf(':');
  if (colonIdx > 0) {
    const op = body.slice(0, colonIdx).toLowerCase();
    const rawVal = unquote(body.slice(colonIdx + 1)).trim();
    const lowerVal = rawVal.toLowerCase();

    if (lowerVal) {
      if (op === 'from') {
        const handle = lowerVal.replace(/^@+/, '');
        if (handle) {
          return { type: 'author', value: handle, negated };
        }
      }

      if (op === 'tag') {
        const tagName = lowerVal.replace(/^#+/, '');
        if (tagName) {
          return { type: 'tag', value: tagName, strictTagOnly: true, negated };
        }
      }

      if (op === 'folder') {
        return { type: 'folder', value: lowerVal, negated };
      }

      if (op === 'has') {
        const normalizedHas: Record<string, HasSearchKind> = {
          media: 'media',
          photo: 'photo',
          image: 'photo',
          video: 'video',
          gif: 'gif',
          vault: 'vault',
          note: 'note',
          quote: 'quote',
          link: 'link',
          thread: 'thread',
        };
        const kind = normalizedHas[lowerVal];
        if (kind) {
          return { type: 'has', kind, negated };
        }
      }

      if (op === 'is') {
        const normalizedIs: Record<string, IsSearchKind> = {
          quote: 'quote',
          reviewed: 'reviewed',
          unreviewed: 'unreviewed',
          vault: 'vault',
          archived: 'archived',
          hidden: 'hidden',
        };
        const kind = normalizedIs[lowerVal];
        if (kind) {
          return { type: 'is', kind, negated };
        }
      }

      if (op === 'sent') {
        return { type: 'sent', target: lowerVal, negated };
      }

      if (op === 'before' || op === 'after') {
        const ts = parseDateBound(rawVal, op);
        if (ts !== null) {
          return { type: 'date', op, timestamp: ts, negated };
        }
      }
    }
  }

  const textVal = body.toLowerCase();
  return textVal ? { type: 'text', value: textVal, negated } : null;
}

/**
 * 検索クエリ文字列を論理式 AST にパースする（`OR` / `AND` / 暗黙の空白 AND / `(...)` / `-(...)` 対応）。
 */
export function parseSearchQuery(rawQuery: string): SearchExpr | null {
  const trimmed = rawQuery.trim();
  if (!trimmed) return null;

  const tokens = tokenizeSearchQuery(trimmed);
  if (tokens.length === 0) return null;

  let pos = 0;

  const parseOr = (): SearchExpr | null => {
    const first = parseAnd();
    const items: SearchExpr[] = first ? [first] : [];

    while (pos < tokens.length && tokens[pos] === 'OR') {
      pos += 1;
      const next = parseAnd();
      if (next) items.push(next);
    }

    if (items.length === 0) return null;
    return items.length === 1 ? items[0] : { type: 'or', items };
  };

  const parseAnd = (): SearchExpr | null => {
    const items: SearchExpr[] = [];

    while (pos < tokens.length) {
      const tok = tokens[pos];
      if (tok === ')' || tok === 'OR') break;
      if (tok === 'AND') {
        pos += 1;
        continue;
      }
      const primary = parsePrimary();
      if (primary) items.push(primary);
    }

    if (items.length === 0) return null;
    return items.length === 1 ? items[0] : { type: 'and', items };
  };

  const parsePrimary = (): SearchExpr | null => {
    if (pos >= tokens.length) return null;
    const tok = tokens[pos];

    if (tok === '(' || tok === '-(') {
      const isNegated = tok === '-(';
      pos += 1;
      const inner = parseOr();
      if (pos < tokens.length && tokens[pos] === ')') {
        pos += 1;
      }
      if (!inner) return null;
      return isNegated ? { type: 'not', expr: inner } : inner;
    }

    pos += 1;
    const parsedToken = parseSingleToken(tok);
    return parsedToken ? { type: 'token', token: parsedToken } : null;
  };

  return parseOr();
}

function buildSearchHaystack(item: MergedBookmarkItem): string {
  const { tweet, bookmarks } = item;
  const parts = [
    tweet.text,
    tweet.author.name,
    tweet.author.handle,
    `@${tweet.author.handle}`,
    tweet.quotedPost?.text ?? '',
    tweet.quotedPost?.authorName ?? '',
    tweet.quotedPost?.authorHandle ?? '',
    ...bookmarks.map((b) => b.note),
  ];
  return parts.join('\n').toLowerCase();
}

function matchSingleToken(
  item: MergedBookmarkItem,
  token: SearchToken,
  context: SearchMatchContext,
  haystackRef: { value: string | null },
): boolean {
  const { tweet, bookmarks } = item;

  switch (token.type) {
    case 'text': {
      if (haystackRef.value === null) {
        haystackRef.value = buildSearchHaystack(item);
      }
      return haystackRef.value.includes(token.value);
    }

    case 'author': {
      return tweet.author.handle.toLowerCase().includes(token.value);
    }

    case 'tag': {
      const hasTag = bookmarks.some((b) =>
        b.tagIds.some(
          (tid) => context.tagNameById.get(tid)?.toLowerCase() === token.value,
        ),
      );
      if (hasTag) return true;
      if (!token.strictTagOnly) {
        return tweet.text.toLowerCase().includes(`#${token.value}`);
      }
      return false;
    }

    case 'folder': {
      return bookmarks.some((b) =>
        b.folderIds.some(
          (fid) =>
            context.folderNameById.get(fid)?.toLowerCase() === token.value,
        ),
      );
    }

    case 'has': {
      switch (token.kind) {
        case 'media':
          return tweet.hasMedia || tweet.media.length > 0;
        case 'photo':
          return tweet.media.some((m) => m.type === 'photo');
        case 'video':
          return tweet.media.some(
            (m) => m.type === 'video' || m.type === 'animated_gif',
          );
        case 'gif':
          return tweet.media.some((m) => m.type === 'animated_gif');
        case 'vault':
          return item.vaultMediaCount > 0;
        case 'note':
          return bookmarks.some((b) => b.note.trim().length > 0);
        case 'quote':
          return Boolean(tweet.quotedPost);
        case 'link':
          return hasTweetLink(tweet);
        case 'thread':
          return tweet.hasThread;
      }
    }

    case 'is': {
      switch (token.kind) {
        case 'quote':
          return Boolean(tweet.quotedPost);
        case 'reviewed':
          return bookmarks.every((b) => b.isReviewed);
        case 'unreviewed':
          return bookmarks.some((b) => !b.isReviewed);
        case 'vault':
          return item.vaultMediaCount > 0;
        case 'archived':
          return bookmarks.some((b) => b.status === 'archived');
        case 'hidden':
          return bookmarks.some((b) => b.status === 'hidden');
      }
    }

    case 'sent': {
      if (token.target === 'comiket') {
        return bookmarks.some((b) => Boolean(b.externalExports?.comiket));
      }
      return bookmarks.some(
        (b) => b.externalExports?.comiket?.event.toLowerCase() === token.target,
      );
    }

    case 'date': {
      return token.op === 'after'
        ? tweet.createdAt >= token.timestamp
        : tweet.createdAt <= token.timestamp;
    }
  }
}

function evaluateSearchExpr(
  item: MergedBookmarkItem,
  expr: SearchExpr,
  context: SearchMatchContext,
  haystackRef: { value: string | null },
): boolean {
  switch (expr.type) {
    case 'token': {
      const matched = matchSingleToken(item, expr.token, context, haystackRef);
      return expr.token.negated ? !matched : matched;
    }
    case 'not':
      return !evaluateSearchExpr(item, expr.expr, context, haystackRef);
    case 'and':
      return expr.items.every((sub) =>
        evaluateSearchExpr(item, sub, context, haystackRef),
      );
    case 'or':
      return expr.items.some((sub) =>
        evaluateSearchExpr(item, sub, context, haystackRef),
      );
  }
}

/**
 * パース済みクエリに対してアイテムが一致するか評価する。
 */
export function matchesParsedQuery(
  item: MergedBookmarkItem,
  expr: SearchExpr | null,
  context: SearchMatchContext,
): boolean {
  if (!expr) return true;
  const haystackRef: { value: string | null } = { value: null };
  return evaluateSearchExpr(item, expr, context, haystackRef);
}
