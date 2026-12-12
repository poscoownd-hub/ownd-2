// 예약·결제·취소·환불·이용 서비스.
// - 예약 생성: 트랜잭션 안에서 가용성 재검사 + 가격 스냅샷 + (user_id, 멱등키) 멱등 + DB 부분 유일 인덱스 이중 방어
// - 결제: 앱은 요청만. 확정은 PG 웹훅(서명 검증) + fetchStatus 재확인 후 서버가 멱등 갱신
// - 환불: 누적(요청+성공) ≤ 승인액 (서비스 사전 검사 + DB 트리거)
// - 승인제(config.bookingFlow = approval, 운영 기본): 신청(REQUESTED, 슬롯 점유 없음·여러 팀 가능) → 사장님 승인(CONFIRMED)/거절(REJECTED).
//   이용 시작 + 30분까지 승인이 없으면 EXPIRED. 이용자 취소는 시작 30분 전까지. 앱 결제·환불 없음(금액·노쇼 처리는 시설 안내 = 취소 정책 설명)

import type { BookingDetail, CreateBookingReq, RescheduleReq, StartPaymentReq, StartPaymentRes } from "../contract/api.ts"
import type { Booking, BookingReschedule, CancellationPolicy, Cancellation, Facility, IsoUtc, Money, Payment, Refund, Slot, Space, Usage } from "../contract/entities.ts"
import { BOOKING_CHANNEL, SCHEMA_VERSION, SLOT_OCCUPYING_BOOKING_STATUS, type CancelledBy, type UsageStatus } from "../contract/enums.ts"
import { OwndError } from "../contract/errors.ts"
import { newId } from "../contract/ids.ts"
import type { Store } from "../ports/repository.ts"
import { ConstraintViolationError } from "../ports/repository.ts"
import { isHoldActive, isOperatingDay, slotOccupancy } from "../domain/availability.ts"
import { quoteRefund } from "../domain/cancellationPolicy.ts"
import { assertMoney, moneyEq } from "../domain/money.ts"
import { BOOKING_STATUS_LABEL, USAGE_TRANSITIONS, assertTransition, BOOKING_TRANSITIONS } from "../domain/transitions.ts"
import { localDayBoundsUtc, isLocalDate } from "../domain/time.ts"
import { notifyBooking } from "./notifications.ts"
import {
  type Ctx,
  assertMembership,
  currentPolicy,
  facilityAmountFor,
  findIdempotent,
  priceUnits,
  isUniqueViolation,
  maskName,
  mustGet,
  nowIso,
  requestHash,
  requireString,
  type Viewer,
} from "./context.ts"


/** 승인제: 사장님 승인 마감 = 이용 시작 + 30분 */
export const APPROVAL_GRACE_MINUTES = 30
/** 승인제: 이용자 취소 마감 = 이용 시작 30분 전 */
export const USER_CANCEL_CUTOFF_MINUTES = 30

export function bookingFlowOf(ctx: Pick<Ctx, "config">): "approval" | "payment" {
  return ctx.config.bookingFlow ?? "payment"
}

/** 승인 대기 신청이 아직 유효한가(마감 전) */
export function isRequestActive(b: Pick<Booking, "status" | "holdExpiresAt">, now: Date): boolean {
  return b.status === "REQUESTED" && !!b.holdExpiresAt && Date.parse(b.holdExpiresAt) > now.getTime()
}

/** 결제 기록이 없는 예약 = 승인제 예약(앱 결제 없음). 결제 경로 예약은 생성 직후부터 결제 요청 행이 생긴다 */
function isPaymentless(b: Booking, pays: Payment[]): boolean {
  return b.status === "REQUESTED" || (pays.length === 0 && b.status !== "PENDING_PAYMENT")
}

/** 승인제 예약의 이용자 취소 가능 여부(시작 30분 전까지) */
function userCancelDeadline(b: Booking): IsoUtc {
  return new Date(Date.parse(b.slotStartsAt) - USER_CANCEL_CUTOFF_MINUTES * 60000).toISOString()
}

/**
 * (D14) 이 슬롯에 지금 새 예약을 넣을 수 있는지(트랜잭션 안에서). 1인 가격 슬롯은 남은 인원까지 여러 팀, 1회 대관 슬롯은 한 팀.
 * 최종 방어는 DB(정원 트리거 bookings_slot_occupancy_trg — 마이그레이션 007, 그 전에는 슬롯당 1건 부분 유일 인덱스)가 한다.
 */
async function occupancyFor(s: Store, slot: Slot, space: Space, facility: Facility, hasPrice: boolean, priceId: string | null, now: Date, excludeBookingId?: string) {
  const occupying = (await s.find("bookings", { slotId: slot.slotId, status: { in: [...SLOT_OCCUPYING_BOOKING_STATUS] } })).filter((b) => b.bookingId !== excludeBookingId)
  const units = await priceUnits(s, [...occupying.map((b) => b.priceId), ...(priceId ? [priceId] : [])])
  const shared = !!priceId && units.get(priceId) === "PER_PERSON"
  return slotOccupancy({
    slot,
    spaceActive: space.status === "ACTIVE",
    facilityActive: facility.status === "ACTIVE" && isOperatingDay(facility, slot.startsAt),
    bookings: occupying.map((b) => ({ status: b.status, holdExpiresAt: b.holdExpiresAt, partySize: b.partySize, shared: units.get(b.priceId) === "PER_PERSON" })),
    hasPrice,
    sharedPrice: shared,
    now,
  })
}

/** DB의 슬롯 점유 제약 위반 → 서비스 오류. 부분 유일 인덱스(SQLite 메시지 "bookings.slot_id", PostgreSQL 제약 이름)와 007 정원 트리거 둘 다 */
function slotConstraintError(e: unknown, sharedSlot: boolean): OwndError | null {
  if (!(e instanceof ConstraintViolationError)) return null
  if (e.kind === "CHECK" && (e.constraint.includes("bookings_slot_capacity") || e.message.includes("SLOT_CAPACITY_EXCEEDED")))
    return new OwndError("CAPACITY_EXCEEDED", "방금 다른 팀이 예약해 남은 인원이 부족해요. 인원이나 시간을 바꿔주세요.", { constraint: "bookings_slot_capacity_check" })
  if (e.kind === "UNIQUE" && (e.constraint.includes("bookings_slot_occupying_uq") || e.constraint.includes("slot_id") || e.message.includes("slot_id") || e.message.includes("SLOT_OCCUPIED"))) {
    // 1인 가격 슬롯인데 슬롯당 1건 제약에 걸렸다면 DB에 정원 공유(마이그레이션 007)가 아직 적용되지 않은 것이다
    if (sharedSlot) return new OwndError("DUPLICATE_BOOKING", "이 시간은 지금 한 팀만 예약할 수 있어요(여러 팀 예약 준비 중). 다른 시간을 선택해주세요.", { constraint: "bookings_slot_occupying_uq", reason: "SHARED_CAPACITY_NOT_ENABLED" })
    return new OwndError("DUPLICATE_BOOKING", "이 시간은 방금 다른 분이 예약했어요.", { constraint: "bookings_slot_occupying_uq", availability: "HELD" })
  }
  return null
}

