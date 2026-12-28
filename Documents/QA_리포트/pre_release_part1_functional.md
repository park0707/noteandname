# 노벨플로우 집필실 최종 배포 전 점검 — Part 1 리포트 (최종 마감)
**(기능 완성도 · 데이터 무결성 · 저장/복구/충돌 감사 및 결함 6건 일괄 수정·재검증 완료)**

- **최초 감사 일시**: 2026-12-28 13:50 KST (기준 커밋 `ab1a16d` — 1차 판정 `FAIL`, 신규 결함 6건 발굴)
- **수정 및 최종 재검증 마감 일시**: 2026-12-28 14:08 KST (**최종 판정 `PASS`**)
- **참조 기준선**: `Documents/Coding_Rules.md`, `Documents/system_architecture.md`, `Documents/specs/writingspace_db_spec.md`, `Documents/QA_리포트/session7_final_readiness_audit.md`, `Documents/작업 로그/2026-12-28/작업 로그.md`
- **검증 환경**: `dist/` 프로덕션 빌드(`vite preview`) + 실 Chrome + `**/*.supabase.co/**` 100% 네트워크 모킹 격리 (라이브 DB 무오염, 임시 서버/스크립트 종료 완료)
- **기확정 예외**: `DEF-702`(문서 없이 빈 폴더만 있는 작품의 ZIP 내보내기 진입점 미제공)는 의도된 현행 유지 정책으로 결함 미집계. Vercel/도메인/결제/환경변수/OAuth 등 외부 설정은 최후 단계 원칙에 따라 제외.

---

## 1. Part 1 최종 판정 요약

- **최종 판정**: **`PASS`** *(1차 감사 `FAIL` → 발견된 6건 결함 `DEF-P1-01`~`DEF-P1-06` 외과적 수정 완료 → `tsc`/`oxlint`/`vite build` 및 `dist/` 프로덕션 빌드 실 Chrome `V1`~`V6` 전량 `PASS` 확인)*

### 정적 무결성 게이트 실측 (수정 후 최종)
| 검증 항목 | 결과 | 실측 내용 |
|:---|:---:|:---|
| `npx tsc -b` | **PASS** | `TSC_EXIT=0` (0 에러) |
| `npm run lint` (`oxlint`) | **PASS** | `Found 0 warnings and 0 errors` (93 files, 103 rules, 67ms) |
| `npm run build` | **PASS** | `built in 677ms` (`>500 kB` 경고 0건, 순환 청크 경고 0건, `WorkspacePage` `295.50 kB`, `vendor-tiptap` `412.32 kB`) |
| 9개 핵심 파일 `TODO`/`FIXME`/`HACK`/`XXX`/`DUMMY`/`MOCK`/`console.log(` 전수 점검 | **PASS** | **0건** |

### 항목별 통과율 및 결함 잔여 집계
| 구분 | 총 항목 | PASS | FAIL | BLOCKED | 통과율 |
|:---|---:|---:|---:|---:|---:|
| **Phase 1: 분리된 훅·코어 파일 구조 감사** | 9 | **9** | 0 | 0 | **100.0%** |
| **Phase 2: 핵심 시나리오 실 Chrome 검증 (`dist/`)** | 9 | **9** | 0 | 0 | **100.0%** |

| 심각도 | 1차 감사 발견 | 수정 완료 | 잔여 | 결함 ID |
|:---|---:|---:|---:|:---|
| **Blocker** | 0 | 0 | **0** | — |
| **Critical** | 1 | 1 | **0** | `DEF-P1-03` *(해소 완료)* |
| **Major** | 4 | 4 | **0** | `DEF-P1-01`, `DEF-P1-02`, `DEF-P1-04`, `DEF-P1-06` *(전량 해소)* |
| **Minor** | 1 | 1 | **0** | `DEF-P1-05` *(해소 완료)* |
| **합계** *(기확정 예외 `DEF-702` 제외)* | **6** | **6** | **0** | — |

---

## 2. Phase 1: 분리된 훅 및 핵심 모듈 구조 감사 결과 (최종)

