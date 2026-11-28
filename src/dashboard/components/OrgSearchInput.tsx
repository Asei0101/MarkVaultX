import { memo, startTransition, useEffect, useRef } from 'react';
import { Search, X } from 'lucide-react';

interface OrgSearchInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  inputClassName?: string;
}

/**
 * フォルダ・タグ検索／新規作成用の IME 安全な入力欄。
 * - 非制御（ref ベース）で DOM の input.value を保持し、外部から value が明示的に変更された
 *   （例: 作成後のリセット）場合のみ DOM 値を書き換えることで IME 変換中断を防止
 * - クリアボタンを常時マウント（クラス直接切替）して 1 文字目入力時の再レンダリングと兄弟 DOM 変化をゼロにする
 * - 親への候補絞り込み通知を startTransition でノンブロッキング化
 * - IME 変換中のキー入力がグローバルショートカットへ漏れるのを遮断し、変換確定 Enter の誤送信を防止
 */
export const OrgSearchInput = memo(function OrgSearchInput({
  value,
  onChange,
  placeholder,
  inputClassName,
}: OrgSearchInputProps) {
  const composingRef = useRef(false);
  const prevValueRef = useRef(value);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const clearBtnRef = useRef<HTMLButtonElement | null>(null);

  const syncClearButton = (hasText: boolean) => {
    const btn = clearBtnRef.current;
    if (!btn) return;
    if (hasText) {
      btn.classList.remove('pointer-events-none', 'opacity-0');
      btn.classList.add('opacity-100');
      btn.tabIndex = 0;
      btn.setAttribute('aria-hidden', 'false');
    } else {
      btn.classList.remove('opacity-100');
      btn.classList.add('pointer-events-none', 'opacity-0');
      btn.tabIndex = -1;
      btn.setAttribute('aria-hidden', 'true');
    }
  };

  useEffect(() => {
    if (prevValueRef.current === value) return;
    prevValueRef.current = value;
    const el = inputRef.current;
    if (!el) return;
    if (value === '') {
      composingRef.current = false;
      if (el.value !== '') {
        el.value = '';
      }
      syncClearButton(false);
    } else if (!composingRef.current && el.value !== value) {
      el.value = value;
      syncClearButton(true);
    }
  }, [value]);

  const handleClear = () => {
    composingRef.current = false;
    prevValueRef.current = '';
    if (inputRef.current) {
      inputRef.current.value = '';
      inputRef.current.focus();
    }
    syncClearButton(false);
    onChange('');
  };

  const initialHasText = Boolean(value);

  return (
    <div className="relative min-w-0 flex-1">
      <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#8E8E98]" />
      <input
        ref={inputRef}
        type="text"
        defaultValue={value}
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        onFocus={() => {
          composingRef.current = false;
        }}
        onBlur={() => {
          composingRef.current = false;
        }}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={(e) => {
          composingRef.current = false;
          const next = e.currentTarget.value;
          prevValueRef.current = next;
          syncClearButton(Boolean(next));
          onChange(next);
        }}
        onChange={(e) => {
          const next = e.target.value;
          prevValueRef.current = next;
          syncClearButton(Boolean(next));
          startTransition(() => {
            onChange(next);
          });
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (
            e.nativeEvent.isComposing ||
            e.keyCode === 229 ||
            composingRef.current
          ) {
            if (e.key === 'Enter') {
              e.preventDefault();
            }
          }
        }}
        placeholder={placeholder}
        className={
          inputClassName ??
          'w-full rounded-lg border border-[#26262C] bg-[#0A0A0C] py-1.5 pr-7 pl-8 text-xs text-[#F4F4F6] placeholder-[#8E8E98] outline-none transition focus:border-[#3B82F6]'
        }
      />
      <button
        ref={clearBtnRef}
        type="button"
        tabIndex={initialHasText ? 0 : -1}
        onMouseDown={(e) => e.preventDefault()}
        onClick={handleClear}
        aria-label="検索をクリア"
        aria-hidden={!initialHasText}
        className={`absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-[#8E8E98] transition hover:text-[#F4F4F6] ${
          initialHasText ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  );
});
