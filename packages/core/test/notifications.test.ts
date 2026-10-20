// (v9) 앱 알림: 예약·문의 상태 변경과 같은 트랜잭션에서 받은 알림함에 쌓이고, 받는 사람만 읽고 읽음 표시한다.
import { test } from "node:test"
import assert from "node:assert/strict"
import { OwndError } from "../src/contract/errors.ts"
import { newUuid } from "../src/contract/ids.ts"
import { SCHEMA_VERSION } from "../src/contract/enums.ts"
import * as bookings from "../src/services/bookings.ts"
import * as inquiries from "../src/services/inquiries.ts"
import * as notifications from "../src/services/notifications.ts"
import { firstAvailableSlot, makeEnv, type TestEnv } from "./helpers.ts"

const USER = (userId: string) => ({ kind: "USER" as const, userId })
const OP = (operatorId: string) => ({ kind: "OPERATOR" as const, operatorId })
const isCode = (code: string) => (e: unknown) => e instanceof OwndError && e.code === code

async function approvalEnv(): Promise<TestEnv> {
  const env = await makeEnv()
  env.ctx.config.bookingFlow = "approval"
  // 같은 밀리초에 만든 알림의 순서가 흔들리지 않도록 시계 호출마다 1ms씩 흐르게 한다
  const clock = env.ctx.clock
  const real = clock.now.bind(clock)
  let n = 0
  clock.now = () => new Date(real().getTime() + n++)
  const at = env.ctx.clock.now().toISOString()
  await env.repo.tx(async (s) => {
    await s.insert("operators", { operatorId: "opr_other", displayName: "다른 사장님", status: "ACTIVE", createdAt: at, updatedAt: at, createdBy: "test", schemaVersion: SCHEMA_VERSION })
  })
  return env
}

function request(env: TestEnv, userId: string, slot: { slotId: string; currentPrice: { amount: number; currency: "KRW" } | null }) {
  return bookings.createBooking(env.ctx, userId, { slotId: slot.slotId, partySize: 2, expectedPrice: slot.currentPrice!, sourceExecutionId: null, sourceCandidateId: null, channel: "DIRECT", idempotencyKey: newUuid() })
}

const list = (env: TestEnv, v: Parameters<typeof notifications.listNotifications>[1]) => notifications.listNotifications(env.ctx, v)

test("신청 → 사장님 알림, 승인 → 신청자 확정 알림 + 같은 시간 다른 신청자 마감 알림. 권한 없는 승인은 알림을 남기지 않는다", async () => {
  const env = await approvalEnv()
  const slot = await firstAvailableSlot(env, 1)
  const a = await request(env, "usr_a", slot)
  const b = await request(env, "usr_b", slot)
  let op = await list(env, OP("opr_t"))
  assert.equal(op.unreadCount, 2)
  assert.deepEqual(op.items.map((n) => n.kind), ["BOOKING_REQUESTED", "BOOKING_REQUESTED"])
  assert.equal(op.items[0]!.recipientType, "OPERATOR")
  assert.ok(op.items.some((n) => n.bookingId === a.booking.bookingId))
  assert.match(op.items[0]!.body, /○○ · \d+월 \d+일\([일월화수목금토]\) \d\d:\d\d · 2명/)
  assert.equal((await list(env, OP("opr_other"))).items.length, 0, "멤버십 없는 사업자는 받지 않음")
  assert.equal((await list(env, USER("usr_a"))).items.length, 0, "신청자 본인에게는 신청 알림 없음")

  await assert.rejects(bookings.approveBooking(env.ctx, "opr_other", a.booking.bookingId), isCode("FORBIDDEN"))
  assert.equal((await list(env, USER("usr_a"))).items.length, 0, "실패한 승인은 롤백")

  await bookings.approveBooking(env.ctx, "opr_t", a.booking.bookingId)
  const ua = await list(env, USER("usr_a"))
  assert.equal(ua.unreadCount, 1)
  assert.equal(ua.items[0]!.kind, "BOOKING_APPROVED")
  assert.equal(ua.items[0]!.title, "예약이 확정됐어요")
  assert.match(ua.items[0]!.body, /^테스트 테니스장 · /)
  const ub = await list(env, USER("usr_b"))
  assert.equal(ub.items[0]!.kind, "BOOKING_REJECTED")
  assert.equal(ub.items[0]!.bookingId, b.booking.bookingId)
  assert.match(ub.items[0]!.body, /다른 신청이 승인되어 마감됐어요/)
  // 같은 승인 재요청(멱등)은 알림을 다시 만들지 않는다
  await bookings.approveBooking(env.ctx, "opr_t", a.booking.bookingId)
  assert.equal((await list(env, USER("usr_a"))).items.length, 1)
  op = await list(env, OP("opr_t"))
  assert.equal(op.items.length, 2, "사장님 본인 행동은 사장님에게 알리지 않음")
})

