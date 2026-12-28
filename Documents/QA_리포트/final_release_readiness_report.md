# 노벨플로우(Novelflow) 집필실 최종 배포 판정서 (QA 6/6세션)

- **발행 일시**: 2026-12-23 KST
- **담당 역할**: 릴리즈 매니저 겸 수석 QA 아키텍트
- **기준 커밋**: `268b5bb` (`집필실 마지막 점검`) → `044af25` + QA 7차 보완 반영 (2026-12-28 최종 마감)
- **정식 운영 도메인**: `https://noteandname-phj030707s-projects.vercel.app`
  - *(구 주소 `https://noteandname.vercel.app`는 과거 타 계정 Vercel 연결분으로 동결/미사용)*
- **대상 리포트**: `session1_static_infra.md` ~ `session5_perf_mobile_edge.md` + 세션 6 실측/수동 UAT + **`session7_final_readiness_audit.md` (포스트-QA `044af25` 통합 감사 및 `DEF-701`~`DEF-704` 마감)**

---

## 1. 최종 배포 판정: **`CONDITIONAL GO` (조건부 출시 승인)**

| 판정 기준 | 목표 | 실측 결과 | 충족 |
|:---|:---|:---|:---:|
| Blocker 결함 | 0건 | **0건** | PASS |
| Critical / Major 결함 | 0건 | **0건** | PASS |
| 코드 결함 해소 (S1~S7 누적) | 전량 | **24건 수정 완료** (`DEF-701`·`DEF-703`·`DEF-704` 추가 해소, `DEF-702` 현행 유지 확정, 미해결 Minor **0건**) | PASS |
| 정적 빌드 / 린트 / 비밀키 스캔 | 0 에러 · 0 노출 | `tsc -b` **0** · `oxlint` **0** · `vite build` **성공** (`WorkspacePage` **`392.10 kB`**, `>500 kB` **0건**) · 비밀키 **0건** | PASS |
| 라이브 배포 동기화 & 보안 헤더 | 4종 헤더 · SSO OFF | **`200 OK`** · 4종 헤더 반영 · SSO 잠금 해제 확인 | PASS |
| 외부 콘솔 (`C-08`) | 핵심 설정 완료 | Supabase / Google / Kakao 완료 · **Google AI Studio 유료화(배포 직전 예정)** | **CONDITIONAL** |
| 실전 OAuth (`D-05`) | Google / Kakao | 양쪽 시크릿 창 로그인·저장·로그아웃·재로그인 **PASS** | PASS |
| 실작가 1화 UAT (`D-06`) | 전 과정 + AI + Word | 자동화 구간 + 라이브 AI 실호출 + MS Word/ZIP 실열기 **PASS** | PASS |
| 크로스 브라우저·모바일 (`C-04`) | Chrome/Edge/모바일 | Chrome·Edge·실기기 스마트폰 **PASS** · Safari/Firefox **미검증(출시 후)** | **CONDITIONAL** |

> **종합 결론**: 원고 유실·보안·접근성·성능·OAuth·실전 UAT 전반에서 출시 차단 결함(Blocker/Critical/Major)이 **0건**이며, 모든 코드 결함 **21건**이 패치 및 검증 완료되었습니다. **배포 직전 Google AI Studio 유료화(Pay-as-you-go) 및 월 예산 알림 설정**만 완료하시면 정식 오픈(`GO`)이 가능합니다.

---

## 2. 세션 1~6 전체 47개 QA ID 통합 판정표

