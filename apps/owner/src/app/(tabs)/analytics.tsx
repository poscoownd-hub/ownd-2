// 분석 화면 = 핵심 수치 카드 + 외부 차트 라이브러리 기반 매출·운영·퍼널·수요 시각화.
// 기간/공간 필터 → 매출 추이·운영률 → 예약 퍼널 표 → 시설/지역 수요 그래프. 지역 세그먼트·변경 전후·집계 기준은 접어 둔다.
// 표본 부족 비율은 서버의 insufficient 값을 그대로 표시하고, 그래프에는 실제 집계값만 사용한다.
import { useState, type ReactNode } from "react"
import { useWindowDimensions, View } from "react-native"
import { BarChart } from "react-native-gifted-charts"
import { ChevronDown } from "lucide-react-native"
import type { ChangeImpactRes, DashboardMetricKey, DashboardRes, FacilityChangeLog, MetricValue, RegionSegmentsRes, SegmentTimeBand } from "@ownd/core/contract"
import { sportLabel } from "@ownd/core/contract"
import { Callout, Card, Chip, Divider, ListRow, Metric, OptionList, PageHeader, Row, Screen, Section, Sheet, Toggle, Txt, space } from "@ownd/ui"
import { FacilityTopBar } from "../../components/FacilityTopBar"
import { QueryState } from "../../components/QueryState"
import { api } from "../../lib/api"
import { useFacilities } from "../../lib/facilities"
import { addDays, dateTime, metricCaption, metricValue, num, shortDate, todayIn } from "../../lib/format"
import { CHANGE_TARGET_LABEL, CHANGE_TYPE_LABEL } from "../../lib/labels"
import { useApi } from "../../lib/useApi"

type Period = "today" | "7d" | "4w"
const PERIODS: { key: Period; label: string; days: number }[] = [
  { key: "today", label: "오늘", days: 1 },
  { key: "7d", label: "7일", days: 7 },
  { key: "4w", label: "4주", days: 28 },
]

export default function Analytics() {
  const { current } = useFacilities()
  const fid = current?.facilityId ?? null
  const tz = current?.timezone ?? "Asia/Seoul"
  const [period, setPeriod] = useState<Period>("7d")
  const [spaceId, setSpaceId] = useState<string>("ALL")
  const [spaceOpen, setSpaceOpen] = useState(false)
  const to = todayIn(tz)
  const from = addDays(to, -(PERIODS.find((p) => p.key === period)!.days - 1))
  const spaces = useApi(fid ? () => api.owner.spaces(fid) : null, ["owner-spaces", fid])
  const status = useApi(() => api.devStatus(), ["dev-status"])
  const q = useApi(fid ? () => api.owner.dashboard(fid, { from, to, spaceId: spaceId === "ALL" ? undefined : spaceId }) : null, ["dashboard", fid, from, to, spaceId])
  const minSample = status.data?.config.metricsMinSample ?? null
  const spaceName = spaceId === "ALL" ? "전체 공간" : (spaces.data?.items.find((s) => s.spaceId === spaceId)?.name ?? "공간")
  return (
    <Screen header={<FacilityTopBar homeLink />} onRefresh={q.refresh} refreshing={q.refreshing}>
      <PageHeader title="분석" />
      <Row gap={space.xs} wrap style={{ marginBottom: space.sm }}>
        {PERIODS.map((p) => (
          <Chip key={p.key} label={p.label} selected={period === p.key} onPress={() => setPeriod(p.key)} />
        ))}
        <View style={{ flex: 1 }} />
        <Chip label={spaceName} icon={ChevronDown} selected={spaceId !== "ALL"} onPress={() => setSpaceOpen(true)} />
      </Row>
      <QueryState q={q} label="원천에서 집계하는 중">
        {(d) => (
          <>
            <Txt variant="caption" tone="tertiary" style={{ marginBottom: space.lg }}>
              {from === to ? shortDate(from) : `${shortDate(from)} – ${shortDate(to)}`}
            </Txt>
            <Body d={d} minSample={minSample} period={period} spaceId={spaceId} />
          </>
        )}
      </QueryState>
      <Toggle title="추가 분석">
        <View style={{ gap: space.md }}>
          {fid ? <RegionSegments fid={fid} from={from} to={to} tz={tz} /> : null}
          {fid ? <ChangeImpacts fid={fid} tz={tz} /> : null}
        </View>
      </Toggle>
      <Toggle title="집계 기준">
        <View style={{ gap: space.sm, paddingBottom: space.lg }}>
          <Basis>매출·환불은 승인일·환불 성공일, 예약·이용은 각 지표의 기준일로 집계해요.</Basis>
          <Basis>가동률은 확정 예약 슬롯 시간 ÷ 판매 가능 슬롯 시간이에요.</Basis>
          <Basis>{`표본이 ${minSample ?? "설정값"}건보다 적은 비율은 추정하지 않고 데이터 부족으로 표시해요.`}</Basis>
          <Basis>시설 수요는 실제 노출된 검색만, 지역 수요는 해당 지역 전체 검색을 집계해요.</Basis>
        </View>
      </Toggle>
      <Sheet visible={spaceOpen} onClose={() => setSpaceOpen(false)} title="공간">
        <OptionList
          options={[{ value: "ALL", label: "전체 공간" }, ...(spaces.data?.items ?? []).map((s) => ({ value: s.spaceId, label: s.name }))]}
          value={spaceId}
          onChange={(v) => {
            setSpaceId(v)
            setSpaceOpen(false)
          }}
        />
      </Sheet>
    </Screen>
  )
}

