# 집필실 배포 전 QA 3/6세션 리포트 — 백그라운드 저장 · 원고 유실 차단 5종 · 멀티 기기 충돌 · 휴지통 · Split View 무결성

- **수행 일시**: 2026-12-22 19:35 KST
- **담당 역할**: 시니어 QA 아키텍트 (데이터 무결성 및 장애 시뮬레이션 전문, Read-Only 감사)
- **대상 QA ID**: `A-01` ~ `A-13` (13종 전수)
- **실행 환경**: 실 Chromium (`chromium-1228`, `playwright-core`) + 로컬 `vite v8.1.0` (`http://localhost:4182`) + `context.route('**/*.supabase.co/**')` 완전 격리 모킹 서버 (라이브 프로덕션 Supabase DB 요청 **0건**)
- **기준선 문서**: `Documents/Coding_Rules.md`, `Documents/작업 로그/2026-12-21/작업 로그.md`(1회차 QA 수정), `Documents/작업 로그/2026-12-22/작업 로그.md`(2·3·5회차 QA 수정)
- **앱 소스 코드 변경 여부**: **무수정 (0건)** — 임시 검증 스크립트(`qa_harness.mjs`, `run_qa_part1.mjs`, `run_qa_part2.mjs`)는 아티팩트 `scratch/`에만 작성 및 격리 실행, 종료 시 백그라운드 `vite` 서버(`4182`) 및 Chromium 완전 정리

---

## 0. 게이트 최종 판정

> **판정: `PASS` (배포 3차 데이터 무결성 게이트 통과 — Blocker 0건 · Critical 0건 · 원고 유실/덮어쓰기 경로 0건 · A-01~A-13 13/13 전 항목 PASS)**

| 필수 통과 기준 | 기준값 | 실측 결과 | 충족 |
|:---|:---|:---|:---:|
| Blocker 결함 (원고 유실·무음 덮어쓰기 경로) | 0건 | **0건** | PASS |
| Critical 결함 | 0건 | **0건** | PASS |
| `A-01` ~ `A-13` 전 항목 실측 | 13/13 완료 | **13/13 완료 (`PASS` 13건 · `FAIL` 0건)** | PASS |
| 런타임 Uncaught Page Error | 0건 | **0건** (전 시나리오 `pageErrors: []`) | PASS |
| 앱 소스 코드 무변조 & 라이브 DB 무오염 | 변경 0건 / 실요청 0건 | **소스 변경 0건 · 라이브 DB 요청 0건** | PASS |

- **요약**: 1~5회차 QA 수정으로 도입된 원고 영구 유실 차단 5종(`QA-01`, `QA-02`, `QA-03`, `QA-04`, `QA-11`), `Ctrl+S` 및 0~200ms 이탈 플러시(`QA-08`), 멀티 기기 `updated_at` 2단계 낙관적 잠금(사전 검증 + CAS, `QA-06`), `localStorage` 5MB 포화 방어 & 스냅샷 50개 상한(`QA-07`), 보조 CRUD 500 실패 알림·롤백(`QA-13`), Split View 휴지통 공유·동일 회차 보호·전 패널 원격 갱신(`QA-14`, `QA-20`), 휴지통 비우기(`QA-18`), 1,000화+ 결정적 페이지네이션(`QA-26`)이 **단 1건의 원고 유실·덮어쓰기 경로 없이 13/13 전 항목 정상 동작**함을 실 Chromium 네트워크/오프라인/스토리지/다중 컨텍스트 시뮬레이션으로 입증했습니다. (비차단 UX/개선 권고 5건: `Medium 1` · `Low 2` · `INFO 2` 별도 등재)

---

## 1. A-01 ~ A-13 전 항목 실측 결과표

