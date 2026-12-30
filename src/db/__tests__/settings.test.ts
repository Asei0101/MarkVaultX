import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applySyncedSettings,
  DEFAULT_APP_SETTINGS,
  DEFAULT_CARD_HOVER_ACTIONS,
  extractSyncableSettings,
  getAppSettings,
  getSettingsUpdatedAt,
  getTutorialCompleted,
  normalizeHoverActionOrder,
  saveAppSettings,
  setTutorialCompleted,
} from '../settings';
import type { AppSettings } from '../../types';

describe('settings', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it('normalizes hover action order keeping uniqueness and all default items', () => {
    expect(
      normalizeHoverActionOrder(['detail', 'download', 'detail']),
    ).toEqual([
      'detail',
      'download',
      'reviewed',
      'vault',
      'comiket',
      'archive',
      'hide',
      'open_x',
    ]);

    expect(normalizeHoverActionOrder(undefined, ['open_x', 'hide'])).toEqual([
      'open_x',
      'hide',
      'reviewed',
      'download',
      'vault',
      'comiket',
      'archive',
      'detail',
    ]);

    expect(normalizeHoverActionOrder(undefined, undefined)).toEqual(
      DEFAULT_CARD_HOVER_ACTIONS,
    );
  });

  it('provides expected defaults for sound, month headers, tag filter mode, vault badge, folder sync, and org sort modes', async () => {
    const settings = await getAppSettings();
    expect(settings.cardHoverVideoSound).toBe(true);
    expect(settings.lightboxShowThumbnails).toBe(true);
    expect(settings.showMonthHeaders).toBe(true);
    expect(settings.cardAlwaysShowVaultBadge).toBe(false);
    expect(settings.tagFilterMode).toBe('and');
    expect(settings.folderSortMode).toBe('custom');
    expect(settings.tagSortMode).toBe('custom');
    expect(settings.reviewedScope).toBe('shared');
    expect(settings.folderSync).toEqual({
      enabled: false,
      includeVaultMedia: false,
      autoSyncOnOpen: true,
      lastSyncedAt: null,
      folderName: '',
    });
    expect(DEFAULT_APP_SETTINGS.tagFilterMode).toBe('and');
    expect(DEFAULT_APP_SETTINGS.reviewedScope).toBe('shared');
    expect(DEFAULT_APP_SETTINGS.deleteFromXOnRemove).toBe(false);
    expect(settings.deleteFromXOnRemove).toBe(false);
    expect(DEFAULT_APP_SETTINGS.showBadgesOnX).toBe(true);
    expect(settings.showBadgesOnX).toBe(true);
  });

  it('extracts and applies synced settings while preserving local folderSync', async () => {
    let memSettings: AppSettings = structuredClone({
      ...DEFAULT_APP_SETTINGS,
      folderSync: {
        enabled: true,
        includeVaultMedia: false,
        autoSyncOnOpen: true,
        lastSyncedAt: 123456,
        folderName: 'MySyncFolder',
      },
    });
    const getFn = async () => memSettings;
    const saveFn = async (partial: Partial<AppSettings>) => {
      memSettings = { ...memSettings, ...partial };
      return memSettings;
    };

    const syncable = extractSyncableSettings(memSettings);
    expect('folderSync' in syncable).toBe(false);

    const applied = await applySyncedSettings(
      {
        columnWidth: 'wide',
        cardAlwaysShowVaultBadge: true,
        swipeSlotsByAccount: {
          acc1: {
            left: { type: 'skip' },
            right: { type: 'archive' },
            up: { type: 'mark_reviewed' },
            down: { type: 'hide' },
          },
        },
      },
      { mode: 'merge', getFn, saveFn },
    );

    expect(applied.columnWidth).toBe('wide');
    expect(applied.cardAlwaysShowVaultBadge).toBe(true);
    expect(applied.swipeSlotsByAccount.acc1?.right).toEqual({
      type: 'archive',
    });
    expect(applied.folderSync).toEqual({
      enabled: true,
      includeVaultMedia: false,
      autoSyncOnOpen: true,
      lastSyncedAt: 123456,
      folderName: 'MySyncFolder',
    });

    const store: Record<string, unknown> = {};
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: async (key: string) => ({ [key]: store[key] }),
          set: async (obj: Record<string, unknown>) => {
            Object.assign(store, obj);
          },
          remove: async (key: string) => {
            delete store[key];
          },
        },
      },
    });

    await saveAppSettings({ columnWidth: 'narrow' });
    expect(await getSettingsUpdatedAt()).toBeGreaterThan(0);

    const beforeTs = await getSettingsUpdatedAt();
    await new Promise((r) => setTimeout(r, 5));
    await saveAppSettings({
      folderSync: {
        ...DEFAULT_APP_SETTINGS.folderSync,
        enabled: true,
        folderName: 'OnlySyncChanged',
      },
    });
    expect(await getSettingsUpdatedAt()).toBe(beforeTs);

    await saveAppSettings({ folderSortMode: 'recent', tagSortMode: 'recent' });
    const reloaded = await getAppSettings();
    expect(reloaded.folderSortMode).toBe('recent');
    expect(reloaded.tagSortMode).toBe('recent');

    await saveAppSettings({
      folderSortMode: 'by_folder' as unknown as AppSettings['folderSortMode'],
      tagSortMode: 'by_folder',
    });
    const reloadedByFolder = await getAppSettings();
    expect(reloadedByFolder.folderSortMode).toBe('custom');
    expect(reloadedByFolder.tagSortMode).toBe('by_folder');
  });

  it('tracks tutorial completion flag in storage', async () => {
    const store: Record<string, unknown> = {};
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: async (key: string) => ({ [key]: store[key] }),
          set: async (obj: Record<string, unknown>) => {
            Object.assign(store, obj);
          },
          remove: async (key: string) => {
            delete store[key];
          },
        },
      },
    });

    expect(await getTutorialCompleted()).toBe(false);
    await setTutorialCompleted(true);
    expect(await getTutorialCompleted()).toBe(true);
    await setTutorialCompleted(false);
    expect(await getTutorialCompleted()).toBe(false);
  });
});
