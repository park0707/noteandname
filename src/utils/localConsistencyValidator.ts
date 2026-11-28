import type {
  ArchiveItem,
  CharacterHistoryLog,
  ConsistencyIssue,
  ConsistencyRuleType,
  ConsistencySeverity,
  Episode,
  IgnoredConsistencyRule,
  ProjectChronologyConfig,
} from '../components/workspace/types';
import {
  extractMatchTokens,
  formatHistoryLogNarrative,
  formatLegacyCharacterMetaSummary,
  isValidKoreanTokenBoundary,
  resolveEffectiveEpisodeYear,
} from '../hooks/useCharacterEntityHighlights';

// ============================================================================
// Tier 1: Deterministic Local Consistency Validator (Zero API Cost, < 2ms)
// 검출 대상:
// 1) 사망·소멸·파괴·영구분실 엔티티의 능동 대사/행동 등장 (+회상·기억 문맥 자동 감쇠)
// 2) 회상/외전 표기 없는 작중 연도(storyYear) 역전
// 3) 출생연도 이전 등장(음수 나이) 및 본문 내 명시적 나이 숫자 불일치(±2세 이상)
// ============================================================================

const TERMINAL_POSITIVE_RE =
  /(사망함|사망했|사망(?![가-힣])|전사함|전사했|전투\s*중\s*전사(?![가-힣])|숨을\s*거둠|목숨을\s*잃|절명함|절명했|절명(?![가-힣])|소멸함|소멸했|소멸(?![가-힣])|완파됨|완파(?![가-힣])|완전\s*파괴|영구\s*소실|영구\s*파손|산산조각\s*남|재가\s*되어\s*사라)/;

const TERMINAL_NEGATION_RE =
  /(위기|직전|모면|피했|면했|줄\s*알았으나|가짜|위장|소문|오해|뻔했|막아냈|구해냈)/;

const REVIVAL_RE =
  /(부활|되살아|생환|복원됨|복구됨|수리\s*완료|재건됨|봉인\s*해제|되찾음|회수함)/;

const FLASHBACK_CONTEXT_RE =
  /(회상|떠올렸|떠오른|기억\s*속|생전의|살아있던|살아생전|꿈속|꿈에서|환영|환각|망령|유언|목소리가\s*귓가|그날의\s*기억|예전\s*기억|과거의\s*기억)/;

const PAST_EPISODE_MARKER_RE =
  /(회상|과거|외전|프리퀄|년\s*전|기원|유년기|전생|비화)/;

