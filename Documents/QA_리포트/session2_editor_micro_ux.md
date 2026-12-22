# 집필실 배포 전 QA 2/6세션 리포트 — 에디터 미세 기능 · 폰트 20종 · 서식 · 한글 IME · 붙여넣기/XSS

- **수행 일시**: 2026-12-22 15:45 KST
- **담당 역할**: 시니어 QA 자동화 엔지니어 (TipTap/ProseMirror · CJK IME 전문, Read-Only 감사)
- **대상 QA ID**: `B-01` ~ `B-12` (12종 전수)
- **실행 환경**: 실 Chromium (`chromium-1228`, Playwright) + 로컬 `vite v8.1.0` 모듈 하네스 (원본 `WritingSpace` · `EditorToolbar` · `MainEditorCanvas` · `FindReplaceBar` · `SettingsModal` · `createEditorExtensions` · `DEFAULT_FONTS` 무변조 실행)
- **기준선 문서**: `Documents/Coding_Rules.md`, `Documents/작업 로그/2026-12-21/작업 로그.md`, `Documents/작업 로그/2026-12-22/작업 로그.md`
- **앱 소스 코드 변경 여부**: **없음 (`src/` 무수정 준수 — 임시 스크립트는 아티팩트 `scratch/` 전용, 백그라운드 Vite 서버·Chromium 종료 완료)**

---

## 0. 게이트 최종 판정

> **판정: `CONDITIONAL PASS` (통과 기준 충족 — Blocker 0건 · Critical 0건 · B-01~B-12 전 항목 실측 완료)**

| 필수 통과 기준 | 기준값 | 실측 결과 | 충족 |
|:---|:---|:---|:---:|
| Blocker 결함 | 0건 | **0건** | PASS |
| Critical 결함 | 0건 | **0건** | PASS |
| B-01 ~ B-12 전 항목 실측 | 12/12 완료 | **12/12 완료** (`PASS` 11건 · `FAIL` 1건[`B-03` Medium 2 · Low 2]) | PASS |
| 런타임 Console / Page Error | 0건 | **Console Error 0건 · Page Error 0건** | PASS |

- **요약**: 20종 웹폰트·커스텀 폰트(Split View 동기화 포함)·인라인/문단 서식·서식지우기·17종 스와치 접근성·연속 한글 IME 0ms 조합 및 하이라이트 비간섭·Undo/Redo 격리·외부/내부 붙여넣기 & XSS 방어·크로스-태그 검색/치환/`pre_replace_backup`·제목/연도/연호 인라인 편집·집중/타이프라이터/좁은 창 툴바 스크롤은 **전 항목 정상 통과**했습니다.
- **발견 결함**: `B-03`(폰트 크기 `<input>`)에서 **Medium 2건**(한글 IME 조합 중 `Enter` 미방어, `mixed` 다중 크기 선택 + 비숫자 입력 시 `16px` 덮어쓰기 오염) 및 **Low 2건**(음수/오타 `-5` 입력 시 `100px` 급변, `▲`/`▼` 스핀 버튼 `type="button"`/`aria-label`/`title` 누락)이 실측 재현되어 하단 3절에 상세 증빙과 함께 기록했습니다.

---

## 1. B-01 ~ B-12 전 항목 실측 결과표

