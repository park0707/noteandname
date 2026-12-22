# 집필실 배포 전 QA 1/6세션 리포트 — 정적 무결성 · 빌드/번들 · 보안 · 라이브 인프라 게이트

- **수행 일시**: 2026-12-22 15:08 KST
- **담당 역할**: 시니어 DevSecOps & QA 엔지니어 (Read-Only 감사)
- **대상 QA ID**: `C-01`, `A-14`, `A-15`, `C-08`
- **기준선 문서**: `Documents/Coding_Rules.md`, `Documents/system_architecture.md`, `Documents/작업 로그/2026-12-22/작업 로그.md`
- **코드 변경 여부**: **없음 (Read-Only 준수 — 본 리포트 파일 외 생성/수정/삭제 0건)**
- **대상 라이브 프로젝트**: Supabase `novelflow` (`ref: azeukbbjzijetykdmqdy`, `ap-northeast-2`, `ACTIVE_HEALTHY`, Postgres `17.12.0.002`)

---

## 0. 게이트 최종 판정

> **판정: `PASS` (배포 1차 게이트 통과 — Blocker 0건)**

| 필수 통과 기준 | 기준값 | 실측 결과 | 충족 |
|:---|:---|:---|:---:|
| Blocker 결함 | 0건 | **0건** | PASS |
| `npx tsc -b` | 0 에러 | **0 에러** (`exit 0`) | PASS |
| `npm run lint` (`oxlint`) | 0 에러 · 0 경고 | **0 warnings, 0 errors** (86 files, 103 rules, 239ms) | PASS |
| RLS 활성화 | 9/9 테이블 | **9/9 테이블 활성** (`rowsecurity = true`), 소유자 정책 **36/36**, `USING (true)` **0건** | PASS |
| 비밀키 노출 | 0건 | `src/` **0건**, `dist/assets/*.js` **0건**, `.env` git 미추적 확인 | PASS |

비차단 `WARN`/`INFO` 항목(번들 `>500 kB` 경고 2건, `WorldMap.tsx` 잔존 이모지, `archive_settings`/`archives` 최소 권한 정리, Supabase Security Advisor `auth_leaked_password_protection`, 과거 Git 이력 `.env` 커밋 점검)은 아래 결함 목록 및 권고 사항에 기록했습니다.

---

## 1. 항목별 실측 결과표

### 1-1. 컴파일 · 린트 · 빌드 (`C-01`)

| 점검 항목 | 판정 | 실측 수치 / 증빙 |
|:---|:---:|:---|
| `npx tsc -b` | **PASS** | `TSC_EXIT=0`, 출력 에러 0건 |
| `npm run lint` (`oxlint`) | **PASS** | `LINT_EXIT=0`, `Found 0 warnings and 0 errors. Finished in 239ms on 86 files with 103 rules using 12 threads.` |
| `npm run build` (`vite build`) | **WARN** | `BUILD_EXIT=0`, `✓ 515 modules transformed.`, `✓ built in 637ms`. 기능적 성공이나 `>500 kB` 경고 발생(아래 3절 상세) |
| 동적 청크 분리: `fflate` | **PASS** | `dist/assets/browser-DVxIcSJ7.js` (`33.02 kB │ gzip: 12.76 kB`) — `exportDocumentUtils.ts:352` 동적 `import('fflate')`, `index-*.js` 미혼입 확인 |
| 동적 청크 분리: `@sentry/browser` | **PASS** | `dist/assets/prod-Y-sQI2Yz.js` (`437.43 kB │ gzip: 147.01 kB`) — `errorReporter.ts:52` 동적 `import('@sentry/browser')`, `index-*.js`에는 `__vite__mapDeps` 목록 참조만 존재 |
| 동적 청크 분리: `docx` | **PASS** | `dist/assets/dist-C2QgftBm.js` (`299.66 kB │ gzip: 89.36 kB`) — `exportDocumentUtils.ts:421` 동적 `import('docx')`, `index-*.js` 미혼입 확인 |
| 동적 청크 분리: `turndown` | **PASS** | `dist/assets/turndown.browser.es-DIQ43JsP.js` (`10.80 kB │ gzip: 4.14 kB`) — `exportDocumentUtils.ts:82` 동적 `import('turndown')`, `index-*.js` 미혼입 확인 |

#### 전체 빌드 산출물 주요 청크 (`vite v8.1.0`)

