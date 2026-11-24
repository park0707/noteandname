import { memo, useState, useCallback, useEffect, useMemo, useRef } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import {
  ReactFlow,
  Controls,
  Background,
  Handle,
  BaseEdge,
  EdgeLabelRenderer,
  Position,
  ConnectionMode,
  ConnectionLineType,
  MarkerType,
  applyNodeChanges,
  getBezierPath,
  useInternalNode,
} from '@xyflow/react';
import type {
  Node as FlowNode,
  Edge,
  NodeProps,
  EdgeProps,
  InternalNode,
  NodeChange,
  OnNodeDrag,
  NodeMouseHandler,
  EdgeMouseHandler,
  OnConnect,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  Plus,
  Search,
  User,
  Shield,
  MapPin,
  Zap,
  Package,
  Archive,
  FolderOpen,
  ArrowLeft,
  X,
  Check,
  Trash2,
  Link2,
  Unlink,
  Eye,
  ArrowRight,
} from 'lucide-react';
import type { Node, ArchiveItem, ArchiveCategory } from './types';

interface RelationsMapProps {
  isDark: boolean;
  projectId?: string;
  relationNodes: Node[];
  setRelationNodes: Dispatch<SetStateAction<Node[]>>;
  archiveItems?: ArchiveItem[];
  setArchiveItems?: Dispatch<SetStateAction<ArchiveItem[]>>;
}

interface RelationEdgeItem {
  id: string;
  from: string;
  to: string;
  label: string;
  color: string;
  dashed: boolean;
  directed?: boolean;
}

type RelationNodeData = {
  label: string;
  borderColor: string;
  isDark: boolean;
  isConnectMode: boolean;
};

type RelationFlowNode = FlowNode<RelationNodeData, 'relationCharacter'>;

type RelationEdgeData = {
  labelText: string;
  color: string;
  dashed: boolean;
  directed?: boolean;
  isDark: boolean;
  onSelectEdge: (edgeId: string, clientX: number, clientY: number) => void;
};

type RelationFlowEdge = Edge<RelationEdgeData, 'floatingRelation'>;

type ContextMenuView = 'main' | 'view_rel' | 'create_rel' | 'remove_rel';

interface ContextMenuState {
  nodeId: string;
  x: number;
  y: number;
  view: ContextMenuView;
}

interface EdgeEditorState {
  edgeId?: string;
  fromId: string;
  toId: string;
  x: number;
  y: number;
}

const DEFAULT_RELATION_LINKS: RelationEdgeItem[] = [
  { id: 'rel-default-1', from: '1', to: '2', label: '동료', color: '#2ECC71', dashed: false },
  { id: 'rel-default-2', from: '1', to: '3', label: '적대', color: '#E2487A', dashed: false },
];

const RELATION_PRESETS: { label: string; color: string }[] = [
  { label: '동료', color: '#2ECC71' },
  { label: '적대', color: '#E2487A' },
  { label: '가족/혈연', color: '#F59E0B' },
  { label: '연인/호감', color: '#EC4899' },
  { label: '사제/조력', color: '#38BDF8' },
  { label: '주종/계약', color: '#A855F7' },
];

const CATEGORY_MAP: Record<
  ArchiveCategory,
  {
    label: string;
    icon: typeof User;
    color: string;
    bgColor: string;
    nodeColor: string;
  }
> = {
  character: {
    label: '캐릭터',
    icon: User,
    color: 'text-indigo-400',
    bgColor: 'bg-indigo-500/10 border-indigo-500/20',
    nodeColor: '#5E6AD2',
  },
  equipment: {
    label: '장비/아이템',
    icon: Shield,
    color: 'text-amber-400',
    bgColor: 'bg-amber-500/10 border-amber-500/20',
    nodeColor: '#F59E0B',
  },
  location: {
    label: '장소/세계',
    icon: MapPin,
    color: 'text-emerald-400',
    bgColor: 'bg-emerald-500/10 border-emerald-500/20',
    nodeColor: '#10B981',
  },
  skill: {
    label: '기술/마법',
    icon: Zap,
    color: 'text-sky-400',
    bgColor: 'bg-sky-500/10 border-sky-500/20',
    nodeColor: '#0EA5E9',
  },
  etc: {
    label: '기타',
    icon: Package,
    color: 'text-purple-400',
    bgColor: 'bg-purple-500/10 border-purple-500/20',
    nodeColor: '#A855F7',
  },
};

/**
 * 두 노드 중심을 잇는 직선이 sourceNode 외곽 사각형 테두리와 만나는 교차점 및 방향(360°) 계산
 * (삼각함수 및 0 나누기 NaN 위험이 없는 Ray-Box 슬랩 교차 연산)
 */
function getNodeBorderIntersection(
  sourceNode: InternalNode,
  targetNode: InternalNode
): { x: number; y: number; position: Position } {
  const sourceWidth = sourceNode.measured.width ?? 110;
  const sourceHeight = sourceNode.measured.height ?? 38;
  const targetWidth = targetNode.measured.width ?? 110;
  const targetHeight = targetNode.measured.height ?? 38;

  const sourcePos = sourceNode.internals.positionAbsolute;
  const targetPos = targetNode.internals.positionAbsolute;

  const w1 = sourceWidth / 2;
  const h1 = sourceHeight / 2;
  const cx1 = sourcePos.x + w1;
  const cy1 = sourcePos.y + h1;

  const cx2 = targetPos.x + targetWidth / 2;
  const cy2 = targetPos.y + targetHeight / 2;

  const dx = cx2 - cx1;
  const dy = cy2 - cy1;

  if (dx === 0 && dy === 0) {
    return { x: cx1, y: cy1 - h1, position: Position.Top };
  }

  const tx = Math.abs(dx) > 0 ? w1 / Math.abs(dx) : Number.POSITIVE_INFINITY;
  const ty = Math.abs(dy) > 0 ? h1 / Math.abs(dy) : Number.POSITIVE_INFINITY;
  const t = Math.min(tx, ty);

  const x = cx1 + t * dx;
  const y = cy1 + t * dy;
  const position =
    tx < ty
      ? dx > 0
        ? Position.Right
        : Position.Left
      : dy > 0
      ? Position.Bottom
      : Position.Top;

  return { x, y, position };
}

/**
 * 커스텀 캐릭터 노드:
 * - 상·하단 하얀 점 UI 완전 배제
 * - 관계선 그리기 모드(isConnectMode) 활성화 시 카드 전체가 투명 Easy Connect 핸들로 작동
 */
const RelationCharacterNode = memo(function RelationCharacterNode({
  data,
}: NodeProps<RelationFlowNode>) {
  const fullOverlayHandleStyle = {
    position: 'absolute' as const,
    inset: 0,
    top: 0,
    left: 0,
    width: '100%',
    height: '100%',
    transform: 'none',
    borderRadius: '12px',
    opacity: 0,
    border: 'none',
    background: 'transparent',
    pointerEvents: data.isConnectMode ? ('all' as const) : ('none' as const),
    cursor: data.isConnectMode ? 'crosshair' : 'grab',
  };

  return (
    <div
      style={{
        background: data.isDark ? '#121316' : '#FFFFFF',
        color: data.isDark ? '#FFFFFF' : '#121316',
        border: `2px solid ${data.borderColor || '#5E6AD2'}`,
        borderRadius: '12px',
        fontSize: '12px',
        fontWeight: 700,
        padding: '8px 16px',
        boxShadow: data.isConnectMode
          ? `0 0 0 3px ${(data.borderColor || '#5E6AD2')}38, 0 4px 6px -1px rgb(0 0 0 / 0.15)`
          : '0 4px 6px -1px rgb(0 0 0 / 0.1)',
        textAlign: 'center',
        minWidth: '100px',
        transition: 'none',
        cursor: data.isConnectMode ? 'crosshair' : 'grab',
        position: 'relative',
      }}
    >
      <span>{data.label}</span>
      <Handle
        id="target-full"
        type="target"
        position={Position.Top}
        isConnectable={data.isConnectMode}
        isConnectableStart={false}
        style={fullOverlayHandleStyle}
      />
      <Handle
        id="source-full"
        type="source"
        position={Position.Bottom}
        isConnectable={data.isConnectMode}
        style={fullOverlayHandleStyle}
      />
    </div>
  );
});

