// 2026-10-10 데이터 계약 완성: 외부 자료 배치 분리·검증, 관리 작업 권한 경계, 판단 호출 계측, 지역×종목×시간 집계,
// 검색 수정·이탈, 우선순위 영향, 변경 전후 평가, 일배치 재집계, 스키마 동등성, PostgreSQL DATE 디코딩.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { types } from "pg"
import "../src/adapters/postgres/postgresRepository.ts"
import { OwndError } from "../src/contract/errors.ts"
import { newUuid } from "../src/contract/ids.ts"
import { SQLITE_SCHEMA } from "../src/adapters/sqlite/schema.ts"
import { TABLES } from "../src/adapters/sql/specs.ts"
import { ADDITIVE_MIGRATIONS, MIGRATION_TABLES, assertAdditiveSql, readAdditiveMigration, readReviewedMigration } from "../src/adapters/postgres/migrations.ts"
import { DevRuleJudge } from "../src/adapters/dev/devRuleJudge.ts"
import * as publicSports from "../src/services/publicSports.ts"
import * as search from "../src/services/search.ts"
import * as events from "../src/services/events.ts"
import * as bookings from "../src/services/bookings.ts"
import * as reviews from "../src/services/reviews.ts"
import * as metrics from "../src/services/metrics.ts"
import * as segments from "../src/services/segments.ts"
import * as facilities from "../src/services/facilities.ts"
import { judgeUsage } from "../src/services/judgeMeter.ts"
import { addDays } from "../src/domain/time.ts"
import { runAdminOp, enabledAdminOps } from "../../../server/src/adminOps.ts"
import { bookAndPay, firstAvailableSlot, makeEnv, session, type TestEnv } from "./helpers.ts"

const isCode = (code: string) => (e: unknown) => e instanceof OwndError && e.code === code
const ROOT = new URL("../../../", import.meta.url)
const read = (rel: string) => readFileSync(new URL(rel, ROOT), "utf8")

