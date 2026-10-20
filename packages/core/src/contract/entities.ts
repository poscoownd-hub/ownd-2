// 아키텍처 4절 테이블에 대응하는 레코드 타입.
// 규칙: TS/JSON은 camelCase, DB 컬럼은 snake_case. 시각은 UTC ISO-8601 문자열(`...Z`).
// 금액은 `Money`(최소 화폐 단위 정수 + 통화코드). ID는 접두사가 붙은 문자열(ids.ts).

import type {
  ActorType,
  BookingChannel,
  BookingStatus,
  CancellationStatus,
  CancelledBy,
  ChangeTarget,
  ChangeType,
  ConditionAction,
  ConditionDimension,
  ConditionKind,
  ConditionMode,
  ConditionStatus,
  ConversationStatus,
  DecisionReviewState,
  EventType,
  FacilityOwnership,
  FacilityStatus,
  OperatorRole,
  PaymentProviderMode,
  PaymentStatus,
  Priority,
  RefundStatus,
  ReviewAspect,
  ReviewStance,
  ReviewStatus,
  SlotAvailability,
  SlotStatus,
  SpaceStatus,
  TurnInterpretation,
  UsageStatus,
  PricingUnit,
  InquiryStatus,
  InquiryAuthor,
  NotificationKind,
  NotificationRecipient,
} from "./enums.ts"

export type IsoUtc = string // "2026-10-12T09:00:00.000Z"
export type LocalDate = string // "2026-10-12" (시설 시간대 기준 현지 날짜)
export type CurrencyCode = "KRW"
export interface Money {
  amount: number // 최소 화폐 단위 정수 (KRW는 원 단위)
  currency: CurrencyCode
}
export interface GeoPoint {
  lat: number
  lng: number
}

/** 모든 주요 레코드의 공통 메타. */
export interface RecordMeta {
  createdAt: IsoUtc
  updatedAt: IsoUtc
  createdBy: string // user_id | operator_id | "system"
  schemaVersion: number
}

// ── 사용자·세션·사업자 ────────────────────────────────────
export interface User extends RecordMeta {
  userId: string
  status: "ACTIVE" | "SUSPENDED" | "DELETED"
  displayName: string // 닉네임. 연락처 등 PII는 저장하지 않는다(로컬 개발).
}
export interface Session {
  sessionId: string
  userId: string
  startedAt: IsoUtc
  lastActiveAt: IsoUtc
  endedAt: IsoUtc | null
  appVersion: string
}
export interface OperatorAccount extends RecordMeta {
  operatorId: string
  displayName: string
  status: "ACTIVE" | "SUSPENDED"
}
export interface FacilityMembership {
  operatorId: string
  facilityId: string
  role: OperatorRole
  createdAt: IsoUtc
}

// ── 시설·공간·슬롯·가격 ───────────────────────────────────
/** 등록된 설비/속성 키. 검색 FACILITY 차원의 STRUCTURED facet과 1:1. */
export const AMENITY_KEYS = [
  "PARKING",
  "SHOWER",
  "LOCKER",
  "EQUIPMENT_RENTAL",
  "AIR_CONDITIONING",
  "LIGHTING",
  "CHANGING_ROOM",
  "WIFI",
] as const
export type AmenityKey = (typeof AMENITY_KEYS)[number]

export interface Facility extends RecordMeta {
  facilityId: string
  name: string
  ownership: FacilityOwnership
  status: FacilityStatus
  timezone: string // IANA, 기본 "Asia/Seoul"
  address: string
  regionCode: string // 예: "SEOUL_SEONGDONG" (지역 사전 키)
  regionLabel: string // 예: "성동구 성수동"
  location: GeoPoint
  sports: string[] // 종목 코드(ACTIVITY 사전), 예: ["TENNIS"]
  description: string
  parkingInfo: string
  amenities: AmenityKey[]
  /** 대표 이미지 객체 키(ObjectStorage). 로컬은 앱 public 경로를 허용 */
  imageKeys: string[]
  externalBookingUrl: string | null // 공공시설 외부 예약 연결
  cancellationPolicyId: string
  operatingHours: OperatingHours
}
/** 요일(0=일..6=토)별 운영시간, 현지 시각 "HH:MM". null = 휴무 */
export type OperatingHours = Record<"0" | "1" | "2" | "3" | "4" | "5" | "6", { open: string; close: string } | null>

