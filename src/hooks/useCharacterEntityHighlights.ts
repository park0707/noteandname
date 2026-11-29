import { useEffect, useState, useRef, useMemo, useCallback } from 'react';
import type { RefObject } from 'react';
import type {
  ArchiveItem,
  CharacterHistoryLog,
  CharacterMeta,
  Episode,
  ProjectChronologyConfig,
  ResolvedCharacterSnapshot,
} from '../components/workspace/types';

// 화면 분할(Split View) 다중 에디터 동시 렌더링 시 하이라이트 덮어쓰기 방지용 전역 레지스트리
const activeHighlightRangesByInstance: { [instanceId: string]: Range[] } = {};

function syncGlobalCssHighlights() {
  if (typeof window === 'undefined' || typeof CSS === 'undefined') return;
  const cssWithHighlights = CSS as unknown as {
    highlights?: {
      set: (name: string, highlight: unknown) => void;
      delete: (name: string) => void;
    };
  };
  const HighlightCtor = (window as unknown as {
    Highlight?: new (...ranges: Range[]) => unknown;
  }).Highlight;

  if (!cssWithHighlights.highlights || !HighlightCtor) return;

  const mergedRanges: Range[] = [];
  Object.keys(activeHighlightRangesByInstance).forEach(key => {
    const list = activeHighlightRangesByInstance[key];
    if (list && list.length > 0) {
      mergedRanges.push(...list);
    }
  });

  if (mergedRanges.length === 0) {
    cssWithHighlights.highlights.delete('novelflow-char-entity');
  } else {
    cssWithHighlights.highlights.set('novelflow-char-entity', new HighlightCtor(...mergedRanges));
  }
}

// 한국어 조사 및 호칭 접미사 허용 집합 (우측 경계 검증용)
const VALID_KOREAN_PARTICLES = new Set([
  '은', '는', '이', '가', '을', '를', '의', '에', '에게', '에게서', '에겐', '에게도', '에게는', '에게만',
  '한테', '한테서', '한테도', '께', '께서', '께서는', '도', '만', '과', '와', '이랑', '랑',
  '로', '으로', '로서', '로써', '으로서', '으로써', '로부터', '으로부터', '로도', '으로도', '로는', '으로는',
  '마저', '조차', '부터', '까지', '밖에', '처럼', '같이', '보다', '마다',
  '이나', '나', '이든', '든', '이라도', '라도', '이란', '란', '이라는', '라는', '이야말로', '야말로',
  '야', '아', '이여', '여', '이시여', '이다', '이었다', '였다', '이고', '이며', '이지만', '이라서', '여서',
  '인가', '이냐', '이니', '이라', '이라고', '라고',
  '씨', '님', '군', '양', '공', '경', '님께', '님은', '님이', '님을', '님의', '씨의', '씨는', '씨가',
]);

const HANGUL_SYLLABLE_RE = /[가-힣]/;
const WORD_CHAR_RE = /[가-힣A-Za-z0-9]/;

export function extractMatchTokens(item: ArchiveItem): string[] {
  const rawName = item.name.trim();
  const strippedName = rawName.replace(/\s*\([^)]*\)\s*/g, '').trim();
  const candidates = [rawName, strippedName, ...(item.characterMeta?.aliases || [])]
    .map(t => t.trim())
    .filter(t => t.length >= 1);

  return Array.from(new Set(candidates));
}

export function isValidKoreanTokenBoundary(text: string, startIdx: number, endIdx: number): boolean {
  if (startIdx > 0 && WORD_CHAR_RE.test(text[startIdx - 1])) {
    return false;
  }
  if (endIdx >= text.length) {
    return true;
  }
  const nextChar = text[endIdx];
  if (!WORD_CHAR_RE.test(nextChar)) {
    return true;
  }
  if (!HANGUL_SYLLABLE_RE.test(nextChar)) {
    return false;
  }

  // 우측에 이어지는 연속 한글 음절 추출 후 조사 여부 확인
  let cursor = endIdx;
  while (cursor < text.length && HANGUL_SYLLABLE_RE.test(text[cursor]) && cursor - endIdx < 5) {
    cursor++;
  }
  const trailingHangul = text.slice(endIdx, cursor);
  // 이어지는 단어가 5글자 이상이면 일반 복합어일 확률이 높으므로 차단
  if (cursor < text.length && HANGUL_SYLLABLE_RE.test(text[cursor])) {
    return false;
  }
  return VALID_KOREAN_PARTICLES.has(trailingHangul);
}