| 청크 파일 | 원본 크기 | gzip 크기 | 비고 |
|:---|---:|---:|:---|
| `dist/assets/index--B0ceTCG.js` | **519.45 kB** | 152.67 kB | **`>500 kB` 경고** (`react-dom`, `supabase-js`, `errorReporter` 어댑터) |
| `dist/assets/WorkspacePage-IsqDlblm.js` | **503.17 kB** | 139.26 kB | **`>500 kB` 경고** (집필실·사이드바·모달 코어) |
| `dist/assets/prod-Y-sQI2Yz.js` | 437.43 kB | 147.01 kB | `@sentry/browser` (DSN 설정+에러 시에만 동적 로드) |
| `dist/assets/useCharacterEntityHighlights-CLWi1jTl.js` | 359.45 kB | 114.63 kB | TipTap/ProseMirror + DOMPurify 공유 청크 |
| `dist/assets/dist-C2QgftBm.js` | 299.66 kB | 89.36 kB | `docx` (내보내기 시 동적 로드) |
| `dist/assets/RelationsMap-DYF3q4nC.js` | 234.30 kB | 71.78 kB | `@xyflow/react` 지연 로드 |
| `dist/assets/WorldMap-Hv9nAgzO.js` | 198.82 kB | 44.09 kB | 세계관 지도 지연 로드 |
| `dist/assets/ArchiveManager-DEZORbPO.js` | 68.73 kB | 16.13 kB | 아카이브 지연 로드 |
| `dist/assets/NamingEngineHub-Dv0z57jY.js` | 46.51 kB | 15.61 kB | 작명 허브 지연 로드 |
| `dist/assets/browser-DVxIcSJ7.js` | 33.02 kB | 12.76 kB | `fflate` (ZIP 백업 시 동적 로드) |
| `dist/assets/InfoPage-DACpWGsy.js` | 30.77 kB | 8.07 kB | 약관/라이선스 지연 로드 |
| `dist/assets/turndown.browser.es-DIQ43JsP.js` | 10.80 kB | 4.14 kB | `turndown` (MD 내보내기 시 동적 로드) |
| `dist/assets/LoginPage-Cb9HqBPD.js` | 5.57 kB | 2.50 kB | 소셜 로그인 페이지 지연 로드 |
| `dist/assets/index-PcxlOa_Z.css` | 159.24 kB | 24.63 kB | 전역 CSS |
| `dist/assets/RelationsMap-DLioOiRN.css` | 15.41 kB | 2.56 kB | React Flow CSS |

> 참고: `index--B0ceTCG.js` 내부 문자열 검사 결과 `tiptap`, `DOMPurify`, `fflate`, `docx`, `Turndown`, `xyflow`, `lucide`, `recharts` 본체는 모두 미포함 확인됨. `index--B0ceTCG.js`에 검출된 `ProseMirror`는 `src/components/ProtectedRoute.tsx:40`의 `document.querySelectorAll('.ProseMirror')` 문자열이며, `captureException`은 `src/lib/errorReporter.ts:106`의 동적 로드 후 메서드 호출부임. `WorkspacePage-IsqDlblm.js`에서 `fflate`/`docx`/`turndown` 문자열이 잡힌 것은 `exportDocumentUtils.ts` 내 동적 `import()` 경로·파일명 문자열 때문임.

---

### 1-2. 비밀키 · 레거시 · 코딩 규칙 전수 스캔 (`C-01`)

