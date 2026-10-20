// v6: D4 일정 변경 · D5 시설 문의 · D14 1인 과금
import { test } from "node:test"
import assert from "node:assert/strict"
import { OwndError } from "../src/contract/errors.ts"
import { newUuid } from "../src/contract/ids.ts"
import { SQLITE_SCHEMA } from "../src/adapters/sqlite/schema.ts"
import { readAdditiveMigration } from "../src/adapters/postgres/migrations.ts"
import * as bookings from "../src/services/bookings.ts"
import * as facilities from "../src/services/facilities.ts"
import * as inquiries from "../src/services/inquiries.ts"
import * as search from "../src/services/search.ts"
import { addDays } from "../src/domain/time.ts"
import { bookAndPay, firstAvailableSlot, makeEnv, session } from "./helpers.ts"

const isCode = (code: string, check?: (e: OwndError) => boolean) => (e: unknown) => e instanceof OwndError && e.code === code && (!check || check(e))
const USER = (userId: string) => ({ kind: "USER" as const, userId })
const OPR = { kind: "OPERATOR" as const, operatorId: "opr_t" }

// ── D4 일정 변경 ──────────────────────────────────────────
test("D4 일정 변경: 같은 예약 ID로 새 슬롯 점유, 이전 슬롯 해제, 결제·정책 유지, 이력 스냅샷", async () => {
  const env = await makeEnv()
  const from = await firstAvailableSlot(env, 3, 0)
  const to = await firstAvailableSlot(env, 3, 1)
  const { booking } = await bookAndPay(env, "usr_a", from)
  const before = await bookings.getBooking(env.ctx, USER("usr_a"), booking.booking.bookingId)
  assert.equal(before.reschedule.allowed, true)
  assert.ok(before.reschedule.deadline)
  const key = newUuid()
  const req = { toSlotId: to.slotId, expectedPrice: to.currentPrice!, reason: "시간 변경", idempotencyKey: key }
  const after = await bookings.rescheduleBooking(env.ctx, USER("usr_a"), booking.booking.bookingId, req)
  assert.equal(after.booking.bookingId, booking.booking.bookingId)
  assert.equal(after.booking.slotId, to.slotId)
  assert.equal(after.booking.slotStartsAt, to.startsAt)
  assert.equal(after.booking.status, "CONFIRMED")
  assert.deepEqual(after.booking.totalAmount, before.booking.totalAmount)
  assert.equal(after.booking.cancellationPolicyVersion, before.booking.cancellationPolicyVersion)
  assert.equal(after.payments.length, before.payments.length)
  assert.equal(after.reschedules.length, 1)
  assert.equal(after.reschedules[0]!.fromSlotId, from.slotId)
  assert.equal(after.reschedules[0]!.fromPriceId, before.booking.priceId)
  assert.equal(after.reschedules[0]!.requestedBy, "USER")
  // 멱등 재시도 → 이력 1건 유지
  const again = await bookings.rescheduleBooking(env.ctx, USER("usr_a"), booking.booking.bookingId, req)
  assert.equal(again.reschedules.length, 1)
  // 같은 키 다른 슬롯 → 거절
  const other = await firstAvailableSlot(env, 3, 2)
  await assert.rejects(bookings.rescheduleBooking(env.ctx, USER("usr_a"), booking.booking.bookingId, { ...req, toSlotId: other.slotId }), isCode("IDEMPOTENCY_MISMATCH"))
  // 이전 슬롯은 다시 예약 가능, 새 슬롯은 점유
  const day = await facilities.getSlots(env.ctx, env.facilityId, addDays(env.today, 3))
  assert.equal(day.slots.find((s) => s.slotId === from.slotId)!.availability, "AVAILABLE")
  assert.equal(day.slots.find((s) => s.slotId === to.slotId)!.availability, "BOOKED")
  // 사장님 화면에서도 같은 이력
  const owner = await bookings.getBooking(env.ctx, OPR, booking.booking.bookingId)
  assert.equal(owner.reschedules.length, 1)
})