// ── 조회 합성 ─────────────────────────────────────────────
export async function bookingDetails(s: Store, bookings: Booking[], now: Date, viewer: Viewer): Promise<BookingDetail[]> {
  if (!bookings.length) return []
  const ids = bookings.map((b) => b.bookingId)
  const facilities = new Map((await s.find("facilities", { facilityId: { in: [...new Set(bookings.map((b) => b.facilityId))] } })).map((f) => [f.facilityId, f]))
  const spaces = new Map((await s.find("spaces", { spaceId: { in: [...new Set(bookings.map((b) => b.spaceId))] } })).map((x) => [x.spaceId, x]))
  const payments = await s.find("payments", { bookingId: { in: ids } }, { orderBy: [["createdAt", "asc"]] })
  const cancellations = await s.find("cancellations", { bookingId: { in: ids } }, { orderBy: [["requestedAt", "asc"]] })
  const refunds = await s.find("refunds", { bookingId: { in: ids } }, { orderBy: [["requestedAt", "asc"]] })
  const usages = await s.find("usages", { bookingId: { in: ids } })
  const reviews = await s.find("reviews", { bookingId: { in: ids } })
  const users = viewer.kind === "OPERATOR" ? new Map((await s.find("users", { userId: { in: [...new Set(bookings.map((b) => b.userId))] } })).map((u) => [u.userId, u])) : null
  const units = await priceUnits(s, bookings.map((b) => b.priceId))
  const reschedules = await s.find("bookingReschedules", { bookingId: { in: ids } }, { orderBy: [["createdAt", "asc"]] })
  const policies = new Map<string, Awaited<ReturnType<typeof currentPolicy>>>()
  for (const pid of new Set(bookings.map((b) => b.cancellationPolicyId))) {
    const rows = await s.find("policies", { policyId: pid })
    for (const r of rows) policies.set(`${r.policyId}@${r.version}`, r)
  }
  return bookings.map((b) => {
    const f = facilities.get(b.facilityId)!
    const sp = spaces.get(b.spaceId)!
    const pays = payments.filter((p) => p.bookingId === b.bookingId)
    const cans = cancellations.filter((c) => c.bookingId === b.bookingId)
    const rfs = refunds.filter((r) => r.bookingId === b.bookingId)
    const usage = usages.find((u) => u.bookingId === b.bookingId) ?? null
    const review = reviews.find((r) => r.bookingId === b.bookingId) ?? null
    const policy = policies.get(`${b.cancellationPolicyId}@${b.cancellationPolicyVersion}`)
    const approved = pays.find((p) => p.approvedAmount)
    const by: CancelledBy = viewer.kind === "OPERATOR" ? "OPERATOR" : "USER"
    let cancelQuote: BookingDetail["cancelQuote"] = null
    const paymentless = isPaymentless(b, pays)
    const zero = { amount: 0, currency: b.totalAmount.currency }
    if (paymentless && (isRequestActive(b, now) || (b.status === "CONFIRMED" && !usage))) {
      // 승인제: 앱 결제가 없어 환불할 금액이 없다. 이용자는 시작 30분 전까지, 사업자는 시작 전까지
      const deadline = by === "USER" ? Date.parse(userCancelDeadline(b)) : Date.parse(b.slotStartsAt)
      if (now.getTime() < deadline)
        cancelQuote = {
          refundRate: 0,
          refundAmount: zero,
          policyDescription: by === "USER" ? `이용 ${USER_CANCEL_CUTOFF_MINUTES}분 전까지 취소할 수 있어요. 앱 결제가 없어 환불할 금액은 없어요.${policy?.description ? ` 시설 안내: ${policy.description}` : ""}` : "사업자 취소 · 앱 결제 없음",
        }
    } else if (b.status === "PENDING_PAYMENT" && isHoldActive(b, now)) {
      cancelQuote = { refundRate: 1, refundAmount: { amount: 0, currency: b.totalAmount.currency }, policyDescription: "결제 전이라 환불할 금액이 없어요." }
    } else if (b.status === "CONFIRMED" && policy && approved?.approvedAmount) {
      const q = quoteRefund(policy, b.slotStartsAt, now, approved.approvedAmount, by)
      if (q.allowed) cancelQuote = { refundRate: q.refundRate, refundAmount: q.refundAmount, policyDescription: by === "OPERATOR" ? "사업자 취소는 전액 환불" : policy.description }
    }
    const detail: BookingDetail = {
      booking: b,
      facility: { facilityId: f.facilityId, name: f.name, regionLabel: f.regionLabel, timezone: f.timezone, ownership: f.ownership },
      space: { spaceId: sp.spaceId, name: sp.name, sport: sp.sport },
      payments: pays,
      cancellations: cans,
      refunds: rfs,
      usage,
      review,
      displayStatus: displayStatus(b, pays, rfs, usage, now),
      cancelQuote,
      pricing: pricingOf(b, units.get(b.priceId) ?? "SLOT"),
      reschedule: rescheduleEligibility(b, policy ?? null, usage, now, viewer.kind, paymentless),
      reschedules: reschedules.filter((r) => r.bookingId === b.bookingId),
    }
    if (users) detail.userDisplayName = maskName(users.get(b.userId)?.displayName ?? "")
    return detail
  })
}

function pricingOf(b: Booking, unit: BookingDetail["pricing"]["unit"]): BookingDetail["pricing"] {
  if (unit !== "PER_PERSON") return { unit: "SLOT", unitAmount: b.facilityAmount }
  return { unit, unitAmount: { amount: Math.round(b.facilityAmount.amount / b.partySize), currency: b.facilityAmount.currency } }
}

/**
 * (D4) 일정 변경 가능 여부. 확정·결제 완료·이용 기록 없음·시작 전이어야 한다.
 * 이용자: 전액 환불이 되는 기간(취소 정책 위쪽의 100% 규칙들) 안에서만 — 환불 0% 구간에서 변경으로 정책을 우회하지 못하게.
 * 사업자: 시작 전이면 언제든(사업자 취소가 항상 전액 환불인 것과 같은 기준).
 */
export function rescheduleEligibility(b: Booking, policy: Pick<CancellationPolicy, "rules"> | null, usage: Usage | null, now: Date, by: "USER" | "OPERATOR", paymentless = false): BookingDetail["reschedule"] {
  const no = (reason: string, deadline: IsoUtc | null = null) => ({ allowed: false, reason, deadline })
  if (b.status !== "CONFIRMED") return no(paymentless ? "사장님이 승인한 확정 예약만 일정을 바꿀 수 있어요." : "결제가 끝난 확정 예약만 일정을 바꿀 수 있어요.")
  // 승인제: 이용자가 직접 옮기면 사장님 승인을 건너뛰게 된다 → 취소 후 다시 신청(사업자는 변경 가능)
  if (paymentless && by === "USER") return no("일정을 바꾸려면 예약을 취소하고 원하는 시간에 다시 신청해주세요. 시설에 문의해도 돼요.")
  if (usage) return no("이용 확인이 시작된 예약은 일정을 바꿀 수 없어요.")
  const start = Date.parse(b.slotStartsAt)
  if (now.getTime() >= start) return no("이용 시작 시각이 지나 일정을 바꿀 수 없어요.")
  if (by === "OPERATOR") return { allowed: true, reason: null, deadline: b.slotStartsAt }
  const rules = [...(policy?.rules ?? [])].sort((x, y) => y.hoursBeforeStart - x.hoursBeforeStart)
  let fullUntilHours: number | null = null
  for (const r of rules) {
    if (r.refundRate !== 1) break
    fullUntilHours = r.hoursBeforeStart
  }
  if (fullUntilHours === null) return no("이 시설의 취소 정책에는 전액 환불 기간이 없어 일정 변경을 할 수 없어요. 시설에 문의해주세요.")
  const deadline = new Date(start - fullUntilHours * 3600000).toISOString()
  if (now.getTime() > Date.parse(deadline)) return no(`일정 변경은 이용 ${fullUntilHours}시간 전까지만 할 수 있어요. 시설에 문의해주세요.`, deadline)
  return { allowed: true, reason: null, deadline }
}

export function displayStatus(b: Booking, pays: Payment[], rfs: Refund[], usage: Usage | null, now: Date): string {
  switch (b.status) {
    case "REQUESTED":
      return isRequestActive(b, now) ? "승인 대기" : "승인 시간 만료"
    case "REJECTED":
      return "거절됨"
    case "EXPIRED":
      return b.failureReason?.includes("승인") ? "승인 시간 만료" : "결제 시간 만료"
    case "PENDING_PAYMENT":
      return isHoldActive(b, now) ? "결제 대기" : "결제 시간 만료"
    case "CONFIRMED":
      if (usage?.status === "NO_SHOW") return "노쇼"
      if (usage?.status === "CHECKED_IN") return "입장 확인"
      return "예약 확정"
    case "COMPLETED":
      return "이용 완료"
    case "CANCELLED": {
      const approved = pays.find((p) => p.approvedAmount)
      if (!approved) return "취소"
      const ok = rfs.filter((r) => r.status === "SUCCEEDED").reduce((s, r) => s + r.amount.amount, 0)
      if (rfs.some((r) => r.status === "REQUESTED")) return "취소 · 환불 처리 중"
      if (rfs.some((r) => r.status === "FAILED") && ok === 0) return "취소 · 환불 실패(확인 필요)"
      if (ok === 0) return "취소 · 환불 없음"
      return ok >= (approved.approvedAmount?.amount ?? 0) ? "취소 · 환불 완료" : "취소 · 부분 환불"
    }
    default:
      return BOOKING_STATUS_LABEL[b.status]
  }
}