| 점검 항목 | 판정 | 실측 결과 |
|:---|:---:|:---|
| `.env` git 미추적 확인 | **PASS** | `git status -s` 클린, `git ls-files "*env*"` 0건, `.gitignore:27-28`에 `.env` / `.env.local` 등재, `git check-ignore -v .env .env.local` 일치. 로컬 `.env` 존재 키명: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (2종만 존재, AI 비밀키 없음) |
| Git 과거 이력 `.env` 추적 이력 | **INFO** | `git log --all --full-history -- .env .env.local` 결과 2개 커밋 존재(`c9d5c48` 2026-06-30 추가 → `acfa025` 2026-07-12 `.env 제거`). 현재 HEAD 미추적 상태이나 과거 커밋 시점 키 로테이션 여부 확인 권장(Read-Only 원칙에 따라 구커밋 `.env` 본문은 미열람) |
| `dist/assets/*.js` 비밀키 스캔 (`AIza`, `gsk_`, `service_role`, `GEMINI_API_KEY`) | **PASS** | `SECRET_COUNT=0` |
| `src/` 비밀키 스캔 (`AIza`, `gsk_`, `service_role`, `GEMINI_API_KEY`) | **PASS** | `0건` |
| `supabase/` 구 키 참조 (`GEMINI_API_KEY2`, `GROQ_API_KEY`, `groq`) | **PASS** | `0건` |
| `src/` 금지 패턴: `execCommand` | **PASS** | `0건` |
| `src/` 금지 패턴: `CSS.highlights` | **PASS** | `0건` |
| `src/` 금지 패턴: `::highlight` | **PASS** | `0건` |
| `src/` 금지 패턴: `SignupPage` | **PASS** | `0건` |
| `src/` 금지 패턴: `signInWithPassword` | **PASS** | `0건` |
| `src/` 금지 패턴: `auth.signUp` | **PASS** | `0건` |
| `src/` 금지 패턴: `/signup` | **PASS** | `1건` — `src/App.tsx:124` (`{ path: '/signup', element: <Navigate to="/login" replace /> }` 의도된 리다이렉트) |
| `src/` 금지 패턴: `테스트용` | **PASS** | `0건` |
| `src/` 금지 패턴: `useRef<Map` | **PASS** | `0건` |
| `src/` UI 텍스트 이모지 (`☀️\|🌙\|🖼️\|🗺️\|📍`) | **WARN** | **7건** — 전부 `src/components/workspace/WorldMap.tsx` (`📍` UI/런타임 5건 + 주석 2건). 집필실(`WritingSpace`) 영역 0건 |
| 추가 이모지/화살표 참고 스캔 (`⚠️\|📧\|➔\|...`) | **INFO** | `WorldMap.tsx:7843` (`<span>⚠️</span>`), `WorldMap.tsx:3288,3292,3297` (`➔` 주석 3건), `InfoPage.tsx:296` (`⚠️`), `InfoPage.tsx:345` (`📧`) |
| `src/pages/InfoPage.tsx` 오픈소스 라이선스 고지 (`#opensource`) | **PASS** | 필수 8종 + 폰트 라이선스 전량 등재 확인: `TipTap v3 & ProseMirror` (MIT, L489), `docx` (MIT, L495), `Turndown` (MIT, L501), `DOMPurify` (Apache-2.0 / MPL-2.0, L477), `fflate` (MIT, L507), `@sentry/browser` (MIT, L513), `Lucide React` (ISC, L441), `@xyflow/react` (MIT, L453), `SIL OFL 1.1` (L376, L382, L400, L406, L472) |

---

### 1-3. 보안 설정 · env 방어 · Sentry 무해성 (`A-15`, `C-08`)

| 점검 항목 | 판정 | 실측 증빙 |
|:---|:---:|:---|
| `vercel.json` 4종 보안 HTTP 헤더 | **PASS** | `source: "/(.*)"` 적용 — `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()` (L2-24) |
| `vercel.json` SPA `rewrites` | **PASS** | `source: "/(.*)"`, `destination: "/"` 정상 유지 (L25-30) |
| `src/lib/supabase.ts` env 누락/형식 오류 방어 | **PASS** | `isValidHttpUrl`로 `http:`/`https:` 검증(L6-14), `missingSupabaseEnvKeys`·`isSupabaseConfigured` 산출(L18-25), 미설정 시 `https://placeholder.invalid` 폴백 + `persistSession: false`, `autoRefreshToken: false`, `detectSessionInUrl: false`(L36-48) |
| `src/App.tsx` env 오류 시 WSOD 방어 | **PASS** | `!isSupabaseConfigured` 분기(L144-199)에서 `AuthProvider` 미마운트 상태로 `role="alert"` 설정 오류 안내 화면 렌더링 및 다시 시도 버튼 제공 |
| `src/lib/errorReporter.ts` Sentry 무해성 | **PASS** | `VITE_SENTRY_DSN` 미설정 시 L100 `if (!dsn) return;` 조기 종료 → `import('@sentry/browser')`(L52) 미실행·네트워크 0요청. 설정 시에도 `tracesSampleRate: 0`, `maxBreadcrumbs: 0`, `beforeSend`에서 `request.url`(쿼리/해시 제거)·`query_string`·`cookies`·`headers`·`breadcrumbs`·`user` 삭제 스크러빙 확인(L54-71) |
| `src/components/ErrorBoundary.tsx` 연동 | **PASS** | `componentDidCatch`(L32-39)에서 `void reportBoundaryError(...)` 비동기 안전 호출, 내부 오류는 `try/catch`로 격리되어 복구 UI 무해 |

