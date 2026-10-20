// v7 D14 정원 공유: 1인 가격 슬롯은 정원까지 여러 팀, 1회 대관가 슬롯은 한 팀. 서비스 + DB(트리거/v6 인덱스) 이중 방어, 마이그레이션 007 검토 파일
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createHash } from "node:crypto"
import { OwndError } from "../src/contract/errors.ts"
import { newId, newUuid } from "../src/contract/ids.ts"
import { ConstraintViolationError } from "../src/ports/repository.ts"
import { SqliteRepository } from "../src/adapters/sqlite/sqliteRepository.ts"
import { SQLITE_BOOKING_EXCLUSIVE_V6 } from "../src/adapters/sqlite/schema.ts"
import { REVIEWED_MIGRATIONS, ADDITIVE_MIGRATIONS, readReviewedMigration } from "../src/adapters/postgres/migrations.ts"
import { slotOccupancy } from "../src/domain/availability.ts"
import * as bookings from "../src/services/bookings.ts"
import * as facilities from "../src/services/facilities.ts"
import * as search from "../src/services/search.ts"
import { addDays } from "../src/domain/time.ts"
import { firstAvailableSlot, makeEnv, session, type TestEnv } from "./helpers.ts"

const isCode = (code: string, check?: (e: OwndError) => boolean) => (e: unknown) => e instanceof OwndError && e.code === code && (!check || check(e))
const USER = (userId: string) => ({ kind: "USER" as const, userId })
const KRW = (amount: number) => ({ amount, currency: "KRW" as const })

async function sharedSlot(env: TestEnv, day = 3, index = 0, price = 10000) {
  const s = await firstAvailableSlot(env, day, index)
  await facilities.setPrices(env.ctx, "opr_t", { slotIds: [s.slotId], price: KRW(price), pricingUnit: "PER_PERSON" })
  return s
}
const bookParty = (env: TestEnv, userId: string, slotId: string, partySize: number, price = 10000) =>
  bookings.createBooking(env.ctx, userId, { slotId, partySize, expectedPrice: KRW(price), sourceExecutionId: null, sourceCandidateId: null, channel: "DIRECT", idempotencyKey: newUuid() })
async function payParty(env: TestEnv, userId: string, bookingId: string) {
  const pay = await bookings.startPayment(env.ctx, userId, bookingId, { method: "카드 간편결제", idempotencyKey: newUuid() })
  await env.pg.decide(pay.payment.pgReference!, "APPROVED")
}
const viewOf = async (env: TestEnv, slotId: string, day = 3) => (await facilities.getSlots(env.ctx, env.facilityId, addDays(env.today, day))).slots.find((x) => x.slotId === slotId)!

test("규칙: 1인 가격 슬롯은 정원까지 남은 인원으로, 1회 대관가 예약이 끼면 단독 규칙", () => {
  const now = new Date("2026-10-10T00:00:00Z")
  const base = { slot: { status: "OPEN" as const, startsAt: "2026-10-12T00:00:00Z", capacity: 8 }, spaceActive: true, facilityActive: true, hasPrice: true, now }
  const hold = { status: "PENDING_PAYMENT" as const, holdExpiresAt: "2026-10-10T00:05:00Z" }
  const ok = { status: "CONFIRMED" as const, holdExpiresAt: null }
  assert.deepEqual(slotOccupancy({ ...base, sharedPrice: true, bookings: [{ ...ok, partySize: 3, shared: true }] }), { availability: "AVAILABLE", remainingCapacity: 5, occupiedPartySize: 3, shared: true })
  assert.equal(slotOccupancy({ ...base, sharedPrice: true, bookings: [{ ...ok, partySize: 3, shared: true }, { ...hold, partySize: 5, shared: true }] }).availability, "HELD", "결제 대기로 가득 참")
  assert.equal(slotOccupancy({ ...base, sharedPrice: true, bookings: [{ ...ok, partySize: 8, shared: true }] }).availability, "BOOKED")
  // 만료된 결제 대기는 세지 않는다
  assert.equal(slotOccupancy({ ...base, sharedPrice: true, bookings: [{ status: "PENDING_PAYMENT", holdExpiresAt: "2026-10-09T23:00:00Z", partySize: 8, shared: true }] }).remainingCapacity, 8)
  // 1회 대관가 예약이 있으면(가격 단위를 나중에 1인으로 바꾼 경우) 단독 규칙 → 더 받지 않음
  assert.deepEqual(slotOccupancy({ ...base, sharedPrice: true, bookings: [{ ...ok, partySize: 2, shared: false }] }).availability, "BOOKED")
  // 1회 대관가 슬롯: 기존과 같음
  assert.equal(slotOccupancy({ ...base, sharedPrice: false, bookings: [{ ...hold, partySize: 1, shared: false }] }).availability, "HELD")
  assert.equal(slotOccupancy({ ...base, sharedPrice: false, bookings: [] }).remainingCapacity, 8)
})

