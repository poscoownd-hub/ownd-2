-- v10 추가형 마이그레이션(홈 장소 검색 기록: 검색 실행 종류 · 장소 후보 · 후보 공급 요약 · 이벤트의 장소 후보). 여러 번 실행해도 안전(IF NOT EXISTS).
-- 기존 행·제약·인덱스를 바꾸거나 지우지 않는다. 새 컬럼 2개는 NULL 허용이거나 기본값이 있어 기존 코드(v9)도 그대로 동작한다.
--   search_executions.search_kind: 기존 행은 기본값 'SLOT'(예약 슬롯 검색). 상수 기본값이라 테이블을 다시 쓰지 않는다.
--   analytics_events.place_candidate_id: 기존 행은 NULL.
-- 적용 순서: v10 API 코드 배포 전에 적용한다(코드가 새 컬럼·테이블에 쓴다). 되돌리기: 010_place_search_rollback.sql(검토형, 장소 검색 기록이 있으면 거부).
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE search_executions ADD COLUMN IF NOT EXISTS search_kind TEXT NOT NULL DEFAULT 'SLOT' CHECK (search_kind IN ('SLOT','PLACE'));
CREATE TABLE IF NOT EXISTS search_place_candidates (
  place_candidate_id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL REFERENCES search_executions(execution_id),
  rank INT NOT NULL CHECK (rank > 0),
  source TEXT NOT NULL CHECK (source IN ('OWND','PUBLIC','KAKAO')),
  facility_id TEXT REFERENCES facilities(facility_id),
  listing_id TEXT REFERENCES external_listings(listing_id),
  display_name TEXT,
  distance_km DOUBLE PRECISION,
  display_price BIGINT, display_price_currency CHAR(3),
  score DOUBLE PRECISION NOT NULL CHECK (score >= 0 AND score <= 1),
  evidence_version TEXT NOT NULL,
  judge_version TEXT NOT NULL,
  exposable BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (execution_id, rank),
  UNIQUE (execution_id, facility_id),
  CHECK ((source = 'OWND') = (facility_id IS NOT NULL)),
  CHECK (source = 'PUBLIC' OR listing_id IS NULL),
  CHECK (source <> 'KAKAO' OR display_name IS NULL)
);
CREATE INDEX IF NOT EXISTS search_place_candidates_facility_idx ON search_place_candidates(facility_id);
CREATE TABLE IF NOT EXISTS place_supply_snapshots (
  execution_id TEXT PRIMARY KEY REFERENCES search_executions(execution_id),
  search_center_lat DOUBLE PRECISION, search_center_lng DOUBLE PRECISION,
  radius_km DOUBLE PRECISION,
  retrieval JSONB NOT NULL,
  received_count INT NOT NULL,
  evaluated_count INT NOT NULL,
  received_by_source JSONB NOT NULL,
  evaluated_by_source JSONB NOT NULL,
  price_min BIGINT, price_min_currency CHAR(3),
  price_max BIGINT, price_max_currency CHAR(3),
  price_median BIGINT, price_median_currency CHAR(3),
  snapshot_at TIMESTAMPTZ NOT NULL
);
ALTER TABLE analytics_events ADD COLUMN IF NOT EXISTS place_candidate_id TEXT REFERENCES search_place_candidates(place_candidate_id);
COMMIT;
