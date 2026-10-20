// 공공·민간 외부 스포츠 자원 계약 (v3, 연수구 1차).
// 원칙
// - 외부 목록(공유누리·연수구 체육시설업 현황·기관 예약 경로)은 facilities/spaces/slots를 만들지 않는다. 오운디 예약 재고가 아니다.
// - 오운디 자체 시설(파트너가 등록한 시설→공간→슬롯→가격)은 기존 구조 그대로이며, 외부 자료가 덮어쓰지 않는다(병합은 "후보"로만 표시).
// - "등록 현황 / 이용 가능 표시 / 시간 조회 / 확정 예약"을 섞지 않는다. 공유누리 usePsblYn은 기관의 자원 사용가능 표시일 뿐 실시간 빈 슬롯이 아니다.
// - 외부 이동(기관 사이트 열기)은 예약 완료가 아니다. 오운디는 기관 결과를 확인할 수단이 없으면 확정으로 표시하지 않는다.

import type { GeoPoint, IsoUtc } from "./entities.ts"

export const EXTERNAL_SOURCE = [
  "ESHARE", // 공유누리 Open API(행정안전부)
  "YEONSU_SPORTS_BUSINESS_CSV", // 인천광역시 연수구_체육시설업 현황(data.go.kr 15065468) 파일
  "YEONSU_SPORTS_BUSINESS_API", // 같은 자료의 자동 API(승인된 주소 주입 시)
  "AGENCY_REGISTRY", // 공식 예약 경로 레지스트리(코드에 고정된 기관 포털)
] as const
export type ExternalSource = (typeof EXTERNAL_SOURCE)[number]

/** 목록 항목 종류 */
export const LISTING_KIND = ["FACILITY", "PROGRAM", "PARKING"] as const
export type ListingKind = (typeof LISTING_KIND)[number]

/**
 * 연결 수준: 오운디가 사용자를 어디까지 데려갈 수 있는가.
 * DIRECT_SLOT  오운디 자체 재고(시설→공간→슬롯). 오운디에서 예약·결제 상태를 서버가 확정
 * FACILITY     기관 사이트의 해당 시설(자원) 상세 페이지로 바로 연결
 * PORTAL       기관 예약 포털 첫 화면까지만(시설 검색은 사용자가 다시)
 * ONSITE       방문·전화 접수만(온라인 경로 미확인 또는 없음)
 * INFO_ONLY    등록 현황 정보만(예약 경로를 단정할 수 없음)
 */
export const CONNECTION_LEVEL = ["DIRECT_SLOT", "FACILITY", "PORTAL", "ONSITE", "INFO_ONLY"] as const
export type ConnectionLevel = (typeof CONNECTION_LEVEL)[number]

/** 출처가 말해 주는 데이터의 성격(화면 표기용) */
export const DATA_NATURE = [
  "REGISTRATION_STATUS", // 연간 등록 현황(현재 영업·빈자리 아님)
  "RESOURCE_LISTING", // 공유자원 목록(시설 존재·예약 경로)
  "SOURCE_AVAILABILITY_FLAG", // 기관이 표시한 사용가능 여부(실시간 슬롯 아님)
  "OWND_INVENTORY", // 오운디 자체 판매 슬롯(서버가 가용성 계산)
] as const
export type DataNature = (typeof DATA_NATURE)[number]

export interface Eligibility {
  /** 주민(거주) 조건: "연수구민 우선" 등 기관 문구. 모르면 null */
  residency: string | null
  /** 자격·연령·회원 조건 문구 */
  qualification: string | null
  /** 정원·인원 문구 또는 숫자(외부가 준 그대로) */
  capacity: string | null
  /** 이용료: 무료 여부와 금액 문구(외부 값. 오운디 결제 금액 아님) */
  free: boolean | null
  feeText: string | null
}