/** 예약을 읽고 보는 사람의 권한을 확인한다: 이용자는 본인 예약, 사업자는 멤버십 시설. action은 거절 문구("내 예약만 {action} 수 있어요") */
async function loadBookingFor(s: Store, viewer: Viewer, bookingId: string, action = "볼"): Promise<Booking> {
  const b = await mustGet(s.get("bookings", { bookingId }), "예약", { bookingId })
  if (viewer.kind === "USER" && b.userId !== viewer.userId) throw new OwndError("FORBIDDEN", `내 예약만 ${action} 수 있어요.`)
  if (viewer.kind === "OPERATOR") await assertMembership(s, viewer.operatorId, b.facilityId)
  return b
}

async function oneDetail(s: Store, b: Booking, now: Date, viewer: Viewer): Promise<BookingDetail> {
  return (await bookingDetails(s, [b], now, viewer))[0]
}

// ── 결제 대기 만료 정리 ───────────────────────────────────
async function expireHoldsIn(s: Store, now: Date, where: { slotId?: string; bookingId?: string } = {}): Promise<string[]> {
  const pending = await s.find("bookings", { status: "PENDING_PAYMENT", holdExpiresAt: { lte: now.toISOString() }, ...where })
  const refs: string[] = []
  const at = now.toISOString()
  // 승인제: 마감(이용 시작 + 30분)까지 승인되지 않은 신청
  for (const b of await s.find("bookings", { status: "REQUESTED", holdExpiresAt: { lte: at }, ...where })) {
    assertTransition("예약", BOOKING_TRANSITIONS, b.status, "EXPIRED")
    await s.update("bookings", { bookingId: b.bookingId, status: "REQUESTED" }, { status: "EXPIRED", failureReason: "사장님 승인 시간 만료", updatedAt: at })
    await notifyBooking(s, b, "EXPIRED", at)
  }
  for (const b of pending) {
    assertTransition("예약", BOOKING_TRANSITIONS, b.status, "EXPIRED")
    await s.update("bookings", { bookingId: b.bookingId, status: "PENDING_PAYMENT" }, { status: "EXPIRED", failureReason: "결제 대기 시간 만료", updatedAt: at })
    for (const p of await s.find("payments", { bookingId: b.bookingId, status: "REQUESTED" })) {
      await s.update("payments", { paymentId: p.paymentId }, { status: "CANCELLED", failureReason: "결제 대기 시간 만료", updatedAt: at })
      if (p.pgReference) refs.push(p.pgReference)
    }
  }
  return refs
}

async function cancelAtPg(ctx: Ctx, refs: string[]): Promise<void> {
  for (const r of refs) {
    try {
      await ctx.pg.cancelUnapproved(r)
    } catch {
      /* PG 취소 실패는 웹훅/재조회로 다시 맞춘다 */
    }
  }
}

/** 주기 정리(서버 타이머) */
export async function sweepExpiredHolds(ctx: Ctx): Promise<number> {
  const now = ctx.clock.now()
  const has = await ctx.repo.read(async (s) => (await s.count("bookings", { status: "PENDING_PAYMENT", holdExpiresAt: { lte: now.toISOString() } })) + (await s.count("bookings", { status: "REQUESTED", holdExpiresAt: { lte: now.toISOString() } })))
  if (!has) return 0
  const refs = await ctx.repo.tx((s) => expireHoldsIn(s, now))
  await cancelAtPg(ctx, refs)
  return has
}

// ── 예약 생성 ─────────────────────────────────────────────
export async function createBooking(ctx: Ctx, userId: string, req: CreateBookingReq): Promise<BookingDetail> {
  requireString(req.slotId, "slotId")
  requireString(req.idempotencyKey, "idempotencyKey", { max: 100 })
  if (!Number.isInteger(req.partySize) || req.partySize < 1) throw new OwndError("VALIDATION_FAILED", "인원은 1명 이상이어야 해요.")
  const expected = assertMoney(req.expectedPrice, "expectedPrice", { min: 0 })
  if (!(BOOKING_CHANNEL as readonly string[]).includes(req.channel)) throw new OwndError("VALIDATION_FAILED", "유입 경로(channel)가 올바르지 않아요.")
  const now = ctx.clock.now()
  const at = now.toISOString()
  const approval = bookingFlowOf(ctx) === "approval"
  let refs: string[] = []
  let sharedSlot = false
  try {
    const detail = await ctx.repo.tx(async (s) => {
      // 1) 멱등: 같은 (user, key)면 기존 예약 반환, 본문이 다르면 거절
      const prior = await s.get("bookings", { userId, idempotencyKey: req.idempotencyKey })
      if (prior) {
        if (prior.slotId !== req.slotId || prior.partySize !== req.partySize) throw new OwndError("IDEMPOTENCY_MISMATCH", "같은 요청 키로 다른 예약이 들어왔어요.")
        return oneDetail(s, prior, now, { kind: "USER", userId })
      }
      await mustGet(s.get("users", { userId }), "사용자")
      // 2) 만료된 점유 정리(이 슬롯)
      refs = await expireHoldsIn(s, now, { slotId: req.slotId })
      // 3) 재검사
      const slot = await mustGet(s.get("slots", { slotId: req.slotId }), "슬롯", { slotId: req.slotId })
      const space = await mustGet(s.get("spaces", { spaceId: slot.spaceId }), "공간")
      const facility = await mustGet(s.get("facilities", { facilityId: slot.facilityId }), "시설")
      if (facility.externalBookingUrl) throw new OwndError("SLOT_UNAVAILABLE", "외부 사이트에서 예약하는 시설이에요.", { externalBookingUrl: facility.externalBookingUrl })
      const price = await s.get("slotPrices", { slotId: slot.slotId, effectiveTo: null })
      const occ = await occupancyFor(s, slot, space, facility, !!price, price?.priceId ?? null, now)
      sharedSlot = occ.shared
      const availability = occ.availability
      if (availability !== "AVAILABLE") {
        const msg: Record<string, string> = {
          HELD: "이 시간은 방금 다른 분이 예약 중이에요.",
          BOOKED: "이 시간은 방금 예약됐어요.",
          BLOCKED: "사장님이 닫아둔 시간이에요.",
          NO_PRICE: "아직 가격이 정해지지 않은 시간이에요.",
          PAST: "이미 지난 시간이에요.",
          CLOSED: "지금은 예약할 수 없는 시간이에요.",
        }
        throw new OwndError("SLOT_UNAVAILABLE", msg[availability] ?? "예약할 수 없는 시간이에요.", { availability })
      }
      if (req.partySize > slot.capacity) throw new OwndError("CAPACITY_EXCEEDED", `이 공간은 최대 ${slot.capacity}명까지 이용할 수 있어요.`, { capacity: slot.capacity })
      if (approval) {
        // 승인제: 같은 시간에 이미 내 신청이 승인 대기 중이면 중복 신청하지 않는다(다른 팀의 신청은 함께 받는다)
        const mine = (await s.find("bookings", { slotId: slot.slotId, userId, status: "REQUESTED" })).filter((b) => isRequestActive(b, now))
        if (mine.length) throw new OwndError("DUPLICATE_BOOKING", "이 시간에 이미 신청했어요. 사장님 승인을 기다려주세요.", { bookingId: mine[0]!.bookingId })
      }
      if (occ.shared && req.partySize > occ.remainingCapacity)
        throw new OwndError("CAPACITY_EXCEEDED", `이 시간은 ${occ.remainingCapacity}명까지 더 예약할 수 있어요.`, { capacity: slot.capacity, remainingCapacity: occ.remainingCapacity })
      if (!moneyEq(price!.price, expected)) throw new OwndError("PRICE_CHANGED", "가격이 바뀌었어요. 바뀐 가격을 확인해주세요.", { currentPrice: price!.price, priceId: price!.priceId })
      // (D14) 1인 가격이면 시설 금액 = 1인 가격 × 인원. expectedPrice는 화면에 보인 단위 가격
      const unit = (await priceUnits(s, [price!.priceId])).get(price!.priceId) ?? "SLOT"
      const facilityAmount = facilityAmountFor(unit, price!.price, req.partySize)
      // 4) 출처 검증 (검색에서 시작한 예약)
      // (v10) 홈 장소 검색 후보(search_place_candidates)에서 온 예약은 실행만 출처로 저장한다(후보는 실행·시설로 하나로 정해진다)
      let sourceCandidateId: string | null = null
      if (req.sourceCandidateId || req.sourceExecutionId) {
        const exe = req.sourceExecutionId ? await s.get("executions", { executionId: req.sourceExecutionId }) : null
        const cand = req.sourceCandidateId ? await s.get("candidates", { candidateId: req.sourceCandidateId }) : null
        const place = req.sourceCandidateId && !cand ? await s.get("placeCandidates", { placeCandidateId: req.sourceCandidateId }) : null
        const candOk = cand ? cand.executionId === exe?.executionId && cand.facilityId === facility.facilityId : place ? place.executionId === exe?.executionId && place.facilityId === facility.facilityId : !req.sourceCandidateId
        if (!exe || exe.userId !== userId || !candOk) throw new OwndError("VALIDATION_FAILED", "검색 출처 정보가 이 예약과 맞지 않아요.")
        sourceCandidateId = cand ? cand.candidateId : null
      }
      const policy = await currentPolicy(s, facility.cancellationPolicyId)
      const fee: Money = { amount: ctx.config.platformFeeKrw, currency: facilityAmount.currency }
      const booking: Booking = {
        bookingId: newId("booking"),
        userId,
        facilityId: facility.facilityId,
        spaceId: space.spaceId,
        slotId: slot.slotId,
        sourceExecutionId: req.sourceExecutionId ?? null,
        sourceCandidateId,
        channel: req.channel,
        partySize: req.partySize,
        priceId: price!.priceId,
        facilityAmount,
        platformFee: fee,
        totalAmount: { amount: facilityAmount.amount + fee.amount, currency: fee.currency },
        slotStartsAt: slot.startsAt,
        slotEndsAt: slot.endsAt,
        status: approval ? "REQUESTED" : "PENDING_PAYMENT",
        // 결제: 결제 대기 만료 / 승인제: 사장님 승인 마감(이용 시작 + 30분)
        holdExpiresAt: approval
          ? new Date(Date.parse(slot.startsAt) + APPROVAL_GRACE_MINUTES * 60000).toISOString()
          : new Date(now.getTime() + ctx.config.bookingHoldMinutes * 60000).toISOString(),
        cancellationPolicyId: policy.policyId,
        cancellationPolicyVersion: policy.version,
        idempotencyKey: req.idempotencyKey,
        failureReason: null,
        createdAt: at,
        updatedAt: at,
        createdBy: userId,
        schemaVersion: SCHEMA_VERSION,
      }
      await s.insert("bookings", booking)
      if (approval) await notifyBooking(s, booking, "REQUESTED", at)
      return oneDetail(s, booking, now, { kind: "USER", userId })
    })
    await cancelAtPg(ctx, refs)
    return detail
  } catch (e) {
    const slotErr = slotConstraintError(e, sharedSlot)
    if (slotErr) throw slotErr
    if (e instanceof ConstraintViolationError && isUniqueViolation(e, "idempotency_key")) {
      throw new OwndError("IDEMPOTENCY_MISMATCH", "같은 요청 키가 이미 사용됐어요.")
    }
    throw e
  }
}

