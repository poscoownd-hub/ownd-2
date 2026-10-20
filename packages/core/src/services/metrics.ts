// 업체별 지표: facility_id × 현지 날짜 일별 재계산(facility_metrics_daily). 원천에서 언제든 다시 만들 수 있다.
// 날짜 귀속: 노출(첫 발생일) — 클릭·슬롯조회·예약시작은 해당 노출의 속성이므로 노출일에 귀속,
// 예약 생성·확정·결제전환·취소율 = 예약 생성일, 매출 = 결제 승인일, 환불 = 환불 성공일, 가동률·이용 = 슬롯 이용일.
// 대시보드 합산은 일별 비율의 평균이 아니라 일별 원천 분자/분모의 합으로 다시 계산한다.

import type { ChangeImpactMetricKey, ChangeImpactRes, DashboardMetricKey, DashboardRes, RegionDemand, TodayRes } from "../contract/api.ts"
import { CHANGE_IMPACT_METRIC_KEYS, DASHBOARD_METRIC_KEYS } from "../contract/api.ts"
import type { AnalyticsEvent, Booking, Facility, FacilityMetricsDaily, LocalDate, MetricValue, Payment, Refund, Slot } from "../contract/entities.ts"
import { OwndError } from "../contract/errors.ts"
import { REGIONS } from "../contract/taxonomy.ts"
import type { Store } from "../ports/repository.ts"
import { AGGREGATION_VERSION, averageMetric, countMetric, notAggregated, ratioMetric, sumMetrics } from "../domain/metrics.ts"
import { addDays, dateRange, diffDays, isLocalDate, localDayBoundsUtc, minutesBetween, toLocalDate, toLocalParts } from "../domain/time.ts"
import { isHoldActive } from "../domain/availability.ts"
import { type Ctx, assertMembership, buildSlotViews, mustGet, nowIso } from "./context.ts"
import { bookingDetails, needsUsageBookings } from "./bookings.ts"

const KIND: Record<DashboardMetricKey, "count" | "ratio" | "average"> = {
  impressions: "count",
  clicks: "count",
  slotViews: "count",
  bookingStarts: "count",
  ctr: "ratio",
  slotViewRate: "ratio",
  bookingConversion: "ratio",
  confirmedBookings: "count",
  paymentConversion: "ratio",
  grossRevenue: "count",
  refunds: "count",
  netRevenue: "count",
  cancellations: "count",
  cancellationRate: "ratio",
  occupancy: "ratio",
  sellableSlots: "count",
  completedUsages: "count",
  noShows: "count",
  reviews: "count",
  ratingAvg: "average",
  repeatBookingRate: "ratio",
}
const LABEL: Partial<Record<DashboardMetricKey, string>> = {
  ctr: "고유 노출(실행×시설)",
  slotViewRate: "고유 노출(실행×시설)",
  bookingConversion: "고유 노출(실행×시설)",
  paymentConversion: "생성된 예약(예약 생성일)",
  cancellationRate: "확정 예약(예약 생성일)",
  occupancy: "판매 가능 슬롯 시간(분, 이용일)",
  ratingAvg: "게시된 후기 수",
  repeatBookingRate: "확정 예약(예약 생성일)",
}

interface Source {
  facility: Facility
  events: AnalyticsEvent[]
  bookings: Booking[]
  payments: Payment[]
  refunds: Refund[]
  slots: Slot[]
  usages: Array<{ bookingId: string; status: string }>
  reviews: Array<{ reviewId: string; rating: number; createdAt: string; status: string; spaceId: string }>
}

async function loadSource(s: Store, facilityId: string, from: LocalDate, to: LocalDate): Promise<Source> {
  const facility = await mustGet(s.get("facilities", { facilityId }), "시설")
  const tz = facility.timezone
  const rangeFrom = localDayBoundsUtc(from, tz).from
  const rangeTo = localDayBoundsUtc(to, tz).to
  const events = await s.find("events", { facilityId })
  const bookings = await s.find("bookings", { facilityId })
  const bookingIds = bookings.map((b) => b.bookingId)
  const payments = await s.find("payments", { bookingId: { in: bookingIds } })
  const refunds = await s.find("refunds", { bookingId: { in: bookingIds } })
  const slots = await s.find("slots", { facilityId, startsAt: { gte: rangeFrom, lt: rangeTo } })
  const usages = await s.find("usages", { facilityId })
  const reviews = await s.find("reviews", { facilityId })
  return { facility, events, bookings, payments, refunds, slots, usages, reviews }
}

