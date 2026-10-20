// 로컬 API 호출 계약. 서버(server/)와 두 앱의 클라이언트(core/src/client)가 함께 사용한다.
// 기본 경로: /api. 인증: Firebase ID 토큰(Authorization: Bearer, OWND_AUTH=firebase) 또는 로컬 개발용 헤더 `x-ownd-user` / `x-ownd-operator`(OWND_AUTH=dev).
// 모든 쓰기 요청 중 재시도 가능성이 있는 것은 `idempotencyKey`를 받는다.

import type {
  AppNotification,
  SegmentTimeBand,
  AmenityKey,
  AnalyticsEvent,
  Booking,
  Cancellation,
  CancellationPolicy,
  ConditionFit,
  ConditionTransition,
  ConditionVersion,
  Facility,
  FacilityChangeLog,
  FacilityMetricsDaily,
  GeoPoint,
  IsoUtc,
  LocalDate,
  MetricValue,
  Money,
  OperatingHours,
  OperatorAccount,
  Payment,
  QueryTurn,
  Refund,
  Review,
  ReviewDecision,
  SearchCandidate,
  SearchCondition,
  SearchExecution,
  Session,
  SlotView,
  Space,
  SupplySnapshot,
  Usage,
  User,
  BookingReschedule,
  FacilityInquiry,
  InquiryMessage,
} from "./entities.ts"
import type {
  PricingUnit,
  BookingChannel,
  ConditionDimension,
  ConditionMode,
  EventType,
  FacilityOwnership,
  Priority,
  UsageStatus,
} from "./enums.ts"

// ── 공통 ──────────────────────────────────────────────────
export interface Paged<T> {
  items: T[]
  total: number
}

/** 시설 요약(목록·지도 카드). 리뷰 집계는 검증된(PUBLISHED) 리뷰만 */
export interface FacilitySummary {
  facilityId: string
  name: string
  ownership: FacilityOwnership
  regionLabel: string
  location: GeoPoint
  sports: string[]
  imageUrls: string[]
  amenities: AmenityKey[]
  ratingAvg: number | null // 리뷰 0건이면 null (임의 평점 금지)
  reviewCount: number
  externalBookingUrl: string | null
  /** 다음 예약 가능 슬롯(현재 가용성 기준). 없으면 null */
  nextAvailable: { slotId: string; startsAt: IsoUtc; price: Money } | null
  minPrice: Money | null
  /** (추가, B) `?lat=&lng=`를 보낸 경우 기준점까지 거리(km). 없으면 null/생략 */
  distanceKm?: number | null
}

// ── 인증·세션 (개발용) ────────────────────────────────────
// POST /api/dev/login/user        { userId }        → { user, session }
// POST /api/dev/login/operator    { operatorId }    → { operator, facilityIds }
// GET  /api/dev/accounts                            → { users, operators }  (시드 계정 선택 화면용)
export interface DevLoginUserRes {
  user: User
  session: Session
}
export interface DevLoginOperatorRes {
  operator: OperatorAccount
  facilityIds: string[]
}

// ── 소비자: 시설 조회 ─────────────────────────────────────
// GET /api/facilities?sport=&region=           → Paged<FacilitySummary>     (탐색 홈의 기본 목록, 검색 실행 아님)
// GET /api/facilities/:facilityId              → FacilityDetailRes
// GET /api/facilities/:facilityId/slots?date=YYYY-MM-DD → SlotListRes (현재 가용성 재계산)
export interface FacilityDetailRes {
  facility: Facility
  imageUrls: string[]
  spaces: Space[]
  cancellationPolicy: CancellationPolicy
  ratingAvg: number | null
  reviewCount: number
  recentReviews: Array<Pick<Review, "reviewId" | "rating" | "tags" | "body" | "createdAt" | "reply"> & { authorName: string }>
  /** 리뷰 판단 집계(개발용 판단기 결과면 isDevelopmentJudge=true로 화면에 표기) */
  aspectSummary: Array<{ aspect: string; positive: number; negative: number; mixed: number; sample: number; isDevelopmentJudge: boolean; /** (v2 추가, B) sample < 최소 표본이면 true → 화면은 "데이터 부족" */ insufficient?: boolean }>
}
export interface SlotListRes {
  facilityId: string
  date: LocalDate
  timezone: string
  slots: Array<SlotView & { spaceName: string }>
}

