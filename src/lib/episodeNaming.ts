import type { Episode } from '../components/workspace/types';
import { supabase } from './supabase';
import { safeGetItem, safeSetItem } from './safeStorage';

export type EpisodeNumberingMode = 'count' | 'start';

export interface EpisodeNamingConfig {
  enabled: boolean;
  numberingMode: EpisodeNumberingMode;
  startNumber: number;
  template: string;
}

export const DEFAULT_EPISODE_TITLE_FALLBACK = '새 문서';
export const MIN_EPISODE_START_NUMBER = 1;
export const MAX_EPISODE_START_NUMBER = 99999;
export const MAX_EPISODE_TEMPLATE_LENGTH = 60;

export const DEFAULT_EPISODE_NAMING_CONFIG: EpisodeNamingConfig = {
  enabled: true,
  numberingMode: 'count',
  startNumber: 1,
  template: '제 {n}회차',
};

export const EPISODE_NAMING_TEMPLATE_PRESETS: ReadonlyArray<{
  label: string;
  template: string;
}> = [
  { label: '제 n회차', template: '제 {n}회차' },
  { label: 'n회차', template: '{n}회차' },
  { label: 'n', template: '{n}' },
];

export const EPISODE_NAMING_CHANGED_EVENT = 'novelflow:episode-naming-changed';

export interface EpisodeNamingChangedDetail {
  userId: string | null;
  config: EpisodeNamingConfig;
}

const STORAGE_KEY_PREFIX = 'novelflow_episode_naming_config';

function getStorageKey(userId?: string | null): string {
  return userId ? `${STORAGE_KEY_PREFIX}_${userId}` : STORAGE_KEY_PREFIX;
}

export function sanitizeEpisodeNamingConfig(raw: unknown): EpisodeNamingConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_EPISODE_NAMING_CONFIG };
  }

  const obj = raw as Record<string, unknown>;
  const enabled =
    typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_EPISODE_NAMING_CONFIG.enabled;
  const numberingMode: EpisodeNumberingMode =
    obj.numberingMode === 'start' ? 'start' : 'count';

  let startNumber = DEFAULT_EPISODE_NAMING_CONFIG.startNumber;
  if (typeof obj.startNumber === 'number' && Number.isFinite(obj.startNumber)) {
    startNumber = Math.min(
      MAX_EPISODE_START_NUMBER,
      Math.max(MIN_EPISODE_START_NUMBER, Math.floor(obj.startNumber))
    );
  } else if (typeof obj.startNumber === 'string' && obj.startNumber.trim() !== '') {
    const parsed = parseInt(obj.startNumber.trim(), 10);
    if (Number.isFinite(parsed)) {
      startNumber = Math.min(
        MAX_EPISODE_START_NUMBER,
        Math.max(MIN_EPISODE_START_NUMBER, parsed)
      );
    }
  }

  const rawTemplate =
    typeof obj.template === 'string'
      ? obj.template.slice(0, MAX_EPISODE_TEMPLATE_LENGTH)
      : '';
  const template =
    rawTemplate.trim().length > 0 ? rawTemplate : DEFAULT_EPISODE_NAMING_CONFIG.template;

  return {
    enabled,
    numberingMode,
    startNumber,
    template,
  };
}

export function formatEpisodeTitleFromTemplate(template: string, episodeNumber: number): string {
  const safeTemplate =
    template && template.trim().length > 0
      ? template.slice(0, MAX_EPISODE_TEMPLATE_LENGTH)
      : DEFAULT_EPISODE_NAMING_CONFIG.template;
  const safeNumber = Math.min(
    MAX_EPISODE_START_NUMBER,
    Math.max(MIN_EPISODE_START_NUMBER, Math.floor(episodeNumber))
  );
  const formatted = safeTemplate.replace(/\{n\}/g, String(safeNumber)).trim();
  return formatted || DEFAULT_EPISODE_TITLE_FALLBACK;
}

export function getNextEpisodeNumber(
  episodes: Pick<Episode, 'isFolder' | 'deletedAt'>[],
  config: EpisodeNamingConfig
): number {
  if (config.numberingMode === 'start') {
    return Math.min(
      MAX_EPISODE_START_NUMBER,
      Math.max(MIN_EPISODE_START_NUMBER, Math.floor(config.startNumber))
    );
  }
  const activeDocCount = episodes.filter(ep => !ep.isFolder && !ep.deletedAt).length;
  return activeDocCount + 1;
}

export function previewNextEpisodeTitle(
  episodes: Pick<Episode, 'isFolder' | 'deletedAt'>[],
  config: EpisodeNamingConfig
): string {
  const sanitized = sanitizeEpisodeNamingConfig(config);
  if (!sanitized.enabled) {
    return DEFAULT_EPISODE_TITLE_FALLBACK;
  }
  const nextNumber = getNextEpisodeNumber(episodes, sanitized);
  return formatEpisodeTitleFromTemplate(sanitized.template, nextNumber);
}

