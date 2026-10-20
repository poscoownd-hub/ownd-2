-- 008 승인제 예약 상태 (검토형 · REVIEWED_MIGRATIONS, SHA-256 고정, 관리 작업 apply-reviewed-migration으로만)
-- bookings.status 허용 값에 REQUESTED(신청·사장님 승인 대기)와 REJECTED(거절)를 더한다.
-- - 허용 값만 넓힌다. 기존 행은 바꾸지 않는다(기존 값은 새 목록에 모두 있어 검증이 바로 통과한다).
-- - 슬롯 점유 규칙(007 트리거 / v6 부분 유일 인덱스)은 PENDING_PAYMENT·CONFIRMED·COMPLETED만 보므로 그대로 둔다 → REQUESTED는 점유하지 않는다.
-- - 재실행 안전: 같은 이름의 제약을 지우고 같은 정의로 다시 만든다.
-- 되돌리기: 008_booking_approval_rollback.sql (REQUESTED·REJECTED 행이 없을 때만)
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_status_check;
ALTER TABLE bookings ADD CONSTRAINT bookings_status_check
  CHECK (status IN ('REQUESTED','REJECTED','PENDING_PAYMENT','CONFIRMED','COMPLETED','PAYMENT_FAILED','EXPIRED','CANCELLED'));
COMMIT;