// ── 소비자: 대화형 검색 ───────────────────────────────────
// POST /api/search/conversations                         { sessionId, origin? } → ConversationRes
// GET  /api/search/conversations/:id                     → ConversationRes (조건 현재 상태 + 실행 이력 목록)
// POST /api/search/conversations/:id/turns               TurnReq → TurnRes
// GET  /api/search/executions/:executionId               → ExecutionRes (과거 실행 재조회: 당시 스냅샷 그대로)
export interface ConversationRes {
  conversationId: string
  conditions: ConditionState[] // 현재(최신 버전) 조건, ENDED 포함
  executions: Array<Pick<SearchExecution, "executionId" | "triggerTurnId" | "executedAt" | "resultCount">>
  turns: Array<Pick<QueryTurn, "turnId" | "seq" | "maskedText" | "interpretation" | "createdAt">>
}

/** 화면 칩·조건 패널용 합성 뷰 */
export interface ConditionState {
  condition: SearchCondition
  version: ConditionVersion
}

/**
 * 한 턴 = 자연어 발화 또는 구조화 조작(필터 시트·칩 삭제·지도 이동) 또는 둘 다.
 * 구조화 조작도 반드시 이 경로로 보내 조건 레코드·버전·전이로 남긴다.
 */
export interface TurnReq {
  sessionId: string
  text?: string
  ops?: StructuredOp[]
  /** 검색 기준 위치(지도 '이 지역 다시 검색' 또는 설정된 활동 지역) */
  searchCenter?: GeoPoint | null
  /** false면 조건만 갱신하고 실행하지 않음 (기본 true) */
  execute?: boolean
  idempotencyKey: string
}
export type StructuredOp =
  | {
      op: "SET"
      dimension: ConditionDimension
      facet: string
      mode: ConditionMode
      payload: ConditionVersion["payload"]
      priority?: Priority
    }
  | { op: "REMOVE"; conditionId: string }
  | { op: "CONFIRM"; conditionId: string; payload?: ConditionVersion["payload"] } // PENDING → ACTIVE
  | { op: "RELAX"; conditionId: string } // 0건 결과에서 사용자가 선택한 완화 = 해당 FILTER를 RANK로 UPDATE 또는 REMOVE

export interface TurnRes {
  turn: QueryTurn
  transitions: ConditionTransition[]
  conditions: ConditionState[]
  /** PENDING 조건별 확인 질문 */
  confirmations: Array<{ conditionId: string; question: string; options?: Array<{ label: string; payload: ConditionVersion["payload"] }> }>
  /** 파서가 해석하지 못한 표현(값을 만들어내지 않음) */
  unparsed: string[]
  execution: ExecutionRes | null // 실행 안 했으면 null (예: 필수값 PENDING, execute=false)
  blockedReason: "CONDITION_CONFLICT" | "MISSING_REQUIRED" | null
}

export interface ExecutionRes {
  execution: SearchExecution
  executionConditions: Array<{ conditionVersionId: string; normalizedWeight: number | null; facet: string; mode: ConditionMode; label: string }>
  supply: SupplySnapshot
  candidates: CandidateView[]
}
/**
 * 홈 장소 검색(v10): POST /api/search/home { HomeSearchReq } → HomeSearchRes
 * 정렬: Jev 직접 점수만(전체 입력 문맥 + 후보별 확인된 근거). 코드 가중치·조건 게이트·보정 점수는 쓰지 않는다(사용자 결정, 10/17).
 * 기록: 같은 요청에서 데이터 축적 구조에 남긴다(CONTRACT.md 4절 홈 장소 검색)
 *   대화(searchKey당 1개) → 턴(turnKey당 1개: 마스킹 원문·파서·Jev 분류·조건 전이) → 실행(executionKey당 1개, search_kind=PLACE,
 *   그 시점 ACTIVE 조건 버전 고정) → 장소 후보(Jev가 평가한 전부, 순위·점수·근거 버전) → 후보 공급 요약.
 * 조건 분류(Jev)와 재정렬(Jev)은 동시에 호출한다. 조건 분류가 실패해도 재정렬 결과는 그대로 돌려주고 남은 조각은 해석 보류로 기록한다.
 * 검색 블록(contextTurnKeys): 보이는 블록의 입력만 Jev 문맥에 넣는다. 블록 X는 기록하지 않는다(뺀 입력의 조건은 기록상 남음).
 */
