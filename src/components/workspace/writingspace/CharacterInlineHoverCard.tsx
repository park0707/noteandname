import { useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  User,
  Shield,
  MapPin,
  Zap,
  Package,
  Calendar,
  BookOpen,
  AlertCircle,
  History,
  Sparkles,
} from 'lucide-react';
import type { ArchiveCategory } from '../types';
import type { HoveredCharacterTooltipState } from '../../../hooks/useCharacterEntityHighlights';

interface CharacterInlineHoverCardProps {
  isDark: boolean;
  hoveredState: HoveredCharacterTooltipState | null;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onOpenTimeline?: (characterId: string) => void;
  containerRef?: RefObject<HTMLElement | null>;
}

const HOVER_CATEGORY_STYLE: Record<
  ArchiveCategory,
  {
    label: string;
    icon: typeof User;
    iconBoxClass: string;
    badgeClassDark: string;
    badgeClassLight: string;
  }
> = {
  character: {
    label: '인물',
    icon: User,
    iconBoxClass: 'bg-indigo-500/15 text-indigo-400',
    badgeClassDark: 'bg-indigo-500/15 border-indigo-500/30 text-indigo-300',
    badgeClassLight: 'bg-indigo-50 border-indigo-200 text-indigo-700',
  },
  equipment: {
    label: '장비/아이템',
    icon: Shield,
    iconBoxClass: 'bg-amber-500/15 text-amber-400',
    badgeClassDark: 'bg-amber-500/15 border-amber-500/30 text-amber-300',
    badgeClassLight: 'bg-amber-50 border-amber-200 text-amber-700',
  },
  location: {
    label: '장소/세계',
    icon: MapPin,
    iconBoxClass: 'bg-emerald-500/15 text-emerald-400',
    badgeClassDark: 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300',
    badgeClassLight: 'bg-emerald-50 border-emerald-200 text-emerald-700',
  },
  skill: {
    label: '기술/마법',
    icon: Zap,
    iconBoxClass: 'bg-sky-500/15 text-sky-400',
    badgeClassDark: 'bg-sky-500/15 border-sky-500/30 text-sky-300',
    badgeClassLight: 'bg-sky-50 border-sky-200 text-sky-700',
  },
  etc: {
    label: '기타 설정',
    icon: Package,
    iconBoxClass: 'bg-purple-500/15 text-purple-400',
    badgeClassDark: 'bg-purple-500/15 border-purple-500/30 text-purple-300',
    badgeClassLight: 'bg-purple-50 border-purple-200 text-purple-700',
  },
};

