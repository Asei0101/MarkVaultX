import { describe, expect, it } from 'vitest';
import { matchesOrgQuery } from '../utils/orgSearch';

describe('matchesOrgQuery', () => {
  it('matches hiragana and katakana interchangeably', () => {
    expect(matchesOrgQuery('アニメ', 'あにめ')).toBe(true);
    expect(matchesOrgQuery('あにめ', 'アニメ')).toBe(true);
    expect(matchesOrgQuery('イラスト', 'いら')).toBe(true);
    expect(matchesOrgQuery('ｱﾆﾒ', 'あに')).toBe(true);
  });

  it('matches Japanese kana names with partial or full romaji input', () => {
    expect(matchesOrgQuery('アニメ', 'a')).toBe(true);
    expect(matchesOrgQuery('アニメ', 'anim')).toBe(true);
    expect(matchesOrgQuery('アニメ', 'anime')).toBe(true);
    expect(matchesOrgQuery('イラスト', 'iras')).toBe(true);
    expect(matchesOrgQuery('イラスト', 'irasuto')).toBe(true);
    expect(matchesOrgQuery('ゲーム', 'geemu')).toBe(true);
    expect(matchesOrgQuery('ゲーム', 'gemu')).toBe(true);
    expect(matchesOrgQuery('ゲーム', 'ge-mu')).toBe(true);
  });

  it('handles Hepburn/Kunrei variants and sokuon', () => {
    expect(matchesOrgQuery('シャシン', 'shashin')).toBe(true);
    expect(matchesOrgQuery('シャシン', 'syasin')).toBe(true);
    expect(matchesOrgQuery('チップ', 'tippu')).toBe(true);
    expect(matchesOrgQuery('チップ', 'chipp')).toBe(true);
  });

  it('matches English names when typed in kana', () => {
    expect(matchesOrgQuery('Anime', 'あにめ')).toBe(true);
    expect(matchesOrgQuery('Comiket', 'こみ')).toBe(true);
    expect(matchesOrgQuery('Game', 'おんがく')).toBe(false);
  });
});
