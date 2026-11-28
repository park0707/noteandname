import { useState } from 'react';
import {
  ShieldAlert,
  AlertTriangle,
  Info,
  X,
  LocateFixed,
  EyeOff,
  CheckCircle2,
  RefreshCw,
  Sparkles,
  History,
  Quote,
  Loader2,
  User,
  Shield,
  MapPin,
  Zap,
  Package,
  ChevronDown,
  RotateCcw,
  Check,
} from 'lucide-react';
import type {
  ArchiveCategory,
  ConsistencyIssue,
  ConsistencySeverity,
  IgnoredConsistencyRule,
  IgnoreReasonTag,
} from '../../types';

interface SettingConsistencyModalProps {
  isDark: boolean;
  isOpen: boolean;
  onClose: () => void;
  episodeId: string;
  episodeTitle: string;
  chapterOrder: number;
  tier1Issues: ConsistencyIssue[];
  tier2Issues: ConsistencyIssue[];
  hasRunTier2: boolean;
  isLoadingTier2: boolean;
  tier2ErrorMessage: string | null;
  tier2ProviderName?: string;
  tier2IsFromCache?: boolean;
  cooldownSeconds: number;
  ignoredRules: IgnoredConsistencyRule[];
  onRunTier2Check: (forceRefresh: boolean) => void;
  onLocateInEditor: (evidenceQuote: string) => void;
  onIgnoreIssue: (
    issue: ConsistencyIssue,
    scope: 'episode_once' | 'entity_rule_permanent',
    reasonTag: IgnoreReasonTag
  ) => void;
  onRemoveIgnoredRule: (ruleId: string) => void;
  onResolveViaArchiveUpdate: (issue: ConsistencyIssue, newSummaryText: string) => void;
}

const ENTITY_CATEGORY_META: Record<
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

const SEVERITY_META: Record<
  ConsistencySeverity,
  {
    label: string;
    icon: typeof ShieldAlert;
    darkBadge: string;
    lightBadge: string;
    borderDark: string;
    borderLight: string;
  }
> = {
  critical: {
    label: '중대 충돌',
    icon: ShieldAlert,
    darkBadge: 'bg-rose-500/15 border-rose-500/35 text-rose-300',
    lightBadge: 'bg-rose-50 border-rose-200 text-rose-700',
    borderDark: 'border-rose-500/35 bg-[#1A1418]',
    borderLight: 'border-rose-200 bg-rose-50/30',
  },
  warning: {
    label: '주의 확인',
    icon: AlertTriangle,
    darkBadge: 'bg-amber-500/15 border-amber-500/35 text-amber-300',
    lightBadge: 'bg-amber-50 border-amber-200 text-amber-700',
    borderDark: 'border-amber-500/30 bg-[#191714]',
    borderLight: 'border-amber-200 bg-amber-50/30',
  },
  info: {
    label: '참고/회상 확인',
    icon: Info,
    darkBadge: 'bg-sky-500/15 border-sky-500/35 text-sky-300',
    lightBadge: 'bg-sky-50 border-sky-200 text-sky-700',
    borderDark: 'border-sky-500/25 bg-[#14181D]',
    borderLight: 'border-sky-200 bg-sky-50/30',
  },
};

const IGNORE_REASON_LABELS: Record<IgnoreReasonTag, string> = {
  flashback: '과거 회상 장면',
  illusion_dream: '환영 · 꿈 · 착각 연출',
  foreshadowing: '의도된 복선 · 위장 설정',
  false_positive: '단순 문맥 오탐',
};