export async function getBooking(ctx: Ctx, viewer: Viewer, bookingId: string): Promise<BookingDetail> {
  const now = ctx.clock.now()
  return ctx.repo.read(async (s) => {
    const b = await loadBookingFor(s, viewer, bookingId)
    return oneDetail(s, b, now, viewer)
  })
}

export async function myBookings(ctx: Ctx, userId: string): Promise<BookingDetail[]> {
  const now = ctx.clock.now()
  return ctx.repo.read(async (s) => {
    const rows = await s.find("bookings", { userId }, { orderBy: [["createdAt", "desc"]] })
    return bookingDetails(s, rows, now, { kind: "USER", userId })
  })
}

/**
 * (v2) 이용 확인이 필요한 예약: 확정(CONFIRMED) + 이용 시작 시각이 지남 + 이용 완료·노쇼 미확인(이용 기록 없음 또는 입장 확인만).
 * 결제 완료 ≠ 이용 완료이므로 사장님이 이용 완료/노쇼를 확인해야 리뷰·재방문 지표가 생긴다.
 */
export async function needsUsageBookings(s: Store, facilityId: string, now: Date): Promise<Booking[]> {
  const started = await s.find("bookings", { facilityId, status: "CONFIRMED", slotStartsAt: { lte: now.toISOString() } }, { orderBy: [["slotStartsAt", "asc"]] })
  if (!started.length) return []
  const usages = new Map((await s.find("usages", { bookingId: { in: started.map((b) => b.bookingId) } })).map((u) => [u.bookingId, u]))
  return started.filter((b) => {
    const u = usages.get(b.bookingId)
    return !u || u.status === "CHECKED_IN"
  })
}

export async function ownerBookings(ctx: Ctx, operatorId: string, facilityId: string, q: { from?: string; to?: string; status?: string; needsUsage?: boolean }): Promise<BookingDetail[]> {
  const now = ctx.clock.now()
  return ctx.repo.read(async (s) => {
    await assertMembership(s, operatorId, facilityId)
    if (q.needsUsage) {
      // (v2) 이용 확인 필요 뷰: 판정은 needsUsageBookings 한 곳에서(오늘 탭 개수와 같은 규칙)
      return bookingDetails(s, await needsUsageBookings(s, facilityId, now), now, { kind: "OPERATOR", operatorId })
    }
    const f = await mustGet(s.get("facilities", { facilityId }), "시설")
    const range: { gte?: string; lt?: string } = {}
    if (q.from) {
      if (!isLocalDate(q.from)) throw new OwndError("VALIDATION_FAILED", "from 날짜 형식은 YYYY-MM-DD예요.")
      range.gte = localDayBoundsUtc(q.from, f.timezone).from
    }
    if (q.to) {
      if (!isLocalDate(q.to)) throw new OwndError("VALIDATION_FAILED", "to 날짜 형식은 YYYY-MM-DD예요.")
      range.lt = localDayBoundsUtc(q.to, f.timezone).to
    }
    const statuses = q.status ? q.status.split(",").filter(Boolean) : null
    const rows = await s.find(
      "bookings",
      { facilityId, ...(q.from || q.to ? { slotStartsAt: range } : {}), ...(statuses ? { status: { in: statuses as Booking["status"][] } } : {}) },
      { orderBy: [["slotStartsAt", "asc"]] },
    )
    return bookingDetails(s, rows, now, { kind: "OPERATOR", operatorId })
  })
}

// ── 일정 변경 (D4) ───────────────────────────────────────
/**
 * 확정 예약을 같은 시설·같은 종목의 다른 빈 슬롯으로 옮긴다. 예약 ID·결제·취소 정책 버전은 그대로, 슬롯·가격 버전 스냅샷만 바뀐다.
 * 금액이 같은 슬롯만(차액 결제·부분 환불은 실제 PG 정책 확정 후). 동시 변경은 슬롯 점유 부분 유일 인덱스가 막는다.
 */
