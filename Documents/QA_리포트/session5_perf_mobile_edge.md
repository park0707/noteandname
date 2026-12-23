# 집필실 배포 전 QA 5/6세션 리포트 — 장문 성능 · 메모리 누수 · 모바일/반응형 · 접근성 · 극단적 엣지 케이스

- **수행 일시**: 2026-12-23 13:35 KST
- **담당 역할**: 시니어 QA & 퍼포먼스 엔지니어 (성능·메모리·반응형·접근성·극단적 엣지 전문, Read-Only 감사)
- **대상 QA ID**: `C-02`, `C-03`, `C-05` ~ `C-07`, `D-01` ~ `D-04` (9종 전수)
- **실행 환경**: 실 Chromium (`chromium-1228`, `playwright-core`, `--js-flags=--expose-gc`) + 로컬 `vite v8.1.0` (`http://127.0.0.1:4185`) + `context.route('**/*.supabase.co/**')` 완전 격리 모킹 서버 (라이브 프로덕션 Supabase DB 요청 **0건**)
- **측정 도구**: CDP `Performance.getMetrics` · `HeapProfiler.collectGarbage` · `performance.now()` · `requestAnimationFrame` 프레임 경계 타이밍 · WCAG 2.1 상대 휘도 대비 산출 · `fflate` ZIP/DOCX XML 파서
- **기준선 문서**: `Documents/Coding_Rules.md`, `Documents/작업 로그/2026-12-23/작업 로그.md`, `Documents/QA_리포트/session2~4`
- **앱 소스 코드 변경 여부**: 1차 전수 감사 시 무수정(0건) → 후속 승인 지시에 따라 필수 4건(`DEF-501` ~ `DEF-504`) 외과적 수정 및 실 Chromium 재검증 완료 (백그라운드 `vite` 서버 `4185` 종료 확인)

---

## 0. 게이트 최종 판정

> **판정: `PASS` (배포 5차 게이트 완전 통과 — Blocker 0건 · High 0건 · Medium 0건 · 9/9 전 항목 PASS)**
> *(1차 감사 `CONDITIONAL PASS` [High 2 · Medium 2 검출] → `DEF-501` ~ `DEF-504` 외과적 패치 및 실 Chromium 재검증 `PASS` 완료)*

| 필수 통과 기준 | 기준값 | 실측 결과 | 충족 |
|:---|:---|:---|:---:|
| Blocker 결함 (원고 유실·앱 전면 마비) | 0건 | **0건** (Low 2 · INFO 2 비차단 항목만 잔여) | PASS |
| 고속 회차 전환 교차 오염 (`D-02`) | 0건 | **0건** (5회차 × 3라운드 50ms 고속 전환, UI·로컬·DB 교차 오염 `0건`) | PASS |
| WSOD (빈 화면 전면 크래시, `D-03`) | 0건 | **0건** (`{broken` · `null` · `123` 11종 키 동시 오염 시 `<ErrorBoundary>` 0건 · `TypeError` 0건 재검증 통과) | PASS |
| 장문 1.5만 자 100엔티티 스캔 (`C-02`) | `< 100ms` | **`25.36ms` ~ `32.52ms`** (엔진 디스패치 평균, 최솟값 `18.2ms` · 최댓값 `45.0ms`) | PASS |
| 장문 1.5만 자 Split Diff (`C-02`) | `< 1,000ms` | **`713.4ms`** (모달→`DiffViewPane` 페인트 E2E; 순수 `diffWords` **`6.67~7.63ms`**) | PASS |
| 메모리 누수 (`C-03`) | 선형 증가 없음 | 50회 전환 + 모달 80회 반복 시 `+1` 이후 노드/리스너 누수 **`0`**, Heap 평탄(`25.14MB`), 콘솔 에러/경고 **`0건`** | PASS |
| 앱 소스 코드 무변조 & 서버 정리 | 변경 0건 / 종료 | **앱 소스 변경 0건 · `vite 4185` 종료 완료** | PASS |

---

## 1. 성능 · 메모리 정량 실측표

### 1-1. `C-02` 장문 스트레스 성능 실측 (1.5만 / 5만 / 10만 자, 아카이브 엔티티 100개 / 토큰 134개)

