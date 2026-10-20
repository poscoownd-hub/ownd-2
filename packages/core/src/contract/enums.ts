// 공통 상태값·코드값. 두 앱과 서버가 이 파일의 값만 사용한다.
// Node 타입 스트리핑 호환을 위해 TS enum 대신 `as const` 배열 + 유니온을 쓴다.

export const SCHEMA_VERSION = 1

// ── 시설·공급 ──────────────────────────────────────────────
export const FACILITY_STATUS = ["DRAFT", "ACTIVE", "SUSPENDED", "CLOSED"] as const
export type FacilityStatus = (typeof FACILITY_STATUS)[number]

export const FACILITY_OWNERSHIP = ["PUBLIC", "PRIVATE"] as const
export type FacilityOwnership = (typeof FACILITY_OWNERSHIP)[number]

export const SPACE_STATUS = ["ACTIVE", "INACTIVE"] as const
export type SpaceStatus = (typeof SPACE_STATUS)[number]

/**
 * 슬롯의 운영 상태(사장님이 바꾸는 값).
 * 예약 여부는 슬롯 상태가 아니라 bookings에서 파생된다 → `SlotAvailability` 참고.
 */
export const SLOT_STATUS = ["OPEN", "BLOCKED", "CLOSED"] as const
export type SlotStatus = (typeof SLOT_STATUS)[number]

/** 조회 시점에 서버가 계산하는 슬롯 가용성(파생값, 저장하지 않음). */
export const SLOT_AVAILABILITY = [
  "AVAILABLE", // OPEN + 유효 가격 + 활성 예약 없음 + 미래
  "HELD", // PENDING_PAYMENT 예약이 점유 중
  "BOOKED", // CONFIRMED/COMPLETED 예약 존재
  "BLOCKED", // 사장님 차단
  "NO_PRICE", // OPEN이지만 유효 가격 없음 → 판매 불가
  "PAST", // 시작시각 경과
  "CLOSED",
] as const
export type SlotAvailability = (typeof SLOT_AVAILABILITY)[number]

/** 슬롯 점유로 간주되는 예약 상태. 저장소 유일 제약의 조건과 동일해야 한다. */
export const SLOT_OCCUPYING_BOOKING_STATUS = ["PENDING_PAYMENT", "CONFIRMED", "COMPLETED"] as const

// ── 검색 조건 ──────────────────────────────────────────────
export const CONDITION_DIMENSION = [
  "ACTIVITY",
  "SCHEDULE",
  "CAPACITY",
  "LOCATION_ACCESS",
  "PRICE",
  "FACILITY",
  "EXPERIENCE_QUALITY",
] as const
export type ConditionDimension = (typeof CONDITION_DIMENSION)[number]

export const CONDITION_KIND = ["STRUCTURED", "SEMANTIC"] as const
export type ConditionKind = (typeof CONDITION_KIND)[number]

export const CONDITION_MODE = ["FILTER", "RANK"] as const
export type ConditionMode = (typeof CONDITION_MODE)[number]

export const CONDITION_STATUS = ["PENDING", "ACTIVE", "ENDED"] as const
export type ConditionStatus = (typeof CONDITION_STATUS)[number]

export const CONDITION_ACTION = ["ADD", "UPDATE", "REMOVE", "NO_CHANGE"] as const
export type ConditionAction = (typeof CONDITION_ACTION)[number]

export const PRIORITY = ["LOW", "MEDIUM", "HIGH"] as const
export type Priority = (typeof PRIORITY)[number]
/** 조건 중요도 가중치: LOW=1, MEDIUM=2, HIGH=4 */
export const PRIORITY_WEIGHT: Record<Priority, number> = { LOW: 1, MEDIUM: 2, HIGH: 4 }

export const CONVERSATION_STATUS = ["OPEN", "CLOSED"] as const
export type ConversationStatus = (typeof CONVERSATION_STATUS)[number]

export const TURN_INTERPRETATION = ["INTERPRETED", "PARTIAL", "NEEDS_CONFIRMATION", "UNSUPPORTED"] as const
export type TurnInterpretation = (typeof TURN_INTERPRETATION)[number]

// ── 행동 이벤트 (아키텍처 7절 목록 그대로) ─────────────────────
export const EVENT_TYPE = [
  "search_results_viewed",
  "facility_impression",
  "facility_clicked",
  "facility_viewed",
  "map_search_this_area",
  "map_pin_clicked",
  "slot_viewed",
  "slot_selected",
  "booking_started",
] as const
export type EventType = (typeof EVENT_TYPE)[number]

// ── 예약·결제·취소·환불 ────────────────────────────────────
export const BOOKING_STATUS = [
  "REQUESTED", // 승인제(결제 없음): 이용자 신청, 사장님 승인 대기. 슬롯을 점유하지 않는다(여러 팀 신청 가능)
  "REJECTED", // 최종: 사장님 거절 또는 다른 신청 승인으로 마감
  "PENDING_PAYMENT",
  "CONFIRMED",
  "COMPLETED",
  "PAYMENT_FAILED", // 최종
  "EXPIRED", // 최종: 결제 대기 시간 초과 또는 승인 대기 시간 초과(이용 시작 + 30분)
  "CANCELLED", // 최종
] as const
export type BookingStatus = (typeof BOOKING_STATUS)[number]

