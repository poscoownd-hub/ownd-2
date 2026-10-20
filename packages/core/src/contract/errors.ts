// 공통 오류 형식. 서버는 항상 { error: ApiError } 와 아래 HTTP 상태를 반환한다.

export const ERROR_CODE = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403, // 사업자가 허가되지 않은 facility_id 접근 등
  NOT_FOUND: 404,
  SLOT_UNAVAILABLE: 409, // 예약 직전 재검사 실패(이미 점유/차단/가격 없음/과거)
  DUPLICATE_BOOKING: 409, // 동일 슬롯 중복 예약 (서비스 + DB 유일 제약)
  CAPACITY_EXCEEDED: 409,
  PRICE_CHANGED: 409, // 클라이언트가 본 가격과 서버 현재 가격 불일치
  INVALID_STATE_TRANSITION: 409,
  REFUND_EXCEEDS_PAYMENT: 409,
  CONDITION_CONFLICT: 409, // 모순되는 ACTIVE FILTER → 검색 미실행
  HOLD_EXPIRED: 410,
  PAYMENT_DECLINED: 402,
  IDEMPOTENCY_MISMATCH: 422, // 같은 멱등키로 다른 요청 본문
  EXTERNAL_NOT_CONNECTED: 501, // 연결되지 않은 외부 기능 호출(실제 Jev·PG 등)
  AWS_AUTH_REQUIRED: 503, // AWS 임시 인증 만료. 앱 사용자 세션은 유지
  SERVICE_UNAVAILABLE: 503, // 일시적인 연결 장애
  REQUEST_OUTCOME_UNKNOWN: 504, // 변경 요청 응답 유실: 같은 멱등 키로 재시도
  INTERNAL: 500,
} as const
export type ErrorCode = keyof typeof ERROR_CODE

export interface ApiError {
  code: ErrorCode
  message: string // 사용자에게 보여줄 수 있는 한국어 문장
  details?: Record<string, unknown>
}

export class OwndError extends Error {
  readonly code: ErrorCode
  readonly details?: Record<string, unknown>
  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message)
    this.code = code
    this.details = details
  }
  get httpStatus(): number {
    return ERROR_CODE[this.code]
  }
  toJSON(): ApiError {
    return { code: this.code, message: this.message, details: this.details }
  }
}
