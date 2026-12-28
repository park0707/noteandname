# 노벨플로우 집필실 최종 배포 전 점검 — Part 2: 보안 · 접근 제어(RLS) · XSS · 클라이언트 무결성 감사 리포트

- **감사 일시**: 2026-12-28 KST *(1차 감사 `e39f219` → Phase 2 자율 조치 → Phase 3 사용자 승인 항목 반영·라이브 배포 → Phase 4 최종 재검증 완료)*
- **참조 기준선 문서**:
  - `Documents/Coding_Rules.md`
  - `Documents/specs/writingspace_db_spec.md`
  - `Documents/system_architecture.md`
  - `Documents/QA_리포트/session7_final_readiness_audit.md`
- **검증 방식**:
  - 정적 코드 전수 감사 (`src/**`, `supabase/functions/**`, `dist/**`)
  - 프로덕션 빌드(`dist/`, `vite preview`) 실 Chrome(Playwright) 동적 페이로드·E2E 검증 (`**/*.supabase.co/**` 100% 모킹 격리)
  - 라이브 Supabase 프로젝트(`novelflow`, `azeukbbjzijetykdmqdy`) 마이그레이션 적용 후 카탈로그·Advisors 검증, **자동 `ROLLBACK` 트랜잭션 기반 17개 RLS/RPC 실동작 테스트**(영속 데이터 오염 `0건`), Edge Functions v10 비오염 HTTP 프로브
- **제외 범위 (최후 단계 원칙 준수)**: 외부 콘솔 키 교체, OAuth 콘솔 도메인 등록, Vercel 헤더/환경변수 배포 설정, 정식 출시 직전 `localhost` CORS 분리(`ALLOWED_ORIGINS`)

---

## 1. Part 2 최종 보안 판정 요약

- **Part 2 최종 종합 판정**: **`PASS`**
  - 필수 조치 항목(`SEC-01` Critical, `SEC-02` Major) 및 추가 하드닝 항목(`SEC-03`, `SEC-04`, `SEC-05`) **5/5 전량 해소 완료**
  - 잔여 `Blocker` / `Critical` / `Major` / `Minor` 보안 결함: **`0건`**
  - 정식 프로덕션 출시 직전 **최후 단계 운영 체크리스트 1건**만 문서화 유예: Edge Function `DEFAULT_ALLOWED_ORIGINS`에서 개발용 `localhost:5173`/`127.0.0.1:5173`을 `ALLOWED_ORIGINS` 시크릿으로 분리

