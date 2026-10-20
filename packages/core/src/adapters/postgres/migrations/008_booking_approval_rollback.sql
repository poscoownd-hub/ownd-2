-- 008 되돌리기 (검토형). bookings.status 허용 값을 007까지의 목록으로 되돌린다.
-- 승인제로 생긴 REQUESTED·REJECTED 예약이 하나라도 있으면 아무것도 바꾸지 않고 실패한다(기록 보존 — 행을 지우거나 바꾸지 않는다).
-- 그런 기록이 있는 상태에서 앱을 결제 방식으로 돌리려면 서버 설정(OWND_BOOKING_FLOW=payment)만 바꾸면 되고, 이 되돌리기는 필요 없다.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM bookings WHERE status IN ('REQUESTED','REJECTED')) THEN
    RAISE EXCEPTION 'APPROVAL_BOOKINGS_EXIST: 승인제 예약 기록이 있어 되돌리지 않았어요';
  END IF;
END $$;
ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_status_check;
ALTER TABLE bookings ADD CONSTRAINT bookings_status_check
  CHECK (status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED','PAYMENT_FAILED','EXPIRED','CANCELLED'));
COMMIT;
