// 추가형 PostgreSQL 마이그레이션 적용·확인(공용). CLI(tools/aws/applyPostgresMigration.ts)와 관리 전용 Lambda(server/src/adminOps.ts)가 같이 쓴다.
// 이름 목록에 있는 파일만, 삭제·초기화 구문이 없고 IF NOT EXISTS로만 작성된 파일만 적용한다.
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import type { ClientBase } from "pg"
import { OwndError } from "../../contract/errors.ts"

export const ADDITIVE_MIGRATIONS = ["003_external_sports.sql", "004_judge_calls_segments.sql", "005_auth_identities.sql", "006_reschedule_inquiry_pricing.sql", "009_notifications.sql", "010_place_search.sql", "011_community_chat.sql", "012_school_reservations.sql", "013_workout_logs.sql"] as const
export type AdditiveMigration = (typeof ADDITIVE_MIGRATIONS)[number]

/** 마이그레이션별로 생겨야 하는 테이블(적용 여부 확인용) */
export const MIGRATION_TABLES: Record<AdditiveMigration, string[]> = {
  "003_external_sports.sql": ["external_listings", "external_sync_runs"],
  "004_judge_calls_segments.sql": ["judge_calls", "segment_metrics_daily"],
  "005_auth_identities.sql": ["auth_identities"],
  "006_reschedule_inquiry_pricing.sql": ["slot_price_units", "booking_reschedules", "facility_inquiries", "inquiry_messages"],
  "009_notifications.sql": ["notifications"],
  // 새 컬럼(search_executions.search_kind, analytics_events.place_candidate_id)은 같은 트랜잭션에서 함께 생긴다
  "010_place_search.sql": ["search_place_candidates", "place_supply_snapshots"],
  "011_community_chat.sql": ["community_posts", "community_post_reactions", "community_post_photos", "community_post_comments", "chat_rooms", "chat_messages", "chat_reads"],
  "012_school_reservations.sql": ["school_reservations"],
  "013_workout_logs.sql": ["workout_logs"],
}

export async function readAdditiveMigration(name: string): Promise<string> {
  if (!(ADDITIVE_MIGRATIONS as readonly string[]).includes(name)) throw new OwndError("VALIDATION_FAILED", `등록된 추가형 마이그레이션만 적용해요: ${ADDITIVE_MIGRATIONS.join(", ")}`)
  const sql = await readFile(new URL(`./migrations/${name}`, import.meta.url), "utf8")
  assertAdditiveSql(sql)
  return sql
}

export function assertAdditiveSql(sql: string): void {
  // 허용하는 ALTER는 컬럼 추가(IF NOT EXISTS)뿐이다. 그 밖의 ALTER(제약·타입 변경, 컬럼 삭제 등)는 검토형으로만.
  const body = sql.replace(/--.*$/gm, "").replace(/\bALTER\s+TABLE\s+\w+\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\b/gi, "")
  if (/\b(DROP|TRUNCATE|DELETE|ALTER|UPDATE|GRANT|REVOKE)\b/i.test(body)) throw new OwndError("VALIDATION_FAILED", "삭제·변경·권한 구문이 있는 마이그레이션은 적용하지 않아요.")
  const creates = [...body.matchAll(/\bCREATE\s+(UNIQUE\s+)?(TABLE|INDEX)\s+(?!IF NOT EXISTS)/gi)]
  if (creates.length) throw new OwndError("VALIDATION_FAILED", "IF NOT EXISTS 없는 CREATE가 있어 재실행이 안전하지 않아요.")
}

export async function migrationStatus(client: ClientBase): Promise<Record<AdditiveMigration, { applied: boolean; missingTables: string[] }>> {
  const out = {} as Record<AdditiveMigration, { applied: boolean; missingTables: string[] }>
  for (const name of ADDITIVE_MIGRATIONS) {
    const missingTables: string[] = []
    for (const t of MIGRATION_TABLES[name]) {
      const r = await client.query("SELECT to_regclass($1) AS t", [`public.${t}`])
      if (!r.rows[0].t) missingTables.push(t)
    }
    out[name] = { applied: missingTables.length === 0, missingTables }
  }
  return out
}

