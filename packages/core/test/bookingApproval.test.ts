// 승인제 예약: 신청(REQUESTED, 점유 없음) → 사장님 승인(CONFIRMED)/거절(REJECTED), 마감(이용 시작 + 30분) 만료,
// 이용자 취소는 시작 30분 전까지, 앱 결제·환불 없음. 기존 SQLite DB의 상태 제약 자동 확장.
import { test } from "node:test"
import assert from "node:assert/strict"
import { copyFileSync, mkdtempSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { OwndError } from "../src/contract/errors.ts"
import { newUuid } from "../src/contract/ids.ts"
import { SCHEMA_VERSION } from "../src/contract/enums.ts"
import { SqliteRepository } from "../src/adapters/sqlite/sqliteRepository.ts"
import * as bookings from "../src/services/bookings.ts"
import * as facilities from "../src/services/facilities.ts"
import * as metrics from "../src/services/metrics.ts"
import { firstAvailableSlot, makeEnv, type TestEnv } from "./helpers.ts"

const isCode = (code: string, check?: (e: OwndError) => boolean) => (e: unknown) => e instanceof OwndError && e.code === code && (!check || check(e))
const USER = (userId: string) => ({ kind: "USER" as const, userId })
const KRW = (amount: number) => ({ amount, currency: "KRW" as const })

async function approvalEnv(): Promise<TestEnv> {
  const env = await makeEnv()
  env.ctx.config.bookingFlow = "approval"
  const at = env.ctx.clock.now().toISOString()
  await env.repo.tx(async (s) => {
    await s.insert("users", { userId: "usr_c", displayName: "사아자", status: "ACTIVE", createdAt: at, updatedAt: at, createdBy: "test", schemaVersion: SCHEMA_VERSION })
    await s.insert("operators", { operatorId: "opr_other", displayName: "다른 사장님", status: "ACTIVE", createdAt: at, updatedAt: at, createdBy: "test", schemaVersion: SCHEMA_VERSION })
  })
  return env
}

function request(env: TestEnv, userId: string, slot: { slotId: string; currentPrice: { amount: number; currency: "KRW" } | null }, partySize = 2) {
  return bookings.createBooking(env.ctx, userId, { slotId: slot.slotId, partySize, expectedPrice: slot.currentPrice!, sourceExecutionId: null, sourceCandidateId: null, channel: "DIRECT", idempotencyKey: newUuid() })
}

/** 시계를 슬롯 시작 기준 minutes 분 뒤로(음수 = 시작 전) */
function clockAt(env: TestEnv, startsAt: string, minutes: number) {
  env.ctx.clock.offsetMs = Date.parse(startsAt) + minutes * 60000 - Date.now()
}

async function slotState(env: TestEnv, slotId: string, day: number) {
  const r = await facilities.getSlots(env.ctx, env.facilityId, (await import("../src/domain/time.ts")).addDays(env.today, day))
  return r.slots.find((x) => x.slotId === slotId)!
}

test("승인제 신청: REQUESTED·마감 = 시작 + 30분, 슬롯은 계속 예약 가능(여러 팀 신청), 같은 사람 중복 신청은 거절, 결제 기록 없음", async () => {
  const env = await approvalEnv()
  const slot = await firstAvailableSlot(env, 1)
  const a = await request(env, "usr_a", slot)
  assert.equal(a.booking.status, "REQUESTED")
  assert.equal(a.booking.holdExpiresAt, new Date(Date.parse(slot.startsAt) + 30 * 60000).toISOString())
  assert.equal(a.displayStatus, "승인 대기")
  assert.equal(a.payments.length, 0)
  assert.equal((await slotState(env, slot.slotId, 1)).availability, "AVAILABLE", "신청은 슬롯을 점유하지 않는다")
  await request(env, "usr_b", slot)
  await assert.rejects(request(env, "usr_a", slot), isCode("DUPLICATE_BOOKING"))
  await assert.rejects(bookings.startPayment(env.ctx, "usr_a", a.booking.bookingId, { method: "카드", idempotencyKey: newUuid() }), isCode("INVALID_STATE_TRANSITION"))
})

test("사장님 화면: 시간표에 신청 순서대로, 오늘 탭 승인 대기 수, 상태 필터 REQUESTED", async () => {
  const env = await approvalEnv()
  const slot = await firstAvailableSlot(env, 1)
  const a = await request(env, "usr_a", slot)
  env.ctx.clock.offsetMs += 1000
  const b = await request(env, "usr_b", slot)
  const day = (await import("../src/domain/time.ts")).addDays(env.today, 1)
  const view = (await facilities.ownerSlots(env.ctx, "opr_t", env.facilityId, { from: day, to: day })).find((v) => v.slotId === slot.slotId)!
  assert.deepEqual(view.requests?.map((r) => r.bookingId), [a.booking.bookingId, b.booking.bookingId], "먼저 신청한 팀이 위")
  assert.equal(view.parties.length, 0)
  assert.equal(view.booking, null)
  const listed = await bookings.ownerBookings(env.ctx, "opr_t", env.facilityId, { status: "REQUESTED" })
  assert.equal(listed.length, 2)
  assert.ok(listed[0]!.userDisplayName?.includes("○"), "이름 마스킹")
  const t = await metrics.today(env.ctx, "opr_t", env.facilityId)
  assert.equal(t.pendingRequests, 2)
  assert.ok(t.upcoming.some((d) => d.booking.status === "REQUESTED"))
})

test("1회 대관 승인: 확정 + 같은 시간 다른 신청 자동 마감, 이후 신청 불가. 권한 없는 사업자 거절, 재승인 멱등", async () => {
  const env = await approvalEnv()
  const slot = await firstAvailableSlot(env, 1)
  const a = await request(env, "usr_a", slot)
  const b = await request(env, "usr_b", slot)
  await assert.rejects(bookings.approveBooking(env.ctx, "opr_other", a.booking.bookingId), isCode("FORBIDDEN"))
  const ok = await bookings.approveBooking(env.ctx, "opr_t", a.booking.bookingId)
  assert.equal(ok.booking.status, "CONFIRMED")
  assert.equal(ok.booking.holdExpiresAt, null)
  assert.equal(ok.payments.length, 0)
  assert.equal((await bookings.approveBooking(env.ctx, "opr_t", a.booking.bookingId)).booking.status, "CONFIRMED", "멱등")
  const other = await bookings.getBooking(env.ctx, USER("usr_b"), b.booking.bookingId)
  assert.equal(other.booking.status, "REJECTED")
  assert.equal(other.displayStatus, "거절됨")
  assert.match(other.booking.failureReason ?? "", /다른 신청이 승인/)
  assert.equal((await slotState(env, slot.slotId, 1)).availability, "BOOKED")
  await assert.rejects(request(env, "usr_c", slot), isCode("SLOT_UNAVAILABLE"))
  await assert.rejects(bookings.approveBooking(env.ctx, "opr_t", b.booking.bookingId), isCode("INVALID_STATE_TRANSITION"))
})

test("1인 가격 승인: 남은 정원 안에서만, 승인 뒤 남은 정원보다 큰 신청은 자동 마감, 작은 신청은 유지", async () => {
  const env = await approvalEnv()
  const s0 = await firstAvailableSlot(env, 2)
  await facilities.setPrices(env.ctx, "opr_t", { slotIds: [s0.slotId], price: KRW(5000), pricingUnit: "PER_PERSON" })
  const slot = await slotState(env, s0.slotId, 2)
  const a = await request(env, "usr_a", slot, 2)
  const b = await request(env, "usr_b", slot, 2)
  const c = await request(env, "usr_c", slot, 3)
  await bookings.approveBooking(env.ctx, "opr_t", a.booking.bookingId)
  assert.equal((await bookings.getBooking(env.ctx, USER("usr_c"), c.booking.bookingId)).booking.status, "REJECTED", "남은 2명 < 3명")
  assert.equal((await bookings.getBooking(env.ctx, USER("usr_b"), b.booking.bookingId)).booking.status, "REQUESTED", "남은 2명 ≥ 2명")
  await bookings.approveBooking(env.ctx, "opr_t", b.booking.bookingId)
  const after = await slotState(env, slot.slotId, 2)
  assert.equal(after.remainingCapacity, 0)
  assert.equal(after.availability, "BOOKED")
  assert.equal(a.booking.facilityAmount.amount, 10000, "1인 5,000 × 2명")
})

test("거절(사유는 이용자에게 보임)·마감 만료: 시작 + 30분이 지나면 승인 불가·EXPIRED, 정리 작업도 같은 결과", async () => {
  const env = await approvalEnv()
  const slot = await firstAvailableSlot(env, 1)
  const slot2 = await firstAvailableSlot(env, 1, 1)
  const a = await request(env, "usr_a", slot)
  const r = await bookings.rejectBooking(env.ctx, "opr_t", a.booking.bookingId, { reason: "그 시간은 단체 대관이 있어요" })
  assert.equal(r.booking.status, "REJECTED")
  assert.equal((await bookings.getBooking(env.ctx, USER("usr_a"), a.booking.bookingId)).booking.failureReason, "그 시간은 단체 대관이 있어요")
  const b = await request(env, "usr_b", slot2)
  clockAt(env, slot2.startsAt, 29)
  assert.equal((await bookings.getBooking(env.ctx, USER("usr_b"), b.booking.bookingId)).displayStatus, "승인 대기", "시작 + 29분은 아직 승인 가능")
  clockAt(env, slot2.startsAt, 31)
  assert.equal((await bookings.getBooking(env.ctx, USER("usr_b"), b.booking.bookingId)).displayStatus, "승인 시간 만료")
  await assert.rejects(bookings.approveBooking(env.ctx, "opr_t", b.booking.bookingId), isCode("INVALID_STATE_TRANSITION"))
  const expired = await bookings.getBooking(env.ctx, USER("usr_b"), b.booking.bookingId)
  assert.equal(expired.booking.status, "EXPIRED")
  assert.equal(expired.displayStatus, "승인 시간 만료")
  // 정리 작업
  const env2 = await approvalEnv()
  const s3 = await firstAvailableSlot(env2, 1)
  const c = await request(env2, "usr_c", s3)
  clockAt(env2, s3.startsAt, 31)
  assert.equal(await bookings.sweepExpiredHolds(env2.ctx), 1)
  assert.equal((await bookings.getBooking(env2.ctx, USER("usr_c"), c.booking.bookingId)).booking.status, "EXPIRED")
})

test("이용자 취소: 승인 대기·확정 모두 시작 30분 전까지, 환불 금액 0. 그 뒤엔 앱 취소 불가(사업자는 시작 전까지), 이용자 일정 변경은 막힘", async () => {
  const env = await approvalEnv()
  const s1 = await firstAvailableSlot(env, 1)
  const s2 = await firstAvailableSlot(env, 1, 1)
  const s3 = await firstAvailableSlot(env, 1, 2)
  const req = await request(env, "usr_a", s1)
  assert.equal(req.cancelQuote?.refundAmount.amount, 0)
  const c1 = await bookings.cancelBooking(env.ctx, USER("usr_a"), req.booking.bookingId, { idempotencyKey: newUuid() })
  assert.equal(c1.booking.status, "CANCELLED")
  assert.equal(c1.cancellations[0]!.expectedRefund.amount, 0)
  assert.equal(c1.refunds.length, 0)
  const conf = await request(env, "usr_a", s2)
  await bookings.approveBooking(env.ctx, "opr_t", conf.booking.bookingId)
  const d = await bookings.getBooking(env.ctx, USER("usr_a"), conf.booking.bookingId)
  assert.equal(d.reschedule.allowed, false, "이용자 일정 변경 대신 취소 후 재신청")
  assert.ok(d.cancelQuote, "확정 후에도 취소 가능")
  clockAt(env, s2.startsAt, -29)
  assert.equal((await bookings.getBooking(env.ctx, USER("usr_a"), conf.booking.bookingId)).cancelQuote, null, "30분 전이 지나면 취소 버튼 없음")
  await assert.rejects(bookings.cancelBooking(env.ctx, USER("usr_a"), conf.booking.bookingId, { idempotencyKey: newUuid() }), isCode("INVALID_STATE_TRANSITION"))
  const byOwner = await bookings.cancelBooking(env.ctx, { kind: "OPERATOR", operatorId: "opr_t" }, conf.booking.bookingId, { reason: "코트 보수", idempotencyKey: newUuid() })
  assert.equal(byOwner.booking.status, "CANCELLED")
  // 노쇼: 확정 예약은 시작 이후 사업자가 이용 확인에서 처리(기존 경로 그대로)
  clockAt(env, s1.startsAt, -120)
  const late = await request(env, "usr_b", s3)
  await bookings.approveBooking(env.ctx, "opr_t", late.booking.bookingId)
  clockAt(env, s3.startsAt, 10)
  const noshow = await bookings.recordUsage(env.ctx, "opr_t", late.booking.bookingId, "NO_SHOW")
  assert.equal(noshow.displayStatus, "노쇼")
})

test("기존 SQLite DB(승인제 이전 상태 제약)는 서버 시작 시 행·인덱스·트리거를 보존한 채 REQUESTED·REJECTED를 허용하도록 바뀐다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ownd-approval-upgrade-"))
  const path = join(dir, "ownd.db")
  const env = await makeEnv({ dbPath: path })
  await bookings.createBooking(env.ctx, "usr_a", { slotId: (await firstAvailableSlot(env, 1)).slotId, partySize: 2, expectedPrice: KRW(20000), sourceExecutionId: null, sourceCandidateId: null, channel: "DIRECT", idempotencyKey: newUuid() })
  await env.repo.close()
  // 승인제 이전 형태로 되돌린 DB를 만든다(테스트 준비)
  const raw = new DatabaseSync(path)
  const sql = (raw.prepare("SELECT sql FROM sqlite_master WHERE name = 'bookings'").get() as { sql: string }).sql
  const deps = raw.prepare("SELECT sql FROM sqlite_master WHERE tbl_name = 'bookings' AND type IN ('index','trigger') AND sql IS NOT NULL").all() as Array<{ sql: string }>
  raw.exec("PRAGMA foreign_keys = OFF; PRAGMA legacy_alter_table = ON; BEGIN")
  raw.exec(sql.replace("CREATE TABLE bookings", "CREATE TABLE bookings_old").replace("'REQUESTED','REJECTED',", ""))
  raw.exec("INSERT INTO bookings_old SELECT * FROM bookings; DROP TABLE bookings; ALTER TABLE bookings_old RENAME TO bookings")
  for (const d of deps) raw.exec(d.sql)
  raw.exec("COMMIT")
  assert.ok(!(raw.prepare("SELECT sql FROM sqlite_master WHERE name = 'bookings'").get() as { sql: string }).sql.includes("REQUESTED"))
  raw.close()
  const backup = join(dir, "before.db")
  copyFileSync(path, backup)
  // 서버 시작(저장소 열기) → 자동 확장
  const repo = new SqliteRepository(path)
  const after = new DatabaseSync(path)
  assert.ok((after.prepare("SELECT sql FROM sqlite_master WHERE name = 'bookings'").get() as { sql: string }).sql.includes("'REQUESTED','REJECTED'"))
  assert.equal((after.prepare("SELECT COUNT(*) AS n FROM bookings").get() as { n: number }).n, 1, "행 보존")
  const depsAfter = after.prepare("SELECT name FROM sqlite_master WHERE tbl_name = 'bookings' AND type IN ('index','trigger') AND sql IS NOT NULL ORDER BY name").all() as Array<{ name: string }>
  assert.deepEqual(depsAfter.map((x) => x.name), [...deps].map((d) => /(?:INDEX|TRIGGER)\s+(?:IF NOT EXISTS\s+)?(\w+)/i.exec(d.sql)![1]).sort(), "인덱스·트리거 보존")
  assert.equal((after.prepare("PRAGMA foreign_key_check").all() as unknown[]).length, 0)
  assert.equal((after.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys, 1)
  after.close()
  await repo.close()
  // 다시 열어도 그대로(재실행 안전)
  await new SqliteRepository(path).close()
})
