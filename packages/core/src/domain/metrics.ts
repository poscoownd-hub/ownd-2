// 지표 값 생성 규칙: 비율은 분자·분모·분모 라벨을 함께 남기고, 분모가 최소 표본 미만이면 데이터 부족.
import type { MetricValue } from "../contract/entities.ts"

export const AGGREGATION_VERSION = "facility-metrics-daily@1"

export function countMetric(n: number, note?: string): MetricValue {
  return { value: n, numerator: n, insufficient: false, ...(note ? { note } : {}) }
}

export function ratioMetric(numerator: number, denominator: number, denominatorLabel: string, minSample: number, note?: string): MetricValue {
  const insufficient = denominator < minSample
  return {
    value: insufficient || denominator === 0 ? null : Math.round((numerator / denominator) * 10000) / 10000,
    numerator,
    denominator,
    denominatorLabel,
    insufficient,
    ...(note ? { note } : {}),
  }
}

/** 평균(분자=합계, 분모=표본 수) */
export function averageMetric(sum: number, n: number, denominatorLabel: string, minSample: number, note?: string): MetricValue {
  const insufficient = n < minSample
  return {
    value: insufficient || n === 0 ? null : Math.round((sum / n) * 100) / 100,
    numerator: sum,
    denominator: n,
    denominatorLabel,
    insufficient,
    ...(note ? { note } : {}),
  }
}

export function notAggregated(note: string): MetricValue {
  return { value: null, insufficient: true, note }
}

/** 일별 지표를 기간 합산: 비율은 일별 비율 평균이 아니라 원천 분자/분모를 합산해 다시 계산 */
export function sumMetrics(values: MetricValue[], kind: "count" | "ratio" | "average", label: string, minSample: number): MetricValue {
  const num = values.reduce((s, v) => s + (v.numerator ?? 0), 0)
  const den = values.reduce((s, v) => s + (v.denominator ?? 0), 0)
  if (kind === "count") return countMetric(num)
  if (kind === "average") return averageMetric(num, den, label, minSample)
  return ratioMetric(num, den, label, minSample)
}
