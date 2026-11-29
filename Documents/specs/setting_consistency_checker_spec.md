# 웹소설 설정 오류·모순 감지(Setting Consistency Checker) 시스템 세부 기획 및 기술 명세서
*(Low-Cost, High-Precision Continuity & Setting Contradiction Detection System — End-to-End PRD & Technical Specification)*

- **문서 버전**: v1.1.0 (Deprecated / Removed — 2026-11-29: 경량 모델 추론 한계로 인해 기능 전면 제거 및 설정 변화 감지 단일 파이프라인으로 통합 정리됨)
- **작성일**: 2026-11-27
- **적용 대상**: 노벨플로우(Novelflow) 웹/데스크톱 워크스페이스 (`WritingSpace`, `MainEditorCanvas`, `EditorToolbar`, `ArchiveManager`, `characterHistoryAiService`, `multiAiService`)
- **연관 선행 명세**: `Documents/specs/character_dynamic_history_spec.md` (v1.1.0 — 전 카테고리 동적 히스토리 & 서사 요약 아키텍처)
- **핵심 목표**: 장기 연재 웹소설 집필 시 작가의 가장 큰 심리적 부담인 **'설정 붕괴(설붕: 사망자/파괴물 재등장, 연도·나이 착오, 부상·거점·경지 모순)'** 를 **집필 흐름 방해 제로(Zero Interruption)** 와 **극소화된 AI 비용(로컬 룰 0원 + 온디맨드 슬라이싱 캐시)** 으로 사전 포착·해결하는 2계층 하이브리드 검증 파이프라인 구축.

---

## 1. 시스템 아키텍처 및 데이터 흐름도

### 1-1. 5대 엔지니어링 대원칙
1. **2계층 하이브리드 검증 (2-Tier Hybrid Verification)**
   - **Tier 1 (프론트엔드 결정론적 룰 엔진 — API 비용 0원)**: 명확한 수치·종료 상태 모순(사망/파괴/소실 엔티티의 능동 대사·행동, 회상 표기 없는 작중 연도 역전, 출생 전 등장 및 본문 나이 표기 불일치)은 브라우저 메모리에서 `600ms` 유휴 디바운스로 즉시 감지한다.
   - **Tier 2 (온디맨드 LLM 서사 모순 검증 — 타이핑 중 API 호출 0회)**: 문맥 이해가 필요한 복합 서사 모순(신체 부상 모순, 원거리 순간이동 모순, 경지/스킬 급변, 파괴된 지형·양도된 아이템 충돌)은 오직 작가가 **`[설정 오류 검사]`** 버튼을 클릭하거나 **`[설정 변화 감지]` 원패스 통합 실행**을 트리거했을 때만 1회 호출한다.
2. **등장 엔티티 핀포인트 슬라이싱 (Active-Entity Context Slicing)**
   - 작품 전체 원고나 등록된 전체 아카이브(수십~수백 개)를 프롬프트에 넣지 않는다.
   - 반드시 **현재 회차 본문에 실제로 1회 이상 등장한 엔티티**만 한국어 형태 경계 매처(`extractMatchTokens` + `isValidKoreanTokenBoundary`)로 선별한 뒤, 해당 엔티티의 **직전 회차(`< chapterOrder`) 기준 누적 요약본 + 최근 핵심 연대기 최대 2건**만 압축 주입하여 입력 토큰을 80% 이상 절감한다.
3. **에디터 DOM 무변이 원칙 (Zero-DOM-Mutation Warning Highlight)**
   - `MainEditorCanvas.tsx`의 `contentEditable` 내부에 경고 표시용 `<mark>`나 `<span>` 태그를 삽입하는 행위를 **절대 금지**한다 (한글 IME 자소 분리, 원고 HTML 오염, `Undo/Redo` 스택 손상 원천 차단).
   - 기존 아카이브 엔티티 하이라이트(`novelflow-char-entity`)와 분리된 전용 웹 표준 **CSS Custom Highlight 레이어(`::highlight(novelflow-consistency-warn)`)** 를 사용해 페인트 레이어에서만 물결 밑줄(Wavy Underline)을 렌더링한다.
4. **집필 몰입 보호 UX (Non-Intrusive Notification & False-Positive Control)**
   - 원고 타이핑 중 모달이나 토스트 알림을 자동으로 띄워 작가의 집필 호흡을 끊지 않는다.
   - 감지된 주의 사항은 에디터 상단에 조용한 카운트 배지(`[설정 주의 N건]`)로만 표시하며, 회상·환영·복선 등 작가의 의도적 연출일 경우 **원클릭 `[의도된 연출 · 무시]`** 또는 **`[아카이브 설정 업데이트]`** 로 즉시 해소할 수 있게 한다.
5. **코딩 규칙 100% 준수 (`Documents/Coding_Rules.md`)**
   - 모든 경고 아이콘·배지·드롭다운에서 OS 텍스트 이모지 사용을 전면 금지하고 `lucide-react` SVG 아이콘(`ShieldAlert`, `AlertTriangle`, `Info`, `EyeOff`, `LocateFixed`, `RefreshCw`, `CheckCircle2`)으로 단일화한다.
   - 기존 `ArchiveItem`, `Episode`, `CharacterHistoryLog`, `WritingSpaceProps`를 파괴하지 않고 선택적 프로퍼티(`?`)와 기본값으로만 확장한다.

---

### 1-2. 전체 아키텍처 파이프라인 다이어그램