function Basis({ children }: { children: ReactNode }) {
  return (
    <Txt variant="small" tone="secondary">
      {children}
    </Txt>
  )
}

type Kind = "count" | "percent" | "money" | "avg"
function M({ d, k, label, kind, basis, minSample, unit, wide = false }: { d: DashboardRes; k: DashboardMetricKey; label: string; kind: Kind; basis?: string; minSample: number | null; unit?: string; wide?: boolean }) {
  const m: MetricValue | undefined = d.totals[k]
  const v = metricValue(m, kind)
  const note = m?.note?.replace(/^원( · )?/, "")
  let caption = kind === "percent" ? metricCaption(m, unit) : [note, basis].filter(Boolean).join(" · ")
  if (m?.insufficient && m.denominator !== undefined && !m.note && minSample !== null) caption += ` · 최소 ${minSample}건 필요`
  return (
    <Card style={wide ? undefined : { flex: 1, minWidth: 0 }}>
      <Metric label={label} value={v.value} unit={v.unit} caption={caption} insufficient={!v.value} />
    </Card>
  )
}

function Pair({ children }: { children: ReactNode }) {
  return <Row gap={space.sm} align="flex-start" style={{ marginBottom: space.sm }}>{children}</Row>
}

function Body({ d, minSample, period, spaceId }: { d: DashboardRes; minSample: number | null; period: Period; spaceId: string }) {
  const dimensionKey = spaceId === "ALL" ? "ALL" : `space:${spaceId}`
  const daily = d.daily.filter((x) => x.dimensionKey === dimensionKey).sort((a, b) => a.localDate.localeCompare(b.localDate))
  const revenuePoints: GraphPoint[] = daily.flatMap((day, index) => {
    const value = day.metrics.netRevenue?.value
    if (value === null || value === undefined) return []
    const label = period === "4w" ? (index % 7 === 0 ? day.localDate.slice(5) : "") : period === "today" ? "오늘" : day.localDate.slice(8)
    return [{ value, label, frontColor: "#3478C5" }]
  })
  const ratePoints = [
    { label: "가동률", value: chartNumber(d.totals.occupancy, true), frontColor: "#26845A" },
    { label: "취소율", value: chartNumber(d.totals.cancellationRate, true), frontColor: "#C05A4E" },
  ].filter((x): x is GraphPoint => x.value !== null)
  const funnel: { label: string; metric: MetricValue; numerator?: boolean; rate?: MetricValue }[] = [
    { label: "노출", metric: d.totals.impressions },
    { label: "클릭", metric: d.totals.clicks, rate: d.totals.ctr },
    { label: "슬롯 조회", metric: d.totals.slotViews, rate: d.totals.slotViewRate },
    { label: "예약 시작", metric: d.totals.bookingStarts },
    { label: "확정", metric: d.totals.confirmedBookings, rate: d.totals.bookingConversion },
    { label: "결제", metric: d.totals.paymentConversion, numerator: true, rate: d.totals.paymentConversion },
  ]
  const funnelPoints = funnel.flatMap((stage, index) => {
    const value = stage.numerator ? stage.metric.numerator : stage.metric.value
    if (value === null || value === undefined) return []
    return [{ label: stage.label, value, frontColor: ["#A7C7EB", "#8EB5E2", "#72A0D6", "#5889C5", "#3D72B3", "#285F9E"][index]! }]
  })
  const exposed = [...d.exposedDemand].sort((a, b) => b.executions - a.executions).slice(0, 6)
  const demandPoints = exposed.map((x) => ({ label: chartShortLabel(x.label), value: x.executions, frontColor: "#4B86C6" }))
  const rd = d.regionDemand
  const regionPoints = rd ? [
    { label: "검색", value: rd.executions, frontColor: "#3979B9" },
    { label: "결과 없음", value: rd.zeroResultExecutions, frontColor: "#C88727" },
    { label: "이 시설 노출", value: rd.exposedExecutions, frontColor: "#26845A" },
  ] : []
  const net = metricValue(d.totals.netRevenue, "money")
  const netCaption = [d.totals.netRevenue.note?.replace(/^원( · )?/, ""), "총결제 − 환불"].filter(Boolean).join(" · ")
  return (
    <>
      <Section title="매출">
        <Card style={{ marginBottom: space.sm }}>
          <Txt variant="smallStrong">순매출 추이</Txt>
          <Chart data={revenuePoints} height={160} formatYLabel={formatMoneyAxis} />
          <Metric label="순매출" value={net.value} unit={net.unit} caption={netCaption} insufficient={!net.value} />
        </Card>
        <Pair>
          <M d={d} minSample={minSample} k="grossRevenue" label="총결제" kind="money" />
          <M d={d} minSample={minSample} k="refunds" label="환불" kind="money" />
        </Pair>
      </Section>
      <Section title="운영">
        <Card style={{ marginBottom: space.sm }}>
          <Txt variant="smallStrong">가동률 · 취소율</Txt>
          <Chart data={ratePoints} height={150} formatYLabel={(v) => `${v}%`} maxValue={100} />
          <Note text="가동률은 예약 슬롯 시간, 취소율은 확정 예약 기준이에요." />
        </Card>
        <Pair>
          <M d={d} minSample={minSample} k="confirmedBookings" label="확정 예약" kind="count" />
          <M d={d} minSample={minSample} k="cancellations" label="취소" kind="count" />
        </Pair>
        <Pair>
          <M d={d} minSample={minSample} k="completedUsages" label="이용 완료" kind="count" />
          <M d={d} minSample={minSample} k="noShows" label="노쇼" kind="count" />
        </Pair>
      </Section>
      <Section title="예약 퍼널">
        <Card>
          <Chart data={funnelPoints} height={170} barWidth={18} spacing={15} />
          <View style={{ gap: space.xxs, marginTop: space.sm }}>
            <Row gap={space.md} style={{ borderBottomWidth: 1, borderBottomColor: "#E7E7E7", paddingTop: space.xs, paddingBottom: space.sm, marginBottom: space.xs }}>
              <Txt variant="caption" tone="tertiary" style={{ flex: 1 }}>단계</Txt>
              <Txt variant="caption" tone="tertiary" style={{ width: 72, textAlign: "right" }}>건수</Txt>
              <Txt variant="caption" tone="tertiary" style={{ width: 112, textAlign: "right" }}>전환율</Txt>
            </Row>
            {funnel.map((stage) => {
              const count = stage.numerator ? stage.metric.numerator : stage.metric.value
              const rate = stage.rate ? metricValue(stage.rate, "percent").value : null
              return (
                <Row key={stage.label} gap={space.md} style={{ borderBottomWidth: 1, borderBottomColor: "#F0F0F0", paddingVertical: space.sm }}>
                  <Txt variant="caption" tone="secondary" style={{ flex: 1 }}>{stage.label}</Txt>
                  <Txt variant="caption" style={{ width: 72, textAlign: "right", fontWeight: "600" }}>{count === null || count === undefined ? "–" : num(count)}</Txt>
                  <Txt variant="caption" tone="secondary" style={{ width: 112, textAlign: "right" }}>{stage.rate ? (rate ? `${rate}%` : "데이터 부족") : "–"}</Txt>
                </Row>
              )
            })}
          </View>
          <Note text="실제 집계 건수만 표시하며, 비율은 표본이 부족하면 데이터 부족으로 처리해요." />
        </Card>
      </Section>
      <Section title="재방문">
        <M d={d} minSample={minSample} k="repeatBookingRate" label="재예약률" kind="percent" wide />
      </Section>
      <Section title="수요">
        <Card style={{ marginBottom: space.sm }}>
          <Txt variant="smallStrong">이 시설이 노출된 검색</Txt>
          {demandPoints.length ? (
            <>
              <Chart data={demandPoints} height={155} barWidth={18} spacing={14} />
              <DemandTable rows={exposed.map((x) => ({ label: x.label, searches: x.executions, clicks: x.clicks, bookings: x.bookings }))} />
            </>
          ) : <Txt variant="small" tone="tertiary" style={{ marginTop: space.sm }}>실제 노출된 검색이 없어요.</Txt>}
          <Note text="조건별 검색·클릭·예약은 이 시설이 실제로 화면에 노출된 경우만 집계해요." />
        </Card>
        {rd ? (
          <Card>
            <Txt variant="smallStrong">{`지역 전체 수요 · ${rd.regionLabel}`}</Txt>
            <Chart data={regionPoints} height={145} barWidth={24} spacing={22} />
            <DemandTable rows={regionPoints.map((x) => ({ label: x.label, searches: x.value }))} itemLabel="항목" countLabel="건수" />
            <Note text={`지역 전체 검색 기준이며 이 시설 수요와 달라요. ${rd.note}`} />
          </Card>
        ) : null}
      </Section>
    </>
  )
}