test("D4 거절: 남의 예약, 점유된 슬롯, 금액 다른 슬롯(차액 미지원), 전액 환불 기간 밖(이용자), 결제 전·이용 확인 후", async () => {
  const env = await makeEnv()
  const a = await firstAvailableSlot(env, 3, 0)
  const b = await firstAvailableSlot(env, 3, 1)
  const c = await firstAvailableSlot(env, 3, 2)
  const { booking } = await bookAndPay(env, "usr_a", a)
  await bookAndPay(env, "usr_b", b)
  const id = booking.booking.bookingId
  await assert.rejects(bookings.rescheduleBooking(env.ctx, USER("usr_b"), id, { toSlotId: c.slotId, expectedPrice: c.currentPrice!, idempotencyKey: newUuid() }), isCode("FORBIDDEN"))
  await assert.rejects(bookings.rescheduleBooking(env.ctx, USER("usr_a"), id, { toSlotId: b.slotId, expectedPrice: b.currentPrice!, idempotencyKey: newUuid() }), isCode("SLOT_UNAVAILABLE"))
  // 금액 다른 슬롯
  await facilities.setPrices(env.ctx, "opr_t", { slotIds: [c.slotId], price: { amount: 30000, currency: "KRW" } })
  await assert.rejects(
    bookings.rescheduleBooking(env.ctx, USER("usr_a"), id, { toSlotId: c.slotId, expectedPrice: { amount: 30000, currency: "KRW" }, idempotencyKey: newUuid() }),
    isCode("PRICE_CHANGED", (e) => e.details?.reason === "RESCHEDULE_PRICE_DIFFERENCE"),
  )
  // 화면에서 본 가격이 옛 가격이면 PRICE_CHANGED(일반)
  await assert.rejects(bookings.rescheduleBooking(env.ctx, USER("usr_a"), id, { toSlotId: c.slotId, expectedPrice: c.currentPrice!, idempotencyKey: newUuid() }), isCode("PRICE_CHANGED", (e) => !e.details?.reason))
  // 전액 환불 기간(24시간 전) 밖 → 이용자 불가, 사업자 가능
  const d = await firstAvailableSlot(env, 3, 3)
  env.ctx.clock.offsetMs = Date.parse(a.startsAt) - Date.now() - 2 * 3600000
  const late = await bookings.getBooking(env.ctx, USER("usr_a"), id)
  assert.equal(late.reschedule.allowed, false)
  await assert.rejects(bookings.rescheduleBooking(env.ctx, USER("usr_a"), id, { toSlotId: d.slotId, expectedPrice: d.currentPrice!, idempotencyKey: newUuid() }), isCode("INVALID_STATE_TRANSITION"))
  const byOwner = await bookings.rescheduleBooking(env.ctx, OPR, id, { toSlotId: d.slotId, expectedPrice: d.currentPrice!, reason: "코트 보수", idempotencyKey: newUuid() })
  assert.equal(byOwner.booking.slotId, d.slotId)
  assert.equal(byOwner.reschedules[0]!.requestedBy, "OPERATOR")
})

test("D4 결제 전 예약은 일정 변경 불가(취소 후 다시 예약)", async () => {
  const env = await makeEnv()
  const a = await firstAvailableSlot(env, 3, 0)
  const b = await firstAvailableSlot(env, 3, 1)
  const held = await bookings.createBooking(env.ctx, "usr_a", { slotId: a.slotId, partySize: 2, expectedPrice: a.currentPrice!, sourceExecutionId: null, sourceCandidateId: null, channel: "DIRECT", idempotencyKey: newUuid() })
  assert.equal(held.reschedule.allowed, false)
  await assert.rejects(bookings.rescheduleBooking(env.ctx, USER("usr_a"), held.booking.bookingId, { toSlotId: b.slotId, expectedPrice: b.currentPrice!, idempotencyKey: newUuid() }), isCode("INVALID_STATE_TRANSITION"))
})

