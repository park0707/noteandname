import { useState, useEffect, useRef, useCallback } from 'react';
import type { Dispatch, SetStateAction, RefObject } from 'react';
import type { Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { supabase } from '../lib/supabase';
import { isProjectCacheOwnedBy, safeGetItem } from '../lib/safeStorage';
import {
  writeLocalOrWarn,
  filterValidObjectsWithStringId,
} from '../lib/episodeSyncUtils';
import type { Episode, Snapshot } from '../components/workspace/types';
import {
  formatSnapshotTimestamp,
  getPlainTextCountsFromHtml,
} from '../components/workspace/writingspace/editorUtils';
import { sanitizeAndNormalizeEditorHtml } from '../components/workspace/writingspace/tiptap';

function countPlainText(text: string): { withSpaces: number; withoutSpaces: number } {
  if (!text) return { withSpaces: 0, withoutSpaces: 0 };
  const clean = text.includes('\u200B') ? text.replace(/\u200B/g, '') : text;
  return {
    withSpaces: clean.length,
    withoutSpaces: clean.replace(/\s/g, '').length,
  };
}

function emitAuxSyncWarning(domain: string, message?: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('novelflow:aux-sync-warning', {
      detail: { domain, message },
    })
  );
}

export interface UseEpisodeSnapshotsParams {
  projectId: string;
  selectedEpisodeId: string | null;
  activeEpisode: Episode | null;
  activeEpisodeRef: RefObject<Episode | null>;
  hasActiveEpisode: boolean;
  userId: string | null;
  isFocusedPanelRef: RefObject<boolean>;
  tiptapEditorRef: RefObject<Editor | null>;
  editorRef: RefObject<HTMLDivElement | null>;
  hydratedEpisodeIdRef: RefObject<string | null>;
  isHydratingRef: RefObject<boolean>;
  pendingSyncTimerRef: RefObject<number | null>;
  pendingSyncEpisodeIdRef: RefObject<string | null>;
  lastSyncedHtmlRef: RefObject<{ episodeId: string | null; html: string }>;
  flushPendingSyncRef: RefObject<
    (overrideEpisodeId?: string | null, forceCheckDiff?: boolean) => boolean
  >;
  onEnsureEpisodesPersistedRef: RefObject<
    ((episodeIds?: string[]) => Promise<boolean>) | undefined
  >;
  setEpisodes: Dispatch<SetStateAction<Episode[]>>;
  setLiveCharCounts: Dispatch<SetStateAction<{ withSpaces: number; withoutSpaces: number }>>;
  charCountWithSpaces: number;
  showAlert: (message: string, title?: string) => void;
}

