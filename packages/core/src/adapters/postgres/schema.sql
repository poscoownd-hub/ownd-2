-- 오운디 PostgreSQL(AWS RDS) 스키마 — SQLite 스키마(adapters/sqlite/schema.ts)와 같은 의미.
-- **아직 어떤 DB에도 적용·연결하지 않았다.** 교체 시 이 파일로 마이그레이션 0001을 만든다.
-- 차이: 시각 TIMESTAMPTZ, JSON은 JSONB, 불리언은 BOOLEAN, 금액은 BIGINT(최소 화폐 단위) + 통화 CHAR(3).
-- 컬럼 이름은 adapters/sql/specs.ts 매핑과 1:1 (money → <col>, <col>_currency / geo → <col>_lat, <col>_lng).

BEGIN;

CREATE TABLE sync_state (id SMALLINT PRIMARY KEY CHECK (id = 1), version BIGINT NOT NULL);
INSERT INTO sync_state VALUES (1, 0);

-- ── 사용자·세션·사업자 ────────────────────────────────
CREATE TABLE users (
  user_id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('ACTIVE','SUSPENDED','DELETED')),
  display_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL, created_by TEXT NOT NULL, schema_version INT NOT NULL
);
CREATE TABLE sessions (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(user_id),
  started_at TIMESTAMPTZ NOT NULL, last_active_at TIMESTAMPTZ NOT NULL, ended_at TIMESTAMPTZ,
  app_version TEXT NOT NULL
);
CREATE TABLE operator_accounts (
  operator_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ACTIVE','SUSPENDED')),
  created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL, created_by TEXT NOT NULL, schema_version INT NOT NULL
);

-- ── 시설·공간·슬롯·가격 ───────────────────────────────
CREATE TABLE facilities (
  facility_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  ownership TEXT NOT NULL CHECK (ownership IN ('PUBLIC','PRIVATE')),
  status TEXT NOT NULL CHECK (status IN ('DRAFT','ACTIVE','SUSPENDED','CLOSED')),
  timezone TEXT NOT NULL,
  address TEXT NOT NULL,
  region_code TEXT NOT NULL,
  region_label TEXT NOT NULL,
  location_lat DOUBLE PRECISION, location_lng DOUBLE PRECISION,   -- 지리 검색 확장(PostGIS) 시 geography 컬럼 추가 검토
  sports JSONB NOT NULL,
  description TEXT NOT NULL,
  parking_info TEXT NOT NULL,
  amenities JSONB NOT NULL,
  image_keys JSONB NOT NULL,
  external_booking_url TEXT,
  cancellation_policy_id TEXT NOT NULL,
  operating_hours JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL, created_by TEXT NOT NULL, schema_version INT NOT NULL
);
CREATE INDEX facilities_region_idx ON facilities(region_code, status);
CREATE INDEX facilities_sports_gin ON facilities USING GIN (sports);
CREATE TABLE facility_memberships (
  operator_id TEXT NOT NULL REFERENCES operator_accounts(operator_id),
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  role TEXT NOT NULL CHECK (role IN ('OWNER','MANAGER','STAFF')),
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (operator_id, facility_id)
);
CREATE TABLE cancellation_policies (
  policy_id TEXT NOT NULL,
  version INT NOT NULL,
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  rules JSONB NOT NULL,
  description TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL, created_by TEXT NOT NULL,
  PRIMARY KEY (policy_id, version)
);
CREATE TABLE spaces (
  space_id TEXT PRIMARY KEY,
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  name TEXT NOT NULL,
  sport TEXT NOT NULL,
  capacity INT NOT NULL CHECK (capacity > 0),
  indoor BOOLEAN NOT NULL,
  attributes JSONB NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ACTIVE','INACTIVE')),
  created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL, created_by TEXT NOT NULL, schema_version INT NOT NULL
);
CREATE INDEX spaces_facility_idx ON spaces(facility_id);
CREATE TABLE slots (
  slot_id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES spaces(space_id),
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OPEN','BLOCKED','CLOSED')),
  capacity INT NOT NULL CHECK (capacity > 0),
  block_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL, created_by TEXT NOT NULL, schema_version INT NOT NULL,
  CHECK (ends_at > starts_at)
);
CREATE INDEX slots_facility_time_idx ON slots(facility_id, starts_at);
CREATE UNIQUE INDEX slots_space_start_uq ON slots(space_id, starts_at) WHERE status <> 'CLOSED';
-- 운영 DB에서는 같은 공간의 판매 슬롯 시간 겹침도 DB가 막는다(btree_gist 필요):
-- CREATE EXTENSION IF NOT EXISTS btree_gist;
-- ALTER TABLE slots ADD CONSTRAINT slots_no_overlap EXCLUDE USING gist (space_id WITH =, tstzrange(starts_at, ends_at) WITH &&) WHERE (status <> 'CLOSED');
CREATE TABLE slot_prices (
  price_id TEXT PRIMARY KEY,
  slot_id TEXT NOT NULL REFERENCES slots(slot_id),
  price BIGINT NOT NULL CHECK (price >= 0),
  price_currency CHAR(3) NOT NULL,
  effective_from TIMESTAMPTZ NOT NULL,
  effective_to TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL, created_by TEXT NOT NULL
);
CREATE INDEX slot_prices_slot_idx ON slot_prices(slot_id, effective_from);
CREATE UNIQUE INDEX slot_prices_current_uq ON slot_prices(slot_id) WHERE effective_to IS NULL;