/**
 * 웹소설 원고를 LLM에 전달하기 위한 무손실·엔티티 앵커 문맥 병합 윈도우 생성기.
 * - maxFullChars(기본 10,000자) 이하 원고는 자르지 않고 전문(Full Text) 그대로 반환
 * - 초과 장편 회차에서는 등록된 엔티티(이름·별칭)가 등장한 모든 지점 앞뒤 radiusChars(±400자)를 추출하고
 *   mergeGapChars(250자) 이내의 인접 구간을 병합하여 중반부 누락과 주어 생략·인과관계 단절을 방어
 */
export function buildAnchorMergedManuscript(
  plainText: string,
  entities: ArchiveItem[],
  options?: {
    maxFullChars?: number;
    radiusChars?: number;
    mergeGapChars?: number;
    maxMergedChars?: number;
  }
): string {
  const maxFullChars = options?.maxFullChars ?? 10_000;
  if (plainText.length <= maxFullChars) {
    return plainText;
  }

  const radiusChars = options?.radiusChars ?? 400;
  const mergeGapChars = options?.mergeGapChars ?? 250;
  const maxMergedChars = options?.maxMergedChars ?? 12_000;

  const rawIntervals: Array<{ start: number; end: number }> = [];
  entities.forEach(entity => {
    const tokens = extractMatchTokens(entity);
    tokens.forEach(token => {
      if (!token) return;
      let from = 0;
      while (from < plainText.length) {
        const idx = plainText.indexOf(token, from);
        if (idx === -1) break;
        if (isValidKoreanTokenBoundary(plainText, idx, idx + token.length)) {
          rawIntervals.push({
            start: Math.max(0, idx - radiusChars),
            end: Math.min(plainText.length, idx + token.length + radiusChars),
          });
        }
        from = idx + 1;
      }
    });
  });

  if (rawIntervals.length === 0) {
    const half = Math.floor(maxFullChars / 2);
    return `${plainText.slice(0, half)}\n\n...[중간 생략]...\n\n${plainText.slice(-half)}`;
  }

  rawIntervals.sort((a, b) => (a.start !== b.start ? a.start - b.start : a.end - b.end));

  const merged: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < rawIntervals.length; i++) {
    const curr = rawIntervals[i];
    if (merged.length === 0) {
      merged.push({ ...curr });
      continue;
    }
    const last = merged[merged.length - 1];
    if (curr.start <= last.end + mergeGapChars) {
      last.end = Math.max(last.end, curr.end);
    } else {
      merged.push({ ...curr });
    }
  }

  const slices: string[] = [];
  let accumulatedChars = 0;
  for (let i = 0; i < merged.length; i++) {
    const interval = merged[i];
    const segment = plainText.slice(interval.start, interval.end);
    if (accumulatedChars + segment.length > maxMergedChars) {
      const remaining = maxMergedChars - accumulatedChars;
      if (remaining > 200) {
        slices.push(segment.slice(0, remaining));
      }
      break;
    }
    slices.push(segment);
    accumulatedChars += segment.length;
  }

  return slices.join('\n\n...[중략]...\n\n');
}

export function resolveEffectiveEpisodeYear(
  orderedEpisodes: Episode[],
  currentEpisodeIndex: number,
  chronologyConfig?: ProjectChronologyConfig
): { effectiveYear: number | null; isInherited: boolean } {
  const currentEp = orderedEpisodes[currentEpisodeIndex - 1];
  if (currentEp && currentEp.storyYear != null) {
    return { effectiveYear: currentEp.storyYear, isInherited: false };
  }

  for (let i = currentEpisodeIndex - 2; i >= 0; i--) {
    if (orderedEpisodes[i]?.storyYear != null) {
      return { effectiveYear: orderedEpisodes[i].storyYear!, isInherited: true };
    }
  }

  if (chronologyConfig?.baseStartYear != null) {
    return { effectiveYear: chronologyConfig.baseStartYear, isInherited: true };
  }

  return { effectiveYear: null, isInherited: false };
}