export interface Space extends RecordMeta {
  spaceId: string
  facilityId: string
  name: string // "하드코트 A"
  sport: string // 종목 코드
  capacity: number // 최대 이용 인원
  indoor: boolean
  attributes: Record<string, string | number | boolean> // 속성 JSONB (surface, size_m2 …)
  status: SpaceStatus
}

export interface Slot extends RecordMeta {
  slotId: string
  spaceId: string
  facilityId: string // 비정규화(조회·집계 편의). spaces.facility_id와 항상 일치
  startsAt: IsoUtc
  endsAt: IsoUtc
  status: SlotStatus
  capacity: number // 슬롯 정원 (기본 = space.capacity)
  blockReason: string | null
}

export interface SlotPrice {
  priceId: string
  slotId: string
  price: Money
  effectiveFrom: IsoUtc
  effectiveTo: IsoUtc | null // null = 현재 유효
  createdAt: IsoUtc
  createdBy: string
}

/** 조회용 합성 뷰: 슬롯 + 현재 가격 + 파생 가용성 */
export interface SlotView extends Slot {
  currentPrice: Money | null
  priceId: string | null
  /** (v6) currentPrice의 단위. PER_PERSON이면 예약 금액 = currentPrice × 인원 */
  pricingUnit: PricingUnit
  availability: SlotAvailability
  /** (v7 D14) 지금 더 받을 수 있는 인원. 1인 가격 슬롯은 정원 − 유효 점유 인원(여러 팀), 1회 대관 슬롯은 예약 가능하면 정원 아니면 0 */
  remainingCapacity: number
  /** (v7 D14) 유효 점유(확정·이용 완료·유효한 결제 대기) 인원 합 */
  occupiedPartySize: number
}

export interface CancellationPolicy {
  policyId: string
  version: number
  /** 이용 시작 N시간 전까지 refundRate(0~1). 시간 내림차순 규칙 목록 */
  rules: Array<{ hoursBeforeStart: number; refundRate: number }>
  description: string // "이용 24시간 전 전액 환불"
}

// ── 대화형 검색 ───────────────────────────────────────────
export interface SearchConversation {
  conversationId: string
  userId: string
  status: ConversationStatus
  createdAt: IsoUtc
  endedAt: IsoUtc | null
}

export interface QueryTurn {
  turnId: string
  conversationId: string
  seq: number // 대화 내 유일
  sessionId: string
  rawTextRef: string | null // ObjectStorage(S3) 키. 마스킹된 원문. 보존 만료 후 null 아님 + rawExpired=true
  rawExpiresAt: IsoUtc | null
  maskedText: string // 로컬 개발 편의를 위한 마스킹 텍스트 사본(운영에서는 S3에만)
  interpretation: TurnInterpretation
  parserVersion: string
  createdAt: IsoUtc
}

/** payload: 연산자·정규화 값·단위·기준·부정 여부. facet별 허용 형태는 domain/conditionSchema.ts에서 검증 */
export interface ConditionPayload {
  op: "EQ" | "IN" | "LTE" | "GTE" | "BETWEEN" | "NEAR" | "HAS" | "PREFER_LOW" | "PREFER_HIGH" | "PREFER"
  value?: string | number | boolean | string[] | { from: string; to: string } | GeoPoint
  unit?: string // "KRW" | "PERSON" | "KM" | "LOCAL_TIME" | "LOCAL_DATE" | "MINUTE"
  reference?: { location?: GeoPoint; regionCode?: string; asOf?: IsoUtc; timezone?: string }
  negated?: boolean
  label?: string // 화면 칩 표시용 한국어 라벨(값 아님)
}