-- ── 대화형 검색 ───────────────────────────────────────
CREATE TABLE search_conversations (
  conversation_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(user_id),
  status TEXT NOT NULL CHECK (status IN ('OPEN','CLOSED')),
  created_at TIMESTAMPTZ NOT NULL, ended_at TIMESTAMPTZ
);
CREATE TABLE query_turns (
  turn_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES search_conversations(conversation_id),
  seq INT NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  raw_text_ref TEXT,                 -- S3 키(마스킹 원문, 30일 보존)
  raw_expires_at TIMESTAMPTZ,
  masked_text TEXT NOT NULL,         -- 운영에서는 비우거나 제거(원문은 S3에만)
  interpretation TEXT NOT NULL CHECK (interpretation IN ('INTERPRETED','PARTIAL','NEEDS_CONFIRMATION','UNSUPPORTED')),
  parser_version TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (conversation_id, seq)
);
CREATE TABLE search_conditions (
  condition_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES search_conversations(conversation_id),
  dimension TEXT NOT NULL CHECK (dimension IN ('ACTIVITY','SCHEDULE','CAPACITY','LOCATION_ACCESS','PRICE','FACILITY','EXPERIENCE_QUALITY')),
  facet TEXT NOT NULL,
  current_status TEXT NOT NULL CHECK (current_status IN ('PENDING','ACTIVE','ENDED')),
  current_version_id TEXT NOT NULL,
  created_turn_id TEXT NOT NULL REFERENCES query_turns(turn_id),
  ended_turn_id TEXT REFERENCES query_turns(turn_id)
);
CREATE TABLE condition_versions (
  condition_version_id TEXT PRIMARY KEY,
  condition_id TEXT NOT NULL REFERENCES search_conditions(condition_id),
  version INT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('STRUCTURED','SEMANTIC')),
  mode TEXT NOT NULL CHECK (mode IN ('FILTER','RANK')),
  payload JSONB NOT NULL,
  priority TEXT CHECK (priority IN ('LOW','MEDIUM','HIGH')),
  status TEXT NOT NULL CHECK (status IN ('PENDING','ACTIVE','ENDED')),
  source_turn_id TEXT NOT NULL REFERENCES query_turns(turn_id),
  confidence REAL NOT NULL,
  pending_reason TEXT,
  taxonomy_version TEXT NOT NULL,
  judge_version TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (condition_id, version),
  CHECK (mode = 'RANK' OR priority IS NULL)
);
CREATE TABLE condition_transitions (
  transition_id TEXT PRIMARY KEY,
  turn_id TEXT NOT NULL REFERENCES query_turns(turn_id),
  condition_id TEXT NOT NULL REFERENCES search_conditions(condition_id),
  action TEXT NOT NULL CHECK (action IN ('ADD','UPDATE','REMOVE','NO_CHANGE')),
  from_version_id TEXT REFERENCES condition_versions(condition_version_id),
  to_version_id TEXT REFERENCES condition_versions(condition_version_id),
  rationale TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE search_executions (
  execution_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES search_conversations(conversation_id),
  trigger_turn_id TEXT NOT NULL REFERENCES query_turns(turn_id),
  user_id TEXT NOT NULL REFERENCES users(user_id),
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  executed_at TIMESTAMPTZ NOT NULL,
  search_location_lat DOUBLE PRECISION, search_location_lng DOUBLE PRECISION,
  search_region_code TEXT,
  result_count INT NOT NULL,
  algorithm_version TEXT NOT NULL,
  sort_policy_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('EXECUTED','BLOCKED_CONFLICT')),
  search_kind TEXT NOT NULL DEFAULT 'SLOT' CHECK (search_kind IN ('SLOT','PLACE'))  -- v10: SLOT 예약 슬롯 검색 / PLACE 홈 장소 검색
);
CREATE INDEX search_executions_region_idx ON search_executions(search_region_code, executed_at);
CREATE TABLE execution_conditions (
  execution_id TEXT NOT NULL REFERENCES search_executions(execution_id),
  condition_version_id TEXT NOT NULL REFERENCES condition_versions(condition_version_id),
  normalized_weight DOUBLE PRECISION,
  facet TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('FILTER','RANK')),
  label TEXT NOT NULL,
  PRIMARY KEY (execution_id, condition_version_id),
  CHECK (mode = 'RANK' OR normalized_weight IS NULL)
);
CREATE TABLE supply_snapshots (
  execution_id TEXT PRIMARY KEY REFERENCES search_executions(execution_id),
  search_area JSONB NOT NULL, search_window JSONB NOT NULL,
  facilities_before_filter INT NOT NULL,
  facilities_after_filter INT NOT NULL,
  available_slots_after_filter INT NOT NULL,
  price_min BIGINT, price_min_currency CHAR(3),
  price_max BIGINT, price_max_currency CHAR(3),
  price_median BIGINT, price_median_currency CHAR(3),
  applied_filters JSONB NOT NULL,
  relaxable_condition_ids JSONB NOT NULL,
  snapshot_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE search_candidates (
  candidate_id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL REFERENCES search_executions(execution_id),
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  space_id TEXT NOT NULL REFERENCES spaces(space_id),
  slot_id TEXT NOT NULL REFERENCES slots(slot_id),
  display_price BIGINT NOT NULL, display_price_currency CHAR(3) NOT NULL,
  distance_km DOUBLE PRECISION,
  fits JSONB NOT NULL,
  applied_weights JSONB NOT NULL,
  final_score DOUBLE PRECISION NOT NULL,
  rank INT NOT NULL,
  exposable BOOLEAN NOT NULL,
  available_slot_count INT NOT NULL,
  rep_slot_starts_at TIMESTAMPTZ NOT NULL, rep_slot_ends_at TIMESTAMPTZ NOT NULL, rep_space_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (execution_id, facility_id),
  UNIQUE (execution_id, rank)
);

-- ── 행동 이벤트 ───────────────────────────────────────
CREATE TABLE analytics_events (
  event_id TEXT PRIMARY KEY,                 -- 앱 UUID, 재전송 멱등
  type TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(user_id),
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  execution_id TEXT REFERENCES search_executions(execution_id),
  candidate_id TEXT REFERENCES search_candidates(candidate_id),
  facility_id TEXT REFERENCES facilities(facility_id),
  space_id TEXT REFERENCES spaces(space_id),
  slot_id TEXT REFERENCES slots(slot_id),
  occurred_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL,
  app_version TEXT NOT NULL,
  props JSONB NOT NULL,
  place_candidate_id TEXT  -- v10 홈 장소 검색 후보(외래키는 아래 v10 구간에서: 후보 테이블이 공공 목록 테이블 뒤에 만들어진다)
);
CREATE INDEX analytics_events_facility_idx ON analytics_events(facility_id, type, occurred_at);
CREATE INDEX analytics_events_execution_idx ON analytics_events(execution_id);
CREATE TABLE analytics_events_rejected (
  reject_id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  user_id TEXT,
  reason TEXT NOT NULL,
  payload JSONB NOT NULL,
  received_at TIMESTAMPTZ NOT NULL
);

-- ── 예약·결제·취소·환불 ───────────────────────────────
CREATE TABLE bookings (
  booking_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(user_id),
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  space_id TEXT NOT NULL REFERENCES spaces(space_id),
  slot_id TEXT NOT NULL REFERENCES slots(slot_id),
  source_execution_id TEXT REFERENCES search_executions(execution_id),
  source_candidate_id TEXT REFERENCES search_candidates(candidate_id),
  channel TEXT NOT NULL CHECK (channel IN ('SEARCH','MAP','DIRECT','SAVED')),
  party_size INT NOT NULL CHECK (party_size > 0),
  price_id TEXT NOT NULL REFERENCES slot_prices(price_id),
  facility_amount BIGINT NOT NULL CHECK (facility_amount >= 0), facility_amount_currency CHAR(3) NOT NULL,
  platform_fee BIGINT NOT NULL CHECK (platform_fee >= 0), platform_fee_currency CHAR(3) NOT NULL,
  total_amount BIGINT NOT NULL CHECK (total_amount >= 0), total_amount_currency CHAR(3) NOT NULL,
  slot_starts_at TIMESTAMPTZ NOT NULL,
  slot_ends_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('REQUESTED','REJECTED','PENDING_PAYMENT','CONFIRMED','COMPLETED','PAYMENT_FAILED','EXPIRED','CANCELLED')),
  hold_expires_at TIMESTAMPTZ,
  cancellation_policy_id TEXT NOT NULL,
  cancellation_policy_version INT NOT NULL,
  idempotency_key TEXT NOT NULL,
  failure_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL, created_by TEXT NOT NULL, schema_version INT NOT NULL,
  CHECK (total_amount = facility_amount + platform_fee),
  UNIQUE (user_id, idempotency_key)
);
-- 슬롯 점유 규칙은 v7 트리거(bookings_slot_occupancy_trg, 파일 끝 — slot_price_units 뒤에 만든다). 기존 DB는 migrations/007_shared_capacity.sql
CREATE INDEX bookings_slot_idx ON bookings(slot_id, status);
CREATE INDEX bookings_facility_idx ON bookings(facility_id, slot_starts_at);
CREATE INDEX bookings_user_idx ON bookings(user_id, created_at);

