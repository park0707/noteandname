import type {
  ArchiveCategory,
  ArchiveItem,
  CharacterHistoryLog,
  ConsistencyIssue,
} from '../components/workspace/types';
import {
  extractMatchTokens,
  formatHistoryLogNarrative,
  formatLegacyCharacterMetaSummary,
  isValidKoreanTokenBoundary,
} from '../hooks/useCharacterEntityHighlights';
import {
  computeConsistencyContentHash,
  parseRawAiConsistencyIssues,
  saveTier2ConsistencyCache,
} from './settingConsistencyService';
import { executeMultiAiChain } from './multiAiService';

// ============================================================================
// Archive Entity Narrative & History AI Extraction Service
// 지원 대상: 인물(character) · 장소(location) · 장비/아이템(equipment) · 기술/마법(skill) · 기타(etc)
// 4중 비용·쿼터 안전장치:
// 1) 최소 분량(100자) 및 등록 아카이브 항목 유무 사전 검증
// 2) DJB2 본문+엔티티 서명 해시 기반 로컬 캐시 (동일 원고 재호출 비용 0원)
// 3) 에피소드별 in-flight 중복 잠금 및 15초 재호출 쿨다운
// 4) HTML 제거 + 등장 우선 엔티티 압축 프롬프트 다이어트 & multiAiService 3중 폴백 체인
// ============================================================================

export interface ExtractedCharacterChange {
  characterId: string;
  characterName: string;
  category?: ArchiveCategory;
  eventTitle: string;
  narrativeSummary: string;
  statusAfter?: string | null;
  titleAfter?: string | null;
  locationAfter?: string | null;
  quoteSnippet: string;
  confidence: 'high' | 'medium';
}

export interface CharacterExtractionResult {
  changes: ExtractedCharacterChange[];
  consistencyIssues?: ConsistencyIssue[];
  providerName: string;
  isFromCache: boolean;
  contentHash: string;
  analyzedAt: string;
}

interface CachedExtractionEntry {
  contentHash: string;
  changes: ExtractedCharacterChange[];
  consistencyIssues?: ConsistencyIssue[];
  providerName: string;
  analyzedAt: string;
}

const COOLDOWN_MS = 15_000;
const MAX_MANUSCRIPT_CHARS = 8_000;
const MIN_PLAIN_TEXT_CHARS = 100;
const MAX_PROMPT_ENTITIES = 40;

const lastNetworkCallAtByEpisode: { [episodeId: string]: number } = {};
const inFlightByEpisode: { [episodeId: string]: boolean } = {};

const CATEGORY_PROMPT_LABEL: Record<ArchiveCategory, string> = {
  character: '인물',
  equipment: '장비/아이템',
  location: '장소/세계',
  skill: '기술/마법',
  etc: '기타 설정',
};

