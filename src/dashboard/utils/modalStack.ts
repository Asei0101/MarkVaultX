export const TUTORIAL_ROOT_ATTR = 'data-tutorial-root';
export const COLOR_PICKER_ATTR = 'data-color-picker-popover';
export const APP_POPOVER_ATTR = 'data-app-popover';
export const TUTORIAL_POPOVER_ATTR = 'data-tutorial-popover';

export function hasOpenColorPicker(): boolean {
  if (typeof document === 'undefined') return false;
  return (
    document.querySelector(`[${COLOR_PICKER_ATTR}="true"]`) !== null
  );
}

export function hasAnyOpenPopover(): boolean {
  if (typeof document === 'undefined') return false;
  return (
    document.querySelector(
      `[${COLOR_PICKER_ATTR}="true"], [${APP_POPOVER_ATTR}="true"], [${TUTORIAL_POPOVER_ATTR}]`,
    ) !== null
  );
}

export function hasOtherAppPopover(activeTutorialTargetId?: string): boolean {
  if (typeof document === 'undefined') return false;
  if (document.querySelector(`[${APP_POPOVER_ATTR}="true"]`) !== null) {
    return true;
  }
  const tutorialPopovers = document.querySelectorAll<HTMLElement>(
    `[${TUTORIAL_POPOVER_ATTR}]`,
  );
  for (const el of tutorialPopovers) {
    const id = el.getAttribute(TUTORIAL_POPOVER_ATTR);
    if (!activeTutorialTargetId || id !== activeTutorialTargetId) {
      return true;
    }
  }
  return false;
}

export function hasAnyExternalModal(): boolean {
  if (typeof document === 'undefined') return false;
  return (
    document.querySelector(
      `[aria-modal="true"]:not([${TUTORIAL_ROOT_ATTR}="true"])`,
    ) !== null
  );
}

export function getEffectiveZIndex(el: HTMLElement): number {
  if (typeof window === 'undefined') return 0;
  let cur: HTMLElement | null = el;
  while (cur && cur !== document.documentElement) {
    const style = window.getComputedStyle(cur);
    if (style.zIndex && style.zIndex !== 'auto') {
      const parsed = Number.parseInt(style.zIndex, 10);
      if (!Number.isNaN(parsed)) {
        return parsed;
      }
    }
    cur = cur.parentElement;
  }
  return 0;
}

export function isTopmostExternalModal(modalEl: HTMLElement | null): boolean {
  if (!modalEl || typeof document === 'undefined') return false;
  if (hasAnyOpenPopover()) return false;

  const modals = Array.from(
    document.querySelectorAll<HTMLElement>(
      `[aria-modal="true"]:not([${TUTORIAL_ROOT_ATTR}="true"])`,
    ),
  );
  if (!modals.includes(modalEl)) return false;

  let topmost: HTMLElement | null = null;
  let maxZ = -Infinity;
  for (const candidate of modals) {
    const z = getEffectiveZIndex(candidate);
    if (z >= maxZ) {
      maxZ = z;
      topmost = candidate;
    }
  }
  return topmost === modalEl;
}
