import { describe, expect, it } from 'vitest';
import {
  buildBadgeRenderSignature,
  computeChipColors,
  detectXThemeFromBg,
  parseHexColor,
} from '../tweetBadgeInjector';
import type { TweetBadgeInfo } from '../../types';

describe('tweetBadgeInjector helpers', () => {
  it('detects X light, dim, and dark themes from body backgroundColor', () => {
    expect(detectXThemeFromBg('rgb(255, 255, 255)')).toBe('light');
    expect(detectXThemeFromBg('rgb(21, 32, 43)')).toBe('dim');
    expect(detectXThemeFromBg('rgb(0, 0, 0)')).toBe('dark');
    expect(detectXThemeFromBg('rgba(0, 0, 0, 0)')).toBe('dark');
  });

  it('parses 3-digit and 6-digit hex colors safely', () => {
    expect(parseHexColor('#3B82F6')).toEqual({ r: 59, g: 130, b: 246 });
    expect(parseHexColor('#0f8')).toEqual({ r: 0, g: 255, b: 136 });
    expect(parseHexColor('invalid')).toBeNull();
  });

  it('adapts chip contrast for light vs dark/dim themes', () => {
    const lightYellow = computeChipColors('#FACC15', 'light', 'folder');
    const darkNavy = computeChipColors('#1E3A8A', 'dark', 'folder');

    // ライトモードでは明るい黄色でも文字明度が36%以下に抑えられる
    const lightLMatch = lightYellow.text.match(/hsl\(\d+,\s*\d+%,\s*(\d+)%\)/);
    expect(Number(lightLMatch?.[1])).toBeLessThanOrEqual(36);

    // ダークモードでは暗い紺色でも文字明度が73%以上に持ち上げられる
    const darkLMatch = darkNavy.text.match(/hsl\(\d+,\s*\d+%,\s*(\d+)%\)/);
    expect(Number(darkLMatch?.[1])).toBeGreaterThanOrEqual(73);
  });

  it('produces stable render signatures that react to badge or theme changes', () => {
    const info: TweetBadgeInfo = {
      tweetId: '1234567890',
      bookmarked: true,
      isReviewed: true,
      folders: [{ id: 'f1', name: 'イラスト', color: '#3B82F6' }],
      tags: [{ id: 't1', name: '推し', color: '#EC4899' }],
    };

    const sigDark = buildBadgeRenderSignature(info, 'dark');
    const sigLight = buildBadgeRenderSignature(info, 'light');
    expect(sigDark).not.toBe(sigLight);

    const updatedInfo: TweetBadgeInfo = {
      ...info,
      tags: [
        ...info.tags,
        { id: 't2', name: '保存', color: '#10B981' },
      ],
    };
    expect(buildBadgeRenderSignature(updatedInfo, 'dark')).not.toBe(sigDark);

    const otherAccInfo: TweetBadgeInfo = {
      ...info,
      sourceAccountLabels: ['@sub_account'],
    };
    expect(buildBadgeRenderSignature(otherAccInfo, 'dark')).not.toBe(sigDark);
  });
});
