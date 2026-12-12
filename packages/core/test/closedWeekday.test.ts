import { test } from "node:test"
import assert from "node:assert/strict"
import { addDays, weekdayOf } from "../src/domain/time.ts"
import * as facilities from "../src/services/facilities.ts"
import { OwndError } from "../src/contract/errors.ts"
import { newUuid } from "../src/contract/ids.ts"
import * as bookings from "../src/services/bookings.ts"
import { book, firstAvailableSlot, makeEnv } from "./helpers.ts"

test("일요일 휴무 변경: 이미 생성한 시간표도 예약 불가, 평일은 유지, 재개 시 복원", async () => {
  const env = await makeEnv()
  try {
    // 현지 일요일을 고정해 UTC 토요일인 슬롯도 포함한다.
    env.ctx.clock.offsetMs = Date.parse("2030-01-01T00:00:00Z") - Date.now()
    const sunday = "2030-01-06"
    assert.equal(weekdayOf(sunday), 0)
    const monday = addDays(sunday, 1)
    await facilities.generateSlots(env.ctx, "opr_t", env.spaceId, {
      fromDate: sunday, toDate: monday, startTimes: ["00:00", "09:00"], durationMinutes: 60,
      price: { amount: 20000, currency: "KRW" },
    })
    const before = await facilities.getSlots(env.ctx, env.facilityId, sunday)
    assert.equal(before.slots.length, 2)
    assert.ok(before.slots.every((s) => s.availability === "AVAILABLE"))
    const f = (await facilities.getFacilityDetail(env.ctx, env.facilityId)).facility
    await facilities.updateFacility(env.ctx, "opr_t", env.facilityId, {
      operatingHours: { ...f.operatingHours, "0": null }, reason: "일요일 휴무",
    })
    const closed = await facilities.getSlots(env.ctx, env.facilityId, sunday)
    assert.equal(closed.slots.length, 2, "시간표를 삭제하지 않는다")
    assert.ok(closed.slots.every((s) => s.availability === "CLOSED" && s.remainingCapacity === 0), "휴무일의 기존 슬롯은 예약할 수 없다")
    const open = await facilities.getSlots(env.ctx, env.facilityId, monday)
    assert.ok(open.slots.every((s) => s.availability === "AVAILABLE"), "다른 요일은 유지한다")
    await facilities.updateFacility(env.ctx, "opr_t", env.facilityId, { operatingHours: f.operatingHours })
    assert.ok((await facilities.getSlots(env.ctx, env.facilityId, sunday)).slots.every((s) => s.availability === "AVAILABLE"))
  } finally {
    env.repo.close()
  }
})

test("휴무 변경 뒤 기존 신청 승인 차단, 확정 예약 보존, 영업 재개 후 승인 가능", async () => {
  const env = await makeEnv()
  try {
    env.ctx.config.bookingFlow = "approval"
    const slot = await firstAvailableSlot(env)
    const other = await firstAvailableSlot(env, 1, 1)
    const pending = await book(env, "usr_a", slot)
    const confirmed = await book(env, "usr_b", other)
    await bookings.approveBooking(env.ctx, "opr_t", confirmed.booking.bookingId)
    const f = (await facilities.getFacilityDetail(env.ctx, env.facilityId)).facility
    await facilities.updateFacility(env.ctx, "opr_t", env.facilityId, {
      operatingHours: { ...f.operatingHours, [String(weekdayOf(addDays(env.today, 1)))]: null },
    })
    await assert.rejects(bookings.approveBooking(env.ctx, "opr_t", pending.booking.bookingId), (e: unknown) =>
      e instanceof OwndError && e.code === "SLOT_UNAVAILABLE")
    assert.equal((await bookings.getBooking(env.ctx, { kind: "USER", userId: "usr_a" }, pending.booking.bookingId)).booking.status, "REQUESTED")
    assert.equal((await bookings.getBooking(env.ctx, { kind: "USER", userId: "usr_b" }, confirmed.booking.bookingId)).booking.status, "CONFIRMED")
    assert.equal((await bookings.approveBooking(env.ctx, "opr_t", confirmed.booking.bookingId)).booking.status, "CONFIRMED", "이미 확정된 예약의 멱등 응답 보존")
    await facilities.updateFacility(env.ctx, "opr_t", env.facilityId, { operatingHours: f.operatingHours })
    assert.equal((await bookings.approveBooking(env.ctx, "opr_t", pending.booking.bookingId)).booking.status, "CONFIRMED")
  } finally {
    env.repo.close()
  }
})

test("휴무일로 일정 변경은 차단하고 기존 확정 예약과 정상 영업일 변경은 유지", async () => {
  const env = await makeEnv()
  try {
    env.ctx.config.bookingFlow = "approval"
    const original = await firstAvailableSlot(env, 1)
    const closedTarget = await firstAvailableSlot(env, 2)
    const openTarget = await firstAvailableSlot(env, 3)
    const pending = await book(env, "usr_a", original)
    const id = pending.booking.bookingId
    await bookings.approveBooking(env.ctx, "opr_t", id)
    const f = (await facilities.getFacilityDetail(env.ctx, env.facilityId)).facility
    await facilities.updateFacility(env.ctx, "opr_t", env.facilityId, {
      operatingHours: { ...f.operatingHours, [String(weekdayOf(addDays(env.today, 2)))]: null },
    })
    await assert.rejects(bookings.rescheduleBooking(env.ctx, { kind: "OPERATOR", operatorId: "opr_t" }, id, {
      toSlotId: closedTarget.slotId, expectedPrice: closedTarget.currentPrice!, idempotencyKey: newUuid(),
    }), (e: unknown) => e instanceof OwndError && e.code === "SLOT_UNAVAILABLE" && e.details?.availability === "CLOSED")
    assert.equal((await bookings.getBooking(env.ctx, { kind: "USER", userId: "usr_a" }, id)).booking.slotId, original.slotId)
    const moved = await bookings.rescheduleBooking(env.ctx, { kind: "OPERATOR", operatorId: "opr_t" }, id, {
      toSlotId: openTarget.slotId, expectedPrice: openTarget.currentPrice!, idempotencyKey: newUuid(),
    })
    assert.equal(moved.booking.slotId, openTarget.slotId)
    assert.equal(moved.booking.status, "CONFIRMED")
  } finally {
    env.repo.close()
  }
})

for (const flow of ["approval", "payment"] as const) {
  test(`${flow}: 휴무 변경 전 조회한 슬롯으로 직접 예약 요청해도 거절`, async () => {
    const env = await makeEnv()
    try {
      env.ctx.config.bookingFlow = flow
      const slot = await firstAvailableSlot(env)
      const day = addDays(env.today, 1)
      const f = (await facilities.getFacilityDetail(env.ctx, env.facilityId)).facility
      await facilities.updateFacility(env.ctx, "opr_t", env.facilityId, {
        operatingHours: { ...f.operatingHours, [String(weekdayOf(day))]: null },
      })
      await assert.rejects(book(env, "usr_a", slot), (e: unknown) =>
        e instanceof OwndError && e.code === "SLOT_UNAVAILABLE" && e.details?.availability === "CLOSED")
      assert.equal(await env.repo.read((s) => s.count("bookings", {})), 0)
      assert.equal(await env.repo.read((s) => s.count("payments", {})), 0)
      const openSlot = await firstAvailableSlot(env, 2)
      const accepted = await book(env, "usr_a", openSlot)
      assert.equal(accepted.booking.status, flow === "approval" ? "REQUESTED" : "PENDING_PAYMENT")
    } finally {
      env.repo.close()
    }
  })
}