```mermaid
flowchart TD
    subgraph Editor["집필실 (WritingSpace / MainEditorCanvas)"]
        M["현재 회차 원고 (HTML / PlainText)"]
        Y["회차 시점 메타 (storyYear / storyTimeLabel)"]
        B["상단 비침투형 배지: 설정 주의 N건"]
        HL["CSS.highlights 레이어\n::highlight(novelflow-consistency-warn)"]
    end

    subgraph DataStore["워크스페이스 공유 상태 (WorkspacePage)"]
        ARC["archiveItems (인물·장소·장비·스킬·기타)"]
        LOG["characterHistoryLogs (회차별 변천 연대기)"]
        IGN["ignoredConsistencyRules (오탐·연출 예외 규칙)"]
    end

    subgraph Tier1["Tier 1: 로컬 결정론적 룰 엔진 (비용 0원 / 600ms 디바운스)"]
        T1_SCAN["등장 엔티티 스캔 & 직전 상태(< chapterOrder) 역산"]
        R_TERM["Rule 1: 사망·소멸·파괴·분실 엔티티\n능동 행위/대사 감지 (+회상 문맥 감쇠)"]
        R_YEAR["Rule 2: 작중 연도(storyYear) 역전 감지\n(+외전/과거/회상 제목 예외)"]
        R_AGE["Rule 3: 출생연도 이전 등장(음수 나이) 및\n본문 내 나이 표기 불일치 감지"]
    end

    subgraph Tier2["Tier 2: 온디맨드 AI 서사 모순 검증 (수동 1회 호출)"]
        GUARD["4중 비용 방어막\n1) 100자 가드 & 등장 엔티티 유무\n2) 등장 엔티티 직전 요약 슬라이싱 + 6,000자 압축\n3) DJB2 본문+베이스라인 해시 로컬 캐시\n4) 15초 쿨다운 잠금"]
        LLM["multiAiService 폴백 체인\n1순위: Gemini 3.5 Flash-Lite\n2순위: Gemini 3.6 Flash\n3순위: Groq Open-Weights 백업망"]
    end

    subgraph ReportUI["설정 무결성 검증 리포트 모달 (SettingConsistencyModal)"]
        CARD["충돌 항목 카드\n(심각도 · 기존 설정 근거 vs 본문 발췌 문장)"]
        ACT_JUMP["액션 1: 본문 위치 이동 & 물결 밑줄 포커스"]
        ACT_IGNORE["액션 2: 의도된 연출(회상/환영/복선) 무시 등록"]
        ACT_SYNC["액션 3: 아카이브 연대기·최신 요약 역반영 업데이트"]
    end

    M & Y & ARC & LOG --> T1_SCAN
    T1_SCAN --> R_TERM & R_YEAR & R_AGE
    R_TERM & R_YEAR & R_AGE --> IGN
    IGN -->|"유효 경고 카운트"| B

    M -->|"수동 클릭: [설정 오류 검사]\n또는 [설정 변화 감지] 원패스 통합"| GUARD
    ARC & LOG --> GUARD
    GUARD -->|"캐시 미스 시에만 호출"| LLM
    LLM --> CARD
    B -->|"배지 클릭"| CARD

    CARD --> ACT_JUMP --> HL
    CARD --> ACT_IGNORE --> IGN
    CARD --> ACT_SYNC --> LOG & ARC
```

---

### 1-3. 사용자 인터랙션 시퀀스 다이어그램

```mermaid
sequenceDiagram
    actor Author as 웹소설 작가
    participant Canvas as MainEditorCanvas
    participant T1 as Tier 1 로컬 룰 엔진
    participant T2 as settingConsistencyService
    participant AI as multiAiService (Gemini Flash)
    participant Modal as SettingConsistencyModal
    participant Archive as Archive & HistoryLogs

    Note over Author,T1: [집필 중 상시 보호 — 네트워크 호출 0건 / 비용 0원]
    Author->>Canvas: 제 24화 원고 타이핑 (한글 조합 완료 후 600ms 유휴)
    Canvas->>T1: plainText + effectiveStoryYear + archiveItems + logs 전달
    T1->>T1: 사망 판정 인물 대사 / 연도 역전 / 나이 모순 로컬 검사
    T1-->>Canvas: 유효 경고 1건 반환 (상단 [설정 주의 1건] 배지 점등, 팝업 없음)

    Note over Author,Archive: [탈고 시점 정밀 검증 — 수동 클릭 시 1회 실행]
    Author->>Canvas: 툴바 [설정 오류 검사] 클릭 (또는 경고 배지 클릭 후 [AI 정밀 검증])
    Canvas->>T2: runTier2ConsistencyCheck(episode, archiveItems, logs)
    T2->>T2: 등장 엔티티만 슬라이싱 + DJB2 해시 캐시 대조
    alt 동일 원고·동일 직전 설정 캐시 적중 시
        T2-->>Modal: 로컬 캐시 결과 0.01초 즉시 반환 (토큰 소모 0)
    else 신규 또는 수정된 원고일 때
        T2->>AI: 압축된 등장 엔티티 Baseline + 본문(최대 6,000자) JSON 요청
        AI-->>T2: 감지된 서사 모순 배열(issues) 반환 및 로컬 캐시 저장
        T2-->>Modal: Tier 1 + Tier 2 병합 리포트 표시
    end

    Author->>Modal: [본문 위치 확인] 클릭
    Modal-->>Canvas: 해당 문장 스크롤 이동 + ::highlight 물결 밑줄 표시
    alt 회상/복선 등 의도된 연출인 경우
        Author->>Modal: [의도된 설정 (무시) -> 회상 장면] 클릭
        Modal->>Archive: IgnoredConsistencyRule 저장 (즉시 배지 차감 및 재알림 차단)
    else 설정이 실제로 바뀐 것이 맞는 경우 (예: 부상 완치)
        Author->>Modal: [아카이브 설정 업데이트] 클릭
        Modal->>Archive: 제 24화 CharacterHistoryLog 추가 + characterMeta 갱신
    end
```

---

## 2. 데이터 모델 및 타입 정의 (TypeScript & Storage Schema)

### 2-1. TypeScript 인터페이스 정의 (`src/components/workspace/types.ts` 비파괴적 확장)

기존 인터페이스의 필드를 변경하지 않고 하단에 아래 타입들과 선택적 메타 프로퍼티만 추가한다.

