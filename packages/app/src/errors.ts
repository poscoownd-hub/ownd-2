// 서버 호출 오류 → 화면 처리(두 앱 공용). 서버 호출 자체는 @ownd/core/client만 쓴다.
import { ApiClientError, UNREACHABLE_MESSAGE } from "@ownd/core/client"
import type { ErrorCode } from "@ownd/core/contract"

/** 서버에 닿지 못했거나(로컬 서비스 미기동·CORS·네트워크) 게이트웨이 오류 */
export function isUnreachable(e: unknown): boolean {
  if (e instanceof ApiClientError && e.error.code === "AWS_AUTH_REQUIRED") return false
  if (e instanceof ApiClientError) return e.isNetwork || e.status >= 502 || (e.status === 500 && e.error.message === UNREACHABLE_MESSAGE)
  return e instanceof SyntaxError || e instanceof TypeError
}

export function errorCode(e: unknown): ErrorCode | "NETWORK" | "UNKNOWN" {
  if (isUnreachable(e)) return "NETWORK"
  if (e instanceof ApiClientError) return e.error.code
  return "UNKNOWN"
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiClientError && ["AWS_AUTH_REQUIRED", "SERVICE_UNAVAILABLE", "REQUEST_OUTCOME_UNKNOWN"].includes(e.error.code)) return e.error.message
  if (isUnreachable(e)) return UNREACHABLE_MESSAGE
  if (e instanceof ApiClientError) return e.error.message
  if (e instanceof Error) return e.message
  return "알 수 없는 오류가 발생했어요."
}

export function errorDetails(e: unknown): Record<string, unknown> | undefined {
  return e instanceof ApiClientError ? e.error.details : undefined
}

export function isAuthError(e: unknown): boolean {
  return e instanceof ApiClientError && e.status === 401
}

/** UUID v4(이벤트 ID·멱등키). 네이티브 런타임에 crypto.randomUUID가 없을 수 있어 대체 구현을 둔다 */
export function newKey(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string; getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto
  if (c?.randomUUID) return c.randomUUID()
  const b = new Uint8Array(16)
  if (c?.getRandomValues) c.getRandomValues(b)
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}