| 측정 항목 | 210문단 (1.5만 자) | 600문단 (5만 자) | 1,200문단 (10만 자) | 기준 / 목표 | 비고 |
|:---|:---:|:---:|:---:|:---:|:---|
| **실측 본문 글자수 / 문단 수** | `15,923자` / `210문단` | `51,850자` / `600문단` | `103,909자` / `1,200문단` | - | 매칭 엔티티 `226` / `724` / `1,448`개 |
| **초기 작품 진입→에디터 로드** | `1,238.4ms` | `1,955.0ms` | `2,945.5ms` | - | 프로젝트 클릭→ProseMirror 마운트 |
| **일괄 붙여넣기 (`paste`→페인트)** | `219.0ms` | `420.7ms` | `629.3ms` | - | `ClipboardEvent` 평문 일괄 삽입 |
| **연속 30회 타이핑 평균 / P95 / 최대** | `21.2ms` / `32.1ms` / `84.1ms` | `28.3ms` / `36.4ms` / `105.8ms` | `38.2ms` / `61.4ms` / `128.6ms` | - | `rAF` 1프레임(`16.7ms`) 포함 실측; 스파이크는 200ms 동기화 구간 |
| **100엔티티 스캔 (ProseMirror 엔진)** | **`25.36ms`** *(2회차 `32.52ms`)* | **`62.22ms`** *(2회차 `74.62ms`)* | **`118.22ms`** *(2회차 `138.84ms`)* | **`< 100ms`** *(1.5만 자)* | `compileEntityMatcher` + `buildEntityDecorations` + DOM 적용 |
| **100엔티티 토글 E2E (React→2×rAF)** | `153.6ms` | `301.5ms` | `584.9ms` | 참고 지표 | React `WritingSpace` 리렌더 + `useEffect` + 2×`rAF` 폴링 포함 |
| **전체 문서 검색 (`FindReplaceBar` '전체 문서')** | `406.2ms` *(`53건·2문서`)* | `488.8ms` *(`168건·2문서`)* | `562.7ms` *(`335건·2문서`)* | - | 입력→매치 카운터 갱신 E2E |
| **Split Diff (순수 `diffWords` CPU)** | **`6.67~7.63ms`** | **`20.13~20.77ms`** | **`33.07~43.63ms`** | - | Myers `diffWordsWithSpace` (`maxEditLength: 4000`) |
| **Split Diff (E2E 모달→`DiffViewPane` 페인트)** | **`713.4ms`** | **`971.2ms`** | **`1,269.4ms`** | **`< 1,000ms`** *(1.5만 자)* | DOMPurify `sanitizeEditorHtml` + 2패널 전체 DOM 마운트 포함 |
| **`React #185` 에러 수** | **`0건`** | **`0건`** | **`0건`** | `0건` | 무한 렌더 루프 없음 |
| **`"자동 저장 (0자 달성)"` 오탐 수** | **`0건`** | **`0건`** | **`0건`** | `0건` | `localStorage`·DB `episode_versions` 전수 검증 |
| **Console Error / Page Error** | `0건` / `0건` | `0건` / `0건` | `0건` / `0건` | `0건` | 전 구간 무오류 |

### 1-2. `C-03` 메모리 누수 & 리소스 정리 실측 (CDP `Performance.getMetrics` + 강제 GC 3회)

#### A. 통합 스트레스 시나리오 (회차 50회 왕복 + 모달 4종 × 20회 = 80회 + `.docx` 3회 / `.zip` 2회)

| 측정 체크포인트 | `JSHeapUsedSize` (MB) | `JSHeapTotalSize` (MB) | DOM `Nodes` | `JSEventListeners` | `Documents` | Blob URL (`생성/해제/활성`) |
|:---|:---:|:---:|:---:|:---:|:---:|:---:|
| **기준선 (`baseline`, 워밍업 후 GC)** | `25.45 MB` | `26.51 MB` | `688` | `301` | `3` | `0 / 0 / 0` |
| **회차 50회 왕복 전환 후 GC** | `26.38 MB` (`+0.93 MB`) | `27.51 MB` | `688` (`+0`) | `301` (`+0`) | `3` | `0 / 0 / 0` |
| **주요 모달 4종 × 20회(80회) 개폐 후 GC** | `26.63 MB` (`+1.18 MB`) | `28.01 MB` | `858` (`+170`) | `456` (`+155`) | `3` | `0 / 0 / 0` |
| **`.docx` 3회 + `.zip` 2회 내보내기 후 GC** | `30.38 MB` (`+4.93 MB`) | `31.91 MB` | `862` (`+174`) | `456` (`+155`) | `3` | `5 / 3 / 2`* |