```typescript
// ============================================================================
// Setting Consistency Checker (설정 오류·모순 감지) Interfaces
// ============================================================================

/**
 * 1. 설정 충돌 규칙 분류 코드 (Tier 1 로컬 3종 + Tier 2 AI 5종)
 */
export type ConsistencyRuleType =
  // Tier 1: 프론트엔드 결정론적 로컬 룰 (비용 0원)
  | 'terminal_state_active'      // 사망·소멸·파괴·분실 상태 엔티티의 능동 등장/대사
  | 'chronology_year_regression' // 회상/외전 표기 없는 회차 기준 연도(storyYear) 역전
  | 'age_paradox'                // 출생연도 이전 등장(음수 나이) 또는 본문 내 나이 서술 불일치
  // Tier 2: Gemini Flash 서사 맥락 검증 룰
  | 'physical_injury_conflict'   // 부상·장애·마력 고갈 등 신체/상태 제약과 모순되는 액션
  | 'spatial_location_conflict'  // 이동 과정 서술 없는 급격한 원거리 거점 순간이동
  | 'power_skill_conflict'       // 직전 경지·서클 초과, 미습득 또는 소실/봉인된 스킬 사용
  | 'world_lore_item_conflict'   // 파괴된 장소의 무사 묘사, 타인 소유/파손 아이템 사용, 세계관 법칙 위반
  | 'social_identity_conflict';  // 파문·해임·적대 관계 설정과 충돌하는 직위/호칭/우호 행위

/**
 * 2. 경고 심각도 등급
 * - critical: 명백한 설정 파괴 (사망자 대사, 음수 나이, 절단된 팔로 양손검 사용 등)
 * - warning : 서술 누락 의심 (이동 과정 없는 거점 점프, 부상 중 무리한 전투, 연도 역전 등)
 * - info    : 회상/환영 문맥이 감지되었으나 확인이 권장되는 소프트 알림
 */
export type ConsistencySeverity = 'critical' | 'warning' | 'info';

/**
 * 3. 개별 설정 오류·모순 감지 항목
 */
export interface ConsistencyIssue {
  id: string;                      // 런타임 식별자
  tier: 'tier1_local' | 'tier2_ai';
  ruleType: ConsistencyRuleType;
  severity: ConsistencySeverity;
  episodeId: string;
  chapterOrder: number;
  entityId?: string;               // 연관 ArchiveItem.id (회차 연도 역전 등 공통 이슈는 undefined 가능)
  entityName?: string;
  entityCategory?: ArchiveCategory;
  conflictTitle: string;           // 35자 이내 핵심 경고 제목 (예: "사망 판정 인물의 직접 대사 감지")
  description: string;             // 구체적인 충돌 사유 설명 (1~2문장)
  priorBaselineText: string;       // 충돌 근거가 된 이전 설정/연대기 요약 (예: "제 12화: 심장 관통상으로 전사")
  priorChapterOrder?: number | null; // 해당 이전 설정이 기록된 회차 번호
  evidenceQuote: string;           // 현재 회차 본문에서 발췌한 문제 문장 (에디터 위치 탐색 키)
  suggestedResolution?: string;    // 해결 가이드 또는 [아카이브 설정 업데이트] 시 자동 채워질 요약 문장 초안
  confidence: 'high' | 'medium';
  fingerprint: string;             // 오탐 무시 매칭용 결정론적 해시 (`${ruleType}::${entityId || 'ep'}::${normKey}`)
}

/**
 * 4. 작가 오탐/의도된 연출 무시(예외) 규칙
 * 저장 키: localStorage `novelflow_ignored_consistency_${projectId}`
 */
export type IgnoreReasonTag =
  | 'flashback'       // 과거 회상 / 기억 재생 장면
  | 'illusion_dream'  // 환영 / 꿈 / 환각 연출
  | 'foreshadowing'   // 의도된 복선 / 위장 사망 / 비밀 설정
  | 'false_positive'; // AI 또는 로컬 룰의 단순 문맥 오탐

export interface IgnoredConsistencyRule {
  id: string;
  projectId: string;
  scope: 'episode_once' | 'entity_rule_permanent';
  episodeId?: string | null;       // scope === 'episode_once'일 때 대상 에피소드 ID
  entityId?: string | null;        // 대상 아카이브 엔티티 ID
  ruleType: ConsistencyRuleType;
  fingerprint?: string;            // 동일 문구 단위 정밀 무시 키
  reasonTag: IgnoreReasonTag;
  memo?: string;                   // 작가 메모 (예: "30화 부활 떡밥용 환영 연출")
  createdAt: string;
}

/**
 * 5. 회차 단위 설정 검증 리포트 결과 모델
 */
export interface ConsistencyReportResult {
  episodeId: string;
  chapterOrder: number;
  tier1Issues: ConsistencyIssue[];
  tier2Issues: ConsistencyIssue[];
  hasRunTier2: boolean;
  providerName?: string;
  isFromCache?: boolean;
  contentHash?: string;
  analyzedAt?: string;
}

/**
 * [선택적 확장] CharacterMeta 내부 명시적 종료 상태 플래그 (수동 토글 지원용)
 */
export interface CharacterMeta {
  // ... 기존 필드 100% 유지 (aliases, birthYear, initialAge, currentSummary, currentStatus, currentTitle, currentLocation)
  lifecycleState?: 'active' | 'deceased_destroyed' | 'missing_sealed'; // [OPTIONAL] 명시적 생존/소멸 구분
}
```

### 2-2. 영속성 저장 규격 및 선택적 Supabase DDL

1. **기본 하이브리드 저장 전략**:
   - **감지 결과 캐시 (`tier2Issues`)**: 원고 본문과 직전 설정에 종속되는 파생 데이터이므로 DB 테이블을 더럽히지 않고 `localStorage` 키 `novelflow_consistency_cache_${episodeId}`에만 경량 저장한다.
   - **무시/예외 규칙 (`IgnoredConsistencyRule[]`)**: 작가가 명시적으로 판단한 도메인 지식이므로 `localStorage` 키 `novelflow_ignored_consistency_${projectId}`에 즉시 저장하며, 정규 로그인 유저 환경에서는 아래 선택적 테이블(미적용 환경에서도 `try/catch` 로컬 폴백 100% 보장)과 동기화한다.

```sql
-- 선택적 Supabase 마이그레이션: 작가 설정 경고 무시(예외) 규칙 영구 보존 테이블
CREATE TABLE IF NOT EXISTS ignored_consistency_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  scope VARCHAR(30) NOT NULL DEFAULT 'episode_once'
    CHECK (scope IN ('episode_once', 'entity_rule_permanent')),
  episode_id UUID REFERENCES episodes(id) ON DELETE CASCADE,
  entity_id UUID REFERENCES archives(id) ON DELETE CASCADE,
  rule_type VARCHAR(50) NOT NULL,
  fingerprint VARCHAR(120),
  reason_tag VARCHAR(30) NOT NULL DEFAULT 'false_positive',
  memo TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_ignored_consistency_project
  ON ignored_consistency_rules (project_id, episode_id);

ALTER TABLE ignored_consistency_rules ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can manage ignored consistency rules of own projects"
  ON ignored_consistency_rules
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM projects p
      WHERE p.id = ignored_consistency_rules.project_id
        AND p.user_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM projects p
      WHERE p.id = ignored_consistency_rules.project_id
        AND p.user_id = auth.uid()
    )
  );
```