/** 원천 → 하루치 지표 (dimension: ALL 또는 space:<id>) */
function computeDay(src: Source, date: LocalDate, minSample: number, spaceId: string | null): Record<DashboardMetricKey, MetricValue> {
  const tz = src.facility.timezone
  const day = (iso: string) => toLocalDate(iso, tz)
  const bookings = spaceId ? src.bookings.filter((b) => b.spaceId === spaceId) : src.bookings
  const bookingById = new Map(bookings.map((b) => [b.bookingId, b]))
  const payments = src.payments.filter((p) => bookingById.has(p.bookingId))
  const approvedByBooking = new Map<string, Payment>()
  for (const p of payments) if (p.approvedAmount) approvedByBooking.set(p.bookingId, p)
  const confirmedEver = (b: Booking) => approvedByBooking.has(b.bookingId) && approvedByBooking.get(b.bookingId)!.failureReason === null

  // ── 노출 퍼널 (시설 단위) ──
  const funnel: Partial<Record<DashboardMetricKey, MetricValue>> = {}
  if (spaceId) {
    for (const k of ["impressions", "clicks", "slotViews", "bookingStarts", "ctr", "slotViewRate", "bookingConversion"] as const) funnel[k] = notAggregated("노출·클릭은 시설 단위로만 집계해요")
  } else {
    const firstImpression = new Map<string, string>() // executionId → 첫 노출 시각
    for (const e of src.events) {
      if (e.type !== "facility_impression" || !e.executionId) continue
      const cur = firstImpression.get(e.executionId)
      if (!cur || e.occurredAt < cur) firstImpression.set(e.executionId, e.occurredAt)
    }
    const todays = [...firstImpression.entries()].filter(([, t]) => day(t) === date).map(([x]) => x)
    const has = (exe: string, types: string[]) => src.events.some((e) => e.executionId === exe && types.includes(e.type))
    const clicks = todays.filter((x) => has(x, ["facility_clicked", "facility_viewed", "map_pin_clicked"])).length
    const slotViews = todays.filter((x) => has(x, ["slot_viewed", "slot_selected"])).length
    const starts = todays.filter((x) => has(x, ["booking_started"])).length
    const converted = todays.filter((x) => bookings.some((b) => b.sourceExecutionId === x && confirmedEver(b))).length
    funnel.impressions = countMetric(todays.length)
    funnel.clicks = countMetric(clicks)
    funnel.slotViews = countMetric(slotViews)
    funnel.bookingStarts = countMetric(starts)
    funnel.ctr = ratioMetric(clicks, todays.length, LABEL.ctr!, minSample)
    funnel.slotViewRate = ratioMetric(slotViews, todays.length, LABEL.slotViewRate!, minSample)
    funnel.bookingConversion = ratioMetric(converted, todays.length, LABEL.bookingConversion!, minSample)
  }

  // ── 예약·결제 (예약 생성일) ──
  const created = bookings.filter((b) => day(b.createdAt) === date)
  const confirmed = created.filter(confirmedEver)
  const cancelled = confirmed.filter((b) => b.status === "CANCELLED")
  const repeat = confirmed.filter((b) => src.bookings.some((o) => o.userId === b.userId && o.bookingId !== b.bookingId && o.createdAt < b.createdAt && confirmedEver(o)))

  // ── 매출 (승인일·환불 성공일, 시설 금액 기준: 수수료 제외) ──
  const share = (bookingId: string, amount: number) => {
    const b = bookingById.get(bookingId)
    if (!b || b.totalAmount.amount === 0) return 0
    return Math.floor((amount * b.facilityAmount.amount) / b.totalAmount.amount)
  }
  const gross = payments.filter((p) => p.approvedAt && p.failureReason === null && day(p.approvedAt) === date).reduce((s, p) => s + share(p.bookingId, p.approvedAmount!.amount), 0)
  const refunded = src.refunds.filter((r) => bookingById.has(r.bookingId) && r.status === "SUCCEEDED" && r.completedAt && day(r.completedAt) === date)
  // 자동 환불(만료 후 승인·금액 불일치)은 매출에도 넣지 않았으므로 환불에서도 제외
  const refundSum = refunded.filter((r) => payments.find((p) => p.paymentId === r.paymentId)?.failureReason === null).reduce((s, r) => s + share(r.bookingId, r.amount.amount), 0)

  // ── 가동률·이용 (슬롯 이용일) ──
  const slots = src.slots.filter((x) => day(x.startsAt) === date && (!spaceId || x.spaceId === spaceId))
  const sellable = slots.filter((x) => x.status === "OPEN")
  const bookedSlotIds = new Set(bookings.filter((b) => b.status === "CONFIRMED" || b.status === "COMPLETED").map((b) => b.slotId))
  const sellableMin = sellable.reduce((s, x) => s + minutesBetween(x.startsAt, x.endsAt), 0)
  const bookedMin = sellable.filter((x) => bookedSlotIds.has(x.slotId)).reduce((s, x) => s + minutesBetween(x.startsAt, x.endsAt), 0)
  const occupancy = ratioMetric(bookedMin, sellableMin, LABEL.occupancy!, 0)
  if (sellable.length < minSample) {
    occupancy.insufficient = true
    occupancy.value = null
    occupancy.note = `판매 가능 슬롯 ${sellable.length}개 (최소 ${minSample}개 필요)`
  }
  const dayBookings = bookings.filter((b) => day(b.slotStartsAt) === date)
  const usageOf = (b: Booking) => src.usages.find((u) => u.bookingId === b.bookingId)
  const reviews = src.reviews.filter((r) => r.status === "PUBLISHED" && day(r.createdAt) === date && (!spaceId || r.spaceId === spaceId))

  return {
    impressions: funnel.impressions!,
    clicks: funnel.clicks!,
    slotViews: funnel.slotViews!,
    bookingStarts: funnel.bookingStarts!,
    ctr: funnel.ctr!,
    slotViewRate: funnel.slotViewRate!,
    bookingConversion: funnel.bookingConversion!,
    confirmedBookings: countMetric(confirmed.length),
    paymentConversion: ratioMetric(confirmed.length, created.length, LABEL.paymentConversion!, minSample),
    grossRevenue: countMetric(gross, "원 · 결제 승인일 · 플랫폼 수수료 제외"),
    refunds: countMetric(refundSum, "원 · 환불 성공일"),
    netRevenue: countMetric(gross - refundSum, "원"),
    cancellations: countMetric(cancelled.length),
    cancellationRate: ratioMetric(cancelled.length, confirmed.length, LABEL.cancellationRate!, minSample),
    occupancy,
    sellableSlots: countMetric(sellable.length),
    completedUsages: countMetric(dayBookings.filter((b) => usageOf(b)?.status === "COMPLETED").length),
    noShows: countMetric(dayBookings.filter((b) => usageOf(b)?.status === "NO_SHOW").length),
    reviews: countMetric(reviews.length),
    ratingAvg: averageMetric(reviews.reduce((s, r) => s + r.rating, 0), reviews.length, LABEL.ratingAvg!, minSample),
    repeatBookingRate: ratioMetric(repeat.length, confirmed.length, LABEL.repeatBookingRate!, minSample),
  }
}