export default function CharacterInlineHoverCard({
  isDark,
  hoveredState,
  onMouseEnter,
  onMouseLeave,
  onOpenTimeline,
  containerRef,
}: CharacterInlineHoverCardProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [measuredHeight, setMeasuredHeight] = useState<number>(220);

  useLayoutEffect(() => {
    if (hoveredState && cardRef.current) {
      const h = cardRef.current.getBoundingClientRect().height;
      if (h > 0 && Math.abs(h - measuredHeight) > 2) {
        setMeasuredHeight(h);
      }
    }
  }, [hoveredState, measuredHeight]);

  if (!hoveredState || typeof document === 'undefined') return null;

  const { snapshot, anchorRect } = hoveredState;
  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 720;

  const panelRect = containerRef?.current ? containerRef.current.getBoundingClientRect() : null;
  const hasUsablePanelBounds = panelRect && panelRect.width >= 248;

  const effectiveWidth = hasUsablePanelBounds
    ? Math.min(352, Math.max(232, panelRect.width - 16))
    : Math.min(352, Math.max(220, viewportWidth - 24));

  const minLeft = hasUsablePanelBounds
    ? Math.max(12, panelRect.left + 8)
    : 12;
  const maxLeft = hasUsablePanelBounds
    ? Math.min(viewportWidth - effectiveWidth - 12, panelRect.right - effectiveWidth - 8)
    : Math.max(12, viewportWidth - effectiveWidth - 12);

  const centerX = anchorRect.left + anchorRect.width / 2;
  const clampedLeft = Math.max(
    minLeft,
    Math.min(Math.max(minLeft, maxLeft), centerX - effectiveWidth / 2)
  );

  const spaceAbove = anchorRect.top - 12;
  const spaceBelow = viewportHeight - anchorRect.bottom - 12;
  const placeBelow = spaceAbove < measuredHeight + 8 && spaceBelow > spaceAbove;

  const rawTop = placeBelow ? anchorRect.bottom + 8 : anchorRect.top - measuredHeight - 8;
  const clampedTop = Math.max(
    12,
    Math.min(Math.max(12, viewportHeight - measuredHeight - 12), rawTop)
  );

  const positionStyle: React.CSSProperties = {
    position: 'fixed',
    top: `${clampedTop}px`,
    left: `${clampedLeft}px`,
    width: `${effectiveWidth}px`,
    maxHeight: 'calc(100vh - 24px)',
    overflowY: 'auto',
    zIndex: 9970,
  };

  const categoryKey: ArchiveCategory = snapshot.category || 'character';
  const catStyle = HOVER_CATEGORY_STYLE[categoryKey] || HOVER_CATEGORY_STYLE.etc;
  const CategoryIcon = catStyle.icon;

  const isLongAbsence = (snapshot.lastAppearance?.chaptersAgo ?? 0) >= 10;

  return createPortal(
    <div
      ref={cardRef}
      data-entity-hover-card="true"
      style={positionStyle}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className={`rounded-2xl border p-3.5 shadow-2xl backdrop-blur-md transition-opacity duration-150 select-none ${
        isDark
          ? 'bg-[#14151A]/95 border-white/[0.12] text-[#EDEDEF] shadow-black/80'
          : 'bg-white/95 border-black/[0.1] text-[#121316] shadow-black/15'
      }`}
    >
      {/* 상단 이름 · 카테고리 배지 · 나이 배지 */}
      <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-inherit">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className={`w-5 h-5 rounded-lg flex items-center justify-center shrink-0 ${catStyle.iconBoxClass}`}>
              <CategoryIcon className="w-3 h-3" />
            </span>
            <h4 className="text-xs font-extrabold truncate max-w-[150px]">{snapshot.displayName}</h4>
            <span
              className={`px-1.5 py-0.2 rounded-md text-[10px] font-bold border shrink-0 ${
                isDark ? catStyle.badgeClassDark : catStyle.badgeClassLight
              }`}
            >
              {catStyle.label}
            </span>
          </div>
        </div>

        {snapshot.calculatedAgeText && (
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold border shrink-0 ${
              isDark
                ? 'bg-[#5E6AD2]/15 border-[#5E6AD2]/30 text-[#7480E2]'
                : 'bg-[#5E6AD2]/10 border-[#5E6AD2]/25 text-[#5E6AD2]'
            }`}
          >
            <Calendar className="w-2.5 h-2.5" />
            <span>{snapshot.calculatedAgeText}</span>
          </span>
        )}
      </div>

      {/* 핵심 서사 · 변천 요약 블록 (메인 컨텐츠) */}
      <div className="py-2.5 flex flex-col gap-2">
        <div
          className={`p-2.5 rounded-xl border text-[11px] leading-relaxed ${
            isDark
              ? 'bg-white/[0.03] border-white/[0.07] text-gray-200'
              : 'bg-gray-50/90 border-black/[0.06] text-gray-800'
          }`}
        >
          <div className="flex items-center gap-1 mb-1 text-[10px] font-bold text-[#5E6AD2]">
            <Sparkles className="w-2.5 h-2.5 shrink-0" />
            <span>
              {snapshot.effectiveEventChapterOrder != null
                ? `제 ${snapshot.effectiveEventChapterOrder}화 기준 핵심 변천 요약`
                : '기본 설정 요약'}
            </span>
          </div>
          <p className="font-medium break-words whitespace-pre-line leading-relaxed">
            {snapshot.effectiveNarrativeSummary || '등록된 요약 설명이 없습니다.'}
          </p>
        </div>

        {/* 직전 등장 회차 */}
        <div className="flex items-center gap-1.5 text-[11px] px-0.5">
          <BookOpen className={`w-3.5 h-3.5 shrink-0 ${isLongAbsence ? 'text-amber-400' : 'text-[#5E6AD2]'}`} />
          <span className={isDark ? 'text-[#A1A1AA]' : 'text-[#71717A]'}>직전 등장:</span>
          {snapshot.lastAppearance ? (
            <span className={`font-semibold ${isLongAbsence ? 'text-amber-400' : ''}`}>
              제 {snapshot.lastAppearance.chapterOrder}화 ({snapshot.lastAppearance.chaptersAgo}화 전)
            </span>
          ) : (
            <span className={`font-medium ${isDark ? 'text-[#A1A1AA]' : 'text-[#71717A]'}`}>
              이전 회차 등장 기록 없음
            </span>
          )}
        </div>
      </div>

      {/* 과거 회차 열람 시 최신 상태 차이 알림 + 연대기 이동 버튼 */}
      <div className="pt-2 border-t border-inherit flex flex-col gap-1.5">
        {snapshot.latestStatusDiffers && snapshot.latestStatusSummary && (
          <div
            className={`px-2.5 py-1.5 rounded-lg text-[10px] flex items-start gap-1.5 ${
              isDark ? 'bg-amber-500/10 text-amber-300' : 'bg-amber-50 text-amber-700'
            }`}
          >
            <AlertCircle className="w-3 h-3 shrink-0 mt-0.5" />
            <span className="line-clamp-2 leading-snug">최신 변천: {snapshot.latestStatusSummary}</span>
          </div>
        )}

        {onOpenTimeline && (
          <button
            type="button"
            onClick={() => onOpenTimeline(snapshot.characterId)}
            className="w-full py-1.5 rounded-lg text-[11px] font-bold bg-[#5E6AD2]/15 hover:bg-[#5E6AD2] text-[#7480E2] hover:text-white flex items-center justify-center gap-1.5 transition-colors"
          >
            <History className="w-3 h-3" />
            <span>
              {categoryKey === 'character' ? '활동 연대기 상세 보기' : '변천 연대기 상세 보기'}
            </span>
          </button>
        )}
      </div>
    </div>,
    document.body
  );
}
