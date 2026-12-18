# 캐릭터 동적 히스토리 & 에디터 인라인 툴팁 시스템 세부 구현 명세서
*(Character Dynamic History & Editor Inline Tooltip System — End-to-End PRD & Technical Specification)*

- **문서 버전**: v1.4.0 (설정 오류 감지 기능 분리·제거 및 순수 자연어 설정 변화 감지 단일 파이프라인 확립)
- **작성일**: 2026-11-27
- **적용 대상**: 노벨플로우(Novelflow) 웹/데스크톱 워크스페이스 (`ArchiveManager`, `CharacterTimelineView`, `WritingSpace`, `MainEditorCanvas`, `EditorToolbar`, `multiAiService`)
- **핵심 목표**: 웹소설 장기 연재 시 빈번히 발생하는 **아카이브 설정 붕괴(인물 나이 계산 착오, 인물·장소·스킬·아이템의 회차별 핵심 서사 변화 누락, 장기 미등장 고유명사 망각)** 를 입력 피로도와 AI 비용 부담 없이 원천 차단하는 실전형 창작 보조 파이프라인 구축.

---

## 1. 아키텍처 설계 원칙 및 제약 규격

### 1-1. 4대 엔지니어링 대원칙
1. **메뉴 일원화 및 동선 단축 (Archive-Centric Unification)**
   - 기존에 정적 목업으로 분리되어 있던 독립 메뉴(`CharacterHistory.tsx` / 사이드바 `'history'`)를 제거하고, `ArchiveManager.tsx`의 **캐릭터 상세 화면 내부 `[기본 설정 | 활동 연대기]` 세그먼트 서브 뷰**로 완전 일원화한다.
   - 기존 분할 패널 레이아웃(`WorkspaceLayoutManager.tsx`)에 저장된 레거시 `activeFeature === 'history'` 상태가 로드될 경우 자동으로 `'archive'` 뷰로 안전 폴백(Fallback)한다.
2. **에디터 DOM 무변이 보장 (Zero-DOM-Mutation Highlighting)**
   - 집필실 본문(`MainEditorCanvas.tsx`)은 순수 `contentEditable` 컨테이너이므로, 캐릭터 이름 감지를 위해 본문 내부에 `<span>` 등의 래퍼 태그를 직접 삽입하는 행위를 **절대 금지**한다. (한글 IME 조합 파괴, `activeEpisode.content` HTML 오염, 브라우저 네이티브 `Undo/Redo` 스택 손상 방지)
   - 웹 표준 **CSS Custom Highlight API (`CSS.highlights` + `Highlight` + `Range`)** 를 사용하여 DOM 트리를 단 1바이트도 변경하지 않고 페인트 레이어에서만 밑줄 하이라이트와 마우스 호버 히트 테스팅을 수행한다.
3. **회차 시점 인지형 역산 (Time-Aware State Resolution, 비용 0원)**
   - 작가가 과거 회차(예: 제 5화)를 열람·퇴고할 때 미래 회차(예: 제 40화)에서 발생한 상태 변화(`"외팔 부상"`)가 그대로 노출되어 혼란을 주지 않도록, **현재 열람 중인 회차 순번(`chapterOrder <= currentChapterOrder`) 시점까지의 유효 상태와 작중 나이를 프론트엔드에서 즉시 역산**하여 우선 표시한다.
4. **탈고 시 수동 1회 트리거 & 4중 비용 방어막 (Zero Background AI Calls)**
   - 타이핑 중 실시간/자동 저장 시 백그라운드 AI 호출을 전면 금지한다.
   - 오직 작가가 에디터 툴바의 **`[인물 상태 감지]`** 버튼을 명시적으로 클릭했을 때만 `multiAiService.ts` → Supabase Edge Function **`ai-character-extract`** 체인(`gemini-3.5-flash-lite` → `gemini-3.6-flash` → `Groq openai/gpt-oss-120b` → `llama-3.3-70b-versatile`, 서버 Secrets `GEMINI_API_KEY`/`GROQ_API_KEY` 사용 및 `auth.getUser` 로그인 검증)을 1회 호출하며, **본문 해시 캐싱(DJB2)** 으로 동일 원고에 대한 중복 과금/쿼터 소모를 완벽히 차단한다.

### 1-2. UI 및 코딩 컨벤션 준수 사항 (`Documents/Coding_Rules.md`)
- **OS 텍스트 이모지 사용 전면 금지**: 버튼, 라벨, 배지, 드롭다운 `<option>` 등 모든 UI 영역에 유니코드 텍스트 이모지를 절대 사용하지 않으며, `lucide-react` SVG 아이콘 컴포넌트로 100% 단일화한다.
- **비파괴적 인터페이스 확장**: 기존 `Project`, `Episode`, `ArchiveItem`, `WritingSpaceProps`, `ArchiveManagerProps`의 기존 필드를 삭제하거나 필수로 변경하지 않고 선택적 프로퍼티(`?`)와 기본값으로만 확장한다.
- **화면 분할(Split View) 이벤트 격리**: 좌측에 집필실, 우측에 아카이브 연대기를 띄워 동시에 작업할 때 호버 툴팁 및 단축키가 활성 패널 경계를 침범하지 않도록 컨테이너 참조(`contains`) 가드를 적용한다.

---

## 2. 데이터 모델 및 스키마 정의 (TypeScript & Supabase DDL)

### 2-1. TypeScript 인터페이스 설계 (`src/components/workspace/types.ts`)