export function resolveNextEpisodeTitle(
  episodes: Pick<Episode, 'isFolder' | 'deletedAt'>[],
  config: EpisodeNamingConfig
): {
  title: string;
  nextConfig: EpisodeNamingConfig;
  shouldPersistConfig: boolean;
} {
  const sanitized = sanitizeEpisodeNamingConfig(config);
  if (!sanitized.enabled) {
    return {
      title: DEFAULT_EPISODE_TITLE_FALLBACK,
      nextConfig: sanitized,
      shouldPersistConfig: false,
    };
  }

  const nextNumber = getNextEpisodeNumber(episodes, sanitized);
  const title = formatEpisodeTitleFromTemplate(sanitized.template, nextNumber);

  if (sanitized.numberingMode === 'start') {
    const incremented = Math.min(MAX_EPISODE_START_NUMBER, nextNumber + 1);
    return {
      title,
      nextConfig: {
        ...sanitized,
        startNumber: incremented,
      },
      shouldPersistConfig: incremented !== sanitized.startNumber,
    };
  }

  return {
    title,
    nextConfig: sanitized,
    shouldPersistConfig: false,
  };
}

export function readCachedEpisodeNamingConfig(userId?: string | null): EpisodeNamingConfig {
  const saved = safeGetItem(getStorageKey(userId));
  if (!saved) {
    return { ...DEFAULT_EPISODE_NAMING_CONFIG };
  }
  try {
    return sanitizeEpisodeNamingConfig(JSON.parse(saved));
  } catch {
    return { ...DEFAULT_EPISODE_NAMING_CONFIG };
  }
}

export function writeCachedEpisodeNamingConfig(
  config: EpisodeNamingConfig,
  userId?: string | null
): EpisodeNamingConfig {
  const sanitized = sanitizeEpisodeNamingConfig(config);
  safeSetItem(getStorageKey(userId), JSON.stringify(sanitized));
  return sanitized;
}

export function emitEpisodeNamingChanged(
  config: EpisodeNamingConfig,
  userId: string | null
): void {
  if (typeof window === 'undefined') return;
  const detail: EpisodeNamingChangedDetail = { userId, config };
  window.dispatchEvent(new CustomEvent(EPISODE_NAMING_CHANGED_EVENT, { detail }));
}

let dbSaveQueue: Promise<void> = Promise.resolve();
const hydratedUserIds = new Set<string>();
const inFlightFetches: { [userId: string]: Promise<EpisodeNamingConfig> | undefined } = {};

export function hasHydratedEpisodeNamingConfig(userId: string | null): boolean {
  return Boolean(userId && hydratedUserIds.has(userId));
}

export async function fetchUserEpisodeNamingConfig(
  userId: string,
  options?: { force?: boolean }
): Promise<EpisodeNamingConfig> {
  if (!userId) {
    return { ...DEFAULT_EPISODE_NAMING_CONFIG };
  }

  const existingPromise = inFlightFetches[userId];
  if (existingPromise && !options?.force) {
    return existingPromise;
  }

  const task = (async () => {
    try {
      const { data, error } = await supabase
        .from('user_settings')
        .select('episode_naming_config')
        .eq('user_id', userId)
        .maybeSingle();

      if (error) {
        console.error('Failed to fetch user_settings episode_naming_config:', error);
        return readCachedEpisodeNamingConfig(userId);
      }

      hydratedUserIds.add(userId);

      if (data && data.episode_naming_config !== undefined && data.episode_naming_config !== null) {
        const sanitized = writeCachedEpisodeNamingConfig(
          sanitizeEpisodeNamingConfig(data.episode_naming_config),
          userId
        );
        emitEpisodeNamingChanged(sanitized, userId);
        return sanitized;
      }

      return readCachedEpisodeNamingConfig(userId);
    } catch (err) {
      console.error('Failed to fetch user_settings episode_naming_config:', err);
      return readCachedEpisodeNamingConfig(userId);
    }
  })();

  inFlightFetches[userId] = task;
  void task.finally(() => {
    if (inFlightFetches[userId] === task) {
      delete inFlightFetches[userId];
    }
  });
  return task;
}

export function saveUserEpisodeNamingConfig(
  userId: string | null,
  config: EpisodeNamingConfig
): Promise<{ ok: boolean; config: EpisodeNamingConfig; error?: unknown }> {
  const sanitized = writeCachedEpisodeNamingConfig(config, userId);
  emitEpisodeNamingChanged(sanitized, userId);

  if (!userId) {
    return Promise.resolve({ ok: true, config: sanitized });
  }

  hydratedUserIds.add(userId);

  return new Promise(resolve => {
    dbSaveQueue = dbSaveQueue
      .then(async () => {
        try {
          const { error } = await supabase.from('user_settings').upsert(
            {
              user_id: userId,
              episode_naming_config: sanitized,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'user_id' }
          );
          if (error) {
            console.error('Failed to save user_settings episode_naming_config:', error);
            resolve({ ok: false, config: sanitized, error });
            return;
          }
          resolve({ ok: true, config: sanitized });
        } catch (err) {
          console.error('Failed to save user_settings episode_naming_config:', err);
          resolve({ ok: false, config: sanitized, error: err });
        }
      });
  });
}
