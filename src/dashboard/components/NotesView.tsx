import {
  memo,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  Check,
  ExternalLink,
  Folder as FolderIcon,
  Link2,
  Pencil,
  Play,
  RotateCcw,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import { updateBookmarkNote } from '../../db/dexie';
import { useThumbnailUrl } from '../hooks/useThumbnailUrl';
import {
  extractNoteEntries,
  splitTrailingUrlPunctuation,
  URL_MATCH_RE,
  type NoteEntry,
  type NoteSortBy,
} from '../utils/authorsNotesSelectors';
import { OrgSearchInput } from './OrgSearchInput';
import { Tooltip } from './Tooltip';
import type {
  Account,
  AccountBookmark,
  Folder,
  MergedBookmarkItem,
  Tag,
} from '../../types';

interface NotesViewProps {
  items: MergedBookmarkItem[];
  hasAnyScopedBookmarks: boolean;
  totalScopedNoteCount: number;
  showAccountBadge: boolean;
  accountMap: Map<string, Account>;
  folderMap: Map<string, Folder>;
  tagMap: Map<string, Tag>;
  onSelectTweet: (tweetId: string) => void;
  onSelectMedia: (tweetId: string, mediaIndex: number) => void;
  onRecordUndo: (label: string, snapshots: AccountBookmark[]) => void;
  onNotify: (message: string) => void;
  onResetFilters: () => void;
  onBackToBookmarks: () => void;
}

const INITIAL_NOTE_COUNT = 40;
const NOTE_BATCH_SIZE = 40;

const NOTE_SORT_OPTIONS: Array<{ value: NoteSortBy; label: string }> = [
  { value: 'updated_desc', label: '更新が新しい順' },
  { value: 'bookmarked_desc', label: 'ブックマーク順' },
  { value: 'created_desc', label: '投稿日順' },
  { value: 'note_length_desc', label: '文字数が多い順' },
];

const NOTE_DATE_FORMATTER = new Intl.DateTimeFormat('ja-JP', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

function renderLineWithLinks(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  URL_MATCH_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = URL_MATCH_RE.exec(text)) !== null) {
    const raw = match[0];
    const start = match.index;
    if (start > lastIndex) {
      nodes.push(text.slice(lastIndex, start));
    }
    const { url: cleaned, trailing } = splitTrailingUrlPunctuation(raw);
    if (cleaned) {
      nodes.push(
        <a
          key={`${keyPrefix}-${start}`}
          href={cleaned}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="break-all text-[#93C5FD] underline decoration-[#3B82F6]/40 underline-offset-2 hover:text-white hover:decoration-[#3B82F6]"
        >
          {cleaned}
        </a>,
      );
    }
    if (trailing) {
      nodes.push(trailing);
    }
    lastIndex = start + raw.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function renderSafeNoteBody(note: string): ReactNode[] {
  const lines = note.split(/\r?\n/);
  return lines.map((line, idx) => {
    const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      return (
        <div
          key={`line-${idx}`}
          className="font-semibold text-[#F4F4F6]"
        >
          {renderLineWithLinks(headingMatch[2], `h-${idx}`)}
        </div>
      );
    }

    const bulletMatch = line.match(/^[-•*]\s+(.+)$/);
    if (bulletMatch) {
      return (
        <div key={`line-${idx}`} className="flex items-start gap-1.5 pl-1">
          <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#3B82F6]" />
          <span className="min-w-0 flex-1 break-words">
            {renderLineWithLinks(bulletMatch[1], `b-${idx}`)}
          </span>
        </div>
      );
    }

    if (line.trim() === '') {
      return <div key={`line-${idx}`} className="h-2" />;
    }

    return (
      <div key={`line-${idx}`} className="break-words">
        {renderLineWithLinks(line, `p-${idx}`)}
      </div>
    );
  });
}

const NotePostThumb = memo(function NotePostThumb({
  item,
  onClick,
}: {
  item: MergedBookmarkItem;
  onClick: (e: React.MouseEvent) => void;
}) {
  const primaryMedia = item.tweet.media[0];
  const quotedMedia = item.tweet.quotedPost?.media?.[0];
  const targetMedia = primaryMedia ?? quotedMedia;
  const thumbOwnerId =
    !primaryMedia && item.tweet.quotedPost
      ? item.tweet.quotedPost.id
      : item.tweet.id;

  const { src } = useThumbnailUrl(
    thumbOwnerId,
    targetMedia?.index ?? 0,
    targetMedia?.thumbnailUrl || targetMedia?.url || '',
  );

  if (!targetMedia) return null;

  const isVideo =
    targetMedia.type === 'video' || targetMedia.type === 'animated_gif';

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="メディアを拡大表示"
      className="relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-[#26262C] bg-[#0A0A0C] transition hover:border-[#3B82F6]/70"
    >
      <img
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        className="h-full w-full object-cover"
      />
      {isVideo && (
        <span className="absolute right-1 bottom-1 flex h-4 w-4 items-center justify-center rounded-full bg-black/75 text-white">
          <Play className="h-2.5 w-2.5 fill-current" />
        </span>
      )}
    </button>
  );
});

