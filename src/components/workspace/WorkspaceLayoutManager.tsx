import { useState, useRef, useEffect, Suspense } from 'react';
import { Columns, Rows, X, Plus, ChevronDown } from 'lucide-react';
import { Group as PanelGroup, Panel, Separator as PanelResizeHandle } from 'react-resizable-panels';
import type { LayoutNode, PanelNode } from './layoutUtils';
import { getAllPanels } from './layoutUtils';
import type {
  Project,
  Episode,
  Node,
  Foreshadowing,
  ArchiveItem,
  CharacterHistoryLog,
  ProjectChronologyConfig,
} from './types';
import ErrorBoundary from '../ErrorBoundary';
import { lazyWithRetry } from '../../lib/lazyWithRetry';

// Import modular components (집필실 외 대형 모듈은 lazyWithRetry로 코드 분할 + 오프라인 재시도 복구)
import WritingSpace from './WritingSpace';

const NamingEngineHub = lazyWithRetry(() => import('./naming/NamingEngineHub'));
const RelationsMap = lazyWithRetry(() => import('./RelationsMap'));
const WorldMap = lazyWithRetry(() => import('./WorldMap'));
const ArchiveManager = lazyWithRetry(() => import('./ArchiveManager'));
const InfoPage = lazyWithRetry(() => import('../../pages/InfoPage'));

const FEATURE_LABELS: { [key: string]: string } = {
  editor: '집필실',
  archive: '아카이브',
  history: '아카이브',
  naming: '작명 엔진',
  relations: '인물 관계도',
  worldmap: '세계관 지도',
  info: '서비스 정보',
};

function PanelLoadingFallback({ isDark }: { isDark: boolean }) {
  return (
    <div
      className={`flex-1 w-full h-full flex items-center justify-center text-xs font-medium ${
        isDark ? 'bg-[#0F1012] text-gray-400' : 'bg-[#F0F0F3] text-gray-600'
      }`}
    >
      모듈을 불러오는 중...
    </div>
  );
}

interface WorkspaceLayoutManagerProps {
  layoutTree: LayoutNode;
  focusedPanelId: string;
  onFocus: (panelId: string) => void;
  onSplit: (panelId: string, direction: 'row' | 'col', position: 'first' | 'second') => void;
  onClose: (panelId: string) => void;
  onRatioChange: (splitId: string, ratio: number) => void;
  onUpdatePanelState: (panelId: string, updates: Partial<Omit<PanelNode, 'type' | 'id'>>) => void;

  // Shared state props from WorkspacePage
  selectedProject: Project;
  setSelectedProject: (p: Project | null) => void;
  episodes: Episode[];
  setEpisodes: React.Dispatch<React.SetStateAction<Episode[]>>;
  trashEpisodes?: Episode[];
  setTrashEpisodes?: React.Dispatch<React.SetStateAction<Episode[]>>;
  editorSaveStatus: 'saved' | 'saving' | 'error';
  editorSaveError?: string | null;
  onRetryEpisodeSave?: () => void;
  onEnsureEpisodesPersisted?: (episodeIds?: string[]) => Promise<boolean>;
  onEpisodesSoftDeleted?: (deletedIds: string[]) => void;
  onEpisodesRestored?: (restoredEpisodes: Episode[]) => void;
  relationNodes: Node[];
  setRelationNodes: React.Dispatch<React.SetStateAction<Node[]>>;
  foreshadowings: Foreshadowing[];
  setForeshadowings: React.Dispatch<React.SetStateAction<Foreshadowing[]>>;
  archiveItems: ArchiveItem[];
  setArchiveItems: React.Dispatch<React.SetStateAction<ArchiveItem[]>>;
  characterHistoryLogs?: CharacterHistoryLog[];
  setCharacterHistoryLogs?: React.Dispatch<React.SetStateAction<CharacterHistoryLog[]>>;
  chronologyConfig?: ProjectChronologyConfig;
  onChronologyConfigChange?: (config: ProjectChronologyConfig) => void;
  isDark: boolean;
  themeMode: 'dark' | 'light';
  targetWordCount: number;
  onTargetWordCountChange?: (nextCount: number) => void;
}

