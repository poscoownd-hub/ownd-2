-- v6 추가형 마이그레이션(D4 일정 변경 · D5 시설 문의 · D14 1인 과금). 여러 번 실행해도 안전(IF NOT EXISTS).
-- 기존 테이블·인덱스·데이터를 바꾸거나 지우지 않는다. 기존 가격은 단위 행이 없으므로 그대로 SLOT(1회 대관가)로 읽힌다.
-- 적용 순서: 003 → 004 → 005 → 006. 006 적용 전에 v6 API 코드를 배포하면 슬롯 조회(가격 단위)가 실패한다.
BEGIN;
-- ── v6 D14 1인 과금: 가격 버전별 단위(행 없음 = SLOT 1회 대관가) ─────────
CREATE TABLE IF NOT EXISTS slot_price_units (
  price_id TEXT PRIMARY KEY REFERENCES slot_prices(price_id),
  pricing_unit TEXT NOT NULL CHECK (pricing_unit IN ('PER_PERSON')),
  created_at TIMESTAMPTZ NOT NULL,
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
CREATE INDEX IF NOT EXISTS booking_reschedules_booking_idx ON booking_reschedules(booking_id, created_at);
-- ── v6 D5 시설 문의(이용자 ↔ 시설) ─────────
CREATE TABLE IF NOT EXISTS facility_inquiries (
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
CREATE INDEX IF NOT EXISTS facility_inquiries_facility_idx ON facility_inquiries(facility_id, status, last_message_at);
CREATE INDEX IF NOT EXISTS facility_inquiries_user_idx ON facility_inquiries(user_id, last_message_at);
CREATE TABLE IF NOT EXISTS inquiry_messages (
  message_id TEXT PRIMARY KEY,
  inquiry_id TEXT NOT NULL REFERENCES facility_inquiries(inquiry_id),
  author_type TEXT NOT NULL CHECK (author_type IN ('USER','OPERATOR')),
  author_id TEXT NOT NULL,
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS inquiry_messages_inquiry_idx ON inquiry_messages(inquiry_id, created_at);
COMMIT;
