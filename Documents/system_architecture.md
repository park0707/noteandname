# 노벨플로우(Novelflow) 시스템 아키텍처 통합 명세서
(Global System Architecture, Directory Relations, File Dependency Specifications, and Database Schemas)

이 문서는 노벨플로우(Novelflow) 서비스의 전체 개발 환경 스택, 클라이언트 소스 파일 구조 및 컴포넌트 간 상호 의존 관계(어떤 파일을 사용하고 어디서 사용되는지), 그리고 PostgreSQL 기반 데이터베이스 스키마 설계 규격을 설명하는 시스템 마스터 엔지니어링 문서입니다.

---

## 1. 개발 기술 스택 (Technology Stack Spec)

### 1-0. 오픈 소스 라이브러리 활용 지침
*   **원칙**: 새로운 기능을 구현하거나 개편을 요구받을 경우 무조건 제로 베이스에서 처음부터 직접 만들기보다, 인터넷 조사와 분석을 통해 이미 구현된 오픈 소스 라이브러리가 있는지 확인하고 적극 활용한다.
*   **상업적 무료 이용 필수**: 라이브러리는 반드시 무료로 상업적 이용(Commercial Use)이 가능한 오픈 소스 라이선스(MIT, Apache 2.0 등)여야 한다.
*   **사전 고지 조항**: 만약 라이브러리 이용 조건에 저작권자 표기(Attribution)나 특수한 소스코드 공개 의무 등이 수반될 경우, 반드시 실제 적용 및 구현을 진행하기 전에 사용자에게 관련 조건을 상세히 설명하고 동의를 얻어야 한다.

### 1-1. 클라이언트 및 데스크톱 스택
*   **Tauri (Rust + React / TypeScript)**: 데스크톱 기반 Always-on-Top 미니 위젯 런타임을 구동하는 경량 바이너리 프레임워크.
*   **React & Tailwind CSS (v4)**: 고성능 SPA 클라이언트 렌더링 및 모던 글래스모피즘 UI 스타일링 정의.
*   **TipTap v3 (`3.35.3`, MIT) & ProseMirror**: 집필실 리치 텍스트 에디터 코어 엔진(`@tiptap/react`, `@tiptap/pm`, `@tiptap/starter-kit`, `@tiptap/extension-text-style`, `@tiptap/extension-text-align`). 패널별 독립 인스턴스(`shouldRerenderOnTransaction: false`), 한글(CJK) IME 조합 보호, ProseMirror `DecorationSet` 기반 검색·엔티티 하이라이트 및 단일 트랜잭션 Undo/Redo 지원. (`vite.config.ts`의 `vendor-tiptap` 전용 벤더 청크 그룹(`priority: 18`)으로 분리해 앱 배포 시 브라우저 캐시 적중률 극대화)
*   **Supabase Client SDK**: BaaS 데이터 레이어와 클라이언트 간의 직접 데이터 트랜잭션 수립.
*   **Leaflet.js & Leaflet-Geoman (react-leaflet)**: 가상 좌표계(`CRS.Simple`) 기반 대형 지도 캔버스 핸들링 및 다각형(영역), 선(경로), 꼭짓점 드로잉 지원.
*   **html2canvas / leaflet-image**: 브라우저 상의 지도를 고해상도 PNG 이미지 파일로 클라이언트 캡처 및 익스포트.
*   **Zustand**: 계층형 지도 노드 트리 정보 및 타임라인 동적 스냅샷 이동용 경량 전역 상태 관리 라이브러리.

### 1-2. 백엔드 및 BaaS (Supabase) 스택
*   **Supabase Database (PostgreSQL / pgvector)**: 원고 에피소드 저장, 캐릭터 설정 및 RAG용 임베딩 데이터(pgvector) 통합 관리.
*   **Supabase Realtime**: Tauri 데스크톱 위젯과 웹 브라우저 에디터 간의 작성 내용 실시간 데이터 양방향 싱크.
*   **Supabase Edge Functions (Deno / TypeScript)**: AI 비밀키(`GEMINI_API_KEY` 단일 키 정책) 서버 은닉, 허용 오리진 CORS 제한(고정 4개 + `ALLOWED_ORIGINS`), Postgres 영속 레이트 리밋(`public.ai_rate_limits` + `public.consume_ai_rate_limit` RPC — 사용자별 분당 15회 + 일일 통합 200회, 장애 시 메모리 폴백), 비신뢰 데이터 프롬프트 경계 태그(`<episode_title>`, `<archive_entities>`, `<manuscript_data>`, `<user_naming_input>`) 및 Google AI Studio 단일 공급자 2단계 모델 체인(`Gemini 3.5 Flash Lite(minimal, 일시 503 시 1회 지터 재시도) → 3.8 Flash(low)`) 실행(`ai-naming` **v11**, `ai-character-extract` **v11** — `verify_jwt: true` + `auth.getUser` 실사용자 이중 검증).
*   **Supabase Auth**: 소셜(Google, Kakao) OAuth 전용 인증 제공 (이메일/비밀번호 가입·로그인 배제).

---

## 2. 프로젝트 파일별 상세 명세 & 의존 관계 (File Dependencies & Relations)

노벨플로우의 모든 소스 파일에 대한 **역할 설명**, **어떤 파일을 사용하는지(Imports/Dependencies)**, **어떤 파일에서 사용되는지(Used By/Dependents)**에 대한 세부 명세입니다.

---

### 2-1. 코어 및 엔트리 포인트 (Root & Core)

#### `src/main.tsx`
- **역할**: React 애플리케이션 마운트 진입점. DOM 루트에 `App` 컴포넌트를 마운트함.
- **어떤 파일을 사용**: `src/App.tsx`, `src/index.css`
- **어떤 파일에서 사용됨**: `index.html` (Vite 번들러)

#### `src/App.tsx`
- **역할**: 최상위 라우터 및 글로벌 레이아웃 컨테이너. 라우팅 경로(`/`, `/login`, `/signup` → `/login` 리다이렉트, `/app`, `/info`) 제어, `isSupabaseConfigured` 환경변수 누락 시 설정 오류 안내 화면 렌더링 및 AlertConfirmContext·ErrorBoundary 래핑.
- **어떤 파일을 사용**: `src/pages/LoginPage.tsx`, `src/pages/WorkspacePage.tsx`, `src/pages/InfoPage.tsx`, `src/components/ProtectedRoute.tsx`, `src/components/ErrorBoundary.tsx`, `src/components/Header.tsx`, `src/components/Hero.tsx`, `src/components/Features.tsx`, `src/components/Footer.tsx`, `src/lib/supabase.ts`, `src/context/AuthContext.tsx`, `src/context/AlertConfirmContext.tsx`
- **어떤 파일에서 사용됨**: `src/main.tsx`

#### `src/index.css`
- **역할**: 앱 전역 CSS 가이드라인. 다크 모드 색상 토큰, custom scrollbar, glassmorphism 스타일 정의.
- **어떤 파일을 사용**: 외부 Google Fonts (Inter, Outfit 등)
- **어떤 파일에서 사용됨**: `src/main.tsx`

