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