const SYSTEM_INSTRUCTION = `당신은 한국 웹소설 설정·서사 변천 기록(Continuity & Narrative Archivist) 전문 AI입니다.
주어진 회차 원고와 등록된 아카이브 항목(인물, 장소/세계, 장비/아이템, 기술/마법, 기타 설정)을 대조하여, 이번 회차에서 발생한 **의미 있는 핵심 서사 변화 및 행적**을 내용 누락 없는 자연스러운 핵심 문장으로 추출하세요.

[카테고리별 추출 대상 기준]
1. 인물(character): 마력/능력 각성, 경지 상승, 부상·치유·저주·사망, 신분·소속·관계 변화, 중대한 의뢰 수락·결단, 주요 거점 이동 및 체류 상황
2. 장소/세계(location): 새로운 탐색·진입 개시, 결계·봉인·지형 변동, 파괴·정화·점령, 숨겨진 비밀이나 위험 요소 발현
3. 장비/아이템(equipment): 최초 획득, 소유자 변경, 봉인 해제·각성·강화, 파손·수리·소실 및 주요 사용 결과
4. 기술/마법(skill): 최초 발현·습득, 숙련도·위력 진화, 새로운 응용 형태나 리스크·제약 조건 확인
5. 기타 설정(etc): 고대 유물·문헌 해독, 세력 간 동맹·적대 판도 변화, 핵심 복선·세계관 법칙 드러남

[자연어 서사 요약 작성 원칙 (매우 중요 — 키워드 나열 및 과도한 축약 금지)]
- 정형화된 키워드 나열(예: "위치: 숲, 상태: 부상")이나 지나치게 짧은 단문 축약(예: "숲으로 이동함")을 절대 사용하지 마세요.
- \`narrativeSummary\` 필드에 해당 회차에서 대상이 겪은 **모든 핵심 변화(부상·치유, 마력/능력 각성, 아이템 획득/소실, 어디로 왜 이동했는지의 거점 변화, 의뢰·신분·관계 변동 등)를 누락 없이 완결된 자연어 핵심 문장(1~2문장, 50~200자 내외, 명사형 또는 간결한 서술형 종결)** 으로 풍부하게 통합 서술하세요.
  (예시 1: "적의 기습으로 왼쪽 눈에 깊은 상처를 입었으나, 극한의 위기 속에서 손끝에 맴도는 검푸른 별빛의 성광 마력을 처음으로 각성하고 동부 숲 은신처로 몸을 피함.")
  (예시 2: "주점에서 검은 망토의 사내로부터 양가죽 지도를 건네받고 그림자 숲 중심부 안내 의뢰를 수락한 뒤, 채비를 마쳐 숲 입구에 진입함.")
- 한 회차 안에서 동일 장면/사건 흐름에 속하는 복수의 변화는 \`narrativeSummary\` 한 곳에 빠짐없이 통합 서술하되, 시간대나 사건 성격이 완전히 분리된 별개의 중대 사건이 2건 이상 일어난 경우에는 세부 내용이 누락되지 않도록 독립된 항목으로 나누어 반환할 수 있습니다.
- \`eventTitle\`은 요약 문장을 한눈에 식별할 수 있는 핵심 소제목(28자 이내)을 적으세요.

[추출 제외 기준 (절대 포함 금지)]
- 단순 이름 언급, 아무런 서사적 진전이 없는 일상 잡담, 금방 지나가는 일시적 감정 묘사
- 원고 본문에 근거가 없는 추측이나 환각(Hallucination)

[출력 규칙]
- 반드시 지정된 JSON Object 규격만 출력하며 마크다운 코드블록 없이 순수 JSON 문자열만 반환하세요.
- 직전 기록(beforeSummary)이나 이전 연대기(recentHistory)와 실질적으로 동일한 내용이면 중복 추출하지 마세요.
- 변화가 감지된 항목이 하나도 없으면 { "changes": [] } 를 반환하세요.
- quoteSnippet에는 원고 본문에 실제로 존재하는 근거 문장 1줄(120자 이내)을 그대로 발췌하세요.`;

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
): { ok: true; plainText: string; entities: ArchiveItem[] } | { ok: false; message: string } {
  if (archiveItems.length === 0) {
    return {
      ok: false,
      message:
        '아카이브에 등록된 설정 항목(인물·장소·스킬·아이템 등)이 없습니다. 먼저 아카이브에 항목을 등록해주세요.',
    };
  }

  const plainText = stripHtmlToPlainText(rawHtmlContent);
  const nonSpaceLength = plainText.replace(/\s+/g, '').length;
  if (nonSpaceLength < MIN_PLAIN_TEXT_CHARS) {
    return {
      ok: false,
      message: `원고 분량이 너무 짧습니다 (현재 공백 제외 ${nonSpaceLength}자). 최소 ${MIN_PLAIN_TEXT_CHARS}자 이상 작성한 뒤 변화 감지를 실행해주세요.`,
    };
  }

  return { ok: true, plainText, entities: archiveItems };
}

function selectRelevantEntitiesForPrompt(
  entities: ArchiveItem[],
  plainText: string
): ArchiveItem[] {
  if (entities.length <= MAX_PROMPT_ENTITIES) {
    return entities;
  }

  const matched: ArchiveItem[] = [];
  const unmatched: ArchiveItem[] = [];

  entities.forEach(item => {
    const tokens = extractMatchTokens(item);
    const appears = tokens.some(token => {
      let from = 0;
      while (from < plainText.length) {
        const idx = plainText.indexOf(token, from);
        if (idx === -1) return false;
        if (isValidKoreanTokenBoundary(plainText, idx, idx + token.length)) return true;
        from = idx + 1;
      }
      return false;
    });

    if (appears) {
      matched.push(item);
    } else {
      unmatched.push(item);
    }
  });

  if (matched.length >= MAX_PROMPT_ENTITIES) {
    return matched.slice(0, MAX_PROMPT_ENTITIES);
  }
  return [...matched, ...unmatched.slice(0, MAX_PROMPT_ENTITIES - matched.length)];
}