---

## 3. Tier 1(로컬 룰 엔진) & Tier 2(Gemini Flash 검증 엔진) 상세 명세

### 3-1. Tier 1: 프론트엔드 결정론적 룰 엔진 (`src/utils/localConsistencyValidator.ts`)

- **실행 시점**: 에디터 본문 변경 후 **한글 IME 비조합(`!isComposing`) 상태에서 `600ms` 디바운스**로 실행 (평균 연산 시간 `< 2ms`, 네트워크 비용 `0원`).
- **검사 범위**: 오직 `chapterOrder < currentChapterOrder`인 과거 로그(`logsBefore`)만 기준으로 삼아 과거 회차 열람 시 역방향 오탐이 절대 발생하지 않도록 보장한다.

#### Rule 1: `terminal_state_active` (사망·소멸·파괴·분실 엔티티의 능동 등장/대사 감지)
1. **종료 상태(Terminal State) 판정 조건**:
   - `entity.characterMeta?.lifecycleState === 'deceased_destroyed'` 이거나,
   - 직전 회차(`< currentChapterOrder`)의 마지막 상태/요약 텍스트에 종료 판정 정규식(`TERMINAL_POSITIVE_RE`)이 매칭되면서 동시에 생존/모면 부정어(`TERMINAL_NEGATION_RE`)가 없고, 그 이후 회차에 부활/복원 키워드(`REVIVAL_RE`)가 없는 경우:
   ```typescript
   const TERMINAL_POSITIVE_RE = /(사망함|사망했|전사함|전사했|숨을\s*거둠|목숨을\s*잃|소멸함|소멸했|완파됨|완전\s*파괴|영구\s*소실|산산조각\s*남|재가\s*되어\s*사라)/;
   const TERMINAL_NEGATION_RE = /(위기|직전|모면|피했|면했|줄\s*알았으나|가짜|위장|소문)/;
   const REVIVAL_RE = /(부활|수리\s*완료|복원됨|재건됨|되살아|생환)/;
   ```
2. **현재 회차 능동 행위(Active Action) 매칭 조건**:
   - 단순 이름 언급(예: *"유진은 죽은 라비의 무덤을 찾았다"*)만으로 무조건 경고를 띄우면 오탐이 많아지므로 아래 **능동 문맥 패턴**과 결합 검사한다:
     - **직접 대사 결합**: 엔티티명 등장 문장 전후 40자 이내에 큰따옴표 대사(`"..."` 또는 `“...”`)와 발화 동사(`말했다`, `외쳤다`, `중얼거렸다`, `물었다`, `웃으며`, `답했다`)가 결합된 경우 → **`critical`**
     - **능동 주어 조사 결합**: `{엔티티명}(이|가|은|는|께서)` 뒤에 현재 시제/서사 진행 동사(`걸어왔다`, `검을 뽑았다`, `마력을 끌어올렸다`, `공격했다`, `발동됐다`)가 이어지는 경우 → **`warning`**
3. **회상·기억 문맥 자동 감쇠 휴리스틱 (Flashback Attenuation)**:
   - 해당 문단(줄바꿈 `\n` 기준 전후 1문단) 내에 회상 표지어(`회상`, `떠올렸다`, `기억 속`, `생전의`, `살아있던 시절`, `꿈속`, `환영`, `유언`, `목소리가 귓가에`)가 존재하면 심각도를 `critical/warning`에서 **`info`** 로 자동 강등하고 제목에 `(회상/기억 문맥 가능성)`을 병기한다.

#### Rule 2: `chronology_year_regression` (작중 연도 역전 감지)
- 현재 회차에 명시적 `storyYear`가 입력되어 있고, 직전 회차까지의 유효 연도(`prevEffectiveYear`)가 존재할 때 `currentEp.storyYear < prevEffectiveYear`인 경우 발동한다.
- **자동 예외 가드**: 현재 회차 제목(`title`) 또는 보조 시점 메모(`storyTimeLabel`)에 `/(회상|과거|외전|프리퀄|년\s*전|기원|유년기)/`가 포함되어 있으면 작가의 의도된 과거 시점 회차로 판단하여 경고를 생략한다.

#### Rule 3: `age_paradox` (출생 이전 등장 및 본문 나이 표기 불일치 감지)
1. **음수 나이(출생 전 등장) 감지 (`critical`)**:
   - `category === 'character'`이고 `birthYear != null`, `effectiveStoryYear != null`일 때, 현재 회차 본문에 해당 인물이 능동 등장했는데 `effectiveStoryYear - birthYear < 0`인 경우 즉시 경고한다 (`"출생 연도(914년)보다 앞선 시점(910년)에 인물이 등장합니다."`).
2. **본문 내 명시적 나이 숫자 불일치 감지 (`warning`)**:
   - 자동 역산된 나이(`expectedAge = effectiveStoryYear - birthYear + offset`)가 존재할 때, 본문 내 `{인물명}` 좌우 `25자` 반경 안에서 아라비아 숫자 나이 표현(`/(\d{1,3})\s*(세|살)/`)을 추출한다.
   - 만 나이/세는 나이 혼용 오차(`±1세`)를 허용하여, **`Math.abs(mentionedAge - expectedAge) >= 2`** 일 때만 경고를 생성한다 (예: 역산 나이 `19세`인데 본문에 `"스물다섯 살이 된 유진"` / `"25세의 유진"` 서술 시 포착).

---

### 3-2. Tier 2: 온디맨드 Gemini Flash 서사 모순 검증 (`src/services/settingConsistencyService.ts`)

#### (1) 3단계 컨텍스트 압축 알고리즘 (Context Compression)
비용과 응답 지연(Latency)을 최소화하기 위해 LLM에 전달하는 페이로드를 아래 3단계로 극한 압축한다:

```typescript
export function buildCompressedConsistencyPayload(
  plainText: string,
  chapterOrder: number,
  archiveItems: ArchiveItem[],
  historyLogs: CharacterHistoryLog[]
) {
  // Step 1: 현재 회차 본문에 실제 등장한 엔티티만 정밀 필터링 (비등장 설정 100% 제외)
  const activeEntities = archiveItems.filter(item => {
    const tokens = extractMatchTokens(item);
    return tokens.some(token => findValidTokenIndex(plainText, token) !== -1);
  });

  // Step 2: 등장 엔티티별 직전 회차(< chapterOrder) 누적 상태 + 최근 핵심 연대기 최대 2건만 추출
  const entityBaselines = activeEntities.slice(0, 25).map(entity => {
    const base = resolvePreChapterBaseline(entity, historyLogs, chapterOrder);
    const recentPriorLogs = historyLogs
      .filter(l => l.characterId === entity.id && l.chapterOrder < chapterOrder)
      .sort((a, b) => b.chapterOrder - a.chapterOrder)
      .slice(0, 2)
      .map(l => `제${l.chapterOrder}화: ${(l.description || l.eventTitle).slice(0, 80)}`);

    return {
      entityId: entity.id,
      category: entity.category,
      name: entity.name,
      aliases: entity.characterMeta?.aliases || [],
      priorSummary: base.beforeSummary,
      ...(base.beforeStatus ? { priorStatus: base.beforeStatus } : {}),
      ...(base.beforeTitle ? { priorTitle: base.beforeTitle } : {}),
      ...(base.beforeLocation ? { priorLocation: base.beforeLocation } : {}),
      ...(recentPriorLogs.length > 0 ? { recentHistory: recentPriorLogs } : {}),
    };
  });

  // Step 3: 본문 최대 6,000자 스마트 슬라이싱 (초과 시 앞 2,500자 + 중간 엔티티 밀집부 1,000자 + 뒤 2,500자)
  const manuscriptWindow = sliceManuscriptForConsistency(plainText, activeEntities, 6000);

  return { activeEntities, entityBaselines, manuscriptWindow };
}
```

#### (2) Tier 2 단독 검증 시스템 프롬프트 (`CONSISTENCY_SYSTEM_INSTRUCTION`)
```text
당신은 한국 웹소설 설정 오류(설붕) 정밀 감사(Continuity & Contradiction Auditor) 전문 AI입니다.
주어진 [등장 엔티티의 직전 회차 기준 설정(Baseline)]과 [현재 회차 원고 본문]을 대조하여, 독자가 읽었을 때 명백히 설정 충돌로 느낄 만한 **논리적·서사적 모순**만 엄격하게 검출하세요.

[5대 중점 검출 항목]
1. physical_injury_conflict (신체·상태 모순): 직전 상태에 기록된 중상·절단·실명·마력 고갈·저주 등이 치유 과정 서술 없이 멀쩡하게 동작하는 경우
2. spatial_location_conflict (공간·거점 모순): 직전 체류 위치와 물리적으로 멀리 떨어진 장소에 이동 경과나 포탈/탑승 묘사 없이 즉시 나타나는 경우
3. power_skill_conflict (능력·스킬 모순): 직전 경지/서클보다 아득히 높은 기술을 각성 서술 없이 남발하거나, 파괴·봉인·소모된 스킬을 그대로 사용하는 경우
4. world_lore_item_conflict (아이템·장소·세계관 모순): 이미 파손/분실/타인에게 양도한 아이템을 소지하고 있거나, 파괴/폐쇄된 장소가 온전하게 묘사되는 경우
5. social_identity_conflict (신분·관계 모순): 파문·해임·수배·적대 상태임에도 아무런 위장이나 설명 없이 기존 직위 권한을 행사하거나 우호 관계처럼 행동하는 경우

[오탐 방지 절대 수칙 (False-Positive Suppression — 매우 중요)]
- 과거 회상, 꿈, 환영, 비유적 관용구("죽을 만큼 아팠다", "날아갈 듯이"), 등장인물의 거짓말·블러핑 대사는 설정 오류가 아니므로 절대 검출하지 마세요.
- 이번 회차 본문 안에서 정당한 변화 과정(예: 포션을 마셔 치유함, 마차를 타고 사흘간 이동함, 위기 속에서 새로운 경지를 깨달음)이 서술되어 있다면 설정 오류가 아닌 정상 전개이므로 제외하세요.
- 억지로 트집 잡지 마세요. 명백한 충돌이 없으면 반드시 { "issues": [] } 를 반환하세요.

[출력 규칙]
- 마크다운 코드블록 없이 순수 JSON 문자열만 반환하세요.
- priorBaselineText에는 입력된 Baseline 중 충돌한 기존 설정 구절을 명시하세요.
- evidenceQuote에는 반드시 원고 본문에 실제로 존재하는 문제 문장 1줄(120자 이내)을 토씨 하나 바꾸지 않고 그대로 발췌하세요(에디터 하이라이트 위치 매칭에 사용됨).
```

#### (3) Tier 2 응답 JSON 스키마
```json
{
  "issues": [
    {
      "entityId": "arch-mock-1",
      "entityName": "유진 (주인공)",
      "ruleType": "physical_injury_conflict",
      "severity": "critical",
      "conflictTitle": "왼팔 중상 상태에서 양손 대검 타격 묘사",
      "description": "직전 회차 기준 왼팔에 마염 화상 및 골절을 입은 상태이나, 회복 묘사 없이 양손으로 대검을 휘두르고 있습니다.",
      "priorBaselineText": "제 15화: 검푸른 마염에 왼팔 골절 및 중화상을 입음",
      "evidenceQuote": "유진은 양손으로 대검의 손잡이를 꽉 쥐고 전력을 다해 내려쳤다.",
      "suggestedResolution": "한 손 검술로 묘사를 수정하거나, 전투 전 성광 치유 마법으로 왼팔을 응급 회복하는 서술을 추가하세요.",
      "confidence": "high"
    }
  ]
}
```

#### (4) 탈고 원패스(Single-Pass) 통합 실행 규격 (`characterHistoryAiService` 연계)
작가가 탈고 시 `[설정 변화 감지]` 모달 내 체크박스(`설정 오류(설붕) 동시 검사`, 기본값 ON)를 활성화한 경우, 원고 본문을 두 번 전송하지 않고 단일 프롬프트로 아래 통합 스키마를 수신한다:

```typescript
export interface UnifiedExtractAndConsistencyResponse {
  changes: ExtractedCharacterChange[]; // 기존 변천 연대기 요약 추출 배열
  issues: RawAiConsistencyIssue[];     // 동시 검출된 설정 모순 배열
}
```
- **기대 효과**: 동일 회차 원고(약 3,000 토큰)와 엔티티 베이스라인(약 400 토큰)을 1회만 전송하므로, 두 기능을 각각 호출할 때 대비 **입력 토큰 비용을 약 48% 절감**하고 응답 대기 시간도 1회분으로 단축한다.

---

### 3-3. 4중 비용 방어막 및 최신 `multiAiService.ts` 백업망 보강 명세

| 방어 계층 | 검증 조건 | 동작 및 비용 절감 효과 |
| :--- | :--- | :--- |
| **1단계: 사전 조건 & 슬라이싱** | 공백 제외 `< 100자` 또는 본문 내 등장 아카이브 엔티티 `0개` | LLM 네트워크 호출 즉시 스킵 (Tier 1 연도 검사만 수행, API 호출 0건) |
| **2단계: 불변 DJB2 해시 캐시** | `djb2Hash("v1_cons::" + plainText + "::" + priorLogsOnlySig)` 일치 | 로컬스토리지 캐시에서 `0.01초` 즉시 로드 (**원고 미수정 또는 오탐 무시 클릭 시 재호출 0원**) |
| **3단계: In-Flight 잠금 & 쿨다운** | 동일 회차 분석 진행 중 또는 직전 호출 후 `15초` 이내 | 중복 클릭 차단 및 남은 쿨다운 초 표시 (Google AI Studio 분당 15 RPM 한도 완벽 보호) |
| **4단계: 다중 무료/저비용 폴백** | `multiAiService.ts` 체인 활용 | 1순위 `gemini-3.5-flash-lite` → 2순위 `gemini-3.6-flash` → 3순위 Groq 백업망 순차 우회 |

> [!IMPORTANT]
> **`multiAiService.ts` 최신 Groq 모델 정책 대응 지침 (구현 시 반영 사항)**
> 최신 Groq Cloud 정책에서 기존 `llama-3.3-70b-versatile`이 일반 무료/셀프서브 플랜에서 엔터프라이즈 전용으로 전환되고 오픈웨이트 셀프서브 기본 모델이 `openai/gpt-oss-120b` / `openai/gpt-oss-20b`로 개편됨에 따라, 실제 구현 단계에서 `multiAiService.ts`의 2순위 Groq 폴백 체인을 `openai/gpt-oss-120b` → `llama-3.3-70b-versatile`(레거시 엔터프라이즈 키 호환) 순으로 구성하여 백업망 안정성을 100% 확보한다.

---

## 4. UI/UX 와이어프레임 및 오탐(False Positive) 처리 플로우

### 4-1. 에디터 툴바 버튼 & 시점 바 비침투형 경고 배지

1. **보조 툴바(`EditorToolbar.tsx`) 버튼 배치**:
   - 기존 `[설정 툴팁]`, `[설정 변화 감지]` 우측에 **`<ShieldAlert /> 설정 오류 검사`** 버튼을 나란히 배치한다.
2. **시점 바(`MainEditorCanvas.tsx`) 우측 비침투형 상태 배지**:
   - Tier 1 로컬 검사 또는 캐시된 Tier 2 검사에서 무시되지 않은 유효 이슈가 `1건 이상` 존재할 때만 조용히 노출된다 (이슈 0건일 때는 화면 공간을 차지하지 않음).

```text
+-----------------------------------------------------------------------------------+
| 제 24화: 북부 요새의 결전                                                          |
| [Calendar] 성광력 연도: [ 933 ]  [ 겨울 초입 ]        [AlertTriangle 설정 주의 2건] |
+-----------------------------------------------------------------------------------+
```
- `critical` 포함 시: 붉은 앰버 테두리(`bg-rose-500/10 border-rose-500/30 text-rose-400`)
- `warning` / `info`만 존재 시: 소프트 앰버 테두리(`bg-amber-500/10 border-amber-500/30 text-amber-400`)

---

### 4-2. 에디터 무변이 본문 하이라이트 (`::highlight(novelflow-consistency-warn)`)

1. **런타임 스타일 선언 (`MainEditorCanvas.tsx` `<style>` 블록)**:
   - Vite / LightningCSS 정적 빌드 경고를 피하기 위해 기존 `::highlight(novelflow-char-entity)` 바로 아래 런타임 `<style>` 블록에 선언한다:
   ```css
   ::highlight(novelflow-consistency-warn) {
     text-decoration-line: underline;
     text-decoration-style: wavy;
     text-decoration-color: rgba(245, 158, 11, 0.85);
     background-color: rgba(245, 158, 11, 0.12);
   }
   ```
2. **정확한 문장 위치 탐색 및 스크롤 이동 (`scrollToEvidenceQuote`)**:
   - 리포트 모달에서 `[본문 위치 확인]` 클릭 시 `editorRef.current`의 전체 텍스트 노드 오프셋 맵을 구성하여 `evidenceQuote`(공백 정규화 매칭 폴백 포함)에 해당하는 정확한 `Range`를 생성한다.
   - `CSS.highlights.set('novelflow-consistency-warn', new Highlight(range))`로 표시하고 `range.getBoundingClientRect()` 위치로 에디터 스크롤 컨테이너를 부드럽게 중앙 이동(`scrollTo({ behavior: 'smooth' })`)시킨다.
   - 사용자가 에디터 본문을 클릭해 수정을 시작(`input` 또는 `keydown`)하면 방해되지 않도록 강조 배경 하이라이트를 자동 해제한다.

---

### 4-3. 설정 무결성 검증 리포트 모달 (`SettingConsistencyModal.tsx`) 와이어프레임