CREATE TABLE payments (
  payment_id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(booking_id),
  provider TEXT NOT NULL,
  provider_mode TEXT NOT NULL CHECK (provider_mode IN ('TEST','LIVE')),
  pg_reference TEXT UNIQUE,
  requested_amount BIGINT NOT NULL CHECK (requested_amount >= 0), requested_amount_currency CHAR(3) NOT NULL,
  approved_amount BIGINT, approved_amount_currency CHAR(3),
  refunded_amount BIGINT NOT NULL DEFAULT 0, refunded_amount_currency CHAR(3) NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('REQUESTED','APPROVED','FAILED','CANCELLED','PARTIALLY_REFUNDED','REFUNDED')),
  approved_at TIMESTAMPTZ,
  failure_reason TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL, created_by TEXT NOT NULL, schema_version INT NOT NULL,
  CHECK (refunded_amount >= 0 AND refunded_amount <= COALESCE(approved_amount, 0))
);
CREATE INDEX payments_booking_idx ON payments(booking_id);

CREATE TABLE cancellations (
  cancellation_id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(booking_id),
  requested_by TEXT NOT NULL CHECK (requested_by IN ('USER','OPERATOR','SYSTEM')),
  requester_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  policy_id TEXT NOT NULL,
  policy_version INT NOT NULL,
  refund_rate NUMERIC(5,4) NOT NULL CHECK (refund_rate BETWEEN 0 AND 1),
  expected_refund BIGINT NOT NULL CHECK (expected_refund >= 0), expected_refund_currency CHAR(3) NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ACCEPTED','REJECTED','MANUAL_REVIEW')),
  requested_at TIMESTAMPTZ NOT NULL,
  decided_at TIMESTAMPTZ
);
CREATE TABLE refunds (
  refund_id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL REFERENCES payments(payment_id),
  booking_id TEXT NOT NULL REFERENCES bookings(booking_id),
  cancellation_id TEXT REFERENCES cancellations(cancellation_id),
  amount BIGINT NOT NULL CHECK (amount > 0), amount_currency CHAR(3) NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('REQUESTED','SUCCEEDED','FAILED')),
  pg_reference TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  requested_at TIMESTAMPTZ NOT NULL,
  completed_at TIMESTAMPTZ,
  failure_reason TEXT
);
CREATE INDEX refunds_payment_idx ON refunds(payment_id);

