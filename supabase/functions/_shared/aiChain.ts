import { createClient } from 'npm:@supabase/supabase-js@2';

// NOTE(PRE-LAUNCH): 정식 프로덕션 배포 직전 최후 단계에서 localhost/127.0.0.1 오리진은
// 개발 환경용 ALLOWED_ORIGINS 시크릿으로 분리해야 합니다.
const DEFAULT_ALLOWED_ORIGINS = [
  'https://noteandname-phj030707s-projects.vercel.app',
  'https://noteandname.vercel.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

function getAllowedOrigins(): Set<string> {
  const allowed = new Set<string>(DEFAULT_ALLOWED_ORIGINS);
  const extraRaw = Deno.env.get('ALLOWED_ORIGINS') ?? '';
  if (extraRaw.trim()) {
    for (const entry of extraRaw.split(',')) {
      const normalized = entry.trim().replace(/\/+$/, '');
      if (normalized) allowed.add(normalized);
    }
  }
  return allowed;
}

export function buildCorsHeaders(req?: Request): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };

  const rawOrigin = req?.headers.get('Origin')?.trim().replace(/\/+$/, '') ?? '';
  if (rawOrigin && getAllowedOrigins().has(rawOrigin)) {
    headers['Access-Control-Allow-Origin'] = rawOrigin;
  }

  return headers;
}

export function jsonResponse(
  req: Request,
  body: Record<string, unknown>,
  status = 200,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...buildCorsHeaders(req),
      'Content-Type': 'application/json; charset=utf-8',
      ...(extraHeaders ?? {}),
    },
  });
}

// 인스턴스 메모리 기반 슬라이딩 윈도우 레이트 리밋 (DB RPC 일시 장애 시 폴백)
const rateLimitBuckets = new Map<string, number[]>();

function checkInMemoryRateLimit(
  req: Request,
  userId: string,
  bucket: string,
  maxRequests = 15,
  windowMs = 60_000
): { ok: true } | { ok: false; response: Response } {
  const now = Date.now();
  const windowStart = now - windowMs;
  const key = `${bucket}:${userId}`;

  if (rateLimitBuckets.size > 500) {
    for (const [entryKey, timestamps] of rateLimitBuckets.entries()) {
      const active = timestamps.filter(ts => ts > windowStart);
      if (active.length === 0) {
        rateLimitBuckets.delete(entryKey);
      } else {
        rateLimitBuckets.set(entryKey, active);
      }
    }
  }

  const recent = (rateLimitBuckets.get(key) ?? []).filter(ts => ts > windowStart);
  if (recent.length >= maxRequests) {
    const oldest = recent[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    rateLimitBuckets.set(key, recent);
    console.warn(`[aiChain] memory rate limit exceeded for ${key} (${recent.length}/${maxRequests})`);
    return {
      ok: false,
      response: jsonResponse(
        req,
        {
          error: `요청이 너무 많습니다. ${retryAfterSec}초 후 다시 시도해 주세요. (429)`,
          code: 'RATE_LIMIT_EXCEEDED',
          status: 429,
        },
        429,
        { 'Retry-After': String(retryAfterSec) }
      ),
    };
  }

  recent.push(now);
  rateLimitBuckets.set(key, recent);
  return { ok: true };
}

interface PersistentRateLimitRow {
  allowed?: boolean;
  limit_type?: string | null;
  retry_after_sec?: number;
  minute_count?: number;
  daily_count?: number;
}

/**
 * SEC-04: Postgres 영속 레이트 리밋 (사용자별 분당 15회 + 일일 통합 200회)
 * - `public.consume_ai_rate_limit` RPC(service_role 전용, advisory xact lock 원자 처리)를 우선 사용합니다.
 * - DB 일시 장애 또는 환경 누락 시 인스턴스 메모리 슬라이딩 윈도우로 안전 폴백합니다.
 */
export async function checkUserRateLimit(
  req: Request,
  userId: string,
  bucket: string,
  maxRequests = 15,
  windowMs = 60_000,
  dailyLimit = 200
): Promise<{ ok: true } | { ok: false; response: Response }> {
  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

  if (supabaseUrl && serviceRoleKey) {
    try {
      const adminClient = createClient(supabaseUrl, serviceRoleKey, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
        },
      });
      const { data, error } = await adminClient.rpc('consume_ai_rate_limit', {
        p_user_id: userId,
        p_bucket: bucket,
        p_minute_limit: maxRequests,
        p_daily_limit: dailyLimit,
      });

      if (!error && data) {
        const row: PersistentRateLimitRow | undefined = Array.isArray(data)
          ? (data[0] as PersistentRateLimitRow | undefined)
          : (data as PersistentRateLimitRow);

        if (row && typeof row.allowed === 'boolean') {
          if (row.allowed) {
            return { ok: true };
          }
          const retryAfterSec = Math.max(1, Number(row.retry_after_sec) || 60);
          if (row.limit_type === 'day') {
            console.warn(
              `[aiChain] daily quota exceeded for ${bucket}:${userId} (${row.daily_count ?? dailyLimit}/${dailyLimit})`
            );
            return {
              ok: false,
              response: jsonResponse(
                req,
                {
                  error: `일일 AI 요청 한도(${dailyLimit}회)에 도달했습니다. 자정(UTC) 이후 다시 시도해 주세요. (429)`,
                  code: 'DAILY_QUOTA_EXCEEDED',
                  status: 429,
                },
                429,
                { 'Retry-After': String(retryAfterSec) }
              ),
            };
          }
          console.warn(
            `[aiChain] persistent minute rate limit exceeded for ${bucket}:${userId} (${row.minute_count ?? maxRequests}/${maxRequests})`
          );
          return {
            ok: false,
            response: jsonResponse(
              req,
              {
                error: `요청이 너무 많습니다. ${retryAfterSec}초 후 다시 시도해 주세요. (429)`,
                code: 'RATE_LIMIT_EXCEEDED',
                status: 429,
              },
              429,
              { 'Retry-After': String(retryAfterSec) }
            ),
          };
        }
      }

      console.error(
        '[aiChain] persistent rate limit RPC error, falling back to memory:',
        error?.message ?? 'empty RPC result'
      );
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      console.error('[aiChain] persistent rate limit RPC threw, falling back to memory:', detail);
    }
  } else {
    console.warn('[aiChain] missing SUPABASE_SERVICE_ROLE_KEY for persistent rate limit; using memory fallback');
  }

  return checkInMemoryRateLimit(req, userId, bucket, maxRequests, windowMs);
}