/**
 * 360° 외곽 테두리 자동 부착 플로팅 관계선 컴포넌트 (@xyflow/react Floating Edges 패턴)
 */
const FloatingRelationEdge = memo(function FloatingRelationEdge({
  id,
  source,
  target,
  style,
  markerEnd,
  data,
}: EdgeProps<RelationFlowEdge>) {
  const sourceNode = useInternalNode(source);
  const targetNode = useInternalNode(target);

  if (!sourceNode || !targetNode) {
    return null;
  }

  const sourceHit = getNodeBorderIntersection(sourceNode, targetNode);
  const targetHit = getNodeBorderIntersection(targetNode, sourceNode);

  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX: sourceHit.x,
    sourceY: sourceHit.y,
    sourcePosition: sourceHit.position,
    targetX: targetHit.x,
    targetY: targetHit.y,
    targetPosition: targetHit.position,
  });

  const color = data?.color || '#5E6AD2';
  const isDark = data?.isDark ?? true;
  const labelText = data?.labelText || '';

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        style={style}
        markerEnd={markerEnd}
        interactionWidth={24}
      />
      {labelText && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              pointerEvents: 'all',
            }}
            className="nodrag nopan"
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                data?.onSelectEdge?.(id, e.clientX, e.clientY);
              }}
              title="클릭하여 관계 편집 또는 삭제"
              className={`px-2 py-0.5 rounded-md text-[10px] font-bold border shadow-sm transition-transform hover:scale-105 cursor-pointer ${
                isDark
                  ? 'bg-[#121316]/95 text-[#EDEDEF]'
                  : 'bg-white/95 text-[#121316]'
              }`}
              style={{
                borderColor: `${color}66`,
              }}
            >
              <span
                className="inline-block w-1.5 h-1.5 rounded-full mr-1 align-middle"
                style={{ backgroundColor: color }}
              />
              {labelText}
            </button>
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
});

const NODE_TYPES = {
  relationCharacter: RelationCharacterNode,
};

const EDGE_TYPES = {
  floatingRelation: FloatingRelationEdge,
};