#### `src/App.css`
- **역할**: 공통 유틸리티 애니메이션 및 레이아웃 보조 스타일 정의.
- **어떤 파일을 사용**: 없음
- **어떤 파일에서 사용됨**: `src/App.tsx`

---

### 2-2. 공통 라이브러리 및 컨텍스트 (Lib & Context)

#### `src/lib/supabase.ts`
- **역할**: Supabase Client SDK 초기화 인스턴스 싱글톤 및 `VITE_SUPABASE_URL`/`VITE_SUPABASE_ANON_KEY` 누락 시 백화면 크래시(WSOD) 방어 가드(`isSupabaseConfigured`, `missingSupabaseEnvKeys`).
- **어떤 파일을 사용**: `@supabase/supabase-js`
- **어떤 파일에서 사용됨**: `src/App.tsx`, `src/context/AuthContext.tsx`, `src/pages/LoginPage.tsx`, `src/pages/WorkspacePage.tsx`, `src/components/MyPageModal.tsx` 등

#### `src/lib/errorReporter.ts`
- **역할**: `ErrorBoundary`에서 포착한 클라이언트 예외를 `VITE_SENTRY_DSN` 설정 시에만 `@sentry/browser` (MIT) 동적 로드로 전송하는 확장 가능 에러 리포팅 어댑터(미설정 시 무해·미로드, URL 토큰/쿠키/원고 본문 전송 원천 배제).
- **어떤 파일을 사용**: `@sentry/browser` (동적 `import`)
- **어떤 파일에서 사용됨**: `src/components/ErrorBoundary.tsx`

#### `src/lib/episodeSyncUtils.ts`
- **역할**: 집필실/워크스페이스 동기화 훅 공용 순수 유틸리티. UUID 정규식 검증(`isUuid`), `DEF-701` 로컬 배열 원소 shape 필터(`filterValidObjectsWithStringId`), `QuotaExceededError` 방어 저장(`writeLocalOrWarn`), 오프라인 `dirty`/`syncedVersions` 관리, 에피소드 지문(`buildEpisodeFingerprint`), 단조 증가 타임스탬프(`computeNextUpdatedAtIso`), `novelflow:flush-editor-sync` 커스텀 이벤트 발행 및 Supabase 저장 오류 분류(`classifySupabaseSaveError`) 제공.
- **어떤 파일을 사용**: `src/lib/safeStorage.ts`, `src/components/workspace/types.ts`
- **어떤 파일에서 사용됨**: `src/pages/WorkspacePage.tsx`, `src/hooks/useEpisodesSync.ts`, `src/hooks/useArchivesSync.ts`, `src/hooks/useForeshadowingsSync.ts`, `src/hooks/useEpisodeSnapshots.ts`, `src/components/workspace/WritingSpace.tsx`

#### `src/lib/fonts.ts`
- **역할**: Google Fonts 웹 폰트 동적 로드 및 집필 에디터용 커스텀 폰트 리스트 제공.
- **어떤 파일을 사용**: 없음
- **어떤 파일에서 사용됨**: `src/components/workspace/WritingSpace.tsx`, `src/components/workspace/writingspace/EditorToolbar.tsx`

#### `src/context/AuthContext.tsx`
- **역할**: Supabase Auth 로그인 세션 상태를 관리하는 전역 컨텍스트 Provider.
- **어떤 파일을 사용**: `src/lib/supabase.ts`
- **어떤 파일에서 사용됨**: `src/App.tsx`, `src/components/ProtectedRoute.tsx`, `src/components/Header.tsx`, `src/components/Sidebar.tsx`, `src/pages/LoginPage.tsx`, `src/pages/WorkspacePage.tsx`

#### `src/context/AlertConfirmContext.tsx`
- **역할**: 브라우저 기본 alert/confirm 대신 제공되는 모던 UI 모달 알림 및 대화상자 전역 Provider.
- **어떤 파일을 사용**: `lucide-react`
- **어떤 파일에서 사용됨**: `src/App.tsx`, `src/pages/WorkspacePage.tsx`, `src/components/workspace/WritingSpace.tsx`, `src/components/workspace/WorldMap.tsx` 등 다수 컴포넌트

---

### 2-3. 커스텀 훅 (Custom Hooks)

#### `src/hooks/useEditorFormat.ts`
- **역할**: TipTap 체인 커맨드 및 `useEditorState` 선택적 구독 기반 집필 에디터 텍스트 포맷팅(굵게, 기울임, 밑줄, 취소선, 글자색, 배경색, 정렬, 들여쓰기/내어쓰기, 폰트크기, 폰트패밀리, 구분선, Undo/Redo) 전담 커스텀 훅.
- **어떤 파일을 사용**: `@tiptap/core`, `@tiptap/react`, `src/lib/fonts.ts`, `src/components/workspace/writingspace/editorUtils.ts`
- **어떤 파일에서 사용됨**: `src/components/workspace/WritingSpace.tsx`, `src/components/workspace/writingspace/EditorToolbar.tsx`

#### `src/hooks/useEpisodes.ts`
- **역할**: 원고 에피소드 회차 목록 CRUD, 순서 변경, 삭제 및 휴지통 복원 비즈니스 로직 훅.
- **어떤 파일을 사용**: `src/components/workspace/types.ts`
- **어떤 파일에서 사용됨**: `src/components/workspace/WritingSpace.tsx`, `src/components/workspace/writingspace/EpisodeSidebar.tsx`

#### `src/hooks/useEpisodesSync.ts`
- **역할**: `WorkspacePage`에서 분리된 에피소드·휴지통 원고 도메인 로드/저장/복구/충돌 전담 훅. 1,000건 페이지네이션 로드, 직렬 저장 체인(`persistEpisodesToDb`), `QA-06` `updated_at` CAS 낙관적 잠금 및 멀티 기기 충돌 모달(`EpisodeConflictModal`), `QA-01` 오프라인 미저장 복구(`EpisodeRecoveryModal`), `QA-03` 세션 만료 시 로컬 보존, `QA-08` `Ctrl+S` 즉시 저장, `QA-11` 휴지통 유령 부활 차단, `DEF-704` 빈 작품 자동 회차 제목 초기화를 통합 관할.
- **어떤 파일을 사용**: `src/lib/supabase.ts`, `src/lib/episodeSyncUtils.ts`, `src/lib/episodeNaming.ts`, `src/components/workspace/types.ts`
- **어떤 파일에서 사용됨**: `src/pages/WorkspacePage.tsx`

#### `src/hooks/useArchivesSync.ts`
- **역할**: `WorkspacePage`에서 분리된 아카이브 아이템 및 카테고리 설정(`archives`, `archive_settings`) 로드·레거시 UUID 마이그레이션(`onArchiveIdsRemapped` 콜백을 통한 `character_history_logs`/`nodes`/`ignored_similarity` 연쇄 재매핑)·디바운스 DB 동기화 훅.
- **어떤 파일을 사용**: `src/lib/supabase.ts`, `src/lib/episodeSyncUtils.ts`, `src/components/workspace/types.ts`
- **어떤 파일에서 사용됨**: `src/pages/WorkspacePage.tsx`

