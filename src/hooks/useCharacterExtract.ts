import { useState, useEffect, useRef, useCallback } from 'react';
import type { Dispatch, SetStateAction, RefObject } from 'react';
import type { Editor } from '@tiptap/core';
import type {
  Episode,
  ArchiveItem,
  CharacterHistoryLog,
} from '../components/workspace/types';
import type { ApprovedCharacterChangeDraft } from '../components/workspace/writingspace/Modals/CharacterStatusExtractModal';
import {
  extractCharacterStatusChanges,
  validateExtractionPreconditions,
  getRemainingExtractCooldownSec,
  type CharacterExtractionResult,
} from '../services/characterHistoryAiService';
import {
  extractMatchTokens,
  isValidKoreanTokenBoundary,
} from './useCharacterEntityHighlights';

export interface UseCharacterExtractParams {
  projectId: string;
  selectedEpisodeId: string | null;
  activeEpisode: Episode | null;
  activeEpisodeRef: RefObject<Episode | null>;
  activeEpisodeIndex: number;
  effectiveStoryYear: number | null;
  orderedDocs: Episode[];
  tiptapEditorRef: RefObject<Editor | null>;
  editorRef: RefObject<HTMLDivElement | null>;
  flushPendingSyncRef: RefObject<
    (overrideEpisodeId?: string | null, forceCheckDiff?: boolean) => boolean
  >;
  dismissTooltipImmediately: () => void;
  archiveItems: ArchiveItem[];
  setArchiveItems?: Dispatch<SetStateAction<ArchiveItem[]>>;
  characterHistoryLogs: CharacterHistoryLog[];
  setCharacterHistoryLogs?: Dispatch<SetStateAction<CharacterHistoryLog[]>>;
  setEpisodes: Dispatch<SetStateAction<Episode[]>>;
  showAlert: (message: string, title?: string) => void;
}

