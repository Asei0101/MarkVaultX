import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Pipette } from 'lucide-react';
import { PRESET_COLORS } from '../../db/organization';

interface EyeDropperResult {
  sRGBHex: string;
}

interface EyeDropperInstance {
  open: () => Promise<EyeDropperResult>;
}

type EyeDropperConstructor = new () => EyeDropperInstance;

function getEyeDropperConstructor(): EyeDropperConstructor | null {
  if (typeof window === 'undefined') return null;
  const ctor = (window as unknown as { EyeDropper?: EyeDropperConstructor })
    .EyeDropper;
  return typeof ctor === 'function' ? ctor : null;
}

const COLOR_PICKER_SWATCHES = [...PRESET_COLORS, '#6366F1', '#F97316'] as const;

interface HsvColor {
  h: number;
  s: number;
  v: number;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function hexToHsv(hex: string): HsvColor {
  const cleaned = hex.replace('#', '');
  if (!/^[0-9A-Fa-f]{6}$/.test(cleaned)) {
    return { h: 217, s: 0.76, v: 0.96 };
  }
  const r = parseInt(cleaned.slice(0, 2), 16) / 255;
  const g = parseInt(cleaned.slice(2, 4), 16) / 255;
  const b = parseInt(cleaned.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;

  let h = 0;
  if (delta !== 0) {
    if (max === r) {
      h = ((g - b) / delta + (g < b ? 6 : 0)) * 60;
    } else if (max === g) {
      h = ((b - r) / delta + 2) * 60;
    } else {
      h = ((r - g) / delta + 4) * 60;
    }
  }
  const s = max === 0 ? 0 : delta / max;
  return { h, s, v: max };
}

function hsvToHex(h: number, s: number, v: number): string {
  const hue = ((h % 360) + 360) % 360;
  const c = v * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = v - c;
  let r = 0;
  let g = 0;
  let b = 0;

  if (hue < 60) {
    r = c;
    g = x;
  } else if (hue < 120) {
    r = x;
    g = c;
  } else if (hue < 180) {
    g = c;
    b = x;
  } else if (hue < 240) {
    g = x;
    b = c;
  } else if (hue < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }

  const toHex = (channel: number) =>
    Math.round(clamp(channel + m, 0, 1) * 255)
      .toString(16)
      .padStart(2, '0');

  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

interface ColorWheelPickerProps {
  value: string;
  onChange: (hex: string) => void;
  size?: 'xs' | 'sm' | 'md';
}

export function ColorWheelPicker({
  value,
  onChange,
  size = 'md',
}: ColorWheelPickerProps) {
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [hsv, setHsv] = useState<HsvColor>(() => hexToHsv(value));
  const [hexInput, setHexInput] = useState(() => value.toUpperCase());
  const [popoverPos, setPopoverPos] = useState<{
    top: number;
    left: number;
  } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const wheelRef = useRef<HTMLDivElement>(null);
  const supportsEyeDropper = getEyeDropperConstructor() !== null;

  useEffect(() => {
    setHsv(hexToHsv(value));
    setHexInput(value.toUpperCase());
  }, [value]);

  const computePopoverPosition = useCallback(() => {
    const anchor = containerRef.current;
    if (!anchor) return null;
    const rect = anchor.getBoundingClientRect();
    const MARGIN = 8;
    const GAP = 8;
    const popoverWidth = popoverRef.current?.offsetWidth || 224;
    const popoverHeight = popoverRef.current?.offsetHeight || 360;
    const left = Math.max(
      MARGIN,
      Math.min(rect.left, window.innerWidth - popoverWidth - MARGIN),
    );
    const spaceBelow = window.innerHeight - rect.bottom - MARGIN;
    const spaceAbove = rect.top - MARGIN;
    let rawTop: number;
    if (spaceBelow >= popoverHeight + GAP) {
      rawTop = rect.bottom + GAP;
    } else if (spaceAbove >= popoverHeight + GAP) {
      rawTop = rect.top - popoverHeight - GAP;
    } else if (spaceBelow >= spaceAbove) {
      rawTop = rect.bottom + GAP;
    } else {
      rawTop = rect.top - popoverHeight - GAP;
    }
    const maxTop = Math.max(MARGIN, window.innerHeight - popoverHeight - MARGIN);
    const top = Math.max(MARGIN, Math.min(rawTop, maxTop));
    return { top, left };
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      const next = computePopoverPosition();
      if (!next) return;
      setPopoverPos((prev) =>
        prev && prev.top === next.top && prev.left === next.left ? prev : next,
      );
    };
    updatePosition();
    const handleOutside = (event: MouseEvent) => {
      if (picking) return;
      const target = event.target as Node;
      const inContainer = containerRef.current?.contains(target) ?? false;
      const inPopover = popoverRef.current?.contains(target) ?? false;
      if (!inContainer && !inPopover) {
        setOpen(false);
        setPopoverPos(null);
      }
    };
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    document.addEventListener('mousedown', handleOutside);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      document.removeEventListener('mousedown', handleOutside);
    };
  }, [open, picking, computePopoverPosition, popoverPos !== null]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape' && !picking) {
        setOpen(false);
        setPopoverPos(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, picking]);

  const updateFromPointer = (clientX: number, clientY: number) => {
    const wheel = wheelRef.current;
    if (!wheel) return;
    const rect = wheel.getBoundingClientRect();
    const radius = rect.width / 2;
    const dx = clientX - (rect.left + radius);
    const dy = clientY - (rect.top + radius);
    const dist = Math.min(Math.hypot(dx, dy), radius);
    const sat = clamp(dist / radius, 0, 1);

    let deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
    if (deg < 0) deg += 360;

    const brightness = hsv.v < 0.12 ? 0.9 : hsv.v;
    const nextHsv: HsvColor = { h: deg, s: sat, v: brightness };
    setHsv(nextHsv);
    const nextHex = hsvToHex(nextHsv.h, nextHsv.s, nextHsv.v);
    setHexInput(nextHex);
    onChange(nextHex);
  };

  const handleBrightnessChange = (nextV: number) => {
    const nextHsv: HsvColor = { ...hsv, v: nextV };
    setHsv(nextHsv);
    const nextHex = hsvToHex(nextHsv.h, nextHsv.s, nextHsv.v);
    setHexInput(nextHex);
    onChange(nextHex);
  };

  const handleHexInputChange = (raw: string) => {
    setHexInput(raw);
    const normalized = raw.startsWith('#') ? raw : `#${raw}`;
    if (/^#[0-9A-Fa-f]{6}$/.test(normalized)) {
      const upper = normalized.toUpperCase();
      setHsv(hexToHsv(upper));
      onChange(upper);
    }
  };

  const handlePickWithEyeDropper = async () => {
    const EyeDropperCtor = getEyeDropperConstructor();
    if (!EyeDropperCtor || picking) return;
    setPicking(true);
    try {
      const eyeDropper = new EyeDropperCtor();
      const result = await eyeDropper.open();
      if (result?.sRGBHex && /^#[0-9A-Fa-f]{6}$/.test(result.sRGBHex)) {
        const upper = result.sRGBHex.toUpperCase();
        setHsv(hexToHsv(upper));
        setHexInput(upper);
        onChange(upper);
      }
    } catch {
      // ignore AbortError when user cancels eye dropper
    } finally {
      setPicking(false);
    }
  };

  const wheelSize = 148;
  const center = wheelSize / 2;
  const angleRad = ((hsv.h - 90) * Math.PI) / 180;
  const thumbDist = hsv.s * (center - 6);
  const thumbLeft = center + Math.cos(angleRad) * thumbDist;
  const thumbTop = center + Math.sin(angleRad) * thumbDist;
  const buttonSizeClass =
    size === 'xs'
      ? 'h-3.5 w-3.5'
      : size === 'sm'
        ? 'h-5 w-5'
        : 'h-6 w-6';

  return (
    <div
      ref={containerRef}
      data-action-btn="true"
      onPointerDown={(e) => e.stopPropagation()}
      onDragStart={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      className="relative inline-flex items-center"
    >
      <button
        type="button"
        data-action-btn="true"
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation();
          if (open) {
            setOpen(false);
            setPopoverPos(null);
            return;
          }
          const pos = computePopoverPosition();
          setPopoverPos(pos);
          setOpen(true);
        }}
        aria-label="カラーを選択"
        className={`${buttonSizeClass} rounded-full border-2 border-white/75 shadow-sm transition hover:scale-110 focus:outline-none`}
        style={{ backgroundColor: value }}
      />

      {open &&
        popoverPos !== null &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            data-color-picker-popover="true"
            draggable={false}
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            style={{ top: popoverPos.top, left: popoverPos.left }}
            className="fixed z-[90] max-h-[calc(100vh-16px)] w-56 space-y-3 overflow-y-auto rounded-2xl border border-[#26262C] bg-[#141418]/98 p-3.5 shadow-2xl backdrop-blur-md"
          >
          {supportsEyeDropper && (
            <button
              type="button"
              onClick={() => void handlePickWithEyeDropper()}
              disabled={picking}
              title="スポイトで画面上の色を取得"
              aria-label="スポイトで画面上の色を取得"
              className={`absolute top-2.5 right-2.5 z-10 inline-flex h-7 w-7 items-center justify-center rounded-lg border transition ${
                picking
                  ? 'border-[#3B82F6] bg-[#3B82F6]/20 text-[#93C5FD]'
                  : 'border-[#26262C] bg-[#0A0A0C] text-[#8E8E98] hover:border-[#3B82F6]/60 hover:text-[#F4F4F6]'
              }`}
            >
              <Pipette className="h-3.5 w-3.5" />
            </button>
          )}
          <div className="flex justify-center">
            <div
              ref={wheelRef}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                updateFromPointer(e.clientX, e.clientY);
              }}
              onPointerMove={(e) => {
                if (e.buttons === 0 && e.pressure === 0) return;
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  updateFromPointer(e.clientX, e.clientY);
                }
              }}
              style={{
                width: `${wheelSize}px`,
                height: `${wheelSize}px`,
                background:
                  'radial-gradient(circle, #ffffff 0%, rgba(255,255,255,0) 72%), conic-gradient(from 0deg, #ff0000, #ffff00, #00ff00, #00ffff, #0000ff, #ff00ff, #ff0000)',
                filter: `brightness(${Math.max(0.2, hsv.v)})`,
              }}
              className="relative cursor-crosshair touch-none rounded-full border border-[#26262C] shadow-inner select-none"
            >
              <span
                style={{
                  left: `${thumbLeft}px`,
                  top: `${thumbTop}px`,
                  backgroundColor: value,
                }}
                className="pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow"
              />
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] text-[#8E8E98]">
              <span>明るさ</span>
              <span className="tabular-nums">{Math.round(hsv.v * 100)}%</span>
            </div>
            <input
              type="range"
              min={15}
              max={100}
              value={Math.round(hsv.v * 100)}
              onChange={(e) =>
                handleBrightnessChange(Number(e.target.value) / 100)
              }
              aria-label="明るさ"
              className="h-1.5 w-full cursor-pointer accent-[#3B82F6]"
            />
          </div>

          <div className="flex items-center gap-2">
            <span
              className="h-6 w-6 shrink-0 rounded-full border border-white/40"
              style={{ backgroundColor: value }}
            />
            <input
              type="text"
              value={hexInput}
              onChange={(e) => handleHexInputChange(e.target.value)}
              maxLength={7}
              aria-label="HEXカラーコード"
              className="min-w-0 flex-1 rounded-lg border border-[#26262C] bg-[#0A0A0C] px-2 py-1 font-mono text-xs text-[#F4F4F6] uppercase outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div className="grid grid-cols-5 gap-1.5 pt-0.5">
            {COLOR_PICKER_SWATCHES.map((swatch) => {
              const active = value.toUpperCase() === swatch.toUpperCase();
              return (
                <button
                  key={swatch}
                  type="button"
                  onClick={() => {
                    onChange(swatch);
                    setHsv(hexToHsv(swatch));
                    setHexInput(swatch.toUpperCase());
                  }}
                  aria-label={`色 ${swatch}`}
                  style={{ backgroundColor: swatch }}
                  className={`mx-auto h-5 w-5 rounded-full transition hover:scale-110 ${
                    active ? 'ring-2 ring-white' : 'border border-black/30'
                  }`}
                />
              );
            })}
          </div>
        </div>,
          document.body,
        )}
    </div>
  );
}