const SPEECH_QUOTE_RE = /["“”'‘’「」『』]/;

const SPEECH_VERB_RE =
  /(말했|외쳤|소리쳤|중얼|속삭였|물었|답했|대답했|입을\s*열었|일갈했|읊조렸|웃으며\s*말)/;

const ACTIVE_SUBJECT_VERB_RE =
  /^(이|가|은|는|께서)\s*(직접\s*|몸소\s*|천천히\s*|빠르게\s*|조용히\s*|다시\s*)?(걸어|달려|다가와|나타나|검을|창을|마력을|스킬을|주문을|공격|휘둘|내려쳤|쏘아|막아|바라보|고개를|손을|일어섰|발동|빛을\s*뿜)/;

const AGE_NUMBER_RE =
  /(\d{1,3})\s*(세|살)(?!\s*(차이|연상|연하|어린|많은|이상|미만|이하|전후|가량|배|짜리|무렵부터))/g;

export function stripHtmlForValidation(html: string): string {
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

export function buildConsistencyFingerprint(
  ruleType: ConsistencyRuleType,
  entityId: string | undefined,
  evidenceOrKey: string
): string {
  const normKey = evidenceOrKey.replace(/\s+/g, ' ').trim().slice(0, 48);
  let hash = 5381;
  const raw = `${ruleType}::${entityId || 'ep'}::${normKey}`;
  for (let i = 0; i < raw.length; i++) {
    hash = ((hash << 5) + hash) ^ raw.charCodeAt(i);
  }
  return `${ruleType}:${entityId || 'ep'}:${(hash >>> 0).toString(16)}`;
}

export function filterIgnoredConsistencyIssues(
  issues: ConsistencyIssue[],
  ignoredRules: IgnoredConsistencyRule[],
  episodeId: string
): ConsistencyIssue[] {
  if (ignoredRules.length === 0) return issues;

  return issues.filter(issue => {
    const isIgnored = ignoredRules.some(rule => {
      if (rule.ruleType !== issue.ruleType) return false;

      if (rule.scope === 'entity_rule_permanent') {
        if (rule.entityId && issue.entityId) {
          return rule.entityId === issue.entityId;
        }
        if (rule.fingerprint) {
          return rule.fingerprint === issue.fingerprint;
        }
        return !rule.entityId && !issue.entityId;
      }

      // scope === 'episode_once'
      if (rule.episodeId !== episodeId) return false;
      if (issue.tier === 'tier2_ai' && rule.fingerprint) {
        return rule.fingerprint === issue.fingerprint;
      }
      if (rule.fingerprint && rule.fingerprint === issue.fingerprint) return true;
      if (rule.entityId && issue.entityId && rule.entityId === issue.entityId) return true;
      return false;
    });

    return !isIgnored;
  });
}

function findAllValidTokenOccurrences(plainText: string, tokens: string[]): { index: number; token: string }[] {
  const sortedTokens = [...tokens].sort((a, b) => b.length - a.length);
  const hits: { index: number; token: string }[] = [];

  sortedTokens.forEach(token => {
    if (!token) return;
    let cursor = 0;
    while (cursor < plainText.length) {
      const idx = plainText.indexOf(token, cursor);
      if (idx === -1) break;
      if (isValidKoreanTokenBoundary(plainText, idx, idx + token.length)) {
        const overlapsExisting = hits.some(
          h => idx < h.index + h.token.length && idx + token.length > h.index
        );
        if (!overlapsExisting) {
          hits.push({ index: idx, token });
        }
      }
      cursor = idx + 1;
    }
  });

  hits.sort((a, b) => a.index - b.index);
  return hits;
}

function extractSentenceAround(plainText: string, index: number, tokenLen: number): string {
  let start = index;
  while (start > 0 && plainText[start - 1] !== '\n' && !/[.!?。]/.test(plainText[start - 1])) {
    if (index - start > 75) break;
    start--;
  }

  let end = index + tokenLen;
  while (end < plainText.length && plainText[end] !== '\n' && !/[.!?。]/.test(plainText[end])) {
    if (end - (index + tokenLen) > 75) break;
    end++;
  }
  if (end < plainText.length && /[.!?。"'”’]/.test(plainText[end])) {
    end++;
    if (end < plainText.length && /["'”’]/.test(plainText[end])) {
      end++;
    }
  }

  return plainText.slice(start, end).replace(/\s+/g, ' ').trim();
}

function extractParagraphWindow(plainText: string, index: number): string {
  const start = Math.max(0, index - 160);
  const end = Math.min(plainText.length, index + 160);
  return plainText.slice(start, end);
}

function resolveTerminalStateBeforeChapter(
  entity: ArchiveItem,
  logsBefore: CharacterHistoryLog[],
  hasFutureLogs: boolean,
  appearsInLaterEpisodes: boolean
): {
  stateKind: 'none' | 'deceased_destroyed' | 'missing_sealed';
  baselineText: string;
  priorChapterOrder: number | null;
} {
  let terminalFound = false;
  let terminalReason = '';
  let terminalChapter: number | null = null;
  let lastBeforeRevived = false;

  for (let i = 0; i < logsBefore.length; i++) {
    const log = logsBefore[i];
    const combinedText = formatHistoryLogNarrative(log);
    if (!combinedText) continue;

    if (REVIVAL_RE.test(combinedText)) {
      terminalFound = false;
      terminalReason = '';
      terminalChapter = null;
      lastBeforeRevived = true;
      continue;
    }

    if (TERMINAL_POSITIVE_RE.test(combinedText) && !TERMINAL_NEGATION_RE.test(combinedText)) {
      terminalFound = true;
      terminalReason = `제 ${log.chapterOrder}화: ${combinedText}`;
      terminalChapter = log.chapterOrder;
      lastBeforeRevived = false;
    }
  }

  if (terminalFound) {
    return {
      stateKind: 'deceased_destroyed',
      baselineText: terminalReason,
      priorChapterOrder: terminalChapter,
    };
  }

  // 이후 회차 로그(hasFutureLogs) 및 이후 회차 본문 등장(appearsInLaterEpisodes)이 모두 없을 때만
  // 수동 설정된 lifecycleState / currentSummary를 기준으로 판단 (이전 로그 유무 무관 + 과거 회차 역오탐 100% 차단)
  if (!hasFutureLogs && !appearsInLaterEpisodes) {
    const meta = entity.characterMeta;
    const manualSummary = formatLegacyCharacterMetaSummary(meta);

    if (!lastBeforeRevived && meta?.lifecycleState === 'deceased_destroyed') {
      const desc = manualSummary || '아카이브 상태: 사망/소멸/완파됨';
      return { stateKind: 'deceased_destroyed', baselineText: desc, priorChapterOrder: null };
    }

    if (!lastBeforeRevived && meta?.lifecycleState === 'missing_sealed') {
      const desc = manualSummary || '아카이브 상태: 실종/봉인/분실됨';
      return { stateKind: 'missing_sealed', baselineText: desc, priorChapterOrder: null };
    }

    if (!lastBeforeRevived) {
      if (
        manualSummary &&
        TERMINAL_POSITIVE_RE.test(manualSummary) &&
        !TERMINAL_NEGATION_RE.test(manualSummary) &&
        !REVIVAL_RE.test(manualSummary)
      ) {
        return {
          stateKind: 'deceased_destroyed',
          baselineText: `아카이브 설정: ${manualSummary}`,
          priorChapterOrder: null,
        };
      }
    }
  }

  return { stateKind: 'none', baselineText: '', priorChapterOrder: null };
}

export function runLocalConsistencyValidation(params: {
  activeEpisode: Episode;
  activeEpisodeIndex: number;
  orderedEpisodes: Episode[];
  archiveItems: ArchiveItem[];
  characterHistoryLogs: CharacterHistoryLog[];
  chronologyConfig?: ProjectChronologyConfig;
  rawHtmlOverride?: string;
}): ConsistencyIssue[] {
  const {
    activeEpisode,
    activeEpisodeIndex,
    orderedEpisodes,
    archiveItems,
    characterHistoryLogs,
    chronologyConfig,
    rawHtmlOverride,
  } = params;

  const issues: ConsistencyIssue[] = [];
  const plainText = stripHtmlForValidation(rawHtmlOverride ?? activeEpisode.content);

  const isMarkedPastOrSideEpisode = PAST_EPISODE_MARKER_RE.test(
    `${activeEpisode.title || ''} ${activeEpisode.storyTimeLabel || ''}`
  );

  // --------------------------------------------------------------------------
  // Rule 2: 작중 연도(storyYear) 역전 검사
  // --------------------------------------------------------------------------
  if (activeEpisode.storyYear != null && activeEpisodeIndex > 1 && !isMarkedPastOrSideEpisode) {
    let latestPriorYear: number | null = null;
    let latestPriorChapter = 1;

    for (let i = activeEpisodeIndex - 2; i >= 0; i--) {
      const ep = orderedEpisodes[i];
      if (ep && ep.storyYear != null) {
        const epMarkedPast = PAST_EPISODE_MARKER_RE.test(`${ep.title || ''} ${ep.storyTimeLabel || ''}`);
        if (!epMarkedPast) {
          latestPriorYear = ep.storyYear;
          latestPriorChapter = i + 1;
          break;
        }
      }
    }

    if (latestPriorYear == null && chronologyConfig?.baseStartYear != null) {
      latestPriorYear = chronologyConfig.baseStartYear;
      latestPriorChapter = 1;
    }

    if (latestPriorYear != null && activeEpisode.storyYear < latestPriorYear) {
      const eraPrefix = chronologyConfig?.calendarEraName ? `${chronologyConfig.calendarEraName} ` : '';
      const fp = buildConsistencyFingerprint(
        'chronology_year_regression',
        undefined,
        `${latestPriorYear}->${activeEpisode.storyYear}`
      );
      issues.push({
        id: `t1-year-${activeEpisode.id}`,
        tier: 'tier1_local',
        ruleType: 'chronology_year_regression',
        severity: 'warning',
        episodeId: activeEpisode.id,
        chapterOrder: activeEpisodeIndex,
        conflictTitle: `작중 연도 역전 감지 (${eraPrefix}${latestPriorYear}년 → ${activeEpisode.storyYear}년)`,
        description: `제 ${latestPriorChapter}화(${eraPrefix}${latestPriorYear}년)보다 현재 회차 연도(${eraPrefix}${activeEpisode.storyYear}년)가 과거로 역전되었습니다.`,
        priorBaselineText: `제 ${latestPriorChapter}화 기준 시점: ${eraPrefix}${latestPriorYear}년`,
        priorChapterOrder: latestPriorChapter,
        evidenceQuote: activeEpisode.title || `제 ${activeEpisodeIndex}화 시점 설정`,
        suggestedResolution:
          '연도 오기입이라면 시점 연도를 수정하고, 과거 회상편이라면 보조 시점 메모에 "과거 회상"을 적어두세요.',
        confidence: 'high',
        fingerprint: fp,
      });
    }
  }

  if (!plainText) {
    return issues;
  }

  const { effectiveYear } = resolveEffectiveEpisodeYear(
    orderedEpisodes,
    activeEpisodeIndex,
    chronologyConfig
  );

  // --------------------------------------------------------------------------
  // 엔티티별 검사: Rule 1 (종료 상태 능동 등장) & Rule 3 (출생/나이 모순)
  // --------------------------------------------------------------------------
  archiveItems.forEach(entity => {
    const tokens = extractMatchTokens(entity);
    const occurrences = findAllValidTokenOccurrences(plainText, tokens);
    if (occurrences.length === 0) return;

    const entityLogs = characterHistoryLogs
      .filter(l => l.characterId === entity.id)
      .sort((a, b) => {
        if (a.chapterOrder !== b.chapterOrder) return a.chapterOrder - b.chapterOrder;
        return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      });

    const logsBefore = entityLogs.filter(l => l.chapterOrder < activeEpisodeIndex);
    const hasFutureLogs = entityLogs.some(l => l.chapterOrder >= activeEpisodeIndex);
    const appearsInLaterEpisodes =
      !hasFutureLogs &&
      activeEpisodeIndex < orderedEpisodes.length &&
      orderedEpisodes.slice(activeEpisodeIndex).some(laterEp => {
        const laterPlain = stripHtmlForValidation(laterEp.content);
        if (!laterPlain) return false;
        return findAllValidTokenOccurrences(laterPlain, tokens).length > 0;
      });

    // [Rule 1] 사망·소멸·파괴 또는 실종·봉인·분실 상태 엔티티 능동 행위/대사 감지
    const terminalCheck = resolveTerminalStateBeforeChapter(
      entity,
      logsBefore,
      hasFutureLogs,
      appearsInLaterEpisodes
    );
    if (terminalCheck.stateKind !== 'none' && !isMarkedPastOrSideEpisode) {
      let reportedTerminalCount = 0;
      const seenTerminalFps = new Set<string>();
      const isMissingSealed = terminalCheck.stateKind === 'missing_sealed';

      for (let i = 0; i < occurrences.length && reportedTerminalCount < 3; i++) {
        const occ = occurrences[i];
        const sentence = extractSentenceAround(plainText, occ.index, occ.token.length);
        const afterTokenSlice = plainText.slice(occ.index + occ.token.length, occ.index + occ.token.length + 36);

        const isSpeechAttribution =
          SPEECH_QUOTE_RE.test(sentence) && SPEECH_VERB_RE.test(sentence);
        const isActiveSubject = ACTIVE_SUBJECT_VERB_RE.test(afterTokenSlice);

        if (isSpeechAttribution || isActiveSubject) {
          const paraWindow = extractParagraphWindow(plainText, occ.index);
          // 현재 문단 안에 부활·생환·봉인 해제·회수·수리 서술이 직접 묘사된 경우 정상 전개로 제외
          if (REVIVAL_RE.test(paraWindow)) continue;

          const hasFlashbackCue = FLASHBACK_CONTEXT_RE.test(paraWindow);

          const severity: ConsistencySeverity = hasFlashbackCue
            ? 'info'
            : isMissingSealed
            ? 'warning'
            : isSpeechAttribution
            ? 'critical'
            : 'warning';

          const entityLabel = entity.category === 'character' ? '인물' : '설정 항목';
          const conflictTitle = hasFlashbackCue
            ? `${isMissingSealed ? '실종·봉인·분실' : '종료(사망·파괴)'} 상태 ${entityLabel} 등장 (회상 문맥 가능성)`
            : isMissingSealed
            ? `실종·봉인·분실 판정 ${entityLabel}(${entity.name})의 능동 등장 감지`
            : isSpeechAttribution
            ? `사망·소멸 판정 ${entityLabel}(${entity.name})의 직접 대사 감지`
            : `사망·파괴 판정 ${entityLabel}(${entity.name})의 능동 행동 감지`;

          const fp = buildConsistencyFingerprint('terminal_state_active', entity.id, sentence);
          if (seenTerminalFps.has(fp)) continue;
          seenTerminalFps.add(fp);

          issues.push({
            id: `t1-term-${entity.id}-${reportedTerminalCount}`,
            tier: 'tier1_local',
            ruleType: 'terminal_state_active',
            severity,
            episodeId: activeEpisode.id,
            chapterOrder: activeEpisodeIndex,
            entityId: entity.id,
            entityName: entity.name,
            entityCategory: entity.category,
            conflictTitle,
            description: hasFlashbackCue
              ? `이전 시점에서 ${isMissingSealed ? '실종·봉인·분실' : '사망·소멸·파괴'} 상태로 기록된 항목이나 주변에 회상 관련 표현이 함께 감지되었습니다. 의도된 회상이라면 [무시] 처리하세요.`
              : isMissingSealed
              ? `아카이브에서 실종·봉인·분실 상태로 설정된 '${entity.name}' 항목이 복귀·해제 서술 없이 능동적으로 대사하거나 행동하고 있습니다.`
              : `이전 회차에서 이미 사망·소멸·파괴된 것으로 기록된 '${entity.name}' 항목이 현재 회차에서 능동적으로 대사하거나 행동하고 있습니다.`,
            priorBaselineText: terminalCheck.baselineText,
            priorChapterOrder: terminalCheck.priorChapterOrder,
            evidenceQuote: sentence,
            suggestedResolution: isMissingSealed
              ? `${entity.name}이(가) 봉인 해제·생환·회수되어 다시 활동함.`
              : `${entity.name}이(가) 부활·복원되어 재등장함.`,
            confidence: hasFlashbackCue ? 'medium' : 'high',
            fingerprint: fp,
          });
          reportedTerminalCount++;
        }
      }
    }

    // [Rule 3] 인물 출생연도 이전 등장(음수 나이) 및 본문 나이 숫자 불일치 감지
    if (entity.category === 'character' && !isMarkedPastOrSideEpisode) {
      const meta = entity.characterMeta;
      let expectedAge: number | null = null;
      const offset = chronologyConfig?.ageCountMode === 'korean_traditional' ? 1 : 0;
      const eraPrefix = chronologyConfig?.calendarEraName ? `${chronologyConfig.calendarEraName} ` : '';

      if (effectiveYear != null && meta?.birthYear != null) {
        const rawAge = effectiveYear - meta.birthYear;
        if (rawAge < 0) {
          const firstSentence = extractSentenceAround(
            plainText,
            occurrences[0].index,
            occurrences[0].token.length
          );
          const paraWindow = extractParagraphWindow(plainText, occurrences[0].index);
          if (!/(예언|미래|태어날|출생\s*전)/.test(paraWindow)) {
            const fp = buildConsistencyFingerprint(
              'age_paradox',
              entity.id,
              `before-birth:${effectiveYear}<${meta.birthYear}`
            );
            issues.push({
              id: `t1-birth-${entity.id}`,
              tier: 'tier1_local',
              ruleType: 'age_paradox',
              severity: 'critical',
              episodeId: activeEpisode.id,
              chapterOrder: activeEpisodeIndex,
              entityId: entity.id,
              entityName: entity.name,
              entityCategory: 'character',
              conflictTitle: `출생 연도 이전 시점에 '${entity.name}' 등장`,
              description: `현재 회차 시점(${eraPrefix}${effectiveYear}년)은 '${entity.name}'의 출생 연도(${eraPrefix}${meta.birthYear}년)보다 ${Math.abs(rawAge)}년 앞선 시점입니다.`,
              priorBaselineText: `아카이브 출생 연도: ${eraPrefix}${meta.birthYear}년`,
              priorChapterOrder: null,
              evidenceQuote: firstSentence,
              suggestedResolution:
                '회차 작중 연도 또는 아카이브 출생 연도 설정값에 오타가 없는지 확인하세요.',
              confidence: 'high',
              fingerprint: fp,
            });
          }
        } else {
          expectedAge = rawAge + offset;
        }
      } else if (
        meta?.initialAge != null &&
        effectiveYear != null &&
        chronologyConfig?.baseStartYear != null
      ) {
        expectedAge = meta.initialAge + (effectiveYear - chronologyConfig.baseStartYear);
      }

      // 본문 내 인접 나이 숫자 표기 대조 (±2세 이상 차이 시 경고)
      if (expectedAge != null && expectedAge >= 0) {
        let reportedAgeCount = 0;
        const seenAgeFps = new Set<string>();

        for (let i = 0; i < occurrences.length && reportedAgeCount < 3; i++) {
          const occ = occurrences[i];
          const sentence = extractSentenceAround(plainText, occ.index, occ.token.length);
          const paraWindow = extractParagraphWindow(plainText, occ.index);
          if (FLASHBACK_CONTEXT_RE.test(paraWindow) || /(년\s*전|어린\s*시절|과거에는)/.test(sentence)) {
            continue;
          }

          const radiusStart = Math.max(0, occ.index - 24);
          const radiusEnd = Math.min(plainText.length, occ.index + occ.token.length + 28);
          const localSlice = plainText.slice(radiusStart, radiusEnd);
          const selfStartInSlice = occ.index - radiusStart;
          const selfEndInSlice = selfStartInSlice + occ.token.length;

          // 다른 캐릭터 이름이 같은 반경 안에 독립된 유효 한국어 경계로 존재하면 누구의 나이인지 모호하므로 스킵
          const otherCharNearby = archiveItems.some(other => {
            if (other.id === entity.id || other.category !== 'character') return false;
            const otherHits = findAllValidTokenOccurrences(localSlice, extractMatchTokens(other));
            return otherHits.some(
              h => h.index + h.token.length <= selfStartInSlice || h.index >= selfEndInSlice
            );
          });
          if (otherCharNearby) continue;

          AGE_NUMBER_RE.lastIndex = 0;
          const ageMatch = AGE_NUMBER_RE.exec(localSlice);
          if (ageMatch) {
            const mentionedAge = Number(ageMatch[1]);
            if (!Number.isNaN(mentionedAge) && Math.abs(mentionedAge - expectedAge) >= 2) {
              const fp = buildConsistencyFingerprint(
                'age_paradox',
                entity.id,
                `${expectedAge}!=${mentionedAge}:${sentence}`
              );
              if (seenAgeFps.has(fp)) continue;
              seenAgeFps.add(fp);

              issues.push({
                id: `t1-age-${entity.id}-${reportedAgeCount}`,
                tier: 'tier1_local',
                ruleType: 'age_paradox',
                severity: 'warning',
                episodeId: activeEpisode.id,
                chapterOrder: activeEpisodeIndex,
                entityId: entity.id,
                entityName: entity.name,
                entityCategory: 'character',
                conflictTitle: `'${entity.name}' 나이 계산 불일치 (역산 ${expectedAge}세 vs 본문 ${mentionedAge}${ageMatch[2]})`,
                description: `작중 연도 기준 '${entity.name}'의 현재 나이는 ${expectedAge}세로 계산되나, 본문 인접 서술에는 '${mentionedAge}${ageMatch[2]}'로 표기되어 있습니다.`,
                priorBaselineText:
                  effectiveYear != null
                    ? `기준 시점 ${eraPrefix}${effectiveYear}년 → 자동 역산 ${expectedAge}세`
                    : `아카이브 기준 나이: ${expectedAge}세`,
                priorChapterOrder: null,
                evidenceQuote: sentence,
                suggestedResolution: `본문의 나이 표기를 '${expectedAge}${ageMatch[2]}'로 수정하거나 회차 기준 연도를 점검하세요.`,
                confidence: 'medium',
                fingerprint: fp,
              });
              reportedAgeCount++;
            }
          }
        }
      }
    }
  });

  return issues;
}