/** 저장 레코드: 외부 자원 1건 */
export interface ExternalListing {
  listingId: string // 접두사 "ext"
  source: ExternalSource
  externalId: string // (source, externalId) 유일 — 반복 수집 멱등 upsert 키
  kind: ListingKind
  name: string
  /** 출처 분류(공유누리 rsrcClsCd/분류명, 체육시설업 업종 등) */
  sourceCategory: string | null
  /** 스포츠 분류 결과(taxonomy SPORTS 코드) */
  sportCodes: string[]
  /** 스포츠 판정 근거(분류코드·업종·키워드). 추정이면 그 사실을 적는다 */
  sportBasis: string
  address: string | null
  regionCode: string | null // taxonomy REGIONS 키(예: INCHEON_YEONSU)
  location: GeoPoint | null
  coordinateStatus: "SOURCE" | "GEOCODED" | "MISSING"
  operatorName: string | null // 운영·관리기관
  agencyCode: string | null
  phone: string | null
  imageUrl: string | null // 외부 이미지 원본 URL(허용 호스트만)
  /** 외부 상세 페이지(허용 호스트 검증 통과한 것만) */
  detailUrl: string | null
  /** 외부 예약 페이지(허용 호스트 검증 통과한 것만) */
  bookingUrl: string | null
  /** 공식 예약 경로 레지스트리 ID(domain/bookingChannels.ts) */
  channelId: string | null
  connectionLevel: ConnectionLevel
  /** 예약 방식 문구: "온라인 예약" | "방문 접수" | "예약 불필요" 등 */
  reservationMethod: string | null
  eligibility: Eligibility
  dataNature: DataNature
  /** 공유누리 usePsblYn 원값(Y/N). 실시간 슬롯 아님 — 화면에는 "기관 표시: 사용 가능" */
  sourceAvailabilityFlag: string | null
  /** 출처가 밝힌 수정·기준일(공유누리 updYmd, CSV 파일 기준일) */
  sourceUpdatedAt: string | null
  /** 오운디가 마지막으로 출처에서 확인한 시각 */
  fetchedAt: IsoUtc
  status: "ACTIVE" | "MISSING_FROM_SOURCE" | "DELETED_AT_SOURCE"
  /** 내용 변경 감지용 해시(같으면 upsert 시 updatedAt 유지) */
  contentHash: string
  /** 자체 시설과의 중복 검토: 덮어쓰지 않고 후보만 기록 */
  mergeState: "UNREVIEWED" | "CANDIDATE" | "LINKED" | "DISTINCT"
  mergeCandidateFacilityIds: string[]
  linkedFacilityId: string | null
  /** 화면에 그대로 보여 줄 수 있는 출처 설명 필드(키·개인정보 없음) */
  extra: Record<string, string | number | boolean | null>
  createdAt: IsoUtc
  updatedAt: IsoUtc
}

/** 수집 실행 1회 기록 */
export interface ExternalSyncRun {
  runId: string // "xrun_..."
  source: ExternalSource
  scope: string // "sports" | "parking" | "education" | "resources" | "csv:<파일명>" 등
  startedAt: IsoUtc
  finishedAt: IsoUtc | null
  status: "SUCCEEDED" | "PARTIAL" | "FAILED" | "NOT_CONFIGURED"
  fetched: number
  inserted: number
  updated: number
  unchanged: number
  skipped: number // 스포츠 아님·필수값 누락 등
  markedMissing: number
  apiCalls: number
  error: string | null // 키가 가려진 메시지
  notes: string[]
}

// ── 화면용 ───────────────────────────────────────────────
export interface BookingChannelView {
  channelId: string
  name: string
  homeUrl: string
  connectionLevel: ConnectionLevel
  /** 버튼 문구와 상태 표시 */
  cta: { label: string; kind: "OPEN_EXTERNAL" | "CALL" | "VISIT" | "NONE" }
  requiresLogin: boolean
  /** "로그인 필요" "방문 접수" "대기 신청 가능" 등 기관 공통 안내 */
  badges: string[]
  /** 이 경로로 이동해도 예약 완료가 아님을 알리는 문장 */
  disclaimer: string
}