| QA ID | 검증 시나리오 | 판정 | 핵심 실측 수치 및 DOM/HTML 증빙 |
|:---:|:---|:---:|:---|
| **B-01** | 기본 폰트 20종 전수 (HTTP 200 · `document.fonts` · 선택 격리 · 단일 웨이트 Bold/Italic) | **PASS** | `DEFAULT_FONTS` **20/20** `document.fonts.load` 성공(`loaded400: true`), Google Fonts CSS `HTTP 200` (`16` 패밀리 포함), `src/index.css` CDN URL **11/11 `HTTP 200`**, 브라우저 실측 폰트 네트워크 응답 **87/87 `HTTP 200`** (비-200 **0건**). 문단1 `나눔명조` 변경 시 문단1 `"Nanum Myeongjo"` / 문단2 `"Nanum Gothic"`(인라인 `<span>` 미생성) / 제목 `<input>` `Outfit, sans-serif` 비오염. 단일 웨이트 8종(`RIDIBatang`, `Song Myung`, `Gowun Dodum`, `Black Han Sans`, `Jua`, `Do Hyeon`, `Nanum Pen Script`, `Yeon Sung`) 전원 `<strong>`/`<em>` 적용 시 `fontWeight: 700`, `fontStyle: italic`, `fontSynthesis: weight style small-caps`, 렌더링 박스 폭 `90.3~134.4px` · 높이 `16~24px` 정상(깨짐 0건) |
| **B-02** | 커스텀 폰트 (1.6MB·`.txt` 차단, `.woff2` 업로드·복원·최근 3종·삭제·Split View 동기화) | **PASS** | `1.60MB` `.woff2` → `role="alertdialog"` `'폰트 용량 초과 (최대 1.5MB)'` 차단. `.txt` → `'지원하지 않는 파일 형식'` 차단. 정상 `MyCustomNovelFont.woff2`(`180,600B`) 업로드 → 라이선스 확인 후 즉시 적용(`computed: MyCustomNovelFont`), `document.fonts` `loaded: true`, `recentFontIds` 길이 **3건** 상한 유지, Split View 패널 2 드롭다운 즉시 노출(`true`). 새로고침 후 `localStorage`·`document.fonts`·드롭다운 복원 확인. `Trash2`(`aria-label="MyCustomNovelFont 폰트 삭제"`) 삭제 시 패널 1/패널 2 모두 `0건`, `localStorage` `null`, `recentFontIds` 자동 제거, `document.fonts` 제거 확인 |
| **B-03** | 폰트 크기 & 고정폭 툴바 (`1~100`/`0`/`101`/`abc`/`▲▼`/`mixed`/X좌표 0px/IME·0 엣지) | **FAIL** | 정상 입력 `1`→`1px`, `16`→`16px`, `40`→`40px`, `100`→`100px`, `101`→`100px` 클램핑, `0`·`00`·빈칸은 블러 시 직전값(`40px`/`24px`/`16px`/`mixed:''`) 복구. `▲/▼` 스핀 `16→17→16`, 상한 `100→100`, 하한 `1→1`. 다중 선택 `mixed` 시 인풋 `""` · 폰트 `'여러 폰트'`. **`송명 9px`↔`IBM Plex Sans KR 100px` 전환 시 툴바 우측 버튼 X좌표 최대 이동량 `0px`** (`fontBtn: 136px`, `sizeInput: 44px`, `Bold: 487px`, `AlignLeft: 620px`, `서식지우기: 901.67px`, `찾기: 1130.08px` 완전 고정). **결함 검출**: ① IME 조합 중 `Enter` 가드 누락(`blurredDuringComposingEnter: true`, **DEF-201**), ② `mixed` 상태에서 비숫자(`a`) 입력 시 `'16'` 치환 후 블러 때 `p0(30px)→16px` 오염(**DEF-202**), ③ `-5` 입력 시 `245→100px` 급변(**DEF-203**), ④ `▲/▼` 스핀 버튼 `type`/`aria-label`/`title` 누락(**DEF-204**) |
| **B-04** | 인라인 서식 & 서식지우기 (`Ctrl+B/I/U`, 취소선, `aria-pressed`, `나눔명조 30px` 보존) | **PASS** | `Ctrl+B`→`I`→`U`→취소선 순차 중첩 시 `aria-pressed="true"` 4/4 동기화, 중첩 중 `Ctrl+I` 단독 해제 시 `italic="false"`·나머지 3종 `"true"` 유지. `나눔명조 30px`+`B/I/U/S`+`#EF4444`+`#FEF08A` 상태에서 `[서식지우기]` 실행 후 결과 HTML: `<span style="font-size: 30px; font-family: &quot;Nanum Myeongjo&quot;;">첫 번째 문단입니다.</span>` (`<strong>/<em>/<u>/<s>/color/background-color` 전량 제거, `aria-pressed` 6/6 `"false"`, `Nanum Myeongjo`·`30px` 100% 보존) |
| **B-05** | 글자색·형광펜·스와치 접근성 (8색+초기화, 7색+지우기, 17종 버튼 접근성) | **PASS** | 글자색 팝오버 9개(초기화 `RotateCcw` 1 + 색상 8) + 형광펜 팝오버 8개(지우기 1 + 색상 7) = **총 17/17 `<button type="button">`**, **17/17 한글 `aria-label` 보유**. 글자색 8/8 적용(`aria-pressed="true"`) 및 `기본 색상 초기화` 해제(`aria-pressed="false"`, 인라인 span 제거), 형광펜 7/7 적용(`aria-pressed="true"`) 및 `형광펜 지우기` 해제(`aria-pressed="false"`) 확인 |
| **B-06** | 문단 서식 (정렬 4종 · 들여쓰기 0~6 · 줄간격 5종 · 편집 폭 3종 · 새로고침 영속화) | **PASS** | 정렬 4종(`left`/`center`/`right`/`justify`) 클릭 시 각각 `aria-pressed="true"` 및 `computedTextAlign` 일치. 들여쓰기 `0→6`단계 `margin-left`: `0px→40px→80px→120px→160px→200px→240px` (`0`단계 `outdentDisabled: true`, `6`단계 `indentDisabled: true`), 내어쓰기 `6→0` 복원 정상. 줄간격 5종(`1.2/1.5/1.8/2.0/2.5`) 및 `SettingsModal` 편집 폭 3종(`narrow: 576px / max-w-xl`, `normal: 768px / max-w-3xl`, `wide: 1024px / max-w-5xl`) 라이브 동기화 + 새로고침 후 `lineHeight=2.5`, `maxWidth=1024px(max-w-5xl)` 영속화 확인 |
| **B-07** | 한글 IME 스트레스 (빈 커서 40px 캐럿 · 0ms 연속 조합 · 하이라이트 비간섭 · 조합 중 특수키) | **PASS** | 빈 문단 `16→40px` 적용 시 `<p>` 높이 **`72px`** (`40×1.8`, `computedFontSize: 40px`). CDP `Input.imeSetComposition` 0ms 연속 조합(`한`→`글`→`테`) 결과 `<span style="font-size: 40px;">한글테</span>` (3음절 전원 **`40px`** 보존). 검색(`주인공` 1건)+엔티티(`아르투스` 1건) 하이라이트 활성 상태에서 조합 중 데코레이션 변이 0건(`searchCount: 1, entityCount: 1`), 조합 완료 후 `주인공 아르투스는 검을 들었다.아르투스 주인공` 무손상 커밋 및 재스캔(`searchCount: 2, entityCount: 2`) 정상. 조합 중 `Escape`(찾기 바 유지 `true`), `Backspace`(기확정 본문 보존 `true`), `Enter`(정상 개행 2문단), `Ctrl+S`(토스트 `'저장됨'`, 조합 음절 `테→텐` 최종 무손상 반영 — `DEF-206` 참고) 확인 |
| **B-08** | Undo/Redo & 격리 (`Ctrl+Z/Y/Shift+Z`, 회차 전환 격리, 치환/스냅샷 1회 원복, Diff 차단) | **PASS** | `AAA`→(600ms)→`BBB` 입력 후 `Ctrl+Z`→`AAA`, `Ctrl+Y`→`AAABBB`, `Ctrl+Z`→`Ctrl+Shift+Z`→`AAABBB`. 회차 `ep-1→ep-2` 전환 직후 Undo 버튼 `disabled`(`canUndo: false`), `Ctrl+Z` 실행 시 `ep-2` 본문 변동 없음(`true`). 단건 치환(`검→창`) 후 1회 `Ctrl+Z` 원복, 일괄 치환(`검→창` 2건) 후 1회 `Ctrl+Z` 전체 원복. Diff 모드 진입 중 `Ctrl+Z` 차단(`ep-2` `[편집후]` 보존 `true`), 스냅샷 복원 승인 직후 1회 `Ctrl+Z`로 `[편집후]` 원복 확인 |
| **B-09** | 외부 vs 내부 붙여넣기 & XSS (중립색/배경 제거 · 유채색/내부 서식 보존 · XSS 차단) | **PASS** | **외부 붙여넣기**(Word `windowtext`/`mso-*` · HWP `#000000`/`#ffffff` · 구글문서 `rgb(34,34,34)` · 다크웹 `#ffffff`/`#111111` · `<font color="#222222">` · `#EF4444`+`#FEF08A`): 결과 `<p>워드본문</p><p>한글검정구글문서다크웹흰색구형폰트<span style="color: rgb(239, 68, 68);">빨강유채색</span></p>` (중립색·외부 배경색 100% 제거, `#EF4444` 보존). **내부 복사(`data-pm-slice`)**: `#121316`, `#FEF08A`, `Nanum Myeongjo`, `24px`, `<strong><em><s><u>` 100% 보존. **XSS**: `<script>`, `<img onerror>`, `<svg onload>`, `<iframe>`, `JaVaScRiPt:`, `onclick`, `url(javascript:...)`, `evil-class`, `malicious-only` 100% 차단(`xssFired: null`), `class="novela-divider-text"` 및 `https://novelflow.app` (`rel="noopener noreferrer"`) 보존 |
| **B-10** | 찾기/바꾸기 (`Ctrl+F/H`, 순환, `Escape`, 크로스-태그 검색/치환, 문단 경계 차단, `pre_replace_backup`) | **PASS** | `Ctrl+F` 찾기 바(바꾸기 숨김), `Ctrl+H` 바꾸기 확장 열림. 크로스-태그 `<strong>주</strong>인공`·`<em>주</em>인공` + 문단 경계 `문장끝주`/`인공시작` 문서에서 `'주인공'` 검색 결과 **`1 / 2`**(문단 경계 오매칭 0건), `Enter`→`2 / 2`, `Shift+Enter`→`1 / 2`, `Escape` 닫힘. 현재 문서 일괄 치환 → `용사과 용사의 운명` + `문장끝주`/`인공시작` 무손상. 전체 문서 모드 점프(`ep-1` `0/2` → `Enter` → `ep-2` `1/2` → `Enter` → `ep-3` `2/2`) 및 전체 일괄 치환(`주인공→영웅`) 시 `ep-2`, `ep-3` 모두 치환 및 각 회차 `localStorage`에 `type: "pre_replace_backup"` 원본 백업 스냅샷 자동 생성 확인 |
| **B-11** | 제목·작중 연도·기원 연호 바 (제목 동기화 · 연도 상속 · 연호 인라인 편집/IME/SVG 포커스) | **PASS** | 제목 `'제1화 서막의 시작'` 입력 시 좌측 `EpisodeSidebar` 실시간 동기화(`true`). `ep-1(1024)`→`ep-2(null)` 플레이스홀더 `'1024 (자동)'`, `ep-2`에 `1035` 입력 후 `ep-3(null)` 플레이스홀더 `'1035 (자동)'` 자동 상속. 연호 인라인 편집: `'임시연호'` 입력 후 `Escape` → `'제국력'` 복원(언마운트 blur 커밋 차단), 조합 중 `Enter`(`isComposing: true`) → 입력창 유지(`true`), 정상 `Enter` → `'성광력 연도:'` 커밋. 연호 버튼 내부 `<Calendar>` SVG 클릭 시 연호 `<input>` 포커스 획득(`isEraInput: true`, `isProseMirror: false`) 및 `<Check>` SVG 클릭 커밋(`'신성력'`) 정상 |
| **B-12** | 집중/타이프라이터/툴바 스크롤 (2단 바 · `40px` 보존 · 제목 고정 · 중앙 오차 · 좁은 창 클램핑) | **PASS** | 집중 모드 시작 시 보조 툴바 숨김 / 종료 시 복원. 빈 문단 `40px` 설정 후 타이프라이터 체크박스 ON → 에디터 포커스 유지(`true`), 툴바 `'40'`, 입력 텍스트 **`40px`** 보존. 60문단 장문 테스트: 제목 `<input>` `top` **`110px` 불변(`Δ0px`)**, 본문 중앙 정렬 오차 중간줄 **`0.3px`** · 마지막줄 **`0.1px`** · 엔터 5연타 **`2.2px`** (전 구간 기준 `≤ 12px` 충족). 좁은 창(`480×720`): 좌우 스크롤 버튼 2개(1·2단) 노출, 우측 스크롤 시 `scrollLeft: 180px` + 좌측 버튼 출현, **6종 팝오버**(폰트·자수통계·글자색·형광펜·내보내기·스냅샷) 전원 뷰포트 경계 내 클램핑(`withinBounds: true` 6/6) 및 툴바 스크롤 시 자동 닫힘(`closedOnScroll: true` 6/6), 폰트 리스트 내부 스크롤 시 열림 유지(`true`) & 본문 스크롤 시 닫힘(`true`) |

