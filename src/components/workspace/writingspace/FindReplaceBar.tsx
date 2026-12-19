import { useEffect } from 'react';
import { Search, ChevronUp, ChevronDown, X, FileText, Files } from 'lucide-react';

export type SearchScope = 'current' | 'all';

interface FindReplaceBarProps {
  isDark: boolean;
  themeStyles: any;
  findQuery: string;
  setFindQuery: (v: string) => void;
  replaceQuery: string;
  setReplaceQuery: (v: string) => void;
  activeSearchIndex: number;
  totalSearchMatches: number;
  isReplaceMode: boolean;
  setIsReplaceMode: (v: boolean) => void;
  handleFindNext: (reverse?: boolean) => void;
  handleReplaceOne: () => void;
  handleReplaceAll: () => void;
  setShowFindReplace: (show: boolean) => void;
  searchScope?: SearchScope;
  setSearchScope?: (scope: SearchScope) => void;
  matchedDocCount?: number;
  isFocusedPanel?: boolean;
}

export default function FindReplaceBar(props: FindReplaceBarProps) {
  const {
    isDark,
    themeStyles,
    findQuery,
    setFindQuery,
    replaceQuery,
    setReplaceQuery,
    activeSearchIndex,
    totalSearchMatches,
    isReplaceMode,
    setIsReplaceMode,
    handleFindNext,
    handleReplaceOne,
    handleReplaceAll,
    setShowFindReplace,
    searchScope = 'current',
    setSearchScope,
    matchedDocCount = 0,
    isFocusedPanel = true,
  } = props;

  const closeFindReplaceBar = () => {
    setShowFindReplace(false);
    setFindQuery('');
    setReplaceQuery('');
  };

  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (!isFocusedPanel) return;
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      e.preventDefault();
      setShowFindReplace(false);
      setFindQuery('');
      setReplaceQuery('');
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isFocusedPanel, setShowFindReplace, setFindQuery, setReplaceQuery]);

  const counterText =
    totalSearchMatches > 0
      ? searchScope === 'all'
        ? `${activeSearchIndex} / ${totalSearchMatches} · ${matchedDocCount}개 문서`
        : `${activeSearchIndex} / ${totalSearchMatches}`
      : '0 / 0';

  return (
    <div className={`px-3 sm:px-5 py-2 border-b flex items-start justify-between gap-2 shrink-0 select-none min-w-0 overflow-x-hidden ${themeStyles.toolbar}`}>
      <div className="flex items-center gap-2 flex-wrap min-w-0 flex-1">
        {/* 범위 선택 (현재 문서 | 전체 문서) */}
        {setSearchScope && (
          <div
            className={`inline-flex items-center rounded-lg p-0.5 border text-[11px] font-semibold shrink-0 ${
              isDark ? 'bg-white/[0.03] border-white/[0.08]' : 'bg-black/[0.03] border-black/[0.08]'
            }`}
          >
            <button
              type="button"
              onClick={() => setSearchScope('current')}
              className={`flex items-center gap-1 px-2 py-1 rounded-md whitespace-nowrap shrink-0 transition-all ${
                searchScope === 'current'
                  ? 'bg-[#5E6AD2] text-white shadow-sm'
                  : isDark
                  ? 'text-gray-400 hover:text-gray-200'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <FileText className="w-3 h-3 shrink-0" />
              <span>현재 문서</span>
            </button>
            <button
              type="button"
              onClick={() => setSearchScope('all')}
              className={`flex items-center gap-1 px-2 py-1 rounded-md whitespace-nowrap shrink-0 transition-all ${
                searchScope === 'all'
                  ? 'bg-[#5E6AD2] text-white shadow-sm'
                  : isDark
                  ? 'text-gray-400 hover:text-gray-200'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <Files className="w-3 h-3 shrink-0" />
              <span>전체 문서</span>
            </button>
          </div>
        )}

        {/* 찾기 영역 */}
        <div className="flex items-center gap-1.5 flex-wrap min-w-0 max-w-full">
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <Search className="w-3.5 h-3.5 text-gray-400 shrink-0" />
            <input
              type="text"
              placeholder={searchScope === 'all' ? '전체 문서에서 단어 찾기...' : '단어 찾기...'}
              value={findQuery}
              onChange={e => setFindQuery(e.target.value)}
              className={`px-2.5 py-1 rounded text-xs border outline-none w-28 sm:w-44 min-w-[84px] max-w-full flex-1 ${themeStyles.input}`}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleFindNext(e.shiftKey);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  closeFindReplaceBar();
                }
              }}
              autoFocus
            />
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <span className="text-[10px] text-gray-500 font-bold px-1 min-w-[44px] text-center whitespace-nowrap shrink-0">
              {counterText}
            </span>
            <button
              onClick={() => handleFindNext(true)}
              disabled={!findQuery}
              title="이전 찾기 (Shift+Enter)"
              className={`p-1 rounded shrink-0 transition-colors ${isDark ? 'hover:bg-white/[0.04] text-gray-400 disabled:opacity-30' : 'hover:bg-black/[0.04] text-gray-600 disabled:opacity-30'}`}
            >
              <ChevronUp className="w-4 h-4" />
            </button>
            <button
              onClick={() => handleFindNext(false)}
              disabled={!findQuery}
              title="다음 찾기 (Enter)"
              className={`p-1 rounded shrink-0 transition-colors ${isDark ? 'hover:bg-white/[0.04] text-gray-400 disabled:opacity-30' : 'hover:bg-black/[0.04] text-gray-600 disabled:opacity-30'}`}
            >
              <ChevronDown className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 바꾸기 전환 토글 단추 */}
        <button
          onClick={() => setIsReplaceMode(!isReplaceMode)}
          className={`px-2 py-1 rounded text-[10px] border font-bold whitespace-nowrap shrink-0 transition-all ${
            isReplaceMode
              ? 'bg-[#5E6AD2] text-white border-[#5E6AD2]'
              : isDark ? 'border-white/[0.08] text-gray-400 hover:bg-white/[0.04]' : 'border-black/[0.08] text-gray-600 hover:bg-black/[0.04]'
          }`}
        >
          {isReplaceMode ? '바꾸기 숨기기' : '바꾸기 확장'}
        </button>

        {/* 바꾸기 영역 */}
        {isReplaceMode && (
          <div className="flex items-center gap-1.5 flex-wrap min-w-0 max-w-full">
            <div className={`hidden sm:block w-[1px] h-3 shrink-0 ${isDark ? 'bg-white/[0.08]' : 'bg-black/[0.08]'}`} />
            <span className="text-xs text-gray-500 whitespace-nowrap shrink-0">바꿀 내용:</span>
            <input
              type="text"
              placeholder="바꿀 단어..."
              value={replaceQuery}
              onChange={e => setReplaceQuery(e.target.value)}
              className={`px-2.5 py-1 rounded text-xs border outline-none w-24 sm:w-40 min-w-[80px] max-w-full flex-1 ${themeStyles.input}`}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleReplaceOne();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  closeFindReplaceBar();
                }
              }}
            />
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                onClick={handleReplaceOne}
                disabled={!findQuery}
                className="px-2.5 py-1 bg-[#5E6AD2] hover:bg-[#7480E2] text-white text-[10px] font-bold rounded-lg whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                바꾸기
              </button>
              <button
                onClick={handleReplaceAll}
                disabled={!findQuery}
                className="px-2.5 py-1 border border-[#5E6AD2]/30 text-[#7480E2] hover:bg-[#5E6AD2]/10 text-[10px] font-bold rounded-lg whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                모두 바꾸기
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 닫기 버튼 */}
      <button
        onClick={closeFindReplaceBar}
        className={`p-1 rounded shrink-0 transition-colors ${isDark ? 'hover:bg-white/[0.04] text-gray-400' : 'hover:bg-black/[0.04] text-gray-600'}`}
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}