#### `src/hooks/useForeshadowingsSync.ts`
- **역할**: `WorkspacePage`에서 분리된 복선(`foreshadowings`) 로드·로컬 폴백(`DEF-701` 원소 shape 필터)·디바운스 upsert 및 다중 탭 diff 삭제 동기화 훅.
- **어떤 파일을 사용**: `src/lib/supabase.ts`, `src/lib/episodeSyncUtils.ts`, `src/components/workspace/types.ts`
- **어떤 파일에서 사용됨**: `src/pages/WorkspacePage.tsx`

#### `src/hooks/useEpisodeSnapshots.ts`
- **역할**: `WritingSpace`에서 분리된 회차 스냅샷(`episode_versions`) 및 자동 저장 설정(`projects.editor_autosave_config`)·`DiffViewPane` 비교 상태 관리 훅. 30일 경과 미북마크 스냅샷 정리, 시간/글자수 기반 자동 스냅샷, `DEF-504` 수동 스냅샷 연타 방지 락, `closeHistory` + `setContent` 기반 직후 `Ctrl+Z` 1회 원복 보장 복원 로직 포함.
- **어떤 파일을 사용**: `@tiptap/core`, `@tiptap/pm/history`, `src/lib/supabase.ts`, `src/lib/episodeSyncUtils.ts`, `src/components/workspace/writingspace/editorUtils.ts`, `src/components/workspace/writingspace/tiptap/index.ts`, `src/components/workspace/types.ts`
- **어떤 파일에서 사용됨**: `src/components/workspace/WritingSpace.tsx`

#### `src/hooks/useCharacterExtract.ts`
- **역할**: `WritingSpace`에서 분리된 AI 캐릭터 서사·설정 변화 감지 모달 상태, 회차 전환 시 진행 중 요청 시퀀스 무효화, 1초 쿨다운 타이머, `handleTriggerCharacterExtract` 및 `handleApproveCharacterChanges` 승인 반영 로직 전담 훅.
- **어떤 파일을 사용**: `@tiptap/core`, `src/services/characterHistoryAiService.ts`, `src/hooks/useCharacterEntityHighlights.ts`, `src/components/workspace/types.ts`
- **어떤 파일에서 사용됨**: `src/components/workspace/WritingSpace.tsx`

---

### 2-4. 페이지 라우트 컴포넌트 (Pages)

#### `src/pages/LoginPage.tsx`
- **역할**: Google · Kakao 소셜 OAuth 전용 로그인/자동 가입 게이트웨이 화면(`redirectTo: ${origin}/app`, Google 전용 `access_type: 'offline'`, OAuth 에러 안내 및 약관/개인정보 고지 포함). *(※ 기존 이메일 가입 전용 `SignupPage.tsx`는 2026-12-22 삭제, `/signup`은 `/login`으로 리다이렉트)*
- **어떤 파일을 사용**: `src/lib/supabase.ts`, `src/context/AuthContext.tsx`
- **어떤 파일에서 사용됨**: `src/App.tsx`

#### `src/pages/AppPage.tsx`
- **역할**: 인증을 마친 사용자가 접근하는 작업대 래퍼 페이지. `WorkspacePage`에 초기 프로젝트 상태 전송.
- **어떤 파일을 사용**: `src/pages/WorkspacePage.tsx`, `src/context/AuthContext.tsx`
- **어떤 파일에서 사용됨**: `src/App.tsx`

#### `src/pages/WorkspacePage.tsx`
- **역할**: **애플리케이션의 핵심 데이터 총괄 브레인.** 프로젝트·레이아웃·관계도·세계관 지도 및 분리된 도메인 동기화 훅(`useEpisodesSync`, `useArchivesSync`, `useForeshadowingsSync`)을 조합해 각 지원 서브 도구 탭으로 데이터 Props 배포.
- **어떤 파일을 사용**: `src/hooks/useEpisodesSync.ts`, `src/hooks/useArchivesSync.ts`, `src/hooks/useForeshadowingsSync.ts`, `src/lib/episodeSyncUtils.ts`, `src/components/Sidebar.tsx`, `src/components/CreateProjectModal.tsx`, `src/components/MyPageModal.tsx`, `src/components/workspace/types.ts`, `src/components/workspace/ProjectDashboard.tsx`, `src/components/workspace/WritingSpace.tsx`, `src/components/workspace/AiNamingEngine.tsx`, `src/components/workspace/JamoFilter.tsx`, `src/components/workspace/RelationsMap.tsx`, `src/components/workspace/WorldMap.tsx`, `src/components/workspace/ForeshadowingTimeline.tsx`, `src/components/workspace/WorkspaceLayoutManager.tsx`, `src/context/AuthContext.tsx`, `src/context/AlertConfirmContext.tsx`
- **어떤 파일에서 사용됨**: `src/pages/AppPage.tsx`

#### `src/pages/InfoPage.tsx`
- **역할**: 노벨플로우 서비스 주요 기능 안내 및 사용법 설명 가이드 페이지.
- **어떤 파일을 사용**: `lucide-react`
- **어떤 파일에서 사용됨**: `src/App.tsx`

---

### 2-5. 공통 쉘 컴포넌트 (Components)

#### `src/components/ProtectedRoute.tsx`
- **역할**: 인증되지 않은 사용자의 `/app` 진입을 차단하고 `/login`으로 리다이렉트하는 게이트웨이 컴포넌트.
- **어떤 파일을 사용**: `src/context/AuthContext.tsx`
- **어떤 파일에서 사용됨**: `src/App.tsx`

#### `src/components/Sidebar.tsx`
- **역할**: 워크스페이스 좌측 네비게이션바. 창작 서브 도구 탭(집필실, 세계관 지도, 관계도 등) 상호 전환 컨트롤러.
- **어떤 파일을 사용**: `src/components/workspace/types.ts`, `src/context/AuthContext.tsx`
- **어떤 파일에서 사용됨**: `src/pages/WorkspacePage.tsx`

#### `src/components/CreateProjectModal.tsx`
- **역할**: 신규 소설 창작 프로젝트 생성 팝업 모달.
- **어떤 파일을 사용**: `src/components/workspace/types.ts`
- **어떤 파일에서 사용됨**: `src/pages/WorkspacePage.tsx`

#### `src/components/MyPageModal.tsx`
- **역할**: 마이페이지 프로필 설정 및 계정 정보 확인 모달.
- **어떤 파일을 사용**: `src/context/AuthContext.tsx`
- **어떤 파일에서 사용됨**: `src/pages/WorkspacePage.tsx`

#### `src/components/Header.tsx`, `Hero.tsx`, `Features.tsx`, `Footer.tsx`
- **역할**: 서비스 랜딩 페이지를 구성하는 레이아웃 컴포넌트군.
- **어떤 파일을 사용**: `src/context/AuthContext.tsx` (Header)
- **어떤 파일에서 사용됨**: `src/App.tsx`

---

### 2-6. 창작 지원 핵심 도구군 (Workspace Components)

#### `src/components/workspace/types.ts`
- **역할**: 프로젝트, 에피소드, 등장인물, 관계도 Node, 복선, 세계관 지도 `MapElement` 등 앱 전반 데이터 인터페이스 규격 정의.
- **어떤 파일을 사용**: 없음
- **어떤 파일에서 사용됨**: 프로젝트 내 거의 모든 `src/components/workspace/*` 컴포넌트