export async function rescheduleBooking(ctx: Ctx, viewer: Viewer, bookingId: string, req: RescheduleReq): Promise<BookingDetail> {
  const toSlotId = requireString(req.toSlotId, "toSlotId", { max: 80 })
  requireString(req.idempotencyKey, "idempotencyKey", { max: 100 })
  const expected = assertMoney(req.expectedPrice, "expectedPrice", { min: 0 })
  const reason = req.reason === undefined || req.reason === null ? null : requireString(req.reason, "변경 사유", { max: 200, allowEmpty: true }).trim() || null
  const by = viewer.kind
  const actorId = viewer.kind === "OPERATOR" ? viewer.operatorId : viewer.userId
  const now = ctx.clock.now()
  const at = now.toISOString()
  const scope = `reschedule:${bookingId}`
  const hash = requestHash({ bookingId, toSlotId, by })
  let refs: string[] = []
  let sharedTarget = false
  try {
    await ctx.repo.tx(async (s) => {
      if (await findIdempotent(s, scope, req.idempotencyKey, hash)) return
      const b = await loadBookingFor(s, viewer, bookingId, "바꿀")
      const policy = (await s.find("policies", { policyId: b.cancellationPolicyId, version: b.cancellationPolicyVersion }))[0] ?? null
      const usage = await s.get("usages", { bookingId })
      const ok = rescheduleEligibility(b, policy, usage, now, by, isPaymentless(b, await s.find("payments", { bookingId })))
      if (!ok.allowed) throw new OwndError("INVALID_STATE_TRANSITION", ok.reason ?? "일정을 바꿀 수 없어요.", { status: b.status, deadline: ok.deadline })
      if (toSlotId === b.slotId) throw new OwndError("VALIDATION_FAILED", "지금 예약과 같은 시간이에요.")
      refs = await expireHoldsIn(s, now, { slotId: toSlotId })
      const slot = await mustGet(s.get("slots", { slotId: toSlotId }), "슬롯", { slotId: toSlotId })
      if (slot.facilityId !== b.facilityId) throw new OwndError("VALIDATION_FAILED", "같은 시설의 시간으로만 바꿀 수 있어요.")
      const space = await mustGet(s.get("spaces", { spaceId: slot.spaceId }), "공간")
      const oldSpace = await mustGet(s.get("spaces", { spaceId: b.spaceId }), "공간")
      if (space.sport !== oldSpace.sport) throw new OwndError("VALIDATION_FAILED", "같은 종목의 공간으로만 바꿀 수 있어요.")
      const facility = await mustGet(s.get("facilities", { facilityId: slot.facilityId }), "시설")
      const price = await s.get("slotPrices", { slotId: slot.slotId, effectiveTo: null })
      const occ = await occupancyFor(s, slot, space, facility, !!price, price?.priceId ?? null, now, bookingId)
      sharedTarget = occ.shared
      if (occ.availability !== "AVAILABLE") throw new OwndError("SLOT_UNAVAILABLE", "바꾸려는 시간은 지금 예약할 수 없어요.", { availability: occ.availability })
      if (b.partySize > slot.capacity) throw new OwndError("CAPACITY_EXCEEDED", `이 공간은 최대 ${slot.capacity}명까지 이용할 수 있어요.`, { capacity: slot.capacity })
      if (occ.shared && b.partySize > occ.remainingCapacity)
        throw new OwndError("CAPACITY_EXCEEDED", `바꾸려는 시간은 ${occ.remainingCapacity}명까지 더 예약할 수 있어요.`, { capacity: slot.capacity, remainingCapacity: occ.remainingCapacity })
      if (!moneyEq(price!.price, expected)) throw new OwndError("PRICE_CHANGED", "가격이 바뀌었어요. 바뀐 가격을 확인해주세요.", { currentPrice: price!.price, priceId: price!.priceId })
      const unit = (await priceUnits(s, [price!.priceId])).get(price!.priceId) ?? "SLOT"
      const amount = facilityAmountFor(unit, price!.price, b.partySize)
      if (!moneyEq(amount, b.facilityAmount))
        throw new OwndError("PRICE_CHANGED", "금액이 다른 시간으로는 바꿀 수 없어요. 차액 결제·환불은 아직 지원하지 않아요. 취소 후 다시 예약하거나 시설에 문의해주세요.", {
          reason: "RESCHEDULE_PRICE_DIFFERENCE",
          bookedAmount: b.facilityAmount,
          newAmount: amount,
        })
      const changed = await s.update("bookings", { bookingId, slotId: b.slotId, status: "CONFIRMED" }, {
        slotId: slot.slotId,
        spaceId: slot.spaceId,
        priceId: price!.priceId,
        slotStartsAt: slot.startsAt,
        slotEndsAt: slot.endsAt,
        updatedAt: at,
      })
      if (changed !== 1) throw new OwndError("INVALID_STATE_TRANSITION", "예약 상태가 방금 바뀌었어요. 다시 확인해주세요.")
      const row: BookingReschedule = {
        rescheduleId: newId("reschedule"),
        bookingId,
        facilityId: b.facilityId,
        requestedBy: by,
        requesterId: actorId,
        fromSlotId: b.slotId,
        fromSpaceId: b.spaceId,
        fromPriceId: b.priceId,
        fromStartsAt: b.slotStartsAt,
        fromEndsAt: b.slotEndsAt,
        toSlotId: slot.slotId,
        toSpaceId: slot.spaceId,
        toPriceId: price!.priceId,
        toStartsAt: slot.startsAt,
        toEndsAt: slot.endsAt,
        reason,
        createdAt: at,
      }
      await s.insert("bookingReschedules", row)
      await s.insert("idempotency", { scope, key: req.idempotencyKey, requestHash: hash, response: { bookingId, rescheduleId: row.rescheduleId }, createdAt: at })
    })
  } catch (e) {
    const slotErr = slotConstraintError(e, sharedTarget)
    if (slotErr) throw slotErr
    throw e
  }
  await cancelAtPg(ctx, refs)
  return getBooking(ctx, viewer, bookingId)
}

// ── 결제 요청 ─────────────────────────────────────────────
export async function startPayment(ctx: Ctx, userId: string, bookingId: string, req: StartPaymentReq): Promise<StartPaymentRes> {
  requireString(req.idempotencyKey, "idempotencyKey", { max: 100 })
  const method = requireString(req.method ?? "카드 간편결제", "결제 수단", { max: 40 })
  const now = ctx.clock.now()
  const at = now.toISOString()
  let expiredRefs: string[] = []
  const payment = await ctx.repo
    .tx(async (s) => {
      const b = await mustGet(s.get("bookings", { bookingId }), "예약", { bookingId })
      if (b.userId !== userId) throw new OwndError("FORBIDDEN", "내 예약만 결제할 수 있어요.")
      const byKey = await s.get("payments", { idempotencyKey: req.idempotencyKey })
      if (byKey) {
        if (byKey.bookingId !== bookingId) throw new OwndError("IDEMPOTENCY_MISMATCH", "같은 요청 키로 다른 결제가 들어왔어요.")
        return byKey
      }
      if (b.status === "PENDING_PAYMENT" && !isHoldActive(b, now)) {
        expiredRefs = await expireHoldsIn(s, now, { bookingId })
        return null
      }
      if (b.status === "REQUESTED") throw new OwndError("INVALID_STATE_TRANSITION", "사장님 승인으로 확정되는 예약이라 앱에서 결제하지 않아요. 결제는 시설 안내를 따라주세요.", { status: b.status })
      if (b.status !== "PENDING_PAYMENT") throw new OwndError("INVALID_STATE_TRANSITION", `결제할 수 없는 예약 상태예요 (${BOOKING_STATUS_LABEL[b.status]}).`, { status: b.status })
      const open = await s.get("payments", { bookingId, status: "REQUESTED" })
      if (open) return open
      const p: Payment = {
        paymentId: newId("payment"),
        bookingId,
        provider: ctx.pg.provider,
        providerMode: ctx.pg.mode,
        pgReference: null,
        requestedAmount: b.totalAmount,
        approvedAmount: null,
        refundedAmount: { amount: 0, currency: b.totalAmount.currency },
        status: "REQUESTED",
        approvedAt: null,
        failureReason: null,
        idempotencyKey: req.idempotencyKey,
        createdAt: at,
        updatedAt: at,
        createdBy: userId,
        schemaVersion: SCHEMA_VERSION,
      }
      await s.insert("payments", p)
      return p
    })
  if (!payment) {
    await cancelAtPg(ctx, expiredRefs)
    throw new OwndError("HOLD_EXPIRED", "결제 대기 시간이 지나 예약이 만료됐어요. 다시 예약해주세요.")
  }
  // PG 결제창 생성(트랜잭션 밖: 외부 호출)
  const checkout = await ctx.pg.createCheckout({ paymentId: payment.paymentId, bookingId, amount: payment.requestedAmount, idempotencyKey: payment.idempotencyKey, method })
  const saved = await ctx.repo.tx(async (s) => {
    if (!payment.pgReference) await s.update("payments", { paymentId: payment.paymentId, pgReference: null }, { pgReference: checkout.pgReference, updatedAt: nowIso(ctx) })
    return (await s.get("payments", { paymentId: payment.paymentId }))!
  })
  return { payment: saved, checkoutUrl: checkout.checkoutUrl, providerMode: ctx.pg.mode }
}