---

### 1-4. 라이브 Supabase DB · RLS · Edge Functions (`A-14`, `C-08`)

#### (1) DB 테이블 RLS & 소유자 정책 (9개 테이블 · 36개 정책)

| 테이블 | `rowsecurity` | 정책 수 (`SELECT`/`INSERT`/`UPDATE`/`DELETE`) | `USING (true)` / `WITH CHECK (true)` | UPDATE `WITH CHECK` 누락 | `anon` 권한 | `authenticated` 권한 | 판정 |
|:---|:---:|:---:|:---:|:---:|:---:|:---|:---:|
| `projects` | `true` | 4 | 0 | 0 | 없음 | `DELETE, INSERT, SELECT, UPDATE` | **PASS** |
| `episodes` | `true` | 4 | 0 | 0 | 없음 | `DELETE, INSERT, SELECT, UPDATE` | **PASS** |
| `episode_versions` | `true` | 4 | 0 | 0 | 없음 | `DELETE, INSERT, SELECT, UPDATE` | **PASS** |
| `foreshadowings` | `true` | 4 | 0 | 0 | 없음 | `DELETE, INSERT, SELECT, UPDATE` | **PASS** |
| `character_history_logs` | `true` | 4 | 0 | 0 | 없음 | `DELETE, INSERT, SELECT, UPDATE` | **PASS** |
| `archives` | `true` | 4 | 0 | 0 | 없음 | `DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE` | **WARN** |
| `archive_settings` | `true` | 4 | 0 | 0 | 없음 | `DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE` | **WARN** |
| `nodes` | `true` | 4 | 0 | 0 | 없음 | `DELETE, INSERT, SELECT, UPDATE` | **PASS** |
| `relations` | `true` | 4 | 0 | 0 | 없음 | `DELETE, INSERT, SELECT, UPDATE` | **PASS** |

- 집계 확인: `TOTAL_POLICIES=36`, `USING_TRUE_COUNT=0`, `UPDATE_NO_WITH_CHECK=0`, `NON_AUTHENTICATED_ROLE=0`. 모든 정책이 `TO authenticated` 및 `(SELECT auth.uid() AS uid)` initPlan 서브쿼리 패턴으로 작성됨.

#### (2) Supabase Advisors (`get_advisors`)