-- 누적 환불(요청+성공) ≤ 승인액. 행 잠금으로 동시 환불도 직렬화한다.
CREATE OR REPLACE FUNCTION refunds_total_check() RETURNS trigger AS $$
DECLARE approved BIGINT; used BIGINT;
BEGIN
  IF NEW.status NOT IN ('REQUESTED','SUCCEEDED') THEN RETURN NEW; END IF;
  SELECT COALESCE(approved_amount, 0) INTO approved FROM payments WHERE payment_id = NEW.payment_id FOR UPDATE;
  SELECT COALESCE(SUM(amount), 0) INTO used FROM refunds
    WHERE payment_id = NEW.payment_id AND status IN ('REQUESTED','SUCCEEDED') AND refund_id <> NEW.refund_id;
  IF used + NEW.amount > approved THEN
    RAISE EXCEPTION 'REFUND_EXCEEDS_PAYMENT' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER refunds_total_check_trg BEFORE INSERT OR UPDATE OF amount, status ON refunds
  FOR EACH ROW EXECUTE FUNCTION refunds_total_check();

-- ── 이용·리뷰 ─────────────────────────────────────────
CREATE TABLE usages (
  usage_id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL UNIQUE REFERENCES bookings(booking_id),
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  status TEXT NOT NULL CHECK (status IN ('CHECKED_IN','COMPLETED','NO_SHOW','UNCONFIRMED')),
  evidence TEXT NOT NULL CHECK (evidence IN ('OPERATOR_CHECK','QR_CHECKIN','SYSTEM_TIMEOUT')),
  confirmed_by TEXT NOT NULL,
  checked_in_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE reviews (
  review_id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL UNIQUE REFERENCES bookings(booking_id),
  usage_id TEXT NOT NULL REFERENCES usages(usage_id),
  user_id TEXT NOT NULL REFERENCES users(user_id),
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  space_id TEXT NOT NULL REFERENCES spaces(space_id),
  rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  tags JSONB NOT NULL,
  body_ref TEXT NOT NULL,             -- S3 키
  body TEXT NOT NULL,                 -- 운영에서는 제거 검토(원문은 S3)
  photo_refs JSONB NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PUBLISHED','IN_REVIEW','REJECTED')),
  reply JSONB,
  created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL, created_by TEXT NOT NULL, schema_version INT NOT NULL
);
CREATE INDEX reviews_facility_idx ON reviews(facility_id, created_at);
CREATE TABLE review_decisions (
  review_decision_id TEXT PRIMARY KEY,
  review_id TEXT NOT NULL REFERENCES reviews(review_id),
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  aspect TEXT NOT NULL,
  stance TEXT NOT NULL CHECK (stance IN ('NOT_RELATED','POSITIVE','NEGATIVE','MIXED','UNDETERMINED')),
  intensity REAL,
  confidence REAL NOT NULL,
  judge_model TEXT NOT NULL,
  question_schema_version TEXT NOT NULL,
  is_development_judge BOOLEAN NOT NULL,
  decided_at TIMESTAMPTZ NOT NULL,
  review_state TEXT NOT NULL CHECK (review_state IN ('ACCEPTED','NEEDS_REVIEW')),
  UNIQUE (review_id, aspect, judge_model, question_schema_version)
);

-- ── 변경 이력·지표·멱등 ───────────────────────────────
CREATE TABLE facility_change_log (
  change_id TEXT PRIMARY KEY,
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  target_type TEXT NOT NULL CHECK (target_type IN ('FACILITY','SPACE','SLOT','SLOT_PRICE','OPERATING_HOURS','POLICY')),
  target_id TEXT NOT NULL,
  change_type TEXT NOT NULL CHECK (change_type IN ('CREATE','UPDATE','STATUS_CHANGE','PRICE_CHANGE','BLOCK','UNBLOCK','DELETE_SOFT')),
  before JSONB, after JSONB,
  reason TEXT,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('USER','OPERATOR','SYSTEM','PG_WEBHOOK')),
  actor_id TEXT NOT NULL,
  changed_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX facility_change_log_idx ON facility_change_log(facility_id, changed_at);
CREATE TABLE facility_metrics_daily (
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  local_date DATE NOT NULL,
  dimension_key TEXT NOT NULL,
  metrics JSONB NOT NULL,
  aggregation_version TEXT NOT NULL,
  aggregated_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (facility_id, local_date, dimension_key)
);
CREATE TABLE idempotency_records (
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response JSONB,
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (scope, key)
);
-- 개발용 PG를 PostgreSQL에서도 검증할 수 있도록 별도 테이블에 격리한다.
-- 실제 PG로 전환한 뒤에는 이 테이블을 사용하지 않는다.
CREATE TABLE dev_pg_transactions (
  pg_reference TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL,
  booking_id TEXT NOT NULL,
  amount BIGINT NOT NULL, amount_currency CHAR(3) NOT NULL,
  method TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('READY','APPROVED','FAILED','CANCELLED')),
  refunded_amount BIGINT NOT NULL DEFAULT 0,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL
);