export interface HomeSearchReq {
  sessionId: string
  /** 결과 상자를 연 동안 유지되는 키(UUID) → 서버 검색 대화 1개 */
  searchKey: string
  /** 엔터 1번 = 턴 1개(UUID). 검색 중심만 바꿔 다시 찾을 때는 같은 키 → 새 턴 없이 새 실행 */
  turnKey: string
  /** 같은 키 재전송 = 같은 실행(저장된 응답). 후보 목록이 바뀌면 새 키 */
  executionKey: string
  text: string
  /** 지금 보이는 검색 블록의 turnKey(입력 순서). 있으면 Jev 문맥의 이전 입력은 이 블록들만(블록 X로 뺀 입력 제외). X 자체는 기록하지 않는다 */
  contextTurnKeys?: string[] | null
  searchCenter: GeoPoint | null
  radiusKm: number | null
  /** 후보를 모은 방법과 앱이 찾은 출처별 장소 수(가까운 60곳만 보내므로 전체 공급은 여기에). 공급 요약에 남긴다 */
  retrieval: { kakaoQueries: string[]; storedQuery: string | null; sport: string | null; found: Record<"OWND" | "PUBLIC" | "KAKAO", number> | null }
  places: PlaceRankInput[]
}
export interface HomeSearchRes {
  conversationId: string
  turnId: string
  executionId: string
  /** Jev 모델 버전(후보가 없어 재정렬하지 않았으면 "none") */
  judgeVersion: string
  algorithmVersion: string
  /** Jev가 평가한 후보만, 점수 내림차순(동점은 가까운 순). candidateId는 노출·클릭·예약 이벤트에 그대로 보낸다 */
  items: Array<{ key: string; rank: number; score: number; candidateId: string }>
}

export interface PlaceRankingReq {
  places: PlaceRankInput[]
}
export interface PlaceRankInput {
  /** 화면이 정한 식별자(예: "stored:fac_x", "kakao:123"). 응답에서 그대로 돌려준다 */
  key: string
  source: "OWND" | "PUBLIC" | "KAKAO"
  name: string
  /** 출처 분류(카카오 category, 공공 분류 등) */
  category: string | null
  address: string | null
  regionCode: string | null
  sportCodes: string[]
  distanceKm: number | null
  minPriceKrw: number | null
  /** 오운디 시설이면 시설 ID(서버가 설비·설명·후기 집계로 근거를 보강) */
  facilityId: string | null
}
export interface PlaceFitRow {
  conditionId: string
  facet: string
  mode: ConditionMode
  /** 0~1. 근거 없음은 null(해당 장소 점수에서 제외) */
  fit: number | null
}
export interface RankedPlace {
  key: string
  rank: number
  /** RANK 조건 가중 점수(근거 없는 조건은 중립 0.5로 계산). RANK 조건이 없으면 null */
  score: number | null
  matchedFilters: number
  failedFilters: number
  fits: PlaceFitRow[]
}
export interface PlaceRankingRes {
  conversationId: string
  /** 정렬에 쓴 ACTIVE 조건 수(0이면 입력 순서 그대로) */
  conditionCount: number
  algorithmVersion: string
  /** 의미 조건 판단기 버전(호출 없으면 "none", 실패 시 "unavailable") */
  judgeVersion: string
  /** 정렬된 순서. 입력에 있던 key를 빠짐없이 돌려준다 */
  items: RankedPlace[]
}

export interface CandidateView extends SearchCandidate {
  facility: FacilitySummary // 조회 시점 요약(이름·이미지 등). 가격·점수는 후보 스냅샷 값을 사용
  representativeSlot: { slotId: string; startsAt: IsoUtc; endsAt: IsoUtc; spaceName: string }
  fitsDetail: ConditionFit[]
}

// ── 소비자: 행동 이벤트 ───────────────────────────────────
// POST /api/events   { events: EventIn[] } → { accepted: string[], duplicates: string[], rejected: Array<{eventId, reason}> }
export type EventIn = Pick<
  AnalyticsEvent,
  "eventId" | "type" | "sessionId" | "executionId" | "candidateId" | "facilityId" | "spaceId" | "slotId" | "occurredAt" | "appVersion" | "props"
>
export interface EventsReq {
  events: EventIn[]
}
export interface EventsRes {
  accepted: string[]
  duplicates: string[]
  rejected: Array<{ eventId: string; reason: string }>
}
export type { EventType }

