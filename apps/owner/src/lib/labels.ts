// 서버 코드값 → 한국어 표시 라벨. 상태를 "판정"하지 않고 이름만 붙인다.
// 예약·결제·이용·슬롯·시설·리뷰 상태 태그(색 포함)는 @ownd/ui의 *_STATUS_TAG 매핑만 쓴다.
import type { BookingChannel, ChangeTarget, ChangeType, FacilityOwnership, OperatingHours } from "@ownd/core/contract"
import { PRIORITY_LABEL } from "@ownd/app"
import { WEEKDAY } from "./format"

export { sportEmoji } from "@ownd/app"

export const OWNERSHIP_LABEL: Record<FacilityOwnership, string> = { PUBLIC: "공공시설", PRIVATE: "민간시설" }
export const CHANNEL_LABEL: Record<BookingChannel, string> = { SEARCH: "검색 결과", MAP: "지도", DIRECT: "시설 상세 직접", SAVED: "저장한 장소" }
export const CHANGE_TARGET_LABEL: Record<ChangeTarget, string> = {
  FACILITY: "시설",
  SPACE: "공간",
  SLOT: "슬롯",
  SLOT_PRICE: "가격",
  OPERATING_HOURS: "운영시간",
  POLICY: "취소 규정",
}
export const CHANGE_TYPE_LABEL: Record<ChangeType, string> = {
  CREATE: "생성",
  UPDATE: "수정",
  STATUS_CHANGE: "상태 변경",
  PRICE_CHANGE: "가격 변경",
  BLOCK: "차단",
  UNBLOCK: "차단 해제",
  DELETE_SOFT: "삭제",
}

/** 운영시간 요약: 모든 요일이 같으면 "매일 08:00 – 22:00", 아니면 요일별 */
export function hoursSummary(h: OperatingHours): string[] {
  const days = (["0", "1", "2", "3", "4", "5", "6"] as const).map((k) => h[k])
  const first = days[0]
  if (days.every((d) => (d && first ? d.open === first.open && d.close === first.close : d === first))) return [first ? `매일 ${first.open} – ${first.close}` : "매일 휴무"]
  // 월요일부터 표시
  return [1, 2, 3, 4, 5, 6, 0].map((i) => {
    const d = days[i]
    return `${WEEKDAY[i]} ${d ? `${d.open} – ${d.close}` : "휴무"}`
  })
}

/** 공간 속성(JSON) 값만 나열: "인조잔디 · 6:6" */
export function attributesText(a: Record<string, string | number | boolean>): string {
  return Object.values(a)
    .map((v) => (typeof v === "boolean" ? (v ? "예" : "아니요") : String(v)))
    .filter(Boolean)
    .join(" · ")
}

/** 조건 적용 방식·우선순위 표기(소비자 앱 labels.ts와 같은 문구): "필수" / "선호 · 보통" */
export function conditionModeText(mode: "FILTER" | "RANK" | undefined, priority: "LOW" | "MEDIUM" | "HIGH" | null | undefined): string | null {
  if (mode === "FILTER") return "필수"
  if (mode === "RANK") return priority ? `선호 · ${PRIORITY_LABEL[priority]}` : "선호"
  return null
}
