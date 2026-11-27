import { useState, useEffect } from 'react';
import {
  Sparkles,
  X,
  Check,
  RefreshCw,
  ArrowRight,
  Quote,
  Activity,
  Award,
  MapPin,
  AlertCircle,
  CheckCircle2,
  Loader2,
  Database,
} from 'lucide-react';
import type { ArchiveItem, CharacterHistoryLog } from '../../types';
import {
  resolvePreChapterBaseline,
  type CharacterExtractionResult,
} from '../../../../services/characterHistoryAiService';

export interface ApprovedCharacterChangeDraft {
  characterId: string;
  eventTitle: string;
  statusAfter?: string;
  titleAfter?: string;
  locationAfter?: string;
  quoteSnippet?: string;
}

interface EditableChangeDraft {
  characterId: string;
  characterName: string;
  selected: boolean;
  eventTitle: string;
  beforeStatus: string;
  statusAfter: string;
  beforeTitle: string;
  titleAfter: string;
  beforeLocation: string;
  locationAfter: string;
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
      const charItem = characters.find(c => c.id === chg.characterId);
      const baseline = charItem
        ? resolvePreChapterBaseline(charItem, characterHistoryLogs, chapterOrder)
        : { beforeStatus: null, beforeTitle: null, beforeLocation: null };

