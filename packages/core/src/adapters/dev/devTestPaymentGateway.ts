// 개발용 테스트 PG (PaymentGateway 구현). **실제 PG가 아니며 실제 돈이 오가지 않는다** (mode=TEST).
// - 결제창: GET /api/dev-pg/checkout/:pgReference (서버가 제공)
// - 승인/실패 트리거: POST /api/dev-pg/checkout/:pgReference/approve|fail → 서명(HMAC-SHA256)된 웹훅을 서버에 보낸다
// - 상태: 메모리 캐시 + DB(dev_pg_transactions). fetchStatus는 DB 기준(서버 재시작에도 유지)

import { createHmac, timingSafeEqual } from "node:crypto"
import type { PaymentGateway } from "../../ports/external.ts"
import type { DevPgTransaction, Repository } from "../../ports/repository.ts"
import type { IsoUtc, Money } from "../../contract/entities.ts"
import { OwndError } from "../../contract/errors.ts"
import { newUuid } from "../../contract/ids.ts"

export const DEV_PG_PROVIDER = "dev-test-pg"
export const DEV_PG_SIGNATURE_HEADER = "x-devpg-signature"
export const DEV_PG_TIMESTAMP_HEADER = "x-devpg-timestamp"

export interface DevPgWebhookBody {
  eventId: string
  pgReference: string
  status: "APPROVED" | "FAILED" | "CANCELLED"
  sentAt: IsoUtc
}

/** 웹훅 전송 함수: 서버에서는 HTTP로 자기 자신의 /api/pg/webhook 호출, 시드·테스트에서는 서비스 직접 호출 */
export type WebhookSender = (headers: Record<string, string>, rawBody: string) => Promise<void>

export class DevTestPaymentGateway implements PaymentGateway {
  readonly provider = DEV_PG_PROVIDER
  readonly mode = "TEST" as const
  private cache = new Map<string, DevPgTransaction>()
  private repo: Repository
  private secret: string
  private clock: () => Date
  webhookSender: WebhookSender | null = null

  constructor(opts: { repo: Repository; webhookSecret: string; clock: () => Date }) {
    this.repo = opts.repo
    this.secret = opts.webhookSecret
    this.clock = opts.clock
  }

  private now(): IsoUtc {
    return this.clock().toISOString()
  }

  private async load(pgReference: string): Promise<DevPgTransaction> {
    const row = await this.repo.read((s) => s.get("devPgTransactions", { pgReference }))
    if (!row) throw new OwndError("NOT_FOUND", "테스트 결제 건을 찾을 수 없어요.", { pgReference })
    this.cache.set(pgReference, row)
    return row
  }

  private async save(pgReference: string, patch: Partial<DevPgTransaction>): Promise<DevPgTransaction> {
    const updated = await this.repo.tx(async (s) => {
      await s.update("devPgTransactions", { pgReference }, { ...patch, updatedAt: this.now() })
      return (await s.get("devPgTransactions", { pgReference }))!
    })
    this.cache.set(pgReference, updated)
    return updated
  }

  async createCheckout(input: { paymentId: string; bookingId: string; amount: Money; idempotencyKey: string; method: string }) {
    const existing = await this.repo.read((s) => s.get("devPgTransactions", { paymentId: input.paymentId }))
    if (existing) return { pgReference: existing.pgReference, checkoutUrl: this.checkoutPath(existing.pgReference) }
    const pgReference = `devpg_${newUuid().replace(/-/g, "").slice(0, 20)}`
    const row: DevPgTransaction = {
      pgReference,
      paymentId: input.paymentId,
      bookingId: input.bookingId,
      amount: input.amount,
      method: input.method,
      status: "READY",
      refundedAmount: 0,
      approvedAt: null,
      createdAt: this.now(),
      updatedAt: this.now(),
    }
    await this.repo.tx((s) => s.insert("devPgTransactions", row))
    this.cache.set(pgReference, row)
    return { pgReference, checkoutUrl: this.checkoutPath(pgReference) }
  }

  checkoutPath(pgReference: string): string {
    return `/api/dev-pg/checkout/${pgReference}`
  }

  sign(timestamp: string, rawBody: string): string {
    return createHmac("sha256", this.secret).update(`${timestamp}.${rawBody}`).digest("hex")
  }