| 구분 | 레벨 | 항목 | 실측 내용 및 분석 |
|:---|:---:|:---|:---|
| Security | **WARN** | `auth_leaked_password_protection` | HaveIBeenPwned 유출 비밀번호 차단 비활성화. **실질 영향 낮음**: QA-19로 이메일/비밀번호 로그인 폐기(Google/Kakao OAuth 전용). 단, Supabase 대시보드 `Enable Email provider` OFF 수동 확인 필수. [조치 문서](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection) |
| Performance | **INFO** | `unused_index` (3건) | `nodes_project_id_idx`, `nodes_archive_item_id_idx`, `foreshadowings_project_id_idx` 미사용 감지. 출시 전/소규모 데이터 단계 정상 현상이며 RLS 조인·FK 조회 성능용으로 유지 권장. [조치 문서](https://supabase.com/docs/guides/database/database-linter?lint=0005_unused_index) |

#### (3) Edge Functions (`ai-naming`, `ai-character-extract`)

| 점검 항목 | `ai-naming` | `ai-character-extract` | 판정 |
|:---|:---|:---|:---:|
| 상태 / 버전 / JWT 검증 | `ACTIVE` / `v7` / `verify_jwt: true` | `ACTIVE` / `v7` / `verify_jwt: true` | **PASS** |
| 서버 이중 인증 및 키 정책 | `_shared/aiChain.ts`: `auth.getUser(token)`, `GEMINI_API_KEY` 단일 키(`gemini-3.5-flash-lite → gemini-3.8-flash`), `rateLimitBuckets` `15/60s` | 동일 `_shared/aiChain.ts` 공유 | **PASS** |
| 비인증 `POST` 실측 응답 | `HTTP 401 Unauthorized` (`{"code":"UNAUTHORIZED_NO_AUTH_HEADER","message":"Missing authorization header"}`) | `HTTP 401 Unauthorized` (동일) | **PASS** |
| 비허용 오리진 CORS `OPTIONS` (`https://evil.example.com`) | `HTTP 204`, `Access-Control-Allow-Origin` **헤더 없음** (브라우저 차단) | `HTTP 204`, `Access-Control-Allow-Origin` **헤더 없음** | **PASS** |
| 허용 오리진 CORS `OPTIONS` (`https://noteandname.vercel.app`) | `HTTP 204`, `ACAO: https://noteandname.vercel.app` | `HTTP 204`, `ACAO: https://noteandname.vercel.app` | **PASS** |

- 기본 허용 오리진 4종(`supabase/functions/_shared/aiChain.ts:3-8`): `https://noteandname-phj030707s-projects.vercel.app`, `https://noteandname.vercel.app`, `http://localhost:5173`, `http://127.0.0.1:5173` (+ `ALLOWED_ORIGINS` 시크릿 수동 확장).
- 참고: 비인증 401 응답 시 Supabase Gateway 레벨에서 `ACAO: *`가 반환되나 함수 본문 실행 전에 즉시 `401` 차단되므로 데이터·AI 키 노출 없음.

---

## 2. 발견된 결함 및 개선 항목 목록

> **Blocker / High 결함: 0건**

| 심각도 | 파일:라인 / 대상 | 현상 | 재현 방법 | 권장 수정 |
|:---:|:---|:---|:---|:---|
| **WARN (Medium)** | `dist/assets/index--B0ceTCG.js` (`519.45 kB`), `dist/assets/WorkspacePage-IsqDlblm.js` (`503.17 kB`) | `npm run build` 시 Vite 기본 `500 kB` 임계치 초과 경고 발생 | `npm run build` 실행 | 하단 3절 권고 참조 (비차단) |
| **WARN (Low)** | `public.archives`, `public.archive_settings` (Supabase DB Grants) | 다른 7개 테이블과 달리 `authenticated` 역할에 `REFERENCES`, `TRIGGER`, `TRUNCATE` 권한이 잔존함 (`anon`은 0건). PostgREST가 `TRUNCATE`를 HTTP 노출하지 않아 즉각 악용 위험은 낮으나 최소 권한 원칙 불일치 | `information_schema.role_table_grants` 조회 (`grantee = 'authenticated'`) | 추후 마이그레이션으로 `REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.archives, public.archive_settings FROM authenticated;` 실행 |
| **WARN (Low)** | `src/components/workspace/WorldMap.tsx:6466,6967,6991,7636,7644,7680,7736,7843` | 코딩 규칙(텍스트 이모지 UI 금지) 위반 `📍` 7건(UI/런타임 5건 + 주석 2건) 및 `⚠️` 1건(`L7843`) 잔존 | `Select-String -Path src -Pattern '📍\|⚠️'` | 추후 세계관 지도 QA 회차에서 `lucide-react` `MapPin`/`AlertTriangle` 아이콘으로 교체 (`bookmark` 이름 문자열에 `📍` 접두사 삽입부 포함) |
| **WARN (Low)** | Supabase Auth (`auth_leaked_password_protection`) | Security Advisor에서 Leaked Password Protection 비활성 경고 | Supabase MCP `get_advisors(type='security')` | 배포 체크리스트대로 `Enable Email provider` OFF 처리(OAuth 전용 확정 시 실질 위험 해소) 및 필요 시 Pro 플랜에서 기능 활성화 |
| **INFO** | `src/pages/InfoPage.tsx:296,345` | 법률 안내 본문 문단에 `⚠️`(L296), `📧`(L345) 이모지 사용 | 파일 열람 | 선택 사항으로 Lucide `AlertTriangle`/`Mail` 또는 순수 텍스트 표기 통일 |
| **INFO** | Git 이력 `c9d5c48` (2026-06-30) | 과거 커밋에서 `.env`가 일시 추적 후 `acfa025` (2026-07-12)에서 제거됨 | `git log --all --full-history -- .env` | 당시 포함 키가 공개 `anon` 키뿐이었는지 운영자 직접 점검, 민감 키 포함 시 로테이션 확인 |
| **INFO** | `vercel.json` | `Content-Security-Policy` 헤더 미설정 | `vercel.json` 열람 | Google Fonts/Supabase/OAuth 도메인 화이트리스트 정리 후 추후 보강 검토(HSTS는 Vercel HTTPS 기본 제공) |
| **INFO** | Supabase 비활성 프로젝트 `sezykoaupjolnftlqcqk` | `park0707's Project`가 `INACTIVE` 상태로 계정에 공존 | MCP `list_projects` | 혼동 방지를 위해 미사용 프로젝트 여부 확인 후 정리 검토 |

---

## 3. `>500 kB` 번들 경고 현황 및 개선 권고 여부

- **현재 현황**:
  - `index--B0ceTCG.js`: **`519.45 kB` (gzip `152.67 kB`)** — 500 kB 기준 **+19.45 kB (+3.9%)**
  - `WorkspacePage-IsqDlblm.js`: **`503.17 kB` (gzip `139.26 kB`)** — 500 kB 기준 **+3.17 kB (+0.6%)**
  - 대용량 외부 라이브러리(`fflate` 33 kB, `@sentry/browser` 437 kB, `docx` 300 kB, `turndown` 11 kB, `@xyflow/react` 234 kB, `WorldMap` 199 kB, `ArchiveManager` 69 kB)는 **이미 전부 동적 청크 분리가 완료**되어 있음.
- **출시 차단 여부**: **비차단 (출시 가능)**
  - 실 전송(gzip) 크기가 엔트리 `152.67 kB`, 집필실 `139.26 kB`로 상용 SPA 평균 대비 양호하며, 초기 랜딩 페이지(`/`) 방문 시 `WorkspacePage`, `TipTap`, `Sentry`, `docx`, `fflate`, `turndown`은 로드되지 않음.
- **개선 권고**:
  - **출시 전 즉시 수정 불필요** (`chunkSizeWarningLimit` 상향으로 경고를 숨기는 것은 비권장).
  - **출시 후 성능 고도화 회차 권고**: `vite.config.ts`의 Vite 8(Rolldown) `build.rolldownOptions.output.codeSplitting` 옵션으로 `react`/`react-dom`/`react-router-dom` 및 `@supabase/supabase-js` 벤더 청크를 분리하고, `WorkspacePage` 내부의 대형 서브 모달(`LocalImportModal`, `SnapshotHistoryModal`, `CharacterStatusExtractModal` 등)을 조건부 `lazy()` 로드하면 두 청크 모두 `350 kB` 이하로 축소 가능.

---

## 4. 세션 1 게이트 판정 요약

- **판정**: **`PASS`** (세션 2 진행 승인 가능)
- **근거**:
  1. `npx tsc -b` **0 에러**, `npm run lint` **0 에러 · 0 경고**, `npm run build` **성공** 및 4대 선택/내보내기 라이브러리(`fflate`, `@sentry/browser`, `docx`, `turndown`) 완전 동적 분리 검증 완료.
  2. `.env` git 미추적, `src/`·`dist/assets/*.js` 비밀키 **0건**, 레거시/금지 패턴(`execCommand`, `CSS.highlights`, `::highlight`, `SignupPage`, `signInWithPassword`, `auth.signUp`, `테스트용`, `useRef<Map`) **0건**, `InfoPage.tsx` 오픈소스 라이선스 고지 누락 **0건**.
  3. `vercel.json` 4종 보안 헤더·SPA `rewrites`, `supabase.ts`/`App.tsx` env 방어, `errorReporter.ts` Sentry 무해성 확인 완료.
  4. 라이브 `novelflow` DB **9/9 테이블 RLS 활성**, **36개 소유자 정책**, `USING (true)` **0건**, `anon` 권한 **0건**, Edge Functions `ai-naming`/`ai-character-extract` **v7 `ACTIVE` · `verify_jwt: true` · 비인증 401 · 비허용 CORS 차단** 실측 확인 완료.
- **다음 세션(2/6) 인계 메모**:
  - Supabase 대시보드 `Enable Email provider` OFF 및 `Redirect URLs`(`${배포도메인}/app`) 등록 상태는 MCP로 조회되지 않는 운영 설정이므로 수동 확인 리스트에 유지할 것.
  - `WorldMap.tsx` 잔존 `📍`/`⚠️` 이모지와 `archives`/`archive_settings`의 `TRUNCATE/REFERENCES/TRIGGER` 권한 정리는 별도 저위험 개선 백로그로 관리 권장.
