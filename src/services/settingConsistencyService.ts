import type {
  ArchiveCategory,
  ArchiveItem,
  CharacterHistoryLog,
  ConsistencyIssue,
  ConsistencyRuleType,
  ConsistencySeverity,
} from '../components/workspace/types';
import {
  extractMatchTokens,
  formatHistoryLogNarrative,
  isValidKoreanTokenBoundary,
} from '../hooks/useCharacterEntityHighlights';
import {
  buildConsistencyFingerprint,
  stripHtmlForValidation,
} from '../utils/localConsistencyValidator';
import {
  computeDjb2Hash,
  resolvePreChapterBaseline,
} from './characterHistoryAiService';
import { executeMultiAiChain } from './multiAiService';

// ============================================================================
// Tier 2: On-Demand AI Narrative Consistency Checker Service
// 4중 비용·쿼터 안전장치:
// 1) 최소 분량(100자) 및 현재 회차 실제 등장 아카이브 엔티티 슬라이싱 (비등장 항목 100% 제외)
// 2) 승인·무시 전후 불변 DJB2 해시 로컬 캐시 (`novelflow_consistency_cache_${episodeId}`)
// 3) 에피소드별 in-flight 중복 잠금 및 15초 쿨다운
// 4) 최대 6,000자 스마트 원고 윈도우 + 직전 요약 압축 프롬프트 & multiAiService 폴백 체인
// ============================================================================

export interface Tier2ConsistencyCheckResult {
  issues: ConsistencyIssue[];
  providerName: string;
  isFromCache: boolean;
  contentHash: string;
  analyzedAt: string;
}

interface CachedConsistencyEntry {
  contentHash: string;
  issues: ConsistencyIssue[];
  providerName: string;
  analyzedAt: string;
}

const CONSISTENCY_COOLDOWN_MS = 15_000;
const MIN_CONSISTENCY_CHARS = 100;
const MAX_CONSISTENCY_WINDOW_CHARS = 6_000;
const MAX_ACTIVE_ENTITIES = 25;

const lastConsistencyCallAtByEpisode: { [episodeId: string]: number } = {};
const consistencyInFlightByEpisode: { [episodeId: string]: boolean } = {};

const VALID_TIER2_RULES = new Set<ConsistencyRuleType>([
  'physical_injury_conflict',
  'spatial_location_conflict',
  'power_skill_conflict',
  'world_lore_item_conflict',
  'social_identity_conflict',
]);

const CATEGORY_KO_LABEL: Record<ArchiveCategory, string> = {
  character: '인물',
  equipment: '장비/아이템',
  location: '장소/세계',
  skill: '기술/마법',
  etc: '기타 설정',
};

const CONSISTENCY_SYSTEM_INSTRUCTION = `당신은 한국 웹소설 설정 오류(설붕) 정밀 감사(Continuity & Contradiction Auditor) 전문 AI입니다.
주어진 [등장 엔티티의 직전 회차 기준 설정(Baseline)]과 [현재 회차 원고 본문]을 대조하여, 독자가 읽었을 때 명백히 설정 충돌로 느낄 만한 논리적·서사적 모순만 엄격하게 검출하세요.

[5대 중점 검출 항목 (ruleType)]
1. physical_injury_conflict: 직전 상태에 기록된 중상·골절·절단·실명·마력 고갈·저주 등이 치유 과정 서술 없이 멀쩡하게 동작하는 경우
2. spatial_location_conflict: 직전 체류 위치와 물리적으로 멀리 떨어진 장소에 이동 경과나 포탈/탑승 묘사 없이 즉시 나타나는 경우
3. power_skill_conflict: 직전 경지/서클보다 아득히 높은 기술을 각성 서술 없이 남발하거나, 파괴·봉인·미습득 스킬을 그대로 사용하는 경우
4. world_lore_item_conflict: 이미 파손/분실/타인에게 양도한 아이템을 소지하고 있거나, 파괴/폐쇄된 장소가 온전하게 묘사되는 경우
5. social_identity_conflict: 파문·해임·수배·적대 상태임에도 아무런 위장이나 설명 없이 기존 직위 권한을 행사하거나 우호 관계처럼 행동하는 경우

[오탐 방지 절대 수칙 (False-Positive Suppression)]
- 과거 회상, 꿈, 환영, 비유적 관용구("죽을 만큼 아팠다", "날아갈 듯이"), 등장인물의 거짓말·블러핑 대사는 설정 오류가 아니므로 절대 검출하지 마세요.
- 이번 회차 본문 안에서 정당한 변화 과정(예: 치유 포션 복용, 마차로 사흘 이동, 위기 속 각성)이 서술되어 있다면 정상 전개이므로 제외하세요.
- 명백한 충돌이 없으면 억지로 지적하지 말고 반드시 { "issues": [] } 를 반환하세요.

[★ 복수 모순 전수 검출 원칙 (매우 중요)]
- 원고 내에 설정 모순이 2개 이상 존재하는 경우(동일 인물의 서로 다른 모순, 또는 서로 다른 인물·장소·아이템의 모순 등), 절대 1개만 쓰고 끝내지 마세요.
- 발견된 모든 설정 충돌을 빠짐없이 각각 독립된 객체로 만들어 "issues" 배열에 전부 담으세요. (오류가 2개면 issues 배열에 2개의 객체, 3개면 3개의 객체 모두 수록)

[출력 규칙]
- 마크다운 코드블록 없이 순수 JSON 문자열만 반환하세요.
- priorBaselineText에는 입력된 Baseline 중 충돌 근거가 된 기존 설정 구절을 명시하세요.
- evidenceQuote에는 반드시 원고 본문에 실제로 존재하는 문제 문장 1줄(120자 이내)을 토씨 하나 바꾸지 않고 그대로 발췌하세요.`;

