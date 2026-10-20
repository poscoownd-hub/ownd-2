// 버전 관리되는 사전(taxonomy). 파서·검색·두 앱의 표시 라벨이 모두 이 파일을 쓴다.
// 값을 추가할 때는 TAXONOMY_VERSION을 올린다.

import type { ConditionDimension, ConditionKind, ConditionMode } from "./enums.ts"
import type { AmenityKey, GeoPoint } from "./entities.ts"

export const TAXONOMY_VERSION = "taxonomy@2026-10-17.1" // 시설 상태·어린이 적합성도 기존 조건/버전 구조에 등록
export const DEFAULT_TIMEZONE = "Asia/Seoul"

/** 종목 사전: 코드 → 한국어 라벨, 동의어 */
export const SPORTS: Record<string, { label: string; synonyms: string[]; unit: "HOUR" | "PERSON" }> = {
  TENNIS: { label: "테니스", synonyms: ["테니스", "tennis"], unit: "HOUR" },
  FUTSAL: { label: "풋살", synonyms: ["풋살", "futsal", "미니축구"], unit: "HOUR" },
  BADMINTON: { label: "배드민턴", synonyms: ["배드민턴", "배민턴"], unit: "HOUR" },
  CLIMBING: { label: "클라이밍", synonyms: ["클라이밍", "볼더링", "암벽"], unit: "PERSON" },
  SWIMMING: { label: "수영", synonyms: ["수영", "수영장"], unit: "PERSON" },
  GOLF: { label: "골프", synonyms: ["골프", "스크린골프"], unit: "HOUR" },
  GYM: { label: "헬스", synonyms: ["헬스", "헬스장", "웨이트"], unit: "PERSON" },
  BASKETBALL: { label: "농구", synonyms: ["농구", "농구장"], unit: "HOUR" },
  RUNNING: { label: "러닝", synonyms: ["러닝", "달리기", "트랙"], unit: "PERSON" },
  // v3(연수구 외부 자원): 체육시설업 업종·공유누리 체육시설·운동 강좌 분류에 필요한 종목
  SOCCER: { label: "축구", synonyms: ["축구장", "축구"], unit: "HOUR" },
  TABLE_TENNIS: { label: "탁구", synonyms: ["탁구", "탁구장"], unit: "HOUR" },
  VOLLEYBALL: { label: "배구", synonyms: ["배구", "배구장"], unit: "HOUR" },
  BASEBALL: { label: "야구", synonyms: ["야구", "야구장", "스크린야구"], unit: "HOUR" },
  MARTIAL_ARTS: { label: "무도", synonyms: ["태권도", "검도", "유도", "합기도", "주짓수", "복싱", "권투", "무에타이"], unit: "PERSON" },
  FITNESS_CLASS: { label: "요가·필라테스", synonyms: ["요가", "필라테스", "에어로빅", "줌바"], unit: "PERSON" },
  DANCE: { label: "댄스", synonyms: ["댄스", "무도장", "무도학원"], unit: "PERSON" },
  BILLIARDS: { label: "당구", synonyms: ["당구", "당구장"], unit: "HOUR" },
  BOWLING: { label: "볼링", synonyms: ["볼링", "볼링장"], unit: "HOUR" },
  SKATING: { label: "스케이트", synonyms: ["스케이트", "빙상", "아이스링크", "롤러"], unit: "PERSON" },
  MULTI_SPORTS: { label: "다목적 체육", synonyms: ["다목적체육관", "다목적 체육관", "체육관", "국민체육센터", "족구장", "족구"], unit: "HOUR" },
}
export function sportLabel(code: string): string {
  return SPORTS[code]?.label ?? code
}

/** 지역 사전(개발용 지오코더 대체). 실제 지오코더 연결 시 Geocoder 포트 구현만 교체 */
export const REGIONS: Record<string, { label: string; aliases: string[]; center: GeoPoint }> = {
  SEOUL_SEONGDONG: { label: "서울 성동구", aliases: ["성동구", "성동", "성수동", "성수", "서울숲", "왕십리"], center: { lat: 37.5446, lng: 127.0447 } },
  SEOUL_SONGPA: { label: "서울 송파구", aliases: ["송파구", "송파", "잠실", "잠실동", "방이동", "올림픽공원"], center: { lat: 37.5145, lng: 127.1059 } },
  SEOUL_MAPO: { label: "서울 마포구", aliases: ["마포구", "마포", "아현동", "합정", "홍대"], center: { lat: 37.5663, lng: 126.9019 } },
  SEOUL_GANGNAM: { label: "서울 강남구", aliases: ["강남구", "강남", "역삼", "삼성동"], center: { lat: 37.5172, lng: 127.0473 } },
  // v3: 인천 연수구(법정동코드 28185 — 시도 28, 시군구 185). 외부 스포츠 자원 1차 지원 지역
  INCHEON_YEONSU: {
    label: "인천 연수구",
    aliases: ["연수구", "연수동", "송도", "송도동", "옥련동", "동춘동", "선학동", "청학동"],
    center: { lat: 37.4101, lng: 126.6783 },
  },
}
/** 외부 공공 데이터 지역 코드(법정동코드 기반). 공유누리 ctpvCd/sggCd 요청값 */
export const REGION_LEGAL_CODES: Record<string, { ctpvCd: string; sggCd: string; addressKeyword: string }> = {
  INCHEON_YEONSU: { ctpvCd: "28", sggCd: "185", addressKeyword: "연수구" },
}