export function useCharacterExtract({
  projectId,
  selectedEpisodeId,
  activeEpisode,
  activeEpisodeRef,
  activeEpisodeIndex,
  effectiveStoryYear,
  orderedDocs,
  tiptapEditorRef,
  editorRef,
  flushPendingSyncRef,
  dismissTooltipImmediately,
  archiveItems,
  setArchiveItems,
  characterHistoryLogs,
  setCharacterHistoryLogs,
  setEpisodes,
  showAlert,
}: UseCharacterExtractParams) {
  const [showCharacterExtractModal, setShowCharacterExtractModal] = useState(false);
  const [isExtractingCharacters, setIsExtractingCharacters] = useState(false);
  const [extractErrorMessage, setExtractErrorMessage] = useState<string | null>(null);
  const [extractionResult, setExtractionResult] = useState<CharacterExtractionResult | null>(null);
  const [extractCooldownSec, setExtractCooldownSec] = useState(0);

  const extractRequestSeqRef = useRef(0);
  const extractTargetEpisodeIdRef = useRef<string | null>(null);

  // 회차 전환 시 이전 회차 AI 분석 모달/결과가 타 회차에 오염 승인되지 않도록 무효화
  useEffect(() => {
    extractRequestSeqRef.current += 1;
    extractTargetEpisodeIdRef.current = null;
    setShowCharacterExtractModal(false);
    setIsExtractingCharacters(false);
    setExtractionResult(null);
    setExtractErrorMessage(null);
  }, [selectedEpisodeId]);

  // AI 재분석 쿨다운 타이머 동기화
  useEffect(() => {
    if (!showCharacterExtractModal || !selectedEpisodeId) return;
    setExtractCooldownSec(getRemainingExtractCooldownSec(selectedEpisodeId));

    const interval = window.setInterval(() => {
      const rem = getRemainingExtractCooldownSec(selectedEpisodeId);
      setExtractCooldownSec(rem);
    }, 1000);

    return () => window.clearInterval(interval);
  }, [showCharacterExtractModal, selectedEpisodeId, extractionResult, extractErrorMessage]);

  const handleTriggerCharacterExtract = useCallback(
    async (forceRefresh = false) => {
      if (!activeEpisode || !selectedEpisodeId) return;
      flushPendingSyncRef.current(selectedEpisodeId);

      const currentEditor = tiptapEditorRef.current;
      const liveHtml =
        currentEditor && !currentEditor.isDestroyed
          ? currentEditor.getHTML()
          : editorRef.current?.innerHTML || activeEpisode.content || '';
      const precheck = validateExtractionPreconditions(liveHtml, archiveItems);
      if (!precheck.ok) {
        showAlert(precheck.message);
        return;
      }

      const reqSeq = ++extractRequestSeqRef.current;
      const reqEpisodeId = selectedEpisodeId;
      extractTargetEpisodeIdRef.current = reqEpisodeId;

      dismissTooltipImmediately();
      setShowCharacterExtractModal(true);
      setIsExtractingCharacters(true);
      setExtractErrorMessage(null);

      try {
        const res = await extractCharacterStatusChanges({
          episodeId: reqEpisodeId,
          episodeTitle: activeEpisode.title,
          chapterOrder: activeEpisodeIndex,
          rawHtmlContent: liveHtml,
          archiveItems,
          characterHistoryLogs,
          forceRefresh,
        });
        if (extractRequestSeqRef.current !== reqSeq || activeEpisodeRef.current?.id !== reqEpisodeId) {
          return;
        }
        setExtractionResult(res);
        setExtractCooldownSec(getRemainingExtractCooldownSec(reqEpisodeId));
      } catch (err) {
        if (extractRequestSeqRef.current !== reqSeq || activeEpisodeRef.current?.id !== reqEpisodeId) {
          return;
        }
        const msg =
          err instanceof Error
            ? err.message
            : '캐릭터 상태 분석 중 알 수 없는 오류가 발생했습니다.';
        setExtractErrorMessage(msg);
        setExtractCooldownSec(getRemainingExtractCooldownSec(reqEpisodeId));
      } finally {
        if (extractRequestSeqRef.current === reqSeq) {
          setIsExtractingCharacters(false);
        }
      }
    },
    [
      activeEpisode,
      activeEpisodeRef,
      selectedEpisodeId,
      tiptapEditorRef,
      editorRef,
      flushPendingSyncRef,
      archiveItems,
      characterHistoryLogs,
      showAlert,
      dismissTooltipImmediately,
      activeEpisodeIndex,
    ]
  );

  const handleApproveCharacterChanges = useCallback(
    (approvedDrafts: ApprovedCharacterChangeDraft[]) => {
      if (!activeEpisode || !selectedEpisodeId || approvedDrafts.length === 0) return;
      if (
        extractTargetEpisodeIdRef.current &&
        extractTargetEpisodeIdRef.current !== selectedEpisodeId
      ) {
        return;
      }

      const nowIso = new Date().toISOString();

      // 엔티티별 승인 드래프트 그룹화 (단일 회차 내 복수 독립 사건 기록 보존 + 최신 상태 대표값 도출)
      const draftsByEntity: { [entityId: string]: ApprovedCharacterChangeDraft[] } = {};
      const latestMetaByEntity: { [entityId: string]: ApprovedCharacterChangeDraft } = {};

      approvedDrafts.forEach(draft => {
        if (!draftsByEntity[draft.characterId]) {
          draftsByEntity[draft.characterId] = [];
        }
        draftsByEntity[draft.characterId].push(draft);

        const prevLatest = latestMetaByEntity[draft.characterId];
        if (!prevLatest) {
          latestMetaByEntity[draft.characterId] = { ...draft };
        } else {
          latestMetaByEntity[draft.characterId] = {
            ...prevLatest,
            eventTitle: draft.eventTitle,
            narrativeSummary: draft.narrativeSummary,
            quoteSnippet: draft.quoteSnippet ?? prevLatest.quoteSnippet,
          };
        }
      });

      const approvedEntityIds = Object.keys(draftsByEntity);

      // 1. 아카이브 변천 연대기 로그 원자적 반영 (수동 기록 보존 + 회차 내 복수 AI 사건 지원 + 재승인 중복 차단)
      if (setCharacterHistoryLogs) {
        setCharacterHistoryLogs(prev => {
          const existingAiByEntity: { [entityId: string]: CharacterHistoryLog[] } = {};
          prev.forEach(l => {
            if (
              l.episodeId === selectedEpisodeId &&
              l.source === 'ai_approved' &&
              draftsByEntity[l.characterId]
            ) {
              if (!existingAiByEntity[l.characterId]) {
                existingAiByEntity[l.characterId] = [];
              }
              existingAiByEntity[l.characterId].push(l);
            }
          });

          const retained = prev.filter(
            l =>
              !(
                l.episodeId === selectedEpisodeId &&
                l.source === 'ai_approved' &&
                draftsByEntity[l.characterId]
              )
          );

          const nextAiLogs: CharacterHistoryLog[] = [];
          const baseMs = Date.now();
          let seqOffset = 0;

          approvedEntityIds.forEach(entityId => {
            const entityDrafts = draftsByEntity[entityId];
            const reusablePrevLogs = [...(existingAiByEntity[entityId] || [])].sort(
              (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
            );

            entityDrafts.forEach((draft, idx) => {
              const reusable = reusablePrevLogs[idx];
              // 단일 회차 내 복수 사건의 결정론적 시간순 정렬 보장
              const orderedCreatedIso = new Date(baseMs + seqOffset).toISOString();
              seqOffset += 1;

              nextAiLogs.push({
                id: reusable?.id || crypto.randomUUID(),
                projectId,
                characterId: draft.characterId,
                episodeId: selectedEpisodeId,
                chapterOrder: activeEpisodeIndex,
                episodeTitleSnapshot: activeEpisode.title,
                storyYear: effectiveStoryYear,
                eventTitle: draft.eventTitle,
                description: draft.narrativeSummary,
                quoteSnippet: draft.quoteSnippet,
                source: 'ai_approved',
                createdAt: orderedCreatedIso,
                updatedAt: nowIso,
              });
            });
          });

          return [...retained, ...nextAiLogs];
        });
      }

      // 2. 최신 회차 이상일 경우에만 전 카테고리 ArchiveItem.characterMeta 최신 요약·상태 동기화 (과거 회차 덮어쓰기 방지)
      if (setArchiveItems) {
        const maxOrderByEntity: { [entityId: string]: number } = {};
        characterHistoryLogs.forEach(l => {
          if (
            maxOrderByEntity[l.characterId] === undefined ||
            l.chapterOrder > maxOrderByEntity[l.characterId]
          ) {
            maxOrderByEntity[l.characterId] = l.chapterOrder;
          }
        });

        setArchiveItems(prev =>
          prev.map(item => {
            const latestDraft = latestMetaByEntity[item.id];
            if (!latestDraft) return item;

            const existingMaxOrder = maxOrderByEntity[item.id] ?? 0;
            if (activeEpisodeIndex < existingMaxOrder) {
              return item;
            }

            // 기존 연대기 로그가 0건이더라도 수동 입력된 최신 메타가 있고 이후 회차 본문에 등장한다면 과거 회차로 판별
            const hasManualCurrentMeta = Boolean(
              item.characterMeta?.currentSummary ||
                item.characterMeta?.currentStatus ||
                item.characterMeta?.currentTitle ||
                item.characterMeta?.currentLocation
            );
            if (
              existingMaxOrder === 0 &&
              hasManualCurrentMeta &&
              activeEpisodeIndex < orderedDocs.length
            ) {
              const tokens = extractMatchTokens(item);
              const appearsInLaterEpisode = orderedDocs
                .slice(activeEpisodeIndex)
                .some(laterEp => {
                  const plain = laterEp.content.replace(/<[^>]*>/g, ' ');
                  return tokens.some(token => {
                    let from = 0;
                    while (from < plain.length) {
                      const idx = plain.indexOf(token, from);
                      if (idx === -1) return false;
                      if (isValidKoreanTokenBoundary(plain, idx, idx + token.length)) return true;
                      from = idx + 1;
                    }
                    return false;
                  });
                });

              if (appearsInLaterEpisode) {
                return item;
              }
            }

            return {
              ...item,
              characterMeta: {
                ...item.characterMeta,
                currentSummary: latestDraft.narrativeSummary,
                currentStatus: undefined,
                currentTitle: undefined,
                currentLocation: undefined,
              },
              updatedAt: nowIso,
            };
          })
        );
      }

      // 3. 에피소드 분석 완료 해시 기록
      if (extractionResult?.contentHash) {
        setEpisodes(prev =>
          prev.map(ep =>
            ep.id === selectedEpisodeId
              ? { ...ep, aiAnalyzedHash: extractionResult.contentHash }
              : ep
          )
        );
      }

      setShowCharacterExtractModal(false);
      showAlert(
        `${approvedDrafts.length}건의 서사·설정 변화 요약이 아카이브 및 변천 연대기에 반영되었습니다.`
      );
    },
    [
      activeEpisode,
      selectedEpisodeId,
      setCharacterHistoryLogs,
      activeEpisodeIndex,
      effectiveStoryYear,
      projectId,
      setArchiveItems,
      characterHistoryLogs,
      orderedDocs,
      extractionResult,
      setEpisodes,
      showAlert,
    ]
  );

  return {
    showCharacterExtractModal,
    setShowCharacterExtractModal,
    isExtractingCharacters,
    extractErrorMessage,
    extractionResult,
    extractCooldownSec,
    handleTriggerCharacterExtract,
    handleApproveCharacterChanges,
  };
}