export async function applyAdditiveMigration(client: ClientBase, name: string): Promise<{ name: string; tablesBefore: string[]; applied: boolean }> {
  const sql = await readAdditiveMigration(name)
  const existing = await client.query("SELECT to_regclass('public.sync_state') AS t")
  if (!existing.rows[0].t) throw new OwndError("INVALID_STATE_TRANSITION", "초기 스키마가 없는 DB예요. 먼저 초기 스키마를 적용하세요.")
  const before = await migrationStatus(client)
  const missing = before[name as AdditiveMigration].missingTables
  await runInOwnTransaction(client, sql)
  const after = await migrationStatus(client)
  return { name, tablesBefore: missing, applied: after[name as AdditiveMigration].applied }
}

// ── 검토형(비추가형) 마이그레이션: 실행 시점 사용자 승인 + 내용 SHA-256 일치 확인 후에만 ─────────
// 파일 내용이 검토한 것과 한 글자라도 다르면 적용하지 않는다. 관리 작업 apply-reviewed-migration(기본 꺼짐)에서만 쓴다.
export const REVIEWED_MIGRATIONS = {
  "007_shared_capacity.sql": "30b27c9bebc013478c804f41f6a060e2ac64347f3dc40039a500ea0615f8e3a2",
  "007_shared_capacity_rollback.sql": "28edb3de3f6699682c8f1f6c4bd7d39202d16474cafdde23ada0b0717c4eabb5",
  /** 승인제 예약 상태(REQUESTED·REJECTED) 허용. 값 목록만 넓힘 */
  "008_booking_approval.sql": "20053ab966127d73666e8c55bc9e5ca7cca80fc4695d4fe3be78deb0eee37116",
  "008_booking_approval_rollback.sql": "d99d5236ec8110821679ac9ce8e1688691923b4aa2820bbbc0410e47ad82d39c",
  /** 홈 장소 검색 기록 되돌리기. 기록이 있으면 PLACE_SEARCH_ROWS_EXIST로 거부(기록을 지우지 않음) */
  "010_place_search_rollback.sql": "d5500d576b2831b431a61bc2ba97eccbb74916df4a2047fd8df075fd36257f83",
  /** 학교 예약 문의 되돌리기. 신청 기록이 있으면 거부(기록을 지우지 않음) */
  "012_school_reservations_rollback.sql": "692d31d0dd6bee13eb4d06cb24f63207308d647a5a5dfa1f8a1cebc0035e5bc4",
  /** 운동일지 되돌리기. 기록이 있으면 거부(기록을 지우지 않음) */
  "013_workout_logs_rollback.sql": "8c2bc5d8c7497d1a9eade409ba7d788b9996afeafec79dcd418bf3e9b8917669",
} as const

/** (010) 홈 장소 검색 기록 스키마(새 테이블 2개 + 새 컬럼 2개)가 모두 있는지 */
export async function placeSearchStatus(client: ClientBase): Promise<{ placeSearchSchema: boolean }> {
  const tables = await client.query("SELECT to_regclass('public.search_place_candidates') AS a, to_regclass('public.place_supply_snapshots') AS b")
  const cols = await client.query("SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_schema = 'public' AND ((table_name = 'search_executions' AND column_name = 'search_kind') OR (table_name = 'analytics_events' AND column_name = 'place_candidate_id'))")
  return { placeSearchSchema: !!tables.rows[0].a && !!tables.rows[0].b && Number(cols.rows[0].n) === 2 }
}

/** (012) 학교 예약 문의 테이블 존재 여부 */
export async function schoolReservationsStatus(client: ClientBase): Promise<{ schoolReservationsSchema: boolean }> {
  const result = await client.query("SELECT to_regclass('public.school_reservations') AS t")
  return { schoolReservationsSchema: result.rows[0].t !== null }
}

/** (013) 운동일지 테이블 존재 여부 */
export async function workoutLogsStatus(client: ClientBase): Promise<{ workoutLogsSchema: boolean }> {
  const result = await client.query("SELECT to_regclass('public.workout_logs') AS t")
  return { workoutLogsSchema: result.rows[0].t !== null }
}

/** (008) bookings.status 제약이 승인제 상태(REQUESTED·REJECTED)를 허용하는지 */
export async function bookingApprovalStatus(client: ClientBase): Promise<{ approvalStatuses: boolean }> {
  const r = await client.query("SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'public.bookings'::regclass AND conname = 'bookings_status_check'")
  const def = String(r.rows[0]?.def ?? "")
  return { approvalStatuses: def.includes("REQUESTED") && def.includes("REJECTED") }
}
export type ReviewedMigration = keyof typeof REVIEWED_MIGRATIONS

