import type { ArchiveItem, CharacterHistoryLog } from '../components/workspace/types';
import { executeMultiAiChain } from './multiAiService';

// ============================================================================
// Character Status & History AI Extraction Service
// 4중 비용·쿼터 안전장치:
// 1) 최소 분량(100자) 및 등록 캐릭터 유무 사전 검증
// 2) DJB2 본문+캐릭터 서명 해시 기반 로컬 캐시 (동일 원고 재호출 비용 0원)
// 3) 에피소드별 in-flight 중복 잠금 및 15초 재호출 쿨다운
// 4) HTML 제거 + 핵심 메타 요약 프롬프트 다이어트 & multiAiService 3중 폴백 체인
// ============================================================================

export interface ExtractedCharacterChange {
  characterId: string;
  characterName: string;
  eventTitle: string;
  statusAfter: string | null;
  titleAfter: string | null;
  locationAfter: string | null;
  quoteSnippet: string;
  confidence: 'high' | 'medium';
}

export interface CharacterExtractionResult {
  changes: ExtractedCharacterChange[];
  providerName: string;
  isFromCache: boolean;
  contentHash: string;
  analyzedAt: string;
}

interface CachedExtractionEntry {
  contentHash: string;
  changes: ExtractedCharacterChange[];
  providerName: string;
  analyzedAt: string;
}

const COOLDOWN_MS = 15_000;
const MAX_MANUSCRIPT_CHARS = 8_000;
const MIN_PLAIN_TEXT_CHARS = 100;

const lastNetworkCallAtByEpisode: { [episodeId: string]: number } = {};
const inFlightByEpisode: { [episodeId: string]: boolean } = {};

const SYSTEM_INSTRUCTION = `당신은 한국 웹소설 설정 무결성 감사(Continuity Auditor) 전문 AI입니다.
주어진 회차 원고와 등록된 캐릭터 목록을 대조하여, 차후 회차 집필 시 '설정 오류(설붕)'를 방지하기 위해 반드시 기록해야 하는 지속적·영구적 변화만 정밀 추출하세요.

[추출 대상 기준 (반드시 포함)]
1. 신체적/마력적 영구 변화: 각성, 경지/서클 상승, 영구적 부상(흉터, 결손), 저주, 중독, 사망, 회귀/빙의 발현
2. 사회적 신분/칭호 변화: 작위 수여, 기사 서임, 승진, 파문, 소속 세력 이적, 새로운 이명 획득
3. 물리적 거점 이동: 도시, 던전, 전선, 타 국가 등 명확한 체류지 변경

[추출 제외 기준 (절대 포함 금지)]
- 일시적인 감정 변화(분노, 슬픔, 놀람), 단순 일상 대화, 금방 회복되는 가벼운 스침
- 원고에 직접적인 근거가 없는 추론(환각 금지)

[출력 규칙]
- 반드시 지정된 JSON Object 규격만 출력하며 마크다운 코드블록 없이 순수 JSON 문자열만 반환하세요.
- 변경되지 않은 필드는 빈 문자열("")이 아닌 null로 반환하세요.
- 기존 상태(beforeStatus, beforeTitle, beforeLocation)와 실질적으로 동일한 내용이면 null로 반환하세요.
- 변화가 감지된 캐릭터가 한 명도 없으면 { "changes": [] } 를 반환하세요.
- quoteSnippet에는 반드시 원고 본문에 실제로 존재하는 근거 문장 1줄(100자 이내)을 그대로 발췌하세요.`;