function buildCompactManuscriptWindow(plainText: string): string {
  if (plainText.length <= MAX_MANUSCRIPT_CHARS) {
    return plainText;
  }
  const half = Math.floor(MAX_MANUSCRIPT_CHARS / 2);
  return `${plainText.slice(0, half)}\n\n...[중간 생략]...\n\n${plainText.slice(-half)}`;
}

function deriveShortHeadline(summary: string): string {
  const cleaned = summary.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= 28) return cleaned;
  const firstClause = cleaned.split(/[.!?。]/)[0]?.trim() || cleaned;
  if (firstClause.length <= 30) return firstClause;
  return `${firstClause.slice(0, 28).trim()}…`;
}

export function resolvePreChapterBaseline(
  entity: ArchiveItem,
  characterHistoryLogs: CharacterHistoryLog[],
  chapterOrder: number
): {
  beforeSummary: string | null;
  beforeStatus: string | null;
  beforeTitle: string | null;
  beforeLocation: string | null;
} {
  const itemLogs = characterHistoryLogs
    .filter(l => l.characterId === entity.id)
    .sort((a, b) => {
      if (a.chapterOrder !== b.chapterOrder) return a.chapterOrder - b.chapterOrder;
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    });

  const logsBefore = itemLogs.filter(l => l.chapterOrder < chapterOrder);
  const logsCurrentOrFuture = itemLogs.filter(l => l.chapterOrder >= chapterOrder);

  const getLogSummary = (log: CharacterHistoryLog): string => formatHistoryLogNarrative(log);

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

  const meta = entity.characterMeta;
  const attrTitle = entity.attributes?.find(
    a => a.key === '신분' || a.key === '직위' || a.key === '칭호' || a.key === '소유자' || a.key === '등급'
  )?.value;

  const latestBeforeLog = logsBefore.length > 0 ? logsBefore[logsBefore.length - 1] : null;
  const legacyMetaSummary = logsCurrentOrFuture.length === 0 ? formatLegacyCharacterMetaSummary(meta) : '';
  const beforeSummary =
    (latestBeforeLog ? getLogSummary(latestBeforeLog) : '') ||
    legacyMetaSummary ||
    entity.summary?.trim() ||
    null;

  const beforeStatus =
    findLatest(logsBefore, 'statusAfter') ||
    (logsCurrentOrFuture.length === 0 && meta?.currentStatus ? meta.currentStatus.trim() : null);

  const beforeTitle =
    findLatest(logsBefore, 'titleAfter') ||
    (logsCurrentOrFuture.length === 0 && meta?.currentTitle
      ? meta.currentTitle.trim()
      : attrTitle?.trim() || null);

  const beforeLocation =
    findLatest(logsBefore, 'locationAfter') ||
    (logsCurrentOrFuture.length === 0 && meta?.currentLocation ? meta.currentLocation.trim() : null);

  return { beforeSummary, beforeStatus, beforeTitle, beforeLocation };
}