  verifyWebhook(headers: Record<string, string | undefined>, rawBody: string): boolean {
    const sig = headers[DEV_PG_SIGNATURE_HEADER]
    const ts = headers[DEV_PG_TIMESTAMP_HEADER]
    if (!sig || !ts) return false
    if (Math.abs(Date.now() - Number(ts)) > 5 * 60 * 1000) return false // 재전송 공격 방지 창(실시간 기준)
    const expected = Buffer.from(this.sign(ts, rawBody), "hex")
    const given = Buffer.from(sig, "hex")
    return expected.length === given.length && timingSafeEqual(expected, given)
  }

  async fetchStatus(pgReference: string) {
    const t = await this.load(pgReference)
    return {
      status: t.status,
      approvedAmount: t.status === "APPROVED" ? t.amount : null,
      approvedAt: t.approvedAt,
    }
  }

  async cancelUnapproved(pgReference: string): Promise<void> {
    const t = await this.load(pgReference)
    if (t.status === "READY") await this.save(pgReference, { status: "CANCELLED" })
  }

  async refund(input: { pgReference: string; amount: Money; idempotencyKey: string }) {
    const scope = "devpg-refund"
    const prior = await this.repo.read((s) => s.get("idempotency", { scope, key: input.idempotencyKey }))
    if (prior) return prior.response as { refundReference: string; status: "SUCCEEDED" | "FAILED"; failureReason?: string }
    const t = await this.load(input.pgReference)
    let result: { refundReference: string; status: "SUCCEEDED" | "FAILED"; failureReason?: string }
    if (t.status !== "APPROVED") result = { refundReference: "", status: "FAILED", failureReason: "승인되지 않은 결제" }
    else if (t.refundedAmount + input.amount.amount > t.amount.amount) result = { refundReference: "", status: "FAILED", failureReason: "환불 가능 금액 초과" }
    else {
      await this.save(input.pgReference, { refundedAmount: t.refundedAmount + input.amount.amount })
      result = { refundReference: `devpg_rf_${newUuid().replace(/-/g, "").slice(0, 16)}`, status: "SUCCEEDED" }
    }
    await this.repo.tx((s) =>
      s.insert("idempotency", { scope, key: input.idempotencyKey, requestHash: `${input.pgReference}:${input.amount.amount}`, response: result, createdAt: this.now() }),
    )
    return result
  }

  // ── 개발용 결제창 조작 ─────────────────────────────────
  async checkout(pgReference: string) {
    return this.load(pgReference)
  }

  /** 테스트 결제창의 "승인"/"실패" 버튼. 상태 변경 후 서명된 웹훅을 보낸다 */
  async decide(pgReference: string, decision: "APPROVED" | "FAILED"): Promise<DevPgTransaction> {
    let t = await this.load(pgReference)
    if (t.status === "CANCELLED") throw new OwndError("HOLD_EXPIRED", "결제 대기 시간이 지나 이 테스트 결제는 취소됐어요.", { pgReference })
    if (t.status === "READY") {
      t = await this.save(pgReference, { status: decision, approvedAt: decision === "APPROVED" ? this.now() : null })
    } else if (t.status !== decision) {
      throw new OwndError("INVALID_STATE_TRANSITION", `이미 ${t.status === "APPROVED" ? "승인" : "실패"} 처리된 테스트 결제예요.`, { pgReference })
    }
    await this.sendWebhook(t)
    return t
  }

  /** 같은 웹훅 재전송 (중복 수신 멱등성 확인용) */
  async resendWebhook(pgReference: string): Promise<void> {
    const t = await this.load(pgReference)
    if (t.status === "READY") throw new OwndError("INVALID_STATE_TRANSITION", "아직 승인·실패되지 않은 결제예요.")
    await this.sendWebhook(t)
  }

  /** 서명된 웹훅 본문과 헤더 생성 */
  buildWebhook(t: Pick<DevPgTransaction, "pgReference" | "status">, overrideStatus?: DevPgWebhookBody["status"]) {
    const body: DevPgWebhookBody = {
      eventId: newUuid(),
      pgReference: t.pgReference,
      status: overrideStatus ?? (t.status === "READY" ? "FAILED" : t.status),
      sentAt: this.now(),
    }
    const rawBody = JSON.stringify(body)
    const ts = String(Date.now())
    return { rawBody, headers: { "content-type": "application/json", [DEV_PG_TIMESTAMP_HEADER]: ts, [DEV_PG_SIGNATURE_HEADER]: this.sign(ts, rawBody) } }
  }

  private async sendWebhook(t: DevPgTransaction): Promise<void> {
    if (!this.webhookSender) throw new OwndError("INTERNAL", "테스트 PG 웹훅 전송 경로가 설정되지 않았어요.")
    const { rawBody, headers } = this.buildWebhook(t)
    await this.webhookSender(headers, rawBody)
  }
}