---

## 2. 세부 실측 데이터 부록

### 2-1. `B-01` 기본 폰트 20종 로드 및 HTTP 200 상세

- **Google Fonts CSS (`index.html:15`)**: `HTTP 200 OK` (UI 2종 `Inter`/`Outfit` + 에디터 14종 = 16 패밀리 응답 확인)
- **`src/index.css` CDN `@font-face` 11개 URL 전원 `HTTP 200 OK`**:
  - `RIDIBatang.woff` (400) · `KoPubWorld-Batang-Medium/Bold.woff2` (400/700) · `KoPubWorld-Dotum-Medium/Bold.woff2` (400/700) · `MaruBuri-Regular/Bold.woff2` (400/700) · `SpoqaHanSansNeo-Regular/Bold.woff2` (400/700) · `NanumSquareRoundR/B.woff2` (400/700)
- **브라우저 실측 폰트 리소스 응답**: 총 **87건** 중 `HTTP 200` **87건** (실패/404/CORS 차단 **0건**)
- **단일 웨이트(400 전용) 8종 Bold+Italic 렌더링 실측**:

| 폰트명 | CSS `font-family` | `font-weight` / `font-style` | `font-synthesis` | 실측 박스 (`W × H`) | 깨짐 여부 |
|:---|:---|:---|:---|:---:|:---:|
| 리디바탕 | `RIDIBatang` | `700` / `italic` | `weight style small-caps` | `134.4 × 16px` | 없음 |
| 송명 | `"Song Myung"` | `700` / `italic` | `weight style small-caps` | `124.7 × 16px` | 없음 |
| 고운돋움 | `"Gowun Dodum"` | `700` / `italic` | `weight style small-caps` | `129.8 × 24px` | 없음 |
| 블랙한산스 | `"Black Han Sans"` | `700` / `italic` | `weight style small-caps` | `120.6 × 16px` | 없음 |
| 배민 주아체 | `Jua` | `700` / `italic` | `weight style small-caps` | `118.5 × 16px` | 없음 |
| 배민 도현체 | `"Do Hyeon"` | `700` / `italic` | `weight style small-caps` | `111.1 × 16px` | 없음 |
| 나눔손글씨 펜 | `"Nanum Pen Script"` | `700` / `italic` | `weight style small-caps` | `90.3 × 16px` | 없음 |
| 연성 | `"Yeon Sung"` | `700` / `italic` | `weight style small-caps` | `104.3 × 16px` | 없음 |