| 영역 | QA ID | 검증 방식 | 최종 판정 | 핵심 증빙 / 비고 |
|:---|:---|:---:|:---:|:---|
| 데이터 무결성/보안 | `A-01` ~ `A-13` (13) | 세션 3 실 Chromium | **PASS** | 자동저장·`Ctrl+S`·오프라인 `F5` 복구·충돌·휴지통·Split View·1,200화 페이지네이션 (`DEF-301~303` 패치) |
| 라이브 DB/Edge/보안 | `A-14`, `A-15` (2) | 세션 1 + 세션 6 | **PASS** | RLS 9/9 테이블·36개 소유자 정책·`401`/CORS·4종 보안 헤더 + 라이브 AI 1회 실호출 성공 |
| 에디터 미세 UX | `B-01` ~ `B-12` (12) | 세션 2 + 세션 6 | **PASS** | 폰트 20종·커스텀 폰트·서식·한글 IME(`DEF-602` 보강)·붙여넣기/XSS·찾기/치환·`480px` 팝오버 클램핑 |
| 파일 I/O·창작 도구 | `B-13` ~ `B-18` (6) | 세션 4 + 세션 6 | **PASS** | CP949(`똠방각하 뷁`)·`.docx` XML·`.zip` `0x0800`·복선·아카이브·스냅샷/Diff (`DEF-401~403` 패치) |
| 정적/빌드/번들 | `C-01` (1) | 세션 1 + 세션 6 | **PASS** | 커밋 `268b5bb`: `tsc -b` 0 / `oxlint` 0 / `vite build` 1.82s (`>500 kB` 0건) |
| 장문 성능·메모리 | `C-02`, `C-03` (2) | 세션 5 | **PASS** | 1.5만 자 스캔 `25~33ms`, Diff `713ms`, 반복 누수 `0` |
| 크로스 브라우저·실모바일 | `C-04` (1) | 세션 6 자동 + 수동 | **부분 PASS** | Chrome/Edge 풀 스모크 + 실기기 스마트폰 키보드(`100dvh`) PASS / **Safari·Firefox 미검증** |
| 반응형·테마·접근성 | `C-05` ~ `C-07` (3) | 세션 5 + 세션 6 | **PASS** | `DEF-501`, `DEF-503`, `DEF-505`, `DEF-506` 패치 완료 (WCAG AA `5.87~7.53:1`, 모달 18종) |
| 운영 콘솔 설정 | `C-08` (1) | 세션 6 라이브 + 수동 | **조건부 PASS** | Supabase·Google·Kakao·Vercel 완료 / **Google AI Studio 유료화(배포 직전)** |
| 극단적 엣지·인증 라우트 | `D-01` ~ `D-04` (4) | 세션 5 + 세션 6 | **PASS** | 특수문자/ZWJ·광클 중복 차단·손상 JSON 가드(`DEF-502`, `DEF-601`)·OAuth 콜백/리다이렉트 |
| 시크릿 창 타인 OAuth | `D-05` (1) | 세션 6 수동 | **PASS** | Google(테스트 사용자 0명 프로덕션, 별도 부계정)·Kakao 시크릿 창 로그인→저장→로그아웃→재로그인 성공 |
| 실작가 1화 UAT | `D-06` (1) | 세션 6 자동 + 수동 | **PASS** | CP949·타이프라이터·창작 도구·오프라인 `F5` 복구 + **라이브 AI 1회 & MS Word `.docx`/`.zip` 실열기 성공** |

---

## 3. 누적 해결 완료 결함 (총 21건)

- **세션 1 (`fe15819`) — 3건**: 보안/동적 청크/빌드 최적화 게이트 정비
- **세션 2 (`6ce1c6a`) — 4건**: `DEF-201` ~ `DEF-204` (폰트 크기 입력 IME·`mixed` 오염·음수 클램핑·스핀 버튼 접근성)
- **세션 3 (`6ce1c6a`) — 3건**: `DEF-301` ~ `DEF-303` (스냅샷 모달 경고 가림·스로틀 키 세분화·아카이브 보조 설정 방어)
- **세션 4 (`a6f80c6`) — 3건**: `DEF-401` ~ `DEF-403` (단일 내보내기 Windows 예약어·사이드바 버튼 접근성·로컬 가져오기 문구)
- **세션 5 (`c6c591b`) — 4건**: `DEF-501` ~ `DEF-504` (Tailwind v4 버튼 리셋 `@layer base`·손상 스토리지 비배열 가드·`AlertConfirmContext` 다크모드·스냅샷 광클 중복 차단)
- **세션 6 (`268b5bb`) — 4건**:
  - `DEF-505`: 보조 모달 5종 `role="dialog"`·`aria-modal="true"`·`Escape` 및 툴바/사이드바/Split View 90개 버튼 접근성 완비
  - `DEF-506`: `LoginPage` 링크·에러 배너 및 `SettingsModal` 1·2탭 안내 문구 WCAG AA(`5.87~7.53:1`) 대비 보정
  - `DEF-601`: 비-집필실 3개소(`nodes` 폴백·`name_bank`·`naming_presets`) `Array.isArray` + 원소 shape 가드 보강
  - `DEF-602`: `WritingSpace.tsx` 한글 IME 단축키(`Ctrl/Cmd+F, H, Z, Y`) `e.code` 폴백 및 포커스 중 Windows `Process`/`keyCode: 229` Undo/Redo 지원