// ── 소비자: 예약·결제 ─────────────────────────────────────
// POST /api/bookings                        CreateBookingReq → BookingDetail   (승인제: REQUESTED, 슬롯 점유 없음 / 결제: PENDING_PAYMENT, 슬롯 점유)
// GET  /api/me/bookings                     → { items: BookingDetail[] }
// GET  /api/bookings/:bookingId             → BookingDetail
// POST /api/bookings/:bookingId/payments    { method, idempotencyKey } → StartPaymentRes
// POST /api/bookings/:bookingId/cancel      { reason, idempotencyKey } → BookingDetail (사용자 취소 → 정책 판정 → 환불)
// ── 개발용 테스트 PG (실제 PG 아님) ──
// GET  /api/dev-pg/checkout/:pgReference    → DevPgCheckout  (테스트 결제창 정보)
// POST /api/dev-pg/checkout/:pgReference/approve | /fail   → { redirect }  : 테스트 PG가 서버 웹훅을 호출
// POST /api/pg/webhook                      (PG → 서버) 서명 검증 후 결제 확정. 앱은 호출하지 않는다.
export interface CreateBookingReq {
  slotId: string
  partySize: number
  /** 사용자가 화면에서 본 가격. 서버 현재 가격과 다르면 PRICE_CHANGED */
  expectedPrice: Money
  sourceExecutionId: string | null
  sourceCandidateId: string | null
  channel: BookingChannel
  idempotencyKey: string
}
export interface BookingDetail {
  booking: Booking
  facility: Pick<Facility, "facilityId" | "name" | "regionLabel" | "timezone" | "ownership">
  space: Pick<Space, "spaceId" | "name" | "sport">
  payments: Payment[]
  cancellations: Cancellation[]
  refunds: Refund[]
  usage: Usage | null
  review: Review | null
  /** 화면 표시용 합성 상태 (서버 계산). 예: "결제 대기", "결제 완료", "환불 완료", "이용 완료" */
  displayStatus: string
  /** 지금 이 시각에 취소 시 환불 예정액(정책 기반). 취소 불가면 null */
  cancelQuote: { refundRate: number; refundAmount: Money; policyDescription: string } | null
  userDisplayName?: string // 사장님 화면 전용 (마스킹: "김○○")
  /** (v6) 예약 금액의 단위. PER_PERSON이면 facilityAmount = unitAmount × partySize */
  pricing: { unit: PricingUnit; unitAmount: Money }
  /** (v6 D4) 지금 이 보는 사람이 일정 변경을 할 수 있는지와, 못 하면 이유 */
  reschedule: { allowed: boolean; reason: string | null; deadline: IsoUtc | null }
  /** (v6 D4) 일정 변경 이력(오래된 순) */
  reschedules: BookingReschedule[]
}
// POST /api/bookings/:bookingId/reschedule           RescheduleReq → BookingDetail  (이용자: 전액 환불 가능 기간 안, 같은 시설·종목, 같은 금액)
// POST /api/owner/bookings/:bookingId/reschedule     RescheduleReq → BookingDetail  (사업자: 이용 시작 전, 같은 시설·종목, 같은 금액)
// 금액이 다른 슬롯은 PRICE_CHANGED(details.reason="RESCHEDULE_PRICE_DIFFERENCE"). 차액 결제·부분 환불은 실제 PG 정책이 정해진 뒤 별도 구현(CONTRACT D4)
export interface RescheduleReq {
  toSlotId: string
  /** 화면에서 본 새 슬롯 가격(단위 가격). 서버 현재 가격과 다르면 PRICE_CHANGED */
  expectedPrice: Money
  reason?: string
  idempotencyKey: string
}
export interface StartPaymentReq {
  method: string // 디자인: "카드 간편결제" | "카카오페이" | "토스페이" (테스트 PG에서는 표시용)
  idempotencyKey: string
}
export interface StartPaymentRes {
  payment: Payment
  /** 테스트 PG 결제창 경로. 실제 PG 연결 시 PG 결제창 URL로 대체 */
  checkoutUrl: string
  providerMode: "TEST" | "LIVE"
}
export interface DevPgCheckout {
  pgReference: string
  amount: Money
  bookingId: string
  status: "READY" | "APPROVED" | "FAILED"
  notice: string // "테스트 결제 · 실제 결제가 이루어지지 않습니다"
}

// ── 소비자: 리뷰 ──────────────────────────────────────────
// POST /api/bookings/:bookingId/review   { rating, tags, body, idempotencyKey } → { review, decisions }
export interface CreateReviewReq {
  rating: number
  tags: string[]
  body: string
  /** v2: POST /api/uploads/review-photo 로 먼저 올린 사진 키(최대 4장) */
  photoRefs?: string[]
  idempotencyKey: string
}
export interface CreateReviewRes {
  review: Review
  decisions: ReviewDecision[]
}