export default function WorkspaceLayoutManager(props: WorkspaceLayoutManagerProps) {
  const { layoutTree } = props;

  // 패널이 1개 초과인지 확인하여 닫기 버튼 활성화 여부 결정 + 동일 회차 Split View 중복 열림 집계
  const allPanels = getAllPanels(layoutTree);
  const showCloseButton = allPanels.length > 1;
  const sharedEpisodeCountMap: { [id: string]: number } = {};
  allPanels.forEach(p => {
    if (p.activeFeature === 'editor' && p.selectedEpisodeId) {
      sharedEpisodeCountMap[p.selectedEpisodeId] =
        (sharedEpisodeCountMap[p.selectedEpisodeId] || 0) + 1;
    }
  });

  return (
    <div className="w-full h-full flex overflow-hidden relative select-none">
      <LayoutNodeRenderer
        node={layoutTree}
        showCloseButton={showCloseButton}
        sharedEpisodeCountMap={sharedEpisodeCountMap}
        {...props}
      />
    </div>
  );
}

interface LayoutNodeRendererProps extends WorkspaceLayoutManagerProps {
  node: LayoutNode;
  showCloseButton: boolean;
  sharedEpisodeCountMap: { [id: string]: number };
}

function LayoutNodeRenderer(props: LayoutNodeRendererProps) {
  const { node, onRatioChange } = props;

  if (node.type === 'split') {
    const direction = node.direction;

    return (
      <PanelGroup
        key={node.id}
        id={node.id}
        orientation={direction === 'row' ? 'horizontal' : 'vertical'}
        className="w-full h-full"
      >
        <Panel
          id={`${node.id}-child-0`}
          defaultSize={node.ratio}
          minSize={15}
          onResize={(size) => {
            const numSize = typeof size === 'number' ? size : size?.asPercentage;
            if (typeof numSize === 'number' && Math.abs(node.ratio - numSize) > 0.5) {
              onRatioChange(node.id, numSize);
            }
          }}
          className="overflow-hidden flex relative"
        >
          <LayoutNodeRenderer {...props} node={node.children[0]} />
        </Panel>

        <PanelResizeHandle
          className={`relative z-20 shrink-0 select-none transition-colors duration-150 hover:bg-[#5E6AD2]/50 ${
            direction === 'row' ? 'w-1.5 cursor-col-resize' : 'h-1.5 cursor-row-resize'
          } ${props.isDark ? 'bg-white/[0.04]' : 'bg-black/[0.04]'}`}
        />

        <Panel
          id={`${node.id}-child-1`}
          defaultSize={100 - node.ratio}
          minSize={15}
          className="overflow-hidden flex relative"
        >
          <LayoutNodeRenderer {...props} node={node.children[1]} />
        </Panel>
      </PanelGroup>
    );
  }

  return <PanelRenderer panel={node} {...props} />;
}

interface PanelRendererProps extends WorkspaceLayoutManagerProps {
  panel: PanelNode;
  showCloseButton: boolean;
  sharedEpisodeCountMap: { [id: string]: number };
}