test("정원 공유: 여러 팀이 정원(4)까지 결제 대기·확정, 넘으면 CAPACITY_EXCEEDED, 가득 차면 BOOKED, 취소하면 자리 복원", async () => {
  const env = await makeEnv()
  const s = await sharedSlot(env)
  const a = await bookParty(env, "usr_a", s.slotId, 2)
  assert.equal(a.booking.facilityAmount.amount, 20000)
  let v = await viewOf(env, s.slotId)
  assert.equal(v.availability, "AVAILABLE")
  assert.equal(v.remainingCapacity, 2)
  await assert.rejects(bookParty(env, "usr_b", s.slotId, 3), isCode("CAPACITY_EXCEEDED", (e) => e.details?.remainingCapacity === 2))
  const b = await bookParty(env, "usr_b", s.slotId, 2)
  v = await viewOf(env, s.slotId)
  assert.equal(v.remainingCapacity, 0)
  assert.equal(v.availability, "HELD", "결제 대기 포함 가득 참")
  await payParty(env, "usr_a", a.booking.bookingId)
  await payParty(env, "usr_b", b.booking.bookingId)
  assert.equal((await viewOf(env, s.slotId)).availability, "BOOKED")
  await assert.rejects(bookParty(env, "usr_a", s.slotId, 1), isCode("SLOT_UNAVAILABLE"))
  await bookings.cancelBooking(env.ctx, USER("usr_b"), b.booking.bookingId, { idempotencyKey: newUuid() })
  v = await viewOf(env, s.slotId)
  assert.equal(v.availability, "AVAILABLE")
  assert.equal(v.remainingCapacity, 2)
  // 사장님 시간표: 모든 팀
  const owner = await facilities.ownerSlots(env.ctx, "opr_t", env.facilityId, { from: addDays(env.today, 3), to: addDays(env.today, 3) })
  assert.equal(owner.find((x) => x.slotId === s.slotId)!.parties.length, 1)
})

test("결제 대기 만료는 자리를 돌려준다; 1회 대관가 슬롯은 여전히 한 팀", async () => {
  const env = await makeEnv()
  const s = await sharedSlot(env)
  await bookParty(env, "usr_a", s.slotId, 4)
  await assert.rejects(bookParty(env, "usr_b", s.slotId, 1), isCode("SLOT_UNAVAILABLE"))
  env.ctx.clock.offsetMs = 11 * 60000
  const b = await bookParty(env, "usr_b", s.slotId, 4)
  assert.equal(b.booking.status, "PENDING_PAYMENT")
  const exclusive = await firstAvailableSlot(env, 3, 1)
  await bookings.createBooking(env.ctx, "usr_a", { slotId: exclusive.slotId, partySize: 1, expectedPrice: exclusive.currentPrice!, sourceExecutionId: null, sourceCandidateId: null, channel: "DIRECT", idempotencyKey: newUuid() })
  await assert.rejects(
    bookings.createBooking(env.ctx, "usr_b", { slotId: exclusive.slotId, partySize: 1, expectedPrice: exclusive.currentPrice!, sourceExecutionId: null, sourceCandidateId: null, channel: "DIRECT", idempotencyKey: newUuid() }),
    isCode("SLOT_UNAVAILABLE"),
  )
})