### 2-2. `B-03` 고정폭 툴바 X좌표 실측 (1280×800)

| 상태 (폰트 / 크기) | 폰트 버튼 폭 | 크기 인풋 폭 | `Bold` X | `AlignLeft` X | `서식지우기` X | `찾기` X |
|:---|:---:|:---:|:---:|:---:|:---:|:---:|
| `송명` / `9` | `136px` | `44px` | `487px` | `620px` | `901.67px` | `1130.08px` |
| `IBM Plex Sans KR` / `100` | `136px` | `44px` | `487px` | `620px` | `901.67px` | `1130.08px` |
| **이동 오차 (ΔX)** | **`0px`** | **`0px`** | **`0px`** | **`0px`** | **`0px`** | **`0px`** |

### 2-3. `B-12` 좁은 창(`480×720`) 6종 팝오버 경계 클램핑 실측

| 팝오버 | `left` ~ `right` (vw `480`) | `top` ~ `bottom` (vh `720`) | 경계 내 클램핑 | 툴바 스크롤 시 자동 닫힘 |
|:---|:---:|:---:|:---:|:---:|
| 폰트 드롭다운 | `12 ~ 268px` | `41 ~ 381px` | PASS | PASS (내부 리스트 스크롤 시 유지) |
| 자수 통계 | `212 ~ 468px` | `41 ~ 278px` | PASS | PASS |
| 글자 색상 | `170 ~ 364px` | `43 ~ 77px` | PASS | PASS |
| 형광펜 | `204 ~ 378px` | `42 ~ 76px` | PASS | PASS |
| 내보내기 | `89 ~ 325px` | `85 ~ 228px` | PASS | PASS |
| 버전 스냅샷 | `316 ~ 464px` | `81 ~ 157px` | PASS | PASS |