export interface SearchCondition {
  conditionId: string
  conversationId: string
  dimension: ConditionDimension
  facet: string // 예: "sport", "date", "time_range", "party_size", "region", "distance_km", "parking", "max_price", "cheapness", "cool", "cleanliness"
  currentStatus: ConditionStatus
  currentVersionId: string
  createdTurnId: string
  endedTurnId: string | null
}

export interface ConditionVersion {
  conditionVersionId: string
  conditionId: string
  version: number // (conditionId, version) 유일
  kind: ConditionKind
  mode: ConditionMode
  payload: ConditionPayload
  priority: Priority | null // RANK만. FILTER는 null
  status: ConditionStatus
  sourceTurnId: string
  confidence: number // 0~1
  pendingReason: string | null // PENDING 사유 → 확인 질문
  taxonomyVersion: string
  judgeVersion: string // 판단기 버전 ("dev-rule-judge@1" 등, 실제 Jev 아님을 명시)
  createdAt: IsoUtc
}

export interface ConditionTransition {
  transitionId: string
  turnId: string
  conditionId: string
  action: ConditionAction
  fromVersionId: string | null
  toVersionId: string | null
  rationale: string
  createdAt: IsoUtc
}

export interface SearchExecution {
  executionId: string
  conversationId: string
  triggerTurnId: string
  userId: string
  sessionId: string
  executedAt: IsoUtc
  searchLocation: GeoPoint | null
  searchRegionCode: string | null
  resultCount: number // 필터 통과 시설 수
  algorithmVersion: string // 점수 함수 버전
  sortPolicyVersion: string // RANK 없음 시 결정론 정렬 정책 버전
  status: "EXECUTED" | "BLOCKED_CONFLICT"
  /**
   * (v10) SLOT = 예약 슬롯 후보 실행(supply_snapshots·search_candidates),
   * PLACE = 홈 장소 검색 실행(place_supply_snapshots·search_place_candidates, Jev 직접 점수 정렬)
   */
  searchKind: "SLOT" | "PLACE"
}

export interface ExecutionCondition {
  executionId: string
  conditionVersionId: string
  normalizedWeight: number | null // FILTER는 null
}

export interface SupplySnapshot {
  executionId: string
  searchArea: { regionCode: string | null; center: GeoPoint | null; radiusKm: number | null }
  searchWindow: { from: IsoUtc; to: IsoUtc }
  facilitiesBeforeFilter: number
  facilitiesAfterFilter: number
  availableSlotsAfterFilter: number
  priceMin: Money | null
  priceMax: Money | null
  priceMedian: Money | null
  appliedFilters: string[] // conditionVersionId 목록
  relaxableConditionIds: string[] // 0건일 때 완화 후보 (사용자 선택 시에만 적용)
  snapshotAt: IsoUtc
}

/** 조건별 적합도. 근거 부족이면 fit=null, insufficientEvidence=true */
export interface ConditionFit {
  conditionVersionId: string
  facet: string
  fit: number | null // 0~1
  insufficientEvidence: boolean
  evidenceVersion: string | null
  judgeVersion: string // "code:price@1" | "dev-rule-judge@1" | (향후) "jev:<model>@<schema>"
}

export interface SearchCandidate {
  candidateId: string
  executionId: string
  facilityId: string // 동일 실행·시설 중복 금지
  spaceId: string // 대표 공간
  slotId: string // 대표 슬롯
  displayPrice: Money // 표시 당시 가격
  distanceKm: number | null
  fits: ConditionFit[] // fit JSONB
  appliedWeights: Record<string, number> // 근거 부족 재정규화 후 실제 사용 가중치 (conditionVersionId → w)
  finalScore: number
  rank: number // 1부터
  exposable: boolean // 노출 대상 여부(서버 판단). 실제 노출은 facility_impression 이벤트로만 판정
  availableSlotCount: number
}

/**
 * (v10) 홈 장소 검색 후보: 한 실행에서 Jev가 실제로 평가·정렬한 장소(최대 60곳) 전부.
 * 오운디 시설은 facilityId, 공공 시설은 listingId로 연결한다. 카카오 장소는 출처·순위·점수·거리만 남기고 카카오 정보(ID·이름·주소)는 저장하지 않는다.
 * 같은 실행·시설 중복 금지 → (executionId, facilityId)로도 후보를 찾을 수 있다.
 */
