import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  Sparkles,
  X,
  Check,
  RefreshCw,
  Quote,
  MapPin,
  AlertCircle,
  CheckCircle2,
  Loader2,
  User,
  Shield,
  Zap,
  Package,
} from 'lucide-react';
import type { ArchiveCategory, ArchiveItem, CharacterHistoryLog } from '../../types';
import {
  resolvePreChapterBaseline,
  type CharacterExtractionResult,
} from '../../../../services/characterHistoryAiService';

export interface ApprovedCharacterChangeDraft {
  characterId: string;
  eventTitle: string;
  narrativeSummary: string;
  statusAfter?: string;
  titleAfter?: string;
  locationAfter?: string;
  quoteSnippet?: string;
}

interface EditableChangeDraft {
  characterId: string;
  characterName: string;
  category: ArchiveCategory;
  selected: boolean;
  eventTitle: string;
  beforeSummary: string;
  narrativeSummary: string;
  quoteSnippet: string;
  confidence: 'high' | 'medium';
}

interface CharacterStatusExtractModalProps {
  isDark: boolean;
  isOpen: boolean;
  onClose: () => void;
  episodeTitle: string;
  chapterOrder: number;
  isLoading: boolean;
  errorMessage: string | null;
  extractionResult: CharacterExtractionResult | null;
  characters: ArchiveItem[];
  characterHistoryLogs?: CharacterHistoryLog[];
  cooldownSeconds: number;
  onForceReanalyze: () => void;
  onApproveSelected: (approvedDrafts: ApprovedCharacterChangeDraft[]) => void;
}

const MODAL_CATEGORY_BADGE: Record<
  ArchiveCategory,
  {
    label: string;
    icon: typeof User;
    darkClass: string;
    lightClass: string;
  }
> = {
  character: {
    label: '인물',
    icon: User,
    darkClass: 'bg-indigo-500/15 border-indigo-500/30 text-indigo-300',
    lightClass: 'bg-indigo-50 border-indigo-200 text-indigo-700',
  },
  equipment: {
    label: '장비/아이템',
    icon: Shield,
    darkClass: 'bg-amber-500/15 border-amber-500/30 text-amber-300',
    lightClass: 'bg-amber-50 border-amber-200 text-amber-700',
  },
  location: {
    label: '장소/세계',
    icon: MapPin,
    darkClass: 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300',
    lightClass: 'bg-emerald-50 border-emerald-200 text-emerald-700',
  },
  skill: {
    label: '기술/마법',
    icon: Zap,
    darkClass: 'bg-sky-500/15 border-sky-500/30 text-sky-300',
    lightClass: 'bg-sky-50 border-sky-200 text-sky-700',
  },
  etc: {
    label: '기타 설정',
    icon: Package,
    darkClass: 'bg-purple-500/15 border-purple-500/30 text-purple-300',
    lightClass: 'bg-purple-50 border-purple-200 text-purple-700',
  },
};

function fallbackTitleFromSummary(summary: string): string {
  const cleaned = summary.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= 28) return cleaned;
  const firstClause = cleaned.split(/[.!?。]/)[0]?.trim() || cleaned;
  if (firstClause.length <= 30) return firstClause;
  return `${firstClause.slice(0, 28).trim()}…`;
}