// ── PG 웹훅 ───────────────────────────────────────────────
export interface WebhookResult {
  paymentId: string
  paymentStatus: Payment["status"]
  bookingStatus: Booking["status"]
  changed: boolean
  autoRefund: boolean
}

export async function handlePgWebhook(ctx: Ctx, headers: Record<string, string | undefined>, rawBody: string): Promise<WebhookResult> {
  if (!ctx.pg.verifyWebhook(headers, rawBody)) throw new OwndError("UNAUTHENTICATED", "PG 웹훅 서명이 올바르지 않아요.")
  let body: { pgReference?: string }
  try {
    body = JSON.parse(rawBody)
  } catch {
    throw new OwndError("VALIDATION_FAILED", "웹훅 본문이 JSON이 아니에요.")
  }
  const pgReference = requireString(body.pgReference, "pgReference")
  // 웹훅 본문을 믿지 않고 PG에 재조회
  const truth = await ctx.pg.fetchStatus(pgReference)
  const now = ctx.clock.now()
  const at = now.toISOString()
  let refundNeeded: { paymentId: string; bookingId: string; amount: Money } | null = null
  const result = await ctx.repo.tx(async (s): Promise<WebhookResult> => {
    const p = await mustGet(s.get("payments", { pgReference }), "결제", { pgReference })
    const b = (await s.get("bookings", { bookingId: p.bookingId }))!
    let changed = false
    let autoRefund = false
    if (truth.status === "APPROVED") {
      const amountOk = moneyEq(truth.approvedAmount, p.requestedAmount)
      if (p.status === "REQUESTED" || p.status === "CANCELLED" || p.status === "FAILED") {
        await s.update("payments", { paymentId: p.paymentId }, {
          status: "APPROVED",
          approvedAmount: truth.approvedAmount,
          approvedAt: truth.approvedAt ?? at,
          failureReason: amountOk ? (p.status === "REQUESTED" ? null : `${p.status} 이후 PG 승인 확인 → 자동 환불`) : "승인 금액 불일치 → 자동 환불",
          updatedAt: at,
        })
        changed = true
        if (amountOk && b.status === "PENDING_PAYMENT") {
          await s.update("bookings", { bookingId: b.bookingId }, { status: "CONFIRMED", holdExpiresAt: null, updatedAt: at })
        } else {
          // 만료·취소된 예약에 늦게 도착한 승인, 또는 금액 불일치 → 전액 자동 환불
          autoRefund = true
          refundNeeded = { paymentId: p.paymentId, bookingId: b.bookingId, amount: truth.approvedAmount! }
          if (b.status === "PENDING_PAYMENT") await s.update("bookings", { bookingId: b.bookingId }, { status: "PAYMENT_FAILED", failureReason: "승인 금액 불일치", updatedAt: at })
        }
      }
    } else if (truth.status === "FAILED" || truth.status === "CANCELLED") {
      if (p.status === "REQUESTED") {
        await s.update("payments", { paymentId: p.paymentId }, { status: truth.status === "FAILED" ? "FAILED" : "CANCELLED", failureReason: truth.status === "FAILED" ? "PG 결제 실패" : "PG 결제 취소", updatedAt: at })
        changed = true
        if (b.status === "PENDING_PAYMENT") {
          await s.update("bookings", { bookingId: b.bookingId }, { status: truth.status === "FAILED" ? "PAYMENT_FAILED" : "EXPIRED", failureReason: truth.status === "FAILED" ? "결제 실패" : "결제 취소", updatedAt: at })
        }
      }
    }
    const p2 = (await s.get("payments", { paymentId: p.paymentId }))!
    const b2 = (await s.get("bookings", { bookingId: b.bookingId }))!
    return { paymentId: p.paymentId, paymentStatus: p2.status, bookingStatus: b2.status, changed, autoRefund }
  })
  if (refundNeeded) {
    const r = refundNeeded as { paymentId: string; bookingId: string; amount: Money }
    await issueRefund(ctx, { ...r, cancellationId: null, idempotencyKey: `auto-refund:${r.paymentId}` })
  }
  return result
}

// ── 환불 ─────────────────────────────────────────────────
export async function issueRefund(ctx: Ctx, input: { paymentId: string; bookingId: string; cancellationId: string | null; amount: Money; idempotencyKey: string }): Promise<Refund> {
  const at = nowIso(ctx)
  let refund: Refund
  try {
    refund = await ctx.repo.tx(async (s) => {
      const prior = await s.get("refunds", { idempotencyKey: input.idempotencyKey })
      if (prior) return prior
      const p = await mustGet(s.get("payments", { paymentId: input.paymentId }), "결제")
      if (!p.approvedAmount) throw new OwndError("INVALID_STATE_TRANSITION", "승인되지 않은 결제는 환불할 수 없어요.")
      if (!Number.isSafeInteger(input.amount.amount) || input.amount.amount <= 0) throw new OwndError("VALIDATION_FAILED", "환불 금액은 0원보다 커야 해요.")
      const used = (await s.find("refunds", { paymentId: p.paymentId, status: { in: ["REQUESTED", "SUCCEEDED"] } })).reduce((a, r) => a + r.amount.amount, 0)
      if (used + input.amount.amount > p.approvedAmount.amount)
        throw new OwndError("REFUND_EXCEEDS_PAYMENT", "환불 합계가 결제 금액을 넘을 수 없어요.", { approved: p.approvedAmount.amount, alreadyRefunded: used, requested: input.amount.amount })
      const r: Refund = {
        refundId: newId("refund"),
        paymentId: p.paymentId,
        bookingId: input.bookingId,
        cancellationId: input.cancellationId,
        amount: input.amount,
        status: "REQUESTED",
        pgReference: null,
        idempotencyKey: input.idempotencyKey,
        requestedAt: at,
        completedAt: null,
        failureReason: null,
      }
      await s.insert("refunds", r)
      return r
    })
  } catch (e) {
    if (e instanceof ConstraintViolationError && e.constraint === "REFUND_EXCEEDS_PAYMENT")
      throw new OwndError("REFUND_EXCEEDS_PAYMENT", "환불 합계가 결제 금액을 넘을 수 없어요. (DB 제약)", { source: "db-trigger" })
    throw e
  }
  if (refund.status !== "REQUESTED") return refund
  const payment = await ctx.repo.read((s) => s.get("payments", { paymentId: refund.paymentId }))
  let pgRes: { refundReference: string; status: "SUCCEEDED" | "FAILED"; failureReason?: string }
  try {
    pgRes = await ctx.pg.refund({ pgReference: payment!.pgReference!, amount: refund.amount, idempotencyKey: refund.idempotencyKey })
  } catch (e) {
    pgRes = { refundReference: "", status: "FAILED", failureReason: e instanceof Error ? e.message : "PG 환불 오류" }
  }
  return ctx.repo.tx(async (s) => {
    const cur = (await s.get("refunds", { refundId: refund.refundId }))!
    if (cur.status !== "REQUESTED") return cur
    const done = nowIso(ctx)
    await s.update("refunds", { refundId: cur.refundId }, { status: pgRes.status, pgReference: pgRes.refundReference || null, completedAt: done, failureReason: pgRes.failureReason ?? null })
    if (pgRes.status === "SUCCEEDED") {
      const p = (await s.get("payments", { paymentId: cur.paymentId }))!
      const refunded = p.refundedAmount.amount + cur.amount.amount
      const status = refunded >= (p.approvedAmount?.amount ?? 0) ? "REFUNDED" : "PARTIALLY_REFUNDED"
      await s.update("payments", { paymentId: p.paymentId }, { refundedAmount: { amount: refunded, currency: p.refundedAmount.currency }, status, updatedAt: done })
    }
    return (await s.get("refunds", { refundId: cur.refundId }))!
  })
}