export const AMENITY_LABELS: Record<AmenityKey, string> = {
  PARKING: "주차",
  SHOWER: "샤워시설",
  LOCKER: "락커",
  EQUIPMENT_RENTAL: "장비 대여",
  AIR_CONDITIONING: "냉방",
  LIGHTING: "야간 조명",
  CHANGING_ROOM: "탈의실",
  WIFI: "와이파이",
}

/**
 * 등록 facet 레지스트리. 검색 조건은 여기에 있는 facet만 ACTIVE가 될 수 있다.
 * allowedModes: 이 facet이 가질 수 있는 mode. kind: 판정 방법.
 */
export interface FacetSpec {
  dimension: ConditionDimension
  facet: string
  kind: ConditionKind
  allowedModes: ConditionMode[]
  label: string
  /** 의미(SEMANTIC) facet이 근거로 쓰는 시설 속성·리뷰 항목 */
  evidence?: { amenities?: AmenityKey[]; reviewAspects?: string[]; spaceAttributes?: string[] }
}
export const FACETS: FacetSpec[] = [
  { dimension: "ACTIVITY", facet: "sport", kind: "STRUCTURED", allowedModes: ["FILTER", "RANK"], label: "종목" },
  { dimension: "SCHEDULE", facet: "date", kind: "STRUCTURED", allowedModes: ["FILTER"], label: "날짜" },
  { dimension: "SCHEDULE", facet: "time_range", kind: "STRUCTURED", allowedModes: ["FILTER", "RANK"], label: "시간대" },
  { dimension: "CAPACITY", facet: "party_size", kind: "STRUCTURED", allowedModes: ["FILTER"], label: "인원" },
  { dimension: "LOCATION_ACCESS", facet: "region", kind: "STRUCTURED", allowedModes: ["FILTER", "RANK"], label: "지역" },
  { dimension: "LOCATION_ACCESS", facet: "distance_km", kind: "STRUCTURED", allowedModes: ["FILTER", "RANK"], label: "거리" },
  { dimension: "LOCATION_ACCESS", facet: "parking", kind: "STRUCTURED", allowedModes: ["FILTER", "RANK"], label: "주차" },
  { dimension: "PRICE", facet: "max_price", kind: "STRUCTURED", allowedModes: ["FILTER"], label: "최대 가격" },
  { dimension: "PRICE", facet: "cheapness", kind: "STRUCTURED", allowedModes: ["RANK"], label: "저렴함" },
  { dimension: "FACILITY", facet: "indoor", kind: "STRUCTURED", allowedModes: ["FILTER", "RANK"], label: "실내/실외" },
  { dimension: "FACILITY", facet: "amenity", kind: "STRUCTURED", allowedModes: ["FILTER", "RANK"], label: "설비" },
  { dimension: "FACILITY", facet: "ownership", kind: "STRUCTURED", allowedModes: ["FILTER"], label: "시설 유형" },
  { dimension: "FACILITY", facet: "open_24h", kind: "STRUCTURED", allowedModes: ["FILTER"], label: "24시간 운영" },
  { dimension: "FACILITY", facet: "instant_booking", kind: "STRUCTURED", allowedModes: ["FILTER"], label: "즉시 예약" },
  {
    dimension: "EXPERIENCE_QUALITY",
    facet: "cool",
    kind: "SEMANTIC",
    allowedModes: ["RANK"],
    label: "시원함",
    evidence: { amenities: ["AIR_CONDITIONING"], reviewAspects: ["TEMPERATURE_COMFORT"], spaceAttributes: ["indoor"] },
  },
  {
    dimension: "EXPERIENCE_QUALITY",
    facet: "cleanliness",
    kind: "SEMANTIC",
    allowedModes: ["RANK"],
    label: "청결",
    evidence: { reviewAspects: ["CLEANLINESS"] },
  },
  {
    dimension: "EXPERIENCE_QUALITY",
    facet: "beginner_friendly",
    kind: "SEMANTIC",
    allowedModes: ["RANK"],
    label: "초보 친화",
    evidence: { reviewAspects: ["BEGINNER_FRIENDLINESS"] },
  },
  { dimension: "EXPERIENCE_QUALITY", facet: "facility_condition", kind: "SEMANTIC", allowedModes: ["RANK"], label: "시설 상태", evidence: { reviewAspects: ["FACILITY_CONDITION"] } },
  { dimension: "EXPERIENCE_QUALITY", facet: "child_friendly", kind: "SEMANTIC", allowedModes: ["RANK"], label: "어린이 이용 적합성", evidence: {} },
]
export function facetSpec(facet: string): FacetSpec | undefined {
  return FACETS.find((f) => f.facet === facet)
}

/** 리뷰 작성 화면의 태그(디자인 원문) → 리뷰 판단 항목. 태그는 사용자 선택일 뿐 판단 결과가 아니다 */
export const REVIEW_TAGS = [
  "시설이 깨끗해요",
  "접근성이 좋아요",
  "가격이 합리적이에요",
  "주차가 편해요",
  "직원이 친절해요",
  "다시 방문하고 싶어요",
] as const

export const REVIEW_ASPECT_LABELS: Record<string, string> = {
  CLEANLINESS: "청결",
  TEMPERATURE_COMFORT: "냉난방 쾌적",
  PARKING: "주차",
  BEGINNER_FRIENDLINESS: "초보 친화",
  ACCESSIBILITY: "접근성",
  STAFF: "직원 응대",
  FACILITY_CONDITION: "시설 상태",
  PRICE_VALUE: "가격 만족",
}
