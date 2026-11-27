import { createPortal } from 'react-dom';
import {
  User,
  Calendar,
  Activity,
  MapPin,
  BookOpen,
  AlertCircle,
  History,
  Award,
} from 'lucide-react';
import type { HoveredCharacterTooltipState } from '../../../hooks/useCharacterEntityHighlights';

interface CharacterInlineHoverCardProps {
  isDark: boolean;
  hoveredState: HoveredCharacterTooltipState | null;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onOpenTimeline?: (characterId: string) => void;
}

export default function CharacterInlineHoverCard({
  isDark,
  hoveredState,
  onMouseEnter,
  onMouseLeave,
  onOpenTimeline,
}: CharacterInlineHoverCardProps) {
  if (!hoveredState || typeof document === 'undefined') return null;

  const { snapshot, anchorRect } = hoveredState;
  const CARD_WIDTH = 308;
  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1280;

  const centerX = anchorRect.left + anchorRect.width / 2;
  const clampedLeft = Math.max(12, Math.min(viewportWidth - CARD_WIDTH - 12, centerX - CARD_WIDTH / 2));
  const placeBelow = anchorRect.top < 195;

  const positionStyle: React.CSSProperties = placeBelow
    ? {
        position: 'fixed',
        top: `${anchorRect.bottom + 8}px`,
        left: `${clampedLeft}px`,
        width: `${CARD_WIDTH}px`,
        zIndex: 9990,
      }
    : {
        position: 'fixed',
        bottom: `${window.innerHeight - anchorRect.top + 8}px`,
        left: `${clampedLeft}px`,
        width: `${CARD_WIDTH}px`,
        zIndex: 9990,
      };

  const isLongAbsence = (snapshot.lastAppearance?.chaptersAgo ?? 0) >= 10;

  return createPortal(
    <div
      style={positionStyle}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className={`rounded-2xl border p-3.5 shadow-2xl backdrop-blur-md transition-opacity duration-150 select-none ${
        isDark
          ? 'bg-[#14151A]/95 border-white/[0.12] text-[#EDEDEF] shadow-black/80'
          : 'bg-white/95 border-black/[0.1] text-[#121316] shadow-black/15'
      }`}
    >
      {/* 상단 이름 · 나이 배지 */}
      <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-inherit">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="w-5 h-5 rounded-lg bg-[#5E6AD2]/15 text-[#5E6AD2] flex items-center justify-center shrink-0">
              <User className="w-3 h-3" />
            </span>
            <h4 className="text-xs font-extrabold truncate">{snapshot.displayName}</h4>
          </div>
          {snapshot.effectiveTitle && (
            <p className={`text-[11px] mt-1 flex items-center gap-1 truncate ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
              <Award className="w-3 h-3 text-amber-400 shrink-0" />
              <span className="truncate">{snapshot.effectiveTitle}</span>
            </p>
          )}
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

      {/* 중단 상태 · 위치 · 최근 등장 회차 */}
      <div className="flex flex-col gap-1.5 py-2.5 text-[11px]">
        <div className="flex items-start gap-2">
          <Activity className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">
            <span className={isDark ? 'text-[#A1A1AA]' : 'text-[#71717A]'}>상태: </span>
            <span className="font-semibold break-words">{snapshot.effectiveStatus}</span>
          </div>
        </div>

        <div className="flex items-start gap-2">
          <MapPin className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">
            <span className={isDark ? 'text-[#A1A1AA]' : 'text-[#71717A]'}>위치: </span>
            <span className="font-semibold break-words">{snapshot.effectiveLocation}</span>
          </div>
        </div>

        <div className="flex items-start gap-2">
          <BookOpen className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${isLongAbsence ? 'text-amber-400' : 'text-[#5E6AD2]'}`} />
          <div className="min-w-0 flex-1">
            <span className={isDark ? 'text-[#A1A1AA]' : 'text-[#71717A]'}>직전 등장: </span>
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
      </div>

      {/* 과거 회차 열람 시 최신 상태 차이 알림 + 연대기 이동 버튼 */}
      <div className="pt-2 border-t border-inherit flex flex-col gap-1.5">
        {snapshot.latestStatusDiffers && snapshot.latestStatusSummary && (
          <div
            className={`px-2 py-1 rounded-lg text-[10px] flex items-center gap-1.5 ${
              isDark ? 'bg-amber-500/10 text-amber-300' : 'bg-amber-50 text-amber-700'
            }`}
          >
            <AlertCircle className="w-3 h-3 shrink-0" />
            <span className="truncate">최신 회차 상태: {snapshot.latestStatusSummary}</span>
          </div>
        )}

        {onOpenTimeline && (
          <button
            type="button"
            onClick={() => onOpenTimeline(snapshot.characterId)}
            className="w-full py-1.5 rounded-lg text-[11px] font-bold bg-[#5E6AD2]/15 hover:bg-[#5E6AD2] text-[#7480E2] hover:text-white flex items-center justify-center gap-1.5 transition-colors"
          >
            <History className="w-3 h-3" />
            <span>활동 연대기 상세 보기</span>
          </button>
        )}
      </div>
    </div>,
    document.body
  );
}