#### `src/components/workspace/utils.ts`
- **역할**: 한글 유니코드 초성/중성/종성 쪼개기 및 Levenshtein 편집 거리 알고리즘 기반 발음 유사도 분석 유틸리티.
- **어떤 파일을 사용**: 없음
- **어떤 파일에서 사용됨**: `src/components/workspace/AiNamingEngine.tsx`, `src/components/workspace/JamoFilter.tsx`

#### `src/components/workspace/layoutUtils.ts`
- **역할**: 집필실/세계관 지도 다중 분할 스크린(Split Screen) 레이아웃 구성 및 트리 구조 계산 유틸리티.
- **어떤 파일을 사용**: 없음
- **어떤 파일에서 사용됨**: `src/components/workspace/WorkspaceLayoutManager.tsx`

#### `src/components/workspace/WorkspaceLayoutManager.tsx`
- **역할**: 집필실 및 다양한 서브 도구 창을 좌/우, 상/하 분할하여 자유롭게 배치하고 리사이즈하는 화면 분할 제어기.
- **어떤 파일을 사용**: `src/components/workspace/layoutUtils.ts`, `src/components/workspace/WritingSpace.tsx`, `src/components/workspace/WorldMap.tsx` 등
- **어떤 파일에서 사용됨**: `src/pages/WorkspacePage.tsx`

#### `src/components/workspace/WritingSpace.tsx`
- **역할**: **TipTap v3(ProseMirror) 기반 리치 텍스트 소설 집필 환경 코어 컴포넌트.** 패널별 독립 `useEditor`, 회차 전환 시 `EditorState.create` Undo 스택 격리(`SM-01`), 200ms 디바운스·이탈 즉시 플러시, 한글 IME 보호, `editor.view.coordsAtPos` 타이프라이터 중앙 정렬, 찾기/바꾸기 및 `useEpisodeSnapshots`·`useCharacterExtract`·`useCharacterEntityHighlights` 훅 통합 제어.
- **어떤 파일을 사용**: `@tiptap/react`, `@tiptap/pm/state`, `@tiptap/pm/model`, `src/lib/episodeSyncUtils.ts`, `src/components/workspace/writingspace/tiptap/*`, `src/hooks/useEditorFormat.ts`, `src/hooks/useEpisodes.ts`, `src/hooks/useEpisodeSnapshots.ts`, `src/hooks/useCharacterExtract.ts`, `src/hooks/useCharacterEntityHighlights.ts`, `src/components/workspace/writingspace/EpisodeSidebar.tsx`, `src/components/workspace/writingspace/EditorToolbar.tsx`, `src/components/workspace/writingspace/MainEditorCanvas.tsx`, `src/components/workspace/writingspace/FindReplaceBar.tsx`, `src/components/workspace/writingspace/DiffViewPane.tsx`, `src/components/workspace/writingspace/Modals/*`
- **어떤 파일에서 사용됨**: `src/pages/WorkspacePage.tsx`, `src/components/workspace/WorkspaceLayoutManager.tsx`

#### `src/components/workspace/WorldMap.tsx`
- **역할**: **인터랙티브 세계관 지도 시스템 컴포넌트.** 시점 슬라이더 스냅샷, 원형/네모 붓 칠하기(획 단위 두께/모양 보존), 다각형 영역, 경로선, 핀 거점 drag, 사이드바 트리 drag&drop, 그룹 흡수/중첩 계층 연산 제공.
- **어떤 파일을 사용**: `src/components/workspace/types.ts`, `src/context/AlertConfirmContext.tsx`, `src/context/AuthContext.tsx`, `lucide-react`
- **어떤 파일에서 사용됨**: `src/pages/WorkspacePage.tsx`, `src/components/workspace/WorkspaceLayoutManager.tsx`

#### `src/components/workspace/ProjectDashboard.tsx`
- **역할**: 소설 기본 정보 요약, 회차별 분량 그래프 통계 및 아이디어 메모장(디바운싱 로컬 캐싱).
- **어떤 파일을 사용**: `src/components/workspace/types.ts`
- **어떤 파일에서 사용됨**: `src/pages/WorkspacePage.tsx`

#### `src/components/workspace/AiNamingEngine.tsx`
- **역할**: 소설 등장인물 및 지명 추천 AI 작명 엔진. 자모 유사도 사전 필터링 탑재.
- **어떤 파일을 사용**: `src/components/workspace/utils.ts`, `src/components/workspace/types.ts`
- **어떤 파일에서 사용됨**: `src/pages/WorkspacePage.tsx`

#### `src/components/workspace/JamoFilter.tsx`
- **역할**: 등장인물 간 이름 발음 자모 비교 및 충돌 분석 시각화 도구.
- **어떤 파일을 사용**: `src/components/workspace/utils.ts`, `src/components/workspace/types.ts`
- **어떤 파일에서 사용됨**: `src/pages/WorkspacePage.tsx`

#### `src/components/workspace/RelationsMap.tsx`
- **역할**: 캐릭터 관계 캔버스 컴포넌트. `@xyflow/react` (v12, MIT) 기반으로 캐릭터 노드 드래그 배치, 네이티브 다크/라이트 테마(`colorMode`), 관계선 시각화 및 아카이브 양방향 동기화 제공.
- **어떤 파일을 사용**: `@xyflow/react`, `src/components/workspace/types.ts`, `lucide-react`
- **어떤 파일에서 사용됨**: `src/components/workspace/WorkspaceLayoutManager.tsx`

#### `src/components/workspace/ForeshadowingTimeline.tsx`
- **역할**: 소설 회차별 미회수 복선 등록 및 회수 현황 추적 타임라인.
- **어떤 파일을 사용**: `src/components/workspace/types.ts`
- **어떤 파일에서 사용됨**: `src/pages/WorkspacePage.tsx`

#### `src/components/workspace/ArchiveManager.tsx` & `src/components/workspace/archive/CharacterTimelineView.tsx`
- **역할**: 전 카테고리(`character`, `equipment`, `location`, `skill`, `etc`) 통합 아카이브 관리 및 상세 뷰 내부 `[기본 설정 | 활동/변천 연대기]` 세그먼트 뷰(회차별 핵심 서사 요약 문장 중심 변천사 추적, 본문 감지 별칭 설정, 자모 유사도 리포트 연동) 제공. (기존 독립 `CharacterHistory.tsx` 메뉴 흡수 일원화)
- **어떤 파일을 사용**: `src/components/workspace/types.ts`, `src/components/workspace/utils.ts`, `src/components/workspace/archive/JamoSimilarityReportModal.tsx`
- **어떤 파일에서 사용됨**: `src/components/workspace/WorkspaceLayoutManager.tsx`

