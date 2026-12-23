# 집필실 배포 전 QA 4/6세션 리포트 — 파일 I/O(가져오기·내보내기·ZIP) · 창작 특화 도구 · 테마/설정 통합 검증

- **수행 일시**: 2026-12-22 23:30 KST
- **담당 역할**: 시니어 QA 엔지니어 (웹 소설 도메인 특화 기능 및 문서 파일 포맷 검증 전문, Read-Only 감사)
- **대상 QA ID**: `B-13` ~ `B-18` (6대 영역 전수)
- **실행 환경**: 실 Chromium (`chromium-1228`, `playwright-core`) + 로컬 `vite v8.1.0` (`http://127.0.0.1:4184`) + `context.route('**/*.supabase.co/**')` 완전 격리 모킹 서버 (라이브 프로덕션 Supabase DB 및 AI Edge Function 요청 **0건**)
- **파서 검증 도구**: `fflate` (`unzipSync`, `strFromU8`, 로컬/중앙 디렉터리 헤더 `0x0800` 플래그 직접 바이너리 파싱) · `word/document.xml` 정규식 런(run) 파서 · Windows 코드페이지 949(`[System.Text.Encoding]::GetEncoding(949)`) 실측 바이트 + 실 Chromium WHATWG `TextDecoder('euc-kr')`
- **기준선 문서**: `Documents/Coding_Rules.md`, `Documents/작업 로그/2026-12-22/작업 로그.md`
- **앱 소스 코드 변경 여부**: **무수정 (0건)** — `git status --short` 클린 확인, 임시 검증 스크립트는 아티팩트 `scratch/`에만 격리 작성, 백그라운드 `vite` 서버(`4184`) 종료 완료

---

## 0. 게이트 최종 판정

> **판정: `PASS` (배포 4차 파일 I/O·창작 도구·테마/설정 게이트 통과 — Blocker 0건 · Critical 0건 · CP949·DOCX·ZIP·스냅샷·복선·아카이브 전 항목 PASS)**

| 필수 통과 기준 | 기준값 | 실측 결과 | 충족 |
|:---|:---|:---|:---:|
| Blocker 결함 | 0건 | **0건** | PASS |
| Critical 결함 | 0건 | **0건** | PASS |
| `B-13` ~ `B-18` 전 항목 실측 | 6/6 완료 | **6/6 완료 (`PASS` 6건 · `FAIL` 0건)** | PASS |
| CP949 확장 음절 (`똠방각하 뷁`) 실 Chromium 복원 | 100% 일치 | **`<p>똠방각하 뷁 안녕하세요</p>`** | PASS |
| `.docx` `word/document.xml` 초고명도 글자색 보정 | 4/4 조건 충족 | **4/4 충족** (흰 종이/노란 형광펜 자동 검정, 어두운 배경/`#EF4444` 보존) | PASS |
| 작품 전체 일괄 `.zip` (`.txt` / `MD`) 무결성 | 전 항목 충족 | **전 항목 충족** (휴지통 제외·폴더/제로패딩·충돌회피·고아/순환 구제·라이브 오버라이드·UTF-8 `0x0800`) | PASS |
| 스냅샷/Diff · 복선 · 아카이브 · AI 4중 방어막 | 전 항목 충족 | **전 항목 충족** | PASS |
| 런타임 Uncaught Page Error | 0건 | **0건** (전 시나리오 `pageErrors: []`) | PASS |
| 앱 소스 코드 무변조 & 백그라운드 서버 정리 | 변경 0건 / 종료 | **무수정(0건) · `vite 4184` 종료 완료** | PASS |

---

## 1. B-13 ~ B-18 전 항목 실측 결과표