export function formatHistoryLogNarrative(
  log: Pick<
    CharacterHistoryLog,
    'description' | 'eventTitle' | 'statusAfter' | 'titleAfter' | 'locationAfter'
  >
): string {
  const base = log.description?.trim() || log.eventTitle?.trim() || '';
  const legacyParts: string[] = [];

  const title = log.titleAfter?.trim();
  const status = log.statusAfter?.trim();
  const location = log.locationAfter?.trim();

  if (title && !base.includes(title)) legacyParts.push(`칭호/신분: ${title}`);
  if (status && !base.includes(status)) legacyParts.push(`상태: ${status}`);
  if (location && !base.includes(location)) legacyParts.push(`위치: ${location}`);

  if (legacyParts.length === 0) return base;
  if (!base) return legacyParts.join(' · ');
  return `${base} (${legacyParts.join(' · ')})`;
}

export function formatLegacyCharacterMetaSummary(meta?: CharacterMeta | null): string {
  if (!meta) return '';
  const base = meta.currentSummary?.trim() || '';
  const legacyParts: string[] = [];

  const title = meta.currentTitle?.trim();
  const status = meta.currentStatus?.trim();
  const location = meta.currentLocation?.trim();

  if (title && !base.includes(title)) legacyParts.push(`칭호/신분: ${title}`);
  if (status && !base.includes(status)) legacyParts.push(`상태: ${status}`);
  if (location && !base.includes(location)) legacyParts.push(`위치: ${location}`);

  if (legacyParts.length === 0) return base;
  if (!base) return legacyParts.join(' · ');
  return `${base} (${legacyParts.join(' · ')})`;
}