const NoteAvatar = memo(function NoteAvatar({
  avatarUrl,
  name,
  handle,
}: {
  avatarUrl: string;
  name: string;
  handle: string;
}) {
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [avatarUrl]);

  const initial = (name || handle || '?').trim().slice(0, 1).toUpperCase();

  if (!avatarUrl || imgError) {
    return (
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#26262C] bg-[#1A1A20] text-xs font-bold text-[#93C5FD]">
        {initial}
      </div>
    );
  }

  return (
    <img
      src={avatarUrl}
      alt={name || handle}
      loading="lazy"
      decoding="async"
      onError={() => setImgError(true)}
      className="h-8 w-8 shrink-0 rounded-full border border-[#26262C] bg-[#0A0A0C] object-cover"
    />
  );
});

const NoteCard = memo(function NoteCard({
  entry,
  showAccountBadge,
  accountMap,
  folderMap,
  tagMap,
  isEditing,
  editDraft,
  isSaving,
  onStartEdit,
  onChangeDraft,
  onSaveEdit,
  onCancelEdit,
  onClearNote,
  onSelectTweet,
  onSelectMedia,
}: {
  entry: NoteEntry;
  showAccountBadge: boolean;
  accountMap: Map<string, Account>;
  folderMap: Map<string, Folder>;
  tagMap: Map<string, Tag>;
  isEditing: boolean;
  editDraft: string;
  isSaving: boolean;
  onStartEdit: (entry: NoteEntry) => void;
  onChangeDraft: (val: string) => void;
  onSaveEdit: (entry: NoteEntry, nextNote: string) => void;
  onCancelEdit: () => void;
  onClearNote: (entry: NoteEntry) => void;
  onSelectTweet: (tweetId: string) => void;
  onSelectMedia: (tweetId: string, mediaIndex: number) => void;
}) {
  const { item, bookmark } = entry;
  const tweet = item.tweet;
  const account = accountMap.get(bookmark.accountId);
  const folders = bookmark.folderIds
    .map((id) => folderMap.get(id))
    .filter((f): f is Folder => Boolean(f));
  const tags = bookmark.tagIds
    .map((id) => tagMap.get(id))
    .filter((t): t is Tag => Boolean(t));
  const editTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!isEditing) return;
    const frame = window.requestAnimationFrame(() => {
      editTextareaRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isEditing]);

  return (
    <article className="flex flex-col justify-between gap-3 rounded-2xl border border-[#26262C] bg-[#141418] p-4 transition hover:border-[#3B82F6]/40">
      <div className="space-y-3">
        {/* 上段: 投稿者・アカウント・操作 */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <NoteAvatar
              avatarUrl={tweet.author.avatarUrl}
              name={tweet.author.name}
              handle={tweet.author.handle}
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-xs font-semibold text-[#F4F4F6]">
                  {tweet.author.name || `@${tweet.author.handle}`}
                </span>
                {tweet.author.handle && (
                  <span className="truncate text-[11px] text-[#8E8E98]">
                    @{tweet.author.handle}
                  </span>
                )}
                {showAccountBadge && (
                  <span className="rounded-md border border-[#26262C] bg-[#0A0A0C] px-1.5 py-0.5 text-[10px] text-[#93C5FD]">
                    @{account?.handle || bookmark.accountId}
                  </span>
                )}
              </div>
              <div className="text-[11px] text-[#8E8E98]">
                メモ更新: {NOTE_DATE_FORMATTER.format(entry.updatedAt)}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {!isEditing && (
              <>
                <Tooltip label="メモを編集" position="bottom">
                  <button
                    type="button"
                    onClick={() => onStartEdit(entry)}
                    aria-label="メモを編集"
                    className="rounded-lg border border-[#26262C] bg-[#0A0A0C] p-1.5 text-[#8E8E98] transition hover:border-[#3B82F6]/60 hover:text-[#F4F4F6]"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                </Tooltip>
                <Tooltip label="メモをクリア" position="bottom">
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={() => onClearNote(entry)}
                    aria-label="メモをクリア"
                    className="rounded-lg border border-[#26262C] bg-[#0A0A0C] p-1.5 text-[#8E8E98] transition hover:border-red-500/50 hover:text-red-400 disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </Tooltip>
              </>
            )}
            <button
              type="button"
              onClick={() => onSelectTweet(tweet.id)}
              className="rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1 text-[11px] font-medium text-[#F4F4F6] transition hover:border-[#3B82F6]/60 hover:text-[#93C5FD]"
            >
              詳細を開く
            </button>
          </div>
        </div>

        {/* 中段: メモ本体 or インライン編集 */}
        {isEditing ? (
          <div className="space-y-2 rounded-xl border border-[#3B82F6]/60 bg-[#0A0A0C] p-3">
            <textarea
              ref={editTextareaRef}
              value={editDraft}
              onChange={(e) => onChangeDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  editTextareaRef.current?.blur();
                  onSaveEdit(entry, editDraft);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  editTextareaRef.current?.blur();
                  onCancelEdit();
                }
              }}
              rows={4}
              placeholder="メモを入力（Ctrl+Enter で保存 / Esc でキャンセル）..."
              className="w-full resize-y bg-transparent text-xs leading-relaxed text-[#F4F4F6] placeholder-[#8E8E98] outline-none"
            />
            <div className="flex items-center justify-between gap-2 border-t border-[#26262C] pt-2">
              <span className="text-[10px] text-[#8E8E98]">
                Ctrl+Enter で保存 / Esc でキャンセル
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={onCancelEdit}
                  disabled={isSaving}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#26262C] bg-[#141418] px-2.5 py-1 text-[11px] text-[#8E8E98] transition hover:text-[#F4F4F6]"
                >
                  <X className="h-3 w-3" />
                  キャンセル
                </button>
                <button
                  type="button"
                  onClick={() => onSaveEdit(entry, editDraft)}
                  disabled={isSaving}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#3B82F6] px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-[#2563EB] disabled:opacity-50"
                >
                  <Check className="h-3 w-3" />
                  保存
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-2 rounded-xl border border-[#26262C]/80 bg-[#0A0A0C]/70 p-3 text-xs leading-relaxed text-[#F4F4F6]">
            <div className="space-y-1">{renderSafeNoteBody(entry.note)}</div>

            {entry.links.length > 0 && (
              <div className="flex flex-wrap gap-1.5 border-t border-[#26262C]/70 pt-2">
                {entry.links.map((url) => (
                  <a
                    key={url}
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex max-w-full items-center gap-1 rounded-md border border-[#3B82F6]/35 bg-[#3B82F6]/10 px-2 py-0.5 text-[11px] text-[#93C5FD] transition hover:bg-[#3B82F6]/20"
                  >
                    <Link2 className="h-3 w-3 shrink-0" />
                    <span className="max-w-[260px] truncate">{url}</span>
                    <ExternalLink className="h-2.5 w-2.5 shrink-0 opacity-75" />
                  </a>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 下段: 元ポストプレビュー */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => onSelectTweet(tweet.id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelectTweet(tweet.id);
          }
        }}
        className="flex cursor-pointer items-start gap-3 rounded-xl border border-[#26262C]/80 bg-[#0A0A0C]/40 p-2.5 text-left transition hover:border-[#3B82F6]/50 hover:bg-[#1A1A20]"
      >
        <NotePostThumb
          item={item}
          onClick={(e) => {
            e.stopPropagation();
            onSelectMedia(tweet.id, 0);
          }}
        />
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="line-clamp-3 text-xs leading-relaxed text-[#8E8E98]">
            {tweet.text || '（本文なし）'}
          </p>
          {(folders.length > 0 || tags.length > 0) && (
            <div className="flex flex-wrap gap-1">
              {folders.slice(0, 3).map((folder) => (
                <span
                  key={folder.id}
                  className="inline-flex max-w-[120px] items-center gap-1 rounded border border-[#26262C] bg-[#141418] px-1.5 py-0.5 text-[10px] text-[#F4F4F6]"
                >
                  <FolderIcon
                    className="h-2.5 w-2.5 shrink-0"
                    style={{ color: folder.color }}
                  />
                  <span className="truncate">{folder.name}</span>
                </span>
              ))}
              {tags.slice(0, 4).map((tag) => (
                <span
                  key={tag.id}
                  className="inline-flex max-w-[120px] items-center gap-1 rounded border border-[#26262C] bg-[#141418] px-1.5 py-0.5 text-[10px] text-[#8E8E98]"
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: tag.color }}
                  />
                  <span className="truncate">#{tag.name}</span>
                </span>
              ))}
            </div>
          )}
        </div>

        <Tooltip label="Xで元ポストを開く" position="bottom">
          <a
            href={tweet.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            aria-label="Xで元ポストを開く"
            className="shrink-0 rounded-lg p-1.5 text-[#8E8E98] transition hover:bg-[#26262C] hover:text-[#F4F4F6]"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </Tooltip>
      </div>
    </article>
  );
});

export function NotesView({
  items,
  hasAnyScopedBookmarks,
  totalScopedNoteCount,
  showAccountBadge,
  accountMap,
  folderMap,
  tagMap,
  onSelectTweet,
  onSelectMedia,
  onRecordUndo,
  onNotify,
  onResetFilters,
  onBackToBookmarks,
}: NotesViewProps) {
  const [noteQuery, setNoteQuery] = useState('');
  const deferredNoteQuery = useDeferredValue(noteQuery);
  const [linksOnly, setLinksOnly] = useState(false);
  const [noteSortBy, setNoteSortBy] = useState<NoteSortBy>('updated_desc');
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(INITIAL_NOTE_COUNT);

  const entries = useMemo(
    () =>
      extractNoteEntries(items, {
        query: deferredNoteQuery,
        linksOnly,
        sortBy: noteSortBy,
      }),
    [items, deferredNoteQuery, linksOnly, noteSortBy],
  );

  useEffect(() => {
    setVisibleCount(INITIAL_NOTE_COUNT);
  }, [deferredNoteQuery, linksOnly, noteSortBy, items]);

  const visibleEntries = useMemo(
    () => entries.slice(0, visibleCount),
    [entries, visibleCount],
  );

  const handleStartEdit = (entry: NoteEntry) => {
    setEditingKey(entry.key);
    setEditDraft(entry.note);
  };

  const handleCancelEdit = () => {
    setEditingKey(null);
    setEditDraft('');
  };

  const handleSaveEdit = async (entry: NoteEntry, nextNote: string) => {
    if (savingKey) return;
    if (nextNote === entry.note) {
      setEditingKey(null);
      setEditDraft('');
      return;
    }
    const normalizedNote = nextNote.trim().length === 0 ? '' : nextNote;
    setSavingKey(entry.key);
    try {
      onRecordUndo(
        normalizedNote === '' ? 'メモを削除' : 'メモを更新',
        [entry.bookmark],
      );
      const updated = await updateBookmarkNote(
        entry.bookmark.accountId,
        entry.bookmark.tweetId,
        normalizedNote,
      );
      if (updated === 0) {
        onNotify('メモの更新に失敗しました');
        return;
      }
      setEditingKey(null);
      setEditDraft('');
      onNotify(
        normalizedNote === ''
          ? 'メモを削除しました（Ctrl+Z で元に戻せます）'
          : 'メモを更新しました',
      );
    } catch (err) {
      console.error(err);
      onNotify('メモの更新に失敗しました');
    } finally {
      setSavingKey(null);
    }
  };

  const handleClearNote = async (entry: NoteEntry) => {
    if (savingKey) return;
    setSavingKey(entry.key);
    try {
      onRecordUndo('メモを削除', [entry.bookmark]);
      const updated = await updateBookmarkNote(
        entry.bookmark.accountId,
        entry.bookmark.tweetId,
        '',
      );
      if (updated === 0) {
        onNotify('メモの削除に失敗しました');
        return;
      }
      if (editingKey === entry.key) {
        setEditingKey(null);
        setEditDraft('');
      }
      onNotify('メモを削除しました（Ctrl+Z で元に戻せます）');
    } catch (err) {
      console.error(err);
      onNotify('メモの削除に失敗しました');
    } finally {
      setSavingKey(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* ツールバー */}
      <div className="flex flex-col gap-3 rounded-2xl border border-[#26262C] bg-[#141418] p-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2 text-xs text-[#8E8E98]">
          <StickyNote className="h-4 w-4 text-[#3B82F6]" />
          <span className="font-semibold text-[#F4F4F6] tabular-nums">
            {entries.length}件
          </span>
          <span>のメモ</span>
        </div>

        <div className="flex flex-1 flex-wrap items-center justify-end gap-2 sm:max-w-2xl">
          <OrgSearchInput
            value={noteQuery}
            onChange={setNoteQuery}
            placeholder="メモ・本文・投稿者を検索..."
          />
          <button
            type="button"
            onClick={() => setLinksOnly((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              linksOnly
                ? 'border-[#3B82F6] bg-[#3B82F6]/20 text-[#93C5FD]'
                : 'border-[#26262C] bg-[#0A0A0C] text-[#8E8E98] hover:border-[#3B82F6]/50 hover:text-[#F4F4F6]'
            }`}
          >
            <Link2 className="h-3.5 w-3.5" />
            リンク付きのみ
          </button>
          <select
            aria-label="メモの並び替え"
            value={noteSortBy}
            onChange={(e) => setNoteSortBy(e.target.value as NoteSortBy)}
            className="rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2.5 py-1.5 text-xs text-[#F4F4F6] outline-none transition hover:border-[#3B82F6]/50 focus:border-[#3B82F6]"
          >
            {NOTE_SORT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {entries.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-[#26262C] bg-[#141418] px-6 py-16 text-center">
          <StickyNote className="h-9 w-9 text-[#8E8E98]" />
          <h3 className="mt-3 text-sm font-semibold text-[#F4F4F6]">
            {totalScopedNoteCount === 0
              ? 'メモが登録されたブックマークがまだありません'
              : '条件に一致するメモが見つかりません'}
          </h3>
          <p className="mt-1.5 max-w-md text-xs text-[#8E8E98]">
            {totalScopedNoteCount === 0
              ? 'カードの詳細画面（またはスワイプ画面）から個人メモを追加すると、ここに一覧表示されます。'
              : 'メモ検索キーワードやリンク絞り込み、ヘッダーのフィルタ条件を変更してみてください。'}
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {totalScopedNoteCount === 0 ? (
              <button
                type="button"
                onClick={onBackToBookmarks}
                className="rounded-lg bg-[#3B82F6] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#2563EB]"
              >
                ブックマーク一覧へ戻る
              </button>
            ) : (
              <>
                {(noteQuery || linksOnly) && (
                  <button
                    type="button"
                    onClick={() => {
                      setNoteQuery('');
                      setLinksOnly(false);
                    }}
                    className="rounded-lg border border-[#26262C] bg-[#0A0A0C] px-3.5 py-1.5 text-xs font-medium text-[#F4F4F6] transition hover:border-[#3B82F6]/60"
                  >
                    メモ検索をクリア
                  </button>
                )}
                {hasAnyScopedBookmarks && (
                  <button
                    type="button"
                    onClick={onResetFilters}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#3B82F6] px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-[#2563EB]"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    すべてのフィルタをリセット
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {visibleEntries.map((entry) => (
              <NoteCard
                key={entry.key}
                entry={entry}
                showAccountBadge={showAccountBadge}
                accountMap={accountMap}
                folderMap={folderMap}
                tagMap={tagMap}
                isEditing={editingKey === entry.key}
                editDraft={editingKey === entry.key ? editDraft : ''}
                isSaving={savingKey === entry.key}
                onStartEdit={handleStartEdit}
                onChangeDraft={setEditDraft}
                onSaveEdit={(target, nextNote) =>
                  void handleSaveEdit(target, nextNote)
                }
                onCancelEdit={handleCancelEdit}
                onClearNote={(target) => void handleClearNote(target)}
                onSelectTweet={onSelectTweet}
                onSelectMedia={onSelectMedia}
              />
            ))}
          </div>

          {visibleCount < entries.length && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                onClick={() => setVisibleCount((prev) => prev + NOTE_BATCH_SIZE)}
                className="rounded-xl border border-[#26262C] bg-[#141418] px-5 py-2 text-xs font-semibold text-[#F4F4F6] transition hover:border-[#3B82F6]/60 hover:bg-[#1A1A20]"
              >
                さらに表示（残り {entries.length - visibleEntries.length}件）
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