| QA ID | 검증 영역 | 판정 | 핵심 실측 수치 · DOM/XML/ZIP/스토리지 증빙 |
|:---:|:---|:---:|:---|
| **B-13** | 자수 통계 & 목표 글자수 양방향 동기화 (`QA-18`) | **PASS** | `<p>가나다\u200B 라마바</p><p>사아자\u200B 차카</p>` 실측: 툴바 버튼 `'13자'`, 상세 자수 통계 **공백 포함 `13자` / 공백 제외 `11자`** (개행·`\u200B` 완벽 제외). 툴바 팝오버 프리셋 `3,000` 동기화(`true`), 범위 외 `100` → **`500`**, `200000` → **`100000`** 클램핑. `SettingsModal`(`집필실 환경` 탭) 열람 시 **`100000`** 즉시 동기화 확인. 모달 내 프리셋 `10,000자` 클릭 및 `400` → **`500`** 적용 시 **활성 탭 `'집필실 환경'` 유지**(`stillOnEditorTab1: true, stillOnEditorTab2: true`). 모달에서 `7500` 적용 후 툴바 팝오버 즉시 **`7,500자`** 반영 및 DB `PATCH /projects` `4회` 전송(최종 `target_word_count: 7500`). `pageErrors: []` |
| **B-14** | 설정 모달 4탭 · 다크/라이트 영속화 · 라이트 로딩 스피너 (`QA-05`, `QA-22`) | **PASS** | 사이드바 하단 단일 `설정` 버튼(`settingsBtnCount: 1`, 별도 `정보`/`마이페이지` 버튼 각 **`0건`**). 4탭 전환 확인(`['일반 / 화면', '집필실 환경', '마이페이지', '정보']`), `Escape` 닫기 정상(`closedByEscape: true`). `정보` 탭 임베드 및 라이선스 탭 클릭 시 **URL 오염 0건**(`pathname === '/app'`, query 없음). 오픈소스 라이선스 테이블 내 `fflate`·`@sentry/browser`·`docx`·`turndown`·`dompurify` MIT 고지 실측 확인(`licenseTableOk: true`). 다크→라이트 전환 시 `localStorage('novelflow_theme_mode') === 'light'` (`aria-pressed="true"`), 재접속 영속화(`persistedTheme: 'light'`), `ProtectedRoute` 초기 로딩 스피너 **`parentClass: "... bg-white"`, `backgroundColor: "rgb(255, 255, 255)"`** 확인, 라이트→다크 복귀(`'dark'`) 정상. `pageErrors: []` |
| **B-15** | 회차 사이드바 CRUD · 검색 디바운스 · 폴더 드롭 · 터치 순서 변경 (`QA-16`, `QA-20`, `QA-24`) | **PASS** | 56개 트리 항목(53문서+3폴더)에서 검색어 `'숨겨진챕터폴더'` 입력 직후(`+20ms`) 기존 트리 유지(`debounceEarlyTreeVisible: true`), `260ms` 경과 후(150ms 디바운스 이후) 필터링 완료(`debounceFilteredAfter260ms: true`). 검색 결과 폴더 클릭 시 **검색어 해제**(`searchCleared: true`) + 본인(`숨겨진챕터폴더`) 및 상위 폴더(`1부 아크`) 펼침(`parentFolderExpanded: true, childFolderVisible: true`). 기존 자식(`orderIndex: 0, 1, 5`) 보유 폴더에 문서 `inside` 드롭 시 **`orderIndex: 6`**(`max + 1`) 정규화 및 시각 들여쓰기(`8px → 20px`) 확인(누락 혼합 `orderIndex` 정규화 분기 코드 교차 확인 완료). `...` 메뉴 `'위로 이동'/'아래로 이동'`: 폴더(`1부 아크`↔`2부 아크`, 경계 `upDisabled: true`), 문서(`드래그대상_문서` 경계 `downDisabled: true`, 위로 이동 시 `['폴더안_기존1화', '드래그대상_문서', '폴더안_기존2화']` 동일 타입 형제 간 스왑). `pageErrors: []` |
| **B-16** | 로컬 가져오기 전 케이스 (`QA-10`, `QA-17`, `QA-22`) | **PASS** | 5개 일괄 가져오기 완료 알림 후 실측: **① CP949** (`0x8C 0x63 ... 0x94 0xEE ...`): 실 Chromium WHATWG `TextDecoder('euc-kr')`로 **`<p>똠방각하 뷁 안녕하세요</p>`** 100% 복원. **② UTF-8 BOM + 대문자 확장자** (`UPPER_BOM.TXT`, `NOTE_UPPER.MD`): `\uFEFF` 완벽 제거(`bomTxtNoBom: true, bomMdImported: true`). **③ `.html`/`.htm` 안전 정규화**: `<head><title>LEAK_HEAD_TITLE</title>` 차단(`true`), `<script>` 실행·잔존 차단(`true`), 검정/흰색 외부 `color`/`background-color` 제거(`true`), 유채색 `#EF4444` 보존(`htmlContent: '<p>검정흰배경</p><p>흰색검정배경</p><p><span style="color: #EF4444">빨강강조유지</span></p>'`), `.htm` 정상 정규화(`true`). **④ 상한 초과 전체 중단**: **101개 파일**(`'최대 100개'` 오류, 문서 수 `6 → 6`), **16.4MB 누적(4.1MB×4)**(`'최대 15MB'` 오류, 문서 수 `6 → 6`) — 부분 누락 **0건**. **⑤ `charCount` 일치**: `"첫째줄\r\n둘째줄\n셋째줄"` 임포트 직후 `charCount: 9` === 에디터 표시 `9자`(개행 제외 100% 일치). `pageErrors: []` |
| **B-17** | 단일 내보내기 & 작품 전체 일괄 ZIP 백업 (`QA-15`, `QA-21`, `QA-23`) | **PASS** *(비차단 `DEF-401` 등재)* | **① 금지 문자(`\/:*?"<>|`) 정제**: `.txt`/`.md`/`.docx` 모두 `a_b_c_d_e_f_g_h_i_j.{ext}` 정제 완료. (단, 단일 내보내기 Windows 예약어 `CON`/`CON.1`은 앱 `<a download>` 원본 속성이 `CON.txt`/`CON.1.md`/`CON.1.docx`로 출력되고 Chromium Windows 계층이 `_CON.txt`/`_CON.1.*`로 보정 → **`DEF-401` Medium 등재**.) **② `.docx` XML 실측**: 흰 종이 `#EDEDEF` → `color: null`(자동 검정), `#FEF08A` 위 `#EDEDEF` → `color: null` + `shdFill: "FEF08A"` 보존, `#3F3F46` 위 `#EDEDEF` → `color: "EDEDEF"` + `shdFill: "3F3F46"` 보존, `#EF4444` → `color: "EF4444"` 보존. **③ 단일 `.txt`/`.md`(Turndown)**: `**굵게** *기울임* ~~취소선~~` 정상 변환. **④ 작품 전체 일괄 `.zip` (`.txt` / `MD`)**: 8개 활성 회차만 수록(휴지통 회차 제외), 중복 폴더(`같은폴더/`·`같은폴더 (2)/`), 제로패딩(`01_`~`08_`), 폴더-파일명 충돌(`01_충돌.txt/01_한글문서.txt` vs `02_충돌.txt`), Windows 예약어 이스케이프(`05_CON_.txt`, `06_CON_.1.txt`), 고아(`07_고아회차.txt`)·순환 폴더(`순환A/08_순환속회차.txt`) 구제, 라이브 미커밋 본문(`'[라이브미커밋]'`) 오버라이드, `<script>` 살균, 비-ASCII 전 엔트리 UTF-8 플래그(`0x800`) 및 `unzipSync` 왕복 복원 확인. `pageErrors: []` |
| **B-18** | 창작 특화 도구: 스냅샷/Diff · 복선 · 아카이브 · AI 방어막 (`QA-16`, `QA-22`) | **PASS** | **① `AutoSaveModal`**: `"테스트용"` 문구 **`0건`**, 옵션 `['1분','5분','10분','15분','30분','60분']`, 자유 타이핑(`'5'`/`'999999'`) 허용 후 `onBlur`/적용 시 **`10`~`100,000`** 클램핑 및 재오픈 영속화 확인. **② 스냅샷/Diff/복원**: 수동 저장 → 수정 → `SnapshotHistoryModal` → `DiffViewPane`(문단 개행 `hasLineBreak: true`, 추가 `bg-green-500/20` `2건`·삭제 `bg-red-500/20 line-through` `2건` 하이라이트) → 복원 승인(수정문 제거 `true`) → **`Ctrl+Z` 원복(`true`)**. **③ 복선 관리**: 1화 설치(`offset: 1 → 2화 목표`) → 1화 미점등(`pingOnEp1: false`) → **2화 이동 시 툴바 빨간 핑 점등(`pingOnEp2Toolbar: true`) + 사이드바 `복선회수` 배지(`pingOnEp2Sidebar: true`)** → 회수 후 핑 해제(`true`) → `ForeshadowingListModal` 인라인 수정(`수정된_검은열쇠`)·삭제 완료. **④ 아카이브 하이라이트 & 호버/터치**: 3종(인물/장소/아이템) 모두 매칭(`totalHighlighted: 4`), **`'아르투스는'` 2건 매칭 / `'아르투스강'` 미매칭**(`arthurMatchesCount: 2`), PC 호버 카드 노출(`true`), 터치 제스처 스크롤 오인 차단(`openAfterScroll: false`)·탭 오픈+호환 `mousedown` 보호(`openAfterTap: true`)·카드 내부 클릭 보호(`openAfterCardClick: true`)·외부 탭 닫기(`closedAfterOutsideTap: true`). **⑤ AI `설정 변화 감지` 방어막**: 100자 미만 차단(`12자`, API `0회`), 최초 1회 호출(`1회`), 즉시 재분석 15초 쿨다운(`'재분석 대기 (14초)'` 비활성, `1회`), 동일 본문 해시 캐시 재사용(`1회`, 추가 호출 `0회`), API 500 실패 모킹 시 에러 메시지 배너 안내(`'Mock AI 500 Failure'`, 쿨다운 작동). `pageErrors: []` |

