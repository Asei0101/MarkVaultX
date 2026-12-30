import { describe, expect, it } from 'vitest';
import type { AccountBookmark, Folder, Tag } from '../../types';
import {
  buildAiRagContext,
  computeOrgRecommendations,
  mergeRecommendationsWithAi,
} from '../utils/orgRecommendations';

function makeFolder(
  id: string,
  name: string,
  order = 0,
  keywords?: string[],
): Folder {
  return {
    id,
    accountId: '__shared__',
    name,
    color: '#3B82F6',
    ...(keywords ? { keywords } : {}),
    autoVaultMedia: false,
    autoSendToComiket: false,
    order,
    createdAt: 1000 + order,
  };
}

function makeTag(
  id: string,
  name: string,
  autoFolderIds?: string[],
  keywords?: string[],
): Tag {
  return {
    id,
    accountId: '__shared__',
    name,
    color: '#10B981',
    ...(keywords ? { keywords } : {}),
    autoFolderIds,
    createdAt: 1000,
  };
}

function makeBm(
  tweetId: string,
  folderIds: string[],
  tagIds: string[],
  status: AccountBookmark['status'] = 'active',
): Pick<AccountBookmark, 'tweetId' | 'folderIds' | 'tagIds' | 'status'> {
  return { tweetId, folderIds, tagIds, status };
}