export function stripHtmlToPlainText(html: string): string {
  if (!html) return '';
  return html
    .replace(/<(br|\/p|\/div|\/blockquote|\/li|\/tr)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function computeDjb2Hash(input: string): string {
  let hash = 5381;
  for (let i = 0; i < input.length; i++) {
    hash = ((hash << 5) + hash) ^ input.charCodeAt(i);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function getRemainingExtractCooldownSec(episodeId: string): number {
  const lastAt = lastNetworkCallAtByEpisode[episodeId];
  if (!lastAt) return 0;
  const elapsed = Date.now() - lastAt;
  if (elapsed >= COOLDOWN_MS) return 0;
  return Math.ceil((COOLDOWN_MS - elapsed) / 1000);
}

export function validateExtractionPreconditions(
  rawHtmlContent: string,
  archiveItems: ArchiveItem[]
): { ok: true; plainText: string; characters: ArchiveItem[] } | { ok: false; message: string } {
  const characters = archiveItems.filter(i => i.category === 'character');
  if (characters.length === 0) {
    return {
      ok: false,
      message: '아카이브에 등록된 캐릭터 항목이 없습니다. 먼저 캐릭터를 등록해주세요.',
    };
  }

  const plainText = stripHtmlToPlainText(rawHtmlContent);
  const nonSpaceLength = plainText.replace(/\s+/g, '').length;
  if (nonSpaceLength < MIN_PLAIN_TEXT_CHARS) {
    return {
      ok: false,
      message: `원고 분량이 너무 짧습니다 (현재 공백 제외 ${nonSpaceLength}자). 최소 ${MIN_PLAIN_TEXT_CHARS}자 이상 작성한 뒤 상태 감지를 실행해주세요.`,
    };
  }

  return { ok: true, plainText, characters };
}

function buildCompactManuscriptWindow(plainText: string): string {
  if (plainText.length <= MAX_MANUSCRIPT_CHARS) {
    return plainText;
  }
  const half = Math.floor(MAX_MANUSCRIPT_CHARS / 2);
  return `${plainText.slice(0, half)}\n\n...[중간 생략]...\n\n${plainText.slice(-half)}`;
}

function normalizeNullableField(val: unknown, beforeVal?: string): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (
    !trimmed ||
    trimmed === 'null' ||
    trimmed === '없음' ||
    trimmed === '변화 없음' ||
    trimmed === '변동 없음' ||
    trimmed === '유지'
  ) {
    return null;
  }
  if (beforeVal && trimmed === beforeVal.trim()) {
    return null;
  }
  return trimmed;
}

export function resolvePreChapterBaseline(
  character: ArchiveItem,
  characterHistoryLogs: CharacterHistoryLog[],
  chapterOrder: number
): {
  beforeStatus: string | null;
  beforeTitle: string | null;
  beforeLocation: string | null;
} {
  const charLogs = characterHistoryLogs
    .filter(l => l.characterId === character.id)
    .sort((a, b) => {
      if (a.chapterOrder !== b.chapterOrder) return a.chapterOrder - b.chapterOrder;
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    });

  const logsBefore = charLogs.filter(l => l.chapterOrder < chapterOrder);
  const logsCurrentOrFuture = charLogs.filter(l => l.chapterOrder >= chapterOrder);

  const findLatest = (
    list: CharacterHistoryLog[],
    key: 'statusAfter' | 'titleAfter' | 'locationAfter'
  ): string | null => {
    for (let i = list.length - 1; i >= 0; i--) {
      const val = list[i][key]?.trim();
      if (val) return val;
    }
    return null;
  };

  const isFromCurrentOrFuture = (
    key: 'statusAfter' | 'titleAfter' | 'locationAfter',
    candidate?: string
  ): boolean => {
    const trimmed = candidate?.trim();
    if (!trimmed) return false;
    return logsCurrentOrFuture.some(l => l[key]?.trim() === trimmed);
  };

  const meta = character.characterMeta;
  const attrTitle = character.attributes?.find(
    a => a.key === '신분' || a.key === '직위' || a.key === '칭호'
  )?.value;

  const beforeStatus =
    findLatest(logsBefore, 'statusAfter') ||
    (meta?.currentStatus && !isFromCurrentOrFuture('statusAfter', meta.currentStatus)
      ? meta.currentStatus.trim()
      : null);

  const beforeTitle =
    findLatest(logsBefore, 'titleAfter') ||
    (meta?.currentTitle && !isFromCurrentOrFuture('titleAfter', meta.currentTitle)
      ? meta.currentTitle.trim()
      : attrTitle?.trim() || null);

  const beforeLocation =
    findLatest(logsBefore, 'locationAfter') ||
    (meta?.currentLocation && !isFromCurrentOrFuture('locationAfter', meta.currentLocation)
      ? meta.currentLocation.trim()
      : null);

  return { beforeStatus, beforeTitle, beforeLocation };
}

export async function extractCharacterStatusChanges(params: {
  episodeId: string;
  episodeTitle: string;
  chapterOrder: number;
  rawHtmlContent: string;
  archiveItems: ArchiveItem[];
  characterHistoryLogs?: CharacterHistoryLog[];
  forceRefresh?: boolean;
}): Promise<CharacterExtractionResult> {
  const {
    episodeId,
    episodeTitle,
    chapterOrder,
    rawHtmlContent,
    archiveItems,
    characterHistoryLogs = [],
    forceRefresh = false,
  } = params;

  const validation = validateExtractionPreconditions(rawHtmlContent, archiveItems);
  if (!validation.ok) {
    throw new Error(validation.message);
  }

  const { plainText, characters } = validation;

  const baselineByCharId: {
    [id: string]: {
      beforeStatus: string | null;
      beforeTitle: string | null;
      beforeLocation: string | null;
    };
  } = {};

  characters.forEach(c => {
    baselineByCharId[c.id] = resolvePreChapterBaseline(c, characterHistoryLogs, chapterOrder);
  });

  // 현재 회차 이전(< chapterOrder) 기준 상태만 서명에 포함하여, 현재 회차 승인 직후 재클릭 시에도 캐시 100% 유지
  const charSignature = characters
    .map(c => {
      const m = c.characterMeta;
      const base = baselineByCharId[c.id];
      return `${c.id}:${c.name}:${(m?.aliases || []).join(',')}:${base.beforeStatus || ''}:${base.beforeTitle || ''}:${base.beforeLocation || ''}`;
    })
    .sort()
    .join('|');

  const contentHash = computeDjb2Hash(`${plainText}::${charSignature}`);
  const cacheKey = `novelflow_char_extract_cache_${episodeId}`;

  // 2단계 방어: 동일 본문 해시 캐시 적중 시 API 호출 없이 즉시 반환
  if (!forceRefresh) {
    try {
      const rawCache = localStorage.getItem(cacheKey);
      if (rawCache) {
        const parsedCache = JSON.parse(rawCache) as CachedExtractionEntry;
        if (parsedCache.contentHash === contentHash && Array.isArray(parsedCache.changes)) {
          return {
            changes: parsedCache.changes,
            providerName: parsedCache.providerName,
            isFromCache: true,
            contentHash,
            analyzedAt: parsedCache.analyzedAt,
          };
        }
      }
    } catch {
      // 손상된 캐시 무시 후 정상 진행
    }
  }

  // 3단계 방어: 중복 요청 및 15초 쿨다운 검사
  if (inFlightByEpisode[episodeId]) {
    throw new Error('이미 현재 회차의 캐릭터 상태 분석이 진행 중입니다.');
  }

  const remainingCooldown = getRemainingExtractCooldownSec(episodeId);
  if (remainingCooldown > 0) {
    throw new Error(`API 쿼터 보호를 위해 ${remainingCooldown}초 후에 다시 재분석할 수 있습니다.`);
  }

  inFlightByEpisode[episodeId] = true;

  try {
    const compactCharacters = characters.map(c => {
      const baseName = c.name.replace(/\s*\([^)]*\)\s*/g, '').trim();
      const aliases = Array.from(
        new Set([baseName, ...(c.characterMeta?.aliases || [])].filter(Boolean))
      );
      const baseline = baselineByCharId[c.id];

      return {
        characterId: c.id,
        name: c.name,
        aliases,
        beforeStatus: baseline.beforeStatus,
        beforeTitle: baseline.beforeTitle,
        beforeLocation: baseline.beforeLocation,
      };
    });

    const manuscriptSlice = buildCompactManuscriptWindow(plainText);

    const userPrompt = `[분석 대상 회차]
제 ${chapterOrder}화 (${episodeTitle || '제목 없음'})

[등록된 캐릭터 목록 (JSON)]
${JSON.stringify(compactCharacters, null, 2)}

[원고 본문]
${manuscriptSlice}

위 원고에서 등록된 캐릭터에게 발생한 영구적·지속적 변화만 아래 JSON 형식으로 반환하세요:
{
  "changes": [
    {
      "characterId": "등록된 characterId 그대로 입력",
      "characterName": "캐릭터 이름",
      "eventTitle": "35자 이내 핵심 사건 요약명",
      "statusAfter": "변경된 신체/마력/심리 상태 또는 null",
      "titleAfter": "변경된 신분/직위/칭호 또는 null",
      "locationAfter": "이동한 체류 위치 또는 null",
      "quoteSnippet": "원고 내 실제 근거 문장 1줄 그대로 발췌",
      "confidence": "high"
    }
  ]
}`;

    const charLookupById: { [id: string]: ArchiveItem } = {};
    characters.forEach(c => {
      charLookupById[c.id] = c;
    });

    const parseExtractionJson = (rawText: string): ExtractedCharacterChange[] => {
      const cleaned = rawText
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();

      const parsed = JSON.parse(cleaned) as { changes?: unknown[] };
      if (!parsed || !Array.isArray(parsed.changes)) {
        return [];
      }

      const mergedByCharId: { [charId: string]: ExtractedCharacterChange } = {};
      const orderedCharIds: string[] = [];

      parsed.changes.forEach(rawItem => {
        if (!rawItem || typeof rawItem !== 'object') return;
        const item = rawItem as Record<string, unknown>;

        let matchedChar: ArchiveItem | undefined =
          typeof item.characterId === 'string' ? charLookupById[item.characterId] : undefined;

        if (!matchedChar && typeof item.characterName === 'string') {
          const candidateName = item.characterName.replace(/\s*\([^)]*\)\s*/g, '').trim();
          matchedChar = characters.find(c => {
            const stripped = c.name.replace(/\s*\([^)]*\)\s*/g, '').trim();
            return (
              c.name === item.characterName ||
              stripped === candidateName ||
              (c.characterMeta?.aliases || []).includes(candidateName)
            );
          });
        }

        if (!matchedChar) return;

        const baseline = baselineByCharId[matchedChar.id];
        const statusAfter = normalizeNullableField(item.statusAfter, baseline.beforeStatus || undefined);
        const titleAfter = normalizeNullableField(item.titleAfter, baseline.beforeTitle || undefined);
        const locationAfter = normalizeNullableField(item.locationAfter, baseline.beforeLocation || undefined);

        const eventTitle = typeof item.eventTitle === 'string' ? item.eventTitle.trim() : '';
        if (!eventTitle || (!statusAfter && !titleAfter && !locationAfter)) {
          return;
        }

        const quoteSnippet =
          typeof item.quoteSnippet === 'string' ? item.quoteSnippet.trim().slice(0, 140) : '';
        const confidence: 'high' | 'medium' = item.confidence === 'medium' ? 'medium' : 'high';

        const existing = mergedByCharId[matchedChar.id];
        if (existing) {
          if (!existing.eventTitle.includes(eventTitle)) {
            existing.eventTitle = `${existing.eventTitle} / ${eventTitle}`.slice(0, 120);
          }
          if (statusAfter) existing.statusAfter = statusAfter;
          if (titleAfter) existing.titleAfter = titleAfter;
          if (locationAfter) existing.locationAfter = locationAfter;
          if (!existing.quoteSnippet && quoteSnippet) existing.quoteSnippet = quoteSnippet;
          if (confidence === 'high') existing.confidence = 'high';
        } else {
          orderedCharIds.push(matchedChar.id);
          mergedByCharId[matchedChar.id] = {
            characterId: matchedChar.id,
            characterName: matchedChar.name,
            eventTitle,
            statusAfter,
            titleAfter,
            locationAfter,
            quoteSnippet,
            confidence,
          };
        }
      });

      return orderedCharIds.map(id => mergedByCharId[id]);
    };

    lastNetworkCallAtByEpisode[episodeId] = Date.now();
    const aiRes = await executeMultiAiChain<ExtractedCharacterChange[]>(
      userPrompt,
      SYSTEM_INSTRUCTION,
      parseExtractionJson
    );

    const analyzedAt = new Date().toISOString();
    const cachePayload: CachedExtractionEntry = {
      contentHash,
      changes: aiRes.data,
      providerName: aiRes.providerName,
      analyzedAt,
    };

    try {
      localStorage.setItem(cacheKey, JSON.stringify(cachePayload));
    } catch {
      // 로컬스토리지 용량 한도 초과 시 무시
    }

    return {
      changes: aiRes.data,
      providerName: aiRes.providerName,
      isFromCache: false,
      contentHash,
      analyzedAt,
    };
  } finally {
    delete inFlightByEpisode[episodeId];
  }
}
