-- v9 추가형 마이그레이션(앱 알림 · 받은 알림함). 여러 번 실행해도 안전(IF NOT EXISTS).
-- 기존 테이블·인덱스·데이터를 바꾸거나 지우지 않는다.
-- 적용 순서: v9 API 코드 배포 전에 적용한다(코드가 예약 상태 변경과 같은 트랜잭션에서 이 테이블에 쓴다).
BEGIN;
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
  created_at TIMESTAMPTZ NOT NULL,
  read_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS notifications_recipient_idx ON notifications(recipient_type, recipient_id, created_at);
COMMIT;