function checkRange(from: string, to: string) {
  if (!isLocalDate(from) || !isLocalDate(to) || from > to) throw new OwndError("VALIDATION_FAILED", "기간(from, to: YYYY-MM-DD)을 확인해주세요.")
  if (diffDays(from, to) > 366) throw new OwndError("VALIDATION_FAILED", "기간은 최대 1년이에요.")
}

/** 원천에서 일별 지표를 다시 계산해 facility_metrics_daily에 저장 (멱등: 같은 원천이면 같은 결과) */
export async function recomputeMetrics(ctx: Ctx, facilityId: string, from: LocalDate, to: LocalDate): Promise<{ days: number; rows: FacilityMetricsDaily[] }> {
  checkRange(from, to)
  const at = nowIso(ctx)
  const min = ctx.config.metricsMinSample
  return ctx.repo.tx(async (s) => {
    const src = await loadSource(s, facilityId, from, to)
    const spaces = await s.find("spaces", { facilityId })
    const rows: FacilityMetricsDaily[] = []
    for (const date of dateRange(from, to)) {
      for (const dim of [null, ...spaces.map((x) => x.spaceId)]) {
        const row: FacilityMetricsDaily = {
          facilityId,
          localDate: date,
          dimensionKey: dim ? `space:${dim}` : "ALL",
          metrics: computeDay(src, date, min, dim),
          aggregationVersion: AGGREGATION_VERSION,
          aggregatedAt: at,
        }
        await s.upsert("metricsDaily", row)
        rows.push(row)
      }
    }
    return { days: dateRange(from, to).length, rows }
  }, { derived: true }) // 파생 데이터: 동기화 버전을 올리지 않아 화면 재조회 루프를 막는다
}