export default function CharacterStatusExtractModal({
  isDark,
  isOpen,
  onClose,
  episodeTitle,
  chapterOrder,
  isLoading,
  errorMessage,
  extractionResult,
  characters,
  characterHistoryLogs = [],
  cooldownSeconds,
  onForceReanalyze,
  onApproveSelected,
}: CharacterStatusExtractModalProps) {
  const [drafts, setDrafts] = useState<EditableChangeDraft[]>([]);

  useEffect(() => {
    if (!extractionResult) {
      setDrafts([]);
      return;
    }

    const mapped: EditableChangeDraft[] = extractionResult.changes.map(chg => {
      const entityItem = characters.find(c => c.id === chg.characterId);
      const baseline = entityItem
        ? resolvePreChapterBaseline(entityItem, characterHistoryLogs, chapterOrder)
        : { beforeSummary: null, beforeStatus: null, beforeTitle: null, beforeLocation: null };

      return {
        characterId: chg.characterId,
        characterName: entityItem?.name || chg.characterName,
        category: entityItem?.category || chg.category || 'character',
        selected: true,
        eventTitle: chg.eventTitle || '',
        beforeSummary: baseline.beforeSummary || '',
        narrativeSummary: chg.narrativeSummary || chg.eventTitle || '',
        quoteSnippet: chg.quoteSnippet || '',
        confidence: chg.confidence,
      };
    });

    setDrafts(mapped);
  }, [extractionResult, characters, characterHistoryLogs, chapterOrder]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || isLoading) return;
      if (document.querySelector('[role="alertdialog"]')) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isLoading, onClose]);

  if (!isOpen || typeof document === 'undefined') return null;

  const selectedCount = drafts.filter(
    d => d.selected && (d.narrativeSummary.trim().length > 0 || d.eventTitle.trim().length > 0)
  ).length;

  const updateDraftField = <K extends keyof EditableChangeDraft>(
    idx: number,
    key: K,
    value: EditableChangeDraft[K]
  ) => {
    setDrafts(prev => prev.map((item, i) => (i === idx ? { ...item, [key]: value } : item)));
  };

  const handleConfirmApprove = () => {
    const payload: ApprovedCharacterChangeDraft[] = drafts
      .filter(
        d => d.selected && (d.narrativeSummary.trim().length > 0 || d.eventTitle.trim().length > 0)
      )
      .map(d => {
        const finalSummary = d.narrativeSummary.trim() || d.eventTitle.trim();
        const finalTitle = d.eventTitle.trim() || fallbackTitleFromSummary(finalSummary);
        return {
          characterId: d.characterId,
          eventTitle: finalTitle,
          narrativeSummary: finalSummary,
          quoteSnippet: d.quoteSnippet.trim() || undefined,
        };
      });

    if (payload.length === 0) return;
    onApproveSelected(payload);
  };

  return createPortal(
    <div
      onClick={isLoading ? undefined : onClose}
      className="fixed inset-0 z-[9990] flex items-center justify-center bg-black/65 backdrop-blur-sm p-4 animate-in fade-in duration-150 font-sans"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`제 ${chapterOrder}화 아카이브 설정·서사 변화 감지 결과`}
        onClick={e => e.stopPropagation()}
        className={`w-full max-w-3xl max-h-[88vh] rounded-2xl border shadow-2xl flex flex-col overflow-hidden ${
          isDark
            ? 'bg-[#121318] border-white/[0.1] text-[#EDEDEF]'
            : 'bg-white border-black/[0.1] text-[#121316]'
        }`}
      >
        {/* 상단 헤더 */}
        <div className="px-6 py-4 border-b border-inherit flex items-center justify-between gap-3 shrink-0">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <Sparkles className="w-4 h-4 text-[#5E6AD2]" />
              <h3 className="text-base font-bold">
                제 {chapterOrder}화 아카이브 설정·서사 변화 감지 결과
              </h3>
            </div>
            <p className={`text-xs mt-0.5 truncate ${isDark ? 'text-[#A1A1AA]' : 'text-[#71717A]'}`}>
              {episodeTitle || `제 ${chapterOrder}화`}
              {extractionResult && !isLoading ? ` · 분석 엔진: ${extractionResult.providerName}` : ''}
            </p>
          </div>

          <button
            type="button"
            disabled={isLoading}
            onClick={isLoading ? undefined : onClose}
            className={`p-1.5 rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
              isDark ? 'text-[#A1A1AA] hover:bg-white/[0.06] hover:text-white' : 'text-[#55555A] hover:bg-black/[0.05] hover:text-black'
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 본문 영역 */}
        <div className="flex-1 overflow-y-auto p-6 flex flex-col gap-4">
          {extractionResult?.wasTruncated && !isLoading && !errorMessage && (
            <div
              className={`px-3.5 py-2.5 rounded-xl border text-xs flex items-start gap-2 ${
                isDark
                  ? 'bg-amber-500/10 border-amber-500/25 text-amber-200'
                  : 'bg-amber-50 border-amber-200 text-amber-800'
              }`}
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                10,000자를 초과하는 장문 회차여서 등록된 아카이브 항목이 등장하는 핵심 구간 위주로 발췌 분석했습니다.
              </span>
            </div>
          )}
          {isLoading ? (
            <div className="py-16 flex flex-col items-center justify-center text-center gap-3">
              <Loader2 className="w-8 h-8 text-[#5E6AD2] animate-spin" />
              <div>
                <p className="text-sm font-bold">원고 내 인물·장소·스킬·아이템의 핵심 변화를 추출 중입니다...</p>
                <p className={`text-xs mt-1 ${isDark ? 'text-[#A1A1AA]' : 'text-[#71717A]'}`}>
                  일시적 감정은 배제하고 향후 집필에 필요한 핵심 서사 요약 문장을 생성합니다.
                </p>
              </div>
            </div>
          ) : errorMessage ? (
            <div
              className={`p-5 rounded-xl border flex items-start gap-3 ${
                isDark
                  ? 'bg-red-950/25 border-red-500/30 text-red-300'
                  : 'bg-red-50 border-red-200 text-red-700'
              }`}
            >
              <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
              <div className="text-xs leading-relaxed whitespace-pre-wrap">{errorMessage}</div>
            </div>
          ) : drafts.length === 0 ? (
            <div className="py-14 flex flex-col items-center justify-center text-center gap-2.5">
              <CheckCircle2 className="w-10 h-10 text-emerald-400 stroke-1.5" />
              <p className="text-sm font-bold">감지된 주요 서사·설정 변화가 없습니다.</p>
              <p className={`text-xs max-w-md leading-relaxed ${isDark ? 'text-[#A1A1AA]' : 'text-[#71717A]'}`}>
                이번 회차에서는 등록된 아카이브 항목(인물·장소·스킬·아이템)의 뚜렷한 상태 변화나 주요 사건이 발견되지 않았습니다.
              </p>
            </div>
          ) : (
            <>
              <p className={`text-xs ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                AI가 회차 내에서 추출한 핵심 요약 문장을 검토·수정한 뒤 승인하세요. 승인된 요약은 각 아카이브 항목의 변천 연대기에 즉시 누적됩니다.
              </p>

              {drafts.map((draft, idx) => {
                const catInfo = MODAL_CATEGORY_BADGE[draft.category] || MODAL_CATEGORY_BADGE.etc;
                const CatIcon = catInfo.icon;

                return (
                  <div
                    key={`${draft.characterId}-${idx}`}
                    className={`p-4 rounded-xl border transition-all flex flex-col gap-3 ${
                      draft.selected
                        ? isDark
                          ? 'bg-[#181920] border-[#5E6AD2]/50'
                          : 'bg-[#F8F9FE] border-[#5E6AD2]/40'
                        : isDark
                        ? 'bg-white/[0.02] border-white/[0.06] opacity-60'
                        : 'bg-gray-50 border-black/[0.06] opacity-60'
                    }`}
                  >
                    {/* 카드 상단: 체크박스 + 카테고리 배지 + 항목명 + 신뢰도 */}
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={draft.selected}
                          onChange={e => updateDraftField(idx, 'selected', e.target.checked)}
                          className="w-4 h-4 rounded accent-[#5E6AD2]"
                        />
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                            isDark ? catInfo.darkClass : catInfo.lightClass
                          }`}
                        >
                          <CatIcon className="w-2.5 h-2.5" />
                          <span>{catInfo.label}</span>
                        </span>
                        <span className="text-sm font-extrabold">{draft.characterName}</span>
                      </label>

                      <span
                        className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                          draft.confidence === 'high'
                            ? isDark
                              ? 'bg-indigo-500/15 border-indigo-500/30 text-indigo-300'
                              : 'bg-indigo-50 border-indigo-200 text-indigo-700'
                            : isDark
                            ? 'bg-amber-500/15 border-amber-500/30 text-amber-300'
                            : 'bg-amber-50 border-amber-200 text-amber-700'
                        }`}
                      >
                        신뢰도: {draft.confidence === 'high' ? '높음' : '보통'}
                      </span>
                    </div>

                    {/* 직전 기록 비교 블록 (전체 문맥 표시) */}
                    {draft.beforeSummary && (
                      <div
                        className={`px-3 py-2 rounded-lg border text-[11px] leading-relaxed ${
                          isDark
                            ? 'bg-white/[0.03] border-white/[0.07] text-[#A1A1AA]'
                            : 'bg-white/80 border-black/[0.07] text-[#55555A]'
                        }`}
                      >
                        <span className="font-bold text-[#5E6AD2] mr-1.5">직전 기록:</span>
                        <span>{draft.beforeSummary}</span>
                      </div>
                    )}

                    {/* 사건 소제목 (선택 편집) */}
                    <div>
                      <label className={`block text-[11px] font-bold mb-1 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                        사건 소제목 (선택 — 비워두면 본문 요약에서 자동 생성)
                      </label>
                      <input
                        type="text"
                        value={draft.eventTitle}
                        onChange={e => updateDraftField(idx, 'eventTitle', e.target.value)}
                        placeholder="예: 눈의 부상과 성광 마력 각성"
                        className={`w-full px-3 py-2 rounded-lg text-xs font-semibold border outline-none ${
                          isDark
                            ? 'bg-black/30 border-white/[0.12] text-white focus:border-[#5E6AD2]'
                            : 'bg-white border-black/[0.12] text-gray-900 focus:border-[#5E6AD2]'
                        }`}
                      />
                    </div>

                    {/* 핵심 서사 변화 요약 문장 (메인 편집 영역) */}
                    <div>
                      <label className={`block text-[11px] font-bold mb-1 ${isDark ? 'text-white' : 'text-[#121316]'}`}>
                        회차 내 핵심 변화·행적 자연어 문장
                      </label>
                      <textarea
                        rows={4}
                        value={draft.narrativeSummary}
                        onChange={e => updateDraftField(idx, 'narrativeSummary', e.target.value)}
                        placeholder="예: 숲속 공터에서 깨어나 손끝에 맴도는 검푸른 별빛의 성광 마력을 처음으로 자각했으며, 추적자들을 피해 동부 그림자 숲 입구로 거점을 옮김."
                        className={`w-full px-3.5 py-2.5 rounded-lg text-[13px] font-medium leading-relaxed border outline-none resize-y ${
                          isDark
                            ? 'bg-black/30 border-white/[0.12] text-white focus:border-[#5E6AD2]'
                            : 'bg-white border-black/[0.12] text-gray-900 focus:border-[#5E6AD2]'
                        }`}
                      />
                    </div>

                    {/* 원문 발췌 근거 */}
                    {draft.quoteSnippet && (
                      <div
                        className={`px-3 py-2 rounded-lg border-l-2 border-[#5E6AD2] text-[11px] flex items-start gap-2 ${
                          isDark ? 'bg-black/30 text-[#A1A1AA]' : 'bg-white text-[#55555A]'
                        }`}
                      >
                        <Quote className="w-3.5 h-3.5 text-[#5E6AD2] shrink-0 mt-0.5" />
                        <span className="italic leading-relaxed">"{draft.quoteSnippet}"</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </>
          )}
        </div>

        {/* 하단 푸터 */}
        <div className="px-6 py-4 border-t border-inherit flex items-center justify-between gap-3 shrink-0 flex-wrap">
          <button
            type="button"
            disabled={isLoading || cooldownSeconds > 0}
            onClick={onForceReanalyze}
            className={`px-3 py-2 rounded-xl text-xs font-semibold border flex items-center gap-1.5 transition-all disabled:opacity-45 disabled:cursor-not-allowed ${
              isDark
                ? 'border-white/[0.1] bg-white/[0.03] text-[#A1A1AA] hover:bg-white/[0.08] hover:text-white'
                : 'border-black/[0.1] bg-black/[0.02] text-[#55555A] hover:bg-black/[0.06] hover:text-black'
            }`}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>
              {cooldownSeconds > 0 ? `재분석 대기 (${cooldownSeconds}초)` : '캐시 무시 재분석'}
            </span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isLoading}
              onClick={isLoading ? undefined : onClose}
              className={`px-4 py-2 rounded-xl text-xs font-semibold border transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                isDark
                  ? 'border-white/[0.08] text-[#A1A1AA] hover:bg-white/[0.04]'
                  : 'border-black/[0.08] text-[#55555A] hover:bg-black/[0.04]'
              }`}
            >
              닫기
            </button>

            {drafts.length > 0 && !isLoading && (
              <button
                type="button"
                disabled={selectedCount === 0}
                onClick={handleConfirmApprove}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-[#5E6AD2] hover:bg-[#4E5AC2] disabled:opacity-40 disabled:cursor-not-allowed text-white flex items-center gap-1.5 shadow-md shadow-[#5E6AD2]/20 transition-all"
              >
                <Check className="w-3.5 h-3.5" />
                <span>선택 요약 승인 반영 ({selectedCount}건)</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
