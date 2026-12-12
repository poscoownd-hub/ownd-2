// 관리 전용 작업(마이그레이션·외부 자료 반영·일배치 재집계·보존 정리·재판단·사용량 보고).
// 권한 경계:
// - 앱 API Lambda(server/src/lambda.ts)는 이 모듈을 import하지 않고 op 이벤트를 거절한다.
// - 이 모듈은 별도 관리 함수의 handler(server/src/adminLambda.ts)에서만 실행된다. 그 함수의 Invoke 권한은
//   앱용 ownd-local-invoker에 주지 않는다.
// - 모든 작업은 기본 비활성. 관리 함수 환경변수 OWND_ADMIN_OPS에 이름이 있는 작업만 실행한다(읽기 전용 status 포함).
// - 이벤트 안의 호출자 정보는 신뢰하지 않는다. 권한은 IAM(누가 이 함수를 Invoke할 수 있는가)과 허용 목록으로만 정한다.
import { Client } from "pg"
import { OwndError } from "../../packages/core/src/contract/errors.ts"
import type { Ctx } from "../../packages/core/src/services/context.ts"
import { ADDITIVE_MIGRATIONS, applyAdditiveMigration, applyReviewedMigration, bookingApprovalStatus, bookingOccupancyStatus, migrationStatus, placeSearchStatus } from "../../packages/core/src/adapters/postgres/migrations.ts"
import * as publicSports from "../../packages/core/src/services/publicSports.ts"
import * as metrics from "../../packages/core/src/services/metrics.ts"
import * as segments from "../../packages/core/src/services/segments.ts"
import * as bookings from "../../packages/core/src/services/bookings.ts"
import * as reviews from "../../packages/core/src/services/reviews.ts"
import { judgeUsage } from "../../packages/core/src/services/judgeMeter.ts"
import { JevHttpClient } from "../../packages/core/src/adapters/jev/jevHttpClient.ts"
import { removeTestContent, seedCommunitySamples, seedReviewSamples, testContentInventory } from "./adminContent.ts"
import { extendSlotCalendar } from "../../packages/core/src/services/facilities.ts"
import { isLocalTime } from "../../packages/core/src/domain/time.ts"

export const ADMIN_OPS = [
  "status",
  "extend-slot-calendar",
  "apply-migration",
  "apply-reviewed-migration",
  "external-import",
  "external-geocode-targets",
  "external-geocode",
  "metrics-recompute",
  "segments-recompute",
  "maintenance",
  "rejudge-reviews",
  "judge-usage",
  "jev-connectivity",
  "test-content-inventory",
  "remove-test-content",
  "seed-community-samples",
  "seed-review-samples",
] as const
export type AdminOp = (typeof ADMIN_OPS)[number]

export interface AdminEvent {
  op: string
  [key: string]: unknown
}
export type AdminResult = { op: string; ok: true; result: unknown } | { op: string; ok: false; error: { code: string; message: string } }

/** 관리 이벤트 최대 크기(동기 Invoke 요청 6MB 한도 아래) */
export const ADMIN_EVENT_MAX_BYTES = 5_500_000

export function enabledAdminOps(env: Record<string, string | undefined>): Set<AdminOp> {
  const listed = (env.OWND_ADMIN_OPS ?? "").split(",").map((x) => x.trim()).filter(Boolean)
  return new Set(listed.filter((x): x is AdminOp => (ADMIN_OPS as readonly string[]).includes(x)))
}

export interface AdminDeps {
  ctx: Ctx
  env: Record<string, string | undefined>
  /** PostgreSQL 마이그레이션·상태 확인용 연결(SQLite 로컬 검증에서는 null) */
  pgClient?: () => Promise<Client | null>
  /** 관리 진단 테스트의 HTTP 대체. 이벤트 입력으로는 주입하지 않는다. */
  jevFetch?: typeof fetch
}

const str = (v: unknown, name: string) => {
  if (typeof v !== "string" || !v) throw new OwndError("VALIDATION_FAILED", `${name}이(가) 필요해요.`)
  return v
}
const int = (v: unknown, name: string, def: number) => {
  if (v === undefined) return def
  if (!Number.isInteger(v)) throw new OwndError("VALIDATION_FAILED", `${name}은(는) 정수예요.`)
  return v as number
}

