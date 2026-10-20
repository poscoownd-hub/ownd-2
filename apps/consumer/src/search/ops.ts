// 화면 조작 → 구조화 ops (v1에서 B와 합의한 payload 규격 그대로, CONTRACT_CHANGES.md [A 23:01]/[B 23:50]).
// 종목 칩·필터 시트·지역 시트·지도 "이 지역 다시 검색"은 모두 이 ops로 postTurn에 보낸다.
import type { AmenityKey, ConditionDimension, ConditionPayload, ConditionState, GeoPoint, StructuredOp } from "@ownd/core/contract"
import { AMENITY_LABELS, REGIONS, sportLabel } from "@ownd/core/contract"
import { money } from "../lib/format"
import { findCondition, liveConditions } from "./SearchContext"

export type FilterToggle = "실내" | "실외" | "주차" | "샤워시설" | "장비 대여" | "락커" | "24시간" | "즉시 예약"
export const FILTER_TOGGLES: FilterToggle[] = ["실내", "실외", "주차", "샤워시설", "장비 대여", "락커", "24시간", "즉시 예약"]
/** 등록 facet이 없어 조건을 만들 수 없는 항목(앱은 "준비 중"으로 비활성) */
export const UNSUPPORTED_TOGGLES: FilterToggle[] = []
const AMENITY_OF: Partial<Record<FilterToggle, AmenityKey>> = { 샤워시설: "SHOWER", "장비 대여": "EQUIPMENT_RENTAL", 락커: "LOCKER" }
const PRICE_MIN = 8000
export const PRICE_MAX = 50000
export const PRICE_STEPS = [PRICE_MIN, 10000, 15000, 20000, 25000, 30000, 40000, PRICE_MAX]
export const FILTER_FACETS = ["ownership", "indoor", "parking", "amenity", "instant_booking", "open_24h", "max_price"]

export type OwnershipChoice = "전체" | "공공" | "민간"
export interface FilterState {
  type: OwnershipChoice
  toggles: FilterToggle[]
  maxPrice: number
}

function amenityCondition(conds: ConditionState[], key: AmenityKey) {
  return liveConditions(conds).find((c) => c.condition.facet === "amenity" && [c.version.payload.value].flat().includes(key))
}

export function filterStateFrom(conds: ConditionState[]): FilterState {
  const own = findCondition(conds, "ownership")?.version.payload.value
  const indoor = findCondition(conds, "indoor")?.version.payload.value
  const toggles: FilterToggle[] = []
  if (indoor === true) toggles.push("실내")
  if (indoor === false) toggles.push("실외")
  if (findCondition(conds, "parking")) toggles.push("주차")
  for (const [t, key] of Object.entries(AMENITY_OF) as [FilterToggle, AmenityKey][]) if (amenityCondition(conds, key)) toggles.push(t)
  if (findCondition(conds, "instant_booking")) toggles.push("즉시 예약")
  if (findCondition(conds, "open_24h")) toggles.push("24시간")
  const mp = findCondition(conds, "max_price")?.version.payload.value
  return {
    type: own === "PUBLIC" ? "공공" : own === "PRIVATE" ? "민간" : "전체",
    toggles,
    maxPrice: typeof mp === "number" ? Math.min(Math.max(mp, PRICE_MIN), PRICE_MAX) : PRICE_MAX,
  }
}