      return {
        characterId: chg.characterId,
        characterName: charItem?.name || chg.characterName,
        selected: true,
        eventTitle: chg.eventTitle,
        beforeStatus: baseline.beforeStatus || '미지정',
        statusAfter: chg.statusAfter || '',
        beforeTitle: baseline.beforeTitle || '미지정',
        titleAfter: chg.titleAfter || '',
        beforeLocation: baseline.beforeLocation || '미상',
        locationAfter: chg.locationAfter || '',
        quoteSnippet: chg.quoteSnippet || '',
        confidence: chg.confidence,
      };
    });

    setDrafts(mapped);
  }, [extractionResult, characters, characterHistoryLogs, chapterOrder]);

  if (!isOpen) return null;

  const selectedCount = drafts.filter(d => d.selected && d.eventTitle.trim().length > 0).length;

  const updateDraftField = <K extends keyof EditableChangeDraft>(
    idx: number,
    key: K,
    value: EditableChangeDraft[K]
  ) => {
    setDrafts(prev => prev.map((item, i) => (i === idx ? { ...item, [key]: value } : item)));
  };

  const handleConfirmApprove = () => {
    const payload: ApprovedCharacterChangeDraft[] = drafts
      .filter(d => d.selected && d.eventTitle.trim().length > 0)
      .map(d => ({
        characterId: d.characterId,
        eventTitle: d.eventTitle.trim(),
        statusAfter: d.statusAfter.trim() || undefined,
        titleAfter: d.titleAfter.trim() || undefined,
        locationAfter: d.locationAfter.trim() || undefined,
        quoteSnippet: d.quoteSnippet.trim() || undefined,
      }));

    if (payload.length === 0) return;
    onApproveSelected(payload);
  };

  return (
    <div className="fixed inset-0 z-[9995] flex items-center justify-center bg-black/65 backdrop-blur-sm p-4 animate-in fade-in duration-150">
      <div
        className={`w-full max-w-2xl max-h-[85vh] rounded-2xl border shadow-2xl flex flex-col overflow-hidden ${
          isDark
            ? 'bg-[#121318] border-white/[0.1] text-[#EDEDEF]'
            : 'bg-white border-black/[0.1] text-[#121316]'
        }`}
      >
        {/* 상단 헤더 */}
        <div className="px-6 py-4 border-b border-inherit flex items-center justify-between gap-3 shrink-0">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#5E6AD2]" />
              <h3 className="text-base font-bold">
                제 {chapterOrder}화 캐릭터 상태 변화 감지 결과
              </h3>
              {extractionResult?.isFromCache && !isLoading && (
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                    isDark
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                      : 'bg-emerald-50 border-emerald-200 text-emerald-700'
                  }`}
                >
                  <Database className="w-2.5 h-2.5" />
                  <span>로컬 캐시 적중 · 토큰 소모 0</span>
                </span>
              )}
            </div>
            <p className={`text-xs mt-0.5 truncate ${isDark ? 'text-[#A1A1AA]' : 'text-[#71717A]'}`}>
              {episodeTitle || `제 ${chapterOrder}화`}
              {extractionResult && !isLoading ? ` · 분석 엔진: ${extractionResult.providerName}` : ''}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className={`p-1.5 rounded-lg transition-colors ${
              isDark ? 'text-[#A1A1AA] hover:bg-white/[0.06] hover:text-white' : 'text-[#55555A] hover:bg-black/[0.05] hover:text-black'
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 본문 영역 */}
        <div className="flex-1 overflow-y-auto p-6 flex flex-col gap-4">
          {isLoading ? (
            <div className="py-16 flex flex-col items-center justify-center text-center gap-3">
              <Loader2 className="w-8 h-8 text-[#5E6AD2] animate-spin" />
              <div>
                <p className="text-sm font-bold">원고 내 캐릭터 상태 변화를 정밀 분석 중입니다...</p>
                <p className={`text-xs mt-1 ${isDark ? 'text-[#A1A1AA]' : 'text-[#71717A]'}`}>
                  일시적 감정은 제외하고 영구적 부상, 각성, 신분 상승, 거점 이동만 추출합니다.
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
              <p className="text-sm font-bold">감지된 영구적 캐릭터 상태 변화가 없습니다.</p>
              <p className={`text-xs max-w-md leading-relaxed ${isDark ? 'text-[#A1A1AA]' : 'text-[#71717A]'}`}>
                이번 회차에서는 등록된 캐릭터의 신분 변동, 영구적 상태 변화, 거점 이동이 발견되지 않았습니다.
              </p>
            </div>
          ) : (
            <>
              <p className={`text-xs ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                반영할 항목을 선택하고 필요시 우측 입력칸의 문구를 다듬은 뒤 승인하세요. 승인된 항목은 캐릭터 프로필 및 활동 연대기에 즉시 기록됩니다.
              </p>

              {drafts.map((draft, idx) => (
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
                  {/* 카드 상단: 체크박스 + 캐릭터명 + 신뢰도 */}
                  <div className="flex items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={draft.selected}
                        onChange={e => updateDraftField(idx, 'selected', e.target.checked)}
                        className="w-4 h-4 rounded accent-[#5E6AD2]"
                      />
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

                  {/* 사건 요약명 편집 */}
                  <div>
                    <label className={`block text-[11px] font-bold mb-1 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                      연대기 사건 요약명
                    </label>
                    <input
                      type="text"
                      value={draft.eventTitle}
                      onChange={e => updateDraftField(idx, 'eventTitle', e.target.value)}
                      className={`w-full px-3 py-1.5 rounded-lg text-xs font-semibold border outline-none ${
                        isDark
                          ? 'bg-black/30 border-white/[0.1] text-white focus:border-[#5E6AD2]'
                          : 'bg-white border-black/[0.1] text-gray-900 focus:border-[#5E6AD2]'
                      }`}
                    />
                  </div>

                  {/* Before -> After Diff 행 */}
                  <div className="flex flex-col gap-2 text-xs">
                    {/* 상태 변화 */}
                    <div className="grid grid-cols-1 sm:grid-cols-12 items-center gap-2">
                      <span className="sm:col-span-2 inline-flex items-center gap-1 text-[11px] font-bold text-sky-400">
                        <Activity className="w-3 h-3 shrink-0" />
                        <span>상태</span>
                      </span>
                      <span
                        className={`sm:col-span-4 px-2.5 py-1.5 rounded-lg text-[11px] truncate border ${
                          isDark
                            ? 'bg-white/[0.03] border-white/[0.06] text-[#A1A1AA]'
                            : 'bg-gray-100 border-black/[0.06] text-gray-600'
                        }`}
                        title={draft.beforeStatus}
                      >
                        {draft.beforeStatus}
                      </span>
                      <span className="sm:col-span-1 flex justify-center text-[#5E6AD2]">
                        <ArrowRight className="w-3.5 h-3.5" />
                      </span>
                      <input
                        type="text"
                        value={draft.statusAfter}
                        onChange={e => updateDraftField(idx, 'statusAfter', e.target.value)}
                        placeholder="변경 없음 (비워두면 유지)"
                        className={`sm:col-span-5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border outline-none ${
                          draft.statusAfter.trim()
                            ? isDark
                              ? 'bg-sky-500/10 border-sky-500/35 text-sky-200 focus:border-sky-400'
                              : 'bg-sky-50 border-sky-300 text-sky-900 focus:border-sky-500'
                            : isDark
                            ? 'bg-black/20 border-white/[0.06] text-gray-400'
                            : 'bg-white border-black/[0.08] text-gray-500'
                        }`}
                      />
                    </div>

                    {/* 신분/칭호 변화 */}
                    <div className="grid grid-cols-1 sm:grid-cols-12 items-center gap-2">
                      <span className="sm:col-span-2 inline-flex items-center gap-1 text-[11px] font-bold text-amber-400">
                        <Award className="w-3 h-3 shrink-0" />
                        <span>칭호/신분</span>
                      </span>
                      <span
                        className={`sm:col-span-4 px-2.5 py-1.5 rounded-lg text-[11px] truncate border ${
                          isDark
                            ? 'bg-white/[0.03] border-white/[0.06] text-[#A1A1AA]'
                            : 'bg-gray-100 border-black/[0.06] text-gray-600'
                        }`}
                        title={draft.beforeTitle}
                      >
                        {draft.beforeTitle}
                      </span>
                      <span className="sm:col-span-1 flex justify-center text-[#5E6AD2]">
                        <ArrowRight className="w-3.5 h-3.5" />
                      </span>
                      <input
                        type="text"
                        value={draft.titleAfter}
                        onChange={e => updateDraftField(idx, 'titleAfter', e.target.value)}
                        placeholder="변경 없음 (비워두면 유지)"
                        className={`sm:col-span-5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border outline-none ${
                          draft.titleAfter.trim()
                            ? isDark
                              ? 'bg-amber-500/10 border-amber-500/35 text-amber-200 focus:border-amber-400'
                              : 'bg-amber-50 border-amber-300 text-amber-900 focus:border-amber-500'
                            : isDark
                            ? 'bg-black/20 border-white/[0.06] text-gray-400'
                            : 'bg-white border-black/[0.08] text-gray-500'
                        }`}
                      />
                    </div>

                    {/* 체류 위치 변화 */}
                    <div className="grid grid-cols-1 sm:grid-cols-12 items-center gap-2">
                      <span className="sm:col-span-2 inline-flex items-center gap-1 text-[11px] font-bold text-emerald-400">
                        <MapPin className="w-3 h-3 shrink-0" />
                        <span>현재 위치</span>
                      </span>
                      <span
                        className={`sm:col-span-4 px-2.5 py-1.5 rounded-lg text-[11px] truncate border ${
                          isDark
                            ? 'bg-white/[0.03] border-white/[0.06] text-[#A1A1AA]'
                            : 'bg-gray-100 border-black/[0.06] text-gray-600'
                        }`}
                        title={draft.beforeLocation}
                      >
                        {draft.beforeLocation}
                      </span>
                      <span className="sm:col-span-1 flex justify-center text-[#5E6AD2]">
                        <ArrowRight className="w-3.5 h-3.5" />
                      </span>
                      <input
                        type="text"
                        value={draft.locationAfter}
                        onChange={e => updateDraftField(idx, 'locationAfter', e.target.value)}
                        placeholder="변경 없음 (비워두면 유지)"
                        className={`sm:col-span-5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border outline-none ${
                          draft.locationAfter.trim()
                            ? isDark
                              ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200 focus:border-emerald-400'
                              : 'bg-emerald-50 border-emerald-300 text-emerald-900 focus:border-emerald-500'
                            : isDark
                            ? 'bg-black/20 border-white/[0.06] text-gray-400'
                            : 'bg-white border-black/[0.08] text-gray-500'
                        }`}
                      />
                    </div>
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
              ))}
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
              onClick={onClose}
              className={`px-4 py-2 rounded-xl text-xs font-semibold border transition-colors ${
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
                <span>선택 항목 승인 반영 ({selectedCount}건)</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