test("일정 변경: 1인 가격 슬롯으로 옮길 때 남은 인원 확인, 원래 슬롯 자리 복원; 검색 인원 조건은 남은 인원 기준", async () => {
  const env = await makeEnv()
  const from = await sharedSlot(env, 3, 0)
  const to = await sharedSlot(env, 3, 1)
  const mine = await bookParty(env, "usr_a", from.slotId, 2)
  await payParty(env, "usr_a", mine.booking.bookingId)
  await bookParty(env, "usr_b", to.slotId, 3) // 남은 1명
  await assert.rejects(bookings.rescheduleBooking(env.ctx, USER("usr_a"), mine.booking.bookingId, { toSlotId: to.slotId, expectedPrice: KRW(10000), idempotencyKey: newUuid() }), isCode("CAPACITY_EXCEEDED"))
  const other = await sharedSlot(env, 3, 2)
  const moved = await bookings.rescheduleBooking(env.ctx, USER("usr_a"), mine.booking.bookingId, { toSlotId: other.slotId, expectedPrice: KRW(10000), idempotencyKey: newUuid() })
  assert.equal(moved.booking.slotId, other.slotId)
  assert.equal((await viewOf(env, from.slotId)).remainingCapacity, 4)
  assert.equal((await viewOf(env, other.slotId)).remainingCapacity, 2)
  // 검색: 3명 조건이면 남은 2명인 슬롯은 후보 근거에서 빠진다(시설 자체는 다른 슬롯으로 남을 수 있음)
  const sid = await session(env, "usr_b")
  const conv = await search.createConversation(env.ctx, "usr_b", sid)
  const t = await search.postTurn(env.ctx, "usr_b", conv.conversationId, { sessionId: sid, text: "3명 테니스", idempotencyKey: newUuid() })
  for (const c of t.execution?.candidates ?? []) assert.notEqual(c.slotId, other.slotId)
})

test("DB 최종 방어(v7 트리거): 서비스를 건너뛴 직접 삽입도 정원 초과·단독 섞임을 거절", async () => {
  const env = await makeEnv()
  const s = await sharedSlot(env)
  const first = await bookParty(env, "usr_a", s.slotId, 3)
  const raw = (over: Partial<typeof first.booking>) => env.repo.tx((st) => st.insert("bookings", { ...first.booking, bookingId: newId("booking"), userId: "usr_b", idempotencyKey: newUuid(), ...over }))
  await assert.rejects(raw({ partySize: 2 }), (e: unknown) => e instanceof ConstraintViolationError && e.kind === "CHECK" && e.constraint === "bookings_slot_capacity_check")
  await raw({ partySize: 1 }) // 정원 딱 맞음
  // 1회 대관가 가격 버전으로 같은 슬롯에 넣으면 단독 충돌
  const exclusivePrice = (await firstAvailableSlot(env, 3, 1)).priceId!
  await assert.rejects(raw({ partySize: 1, priceId: exclusivePrice }), (e: unknown) => e instanceof ConstraintViolationError && e.kind === "UNIQUE" && e.constraint === "bookings_slot_occupying_uq")
  assert.equal(env.repo.bookingOccupancyMode(), "v7-shared")
})

test("기존 DB(v6 부분 유일 인덱스)는 자동으로 바뀌지 않고, 1인 가격 두 번째 팀은 안전하게 거절(SHARED_CAPACITY_NOT_ENABLED) → 명시 전환 후 허용", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ownd-v6db-"))
  const path = join(dir, "ownd.db")
  // 기존 사용자 DB 흉내: 새 DB를 만든 뒤 v7 트리거를 지우고 v6 인덱스만 남기며 기록도 지운다(v6 때 만든 DB와 같은 상태)
  await new SqliteRepository(path).close()
  const raw = new DatabaseSync(path)
  raw.exec("DROP TRIGGER bookings_slot_occupancy_insert; DROP TRIGGER bookings_slot_occupancy_update; DELETE FROM schema_meta WHERE key = 'booking_occupancy';")
  raw.exec(SQLITE_BOOKING_EXCLUSIVE_V6)
  raw.close()
  const reopened = new SqliteRepository(path)
  assert.equal(reopened.bookingOccupancyMode(), "v6-exclusive", "다시 열어도 그대로(자동 변경 없음)")
  assert.equal((reopened.rawQuery("SELECT COUNT(*) AS n FROM schema_meta WHERE key = 'booking_occupancy'")[0] as { n: number }).n, 0, "기존 DB에 기록도 쓰지 않음")
  assert.throws(() => reopened.setBookingOccupancy("exclusive-trigger"), /되돌릴 것이 없어요/)
  await reopened.close()
  const env = await makeEnv({ dbPath: path })
  const s = await sharedSlot(env)
  await bookParty(env, "usr_a", s.slotId, 1)
  await assert.rejects(bookParty(env, "usr_b", s.slotId, 1), isCode("DUPLICATE_BOOKING", (e) => e.details?.reason === "SHARED_CAPACITY_NOT_ENABLED"))
  env.repo.setBookingOccupancy("v7-shared")
  await bookParty(env, "usr_b", s.slotId, 1)
})