// ── 사장님: 시설·공간·슬롯·가격 ───────────────────────────
// 모든 /api/owner/* 는 x-ownd-operator 필요, 멤버십 없는 facilityId는 FORBIDDEN
// GET   /api/owner/facilities                                 → { items: Facility[] }
// POST  /api/owner/facilities                                 FacilityInput → Facility
// PATCH /api/owner/facilities/:facilityId                     Partial<FacilityInput> & { reason? } → Facility
// GET   /api/owner/facilities/:facilityId/spaces              → { items: Space[] }
// POST  /api/owner/facilities/:facilityId/spaces              SpaceInput → Space
// PATCH /api/owner/spaces/:spaceId                            Partial<SpaceInput> & { reason? } → Space
// GET   /api/owner/facilities/:facilityId/slots?from=&to=&spaceId=  → { items: OwnerSlotView[] }
// POST  /api/owner/spaces/:spaceId/slots/generate             GenerateSlotsReq → { created: SlotView[], skipped: Array<{startsAt, reason}> }
// POST  /api/owner/slots/:slotId/block    { reason }          → SlotView
// POST  /api/owner/slots/:slotId/unblock  {}                  → SlotView
// POST  /api/owner/slots/prices          SetPriceReq          → { updated: SlotView[] }   (새 slot_price 버전)
// GET   /api/owner/facilities/:facilityId/change-log          → { items: FacilityChangeLog[] }
export interface FacilityInput {
  name: string
  ownership: FacilityOwnership
  address: string
  regionCode: string
  regionLabel: string
  location: GeoPoint
  sports: string[]
  description: string
  parkingInfo: string
  amenities: AmenityKey[]
  imageKeys: string[]
  externalBookingUrl: string | null
  operatingHours: OperatingHours
  status?: Facility["status"]
}
export interface SpaceInput {
  name: string
  sport: string
  capacity: number
  indoor: boolean
  attributes: Space["attributes"]
  status?: Space["status"]
}
export interface GenerateSlotsReq {
  fromDate: LocalDate
  toDate: LocalDate
  /** 현지 시각 "HH:MM". 운영시간 밖이면 skip */
  startTimes: string[]
  durationMinutes: number
  price: Money | null // null이면 가격 미설정 슬롯(NO_PRICE) 생성
  /** (v6) 가격 단위. 생략하면 SLOT(1회 대관가) */
  pricingUnit?: PricingUnit
}
export interface SetPriceReq {
  slotIds: string[]
  price: Money
  /** (v6) 가격 단위. 생략하면 SLOT. 같은 금액이라도 단위가 바뀌면 새 가격 버전 */
  pricingUnit?: PricingUnit
  reason?: string
}
export type OwnerSlotBooking = Pick<Booking, "bookingId" | "status" | "partySize" | "totalAmount"> & { userDisplayName: string; paymentStatus: Payment["status"] | null; usageStatus: UsageStatus | null }
export interface OwnerSlotView extends SlotView {
  spaceName: string
  /** 대표 예약(확정 우선). 1회 대관 슬롯은 이것 하나 */
  booking: OwnerSlotBooking | null
  /** (v7 D14) 이 슬롯의 모든 점유 예약(1인 가격 슬롯은 여러 팀) */
  parties: OwnerSlotBooking[]
  /** (승인제) 이 슬롯의 승인 대기 신청 — 신청 시각 순(먼저 신청한 팀이 위). 점유하지 않는다 */
  requests?: OwnerSlotBooking[]
}

// ── (v6) 주소 → 좌표 후보(사장님 시설 위치) ──────────────────
// GET /api/owner/geo/address?query=   → AddressLookupRes  (카카오 로컬 주소 검색, 최대 5개. 키 없으면 EXTERNAL_NOT_CONNECTED)
// AWS: API Gateway가 이 경로만 VPC 밖 주소 검색 함수로 보낸다(Firebase ID 토큰 필수). 사람이 후보를 고르고 지도에서 확인한 뒤 시설 위치로 저장한다.
export interface AddressLookupRes {
  query: string
  provider: string
  items: Array<{ address: string; roadAddress: string | null; location: GeoPoint; precision: "BUILDING" | "AREA" }>
}