describe('computeOrgRecommendations', () => {
  const folders = [
    makeFolder('f_design', 'デザイン', 0),
    makeFolder('f_dev', '開発', 1),
    makeFolder('f_art', 'イラスト', 2),
  ];

  const tags = [
    makeTag('t_ui', 'UI'),
    makeTag('t_figma', 'Figma'),
    makeTag('t_react', 'React'),
    makeTag('t_linked', 'デザイン原則', ['f_design']),
  ];

  const bookmarks = [
    makeBm('1', ['f_design'], ['t_ui', 't_figma']),
    makeBm('2', ['f_design'], ['t_ui', 't_figma']),
    makeBm('3', ['f_design'], ['t_ui']),
    makeBm('4', ['f_dev'], ['t_react']),
    makeBm('5', ['f_design', 'f_art'], ['t_ui']),
    makeBm('6', ['f_design'], ['t_react'], 'trashed'),
  ];

  it('returns empty arrays when nothing is selected', () => {
    const res = computeOrgRecommendations({
      bookmarks,
      currentFolderIds: [],
      currentTagIds: [],
      folders,
      tags,
    });
    expect(res.recommendedFolders).toEqual([]);
    expect(res.recommendedTags).toEqual([]);
  });

  it('recommends tags co-occurring with the selected folder and autoFolderIds', () => {
    const res = computeOrgRecommendations({
      bookmarks,
      currentFolderIds: ['f_design'],
      currentTagIds: [],
      folders,
      tags,
    });

    const tagIds = res.recommendedTags.map((r) => r.tag.id);
    // t_linked (auto_link), t_ui (4 co-occurrences), t_figma (2 co-occurrences)
    expect(tagIds).toContain('t_linked');
    expect(tagIds).toContain('t_ui');
    expect(tagIds).toContain('t_figma');
    // trashed bookmark with t_react should be ignored
    expect(tagIds).not.toContain('t_react');
    expect(tagIds.indexOf('t_ui')).toBeLessThan(tagIds.indexOf('t_figma'));

    // f_art co-occurs with f_design in tweet 5
    expect(res.recommendedFolders.map((r) => r.folder.id)).toEqual(['f_art']);
  });

  it('recommends co-occurring tags and folders when a tag is selected', () => {
    const res = computeOrgRecommendations({
      bookmarks,
      currentFolderIds: [],
      currentTagIds: ['t_ui'],
      folders,
      tags,
    });

    // t_figma co-occurs with t_ui, t_ui itself is excluded
    expect(res.recommendedTags.map((r) => r.tag.id)).toEqual(['t_figma']);
    // f_design appears 4 times with t_ui, f_art appears 1 time
    expect(res.recommendedFolders.map((r) => r.folder.id)).toEqual([
      'f_design',
      'f_art',
    ]);
  });

  it('excludes the current tweet from co-occurrence counting', () => {
    const res = computeOrgRecommendations({
      bookmarks: [makeBm('current', ['f_dev'], ['t_react'])],
      currentFolderIds: ['f_dev'],
      currentTagIds: [],
      folders,
      tags,
      excludeTweetId: 'current',
    });

    expect(res.recommendedTags).toEqual([]);
  });

  it('recommends folders and tags for unselected tweets using author history, hashtags, text, domains, and similar posts', () => {
    const makeTweet = (
      id: string,
      opts: {
        authorId?: string;
        handle?: string;
        name?: string;
        text?: string;
        hasVideo?: boolean;
        quotedText?: string;
      },
    ) => ({
      id,
      url: `https://x.com/${opts.handle ?? 'user'}/status/${id}`,
      author: {
        id: opts.authorId ?? `u_${id}`,
        name: opts.name ?? opts.handle ?? 'User',
        handle: opts.handle ?? 'user',
        avatarUrl: '',
      },
      text: opts.text ?? '',
      media: opts.hasVideo
        ? [
            {
              index: 0,
              type: 'video' as const,
              url: 'https://video.twimg.com/v.mp4',
              thumbnailUrl: 'https://pbs.twimg.com/thumb.jpg',
            },
          ]
        : [],
      quotedPost: opts.quotedText
        ? {
            id: `q_${id}`,
            authorName: 'Quoted',
            authorHandle: 'quoted',
            text: opts.quotedText,
            url: `https://x.com/quoted/status/q_${id}`,
          }
        : undefined,
      hasMedia: Boolean(opts.hasVideo),
      hasThread: false,
      createdAt: 1700000000000,
      fetchedAt: 1700000000000,
    });

    const richFolders = [
      makeFolder('f_design', 'デザイン', 0),
      makeFolder('f_dev', '開発', 1),
      makeFolder('f_archive', '資料', 2), // 抽象名（本文に直接出ない）
      makeFolder('f_video', '保存動画', 3),
    ];
    const richTags = [
      makeTag('t_ui', 'UI'),
      makeTag('t_ai', 'AI'),
      makeTag('t_figma', 'Figma', ['f_design']),
      makeTag('t_github', 'GitHub'),
      makeTag('t_shader', 'シェーダー'),
      makeTag('t_comiket', 'C109'),
    ];

    const histTweets = [
      makeTweet('h1', {
        authorId: 'artist_1',
        handle: 'sak_draw',
        name: 'Sak',
        text: 'ブルアカの新刊イラスト描きました #C109',
      }),
      makeTweet('h2', {
        authorId: 'artist_1',
        handle: 'sak_draw',
        name: 'Sak',
        text: '冬コミのお品書きです #C109',
      }),
      makeTweet('h3', {
        authorId: 'tech_1',
        handle: 'shader_guru',
        text: 'Blenderのノードで作るセルルックシェーダーとライティングの解説',
      }),
      makeTweet('h4', {
        authorId: 'tech_2',
        handle: 'cg_tips',
        text: 'Blenderのシェーダーノードとライティング設定のコツまとめ',
      }),
      makeTweet('h5', {
        authorId: 'vid_1',
        handle: 'clip_bot',
        text: 'すごい映像',
        hasVideo: true,
      }),
      makeTweet('h6', {
        authorId: 'vid_2',
        handle: 'clip_bot2',
        text: 'かっこいいカット',
        hasVideo: true,
      }),
      makeTweet('h7', {
        authorId: 'vid_3',
        handle: 'clip_bot3',
        text: 'アクションシーン',
        hasVideo: true,
      }),
    ];

    const histBookmarks = [
      makeBm('h1', ['f_design'], ['t_comiket']),
      makeBm('h2', ['f_design'], ['t_comiket']),
      makeBm('h3', ['f_archive'], ['t_shader']),
      makeBm('h4', ['f_archive'], ['t_shader']),
      makeBm('h5', ['f_video'], []),
      makeBm('h6', ['f_video'], []),
      makeBm('h7', ['f_video'], []),
    ];
    const tweetsById = new Map(histTweets.map((t) => [t.id, t]));

    // 1. 同一投稿者 + ハッシュタグ + autoFolderIds波及 + ドメイン一致
    const target1 = makeTweet('target1', {
      authorId: 'artist_1',
      handle: 'sak_draw',
      text: 'Figmaで作ったツールを公開 https://github.com/example/tool #Figma',
    });
    const res1 = computeOrgRecommendations({
      bookmarks: histBookmarks,
      currentFolderIds: [],
      currentTagIds: [],
      folders: richFolders,
      tags: richTags,
      targetTweet: target1,
      tweetsById,
    });
    expect(res1.recommendedFolders.map((r) => r.folder.id)).toContain('f_design');
    expect(res1.recommendedTags.map((r) => r.tag.id)).toContain('t_figma');
    expect(res1.recommendedTags.map((r) => r.tag.id)).toContain('t_github');
    expect(res1.recommendedTags.map((r) => r.tag.id)).toContain('t_comiket');

    // 2. 抽象的なフォルダ名でも過去ポストとの内容類似度で推薦される
    const target2 = makeTweet('target2', {
      authorId: 'new_author',
      handle: 'brand_new',
      text: 'Blenderのノードを使ってライティングを綺麗に調整する方法',
    });
    const res2 = computeOrgRecommendations({
      bookmarks: histBookmarks,
      currentFolderIds: [],
      currentTagIds: [],
      folders: richFolders,
      tags: richTags,
      targetTweet: target2,
      tweetsById,
    });
    expect(res2.recommendedFolders[0]?.folder.id).toBe('f_archive');
    expect(['learned_alias', 'content_profile', 'similar_posts']).toContain(
      res2.recommendedFolders[0]?.reason,
    );
    expect(res2.recommendedTags.map((r) => r.tag.id)).toContain('t_shader');

    // 3. 短い英字タグ (AI / UI) が無関係な単語 (MAIL / BUILD) に誤爆しない
    const target3 = makeTweet('target3', {
      authorId: 'other_author',
      handle: 'someone',
      text: 'Please check your daily mail and rebuild the house quickly.',
    });
    const res3 = computeOrgRecommendations({
      bookmarks: histBookmarks,
      currentFolderIds: [],
      currentTagIds: [],
      folders: richFolders,
      tags: richTags,
      targetTweet: target3,
      tweetsById,
    });
    expect(res3.recommendedTags.map((r) => r.tag.id)).not.toContain('t_ai');
    expect(res3.recommendedTags.map((r) => r.tag.id)).not.toContain('t_ui');

    // 4. 動画ポストでは動画率の高いフォルダが推薦される
    const target4 = makeTweet('target4', {
      authorId: 'vid_new',
      handle: 'new_video_creator',
      text: '新作ムービー',
      hasVideo: true,
    });
    const res4 = computeOrgRecommendations({
      bookmarks: histBookmarks,
      currentFolderIds: [],
      currentTagIds: [],
      folders: richFolders,
      tags: richTags,
      targetTweet: target4,
      tweetsById,
    });
    expect(res4.recommendedFolders.map((r) => r.folder.id)).toContain('f_video');
  });

  it('strictly prioritizes post body content (Tier 1) above author history (Tier 2), supports aliases & EN/JP synonyms, and merges AI results', () => {
    const testFolders = [
      makeFolder('f_art', 'イラスト', 0),
      makeFolder('f_dev', '開発', 1),
      makeFolder('f_comiket', 'イベント参戦', 2, ['お品書き', '既刊', 'スペース']),
    ];
    const testTags = [
      makeTag('t_ai', 'AI'),
      makeTag('t_design', 'Design'),
      makeTag('t_misc', 'メモ'),
    ];

    const makeTweet = (
      id: string,
      authorId: string,
      handle: string,
      text: string,
    ) => ({
      id,
      url: `https://x.com/${handle}/status/${id}`,
      author: { id: authorId, name: handle, handle, avatarUrl: '' },
      text,
      media: [],
      hasMedia: false,
      hasThread: false,
      createdAt: 1700000000000,
      fetchedAt: 1700000000000,
    });

    // 同じ投稿者は過去5回すべて f_art に分類されていた
    const histTweets = [1, 2, 3, 4, 5].map((n) =>
      makeTweet(`past_${n}`, 'u_same', 'same_creator', `過去の絵 ${n}`),
    );
    const histBms = histTweets.map((t) => makeBm(t.id, ['f_art'], []));
    const tweetsById = new Map(histTweets.map((t) => [t.id, t]));

    // しかし今回の本文は明確に「開発」と「お品書き（登録キーワード）」かつ「プロンプト（AI同義語）」
    const newPost = makeTweet(
      'new_1',
      'u_same',
      'same_creator',
      '開発ツールのお品書きを公開しました！Claudeのプロンプト設計も紹介しています。',
    );
    const res = computeOrgRecommendations({
      bookmarks: histBms,
      currentFolderIds: [],
      currentTagIds: [],
      folders: testFolders,
      tags: testTags,
      targetTweet: newPost,
      tweetsById,
    });

    // Tier 1（登録キーワード・本文一致）が投稿者履歴(f_art)より必ず上位に来る
    const folderIds = res.recommendedFolders.map((r) => r.folder.id);
    expect(folderIds[0]).toBe('f_comiket');
    expect(folderIds).toContain('f_dev');
    if (folderIds.includes('f_art')) {
      expect(folderIds.indexOf('f_dev')).toBeLessThan(folderIds.indexOf('f_art'));
    }

    // 日英・同義語クラスタ: 「プロンプト」「Claude」→ タグ「AI」がヒット
    expect(res.recommendedTags.map((r) => r.tag.id)).toContain('t_ai');
    expect(res.recommendedTags[0]?.reason).toBe('synonym_match');

    // AI結果のマージテスト
    const merged = mergeRecommendationsWithAi({
      local: res,
      ai: {
        folders: [{ id: 'f_dev', confidence: 0.92, reason: '開発ツールの紹介' }],
        tags: [{ id: 't_design', confidence: 0.85, reason: 'UI設計の話' }],
      },
      folders: testFolders,
      tags: testTags,
      currentFolderIds: [],
      currentTagIds: [],
    });
    expect(merged.recommendedTags.map((r) => r.tag.id)).toContain('t_design');
    expect(
      merged.recommendedTags.find((r) => r.tag.id === 't_design')?.source,
    ).toBe('ai');
  });

  it('matches compound Japanese/kanji names, single kanji without false positives, spacing variants, and long kanji substrings', () => {
    const makeTweet = (
      id: string,
      authorId: string,
      handle: string,
      text: string,
    ) => ({
      id,
      url: `https://x.com/${handle}/status/${id}`,
      author: { id: authorId, name: handle, handle, avatarUrl: '' },
      text,
      media: [],
      hasMedia: false,
      hasThread: false,
      createdAt: 1000,
      fetchedAt: 1000,
    });
    const testFolders: Folder[] = [
      {
        id: 'f_nozomi',
        accountId: 'acc1',
        name: '橘ノゾミ',
        color: '#3B82F6',
        autoVaultMedia: false,
        autoSendToComiket: false,
        order: 0,
        createdAt: 1,
      },
      {
        id: 'f_ml',
        accountId: 'acc1',
        name: '機械学習',
        color: '#10B981',
        autoVaultMedia: false,
        autoSendToComiket: false,
        order: 1,
        createdAt: 2,
      },
      {
        id: 'f_cat',
        accountId: 'acc1',
        name: '猫',
        color: '#F59E0B',
        autoVaultMedia: false,
        autoSendToComiket: false,
        order: 2,
        createdAt: 3,
      },
    ];
    const testTags: Tag[] = [
      {
        id: 't_kotone',
        accountId: 'acc1',
        name: '藤田ことね',
        color: '#EC4899',
        createdAt: 1,
      },
      {
        id: 't_shader',
        accountId: 'acc1',
        name: 'シェーダー',
        color: '#8B5CF6',
        createdAt: 2,
      },
      {
        id: 't_ai_dev',
        accountId: 'acc1',
        name: 'AI開発ツール',
        color: '#06B6D4',
        createdAt: 3,
      },
    ];

    // 1. 文字種境界分割（橘ノゾミ -> ノゾミ / 藤田ことね -> ことね）とスペース入り表記
    const res1 = computeOrgRecommendations({
      bookmarks: [],
      currentFolderIds: [],
      currentTagIds: [],
      folders: testFolders,
      tags: testTags,
      targetTweet: makeTweet(
        't_jp_1',
        'u1',
        'user1',
        'ノゾミちゃん描いた！あとことねの新衣装も最高 #藤田ことね生誕祭2026',
      ),
    });
    expect(res1.recommendedFolders.map((r) => r.folder.id)).toContain('f_nozomi');
    expect(res1.recommendedTags.map((r) => r.tag.id)).toContain('t_kotone');

    // 2. 漢字1文字（独立語「猫がかわいい」はヒット、「愛猫家」の熟語内は誤爆しない）
    const resCatHit = computeOrgRecommendations({
      bookmarks: [],
      currentFolderIds: [],
      currentTagIds: [],
      folders: testFolders,
      tags: testTags,
      targetTweet: makeTweet('t_cat_1', 'u2', 'user2', 'うちの猫がかわいい'),
    });
    expect(resCatHit.recommendedFolders.map((r) => r.folder.id)).toContain('f_cat');

    const resCatNoFalsePositive = computeOrgRecommendations({
      bookmarks: [],
      currentFolderIds: [],
      currentTagIds: [],
      folders: testFolders,
      tags: testTags,
      targetTweet: makeTweet('t_cat_2', 'u2', 'user2', '愛猫家が集まるイベント'),
    });
    expect(resCatNoFalsePositive.recommendedFolders.map((r) => r.folder.id)).not.toContain('f_cat');

    // 3. 4文字漢字の部分一致（機械学習 ⇔ 学習）・末尾長音ゆれ（シェーダー ⇔ シェーダ）・空白ゆれ（橘 ノゾミ）
    const res3 = computeOrgRecommendations({
      bookmarks: [],
      currentFolderIds: [],
      currentTagIds: [],
      folders: testFolders,
      tags: testTags,
      targetTweet: makeTweet(
        't_jp_3',
        'u3',
        'user3',
        '新しいシェーダの実装と学習データの作り方メモ。橘 ノゾミのイラスト参考にも',
      ),
    });
    expect(res3.recommendedFolders.map((r) => r.folder.id)).toContain('f_nozomi');
    expect(res3.recommendedFolders.map((r) => r.folder.id)).toContain('f_ml');
    expect(res3.recommendedTags.map((r) => r.tag.id)).toContain('t_shader');
  });

  it('learns implicit aliases via Smoothed PPMI without brittle 3-kanji hacks, suppresses noisy CNB profiles, integrates semantic k-NN neighbors, and builds Karakeep RAG context', () => {
    const makeTweet = (
      id: string,
      authorId: string,
      handle: string,
      text: string,
    ) => ({
      id,
      url: `https://x.com/${handle}/status/${id}`,
      author: { id: authorId, name: handle, handle, avatarUrl: '' },
      text,
      media: [],
      hasMedia: false,
      hasThread: false,
      createdAt: 1000,
      fetchedAt: 1000,
    });

    const nameTags: Tag[] = [
      makeTag('t_nagi', '久川凪'),
      makeTag('t_anthology', '作品集'),
      makeTag('t_ui', 'UI設計'),
    ];
    const foldersForTest: Folder[] = [
      makeFolder('f_nagi', '久川凪', 0),
      makeFolder('f_misc', '雑記', 1),
      makeFolder('f_design', 'デザイン', 2),
    ];

    // 1. 履歴ゼロの状態で3文字漢字の1文字だけの一点特化誤爆をしない
    const resZeroHistory = computeOrgRecommendations({
      bookmarks: [],
      currentFolderIds: [],
      currentTagIds: [],
      folders: foldersForTest,
      tags: nameTags,
      targetTweet: makeTweet('t_zero', 'u0', 'user0', 'ここに集まって話そう'),
    });
    expect(resZeroHistory.recommendedTags.map((r) => r.tag.id)).not.toContain(
      't_anthology',
    );

    // 2. 過去履歴で「凪」が2回以上「久川凪」タグと結びついていれば、Smoothed PPMI で暗黙エイリアスとして汎用学習する
    const histTweets = [
      makeTweet('hn1', 'u_a', 'artist_a', '凪ちゃんの新衣装かわいい！'),
      makeTweet('hn2', 'u_b', 'artist_b', '今日の凪の落書きまとめ'),
      makeTweet('hm1', 'u_c', 'user_c', 'カフェでラテを飲んだ'),
      makeTweet('hm2', 'u_d', 'user_d', 'カフェでケーキを食べた'),
      makeTweet('hm3', 'u_e', 'user_e', 'カフェで読書した'),
      makeTweet('hd1', 'u_f', 'designer_f', '配色のコントラスト比と余白設計のコツ'),
      makeTweet('hd2', 'u_g', 'designer_g', 'タイポグラフィと視認性改善のチェックリスト'),
    ];
    const histBms = [
      makeBm('hn1', ['f_nagi'], ['t_nagi']),
      makeBm('hn2', ['f_nagi'], ['t_nagi']),
      makeBm('hm1', ['f_misc'], []),
      makeBm('hm2', ['f_misc'], []),
      makeBm('hm3', ['f_misc'], []),
      makeBm('hd1', ['f_design'], ['t_ui']),
      makeBm('hd2', ['f_design'], ['t_ui']),
    ];
    const tweetsById = new Map(histTweets.map((t) => [t.id, t]));

    const resLearnedAlias = computeOrgRecommendations({
      bookmarks: histBms,
      currentFolderIds: [],
      currentTagIds: [],
      folders: foldersForTest,
      tags: nameTags,
      targetTweet: makeTweet('t_new_nagi', 'u_new', 'new_artist', '凪の私服イラスト描いた'),
      tweetsById,
    });
    expect(resLearnedAlias.recommendedTags.map((r) => r.tag.id)).toContain('t_nagi');
    expect(
      resLearnedAlias.recommendedTags.find((r) => r.tag.id === 't_nagi')?.reason,
    ).toBe('learned_alias');

    // 別熟語内の「凪」（「静凪」）には独立1文字トークンが発火しない
    const resCompound = computeOrgRecommendations({
      bookmarks: histBms,
      currentFolderIds: [],
      currentTagIds: [],
      folders: foldersForTest,
      tags: nameTags,
      targetTweet: makeTweet('t_compound', 'u_new', 'new_artist', '静凪の海を眺めている'),
      tweetsById,
    });
    expect(resCompound.recommendedTags.map((r) => r.tag.id)).not.toContain('t_nagi');

    // 3. 弱い1語だけの content_profile は CNB で抑制される
    const resWeakProfile = computeOrgRecommendations({
      bookmarks: histBms,
      currentFolderIds: [],
      currentTagIds: [],
      folders: foldersForTest,
      tags: nameTags,
      targetTweet: makeTweet('t_weak', 'u_x', 'x', 'カフェの雰囲気よかった'),
      tweetsById,
    });
    const weakProfileHit = resWeakProfile.recommendedFolders.find(
      (r) => r.folder.id === 'f_misc' && r.reason === 'content_profile',
    );
    expect(weakProfileHit).toBeUndefined();

    // 4. Phase 3 連携: semanticNeighbors（Embedding k-NN）が Stage 2 で統合される
    const targetSem = makeTweet('t_sem', 'u_s', 's', '見やすさを上げるための基本ルール');
    const resSemantic = computeOrgRecommendations({
      bookmarks: histBms,
      currentFolderIds: [],
      currentTagIds: [],
      folders: foldersForTest,
      tags: nameTags,
      targetTweet: targetSem,
      tweetsById,
      semanticNeighbors: [
        { tweetId: 'hd1', similarity: 0.84 },
        { tweetId: 'hd2', similarity: 0.78 },
      ],
    });
    expect(resSemantic.recommendedFolders.map((r) => r.folder.id)).toContain('f_design');
    expect(
      resSemantic.recommendedFolders.find((r) => r.folder.id === 'f_design')?.reason,
    ).toBe('semantic_match');

    // 5. Phase 2 連携: buildAiRagContext が類似過去ブックマークと候補語彙を返す
    const rag = buildAiRagContext({
      targetTweet: targetSem,
      bookmarks: histBms,
      folders: foldersForTest,
      tags: nameTags,
      tweetsById,
      localRecommendations: resSemantic,
      semanticNeighbors: [{ tweetId: 'hd1', similarity: 0.84 }],
    });
    expect(rag.similarExamples.length).toBeGreaterThanOrEqual(1);
    expect(rag.similarExamples[0].tweetId).toBe('hd1');
    expect(rag.similarExamples[0].folderNames).toContain('デザイン');
    expect(rag.candidateFolders.map((f) => f.id)).toContain('f_design');
  });

  it('prevents false text_match on short kana fragments (学マス vs 持っていきます), blocks sibling synonym leaks (C109 vs C106-C108, ウマ娘 vs ブルアカ), and keeps author history visible after selecting broad tags', () => {
    const folders = [
      makeFolder('f_gakumas', '学マス', 0),
      makeFolder('f_uma', 'ウマ娘', 1),
      makeFolder('f_ba', 'ブルアカ', 2),
      makeFolder('f_comiket', 'コミケ', 3),
      makeFolder('f_game', 'ゲーム', 4),
    ];
    const tags = [
      makeTag('t_c106', 'C106'),
      makeTag('t_c107', 'C107'),
      makeTag('t_c108', 'C108'),
      makeTag('t_c109', 'C109'),
      makeTag('t_kotone', '藤田ことね'),
      makeTag('t_teio', 'トウカイテイオー'),
      makeTag('t_nozomi', '橘ノゾミ'),
    ];
    const makeTweet = (
      id: string,
      authorId: string,
      handle: string,
      text: string,
    ) => ({
      id,
      url: `https://x.com/${handle}/status/${id}`,
      author: {
        id: authorId,
        name: handle,
        handle,
        avatarUrl: '',
      },
      text,
      media: [],
      hasMedia: false,
      hasThread: false,
      createdAt: 1000,
      fetchedAt: 1000,
    });

    const histTweets = [
      // 投稿者 Saboten_Mushi は過去にウマ娘・トウカイテイオーで分類されている
      makeTweet('u1', 'saboten', 'Saboten_Mushi', 'スペちゃんとテイオー描いた！'),
      makeTweet('u2', 'saboten', 'Saboten_Mushi', 'メリークリスマスっ♪'),
      makeTweet('u3', 'saboten', 'Saboten_Mushi', '新刊の表紙できました'),
      // 別投稿者の C109 お品書き（ブルアカ・学マス・藤田ことねなど他ジャンル多数）
      makeTweet('b1', 'other1', 'ba_artist1', 'C109のお品書きです！新刊セットとグッズ持っていきます！ #C109'),
      makeTweet('b2', 'other2', 'ba_artist2', 'C109のお品書き！新刊とグッズあります #C109'),
      makeTweet('g1', 'other3', 'gk_artist1', 'C109のお品書きです！ことね新刊セットとグッズ持っていきます #C109'),
      makeTweet('g2', 'other4', 'gk_artist2', 'C109お品書き！新刊セット頒布します #C109'),
      makeTweet('m1', 'other5', 'misc_artist1', 'C109新刊サンプル #C109'),
      makeTweet('m2', 'other6', 'misc_artist2', 'C109グッズ紹介 #C109'),
      makeTweet('m3', 'other7', 'misc_artist3', 'C109スペース配置 #C109'),
      makeTweet('m4', 'other8', 'misc_artist4', 'C109頒布物一覧 #C109'),
      makeTweet('m5', 'other9', 'misc_artist5', 'C109会場MAP #C109'),
      makeTweet('m6', 'other10', 'misc_artist6', 'C109参加します #C109'),
    ];
    const histBms = [
      makeBm('u1', ['f_uma'], ['t_teio']),
      makeBm('u2', ['f_uma'], ['t_teio']),
      makeBm('u3', ['f_uma'], []),
      makeBm('b1', ['f_ba', 'f_comiket'], ['t_c109']),
      makeBm('b2', ['f_ba', 'f_comiket'], ['t_c109']),
      makeBm('g1', ['f_gakumas', 'f_comiket'], ['t_c109', 't_kotone']),
      makeBm('g2', ['f_gakumas', 'f_comiket'], ['t_c109']),
      makeBm('m1', ['f_comiket'], ['t_c109']),
      makeBm('m2', ['f_comiket'], ['t_c109']),
      makeBm('m3', ['f_comiket'], ['t_c109']),
      makeBm('m4', ['f_comiket'], ['t_c109']),
      makeBm('m5', ['f_comiket'], ['t_c109']),
      makeBm('m6', ['f_comiket'], ['t_c109']),
    ];
    const tweetsById = new Map(histTweets.map((t) => [t.id, t]));

    const target = makeTweet(
      'target_c109',
      'saboten',
      'Saboten_Mushi',
      'C109のお品書きです！\n新刊セットとグッズ持っていきます！！\n#C109お品書き',
    );

    // 1. 未選択状態: 「学マス」が「持っていきます」で本文誤爆せず、C106-C108も関連語誤爆しない
    const resBefore = computeOrgRecommendations({
      bookmarks: histBms,
      currentFolderIds: [],
      currentTagIds: [],
      folders,
      tags,
      targetTweet: target,
      tweetsById,
    });
    expect(resBefore.recommendedFolders.map((r) => r.folder.id)).not.toContain('f_gakumas');
    expect(resBefore.recommendedFolders.map((r) => r.folder.id)).toContain('f_comiket');
    expect(resBefore.recommendedFolders.map((r) => r.folder.id)).toContain('f_uma');
    expect(resBefore.recommendedTags.map((r) => r.tag.id)).toContain('t_c109');
    expect(resBefore.recommendedTags.map((r) => r.tag.id)).not.toContain('t_c106');
    expect(resBefore.recommendedTags.map((r) => r.tag.id)).not.toContain('t_c107');
    expect(resBefore.recommendedTags.map((r) => r.tag.id)).not.toContain('t_c108');

    // 2. #C109 適用後: ウマ娘（投稿者履歴）が維持され、C106-C108や無関係な学マス本文誤爆が出ない
    const resAfter = computeOrgRecommendations({
      bookmarks: histBms,
      currentFolderIds: [],
      currentTagIds: ['t_c109'],
      folders,
      tags,
      targetTweet: target,
      tweetsById,
    });
    expect(resAfter.recommendedFolders.map((r) => r.folder.id)).toContain('f_comiket');
    expect(resAfter.recommendedFolders.map((r) => r.folder.id)).toContain('f_uma');
    expect(
      resAfter.recommendedFolders.find((r) => r.folder.id === 'f_gakumas')?.reason,
    ).not.toBe('text_match');
    expect(resAfter.recommendedTags.map((r) => r.tag.id)).not.toContain('t_c106');
    expect(resAfter.recommendedTags.map((r) => r.tag.id)).not.toContain('t_c107');
    expect(resAfter.recommendedTags.map((r) => r.tag.id)).not.toContain('t_c108');

    // 3. 一方向上位概念: 「ウマ娘」ツイートで「ゲーム」は推薦されるが「ブルアカ」「学マス」には波及しない
    const resUma = computeOrgRecommendations({
      bookmarks: [],
      currentFolderIds: [],
      currentTagIds: [],
      folders,
      tags,
      targetTweet: makeTweet('t_uma_only', 'u_new', 'new_u', 'ウマ娘の新シナリオ楽しい！'),
    });
    expect(resUma.recommendedFolders.map((r) => r.folder.id)).toContain('f_uma');
    expect(resUma.recommendedFolders.map((r) => r.folder.id)).toContain('f_game');
    expect(resUma.recommendedFolders.map((r) => r.folder.id)).not.toContain('f_ba');
    expect(resUma.recommendedFolders.map((r) => r.folder.id)).not.toContain('f_gakumas');

    // 4. 3文字かなパーツは引き続き部分一致できる（「橘ノゾミ」←「ノゾミかわいい」）
    const resNozomi = computeOrgRecommendations({
      bookmarks: [],
      currentFolderIds: [],
      currentTagIds: [],
      folders,
      tags,
      targetTweet: makeTweet('t_nozomi_only', 'u_new', 'new_u', 'ノゾミの新衣装かわいい！'),
    });
    expect(resNozomi.recommendedTags.map((r) => r.tag.id)).toContain('t_nozomi');
  });
});