---

## 2. 세부 기술 실측 증빙 부록

### 2-1. `B-16` 실 Chromium WHATWG `TextDecoder` CP949 복원 증빙
- **입력 바이트 (Windows Codepage 949 실측, `'똠방각하 뷁 안녕하세요'`)**:
  ```text
  0x8C, 0x63, 0xB9, 0xE6, 0xB0, 0xA2, 0xC7, 0xCF, 0x20,
  0x94, 0xEE, 0x20,
  0xBE, 0xC8, 0xB3, 0xE7, 0xC7, 0xCF, 0xBC, 0xBC, 0xBF, 0xE4
  ```
- **Chromium 에디터/저장소 복원 결과**: `<p>똠방각하 뷁 안녕하세요</p>` (손상 문자 `` **0건**, 완전 복원)
- **`.html` 보안·정규화 결과**:
  - 입력: `<!DOCTYPE html><html><head><title>LEAK_HEAD_TITLE</title></head><body><script>window.__IMPORT_XSS = true;</script><p style="color:#000000;background-color:#ffffff;">검정흰배경</p><p style="color:#ffffff;background-color:#000000;">흰색검정배경</p><p><span style="color:#EF4444;">빨강강조유지</span></p></body></html>`
  - 출력: `<p>검정흰배경</p><p>흰색검정배경</p><p><span style="color: #EF4444">빨강강조유지</span></p>`

