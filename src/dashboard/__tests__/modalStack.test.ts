import { describe, expect, it } from 'vitest';
import {
  APP_POPOVER_ATTR,
  COLOR_PICKER_ATTR,
  TUTORIAL_POPOVER_ATTR,
  TUTORIAL_ROOT_ATTR,
  getEffectiveZIndex,
  hasAnyExternalModal,
  hasAnyOpenPopover,
  hasOpenColorPicker,
  hasOtherAppPopover,
  isTopmostExternalModal,
} from '../utils/modalStack';
import {
  computeBestCardOrigin,
  computeRectOverlapArea,
} from '../components/TutorialOverlay';

describe('modalStack (non-DOM fallback)', () => {
  it('safely returns false/0 when document/window are unavailable', () => {
    expect(hasOpenColorPicker()).toBe(false);
    expect(hasAnyOpenPopover()).toBe(false);
    expect(hasOtherAppPopover('search-bar')).toBe(false);
    expect(hasAnyExternalModal()).toBe(false);
    expect(isTopmostExternalModal(null)).toBe(false);
    expect(getEffectiveZIndex({} as HTMLElement)).toBe(0);
    expect(TUTORIAL_ROOT_ATTR).toBe('data-tutorial-root');
    expect(COLOR_PICKER_ATTR).toBe('data-color-picker-popover');
    expect(APP_POPOVER_ATTR).toBe('data-app-popover');
    expect(TUTORIAL_POPOVER_ATTR).toBe('data-tutorial-popover');
  });
});

describe('TutorialOverlay layout positioning', () => {
  it('computes overlap area accurately', () => {
    expect(
      computeRectOverlapArea(
        { top: 0, left: 0, width: 100, height: 100 },
        { top: 50, left: 50, width: 100, height: 100 },
      ),
    ).toBe(2500);
    expect(
      computeRectOverlapArea(
        { top: 0, left: 0, width: 100, height: 100 },
        { top: 120, left: 0, width: 100, height: 100 },
      ),
    ).toBe(0);
  });

  it('avoids overlapping expanded search-bar + operator popover on wide screens', () => {
    const viewport = { width: 1440, height: 900 };
    const cardSize = { width: 424, height: 360 };
    const searchAndPopoverRect = {
      top: 10,
      left: 380,
      width: 550,
      height: 460,
    };
    const origin = computeBestCardOrigin({
      viewport,
      cardSize,
      targetRect: searchAndPopoverRect,
      preferredDock: 'bottom-right',
    });
    const overlap = computeRectOverlapArea(
      { top: origin.top, left: origin.left, ...cardSize },
      searchAndPopoverRect,
    );
    expect(overlap).toBe(0);
  });

  it('picks the least-overlapping position when every margin is smaller than the card', () => {
    const viewport = { width: 1440, height: 900 };
    const cardSize = { width: 424, height: 430 };
    const hugeTarget = {
      top: 10,
      left: 380,
      width: 680,
      height: 520,
    };
    const origin = computeBestCardOrigin({
      viewport,
      cardSize,
      targetRect: hugeTarget,
      preferredDock: 'bottom-right',
    });
    const chosenOverlap = computeRectOverlapArea(
      { top: origin.top, left: origin.left, ...cardSize },
      hugeTarget,
    );
    const centerOverlap = computeRectOverlapArea(
      { top: 235, left: 508, ...cardSize },
      hugeTarget,
    );
    expect(chosenOverlap).toBeLessThan(centerOverlap);
  });

  it('chooses minimal-overlap alternative when preferred dock would collide on medium screens', () => {
    const viewport = { width: 1024, height: 760 };
    const cardSize = { width: 400, height: 380 };
    // ターゲットが右下にまでかかっているケース
    const targetRect = {
      top: 60,
      left: 440,
      width: 560,
      height: 600,
    };
    const origin = computeBestCardOrigin({
      viewport,
      cardSize,
      targetRect,
      preferredDock: 'bottom-right',
    });
    const overlap = computeRectOverlapArea(
      { top: origin.top, left: origin.left, ...cardSize },
      targetRect,
    );
    // 左側または左下ドックへ退避して重なりがゼロになる
    expect(overlap).toBe(0);
    expect(origin.left).toBeLessThan(targetRect.left);
  });

  it('docks to bottom-right and stays inside viewport when external modal is open', () => {
    const viewport = { width: 1280, height: 800 };
    const cardSize = { width: 424, height: 430 };
    const origin = computeBestCardOrigin({
      viewport,
      cardSize,
      targetRect: { top: 20, left: 20, width: 100, height: 40 },
      hasExternalModal: true,
    });
    expect(origin.left).toBe(1280 - 424 - 16);
    expect(origin.top).toBe(800 - 430 - 16);
  });

  it('clamps card inside tiny viewports', () => {
    const viewport = { width: 320, height: 480 };
    const cardSize = { width: 424, height: 430 };
    const origin = computeBestCardOrigin({
      viewport,
      cardSize,
      targetRect: null,
    });
    expect(origin.left).toBeGreaterThanOrEqual(8);
    expect(origin.top).toBeGreaterThanOrEqual(8);
  });
});
