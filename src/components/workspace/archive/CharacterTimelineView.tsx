import { useState, useMemo } from 'react';
import {
  History,
  Plus,
  Edit3,
  Trash2,
  Calendar,
  Sparkles,
  ExternalLink,
  Check,
  X,
  BookOpen,
} from 'lucide-react';
import type {
  ArchiveCategory,
  ArchiveItem,
  CharacterHistoryLog,
  CharacterMeta,
  Episode,
  ProjectChronologyConfig,
} from '../types';
import { getOrderedDocumentList } from '../utils';
import { formatHistoryLogNarrative } from '../../../hooks/useCharacterEntityHighlights';
import { useAlertConfirm } from '../../../context/AlertConfirmContext';

interface CharacterTimelineViewProps {
  isDark: boolean;
  projectId: string;
  character: ArchiveItem;
  characterMetaDraft: CharacterMeta;
  onSyncLatestMetaToDraft: (updates: Partial<CharacterMeta>) => void;
  logs: CharacterHistoryLog[];
  setCharacterHistoryLogs?: React.Dispatch<React.SetStateAction<CharacterHistoryLog[]>>;
  episodes?: Episode[];
  chronologyConfig?: ProjectChronologyConfig;
  onOpenEpisode?: (episodeId: string) => void;
}

const TIMELINE_HEADER_COPY: Record<
  ArchiveCategory,
  {
    title: string;
    subtitle: string;
    summaryPlaceholder: string;
    titlePlaceholder: string;
    emptyText: string;
  }
> = {
  character: {
    title: '인물 활동 연대기 및 서사 변천사',
    subtitle: '회차 진행에 따른 인물의 핵심 행적, 각성·부상, 거점 이동과 관계 변화를 자연스러운 핵심 문장으로 누적 기록합니다.',
    summaryPlaceholder:
      '예: 숲속 공터에서 깨어나 손끝에 맴도는 검푸른 별빛의 성광 마력을 처음으로 자각했으며, 추적자들을 피해 동부 그림자 숲 입구로 거점을 옮김.',
    titlePlaceholder: '예: 고대 성광 마력 각성 (선택 — 비워두면 요약 문장에서 자동 생성)',
    emptyText: '아직 기록된 인물 활동 연대기가 없습니다.',
  },
  location: {
    title: '장소·세계 변천 연대기',
    subtitle: '회차 진행에 따라 장소에서 일어난 주요 사건, 지형·결계 변화, 점령 상태를 핵심 서사 문장으로 추적합니다.',
    summaryPlaceholder:
      '예: 검은 망토 사내의 의뢰로 중심부 탐사가 시작되며 고대 안개 결계가 다시 활성화되고 외부인의 출입이 봉쇄됨.',
    titlePlaceholder: '예: 그림자 숲 중심부 탐사 개시 (선택)',
    emptyText: '아직 기록된 장소 변천 연대기가 없습니다.',
  },
  equipment: {
    title: '장비·아이템 변천 연대기',
    subtitle: '아이템의 획득, 소유자 변경, 봉인 해제, 파손 및 강화 이력을 회차별 자연어 문장으로 추적합니다.',
    summaryPlaceholder:
      '예: 고대 제단에서 유진의 성광 마력에 공명하며 검신의 첫 번째 봉인이 해제되어 어둠 정화 권능이 깨어남.',
    titlePlaceholder: '예: 제1봉인 해제 및 소유권 각인 (선택)',
    emptyText: '아직 기록된 아이템 변천 연대기가 없습니다.',
  },
  skill: {
    title: '기술·마법 성장 및 변천 연대기',
    subtitle: '기술이나 마법의 최초 습득, 경지 상승, 응용기 발현 및 제약 조건 발견 이력을 핵심 문장으로 기록합니다.',
    summaryPlaceholder:
      '예: 위기 상황에서 마력 회로를 역류시켜 반경 50m의 어둠을 정화하는 결계 형태로 최초 발현했으나 극심한 마력 소모 반동이 확인됨.',
    titlePlaceholder: '예: 정화 결계 형태 최초 발현 (선택)',
    emptyText: '아직 기록된 기술·마법 변천 연대기가 없습니다.',
  },
  etc: {
    title: '설정 변천 연대기',
    subtitle: '세력 판도, 고대 유물 해독, 세계관 법칙 등 회차별로 드러난 핵심 설정 변화를 자연어 문장으로 추적합니다.',
    summaryPlaceholder:
      '예: 고대 서판의 첫 문장이 해독되며 대재앙의 발생 주기와 검은 마법사의 봉인 위치에 관한 결정적 단서가 밝혀짐.',
    titlePlaceholder: '예: 고대 문자 1차 해독 완료 (선택)',
    emptyText: '아직 기록된 설정 변천 연대기가 없습니다.',
  },
};

