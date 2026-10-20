import { test } from "node:test"
import assert from "node:assert/strict"
import { OwndError } from "../src/contract/errors.ts"
import { ConstraintViolationError } from "../src/ports/repository.ts"
import { newId, newUuid } from "../src/contract/ids.ts"
import * as bookings from "../src/services/bookings.ts"
import * as events from "../src/services/events.ts"
import * as metrics from "../src/services/metrics.ts"
import * as search from "../src/services/search.ts"
import { addDays } from "../src/domain/time.ts"
import { book, bookAndPay, firstAvailableSlot, makeEnv, session } from "./helpers.ts"

test("중복 예약 거절: 서비스 재검사 + DB 부분 유일 인덱스", async () => {
  const env = await makeEnv()
  const slot = await firstAvailableSlot(env)
  const b1 = await book(env, "usr_a", slot)
  assert.equal(b1.booking.status, "PENDING_PAYMENT")
  // 서비스: 다른 사용자 → 거절
  await assert.rejects(book(env, "usr_b", slot), (e: unknown) => e instanceof OwndError && e.code === "SLOT_UNAVAILABLE")
  // DB: 서비스를 우회해 점유 예약을 직접 넣어도 제약이 막는다
  await assert.rejects(
    env.repo.tx(async (s) => {
      await s.insert("bookings", { ...b1.booking, bookingId: newId("booking"), userId: "usr_b", idempotencyKey: newUuid() })
    }),
    (e: unknown) => e instanceof ConstraintViolationError && e.kind === "UNIQUE",
  )
  // 결제 대기 만료 후에는 다른 사용자가 예약 가능
  env.ctx.clock.offsetMs = 11 * 60000
  const b2 = await book(env, "usr_b", slot)
  assert.equal(b2.booking.status, "PENDING_PAYMENT")
  const expired = await bookings.getBooking(env.ctx, { kind: "USER", userId: "usr_a" }, b1.booking.bookingId)
  assert.equal(expired.booking.status, "EXPIRED")
})

test("같은 멱등키 예약 재시도 → 같은 예약, 가격 변경 시 PRICE_CHANGED", async () => {
  const env = await makeEnv()
  const slot = await firstAvailableSlot(env)
  const req = { slotId: slot.slotId, partySize: 2, expectedPrice: slot.currentPrice!, sourceExecutionId: null, sourceCandidateId: null, channel: "DIRECT" as const, idempotencyKey: "same" }
  const a = await bookings.createBooking(env.ctx, "usr_a", req)
  const b = await bookings.createBooking(env.ctx, "usr_a", req)
  assert.equal(a.booking.bookingId, b.booking.bookingId)
  const slot2 = await firstAvailableSlot(env, 1, 1)
  await assert.rejects(
    bookings.createBooking(env.ctx, "usr_a", { ...req, slotId: slot2.slotId, expectedPrice: { amount: 1, currency: "KRW" }, idempotencyKey: "other" }),
    (e: unknown) => e instanceof OwndError && e.code === "PRICE_CHANGED",
  )
})

test("웹훅 멱등: 같은 웹훅 재전송·역순(실패 웹훅 뒤늦게 도착)에도 결제·예약이 한 번만 확정", async () => {
  const env = await makeEnv()
  const slot = await firstAvailableSlot(env)
  const { booking, pay } = await bookAndPay(env, "usr_a", slot)
  await env.pg.resendWebhook(pay.payment.pgReference!)
  await env.pg.resendWebhook(pay.payment.pgReference!)
  // 역순: 위조되지 않은 'FAILED' 본문이 늦게 와도 PG 재조회(fetchStatus=APPROVED)가 기준
  const late = env.pg.buildWebhook({ pgReference: pay.payment.pgReference!, status: "FAILED" }, "FAILED")
  const r = await bookings.handlePgWebhook(env.ctx, late.headers, late.rawBody)
  assert.equal(r.changed, false)
  const d = await bookings.getBooking(env.ctx, { kind: "USER", userId: "usr_a" }, booking.booking.bookingId)
  assert.equal(d.booking.status, "CONFIRMED")
  assert.equal(d.payments.length, 1)
  assert.equal(d.payments[0].status, "APPROVED")
  // 서명 위조 → 거절
  await assert.rejects(bookings.handlePgWebhook(env.ctx, { ...late.headers, "x-devpg-signature": "00" }, late.rawBody), (e: unknown) => e instanceof OwndError && e.code === "UNAUTHENTICATED")
})

test("환불 초과 차단: 서비스 검사 + DB 트리거", async () => {
  const env = await makeEnv()
  const slot = await firstAvailableSlot(env)
  const { booking } = await bookAndPay(env, "usr_a", slot)
  const paymentId = (await bookings.getBooking(env.ctx, { kind: "USER", userId: "usr_a" }, booking.booking.bookingId)).payments[0].paymentId
  const r1 = await bookings.issueRefund(env.ctx, { paymentId, bookingId: booking.booking.bookingId, cancellationId: null, amount: { amount: 15000, currency: "KRW" }, idempotencyKey: "r1" })
  assert.equal(r1.status, "SUCCEEDED")
  // 같은 멱등키 재시도 → 같은 환불
  const r1b = await bookings.issueRefund(env.ctx, { paymentId, bookingId: booking.booking.bookingId, cancellationId: null, amount: { amount: 15000, currency: "KRW" }, idempotencyKey: "r1" })
  assert.equal(r1b.refundId, r1.refundId)
  await assert.rejects(
    bookings.issueRefund(env.ctx, { paymentId, bookingId: booking.booking.bookingId, cancellationId: null, amount: { amount: 5001, currency: "KRW" }, idempotencyKey: "r2" }),
    (e: unknown) => e instanceof OwndError && e.code === "REFUND_EXCEEDS_PAYMENT",
  )
  // DB 트리거: 서비스를 우회한 직접 삽입도 거절
  await assert.rejects(
    env.repo.tx((s) =>
      s.insert("refunds", {
        refundId: newId("refund"),
        paymentId,
        bookingId: booking.booking.bookingId,
        cancellationId: null,
        amount: { amount: 5001, currency: "KRW" },
        status: "REQUESTED",
        pgReference: null,
        idempotencyKey: "raw",
        requestedAt: new Date().toISOString(),
        completedAt: null,
        failureReason: null,
      }),
    ),
    (e: unknown) => e instanceof ConstraintViolationError && e.constraint === "REFUND_EXCEEDS_PAYMENT",
  )
  const p = (await bookings.getBooking(env.ctx, { kind: "USER", userId: "usr_a" }, booking.booking.bookingId)).payments[0]
  assert.equal(p.status, "PARTIALLY_REFUNDED")
  assert.equal(p.refundedAmount.amount, 15000)
})

