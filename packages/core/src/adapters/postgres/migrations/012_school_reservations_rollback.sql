-- 학교 예약 문의 테이블 되돌리기(검토형: 실행 시 사용자 승인 + SHA-256 확인 후에만).
-- 문의 기록이 있으면 보존을 위해 거부하고, 테이블이 비어 있거나 이미 없을 때만 제거한다.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$
BEGIN
  IF to_regclass('public.school_reservations') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.school_reservations) THEN
      RAISE EXCEPTION 'SCHOOL_RESERVATIONS_EXIST' USING DETAIL = '학교 예약 문의 기록이 있어 되돌리지 않아요.';
    END IF;
  END IF;
END $$;
DROP TABLE IF EXISTS public.school_reservations;
COMMIT;
