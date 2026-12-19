import { createClient } from 'npm:@supabase/supabase-js@2';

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

// 인스턴스 메모리 기반 사용자별 슬라이딩 윈도우 레이트 리밋
const rateLimitBuckets = new Map<string, number[]>();

export function checkUserRateLimit(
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
    console.warn(`[aiChain] rate limit exceeded for ${key} (${recent.length}/${maxRequests})`);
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

async function callGeminiRaw(
  prompt: string,
  apiKey: string,
  modelName: string,
  systemInstruction?: string
): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;

  const bodyPayload: Record<string, unknown> = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      responseMimeType: 'application/json',
    },
  };

  if (systemInstruction) {
    bodyPayload.systemInstruction = {
      parts: [{ text: systemInstruction }],
    };
  }

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(bodyPayload),
    signal: AbortSignal.timeout(25_000),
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

async function callGroqRaw(
  apiKey: string,
  model: string,
  prompt: string,
  systemInstruction?: string
): Promise<string> {
  const messages: Array<{ role: string; content: string }> = [];
  if (systemInstruction) {
    messages.push({ role: 'system', content: systemInstruction });
  }
  messages.push({ role: 'user', content: prompt });

  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      response_format: { type: 'json_object' },
    }),
    signal: AbortSignal.timeout(25_000),
  });

  if (!response.ok) {
    const errText = (await response.text()).slice(0, 400);
    throw new Error(`Groq Error (${response.status}) [${model}]: ${errText}`);
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error(`Groq [${model}] returned empty content`);
  }
  return content;
}

export async function executeServerMultiAiChain(
  req: Request,
  prompt: string,
  systemInstruction?: string
): Promise<
  | { ok: true; rawText: string; providerName: string; isFallbackUsed: boolean }
  | { ok: false; response: Response }
> {
  const geminiKey = (
    Deno.env.get('GEMINI_API_KEY') ||
    Deno.env.get('GEMINI_API_KEY2') ||
    ''
  ).trim();
  const groqKey = (Deno.env.get('GROQ_API_KEY') || '').trim();

  if (!geminiKey && !groqKey) {
    console.error('[aiChain] missing GEMINI_API_KEY and GROQ_API_KEY secrets');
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

  // 1순위: Google AI Studio (Gemini 3.5 Flash Lite -> 3.8 Flash)
  if (geminiKey) {
    try {
      const rawText = assertValidJsonPayload(
        await callGeminiRaw(prompt, geminiKey, 'gemini-3.5-flash-lite', systemInstruction),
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
      console.warn('[aiChain] stage 1 failed (Gemini 3.5 Flash Lite):', msg);
      errorsLogged.push(`Gemini 3.5 Flash Lite: ${msg}`);
      try {
        const rawText = assertValidJsonPayload(
          await callGeminiRaw(prompt, geminiKey, 'gemini-3.8-flash', systemInstruction),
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
  }

  // 2순위 백업: Groq Cloud (openai/gpt-oss-120b -> llama-3.3-70b-versatile)
  if (groqKey) {
    try {
      const rawText = assertValidJsonPayload(
        await callGroqRaw(groqKey, 'openai/gpt-oss-120b', prompt, systemInstruction),
        'Groq GPT-OSS 120B'
      );
      return {
        ok: true,
        rawText,
        providerName: 'Groq GPT-OSS 120B (백업망)',
        isFallbackUsed: true,
      };
    } catch (errOss) {
      const msgOss = errOss instanceof Error ? errOss.message : String(errOss);
      console.warn('[aiChain] stage 3 failed (Groq GPT-OSS 120B):', msgOss);
      errorsLogged.push(`Groq GPT-OSS 120B: ${msgOss}`);
      try {
        const rawText = assertValidJsonPayload(
          await callGroqRaw(
            groqKey,
            'llama-3.3-70b-versatile',
            prompt,
            systemInstruction
          ),
          'Groq LLaMA 3.3 70B'
        );
        return {
          ok: true,
          rawText,
          providerName: 'Groq LLaMA 3.3 70B (백업망)',
          isFallbackUsed: true,
        };
      } catch (errLlama) {
        const msgLlama = errLlama instanceof Error ? errLlama.message : String(errLlama);
        console.warn('[aiChain] stage 4 failed (Groq LLaMA 3.3 70B):', msgLlama);
        errorsLogged.push(`Groq LLaMA 3.3: ${msgLlama}`);
      }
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
