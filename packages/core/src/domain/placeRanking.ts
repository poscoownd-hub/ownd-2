// 장소 재정렬(홈 검색): 대화형 검색에서 쌓인 조건으로 오운디·공공·카카오 장소를 함께 다시 정렬한다.
// 예약 후보 실행(runExecution)과 달리 슬롯이 없는 장소도 대상이므로, 장소가 가진 정보로 판단할 수 있는 조건만 적용한다.
// - 판단할 근거가 없으면 fit=null → 점수에서는 중립값(NEUTRAL_FIT)으로 계산한다.
//   (예약 후보 실행처럼 빼고 재정규화하면 조건 1개만 맞은 곳과 여러 개 다 맞은 곳이 같은 점수가 되고,
//    확실히 어긋난 곳이 아무 정보 없는 곳보다 앞서게 된다. 장소 목록은 근거가 드문드문해서 중립값이 맞다)
// - FILTER 조건은 장소를 지우지 않는다: 확실히 어긋나면 뒤로, 확실히 맞으면 앞으로(근거 없는 장소는 가운데)
// - 의미 조건(시원함·청결 등)은 판단기(Jev)가 근거로 판단한다. 이 파일은 코드로 계산하는 조건만 다룬다.

import type { PlaceFitRow, PlaceRankInput, RankedPlace } from "../contract/api.ts"
import type { ConditionMode, Priority } from "../contract/enums.ts"
import type { ConditionPayload } from "../contract/entities.ts"
import { REGIONS, SPORTS, facetSpec } from "../contract/taxonomy.ts"
import { fitCheapness, fitDistance, normalizeWeights, round6 } from "./ranking.ts"

export const PLACE_RANK_ALGORITHM_VERSION = "place-rank:filter-gate>weighted-fit-neutral>distance>input@2"
/** 근거 없는 조건의 점수 기여(맞음 1과 어긋남 0의 가운데) */
export const NEUTRAL_FIT = 0.5

/** 서버가 보강한 오운디 시설 근거 */
export interface PlaceFacilityEvidence {
  amenities: string[] | null
  ownership: "PUBLIC" | "PRIVATE" | null
  description?: string
  indoor?: boolean
}

export interface PlaceRankCondition {
  id: string
  facet: string
  mode: ConditionMode
  priority: Priority | null
  payload: ConditionPayload
}

/** 코드 계산 불가(의미 조건)면 "SEMANTIC"을 돌려 판단기에 맡긴다 */
export type CodeFit = number | null | "SEMANTIC"

export interface PlaceRankContext {
  priceMin: number | null
  priceMax: number | null
}

const compact = (s: string) => s.toLowerCase().replace(/\s+/g, "")

function haystack(p: PlaceRankInput): string {
  return compact(`${p.name} ${p.category ?? ""}`)
}

function sportFit(p: PlaceRankInput, codes: string[]): number | null {
  if (p.sportCodes.length) return p.sportCodes.some((c) => codes.includes(c)) ? 1 : 0
  const text = haystack(p)
  const has = (code: string) => (SPORTS[code]?.synonyms ?? []).some((w) => text.includes(compact(w)))
  if (codes.some(has)) return 1
  // 다른 종목 이름이 분명히 보이면 어긋남, 아무 단서도 없으면 판단하지 않음
  return Object.keys(SPORTS).some((c) => !codes.includes(c) && has(c)) ? 0 : null
}

function regionFit(p: PlaceRankInput, code: string): number | null {
  if (p.regionCode) return p.regionCode === code ? 1 : 0
  const r = REGIONS[code]
  if (!r || !p.address) return null
  const addr = compact(p.address)
  const city = compact(r.label.split(" ")[0] ?? "")
  const district = compact(r.aliases[0] ?? r.label)
  return addr.includes(district) && (!city || addr.includes(city)) ? 1 : 0
}