// ── (v6 D5) 시설 문의 ─────────────────────────────────────
// POST /api/me/inquiries                       CreateInquiryReq → InquiryDetail
// GET  /api/me/inquiries                       → { items: InquirySummary[] }
// GET  /api/me/inquiries/:inquiryId            → InquiryDetail
// POST /api/me/inquiries/:inquiryId/messages   { body, idempotencyKey } → InquiryDetail   (닫힌 문의는 불가)
// POST /api/me/inquiries/:inquiryId/close      {} → InquiryDetail
// GET  /api/owner/facilities/:facilityId/inquiries?status=OPEN,ANSWERED → { items: InquirySummary[], openCount }
// GET  /api/owner/inquiries/:inquiryId         → InquiryDetail (이용자 이름 마스킹)
// POST /api/owner/inquiries/:inquiryId/messages { body, idempotencyKey } → InquiryDetail (답변 → ANSWERED)
// POST /api/owner/inquiries/:inquiryId/close   {} → InquiryDetail
// 새 메시지는 받은 알림함(아래 v9 앱 알림)에 쌓인다. 두 앱은 /api/sync/version 폴링으로 갱신한다(원격 푸시 미연결).
export interface CreateInquiryReq {
  facilityId: string
  bookingId?: string | null
  subject: string
  body: string
  idempotencyKey: string
}
export interface InquirySummary {
  inquiry: FacilityInquiry
  facility: Pick<Facility, "facilityId" | "name">
  /** 사장님 화면: 마스킹 이름. 이용자 화면: 본인 */
  userDisplayName: string
  lastMessage: Pick<InquiryMessage, "authorType" | "body" | "createdAt"> | null
  messageCount: number
}
export interface InquiryDetail extends InquirySummary {
  messages: InquiryMessage[]
  booking: Pick<Booking, "bookingId" | "slotStartsAt" | "status"> | null
}

// ── 사장님: 예약·취소·환불·이용 ───────────────────────────
// GET  /api/owner/facilities/:facilityId/bookings?from=&to=&status=&needsUsage=1  → { items: BookingDetail[] }
//      (v2) needsUsage=1: 이용 확인 필요(확정 + 시작 지남 + 이용 완료·노쇼 미확인) 예약만. 다른 필터는 무시
// POST /api/owner/bookings/:bookingId/cancel   { reason, idempotencyKey }  → BookingDetail (사업자 취소: 전액 환불)
// POST /api/owner/bookings/:bookingId/usage    { status: UsageStatus }     → BookingDetail (이용 확인: CHECKED_IN/COMPLETED/NO_SHOW)
// ── 사장님: 리뷰 ──
// GET  /api/owner/facilities/:facilityId/reviews → { items: Array<{ review, decisions, booking, photoUrls }> , aspectSummary, ratingAvg, reviewCount, minSample }  (v2: photoUrls·ratingAvg·reviewCount·minSample 추가)
// POST /api/owner/reviews/:reviewId/reply        { body } → Review
// ── 사장님: 지표 ──
// POST /api/owner/facilities/:facilityId/metrics/recompute { from, to } → { days: number }
// GET  /api/owner/facilities/:facilityId/dashboard?from=&to=&spaceId=  → DashboardRes
export interface DashboardRes {
  facilityId: string
  period: { from: LocalDate; to: LocalDate; timezone: string }
  aggregatedAt: IsoUtc | null
  aggregationVersion: string
  /** 기간 합산 지표. 모든 비율은 numerator/denominator/denominatorLabel 포함 */
  totals: Record<DashboardMetricKey, MetricValue>
  daily: FacilityMetricsDaily[]
  /** 이 시설이 실제로 노출된 검색의 ACTIVE 조건 분포 (지역 전체 수요 아님) */
  exposedDemand: Array<{
    dimension: ConditionDimension
    facet: string
    label: string
    executions: number
    clicks: number
    bookings: number
    /** (v4) 조건 적용 방식과 RANK 우선순위 — 우선순위별 노출 후 행동 비교용 */
    mode?: "FILTER" | "RANK"
    priority?: "LOW" | "MEDIUM" | "HIGH" | null
    /** (v4) 이 조건이 실행에서 받은 정규화 가중치 평균(RANK만, FILTER는 null) */
    avgNormalizedWeight?: number | null
    /** (v4) 노출 실행 중 클릭·확정 예약 비율(분모 = 이 조건이 있는 노출 실행) */
    clickRate?: MetricValue
    bookingRate?: MetricValue
  }>
  /** 시간대(요일×시)별 가동률: 분자/분모 슬롯 시간 */
  occupancyGrid: Array<{ weekday: number; hour: number; bookedMinutes: number; sellableMinutes: number }>
  recentChanges: FacilityChangeLog[]
  /** (추가 2026-10-02, B) 지역 전체 검색 수요 — 이 시설의 수요가 아님. exposedDemand와 구분해 표시 */
  regionDemand?: RegionDemand
}
export interface RegionDemand {
  regionCode: string
  regionLabel: string
  /** 기간 중 이 지역 조건으로 실행된 검색 수 */
  executions: number
  /** 그중 결과 0건 */
  zeroResultExecutions: number
  /** 그중 이 시설이 실제 노출된 실행 수 */
  exposedExecutions: number
  note: string
  /** (v4) 공급 부족 근거: 같은 지역 검색들의 당시 공급 스냅샷(필터 통과 시설·가용 슬롯) */
  supply?: { avgFacilitiesAfterFilter: MetricValue; avgAvailableSlotsAfterFilter: MetricValue; zeroResultRate: MetricValue }
}