type GraphPoint = { label: string; value: number; frontColor: string }
function chartNumber(m: MetricValue | undefined, percent = false): number | null {
  if (!m || m.insufficient || m.value === null || m.value === undefined) return null
  return percent ? m.value * 100 : m.value
}
function chartShortLabel(label: string): string {
  return label.length > 6 ? `${label.slice(0, 6)}…` : label
}
function formatMoneyAxis(value: string): string {
  const n = Number(value)
  return n >= 10000 ? `${(n / 10000).toFixed(0)}만` : n.toLocaleString("ko-KR")
}
function Chart({ data, height = 160, barWidth = 14, spacing = 8, formatYLabel, maxValue }: { data: GraphPoint[]; height?: number; barWidth?: number; spacing?: number; formatYLabel?: (value: string) => string; maxValue?: number }) {
  const { width } = useWindowDimensions()
  const chartWidth = Math.min(560, Math.max(270, width - 64))
  if (!data.length) return <Txt variant="caption" tone="tertiary" style={{ paddingVertical: space.md }}>표시할 데이터가 없어요.</Txt>
  return (
    <View style={{ width: "100%", alignItems: "center", overflow: "hidden", marginTop: space.xs }}>
      <BarChart
        data={data}
        width={chartWidth}
        height={height}
        barWidth={barWidth}
        spacing={spacing}
        adjustToWidth
        isAnimated={false}
        roundedTop
        hideRules={false}
        rulesColor="#F0F2F4"
        rulesThickness={1}
        xAxisColor="#DFE3E8"
        yAxisColor="transparent"
        xAxisThickness={1}
        yAxisThickness={0}
        yAxisLabelWidth={36}
        noOfSections={3}
        maxValue={maxValue}
        formatYLabel={formatYLabel}
        xAxisLabelTextStyle={{ fontFamily: "NoonnuBasicGothicRegular", fontSize: 10, color: "#737373" }}
        yAxisTextStyle={{ fontFamily: "NoonnuBasicGothicRegular", fontSize: 9, color: "#8A8A8A" }}
        xAxisLabelsHeight={18}
        initialSpacing={8}
        endSpacing={8}
        disableScroll
        showScrollIndicator={false}
      />
    </View>
  )
}
function DemandTable({ rows, itemLabel = "조건", countLabel = "검색" }: { rows: { label: string; searches: number; clicks?: number; bookings?: number }[]; itemLabel?: string; countLabel?: string }) {
  return (
    <View style={{ marginTop: space.xs }}>
      <Row gap={space.md} style={{ borderBottomWidth: 1, borderBottomColor: "#E7E7E7", paddingTop: space.xs, paddingBottom: space.sm, marginBottom: space.xs }}>
        <Txt variant="caption" tone="tertiary" style={{ flex: 1 }}>{itemLabel}</Txt>
        <Txt variant="caption" tone="tertiary" style={{ width: 56, textAlign: "right" }}>{countLabel}</Txt>
        {rows.some((x) => x.clicks !== undefined) ? <Txt variant="caption" tone="tertiary" style={{ width: 56, textAlign: "right" }}>클릭</Txt> : null}
        {rows.some((x) => x.bookings !== undefined) ? <Txt variant="caption" tone="tertiary" style={{ width: 56, textAlign: "right" }}>예약</Txt> : null}
      </Row>
      {rows.map((x, index) => (
        <Row key={`${index}|${x.label}`} gap={space.md} style={{ paddingVertical: space.sm }}>
          <Txt variant="caption" numberOfLines={1} style={{ flex: 1 }}>{x.label}</Txt>
          <Txt variant="caption" style={{ width: 56, textAlign: "right" }}>{num(x.searches)}</Txt>
          {x.clicks !== undefined ? <Txt variant="caption" style={{ width: 56, textAlign: "right" }}>{num(x.clicks)}</Txt> : null}
          {x.bookings !== undefined ? <Txt variant="caption" style={{ width: 56, textAlign: "right" }}>{num(x.bookings)}</Txt> : null}
        </Row>
      ))}
    </View>
  )
}
function Note({ text }: { text: string }) {
  return (
    <View style={{ marginTop: space.sm, paddingHorizontal: space.sm, paddingVertical: space.xs, borderLeftWidth: 2, borderLeftColor: "#9AA6B2", backgroundColor: "#F7F8F9" }}>
      <Txt variant="caption" tone="secondary">{`> ${text}`}</Txt>
    </View>
  )
}