| 대상 파일 | 데이터 흐름 및 무결성 최종 검증 결과 | TODO/더미 | 상태 |
|:---|:---|:---:|:---:|
| `src/lib/episodeSyncUtils.ts` | UUID 검증, `DEF-701` shape 가드, `writeLocalOrWarn`, dirty/syncedVersions, 단조 타임스탬프, `DEF-P1-01` `EditorFlushDelta`·`collectEditorFlushDeltas` 비파괴 확장 완료 | 0건 | **PASS** |
| `src/hooks/useEpisodesSync.ts` | 1,000건 페이지네이션, 직렬 저장 체인, `QA-06` 2단계 CAS, `QA-01` 복구, `QA-03` 세션 만료 보호, `QA-08` `Ctrl+S`, `QA-11` 유령 부활 차단, `DEF-P1-01` `flushEditorDeltasSync` 동기 로컬/ref 병합 완료 | 0건 | **PASS** |
| `src/hooks/useCharacterExtract.ts` | 전제조건 검증, 회차 전환 시 `extractRequestSeqRef` 무효화 및 모달/결과 초기화, 1초 쿨다운, 승인 시 연대기·아카이브·`aiAnalyzedHash` 반영 정합 | 0건 | **PASS** |
| `src/pages/WorkspacePage.tsx` | 3대 동기화 훅 조합·`useBlocker`·2탭 `BroadcastChannel` 정상. `DEF-P1-01`(`beforeunload`/`visibilitychange` 동기 델타 수집·병합) 및 `DEF-P1-06`(`loadNodes`·`loadCharacterHistory` 폴백 시 `hydrated*Ref` 고정) 조치 완료 | 0건 | **PASS** |
| `src/hooks/useArchivesSync.ts` | `db_synced` 가드 및 레거시 UUID 마이그레이션 정상. `DEF-P1-06` `catch` 블록 `hydratedArchivesRef.current = fallbackArchives` 고정 완료 | 0건 | **PASS** |
| `src/hooks/useForeshadowingsSync.ts` | `DEF-P1-02`(`novelflow_foreshadowings_db_synced_${projectId}` 가드) 및 `DEF-P1-04`(오프라인 폴백 시 로컬 저장 + `online` 재연결 시 ID 단위 안전 병합·업서트) 조치 완료 | 0건 | **PASS** |
| `src/components/workspace/WritingSpace.tsx` | TipTap v3 독립 인스턴스, Split View 커서/스크롤 보존, 찾기/바꾸기 정상. `DEF-P1-01`(`flushPendingEditorSync` 델타 동기 수집) 및 `DEF-P1-03`(`DiffViewPane` 회차 일치 렌더 가드 + `pre_replace_backup` `episodeId` 태깅) 조치 완료 | 0건 | **PASS** |
| `src/hooks/useEpisodeSnapshots.ts` | 30일 정리, 연타 락, `auto_words`/`auto_time` 자동 스냅샷 정상. `DEF-P1-03`(회차 전환 시 Diff·모달 상태 즉시 초기화, 전체 스냅샷 `episodeId` 부여, `handleRestoreSnapshot` 교차 회차 차단 가드) 조치 완료 | 0건 | **PASS** |
| `src/hooks/useEpisodes.ts` | Soft-Delete 선플러시·복구·영구삭제·비우기·`DEF-704` 정상. `DEF-P1-05`(`handleAddNewItem` 형제 최대 `orderIndex + 1` 명시 할당 + `EpisodeSidebar`/`utils`/`exportDocumentUtils` 추이적 정렬 통일) 조치 완료 | 0건 | **PASS** |

---

## 3. 시나리오별 검증 결과표 (Phase 2 — `dist/` 프로덕션 빌드 실 Chrome)