export const BOOKING_CHANNEL = ["SEARCH", "MAP", "DIRECT", "SAVED"] as const
export type BookingChannel = (typeof BOOKING_CHANNEL)[number]

export const PAYMENT_STATUS = [
  "REQUESTED", // 서버가 PG 결제 요청 생성
  "APPROVED", // PG 확인 후 서버 확정
  "FAILED",
  "CANCELLED", // 승인 전 취소/만료
  "PARTIALLY_REFUNDED",
  "REFUNDED",
] as const
export type PaymentStatus = (typeof PAYMENT_STATUS)[number]

export const PAYMENT_PROVIDER_MODE = ["TEST", "LIVE"] as const
export type PaymentProviderMode = (typeof PAYMENT_PROVIDER_MODE)[number]

export const CANCELLATION_STATUS = ["ACCEPTED", "REJECTED", "MANUAL_REVIEW"] as const
export type CancellationStatus = (typeof CANCELLATION_STATUS)[number]

export const CANCELLED_BY = ["USER", "OPERATOR", "SYSTEM"] as const
export type CancelledBy = (typeof CANCELLED_BY)[number]

export const REFUND_STATUS = ["REQUESTED", "SUCCEEDED", "FAILED"] as const
export type RefundStatus = (typeof REFUND_STATUS)[number]

// ── 이용·리뷰 ─────────────────────────────────────────────
export const USAGE_STATUS = ["CHECKED_IN", "COMPLETED", "NO_SHOW", "UNCONFIRMED"] as const
export type UsageStatus = (typeof USAGE_STATUS)[number]

export const REVIEW_STATUS = ["PUBLISHED", "IN_REVIEW", "REJECTED"] as const
export type ReviewStatus = (typeof REVIEW_STATUS)[number]

/** 리뷰 판단 항목: 등록된 facet만. */
export const REVIEW_ASPECT = [
  "CLEANLINESS",
  "TEMPERATURE_COMFORT",
  "PARKING",
  "BEGINNER_FRIENDLINESS",
  "ACCESSIBILITY",
  "STAFF",
  "FACILITY_CONDITION",
  "PRICE_VALUE",
] as const
export type ReviewAspect = (typeof REVIEW_ASPECT)[number]

export const REVIEW_STANCE = ["NOT_RELATED", "POSITIVE", "NEGATIVE", "MIXED", "UNDETERMINED"] as const
export type ReviewStance = (typeof REVIEW_STANCE)[number]

export const DECISION_REVIEW_STATE = ["ACCEPTED", "NEEDS_REVIEW"] as const
export type DecisionReviewState = (typeof DECISION_REVIEW_STATE)[number]

// ── 변경 이력 ─────────────────────────────────────────────
export const CHANGE_TARGET = ["FACILITY", "SPACE", "SLOT", "SLOT_PRICE", "OPERATING_HOURS", "POLICY"] as const
export type ChangeTarget = (typeof CHANGE_TARGET)[number]

export const CHANGE_TYPE = ["CREATE", "UPDATE", "STATUS_CHANGE", "PRICE_CHANGE", "BLOCK", "UNBLOCK", "DELETE_SOFT"] as const
export type ChangeType = (typeof CHANGE_TYPE)[number]

export const OPERATOR_ROLE = ["OWNER", "MANAGER", "STAFF"] as const
export type OperatorRole = (typeof OPERATOR_ROLE)[number]

export const ACTOR_TYPE = ["USER", "OPERATOR", "SYSTEM", "PG_WEBHOOK"] as const
export type ActorType = (typeof ACTOR_TYPE)[number]

// ── v6 (D4 일정 변경 · D5 문의 · D14 1인 과금) ─────────────
/** 가격 단위: SLOT = 슬롯(공간×시간) 1회 대관가, PER_PERSON = 1인 가격 × 인원. 슬롯 점유는 두 경우 모두 예약 1건(정원 공유 없음, CONTRACT D14) */
export const PRICING_UNIT = ["SLOT", "PER_PERSON"] as const
export type PricingUnit = (typeof PRICING_UNIT)[number]

export const INQUIRY_STATUS = ["OPEN", "ANSWERED", "CLOSED"] as const
export type InquiryStatus = (typeof INQUIRY_STATUS)[number]
export const INQUIRY_AUTHOR = ["USER", "OPERATOR"] as const
export type InquiryAuthor = (typeof INQUIRY_AUTHOR)[number]

// ── v9 앱 알림(받은 알림함) ─────────────
/** 받는 사람 종류: USER = 소비자 앱, OPERATOR = 사장님 앱 */
export const NOTIFICATION_RECIPIENT = ["USER", "OPERATOR"] as const
export type NotificationRecipient = (typeof NOTIFICATION_RECIPIENT)[number]
/** 알림 종류. DB는 값 목록을 제한하지 않는다(종류 추가에 마이그레이션 불필요) */
export const NOTIFICATION_KIND = ["BOOKING_REQUESTED", "BOOKING_APPROVED", "BOOKING_REJECTED", "BOOKING_EXPIRED", "BOOKING_CANCELLED", "INQUIRY_MESSAGE"] as const
export type NotificationKind = (typeof NOTIFICATION_KIND)[number]