| 보안 영역 | 1차 감사 | 최종 재검증 판정 | 핵심 근거 요약 |
|:---|:---:|:---:|:---|
| **Phase 1: XSS · HTML 인젝션 · 파일 입출력 살균** | PASS | **PASS** | `DOMPurify 3.5.1` + 커스텀 속성/CSS/URL/class 훅 + TipTap v3 이중 파이프라인(`sanitizeAndNormalizeEditorHtml`), `DiffViewPane`, `LocalImportModal`, `EpisodeSidebar`, `exportDocumentUtils` 회귀 재검증 `xssFlag: null`, `badDomCount: 0` + `EpisodeDiffMergePanel` `onDrop` HTML 드롭 차단 실증(`defaultPrevented: true`). |
| **Phase 2-A: 서버/DB 접근 제어 (Supabase RLS · 권한 · Edge Functions)** | PASS *(권고 `SEC-04`/`SEC-05`)* | **PASS** | 11개 테이블 전원 `RLS ON` · `USING (true)` 0건 · `anon` 권한 0건. **`SEC-05` 완료**: `character_history_logs(character_id, episode_id)`, `nodes(archive_item_id)`, `episodes(parent_id)` 동일 프로젝트 소속 `WITH CHECK` 마이그레이션 + 비노출 `private.episode_belongs_to_user_project` 헬퍼 적용(라이브 롤백 검증 12/12 PASS, `42P17` 재귀 차단, nullable FK `NULL` 허용, 클라이언트 `upsertEpisodesInParentOrder` 부모 우선 배치 지원). **`SEC-04` 완료**: `public.ai_rate_limits` + `public.consume_ai_rate_limit`(`SECURITY INVOKER`, `service_role` 전용, 분당 15회 + 일일 통합 200회) 적용 및 `ai-naming` **v10** · `ai-character-extract` **v10** (`ACTIVE`, `verify_jwt: true`, 프롬프트 경계 태그 포함) 라이브 배포·프로브 완료. DB Security Advisor 경고 `0건`. |
| **Phase 2-B: 클라이언트 인증 · 세션 만료 · 계정 격리** | FAIL | **PASS** | **`SEC-01` 완료**: `AuthContext` 타 계정 전환 감지 + `ProtectedRoute` `Fragment key` 리마운트 및 오버레이 `z-[10000]` + `WorkspacePage`·동기화 훅·`WorldMap` 소유자 검증 및 즉시 리셋(타인 노출 `0건`, 유저 A 백업 무손상).<br>**`SEC-02` 완료**: `signOut()` 시 비민감 UI 설정 제외 전량 캐시 삭제, 미저장 원고 로그아웃 확인 모달에 `"로그아웃 시 브라우저 임시 원고도 함께 삭제됩니다."` 안내 반영(취소 시 보존 · 확인 시 삭제 실 Chrome 실증), `ProtectedRoute` `lastAuthenticatedUserId` 단일 프로젝트 스코프 제한, 전역 키 2종 `userId` 스코핑 완료. 동일 계정 `401` 복구 회귀 무손상 유지. |
| **Phase 3: 저장소 오염 · 용량 초과 · 민감정보 노출** | CONDITIONAL | **PASS** | **`SEC-03` + 잔여 정리 완료**: `src/` 내 raw `localStorage.*` 호출 **`0건`**(`safeStorage.ts` 단일 래퍼 통일). `WorldMap` `hydratedWorldMapRef`·`safeParseJson`·`characterPositions.trail` 심층 검증·`writeLocalOrWarn`, `RelationsMap` 원자적 `owner+dirty` 상태, `ProtectedRoute` `[null, valid]` 가드, `WorkspacePage` `loadNodes`/`sanitizeChronologyConfig`, `useEpisodeSnapshots` 임계치 클램핑, `useEditorFormat` `data:` 스킴 검증 완료. `dist/` 스캔 `SOURCEMAPS=0`, `SECRET_HITS=0`. |

---

## 2. 보안 영역별 최종 점검 매트릭스

