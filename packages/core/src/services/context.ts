// 서비스 공통 의존성(포트만)과 공통 도우미.
import type { Geocoder, JevClient, ObjectStorage, PaymentGateway } from "../ports/external.ts"
import type { Repository, Store, IdempotencyRecord } from "../ports/repository.ts"
import { ConstraintViolationError } from "../ports/repository.ts"
import type {
  Booking,
  Facility,
  FacilityChangeLog,
  IsoUtc,
  Money,
  SlotPrice,
  SlotView,
  Slot,
  Space,
} from "../contract/entities.ts"
import type { ActorType, ChangeTarget, ChangeType, PricingUnit } from "../contract/enums.ts"
import { SLOT_OCCUPYING_BOOKING_STATUS } from "../contract/enums.ts"
import { OwndError } from "../contract/errors.ts"
import { newId } from "../contract/ids.ts"
import { isOperatingDay, slotOccupancy } from "../domain/availability.ts"
import type { StoredPolicy } from "../ports/repository.ts"

export interface ServiceConfig {
  /**
   * 예약 방식. approval(기본 운영): 신청 → 사장님 승인 → 확정, 앱 결제 없음(결제·취소·노쇼 금액은 시설 안내에 따라 현장에서).
   * payment: 결제 대기 → PG 승인 → 확정(실제 PG 연결 후). 생략 = payment(기존 테스트·결제 경로 호환)
   */
  bookingFlow?: "approval" | "payment"
  platformFeeKrw: number
  bookingHoldMinutes: number
  metricsMinSample: number
  reviewConfidenceThreshold: number
  searchRawRetentionDays: number
}

/** 시계: 개발용 시간 이동(offset)을 지원한다. 운영에서는 offset=0 고정 */
export class AppClock {
  offsetMs = 0
  now(): Date {
    return new Date(Date.now() + this.offsetMs)
  }
}

/** 요청한 사람: 이용자 또는 사업자 */
export type Viewer = { kind: "USER"; userId: string } | { kind: "OPERATOR"; operatorId: string }

export interface Ctx {
  repo: Repository
  storage: ObjectStorage
  judge: JevClient
  pg: PaymentGateway
  geocoder: Geocoder
  clock: AppClock
  config: ServiceConfig
}

export function nowIso(ctx: Ctx): IsoUtc {
  return ctx.clock.now().toISOString()
}

export async function mustGet<T>(p: Promise<T | null>, what: string, details?: Record<string, unknown>): Promise<T> {
  const v = await p
  if (!v) throw new OwndError("NOT_FOUND", `${what}을(를) 찾을 수 없어요.`, details)
  return v
}

/** 사업자 권한: 멤버십이 있는 시설만 */
export async function assertMembership(s: Store, operatorId: string, facilityId: string): Promise<void> {
  const m = await s.get("memberships", { operatorId, facilityId })
  if (!m) throw new OwndError("FORBIDDEN", "이 시설에 접근할 권한이 없어요.", { facilityId })
}

/** 예약자 이름 마스킹: "김민수" → "김○○" */
export function maskName(name: string): string {
  const n = name.trim()
  if (!n) return "○○"
  return `${n[0]}${"○".repeat(Math.max(2, Math.min(3, n.length - 1)))}`
}

export async function currentPrices(s: Store, slotIds: string[]): Promise<Map<string, SlotPrice>> {
  const out = new Map<string, SlotPrice>()
  for (let i = 0; i < slotIds.length; i += 500) {
    const chunk = slotIds.slice(i, i + 500)
    for (const p of await s.find("slotPrices", { slotId: { in: chunk }, effectiveTo: null })) out.set(p.slotId, p)
  }
  return out
}

/** (v6 D14) 가격 버전별 단위. 단위 행이 없으면 SLOT(1회 대관가) */
export async function priceUnits(s: Store, priceIds: string[]): Promise<Map<string, PricingUnit>> {
  const out = new Map<string, PricingUnit>()
  const ids = [...new Set(priceIds)]
  for (let i = 0; i < ids.length; i += 500) for (const u of await s.find("slotPriceUnits", { priceId: { in: ids.slice(i, i + 500) } })) out.set(u.priceId, u.pricingUnit)
  return out
}

/** (v6 D14) 인원 기준 시설 금액: PER_PERSON이면 단위 가격 × 인원 */
export function facilityAmountFor(unit: PricingUnit, unitPrice: Money, partySize: number): Money {
  return unit === "PER_PERSON" ? { amount: unitPrice.amount * partySize, currency: unitPrice.currency } : unitPrice
}

export async function occupyingBookings(s: Store, slotIds: string[]): Promise<Map<string, Booking[]>> {
  const out = new Map<string, Booking[]>()
  for (let i = 0; i < slotIds.length; i += 500) {
    const chunk = slotIds.slice(i, i + 500)
    for (const b of await s.find("bookings", { slotId: { in: chunk }, status: { in: [...SLOT_OCCUPYING_BOOKING_STATUS] } })) {
      const arr = out.get(b.slotId) ?? []
      arr.push(b)
      out.set(b.slotId, arr)
    }
  }
  return out
}

