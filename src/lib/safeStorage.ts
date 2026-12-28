export const STORAGE_QUOTA_WARNING_EVENT = 'novelflow:storage-quota-exceeded';

let hasEmittedQuotaWarningInSession = false;

/**
 * localStorage 쓰기 실패(용량 포화 등) 시 세션당 1회 비침습 경고 이벤트를 발행합니다.
 */
export function notifyStorageQuotaExceeded(key?: string): void {
  if (hasEmittedQuotaWarningInSession) return;
  hasEmittedQuotaWarningInSession = true;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(STORAGE_QUOTA_WARNING_EVENT, { detail: { key } }));
  }
}

/**
 * localStorage 접근 시 QuotaExceededError / SecurityError 등으로
 * 상위 클라우드 동기화(Supabase)나 상태 갱신이 중단되지 않도록 격리하는 안전 래퍼.
 */
export function safeSetItem(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (err) {
    console.warn(`[safeStorage] Failed to write key "${key}":`, err);
    notifyStorageQuotaExceeded(key);
    return false;
  }
}

export function safeGetItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch (err) {
    console.warn(`[safeStorage] Failed to read key "${key}":`, err);
    return null;
  }
}

export function safeRemoveItem(key: string): boolean {
  try {
    localStorage.removeItem(key);
    return true;
  } catch (err) {
    console.warn(`[safeStorage] Failed to remove key "${key}":`, err);
    return false;
  }
}

const PRESERVED_UI_PREF_KEYS = new Set<string>([
  'novelflow_theme_mode',
  'novelflow_recent_fonts',
  'novelflow_uploaded_fonts',
]);

function isPreservedUiPreferenceKey(key: string): boolean {
  return PRESERVED_UI_PREF_KEYS.has(key) || key.startsWith('novelflow_editor_');
}

const PROJECT_OWNERS_KEY = 'novelflow_project_owners';
let memoryProjectOwners: { [projectId: string]: string } = {};

/**
 * SEC-02: 로그아웃 시 비민감 UI 설정(테마·에디터 폰트/간격/폭/맞춤법·업로드 폰트)을 제외한
 * 모든 사용자·작품 로컬 캐시 키(novelflow_*)를 일괄 정리합니다.
 */
export function clearUserLocalCache(): void {
  memoryProjectOwners = {};
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;
      if (key.startsWith('novelflow_') && !isPreservedUiPreferenceKey(key)) {
        keysToRemove.push(key);
      }
    }
    keysToRemove.forEach(key => {
      try {
        localStorage.removeItem(key);
      } catch {
        // 개별 키 삭제 실패 무시
      }
    });
  } catch (err) {
    console.warn('[safeStorage] Failed to clear user local cache:', err);
  }
}

function readProjectOwnersMap(): { [projectId: string]: string } {
  const result: { [projectId: string]: string } = { ...memoryProjectOwners };
  const raw = safeGetItem(PROJECT_OWNERS_KEY);
  if (!raw) return result;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      Object.entries(parsed).forEach(([pid, uid]) => {
        if (typeof pid === 'string' && typeof uid === 'string' && pid && uid) {
          if (!result[pid]) {
            result[pid] = uid;
          }
        }
      });
    }
  } catch {
    // 손상된 소유자 메타 무시
  }
  return result;
}

/**
 * SEC-01: 프로젝트 캐시의 소유자(userId) 매핑을 기록합니다.
 */
export function recordProjectOwners(userId: string, projectIds: string[]): void {
  if (!userId || projectIds.length === 0) return;
  const current = readProjectOwnersMap();
  let changed = false;
  projectIds.forEach(pid => {
    if (pid && current[pid] !== userId) {
      current[pid] = userId;
      memoryProjectOwners[pid] = userId;
      changed = true;
    } else if (pid) {
      memoryProjectOwners[pid] = userId;
    }
  });
  if (changed) {
    safeSetItem(PROJECT_OWNERS_KEY, JSON.stringify(current));
  }
}

/**
 * SEC-01: 프로젝트 로컬 캐시가 현재 사용자 소유인지 검증합니다.
 * 다른 사용자의 소유로 기록된 프로젝트이면 false를 반환해 타인 캐시 읽기·덮어쓰기를 차단합니다.
 */
export function isProjectCacheOwnedBy(projectId: string, userId: string | null): boolean {
  if (!projectId || !userId) return false;
  const owners = readProjectOwnersMap();
  const recordedOwner = owners[projectId];
  if (!recordedOwner) return true;
  return recordedOwner === userId;
}

const EPISODES_DIRTY_PREFIX = 'novelflow_episodes_dirty_';
const FORESHADOWINGS_DIRTY_PREFIX = 'novelflow_foreshadowings_dirty_';

/**
 * SEC-02: 현재 사용자 소유 프로젝트 중 브라우저 로컬 저장소에 미동기화(dirty) 임시 원고·복선이
 * 남아 있는지 확인합니다 (프로젝트 목록·타 프로젝트·랜딩 헤더에서 로그아웃 시 무경고 유실 방지).
 */
export function hasUnsavedLocalDraftsForUser(userId: string | null): boolean {
  if (!userId) return false;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;

      if (key.startsWith(EPISODES_DIRTY_PREFIX)) {
        const projectId = key.slice(EPISODES_DIRTY_PREFIX.length);
        if (!projectId || !isProjectCacheOwnedBy(projectId, userId)) continue;
        const raw = safeGetItem(key);
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw);
          if (
            parsed &&
            typeof parsed === 'object' &&
            !Array.isArray(parsed) &&
            Object.keys(parsed as Record<string, unknown>).length > 0
          ) {
            return true;
          }
        } catch {
          // 손상된 dirty 메타 무시
        }
      } else if (key.startsWith(FORESHADOWINGS_DIRTY_PREFIX)) {
        const projectId = key.slice(FORESHADOWINGS_DIRTY_PREFIX.length);
        if (!projectId || !isProjectCacheOwnedBy(projectId, userId)) continue;
        const raw = safeGetItem(key);
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw) as {
            upsertedIds?: unknown;
            deletedIds?: unknown;
          };
          if (
            parsed &&
            typeof parsed === 'object' &&
            !Array.isArray(parsed) &&
            ((Array.isArray(parsed.upsertedIds) && parsed.upsertedIds.length > 0) ||
              (Array.isArray(parsed.deletedIds) && parsed.deletedIds.length > 0))
          ) {
            return true;
          }
        } catch {
          // 손상된 dirty 메타 무시
        }
      }
    }
  } catch {
    return false;
  }
  return false;
}