-- ── v2 소셜 (contract/social.ts, CONTRACT.md D20·D21) ─────────
-- 피드의 글 = reviews(status=PUBLISHED). 아래는 프로필·관계·반응만 저장한다.
-- 토글형(팔로우·좋아요·저장)은 해제 시 행 삭제(D20), 댓글은 soft delete(deleted_at).
CREATE TABLE user_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(user_id),
  bio TEXT NOT NULL CHECK (char_length(bio) <= 80),
  region_code TEXT,
  favorite_sports JSONB NOT NULL,     -- taxonomy SPORTS 코드 배열
  avatar_ref TEXT,                    -- S3 키
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE follows (
  follower_id TEXT NOT NULL REFERENCES users(user_id),
  followee_id TEXT NOT NULL REFERENCES users(user_id),
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (follower_id, followee_id),
  CHECK (follower_id <> followee_id)
);
CREATE INDEX follows_followee_idx ON follows(followee_id);
CREATE TABLE review_likes (
  review_id TEXT NOT NULL REFERENCES reviews(review_id),
  user_id TEXT NOT NULL REFERENCES users(user_id),
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (review_id, user_id)
);
CREATE TABLE review_comments (
  comment_id TEXT PRIMARY KEY,
  review_id TEXT NOT NULL REFERENCES reviews(review_id),
  user_id TEXT NOT NULL REFERENCES users(user_id),
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 300),
  created_at TIMESTAMPTZ NOT NULL,
  deleted_at TIMESTAMPTZ
);
CREATE INDEX review_comments_review_idx ON review_comments(review_id, created_at);
CREATE TABLE saved_facilities (
  user_id TEXT NOT NULL REFERENCES users(user_id),
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (user_id, facility_id)
);
-- ── v11 community posts + direct text chat ─────────────────
CREATE TABLE community_posts (
  post_id TEXT PRIMARY KEY,
  author_id TEXT NOT NULL REFERENCES users(user_id),
  category TEXT NOT NULL CHECK (category IN ('FREE','WORKOUT_PARTNER','QUESTION','INFORMATION')),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  deleted_at TIMESTAMPTZ
);
CREATE INDEX community_posts_created_idx ON community_posts(created_at DESC);
CREATE TABLE community_post_reactions (
  post_id TEXT NOT NULL REFERENCES community_posts(post_id),
  user_id TEXT NOT NULL REFERENCES users(user_id),
  emoji TEXT NOT NULL CHECK (emoji IN ('❤️','👍','🔥','💪','😂','😮')),
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (post_id, user_id, emoji)
);
CREATE TABLE community_post_photos (
  post_id TEXT NOT NULL REFERENCES community_posts(post_id),
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 9),
  photo_ref TEXT NOT NULL,
  PRIMARY KEY (post_id, position)
);
CREATE TABLE community_post_comments (
  comment_id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES community_posts(post_id),
  user_id TEXT NOT NULL REFERENCES users(user_id),
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 300),
  created_at TIMESTAMPTZ NOT NULL,
  deleted_at TIMESTAMPTZ
);
CREATE INDEX community_post_comments_post_idx ON community_post_comments(post_id, created_at);
CREATE TABLE chat_rooms (
  chat_id TEXT PRIMARY KEY,
  participant_a TEXT NOT NULL REFERENCES users(user_id),
  participant_b TEXT NOT NULL REFERENCES users(user_id),
  last_message TEXT NOT NULL DEFAULT '',
  last_message_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (participant_a, participant_b),
  CHECK (participant_a < participant_b)
);
CREATE TABLE chat_messages (
  message_id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chat_rooms(chat_id),
  sender_id TEXT NOT NULL REFERENCES users(user_id),
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX chat_messages_room_idx ON chat_messages(chat_id, created_at);
CREATE TABLE chat_reads (
  chat_id TEXT NOT NULL REFERENCES chat_rooms(chat_id),
  user_id TEXT NOT NULL REFERENCES users(user_id),
  last_read_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (chat_id, user_id)
);
CREATE TABLE school_reservations (
  reservation_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(user_id),
  school_id TEXT NOT NULL,
  school_name TEXT NOT NULL,
  school_address TEXT NOT NULL,
  facility_names JSONB NOT NULL,
  date DATE NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  purpose TEXT NOT NULL,
  user_name TEXT NOT NULL,
  user_phone TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  CHECK (end_time > start_time)
);
CREATE INDEX school_reservations_user_created_idx ON school_reservations(user_id, created_at DESC);
CREATE TABLE workout_logs (
  log_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(user_id),
  date TEXT NOT NULL CHECK (date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  weight_training JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(weight_training) = 'array'),
  cardio JSONB NOT NULL DEFAULT '{"type":"","durationMinutes":null}'::jsonb CHECK (jsonb_typeof(cardio) = 'object'),
  target_area TEXT NOT NULL DEFAULT '' CHECK (length(target_area) <= 120),
  review TEXT NOT NULL DEFAULT '' CHECK (length(review) <= 500),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX workout_logs_user_date_idx ON workout_logs(user_id, date DESC, created_at DESC);

COMMIT;

-- ── v3 외부 스포츠 자원(contract/publicSports.ts) ─────────
-- 외부 목록은 facilities/spaces/slots를 만들지 않는다(오운디 예약 재고 아님). 자체 시설은 linked_facility_id로만 연결하고 덮어쓰지 않는다.
CREATE TABLE external_listings (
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
CREATE UNIQUE INDEX external_listings_source_uq ON external_listings(source, external_id);
CREATE INDEX external_listings_region_idx ON external_listings(region_code, kind, status);
CREATE TABLE external_sync_runs (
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
CREATE INDEX external_sync_runs_source_idx ON external_sync_runs(source, started_at);
-- ── v4 판단 호출 계측 · 지역×종목×시간 집계 ─────────────
CREATE TABLE judge_calls (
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
CREATE INDEX judge_calls_purpose_idx ON judge_calls(purpose, called_at);
CREATE TABLE segment_metrics_daily (
  local_date DATE NOT NULL,
  region_code TEXT NOT NULL,
  sport TEXT NOT NULL,
  time_band TEXT NOT NULL CHECK (time_band IN ('DAWN','MORNING','AFTERNOON','EVENING','ANY')),
  metrics JSONB NOT NULL,
  aggregation_version TEXT NOT NULL,
  aggregated_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (local_date, region_code, sport, time_band)
);
-- ── v5 실제 인증 연결(Firebase uid ↔ 오운디 사용자/사업자) ─────────
CREATE TABLE auth_identities (
  provider TEXT NOT NULL CHECK (provider IN ('FIREBASE')),
  subject TEXT NOT NULL,
  principal_type TEXT NOT NULL CHECK (principal_type IN ('USER','OPERATOR')),
  principal_id TEXT NOT NULL,
  email_verified BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  last_login_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (provider, subject, principal_type)
);
CREATE UNIQUE INDEX auth_identities_principal_uq ON auth_identities(principal_type, principal_id);
-- ── v6 D14 1인 과금: 가격 버전별 단위(행 없음 = SLOT 1회 대관가) ─────────
CREATE TABLE slot_price_units (
  price_id TEXT PRIMARY KEY REFERENCES slot_prices(price_id),
  pricing_unit TEXT NOT NULL CHECK (pricing_unit IN ('PER_PERSON')),
  created_at TIMESTAMPTZ NOT NULL,
  created_by TEXT NOT NULL
);
-- ── v6 D4 확정 예약 일정 변경 이력(예약 ID 유지, 이전·새 슬롯 스냅샷) ─────────
CREATE TABLE booking_reschedules (
  reschedule_id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(booking_id),
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  requested_by TEXT NOT NULL CHECK (requested_by IN ('USER','OPERATOR')),
  requester_id TEXT NOT NULL,
  from_slot_id TEXT NOT NULL REFERENCES slots(slot_id),
  from_space_id TEXT NOT NULL REFERENCES spaces(space_id),
  from_price_id TEXT NOT NULL REFERENCES slot_prices(price_id),
  from_starts_at TIMESTAMPTZ NOT NULL,
  from_ends_at TIMESTAMPTZ NOT NULL,
  to_slot_id TEXT NOT NULL REFERENCES slots(slot_id),
  to_space_id TEXT NOT NULL REFERENCES spaces(space_id),
  to_price_id TEXT NOT NULL REFERENCES slot_prices(price_id),
  to_starts_at TIMESTAMPTZ NOT NULL,
  to_ends_at TIMESTAMPTZ NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  CHECK (from_slot_id <> to_slot_id)
);
CREATE INDEX booking_reschedules_booking_idx ON booking_reschedules(booking_id, created_at);
-- ── v6 D5 시설 문의(이용자 ↔ 시설) ─────────
CREATE TABLE facility_inquiries (
  inquiry_id TEXT PRIMARY KEY,
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  user_id TEXT NOT NULL REFERENCES users(user_id),
  booking_id TEXT REFERENCES bookings(booking_id),
  subject TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OPEN','ANSWERED','CLOSED')),
  last_message_at TIMESTAMPTZ NOT NULL,
  closed_at TIMESTAMPTZ,
  closed_by TEXT,
  idempotency_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX facility_inquiries_facility_idx ON facility_inquiries(facility_id, status, last_message_at);
CREATE INDEX facility_inquiries_user_idx ON facility_inquiries(user_id, last_message_at);
CREATE TABLE inquiry_messages (
  message_id TEXT PRIMARY KEY,
  inquiry_id TEXT NOT NULL REFERENCES facility_inquiries(inquiry_id),
  author_type TEXT NOT NULL CHECK (author_type IN ('USER','OPERATOR')),
  author_id TEXT NOT NULL,
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX inquiry_messages_inquiry_idx ON inquiry_messages(inquiry_id, created_at);
-- ── v9 앱 알림(받은 알림함) ─────────
CREATE TABLE notifications (
  notification_id TEXT PRIMARY KEY,
  recipient_type TEXT NOT NULL CHECK (recipient_type IN ('USER','OPERATOR')),
  recipient_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  facility_id TEXT REFERENCES facilities(facility_id),
  booking_id TEXT REFERENCES bookings(booking_id),
  inquiry_id TEXT REFERENCES facility_inquiries(inquiry_id),
  created_at TIMESTAMPTZ NOT NULL,
  read_at TIMESTAMPTZ
);
CREATE INDEX notifications_recipient_idx ON notifications(recipient_type, recipient_id, created_at);
-- ── v10 홈 장소 검색(search_kind='PLACE' 실행의 후보·후보 공급 요약). 카카오 장소 정보는 저장하지 않는다 ─────────
-- 기존 DB는 migrations/010_place_search.sql로 같은 모양이 된다
CREATE TABLE search_place_candidates (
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
CREATE INDEX search_place_candidates_facility_idx ON search_place_candidates(facility_id);
CREATE TABLE place_supply_snapshots (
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
ALTER TABLE analytics_events ADD CONSTRAINT analytics_events_place_candidate_id_fkey FOREIGN KEY (place_candidate_id) REFERENCES search_place_candidates(place_candidate_id);

-- 슬롯 점유 규칙(v7, D14 정원 공유). 예약 행을 넣거나 슬롯·상태·인원·가격 버전을 바꿀 때 슬롯 행을 잠가 같은 슬롯의 예약을 한 줄로 세운다.
-- 1회 대관가 예약: 다른 유효 예약이 있으면 거절(제약 이름 bookings_slot_occupying_uq — v6 부분 유일 인덱스와 같은 이름·오류 코드)
-- 1인 가격 예약: 1회 대관가 예약이 있으면 거절, 유효 인원 합 + 이번 인원 > 슬롯 정원이면 거절(bookings_slot_capacity_check)
-- 정원 공유 여부는 예약이 고정한 가격 버전(price_id)의 단위로 정한다(기존 예약·가격 스냅샷 보존: 기존 예약은 전부 1회 대관가 = 단독).
CREATE OR REPLACE FUNCTION bookings_slot_occupancy_check() RETURNS trigger AS $$
DECLARE cap INT; shared BOOLEAN; others INT; others_exclusive INT; used BIGINT;
BEGIN
  IF NEW.status NOT IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED') THEN RETURN NEW; END IF;
  SELECT capacity INTO cap FROM slots WHERE slot_id = NEW.slot_id FOR UPDATE;
  shared := EXISTS (SELECT 1 FROM slot_price_units u WHERE u.price_id = NEW.price_id AND u.pricing_unit = 'PER_PERSON');
  SELECT COUNT(*),
         COUNT(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM slot_price_units u WHERE u.price_id = b.price_id AND u.pricing_unit = 'PER_PERSON')),
         COALESCE(SUM(b.party_size), 0)
    INTO others, others_exclusive, used
    FROM bookings b
   WHERE b.slot_id = NEW.slot_id AND b.booking_id <> NEW.booking_id AND b.status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED');
  IF (NOT shared AND others > 0) OR (shared AND others_exclusive > 0) THEN
    RAISE EXCEPTION 'SLOT_OCCUPIED' USING ERRCODE = 'unique_violation', CONSTRAINT = 'bookings_slot_occupying_uq';
  END IF;
  IF shared AND used + NEW.party_size > cap THEN
    RAISE EXCEPTION 'SLOT_CAPACITY_EXCEEDED' USING ERRCODE = 'check_violation', CONSTRAINT = 'bookings_slot_capacity_check';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
COMMENT ON FUNCTION bookings_slot_occupancy_check() IS 'ownd-occupancy:v7-shared';
CREATE TRIGGER bookings_slot_occupancy_trg BEFORE INSERT OR UPDATE OF slot_id, status, party_size, price_id ON bookings
  FOR EACH ROW EXECUTE FUNCTION bookings_slot_occupancy_check();
