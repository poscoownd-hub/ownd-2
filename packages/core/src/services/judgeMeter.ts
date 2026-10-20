// 판단기 호출 계측(아키텍처 6절 "호출량과 비용 제한", 8절 "호출당 처리 항목 수, 일별 리뷰 수, 재처리 범위").
// 서비스는 판단 호출을 meter.time()으로 감싸고, 이어지는 저장 트랜잭션에서 meter.row()를 judge_calls에 넣는다.
// 원문·판단 내용은 남기지 않는다(개수·지연·실패·재처리 여부만).
import type { IsoUtc, JudgeCallLog, LocalDate } from "../contract/entities.ts"
import { OwndError } from "../contract/errors.ts"
import { newId } from "../contract/ids.ts"
import { DEFAULT_TIMEZONE } from "../contract/taxonomy.ts"
import { dateRange, diffDays, isLocalDate, localDayBoundsUtc, toLocalDate } from "../domain/time.ts"
import type { Ctx } from "./context.ts"

export class JudgeMeter {
  private calls = 0
  private items = 0
  private failed = 0
  private insufficient = 0
  private latency = 0
  private version = "none"
  readonly purpose: JudgeCallLog["purpose"]
  readonly refId: string
  readonly isReprocess: boolean

  constructor(purpose: JudgeCallLog["purpose"], refId: string, opts: { isReprocess?: boolean } = {}) {
    this.purpose = purpose
    this.refId = refId
    this.isReprocess = opts.isReprocess ?? false
  }

  /** 판단 호출 1회. 실패는 기록 후 그대로 던진다(상위 로직의 보류 규칙을 바꾸지 않음) */
  async time<T extends { meta: { judgeVersion: string } }>(itemCount: number, fn: () => Promise<T>, insufficientOf?: (out: T) => number): Promise<T> {
    const started = performance.now()
    this.calls++
    this.items += itemCount
    try {
      const out = await fn()
      this.version = out.meta.judgeVersion
      if (insufficientOf) this.insufficient += insufficientOf(out)
      return out
    } catch (e) {
      this.failed++
      if (this.version === "none") this.version = "unavailable"
      throw e
    } finally {
      this.latency += Math.max(0, Math.round(performance.now() - started))
    }
  }

  /** 호출이 없었으면 null(저장하지 않음) */
  row(at: IsoUtc): JudgeCallLog | null {
    if (!this.calls) return null
    return {
      callId: newId("judgeCall"),
      purpose: this.purpose,
      refId: this.refId,
      judgeVersion: this.version,
      callCount: this.calls,
      itemCount: this.items,
      failedCount: this.failed,
      insufficientCount: this.insufficient,
      latencyMs: this.latency,
      isReprocess: this.isReprocess,
      calledAt: at,
    }
  }
}

export interface JudgeUsageRow {
  localDate: LocalDate
  purpose: JudgeCallLog["purpose"]
  /** 판단 대상 수(턴·실행·리뷰). 리뷰는 '일별 리뷰 판단 수' */
  targets: number
  calls: number
  items: number
  itemsPerCall: number | null
  failedCalls: number
  insufficientItems: number
  avgLatencyMsPerCall: number | null
  reprocessCalls: number
  reprocessItems: number
  judgeVersions: string[]
}

/** 운영자(플랫폼) 전용 사용량 보고: 현지 날짜 × 용도. 사업자 API로 노출하지 않는다 */
export async function judgeUsage(ctx: Ctx, from: LocalDate, to: LocalDate): Promise<{ timezone: string; rows: JudgeUsageRow[] }> {
  if (!isLocalDate(from) || !isLocalDate(to) || from > to || diffDays(from, to) > 92) throw new OwndError("VALIDATION_FAILED", "기간(from, to: YYYY-MM-DD, 최대 92일)을 확인해주세요.")
  const tz = DEFAULT_TIMEZONE
  const logs = await ctx.repo.read((s) => s.find("judgeCalls", { calledAt: { gte: localDayBoundsUtc(from, tz).from, lt: localDayBoundsUtc(to, tz).to } }))
  const rows: JudgeUsageRow[] = []
  for (const date of dateRange(from, to)) {
    for (const purpose of ["CLASSIFY_UTTERANCE", "SEMANTIC_FIT", "REVIEW_JUDGMENT"] as const) {
      const day = logs.filter((l) => l.purpose === purpose && toLocalDate(l.calledAt, tz) === date)
      if (!day.length) continue
      const sum = (f: (l: JudgeCallLog) => number) => day.reduce((a, l) => a + f(l), 0)
      const calls = sum((l) => l.callCount)
      const items = sum((l) => l.itemCount)
      rows.push({
        localDate: date,
        purpose,
        targets: new Set(day.map((l) => l.refId)).size,
        calls,
        items,
        itemsPerCall: calls ? Math.round((items / calls) * 100) / 100 : null,
        failedCalls: sum((l) => l.failedCount),
        insufficientItems: sum((l) => l.insufficientCount),
        avgLatencyMsPerCall: calls ? Math.round(sum((l) => l.latencyMs) / calls) : null,
        reprocessCalls: sum((l) => (l.isReprocess ? l.callCount : 0)),
        reprocessItems: sum((l) => (l.isReprocess ? l.itemCount : 0)),
        judgeVersions: [...new Set(day.map((l) => l.judgeVersion))].sort(),
      })
    }
  }
  return { timezone: tz, rows }
}
