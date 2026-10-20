-- v10 되돌리기(검토형: 실행 시점 사용자 승인 + SHA-256 확인 후에만). 홈 장소 검색 기록이 하나라도 있으면 아무것도 바꾸지 않고 거부한다.
-- 기록을 지워서 되돌리기를 통과시키지 않는다. v9 코드는 v10 스키마에서도 그대로 동작하므로(새 컬럼은 기본값·NULL) 보통은 되돌릴 필요가 없다.
-- 안쪽 검사는 대상이 있을 때만 실행되도록 IF를 겹쳐 쓴다(없는 컬럼·테이블을 참조하는 문장은 계획하지 않음 → 재실행 안전).
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$
BEGIN
  IF to_regclass('public.search_place_candidates') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM search_place_candidates) THEN
      RAISE EXCEPTION 'PLACE_SEARCH_ROWS_EXIST' USING DETAIL = '홈 장소 검색 후보 기록이 있어 되돌리지 않아요.';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'search_executions' AND column_name = 'search_kind') THEN
    IF EXISTS (SELECT 1 FROM search_executions WHERE search_kind <> 'SLOT') THEN
      RAISE EXCEPTION 'PLACE_SEARCH_ROWS_EXIST' USING DETAIL = '홈 장소 검색 실행 기록이 있어 되돌리지 않아요.';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'analytics_events' AND column_name = 'place_candidate_id') THEN
    IF EXISTS (SELECT 1 FROM analytics_events WHERE place_candidate_id IS NOT NULL) THEN
      RAISE EXCEPTION 'PLACE_SEARCH_ROWS_EXIST' USING DETAIL = '홈 장소 검색 노출 기록이 있어 되돌리지 않아요.';
    END IF;
  END IF;
END $$;
ALTER TABLE analytics_events DROP COLUMN IF EXISTS place_candidate_id;
DROP TABLE IF EXISTS place_supply_snapshots;
DROP TABLE IF EXISTS search_place_candidates;
ALTER TABLE search_executions DROP COLUMN IF EXISTS search_kind;
COMMIT;