test("이벤트 멱등 + 노출 외래키 검증 + 거절 격리", async () => {
  const env = await makeEnv()
  const sid = await session(env, "usr_a")
  const conv = await search.createConversation(env.ctx, "usr_a", sid)
  const t = await search.postTurn(env.ctx, "usr_a", conv.conversationId, { sessionId: sid, text: "테니스", idempotencyKey: "k" })
  const exe = t.execution!
  const ev = (eventId: string, over: object = {}) => ({
    eventId,
    type: "facility_impression" as const,
    sessionId: sid,
    executionId: exe.execution.executionId,
    candidateId: exe.candidates[0].candidateId,
    facilityId: null,
    spaceId: null,
    slotId: null,
    occurredAt: new Date().toISOString(),
    appVersion: "test",
    props: { position: 1 },
    ...over,
  })
  const r1 = await events.ingestEvents(env.ctx, "usr_a", [ev("e1"), ev("e1"), ev("e2", { candidateId: "cand_nope" }), ev("e3", { executionId: null })])
  assert.deepEqual(r1.accepted, ["e1"])
  assert.deepEqual(r1.duplicates, ["e1"])
  assert.equal(r1.rejected.length, 2)
  const r2 = await events.ingestEvents(env.ctx, "usr_a", [ev("e1")])
  assert.deepEqual(r2.duplicates, ["e1"])
  // 다른 사용자가 남의 실행으로 이벤트 → 거절
  const sidB = await session(env, "usr_b")
  const r3 = await events.ingestEvents(env.ctx, "usr_b", [ev("e9", { sessionId: sidB })])
  assert.equal(r3.rejected.length, 1)
  const stored = await env.repo.read((s) => s.count("events", {}))
  const rejected = await env.repo.read((s) => s.count("rejectedEvents", {}))
  assert.equal(stored, 1)
  assert.equal(rejected, 3)
})

test("지표 재계산 동일성 + 원천 대조(노출·예약·매출)", async () => {
  const env = await makeEnv()
  const sid = await session(env, "usr_a")
  const conv = await search.createConversation(env.ctx, "usr_a", sid)
  const t = await search.postTurn(env.ctx, "usr_a", conv.conversationId, { sessionId: sid, text: "테니스", idempotencyKey: "k" })
  const c = t.execution!.candidates[0]
  await events.ingestEvents(env.ctx, "usr_a", [
    { eventId: "i1", type: "facility_impression", sessionId: sid, executionId: c.executionId, candidateId: c.candidateId, facilityId: null, spaceId: null, slotId: null, occurredAt: new Date().toISOString(), appVersion: "t", props: {} },
    { eventId: "c1", type: "facility_clicked", sessionId: sid, executionId: c.executionId, candidateId: c.candidateId, facilityId: null, spaceId: null, slotId: null, occurredAt: new Date().toISOString(), appVersion: "t", props: {} },
  ])
  const slot = await firstAvailableSlot(env)
  const b = await bookings.createBooking(env.ctx, "usr_a", { slotId: slot.slotId, partySize: 2, expectedPrice: slot.currentPrice!, sourceExecutionId: c.executionId, sourceCandidateId: c.candidateId, channel: "SEARCH", idempotencyKey: "bk" })
  const pay = await bookings.startPayment(env.ctx, "usr_a", b.booking.bookingId, { method: "카드", idempotencyKey: "p" })
  await env.pg.decide(pay.payment.pgReference!, "APPROVED")
  const from = env.today
  const to = addDays(env.today, 3)
  const a = await metrics.recomputeMetrics(env.ctx, env.facilityId, from, to)
  const a2 = await metrics.recomputeMetrics(env.ctx, env.facilityId, from, to)
  const strip = (rows: typeof a.rows) => rows.map((r) => ({ ...r, aggregatedAt: "" }))
  assert.deepEqual(strip(a2.rows), strip(a.rows))
  const d = await metrics.dashboard(env.ctx, "opr_t", env.facilityId, { from, to })
  assert.equal(d.totals.impressions.value, 1)
  assert.equal(d.totals.clicks.value, 1)
  assert.equal(d.totals.confirmedBookings.value, 1)
  assert.equal(d.totals.grossRevenue.value, 20000)
  assert.equal(d.totals.ctr.insufficient, true) // 분모 1 < 최소 표본 5
  assert.equal(d.totals.ctr.numerator, 1)
  assert.equal(d.totals.ctr.denominator, 1)
  assert.equal(d.totals.occupancy.numerator, 60)
  assert.equal(d.totals.occupancy.denominator, 18 * 60)
  assert.ok(d.exposedDemand.some((x) => x.facet === "sport" && x.executions === 1 && x.bookings === 1))
})
