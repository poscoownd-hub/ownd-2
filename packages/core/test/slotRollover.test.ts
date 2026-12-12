import assert from "node:assert/strict"
import { test } from "node:test"
import { runAdminOp } from "../../../server/src/adminOps.ts"
import { getSlots, generateSlots, blockSlot, ownerSlots } from "../src/services/facilities.ts"
import { approveBooking } from "../src/services/bookings.ts"
import { OwndError } from "../src/contract/errors.ts"
import { book, makeEnv } from "./helpers.ts"

const op = "extend-slot-calendar"

async function setup() {
  const env = await makeEnv()
  const { ctx, repo, facilityId, spaceId } = env
  // 2026-12-30 00:30 KST: the facility date already differs from UTC.
  ctx.clock.offsetMs = Date.parse("2026-12-29T15:30:00Z") - Date.now()
  const hours = { open: "08:00", close: "21:30" }
  await repo.tx(async (s) => {
    await s.update("facilities", { facilityId }, { status: "ACTIVE", operatingHours: { "0": null, "1": hours, "2": hours, "3": hours, "4": hours, "5": hours, "6": null } })
  })
  const rule = { facilityId, spaceId, startTimes: ["08:00", "09:00", "21:00"], durationMinutes: 60, priceKrw: 4000, pricingUnit: "PER_PERSON" }
  const deps = { ctx, env: { OWND_ADMIN_OPS: op, OWND_SLOT_ROLLOVER_RULES: JSON.stringify([rule]) } }
  return { ...env, rule, deps }
}

test("관리 작업이 시설 현지 날짜부터 다음 달 말까지 채우고, 다시 실행해도 기존 예약 시간표를 보존한다", async () => {
  const { ctx, repo, facilityId, spaceId, deps } = await setup()
  const initial = { fromDate: "2026-12-31", toDate: "2026-12-31", startTimes: ["08:00", "09:00"], durationMinutes: 60, price: { amount: 12300, currency: "KRW" as const } }
  const before = (await generateSlots(ctx, "opr_t", spaceId, initial)).created
  await blockSlot(ctx, "opr_t", before[0]!.slotId, "시설 점검")
  await repo.tx(async (s) => { await s.update("slots", { slotId: before[1]!.slotId }, { status: "CLOSED" }) })
  const version = await repo.syncVersion()
  const preview = await runAdminOp({ op, dryRun: true }, deps)
  assert.equal(preview.ok, true, JSON.stringify(preview))
  assert.deepEqual(preview.ok && preview.result, { dryRun: true, results: [{ facilityId, spaceId, count: 44, inactive: false }] })
  assert.equal(await repo.syncVersion(), version)
  assert.equal((await getSlots(ctx, facilityId, "2027-01-01")).slots.length, 0)
  const run = await runAdminOp({ op }, deps)
  assert.equal(run.ok, true, JSON.stringify(run))
  const existing = (await getSlots(ctx, facilityId, "2026-12-31")).slots
  assert.deepEqual(existing.map(s => [s.slotId, s.availability, s.currentPrice?.amount]), [[before[0]!.slotId, "BLOCKED", 12300]])
  assert.equal((await getSlots(ctx, facilityId, "2026-12-30")).slots.length, 2)
  assert.equal((await getSlots(ctx, facilityId, "2026-12-29")).slots.length, 0)
  const crossYear = (await getSlots(ctx, facilityId, "2027-01-01")).slots
  assert.deepEqual(crossYear.map(s => [s.availability, s.currentPrice?.amount, s.pricingUnit]), [["AVAILABLE", 4000, "PER_PERSON"], ["AVAILABLE", 4000, "PER_PERSON"]])
  assert.equal((await getSlots(ctx, facilityId, "2027-01-02")).slots.length, 0)
  assert.equal((await getSlots(ctx, facilityId, "2027-01-29")).slots.length, 2)
  assert.equal((await getSlots(ctx, facilityId, "2027-02-01")).slots.length, 0)
  const again = await runAdminOp({ op }, deps)
  assert.equal(again.ok, true, JSON.stringify(again))
  assert.deepEqual((await getSlots(ctx, facilityId, "2027-01-01")).slots, crossYear)
  ctx.clock.offsetMs = Date.parse("2026-12-31T15:30:00Z") - Date.now()
  const january = await runAdminOp({ op }, deps)
  assert.equal(january.ok, true, JSON.stringify(january))
  assert.equal((await getSlots(ctx, facilityId, "2027-02-26")).slots.length, 2)
})

