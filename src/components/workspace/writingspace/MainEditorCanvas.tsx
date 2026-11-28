import { useState, useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { Calendar, Edit3, Check, AlertTriangle, ShieldAlert } from 'lucide-react';
import type { Episode } from '../types';

interface MainEditorCanvasProps {
  isDark: boolean;
  activeEpisode: Episode;
  editorFontFamily: string;
  lineHeight: string;
  typewriterMode: boolean;
  editorWidth: 'narrow' | 'normal' | 'wide';
  editorRef: RefObject<HTMLDivElement | null>;
  handleContentInput: () => void;
  saveSelection: () => void;
  handleTitleChange: (title: string) => void;
  editorTheme: string;
  effectiveStoryYear?: number | null;
  isInheritedStoryYear?: boolean;
  calendarEraName?: string;
  onUpdateCalendarEraName?: (eraName: string) => void;
  onUpdateEpisodeChronology?: (storyYear: number | null, storyTimeLabel: string) => void;
  consistencyWarningCount?: number;
  hasCriticalConsistencyWarning?: boolean;
  onOpenConsistencyReport?: () => void;
}

export default function MainEditorCanvas(props: MainEditorCanvasProps) {
  const {
    activeEpisode,
    editorFontFamily,
    lineHeight,
    typewriterMode,
    editorWidth,
    editorRef,
    handleContentInput,
    saveSelection,
    handleTitleChange,
    editorTheme,
    effectiveStoryYear,
    isInheritedStoryYear,
    calendarEraName,
    onUpdateCalendarEraName,
    onUpdateEpisodeChronology,
    consistencyWarningCount = 0,
    hasCriticalConsistencyWarning = false,
    onOpenConsistencyReport,
  } = props;

  const [isEditingEraName, setIsEditingEraName] = useState(false);
  const [eraNameDraft, setEraNameDraft] = useState(calendarEraName || '');
  const eraInputRef = useRef<HTMLInputElement | null>(null);
  const skipNextBlurCommitRef = useRef<boolean>(false);

  useEffect(() => {
    if (!isEditingEraName) {
      setEraNameDraft(calendarEraName || '');
    }
  }, [calendarEraName, isEditingEraName]);

  useEffect(() => {
    if (isEditingEraName && eraInputRef.current) {
      skipNextBlurCommitRef.current = false;
      eraInputRef.current.focus();
      eraInputRef.current.select();
    }
  }, [isEditingEraName]);

  const commitEraNameEdit = () => {
    if (skipNextBlurCommitRef.current) {
      skipNextBlurCommitRef.current = false;
      return;
    }
    skipNextBlurCommitRef.current = true;
    setIsEditingEraName(false);
    const trimmed = eraNameDraft.trim();
    if (onUpdateCalendarEraName && trimmed !== (calendarEraName || '').trim()) {
      onUpdateCalendarEraName(trimmed);
    }
  };

  return (
    <div
      onClick={(e) => {
        if (
          e.target instanceof HTMLInputElement ||
          (e.target instanceof Element && e.target.closest('[data-chronology-bar="true"]'))
        ) {
          return;
        }
        editorRef.current?.focus();
      }}
      className="flex-1 overflow-y-auto px-6 py-10 flex justify-center cursor-text editor-scroll-container relative"
    >
      <div
        className={`w-full flex flex-col ${
          editorWidth === 'narrow' ? 'max-w-xl' : editorWidth === 'wide' ? 'max-w-5xl' : 'max-w-3xl'
        }`}
        style={{
          fontFamily: editorFontFamily,
          fontSize: '16px',
          lineHeight: lineHeight,
          paddingTop: '1rem',
          paddingBottom: typewriterMode ? 'calc(50vh - 3rem)' : '3rem',
          transition: 'padding-bottom 0.2s ease-out'
        }}
      >
        <div className="px-4 pb-4">
          <input
            type="text"
            value={activeEpisode.title}
            onChange={e => handleTitleChange(e.target.value)}
            placeholder="제목 없음"
            style={{ fontSize: '28px' }}
            className={`w-full font-heading font-bold bg-transparent outline-none border-b border-transparent focus:border-[#5E6AD2]/50 pb-2 transition-all ${
              editorTheme === 'light' ? 'text-black placeholder-gray-300' : editorTheme === 'sepia' ? 'text-[#5B4636] placeholder-[#B5A58A]' : 'text-white placeholder-gray-700'
            }`}
          />

          {/* 회차별 작중 연도 · 시점 미니 입력 바 */}
          {onUpdateEpisodeChronology && (
            <div
              data-chronology-bar="true"
              style={{ fontFamily: 'var(--font-body)' }}
              className={`mt-2 flex items-center gap-2 flex-wrap text-[11px] ${
                editorTheme === 'light'
                  ? 'text-gray-500'
                  : editorTheme === 'sepia'
                  ? 'text-[#7C6652]'
                  : 'text-gray-400'
              }`}
            >
              {isEditingEraName && onUpdateCalendarEraName ? (
                <span className="inline-flex items-center gap-1">
                  <Calendar className="w-3 h-3 text-[#5E6AD2] shrink-0" />
                  <input
                    ref={eraInputRef}
                    type="text"
                    value={eraNameDraft}
                    onChange={e => setEraNameDraft(e.target.value)}
                    onKeyDown={e => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        commitEraNameEdit();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        skipNextBlurCommitRef.current = true;
                        setEraNameDraft(calendarEraName || '');
                        setIsEditingEraName(false);
                      }
                    }}
                    onBlur={commitEraNameEdit}
                    placeholder="연호명 (예: 성광력, 제국력)"
                    className={`w-36 px-2 py-0.5 rounded-md border text-[11px] font-semibold outline-none transition-colors ${
                      editorTheme === 'light'
                        ? 'bg-white border-[#5E6AD2] text-gray-900'
                        : editorTheme === 'sepia'
                        ? 'bg-[#FAF0DD] border-[#5E6AD2] text-[#5B4636]'
                        : 'bg-[#181920] border-[#5E6AD2] text-white'
                    }`}
                  />
                  <button
                    type="button"
                    onMouseDown={e => e.preventDefault()}
                    onClick={e => {
                      e.stopPropagation();
                      commitEraNameEdit();
                    }}
                    title="연도 이름 저장"
                    className="p-0.5 rounded bg-[#5E6AD2] text-white hover:bg-[#4E5AC2] transition-colors"
                  >
                    <Check className="w-3 h-3" />
                  </button>
                </span>
              ) : onUpdateCalendarEraName ? (
                <button
                  type="button"
                  onClick={e => {
                    e.stopPropagation();
                    setEraNameDraft(calendarEraName || '');
                    setIsEditingEraName(true);
                  }}
                  title="클릭하여 연도 이름(기원 연호) 직접 수정"
                  className={`group inline-flex items-center gap-1 px-1.5 py-0.5 -ml-1.5 rounded-md font-semibold transition-colors cursor-pointer ${
                    editorTheme === 'light'
                      ? 'hover:bg-black/[0.05] hover:text-gray-900'
                      : editorTheme === 'sepia'
                      ? 'hover:bg-[#EBDCB9]/80 hover:text-[#5B4636]'
                      : 'hover:bg-white/[0.06] hover:text-white'
                  }`}
                >
                  <Calendar className="w-3 h-3 text-[#5E6AD2] shrink-0" />
                  <span className="underline decoration-dotted underline-offset-2 decoration-[#5E6AD2]/60">
                    {calendarEraName ? `${calendarEraName} 연도:` : '작중 연도(이름 지정):'}
                  </span>
                  <Edit3 className="w-2.5 h-2.5 opacity-50 group-hover:opacity-100 text-[#5E6AD2] transition-opacity" />
                </button>
              ) : (
                <span className="inline-flex items-center gap-1 font-semibold opacity-80">
                  <Calendar className="w-3 h-3 text-[#5E6AD2]" />
                  <span>{calendarEraName ? `${calendarEraName} 연도:` : '작중 연도:'}</span>
                </span>
              )}
              <input
                type="number"
                value={activeEpisode.storyYear != null ? String(activeEpisode.storyYear) : ''}
                onChange={e => {
                  const val = e.target.value.trim();
                  const parsed = val !== '' && !Number.isNaN(Number(val)) ? Number(val) : null;
                  onUpdateEpisodeChronology(parsed, activeEpisode.storyTimeLabel || '');
                }}
                placeholder={
                  isInheritedStoryYear && effectiveStoryYear != null
                    ? `${effectiveStoryYear} (자동)`
                    : '연도 입력'
                }
                title="비워두면 직전 회차 또는 작품 기준 연도를 자동 상속합니다"
                className={`w-24 px-2 py-0.5 rounded-md border text-[11px] font-medium outline-none transition-colors ${
                  editorTheme === 'light'
                    ? 'bg-black/[0.03] border-black/[0.08] text-gray-800 focus:border-[#5E6AD2]'
                    : editorTheme === 'sepia'
                    ? 'bg-[#EBDCB9]/60 border-[#D3C2A0] text-[#5B4636] focus:border-[#5E6AD2]'
                    : 'bg-white/[0.03] border-white/[0.08] text-gray-200 focus:border-[#5E6AD2]'
                }`}
              />
              <input
                type="text"
                value={activeEpisode.storyTimeLabel || ''}
                onChange={e => {
                  onUpdateEpisodeChronology(
                    activeEpisode.storyYear !== undefined ? activeEpisode.storyYear : null,
                    e.target.value
                  );
                }}
                placeholder="보조 시점 메모 (예: 봄, 3년 후)"
                className={`w-44 px-2 py-0.5 rounded-md border text-[11px] font-medium outline-none transition-colors ${
                  editorTheme === 'light'
                    ? 'bg-black/[0.03] border-black/[0.08] text-gray-800 focus:border-[#5E6AD2]'
                    : editorTheme === 'sepia'
                    ? 'bg-[#EBDCB9]/60 border-[#D3C2A0] text-[#5B4636] focus:border-[#5E6AD2]'
                    : 'bg-white/[0.03] border-white/[0.08] text-gray-200 focus:border-[#5E6AD2]'
                }`}
              />

              {consistencyWarningCount > 0 && onOpenConsistencyReport && (
                <button
                  type="button"
                  onClick={e => {
                    e.stopPropagation();
                    onOpenConsistencyReport();
                  }}
                  title="감지된 설정 오류·모순 검증 리포트 열기"
                  className={`ml-auto inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border transition-colors cursor-pointer ${
                    hasCriticalConsistencyWarning
                      ? editorTheme === 'light'
                        ? 'bg-rose-50 border-rose-300 text-rose-700 hover:bg-rose-100'
                        : 'bg-rose-500/15 border-rose-500/35 text-rose-300 hover:bg-rose-500/25'
                      : editorTheme === 'light'
                      ? 'bg-amber-50 border-amber-300 text-amber-700 hover:bg-amber-100'
                      : 'bg-amber-500/15 border-amber-500/35 text-amber-300 hover:bg-amber-500/25'
                  }`}
                >
                  {hasCriticalConsistencyWarning ? (
                    <ShieldAlert className="w-3 h-3 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-3 h-3 shrink-0" />
                  )}
                  <span>설정 주의 {consistencyWarningCount}건</span>
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex-1 px-4 pb-12 h-auto">
          <style>{`
            .novela-editor-content p, .novela-editor-content div {
              margin-bottom: 0;
            }
            .novela-editor-content p:last-child, .novela-editor-content div:last-child {
              margin-bottom: 0;
            }
            .novela-editor-content blockquote[style*="margin"] {
              border-left: none !important;
              background-color: transparent !important;
              padding: 0 !important;
              font-style: normal !important;
              border-radius: 0 !important;
              opacity: 1 !important;
            }
            .novela-editor-content blockquote:not([style*="margin"]) {
              border-left: 4px solid #5E6AD2;
              background-color: rgba(94, 106, 210, 0.06);
              padding: 10px 16px;
              margin: 18px 0;
              font-style: italic;
              border-radius: 0 8px 8px 0;
              opacity: 0.85;
            }
            .novela-editor-content table {
              border-collapse: collapse;
              margin: 16px 0;
              font-size: 0.9em;
            }
            .novela-editor-content th {
              background-color: rgba(94, 106, 210, 0.1);
              font-weight: bold;
              border: 1px solid rgba(128, 128, 128, 0.2);
              padding: 8px 12px;
            }
            .novela-editor-content td {
              border: 1px solid rgba(128, 128, 128, 0.2);
              padding: 8px 12px;
            }
            .novela-editor-content a {
              color: #5E6AD2;
              text-decoration: underline;
              font-weight: 600;
            }
            ::highlight(novelflow-char-entity) {
              text-decoration-line: underline;
              text-decoration-style: dotted;
              text-decoration-color: rgba(94, 106, 210, 0.65);
              text-underline-offset: 3px;
            }
            ::highlight(novelflow-consistency-warn) {
              text-decoration-line: underline;
              text-decoration-style: wavy;
              text-decoration-color: rgba(245, 158, 11, 0.9);
              background-color: rgba(245, 158, 11, 0.14);
            }
          `}</style>
          <div
            ref={editorRef}
            contentEditable
            spellCheck={true}
            data-placeholder="내용을 입력하세요..."
            onInput={handleContentInput}
            onBlur={saveSelection}
            onMouseUp={saveSelection}
            onKeyUp={saveSelection}
            className="w-full h-auto outline-none font-serif min-h-[400px] novela-editor-content"
          />
        </div>
      </div>

    </div>
  );
}