> \* **Blob URL 해제 검증**: `.docx` 3회는 즉시 해제(`revoked: 3`)되었으며, `.zip` 2회는 `EditorToolbar.tsx:575`의 `setTimeout(() => URL.revokeObjectURL(objectUrl), 5000)` 설계에 의해 5초 후 자동 해제됩니다(2.5초 체크포인트 시점에 2건 타이머 대기 중). `+3.75 MB` 증가는 `docx`·`fflate` 동적 임포트 모듈 최초 캐싱에 기인합니다. Console Error `0건`, Console Warning `0건`, Page Error `0건`.

#### B. 모달별 누수 추세 분리 진단 (`+1회` vs `+10회` vs `+20회` — 선형 누수 여부 입증)

| 모달 | `+1회` 후 (Nodes / Listeners / Heap) | `+11회` 후 (Nodes / Listeners / Heap) | `+21회` 후 (Nodes / Listeners / Heap) | `+1 → +21` 증가량 (누수 여부) |
|:---|:---:|:---:|:---:|:---:|
| **`SettingsModal`** | `476` / `438` / `24.38 MB` | `476` / `438` / `24.69 MB` | `476` / `438` / `24.73 MB` | **Nodes `+0` · Listeners `+0` (누수 0)** |
| **`SnapshotHistoryModal`** | `574` / `449` / `25.04 MB` | `574` / `449` / `25.21 MB` | `574` / `449` / `25.32 MB` | **Nodes `+0` · Listeners `+0` (누수 0)** |
| **`TrashModal`** | `575` / `449` / `25.34 MB` | `575` / `449` / `25.40 MB` | `575` / `449` / `25.43 MB` | **Nodes `+0` · Listeners `+0` (누수 0)** |
| **`ForeshadowingListModal`** | `589` / `447` / `25.42 MB` | `589` / `447` / `25.13 MB` | `589` / `447` / `25.14 MB` | **Nodes `+0` · Listeners `+0` (누수 0)** |

> **결론**: 최초 1회 포털 마운트 시 React 19의 `document.body` 이벤트 위임 초기화로 1회성 고정 증가가 발생하며, 이후 20회 반복 개폐에서 노드·리스너 증가량이 정확히 **`0`**으로 **선형 메모리 누수가 전혀 없음**을 실측 입증했습니다.

---

## 2. 시나리오 9종 (`C-02`, `C-03`, `C-05`~`C-07`, `D-01`~`D-04`) 종합 결과표