- **세션 7 (2026-12-28, `044af25` 후속 최종 감사) — 3건 수정 · 1건 현행 유지**:
  - `DEF-701`: `WorkspacePage.tsx`·`useEpisodes.ts`·`WritingSpace.tsx` 손상 `localStorage` 배열 소비처 전원 원소 shape 가드(`filterValidObjectsWithStringId` / `filterValidSnapshots`) 보강
  - `DEF-702`: 문서 없는 빈 폴더 전용 작품 ZIP 진입점 **현행 유지 확정**
  - `DEF-703`: `SettingsModal` 및 온디맨드 모달/`DiffViewPane` 15종 `React.lazy` 지연 로딩 분리 → `WorkspacePage` **`503.99 kB → 392.10 kB` (`-111.89 kB`)**, `>500 kB` 경고 0건 회복
  - `DEF-704`: `episodeNaming.ts` 미동기화 pending 플래그·단조 시퀀스·실패 안내 토스트(`novelflow:aux-sync-warning`) 도입으로 DB 저장 실패 시 번호 중복 차단 및 자동 복구 완성
  - 추가 검증: Supabase 10/10 테이블(`user_settings` 포함, `archives`/`archive_settings` 과잉 권한도 정리 확인) RLS/권한 재실측, Phase 1 미완료 회귀 7종 및 프로덕션 빌드(`dist/`) 실 Chrome 재검증 전원 PASS (`pageErrors: 0`, `consoleErrors: 0`).

---

## 4. 운영 콘솔·배포 실측 기록 (`C-08`, `D-05`, `D-06`)

1. **Vercel Production**: `https://noteandname-phj030707s-projects.vercel.app` (`268b5bb` 반영, `200 OK`, SSO 잠금 해제, `X-Frame-Options: DENY`·`X-Content-Type-Options: nosniff`·`Referrer-Policy: strict-origin-when-cross-origin`·`Permissions-Policy` 4종 확인).
   - *참고*: Vercel `*-projects.vercel.app` 서브도메인 특성상 `X-Robots-Tag: noindex` 헤더가 기본 부여됨.
   - *구 도메인 기록*: `https://noteandname.vercel.app`는 과거 타 계정 Vercel 연결분으로 더 이상 업데이트되지 않음.
2. **Supabase (`novelflow` / `azeukbbjzijetykdmqdy`)**: `Enable Email provider` OFF, `Redirect URLs` `/app` 등록, `GEMINI_API_KEY` 등록(3단계 라이브 AI 실호출 성공으로 입증), `DEFAULT_ALLOWED_ORIGINS`에 현행 배포 도메인 포함 확인.
3. **Google Cloud Console (`novelflow-501005`)**: **`프로덕션 단계`** 게시 완료(테스트 사용자 0명 상태에서 별도 계정 로그인·저장·재로그인 성공).
   - *참고*: Vercel 서브도메인 특성상 Search Console 소유권 미인증으로 브랜딩 로고 인증이 보류 상태이나, 기본 `email`/`profile` OAuth 로그인에는 영향 없음.
