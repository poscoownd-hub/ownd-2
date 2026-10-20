// 서버 코드값 → 한국어 표시 라벨. 상태를 "판정"하지 않고 이름만 붙인다.
// 예약·결제·이용·슬롯 상태 태그(색 포함)는 @ownd/ui의 *_STATUS_TAG 매핑만 쓴다.
import type { BookingChannel, ConditionAction, ConditionState, ConnectionLevel, DataNature, TurnInterpretation } from "@ownd/core/contract"
import { AMENITY_LABELS, REGIONS, facetSpec, sportLabel } from "@ownd/core/contract"
import type { NotionColor } from "@ownd/ui"
import { money } from "./format"

export { SPORT_EMOJI, sportEmoji } from "@ownd/app"

export const ACTION_LABEL: Record<ConditionAction, string> = { ADD: "추가", UPDATE: "변경", REMOVE: "삭제", NO_CHANGE: "유지" }

export const CHANNEL_LABEL: Record<BookingChannel, string> = { SEARCH: "검색 결과", MAP: "지도", DIRECT: "둘러보기", SAVED: "저장한 장소" }

export const INTERP_LABEL: Record<TurnInterpretation, string> = {
  INTERPRETED: "해석 완료",
  PARTIAL: "일부 해석",
  NEEDS_CONFIRMATION: "확인 필요",
  UNSUPPORTED: "해석 불가",
}

export function regionLabel(code: string | null | undefined): string | null {
  return code ? (REGIONS[code]?.label ?? code) : null
}

function valueText(facet: string, value: unknown, unit?: string): string {
  if (value === undefined || value === null) return ""
  if (facet === "sport" && typeof value === "string") return sportLabel(value)
  if (facet === "region" && typeof value === "string") return REGIONS[value]?.label ?? value
  if (facet === "amenity") {
    const arr = Array.isArray(value) ? value : [value]
    return arr.map((v) => AMENITY_LABELS[v as keyof typeof AMENITY_LABELS] ?? String(v)).join("·")
  }
  if (facet === "ownership") return value === "PUBLIC" ? "공공시설" : value === "PRIVATE" ? "민간시설" : String(value)
  if (facet === "indoor") return value === true ? "실내" : value === false ? "실외" : String(value)
  if (typeof value === "number") {
    if (unit === "KRW") return money(value)
    if (unit === "PERSON") return `${value}명`
    if (unit === "KM") return `${value}km`
    return String(value)
  }
  if (typeof value === "boolean") return value ? "필요" : "불필요"
  if (Array.isArray(value)) return value.join(", ")
  if (typeof value === "object") {
    const v = value as Record<string, unknown>
    if ("from" in v && "to" in v) return `${v.from}~${v.to}`
    if ("lat" in v) return "지정 위치"
  }
  return String(value)
}

/** 칩에 표시할 조건 이름. 서버가 준 payload.label 우선 */
export function conditionLabel(c: ConditionState): string {
  const p = c.version.payload
  if (p.label) return p.label
  const spec = facetSpec(c.condition.facet)
  const v = valueText(c.condition.facet, p.value, p.unit)
  const base = spec?.label ?? c.condition.facet
  if (p.op === "PREFER_LOW") return `${base} 우선`
  if (p.op === "PREFER_HIGH" || p.op === "PREFER") return v ? `${v} 선호` : `${base} 선호`
  if (p.op === "LTE") return `${v} 이하`
  if (p.op === "GTE") return `${v} 이상`
  return v ? `${base} ${v}` : base
}

// ── v3 외부 스포츠 자원 표기 ─────────────────────────────
/** 연결 수준 = 이 시설을 어디서 예약하는가 */
export const CONNECTION_TAG: Record<ConnectionLevel, { label: string; tone: NotionColor }> = {
  DIRECT_SLOT: { label: "오운디 예약", tone: "blue" },
  FACILITY: { label: "기관 사이트 예약", tone: "purple" },
  PORTAL: { label: "기관 포털에서 찾기", tone: "purple" },
  ONSITE: { label: "방문·전화 접수", tone: "orange" },
  INFO_ONLY: { label: "정보만", tone: "gray" },
}
/** 데이터 성격 = 등록 현황 / 시간 조회 / 확정 예약을 섞지 않기 위한 표기 */
export const DATA_NATURE_LABEL: Record<DataNature, string> = {
  REGISTRATION_STATUS: "연간 등록 현황",
  RESOURCE_LISTING: "공공 개방 자원 목록",
  SOURCE_AVAILABILITY_FLAG: "기관 표시 사용 가능 여부(실시간 아님)",
  OWND_INVENTORY: "오운디 실시간 예약 가능 시간",
}
export const FRESHNESS_TAG: Record<"FRESH" | "STALE" | "UNKNOWN", { label: string; tone: NotionColor }> = {
  FRESH: { label: "최근 확인", tone: "green" },
  STALE: { label: "오래된 정보", tone: "yellow" },
  UNKNOWN: { label: "기준일 미상", tone: "gray" },
}