| ID | 점검 항목 | 검증 방법 | 기대 결과 | 실측 결과 (최종 재검증 반영) | 상태 |
|:---:|:---|:---|:---|:---|:---:|
| **S1** | 회차/폴더 CRUD · 드래그 순서 변경 · 자동 회차 제목(`auto`/`start` · DB 실패 보존/치유) | 정적 추적 + `dist/` 실 Chrome (`V6_DEF_P1_05`) | CRUD·DnD·`start` 모드 치유 및 신규 추가/새로고침 간 순서 일관성 유지 | `V6` 실측: `orderBeforeAdd: ["하늘", "가을"]` → 추가 직후 `["하늘", "가을", "3회차"]` → `F5` 후 `["하늘", "가을", "3회차"]` 완벽 일치 (`pageErrors: 0`, `DEF-P1-05` 해소) | **PASS** |
| **S2** | 원고 입력 · `Ctrl+S` 수동 저장 · 디바운스 자동저장 · 탭 이탈(`beforeunload`/`visibilitychange`) 플러시 | 정적 추적 + `dist/` 실 Chrome (`V2_DEF_P1_01`) | `Ctrl+S`·자동저장 및 0~200ms 입력 직후 `visibilitychange`/`beforeunload` 로컬/DB 즉시 플러시 | `V2` 실측: 0~200ms `visibilitychange(hidden)` 시 `localHasDelta: true`, `dirtyHasEntry: true`, `writesDeltaOnVis: 1`, `dbHasVisDelta: true`; 0~200ms `beforeunload` 시 `defaultPrevented: true`, `localHasDeltaSync: true`, `dirtyHasEntry: true` (`pageErrors: 0`, `DEF-P1-01` 해소) | **PASS** |
| **S3** | 오프라인 편집 → 온라인 `F5` 복구(`EpisodeRecoveryModal`) · 멀티 기기 CAS 충돌(`EpisodeConflictModal`) · 2탭 `BroadcastChannel` | 정적 전수 추적 + `dist/` 실 Chrome (`S3a/b`, 실 2탭 `T8`) | 복구 모달·2단계 CAS 충돌·실 2탭 `BroadcastChannel` 배너 및 반영 정상 | 오프라인 복구·CAS 충돌·실 2탭 `BroadcastChannel`(`bannerVisibleOnTab1: true`, `tab1UpdatedAfterReloadClick: true`) 전원 정상 | **PASS** |
| **S4** | 스냅샷 수동 생성(연타 차단)·자동 스냅샷(`auto_words`/`auto_time`)·`DiffViewPane` 비교·복원 직후 `Ctrl+Z` 원복·삭제/편집 | 정적 추적 + `dist/` 실 Chrome (`V1_DEF_P1_03`, `T7b` `page.clock`) | 연타 차단·`auto_words`/`auto_time`·회차 전환 시 Diff 자동 종료 및 타 회차 보호·동일 회차 복원 직후 `Ctrl+Z` 원복 | `V1` 실측: `diffOpenedOnEp1: true` → 2화 전환 즉시 `diffStillOpenOnEp2: false`, `ep2Intact: true`; 1화 복귀 후 복원→`Ctrl+Z` 시 `ep1RestoredOk: true`, `sameEpCtrlZRevertedOk: true` (`pageErrors: 0`, `DEF-P1-03` 해소). `auto_time` 1분 경과 DB+로컬 정상 | **PASS** |
| **S5** | 찾기/바꾸기(현재/전체 · 일괄 바꾸기 전 자동 백업 스냅샷 · `Ctrl+Z` 1회 원복) | 정적 전수 추적 + `dist/` 실 Chrome | 현재/전체 검색·치환·`pre_replace_backup`·단일 트랜잭션 `Ctrl+Z` 1회 원복 | IME 보호·크로스-태그 스캔·`pre_replace_backup` 생성·1회 `Ctrl+Z` 원복 전원 정상 | **PASS** |
| **S6** | 휴지통 이동·복구·영구삭제·비우기 및 삭제 회차 유령 부활 차단(`QA-11`) | 정적 전수 추적 + `dist/` 실 Chrome | 선플러시→Soft-Delete→고아 부모 승격 복구→영구삭제/비우기→`F5` 유령 부활 0건 | 전 주기 및 `F5` 유령 부활 0건 정상 | **PASS** |
| **S7** | Split View 2분할 동일 회차 실시간 동기화 및 커서/스크롤 보존 | 정적 추적 + `dist/` 실 Chrome (`T6`) | 실시간 동기화 및 비포커스 패널 `scrollTop`·ProseMirror 커서 위치 보존 | `T6` 실측: `pmCount: 2`, `scrollPreserved: true` (`300→300`), `syncedRightEditToLeft: true`, `cursorPreservedAtExactPos: true` | **PASS** |
| **S8** | 작품 내보내기(DOCX/TXT/MD/ZIP) 및 로컬 파일/폴더 가져오기(`LocalImportModal`) | 정적 전수 추적 + `dist/` 실 Chrome | 단건/계층 ZIP 백업 정상, 로컬 `.txt`/`.html` XSS 및 `<head><title>` 누출 차단 | `fflate` UTF-8·예약어 이스케이프·`DOMPurify`·`body` 추출 및 `handleLocalImport` `orderIndex` 할당 정합 *(예외 `DEF-702` 미집계)* | **PASS** |
| **S9** | 복선 설치/회수/목록 및 AI 서사 변화 추출(전제조건·회차 전환 무효화·쿨다운·승인 반영) | 정적 추적 + `dist/` 실 Chrome (`V3_DEF_P1_02`, `V4_DEF_P1_04`, `V5_DEF_P1_06`, AI 추출) | 복선 멀티 기기 삭제 무결성·오프라인 편집 보존/병합·무편집 오탐 업서트 0건·AI 추출 정합 | `V3`: `resurrectedDbCount: 0`, `fsPostAttemptsAfterReload: 0`, `localAfterReload: "[]"`. `V4`: `uneditedFsPosts: 0`, `localSavedOfflinePlant: true`, 재연결 후 `dbTitles: ["타기기 서버 복선", "오프라인신규복선"]` 양측 보존 병합. `V5`: `archivePosts: 0`, `nodePosts: 0`, `historyPosts: 0`, `auxBannerVisible: false` (`pageErrors: 0`, `DEF-P1-02`/`04`/`06` 전량 해소) | **PASS** |