export default function RelationsMap({
  isDark,
  projectId,
  relationNodes,
  setRelationNodes,
  archiveItems = [],
}: RelationsMapProps) {
  // 미니 아카이브 모달 오픈 및 카테고리/검색 필터 상태
  const [isSelectModalOpen, setIsSelectModalOpen] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<ArchiveCategory | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // 인터랙티브 관계선 그리기 모드 (Easy Connect)
  const [isConnectMode, setIsConnectMode] = useState(false);

  // 캔버스 래퍼 및 플로팅 팝업 참조
  const canvasWrapperRef = useRef<HTMLDivElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const edgeEditorRef = useRef<HTMLDivElement>(null);
  const lastPointerPosRef = useRef<{ x: number; y: number }>({ x: 220, y: 140 });

  // 우클릭 컨텍스트 메뉴 상태 및 관계선 직접 편집 팝오버 상태
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [edgeEditor, setEdgeEditor] = useState<EdgeEditorState | null>(null);

  // 관계 형성/편집 입력 폼 상태
  const [targetNodeId, setTargetNodeId] = useState('');
  const [relLabel, setRelLabel] = useState('동료');
  const [relColor, setRelColor] = useState('#2ECC71');
  const [relDashed, setRelDashed] = useState(false);
  const [relDirected, setRelDirected] = useState(false);

  // 프로젝트별 관계선 스토리지 키
  const effectiveProjectKey = useMemo(() => {
    const pid = projectId || archiveItems[0]?.projectId || 'default';
    return `novelflow_relation_links_${pid}`;
  }, [projectId, archiveItems]);

  // 동적 관계선 목록 상태 (localStorage 연동)
  const [relationLinks, setRelationLinks] = useState<RelationEdgeItem[]>(() => {
    try {
      const saved = localStorage.getItem(effectiveProjectKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (e) {
      console.error(e);
    }
    return DEFAULT_RELATION_LINKS;
  });

  // 프로젝트 전환 시 해당 프로젝트의 관계선 복원
  useEffect(() => {
    try {
      const saved = localStorage.getItem(effectiveProjectKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          setRelationLinks(parsed);
          return;
        }
      }
    } catch (e) {
      console.error(e);
    }
    setRelationLinks(DEFAULT_RELATION_LINKS);
  }, [effectiveProjectKey]);

  // 관계선 변경 시 자동 저장
  useEffect(() => {
    try {
      localStorage.setItem(effectiveProjectKey, JSON.stringify(relationLinks));
    } catch (e) {
      console.error(e);
    }
  }, [relationLinks, effectiveProjectKey]);

  // 컨테이너 경계 내 팝오버 좌표 클램핑 헬퍼
  const clampToCanvas = useCallback(
    (rawX: number, rawY: number, popWidth = 288, popHeight = 340) => {
      const rect = canvasWrapperRef.current?.getBoundingClientRect();
      if (!rect) return { x: 24, y: 24 };
      const x = Math.max(12, Math.min(rawX, Math.max(12, rect.width - popWidth - 12)));
      const y = Math.max(12, Math.min(rawY, Math.max(12, rect.height - popHeight - 12)));
      return { x, y };
    },
    []
  );

  // 외부 영역 마우스 클릭 또는 ESC 키 입력 시 플로팅 창 자동 닫기
  useEffect(() => {
    if (!contextMenu && !edgeEditor && !isConnectMode) return;

    const handleOutsideMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        contextMenu &&
        contextMenuRef.current &&
        target &&
        !contextMenuRef.current.contains(target)
      ) {
        setContextMenu(null);
      }
      if (
        edgeEditor &&
        edgeEditorRef.current &&
        target &&
        !edgeEditorRef.current.contains(target)
      ) {
        setEdgeEditor(null);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
        setEdgeEditor(null);
        setIsConnectMode(false);
      }
    };

    document.addEventListener('mousedown', handleOutsideMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [contextMenu, edgeEditor, isConnectMode]);

  // 관계선 클릭/라벨 클릭 시 편집 팝오버 오픈
  const openEdgeEditorById = useCallback(
    (edgeId: string, clientX: number, clientY: number) => {
      const found = relationLinks.find((l) => l.id === edgeId);
      if (!found) return;

      const rect = canvasWrapperRef.current?.getBoundingClientRect();
      const rawX = rect ? clientX - rect.left : lastPointerPosRef.current.x;
      const rawY = rect ? clientY - rect.top : lastPointerPosRef.current.y;
      const { x, y } = clampToCanvas(rawX, rawY, 288, 350);

      setContextMenu(null);
      setRelLabel(found.label);
      setRelColor(found.color);
      setRelDashed(found.dashed);
      setRelDirected(Boolean(found.directed));
      setEdgeEditor({
        edgeId: found.id,
        fromId: found.from,
        toId: found.to,
        x,
        y,
      });
    },
    [relationLinks, clampToCanvas]
  );

  // relationNodes를 커스텀 RelationFlowNode 규격으로 변환
  const createFlowNodes = useCallback(
    (nodesList: Node[], dark: boolean, connectMode: boolean): RelationFlowNode[] => {
      return nodesList.map((n) => ({
        id: n.id,
        type: 'relationCharacter',
        position: { x: n.x, y: n.y },
        connectable: connectMode,
        data: {
          label: n.name,
          borderColor: n.color || '#5E6AD2',
          isDark: dark,
          isConnectMode: connectMode,
        },
      }));
    },
    []
  );

  // ReactFlow 제어용 로컬 노드 상태 (드래그 실시간 이동 반영)
  const [nodes, setNodes] = useState<RelationFlowNode[]>(() =>
    createFlowNodes(relationNodes, isDark, isConnectMode)
  );

  // 외부 relationNodes, 테마, 연결 모드 변경 시 로컬 노드 상태 동기화
  useEffect(() => {
    setNodes(createFlowNodes(relationNodes, isDark, isConnectMode));
  }, [relationNodes, isDark, isConnectMode, createFlowNodes]);

  // 노드 드래그 시 실시간 캔버스 좌표 변경 반영
  const onNodesChange = useCallback((changes: NodeChange<RelationFlowNode>[]) => {
    setNodes((nds) => applyNodeChanges(changes, nds));
  }, []);

  // relationLinks를 커스텀 FloatingRelationEdge로 변환
  const flowEdges = useMemo<RelationFlowEdge[]>(() => {
    const result: RelationFlowEdge[] = [];
    for (const line of relationLinks) {
      const fromNode = nodes.find((n) => n.id === line.from);
      const toNode = nodes.find((n) => n.id === line.to);
      if (!fromNode || !toNode) continue;

      result.push({
        id: line.id,
        source: line.from,
        target: line.to,
        type: 'floatingRelation',
        style: {
          stroke: line.color,
          strokeWidth: 2.2,
          strokeDasharray: line.dashed ? '5, 5' : undefined,
        },
        markerEnd: line.directed
          ? {
              type: MarkerType.ArrowClosed,
              color: line.color,
              width: 18,
              height: 18,
            }
          : undefined,
        data: {
          labelText: line.label,
          color: line.color,
          dashed: line.dashed,
          directed: line.directed,
          isDark,
          onSelectEdge: openEdgeEditorById,
        },
      });
    }
    return result;
  }, [relationLinks, nodes, isDark, openEdgeEditorById]);

  // 노드 드래그 완료 시 상위 전역 상태에 최종 위치 저장
  const onNodeDragStop: OnNodeDrag<RelationFlowNode> = useCallback(
    (_event, node) => {
      setRelationNodes((prev) =>
        prev.map((n) =>
          n.id === node.id ? { ...n, x: node.position.x, y: node.position.y } : n
        )
      );
    },
    [setRelationNodes]
  );

  // @xyflow/react 내장 인터랙티브 연결 핸들러 (드래그 연결 및 클릭-클릭 연결 공통)
  const onConnect: OnConnect = useCallback(
    (connection) => {
      const sourceId = connection.source;
      const targetId = connection.target;
      if (!sourceId || !targetId || sourceId === targetId) return;

      const existing = relationLinks.find(
        (l) =>
          (l.from === sourceId && l.to === targetId) ||
          (l.from === targetId && l.to === sourceId)
      );

      setContextMenu(null);
      if (existing) {
        setRelLabel(existing.label);
        setRelColor(existing.color);
        setRelDashed(existing.dashed);
        setRelDirected(Boolean(existing.directed));
      } else {
        setRelLabel('동료');
        setRelColor('#2ECC71');
        setRelDashed(false);
        setRelDirected(false);
      }

      const { x, y } = clampToCanvas(
        lastPointerPosRef.current.x,
        lastPointerPosRef.current.y,
        288,
        350
      );

      setEdgeEditor({
        edgeId: existing?.id,
        fromId: sourceId,
        toId: targetId,
        x,
        y,
      });
    },
    [relationLinks, clampToCanvas]
  );

  // 관계선 자체 클릭 시 편집 팝오버 오픈
  const onEdgeClick: EdgeMouseHandler<RelationFlowEdge> = useCallback(
    (event, edge) => {
      event.stopPropagation();
      openEdgeEditorById(edge.id, event.clientX, event.clientY);
    },
    [openEdgeEditorById]
  );

  // 캐릭터 노드 우클릭 시 플로팅 편집 메뉴 오픈 (컨테이너 경계 클램핑 적용)
  const onNodeContextMenu: NodeMouseHandler<RelationFlowNode> = useCallback(
    (event, node) => {
      event.preventDefault();
      event.stopPropagation();

      const rect = canvasWrapperRef.current?.getBoundingClientRect();
      if (!rect) return;

      const { x: clampedX, y: clampedY } = clampToCanvas(
        event.clientX - rect.left,
        event.clientY - rect.top,
        288,
        340
      );

      const otherNodes = relationNodes.filter((n) => n.id !== node.id);
      setTargetNodeId(otherNodes[0]?.id || '');
      setRelLabel('동료');
      setRelColor('#2ECC71');
      setRelDashed(false);
      setRelDirected(false);
      setEdgeEditor(null);

      setContextMenu({
        nodeId: node.id,
        x: clampedX,
        y: clampedY,
        view: 'main',
      });
    },
    [relationNodes, clampToCanvas]
  );

  // 현재 우클릭 선택된 노드 객체 및 연결된 관계선 목록 조회
  const activeContextNode = useMemo(() => {
    if (!contextMenu) return null;
    return relationNodes.find((n) => n.id === contextMenu.nodeId) || null;
  }, [contextMenu, relationNodes]);

  const activeNodeRelations = useMemo(() => {
    if (!contextMenu) return [];
    return relationLinks.filter((link) => {
      const hasBothNodes =
        relationNodes.some((n) => n.id === link.from) &&
        relationNodes.some((n) => n.id === link.to);
      if (!hasBothNodes) return false;
      return link.from === contextMenu.nodeId || link.to === contextMenu.nodeId;
    });
  }, [contextMenu, relationLinks, relationNodes]);

  const availableTargetNodes = useMemo(() => {
    if (!contextMenu) return [];
    return relationNodes.filter((n) => n.id !== contextMenu.nodeId);
  }, [contextMenu, relationNodes]);

  // 두 노드 간 관계선 생성/갱신 공통 처리
  const upsertRelationLink = useCallback(
    (sourceId: string, destId: string) => {
      if (!sourceId || !destId || sourceId === destId || !relLabel.trim()) return;
      const trimmedLabel = relLabel.trim();

      setRelationLinks((prev) => {
        const existingIdx = prev.findIndex(
          (l) =>
            (l.from === sourceId && l.to === destId) ||
            (l.from === destId && l.to === sourceId)
        );

        if (existingIdx !== -1) {
          return prev.map((item, idx) =>
            idx === existingIdx
              ? {
                  ...item,
                  from: sourceId,
                  to: destId,
                  label: trimmedLabel,
                  color: relColor,
                  dashed: relDashed,
                  directed: relDirected,
                }
              : item
          );
        }

        const newLink: RelationEdgeItem = {
          id: `rel-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          from: sourceId,
          to: destId,
          label: trimmedLabel,
          color: relColor,
          dashed: relDashed,
          directed: relDirected,
        };
        return [...prev, newLink];
      });
    },
    [relLabel, relColor, relDashed, relDirected]
  );

  // 1) [삭제]: 캔버스에서 해당 캐릭터 제거 및 연결된 관계선 동시 정리 (아카이브 원본 보존)
  const handleDeleteNodeFromCanvas = () => {
    if (!contextMenu) return;
    const targetId = contextMenu.nodeId;
    setRelationNodes((prev) => prev.filter((n) => n.id !== targetId));
    setRelationLinks((prev) =>
      prev.filter((link) => link.from !== targetId && link.to !== targetId)
    );
    setContextMenu(null);
  };

  // 2) [관계 형성 - 우클릭 메뉴]: 선택한 상대 대상과 관계선 연결
  const handleCreateRelation = () => {
    if (!contextMenu || !targetNodeId || !relLabel.trim()) return;
    upsertRelationLink(contextMenu.nodeId, targetNodeId);
    setContextMenu((prev) => (prev ? { ...prev, view: 'view_rel' } : null));
  };

  // 2-B) [관계선 그리기 / 클릭 편집 저장]
  const handleSaveEdgeEditor = () => {
    if (!edgeEditor || !relLabel.trim()) return;
    upsertRelationLink(edgeEditor.fromId, edgeEditor.toId);
    setEdgeEditor(null);
  };

  // 3) [관계 제거]: 특정 관계선 단건 삭제
  const handleRemoveRelation = (linkId: string) => {
    setRelationLinks((prev) => prev.filter((l) => l.id !== linkId));
  };

  // 아카이브 전 카테고리 목록 및 검색 필터링
  const filteredArchives = useMemo(() => {
    return archiveItems.filter((item) => {
      if (selectedCategory !== 'all' && item.category !== selectedCategory) {
        return false;
      }
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase().trim();
      return (
        item.name.toLowerCase().includes(q) ||
        (item.summary && item.summary.toLowerCase().includes(q)) ||
        (item.tags && item.tags.some((t) => t.toLowerCase().includes(q)))
      );
    });
  }, [archiveItems, selectedCategory, searchQuery]);

  // 이미 캔버스에 추가되었는지 확인 (archiveItemId 일치 또는 공백 제거한 이름 일치)
  const isNodeAdded = useCallback(
    (archiveItem: ArchiveItem) => {
      const targetName = archiveItem.name.trim().toLowerCase();
      return relationNodes.some(
        (n) =>
          (n.archiveItemId && n.archiveItemId === archiveItem.id) ||
          n.name.trim().toLowerCase() === targetName
      );
    },
    [relationNodes]
  );

  // 아카이브 대상을 선택하여 캐릭터 관계 캔버스에 추가
  const handleSelectArchiveItem = (item: ArchiveItem) => {
    // Guard Clause: 이미 캔버스에 추가된 대상은 재추가 원천 차단
    if (isNodeAdded(item)) return;

    const catConfig = CATEGORY_MAP[item.category] || CATEGORY_MAP.etc;
    const newId = `node-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newNode: Node = {
      id: newId,
      name: item.name,
      summary: item.summary,
      description: item.description,
      x: 150 + Math.random() * 200,
      y: 150 + Math.random() * 200,
      color: catConfig.nodeColor,
      archiveItemId: item.id,
    };

    setRelationNodes((prev) => [...prev, newNode]);
  };

  const edgeFromNode = edgeEditor
    ? relationNodes.find((n) => n.id === edgeEditor.fromId) || null
    : null;
  const edgeToNode = edgeEditor
    ? relationNodes.find((n) => n.id === edgeEditor.toId) || null
    : null;

  return (
    <div className="flex-1 h-full w-full overflow-hidden flex flex-col">
      <div className="px-6 pt-6 pb-4 shrink-0">
        <h2
          className={`font-heading font-bold text-xl ${
            isDark ? 'text-white' : 'text-[#121316]'
          }`}
        >
          캐릭터 관계 캔버스
        </h2>
        <p className={`text-xs mt-0.5 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
          캐릭터 카드를 드래그해 배치하고, 관계선 그리기 모드나 우클릭 메뉴로 자유롭게 관계를 연결하세요.
        </p>
      </div>

      <div
        ref={canvasWrapperRef}
        onContextMenu={(e) => e.preventDefault()}
        onPointerMove={(e) => {
          const rect = canvasWrapperRef.current?.getBoundingClientRect();
          if (rect) {
            lastPointerPosRef.current = {
              x: e.clientX - rect.left,
              y: e.clientY - rect.top,
            };
          }
        }}
        className={`relative flex-1 w-full h-full border-t overflow-hidden select-none ${
          isDark ? 'bg-[#090A0C] border-white/[0.06]' : 'bg-[#FAF8FA] border-black/[0.06]'
        }`}
      >
        <ReactFlow
          nodes={nodes}
          edges={flowEdges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          nodesDraggable={!isConnectMode}
          nodesConnectable={isConnectMode}
          connectOnClick={isConnectMode}
          connectionMode={ConnectionMode.Loose}
          connectionLineType={ConnectionLineType.Bezier}
          connectionLineStyle={{
            stroke: '#5E6AD2',
            strokeWidth: 2.5,
            strokeDasharray: '6, 4',
          }}
          onNodesChange={onNodesChange}
          onNodeDragStop={onNodeDragStop}
          onConnect={onConnect}
          onEdgeClick={onEdgeClick}
          onNodeContextMenu={onNodeContextMenu}
          onPaneClick={() => {
            setContextMenu(null);
            setEdgeEditor(null);
          }}
          onNodeClick={() => {
            setContextMenu(null);
          }}
          onNodeDragStart={() => {
            setContextMenu(null);
            setEdgeEditor(null);
          }}
          onMoveStart={() => {
            setContextMenu(null);
            setEdgeEditor(null);
          }}
          colorMode={isDark ? 'dark' : 'light'}
          fitView
          className={`novelflow-relations-canvas h-full w-full ${
            isConnectMode ? 'is-connecting-mode' : ''
          }`}
        >
          <Background color={isDark ? '#333' : '#ccc'} gap={16} size={1} />
          <Controls />
        </ReactFlow>

        {/* 좌측 상단 플로팅 툴바: 캐릭터 추가 & 관계선 그리기 토글 */}
        <div className="absolute top-4 left-4 p-2 rounded-xl bg-black/40 backdrop-blur-md border border-white/10 flex items-center gap-2 z-10">
          <button
            type="button"
            onClick={() => {
              setContextMenu(null);
              setEdgeEditor(null);
              setSearchQuery('');
              setSelectedCategory('all');
              setIsSelectModalOpen(true);
            }}
            className="px-3.5 py-2 bg-[#5E6AD2] hover:bg-[#7480E2] text-white text-xs font-bold rounded-lg transition-all duration-150 flex items-center gap-2 cursor-pointer shadow-lg shadow-[#5E6AD2]/20"
          >
            <Plus className="w-4 h-4" /> 캐릭터 추가
          </button>

          <button
            type="button"
            onClick={() => {
              setContextMenu(null);
              setEdgeEditor(null);
              setIsConnectMode((prev) => !prev);
            }}
            className={`px-3.5 py-2 text-xs font-bold rounded-lg transition-all duration-150 flex items-center gap-2 cursor-pointer border ${
              isConnectMode
                ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-300 shadow-lg shadow-emerald-500/15'
                : 'bg-white/[0.06] hover:bg-white/[0.12] border-white/10 text-white/90'
            }`}
          >
            <Link2 className="w-4 h-4" />
            <span>{isConnectMode ? '관계선 그리기 중 (ESC 해제)' : '관계선 그리기'}</span>
          </button>
        </div>

        {/* 관계선 그리기 모드 안내 배너 */}
        {isConnectMode && (
          <div
            className={`absolute top-4 right-4 z-10 px-3.5 py-2 rounded-xl border text-xs font-semibold flex items-center gap-2 backdrop-blur-md shadow-lg ${
              isDark
                ? 'bg-[#121318]/90 border-emerald-500/30 text-emerald-300'
                : 'bg-white/90 border-emerald-500/40 text-emerald-700'
            }`}
          >
            <Link2 className="w-3.5 h-3.5 shrink-0" />
            <span>한 캐릭터에서 다른 캐릭터로 드래그하거나 순서대로 클릭해 선을 이으세요.</span>
          </div>
        )}

        {/* 인터랙티브 관계선 연결/편집 플로팅 팝오버 */}
        {edgeEditor && edgeFromNode && edgeToNode && (
          <div
            ref={edgeEditorRef}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
            style={{ left: edgeEditor.x, top: edgeEditor.y }}
            className={`absolute z-30 w-72 rounded-2xl border shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-100 ${
              isDark
                ? 'bg-[#121318]/95 border-white/[0.12] text-[#EDEDEF] backdrop-blur-md shadow-black/70'
                : 'bg-white/95 border-black/[0.1] text-[#121316] backdrop-blur-md shadow-black/15'
            }`}
          >
            <div
              className={`px-3.5 py-2.5 border-b flex items-center justify-between gap-2 ${
                isDark ? 'border-white/[0.08] bg-white/[0.02]' : 'border-black/[0.06] bg-black/[0.02]'
              }`}
            >
              <div className="flex items-center gap-1.5 min-w-0 text-xs font-bold">
                <span className="truncate">{edgeFromNode.name}</span>
                <ArrowRight className="w-3.5 h-3.5 text-[#5E6AD2] shrink-0" />
                <span className="truncate">{edgeToNode.name}</span>
              </div>
              <button
                type="button"
                onClick={() => setEdgeEditor(null)}
                className={`p-1 rounded-lg transition-colors cursor-pointer shrink-0 ${
                  isDark
                    ? 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.08]'
                    : 'text-[#71717A] hover:text-black hover:bg-black/[0.06]'
                }`}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="p-3.5 space-y-3">
              <div>
                <label
                  className={`block text-[11px] font-bold mb-1 ${
                    isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'
                  }`}
                >
                  관계 유형 빠른 선택
                </label>
                <div className="grid grid-cols-3 gap-1">
                  {RELATION_PRESETS.map((preset) => {
                    const isSelected =
                      relLabel === preset.label && relColor === preset.color;
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => {
                          setRelLabel(preset.label);
                          setRelColor(preset.color);
                        }}
                        className={`px-2 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer truncate ${
                          isSelected
                            ? isDark
                              ? 'bg-white/[0.1] border-white/30 text-white'
                              : 'bg-black/[0.08] border-black/30 text-black'
                            : isDark
                            ? 'bg-white/[0.02] border-white/[0.06] text-[#A1A1AA] hover:bg-white/[0.06]'
                            : 'bg-black/[0.02] border-black/[0.06] text-[#55555A] hover:bg-black/[0.05]'
                        }`}
                      >
                        <span
                          className="inline-block w-1.5 h-1.5 rounded-full mr-1 align-middle"
                          style={{ backgroundColor: preset.color }}
                        />
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label
                  className={`block text-[11px] font-bold mb-1 ${
                    isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'
                  }`}
                >
                  관계 명칭 및 선 색상
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={relLabel}
                    onChange={(e) => setRelLabel(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && relLabel.trim()) {
                        handleSaveEdgeEditor();
                      }
                    }}
                    placeholder="예: 소꿉친구, 숙적, 스승"
                    className={`flex-1 px-2.5 py-1.5 rounded-xl text-xs border outline-none ${
                      isDark
                        ? 'bg-[#181920] border-white/[0.1] text-white focus:border-[#5E6AD2]'
                        : 'bg-gray-50 border-black/[0.1] text-[#121316] focus:border-[#5E6AD2]'
                    }`}
                  />
                  <input
                    type="color"
                    value={relColor}
                    onChange={(e) => setRelColor(e.target.value)}
                    title="관계선 색상 선택"
                    className="w-7 h-7 rounded-lg cursor-pointer bg-transparent border-0 p-0 shrink-0"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="flex items-center gap-2 text-[11px] font-medium cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={relDashed}
                    onChange={(e) => setRelDashed(e.target.checked)}
                    className="rounded border-gray-400 text-[#5E6AD2] focus:ring-[#5E6AD2]"
                  />
                  <span className={isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}>
                    점선으로 표시 (비밀·과거·잠재 관계)
                  </span>
                </label>

                <label className="flex items-center gap-2 text-[11px] font-medium cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={relDirected}
                    onChange={(e) => setRelDirected(e.target.checked)}
                    className="rounded border-gray-400 text-[#5E6AD2] focus:ring-[#5E6AD2]"
                  />
                  <span className={isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}>
                    단방향 화살표 표시 ({edgeFromNode.name} → {edgeToNode.name})
                  </span>
                </label>
              </div>

              <div className="flex items-center gap-2 pt-0.5">
                {edgeEditor.edgeId && (
                  <button
                    type="button"
                    onClick={() => {
                      if (edgeEditor.edgeId) {
                        handleRemoveRelation(edgeEditor.edgeId);
                      }
                      setEdgeEditor(null);
                    }}
                    className={`px-3 py-2 rounded-xl text-xs font-bold border transition-colors cursor-pointer flex items-center gap-1 shrink-0 ${
                      isDark
                        ? 'border-red-500/30 bg-red-500/10 text-red-400 hover:bg-red-500/20'
                        : 'border-red-200 bg-red-50 text-red-600 hover:bg-red-100'
                    }`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>제거</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleSaveEdgeEditor}
                  disabled={!relLabel.trim()}
                  className={`flex-1 py-2 rounded-xl text-xs font-bold transition-all ${
                    relLabel.trim()
                      ? 'bg-[#5E6AD2] hover:bg-[#4E5AC2] text-white cursor-pointer shadow-md shadow-[#5E6AD2]/20'
                      : 'bg-gray-500/20 text-gray-400 cursor-not-allowed'
                  }`}
                >
                  {edgeEditor.edgeId ? '관계 수정 저장' : '관계선 연결하기'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 캐릭터 우클릭 플로팅 편집 창 (외부 클릭 시 자동 닫힘) */}
        {contextMenu && activeContextNode && (
          <div
            ref={contextMenuRef}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
            style={{ left: contextMenu.x, top: contextMenu.y }}
            className={`absolute z-30 w-72 rounded-2xl border shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-100 ${
              isDark
                ? 'bg-[#121318]/95 border-white/[0.12] text-[#EDEDEF] backdrop-blur-md shadow-black/70'
                : 'bg-white/95 border-black/[0.1] text-[#121316] backdrop-blur-md shadow-black/15'
            }`}
          >
            {/* 편집 창 상단 헤더 */}
            <div
              className={`px-3.5 py-2.5 border-b flex items-center justify-between gap-2 ${
                isDark ? 'border-white/[0.08] bg-white/[0.02]' : 'border-black/[0.06] bg-black/[0.02]'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {contextMenu.view !== 'main' ? (
                  <button
                    type="button"
                    onClick={() =>
                      setContextMenu((prev) => (prev ? { ...prev, view: 'main' } : null))
                    }
                    className={`p-1 rounded-lg transition-colors cursor-pointer ${
                      isDark ? 'hover:bg-white/[0.08] text-[#A1A1AA]' : 'hover:bg-black/[0.06] text-[#55555A]'
                    }`}
                    title="메뉴로 돌아가기"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: activeContextNode.color || '#5E6AD2' }}
                  />
                )}
                <span className="text-xs font-bold truncate">
                  {contextMenu.view === 'main' && activeContextNode.name}
                  {contextMenu.view === 'view_rel' && `${activeContextNode.name} · 관계 보기`}
                  {contextMenu.view === 'create_rel' && `${activeContextNode.name} · 관계 형성`}
                  {contextMenu.view === 'remove_rel' && `${activeContextNode.name} · 관계 제거`}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setContextMenu(null)}
                className={`p-1 rounded-lg transition-colors cursor-pointer shrink-0 ${
                  isDark
                    ? 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.08]'
                    : 'text-[#71717A] hover:text-black hover:bg-black/[0.06]'
                }`}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* 1) 메인 4대 메뉴 뷰 */}
            {contextMenu.view === 'main' && (
              <div className="p-1.5 flex flex-col gap-0.5">
                <button
                  type="button"
                  onClick={() =>
                    setContextMenu((prev) => (prev ? { ...prev, view: 'view_rel' } : null))
                  }
                  className={`w-full px-3 py-2 rounded-xl text-xs font-semibold flex items-center justify-between transition-colors cursor-pointer ${
                    isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-black/[0.05]'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Eye className="w-3.5 h-3.5 text-sky-400" />
                    <span>관계 보기</span>
                  </span>
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded-full font-bold ${
                      isDark ? 'bg-white/[0.06] text-[#A1A1AA]' : 'bg-black/[0.06] text-[#55555A]'
                    }`}
                  >
                    {activeNodeRelations.length}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setContextMenu((prev) => (prev ? { ...prev, view: 'create_rel' } : null))
                  }
                  className={`w-full px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-2.5 transition-colors cursor-pointer ${
                    isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-black/[0.05]'
                  }`}
                >
                  <Link2 className="w-3.5 h-3.5 text-[#5E6AD2]" />
                  <span>관계 형성</span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setContextMenu((prev) => (prev ? { ...prev, view: 'remove_rel' } : null))
                  }
                  className={`w-full px-3 py-2 rounded-xl text-xs font-semibold flex items-center justify-between transition-colors cursor-pointer ${
                    isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-black/[0.05]'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Unlink className="w-3.5 h-3.5 text-amber-400" />
                    <span>관계 제거</span>
                  </span>
                  {activeNodeRelations.length > 0 && (
                    <span className="text-[10px] text-amber-400 font-bold">
                      {activeNodeRelations.length}개 연결됨
                    </span>
                  )}
                </button>

                <div
                  className={`my-1 border-t ${
                    isDark ? 'border-white/[0.06]' : 'border-black/[0.06]'
                  }`}
                />

                <button
                  type="button"
                  onClick={handleDeleteNodeFromCanvas}
                  className={`w-full px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-2.5 transition-colors cursor-pointer ${
                    isDark
                      ? 'text-red-400 hover:bg-red-500/15'
                      : 'text-red-600 hover:bg-red-50'
                  }`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>삭제</span>
                </button>
              </div>
            )}

            {/* 2) 관계 보기 뷰 */}
            {contextMenu.view === 'view_rel' && (
              <div className="p-3 max-h-64 overflow-y-auto space-y-2">
                {activeContextNode.summary && (
                  <p
                    className={`text-[11px] px-2.5 py-2 rounded-xl border leading-relaxed ${
                      isDark
                        ? 'bg-white/[0.02] border-white/[0.06] text-[#A1A1AA]'
                        : 'bg-black/[0.02] border-black/[0.06] text-[#55555A]'
                    }`}
                  >
                    {activeContextNode.summary}
                  </p>
                )}

                {activeNodeRelations.length > 0 ? (
                  activeNodeRelations.map((rel) => {
                    const isOutgoing = rel.from === activeContextNode.id;
                    const counterpartId = isOutgoing ? rel.to : rel.from;
                    const counterpart = relationNodes.find((n) => n.id === counterpartId);
                    if (!counterpart) return null;

                    return (
                      <div
                        key={rel.id}
                        className={`px-3 py-2 rounded-xl border flex items-center justify-between gap-2 text-xs ${
                          isDark
                            ? 'bg-white/[0.03] border-white/[0.07]'
                            : 'bg-gray-50 border-black/[0.07]'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 min-w-0 flex-1">
                          <span className="font-bold truncate">{counterpart.name}</span>
                          <ArrowRight className="w-3 h-3 opacity-50 shrink-0" />
                        </div>
                        <span
                          className="px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 border"
                          style={{
                            color: rel.color,
                            borderColor: `${rel.color}55`,
                            backgroundColor: `${rel.color}18`,
                          }}
                        >
                          {rel.label}
                          {rel.dashed ? ' (점선)' : ''}
                        </span>
                      </div>
                    );
                  })
                ) : (
                  <div className="py-6 text-center text-xs opacity-70 space-y-2">
                    <p>아직 형성된 관계가 없습니다.</p>
                    <button
                      type="button"
                      onClick={() =>
                        setContextMenu((prev) =>
                          prev ? { ...prev, view: 'create_rel' } : null
                        )
                      }
                      className="text-[#5E6AD2] font-bold hover:underline cursor-pointer"
                    >
                      + 새 관계 형성하기
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* 3) 관계 형성 뷰 */}
            {contextMenu.view === 'create_rel' && (
              <div className="p-3.5 space-y-3">
                {availableTargetNodes.length === 0 ? (
                  <div className="py-5 text-center text-xs opacity-70">
                    캔버스에 연결할 다른 캐릭터가 없습니다.
                    <br />먼저 다른 대상을 캔버스에 추가해 주세요.
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setContextMenu(null);
                        setIsConnectMode(true);
                      }}
                      className={`w-full px-3 py-2 rounded-xl text-[11px] font-bold border flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                        isDark
                          ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/20'
                          : 'bg-emerald-50 border-emerald-300 text-emerald-700 hover:bg-emerald-100'
                      }`}
                    >
                      <Link2 className="w-3.5 h-3.5" />
                      <span>캔버스에서 마우스로 직접 선 긋기</span>
                    </button>

                    <div>
                      <label
                        className={`block text-[11px] font-bold mb-1 ${
                          isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'
                        }`}
                      >
                        대상 캐릭터 선택
                      </label>
                      <select
                        value={targetNodeId}
                        onChange={(e) => setTargetNodeId(e.target.value)}
                        className={`w-full px-2.5 py-2 rounded-xl text-xs font-semibold border outline-none cursor-pointer ${
                          isDark
                            ? 'bg-[#181920] border-white/[0.1] text-white focus:border-[#5E6AD2]'
                            : 'bg-gray-50 border-black/[0.1] text-[#121316] focus:border-[#5E6AD2]'
                        }`}
                      >
                        {availableTargetNodes.map((n) => (
                          <option key={n.id} value={n.id}>
                            {n.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label
                        className={`block text-[11px] font-bold mb-1 ${
                          isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'
                        }`}
                      >
                        관계 유형 빠른 선택
                      </label>
                      <div className="grid grid-cols-3 gap-1">
                        {RELATION_PRESETS.map((preset) => {
                          const isSelected =
                            relLabel === preset.label && relColor === preset.color;
                          return (
                            <button
                              key={preset.label}
                              type="button"
                              onClick={() => {
                                setRelLabel(preset.label);
                                setRelColor(preset.color);
                              }}
                              className={`px-2 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer truncate ${
                                isSelected
                                  ? isDark
                                    ? 'bg-white/[0.1] border-white/30 text-white'
                                    : 'bg-black/[0.08] border-black/30 text-black'
                                  : isDark
                                  ? 'bg-white/[0.02] border-white/[0.06] text-[#A1A1AA] hover:bg-white/[0.06]'
                                  : 'bg-black/[0.02] border-black/[0.06] text-[#55555A] hover:bg-black/[0.05]'
                              }`}
                            >
                              <span
                                className="inline-block w-1.5 h-1.5 rounded-full mr-1 align-middle"
                                style={{ backgroundColor: preset.color }}
                              />
                              {preset.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <label
                        className={`block text-[11px] font-bold mb-1 ${
                          isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'
                        }`}
                      >
                        관계 명칭 직접 입력
                      </label>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={relLabel}
                          onChange={(e) => setRelLabel(e.target.value)}
                          placeholder="예: 소꿉친구, 숙적, 스승"
                          className={`flex-1 px-2.5 py-1.5 rounded-xl text-xs border outline-none ${
                            isDark
                              ? 'bg-[#181920] border-white/[0.1] text-white focus:border-[#5E6AD2]'
                              : 'bg-gray-50 border-black/[0.1] text-[#121316] focus:border-[#5E6AD2]'
                          }`}
                        />
                        <input
                          type="color"
                          value={relColor}
                          onChange={(e) => setRelColor(e.target.value)}
                          title="관계선 색상 선택"
                          className="w-7 h-7 rounded-lg cursor-pointer bg-transparent border-0 p-0 shrink-0"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="flex items-center gap-2 text-[11px] font-medium cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={relDashed}
                          onChange={(e) => setRelDashed(e.target.checked)}
                          className="rounded border-gray-400 text-[#5E6AD2] focus:ring-[#5E6AD2]"
                        />
                        <span className={isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}>
                          점선으로 표시 (비밀·과거·일방적 관계)
                        </span>
                      </label>

                      <label className="flex items-center gap-2 text-[11px] font-medium cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={relDirected}
                          onChange={(e) => setRelDirected(e.target.checked)}
                          className="rounded border-gray-400 text-[#5E6AD2] focus:ring-[#5E6AD2]"
                        />
                        <span className={isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}>
                          단방향 화살표 표시
                        </span>
                      </label>
                    </div>

                    <button
                      type="button"
                      onClick={handleCreateRelation}
                      disabled={!targetNodeId || !relLabel.trim()}
                      className={`w-full py-2 rounded-xl text-xs font-bold transition-all ${
                        targetNodeId && relLabel.trim()
                          ? 'bg-[#5E6AD2] hover:bg-[#4E5AC2] text-white cursor-pointer shadow-md shadow-[#5E6AD2]/20'
                          : 'bg-gray-500/20 text-gray-400 cursor-not-allowed'
                      }`}
                    >
                      관계 연결하기
                    </button>
                  </>
                )}
              </div>
            )}

            {/* 4) 관계 제거 뷰 */}
            {contextMenu.view === 'remove_rel' && (
              <div className="p-3 max-h-60 overflow-y-auto space-y-2">
                {activeNodeRelations.length > 0 ? (
                  activeNodeRelations.map((rel) => {
                    const counterpartId =
                      rel.from === activeContextNode.id ? rel.to : rel.from;
                    const counterpart = relationNodes.find((n) => n.id === counterpartId);
                    if (!counterpart) return null;

                    return (
                      <div
                        key={rel.id}
                        className={`px-3 py-2 rounded-xl border flex items-center justify-between gap-2 text-xs ${
                          isDark
                            ? 'bg-white/[0.03] border-white/[0.07]'
                            : 'bg-gray-50 border-black/[0.07]'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <p className="font-bold truncate">{counterpart.name}</p>
                          <p
                            className="text-[10px] font-semibold truncate"
                            style={{ color: rel.color }}
                          >
                            {rel.label}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveRelation(rel.id)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer shrink-0 ${
                            isDark
                              ? 'border-red-500/30 bg-red-500/10 text-red-400 hover:bg-red-500/25'
                              : 'border-red-200 bg-red-50 text-red-600 hover:bg-red-100'
                          }`}
                        >
                          제거
                        </button>
                      </div>
                    );
                  })
                ) : (
                  <div className="py-6 text-center text-xs opacity-70">
                    제거할 연결된 관계가 없습니다.
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 미니 아카이브(축소창) 캐릭터/대상 추가 모달 ('직접 생성' 제거 완료) */}
      {isSelectModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-150"
          onClick={() => setIsSelectModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-3xl rounded-2xl border shadow-2xl overflow-hidden flex flex-col h-[78vh] max-h-[680px] ${
              isDark
                ? 'bg-[#0A0B0E] border-white/[0.1] text-[#EDEDEF]'
                : 'bg-[#F8F9FA] border-black/[0.1] text-[#121316]'
            }`}
          >
            {/* 1. 미니 아카이브 상단 헤더 바 */}
            <div
              className={`px-6 py-4 border-b flex items-center justify-between shrink-0 gap-3 ${
                isDark ? 'border-white/[0.06] bg-[#0D0E11]' : 'border-black/[0.06] bg-white'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="p-2 rounded-xl bg-[#5E6AD2]/15 text-[#5E6AD2] border border-[#5E6AD2]/25 shrink-0">
                  <Archive className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3
                      className={`text-base font-bold truncate ${
                        isDark ? 'text-white' : 'text-[#121316]'
                      }`}
                    >
                      아카이브
                    </h3>
                    <span
                      className={`text-[11px] px-2 py-0.5 rounded-full font-semibold ${
                        isDark ? 'bg-white/[0.06] text-[#A1A1AA]' : 'bg-black/[0.05] text-[#71717A]'
                      }`}
                    >
                      {filteredArchives.length}개
                    </span>
                  </div>
                  <p
                    className={`text-xs mt-0.5 truncate ${
                      isDark ? 'text-[#A1A1AA]' : 'text-[#71717A]'
                    }`}
                  >
                    캐릭터, 장비, 장소, 마법 등 아카이브의 모든 대상을 캐릭터 관계 캔버스에 배치합니다.
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setIsSelectModalOpen(false)}
                title="닫기"
                className={`p-1.5 rounded-xl border transition-colors cursor-pointer shrink-0 ${
                  isDark
                    ? 'border-white/[0.08] text-[#A1A1AA] hover:text-white hover:bg-white/[0.06]'
                    : 'border-black/[0.08] text-[#55555A] hover:text-black hover:bg-black/[0.05]'
                }`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* 2. 미니 아카이브 검색창 및 전 카테고리 필터 탭 */}
            <div
              className={`px-6 pt-3.5 pb-3 border-b flex flex-col gap-2.5 shrink-0 ${
                isDark ? 'border-white/[0.06] bg-[#0A0B0E]' : 'border-black/[0.06] bg-[#F8F9FA]'
              }`}
            >
              <div
                className={`relative flex items-center rounded-xl border transition-all pl-3.5 ${
                  isDark
                    ? 'bg-[#111216] border-white/[0.08] focus-within:border-[#5E6AD2]'
                    : 'bg-white border-black/[0.08] focus-within:border-[#5E6AD2]'
                }`}
              >
                <Search className={`w-4 h-4 shrink-0 ${isDark ? 'text-[#A1A1AA]' : 'text-[#71717A]'}`} />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="아카이브 이름, 한 줄 설명, 태그로 검색..."
                  className="w-full py-2 px-3 bg-transparent text-xs outline-none font-medium"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className={`p-1 mr-2 rounded-lg hover:bg-black/10 ${
                      isDark ? 'text-[#A1A1AA]' : 'text-[#71717A]'
                    }`}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                <button
                  type="button"
                  onClick={() => setSelectedCategory('all')}
                  className={`px-3 py-1 rounded-lg text-xs font-semibold transition-all shrink-0 cursor-pointer ${
                    selectedCategory === 'all'
                      ? 'bg-[#5E6AD2]/20 text-[#7480E2] border border-[#5E6AD2]/40 font-bold'
                      : isDark
                      ? 'text-[#A1A1AA] hover:bg-white/[0.04]'
                      : 'text-[#55555A] hover:bg-black/[0.04]'
                  }`}
                >
                  전체 보기 ({archiveItems.length})
                </button>
                {(Object.keys(CATEGORY_MAP) as ArchiveCategory[]).map((catKey) => {
                  const cat = CATEGORY_MAP[catKey];
                  const Icon = cat.icon;
                  const isSel = selectedCategory === catKey;
                  const count = archiveItems.filter((i) => i.category === catKey).length;
                  return (
                    <button
                      key={catKey}
                      type="button"
                      onClick={() => setSelectedCategory(catKey)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5 shrink-0 cursor-pointer ${
                        isSel
                          ? `${cat.bgColor} ${cat.color} border font-bold`
                          : isDark
                          ? 'text-[#A1A1AA] hover:bg-white/[0.04]'
                          : 'text-[#55555A] hover:bg-black/[0.04]'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{cat.label}</span>
                      <span className="opacity-70 text-[10px]">({count})</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 3. 미니 아카이브 카드 목록 그리드 */}
            <div className="flex-1 overflow-y-auto p-5">
              {filteredArchives.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  {filteredArchives.map((item) => {
                    const catConfig = CATEGORY_MAP[item.category] || CATEGORY_MAP.etc;
                    const CategoryIcon = catConfig.icon;
                    const added = isNodeAdded(item);

                    return (
                      <div
                        key={item.id}
                        className={`p-4 rounded-2xl border transition-all duration-150 flex flex-col justify-between ${
                          added
                            ? isDark
                              ? 'bg-[#111216]/60 border-white/[0.05]'
                              : 'bg-white/70 border-black/[0.05]'
                            : isDark
                            ? 'bg-[#111216] border-white/[0.07] hover:border-[#5E6AD2]/50 hover:bg-[#15171D]'
                            : 'bg-white border-black/[0.07] hover:border-[#5E6AD2]/50 shadow-xs'
                        }`}
                      >
                        <div>
                          <div className="flex items-center justify-between gap-2 mb-2.5">
                            <span
                              className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border flex items-center gap-1 shrink-0 ${catConfig.bgColor} ${catConfig.color}`}
                            >
                              <CategoryIcon className="w-3 h-3" />
                              <span>{catConfig.label}</span>
                            </span>

                            {added ? (
                              <button
                                type="button"
                                disabled
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border flex items-center gap-1 opacity-50 cursor-not-allowed shrink-0 ${
                                  isDark
                                    ? 'bg-white/[0.04] border-white/[0.08] text-[#A1A1AA]'
                                    : 'bg-black/[0.04] border-black/[0.08] text-[#71717A]'
                                }`}
                              >
                                <Check className="w-3 h-3 text-emerald-400" />
                                <span>배치 완료</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleSelectArchiveItem(item)}
                                className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#5E6AD2] hover:bg-[#4E5AC2] text-white flex items-center gap-1 shadow-sm shadow-[#5E6AD2]/20 transition-all cursor-pointer shrink-0"
                              >
                                <Plus className="w-3 h-3" />
                                <span>추가</span>
                              </button>
                            )}
                          </div>

                          <h4
                            className={`text-sm font-bold truncate mb-1 ${
                              isDark ? 'text-white' : 'text-[#121316]'
                            }`}
                          >
                            {item.name}
                          </h4>

                          <p
                            className={`text-xs line-clamp-2 leading-relaxed ${
                              isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'
                            }`}
                          >
                            {item.summary || '설명 없음'}
                          </p>
                        </div>

                        {item.tags && item.tags.length > 0 && (
                          <div
                            className={`flex flex-wrap gap-1 mt-3 pt-2.5 border-t ${
                              isDark ? 'border-white/[0.05]' : 'border-black/[0.05]'
                            }`}
                          >
                            {item.tags.slice(0, 3).map((tag) => (
                              <span
                                key={tag}
                                className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                                  isDark ? 'bg-white/[0.04] text-[#A1A1AA]' : 'bg-black/[0.04] text-[#55555A]'
                                }`}
                              >
                                #{tag}
                              </span>
                            ))}
                            {item.tags.length > 3 && (
                              <span
                                className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                                  isDark ? 'bg-white/[0.04] text-[#A1A1AA]' : 'bg-black/[0.04] text-[#55555A]'
                                }`}
                              >
                                +{item.tags.length - 3}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="h-full min-h-[220px] flex flex-col items-center justify-center text-center gap-2 opacity-75">
                  <FolderOpen className="w-10 h-10 stroke-1 opacity-60" />
                  <p className="text-xs font-semibold">
                    {searchQuery || selectedCategory !== 'all'
                      ? '조건과 일치하는 아카이브 항목이 없습니다.'
                      : '등록된 아카이브 항목이 없습니다. 아카이브 메뉴에서 먼저 항목을 추가해 주세요.'}
                  </p>
                </div>
              )}
            </div>

            {/* 4. 하단 상태 바 */}
            <div
              className={`px-6 py-3 border-t flex items-center justify-between shrink-0 text-xs ${
                isDark
                  ? 'border-white/[0.06] bg-[#0D0E11] text-[#A1A1AA]'
                  : 'border-black/[0.06] bg-white text-[#55555A]'
              }`}
            >
              <span>
                현재 캔버스에 배치된 대상:{' '}
                <strong className={isDark ? 'text-white' : 'text-[#121316]'}>
                  {relationNodes.length}개
                </strong>
              </span>
              <button
                type="button"
                onClick={() => setIsSelectModalOpen(false)}
                className={`px-4 py-1.5 rounded-xl font-bold transition-colors cursor-pointer ${
                  isDark
                    ? 'bg-white/[0.06] text-white hover:bg-white/[0.12]'
                    : 'bg-black/[0.06] text-[#121316] hover:bg-black/[0.12]'
                }`}
              >
                닫기
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