| ID | 위협 분류 | 대상 파일 / 테이블 | 검증 방법 | 결과 | 근거 |
|:---:|:---|:---|:---|:---:|:---|
| **M-01** | Stored / Hydrated XSS | `src/lib/htmlSanitizer.ts`, `legacyHtmlNormalizer.ts`, `WritingSpace.tsx` | 정적 감사 + 실 Chrome (`dist/`) | **PASS** | `DOMPurify 3.5.1` 이중 살균. 실 Chrome `E2E_REGRESSION_XSS_AND_SAME_USER_401`: `xssFlag: null`, `badDomCount: 0`. |
| **M-02** | External Paste XSS | `createEditorExtensions.ts` | 정적 감사 + 실 Chrome | **PASS** | `transformPastedHTML` 강제 살균, `Link` `isAllowedUri: /^(?:https?:|mailto:)/i`. |
| **M-03** | Snapshot Diff XSS | `DiffViewPane.tsx` | 정적 감사 + 실 Chrome | **PASS** | `sanitizeEditorHtml` 선살균 후 주입. |
| **M-04** | Local Import XSS / `<head>` 누출 / DoS | `LocalImportModal.tsx`, `EpisodeSidebar.tsx` | 정적 감사 + 실 Chrome | **PASS** | 단일 5MB·100개·총 15MB 상한, `.html` `DOMParser` + 살균, 평문 이스케이프. |
| **M-05** | Export (DOCX/MD/TXT/ZIP) · Zip Slip | `exportDocumentUtils.ts` | 정적 감사 | **PASS** | 전 경로 `sanitizeEditorHtml` + `sanitizeZipPathSegment`. |
| **M-06** | 에디터 · 병합 패널 DOM 싱크 | `MainEditorCanvas.tsx`, `EpisodeDiffMergePanel.tsx` | 정적 감사 + 실 Chrome | **PASS** | `EpisodeDiffMergePanel` `onDrop={e => e.preventDefault()}` 차단 실증. |
| **M-07** | 동일 계정 세션 만료(`401`) 미저장 원고 보호 | `AuthContext.tsx`, `ProtectedRoute.tsx`, `useEpisodesSync.ts` | 정적 감사 + 실 Chrome (`E2E_REGRESSION_XSS_AND_SAME_USER_401`) | **PASS** | `copiedOwnIncludesEdit: true`, `preservedOwnEdit: true`, `overlayGone: true`. |
| **M-08** | 교차 계정 세션 복구 격리 (`SEC-01`) | `AuthContext.tsx`, `ProtectedRoute.tsx`, `safeStorage.ts`, `WorkspacePage.tsx`, 3대 동기화 훅, `WorldMap.tsx` | 정적 감사 + 실 Chrome (`E2E_SEC01_CROSS_ACCOUNT_RECOVERY`) | **PASS** | `seesUserB: true`, `leakedUserA: false`, `userABackupIntact: true`, `pageErrors: []`. |
| **M-09** | 로그아웃 캐시 정리 · 미저장 경고 모달 · 타 계정 원고 추출 차단 (`SEC-02`) | `safeStorage.ts`, `AuthContext.tsx`, `WorkspacePage.tsx:808-837`, `ProtectedRoute.tsx`, `TagComboPanel.tsx`, `RelationsMap.tsx` | 정적 감사 + 실 Chrome (`E2E_LOGOUT_UNSAVED_MODAL`, `E2E_SEC02_CLIPBOARD_AND_GLOBAL_KEYS`) | **PASS** | 확인 모달 `"로그아웃 시 브라우저 임시 원고도 함께 삭제됩니다."` 노출·취소 보존·확인 시 `remainingDataKeys: []`, `uiPrefsPreserved: true`. 대시보드 만료 복사 `copiedText: null`, 전역 키 2종 격리 `leakedUserA: false`. |
| **M-10** | Supabase 11개 테이블 RLS · 최소 권한 · 보조 FK 소속 검증 (`SEC-05`) | 라이브 DB(`azeukbbjzijetykdmqdy`): 10개 도메인 테이블 + `ai_rate_limits` + `private.episode_belongs_to_user_project` | 마이그레이션 적용 + 카탈로그 + Advisors + 롤백 17케이스 실동작 검증 + 실 Chrome (`E2E_SEC05_PARENT_ORDER_BATCH_UPSERT`) | **PASS** | 11/11 `rls_enabled: true`, `anon` 권한 0건, DB Security Advisor 경고 0건. 라이브 롤백 테스트 12/12 `SEC-05` 케이스 PASS(nullable `NULL` 허용, 동일 프로젝트 허용, 타 프로젝트·자기참조 INSERT/UPDATE `42501` 차단). `useEpisodesSync` 부모 우선 2-Wave 배치 업서트 실 Chrome 실증. |
| **M-11** | Edge Functions 인증 · CORS · 영속 레이트 리밋 · 프롬프트 경계 (`SEC-04`) | `supabase/functions/_shared/aiChain.ts`, `ai-character-extract` **v10**, `ai-naming` **v10**, `public.ai_rate_limits`, `public.consume_ai_rate_limit` | 라이브 v10 배포 + 롤백 RPC 5케이스 검증 + 라이브 HTTP 프로브 | **PASS** | 두 함수 모두 `ACTIVE` · `version: 10` · `verify_jwt: true`. 라이브 롤백 RPC 5/5 PASS(분당/일일 한도 차단·거부 시 역카운터 미증가·`authenticated` 호출 `42501` 차단). 라이브 HTTP 프로브: 허용 오리진 `204`+ACAO, 비허용 오리진 `204`+ACAO 미부여, 무인증 POST `401`. *(정식 출시 직전 `localhost` CORS 분리만 최후 단계 체크리스트로 유예)* |
| **M-12** | `localStorage` 손상 데이터 복구 (`SEC-03`) | `ProtectedRoute.tsx`, `WorkspacePage.tsx`, `WorldMap.tsx`, `useEpisodeSnapshots.ts`, `useEditorFormat.ts`, 보조 모듈 5종 | 정적 감사 + 실 Chrome (`E2E_SEC03_WORLDMAP_QUOTA_CORRUPT_AND_NULL_COPY`) | **PASS** | 깨진 JSON/`trail` + `[null, valid]` + `wordsThreshold: 0` + `https://evil.example` 폰트 주입 시 `hasErrorBoundary: false`, `evilFontRequests: 0`, `episodeVersionInserts: 0`, `t4CopiedText` 정상 복구. |
| **M-13** | `QuotaExceededError` 내성 및 `localStorage` 래퍼 단일화 (`SEC-03`) | `src/lib/safeStorage.ts`, `WorldMap.tsx`, `WritingSpace.tsx`, `useEpisodes.ts` 등 `src/**` 전역 | 전역 스캔 + 실 Chrome | **PASS** | `src/` 내 `safeStorage.ts` 외 raw `localStorage.*` 호출 **`0건`** (`WritingSpace.tsx` 3건·`useEpisodes.ts` 1건 추가 정리 완료). `WorldMap` Quota 유발 시 `hasErrorBoundary: false`, `pageErrors: []`. |
| **M-14** | 민감정보 노출 · 빌드 무결성 | `src/**`, `dist/**` | 재빌드 + 정규식 스캔 | **PASS** | `npx tsc -b` **0 에러**, `npm run lint` (`oxlint`, 94 files) **0 warnings / 0 errors**, `npm run build` **성공** (`2.01s`, `>500 kB` 경고 0건), `SOURCEMAPS=0`, `SECRET_HITS=0`. |

