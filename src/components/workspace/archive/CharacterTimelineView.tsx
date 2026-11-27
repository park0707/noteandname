import { useState, useMemo } from 'react';
import {
  History,
  Plus,
  Edit3,
  Trash2,
  Calendar,
  Activity,
  Award,
  MapPin,
  Sparkles,
  ExternalLink,
  Check,
  X,
  BookOpen,
  Quote,
} from 'lucide-react';
import type {
  ArchiveItem,
  CharacterHistoryLog,
  CharacterMeta,
  Episode,
  ProjectChronologyConfig,
} from '../types';
import { getOrderedDocumentList } from '../utils';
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
  const [formStatusAfter, setFormStatusAfter] = useState<string>('');
  const [formTitleAfter, setFormTitleAfter] = useState<string>('');
  const [formLocationAfter, setFormLocationAfter] = useState<string>('');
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
    setFormStatusAfter('');
    setFormTitleAfter('');
    setFormLocationAfter('');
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
    setFormDescription(log.description || '');
    setFormStatusAfter(log.statusAfter || '');
    setFormTitleAfter(log.titleAfter || '');
    setFormLocationAfter(log.locationAfter || '');
    setSyncToCurrentProfile(false);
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
    if (!formEventTitle.trim()) {
      showAlert('핵심 사건 제목을 입력해주세요.');
      return;
    }

    const parsedOrder = Math.max(1, Number(formChapterOrder) || 1);
    const parsedYear = formStoryYear.trim() !== '' && !Number.isNaN(Number(formStoryYear))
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
                eventTitle: formEventTitle.trim(),
                description: formDescription.trim(),
                statusAfter: formStatusAfter.trim() || undefined,
                titleAfter: formTitleAfter.trim() || undefined,
                locationAfter: formLocationAfter.trim() || undefined,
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
        eventTitle: formEventTitle.trim(),
        description: formDescription.trim(),
        statusAfter: formStatusAfter.trim() || undefined,
        titleAfter: formTitleAfter.trim() || undefined,
        locationAfter: formLocationAfter.trim() || undefined,
        source: 'manual',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      setCharacterHistoryLogs(prev => [...prev, newLog]);
    }

    if (syncToCurrentProfile) {
      const metaUpdates: Partial<CharacterMeta> = {};
      if (formStatusAfter.trim()) metaUpdates.currentStatus = formStatusAfter.trim();
      if (formTitleAfter.trim()) metaUpdates.currentTitle = formTitleAfter.trim();
      if (formLocationAfter.trim()) metaUpdates.currentLocation = formLocationAfter.trim();
      if (Object.keys(metaUpdates).length > 0) {
        onSyncLatestMetaToDraft(metaUpdates);
      }
    }

    setIsFormOpen(false);
    setEditingLogId(null);
  };

  const handleDeleteLog = async (log: CharacterHistoryLog) => {
    if (!setCharacterHistoryLogs) return;
    if (!(await showConfirm(`'${log.eventTitle}' 연대기 기록을 삭제하시겠습니까?`))) return;
    setCharacterHistoryLogs(prev => prev.filter(item => item.id !== log.id));
  };

  const formatYearAndAgeBadge = (storyYear?: number | null): string | null => {
    if (storyYear == null) return null;
    const eraPrefix = chronologyConfig?.calendarEraName ? `${chronologyConfig.calendarEraName} ` : '';
    const birthYear = characterMetaDraft.birthYear ?? character.characterMeta?.birthYear;
    if (birthYear != null) {
      const offset = chronologyConfig?.ageCountMode === 'korean_traditional' ? 1 : 0;
      const age = storyYear - birthYear + offset;
      return `${eraPrefix}${storyYear}년 · ${age}세`;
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
            <span>인물 활동 연대기 및 상태 변천사</span>
            <span
              className={`text-[11px] px-2 py-0.5 rounded-full font-semibold ${
                isDark ? 'bg-[#5E6AD2]/15 text-[#7480E2]' : 'bg-[#5E6AD2]/10 text-[#5E6AD2]'
              }`}
            >
              {characterLogs.length}건
            </span>
          </h3>
          <p className={`text-xs mt-0.5 ${isDark ? 'text-[#A1A1AA]' : 'text-[#71717A]'}`}>
            회차 진행에 따른 핵심 사건, 각성/부상 상태, 신분 및 위치 변화를 시간순으로 추적합니다.
          </p>
        </div>

        {!isFormOpen && setCharacterHistoryLogs && (
          <button
            type="button"
            onClick={handleOpenAddForm}
            className="px-3.5 py-2 rounded-xl text-xs font-bold bg-[#5E6AD2] hover:bg-[#4E5AC2] text-white flex items-center gap-1.5 shadow-sm transition-all"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>수동 사건 기록 추가</span>
          </button>
        )}
      </div>

      {/* 사건 추가 / 수정 폼 */}
      {isFormOpen && (
        <div
          className={`p-4 rounded-xl border flex flex-col gap-3.5 ${
            isDark ? 'bg-black/30 border-[#5E6AD2]/40' : 'bg-[#F8F9FC] border-[#5E6AD2]/30'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[#5E6AD2] flex items-center gap-1.5">
              {editingLogId ? <Edit3 className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              <span>{editingLogId ? '연대기 사건 기록 수정' : '새 연대기 사건 추가'}</span>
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
                사건 당시 작중 연도 (선택)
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

          <div>
            <label className={`block text-[11px] font-bold mb-1 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
              핵심 사건 제목 <span className="text-red-400">*</span>
            </label>
            <input
              type="text"
              value={formEventTitle}
              onChange={e => setFormEventTitle(e.target.value)}
              placeholder="예: 동부 전선 흑마법 방어막 돌파 및 부단장 서임"
              className={`w-full px-3 py-2 rounded-xl text-xs border outline-none ${
                isDark
                  ? 'bg-[#18191E] border-white/[0.08] text-white focus:border-[#5E6AD2]'
                  : 'bg-white border-black/[0.08] text-gray-900 focus:border-[#5E6AD2]'
              }`}
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className={`block text-[11px] font-bold mb-1 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                사건 이후 상태 변화 (선택)
              </label>
              <input
                type="text"
                value={formStatusAfter}
                onChange={e => setFormStatusAfter(e.target.value)}
                placeholder="예: 성광 2각성 / 왼팔 화상"
                className={`w-full px-3 py-2 rounded-xl text-xs border outline-none ${
                  isDark
                    ? 'bg-[#18191E] border-white/[0.08] text-white focus:border-[#5E6AD2]'
                    : 'bg-white border-black/[0.08] text-gray-900 focus:border-[#5E6AD2]'
                }`}
              />
            </div>

            <div>
              <label className={`block text-[11px] font-bold mb-1 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                사건 이후 신분/칭호 (선택)
              </label>
              <input
                type="text"
                value={formTitleAfter}
                onChange={e => setFormTitleAfter(e.target.value)}
                placeholder="예: 제3기사단 부단장"
                className={`w-full px-3 py-2 rounded-xl text-xs border outline-none ${
                  isDark
                    ? 'bg-[#18191E] border-white/[0.08] text-white focus:border-[#5E6AD2]'
                    : 'bg-white border-black/[0.08] text-gray-900 focus:border-[#5E6AD2]'
                }`}
              />
            </div>

            <div>
              <label className={`block text-[11px] font-bold mb-1 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                사건 이후 체류 위치 (선택)
              </label>
              <input
                type="text"
                value={formLocationAfter}
                onChange={e => setFormLocationAfter(e.target.value)}
                placeholder="예: 북부 전선 요새"
                className={`w-full px-3 py-2 rounded-xl text-xs border outline-none ${
                  isDark
                    ? 'bg-[#18191E] border-white/[0.08] text-white focus:border-[#5E6AD2]'
                    : 'bg-white border-black/[0.08] text-gray-900 focus:border-[#5E6AD2]'
                }`}
              />
            </div>
          </div>

          <div>
            <label className={`block text-[11px] font-bold mb-1 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
              상세 메모 (선택)
            </label>
            <textarea
              rows={2}
              value={formDescription}
              onChange={e => setFormDescription(e.target.value)}
              placeholder="사건의 배경이나 향후 복선과의 연결점을 간단히 메모하세요."
              className={`w-full px-3 py-2 rounded-xl text-xs border outline-none resize-y ${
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
                입력한 상태·칭호·위치를 캐릭터 최신 프로필 입력란에도 함께 동기화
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
          <p className="text-xs font-semibold">아직 기록된 활동 연대기가 없습니다.</p>
          <p className="text-[11px] opacity-80">
            상단의 [수동 사건 기록 추가] 버튼을 누르거나, 집필실에서 [인물 상태 감지]로 회차별 행적을 자동 수집해보세요.
          </p>
        </div>
      ) : (
        <div className="relative pl-6 ml-2 border-l-2 border-[#5E6AD2]/35 flex flex-col gap-4 py-1">
          {characterLogs.map(log => {
            const liveEpisode = log.episodeId ? orderedDocs.find(e => e.id === log.episodeId) : undefined;
            const yearBadge = formatYearAndAgeBadge(log.storyYear);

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
                        <span>AI 승인됨</span>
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

                {/* 사건 본문 타이틀 */}
                <h4 className={`text-sm font-bold ${isDark ? 'text-white' : 'text-[#121316]'}`}>
                  {log.eventTitle}
                </h4>

                {log.description && (
                  <p className={`text-xs mt-1 leading-relaxed ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                    {log.description}
                  </p>
                )}

                {/* 변경 스냅샷 배지 그룹 */}
                {(log.titleAfter || log.statusAfter || log.locationAfter) && (
                  <div className="flex flex-wrap gap-1.5 mt-2.5">
                    {log.titleAfter && (
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold border ${
                          isDark
                            ? 'bg-amber-500/10 border-amber-500/25 text-amber-300'
                            : 'bg-amber-50 border-amber-200 text-amber-700'
                        }`}
                      >
                        <Award className="w-3 h-3 shrink-0" />
                        <span>칭호/신분: {log.titleAfter}</span>
                      </span>
                    )}
                    {log.statusAfter && (
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold border ${
                          isDark
                            ? 'bg-sky-500/10 border-sky-500/25 text-sky-300'
                            : 'bg-sky-50 border-sky-200 text-sky-700'
                        }`}
                      >
                        <Activity className="w-3 h-3 shrink-0" />
                        <span>상태: {log.statusAfter}</span>
                      </span>
                    )}
                    {log.locationAfter && (
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold border ${
                          isDark
                            ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                            : 'bg-emerald-50 border-emerald-200 text-emerald-700'
                        }`}
                      >
                        <MapPin className="w-3 h-3 shrink-0" />
                        <span>위치: {log.locationAfter}</span>
                      </span>
                    )}
                  </div>
                )}

                {/* AI 발췌 근거 문장 */}
                {log.quoteSnippet && (
                  <div
                    className={`mt-2.5 px-3 py-2 rounded-lg border-l-2 border-[#5E6AD2] text-[11px] flex items-start gap-2 ${
                      isDark ? 'bg-black/25 text-[#A1A1AA]' : 'bg-white text-[#55555A]'
                    }`}
                  >
                    <Quote className="w-3.5 h-3.5 text-[#5E6AD2] shrink-0 mt-0.5" />
                    <span className="italic leading-relaxed">"{log.quoteSnippet}"</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