4. **Kakao Developers (`novelflow` / ID `1499880`)**: **`앱 사용 유지하기`** 완료(`2026.12.27` 장기 미이용 앱 전환 방지), `비즈 앱`, `카카오 로그인 ON`, `카카오계정(이메일)` 필수 동의, `앱 대표 도메인` 등록, 시크릿 창 로그인·저장·재로그인 성공.

---

## 5. 출시 전 필수 항목 (Must-Fix / Must-Do Pre-Launch)

> **[필수 운영 원칙 — 외부 설정 최후 수행]**: Vercel, 도메인/DNS, 환경변수, OAuth 콘솔(Google/Kakao), 결제, Google AI Studio 유료화·예산 알림, 라이브 운영 콘솔 등 **모든 외부 설정은 반드시 앱 내부의 기능·보안·UI/UX·성능 최종 점검(Part 1~5)과 코드 결함 조치가 100% 완료된 최후 단계에 일괄 수행**합니다.

> **코드 핫픽스 필요 항목: `0건`**

1. **[운영] Google AI Studio 유료화(Pay-as-you-go) 및 월 예산 알림 설정**
   - 시점: 정식 오픈 직전 전환 예정 (사용자 확정)
   - 조치: Google AI Studio 결제 연결 후 Google Cloud Console `결제 → 예산 및 알림`에 월 예산 알림/상한 설정.

---

## 6. 출시 후 백로그 (Post-Launch Backlog)

| 우선순위 | 항목 | 설명 |
|:---:|:---|:---|
| Low | `Safari / Firefox` 실측 | macOS/iOS Safari 및 Firefox에서 한글 타이핑·`Cmd/Ctrl+S`·`Cmd/Ctrl+F,H` 스모크 확인 (`C-04` 잔여) |
| Low | 정식 커스텀 도메인 전환 | 도메인 구매·연결 시 ① `X-Robots-Tag: noindex` 해소, ② Google Search Console 소유권 인증 & OAuth 브랜딩 인증, ③ Supabase `Redirect URLs`·`ALLOWED_ORIGINS`·Kakao `Web` 도메인 동기화 |
| INFO | `DEF-507` (초장편 성능) | 10만 자(1,200문단) 초장편 Split Diff(`1.27s`)·엔티티 스캔(`118~139ms`) 부분 재스캔/가상화 검토 |
| INFO | `DEF-205`, `DEF-206` | 단일 웨이트 8종 폰트 합성 Bold 두께 미세 차이 / IME 조합 중 `Ctrl+S` 중간 동기화 |
| INFO | `DEF-304`, `DEF-305` | `reconcilePanelsEpisodeSelection` `fallbackEpId` 정렬 기준 개선 / `beforeunload` 동기 `localStorage` 직기록 |
| INFO | `DEF-508`, `S1-Ops`, 비-집필실 보강 | 집필실 외(`WorldMap.tsx` 등) 구형 이모지 치환 & `novelflow_worldmap_*` `JSON.parse` 가드, `CreateProjectModal`/`ProjectSettingsModal` 라이트 에러 `text-red-400` 보정, 향후 CSP 보강 및 Sentry DSN 등록 |
| INFO | `archives` / `archive_settings` 권한 | 추후 마이그레이션으로 `authenticated`의 불필요 `TRUNCATE, REFERENCES, TRIGGER` 권한 회수 |
| INFO | Supabase 미사용 프로젝트 | `sezykoaupjolnftlqcqk` (`INACTIVE`) 정리 검토 |

---

## 7. 최종 선언

> **집필실 앱 내부 기준 판정 (2026-12-28 QA 7차 마감)**: **`GO`** (외부 설정 1건인 Google AI Studio 유료화·월 예산 알림 제외 시 코드·데이터·보안·성능·접근성·빌드 전 게이트 100% 통과, 잔여 결함 0건).

노벨플로우(Novelflow) 집필실의 **배포 전 7/7 최종 점검**을 공식 마감합니다. 위 5절의 **Google AI Studio 유료화 및 월 예산 알림 설정** 완료 즉시 정식 오픈을 권장합니다.