| QA ID | 검증 시나리오 | 판정 | 네트워크 요청 · 모달 · 스토리지 상태 실측 증빙 |
|:---:|:---|:---:|:---|
| **A-01** | 자동저장 체인 (`200ms→400ms→1000ms`), Dirty 선별 업서트(`deleted_at: null`), 미수정 회차 미전송, 저장 점 전환, `dirty` 해제 | **PASS** | 초기 점 `title="저장 완료"`. `ep1` 입력 `+50ms` 시 DB 쓰기 `0건`, `+350ms` 시 점 `title="저장 중..."`(주황 펄스, `1건`) 확인, `+750ms` 시 `novelflow_episodes_dirty_<pid>`에 **`ep1` 단독 기록**(`["3333...3301"]`). 총 `1,838ms`(모의 350ms 지연 포함) 후 DB `PATCH` **1건**(`body.deleted_at === null`) 완료 → 점 `title="저장 완료"` 복귀 및 `dirty` 키 `null` 해제. 미수정 `ep2`는 사전 조회(`GET in.(...)`) 및 쓰기(`PATCH`) 모두 **미전송(`false`)**. 신규 회차 추가 시 `POST` 업서트 **1건**(`deleted_at: null`, 기존 `ep1`/`ep2` 미전송) 확인. `pageErrors: []` |
| **A-02** | `Ctrl+S`(`KeyS`) 기본 저장 차단 + 즉시 DB 요청 + 토스트, 50ms 직후 `blur`/회차 이동/이탈 누락 0건 (`QA-08`) | **PASS** | 한글 입력(`'한글끝글자'`) 직후 한글 키맵 이벤트(`key: 'ㄴ', code: 'KeyS', ctrlKey: true`) 발송 → `defaultPrevented: true`, **`206ms`** 만에 즉시 `PATCH 1건` 완료 및 토스트 `[role="status"]` `'저장됨'` 노출, 서버 `ep1`에 `'한글끝글자'` 100% 반영. 입력 `50ms` 직후 ① `blur` → 로컬 스토리지 `'블러끝'` 반영(`true`), ② `ep2` 회차 이동 후 복귀 → `'전환끝'` 보존(`true`), ③ `beforeunload`/`visibilitychange` → `beforeUnloadPrevented: true` 및 로컬 스토리지 `'이탈끝'` 즉시 플러시(`true`). `pageErrors: []` |
| **A-03** | 오프라인 편집 후 `F5` 복구 (`QA-01`) — 덮어쓰기 차단 + `EpisodeRecoveryModal` 양 경로 검증 | **PASS** | `context.setOffline(true)` + 네트워크 차단 상태에서 `'[오프라인긴급원고]'` 입력 → `novelflow_episodes_dirty_<pid>`에 `ep1` 기록(`true`). 온라인 복귀(서버 구버전 유지) 후 `F5` 리로드 → 로컬 원고 자동 덮어쓰기 차단(`localNotOverwrittenBeforeChoice: true`) + **`EpisodeRecoveryModal`**(`"서버에 동기화되지 않은 로컬 원고가 있습니다"`) 노출. **경로 1(`[로컬 최신본 복구]`)**: 강제 업서트로 서버 반영(`true`) + 에디터 유지 + `dirty` 해제(`null`). **경로 2(`[서버 버전 불러오기]`)**: 2차 오프라인 초안(`'[버릴오프라인원고]'`) 폐기(`true`) + 서버 덮어쓰기 요청 **`0건`** + `dirty` 해제(`null`). `pageErrors: []` |
| **A-04** | 빈 DB 유령 부활 차단 & 초기 이관 4컬럼 보존 (`QA-11`) | **PASS** | **① `db_synced=1` + 비-dirty 구 캐시 + 서버 0행**: `POST/PATCH` 재업서트 **`0건`**, 서버 0행 유지, 빈 화면 정상 표시(유령 부활 차단). **② `db_synced=1` + 명시적 `dirty` 회차 + 서버 0행**: 자동 업서트 `0건` + `EpisodeRecoveryModal` 노출(`"서버에 없음 (신규/삭제됨)"` 표시로 보호). **③ `db_synced` 미설정 + 초기 로컬 이관**: `POST 1건` 페이로드에 `order_index: 3`, `story_year: 1024`, `story_time_label: "제국력 1024년 봄"`, `ai_analyzed_hash: "sha256-migrate-hash-001"`, `deleted_at: null` **전부 포함** 확인. `pageErrors: []` |
| **A-05** | 로고 클릭 & 뒤로가기 무단 이탈 차단 (`QA-02`) | **PASS** | DB 쓰기 500 실패(저장 대기/실패 상태)에서 `'[이탈차단원고]'` 입력 후: **① Novelflow 로고 클릭**: `handleFlushBeforeLeave('홈으로 이동')` → `[role="alertdialog"]` 확인 팝업 발동(`logoConfirmShown: true`) → `[취소]` 시 `/app` 유지(`true`) 및 원고 보존(`true`). **② SPA 진입 후 `history.back()`**: `useBlocker()` 발동 → `[role="alertdialog"]` (`"페이지를 벗어나시겠습니까?"`, `backConfirmShown: true`) → `[취소]` 시 `/app` 유지(`true`) 및 원고 보존(`true`). `pageErrors: []` |
| **A-06** | 집필 중 세션 만료 오버레이 모달 (`QA-03`) — 언마운트 0건 · 클립보드 복사 & `<textarea>` 폴백 | **PASS** | `'[세션만료보존원고]'` 입력 후 토큰 만료 + `visibilitychange` 리프레시 `400 invalid_grant`로 세션 만료(`user: null`) 유발 → **`"세션이 만료되었습니다"`** 오버레이 모달 노출. `<WorkspacePage>` DOM 동일성 검증: `pmSameNode: true`, `pmConnected: true`, `asideSameNode: true`, `editorStillHasText: true` (**언마운트 0건**). 클립보드 복사 클릭 시 `[제 1화: 서막]` + `'[세션만료보존원고]'` 정상 복사(`clipboardCopiedOk: true`) 및 권한 거부(`NotAllowedError`) 시 읽기 전용 `<textarea readonly>` 폴백 정상 노출(`fallbackTextareaOk: true`). `pageErrors: []` |
| **A-07** | 휴지통 4중 유실 방지 & 비우기 (`QA-04`, `QA-18`) | **PASS** | **① DB 로드 700ms 지연 중 로컬 쓰기 감시**: 초기 `'[]'` 덮어쓰기 **`0건`**. **② 마지막 1개 활성 회차 입력 `50ms` 직후 휴지통 이동**: `DELETE ... WHERE deleted_at IS NULL` 경합 요청 **`0건`**, 휴지통 DB 행에 `'[마지막화직전입력]'` 100% 보존. **③ 복구→재편집(`'[복구후추가집필]'`)→자동저장→`F5`**: 재소실 **0건**(`true`). **④ 4종 DB 500 실패**: 이동(`"휴지통 이동 실패"`, 활성 목록 유지)·복구(`"복구 실패"`)·영구삭제(`"영구 삭제 실패"`)·비우기(`"휴지통 비우기 실패"`, 휴지통 1건 유지) 모두 `showAlert` + 상태 롤백. **⑤ `TrashModal` '휴지통 비우기'(200 OK)**: `DELETE ... deleted_at=not.is.null` 성공 → `'휴지통이 비어 있습니다.'` 및 `휴지통 (0)` 확인. `pageErrors: []` |
| **A-08** | 멀티 기기 낙관적 잠금 충돌 (`QA-06`) — 1단계 사전검증 · 2단계 CAS 0행 · 모달 중 저장 차단 | **PASS** | **1단계 충돌(서버 `updated_at` 최신화)**: 무방비 덮어쓰기 `PATCH/POST` **`0건`** + `EpisodeConflictModal` 노출. **모달 노출 중 `Ctrl+S` + 1.4초 대기**: DB 요청 **`0건`**(자동저장/`Ctrl+S` 완전 차단). **`[내 원고 복사하기]`**: `'[기기A편집]'` 클립보드 복사(`true`). **`[서버 최신본 불러오기]`**: `'기기 B의 최신 원고입니다.'` 로드(`true`). **2단계 TOCTOU CAS 0행 반환(`PATCH -> []`)**: `EpisodeConflictModal` 재노출(`'TOCTOU 기기 B 승리 원고'` 표시) → **`[내 현재 원고로 덮어쓰기]`**: `forceOverwrite` 업서트로 서버 반영 및 `title="저장 완료"` 복귀(`true`). `pageErrors: []` |
| **A-09** | `localStorage` 5MB 포화 방어 & 스냅샷 50개 상한 (`QA-07`) | **PASS** | **5MB 포화**: `Storage.prototype.setItem`에 `QuotaExceededError` 주입 후 편집 → 크래시 **0건**(`pageErrors: []`), 상단 경고 배너(`"브라우저 로컬 백업 공간이 부족합니다"`) **1회** 노출, 클라우드 DB 저장 정상 완료(`cloudSavedDespiteQuota: true`), 배너 닫기 후 2차 편집/예외 발생 시 재노출 **`0건`**(세션당 1회 가드 검증). **스냅샷 상한**: UI 수동 스냅샷 **51회** 연속 생성 → 툴바 `'이력 (50)'`, `localStorage` 배열 길이 **`50`**, 최신 `'수동스냅샷-51'` 선두 / 최구 `'수동스냅샷-2'` 말미(`'수동스냅샷-1'` 정상 퇴출). `pageErrors: []` |
| **A-10** | 보조 CRUD DB 500 실패 알림 & 롤백 (`QA-13`) | **PASS** | ① **프로젝트 삭제 500**: `showAlert("프로젝트 삭제 실패")` + 카드 목록 유지(`true`). ② **프로젝트 수정 500**: `showAlert("작품 설정 저장 실패")` + 모달 유지(`modalStayedOpen: true`) + 입력값 `'실패할작품이름'` 보존 + 사이드바 원명 `'QA 테스트 소설'` 롤백. ③ **스냅샷 수정/삭제 500**: 북마크/삭제 모두 롤백(`bookmarkRolledBack: true`, `snapRolledBackInList: true`) + 상단 경고 배너 렌더링(단 `DEF-301`/`DEF-302` 참고) + **회차 전환 롤백 가드**: 600ms 지연 삭제 500 중 `ep2` 전환 시 `ep2` 스냅샷 오염 **0건**(`switchGuardClean: true`). ④ **복선·아카이브·캐릭터 연대기 DB 500**: 각각 상단 비침습 경고 배너 노출(`true` 3/3). `pageErrors: []` |
| **A-11** | Split View 휴지통 공유 & 동일 회차 보호 (`QA-14`) | **PASS** | 2패널 Split View(`715px` / `713px`): 양 패널 모두 `Columns2` 아이콘 포함 동일 회차 배지 노출(`badgeCount: 2, badgeHasSvg: true`). 패널 A에서 `ep2` 휴지통 이동 시 양 패널 즉시 `휴지통 (0) → 휴지통 (1)` 동기화(`bothPanelsSyncedTrash1: true`). 패널 B 20번째 문단 클릭 + `scrollTop: 320px` 상태에서 패널 A 1번째 문단 편집 시 → 패널 B 실시간 반영(`true`), **`scrollTop: 320px` (`scrollDelta: 0px`) 보존**, 패널 B 커서 **20번째 문단(`centeredParaIndexInB: 19`) 유지**, 패널 B Undo 스택 비오염(`panelBUndoDisabledBefore: true → After: true`). `pageErrors: []` |
| **A-12** | Split View 전 패널 원격 갱신 (`QA-20`) | **PASS** | 패널 A=`ep1`, 패널 B=`ep2`(`집필실 - 제 2화: 전개`) 상태에서 서버에서 `ep2` 원격 삭제 후 `BroadcastChannel('REMOTE_TAB_SAVED')` → `'최신 내용 불러오기'` 실행 → `reconcilePanelsEpisodeSelection` 동작으로 패널 B가 유효 회차 `ep1`으로 자동 전환(`panelHeadersEp1Count: 2, panelHeadersEp2Count: 0`, 양 패널 정상 렌더링). `pageErrors: []` |
| **A-13** | 1,000화+ 페이지네이션 (`QA-26`) | **PASS** | 1,200행(980~1020번 행 동일 `updated_at: '2026-12-20T12:00:00.000Z'` 경계 포함) 모킹 → 활성 회차 `GET` 정확히 **2회** 호출(`offset=0&limit=1000` → `1000행`, `offset=1000&limit=1000` → `200행`), 두 요청 모두 결정적 정렬 `order=updated_at.asc,id.asc` 적용. 최종 로드 **1,200행**, 고유 ID **1,200건**(중복 **`0건`**, 누락 **`0건`**, 경계 998~1002번 전원 존재 `boundaryPresent: true`), 작품 설정 UI `'1,200화'` 표시 확인. `pageErrors: []` |

