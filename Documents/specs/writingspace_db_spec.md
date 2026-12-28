# 집필실(WritingSpace) Supabase 데이터베이스 명세서

- **적용 마이그레이션**: `writingspace_schema_completion` (Supabase 프로젝트 `novelflow`)
- **작성일**: 2026-12-07

---

## 1. 테이블별 스키마 및 동기화 매트릭스

| 테이블 | 핵심 신규/보강 컬럼 | 로컬 스토리지 키 | 동기화 방식 |
| :--- | :--- | :--- | :--- |
| `projects` | `target_word_count` (기본 `5000`),<br>`chronology_config` (`{calendarEraName:'', baseStartYear:null, ageCountMode:'standard'}`),<br>`editor_autosave_config` (`{wordsEnabled:true, wordsThreshold:1000, timeEnabled:false, timeInterval:15}`) | `novelflow_project_settings_${projectId}`,<br>`novelflow_autosave_config_${projectId}` | `NULL`이면 로컬/확정 기본값으로 최초 1회 DB 이관, 이후 양방향 동기화 |
| `episodes` | `story_year`, `story_time_label`, `ai_analyzed_hash`, `deleted_at` | `novelflow_episodes_${projectId}`,<br>`novelflow_trash_${projectId}` | 활성(`deleted_at IS NULL`) / 휴지통(`deleted_at IS NOT NULL`) Soft-Delete 통합 |
| `episode_versions` | `version_type` (`'manual' \| 'auto_words' \| 'auto_time' \| 'pre_replace_backup'`) | `novelflow_snapshots_${projectId}_${episodeId}` | 회차별 스냅샷 저장/조회/30일 경과 자동 정리 |
| `character_history_logs` | 신설 (`episode_id` `ON DELETE SET NULL`, `project_id` `ON DELETE CASCADE`) | `novelflow_char_history_${projectId}` | 소유자 RLS(`projects.user_id = auth.uid()`) 적용 |
| `foreshadowings` | `target_chapter` `NULL` 허용 (`allow_nullable_foreshadowing_target_chapter` 마이그레이션, 회수 시점 미정 지원) | `novelflow_foreshadowings_${projectId}`,<br>`novelflow_foreshadowings_dirty_${projectId}`,<br>`novelflow_foreshadowings_db_synced_${projectId}` | 400ms 디바운스 `upsert` + 차분 `delete` + 오프라인 dirty 영속 병합 |
| `user_settings` | 신설 (`user_id uuid PK`, `episode_naming_config jsonb` — `projectStartNumbers` 작품별 시작 번호 포함, `created_at`, `updated_at`) | `novelflow_episode_naming_config_${userId}`,<br>`novelflow_episode_naming_pending_${userId}` | 제목 템플릿 계정 전역 · `start` 모드 시작 번호 작품별 독립 관리 (`DEF-704` 미동기화 보호 포함) |
| `ai_rate_limits` | 신설 (`user_id`, `bucket`, `window_type` `'minute'\|'day'`, `window_start`, `request_count`, 복합 PK) + `consume_ai_rate_limit` RPC (`SECURITY INVOKER`, `service_role` 전용) | - | Edge Function v10(`ai-naming`, `ai-character-extract`) 사용자별 분당 15회 · 일일 통합 200회 영속 레이트 리밋 |
| `trash_episodes` | **DROPPED** (`episodes.deleted_at`로 이관 완료 후 제거) | - | `2026-12-18` 마이그레이션 `drop_legacy_trash_episodes` (`20261218092612`)로 `DROP` 완료 |

> **RLS 현황 (2026-12-28 Part 2 최종 실측)**: `public` 스키마 11개 테이블(`projects`, `episodes`, `episode_versions`, `foreshadowings`, `archives`, `archive_settings`, `character_history_logs`, `nodes`, `relations`, `user_settings`, `ai_rate_limits`) 전원 `RLS ON`, `USING (true)` 0건, `anon` 권한 전면 회수. 도메인 10개 테이블은 4종 소유자 정책(`TO authenticated`, `(select auth.uid())` initPlan 패턴) + `SEC-05` 보조 FK 동일 프로젝트 소속 `WITH CHECK`(`character_history_logs(character_id, episode_id)`, `nodes(archive_item_id)`, `episodes(parent_id)` + 비노출 `private.episode_belongs_to_user_project` 헬퍼) 적용 완료. `ai_rate_limits`는 `anon`/`authenticated` 직접 권한 전면 회수 및 `service_role` RPC 전용으로 격리. DB Security Advisor 경고 0건.

---

## 2. Soft-Delete 휴지통 동작 규격

1. **휴지통 이동 (`handleMoveToTrash`)**: `episodes` 행을 `DELETE`하지 않고 `UPDATE episodes SET deleted_at = now()` 실행 → `episode_versions`의 `ON DELETE CASCADE`가 발동하지 않아 스냅샷과 `order_index`가 100% 보존됩니다.
2. **휴지통 복구 (`handleSidebarRestoreEpisode`)**: `UPDATE episodes SET deleted_at = NULL` 실행 → 원래 정렬 순서와 과거 스냅샷 그대로 복구됩니다.
3. **영구 삭제 / 비우기 (`handleSidebarPermanentlyDeleteEpisode` / `handleSidebarEmptyTrash`)**: `deleted_at IS NOT NULL` 가드를 포함해 실제 `DELETE FROM episodes` 실행 → 이때만 `episode_versions`가 `CASCADE`로 함께 정리됩니다.
4. **자동 저장 안전 가드 (`WorkspacePage.tsx`)**: 활성 회차가 0개일 때 실행되는 정리 `DELETE`에 `.is('deleted_at', null)`을 적용해 휴지통 행·스냅샷이 연쇄 삭제되지 않도록 보호합니다.
