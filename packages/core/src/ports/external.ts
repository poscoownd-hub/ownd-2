// 외부 연결 경계(포트). 이번 작업에서는 개발용 구현(adapters/dev)만 연결된다.
// 실제 Jev / PG / S3 / 지오코더 연결은 이 인터페이스의 새 구현을 추가하고 config에서 선택하는 것으로 끝나야 한다.
// 상위 서비스(search, review, payment)는 이 인터페이스에만 의존한다.

import type { ConditionDimension, ConditionMode, Priority, ReviewAspect, ReviewStance } from "../contract/enums.ts"
import type { GeoPoint, IsoUtc, Money } from "../contract/entities.ts"

// ── Jev: 선택지가 제한된 판단만 ───────────────────────────
// 금지: 열린 값 추출(날짜·금액·지역 등), 자유 서술 요약, 예약 가능/결제 성공/DB 상태 확정.

export interface JevJudgeMeta {
  /** "dev-rule-judge@1" 같은 판단기 식별자. 개발용이면 isDevelopment=true */
  judgeVersion: string
  questionSchemaVersion: string
  isDevelopment: boolean
}

/** 1) 발화 조각이 어떤 등록 facet과 관련되는가 + 필수/선호 + 방향 + priority */
export interface ClassifyUtteranceInput {
  utterance: string // 마스킹된 발화 (개인정보 제거 후)
  /** 파서가 이미 값을 추출한 구간은 제외하고 남은 조각들 */
  fragments: string[]
  activeConditions: Array<{ conditionId: string; dimension: ConditionDimension; facet: string; mode: ConditionMode; priority: Priority | null }>
  allowedFacets: Array<{ dimension: ConditionDimension; facet: string; allowedModes: ConditionMode[] }>
}
export interface ClassifiedIntent {
  fragment: string
  /** 등록 facet 중 선택, 관련 없음이면 null */
  facet: string | null
  dimension: ConditionDimension | null
  necessity: "REQUIRED" | "PREFERRED" | "UNKNOWN"
  direction: "MORE" | "LESS" | "NEUTRAL" | null // 예: 저렴함 = LESS(가격)
  priority: Priority | null // RANK일 때만
  /** 기존 조건과의 관계 */
  relation: { kind: "NEW" | "MODIFIES" | "RETRACTS" | "UNRELATED"; conditionId: string | null }
  confidence: number // 0~1
}
export interface ClassifyUtteranceOutput {
  intents: ClassifiedIntent[]
  meta: JevJudgeMeta
}

/** 2) 근거가 있는 시설 설명·리뷰 집계가 의미 조건에 얼마나 맞는가 */
export interface SemanticFitInput {
  facet: string
  direction: "MORE" | "LESS" | "NEUTRAL" | null
  evidence: {
    evidenceVersion: string
    facilityDescription: string
    amenities: string[]
    spaceAttributes: Record<string, string | number | boolean>
    /** 검증된 리뷰의 항목별 판단 집계 (원문 아님) */
    reviewAspects: Array<{ aspect: ReviewAspect; positive: number; negative: number; mixed: number; sample: number }>
  }
}
export interface SemanticFitOutput {
  /** 근거 부족이면 null → 상위 로직이 해당 조건을 제외하고 재정규화 */
  fit: number | null
  insufficientEvidence: boolean
  confidence: number
  meta: JevJudgeMeta
}

/** 3) 리뷰의 등록 항목별 입장 */
export interface JudgeReviewInput {
  reviewId: string
  maskedBody: string
  tags: string[]
  aspects: ReviewAspect[]
}
export interface JudgeReviewOutput {
  decisions: Array<{ aspect: ReviewAspect; stance: ReviewStance; intensity: number | null; confidence: number }>
  meta: JevJudgeMeta
}

export interface DirectPlaceRankInput {
  requests: string[]
  places: Array<{ key: string; description: string; distanceKm: number | null; minPriceKrw: number | null; facts?: Record<string, unknown> }>
}
export interface DirectPlaceRankOutput {
  items: Array<{ key: string; score: number }>
  meta: JevJudgeMeta
}

export interface JevClient {
  /** 홈: 입력 문맥과 후보를 직접 판단. 기존 조건 분해·코드 가중치 계산을 거치지 않는다. */
  rankPlaces?(input: DirectPlaceRankInput): Promise<DirectPlaceRankOutput>
  classifyUtterance(input: ClassifyUtteranceInput): Promise<ClassifyUtteranceOutput>
  semanticFit(input: SemanticFitInput): Promise<SemanticFitOutput>
  judgeReview(input: JudgeReviewInput): Promise<JudgeReviewOutput>
}

// ── 결정론적 열린 값 추출 ─────────────────────────────────
export interface Geocoder {
  /** 지역 명칭 → 지역 코드·중심 좌표. 모르면 null (값을 만들어내지 않음) */
  resolveRegion(text: string): Promise<{ regionCode: string; label: string; center: GeoPoint } | null>
}

// ── PG ────────────────────────────────────────────────────
export interface PaymentGateway {
  readonly provider: string
  readonly mode: "TEST" | "LIVE"
  /** 결제 요청 생성 → PG 참조 ID와 결제창 URL */
  createCheckout(input: { paymentId: string; bookingId: string; amount: Money; idempotencyKey: string; method: string }): Promise<{
    pgReference: string
    checkoutUrl: string
  }>
  /** 웹훅 서명 검증. 실패 시 false */
  verifyWebhook(headers: Record<string, string | undefined>, rawBody: string): boolean
  /** 웹훅을 믿지 않고 PG에 상태를 재조회 (금액·통화·참조 일치 검증용) */
  fetchStatus(pgReference: string): Promise<{ status: "READY" | "APPROVED" | "FAILED" | "CANCELLED"; approvedAmount: Money | null; approvedAt: IsoUtc | null }>
  cancelUnapproved(pgReference: string): Promise<void>
  refund(input: { pgReference: string; amount: Money; idempotencyKey: string }): Promise<{ refundReference: string; status: "SUCCEEDED" | "FAILED"; failureReason?: string }>
}

// ── 객체 저장소(S3 경계) ──────────────────────────────────
export interface ObjectStorage {
  readonly kind: "local-fs" | "s3"
  put(input: { key: string; body: string | Uint8Array; contentType: string; retentionDays: number | null }): Promise<{ key: string; expiresAt: IsoUtc | null }>
  get(key: string): Promise<{ body: Uint8Array; contentType: string } | null>
  /** 보존 만료된 객체 삭제. 반환: 삭제된 키 */
  purgeExpired(now: IsoUtc): Promise<string[]>
  publicUrl(key: string): string
}

export interface Clock {
  now(): Date
}