// ── 승인제: 사장님 승인·거절 ─────────────────────────────
/**
 * 신청(REQUESTED)을 승인해 확정한다. 마감(이용 시작 + 30분) 전, 시설 사업자만.
 * - 1회 대관가: 이미 확정된 팀이 있으면 거절. 승인하면 같은 시간의 다른 신청은 자동으로 마감(REJECTED)
 * - 1인 가격: 남은 정원 안에서만. 승인 후 남은 정원보다 인원이 많은 신청은 자동으로 마감
 * 확정 점유는 DB 슬롯 점유 제약(007 정원 트리거 / v6 부분 유일 인덱스)이 최종 방어한다.
 */
export async function approveBooking(ctx: Ctx, operatorId: string, bookingId: string): Promise<BookingDetail> {
  const now = ctx.clock.now()
  const at = now.toISOString()
  let shared = false
  let lapsed = false
  try {
    await ctx.repo.tx(async (s) => {
      const b = await loadBookingFor(s, { kind: "OPERATOR", operatorId }, bookingId)
      if (b.status === "CONFIRMED") return // 같은 승인 재요청(멱등)
      if (b.status !== "REQUESTED") throw new OwndError("INVALID_STATE_TRANSITION", `승인할 수 없는 예약 상태예요 (${BOOKING_STATUS_LABEL[b.status]}).`, { status: b.status })
      if (!isRequestActive(b, now)) {
        await expireHoldsIn(s, now, { bookingId }) // 만료 기록은 커밋하고 아래에서 오류로 알린다
        lapsed = true
        return
      }
      await expireHoldsIn(s, now, { slotId: b.slotId })
      const slot = await mustGet(s.get("slots", { slotId: b.slotId }), "슬롯")
      const space = await mustGet(s.get("spaces", { spaceId: slot.spaceId }), "공간")
      const facility = await mustGet(s.get("facilities", { facilityId: slot.facilityId }), "시설")
      if (!isOperatingDay(facility, slot.startsAt))
        throw new OwndError("SLOT_UNAVAILABLE", "휴무일이라 승인할 수 없어요. 운영일을 다시 확인하거나 신청을 거절해주세요.", { availability: "CLOSED" })
      if (slot.status !== "OPEN" || space.status !== "ACTIVE" || facility.status !== "ACTIVE")
        throw new OwndError("SLOT_UNAVAILABLE", "닫혀 있는 시간이라 승인할 수 없어요. 시간을 다시 열거나 신청을 거절해주세요.", { slotStatus: slot.status })
      const units = await priceUnits(s, [b.priceId])
      shared = units.get(b.priceId) === "PER_PERSON"
      const occupying = await s.find("bookings", { slotId: b.slotId, status: { in: [...SLOT_OCCUPYING_BOOKING_STATUS] } })
      const active = occupying.filter((x) => x.status !== "PENDING_PAYMENT" || isHoldActive(x, now))
      const otherUnits = await priceUnits(s, active.map((x) => x.priceId))
      const used = active.reduce((a, x) => a + x.partySize, 0)
      if (!shared && active.length) throw new OwndError("SLOT_UNAVAILABLE", "이 시간은 이미 다른 팀이 확정됐어요.", { availability: "BOOKED" })
      if (shared && active.some((x) => otherUnits.get(x.priceId) !== "PER_PERSON")) throw new OwndError("SLOT_UNAVAILABLE", "이 시간은 이미 대관으로 확정됐어요.", { availability: "BOOKED" })
      if (shared && used + b.partySize > slot.capacity)
        throw new OwndError("CAPACITY_EXCEEDED", `남은 정원(${Math.max(0, slot.capacity - used)}명)보다 신청 인원이 많아요.`, { capacity: slot.capacity, remainingCapacity: Math.max(0, slot.capacity - used) })
      assertTransition("예약", BOOKING_TRANSITIONS, b.status, "CONFIRMED")
      const changed = await s.update("bookings", { bookingId, status: "REQUESTED" }, { status: "CONFIRMED", holdExpiresAt: null, updatedAt: at })
      if (changed !== 1) throw new OwndError("INVALID_STATE_TRANSITION", "예약 상태가 방금 바뀌었어요. 다시 확인해주세요.")
      await notifyBooking(s, b, "APPROVED", at)
      // 같은 시간의 다른 신청 마감
      const remaining = shared ? slot.capacity - used - b.partySize : 0
      for (const r of await s.find("bookings", { slotId: b.slotId, status: "REQUESTED" })) {
        if (r.bookingId === bookingId) continue
        if (shared && r.partySize <= remaining) continue
        const why = shared ? "정원이 차서 마감됐어요" : "다른 신청이 승인되어 마감됐어요"
        await s.update("bookings", { bookingId: r.bookingId, status: "REQUESTED" }, { status: "REJECTED", failureReason: why, holdExpiresAt: null, updatedAt: at })
        await notifyBooking(s, r, "REJECTED", at, why)
      }
    })
  } catch (e) {
    const slotErr = slotConstraintError(e, shared)
    if (slotErr) throw slotErr
    throw e
  }
  if (lapsed) throw new OwndError("INVALID_STATE_TRANSITION", "승인 시간(이용 시작 + 30분)이 지나 만료된 신청이에요.", { status: "EXPIRED" })
  return getBooking(ctx, { kind: "OPERATOR", operatorId }, bookingId)
}

/** 신청(REQUESTED)을 거절한다. 사유는 이용자에게 보인다(선택) */
export async function rejectBooking(ctx: Ctx, operatorId: string, bookingId: string, input: { reason?: string | null } = {}): Promise<BookingDetail> {
  const reason = input.reason === undefined || input.reason === null ? null : requireString(input.reason, "거절 사유", { max: 200, allowEmpty: true }).trim() || null
  const now = ctx.clock.now()
  const at = now.toISOString()
  await ctx.repo.tx(async (s) => {
    const b = await loadBookingFor(s, { kind: "OPERATOR", operatorId }, bookingId)
    if (b.status === "REJECTED") return // 멱등
    if (b.status !== "REQUESTED") throw new OwndError("INVALID_STATE_TRANSITION", `거절할 수 없는 예약 상태예요 (${BOOKING_STATUS_LABEL[b.status]}).`, { status: b.status })
    assertTransition("예약", BOOKING_TRANSITIONS, b.status, "REJECTED")
    await s.update("bookings", { bookingId, status: "REQUESTED" }, { status: "REJECTED", failureReason: reason ?? "사장님이 거절했어요", holdExpiresAt: null, updatedAt: at })
    await notifyBooking(s, b, "REJECTED", at, reason)
  })
  return getBooking(ctx, { kind: "OPERATOR", operatorId }, bookingId)
}

