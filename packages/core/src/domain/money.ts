// 금액 규칙: 최소 화폐 단위 정수 + 통화코드. 부동소수 금지.
import type { Money } from "../contract/entities.ts"
import { OwndError } from "../contract/errors.ts"

export function isMoney(v: unknown): v is Money {
  if (!v || typeof v !== "object") return false
  const m = v as Money
  return Number.isSafeInteger(m.amount) && m.currency === "KRW"
}

export function assertMoney(v: unknown, field: string, opts: { min?: number } = {}): Money {
  if (!isMoney(v)) throw new OwndError("VALIDATION_FAILED", `${field} 금액 형식이 올바르지 않아요 (정수 원 단위, KRW).`, { field })
  if (opts.min !== undefined && v.amount < opts.min)
    throw new OwndError("VALIDATION_FAILED", `${field}은(는) ${opts.min.toLocaleString("ko-KR")}원 이상이어야 해요.`, { field })
  return { amount: v.amount, currency: v.currency }
}

export function moneyEq(a: Money | null | undefined, b: Money | null | undefined): boolean {
  if (!a || !b) return a === b
  return a.amount === b.amount && a.currency === b.currency
}

/** 비율 적용(내림). 환불 예정액 등 */
export function applyRate(m: Money, rate: number): Money {
  return { amount: Math.floor(m.amount * rate), currency: m.currency }
}

/** 정렬된 정수 목록의 중앙값(짝수면 두 값 평균을 내림) */
export function medianInt(values: number[]): number | null {
  if (!values.length) return null
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : Math.floor((s[mid - 1] + s[mid]) / 2)
}
