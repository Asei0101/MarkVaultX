import { Folder as FolderIcon, Loader2, Lock, Sparkles } from 'lucide-react';
import {
  RECOMMENDATION_REASON_LABELS,
  type RecommendationReason,
} from '../utils/orgRecommendations';

export interface SmartRecChipItem {
  id: string;
  kind: 'folder' | 'tag';
  label: string;
  color: string;
  tier: 1 | 2 | 3;
  reason: RecommendationReason;
  detail: string;
  source: 'local' | 'ai';
  autoVaultMedia?: boolean;
  onClick: () => void;
}

interface SmartRecommendationsStripProps {
  title?: string;
  items: SmartRecChipItem[];
  aiEnabled?: boolean;
  aiLoading?: boolean;
  aiApplied?: boolean;
  onRunAiSuggest?: () => void;
  onApplyAll?: () => void;
  compact?: boolean;
}

export function SmartRecommendationsStrip({
  title = 'おすすめ',
  items,
  aiEnabled = false,
  aiLoading = false,
  aiApplied = false,
  onRunAiSuggest,
  onApplyAll,
  compact = false,
}: SmartRecommendationsStripProps) {
  if (items.length === 0 && !aiEnabled) {
    return null;
  }

  return (
    <div
      className={`rounded-xl border border-[#3B82F6]/30 bg-gradient-to-br from-[#3B82F6]/12 via-[#3B82F6]/6 to-[#10B981]/6 ${
        compact ? 'space-y-1.5 p-2' : 'space-y-2 p-2.5'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-[#93C5FD]">
          <Sparkles className="h-3 w-3 shrink-0" />
          <span>{aiApplied ? `${title}（AI反映済）` : title}</span>
        </span>
        <div className="flex items-center gap-1.5">
          {aiEnabled && onRunAiSuggest && (
            <button
              type="button"
              disabled={aiLoading}
              onClick={(e) => {
                e.stopPropagation();
                onRunAiSuggest();
              }}
              className="inline-flex items-center gap-1 rounded-md border border-purple-400/40 bg-purple-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-purple-200 transition hover:border-purple-400/75 hover:bg-purple-500/25 disabled:opacity-60"
            >
              {aiLoading ? (
                <>
                  <Loader2 className="h-2.5 w-2.5 animate-spin" />
                  <span>AI分析中</span>
                </>
              ) : (
                <span>{aiApplied ? '↻ AI再分析' : '✨ AI分析'}</span>
              )}
            </button>
          )}
          {items.length >= 2 && onApplyAll && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onApplyAll();
              }}
              title="表示中のおすすめをすべて一括適用します"
              className="rounded-md border border-[#3B82F6]/55 bg-[#3B82F6]/20 px-2 py-0.5 text-[10px] font-bold text-[#EFF6FF] transition hover:bg-[#3B82F6] hover:text-white"
            >
              まとめて適用 ({items.length})
            </button>
          )}
        </div>
      </div>

      {items.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {items.map((rec) => {
            const isAi = rec.source === 'ai';
            const reasonLabel = RECOMMENDATION_REASON_LABELS[rec.reason];
            return (
              <button
                key={`smart_rec::${rec.kind}::${rec.id}`}
                type="button"
                title={rec.detail || `おすすめ理由: ${reasonLabel}`}
                onClick={(e) => {
                  e.stopPropagation();
                  rec.onClick();
                }}
                className={`inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-medium text-[#F4F4F6] transition ${
                  isAi
                    ? 'border-purple-400/50 bg-[#141418]'
                    : 'border-[#3B82F6]/35 bg-[#141418]'
                } hover:border-[#60A5FA] hover:bg-[#3B82F6]/25`}
              >
                {rec.kind === 'folder' ? (
                  <FolderIcon
                    className="h-3 w-3 shrink-0"
                    style={{ color: rec.color }}
                  />
                ) : (
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: rec.color }}
                  />
                )}
                <span className="max-w-[145px] truncate">{rec.label}</span>
                <span
                  className={`shrink-0 text-[9px] font-semibold ${
                    isAi ? 'text-purple-300' : 'text-[#93C5FD]/85'
                  }`}
                >
                  {reasonLabel}
                </span>
                {rec.autoVaultMedia && (
                  <Lock className="h-2.5 w-2.5 shrink-0 text-[#10B981]" />
                )}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="text-[10.5px] text-[#8E8E98]">
          {aiLoading
            ? '本文から最適な候補をAI分析しています...'
            : 'ローカル一致候補なし（右のAI分析で意味分類できます）'}
        </div>
      )}
    </div>
  );
}