---

## 4. 발견 결함 및 조치 완료 내역 (총 6건 전량 해소)

| 결함 ID | 심각도 | 조치 상태 | 위치 (파일:라인) | 조치 요약 및 실 Chrome 재검증 증빙 |
|:---:|:---:|:---:|:---|:---|
| **DEF-P1-03** | **Critical** | **수정·재검증 완료** | `src/hooks/useEpisodeSnapshots.ts`, `src/components/workspace/WritingSpace.tsx`, `src/components/workspace/writingspace/DiffViewPane.tsx`, `src/components/workspace/types.ts` | `selectedEpisodeId` 변경 시 즉시 `isDiffMode`/`diffTargetSnapshot`/스냅샷 모달 초기화, 모든 `Snapshot`에 선택적 `episodeId?: string` 태깅, `DiffViewPane` 렌더 및 `handleRestoreSnapshot` 교차 회차 복원 이중 차단. (`V1` **PASS**: `diffStillOpenOnEp2: false`, `ep2Intact: true`, `sameEpCtrlZRevertedOk: true`) |
| **DEF-P1-01** | **Major** | **수정·재검증 완료** | `src/lib/episodeSyncUtils.ts`, `src/hooks/useEpisodesSync.ts`, `src/components/workspace/WritingSpace.tsx`, `src/pages/WorkspacePage.tsx` | `collectEditorFlushDeltas()`로 `novelflow:flush-editor-sync`에서 0~200ms 에디터 델타를 동기 수집하고 `flushEditorDeltasSync()`로 `episodesRef`·`localStorage`·`dirty` 메타에 즉시 병합 기록(및 `visibilitychange(hidden)` 시 즉시 DB 플러시). (`V2` **PASS**: `visProbe.localHasDelta: true`, `dbHasVisDelta: true`, `unloadProbe.localHasDeltaSync: true`) |
| **DEF-P1-02** | **Major** | **수정·재검증 완료** | `src/hooks/useForeshadowingsSync.ts` | `novelflow_foreshadowings_db_synced_${projectId}` 가드 도입: DB 0건 & 기동기화 이력 시 로컬 재업서트 차단 및 `'[]'` 정리. (`V3` **PASS**: `syncedFlagSet: "1"`, `resurrectedDbCount: 0`, `fsPostAttemptsAfterReload: 0`) |
| **DEF-P1-04** | **Major** | **수정·재검증 완료** | `src/hooks/useForeshadowingsSync.ts` | 초기 로드 실패 `catch`에서 베이스라인 지문 기록 + `hydratedForeshadowingsRef`/`loadedForeshadowingsProjectIdRef` 설정으로 오프라인 로컬 저장 허용, `online` 재연결 시 서버 목록과 ID 단위 안전 병합(타 기기 신규 보존 + 오프라인 추가/수정/삭제 반영). (`V4` **PASS**: `localSavedOfflinePlant: true`, `dbTitles: ["타기기 서버 복선", "오프라인신규복선"]`) |
| **DEF-P1-06** | **Major** | **수정·재검증 완료** | `src/hooks/useArchivesSync.ts`, `src/pages/WorkspacePage.tsx` | 아카이브·인물관계도·캐릭터 연대기 로드 `catch`에서 단일 `fallback` 배열 참조를 `hydrated*Ref.current`와 `setState`에 동시 설정해 무편집 구캐시 자동 업서트 차단. (`V5` **PASS**: `archivePosts: 0`, `nodePosts: 0`, `historyPosts: 0`, `auxBannerVisible: false`) |
| **DEF-P1-05** | **Minor** | **수정·재검증 완료** | `src/hooks/useEpisodes.ts`, `src/components/workspace/writingspace/EpisodeSidebar.tsx`, `src/components/workspace/utils.ts`, `src/components/workspace/writingspace/exportDocumentUtils.ts` | `handleAddNewItem`·`handleLocalImport`에 형제 `orderIndex` 명시 할당 및 모든 사이드바/내보내기/트리 정렬 비교기를 추이적(`orderIndex` 보유 항목 우선)으로 통일. (`V6` **PASS**: 추가 직후·`F5` 후 모두 `["하늘", "가을", "3회차"]`) |