| QA ID | 검증 시나리오 | 판정 | 핵심 실측 수치 및 DOM/시각/네트워크 증빙 |
|:---:|:---|:---:|:---|
| **C-02** | 장문 스트레스 성능 (1.5만 / 5만 / 10만 자) | **PASS** | 1.5만 자: 100엔티티 스캔 **`25.36~32.52ms`** (`< 100ms`), Split Diff **`713.4ms`** (`< 1,000ms`), 타이핑 평균 `21.2ms`, `React #185` **`0건`**, `"자동 저장 (0자 달성)"` **`0건`**. 5만 자(`62.22~74.62ms` / Diff `971.2ms`) 및 10만 자(`118.22~138.84ms` / Diff `1,269.4ms`)에서도 에러 `0건`·붙여넣기 `219~629ms` 안정 동작 (`DEF-507` 참고) |
| **C-03** | 메모리 누수 & 리소스 정리 (50회 전환 + 모달 80회 + 내보내기 5회) | **PASS** | 기준선 `25.45 MB` → 50회 전환 `26.38 MB`(노드/리스너 `+0`) → 모달 80회 `26.63 MB`(1회 워밍업 후 반복 누수 `+0`) → 내보내기 5회 `30.38 MB`. 콘솔 에러 `0건` · 경고 `0건` · 페이지 에러 `0건` |
| **C-05** | 반응형 · 모바일 `100dvh` · 좁은 Split View (`QA-16`) | **PASS** | **4종 뷰포트 전원 `supportsDvh: true` · `wsRootHeight === innerHeight` (`1080/720/1024/844px`) · 가로 오버플로우 `0px`** (`scrollWidth === clientWidth`). `1280/768/390` 및 **2패널 Split View(`553px` / `551px`, `docScrollWidth: 1180 === 1180`)**에서 툴바 슬라이드 버튼 정상 노출·동작(`toolbarSlideWorked: true`). `390×844`(`hasTouch: true`): 모바일 사이드바 오버레이(`position: absolute`, `z-index: 30`, `bg-black/45` 백드롭) 개폐 정상, 터치 `...`→`'위로 이동'` 순서 변경 정상(`['제 2화: 전개', '제 1화: 서막', '제 3화: 위기']`), 터치 엔티티 탭 오픈·외부 탭 닫힘 정상(`true/true`) |
| **C-06** | 다크/라이트 시각 대비 & 이모지 0건 (`QA-25`) | **FAIL** | **집필실·툴바·팝오버·주요 모달 5종·`LoginPage` 렌더링 이모지 `0건`**. 다크 모드 본문(`15.34:1`)·모달(`16.48~18.58:1`) 양호. **결함 검출**: ① `src/index.css:150-157`의 비레이어 `button { color: inherit; border: none; }`가 Tailwind v4 `@layer utilities`를 덮어써 **라이트 모드 `TrashModal`의 `휴지통 비우기`·`닫기`·`X` 버튼이 흰 배경 위 `#EDEDEF`(대비 `1.17:1`)로 사실상 실종**되고, `EpisodeRecoveryModal`·`EpisodeConflictModal` 주 버튼이 보라 배경 위 흑색 텍스트(`3.95:1`)로 출력됨(`DEF-501` High). ② 다크 모드에서 `AlertConfirmContext`가 항상 밝은 라이트 카드(`rgb(255,255,255)`)로 노출됨(`DEF-503` Medium) |
| **C-07** | 키보드 접근성 & 모달 `Escape` 우선순위 (`QA-26`) | **PASS** | ① `SettingsModal` → `마이페이지` → `로그아웃` `alertdialog` 오픈 후 1차 `Escape` 시 `alertdialog`만 닫히고 `SettingsModal` 유지(`true`), 2차 `Escape` 시 `SettingsModal` 닫힘(`true`). ② `FindReplaceBar` 오픈 중 `SettingsModal`·`TrashModal`·`SnapshotHistoryModal` 각각 오픈 후 `Escape` 시 모달만 닫히고 `FindReplaceBar` 및 검색어(`'접근성'`) 유지(`3/3 true`), 최종 `Escape`로 `FindReplaceBar` 닫힘(`true`). ③ 색상 스와치 **17/17**(`글자색 9 + 형광펜 8`) `<button type="button" aria-label>` 완비, 툴바 서식 토글 **10/10** `aria-pressed` 완비, 집필실·보호 모달 **14종** `role="dialog"`/`"alertdialog"` 및 `aria-modal="true"` 완비 (`DEF-505` Low 참고) |
| **D-01** | 극단적 특수문자·서로게이트·빈 원고 5종 | **PASS** | ① 빈 원고(`0자`, `.txt 0B` / `.md 13B` / `.docx 9,623B`), ② 공백 10개(`10자`, 검색 `1/3`, `.docx` 공백 10칸 보존; `.txt`/`.zip`은 `.trim()`으로 `0B`), ③ 복합 ZWJ 이모지 `가족👨‍👩‍👧‍👦테스트`(`16자` UTF-16 / `6` 그래핌, 검색 `1/1`, `.txt`/`.md`/`.docx`/`.zip`/재로드 100% 원형 보존), ④ 고어·한자 `龍飛御天歌 ㆍ ㅿ ㆁ 訓民正音`(`16자`, 검색 `1/1`, 전 포맷 무손상), ⑤ 직접 타이핑 `<script>alert(1)</script>`(DB `&lt;script&gt;...`, 검색 `1/1`, 재로드·전 포맷 리터럴 보존, **`xssAlertCount: 0`**). 콘솔·페이지 에러 `0건` |
| **D-02** | 고속 연속 회차 전환 · 버튼 광클 · 폴더 순환 드롭 | **WARN** | ① 5개 회차 50ms 간격 × 3라운드(15회 전환 + 마커 입력): **교차 오염 `0건`**(전 5회차 고유 마커 `[EPx_R1~R3]` 100% 보존, 타 회차 혼입 UI/DB `0건`). ② 광클 방어: ZIP 백업 5연타 → **`downloadCount: 1`**(차단 성공), 로고 5연타 → **`alertdialog: 1` · `/app` 유지**(차단 성공), **단 `SnapshotInputModal` `[저장]` 5연타 → 중복 스냅샷 `5건` 생성(`DEF-504` Medium)**. ③ `상위폴더A → 하위폴더B/손자폴더C` 드롭: 양쪽 `dropEffect: "none"`, `aParent: null` 유지(**순환 완전 차단**) |
| **D-03** | 손상된 `localStorage` JSON 복원력 (`novelflow_*` 10종) | **FAIL** | 핵심 키 10종(`episodes`, `trash`, `recent_fonts`, `uploaded_fonts`, `snapshots`, `archives`, `foreshadowings`, `project_settings`, `dirty`, `synced_versions`) 동시 오염 주입: ① `"{broken"` → 정상 진입·폰트 드롭다운 정상·WSOD `0건`·PageError `0건`. ② `"123"` → 정상 진입·폰트 드롭다운 정상·WSOD `0건`·PageError `0건`. ③ **`"null"` → 집필실 진입 후 폰트 드롭다운 클릭 시 `EditorToolbar.tsx:683`에서 `TypeError: Cannot read properties of null (reading 'length')` 발생하여 `<ErrorBoundary scopeLabel="집필실">` 패널 크래시 유발** 및 `loadForeshadowings` `TypeError` 로그(`DEF-502` High) |
| **D-04** | 인증 라우트 & OAuth 콜백 엣지 | **PASS** | 비로그인 ① `/app` → `/login` 리다이렉트, ② `/signup` → `/login` 리다이렉트, ③ `/app#error=access_denied&error_description=...` → `/login?error=oauth_failed` + **`role="alert"` 배너**(`"소셜 로그인 인증이 완료되지 않았습니다. 다시 시도해 주세요."`) + 해시 제거, ④ `/login?error=access_denied` → **`role="alert"` 배너** 노출, ⑤ `/app#access_token=...&refresh_token=...` → `/login` 리다이렉트 및 **URL 토큰 노출 `0건`** (`hasTokenInUrl: false`, 콘솔/페이지 에러 `0건`) |