```typescript
// ============================================================================
// Character Dynamic History & Chronology Interfaces
// ============================================================================

/**
 * 1. 프로젝트 단위 작중 연대표 기준 설정
 * 저장 키: localStorage `novelflow_project_settings_${projectId}` 내 병합 저장
 */
export interface ProjectChronologyConfig {
  calendarEraName?: string;     // 기원/연호 명칭 (예: "제국력", "천마력", "서기" / 기본값: "")
  baseStartYear?: number | null; // 작품 1화 기준 시작 연도 (예: 932)
  ageCountMode?: 'standard' | 'korean_traditional'; // 만 나이(연도 차) vs 세는나이(+1) (기본값: 'standard')
}

/**
 * 2. 캐릭터 전용 동적 상태 메타데이터
 * ArchiveItem (category === 'character') 내부 선택적 필드로 비파괴적 확장
 */
export interface CharacterMeta {
  aliases?: string[];           // 본문 감지용 별칭/이명/약칭 목록 (예: ["유진", "검은 성기사"])
  birthYear?: number | null;    // 출생 연도 (예: 914 -> 기준연도 932년 회차에서 18세 자동 역산)
  initialAge?: number | null;   // 연도 체계를 쓰지 않는 작품을 위한 1화 기준 시작 나이 폴백
  currentStatus?: string;       // 최신 신체/마력/심리 상태 (예: "성광 2각성 / 왼팔 화상")
  currentTitle?: string;        // 최신 직위/신분/칭호 (예: "제3기사단 부단장")
  currentLocation?: string;     // 최신 체류 거점/위치 (예: "북부 전선 요새")
}

/**
 * 기존 ArchiveItem 인터페이스 확장 (비파괴적 선택 프로퍼티 추가)
 */
export interface ArchiveItem {
  id: string;
  projectId: string;
  name: string;
  category: ArchiveCategory;
  summary: string;
  description: string;
  tags: string[];
  attributes?: ArchiveAttribute[];
  characterMeta?: CharacterMeta; // [NEW] 캐릭터 카테고리 전용 동적 메타데이터
  createdAt: string;
  updatedAt: string;
}

/**
 * 기존 Episode 인터페이스 확장 (비파괴적 선택 프로퍼티 추가)
 */
export interface Episode {
  id: string;
  projectId: string;
  title: string;
  content: string;
  charCount: number;
  updatedAt: string;
  isFolder?: boolean;
  parentId?: string | null;
  deletedAt?: string;
  orderIndex?: number;
  storyYear?: number | null;     // [NEW] 해당 회차의 작중 연도 (미지정 시 직전 회차 storyYear 또는 baseStartYear 상속)
  storyTimeLabel?: string;       // [NEW] 보조 시점 표기 (예: "3년 후 겨울", "+180일")
  aiAnalyzedHash?: string;       // [NEW] 마지막 AI 상태 추출 완료 시점의 본문 해시값
}

/**
 * 3. 캐릭터 활동 연대기(히스토리) 개별 사건 로그
 * 저장 키: localStorage `novelflow_char_history_${projectId}` + Supabase `character_history_logs`
 */
export interface CharacterHistoryLog {
  id: string;                    // UUID
  projectId: string;
  characterId: string;           // ArchiveItem.id 참조
  episodeId?: string | null;     // 연결된 Episode.id (수동 입력이거나 회차 삭제 시 null 허용)
  chapterOrder: number;          // 시점 역산 정렬 기준 회차 번호 (1부터 시작, 예: 15 -> 제 15화)
  episodeTitleSnapshot?: string; // 로그 생성 시점의 회차 제목 백업
  storyYear?: number | null;     // 사건 발생 당시 작중 연도 (예: 935)
  eventTitle: string;            // 핵심 사건 요약 제목 (예: "동부 전선 흑마법 방어막 돌파")
  description?: string;          // 부가 메모 (선택)
  statusAfter?: string;          // 이 사건 직후 갱신된 상태 스냅샷
  titleAfter?: string;           // 이 사건 직후 갱신된 칭호/신분 스냅샷
  locationAfter?: string;        // 이 사건 직후 이동한 위치 스냅샷
  quoteSnippet?: string;         // AI 추출 시 근거가 된 본문 원문 발췌 (최대 120자)
  source: 'manual' | 'ai_approved';
  createdAt: string;
  updatedAt: string;
}

/**
 * 4. 회차 시점 기준 역산된 캐릭터 스냅샷 뷰 모델 (인라인 툴팁 렌더링용)
 */
export interface ResolvedCharacterSnapshot {
  characterId: string;
  displayName: string;           // 괄호 수식어 제거된 대표 이름 (예: "유진")
  rawArchiveName: string;        // 원본 아카이브 항목명 (예: "유진 (주인공)")
  calculatedAgeText: string | null; // 예: "18세 (제국력 932년 기준)" 또는 폴백 "18세"
  effectiveStatus: string;       // 현재 열람 회차 시점의 유효 상태
  effectiveTitle: string;        // 현재 열람 회차 시점의 유효 신분/칭호
  effectiveLocation: string;     // 현재 열람 회차 시점의 유효 위치
  latestStatusDiffers: boolean;  // 과거 회차 열람 중이라 최신 상태와 차이가 있는지 여부
  latestStatusSummary?: string;  // 차이가 있을 때만 표기하는 최신 상태 요약
  lastAppearance: {
    episodeId: string;
    episodeTitle: string;
    chapterOrder: number;
    chaptersAgo: number;         // 현재 회차 기준 몇 화 만의 등장인지 (예: 28 -> "28화 만의 재등장")
  } | null;
}
```

### 2-2. Supabase PostgreSQL 마이그레이션 DDL 및 보안 정책 (RLS)

기존 테이블을 파괴하지 않고 `IF NOT EXISTS`로 안전하게 컬럼 및 신규 테이블을 구성한다.