---

## 3. 항목별 최종 조치 내역 (`SEC-01` ~ `SEC-05`)

| ID | 심각도 | 조치 상태 | 수정 파일 / DB 마이그레이션 | 변경 요약 | 부작용 / 회귀 점검 |
|:---:|:---:|:---:|:---|:---|:---|
| **SEC-01** | **Critical** | **완료 (PASS)** | `AuthContext.tsx`, `ProtectedRoute.tsx`, `safeStorage.ts`, `WorkspacePage.tsx`, `useEpisodesSync.ts`, `useArchivesSync.ts`, `useForeshadowingsSync.ts`, `WorldMap.tsx`, `types.ts` | 타 계정 전환 감지(`accountSwitchCount`), `Fragment key` 강제 리마운트 및 오버레이 `z-[10000]`, `novelflow_project_owners` 소유자 검증 + 인메모리 미러, 5개 도메인 즉시 리셋. | 동일 계정 `401` 복구는 `accountSwitchCount` 미증가로 에디터·미저장 원고 100% 보존 실증. |
| **SEC-02** | **Major** | **완료 (PASS)** | `safeStorage.ts`, `AuthContext.tsx`, `WorkspacePage.tsx`, `Header.tsx`, `ProtectedRoute.tsx`, `TagComboPanel.tsx`, `RelationsMap.tsx` | `signOut()` 시 화이트리스트 UI 설정 제외 전량 캐시 삭제, 미저장 원고 로그아웃 확인 모달에 `"로그아웃 시 브라우저 임시 원고도 함께 삭제됩니다."` 안내 추가(활성 작품 외 프로젝트 목록·타 프로젝트·랜딩 `Header` 로그아웃 시에도 `hasUnsavedLocalDraftsForUser` 검사로 무경고 유실 차단), `ProtectedRoute` 단일 프로젝트 스코프 제한, 전역 키 2종 `userId` 스코핑. | 모달 `취소` 시 로그아웃 중단 및 임시 원고 유지, `확인` 시 데이터 키 0건·UI 설정 보존(활성 작품·프로젝트 목록·랜딩 헤더 전 경로) 실증. |
| **SEC-03** | **Minor** *(+ `WorldMap` 크래시)* | **완료 (PASS)** | `WorldMap.tsx`, `RelationsMap.tsx`, `ProtectedRoute.tsx`, `WorkspacePage.tsx`, `WritingSpace.tsx`, `useEpisodes.ts`, `useEpisodeSnapshots.ts`, `useEditorFormat.ts`, `EpisodeDiffMergePanel.tsx`, `TagComboPanel.tsx`, `ArchiveManager.tsx`, `namingUtils.ts`, `characterHistoryAiService.ts` | `WorldMap` `hydratedWorldMapRef`·`trail` 심층 검증·`writeLocalOrWarn`, `RelationsMap` 원자적 `owner+dirty` 상태, null/shape/임계치/`data:` 스킴/`onDrop` 방어, 잔여 raw `localStorage.getItem` 4건까지 `safeGetItem` 전환(`src/` raw 호출 `0건`). | `WorldMap` 첫 편집 저장·`RelationsMap` 커스텀 템플릿 무덮어쓰기·`ErrorBoundary: 0` 실증. |
| **SEC-04** | **Minor** | **완료 (PASS)** *(CORS 분리 최후 단계 체크리스트화)* | DB `sec04_persistent_ai_rate_limits` (`20261228121026`), `supabase/functions/_shared/aiChain.ts`, `ai-character-extract` **v10**, `ai-naming` **v10** | `public.ai_rate_limits`(RLS ON, `anon`/`authenticated` 직접 권한 회수) + `public.consume_ai_rate_limit`(`SECURITY INVOKER`, `service_role` 전용, 분당 15회 + 일일 통합 200회, `advisory_xact_lock`) 구축 및 프롬프트 경계 태그 포함 Edge Function 2종 v10 배포. | DB 장애 시 인메모리 폴백 내장, 라이브 롤백 RPC 5/5 + HTTP 프로브 PASS, Security Advisor 경고 0건. |
| **SEC-05** | **Minor** *(Defense-in-Depth)* | **완료 (PASS)** | DB `sec05_secondary_fk_same_project_rls` (`20261228121004`), `sec05_fix_episodes_rls_self_recursion` (`20261228121151`), `src/hooks/useEpisodesSync.ts` | `character_history_logs(character_id, episode_id)`, `nodes(archive_item_id)`, `episodes(parent_id)` 동일 프로젝트 `WITH CHECK` 강제 + 비노출 `private.episode_belongs_to_user_project` 헬퍼로 `42P17` 자기참조 재귀 차단 + 클라이언트 `upsertEpisodesInParentOrder` 부모 우선 배치 업서트 및 `sanitizeParentIdForDb` 자기참조/비UUID 정제 적용. | 기존 행 위반 `0건` 사전 확인, 롤백 테스트 PASS(nullable `NULL` 허용, 교차/자기참조 INSERT·UPDATE `42501` 차단), 2-Wave 폴더+하위 회차 업서트 및 자기참조 정제 실 Chrome 실증. |