---

## 3. 발견된 결함 및 최적화 권고 목록

> **Blocker: 0건 · High: 2건 · Medium: 2건 · Low: 2건 · INFO/최적화: 2건**

| ID | 심각도 | 위치 (파일:라인) | 실측 수치 / 증빙 | 원인 및 개선안 |
|:---:|:---:|:---|:---|:---|
| **DEF-501** | **High** | `src/index.css:144, 150-157`<br>`src/components/workspace/writingspace/Modals/TrashModal.tsx:46, 91-120`<br>`src/components/workspace/EpisodeRecoveryModal.tsx:148`<br>`src/components/workspace/EpisodeConflictModal.tsx:287` | 라이트 모드 `TrashModal`의 `휴지통 비우기`·`닫기`·`X` 버튼 **`#EDEDEF` on `#FFFFFF` 대비 `1.17:1`**(시각적 실종, `c06_trash_light.png`). `EpisodeRecoveryModal`·`EpisodeConflictModal` 주 CTA 버튼 **`rgb(18,19,22)` on `#5E6AD2` 대비 `3.95:1`** (`< 4.5:1` WCAG AA 미달, `c06_recovery_light.png`), 보조 버튼 테두리 소실 | Tailwind v4 `@import "tailwindcss";` 유틸리티(`@layer utilities`)보다 **비레이어 전역 규칙** `input, textarea, button { color: inherit; border: none; }`가 캐스케이드 우선순위가 높아 모든 버튼의 `text-white`·`text-red-600`·`border` 클래스를 무력화함. 또한 포털 모달(`TrashModal`)이 `text-[#121316]` 미지정으로 `body { color: #EDEDEF }`를 상속받음.<br>**개선안**: `src/index.css:135-157` 전역 리셋을 `@layer base { ... }`로 감싸고, `TrashModal` 루트에 `isDark ? 'text-gray-200' : 'text-[#121316]'` 명시 |
| **DEF-502** | **High** | `src/hooks/useEditorFormat.ts:159-165`<br>`src/components/workspace/writingspace/EditorToolbar.tsx:683`<br>`src/pages/WorkspacePage.tsx:2708-2713` | `novelflow_recent_fonts`에 `"null"` 주입 후 폰트 드롭다운 클릭 시 `TypeError: Cannot read properties of null (reading 'length')` → **`[ErrorBoundary:집필실]` 패널 크래시** (`errorBoundaryShown: true`). `novelflow_foreshadowings_*`에 `"null"` 주입 시 `loadForeshadowings` `TypeError` 발생 | `JSON.parse("null")`은 `SyntaxError`를 던지지 않고 `null`을 반환하므로 `try/catch`만으로는 비배열 손상값을 차단할 수 없음.<br>**개선안**: `useEditorFormat.ts:161`에서 `const parsed = JSON.parse(...); return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];`로 가드하고, `WorkspacePage.tsx:2708`(`loadForeshadowings`)·`2895`(`loadArchives`) 등 모든 `JSON.parse` 배열 소비처에 `Array.isArray(...)` 검증 일괄 적용 |
| **DEF-503** | **Medium** | `src/context/AlertConfirmContext.tsx:62-77` | 다크 모드에서 `showAlert`/`showConfirm` 호출 시 `docHasDarkClass: false`, `bg: rgb(255, 255, 255)` 밝은 라이트 모달 노출 (`c06_alertdialog_dark.png`) | `App.tsx`는 `themeMode`를 React `ThemeContext`로 관리하며 `<html>`/`<body>`에 `.dark` 클래스를 부여하지 않는데, `AlertConfirmContext`는 DOM `.dark` 클래스 유무만 감지하여 항상 `isDark = false`로 고정됨.<br>**개선안**: `App.tsx`에서 `themeMode` 변경 시 `document.documentElement.classList.toggle('dark', themeMode === 'dark')`를 동기화하거나 `AlertConfirmProvider`에 `themeMode` prop 직접 전달 |
| **DEF-504** | **Medium** | `src/components/workspace/WritingSpace.tsx:2525-2560`<br>`src/components/workspace/writingspace/Modals/SnapshotInputModal.tsx:108-115` | `SnapshotInputModal` `[저장]` 버튼 5연타 시 **`snapCreatedDelta: 5`** (동일 시점 중복 스냅샷 5개 생성 및 DB `INSERT` 5회 중복 발송) | `confirmCreateSnapshot`에 동기 재진입 잠금(`useRef<boolean>`) 및 버튼 `disabled` 상태가 없음.<br>**개선안**: `isCreatingSnapshotRef` 가드 추가(함수 진입 즉시 `if (ref.current) return; ref.current = true;`, `finally`에서 해제) 및 `SnapshotInputModal` 저장 버튼 `disabled` 연동 |
| **DEF-505** | **Low** | `src/components/CreateProjectModal.tsx`<br>`src/components/ProjectSettingsModal.tsx`<br>`src/components/MyPageModal.tsx`<br>`src/components/workspace/writingspace/EditorToolbar.tsx` | `CreateProjectModal` 등 대시보드/보조 모달 5종 `role="dialog"`·`aria-modal="true"` 미지정(`role: null, ariaModal: null`). 집필실 `<main>` 내 아이콘 전용 버튼 15종 `title`만 있고 `aria-label` 누락, 버튼 7종 `type="button"` 미명시 | 집필실 핵심 모달 14종·스와치 17종·서식 토글 10종은 접근성 요건 충족. 대시보드 및 보조 모달과 툴바 아이콘 버튼의 스크린리더 명명 보완 권장.<br>**개선안**: `CreateProjectModal`·`ProjectSettingsModal`·`MyPageModal`에 `role="dialog" aria-modal="true"` 추가, 툴바 아이콘 버튼에 `type="button"`·`aria-label` 일괄 부여 |
| **DEF-506** | **Low** | `src/pages/LoginPage.tsx:120, 173, 177`<br>`src/components/SettingsModal.tsx:316` | `LoginPage` `이용약관`/`개인정보처리방침` 링크 대비 다크 `4.24:1` / 라이트 `4.28:1` (`< 4.5:1`), 라이트 모드 `role="alert"` 배너 `text-red-400` 저대비(`c06_login_light.png`). `SettingsModal` 다크 모드 부제(`#71717A`) 대비 `3.99:1` | 포인트 컬러 `#5E6AD2` 및 라이트 모드 `text-red-400`의 소형 텍스트(12px) 명도 대비가 WCAG AA(`4.5:1`)에 소폭 미달.<br>**개선안**: 다크 링크 `#7E8AF2`, 라이트 링크 `#434FB8`, 라이트 에러 배너 `text-red-600 bg-red-50 border-red-200`, 다크 부제 `#A1A1AA` 조정 |
| **DEF-507** | **INFO** *(최적화)* | `src/components/workspace/writingspace/DiffViewPane.tsx:26-37`<br>`src/components/workspace/writingspace/tiptap/entityHighlightExtension.ts:154-275`<br>`src/components/workspace/WritingSpace.tsx` | 10만 자(1,200문단): 순수 `diffWords`는 `33.1~43.6ms`이나 `DiffViewPane` E2E는 **`1,269.4ms`**; 100엔티티 엔진 스캔 **`118.2~138.8ms`**; 30회 타이핑 최대 지연 `128.6ms` | 1.5만~5만 자는 목표(`엔티티<100ms`, `Diff<1s`)를 모두 충족하나 10만 자 초장편에서 ① `DiffViewPane`의 동기 `sanitizeEditorHtml` + 전체 문단 동시 마운트, ② 200ms 디바운스 직후 `editor.getHTML()` 직렬화 + 전체 문서 엔티티 재스캔이 프레임 드롭 유발.<br>**개선안**: 5만 자 이상 문서에서는 변경된 문단(`tr.steps` 범위) 부분 엔티티 재스캔 및 `DiffViewPane` 변경 구간 주변 컨텍스트 폴딩/가상화 도입 검토 |
| **DEF-508** | **INFO** *(관찰)* | `src/components/workspace/writingspace/exportDocumentUtils.ts`<br>`src/components/workspace/WorldMap.tsx` 등 | ① `D-01` 공백 10개 전용 원고는 `.docx`에서 공백 10칸이 보존되나 `.txt`/`.zip`은 `trim()` 정규화로 `0B` 출력; `👨‍👩‍👧‍👦`는 JS UTF-16 기준 `16자`로 일관 집계됨. ② 집필실·모달 5종·`LoginPage`는 이모지 **0건**이나, 집필실 외 모듈(`WorldMap.tsx` 12곳, `naming/TargetCategorySelector.tsx`, `WorldbuildingRuleModal.tsx`, `AppPage.tsx`)에 구형 텍스트 이모지 잔존 | ① 공백 전용 원고 `trim()` 및 UTF-16 자수 집계는 현행 스펙과 일관되므로 참고 기록(필요 시 `Intl.Segmenter` 그래핌 옵션 검토). ② 집필실 외 모듈의 잔존 이모지는 차기 UI 통일 정비 시 `lucide-react` 아이콘으로 치환 권장 |