export async function recomputeForOperator(ctx: Ctx, operatorId: string, facilityId: string, from: string, to: string): Promise<{ days: number }> {
  await ctx.repo.read((s) => assertMembership(s, operatorId, facilityId))
  const r = await recomputeMetrics(ctx, facilityId, from, to)
  return { days: r.days }
}

export async function dashboard(ctx: Ctx, operatorId: string, facilityId: string, q: { from: string; to: string; spaceId?: string }): Promise<DashboardRes & { regionDemand: RegionDemand }> {
  checkRange(q.from, q.to)
  await ctx.repo.read((s) => assertMembership(s, operatorId, facilityId))
  // 조회 시 원천에서 재집계(로컬 규모에서는 즉시 계산). 집계 시각은 aggregatedAt으로 표시
  await recomputeMetrics(ctx, facilityId, q.from, q.to)
  const min = ctx.config.metricsMinSample
  return ctx.repo.read(async (s) => {
    const f = await mustGet(s.get("facilities", { facilityId }), "시설")
    const dimKey = q.spaceId ? `space:${q.spaceId}` : "ALL"
    const daily = await s.find("metricsDaily", { facilityId, dimensionKey: dimKey, localDate: { gte: q.from, lte: q.to } }, { orderBy: [["localDate", "asc"]] })
    const totals = {} as Record<DashboardMetricKey, MetricValue>
    for (const k of DASHBOARD_METRIC_KEYS) {
      const vals = daily.map((d) => d.metrics[k]).filter(Boolean)
      if (vals.some((v) => v.numerator === undefined && v.note)) {
        totals[k] = notAggregated(vals[0].note!)
        continue
      }
      totals[k] = sumMetrics(vals, KIND[k], LABEL[k] ?? "", min)
      if (k === "occupancy") {
        const sellable = daily.reduce((a, d) => a + (d.metrics.sellableSlots?.numerator ?? 0), 0)
        totals[k] = ratioMetric(totals[k].numerator ?? 0, totals[k].denominator ?? 0, LABEL.occupancy!, 0)
        if (sellable < min) totals[k] = { ...totals[k], value: null, insufficient: true, note: `판매 가능 슬롯 ${sellable}개 (최소 ${min}개 필요)` }
      }
      if (k === "grossRevenue" || k === "refunds" || k === "netRevenue") totals[k].note = vals[0]?.note
    }
    const aggregatedAt = daily.reduce<string | null>((m, d) => (!m || d.aggregatedAt > m ? d.aggregatedAt : m), null)

    // ── 노출 수요: 이 시설이 실제 노출된 실행의 ACTIVE 조건 (지역 전체 수요 아님) ──
    const tz = f.timezone
    const events = await s.find("events", { facilityId })
    const firstImp = new Map<string, string>()
    for (const e of events) if (e.type === "facility_impression" && e.executionId && (!firstImp.has(e.executionId) || e.occurredAt < firstImp.get(e.executionId)!)) firstImp.set(e.executionId, e.occurredAt)
    const exposedExecs = [...firstImp.entries()].filter(([, t]) => {
      const d = toLocalDate(t, tz)
      return d >= q.from && d <= q.to
    }).map(([x]) => x)
    const ecs = await s.find("executionConditions", { executionId: { in: exposedExecs } })
    const versions = new Map((await s.find("conditionVersions", { conditionVersionId: { in: ecs.map((e) => e.conditionVersionId) } })).map((v) => [v.conditionVersionId, v]))
    const conds = new Map((await s.find("conditions", { conditionId: { in: [...new Set([...versions.values()].map((v) => v.conditionId))] } })).map((c) => [c.conditionId, c]))
    const fBookings = await s.find("bookings", { facilityId })
    const approved = new Set((await s.find("payments", { bookingId: { in: fBookings.map((b) => b.bookingId) } })).filter((p) => p.approvedAmount && p.failureReason === null).map((p) => p.bookingId))
    // 우선순위 영향: 같은 의미라도 FILTER/RANK·priority가 다르면 따로 집계해 노출 후 클릭·예약 비율을 비교한다
    const demand = new Map<string, DashboardRes["exposedDemand"][number] & { _execs: Set<string>; _weights: number[] }>()
    for (const ec of ecs) {
      const v = versions.get(ec.conditionVersionId)
      const c = v ? conds.get(v.conditionId) : null
      if (!c || !v) continue
      const key = `${c.dimension}|${ec.facet}|${ec.label}|${v.mode}|${v.priority ?? ""}`
      const row = demand.get(key) ?? { dimension: c.dimension, facet: ec.facet, label: ec.label, mode: v.mode, priority: v.priority, executions: 0, clicks: 0, bookings: 0, _execs: new Set<string>(), _weights: [] }
      if (!row._execs.has(ec.executionId)) {
        row._execs.add(ec.executionId)
        row.executions++
        if (ec.normalizedWeight !== null) row._weights.push(ec.normalizedWeight)
        if (events.some((e) => e.executionId === ec.executionId && ["facility_clicked", "facility_viewed", "map_pin_clicked"].includes(e.type))) row.clicks++
        if (fBookings.some((b) => b.sourceExecutionId === ec.executionId && approved.has(b.bookingId))) row.bookings++
      }
      demand.set(key, row)
    }
    const exposedDemand = [...demand.values()]
      .map(({ _execs, _weights, ...r }) => ({
        ...r,
        avgNormalizedWeight: _weights.length ? Math.round((_weights.reduce((a, w) => a + w, 0) / _weights.length) * 1e4) / 1e4 : null,
        clickRate: ratioMetric(r.clicks, r.executions, "이 조건이 있는 노출 실행", min),
        bookingRate: ratioMetric(r.bookings, r.executions, "이 조건이 있는 노출 실행", min),
      }))
      .sort((a, b) => b.executions - a.executions || a.label.localeCompare(b.label))

    // ── 지역 전체 수요(별도): 같은 지역 조건으로 실행된 검색 수와 0건 비율 ──
    const regionDemand = await computeRegionDemand(s, f, q.from, q.to, min)

    // ── 요일×시간 가동률 ──
    const rangeFrom = localDayBoundsUtc(q.from, tz).from
    const rangeTo = localDayBoundsUtc(q.to, tz).to
    const slots = await s.find("slots", { facilityId, startsAt: { gte: rangeFrom, lt: rangeTo }, status: "OPEN", ...(q.spaceId ? { spaceId: q.spaceId } : {}) })
    const booked = new Set(fBookings.filter((b) => b.status === "CONFIRMED" || b.status === "COMPLETED").map((b) => b.slotId))
    const grid = new Map<string, { weekday: number; hour: number; bookedMinutes: number; sellableMinutes: number }>()
    for (const x of slots) {
      const lp = toLocalParts(x.startsAt, tz)
      const key = `${lp.weekday}|${lp.hour}`
      const g = grid.get(key) ?? { weekday: lp.weekday, hour: lp.hour, bookedMinutes: 0, sellableMinutes: 0 }
      const m = minutesBetween(x.startsAt, x.endsAt)
      g.sellableMinutes += m
      if (booked.has(x.slotId)) g.bookedMinutes += m
      grid.set(key, g)
    }
    const recentChanges = await s.find("changeLog", { facilityId }, { orderBy: [["changedAt", "desc"]], limit: 20 })
    return {
      facilityId,
      period: { from: q.from, to: q.to, timezone: tz },
      aggregatedAt,
      aggregationVersion: AGGREGATION_VERSION,
      totals,
      daily,
      exposedDemand,
      occupancyGrid: [...grid.values()].sort((a, b) => a.weekday - b.weekday || a.hour - b.hour),
      recentChanges,
      regionDemand,
    }
  })
}