/** 장소 1곳 × 조건 1개의 코드 적합도 */
export function placeCodeFit(p: PlaceRankInput, c: PlaceRankCondition, ev: PlaceFacilityEvidence | null, rc: PlaceRankContext): CodeFit {
  const v = c.payload.value
  const text = compact(`${haystack(p)} ${ev?.description ?? ""}`)
  switch (c.facet) {
    case "sport":
      return sportFit(p, Array.isArray(v) ? v.map(String) : [String(v)])
    case "region":
      return regionFit(p, String(v))
    case "distance_km":
      if (p.distanceKm === null) return null
      if (c.mode === "FILTER" && typeof v === "number") return p.distanceKm <= v ? 1 : 0
      return fitDistance(p.distanceKm)
    case "cheapness":
      if (p.minPriceKrw === null || rc.priceMin === null || rc.priceMax === null) return null
      return fitCheapness(p.minPriceKrw, rc.priceMin, rc.priceMax)
    case "max_price":
      if (p.minPriceKrw === null || typeof v !== "number") return null
      return p.minPriceKrw <= v ? 1 : 0
    case "parking":
      if (ev?.amenities) return ev.amenities.includes("PARKING") ? 1 : 0
      if (/주차(?:불가|불가능|없음)/.test(text)) return 0
      return /주차(?:가능|완비|장)/.test(text) ? 1 : null
    case "amenity":
      return ev?.amenities ? (ev.amenities.includes(String(v)) ? 1 : 0) : null
    case "indoor":
      if (ev?.indoor !== undefined) return ev.indoor === v ? 1 : 0
      if (/실내|인도어|indoor/.test(text)) return v === true ? 1 : 0
      if (/실외|야외|아웃도어|outdoor/.test(text)) return v === false ? 1 : 0
      return null
    case "ownership":
      if (ev?.ownership) return ev.ownership === v ? 1 : 0
      if (p.source === "PUBLIC") return v === "PUBLIC" ? 1 : 0
      return null
    case "instant_booking":
      return p.source === "OWND" ? 1 : 0
    case "open_24h":
      return /24시|24h|24시간/.test(text) ? 1 : null
    // 슬롯이 있어야 판단 가능한 조건: 장소 목록에서는 판단하지 않는다
    case "date":
    case "time_range":
    case "party_size":
      return null
    default:
      return facetSpec(c.facet)?.kind === "STRUCTURED" ? null : "SEMANTIC"
  }
}

/** 부정 조건(…말고)은 적합도를 뒤집는다 */
export function applyNegation(c: PlaceRankCondition, fit: number | null): number | null {
  return fit === null || !c.payload.negated ? fit : 1 - fit
}

/**
 * 정렬: 어긋난 FILTER 수(적을수록) → 맞은 FILTER 수(많을수록) → RANK 점수(높을수록) → 거리(가까울수록, 모르면 뒤) → 입력 순서.
 * 출처(오운디·공공·카카오)는 정렬 기준이 아니다. 조건이 같으면 가까운 곳이 먼저다.
 */
export function orderPlaces(places: PlaceRankInput[], conds: PlaceRankCondition[], fitsByKey: Map<string, PlaceFitRow[]>): RankedPlace[] {
  const ranks = conds.filter((c) => c.mode === "RANK")
  const weights = normalizeWeights(ranks.map((c) => ({ id: c.id, priority: c.priority })))
  const rows = places.map((p, index) => {
    const fits = fitsByKey.get(p.key) ?? []
    const filters = fits.filter((f) => f.mode === "FILTER")
    const rankFits = fits.filter((f) => f.mode === "RANK")
    // 모든 RANK 조건을 가중 합산(근거 없음 = 중립값). RANK 조건이 없으면 null
    const score = rankFits.length ? round6(rankFits.reduce((sum, f) => sum + (weights[f.conditionId] ?? 0) * (f.fit ?? NEUTRAL_FIT), 0)) : null
    return {
      index,
      key: p.key,
      distanceKm: p.distanceKm,
      score,
      matchedFilters: filters.filter((f) => f.fit === 1).length,
      failedFilters: filters.filter((f) => f.fit !== null && f.fit < 1).length,
      fits,
    }
  })
  rows.sort(
    (a, b) =>
      a.failedFilters - b.failedFilters ||
      b.matchedFilters - a.matchedFilters ||
      (a.score === null ? 1 : 0) - (b.score === null ? 1 : 0) ||
      (b.score ?? 0) - (a.score ?? 0) ||
      (a.distanceKm === null ? 1 : 0) - (b.distanceKm === null ? 1 : 0) ||
      (a.distanceKm ?? 0) - (b.distanceKm ?? 0) ||
      a.index - b.index,
  )
  return rows.map((r, i) => ({ key: r.key, rank: i + 1, score: r.score, matchedFilters: r.matchedFilters, failedFilters: r.failedFilters, fits: r.fits }))
}
