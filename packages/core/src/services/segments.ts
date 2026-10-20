// 지역×종목×요청 시간대 × 현지 날짜 검색·공급 집계(segment_metrics_daily, 아키텍처 2·9절).
// - 공급 부족: 유효 검색 수, 0건 비율, 필터 통과 시설·가용 슬롯(당시 supply_snapshots)
// - 검색 수정·이탈: 대화의 첫 실행 이후 조건 UPDATE/REMOVE 비율, 첫 실행 0건, 어떤 실행에서도 확정 예약이 없는 비율
// - 실노출·예약 전환: 실제 화면 노출(facility_impression)된 실행 중 그 실행 출처의 확정 예약
// 업체 수요가 아니라 지역 전체 지표다. 원천에서 언제든 재계산한다(derived 트랜잭션).
// 귀속: 실행 지표 = 실행일, 대화 지표 = 첫 실행의 날짜·구간. 늦은 예약·수정은 같은 기간 재계산으로 반영된다.
import type { LocalDate, MetricValue, SearchExecution, SegmentMetricsDaily, SegmentTimeBand } from "../contract/entities.ts"
import { SEGMENT_METRIC_KEYS, type RegionSegmentsRes, type SegmentMetricKey } from "../contract/api.ts"
import { OwndError } from "../contract/errors.ts"
import { DEFAULT_TIMEZONE, REGIONS } from "../contract/taxonomy.ts"
import type { Store } from "../ports/repository.ts"
import { averageMetric, countMetric, ratioMetric, sumMetrics } from "../domain/metrics.ts"
import { addDays, diffDays, isLocalDate, localDayBoundsUtc, timeToMinutes, toLocalDate } from "../domain/time.ts"
import { type Ctx, assertMembership, mustGet, nowIso } from "./context.ts"

export const SEGMENT_AGGREGATION_VERSION = "segment-metrics-daily@1"


const KIND: Record<SegmentMetricKey, "count" | "ratio" | "average"> = {
  executions: "count",
  zeroResultExecutions: "count",
  zeroResultRate: "ratio",
  avgFacilitiesAfterFilter: "average",
  avgAvailableSlotsAfterFilter: "average",
  exposedExecutions: "count",
  bookedExecutions: "count",
  bookingConversion: "ratio",
  conversations: "count",
  revisedConversations: "count",
  revisionRate: "ratio",
  zeroResultFirstExecutions: "count",
  abandonedConversations: "count",
  abandonRate: "ratio",
}
const LABEL: Partial<Record<SegmentMetricKey, string>> = {
  zeroResultRate: "검색 실행(실행일)",
  avgFacilitiesAfterFilter: "검색 실행(실행일)",
  avgAvailableSlotsAfterFilter: "검색 실행(실행일)",
  bookingConversion: "실제 노출된 실행",
  revisionRate: "검색 대화(첫 실행일)",
  abandonRate: "검색 대화(첫 실행일)",
}

export interface SegmentKey {
  regionCode: string
  sport: string
  timeBand: SegmentTimeBand
}

export function timeBandOf(from: string | null): SegmentTimeBand {
  if (!from || !/^\d{2}:\d{2}$/.test(from)) return "ANY"
  const h = timeToMinutes(from) / 60
  return h < 6 ? "DAWN" : h < 12 ? "MORNING" : h < 18 ? "AFTERNOON" : "EVENING"
}

function checkRange(from: string, to: string, maxDays: number) {
  if (!isLocalDate(from) || !isLocalDate(to) || from > to) throw new OwndError("VALIDATION_FAILED", "기간(from, to: YYYY-MM-DD)을 확인해주세요.")
  if (diffDays(from, to) > maxDays) throw new OwndError("VALIDATION_FAILED", `기간은 최대 ${maxDays + 1}일이에요.`)
}

/** 실행이 고정한 조건 버전에서 구간 키를 만든다(현재 조건이 아니라 실행 당시 버전) */
async function segmentKeys(s: Store, executions: SearchExecution[]): Promise<Map<string, SegmentKey>> {
  const ecs = await s.find("executionConditions", { executionId: { in: executions.map((e) => e.executionId) }, facet: { in: ["sport", "time_range"] } })
  const versions = new Map((await s.find("conditionVersions", { conditionVersionId: { in: ecs.map((e) => e.conditionVersionId) } })).map((v) => [v.conditionVersionId, v]))
  const out = new Map<string, SegmentKey>()
  for (const e of executions) {
    let sport = "UNSPECIFIED"
    let timeFrom: string | null = null
    for (const ec of ecs.filter((x) => x.executionId === e.executionId)) {
      const v = versions.get(ec.conditionVersionId)
      if (!v) continue
      if (ec.facet === "sport") {
        const vals = Array.isArray(v.payload.value) ? (v.payload.value as string[]) : [String(v.payload.value)]
        sport = vals.length === 1 ? vals[0]! : "MULTI"
      } else if (ec.facet === "time_range") timeFrom = (v.payload.value as { from?: string } | null)?.from ?? null
    }
    out.set(e.executionId, { regionCode: e.searchRegionCode ?? "UNSPECIFIED", sport, timeBand: timeBandOf(timeFrom) })
  }
  return out
}

