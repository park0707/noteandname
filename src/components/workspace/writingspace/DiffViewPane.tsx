import { useEffect, useMemo, useRef, useState } from 'react';
import type { Episode, Snapshot } from '../types';
import { diffWords } from '../utils';
import { sanitizeEditorHtml } from '../../../lib/htmlSanitizer';

interface DiffViewPaneProps {
  isDark: boolean;
  diffTargetSnapshot: Snapshot;
  activeEpisode: Episode;
  setIsDiffMode: (v: boolean) => void;
  setDiffTargetSnapshot: (snap: Snapshot | null) => void;
  handleRestoreSnapshot: (content: string, sourceEpisodeId?: string) => void;
  themeStyles: any;
}

export default function DiffViewPane(props: DiffViewPaneProps) {
  const {
    isDark,
    diffTargetSnapshot,
    activeEpisode,
    setIsDiffMode,
    setDiffTargetSnapshot,
    handleRestoreSnapshot,
    themeStyles,
  } = props;

  const paneRef = useRef<HTMLDivElement | null>(null);
  const [isStacked, setIsStacked] = useState(false);

  const diffChanges = useMemo(
    () => diffWords(diffTargetSnapshot.content, activeEpisode.content || ''),
    [diffTargetSnapshot.content, activeEpisode.content]
  );

  const sanitizedSnapshotHtml = useMemo(
    () => sanitizeEditorHtml(diffTargetSnapshot.content || ''),
    [diffTargetSnapshot.content]
  );

  useEffect(() => {
    const el = paneRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const updateLayout = () => {
      const w = el.getBoundingClientRect().width;
      setIsStacked(w > 0 && w < 680);
    };
    updateLayout();
    const ro = new ResizeObserver(updateLayout);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={paneRef} className="flex-1 flex flex-col overflow-hidden min-w-0">
      {/* 비교 상단 바 */}
      <div className={`px-3 sm:px-6 py-2.5 border-b flex items-center justify-between gap-2 flex-wrap shrink-0 ${isDark ? 'bg-[#1E1F22] border-white/[0.08]' : 'bg-white border-black/[0.08]'}`}>
        <div className="flex items-center gap-2 min-w-0">
          <span className={`text-xs font-bold whitespace-nowrap shrink-0 ${isDark ? 'text-gray-300' : 'text-gray-700'}`}>버전 비교 모드</span>
          <span className="text-[10px] bg-[#5E6AD2]/20 text-[#7480E2] px-1.5 py-0.5 rounded font-semibold truncate max-w-[180px]">
            {diffTargetSnapshot.name}
          </span>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap shrink-0">
          <button
            onClick={() => {
              handleRestoreSnapshot(diffTargetSnapshot.content, diffTargetSnapshot.episodeId);
              setIsDiffMode(false);
              setDiffTargetSnapshot(null);
            }}
            className="px-3 py-1.5 bg-[#5E6AD2] hover:bg-[#7480E2] text-white text-xs font-bold rounded-xl whitespace-nowrap shrink-0 transition-all"
          >
            이 스냅샷으로 복원 승인
          </button>
          <button
            onClick={() => {
              setIsDiffMode(false);
              setDiffTargetSnapshot(null);
            }}
            className={`px-3 py-1.5 border text-xs font-bold rounded-xl whitespace-nowrap shrink-0 transition-all ${isDark ? 'border-white/[0.08] hover:bg-white/[0.04] text-gray-300' : 'border-black/[0.08] hover:bg-black/[0.04] text-gray-700'}`}
          >
            비교 종료 (에디터 복귀)
          </button>
        </div>
      </div>

      {/* 비교 바디 (넓은 폭: 좌우 스플릿 / 좁은 폭: 상하 스택) */}
      {isStacked ? (
        <div className={`flex-1 overflow-y-auto p-3 sm:p-5 flex flex-col gap-4 ${isDark ? 'bg-[#0F1012]' : 'bg-[#F9FAFB]'}`}>
          <div className={`w-full flex flex-col rounded-2xl border shadow-lg p-4 sm:p-6 font-serif leading-relaxed text-sm ${themeStyles.paper}`}>
            <h4 className="text-xs font-bold text-gray-400 mb-3 border-b border-gray-500/10 pb-2">현재 원고 상태 (변경점 표시)</h4>
            <div className="whitespace-pre-wrap break-words select-text">
              {diffChanges.map((change, idx) => {
                if (change.type === 'added') {
                  return (
                    <span key={idx} className="bg-green-500/20 text-green-500 font-semibold px-0.5 rounded">
                      {change.value}
                    </span>
                  );
                } else if (change.type === 'removed') {
                  return (
                    <span key={idx} className="bg-red-500/20 text-red-500 line-through px-0.5 rounded">
                      {change.value}
                    </span>
                  );
                } else {
                  return <span key={idx}>{change.value}</span>;
                }
              })}
            </div>
          </div>

          <div className={`w-full flex flex-col rounded-2xl border shadow-lg p-4 sm:p-6 font-serif leading-relaxed text-sm ${themeStyles.paper}`}>
            <h4 className="text-xs font-bold text-gray-400 mb-3 border-b border-gray-500/10 pb-2">선택한 스냅샷 원고 상태</h4>
            <div
              className="whitespace-pre-wrap break-words select-text opacity-85"
              dangerouslySetInnerHTML={{ __html: sanitizedSnapshotHtml }}
            />
          </div>
        </div>
      ) : (
        <div className="flex-1 flex overflow-hidden min-w-0">
          {/* 좌측: 현재 상태 (Diff 하이라이팅) */}
          <div className={`flex-1 min-w-0 border-r overflow-y-auto px-4 lg:px-8 py-6 lg:py-8 flex justify-center ${isDark ? 'bg-[#0F1012] border-white/[0.04]' : 'bg-[#F9FAFB] border-black/[0.04]'}`}>
            <div className={`w-full max-w-2xl flex flex-col rounded-2xl border shadow-lg p-5 lg:p-8 font-serif leading-relaxed text-sm overflow-y-auto ${themeStyles.paper}`}>
              <h4 className="text-xs font-bold text-gray-400 mb-4 border-b border-gray-500/10 pb-2">현재 원고 상태 (변경점 표시)</h4>
              <div className="whitespace-pre-wrap break-words select-text">
                {diffChanges.map((change, idx) => {
                  if (change.type === 'added') {
                    return (
                      <span key={idx} className="bg-green-500/20 text-green-500 font-semibold px-0.5 rounded">
                        {change.value}
                      </span>
                    );
                  } else if (change.type === 'removed') {
                    return (
                      <span key={idx} className="bg-red-500/20 text-red-500 line-through px-0.5 rounded">
                        {change.value}
                      </span>
                    );
                  } else {
                    return <span key={idx}>{change.value}</span>;
                  }
                })}
              </div>
            </div>
          </div>

          {/* 우측: 스냅샷 상태 (읽기 전용) */}
          <div className={`flex-1 min-w-0 overflow-y-auto px-4 lg:px-8 py-6 lg:py-8 flex justify-center ${isDark ? 'bg-[#0F1012]' : 'bg-[#F9FAFB]'}`}>
            <div className={`w-full max-w-2xl flex flex-col rounded-2xl border shadow-lg p-5 lg:p-8 font-serif leading-relaxed text-sm overflow-y-auto ${themeStyles.paper}`}>
              <h4 className="text-xs font-bold text-gray-400 mb-4 border-b border-gray-500/10 pb-2">선택한 스냅샷 원고 상태</h4>
              <div
                className="whitespace-pre-wrap break-words select-text opacity-85"
                dangerouslySetInnerHTML={{ __html: sanitizedSnapshotHtml }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