async function extendConfiguredCalendars(deps: AdminDeps, dryRun: unknown) {
  if (dryRun !== undefined && typeof dryRun !== "boolean") throw new OwndError("VALIDATION_FAILED", "dryRun은 true 또는 false여야 해요.")
  const invalid = () => new OwndError("VALIDATION_FAILED", "OWND_SLOT_ROLLOVER_RULES에 올바른 공간별 반복 시간표가 필요해요.")
  let raw: unknown
  try { raw = JSON.parse(deps.env.OWND_SLOT_ROLLOVER_RULES ?? "null") } catch { throw invalid() }
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 10) throw invalid()
  const seen = new Set<string>()
  const rules = raw.map((r) => {
    if (!r || typeof r.facilityId !== "string" || !r.facilityId || typeof r.spaceId !== "string" || !r.spaceId || seen.has(r.spaceId)
      || !Array.isArray(r.startTimes) || r.startTimes.length < 1 || r.startTimes.length > 48 || !r.startTimes.every((t: unknown) => isLocalTime(t) && t !== "24:00")
      || !Number.isInteger(r.durationMinutes) || r.durationMinutes < 30 || r.durationMinutes > 720
      || !Number.isSafeInteger(r.priceKrw) || r.priceKrw < 0 || (r.pricingUnit !== "SLOT" && r.pricingUnit !== "PER_PERSON")) throw invalid()
    seen.add(r.spaceId)
    return { facilityId: r.facilityId, spaceId: r.spaceId, template: { startTimes: r.startTimes, durationMinutes: r.durationMinutes, price: { amount: r.priceKrw, currency: "KRW" as const }, pricingUnit: r.pricingUnit } }
  })
  const results = []
  for (const r of rules) results.push(await extendSlotCalendar(deps.ctx, r.facilityId, r.spaceId, r.template, dryRun === true))
  return { dryRun: dryRun === true, results }
}