export function getRemainingConsistencyCooldownSec(episodeId: string): number {
  const lastAt = lastConsistencyCallAtByEpisode[episodeId];
  if (!lastAt) return 0;
  const elapsed = Date.now() - lastAt;
  if (elapsed >= CONSISTENCY_COOLDOWN_MS) return 0;
  return Math.ceil((CONSISTENCY_COOLDOWN_MS - elapsed) / 1000);
}

function hasValidEntityMention(plainText: string, item: ArchiveItem): boolean {
  const tokens = extractMatchTokens(item);
  return tokens.some(token => {
    if (!token) return false;
    let from = 0;
    while (from < plainText.length) {
      const idx = plainText.indexOf(token, from);
      if (idx === -1) return false;
      if (isValidKoreanTokenBoundary(plainText, idx, idx + token.length)) return true;
      from = idx + 1;
    }
    return false;
  });
}

function sliceManuscriptForConsistency(
  plainText: string,
  activeEntities: ArchiveItem[],
  maxChars: number = MAX_CONSISTENCY_WINDOW_CHARS
): string {
  if (plainText.length <= maxChars) {
    return plainText;
  }

  const headLen = 2_500;
  const tailLen = 2_500;
  const midBudget = maxChars - headLen - tailLen;

  const middleRegion = plainText.slice(headLen, plainText.length - tailLen);
  if (middleRegion.length <= midBudget || activeEntities.length === 0) {
    return `${plainText.slice(0, headLen + Math.floor(midBudget / 2))}\n\n...[중간 생략]...\n\n${plainText.slice(-(tailLen + Math.floor(midBudget / 2)))}`;
  }

  // 중간 구간에서 등장 엔티티 토큰 밀도가 가장 높은 1,000자 윈도우 추출
  const allTokens = activeEntities.flatMap(e => extractMatchTokens(e));
  let bestOffset = 0;
  let bestScore = -1;
  const step = 250;

  for (let offset = 0; offset + midBudget <= middleRegion.length; offset += step) {
    const chunk = middleRegion.slice(offset, offset + midBudget);
    let score = 0;
    for (let t = 0; t < allTokens.length; t++) {
      if (chunk.includes(allTokens[t])) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestOffset = offset;
    }
  }

  const midExcerpt = middleRegion.slice(bestOffset, bestOffset + midBudget);
  return `${plainText.slice(0, headLen)}\n\n...[중략]...\n\n${midExcerpt}\n\n...[중략]...\n\n${plainText.slice(-tailLen)}`;
}

export function computeConsistencyContentHash(
  plainText: string,
  activeEntities: ArchiveItem[],
  characterHistoryLogs: CharacterHistoryLog[],
  chapterOrder: number
): string {
  // 승인·무시 처리에 의해 변하지 않는 엔티티 기본 정보 + 순수 과거 회차(< chapterOrder) 로그만으로 서명 구성
  const sig = activeEntities
    .map(e => {
      const priorLogs = characterHistoryLogs
        .filter(l => l.characterId === e.id && l.chapterOrder < chapterOrder)
        .sort((a, b) => {
          if (a.chapterOrder !== b.chapterOrder) return a.chapterOrder - b.chapterOrder;
          return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
        });
      const lastPrior = priorLogs.length > 0 ? priorLogs[priorLogs.length - 1] : null;
      const priorText = lastPrior
        ? `${lastPrior.chapterOrder}:${formatHistoryLogNarrative(lastPrior)}`
        : '';
      return `${e.id}:${e.category}:${e.name}:${(e.characterMeta?.aliases || []).join(',')}:${e.characterMeta?.lifecycleState || 'active'}:${e.summary || ''}:${priorText}`;
    })
    .sort()
    .join('|');

  return computeDjb2Hash(`v2_natural_cons::${plainText}::${sig}`);
}

