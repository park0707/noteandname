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
  SelectionMode,
  applyNodeChanges,
  getBezierPath,
  getSmoothStepPath,
  getStraightPath,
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
  SelectionDragHandler,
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
  BookmarkPlus,
  BookmarkCheck,
  ChevronDown,
  AlertCircle,
  Hand,
  SquareDashedMousePointer,
  Undo2,
  Redo2,
} from 'lucide-react';
import type { Node, ArchiveItem, ArchiveCategory } from './types';
import { useAuth } from '../../context/AuthContext';
import { isProjectCacheOwnedBy, safeGetItem, safeSetItem } from '../../lib/safeStorage';

/** 캔버스 관계선 위 및 서식 목록의 기본 표시 최대 글자 수 (N = 8) */
const MAX_CANVAS_LABEL_CHARS = 8;

/** 실행 취소(Undo) / 다시 실행(Redo) 최대 보관 스냅샷 수 */
const MAX_HISTORY_STEPS = 50;

function getRelationTemplatesStorageKey(userId: string): string {
  return `novelflow_relation_templates_v1_${userId}`;
}

function filterValidRelationTemplates(raw: unknown): RelationPresetTemplate[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (t): t is RelationPresetTemplate =>
      Boolean(t) &&
      typeof t === 'object' &&
      !Array.isArray(t) &&
      typeof (t as { id?: unknown }).id === 'string' &&
      typeof (t as { name?: unknown }).name === 'string' &&
      typeof (t as { label?: unknown }).label === 'string'
  );
}

function filterValidRelationLinks(raw: unknown): RelationEdgeItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (l): l is RelationEdgeItem =>
      Boolean(l) &&
      typeof l === 'object' &&
      !Array.isArray(l) &&
      typeof (l as { from?: unknown }).from === 'string' &&
      typeof (l as { to?: unknown }).to === 'string'
  );
}

export type RelationLineStyle = 'solid' | 'dashed' | 'dotted';
export type RelationCurveType = 'bezier' | 'smoothstep' | 'step' | 'straight';
export type RelationMarkerShape =
  | 'none'
  | 'arrowClosed'
  | 'arrow'
  | 'circle'
  | 'diamond'
  | 'bar';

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
  lineStyle?: RelationLineStyle;
  curveType?: RelationCurveType;
  startMarker?: RelationMarkerShape;
  endMarker?: RelationMarkerShape;
  // 레거시 하위 호환 프로퍼티
  dashed?: boolean;
  directed?: boolean;
}

interface RelationHistorySnapshot {
  nodes: Node[];
  links: RelationEdgeItem[];
}