---

## 3. 발견된 결함 전량 목록

> **Blocker: 0건 · Critical: 0건 · Medium: 2건 · Low: 2건 · INFO: 2건**

| 결함 ID | 심각도 | 파일:라인 | 재현 절차 | 기대 vs 실제 |
|:---:|:---:|:---|:---|:---|
| **DEF-201** | **Medium** | `src/components/workspace/writingspace/EditorToolbar.tsx:785-809` | 1. 본문 문단 선택(`24px`) 후 툴바 폰트 크기 `<input>` 클릭<br>2. 한글 IME 활성 상태에서 자모(`ㅎ`) 조합 중 `Enter` 입력 (`isComposing: true`, `keyCode: 229`) | **기대**: 조합 중 `Enter`는 `isComposing`/`keyCode === 229` 가드로 무시되어 IME가 조합을 정상 마감·처리하고, 조합 중 `onChange`가 입력값을 강제 덮어쓰지 않음.<br>**실제**: `onKeyDown`(`L803-809`)에 `isComposing` 가드가 없어 조합 중 즉시 `e.preventDefault()` 및 `e.currentTarget.blur()` 실행(`blurredDuringComposingEnter: true`, `stillFocused: false`). 또한 `onChange`(`L787-801`)가 조합 중 비숫자 입력을 즉시 `defaultSize('24')`로 덮어씀. |
| **DEF-202** | **Medium** | `src/components/workspace/writingspace/EditorToolbar.tsx:798-819` | 1. 문단 1을 `30px`, 문단 2를 `16px`로 설정 후 두 문단에 걸쳐 드래그 선택 → 크기 인풋 `""` (`mixed`) 확인<br>2. 크기 `<input>` 클릭 후 영문자 `'a'`(또는 한글 1자) 입력<br>3. 실수를 인지하고 `Enter` 또는 본문 클릭(`blur`) | **기대**: `mixed` 상태에서 비숫자 입력은 빈 문자열(`""`)을 유지하고, `blur` 시 기존 다중 크기(`30px` / `16px`)가 변경되지 않아야 함.<br>**실제**: `L799`가 `currentFontSize === 'mixed' ? editorFontSize : currentFontSize`로 `'16'`을 채워 넣고(`mixedAbcWhileTyping: "16"`), 이어지는 `onBlur`(`L812`)가 `16`을 유효 입력으로 판정해 `execFormat('fontSize', '16')` 실행 → **문단 1(`30px`)이 의도치 않게 `16px`로 일괄 덮어쓰기 오염됨** (`p0Size: "16px"`, `p1Size: "16px"`). |
| **DEF-203** | **Low** | `src/components/workspace/writingspace/EditorToolbar.tsx:785-802` | 1. 문단(`24px`) 선택 후 크기 `<input>` 클릭·전체 삭제(`""`)<br>2. 음수 또는 오타 `"-5"`를 순서대로 타이핑 후 `Enter` | **기대**: 비숫자 문자(`'-'`)만 무시되어 `'5'`(`5px`) 또는 기존값(`24px`) 유지.<br>**실제**: `'-'` 입력 시 `else` 분기가 인풋을 `'24'`로 강제 복구한 뒤, 이어진 `'5'`가 뒤에 붙어 `'245'` → `> 100` 클램핑으로 **`'100'`(`100px`)**이 적용됨(`mid: "100"`, `computedPx: "100px"`). (참고: `'0'`/`'00'` 단독 입력은 타이핑 중 표시되나 `blur`/`Enter` 시 직전값으로 정상 복구됨.) |
| **DEF-204** | **Low** | `src/components/workspace/writingspace/EditorToolbar.tsx:823-853` | 툴바 폰트 크기 우측 `▲`(크기 키우기) / `▼`(크기 줄이기) `<button>` DOM 속성 검사 | **기대**: `type="button"`, `aria-label`("글자 크기 키우기"/"글자 크기 줄이기"), `title` 속성 구비.<br>**실제**: 두 버튼 모두 `typeAttr: null`, `ariaLabel: null`, `title: null` (아이콘 전용 버튼이어서 스크린리더 식별 불가; 참고로 `EditorToolbar.tsx` 내 찾기·집중·통계·스냅샷 등 일부 버튼도 `type="button"` 미명시). |
| **DEF-205** | **INFO** | `src/index.css:4-11`, `index.html:15` | 단일 웨이트(`400`만 선언) 8종(`RIDIBatang`, `Song Myung`, `Gowun Dodum`, `Black Han Sans`, `Jua`, `Do Hyeon`, `Nanum Pen Script`, `Yeon Sung`)에 `Bold`/`Italic` 적용 | Chromium에서 `font-synthesis: weight style`로 깨짐 없이 정상 렌더링 확인(`PASS`). 단, OS/브라우저별 합성 Bold 두께 미세 차이는 단일 웨이트 서체 특성상 존재. |
| **DEF-206** | **INFO** | `src/components/workspace/WritingSpace.tsx:1414-1423` | 한글 IME 조합 중(`테`) `Ctrl+S` 입력 후 종성 추가(`텐`) 및 커밋 | `Ctrl+S` 핸들러가 `e.isComposing`을 체크하지 않고 즉시 `flushPendingSyncRef`를 호출해 조합 중간 음절(`테`)을 일시 동기화하고 `'저장됨'` 토스트를 띄움. 다만 TipTap IME 조합 중단·중복·유실은 발생하지 않으며 최종 음절(`텐`)이 정상 커밋·반영됨. (추후 안정성 여력으로 `composing` 시 `compositionend` 직후 지연 플러시 검토 가능.) |