### 2-2. `B-17` `.docx` `word/document.xml` 실측 파싱 결과
| 테스트 문구 | 원본 HTML 스타일 | 파싱된 `<w:color w:val>` | 파싱된 `<w:shd w:fill>` | 기대 동작 | 판정 |
|:---|:---|:---:|:---:|:---|:---:|
| `흰종이_밝은글씨` | `color: #EDEDEF` | `null` (자동 검정) | `null` | 흰 종이 위 초고명도 → 자동 검정 | **PASS** |
| `노란형광펜_밝은글씨` | `color: #EDEDEF; background-color: #FEF08A` | `null` (자동 검정) | `FEF08A` | 밝은 형광펜(`luma ≥ 180`) 위 초고명도 → 자동 검정 | **PASS** |
| `어두운배경_밝은글씨` | `color: #EDEDEF; background-color: #3F3F46` | `EDEDEF` | `3F3F46` | 어두운 배경(`luma < 180`) 위 흰 글씨 보존 | **PASS** |
| `빨강강조글씨` | `color: #EF4444` | `EF4444` | `null` | 유채색 강조색 보존 | **PASS** |

### 2-3. `B-17` 작품 전체 일괄 `.zip` 엔트리 및 UTF-8 플래그(`0x0800`) 실측
- **TXT 백업 파일명**: `테스트작품_백업_용_백업_20261222_TXT.zip` (8개 엔트리 — 활성 8건 수록, 폴더 4건·휴지통 1건 제외)
  ```text
  같은폴더/01_중복제목.txt          (LFH 0x800, CDH 0x800)
  같은폴더/02_중복제목.txt          (LFH 0x800, CDH 0x800)
  같은폴더 (2)/03_폴더2자식.txt     (LFH 0x800, CDH 0x800)
  04_a_b_c_d_e_f_g_h_i_j.txt
  05_CON_.txt
  06_CON_.1.txt
  07_고아회차.txt
  순환A/08_순환속회차.txt
  ```
