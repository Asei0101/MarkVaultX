import { useEffect, useRef } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock';
import { isTopmostExternalModal } from '../utils/modalStack';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  checkboxLabel?: string;
  checkboxChecked?: boolean;
  onCheckboxChange?: (checked: boolean) => void;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = '削除する',
  cancelLabel = 'キャンセル',
  danger = true,
  checkboxLabel,
  checkboxChecked = false,
  onCheckboxChange,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  useBodyScrollLock(open);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape' && isTopmostExternalModal(dialogRef.current)) {
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onCancel]);

  if (!open) return null;

  const handleSafeCancel = () => {
    (document.activeElement as HTMLElement | null)?.blur();
    onCancel();
  };

  return (
    <div
      onClick={handleSafeCancel}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-4"
    >
      <div
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        className="w-full max-w-md rounded-2xl border border-[#26262C] bg-[#141418] p-5 text-[#F4F4F6] shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                danger
                  ? 'bg-red-500/15 text-red-400'
                  : 'bg-[#3B82F6]/15 text-[#3B82F6]'
              }`}
            >
              <AlertTriangle className="h-4 w-4" />
            </div>
            <h3 className="text-sm font-bold">{title}</h3>
          </div>
          <button
            type="button"
            onClick={handleSafeCancel}
            aria-label="閉じる"
            className="rounded-lg p-1 text-[#8E8E98] hover:bg-[#26262C] hover:text-[#F4F4F6]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-3 text-xs leading-relaxed whitespace-pre-wrap text-[#8E8E98]">
          {description}
        </p>

        {checkboxLabel && onCheckboxChange && (
          <label className="mt-4 flex cursor-pointer items-center gap-2 rounded-xl border border-[#26262C] bg-[#0A0A0C]/70 px-3 py-2.5 text-xs text-[#F4F4F6]">
            <input
              type="checkbox"
              checked={checkboxChecked}
              onChange={(e) => onCheckboxChange(e.target.checked)}
              className="rounded border-[#26262C] bg-[#141418] text-[#3B82F6]"
            />
            <span>{checkboxLabel}</span>
          </label>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-[#26262C] bg-[#0A0A0C] px-4 py-2 text-xs font-medium text-[#8E8E98] transition hover:text-[#F4F4F6]"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`rounded-lg px-4 py-2 text-xs font-semibold text-white transition ${
              danger
                ? 'bg-red-600 hover:bg-red-500'
                : 'bg-[#3B82F6] hover:bg-[#2563EB]'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