---

## 2. 세부 기술 증빙 부록

### 2-1. 네트워크 · 낙관적 잠금 · 페이지네이션 프로토콜 증빙
- **A-01 (Dirty 선별 & `deleted_at: null`)**:
  - 기존 회차 수정: `GET /rest/v1/episodes?...&id=in.(<ep1>)` → `PATCH /rest/v1/episodes?project_id=eq.<pid>&id=eq.<ep1>&updated_at=eq.<known>&deleted_at=is.null` (`body.deleted_at === null`, 미수정 `ep2` 미포함)
  - 신규 회차 생성: `POST /rest/v1/episodes` (`body.length === 1`, `deleted_at: null`, 기존 `ep1`/`ep2` 미포함)
- **A-07 (휴지통 경합 0건)**:
  - 마지막 1개 회차 입력 50ms 직후 휴지통 이동 시 실행 순서: `novelflow:flush-editor-sync` → `onEnsureEpisodesPersisted` → `PATCH /rest/v1/episodes (deleted_at=now, content=최신본)` → `onEpisodesSoftDeleted` 중앙 추적맵/타이머 정리 → `setEpisodes([])`. 후속 1.5초 관찰 구간 동안 `DELETE /rest/v1/episodes?deleted_at=is.null` **0건** 확인.