test("거절 사유·승인 마감 만료(정리 작업)·취소(양쪽)가 상대에게 알림으로 간다", async () => {
  const env = await approvalEnv()
  const s1 = await firstAvailableSlot(env, 1)
  const s2 = await firstAvailableSlot(env, 1, 1)
  const s3 = await firstAvailableSlot(env, 1, 2)
  const s4 = await firstAvailableSlot(env, 1, 3)
  const r = await request(env, "usr_a", s1)
  await bookings.rejectBooking(env.ctx, "opr_t", r.booking.bookingId, { reason: "단체 대관이 있어요" })
  let ua = await list(env, USER("usr_a"))
  assert.equal(ua.items[0]!.kind, "BOOKING_REJECTED")
  assert.match(ua.items[0]!.body, /단체 대관이 있어요$/)

  const c = await request(env, "usr_a", s2)
  await bookings.cancelBooking(env.ctx, USER("usr_a"), c.booking.bookingId, { idempotencyKey: newUuid() })
  const op = await list(env, OP("opr_t"))
  assert.equal(op.items[0]!.kind, "BOOKING_CANCELLED")
  assert.equal(op.items[0]!.title, "이용자가 예약을 취소했어요")

  const d = await request(env, "usr_b", s3)
  await bookings.approveBooking(env.ctx, "opr_t", d.booking.bookingId)
  await bookings.cancelBooking(env.ctx, OP("opr_t"), d.booking.bookingId, { reason: "코트 보수", idempotencyKey: newUuid() })
  const ub = await list(env, USER("usr_b"))
  assert.deepEqual(ub.items.map((n) => n.kind), ["BOOKING_CANCELLED", "BOOKING_APPROVED"])
  assert.match(ub.items[0]!.body, /코트 보수$/)

  const e = await request(env, "usr_a", s4)
  env.ctx.clock.offsetMs = Date.parse(s4.startsAt) + 31 * 60000 - Date.now()
  assert.equal(await bookings.sweepExpiredHolds(env.ctx), 1)
  ua = await list(env, USER("usr_a"))
  assert.equal(ua.items[0]!.kind, "BOOKING_EXPIRED")
  assert.equal(ua.items[0]!.bookingId, e.booking.bookingId)
  assert.equal(await bookings.sweepExpiredHolds(env.ctx), 0)
  assert.equal((await list(env, USER("usr_a"))).items.filter((n) => n.kind === "BOOKING_EXPIRED").length, 1, "만료 알림 한 번만")
})

test("문의: 이용자 → 사업자(새 문의·추가 메시지), 사업자 답변 → 이용자", async () => {
  const env = await approvalEnv()
  const q = await inquiries.createInquiry(env.ctx, "usr_a", { facilityId: env.facilityId, subject: "주차 되나요?", body: "차 2대예요", bookingId: null, idempotencyKey: newUuid() })
  let op = await list(env, OP("opr_t"))
  assert.equal(op.items[0]!.kind, "INQUIRY_MESSAGE")
  assert.equal(op.items[0]!.title, "새 문의가 왔어요")
  assert.equal(op.items[0]!.inquiryId, q.inquiry.inquiryId)
  await inquiries.addInquiryMessage(env.ctx, OP("opr_t"), q.inquiry.inquiryId, { body: "네 가능해요", idempotencyKey: newUuid() })
  const ua = await list(env, USER("usr_a"))
  assert.equal(ua.items[0]!.title, "문의에 답변이 왔어요")
  assert.equal(ua.items[0]!.body, "테스트 테니스장 · 주차 되나요?")
  await inquiries.addInquiryMessage(env.ctx, USER("usr_a"), q.inquiry.inquiryId, { body: "감사합니다", idempotencyKey: newUuid() })
  op = await list(env, OP("opr_t"))
  assert.equal(op.items[0]!.title, "문의에 새 메시지가 왔어요")
  assert.equal(op.items.length, 2)
})

test("읽음 표시: 고른 것만·전부, 다른 사람 알림 ID는 바뀌지 않음, 잘못된 입력 거절", async () => {
  const env = await approvalEnv()
  const s1 = await firstAvailableSlot(env, 1)
  const s2 = await firstAvailableSlot(env, 1, 1)
  const a = await request(env, "usr_a", s1)
  const b = await request(env, "usr_b", s2)
  await bookings.approveBooking(env.ctx, "opr_t", a.booking.bookingId)
  await bookings.approveBooking(env.ctx, "opr_t", b.booking.bookingId)
  const op = await list(env, OP("opr_t"))
  assert.equal(op.unreadCount, 2)
  const bNote = (await list(env, USER("usr_b"))).items[0]!
  // usr_a가 usr_b의 알림 ID를 읽음 처리하려 해도 바뀌지 않는다
  assert.equal((await notifications.markNotificationsRead(env.ctx, USER("usr_a"), { ids: [bNote.notificationId] })).unreadCount, 1)
  assert.equal((await list(env, USER("usr_b"))).unreadCount, 1)
  assert.equal((await notifications.markNotificationsRead(env.ctx, OP("opr_t"), { ids: [op.items[0]!.notificationId] })).unreadCount, 1)
  const after = await list(env, OP("opr_t"))
  assert.ok(after.items[0]!.readAt)
  assert.equal(after.items[1]!.readAt, null)
  assert.equal((await notifications.markNotificationsRead(env.ctx, OP("opr_t"), { ids: [] })).unreadCount, 1, "빈 배열은 아무것도 안 바꿈")
  assert.equal((await notifications.markNotificationsRead(env.ctx, OP("opr_t"), {})).unreadCount, 0)
  await assert.rejects(notifications.markNotificationsRead(env.ctx, OP("opr_t"), { ids: "x" }), isCode("VALIDATION_FAILED"))
  await assert.rejects(notifications.markNotificationsRead(env.ctx, OP("opr_t"), { ids: [1] }), isCode("VALIDATION_FAILED"))
})

test("결제 방식(payment)에서는 신청 알림을 만들지 않는다 · 시각 표기는 시설 시간대", async () => {
  const env = await makeEnv()
  const slot = await firstAvailableSlot(env, 1)
  await bookings.createBooking(env.ctx, "usr_a", { slotId: slot.slotId, partySize: 2, expectedPrice: slot.currentPrice!, sourceExecutionId: null, sourceCandidateId: null, channel: "DIRECT", idempotencyKey: newUuid() })
  assert.equal((await list(env, OP("opr_t"))).items.length, 0)
  assert.equal(notifications.whenLabel("2026-10-17T10:00:00.000Z", "Asia/Seoul"), "10월 17일(토) 19:00")
})
