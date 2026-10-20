-- v7 정원 공유 되돌리기 — **검토 후 실행 시점 승인 필요**. 언제나 실행할 수 있다(거절 조건 없음).
-- 왜 v6 부분 유일 인덱스를 다시 만들지 않는가: 정원 공유로 한 슬롯에 들어온 여러 팀 중 이용 완료(COMPLETED)·노쇼(예약 상태는 CONFIRMED로 남음)
--   예약은 취소·이동할 수 없어, "슬롯당 유효 예약 1건" 인덱스를 만들 수 없는 상태가 영구히 남는다. 그래서 인덱스 대신 같은 규칙의 트리거로 되돌린다.
-- 되돌린 뒤 동작(= v6와 같은 예약 규칙):
--   * 새 예약 삽입, 다른 슬롯에서 옮겨 오는 일정 변경 → 그 슬롯에 다른 유효 예약이 하나라도 있으면 거절(23505, 제약 이름 bookings_slot_occupying_uq)
--   * 이미 그 슬롯에 있던 예약의 상태 변경(결제 확정·이용 완료·취소 등) → 허용(들어와 있던 팀의 결제·이용 확인을 막지 않음)
--   * 1인 가격 슬롯도 한 팀만(정원 공유 끔). v7 코드는 두 번째 팀을 DUPLICATE_BOOKING(SHARED_CAPACITY_NOT_ENABLED)으로 거절한다
-- DB 객체: 함수 bookings_slot_occupancy_check()를 단독 판정으로 교체(주석 ownd-occupancy:exclusive-trigger), 트리거·bookings_slot_idx 유지.
-- 데이터: 행 변경 없음. 다시 정원 공유로: 007_shared_capacity.sql 재실행.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE OR REPLACE FUNCTION bookings_slot_occupancy_check() RETURNS trigger AS $$
DECLARE others INT;
BEGIN
  IF NEW.status NOT IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED') THEN RETURN NEW; END IF;
  -- 같은 슬롯에 이미 유효하게 있던 예약의 상태 변경은 허용
  IF TG_OP = 'UPDATE' AND OLD.slot_id = NEW.slot_id AND OLD.status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED') THEN RETURN NEW; END IF;
  PERFORM 1 FROM slots WHERE slot_id = NEW.slot_id FOR UPDATE;
  SELECT COUNT(*) INTO others FROM bookings b
   WHERE b.slot_id = NEW.slot_id AND b.booking_id <> NEW.booking_id AND b.status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED');
  IF others > 0 THEN
    RAISE EXCEPTION 'SLOT_OCCUPIED' USING ERRCODE = 'unique_violation', CONSTRAINT = 'bookings_slot_occupying_uq';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
COMMENT ON FUNCTION bookings_slot_occupancy_check() IS 'ownd-occupancy:exclusive-trigger';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'bookings_slot_occupancy_trg' AND NOT tgisinternal) THEN
    RAISE EXCEPTION '007이 적용되지 않은 DB예요(트리거 없음). 되돌릴 것이 없어요.';
  END IF;
END $$;
COMMIT;