function avgText(m: MetricValue | undefined, unit = ""): string {
  return !m || m.insufficient || m.value === null ? "데이터 부족" : `${m.value.toFixed(1)}${unit}`
}

const TIME_BAND_LABEL: Record<SegmentTimeBand, string> = { DAWN: "새벽(0–6시)", MORNING: "오전(6–12시)", AFTERNOON: "오후(12–18시)", EVENING: "저녁(18–24시)", ANY: "시간 미지정" }
const segSport = (s: string) => (s === "MULTI" ? "여러 종목" : s === "UNSPECIFIED" ? "종목 미지정" : sportLabel(s))

/** 지역 검색·공급: 종목×요청 시간대. 지역 전체 지표(이 시설 수요 아님) */
function RegionSegments({ fid, from, to, tz }: { fid: string; from: string; to: string; tz: string }) {
  const q = useApi(() => api.owner.regionSegments(fid, { from, to }), ["region-segments", fid, from, to])
  return (
    <>
      <Divider style={{ marginBottom: space.xl }} />
      <Section title="지역 검색·공급" caption="같은 지역 조건으로 검색한 사람들 기준 · 이 시설의 수요가 아니에요">
        <QueryState q={q} label="지역 검색을 집계하는 중">
          {(d: RegionSegmentsRes) =>
            d.segments.length ? (
              <View>
                {d.segments.slice(0, 8).map((x) => (
                  <ListRow
                    key={`${x.sport}|${x.timeBand}`}
                    title={`${segSport(x.sport)} · ${TIME_BAND_LABEL[x.timeBand]}`}
                    subtitle={[
                      `검색 ${num(x.metrics.executions.numerator ?? 0)}건`,
                      `결과 0건 ${metricValue(x.metrics.zeroResultRate, "percent").value ?? "–"}${metricValue(x.metrics.zeroResultRate, "percent").value ? "%" : ""}`,
                      `조건 맞는 시설 ${avgText(x.metrics.avgFacilitiesAfterFilter, "곳")}`,
                      `조건 수정 ${metricValue(x.metrics.revisionRate, "percent").value ? `${metricValue(x.metrics.revisionRate, "percent").value}%` : "데이터 부족"}`,
                      `예약 없이 종료 ${metricValue(x.metrics.abandonRate, "percent").value ? `${metricValue(x.metrics.abandonRate, "percent").value}%` : "데이터 부족"}`,
                    ].join(" · ")}
                    numberOfLines={3}
                  />
                ))}
                <Txt variant="caption" tone="tertiary" style={{ marginTop: space.xs }}>
                  {`${d.regionLabel} · ${d.aggregatedAt ? `집계 ${dateTime(d.aggregatedAt, tz)}` : "집계 없음"} · 비율은 분모가 작으면 데이터 부족으로 보여요`}
                </Txt>
              </View>
            ) : (
              <Txt variant="small" tone="tertiary">이 기간에 이 지역 조건으로 검색한 기록이 없어요.</Txt>
            )
          }
        </QueryState>
      </Section>
    </>
  )
}

