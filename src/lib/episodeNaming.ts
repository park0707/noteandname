import type { Episode } from '../components/workspace/types';
import { supabase } from './supabase';
import { safeGetItem, safeRemoveItem, safeSetItem } from './safeStorage';

export type EpisodeNumberingMode = 'count' | 'start';

export interface EpisodeNamingConfig {
  enabled: boolean;
  numberingMode: EpisodeNumberingMode;
  startNumber: number;
  projectStartNumbers?: { [projectId: string]: number };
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
const PENDING_SYNC_KEY_PREFIX = 'novelflow_episode_naming_pending';
const AUX_SYNC_WARNING_EVENT = 'novelflow:aux-sync-warning';

function getStorageKey(userId?: string | null): string {
  return userId ? `${STORAGE_KEY_PREFIX}_${userId}` : STORAGE_KEY_PREFIX;
}

function getPendingSyncKey(userId: string): string {
  return `${PENDING_SYNC_KEY_PREFIX}_${userId}`;
}

function notifyEpisodeNamingSyncFailure(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(AUX_SYNC_WARNING_EVENT, {
      detail: {
        domain: '회차 자동 제목',
        message:
          '다음 회차 번호 클라우드 동기화에 실패했습니다. (로컬에 보관 중 · 네트워크 상태를 확인해 주세요)',
      },
    })
  );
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

  let projectStartNumbers: { [projectId: string]: number } | undefined;
  if (
    obj.projectStartNumbers &&
    typeof obj.projectStartNumbers === 'object' &&
    !Array.isArray(obj.projectStartNumbers)
  ) {
    const cleaned: { [projectId: string]: number } = {};
    Object.entries(obj.projectStartNumbers as Record<string, unknown>).forEach(([pid, val]) => {
      if (!pid) return;
      const num =
        typeof val === 'number' && Number.isFinite(val)
          ? val
          : typeof val === 'string' && val.trim() !== ''
            ? parseInt(val.trim(), 10)
            : NaN;
      if (Number.isFinite(num)) {
        cleaned[pid] = Math.min(
          MAX_EPISODE_START_NUMBER,
          Math.max(MIN_EPISODE_START_NUMBER, Math.floor(num))
        );
      }
    });
    if (Object.keys(cleaned).length > 0) {
      projectStartNumbers = cleaned;
    }
  }

  return {
    enabled,
    numberingMode,
    startNumber,
    ...(projectStartNumbers ? { projectStartNumbers } : {}),
    template,
  };
}

export function getEffectiveStartNumber(
  config: EpisodeNamingConfig,
  projectId?: string | null
): number {
  const sanitized = sanitizeEpisodeNamingConfig(config);
  if (projectId) {
    const projectSpecific = sanitized.projectStartNumbers?.[projectId];
    return projectSpecific !== undefined ? projectSpecific : MIN_EPISODE_START_NUMBER;
  }
  return sanitized.startNumber;
}