export async function runAdminOp(event: unknown, deps: AdminDeps): Promise<AdminResult> {
  const op = event && typeof event === "object" && typeof (event as AdminEvent).op === "string" ? (event as AdminEvent).op : ""
  try {
    if (!(ADMIN_OPS as readonly string[]).includes(op)) throw new OwndError("VALIDATION_FAILED", `알 수 없는 관리 작업이에요: ${op || "(없음)"}`)
    if (!enabledAdminOps(deps.env).has(op as AdminOp)) throw new OwndError("FORBIDDEN", `관리 작업 '${op}'이(가) 이 함수에서 꺼져 있어요(OWND_ADMIN_OPS).`)
    if (Buffer.byteLength(JSON.stringify(event)) > ADMIN_EVENT_MAX_BYTES) throw new OwndError("VALIDATION_FAILED", "관리 이벤트가 너무 커요.")
    const e = event as AdminEvent
    const { ctx } = deps
    let result: unknown
    switch (op as AdminOp) {
      case "extend-slot-calendar": {
        result = await extendConfiguredCalendars(deps, e.dryRun)
        break
      }
      case "status": {
        const client = deps.pgClient ? await deps.pgClient() : null
        try {
          result = {
            store: ctx.repo.kind,
            enabledOps: [...enabledAdminOps(deps.env)].sort(),
            migrations: client ? await migrationStatus(client) : "sqlite: 서버 시작 시 CREATE IF NOT EXISTS로 적용",
            bookingOccupancy: client ? await bookingOccupancyStatus(client) : "sqlite: schema_meta.booking_occupancy",
            bookingApproval: client ? await bookingApprovalStatus(client) : "sqlite: 서버 시작 시 bookings 상태 제약 자동 확장",
            placeSearch: client ? await placeSearchStatus(client) : "sqlite: 서버 시작 시 홈 장소 검색 컬럼·테이블 자동 추가",
            syncVersion: await ctx.repo.syncVersion(),
          }
        } finally {
          await client?.end()
        }
        break
      }
      case "apply-migration": {
        const name = str(e.name, "name")
        if (!(ADDITIVE_MIGRATIONS as readonly string[]).includes(name)) throw new OwndError("VALIDATION_FAILED", `등록된 추가형 마이그레이션만: ${ADDITIVE_MIGRATIONS.join(", ")}`)
        const client = deps.pgClient ? await deps.pgClient() : null
        if (!client) throw new OwndError("INVALID_STATE_TRANSITION", "PostgreSQL 저장소에서만 적용해요(SQLite는 서버 시작 시 자동).")
        try {
          result = await applyAdditiveMigration(client, name)
        } finally {
          await client.end()
        }
        break
      }
      case "apply-reviewed-migration": {
        // 비추가형(검토형): 파일 이름 + 검토한 SHA-256을 함께 보내야 한다. 기본 꺼짐 — 실행 직전에만 OWND_ADMIN_OPS에 넣고 끝나면 뺀다
        const name = str(e.name, "name")
        const sha = str(e.confirmSha256, "confirmSha256")
        const client = deps.pgClient ? await deps.pgClient() : null
        if (!client) throw new OwndError("INVALID_STATE_TRANSITION", "PostgreSQL 저장소에서만 적용해요.")
        try {
          result = await applyReviewedMigration(client, name, sha)
        } finally {
          await client.end()
        }
        break
      }
      case "external-import": {
        const batch = publicSports.validateExternalBatch(e.batch)
        result = await publicSports.applyExternalBatch(ctx, batch)
        break
      }
      case "external-geocode-targets": {
        // 읽기 전용: 좌표 없는 활성 외부 자원의 출처·ID·주소(상한)
        result = { items: await publicSports.geocodeTargets(ctx, int(e.limit, "limit", 100)) }
        break
      }
      case "external-geocode": {
        result = await publicSports.applyGeocodeBatch(ctx, publicSports.validateGeocodeBatch(e.batch))
        break
      }
      case "metrics-recompute":
        result = await metrics.recomputeRecentAll(ctx, { days: int(e.days, "days", 3) })
        break
      case "segments-recompute": {
        // 명시 기간(from·to 둘 다) 또는 최근 기간(days, 기본 3·최대 35, 서버 시계 기준 KST). 한쪽만·혼용은 거절
        const hasFrom = e.from !== undefined
        const hasTo = e.to !== undefined
        if (hasFrom !== hasTo) throw new OwndError("VALIDATION_FAILED", "from과 to는 함께 보내야 해요(또는 둘 다 빼고 days).")
        if (hasFrom && e.days !== undefined) throw new OwndError("VALIDATION_FAILED", "from·to와 days를 함께 보낼 수 없어요.")
        const range = hasFrom ? { from: str(e.from, "from"), to: str(e.to, "to") } : segments.recentSegmentRange(ctx.clock.now(), int(e.days, "days", 3))
        result = { ...range, rows: (await segments.recomputeSegments(ctx, range.from, range.to)).length }
        break
      }
      case "maintenance": {
        const expiredHolds = await bookings.sweepExpiredHolds(ctx)
        const purgedRawObjects = (await ctx.storage.purgeExpired(ctx.clock.now().toISOString())).length
        result = { expiredHolds, purgedRawObjects }
        break
      }
      case "rejudge-reviews":
        result = await reviews.rejudgeUnavailableReviews(ctx, { limit: int(e.limit, "limit", 50) })
        break
      case "jev-connectivity": {
        // IAM 관리 함수 + 임시 허용 목록 전용. 사용자 데이터·DB 쓰기·이벤트 URL은 사용하지 않는다.
        const jev = new JevHttpClient(deps.env.JEV_BASE_URL, { apiKey: deps.env.JEV_API_KEY, fetchImpl: deps.jevFetch })
        const checked = await jev.rankPlaces({ requests: ["풋살장"], places: [{ key: "connectivity-probe", description: "풋살 운동 시설", distanceKm: 1, minPriceKrw: null }] })
        if (checked.items.length !== 1) throw new OwndError("SERVICE_UNAVAILABLE", "Jev 진단 응답이 올바르지 않아요.")
        result = { reachable: true, judgedCandidates: 1 }
        break
      }
      case "test-content-inventory":
        result = await testContentInventory(ctx)
        break
      case "remove-test-content":
        result = await removeTestContent(ctx, e)
        break
      case "seed-community-samples":
        result = await seedCommunitySamples(ctx, e)
        break
      case "seed-review-samples":
        result = await seedReviewSamples(ctx, e)
        break
      case "judge-usage":
        result = await judgeUsage(ctx, str(e.from, "from"), str(e.to, "to"))
        break
    }
    return { op, ok: true, result }
  } catch (err) {
    if (err instanceof OwndError) return { op, ok: false, error: { code: err.code, message: err.message } }
    // 원 오류 객체·메시지·스택은 로그에 남기지 않는다(접속 정보·SQL·배치 내용이 섞일 수 있음). 분류 정보만 남긴다
    const e = err as { name?: unknown; code?: unknown }
    console.error(JSON.stringify({ event: "admin_op_failed", op, errorName: typeof e?.name === "string" ? e.name.slice(0, 60) : "Error", pgCode: typeof e?.code === "string" && /^[0-9A-Z]{5}$/.test(e.code) ? e.code : null }))
    const pgCode = typeof e?.code === "string" && /^[0-9A-Z]{5}$/.test(e.code) ? e.code : null
    return { op, ok: false, error: { code: "INTERNAL", message: `관리 작업 중 내부 오류가 발생했어요${pgCode ? ` (PostgreSQL ${pgCode})` : ""}. 관리 함수 로그의 분류 정보를 확인하세요.` } }
  }
}