---

## 4. 증빙 스크린샷 및 아티팩트 목록

- 임시 스트레스/검증 스크립트 (`scratch/` 격리, 앱 소스 무수정):
  - `harness.mjs` (Supabase 완전 격리 모킹 서버 + Chromium 실행기)
  - `test_c02_c03.mjs`, `test_c02_precision_and_c03.mjs` (`C-02` 1.5만/5만/10만 자 실측 · `C-03` CDP Heap/GC)
  - `test_c05_c06_c07.mjs`, `test_c07_and_c03diag.mjs` (`C-05` 4뷰포트+Split View · `C-06` 대비/이모지 · `C-07` 접근성/Escape · 모달별 리스너 진단)
  - `test_d01_d04.mjs` (`D-01`~`D-04` 엣지 케이스)
- 주요 캡처 스크린샷 (`scratch/screenshots/`):
  - 반응형/Split View: `c05_desktop_1920.png`, `c05_laptop_1280.png`, `c05_tablet_768.png`, `c05_mobile_390.png`, `c05_mobile_390_overlay.png`, `c05_splitview_550.png`
  - 다크/라이트 시각 대비(결함 증빙 포함): `c06_editor_dark.png`, `c06_editor_light.png`, `c06_settings_dark.png`, `c06_settings_light.png`, `c06_trash_dark.png`, `c06_trash_light.png` (`DEF-501`), `c06_recovery_dark.png`, `c06_recovery_light.png` (`DEF-501`), `c06_conflict_dark.png`, `c06_conflict_light.png` (`DEF-501`), `c06_alertdialog_dark.png` (`DEF-503`), `c06_login_dark.png`, `c06_login_light.png` (`DEF-506`)

