import { createClient } from '@supabase/supabase-js';

const rawSupabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() ?? '';
const rawSupabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() ?? '';

function isValidHttpUrl(value: string): boolean {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const hasValidSupabaseUrl = isValidHttpUrl(rawSupabaseUrl);

export const missingSupabaseEnvKeys: string[] = [
  ...(!hasValidSupabaseUrl
    ? [rawSupabaseUrl ? 'VITE_SUPABASE_URL (형식 오류: http/https URL 필요)' : 'VITE_SUPABASE_URL']
    : []),
  ...(!rawSupabaseAnonKey ? ['VITE_SUPABASE_ANON_KEY'] : []),
];

export const isSupabaseConfigured: boolean = missingSupabaseEnvKeys.length === 0;

export const SUPABASE_CONFIG_ERROR_MESSAGE =
  '서비스 연결에 필요한 Supabase 환경변수 설정이 누락되었거나 올바르지 않습니다. 배포 환경변수를 확인해 주세요.';

if (!isSupabaseConfigured) {
  console.error(
    `[Supabase] 필수 환경변수 설정 오류: ${missingSupabaseEnvKeys.join(', ')}`
  );
}

export const supabase = createClient(
  isSupabaseConfigured ? rawSupabaseUrl : 'https://placeholder.invalid',
  isSupabaseConfigured ? rawSupabaseAnonKey : 'placeholder-anon-key',
  isSupabaseConfigured
    ? undefined
    : {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
      }
);