// ── D14 1인 과금 ─────────────────────────────────────────
test("D14 1인 가격: 슬롯 보기에 단위 표시, 예약 금액 = 1인 가격 × 인원, 가격 이력에 단위, 기존 가격은 SLOT", async () => {
  const env = await makeEnv()
  const slot = await firstAvailableSlot(env, 2, 0)
  assert.equal(slot.pricingUnit, "SLOT")
  const r = await facilities.setPrices(env.ctx, "opr_t", { slotIds: [slot.slotId], price: { amount: 25000, currency: "KRW" }, pricingUnit: "PER_PERSON", reason: "1인 요금제" })
  assert.equal(r.updated[0]!.pricingUnit, "PER_PERSON")
  // 같은 금액·단위로 다시 저장하면 새 버전 없음
  const same = await facilities.setPrices(env.ctx, "opr_t", { slotIds: [slot.slotId], price: { amount: 25000, currency: "KRW" }, pricingUnit: "PER_PERSON" })
  assert.equal(same.updated[0]!.priceId, r.updated[0]!.priceId)
  const b = await bookings.createBooking(env.ctx, "usr_a", { slotId: slot.slotId, partySize: 3, expectedPrice: { amount: 25000, currency: "KRW" }, sourceExecutionId: null, sourceCandidateId: null, channel: "DIRECT", idempotencyKey: newUuid() })
  assert.equal(b.booking.facilityAmount.amount, 75000)
  assert.equal(b.booking.totalAmount.amount, 75000)
  assert.deepEqual(b.pricing, { unit: "PER_PERSON", unitAmount: { amount: 25000, currency: "KRW" } })
  const log = await facilities.changeLog(env.ctx, "opr_t", env.facilityId)
  const change = log.find((c) => c.targetId === slot.slotId && c.changeType === "PRICE_CHANGE")!
  assert.equal((change.after as { pricingUnit: string }).pricingUnit, "PER_PERSON")
  assert.equal((change.before as { pricingUnit: string }).pricingUnit, "SLOT")
  // 잘못된 단위 거절
  await assert.rejects(facilities.setPrices(env.ctx, "opr_t", { slotIds: [slot.slotId], price: { amount: 1, currency: "KRW" }, pricingUnit: "PER_HOUR" as never }), isCode("VALIDATION_FAILED"))
  // 1인 가격 슬롯 사이 일정 변경: 인원 기준 총액이 같아야
  const other = await firstAvailableSlot(env, 3, 0)
  await facilities.setPrices(env.ctx, "opr_t", { slotIds: [other.slotId], price: { amount: 25000, currency: "KRW" }, pricingUnit: "PER_PERSON" })
  const paid = await bookAndPay(env, "usr_b", (await firstAvailableSlot(env, 3, 1))!)
  assert.equal(paid.booking.pricing.unit, "SLOT")
  // SLOT 20,000(2명) → PER_PERSON 25,000×2=50,000 은 금액 차이
  await assert.rejects(
    bookings.rescheduleBooking(env.ctx, USER("usr_b"), paid.booking.booking.bookingId, { toSlotId: other.slotId, expectedPrice: { amount: 25000, currency: "KRW" }, idempotencyKey: newUuid() }),
    isCode("PRICE_CHANGED", (e) => e.details?.reason === "RESCHEDULE_PRICE_DIFFERENCE"),
  )
})

test("D14 슬롯 생성 시 1인 가격 지정, 검색은 인원 기준 총액으로 가격 필터·표시", async () => {
  const env = await makeEnv()
  const sp = await facilities.createSpace(env.ctx, "opr_t", env.facilityId, { name: "코트 B(1인)", sport: "TENNIS", capacity: 8, indoor: true, attributes: {} })
  const g = await facilities.generateSlots(env.ctx, "opr_t", sp.spaceId, {
    fromDate: addDays(env.today, 1),
    toDate: addDays(env.today, 1),
    startTimes: ["07:00"],
    durationMinutes: 60,
    price: { amount: 8000, currency: "KRW" },
    pricingUnit: "PER_PERSON",
  })
  assert.equal(g.created[0]!.pricingUnit, "PER_PERSON")
  // 4명이면 32,000 → 3만원 이하 필터에서 빠져야 하고, 표시가는 총액
  const ses = await session(env, "usr_a")
  const conv = await search.createConversation(env.ctx, "usr_a", ses)
  const cid = conv.conversationId
  const t = await search.postTurn(env.ctx, "usr_a", cid, { sessionId: ses, text: "내일 아침 7시 4명 테니스", idempotencyKey: newUuid() })
  const cand = t.execution?.candidates.find((c) => c.facility.facilityId === env.facilityId)
  assert.ok(cand, "후보 존재")
  assert.equal(cand!.displayPrice.amount, 32000, "1인 8,000 × 4명")
  const t2 = await search.postTurn(env.ctx, "usr_a", cid, { sessionId: ses, text: "3만원 이하로", idempotencyKey: newUuid() })
  assert.ok(t2.execution)
  assert.equal(t2.execution!.candidates.find((c) => c.facility.facilityId === env.facilityId), undefined, "총액 32,000 > 30,000")
})