export function resolveCharacterSnapshot(
  character: ArchiveItem,
  logs: CharacterHistoryLog[],
  orderedEpisodes: Episode[],
  currentEpisodeIndex: number,
  effectiveStoryYear: number | null,
  chronologyConfig?: ProjectChronologyConfig
): ResolvedCharacterSnapshot {
  const charLogs = logs
    .filter(l => l.characterId === character.id)
    .sort((a, b) => {
      if (a.chapterOrder !== b.chapterOrder) return a.chapterOrder - b.chapterOrder;
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    });

  const logsUpToNow = charLogs.filter(l => l.chapterOrder <= currentEpisodeIndex);
  const futureLogs = charLogs.filter(l => l.chapterOrder > currentEpisodeIndex);
  const latestLogUpToNow = logsUpToNow.length > 0 ? logsUpToNow[logsUpToNow.length - 1] : null;
  const latestLogOverall = charLogs.length > 0 ? charLogs[charLogs.length - 1] : null;

  const getLogNarrativeText = (log: CharacterHistoryLog): string => formatHistoryLogNarrative(log);

  const findLatestField = (
    list: CharacterHistoryLog[],
    key: 'statusAfter' | 'titleAfter' | 'locationAfter'
  ): string => {
    for (let i = list.length - 1; i >= 0; i--) {
      const val = list[i][key];
      if (val && val.trim()) return val.trim();
    }
    return '';
  };

  const meta = character.characterMeta;
  const attrIdentity = character.attributes?.find(
    a => a.key === '신분' || a.key === '직위' || a.key === '칭호' || a.key === '등급' || a.key === '소유자'
  )?.value;

  // 과거 회차 열람 시 미래 회차 로그(futureLogs)가 존재하면 최신 프로필 요약·상태(스포일러) 역류를 원천 차단
  const safeFallbackSummary =
    futureLogs.length === 0 ? formatLegacyCharacterMetaSummary(meta) : '';
  const safeFallbackStatus =
    futureLogs.length === 0 && meta?.currentStatus ? meta.currentStatus.trim() : '';
  const safeFallbackTitle =
    futureLogs.length === 0 && meta?.currentTitle ? meta.currentTitle.trim() : '';
  const safeFallbackLocation =
    futureLogs.length === 0 && meta?.currentLocation ? meta.currentLocation.trim() : '';

  const fallbackBaseSummary =
    safeFallbackSummary ||
    character.summary?.trim() ||
    (character.description ? character.description.trim().slice(0, 120) : '');

  const effectiveNarrativeSummary = latestLogUpToNow
    ? getLogNarrativeText(latestLogUpToNow) || fallbackBaseSummary
    : fallbackBaseSummary;

  const effectiveEventChapterOrder = latestLogUpToNow ? latestLogUpToNow.chapterOrder : null;
  const effectiveQuoteSnippet = latestLogUpToNow?.quoteSnippet?.trim() || undefined;

  const effectiveStatus = findLatestField(logsUpToNow, 'statusAfter') || safeFallbackStatus || '';
  const effectiveTitle =
    findLatestField(logsUpToNow, 'titleAfter') || safeFallbackTitle || attrIdentity || '';
  const effectiveLocation = findLatestField(logsUpToNow, 'locationAfter') || safeFallbackLocation || '';

  let calculatedAgeText: string | null = null;
  if (character.category === 'character') {
    if (effectiveStoryYear != null && meta?.birthYear != null) {
      const offset = chronologyConfig?.ageCountMode === 'korean_traditional' ? 1 : 0;
      const age = effectiveStoryYear - meta.birthYear + offset;
      const eraPrefix = chronologyConfig?.calendarEraName ? `${chronologyConfig.calendarEraName} ` : '';
      calculatedAgeText = `${age}세 (${eraPrefix}${effectiveStoryYear}년)`;
    } else if (meta?.initialAge != null) {
      if (effectiveStoryYear != null && chronologyConfig?.baseStartYear != null) {
        const elapsed = effectiveStoryYear - chronologyConfig.baseStartYear;
        calculatedAgeText = `${meta.initialAge + elapsed}세`;
      } else {
        calculatedAgeText = `${meta.initialAge}세`;
      }
    } else {
      const attrAge = character.attributes?.find(a => a.key === '나이')?.value;
      calculatedAgeText = attrAge || null;
    }
  }

  const tokens = extractMatchTokens(character);
  let lastAppearance: ResolvedCharacterSnapshot['lastAppearance'] = null;
  for (let idx = currentEpisodeIndex - 2; idx >= 0; idx--) {
    const ep = orderedEpisodes[idx];
    if (!ep) continue;
    const plain = ep.content.replace(/<[^>]*>/g, ' ');
    const matched = tokens.some(token => {
      let searchFrom = 0;
      while (searchFrom < plain.length) {
        const foundAt = plain.indexOf(token, searchFrom);
        if (foundAt === -1) return false;
        if (isValidKoreanTokenBoundary(plain, foundAt, foundAt + token.length)) {
          return true;
        }
        searchFrom = foundAt + 1;
      }
      return false;
    });

    if (matched) {
      const foundOrder = idx + 1;
      lastAppearance = {
        episodeId: ep.id,
        episodeTitle: ep.title || `제 ${foundOrder}화`,
        chapterOrder: foundOrder,
        chaptersAgo: currentEpisodeIndex - foundOrder,
      };
      break;
    }
  }

  let latestStatusDiffers = false;
  let latestStatusSummary: string | undefined = undefined;

  if (latestLogOverall && latestLogOverall.chapterOrder > currentEpisodeIndex) {
    const overallNarrative = getLogNarrativeText(latestLogOverall);
    if (overallNarrative && overallNarrative !== effectiveNarrativeSummary) {
      latestStatusDiffers = true;
      latestStatusSummary = `제 ${latestLogOverall.chapterOrder}화: ${overallNarrative}`;
    }
  }

  return {
    characterId: character.id,
    category: character.category,
    displayName: character.name.replace(/\s*\([^)]*\)\s*/g, '').trim() || character.name,
    rawArchiveName: character.name,
    calculatedAgeText,
    effectiveNarrativeSummary,
    effectiveEventChapterOrder,
    effectiveQuoteSnippet,
    effectiveStatus,
    effectiveTitle,
    effectiveLocation,
    latestStatusDiffers,
    latestStatusSummary,
    lastAppearance,
  };
}

interface MatchedEntityRange {
  range: Range;
  characterId: string;
}

export interface HoveredCharacterTooltipState {
  snapshot: ResolvedCharacterSnapshot;
  anchorRect: {
    top: number;
    bottom: number;
    left: number;
    right: number;
    width: number;
  };
}

interface UseCharacterEntityHighlightsParams {
  editorRef: RefObject<HTMLDivElement | null>;
  enabled: boolean;
  activeEpisodeId: string | null;
  activeEpisodeContent: string;
  activeEpisodeIndex: number;
  orderedEpisodes: Episode[];
  archiveItems: ArchiveItem[];
  characterHistoryLogs: CharacterHistoryLog[];
  chronologyConfig?: ProjectChronologyConfig;
}