export function saveTier2ConsistencyCache(
  episodeId: string,
  contentHash: string,
  issues: ConsistencyIssue[],
  providerName: string,
  analyzedAt: string
): void {
  const cacheKey = `novelflow_consistency_cache_${episodeId}`;
  const payload: CachedConsistencyEntry = {
    contentHash,
    issues,
    providerName,
    analyzedAt,
  };
  try {
    localStorage.setItem(cacheKey, JSON.stringify(payload));
  } catch {
    // 로컬스토리지 용량 초과 시 무시
  }
}

export function loadCachedTier2ConsistencyIssues(params: {
  episodeId: string;
  chapterOrder: number;
  rawHtmlContent: string;
  archiveItems: ArchiveItem[];
  characterHistoryLogs: CharacterHistoryLog[];
}): Tier2ConsistencyCheckResult | null {
  const { episodeId, chapterOrder, rawHtmlContent, archiveItems, characterHistoryLogs } = params;
  const plainText = stripHtmlForValidation(rawHtmlContent);
  if (!plainText) return null;

  const activeEntities = archiveItems
    .filter(item => hasValidEntityMention(plainText, item))
    .slice(0, MAX_ACTIVE_ENTITIES);

  const contentHash = computeConsistencyContentHash(
    plainText,
    activeEntities,
    characterHistoryLogs,
    chapterOrder
  );

  const cacheKey = `novelflow_consistency_cache_${episodeId}`;
  try {
    const raw = localStorage.getItem(cacheKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedConsistencyEntry;
    if (parsed.contentHash === contentHash && Array.isArray(parsed.issues)) {
      return {
        issues: parsed.issues,
        providerName: parsed.providerName,
        isFromCache: true,
        contentHash,
        analyzedAt: parsed.analyzedAt,
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function parseRawAiConsistencyIssues(
  rawList: unknown[],
  episodeId: string,
  chapterOrder: number,
  candidateEntities: ArchiveItem[]
): ConsistencyIssue[] {
  if (!Array.isArray(rawList)) return [];

  const lookupById: { [id: string]: ArchiveItem } = {};
  candidateEntities.forEach(e => {
    lookupById[e.id] = e;
  });

  const normalized: ConsistencyIssue[] = [];
  const seenFingerprints = new Set<string>();

  rawList.forEach((rawItem, idx) => {
    if (!rawItem || typeof rawItem !== 'object') return;
    const item = rawItem as Record<string, unknown>;

    const rawRule = typeof item.ruleType === 'string' ? (item.ruleType as ConsistencyRuleType) : null;
    const ruleType: ConsistencyRuleType =
      rawRule && VALID_TIER2_RULES.has(rawRule) ? rawRule : 'world_lore_item_conflict';

    const rawSev = item.severity;
    const severity: ConsistencySeverity =
      rawSev === 'critical' || rawSev === 'info' ? rawSev : 'warning';

    const rawEntityId = typeof item.entityId === 'string' ? item.entityId : undefined;
    const rawEntityName = typeof item.entityName === 'string' ? item.entityName.trim() : undefined;

    let matchedEntity: ArchiveItem | undefined = rawEntityId ? lookupById[rawEntityId] : undefined;
    if (!matchedEntity && rawEntityName) {
      const strippedTarget = rawEntityName.replace(/\s*\([^)]*\)\s*/g, '').trim();
      matchedEntity = candidateEntities.find(e => {
        const stripped = e.name.replace(/\s*\([^)]*\)\s*/g, '').trim();
        return (
          e.name === rawEntityName ||
          stripped === strippedTarget ||
          (e.characterMeta?.aliases || []).includes(strippedTarget)
        );
      });
    }

    const conflictTitle = typeof item.conflictTitle === 'string' ? item.conflictTitle.trim() : '';
    const description = typeof item.description === 'string' ? item.description.trim() : '';
    const evidenceQuote =
      typeof item.evidenceQuote === 'string' ? item.evidenceQuote.trim().slice(0, 160) : '';
    const priorBaselineText =
      typeof item.priorBaselineText === 'string' ? item.priorBaselineText.trim() : '기존 아카이브 설정';
    const suggestedResolution =
      typeof item.suggestedResolution === 'string' && item.suggestedResolution.trim()
        ? item.suggestedResolution.trim()
        : undefined;

    if (!conflictTitle || !description || !evidenceQuote) return;

    const entityId = matchedEntity?.id;
    const fp = buildConsistencyFingerprint(ruleType, entityId, evidenceQuote);
    if (seenFingerprints.has(fp)) return;
    seenFingerprints.add(fp);

    const confidence: 'high' | 'medium' = item.confidence === 'medium' ? 'medium' : 'high';

    normalized.push({
      id: `t2-${episodeId.slice(0, 8)}-${idx}-${(fp.split(':')[2] || '').slice(0, 6)}`,
      tier: 'tier2_ai',
      ruleType,
      severity,
      episodeId,
      chapterOrder,
      entityId,
      entityName: matchedEntity?.name || rawEntityName,
      entityCategory: matchedEntity?.category,
      conflictTitle,
      description,
      priorBaselineText,
      evidenceQuote,
      suggestedResolution,
      confidence,
      fingerprint: fp,
    });
  });

  return normalized;
}

export async function runTier2ConsistencyCheck(params: {
  episodeId: string;
  episodeTitle: string;
  chapterOrder: number;
  rawHtmlContent: string;
  archiveItems: ArchiveItem[];
  characterHistoryLogs?: CharacterHistoryLog[];
  forceRefresh?: boolean;
}): Promise<Tier2ConsistencyCheckResult> {
  const {
    episodeId,
    episodeTitle,
    chapterOrder,
    rawHtmlContent,
    archiveItems,
    characterHistoryLogs = [],
    forceRefresh = false,
  } = params;

  const plainText = stripHtmlForValidation(rawHtmlContent);
  const nonSpaceLen = plainText.replace(/\s+/g, '').length;

  if (nonSpaceLen < MIN_CONSISTENCY_CHARS) {
    throw new Error(
      `원고 분량이 너무 짧습니다 (현재 공백 제외 ${nonSpaceLen}자). 최소 ${MIN_CONSISTENCY_CHARS}자 이상 작성한 뒤 설정 오류 검사를 실행해주세요.`
    );
  }

  if (archiveItems.length === 0) {
    throw new Error(
      '아카이브에 등록된 설정 항목이 없습니다. 먼저 인물·장소·스킬·아이템 등을 아카이브에 등록해주세요.'
    );
  }

  // 1단계: 현재 회차 본문에 실제 등장한 엔티티만 정밀 슬라이싱
  const activeEntities = archiveItems
    .filter(item => hasValidEntityMention(plainText, item))
    .slice(0, MAX_ACTIVE_ENTITIES);

  const contentHash = computeConsistencyContentHash(
    plainText,
    activeEntities,
    characterHistoryLogs,
    chapterOrder
  );

  // 본문 내 등장한 아카이브 항목이 0개면 LLM 호출 없이 비용 0원 즉시 반환
  if (activeEntities.length === 0) {
    const analyzedAt = new Date().toISOString();
    return {
      issues: [],
      providerName: '로컬 사전 필터 (본문 등장 설정 없음)',
      isFromCache: true,
      contentHash,
      analyzedAt,
    };
  }

  // 2단계: 로컬 캐시 확인
  if (!forceRefresh) {
    const cached = loadCachedTier2ConsistencyIssues({
      episodeId,
      chapterOrder,
      rawHtmlContent,
      archiveItems,
      characterHistoryLogs,
    });
    if (cached) {
      return cached;
    }
  }

  // 3단계: 중복 실행 잠금 및 15초 쿨다운 검사
  if (consistencyInFlightByEpisode[episodeId]) {
    throw new Error('이미 현재 회차의 AI 설정 모순 검증이 진행 중입니다.');
  }

  const remainingCooldown = getRemainingConsistencyCooldownSec(episodeId);
  if (remainingCooldown > 0) {
    throw new Error(`API 쿼터 보호를 위해 ${remainingCooldown}초 후에 다시 재검증할 수 있습니다.`);
  }

  consistencyInFlightByEpisode[episodeId] = true;

  try {
    const entityBaselines = activeEntities.map(entity => {
      const base = resolvePreChapterBaseline(entity, characterHistoryLogs, chapterOrder);
      const recentHistory = characterHistoryLogs
        .filter(l => l.characterId === entity.id && l.chapterOrder < chapterOrder)
        .sort((a, b) => b.chapterOrder - a.chapterOrder)
        .slice(0, 8)
        .map(l => `제 ${l.chapterOrder}화: ${formatHistoryLogNarrative(l).slice(0, 200)}`);

      const baseName = entity.name.replace(/\s*\([^)]*\)\s*/g, '').trim();
      const aliases = Array.from(
        new Set([baseName, ...(entity.characterMeta?.aliases || [])].filter(Boolean))
      );

      return {
        entityId: entity.id,
        category: CATEGORY_KO_LABEL[entity.category] || entity.category,
        name: entity.name,
        aliases,
        summary: entity.summary?.trim() || undefined,
        priorSummary: base.beforeSummary,
        ...(entity.characterMeta?.lifecycleState &&
        entity.characterMeta.lifecycleState !== 'active'
          ? { lifecycleState: entity.characterMeta.lifecycleState }
          : {}),
        ...(recentHistory.length > 0 ? { recentHistory } : {}),
      };
    });

    const manuscriptWindow = sliceManuscriptForConsistency(plainText, activeEntities);

    const userPrompt = `[검증 대상 회차]
제 ${chapterOrder}화 (${episodeTitle || '제목 없음'})

[이번 회차 등장 아카이브 엔티티의 직전 설정 Baseline (JSON)]
${JSON.stringify(entityBaselines, null, 2)}

[현재 회차 원고 본문]
${manuscriptWindow}

위 직전 설정(Baseline)과 현재 원고 본문 사이에 명백한 논리적·서사적 설정 충돌(설붕)이 존재하는지 검증하여 아래 JSON 형식으로 반환하세요.
★ 복수 모순 전수 검출 원칙: 원고 내에 서로 다른 설정 충돌(동일 인물의 서로 다른 사건 오류 포함)이 2개 이상 존재하는 경우, 절대 1개만 쓰고 끝내지 말고 검출된 모든 모순을 issues 배열에 각각 객체로 빠짐없이 전부 포함하세요. (오류가 없으면 issues: [])

{
  "issues": [
    {
      "entityId": "충돌한 첫 번째 entityId",
      "entityName": "첫 번째 엔티티 이름",
      "ruleType": "physical_injury_conflict | spatial_location_conflict | power_skill_conflict | world_lore_item_conflict | social_identity_conflict 중 택1",
      "severity": "critical | warning 중 택1",
      "conflictTitle": "35자 이내 핵심 충돌 요약 제목",
      "description": "기존 설정과 현재 묘사가 왜 충돌하는지 1~2문장으로 명확히 설명",
      "priorBaselineText": "근거가 된 직전 설정 요약 구절",
      "evidenceQuote": "원고 본문 내 문제 문장 1줄 그대로 발췌",
      "suggestedResolution": "아카이브에 추가할 상태 변경 요약문 초안 또는 원고 수정 제안",
      "confidence": "high"
    },
    {
      "entityId": "충돌한 두 번째 entityId (2개 이상 충돌 시 빠짐없이 추가)",
      "entityName": "두 번째 엔티티 이름",
      "ruleType": "power_skill_conflict",
      "severity": "warning",
      "conflictTitle": "두 번째 모순 요약 제목",
      "description": "두 번째 모순 설명",
      "priorBaselineText": "기존 설정 구절",
      "evidenceQuote": "원고 본문 내 두 번째 문제 문장 1줄 발췌",
      "suggestedResolution": "해결 제안",
      "confidence": "high"
    }
  ]
}`;

    const parseFn = (rawText: string): ConsistencyIssue[] => {
      const cleaned = rawText
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
      const parsed = JSON.parse(cleaned) as { issues?: unknown[] };
      return parseRawAiConsistencyIssues(
        parsed?.issues || [],
        episodeId,
        chapterOrder,
        activeEntities
      );
    };

    lastConsistencyCallAtByEpisode[episodeId] = Date.now();
    const aiRes = await executeMultiAiChain<ConsistencyIssue[]>(
      userPrompt,
      CONSISTENCY_SYSTEM_INSTRUCTION,
      parseFn
    );

    const analyzedAt = new Date().toISOString();
    saveTier2ConsistencyCache(
      episodeId,
      contentHash,
      aiRes.data,
      aiRes.providerName,
      analyzedAt
    );

    return {
      issues: aiRes.data,
      providerName: aiRes.providerName,
      isFromCache: false,
      contentHash,
      analyzedAt,
    };
  } finally {
    delete consistencyInFlightByEpisode[episodeId];
  }
}
