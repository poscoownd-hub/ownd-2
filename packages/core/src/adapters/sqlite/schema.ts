// SQLite 스키마 (로컬 개발). PostgreSQL 스키마(adapters/postgres/schema.sql)와 같은 의미를 유지한다.
// 규칙: snake_case, 시각은 UTC ISO 문자열, 금액은 정수 + 통화 컬럼, JSON은 TEXT(JSON).
// 이력 보존을 위해 외래키는 삭제 대신 상태 변경을 전제로 한다.

export const SQLITE_SCHEMA_VERSION = 13 // v13: 운동일지
// v2: 소셜 테이블, v3: 외부 스포츠 자원 테이블, v4: 판단 호출 계측·지역×종목×시간 집계, v5: 인증 주체 연결, v6: 1인 과금·일정 변경·시설 문의(모두 추가형, 기존 테이블 변경 없음)

export const SQLITE_SCHEMA = /* sql */ `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS sync_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL
);
INSERT OR IGNORE INTO sync_state (id, version) VALUES (1, 0);

CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- ── 사용자·세션·사업자 ────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  user_id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('ACTIVE','SUSPENDED','DELETED')),
  display_name TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, created_by TEXT NOT NULL, schema_version INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(user_id),
  started_at TEXT NOT NULL, last_active_at TEXT NOT NULL, ended_at TEXT,
  app_version TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS operator_accounts (
  operator_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ACTIVE','SUSPENDED')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, created_by TEXT NOT NULL, schema_version INTEGER NOT NULL
);

-- ── 시설·공간·슬롯·가격 ───────────────────────────────
CREATE TABLE IF NOT EXISTS facilities (
  facility_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  ownership TEXT NOT NULL CHECK (ownership IN ('PUBLIC','PRIVATE')),
  status TEXT NOT NULL CHECK (status IN ('DRAFT','ACTIVE','SUSPENDED','CLOSED')),
  timezone TEXT NOT NULL,
  address TEXT NOT NULL,
  region_code TEXT NOT NULL,
  region_label TEXT NOT NULL,
  location_lat REAL, location_lng REAL,
  sports TEXT NOT NULL,           -- JSON 배열
  description TEXT NOT NULL,
  parking_info TEXT NOT NULL,
  amenities TEXT NOT NULL,        -- JSON 배열
  image_keys TEXT NOT NULL,       -- JSON 배열
  external_booking_url TEXT,
  cancellation_policy_id TEXT NOT NULL,
  operating_hours TEXT NOT NULL,  -- JSON
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, created_by TEXT NOT NULL, schema_version INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS facility_memberships (
  operator_id TEXT NOT NULL REFERENCES operator_accounts(operator_id),
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  role TEXT NOT NULL CHECK (role IN ('OWNER','MANAGER','STAFF')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (operator_id, facility_id)
);
CREATE TABLE IF NOT EXISTS cancellation_policies (
  policy_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  rules TEXT NOT NULL,            -- JSON [{hoursBeforeStart, refundRate}]
  description TEXT NOT NULL,
  created_at TEXT NOT NULL, created_by TEXT NOT NULL,
  PRIMARY KEY (policy_id, version)
);
CREATE TABLE IF NOT EXISTS spaces (
  space_id TEXT PRIMARY KEY,
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  name TEXT NOT NULL,
  sport TEXT NOT NULL,
  capacity INTEGER NOT NULL CHECK (capacity > 0),
  indoor INTEGER NOT NULL CHECK (indoor IN (0,1)),
  attributes TEXT NOT NULL,       -- JSON
  status TEXT NOT NULL CHECK (status IN ('ACTIVE','INACTIVE')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, created_by TEXT NOT NULL, schema_version INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS spaces_facility_idx ON spaces(facility_id);
CREATE TABLE IF NOT EXISTS slots (
  slot_id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES spaces(space_id),
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OPEN','BLOCKED','CLOSED')),
  capacity INTEGER NOT NULL CHECK (capacity > 0),
  block_reason TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, created_by TEXT NOT NULL, schema_version INTEGER NOT NULL,
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS slots_facility_time_idx ON slots(facility_id, starts_at);
CREATE INDEX IF NOT EXISTS slots_space_time_idx ON slots(space_id, starts_at);
-- 같은 공간의 같은 시작 시각 판매 슬롯 중복 금지 (겹침 전체 검사는 서비스가 생성 시 수행)
CREATE UNIQUE INDEX IF NOT EXISTS slots_space_start_uq ON slots(space_id, starts_at) WHERE status <> 'CLOSED';
CREATE TABLE IF NOT EXISTS slot_prices (
  price_id TEXT PRIMARY KEY,
  slot_id TEXT NOT NULL REFERENCES slots(slot_id),
  price INTEGER NOT NULL CHECK (price >= 0),
  price_currency TEXT NOT NULL,
  effective_from TEXT NOT NULL,
  effective_to TEXT,
  created_at TEXT NOT NULL, created_by TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS slot_prices_slot_idx ON slot_prices(slot_id, effective_from);
-- 슬롯당 현재 유효 가격은 1개
CREATE UNIQUE INDEX IF NOT EXISTS slot_prices_current_uq ON slot_prices(slot_id) WHERE effective_to IS NULL;

-- ── 대화형 검색 ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS search_conversations (
  conversation_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(user_id),
  status TEXT NOT NULL CHECK (status IN ('OPEN','CLOSED')),
  created_at TEXT NOT NULL, ended_at TEXT
);
CREATE TABLE IF NOT EXISTS query_turns (
  turn_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES search_conversations(conversation_id),
  seq INTEGER NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  raw_text_ref TEXT,
  raw_expires_at TEXT,
  masked_text TEXT NOT NULL,
  interpretation TEXT NOT NULL CHECK (interpretation IN ('INTERPRETED','PARTIAL','NEEDS_CONFIRMATION','UNSUPPORTED')),
  parser_version TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (conversation_id, seq)
);
CREATE TABLE IF NOT EXISTS search_conditions (
  condition_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES search_conversations(conversation_id),
  dimension TEXT NOT NULL CHECK (dimension IN ('ACTIVITY','SCHEDULE','CAPACITY','LOCATION_ACCESS','PRICE','FACILITY','EXPERIENCE_QUALITY')),
  facet TEXT NOT NULL,
  current_status TEXT NOT NULL CHECK (current_status IN ('PENDING','ACTIVE','ENDED')),
  current_version_id TEXT NOT NULL,
  created_turn_id TEXT NOT NULL REFERENCES query_turns(turn_id),
  ended_turn_id TEXT REFERENCES query_turns(turn_id)
);
CREATE INDEX IF NOT EXISTS search_conditions_conv_idx ON search_conditions(conversation_id);
CREATE TABLE IF NOT EXISTS condition_versions (
  condition_version_id TEXT PRIMARY KEY,
  condition_id TEXT NOT NULL REFERENCES search_conditions(condition_id),
  version INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('STRUCTURED','SEMANTIC')),
  mode TEXT NOT NULL CHECK (mode IN ('FILTER','RANK')),
  payload TEXT NOT NULL,          -- JSON
  priority TEXT CHECK (priority IN ('LOW','MEDIUM','HIGH')),
  status TEXT NOT NULL CHECK (status IN ('PENDING','ACTIVE','ENDED')),
  source_turn_id TEXT NOT NULL REFERENCES query_turns(turn_id),
  confidence REAL NOT NULL,
  pending_reason TEXT,
  taxonomy_version TEXT NOT NULL,
  judge_version TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (condition_id, version),
  CHECK (mode = 'RANK' OR priority IS NULL)
);
CREATE TABLE IF NOT EXISTS condition_transitions (
  transition_id TEXT PRIMARY KEY,
  turn_id TEXT NOT NULL REFERENCES query_turns(turn_id),
  condition_id TEXT NOT NULL REFERENCES search_conditions(condition_id),
  action TEXT NOT NULL CHECK (action IN ('ADD','UPDATE','REMOVE','NO_CHANGE')),
  from_version_id TEXT REFERENCES condition_versions(condition_version_id),
  to_version_id TEXT REFERENCES condition_versions(condition_version_id),
  rationale TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS condition_transitions_turn_idx ON condition_transitions(turn_id);
CREATE TABLE IF NOT EXISTS search_executions (
  execution_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES search_conversations(conversation_id),
  trigger_turn_id TEXT NOT NULL REFERENCES query_turns(turn_id),
  user_id TEXT NOT NULL REFERENCES users(user_id),
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  executed_at TEXT NOT NULL,
  search_location_lat REAL, search_location_lng REAL,
  search_region_code TEXT,
  result_count INTEGER NOT NULL,
  algorithm_version TEXT NOT NULL,
  sort_policy_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('EXECUTED','BLOCKED_CONFLICT')),
  search_kind TEXT NOT NULL DEFAULT 'SLOT' CHECK (search_kind IN ('SLOT','PLACE'))
);
CREATE TABLE IF NOT EXISTS execution_conditions (
  execution_id TEXT NOT NULL REFERENCES search_executions(execution_id),
  condition_version_id TEXT NOT NULL REFERENCES condition_versions(condition_version_id),
  normalized_weight REAL,         -- FILTER는 NULL
  facet TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('FILTER','RANK')),
  label TEXT NOT NULL,
  PRIMARY KEY (execution_id, condition_version_id),
  CHECK (mode = 'RANK' OR normalized_weight IS NULL)
);
CREATE TABLE IF NOT EXISTS supply_snapshots (
  execution_id TEXT PRIMARY KEY REFERENCES search_executions(execution_id),
  search_area TEXT NOT NULL, search_window TEXT NOT NULL,
  facilities_before_filter INTEGER NOT NULL,
  facilities_after_filter INTEGER NOT NULL,
  available_slots_after_filter INTEGER NOT NULL,
  price_min INTEGER, price_min_currency TEXT,
  price_max INTEGER, price_max_currency TEXT,
  price_median INTEGER, price_median_currency TEXT,
  applied_filters TEXT NOT NULL,
  relaxable_condition_ids TEXT NOT NULL,
  snapshot_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS search_candidates (
  candidate_id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL REFERENCES search_executions(execution_id),
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  space_id TEXT NOT NULL REFERENCES spaces(space_id),
  slot_id TEXT NOT NULL REFERENCES slots(slot_id),
  display_price INTEGER NOT NULL, display_price_currency TEXT NOT NULL,
  distance_km REAL,
  fits TEXT NOT NULL,             -- JSON
  applied_weights TEXT NOT NULL,  -- JSON
  final_score REAL NOT NULL,
  rank INTEGER NOT NULL,
  exposable INTEGER NOT NULL CHECK (exposable IN (0,1)),
  available_slot_count INTEGER NOT NULL,
  rep_slot_starts_at TEXT NOT NULL, rep_slot_ends_at TEXT NOT NULL, rep_space_name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (execution_id, facility_id),
  UNIQUE (execution_id, rank)
);
-- ── v10 홈 장소 검색(search_kind='PLACE' 실행의 후보·후보 공급 요약). 카카오 장소 정보는 저장하지 않는다 ─────────
CREATE TABLE IF NOT EXISTS search_place_candidates (
  place_candidate_id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL REFERENCES search_executions(execution_id),
  rank INTEGER NOT NULL CHECK (rank > 0),
  source TEXT NOT NULL CHECK (source IN ('OWND','PUBLIC','KAKAO')),
  facility_id TEXT REFERENCES facilities(facility_id),
  listing_id TEXT REFERENCES external_listings(listing_id),
  display_name TEXT,
  distance_km REAL,
  display_price INTEGER, display_price_currency TEXT,
  score REAL NOT NULL CHECK (score >= 0 AND score <= 1),
  evidence_version TEXT NOT NULL,
  judge_version TEXT NOT NULL,
  exposable INTEGER NOT NULL CHECK (exposable IN (0,1)),
  created_at TEXT NOT NULL,
  UNIQUE (execution_id, rank),
  UNIQUE (execution_id, facility_id),
  CHECK ((source = 'OWND') = (facility_id IS NOT NULL)),
  CHECK (source = 'PUBLIC' OR listing_id IS NULL),
  CHECK (source <> 'KAKAO' OR display_name IS NULL)
);
CREATE INDEX IF NOT EXISTS search_place_candidates_facility_idx ON search_place_candidates(facility_id);
CREATE TABLE IF NOT EXISTS place_supply_snapshots (
  execution_id TEXT PRIMARY KEY REFERENCES search_executions(execution_id),
  search_center_lat REAL, search_center_lng REAL,
  radius_km REAL,
  retrieval TEXT NOT NULL,
  received_count INTEGER NOT NULL,
  evaluated_count INTEGER NOT NULL,
  received_by_source TEXT NOT NULL,
  evaluated_by_source TEXT NOT NULL,
  price_min INTEGER, price_min_currency TEXT,
  price_max INTEGER, price_max_currency TEXT,
  price_median INTEGER, price_median_currency TEXT,
  snapshot_at TEXT NOT NULL
);

-- ── 행동 이벤트 ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS analytics_events (
  event_id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(user_id),
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  execution_id TEXT REFERENCES search_executions(execution_id),
  candidate_id TEXT REFERENCES search_candidates(candidate_id),
  facility_id TEXT REFERENCES facilities(facility_id),
  space_id TEXT REFERENCES spaces(space_id),
  slot_id TEXT REFERENCES slots(slot_id),
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  app_version TEXT NOT NULL,
  props TEXT NOT NULL,
  place_candidate_id TEXT REFERENCES search_place_candidates(place_candidate_id)
);
CREATE INDEX IF NOT EXISTS analytics_events_facility_idx ON analytics_events(facility_id, type, occurred_at);
CREATE INDEX IF NOT EXISTS analytics_events_execution_idx ON analytics_events(execution_id);
CREATE TABLE IF NOT EXISTS analytics_events_rejected (
  reject_id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  user_id TEXT,
  reason TEXT NOT NULL,
  payload TEXT NOT NULL,
  received_at TEXT NOT NULL
);

-- ── 예약·결제·취소·환불 ───────────────────────────────
CREATE TABLE IF NOT EXISTS bookings (
  booking_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(user_id),
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  space_id TEXT NOT NULL REFERENCES spaces(space_id),
  slot_id TEXT NOT NULL REFERENCES slots(slot_id),
  source_execution_id TEXT REFERENCES search_executions(execution_id),
  source_candidate_id TEXT REFERENCES search_candidates(candidate_id),
  channel TEXT NOT NULL CHECK (channel IN ('SEARCH','MAP','DIRECT','SAVED')),
  party_size INTEGER NOT NULL CHECK (party_size > 0),
  price_id TEXT NOT NULL REFERENCES slot_prices(price_id),
  facility_amount INTEGER NOT NULL CHECK (facility_amount >= 0), facility_amount_currency TEXT NOT NULL,
  platform_fee INTEGER NOT NULL CHECK (platform_fee >= 0), platform_fee_currency TEXT NOT NULL,
  total_amount INTEGER NOT NULL CHECK (total_amount >= 0), total_amount_currency TEXT NOT NULL,
  slot_starts_at TEXT NOT NULL,
  slot_ends_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('REQUESTED','REJECTED','PENDING_PAYMENT','CONFIRMED','COMPLETED','PAYMENT_FAILED','EXPIRED','CANCELLED')),
  hold_expires_at TEXT,
  cancellation_policy_id TEXT NOT NULL,
  cancellation_policy_version INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL,
  failure_reason TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, created_by TEXT NOT NULL, schema_version INTEGER NOT NULL,
  CHECK (total_amount = facility_amount + platform_fee),
  UNIQUE (user_id, idempotency_key)
);
-- 슬롯 점유 제약은 아래 SQLITE_BOOKING_OCCUPANCY(v7, 새 DB) 또는 v6 부분 유일 인덱스(기존 DB)가 맡는다
CREATE INDEX IF NOT EXISTS bookings_facility_idx ON bookings(facility_id, slot_starts_at);
CREATE INDEX IF NOT EXISTS bookings_user_idx ON bookings(user_id, created_at);

CREATE TABLE IF NOT EXISTS payments (
  payment_id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(booking_id),
  provider TEXT NOT NULL,
  provider_mode TEXT NOT NULL CHECK (provider_mode IN ('TEST','LIVE')),
  pg_reference TEXT UNIQUE,
  requested_amount INTEGER NOT NULL CHECK (requested_amount >= 0), requested_amount_currency TEXT NOT NULL,
  approved_amount INTEGER, approved_amount_currency TEXT,
  refunded_amount INTEGER NOT NULL DEFAULT 0, refunded_amount_currency TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('REQUESTED','APPROVED','FAILED','CANCELLED','PARTIALLY_REFUNDED','REFUNDED')),
  approved_at TEXT,
  failure_reason TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, created_by TEXT NOT NULL, schema_version INTEGER NOT NULL,
  CHECK (refunded_amount >= 0 AND refunded_amount <= COALESCE(approved_amount, 0))
);
CREATE INDEX IF NOT EXISTS payments_booking_idx ON payments(booking_id);

CREATE TABLE IF NOT EXISTS cancellations (
  cancellation_id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(booking_id),
  requested_by TEXT NOT NULL CHECK (requested_by IN ('USER','OPERATOR','SYSTEM')),
  requester_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  policy_id TEXT NOT NULL,
  policy_version INTEGER NOT NULL,
  refund_rate REAL NOT NULL CHECK (refund_rate >= 0 AND refund_rate <= 1),
  expected_refund INTEGER NOT NULL CHECK (expected_refund >= 0), expected_refund_currency TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ACCEPTED','REJECTED','MANUAL_REVIEW')),
  requested_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS cancellations_booking_idx ON cancellations(booking_id);

CREATE TABLE IF NOT EXISTS refunds (
  refund_id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL REFERENCES payments(payment_id),
  booking_id TEXT NOT NULL REFERENCES bookings(booking_id),
  cancellation_id TEXT REFERENCES cancellations(cancellation_id),
  amount INTEGER NOT NULL CHECK (amount > 0), amount_currency TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('REQUESTED','SUCCEEDED','FAILED')),
  pg_reference TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  requested_at TEXT NOT NULL,
  completed_at TEXT,
  failure_reason TEXT
);
CREATE INDEX IF NOT EXISTS refunds_payment_idx ON refunds(payment_id);
-- 누적 환불(요청+성공) ≤ 승인액 : DB 수준 차단
CREATE TRIGGER IF NOT EXISTS refunds_total_check_insert BEFORE INSERT ON refunds
WHEN NEW.status IN ('REQUESTED','SUCCEEDED') AND
  (SELECT COALESCE(SUM(amount), 0) FROM refunds WHERE payment_id = NEW.payment_id AND status IN ('REQUESTED','SUCCEEDED')) + NEW.amount
  > (SELECT COALESCE(approved_amount, 0) FROM payments WHERE payment_id = NEW.payment_id)
BEGIN
  SELECT RAISE(ABORT, 'REFUND_EXCEEDS_PAYMENT');
END;
CREATE TRIGGER IF NOT EXISTS refunds_total_check_update BEFORE UPDATE OF amount, status ON refunds
WHEN NEW.status IN ('REQUESTED','SUCCEEDED') AND
  (SELECT COALESCE(SUM(amount), 0) FROM refunds WHERE payment_id = NEW.payment_id AND status IN ('REQUESTED','SUCCEEDED') AND refund_id <> NEW.refund_id) + NEW.amount
  > (SELECT COALESCE(approved_amount, 0) FROM payments WHERE payment_id = NEW.payment_id)
BEGIN
  SELECT RAISE(ABORT, 'REFUND_EXCEEDS_PAYMENT');
END;

-- ── 이용·리뷰 ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS usages (
  usage_id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL UNIQUE REFERENCES bookings(booking_id),
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  status TEXT NOT NULL CHECK (status IN ('CHECKED_IN','COMPLETED','NO_SHOW','UNCONFIRMED')),
  evidence TEXT NOT NULL CHECK (evidence IN ('OPERATOR_CHECK','QR_CHECKIN','SYSTEM_TIMEOUT')),
  confirmed_by TEXT NOT NULL,
  checked_in_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reviews (
  review_id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL UNIQUE REFERENCES bookings(booking_id),
  usage_id TEXT NOT NULL REFERENCES usages(usage_id),
  user_id TEXT NOT NULL REFERENCES users(user_id),
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  space_id TEXT NOT NULL REFERENCES spaces(space_id),
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  tags TEXT NOT NULL,
  body_ref TEXT NOT NULL,
  body TEXT NOT NULL,
  photo_refs TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PUBLISHED','IN_REVIEW','REJECTED')),
  reply TEXT,                     -- JSON (D7: 사장님 답변)
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, created_by TEXT NOT NULL, schema_version INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS reviews_facility_idx ON reviews(facility_id, created_at);
CREATE TABLE IF NOT EXISTS review_decisions (
  review_decision_id TEXT PRIMARY KEY,
  review_id TEXT NOT NULL REFERENCES reviews(review_id),
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  aspect TEXT NOT NULL,
  stance TEXT NOT NULL CHECK (stance IN ('NOT_RELATED','POSITIVE','NEGATIVE','MIXED','UNDETERMINED')),
  intensity REAL,
  confidence REAL NOT NULL,
  judge_model TEXT NOT NULL,
  question_schema_version TEXT NOT NULL,
  is_development_judge INTEGER NOT NULL CHECK (is_development_judge IN (0,1)),
  decided_at TEXT NOT NULL,
  review_state TEXT NOT NULL CHECK (review_state IN ('ACCEPTED','NEEDS_REVIEW')),
  UNIQUE (review_id, aspect, judge_model, question_schema_version)
);

-- ── 변경 이력·지표·멱등 ───────────────────────────────
CREATE TABLE IF NOT EXISTS facility_change_log (
  change_id TEXT PRIMARY KEY,
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  target_type TEXT NOT NULL CHECK (target_type IN ('FACILITY','SPACE','SLOT','SLOT_PRICE','OPERATING_HOURS','POLICY')),
  target_id TEXT NOT NULL,
  change_type TEXT NOT NULL CHECK (change_type IN ('CREATE','UPDATE','STATUS_CHANGE','PRICE_CHANGE','BLOCK','UNBLOCK','DELETE_SOFT')),
  before TEXT, after TEXT,        -- JSON
  reason TEXT,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('USER','OPERATOR','SYSTEM','PG_WEBHOOK')),
  actor_id TEXT NOT NULL,
  changed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS facility_change_log_idx ON facility_change_log(facility_id, changed_at);
CREATE TABLE IF NOT EXISTS facility_metrics_daily (
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  local_date TEXT NOT NULL,
  dimension_key TEXT NOT NULL,
  metrics TEXT NOT NULL,          -- JSON {key: MetricValue}
  aggregation_version TEXT NOT NULL,
  aggregated_at TEXT NOT NULL,
  PRIMARY KEY (facility_id, local_date, dimension_key)
);
CREATE TABLE IF NOT EXISTS idempotency_records (
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (scope, key)
);
-- 개발용 테스트 PG 상태 (실제 PG 아님)
CREATE TABLE IF NOT EXISTS dev_pg_transactions (
  pg_reference TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL,
  booking_id TEXT NOT NULL,
  amount INTEGER NOT NULL, amount_currency TEXT NOT NULL,
  method TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('READY','APPROVED','FAILED','CANCELLED')),
  refunded_amount INTEGER NOT NULL DEFAULT 0,
  approved_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

-- ── v2 소셜 (contract/social.ts, CONTRACT.md D20·D21) ─────────
-- 피드의 글 = reviews(status=PUBLISHED). 아래는 프로필·관계·반응만 저장한다.
-- 토글형(팔로우·좋아요·저장)은 해제 시 행 삭제(D20), 댓글은 soft delete(deleted_at).
CREATE TABLE IF NOT EXISTS user_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(user_id),
  bio TEXT NOT NULL CHECK (length(bio) <= 80),
  region_code TEXT,
  favorite_sports TEXT NOT NULL,  -- JSON 배열(taxonomy SPORTS 코드)
  avatar_ref TEXT,                -- ObjectStorage 키
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS follows (
  follower_id TEXT NOT NULL REFERENCES users(user_id),
  followee_id TEXT NOT NULL REFERENCES users(user_id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (follower_id, followee_id),
  CHECK (follower_id <> followee_id)
);
CREATE INDEX IF NOT EXISTS follows_followee_idx ON follows(followee_id);
CREATE TABLE IF NOT EXISTS review_likes (
  review_id TEXT NOT NULL REFERENCES reviews(review_id),
  user_id TEXT NOT NULL REFERENCES users(user_id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (review_id, user_id)
);
CREATE TABLE IF NOT EXISTS review_comments (
  comment_id TEXT PRIMARY KEY,
  review_id TEXT NOT NULL REFERENCES reviews(review_id),
  user_id TEXT NOT NULL REFERENCES users(user_id),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 300),
  created_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS review_comments_review_idx ON review_comments(review_id, created_at);
CREATE TABLE IF NOT EXISTS saved_facilities (
  user_id TEXT NOT NULL REFERENCES users(user_id),
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, facility_id)
);
-- ── v11 community posts + direct text chat ─────────────────
CREATE TABLE IF NOT EXISTS community_posts (
  post_id TEXT PRIMARY KEY,
  author_id TEXT NOT NULL REFERENCES users(user_id),
  category TEXT NOT NULL CHECK (category IN ('FREE','WORKOUT_PARTNER','QUESTION','INFORMATION')),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS community_posts_created_idx ON community_posts(created_at);
CREATE TABLE IF NOT EXISTS community_post_reactions (
  post_id TEXT NOT NULL REFERENCES community_posts(post_id),
  user_id TEXT NOT NULL REFERENCES users(user_id),
  emoji TEXT NOT NULL CHECK (emoji IN ('❤️','👍','🔥','💪','😂','😮')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, user_id, emoji)
);
CREATE TABLE IF NOT EXISTS community_post_photos (
  post_id TEXT NOT NULL REFERENCES community_posts(post_id),
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 9),
  photo_ref TEXT NOT NULL,
  PRIMARY KEY (post_id, position)
);
CREATE TABLE IF NOT EXISTS community_post_comments (
  comment_id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES community_posts(post_id),
  user_id TEXT NOT NULL REFERENCES users(user_id),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 300),
  created_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS community_post_comments_post_idx ON community_post_comments(post_id, created_at);
CREATE TABLE IF NOT EXISTS chat_rooms (
  chat_id TEXT PRIMARY KEY,
  participant_a TEXT NOT NULL REFERENCES users(user_id),
  participant_b TEXT NOT NULL REFERENCES users(user_id),
  last_message TEXT NOT NULL DEFAULT '',
  last_message_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (participant_a, participant_b),
  CHECK (participant_a < participant_b)
);
CREATE TABLE IF NOT EXISTS chat_messages (
  message_id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chat_rooms(chat_id),
  sender_id TEXT NOT NULL REFERENCES users(user_id),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_messages_room_idx ON chat_messages(chat_id, created_at);
CREATE TABLE IF NOT EXISTS chat_reads (
  chat_id TEXT NOT NULL REFERENCES chat_rooms(chat_id),
  user_id TEXT NOT NULL REFERENCES users(user_id),
  last_read_at TEXT NOT NULL,
  PRIMARY KEY (chat_id, user_id)
);
CREATE TABLE IF NOT EXISTS school_reservations (
  reservation_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(user_id),
  school_id TEXT NOT NULL,
  school_name TEXT NOT NULL,
  school_address TEXT NOT NULL,
  facility_names TEXT NOT NULL,
  date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  purpose TEXT NOT NULL,
  user_name TEXT NOT NULL,
  user_phone TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (end_time > start_time)
);
CREATE INDEX IF NOT EXISTS school_reservations_user_created_idx ON school_reservations(user_id, created_at);
CREATE TABLE IF NOT EXISTS workout_logs (
  log_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(user_id),
  date TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  weight_training TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(weight_training) AND json_type(weight_training) = 'array'),
  cardio TEXT NOT NULL DEFAULT '{"type":"","durationMinutes":null}' CHECK (json_valid(cardio) AND json_type(cardio) = 'object'),
  target_area TEXT NOT NULL DEFAULT '' CHECK (length(target_area) <= 120),
  review TEXT NOT NULL DEFAULT '' CHECK (length(review) <= 500),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS workout_logs_user_date_idx ON workout_logs(user_id, date DESC, created_at DESC);
-- ── v3 외부 스포츠 자원(contract/publicSports.ts) ─────────

-- 외부 목록은 facilities/spaces/slots를 만들지 않는다(오운디 예약 재고 아님). 자체 시설은 linked_facility_id로만 연결하고 덮어쓰지 않는다.
CREATE TABLE IF NOT EXISTS external_listings (
  listing_id TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('ESHARE','YEONSU_SPORTS_BUSINESS_CSV','YEONSU_SPORTS_BUSINESS_API','AGENCY_REGISTRY')),
  external_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('FACILITY','PROGRAM','PARKING')),
  name TEXT NOT NULL,
  source_category TEXT,
  sport_codes TEXT NOT NULL,           -- JSON 배열
  sport_basis TEXT NOT NULL,
  address TEXT,
  region_code TEXT,
  location_lat REAL, location_lng REAL,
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
  eligibility TEXT NOT NULL,           -- JSON
  data_nature TEXT NOT NULL CHECK (data_nature IN ('REGISTRATION_STATUS','RESOURCE_LISTING','SOURCE_AVAILABILITY_FLAG')),
  source_availability_flag TEXT,
  source_updated_at TEXT,
  fetched_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ACTIVE','MISSING_FROM_SOURCE','DELETED_AT_SOURCE')),
  content_hash TEXT NOT NULL,
  merge_state TEXT NOT NULL CHECK (merge_state IN ('UNREVIEWED','CANDIDATE','LINKED','DISTINCT')),
  merge_candidate_facility_ids TEXT NOT NULL,  -- JSON 배열
  linked_facility_id TEXT REFERENCES facilities(facility_id),
  extra TEXT NOT NULL,                 -- JSON
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS external_listings_source_uq ON external_listings(source, external_id);
CREATE INDEX IF NOT EXISTS external_listings_region_idx ON external_listings(region_code, kind, status);
CREATE TABLE IF NOT EXISTS external_sync_runs (
  run_id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  scope TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('SUCCEEDED','PARTIAL','FAILED','NOT_CONFIGURED')),
  fetched INTEGER NOT NULL, inserted INTEGER NOT NULL, updated INTEGER NOT NULL, unchanged INTEGER NOT NULL,
  skipped INTEGER NOT NULL, marked_missing INTEGER NOT NULL, api_calls INTEGER NOT NULL,
  error TEXT,
  notes TEXT NOT NULL                  -- JSON 배열
);
CREATE INDEX IF NOT EXISTS external_sync_runs_source_idx ON external_sync_runs(source, started_at);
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
  is_reprocess INTEGER NOT NULL,
  called_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS judge_calls_purpose_idx ON judge_calls(purpose, called_at);
CREATE TABLE IF NOT EXISTS segment_metrics_daily (
  local_date TEXT NOT NULL,
  region_code TEXT NOT NULL,
  sport TEXT NOT NULL,
  time_band TEXT NOT NULL CHECK (time_band IN ('DAWN','MORNING','AFTERNOON','EVENING','ANY')),
  metrics TEXT NOT NULL,          -- JSON {key: MetricValue}
  aggregation_version TEXT NOT NULL,
  aggregated_at TEXT NOT NULL,
  PRIMARY KEY (local_date, region_code, sport, time_band)
);
-- ── v5 실제 인증 연결(Firebase uid ↔ 오운디 사용자/사업자) ─────────
CREATE TABLE IF NOT EXISTS auth_identities (
  provider TEXT NOT NULL CHECK (provider IN ('FIREBASE')),
  subject TEXT NOT NULL,
  principal_type TEXT NOT NULL CHECK (principal_type IN ('USER','OPERATOR')),
  principal_id TEXT NOT NULL,
  email_verified INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  last_login_at TEXT NOT NULL,
  PRIMARY KEY (provider, subject, principal_type)
);
CREATE UNIQUE INDEX IF NOT EXISTS auth_identities_principal_uq ON auth_identities(principal_type, principal_id);
-- ── v6 D14 1인 과금: 가격 버전별 단위(행 없음 = SLOT 1회 대관가) ─────────
CREATE TABLE IF NOT EXISTS slot_price_units (
  price_id TEXT PRIMARY KEY REFERENCES slot_prices(price_id),
  pricing_unit TEXT NOT NULL CHECK (pricing_unit IN ('PER_PERSON')),
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);
-- ── v6 D4 확정 예약 일정 변경 이력(예약 ID 유지, 이전·새 슬롯 스냅샷) ─────────
CREATE TABLE IF NOT EXISTS booking_reschedules (
  reschedule_id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(booking_id),
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  requested_by TEXT NOT NULL CHECK (requested_by IN ('USER','OPERATOR')),
  requester_id TEXT NOT NULL,
  from_slot_id TEXT NOT NULL REFERENCES slots(slot_id),
  from_space_id TEXT NOT NULL REFERENCES spaces(space_id),
  from_price_id TEXT NOT NULL REFERENCES slot_prices(price_id),
  from_starts_at TEXT NOT NULL,
  from_ends_at TEXT NOT NULL,
  to_slot_id TEXT NOT NULL REFERENCES slots(slot_id),
  to_space_id TEXT NOT NULL REFERENCES spaces(space_id),
  to_price_id TEXT NOT NULL REFERENCES slot_prices(price_id),
  to_starts_at TEXT NOT NULL,
  to_ends_at TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL,
  CHECK (from_slot_id <> to_slot_id)
);
CREATE INDEX IF NOT EXISTS booking_reschedules_booking_idx ON booking_reschedules(booking_id, created_at);
-- ── v6 D5 시설 문의(이용자 ↔ 시설) ─────────
CREATE TABLE IF NOT EXISTS facility_inquiries (
  inquiry_id TEXT PRIMARY KEY,
  facility_id TEXT NOT NULL REFERENCES facilities(facility_id),
  user_id TEXT NOT NULL REFERENCES users(user_id),
  booking_id TEXT REFERENCES bookings(booking_id),
  subject TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OPEN','ANSWERED','CLOSED')),
  last_message_at TEXT NOT NULL,
  closed_at TEXT,
  closed_by TEXT,
  idempotency_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS facility_inquiries_facility_idx ON facility_inquiries(facility_id, status, last_message_at);
CREATE INDEX IF NOT EXISTS facility_inquiries_user_idx ON facility_inquiries(user_id, last_message_at);
CREATE TABLE IF NOT EXISTS inquiry_messages (
  message_id TEXT PRIMARY KEY,
  inquiry_id TEXT NOT NULL REFERENCES facility_inquiries(inquiry_id),
  author_type TEXT NOT NULL CHECK (author_type IN ('USER','OPERATOR')),
  author_id TEXT NOT NULL,
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS inquiry_messages_inquiry_idx ON inquiry_messages(inquiry_id, created_at);
-- ── v9 앱 알림(받은 알림함) ─────────
CREATE TABLE IF NOT EXISTS notifications (
  notification_id TEXT PRIMARY KEY,
  recipient_type TEXT NOT NULL CHECK (recipient_type IN ('USER','OPERATOR')),
  recipient_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  facility_id TEXT REFERENCES facilities(facility_id),
  booking_id TEXT REFERENCES bookings(booking_id),
  inquiry_id TEXT REFERENCES facility_inquiries(inquiry_id),
  created_at TEXT NOT NULL,
  read_at TEXT
);
CREATE INDEX IF NOT EXISTS notifications_recipient_idx ON notifications(recipient_type, recipient_id, created_at);
`