---

## 4. 권장 후속 조치 (비차단 · 소규모 외과적 패치 후보)

본 세션은 Read-Only QA 감사이므로 코드를 수정하지 않았습니다. 출시 전/후 정리 회차에서 아래 1개 파일(`EditorToolbar.tsx`)의 30줄 이내 패치로 `DEF-201` ~ `DEF-204` 4건을 일괄 해소할 수 있습니다:

1. **`EditorToolbar.tsx:803-809` (`DEF-201`)**: `onKeyDown` 최상단에 `if (e.nativeEvent.isComposing || e.keyCode === 229) return;` 추가.
2. **`EditorToolbar.tsx:785-802` (`DEF-202`, `DEF-203`)**: `onChange`에서 비숫자 입력 시 `editorFontSize`로 덮어쓰지 않고 숫자 외 문자만 필터링(`valStr.replace(/\D/g, '')`)하거나 이전 `fontSizeInput` 유지(`mixed`일 때 `''` 유지).
3. **`EditorToolbar.tsx:823-853` (`DEF-204`)**: 크기 증감 스핀 버튼 2개에 `type="button"`, `aria-label`, `title` 부여.

---

## 5. 세션 2 게이트 판정 요약

- **판정**: **`CONDITIONAL PASS`** (통과 기준 충족: **Blocker 0건 · Critical 0건 · B-01~B-12 전 항목 실측 완료**)
- **환경 정리 확인**: 임시 Playwright·Vite 하네스 스크립트는 아티팩트 `scratch/` 디렉터리에만 격리 생성되었으며, 로컬 Vite 서버(`4179`, `4180`) 및 Chromium 프로세스 종료·`src/` 무수정 상태 확인 완료.