// ── (추가 2026-10-02, B) 사장님: 취소 정책 ─────────────────
// GET /api/owner/facilities/:facilityId/policy                 → OwnerPolicy
// PUT /api/owner/facilities/:facilityId/policy  PolicyUpdateReq → OwnerPolicy (새 버전, 변경 이력 기록. 기존 예약은 예약 당시 버전 유지)
// GET /api/owner/bookings/:bookingId                           → BookingDetail (사장님용, 예약자 마스킹)
export interface OwnerPolicy extends CancellationPolicy {
  facilityId: string
  createdAt: IsoUtc
  createdBy: string
}
export interface PolicyUpdateReq {
  rules: CancellationPolicy["rules"]
  description: string
  reason?: string
}

// ── (추가 2026-10-02, B) 개발용 상태·시계 ─────────────────
// GET  /api/dev/status → DevStatusRes : 연결된 어댑터(개발용/미연결) 표시
// GET  /api/dev/clock  / POST /api/dev/clock { offsetMinutes } : 개발용 서버 시계 이동(통합 시나리오 '이용 완료' 재현용)
// POST /api/dev-pg/checkout/:pgReference/resend-webhook : 같은 웹훅 재전송(멱등성 확인용)
export interface DevStatusRes {
  adapters: { store: string; objectStorage: string; judge: string; pg: string; geocoder: string }
  config: { platformFeeKrw: number; bookingHoldMinutes: number; metricsMinSample: number }
  clockOffsetMinutes: number
  serverNow: IsoUtc
}
export const DASHBOARD_METRIC_KEYS = [
  "impressions", // 고유 execution×facility facility_impression
  "clicks", // 고유 노출 중 click/facility_viewed 발생
  "slotViews",
  "bookingStarts",
  "ctr", // clicks / impressions
  "slotViewRate", // slotViews / impressions
  "bookingConversion", // 노출 출처 확정 예약 / impressions
  "confirmedBookings",
  "paymentConversion", // 승인 결제 / 확정 예약
  "grossRevenue", // 승인 결제액 (원)
  "refunds", // 성공 환불액
  "netRevenue",
  "cancellations",
  "cancellationRate", // 취소 / 확정 예약
  "occupancy", // 확정 예약 슬롯 시간 / 판매 가능 슬롯 시간
  "sellableSlots",
  "completedUsages",
  "noShows",
  "reviews",
  "ratingAvg",
  "repeatBookingRate",
] as const
export type DashboardMetricKey = (typeof DASHBOARD_METRIC_KEYS)[number]

/** 홈 화면 "오늘의 운영" 요약 (서버 계산, 현지 날짜 기준) */
// GET /api/owner/facilities/:facilityId/today → TodayRes
export interface TodayRes {
  localDate: LocalDate
  bookingsToday: MetricValue // 이용일 기준 확정 예약
  netRevenueToday: MetricValue // 결제액 − 환불액 · 이용일 기준
  occupancyToday: MetricValue
  openSlotsLeft: MetricValue
  pendingPayments: number // PENDING_PAYMENT 예약 수
  /** (승인제) 승인 대기 신청 수(마감 전). 목록은 owner bookings ?status=REQUESTED */
  pendingRequests?: number
  unansweredReviews: number
  unpricedOpenSlots: number
  upcoming: BookingDetail[]
  /** (v2 추가, B) 이용 확인 필요: 확정 + 시작 시각 지남 + 이용 완료·노쇼 미확인 예약 수. 목록은 owner bookings ?needsUsage=1 */
  usageToConfirm?: number
}

// ── 운영 이벤트 피드(두 앱 상호 반영 확인용) ───────────────
// GET /api/sync/version → { version: number }  : 저장소 변경 카운터. 앱이 폴링해 변경 시 재조회 (로컬 전용)
export interface SyncVersionRes {
  version: number
}

