import { useEffect, useState, useRef, useMemo, useCallback } from 'react';
import type { RefObject } from 'react';
import type {
  ArchiveItem,
  CharacterHistoryLog,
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
  const latestLogOverall = charLogs.length > 0 ? charLogs[charLogs.length - 1] : null;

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

  const isMatchedInFutureLogs = (
    key: 'statusAfter' | 'titleAfter' | 'locationAfter',
    candidate?: string
  ): boolean => {
    const trimmed = candidate?.trim();
    if (!trimmed) return false;
    return futureLogs.some(l => l[key]?.trim() === trimmed);
  };

  const meta = character.characterMeta;
  const attrIdentity = character.attributes?.find(a => a.key === '신분' || a.key === '직위' || a.key === '칭호')?.value;

  // 과거 회차 열람 시 미래 회차 로그에서 발생한 최신 프로필 값(스포일러)이 폴백 노출되지 않도록 차단
  const safeFallbackStatus =
    meta?.currentStatus && !isMatchedInFutureLogs('statusAfter', meta.currentStatus)
      ? meta.currentStatus
      : '';
  const safeFallbackTitle =
    meta?.currentTitle && !isMatchedInFutureLogs('titleAfter', meta.currentTitle)
      ? meta.currentTitle
      : '';
  const safeFallbackLocation =
    meta?.currentLocation && !isMatchedInFutureLogs('locationAfter', meta.currentLocation)
      ? meta.currentLocation
      : '';

  const effectiveStatus =
    findLatestField(logsUpToNow, 'statusAfter') || safeFallbackStatus || '특이 상태 없음';
  const effectiveTitle =
    findLatestField(logsUpToNow, 'titleAfter') || safeFallbackTitle || attrIdentity || character.summary || '';
  const effectiveLocation =
    findLatestField(logsUpToNow, 'locationAfter') || safeFallbackLocation || '미상';

  let calculatedAgeText: string | null = null;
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

  const overallLatestStatus =
    (latestLogOverall ? findLatestField(charLogs, 'statusAfter') : '') || meta?.currentStatus || '';
  const overallLatestTitle =
    (latestLogOverall ? findLatestField(charLogs, 'titleAfter') : '') || meta?.currentTitle || '';
  const overallLatestLocation =
    (latestLogOverall ? findLatestField(charLogs, 'locationAfter') : '') || meta?.currentLocation || '';

  const diffParts: string[] = [];
  if (latestLogOverall && latestLogOverall.chapterOrder > currentEpisodeIndex) {
    if (overallLatestStatus && overallLatestStatus !== effectiveStatus) {
      diffParts.push(overallLatestStatus);
    }
    if (overallLatestTitle && overallLatestTitle !== effectiveTitle) {
      diffParts.push(overallLatestTitle);
    }
    if (overallLatestLocation && overallLatestLocation !== effectiveLocation) {
      diffParts.push(`위치: ${overallLatestLocation}`);
    }
  }

  const latestStatusDiffers = diffParts.length > 0;

  return {
    characterId: character.id,
    displayName: character.name.replace(/\s*\([^)]*\)\s*/g, '').trim() || character.name,
    rawArchiveName: character.name,
    calculatedAgeText,
    effectiveStatus,
    effectiveTitle,
    effectiveLocation,
    latestStatusDiffers,
    latestStatusSummary: latestStatusDiffers ? diffParts.join(' · ') : undefined,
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

  const characters = useMemo(
    () => archiveItems.filter(item => item.category === 'character'),
    [archiveItems]
  );

  // 최장 일치 우선 토큰 사전 구축
  const sortedDictionary = useMemo(() => {
    const entries: { token: string; characterId: string }[] = [];
    characters.forEach(char => {
      extractMatchTokens(char).forEach(token => {
        entries.push({ token, characterId: char.id });
      });
    });
    entries.sort((a, b) => b.token.length - a.token.length);
    return entries;
  }, [characters]);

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
            const charItem = characters.find(c => c.id === capturedHit.characterId);
            if (!charItem) return;

            const snapshot = resolveCharacterSnapshot(
              charItem,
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
    characters,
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