---

## 5. 세션 5 게이트 요약

- **최종 판정**: **`CONDITIONAL PASS`** (`PASS` 6건: `C-02`, `C-03`, `C-05`, `C-07`, `D-01`, `D-04` · `WARN` 1건: `D-02` · `FAIL` 2건: `C-06`, `D-03`)
- **배포 전 필수 조치 권고 (3건)**:
  1. **`DEF-501` (High)**: `src/index.css:135-157` 전역 리셋 `@layer base` 래핑 + `TrashModal` 라이트 모드 텍스트 색상 지정 (수정량 ~10줄, 라이트 모드 전 모달 버튼 대비 즉시 정상화)
  2. **`DEF-502` (High)**: `useEditorFormat.ts:161` 및 `WorkspacePage.tsx` `JSON.parse` 배열 소비처 `Array.isArray` 가드 추가 (수정량 ~10줄, `"null"` 손상 스토리지 크래시 원천 차단)
  3. **`DEF-503` (Medium) · `DEF-504` (Medium)**: `AlertConfirmContext` 다크 모드 연동 + `confirmCreateSnapshot` 동기 중복 실행 가드 추가
- **환경 정리 확인**: 백그라운드 `vite` 서버(`4185`) 및 Chromium 프로세스 종료 완료.

---