/** 변경 전후: 변경 이력 하나를 골라 같은 길이(14일, 요일 구성 동일)의 전후 기간을 비교한다 */
function ChangeImpacts({ fid, tz }: { fid: string; tz: string }) {
  const log = useApi(() => api.owner.changeLog(fid), ["owner-change-log", fid])
  const [picked, setPicked] = useState<FacilityChangeLog | null>(null)
  const items = (log.data?.items ?? []).filter((c) => c.targetType !== "POLICY" || c.changeType !== "CREATE").slice(0, 5)
  return (
    <>
      <Divider style={{ marginBottom: space.xl }} />
      <Section title="변경 전후" caption="최근 변경 5건 · 변경일을 빼고 앞뒤 14일을 비교해요 · 인과효과가 아니에요">
        {items.length ? (
          items.map((c) => (
            <ListRow key={c.changeId} title={`${CHANGE_TARGET_LABEL[c.targetType]} ${CHANGE_TYPE_LABEL[c.changeType]}`} subtitle={`${dateTime(c.changedAt, tz)} · ${c.reason ?? "사유 없음"}`} chevron onPress={() => setPicked(c)} />
          ))
        ) : (
          <Txt variant="small" tone="tertiary">변경 이력이 없어요.</Txt>
        )}
      </Section>
      <Sheet visible={!!picked} onClose={() => setPicked(null)} title="변경 전후 비교">
        {picked ? <ImpactBody fid={fid} change={picked} /> : null}
      </Sheet>
    </>
  )
}

