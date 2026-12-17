import { supabase } from '../lib/supabase';

// ============================================================================
// Server-Proxied Multi-AI Client (Supabase Edge Functions)
// - 브라우저 번들에 AI API 키(Gemini / Groq)를 일절 포함하지 않습니다.
// - 실제 API 키와 프롬프트 조립, 4단계 폴백 체인(Gemini 3.5 Flash Lite -> 3.6 Flash
//   -> Groq GPT-OSS 120B -> LLaMA 3.3 70B)은 Supabase Edge Function에서 실행됩니다.
// ============================================================================

export type AiEdgeFunctionName = 'ai-naming' | 'ai-character-extract';

export interface MultiAiResult<T> {
  data: T;
  providerName: string;
  isFallbackUsed: boolean;
}

interface EdgeAiResponseBody {
  rawText?: string;
  providerName?: string;
  isFallbackUsed?: boolean;
  error?: string;
  code?: string;
  status?: number;
}

export async function invokeAiEdgeFunction<T>(
  functionName: AiEdgeFunctionName,
  payload: Record<string, unknown>,
  parseFn?: (rawText: string) => T
): Promise<MultiAiResult<T>> {
  if (typeof window !== 'undefined' && localStorage.getItem('novelflow_guest') === 'true') {
    throw new Error(
      'AI 기능(작명 및 설정 변화 감지)은 로그인 후 이용할 수 있습니다. 게스트 모드에서는 지원되지 않습니다. (401)'
    );
  }

  const {
    data: { session },
  } = await supabase.auth.getSession();

  if (!session?.access_token) {
    throw new Error(
      'AI 기능(작명 및 설정 변화 감지)은 로그인 후 이용할 수 있습니다. 다시 로그인해 주세요. (401)'
    );
  }

  const { data, error } = await supabase.functions.invoke<EdgeAiResponseBody>(functionName, {
    body: payload,
  });

  if (error) {
    let detailedMessage = '';
    const errWithContext = error as { message?: string; context?: Response };
    const ctx = errWithContext.context;
    if (ctx && typeof ctx.json === 'function') {
      try {
        const resToRead = typeof ctx.clone === 'function' ? ctx.clone() : ctx;
        const errBody = (await resToRead.json()) as EdgeAiResponseBody;
        if (errBody?.error) {
          detailedMessage = errBody.error;
        } else if (errBody?.status) {
          detailedMessage = `AI 서버 요청 실패 (${errBody.status}): ${errBody.code || ''}`;
        }
      } catch {
        // 응답 본문이 JSON이 아닌 경우 기본 에러 메시지로 폴백
      }
    }
    throw new Error(
      detailedMessage || errWithContext.message || 'AI 서버 호출 중 오류가 발생했습니다.'
    );
  }

  if (!data || typeof data.rawText !== 'string' || !data.rawText.trim()) {
    throw new Error(data?.error || 'AI 서버에서 유효한 응답 데이터를 받지 못했습니다.');
  }

  const parse = parseFn || ((text: string) => JSON.parse(text) as T);
  return {
    data: parse(data.rawText),
    providerName: data.providerName || 'Novelflow Cloud AI',
    isFallbackUsed: Boolean(data.isFallbackUsed),
  };
}
