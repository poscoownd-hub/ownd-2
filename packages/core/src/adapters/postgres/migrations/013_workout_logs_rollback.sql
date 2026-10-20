BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$
DECLARE
  has_rows BOOLEAN;
BEGIN
  IF to_regclass('public.workout_logs') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.workout_logs)' INTO has_rows;
    IF has_rows THEN
      RAISE EXCEPTION USING MESSAGE = 'WORKOUT_LOGS_EXIST';
    END IF;
    EXECUTE 'DROP TABLE public.workout_logs';
  END IF;
END $$;
COMMIT;