/** 현재 조건과 원하는 필터 상태의 차이 → SET/REMOVE ops */
export function buildFilterOps(conds: ConditionState[], next: FilterState): StructuredOp[] {
  const ops: StructuredOp[] = []
  const setOrRemove = (facet: string, desired: { dimension: ConditionDimension; payload: ConditionPayload } | null) => {
    const cur = findCondition(conds, facet)
    if (!desired) {
      if (cur) ops.push({ op: "REMOVE", conditionId: cur.condition.conditionId })
      return
    }
    if (cur && JSON.stringify(cur.version.payload.value) === JSON.stringify(desired.payload.value) && cur.version.mode === "FILTER") return
    ops.push({ op: "SET", dimension: desired.dimension, facet, mode: "FILTER", payload: desired.payload })
  }
  setOrRemove(
    "ownership",
    next.type === "전체" ? null : { dimension: "FACILITY", payload: { op: "EQ", value: next.type === "공공" ? "PUBLIC" : "PRIVATE", label: next.type === "공공" ? "공공시설" : "민간시설" } },
  )
  const inI = next.toggles.includes("실내")
  const outI = next.toggles.includes("실외")
  setOrRemove("indoor", inI === outI ? null : { dimension: "FACILITY", payload: { op: "EQ", value: inI, label: inI ? "실내" : "실외" } })
  // 주차: 이미 어떤 형태로든(선호 포함) 있으면 유지, 새로 켜면 필수로 추가
  const parking = findCondition(conds, "parking")
  if (next.toggles.includes("주차")) {
    if (!parking) ops.push({ op: "SET", dimension: "LOCATION_ACCESS", facet: "parking", mode: "FILTER", payload: { op: "HAS", value: true, label: "주차 가능" } })
  } else if (parking) ops.push({ op: "REMOVE", conditionId: parking.condition.conditionId })
  // 설비: 설비 1개 = 조건 1개
  for (const [t, key] of Object.entries(AMENITY_OF) as [FilterToggle, AmenityKey][]) {
    const cur = amenityCondition(conds, key)
    const want = next.toggles.includes(t)
    if (want && !cur) ops.push({ op: "SET", dimension: "FACILITY", facet: "amenity", mode: "FILTER", payload: { op: "HAS", value: key, label: AMENITY_LABELS[key] } })
    if (!want && cur) ops.push({ op: "REMOVE", conditionId: cur.condition.conditionId })
  }
  setOrRemove("open_24h", next.toggles.includes("24시간") ? { dimension: "FACILITY", payload: { op: "EQ", value: true, label: "24시간 운영" } } : null)
  const inst = findCondition(conds, "instant_booking")
  if (next.toggles.includes("즉시 예약") && !inst) ops.push({ op: "SET", dimension: "FACILITY", facet: "instant_booking", mode: "FILTER", payload: { op: "EQ", value: true, label: "즉시 예약" } })
  if (!next.toggles.includes("즉시 예약") && inst) ops.push({ op: "REMOVE", conditionId: inst.condition.conditionId })
  setOrRemove("max_price", next.maxPrice >= PRICE_MAX ? null : { dimension: "PRICE", payload: { op: "LTE", value: next.maxPrice, unit: "KRW", label: `${money(next.maxPrice)} 이하` } })
  return ops
}

/** 종목 칩: "전체" = 종목 조건 REMOVE */
export function sportOps(conds: ConditionState[], code: string | "ALL"): StructuredOp[] {
  const cur = findCondition(conds, "sport")
  if (code === "ALL") return cur ? [{ op: "REMOVE", conditionId: cur.condition.conditionId }] : []
  if (cur && cur.version.payload.value === code && cur.version.mode === "FILTER") return []
  return [{ op: "SET", dimension: "ACTIVITY", facet: "sport", mode: "FILTER", payload: { op: "EQ", value: code, label: sportLabel(code) } }]
}

/** 지역 시트: null = 지역 조건 REMOVE. 지도 영역 조건이 있으면 같은 턴에 REMOVE */
export function regionOps(conds: ConditionState[], code: string | null): StructuredOp[] {
  const ops: StructuredOp[] = []
  const area = findCondition(conds, "distance_km")
  if (area?.version.payload.reference?.location) ops.push({ op: "REMOVE", conditionId: area.condition.conditionId })
  const cur = findCondition(conds, "region")
  if (!code) {
    if (cur) ops.push({ op: "REMOVE", conditionId: cur.condition.conditionId })
  } else if (cur?.version.payload.value !== code) {
    ops.push({ op: "SET", dimension: "LOCATION_ACCESS", facet: "region", mode: "FILTER", payload: { op: "EQ", value: code, label: REGIONS[code].label } })
  }
  return ops
}

/** 지도 "이 지역 다시 검색": 기존 region FILTER는 REMOVE, distance_km FILTER SET(+ 같은 좌표 searchCenter) */
export function areaOps(conds: ConditionState[], center: GeoPoint, rawRadiusKm: number): { ops: StructuredOp[]; radiusKm: number } {
  // 서버 검증 범위(0 < km ≤ 100)에 맞춘다
  const radiusKm = Math.min(100, Math.max(0.5, Math.round(rawRadiusKm * 10) / 10))
  const ops: StructuredOp[] = []
  const region = findCondition(conds, "region")
  if (region) ops.push({ op: "REMOVE", conditionId: region.condition.conditionId })
  ops.push({
    op: "SET",
    dimension: "LOCATION_ACCESS",
    facet: "distance_km",
    mode: "FILTER",
    payload: { op: "LTE", value: radiusKm, unit: "KM", reference: { location: center }, label: `지도 영역 ${radiusKm}km 이내` },
  })
  return { ops, radiusKm }
}