export function withUpdatedStartNumber(
  config: EpisodeNamingConfig,
  nextNumber: number,
  projectId?: string | null
): EpisodeNamingConfig {
  const sanitized = sanitizeEpisodeNamingConfig(config);
  const clamped = Math.min(
    MAX_EPISODE_START_NUMBER,
    Math.max(MIN_EPISODE_START_NUMBER, Math.floor(nextNumber))
  );
  if (projectId) {
    return {
      ...sanitized,
      projectStartNumbers: {
        ...(sanitized.projectStartNumbers || {}),
        [projectId]: clamped,
      },
    };
  }
  return {
    ...sanitized,
    startNumber: clamped,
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
  config: EpisodeNamingConfig,
  projectId?: string | null
): number {
  if (config.numberingMode === 'start') {
    return getEffectiveStartNumber(config, projectId);
  }
  const activeDocCount = episodes.filter(ep => !ep.isFolder && !ep.deletedAt).length;
  return activeDocCount + 1;
}

export function previewNextEpisodeTitle(
  episodes: Pick<Episode, 'isFolder' | 'deletedAt'>[],
  config: EpisodeNamingConfig,
  projectId?: string | null
): string {
  const sanitized = sanitizeEpisodeNamingConfig(config);
  if (!sanitized.enabled) {
    return DEFAULT_EPISODE_TITLE_FALLBACK;
  }
  const nextNumber = getNextEpisodeNumber(episodes, sanitized, projectId);
  return formatEpisodeTitleFromTemplate(sanitized.template, nextNumber);
}

export function resolveNextEpisodeTitle(
  episodes: Pick<Episode, 'isFolder' | 'deletedAt'>[],
  config: EpisodeNamingConfig,
  projectId?: string | null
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

  const nextNumber = getNextEpisodeNumber(episodes, sanitized, projectId);
  const title = formatEpisodeTitleFromTemplate(sanitized.template, nextNumber);

  if (sanitized.numberingMode === 'start') {
    const incremented = Math.min(MAX_EPISODE_START_NUMBER, nextNumber + 1);
    const nextConfig = withUpdatedStartNumber(sanitized, incremented, projectId);
    const prevEffective = projectId
      ? sanitized.projectStartNumbers?.[projectId]
      : sanitized.startNumber;
    return {
      title,
      nextConfig,
      shouldPersistConfig: incremented !== prevEffective,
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
const pendingSyncUserIds = new Set<string>();
const saveSeqByUser: { [userId: string]: number } = {};
const inFlightFetches: { [userId: string]: Promise<EpisodeNamingConfig> | undefined } = {};

export function hasPendingEpisodeNamingSync(userId: string | null): boolean {
  if (!userId) return false;
  return pendingSyncUserIds.has(userId) || safeGetItem(getPendingSyncKey(userId)) === '1';
}

function markPendingEpisodeNamingSync(userId: string): void {
  pendingSyncUserIds.add(userId);
  safeSetItem(getPendingSyncKey(userId), '1');
}

function clearPendingEpisodeNamingSync(userId: string): void {
  pendingSyncUserIds.delete(userId);
  safeRemoveItem(getPendingSyncKey(userId));
}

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

  // DEF-704: 직전 DB 저장이 실패해 로컬에 미동기화 번호가 남아 있으면 서버 구값으로 덮어쓰지 않고 로컬 우선 보존
  if (hasPendingEpisodeNamingSync(userId)) {
    hydratedUserIds.add(userId);
    return readCachedEpisodeNamingConfig(userId);
  }

  const existingPromise = inFlightFetches[userId];
  if (existingPromise && !options?.force) {
    return existingPromise;
  }

  const startSeq = saveSeqByUser[userId] ?? 0;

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

      // 조회 도중 로컬 저장이 발생했거나 미동기화 상태가 되었으면 서버 구값으로 덮어쓰기 차단
      if (hasPendingEpisodeNamingSync(userId) || (saveSeqByUser[userId] ?? 0) !== startSeq) {
        return readCachedEpisodeNamingConfig(userId);
      }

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
  config: EpisodeNamingConfig,
  options?: { notifyOnError?: boolean }
): Promise<{ ok: boolean; config: EpisodeNamingConfig; error?: unknown }> {
  const sanitized = writeCachedEpisodeNamingConfig(config, userId);
  emitEpisodeNamingChanged(sanitized, userId);

  if (!userId) {
    return Promise.resolve({ ok: true, config: sanitized });
  }

  hydratedUserIds.add(userId);
  const mySeq = (saveSeqByUser[userId] ?? 0) + 1;
  saveSeqByUser[userId] = mySeq;
  markPendingEpisodeNamingSync(userId);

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
            if (options?.notifyOnError) {
              notifyEpisodeNamingSyncFailure();
            }
            resolve({ ok: false, config: sanitized, error });
            return;
          }
          if (saveSeqByUser[userId] === mySeq) {
            clearPendingEpisodeNamingSync(userId);
          }
          resolve({ ok: true, config: sanitized });
        } catch (err) {
          console.error('Failed to save user_settings episode_naming_config:', err);
          if (options?.notifyOnError) {
            notifyEpisodeNamingSyncFailure();
          }
          resolve({ ok: false, config: sanitized, error: err });
        }
      });
  });
}
