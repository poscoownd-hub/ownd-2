// 저장소 포트. 서비스는 이 인터페이스에만 의존하고 SQL을 직접 쓰지 않는다.
// 구현: adapters/sqlite (로컬) / adapters/postgres (RDS, 운영).
//
// 설계: 테이블(컬렉션)별 타입 매핑 + 단순 조건 조회(Where) + 트랜잭션.
// 고유 제약(슬롯 중복 예약, 멱등키 등)과 CHECK(환불 합계)는 DB가 강제하고, 위반 시 ConstraintViolationError를 던진다.

import type {
  AnalyticsEvent,
  Booking,
  Cancellation,
  CancellationPolicy,
  ConditionTransition,
  ConditionVersion,
  ExecutionCondition,
  Facility,
  FacilityChangeLog,
  JudgeCallLog,
  AuthIdentity,
  SegmentMetricsDaily,
  FacilityMembership,
  FacilityMetricsDaily,
  IsoUtc,
  Money,
  OperatorAccount,
  Payment,
  QueryTurn,
  Refund,
  Review,
  ReviewDecision,
  SearchCandidate,
  PlaceCandidate,
  PlaceSupplySnapshot,
  SearchCondition,
  SearchConversation,
  SearchExecution,
  Session,
  Slot,
  SlotPrice,
  Space,
  SupplySnapshot,
  Usage,
  User,
  SlotPriceUnit,
  BookingReschedule,
  FacilityInquiry,
  InquiryMessage,
  AppNotification,
} from "../contract/entities.ts"
import type { ChatMessage, ChatRead, ChatRoom, CommunityPost, CommunityPostComment, CommunityPostPhoto, CommunityPostReaction, Follow, ReviewComment, ReviewLike, SavedFacility, UserProfile } from "../contract/social.ts"
import type { ExternalListing, ExternalSyncRun } from "../contract/publicSports.ts"
import type { SchoolReservation } from "../contract/schools.ts"
import type { WorkoutLog } from "../contract/workoutLogs.ts"

export interface StoredPolicy extends CancellationPolicy {
  facilityId: string
  createdAt: IsoUtc
  createdBy: string
}

/** v2 소셜: 닉네임(displayName)은 users.display_name이 원본이라 프로필 테이블에는 두지 않는다 */
export type StoredUserProfile = Omit<UserProfile, "displayName">

/** 후보 + 대표 슬롯 스냅샷(과거 실행 재조회용) */
export interface StoredCandidate extends SearchCandidate {
  repSlotStartsAt: IsoUtc
  repSlotEndsAt: IsoUtc
  repSpaceName: string
  createdAt: IsoUtc
}

export interface StoredExecutionCondition extends ExecutionCondition {
  facet: string
  mode: ConditionVersion["mode"]
  label: string
}

export interface RejectedEvent {
  rejectId: string
  eventId: string
  userId: string | null
  reason: string
  payload: unknown
  receivedAt: IsoUtc
}

export interface IdempotencyRecord {
  scope: string
  key: string
  requestHash: string
  response: unknown
  createdAt: IsoUtc
}

/** 개발용 테스트 PG의 거래 상태(실제 PG 아님) */
export interface DevPgTransaction {
  pgReference: string
  paymentId: string
  bookingId: string
  amount: Money
  method: string
  status: "READY" | "APPROVED" | "FAILED" | "CANCELLED"
  refundedAmount: number
  approvedAt: IsoUtc | null
  createdAt: IsoUtc
  updatedAt: IsoUtc
}

