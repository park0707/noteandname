import { useState, useEffect, useRef, useCallback } from 'react';
import type { RefObject } from 'react';
import { supabase } from '../lib/supabase';
import { isProjectCacheOwnedBy, safeGetItem } from '../lib/safeStorage';
import {
  fetchUserEpisodeNamingConfig,
  hasHydratedEpisodeNamingConfig,
  readCachedEpisodeNamingConfig,
  resolveNextEpisodeTitle,
  saveUserEpisodeNamingConfig,
} from '../lib/episodeNaming';
import {
  buildEpisodeFingerprint,
  classifySupabaseSaveError,
  clearDirtyEpisodesMeta,
  computeNextUpdatedAtIso,
  countPlainTextWithSpaces,
  filterValidObjectsWithStringId,
  getEpisodesDbSyncedKey,
  htmlToPlainTextForMerge,
  isDifferentTimestamp,
  isValidUUID,
  markDirtyEpisodesMeta,
  plainTextToEpisodeHtml,
  readDirtyEpisodesMeta,
  readSyncedEpisodeVersions,
  writeLocalOrWarn,
  writeSyncedEpisodeVersions,
  type DirtyEpisodesMetaMap,
  type EditorFlushDelta,
} from '../lib/episodeSyncUtils';
import type { DirtyEpisodeConflictItem } from '../components/workspace/EpisodeRecoveryModal';
import type { SaveConflictEpisodeItem } from '../components/workspace/EpisodeConflictModal';
import type { Episode, Project, Snapshot } from '../components/workspace/types';

export type ConflictResolutionSide = 'server' | 'local' | 'merged';

interface BackupSnapshotCandidate {
  episodeId: string;
  origin: 'server' | 'local';
  content: string;
  memo: string;
  canInsertToDb: boolean;
}

function formatConflictBackupDates(date: Date = new Date()): {
  display: string;
  snapshotTimestamp: string;
  iso: string;
} {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return {
    display: `${yyyy}-${mm}-${dd} ${hh}:${min}`,
    snapshotTimestamp: `${yyyy}-${mm}-${dd}-${hh}-${min}`,
    iso: date.toISOString(),
  };
}

async function saveConflictBackupSnapshots(
  projectId: string,
  userId: string | null,
  candidates: BackupSnapshotCandidate[]
): Promise<void> {
  if (candidates.length === 0) return;
  const dates = formatConflictBackupDates();
  const dbRows: Array<{
    id: string;
    episode_id: string;
    name: string;
    memo: string;
    content: string;
    char_count: number;
    version_type: 'pre_replace_backup';
  }> = [];

  for (const item of candidates) {
    const plain = htmlToPlainTextForMerge(item.content);
    const charCount = countPlainTextWithSpaces(plain);
    if (charCount === 0) continue;

    const snapId = crypto.randomUUID();
    const versionLabel = item.origin === 'server' ? '서버 버전' : '로컬 버전';
    const snapName = `${dates.display} 복구 (${versionLabel})`;

    const newSnap: Snapshot = {
      id: snapId,
      episodeId: item.episodeId,
      timestamp: dates.snapshotTimestamp,
      name: snapName,
      memo: item.memo,
      content: item.content,
      charCount,
      type: 'pre_replace_backup',
      createdAt: dates.iso,
    };

    // 로컬 스냅샷 캐시에 즉시 반영 (50개 상한)
    const snapKey = `novelflow_snapshots_${projectId}_${item.episodeId}`;
    const canWriteLocal = !userId || isProjectCacheOwnedBy(projectId, userId);
    if (canWriteLocal) {
      let existing: Snapshot[] = [];
      const raw = safeGetItem(snapKey);
      if (raw) {
        try {
          existing = filterValidObjectsWithStringId<Snapshot>(JSON.parse(raw));
        } catch {
          existing = [];
        }
      }
      const nextList = [newSnap, ...existing.filter(s => s.id !== snapId)].slice(0, 50);
      writeLocalOrWarn(snapKey, JSON.stringify(nextList));
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('novelflow:snapshot-added', {
          detail: { projectId, episodeId: item.episodeId, snapshot: newSnap },
        })
      );
    }

    if (userId && item.canInsertToDb && isValidUUID(item.episodeId)) {
      dbRows.push({
        id: snapId,
        episode_id: item.episodeId,
        name: snapName,
        memo: item.memo,
        content: item.content,
        char_count: charCount,
        version_type: 'pre_replace_backup',
      });
    }
  }

  if (dbRows.length > 0) {
    try {
      const { error } = await supabase.from('episode_versions').insert(dbRows);
      if (error) throw error;
    } catch (err) {
      console.error('Failed to save conflict backup snapshots to Supabase:', err);
    }
  }
}

export interface EpisodeSaveConflictState {
  projectId: string;
  conflicts: SaveConflictEpisodeItem[];
}

export interface EpisodeRecoveryConflictState {
  projectId: string;
  dbEpisodes: Episode[];
  localEpisodes: Episode[];
  dirtyMeta: DirtyEpisodesMetaMap;
  conflicts: DirtyEpisodeConflictItem[];
}

type EpisodeUpsertRow = {
  id: string;
  parent_id: string | null;
  [key: string]: unknown;
};

/**
 * SEC-03 & SEC-05: 손상된 로컬 데이터의 자기참조(parent_id === id) 또는 비UUID parent_id가
 * episodes RLS WITH CHECK(42501) 및 UUID 캐스트(22P02)로 저장 전체를 영구 차단하지 않도록 정제합니다.
 */
function sanitizeParentIdForDb(
  episodeId: string,
  parentId: string | null | undefined
): string | null {
  if (!parentId || parentId === episodeId || !isValidUUID(parentId)) {
    return null;
  }
  return parentId;
}

/**
 * SEC-05: `episodes` RLS WITH CHECK가 `parent_id`의 동일 프로젝트 소속을 검증하므로,
 * 단일 배치에 폴더와 하위 회차가 함께 포함된 경우 부모 행부터 순차 업서트합니다.
 * 배치 내부 부모-자식 의존성이 없으면 기존과 동일하게 단일 upsert 1회로 실행됩니다.
 */
async function upsertEpisodesInParentOrder(
  rows: EpisodeUpsertRow[]
): Promise<{ data: Array<{ id: string; updated_at: string }>; error: unknown }> {
  if (rows.length <= 1) {
    const { data, error } = await supabase
      .from('episodes')
      .upsert(rows)
      .select('id, updated_at');
    return {
      data: (data as Array<{ id: string; updated_at: string }> | null) || [],
      error,
    };
  }

  const batchIds = new Set(rows.map(r => r.id));
  const hasIntraBatchParent = rows.some(
    r => typeof r.parent_id === 'string' && r.parent_id !== r.id && batchIds.has(r.parent_id)
  );
  if (!hasIntraBatchParent) {
    const { data, error } = await supabase
      .from('episodes')
      .upsert(rows)
      .select('id, updated_at');
    return {
      data: (data as Array<{ id: string; updated_at: string }> | null) || [],
      error,
    };
  }

  const resolvedIds = new Set<string>();
  let remaining = rows;
  const allReturned: Array<{ id: string; updated_at: string }> = [];

  while (remaining.length > 0) {
    const wave: EpisodeUpsertRow[] = [];
    const nextRemaining: EpisodeUpsertRow[] = [];
    for (const row of remaining) {
      const parentId = row.parent_id;
      const waitsForBatchParent =
        typeof parentId === 'string' &&
        parentId !== row.id &&
        batchIds.has(parentId) &&
        !resolvedIds.has(parentId);
      if (waitsForBatchParent) {
        nextRemaining.push(row);
      } else {
        wave.push(row);
      }
    }

    const toSend = wave.length > 0 ? wave : nextRemaining;
    const { data, error } = await supabase
      .from('episodes')
      .upsert(toSend)
      .select('id, updated_at');
    if (error) {
      return { data: allReturned, error };
    }
    if (Array.isArray(data)) {
      allReturned.push(...(data as Array<{ id: string; updated_at: string }>));
    }
    toSend.forEach(r => resolvedIds.add(r.id));
    if (wave.length === 0) break;
    remaining = nextRemaining;
  }

  return { data: allReturned, error: null };
}

export interface UseEpisodesSyncParams {
  selectedProjectId: string | null;
  userId: string | null;
  userIdRef: RefObject<string | null>;
  selectedProjectRef: RefObject<Project | null>;
  remoteRefreshTick: number;
  notifyOtherTabsSaved: (projectId: string) => void;
  onReconcileLayout: (nextEpisodes: Episode[]) => void;
  onClearLayoutEpisodeSelection: () => void;
}

