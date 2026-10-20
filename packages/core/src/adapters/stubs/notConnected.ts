// 실제 외부 연결 자리(미연결 스텁). 호출하면 EXTERNAL_NOT_CONNECTED(501)를 던진다.
// 연결된 것처럼 동작하지 않는다. 실제 연결은 ports/external.ts 인터페이스를 구현한 어댑터로 교체한다(container.ts).

import type {
  ClassifyUtteranceInput,
  ClassifyUtteranceOutput,
  JevClient,
  JudgeReviewInput,
  JudgeReviewOutput,
  PaymentGateway,
  SemanticFitInput,
  SemanticFitOutput,
} from "../../ports/external.ts"
import type { IsoUtc, Money } from "../../contract/entities.ts"
import { OwndError } from "../../contract/errors.ts"

function notConnected(what: string, env: string): OwndError {
  return new OwndError("EXTERNAL_NOT_CONNECTED", `${what}은(는) 아직 연결되지 않았어요. 로컬 개발은 ${env}로 실행해주세요.`, { adapter: what })
}

// 기존 import 경로 호환. 실제 TypeSafe HTTP 구현은 별도 어댑터에 둔다.
export { JevHttpClient } from "../jev/jevHttpClient.ts"

/** 실제 PG 자리. 상점 ID·비밀키는 PG_MERCHANT_ID / PG_SECRET_KEY (값 없음) */
export class RealPgGateway implements PaymentGateway {
  readonly provider = "real-pg"
  readonly mode = "LIVE" as const
  async createCheckout(_i: { paymentId: string; bookingId: string; amount: Money; idempotencyKey: string; method: string }): Promise<{ pgReference: string; checkoutUrl: string }> {
    throw notConnected("실제 PG", "OWND_PG=dev-test")
  }
  verifyWebhook(): boolean {
    return false
  }
  async fetchStatus(_ref: string): Promise<{ status: "READY" | "APPROVED" | "FAILED" | "CANCELLED"; approvedAmount: Money | null; approvedAt: IsoUtc | null }> {
    throw notConnected("실제 PG", "OWND_PG=dev-test")
  }
  async cancelUnapproved(_ref: string): Promise<void> {
    throw notConnected("실제 PG", "OWND_PG=dev-test")
  }
  async refund(_i: { pgReference: string; amount: Money; idempotencyKey: string }): Promise<{ refundReference: string; status: "SUCCEEDED" | "FAILED"; failureReason?: string }> {
    throw notConnected("실제 PG", "OWND_PG=dev-test")
  }
}