function deriveShortTitleFromSummary(summary: string): string {
  const cleaned = summary.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= 32) return cleaned;
  const firstClause = cleaned.split(/[.!?。]/)[0]?.trim() || cleaned;
  if (firstClause.length <= 34) return firstClause;
  return `${firstClause.slice(0, 32).trim()}…`;
}

export default function CharacterTimelineView({
  isDark,
  projectId,
  character,
  characterMetaDraft,
  onSyncLatestMetaToDraft,
  logs,
  setCharacterHistoryLogs,
  episodes = [],
  chronologyConfig,
  onOpenEpisode,
}: CharacterTimelineViewProps) {
  const { showAlert, showConfirm } = useAlertConfirm();

  const copy = TIMELINE_HEADER_COPY[character.category] || TIMELINE_HEADER_COPY.etc;
  const orderedDocs = useMemo(() => getOrderedDocumentList(episodes), [episodes]);

  const characterLogs = useMemo(() => {
    return logs
      .filter(l => l.characterId === character.id)
      .sort((a, b) => {
        if (a.chapterOrder !== b.chapterOrder) return a.chapterOrder - b.chapterOrder;
        return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      });
  }, [logs, character.id]);

  const maxExistingChapterOrder = useMemo(
    () => characterLogs.reduce((max, l) => (l.chapterOrder > max ? l.chapterOrder : max), 0),
    [characterLogs]
  );

  // 폼 열림/편집 상태
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingLogId, setEditingLogId] = useState<string | null>(null);

  const [formEpisodeId, setFormEpisodeId] = useState<string>('');
  const [formChapterOrder, setFormChapterOrder] = useState<number>(1);
  const [formStoryYear, setFormStoryYear] = useState<string>('');
  const [formEventTitle, setFormEventTitle] = useState<string>('');
  const [formDescription, setFormDescription] = useState<string>('');
  const [syncToCurrentProfile, setSyncToCurrentProfile] = useState<boolean>(true);

  const resetForm = () => {
    const defaultEp = orderedDocs.length > 0 ? orderedDocs[orderedDocs.length - 1] : null;
    const defaultOrder = orderedDocs.length > 0 ? orderedDocs.length : 1;
    const defaultYear =
      defaultEp?.storyYear != null
        ? String(defaultEp.storyYear)
        : chronologyConfig?.baseStartYear != null
        ? String(chronologyConfig.baseStartYear)
        : '';

    setEditingLogId(null);
    setFormEpisodeId(defaultEp ? defaultEp.id : '');
    setFormChapterOrder(defaultOrder);
    setFormStoryYear(defaultYear);
    setFormEventTitle('');
    setFormDescription('');
    setSyncToCurrentProfile(defaultOrder >= maxExistingChapterOrder);
  };

  const handleOpenAddForm = () => {
    resetForm();
    setIsFormOpen(true);
  };

  const handleOpenEditForm = (log: CharacterHistoryLog) => {
    setEditingLogId(log.id);
    setFormEpisodeId(log.episodeId || '');
    setFormChapterOrder(log.chapterOrder);
    setFormStoryYear(log.storyYear != null ? String(log.storyYear) : '');
    setFormEventTitle(log.eventTitle);
    setFormDescription(formatHistoryLogNarrative(log));
    setSyncToCurrentProfile(log.chapterOrder >= maxExistingChapterOrder);
    setIsFormOpen(true);
  };

  const handleEpisodeSelectChange = (epId: string) => {
    setFormEpisodeId(epId);
    if (!epId) return;
    const foundIdx = orderedDocs.findIndex(ep => ep.id === epId);
    if (foundIdx >= 0) {
      const nextOrder = foundIdx + 1;
      setFormChapterOrder(nextOrder);
      if (!editingLogId) {
        setSyncToCurrentProfile(nextOrder >= maxExistingChapterOrder);
      }
      const selectedEp = orderedDocs[foundIdx];
      if (selectedEp.storyYear != null) {
        setFormStoryYear(String(selectedEp.storyYear));
      }
    }
  };

  const handleSubmitLog = () => {
    if (!setCharacterHistoryLogs) return;
    const trimmedDesc = formDescription.trim();
    const trimmedTitle = formEventTitle.trim();

    if (!trimmedDesc && !trimmedTitle) {
      showAlert('회차 내 핵심 변화·사건 요약 문장을 입력해주세요.');
      return;
    }

    const finalDescription = trimmedDesc || trimmedTitle;
    const finalEventTitle = trimmedTitle || deriveShortTitleFromSummary(finalDescription);

    const parsedOrder = Math.max(1, Number(formChapterOrder) || 1);
    const parsedYear =
      formStoryYear.trim() !== '' && !Number.isNaN(Number(formStoryYear))
        ? Number(formStoryYear)
        : null;

    const matchedEp = formEpisodeId ? orderedDocs.find(e => e.id === formEpisodeId) : undefined;
    const nowIso = new Date().toISOString();

    if (editingLogId) {
      setCharacterHistoryLogs(prev =>
        prev.map(item =>
          item.id === editingLogId
            ? {
                ...item,
                episodeId: formEpisodeId || null,
                chapterOrder: parsedOrder,
                episodeTitleSnapshot: matchedEp ? matchedEp.title : item.episodeTitleSnapshot,
                storyYear: parsedYear,
                eventTitle: finalEventTitle,
                description: finalDescription,
                statusAfter: undefined,
                titleAfter: undefined,
                locationAfter: undefined,
                updatedAt: nowIso,
              }
            : item
        )
      );
    } else {
      const newLog: CharacterHistoryLog = {
        id: crypto.randomUUID(),
        projectId,
        characterId: character.id,
        episodeId: formEpisodeId || null,
        chapterOrder: parsedOrder,
        episodeTitleSnapshot: matchedEp?.title,
        storyYear: parsedYear,
        eventTitle: finalEventTitle,
        description: finalDescription,
        source: 'manual',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      setCharacterHistoryLogs(prev => [...prev, newLog]);
    }

    if (syncToCurrentProfile) {
      onSyncLatestMetaToDraft({
        currentSummary: finalDescription,
      });
    }

    setIsFormOpen(false);
    setEditingLogId(null);
  };

  const handleDeleteLog = async (log: CharacterHistoryLog) => {
    if (!setCharacterHistoryLogs) return;
    const label = log.eventTitle || log.description?.slice(0, 24) || '해당 기록';
    if (!(await showConfirm(`'${label}' 연대기 기록을 삭제하시겠습니까?`))) return;
    setCharacterHistoryLogs(prev => prev.filter(item => item.id !== log.id));
  };

  const formatYearAndAgeBadge = (storyYear?: number | null): string | null => {
    if (storyYear == null) return null;
    const eraPrefix = chronologyConfig?.calendarEraName ? `${chronologyConfig.calendarEraName} ` : '';
    if (character.category === 'character') {
      const birthYear = characterMetaDraft.birthYear ?? character.characterMeta?.birthYear;
      if (birthYear != null) {
        const offset = chronologyConfig?.ageCountMode === 'korean_traditional' ? 1 : 0;
        const age = storyYear - birthYear + offset;
        return `${eraPrefix}${storyYear}년 · ${age}세`;
      }
    }
    return `${eraPrefix}${storyYear}년`;
  };

  return (
    <div
      className={`p-6 rounded-2xl border flex flex-col gap-5 ${
        isDark ? 'bg-[#111216] border-white/[0.06]' : 'bg-white border-black/[0.06] shadow-sm'
      }`}
    >
      {/* 상단 헤더 */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h3 className={`text-sm font-bold flex items-center gap-2 ${isDark ? 'text-white' : 'text-[#121316]'}`}>
            <History className="w-4 h-4 text-[#5E6AD2]" />
            <span>{copy.title}</span>
            <span
              className={`text-[11px] px-2 py-0.5 rounded-full font-semibold ${
                isDark ? 'bg-[#5E6AD2]/15 text-[#7480E2]' : 'bg-[#5E6AD2]/10 text-[#5E6AD2]'
              }`}
            >
              {characterLogs.length}건
            </span>
          </h3>
          <p className={`text-xs mt-0.5 ${isDark ? 'text-[#A1A1AA]' : 'text-[#71717A]'}`}>
            {copy.subtitle}
          </p>
        </div>

        {!isFormOpen && setCharacterHistoryLogs && (
          <button
            type="button"
            onClick={handleOpenAddForm}
            className="px-3.5 py-2 rounded-xl text-xs font-bold bg-[#5E6AD2] hover:bg-[#4E5AC2] text-white flex items-center gap-1.5 shadow-sm transition-all"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>변천 요약 기록 추가</span>
          </button>
        )}
      </div>

      {/* 사건 요약 추가 / 수정 폼 */}
      {isFormOpen && (
        <div
          className={`p-4 rounded-xl border flex flex-col gap-3.5 ${
            isDark ? 'bg-black/30 border-[#5E6AD2]/40' : 'bg-[#F8F9FC] border-[#5E6AD2]/30'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[#5E6AD2] flex items-center gap-1.5">
              {editingLogId ? <Edit3 className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              <span>{editingLogId ? '변천 요약 기록 수정' : '새 회차 변천 요약 추가'}</span>
            </span>
            <button
              type="button"
              onClick={() => {
                setIsFormOpen(false);
                setEditingLogId(null);
              }}
              className={`p-1 rounded-lg ${isDark ? 'text-[#A1A1AA] hover:text-white' : 'text-[#71717A] hover:text-black'}`}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className={`block text-[11px] font-bold mb-1 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                연결 회차 선택
              </label>
              <select
                value={formEpisodeId}
                onChange={e => handleEpisodeSelectChange(e.target.value)}
                className={`w-full px-3 py-2 rounded-xl text-xs border outline-none ${
                  isDark
                    ? 'bg-[#18191E] border-white/[0.08] text-white focus:border-[#5E6AD2]'
                    : 'bg-white border-black/[0.08] text-gray-900 focus:border-[#5E6AD2]'
                }`}
              >
                <option value="">직접 회차 번호 지정</option>
                {orderedDocs.map((ep, idx) => (
                  <option key={ep.id} value={ep.id}>
                    제 {idx + 1}화 - {ep.title || '제목 없음'}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className={`block text-[11px] font-bold mb-1 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                회차 순번 (제 N화) <span className="text-red-400">*</span>
              </label>
              <input
                type="number"
                min={1}
                value={formChapterOrder}
                onChange={e => {
                  const nextOrder = Math.max(1, Number(e.target.value) || 1);
                  setFormChapterOrder(nextOrder);
                  if (!editingLogId) {
                    setSyncToCurrentProfile(nextOrder >= maxExistingChapterOrder);
                  }
                }}
                className={`w-full px-3 py-2 rounded-xl text-xs border outline-none ${
                  isDark
                    ? 'bg-[#18191E] border-white/[0.08] text-white focus:border-[#5E6AD2]'
                    : 'bg-white border-black/[0.08] text-gray-900 focus:border-[#5E6AD2]'
                }`}
              />
            </div>

            <div>
              <label className={`block text-[11px] font-bold mb-1 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                작중 연도 ({chronologyConfig?.calendarEraName || '선택'})
              </label>
              <input
                type="number"
                value={formStoryYear}
                onChange={e => setFormStoryYear(e.target.value)}
                placeholder={chronologyConfig?.baseStartYear != null ? `예: ${chronologyConfig.baseStartYear}` : '예: 932'}
                className={`w-full px-3 py-2 rounded-xl text-xs border outline-none ${
                  isDark
                    ? 'bg-[#18191E] border-white/[0.08] text-white focus:border-[#5E6AD2]'
                    : 'bg-white border-black/[0.08] text-gray-900 focus:border-[#5E6AD2]'
                }`}
              />
            </div>
          </div>

          {/* 핵심 서사 요약 문장 (메인 필수 입력) */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-1 flex-wrap">
              <label className={`text-[11px] font-bold ${isDark ? 'text-white' : 'text-[#121316]'}`}>
                핵심 변화·행적 자연어 문장 <span className="text-red-400">*</span>
              </label>
              <span className={`text-[10px] ${isDark ? 'text-[#A1A1AA]' : 'text-[#71717A]'}`}>
                키워드 나열 대신 위치 이동, 상태 변화, 주요 사건이 빠짐없이 드러나는 문장으로 기록하세요.
              </span>
            </div>
            <textarea
              rows={3}
              value={formDescription}
              onChange={e => setFormDescription(e.target.value)}
              placeholder={copy.summaryPlaceholder}
              className={`w-full px-3.5 py-2.5 rounded-xl text-xs border outline-none resize-y leading-relaxed font-medium ${
                isDark
                  ? 'bg-[#18191E] border-white/[0.1] text-white focus:border-[#5E6AD2]'
                  : 'bg-white border-black/[0.1] text-gray-900 focus:border-[#5E6AD2]'
              }`}
            />
          </div>

          <div>
            <label className={`block text-[11px] font-bold mb-1 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
              사건 소제목 (선택)
            </label>
            <input
              type="text"
              value={formEventTitle}
              onChange={e => setFormEventTitle(e.target.value)}
              placeholder={copy.titlePlaceholder}
              className={`w-full px-3 py-2 rounded-xl text-xs border outline-none ${
                isDark
                  ? 'bg-[#18191E] border-white/[0.08] text-white focus:border-[#5E6AD2]'
                  : 'bg-white border-black/[0.08] text-gray-900 focus:border-[#5E6AD2]'
              }`}
            />
          </div>

          <div className="flex items-center justify-between gap-3 pt-1 flex-wrap">
            <label className="inline-flex items-center gap-2 cursor-pointer text-xs select-none">
              <input
                type="checkbox"
                checked={syncToCurrentProfile}
                onChange={e => setSyncToCurrentProfile(e.target.checked)}
                className="rounded accent-[#5E6AD2]"
              />
              <span className={isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}>
                입력한 핵심 요약 문장을 아카이브 최신 요약에도 함께 동기화
              </span>
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setIsFormOpen(false);
                  setEditingLogId(null);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                  isDark
                    ? 'border-white/[0.08] text-[#A1A1AA] hover:bg-white/[0.05]'
                    : 'border-black/[0.08] text-[#55555A] hover:bg-black/[0.04]'
                }`}
              >
                취소
              </button>
              <button
                type="button"
                onClick={handleSubmitLog}
                className="px-3.5 py-1.5 rounded-lg text-xs font-bold bg-[#5E6AD2] hover:bg-[#4E5AC2] text-white flex items-center gap-1.5"
              >
                <Check className="w-3.5 h-3.5" />
                <span>{editingLogId ? '수정 반영' : '연대기 추가'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 세로 타임라인 리스트 */}
      {characterLogs.length === 0 ? (
        <div
          className={`py-12 px-4 rounded-xl border border-dashed flex flex-col items-center justify-center text-center gap-2 ${
            isDark ? 'border-white/[0.08] text-[#A1A1AA]' : 'border-black/[0.08] text-[#71717A]'
          }`}
        >
          <BookOpen className="w-8 h-8 opacity-40 stroke-1.5" />
          <p className="text-xs font-semibold">{copy.emptyText}</p>
          <p className="text-[11px] opacity-80">
            상단의 [변천 요약 기록 추가] 버튼을 누르거나, 집필실에서 [설정 변화 감지]로 회차별 핵심 변화를 자동 추출해보세요.
          </p>
        </div>
      ) : (
        <div className="relative pl-6 ml-2 border-l-2 border-[#5E6AD2]/35 flex flex-col gap-4 py-1">
          {characterLogs.map(log => {
            const liveEpisode = log.episodeId ? orderedDocs.find(e => e.id === log.episodeId) : undefined;
            const yearBadge = formatYearAndAgeBadge(log.storyYear);
            const mainNarrative = formatHistoryLogNarrative(log);
            const showDistinctHeadline =
              Boolean(log.eventTitle?.trim()) &&
              Boolean(log.description?.trim()) &&
              log.eventTitle.trim() !== log.description!.trim() &&
              !log.description!.trim().startsWith(log.eventTitle.replace(/…$/, '').trim());

            return (
              <div
                key={log.id}
                className={`relative p-4 rounded-xl border transition-all ${
                  isDark
                    ? 'bg-white/[0.02] border-white/[0.06] hover:border-[#5E6AD2]/40'
                    : 'bg-gray-50/70 border-black/[0.06] hover:border-[#5E6AD2]/40'
                }`}
              >
                {/* 타임라인 원형 마커 */}
                <span
                  className={`absolute -left-[31px] top-5 w-3.5 h-3.5 rounded-full border-2 border-[#5E6AD2] ${
                    log.source === 'ai_approved' ? 'bg-[#5E6AD2]' : isDark ? 'bg-[#111216]' : 'bg-white'
                  }`}
                />

                {/* 상단 메타 배지 줄 & 액션 버튼 */}
                <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span
                      className={`px-2 py-0.5 rounded-md text-[11px] font-bold bg-[#5E6AD2]/15 border border-[#5E6AD2]/25 ${
                        isDark ? 'text-[#7480E2]' : 'text-[#5E6AD2]'
                      }`}
                    >
                      제 {log.chapterOrder}화
                    </span>

                    {(liveEpisode?.title || log.episodeTitleSnapshot) && (
                      <span className={`text-xs font-medium truncate max-w-56 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                        {liveEpisode?.title || log.episodeTitleSnapshot}
                      </span>
                    )}

                    {yearBadge && (
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold border ${
                          isDark
                            ? 'bg-white/[0.04] border-white/[0.08] text-gray-300'
                            : 'bg-white border-black/[0.08] text-gray-700'
                        }`}
                      >
                        <Calendar className="w-3 h-3 text-[#5E6AD2]" />
                        <span>{yearBadge}</span>
                      </span>
                    )}

                    {log.source === 'ai_approved' && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-indigo-500/15 text-indigo-400 border border-indigo-500/25">
                        <Sparkles className="w-2.5 h-2.5" />
                        <span>AI 추출됨</span>
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1">
                    {liveEpisode && onOpenEpisode && (
                      <button
                        type="button"
                        onClick={() => onOpenEpisode(liveEpisode.id)}
                        title="해당 회차 열기"
                        className={`px-2 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition-colors ${
                          isDark
                            ? 'text-[#A1A1AA] hover:bg-white/[0.06] hover:text-white'
                            : 'text-[#55555A] hover:bg-black/[0.05] hover:text-black'
                        }`}
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>회차 이동</span>
                      </button>
                    )}
                    {setCharacterHistoryLogs && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleOpenEditForm(log)}
                          title="수정"
                          className={`p-1.5 rounded-lg transition-colors ${
                            isDark
                              ? 'text-[#A1A1AA] hover:bg-white/[0.06] hover:text-white'
                              : 'text-[#55555A] hover:bg-black/[0.05] hover:text-black'
                          }`}
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteLog(log)}
                          title="삭제"
                          className="p-1.5 rounded-lg text-red-400 hover:bg-red-500/10 hover:text-red-500 transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* 핵심 서사 변화 요약 (메인 컨텐츠) */}
                {showDistinctHeadline && (
                  <div className="text-[11px] font-bold text-[#5E6AD2] mb-1">
                    {log.eventTitle}
                  </div>
                )}

                <p className={`text-sm font-medium leading-relaxed whitespace-pre-line ${isDark ? 'text-white' : 'text-[#121316]'}`}>
                  {mainNarrative}
                </p>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