async function computeRegionDemand(s: Store, f: Facility, from: LocalDate, to: LocalDate, minSample: number): Promise<RegionDemand> {
  const rangeFrom = localDayBoundsUtc(from, f.timezone).from
  const rangeTo = localDayBoundsUtc(to, f.timezone).to
  // 예약 슬롯 검색만(공급·0건 비율이 슬롯 기준). 홈 장소 검색(PLACE)은 장소 후보 수라 섞지 않는다
  const execs = (await s.find("executions", { executedAt: { gte: rangeFrom, lt: rangeTo }, searchRegionCode: f.regionCode, searchKind: "SLOT" })).filter((e) => e.status === "EXECUTED")
  const impressions = await s.find("events", { facilityId: f.facilityId, type: "facility_impression", executionId: { in: execs.map((e) => e.executionId) } })
  const snaps = await s.find("supplySnapshots", { executionId: { in: execs.map((e) => e.executionId) } })
  const zero = execs.filter((e) => e.resultCount === 0).length
  return {
    regionCode: f.regionCode,
    regionLabel: REGIONS[f.regionCode]?.label ?? f.regionLabel,
    executions: execs.length,
    zeroResultExecutions: zero,
    exposedExecutions: new Set(impressions.map((e) => e.executionId)).size,
    note: "지역 조건이 있는 검색만 셉니다. 이 시설의 수요가 아니라 지역 전체 검색 수요예요.",
    supply: {
      avgFacilitiesAfterFilter: averageMetric(snaps.reduce((a, x) => a + x.facilitiesAfterFilter, 0), snaps.length, "같은 지역 검색 실행", minSample),
      avgAvailableSlotsAfterFilter: averageMetric(snaps.reduce((a, x) => a + x.availableSlotsAfterFilter, 0), snaps.length, "같은 지역 검색 실행", minSample),
      zeroResultRate: ratioMetric(zero, execs.length, "같은 지역 검색 실행", minSample),
    },
  }
}