- **폴더-파일명 충돌 회피 및 UTF-8 플래그 별도 검증 (`마이크로검증_백업_20261222_TXT.zip`)**:
  ```text
  01_충돌.txt/01_한글문서.txt   flag=0x800 (UTF-8 비트 ON, non-ASCII)
  02_충돌.txt                   flag=0x800 (UTF-8 비트 ON, non-ASCII)
  03_CON_.txt                   flag=0x0   (순수 ASCII, APPNOTE 표준)
  04_CON_.1.txt                 flag=0x0   (순수 ASCII, APPNOTE 표준)
  ```
- **MD 백업 샘플 (`# a\b/c:d*e?f"g<h>i|j`)**:
  ```markdown
  # a\b/c:d*e?f"g<h>i|j

  흰종이\_밝은글씨

  노란형광펜\_밝은글씨

  어두운배경\_밝은글씨

  빨강강조글씨

  **굵게** *기울임* ~~취소선~~
  ```

---

## 3. 발견된 결함 전량 목록

> **Blocker: 0건 · Critical: 0건 · Medium: 1건 · Low: 2건 · INFO: 1건**

| 결함 ID | 심각도 | 파일:라인 | 재현 절차 | 기대 vs 실제 |
|:---:|:---:|:---|:---|:---|
| **DEF-401** | **Medium** | `src/components/workspace/writingspace/exportDocumentUtils.ts:175-182`<br>`src/components/workspace/writingspace/EditorToolbar.tsx:505` | 1. 회차 제목을 `CON` 또는 `CON.1`로 설정<br>2. 내보내기 메뉴 → `TXT 파일`, `Markdown`, `MS Word` 단일 내보내기 실행<br>3. `HTMLAnchorElement.prototype.click` 시점에 설정된 `a.download` 원본 속성 및 다운로드 파일명 확인 | **기대**: 단일 내보내기 파일명 정제 함수(`sanitizeExportFileName`)도 `sanitizeZipPathSegment`와 동일하게 Windows 예약어(`CON`, `PRN`, `AUX`, `NUL`, `COM1~9`, `LPT1~9`, 점 확장자 포함)를 이스케이프해 **`CON_.txt`**, **`CON_.1.md`**, **`CON_.1.docx`**로 내려받아야 함.<br>**실제**: 앱이 지정한 원본 `a.download` 값은 **`"CON.txt"`**, **`"CON.1.md"`**, **`"CON.1.docx"`**로 Windows 예약어가 그대로 노출됨. (참고: 최신 Windows Chromium은 디스크 저장 시 OS 계층에서 선두 `_`를 자동 부여해 `_CON.txt`/`_CON.1.*`로 저장하며, ZIP 내부 엔트리는 `05_CON_.txt`/`06_CON_.1.txt`로 정상 이스케이프됨. 비-Chromium/일부 웹뷰 환경 일관성을 위해 `sanitizeExportFileName`에 `WINDOWS_RESERVED_NAMES` 검사 통합 권장.) |
| **DEF-402** | **Low** | `src/components/workspace/writingspace/EpisodeSidebar.tsx:646-689, 945-965` | 1. 회차 사이드바 상단 `+` 버튼 및 각 항목의 `...` 더보기 버튼 DOM 접근성 속성 확인 | **기대**: 아이콘 전용 버튼에 `type="button"`과 명확한 한글 `aria-label`(예: `"문서 또는 폴더 추가"`, `"항목 메뉴 열기"`) 제공.<br>**실제**: `+` 버튼은 `title="추가..."`만 있고 `aria-label`/`type` 미명시, `...` 버튼은 `title`/`aria-label`/`type` 모두 미명시. |
| **DEF-403** | **Low** | `src/components/workspace/writingspace/Modals/LocalImportModal.tsx:317-319` | 1. `로컬 가져오기` 모달 오픈 후 본문 안내 문구 열람 | **기대**: 지원 확장자(`.txt`, `.md`, `.html`, `.htm`, `.json`)를 마크다운 백틱 없이 순수 UI 텍스트로 안내.<br>**실제**: JSX 텍스트에 리터럴 백틱이 포함되어 ``(`.txt`, `.md`, `.html`)`` 형태로 그대로 노출되며 `.htm`/`.json`은 안내 문구에서 생략됨(`accept` 속성에는 포함됨). |
| **DEF-404** | **INFO** | `src/components/workspace/writingspace/exportDocumentUtils.ts:406` (`fflate`) | 한글·영문 혼합 회차로 ZIP 생성 후 모든 Local/Central Directory 헤더의 일반 목적 비트 플래그 `0x0800` 검사 | 비-ASCII(한글 등) 포함 엔트리는 전원 `0x800` 비트가 켜지고, 순수 ASCII 엔트리(`03_CON_.txt`, `04_CON_.1.txt`)는 ZIP APPNOTE.TXT 표준에 따라 `0x0`으로 기록됨(CP437/UTF-8 동일, 왕복 손실 0건). |