/**
 * v7 슬롯 점유 규칙(D14 정원 공유). 새 DB(파일이 없거나 시드 --reset)에서만 자동 적용한다.
 * - 1회 대관가 예약: 그 슬롯에 다른 유효 예약이 있으면 거절(SLOT_OCCUPIED) — 기존 "슬롯당 1건"과 같다
 * - 1인 가격 예약: 1회 대관가 예약이 있으면 거절, 유효 인원 합 + 이번 인원 > 슬롯 정원이면 거절(SLOT_CAPACITY_EXCEEDED)
 * 정원 공유 여부는 예약이 고정한 가격 버전(price_id)의 단위로 정한다(가격 스냅샷 보존). SQLite는 쓰기를 직렬화하므로 추가 잠금이 없다.
 * 기존 DB에는 자동으로 바꾸지 않는다(v6 부분 유일 인덱스 유지) — 명시 실행: tools/local/applySqliteSharedCapacity.ts
 * 다시 실행해도 같은 결과(되돌리기 상태의 단독 트리거를 지우고 정원 공유 트리거로)
 */
export const SQLITE_BOOKING_OCCUPANCY = /* sql */ `
DROP TRIGGER IF EXISTS bookings_slot_exclusive_insert;
DROP TRIGGER IF EXISTS bookings_slot_exclusive_update;
CREATE INDEX IF NOT EXISTS bookings_slot_idx ON bookings(slot_id, status);
CREATE TRIGGER IF NOT EXISTS bookings_slot_occupancy_insert BEFORE INSERT ON bookings
WHEN NEW.status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED')
BEGIN
  SELECT RAISE(ABORT, 'SLOT_OCCUPIED') WHERE
    (NOT EXISTS (SELECT 1 FROM slot_price_units u WHERE u.price_id = NEW.price_id)
      AND EXISTS (SELECT 1 FROM bookings b WHERE b.slot_id = NEW.slot_id AND b.booking_id <> NEW.booking_id AND b.status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED')))
    OR (EXISTS (SELECT 1 FROM slot_price_units u WHERE u.price_id = NEW.price_id)
      AND EXISTS (SELECT 1 FROM bookings b WHERE b.slot_id = NEW.slot_id AND b.booking_id <> NEW.booking_id AND b.status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED')
                  AND NOT EXISTS (SELECT 1 FROM slot_price_units u2 WHERE u2.price_id = b.price_id)));
  SELECT RAISE(ABORT, 'SLOT_CAPACITY_EXCEEDED') WHERE
    EXISTS (SELECT 1 FROM slot_price_units u WHERE u.price_id = NEW.price_id)
    AND (SELECT COALESCE(SUM(b.party_size), 0) FROM bookings b WHERE b.slot_id = NEW.slot_id AND b.booking_id <> NEW.booking_id AND b.status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED')) + NEW.party_size
        > (SELECT capacity FROM slots WHERE slot_id = NEW.slot_id);
END;
CREATE TRIGGER IF NOT EXISTS bookings_slot_occupancy_update BEFORE UPDATE OF slot_id, status, party_size, price_id ON bookings
WHEN NEW.status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED')
BEGIN
  SELECT RAISE(ABORT, 'SLOT_OCCUPIED') WHERE
    (NOT EXISTS (SELECT 1 FROM slot_price_units u WHERE u.price_id = NEW.price_id)
      AND EXISTS (SELECT 1 FROM bookings b WHERE b.slot_id = NEW.slot_id AND b.booking_id <> NEW.booking_id AND b.status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED')))
    OR (EXISTS (SELECT 1 FROM slot_price_units u WHERE u.price_id = NEW.price_id)
      AND EXISTS (SELECT 1 FROM bookings b WHERE b.slot_id = NEW.slot_id AND b.booking_id <> NEW.booking_id AND b.status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED')
                  AND NOT EXISTS (SELECT 1 FROM slot_price_units u2 WHERE u2.price_id = b.price_id)));
  SELECT RAISE(ABORT, 'SLOT_CAPACITY_EXCEEDED') WHERE
    EXISTS (SELECT 1 FROM slot_price_units u WHERE u.price_id = NEW.price_id)
    AND (SELECT COALESCE(SUM(b.party_size), 0) FROM bookings b WHERE b.slot_id = NEW.slot_id AND b.booking_id <> NEW.booking_id AND b.status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED')) + NEW.party_size
        > (SELECT capacity FROM slots WHERE slot_id = NEW.slot_id);
END;
`