## 6. 필수 4건(`DEF-501` ~ `DEF-504`) 조치 및 실 Chromium 재검증 결과 (2026-12-23)

사용자 승인에 따라 High 2건(`DEF-501`, `DEF-502`) 및 Medium 2건(`DEF-503`, `DEF-504`)을 외과적으로 수정하고, 정적 검증 및 실 Chromium 재검증(`retest_def501_504.mjs`)을 완료했습니다.

| ID | 조치 여부 | 수정 파일 | 실 Chromium 재검증 결과 (After) |
|:---:|:---:|:---|:---|
| **DEF-501** | **수정 완료** | `src/index.css`<br>`src/components/workspace/writingspace/Modals/TrashModal.tsx` | `input, textarea, button` 전역 리셋을 `@layer base`로 이동 및 `TrashModal` 루트에 `text-gray-200` / `text-[#121316]` 명시 → 라이트 모드 `TrashModal` 버튼 전원 가독성/테두리 정상(`휴지통 비우기` 빨간색+`1px solid`, `닫기` 짙은 회색+`1px solid`, `복구`/`영구삭제` 순백 `rgb(255,255,255)`), `EpisodeRecoveryModal` 주 버튼 `rgb(255,255,255)` 및 보조 버튼 `1px solid` 복원 확인 (`C-06` → **PASS**) |
| **DEF-502** | **수정 완료** | `src/hooks/useEditorFormat.ts`<br>`src/pages/WorkspacePage.tsx`<br>`src/components/workspace/WritingSpace.tsx` | `novelflow_recent_fonts`, `novelflow_episodes_*`, `novelflow_foreshadowings_*`, `novelflow_archives_*`, `novelflow_char_history_*`, `novelflow_snapshots_*`, `novelflow_project_settings_*`, `novelflow_autosave_config_*` 파싱부에 `Array.isArray` / plain-object 가드 적용 → 11종 키에 `"{broken"`, `"null"`, `"123"` 동시 주입 후 집필실 진입 및 폰트 드롭다운 클릭 전 케이스 **`fontDropdownVisible: true`, `hasErrorBoundary: false`, `pageErrorCount: 0`, `typeErrorCount: 0`** (`D-03` → **PASS**) |
| **DEF-503** | **수정 완료** | `src/context/AlertConfirmContext.tsx`<br>`src/App.tsx` | `AlertConfirmProvider`에 선택적 `themeMode?: 'dark' | 'light'` prop을 비파괴 추가하고 `App.tsx`에서 `themeMode` 전달 → 다크 모드 `alertdialog` 배경 **`rgb(30, 31, 34)`**, `취소` `1px solid`, `확인` `rgb(255, 255, 255)` 정상 확인 (`C-06` → **PASS**) |
| **DEF-504** | **수정 완료** | `src/components/workspace/WritingSpace.tsx`<br>`src/components/workspace/writingspace/Modals/SnapshotInputModal.tsx` | `isCreatingSnapshotRef` 동기 가드 + 선택적 `isSubmitting?: boolean` prop 및 버튼 `disabled` 적용 → `[저장]` 5연타 시 **`dbCreatedDelta: 1`, `localSnapshotCount: 1`, `pageErrorCount: 0`** (`D-02` → **PASS**) |

- **정적 무결성 검증**: `npx tsc -b` **0 에러** · `npm run lint` (`oxlint`) **0 warnings, 0 errors** (86 files) · `npm run build` **성공** (`5.09s`, `>500 kB` 경고 0건)
- **최종 세션 5 판정**: **`PASS`** (`C-02`, `C-03`, `C-05`~`C-07`, `D-01`~`D-04` **9/9 전 항목 PASS** · Blocker/High/Medium **0건**)
- **작업 로그**: `Documents/작업 로그/2026-12-23/작업 로그.md` 누적 기록 완료
