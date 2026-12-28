import type {
  ArchiveCategory,
  ArchiveItem,
  CharacterHistoryLog,
} from '../components/workspace/types';
import {
  buildAnchorMergedManuscript,
  extractMatchTokens,
  formatHistoryLogNarrative,
  formatLegacyCharacterMetaSummary,
  isValidKoreanTokenBoundary,
} from '../hooks/useCharacterEntityHighlights';
import { invokeAiEdgeFunction } from './multiAiService';
import { safeGetItem, safeSetItem } from '../lib/safeStorage';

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
  providerName: string;
  isFromCache: boolean;
  contentHash: string;
  analyzedAt: string;
  wasTruncated?: boolean;
}

interface CachedExtractionEntry {
  contentHash: string;
  changes: ExtractedCharacterChange[];
  providerName: string;
  analyzedAt: string;
  wasTruncated?: boolean;
}

const COOLDOWN_MS = 15_000;
const MIN_PLAIN_TEXT_CHARS = 100;
const MAX_MATCHED_ENTITIES = 35;
const MAX_UNMATCHED_FALLBACK_ENTITIES = 10;

const lastNetworkCallAtByEpisode: { [episodeId: string]: number } = {};
const inFlightByEpisode: { [episodeId: string]: boolean } = {};

const CATEGORY_PROMPT_LABEL: Record<ArchiveCategory, string> = {
  character: '인물',
  equipment: '장비/아이템',
  location: '장소/세계',
  skill: '기술/마법',
  etc: '기타 설정',
};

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
): { promptEntities: ArchiveItem[]; matchedEntities: ArchiveItem[] } {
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

  // 본문에 실제로 등장한 엔티티가 있다면 해당 엔티티들에 AI 주의력을 집중시키고,
  // 비등장 엔티티는 노이즈 최소화를 위해 소수만 보조 포함 (0건일 때만 폴백 최대 25개)
  if (matched.length > 0) {
    const cappedMatched = matched.slice(0, MAX_MATCHED_ENTITIES);
    const extraAllowance = Math.min(
      MAX_UNMATCHED_FALLBACK_ENTITIES,
      Math.max(0, MAX_MATCHED_ENTITIES - cappedMatched.length)
    );
    return {
      promptEntities: [...cappedMatched, ...unmatched.slice(0, extraAllowance)],
      matchedEntities: cappedMatched,
    };
  }

  return {
    promptEntities: unmatched.slice(0, 25),
    matchedEntities: [],
  };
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

  const { plainText, entities } = validation;
  const { promptEntities: targetEntities, matchedEntities } = selectRelevantEntitiesForPrompt(
    entities,
    plainText
  );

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
      return `${e.id}:${e.category}:${e.name}:${(m?.aliases || []).join(',')}:${e.summary || ''}:${priorSig}`;
    })
    .sort()
    .join('|');

  const contentHash = computeDjb2Hash(
    `v5_pure_narrative::${plainText}::${entitySignature}`
  );
  const cacheKey = `novelflow_char_extract_cache_${episodeId}`;

  // 2단계 방어: 동일 본문 해시 캐시 적중 시 API 호출 없이 즉시 반환 (SEC-03: 캐시 원소 shape 검증)
  if (!forceRefresh) {
    try {
      const rawCache = safeGetItem(cacheKey);
      if (rawCache) {
        const parsedRaw = JSON.parse(rawCache);
        if (
          parsedRaw &&
          typeof parsedRaw === 'object' &&
          !Array.isArray(parsedRaw) &&
          typeof parsedRaw.contentHash === 'string' &&
          parsedRaw.contentHash === contentHash &&
          Array.isArray(parsedRaw.changes)
        ) {
          const validChanges = parsedRaw.changes.filter(
            (c: unknown): c is ExtractedCharacterChange =>
              Boolean(c) &&
              typeof c === 'object' &&
              !Array.isArray(c) &&
              typeof (c as { characterId?: unknown }).characterId === 'string' &&
              typeof (c as { characterName?: unknown }).characterName === 'string' &&
              typeof (c as { eventTitle?: unknown }).eventTitle === 'string' &&
              typeof (c as { narrativeSummary?: unknown }).narrativeSummary === 'string'
          );
          return {
            changes: validChanges,
            providerName:
              typeof parsedRaw.providerName === 'string' ? parsedRaw.providerName : '캐시',
            isFromCache: true,
            contentHash,
            analyzedAt:
              typeof parsedRaw.analyzedAt === 'string'
                ? parsedRaw.analyzedAt
                : new Date().toISOString(),
            wasTruncated:
              typeof parsedRaw.wasTruncated === 'boolean'
                ? parsedRaw.wasTruncated
                : plainText.length > 10_000,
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
        ...(recentPriorLogs.length > 0 ? { recentHistory: recentPriorLogs } : {}),
      };
    });

    const manuscriptSlice = buildAnchorMergedManuscript(
      plainText,
      matchedEntities.length > 0 ? matchedEntities : targetEntities
    );
    const wasTruncated = manuscriptSlice !== plainText;

    const entityLookupById: { [id: string]: ArchiveItem } = {};
    targetEntities.forEach(e => {
      entityLookupById[e.id] = e;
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

      return results;
    };

    lastNetworkCallAtByEpisode[episodeId] = Date.now();
    const aiRes = await invokeAiEdgeFunction<ExtractedCharacterChange[]>(
      'ai-character-extract',
      {
        chapterOrder,
        episodeTitle: episodeTitle || '제목 없음',
        compactEntities,
        manuscriptSlice,
      },
      parseExtractionJson
    );

    const analyzedAt = new Date().toISOString();
    const cachePayload: CachedExtractionEntry = {
      contentHash,
      changes: aiRes.data,
      providerName: aiRes.providerName,
      analyzedAt,
      wasTruncated,
    };

    safeSetItem(cacheKey, JSON.stringify(cachePayload));

    return {
      changes: aiRes.data,
      providerName: aiRes.providerName,
      isFromCache: false,
      contentHash,
      analyzedAt,
      wasTruncated,
    };
  } finally {
    delete inFlightByEpisode[episodeId];
  }
}