export async function extractCharacterStatusChanges(params: {
  episodeId: string;
  episodeTitle: string;
  chapterOrder: number;
  rawHtmlContent: string;
  archiveItems: ArchiveItem[];
  characterHistoryLogs?: CharacterHistoryLog[];
  forceRefresh?: boolean;
  includeConsistencyCheck?: boolean;
}): Promise<CharacterExtractionResult> {
  const {
    episodeId,
    episodeTitle,
    chapterOrder,
    rawHtmlContent,
    archiveItems,
    characterHistoryLogs = [],
    forceRefresh = false,
    includeConsistencyCheck = true,
  } = params;

  const validation = validateExtractionPreconditions(rawHtmlContent, archiveItems);
  if (!validation.ok) {
    throw new Error(validation.message);
  }

  const { plainText, entities } = validation;
  const targetEntities = selectRelevantEntitiesForPrompt(entities, plainText);

  const baselineByEntityId: {
    [id: string]: {
      beforeSummary: string | null;
      beforeStatus: string | null;
      beforeTitle: string | null;
      beforeLocation: string | null;
    };
  } = {};

  targetEntities.forEach(e => {
    baselineByEntityId[e.id] = resolvePreChapterBaseline(e, characterHistoryLogs, chapterOrder);
  });

  // 승인(characterMeta 갱신 및 현재 회차 로그 추가) 전후에도 해시가 100% 불변하도록
  // 오직 엔티티 고유 기본 정보 + 순수 과거 회차(< chapterOrder) 로그만을 서명에 반영
  const entitySignature = targetEntities
    .map(e => {
      const m = e.characterMeta;
      const priorLogs = characterHistoryLogs
        .filter(l => l.characterId === e.id && l.chapterOrder < chapterOrder)
        .sort((a, b) => {
          if (a.chapterOrder !== b.chapterOrder) return a.chapterOrder - b.chapterOrder;
          return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
        });
      const lastPrior = priorLogs.length > 0 ? priorLogs[priorLogs.length - 1] : null;
      const priorSig = lastPrior
        ? `${lastPrior.chapterOrder}:${formatHistoryLogNarrative(lastPrior)}`
        : '';
      return `${e.id}:${e.category}:${e.name}:${(m?.aliases || []).join(',')}:${m?.lifecycleState || 'active'}:${e.summary || ''}:${priorSig}`;
    })
    .sort()
    .join('|');

  const contentHash = computeDjb2Hash(
    `v3_natural_narrative_${includeConsistencyCheck ? 'cons1' : 'cons0'}::${plainText}::${entitySignature}`
  );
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
            consistencyIssues: parsedCache.consistencyIssues || [],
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
    throw new Error('이미 현재 회차의 아카이브 서사 변화 분석이 진행 중입니다.');
  }

  const remainingCooldown = getRemainingExtractCooldownSec(episodeId);
  if (remainingCooldown > 0) {
    throw new Error(`API 쿼터 보호를 위해 ${remainingCooldown}초 후에 다시 재분석할 수 있습니다.`);
  }

  inFlightByEpisode[episodeId] = true;

  try {
    const compactEntities = targetEntities.map(e => {
      const baseName = e.name.replace(/\s*\([^)]*\)\s*/g, '').trim();
      const aliases = Array.from(
        new Set([baseName, ...(e.characterMeta?.aliases || [])].filter(Boolean))
      );
      const baseline = baselineByEntityId[e.id];
      const recentPriorLogs = characterHistoryLogs
        .filter(l => l.characterId === e.id && l.chapterOrder < chapterOrder)
        .sort((a, b) => {
          if (a.chapterOrder !== b.chapterOrder) return a.chapterOrder - b.chapterOrder;
          return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
        })
        .slice(-2)
        .map(l => `제 ${l.chapterOrder}화: ${formatHistoryLogNarrative(l)}`);

      return {
        entityId: e.id,
        category: CATEGORY_PROMPT_LABEL[e.category] || e.category,
        name: e.name,
        aliases,
        beforeSummary: baseline.beforeSummary,
        ...(e.characterMeta?.lifecycleState && e.characterMeta.lifecycleState !== 'active'
          ? { lifecycleState: e.characterMeta.lifecycleState }
          : {}),
        ...(recentPriorLogs.length > 0 ? { recentHistory: recentPriorLogs } : {}),
      };
    });

    const manuscriptSlice = buildCompactManuscriptWindow(plainText);

    const consistencySchemaAppendix = includeConsistencyCheck
      ? `,\n  "issues": [
    {
      "entityId": "충돌한 entityId 그대로 입력 (모순이 없으면 빈 배열 [])",
      "entityName": "항목 이름",
      "ruleType": "physical_injury_conflict | spatial_location_conflict | power_skill_conflict | world_lore_item_conflict | social_identity_conflict 중 택1",
      "severity": "critical | warning 중 택1",
      "conflictTitle": "35자 이내 설정 오류 요약 제목",
      "description": "직전 설정(beforeSummary 및 recentHistory)과 현재 묘사가 논리적으로 모순되는 이유(회상·꿈·정상 회복 서술은 제외)",
      "priorBaselineText": "근거가 된 직전 설정 구절",
      "evidenceQuote": "원고 내 실제 충돌 문장 1줄 그대로 발췌",
      "suggestedResolution": "해결 제안 또는 설정 변경 요약 초안",
      "confidence": "high"
    },
    {
      "entityId": "또 다른 충돌이 발견될 경우 (복수 개의 설정 모순 발견 시 빠짐없이 객체로 모두 수록)",
      "entityName": "두 번째 충돌 항목 이름",
      "ruleType": "power_skill_conflict",
      "severity": "warning",
      "conflictTitle": "두 번째 모순 핵심 요약",
      "description": "두 번째 모순 설명",
      "priorBaselineText": "근거 설정",
      "evidenceQuote": "원고 내 두 번째 충돌 문장 1줄",
      "suggestedResolution": "해결 제안",
      "confidence": "high"
    }
  ]`
      : '';

    const userPrompt = `[분석 대상 회차]
제 ${chapterOrder}화 (${episodeTitle || '제목 없음'})

[등록된 아카이브 항목 목록 (JSON)]
${JSON.stringify(compactEntities, null, 2)}

[원고 본문]
${manuscriptSlice}

위 원고에서 등록된 아카이브 항목(인물·장소·장비/아이템·기술/마법·기타)에 발생한 의미 있는 핵심 사건·상태·서사 변화${
      includeConsistencyCheck ? '와 명백한 설정 오류(설붕) 모순 여부' : ''
    }를 아래 JSON 형식으로 반환하세요.
★ 자연어 서사 요약 핵심 원칙: 정형화된 키워드 나열이나 지나친 단문 축약을 피하고, 이번 회차에서 대상이 겪은 상태 변화·위치 이동·핵심 사건과 맥락이 하나도 빠지지 않도록 완결된 자연어 핵심 문장(50~200자 내외, 1~2문장)으로 narrativeSummary에 서술하세요.
${
  includeConsistencyCheck
    ? '★ 설정 모순 전수 검출 원칙: 원고 내에 2개 이상의 서로 다른 설정 충돌(동일 인물의 서로 다른 사건 오류 포함)이 존재하는 경우, 절대 1개만 쓰고 끝내지 말고 검출된 모든 모순을 issues 배열에 각각 객체로 빠짐없이 모두 포함하세요.'
    : ''
}

{
  "changes": [
    {
      "entityId": "등록된 entityId 그대로 입력",
      "entityName": "아카이브 항목 이름",
      "eventTitle": "28자 이내 간결한 사건 소제목 (예: 눈의 부상과 성광 마력 각성)",
      "narrativeSummary": "이번 회차에서 발생한 상태 변화·위치 이동·핵심 행적과 맥락이 빠짐없이 담긴 자연스러운 1~2문장(50~200자)",
      "quoteSnippet": "원고 내 실제 근거 문장 1줄 그대로 발췌",
      "confidence": "high"
    }
  ]${consistencySchemaAppendix}
}`;

    const entityLookupById: { [id: string]: ArchiveItem } = {};
    targetEntities.forEach(e => {
      entityLookupById[e.id] = e;
    });

    const parseExtractionJson = (
      rawText: string
    ): { changes: ExtractedCharacterChange[]; issues: ConsistencyIssue[] } => {
      const cleaned = rawText
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();

      const parsed = JSON.parse(cleaned) as { changes?: unknown[]; issues?: unknown[] };
      const parsedIssues = includeConsistencyCheck
        ? parseRawAiConsistencyIssues(
            parsed?.issues || [],
            episodeId,
            chapterOrder,
            targetEntities
          )
        : [];

      if (!parsed || !Array.isArray(parsed.changes)) {
        return { changes: [], issues: parsedIssues };
      }

      const results: ExtractedCharacterChange[] = [];
      const seenDedupeKeys = new Set<string>();

      parsed.changes.forEach(rawItem => {
        if (!rawItem || typeof rawItem !== 'object') return;
        const item = rawItem as Record<string, unknown>;

        const rawId =
          typeof item.entityId === 'string'
            ? item.entityId
            : typeof item.characterId === 'string'
            ? item.characterId
            : undefined;
        const rawName =
          typeof item.entityName === 'string'
            ? item.entityName
            : typeof item.characterName === 'string'
            ? item.characterName
            : undefined;

        let matchedEntity: ArchiveItem | undefined = rawId ? entityLookupById[rawId] : undefined;

        if (!matchedEntity && rawName) {
          const candidateName = rawName.replace(/\s*\([^)]*\)\s*/g, '').trim();
          matchedEntity = targetEntities.find(e => {
            const stripped = e.name.replace(/\s*\([^)]*\)\s*/g, '').trim();
            return (
              e.name === rawName ||
              stripped === candidateName ||
              (e.characterMeta?.aliases || []).includes(candidateName)
            );
          });
        }

        if (!matchedEntity) return;

        const baseline = baselineByEntityId[matchedEntity.id];
        const rawSummary =
          typeof item.narrativeSummary === 'string'
            ? item.narrativeSummary.trim()
            : typeof item.description === 'string'
            ? item.description.trim()
            : '';
        const rawTitle = typeof item.eventTitle === 'string' ? item.eventTitle.trim() : '';

        const narrativeSummary = rawSummary || rawTitle;
        if (!narrativeSummary) return;
        if (baseline.beforeSummary && narrativeSummary === baseline.beforeSummary.trim()) {
          return;
        }

        const eventTitle = rawTitle || deriveShortHeadline(narrativeSummary);

        // 동일 엔티티 + 동일 요약 중복 방지 (서로 다른 별개 사건은 복수 허용)
        const dedupeKey = `${matchedEntity.id}::${narrativeSummary}`;
        if (seenDedupeKeys.has(dedupeKey)) return;
        seenDedupeKeys.add(dedupeKey);

        const quoteSnippet =
          typeof item.quoteSnippet === 'string' ? item.quoteSnippet.trim().slice(0, 150) : '';
        const confidence: 'high' | 'medium' = item.confidence === 'medium' ? 'medium' : 'high';

        results.push({
          characterId: matchedEntity.id,
          characterName: matchedEntity.name,
          category: matchedEntity.category,
          eventTitle,
          narrativeSummary,
          quoteSnippet,
          confidence,
        });
      });

      return { changes: results, issues: parsedIssues };
    };

    const effectiveSystemInstruction = includeConsistencyCheck
      ? `${SYSTEM_INSTRUCTION}\n\n[원패스 동시 설정 오류(설붕) 검증 추가 지시]\n- \`issues\` 배열에는 직전 설정(beforeSummary 및 recentHistory)과 현재 원고 묘사가 명백히 모순되는 경우(치유 서술 없는 중상자 액션, 이동 서술 없는 원거리 순간이동, 미습득 고위 스킬 남발, 파괴·분실 아이템 사용 등)만 담으세요.\n- 회상, 꿈, 환영, 정상적인 회복/이동 서술이 있는 경우는 모순이 아니므로 제외하고, 충돌이 없으면 \`"issues": []\` 를 반환하세요.`
      : SYSTEM_INSTRUCTION;

    lastNetworkCallAtByEpisode[episodeId] = Date.now();
    const aiRes = await executeMultiAiChain<{
      changes: ExtractedCharacterChange[];
      issues: ConsistencyIssue[];
    }>(userPrompt, effectiveSystemInstruction, parseExtractionJson);

    const analyzedAt = new Date().toISOString();
    const cachePayload: CachedExtractionEntry = {
      contentHash,
      changes: aiRes.data.changes,
      consistencyIssues: aiRes.data.issues,
      providerName: aiRes.providerName,
      analyzedAt,
    };

    try {
      localStorage.setItem(cacheKey, JSON.stringify(cachePayload));
    } catch {
      // 로컬스토리지 용량 한도 초과 시 무시
    }

    // 원패스 통합 실행 시 단독 설정 오류 검사 캐시(novelflow_consistency_cache)도 동시에 워밍하여 중복 과금 원천 차단
    if (includeConsistencyCheck) {
      const activeForCons = archiveItems
        .filter(item =>
          extractMatchTokens(item).some(token => {
            if (!token) return false;
            let from = 0;
            while (from < plainText.length) {
              const idx = plainText.indexOf(token, from);
              if (idx === -1) return false;
              if (isValidKoreanTokenBoundary(plainText, idx, idx + token.length)) return true;
              from = idx + 1;
            }
            return false;
          })
        )
        .slice(0, 25);

      const consHash = computeConsistencyContentHash(
        plainText,
        activeForCons,
        characterHistoryLogs,
        chapterOrder
      );
      saveTier2ConsistencyCache(
        episodeId,
        consHash,
        aiRes.data.issues,
        aiRes.providerName,
        analyzedAt
      );
    }

    return {
      changes: aiRes.data.changes,
      consistencyIssues: aiRes.data.issues,
      providerName: aiRes.providerName,
      isFromCache: false,
      contentHash,
      analyzedAt,
    };
  } finally {
    delete inFlightByEpisode[episodeId];
  }
}
