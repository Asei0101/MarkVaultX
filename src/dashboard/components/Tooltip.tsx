import type { ReactNode } from 'react';

interface TooltipProps {
  label: string;
  children: ReactNode;
  position?: 'top' | 'bottom';
  className?: string;
}

export function Tooltip({
  label,
  children,
  position = 'top',
  className,
}: TooltipProps) {
  return (
    <div className={`group/tip relative ${className ?? 'inline-flex'}`}>
      {children}
      <span
        className={`pointer-events-none absolute left-1/2 z-40 -translate-x-1/2 rounded-md border border-[#26262C] bg-[#0A0A0C]/95 px-2 py-1 text-[10px] font-medium whitespace-nowrap text-[#F4F4F6] opacity-0 shadow-lg transition duration-100 group-hover/tip:opacity-100 ${
          position === 'top' ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
        }`}
      >
        {label}
      </span>
    </div>
  );
}