```sql
-- 1. 기존 테이블 비파괴적 컬럼 확장
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS chronology_config JSONB DEFAULT '{}'::jsonb;

ALTER TABLE episodes
  ADD COLUMN IF NOT EXISTS story_year INTEGER,
  ADD COLUMN IF NOT EXISTS story_time_label VARCHAR(100),
  ADD COLUMN IF NOT EXISTS ai_analyzed_hash VARCHAR(64);

ALTER TABLE archives
  ADD COLUMN IF NOT EXISTS character_meta JSONB DEFAULT '{}'::jsonb;

-- 2. 캐릭터 활동 연대기 로그 테이블 신규 생성
CREATE TABLE IF NOT EXISTS character_history_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  character_id UUID NOT NULL REFERENCES archives(id) ON DELETE CASCADE,
  episode_id UUID REFERENCES episodes(id) ON DELETE SET NULL,
  chapter_order INTEGER NOT NULL DEFAULT 1,
  episode_title_snapshot VARCHAR(255),
  story_year INTEGER,
  event_title VARCHAR(200) NOT NULL,
  description TEXT DEFAULT '',
  status_after VARCHAR(200),
  title_after VARCHAR(200),
  location_after VARCHAR(200),
  quote_snippet TEXT,
  source VARCHAR(20) NOT NULL DEFAULT 'manual'
    CHECK (source IN ('manual', 'ai_approved')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 3. 조회 및 시점 역산 최적화 인덱스
CREATE INDEX IF NOT EXISTS idx_char_history_project_char_order
  ON character_history_logs (project_id, character_id, chapter_order ASC);

CREATE INDEX IF NOT EXISTS idx_char_history_episode
  ON character_history_logs (episode_id);

-- 4. Row Level Security (RLS) 정책 — 프로젝트 소유자만 접근 허용
ALTER TABLE character_history_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can manage character history logs of own projects"
  ON character_history_logs
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM projects p
      WHERE p.id = character_history_logs.project_id
        AND p.user_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM projects p
      WHERE p.id = character_history_logs.project_id
        AND p.user_id = auth.uid()
    )
  );
```

### 2-3. 하이브리드 영속성 동기화 규격 (`WorkspacePage.tsx`)
1. **즉시 로컬 백업**: `characterHistoryLogs` 상태가 변경될 때마다 `localStorage.setItem('novelflow_char_history_' + projectId, JSON.stringify(logs))`를 즉시 실행하여 탭 닫힘이나 새로고침 시 유실을 방지한다.
2. **비동기 DB 동기화**: 정규 로그인 유저(`user.id !== 'guest-user-id'` 및 `!projectId.startsWith('mock-')`)인 경우 500ms 디바운스로 `character_history_logs` 테이블에 Upsert 및 삭제분 정리를 수행한다. (테이블 미적용 환경에서도 `try/catch`로 로컬스토리지 정상 동작 보장)

---

## 3. UI/UX 와이어프레임 및 핵심 인터랙션 플로우

```mermaid
sequenceDiagram
  actor Author as 웹소설 작가
  participant Editor as 집필실 (MainEditorCanvas)
  participant Highlight as CSS.highlights 엔진
  participant AI as multiAiService (Gemini Flash)
  participant Modal as Diff 승인 모달
  participant Archive as 아카이브 (활동 연대기)

  Note over Author,Editor: [일상 집필 중 — API 호출 0건 / 비용 0원]
  Author->>Editor: 원고 집필 및 과거/현재 회차 열람
  Editor->>Highlight: 300ms 디바운스(비조합 상태)로 캐릭터명 Range 매칭
  Author->>Editor: 본문 내 "유진" 텍스트 위 마우스 호버 (120ms 유지)
  Highlight-->>Author: 인라인 툴팁 노출 (시점 나이 18세 · 상태 · 위치 · 마지막 등장 회차)

  Note over Author,Archive: [회차 탈고 시점 — 수동 1회 트리거]
  Author->>Editor: 상단 툴바 [인물 상태 감지] 버튼 클릭
  Editor->>Editor: 분량 검증(>=100자) & DJB2 본문 해시 캐시 확인
  alt 동일 본문 캐시 적중 시
    Editor-->>Modal: 저장된 분석 결과 즉시 오픈 (API 호출 0회)
  else 신규/수정 원고일 때
    Editor->>AI: 순수 본문 + 등록 캐릭터 요약 JSON 전송
    AI-->>Modal: 감지된 영구 상태/신분/위치 변화 JSON 반환
  end
  Modal-->>Author: Before → After 비교 카드 및 원문 발췌 근거 표시
  Author->>Modal: 반영할 항목 체크/수정 후 [선택 항목 승인] 클릭
  Modal->>Archive: CharacterHistoryLog 추가 + ArchiveItem.characterMeta 최신화
```

---

### 3-1. 화면 1: 인물 아카이브(`ArchiveManager.tsx`) 내부 통합 타임라인 뷰

#### 사이드바 정리 및 폴백 규칙
- `Sidebar.tsx`의 `navItems` 배열에서 `{ id: 'history', icon: BookOpen, label: '캐릭터 히스토리' }` 항목을 제거한다.
- `WorkspaceLayoutManager.tsx`에서 `panel.activeFeature === 'history'` 분기 진입 시 `<ArchiveManager />`로 렌더링을 위임한다.

#### 캐릭터 상세 화면 레이아웃 와이어프레임
`editCategory === 'character'`인 항목을 열었을 때 상단 액션 바 직하단에 세그먼트 탭이 표시된다 (`equipment`, `location` 등 타 카테고리는 기존 단일 폼 유지).