---

## 5. 추가 엣지 보강 4건 완료 및 실 Chrome 재검증 (`V7`~`V8`)

Part 1 결함 6건 해소 이후 추가로 점검한 잔여 엣지 4건까지 일괄 하드닝을 완료하고 `dist/` 프로덕션 빌드 실 Chrome에서 검증을 마쳤습니다 (`tsc=0`, `oxlint=0 warnings / 0 errors`, `vite build 2.03s`, `V1`~`V8` 8/8 `PASS`, `pageErrors: 0`).

| 보강 항목 | 수정 파일 | 내용 및 실 Chrome 검증 증빙 | 상태 |
|:---|:---|:---|:---:|
| **H-1. 복선 오프라인 dirty `localStorage` 영속화** | `src/hooks/useForeshadowingsSync.ts` | `novelflow_foreshadowings_dirty_${projectId}` (`{ upsertedIds, deletedIds }`) 영속 기록 및 중도 오프라인 실패 재시도 포함. `V7_FS_OFFLINE_F5` 실측: 오프라인 복선 설치 후 `F5` 전체 새로고침 시 `dirtyPersistedBeforeF5: true`, `dirtyClearedAfterF5: true`, `dbTitles: ["타기기 서버 복선 F5", "오프라인F5복선"]` 양측 안전 병합 | **PASS** |
| **H-2. `dirty` 메타 400ms 지연 재기록 미세 레이스 제거** | `src/hooks/useEpisodesSync.ts` | DB 저장 완료(`clearDirtyEpisodesMeta`) 시 대기 중인 `pendingLocalEpisodesPayloadRef.current.dirtyEntries`에서도 완료 ID를 즉시 제거. `V8` 실측: `pagehide` 저장 900ms 후 `staleDirtyAfter900ms: null` | **PASS** |
| **H-3. `character_history_logs` 업서트 전 회차 DB 존재 보장** | `src/pages/WorkspacePage.tsx` | 700ms 연대기 업서트 직전 참조된 `episode_id`에 대해 `handleEnsureEpisodesPersisted(referencedEpisodeIds)` 선행 호출로 신규 회차 FK `23503` 이론적 경합 원천 차단 | **PASS** |
| **H-4. 모바일 iOS Safari `pagehide` 동기 플러시 추가** | `src/pages/WorkspacePage.tsx`, `src/components/workspace/WritingSpace.tsx` | `beforeunload` 미발화 환경(iOS Safari/WebKit) 대응용 `pagehide` 리스너 추가. `V8` 실측: `pagehideProbe.localHasDeltaSync: true`, `dbHasPageHideDelta: true` | **PASS** |

---

## 6. 에이전트 자동화 범위 외 실기·실서버 최종 확인 체크리스트 (사용자 수동 실행용)

1. **실제 OS 한글 IME 조합 중 탭 전환/닫기**: Windows/macOS 실제 한글 입력기에서 마지막 음절 조합 중(커서 밑줄 상태) 탭 전환·닫기 시 마지막 글자 보존 여부 확인.
2. **모바일 iOS Safari(또는 모바일 브라우저) 백그라운드 전환/탭 닫기**: 타이핑 직후 홈 화면 이탈 → 재진입 시 `pagehide`/`visibilitychange` 저장 보존 확인.
3. **실운영 Supabase 라이브 스모크 (최후 단계)**: 테스트용 임시 작품 1개에서 회차 저장·스냅샷·복선·AI 서사 변화 추출 1회 실행 후 테스트 작품 삭제(실 DB RLS·FK·Edge Function 정상 응답 확인).
4. **참고(비결함)**: `@supabase/postgrest-js` v2.108.2의 `GET` CAS 사전 검증 내장 지수 백오프로 오프라인 배지 전환까지 약 7~8초 소요됨.