function assertValidJsonPayload(rawText: string, stageName: string): string {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  if (!cleaned) {
    throw new Error(`[${stageName}] empty JSON body`);
  }

  try {
    const parsed = JSON.parse(cleaned);
    if (parsed === null || typeof parsed !== 'object') {
      throw new Error('non-object JSON root');
    }
    return cleaned;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`[${stageName}] invalid JSON response: ${detail}`);
  }
}

function resolveSupabasePublicKey(): string {
  const legacyAnon = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  if (legacyAnon) return legacyAnon;

  const publishableRaw = Deno.env.get('SUPABASE_PUBLISHABLE_KEYS');
  if (publishableRaw) {
    try {
      const parsed = JSON.parse(publishableRaw) as Record<string, string>;
      return parsed.default ?? '';
    } catch {
      return '';
    }
  }
  return '';
}

export async function verifyAuthenticatedUser(
  req: Request
): Promise<{ ok: true; userId: string } | { ok: false; response: Response }> {
  const authHeader = req.headers.get('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return {
      ok: false,
      response: jsonResponse(
        req,
        {
          error: 'AI 기능은 로그인 후 이용할 수 있습니다. (401)',
          code: 'AUTH_REQUIRED',
          status: 401,
        },
        401
      ),
    };
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return {
      ok: false,
      response: jsonResponse(
        req,
        {
          error: '인증 토큰이 비어 있습니다. 다시 로그인해 주세요. (401)',
          code: 'AUTH_REQUIRED',
          status: 401,
        },
        401
      ),
    };
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const supabaseKey = resolveSupabasePublicKey();
  if (!supabaseUrl || !supabaseKey) {
    return {
      ok: false,
      response: jsonResponse(
        req,
        {
          error: '서버 인증 환경 설정이 누락되었습니다. (500)',
          code: 'SERVER_CONFIG_ERROR',
          status: 500,
        },
        500
      ),
    };
  }

  const supabaseClient = createClient(supabaseUrl, supabaseKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  const {
    data: { user },
    error,
  } = await supabaseClient.auth.getUser(token);

  if (error || !user?.id || user.is_anonymous) {
    return {
      ok: false,
      response: jsonResponse(
        req,
        {
          error: '유효한 로그인 세션이 아닙니다. 세션이 만료되었다면 다시 로그인 후 이용해 주세요. (401)',
          code: 'AUTH_REQUIRED',
          status: 401,
        },
        401
      ),
    };
  }

  return { ok: true, userId: user.id };
}

type GeminiThinkingLevel = 'minimal' | 'low' | 'medium' | 'high';

interface CallGeminiOptions {
  timeoutMs?: number;
  thinkingLevel?: GeminiThinkingLevel;
}

function isTransientUpstreamError(message: string): boolean {
  const lower = message.toLowerCase();
  // 429(쿼터 초과) 및 400/401/403(클라이언트·권한 오류)은 재시도하지 않고 즉시 폴백/반환
  if (
    lower.includes('(400)') ||
    lower.includes('(401)') ||
    lower.includes('(403)') ||
    lower.includes('(429)') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota')
  ) {
    return false;
  }
  return (
    lower.includes('(503)') ||
    lower.includes('(500)') ||
    lower.includes('(502)') ||
    lower.includes('(504)') ||
    lower.includes('unavailable') ||
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('aborterror') ||
    lower.includes('fetch failed') ||
    lower.includes('network')
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function callGeminiRaw(
  prompt: string,
  apiKey: string,
  modelName: string,
  systemInstruction?: string,
  options?: CallGeminiOptions
): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;

  const generationConfig: Record<string, unknown> = {
    responseMimeType: 'application/json',
  };
  if (options?.thinkingLevel) {
    generationConfig.thinkingConfig = {
      thinkingLevel: options.thinkingLevel,
    };
  }

  const bodyPayload: Record<string, unknown> = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig,
  };

  if (systemInstruction) {
    bodyPayload.systemInstruction = {
      parts: [{ text: systemInstruction }],
    };
  }

  const timeoutMs = options?.timeoutMs ?? 25_000;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(bodyPayload),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    const errText = (await response.text()).slice(0, 400);
    throw new Error(`Gemini Error (${response.status}) [${modelName}]: ${errText}`);
  }

  const data = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) {
    throw new Error(`Gemini [${modelName}] returned empty text`);
  }
  return text;
}

