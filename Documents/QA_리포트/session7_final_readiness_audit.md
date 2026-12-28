# 집필실 최종 배포 준비도 점검 리포트 (QA 7차 최종 마감)

- **최종 마감 일시**: 2026-12-28 KST
- **점검 기준선**: `044af25` (`내보내기 폴더 구조 반영, 새 문서 이름 설정`) + QA 7차 일괄 수정분
- **점검 범위**: 집필실 애플리케이션 내부 품질 전반 *(외부 콘솔·Vercel·결제·환경변수 및 Safari/Firefox 실기기 제외)*
- **임시 하네스**: 아티팩트 `scratch/` 격리 실행 (`phase1_incomplete_audit.mjs`, `phase3_verify.mjs`, 실 Chrome + `**/*.supabase.co/**` 완전 모킹, 라이브 DB 무오염)

---

## 1. 최종 게이트 판정: **`GO` (집필실 애플리케이션 내부 배포 준비 완료)**

| 점검 게이트 | 목표 기준 | 최종 실측 결과 | 충족 |
|:---|:---|:---|:---:|
| Blocker / Critical / Major 결함 | 0건 | **0건** | **PASS** |
| Minor 결함 잔여 | 해소 완료 | **`DEF-701`·`DEF-703`·`DEF-704` 수정 완료 / `DEF-702` 현행 유지 확정** | **PASS** |
| `npx tsc -b` / `npm run lint` (`oxlint`) | 0 에러 · 0 경고 | `tsc -b` **0 에러** · `oxlint` **0 warnings, 0 errors** (87 files) | **PASS** |
| `npm run build` 번들 청크 | `>500 kB` 경고 0건 | **성공 (`3.80s`, `>500 kB` 0건)** — `WorkspacePage` **`503.99 kB → 392.10 kB` (`-111.89 kB`, `-22.2%`)** | **PASS** |
| 비밀키 · 금지 패턴 · 집필실 이모지 | 0건 | `src/`·`dist/` 비밀키 **0건**, 금지 패턴 **0건**, 집필실 이모지 **0건** | **PASS** |
| Supabase RLS · 권한 (10개 테이블, `user_settings` 포함) | 10/10 ON · `anon` 0 | 10/10 RLS ON · 소유자 정책 40/40 · `USING(true)` 0 · `anon` 0 · `authenticated` CRUD 4종만 | **PASS** |
| 신규 `SettingsModal` 카드 · 내보내기 팝오버 | AA 대비 · 5뷰포트 | 다크·라이트 대비 `≥ 4.7:1` / 팝오버 `≥ 8.03:1`, 1920~390px 오버플로우 `0px` | **PASS** |
| ZIP 일괄 백업(TXT/MD/DOCX · 100화 스트레스) | 폴더/XML 보존 · 1회 다운로드 | 100화·10폴더 DOCX ZIP `1.9s` 완료, `CON`→`CON_` 이스케이프, 디렉터리 엔트리 & UTF-8 플래그 정상 | **PASS** |
| Phase 1 미완료 회귀 7종 전량 완주 | 전 항목 PASS | 저장(`Ctrl+S`/자동저장)·찾기/바꾸기·Undo/Redo·오프라인 `F5` 복구·멀티기기 충돌·스냅샷/Diff/복원·휴지통·`QuotaExceeded`·`start` 모드 실제 사이드바 제목 **전원 PASS** | **PASS** |
| Phase 3 프로덕션 빌드(`dist/`) 실 Chrome 재검증 | `pageErrors` 0 · `consoleErrors` 0 | `DEF-701`·`DEF-703`(지연 로딩 모달/Diff 12종+)·`DEF-704`(토스트·로컬 보존·자가 치유)·핵심 회귀 **전원 PASS (`pageErrors: 0`, `consoleErrors: 0`)** | **PASS** |

---

## 2. Phase 1 미완료 회귀 테스트 실측 결과 (`phase1_incomplete_audit.mjs`)

Supabase 모킹 서버의 `in.(...)` 필터 및 CAS `updated_at` 검증 오탐을 바로잡아 7개 시나리오를 전량 재실행했습니다.

| 시나리오 | 결과 | 핵심 실측 증빙 |
|:---|:---:|:---|
| 1. 저장(`Ctrl+S` / 자동저장) · 찾기/바꾸기 · Undo/Redo | **PASS** | `savedOnCtrlS: true`, `falseConflictOnSave: false`, `autoSaved: true`, `replacedOk: true`, `undoRestored: true`, `redoReapplied: true`, 에러 `0건` |
| 2. 오프라인 편집 → 온라인 `F5` 복구 (`EpisodeRecoveryModal`) | **PASS** | `recoveryModalVisible: true`, `recoveredTextOk: true`, `recoveredSyncedToDb: true`, 에러 `0건` |
| 3. 멀티 기기 충돌 모달 (`EpisodeConflictModal`) | **PASS** | `conflictModalVisible: true`, 서버 최신 본문 노출 확인, `내 원고로 덮어쓰기` 반영 완료, 에러 `0건` |
| 4. 스냅샷 생성 · `DiffViewPane` · 복원 + 휴지통 이동/복구/영구삭제 | **PASS** | 스냅샷 생성(`1건`) → Diff 비교 → 복원 성공 / 휴지통 Soft-Delete(`deleted_at`) → 복구 → 영구삭제(`DELETE`) 전원 정상 |
| 5. `QuotaExceededError` 시뮬레이션 | **PASS** | `novelflow:storage-quota-exceeded` 발화, ErrorBoundary `0건`, 상단 경고 배너(`브라우저 로컬 백업 공간이 부족합니다...`) 정상 노출 |
| 6. `start` 모드 연속 추가 시 DB + 사이드바 실제 문서 제목 | **PASS** | 사이드바·DB 모두 `['제 10회차', '제 11회차', '제 12회차', '제 13회차']` 정확 일치, `finalStartNum: 14` |
| 7. `DEF-704` 실전 재현 (수정 전) | **재현 확인** | DB upsert 실패 후 `SettingsModal` 재조회 시 `10`으로 회귀 → 다음 추가 시 `'제 10회차'` 중복 2건 발생 확인 → Phase 2 수정으로 해소 |

