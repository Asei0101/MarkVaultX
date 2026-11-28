import { BookOpen, Bookmark, RefreshCw } from 'lucide-react';

interface EmptyStateProps {
  hasAnyBookmarks: boolean;
  onSyncFromX: () => void;
  onResetFilters: () => void;
  onOpenTutorial?: () => void;
}

export function EmptyState({
  hasAnyBookmarks,
  onSyncFromX,
  onResetFilters,
  onOpenTutorial,
}: EmptyStateProps) {
  if (hasAnyBookmarks) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-[#26262C] bg-[#141418] px-6 py-16 text-center">
        <Bookmark className="mb-3 h-10 w-10 text-[#8E8E98]" />
        <h3 className="text-base font-semibold text-[#F4F4F6]">
          条件に一致するブックマークがありません
        </h3>
        <p className="mt-1.5 max-w-md text-xs text-[#8E8E98]">
          検索キーワードやメディアフィルタ、アカウント切替の条件を変更してみてください。
        </p>
        <button
          type="button"
          onClick={onResetFilters}
          className="mt-5 rounded-lg border border-[#26262C] bg-[#0A0A0C] px-4 py-2 text-xs font-semibold text-[#F4F4F6] transition hover:border-[#3B82F6]/60 hover:bg-[#1A1A20]"
        >
          フィルタをリセット
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-[#26262C] bg-[#141418] px-6 py-20 text-center">
      <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-[#3B82F6]/30 bg-[#3B82F6]/15 text-[#3B82F6]">
        <Bookmark className="h-7 w-7" />
      </div>
      <h2 className="text-lg font-bold text-[#F4F4F6]">
        まだブックマークが取り込まれていません
      </h2>
      <p className="mt-2 max-w-lg text-sm leading-relaxed text-[#8E8E98]">
        X のブックマークページを開いてスクロールすると、ログイン中のアカウントごとに自動傍受してローカル DB（IndexedDB）へ保存されます。
      </p>

      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        <button
          type="button"
          onClick={onSyncFromX}
          className="inline-flex items-center gap-2 rounded-xl bg-[#3B82F6] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#2563EB]"
        >
          <RefreshCw className="h-4 w-4" />
          X のブックマークを開く
        </button>
        {onOpenTutorial && (
          <button
            type="button"
            onClick={onOpenTutorial}
            className="inline-flex items-center gap-2 rounded-xl border border-[#26262C] bg-[#0A0A0C] px-4 py-2.5 text-sm font-medium text-[#F4F4F6] transition hover:border-[#3B82F6]/60 hover:bg-[#1A1A20]"
          >
            <BookOpen className="h-4 w-4 text-[#3B82F6]" />
            使い方ガイドを見る
          </button>
        )}
      </div>
    </div>
  );
}