#### `src/hooks/useCharacterEntityHighlights.ts` & `src/components/workspace/writingspace/CharacterInlineHoverCard.tsx`
- **역할**: TipTap `EntityHighlightExtension`(`Decoration.inline` + `data-entity-id`)과 연동해 전 카테고리 아카이브 고유명사·별칭을 크로스-태그 통합 정규식 + 한국어 조사 경계 검증 + 한글 IME 보호로 고속 하이라이트하고, DOM `closest('[data-entity-id]')` 기반 `O(1)` 호버 판정으로 회차 시점(`chapterOrder <= N`) 인지형 핵심 변천 요약·나이(인물 한정)·직전 등장 회차 인라인 포털 툴팁 제공.
- **어떤 파일을 사용**: `src/components/workspace/writingspace/tiptap/entityHighlightExtension.ts`, `src/components/workspace/types.ts`, `lucide-react`
- **어떤 파일에서 사용됨**: `src/components/workspace/WritingSpace.tsx`

#### `src/services/characterHistoryAiService.ts`
- **역할**: 회차 탈고 시 수동 1회 트리거 기반 전 카테고리 아카이브 항목(인물·장소·장비/아이템·기술/마법·기타)의 회차 내 핵심 서사 변화 요약(`narrativeSummary`) 반자동 추출 서비스. 단일 회차 복수 사건 분리 지원 및 4중 비용 방어막(최소 100자 검증, 승인 전후 불변 DJB2 본문+과거로그 해시 로컬 캐시, 15초 쿨다운, `multiAiService.ts` Edge Function 폴백 체인) 내장.
- **어떤 파일을 사용**: `src/services/multiAiService.ts`, `src/hooks/useCharacterEntityHighlights.ts`, `src/components/workspace/types.ts`
- **어떤 파일에서 사용됨**: `src/components/workspace/WritingSpace.tsx`, `src/components/workspace/writingspace/Modals/CharacterStatusExtractModal.tsx`

---

### 2-7. 집필실 세부 컴포넌트 및 서브 모달 (Writingspace Sub-Components)

#### `src/components/workspace/writingspace/tiptap/` (TipTap v3 에디터 코어 확장 모듈)
- `createEditorExtensions.ts`: `StarterKit`, `TextStyle`/`Color`/`BackgroundColor`/`FontSize`/`FontFamily`, `TextAlign`, `Indent`, `DividerParagraphAttr`, `SearchHighlightExtension`, `EntityHighlightExtension`, `Placeholder` 조합 및 이중 XSS 방어 `transformPastedHTML` 팩토리.
- `legacyHtmlNormalizer.ts`: 레거시 `<font>`, 들여쓰기 `<blockquote style="margin">`, `<div>`, `\u200B`, `p.novela-divider-text` 무손실 정규화(`sanitizeAndNormalizeEditorHtml`).
- `indentExtension.ts`: `paragraph`/`heading` 0~6단계 들여쓰기(`margin-left: 40px * N`) 커스텀 확장.
- `searchHighlightExtension.ts`: 패널 독립 ProseMirror `DecorationSet` 현재 문서 검색 하이라이트, 크로스-태그(`ED-05`) 스캔, `closeHistory` 전후 분리 단건/일괄 `Transaction` 치환(직후 `Ctrl+Z` 복원), `view.composing`/`tr.getMeta('composition')` IME 보호 및 `coordsAtPos` 스크롤.
- `entityHighlightExtension.ts`: 크로스-태그 통합 정규식 + 한국어 조사 경계 검증(`isValidKoreanTokenBoundary`) 기반 `Decoration.inline(data-entity-id)` 고속 하이라이트, 200ms 디바운스 재스캔 및 IME 보호.
- `index.ts`: TipTap 모듈 배럴 익스포트.
- **어떤 파일에서 사용됨**: `src/components/workspace/WritingSpace.tsx`, `src/hooks/useCharacterEntityHighlights.ts`

#### `src/components/workspace/writingspace/editorUtils.ts`
- **역할**: 에디터 내 텍스트 카운팅, 맞춤법/치환, 포맷팅 지원 헬퍼 함수 정의.
- **어떤 파일을 사용**: 없음
- **어떤 파일에서 사용됨**: `src/hooks/useEditorFormat.ts`, `src/components/workspace/WritingSpace.tsx`

#### `src/components/workspace/writingspace/EpisodeSidebar.tsx`
- **역할**: 에피소드 목록 트리, 폴더 구분, 회차 순서 드래그 재배치 사이드바.
- **어떤 파일을 사용**: `src/hooks/useEpisodes.ts`, `src/components/workspace/types.ts`
- **어떤 파일에서 사용됨**: `src/components/workspace/WritingSpace.tsx`

#### `src/components/workspace/writingspace/EditorToolbar.tsx`
- **역할**: 폰트, 서식, 서브 모달 팝업 등을 제어하는 에디터 상단 통합 서식 툴바.
- **어떤 파일을 사용**: `src/hooks/useEditorFormat.ts`, `src/lib/fonts.ts`
- **어떤 파일에서 사용됨**: `src/components/workspace/WritingSpace.tsx`

#### `src/components/workspace/writingspace/MainEditorCanvas.tsx`
- **역할**: 집필실 본문 텍스트 입력 캔버스 뷰, 회차별 작중 연도·시점 메모 입력 바 및 기원 연호(`calendarEraName`) 클릭 인라인 즉시 편집 UI 제공.
- **어떤 파일을 사용**: `lucide-react`, `src/components/workspace/types.ts`
- **어떤 파일에서 사용됨**: `src/components/workspace/WritingSpace.tsx`

#### `src/components/workspace/writingspace/EditorInspector.tsx`
- **역할**: 우측 원고 글자수 통계, 폰트 정보, 스냅샷 버전 이력 및 맞춤법 검사 패널.
- **어떤 파일을 사용**: `src/components/workspace/types.ts`
- **어떤 파일에서 사용됨**: `src/components/workspace/WritingSpace.tsx`

#### `src/components/workspace/writingspace/FindReplaceBar.tsx`
- **역할**: 원고 본문 텍스트 찾기 및 일괄 바꾸기 검색바 (`현재 문서` / `전체 문서` 범위 선택 토글 및 전체 일치 문서 수 배지 제공).
- **어떤 파일을 사용**: `lucide-react`
- **어떤 파일에서 사용됨**: `src/components/workspace/WritingSpace.tsx`

#### `src/components/workspace/writingspace/DiffViewPane.tsx`
- **역할**: 스냅샷 버전 간 원고 수정 내역 변경점 비교(Diff) 페인.
- **어떤 파일을 사용**: 없음
- **어떤 파일에서 사용됨**: `src/components/workspace/WritingSpace.tsx`

#### `src/components/workspace/writingspace/Modals/` (서브 모달)
- `AutoSaveModal.tsx`: 자동 저장 간격 및 조건 설정 모달
- `CreateCustomDividerModal.tsx`: 사용자 정의 에디터 구분선 디자인 모달
- `DividerConfigModal.tsx`: 기존 구분선 스타일 변경 모달
- `LinkInsertModal.tsx`: 텍스트 하이퍼링크 주소 삽입 모달
- `LocalImportModal.tsx`: 외부 TXT/원고 파일 들여오기 모달
- `SnapshotHistoryModal.tsx`: 스냅샷 이력 복원/비교 모달
- `SnapshotInputModal.tsx`: 수동 스냅샷 메모 입력 모달
- `TrashModal.tsx`: 삭제된 에피소드 휴지통 복구 팝업 모달
- `CharacterStatusExtractModal.tsx`: 회차 원고 기반 AI 감지 전 카테고리 아카이브 핵심 서사 변화 요약(`narrativeSummary`) 검토·인라인 편집 및 선택 승인 모달
- **어떤 파일에서 사용됨**: `src/components/workspace/WritingSpace.tsx`