export function useEpisodesSync({
  selectedProjectId,
  userId,
  userIdRef,
  selectedProjectRef,
  remoteRefreshTick,
  notifyOtherTabsSaved,
  onReconcileLayout,
  onClearLayoutEpisodeSelection,
}: UseEpisodesSyncParams) {
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [trashEpisodes, setTrashEpisodes] = useState<Episode[]>([]);
  const [editorSaveStatus, setEditorSaveStatus] = useState<'saved' | 'saving' | 'error'>('saved');
  const [editorSaveError, setEditorSaveError] = useState<string | null>(null);
  const [episodesReloadTick, setEpisodesReloadTick] = useState(0);

  const [episodeSaveConflict, setEpisodeSaveConflict] = useState<EpisodeSaveConflictState | null>(null);
  const [isResolvingSaveConflict, setIsResolvingSaveConflict] = useState(false);
  const [saveConflictError, setSaveConflictError] = useState<string | null>(null);

  const [episodeRecoveryConflict, setEpisodeRecoveryConflict] =
    useState<EpisodeRecoveryConflictState | null>(null);
  const [isResolvingRecovery, setIsResolvingRecovery] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);

  const loadedEpisodesProjectIdRef = useRef<string | null>(null);
  const hydratedEpisodesRef = useRef<Episode[] | null>(null);
  const loadFailedEpisodesProjectIdRef = useRef<string | null>(null);
  const offlineDirtyEpisodesRef = useRef<boolean>(false);
  const pendingEpisodesSaveRef = useRef<boolean>(false);
  const episodesSaveSeqRef = useRef<number>(0);
  const episodesLoadGenRef = useRef<number>(0);
  const episodesPersistChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const episodesDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const episodesLocalSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingLocalEpisodesPayloadRef = useRef<{
    projectId: string;
    episodes: Episode[];
    dirtyEntries?: DirtyEpisodesMetaMap;
  } | null>(null);
  const offlineBaselineFingerprintsRef = useRef<{ [id: string]: string }>({});
  const offlineBaselineUpdatedAtRef = useRef<{ [id: string]: string }>({});
  const syncedEpisodeFingerprintsRef = useRef<{ [id: string]: string }>({});
  const syncedEpisodeUpdatedAtRef = useRef<{ [id: string]: string }>({});
  const loadedTrashProjectIdRef = useRef<string | null>(null);
  const prevTrashProjectIdRef = useRef<string | null>(null);
  const lastLoadedEpisodesUserIdRef = useRef<string | null>(null);
  const lastProcessedReloadTickRef = useRef<number>(0);
  const lastProcessedRemoteTickRef = useRef<number>(0);

  const editorSaveStatusRef = useRef<'saved' | 'saving' | 'error'>(editorSaveStatus);
  editorSaveStatusRef.current = editorSaveStatus;
  const episodesRef = useRef<Episode[]>(episodes);
  episodesRef.current = episodes;
  const episodeRecoveryConflictRef = useRef(episodeRecoveryConflict);
  episodeRecoveryConflictRef.current = episodeRecoveryConflict;
  const episodeSaveConflictRef = useRef(episodeSaveConflict);
  episodeSaveConflictRef.current = episodeSaveConflict;

  const onReconcileLayoutRef = useRef(onReconcileLayout);
  onReconcileLayoutRef.current = onReconcileLayout;
  const onClearLayoutEpisodeSelectionRef = useRef(onClearLayoutEpisodeSelection);
  onClearLayoutEpisodeSelectionRef.current = onClearLayoutEpisodeSelection;

  // 프로젝트 변경·해제 시 저장 충돌 상태 초기화
  useEffect(() => {
    setEpisodeSaveConflict(null);
    setSaveConflictError(null);
  }, [selectedProjectId]);

  // QA-14: 휴지통(trashEpisodes) 단일 로드 & 로컬스토리지 싱크 (Split View 전 패널 실시간 공유)
  useEffect(() => {
    const projectId = selectedProjectId;
    if (!projectId) {
      prevTrashProjectIdRef.current = null;
      loadedTrashProjectIdRef.current = null;
      setTrashEpisodes([]);
      return;
    }

    const isProjectChanged = prevTrashProjectIdRef.current !== projectId;
    if (isProjectChanged) {
      prevTrashProjectIdRef.current = projectId;
      loadedTrashProjectIdRef.current = null;
      setTrashEpisodes([]);
    }

    if (!userId) return;
    // SEC-01: 타 계정 소유 프로젝트의 휴지통 로드·로컬 캐시 읽기/덮어쓰기 차단
    if (
      selectedProjectRef.current?.id === projectId &&
      selectedProjectRef.current.user_id &&
      selectedProjectRef.current.user_id !== userId
    ) {
      return;
    }

    let isCancelled = false;
    loadedTrashProjectIdRef.current = null;

    const loadTrash = async () => {
      const trashKey = `novelflow_trash_${projectId}`;
      const canUseLocalCache = isProjectCacheOwnedBy(projectId, userId);
      try {
        const { data, error } = await supabase
          .from('episodes')
          .select('*')
          .eq('project_id', projectId)
          .not('deleted_at', 'is', null)
          .order('deleted_at', { ascending: false });

        if (isCancelled) return;
        if (error) throw error;

        if (data) {
          const dbTrash: Episode[] = data.map(d => ({
            id: d.id,
            projectId: d.project_id,
            title: d.title,
            content: d.content,
            charCount: d.char_count,
            isFolder: d.is_folder,
            parentId: d.parent_id,
            orderIndex: d.order_index ?? undefined,
            storyYear: d.story_year ?? null,
            storyTimeLabel: d.story_time_label ?? undefined,
            aiAnalyzedHash: d.ai_analyzed_hash ?? undefined,
            deletedAt: d.deleted_at,
            updatedAt: d.updated_at || d.deleted_at || new Date().toISOString(),
          }));
          setTrashEpisodes(dbTrash);
          if (canUseLocalCache) {
            writeLocalOrWarn(trashKey, JSON.stringify(dbTrash));
          }
        }
      } catch (err) {
        if (isCancelled) return;
        console.error('Failed to fetch trash from Supabase, loading fallback:', err);
        const savedTrash = canUseLocalCache ? safeGetItem(trashKey) : null;
        if (savedTrash) {
          try {
            const parsed = JSON.parse(savedTrash);
            if (Array.isArray(parsed)) {
              setTrashEpisodes(filterValidObjectsWithStringId<Episode>(parsed));
            }
          } catch (e) {
            console.error(e);
          }
        }
      } finally {
        if (!isCancelled) {
          loadedTrashProjectIdRef.current = projectId;
        }
      }
    };

    loadTrash();
    return () => {
      isCancelled = true;
    };
  }, [selectedProjectId, userId, selectedProjectRef, remoteRefreshTick, episodesReloadTick]);

  useEffect(() => {
    if (!selectedProjectId || loadedTrashProjectIdRef.current !== selectedProjectId) return;
    if (userIdRef.current && !isProjectCacheOwnedBy(selectedProjectId, userIdRef.current)) return;
    writeLocalOrWarn(`novelflow_trash_${selectedProjectId}`, JSON.stringify(trashEpisodes));
  }, [trashEpisodes, selectedProjectId, userIdRef]);

  // 에피소드 배열을 Supabase DB에 영속화하는 공용 헬퍼 (직렬 체인 + Dirty 회차 정밀 Upsert + QA-06 updated_at 낙관적 잠금 + 빈 배열 오삭제·세대 가드 포함)
  const persistEpisodesToDb = useCallback(
    (
      projectId: string,
      targetEpisodes: Episode[],
      options?: {
        baselineFingerprints?: { [id: string]: string };
        baselineUpdatedAt?: { [id: string]: string };
        forceOverwrite?: boolean;
      }
    ): Promise<boolean> => {
      const loadGen = episodesLoadGenRef.current;

      const execute = async (): Promise<boolean> => {
        if (!userIdRef.current) return false;
        if (
          selectedProjectRef.current?.id !== projectId ||
          episodesLoadGenRef.current !== loadGen
        ) {
          return false;
        }
        const reqSeq = ++episodesSaveSeqRef.current;
        const compareFingerprints =
          options?.baselineFingerprints ?? syncedEpisodeFingerprintsRef.current;
        const compareUpdatedAt = options?.baselineUpdatedAt ?? syncedEpisodeUpdatedAtRef.current;
        const forceOverwrite = options?.forceOverwrite ?? false;

        try {
          if (targetEpisodes.length > 0) {
            const currentIdSet = new Set<string>();
            type DirtyRowPayload = {
              id: string;
              project_id: string;
              title: string;
              content: string;
              char_count: number;
              is_folder: boolean;
              parent_id: string | null;
              order_index: number;
              updated_at: string;
              story_year: number | null;
              story_time_label: string | null;
              ai_analyzed_hash: string | null;
              deleted_at: null;
            };
            const dirtyEntries: Array<{
              ep: Episode;
              orderIdx: number;
              row: DirtyRowPayload;
              fingerprint: string;
              knownUpdatedAt: string | undefined;
            }> = [];

            targetEpisodes.forEach((ep, idx) => {
              currentIdSet.add(ep.id);
              const fp = buildEpisodeFingerprint(ep, idx);
              if (compareFingerprints[ep.id] !== fp) {
                const knownUpdatedAt = compareUpdatedAt[ep.id];
                const nextUpdatedAt = computeNextUpdatedAtIso(ep.updatedAt, knownUpdatedAt);
                dirtyEntries.push({
                  ep,
                  orderIdx: idx,
                  fingerprint: fp,
                  knownUpdatedAt,
                  row: {
                    id: ep.id,
                    project_id: projectId,
                    title: ep.title,
                    content: ep.content,
                    char_count: ep.charCount || 0,
                    is_folder: ep.isFolder || false,
                    parent_id: sanitizeParentIdForDb(ep.id, ep.parentId),
                    order_index: ep.orderIndex !== undefined ? ep.orderIndex : idx,
                    updated_at: nextUpdatedAt,
                    story_year: ep.storyYear ?? null,
                    story_time_label: ep.storyTimeLabel || null,
                    ai_analyzed_hash: ep.aiAnalyzedHash || null,
                    deleted_at: null,
                  },
                });
              }
            });

            if (dirtyEntries.length > 0) {
              const persistedEntries: typeof dirtyEntries = [];

              const isCurrentGeneration = () =>
                selectedProjectRef.current?.id === projectId &&
                episodesLoadGenRef.current === loadGen &&
                episodesSaveSeqRef.current === reqSeq;

              const commitSyncedEntry = (
                entry: (typeof dirtyEntries)[number],
                confirmedIso: string
              ) => {
                persistedEntries.push(entry);
                if (isCurrentGeneration()) {
                  syncedEpisodeFingerprintsRef.current[entry.row.id] = entry.fingerprint;
                  syncedEpisodeUpdatedAtRef.current[entry.row.id] = confirmedIso;
                }
              };

              const triggerConflictModal = (conflicts: SaveConflictEpisodeItem[]) => {
                if (isCurrentGeneration()) {
                  setEpisodeSaveConflict({ projectId, conflicts });
                  setSaveConflictError(null);
                  setEditorSaveStatus('error');
                  setEditorSaveError(
                    '다른 기기에서 더 최신 원고가 저장되어 동기화가 일시 중단되었습니다.'
                  );
                }
              };

              type ServerCheckRow = {
                id: string;
                title: string;
                content: string;
                char_count: number;
                is_folder: boolean;
                parent_id: string | null;
                order_index: number | null;
                story_year: number | null;
                story_time_label: string | null;
                ai_analyzed_hash: string | null;
                updated_at: string;
                deleted_at: string | null;
              };

              const buildServerRowFingerprint = (s: ServerCheckRow, fallbackIdx: number) =>
                buildEpisodeFingerprint(
                  {
                    id: s.id,
                    projectId,
                    title: s.title,
                    content: s.content,
                    charCount: s.char_count || 0,
                    isFolder: Boolean(s.is_folder),
                    parentId: s.parent_id ?? null,
                    orderIndex: s.order_index ?? fallbackIdx,
                    storyYear: s.story_year ?? null,
                    storyTimeLabel: s.story_time_label ?? undefined,
                    aiAnalyzedHash: s.ai_analyzed_hash ?? undefined,
                    updatedAt: s.updated_at,
                  },
                  fallbackIdx
                );

              const toConflictItem = (
                entry: (typeof dirtyEntries)[number],
                serverRow?: ServerCheckRow
              ): SaveConflictEpisodeItem => ({
                id: entry.row.id,
                title: entry.row.title,
                isFolder: entry.row.is_folder,
                localContent: entry.row.content,
                localCharCount: entry.row.char_count,
                localUpdatedAt: entry.ep.updatedAt || entry.row.updated_at,
                serverTitle: serverRow ? serverRow.title : null,
                serverContent: serverRow ? serverRow.content : null,
                serverCharCount: serverRow ? serverRow.char_count || 0 : null,
                serverUpdatedAt: serverRow ? serverRow.updated_at : null,
                serverDeletedState: !serverRow
                  ? 'deleted'
                  : serverRow.deleted_at
                    ? 'trashed'
                    : 'active',
              });

              if (forceOverwrite) {
                const { data: upsertedRows, error } = await upsertEpisodesInParentOrder(
                  dirtyEntries.map(entry => entry.row)
                );
                if (error) throw error;
                const returnedMap: { [id: string]: string } = {};
                (upsertedRows || []).forEach((r: { id: string; updated_at: string }) => {
                  returnedMap[r.id] = r.updated_at;
                });
                dirtyEntries.forEach(entry => {
                  commitSyncedEntry(entry, returnedMap[entry.row.id] || entry.row.updated_at);
                });
              } else {
                // QA-06 1단계: 기존 서버 회차의 최신 updated_at 사전 검증
                const existingEntries = dirtyEntries.filter(e => Boolean(e.knownUpdatedAt));
                const newEntries = dirtyEntries.filter(e => !e.knownUpdatedAt);
                const existingToUpdate: typeof dirtyEntries = [];

                if (existingEntries.length > 0) {
                  const { data: serverRows, error: checkErr } = await supabase
                    .from('episodes')
                    .select(
                      'id, title, content, char_count, is_folder, parent_id, order_index, story_year, story_time_label, ai_analyzed_hash, updated_at, deleted_at'
                    )
                    .eq('project_id', projectId)
                    .in(
                      'id',
                      existingEntries.map(e => e.row.id)
                    );
                  if (checkErr) throw checkErr;

                  const serverById: { [id: string]: ServerCheckRow } = {};
                  ((serverRows || []) as ServerCheckRow[]).forEach(r => {
                    serverById[r.id] = r;
                  });

                  const conflicts: SaveConflictEpisodeItem[] = [];
                  existingEntries.forEach(entry => {
                    const serverRow = serverById[entry.row.id];
                    if (!serverRow || serverRow.deleted_at) {
                      conflicts.push(toConflictItem(entry, serverRow));
                      return;
                    }
                    if (isDifferentTimestamp(serverRow.updated_at, entry.knownUpdatedAt)) {
                      const serverFp = buildServerRowFingerprint(serverRow, entry.orderIdx);
                      if (serverFp !== entry.fingerprint) {
                        conflicts.push(toConflictItem(entry, serverRow));
                        return;
                      }
                      // 서버 내용과 내 내용이 이미 100% 동일하면 오탐 충돌 없이 서버 버전만 동기화
                      commitSyncedEntry(entry, serverRow.updated_at);
                      return;
                    }
                    existingToUpdate.push({
                      ...entry,
                      knownUpdatedAt: serverRow.updated_at,
                      row: {
                        ...entry.row,
                        updated_at: computeNextUpdatedAtIso(
                          entry.ep.updatedAt,
                          serverRow.updated_at
                        ),
                      },
                    });
                  });

                  if (conflicts.length > 0) {
                    if (persistedEntries.length > 0 && isCurrentGeneration()) {
                      writeSyncedEpisodeVersions(projectId, syncedEpisodeUpdatedAtRef.current);
                    }
                    triggerConflictModal(conflicts);
                    return false;
                  }
                }

                // QA-06 2단계: 신규 회차 Upsert + 기존 회차 조건부 Update(CAS)로 TOCTOU 경합 차단
                if (newEntries.length > 0) {
                  const { data: insertedRows, error: insertErr } = await upsertEpisodesInParentOrder(
                    newEntries.map(entry => entry.row)
                  );
                  if (insertErr) throw insertErr;
                  const insertedMap: { [id: string]: string } = {};
                  (insertedRows || []).forEach((r: { id: string; updated_at: string }) => {
                    insertedMap[r.id] = r.updated_at;
                  });
                  newEntries.forEach(entry => {
                    commitSyncedEntry(entry, insertedMap[entry.row.id] || entry.row.updated_at);
                  });
                }

                const casMissedEntries: typeof existingToUpdate = [];
                for (const entry of existingToUpdate) {
                  const { data: updatedRows, error: updateErr } = await supabase
                    .from('episodes')
                    .update(entry.row)
                    .eq('project_id', projectId)
                    .eq('id', entry.row.id)
                    .eq('updated_at', entry.knownUpdatedAt!)
                    .is('deleted_at', null)
                    .select('id, updated_at');
                  if (updateErr) {
                    if (persistedEntries.length > 0 && isCurrentGeneration()) {
                      writeSyncedEpisodeVersions(projectId, syncedEpisodeUpdatedAtRef.current);
                    }
                    throw updateErr;
                  }

                  if (!updatedRows || updatedRows.length === 0) {
                    casMissedEntries.push(entry);
                  } else {
                    const confirmedRow = updatedRows[0] as { id: string; updated_at: string };
                    commitSyncedEntry(entry, confirmedRow.updated_at || entry.row.updated_at);
                  }
                }

                if (casMissedEntries.length > 0) {
                  if (persistedEntries.length > 0 && isCurrentGeneration()) {
                    writeSyncedEpisodeVersions(projectId, syncedEpisodeUpdatedAtRef.current);
                  }
                  const { data: latestRows } = await supabase
                    .from('episodes')
                    .select(
                      'id, title, content, char_count, is_folder, parent_id, order_index, story_year, story_time_label, ai_analyzed_hash, updated_at, deleted_at'
                    )
                    .eq('project_id', projectId)
                    .in(
                      'id',
                      casMissedEntries.map(e => e.row.id)
                    );
                  const latestById: { [id: string]: ServerCheckRow } = {};
                  ((latestRows || []) as ServerCheckRow[]).forEach(r => {
                    latestById[r.id] = r;
                  });
                  triggerConflictModal(
                    casMissedEntries.map(entry => toConflictItem(entry, latestById[entry.row.id]))
                  );
                  return false;
                }
              }

              writeLocalOrWarn(getEpisodesDbSyncedKey(projectId), '1');

              // 서버 동기화 최종 성공 시, 응답 대기 중 추가 편집이 없는 회차만 정밀하게 로컬 dirty 플래그 해제
              const latestEpisodes = episodesRef.current;
              const latestIndexById: { [id: string]: number } = {};
              latestEpisodes.forEach((ep, i) => {
                latestIndexById[ep.id] = i;
              });
              const cleanableDirtyIds: string[] = [];
              persistedEntries.forEach(entry => {
                const latestIdx = latestIndexById[entry.row.id];
                if (latestIdx === undefined) {
                  cleanableDirtyIds.push(entry.row.id);
                } else {
                  const latestFp = buildEpisodeFingerprint(latestEpisodes[latestIdx], latestIdx);
                  if (latestFp === entry.fingerprint) {
                    cleanableDirtyIds.push(entry.row.id);
                  }
                }
              });
              clearDirtyEpisodesMeta(projectId, cleanableDirtyIds);
              // 400ms 지연 로컬 저장 타이머가 이미 DB 반영이 끝난 회차의 dirty 메타를 재기록하는 미세 레이스 차단
              const pendingLocalAfterSave = pendingLocalEpisodesPayloadRef.current;
              if (
                pendingLocalAfterSave &&
                pendingLocalAfterSave.projectId === projectId &&
                pendingLocalAfterSave.dirtyEntries
              ) {
                cleanableDirtyIds.forEach(id => {
                  delete pendingLocalAfterSave.dirtyEntries![id];
                });
                if (Object.keys(pendingLocalAfterSave.dirtyEntries).length === 0) {
                  pendingLocalAfterSave.dirtyEntries = undefined;
                }
              }

              if (isCurrentGeneration()) {
                writeSyncedEpisodeVersions(projectId, syncedEpisodeUpdatedAtRef.current);
                notifyOtherTabsSaved(projectId);
              }
            }

            // 휴지통 이동 등으로 로컬 활성 목록에서 빠진 ID는 추적 맵에서 정리 (동일 프로젝트·최신 세대 시에만)
            if (
              selectedProjectRef.current?.id === projectId &&
              episodesLoadGenRef.current === loadGen &&
              episodesSaveSeqRef.current === reqSeq
            ) {
              let removedAny = false;
              Object.keys(syncedEpisodeFingerprintsRef.current).forEach(knownId => {
                if (!currentIdSet.has(knownId)) {
                  delete syncedEpisodeFingerprintsRef.current[knownId];
                  delete syncedEpisodeUpdatedAtRef.current[knownId];
                  removedAny = true;
                }
              });
              if (removedAny) {
                writeSyncedEpisodeVersions(projectId, syncedEpisodeUpdatedAtRef.current);
              }
            }
          } else {
            // 초기 로드 실패 폴백 상태에서 빈 배열로 DB를 오삭제하는 사고 원천 차단
            if (loadedEpisodesProjectIdRef.current !== projectId) return false;
            // 다중 탭 보호: 이 탭이 알고 있던 활성 회차 ID만 정리하여 타 탭 신규 회차 오삭제 방지
            const knownIds = Object.keys(syncedEpisodeFingerprintsRef.current);
            if (knownIds.length > 0) {
              const { error } = await supabase
                .from('episodes')
                .delete()
                .eq('project_id', projectId)
                .in('id', knownIds)
                .is('deleted_at', null);
              if (error) throw error;
              writeLocalOrWarn(getEpisodesDbSyncedKey(projectId), '1');
              clearDirtyEpisodesMeta(projectId, knownIds);
              const pendingLocalAfterClear = pendingLocalEpisodesPayloadRef.current;
              if (
                pendingLocalAfterClear &&
                pendingLocalAfterClear.projectId === projectId &&
                pendingLocalAfterClear.dirtyEntries
              ) {
                knownIds.forEach(id => {
                  delete pendingLocalAfterClear.dirtyEntries![id];
                });
                if (Object.keys(pendingLocalAfterClear.dirtyEntries).length === 0) {
                  pendingLocalAfterClear.dirtyEntries = undefined;
                }
              }
              if (
                selectedProjectRef.current?.id === projectId &&
                episodesLoadGenRef.current === loadGen &&
                episodesSaveSeqRef.current === reqSeq
              ) {
                syncedEpisodeFingerprintsRef.current = {};
                syncedEpisodeUpdatedAtRef.current = {};
                writeSyncedEpisodeVersions(projectId, {});
                notifyOtherTabsSaved(projectId);
              }
            }
          }
          return true;
        } catch (err) {
          console.error('Supabase sync save error:', err);
          if (
            selectedProjectRef.current?.id === projectId &&
            episodesLoadGenRef.current === loadGen &&
            episodesSaveSeqRef.current === reqSeq
          ) {
            setEditorSaveStatus('error');
            setEditorSaveError(classifySupabaseSaveError(err));
          }
          return false;
        }
      };

      const chained = episodesPersistChainRef.current.then(execute, execute);
      episodesPersistChainRef.current = chained.catch(() => {});
      return chained;
    },
    [notifyOtherTabsSaved, selectedProjectRef, userIdRef]
  );

  const flushPendingLocalEpisodesSave = useCallback(() => {
    if (episodesLocalSaveTimerRef.current) {
      clearTimeout(episodesLocalSaveTimerRef.current);
      episodesLocalSaveTimerRef.current = null;
    }
    const pending = pendingLocalEpisodesPayloadRef.current;
    if (!pending) return;
    pendingLocalEpisodesPayloadRef.current = null;
    writeLocalOrWarn(`novelflow_episodes_${pending.projectId}`, JSON.stringify(pending.episodes));
    if (pending.dirtyEntries && Object.keys(pending.dirtyEntries).length > 0) {
      markDirtyEpisodesMeta(pending.projectId, pending.dirtyEntries);
    }
  }, []);

  // DEF-P1-01: 0~200ms 디바운스 구간 beforeunload/visibilitychange 시 에디터에서 동기 수집한 델타를 즉시 로컬/ref에 병합 기록
  const flushEditorDeltasSync = useCallback((deltas: EditorFlushDelta[]): boolean => {
    if (deltas.length === 0) return false;
    const projectId = selectedProjectRef.current?.id;
    if (!projectId) return false;

    const isLoaded = loadedEpisodesProjectIdRef.current === projectId;
    const isOfflineFallback =
      loadFailedEpisodesProjectIdRef.current === projectId && episodesRef.current.length > 0;
    if (!isLoaded && !isOfflineFallback) return false;

    const deltaById: { [episodeId: string]: EditorFlushDelta } = {};
    deltas.forEach(d => {
      deltaById[d.episodeId] = d;
    });

    const pending = pendingLocalEpisodesPayloadRef.current;
    const baseEpisodes =
      pending && pending.projectId === projectId ? pending.episodes : episodesRef.current;
    if (baseEpisodes.length === 0) return false;

    let applied = false;
    const dirtyEntries: DirtyEpisodesMetaMap =
      pending && pending.projectId === projectId && pending.dirtyEntries
        ? { ...pending.dirtyEntries }
        : {};

    const nextEpisodes = baseEpisodes.map(ep => {
      const delta = deltaById[ep.id];
      if (!delta) return ep;
      applied = true;
      dirtyEntries[ep.id] = { updatedAt: delta.updatedAt, title: ep.title };
      return {
        ...ep,
        content: delta.content,
        charCount: delta.charCount,
        updatedAt: delta.updatedAt,
      };
    });

    if (!applied) return false;

    if (episodesLocalSaveTimerRef.current) {
      clearTimeout(episodesLocalSaveTimerRef.current);
      episodesLocalSaveTimerRef.current = null;
    }
    pendingLocalEpisodesPayloadRef.current = null;
    episodesRef.current = nextEpisodes;

    writeLocalOrWarn(`novelflow_episodes_${projectId}`, JSON.stringify(nextEpisodes));
    if (Object.keys(dirtyEntries).length > 0) {
      markDirtyEpisodesMeta(projectId, dirtyEntries);
    }

    pendingEpisodesSaveRef.current = true;
    if (isOfflineFallback) {
      offlineDirtyEpisodesRef.current = true;
    }
    return true;
  }, [selectedProjectRef]);

  const scheduleLocalEpisodesSave = useCallback(
    (projectId: string, nextEpisodes: Episode[], dirtyEntries?: DirtyEpisodesMetaMap) => {
      const prevPending = pendingLocalEpisodesPayloadRef.current;
      const mergedDirty: DirtyEpisodesMetaMap | undefined =
        dirtyEntries || (prevPending?.projectId === projectId ? prevPending.dirtyEntries : undefined)
          ? {
              ...(prevPending?.projectId === projectId ? prevPending.dirtyEntries : undefined),
              ...dirtyEntries,
            }
          : undefined;
      pendingLocalEpisodesPayloadRef.current = {
        projectId,
        episodes: nextEpisodes,
        dirtyEntries: mergedDirty,
      };
      if (episodesLocalSaveTimerRef.current) {
        clearTimeout(episodesLocalSaveTimerRef.current);
      }
      episodesLocalSaveTimerRef.current = setTimeout(() => {
        episodesLocalSaveTimerRef.current = null;
        const pending = pendingLocalEpisodesPayloadRef.current;
        if (!pending || pending.projectId !== projectId) return;
        pendingLocalEpisodesPayloadRef.current = null;
        writeLocalOrWarn(`novelflow_episodes_${pending.projectId}`, JSON.stringify(pending.episodes));
        if (pending.dirtyEntries && Object.keys(pending.dirtyEntries).length > 0) {
          markDirtyEpisodesMeta(pending.projectId, pending.dirtyEntries);
        }
      }, 400);
    },
    []
  );

  const clearPendingLocalEpisodesForProject = useCallback((projectId: string) => {
    if (pendingLocalEpisodesPayloadRef.current?.projectId === projectId) {
      pendingLocalEpisodesPayloadRef.current = null;
      if (episodesLocalSaveTimerRef.current) {
        clearTimeout(episodesLocalSaveTimerRef.current);
        episodesLocalSaveTimerRef.current = null;
      }
    }
  }, []);

  // 대기 중인 에피소드 디바운스 저장을 즉시 서버로 플러시 (동시 편집 재플러시 및 오프라인 폴백 보호 포함)
  const flushPendingEpisodes = useCallback(
    async (options?: { reloadAfterOfflineFlush?: boolean }): Promise<boolean> => {
      const reloadAfterOfflineFlush = options?.reloadAfterOfflineFlush ?? false;

      flushPendingLocalEpisodesSave();

      if (episodesDebounceTimerRef.current) {
        clearTimeout(episodesDebounceTimerRef.current);
        episodesDebounceTimerRef.current = null;
      }

      const projectId = selectedProjectRef.current?.id;
      if (!projectId || !pendingEpisodesSaveRef.current) {
        return true;
      }
      if (!userIdRef.current) {
        return false;
      }
      if (
        episodeSaveConflictRef.current?.projectId === projectId ||
        episodeRecoveryConflictRef.current?.projectId === projectId
      ) {
        return false;
      }

      const canFlushLoaded = loadedEpisodesProjectIdRef.current === projectId;
      const canFlushOfflineDirty =
        loadFailedEpisodesProjectIdRef.current === projectId &&
        offlineDirtyEpisodesRef.current &&
        episodesRef.current.length > 0;

      if (!canFlushLoaded && !canFlushOfflineDirty) {
        return false;
      }

      const wasOfflineFallback = !canFlushLoaded && canFlushOfflineDirty;
      setEditorSaveStatus('saving');
      setEditorSaveError(null);

      // 플러시 진행 중 새 입력이 들어온 경우 최신 스냅샷까지 이어서 저장 (최대 3회)
      let ok = false;
      let flushedSnapshot: Episode[] = episodesRef.current;
      for (let attempt = 0; attempt < 3; attempt++) {
        flushedSnapshot = episodesRef.current;
        if (wasOfflineFallback && flushedSnapshot.length === 0) {
          return false;
        }
        // 오프라인 폴백 복구 시 미수정 구버전 회차가 서버 최신본을 덮어쓰지 않도록 오프라인 베이스라인과 비교해 실제 수정된 회차만 정밀 업서트
        ok = await persistEpisodesToDb(
          projectId,
          flushedSnapshot,
          wasOfflineFallback
            ? {
                baselineFingerprints: offlineBaselineFingerprintsRef.current,
                baselineUpdatedAt: offlineBaselineUpdatedAtRef.current,
              }
            : undefined
        );
        if (!ok || selectedProjectRef.current?.id !== projectId) {
          return false;
        }
        if (episodesRef.current === flushedSnapshot) {
          break;
        }
      }

      if (selectedProjectRef.current?.id !== projectId) {
        return ok;
      }

      // 3회 시도 후에도 추가 편집이 남아 있으면 완료로 오표시하지 않고 대기 유지
      if (episodesRef.current !== flushedSnapshot) {
        return false;
      }

      pendingEpisodesSaveRef.current = false;

      if (wasOfflineFallback) {
        offlineDirtyEpisodesRef.current = false;
        if (reloadAfterOfflineFlush) {
          setEpisodesReloadTick(t => t + 1);
        } else {
          setEditorSaveStatus('saved');
          setEditorSaveError(null);
        }
      } else {
        setEditorSaveStatus('saved');
        setEditorSaveError(null);
      }

      return true;
    },
    [persistEpisodesToDb, flushPendingLocalEpisodesSave, selectedProjectRef, userIdRef]
  );

  // 스냅샷 INSERT 전 부모 회차 DB 존재 보장 (FK 23503 방지)
  const handleEnsureEpisodesPersisted = useCallback(
    async (episodeIds?: string[]): Promise<boolean> => {
      const projectId = selectedProjectRef.current?.id;
      if (!projectId || !userIdRef.current) return false;
      if (pendingEpisodesSaveRef.current) {
        const flushed = await flushPendingEpisodes();
        if (!flushed || selectedProjectRef.current?.id !== projectId) return false;
      } else if (loadedEpisodesProjectIdRef.current !== projectId) {
        return false;
      }

      if (!episodeIds || episodeIds.length === 0) return true;
      if (loadedEpisodesProjectIdRef.current !== projectId) return true;

      const unsyncedIds = episodeIds.filter(id => !(id in syncedEpisodeFingerprintsRef.current));
      if (unsyncedIds.length === 0) return true;

      const hasMissingLocally = unsyncedIds.some(
        id => !episodesRef.current.some(ep => ep.id === id)
      );
      if (hasMissingLocally) return false;

      const ok = await persistEpisodesToDb(projectId, episodesRef.current);
      if (!ok || selectedProjectRef.current?.id !== projectId) return false;
      return unsyncedIds.every(id => id in syncedEpisodeFingerprintsRef.current);
    },
    [flushPendingEpisodes, persistEpisodesToDb, selectedProjectRef, userIdRef]
  );

  // 휴지통 Soft-Delete 완료 직후 중앙 추적 맵·대기 로컬/DB 버퍼·로컬 dirty 메타·전 패널 선택 동기화
  const handleEpisodesSoftDeleted = useCallback(
    (deletedIds: string[]) => {
      const deletedSet = new Set(deletedIds);
      deletedIds.forEach(id => {
        delete syncedEpisodeFingerprintsRef.current[id];
        delete syncedEpisodeUpdatedAtRef.current[id];
      });
      const remainingEpisodes = episodesRef.current.filter(ep => !deletedSet.has(ep.id));
      onReconcileLayoutRef.current(remainingEpisodes);
      const projectId = selectedProjectRef.current?.id;
      if (projectId) {
        writeSyncedEpisodeVersions(projectId, syncedEpisodeUpdatedAtRef.current);
        clearDirtyEpisodesMeta(projectId, deletedIds);
        const pendingLocal = pendingLocalEpisodesPayloadRef.current;
        if (pendingLocal && pendingLocal.projectId === projectId) {
          if (pendingLocal.dirtyEntries) {
            const remainingDirty: DirtyEpisodesMetaMap = {};
            Object.entries(pendingLocal.dirtyEntries).forEach(([id, entry]) => {
              if (!deletedSet.has(id)) {
                remainingDirty[id] = entry;
              }
            });
            pendingLocal.dirtyEntries =
              Object.keys(remainingDirty).length > 0 ? remainingDirty : undefined;
          }
          pendingLocal.episodes = pendingLocal.episodes.filter(ep => !deletedSet.has(ep.id));
        }
        const hasOtherDirty = episodesRef.current.some((ep, idx) => {
          if (deletedSet.has(ep.id)) return false;
          return syncedEpisodeFingerprintsRef.current[ep.id] !== buildEpisodeFingerprint(ep, idx);
        });
        if (!hasOtherDirty && episodesDebounceTimerRef.current) {
          clearTimeout(episodesDebounceTimerRef.current);
          episodesDebounceTimerRef.current = null;
          pendingEpisodesSaveRef.current = false;
          setEditorSaveStatus('saved');
          setEditorSaveError(null);
        }
      }
    },
    [selectedProjectRef]
  );

  // 휴지통 복구 완료 직후 중앙 추적 맵·버전 추적맵 동기화
  const handleEpisodesRestored = useCallback(
    (restoredEpisodes: Episode[]) => {
      const baseLen = episodesRef.current.length;
      restoredEpisodes.forEach((ep, i) => {
        syncedEpisodeFingerprintsRef.current[ep.id] = buildEpisodeFingerprint(ep, baseLen + i);
        if (ep.updatedAt) {
          syncedEpisodeUpdatedAtRef.current[ep.id] = ep.updatedAt;
        }
      });
      const projectId = selectedProjectRef.current?.id;
      if (projectId) {
        writeSyncedEpisodeVersions(projectId, syncedEpisodeUpdatedAtRef.current);
      }
    },
    [selectedProjectRef]
  );

  // 툴바 재시도 버튼 및 'online' 복구 이벤트 공용 핸들러
  const handleRetryEpisodeSave = useCallback(async () => {
    const projectId = selectedProjectRef.current?.id;
    if (!projectId || !userIdRef.current) return;
    if (
      episodeSaveConflictRef.current?.projectId === projectId ||
      episodeRecoveryConflictRef.current?.projectId === projectId
    ) {
      return;
    }

    if (loadFailedEpisodesProjectIdRef.current === projectId) {
      if (offlineDirtyEpisodesRef.current && episodesRef.current.length > 0) {
        pendingEpisodesSaveRef.current = true;
        await flushPendingEpisodes({ reloadAfterOfflineFlush: true });
      } else {
        setEditorSaveStatus('saving');
        setEditorSaveError(null);
        setEpisodesReloadTick(t => t + 1);
      }
      return;
    }

    pendingEpisodesSaveRef.current = true;
    await flushPendingEpisodes();
  }, [flushPendingEpisodes, selectedProjectRef, userIdRef]);

  const retryEpisodesIfLoadFailedOrError = useCallback(
    (projectId: string) => {
      if (
        loadFailedEpisodesProjectIdRef.current === projectId ||
        editorSaveStatusRef.current === 'error'
      ) {
        void handleRetryEpisodeSave();
      }
    },
    [handleRetryEpisodeSave]
  );

  // QA-08: 집필실 Ctrl+S / Cmd+S 즉시 저장 요청 수신 및 동기 DB 플러시
  useEffect(() => {
    type ManualSaveResult = 'saved' | 'local-only' | 'error';
    const handleSaveNowEvent = (e: Event) => {
      const customEvent = e as CustomEvent<{ promise?: Promise<ManualSaveResult> }>;
      const savePromise = (async (): Promise<ManualSaveResult> => {
        await new Promise(resolve => setTimeout(resolve, 0));
        flushPendingLocalEpisodesSave();

        const projectId = selectedProjectRef.current?.id;
        if (!projectId) return 'saved';

        if (
          episodeSaveConflictRef.current?.projectId === projectId ||
          episodeRecoveryConflictRef.current?.projectId === projectId
        ) {
          return 'error';
        }

        if (!userIdRef.current) {
          return editorSaveStatusRef.current === 'error' ? 'error' : 'local-only';
        }

        const canSyncProject =
          loadedEpisodesProjectIdRef.current === projectId ||
          (loadFailedEpisodesProjectIdRef.current === projectId &&
            offlineDirtyEpisodesRef.current &&
            episodesRef.current.length > 0);

        if (canSyncProject) {
          const hasDirty =
            loadedEpisodesProjectIdRef.current === projectId
              ? episodesRef.current.some(
                  (ep, idx) =>
                    syncedEpisodeFingerprintsRef.current[ep.id] !==
                    buildEpisodeFingerprint(ep, idx)
                )
              : offlineDirtyEpisodesRef.current;

          if (hasDirty || editorSaveStatusRef.current === 'error') {
            pendingEpisodesSaveRef.current = true;
          }
        }

        if (!pendingEpisodesSaveRef.current) {
          return editorSaveStatusRef.current === 'error' ? 'error' : 'saved';
        }

        const ok = await flushPendingEpisodes({
          reloadAfterOfflineFlush: loadFailedEpisodesProjectIdRef.current === projectId,
        });
        return ok ? 'saved' : 'error';
      })();

      if (customEvent.detail) {
        customEvent.detail.promise = savePromise;
      }
    };

    window.addEventListener('novelflow:save-episodes-now', handleSaveNowEvent);
    return () => {
      window.removeEventListener('novelflow:save-episodes-now', handleSaveNowEvent);
    };
  }, [flushPendingEpisodes, flushPendingLocalEpisodesSave, selectedProjectRef, userIdRef]);

  // 로드 완료된 에피소드 배열을 상태·추적맵·로컬스토리지에 일관 적용하는 공용 헬퍼
  const applyLoadedEpisodes = useCallback(
    (projectId: string, nextEpisodes: Episode[], loadedUserId: string | null) => {
      const epKey = `novelflow_episodes_${projectId}`;
      hydratedEpisodesRef.current = nextEpisodes;
      loadedEpisodesProjectIdRef.current = projectId;
      lastLoadedEpisodesUserIdRef.current = loadedUserId;
      loadFailedEpisodesProjectIdRef.current = null;
      offlineDirtyEpisodesRef.current = false;
      offlineBaselineFingerprintsRef.current = {};
      offlineBaselineUpdatedAtRef.current = {};
      const nextFingerprints: { [id: string]: string } = {};
      const nextUpdatedAt: { [id: string]: string } = {};
      nextEpisodes.forEach((ep, idx) => {
        nextFingerprints[ep.id] = buildEpisodeFingerprint(ep, idx);
        if (ep.updatedAt) {
          nextUpdatedAt[ep.id] = ep.updatedAt;
        }
      });
      syncedEpisodeFingerprintsRef.current = nextFingerprints;
      syncedEpisodeUpdatedAtRef.current = nextUpdatedAt;
      writeSyncedEpisodeVersions(projectId, nextUpdatedAt);
      pendingEpisodesSaveRef.current = false;
      setEpisodeSaveConflict(null);
      setSaveConflictError(null);
      setEditorSaveStatus('saved');
      setEditorSaveError(null);
      setEpisodes(nextEpisodes);
      onReconcileLayoutRef.current(nextEpisodes);
      clearPendingLocalEpisodesForProject(projectId);
      writeLocalOrWarn(epKey, JSON.stringify(nextEpisodes));
    },
    [clearPendingLocalEpisodesForProject]
  );

  // QA-06: 멀티 기기 충돌 모달 — 서버본(편집됨)·로컬본·병합본 저장 및 미선택 원본 스냅샷 자동 백업
  const handleOverwriteServerConflict = useCallback(
    async (
      mergedPlainById?: { [episodeId: string]: string },
      options?: { chosenSide?: ConflictResolutionSide }
    ) => {
      if (!episodeSaveConflict || isResolvingSaveConflict) return;
      const { projectId, conflicts } = episodeSaveConflict;
      if (selectedProjectRef.current?.id !== projectId) {
        setEpisodeSaveConflict(null);
        return;
      }

      setIsResolvingSaveConflict(true);
      setSaveConflictError(null);
      try {
        const wasOfflineFallback =
          loadedEpisodesProjectIdRef.current !== projectId &&
          loadFailedEpisodesProjectIdRef.current === projectId;

        const nowIso = new Date().toISOString();
        const hasMerged = Boolean(mergedPlainById && Object.keys(mergedPlainById).length > 0);
        const chosenSide: ConflictResolutionSide =
          options?.chosenSide ?? (hasMerged ? 'merged' : 'local');

        const targetEpisodes = hasMerged
          ? episodesRef.current.map(ep => {
              if (!mergedPlainById || !(ep.id in mergedPlainById)) return ep;
              const plain = mergedPlainById[ep.id];
              return {
                ...ep,
                content: plainTextToEpisodeHtml(plain),
                charCount: countPlainTextWithSpaces(plain),
                updatedAt: nowIso,
              };
            })
          : episodesRef.current;

        const ok = await persistEpisodesToDb(
          projectId,
          targetEpisodes,
          wasOfflineFallback
            ? {
                baselineFingerprints: offlineBaselineFingerprintsRef.current,
                baselineUpdatedAt: offlineBaselineUpdatedAtRef.current,
                forceOverwrite: true,
              }
            : { forceOverwrite: true }
        );
        if (!ok || selectedProjectRef.current?.id !== projectId) {
          setSaveConflictError(
            '원고를 서버에 반영하지 못했습니다. 네트워크 상태를 확인한 뒤 다시 시도해 주세요.'
          );
          return;
        }

        // 선택하지 않은 원본 버전을 스냅샷에 자동 백업 (DB 저장 완료 후 FK 안전 시점)
        const backupCandidates: BackupSnapshotCandidate[] = [];
        for (const item of conflicts) {
          if (item.isFolder) continue;
          const finalPlain =
            mergedPlainById && item.id in mergedPlainById
              ? mergedPlainById[item.id]
              : htmlToPlainTextForMerge(item.localContent);
          const localPlain = htmlToPlainTextForMerge(item.localContent);
          const serverPlain =
            item.serverDeletedState !== 'deleted' && item.serverContent
              ? htmlToPlainTextForMerge(item.serverContent)
              : '';

          if ((chosenSide === 'local' || chosenSide === 'merged') && serverPlain && serverPlain !== finalPlain) {
            backupCandidates.push({
              episodeId: item.id,
              origin: 'server',
              content: item.serverContent!,
              memo:
                chosenSide === 'merged'
                  ? '병합본 저장 시 자동 백업된 충돌 전 서버 원본'
                  : '로컬본 저장 시 선택하지 않은 서버 원본 자동 백업',
              canInsertToDb: true,
            });
          }
          if ((chosenSide === 'server' || chosenSide === 'merged') && localPlain && localPlain !== finalPlain) {
            backupCandidates.push({
              episodeId: item.id,
              origin: 'local',
              content: item.localContent,
              memo:
                chosenSide === 'merged'
                  ? '병합본 저장 시 자동 백업된 충돌 전 로컬 원본'
                  : '서버본 저장 시 선택하지 않은 로컬 원본 자동 백업',
              canInsertToDb: true,
            });
          }
        }
        await saveConflictBackupSnapshots(projectId, userIdRef.current, backupCandidates);

        if (hasMerged) {
          const syncedTargetEpisodes = targetEpisodes.map(ep =>
            syncedEpisodeUpdatedAtRef.current[ep.id]
              ? { ...ep, updatedAt: syncedEpisodeUpdatedAtRef.current[ep.id] }
              : ep
          );
          hydratedEpisodesRef.current = syncedTargetEpisodes;
          episodesRef.current = syncedTargetEpisodes;
          setEpisodes(syncedTargetEpisodes);
          writeLocalOrWarn(`novelflow_episodes_${projectId}`, JSON.stringify(syncedTargetEpisodes));
        }
        pendingEpisodesSaveRef.current = false;
        setEpisodeSaveConflict(null);
        setSaveConflictError(null);
        if (wasOfflineFallback) {
          offlineDirtyEpisodesRef.current = false;
          setEpisodesReloadTick(t => t + 1);
        } else {
          setEditorSaveStatus('saved');
          setEditorSaveError(null);
        }
      } finally {
        setIsResolvingSaveConflict(false);
      }
    },
    [episodeSaveConflict, isResolvingSaveConflict, persistEpisodesToDb, selectedProjectRef, userIdRef]
  );

  // QA-06: 멀티 기기 충돌 모달 — 서버 원본 불러오기 (+ 미선택 로컬 원본 스냅샷 자동 백업)
  const handleLoadServerLatestConflict = useCallback(async () => {
    if (!episodeSaveConflict || isResolvingSaveConflict) return;
    const { projectId, conflicts } = episodeSaveConflict;
    if (selectedProjectRef.current?.id !== projectId) {
      setEpisodeSaveConflict(null);
      return;
    }

    setIsResolvingSaveConflict(true);
    try {
      const backupCandidates: BackupSnapshotCandidate[] = [];
      for (const item of conflicts) {
        if (item.isFolder) continue;
        const localPlain = htmlToPlainTextForMerge(item.localContent);
        const serverPlain =
          item.serverDeletedState !== 'deleted' && item.serverContent
            ? htmlToPlainTextForMerge(item.serverContent)
            : '';
        if (localPlain && localPlain !== serverPlain) {
          backupCandidates.push({
            episodeId: item.id,
            origin: 'local',
            content: item.localContent,
            memo: '서버본 저장 시 선택하지 않은 로컬 원본 자동 백업',
            canInsertToDb: item.serverDeletedState !== 'deleted',
          });
        }
      }
      await saveConflictBackupSnapshots(projectId, userIdRef.current, backupCandidates);

      clearDirtyEpisodesMeta(projectId);
      clearPendingLocalEpisodesForProject(projectId);
      pendingEpisodesSaveRef.current = false;
      setEpisodeSaveConflict(null);
      setSaveConflictError(null);
      setEditorSaveStatus('saving');
      setEditorSaveError(null);
      setEpisodesReloadTick(t => t + 1);
    } finally {
      setIsResolvingSaveConflict(false);
    }
  }, [
    episodeSaveConflict,
    isResolvingSaveConflict,
    clearPendingLocalEpisodesForProject,
    selectedProjectRef,
    userIdRef,
  ]);

  // QA-01: 로컬 복구 모달 — 서버본(편집됨)·로컬본·병합본 저장 및 미선택 원본 스냅샷 자동 백업
  const handleRecoverLocalEpisodes = useCallback(
    async (
      mergedPlainById?: { [episodeId: string]: string },
      options?: { chosenSide?: ConflictResolutionSide }
    ) => {
      if (!episodeRecoveryConflict || isResolvingRecovery) return;
      const { projectId, dbEpisodes, localEpisodes, dirtyMeta, conflicts } = episodeRecoveryConflict;
      if (selectedProjectRef.current?.id !== projectId) {
        setEpisodeRecoveryConflict(null);
        return;
      }

      setIsResolvingRecovery(true);
      setRecoveryError(null);
      try {
        const dirtyIdSet = new Set(Object.keys(dirtyMeta));
        const localEpMap: { [id: string]: Episode } = {};
        localEpisodes.forEach(ep => {
          localEpMap[ep.id] = ep;
        });

        const nowIso = new Date().toISOString();
        const hasMerged = Boolean(mergedPlainById && Object.keys(mergedPlainById).length > 0);
        const chosenSide: ConflictResolutionSide =
          options?.chosenSide ?? (hasMerged ? 'merged' : 'local');

        const applyMergedDraft = (ep: Episode): Episode => {
          if (!mergedPlainById || !(ep.id in mergedPlainById)) return ep;
          const plain = mergedPlainById[ep.id];
          return {
            ...ep,
            content: plainTextToEpisodeHtml(plain),
            charCount: countPlainTextWithSpaces(plain),
            updatedAt: nowIso,
          };
        };

        const mergedEpisodes: Episode[] = dbEpisodes.map(dbEp => {
          const base =
            chosenSide === 'server'
              ? dbEp
              : dirtyIdSet.has(dbEp.id) && localEpMap[dbEp.id]
                ? localEpMap[dbEp.id]
                : dbEp;
          return applyMergedDraft(base);
        });
        const dbIdSet = new Set(dbEpisodes.map(ep => ep.id));
        localEpisodes.forEach(localEp => {
          if (dirtyIdSet.has(localEp.id) && !dbIdSet.has(localEp.id)) {
            if (chosenSide === 'server') {
              // 서버에 없던 회차라도 사용자가 좌측 서버 창에서 내용을 입력했다면 포함
              if (mergedPlainById && localEp.id in mergedPlainById && mergedPlainById[localEp.id].trim()) {
                mergedEpisodes.push(applyMergedDraft(localEp));
              }
            } else {
              mergedEpisodes.push(applyMergedDraft(localEp));
            }
          }
        });

        const dbFingerprints: { [id: string]: string } = {};
        dbEpisodes.forEach((ep, idx) => {
          dbFingerprints[ep.id] = buildEpisodeFingerprint(ep, idx);
        });
        syncedEpisodeFingerprintsRef.current = dbFingerprints;
        loadedEpisodesProjectIdRef.current = projectId;
        lastLoadedEpisodesUserIdRef.current = userIdRef.current;

        const ok = await persistEpisodesToDb(projectId, mergedEpisodes, {
          forceOverwrite: true,
        });
        if (!ok || selectedProjectRef.current?.id !== projectId) {
          loadedEpisodesProjectIdRef.current = null;
          setRecoveryError(
            '원고를 서버에 반영하지 못했습니다. 네트워크 상태를 확인한 뒤 다시 시도해 주세요.'
          );
          return;
        }

        // 선택하지 않은 원본을 스냅샷에 자동 백업 (DB 저장 완료 후 FK 안전 시점)
        const persistedIdSet = new Set(mergedEpisodes.map(ep => ep.id));
        const backupCandidates: BackupSnapshotCandidate[] = [];
        for (const item of conflicts) {
          if (item.isFolder) continue;
          const finalEp = mergedEpisodes.find(ep => ep.id === item.id);
          const finalPlain = finalEp ? htmlToPlainTextForMerge(finalEp.content) : '';
          const localPlain = htmlToPlainTextForMerge(item.localContent ?? '');
          const serverPlain = item.serverContent ? htmlToPlainTextForMerge(item.serverContent) : '';
          const canInsertToDb = persistedIdSet.has(item.id);

          if ((chosenSide === 'local' || chosenSide === 'merged') && serverPlain && serverPlain !== finalPlain) {
            backupCandidates.push({
              episodeId: item.id,
              origin: 'server',
              content: item.serverContent!,
              memo:
                chosenSide === 'merged'
                  ? '병합본 저장 시 자동 백업된 복구 전 서버 원본'
                  : '로컬본 저장 시 선택하지 않은 서버 원본 자동 백업',
              canInsertToDb,
            });
          }
          if ((chosenSide === 'server' || chosenSide === 'merged') && localPlain && localPlain !== finalPlain) {
            backupCandidates.push({
              episodeId: item.id,
              origin: 'local',
              content: item.localContent ?? '',
              memo:
                chosenSide === 'merged'
                  ? '병합본 저장 시 자동 백업된 복구 전 로컬 원본'
                  : '서버본 저장 시 선택하지 않은 로컬 원본 자동 백업',
              canInsertToDb,
            });
          }
        }
        await saveConflictBackupSnapshots(projectId, userIdRef.current, backupCandidates);

        clearDirtyEpisodesMeta(projectId);
        writeLocalOrWarn(getEpisodesDbSyncedKey(projectId), '1');
        const syncedMergedEpisodes = mergedEpisodes.map(ep =>
          syncedEpisodeUpdatedAtRef.current[ep.id]
            ? { ...ep, updatedAt: syncedEpisodeUpdatedAtRef.current[ep.id] }
            : ep
        );
        applyLoadedEpisodes(projectId, syncedMergedEpisodes, userIdRef.current);
        setEpisodeRecoveryConflict(null);
      } finally {
        setIsResolvingRecovery(false);
      }
    },
    [
      episodeRecoveryConflict,
      isResolvingRecovery,
      persistEpisodesToDb,
      applyLoadedEpisodes,
      selectedProjectRef,
      userIdRef,
    ]
  );

  // QA-01: 서버 원본 불러오기 선택 핸들러 (+ 미선택 로컬 원본 스냅샷 자동 백업)
  const handleLoadServerEpisodes = useCallback(async () => {
    if (!episodeRecoveryConflict || isResolvingRecovery) return;
    const { projectId, dbEpisodes, conflicts } = episodeRecoveryConflict;
    if (selectedProjectRef.current?.id !== projectId) {
      setEpisodeRecoveryConflict(null);
      return;
    }

    setIsResolvingRecovery(true);
    try {
      const dbIdSet = new Set(dbEpisodes.map(ep => ep.id));
      const backupCandidates: BackupSnapshotCandidate[] = [];
      for (const item of conflicts) {
        if (item.isFolder) continue;
        const localPlain = htmlToPlainTextForMerge(item.localContent ?? '');
        const serverPlain = item.serverContent ? htmlToPlainTextForMerge(item.serverContent) : '';
        if (localPlain && localPlain !== serverPlain) {
          backupCandidates.push({
            episodeId: item.id,
            origin: 'local',
            content: item.localContent ?? '',
            memo: '서버본 저장 시 선택하지 않은 로컬 원본 자동 백업',
            canInsertToDb: dbIdSet.has(item.id),
          });
        }
      }
      await saveConflictBackupSnapshots(projectId, userIdRef.current, backupCandidates);

      clearDirtyEpisodesMeta(projectId);
      writeLocalOrWarn(getEpisodesDbSyncedKey(projectId), '1');
      applyLoadedEpisodes(projectId, dbEpisodes, userIdRef.current);
      setEpisodeRecoveryConflict(null);
      setRecoveryError(null);
    } finally {
      setIsResolvingRecovery(false);
    }
  }, [
    episodeRecoveryConflict,
    isResolvingRecovery,
    applyLoadedEpisodes,
    selectedProjectRef,
    userIdRef,
  ]);

  // 프로젝트 선택 시 해당 에피소드(회차) 자동 로드
  useEffect(() => {
    flushPendingLocalEpisodesSave();
    if (episodesDebounceTimerRef.current) {
      clearTimeout(episodesDebounceTimerRef.current);
      episodesDebounceTimerRef.current = null;
    }

    if (!selectedProjectId) {
      episodesLoadGenRef.current += 1;
      loadedEpisodesProjectIdRef.current = null;
      lastLoadedEpisodesUserIdRef.current = null;
      hydratedEpisodesRef.current = null;
      loadFailedEpisodesProjectIdRef.current = null;
      offlineDirtyEpisodesRef.current = false;
      offlineBaselineFingerprintsRef.current = {};
      offlineBaselineUpdatedAtRef.current = {};
      pendingEpisodesSaveRef.current = false;
      syncedEpisodeFingerprintsRef.current = {};
      syncedEpisodeUpdatedAtRef.current = {};
      setEpisodeRecoveryConflict(null);
      setRecoveryError(null);
      setEpisodeSaveConflict(null);
      setSaveConflictError(null);
      setEditorSaveStatus('saved');
      setEditorSaveError(null);
      setEpisodes([]);
      onClearLayoutEpisodeSelectionRef.current();
      return;
    }

    // QA-03: 세션 만료 등으로 userId가 null이 된 경우 기존 메모리/미저장 ref를 초기화하지 않고 보존
    if (!userId) return;

    // SEC-01: 타 계정 소유 프로젝트의 에피소드 로드 및 타인 로컬 백업 읽기/덮어쓰기 원천 차단
    if (
      selectedProjectRef.current?.id === selectedProjectId &&
      selectedProjectRef.current.user_id &&
      selectedProjectRef.current.user_id !== userId
    ) {
      return;
    }

    const isExplicitReload =
      lastProcessedReloadTickRef.current !== episodesReloadTick ||
      lastProcessedRemoteTickRef.current !== remoteRefreshTick;
    lastProcessedReloadTickRef.current = episodesReloadTick;
    lastProcessedRemoteTickRef.current = remoteRefreshTick;

    // QA-03: 동일 프로젝트·동일 사용자 세션 만료 → 새 탭 재로그인 복구 시 작업 중 원고 보존 및 즉시 재동기화
    if (
      !isExplicitReload &&
      loadedEpisodesProjectIdRef.current === selectedProjectId &&
      lastLoadedEpisodesUserIdRef.current === userId
    ) {
      if (pendingEpisodesSaveRef.current || editorSaveStatusRef.current === 'error') {
        void handleRetryEpisodeSave();
      }
      return;
    }

    let isCancelled = false;
    const projectId = selectedProjectId;
    episodesLoadGenRef.current += 1;
    episodesSaveSeqRef.current += 1;
    loadedEpisodesProjectIdRef.current = null;
    hydratedEpisodesRef.current = null;
    loadFailedEpisodesProjectIdRef.current = null;
    offlineDirtyEpisodesRef.current = false;
    offlineBaselineFingerprintsRef.current = {};
    offlineBaselineUpdatedAtRef.current = {};
    pendingEpisodesSaveRef.current = false;
    syncedEpisodeFingerprintsRef.current = {};
    syncedEpisodeUpdatedAtRef.current = {};
    setEpisodeRecoveryConflict(null);
    setRecoveryError(null);
    setEpisodeSaveConflict(null);
    setSaveConflictError(null);

    const loadEpisodes = async () => {
      const epKey = `novelflow_episodes_${projectId}`;
      const epSyncedKey = getEpisodesDbSyncedKey(projectId);
      const canUseLocalCache = isProjectCacheOwnedBy(projectId, userId);

      try {
        const PAGE_SIZE = 1000;
        const fetchPage = (from: number, to: number) =>
          supabase
            .from('episodes')
            .select('*')
            .eq('project_id', projectId)
            .is('deleted_at', null)
            .order('updated_at', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to);
        const allRows: NonNullable<Awaited<ReturnType<typeof fetchPage>>['data']> = [];

        let from = 0;
        while (true) {
          const { data: pageData, error } = await fetchPage(from, from + PAGE_SIZE - 1);
          if (isCancelled) return;
          if (error) throw error;
          if (!pageData || pageData.length === 0) break;
          allRows.push(...pageData);
          if (pageData.length < PAGE_SIZE) break;
          from += PAGE_SIZE;
        }
        const data = allRows;

        let localEpisodes: Episode[] = [];
        const localEpMap: { [key: string]: Episode } = {};
        if (canUseLocalCache) {
          try {
            const localSaved = safeGetItem(epKey);
            if (localSaved) {
              const parsedLocal = JSON.parse(localSaved);
              if (Array.isArray(parsedLocal)) {
                localEpisodes = filterValidObjectsWithStringId<Episode>(parsedLocal);
                localEpisodes.forEach(ep => {
                  localEpMap[ep.id] = ep;
                });
              }
            }
          } catch {
            localEpisodes = [];
          }
        }

        const dbEpisodes: Episode[] =
          data && data.length > 0
            ? data.map((d, idx) => ({
                id: d.id,
                projectId: d.project_id,
                title: d.title,
                content: d.content,
                charCount: d.char_count,
                isFolder: d.is_folder,
                parentId: d.parent_id,
                updatedAt: d.updated_at,
                orderIndex: d.order_index ?? idx,
                storyYear: d.story_year ?? null,
                storyTimeLabel: d.story_time_label ?? undefined,
                aiAnalyzedHash: d.ai_analyzed_hash ?? undefined,
              }))
            : [];

        // QA-01: 로컬 미동기화(dirty) 최신본 감지 시 DB 구버전 자동 덮어쓰기 차단 → 선택 모달 표시 (SEC-01: 본인 소유 캐시에 한함)
        const dirtyMeta = canUseLocalCache ? readDirtyEpisodesMeta(projectId) : {};
        const dirtyIds = Object.keys(dirtyMeta);
        if (dirtyIds.length > 0) {
          const dbEpIndexById: { [id: string]: number } = {};
          dbEpisodes.forEach((ep, idx) => {
            dbEpIndexById[ep.id] = idx;
          });
          const localIndexById: { [id: string]: number } = {};
          localEpisodes.forEach((ep, idx) => {
            localIndexById[ep.id] = idx;
          });

          const conflicts: DirtyEpisodeConflictItem[] = [];
          dirtyIds.forEach(dirtyId => {
            const localEp = localEpMap[dirtyId];
            if (!localEp) return;
            const localIdx = localIndexById[dirtyId] ?? 0;
            const dbIdx = dbEpIndexById[dirtyId];
            const dbEp = dbIdx !== undefined ? dbEpisodes[dbIdx] : undefined;

            const isDifferent =
              !dbEp ||
              buildEpisodeFingerprint(localEp, localIdx) !== buildEpisodeFingerprint(dbEp, dbIdx);

            if (isDifferent) {
              conflicts.push({
                id: localEp.id,
                title: localEp.title || dirtyMeta[dirtyId]?.title || '제목 없음',
                isFolder: Boolean(localEp.isFolder),
                localContent: localEp.content || '',
                serverContent: dbEp ? dbEp.content || '' : null,
                localCharCount: localEp.charCount || 0,
                serverCharCount: dbEp ? dbEp.charCount || 0 : null,
                localUpdatedAt: dirtyMeta[dirtyId]?.updatedAt || localEp.updatedAt,
                serverUpdatedAt: dbEp ? dbEp.updatedAt : null,
              });
            }
          });

          if (conflicts.length > 0) {
            clearPendingLocalEpisodesForProject(projectId);
            setEpisodeRecoveryConflict({
              projectId,
              dbEpisodes,
              localEpisodes,
              dirtyMeta,
              conflicts,
            });
            return;
          }

          clearDirtyEpisodesMeta(projectId);
        }

        if (dbEpisodes.length > 0) {
          applyLoadedEpisodes(projectId, dbEpisodes, userId);
          writeLocalOrWarn(epSyncedKey, '1');
        } else if (!canUseLocalCache) {
          // SEC-01: 타인 소유 캐시로 식별된 프로젝트는 로컬 백업을 절대 덮어쓰거나 읽지 않음
          return;
        } else {
          // QA-11: 최초 1회 DB 동기화 완료 이후에는 DB 0건일 때 오래된 로컬 캐시 재업서트(유령 부활) 차단
          const alreadySynced = safeGetItem(epSyncedKey) === '1';
          if (alreadySynced) {
            applyLoadedEpisodes(projectId, [], userId);
          } else if (localEpisodes.length > 0) {
            const upsertData = localEpisodes.map((p, idx) => ({
              id: p.id,
              project_id: projectId,
              title: p.title,
              content: p.content,
              char_count: p.charCount || 0,
              is_folder: p.isFolder || false,
              parent_id: sanitizeParentIdForDb(p.id, p.parentId),
              order_index: p.orderIndex !== undefined ? p.orderIndex : idx,
              story_year: p.storyYear ?? null,
              story_time_label: p.storyTimeLabel || null,
              ai_analyzed_hash: p.aiAnalyzedHash || null,
              deleted_at: null,
              updated_at: p.updatedAt || new Date().toISOString(),
            }));
            const { data: migratedRows, error: upsertError } =
              await upsertEpisodesInParentOrder(upsertData);
            if (isCancelled) return;
            if (upsertError) throw upsertError;
            const migratedUpdatedMap: { [id: string]: string } = {};
            (migratedRows || []).forEach((r: { id: string; updated_at: string }) => {
              migratedUpdatedMap[r.id] = r.updated_at;
            });
            const migratedEpisodes = localEpisodes.map(ep =>
              migratedUpdatedMap[ep.id] ? { ...ep, updatedAt: migratedUpdatedMap[ep.id] } : ep
            );
            writeLocalOrWarn(epSyncedKey, '1');
            applyLoadedEpisodes(projectId, migratedEpisodes, userId);
          } else {
            // DB 및 로컬 모두 비었을 때 빈 문서 1건 초기화 (유저 자동 회차 제목 설정 반영)
            const namingConfig = hasHydratedEpisodeNamingConfig(userId)
              ? readCachedEpisodeNamingConfig(userId)
              : await fetchUserEpisodeNamingConfig(userId);
            if (isCancelled) return;
            const {
              title: initialTitle,
              nextConfig: nextNamingConfig,
              shouldPersistConfig: shouldPersistNamingConfig,
            } = resolveNextEpisodeTitle([], namingConfig, projectId);

            const initialEpisodes: Episode[] = [
              {
                id: crypto.randomUUID(),
                projectId,
                title: initialTitle,
                content: '',
                charCount: 0,
                orderIndex: 0,
                storyYear: null,
                updatedAt: new Date().toISOString(),
              },
            ];
            const upsertData = initialEpisodes.map((p, idx) => ({
              id: p.id,
              project_id: projectId,
              title: p.title,
              content: p.content,
              char_count: p.charCount,
              is_folder: false,
              parent_id: null,
              order_index: p.orderIndex ?? idx,
              story_year: p.storyYear ?? null,
              story_time_label: null,
              ai_analyzed_hash: null,
              deleted_at: null,
              updated_at: p.updatedAt,
            }));
            const { data: createdRows, error: upsertError } = await supabase
              .from('episodes')
              .upsert(upsertData)
              .select('id, updated_at');
            if (isCancelled) return;
            if (upsertError) throw upsertError;
            if (shouldPersistNamingConfig) {
              void saveUserEpisodeNamingConfig(userId, nextNamingConfig, { notifyOnError: true });
            }
            const createdUpdatedMap: { [id: string]: string } = {};
            (createdRows || []).forEach((r: { id: string; updated_at: string }) => {
              createdUpdatedMap[r.id] = r.updated_at;
            });
            const syncedInitial = initialEpisodes.map(ep =>
              createdUpdatedMap[ep.id] ? { ...ep, updatedAt: createdUpdatedMap[ep.id] } : ep
            );
            writeLocalOrWarn(epSyncedKey, '1');
            applyLoadedEpisodes(projectId, syncedInitial, userId);
          }
        }
      } catch (err) {
        if (isCancelled) return;
        console.error('Supabase fetch error, fallback to local storage:', err);
        loadFailedEpisodesProjectIdRef.current = projectId;
        setEditorSaveStatus('error');
        setEditorSaveError(classifySupabaseSaveError(err));
        const saved = canUseLocalCache ? safeGetItem(epKey) : null;
        if (saved) {
          try {
            const rawParsed = JSON.parse(saved);
            if (!Array.isArray(rawParsed)) {
              throw new Error('Invalid local episodes payload');
            }
            const parsed = filterValidObjectsWithStringId<Episode>(rawParsed);
            const baseline: { [id: string]: string } = {};
            const persistedVersions = readSyncedEpisodeVersions(projectId);
            const baselineUpdatedAt: { [id: string]: string } = {};
            parsed.forEach((ep, idx) => {
              baseline[ep.id] = buildEpisodeFingerprint(ep, idx);
              const knownVersion = persistedVersions[ep.id] || ep.updatedAt;
              if (knownVersion) {
                baselineUpdatedAt[ep.id] = knownVersion;
              }
            });
            offlineBaselineFingerprintsRef.current = baseline;
            offlineBaselineUpdatedAtRef.current = baselineUpdatedAt;
            hydratedEpisodesRef.current = parsed;
            setEpisodes(parsed);
            onReconcileLayoutRef.current(parsed);
          } catch (e) {
            console.error(e);
          }
        }
      }
    };

    loadEpisodes();
    return () => {
      isCancelled = true;
    };
  }, [
    selectedProjectId,
    userId,
    selectedProjectRef,
    episodesReloadTick,
    remoteRefreshTick,
    flushPendingLocalEpisodesSave,
    clearPendingLocalEpisodesForProject,
    applyLoadedEpisodes,
    handleRetryEpisodeSave,
  ]);

  // 에피소드 변경 시 자동 저장 및 로컬 스토리지 동기화 (로컬 JSON.stringify 400ms 디바운스 · 이탈/숨김 시 즉시 플러시)
  useEffect(() => {
    if (!selectedProjectId) return;
    if (hydratedEpisodesRef.current === episodes) return;

    const projectId = selectedProjectId;
    const nowIso = new Date().toISOString();

    if (loadedEpisodesProjectIdRef.current !== projectId) {
      if (loadFailedEpisodesProjectIdRef.current === projectId && episodes.length > 0) {
        const offlineDirtyEntries: DirtyEpisodesMetaMap = {};
        episodes.forEach((ep, idx) => {
          const fp = buildEpisodeFingerprint(ep, idx);
          if (offlineBaselineFingerprintsRef.current[ep.id] !== fp) {
            offlineDirtyEntries[ep.id] = {
              updatedAt: ep.updatedAt || nowIso,
              title: ep.title,
            };
          }
        });
        offlineDirtyEpisodesRef.current = true;
        pendingEpisodesSaveRef.current = true;
        scheduleLocalEpisodesSave(projectId, episodes, offlineDirtyEntries);
        setEditorSaveStatus('error');
        setEditorSaveError(
          '오프라인/초기 로드 실패 상태에서 편집 중입니다. 로컬에 임시 보관되었으며 연결 복구 시 자동 동기화됩니다.'
        );
      }
      return;
    }

    let isCancelled = false;
    const nextDirtyEntries: DirtyEpisodesMetaMap = {};
    const currentIdSet = new Set<string>();
    episodes.forEach((ep, idx) => {
      currentIdSet.add(ep.id);
      const fp = buildEpisodeFingerprint(ep, idx);
      if (syncedEpisodeFingerprintsRef.current[ep.id] !== fp) {
        nextDirtyEntries[ep.id] = {
          updatedAt: ep.updatedAt || nowIso,
          title: ep.title,
        };
      }
    });
    const hasRemovedSyncedIds = Object.keys(syncedEpisodeFingerprintsRef.current).some(
      id => !currentIdSet.has(id)
    );
    const hasDirtyChanges = Object.keys(nextDirtyEntries).length > 0 || hasRemovedSyncedIds;

    // QA-03: 세션 만료로 userId가 null이 되었을 때 무변경 재실행으로 'saving' 고착 방지 & 실변경은 로컬 보존 + error 안내
    if (!userId) {
      if (hasDirtyChanges) {
        scheduleLocalEpisodesSave(projectId, episodes, nextDirtyEntries);
        pendingEpisodesSaveRef.current = true;
        setEditorSaveStatus('error');
        setEditorSaveError(
          '로그인 세션이 만료되어 서버 저장이 일시 중단되었습니다. 로컬에 안전하게 보관 중입니다.'
        );
      }
      return;
    }

    if (!hasDirtyChanges && !pendingEpisodesSaveRef.current) {
      scheduleLocalEpisodesSave(projectId, episodes);
      return;
    }

    // QA-06: 멀티 기기 충돌 모달이 열려 있는 동안은 로컬 임시 보관만 유지하고 DB 자동 저장 재발사 차단
    if (episodeSaveConflictRef.current?.projectId === projectId) {
      scheduleLocalEpisodesSave(projectId, episodes, nextDirtyEntries);
      pendingEpisodesSaveRef.current = true;
      return;
    }

    scheduleLocalEpisodesSave(projectId, episodes, nextDirtyEntries);
    pendingEpisodesSaveRef.current = true;
    setEditorSaveStatus('saving');
    setEditorSaveError(null);

    const timer = setTimeout(async () => {
      episodesDebounceTimerRef.current = null;
      if (isCancelled || loadedEpisodesProjectIdRef.current !== projectId) return;

      const ok = await persistEpisodesToDb(projectId, episodes);
      if (!isCancelled && ok && episodesRef.current === episodes) {
        pendingEpisodesSaveRef.current = false;
        setEditorSaveStatus('saved');
        setEditorSaveError(null);
      }
    }, 1000);
    episodesDebounceTimerRef.current = timer;

    return () => {
      isCancelled = true;
      clearTimeout(timer);
      if (episodesDebounceTimerRef.current === timer) {
        episodesDebounceTimerRef.current = null;
      }
    };
  }, [episodes, selectedProjectId, userId, persistEpisodesToDb, scheduleLocalEpisodesSave]);

  return {
    episodes,
    setEpisodes,
    episodesRef,
    trashEpisodes,
    setTrashEpisodes,
    editorSaveStatus,
    editorSaveError,
    editorSaveStatusRef,
    pendingEpisodesSaveRef,
    episodeSaveConflict,
    episodeSaveConflictRef,
    isResolvingSaveConflict,
    saveConflictError,
    episodeRecoveryConflict,
    episodeRecoveryConflictRef,
    isResolvingRecovery,
    recoveryError,
    flushPendingEpisodes,
    flushPendingLocalEpisodesSave,
    flushEditorDeltasSync,
    handleEnsureEpisodesPersisted,
    handleEpisodesSoftDeleted,
    handleEpisodesRestored,
    handleRetryEpisodeSave,
    retryEpisodesIfLoadFailedOrError,
    handleOverwriteServerConflict,
    handleLoadServerLatestConflict,
    handleRecoverLocalEpisodes,
    handleLoadServerEpisodes,
  };
}