export interface PlaceCandidate {
  placeCandidateId: string
  executionId: string
  rank: number // 1부터
  source: "OWND" | "PUBLIC" | "KAKAO"
  facilityId: string | null // OWND만
  listingId: string | null // PUBLIC(저장된 공공 목록)만
  displayName: string | null // 표시 당시 이름(OWND·PUBLIC만)
  distanceKm: number | null
  displayPrice: Money | null // 표시 당시 최저가(알 때만)
  score: number // Jev 적합도 0~1
  evidenceVersion: string // Jev에 준 근거의 버전(시설·목록 갱신 시각, 후기 표본 수)
  judgeVersion: string // Jev 모델 버전
  exposable: boolean
  createdAt: IsoUtc
}

/** (v10) 홈 장소 검색 당시 후보 공급 요약(슬롯 공급이 아니라 장소 후보 수) */
export interface PlaceSupplySnapshot {
  executionId: string
  searchCenter: GeoPoint | null
  radiusKm: number | null
  /** 후보를 모은 방법(카카오 검색어·오운디/공공 검색어·종목)과 앱이 찾은 출처별 장소 수(앱은 가까운 60곳만 보낸다) */
  retrieval: { kakaoQueries: string[]; storedQuery: string | null; sport: string | null; found: Record<"OWND" | "PUBLIC" | "KAKAO", number> | null }
  receivedCount: number // 앱이 보낸 후보 수
  evaluatedCount: number // 가까운 순으로 Jev가 평가한 수(최대 60)
  receivedBySource: Record<"OWND" | "PUBLIC" | "KAKAO", number>
  evaluatedBySource: Record<"OWND" | "PUBLIC" | "KAKAO", number>
  priceMin: Money | null // 평가 후보 중 가격을 아는 곳
  priceMax: Money | null
  priceMedian: Money | null
  snapshotAt: IsoUtc
}

// ── 행동 이벤트 ───────────────────────────────────────────
export interface AnalyticsEvent {
  eventId: string // 앱이 생성한 UUID. 재전송 시 동일 ID → 멱등
  type: EventType
  userId: string
  sessionId: string
  executionId: string | null
  candidateId: string | null
  /** (v10) 홈 장소 검색 후보. 앱은 candidateId로 보내고 서버가 후보 종류를 확인해 여기에 저장한다 */
  placeCandidateId: string | null
  facilityId: string | null
  spaceId: string | null
  slotId: string | null
  occurredAt: IsoUtc // 앱 기준 발생시각
  receivedAt: IsoUtc // 서버 수신시각
  appVersion: string
  props: Record<string, string | number | boolean | null> // 예: position, viewMode("LIST"|"MAP")
}

// ── 예약·결제·취소·환불 ───────────────────────────────────
export interface Booking extends RecordMeta {
  bookingId: string
  userId: string
  facilityId: string
  spaceId: string
  slotId: string
  sourceExecutionId: string | null
  sourceCandidateId: string | null
  channel: BookingChannel // 검색 없이 시작한 예약은 출처 NULL + 유입경로
  partySize: number
  /** 예약 당시 확정 금액(가격 스냅샷). 이후 slot_prices 변경과 무관 */
  priceId: string
  facilityAmount: Money
  platformFee: Money
  totalAmount: Money
  slotStartsAt: IsoUtc // 스냅샷
  slotEndsAt: IsoUtc
  status: BookingStatus
  holdExpiresAt: IsoUtc | null // PENDING_PAYMENT 점유 만료
  cancellationPolicyId: string
  cancellationPolicyVersion: number
  idempotencyKey: string // (userId, idempotencyKey) 유일
  failureReason: string | null
}

export interface Payment extends RecordMeta {
  paymentId: string
  bookingId: string
  provider: string // "dev-test-pg" | (향후) 실제 PG 이름
  providerMode: PaymentProviderMode // TEST면 실제 돈이 오가지 않음
  pgReference: string | null // PG 발급 참조 ID
  requestedAmount: Money
  approvedAmount: Money | null
  refundedAmount: Money // 누적 성공 환불액 ≤ approvedAmount
  status: PaymentStatus
  approvedAt: IsoUtc | null
  failureReason: string | null
  idempotencyKey: string // 유일
}