---

## 3. 데이터 흐름 및 Mermaid 다이어그램

```mermaid
graph TD
    DB[("Supabase (PostgreSQL DB)")]
    AUTH[("Supabase Auth (인증)")]
    LI["supabase.ts"]
    AC["AuthContext.tsx"]
    A["App.tsx (메인 라우터)"]
    WP["WorkspacePage.tsx (중앙 제어)"]
    WS["WritingSpace.tsx (집필실)"]
    WM["WorldMap.tsx (세계관 지도)"]
    RM["RelationsMap.tsx (관계도)"]
    WLM["WorkspaceLayoutManager.tsx (분할 스크린)"]
    UT["utils.ts / layoutUtils.ts / editorUtils.ts"]
    T["types.ts"]

    LI <--> DB
    AC <--> AUTH
    A --> WP
    WP <--> WLM
    WLM --> WS
    WLM --> WM
    WP --> RM
    UT -.-> WS
    UT -.-> WM
    T -.-> WP
    T -.-> WS
    T -.-> WM
```

---

## 4. 데이터베이스 및 서버리스 설계 (Database Schema & API Design)

### 4-1. PostgreSQL DDL 테이블 정의서
```sql
-- pgvector 익스텐션 활성화 (RAG 벡터 검색용)
CREATE EXTENSION IF NOT EXISTS vector;

-- 1. 사용자 프로필 테이블
CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    display_name TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 2. 프로젝트 테이블 (집필실 작품 단위 설정 포함)
CREATE TABLE IF NOT EXISTS public.projects (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    genre TEXT DEFAULT '',
    worldmap_data JSONB,
    target_word_count INTEGER,
    chronology_config JSONB,
    editor_autosave_config JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. 에피소드 원고 테이블 (deleted_at 기반 Soft-Delete 휴지통 통합)
CREATE TABLE IF NOT EXISTS public.episodes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    char_count INTEGER NOT NULL DEFAULT 0,
    is_folder BOOLEAN NOT NULL DEFAULT FALSE,
    parent_id UUID REFERENCES public.episodes(id) ON DELETE SET NULL,
    order_index INTEGER,
    story_year INTEGER,
    story_time_label TEXT,
    ai_analyzed_hash TEXT,
    deleted_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. 에피소드 버전 스냅샷 테이블
CREATE TABLE IF NOT EXISTS public.episode_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    episode_id UUID NOT NULL REFERENCES public.episodes(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    memo TEXT,
    content TEXT NOT NULL,
    char_count INTEGER NOT NULL DEFAULT 0,
    version_type TEXT NOT NULL DEFAULT 'manual',
    is_bookmarked BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. 아카이브 마스터 테이블 (소유자 RLS 적용)
CREATE TABLE IF NOT EXISTS public.archives (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'character',
    summary TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    tags JSONB NOT NULL DEFAULT '[]'::jsonb,
    attributes JSONB NOT NULL DEFAULT '[]'::jsonb,
    character_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. 아카이브 부가 설정 1:1 분할 테이블 (소유자 RLS 적용)
CREATE TABLE IF NOT EXISTS public.archive_settings (
    project_id UUID PRIMARY KEY REFERENCES public.projects(id) ON DELETE CASCADE,
    custom_tags JSONB NOT NULL DEFAULT '[]'::jsonb,
    ignored_similarity_pairs JSONB NOT NULL DEFAULT '[]'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. 캐릭터/설정 활동 연대기 로그 테이블 (archives CASCADE & 소유자 RLS 적용)
CREATE TABLE IF NOT EXISTS public.character_history_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
    character_id UUID NOT NULL REFERENCES public.archives(id) ON DELETE CASCADE,
    episode_id UUID REFERENCES public.episodes(id) ON DELETE SET NULL,
    chapter_order INTEGER NOT NULL DEFAULT 1,
    episode_title_snapshot TEXT,
    story_year INTEGER,
    event_title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status_after TEXT,
    title_after TEXT,
    location_after TEXT,
    quote_snippet TEXT,
    source TEXT NOT NULL DEFAULT 'manual',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. 인물 관계도 노드 테이블 (archives CASCADE 연동)
CREATE TABLE IF NOT EXISTS public.nodes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID REFERENCES public.projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    x INTEGER NOT NULL DEFAULT 100,
    y INTEGER NOT NULL DEFAULT 100,
    color TEXT NOT NULL DEFAULT '#5E6AD2',
    archive_item_id UUID REFERENCES public.archives(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### 4-2. 정식 배포 직전 최종 단계 체크리스트 (Pending / Deferred)
- **[완료 — 4번, 2026-12-17] 테스트용 게스트·초기 시드 로직 삭제**:
  - `AuthContext.tsx`·`LoginPage.tsx`의 게스트 우회 계정(`novelflow_guest`, `guest-user-id`, `mock-token`) 및 체험 계정 버튼, `WorkspacePage.tsx`·하위 훅·컴포넌트의 `mock-p1`/`mock-p2` 시드 및 `isGuest`/`mock-` 분기 전면 제거 완료(`src/` 및 `dist/` 잔여 참조 `0`건). 정규 로그인 유저의 빈 프로젝트 진입 시 빈 `'새 문서'` 1건 자동 초기화 로직은 보존.
- **[완료 — 5번, 2026-12-16] 기존 테이블 RLS 소유자 검증 전환**:
  - 마이그레이션 `existing_tables_owner_rls` 적용: `projects`, `episodes`, `episode_versions`, `foreshadowings`, `nodes`, `relations`는 `TO authenticated` + 소유자 정책 4종(SELECT/INSERT/UPDATE/DELETE, UPDATE는 `WITH CHECK` 포함), `trash_episodes`는 소유자 SELECT 전용(쓰기 전면 거부). 총 25개 정책, 공개(`true`) 정책 0건.
  - `anon`은 위 7개 테이블 권한 전체 회수, `authenticated`는 `TRUNCATE/REFERENCES/TRIGGER` 회수. `foreshadowings/relations/trash_episodes`에 `project_id` 인덱스 추가.
  - 롤백이 필요하면 기존 공개 정책(`USING true`) 재생성 + `GRANT ALL ... TO anon, authenticated` (보안 약화이므로 장애 시에만).
- **[완료 — 6번, 2026-12-17] AI API 키 서버 이전 (기능별 Edge Function 2종 분리)**:
  - `supabase/functions/ai-naming` 및 `supabase/functions/ai-character-extract` (`_shared/aiChain.ts` 공유) 배포 완료 (`verify_jwt: true` + `supabase.auth.getUser` 이중 검증, 게스트/비로그인 `401` 차단).
  - 프롬프트 조립 및 4단계 폴백 체인(`Gemini 3.5 Flash Lite → 3.6 Flash → Groq GPT-OSS 120B → LLaMA 3.3 70B`)을 서버로 이전하고, 클라이언트 코드/`dist/` 번들/로컬 `.env`에서 `VITE_GEMINI_API_KEY`, `VITE_GROQ_API_KEY` 및 `localStorage` 개인키 참조 완전 제거(`0`건 검증).
  - 운영 서버 Secrets는 Supabase Edge Function Secrets(`GEMINI_API_KEY`, `GROQ_API_KEY`)에서 관리.
- **[완료 — 2026-12-18] `trash_episodes` 레거시 테이블 `DROP`**:
  - 마이그레이션 `drop_legacy_trash_episodes` (`20261218092612`) 적용 완료 (`DROP TABLE IF EXISTS public.trash_episodes;`, `CASCADE` 미사용).
  - 사전 감사에서 확인된 잔여 1행(`18eea738-27f9-4254-87ad-d2d15181df3f`, 0자)은 `public.episodes`에 동일 ID로 기이관 완료 상태였으며, 외부 의존성(Inbound FK·뷰·함수·트리거·Realtime) 및 `src/`·`supabase/functions/` 코드 참조 모두 `0`건 확인.

- **[완료 — 2026-12-19] AI 서버 Google Gemini 단일화 및 Groq 백업망 폐기 · CORS 보안 정책 확정**:
  - **결정 사항**: 운영 관리 비용·키/결제 이중화·Groq 무료 티어 한도(`8,000 TPM` 병목 및 4차 `llama-3.3-70b-versatile` 무료 종료)·JSON 래핑 불일치 문제를 종합 분석해 **Google AI Studio 단일 공급자 2단계 모델 체인(`Gemini 3.5 Flash Lite → Gemini 3.8 Flash`)**으로 단순화하고 `aiChain.ts`에서 Groq 백업망 및 `GROQ_API_KEY` 의존성을 제거함(`ai-naming`, `ai-character-extract` v5 재배포).
  - **CORS 보안 정책**: 임의 외부 도메인·Vercel Preview 와일드카드 허용을 배제하고 고정 허용 오리진 4개(`noteandname-phj030707s-projects.vercel.app`, `noteandname.vercel.app`, `localhost:5173`, `127.0.0.1:5173`) + 필요 시 `ALLOWED_ORIGINS` 시크릿 수동 등록 원칙을 유지.
  - **운영 권장(상용 오픈 시)**: 작가 미공개 원고의 모델 학습 제외(프라이버시 보장) 및 Flash-Lite 한도 확장(~4,000 RPM)을 위해 Google AI Studio Pay-as-you-go(월 예산 상한 알림 설정) 연결 권장.
- **[완료 — 2026-12-19] 집필실 단독 4종 테마 오버라이드(`editorThemeOverride` · `sepia` · `gray`) 폐기 및 레거시 제거**:
  - **결정 사항**: 집필실 내부만 독립적으로 4가지 테마(`dark`/`light`/`sepia`/`gray`)로 전환하는 기존 기획을 폐기하고, **앱 전역 시스템 다크/라이트 모드(`isDark`)에 의해서만 단일 결정**되도록 정책을 확정함.
  - **정리 범위**: `useEditorFormat.ts`의 `editorThemeOverride`/`setEditorThemeOverride` 및 `novelflow_editor_themeoverride` 저장 로직, `WritingSpace.tsx`·`MainEditorCanvas.tsx`의 `sepia`/`gray` 분기를 제거하고 `EditorToolbar.tsx` 폰트 크기 버튼의 라이트 모드 대비(`hover:text-white` → `isDark` 분기)를 보정함.
- **[완료 — 2026-12-21] Edge Functions `GEMINI_API_KEY` 단일 키 정책 및 v7 라이브 배포**:
  - `supabase/functions/_shared/aiChain.ts`의 예비 환경변수 `GEMINI_API_KEY2` 참조를 제거해 `GEMINI_API_KEY` 단일 키로 통일하고, `ai-naming` **v7** 및 `ai-character-extract` **v7** (`ACTIVE`, `verify_jwt: true`) 라이브 재배포 완료.
- **[완료 — 2026-12-21] 집필실 TipTap v3(`3.35.3`, MIT) 전면 전환 완료 (Unit 1 ~ Unit 7)**:
  - **엔진 및 서식**: `contentEditable` + 구형 서식 명령을 TipTap v3(ProseMirror) + `useEditorState` + 레거시 HTML 무손실 정규화(`legacyHtmlNormalizer.ts`) + 이중 XSS 방어로 완전 교체. `src/` 내 `execCommand`·`CSS.highlights` 잔존 참조 `0`건 달성.
  - **검색/엔티티 하이라이트**: `SearchHighlightExtension` 및 `EntityHighlightExtension` ProseMirror `DecorationSet` 전환(Split View 패널별 완전 격리, `view.composing`/`tr.getMeta('composition')` + WeakMap 지연 소비 기반 한글 IME 보호, `ED-05` 크로스-태그 검색 및 `closeHistory` 분리 단건/일괄 `Transaction` 치환, `closest('[data-entity-id]')` `O(1)` 호버 판정).
  - **스냅샷·Diff·타이프라이터·성능**: 스냅샷 복원 `closeHistory` + `setContent` Undo 보장, `editor.view.coordsAtPos` 타이프라이터 정렬, `DiffViewPane` 문단 개행 보존 및 1.2만 자+ Diff `4.4ms` 달성, `WorkspacePage.tsx` `episodes` `localStorage` 400ms 디바운스(이탈/숨김/전환 시 즉시 동기 플러시 · 기존 P0/P1 DB 가드 100% 보존), 210문단(12,492자) 일괄 입력 시 `React #185` `0`건 및 `"자동 저장 (0자 달성)"` 오탐 `0`건 검증 완료. `InfoPage.tsx`에 TipTap v3 & ProseMirror(MIT) 오픈소스 저작권 고지 반영.
