import { createClient } from 'npm:@supabase/supabase-js@2';

export const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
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
        {
          error: '유효한 로그인 세션이 아닙니다. 게스트 모드이거나 세션이 만료되었다면 로그인 후 이용해 주세요. (401)',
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
    return {
      ok: false,
      response: jsonResponse(
        {
          error:
            '서버에 AI 비밀키(Supabase Secrets: GEMINI_API_KEY 또는 GROQ_API_KEY)가 아직 등록되지 않았습니다. (503)',
          code: 'SERVER_KEY_MISSING',
          status: 503,
        },
        503
      ),
    };
  }

  const errorsLogged: string[] = [];

  // 1순위: Google AI Studio (Gemini 3.5 Flash Lite -> 3.6 Flash)
  if (geminiKey) {
    try {
      const rawText = await callGeminiRaw(prompt, geminiKey, 'gemini-3.5-flash-lite', systemInstruction);
      return {
        ok: true,
        rawText,
        providerName: 'Google Gemini 3.5 Flash Lite',
        isFallbackUsed: false,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errorsLogged.push(`Gemini 3.5 Flash Lite: ${msg}`);
      try {
        const rawText = await callGeminiRaw(prompt, geminiKey, 'gemini-3.6-flash', systemInstruction);
        return {
          ok: true,
          rawText,
          providerName: 'Google Gemini 3.6 Flash',
          isFallbackUsed: true,
        };
      } catch (err2) {
        const msg2 = err2 instanceof Error ? err2.message : String(err2);
        errorsLogged.push(`Gemini 3.6 Flash: ${msg2}`);
      }
    }
  }

  // 2순위 백업: Groq Cloud (openai/gpt-oss-120b -> llama-3.3-70b-versatile)
  if (groqKey) {
    try {
      const rawText = await callGroqRaw(groqKey, 'openai/gpt-oss-120b', prompt, systemInstruction);
      return {
        ok: true,
        rawText,
        providerName: 'Groq GPT-OSS 120B (백업망)',
        isFallbackUsed: true,
      };
    } catch (errOss) {
      const msgOss = errOss instanceof Error ? errOss.message : String(errOss);
      errorsLogged.push(`Groq GPT-OSS 120B: ${msgOss}`);
      try {
        const rawText = await callGroqRaw(
          groqKey,
          'llama-3.3-70b-versatile',
          prompt,
          systemInstruction
        );
        return {
          ok: true,
          rawText,
          providerName: 'Groq LLaMA 3.3 70B (백업망)',
          isFallbackUsed: true,
        };
      } catch (errLlama) {
        const msgLlama = errLlama instanceof Error ? errLlama.message : String(errLlama);
        errorsLogged.push(`Groq LLaMA 3.3: ${msgLlama}`);
      }
    }
  }

  const joined = errorsLogged.join('\n');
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

  return {
    ok: false,
    response: jsonResponse(
      {
        error: `AI 모델 연결에 실패했습니다 (${status}). 상세:\n${joined}`,
        code,
        status,
      },
      status
    ),
  };
}