- **A-08 (2단계 낙관적 잠금)**:
  - 1단계 사전 검증(`serverRow.updated_at !== knownUpdatedAt`) 시 `PATCH/POST` **0건**으로 즉시 중단.
  - 2단계 조건부 업데이트(`PATCH ...&updated_at=eq.<known>&deleted_at=is.null`)에서 TOCTOU 경합으로 `[]`(0행) 반환 시 즉시 최신 서버 행 재조회 후 `EpisodeConflictModal` 노출 확인.
- **A-13 (1,200행 결정적 페이지네이션)**:
  - `@supabase/supabase-js` v2.108 `.range(0, 999)` / `.range(1000, 1999)`는 PostgREST 쿼리 파라미터 `offset=0&limit=1000`, `offset=1000&limit=1000` + `order=updated_at.asc,id.asc`로 전송되며, 동일 `updated_at` 41개 경계 행(980~1020)에서 1건의 누락·중복도 발생하지 않음.

---

## 3. 발견된 결함 전량 목록

> **Blocker: 0건 · Critical: 0건 · Medium: 1건 · Low: 2건 · INFO: 2건**
> *(전량 비차단 항목이며, 원고 영구 유실·무음 덮어쓰기 결함은 0건입니다.)*

| 결함 ID | 심각도 | 파일:라인 | 재현 시나리오 | 작가 피해 영향 | 권장 수정 |
|:---:|:---:|:---|:---|:---|:---|
| **DEF-301** | **Medium** | `src/pages/WorkspacePage.tsx:3508-3532`<br>`src/components/workspace/writingspace/Modals/SnapshotHistoryModal.tsx:98-100` | 1. `이력 (N)` 클릭해 `SnapshotHistoryModal`(`z-[9990]`, `bg-black/70 backdrop-blur-sm`) 오픈<br>2. DB 500 오류 상태에서 스냅샷 북마크 토글 또는 스냅샷 삭제 실행 (`A-10` 실측: `bannerObscuredByModal: true`) | 데이터 롤백 자체는 정상이나, `auxSyncWarning` 상단 배너가 `<main>` 일반 레이어에 렌더링되어 모달 백드롭 뒤로 가려지고 닫기 클릭이 차단됨. 배너는 8초 후 자동 소멸하므로 작가가 모달 안에 머무르면 롤백 원인을 인지하지 못할 수 있음 | `auxSyncWarning`·`storageQuotaWarning` 배너를 `createPortal` 최상위 레이어(`z-[9998]`)로 승격하거나, `SnapshotHistoryModal` 내부 에러 상태 또는 `showAlert`로 즉시 노출 |
| **DEF-302** | **Low** | `src/pages/WorkspacePage.tsx:461-470`<br>`src/components/workspace/WritingSpace.tsx:2711-2714, 2742-2745` | `SnapshotHistoryModal`에서 스냅샷 정보 수정 실패(500) 직후 4초 이내에 스냅샷 삭제 실패(500) 연속 발생 | 두 액션이 동일한 `domain: '스냅샷'`을 공유해 `reportAuxSyncError`의 `4000ms` 도메인 스로틀에 걸리며, 두 번째 서로 다른 실패 안내 문구("스냅샷 삭제에 실패하여 항목이 유지되었습니다.")가 표시되지 않고 첫 문구가 유지됨 | `lastAuxWarningAtByDomainRef`의 스로틀 키를 `${domain}::${message}`로 세분화하여 동일 오류의 반복만 억제하고 서로 다른 실패 문구는 즉시 갱신 |
| **DEF-303** | **Low** | `src/components/workspace/ArchiveManager.tsx:162-163, 194-195, 208-210` | 1. `localStorage` 5MB 포화(`QuotaExceededError`) 상태에서 아카이브 커스텀 태그·유사도 무시 설정 변경<br>2. `archive_settings` 테이블 `upsert` 시 DB 500 오류 발생 | 메인 `archives` 항목 본체는 `WorkspacePage.tsx`에서 `writeLocalOrWarn`·`reportAuxSyncError('아카이브')`로 완벽 보호되나, 보조 설정(`archive_settings`)은 `localStorage.setItem` 직접 호출(미처리 예외 가능) 및 `catch` 내 `console.error` 단독 기록으로 사용자 경고 배너 미노출 | `safeSetItem` + `notifyStorageQuotaExceeded` 적용 및 `archive_settings` `upsert` 실패 시 `novelflow:aux-sync-warning` 이벤트 발행 연동 |
| **DEF-304** | **INFO** | `src/pages/WorkspacePage.tsx:180-188, 2037-2038` | `A-03` 검증 중 관찰: 1화(`orderIndex: 0`)와 2화(`orderIndex: 1`) 중 1화를 수정·복구해 `ep1.updated_at > ep2.updated_at`가 된 뒤 `F5` 새로고침 후 작품 재진입 | 원고 유실은 전혀 없으나, DB 조회 정렬(`order('updated_at', { ascending: true })`)상 `ep2`가 배열 첫 원소가 되어 `reconcilePanelsEpisodeSelection`의 `fallbackEpId`가 1화가 아닌 가장 오래전에 수정된 2화를 자동 선택함 | `reconcilePanelsEpisodeSelection`의 `fallbackEpId` 선정 시 `getOrderedDocumentList(nextEpisodes)[0]?.id`를 우선 사용하여 사이드바 첫 문서가 일관 선택되도록 보완 |
| **DEF-305** | **INFO** | `src/components/workspace/WritingSpace.tsx:1012-1018`<br>`src/pages/WorkspacePage.tsx:1660-1670` | 타이핑 후 `50ms`(0~200ms TipTap 디바운스 구간)에 브라우저 탭 닫기/강제 새로고침(`beforeunload`) 발생 | `WritingSpace.handleBeforeUnload`가 `e.preventDefault()`로 브라우저 이탈 확인창을 띄우고 `flushPendingSyncRef`로 React `setEpisodes`를 예약하므로 일반 사용 시 경고창 표시 중 커밋이 완료됨. 단, `beforeunload` 자체는 동기 종료되어 0ms 강제 이탈 시 React 리렌더 전 `localStorage` 직기록이 완료되지 않을 이론적 여지 존재 | `beforeunload` 시 `WritingSpace`가 최신 `(episodeId, content, charCount)`를 동기 CustomEvent로 전달해 `WorkspacePage`가 React 렌더를 거치지 않고 즉시 `novelflow_episodes_*` / `dirty`를 직기록하도록 보강 가능 |

---

## 4. 세션 3 게이트 판정 요약

- **최종 판정**: **`PASS`** (**Blocker 0건 · Critical 0건 · 원고 유실/덮어쓰기 경로 0건 · `A-01` ~ `A-13` 13/13 전 항목 PASS**)
- **제약 준수 및 정리 확인**:
  - 워크스페이스 앱 소스 파일(`src/` 등) 수정 **0건**
  - 라이브 프로덕션 Supabase DB 요청 **0건** (`context.route('**/*.supabase.co/**')` 100% 차단·모킹)
  - 임시 스크립트(`qa_harness.mjs`, `run_qa_part1.mjs`, `run_qa_part2.mjs`)는 아티팩트 `scratch/`에만 격리 작성
  - 백그라운드 `vite` 서버(`4182`) 및 Chromium 프로세스 종료 완료