// ── 사장님 홈 "오늘의 운영" (이용일 기준) ─────────────────
export async function today(ctx: Ctx, operatorId: string, facilityId: string): Promise<TodayRes> {
  const now = ctx.clock.now()
  const min = ctx.config.metricsMinSample
  return ctx.repo.read(async (s) => {
    await assertMembership(s, operatorId, facilityId)
    const f = await mustGet(s.get("facilities", { facilityId }), "시설")
    const localDate = toLocalDate(now, f.timezone)
    const { from, to } = localDayBoundsUtc(localDate, f.timezone)
    const slots = await s.find("slots", { facilityId, startsAt: { gte: from, lt: to } }, { orderBy: [["startsAt", "asc"]] })
    const views = await buildSlotViews(s, slots, now, { facilities: new Map([[facilityId, f]]) })
    const dayBookings = await s.find("bookings", { facilityId, slotStartsAt: { gte: from, lt: to } })
    const confirmed = dayBookings.filter((b) => b.status === "CONFIRMED" || b.status === "COMPLETED")
    const pays = await s.find("payments", { bookingId: { in: dayBookings.map((b) => b.bookingId) } })
    const rfs = await s.find("refunds", { bookingId: { in: dayBookings.map((b) => b.bookingId) }, status: "SUCCEEDED" })
    const byId = new Map(dayBookings.map((b) => [b.bookingId, b]))
    const share = (bookingId: string, amount: number) => {
      const b = byId.get(bookingId)!
      return b.totalAmount.amount ? Math.floor((amount * b.facilityAmount.amount) / b.totalAmount.amount) : 0
    }
    const gross = pays.filter((p) => p.approvedAmount && p.failureReason === null).reduce((a, p) => a + share(p.bookingId, p.approvedAmount!.amount), 0)
    const refunded = rfs.filter((r) => pays.find((p) => p.paymentId === r.paymentId)?.failureReason === null).reduce((a, r) => a + share(r.bookingId, r.amount.amount), 0)
    const sellable = views.filter((v) => v.status === "OPEN")
    const sellableMin = sellable.reduce((a, v) => a + minutesBetween(v.startsAt, v.endsAt), 0)
    const bookedMin = sellable.filter((v) => v.availability === "BOOKED" || confirmed.some((b) => b.slotId === v.slotId)).reduce((a, v) => a + minutesBetween(v.startsAt, v.endsAt), 0)
    const occupancyToday = ratioMetric(bookedMin, sellableMin, "오늘 판매 가능 슬롯 시간(분)", 0)
    if (!sellable.length) Object.assign(occupancyToday, { value: null, insufficient: true, note: "오늘 판매 가능한 슬롯이 없어요" })
    else if (sellable.length < min) Object.assign(occupancyToday, { note: `표본 ${sellable.length}개 슬롯` })
    const pending = (await s.find("bookings", { facilityId, status: "PENDING_PAYMENT" })).filter((b) => isHoldActive(b, now))
    const requested = (await s.find("bookings", { facilityId, status: "REQUESTED" })).filter((b) => !!b.holdExpiresAt && Date.parse(b.holdExpiresAt) > now.getTime())
    const unanswered = (await s.find("reviews", { facilityId, status: "PUBLISHED" })).filter((r) => !r.reply).length
    const usageToConfirm = (await needsUsageBookings(s, facilityId, now)).length
    const futureOpen = await s.find("slots", { facilityId, status: "OPEN", startsAt: { gt: now.toISOString() } })
    const priced = new Set((await s.find("slotPrices", { slotId: { in: futureOpen.map((x) => x.slotId) }, effectiveTo: null })).map((p) => p.slotId))
    const upcomingRows = (await s.find("bookings", { facilityId, status: { in: ["CONFIRMED", "PENDING_PAYMENT", "REQUESTED"] }, slotEndsAt: { gt: now.toISOString() } }, { orderBy: [["slotStartsAt", "asc"]] }))
      .filter((b) => b.status === "CONFIRMED" || isHoldActive(b, now) || (b.status === "REQUESTED" && !!b.holdExpiresAt && Date.parse(b.holdExpiresAt) > now.getTime()))
      .slice(0, 8)
    return {
      localDate,
      bookingsToday: countMetric(confirmed.length, "이용일 기준 확정 예약"),
      netRevenueToday: countMetric(gross - refunded, "결제액 − 환불액 · 이용일 기준"),
      occupancyToday,
      openSlotsLeft: countMetric(views.filter((v) => v.availability === "AVAILABLE").length, "지금 예약 가능한 남은 슬롯"),
      pendingPayments: pending.length,
      pendingRequests: requested.length,
      unansweredReviews: unanswered,
      unpricedOpenSlots: futureOpen.filter((x) => !priced.has(x.slotId)).length,
      usageToConfirm,
      upcoming: await bookingDetails(s, upcomingRows, now, { kind: "OPERATOR", operatorId }),
    }
  })
}

