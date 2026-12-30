import { describe, expect, it } from 'vitest';
import {
  estimateTimestampFromSortIndex,
  extractAccountFromGraphQL,
  extractAccountFromInitialState,
  hasBookmarksTimelinePayload,
  isBookmarksGraphQLUrl,
  isBookmarksPagePath,
  isPaginatedBookmarksUrl,
  isPlayableVideoUrl,
  isTweetEntityIncomplete,
  isViewerGraphQLUrl,
  parseBookmarksEntries,
  parseBookmarksResponse,
  parseTweetFromRawGraphQL,
} from '../graphqlParser';

describe('graphqlParser', () => {
  it('detects bookmarks and viewer GraphQL URLs', () => {
    expect(
      isBookmarksGraphQLUrl(
        'https://x.com/i/api/graphql/abc123/Bookmarks?variables=%7B%7D',
      ),
    ).toBe(true);
    expect(
      isBookmarksGraphQLUrl(
        'https://x.com/i/api/graphql/xyz/BookmarkFolderTimeline',
      ),
    ).toBe(true);
    expect(
      isBookmarksGraphQLUrl('https://x.com/i/api/graphql/xyz/HomeTimeline'),
    ).toBe(false);
    expect(isViewerGraphQLUrl('https://x.com/i/api/graphql/abc/Viewer')).toBe(
      true,
    );
    expect(
      isPaginatedBookmarksUrl(
        'https://x.com/i/api/graphql/abc/Bookmarks?variables=' +
          encodeURIComponent(JSON.stringify({ count: 20 })),
      ),
    ).toBe(false);
    expect(
      isPaginatedBookmarksUrl(
        'https://x.com/i/api/graphql/abc/Bookmarks?variables=' +
          encodeURIComponent(
            JSON.stringify({ count: 20, cursor: 'HBaYgLX4...' }),
          ),
      ),
    ).toBe(true);
  });

  it('extracts 19-digit tweetId as string, max bitrate mp4, note_tweet, and quoted post', () => {
    const samplePayload = {
      data: {
        bookmark_timeline_v2: {
          timeline: {
            instructions: [
              {
                type: 'TimelineAddEntries',
                entries: [
                  {
                    entryId: 'tweet-2118641103071273016',
                    content: {
                      itemContent: {
                        tweet_results: {
                          result: {
                            __typename: 'TweetWithVisibilityResults',
                            tweet: {
                              rest_id: '2118641103071273016',
                              core: {
                                user_results: {
                                  result: {
                                    rest_id: '9001122334455667788',
                                    core: {
                                      screen_name: 'mimmi_sak',
                                      name: 'Sak C109',
                                    },
                                    avatar: {
                                      image_url:
                                        'https://pbs.twimg.com/profile_images/1/avatar.jpg',
                                    },
                                  },
                                },
                              },
                              note_tweet: {
                                note_tweet_results: {
                                  result: {
                                    text: '長文ノートツイート本文\n2行目',
                                  },
                                },
                              },
                              legacy: {
                                id_str: '2118641103071273016',
                                full_text: 'truncated text...',
                                created_at: 'Fri Nov 06 09:46:16 +0000 2026',
                                self_thread: {
                                  id_str: '2118641103071273016',
                                },
                                extended_entities: {
                                  media: [
                                    {
                                      type: 'photo',
                                      media_url_https:
                                        'https://pbs.twimg.com/media/abc.jpg',
                                      original_info: {
                                        width: 1200,
                                        height: 1600,
                                      },
                                    },
                                    {
                                      type: 'video',
                                      media_url_https:
                                        'https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/poster.jpg',
                                      video_info: {
                                        duration_millis: 15200,
                                        variants: [
                                          {
                                            content_type:
                                              'application/x-mpegURL',
                                            url: 'https://video.twimg.com/playlist.m3u8',
                                          },
                                          {
                                            bitrate: 632000,
                                            content_type: 'video/mp4',
                                            url: 'https://video.twimg.com/low.mp4',
                                          },
                                          {
                                            bitrate: 2176000,
                                            content_type: 'video/mp4',
                                            url: 'https://video.twimg.com/high.mp4',
                                          },
                                        ],
                                      },
                                    },
                                  ],
                                },
                              },
                              quoted_status_result: {
                                result: {
                                  rest_id: '2118000000000000001',
                                  core: {
                                    user_results: {
                                      result: {
                                        rest_id: '777',
                                        legacy: {
                                          screen_name: 'quoted_user',
                                          name: 'Quoted Author',
                                        },
                                      },
                                    },
                                  },
                                  legacy: {
                                    id_str: '2118000000000000001',
                                    full_text: '引用元の本文です',
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                  {
                    entryId: 'tweet-tombstone',
                    content: {
                      itemContent: {
                        tweet_results: {
                          result: {
                            __typename: 'TweetTombstone',
                          },
                        },
                      },
                    },
                  },
                ],
              },
            ],
          },
        },
      },
    };

    const tweets = parseBookmarksResponse(samplePayload, 1700000000000);
    expect(tweets).toHaveLength(1);

    const t = tweets[0];
    expect(t.id).toBe('2118641103071273016');
    expect(typeof t.id).toBe('string');
    expect(t.author).toEqual({
      id: '9001122334455667788',
      handle: 'mimmi_sak',
      name: 'Sak C109',
      avatarUrl: 'https://pbs.twimg.com/profile_images/1/avatar.jpg',
    });
    expect(t.text).toBe('長文ノートツイート本文\n2行目');
    expect(t.hasThread).toBe(true);
    expect(t.hasMedia).toBe(true);
    expect(t.media).toHaveLength(2);
    expect(t.media[0]).toMatchObject({
      index: 0,
      type: 'photo',
      url: 'https://pbs.twimg.com/media/abc.jpg?name=orig',
      thumbnailUrl: 'https://pbs.twimg.com/media/abc.jpg',
      width: 1200,
      height: 1600,
    });
    expect(t.media[1]).toMatchObject({
      index: 1,
      type: 'video',
      url: 'https://video.twimg.com/high.mp4',
      thumbnailUrl:
        'https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/poster.jpg',
      durationMs: 15200,
    });
    expect(t.quotedPost).toEqual({
      id: '2118000000000000001',
      authorName: 'Quoted Author',
      authorHandle: 'quoted_user',
      text: '引用元の本文です',
      url: 'https://x.com/quoted_user/status/2118000000000000001',
    });
  });

  it('extracts account from Viewer GraphQL and __INITIAL_STATE__', () => {
    const viewerJson = {
      data: {
        viewer: {
          user_results: {
            result: {
              rest_id: '123456789012345678',
              core: {
                screen_name: 'viewer_handle',
                name: 'Viewer Name',
              },
              avatar: {
                image_url: 'https://pbs.twimg.com/profile_images/v/a.jpg',
              },
            },
          },
        },
      },
    };

    const fromViewer = extractAccountFromGraphQL(viewerJson, 12345);
    expect(fromViewer).toEqual({
      id: '123456789012345678',
      handle: 'viewer_handle',
      name: 'Viewer Name',
      avatarUrl: 'https://pbs.twimg.com/profile_images/v/a.jpg',
      lastSyncedAt: 12345,
    });

    const initialState = {
      session: { user_id: '987654321' },
      entities: {
        users: {
          entities: {
            '987654321': {
              screen_name: 'init_user',
              name: 'Init User',
              profile_image_url_https: 'https://pbs.twimg.com/init.jpg',
            },
          },
        },
      },
    };

    const fromInit = extractAccountFromInitialState(initialState, 67890);
    expect(fromInit).toEqual({
      id: '987654321',
      handle: 'init_user',
      name: 'Init User',
      avatarUrl: 'https://pbs.twimg.com/init.jpg',
      lastSyncedAt: 67890,
    });
  });

  it('extracts entry.sortIndex via parseBookmarksEntries and estimates valid timestamps', () => {
    const payload = {
      data: {
        bookmark_timeline_v2: {
          timeline: {
            instructions: [
              {
                type: 'TimelineAddEntries',
                entries: [
                  {
                    entryId: 'tweet-2118641103071273016',
                    sortIndex: '2119000000000000000',
                    content: {
                      itemContent: {
                        tweet_results: {
                          result: {
                            rest_id: '2118641103071273016',
                            core: {
                              user_results: {
                                result: {
                                  rest_id: '10',
                                  core: { screen_name: 'alice', name: 'Alice' },
                                },
                              },
                            },
                            legacy: {
                              id_str: '2118641103071273016',
                              full_text: 'entry 1',
                              created_at: 'Fri Nov 06 09:46:16 +0000 2026',
                            },
                          },
                        },
                      },
                    },
                  },
                  {
                    entryId: 'tweet-2118641103071273010',
                    sortIndex: '2118500000000000000',
                    content: {
                      itemContent: {
                        tweet_results: {
                          result: {
                            rest_id: '2118641103071273010',
                            core: {
                              user_results: {
                                result: {
                                  rest_id: '11',
                                  core: { screen_name: 'bob', name: 'Bob' },
                                },
                              },
                            },
                            legacy: {
                              id_str: '2118641103071273010',
                              full_text: 'entry 2',
                              created_at: 'Fri Nov 06 09:46:16 +0000 2026',
                            },
                          },
                        },
                      },
                    },
                  },
                ],
              },
            ],
          },
        },
      },
    };

    const entries = parseBookmarksEntries(payload, 1794000000000);
    expect(entries).toHaveLength(2);
    expect(entries[0].tweet.id).toBe('2118641103071273016');
    expect(entries[0].sortIndex).toBe('2119000000000000000');
    expect(entries[1].sortIndex).toBe('2118500000000000000');

    const estimated = estimateTimestampFromSortIndex(
      '2119000000000000000',
      Date.UTC(2026, 11, 1),
    );
    expect(estimated).not.toBeNull();
    expect(estimated!).toBeGreaterThan(Date.UTC(2025, 0, 1));

    expect(estimateTimestampFromSortIndex('12345')).toBeNull();
    expect(estimateTimestampFromSortIndex('not-a-number')).toBeNull();
    expect(estimateTimestampFromSortIndex('99999999999999999999', 1700000000000)).toBeNull();
  });

  it('expands t.co short URLs to expanded_url and strips media/trailing quote t.co URLs', () => {
    const payload = {
      data: {
        bookmark_timeline_v2: {
          timeline: {
            instructions: [
              {
                type: 'TimelineAddEntries',
                entries: [
                  {
                    entryId: 'tweet-2119000000000000001',
                    content: {
                      itemContent: {
                        tweet_results: {
                          result: {
                            rest_id: '2119000000000000001',
                            core: {
                              user_results: {
                                result: {
                                  rest_id: '10',
                                  core: { screen_name: 'alice', name: 'Alice' },
                                },
                              },
                            },
                            legacy: {
                              id_str: '2119000000000000001',
                              full_text:
                                '参考リンクはこちら https://t.co/abc123 詳細を見てね https://t.co/media1 https://t.co/quote1',
                              created_at: 'Fri Nov 06 09:46:16 +0000 2026',
                              entities: {
                                urls: [
                                  {
                                    url: 'https://t.co/abc123',
                                    expanded_url: 'https://example.com/article?id=1',
                                  },
                                  {
                                    url: 'https://t.co/quote1',
                                    expanded_url:
                                      'https://x.com/quoted_user/status/2118000000000000099',
                                  },
                                ],
                              },
                              extended_entities: {
                                media: [
                                  {
                                    type: 'photo',
                                    url: 'https://t.co/media1',
                                    media_url_https: 'https://pbs.twimg.com/media/m1.jpg',
                                  },
                                ],
                              },
                            },
                            quoted_status_result: {
                              result: {
                                rest_id: '2118000000000000099',
                                core: {
                                  user_results: {
                                    result: {
                                      rest_id: '20',
                                      core: {
                                        screen_name: 'quoted_user',
                                        name: 'Quoted User',
                                      },
                                    },
                                  },
                                },
                                legacy: {
                                  id_str: '2118000000000000099',
                                  full_text: '引用元のURL https://t.co/qurl https://t.co/qmedia1',
                                  entities: {
                                    urls: [
                                      {
                                        url: 'https://t.co/qurl',
                                        expanded_url: 'https://example.org/docs',
                                      },
                                    ],
                                  },
                                  extended_entities: {
                                    media: [
                                      {
                                        type: 'photo',
                                        url: 'https://t.co/qmedia1',
                                        media_url_https: 'https://pbs.twimg.com/media/qm1.jpg',
                                        original_info: {
                                          width: 800,
                                          height: 800,
                                        },
                                      },
                                    ],
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                  {
                    entryId: 'tweet-2119000000000000002',
                    content: {
                      itemContent: {
                        tweet_results: {
                          result: {
                            rest_id: '2119000000000000002',
                            core: {
                              user_results: {
                                result: {
                                  rest_id: '11',
                                  core: { screen_name: 'bob', name: 'Bob' },
                                },
                              },
                            },
                            note_tweet: {
                              note_tweet_results: {
                                result: {
                                  text: '長文ポスト https://t.co/notelink ここまで',
                                  entity_set: {
                                    urls: [
                                      {
                                        url: 'https://t.co/notelink',
                                        expanded_url: 'https://example.net/note-guide',
                                      },
                                    ],
                                  },
                                },
                              },
                            },
                            legacy: {
                              id_str: '2119000000000000002',
                              full_text: '長文ポスト...',
                              created_at: 'Fri Nov 06 09:46:16 +0000 2026',
                            },
                          },
                        },
                      },
                    },
                  },
                ],
              },
            ],
          },
        },
      },
    };

    const tweets = parseBookmarksResponse(payload, 1794000000000);
    expect(tweets).toHaveLength(2);
    expect(tweets[0].text).toBe(
      '参考リンクはこちら https://example.com/article?id=1 詳細を見てね',
    );
    expect(tweets[0].quotedPost?.text).toBe(
      '引用元のURL https://example.org/docs',
    );
    expect(tweets[0].quotedPost?.media).toEqual([
      {
        index: 0,
        type: 'photo',
        url: 'https://pbs.twimg.com/media/qm1.jpg?name=orig',
        thumbnailUrl: 'https://pbs.twimg.com/media/qm1.jpg',
        width: 800,
        height: 800,
      },
    ]);
    expect(tweets[1].text).toBe(
      '長文ポスト https://example.net/note-guide ここまで',
    );
  });

  it('recognizes /i/bookmarks and exact /i/history while excluding /i/history subpaths', () => {
    expect(isBookmarksPagePath('/i/bookmarks')).toBe(true);
    expect(isBookmarksPagePath('/i/bookmarks/all')).toBe(true);
    expect(isBookmarksPagePath('/i/history')).toBe(true);
    expect(isBookmarksPagePath('/i/history/')).toBe(true);
    expect(isBookmarksPagePath('/i/history/bookmarks')).toBe(false);
    expect(isBookmarksPagePath('/i/history/likes')).toBe(false);
    expect(isBookmarksPagePath('/i/history/likes/123')).toBe(false);
    expect(isBookmarksPagePath('/home')).toBe(false);
  });

  it('detects new X 2026 SSR and V2 GraphQL URLs and payloads', () => {
    expect(isBookmarksGraphQLUrl('ssr://bookmarks')).toBe(true);
    expect(isBookmarksGraphQLUrl('/graphql/abc123/bookmarksQuery?variables=%7B%7D')).toBe(true);
    expect(isBookmarksGraphQLUrl('/graphql/abc123/CreateBookmark')).toBe(false);
    expect(isViewerGraphQLUrl('ssr://viewer')).toBe(true);
    expect(isViewerGraphQLUrl('/graphql/abc123/earlyActiveUserRequestQuery?variables=%7B%7D')).toBe(true);
    expect(
      hasBookmarksTimelinePayload({
        data: { bookmark_timeline_v2: { timeline: { instructions: [] } } },
      }),
    ).toBe(true);
    expect(
      hasBookmarksTimelinePayload({
        data: { viewer_v2: { bookmark_timeline: { timeline: { instructions: [] } } } },
      }),
    ).toBe(true);
    expect(hasBookmarksTimelinePayload({ data: { home: {} } })).toBe(false);
  });

  it('parses X 2026 V2 GraphQL tweets (details, media_entities2, quoted_tweet_results, no legacy)', () => {
    const payload = {
      data: {
        bookmark_timeline_v2: {
          timeline: {
            instructions: [
              {
                type: 'TimelineAddEntries',
                entries: [
                  {
                    entryId: 'tweet-2135599673419366457',
                    sortIndex: '2135599673419366457',
                    content: {
                      itemContent: {
                        tweet_results: {
                          result: {
                            __typename: 'Tweet',
                            rest_id: '2135599673419366457',
                            core: {
                              user_results: {
                                result: {
                                  rest_id: '9001',
                                  core: {
                                    screen_name: 'new_x_user',
                                    name: 'New X User',
                                  },
                                  avatar: {
                                    image_url: 'https://pbs.twimg.com/media/qm1.jpg',
                                  },
                                },
                              },
                            },
                            details: {
                              full_text: '新版Xスキーマのテスト投稿です',
                              created_at_ms: 1798000000000,
                            },
                            media_entities2: [
                              {
                                type: 'photo',
                                media_url_https: 'https://pbs.twimg.com/media/qm1.jpg',
                                original_info: { width: 1200, height: 900 },
                              },
                            ],
                            reply_to_user_results: {
                              result: {
                                rest_id: '9001',
                                core: { screen_name: 'new_x_user', name: 'New X User' },
                              },
                            },
                            quoted_tweet_results: {
                              result: {
                                __typename: 'Tweet',
                                rest_id: '2135500000000000001',
                                core: {
                                  user_results: {
                                    result: {
                                      rest_id: '9002',
                                      core: { screen_name: 'quoted_author', name: 'Quoted Author' },
                                    },
                                  },
                                },
                                details: {
                                  full_text: '引用元の新スキーマ本文',
                                  created_at_ms: 1797990000000,
                                },
                                media_entities2: [
                                  {
                                    type: 'photo',
                                    media_url_https: 'https://pbs.twimg.com/media/qm1.jpg',
                                    original_info: { width: 600, height: 600 },
                                  },
                                ],
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                ],
              },
            ],
          },
        },
      },
    };

    const tweets = parseBookmarksResponse(payload, 1798010000000);
    expect(tweets).toHaveLength(1);
    expect(tweets[0].id).toBe('2135599673419366457');
    expect(tweets[0].author.handle).toBe('new_x_user');
    expect(tweets[0].text).toBe('新版Xスキーマのテスト投稿です');
    expect(tweets[0].createdAt).toBe(1798000000000);
    expect(tweets[0].hasThread).toBe(true);
    expect(tweets[0].media).toEqual([
      {
        index: 0,
        type: 'photo',
        url: 'https://pbs.twimg.com/media/qm1.jpg?name=orig',
        thumbnailUrl: 'https://pbs.twimg.com/media/qm1.jpg',
        width: 1200,
        height: 900,
      },
    ]);
    expect(tweets[0].quotedPost).toMatchObject({
      id: '2135500000000000001',
      authorHandle: 'quoted_author',
      text: '引用元の新スキーマ本文',
    });
    expect(tweets[0].quotedPost?.media).toHaveLength(1);
  });

  it('parses instructions keyed by __typename with snake_case fields and falls back recursively without duplicating quotes', () => {
    const typenamePayload = {
      data: {
        bookmark_timeline_v2: {
          timeline: {
            instructions: [
              {
                __typename: 'TimelineAddEntries',
                entries: [
                  {
                    entry_id: 'tweet-2135600000000000010',
                    sort_index: '2135600000000000010',
                    content: {
                      item_content: {
                        tweet_results: {
                          result: {
                            __typename: 'Tweet',
                            rest_id: '2135600000000000010',
                            core: {
                              user_results: {
                                result: {
                                  rest_id: '9100',
                                  core: {
                                    screen_name: 'relay_user',
                                    name: 'Relay User',
                                  },
                                },
                              },
                            },
                            details: {
                              full_text: '__typename形式のブックマーク',
                              created_at_ms: 1798020000000,
                            },
                          },
                        },
                      },
                    },
                  },
                ],
              },
            ],
          },
        },
      },
    };

    const parsed = parseBookmarksEntries(typenamePayload, 1798030000000);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].tweet.id).toBe('2135600000000000010');
    expect(parsed[0].sortIndex).toBe('2135600000000000010');

    const relayFallbackPayload = {
      data: {
        bookmark_timeline_v2: {
          edges: [
            {
              node: {
                __typename: 'Tweet',
                rest_id: '2135600000000000020',
                core: {
                  user_results: {
                    result: {
                      rest_id: '9200',
                      core: { screen_name: 'edge_user', name: 'Edge User' },
                    },
                  },
                },
                details: {
                  full_text: 'フォールバック抽出テスト',
                  created_at_ms: 1798025000000,
                },
                quoted_tweet_results: {
                  result: {
                    __typename: 'Tweet',
                    rest_id: '2135600000000000021',
                    core: {
                      user_results: {
                        result: {
                          rest_id: '9201',
                          core: { screen_name: 'quote_only', name: 'Quote Only' },
                        },
                      },
                    },
                    details: {
                      full_text: '引用元のみ（トップレベルに重複させない）',
                      created_at_ms: 1798024000000,
                    },
                  },
                },
              },
            },
          ],
        },
      },
    };

    const fallbackTweets = parseBookmarksResponse(
      relayFallbackPayload,
      1798030000000,
    );
    expect(fallbackTweets).toHaveLength(1);
    expect(fallbackTweets[0].id).toBe('2135600000000000020');
    expect(fallbackTweets[0].quotedPost?.id).toBe('2135600000000000021');
  });

  it('parses single raw GraphQL tweets and distinguishes real video URLs from thumbnail posters', () => {
    const rawTweetResultResponse = {
      data: {
        tweetResult: {
          result: {
            __typename: 'Tweet',
            rest_id: '2199000000000000001',
            core: {
              user_results: {
                result: {
                  rest_id: '777001',
                  core: { screen_name: 'video_author', name: 'Video Author' },
                },
              },
            },
            legacy: {
              id_str: '2199000000000000001',
              full_text: '動画つきポスト',
              created_at: 'Fri Nov 06 09:46:16 +0000 2026',
              extended_entities: {
                media: [
                  {
                    type: 'video',
                    media_url_https:
                      'https://pbs.twimg.com/ext_tw_video_thumb/1/img/thumb.jpg',
                    video_info: {
                      duration_millis: 8000,
                      variants: [
                        {
                          content_type: 'video/mp4',
                          url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/640x360/low.mp4',
                        },
                        {
                          content_type: 'video/mp4',
                          url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/1280x720/hd.mp4',
                        },
                      ],
                    },
                  },
                ],
              },
            },
          },
        },
      },
    };

    const parsed = parseTweetFromRawGraphQL(
      rawTweetResultResponse,
      '2199000000000000001',
    );
    expect(parsed).not.toBeNull();
    expect(parsed!.media[0].type).toBe('video');
    expect(parsed!.media[0].url).toBe(
      'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/1280x720/hd.mp4',
    );
    expect(isPlayableVideoUrl(parsed!.media[0].url)).toBe(true);
    expect(isPlayableVideoUrl(parsed!.media[0].thumbnailUrl)).toBe(false);
    expect(isPlayableVideoUrl('blob:https://x.com/abc')).toBe(false);
    expect(isTweetEntityIncomplete(parsed!)).toBe(false);

    // サムネのみの動画や仮アカウントIDのツイートは不完全と判定される
    expect(
      isTweetEntityIncomplete({
        ...parsed!,
        media: [
          {
            index: 0,
            type: 'video',
            url: '',
            thumbnailUrl: 'https://pbs.twimg.com/ext_tw_video_thumb/1/img/thumb.jpg',
          },
        ],
      }),
    ).toBe(true);
  });
});
