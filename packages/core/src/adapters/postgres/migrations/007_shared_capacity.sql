-- v7 정원 공유(D14) — **비추가형, 검토 후 실행 시점 승인 필요**. ADDITIVE_MIGRATIONS에 넣지 않는다(REVIEWED_MIGRATIONS, SHA-256 고정).
-- 바뀌는 것: (1) 함수 bookings_slot_occupancy_check + 트리거 bookings_slot_occupancy_trg 추가 (2) 조회 인덱스 bookings_slot_idx 추가
--            (3) v6 부분 유일 인덱스 bookings_slot_occupying_uq 삭제(트리거가 같은 이름·같은 오류 코드로 1회 대관가 단독 점유를 계속 막는다)
-- 데이터: 행 변경 없음. 기존 예약은 전부 1회 대관가(slot_price_units 행 없음)라 지금과 똑같이 단독 점유로 판정된다.
-- 선행: 006(slot_price_units) 적용. 되돌리기: 007_shared_capacity_rollback.sql(언제나 가능 — 새 예약만 단독 규칙, 이미 들어온 팀은 유지).
-- 잠금: 한 트랜잭션. bookings 테이블 잠금은 인덱스 삭제·트리거 생성 동안 짧게(lock_timeout 5초 초과 시 전체 취소).
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$
BEGIN
  IF to_regclass('public.slot_price_units') IS NULL THEN RAISE EXCEPTION '006_reschedule_inquiry_pricing.sql 미적용(slot_price_units 없음)'; END IF;
END $$;
CREATE INDEX IF NOT EXISTS bookings_slot_idx ON bookings(slot_id, status);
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
DROP TRIGGER IF EXISTS bookings_slot_occupancy_trg ON bookings;
CREATE TRIGGER bookings_slot_occupancy_trg BEFORE INSERT OR UPDATE OF slot_id, status, party_size, price_id ON bookings
  FOR EACH ROW EXECUTE FUNCTION bookings_slot_occupancy_check();
-- 트리거가 생긴 뒤 같은 트랜잭션에서 v6 인덱스를 지운다(보호 공백 없음)
DROP INDEX IF EXISTS bookings_slot_occupying_uq;
COMMIT;