```text
+-----------------------------------------------------------------------------------+
| [<-]  [User 아이콘: 캐릭터] 상세 정보 수정                  [Trash2 삭제] [Save 저장] |
|       유진 (주인공)                                                                |
+-----------------------------------------------------------------------------------+
|  ( [User] 기본 프로필 설정 )   ( [History] 활동 연대기 · 4건 )   <-- 세그먼트 탭 전환 |
+-----------------------------------------------------------------------------------+
| [탭 1: 기본 프로필 설정 선택 시 추가되는 '캐릭터 동적 상태 & 출생 정보' 섹션]           |
|  +-----------------------------------------------------------------------------+  |
|  | 본문 자동 감지 별칭 (Aliases) : [#유진 x] [#성광의 검사 x] [+ 별칭 입력]        |  |
|  | * 항목명 '유진 (주인공)'에서 기본 감지어 '유진'이 자동 포함됩니다.              |  |
|  |-----------------------------------------------------------------------------|  |
|  | 출생 연도 (숫자) : [ 914 ] 년  | 초기 나이(연도 미사용 시) : [ 18 ] 세          |  |
|  | 현재 신분/칭호   : [ 제3기사단 부단장 ]                                      |  |
|  | 현재 상태 요약   : [ 성광 2각성 / 왼팔 화상 ]                                |  |
|  | 현재 체류 위치   : [ 북부 전선 요새 ]                                        |  |
|  +-----------------------------------------------------------------------------+  |
+-----------------------------------------------------------------------------------+
| [탭 2: 활동 연대기 선택 시 렌더링되는 'CharacterTimelineTab' 뷰]                    |
|  +-----------------------------------------------------------------------------+  |
|  | 인물 성장 및 상태 변천사                         [+ Plus 수동 사건 기록 추가]  |  |
|  |-----------------------------------------------------------------------------|  |
|  |   ●  [제 1화] 제국력 932년 (18세)                          [Edit3] [Trash2]  |  |
|  |   │  고대 대현자의 성광 마력 각성                                             |  |
|  |   │  [Activity 상태: 성광 1각성] [MapPin 위치: 그림자 숲]                     |  |
|  |   │                                                                         |  |
|  |   ●  [제 15화] 제국력 933년 (19세) · [Sparkles AI 승인됨]   [ExternalLink]   |  |
|  |   │  북부 전선 흑마법 방어막 돌파 및 부단장 임명                              |  |
|  |   │  [Award 칭호: 제3기사단 부단장] [Activity 상태: 왼팔 화상]                |  |
|  |   │  "검푸른 마염이 유진의 왼팔을 스치며 지워지지 않는 화상을 남겼다."         |  |
|  +-----------------------------------------------------------------------------+  |
+-----------------------------------------------------------------------------------+
```

---

### 3-2. 화면 2: 에디터 본문 인라인 호버 툴팁 (`CharacterInlineHoverCard.tsx`)

#### 에디터 상단 보조 메타 바 & 툴바 컨트롤
1. **회차 시점 미니 입력칩** (`MainEditorCanvas.tsx` 제목 입력창 하단 우측 정렬):
   - `<Calendar className="w-3.5 h-3.5" />` `작중 시점:` `[ 932 ] 년` · `[ 봄 / +30일 (선택) ]`
   - 값을 비워두면 직전 회차의 `storyYear` 또는 프로젝트 `baseStartYear`를 자동 상속하여 매 회차 입력하는 번거로움을 없앤다.
2. **에디터 툴바 토글 및 AI 감지 버튼** (`EditorToolbar.tsx`):
   - `<UserCheck />` **인물 툴팁** (ON/OFF 토글, 기본값 ON): 본문 내 캐릭터명 점선 밑줄 및 마우스 호버 툴팁 활성화 제어.
   - `<Sparkles />` **인물 상태 감지** (수동 실행 버튼): 현재 회차 원고 기반 캐릭터 변화 추출 모달 실행.

#### 호버 툴팁 카드 UI 디자인 규격
- **노출 조건**: 캐릭터명 `Range` 영역 위에 마우스 진입 후 **`120ms` 유지 시** 페이드인(`duration-150`). 마우스가 카드 내부로 이동하면 유지되며, 영역 이탈 후 `150ms` 뒤 소멸.
- **즉시 소멸 조건 (집필 방해 제로)**: `keydown`, `compositionstart`, 에디터 `scroll`, 마우스 클릭(`mousedown`) 발생 즉시 `0ms` 만에 닫힌다.
- **포지셔닝**: `createPortal(..., document.body)`를 통해 단어 `Range.getBoundingClientRect()` 상단 `8px` 중앙에 배치 (화면 상단 여백이 `180px` 미만이면 단어 하단 `8px`로 자동 반전).

```text
+------------------------------------------------------------------+
| [User] 유진                         [Calendar] 19세 (제국력 933년) |
|        제3기사단 부단장                                           |
|------------------------------------------------------------------|
| [Activity] 상태 : 성광 2각성 / 왼팔 화상                          |
| [MapPin]   위치 : 북부 전선 요새                                  |
| [BookOpen] 등장 : 직전 등장 제 12화 (3화 만의 등장)               |
|------------------------------------------------------------------|
| * [AlertCircle] 최신(40화) 상태와 다름: 성광 3각성 (열람 시점: 15화)|
|                                       [History 연대기 상세 보기 ->]|
+------------------------------------------------------------------+
```
*(주의: 장기 미등장 조연이 `10화 이상` 간격을 두고 다시 등장한 경우 등장 배지를 앰버 강조색 `text-amber-400`으로 하이라이트하여 작가가 이전 행적을 즉시 상기하도록 돕는다.)*

---

### 3-3. 화면 3: 회차 탈고 후 AI 상태 추출 Diff 승인 모달 (`CharacterStatusExtractModal.tsx`)

```text
+-----------------------------------------------------------------------------------+
| [Sparkles] 제 15화 캐릭터 상태 변화 감지 결과                         [X 닫기]      |
| AI 엔진(Gemini 3.5 Flash-Lite)이 영구적 상태·신분·위치 변화 2건을 감지했습니다.     |
+-----------------------------------------------------------------------------------+
|  [v] 체크됨  |  유진 (주인공)                                  신뢰도: 높음        |
|  -------------------------------------------------------------------------------  |
|  사건 요약명 : [ 북부 전선 흑마법 방어막 돌파 및 부단장 서임               ] (수정가능)|
|  상태 변화   : [성광 1각성]  --->  [ 성광 2각성 / 왼팔 화상        ] (수정가능)     |
|  칭호/신분   : [기사 지망생] --->  [ 제3기사단 부단장              ] (수정가능)     |
|  현재 위치   : [그림자 숲]   --->  [ 북부 전선 요새                ] (수정가능)     |
|  원문 근거   : "검푸른 마염이 유진의 왼팔을 스치며 화상을 남겼고..."                |
+-----------------------------------------------------------------------------------+
|  [ ] 해제됨  |  라비 (조연)                                                        |
|  ...                                                                              |
+-----------------------------------------------------------------------------------+
| [RefreshCw 캐시 무시 재분석]               [취소]  [Check 선택 항목 승인 반영 (1건)] |
+-----------------------------------------------------------------------------------+
```