export interface Collections {
  users: User
  sessions: Session
  operators: OperatorAccount
  memberships: FacilityMembership
  facilities: Facility
  spaces: Space
  slots: Slot
  slotPrices: SlotPrice
  policies: StoredPolicy
  conversations: SearchConversation
  turns: QueryTurn
  conditions: SearchCondition
  conditionVersions: ConditionVersion
  transitions: ConditionTransition
  executions: SearchExecution
  executionConditions: StoredExecutionCondition
  supplySnapshots: SupplySnapshot
  candidates: StoredCandidate
  placeCandidates: PlaceCandidate
  placeSupplySnapshots: PlaceSupplySnapshot
  events: AnalyticsEvent
  rejectedEvents: RejectedEvent
  bookings: Booking
  payments: Payment
  cancellations: Cancellation
  refunds: Refund
  usages: Usage
  reviews: Review
  reviewDecisions: ReviewDecision
  changeLog: FacilityChangeLog
  metricsDaily: FacilityMetricsDaily
  idempotency: IdempotencyRecord
  devPgTransactions: DevPgTransaction
  // v2 소셜 (contract/social.ts)
  userProfiles: StoredUserProfile
  follows: Follow
  reviewLikes: ReviewLike
  reviewComments: ReviewComment
  savedFacilities: SavedFacility
  communityPosts: CommunityPost
  communityPostReactions: CommunityPostReaction
  communityPostPhotos: CommunityPostPhoto
  communityPostComments: CommunityPostComment
  chatRooms: ChatRoom
  chatMessages: ChatMessage
  chatReads: ChatRead
  schoolReservations: SchoolReservation
  workoutLogs: WorkoutLog
  // v3 외부 스포츠 자원 (contract/publicSports.ts)
  externalListings: ExternalListing
  externalSyncRuns: ExternalSyncRun
  // v4 판단 호출 계측 · 지역×종목×시간 집계
  judgeCalls: JudgeCallLog
  segmentMetricsDaily: SegmentMetricsDaily
  // v5 실제 인증 연결
  authIdentities: AuthIdentity
  // v6 D14 1인 과금 · D4 일정 변경 · D5 시설 문의
  slotPriceUnits: SlotPriceUnit
  bookingReschedules: BookingReschedule
  inquiries: FacilityInquiry
  inquiryMessages: InquiryMessage
  // v9 앱 알림
  notifications: AppNotification
}
export type CollectionName = keyof Collections

/** 단순 조건: 값(=, null이면 IS NULL) | {in} | {gte,gt,lte,lt} | {ne} */
export type Cond<V> = V | null | { in: V[] } | { gte?: V; gt?: V; lte?: V; lt?: V } | { ne: V | null }
export type Where<T> = { [K in keyof T]?: Cond<T[K]> }
export interface FindOptions<T> {
  orderBy?: Array<[keyof T & string, "asc" | "desc"]>
  limit?: number
}

export interface Store {
  insert<C extends CollectionName>(c: C, row: Collections[C]): Promise<void>
  /** 기본키/고유 제약 충돌이면 false (멱등 수신용) */
  insertIgnore<C extends CollectionName>(c: C, row: Collections[C]): Promise<boolean>
  /** 기본키 기준 upsert (집계 테이블 재생성용) */
  upsert<C extends CollectionName>(c: C, row: Collections[C]): Promise<void>
  update<C extends CollectionName>(c: C, where: Where<Collections[C]>, patch: Partial<Collections[C]>): Promise<number>
  get<C extends CollectionName>(c: C, where: Where<Collections[C]>): Promise<Collections[C] | null>
  find<C extends CollectionName>(c: C, where?: Where<Collections[C]>, opts?: FindOptions<Collections[C]>): Promise<Array<Collections[C]>>
  count<C extends CollectionName>(c: C, where?: Where<Collections[C]>): Promise<number>
  remove<C extends CollectionName>(c: C, where: Where<Collections[C]>): Promise<number>
}

export interface Repository {
  readonly kind: "sqlite" | "postgres"
  /** 쓰기 트랜잭션(BEGIN IMMEDIATE 수준 직렬화). 성공 시 동기화 버전 +1 (derived=true: 파생 데이터 재계산은 올리지 않음) */
  tx<T>(fn: (s: Store) => Promise<T>, opts?: { derived?: boolean }): Promise<T>
  /** 읽기 전용 조회 */
  read<T>(fn: (s: Store) => Promise<T>): Promise<T>
  /** 쓰기마다 증가하는 단조 카운터 (재시작에도 유지) */
  syncVersion(): Promise<number>
  /** 모든 데이터 삭제 후 스키마 재생성 (시드 --reset) */
  reset(): Promise<void>
  close(): Promise<void>
}

/** DB 제약 위반. constraint는 제약/인덱스/트리거 식별자 */
export class ConstraintViolationError extends Error {
  readonly kind: "UNIQUE" | "CHECK" | "FOREIGN_KEY"
  readonly constraint: string
  constructor(kind: "UNIQUE" | "CHECK" | "FOREIGN_KEY", constraint: string, message: string) {
    super(message)
    this.kind = kind
    this.constraint = constraint
  }
}
