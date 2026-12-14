import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import Sidebar from '../components/Sidebar';
import CreateProjectModal from '../components/CreateProjectModal';
import ProjectSettingsModal from '../components/ProjectSettingsModal';
import { Plus, FolderOpen, Trash2, AlertCircle, RefreshCw } from 'lucide-react';
import InfoPage from './InfoPage';
import { useAlertConfirm } from '../context/AlertConfirmContext';

// Import new modularized components
import WorkspaceLayoutManager from '../components/workspace/WorkspaceLayoutManager';
import type { LayoutNode, PanelNode } from '../components/workspace/layoutUtils';
import {
  findPanel,
  findFirstPanelId,
  updatePanelState,
  splitPanel,
  closePanel,
  updateSplitRatio,
} from '../components/workspace/layoutUtils';
import type {
  Project,
  Episode,
  Node,
  Foreshadowing,
  ArchiveItem,
  CharacterHistoryLog,
  ProjectChronologyConfig,
} from '../components/workspace/types';

interface WorkspacePageProps {
  themeMode: 'dark' | 'light';
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUUID(id: string | undefined | null): id is string {
  return typeof id === 'string' && UUID_REGEX.test(id);
}

function ensureUUID(id: string): string {
  return isValidUUID(id) ? id : crypto.randomUUID();
}

function formatDate(iso: string) {
  const d = new Date(iso);
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

export default function WorkspacePage({ themeMode }: WorkspacePageProps) {
  const { user } = useAuth();
  const { showConfirm } = useAlertConfirm();
  const isDark = themeMode === 'dark';

  const [layoutTree, setLayoutTree] = useState<LayoutNode>({
    type: 'panel',
    id: 'main-panel',
    activeFeature: 'projects',
    selectedEpisodeId: null,
  });
  const [focusedPanelId, setFocusedPanelId] = useState<string>('main-panel');

  const currentFocusedPanel = findPanel(layoutTree, focusedPanelId);
  const activeFeature = currentFocusedPanel ? currentFocusedPanel.activeFeature : 'projects';

  const [projects, setProjects] = useState<Project[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [projectsFetchError, setProjectsFetchError] = useState<string | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showProjectSettingsModal, setShowProjectSettingsModal] = useState(false);
  const [selectedProject, setSelectedProject] = useState<Project | null>(null);

  // 1. 인물 관계도 (AiNamingEngine 및 JamoFilter 공유 상태)
  const [relationNodes, setRelationNodes] = useState<Node[]>([]);

  // 2. 집필실 (Writing Editor) 에피소드 공유 상태
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [editorSaveStatus, setEditorSaveStatus] = useState<'saved' | 'saving'>('saved');

  // 3. 프로젝트별 목표 글자수 (WritingSpace 공유)
  const [targetWordCount, setTargetWordCount] = useState(5000);

  // 5. 복선 타임라인 데이터 공유 상태
  const [foreshadowings, setForeshadowings] = useState<Foreshadowing[]>([]);

  // 6. 아카이브 (캐릭터/장비/장소 등) 공유 상태
  const [archiveItems, setArchiveItems] = useState<ArchiveItem[]>([]);

  // 7. 캐릭터 활동 연대기(히스토리) 및 프로젝트 작중 연대표 설정 공유 상태
  const [characterHistoryLogs, setCharacterHistoryLogs] = useState<CharacterHistoryLog[]>([]);
  const [chronologyConfig, setChronologyConfig] = useState<ProjectChronologyConfig>({
    calendarEraName: '',
    baseStartYear: null,
    ageCountMode: 'standard',
  });
  const loadedArchivesProjectIdRef = useRef<string | null>(null);
  const loadedNodesProjectIdRef = useRef<string | null>(null);
  const loadedHistoryProjectIdRef = useRef<string | null>(null);
  const loadedSettingsProjectIdRef = useRef<string | null>(null);
  const episodesRef = useRef<Episode[]>(episodes);
  episodesRef.current = episodes;
  const archiveItemsRef = useRef<ArchiveItem[]>(archiveItems);
  archiveItemsRef.current = archiveItems;
  const archiveSyncPromiseRef = useRef<Promise<void> | null>(null);

  const runArchiveDbSync = useCallback((projectId: string, items: ArchiveItem[]): Promise<void> => {
    const task = (async () => {
      if (items.length > 0) {
        const upsertData = items.map(a => ({
          id: ensureUUID(a.id),
          project_id: projectId,
          name: a.name,
          category: a.category,
          summary: a.summary || '',
          description: a.description || '',
          tags: Array.isArray(a.tags) ? a.tags : [],
          attributes: Array.isArray(a.attributes) ? a.attributes : [],
          character_meta:
            a.characterMeta && typeof a.characterMeta === 'object' ? a.characterMeta : {},
          created_at: a.createdAt || new Date().toISOString(),
          updated_at: a.updatedAt || new Date().toISOString(),
        }));

        const { error: upsertErr } = await supabase.from('archives').upsert(upsertData);
        if (upsertErr) throw upsertErr;

        const validIds = upsertData.map(u => u.id);
        const { data: dbRows } = await supabase
          .from('archives')
          .select('id')
          .eq('project_id', projectId);

        if (dbRows) {
          const idsToDelete = dbRows
            .filter(r => !validIds.includes(r.id))
            .map(r => r.id);
          if (idsToDelete.length > 0) {
            const { error: delErr } = await supabase
              .from('archives')
              .delete()
              .in('id', idsToDelete);
            if (delErr) throw delErr;
          }
        }
      } else {
        const { error: delAllErr } = await supabase
          .from('archives')
          .delete()
          .eq('project_id', projectId);
        if (delAllErr) throw delAllErr;
      }

      localStorage.setItem(`novelflow_archives_db_synced_${projectId}`, '1');
    })();

    const tracked = task.finally(() => {
      if (archiveSyncPromiseRef.current === tracked) {
        archiveSyncPromiseRef.current = null;
      }
    });
    archiveSyncPromiseRef.current = tracked;
    return tracked;
  }, []);


  // 프로젝트 목록 불러오기
  const fetchProjects = useCallback(async () => {
    setLoadingProjects(true);
    setProjectsFetchError(null);

    // 게스트 모드(정식 배포 전 테스트용 분기)에서는 기본 목 데이터 탑재
    const isGuestUser = !user || user.id === 'guest-user-id';
    if (isGuestUser) {
      setProjects([
        {
          id: 'mock-p1',
          name: '검은 마법사의 최후',
          description: '세계관 지도와 캐릭터 히스토리가 살아 숨쉬는 현대 판타지 웹소설',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        {
          id: 'mock-p2',
          name: '청풍검가',
          description: '강호를 휩쓰는 푸른 바람의 검객 서사시',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }
      ]);
      setLoadingProjects(false);
      return;
    }

    try {
      const { data, error } = await supabase
        .from('projects')
        .select('*')
        .order('updated_at', { ascending: false });

      if (error) {
        console.error('Failed to fetch projects:', error);
        setProjects([]);
        setProjectsFetchError('프로젝트 목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.');
      } else {
        setProjects((data as Project[]) || []);
      }
    } catch (err) {
      console.error('Unexpected error fetching projects:', err);
      setProjects([]);
      setProjectsFetchError('프로젝트 목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.');
    } finally {
      setLoadingProjects(false);
    }
  }, [user]);

  useEffect(() => {
    fetchProjects();
  }, [fetchProjects]);

  // 프로젝트 선택 시 목표 글자수·작중 연대표 로드 및 Supabase 동기화
  useEffect(() => {
    if (!selectedProject) {
      loadedSettingsProjectIdRef.current = null;
      return;
    }

    let isCancelled = false;
    loadedSettingsProjectIdRef.current = null;

    const settingsKey = `novelflow_project_settings_${selectedProject.id}`;
    let localWordCount = 5000;
    let localChronology: ProjectChronologyConfig = {
      calendarEraName: '',
      baseStartYear: null,
      ageCountMode: 'standard',
    };
    let existingSettingsObj: Record<string, unknown> = {};

    try {
      existingSettingsObj = JSON.parse(localStorage.getItem(settingsKey) || '{}');
      if (typeof existingSettingsObj.targetWordCount === 'number' && existingSettingsObj.targetWordCount > 0) {
        localWordCount = existingSettingsObj.targetWordCount;
      }
      if (existingSettingsObj.chronologyConfig && typeof existingSettingsObj.chronologyConfig === 'object') {
        const cc = existingSettingsObj.chronologyConfig as Partial<ProjectChronologyConfig>;
        localChronology = {
          calendarEraName: cc.calendarEraName ?? '',
          baseStartYear: cc.baseStartYear ?? null,
          ageCountMode: cc.ageCountMode ?? 'standard',
        };
      }
    } catch {
      // 파싱 실패 시 기본값 유지
    }

    setTargetWordCount(localWordCount);
    setChronologyConfig(localChronology);

    const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');
    if (isGuest) {
      loadedSettingsProjectIdRef.current = selectedProject.id;
      return;
    }

    const syncProjectSettingsFromDb = async () => {
      try {
        const { data, error } = await supabase
          .from('projects')
          .select('target_word_count, chronology_config')
          .eq('id', selectedProject.id)
          .single();

        if (isCancelled || error) return;

        const hasDbWordCount = typeof data?.target_word_count === 'number' && data.target_word_count > 0;
        const hasDbChronology = data?.chronology_config != null && typeof data.chronology_config === 'object';

        const resolvedWordCount = hasDbWordCount ? data.target_word_count : localWordCount;
        const resolvedChronology: ProjectChronologyConfig = hasDbChronology
          ? {
              calendarEraName: data.chronology_config.calendarEraName ?? '',
              baseStartYear: data.chronology_config.baseStartYear ?? null,
              ageCountMode: data.chronology_config.ageCountMode ?? 'standard',
            }
          : localChronology;

        setTargetWordCount(resolvedWordCount);
        setChronologyConfig(resolvedChronology);

        localStorage.setItem(
          settingsKey,
          JSON.stringify({
            ...existingSettingsObj,
            targetWordCount: resolvedWordCount,
            chronologyConfig: resolvedChronology,
          })
        );

        // DB 컬럼이 NULL(미저장)이면 로컬/확정 기본값을 최초 1회 DB로 이관
        if (!hasDbWordCount || !hasDbChronology) {
          const initialPayload: Record<string, unknown> = {};
          if (!hasDbWordCount) initialPayload.target_word_count = resolvedWordCount;
          if (!hasDbChronology) initialPayload.chronology_config = resolvedChronology;
          await supabase.from('projects').update(initialPayload).eq('id', selectedProject.id);
        }
      } catch (err) {
        console.error('Failed to sync project settings from Supabase:', err);
      } finally {
        if (!isCancelled) {
          loadedSettingsProjectIdRef.current = selectedProject.id;
        }
      }
    };

    syncProjectSettingsFromDb();
    return () => {
      isCancelled = true;
    };
  }, [selectedProject, user]);

  // 목표 글자 수·작중 연대표 변경 시 로컬스토리지 & Supabase projects 동기화
  useEffect(() => {
    if (!selectedProject || loadedSettingsProjectIdRef.current !== selectedProject.id) return;

    const settingsKey = `novelflow_project_settings_${selectedProject.id}`;
    try {
      const existing = JSON.parse(localStorage.getItem(settingsKey) || '{}');
      localStorage.setItem(
        settingsKey,
        JSON.stringify({
          ...existing,
          targetWordCount,
          chronologyConfig,
        })
      );
    } catch (e) {
      console.error('Failed to save project settings locally:', e);
    }

    const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');
    if (isGuest) return;

    const timer = setTimeout(async () => {
      try {
        const { error } = await supabase
          .from('projects')
          .update({
            target_word_count: targetWordCount,
            chronology_config: chronologyConfig,
          })
          .eq('id', selectedProject.id);
        if (error) throw error;
      } catch (err) {
        console.error('Failed to update project settings in Supabase:', err);
      }
    }, 400);

    return () => clearTimeout(timer);
  }, [targetWordCount, chronologyConfig, selectedProject, user]);

  const handleChronologyConfigChange = useCallback(
    (nextConfig: ProjectChronologyConfig) => {
      setChronologyConfig(nextConfig);
    },
    []
  );

  // 프로젝트 선택 시 layoutTree 및 focusedPanelId 초기화
  useEffect(() => {
    if (selectedProject) {
      setLayoutTree({
        type: 'panel',
        id: 'main-panel',
        activeFeature: 'editor',
        selectedEpisodeId: null,
      });
      setFocusedPanelId('main-panel');
    } else {
      setShowProjectSettingsModal(false);
      setLayoutTree({
        type: 'panel',
        id: 'main-panel',
        activeFeature: 'projects',
        selectedEpisodeId: null,
      });
      setFocusedPanelId('main-panel');
    }
  }, [selectedProject]);

  // 프로젝트 선택 시 해당 에피소드(회차) 자동 로드
  useEffect(() => {
    if (!selectedProject) {
      setEpisodes([]);
      setLayoutTree(prev => {
        const firstPanelId = findFirstPanelId(prev);
        return updatePanelState(prev, firstPanelId, { selectedEpisodeId: null });
      });
      return;
    }

    const loadEpisodes = async () => {
      const epKey = `novelflow_episodes_${selectedProject.id}`;
      
      // 1. 게스트 모드이거나 mock 프로젝트인 경우 로컬 스토리지 데이터만 사용
      if (selectedProject.id.startsWith('mock-') || !user || user.id === 'guest-user-id') {
        const saved = localStorage.getItem(epKey);
        if (saved) {
          try {
            const parsed = JSON.parse(saved) as Episode[];
            setEpisodes(parsed);
            if (parsed.length > 0) {
              const firstEp = parsed.find(e => !e.isFolder) ?? parsed[0];
              setLayoutTree(prev => {
                const firstPanelId = findFirstPanelId(prev);
                return updatePanelState(prev, firstPanelId, { selectedEpisodeId: firstEp.id });
              });
            }
            return;
          } catch (e) {
            console.error(e);
          }
        }
        
        // 기본 빈 문서 1건 초기화
        const initialEpisodes: Episode[] = [
          {
            id: crypto.randomUUID(),
            projectId: selectedProject.id,
            title: '새 문서',
            content: '',
            charCount: 0,
            updatedAt: new Date().toISOString(),
          },
        ];
        setEpisodes(initialEpisodes);
        setLayoutTree(prev => {
          const firstPanelId = findFirstPanelId(prev);
          return updatePanelState(prev, firstPanelId, { selectedEpisodeId: initialEpisodes[0].id });
        });
        localStorage.setItem(epKey, JSON.stringify(initialEpisodes));
        return;
      }

      // 2. 로그인된 정규 유저의 경우 Supabase DB 연동
      try {
        const { data, error } = await supabase
          .from('episodes')
          .select('*')
          .eq('project_id', selectedProject.id)
          .is('deleted_at', null)
          .order('updated_at', { ascending: true });

        if (error) throw error;

        if (data && data.length > 0) {
          let localEpMap: { [key: string]: Episode } = {};
          try {
            const localSaved = localStorage.getItem(epKey);
            if (localSaved) {
              const parsedLocal = JSON.parse(localSaved) as Episode[];
              parsedLocal.forEach(ep => {
                localEpMap[ep.id] = ep;
              });
            }
          } catch {
            localEpMap = {};
          }

          const dbEpisodes: Episode[] = data.map((d, idx) => {
            const localBackup = localEpMap[d.id];
            return {
              id: d.id,
              projectId: d.project_id,
              title: d.title,
              content: d.content,
              charCount: d.char_count,
              isFolder: d.is_folder,
              parentId: d.parent_id,
              updatedAt: d.updated_at,
              orderIndex: d.order_index ?? idx,
              storyYear: d.story_year ?? localBackup?.storyYear ?? null,
              storyTimeLabel: d.story_time_label ?? localBackup?.storyTimeLabel,
              aiAnalyzedHash: d.ai_analyzed_hash ?? localBackup?.aiAnalyzedHash,
            };
          });
          setEpisodes(dbEpisodes);
          const firstDbEp = dbEpisodes.find(e => !e.isFolder) ?? dbEpisodes[0];
          setLayoutTree(prev => {
            const firstPanelId = findFirstPanelId(prev);
            return updatePanelState(prev, firstPanelId, { selectedEpisodeId: firstDbEp.id });
          });
          localStorage.setItem(epKey, JSON.stringify(dbEpisodes));
        } else {
          // DB가 비어있는 경우 로컬스토리지 복구 시도
          const saved = localStorage.getItem(epKey);
          if (saved) {
            const parsed = JSON.parse(saved) as Episode[];
            setEpisodes(parsed);
            const upsertData = parsed.map(p => ({
              id: p.id,
              project_id: selectedProject.id,
              title: p.title,
              content: p.content,
              char_count: p.charCount,
              is_folder: p.isFolder || false,
              parent_id: p.parentId || null,
              updated_at: p.updatedAt,
            }));
            await supabase.from('episodes').upsert(upsertData);
            if (parsed.length > 0) {
              const firstEp = parsed.find(e => !e.isFolder) ?? parsed[0];
              setLayoutTree(prev => {
                const firstPanelId = findFirstPanelId(prev);
                return updatePanelState(prev, firstPanelId, { selectedEpisodeId: firstEp.id });
              });
            }
          } else {
            // DB 및 로컬 모두 비었을 때 빈 문서 1건 초기화
            const initialEpisodes: Episode[] = [
              {
                id: crypto.randomUUID(),
                projectId: selectedProject.id,
                title: '새 문서',
                content: '',
                charCount: 0,
                updatedAt: new Date().toISOString(),
              },
            ];
            setEpisodes(initialEpisodes);
            const upsertData = initialEpisodes.map(p => ({
              id: p.id,
              project_id: selectedProject.id,
              title: p.title,
              content: p.content,
              char_count: p.charCount,
              is_folder: false,
              parent_id: null,
              updated_at: p.updatedAt,
            }));
            await supabase.from('episodes').upsert(upsertData);
            setLayoutTree(prev => {
              const firstPanelId = findFirstPanelId(prev);
              return updatePanelState(prev, firstPanelId, { selectedEpisodeId: initialEpisodes[0].id });
            });
            localStorage.setItem(epKey, JSON.stringify(initialEpisodes));
          }
        }
      } catch (err) {
        console.error('Supabase fetch error, fallback to local storage:', err);
        const saved = localStorage.getItem(epKey);
        if (saved) {
          try {
            const parsed = JSON.parse(saved) as Episode[];
            setEpisodes(parsed);
            if (parsed.length > 0) {
              const firstEp = parsed.find(e => !e.isFolder) ?? parsed[0];
              setLayoutTree(prev => {
                const firstPanelId = findFirstPanelId(prev);
                return updatePanelState(prev, firstPanelId, { selectedEpisodeId: firstEp.id });
              });
            }
          } catch (e) {
            console.error(e);
          }
        }
      }
    };

    loadEpisodes();
  }, [selectedProject, user]);

  // 에피소드 변경 시 자동 저장 및 로컬 스토리지 동기화
  useEffect(() => {
    if (!selectedProject) return;
    setEditorSaveStatus('saving');
    
    const timer = setTimeout(async () => {
      const epKey = `novelflow_episodes_${selectedProject.id}`;
      localStorage.setItem(epKey, JSON.stringify(episodes));
      
      if (user && user.id !== 'guest-user-id' && !selectedProject.id.startsWith('mock-')) {
        try {
          const baseUpsertData = episodes.map((ep, idx) => ({
            id: ep.id,
            project_id: selectedProject.id,
            title: ep.title,
            content: ep.content,
            char_count: ep.charCount || 0,
            is_folder: ep.isFolder || false,
            parent_id: ep.parentId || null,
            order_index: ep.orderIndex !== undefined ? ep.orderIndex : idx,
            updated_at: ep.updatedAt || new Date().toISOString()
          }));

          if (baseUpsertData.length > 0) {
            const extendedUpsertData = episodes.map((ep, idx) => ({
              ...baseUpsertData[idx],
              story_year: ep.storyYear ?? null,
              story_time_label: ep.storyTimeLabel || null,
              ai_analyzed_hash: ep.aiAnalyzedHash || null,
            }));

            const { error } = await supabase
              .from('episodes')
              .upsert(extendedUpsertData);
            if (error) throw error;
          } else {
            const { error } = await supabase
              .from('episodes')
              .delete()
              .eq('project_id', selectedProject.id)
              .is('deleted_at', null);
            if (error) throw error;
          }
        } catch (err) {
          console.error('Supabase sync save error:', err);
        }
      }
      setEditorSaveStatus('saved');
    }, 1000);
    
    return () => clearTimeout(timer);
  }, [episodes, selectedProject, user]);

  // 인물 관계도 노드 데이터 로드
  useEffect(() => {
    if (!selectedProject) {
      loadedNodesProjectIdRef.current = null;
      setRelationNodes([]);
      return;
    }

    let isCancelled = false;
    loadedNodesProjectIdRef.current = null;

    const loadNodes = async () => {
      const nodesKey = `novelflow_nodes_${selectedProject.id}`;
      const nodesSyncedKey = `novelflow_nodes_db_synced_${selectedProject.id}`;
      const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');

      if (isGuest) {
        const saved = localStorage.getItem(nodesKey);
        if (saved) {
          try {
            const parsed = JSON.parse(saved);
            if (!isCancelled) {
              setRelationNodes(parsed);
              loadedNodesProjectIdRef.current = selectedProject.id;
            }
            return;
          } catch (e) {
            console.error(e);
          }
        }
        if (!isCancelled) {
          setRelationNodes([]);
          localStorage.setItem(nodesKey, '[]');
          loadedNodesProjectIdRef.current = selectedProject.id;
        }
        return;
      }

      // 로그인된 정규 유저의 경우 Supabase DB 연동
      try {
        const { data, error } = await supabase
          .from('nodes')
          .select('*')
          .eq('project_id', selectedProject.id);

        if (isCancelled) return;
        if (error) throw error;

        if (data && data.length > 0) {
          let localNodeMap: { [key: string]: Node } = {};
          try {
            const localRaw = localStorage.getItem(nodesKey);
            if (localRaw) {
              (JSON.parse(localRaw) as Node[]).forEach(n => {
                localNodeMap[n.id] = n;
              });
            }
          } catch {
            localNodeMap = {};
          }

          const dbNodes: Node[] = data.map(d => {
            const localBackup = localNodeMap[d.id];
            return {
              id: d.id,
              name: d.name,
              x: d.x,
              y: d.y,
              color: d.color,
              summary: localBackup?.summary,
              description: localBackup?.description,
              archiveItemId: d.archive_item_id || localBackup?.archiveItemId || undefined,
            };
          });
          setRelationNodes(dbNodes);
          localStorage.setItem(nodesKey, JSON.stringify(dbNodes));
          localStorage.setItem(nodesSyncedKey, '1');
        } else {
          const alreadySynced = localStorage.getItem(nodesSyncedKey) === '1';
          if (alreadySynced) {
            setRelationNodes([]);
            localStorage.setItem(nodesKey, '[]');
          } else {
            // 최초 1회: 로컬스토리지 복구(비UUID ID 정규화 포함), 없으면 빈 배열
            const saved = localStorage.getItem(nodesKey);
            let rawNodes: Node[] = [];
            if (saved !== null) {
              try {
                const parsed = JSON.parse(saved);
                if (Array.isArray(parsed)) rawNodes = parsed;
              } catch (e) {
                console.error(e);
              }
            }

            const nodeIdRemap: { [oldId: string]: string } = {};
            const normalizedNodes: Node[] = rawNodes.map(n => {
              if (isValidUUID(n.id)) return n;
              const nextId = crypto.randomUUID();
              nodeIdRemap[n.id] = nextId;
              return { ...n, id: nextId };
            });

            if (Object.keys(nodeIdRemap).length > 0) {
              const linksKey = `novelflow_relation_links_${selectedProject.id}`;
              try {
                const savedLinks = localStorage.getItem(linksKey);
                if (savedLinks) {
                  const parsedLinks = JSON.parse(savedLinks);
                  if (Array.isArray(parsedLinks)) {
                    const remappedLinks = parsedLinks.map((l: { from?: string; to?: string }) => ({
                      ...l,
                      from: l.from && nodeIdRemap[l.from] ? nodeIdRemap[l.from] : l.from,
                      to: l.to && nodeIdRemap[l.to] ? nodeIdRemap[l.to] : l.to,
                    }));
                    localStorage.setItem(linksKey, JSON.stringify(remappedLinks));
                  }
                }
              } catch (e) {
                console.error(e);
              }
            }

            setRelationNodes(normalizedNodes);
            localStorage.setItem(nodesKey, JSON.stringify(normalizedNodes));

            if (normalizedNodes.length > 0) {
              if (archiveSyncPromiseRef.current) {
                await archiveSyncPromiseRef.current.catch(() => {});
              }
              const validArchiveIds = new Set(
                archiveItemsRef.current.filter(a => isValidUUID(a.id)).map(a => a.id)
              );
              const upsertData = normalizedNodes.map(n => ({
                id: n.id,
                project_id: selectedProject.id,
                name: n.name,
                x: Math.round(n.x),
                y: Math.round(n.y),
                color: n.color,
                archive_item_id:
                  n.archiveItemId && validArchiveIds.has(n.archiveItemId)
                    ? n.archiveItemId
                    : null,
              }));
              await supabase.from('nodes').upsert(upsertData);
            }
            localStorage.setItem(nodesSyncedKey, '1');
          }
        }
      } catch (err) {
        if (isCancelled) return;
        console.error('Failed to load nodes from Supabase, fallback:', err);
        const saved = localStorage.getItem(nodesKey);
        if (saved) {
          try {
            setRelationNodes(JSON.parse(saved));
          } catch (e) {
            console.error(e);
            setRelationNodes([]);
          }
        } else {
          setRelationNodes([]);
        }
      } finally {
        if (!isCancelled) {
          loadedNodesProjectIdRef.current = selectedProject.id;
        }
      }
    };

    loadNodes();
    return () => {
      isCancelled = true;
    };
  }, [selectedProject, user]);

  // 인물 관계도 노드 데이터 변경 시 자동 저장 (로컬 즉시 + Supabase 디바운스 Upsert & 차집합/전량 Delete)
  useEffect(() => {
    if (!selectedProject || loadedNodesProjectIdRef.current !== selectedProject.id) return;

    const nodesKey = `novelflow_nodes_${selectedProject.id}`;
    localStorage.setItem(nodesKey, JSON.stringify(relationNodes));

    const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');
    if (isGuest) return;

    const timer = setTimeout(async () => {
      try {
        if (archiveSyncPromiseRef.current) {
          await archiveSyncPromiseRef.current.catch(() => {});
        }

        if (relationNodes.length > 0) {
          const validArchiveIds = new Set(
            archiveItemsRef.current.filter(a => isValidUUID(a.id)).map(a => a.id)
          );
          const upsertData = relationNodes.map(n => ({
            id: ensureUUID(n.id),
            project_id: selectedProject.id,
            name: n.name,
            x: Math.round(n.x),
            y: Math.round(n.y),
            color: n.color,
            archive_item_id:
              n.archiveItemId && validArchiveIds.has(n.archiveItemId)
                ? n.archiveItemId
                : null,
          }));

          const { error } = await supabase.from('nodes').upsert(upsertData);
          if (error) throw error;

          const validIds = upsertData.map(u => u.id);
          const { data: dbNodes } = await supabase
            .from('nodes')
            .select('id')
            .eq('project_id', selectedProject.id);

          if (dbNodes) {
            const idsToDelete = dbNodes
              .filter(r => !validIds.includes(r.id))
              .map(r => r.id);
            if (idsToDelete.length > 0) {
              await supabase.from('nodes').delete().in('id', idsToDelete);
            }
          }
        } else {
          await supabase.from('nodes').delete().eq('project_id', selectedProject.id);
        }
        localStorage.setItem(`novelflow_nodes_db_synced_${selectedProject.id}`, '1');
      } catch (err) {
        console.error('Failed to sync nodes to Supabase:', err);
      }
    }, 600);

    return () => clearTimeout(timer);
  }, [relationNodes, selectedProject, user]);

  // 복선 타임라인 데이터 로드
  useEffect(() => {
    if (!selectedProject) {
      setForeshadowings([]);
      return;
    }

    const loadForeshadowings = async () => {
      const fsKey = `novelflow_foreshadowings_${selectedProject.id}`;
      const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');

      if (isGuest) {
        const saved = localStorage.getItem(fsKey);
        if (saved) {
          try {
            setForeshadowings(JSON.parse(saved));
          } catch (e) {
            console.error(e);
          }
        } else {
          setForeshadowings([]);
          localStorage.setItem(fsKey, '[]');
        }
        return;
      }

      // 로그인된 정규 유저의 경우 Supabase DB 연동
      try {
        const { data, error } = await supabase
          .from('foreshadowings')
          .select('*')
          .eq('project_id', selectedProject.id)
          .order('created_at', { ascending: true });

        if (error) throw error;

        if (data && data.length > 0) {
          const dbFs: Foreshadowing[] = data.map(d => ({
            id: d.id,
            projectId: d.project_id,
            title: d.title,
            description: d.description || '',
            createdChapter: d.created_chapter,
            targetChapter: d.target_chapter,
            createdEpisodeId: d.created_episode_id || undefined,
            createdEpisodeTitle: d.created_episode_title || undefined,
            isResolved: d.is_resolved,
            createdAt: d.created_at
          }));
          setForeshadowings(dbFs);
          localStorage.setItem(fsKey, JSON.stringify(dbFs));
        } else {
          // DB가 비어있는 경우 로컬스토리지 복구 시도
          const saved = localStorage.getItem(fsKey);
          let fsToUpsert: Foreshadowing[] = [];
          if (saved) {
            try {
              fsToUpsert = JSON.parse(saved);
            } catch (e) {
              console.error(e);
            }
          }
          if (fsToUpsert.length > 0) {
            const sanitized = fsToUpsert.map(f => ({
              ...f,
              id: ensureUUID(f.id)
            }));
            setForeshadowings(sanitized);
            localStorage.setItem(fsKey, JSON.stringify(sanitized));

            const upsertData = sanitized.map(f => ({
              id: f.id,
              project_id: selectedProject.id,
              title: f.title,
              description: f.description || '',
              created_chapter: f.createdChapter,
              target_chapter: f.targetChapter,
              created_episode_id: f.createdEpisodeId || null,
              created_episode_title: f.createdEpisodeTitle || null,
              is_resolved: f.isResolved,
              created_at: f.createdAt || new Date().toISOString()
            }));
            await supabase.from('foreshadowings').upsert(upsertData);
          } else {
            setForeshadowings([]);
          }
        }
      } catch (err) {
        console.error('Failed to load foreshadowings from Supabase, fallback:', err);
        const saved = localStorage.getItem(fsKey);
        if (saved) {
          try {
            setForeshadowings(JSON.parse(saved));
          } catch (e) {
            console.error(e);
          }
        }
      }
    };

    loadForeshadowings();
  }, [selectedProject, user]);

  // 복선 타임라인 데이터 변경 시 동기화 (로컬스토리지 즉시 동기화 및 Supabase 실시간 백엔드 연동)
  useEffect(() => {
    if (!selectedProject) return;

    const fsKey = `novelflow_foreshadowings_${selectedProject.id}`;
    // 1. 로컬스토리지 즉시 동기화 (Alt+Tab, 탭 전환, 화면 이탈 시 데이터 손실 완벽 방지)
    localStorage.setItem(fsKey, JSON.stringify(foreshadowings));

    // 2. Supabase DB 백엔드 동기화
    const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');
    if (isGuest) return;

    const timer = setTimeout(async () => {
      try {
        if (foreshadowings.length > 0) {
          const upsertData = foreshadowings.map(f => ({
            id: ensureUUID(f.id),
            project_id: selectedProject.id,
            title: f.title,
            description: f.description || '',
            created_chapter: f.createdChapter,
            target_chapter: f.targetChapter,
            created_episode_id: f.createdEpisodeId || null,
            created_episode_title: f.createdEpisodeTitle || null,
            is_resolved: f.isResolved,
            created_at: f.createdAt || new Date().toISOString()
          }));

          const { error: upsertError } = await supabase
            .from('foreshadowings')
            .upsert(upsertData);
          if (upsertError) throw upsertError;

          // 삭제된 항목 DB 정리
          const validIds = upsertData.map(u => u.id);
          const { data: dbItems } = await supabase
            .from('foreshadowings')
            .select('id')
            .eq('project_id', selectedProject.id);

          if (dbItems) {
            const idsToDelete = dbItems.filter(item => !validIds.includes(item.id)).map(item => item.id);
            if (idsToDelete.length > 0) {
              await supabase.from('foreshadowings').delete().in('id', idsToDelete);
            }
          }
        } else {
          // 전량 삭제 처리
          await supabase.from('foreshadowings').delete().eq('project_id', selectedProject.id);
        }
      } catch (err) {
        console.error('Failed to sync foreshadowings to Supabase:', err);
      }
    }, 400);

    return () => clearTimeout(timer);
  }, [foreshadowings, selectedProject, user]);

  // 아카이브 데이터 로드 (Supabase DB 연동 + LocalStorage 폴백 및 최초 1회 자동 이관)
  useEffect(() => {
    if (!selectedProject) {
      loadedArchivesProjectIdRef.current = null;
      setArchiveItems([]);
      return;
    }

    let isCancelled = false;
    loadedArchivesProjectIdRef.current = null;

    const loadArchives = async () => {
      const archiveKey = `novelflow_archives_${selectedProject.id}`;
      const archiveSyncedKey = `novelflow_archives_db_synced_${selectedProject.id}`;
      const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');

      if (isGuest) {
        const saved = localStorage.getItem(archiveKey);
        if (saved) {
          try {
            const parsed = JSON.parse(saved);
            if (!isCancelled) {
              setArchiveItems(parsed);
              loadedArchivesProjectIdRef.current = selectedProject.id;
            }
            return;
          } catch (e) {
            console.error(e);
          }
        }
        if (!isCancelled) {
          archiveItemsRef.current = [];
          setArchiveItems([]);
          localStorage.setItem(archiveKey, '[]');
          loadedArchivesProjectIdRef.current = selectedProject.id;
        }
        return;
      }

      // 로그인 정규 사용자의 경우 Supabase DB 연동
      try {
        const { data, error } = await supabase
          .from('archives')
          .select('*')
          .eq('project_id', selectedProject.id)
          .order('updated_at', { ascending: false });

        if (isCancelled) return;
        if (error) throw error;

        if (data && data.length > 0) {
          let localArchMap: { [key: string]: ArchiveItem } = {};
          try {
            const localSaved = localStorage.getItem(archiveKey);
            if (localSaved) {
              const parsedLocal = JSON.parse(localSaved) as ArchiveItem[];
              parsedLocal.forEach(item => {
                localArchMap[item.id] = item;
              });
            }
          } catch {
            localArchMap = {};
          }

          const dbArchives: ArchiveItem[] = data.map(d => {
            const localBackup = localArchMap[d.id];
            const hasDbMeta =
              d.character_meta &&
              typeof d.character_meta === 'object' &&
              Object.keys(d.character_meta).length > 0;
            return {
              id: d.id,
              projectId: d.project_id,
              name: d.name,
              category: d.category,
              summary: d.summary || '',
              description: d.description || '',
              tags: Array.isArray(d.tags) ? d.tags : [],
              attributes: Array.isArray(d.attributes) ? d.attributes : [],
              characterMeta: hasDbMeta ? d.character_meta : localBackup?.characterMeta,
              createdAt: d.created_at,
              updatedAt: d.updated_at,
            };
          });
          archiveItemsRef.current = dbArchives;
          setArchiveItems(dbArchives);
          localStorage.setItem(archiveKey, JSON.stringify(dbArchives));
          localStorage.setItem(archiveSyncedKey, '1');
        } else {
          const alreadySynced = localStorage.getItem(archiveSyncedKey) === '1';
          const saved = localStorage.getItem(archiveKey);
          let localItems: ArchiveItem[] = [];
          if (saved) {
            try {
              const parsed = JSON.parse(saved);
              if (Array.isArray(parsed)) localItems = parsed;
            } catch (e) {
              console.error(e);
            }
          }

          if (!alreadySynced && localItems.length > 0) {
            // 최초 1회: DB 테이블 생성 이전 로컬 데이터를 비UUID 정규화 후 Supabase로 자동 이관
            const archIdRemap: { [oldId: string]: string } = {};
            const normalizedItems: ArchiveItem[] = localItems.map(item => {
              if (isValidUUID(item.id)) {
                return { ...item, projectId: selectedProject.id };
              }
              const nextId = crypto.randomUUID();
              archIdRemap[item.id] = nextId;
              return { ...item, id: nextId, projectId: selectedProject.id };
            });

            if (Object.keys(archIdRemap).length > 0) {
              // 연결된 로컬 연대기·관계도 노드·유사도 무시 쌍의 아카이브 ID 동시 치환
              const historyKey = `novelflow_char_history_${selectedProject.id}`;
              try {
                const rawHist = localStorage.getItem(historyKey);
                if (rawHist) {
                  const parsedHist = JSON.parse(rawHist) as CharacterHistoryLog[];
                  if (Array.isArray(parsedHist)) {
                    const remappedHist = parsedHist.map(l =>
                      archIdRemap[l.characterId]
                        ? { ...l, characterId: archIdRemap[l.characterId] }
                        : l
                    );
                    localStorage.setItem(historyKey, JSON.stringify(remappedHist));
                    setCharacterHistoryLogs(prev =>
                      prev.map(l =>
                        archIdRemap[l.characterId]
                          ? { ...l, characterId: archIdRemap[l.characterId] }
                          : l
                      )
                    );
                  }
                }
              } catch (e) {
                console.error(e);
              }

              const nodesKey = `novelflow_nodes_${selectedProject.id}`;
              try {
                const rawNodes = localStorage.getItem(nodesKey);
                if (rawNodes) {
                  const parsedNodes = JSON.parse(rawNodes) as Node[];
                  if (Array.isArray(parsedNodes)) {
                    const remappedNodes = parsedNodes.map(n =>
                      n.archiveItemId && archIdRemap[n.archiveItemId]
                        ? { ...n, archiveItemId: archIdRemap[n.archiveItemId] }
                        : n
                    );
                    localStorage.setItem(nodesKey, JSON.stringify(remappedNodes));
                    setRelationNodes(prev =>
                      prev.map(n =>
                        n.archiveItemId && archIdRemap[n.archiveItemId]
                          ? { ...n, archiveItemId: archIdRemap[n.archiveItemId] }
                          : n
                      )
                    );
                  }
                }
              } catch (e) {
                console.error(e);
              }

              const ignoredSimKey = `novelflow_ignored_similarity_${selectedProject.id}`;
              try {
                const rawPairs = localStorage.getItem(ignoredSimKey);
                if (rawPairs) {
                  const parsedPairs = JSON.parse(rawPairs) as string[];
                  if (Array.isArray(parsedPairs)) {
                    const remappedPairs = parsedPairs.map(pairKey => {
                      const parts = pairKey.split('__');
                      if (parts.length !== 2) return pairKey;
                      const [a, b] = parts;
                      return [archIdRemap[a] || a, archIdRemap[b] || b].sort().join('__');
                    });
                    localStorage.setItem(ignoredSimKey, JSON.stringify(remappedPairs));
                  }
                }
              } catch (e) {
                console.error(e);
              }
            }

            archiveItemsRef.current = normalizedItems;
            setArchiveItems(normalizedItems);
            localStorage.setItem(archiveKey, JSON.stringify(normalizedItems));
            await runArchiveDbSync(selectedProject.id, normalizedItems);
          } else {
            archiveItemsRef.current = [];
            setArchiveItems([]);
            localStorage.setItem(archiveKey, '[]');
            localStorage.setItem(archiveSyncedKey, '1');
          }
        }
      } catch (err) {
        if (isCancelled) return;
        console.error('Failed to load archives from Supabase, fallback to local:', err);
        const saved = localStorage.getItem(archiveKey);
        if (saved) {
          try {
            const parsed = JSON.parse(saved);
            archiveItemsRef.current = Array.isArray(parsed) ? parsed : [];
            setArchiveItems(archiveItemsRef.current);
          } catch (e) {
            console.error(e);
            archiveItemsRef.current = [];
            setArchiveItems([]);
          }
        } else {
          archiveItemsRef.current = [];
          setArchiveItems([]);
        }
      } finally {
        if (!isCancelled) {
          loadedArchivesProjectIdRef.current = selectedProject.id;
        }
      }
    };

    loadArchives();
    return () => {
      isCancelled = true;
    };
  }, [selectedProject, user, runArchiveDbSync]);

  // 아카이브 데이터 변경 시 자동 저장 (로컬 즉시 + Supabase 디바운스 Upsert & 차집합/전량 Delete)
  useEffect(() => {
    if (!selectedProject || loadedArchivesProjectIdRef.current !== selectedProject.id) return;

    const archiveKey = `novelflow_archives_${selectedProject.id}`;
    localStorage.setItem(archiveKey, JSON.stringify(archiveItems));

    const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');
    if (isGuest) return;

    const timer = setTimeout(() => {
      runArchiveDbSync(selectedProject.id, archiveItems).catch(err => {
        console.error('Failed to sync archives to Supabase:', err);
      });
    }, 400);

    return () => clearTimeout(timer);
  }, [archiveItems, selectedProject, user, runArchiveDbSync]);

  // 캐릭터 활동 연대기(히스토리) 데이터 로드 (Supabase DB + LocalStorage 폴백)
  useEffect(() => {
    if (!selectedProject) {
      loadedHistoryProjectIdRef.current = null;
      setCharacterHistoryLogs([]);
      return;
    }

    loadedHistoryProjectIdRef.current = null;
    const historyKey = `novelflow_char_history_${selectedProject.id}`;
    const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');

    let isCancelled = false;

    const loadCharacterHistory = async () => {
      if (isGuest) {
        const saved = localStorage.getItem(historyKey);
        if (saved) {
          try {
            const parsed = JSON.parse(saved);
            if (!isCancelled) {
              setCharacterHistoryLogs(parsed);
              loadedHistoryProjectIdRef.current = selectedProject.id;
            }
            return;
          } catch (e) {
            console.error('Failed to parse character history logs:', e);
          }
        }
        if (!isCancelled) {
          setCharacterHistoryLogs([]);
          localStorage.setItem(historyKey, '[]');
          loadedHistoryProjectIdRef.current = selectedProject.id;
        }
        return;
      }

      try {
        const historySyncedKey = `novelflow_char_history_db_synced_${selectedProject.id}`;
        const { data, error } = await supabase
          .from('character_history_logs')
          .select('*')
          .eq('project_id', selectedProject.id)
          .order('chapter_order', { ascending: true });

        if (isCancelled) return;
        if (error) throw error;

        if (data && data.length > 0) {
          const dbLogs: CharacterHistoryLog[] = data.map(d => ({
            id: d.id,
            projectId: d.project_id,
            characterId: d.character_id,
            episodeId: d.episode_id || null,
            chapterOrder: d.chapter_order ?? 1,
            episodeTitleSnapshot: d.episode_title_snapshot || undefined,
            storyYear: d.story_year ?? null,
            eventTitle: d.event_title,
            description: d.description || '',
            statusAfter: d.status_after || undefined,
            titleAfter: d.title_after || undefined,
            locationAfter: d.location_after || undefined,
            quoteSnippet: d.quote_snippet || undefined,
            source: d.source === 'ai_approved' ? 'ai_approved' : 'manual',
            createdAt: d.created_at,
            updatedAt: d.updated_at,
          }));
          setCharacterHistoryLogs(dbLogs);
          localStorage.setItem(historyKey, JSON.stringify(dbLogs));
          localStorage.setItem(historySyncedKey, '1');
        } else {
          if (archiveSyncPromiseRef.current) {
            await archiveSyncPromiseRef.current.catch(() => {});
          }
          if (isCancelled) return;

          const alreadySynced = localStorage.getItem(historySyncedKey) === '1';
          const saved = localStorage.getItem(historyKey);
          if (!alreadySynced && saved) {
            const parsed = JSON.parse(saved);
            if (Array.isArray(parsed) && parsed.length > 0) {
              setCharacterHistoryLogs(parsed);
            } else {
              setCharacterHistoryLogs([]);
              localStorage.setItem(historyKey, '[]');
              localStorage.setItem(historySyncedKey, '1');
            }
          } else {
            setCharacterHistoryLogs([]);
            localStorage.setItem(historyKey, '[]');
            localStorage.setItem(historySyncedKey, '1');
          }
        }
      } catch {
        if (isCancelled) return;
        // character_history_logs 테이블 오류 시에도 로컬스토리지로 무중단 폴백
        const saved = localStorage.getItem(historyKey);
        if (saved) {
          try {
            setCharacterHistoryLogs(JSON.parse(saved));
          } catch {
            setCharacterHistoryLogs([]);
          }
        } else {
          setCharacterHistoryLogs([]);
        }
      } finally {
        if (!isCancelled) {
          loadedHistoryProjectIdRef.current = selectedProject.id;
        }
      }
    };

    loadCharacterHistory();
    return () => {
      isCancelled = true;
    };
  }, [selectedProject, user]);

  // 캐릭터 활동 연대기 변경 시 로컬스토리지 즉시 저장 + 부모 아카이브 보장 후 Supabase 디바운스 동기화
  useEffect(() => {
    if (!selectedProject || loadedHistoryProjectIdRef.current !== selectedProject.id) return;

    const historyKey = `novelflow_char_history_${selectedProject.id}`;
    localStorage.setItem(historyKey, JSON.stringify(characterHistoryLogs));

    const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');
    if (isGuest) return;

    const timer = setTimeout(async () => {
      try {
        if (archiveSyncPromiseRef.current) {
          await archiveSyncPromiseRef.current.catch(() => {});
        }

        const validArchiveIdSet = new Set(
          archiveItemsRef.current.filter(a => isValidUUID(a.id)).map(a => a.id)
        );
        const syncableLogs = characterHistoryLogs.filter(
          log => isValidUUID(log.characterId) && validArchiveIdSet.has(log.characterId)
        );

        if (syncableLogs.length > 0) {
          const validEpisodeIdSet = new Set(episodesRef.current.map(ep => ep.id));
          const upsertData = syncableLogs.map(log => ({
            id: ensureUUID(log.id),
            project_id: selectedProject.id,
            character_id: log.characterId,
            episode_id: log.episodeId && validEpisodeIdSet.has(log.episodeId) ? log.episodeId : null,
            chapter_order: log.chapterOrder,
            episode_title_snapshot: log.episodeTitleSnapshot || null,
            story_year: log.storyYear ?? null,
            event_title: log.eventTitle,
            description: log.description || '',
            status_after: log.statusAfter || null,
            title_after: log.titleAfter || null,
            location_after: log.locationAfter || null,
            quote_snippet: log.quoteSnippet || null,
            source: log.source,
            created_at: log.createdAt || new Date().toISOString(),
            updated_at: log.updatedAt || new Date().toISOString(),
          }));

          const { error: upsertErr } = await supabase
            .from('character_history_logs')
            .upsert(upsertData);
          if (upsertErr) throw upsertErr;

          const validIds = upsertData.map(u => u.id);
          const { data: dbRows } = await supabase
            .from('character_history_logs')
            .select('id')
            .eq('project_id', selectedProject.id);

          if (dbRows) {
            const idsToDelete = dbRows.filter(r => !validIds.includes(r.id)).map(r => r.id);
            if (idsToDelete.length > 0) {
              await supabase.from('character_history_logs').delete().in('id', idsToDelete);
            }
          }
        } else {
          await supabase.from('character_history_logs').delete().eq('project_id', selectedProject.id);
        }
        localStorage.setItem(`novelflow_char_history_db_synced_${selectedProject.id}`, '1');
      } catch {
        // 네트워크/동기화 일시 오류 시에도 로컬스토리지 보존으로 에러 전파 차단
      }
    }, 700);

    return () => clearTimeout(timer);
  }, [characterHistoryLogs, selectedProject, user]);


  // 프로젝트 생성
  const handleCreateProject = async (name: string, description: string) => {
    if (!user) return;
    if (user.id === 'guest-user-id') {
      const newProj = {
        id: `mock-p-${Date.now()}`,
        name,
        description,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      setProjects(prev => [newProj, ...prev]);
      setShowCreateModal(false);
      return;
    }

    const { error } = await supabase.from('projects').insert({
      user_id: user.id,
      name,
      description,
      target_word_count: 5000,
      chronology_config: {
        calendarEraName: '',
        baseStartYear: null,
        ageCountMode: 'standard',
      },
      editor_autosave_config: {
        wordsEnabled: true,
        wordsThreshold: 1000,
        timeEnabled: false,
        timeInterval: 15,
      },
    });
    if (!error) {
      setShowCreateModal(false);
      fetchProjects();
    }
  };

  // 프로젝트 삭제
  const handleDeleteProject = async (id: string) => {
    if (!(await showConfirm('프로젝트를 삭제하시겠습니까?'))) return;
    if (id.startsWith('mock-')) {
      setProjects(prev => prev.filter(p => p.id !== id));
      if (selectedProject?.id === id) {
        setSelectedProject(null);
        handleFeatureSelect('projects');
      }
      return;
    }

    await supabase.from('projects').delete().eq('id', id);
    setProjects(prev => prev.filter(p => p.id !== id));
    if (selectedProject?.id === id) {
      setSelectedProject(null);
      handleFeatureSelect('projects');
    }
  };

  // 프로젝트 이름 및 설명 수정
  const handleUpdateProjectDetails = async (newName: string, newDescription: string) => {
    if (!selectedProject) return;
    const updatedFields = {
      name: newName,
      description: newDescription,
      updated_at: new Date().toISOString(),
    };
    if (selectedProject.id.startsWith('mock-')) {
      setSelectedProject({ ...selectedProject, ...updatedFields });
      setProjects(prev => prev.map(p => p.id === selectedProject.id ? { ...p, ...updatedFields } : p));
      return;
    }

    await supabase.from('projects').update(updatedFields).eq('id', selectedProject.id);
    setSelectedProject({ ...selectedProject, ...updatedFields });
    setProjects(prev => prev.map(p => p.id === selectedProject.id ? { ...p, ...updatedFields } : p));
  };

  // 화면 분할 조작 헬퍼 함수들
  const handleFocus = (panelId: string) => {
    setFocusedPanelId(panelId);
  };

  const handleSplit = (targetId: string, direction: 'row' | 'col', position: 'first' | 'second') => {
    const newPanelId = `panel-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    setLayoutTree(prev => splitPanel(prev, targetId, direction, position, newPanelId));
    setFocusedPanelId(newPanelId);
  };

  const handleClose = (panelId: string) => {
    setLayoutTree(prev => {
      const { root, nextFocusId } = closePanel(prev, panelId);
      if (nextFocusId) {
        setFocusedPanelId(nextFocusId);
      }
      return root;
    });
  };

  const handleRatioChange = (splitId: string, ratio: number) => {
    setLayoutTree(prev => updateSplitRatio(prev, splitId, ratio));
  };

  const handleUpdatePanelState = (
    panelId: string,
    updates: Partial<Omit<PanelNode, 'type' | 'id'>>
  ) => {
    setLayoutTree(prev => updatePanelState(prev, panelId, updates));
  };

  const handleFeatureSelect = (feat: string) => {
    let defaultEpId: string | null = null;
    if (feat === 'editor') {
      const currentPanel = findPanel(layoutTree, focusedPanelId);
      if (!currentPanel?.selectedEpisodeId && episodes.length > 0) {
        const firstEp = episodes.find(e => !e.isFolder);
        if (firstEp) {
          defaultEpId = firstEp.id;
        }
      }
    }

    setLayoutTree(prev => updatePanelState(prev, focusedPanelId, {
      activeFeature: feat,
      ...(feat === 'editor' && defaultEpId ? { selectedEpisodeId: defaultEpId } : {})
    }));
  };

  return (
    <div className={`w-full h-screen flex overflow-hidden ${isDark ? 'bg-[#08090A] text-[#EDEDEF]' : 'bg-[#F4F4F6] text-[#121316]'}`}>
      <Sidebar
        themeMode={themeMode}
        activeFeature={activeFeature}
        onFeatureSelect={handleFeatureSelect}
        selectedProject={selectedProject}
        onBackToProjects={() => { setSelectedProject(null); handleFeatureSelect('projects'); }}
        onOpenProjectSettings={() => setShowProjectSettingsModal(true)}
      />
      <main className="flex-1 flex flex-col overflow-hidden">
        <div className="flex-1 flex flex-col overflow-hidden">
          {selectedProject ? (
            <div className="flex-1 flex flex-col overflow-hidden">
              <div className="flex-1 flex overflow-hidden">
                <WorkspaceLayoutManager
                  layoutTree={layoutTree}
                  focusedPanelId={focusedPanelId}
                  onFocus={handleFocus}
                  onSplit={handleSplit}
                  onClose={handleClose}
                  onRatioChange={handleRatioChange}
                  onUpdatePanelState={handleUpdatePanelState}
                  selectedProject={selectedProject}
                  setSelectedProject={setSelectedProject}
                  episodes={episodes}
                  setEpisodes={setEpisodes}
                  editorSaveStatus={editorSaveStatus}
                  relationNodes={relationNodes}
                  setRelationNodes={setRelationNodes}
                  foreshadowings={foreshadowings}
                  setForeshadowings={setForeshadowings}
                  isDark={isDark}
                  themeMode={themeMode}
                  targetWordCount={targetWordCount}
                  archiveItems={archiveItems}
                  setArchiveItems={setArchiveItems}
                  characterHistoryLogs={characterHistoryLogs}
                  setCharacterHistoryLogs={setCharacterHistoryLogs}
                  chronologyConfig={chronologyConfig}
                  onChronologyConfigChange={handleChronologyConfigChange}
                />
              </div>
            </div>
          ) : (
            <>
              {activeFeature === 'info' ? (
                <InfoPage themeMode={themeMode} onClose={() => handleFeatureSelect('projects')} />
              ) : (
                <>
                  <div className={`px-8 py-5 border-b flex items-center justify-between shrink-0 ${isDark ? 'border-white/[0.06]' : 'border-black/[0.06]'}`}>
                    <div>
                      <h1 className={`font-heading font-bold text-xl ${isDark ? 'text-white' : 'text-[#121316]'}`}>내 프로젝트</h1>
                      <p className={`text-xs mt-0.5 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                        {loadingProjects
                          ? '불러오는 중...'
                          : projectsFetchError
                            ? '불러오기 실패'
                            : `총 ${projects.length}개의 프로젝트`}
                      </p>
                    </div>
                    <button onClick={() => setShowCreateModal(true)} className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#5E6AD2] text-white text-sm font-semibold hover:bg-[#7480E2]">
                      <Plus className="w-4 h-4 shrink-0" /> 새 프로젝트
                    </button>
                  </div>
                  <div className="flex-1 overflow-y-auto px-8 py-6">
                    {loadingProjects ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        {[...Array(4)].map((_, i) => (
                          <div key={i} className={`rounded-2xl border p-5 h-44 animate-pulse ${isDark ? 'bg-[#0D0E11] border-white/[0.06]' : 'bg-white border-black/[0.06]'}`} />
                        ))}
                      </div>
                    ) : projectsFetchError ? (
                      <div className="w-full h-full flex flex-col items-center justify-center gap-4 py-20">
                        <div className={`w-16 h-16 rounded-2xl flex items-center justify-center ${isDark ? 'bg-red-500/10' : 'bg-red-50'}`}>
                          <AlertCircle className={`w-8 h-8 ${isDark ? 'text-red-400' : 'text-red-500'}`} />
                        </div>
                        <div className="text-center">
                          <p className={`font-heading font-bold text-base mb-1 ${isDark ? 'text-white' : 'text-[#121316]'}`}>프로젝트를 불러오지 못했습니다</p>
                          <p className={`text-sm ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>{projectsFetchError}</p>
                        </div>
                        <button onClick={() => fetchProjects()} className="mt-2 flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-[#5E6AD2] text-white text-sm font-semibold hover:bg-[#7480E2]">
                          <RefreshCw className="w-4 h-4" /> 다시 시도
                        </button>
                      </div>
                    ) : projects.length === 0 ? (
                      <div className="w-full h-full flex flex-col items-center justify-center gap-4 py-20">
                        <div className={`w-16 h-16 rounded-2xl flex items-center justify-center ${isDark ? 'bg-white/[0.04]' : 'bg-black/[0.04]'}`}>
                          <FolderOpen className={`w-8 h-8 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`} />
                        </div>
                        <div className="text-center">
                          <p className={`font-heading font-bold text-base mb-1 ${isDark ? 'text-white' : 'text-[#121316]'}`}>아직 프로젝트가 없습니다</p>
                          <p className={`text-sm ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>첫 번째 작품을 만들어 보세요.</p>
                        </div>
                        <button onClick={() => setShowCreateModal(true)} className="mt-2 flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-[#5E6AD2] text-white text-sm font-semibold hover:bg-[#7480E2]">
                          <Plus className="w-4 h-4" /> 새 프로젝트 만들기
                        </button>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        {projects.map((project) => {
                          return (
                            <div
                              key={project.id}
                              onClick={() => { setSelectedProject(project); handleFeatureSelect('editor'); }}
                              className={`group relative rounded-2xl border p-5 flex flex-col gap-3 cursor-pointer transition-all duration-200 hover:shadow-lg ${isDark ? 'bg-[#0D0E11] border-white/[0.06] hover:border-white/[0.12] hover:bg-[#111215]' : 'bg-white border-black/[0.06] hover:border-black/[0.12]'
                                }`}
                            >
                              <div className="flex-1">
                                <h3 className={`font-heading font-bold text-base mb-1 leading-snug ${isDark ? 'text-white' : 'text-[#121316]'}`}>{project.name}</h3>
                                {project.description && <p className={`text-xs leading-relaxed line-clamp-2 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>{project.description}</p>}
                              </div>
                              <div className="flex items-center justify-between mt-auto">
                                <div className="flex items-center gap-2">
                                </div>
                                <span className={`text-xs ${isDark ? 'text-[#3A3D50]' : 'text-[#C5C5CC]'}`}>{formatDate(project.updated_at)}</span>
                              </div>
                              <button
                                onClick={(e) => { e.stopPropagation(); handleDeleteProject(project.id); }}
                                className={`absolute top-3 right-3 w-7 h-7 rounded-lg flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all duration-150 ${isDark ? 'bg-[#1A1C20] text-[#A1A1AA] hover:bg-red-900/30 hover:text-red-400' : 'bg-[#F0F0F3] text-[#A1A1AA] hover:bg-red-50 hover:text-red-500'
                                  }`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </main>

      {/* 프로젝트 생성 모달 */}
      {showCreateModal && (
        <CreateProjectModal
          themeMode={themeMode}
          onClose={() => setShowCreateModal(false)}
          onSubmit={handleCreateProject}
        />
      )}

      {/* 작품 설정 모달 */}
      {showProjectSettingsModal && selectedProject && (
        <ProjectSettingsModal
          themeMode={themeMode}
          project={selectedProject}
          episodeCount={episodes.filter(ep => !ep.isFolder).length}
          onClose={() => setShowProjectSettingsModal(false)}
          onSubmit={handleUpdateProjectDetails}
        />
      )}
    </div>
  );
}