---

## 4. 정식 배포 직전 최후 단계 체크리스트 (문서화 유예 항목)

> 아래 항목은 `Coding_Rules.md`의 **외부 설정 최후 수행 규정** 및 사용자 승인 정책에 따라 앱 내부 점검 완료 후 최후 배포 단계에서 수행합니다.

1. **Edge Function `localhost` CORS 오리진 분리 (`SEC-04` 후속)**:
   - 현재 `supabase/functions/_shared/aiChain.ts`의 `DEFAULT_ALLOWED_ORIGINS`에 개발용 `http://localhost:5173`, `http://127.0.0.1:5173`이 유지되어 있음.
   - 정식 프로덕션 출시 직전 `DEFAULT_ALLOWED_ORIGINS`에서 `localhost`/`127.0.0.1`을 제거하고, 필요 시 개발용 환경의 `ALLOWED_ORIGINS` 시크릿으로 분리한 뒤 `ai-naming`·`ai-character-extract`를 재배포할 것.
2. **외부 콘솔 설정 (기존 최후 단계 범위)**:
   - Supabase Auth `Enable Email provider` OFF, Redirect URLs 등록, Google/Kakao OAuth 프로덕션 게시, Vercel 환경변수 및 보안 헤더 확인.
   - *(참고: 로컬 `supabase/migrations/` 디렉터리는 사용자 결정에 따라 생성하지 않고 라이브 Supabase 마이그레이션 히스토리 기준으로 관리함; `Documents/system_architecture.md`는 Edge Functions `v10` 기준으로 동기화 완료)*

---

## 5. 최종 재검증 실측 증빙 (2026-12-28)

### 5-1. 정적 · 빌드 · 번들 · 저장소 래퍼 스캔
- `npx tsc -b`: **0 에러** (`TSC=0`)
- `npm run lint` (`oxlint`, 94 files / 103 rules): **Found 0 warnings and 0 errors** (`LINT=0`)
- `npm run build`: **성공** (`built in 2.03s`, `>500 kB` 경고 `0건`, `WorkspacePage-Cb0GJA-8.js` `298.90 kB`, `BUILD=0`)
- `dist/` 번들 스캔: **`SOURCEMAPS=0`**, **`SECRET_HITS=0`**
- `src/` raw `localStorage.*` 스캔(`safeStorage.ts` 제외): **`0건`**
- 로컬 `supabase/migrations/` 부재 확인: **`False`** (미생성 유지)

