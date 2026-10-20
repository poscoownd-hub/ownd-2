// 랭킹 규칙 (아키텍처 5절 "중요도와 적합도").
// - RANK ACTIVE 조건만 가중치: LOW=1, MEDIUM=2, HIGH=4 → w_i = code_i / Σcode
// - fit_i ∈ [0,1]은 가중치와 별도로 저장
// - 근거 부족(fit=null) 조건은 해당 후보 점수에서 제외하고 남은 가중치를 재정규화
// - final = Σ w'_i × fit_i, 동점은 결정론 보조정렬

import type { Priority } from "../contract/enums.ts"
import { PRIORITY_WEIGHT } from "../contract/enums.ts"
import { timeToMinutes } from "./time.ts"

export const SCORE_ALGORITHM_VERSION = "score:weighted-fit@1"
export const SORT_POLICY_SCORED = "sort:score>start>distance>price>id@1"
export const SORT_POLICY_NO_RANK = "sort:availability>start>distance>price>id@1"
export const FIT_FUNCTION_VERSION = {
  cheapness: "code:cheapness-minmax@1",
  time_range: "code:time-proximity@1",
  distance_km: "code:distance-linear10km@1",
  region: "code:region-match@1",
  parking: "code:amenity-has@1",
  amenity: "code:amenity-has@1",
  indoor: "code:indoor-match@1",
  sport: "code:sport-match@1",
} as const

export function normalizeWeights(ranks: Array<{ id: string; priority: Priority | null }>): Record<string, number> {
  const total = ranks.reduce((s, r) => s + PRIORITY_WEIGHT[r.priority ?? "LOW"], 0)
  const out: Record<string, number> = {}
  for (const r of ranks) out[r.id] = total ? PRIORITY_WEIGHT[r.priority ?? "LOW"] / total : 0
  return out
}

/** 근거 부족 조건 제외 후 재정규화한 가중치로 최종 점수 계산 */
export function combineScore(weights: Record<string, number>, fits: Array<{ id: string; fit: number | null }>): {
  finalScore: number
  appliedWeights: Record<string, number>
  excluded: string[]
} {
  const usable = fits.filter((f) => f.fit !== null && weights[f.id] !== undefined)
  const excluded = fits.filter((f) => f.fit === null).map((f) => f.id)
  const sum = usable.reduce((s, f) => s + weights[f.id], 0)
  const appliedWeights: Record<string, number> = {}
  let finalScore = 0
  for (const f of usable) {
    const w = sum ? weights[f.id] / sum : 0
    appliedWeights[f.id] = round6(w)
    finalScore += w * (f.fit as number)
  }
  return { finalScore: round6(finalScore), appliedWeights, excluded }
}

export function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6
}
export function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n))
}

/** 저렴함: 후보 집합 가격의 min-max 정규화(싸면 1). 모두 같으면 1 */
export function fitCheapness(price: number, min: number, max: number): number {
  if (max <= min) return 1
  return round6(clamp01((max - price) / (max - min)))
}

/** 시간대 선호: 시작 시각이 [from,to) 안이면 1, 벗어나면 시간당 1/6씩 감소 */
export function fitTimeRange(startLocal: string, from: string, to: string): number {
  const s = timeToMinutes(startLocal)
  const a = timeToMinutes(from)
  const b = timeToMinutes(to)
  if (s >= a && s < b) return 1
  const gap = s < a ? a - s : s - b + 1
  return round6(clamp01(1 - gap / 360))
}

/** 가까움: 0km=1, 10km 이상=0 선형 */
export function fitDistance(km: number | null): number | null {
  if (km === null) return null
  return round6(clamp01(1 - km / 10))
}

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371
  const dLat = ((b.lat - a.lat) * Math.PI) / 180
  const dLng = ((b.lng - a.lng) * Math.PI) / 180
  const s = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2
  return Math.round(2 * R * Math.asin(Math.sqrt(s)) * 100) / 100
}

export interface SortKey {
  finalScore: number
  availableSlotCount: number
  earliestStart: string
  distanceKm: number | null
  price: number
  facilityId: string
}

/** 결정론 정렬 비교자 */
export function compareCandidates(hasRank: boolean) {
  return (a: SortKey, b: SortKey): number => {
    if (hasRank) {
      if (a.finalScore !== b.finalScore) return b.finalScore - a.finalScore
    } else if (a.availableSlotCount !== b.availableSlotCount) return b.availableSlotCount - a.availableSlotCount
    if (a.earliestStart !== b.earliestStart) return a.earliestStart < b.earliestStart ? -1 : 1
    const da = a.distanceKm ?? Number.POSITIVE_INFINITY
    const db = b.distanceKm ?? Number.POSITIVE_INFINITY
    if (da !== db) return da - db
    if (a.price !== b.price) return a.price - b.price
    return a.facilityId < b.facilityId ? -1 : a.facilityId > b.facilityId ? 1 : 0
  }
}