export async function executeServerMultiAiChain(
  req: Request,
  prompt: string,
  systemInstruction?: string
): Promise<
  | { ok: true; rawText: string; providerName: string; isFallbackUsed: boolean }
  | { ok: false; response: Response }
> {
  const geminiKey = (Deno.env.get('GEMINI_API_KEY') || '').trim();

  if (!geminiKey) {
    console.error('[aiChain] missing GEMINI_API_KEY secret');
    return {
      ok: false,
      response: jsonResponse(
        req,
        {
          error: '서버 AI 연결 설정이 준비되지 않았습니다. 잠시 후 다시 시도해 주세요. (503)',
          code: 'SERVER_KEY_MISSING',
          status: 503,
        },
        503
      ),
    };
  }

  const errorsLogged: string[] = [];

  // Google AI Studio 단일 공급자 2단계 모델 체인:
  // 1-a) Gemini 3.5 Flash Lite (thinkingLevel: minimal, 12s)
  // 1-b) 일시 오류(503/5xx/timeout) 시 700~1,100ms 지터 대기 후 3.5 Flash Lite 1회 재시도 (12s)
  // 2)   연속 실패 시 Gemini 3.8 Flash (thinkingLevel: low, 25s — 기본 medium 추론 타임아웃 방지)
  try {
    const rawText = assertValidJsonPayload(
      await callGeminiRaw(prompt, geminiKey, 'gemini-3.5-flash-lite', systemInstruction, {
        thinkingLevel: 'minimal',
        timeoutMs: 12_000,
      }),
      'Gemini 3.5 Flash Lite'
    );
    return {
      ok: true,
      rawText,
      providerName: 'Google Gemini 3.5 Flash Lite',
      isFallbackUsed: false,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('[aiChain] stage 1-a failed (Gemini 3.5 Flash Lite):', msg);
    errorsLogged.push(`Gemini 3.5 Flash Lite (1st): ${msg}`);

    if (isTransientUpstreamError(msg)) {
      const jitterMs = 700 + Math.floor(Math.random() * 400);
      await sleep(jitterMs);
      try {
        const retryText = assertValidJsonPayload(
          await callGeminiRaw(prompt, geminiKey, 'gemini-3.5-flash-lite', systemInstruction, {
            thinkingLevel: 'minimal',
            timeoutMs: 12_000,
          }),
          'Gemini 3.5 Flash Lite (retry)'
        );
        return {
          ok: true,
          rawText: retryText,
          providerName: 'Google Gemini 3.5 Flash Lite',
          isFallbackUsed: false,
        };
      } catch (retryErr) {
        const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
        console.warn('[aiChain] stage 1-b retry failed (Gemini 3.5 Flash Lite):', retryMsg);
        errorsLogged.push(`Gemini 3.5 Flash Lite (retry): ${retryMsg}`);
      }
    }

    try {
      const rawText = assertValidJsonPayload(
        await callGeminiRaw(prompt, geminiKey, 'gemini-3.8-flash', systemInstruction, {
          thinkingLevel: 'low',
          timeoutMs: 25_000,
        }),
        'Gemini 3.8 Flash'
      );
      return {
        ok: true,
        rawText,
        providerName: 'Google Gemini 3.8 Flash',
        isFallbackUsed: true,
      };
    } catch (err2) {
      const msg2 = err2 instanceof Error ? err2.message : String(err2);
      console.warn('[aiChain] stage 2 failed (Gemini 3.8 Flash):', msg2);
      errorsLogged.push(`Gemini 3.8 Flash: ${msg2}`);
    }
  }

  const joined = errorsLogged.join(' | ');
  console.error('[aiChain] all upstream stages failed:', joined);
  const lower = joined.toLowerCase();
  const isQuotaError =
    lower.includes('(429)') ||
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('resource_exhausted') ||
    lower.includes('resourceexhausted') ||
    lower.includes('too many requests');

  const status = isQuotaError ? 429 : 503;
  const code = isQuotaError ? 'QUOTA_EXCEEDED' : 'UPSTREAM_ERROR';
  const clientError = isQuotaError
    ? 'AI 요청 한도에 도달했습니다. 잠시 후 다시 시도해 주세요. (429)'
    : '현재 AI 분석 서버와 연결할 수 없습니다. 잠시 후 다시 시도해 주세요. (503)';

  return {
    ok: false,
    response: jsonResponse(
      req,
      {
        error: clientError,
        code,
        status,
      },
      status
    ),
  };
}