#### 승인 클릭 시 원자적(Atomic) 상태 반영 로직
1. 체크된 각 항목에 대해 신규 `CharacterHistoryLog` 레코드를 생성한다 (`episodeId: activeEpisode.id`, `chapterOrder: activeEpisodeIndex`, `storyYear: effectiveStoryYear`, `source: 'ai_approved'`).
2. 동일 회차(`episodeId`) 및 동일 캐릭터(`characterId`)로 이미 AI 승인된 기존 로그가 존재할 경우 중복 생성하지 않고 덮어쓰기(Upsert) 확인 옵션을 적용한다.
3. 해당 회차가 캐릭터의 가장 최신 등장 회차(`chapterOrder >= maxLogOrder`)인 경우 `ArchiveItem.characterMeta`의 `currentStatus`, `currentTitle`, `currentLocation`을 승인된 값으로 동시 업데이트한다.

---

## 4. 핵심 알고리즘 및 AI 프롬프트 엔지니어링

### 4-1. 무변이 `CSS.highlights` 매칭 및 히트 테스팅 알고리즘

```typescript
// 캐릭터 이름 정규화: "유진 (주인공)" -> ["유진 (주인공)", "유진", ...aliases]
export function extractMatchTokens(item: ArchiveItem): string[] {
  const baseName = item.name.replace(/\s*\([^)]*\)\s*/g, '').trim();
  const rawTokens = [item.name.trim(), baseName, ...(item.characterMeta?.aliases || [])];
  // 2글자 이상이거나 명시적 별칭인 유효 토큰만 중복 제거 후 반환
  return Array.from(new Set(rawTokens.filter(t => t.length >= 1)));
}
```

1. **사전 구축 (`useMemo`)**:
   - `archiveItems.filter(i => i.category === 'character')`에서 추출한 모든 `(token, characterId)` 쌍을 **토큰 길이 내림차순(`b.token.length - a.token.length`)** 으로 정렬하여 부분 문자열 오매칭(`"카엘루스"` 내 `"카엘"` 선점)을 방지한다.
   - 한글 조사 결합 오탐 방지를 위해 매칭 직후 우측 문자가 한글 음절인 경우 허용 조사 목록(`은, 는, 이, 가, 을, 를, 의, 에, 에게, 도, 만, 과, 와, 로, 으로, 마저, 조차, 부터, 까지, 야, 아, 이여, 씨, 님` 등) 또는 공백/문장부호/줄끝인지 검증하는 경계 필터(`isValidKoreanRightBoundary`)를 거친다.
2. **`TreeWalker` Range 수집 (`300ms` 디바운스 + `!isComposing` 가드)**:
   - `typeof CSS !== 'undefined' && 'highlights' in CSS` 지원 여부를 확인한다 (Chrome 105+, Edge 105+, Safari 17.2+, Firefox Baseline 지원).
   - `editorRef.current` 내부 `NodeFilter.SHOW_TEXT`를 순회하며 매칭된 구간의 `Range` 인스턴스와 `{ range, characterId }` 배열을 메모리에 캐싱하고 `CSS.highlights.set('novelflow-char-entity', new Highlight(...ranges))`를 호출한다.
3. **마우스 호버 히트 테스팅**:
   - `mousemove` 시 `requestAnimationFrame` 스로틀링으로 현재 뷰포트 내 캐싱된 `{ range, characterId }` 중 `range.getClientRects()` 사각형 내부에 `(clientX, clientY)`가 포함되는 항목을 탐색한다.

### 4-2. 시점별 상태 및 나이 역산 알고리즘 (`resolveCharacterSnapshot`)

```typescript
export function resolveCharacterSnapshot(
  character: ArchiveItem,
  logs: CharacterHistoryLog[],
  orderedEpisodes: Episode[],
  currentEpisodeIndex: number, // 1-based 순번
  effectiveStoryYear: number | null,
  chronologyConfig?: ProjectChronologyConfig
): ResolvedCharacterSnapshot {
  const charLogs = logs
    .filter(l => l.characterId === character.id)
    .sort((a, b) => a.chapterOrder - b.chapterOrder);

  // 현재 열람 중인 회차 이하(<=)의 로그만 필터링하여 시점 상태 도출
  const logsUpToNow = charLogs.filter(l => l.chapterOrder <= currentEpisodeIndex);
  const latestLogOverall = charLogs[charLogs.length - 1];

  const findLatestField = (list: CharacterHistoryLog[], key: 'statusAfter' | 'titleAfter' | 'locationAfter') => {
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i][key]?.trim()) return list[i][key]!.trim();
    }
    return '';
  };

  const meta = character.characterMeta;
  const effectiveStatus = findLatestField(logsUpToNow, 'statusAfter') || meta?.currentStatus || '특이 상태 없음';
  const effectiveTitle = findLatestField(logsUpToNow, 'titleAfter') || meta?.currentTitle || character.summary || '';
  const effectiveLocation = findLatestField(logsUpToNow, 'locationAfter') || meta?.currentLocation || '미상';

  // 나이 자동 역산 (연도 기반 -> 초기 나이 기반 -> 수동 속성 '나이' 순 폴백)
  let calculatedAgeText: string | null = null;
  if (effectiveStoryYear != null && meta?.birthYear != null) {
    const offset = chronologyConfig?.ageCountMode === 'korean_traditional' ? 1 : 0;
    const age = effectiveStoryYear - meta.birthYear + offset;
    const eraPrefix = chronologyConfig?.calendarEraName ? `${chronologyConfig.calendarEraName} ` : '';
    calculatedAgeText = `${age}세 (${eraPrefix}${effectiveStoryYear}년)`;
  } else {
    const attrAge = character.attributes?.find(a => a.key === '나이')?.value;
    calculatedAgeText = meta?.initialAge != null ? `${meta.initialAge}세` : (attrAge || null);
  }

  // 직전 등장 회차 역탐색 (현재 회차 이전 에피소드 중 토큰 포함 마지막 회차)
  const tokens = extractMatchTokens(character);
  let lastAppearance: ResolvedCharacterSnapshot['lastAppearance'] = null;
  for (let idx = currentEpisodeIndex - 2; idx >= 0; idx--) {
    const ep = orderedEpisodes[idx];
    const plain = ep.content.replace(/<[^>]*>/g, ' ');
    if (tokens.some(t => plain.includes(t))) {
      const foundOrder = idx + 1;
      lastAppearance = {
        episodeId: ep.id,
        episodeTitle: ep.title,
        chapterOrder: foundOrder,
        chaptersAgo: currentEpisodeIndex - foundOrder,
      };
      break;
    }
  }

  const latestStatusDiffers = Boolean(
    latestLogOverall &&
    latestLogOverall.chapterOrder > currentEpisodeIndex &&
    meta?.currentStatus &&
    meta.currentStatus !== effectiveStatus
  );

  return {
    characterId: character.id,
    displayName: character.name.replace(/\s*\([^)]*\)\s*/g, '').trim() || character.name,
    rawArchiveName: character.name,
    calculatedAgeText,
    effectiveStatus,
    effectiveTitle,
    effectiveLocation,
    latestStatusDiffers,
    latestStatusSummary: latestStatusDiffers ? meta?.currentStatus : undefined,
    lastAppearance,
  };
}
```