export { addDays }

// ── 변경 전후 평가(아키텍처 8절) ──────────────────────────
// 변경일 전후 같은 길이(7일 단위 → 요일 구성이 같음)의 기간을 같은 공간·같은 시간대 기준으로 비교한다.
// 공급(판매 가능 슬롯) 차이와 계절성은 함께 보여주되 보정하지 않으며, 차이를 변경의 인과효과로 단정하지 않는다.
const IMPACT_KEYS = CHANGE_IMPACT_METRIC_KEYS


export async function changeImpact(ctx: Ctx, operatorId: string, facilityId: string, changeId: string, opts: { windowDays?: number } = {}): Promise<ChangeImpactRes> {
  const windowDays = opts.windowDays ?? 14
  if (!Number.isInteger(windowDays) || windowDays < 7 || windowDays > 56 || windowDays % 7) throw new OwndError("VALIDATION_FAILED", "비교 기간은 7·14·21…56일(7일 단위)이에요.")
  const { change, facility, slot } = await ctx.repo.read(async (s) => {
    await assertMembership(s, operatorId, facilityId)
    const change = await mustGet(s.get("changeLog", { changeId }), "변경 이력", { changeId })
    if (change.facilityId !== facilityId) throw new OwndError("FORBIDDEN", "이 시설의 변경 이력이 아니에요.")
    const facility = await mustGet(s.get("facilities", { facilityId }), "시설")
    const slot = change.targetType === "SLOT_PRICE" || (change.targetType === "SLOT" && change.changeType !== "CREATE") ? await s.get("slots", { slotId: change.targetId }) : null
    return { change, facility, slot }
  })
  const tz = facility.timezone
  const changeDate = toLocalDate(change.changedAt, tz)
  // 공간 범위: 공간 변경 → 그 공간, 슬롯·가격 변경 → 그 슬롯의 공간과 시간대, 슬롯 생성 → 대상 공간
  const spaceId = change.targetType === "SPACE" ? change.targetId : slot ? slot.spaceId : change.targetType === "SLOT" ? change.targetId : null
  const localHour = slot ? toLocalParts(slot.startsAt, tz).hour : null
  const before = { from: addDays(changeDate, -windowDays), to: addDays(changeDate, -1) }
  const after = { from: addDays(changeDate, 1), to: addDays(changeDate, windowDays) }
  const today = toLocalDate(ctx.clock.now(), tz)
  const afterComplete = after.to < today
  await recomputeMetrics(ctx, facilityId, before.from, after.to)
  const min = ctx.config.metricsMinSample
  const dimensionKey = spaceId ? `space:${spaceId}` : "ALL"
  return ctx.repo.read(async (s) => {
    const daily = await s.find("metricsDaily", { facilityId, dimensionKey, localDate: { gte: before.from, lte: after.to } })
    const window = (w: { from: string; to: string }) => {
      const rows = daily.filter((d) => d.localDate >= w.from && d.localDate <= w.to)
      const totals = {} as Record<ChangeImpactMetricKey, MetricValue>
      for (const k of IMPACT_KEYS) {
        const vals = rows.map((d) => d.metrics[k]).filter(Boolean)
        totals[k] = vals.some((v) => v.numerator === undefined && v.note) ? notAggregated(vals[0]!.note!) : sumMetrics(vals, KIND[k], LABEL[k] ?? "", k === "occupancy" ? 0 : min)
      }
      return totals
    }
    const sameHour = async (w: { from: string; to: string }): Promise<MetricValue | null> => {
      if (localHour === null || !spaceId) return null
      const slots = (await s.find("slots", { facilityId, spaceId, status: "OPEN", startsAt: { gte: localDayBoundsUtc(w.from, tz).from, lt: localDayBoundsUtc(w.to, tz).to } })).filter((x) => toLocalParts(x.startsAt, tz).hour === localHour)
      const booked = new Set((await s.find("bookings", { slotId: { in: slots.map((x) => x.slotId) }, status: { in: ["CONFIRMED", "COMPLETED"] } })).map((b) => b.slotId))
      const sellable = slots.reduce((a, x) => a + minutesBetween(x.startsAt, x.endsAt), 0)
      const bookedMin = slots.filter((x) => booked.has(x.slotId)).reduce((a, x) => a + minutesBetween(x.startsAt, x.endsAt), 0)
      return ratioMetric(bookedMin, sellable, `같은 공간·${localHour}시 판매 가능 슬롯 시간(분)`, 0)
    }
    const b = window(before)
    const a = window(after)
    const caveats = ["전후 차이는 변경의 인과효과가 아니에요. 같은 요일 구성의 같은 길이 기간을 비교했고 계절성·외부 요인은 보정하지 않았어요."]
    if (!afterComplete) caveats.push(`변경 후 기간이 아직 끝나지 않았어요(${after.to}까지).`)
    const sb = b.sellableSlots.numerator ?? 0
    const sa = a.sellableSlots.numerator ?? 0
    const supplyShift = sb === 0 ? sa > 0 : Math.abs(sa - sb) / sb > 0.2
    if (supplyShift) caveats.push(`판매 가능 슬롯이 ${sb}개 → ${sa}개로 20% 넘게 달라 공급 차이가 결과에 섞여 있어요.`)
    const small = (b.confirmedBookings.numerator ?? 0) < min && (a.confirmedBookings.numerator ?? 0) < min
    if (small) caveats.push(`두 기간 모두 확정 예약이 ${min}건 미만이라 비교 표본이 부족해요.`)
    const latest = daily.reduce<string>((m, d) => (d.aggregatedAt > m ? d.aggregatedAt : m), "")
    return {
      change: { changeId, targetType: change.targetType, targetId: change.targetId, changeType: change.changeType, changedAt: change.changedAt, localDate: changeDate },
      scope: { dimensionKey, spaceId, localHour, timezone: tz },
      windowDays,
      before: { ...before, totals: b, sameHourOccupancy: await sameHour(before) },
      after: { ...after, complete: afterComplete, totals: a, sameHourOccupancy: await sameHour(after) },
      comparable: afterComplete && !supplyShift && !small,
      caveats,
      aggregatedAt: latest || nowIso(ctx),
    }
  })
}

// ── 일배치: 전체 시설 최근 기간 재집계(늦게 도착한 결제·환불·이용 반영) ──
export async function recomputeRecentAll(ctx: Ctx, opts: { days: number }): Promise<{ facilities: number; from: LocalDate; to: LocalDate; rows: number }> {
  const days = Math.floor(opts.days)
  if (!Number.isInteger(days) || days < 1 || days > 35) throw new OwndError("VALIDATION_FAILED", "재집계 일수는 1~35일이에요.")
  const facilities = await ctx.repo.read((s) => s.find("facilities", { status: "ACTIVE" }, { orderBy: [["facilityId", "asc"]] }))
  let rows = 0
  let from = ""
  let to = ""
  for (const f of facilities) {
    to = toLocalDate(ctx.clock.now(), f.timezone)
    from = addDays(to, -(days - 1))
    rows += (await recomputeMetrics(ctx, f.facilityId, from, to)).rows.length
  }
  return { facilities: facilities.length, from, to, rows }
}