interface RelationPresetTemplate {
  id: string;
  name: string;
  color: string;
  lineStyle: RelationLineStyle;
  curveType: RelationCurveType;
  startMarker: RelationMarkerShape;
  endMarker: RelationMarkerShape;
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
  lineStyle: RelationLineStyle;
  curveType: RelationCurveType;
  startMarker: RelationMarkerShape;
  endMarker: RelationMarkerShape;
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

const DEFAULT_RELATION_TEMPLATES: RelationPresetTemplate[] = [
  {
    id: 'tpl-default-ally',
    name: '동료',
    color: '#2ECC71',
    lineStyle: 'solid',
    curveType: 'bezier',
    startMarker: 'none',
    endMarker: 'none',
  },
  {
    id: 'tpl-default-hostile',
    name: '적대',
    color: '#E2487A',
    lineStyle: 'dashed',
    curveType: 'bezier',
    startMarker: 'arrowClosed',
    endMarker: 'arrowClosed',
  },
];

const QUICK_COLOR_SWATCHES = [
  '#2ECC71',
  '#E2487A',
  '#5E6AD2',
  '#F59E0B',
  '#38BDF8',
  '#A855F7',
];

const LINE_STYLE_OPTIONS: { value: RelationLineStyle; label: string }[] = [
  { value: 'solid', label: '실선' },
  { value: 'dashed', label: '파선' },
  { value: 'dotted', label: '점선' },
];

const CURVE_TYPE_OPTIONS: { value: RelationCurveType; label: string }[] = [
  { value: 'bezier', label: '곡선' },
  { value: 'smoothstep', label: '둥근 직각' },
  { value: 'step', label: '각진 직각' },
  { value: 'straight', label: '직선' },
];

const MARKER_SHAPE_OPTIONS: { value: RelationMarkerShape; label: string }[] = [
  { value: 'none', label: '없음' },
  { value: 'arrowClosed', label: '채운 화살표' },
  { value: 'arrow', label: '열린 화살표' },
  { value: 'circle', label: '원형' },
  { value: 'diamond', label: '마름모' },
  { value: 'bar', label: '수직선' },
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

/** 레거시 관계선 데이터를 신규 스타일 필드로 안전하게 정규화 */
function resolveLineStyle(item: RelationEdgeItem): RelationLineStyle {
  if (item.lineStyle && item.lineStyle !== ('double' as unknown)) {
    return item.lineStyle;
  }
  return item.dashed ? 'dashed' : 'solid';
}

function resolveCurveType(item: RelationEdgeItem): RelationCurveType {
  return item.curveType || 'bezier';
}

function resolveStartMarker(item: RelationEdgeItem): RelationMarkerShape {
  return item.startMarker || 'none';
}

function resolveEndMarker(item: RelationEdgeItem): RelationMarkerShape {
  if (item.endMarker) return item.endMarker;
  return item.directed ? 'arrowClosed' : 'none';
}

/** 캔버스 관계선 위 배지에 표시할 이름을 최대 N(8)자로 제한 */
function formatCanvasLabel(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_CANVAS_LABEL_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_CANVAS_LABEL_CHARS)}...`;
}

/**
 * 두 노드 중심을 잇는 직선이 sourceNode 외곽 사각형 테두리와 만나는 교차점 및 방향(360°) 계산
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
 * 양끝 도형(6종)을 위한 SVG <marker> 정의 렌더러
 * orient="auto-start-reverse"를 사용하여 시작점(markerStart)과 끝점(markerEnd) 모두 외곽 테두리 방향에 맞게 회전
 */
function renderMarkerDef(
  markerId: string,
  shape: RelationMarkerShape,
  color: string
) {
  if (shape === 'none') return null;

  return (
    <marker
      id={markerId}
      viewBox="0 0 14 14"
      refX="11"
      refY="7"
      markerWidth="13"
      markerHeight="13"
      markerUnits="userSpaceOnUse"
      orient="auto-start-reverse"
    >
      {shape === 'arrowClosed' && (
        <path
          d="M 1 2 L 12 7 L 1 12 z"
          fill={color}
          stroke={color}
          strokeWidth="1"
          strokeLinejoin="round"
        />
      )}
      {shape === 'arrow' && (
        <path
          d="M 2 2 L 12 7 L 2 12"
          fill="none"
          stroke={color}
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {shape === 'circle' && (
        <circle cx="7" cy="7" r="4.2" fill={color} stroke={color} strokeWidth="1.2" />
      )}
      {shape === 'diamond' && (
        <path
          d="M 2 7 L 7 2 L 12 7 L 7 12 z"
          fill={color}
          stroke={color}
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
      )}
      {shape === 'bar' && (
        <line
          x1="10"
          y1="2"
          x2="10"
          y2="12"
          stroke={color}
          strokeWidth="2.4"
          strokeLinecap="round"
        />
      )}
    </marker>
  );
}

/**
 * 커스텀 캐릭터 노드:
 * - 상·하단 하얀 점 UI 완전 배제
 * - 관계선 그리기 모드(isConnectMode) 활성화 시 카드 전체가 투명 Easy Connect 핸들로 작동
 */
const RelationCharacterNode = memo(function RelationCharacterNode({
  data,
  selected,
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

  const isHighlighted = Boolean(selected) && !data.isConnectMode;
  const ringOffsetColor = data.isDark ? '#090A0C' : '#FAF8FA';
  const resolvedBoxShadow = data.isConnectMode
    ? `0 0 0 3px ${(data.borderColor || '#5E6AD2')}38, 0 4px 6px -1px rgb(0 0 0 / 0.15)`
    : isHighlighted
    ? `0 0 0 2px ${ringOffsetColor}, 0 0 0 4px #5E6AD2, 0 8px 20px -2px rgba(94, 106, 210, 0.42)`
    : '0 4px 6px -1px rgb(0 0 0 / 0.1)';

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
        boxShadow: resolvedBoxShadow,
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
 * 360° 외곽 테두리 자동 부착 플로팅 관계선 컴포넌트
 * - 선 유형(실선/파선/점선/이중선), 모서리 유형(곡선/둥근직각/직각/직선), 양끝 도형(각 6종) 지원
 * - 라벨 배지 앞의 점 제거 및 최대 8자 축약 표시
 */
const FloatingRelationEdge = memo(function FloatingRelationEdge({
  id,
  source,
  target,
  data,
}: EdgeProps<RelationFlowEdge>) {
  const sourceNode = useInternalNode(source);
  const targetNode = useInternalNode(target);

  if (!sourceNode || !targetNode) {
    return null;
  }

  const sourceHit = getNodeBorderIntersection(sourceNode, targetNode);
  const targetHit = getNodeBorderIntersection(targetNode, sourceNode);

  const curveType: RelationCurveType = data?.curveType || 'bezier';
  const lineStyle: RelationLineStyle = data?.lineStyle || 'solid';
  const startMarker: RelationMarkerShape = data?.startMarker || 'none';
  const endMarker: RelationMarkerShape = data?.endMarker || 'none';
  const color = data?.color || '#5E6AD2';
  const isDark = data?.isDark ?? true;
  const labelText = data?.labelText || '';

  let edgePath = '';
  let labelX = 0;
  let labelY = 0;

  if (curveType === 'straight') {
    [edgePath, labelX, labelY] = getStraightPath({
      sourceX: sourceHit.x,
      sourceY: sourceHit.y,
      targetX: targetHit.x,
      targetY: targetHit.y,
    });
  } else if (curveType === 'smoothstep') {
    [edgePath, labelX, labelY] = getSmoothStepPath({
      sourceX: sourceHit.x,
      sourceY: sourceHit.y,
      sourcePosition: sourceHit.position,
      targetX: targetHit.x,
      targetY: targetHit.y,
      targetPosition: targetHit.position,
      borderRadius: 12,
    });
  } else if (curveType === 'step') {
    [edgePath, labelX, labelY] = getSmoothStepPath({
      sourceX: sourceHit.x,
      sourceY: sourceHit.y,
      sourcePosition: sourceHit.position,
      targetX: targetHit.x,
      targetY: targetHit.y,
      targetPosition: targetHit.position,
      borderRadius: 0,
    });
  } else {
    [edgePath, labelX, labelY] = getBezierPath({
      sourceX: sourceHit.x,
      sourceY: sourceHit.y,
      sourcePosition: sourceHit.position,
      targetX: targetHit.x,
      targetY: targetHit.y,
      targetPosition: targetHit.position,
    });
  }

  const startMarkerId = `rel-marker-start-${id}`;
  const endMarkerId = `rel-marker-end-${id}`;
  const markerStartUrl =
    startMarker !== 'none' ? `url(#${startMarkerId})` : undefined;
  const markerEndUrl = endMarker !== 'none' ? `url(#${endMarkerId})` : undefined;

  const strokeDasharray =
    lineStyle === 'dashed'
      ? '7, 5'
      : lineStyle === 'dotted'
      ? '2, 4'
      : undefined;

  const displayLabel = formatCanvasLabel(labelText);

  return (
    <>
      {(startMarker !== 'none' || endMarker !== 'none') && (
        <defs>
          {renderMarkerDef(startMarkerId, startMarker, color)}
          {renderMarkerDef(endMarkerId, endMarker, color)}
        </defs>
      )}

      <BaseEdge
        id={id}
        path={edgePath}
        style={{
          stroke: color,
          strokeWidth: lineStyle === 'dotted' ? 2.5 : 2.2,
          strokeDasharray,
          strokeLinecap: lineStyle === 'dotted' ? 'round' : 'butt',
        }}
        markerStart={markerStartUrl}
        markerEnd={markerEndUrl}
        interactionWidth={24}
      />

      {displayLabel && (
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
              title={`${labelText} (클릭하여 관계 편집 또는 삭제)`}
              className={`px-2 py-0.5 rounded-md text-[10px] font-bold border shadow-sm transition-transform hover:scale-105 cursor-pointer ${
                isDark
                  ? 'bg-[#121316]/95 text-[#EDEDEF]'
                  : 'bg-white/95 text-[#121316]'
              }`}
              style={{
                borderColor: `${color}66`,
              }}
            >
              {displayLabel}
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
  const { user } = useAuth();
  const userId = user?.id ?? null;

  // 미니 아카이브 모달 오픈 및 카테고리/검색 필터 상태
  const [isSelectModalOpen, setIsSelectModalOpen] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<ArchiveCategory | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // 인터랙티브 관계선 그리기 모드 (Easy Connect) 및 영역 드래그 다중 선택 모드
  const [isConnectMode, setIsConnectMode] = useState(false);
  const [isSelectMode, setIsSelectMode] = useState(false);

  // 루트 컨테이너, 캔버스 래퍼 및 플로팅 팝업 참조
  const rootContainerRef = useRef<HTMLDivElement>(null);
  const canvasWrapperRef = useRef<HTMLDivElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const edgeEditorRef = useRef<HTMLDivElement>(null);
  const relNameInputRef = useRef<HTMLInputElement>(null);
  const lastPointerPosRef = useRef<{ x: number; y: number }>({ x: 220, y: 140 });
  const isCanvasActiveRef = useRef(false);

  // 우클릭 컨텍스트 메뉴 상태 및 관계선 직접 편집 팝오버 상태
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [edgeEditor, setEdgeEditor] = useState<EdgeEditorState | null>(null);

  // 관계 생성/편집 입력 폼 상태
  const [targetNodeId, setTargetNodeId] = useState('');
  const [relLabel, setRelLabel] = useState('');
  const [relColor, setRelColor] = useState('#2ECC71');
  const [relLineStyle, setRelLineStyle] = useState<RelationLineStyle>('solid');
  const [relCurveType, setRelCurveType] = useState<RelationCurveType>('bezier');
  const [relStartMarker, setRelStartMarker] = useState<RelationMarkerShape>('none');
  const [relEndMarker, setRelEndMarker] = useState<RelationMarkerShape>('none');

  // 필수 입력 검증 및 서식 UI 제어 상태
  const [relNameError, setRelNameError] = useState('');
  const [templateNotice, setTemplateNotice] = useState('');
  const [isTemplateListOpen, setIsTemplateListOpen] = useState(false);

  // SEC-02 & SEC-03: 사용자별 스코핑 관계 서식 목록 (원자적 owner+dirty 상태로 초기 마운트·계정 전환 덮어쓰기 원천 차단)
  const [templatesState, setTemplatesState] = useState<{
    userId: string | null;
    items: RelationPresetTemplate[];
    dirty: boolean;
  }>({
    userId: null,
    items: DEFAULT_RELATION_TEMPLATES,
    dirty: false,
  });
  const relationTemplates = templatesState.items;
  const setRelationTemplates = useCallback<Dispatch<SetStateAction<RelationPresetTemplate[]>>>(
    (updater) => {
      setTemplatesState((prev) => ({
        userId: prev.userId,
        items: typeof updater === 'function' ? updater(prev.items) : updater,
        dirty: true,
      }));
    },
    []
  );

  useEffect(() => {
    if (!userId) {
      setTemplatesState({ userId: null, items: DEFAULT_RELATION_TEMPLATES, dirty: false });
      return;
    }
    const key = getRelationTemplatesStorageKey(userId);
    let nextTemplates: RelationPresetTemplate[] = DEFAULT_RELATION_TEMPLATES;
    try {
      const saved = safeGetItem(key);
      if (saved) {
        const parsed = filterValidRelationTemplates(JSON.parse(saved));
        if (parsed.length > 0) {
          nextTemplates = parsed;
        }
      }
    } catch (e) {
      console.error(e);
    }
    setTemplatesState({ userId, items: nextTemplates, dirty: false });
  }, [userId]);

  useEffect(() => {
    if (!userId || !templatesState.dirty || templatesState.userId !== userId) return;
    safeSetItem(getRelationTemplatesStorageKey(userId), JSON.stringify(templatesState.items));
  }, [templatesState, userId]);

  // 프로젝트별 관계선 스토리지 키
  const effectiveProjectId = useMemo(
    () => projectId || archiveItems[0]?.projectId || 'default',
    [projectId, archiveItems]
  );
  const effectiveProjectKey = useMemo(
    () => `novelflow_relation_links_${effectiveProjectId}`,
    [effectiveProjectId]
  );

  // 동적 관계선 목록 상태 (원자적 projectKey+dirty 상태로 초기 마운트·프로젝트 전환 덮어쓰기 원천 차단)
  const [linksState, setLinksState] = useState<{
    projectKey: string;
    items: RelationEdgeItem[];
    dirty: boolean;
  }>(() => {
    if (!userId || !isProjectCacheOwnedBy(effectiveProjectId, userId)) {
      return { projectKey: effectiveProjectKey, items: [], dirty: false };
    }
    try {
      const saved = safeGetItem(effectiveProjectKey);
      if (saved) {
        return {
          projectKey: effectiveProjectKey,
          items: filterValidRelationLinks(JSON.parse(saved)),
          dirty: false,
        };
      }
    } catch (e) {
      console.error(e);
    }
    return { projectKey: effectiveProjectKey, items: [], dirty: false };
  });
  const relationLinks = linksState.items;
  const setRelationLinks = useCallback<Dispatch<SetStateAction<RelationEdgeItem[]>>>(
    (updater) => {
      setLinksState((prev) => ({
        projectKey: prev.projectKey,
        items: typeof updater === 'function' ? updater(prev.items) : updater,
        dirty: true,
      }));
    },
    []
  );

  // Undo / Redo 통합 히스토리 스택 참조 및 툴바 버튼 활성 카운트 상태
  const historyRef = useRef<{
    undo: RelationHistorySnapshot[];
    redo: RelationHistorySnapshot[];
  }>({ undo: [], redo: [] });
  const latestStateRef = useRef<RelationHistorySnapshot>({
    nodes: relationNodes,
    links: relationLinks,
  });
  const dragStartSnapshotRef = useRef<RelationHistorySnapshot | null>(null);
  const [historyCounts, setHistoryCounts] = useState<{ undo: number; redo: number }>({
    undo: 0,
    redo: 0,
  });

  useEffect(() => {
    latestStateRef.current = {
      nodes: relationNodes,
      links: relationLinks,
    };
  }, [relationNodes, relationLinks]);

  const pushHistory = useCallback((customSnapshot?: RelationHistorySnapshot) => {
    const base = customSnapshot ?? latestStateRef.current;
    const cloned: RelationHistorySnapshot = {
      nodes: structuredClone(base.nodes),
      links: structuredClone(base.links),
    };
    const nextUndo = [...historyRef.current.undo, cloned];
    if (nextUndo.length > MAX_HISTORY_STEPS) {
      nextUndo.shift();
    }
    historyRef.current = {
      undo: nextUndo,
      redo: [],
    };
    setHistoryCounts({ undo: nextUndo.length, redo: 0 });
  }, []);

  const handleUndo = useCallback(() => {
    if (historyRef.current.undo.length === 0) return;

    const prevSnapshot = historyRef.current.undo[historyRef.current.undo.length - 1];
    const nextUndo = historyRef.current.undo.slice(0, -1);
    const currentSnapshot: RelationHistorySnapshot = {
      nodes: structuredClone(latestStateRef.current.nodes),
      links: structuredClone(latestStateRef.current.links),
    };
    const nextRedo = [...historyRef.current.redo, currentSnapshot];
    if (nextRedo.length > MAX_HISTORY_STEPS) {
      nextRedo.shift();
    }

    historyRef.current = { undo: nextUndo, redo: nextRedo };
    dragStartSnapshotRef.current = null;
    const restoredNodes = structuredClone(prevSnapshot.nodes);
    const restoredLinks = structuredClone(prevSnapshot.links);
    latestStateRef.current = { nodes: restoredNodes, links: restoredLinks };

    setRelationNodes(restoredNodes);
    setRelationLinks(restoredLinks);
    setContextMenu(null);
    setEdgeEditor(null);
    setHistoryCounts({ undo: nextUndo.length, redo: nextRedo.length });
  }, [setRelationNodes, setRelationLinks]);

  const handleRedo = useCallback(() => {
    if (historyRef.current.redo.length === 0) return;

    const nextSnapshot = historyRef.current.redo[historyRef.current.redo.length - 1];
    const nextRedo = historyRef.current.redo.slice(0, -1);
    const currentSnapshot: RelationHistorySnapshot = {
      nodes: structuredClone(latestStateRef.current.nodes),
      links: structuredClone(latestStateRef.current.links),
    };
    const nextUndo = [...historyRef.current.undo, currentSnapshot];
    if (nextUndo.length > MAX_HISTORY_STEPS) {
      nextUndo.shift();
    }

    historyRef.current = { undo: nextUndo, redo: nextRedo };
    dragStartSnapshotRef.current = null;
    const restoredNodes = structuredClone(nextSnapshot.nodes);
    const restoredLinks = structuredClone(nextSnapshot.links);
    latestStateRef.current = { nodes: restoredNodes, links: restoredLinks };

    setRelationNodes(restoredNodes);
    setRelationLinks(restoredLinks);
    setContextMenu(null);
    setEdgeEditor(null);
    setHistoryCounts({ undo: nextUndo.length, redo: nextRedo.length });
  }, [setRelationNodes, setRelationLinks]);

  // 프로젝트 전환 시 해당 프로젝트의 관계선 복원 및 히스토리 스택 초기화
  useEffect(() => {
    historyRef.current = { undo: [], redo: [] };
    dragStartSnapshotRef.current = null;
    setHistoryCounts({ undo: 0, redo: 0 });

    if (!userId || !isProjectCacheOwnedBy(effectiveProjectId, userId)) {
      setLinksState({ projectKey: effectiveProjectKey, items: [], dirty: false });
      return;
    }

    let nextLinks: RelationEdgeItem[] = [];
    try {
      const saved = safeGetItem(effectiveProjectKey);
      if (saved) {
        nextLinks = filterValidRelationLinks(JSON.parse(saved));
      }
    } catch (e) {
      console.error(e);
    }
    setLinksState({ projectKey: effectiveProjectKey, items: nextLinks, dirty: false });
  }, [effectiveProjectKey, effectiveProjectId, userId]);

  // 관계선 변경 시 자동 저장
  useEffect(() => {
    if (
      !userId ||
      !linksState.dirty ||
      linksState.projectKey !== effectiveProjectKey ||
      !isProjectCacheOwnedBy(effectiveProjectId, userId)
    ) {
      return;
    }
    safeSetItem(effectiveProjectKey, JSON.stringify(linksState.items));
  }, [linksState, effectiveProjectKey, effectiveProjectId, userId]);

  // 아카이브에서 캐릭터/항목 삭제 시 연결된 관계선 실시간 연쇄 정리 (분할 화면 동시 마운트 대응)
  useEffect(() => {
    const handlePruneLinks = (e: Event) => {
      const detail = (e as CustomEvent<{ projectId?: string; removedNodeIds?: string[] }>).detail;
      if (!detail || !Array.isArray(detail.removedNodeIds) || detail.removedNodeIds.length === 0) {
        return;
      }
      const currentPid = projectId || archiveItems[0]?.projectId || 'default';
      if (detail.projectId && detail.projectId !== currentPid) return;

      const removedSet = new Set(detail.removedNodeIds);
      setRelationLinks((prev) =>
        prev.filter((link) => !removedSet.has(link.from) && !removedSet.has(link.to))
      );
      setContextMenu((prev) => (prev && removedSet.has(prev.nodeId) ? null : prev));
      setEdgeEditor((prev) =>
        prev && (removedSet.has(prev.fromId) || removedSet.has(prev.toId)) ? null : prev
      );
    };

    window.addEventListener('novelflow:prune-relation-links', handlePruneLinks);
    return () => window.removeEventListener('novelflow:prune-relation-links', handlePruneLinks);
  }, [projectId, archiveItems, setRelationLinks]);

  // 컨테이너 경계 내 팝오버 좌표 클램핑 헬퍼
  const clampToCanvas = useCallback(
    (rawX: number, rawY: number, popWidth = 310, popHeight = 460) => {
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

  // 폼 상태 초기화 헬퍼
  const loadRelationItemToForm = useCallback((item?: RelationEdgeItem) => {
    setRelNameError('');
    setTemplateNotice('');
    setIsTemplateListOpen(false);

    if (item) {
      setRelLabel(item.label);
      setRelColor(item.color);
      setRelLineStyle(resolveLineStyle(item));
      setRelCurveType(resolveCurveType(item));
      setRelStartMarker(resolveStartMarker(item));
      setRelEndMarker(resolveEndMarker(item));
    } else {
      setRelLabel('');
      setRelColor('#2ECC71');
      setRelLineStyle('solid');
      setRelCurveType('bezier');
      setRelStartMarker('none');
      setRelEndMarker('none');
    }
  }, []);

  // 관계선 클릭/라벨 클릭 시 편집 팝오버 오픈
  const openEdgeEditorById = useCallback(
    (edgeId: string, clientX: number, clientY: number) => {
      const found = relationLinks.find((l) => l.id === edgeId);
      if (!found) return;

      const rect = canvasWrapperRef.current?.getBoundingClientRect();
      const rawX = rect ? clientX - rect.left : lastPointerPosRef.current.x;
      const rawY = rect ? clientY - rect.top : lastPointerPosRef.current.y;
      const { x, y } = clampToCanvas(rawX, rawY, 310, 460);

      setContextMenu(null);
      loadRelationItemToForm(found);
      setEdgeEditor({
        edgeId: found.id,
        fromId: found.from,
        toId: found.to,
        x,
        y,
      });
    },
    [relationLinks, clampToCanvas, loadRelationItemToForm]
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

  // ReactFlow 제어용 로컬 노드 상태
  const [nodes, setNodes] = useState<RelationFlowNode[]>(() =>
    createFlowNodes(relationNodes, isDark, isConnectMode)
  );

  useEffect(() => {
    setNodes((prevNodes) => {
      const selectedLookup: { [key: string]: boolean } = {};
      if (!isConnectMode) {
        for (const pn of prevNodes) {
          if (pn.selected) {
            selectedLookup[pn.id] = true;
          }
        }
      }
      return createFlowNodes(relationNodes, isDark, isConnectMode).map((nextNode) =>
        selectedLookup[nextNode.id] ? { ...nextNode, selected: true } : nextNode
      );
    });
  }, [relationNodes, isDark, isConnectMode, createFlowNodes]);

  const onNodesChange = useCallback((changes: NodeChange<RelationFlowNode>[]) => {
    setNodes((nds) => applyNodeChanges(changes, nds));
  }, []);

  const selectedNodes = useMemo(
    () => nodes.filter((n) => Boolean(n.selected)),
    [nodes]
  );

  const selectedNodeIds = useMemo(
    () => selectedNodes.map((n) => n.id),
    [selectedNodes]
  );

  const clearNodeSelection = useCallback(() => {
    setNodes((prev) =>
      prev.some((n) => n.selected)
        ? prev.map((n) => (n.selected ? { ...n, selected: false } : n))
        : prev
    );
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
        data: {
          labelText: line.label,
          color: line.color,
          lineStyle: resolveLineStyle(line),
          curveType: resolveCurveType(line),
          startMarker: resolveStartMarker(line),
          endMarker: resolveEndMarker(line),
          isDark,
          onSelectEdge: openEdgeEditorById,
        },
      });
    }
    return result;
  }, [relationLinks, nodes, isDark, openEdgeEditorById]);

  // 드래그 시작 시 이동 전 스냅샷을 캡처하여 실제 이동 발생 시에만 Undo 스택에 1회 적재
  const captureDragStartSnapshot = useCallback(() => {
    setContextMenu(null);
    setEdgeEditor(null);
    dragStartSnapshotRef.current = {
      nodes: structuredClone(latestStateRef.current.nodes),
      links: structuredClone(latestStateRef.current.links),
    };
  }, []);

  // 단일/다중 노드 드래그 완료 시 이동된 모든 노드의 좌표를 상위 전역 상태에 일괄 동기화
  const syncDraggedNodesPosition = useCallback(
    (draggedNodes: RelationFlowNode[]) => {
      const startSnapshot = dragStartSnapshotRef.current;
      dragStartSnapshotRef.current = null;

      if (!draggedNodes || draggedNodes.length === 0) return;
      const posLookup: { [key: string]: { x: number; y: number } } = {};
      for (const dn of draggedNodes) {
        posLookup[dn.id] = { x: dn.position.x, y: dn.position.y };
      }

      const baselineNodes = startSnapshot ? startSnapshot.nodes : latestStateRef.current.nodes;
      let hasMoved = false;
      for (const bn of baselineNodes) {
        const nextPos = posLookup[bn.id];
        if (
          nextPos &&
          (Math.abs(bn.x - nextPos.x) > 0.5 || Math.abs(bn.y - nextPos.y) > 0.5)
        ) {
          hasMoved = true;
          break;
        }
      }

      if (!hasMoved) return;

      pushHistory(startSnapshot ?? undefined);

      const nextNodes = latestStateRef.current.nodes.map((n) => {
        const nextPos = posLookup[n.id];
        return nextPos ? { ...n, x: nextPos.x, y: nextPos.y } : n;
      });
      latestStateRef.current = {
        nodes: nextNodes,
        links: latestStateRef.current.links,
      };

      setRelationNodes((prev) =>
        prev.map((n) => {
          const nextPos = posLookup[n.id];
          return nextPos ? { ...n, x: nextPos.x, y: nextPos.y } : n;
        })
      );
    },
    [pushHistory, setRelationNodes]
  );

  const onNodeDragStop: OnNodeDrag<RelationFlowNode> = useCallback(
    (_event, node, draggedNodes) => {
      syncDraggedNodesPosition(
        draggedNodes && draggedNodes.length > 0 ? draggedNodes : [node]
      );
    },
    [syncDraggedNodesPosition]
  );

  const onSelectionDragStop: SelectionDragHandler<RelationFlowNode> = useCallback(
    (_event, draggedNodes) => {
      syncDraggedNodesPosition(draggedNodes);
    },
    [syncDraggedNodesPosition]
  );

  // @xyflow/react 내장 인터랙티브 연결 핸들러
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
      loadRelationItemToForm(existing);

      const { x, y } = clampToCanvas(
        lastPointerPosRef.current.x,
        lastPointerPosRef.current.y,
        310,
        460
      );

      setEdgeEditor({
        edgeId: existing?.id,
        fromId: sourceId,
        toId: targetId,
        x,
        y,
      });
    },
    [relationLinks, clampToCanvas, loadRelationItemToForm]
  );

  const onEdgeClick: EdgeMouseHandler<RelationFlowEdge> = useCallback(
    (event, edge) => {
      event.stopPropagation();
      openEdgeEditorById(edge.id, event.clientX, event.clientY);
    },
    [openEdgeEditorById]
  );

  // 캐릭터 노드 우클릭 시 플로팅 편집 메뉴 오픈
  const onNodeContextMenu: NodeMouseHandler<RelationFlowNode> = useCallback(
    (event, node) => {
      event.preventDefault();
      event.stopPropagation();

      const rect = canvasWrapperRef.current?.getBoundingClientRect();
      if (!rect) return;

      const { x: clampedX, y: clampedY } = clampToCanvas(
        event.clientX - rect.left,
        event.clientY - rect.top,
        310,
        460
      );

      const otherNodes = relationNodes.filter((n) => n.id !== node.id);
      setTargetNodeId(otherNodes[0]?.id || '');
      loadRelationItemToForm(undefined);
      setEdgeEditor(null);

      setContextMenu({
        nodeId: node.id,
        x: clampedX,
        y: clampedY,
        view: 'main',
      });
    },
    [relationNodes, clampToCanvas, loadRelationItemToForm]
  );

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

  // 지정한 속성값으로 두 노드 간 관계선 생성/갱신
  const upsertRelationLinkWithValues = useCallback(
    (
      sourceId: string,
      destId: string,
      values: {
        label: string;
        color: string;
        lineStyle: RelationLineStyle;
        curveType: RelationCurveType;
        startMarker: RelationMarkerShape;
        endMarker: RelationMarkerShape;
      }
    ) => {
      const trimmedLabel = values.label.trim();
      if (!sourceId || !destId || sourceId === destId || !trimmedLabel) return;

      const currentLinks = latestStateRef.current.links;
      const existingLink = currentLinks.find(
        (l) =>
          (l.from === sourceId && l.to === destId) ||
          (l.from === destId && l.to === sourceId)
      );
      if (
        existingLink &&
        existingLink.from === sourceId &&
        existingLink.to === destId &&
        existingLink.label === trimmedLabel &&
        existingLink.color === values.color &&
        resolveLineStyle(existingLink) === values.lineStyle &&
        resolveCurveType(existingLink) === values.curveType &&
        resolveStartMarker(existingLink) === values.startMarker &&
        resolveEndMarker(existingLink) === values.endMarker
      ) {
        return;
      }

      pushHistory();

      const existingIdxInRef = currentLinks.findIndex(
        (l) =>
          (l.from === sourceId && l.to === destId) ||
          (l.from === destId && l.to === sourceId)
      );
      const createdId = `rel-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const nextLinksSnapshot: RelationEdgeItem[] =
        existingIdxInRef !== -1
          ? currentLinks.map((item, idx) =>
              idx === existingIdxInRef
                ? {
                    ...item,
                    from: sourceId,
                    to: destId,
                    label: trimmedLabel,
                    color: values.color,
                    lineStyle: values.lineStyle,
                    curveType: values.curveType,
                    startMarker: values.startMarker,
                    endMarker: values.endMarker,
                    dashed: values.lineStyle === 'dashed' || values.lineStyle === 'dotted',
                    directed: values.endMarker !== 'none',
                  }
                : item
            )
          : [
              ...currentLinks,
              {
                id: createdId,
                from: sourceId,
                to: destId,
                label: trimmedLabel,
                color: values.color,
                lineStyle: values.lineStyle,
                curveType: values.curveType,
                startMarker: values.startMarker,
                endMarker: values.endMarker,
                dashed: values.lineStyle === 'dashed' || values.lineStyle === 'dotted',
                directed: values.endMarker !== 'none',
              },
            ];
      latestStateRef.current = {
        nodes: latestStateRef.current.nodes,
        links: nextLinksSnapshot,
      };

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
                  color: values.color,
                  lineStyle: values.lineStyle,
                  curveType: values.curveType,
                  startMarker: values.startMarker,
                  endMarker: values.endMarker,
                  dashed: values.lineStyle === 'dashed' || values.lineStyle === 'dotted',
                  directed: values.endMarker !== 'none',
                }
              : item
          );
        }

        const newLink: RelationEdgeItem = {
          id: createdId,
          from: sourceId,
          to: destId,
          label: trimmedLabel,
          color: values.color,
          lineStyle: values.lineStyle,
          curveType: values.curveType,
          startMarker: values.startMarker,
          endMarker: values.endMarker,
          dashed: values.lineStyle === 'dashed' || values.lineStyle === 'dotted',
          directed: values.endMarker !== 'none',
        };
        return [...prev, newLink];
      });
    },
    [pushHistory, setRelationLinks]
  );

  // 관계 명칭 필수 입력 검증 헬퍼
  const validateRequiredRelationName = useCallback(
    (customErrorMsg = '관계 명칭을 입력해 주세요. (필수 입력 항목)') => {
      if (!relLabel.trim()) {
        setRelNameError(customErrorMsg);
        setTemplateNotice('');
        setTimeout(() => {
          relNameInputRef.current?.focus();
        }, 0);
        return false;
      }
      setRelNameError('');
      return true;
    },
    [relLabel]
  );

  // 1) [즉시 삭제]: 확인 모달 없이 대상 캐릭터 및 연결된 관계선 즉시 캐스케이드 제거 (Undo 복구 가능)
  const deleteNodesImmediately = useCallback(
    (targetNodeIds: string[]) => {
      if (!targetNodeIds || targetNodeIds.length === 0) return;
      const deleteLookup: { [key: string]: boolean } = {};
      for (const id of targetNodeIds) {
        deleteLookup[id] = true;
      }
      const hasExistingTarget = latestStateRef.current.nodes.some((n) =>
        Boolean(deleteLookup[n.id])
      );
      if (!hasExistingTarget) return;

      pushHistory();
      latestStateRef.current = {
        nodes: latestStateRef.current.nodes.filter((n) => !deleteLookup[n.id]),
        links: latestStateRef.current.links.filter(
          (link) => !deleteLookup[link.from] && !deleteLookup[link.to]
        ),
      };

      setRelationNodes((prev) => prev.filter((n) => !deleteLookup[n.id]));
      setRelationLinks((prev) =>
        prev.filter((link) => !deleteLookup[link.from] && !deleteLookup[link.to])
      );
      setNodes((prev) => prev.filter((n) => !deleteLookup[n.id]));
      setContextMenu(null);
      setEdgeEditor(null);
    },
    [pushHistory, setRelationNodes, setRelationLinks]
  );

  const handleDeleteNodeFromCanvas = () => {
    if (!contextMenu) return;
    deleteNodesImmediately([contextMenu.nodeId]);
  };

  // 화면 분할(Split View) 환경에서 현재 관계 캔버스 패널(모달 포함)이 마지막 포인터 상호작용 패널인지 상시 추적
  useEffect(() => {
    const handleDocumentPointerDown = (e: PointerEvent) => {
      const target = e.target as globalThis.Node | null;
      isCanvasActiveRef.current = Boolean(
        target && rootContainerRef.current?.contains(target)
      );
    };

    document.addEventListener('pointerdown', handleDocumentPointerDown, true);
    return () => {
      document.removeEventListener('pointerdown', handleDocumentPointerDown, true);
    };
  }, []);

  // 캔버스 단축키(Ctrl+Z Undo / Ctrl+Y·Ctrl+Shift+Z Redo / Delete·Backspace 즉시 삭제 / Escape 선택 해제) 및 인풋·타 패널 가드
  useEffect(() => {
    const isEditableTarget = (el: EventTarget | null): boolean => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (el.isContentEditable) return true;
      return Boolean(
        el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')
      );
    };

    const handleCanvasKeyDown = (e: KeyboardEvent) => {
      if (
        !rootContainerRef.current ||
        !canvasWrapperRef.current ||
        canvasWrapperRef.current.offsetParent === null
      ) {
        return;
      }
      if (e.isComposing) return;

      const activeEl = document.activeElement;
      if (
        activeEl instanceof HTMLElement &&
        activeEl !== document.body &&
        activeEl !== document.documentElement &&
        !rootContainerRef.current.contains(activeEl)
      ) {
        return;
      }
      if (
        activeEl instanceof HTMLElement &&
        activeEl.closest('[role="dialog"], [aria-modal="true"]') &&
        !rootContainerRef.current.contains(activeEl)
      ) {
        return;
      }
      if (!isCanvasActiveRef.current) {
        return;
      }
      if (
        isSelectModalOpen ||
        isEditableTarget(e.target) ||
        isEditableTarget(document.activeElement)
      ) {
        return;
      }

      const isMod = e.ctrlKey || e.metaKey;
      const keyLower = e.key.toLowerCase();
      const isZKey = e.code === 'KeyZ' || keyLower === 'z';
      const isYKey = e.code === 'KeyY' || keyLower === 'y';

      if (isMod && !e.altKey) {
        if (isZKey) {
          e.preventDefault();
          if (e.shiftKey) {
            handleRedo();
          } else {
            handleUndo();
          }
          return;
        }
        if (isYKey && !e.shiftKey) {
          e.preventDefault();
          handleRedo();
          return;
        }
      }

      if (e.key === 'Escape') {
        if (!contextMenu && !edgeEditor && !isConnectMode && selectedNodeIds.length > 0) {
          clearNodeSelection();
        }
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (
          contextMenu ||
          edgeEditor ||
          isConnectMode ||
          e.metaKey ||
          e.ctrlKey ||
          e.altKey
        ) {
          return;
        }
        if (selectedNodeIds.length > 0) {
          e.preventDefault();
          deleteNodesImmediately(selectedNodeIds);
        }
      }
    };

    document.addEventListener('keydown', handleCanvasKeyDown);
    return () => {
      document.removeEventListener('keydown', handleCanvasKeyDown);
    };
  }, [
    selectedNodeIds,
    isSelectModalOpen,
    contextMenu,
    edgeEditor,
    isConnectMode,
    clearNodeSelection,
    deleteNodesImmediately,
    handleUndo,
    handleRedo,
  ]);

  // 2) [관계 형성 - 우클릭 메뉴]: 이름 필수 검증 후 관계선 연결
  const handleCreateRelation = () => {
    if (!contextMenu || !targetNodeId) return;
    if (!validateRequiredRelationName()) return;

    upsertRelationLinkWithValues(contextMenu.nodeId, targetNodeId, {
      label: relLabel,
      color: relColor,
      lineStyle: relLineStyle,
      curveType: relCurveType,
      startMarker: relStartMarker,
      endMarker: relEndMarker,
    });
    setContextMenu((prev) => (prev ? { ...prev, view: 'view_rel' } : null));
  };

  // 2-B) [관계선 그리기 / 클릭 편집 저장]: 이름 필수 검증 후 저장
  const handleSaveEdgeEditor = () => {
    if (!edgeEditor) return;
    if (!validateRequiredRelationName()) return;

    upsertRelationLinkWithValues(edgeEditor.fromId, edgeEditor.toId, {
      label: relLabel,
      color: relColor,
      lineStyle: relLineStyle,
      curveType: relCurveType,
      startMarker: relStartMarker,
      endMarker: relEndMarker,
    });
    setEdgeEditor(null);
  };

  // 3) [서식 저장]: 이름 필수 입력 검증 후 현재 스타일을 서식 목록에 저장
  const handleSavePresetTemplate = () => {
    if (!validateRequiredRelationName('서식을 저장하려면 관계 명칭을 입력해 주세요.')) {
      return;
    }
    const trimmedName = relLabel.trim();

    setRelationTemplates((prev) => {
      const existingIdx = prev.findIndex(
        (t) => t.name.toLowerCase() === trimmedName.toLowerCase()
      );
      const nextTemplate: RelationPresetTemplate = {
        id:
          existingIdx !== -1
            ? prev[existingIdx].id
            : `tpl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: trimmedName,
        color: relColor,
        lineStyle: relLineStyle,
        curveType: relCurveType,
        startMarker: relStartMarker,
        endMarker: relEndMarker,
      };

      if (existingIdx !== -1) {
        return prev.map((t, idx) => (idx === existingIdx ? nextTemplate : t));
      }
      return [...prev, nextTemplate];
    });

    setTemplateNotice(`'${trimmedName}' 서식이 저장되었습니다.`);
    setIsTemplateListOpen(true);
  };

  // 4) [서식 적용]: 선택한 서식으로 폼 채우기 + 현재 관계선에 즉시 반영
  const handleApplyPresetTemplate = (tpl: RelationPresetTemplate) => {
    setRelLabel(tpl.name);
    setRelColor(tpl.color);
    setRelLineStyle(tpl.lineStyle);
    setRelCurveType(tpl.curveType);
    setRelStartMarker(tpl.startMarker);
    setRelEndMarker(tpl.endMarker);
    setRelNameError('');
    setTemplateNotice(`'${tpl.name}' 서식이 적용되었습니다.`);

    // 현재 관계선을 편집/생성 중인 경우 즉시 해당 서식으로 관계선 데이터 수정 반영
    if (edgeEditor) {
      upsertRelationLinkWithValues(edgeEditor.fromId, edgeEditor.toId, {
        label: tpl.name,
        color: tpl.color,
        lineStyle: tpl.lineStyle,
        curveType: tpl.curveType,
        startMarker: tpl.startMarker,
        endMarker: tpl.endMarker,
      });
    } else if (contextMenu && contextMenu.view === 'create_rel' && targetNodeId) {
      upsertRelationLinkWithValues(contextMenu.nodeId, targetNodeId, {
        label: tpl.name,
        color: tpl.color,
        lineStyle: tpl.lineStyle,
        curveType: tpl.curveType,
        startMarker: tpl.startMarker,
        endMarker: tpl.endMarker,
      });
    }
  };

  // 5) [서식 즉시 삭제]: 확인창 없이 바로 삭제
  const handleDeleteTemplate = (templateId: string) => {
    setRelationTemplates((prev) => prev.filter((t) => t.id !== templateId));
    setTemplateNotice('서식이 삭제되었습니다.');
  };

  // 6) [관계 제거]: 특정 관계선 단건 삭제
  const handleRemoveRelation = (linkId: string) => {
    if (!latestStateRef.current.links.some((l) => l.id === linkId)) return;
    pushHistory();
    latestStateRef.current = {
      nodes: latestStateRef.current.nodes,
      links: latestStateRef.current.links.filter((l) => l.id !== linkId),
    };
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

  // 이미 캔버스에 추가되었는지 확인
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
    if (isNodeAdded(item)) return;

    const catConfig = CATEGORY_MAP[item.category] || CATEGORY_MAP.etc;
    const newId = crypto.randomUUID();
    const newNode: Node = {
      id: newId,
      name: item.name,
      summary: item.summary,
      description: item.description,
      x: Math.round(150 + Math.random() * 200),
      y: Math.round(150 + Math.random() * 200),
      color: catConfig.nodeColor,
      archiveItemId: item.id,
    };

    pushHistory();
    latestStateRef.current = {
      nodes: [...latestStateRef.current.nodes, newNode],
      links: latestStateRef.current.links,
    };
    setRelationNodes((prev) => [...prev, newNode]);
  };

  const edgeFromNode = edgeEditor
    ? relationNodes.find((n) => n.id === edgeEditor.fromId) || null
    : null;
  const edgeToNode = edgeEditor
    ? relationNodes.find((n) => n.id === edgeEditor.toId) || null
    : null;

  /**
   * 관계 생성 / 수정 공통 컨트롤 섹션 렌더러
   * 구조: 관계 명칭(필수) -> 색상 -> 선 유형 선택 -> 모서리 유형 선택(+양끝 도형 개별 설정) -> 서식 저장 / 서식 적용
   */
  const renderRelationStyleFormFields = (onEnterSubmit: () => void) => (
    <div className="space-y-3">
      {/* 1. 관계 명칭 (필수 입력 항목) */}
      <div>
        <div className="flex items-center justify-between mb-1">
          <label
            className={`block text-[11px] font-bold ${
              isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'
            }`}
          >
            관계 명칭 <span className="text-red-400">*</span>
          </label>
          <span className="text-[10px] opacity-60">
            캔버스 최대 {MAX_CANVAS_LABEL_CHARS}자 표시
          </span>
        </div>
        <input
          ref={relNameInputRef}
          type="text"
          value={relLabel}
          onChange={(e) => {
            setRelLabel(e.target.value);
            if (e.target.value.trim()) {
              setRelNameError('');
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onEnterSubmit();
            }
          }}
          placeholder="관계 명칭을 입력하세요 (필수)"
          className={`w-full px-2.5 py-1.5 rounded-xl text-xs border outline-none transition-colors ${
            relNameError
              ? 'border-red-500 bg-red-500/5 focus:border-red-500'
              : isDark
              ? 'bg-[#181920] border-white/[0.1] text-white focus:border-[#5E6AD2]'
              : 'bg-gray-50 border-black/[0.1] text-[#121316] focus:border-[#5E6AD2]'
          }`}
        />
        {relNameError && (
          <p className="mt-1 text-[11px] font-semibold text-red-400 flex items-center gap-1">
            <AlertCircle className="w-3 h-3 shrink-0" />
            <span>{relNameError}</span>
          </p>
        )}
      </div>

      {/* 2. 색상 선택 */}
      <div>
        <label
          className={`block text-[11px] font-bold mb-1 ${
            isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'
          }`}
        >
          색상
        </label>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {QUICK_COLOR_SWATCHES.map((swatch) => (
              <button
                key={swatch}
                type="button"
                onClick={() => setRelColor(swatch)}
                title={swatch}
                className={`w-5 h-5 rounded-full border transition-transform cursor-pointer ${
                  relColor.toLowerCase() === swatch.toLowerCase()
                    ? 'scale-115 ring-2 ring-[#5E6AD2] border-white'
                    : 'border-white/20 hover:scale-105'
                }`}
                style={{ backgroundColor: swatch }}
              />
            ))}
          </div>
          <label
            className={`px-2 py-1 rounded-lg border text-[10px] font-mono font-bold flex items-center gap-1.5 cursor-pointer ${
              isDark
                ? 'bg-[#181920] border-white/[0.1] text-[#EDEDEF]'
                : 'bg-gray-50 border-black/[0.1] text-[#121316]'
            }`}
            title="사용자 정의 색상 선택"
          >
            <input
              type="color"
              value={relColor}
              onChange={(e) => setRelColor(e.target.value)}
              className="w-4 h-4 rounded cursor-pointer bg-transparent border-0 p-0"
            />
            <span>{relColor.toUpperCase()}</span>
          </label>
        </div>
      </div>

      {/* 3. 선 유형 선택 (실선 / 파선 / 점선) */}
      <div>
        <label
          className={`block text-[11px] font-bold mb-1 ${
            isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'
          }`}
        >
          선 유형 선택
        </label>
        <div className="grid grid-cols-3 gap-1">
          {LINE_STYLE_OPTIONS.map((opt) => {
            const active = relLineStyle === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setRelLineStyle(opt.value)}
                className={`px-2 py-1.5 rounded-lg text-[11px] font-bold border transition-all cursor-pointer ${
                  active
                    ? 'bg-[#5E6AD2]/20 border-[#5E6AD2] text-[#7480E2]'
                    : isDark
                    ? 'bg-white/[0.02] border-white/[0.07] text-[#A1A1AA] hover:bg-white/[0.06]'
                    : 'bg-black/[0.02] border-black/[0.07] text-[#55555A] hover:bg-black/[0.05]'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 4. 모서리 유형 선택 & 양끝 도형 개별 설정 */}
      <div>
        <label
          className={`block text-[11px] font-bold mb-1 ${
            isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'
          }`}
        >
          모서리 유형 선택
        </label>
        <div className="grid grid-cols-4 gap-1">
          {CURVE_TYPE_OPTIONS.map((opt) => {
            const active = relCurveType === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setRelCurveType(opt.value)}
                className={`px-1.5 py-1.5 rounded-lg text-[10px] font-bold border transition-all cursor-pointer truncate ${
                  active
                    ? 'bg-[#5E6AD2]/20 border-[#5E6AD2] text-[#7480E2]'
                    : isDark
                    ? 'bg-white/[0.02] border-white/[0.07] text-[#A1A1AA] hover:bg-white/[0.06]'
                    : 'bg-black/[0.02] border-black/[0.07] text-[#55555A] hover:bg-black/[0.05]'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* 양끝 도형 각각 개별 설정 */}
        <div className="grid grid-cols-2 gap-2 mt-2">
          <div>
            <label
              className={`block text-[10px] font-bold mb-1 ${
                isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'
              }`}
            >
              시작 끝 도형
            </label>
            <select
              value={relStartMarker}
              onChange={(e) =>
                setRelStartMarker(e.target.value as RelationMarkerShape)
              }
              className={`w-full px-2 py-1.5 rounded-lg text-[11px] font-semibold border outline-none cursor-pointer ${
                isDark
                  ? 'bg-[#181920] border-white/[0.1] text-white focus:border-[#5E6AD2]'
                  : 'bg-gray-50 border-black/[0.1] text-[#121316] focus:border-[#5E6AD2]'
              }`}
            >
              {MARKER_SHAPE_OPTIONS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label
              className={`block text-[10px] font-bold mb-1 ${
                isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'
              }`}
            >
              도착 끝 도형
            </label>
            <select
              value={relEndMarker}
              onChange={(e) =>
                setRelEndMarker(e.target.value as RelationMarkerShape)
              }
              className={`w-full px-2 py-1.5 rounded-lg text-[11px] font-semibold border outline-none cursor-pointer ${
                isDark
                  ? 'bg-[#181920] border-white/[0.1] text-white focus:border-[#5E6AD2]'
                  : 'bg-gray-50 border-black/[0.1] text-[#121316] focus:border-[#5E6AD2]'
              }`}
            >
              {MARKER_SHAPE_OPTIONS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* 5. 서식 저장 & 서식 적용 */}
      <div
        className={`pt-2 border-t space-y-2 ${
          isDark ? 'border-white/[0.07]' : 'border-black/[0.07]'
        }`}
      >
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={handleSavePresetTemplate}
            className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold border flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
              isDark
                ? 'bg-white/[0.04] border-white/[0.1] text-[#EDEDEF] hover:bg-white/[0.09]'
                : 'bg-black/[0.03] border-black/[0.1] text-[#121316] hover:bg-black/[0.07]'
            }`}
          >
            <BookmarkPlus className="w-3.5 h-3.5 text-[#5E6AD2]" />
            <span>서식 저장</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setIsTemplateListOpen((prev) => !prev);
            }}
            className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold border flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
              isTemplateListOpen
                ? 'bg-[#5E6AD2]/20 border-[#5E6AD2] text-[#7480E2]'
                : isDark
                ? 'bg-white/[0.04] border-white/[0.1] text-[#EDEDEF] hover:bg-white/[0.09]'
                : 'bg-black/[0.03] border-black/[0.1] text-[#121316] hover:bg-black/[0.07]'
            }`}
          >
            <BookmarkCheck className="w-3.5 h-3.5 text-emerald-400" />
            <span>서식 적용 ({relationTemplates.length})</span>
            <ChevronDown
              className={`w-3 h-3 transition-transform ${
                isTemplateListOpen ? 'rotate-180' : ''
              }`}
            />
          </button>
        </div>

        {templateNotice && (
          <p className="text-[10px] font-semibold text-emerald-400 px-1">
            {templateNotice}
          </p>
        )}

        {/* 저장된 서식 목록 드롭다운 (긴 이름은 최대 8자 폭 + 슬라이드 표시, 우측 X 즉시 삭제 버튼) */}
        {isTemplateListOpen && (
          <div
            className={`max-h-36 overflow-y-auto rounded-xl border p-1.5 space-y-1 ${
              isDark
                ? 'bg-[#0D0E12] border-white/[0.08]'
                : 'bg-gray-50 border-black/[0.08]'
            }`}
          >
            {relationTemplates.length > 0 ? (
              relationTemplates.map((tpl) => {
                const isLongName = tpl.name.length > MAX_CANVAS_LABEL_CHARS;
                const lineLabel =
                  LINE_STYLE_OPTIONS.find((o) => o.value === tpl.lineStyle)
                    ?.label || '실선';
                const curveLabel =
                  CURVE_TYPE_OPTIONS.find((o) => o.value === tpl.curveType)
                    ?.label || '곡선';

                return (
                  <div
                    key={tpl.id}
                    className={`group flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-lg border transition-colors ${
                      isDark
                        ? 'bg-white/[0.02] border-white/[0.06] hover:border-[#5E6AD2]/50 hover:bg-white/[0.06]'
                        : 'bg-white border-black/[0.06] hover:border-[#5E6AD2]/50 hover:bg-indigo-50/40'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleApplyPresetTemplate(tpl)}
                      title={`${tpl.name} 서식 즉시 적용`}
                      className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: tpl.color }}
                      />
                      {/* 최대 8자 기준 폭 고정 + 초과 시 텍스트 슬라이드 애니메이션 */}
                      <div className="w-[6.5rem] overflow-hidden whitespace-nowrap shrink-0">
                        <span
                          className={`text-[11px] font-bold ${
                            isLongName ? 'novelflow-marquee-track' : 'inline-block'
                          }`}
                        >
                          {tpl.name}
                        </span>
                      </div>
                      <span
                        className={`text-[9px] px-1.5 py-0.5 rounded font-semibold truncate ${
                          isDark
                            ? 'bg-white/[0.05] text-[#A1A1AA]'
                            : 'bg-black/[0.05] text-[#55555A]'
                        }`}
                      >
                        {lineLabel}·{curveLabel}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteTemplate(tpl.id);
                      }}
                      title="서식 삭제"
                      className={`p-1 rounded-md transition-colors cursor-pointer shrink-0 ${
                        isDark
                          ? 'text-[#A1A1AA] hover:text-red-400 hover:bg-red-500/15'
                          : 'text-[#71717A] hover:text-red-600 hover:bg-red-50'
                      }`}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })
            ) : (
              <p className="py-3 text-center text-[11px] opacity-60">
                저장된 관계 서식이 없습니다.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div
      ref={rootContainerRef}
      onPointerDownCapture={() => {
        isCanvasActiveRef.current = true;
      }}
      className="flex-1 h-full w-full overflow-hidden flex flex-col"
    >
      {/* 상단 고정 컨트롤 헤더 바: 캐릭터 추가, 이동/선택 모드, 실행 취소/다시 실행, 관계선 그리기 */}
      <div
        className={`px-4 py-2.5 shrink-0 select-none flex flex-wrap items-center gap-2 ${
          isDark ? 'bg-[#0D0E12]' : 'bg-white'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            setContextMenu(null);
            setEdgeEditor(null);
            setSearchQuery('');
            setSelectedCategory('all');
            setIsSelectModalOpen(true);
          }}
          className="px-3.5 py-1.5 bg-[#5E6AD2] hover:bg-[#7480E2] text-white text-xs font-bold rounded-lg transition-all duration-150 flex items-center gap-1.5 cursor-pointer shadow-sm shadow-[#5E6AD2]/20"
        >
          <Plus className="w-4 h-4" /> 캐릭터 추가
        </button>

        {/* 인터랙션 모드 토글: 이동 모드(화면 이동) / 선택 모드(영역 드래그) */}
        <div
          className={`p-0.5 rounded-lg border flex items-center gap-0.5 ${
            isDark
              ? 'bg-white/[0.04] border-white/[0.09]'
              : 'bg-black/[0.04] border-black/[0.08]'
          }`}
          role="group"
          aria-label="캔버스 조작 모드"
        >
          <button
            type="button"
            onClick={() => {
              setContextMenu(null);
              setEdgeEditor(null);
              setIsConnectMode(false);
              setIsSelectMode(false);
            }}
            title="화면 이동 모드 (빈 공간 드래그: 화면 이동 / Shift+드래그: 영역 선택)"
            className={`px-2.5 py-1 text-xs font-bold rounded-md transition-all duration-150 flex items-center gap-1.5 cursor-pointer ${
              !isSelectMode && !isConnectMode
                ? 'bg-[#5E6AD2] text-white shadow-sm'
                : isDark
                ? 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.08]'
                : 'text-[#55555A] hover:text-[#121316] hover:bg-black/[0.06]'
            }`}
          >
            <Hand className="w-3.5 h-3.5" />
            <span>이동 모드</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setContextMenu(null);
              setEdgeEditor(null);
              setIsConnectMode(false);
              setIsSelectMode(true);
            }}
            title="영역 선택 모드 (빈 공간 드래그: 다중 선택 / 우클릭·휠·Space+드래그: 화면 이동)"
            className={`px-2.5 py-1 text-xs font-bold rounded-md transition-all duration-150 flex items-center gap-1.5 cursor-pointer ${
              isSelectMode && !isConnectMode
                ? 'bg-[#5E6AD2] text-white shadow-sm'
                : isDark
                ? 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.08]'
                : 'text-[#55555A] hover:text-[#121316] hover:bg-black/[0.06]'
            }`}
          >
            <SquareDashedMousePointer className="w-3.5 h-3.5" />
            <span>선택 모드</span>
          </button>
        </div>

        {/* 실행 취소(Ctrl+Z) / 다시 실행(Ctrl+Y) 버튼 그룹 */}
        <div
          className={`p-0.5 rounded-lg border flex items-center gap-0.5 ${
            isDark
              ? 'bg-white/[0.04] border-white/[0.09]'
              : 'bg-black/[0.04] border-black/[0.08]'
          }`}
          role="group"
          aria-label="실행 취소 및 다시 실행"
        >
          <button
            type="button"
            disabled={historyCounts.undo === 0}
            onClick={handleUndo}
            title="실행 취소 (Ctrl+Z)"
            className={`p-1.5 rounded-md transition-all duration-150 flex items-center justify-center ${
              historyCounts.undo > 0
                ? isDark
                  ? 'text-[#EDEDEF] hover:text-white hover:bg-white/[0.1] cursor-pointer'
                  : 'text-[#27272A] hover:text-black hover:bg-black/[0.07] cursor-pointer'
                : isDark
                ? 'text-white/25 cursor-not-allowed'
                : 'text-black/25 cursor-not-allowed'
            }`}
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={historyCounts.redo === 0}
            onClick={handleRedo}
            title="다시 실행 (Ctrl+Y)"
            className={`p-1.5 rounded-md transition-all duration-150 flex items-center justify-center ${
              historyCounts.redo > 0
                ? isDark
                  ? 'text-[#EDEDEF] hover:text-white hover:bg-white/[0.1] cursor-pointer'
                  : 'text-[#27272A] hover:text-black hover:bg-black/[0.07] cursor-pointer'
                : isDark
                ? 'text-white/25 cursor-not-allowed'
                : 'text-black/25 cursor-not-allowed'
            }`}
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            setContextMenu(null);
            setEdgeEditor(null);
            setIsConnectMode((prev) => !prev);
          }}
          className={`px-3.5 py-1.5 text-xs font-bold rounded-lg transition-all duration-150 flex items-center gap-1.5 cursor-pointer border ${
            isConnectMode
              ? isDark
                ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-300 shadow-sm shadow-emerald-500/15'
                : 'bg-emerald-50 border-emerald-400 text-emerald-700 shadow-xs'
              : isDark
              ? 'bg-white/[0.05] hover:bg-white/[0.1] border-white/[0.1] text-[#EDEDEF]'
              : 'bg-black/[0.03] hover:bg-black/[0.07] border-black/[0.1] text-[#27272A]'
          }`}
        >
          <Link2 className="w-3.5 h-3.5" />
          <span>{isConnectMode ? '관계선 그리기 중 (ESC 해제)' : '관계선 그리기'}</span>
        </button>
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
          elementsSelectable={!isConnectMode}
          connectOnClick={isConnectMode}
          connectionMode={ConnectionMode.Loose}
          connectionLineType={ConnectionLineType.Bezier}
          connectionLineStyle={{
            stroke: '#5E6AD2',
            strokeWidth: 2.5,
            strokeDasharray: '6, 4',
          }}
          selectionOnDrag={isSelectMode && !isConnectMode}
          selectionKeyCode={isConnectMode ? null : 'Shift'}
          selectionMode={SelectionMode.Partial}
          panOnDrag={isSelectMode && !isConnectMode ? [1, 2] : true}
          multiSelectionKeyCode={isConnectMode ? null : ['Meta', 'Control', 'Shift']}
          deleteKeyCode={null}
          onNodesChange={onNodesChange}
          onNodeDragStart={captureDragStartSnapshot}
          onNodeDragStop={onNodeDragStop}
          onSelectionDragStart={captureDragStartSnapshot}
          onSelectionDragStop={onSelectionDragStop}
          onSelectionContextMenu={(e) => {
            e.preventDefault();
          }}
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
            className={`absolute z-30 w-80 max-h-[calc(100%-24px)] overflow-y-auto rounded-2xl border shadow-2xl animate-in fade-in zoom-in-95 duration-100 ${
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
              {renderRelationStyleFormFields(handleSaveEdgeEditor)}

              <div className="flex items-center gap-2 pt-1">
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
                    <span>관계 삭제</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleSaveEdgeEditor}
                  className="flex-1 py-2 rounded-xl text-xs font-bold transition-all bg-[#5E6AD2] hover:bg-[#4E5AC2] text-white cursor-pointer shadow-md shadow-[#5E6AD2]/20"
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
            className={`absolute z-30 w-80 max-h-[calc(100%-24px)] overflow-y-auto rounded-2xl border shadow-2xl animate-in fade-in zoom-in-95 duration-100 ${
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
                  onClick={() => {
                    loadRelationItemToForm(undefined);
                    setContextMenu((prev) => (prev ? { ...prev, view: 'create_rel' } : null));
                  }}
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

                    const resolvedStyle = resolveLineStyle(rel);
                    const styleLabel =
                      LINE_STYLE_OPTIONS.find((o) => o.value === resolvedStyle)
                        ?.label || '실선';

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
                          {rel.label} ({styleLabel})
                        </span>
                      </div>
                    );
                  })
                ) : (
                  <div className="py-6 text-center text-xs opacity-70 space-y-2">
                    <p>아직 형성된 관계가 없습니다.</p>
                    <button
                      type="button"
                      onClick={() => {
                        loadRelationItemToForm(undefined);
                        setContextMenu((prev) =>
                          prev ? { ...prev, view: 'create_rel' } : null
                        );
                      }}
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

                    {renderRelationStyleFormFields(handleCreateRelation)}

                    <button
                      type="button"
                      onClick={handleCreateRelation}
                      className="w-full py-2 rounded-xl text-xs font-bold transition-all bg-[#5E6AD2] hover:bg-[#4E5AC2] text-white cursor-pointer shadow-md shadow-[#5E6AD2]/20"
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

      {/* 미니 아카이브(축소창) 캐릭터/대상 추가 모달 */}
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