- **[코드/UI 완료 · 운영 설정 후속 — 2026-12-22] QA 4/5회차 — 소셜 로그인 전용 전환 · env 누락 방어 · 보안 헤더 · 에러 리포팅 · 작품 일괄 ZIP 백업 (QA-19 · QA-12 · QA-21)**:
  - **QA-19 (소셜 전용 인증 & env 방어)**: `SignupPage.tsx` 삭제 및 `/signup` → `/login` 리다이렉트, `LoginPage.tsx` Google·Kakao 전용화(`redirectTo: ${origin}/app`, Google 전용 `access_type: 'offline'`, OAuth `{ error }`·콜백 에러 안내, 자동 가입·약관/개인정보 링크 고지), `Header` 단일 `로그인` 버튼·`Footer` `/login`·`InfoPage` 이메일/비밀번호 수집 문구 제거·`MyPageModal` 배지 일반화, `src/lib/supabase.ts`·`App.tsx` 환경변수 누락 시 WSOD 방어 안내 UI 구축 (`src/` 내 이메일 가입/로그인 참조 `0`건, DB DDL 변경 `0`건).
  - **QA-12 (배포 보안 HTTP 헤더)**: `vercel.json`에 `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` 추가.
  - **QA-21 (에러 모니터링 & 작품 일괄 ZIP 백업)**: `src/lib/errorReporter.ts` + `ErrorBoundary.tsx` 연동(`VITE_SENTRY_DSN` 설정 시에만 `@sentry/browser` MIT 동적 로드, 미설정 시 무해·0 요청), `exportDocumentUtils.ts` + `EditorToolbar.tsx`에 `fflate` (MIT, 동적 로드, UTF-8 `0x0800` 지원) 기반 **'작품 전체 일괄 백업 (ZIP)'**(`.txt`/`.md`, 폴더 계층·순번·충돌 회피·순환/고아 구제·라이브 편집 플러시) 추가 및 `InfoPage.tsx` MIT 출처 고지 반영.
  - **남은 운영 후속 과제**: ① Supabase 대시보드 `Enable Email provider` OFF 처리 및 `Redirect URLs`에 `${배포도메인}/app` 등록 확인 ② 로그인 화면 UI 디자인 보강 ③ Google Cloud Console `프로덕션` 게시 및 Kakao Developers 플랫폼·Redirect URI·`카카오계정(이메일)` 활성화.