/** 최근 N일(오늘 포함) 범위: 서버 시계 기준 한국 현지 날짜. 고정 스케줄 payload({days})용. 1~35일 */
export function recentSegmentRange(now: Date, days: number): { from: LocalDate; to: LocalDate } {
  if (!Number.isInteger(days) || days < 1 || days > 35) throw new OwndError("VALIDATION_FAILED", "최근 집계 일수(days)는 1~35예요.")
  const to = toLocalDate(now, DEFAULT_TIMEZONE)
  return { from: addDays(to, -(days - 1)), to }
}

const keyStr = (date: string, k: SegmentKey) => `${date}|${k.regionCode}|${k.sport}|${k.timeBand}`

/** 원천에서 구간 집계를 다시 만든다. regionCode를 주면 그 지역 구간만 다시 쓴다 */
export async function recomputeSegments(ctx: Ctx, from: LocalDate, to: LocalDate, opts: { regionCode?: string } = {}): Promise<SegmentMetricsDaily[]> {
  checkRange(from, to, 92)
  const tz = DEFAULT_TIMEZONE
  const min = ctx.config.metricsMinSample
  const at = nowIso(ctx)
  const regionFilter = opts.regionCode === undefined ? {} : { searchRegionCode: opts.regionCode === "UNSPECIFIED" ? null : opts.regionCode }
  return ctx.repo.tx(async (s) => {
    const { from: fromUtc } = localDayBoundsUtc(from, tz)
    const { to: toUtc } = localDayBoundsUtc(to, tz)
    // 예약 슬롯 검색만 집계한다(공급 부족 = 필터 통과 슬롯·시설). 홈 장소 검색(PLACE)은 장소 후보 기준이라 섞지 않는다
    const inRange = (await s.find("executions", { executedAt: { gte: fromUtc, lt: toUtc }, status: "EXECUTED", searchKind: "SLOT", ...regionFilter }))
    // 대화 귀속을 위해 같은 대화의 모든 실행(기간 밖 포함)을 본다
    const convIds = [...new Set(inRange.map((e) => e.conversationId))]
    const convExecs = (await s.find("executions", { conversationId: { in: convIds }, status: "EXECUTED", searchKind: "SLOT" })).sort((a, b) => a.executedAt.localeCompare(b.executedAt) || a.executionId.localeCompare(b.executionId))
    const keys = await segmentKeys(s, convExecs)
    const supply = new Map((await s.find("supplySnapshots", { executionId: { in: inRange.map((e) => e.executionId) } })).map((x) => [x.executionId, x]))
    const exposed = new Set((await s.find("events", { type: "facility_impression", executionId: { in: inRange.map((e) => e.executionId) } })).map((e) => e.executionId!))
    const bookings = await s.find("bookings", { sourceExecutionId: { in: convExecs.map((e) => e.executionId) } })
    const approved = new Set((await s.find("payments", { bookingId: { in: bookings.map((b) => b.bookingId) } })).filter((p) => p.approvedAmount && p.failureReason === null).map((p) => p.bookingId))
    const bookedExec = new Set(bookings.filter((b) => approved.has(b.bookingId)).map((b) => b.sourceExecutionId!))
    const turns = await s.find("turns", { conversationId: { in: convIds } })
    const seqOf = new Map(turns.map((t) => [t.turnId, t]))
    const transitions = await s.find("transitions", { turnId: { in: turns.map((t) => t.turnId) }, action: { in: ["UPDATE", "REMOVE"] } })

    type Acc = { date: string; key: SegmentKey; execs: number; zero: number; facilities: number; slots: number; exposed: number; booked: number; convs: number; revised: number; zeroFirst: number; abandoned: number }
    const acc = new Map<string, Acc>()
    const bucket = (date: string, key: SegmentKey) => {
      const k = keyStr(date, key)
      let a = acc.get(k)
      if (!a) acc.set(k, (a = { date, key, execs: 0, zero: 0, facilities: 0, slots: 0, exposed: 0, booked: 0, convs: 0, revised: 0, zeroFirst: 0, abandoned: 0 }))
      return a
    }
    for (const e of inRange) {
      const a = bucket(toLocalDate(e.executedAt, tz), keys.get(e.executionId)!)
      a.execs++
      if (e.resultCount === 0) a.zero++
      const sn = supply.get(e.executionId)
      a.facilities += sn?.facilitiesAfterFilter ?? e.resultCount
      a.slots += sn?.availableSlotsAfterFilter ?? 0
      if (exposed.has(e.executionId)) {
        a.exposed++
        if (bookedExec.has(e.executionId)) a.booked++
      }
    }
    const inRangeIds = new Set(inRange.map((e) => e.executionId))
    for (const convId of convIds) {
      const execs = convExecs.filter((e) => e.conversationId === convId)
      const first = execs[0]
      if (!first || !inRangeIds.has(first.executionId)) continue // 첫 실행이 기간 밖이면 그 기간에 귀속
      const a = bucket(toLocalDate(first.executedAt, tz), keys.get(first.executionId)!)
      a.convs++
      if (first.resultCount === 0) a.zeroFirst++
      const firstSeq = seqOf.get(first.triggerTurnId)?.seq ?? 0
      if (transitions.some((t) => (seqOf.get(t.turnId)?.seq ?? 0) > firstSeq && seqOf.get(t.turnId)?.conversationId === convId)) a.revised++
      if (!execs.some((e) => bookedExec.has(e.executionId))) a.abandoned++
    }
    const rows: SegmentMetricsDaily[] = []
    for (const a of acc.values()) {
      const metrics: Record<SegmentMetricKey, MetricValue> = {
        executions: countMetric(a.execs),
        zeroResultExecutions: countMetric(a.zero),
        zeroResultRate: ratioMetric(a.zero, a.execs, LABEL.zeroResultRate!, min),
        avgFacilitiesAfterFilter: averageMetric(a.facilities, a.execs, LABEL.avgFacilitiesAfterFilter!, min),
        avgAvailableSlotsAfterFilter: averageMetric(a.slots, a.execs, LABEL.avgAvailableSlotsAfterFilter!, min),
        exposedExecutions: countMetric(a.exposed),
        bookedExecutions: countMetric(a.booked),
        bookingConversion: ratioMetric(a.booked, a.exposed, LABEL.bookingConversion!, min),
        conversations: countMetric(a.convs),
        revisedConversations: countMetric(a.revised),
        revisionRate: ratioMetric(a.revised, a.convs, LABEL.revisionRate!, min),
        zeroResultFirstExecutions: countMetric(a.zeroFirst),
        abandonedConversations: countMetric(a.abandoned),
        abandonRate: ratioMetric(a.abandoned, a.convs, LABEL.abandonRate!, min),
      }
      const row: SegmentMetricsDaily = { localDate: a.date, ...a.key, metrics, aggregationVersion: SEGMENT_AGGREGATION_VERSION, aggregatedAt: at }
      await s.upsert("segmentMetricsDaily", row)
      rows.push(row)
    }
    return rows.sort((x, y) => keyStr(x.localDate, x).localeCompare(keyStr(y.localDate, y)))
  }, { derived: true })
}