export function useCharacterEntityHighlights({
  editorRef,
  enabled,
  activeEpisodeId,
  activeEpisodeContent,
  activeEpisodeIndex,
  orderedEpisodes,
  archiveItems,
  characterHistoryLogs,
  chronologyConfig,
}: UseCharacterEntityHighlightsParams) {
  const instanceIdRef = useRef<string>(`hl-${Math.random().toString(36).slice(2, 10)}`);
  const isComposingRef = useRef<boolean>(false);
  const matchedRangesRef = useRef<MatchedEntityRange[]>([]);
  const hoverIntentTimerRef = useRef<number | null>(null);
  const hideGraceTimerRef = useRef<number | null>(null);
  const compositionEndTimerRef = useRef<number | null>(null);
  const isPointerInCardRef = useRef<boolean>(false);
  const pendingHoverRangeRef = useRef<Range | null>(null);

  const [hoveredState, setHoveredState] = useState<HoveredCharacterTooltipState | null>(null);

  // 전 카테고리(인물·장소·장비/아이템·기술/마법·기타) 아카이브 항목 모두 본문 감지 대상에 포함
  const trackedEntities = useMemo(() => archiveItems, [archiveItems]);

  // 최장 일치 우선 토큰 사전 구축
  const sortedDictionary = useMemo(() => {
    const entries: { token: string; characterId: string }[] = [];
    trackedEntities.forEach(entity => {
      extractMatchTokens(entity).forEach(token => {
        entries.push({ token, characterId: entity.id });
      });
    });
    entries.sort((a, b) => b.token.length - a.token.length);
    return entries;
  }, [trackedEntities]);

  const { effectiveYear, isInherited: isInheritedStoryYear } = useMemo(
    () => resolveEffectiveEpisodeYear(orderedEpisodes, activeEpisodeIndex, chronologyConfig),
    [orderedEpisodes, activeEpisodeIndex, chronologyConfig]
  );

  const clearTimers = useCallback(() => {
    if (hoverIntentTimerRef.current !== null) {
      window.clearTimeout(hoverIntentTimerRef.current);
      hoverIntentTimerRef.current = null;
    }
    if (hideGraceTimerRef.current !== null) {
      window.clearTimeout(hideGraceTimerRef.current);
      hideGraceTimerRef.current = null;
    }
    if (compositionEndTimerRef.current !== null) {
      window.clearTimeout(compositionEndTimerRef.current);
      compositionEndTimerRef.current = null;
    }
    pendingHoverRangeRef.current = null;
  }, []);

  const dismissTooltipImmediately = useCallback(() => {
    clearTimers();
    isPointerInCardRef.current = false;
    setHoveredState(null);
  }, [clearTimers]);

  // DOM 변이 없는 TreeWalker 스캔 및 CSS.highlights 등록
  const scanEditorTextNodes = useCallback(() => {
    const instanceId = instanceIdRef.current;
    const editorEl = editorRef.current;

    if (!enabled || !editorEl || sortedDictionary.length === 0 || isComposingRef.current) {
      if (!enabled || !editorEl || sortedDictionary.length === 0) {
        matchedRangesRef.current = [];
        delete activeHighlightRangesByInstance[instanceId];
        syncGlobalCssHighlights();
        setHoveredState(null);
      }
      return;
    }

    const collected: MatchedEntityRange[] = [];
    const walker = document.createTreeWalker(editorEl, NodeFilter.SHOW_TEXT);
    let currentNode = walker.nextNode();

    while (currentNode) {
      const textNode = currentNode as Text;
      const text = textNode.nodeValue || '';
      const len = text.length;

      if (len > 0) {
        let pos = 0;
        while (pos < len) {
          let matchedEntry: { token: string; characterId: string } | null = null;

          for (let d = 0; d < sortedDictionary.length; d++) {
            const entry = sortedDictionary[d];
            const tLen = entry.token.length;
            if (pos + tLen <= len && text.startsWith(entry.token, pos)) {
              if (isValidKoreanTokenBoundary(text, pos, pos + tLen)) {
                matchedEntry = entry;
                break;
              }
            }
          }

          if (matchedEntry) {
            try {
              const range = document.createRange();
              range.setStart(textNode, pos);
              range.setEnd(textNode, pos + matchedEntry.token.length);
              collected.push({ range, characterId: matchedEntry.characterId });
            } catch {
              // Range 생성 중 노드 오프셋 불일치 방어
            }
            pos += matchedEntry.token.length;
          } else {
            pos += 1;
          }
        }
      }

      currentNode = walker.nextNode();
    }

    matchedRangesRef.current = collected;
    activeHighlightRangesByInstance[instanceId] = collected.map(c => c.range);
    syncGlobalCssHighlights();
  }, [editorRef, enabled, sortedDictionary]);

  // 본문/회차/아카이브 변경 시 300ms 디바운스 스캔
  useEffect(() => {
    if (!enabled) {
      dismissTooltipImmediately();
      const instanceId = instanceIdRef.current;
      matchedRangesRef.current = [];
      delete activeHighlightRangesByInstance[instanceId];
      syncGlobalCssHighlights();
      return;
    }

    const timer = window.setTimeout(() => {
      scanEditorTextNodes();
    }, 300);

    return () => window.clearTimeout(timer);
  }, [enabled, activeEpisodeId, activeEpisodeContent, scanEditorTextNodes, dismissTooltipImmediately]);

  // 언마운트 시 전역 CSS.highlights 레지스트리에서 현재 인스턴스 정리
  useEffect(() => {
    const instanceId = instanceIdRef.current;
    return () => {
      clearTimers();
      delete activeHighlightRangesByInstance[instanceId];
      syncGlobalCssHighlights();
    };
  }, [clearTimers]);

  // 한글 IME 조합 보호 + 키입력/스크롤 시 즉시 툴팁 닫기 + 마우스 호버 히트 테스팅
  useEffect(() => {
    const editorEl = editorRef.current;
    if (!editorEl || !enabled) return;

    const scrollContainer = editorEl.closest('.editor-scroll-container');

    const handleCompositionStart = () => {
      isComposingRef.current = true;
      dismissTooltipImmediately();
    };

    const handleCompositionEnd = () => {
      isComposingRef.current = false;
      if (compositionEndTimerRef.current !== null) {
        window.clearTimeout(compositionEndTimerRef.current);
      }
      compositionEndTimerRef.current = window.setTimeout(() => {
        compositionEndTimerRef.current = null;
        scanEditorTextNodes();
      }, 250);
    };

    const handleEditorBlur = () => {
      isComposingRef.current = false;
    };

    const handleImmediateDismiss = () => {
      dismissTooltipImmediately();
    };

    let rafId: number | null = null;

    const handleMouseMove = (e: MouseEvent) => {
      if (isComposingRef.current) return;
      if (rafId !== null) return;

      const clientX = e.clientX;
      const clientY = e.clientY;
      const targetNode = e.target as globalThis.Node | null;

      rafId = window.requestAnimationFrame(() => {
        rafId = null;

        if (!targetNode || !editorEl.contains(targetNode)) {
          return;
        }

        const ranges = matchedRangesRef.current;
        let hit: { characterId: string; rect: DOMRect; range: Range } | null = null;

        for (let i = 0; i < ranges.length; i++) {
          const item = ranges[i];
          const rects = item.range.getClientRects();
          for (let r = 0; r < rects.length; r++) {
            const rect = rects[r];
            if (
              clientX >= rect.left - 2 &&
              clientX <= rect.right + 2 &&
              clientY >= rect.top - 2 &&
              clientY <= rect.bottom + 2
            ) {
              hit = { characterId: item.characterId, rect, range: item.range };
              break;
            }
          }
          if (hit) break;
        }

        if (hit) {
          if (hideGraceTimerRef.current !== null) {
            window.clearTimeout(hideGraceTimerRef.current);
            hideGraceTimerRef.current = null;
          }

          if (pendingHoverRangeRef.current === hit.range) {
            return;
          }

          if (hoverIntentTimerRef.current !== null) {
            window.clearTimeout(hoverIntentTimerRef.current);
          }

          const capturedHit = hit;
          pendingHoverRangeRef.current = capturedHit.range;

          hoverIntentTimerRef.current = window.setTimeout(() => {
            hoverIntentTimerRef.current = null;
            const targetItem = trackedEntities.find(c => c.id === capturedHit.characterId);
            if (!targetItem) return;

            const snapshot = resolveCharacterSnapshot(
              targetItem,
              characterHistoryLogs,
              orderedEpisodes,
              activeEpisodeIndex,
              effectiveYear,
              chronologyConfig
            );

            setHoveredState({
              snapshot,
              anchorRect: {
                top: capturedHit.rect.top,
                bottom: capturedHit.rect.bottom,
                left: capturedHit.rect.left,
                right: capturedHit.rect.right,
                width: capturedHit.rect.width,
              },
            });
          }, 120);
        } else {
          if (hoverIntentTimerRef.current !== null) {
            window.clearTimeout(hoverIntentTimerRef.current);
            hoverIntentTimerRef.current = null;
          }
          pendingHoverRangeRef.current = null;

          if (!isPointerInCardRef.current && hideGraceTimerRef.current === null) {
            hideGraceTimerRef.current = window.setTimeout(() => {
              hideGraceTimerRef.current = null;
              if (!isPointerInCardRef.current) {
                setHoveredState(null);
              }
            }, 160);
          }
        }
      });
    };

    const handleMouseLeaveEditor = () => {
      if (hoverIntentTimerRef.current !== null) {
        window.clearTimeout(hoverIntentTimerRef.current);
        hoverIntentTimerRef.current = null;
      }
      pendingHoverRangeRef.current = null;

      if (!isPointerInCardRef.current && hideGraceTimerRef.current === null) {
        hideGraceTimerRef.current = window.setTimeout(() => {
          hideGraceTimerRef.current = null;
          if (!isPointerInCardRef.current) {
            setHoveredState(null);
          }
        }, 160);
      }
    };

    editorEl.addEventListener('compositionstart', handleCompositionStart);
    editorEl.addEventListener('compositionend', handleCompositionEnd);
    editorEl.addEventListener('blur', handleEditorBlur);
    editorEl.addEventListener('keydown', handleImmediateDismiss);
    editorEl.addEventListener('mousedown', handleImmediateDismiss);
    editorEl.addEventListener('mousemove', handleMouseMove);
    editorEl.addEventListener('mouseleave', handleMouseLeaveEditor);
    scrollContainer?.addEventListener('scroll', handleImmediateDismiss, { passive: true });

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (compositionEndTimerRef.current !== null) {
        window.clearTimeout(compositionEndTimerRef.current);
        compositionEndTimerRef.current = null;
      }
      isComposingRef.current = false;
      editorEl.removeEventListener('compositionstart', handleCompositionStart);
      editorEl.removeEventListener('compositionend', handleCompositionEnd);
      editorEl.removeEventListener('blur', handleEditorBlur);
      editorEl.removeEventListener('keydown', handleImmediateDismiss);
      editorEl.removeEventListener('mousedown', handleImmediateDismiss);
      editorEl.removeEventListener('mousemove', handleMouseMove);
      editorEl.removeEventListener('mouseleave', handleMouseLeaveEditor);
      scrollContainer?.removeEventListener('scroll', handleImmediateDismiss);
    };
  }, [
    editorRef,
    enabled,
    trackedEntities,
    characterHistoryLogs,
    orderedEpisodes,
    activeEpisodeIndex,
    effectiveYear,
    chronologyConfig,
    dismissTooltipImmediately,
    scanEditorTextNodes,
  ]);

  const handleCardMouseEnter = useCallback(() => {
    isPointerInCardRef.current = true;
    if (hideGraceTimerRef.current !== null) {
      window.clearTimeout(hideGraceTimerRef.current);
      hideGraceTimerRef.current = null;
    }
  }, []);

  const handleCardMouseLeave = useCallback(() => {
    isPointerInCardRef.current = false;
    hideGraceTimerRef.current = window.setTimeout(() => {
      hideGraceTimerRef.current = null;
      if (!isPointerInCardRef.current) {
        setHoveredState(null);
      }
    }, 150);
  }, []);

  return {
    hoveredState,
    effectiveStoryYear: effectiveYear,
    isInheritedStoryYear,
    dismissTooltipImmediately,
    handleCardMouseEnter,
    handleCardMouseLeave,
  };
}