export interface Cancellation {
  cancellationId: string
  bookingId: string
  requestedBy: CancelledBy
  requesterId: string
  reason: string
  policyId: string
  policyVersion: number
  refundRate: number
  expectedRefund: Money
  status: CancellationStatus
  requestedAt: IsoUtc
  decidedAt: IsoUtc | null
}

export interface Refund {
  refundId: string
  paymentId: string
  bookingId: string
  cancellationId: string | null
  amount: Money
  status: RefundStatus
  pgReference: string | null
  idempotencyKey: string
  requestedAt: IsoUtc
  completedAt: IsoUtc | null
  failureReason: string | null
}

// ── 이용·리뷰 ─────────────────────────────────────────────
export interface Usage {
  usageId: string
  bookingId: string // 유일
  facilityId: string
  status: UsageStatus
  evidence: "OPERATOR_CHECK" | "QR_CHECKIN" | "SYSTEM_TIMEOUT" // 로컬은 OPERATOR_CHECK
  confirmedBy: string
  checkedInAt: IsoUtc | null
  completedAt: IsoUtc | null
  createdAt: IsoUtc
}

export interface Review extends RecordMeta {
  reviewId: string
  bookingId: string // 유일 (이용 완료 예약 1건 원칙)
  usageId: string
  userId: string
  facilityId: string
  spaceId: string
  rating: number // 1~5
  tags: string[] // 디자인의 "어떤 점이 좋았나요?" 선택지 원문
  bodyRef: string // ObjectStorage 키
  body: string // 로컬 편의 사본 (운영: S3만)
  photoRefs: string[]
  status: ReviewStatus
  reply: { body: string; operatorId: string; repliedAt: IsoUtc } | null
}

export interface ReviewDecision {
  reviewDecisionId: string
  reviewId: string
  facilityId: string
  aspect: ReviewAspect
  stance: ReviewStance
  intensity: number | null // 0~1
  confidence: number
  judgeModel: string // "dev-rule-judge" (개발용) | 향후 Jev 모델명
  questionSchemaVersion: string
  isDevelopmentJudge: boolean // true면 실제 Jev 판단 아님
  decidedAt: IsoUtc
  reviewState: DecisionReviewState
}

// ── 변경 이력·지표 ────────────────────────────────────────
export interface FacilityChangeLog {
  changeId: string
  facilityId: string
  targetType: ChangeTarget
  targetId: string
  changeType: ChangeType
  before: unknown
  after: unknown
  reason: string | null
  actorType: ActorType
  actorId: string
  changedAt: IsoUtc
}

/** 지표 값. 데이터 부족이면 value=null + insufficient=true. 비율은 numerator/denominator 동반 */
export interface MetricValue {
  value: number | null
  numerator?: number
  denominator?: number
  denominatorLabel?: string
  insufficient: boolean
  note?: string
}

export interface FacilityMetricsDaily {
  facilityId: string
  localDate: LocalDate
  dimensionKey: string // "ALL" | "space:<id>" | "sport:<code>"
  metrics: Record<string, MetricValue>
  aggregationVersion: string
  aggregatedAt: IsoUtc
}

// ── v4 (2026-10-10) 판단 호출 계측 · 지역×종목×시간 검색 집계 ─────────────
/** 판단기(Jev 또는 개발용) 호출 계측. 비용(호출·항목 수)·지연·실패·재처리 범위만 남기고 원문·판단 내용은 담지 않는다(아키텍처 6·8절) */
export interface JudgeCallLog {
  callId: string
  purpose: "CLASSIFY_UTTERANCE" | "SEMANTIC_FIT" | "REVIEW_JUDGMENT"
  /** turnId | executionId | reviewId */
  refId: string
  judgeVersion: string
  callCount: number
  /** 판단 대상 항목 수: 발화 조각 / 후보×의미 조건 / 리뷰 판단 항목 */
  itemCount: number
  failedCount: number
  /** 근거 부족·판단 불가 응답 수 */
  insufficientCount: number
  /** 호출 지연 합계(ms) */
  latencyMs: number
  /** 이미 판단한 대상을 다시 처리한 호출(재처리 범위 계측) */
  isReprocess: boolean
  calledAt: IsoUtc
}