test("되돌리기는 이용 완료·노쇼로 남은 여러 팀 기록이 있어도 언제나 가능: 새 예약만 한 팀, 이미 들어온 팀의 결제 확정·이용 완료는 계속, 다시 켜면 정원 공유", async () => {
  const env = await makeEnv()
  const past = await sharedSlot(env, 1, 0)
  const live = await sharedSlot(env, 3, 0)
  // 지난 슬롯: 두 팀 모두 이용 완료(COMPLETED) — 취소·이동할 수 없는 기록
  const p1 = await bookParty(env, "usr_a", past.slotId, 1)
  const p2 = await bookParty(env, "usr_b", past.slotId, 1)
  await payParty(env, "usr_a", p1.booking.bookingId)
  await payParty(env, "usr_b", p2.booking.bookingId)
  // 다가오는 슬롯: 한 팀 확정, 한 팀 결제 대기
  const l1 = await bookParty(env, "usr_a", live.slotId, 1)
  await payParty(env, "usr_a", l1.booking.bookingId)
  const l2 = await bookParty(env, "usr_b", live.slotId, 1)
  env.ctx.clock.offsetMs = Date.parse(past.startsAt) - Date.now() + 5 * 60000
  await bookings.recordUsage(env.ctx, "opr_t", p1.booking.bookingId, "COMPLETED")
  await bookings.recordUsage(env.ctx, "opr_t", p2.booking.bookingId, "COMPLETED")
  env.ctx.clock.offsetMs = 0
  const r = env.repo.setBookingOccupancy("exclusive-trigger")
  assert.equal(r.multiPartySlots, 2, "여러 팀 슬롯 2개가 있어도 되돌림")
  assert.equal(env.repo.bookingOccupancyMode(), "exclusive-trigger")
  // 이미 들어온 결제 대기 팀은 결제 확정까지 간다
  await payParty(env, "usr_b", l2.booking.bookingId)
  assert.equal((await bookings.getBooking(env.ctx, USER("usr_b"), l2.booking.bookingId)).booking.status, "CONFIRMED")
  // 새 팀은 한 팀 규칙(DB) — 서비스를 건너뛴 직접 삽입도 거절
  const other = await sharedSlot(env, 3, 1)
  await bookParty(env, "usr_a", other.slotId, 1)
  await assert.rejects(bookParty(env, "usr_b", other.slotId, 1), isCode("DUPLICATE_BOOKING", (e) => e.details?.reason === "SHARED_CAPACITY_NOT_ENABLED"))
  await assert.rejects(env.repo.tx((st) => st.insert("bookings", { ...l1.booking, bookingId: newId("booking"), idempotencyKey: newUuid(), userId: "usr_b" })), (e: unknown) => e instanceof ConstraintViolationError && e.kind === "UNIQUE")
  // 다시 정원 공유
  env.repo.setBookingOccupancy("v7-shared")
  await bookParty(env, "usr_b", other.slotId, 1)
})