export function useEpisodeSnapshots({
  projectId,
  selectedEpisodeId,
  activeEpisode,
  activeEpisodeRef,
  hasActiveEpisode,
  userId,
  isFocusedPanelRef,
  tiptapEditorRef,
  editorRef,
  hydratedEpisodeIdRef,
  isHydratingRef,
  pendingSyncTimerRef,
  pendingSyncEpisodeIdRef,
  lastSyncedHtmlRef,
  flushPendingSyncRef,
  onEnsureEpisodesPersistedRef,
  setEpisodes,
  setLiveCharCounts,
  charCountWithSpaces,
  showAlert,
}: UseEpisodeSnapshotsParams) {
  const [historySnapshots, setHistorySnapshots] = useState<Snapshot[]>([]);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [, setLastSnapshotWordCount] = useState(0);
  const lastSnapshotWordCountRef = useRef<number>(0);
  const isWordCountBaselineReadyRef = useRef<boolean>(false);
  const loadedEpisodeIdRef = useRef<string | null>(null);

  // 간편 스냅샷 이름/메모 입력 모달 상태
  const [showSnapshotInputModal, setShowSnapshotInputModal] = useState(false);
  const [snapshotInputName, setSnapshotInputName] = useState('');
  const [snapshotInputMemo, setSnapshotInputMemo] = useState('');
  const [isCreatingSnapshot, setIsCreatingSnapshot] = useState(false);
  const isCreatingSnapshotRef = useRef(false);

  // 스냅샷 목록 인라인 이름/메모 수정 상태
  const [snapshotNameEditId, setSnapshotNameEditId] = useState<string | null>(null);
  const [snapshotNameEditValue, setSnapshotNameEditValue] = useState('');
  const [snapshotMemoEditId, setSnapshotMemoEditId] = useState<string | null>(null);
  const [snapshotMemoEditValue, setSnapshotMemoEditValue] = useState('');

  // 자동 스냅샷 설정 상태 및 참조 변수
  const [autoSaveWordsEnabled, setAutoSaveWordsEnabled] = useState(true);
  const [autoSaveWordsThreshold, setAutoSaveWordsThreshold] = useState(1000);
  const [autoSaveTimeEnabled, setAutoSaveTimeEnabled] = useState(false);
  const [autoSaveTimeInterval, setAutoSaveTimeInterval] = useState(15); // in minutes
  const [showAutoSaveModal, setShowAutoSaveModal] = useState(false);

  const [tempWordsEnabled, setTempWordsEnabled] = useState(true);
  const [tempWordsThreshold, setTempWordsThreshold] = useState(1000);
  const [tempTimeEnabled, setTempTimeEnabled] = useState(false);
  const [tempTimeInterval, setTempTimeInterval] = useState(15);

  const lastTimeSavedTimeRef = useRef<number>(Date.now());
  const lastContentChangedTimeRef = useRef<number>(Date.now());
  const lastTimeSavedContentRef = useRef<string>('');
  const lastTimeSavedEpisodeIdRef = useRef<string | null>(null);

  // Snapshot visual comparison states
  const [isDiffMode, setIsDiffMode] = useState(false);
  const isDiffModeRef = useRef(isDiffMode);
  isDiffModeRef.current = isDiffMode;
  const [diffTargetSnapshot, setDiffTargetSnapshot] = useState<Snapshot | null>(null);

  const markContentChanged = useCallback(() => {
    lastContentChangedTimeRef.current = Date.now();
  }, []);

  const resetWordCountBaselineReady = useCallback(() => {
    isWordCountBaselineReadyRef.current = false;
  }, []);

  const prependLocalSnapshot = useCallback((snap: Snapshot) => {
    setHistorySnapshots(prev => [snap, ...prev].slice(0, 50));
  }, []);

  // 충돌/복구 모달 등 외부 경로에서 자동 백업 스냅샷이 생성될 때 메모리 상태 즉시 동기화
  useEffect(() => {
    if (typeof window === 'undefined' || !selectedEpisodeId) return;
    const handleExternalSnapshotAdded = (e: Event) => {
      const detail = (
        e as CustomEvent<{ projectId?: string; episodeId?: string; snapshot?: Snapshot }>
      ).detail;
      if (
        !detail ||
        detail.projectId !== projectId ||
        detail.episodeId !== selectedEpisodeId ||
        !detail.snapshot
      ) {
        return;
      }
      setHistorySnapshots(prev => {
        if (prev.some(s => s.id === detail.snapshot!.id)) return prev;
        return [detail.snapshot!, ...prev].slice(0, 50);
      });
    };
    window.addEventListener('novelflow:snapshot-added', handleExternalSnapshotAdded);
    return () => {
      window.removeEventListener('novelflow:snapshot-added', handleExternalSnapshotAdded);
    };
  }, [projectId, selectedEpisodeId]);

  // Load and sync snapshots
  useEffect(() => {
    let isCancelled = false;
    isWordCountBaselineReadyRef.current = false;

    // DEF-P1-03: 회차 전환 시 이전 회차의 Diff 비교 뷰 및 스냅샷 편집 모달 상태를 즉시 초기화하여 타 회차 오복원 원천 차단
    isDiffModeRef.current = false;
    setIsDiffMode(false);
    setDiffTargetSnapshot(null);
    setShowSnapshotInputModal(false);
    setSnapshotNameEditId(null);
    setSnapshotMemoEditId(null);

    const initWordBaseline = () => {
      const currentEditor = tiptapEditorRef.current;
      const initialCount =
        currentEditor &&
        !currentEditor.isDestroyed &&
        hydratedEpisodeIdRef.current === selectedEpisodeId
          ? countPlainText(currentEditor.getText({ blockSeparator: '' })).withSpaces
          : getPlainTextCountsFromHtml(activeEpisodeRef.current?.content || '').withSpaces;
      lastSnapshotWordCountRef.current = initialCount;
      setLastSnapshotWordCount(initialCount);
      loadedEpisodeIdRef.current = selectedEpisodeId;
      isWordCountBaselineReadyRef.current = true;
    };

    const loadSnapshots = async () => {
      const currentEpisode = activeEpisodeRef.current;
      if (!selectedEpisodeId || !hasActiveEpisode || !currentEpisode) {
        setHistorySnapshots([]);
        lastSnapshotWordCountRef.current = 0;
        setLastSnapshotWordCount(0);
        loadedEpisodeIdRef.current = selectedEpisodeId;
        isWordCountBaselineReadyRef.current = false;
        return;
      }

      const snapKey = `novelflow_snapshots_${projectId}_${selectedEpisodeId}`;
      const canUseLocalCache = !userId || isProjectCacheOwnedBy(projectId, userId);
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

      if (!userId) {
        const savedSnaps = safeGetItem(snapKey);
        if (savedSnaps) {
          try {
            const rawParsed = JSON.parse(savedSnaps);
            const parsed: Snapshot[] = filterValidObjectsWithStringId<Snapshot>(rawParsed).map(s => ({
              ...s,
              episodeId: s.episodeId || selectedEpisodeId,
            }));
            const filtered = parsed.filter(s => {
              if (s.isBookmarked || !s.createdAt) return true;
              return new Date(s.createdAt) >= thirtyDaysAgo;
            });
            if (!isCancelled) setHistorySnapshots(filtered);
          } catch (e) {
            console.error(e);
            if (!isCancelled) setHistorySnapshots([]);
          }
        } else if (!isCancelled) {
          setHistorySnapshots([]);
        }
        if (!isCancelled) {
          initWordBaseline();
        }
        return;
      }

      // Supabase에서 가져오기
      try {
        const { data, error } = await supabase
          .from('episode_versions')
          .select('*')
          .eq('episode_id', selectedEpisodeId)
          .order('created_at', { ascending: false });

        if (isCancelled) return;
        if (error) throw error;

        if (data) {
          const validTypes = new Set<Snapshot['type']>([
            'manual',
            'auto_words',
            'auto_time',
            'pre_replace_backup',
          ]);
          const dbSnaps: Snapshot[] = data.map(d => ({
            id: d.id,
            episodeId: selectedEpisodeId,
            timestamp: formatSnapshotTimestamp(new Date(d.created_at)),
            name: d.name || '스냅샷',
            memo: d.memo || '',
            content: d.content || '',
            charCount: d.char_count || 0,
            type: validTypes.has(d.version_type) ? d.version_type : 'manual',
            createdAt: d.created_at,
            isBookmarked: !!d.is_bookmarked,
          }));

          const filtered = dbSnaps.filter(s => {
            if (s.isBookmarked || !s.createdAt) return true;
            return new Date(s.createdAt) >= thirtyDaysAgo;
          });

          setHistorySnapshots(filtered);
          if (canUseLocalCache) {
            writeLocalOrWarn(snapKey, JSON.stringify(filtered));
          }

          // Background cleanup: Delete non-bookmarked versions older than 30 days
          const cleanupDateString = thirtyDaysAgo.toISOString();
          (async () => {
            try {
              if (isCancelled) return;
              await supabase
                .from('episode_versions')
                .delete()
                .eq('episode_id', selectedEpisodeId)
                .not('is_bookmarked', 'is', true)
                .lt('created_at', cleanupDateString);
            } catch (err) {
              console.error('Failed to clean up old snapshots in Supabase:', err);
            }
          })();
        }
      } catch (err) {
        if (isCancelled) return;
        console.error('Failed to load snapshots from Supabase:', err);
        const savedSnaps = canUseLocalCache ? safeGetItem(snapKey) : null;
        if (savedSnaps) {
          try {
            const rawParsed = JSON.parse(savedSnaps);
            const parsed: Snapshot[] = filterValidObjectsWithStringId<Snapshot>(rawParsed).map(s => ({
              ...s,
              episodeId: s.episodeId || selectedEpisodeId,
            }));
            const filtered = parsed.filter(s => {
              if (s.isBookmarked || !s.createdAt) return true;
              return new Date(s.createdAt) >= thirtyDaysAgo;
            });
            setHistorySnapshots(filtered);
          } catch (e) {
            console.error(e);
          }
        }
      } finally {
        if (!isCancelled) {
          initWordBaseline();
        }
      }
    };

    loadSnapshots();

    return () => {
      isCancelled = true;
    };
  }, [
    selectedEpisodeId,
    projectId,
    hasActiveEpisode,
    userId,
    tiptapEditorRef,
    hydratedEpisodeIdRef,
    activeEpisodeRef,
  ]);

  useEffect(() => {
    if (selectedEpisodeId && loadedEpisodeIdRef.current === selectedEpisodeId) {
      if (userId && !isProjectCacheOwnedBy(projectId, userId)) return;
      const snapKey = `novelflow_snapshots_${projectId}_${selectedEpisodeId}`;
      writeLocalOrWarn(snapKey, JSON.stringify(historySnapshots));
    }
  }, [historySnapshots, selectedEpisodeId, projectId, userId]);

  // Load auto-save configuration from localStorage & sync with Supabase projects.editor_autosave_config
  useEffect(() => {
    if (!projectId) return;
    let isCancelled = false;
    const configKey = `novelflow_autosave_config_${projectId}`;
    const canUseLocalCache = !userId || isProjectCacheOwnedBy(projectId, userId);

    // SEC-03: 임계치 0/음수/NaN 오염 시 매 입력마다 episode_versions INSERT 폭주 차단 클램핑
    const sanitizeAutosaveConfig = (raw: unknown) => {
      const obj = raw && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {};
      const wordsEnabled = typeof obj.wordsEnabled === 'boolean' ? obj.wordsEnabled : true;
      const wordsThreshold =
        typeof obj.wordsThreshold === 'number' && Number.isFinite(obj.wordsThreshold)
          ? Math.min(50000, Math.max(100, Math.round(obj.wordsThreshold)))
          : 1000;
      const timeEnabled = typeof obj.timeEnabled === 'boolean' ? obj.timeEnabled : false;
      const timeInterval =
        typeof obj.timeInterval === 'number' && Number.isFinite(obj.timeInterval)
          ? Math.min(180, Math.max(1, Math.round(obj.timeInterval)))
          : 15;
      return { wordsEnabled, wordsThreshold, timeEnabled, timeInterval };
    };

    let localCfg = sanitizeAutosaveConfig(null);

    const saved = canUseLocalCache ? safeGetItem(configKey) : null;
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        localCfg = sanitizeAutosaveConfig(parsed);
      } catch (e) {
        console.error('Failed to parse autosave config:', e);
      }
    }

    setAutoSaveWordsEnabled(localCfg.wordsEnabled);
    setAutoSaveWordsThreshold(localCfg.wordsThreshold);
    setAutoSaveTimeEnabled(localCfg.timeEnabled);
    setAutoSaveTimeInterval(localCfg.timeInterval);

    if (!userId) return;

    const syncAutosaveConfig = async () => {
      try {
        const { data, error } = await supabase
          .from('projects')
          .select('editor_autosave_config')
          .eq('id', projectId)
          .single();

        if (isCancelled || error) return;

        const dbCfg = data?.editor_autosave_config;
        if (dbCfg && typeof dbCfg === 'object') {
          const resolved = sanitizeAutosaveConfig(dbCfg);
          setAutoSaveWordsEnabled(resolved.wordsEnabled);
          setAutoSaveWordsThreshold(resolved.wordsThreshold);
          setAutoSaveTimeEnabled(resolved.timeEnabled);
          setAutoSaveTimeInterval(resolved.timeInterval);
          if (canUseLocalCache) {
            writeLocalOrWarn(configKey, JSON.stringify(resolved));
          }
        } else {
          await supabase
            .from('projects')
            .update({ editor_autosave_config: localCfg })
            .eq('id', projectId);
        }
      } catch (err) {
        console.error('Failed to sync autosave config with Supabase:', err);
      }
    };

    syncAutosaveConfig();
    return () => {
      isCancelled = true;
    };
  }, [projectId, userId]);

  // Sync temporary states when opening the auto-save config modal
  useEffect(() => {
    if (showAutoSaveModal) {
      setTempWordsEnabled(autoSaveWordsEnabled);
      setTempWordsThreshold(autoSaveWordsThreshold);
      setTempTimeEnabled(autoSaveTimeEnabled);
      setTempTimeInterval(autoSaveTimeInterval);
    }
  }, [
    showAutoSaveModal,
    autoSaveWordsEnabled,
    autoSaveWordsThreshold,
    autoSaveTimeEnabled,
    autoSaveTimeInterval,
  ]);

  // Initialize refs for time-based auto-save
  useEffect(() => {
    const currentEpisode = activeEpisodeRef.current;
    if (
      hasActiveEpisode &&
      currentEpisode &&
      lastTimeSavedEpisodeIdRef.current !== selectedEpisodeId
    ) {
      lastTimeSavedContentRef.current = currentEpisode.content;
      lastTimeSavedTimeRef.current = Date.now();
      lastContentChangedTimeRef.current = Date.now();
      lastTimeSavedEpisodeIdRef.current = selectedEpisodeId;
    }
  }, [selectedEpisodeId, hasActiveEpisode, activeEpisodeRef]);

  // Background timer for time-based auto-save
  useEffect(() => {
    if (!autoSaveTimeEnabled || !selectedEpisodeId || !hasActiveEpisode) return;

    const intervalMs = autoSaveTimeInterval * 60 * 1000;

    const checkTimer = setInterval(async () => {
      if (!isFocusedPanelRef.current) return;
      const now = Date.now();
      const timeSinceLastSave = now - lastTimeSavedTimeRef.current;
      const timeSinceLastChange = now - lastContentChangedTimeRef.current;

      if (timeSinceLastSave >= intervalMs) {
        const currentEditor = tiptapEditorRef.current;
        const currentContent =
          currentEditor && !currentEditor.isDestroyed
            ? currentEditor.getHTML()
            : editorRef.current?.innerHTML || '';
        if (currentContent !== lastTimeSavedContentRef.current) {
          const oneHourMs = 60 * 60 * 1000;
          if (timeSinceLastChange < oneHourMs) {
            const rawPlain =
              currentEditor && !currentEditor.isDestroyed
                ? currentEditor.getText({ blockSeparator: '' })
                : editorRef.current?.textContent || '';
            const charCount = countPlainText(rawPlain).withSpaces;
            const timestamp = formatSnapshotTimestamp();
            const snapId = crypto.randomUUID();
            const snapName = `자동 저장 (${autoSaveTimeInterval}분 경과)`;
            const snapMemo = `${autoSaveTimeInterval}분 간격 시간 조건 도달 자동 저장 스냅샷`;

            const newSnap: Snapshot = {
              id: snapId,
              episodeId: selectedEpisodeId ?? undefined,
              timestamp,
              name: snapName,
              memo: snapMemo,
              content: currentContent,
              charCount,
              type: 'auto_time',
              createdAt: new Date().toISOString(),
            };

            setHistorySnapshots(prev => [newSnap, ...prev].slice(0, 50));
            lastSnapshotWordCountRef.current = charCount;
            setLastSnapshotWordCount(charCount);

            lastTimeSavedTimeRef.current = now;
            lastTimeSavedContentRef.current = currentContent;

            if (userId && selectedEpisodeId) {
              try {
                const persisted = onEnsureEpisodesPersistedRef.current
                  ? await onEnsureEpisodesPersistedRef.current([selectedEpisodeId])
                  : true;
                if (!persisted) {
                  emitAuxSyncWarning(
                    '자동 스냅샷',
                    '시간 자동 스냅샷 클라우드 저장에 실패했습니다. (이 기기에 임시 보관 중)'
                  );
                  return;
                }
                const { error } = await supabase.from('episode_versions').insert({
                  id: snapId,
                  episode_id: selectedEpisodeId,
                  name: snapName,
                  memo: snapMemo,
                  content: currentContent,
                  char_count: charCount,
                  version_type: 'auto_time',
                });
                if (error) throw error;
              } catch (err) {
                console.error('Failed to auto-save time snapshot to Supabase:', err);
                emitAuxSyncWarning(
                  '자동 스냅샷',
                  '시간 자동 스냅샷 클라우드 저장에 실패했습니다. (이 기기에 임시 보관 중)'
                );
              }
            }
          }
        }
      }
    }, 15000);

    return () => clearInterval(checkTimer);
  }, [
    autoSaveTimeEnabled,
    autoSaveTimeInterval,
    selectedEpisodeId,
    hasActiveEpisode,
    userId,
    projectId,
    isFocusedPanelRef,
    tiptapEditorRef,
    editorRef,
    onEnsureEpisodesPersistedRef,
  ]);

  const saveAutoSaveConfig = (
    wordsOn: boolean,
    threshold: number,
    timeOn: boolean,
    interval: number
  ) => {
    const safeThreshold =
      typeof threshold === 'number' && Number.isFinite(threshold)
        ? Math.min(50000, Math.max(100, Math.round(threshold)))
        : 1000;
    const safeInterval =
      typeof interval === 'number' && Number.isFinite(interval)
        ? Math.min(180, Math.max(1, Math.round(interval)))
        : 15;

    setAutoSaveWordsEnabled(wordsOn);
    setAutoSaveWordsThreshold(safeThreshold);
    setAutoSaveTimeEnabled(timeOn);
    setAutoSaveTimeInterval(safeInterval);

    const nextCfg = {
      wordsEnabled: wordsOn,
      wordsThreshold: safeThreshold,
      timeEnabled: timeOn,
      timeInterval: safeInterval,
    };

    if (projectId) {
      const configKey = `novelflow_autosave_config_${projectId}`;
      if (!userId || isProjectCacheOwnedBy(projectId, userId)) {
        writeLocalOrWarn(configKey, JSON.stringify(nextCfg));
      }

      if (userId) {
        void (async () => {
          try {
            const { error } = await supabase
              .from('projects')
              .update({ editor_autosave_config: nextCfg })
              .eq('id', projectId);
            if (error) throw error;
          } catch (err) {
            console.error('Failed to update autosave config in Supabase:', err);
            emitAuxSyncWarning(
              '자동 저장 설정',
              '자동 저장 설정을 서버에 반영하지 못했습니다. (이 기기에만 적용됨)'
            );
          }
        })();
      }
    }
    setShowAutoSaveModal(false);
  };

  // 글자 수 조건부 자동 스냅샷 저장 (0자 달성 오탐 및 빈 초기화 구간 차단 가드 적용)
  const checkWordCountAutoSnapshot = (
    targetEpisodeId: string,
    html: string,
    charCount: number
  ) => {
    if (
      autoSaveWordsEnabled &&
      loadedEpisodeIdRef.current === targetEpisodeId &&
      isWordCountBaselineReadyRef.current &&
      charCount > 0 &&
      Math.abs(charCount - lastSnapshotWordCountRef.current) >= autoSaveWordsThreshold
    ) {
      lastSnapshotWordCountRef.current = charCount;
      const timestamp = formatSnapshotTimestamp();
      const snapId = crypto.randomUUID();
      const snapName = `자동 저장 (${charCount}자 달성)`;
      const snapMemo = `${autoSaveWordsThreshold.toLocaleString()}자 글자 수 변동 도달 자동 저장 스냅샷`;

      const newSnap: Snapshot = {
        id: snapId,
        episodeId: targetEpisodeId,
        timestamp,
        name: snapName,
        memo: snapMemo,
        content: html,
        charCount,
        type: 'auto_words',
        createdAt: new Date().toISOString(),
      };
      setHistorySnapshots(prev => [newSnap, ...prev].slice(0, 50));
      setLastSnapshotWordCount(charCount);

      if (userId && targetEpisodeId) {
        (async () => {
          try {
            const persisted = onEnsureEpisodesPersistedRef.current
              ? await onEnsureEpisodesPersistedRef.current([targetEpisodeId])
              : true;
            if (!persisted) {
              emitAuxSyncWarning(
                '자동 스냅샷',
                '글자수 자동 스냅샷 클라우드 저장에 실패했습니다. (이 기기에 임시 보관 중)'
              );
              return;
            }
            const { error } = await supabase.from('episode_versions').insert({
              id: snapId,
              episode_id: targetEpisodeId,
              name: snapName,
              memo: snapMemo,
              content: html,
              char_count: charCount,
              version_type: 'auto_words',
            });
            if (error) throw error;
          } catch (err) {
            console.error('Failed to auto-save snapshot to Supabase:', err);
            emitAuxSyncWarning(
              '자동 스냅샷',
              '글자수 자동 스냅샷 클라우드 저장에 실패했습니다. (이 기기에 임시 보관 중)'
            );
          }
        })();
      }
    }
  };

  const handleCreateSnapshot = () => {
    if (!activeEpisode) return;
    flushPendingSyncRef.current(selectedEpisodeId);
    const timestamp = formatSnapshotTimestamp();
    setSnapshotInputName(`스냅샷 (${timestamp})`);
    setSnapshotInputMemo('');
    setShowSnapshotInputModal(true);
  };

  // 모달 확인 시 스냅샷 실제 저장 (광클·연타 중복 생성 동기 가드 적용)
  const confirmCreateSnapshot = async () => {
    if (!activeEpisode || isCreatingSnapshotRef.current) return;
    isCreatingSnapshotRef.current = true;
    setIsCreatingSnapshot(true);

    try {
      flushPendingSyncRef.current(selectedEpisodeId);
      const targetEpisodeId = selectedEpisodeId;
      const currentEditor = tiptapEditorRef.current;
      const snapshotContent =
        !isDiffMode && currentEditor && !currentEditor.isDestroyed
          ? currentEditor.getHTML()
          : activeEpisode.content;
      const snapshotCharCount =
        !isDiffMode && currentEditor && !currentEditor.isDestroyed
          ? countPlainText(currentEditor.getText({ blockSeparator: '' })).withSpaces
          : charCountWithSpaces;
      const timestamp = formatSnapshotTimestamp();
      const snapId = crypto.randomUUID();
      const snapName = snapshotInputName.trim() || `스냅샷 (${timestamp})`;
      const snapMemo = snapshotInputMemo.trim() || '수동 저장 스냅샷';

      const newSnap: Snapshot = {
        id: snapId,
        episodeId: targetEpisodeId ?? undefined,
        timestamp,
        name: snapName,
        memo: snapMemo,
        content: snapshotContent,
        charCount: snapshotCharCount,
        type: 'manual',
        createdAt: new Date().toISOString(),
      };
      setHistorySnapshots(prev => [newSnap, ...prev].slice(0, 50));
      lastSnapshotWordCountRef.current = snapshotCharCount;
      setLastSnapshotWordCount(snapshotCharCount);
      setShowSnapshotInputModal(false);

      if (userId && targetEpisodeId) {
        try {
          const persisted = onEnsureEpisodesPersistedRef.current
            ? await onEnsureEpisodesPersistedRef.current([targetEpisodeId])
            : true;
          if (!persisted) {
            showAlert(
              '스냅샷은 이 기기에 임시 저장되었지만, 회차 클라우드 저장에 실패하여 서버 백업이 보류되었습니다. 네트워크 연결 및 상단 저장 상태를 확인해 주세요.'
            );
            return;
          }
          const { error } = await supabase.from('episode_versions').insert({
            id: snapId,
            episode_id: targetEpisodeId,
            name: snapName,
            memo: snapMemo,
            content: snapshotContent,
            char_count: snapshotCharCount,
            version_type: 'manual',
          });
          if (error) throw error;
        } catch (err) {
          console.error('Failed to insert snapshot to Supabase:', err);
          const pgCode = (err as { code?: string } | null)?.code;
          if (pgCode === '23503') {
            showAlert(
              '스냅샷은 이 기기에 임시 저장되었지만, 회차가 아직 서버에 반영되지 않아 클라우드 백업에 실패했습니다. 잠시 후 다시 시도해 주세요.'
            );
          } else {
            showAlert(
              '스냅샷은 이 기기에 임시 저장되었지만, 클라우드 백업에 실패했습니다. 네트워크 연결 또는 로그인 상태를 확인해 주세요.'
            );
          }
        }
      }
    } finally {
      isCreatingSnapshotRef.current = false;
      setIsCreatingSnapshot(false);
    }
  };

  const handleRestoreSnapshot = (content: string, sourceEpisodeId?: string) => {
    if (!activeEpisode || !selectedEpisodeId) return;
    // DEF-P1-03: 다른 회차에 속한 스냅샷이 현재 활성 회차로 오복원되는 것을 이중 차단
    const resolvedSourceEpisodeId = sourceEpisodeId ?? diffTargetSnapshot?.episodeId;
    if (resolvedSourceEpisodeId && resolvedSourceEpisodeId !== selectedEpisodeId) {
      return;
    }

    if (pendingSyncTimerRef.current !== null) {
      window.clearTimeout(pendingSyncTimerRef.current);
      pendingSyncTimerRef.current = null;
      pendingSyncEpisodeIdRef.current = null;
    }

    const safeNormalized = sanitizeAndNormalizeEditorHtml(content);
    const currentEditor = tiptapEditorRef.current;

    if (currentEditor && !currentEditor.isDestroyed) {
      // 직전 타이핑 히스토리 그룹을 마감하여 스냅샷 복원 직후 Ctrl+Z 1회로 정확히 원복되도록 보장
      currentEditor.view.dispatch(
        closeHistory(currentEditor.state.tr)
          .setMeta('addToHistory', false)
          .setMeta('preventUpdate', true)
      );

      isHydratingRef.current = true;
      try {
        // setContent는 내부적으로 ProseMirror tr.replaceWith(...)를 디스패치하므로 UndoRedo 스택에 기록됨
        currentEditor.commands.setContent(safeNormalized, { emitUpdate: false });
        // 복원 직후 500ms 내 후속 타이핑이 스냅샷 복원 Undo 그룹에 병합되지 않도록 마감
        currentEditor.view.dispatch(
          closeHistory(currentEditor.state.tr)
            .setMeta('addToHistory', false)
            .setMeta('preventUpdate', true)
        );
      } finally {
        isHydratingRef.current = false;
      }
      const restoredHtml = currentEditor.getHTML();
      const restoredCounts = countPlainText(currentEditor.getText({ blockSeparator: '' }));

      lastSyncedHtmlRef.current = { episodeId: selectedEpisodeId, html: restoredHtml };
      setLiveCharCounts(restoredCounts);
      lastSnapshotWordCountRef.current = restoredCounts.withSpaces;
      setLastSnapshotWordCount(restoredCounts.withSpaces);

      setEpisodes(prev =>
        prev.map(ep =>
          ep.id === selectedEpisodeId
            ? {
                ...ep,
                content: restoredHtml,
                charCount: restoredCounts.withSpaces,
                updatedAt: new Date().toISOString(),
              }
            : ep
        )
      );

      requestAnimationFrame(() => {
        if (!currentEditor.isDestroyed) {
          try {
            currentEditor.commands.focus('end');
          } catch {
            // Diff 모드 해제 직후 view 마운트 전이면 무시
          }
        }
      });
      return;
    }

    const counts = getPlainTextCountsFromHtml(safeNormalized);

    setLiveCharCounts(counts);
    lastSnapshotWordCountRef.current = counts.withSpaces;
    setLastSnapshotWordCount(counts.withSpaces);

    setEpisodes(prev =>
      prev.map(ep =>
        ep.id === selectedEpisodeId
          ? {
              ...ep,
              content: safeNormalized,
              charCount: counts.withSpaces,
              updatedAt: new Date().toISOString(),
            }
          : ep
      )
    );
  };

  const handleUpdateSnapshotInfo = async (snapId: string, updates: Partial<Snapshot>) => {
    const targetEpisodeId = selectedEpisodeId;
    const prevSnapshot = historySnapshots.find(snap => snap.id === snapId) ?? null;
    setHistorySnapshots(prev =>
      prev.map(snap => (snap.id === snapId ? { ...snap, ...updates } : snap))
    );

    if (userId) {
      try {
        const dbUpdates: { name?: string; memo?: string; is_bookmarked?: boolean } = {};
        if (updates.name !== undefined) dbUpdates.name = updates.name;
        if (updates.memo !== undefined) dbUpdates.memo = updates.memo;
        if (updates.isBookmarked !== undefined) dbUpdates.is_bookmarked = updates.isBookmarked;

        const { error } = await supabase
          .from('episode_versions')
          .update(dbUpdates)
          .eq('id', snapId);
        if (error) throw error;
      } catch (err) {
        console.error('Failed to update snapshot in Supabase:', err);
        if (prevSnapshot && activeEpisodeRef.current?.id === targetEpisodeId) {
          setHistorySnapshots(prev =>
            prev.map(snap => (snap.id === snapId ? prevSnapshot : snap))
          );
        }
        emitAuxSyncWarning('스냅샷', '스냅샷 정보 수정에 실패하여 이전 상태로 복원되었습니다.');
      }
    }
  };

  const handleDeleteSnapshot = async (snapId: string) => {
    const targetEpisodeId = selectedEpisodeId;
    const removedIdx = historySnapshots.findIndex(snap => snap.id === snapId);
    const removedSnapshot = removedIdx >= 0 ? historySnapshots[removedIdx] : null;
    setHistorySnapshots(prev => prev.filter(snap => snap.id !== snapId));

    if (userId) {
      try {
        const { error } = await supabase.from('episode_versions').delete().eq('id', snapId);
        if (error) throw error;
      } catch (err) {
        console.error('Failed to delete snapshot from Supabase:', err);
        if (removedSnapshot && activeEpisodeRef.current?.id === targetEpisodeId) {
          setHistorySnapshots(prev => {
            if (prev.some(s => s.id === snapId)) return prev;
            const restored = [...prev];
            restored.splice(Math.min(removedIdx, restored.length), 0, removedSnapshot);
            return restored;
          });
        }
        emitAuxSyncWarning('스냅샷', '스냅샷 삭제에 실패하여 항목이 유지되었습니다.');
      }
    }
  };

  return {
    historySnapshots,
    showHistoryModal,
    setShowHistoryModal,
    showSnapshotInputModal,
    setShowSnapshotInputModal,
    snapshotInputName,
    setSnapshotInputName,
    snapshotInputMemo,
    setSnapshotInputMemo,
    isCreatingSnapshot,
    snapshotNameEditId,
    setSnapshotNameEditId,
    snapshotNameEditValue,
    setSnapshotNameEditValue,
    snapshotMemoEditId,
    setSnapshotMemoEditId,
    snapshotMemoEditValue,
    setSnapshotMemoEditValue,
    showAutoSaveModal,
    setShowAutoSaveModal,
    tempWordsEnabled,
    setTempWordsEnabled,
    tempWordsThreshold,
    setTempWordsThreshold,
    tempTimeEnabled,
    setTempTimeEnabled,
    tempTimeInterval,
    setTempTimeInterval,
    isDiffMode,
    isDiffModeRef,
    setIsDiffMode,
    diffTargetSnapshot,
    setDiffTargetSnapshot,
    markContentChanged,
    resetWordCountBaselineReady,
    prependLocalSnapshot,
    saveAutoSaveConfig,
    checkWordCountAutoSnapshot,
    handleCreateSnapshot,
    confirmCreateSnapshot,
    handleRestoreSnapshot,
    handleUpdateSnapshotInfo,
    handleDeleteSnapshot,
  };
}