/** 슬롯 목록 → 가용성·현재 가격을 붙인 SlotView (단일 가용성 규칙) */
export async function buildSlotViews(s: Store, slots: Slot[], now: Date, cache?: { spaces?: Map<string, Space>; facilities?: Map<string, Facility> }): Promise<Array<SlotView & { spaceName: string; occupying: Booking[] }>> {
  if (!slots.length) return []
  const ids = slots.map((x) => x.slotId)
  const prices = await currentPrices(s, ids)
  const occ = await occupyingBookings(s, ids)
  // 현재 가격과 점유 예약(가격 스냅샷)의 단위를 한 번에 읽는다 — 예약의 정원 공유 여부는 그 예약이 고정한 가격 버전으로 정한다
  const units = await priceUnits(s, [...[...prices.values()].map((p) => p.priceId), ...[...occ.values()].flat().map((b) => b.priceId)])
  const spaces = cache?.spaces ?? new Map((await s.find("spaces", { spaceId: { in: [...new Set(slots.map((x) => x.spaceId))] } })).map((x) => [x.spaceId, x]))
  const facilities =
    cache?.facilities ?? new Map((await s.find("facilities", { facilityId: { in: [...new Set(slots.map((x) => x.facilityId))] } })).map((x) => [x.facilityId, x]))
  return slots.map((slot) => {
    const price = prices.get(slot.slotId) ?? null
    const space = spaces.get(slot.spaceId)
    const facility = facilities.get(slot.facilityId)
    const bookings = occ.get(slot.slotId) ?? []
    const unit: PricingUnit = (price && units.get(price.priceId)) || "SLOT"
    const o = slotOccupancy({
      slot,
      spaceActive: space?.status === "ACTIVE",
      facilityActive: facility?.status === "ACTIVE" && isOperatingDay(facility, slot.startsAt),
      bookings: bookings.map((b) => ({ status: b.status, holdExpiresAt: b.holdExpiresAt, partySize: b.partySize, shared: units.get(b.priceId) === "PER_PERSON" })),
      hasPrice: !!price,
      sharedPrice: unit === "PER_PERSON",
      now,
    })
    return {
      ...slot,
      currentPrice: price ? price.price : null,
      priceId: price ? price.priceId : null,
      pricingUnit: unit,
      ...occupancyView(o),
      spaceName: space?.name ?? "",
      occupying: bookings,
    }
  })
}

function occupancyView(o: ReturnType<typeof slotOccupancy>): Pick<SlotView, "availability" | "remainingCapacity" | "occupiedPartySize"> {
  return { availability: o.availability, remainingCapacity: o.remainingCapacity, occupiedPartySize: o.occupiedPartySize }
}

export function stripOccupying<T extends { occupying: unknown }>(v: T): Omit<T, "occupying"> {
  const { occupying: _o, ...rest } = v
  return rest
}

export async function logChange(
  s: Store,
  e: { facilityId: string; targetType: ChangeTarget; targetId: string; changeType: ChangeType; before: unknown; after: unknown; reason: string | null; actorType: ActorType; actorId: string; at: IsoUtc },
): Promise<FacilityChangeLog> {
  const row: FacilityChangeLog = {
    changeId: newId("change"),
    facilityId: e.facilityId,
    targetType: e.targetType,
    targetId: e.targetId,
    changeType: e.changeType,
    before: e.before ?? null,
    after: e.after ?? null,
    reason: e.reason,
    actorType: e.actorType,
    actorId: e.actorId,
    changedAt: e.at,
  }
  await s.insert("changeLog", row)
  return row
}

export async function currentPolicy(s: Store, policyId: string): Promise<StoredPolicy> {
  const rows = await s.find("policies", { policyId }, { orderBy: [["version", "desc"]], limit: 1 })
  if (!rows[0]) throw new OwndError("NOT_FOUND", "취소 정책을 찾을 수 없어요.", { policyId })
  return rows[0]
}

/** 요청 본문 해시(멱등키 재사용 검증용). 순서 고정 JSON */
export function requestHash(v: unknown): string {
  const stable = (x: unknown): unknown =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.keys(x as object).sort().map((k) => [k, stable((x as Record<string, unknown>)[k])]))
      : Array.isArray(x)
        ? x.map(stable)
        : x
  return JSON.stringify(stable(v))
}

/** 멱등 기록 조회: 같은 키·다른 본문이면 IDEMPOTENCY_MISMATCH */
export async function findIdempotent(s: Store, scope: string, key: string, hash: string): Promise<IdempotencyRecord | null> {
  const r = await s.get("idempotency", { scope, key })
  if (!r) return null
  if (r.requestHash !== hash) throw new OwndError("IDEMPOTENCY_MISMATCH", "같은 요청 키로 다른 내용이 들어왔어요.", { scope })
  return r
}

export function isUniqueViolation(e: unknown, needle?: string): boolean {
  return e instanceof ConstraintViolationError && e.kind === "UNIQUE" && (!needle || e.constraint.includes(needle) || e.message.includes(needle))
}

export function requireString(v: unknown, field: string, opts: { max?: number; allowEmpty?: boolean } = {}): string {
  if (typeof v !== "string" || (!opts.allowEmpty && !v.trim())) throw new OwndError("VALIDATION_FAILED", `${field}을(를) 입력해주세요.`, { field })
  if (opts.max && v.length > opts.max) throw new OwndError("VALIDATION_FAILED", `${field}은(는) ${opts.max}자 이하로 입력해주세요.`, { field })
  return v
}

