-- v3 외부 스포츠 자원 테이블(추가형). 이미 운영 중인 DB에 적용한다. 여러 번 실행해도 안전(IF NOT EXISTS).
-- 기존 테이블·데이터를 바꾸거나 지우지 않는다. 적용: npm run db:apply-migration -- 003_external_sports.sql
BEGIN;
-- ── v3 외부 스포츠 자원(contract/publicSports.ts) ─────────
-- 외부 목록은 facilities/spaces/slots를 만들지 않는다(오운디 예약 재고 아님). 자체 시설은 linked_facility_id로만 연결하고 덮어쓰지 않는다.
CREATE TABLE IF NOT EXISTS external_listings (
  listing_id TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('ESHARE','YEONSU_SPORTS_BUSINESS_CSV','YEONSU_SPORTS_BUSINESS_API','AGENCY_REGISTRY')),
  external_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('FACILITY','PROGRAM','PARKING')),
  name TEXT NOT NULL,
  source_category TEXT,
  sport_codes JSONB NOT NULL,
  sport_basis TEXT NOT NULL,
  address TEXT,
  region_code TEXT,
  location_lat DOUBLE PRECISION, location_lng DOUBLE PRECISION,
  coordinate_status TEXT NOT NULL CHECK (coordinate_status IN ('SOURCE','GEOCODED','MISSING')),
  operator_name TEXT,
  agency_code TEXT,
  phone TEXT,
  image_url TEXT,
  detail_url TEXT,
  booking_url TEXT,
  channel_id TEXT,
  connection_level TEXT NOT NULL CHECK (connection_level IN ('FACILITY','PORTAL','ONSITE','INFO_ONLY')),
  reservation_method TEXT,
  eligibility JSONB NOT NULL,
  data_nature TEXT NOT NULL CHECK (data_nature IN ('REGISTRATION_STATUS','RESOURCE_LISTING','SOURCE_AVAILABILITY_FLAG')),
  source_availability_flag TEXT,
  source_updated_at TEXT,
  fetched_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ACTIVE','MISSING_FROM_SOURCE','DELETED_AT_SOURCE')),
  content_hash TEXT NOT NULL,
  merge_state TEXT NOT NULL CHECK (merge_state IN ('UNREVIEWED','CANDIDATE','LINKED','DISTINCT')),
  merge_candidate_facility_ids JSONB NOT NULL,
  linked_facility_id TEXT REFERENCES facilities(facility_id),
  extra JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS external_listings_source_uq ON external_listings(source, external_id);
CREATE INDEX IF NOT EXISTS external_listings_region_idx ON external_listings(region_code, kind, status);
CREATE TABLE IF NOT EXISTS external_sync_runs (
  run_id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  scope TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ,
  status TEXT NOT NULL CHECK (status IN ('SUCCEEDED','PARTIAL','FAILED','NOT_CONFIGURED')),
  fetched INTEGER NOT NULL, inserted INTEGER NOT NULL, updated INTEGER NOT NULL, unchanged INTEGER NOT NULL,
  skipped INTEGER NOT NULL, marked_missing INTEGER NOT NULL, api_calls INTEGER NOT NULL,
  error TEXT,
  notes JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS external_sync_runs_source_idx ON external_sync_runs(source, started_at);
COMMIT;