// ── 취소 ─────────────────────────────────────────────────
export async function cancelBooking(ctx: Ctx, viewer: Viewer, bookingId: string, input: { reason?: string; idempotencyKey: string }): Promise<BookingDetail> {
  requireString(input.idempotencyKey, "idempotencyKey", { max: 100 })
  const reason = (input.reason ?? "").trim() || (viewer.kind === "OPERATOR" ? "사업자 취소" : "사용자 취소")
  const by: CancelledBy = viewer.kind === "OPERATOR" ? "OPERATOR" : "USER"
  const actorId = viewer.kind === "OPERATOR" ? viewer.operatorId : viewer.userId
  const now = ctx.clock.now()
  const at = now.toISOString()
  const scope = `cancel:${bookingId}`
  const hash = requestHash({ bookingId, by })
  let pgCancel: string[] = []
  let refundPlan: { paymentId: string; amount: Money; cancellationId: string } | null = null
  let lapsed = false
  await ctx.repo.tx(async (s) => {
    if (await findIdempotent(s, scope, input.idempotencyKey, hash)) return
    const b = await loadBookingFor(s, viewer, bookingId, "취소할")
    const policy = (await s.find("policies", { policyId: b.cancellationPolicyId, version: b.cancellationPolicyVersion }))[0]
    let cancellation: Cancellation
    const pays = await s.find("payments", { bookingId })
    const noMoney = (refundRate = 0): Cancellation => ({
      cancellationId: newId("cancellation"),
      bookingId,
      requestedBy: by,
      requesterId: actorId,
      reason,
      policyId: b.cancellationPolicyId,
      policyVersion: b.cancellationPolicyVersion,
      refundRate,
      expectedRefund: { amount: 0, currency: b.totalAmount.currency },
      status: "ACCEPTED",
      requestedAt: at,
      decidedAt: at,
    })
    if (isPaymentless(b, pays) && (b.status === "REQUESTED" || b.status === "CONFIRMED")) {
      // 승인제(앱 결제 없음): 이용자는 시작 30분 전까지, 사업자는 시작 전까지. 금액 처리는 시설 안내를 따른다
      if (b.status === "REQUESTED" && !isRequestActive(b, now)) {
        await expireHoldsIn(s, now, { bookingId }) // 만료 기록은 커밋하고 아래에서 오류로 알린다
        lapsed = true
        return
      }
      if (b.status === "CONFIRMED" && (await s.get("usages", { bookingId }))) throw new OwndError("INVALID_STATE_TRANSITION", "이용 확인이 시작된 예약은 취소할 수 없어요. 시설에 문의해주세요.")
      const deadline = by === "USER" ? userCancelDeadline(b) : b.slotStartsAt
      if (now.getTime() >= Date.parse(deadline))
        throw new OwndError("INVALID_STATE_TRANSITION", by === "USER" ? `이용 ${USER_CANCEL_CUTOFF_MINUTES}분 전까지만 앱에서 취소할 수 있어요. 시설에 직접 연락해주세요.` : "이용 시작 시각이 지나 취소할 수 없어요. 노쇼는 이용 확인에서 처리해주세요.", { deadline })
      assertTransition("예약", BOOKING_TRANSITIONS, b.status, "CANCELLED")
      cancellation = noMoney()
    } else if (b.status === "PENDING_PAYMENT") {
      assertTransition("예약", BOOKING_TRANSITIONS, b.status, "CANCELLED")
      cancellation = {
        cancellationId: newId("cancellation"),
        bookingId,
        requestedBy: by,
        requesterId: actorId,
        reason,
        policyId: b.cancellationPolicyId,
        policyVersion: b.cancellationPolicyVersion,
        refundRate: 0,
        expectedRefund: { amount: 0, currency: b.totalAmount.currency },
        status: "ACCEPTED",
        requestedAt: at,
        decidedAt: at,
      }
      for (const p of await s.find("payments", { bookingId, status: "REQUESTED" })) {
        await s.update("payments", { paymentId: p.paymentId }, { status: "CANCELLED", failureReason: "결제 전 예약 취소", updatedAt: at })
        if (p.pgReference) pgCancel.push(p.pgReference)
      }
    } else if (b.status === "CONFIRMED") {
      const approved = (await s.find("payments", { bookingId, status: { in: ["APPROVED", "PARTIALLY_REFUNDED"] } }))[0]
      const paid = approved?.approvedAmount ?? { amount: 0, currency: b.totalAmount.currency }
      const q = quoteRefund(policy, b.slotStartsAt, now, paid, by)
      if (!q.allowed) throw new OwndError("INVALID_STATE_TRANSITION", q.reason)
      cancellation = {
        cancellationId: newId("cancellation"),
        bookingId,
        requestedBy: by,
        requesterId: actorId,
        reason,
        policyId: b.cancellationPolicyId,
        policyVersion: b.cancellationPolicyVersion,
        refundRate: q.refundRate,
        expectedRefund: q.refundAmount,
        status: "ACCEPTED",
        requestedAt: at,
        decidedAt: at,
      }
      if (approved && q.refundAmount.amount > 0) refundPlan = { paymentId: approved.paymentId, amount: q.refundAmount, cancellationId: cancellation.cancellationId }
    } else {
      throw new OwndError("INVALID_STATE_TRANSITION", `취소할 수 없는 예약 상태예요 (${BOOKING_STATUS_LABEL[b.status]}).`, { status: b.status })
    }
    await s.insert("cancellations", cancellation)
    await s.update("bookings", { bookingId }, { status: "CANCELLED", holdExpiresAt: null, updatedAt: at })
    await notifyBooking(s, b, by === "USER" ? "CANCELLED_BY_USER" : "CANCELLED_BY_OPERATOR", at, (input.reason ?? "").trim() || null)
    await s.insert("idempotency", { scope, key: input.idempotencyKey, requestHash: hash, response: { bookingId, cancellationId: cancellation.cancellationId }, createdAt: at })
  })
  if (lapsed) throw new OwndError("INVALID_STATE_TRANSITION", "승인 시간이 지나 이미 만료된 신청이에요.", { status: "EXPIRED" })
  await cancelAtPg(ctx, pgCancel)
  if (refundPlan) {
    const r = refundPlan as { paymentId: string; amount: Money; cancellationId: string }
    await issueRefund(ctx, { paymentId: r.paymentId, bookingId, cancellationId: r.cancellationId, amount: r.amount, idempotencyKey: `refund:${r.cancellationId}` })
  }
  return getBooking(ctx, viewer, bookingId)
}

// ── 이용 확인 ─────────────────────────────────────────────
export async function recordUsage(ctx: Ctx, operatorId: string, bookingId: string, status: UsageStatus): Promise<BookingDetail> {
  if (!["CHECKED_IN", "COMPLETED", "NO_SHOW"].includes(status)) throw new OwndError("VALIDATION_FAILED", "이용 상태는 CHECKED_IN, COMPLETED, NO_SHOW 중 하나예요.")
  const now = ctx.clock.now()
  const at = now.toISOString()
  await ctx.repo.tx(async (s) => {
    const b = await loadBookingFor(s, { kind: "OPERATOR", operatorId }, bookingId)
    if (b.status !== "CONFIRMED") throw new OwndError("INVALID_STATE_TRANSITION", "확정된 예약만 이용 확인을 할 수 있어요. (결제 완료 ≠ 이용 완료)", { status: b.status })
    const startMs = Date.parse(b.slotStartsAt)
    if (status === "CHECKED_IN" && now.getTime() < startMs - 60 * 60000) throw new OwndError("INVALID_STATE_TRANSITION", "입장 확인은 이용 시작 1시간 전부터 할 수 있어요.")
    if (status !== "CHECKED_IN" && now.getTime() < startMs) throw new OwndError("INVALID_STATE_TRANSITION", "이용 시작 시각 이후에 이용 완료·노쇼를 확인할 수 있어요.")
    const usage = await s.get("usages", { bookingId })
    assertTransition("이용", USAGE_TRANSITIONS, usage ? usage.status : "NONE", status)
    if (usage) {
      await s.update("usages", { usageId: usage.usageId }, {
        status,
        confirmedBy: operatorId,
        checkedInAt: status === "CHECKED_IN" ? at : usage.checkedInAt,
        completedAt: status === "COMPLETED" ? at : usage.completedAt,
      })
    } else {
      await s.insert("usages", {
        usageId: newId("usage"),
        bookingId,
        facilityId: b.facilityId,
        status,
        evidence: "OPERATOR_CHECK",
        confirmedBy: operatorId,
        checkedInAt: status === "CHECKED_IN" ? at : null,
        completedAt: status === "COMPLETED" ? at : null,
        createdAt: at,
      })
    }
    if (status === "COMPLETED") {
      assertTransition("예약", BOOKING_TRANSITIONS, b.status, "COMPLETED")
      await s.update("bookings", { bookingId }, { status: "COMPLETED", updatedAt: at })
    }
  })
  return getBooking(ctx, { kind: "OPERATOR", operatorId }, bookingId)
}