// ── 스키마 ────────────────────────────────────────────────
test("스키마 동등성: SQLite·PostgreSQL DDL·저장소 매핑의 테이블이 같고, 추가형 마이그레이션이 새 테이블을 모두 만든다", async () => {
  const pgSql = read("packages/core/src/adapters/postgres/schema.sql")
  const sqliteTables = new Set([...SQLITE_SCHEMA.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]))
  const pgTables = new Set([...pgSql.matchAll(/CREATE TABLE (\w+)/g)].map((m) => m[1]))
  const internalSqliteOnly = new Set(["schema_meta"])
  assert.deepEqual([...sqliteTables].filter((t) => !internalSqliteOnly.has(t)).sort(), [...pgTables].sort())
  for (const spec of Object.values(TABLES)) assert.ok(pgTables.has(spec.table), spec.table)
  for (const name of ADDITIVE_MIGRATIONS) {
    const sql = await readAdditiveMigration(name)
    for (const t of MIGRATION_TABLES[name]) {
      assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${t}\\b`))
      assert.ok(pgTables.has(t), `${t}는 신규 DB 스키마에도 있어야 함`)
    }
  }
  assert.throws(() => assertAdditiveSql("DROP TABLE users;"))
  assert.throws(() => assertAdditiveSql("CREATE TABLE x (id int);"))
  assert.throws(() => assertAdditiveSql("ALTER TABLE users ADD COLUMN x int;"))
  await assert.rejects(readAdditiveMigration("../schema.sql"))
  const rollbackSql = await readReviewedMigration("012_school_reservations_rollback.sql", "692d31d0dd6bee13eb4d06cb24f63207308d647a5a5dfa1f8a1cebc0035e5bc4")
  assert.match(rollbackSql, /SCHOOL_RESERVATIONS_EXIST/)
})

test("PostgreSQL DATE(local_date)는 'YYYY-MM-DD' 문자열 그대로 — 클라우드 대시보드 일별 키가 ISO 시각으로 바뀌지 않음", () => {
  assert.equal(types.getTypeParser(1082)("2026-10-10"), "2026-10-10")
  assert.equal(types.getTypeParser(1184)("2026-10-10 03:00:00+00"), "2026-10-10T03:00:00.000Z")
})

// ── 외부 자료 배치 ────────────────────────────────────────
const rows = [
  { seq: "1", businessType: "당구장업", name: "가상 연수 당구장", address: "인천광역시 연수구 가상로 1", phone: "032-000-0001" },
  { seq: "2", businessType: "체력단련장업", name: "가상 송도 헬스", address: "인천광역시 연수구 가상로 2", phone: null },
  { seq: "3", businessType: "노래연습장업", name: "가상 노래방", address: "인천광역시 연수구 가상로 3", phone: null },
]
const csvOpts = { source: "YEONSU_SPORTS_BUSINESS_CSV" as const, scope: "csv:fixture.csv", sourceUpdatedAt: "2026-05-29" }
const roundTrip = (b: unknown) => JSON.parse(JSON.stringify(b)) as unknown

test("외부 배치: Mac 수집(DB 없음) → JSON 전송 → 서버 재검증·반영 = 같은 프로세스 반영과 같은 결과, 재전송 멱등", async () => {
  const local = await makeEnv()
  const cloud = await makeEnv()
  const now = () => new Date().toISOString()
  const runLocal = await publicSports.importSportsBusiness(local.ctx, rows, csvOpts)
  const batch = publicSports.collectSportsBusiness(rows, csvOpts, now)
  assert.equal(await cloud.repo.read((s) => s.count("externalListings")), 0, "수집 단계는 DB를 쓰지 않음")
  const runCloud = await publicSports.applyExternalBatch(cloud.ctx, publicSports.validateExternalBatch(roundTrip(batch)))
  for (const k of ["status", "fetched", "inserted", "skipped", "markedMissing"] as const) assert.equal(runCloud[k], runLocal[k], k)
  const names = async (env: TestEnv) => (await env.repo.read((s) => s.find("externalListings", {}))).map((l) => `${l.externalId}|${l.contentHash}|${l.connectionLevel}`).sort()
  assert.deepEqual(await names(cloud), await names(local))
  const again = await publicSports.applyExternalBatch(cloud.ctx, publicSports.validateExternalBatch(roundTrip(batch)))
  assert.equal(again.inserted, 0)
  assert.equal(again.unchanged, runCloud.inserted)
  // 자체 재고는 건드리지 않는다
  assert.equal(await cloud.repo.read((s) => s.count("facilities")), 1)
})

test("외부 배치 검증: 출처·범위·DIRECT_SLOT·허용 밖 URL·지오코딩 좌표·중복·실패 실행 항목·크기를 거절, 실패 배치는 '사라짐'을 만들지 않음", async () => {
  const env = await makeEnv()
  const now = () => new Date().toISOString()
  const good = roundTrip(publicSports.collectSportsBusiness(rows, csvOpts, now)) as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const bad = (patch: (b: any) => void) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const b = structuredClone(good)
    patch(b)
    return () => publicSports.validateExternalBatch(b)
  }
  assert.throws(bad((b) => (b.source = "AGENCY_REGISTRY")), isCode("VALIDATION_FAILED"))
  assert.throws(bad((b) => (b.scope = "sports")), isCode("VALIDATION_FAILED"))
  assert.throws(bad((b) => (b.inputs[0].connectionLevel = "DIRECT_SLOT")), isCode("VALIDATION_FAILED"))
  assert.throws(bad((b) => (b.inputs[0].bookingUrl = "https://evil.example.com/book")), isCode("VALIDATION_FAILED"))
  assert.throws(bad((b) => Object.assign(b.inputs[0], { location: { lat: 37.4, lng: 126.6 }, coordinateStatus: "GEOCODED" })), isCode("VALIDATION_FAILED"))
  assert.throws(bad((b) => b.inputs.push(structuredClone(b.inputs[0]))), isCode("VALIDATION_FAILED"))
  assert.throws(bad((b) => (b.inputs[0].sportCodes = ["NOT_A_SPORT"])), isCode("VALIDATION_FAILED"))
  assert.throws(bad((b) => (b.run.status = "FAILED")), isCode("VALIDATION_FAILED"))
  assert.throws(bad((b) => (b.inputs = Array.from({ length: publicSports.EXTERNAL_BATCH_MAX_INPUTS + 1 }, () => b.inputs[0]))), isCode("VALIDATION_FAILED"))
  // 서버가 범위 추적(scopes)을 소유한다
  const sneaky = structuredClone(good)
  sneaky.inputs[0].extra.scopes = "sports,csv"
  assert.equal(publicSports.validateExternalBatch(sneaky).inputs[0]!.extra.scopes, undefined)

  await publicSports.applyExternalBatch(env.ctx, publicSports.validateExternalBatch(good))
  const failed = { ...structuredClone(good), inputs: [], run: { ...good.run, status: "FAILED", error: "BAD_RESPONSE: 형식 불명" } }
  const run = await publicSports.applyExternalBatch(env.ctx, publicSports.validateExternalBatch(failed))
  assert.equal(run.status, "FAILED")
  assert.equal(run.markedMissing, 0)
  assert.equal(await env.repo.read((s) => s.count("externalListings", { status: "MISSING_FROM_SOURCE" })), 0)
})

// ── 관리 작업 권한 경계 ───────────────────────────────────
test("관리 작업: 기본 전부 꺼짐, 허용 목록 작업만 실행, 앱 API handler는 관리 모듈을 쓰지 않고 op 이벤트를 거절", async () => {
  const env = await makeEnv()
  const batch = publicSports.collectSportsBusiness(rows, csvOpts, () => new Date().toISOString())
  assert.equal(enabledAdminOps({}).size, 0)
  const off = await runAdminOp({ op: "external-import", batch }, { ctx: env.ctx, env: {} })
  assert.equal(off.ok, false)
  assert.equal(!off.ok && off.error.code, "FORBIDDEN")
  assert.equal(await env.repo.read((s) => s.count("externalListings")), 0)
  const unknown = await runAdminOp({ op: "drop-everything" }, { ctx: env.ctx, env: { OWND_ADMIN_OPS: "drop-everything,status" } })
  assert.equal(!unknown.ok && unknown.error.code, "VALIDATION_FAILED")
  const enabled = { OWND_ADMIN_OPS: "status,external-import,maintenance,metrics-recompute,apply-migration" }
  const ok = await runAdminOp(roundTrip({ op: "external-import", batch }), { ctx: env.ctx, env: enabled })
  assert.equal(ok.ok, true)
  assert.equal(await env.repo.read((s) => s.count("externalListings")), 2)
  const invalid = await runAdminOp({ op: "external-import", batch: { ...batch, source: "AGENCY_REGISTRY" } }, { ctx: env.ctx, env: enabled })
  assert.equal(!invalid.ok && invalid.error.code, "VALIDATION_FAILED")
  const status = await runAdminOp({ op: "status" }, { ctx: env.ctx, env: enabled })
  assert.ok(status.ok && (status.result as { store: string }).store === "sqlite")
  const mig = await runAdminOp({ op: "apply-migration", name: "004_judge_calls_segments.sql" }, { ctx: env.ctx, env: enabled })
  assert.equal(!mig.ok && mig.error.code, "INVALID_STATE_TRANSITION")
  const maint = await runAdminOp({ op: "maintenance" }, { ctx: env.ctx, env: enabled })
  assert.ok(maint.ok)
  const rec = await runAdminOp({ op: "metrics-recompute", days: 2 }, { ctx: env.ctx, env: enabled })
  assert.ok(rec.ok && (rec.result as { facilities: number }).facilities === 1)
  assert.equal(await env.repo.read((s) => s.count("metricsDaily", { facilityId: env.facilityId, dimensionKey: "ALL" })), 2)
  const apiHandler = read("server/src/lambda.ts")
  assert.ok(!apiHandler.includes("adminOps"), "앱 API handler는 관리 모듈을 import하지 않음")
  assert.match(apiHandler, /"op" in event/)
  assert.ok(!read("tools/aws/buildLambda.ts").match(/OWND_LAMBDA_ADMIN === "1"[^}]*lambda\.js"/), "관리 ZIP 플래그 없이는 관리 handler 미포함")
})

// ── 판단 호출 계측 ────────────────────────────────────────
test("판단 계측: 발화 분류·의미 적합도·리뷰 판단의 호출·항목·실패·지연 기록, 장애 리뷰만 재처리하고 재처리 범위 집계", async () => {
  const env = await makeEnv()
  const sid = await session(env, "usr_a")
  const conv = await search.createConversation(env.ctx, "usr_a", sid)
  const t1 = await search.postTurn(env.ctx, "usr_a", conv.conversationId, { sessionId: sid, text: "4명이 테니스 칠 건데 시원하고 너무 비싸지 않은 곳", idempotencyKey: "k1" })
  const logs = await env.repo.read((s) => s.find("judgeCalls", {}))
  const fit = logs.find((l) => l.purpose === "SEMANTIC_FIT")
  assert.ok(fit, "시원함(의미 RANK) 적합도 호출 기록")
  assert.equal(fit!.refId, t1.execution!.execution.executionId)
  assert.ok(fit!.callCount >= 1 && fit!.itemCount === fit!.callCount)
  for (const l of logs) assert.ok(l.latencyMs >= 0 && !l.isReprocess)

  // 판단기 장애 → 리뷰 판단 보류(unavailable) + 실패 기록
  const real = env.ctx.judge
  env.ctx.judge = { ...real, classifyUtterance: real.classifyUtterance.bind(real), semanticFit: real.semanticFit.bind(real), judgeReview: async () => { throw new Error("jev down") } }
  const slot = await firstAvailableSlot(env, 1, 0)
  const { booking } = await bookAndPay(env, "usr_b", slot)
  env.ctx.clock.offsetMs = Date.parse(slot.endsAt) - Date.now() + 60_000
  await bookings.recordUsage(env.ctx, "opr_t", booking.booking.bookingId, "COMPLETED")
  const r = await reviews.createReview(env.ctx, "usr_b", booking.booking.bookingId, { rating: 4, tags: [], body: "코트가 깨끗했어요", idempotencyKey: newUuid() })
  assert.ok(r.decisions.every((d) => d.judgeModel === "unavailable" && d.reviewState === "NEEDS_REVIEW"))
  const failedLog = await env.repo.read((s) => s.get("judgeCalls", { purpose: "REVIEW_JUDGMENT", refId: r.review.reviewId }))
  assert.equal(failedLog?.failedCount, 1)
  env.ctx.judge = new DevRuleJudge()
  const re = await reviews.rejudgeUnavailableReviews(env.ctx, { limit: 10 })
  assert.deepEqual(re, { candidates: 1, reprocessed: 1, stillUnavailable: 0 })
  assert.deepEqual(await reviews.rejudgeUnavailableReviews(env.ctx, { limit: 10 }), { candidates: 0, reprocessed: 0, stillUnavailable: 0 }, "정상 판단이 생긴 리뷰는 다시 처리하지 않음")
  const today = new Date(env.ctx.clock.now()).toISOString().slice(0, 10)
  const usage = await judgeUsage(env.ctx, addDays(today, -1), addDays(today, 1))
  const rv = usage.rows.filter((x) => x.purpose === "REVIEW_JUDGMENT")
  assert.equal(rv.reduce((a, x) => a + x.reprocessCalls, 0), 1)
  assert.equal(rv.reduce((a, x) => a + x.failedCalls, 0), 1)
  assert.ok(rv.every((x) => x.itemsPerCall !== null))
  env.ctx.clock.offsetMs = 0
  await assert.rejects(judgeUsage(env.ctx, today, addDays(today, 200)), isCode("VALIDATION_FAILED"))
})

// ── 지역×종목×시간 · 검색 수정·이탈 · 우선순위 영향 ─────────
async function searchFlow(env: TestEnv) {
  const sidA = await session(env, "usr_a")
  const conv = await search.createConversation(env.ctx, "usr_a", sidA)
  const t1 = await search.postTurn(env.ctx, "usr_a", conv.conversationId, { sessionId: sidA, text: "성동구에서 4명이 테니스 칠 건데 너무 비싸지 않은 곳", idempotencyKey: "s1" })
  const t2 = await search.postTurn(env.ctx, "usr_a", conv.conversationId, { sessionId: sidA, text: "좀 더 저렴한 곳", idempotencyKey: "s2" })
  assert.ok(t2.transitions.some((t) => t.action === "UPDATE"))
  const exe = t2.execution!
  const cand = exe.candidates[0]!
  const at = env.ctx.clock.now().toISOString()
  const ev = (type: string, extra: Record<string, unknown> = {}) => ({ eventId: newUuid(), type, sessionId: sidA, occurredAt: at, executionId: exe.execution.executionId, candidateId: cand.candidateId, appVersion: "test", props: {}, ...extra })
  const res = await events.ingestEvents(env.ctx, "usr_a", [ev("facility_impression"), ev("facility_clicked", { facilityId: cand.facilityId })] as never)
  assert.equal(res.accepted.length, 2)
  const b = await bookings.createBooking(env.ctx, "usr_a", { slotId: cand.representativeSlot.slotId, partySize: 2, expectedPrice: cand.displayPrice, sourceExecutionId: exe.execution.executionId, sourceCandidateId: cand.candidateId, channel: "SEARCH", idempotencyKey: newUuid() } as never)
  const pay = await bookings.startPayment(env.ctx, "usr_a", b.booking.bookingId, { method: "카드", idempotencyKey: newUuid() })
  await env.pg.decide(pay.payment.pgReference!, "APPROVED")
  // 두 번째 대화: 0건 + 예약 없음(이탈)
  const sidB = await session(env, "usr_b")
  const conv2 = await search.createConversation(env.ctx, "usr_b", sidB)
  const z = await search.postTurn(env.ctx, "usr_b", conv2.conversationId, { sessionId: sidB, text: "성동구 배드민턴 칠 곳", idempotencyKey: "z1" })
  return { t1, t2, zero: z }
}

test("지역×종목×시간 집계: 공급(필터 통과 시설·슬롯)·0건·실노출 전환·검색 수정·이탈, 재계산 동일, 사장님은 내 지역만", async () => {
  const env = await makeEnv()
  const flow = await searchFlow(env)
  assert.equal(flow.zero.execution?.execution.resultCount, 0)
  const today = (await import("../src/domain/time.ts")).toLocalDate(env.ctx.clock.now(), "Asia/Seoul")
  const rows = await segments.recomputeSegments(env.ctx, today, today)
  const tennis = rows.find((r) => r.regionCode === "SEOUL_SEONGDONG" && r.sport === "TENNIS" && r.timeBand === "ANY")!
  assert.ok(tennis, JSON.stringify(rows.map((r) => [r.regionCode, r.sport, r.timeBand])))
  const m = tennis.metrics
  assert.equal(m.executions!.numerator, 2)
  assert.equal(m.exposedExecutions!.numerator, 1)
  assert.equal(m.bookedExecutions!.numerator, 1)
  assert.equal(m.conversations!.numerator, 1)
  assert.equal(m.revisedConversations!.numerator, 1)
  assert.equal(m.abandonedConversations!.numerator, 0)
  assert.equal(m.avgFacilitiesAfterFilter!.numerator, 2, "두 실행 모두 필터 통과 1곳")
  assert.ok((m.avgAvailableSlotsAfterFilter!.numerator ?? 0) > 0)
  const badminton = rows.find((r) => r.sport === "BADMINTON")!
  assert.equal(badminton.metrics.zeroResultExecutions!.numerator, 1)
  assert.equal(badminton.metrics.zeroResultFirstExecutions!.numerator, 1)
  assert.equal(badminton.metrics.abandonedConversations!.numerator, 1)
  const strip = (r: typeof rows) => r.map(({ aggregatedAt: _a, ...x }) => x)
  assert.deepEqual(strip(await segments.recomputeSegments(env.ctx, today, today)), strip(rows), "원천 재계산 동일")
  const v = await env.repo.syncVersion()
  const mine = await segments.regionSegments(env.ctx, "opr_t", env.facilityId, { from: today, to: today })
  assert.equal(await env.repo.syncVersion(), v, "파생 재계산은 동기화 버전을 올리지 않음")
  assert.equal(mine.regionCode, "SEOUL_SEONGDONG")
  assert.ok(mine.segments.some((x) => x.sport === "TENNIS"))
  assert.ok(!mine.segments.some((x) => x.sport === "BADMINTON"), "시설 종목 밖 구간은 제외")
  await assert.rejects(segments.regionSegments(env.ctx, "opr_nobody", env.facilityId, { from: today, to: today }), isCode("FORBIDDEN"))
  assert.equal(segments.timeBandOf("05:30"), "DAWN")
  assert.equal(segments.timeBandOf("18:00"), "EVENING")
  assert.equal(segments.timeBandOf(null), "ANY")

  // 우선순위 영향 + 지역 공급 근거(대시보드)
  const dash = await metrics.dashboard(env.ctx, "opr_t", env.facilityId, { from: today, to: today })
  const cheap = dash.exposedDemand.filter((x) => x.facet === "cheapness")
  assert.ok(cheap.some((x) => x.mode === "RANK" && x.priority === "MEDIUM" && x.avgNormalizedWeight !== null))
  const sport = dash.exposedDemand.find((x) => x.facet === "sport")!
  assert.equal(sport.mode, "FILTER")
  assert.equal(sport.avgNormalizedWeight, null)
  assert.equal(sport.clickRate?.numerator, 1)
  assert.equal(sport.bookingRate?.denominator, 1)
  assert.ok(dash.regionDemand?.supply?.avgFacilitiesAfterFilter.denominator === dash.regionDemand?.executions)
})

// ── 변경 전후 평가 · 일배치 ───────────────────────────────
test("변경 전후 평가: 같은 공간·같은 시간대·같은 길이(7일 단위) 비교, 공급·미완료·표본 경고, 권한·기간 검증", async () => {
  const env = await makeEnv()
  const slot = await firstAvailableSlot(env, 2, 0)
  await facilities.setPrices(env.ctx, "opr_t", { slotIds: [slot.slotId], price: { amount: 18000, currency: "KRW" }, reason: "비수요 시간 가격 실험" })
  const change = (await facilities.changeLog(env.ctx, "opr_t", env.facilityId)).find((c) => c.targetType === "SLOT_PRICE")!
  await bookAndPay(env, "usr_a", await firstAvailableSlot(env, 1, 0))
  const r = await metrics.changeImpact(env.ctx, "opr_t", env.facilityId, change.changeId, { windowDays: 7 })
  assert.equal(r.scope.dimensionKey, `space:${env.spaceId}`)
  assert.equal(r.scope.localHour, 9)
  assert.equal(r.before.to, addDays(r.change.localDate, -1))
  assert.equal(r.after.from, addDays(r.change.localDate, 1))
  assert.equal(r.after.complete, false)
  assert.equal(r.comparable, false)
  assert.ok(r.caveats[0]!.includes("인과효과가 아니에요"))
  assert.ok(r.caveats.some((c) => c.includes("아직 끝나지 않았어요")))
  assert.equal(r.after.totals.confirmedBookings.numerator, 0, "변경 당일 예약은 전후 어느 쪽에도 넣지 않음")
  assert.ok((r.after.totals.sellableSlots.numerator ?? 0) > 0)
  assert.ok(r.after.sameHourOccupancy !== null)
  await assert.rejects(metrics.changeImpact(env.ctx, "opr_t", env.facilityId, change.changeId, { windowDays: 10 }), isCode("VALIDATION_FAILED"))
  await assert.rejects(metrics.changeImpact(env.ctx, "opr_nobody", env.facilityId, change.changeId), isCode("FORBIDDEN"))
})

test("일배치 재집계: 전체 활성 시설의 최근 N일을 원천에서 다시 만들고, 늦게 도착한 결제를 반영", async () => {
  const env = await makeEnv()
  const first = await metrics.recomputeRecentAll(env.ctx, { days: 3 })
  assert.equal(first.facilities, 1)
  const today = first.to
  const before = await env.repo.read((s) => s.get("metricsDaily", { facilityId: env.facilityId, localDate: today, dimensionKey: "ALL" }))
  assert.equal(before?.metrics.confirmedBookings?.numerator, 0)
  await bookAndPay(env, "usr_a", await firstAvailableSlot(env, 1, 0))
  await metrics.recomputeRecentAll(env.ctx, { days: 3 })
  const after = await env.repo.read((s) => s.get("metricsDaily", { facilityId: env.facilityId, localDate: today, dimensionKey: "ALL" }))
  assert.equal(after?.metrics.confirmedBookings?.numerator, 1)
  await assert.rejects(metrics.recomputeRecentAll(env.ctx, { days: 60 }), isCode("VALIDATION_FAILED"))
})

test("관리 segments-recompute: 고정 스케줄 payload {days}는 서버 시계 KST 기준 최근 기간, from/to 한쪽만·혼용·범위 밖은 거절", async () => {
  const env = await makeEnv()
  const on = { OWND_ADMIN_OPS: "segments-recompute" }
  const realNow = Date.now()
  // UTC 2026-10-10 15:30 = KST 2026-10-11 00:30 → 오늘(KST)은 10-11
  env.ctx.clock.offsetMs = Date.parse("2026-10-10T15:30:00.000Z") - realNow
  const r = await runAdminOp({ op: "segments-recompute", days: 3 }, { ctx: env.ctx, env: on })
  assert.ok(r.ok)
  assert.deepEqual({ from: (r.result as { from: string }).from, to: (r.result as { to: string }).to }, { from: "2026-10-09", to: "2026-10-11" })
  env.ctx.clock.offsetMs = Date.parse("2026-10-10T14:59:00.000Z") - realNow // KST 10-10 23:59
  const before = await runAdminOp({ op: "segments-recompute" }, { ctx: env.ctx, env: on })
  assert.equal((before.ok && (before.result as { to: string }).to), "2026-10-10", "기본 3일, 자정 직전은 전날까지")
  const explicit = await runAdminOp({ op: "segments-recompute", from: "2026-10-01", to: "2026-10-02" }, { ctx: env.ctx, env: on })
  assert.ok(explicit.ok && (explicit.result as { from: string }).from === "2026-10-01")
  for (const bad of [{ from: "2026-10-01" }, { to: "2026-10-02" }, { from: "2026-10-01", to: "2026-10-02", days: 3 }, { days: 0 }, { days: 36 }, { days: 2.5 }, { from: "2026-10-05", to: "2026-10-01" }]) {
    const x = await runAdminOp({ op: "segments-recompute", ...bad }, { ctx: env.ctx, env: on })
    assert.equal(!x.ok && x.error.code, "VALIDATION_FAILED", JSON.stringify(bad))
  }
  env.ctx.clock.offsetMs = 0
})

// ── 연수구 자동 API 완전성(확인된 봉투·행 필드, 값은 가상) ─────────
import { fetchSportsBusinessApi, YEONSU_API_ENVELOPE_KEYS } from "../src/adapters/yeonsu/sportsBusiness.ts"
import type { FetchLike } from "../src/adapters/http/safeHttp.ts"

const API_URL = "https://api.odcloud.kr/api/15065468/v1/uddi:virtual-fixture"
const vrow = (i: number, type = "체력단련장업") => ({ 연번: i, 업종: type, 상호: `가상 시설 ${i}`, "시설주소(도로명)": `인천광역시 연수구 가상로 ${i}`, 시설전화번호: "" })
/** 확인된 봉투 키만 쓰는 가상 응답(perPage 단위 페이지) */
function odcloud(all: unknown[], o: { total?: number; perPage: number }): FetchLike {
  return async (url) => {
    const page = Number(new URL(url).searchParams.get("page"))
    const data = all.slice((page - 1) * o.perPage, page * o.perPage)
    const total = o.total ?? all.length
    const body = { currentCount: data.length, data, matchCount: total, page, perPage: o.perPage, totalCount: total }
    assert.deepEqual(Object.keys(body).sort(), [...YEONSU_API_ENVELOPE_KEYS].sort())
    return { ok: true, status: 200, text: async () => JSON.stringify(body) }
  }
}

test("연수구 자동 API: 확인된 봉투·CSV와 같은 행 필드로 전체 수집 완전성 판정(전체 건수·페이지 상한·빈 첫 페이지)", async () => {
  const full = await fetchSportsBusinessApi({ url: API_URL, serviceKey: "virtual-key-0000", fetchImpl: odcloud([1, 2, 3, 4, 5].map((i) => vrow(i)), { perPage: 2 }), perPage: 2 })
  assert.deepEqual({ rows: full.rows.length, skipped: full.skipped, total: full.total, complete: full.complete, pages: full.pages, unmapped: full.unmappedFields }, { rows: 5, skipped: 0, total: 5, complete: true, pages: 3, unmapped: [] })
  const short = await fetchSportsBusinessApi({ url: API_URL, serviceKey: "virtual-key-0000", fetchImpl: odcloud([1, 2, 3].map((i) => vrow(i)), { perPage: 2, total: 544 }), perPage: 2 })
  assert.equal(short.complete, false, "전체 544건인데 3건만 받음")
  const capped = await fetchSportsBusinessApi({ url: API_URL, serviceKey: "virtual-key-0000", fetchImpl: odcloud([1, 2, 3, 4, 5].map((i) => vrow(i)), { perPage: 2 }), perPage: 2, maxPages: 2 })
  assert.equal(capped.complete, false, "페이지 상한")
  await assert.rejects(fetchSportsBusinessApi({ url: API_URL, serviceKey: "virtual-key-0000", fetchImpl: odcloud([], { perPage: 2, total: 544 }), perPage: 2 }), /첫 페이지/)
  const empty = await fetchSportsBusinessApi({ url: API_URL, serviceKey: "virtual-key-0000", fetchImpl: odcloud([], { perPage: 2 }), perPage: 2 })
  assert.deepEqual({ complete: empty.complete, total: empty.total }, { complete: true, total: 0 })
})

test("연수구 자동 API 반영: 전부 미해석·전부 분류 밖 → FAILED(반영·사라짐 없음), 일부 미해석·미완료 → PARTIAL(사라짐 없음), 서버도 비어 있지 않은 원본의 빈 스냅샷 거부", async () => {
  const env = await makeEnv()
  const now = () => new Date().toISOString()
  const opts = { source: "YEONSU_SPORTS_BUSINESS_API" as const, scope: "api", sourceUpdatedAt: null }
  const apply = async (fetchImpl: FetchLike, perPage = 10) => {
    const got = await fetchSportsBusinessApi({ url: API_URL, serviceKey: "virtual-key-0000", fetchImpl, perPage })
    return publicSports.applyExternalBatch(env.ctx, publicSports.validateExternalBatch(JSON.parse(JSON.stringify(publicSports.collectSportsBusiness(got.rows, { ...opts, parseSkipped: got.skipped, complete: got.complete, unmappedFields: got.unmappedFields, apiCalls: got.calls }, now)))))
  }
  const active = () => env.repo.read((s) => s.count("externalListings", { source: "YEONSU_SPORTS_BUSINESS_API", status: "ACTIVE" }))
  const first = await apply(odcloud([1, 2, 3].map((i) => vrow(i)), { perPage: 10 }))
  assert.deepEqual([first.status, first.inserted], ["SUCCEEDED", 3])
  // 형식이 바뀐 응답(필수 필드 이름 없음) → 전부 미해석
  const renamed = await apply(odcloud([1, 2, 3].map((i) => ({ 번호: i, 분류: "x", 이름: "y" })), { perPage: 10 }))
  assert.equal(renamed.status, "FAILED")
  assert.match(renamed.error ?? "", /하나도 해석하지 못했어요/)
  assert.ok(renamed.notes.some((n) => n.includes("번호") && n.includes("분류")), "매핑 밖 필드 이름(값 없음) 진단")
  assert.equal(await active(), 3, "기존 목록 유지")
  // 전부 체육시설업 분류 밖
  const nonSport = await apply(odcloud([7, 8].map((i) => vrow(i, "노래연습장업")), { perPage: 10 }))
  assert.equal(nonSport.status, "FAILED")
  assert.equal(await active(), 3)
  // 일부 미해석: 1행은 상호 누락, 항목 1 하나만 남음 → 추가·갱신만, 사라짐 없음
  const partial = await apply(odcloud([vrow(1), { ...vrow(2), 상호: "" }], { perPage: 10 }))
  assert.deepEqual([partial.status, partial.markedMissing], ["PARTIAL", 0])
  assert.equal(await active(), 3)
  // 원본 미완료(전체 544 중 1건)
  const incomplete = await apply(odcloud([vrow(1)], { perPage: 10, total: 544 }))
  assert.deepEqual([incomplete.status, incomplete.markedMissing], ["PARTIAL", 0])
  assert.equal(await active(), 3)
  // 완전한 원본에서 항목이 줄면 그때만 사라짐 표시
  const shrink = await apply(odcloud([vrow(1), vrow(2)], { perPage: 10 }))
  assert.deepEqual([shrink.status, shrink.markedMissing], ["SUCCEEDED", 1])
  // 서버 방어: 수집기가 completeSnapshot=true로 보낸 빈 배치라도 원본 행이 있었으면 사라짐 표시 안 함
  const crafted = publicSports.collectSportsBusiness([vrow(1)].map((r) => ({ seq: "1", businessType: r.업종, name: r.상호, address: r["시설주소(도로명)"], phone: null })), opts, now)
  const forged = { ...crafted, inputs: [], completeSnapshot: true }
  const guarded = await publicSports.applyExternalBatch(env.ctx, publicSports.validateExternalBatch(JSON.parse(JSON.stringify(forged))))
  assert.equal(guarded.markedMissing, 0)
  assert.ok(guarded.notes.some((n) => n.includes("사라짐 표시 생략")))
})

test("연수구 원본 안 같은 시설 반복(실데이터 544행 중 1쌍): 수집기가 합쳐서 서버 재검증 통과, 완전 스냅샷 유지, 다른 내용 반복은 먼저 나온 행 + 확인 메모", async () => {
  const now = () => new Date().toISOString()
  const dupRows = [rows[0]!, { ...rows[0]!, seq: "9" }, rows[1]!, rows[2]!]
  const batch = publicSports.collectSportsBusiness(dupRows, csvOpts, now)
  const ids = batch.inputs.map((l) => l.externalId)
  assert.equal(new Set(ids).size, ids.length, "배치 안 externalId 유일")
  assert.equal(batch.inputs.length, 2)
  assert.equal(batch.completeSnapshot, true)
  assert.ok(batch.run.notes.some((n) => n.includes("같은 내용 중복 1행")))
  const env = await makeEnv()
  const run = await publicSports.applyExternalBatch(env.ctx, publicSports.validateExternalBatch(roundTrip(batch)))
  assert.equal(run.status, "SUCCEEDED")
  assert.equal(run.inserted, 2)
  // 수집기를 거치지 않은 중복 배치는 여전히 서버가 거절(방어 유지)
  const raw = roundTrip(batch) as { inputs: unknown[] }
  raw.inputs.push(raw.inputs[0])
  assert.throws(() => publicSports.validateExternalBatch(raw), (e: unknown) => e instanceof OwndError && /배치 안 중복/.test(e.message))
  // 같은 시설·다른 전화번호 반복 → 먼저 나온 행
  const conflict = publicSports.collectSportsBusiness([rows[0]!, { ...rows[0]!, phone: "032-999-9999" }], csvOpts, now)
  assert.equal(conflict.inputs.length, 1)
  assert.equal(conflict.inputs[0]!.phone, rows[0]!.phone)
  assert.ok(conflict.run.notes.some((n) => n.includes("다른 내용 중복 1행")))
  assert.equal(conflict.run.status, "PARTIAL", "다른 내용 중복 → 부분 성공")
  assert.equal(conflict.completeSnapshot, false, "출처 모호 → 사라짐 표시 금지")
  assert.equal(batch.run.status, "SUCCEEDED", "같은 내용 중복은 성공 유지")
  // 반영: 기존 항목이 '사라짐'으로 바뀌지 않는다
  const env2 = await makeEnv()
  await publicSports.applyExternalBatch(env2.ctx, publicSports.validateExternalBatch(roundTrip(publicSports.collectSportsBusiness(rows, csvOpts, now))))
  const partial = await publicSports.applyExternalBatch(env2.ctx, publicSports.validateExternalBatch(roundTrip(conflict)))
  assert.equal(partial.status, "PARTIAL")
  assert.equal(partial.markedMissing, 0)
})

test("지오코딩 배치: 대상(MISSING)→Mac 수집→서버 재검증→GEOCODED+근거, 재수집해도 유지, 주소 바뀌면 MISSING, 출처 좌표는 안 덮음", async () => {
  const env = await makeEnv()
  const now = () => new Date().toISOString()
  await publicSports.applyExternalBatch(env.ctx, publicSports.validateExternalBatch(roundTrip(publicSports.collectSportsBusiness(rows, csvOpts, now))))
  const targets = await publicSports.geocodeTargets(env.ctx, 10)
  assert.equal(targets.length, 2)
  const fake = { provider: "kakao-local-address", geocode: async (a: string) => (a.endsWith("1") ? { location: { lat: 37.41, lng: 126.65 }, formattedAddress: a } : null) }
  const c = await publicSports.collectGeocodes(targets, fake, now)
  assert.equal(c.batch.items.length, 1)
  assert.equal(c.notFound, 1)
  const r = await publicSports.applyGeocodeBatch(env.ctx, publicSports.validateGeocodeBatch(roundTrip(c.batch)))
  assert.equal(r.applied, 1)
  const get = () => env.repo.read((s) => s.find("externalListings", {})).then((l) => l.find((x) => x.address === rows[0]!.address)!)
  let l = await get()
  assert.equal(l.coordinateStatus, "GEOCODED")
  assert.equal(l.extra.geocodedBy, "kakao-local-address")
  assert.equal(l.extra.geocodedFromAddress, rows[0]!.address)
  assert.ok(l.extra.geocodedAt)
  // 같은 배치 재전송 → 동일
  assert.equal((await publicSports.applyGeocodeBatch(env.ctx, publicSports.validateGeocodeBatch(roundTrip(c.batch)))).unchanged, 1)
  // 출처 재수집(내용 변경: 전화번호) — 주소 그대로면 좌표·근거 유지
  const changed = rows.map((x, i) => (i === 0 ? { ...x, phone: "032-111-1111" } : x))
  await publicSports.applyExternalBatch(env.ctx, publicSports.validateExternalBatch(roundTrip(publicSports.collectSportsBusiness(changed, csvOpts, now))))
  l = await get()
  assert.equal(l.coordinateStatus, "GEOCODED")
  assert.equal(l.extra.geocodedBy, "kakao-local-address")
  assert.equal(l.phone, "032-111-1111")
  // 주소가 바뀐 뒤 옛 주소로 만든 배치는 반영하지 않는다
  const stale = { ...c.batch, items: [{ ...c.batch.items[0]!, address: "인천광역시 연수구 다른로 9" }] }
  assert.equal((await publicSports.applyGeocodeBatch(env.ctx, publicSports.validateGeocodeBatch(roundTrip(stale)))).skippedAddressChanged, 1)
  // 검증: 다른 제공자·좌표 (0,0)·중복 거절
  for (const bad of [{ ...c.batch, provider: "other" }, { ...c.batch, items: [{ ...c.batch.items[0]!, location: { lat: 0, lng: 0 } }] }, { ...c.batch, items: [c.batch.items[0], c.batch.items[0]] }])
    assert.throws(() => publicSports.validateGeocodeBatch(roundTrip(bad)), (e: unknown) => e instanceof OwndError && e.code === "VALIDATION_FAILED")
})