export const SEGMENT_TIME_BANDS = ["DAWN", "MORNING", "AFTERNOON", "EVENING", "ANY"] as const
export type SegmentTimeBand = (typeof SEGMENT_TIME_BANDS)[number]

/** 지역×종목×요청 시간대 × 현지 날짜(검색 실행일) 검색·공급 집계. 업체 수요가 아니라 지역 전체 지표다 */
export interface SegmentMetricsDaily {
  localDate: LocalDate
  /** REGIONS 키 | "UNSPECIFIED"(지역 조건 없음) */
  regionCode: string
  /** SPORTS 키 | "MULTI"(여러 종목) | "UNSPECIFIED" */
  sport: string
  timeBand: SegmentTimeBand
  metrics: Record<string, MetricValue>
  aggregationVersion: string
  aggregatedAt: IsoUtc
}

// ── v5 (2026-10-10) 실제 인증 연결: 외부 인증 주체 ↔ 오운디 사용자/사업자 ─────────
/** Firebase uid(sub) → 오운디 user_id 또는 operator_id. 앱별로 따로 연결하고 시드 계정에 자동 연결하지 않는다.
 *  이메일 등 PII는 저장하지 않는다(인증 제공자가 보관). */
export interface AuthIdentity {
  provider: "FIREBASE"
  subject: string // Firebase uid (ID 토큰 sub)
  principalType: "USER" | "OPERATOR"
  principalId: string // users.user_id | operator_accounts.operator_id
  emailVerified: boolean
  createdAt: IsoUtc
  lastLoginAt: IsoUtc
}

// ── v6 (2026-10-10) D4 일정 변경 · D5 시설 문의 · D14 1인 과금 ─────────
/** 1인 가격 표시. 행이 없는 가격은 SLOT(1회 대관가). 가격 버전(price_id)별 불변 */
export interface SlotPriceUnit {
  priceId: string
  pricingUnit: "PER_PERSON"
  createdAt: IsoUtc
  createdBy: string
}

/** 확정 예약의 일정 변경 기록(같은 예약 ID 유지, 이전·새 슬롯·가격 버전 스냅샷) */
export interface BookingReschedule {
  rescheduleId: string
  bookingId: string
  facilityId: string
  requestedBy: "USER" | "OPERATOR"
  requesterId: string
  fromSlotId: string
  fromSpaceId: string
  fromPriceId: string
  fromStartsAt: IsoUtc
  fromEndsAt: IsoUtc
  toSlotId: string
  toSpaceId: string
  toPriceId: string
  toStartsAt: IsoUtc
  toEndsAt: IsoUtc
  reason: string | null
  createdAt: IsoUtc
}

/** 이용자 → 시설 문의 스레드 */
export interface FacilityInquiry {
  inquiryId: string
  facilityId: string
  userId: string
  bookingId: string | null
  subject: string
  status: InquiryStatus
  lastMessageAt: IsoUtc
  closedAt: IsoUtc | null
  closedBy: string | null
  idempotencyKey: string
  createdAt: IsoUtc
  updatedAt: IsoUtc
}

export interface InquiryMessage {
  messageId: string
  inquiryId: string
  authorType: InquiryAuthor
  authorId: string
  body: string
  createdAt: IsoUtc
}

/** (v9) 앱 알림. 상태 변경과 같은 트랜잭션에서 만든다. 지우지 않고 readAt으로 읽음 표시 */
export interface AppNotification {
  notificationId: string
  recipientType: NotificationRecipient
  recipientId: string
  kind: NotificationKind
  title: string
  body: string
  facilityId: string | null
  bookingId: string | null
  inquiryId: string | null
  createdAt: IsoUtc
  readAt: IsoUtc | null
}
