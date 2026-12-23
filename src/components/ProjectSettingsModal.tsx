import { useState, useEffect, type FormEvent } from 'react';
import { Settings, X } from 'lucide-react';
import type { Project } from './workspace/types';

interface ProjectSettingsModalProps {
  themeMode: 'dark' | 'light';
  project: Project;
  episodeCount: number;
  onClose: () => void;
  onSubmit: (newName: string, newDescription: string) => Promise<void>;
}

function formatDate(iso: string) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

export default function ProjectSettingsModal({
  themeMode,
  project,
  episodeCount,
  onClose,
  onSubmit,
}: ProjectSettingsModalProps) {
  const isDark = themeMode === 'dark';
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description || '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setName(project.name);
    setDescription(project.description || '');
  }, [project]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        onClose();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('작품 이름을 입력해 주세요.');
      return;
    }
    setError('');
    setLoading(true);
    try {
      await onSubmit(trimmedName, description.trim());
      onClose();
    } catch {
      // 상위에서 showAlert 안내; 입력 보존을 위해 모달 유지
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* 배경 오버레이 */}
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm pointer-events-none" />

      {/* 모달 카드 */}
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-settings-modal-title"
        className={`relative w-full max-w-md rounded-2xl border shadow-2xl overflow-hidden ${
          isDark ? 'bg-[#0D0E11] border-white/[0.08] text-[#EDEDEF]' : 'bg-white border-black/[0.08] text-[#121316]'
        }`}
      >
        {/* 헤더 */}
        <div
          className={`flex items-center justify-between px-6 py-4 border-b ${
            isDark ? 'border-white/[0.06]' : 'border-black/[0.06]'
          }`}
        >
          <h2 id="project-settings-modal-title" className="font-heading font-bold text-base flex items-center gap-2">
            <Settings className="w-4 h-4 text-[#5E6AD2]" />
            <span>작품 설정</span>
          </h2>
          <button
            type="button"
            aria-label="닫기"
            onClick={onClose}
            className={`p-1.5 rounded-lg transition-colors ${
              isDark
                ? 'text-[#3A3D50] hover:bg-white/[0.06] hover:text-[#A1A1AA]'
                : 'text-[#C5C5CC] hover:bg-black/[0.05] hover:text-[#55555A]'
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 폼 */}
        <form onSubmit={handleSubmit} className="px-6 py-5 flex flex-col gap-4">
          {/* 1. 작품 이름 / 설명 수정 */}
          <div className="flex flex-col gap-1.5">
            <label className={`text-xs font-semibold ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
              작품 이름 <span className="text-red-400">*</span>
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="작품 이름을 입력하세요"
              autoFocus
              maxLength={50}
              className={`w-full px-3.5 py-2.5 rounded-xl text-sm outline-none transition-all duration-200 border ${
                isDark
                  ? 'bg-[#121316] border-white/[0.08] text-[#EDEDEF] placeholder-[#3A3D50] focus:border-[#5E6AD2]'
                  : 'bg-[#F8F8FA] border-black/[0.08] text-[#121316] placeholder-[#C5C5CC] focus:border-[#5E6AD2]'
              }`}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label className={`text-xs font-semibold ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
              작품 설명 <span className={`font-normal ${isDark ? 'text-[#3A3D50]' : 'text-[#C5C5CC]'}`}>(선택)</span>
            </label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="작품에 대한 설명을 입력하세요"
              rows={3}
              maxLength={200}
              className={`w-full px-3.5 py-2.5 rounded-xl text-sm outline-none transition-all duration-200 border resize-none ${
                isDark
                  ? 'bg-[#121316] border-white/[0.08] text-[#EDEDEF] placeholder-[#3A3D50] focus:border-[#5E6AD2]'
                  : 'bg-[#F8F8FA] border-black/[0.08] text-[#121316] placeholder-[#C5C5CC] focus:border-[#5E6AD2]'
              }`}
            />
          </div>

          {/* 2 & 3. 집필 회차, 생성 일자, 마지막 수정 */}
          <div
            className={`p-4 rounded-xl border flex flex-col gap-2.5 text-xs ${
              isDark ? 'bg-white/[0.02] border-white/[0.06]' : 'bg-black/[0.02] border-black/[0.06]'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className={isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}>집필 회차</span>
              <span className="font-semibold">{episodeCount.toLocaleString()}화</span>
            </div>
            <div className="flex items-center justify-between">
              <span className={isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}>생성 일자</span>
              <span className="font-semibold">{formatDate(project.created_at)}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className={isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}>마지막 수정</span>
              <span className="font-semibold">{formatDate(project.updated_at)}</span>
            </div>
          </div>

          {error && (
            <p className="text-xs text-red-400 bg-red-400/10 border border-red-400/20 px-3 py-2 rounded-lg">
              {error}
            </p>
          )}

          {/* 하단 버튼 */}
          <div className="flex gap-2.5 pt-1">
            <button
              type="button"
              onClick={onClose}
              className={`flex-1 py-2.5 rounded-xl text-xs font-semibold border transition-all duration-150 ${
                isDark
                  ? 'border-white/[0.08] text-[#A1A1AA] hover:text-[#EDEDEF] hover:border-white/20'
                  : 'border-black/[0.08] text-[#55555A] hover:text-[#121316] hover:border-black/20'
              }`}
            >
              취소
            </button>
            <button
              type="submit"
              disabled={loading}
              className="flex-1 py-2.5 rounded-xl bg-[#5E6AD2] text-white text-xs font-semibold hover:bg-[#7480E2] active:scale-[0.98] transition-all duration-150 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center"
            >
              {loading ? (
                <div className="w-4 h-4 rounded-full border-2 border-white/40 border-t-white animate-spin" />
              ) : (
                '저장하기'
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
