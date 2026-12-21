import { useState, useEffect, useRef } from 'react';
import type { RefObject, ClipboardEvent } from 'react';
import { EditorContent } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { Calendar, Edit3, Check } from 'lucide-react';
import type { Episode } from '../types';
import { sanitizeEditorHtml } from '../../../lib/htmlSanitizer';

interface MainEditorCanvasProps {
  isDark: boolean;
  activeEpisode: Episode;
  editorFontFamily: string;
  lineHeight: string;
  typewriterMode: boolean;
  editorWidth: 'narrow' | 'normal' | 'wide';
  editorRef: RefObject<HTMLDivElement | null>;
  editor?: Editor | null;
  handleContentInput: () => void;
  saveSelection: () => void;
  handleTitleChange: (title: string) => void;
  editorTheme?: 'dark' | 'light';
  effectiveStoryYear?: number | null;
  isInheritedStoryYear?: boolean;
  calendarEraName?: string;
  onUpdateCalendarEraName?: (eraName: string) => void;
  onUpdateEpisodeChronology?: (storyYear: number | null, storyTimeLabel: string) => void;
}

export default function MainEditorCanvas(props: MainEditorCanvasProps) {
  const {
    isDark,
    activeEpisode,
    editorFontFamily,
    lineHeight,
    typewriterMode,
    editorWidth,
    editorRef,
    editor,
    handleContentInput,
    saveSelection,
    handleTitleChange,
    editorTheme,
    effectiveStoryYear,
    isInheritedStoryYear,
    calendarEraName,
    onUpdateCalendarEraName,
    onUpdateEpisodeChronology,
  } = props;

  const isLightTheme = editorTheme ? editorTheme === 'light' : !isDark;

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

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    let rafId: number | null = null;

    const syncEditorDomRef = () => {
      if (editor.isDestroyed) return;
      try {
        const dom = editor.view.dom as HTMLDivElement | null;
        if (dom) {
          editorRef.current = dom;
        }
      } catch {
        // EditorContent 마운트 완료 직전 접근 방어 — 다음 프레임에서 재동기화
        rafId = window.requestAnimationFrame(() => {
          if (editor.isDestroyed) return;
          try {
            const dom = editor.view.dom as HTMLDivElement | null;
            if (dom) {
              editorRef.current = dom;
            }
          } catch {
            // 언마운트 완료 시 무시
          }
        });
      }
    };

    syncEditorDomRef();
    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      editorRef.current = null;
    };
  }, [editor, editorRef]);

  const handlePaste = (e: ClipboardEvent<HTMLDivElement>) => {
    const pastedHtml = e.clipboardData?.getData('text/html') || '';
    const pastedText = e.clipboardData?.getData('text/plain') || '';
    if (!pastedHtml && !pastedText) return;

    // 순수 악성 HTML이 빈 문자열로 살균되고 text/plain도 비어 있는 경우에도 브라우저 기본 붙여넣기(XSS 우회)를 원천 차단
    e.preventDefault();
    const cleanHtml = pastedHtml ? sanitizeEditorHtml(pastedHtml) : '';

    if (cleanHtml.trim().length > 0) {
      const inserted = document.execCommand('insertHTML', false, cleanHtml);
      if (!inserted) {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0);
          range.deleteContents();
          const frag = range.createContextualFragment(cleanHtml);
          range.insertNode(frag);
          range.collapse(false);
        }
        handleContentInput();
      }
      return;
    }

    if (pastedText) {
      const inserted = document.execCommand('insertText', false, pastedText);
      if (!inserted) {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0);
          range.deleteContents();
          range.insertNode(document.createTextNode(pastedText));
          range.collapse(false);
        }
        handleContentInput();
      }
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
        if (editor && !editor.isDestroyed) {
          if (e.target instanceof Element && e.target.closest('.ProseMirror')) {
            return;
          }
          const sel = window.getSelection();
          if (sel && !sel.isCollapsed) {
            return;
          }
          editor.commands.focus('end');
          return;
        }
        editorRef.current?.focus();
      }}
      className="flex-1 overflow-y-auto px-3 sm:px-6 py-4 sm:py-8 flex justify-center cursor-text editor-scroll-container relative min-w-0"
    >
      <div
        className={`w-full min-w-0 flex flex-col ${
          editorWidth === 'narrow' ? 'max-w-xl' : editorWidth === 'wide' ? 'max-w-5xl' : 'max-w-3xl'
        }`}
        style={{
          fontFamily: editorFontFamily,
          fontSize: '16px',
          lineHeight: lineHeight,
          paddingTop: '0.25rem',
          paddingBottom: typewriterMode ? 'calc(50vh - 3rem)' : '2.5rem',
          transition: 'padding-bottom 0.2s ease-out'
        }}
      >
        <div className="px-2 sm:px-4 pb-3 min-w-0">
          <input
            type="text"
            value={activeEpisode.title}
            onChange={e => handleTitleChange(e.target.value)}
            placeholder="제목 없음"
            className={`w-full min-w-0 text-xl sm:text-[28px] font-heading font-bold bg-transparent outline-none border-b border-transparent focus:border-[#5E6AD2]/50 pb-2 transition-all ${
              isLightTheme ? 'text-black placeholder-gray-300' : 'text-white placeholder-gray-700'
            }`}
          />

          {/* 회차별 작중 연도 · 시점 미니 입력 바 */}
          {onUpdateEpisodeChronology && (
            <div
              data-chronology-bar="true"
              style={{ fontFamily: 'var(--font-body)' }}
              className={`mt-2 flex items-center gap-2 flex-wrap min-w-0 text-[11px] ${
                isLightTheme ? 'text-gray-500' : 'text-gray-400'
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
                    className={`w-28 sm:w-36 max-w-full min-w-0 px-2 py-0.5 rounded-md border text-[11px] font-semibold outline-none transition-colors ${
                      isLightTheme
                        ? 'bg-white border-[#5E6AD2] text-gray-900'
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
                    isLightTheme
                      ? 'hover:bg-black/[0.05] hover:text-gray-900'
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
                className={`w-20 sm:w-24 max-w-full min-w-0 px-2 py-0.5 rounded-md border text-[11px] font-medium outline-none transition-colors ${
                  isLightTheme
                    ? 'bg-black/[0.03] border-black/[0.08] text-gray-800 focus:border-[#5E6AD2]'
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
                className={`w-36 sm:w-44 min-w-[96px] max-w-full px-2 py-0.5 rounded-md border text-[11px] font-medium outline-none transition-colors ${
                  isLightTheme
                    ? 'bg-black/[0.03] border-black/[0.08] text-gray-800 focus:border-[#5E6AD2]'
                    : 'bg-white/[0.03] border-white/[0.08] text-gray-200 focus:border-[#5E6AD2]'
                }`}
              />
            </div>
          )}
        </div>

        <div className="flex-1 px-2 sm:px-4 pb-10 h-auto min-w-0 novela-editor-paper">
          <style>{`
            .novela-editor-content {
              outline: none;
              white-space: pre-wrap;
              word-break: break-word;
            }
            .novela-editor-content p, .novela-editor-content div {
              margin-bottom: 0;
            }
            .novela-editor-content p:last-child, .novela-editor-content div:last-child {
              margin-bottom: 0;
            }
            .novela-editor-content p.novela-divider-text {
              margin: 24px auto;
              letter-spacing: 4px;
              font-weight: 700;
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
            .novela-editor-content a {
              color: #5E6AD2;
              text-decoration: underline;
              font-weight: 600;
            }
            .novela-editor-content ul {
              list-style-type: disc;
              padding-left: 1.5rem;
              margin: 0.5rem 0;
            }
            .novela-editor-content ol {
              list-style-type: decimal;
              padding-left: 1.5rem;
              margin: 0.5rem 0;
            }
            ::highlight(novelflow-char-entity) {
              text-decoration-line: underline;
              text-decoration-style: dotted;
              text-decoration-color: rgba(94, 106, 210, 0.65);
              text-underline-offset: 3px;
            }
            ::highlight(novelflow-search-match) {
              background-color: rgba(250, 204, 21, 0.28);
            }
            ::highlight(novelflow-search-active) {
              background-color: rgba(249, 115, 22, 0.55);
            }
          `}</style>
          {editor ? (
            <EditorContent editor={editor} className="w-full h-auto" />
          ) : (
            <div
              ref={editorRef}
              contentEditable
              spellCheck={true}
              data-placeholder="내용을 입력하세요..."
              onInput={handleContentInput}
              onPaste={handlePaste}
              onBlur={saveSelection}
              onMouseUp={saveSelection}
              onKeyUp={saveSelection}
              className="w-full h-auto outline-none font-serif min-h-[400px] novela-editor-content"
            />
          )}
        </div>
      </div>

    </div>
  );
}