test("시작한 반복 슬롯은 새 예약이 막히고 사장님은 시간표와 확정 예약 기록을 조회할 수 있다", async () => {
  const env = await setup()
  const { ctx, repo, facilityId, spaceId, deps } = env
  ctx.config.bookingFlow = "approval"
  const run = await runAdminOp({ op }, deps)
  assert.equal(run.ok, true, JSON.stringify(run))
  const date = "2026-12-30"
  const [reserved, unreserved] = (await getSlots(ctx, facilityId, date)).slots
  assert.ok(reserved && unreserved)
  const booking = (await book(env, "usr_a", reserved)).booking
  await approveBooking(ctx, "opr_t", booking.bookingId)
  ctx.clock.offsetMs = Date.parse(unreserved.startsAt) + 1000 - Date.now()
  const [past] = (await getSlots(ctx, facilityId, date)).slots.filter(s => s.slotId === unreserved.slotId)
  assert.equal(past?.availability, "PAST")
  assert.equal(past?.remainingCapacity, 0)
  await assert.rejects(book(env, "usr_b", unreserved), (error: unknown) => error instanceof OwndError && error.code === "SLOT_UNAVAILABLE")
  const history = await ownerSlots(ctx, "opr_t", facilityId, { from: date, to: date, spaceId })
  assert.equal(history.find(s => s.slotId === unreserved.slotId)?.availability, "PAST")
  assert.equal(history.find(s => s.slotId === reserved.slotId)?.booking?.bookingId, booking.bookingId)
  assert.equal((await repo.read(s => s.get("bookings", { bookingId: booking.bookingId })))?.status, "CONFIRMED")
})

test("반복 시간표는 환경 설정의 대상만 사용하며 비활성 시설이나 공간은 건너뛴다", async () => {
  const { ctx, repo, facilityId, spaceId, deps, rule } = await setup()
  const read = async () => (await getSlots(ctx, facilityId, "2027-01-01")).slots.length
  const disabled = await runAdminOp({ op }, { ...deps, env: {} })
  assert.equal(disabled.ok, false)
  assert.equal(!disabled.ok && disabled.error.code, "FORBIDDEN")
  const noRules = await runAdminOp({ op, rules: [rule] }, { ...deps, env: { OWND_ADMIN_OPS: op } })
  assert.equal(noRules.ok, false)
  const invalid = await runAdminOp({ op }, { ...deps, env: { ...deps.env, OWND_SLOT_ROLLOVER_RULES: JSON.stringify([rule, { ...rule, spaceId: "spc_missing", priceKrw: -1 }]) } })
  assert.equal(invalid.ok, false)
  assert.equal(await read(), 0)
  await repo.tx(async (s) => { await s.update("spaces", { spaceId }, { status: "INACTIVE" }) })
  assert.equal((await runAdminOp({ op }, deps)).ok, true)
  assert.equal(await read(), 0)
  await repo.tx(async (s) => {
    await s.update("spaces", { spaceId }, { status: "ACTIVE" })
    await s.update("facilities", { facilityId }, { status: "SUSPENDED" })
  })
  assert.equal((await runAdminOp({ op }, deps)).ok, true)
  assert.equal(await repo.read(async s => (await s.find("slots", { spaceId, startsAt: { gte: "2027-01-01T00:00:00Z" } })).length), 0)
})
