import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import Sidebar from '../components/Sidebar';
import CreateProjectModal from '../components/CreateProjectModal';
import { Plus, FolderOpen, Trash2 } from 'lucide-react';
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
  IgnoredConsistencyRule,
} from '../components/workspace/types';

interface WorkspacePageProps {
  themeMode: 'dark' | 'light';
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
    activeFeature: 'dashboard',
    selectedEpisodeId: null,
  });
  const [focusedPanelId, setFocusedPanelId] = useState<string>('main-panel');

  const currentFocusedPanel = findPanel(layoutTree, focusedPanelId);
  const activeFeature = currentFocusedPanel ? currentFocusedPanel.activeFeature : 'dashboard';

  const [projects, setProjects] = useState<Project[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [selectedProject, setSelectedProject] = useState<Project | null>(null);

  // 1. 대시보드 실시간 메모장
  const [notes, setNotes] = useState('');
  const [saveStatus, setSaveStatus] = useState('saved'); // 'saved' | 'saving'

  // 2. 인물 관계도 (AiNamingEngine 및 JamoFilter 공유 상태)
  const [relationNodes, setRelationNodes] = useState<Node[]>([]);

  // 3. 집필실 (Writing Editor) 에피소드 공유 상태
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [editorSaveStatus, setEditorSaveStatus] = useState<'saved' | 'saving'>('saved');

  // 4. 프로젝트별 목표 글자수 (ProjectDashboard ↔ WritingSpace 공유)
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
  const loadedHistoryProjectIdRef = useRef<string | null>(null);

  // 8. 설정 오류·모순 경고 무시(예외) 규칙 공유 상태
  const [ignoredConsistencyRules, setIgnoredConsistencyRules] = useState<IgnoredConsistencyRule[]>([]);
  const loadedIgnoredRulesProjectIdRef = useRef<string | null>(null);


  // 프로젝트 목록 불러오기
  const fetchProjects = useCallback(async () => {
    setLoadingProjects(true);
    const { data, error } = await supabase
      .from('projects')
      .select('*')
      .order('updated_at', { ascending: false });

    if (!error && data && data.length > 0) {
      setProjects(data as Project[]);
    } else {
      // 게스트/데브 모드 또는 DB가 비었을 때 기본 목 데이터 탑재
      if (import.meta.env.DEV || (user && user.id === 'guest-user-id')) {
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
      } else {
        if (!error && data) setProjects(data as Project[]);
      }
    }
    setLoadingProjects(false);
  }, [user]);

  useEffect(() => {
    fetchProjects();
  }, [fetchProjects]);

  // 프로젝트 선택 시 해당 메모 자동 로드 + 목표 글자수 로드
  useEffect(() => {
    if (selectedProject) {
      const noteKey = `novelflow_notes_${selectedProject.id}`;
      setNotes(localStorage.getItem(noteKey) || '');
      setSaveStatus('saved');
      // 프로젝트 설정에서 목표 글자수 및 작중 연대표 설정 로드
      const settingsKey = `novelflow_project_settings_${selectedProject.id}`;
      try {
        const parsed = JSON.parse(localStorage.getItem(settingsKey) || '{}');
        setTargetWordCount(parsed.targetWordCount || 5000);
        if (parsed.chronologyConfig) {
          setChronologyConfig({
            calendarEraName: parsed.chronologyConfig.calendarEraName ?? '',
            baseStartYear: parsed.chronologyConfig.baseStartYear ?? null,
            ageCountMode: parsed.chronologyConfig.ageCountMode ?? 'standard',
          });
        } else if (selectedProject.id === 'mock-p1') {
          setChronologyConfig({
            calendarEraName: '성광력',
            baseStartYear: 932,
            ageCountMode: 'standard',
          });
        } else {
          setChronologyConfig({
            calendarEraName: '',
            baseStartYear: null,
            ageCountMode: 'standard',
          });
        }
      } catch {
        setTargetWordCount(5000);
        setChronologyConfig({
          calendarEraName: '',
          baseStartYear: null,
          ageCountMode: 'standard',
        });
      }
    }
  }, [selectedProject]);

  const handleChronologyConfigChange = useCallback(
    (nextConfig: ProjectChronologyConfig) => {
      setChronologyConfig(nextConfig);
      if (!selectedProject) return;
      const settingsKey = `novelflow_project_settings_${selectedProject.id}`;
      try {
        const existing = JSON.parse(localStorage.getItem(settingsKey) || '{}');
        localStorage.setItem(
          settingsKey,
          JSON.stringify({
            ...existing,
            chronologyConfig: nextConfig,
          })
        );
      } catch (e) {
        console.error('Failed to save chronology config:', e);
      }
    },
    [selectedProject]
  );

  // 메모 변경 시 자동 저장 디바운스
  useEffect(() => {
    if (!selectedProject) return;
    const noteKey = `novelflow_notes_${selectedProject.id}`;
    const timer = setTimeout(() => {
      localStorage.setItem(noteKey, notes);
      setSaveStatus('saved');
    }, 500);
    return () => clearTimeout(timer);
  }, [notes, selectedProject]);

  // 프로젝트 선택 시 layoutTree 및 focusedPanelId 초기화
  useEffect(() => {
    if (selectedProject) {
      setLayoutTree({
        type: 'panel',
        id: 'main-panel',
        activeFeature: 'dashboard',
        selectedEpisodeId: null,
      });
      setFocusedPanelId('main-panel');
    } else {
      setLayoutTree({
        type: 'panel',
        id: 'main-panel',
        activeFeature: 'dashboard',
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
              setLayoutTree(prev => {
                const firstPanelId = findFirstPanelId(prev);
                return updatePanelState(prev, firstPanelId, { selectedEpisodeId: parsed[0].id });
              });
            }
            return;
          } catch (e) {
            console.error(e);
          }
        }
        
        // 기본 모의 에피소드 데이터 초기화
        const initialEpisodes: Episode[] = [
          {
            id: '11111111-1111-1111-1111-111111111111',
            projectId: selectedProject.id,
            title: '제 1화: 깨어난 별빛',
            content: '별빛이 어둠 속에서 깨어났다. 하늘을 가로지르는 차가운 성광(星光) 아래, 소년은 긴 잠에서 깨어났다. 주위는 온통 고요했고, 오직 바람만이 나뭇잎을 흔드는 스산한 소리만이 숲속을 채우고 있었다.\n\n"여기는 어디지?"\n\n소년은 자신의 손을 바라보았다. 검푸른 별빛의 마력이 은은하게 맴돌고 있었다.',
            charCount: 125,
            updatedAt: new Date().toISOString(),
          },
          {
            id: '22222222-2222-2222-2222-222222222222',
            projectId: selectedProject.id,
            title: '제 2화: 위험한 의뢰',
            content: '주점 구석에서 조용히 술을 마시던 유진에게 검은 망토의 사내가 다가왔다. 사내는 탁자 위에 낡은 양가죽 지도를 내려놓으며 나지막한 목소리로 말했다.\n\n"그림자 숲의 중심부로 안내해주게. 대가는 넉넉히 지불하지."\n\n그림자 숲. 그곳은 살아서 돌아온 자가 없다는 죽음의 땅이었다.',
            charCount: 135,
            updatedAt: new Date().toISOString(),
          },
          {
            id: '33333333-3333-3333-3333-333333333333',
            projectId: selectedProject.id,
            title: '제 3화: 그림자 숲의 정체',
            content: '그림자 숲의 입구는 거대한 괴물의 아가리처럼 아가리를 벌리고 있었다. 안개는 한 치 앞도 내다볼 수 없을 정도로 짙었고, 나무들은 기괴하게 비틀린 채 하늘을 가리고 있었다.\n\n"정말 괜찮겠나?"\n\n사내가 뒤를 돌아보며 물었지만, 유진은 이미 묵묵히 첫걸음을 내딛고 있었다.',
            charCount: 134,
            updatedAt: new Date().toISOString(),
          }
        ];
        setEpisodes(initialEpisodes);
        setLayoutTree(prev => {
          const firstPanelId = findFirstPanelId(prev);
          return updatePanelState(prev, firstPanelId, { selectedEpisodeId: '11111111-1111-1111-1111-111111111111' });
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
          setLayoutTree(prev => {
            const firstPanelId = findFirstPanelId(prev);
            return updatePanelState(prev, firstPanelId, { selectedEpisodeId: dbEpisodes[0].id });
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
              setLayoutTree(prev => {
                const firstPanelId = findFirstPanelId(prev);
                return updatePanelState(prev, firstPanelId, { selectedEpisodeId: parsed[0].id });
              });
            }
          } else {
            // DB 및 로컬 모두 비었을 때 초기 mock 탑재
            const initialEpisodes: Episode[] = [
              {
                id: crypto.randomUUID(),
                projectId: selectedProject.id,
                title: '제 1화: 깨어난 별빛',
                content: '별빛이 어둠 속에서 깨어났다. 하늘을 가로지르는 차가운 성광(星光) 아래, 소년은 긴 잠에서 깨어났다. 주위는 온통 고요했고, 오직 바람만이 나뭇잎을 흔드는 스산한 소리만이 숲속을 채우고 있었다.\n\n"여기는 어디지?"\n\n소년은 자신의 손을 바라보았다. 검푸른 별빛의 마력이 은은하게 맴돌고 있었다.',
                charCount: 125,
                updatedAt: new Date().toISOString(),
              }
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
              setLayoutTree(prev => {
                const firstPanelId = findFirstPanelId(prev);
                return updatePanelState(prev, firstPanelId, { selectedEpisodeId: parsed[0].id });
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

            if (error) {
              // 확장 컬럼 마이그레이션 전 환경에서는 기본 컬럼으로 폴백 재시도
              const { error: fallbackErr } = await supabase
                .from('episodes')
                .upsert(baseUpsertData);
              if (fallbackErr) throw fallbackErr;
            }
          } else {
            const { error } = await supabase
              .from('episodes')
              .delete()
              .eq('project_id', selectedProject.id);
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
      setRelationNodes([]);
      return;
    }

    const loadNodes = async () => {
      const nodesKey = `novelflow_nodes_${selectedProject.id}`;
      const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');

      if (isGuest) {
        const saved = localStorage.getItem(nodesKey);
        if (saved) {
          try {
            setRelationNodes(JSON.parse(saved));
          } catch (e) {
            console.error(e);
          }
        } else {
          // 기본 mock 캐릭터 노드 3개 적재
          const initialNodes: Node[] = [
            { id: '1', name: '유진 (주인공)', x: 100, y: 150, color: '#5E6AD2' },
            { id: '2', name: '라비 (조연)', x: 260, y: 80, color: '#2ECC71' },
            { id: '3', name: '벨리알 (악역)', x: 420, y: 220, color: '#E2487A' },
          ];
          setRelationNodes(initialNodes);
          localStorage.setItem(nodesKey, JSON.stringify(initialNodes));
        }
        return;
      }

      // 로그인된 정규 유저의 경우 Supabase DB 연동
      try {
        const { data, error } = await supabase
          .from('nodes')
          .select('*')
          .eq('project_id', selectedProject.id);

        if (error) throw error;

        if (data && data.length > 0) {
          const dbNodes: Node[] = data.map(d => ({
            id: d.id,
            name: d.name,
            x: d.x,
            y: d.y,
            color: d.color
          }));
          setRelationNodes(dbNodes);
          localStorage.setItem(nodesKey, JSON.stringify(dbNodes));
        } else {
          // DB가 비어있는 경우 로컬스토리지 복구 또는 기본 노드 생성
          const saved = localStorage.getItem(nodesKey);
          let nodesToUpsert: Node[] = [];
          if (saved) {
            nodesToUpsert = JSON.parse(saved);
          } else {
            nodesToUpsert = [
              { id: crypto.randomUUID(), name: '유진 (주인공)', x: 100, y: 150, color: '#5E6AD2' },
              { id: crypto.randomUUID(), name: '라비 (조연)', x: 260, y: 80, color: '#2ECC71' },
              { id: crypto.randomUUID(), name: '벨리알 (악역)', x: 420, y: 220, color: '#E2487A' },
            ];
          }
          setRelationNodes(nodesToUpsert);
          localStorage.setItem(nodesKey, JSON.stringify(nodesToUpsert));

          const upsertData = nodesToUpsert.map(n => ({
            id: n.id.startsWith('node-') || n.id === '1' || n.id === '2' || n.id === '3' ? crypto.randomUUID() : n.id,
            project_id: selectedProject.id,
            name: n.name,
            x: n.x,
            y: n.y,
            color: n.color
          }));
          await supabase.from('nodes').upsert(upsertData);
        }
      } catch (err) {
        console.error('Failed to load nodes from Supabase, fallback:', err);
        const saved = localStorage.getItem(nodesKey);
        if (saved) {
          try {
            setRelationNodes(JSON.parse(saved));
          } catch (e) {
            console.error(e);
          }
        }
      }
    };

    loadNodes();
  }, [selectedProject, user]);

  // 인물 관계도 노드 데이터 변경 시 자동 저장 (디바운스)
  useEffect(() => {
    if (!selectedProject) return;
    
    const timer = setTimeout(async () => {
      const nodesKey = `novelflow_nodes_${selectedProject.id}`;
      localStorage.setItem(nodesKey, JSON.stringify(relationNodes));

      const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');
      if (!isGuest && relationNodes.length > 0) {
        try {
          const upsertData = relationNodes.map(n => ({
            id: n.id.startsWith('node-') || n.id === '1' || n.id === '2' || n.id === '3' ? crypto.randomUUID() : n.id,
            project_id: selectedProject.id,
            name: n.name,
            x: n.x,
            y: n.y,
            color: n.color
          }));
          const { error } = await supabase
            .from('nodes')
            .upsert(upsertData);
          if (error) throw error;
        } catch (err) {
          console.error('Failed to sync nodes to Supabase:', err);
        }
      }
    }, 1500);

    return () => clearTimeout(timer);
  }, [relationNodes, selectedProject, user]);

  const ensureUUID = (id: string) => {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i.test(id);
    return isUuid ? id : crypto.randomUUID();
  };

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
          // 기본 mock 복선 데이터 1개 적재
          const initialFs: Foreshadowing[] = [
            {
              id: crypto.randomUUID(),
              projectId: selectedProject.id,
              title: '황금 열쇠의 비밀 복선',
              description: '제 10화에 등장한 황금 열쇠 복선이 설정되었습니다. 목표 회수 시점: 제 50화',
              createdChapter: 10,
              targetChapter: 50,
              isResolved: false,
              createdAt: new Date().toISOString()
            }
          ];
          setForeshadowings(initialFs);
          localStorage.setItem(fsKey, JSON.stringify(initialFs));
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

  // 아카이브 데이터 로드 (Supabase DB 연동 + LocalStorage 폴백)
  useEffect(() => {
    if (!selectedProject) {
      setArchiveItems([]);
      return;
    }

    const loadArchives = async () => {
      const archiveKey = `novelflow_archives_${selectedProject.id}`;
      const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');

      if (isGuest) {
        const saved = localStorage.getItem(archiveKey);
        if (saved) {
          try {
            setArchiveItems(JSON.parse(saved));
            return;
          } catch (e) {
            console.error(e);
          }
        }
        // 기본 mock 아카이브 데이터 적재 (전체 카테고리 포함)
        const initialArchives: ArchiveItem[] = [
          {
            id: 'arch-mock-1',
            projectId: selectedProject.id,
            name: '유진 (주인공)',
            category: 'character',
            summary: '성광 마력을 각성한 성기사의 후예',
            description: '숲속에서 자라난 소년으로, 정체불명의 성광 마력을 다룰 수 있다. 성격은 냉철하면서도 동료에 대한 정의감이 깊다.',
            tags: ['주인공', '마법사', '성광'],
            attributes: [
              { key: '나이', value: '18세' },
              { key: '신분', value: '기사 지망생' }
            ],
            characterMeta: {
              aliases: ['유진'],
              birthYear: 914,
              currentSummary:
                '숲속에서 성광 마력을 각성한 뒤 주점에서 안내 의뢰를 수락하여 현재 그림자 숲 입구에 진입함.',
            },
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          {
            id: 'arch-mock-2',
            projectId: selectedProject.id,
            name: '별빛의 검',
            category: 'equipment',
            summary: '고대 성광 마력이 깃든 보구 검',
            description: '밤하늘의 별빛을 모아 단조한 전설급 보구. 어둠 속성 마수에 대해 강력한 극성 상성을 가진다.',
            tags: ['전설급', '무기', '보구'],
            attributes: [
              { key: '등급', value: '전설' },
              { key: '소유자', value: '유진' }
            ],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          {
            id: 'arch-mock-3',
            projectId: selectedProject.id,
            name: '그림자 숲',
            category: 'location',
            summary: '살아서 돌아온 자가 없다는 죽음의 땅',
            description: '항상 짙은 안개와 기괴하게 꼬인 수목으로 둘러싸여 있는 금단의 영역. 미지의 마수들이 서식한다.',
            tags: ['금지구역', '위험지대', '던전'],
            attributes: [
              { key: '위험도', value: 'S랭크' }
            ],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          {
            id: 'arch-mock-4',
            projectId: selectedProject.id,
            name: '성광의 영역',
            category: 'skill',
            summary: '주변 대지를 정화하고 아군을 보호하는 고위 마법',
            description: '반경 50m 이내의 모든 어둠 속성 상해를 무효화하고 아군의 마력을 소폭 회복시키는 릴리즈 스킬.',
            tags: ['성광', '결계', '치유'],
            attributes: [
              { key: '소모마력', value: '500 MP' },
              { key: '시전시간', value: '3초' }
            ],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          {
            id: 'arch-mock-5',
            projectId: selectedProject.id,
            name: '아카샤 서판',
            category: 'etc',
            summary: '고대 문명이 남긴 미지의 지식 기록체',
            description: '해석할 수 없는 고대 문자가 새겨져 있는 미지의 서판. 특정 별자리가 겹칠 때 반응한다.',
            tags: ['고대유물', '비급', '미스터리'],
            attributes: [
              { key: '발견장소', value: '그림자 숲 지하' }
            ],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          }
        ];
        setArchiveItems(initialArchives);
        localStorage.setItem(archiveKey, JSON.stringify(initialArchives));
        return;
      }

      // 로그인 정규 사용자의 경우 Supabase DB 연동
      try {
        const { data, error } = await supabase
          .from('archives')
          .select('*')
          .eq('project_id', selectedProject.id)
          .order('updated_at', { ascending: false });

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
              tags: d.tags || [],
              attributes: d.attributes || [],
              characterMeta: hasDbMeta ? d.character_meta : localBackup?.characterMeta,
              createdAt: d.created_at,
              updatedAt: d.updated_at,
            };
          });
          setArchiveItems(dbArchives);
          localStorage.setItem(archiveKey, JSON.stringify(dbArchives));
        } else {
          const saved = localStorage.getItem(archiveKey);
          if (saved) {
            setArchiveItems(JSON.parse(saved));
          }
        }
      } catch (err) {
        console.error('Failed to load archives from Supabase, fallback to local:', err);
        const saved = localStorage.getItem(archiveKey);
        if (saved) {
          try {
            setArchiveItems(JSON.parse(saved));
          } catch (e) {
            console.error(e);
          }
        }
      }
    };

    loadArchives();
  }, [selectedProject, user]);

  // 아카이브 데이터 변경 시 자동 저장 (디바운스 + Supabase DB sync)
  useEffect(() => {
    if (!selectedProject) return;

    const timer = setTimeout(async () => {
      const archiveKey = `novelflow_archives_${selectedProject.id}`;
      localStorage.setItem(archiveKey, JSON.stringify(archiveItems));

      const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');
      if (!isGuest && archiveItems.length > 0) {
        try {
          const baseUpsertData = archiveItems.map(a => ({
            id: a.id.startsWith('arch-mock-') ? crypto.randomUUID() : a.id,
            project_id: selectedProject.id,
            name: a.name,
            category: a.category,
            summary: a.summary,
            description: a.description,
            tags: a.tags,
            attributes: a.attributes,
            created_at: a.createdAt,
            updated_at: a.updatedAt
          }));

          const extendedUpsertData = archiveItems.map((a, idx) => ({
            ...baseUpsertData[idx],
            character_meta: a.characterMeta || {},
          }));

          const { error } = await supabase
            .from('archives')
            .upsert(extendedUpsertData);

          if (error) {
            const { error: fallbackErr } = await supabase
              .from('archives')
              .upsert(baseUpsertData);
            if (fallbackErr) throw fallbackErr;
          }
        } catch (err) {
          console.error('Failed to sync archives to Supabase:', err);
        }
      }
    }, 1500);

    return () => clearTimeout(timer);
  }, [archiveItems, selectedProject, user]);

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

    const buildMockHistoryLogs = (projId: string): CharacterHistoryLog[] => {
      if (projId !== 'mock-p1') return [];
      const nowIso = new Date().toISOString();
      return [
        {
          id: 'hist-mock-1',
          projectId: projId,
          characterId: 'arch-mock-1',
          episodeId: '11111111-1111-1111-1111-111111111111',
          chapterOrder: 1,
          episodeTitleSnapshot: '제 1화: 깨어난 별빛',
          storyYear: 932,
          eventTitle: '고대 성광 마력 각성',
          description:
            '숲속 공터에서 깨어나며 손끝에 맴도는 검푸른 별빛의 성광 마력을 처음으로 자각하고 몸을 추스름.',
          quoteSnippet: '소년은 자신의 손을 바라보았다. 검푸른 별빛의 마력이 은은하게 맴돌고 있었다.',
          source: 'manual',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'hist-mock-2',
          projectId: projId,
          characterId: 'arch-mock-1',
          episodeId: '22222222-2222-2222-2222-222222222222',
          chapterOrder: 2,
          episodeTitleSnapshot: '제 2화: 위험한 의뢰',
          storyYear: 932,
          eventTitle: '그림자 숲 중심부 안내 의뢰 수락',
          description:
            '주점에서 검은 망토의 사내로부터 양가죽 지도를 건네받고 중심부 안내 의뢰를 수락하여 그림자 숲 입구로 원정을 시작함.',
          quoteSnippet: '주점 구석에서 조용히 술을 마시던 유진에게 검은 망토의 사내가 다가왔다.',
          source: 'manual',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'hist-mock-3',
          projectId: projId,
          characterId: 'arch-mock-3',
          episodeId: '33333333-3333-3333-3333-333333333333',
          chapterOrder: 3,
          episodeTitleSnapshot: '제 3화: 그림자 숲의 정체',
          storyYear: 932,
          eventTitle: '그림자 숲 외곽 안개 지대 진입',
          description: '한 치 앞도 보이지 않는 짙은 안개와 기괴하게 비틀린 수목 사이로 유진 일행의 첫 원정 발걸음이 시작됨.',
          quoteSnippet: '그림자 숲의 입구는 거대한 괴물의 아가리처럼 아가리를 벌리고 있었다.',
          source: 'manual',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ];
    };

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
        const initialLogs = buildMockHistoryLogs(selectedProject.id);
        if (!isCancelled) {
          setCharacterHistoryLogs(initialLogs);
          localStorage.setItem(historyKey, JSON.stringify(initialLogs));
          loadedHistoryProjectIdRef.current = selectedProject.id;
        }
        return;
      }

      try {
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
        } else {
          const saved = localStorage.getItem(historyKey);
          if (saved) {
            setCharacterHistoryLogs(JSON.parse(saved));
          } else {
            setCharacterHistoryLogs([]);
          }
        }
      } catch {
        if (isCancelled) return;
        // character_history_logs 테이블 미생성 환경에서도 로컬스토리지로 무중단 폴백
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

  // 캐릭터 활동 연대기 변경 시 로컬스토리지 즉시 저장 + Supabase 디바운스 동기화
  useEffect(() => {
    if (!selectedProject || loadedHistoryProjectIdRef.current !== selectedProject.id) return;

    const historyKey = `novelflow_char_history_${selectedProject.id}`;
    localStorage.setItem(historyKey, JSON.stringify(characterHistoryLogs));

    const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');
    if (isGuest) return;

    const timer = setTimeout(async () => {
      try {
        if (characterHistoryLogs.length > 0) {
          const upsertData = characterHistoryLogs.map(log => ({
            id: ensureUUID(log.id),
            project_id: selectedProject.id,
            character_id: log.characterId,
            episode_id: log.episodeId && /^[0-9a-f-]{36}$/i.test(log.episodeId) ? log.episodeId : null,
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
      } catch {
        // 테이블 미적용 시에도 로컬스토리지 보존으로 에러 전파 차단
      }
    }, 600);

    return () => clearTimeout(timer);
  }, [characterHistoryLogs, selectedProject, user]);

  // 설정 오류·모순 경고 무시(예외) 규칙 로드 (LocalStorage 우선 + 선택적 Supabase 동기화)
  useEffect(() => {
    if (!selectedProject) {
      loadedIgnoredRulesProjectIdRef.current = null;
      setIgnoredConsistencyRules([]);
      return;
    }

    loadedIgnoredRulesProjectIdRef.current = null;
    const ignoreKey = `novelflow_ignored_consistency_${selectedProject.id}`;
    const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');
    let isCancelled = false;

    const loadIgnoredRules = async () => {
      if (isGuest) {
        try {
          const saved = localStorage.getItem(ignoreKey);
          if (!isCancelled) {
            setIgnoredConsistencyRules(saved ? (JSON.parse(saved) as IgnoredConsistencyRule[]) : []);
            loadedIgnoredRulesProjectIdRef.current = selectedProject.id;
          }
        } catch {
          if (!isCancelled) {
            setIgnoredConsistencyRules([]);
            loadedIgnoredRulesProjectIdRef.current = selectedProject.id;
          }
        }
        return;
      }

      try {
        const { data, error } = await supabase
          .from('ignored_consistency_rules')
          .select('*')
          .eq('project_id', selectedProject.id)
          .order('created_at', { ascending: true });

        if (isCancelled) return;
        if (error) throw error;

        if (data && data.length > 0) {
          const mapped: IgnoredConsistencyRule[] = data.map(d => ({
            id: d.id,
            projectId: d.project_id,
            scope: d.scope === 'entity_rule_permanent' ? 'entity_rule_permanent' : 'episode_once',
            episodeId: d.episode_id || null,
            entityId: d.entity_id || null,
            ruleType: d.rule_type,
            fingerprint: d.fingerprint || undefined,
            reasonTag: d.reason_tag || 'false_positive',
            memo: d.memo || undefined,
            createdAt: d.created_at,
          }));
          setIgnoredConsistencyRules(mapped);
          localStorage.setItem(ignoreKey, JSON.stringify(mapped));
        } else {
          const saved = localStorage.getItem(ignoreKey);
          setIgnoredConsistencyRules(saved ? (JSON.parse(saved) as IgnoredConsistencyRule[]) : []);
        }
      } catch {
        if (isCancelled) return;
        try {
          const saved = localStorage.getItem(ignoreKey);
          setIgnoredConsistencyRules(saved ? (JSON.parse(saved) as IgnoredConsistencyRule[]) : []);
        } catch {
          setIgnoredConsistencyRules([]);
        }
      } finally {
        if (!isCancelled) {
          loadedIgnoredRulesProjectIdRef.current = selectedProject.id;
        }
      }
    };

    loadIgnoredRules();
    return () => {
      isCancelled = true;
    };
  }, [selectedProject, user]);

  // 설정 오류 무시 규칙 변경 시 로컬스토리지 즉시 백업 + 선택적 Supabase 동기화
  useEffect(() => {
    if (!selectedProject || loadedIgnoredRulesProjectIdRef.current !== selectedProject.id) return;

    const ignoreKey = `novelflow_ignored_consistency_${selectedProject.id}`;
    localStorage.setItem(ignoreKey, JSON.stringify(ignoredConsistencyRules));

    const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');
    if (isGuest) return;

    const timer = setTimeout(async () => {
      try {
        if (ignoredConsistencyRules.length > 0) {
          const upsertData = ignoredConsistencyRules.map(r => ({
            id: ensureUUID(r.id),
            project_id: selectedProject.id,
            scope: r.scope,
            episode_id: r.episodeId && /^[0-9a-f-]{36}$/i.test(r.episodeId) ? r.episodeId : null,
            entity_id: r.entityId && /^[0-9a-f-]{36}$/i.test(r.entityId) ? r.entityId : null,
            rule_type: r.ruleType,
            fingerprint: r.fingerprint || null,
            reason_tag: r.reasonTag,
            memo: r.memo || '',
            created_at: r.createdAt || new Date().toISOString(),
          }));

          const { error: upsertErr } = await supabase
            .from('ignored_consistency_rules')
            .upsert(upsertData);
          if (upsertErr) throw upsertErr;

          const validIds = upsertData.map(u => u.id);
          const { data: dbRows } = await supabase
            .from('ignored_consistency_rules')
            .select('id')
            .eq('project_id', selectedProject.id);

          if (dbRows) {
            const idsToDelete = dbRows.filter(row => !validIds.includes(row.id)).map(row => row.id);
            if (idsToDelete.length > 0) {
              await supabase.from('ignored_consistency_rules').delete().in('id', idsToDelete);
            }
          }
        } else {
          await supabase.from('ignored_consistency_rules').delete().eq('project_id', selectedProject.id);
        }
      } catch {
        // 테이블 미적용 환경에서도 로컬스토리지 영속성 100% 유지
      }
    }, 600);

    return () => clearTimeout(timer);
  }, [ignoredConsistencyRules, selectedProject, user]);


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
        handleFeatureSelect('dashboard');
      }
      return;
    }

    await supabase.from('projects').delete().eq('id', id);
    setProjects(prev => prev.filter(p => p.id !== id));
    if (selectedProject?.id === id) {
      setSelectedProject(null);
      handleFeatureSelect('dashboard');
    }
  };

  // 프로젝트 이름 및 설명 수정
  const handleUpdateProjectDetails = async (newName: string, newDescription: string) => {
    if (!selectedProject) return;
    const updatedFields = { name: newName, description: newDescription };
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
        onBackToProjects={() => { setSelectedProject(null); handleFeatureSelect('dashboard'); }}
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
                  notes={notes}
                  setNotes={setNotes}
                  saveStatus={saveStatus}
                  setSaveStatus={setSaveStatus}
                  onUpdateProjectDetails={handleUpdateProjectDetails}
                  isDark={isDark}
                  themeMode={themeMode}
                  targetWordCount={targetWordCount}
                  setTargetWordCount={setTargetWordCount}
                  archiveItems={archiveItems}
                  setArchiveItems={setArchiveItems}
                  characterHistoryLogs={characterHistoryLogs}
                  setCharacterHistoryLogs={setCharacterHistoryLogs}
                  chronologyConfig={chronologyConfig}
                  onChronologyConfigChange={handleChronologyConfigChange}
                  ignoredConsistencyRules={ignoredConsistencyRules}
                  setIgnoredConsistencyRules={setIgnoredConsistencyRules}
                />
              </div>
            </div>
          ) : (
            <>
              {activeFeature === 'info' ? (
                <InfoPage themeMode={themeMode} onClose={() => handleFeatureSelect('dashboard')} />
              ) : (
                <>
                  <div className={`px-8 py-5 border-b flex items-center justify-between shrink-0 ${isDark ? 'border-white/[0.06]' : 'border-black/[0.06]'}`}>
                    <div>
                      <h1 className={`font-heading font-bold text-xl ${isDark ? 'text-white' : 'text-[#121316]'}`}>내 프로젝트</h1>
                      <p className={`text-xs mt-0.5 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                        {loadingProjects ? '불러오는 중...' : `총 ${projects.length}개의 프로젝트`}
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
                              onClick={() => { setSelectedProject(project); handleFeatureSelect('dashboard'); }}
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
    </div>
  );
}
