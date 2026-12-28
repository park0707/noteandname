import {
  safeSetItem,
  safeGetItem,
  safeRemoveItem,
  notifyStorageQuotaExceeded,
} from './safeStorage';
import type { Episode } from '../components/workspace/types';

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUUID(id: string | undefined | null): id is string {
  return typeof id === 'string' && UUID_REGEX.test(id);
}

export function ensureUUID(id: string): string {
  return isValidUUID(id) ? id : crypto.randomUUID();
}

// DEF-701: 손상된 localStorage 배열([null, 123] 등)에서 비정상 원소를 걸러내는 공용 shape 가드
export function filterValidObjectsWithStringId<T extends { id: string }>(raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is T =>
      Boolean(item) &&
      typeof item === 'object' &&
      !Array.isArray(item) &&
      typeof (item as { id?: unknown }).id === 'string'
  );
}

export interface DirtyEpisodeMetaEntry {
  updatedAt: string;
  title?: string;
}

export type DirtyEpisodesMetaMap = { [episodeId: string]: DirtyEpisodeMetaEntry };

export function getDirtyEpisodesKey(projectId: string): string {
  return `novelflow_episodes_dirty_${projectId}`;
}

export function getEpisodesDbSyncedKey(projectId: string): string {
  return `novelflow_episodes_db_synced_${projectId}`;
}

export function getEpisodesSyncedVersionsKey(projectId: string): string {
  return `novelflow_episodes_synced_versions_${projectId}`;
}

export function writeLocalOrWarn(key: string, value: string): boolean {
  const ok = safeSetItem(key, value);
  if (!ok) {
    notifyStorageQuotaExceeded(key);
  }
  return ok;
}

export function readSyncedEpisodeVersions(projectId: string): { [id: string]: string } {
  const raw = safeGetItem(getEpisodesSyncedVersionsKey(projectId));
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const result: { [id: string]: string } = {};
      Object.entries(parsed).forEach(([k, v]) => {
        if (typeof v === 'string' && v) {
          result[k] = v;
        }
      });
      return result;
    }
  } catch {
    // 손상된 버전 맵 무시
  }
  return {};
}

export function writeSyncedEpisodeVersions(
  projectId: string,
  versions: { [id: string]: string }
): void {
  const key = getEpisodesSyncedVersionsKey(projectId);
  if (Object.keys(versions).length === 0) {
    safeRemoveItem(key);
  } else {
    writeLocalOrWarn(key, JSON.stringify(versions));
  }
}

export function readDirtyEpisodesMeta(projectId: string): DirtyEpisodesMetaMap {
  const raw = safeGetItem(getDirtyEpisodesKey(projectId));
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as DirtyEpisodesMetaMap;
    }
  } catch {
    // 손상된 메타 무시
  }
  return {};
}

export function writeDirtyEpisodesMeta(projectId: string, nextMeta: DirtyEpisodesMetaMap): void {
  const key = getDirtyEpisodesKey(projectId);
  if (Object.keys(nextMeta).length === 0) {
    safeRemoveItem(key);
  } else {
    writeLocalOrWarn(key, JSON.stringify(nextMeta));
  }
}

export function markDirtyEpisodesMeta(projectId: string, entries: DirtyEpisodesMetaMap): void {
  if (Object.keys(entries).length === 0) return;
  const current = readDirtyEpisodesMeta(projectId);
  writeDirtyEpisodesMeta(projectId, { ...current, ...entries });
}

export function clearDirtyEpisodesMeta(projectId: string, idsToClear?: string[]): void {
  if (!idsToClear) {
    safeRemoveItem(getDirtyEpisodesKey(projectId));
    return;
  }
  if (idsToClear.length === 0) return;
  const current = readDirtyEpisodesMeta(projectId);
  let changed = false;
  idsToClear.forEach(id => {
    if (id in current) {
      delete current[id];
      changed = true;
    }
  });
  if (changed) {
    writeDirtyEpisodesMeta(projectId, current);
  }
}

export function isDifferentTimestamp(
  serverIso: string | null | undefined,
  knownIso: string | null | undefined
): boolean {
  if (!serverIso && !knownIso) return false;
  if (!serverIso || !knownIso) return true;
  const serverMs = Date.parse(serverIso);
  const knownMs = Date.parse(knownIso);
  if (!Number.isNaN(serverMs) && !Number.isNaN(knownMs)) {
    return serverMs !== knownMs;
  }
  return serverIso !== knownIso;
}

export function computeNextUpdatedAtIso(
  candidateIso: string | undefined,
  prevKnownIso: string | undefined
): string {
  const nowMs = Date.now();
  const candMs = candidateIso ? Date.parse(candidateIso) : NaN;
  let targetMs = !Number.isNaN(candMs) ? Math.max(candMs, nowMs) : nowMs;
  if (prevKnownIso) {
    const prevMs = Date.parse(prevKnownIso);
    if (!Number.isNaN(prevMs) && targetMs <= prevMs) {
      targetMs = prevMs + 10;
    }
  }
  return new Date(targetMs).toISOString();
}

export function dispatchEditorFlushSync(): boolean {
  if (typeof window === 'undefined') return false;
  const detail = { hadPending: false };
  window.dispatchEvent(new CustomEvent('novelflow:flush-editor-sync', { detail }));
  return detail.hadPending;
}

export function buildEpisodeFingerprint(ep: Episode, orderIdx: number): string {
  return JSON.stringify([
    ep.title,
    ep.content,
    ep.charCount || 0,
    ep.isFolder || false,
    ep.parentId || null,
    ep.orderIndex !== undefined ? ep.orderIndex : orderIdx,
    ep.storyYear ?? null,
    ep.storyTimeLabel || null,
    ep.aiAnalyzedHash || null,
  ]);
}

export function classifySupabaseSaveError(err: unknown): string {
  const record =
    err && typeof err === 'object'
      ? (err as { status?: number; code?: string; message?: string })
      : {};
  const msg =
    typeof record.message === 'string'
      ? record.message
      : err instanceof Error
        ? err.message
        : '';
  const status = record.status;
  const code = record.code;

  if (
    status === 401 ||
    status === 403 ||
    code === '42501' ||
    code === 'PGRST301' ||
    /jwt|token|expired|unauthorized|auth/i.test(msg)
  ) {
    return '로그인 세션이 만료되었거나 권한이 없습니다. 다시 로그인 후 시도해 주세요.';
  }
  if (
    (typeof navigator !== 'undefined' && !navigator.onLine) ||
    /failed to fetch|network|offline|load failed/i.test(msg)
  ) {
    return '오프라인 상태이거나 네트워크 오류로 서버 저장에 실패했습니다. (로컬 임시 보관 중)';
  }
  return '서버 저장 중 오류가 발생했습니다. 클릭하여 다시 시도해 주세요.';
}
