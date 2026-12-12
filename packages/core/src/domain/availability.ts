// 슬롯 가용성 단일 규칙 (CONTRACT.md 3절). 서버의 모든 경로(목록·상세·검색·예약·사장님 시간표)가 이 함수만 쓴다.
import type { Booking, Facility, Slot } from "../contract/entities.ts"
import type { SlotAvailability } from "../contract/enums.ts"
import { toLocalParts } from "./time.ts"

/** 기존 시간표도 현재 휴무 설정을 따른다. 요일은 UTC가 아닌 시설 현지 날짜 기준. */
export function isOperatingDay(facility: Pick<Facility, "operatingHours" | "timezone">, startsAt: string): boolean {
  const weekday = String(toLocalParts(startsAt, facility.timezone).weekday) as keyof Facility["operatingHours"]
  return facility.operatingHours[weekday] != null
}

export interface AvailabilityInput {
  slot: Pick<Slot, "status" | "startsAt"> & Partial<Pick<Slot, "capacity">>
  spaceActive: boolean
  facilityActive: boolean
  /** 이 슬롯에 걸린 점유 상태 예약들(PENDING_PAYMENT/CONFIRMED/COMPLETED). shared = 그 예약의 가격 스냅샷이 1인 가격(정원 공유) */
  bookings: Array<Pick<Booking, "status" | "holdExpiresAt"> & Partial<Pick<Booking, "partySize">> & { shared?: boolean }>
  hasPrice: boolean
  /** (D14) 지금 가격이 1인 가격이면 true — 새 예약이 정원을 나눠 쓴다 */
  sharedPrice?: boolean
  now: Date
}

export interface SlotOccupancy {
  availability: SlotAvailability
  /** 지금 더 받을 수 있는 인원(정원 공유 슬롯: 정원 − 유효 점유 인원, 단독 슬롯: 예약 가능하면 정원 아니면 0) */
  remainingCapacity: number
  /** 유효 점유(확정·이용 완료·유효한 결제 대기) 인원 합 */
  occupiedPartySize: number
  /** 이 슬롯이 지금 정원 공유로 예약을 받는지 */
  shared: boolean
}

function isActive(b: Pick<Booking, "status" | "holdExpiresAt">, now: Date): boolean {
  return b.status === "CONFIRMED" || b.status === "COMPLETED" || isHoldActive(b, now)
}

/**
 * (D14) 가용성 + 남은 인원. 규칙
 * - 단독(1회 대관가) 예약이 하나라도 유효하면, 또는 지금 가격이 1회 대관가인데 유효 예약이 있으면 → 기존 규칙(BOOKED/HELD)
 * - 1인 가격 슬롯에 1인 가격 예약만 있으면 → 정원(capacity)까지 여러 팀. 가득 차면 확정 인원만으로 찼으면 BOOKED, 결제 대기가 섞였으면 HELD
 */
export function slotOccupancy(i: AvailabilityInput): SlotOccupancy {
  const capacity = i.slot.capacity ?? 0
  const active = i.bookings.filter((b) => isActive(b, i.now))
  const occupied = active.reduce((a, b) => a + (b.partySize ?? 0), 0)
  const shared = !!i.sharedPrice && active.every((b) => b.shared)
  const availability = computeAvailability(i)
  if (!shared || availability === "CLOSED" || availability === "BLOCKED" || availability === "PAST")
    return { availability, remainingCapacity: availability === "AVAILABLE" ? capacity : 0, occupiedPartySize: occupied, shared: false }
  return { availability, remainingCapacity: Math.max(0, capacity - occupied), occupiedPartySize: occupied, shared: true }
}

/** 결제 대기 점유가 아직 유효한가 */
export function isHoldActive(b: Pick<Booking, "status" | "holdExpiresAt">, now: Date): boolean {
  return b.status === "PENDING_PAYMENT" && !!b.holdExpiresAt && Date.parse(b.holdExpiresAt) > now.getTime()
}

/** 위에서부터 우선 적용: CLOSED → BLOCKED → PAST → BOOKED → HELD → NO_PRICE → AVAILABLE (정원 공유 슬롯은 남은 인원이 0일 때만 BOOKED/HELD) */
export function computeAvailability(i: AvailabilityInput): SlotAvailability {
  if (i.slot.status === "CLOSED" || !i.spaceActive || !i.facilityActive) return "CLOSED"
  if (i.slot.status === "BLOCKED") return "BLOCKED"
  if (Date.parse(i.slot.startsAt) <= i.now.getTime()) return "PAST"
  const active = i.bookings.filter((b) => isActive(b, i.now))
  if (i.sharedPrice && active.every((b) => b.shared) && i.slot.capacity !== undefined) {
    const used = active.reduce((a, b) => a + (b.partySize ?? 0), 0)
    if (used >= i.slot.capacity) {
      const confirmed = active.filter((b) => b.status !== "PENDING_PAYMENT").reduce((a, b) => a + (b.partySize ?? 0), 0)
      return confirmed >= i.slot.capacity ? "BOOKED" : "HELD"
    }
    return i.hasPrice ? "AVAILABLE" : "NO_PRICE"
  }
  if (i.bookings.some((b) => b.status === "CONFIRMED" || b.status === "COMPLETED")) return "BOOKED"
  if (i.bookings.some((b) => isHoldActive(b, i.now))) return "HELD"
  if (!i.hasPrice) return "NO_PRICE"
  return "AVAILABLE"
}