function PanelRenderer(props: PanelRendererProps) {
  const {
    panel,
    focusedPanelId,
    onFocus,
    onSplit,
    onClose,
    onUpdatePanelState,
    selectedProject,
    setSelectedProject,
    episodes,
    setEpisodes,
    trashEpisodes,
    setTrashEpisodes,
    editorSaveStatus,
    editorSaveError,
    onRetryEpisodeSave,
    onEnsureEpisodesPersisted,
    onEpisodesSoftDeleted,
    onEpisodesRestored,
    relationNodes,
    setRelationNodes,
    foreshadowings,
    setForeshadowings,
    archiveItems,
    setArchiveItems,
    characterHistoryLogs,
    setCharacterHistoryLogs,
    chronologyConfig,
    onChronologyConfigChange,
    isDark,
    themeMode,
    showCloseButton,
    sharedEpisodeCountMap,
    targetWordCount,
    onTargetWordCountChange,
  } = props;

  const isFocused = focusedPanelId === panel.id;
  const [showSplitDropdown, setShowSplitDropdown] = useState(false);
  const [characterJumpTarget, setCharacterJumpTarget] = useState<{
    characterId: string;
    tab?: 'profile' | 'timeline';
  } | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // 드롭다운 외부 클릭 시 닫기
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as HTMLDivElement)) {
        setShowSplitDropdown(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // 패널 포커스 전파
  const handlePanelClick = () => {
    if (!isFocused) {
      onFocus(panel.id);
    }
  };

  // 패널 제목 가져오기
  const getPanelTitle = (): string => {
    switch (panel.activeFeature) {
      case 'archive':
      case 'history':
        return '아카이브';
      case 'naming':
        return 'AI 작명 엔진';
      case 'relations':
        return '캐릭터 관계 캔버스';

      case 'worldmap':
        return '세계관 지도';
      case 'info':
        return '정보';
      case 'editor':
        if (panel.selectedEpisodeId) {
          const ep = episodes.find((e) => e.id === panel.selectedEpisodeId);
          return ep ? `집필실 - ${ep.title}` : '집필실';
        }
        return '집필실';
      default:
        return '작업 화면';
    }
  };

  // 개별 패널 단위의 setSelectedEpisodeId 전달용 래퍼 함수
  const handleSetSelectedEpisodeId = (id: string | null) => {
    onUpdatePanelState(panel.id, {
      activeFeature: 'editor',
      selectedEpisodeId: id,
    });
  };

  // 개별 패널 단위의 setActiveFeature 전달용 래퍼 함수
  const handleSetActiveFeature = (feat: string) => {
    onUpdatePanelState(panel.id, {
      activeFeature: feat,
    });
  };

  return (
    <div
      onClick={handlePanelClick}
      className={`flex-1 flex flex-col h-full overflow-hidden transition-all duration-200 ${
        isFocused && showCloseButton
          ? isDark
            ? 'border-2 border-[#5E6AD2]'
            : 'border-2 border-[#5E6AD2]'
          : isDark
          ? 'border border-white/[0.04]'
          : 'border border-black/[0.04]'
      }`}
    >
      {/* 패널 헤더 바 */}
      <div
        className={`relative z-50 flex items-center justify-between px-4 py-2 border-b select-none shrink-0 transition-colors duration-150 ${
          isFocused && showCloseButton
            ? isDark
              ? 'bg-[#18191E] border-white/[0.08]'
              : 'bg-[#ECECF0] border-black/[0.08]'
            : isDark
            ? 'bg-[#0E0F12] border-white/[0.04]'
            : 'bg-[#F4F4F6] border-black/[0.04]'
        }`}
      >
        {/* 좌측 패널 정보 (#3: 작품명 상단 헤더 고정 표시 + 현재 기능/회차) */}
        <div className="flex items-center gap-2 min-w-0 flex-1 pr-2">
          <div
            className={`w-1.5 h-1.5 rounded-full shrink-0 transition-colors ${
              isFocused && showCloseButton ? 'bg-[#5E6AD2] shadow-[0_0_8px_#5E6AD2]' : 'bg-transparent'
            }`}
          />
          <span
            title={selectedProject.name}
            className={`text-xs font-bold tracking-wide truncate max-w-[160px] sm:max-w-[240px] shrink-0 ${
              isDark ? 'text-white' : 'text-[#121316]'
            }`}
          >
            {selectedProject.name}
          </span>
          <span
            aria-hidden="true"
            className={`text-[11px] shrink-0 ${isDark ? 'text-white/25' : 'text-black/25'}`}
          >
            /
          </span>
          <span
            className={`text-xs font-semibold tracking-wide truncate ${
              isFocused && showCloseButton
                ? isDark
                  ? 'text-[#E4E4E7] font-bold'
                  : 'text-[#121316] font-bold'
                : isDark
                ? 'text-[#A1A1AA]'
                : 'text-[#55555A]'
            }`}
          >
            {getPanelTitle()}
          </span>
        </div>

        {/* 우측 컨트롤 도구 */}
        <div className="flex items-center gap-1.5 shrink-0">
          {/* 분할 드롭다운 */}
          <div className="relative shrink-0" ref={dropdownRef}>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handlePanelClick();
                setShowSplitDropdown(!showSplitDropdown);
              }}
              title="화면 분할"
              className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold border whitespace-nowrap shrink-0 transition-all duration-150 ${
                isDark
                  ? 'border-white/[0.06] bg-white/[0.02] text-[#A1A1AA] hover:bg-white/[0.08] hover:text-white'
                  : 'border-black/[0.06] bg-black/[0.01] text-[#55555A] hover:bg-black/[0.05] hover:text-black'
              }`}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>분할</span>
              <ChevronDown className="w-3 h-3 opacity-60" />
            </button>

            {showSplitDropdown && (
              <div
                className={`absolute right-0 mt-1.5 w-36 rounded-xl border p-1 shadow-xl z-50 animate-in fade-in slide-in-from-top-2 duration-150 ${
                  isDark
                    ? 'bg-[#111215]/95 border-white/[0.08] text-gray-200 backdrop-blur-md shadow-black/80'
                    : 'bg-white/95 border-black/[0.08] text-gray-800 backdrop-blur-md shadow-black/10'
                }`}
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSplit(panel.id, 'row', 'second');
                    setShowSplitDropdown(false);
                  }}
                  className={`w-full flex items-center gap-2 px-3 py-2 text-xs font-semibold rounded-lg text-left transition-colors duration-150 ${
                    isDark ? 'hover:bg-white/[0.06] hover:text-white' : 'hover:bg-black/[0.05] hover:text-black'
                  }`}
                >
                  <Columns className="w-3.5 h-3.5" />
                  <span>우측 분할</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSplit(panel.id, 'col', 'second');
                    setShowSplitDropdown(false);
                  }}
                  className={`w-full flex items-center gap-2 px-3 py-2 text-xs font-semibold rounded-lg text-left transition-colors duration-150 ${
                    isDark ? 'hover:bg-white/[0.06] hover:text-white' : 'hover:bg-black/[0.05] hover:text-black'
                  }`}
                >
                  <Rows className="w-3.5 h-3.5" />
                  <span>하단 분할</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSplit(panel.id, 'row', 'first');
                    setShowSplitDropdown(false);
                  }}
                  className={`w-full flex items-center gap-2 px-3 py-2 text-xs font-semibold rounded-lg text-left transition-colors duration-150 ${
                    isDark ? 'hover:bg-white/[0.06] hover:text-white' : 'hover:bg-black/[0.05] hover:text-black'
                  }`}
                >
                  <Columns className="w-3.5 h-3.5 rotate-180" />
                  <span>좌측 분할</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSplit(panel.id, 'col', 'first');
                    setShowSplitDropdown(false);
                  }}
                  className={`w-full flex items-center gap-2 px-3 py-2 text-xs font-semibold rounded-lg text-left transition-colors duration-150 ${
                    isDark ? 'hover:bg-white/[0.06] hover:text-white' : 'hover:bg-black/[0.05] hover:text-black'
                  }`}
                >
                  <Rows className="w-3.5 h-3.5 rotate-180" />
                  <span>상단 분할</span>
                </button>
              </div>
            )}
          </div>

          {/* 닫기 버튼 */}
          {showCloseButton && (
            <button
              type="button"
              aria-label="화면 닫기"
              onClick={(e) => {
                e.stopPropagation();
                onClose(panel.id);
              }}
              title="화면 닫기"
              className={`p-1 rounded-lg border transition-all duration-150 ${
                isDark
                  ? 'border-white/[0.06] bg-white/[0.02] text-[#A1A1AA] hover:bg-red-950/30 hover:text-red-400 hover:border-red-900/30'
                  : 'border-black/[0.06] bg-black/[0.01] text-[#55555A] hover:bg-red-50 hover:text-red-500 hover:border-red-200'
              }`}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* 패널 내부 컨텐츠 영역 */}
      <div className="flex-1 flex flex-col overflow-hidden relative select-text" onClick={handlePanelClick}>
        <ErrorBoundary
          key={`${panel.id}:${panel.activeFeature}:${selectedProject.id}`}
          scopeLabel={FEATURE_LABELS[panel.activeFeature] || '작업 패널'}
          isDark={isDark}
        >
          <Suspense fallback={<PanelLoadingFallback isDark={isDark} />}>
            {panel.activeFeature === 'editor' && (
              <WritingSpace
                selectedProject={selectedProject}
                setSelectedProject={setSelectedProject}
                setActiveFeature={handleSetActiveFeature}
                episodes={episodes}
                setEpisodes={setEpisodes}
                trashEpisodes={trashEpisodes}
                setTrashEpisodes={setTrashEpisodes}
                selectedEpisodeId={panel.selectedEpisodeId}
                setSelectedEpisodeId={handleSetSelectedEpisodeId}
                editorSaveStatus={editorSaveStatus}
                editorSaveError={editorSaveError}
                onRetryEpisodeSave={onRetryEpisodeSave}
                onEnsureEpisodesPersisted={onEnsureEpisodesPersisted}
                onEpisodesSoftDeleted={onEpisodesSoftDeleted}
                onEpisodesRestored={onEpisodesRestored}
                relationNodes={relationNodes}
                isDark={isDark}
                targetWordCount={targetWordCount}
                onTargetWordCountChange={onTargetWordCountChange}
                foreshadowings={foreshadowings}
                setForeshadowings={setForeshadowings}
                archiveItems={archiveItems}
                setArchiveItems={setArchiveItems}
                characterHistoryLogs={characterHistoryLogs}
                setCharacterHistoryLogs={setCharacterHistoryLogs}
                chronologyConfig={chronologyConfig}
                onChronologyConfigChange={onChronologyConfigChange}
                onOpenCharacterTimeline={charId => {
                  setCharacterJumpTarget({ characterId: charId, tab: 'timeline' });
                  handleSetActiveFeature('archive');
                }}
                isFocusedPanel={isFocused}
                isSharedEpisodeInSplit={Boolean(
                  panel.selectedEpisodeId &&
                    (sharedEpisodeCountMap[panel.selectedEpisodeId] || 0) > 1
                )}
              />
            )}
            {(panel.activeFeature === 'archive' || panel.activeFeature === 'history') && (
              <ArchiveManager
                isDark={isDark}
                archiveItems={archiveItems}
                setArchiveItems={setArchiveItems}
                projectId={selectedProject.id}
                relationNodes={relationNodes}
                setRelationNodes={setRelationNodes}
                characterHistoryLogs={characterHistoryLogs}
                setCharacterHistoryLogs={setCharacterHistoryLogs}
                episodes={episodes}
                chronologyConfig={chronologyConfig}
                onOpenEpisode={handleSetSelectedEpisodeId}
                initialCharacterJumpTarget={characterJumpTarget}
                onConsumeCharacterJumpTarget={() => setCharacterJumpTarget(null)}
              />
            )}
            {panel.activeFeature === 'naming' && (
              <NamingEngineHub
                isDark={isDark}
                projectId={selectedProject.id}
                archiveItems={archiveItems}
                onAddArchiveItem={(newItem: Omit<ArchiveItem, 'id' | 'createdAt' | 'updatedAt'>) => {
                  const fullItem: ArchiveItem = {
                    ...newItem,
                    id: crypto.randomUUID(),
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString()
                  };
                  setArchiveItems(prev => [fullItem, ...prev]);
                }}
              />
            )}
            {panel.activeFeature === 'relations' && (
              <RelationsMap
                isDark={isDark}
                projectId={selectedProject.id}
                relationNodes={relationNodes}
                setRelationNodes={setRelationNodes}
                archiveItems={archiveItems}
                setArchiveItems={setArchiveItems}
              />
            )}
            {panel.activeFeature === 'worldmap' && (
              <WorldMap
                isDark={isDark}
                selectedProject={selectedProject}
                episodes={episodes}
                relationNodes={relationNodes}
                foreshadowings={foreshadowings}
                archiveItems={archiveItems}
              />
            )}
            {panel.activeFeature === 'info' && (
              <InfoPage
                themeMode={themeMode}
                onClose={() => handleSetActiveFeature('editor')}
              />
            )}
          </Suspense>
        </ErrorBoundary>
      </div>
    </div>
  );
}