/** 소비자 통합 검색 결과 1건: 오운디 자체 시설 또는 외부 자원 */
export type PlaceSummary =
  | {
      kind: "OWND_FACILITY"
      id: string // facilityId
      name: string
      sportCodes: string[]
      regionLabel: string
      location: GeoPoint | null
      distanceKm: number | null
      connectionLevel: "DIRECT_SLOT"
      dataNature: "OWND_INVENTORY"
      ownership: "PUBLIC" | "PRIVATE"
      imageUrl: string | null
      nextAvailableStartsAt: IsoUtc | null
      minPriceKrw: number | null
      ratingAvg: number | null
      reviewCount: number
    }
  | {
      kind: "EXTERNAL_LISTING"
      id: string // listingId
      listingKind: ListingKind
      name: string
      sportCodes: string[]
      regionLabel: string
      address: string | null
      location: GeoPoint | null
      distanceKm: number | null
      connectionLevel: Exclude<ConnectionLevel, "DIRECT_SLOT">
      dataNature: DataNature
      source: ExternalSource
      sourceLabel: string
      operatorName: string | null
      imageUrl: string | null
      sourceUpdatedAt: string | null
      fetchedAt: IsoUtc
      freshness: "FRESH" | "STALE" | "UNKNOWN"
      channel: BookingChannelView | null
      /** 오운디 방문 인증 후기가 없음을 명시(외부 시설에 자체 후기 표시 금지) */
      owndReviews: "NOT_APPLICABLE"
    }

export interface PlacesRes {
  items: PlaceSummary[]
  total: number
  /** 지역 필터가 지원 범위 밖이면 그 사실을 알려 준다 */
  regionSupported: boolean
  /** 외부 데이터 보유 현황(출처별 마지막 확인) */
  sources: Array<{ source: ExternalSource; sourceLabel: string; listings: number; lastFetchedAt: IsoUtc | null; lastRunStatus: ExternalSyncRun["status"] | null }>
}

export interface ExternalPlaceDetailRes {
  listing: Omit<ExternalListing, "contentHash" | "mergeCandidateFacilityIds" | "linkedFacilityId" | "mergeState">
  sourceLabel: string
  freshness: "FRESH" | "STALE" | "UNKNOWN"
  channel: BookingChannelView | null
  /** 화면 문구: 이 데이터가 무엇이고 무엇이 아닌지 */
  dataNotes: string[]
  /** 주변 공유 주차장(같은 출처 데이터, 거리순) */
  nearbyParking: Array<{ listingId: string; name: string; address: string | null; distanceKm: number; free: boolean | null; bookingUrl: string | null }>
  /** 같은 기관·같은 곳의 운동 강좌 */
  relatedPrograms: Array<{ listingId: string; name: string; sportCodes: string[]; reservationMethod: string | null }>
  /** 자체 후기 없음(외부 시설은 오운디 방문 인증이 없다) */
  owndReviews: "NOT_APPLICABLE"
}

export interface PublicConfigRes {
  maps: {
    /** 웹 지도용 카카오 JavaScript 키(공개, 카카오 콘솔 도메인 등록으로 제한). 미설정이면 null → 앱은 간이 지도 사용. REST·네이티브 키는 넣지 않는다 */
    kakaoJavascriptKey: string | null
    webState: "disabled" | "configured" | "invalid"
    nativeNote: string
  }
  providers: Record<string, { state: "disabled" | "configured" | "invalid"; note: string }>
  /** 예약 방식: approval(신청 → 사장님 승인, 앱 결제 없음) | payment(앱 결제). 생략 = payment(이전 서버) */
  booking?: { flow: "approval" | "payment" }
}

// ── 라우트 ───────────────────────────────────────────────
// GET /api/places?sport=&region=&q=&kind=&lat=&lng=&radiusKm=&include=ownd,external → PlacesRes (로그인 불필요; radiusKm은 좌표 기준 100km 이하)
// GET /api/places/external/:listingId                                       → ExternalPlaceDetailRes
// GET /api/parking/nearby?lat=&lng=&radiusKm=                              → { items: ExternalPlaceDetailRes["nearbyParking"] }
// GET /api/booking-channels                                                 → { items: BookingChannelView[] }
// GET /api/public/config                                                    → PublicConfigRes (서버 비밀 없음)
// GET /api/owner/facilities/:facilityId/external-matches                    → { items: Array<{ listingId, name, source, sourceLabel, address, distanceKm }> }
// 수집·가져오기는 HTTP로 열지 않는다(CLI: npm run sync:eshare / import:yeonsu-csv / sync:yeonsu-api / places:geocode)