/** 사장님: 내 시설 지역의 종목×시간대 검색·공급 집계(지역 전체 지표, 개인 검색 원문·사용자 정보 없음) */
export async function regionSegments(ctx: Ctx, operatorId: string, facilityId: string, q: { from: string; to: string }): Promise<RegionSegmentsRes> {
  checkRange(q.from, q.to, 92)
  const facility = await ctx.repo.read(async (s) => {
    await assertMembership(s, operatorId, facilityId)
    return mustGet(s.get("facilities", { facilityId }), "시설")
  })
  await recomputeSegments(ctx, q.from, q.to, { regionCode: facility.regionCode })
  const min = ctx.config.metricsMinSample
  const daily = await ctx.repo.read((s) => s.find("segmentMetricsDaily", { regionCode: facility.regionCode, localDate: { gte: q.from, lte: q.to } }))
  const relevant = daily.filter((d) => facility.sports.includes(d.sport) || d.sport === "MULTI" || d.sport === "UNSPECIFIED")
  const groups = new Map<string, typeof relevant>()
  for (const d of relevant) {
    const k = `${d.sport}|${d.timeBand}`
    groups.set(k, [...(groups.get(k) ?? []), d])
  }
  const segments = [...groups.entries()].map(([k, rows]) => {
    const [sport, timeBand] = k.split("|") as [string, SegmentTimeBand]
    const metrics = {} as Record<SegmentMetricKey, MetricValue>
    for (const key of SEGMENT_METRIC_KEYS) metrics[key] = sumMetrics(rows.map((r) => r.metrics[key]!).filter(Boolean), KIND[key], LABEL[key] ?? "", min)
    return { sport, timeBand, metrics }
  }).sort((a, b) => (b.metrics.executions.value ?? 0) - (a.metrics.executions.value ?? 0) || a.sport.localeCompare(b.sport) || a.timeBand.localeCompare(b.timeBand))
  return {
    regionCode: facility.regionCode,
    regionLabel: REGIONS[facility.regionCode]?.label ?? facility.regionLabel,
    period: { from: q.from, to: q.to, timezone: DEFAULT_TIMEZONE },
    aggregatedAt: relevant.reduce<string | null>((m, d) => (!m || d.aggregatedAt > m ? d.aggregatedAt : m), null),
    aggregationVersion: SEGMENT_AGGREGATION_VERSION,
    segments,
    note: "지역 조건이 이 시설 지역인 검색만 셉니다. 이 시설의 수요가 아니라 지역 전체 검색·공급 지표예요. 종목은 시설 종목·여러 종목·종목 미지정만 보여줘요.",
  }
}