// ── D5 시설 문의 ─────────────────────────────────────────
test("D5 문의: 이용자 생성(멱등) → 사업자 목록·답변(ANSWERED, 마스킹) → 이용자 추가 질문(OPEN) → 닫기 후 메시지 불가", async () => {
  const env = await makeEnv()
  const key = newUuid()
  const req = { facilityId: env.facilityId, subject: "주차 문의", body: "주말에도 주차 가능한가요?", idempotencyKey: key }
  const q = await inquiries.createInquiry(env.ctx, "usr_a", req)
  assert.equal(q.inquiry.status, "OPEN")
  assert.equal(q.messages.length, 1)
  assert.equal((await inquiries.createInquiry(env.ctx, "usr_a", req)).inquiry.inquiryId, q.inquiry.inquiryId)
  const list = await inquiries.ownerInquiries(env.ctx, "opr_t", env.facilityId)
  assert.equal(list.openCount, 1)
  assert.equal(list.items[0]!.userDisplayName, "가○○")
  const replyKey = newUuid()
  const answered = await inquiries.addInquiryMessage(env.ctx, OPR, q.inquiry.inquiryId, { body: "네, 가능해요.", idempotencyKey: replyKey })
  assert.equal(answered.inquiry.status, "ANSWERED")
  assert.equal((await inquiries.addInquiryMessage(env.ctx, OPR, q.inquiry.inquiryId, { body: "네, 가능해요.", idempotencyKey: replyKey })).messages.length, 2)
  const mine = await inquiries.getInquiry(env.ctx, USER("usr_a"), q.inquiry.inquiryId)
  assert.equal(mine.userDisplayName, "가나다")
  assert.equal(mine.messages[1]!.authorType, "OPERATOR")
  const follow = await inquiries.addInquiryMessage(env.ctx, USER("usr_a"), q.inquiry.inquiryId, { body: "감사합니다. 몇 대까지요?", idempotencyKey: newUuid() })
  assert.equal(follow.inquiry.status, "OPEN")
  const closed = await inquiries.closeInquiry(env.ctx, USER("usr_a"), q.inquiry.inquiryId)
  assert.equal(closed.inquiry.status, "CLOSED")
  await assert.rejects(inquiries.addInquiryMessage(env.ctx, OPR, q.inquiry.inquiryId, { body: "추가 안내", idempotencyKey: newUuid() }), isCode("INVALID_STATE_TRANSITION"))
  assert.equal((await inquiries.ownerInquiries(env.ctx, "opr_t", env.facilityId, "OPEN")).items.length, 0)
  assert.equal((await inquiries.myInquiries(env.ctx, "usr_a")).items.length, 1)
})

test("D5 권한: 다른 이용자·권한 없는 사업자 접근 거절, 남의 예약·다른 시설 예약 첨부 거절, 빈 본문 거절", async () => {
  const env = await makeEnv()
  const slot = await firstAvailableSlot(env, 2, 0)
  const { booking } = await bookAndPay(env, "usr_a", slot)
  const q = await inquiries.createInquiry(env.ctx, "usr_a", { facilityId: env.facilityId, bookingId: booking.booking.bookingId, subject: "예약 문의", body: "라켓 대여 되나요?", idempotencyKey: newUuid() })
  assert.equal(q.booking?.bookingId, booking.booking.bookingId)
  await assert.rejects(inquiries.getInquiry(env.ctx, USER("usr_b"), q.inquiry.inquiryId), isCode("FORBIDDEN"))
  await env.repo.tx(async (s) => {
    await s.insert("operators", { operatorId: "opr_x", displayName: "다른 사장님", status: "ACTIVE", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), createdBy: "test", schemaVersion: 1 })
  })
  await assert.rejects(inquiries.getInquiry(env.ctx, { kind: "OPERATOR", operatorId: "opr_x" }, q.inquiry.inquiryId), isCode("FORBIDDEN"))
  await assert.rejects(inquiries.ownerInquiries(env.ctx, "opr_x", env.facilityId), isCode("FORBIDDEN"))
  await assert.rejects(inquiries.createInquiry(env.ctx, "usr_b", { facilityId: env.facilityId, bookingId: booking.booking.bookingId, subject: "x", body: "y", idempotencyKey: newUuid() }), isCode("FORBIDDEN"))
  await assert.rejects(inquiries.createInquiry(env.ctx, "usr_a", { facilityId: env.facilityId, subject: "x", body: "   ", idempotencyKey: newUuid() }), isCode("VALIDATION_FAILED"))
})

test("v6 스키마: SQLite·마이그레이션 006에 같은 테이블, 006은 추가형", async () => {
  const sql = await readAdditiveMigration("006_reschedule_inquiry_pricing.sql")
  for (const t of ["slot_price_units", "booking_reschedules", "facility_inquiries", "inquiry_messages"]) {
    assert.match(SQLITE_SCHEMA, new RegExp(`CREATE TABLE IF NOT EXISTS ${t}\\b`))
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${t}\\b`))
  }
})
