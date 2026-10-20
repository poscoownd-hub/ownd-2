// 예약·결제·환불·이용 상태 전이 표 (CONTRACT.md 4절). 표에 없는 전이는 INVALID_STATE_TRANSITION.
import type { BookingStatus, UsageStatus } from "../contract/enums.ts"
import { OwndError } from "../contract/errors.ts"

export const BOOKING_TRANSITIONS: Record<BookingStatus, BookingStatus[]> = {
  REQUESTED: ["CONFIRMED", "REJECTED", "EXPIRED", "CANCELLED"],
  REJECTED: [],
  PENDING_PAYMENT: ["CONFIRMED", "PAYMENT_FAILED", "EXPIRED", "CANCELLED"],
  CONFIRMED: ["COMPLETED", "CANCELLED"],
  COMPLETED: [],
  PAYMENT_FAILED: [],
  EXPIRED: [],
  CANCELLED: [],
}

/** 이용 상태: 없음(null) → CHECKED_IN/COMPLETED/NO_SHOW, CHECKED_IN → COMPLETED/NO_SHOW */
export const USAGE_TRANSITIONS: Record<UsageStatus | "NONE", UsageStatus[]> = {
  NONE: ["CHECKED_IN", "COMPLETED", "NO_SHOW"],
  UNCONFIRMED: ["CHECKED_IN", "COMPLETED", "NO_SHOW"],
  CHECKED_IN: ["COMPLETED", "NO_SHOW"],
  COMPLETED: [],
  NO_SHOW: [],
}

export function canTransition<S extends string>(table: Record<S, S[]>, from: S, to: S): boolean {
  return (table[from] ?? []).includes(to)
}

export function assertTransition<S extends string>(kind: string, table: Record<S, S[]>, from: S, to: S): void {
  if (!canTransition(table, from, to)) {
    throw new OwndError("INVALID_STATE_TRANSITION", `${kind} 상태를 ${from}에서 ${to}(으)로 바꿀 수 없어요.`, { kind, from, to })
  }
}

export const BOOKING_STATUS_LABEL: Record<BookingStatus, string> = {
  REQUESTED: "승인 대기",
  REJECTED: "거절됨",
  PENDING_PAYMENT: "결제 대기",
  CONFIRMED: "예약 확정",
  COMPLETED: "이용 완료",
  PAYMENT_FAILED: "결제 실패",
  EXPIRED: "시간 만료",
  CANCELLED: "취소",
}