```text
+---------------------------------------------------------------------------------------+
| [ShieldAlert] 제 24화 설정 오류·모순 검증 리포트                             [X 닫기]  |
| 로컬 규칙 즉시 검사(1건) · AI 서사 정밀 검증(1건, Gemini 3.5 Flash-Lite · 캐시 적중)   |
+---------------------------------------------------------------------------------------+
|  [!] 중대 충돌 (Critical)  |  [User 인물] 유진 (주인공)          [Tier 2 · AI 서사검증] |
|  -----------------------------------------------------------------------------------  |
|  왼팔 중상 상태에서 양손 대검 타격 묘사                                               |
|  직전 회차 기준 왼팔에 마염 골절상을 입은 상태이나 회복 서술 없이 양손 검술을 사용함.  |
|                                                                                       |
|  [History 기존 설정 근거] 제 15화: 검푸른 마염에 왼팔 골절 및 중화상을 입음            |
|  [Quote 본문 의심 문장]   "유진은 양손으로 대검의 손잡이를 꽉 쥐고 전력을 다해 내려쳤다."|
|  [Sparkles 해결 제안]     전투 전 성광 치유 마법으로 왼팔을 회복한 서술을 추가하거나   |
|                           아카이브 상태를 회복 완료로 갱신하세요.                     |
|                                                                                       |
|  [LocateFixed 본문 위치 확인]  [EyeOff 의도된 연출 · 무시 v]  [Check 설정 업데이트 반영]|
|                                   ├─ 이번 회차만 무시: 과거 회상 장면                 |
|                                   ├─ 이번 회차만 무시: 환영 / 꿈 / 착각 연출          |
|                                   ├─ 이번 회차만 무시: 의도된 복선 / 위장 설정        |
|                                   └─ 영구 무시: 단순 오탐 (다시 알리지 않음)          |
+---------------------------------------------------------------------------------------+
|  [!] 주의 확인 (Warning)   |  [MapPin 장소/세계] 그림자 숲        [Tier 1 · 로컬 0원]  |
|  ...                                                                                  |
+---------------------------------------------------------------------------------------+
| [EyeOff 무시된 예외 규칙 관리 (1건)]        [RefreshCw AI 정밀 재검증]  [확인 완료]    |
+---------------------------------------------------------------------------------------+
```

### 4-4. 오탐 처리 및 역반영 3대 액션 상세 동작

1. **`[본문 위치 확인]` 클릭 시**:
   - 모달을 닫거나 우측 도킹 미니바로 축소한 뒤 에디터 스크롤을 해당 `evidenceQuote` 문장 중앙으로 이동시키고 `::highlight(novelflow-consistency-warn)` 물결 밑줄을 활성화한다.
2. **`[의도된 연출 · 무시]` 드롭다운 선택 시**:
   - 선택한 사유(`flashback` | `illusion_dream` | `foreshadowing` | `false_positive`)와 범위(`episode_once` 또는 `entity_rule_permanent`)로 `IgnoredConsistencyRule` 레코드를 즉시 생성한다.
   - 별도 LLM 재호출 없이 프론트엔드 필터에서 해당 `fingerprint`(또는 `entityId + ruleType`)가 즉시 제외되어 상단 경고 배지 숫자가 실시간 차감된다.
   - 모달 하단 `[무시된 예외 규칙 관리]` 토글을 열면 언제든 무시 해제(복원)가 가능하다.
3. **`[아카이브 설정 업데이트 반영]` 클릭 시**:
   - *"본문 묘사가 맞고, 아카이브에 회복/이동 기록만 아직 안 적혀 있던 경우"* 를 위한 원클릭 해결책이다.
   - 인라인 미니 확인창에 추천 요약문(예: `"성광 치유력을 통해 왼팔 화상과 골절을 극복하고 양손 검술을 되찾음."`)이 자동 입력되며, 승인 시 현재 회차(`chapterOrder`)의 `CharacterHistoryLog` 및 `ArchiveItem.characterMeta.currentSummary`가 원자적으로 업데이트되어 모순이 즉시 해소된다.

---

## 5. 1회 호출당 예상 토큰·비용 시뮬레이션 및 단계별 구현 로드맵

### 5-1. 토큰 소모량 및 API 비용 정밀 시뮬레이션

한국어 웹소설 1회차 표준 분량(공백 포함 약 `5,500자`) 및 등록 아카이브 `50개`(회차 내 실제 등장 엔티티 평균 `6개`) 기준 실측 시뮬레이션이다.

#### (1) 컨텍스트 압축 전·후 토큰 비교
| 입력 구성 요소 | 비압축 전체 투입 시 (기존 통념) | 본 명세 슬라이싱 적용 시 | 절감률 |
| :--- | :---: | :---: | :---: |
| 시스템 프롬프트 & 스키마 지시문 | ~650 tokens | **~550 tokens** | -15% |
| 아카이브 & 누적 히스토리 컨텍스트 | 50개 전체 + 전 회차 로그 (~18,000 tokens) | 등장 6개 엔티티 직전 요약본 (**~420 tokens**) | **-97.7%** |
| 현재 회차 원고 본문 (최대 6,000자) | 과거 회차 포함 시 수만 tokens | 순수 평문 1회차 (**~2,600 tokens**) | - |
| **1회 총 입력(Input) 토큰** | **~21,000+ tokens** | **약 3,570 tokens** | **-83% 절감** |
| **1회 평균 출력(Output) 토큰** | ~500 tokens | **약 280 tokens** (충돌 0~2건 기준) | - |

#### (2) 모델별 실제 과금 시뮬레이션 (`gemini-3.5-flash-lite` 기준)
- **단가 기준**: Google AI Studio 무료 티어(일 최대 약 500회, 분당 15 RPM **무료**), 유료 전환(Pay-as-you-go) 시 Input **\$0.30 / 1M tokens**, Output **\$2.50 / 1M tokens** (환율 1,400원 기준).

| 사용 시나리오 | 호출 횟수 | Google AI Studio 무료 티어 비용 | 유료 티어 전환 시 실비용 (KRW) |
| :--- | :---: | :---: | :---: |
| **일상 집필 중 (Tier 1 로컬 검증 상시 가동)** | API 0회 | **0원** | **0원** |
| **1개 회차 탈고 시 단독 `[설정 오류 검사]` 1회** | 1회 | **0원** (무료 쿼터 내) | \$0.00177 (**약 2.5원**) |
| **`[설정 변화 감지]` 원패스 통합 실행 시 추가분** | 추가 0회 (1회 통합) | **0원** | 추가 약 \$0.0005 (**약 0.7원**) |
| **동일 원고 재확인 / 오탐 무시 처리 시 (DJB2 캐시)** | API 0회 | **0원** | **0원** |
| **100화 완결 장편 전 회차 검사 + 퇴고 재검사(총 150회)** | 150회 | **0원** | \$0.265 (**총 약 370원**) |