export async function readReviewedMigration(name: string, confirmSha256: string): Promise<string> {
  if (!Object.hasOwn(REVIEWED_MIGRATIONS, name)) throw new OwndError("VALIDATION_FAILED", `검토된 마이그레이션만 적용해요: ${Object.keys(REVIEWED_MIGRATIONS).join(", ")}`)
  const pinned = REVIEWED_MIGRATIONS[name as ReviewedMigration]
  if (confirmSha256 !== pinned) throw new OwndError("VALIDATION_FAILED", "확인용 SHA-256이 검토한 값과 달라요. 실행하지 않았어요.", { name })
  const sql = await readFile(new URL(`./migrations/${name}`, import.meta.url), "utf8")
  const actual = createHash("sha256").update(sql).digest("hex")
  if (actual !== pinned) throw new OwndError("VALIDATION_FAILED", "마이그레이션 파일 내용이 검토한 것과 달라요. 실행하지 않았어요.", { name })
  return sql
}

/**
 * 슬롯 점유 규칙 상태
 * - v6-exclusive: 부분 유일 인덱스(007 이전) · v7-shared: 정원 공유 트리거(007) · exclusive-trigger: 007 되돌리기 뒤(트리거가 새 예약만 단독 판정)
 * - mixed: 인덱스와 트리거가 함께 있거나 둘 다 없음(비정상)
 * multiPartySlots: 유효 예약이 2건 이상인 슬롯 수(정원 공유로 생긴 기록. 되돌려도 남는다)
 */
export async function bookingOccupancyStatus(client: ClientBase): Promise<{ mode: "v6-exclusive" | "v7-shared" | "exclusive-trigger" | "mixed"; uniqueIndex: boolean; trigger: boolean; multiPartySlots: number }> {
  const idx = (await client.query("SELECT to_regclass('public.bookings_slot_occupying_uq') AS t")).rows[0].t !== null
  const trg = (await client.query("SELECT 1 FROM pg_trigger WHERE tgname = 'bookings_slot_occupancy_trg' AND NOT tgisinternal")).rowCount! > 0
  const fn = (await client.query("SELECT obj_description(p.oid, 'pg_proc') AS d FROM pg_proc p WHERE p.proname = 'bookings_slot_occupancy_check'")).rows[0]?.d as string | undefined
  const multi = Number((await client.query("SELECT COUNT(*) AS n FROM (SELECT slot_id FROM bookings WHERE status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED') GROUP BY slot_id HAVING COUNT(*) > 1) x")).rows[0].n)
  const mode = idx && !trg ? "v6-exclusive" : trg && !idx ? (fn === "ownd-occupancy:exclusive-trigger" ? "exclusive-trigger" : fn === "ownd-occupancy:v7-shared" ? "v7-shared" : "mixed") : "mixed"
  return { mode, uniqueIndex: idx, trigger: trg, multiPartySlots: multi }
}

export async function applyReviewedMigration(client: ClientBase, name: string, confirmSha256: string) {
  const sql = await readReviewedMigration(name, confirmSha256)
  const before = { ...(await bookingOccupancyStatus(client)), ...(await bookingApprovalStatus(client)), ...(await placeSearchStatus(client)), ...(await schoolReservationsStatus(client)), ...(await workoutLogsStatus(client)) }
  await runInOwnTransaction(client, sql)
  const after = { ...(await bookingOccupancyStatus(client)), ...(await bookingApprovalStatus(client)), ...(await placeSearchStatus(client)), ...(await schoolReservationsStatus(client)), ...(await workoutLogsStatus(client)) }
  return { name, before, after }
}

/** BEGIN…COMMIT이 든 SQL 묶음 실행. 중간 오류면 그 트랜잭션은 이미 중단 상태이므로 ROLLBACK으로 연결을 정상으로 돌려놓고 오류를 그대로 던진다(아무것도 반영되지 않음) */
async function runInOwnTransaction(client: ClientBase, sql: string): Promise<void> {
  try {
    await client.query(sql)
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined)
    throw e
  }
}