/** v6까지의 슬롯 점유 제약(기존 DB가 계속 쓰는 것) */
export const SQLITE_BOOKING_EXCLUSIVE_V6 = /* sql */ `
CREATE UNIQUE INDEX IF NOT EXISTS bookings_slot_occupying_uq ON bookings(slot_id)
  WHERE status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED');
`

/**
 * v7 되돌리기 상태(PostgreSQL 007_rollback과 같은 규칙). 새 예약·다른 슬롯에서 옮겨 오는 예약만 단독 판정, 이미 그 슬롯에 있던 예약의 상태 변경은 허용.
 * 정원 공유로 생긴 여러 팀 기록(이용 완료·노쇼 포함)이 남아 있어도 언제나 적용할 수 있다.
 */
export const SQLITE_BOOKING_EXCLUSIVE_TRIGGER = /* sql */ `
DROP TRIGGER IF EXISTS bookings_slot_occupancy_insert;
DROP TRIGGER IF EXISTS bookings_slot_occupancy_update;
CREATE INDEX IF NOT EXISTS bookings_slot_idx ON bookings(slot_id, status);
CREATE TRIGGER IF NOT EXISTS bookings_slot_exclusive_insert BEFORE INSERT ON bookings
WHEN NEW.status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED')
BEGIN
  SELECT RAISE(ABORT, 'SLOT_OCCUPIED') WHERE EXISTS (SELECT 1 FROM bookings b WHERE b.slot_id = NEW.slot_id AND b.booking_id <> NEW.booking_id AND b.status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED'));
END;
CREATE TRIGGER IF NOT EXISTS bookings_slot_exclusive_update BEFORE UPDATE OF slot_id, status ON bookings
WHEN NEW.status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED') AND NOT (OLD.slot_id = NEW.slot_id AND OLD.status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED'))
BEGIN
  SELECT RAISE(ABORT, 'SLOT_OCCUPIED') WHERE EXISTS (SELECT 1 FROM bookings b WHERE b.slot_id = NEW.slot_id AND b.booking_id <> NEW.booking_id AND b.status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED'));
END;
`

