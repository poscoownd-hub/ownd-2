-- v4 판단 호출 계측(judge_calls)·지역×종목×시간 검색 집계(segment_metrics_daily) 테이블(추가형). 여러 번 실행해도 안전(IF NOT EXISTS).
-- 기존 테이블·데이터를 바꾸거나 지우지 않는다. 적용: 비공개 Lambda 작업 apply-migration(OWND_PRIVATE_OPS 허용 시) 또는 npm run db:apply-migration -- 004_judge_calls_segments.sql
BEGIN;
-- ── v4 판단 호출 계측 · 지역×종목×시간 집계 ─────────────
CREATE TABLE IF NOT EXISTS judge_calls (
  call_id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('CLASSIFY_UTTERANCE','SEMANTIC_FIT','REVIEW_JUDGMENT')),
  ref_id TEXT NOT NULL,
  judge_version TEXT NOT NULL,
  call_count INTEGER NOT NULL CHECK (call_count >= 0),
  item_count INTEGER NOT NULL CHECK (item_count >= 0),
  failed_count INTEGER NOT NULL CHECK (failed_count >= 0),
  insufficient_count INTEGER NOT NULL CHECK (insufficient_count >= 0),
  latency_ms INTEGER NOT NULL CHECK (latency_ms >= 0),
  is_reprocess BOOLEAN NOT NULL,
  called_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS judge_calls_purpose_idx ON judge_calls(purpose, called_at);
CREATE TABLE IF NOT EXISTS segment_metrics_daily (
  local_date DATE NOT NULL,
  region_code TEXT NOT NULL,
  sport TEXT NOT NULL,
  time_band TEXT NOT NULL CHECK (time_band IN ('DAWN','MORNING','AFTERNOON','EVENING','ANY')),
  metrics JSONB NOT NULL,
  aggregation_version TEXT NOT NULL,
  aggregated_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (local_date, region_code, sport, time_band)
);
COMMIT;