test("마이그레이션 007: 검토형(추가형 목록 밖)·SHA-256 고정, 트리거를 만든 뒤 인덱스 삭제, 되돌리기는 인덱스 대신 단독 트리거(언제나 가능)", async () => {
  assert.ok(!(ADDITIVE_MIGRATIONS as readonly string[]).includes("007_shared_capacity.sql"))
  const dir = new URL("../src/adapters/postgres/migrations/", import.meta.url)
  for (const [name, sha] of Object.entries(REVIEWED_MIGRATIONS)) {
    const sql = readFileSync(new URL(name, dir), "utf8")
    assert.equal(createHash("sha256").update(sql).digest("hex"), sha, name)
    assert.match(sql, /^BEGIN;$/m)
    assert.match(sql, /^COMMIT;$/m)
    assert.match(sql, /lock_timeout = '5s'/)
    assert.doesNotMatch(sql, /^\s*(DELETE|UPDATE|TRUNCATE|INSERT)\b/im, "행을 바꾸는 문장 없음")
  }
  const up = await readReviewedMigration("007_shared_capacity.sql", REVIEWED_MIGRATIONS["007_shared_capacity.sql"])
  assert.ok(up.indexOf("CREATE TRIGGER bookings_slot_occupancy_trg") < up.indexOf("DROP INDEX IF EXISTS bookings_slot_occupying_uq"), "보호 공백 없음")
  assert.match(up, /FOR UPDATE/)
  assert.match(up, /CONSTRAINT = 'bookings_slot_occupying_uq'/)
  const down = readFileSync(new URL("007_shared_capacity_rollback.sql", dir), "utf8")
  assert.doesNotMatch(down, /CREATE UNIQUE INDEX/, "여러 팀 기록이 있으면 만들 수 없는 인덱스로 되돌리지 않음")
  assert.doesNotMatch(down, /ROLLBACK_BLOCKED/)
  assert.match(down, /OLD\.slot_id = NEW\.slot_id AND OLD\.status IN/, "이미 들어온 예약의 상태 변경 허용")
  assert.match(down, /ownd-occupancy:exclusive-trigger/)
  assert.match(up, /ownd-occupancy:v7-shared/)
  await assert.rejects(readReviewedMigration("007_shared_capacity.sql", "0".repeat(64)), isCode("VALIDATION_FAILED"))
  // 신규 DB 스키마도 v7
  const fresh = readFileSync(new URL("../src/adapters/postgres/schema.sql", import.meta.url), "utf8")
  assert.doesNotMatch(fresh, /CREATE UNIQUE INDEX bookings_slot_occupying_uq/)
  assert.ok(fresh.indexOf("CREATE TABLE slot_price_units") < fresh.indexOf("CREATE TRIGGER bookings_slot_occupancy_trg"))
})

test("사장님 시간표: 만료됐지만 아직 정리되지 않은 결제 대기는 팀·대표 예약에 나오지 않는다(가용성과 같은 기준)", async () => {
  const env = await makeEnv()
  const shared = await sharedSlot(env)
  const keep = await bookParty(env, "usr_a", shared.slotId, 2)
  await payParty(env, "usr_a", keep.booking.bookingId)
  await bookParty(env, "usr_b", shared.slotId, 2) // 결제 대기 → 만료 예정
  const solo = await firstAvailableSlot(env, 3, 1)
  await bookings.createBooking(env.ctx, "usr_b", { slotId: solo.slotId, partySize: 1, expectedPrice: solo.currentPrice!, sourceExecutionId: null, sourceCandidateId: null, channel: "DIRECT", idempotencyKey: newUuid() })
  env.ctx.clock.offsetMs = 11 * 60000 // 결제 대기 10분 지남(정리 전)
  const day = addDays(env.today, 3)
  const rows = await facilities.ownerSlots(env.ctx, "opr_t", env.facilityId, { from: day, to: day })
  const s1 = rows.find((x) => x.slotId === shared.slotId)!
  assert.equal(s1.parties.length, 1, "만료된 팀 제외")
  assert.equal(s1.occupiedPartySize, 2)
  assert.equal(s1.remainingCapacity, 2)
  const s2 = rows.find((x) => x.slotId === solo.slotId)!
  assert.equal(s2.availability, "AVAILABLE")
  assert.equal(s2.booking, null, "빈 슬롯으로 보여 가격 변경·차단 시트가 열린다")
  assert.equal(s2.parties.length, 0)
})