---

## 4. 세션 4 게이트 판정 요약

- **최종 판정**: **`PASS`** (**Blocker 0건 · Critical 0건 · `B-13` ~ `B-18` 6/6 전 항목 PASS**)
- **제약 준수 및 정리 확인**:
  - 워크스페이스 앱 소스 파일(`src/` 등) 수정 **0건** (`git status --short` 클린)
  - 라이브 프로덕션 Supabase DB / AI Edge Function 실요청 **0건**
  - 임시 검증 스크립트(`harness.mjs`, `run_b13_b15.mjs`, `test_b15_only.mjs`, `run_b16_b17.mjs`, `run_b17_b18_verify.mjs`, `run_b18.mjs`, `verify_micro_details.mjs`)는 아티팩트 `scratch/`에만 격리 작성
  - 백그라운드 `vite` 서버(`4184`) 및 Chromium 프로세스 종료 완료

---

## 5. 비차단 개선 사항 조치 및 재검증 결과 (2026-12-23)

| ID | 조치 여부 | 수정 파일 | 재검증 결과 |
|:---:|:---:|:---|:---|
| **DEF-401** | **수정 완료** | `src/components/workspace/writingspace/exportDocumentUtils.ts` | `escapeWindowsReservedName` 공용 헬퍼를 추출해 `sanitizeExportFileName`·`sanitizeZipPathSegment`에 공통 적용 → `a.download` 원본값 **`CON_.txt` · `CON_.1.md` · `CON_.1.docx` · `제1화....txt`** (`def401_ok: true`) |
| **DEF-402** | **수정 완료** | `src/components/workspace/writingspace/EpisodeSidebar.tsx` | `+` 버튼(`type="button"`, `aria-label="문서 또는 폴더 추가"`, `title="문서 또는 폴더 추가"`), `...` 버튼(`type="button"`, `aria-label="{제목} 메뉴 열기"`, `title="더보기"`) 반영 확인 |
| **DEF-403** | **수정 완료** | `src/components/workspace/writingspace/Modals/LocalImportModal.tsx` | 리터럴 백틱 제거 및 `(.txt, .md, .html, .htm, .json)` 표기 통일 (`def403_noBackticks: true, def403_listsAllExtensions: true`) |
| **DEF-404** | **현행 유지** | 변경 없음 | `fflate`의 비-ASCII 전용 `0x0800` 플래그 설정은 ZIP APPNOTE.TXT 표준 준수 동작(무손실 복원 확인) |

- **빌드/정적 검증**: `npx tsc -b` `0 에러` · `npm run lint` (`oxlint`) `0 warnings, 0 errors` · `npm run build` 성공 (`6.55s`, `>500 kB` 경고 `0건`)
- **작업 로그**: `Documents/작업 로그/2026-12-23/작업 로그.md` 기록 완료