---

### 4-3. AI 프롬프트 엔지니어링 & 정형화된 JSON 스키마

#### (1) 시스템 프롬프트 (`SYSTEM_INSTRUCTION`)
```text
당신은 한국 웹소설 설정 무결성 감사(Continuity Auditor) 전문 AI입니다.
주어진 회차 원고와 등록된 캐릭터 목록을 대조하여, 차후 회차 집필 시 '설정 오류(설붕)'를 방지하기 위해 반드시 기록해야 하는 **지속적·영구적 변화**만 정밀 추출하세요.

[추출 대상 기준 (반드시 포함)]
1. 신체적/마력적 영구 변화: 각성, 경지/서클 상승, 영구적 부상(흉터, 결손), 저주, 중독, 사망, 회귀/빙의 발현
2. 사회적 신분/칭호 변화: 작위 수여, 기사 서임, 승진, 파문, 소속 세력 이적, 새로운 이명 획득
3. 물리적 거점 이동: 도시, 던전, 전선, 타 국가 등 명확한 체류지 변경

[추출 제외 기준 (절대 포함 금지)]
- 일시적인 감정 변화(분노, 슬픔), 단순 일상 대화, 금방 회복되는 가벼운 타박상, 추측성 대사
- 원고에 직접적인 근거가 없는 추론(환각 금지)

[출력 규칙]
- 반드시 지정된 JSON Object 규격만 출력하며, 마크다운 코드블록(```json) 없이 순수 JSON 문자열만 반환하세요.
- 변경되지 않은 필드는 빈 문자열("")이 아닌 null로 반환하세요.
- 변화가 감지된 캐릭터가 한 명도 없으면 { "changes": [] } 를 반환하세요.
- quoteSnippet에는 반드시 원고 본문에 실제로 존재하는 근거 문장 1줄(100자 이내)을 그대로 발췌하세요.
```

#### (2) 유저 프롬프트 조립 규격 (토큰 다이어트 적용)
- **원고 전처리**: HTML 태그(`<[^>]*>`) 및 연속 공백 제거 후 순수 텍스트만 추출. 최대 `8,000자`(약 4,500 토큰) 한도로 슬라이싱하며, 초과 시 앞부분 `4,000자` + 뒷부분 `4,000자`(사건 결말부 집중)로 압축하여 비용을 통제한다.
- **캐릭터 컨텍스트 압축**: `description`(장문 설정)은 전송에서 제외하고 아래 경량 배열만 전달한다.
  ```json
  [
    {
      "characterId": "arch-mock-1",
      "name": "유진 (주인공)",
      "aliases": ["유진"],
      "beforeStatus": "성광 1각성",
      "beforeTitle": "기사 지망생",
      "beforeLocation": "그림자 숲"
    }
  ]
  ```

#### (3) 응답 JSON 스키마 (`CharacterStatusExtractionResponse`)
```typescript
export interface ExtractedCharacterChange {
  characterId: string;           // 입력된 캐릭터 목록의 정확한 characterId
  characterName: string;
  eventTitle: string;            // 30자 이내 핵심 사건명 (예: "북부 방어막 돌파 및 부단장 임명")
  statusAfter: string | null;    // 변경된 상태 (변경 없으면 null)
  titleAfter: string | null;     // 변경된 신분/칭호 (변경 없으면 null)
  locationAfter: string | null;  // 변경된 위치 (변경 없으면 null)
  quoteSnippet: string;          // 본문 내 실제 근거 문장 발췌
  confidence: 'high' | 'medium'; // 추출 확신도
}

