import { useEffect, useState, useRef, useMemo, useCallback } from 'react';
import type { RefObject } from 'react';
import type { Editor } from '@tiptap/core';
import type {
  ArchiveItem,
  CharacterHistoryLog,
  CharacterMeta,
  Episode,
  ProjectChronologyConfig,
  ResolvedCharacterSnapshot,
} from '../components/workspace/types';
import {
  setEntityHighlightConfig,
  isValidKoreanTokenBoundary,
} from '../components/workspace/writingspace/tiptap/entityHighlightExtension';

export { isValidKoreanTokenBoundary };

export function extractMatchTokens(item: ArchiveItem): string[] {
  const rawName = item.name.trim();
  const strippedName = rawName.replace(/\s*\([^)]*\)\s*/g, '').trim();
  const candidates = [rawName, strippedName, ...(item.characterMeta?.aliases || [])]
    .map(t => t.trim())
    .filter(t => t.length >= 1);

  return Array.from(new Set(candidates));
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
  editor?: Editor | null;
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
  editor = null,
  enabled,
  activeEpisodeId,
  activeEpisodeContent: _activeEpisodeContent,
  activeEpisodeIndex,
  orderedEpisodes,
  archiveItems,
  characterHistoryLogs,
  chronologyConfig,
}: UseCharacterEntityHighlightsParams) {
  const isComposingRef = useRef<boolean>(false);
  const hoverIntentTimerRef = useRef<number | null>(null);
  const hideGraceTimerRef = useRef<number | null>(null);
  const isPointerInCardRef = useRef<boolean>(false);
  const pendingHoverElRef = useRef<HTMLElement | null>(null);
  const isTouchPinnedRef = useRef<boolean>(false);
  const pinnedEntityElRef = useRef<HTMLElement | null>(null);
  const lastPointerTypeRef = useRef<string>('');
  const touchStartRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);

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

  // 호버 스냅샷 계산에 필요한 최신 참조를 ref로 보관해 200ms 타이핑마다 DOM 리스너가 재등록되는 현상 차단
  const resolveCtxRef = useRef({
    trackedEntities,
    characterHistoryLogs,
    orderedEpisodes,
    activeEpisodeIndex,
    effectiveYear,
    chronologyConfig,
  });
  resolveCtxRef.current = {
    trackedEntities,
    characterHistoryLogs,
    orderedEpisodes,
    activeEpisodeIndex,
    effectiveYear,
    chronologyConfig,
  };

  const clearTimers = useCallback(() => {
    if (hoverIntentTimerRef.current !== null) {
      window.clearTimeout(hoverIntentTimerRef.current);
      hoverIntentTimerRef.current = null;
    }
    if (hideGraceTimerRef.current !== null) {
      window.clearTimeout(hideGraceTimerRef.current);
      hideGraceTimerRef.current = null;
    }
    pendingHoverElRef.current = null;
  }, []);

  const dismissTooltipImmediately = useCallback(() => {
    clearTimers();
    isPointerInCardRef.current = false;
    isTouchPinnedRef.current = false;
    pinnedEntityElRef.current = null;
    setHoveredState(null);
  }, [clearTimers]);

  // TipTap EntityHighlightExtension DecorationSet 설정 동기화 (패널별 완전 격리)
  useEffect(() => {
    if (!enabled) {
      dismissTooltipImmediately();
    }
    setEntityHighlightConfig(editor, enabled, sortedDictionary);
  }, [editor, enabled, sortedDictionary, dismissTooltipImmediately]);

  // 회차 전환 시 열려 있던 툴팁 즉시 닫기 (엔티티 재스캔은 EditorState.create init()이 자동 수행)
  useEffect(() => {
    dismissTooltipImmediately();
  }, [activeEpisodeId, dismissTooltipImmediately]);

  // 언마운트 시 타이머 정리
  useEffect(() => {
    return () => {
      clearTimers();
    };
  }, [clearTimers]);

  // 한글 IME 조합 보호 + 키입력/스크롤 시 즉시 툴팁 닫기 + DOM closest('[data-entity-id]') 기반 O(1) 호버 판정
  useEffect(() => {
    if (!enabled) return;

    let attachedEl: HTMLElement | null = null;
    let attachedScrollContainer: Element | null = null;
    let rafId: number | null = null;
    let mountRetryRafId: number | null = null;
    let isDisposed = false;

    const resolveEditorDom = (): HTMLElement | null => {
      if (editor && !editor.isDestroyed) {
        try {
          const dom = editor.view.dom as HTMLElement | null;
          if (dom && dom.isConnected) return dom;
        } catch {
          // EditorContent 마운트 전 Proxy 접근 방어
        }
      }
      return editorRef.current;
    };

    const handleCompositionStart = () => {
      isComposingRef.current = true;
      dismissTooltipImmediately();
    };

    const handleCompositionEnd = () => {
      isComposingRef.current = false;
    };

    const handleEditorBlur = () => {
      isComposingRef.current = false;
    };

    const openTooltipForSpan = (capturedSpan: HTMLElement, capturedEntityId: string) => {
      if (!capturedSpan.isConnected) return;
      const ctx = resolveCtxRef.current;
      const targetItem = ctx.trackedEntities.find(c => c.id === capturedEntityId);
      if (!targetItem) return;

      const rect = capturedSpan.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;

      const snapshot = resolveCharacterSnapshot(
        targetItem,
        ctx.characterHistoryLogs,
        ctx.orderedEpisodes,
        ctx.activeEpisodeIndex,
        ctx.effectiveYear,
        ctx.chronologyConfig
      );

      setHoveredState({
        snapshot,
        anchorRect: {
          top: rect.top,
          bottom: rect.bottom,
          left: rect.left,
          right: rect.right,
          width: rect.width,
        },
      });
    };

    const handleImmediateDismiss = () => {
      dismissTooltipImmediately();
    };

    const handleMouseDown = () => {
      // 터치 탭 직후 발생하는 호환성 mousedown 이벤트가 방금 열린 토글 카드를 즉시 닫지 않도록 보호
      if (lastPointerTypeRef.current === 'touch') return;
      dismissTooltipImmediately();
    };

    const handleEditorPointerDown = (e: PointerEvent) => {
      lastPointerTypeRef.current = e.pointerType || '';
      if (e.pointerType === 'touch') {
        touchStartRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
      } else {
        touchStartRef.current = null;
      }
    };

    const handleEditorPointerUp = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') return;
      const start = touchStartRef.current;
      touchStartRef.current = null;
      if (!start || start.pointerId !== e.pointerId) return;
      // 스크롤/드래그 제스처는 탭으로 취급하지 않음
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 12) return;
      if (isComposingRef.current) return;
      if (editor && !editor.isDestroyed && editor.view.composing) return;

      const targetNode = e.target as globalThis.Node | null;
      if (!attachedEl || !targetNode || !attachedEl.contains(targetNode)) return;

      const rawEl =
        targetNode instanceof Element ? targetNode : targetNode.parentElement ?? null;
      const entitySpan = rawEl?.closest?.('[data-entity-id]') as HTMLElement | null;
      const entityId =
        entitySpan && attachedEl.contains(entitySpan)
          ? entitySpan.getAttribute('data-entity-id')
          : null;

      if (entitySpan && entityId) {
        clearTimers();
        if (isTouchPinnedRef.current && pinnedEntityElRef.current === entitySpan) {
          dismissTooltipImmediately();
        } else {
          isTouchPinnedRef.current = true;
          pinnedEntityElRef.current = entitySpan;
          openTooltipForSpan(entitySpan, entityId);
        }
      } else {
        dismissTooltipImmediately();
      }
    };

    const handleEditorPointerCancel = () => {
      touchStartRef.current = null;
    };

    const handleDocumentPointerDown = (e: PointerEvent) => {
      if (!isTouchPinnedRef.current) return;
      const target = e.target as globalThis.Node | null;
      const targetEl =
        target instanceof Element ? target : target?.parentElement ?? null;
      if (!targetEl) {
        dismissTooltipImmediately();
        return;
      }
      if (targetEl.closest('[data-entity-hover-card="true"]')) return;
      const entitySpan = targetEl.closest('[data-entity-id]');
      if (entitySpan && attachedEl?.contains(entitySpan)) return;
      dismissTooltipImmediately();
    };

    const handleMouseMove = (e: MouseEvent) => {
      if (lastPointerTypeRef.current === 'touch') return;
      if (isComposingRef.current) return;
      if (editor && !editor.isDestroyed && editor.view.composing) return;
      if (rafId !== null) return;

      const targetNode = e.target as globalThis.Node | null;

      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (!attachedEl || !targetNode || !attachedEl.contains(targetNode)) {
          return;
        }
        if (editor && !editor.isDestroyed && editor.view.composing) {
          return;
        }

        const rawEl =
          targetNode instanceof Element ? targetNode : targetNode.parentElement ?? null;
        const entitySpan = rawEl?.closest?.('[data-entity-id]') as HTMLElement | null;
        const entityId =
          entitySpan && attachedEl.contains(entitySpan)
            ? entitySpan.getAttribute('data-entity-id')
            : null;

        if (entitySpan && entityId) {
          if (hideGraceTimerRef.current !== null) {
            window.clearTimeout(hideGraceTimerRef.current);
            hideGraceTimerRef.current = null;
          }

          if (pendingHoverElRef.current === entitySpan) {
            return;
          }

          if (hoverIntentTimerRef.current !== null) {
            window.clearTimeout(hoverIntentTimerRef.current);
          }

          pendingHoverElRef.current = entitySpan;
          const capturedEntityId = entityId;
          const capturedSpan = entitySpan;

          hoverIntentTimerRef.current = window.setTimeout(() => {
            hoverIntentTimerRef.current = null;
            openTooltipForSpan(capturedSpan, capturedEntityId);
          }, 120);
        } else {
          if (hoverIntentTimerRef.current !== null) {
            window.clearTimeout(hoverIntentTimerRef.current);
            hoverIntentTimerRef.current = null;
          }
          pendingHoverElRef.current = null;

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
      if (isTouchPinnedRef.current) return;
      if (hoverIntentTimerRef.current !== null) {
        window.clearTimeout(hoverIntentTimerRef.current);
        hoverIntentTimerRef.current = null;
      }
      pendingHoverElRef.current = null;

      if (!isPointerInCardRef.current && hideGraceTimerRef.current === null) {
        hideGraceTimerRef.current = window.setTimeout(() => {
          hideGraceTimerRef.current = null;
          if (!isPointerInCardRef.current) {
            setHoveredState(null);
          }
        }, 160);
      }
    };

    const attachListeners = (editorEl: HTMLElement) => {
      attachedEl = editorEl;
      attachedScrollContainer = editorEl.closest('.editor-scroll-container');
      editorEl.addEventListener('compositionstart', handleCompositionStart);
      editorEl.addEventListener('compositionend', handleCompositionEnd);
      editorEl.addEventListener('blur', handleEditorBlur);
      editorEl.addEventListener('keydown', handleImmediateDismiss);
      editorEl.addEventListener('mousedown', handleMouseDown);
      editorEl.addEventListener('pointerdown', handleEditorPointerDown);
      editorEl.addEventListener('pointerup', handleEditorPointerUp);
      editorEl.addEventListener('pointercancel', handleEditorPointerCancel);
      editorEl.addEventListener('mousemove', handleMouseMove);
      editorEl.addEventListener('mouseleave', handleMouseLeaveEditor);
      document.addEventListener('pointerdown', handleDocumentPointerDown);
      attachedScrollContainer?.addEventListener('scroll', handleImmediateDismiss, { passive: true });
    };

    const initialEl = resolveEditorDom();
    if (initialEl) {
      attachListeners(initialEl);
    } else {
      mountRetryRafId = window.requestAnimationFrame(() => {
        mountRetryRafId = null;
        if (isDisposed) return;
        const retryEl = resolveEditorDom();
        if (retryEl) {
          attachListeners(retryEl);
        }
      });
    }

    return () => {
      isDisposed = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (mountRetryRafId !== null) window.cancelAnimationFrame(mountRetryRafId);
      isComposingRef.current = false;
      touchStartRef.current = null;
      if (attachedEl) {
        attachedEl.removeEventListener('compositionstart', handleCompositionStart);
        attachedEl.removeEventListener('compositionend', handleCompositionEnd);
        attachedEl.removeEventListener('blur', handleEditorBlur);
        attachedEl.removeEventListener('keydown', handleImmediateDismiss);
        attachedEl.removeEventListener('mousedown', handleMouseDown);
        attachedEl.removeEventListener('pointerdown', handleEditorPointerDown);
        attachedEl.removeEventListener('pointerup', handleEditorPointerUp);
        attachedEl.removeEventListener('pointercancel', handleEditorPointerCancel);
        attachedEl.removeEventListener('mousemove', handleMouseMove);
        attachedEl.removeEventListener('mouseleave', handleMouseLeaveEditor);
      }
      document.removeEventListener('pointerdown', handleDocumentPointerDown);
      attachedScrollContainer?.removeEventListener('scroll', handleImmediateDismiss);
    };
  }, [editor, editorRef, enabled, clearTimers, dismissTooltipImmediately]);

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
