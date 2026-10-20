// 취소 정책 판정 (D3 임시값: 이용 24시간 전 100%, 이후 0%, 사업자 취소는 항상 100%).
import type { CancellationPolicy, IsoUtc, Money } from "../contract/entities.ts"
import type { CancelledBy } from "../contract/enums.ts"
import { OwndError } from "../contract/errors.ts"
import { applyRate } from "./money.ts"

export const DEFAULT_POLICY_RULES: CancellationPolicy["rules"] = [
  { hoursBeforeStart: 24, refundRate: 1 },
  { hoursBeforeStart: 0, refundRate: 0 },
]
export const DEFAULT_POLICY_DESCRIPTION = "이용 24시간 전 전액 환불"

export interface RefundQuote {
  allowed: boolean
  refundRate: number
  refundAmount: Money
  reason: string
}

/**
 * @param paid 승인된 결제액(환불 기준). 결제가 없으면 0원
 * 규칙은 hoursBeforeStart 내림차순으로 보고 "남은 시간 ≥ N시간"인 첫 규칙을 적용한다.
 */
export function quoteRefund(policy: Pick<CancellationPolicy, "rules">, slotStartsAt: IsoUtc, now: Date, paid: Money, by: CancelledBy): RefundQuote {
  const hoursLeft = (Date.parse(slotStartsAt) - now.getTime()) / 3600000
  if (by === "OPERATOR" || by === "SYSTEM") {
    return { allowed: true, refundRate: 1, refundAmount: paid, reason: "사업자 취소는 전액 환불" }
  }
  if (hoursLeft <= 0) {
    return { allowed: false, refundRate: 0, refundAmount: applyRate(paid, 0), reason: "이용 시작 시각이 지나 취소할 수 없어요." }
  }
  const rules = [...policy.rules].sort((a, b) => b.hoursBeforeStart - a.hoursBeforeStart)
  const rule = rules.find((r) => hoursLeft >= r.hoursBeforeStart)
  const rate = rule ? rule.refundRate : 0
  return {
    allowed: true,
    refundRate: rate,
    refundAmount: applyRate(paid, rate),
    reason: rule ? `이용 ${rule.hoursBeforeStart}시간 전 규칙 적용` : "해당 규칙 없음",
  }
}

export function validatePolicyRules(rules: unknown): CancellationPolicy["rules"] {
  if (!Array.isArray(rules) || rules.length === 0) throw new OwndError("VALIDATION_FAILED", "취소 정책 규칙이 비어 있어요.")
  return rules.map((r, i) => {
    const h = (r as { hoursBeforeStart: unknown }).hoursBeforeStart
    const rate = (r as { refundRate: unknown }).refundRate
    if (typeof h !== "number" || h < 0 || !Number.isFinite(h)) throw new OwndError("VALIDATION_FAILED", `${i + 1}번째 규칙의 시간이 올바르지 않아요.`)
    if (typeof rate !== "number" || rate < 0 || rate > 1) throw new OwndError("VALIDATION_FAILED", `${i + 1}번째 규칙의 환불 비율은 0~1이어야 해요.`)
    return { hoursBeforeStart: h, refundRate: rate }
  })
}