export interface CharacterStatusExtractionResponse {
  changes: ExtractedCharacterChange[];
}
```

### 4-4. 4중 비용 및 API 쿼터 안전장치 명세

| 방어 계층 | 검증 조건 | 동작 및 기대 효과 |
| :--- | :--- | :--- |
| **1단계: 사전 조건 검증** | `plainText.trim().length < 100` 또는 `characters.length === 0` | 네트워크 호출 즉시 중단 후 안내 알림 출력 (불필요한 빈 호출 0건) |
| **2단계: DJB2 본문 해시 캐시** | `djb2Hash(plainText + charIds)` === `localStorage` 캐시 해시 | API 재호출 없이 로컬 캐시된 분석 결과를 0.01초 만에 모달에 재표시 (**동일 원고 재클릭 시 비용 0원**) |
| **3단계: 실행 잠금 & 쿨다운** | `isAnalyzing === true` 또는 직전 호출 후 `15초` 미경과 | 버튼 비활성화 및 남은 쿨다운 초 표시 (Google AI Studio 분당 RPM 한도 초과 원천 방지) |
| **4단계: 다중 AI 폴백 체인** | `multiAiService.ts`의 `executeMultiAiChain` 재사용 | 1순위 `gemini-3.5-flash-lite`(회당 약 1~2원 / 무료 쿼터 우선) 실패 시 `gemini-3.6-flash` → `Groq LLaMA 3.3 70B` 자동 우회 |

---

## 5. 단계별 개발 로드맵 (Implementation Milestones)

### Phase 1: 로컬 연산 기반 아카이브 연대기 & 에디터 인라인 툴팁 (AI 비용 0원)
1. **Step 1-1 (`types.ts` & `WorkspacePage.tsx`)**:
   - `ProjectChronologyConfig`, `CharacterMeta`, `CharacterHistoryLog` 선택적 타입 확장.
   - `WorkspacePage.tsx`에 `characterHistoryLogs` 상태 및 로컬스토리지(`novelflow_char_history_${projectId}`) + Supabase 하이브리드 동기화 훅 추가.
2. **Step 1-2 (`ArchiveManager.tsx` & `Sidebar.tsx` & `WorkspaceLayoutManager.tsx`)**:
   - 캐릭터 상세 뷰 내 `[기본 프로필 설정 | 활동 연대기]` 세그먼트 탭 및 `CharacterTimelineView.tsx` 하위 컴포넌트 구현 (수동 사건 추가·수정·삭제 지원).
   - `Sidebar.tsx`에서 독립 `'캐릭터 히스토리'` 메뉴 제거 및 `WorkspaceLayoutManager.tsx` 레거시 `'history'` 폴백 연결.
3. **Step 1-3 (`ProjectDashboard.tsx` & `MainEditorCanvas.tsx` & `EditorToolbar.tsx`)**:
   - 프로젝트 설정 모달에 `기원 연호(calendarEraName)` 및 `작중 시작 연도(baseStartYear)` 설정 필드 추가.
   - 에디터 제목 하단 시점(`storyYear`) 미니 입력칩 추가.
   - `useCharacterEntityHighlights.ts` 훅(`CSS.highlights` + 한글 조사 경계 매처 + IME 조합 보호 가드) 및 `CharacterInlineHoverCard.tsx` 포털 툴팁 구현.

### Phase 2: Gemini Flash 연동 반자동 상태 추출 & Diff 승인 파이프라인
1. **Step 2-1 (`src/services/characterHistoryAiService.ts`)**:
   - DJB2 해시 캐시 매니저, 원고 평문화/슬라이싱 전처리기, `executeMultiAiChain` 연동 JSON 파서 및 `characterId` 정합성 검증기 구현.
2. **Step 2-2 (`CharacterStatusExtractModal.tsx` & `WritingSpace.tsx`)**:
   - `EditorToolbar.tsx`에 `<Sparkles /> 인물 상태 감지` 버튼 배치 및 15초 쿨다운 상태 연결.
   - Before → After 인라인 수정 가능 Diff 카드 모달 및 승인 시 `characterHistoryLogs` + `archiveItems` 원자적 일괄 업데이트 연결.

---

## 6. 부작용 및 회귀 방지 검증 체크리스트 (`Coding_Rules.md` 준수)

개발 착수 및 PR 완료 시 아래 항목을 필수로 검증한다.

- [ ] **컴파일 및 정적 분석**: `npx tsc -b` 에러 0건 및 `npm run lint` 경고/에러 0건 통과 여부.
- [ ] **에디터 무결성 보존**:
  - 한글 타이핑 중(`ㅎ -> 하 -> 한`) `CSS.highlights` 갱신으로 인해 자소 분리나 커서 튐 현상이 전혀 발생하지 않는가?
  - 에디터 본문 저장 후 `activeEpisode.content` HTML 문자열에 임의의 `<span>`이나 하이라이트용 태그가 단 하나도 섞이지 않았는가?
  - 기존 스냅샷 비교(`DiffViewPane`), 찾기/바꾸기(`FindReplaceBar`), 서식 변경(`useEditorFormat`), `Ctrl+Z / Ctrl+Y` 기능이 100% 기존과 동일하게 작동하는가?
- [ ] **화면 분할(Split View) 격리**: 좌측에 집필실, 우측에 아카이브 또는 관계도를 분할 배치했을 때 포털 툴팁 좌표나 스크롤 이벤트가 타 패널과 간섭하지 않는가?
- [ ] **UI 아이콘 표준 준수**: 신규 추가된 모든 탭, 버튼, 툴팁, 모달 내에 윈도우/OS 텍스트 이모지가 0건이며 모두 `lucide-react` 아이콘으로 렌더링되는가?
- [x] **비용 안전장치 동작 확인**: 원고 수정 없이 `[설정 변화 감지]` 버튼을 연속 클릭했을 때 네트워크 탭에서 추가 LLM API 요청이 발생하지 않고 로컬 캐시가 즉시 반환되는가?

---

## 7. v1.1.0 아키텍처 고도화 반영 내역 (2026-11-27)

1. **추적 대상의 아카이브 전 카테고리 확장 (`character`, `equipment`, `location`, `skill`, `etc`)**
   - `ArchiveManager.tsx`의 모든 카테고리 상세 화면에 `[기본 프로필/상세 설정 | 활동/변천 연대기]` 세그먼트 탭 및 본문 감지 별칭(`aliases`) 설정 개방.
   - `useCharacterEntityHighlights.ts` 및 `CharacterInlineHoverCard.tsx`에서 전 카테고리 고유명사 `CSS.highlights` 감지 및 카테고리별 `lucide-react` 아이콘 배지(`User`, `Shield`, `MapPin`, `Zap`, `Package`) 표시 지원 (나이 자동 역산은 `character` 카테고리에만 선택 적용).
2. **태그 나열식에서 '핵심 문장·서사 요약 중심(`description` / `narrativeSummary`)' 구조로 개편**
   - `CharacterTimelineView.tsx`, `CharacterStatusExtractModal.tsx`, `CharacterInlineHoverCard.tsx` 모두 회차 내 발생한 **자연스러운 1~2문장 핵심 서사 요약**을 메인 컨텐츠로 표시하며, 기존의 `상태`·`칭호/소유자`·`위치` 키워드는 값이 있을 때만 노출되는 접이식 선택 보조 배지로 경량화.
   - 단일 회차 내 동일 엔티티에 성격이 다른 복수 사건이 발생한 경우 병합 손실 없이 개별 연대기 레코드로 시간순 저장되도록 확장.
3. **집필실(`MainEditorCanvas.tsx`) 연도 이름(`calendarEraName`) 클릭 시 즉시 인라인 편집**
   - 대시보드로 이동하지 않고도 에디터 제목 하단 시점 바의 연호 배지를 클릭하여 즉시 기원 연호(예: `성광력`, `제국력`, `건원`)를 수정하고 `ProjectChronologyConfig`에 실시간 동기화 (`Enter` 저장, `Escape` 취소, 한글 IME 조합 및 SVG 클릭 포커스 간섭 방어 적용).

---

## 8. v1.2.0 무손실 자연어 서사 요약 단일 체제 개편 내역 (2026-11-27)

1. **정형 3단 보조 키워드(`statusAfter`, `titleAfter`, `locationAfter` / `currentStatus`, `currentTitle`, `currentLocation`) 추출 및 UI 전면 폐지**
   - 정형화된 키워드 슬롯을 억지로 채우는 과정에서 발생하던 AI 서사 맥락 탈락 및 단편 어구 축약 문제를 근본 해결하기 위해, AI 프롬프트 스키마와 UI(승인 모달, 연대기 수동 폼·타임라인 카드, 인라인 호버 툴팁, 아카이브 상세 연동 폼)에서 3단 키워드 입력란과 배지를 모두 제거함.
   - 기존 DB 및 로컬스토리지 하위 호환을 위해 `types.ts`의 선택적 프로퍼티(`?`)는 비파괴적으로 보존하며, 설붕 감시(Tier 1 로컬 검증기)용 `lifecycleState`(`생존·보존 구분`) 드롭다운은 아카이브 상세 연동 정보 구역 내에 그대로 유지함.
2. **내용 누락 없는 풍부한 자연어 핵심 문장(50~200자, 1~2문장) 파이프라인 확립**
   - `characterHistoryAiService.ts` 프롬프트에 키워드 나열 및 지나친 단문 축약 금지 수칙을 명문화하고, 회차 내 상태 변화·거점 이동·핵심 사건과 맥락이 하나도 빠지지 않도록 50~200자 내외의 완결된 자연어 문장(`narrativeSummary`)으로 통합 서술하도록 개편 (`v3_natural_narrative_` 캐시 키 분리).
   - `settingConsistencyService.ts`의 최근 연대기 컨텍스트(`recentHistory`) 슬라이스 한도를 85자에서 200자로 확장하여 긴 자연어 서사 문장의 후반부 맥락(이동·치유 경과 등) 잘림으로 인한 오탐을 방지함 (`v2_natural_cons` 캐시 키 동기화).
3. **승인 모달·연대기·호버 카드 가독성 최적화**
   - `CharacterStatusExtractModal.tsx`: 모달 폭(`max-w-3xl`) 및 요약 편집창(`rows={4}`) 확대, 잘림 없는 전체 `직전 기록` 비교 블록 및 소제목 선택 편집 제공.
   - `CharacterTimelineView.tsx` & `CharacterInlineHoverCard.tsx`: 보조 키워드 배지를 걷어내고 회차·연도 헤더와 자연어 서사 문장(`whitespace-pre-line leading-relaxed`) 단일 레이아웃으로 시인성 극대화.

---

## 9. v1.3.0 `flash-lite` 경량 모델 최적화 · 전수 무누락 감지 아키텍처 개편 내역 (2026-11-28)

1. **10,000자 무손실 전문 전달 + 초과 시 엔티티 앵커 문맥 병합(`buildAnchorMergedManuscript`)**
   - `useCharacterEntityHighlights.ts`에 공통 유틸리티 `buildAnchorMergedManuscript`를 신설하여 10,000자 이하 원고는 자르지 않고 전문 그대로 전달하고, 10,000자 초과 장편 회차에서만 등록 엔티티 등장 위치 앞뒤 ±400자 윈도우를 생성·병합(간격 250자 이내)해 중반부 누락과 주어 생략·인과관계 단절을 원천 방어함.
2. **단일 태스크 병렬 분리 (`Promise.allSettled`) 및 캐시 오염 차단**
   - `WritingSpace.tsx`의 `[설정 변화 감지]` 실행 시 경량 모델의 인지 과부하를 막기 위해 `extractCharacterStatusChanges(..., includeConsistencyCheck: false)`와 `runTier2ConsistencyCheck(...)`를 단일 목적 프롬프트로 분리해 `Promise.allSettled` 병렬 호출로 전환함.
3. **복수 카테고리(인물·아이템·장소 등) 전수 추출 프롬프트 강화**
   - `characterHistoryAiService.ts`에서 본문 등장 엔티티에 주의력을 집중(`selectRelevantEntitiesForPrompt`)하고, JSON 스키마 예시에 인물 1건 + 장비/아이템 1건의 복수 카테고리 예시를 배치하여 대표 1건 편향을 해소함 (`v4_anchor_single_` / `v3_anchor_cons::` 캐시 버전 갱신).

> **참고**: 위 §8~§9 변경 이력에 언급된 설정 모순 검증(Tier 1/2, `settingConsistencyService.ts`, `runTier2ConsistencyCheck`, `lifecycleState`)은 2026-11-29 기능 폐기 및 2026-12-18 잔여 타입 제거로 현행 코드에서 모두 삭제되었습니다.