// ── (v9) 앱 알림 ───────────────
// GET  /api/me/notifications · /api/owner/notifications            → NotificationListRes (최근 100건, 새것부터)
// POST /api/me/notifications/read · /api/owner/notifications/read  { ids?: string[] } (없으면 전부 읽음) → { unreadCount }
export interface NotificationListRes {
  items: AppNotification[]
  unreadCount: number
}

export type {
  AnalyticsEvent,
  Booking,
  Cancellation,
  ConditionTransition,
  Facility,
  FacilityChangeLog,
  Payment,
  Refund,
  Review,
  ReviewDecision,
  SearchExecution,
  SlotView,
  Space,
  SupplySnapshot,
  Usage,
}

// ── (v4 2026-10-10) 사장님: 지역×종목×시간 집계 · 변경 전후 평가 ─────────
// GET  /api/owner/facilities/:facilityId/region-segments?from=&to=                 → RegionSegmentsRes
// GET  /api/owner/facilities/:facilityId/change-log/:changeId/impact?windowDays=14 → ChangeImpactRes
export const SEGMENT_METRIC_KEYS = [
  "executions",
  "zeroResultExecutions",
  "zeroResultRate",
  "avgFacilitiesAfterFilter",
  "avgAvailableSlotsAfterFilter",
  "exposedExecutions",
  "bookedExecutions",
  "bookingConversion",
  "conversations",
  "revisedConversations",
  "revisionRate",
  "zeroResultFirstExecutions",
  "abandonedConversations",
  "abandonRate",
] as const
export type SegmentMetricKey = (typeof SEGMENT_METRIC_KEYS)[number]
export const CHANGE_IMPACT_METRIC_KEYS = ["impressions", "ctr", "bookingConversion", "confirmedBookings", "grossRevenue", "netRevenue", "cancellationRate", "occupancy", "sellableSlots", "ratingAvg"] as const satisfies readonly DashboardMetricKey[]
export type ChangeImpactMetricKey = (typeof CHANGE_IMPACT_METRIC_KEYS)[number]

export interface RegionSegmentsRes {
  regionCode: string
  regionLabel: string
  period: { from: LocalDate; to: LocalDate; timezone: string }
  aggregatedAt: string | null
  aggregationVersion: string
  /** 기간 합산(일별 원천 분자·분모 합) — 종목×요청 시간대 */
  segments: Array<{ sport: string; timeBand: SegmentTimeBand; metrics: Record<SegmentMetricKey, MetricValue> }>
  note: string
}

export interface ChangeImpactRes {
  change: { changeId: string; targetType: string; targetId: string; changeType: string; changedAt: string; localDate: LocalDate }
  scope: { dimensionKey: string; spaceId: string | null; localHour: number | null; timezone: string }
  windowDays: number
  before: { from: LocalDate; to: LocalDate; totals: Record<ChangeImpactMetricKey, MetricValue>; sameHourOccupancy: MetricValue | null }
  after: { from: LocalDate; to: LocalDate; complete: boolean; totals: Record<ChangeImpactMetricKey, MetricValue>; sameHourOccupancy: MetricValue | null }
  /** 비교 가능성: 기간 미완료·공급 차이(판매 가능 슬롯 ±20% 초과)·표본 부족이면 false */
  comparable: boolean
  caveats: string[]
  aggregatedAt: string
}

// ── (v5 2026-10-10) 실제 인증(Firebase 이메일/비밀번호) ─────────
// GET  /api/auth/config                         → AuthConfigRes (로그인 불필요, 비밀값 없음)
// POST /api/auth/consumer/session  Bearer 토큰   → DevLoginUserRes  (첫 가입이면 body.displayName 필요)
// POST /api/auth/owner/session     Bearer 토큰   → DevLoginOperatorRes (새 사업자는 시설 0개 — 직접 등록)
// OWND_AUTH=firebase이면 모든 사용자·사업자 API가 Authorization: Bearer <Firebase ID 토큰>을 요구하고,
// x-ownd-user/x-ownd-operator 헤더와 /api/dev/accounts·/api/dev/login/*는 거부된다.
export interface AuthConfigRes {
  mode: "dev" | "firebase"
  devLogin: boolean
  firebaseProjectId: string | null
}
export interface AuthSessionReq {
  /** 처음 가입할 때만(2~20자) */
  displayName?: string
  appVersion?: string
}