const IMPACT_ROWS: { k: keyof ChangeImpactRes["before"]["totals"]; label: string; kind: Kind }[] = [
  { k: "confirmedBookings", label: "확정 예약", kind: "count" },
  { k: "netRevenue", label: "순매출", kind: "money" },
  { k: "occupancy", label: "가동률", kind: "percent" },
  { k: "sellableSlots", label: "판매 가능 슬롯", kind: "count" },
  { k: "impressions", label: "노출", kind: "count" },
  { k: "bookingConversion", label: "예약 전환율", kind: "percent" },
]

function ImpactBody({ fid, change }: { fid: string; change: FacilityChangeLog }) {
  const q = useApi(() => api.owner.changeImpact(fid, change.changeId, 14), ["change-impact", fid, change.changeId])
  return (
    <QueryState q={q} label="전후 기간을 집계하는 중">
      {(d: ChangeImpactRes) => (
        <View style={{ gap: space.sm }}>
          <Txt variant="caption" tone="tertiary">
            {`전 ${shortDate(d.before.from)} – ${shortDate(d.before.to)} · 후 ${shortDate(d.after.from)} – ${shortDate(d.after.to)}${d.scope.spaceId ? " · 바뀐 공간만" : ""}${d.scope.localHour !== null ? ` · ${d.scope.localHour}시 슬롯` : ""}`}
          </Txt>
          {IMPACT_ROWS.map((r) => {
            const b = metricValue(d.before.totals[r.k], r.kind)
            const a = metricValue(d.after.totals[r.k], r.kind)
            return (
              <Row key={r.k} gap={space.md}>
                <Txt variant="small" style={{ flex: 1 }}>{r.label}</Txt>
                <Txt variant="small" tone="secondary">{`${b.value ? `${b.value}${b.unit ?? ""}` : "데이터 부족"} → ${a.value ? `${a.value}${a.unit ?? ""}` : "데이터 부족"}`}</Txt>
              </Row>
            )
          })}
          {d.before.sameHourOccupancy && d.after.sameHourOccupancy ? (
            <Txt variant="small" tone="secondary">{`같은 시간대 가동률 ${metricValue(d.before.sameHourOccupancy, "percent").value ?? "–"}% → ${metricValue(d.after.sameHourOccupancy, "percent").value ?? "–"}%`}</Txt>
          ) : null}
          <Callout title={d.comparable ? "비교 가능한 기간이에요" : "비교에 주의가 필요해요"}>
            {d.caveats.join(" ")}
          </Callout>
        </View>
      )}
    </QueryState>
  )
}