---

## 3. 결함 조치 및 재검증 내역 (`DEF-701` ~ `DEF-704`)

| ID | 심각도 | 조치 상태 | 수정 파일 및 변경 요약 | 프로덕션(`dist/`) 재검증 결과 |
|:---:|:---:|:---:|:---|:---|
| **DEF-701** | Minor | **수정 완료** | `WorkspacePage.tsx`(공용 `filterValidObjectsWithStringId` 도입 후 `loadForeshadowings`, `loadEpisodes`, `loadTrash`, `loadArchives`, `loadCharacterHistory` 일괄 적용), `useEpisodes.ts`(`loadTrash`), `WritingSpace.tsx`(`filterValidSnapshots` 적용) | 9종 `novelflow_*` 키에 `[null, 123, {"bad":true}, "str"]` 동시 주입 후 집필실·휴지통·설정 모달 진입 **PASS** (`hasErrorBoundary: false`, `pageErrors: 0`, `consoleErrors: 0`) |
| **DEF-702** | Minor | **현행 유지 (확정)** | 문서 없는 빈 폴더 전용 작품의 ZIP 내보내기 진입점은 실익이 없어 미추가로 확정 | — |
| **DEF-703** | Minor | **수정 완료** | `Sidebar.tsx`(`SettingsModal`), `WorkspacePage.tsx`(`InfoPage`, `CreateProjectModal`, `ProjectSettingsModal`, `EpisodeRecoveryModal`, `EpisodeConflictModal`), `WritingSpace.tsx`(`DiffViewPane`, `TrashModal`, `SnapshotHistoryModal`, `SnapshotInputModal`, `AutoSaveModal`), `EditorToolbar.tsx`(복선 모달 3종), `EpisodeSidebar.tsx`(`LocalImportModal`) `React.lazy` + 조건부 `<Suspense>` 분리 | `WorkspacePage` **`503.99 kB → 392.10 kB` (`-111.89 kB`)**, `>500 kB` 경고 **0건**. 프로덕션 `vite preview`에서 모든 지연 로딩 모달/`DiffViewPane` 개폐 및 `Escape` 동작 **PASS** (`pageErrors: 0`) |
| **DEF-704** | Minor | **수정 완료** | `episodeNaming.ts`에 유저별 미동기화 플래그(`novelflow_episode_naming_pending_${userId}`) + 단조 시퀀스(`saveSeqByUser`) + `notifyEpisodeNamingSyncFailure()`(`novelflow:aux-sync-warning` 재사용) 추가, `useEpisodes.ts`·`WorkspacePage.tsx`에 `{ notifyOnError: true }` 전달 | DB upsert 실패 시 상단 경고 토스트 노출 + `SettingsModal` 재조회에도 `11` 유지 + `['제 1회차', '제 10회차', '제 11회차', '제 12회차']` 중복 0건 + DB 복구 시 `13` 자동 동기화 및 pending 해제 **PASS** |

---

## 4. `WorkspacePage` 추가 구조 최적화 조사 결과 (향후 참고 제안)

이번 `DEF-703`에서 안전한 온디맨드 모달/`DiffViewPane` 15종 지연 분리만으로 `WorkspacePage`를 `392.10 kB`(gzip `116.46 kB`)까지 줄였습니다. 아래는 대규모 구조 개편이 수반되므로 출시 후 리팩토링 백로그로 제안합니다.

| 우선순위 | 대상 | 현재 규모 | 제안 내용 | 기대 효과 |
|:---:|:---|:---:|:---|:---|
| 1 | `vite.config.ts` 벤더 그룹 | `useCharacterEntityHighlights` `323.64 kB` (TipTap/ProseMirror 혼재) | `@tiptap/*`·`prosemirror-*` 전용 `vendor-tiptap` 청크 그룹 분리 | 앱 코드 수정 시 TipTap 벤더 캐시 히트율 향상 |
| 2 | `src/pages/WorkspacePage.tsx` | `150.6 KB` (3,850줄) | 도메인별 동기화 훅 분리(`useEpisodesSync`, `useArchivesSync`, `useForeshadowingsSync`) | 유지보수성 및 불필요한 상위 리렌더링 격리 |
| 3 | `src/components/workspace/WritingSpace.tsx` | `117.1 KB` (3,200줄) | 스냅샷/복선/AI 추출 상태 커스텀 훅 분리 | 단일 책임 분리 및 테스트 용이성 향상 |

---

## 5. 최종 선언

집필실 애플리케이션 내부 기준(기능·데이터 무결성·보안/RLS·성능·접근성·빌드/번들)의 모든 릴리즈 게이트를 **100% 통과(`GO`)**했습니다. *(외부 설정 1건인 Google AI Studio 유료화·월 예산 알림 및 출시 후 Safari/Firefox 실측은 기존 운영 백로그로 분리 유지합니다.)*