export const SQLITE_TABLES_DROP_ORDER = [
  "notifications",
  "inquiry_messages",
  "facility_inquiries",
  "booking_reschedules",
  "slot_price_units",
  "auth_identities",
  "segment_metrics_daily",
  "judge_calls",
  "external_sync_runs",
  "external_listings",
  "chat_reads",
  "chat_messages",
  "workout_logs",
  "school_reservations",
  "chat_rooms",
  "community_post_comments",
  "community_post_reactions",
  "community_post_photos",
  "community_post_likes", // v11 초안(하트) 테이블: 이전 로컬 DB에만 있을 수 있어 초기화 때 함께 지운다
  "community_posts",
  "saved_facilities",
  "review_comments",
  "review_likes",
  "follows",
  "user_profiles",
  "dev_pg_transactions",
  "idempotency_records",
  "facility_metrics_daily",
  "facility_change_log",
  "review_decisions",
  "reviews",
  "usages",
  "refunds",
  "cancellations",
  "payments",
  "bookings",
  "analytics_events_rejected",
  "analytics_events",
  "place_supply_snapshots",
  "search_place_candidates",
  "search_candidates",
  "supply_snapshots",
  "execution_conditions",
  "search_executions",
  "condition_transitions",
  "condition_versions",
  "search_conditions",
  "query_turns",
  "search_conversations",
  "slot_prices",
  "slots",
  "spaces",
  "cancellation_policies",
  "facility_memberships",
  "facilities",
  "operator_accounts",
  "sessions",
  "users",
  "schema_meta",
]