### 5-2. 라이브 Supabase DB · Advisors · Edge Functions v10 실측
- **마이그레이션 15건 정상 기록**: `...20261228121004` (`sec05_secondary_fk_same_project_rls`), `20261228121026` (`sec04_persistent_ai_rate_limits`), `20261228121151` (`sec05_fix_episodes_rls_self_recursion`).
- **Supabase Security Advisor**: DB 보안 경고 **`0건`** *(외부 Auth `auth_leaked_password_protection` 1건만 기존과 동일하게 존재 — 앱은 소셜 OAuth 전용)*.
- **Supabase Performance Advisor**: 신규 경고 **`0건`** *(기존 `unused_index` INFO 3건 변동 없음)*.
- **자동 `ROLLBACK` 17개 라이브 SQL 테스트 (`__ROLLBACK_VERIFIED__`, 잔여 테스트 행 `rate_limit_rows=0`, `test_proj_rows=0`)**:
  - `SEC-04` (5/5 PASS): `sec04_min_1`, `sec04_min_2`, `sec04_min_3_blocked` (`type=minute`, `day=2` 미증가), `sec04_day_blocked` (`type=day`, `min=0` 미증가), `sec04_auth_rpc_denied` (`42501`).
  - `SEC-05` (12/12 PASS): `sec05_nodes_null_fk`, `sec05_nodes_same_proj_fk`, `sec05_nodes_cross_proj_rejected` (`42501`), `sec05_episodes_same_parent`, `sec05_episodes_self_parent_rejected` (`42501`), `sec05_episodes_cross_parent_rejected` (`42501`), `sec05_chl_null_ep`, `sec05_chl_same_proj`, `sec05_chl_cross_char_rejected` (`42501`), `sec05_chl_cross_ep_rejected` (`42501`), `sec05_episodes_update_cross_rejected` (`42501`), `sec05_episodes_valid_update`.
- **라이브 Edge Functions v10 (`ai-naming` v10, `ai-character-extract` v10 — `ACTIVE`, `verify_jwt: true`) HTTP 프로브**:
  - `OPTIONS` (`https://noteandname.vercel.app`): `204`, `Access-Control-Allow-Origin: https://noteandname.vercel.app`
  - `OPTIONS` (`https://evil.example.com`): `204`, `Access-Control-Allow-Origin: null` (차단)
  - `POST` (무인증): `401` (차단)

### 5-3. 실 Chrome (Playwright, `dist/` `vite preview`, `**/*.supabase.co/**` 100% 모킹) 최종 E2E 스위트
- **`E2E_LOGOUT_UNSAVED_MODAL` / `E2E_LOGOUT_PROJECT_LIST_DIRTY_DRAFT` / `E2E_LOGOUT_LANDING_HEADER_DIRTY_DRAFT`**: 활성 작품 편집 중·프로젝트 목록(`selectedProject === null`)·랜딩 헤더(`/`) 전 경로에서 미저장 임시 원고 존재 시 `"로그아웃 시 브라우저 임시 원고도 함께 삭제됩니다."` 노출, 취소 시 세션·로컬 초안 보존, 확인 시 `remainingDataKeys: []`, `uiPrefsPreserved: true`, `pageErrors: []` (**PASS**)
- **`E2E_SEC01_CROSS_ACCOUNT_RECOVERY`**: `seesUserB: true`, `leakedUserA: false`, `userABackupIntact: true`, `pageErrors: []` (**PASS**)
- **`E2E_SEC02_CLIPBOARD_AND_GLOBAL_KEYS`**: `proseCount: 0`, `copiedText: null`, `leakedUserA: false`, `pageErrors: []` (**PASS**)
- **`E2E_SEC03_WORLDMAP_QUOTA_CORRUPT_AND_NULL_COPY`**: `hasErrorBoundary: false`, `evilFontRequests: 0`, `episodeVersionInserts: 0`, `t4CopiedText: "[정상 원고]\n\nVALID_MANUSCRIPT_BODY"`, `pageErrors: []` (**PASS**)
- **`E2E_SEC05_PARENT_ORDER_AND_SELF_PARENT_SANITIZE`**: Wave 0 `[FOLDER_ID, SELF_PARENT_ID(parent_id=null), BAD_UUID_ID(parent_id=null)]` → Wave 1 `[CHILD_ID(parent_id=FOLDER_ID)]`, `parentBeforeChild: true`, `selfParentSanitized: true`, `badUuidSanitized: true`, `pageErrors: []` (**PASS**)
- **`E2E_REGRESSION_XSS_AND_SAME_USER_401`**: `xssFlag: null`, `badDomCount: 0`, `copiedOwnIncludesEdit: true`, `preservedOwnEdit: true`, `overlayGone: true`, `pageErrors: []` (**PASS**)