export default function SettingConsistencyModal({
  isDark,
  isOpen,
  onClose,
  episodeId,
  episodeTitle,
  chapterOrder,
  tier1Issues,
  tier2Issues,
  hasRunTier2,
  isLoadingTier2,
  tier2ErrorMessage,
  tier2ProviderName,
  tier2IsFromCache: _tier2IsFromCache,
  cooldownSeconds,
  ignoredRules,
  onRunTier2Check,
  onLocateInEditor,
  onIgnoreIssue,
  onRemoveIgnoredRule,
  onResolveViaArchiveUpdate,
}: SettingConsistencyModalProps) {
  const [severityFilter, setSeverityFilter] = useState<'all' | ConsistencySeverity>('all');
  const [openIgnoreMenuIssueId, setOpenIgnoreMenuIssueId] = useState<string | null>(null);
  const [resolvingIssueId, setResolvingIssueId] = useState<string | null>(null);
  const [resolveDraftText, setResolveDraftText] = useState<string>('');
  const [showIgnoredDrawer, setShowIgnoredDrawer] = useState<boolean>(false);

  if (!isOpen) return null;

  const allIssues = [...tier1Issues, ...tier2Issues];
  const criticalCount = allIssues.filter(i => i.severity === 'critical').length;
  const warningCount = allIssues.filter(i => i.severity === 'warning').length;
  const infoCount = allIssues.filter(i => i.severity === 'info').length;

  const effectiveFilter: 'all' | ConsistencySeverity =
    severityFilter === 'critical' && criticalCount === 0
      ? 'all'
      : severityFilter === 'warning' && warningCount === 0
      ? 'all'
      : severityFilter === 'info' && infoCount === 0
      ? 'all'
      : severityFilter;

  const filteredIssues =
    effectiveFilter === 'all'
      ? allIssues
      : allIssues.filter(item => item.severity === effectiveFilter);

  const episodeRelevantIgnored = ignoredRules.filter(
    r => r.scope === 'entity_rule_permanent' || r.episodeId === episodeId
  );

  const handleStartResolve = (issue: ConsistencyIssue) => {
    setOpenIgnoreMenuIssueId(null);
    if (resolvingIssueId === issue.id) {
      setResolvingIssueId(null);
      return;
    }
    const defaultSummary =
      issue.suggestedResolution ||
      `${issue.entityName || '대상'}의 상태가 이번 회차 전개에 맞게 변경됨.`;
    setResolveDraftText(defaultSummary);
    setResolvingIssueId(issue.id);
  };

  return (
    <div className="fixed inset-0 z-[9996] flex items-center justify-center bg-black/65 backdrop-blur-sm p-4 animate-in fade-in duration-150">
      <div
        className={`w-full max-w-2xl max-h-[86vh] rounded-2xl border shadow-2xl flex flex-col overflow-hidden ${
          isDark
            ? 'bg-[#121318] border-white/[0.1] text-[#EDEDEF]'
            : 'bg-white border-black/[0.1] text-[#121316]'
        }`}
      >
        {/* 상단 헤더 */}
        <div className="px-6 py-4 border-b border-inherit flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
              <h3 className="text-base font-bold">
                제 {chapterOrder}화 설정 오류·모순 검증 리포트
              </h3>
            </div>
            <p className={`text-xs mt-0.5 truncate ${isDark ? 'text-[#A1A1AA]' : 'text-[#71717A]'}`}>
              {episodeTitle || `제 ${chapterOrder}화`} · 로컬 규칙 검사({tier1Issues.length}건)
              {hasRunTier2
                ? ` · AI 서사 검증(${tier2Issues.length}건${tier2ProviderName ? `, ${tier2ProviderName}` : ''})`
                : ' · AI 서사 정밀 검증 미실행'}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className={`p-1.5 rounded-lg transition-colors ${
              isDark
                ? 'text-[#A1A1AA] hover:bg-white/[0.06] hover:text-white'
                : 'text-[#55555A] hover:bg-black/[0.05] hover:text-black'
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 심각도 요약 필터 바 */}
        {allIssues.length > 0 && (
          <div
            className={`px-6 py-2.5 border-b border-inherit flex items-center gap-1.5 flex-wrap shrink-0 text-[11px] ${
              isDark ? 'bg-white/[0.01]' : 'bg-gray-50/70'
            }`}
          >
            <button
              type="button"
              onClick={() => setSeverityFilter('all')}
              className={`px-2.5 py-1 rounded-lg font-bold border transition-colors ${
                effectiveFilter === 'all'
                  ? 'bg-[#5E6AD2] border-[#5E6AD2] text-white'
                  : isDark
                  ? 'border-white/[0.08] text-[#A1A1AA] hover:text-white'
                  : 'border-black/[0.08] text-[#55555A] hover:text-black'
              }`}
            >
              전체 ({allIssues.length})
            </button>
            {criticalCount > 0 && (
              <button
                type="button"
                onClick={() => setSeverityFilter('critical')}
                className={`px-2.5 py-1 rounded-lg font-bold border transition-colors ${
                  effectiveFilter === 'critical'
                    ? 'bg-rose-500 border-rose-500 text-white'
                    : isDark
                    ? 'border-rose-500/30 text-rose-300 hover:bg-rose-500/10'
                    : 'border-rose-200 text-rose-700 hover:bg-rose-50'
                }`}
              >
                중대 충돌 ({criticalCount})
              </button>
            )}
            {warningCount > 0 && (
              <button
                type="button"
                onClick={() => setSeverityFilter('warning')}
                className={`px-2.5 py-1 rounded-lg font-bold border transition-colors ${
                  effectiveFilter === 'warning'
                    ? 'bg-amber-500 border-amber-500 text-black'
                    : isDark
                    ? 'border-amber-500/30 text-amber-300 hover:bg-amber-500/10'
                    : 'border-amber-200 text-amber-700 hover:bg-amber-50'
                }`}
              >
                주의 확인 ({warningCount})
              </button>
            )}
            {infoCount > 0 && (
              <button
                type="button"
                onClick={() => setSeverityFilter('info')}
                className={`px-2.5 py-1 rounded-lg font-bold border transition-colors ${
                  effectiveFilter === 'info'
                    ? 'bg-sky-500 border-sky-500 text-white'
                    : isDark
                    ? 'border-sky-500/30 text-sky-300 hover:bg-sky-500/10'
                    : 'border-sky-200 text-sky-700 hover:bg-sky-50'
                }`}
              >
                회상/참고 ({infoCount})
              </button>
            )}
          </div>
        )}

        {/* 본문 영역 */}
        <div className="flex-1 overflow-y-auto p-6 flex flex-col gap-4">
          {isLoadingTier2 ? (
            <div className="py-16 flex flex-col items-center justify-center text-center gap-3">
              <Loader2 className="w-8 h-8 text-[#5E6AD2] animate-spin" />
              <div>
                <p className="text-sm font-bold">
                  등장 설정의 직전 연대기와 현재 원고를 정밀 대조하고 있습니다...
                </p>
                <p className={`text-xs mt-1 ${isDark ? 'text-[#A1A1AA]' : 'text-[#71717A]'}`}>
                  현재 회차에 실제 등장한 아카이브 항목만 슬라이싱하여 부상·위치·경지·아이템 모순을 검증합니다.
                </p>
              </div>
            </div>
          ) : (
            <>
              {tier2ErrorMessage && (
                <div
                  className={`p-4 rounded-xl border flex items-start gap-2.5 ${
                    isDark
                      ? 'bg-red-950/25 border-red-500/30 text-red-300'
                      : 'bg-red-50 border-red-200 text-red-700'
                  }`}
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="text-xs leading-relaxed whitespace-pre-wrap">{tier2ErrorMessage}</div>
                </div>
              )}

              {!hasRunTier2 && !tier2ErrorMessage && (
                <div
                  className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 flex-wrap ${
                    isDark
                      ? 'bg-[#5E6AD2]/10 border-[#5E6AD2]/30 text-gray-200'
                      : 'bg-indigo-50/70 border-indigo-200 text-gray-800'
                  }`}
                >
                  <div className="text-xs leading-relaxed">
                    <span className="font-bold text-[#5E6AD2]">Tier 1 로컬 규칙 검사</span>만 표시 중입니다.
                    부상·거점 순간이동·경지 급변 등 서사 맥락 모순까지 확인하려면 우측 버튼을 눌러주세요.
                  </div>
                  <button
                    type="button"
                    disabled={cooldownSeconds > 0}
                    onClick={() => onRunTier2Check(false)}
                    className="px-3 py-1.5 rounded-lg text-xs font-bold bg-[#5E6AD2] hover:bg-[#4E5AC2] disabled:opacity-45 text-white flex items-center gap-1.5 shrink-0 transition-colors"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>
                      {cooldownSeconds > 0 ? `대기 (${cooldownSeconds}초)` : 'AI 서사 정밀 검증 실행'}
                    </span>
                  </button>
                </div>
              )}

              {filteredIssues.length === 0 ? (
                <div className="py-12 flex flex-col items-center justify-center text-center gap-2.5">
                  <CheckCircle2 className="w-10 h-10 text-emerald-400 stroke-1.5" />
                  <p className="text-sm font-bold">감지된 설정 오류나 모순이 없습니다.</p>
                  <p className={`text-xs max-w-md leading-relaxed ${isDark ? 'text-[#A1A1AA]' : 'text-[#71717A]'}`}>
                    {hasRunTier2
                      ? '로컬 규칙(연도·나이·종료 상태) 및 AI 서사 맥락 검증을 모두 통과했습니다.'
                      : '로컬 규칙(연도 역전·출생 나이·사망/파괴 상태 재등장)에서 발견된 충돌이 없습니다.'}
                  </p>
                </div>
              ) : (
                filteredIssues.map(issue => {
                  const sevMeta = SEVERITY_META[issue.severity] || SEVERITY_META.warning;
                  const SevIcon = sevMeta.icon;
                  const catMeta = issue.entityCategory
                    ? ENTITY_CATEGORY_META[issue.entityCategory]
                    : null;
                  const CatIcon = catMeta?.icon;
                  const isIgnoreMenuOpen = openIgnoreMenuIssueId === issue.id;
                  const isResolveOpen = resolvingIssueId === issue.id;

                  return (
                    <div
                      key={issue.id}
                      className={`p-4 rounded-xl border flex flex-col gap-3 transition-all ${
                        isDark ? sevMeta.borderDark : sevMeta.borderLight
                      }`}
                    >
                      {/* 상단 배지 줄 */}
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                              isDark ? sevMeta.darkBadge : sevMeta.lightBadge
                            }`}
                          >
                            <SevIcon className="w-3 h-3 shrink-0" />
                            <span>{sevMeta.label}</span>
                          </span>

                          {catMeta && CatIcon && (
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                                isDark ? catMeta.darkClass : catMeta.lightClass
                              }`}
                            >
                              <CatIcon className="w-2.5 h-2.5 shrink-0" />
                              <span>{catMeta.label}</span>
                            </span>
                          )}

                          {issue.entityName && (
                            <span className="text-xs font-extrabold">{issue.entityName}</span>
                          )}
                        </div>

                        <span
                          className={`px-2 py-0.5 rounded-md text-[10px] font-semibold border ${
                            issue.tier === 'tier1_local'
                              ? isDark
                                ? 'bg-white/[0.04] border-white/[0.08] text-[#A1A1AA]'
                                : 'bg-white border-black/[0.08] text-[#55555A]'
                              : isDark
                              ? 'bg-indigo-500/15 border-indigo-500/30 text-indigo-300'
                              : 'bg-indigo-50 border-indigo-200 text-indigo-700'
                          }`}
                        >
                          {issue.tier === 'tier1_local' ? '로컬 즉시 검증 · 비용 0' : 'AI 서사 정밀 검증'}
                        </span>
                      </div>

                      {/* 제목 및 충돌 사유 */}
                      <div>
                        <h4 className="text-sm font-bold">{issue.conflictTitle}</h4>
                        <p
                          className={`text-xs mt-1 leading-relaxed ${
                            isDark ? 'text-gray-300' : 'text-gray-700'
                          }`}
                        >
                          {issue.description}
                        </p>
                      </div>

                      {/* 직전 설정 근거 & 본문 발췌 문장 비교 박스 */}
                      <div className="flex flex-col gap-1.5 text-[11px]">
                        <div
                          className={`px-3 py-2 rounded-lg border flex items-start gap-2 ${
                            isDark
                              ? 'bg-black/25 border-white/[0.06] text-gray-300'
                              : 'bg-white border-black/[0.06] text-gray-700'
                          }`}
                        >
                          <History className="w-3.5 h-3.5 text-[#5E6AD2] shrink-0 mt-0.5" />
                          <div>
                            <span className="font-bold text-[#5E6AD2] mr-1.5">기존 설정 근거:</span>
                            <span>{issue.priorBaselineText}</span>
                          </div>
                        </div>

                        <div
                          className={`px-3 py-2 rounded-lg border-l-2 border-amber-400 flex items-start gap-2 ${
                            isDark ? 'bg-black/35 text-gray-200' : 'bg-white text-gray-800'
                          }`}
                        >
                          <Quote className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                          <span className="italic leading-relaxed">"{issue.evidenceQuote}"</span>
                        </div>
                      </div>

                      {issue.suggestedResolution && !isResolveOpen && (
                        <div
                          className={`text-[11px] flex items-start gap-1.5 ${
                            isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'
                          }`}
                        >
                          <Sparkles className="w-3 h-3 text-[#5E6AD2] shrink-0 mt-0.5" />
                          <span>해결 가이드: {issue.suggestedResolution}</span>
                        </div>
                      )}

                      {/* 액션 버튼 그룹 */}
                      <div className="flex items-center gap-2 flex-wrap pt-1">
                        <button
                          type="button"
                          onClick={() =>
                            onLocateInEditor(
                              issue.ruleType === 'chronology_year_regression'
                                ? '__FOCUS_STORY_YEAR__'
                                : issue.evidenceQuote
                            )
                          }
                          className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border flex items-center gap-1.5 transition-colors ${
                            isDark
                              ? 'bg-white/[0.04] border-white/[0.1] text-white hover:bg-white/[0.1]'
                              : 'bg-white border-black/[0.1] text-gray-800 hover:bg-gray-100'
                          }`}
                        >
                          <LocateFixed className="w-3 h-3 text-amber-400" />
                          <span>
                            {issue.ruleType === 'chronology_year_regression'
                              ? '시점 연도 입력칸 이동'
                              : '본문 위치 확인'}
                          </span>
                        </button>

                        {/* 의도된 연출 · 무시 드롭다운 */}
                        <div className="relative">
                          <button
                            type="button"
                            onClick={() => {
                              setResolvingIssueId(null);
                              setOpenIgnoreMenuIssueId(isIgnoreMenuOpen ? null : issue.id);
                            }}
                            className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border flex items-center gap-1.5 transition-colors ${
                              isDark
                                ? 'bg-white/[0.03] border-white/[0.08] text-[#A1A1AA] hover:text-white hover:bg-white/[0.08]'
                                : 'bg-white border-black/[0.08] text-[#55555A] hover:text-black hover:bg-gray-100'
                            }`}
                          >
                            <EyeOff className="w-3 h-3" />
                            <span>의도된 연출 · 무시</span>
                            <ChevronDown className="w-3 h-3 opacity-70" />
                          </button>

                          {isIgnoreMenuOpen && (
                            <div
                              className={`absolute left-0 mt-1.5 w-60 rounded-xl border p-1 shadow-2xl z-30 flex flex-col gap-0.5 ${
                                isDark
                                  ? 'bg-[#181920] border-white/[0.12] text-gray-200 shadow-black/80'
                                  : 'bg-white border-black/[0.12] text-gray-800 shadow-black/15'
                              }`}
                            >
                              {(
                                [
                                  { scope: 'episode_once', tag: 'flashback', label: '이번 회차만 무시: 과거 회상 장면' },
                                  { scope: 'episode_once', tag: 'illusion_dream', label: '이번 회차만 무시: 환영·꿈·착각 연출' },
                                  { scope: 'episode_once', tag: 'foreshadowing', label: '이번 회차만 무시: 의도된 복선·위장' },
                                  { scope: 'entity_rule_permanent', tag: 'false_positive', label: '영구 무시: 단순 오탐 (다시 알리지 않음)' },
                                ] as const
                              ).map(opt => (
                                <button
                                  key={`${opt.scope}-${opt.tag}`}
                                  type="button"
                                  onClick={() => {
                                    setOpenIgnoreMenuIssueId(null);
                                    onIgnoreIssue(issue, opt.scope, opt.tag);
                                  }}
                                  className={`w-full text-left px-3 py-1.5 rounded-lg text-[11px] font-semibold transition-colors ${
                                    isDark ? 'hover:bg-white/[0.07]' : 'hover:bg-black/[0.05]'
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* 아카이브 설정 업데이트로 즉시 해결 */}
                        {issue.entityId && (
                          <button
                            type="button"
                            onClick={() => handleStartResolve(issue)}
                            className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border flex items-center gap-1.5 transition-colors ${
                              isDark
                                ? 'bg-[#5E6AD2]/15 border-[#5E6AD2]/35 text-[#7480E2] hover:bg-[#5E6AD2]/25'
                                : 'bg-[#5E6AD2]/10 border-[#5E6AD2]/30 text-[#5E6AD2] hover:bg-[#5E6AD2]/20'
                            }`}
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            <span>아카이브 설정 업데이트</span>
                          </button>
                        )}
                      </div>

                      {/* 인라인 아카이브 역반영 입력창 */}
                      {isResolveOpen && issue.entityId && (
                        <div
                          className={`mt-1 p-3 rounded-xl border flex flex-col gap-2 ${
                            isDark
                              ? 'bg-black/35 border-[#5E6AD2]/40'
                              : 'bg-white border-[#5E6AD2]/35'
                          }`}
                        >
                          <label className="text-[11px] font-bold text-[#5E6AD2]">
                            제 {chapterOrder}화 변천 연대기 및 최신 요약으로 반영할 문장:
                          </label>
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              value={resolveDraftText}
                              onChange={e => setResolveDraftText(e.target.value)}
                              onKeyDown={e => {
                                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                                if (e.key === 'Enter' && resolveDraftText.trim()) {
                                  e.preventDefault();
                                  onResolveViaArchiveUpdate(issue, resolveDraftText.trim());
                                  setResolvingIssueId(null);
                                }
                              }}
                              className={`flex-1 px-3 py-1.5 rounded-lg text-xs border outline-none ${
                                isDark
                                  ? 'bg-[#181920] border-white/[0.1] text-white focus:border-[#5E6AD2]'
                                  : 'bg-gray-50 border-black/[0.1] text-gray-900 focus:border-[#5E6AD2]'
                              }`}
                            />
                            <button
                              type="button"
                              disabled={!resolveDraftText.trim()}
                              onClick={() => {
                                if (!resolveDraftText.trim()) return;
                                onResolveViaArchiveUpdate(issue, resolveDraftText.trim());
                                setResolvingIssueId(null);
                              }}
                              className="px-3 py-1.5 rounded-lg text-xs font-bold bg-[#5E6AD2] hover:bg-[#4E5AC2] disabled:opacity-45 text-white flex items-center gap-1 shrink-0"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>반영 해결</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}

              {/* 무시된 예외 규칙 관리 접이식 서랍 */}
              {episodeRelevantIgnored.length > 0 && (
                <div className="pt-2 border-t border-white/[0.06]">
                  <button
                    type="button"
                    onClick={() => setShowIgnoredDrawer(prev => !prev)}
                    className={`text-xs font-semibold flex items-center gap-1.5 ${
                      isDark ? 'text-[#A1A1AA] hover:text-white' : 'text-[#55555A] hover:text-black'
                    }`}
                  >
                    <ChevronDown
                      className={`w-3.5 h-3.5 transition-transform ${
                        showIgnoredDrawer ? 'rotate-180' : ''
                      }`}
                    />
                    <span>무시 처리된 예외 규칙 관리 ({episodeRelevantIgnored.length}건)</span>
                  </button>

                  {showIgnoredDrawer && (
                    <div className="mt-2.5 flex flex-col gap-1.5">
                      {episodeRelevantIgnored.map(rule => (
                        <div
                          key={rule.id}
                          className={`px-3 py-2 rounded-lg border text-[11px] flex items-center justify-between gap-2 ${
                            isDark
                              ? 'bg-white/[0.02] border-white/[0.06] text-[#A1A1AA]'
                              : 'bg-gray-50 border-black/[0.06] text-[#55555A]'
                          }`}
                        >
                          <div className="min-w-0 truncate">
                            <span className="font-bold text-[#5E6AD2] mr-1.5">
                              [{rule.scope === 'entity_rule_permanent' ? '영구 예외' : `제 ${chapterOrder}화 예외`}]
                            </span>
                            <span>{IGNORE_REASON_LABELS[rule.reasonTag] || '예외 처리'}</span>
                            {rule.memo && <span className="ml-1.5 opacity-80">· {rule.memo}</span>}
                          </div>
                          <button
                            type="button"
                            onClick={() => onRemoveIgnoredRule(rule.id)}
                            className="px-2 py-0.5 rounded text-[10px] font-bold text-rose-400 hover:bg-rose-500/10 flex items-center gap-1 shrink-0"
                          >
                            <RotateCcw className="w-2.5 h-2.5" />
                            <span>해제</span>
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* 하단 푸터 */}
        <div className="px-6 py-4 border-t border-inherit flex items-center justify-between gap-3 shrink-0 flex-wrap">
          <button
            type="button"
            disabled={isLoadingTier2 || cooldownSeconds > 0}
            onClick={() => onRunTier2Check(hasRunTier2)}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold border flex items-center gap-1.5 transition-all disabled:opacity-45 disabled:cursor-not-allowed ${
              isDark
                ? 'border-white/[0.1] bg-white/[0.03] text-[#A1A1AA] hover:bg-white/[0.08] hover:text-white'
                : 'border-black/[0.1] bg-black/[0.02] text-[#55555A] hover:bg-black/[0.06] hover:text-black'
            }`}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingTier2 ? 'animate-spin' : ''}`} />
            <span>
              {cooldownSeconds > 0
                ? `재검증 대기 (${cooldownSeconds}초)`
                : hasRunTier2
                ? '캐시 무시 AI 정밀 재검증'
                : 'AI 서사 정밀 검증 실행'}
            </span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-xs font-bold bg-[#5E6AD2] hover:bg-[#4E5AC2] text-white transition-colors"
          >
            확인 완료
          </button>
        </div>
      </div>
    </div>
  );
}