> **결론**: 컨텍스트 슬라이싱과 DJB2 해시 캐싱 덕분에 개인 작가는 무료 API 키만으로도 일일 쿼터 걱정 없이 **완전 0원**으로 사용할 수 있으며, 상용 유료 API로 운영하더라도 **장편 1작품 완결 전체에 약 300~400원 미만**의 초저비용으로 운영 가능하다.

---

### 5-2. 단계별 구현 로드맵 (Step 1 ~ Step 4)

차후 실제 코드 구현 세션에서는 아래 4단계를 순차 진행하며 매 Step 종료 시마다 `npx tsc -b` 및 `npm run lint` 게이트를 통과해야 한다.

- **Step 1: 데이터 모델 확장 & Tier 1 로컬 결정론적 룰 엔진 구축**
  - `src/components/workspace/types.ts`: `ConsistencyIssue`, `IgnoredConsistencyRule`, `ConsistencyReportResult` 및 선택적 `lifecycleState` 타입 비파괴 추가.
  - `src/utils/localConsistencyValidator.ts` (신규): 종료 상태 재등장(회상 문맥 감쇠 포함), 연도 역전, 출생/본문 나이 모순 감지 순수 함수 구현.
  - `WorkspacePage.tsx` & `WorkspaceLayoutManager.tsx`: `ignoredConsistencyRules` 로컬스토리지(`novelflow_ignored_consistency_${projectId}`) + 선택적 Supabase 동기화 상태 연결.
  - *[검증 게이트 1: `npx tsc -b` & `npm run lint`]*

- **Step 2: Tier 2 AI 서사 모순 검증 서비스 & 원패스 통합 파이프라인 구현**
  - `src/services/multiAiService.ts`: Groq 백업망에 현행 오픈웨이트 모델(`openai/gpt-oss-120b`) 우선 시도 후 레거시 모델 폴백 보강.
  - `src/services/settingConsistencyService.ts` (신규): 등장 엔티티 슬라이싱, 6,000자 본문 압축기, 승인/무시 불변 DJB2 해시 캐시, 15초 쿨다운 및 Tier 1 + Tier 2 병합기 구현.
  - `src/services/characterHistoryAiService.ts`: 탈고 시 원패스 동시 검사(`includeConsistencyCheck?: boolean`) 선택 옵션 연동.
  - *[검증 게이트 2: `npx tsc -b` & `npm run lint`]*

- **Step 3: 에디터 무변이 경고 하이라이트(`CSS.highlights`) & 검증 리포트 모달 UI 구현**
  - `MainEditorCanvas.tsx` & `EditorToolbar.tsx`: `<ShieldAlert /> 설정 오류 검사` 버튼, 시점 바 우측 비침투형 `[설정 주의 N건]` 배지, 런타임 `::highlight(novelflow-consistency-warn)` 스타일 선언 추가.
  - `src/hooks/useConsistencyHighlights.ts` (신규): 다중 분할 패널 안전 `CSS.highlights` 물결 밑줄 등록 및 `evidenceQuote` 스크롤 포커스 훅 구현.
  - `src/components/workspace/writingspace/Modals/SettingConsistencyModal.tsx` (신규) & `WritingSpace.tsx`: 리포트 카드 뷰, `[본문 위치 확인]`, `[의도된 연출 · 무시]`, `[아카이브 설정 업데이트 반영]`, `[무시 규칙 관리]` 인터랙션 완결.
  - *[검증 게이트 3: `npx tsc -b` & `npm run lint`]*

- **Step 4: 프로덕션 번들 빌드, 시니어 코드 리뷰어 감사 및 문서 마감**
  - `npx tsc -b`, `npm run lint`, `npm run build` 전체 무결성 검증.
  - 한글 IME 조합 보호, 과거 회차 역방향 오탐 0건, 분할 화면 격리, OS 텍스트 이모지 0건 전수 코드 감사 수행 후 아키텍처 문서 및 작업 로그 기록.

---

## 6. 구현 시 필수 회귀 방지 체크리스트 (`Coding_Rules.md` 준수)

- [ ] **에디터 DOM 무변이**: 경고 위치 표시 전·후 `editorRef.current.innerHTML`이 단 1글자도 변하지 않는가?
- [ ] **한글 IME 안전성**: 한글 조합 중(`compositionstart` ~ `compositionend`) Tier 1 스캔이나 하이라이트 갱신이 개입하지 않는가?
- [ ] **과거 회차 스포일러·역오탐 차단**: 제 30화에서 사망한 인물이 제 5화 본문에서 대사를 칠 때(정상 과거 시점) 경고가 발생하지 않는가? (`logsBefore` 필터 엄수)
- [ ] **오탐 무시 즉시성**: `[의도된 연출 · 무시]` 클릭 시 추가 AI API 호출 없이 즉시 목록과 상단 배지 카운트에서 차감되는가?
- [ ] **아이콘 단일화**: 모든 신규 배지·버튼·모달에 유니코드 이모지가 0건이며 `lucide-react` 아이콘만 사용되었는가?

---

## 7. v1.1.0 `flash-lite` 경량 모델 최적화 반영 내역 (2026-11-28)

- **원고 윈도우 확장 및 앵커 병합**: 기존 6,000자 제한(`sliceManuscriptForConsistency`)을 폐지하고 공통 `buildAnchorMergedManuscript`(10,000자 이하 전문 전달 + 초과 시 엔티티 앵커 ±400자 병합)로 교체하여 장편 회차 중반부 모순 누락을 해결함.
- **단일 목적 병렬 검증 전환**: `[설정 변화 감지]` 실행 시 원패스 동시 추출로 인한 부실 결과 캐시 오염을 차단하기 위해, `WritingSpace.tsx`에서 변화 추출과 `runTier2ConsistencyCheck`를 `Promise.allSettled`로 병렬 분리 실행하고 캐시 버전을 `v3_anchor_cons::`로 갱신함.