- **[완료 — 2026-12-28] Part 2 보안 취약점(`SEC-01`~`SEC-05`) 전량 조치 · Edge Functions v10 배포 · Postgres 영속 레이트 리밋 & 보조 FK RLS 강화**:
  - **Edge Functions v10 (`ai-naming` v10, `ai-character-extract` v10, `ACTIVE`, `verify_jwt: true`)**: 프롬프트 경계 태그(`<episode_title>`, `<archive_entities>`, `<manuscript_data>`, `<user_naming_input>`) 및 여닫힘/공백 변형 태그 이스케이프 적용, Postgres 영속 레이트 리밋(`public.ai_rate_limits` + `public.consume_ai_rate_limit` — `SECURITY INVOKER`, `SET search_path = ''`, `service_role` 전용 실행, `pg_advisory_xact_lock` 기반 사용자별 분당 15회 + 일일 통합 200회 원자 제어, DB 장애 시 인메모리 슬라이딩 윈도우 폴백) 연동 완료.
  - **라이브 DB 마이그레이션 3건 적용 (`20261228121004`, `20261228121026`, `20261228121151`)**: `sec05_secondary_fk_same_project_rls` + `sec05_fix_episodes_rls_self_recursion`(`character_history_logs(character_id, episode_id)`, `nodes(archive_item_id)`, `episodes(parent_id)` 동일 프로젝트 소속 `WITH CHECK` 강제 및 비노출 `private.episode_belongs_to_user_project` 헬퍼로 `42P17` 자기참조 재귀 차단, nullable FK `NULL` 허용), `sec04_persistent_ai_rate_limits`(`public.ai_rate_limits` RLS ON + `ai_rate_limits_select_own` + `anon`/`authenticated` 직접 권한 전면 회수). Supabase DB Security Advisor 경고 `0건` 유지.
  - **클라이언트 보안(`SEC-01`~`SEC-03`)**: 교차 계정 세션 복구 3중 격리, 로그아웃 전량 캐시 정리 및 미저장 원고 확인 모달 안내 강화(`"로그아웃 시 브라우저 임시 원고도 함께 삭제됩니다."`), `src/` 내 raw `localStorage` 호출 `0건`(`safeStorage.ts` 단일화), `useEpisodesSync.ts` 부모 우선 계층 업서트(`upsertEpisodesInParentOrder`) 적용 완료.
- **[완료 — 2026-12-29] 오프라인 `React.lazy` 모달 크래시(`Hey developer`) 방지 및 AI 2단계 폴백 타임아웃 개선 (Edge Functions v11 배포)**:
  - **오프라인 청크 장애 격리 (`src/lib/lazyWithRetry.tsx`, `src/components/LazyLoadBoundary.tsx`, `src/components/ErrorBoundary.tsx`, `src/App.tsx`)**: `createBrowserRouter` 루트에 커스텀 `errorElement: <RouteErrorFallback />` 추가(React Router 기본 개발자 화면 영구 차단), `SettingsModal`을 즉시 로딩(eager)으로 전환해 오프라인 설정·로그아웃 즉시 접근 보장(내부 `InfoPage` 탭만 지연 유지), 집필실·워크스페이스 14개 지연 모달/뷰 및 5개 대형 패널을 `lazyWithRetry` + `LazyLoadBoundary`로 격리해 오프라인 실패 시 에디터 언마운트 없이 한국어 안내 표시 및 온라인 복귀 후 새로고침 없는 `다시 시도` 복구 구현(`WorkspacePage` 청크 `338.42 kB`, `>500 kB` 경고 `0건`).
  - **Edge Functions v11 (`ai-naming` v11, `ai-character-extract` v11, `ACTIVE`, `verify_jwt: true`)**: `supabase/functions/_shared/aiChain.ts`에 1단계(`gemini-3.5-flash-lite`, `thinkingLevel: 'minimal'`, `12s`) 일시 오류(`503`/`5xx`/timeout) 시 `700~1,100ms` 지터 대기 후 1회 재시도(유저 `ai_rate_limits` 1회만 차감) 및 2단계(`gemini-3.8-flash`, `thinkingLevel: 'low'`, `25s` — 기본 `medium` 추론 타임아웃 해소) 폴백을 적용해 라이브 v11 재배포 완료.
- **[정식 배포 직전 최후 단계 필수 — `localhost` CORS 분리 (`ALLOWED_ORIGINS`)]**:
  - 현재 개발 편의를 위해 `supabase/functions/_shared/aiChain.ts`의 `DEFAULT_ALLOWED_ORIGINS`에 `http://localhost:5173`, `http://127.0.0.1:5173`이 포함되어 있음.
  - **정식 프로덕션 출시 직전 최후 단계**에서 `DEFAULT_ALLOWED_ORIGINS`는 상용 도메인(`https://noteandname.vercel.app` 등)만 남기고, 로컬 개발용 `http://localhost:5173`, `http://127.0.0.1:5173`은 필요 시 별도 개발 환경의 `ALLOWED_ORIGINS` 시크릿으로 분리한 뒤 Edge Function을 재배포해야 함.
- **[추후 권장 (선택) — 2026-12-22] Sentry 클라이언트 에러 모니터링 연결키(`VITE_SENTRY_DSN`) 등록**:
  - **현황**: `src/lib/errorReporter.ts` + `ErrorBoundary.tsx` 연동 기반은 구현 완료 상태이며, `VITE_SENTRY_DSN` 미설정 시 `@sentry/browser`가 로드되지 않아 성능·네트워크 영향이 0임. 초기 단계에서는 키 미등록으로 보류하고 실운영 트래픽 확보 후 적용 권장.
  - **적용 절차**: Sentry 무료 Developer 플랜(월 5,000건) 프로젝트 생성 → `DSN` 복사 → Vercel `Settings → Environment Variables`에 `VITE_SENTRY_DSN` 등록 → `Redeploy` 1회 실행(코드 변경 불필요, `maxBreadcrumbs: 0` 및 `beforeSend` 스크러빙으로 원고·토큰 유출 차단 내장).

이 문서는 개발 및 리팩토링 진행 시 모든 소스 파일의 위치와 상호 의존 관계의 지침서로 활용됩니다.
