// 예약 탭 = 공급과 예약(시간축). (docs/SCREENS.md)
// 같은 데이터의 다른 모양은 ViewTabs[시간표 · 목록]. 슬롯·가격·차단·생성 편집은 이 탭의 시간표 뷰에만 있다(#3).
// 취소 기록은 별도 섹션이 아니라 목록의 '취소/실패' 필터 뷰(#5). 상태 태그 색이 곧 범례(#9).
import { useMemo, useState } from "react"
import { FlatList, ScrollView, View } from "react-native"
import { useLocalSearchParams } from "expo-router"
import { useRouter } from "../../lib/navigation"
import { ChevronDown, ChevronRight, List, Table2 } from "lucide-react-native"
import type { BookingDetail, OwnerSlotView, Space } from "@ownd/core/contract"
import {
  BOOKING_STATUS_TAG,
  Button,
  Callout,
  Card,
  Chip,
  ErrorState,
  Icon,
  Divider,
  ListRow,
  Sheet,
  LoadingState,
  PAGE_PADDING,
  Row,
  SLOT_AVAILABILITY_TAG,
  Screen,
  Toggle,
  Touchable,
  Txt,
  ViewTabs,
  space,
  useChangeEdge,
} from "@ownd/ui"
import { FacilityTopBar } from "../../components/FacilityTopBar"
import { OwnerEmptyState } from "../../components/OwnerInlineContent"
import { BulkPriceSheet, GenerateSlotsSheet, SlotSheet } from "../../components/SlotSheets"
import { TimeRow } from "../../components/TimeRow"
import { OwnerStatusBadge, type OwnerTone } from "../../components/OwnerStatusBadge"
import { api, errorMessage, isUnreachable } from "../../lib/api"
import { useFacilities } from "../../lib/facilities"
import { addDays, chipDate, localParts, localTime, shortDate, todayIn, won } from "../../lib/format"
import { useApi } from "../../lib/useApi"

type View_ = "schedule" | "list"
type Filter = "ALL" | "PENDING" | "CONFIRMED" | "USAGE" | "COMPLETED" | "CANCELLED"
const FILTERS: { key: Filter; label: string }[] = [
  { key: "ALL", label: "전체" },
  { key: "PENDING", label: "승인 대기" },
  { key: "CONFIRMED", label: "확정" },
  { key: "USAGE", label: "이용 확인 필요" },
  { key: "COMPLETED", label: "이용 완료" },
  { key: "CANCELLED", label: "취소/실패" },
]
/** 필터 → 서버 조회 조건(판정은 서버) */
function filterQuery(f: Filter): { status?: string; needsUsage?: boolean } {
  switch (f) {
    case "PENDING":
      return { status: "REQUESTED,PENDING_PAYMENT" }
    case "CONFIRMED":
      return { status: "CONFIRMED" }
    case "USAGE":
      return { needsUsage: true }
    case "COMPLETED":
      return { status: "COMPLETED" }
    case "CANCELLED":
      return { status: "CANCELLED,PAYMENT_FAILED,EXPIRED,REJECTED" }
    default:
      return {}
  }
}
const DAYS = 14

export default function Bookings() {
  const params = useLocalSearchParams<{ view?: string; filter?: string; focus?: string }>()
  const router = useRouter()
  const { current } = useFacilities()
  const fid = current?.facilityId ?? null
  const tz = current?.timezone ?? "Asia/Seoul"
  const [view, setView] = useState<View_>(params.view === "list" ? "list" : "schedule")
  const [filter, setFilter] = useState<Filter>((FILTERS.find((f) => f.key === params.filter)?.key ?? "ALL") as Filter)
  const [focus, setFocus] = useState<string | undefined>(params.focus)
  // 다른 탭(오늘)에서 링크로 들어오면 그 뷰·필터로 맞춘다(링크 값이 바뀐 렌더에서만 — 사용자가 고른 뷰를 덮지 않음)
  const [focusApplied, setFocusApplied] = useState<string | undefined>(undefined)
  if (useChangeEdge(`${params.view ?? ""}|${params.filter ?? ""}|${params.focus ?? ""}`)) {
    if (params.view === "list" || params.view === "schedule") setView(params.view)
    if (params.filter && FILTERS.some((f) => f.key === params.filter)) setFilter(params.filter as Filter)
    setFocus(params.focus)
    setFocusApplied(undefined)
  }

  const today = todayIn(tz)
  const [date, setDate] = useState(today)
  const slots = useApi(fid ? () => api.owner.slots(fid, { from: today, to: addDays(today, DAYS - 1) }) : null, ["owner-slots", fid, today])
  const spaces = useApi(fid ? () => api.owner.spaces(fid) : null, ["owner-spaces", fid])
  const list = useApi(fid && view === "list" ? () => api.owner.bookings(fid, filterQuery(filter)) : null, ["owner-bookings", fid, filter, view])

  const [slotSheet, setSlotSheet] = useState<OwnerSlotView | null>(null)
  // (D14) 1인 가격 슬롯에 여러 팀이 있으면 팀 목록 시트
  const [partiesSlot, setPartiesSlot] = useState<OwnerSlotView | null>(null)
  const [bulkOpen, setBulkOpen] = useState(false)
  const [genOpen, setGenOpen] = useState(false)

  const dates = useMemo(() => Array.from({ length: DAYS }, (_, i) => addDays(today, i)), [today])
  const byDate = useMemo(() => {
    const m = new Map<string, OwnerSlotView[]>()
    for (const s of slots.data?.items ?? []) {
      const d = localParts(s.startsAt, tz).date
      m.set(d, [...(m.get(d) ?? []), s])
    }
    return m
  }, [slots.data, tz])
  const noPriceDates = useMemo(() => new Set([...byDate.entries()].filter(([, v]) => v.some((s) => s.availability === "NO_PRICE")).map(([d]) => d)), [byDate])
  // '가격 없는 판매 슬롯'에서 들어오면 가격 없는 슬롯이 있는 첫 날짜로 — 링크 1회당 한 번(동기화로 슬롯을 다시 받아도 날짜를 되돌리지 않음)
  if (focus === "NO_PRICE" && slots.data && focusApplied !== focus) {
    setFocusApplied(focus)
    const first = dates.find((d) => noPriceDates.has(d))
    if (first) setDate(first)
  }

  const reloadAll = () => {
    slots.reload()
    list.reload()
  }
  const header = (
    <>
      <Row justify="space-between" align="center" style={{ marginBottom: space.md }}>
        <Row align="center" gap={space.xs}>
          <Txt style={{ fontSize: 22, lineHeight: 28 }}>📅</Txt>
          <Txt variant="pageTitle">예약</Txt>
        </Row>
        <Button kind="secondary" size="sm" label="🗓️ 슬롯 만들기" onPress={() => setGenOpen(true)} />
      </Row>
      <ViewTabs<View_>
        value={view}
        onChange={setView}
        views={[
          { key: "schedule", label: "시간표", icon: Table2 },
          { key: "list", label: "목록", icon: List, count: view === "list" && list.data ? list.data.items.length : undefined },
        ]}
      />
    </>
  )
  const topBar = <FacilityTopBar homeLink />

  const sheets = current ? (
    <>
      <SlotSheet slot={slotSheet} facility={current} onClose={() => setSlotSheet(null)} onDone={reloadAll} />
      <PartiesSheet slot={partiesSlot} tz={tz} onClose={() => setPartiesSlot(null)} />
      <BulkPriceSheet visible={bulkOpen} date={date} slots={byDate.get(date) ?? []} facility={current} onClose={() => setBulkOpen(false)} onDone={reloadAll} />
      <GenerateSlotsSheet visible={genOpen} facility={current} spaces={(spaces.data?.items ?? []).filter((s) => s.status === "ACTIVE")} onClose={() => setGenOpen(false)} onDone={reloadAll} />
    </>
  ) : null

  if (view === "list") {
    return (
      <Screen header={topBar} scroll={false} contentStyle={{ paddingHorizontal: 0 }}>
        <FlatList
          data={list.data?.items ?? []}
          keyExtractor={(b) => b.booking.bookingId}
          contentContainerStyle={{ paddingHorizontal: PAGE_PADDING, paddingTop: space.lg, paddingBottom: space.xxxl * 2 }}
          refreshing={list.refreshing}
          onRefresh={list.refresh}
          ListHeaderComponent={
            <>
              {header}
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.xs, paddingBottom: space.md }}>
                {FILTERS.map((f) => (
                  <Chip key={f.key} label={f.label} selected={filter === f.key} onPress={() => setFilter(f.key)} />
                ))}
              </ScrollView>
              {filter === "PENDING" ? (
                <Txt variant="caption" tone="tertiary" style={{ marginBottom: space.sm }}>
                  이용자가 신청하고 승인을 기다리는 예약이에요. 이용 시작 + 30분까지 승인하지 않으면 자동으로 만료돼요.
                </Txt>
              ) : filter === "USAGE" ? (
                <Txt variant="caption" tone="tertiary" style={{ marginBottom: space.sm }}>
                  시작 시각이 지났는데 이용 완료·노쇼를 확인하지 않은 확정 예약이에요.
                </Txt>
              ) : null}
              {!list.data ? list.error ? <ErrorState message={errorMessage(list.error)} offline={isUnreachable(list.error)} onRetry={list.reload} /> : <LoadingState /> : null}
            </>
          }
          ListEmptyComponent={list.data ? <OwnerEmptyState title="이 보기에 해당하는 예약이 없어요" /> : null}
          renderItem={({ item }) => <BookingListRow b={item} tz={tz} onPress={() => router.push({ pathname: "/booking/[id]", params: { id: item.booking.bookingId } })} />}
        />
        {sheets}
      </Screen>
    )
  }

  const daySlots = byDate.get(date) ?? []
  const spaceList = (spaces.data?.items ?? []).filter((s) => s.status === "ACTIVE")
  return (
    <Screen header={topBar} onRefresh={slots.refresh} refreshing={slots.refreshing}>
      {header}
      <Row gap={space.sm} style={{ marginBottom: space.lg }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={{ gap: space.xs }}>
          {dates.map((d) => (
            <Chip key={d} label={`${chipDate(d)}${noPriceDates.has(d) ? " · 가격 없음" : ""}`} selected={d === date} onPress={() => setDate(d)} />
          ))}
        </ScrollView>
        <Button kind="secondary" size="sm" label="가격 변경" onPress={() => setBulkOpen(true)} />
      </Row>
      {focus === "NO_PRICE" ? (
        <Callout tone="orange" style={{ marginBottom: space.lg }}>
          {noPriceDates.size ? "표시된 날짜에 가격이 없는 슬롯이 있어요. 해당 슬롯을 눌러 가격을 정하면 예약을 받을 수 있어요." : "앞으로 14일 안에 가격 없는 판매 슬롯이 없어요."}
        </Callout>
      ) : null}
      {!slots.data || !spaces.data ? (
        slots.error || spaces.error ? (
          <ErrorState message={errorMessage(slots.error ?? spaces.error)} offline={isUnreachable(slots.error ?? spaces.error)} onRetry={reloadAll} />
        ) : (
          <LoadingState />
        )
      ) : !spaceList.length ? (
        <OwnerEmptyState title="공간이 없어요" description="시설 관리에서 공간을 먼저 추가해요." action={{ label: "시설로 가기", onPress: () => router.navigate("/facility") }} />
      ) : (
        <>
          {spaceList.map((sp) => (
            <SpaceSchedule
              key={sp.spaceId}
              space={sp}
              slots={daySlots.filter((s) => s.spaceId === sp.spaceId)}
              tz={tz}
              onSlot={(s) => (s.parties.length > 1 || s.requests?.length ? setPartiesSlot(s) : s.booking ? router.push({ pathname: "/booking/[id]", params: { id: s.booking.bookingId } }) : setSlotSheet(s))}
              onCreate={() => setGenOpen(true)}
            />
          ))}
          <Txt variant="caption" tone="tertiary">
            빈 슬롯을 누르면 차단·가격 시트가, 예약·신청이 있는 슬롯을 누르면 예약 페이지나 신청 목록이 열려요. {shortDate(date)} 기준.
          </Txt>
        </>
      )}
      {sheets}
    </Screen>
  )
}

/** 공간 하나의 하루: 공간명·가격이 보이는 접기/펼치기 헤더와 빈 시간 묶음·예약 슬롯 행 */
function SpaceSchedule({ space: sp, slots, tz, onSlot, onCreate }: { space: Space; slots: OwnerSlotView[]; tz: string; onSlot: (s: OwnerSlotView) => void; onCreate: () => void }) {
  const [expanded, setExpanded] = useState(true)
  const sorted = [...slots].sort((a, b) => a.startsAt.localeCompare(b.startsAt))
  // 섹션 제목 옆 가격: 이 날 가장 많이 쓰인 현재 가격(표시용 요약)
  const priceCount = new Map<number, number>()
  for (const s of sorted) if (s.currentPrice) priceCount.set(s.currentPrice.amount, (priceCount.get(s.currentPrice.amount) ?? 0) + 1)
  const common = [...priceCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
  const minutes = sorted[0] ? Math.round((Date.parse(sorted[0].endsAt) - Date.parse(sorted[0].startsAt)) / 60000) : 60
  // 연속된 빈 시간(예약 가능)·지난 빈 시간은 3개 이상이면 토글로 묶는다
  const kindOf = (s: OwnerSlotView) => (s.booking || s.requests?.length ? null : s.availability === "AVAILABLE" ? "AVAILABLE" : s.availability === "PAST" ? "PAST" : null)
  const blocks: ({ kind: "group"; k: "AVAILABLE" | "PAST"; items: OwnerSlotView[] } | { kind: "row"; item: OwnerSlotView })[] = []
  for (let i = 0; i < sorted.length; ) {
    const k = kindOf(sorted[i])
    let j = i
    while (k && j < sorted.length && kindOf(sorted[j]) === k) j++
    if (k && j - i >= 3) {
      blocks.push({ kind: "group", k, items: sorted.slice(i, j) })
      i = j
    } else {
      blocks.push({ kind: "row", item: sorted[i] })
      i++
    }
  }
  return (
    <Card style={{ marginBottom: space.sm }}>
      <View style={{ gap: space.xs }}>
        <Touchable
          onPress={() => setExpanded((value) => !value)}
          accessibilityRole="button"
          accessibilityLabel={`${sp.name} ${expanded ? "접기" : "펼치기"}`}
          accessibilityState={{ expanded }}
        >
          <Row justify="space-between" align="center">
            <View style={{ flex: 1, gap: 2 }}>
              <Row align="center" gap={space.xs}>
                <Icon as={expanded ? ChevronDown : ChevronRight} size={16} tone="secondary" />
                <Txt variant="h3" numberOfLines={1} style={{ flex: 1 }}>{sp.name}</Txt>
              </Row>
              <Txt variant="caption" tone="tertiary">{sorted.length ? `시간대 ${sorted.length}개` : "등록된 시간대 없음"}</Txt>
            </View>
            {common !== undefined ? <Txt variant="smallStrong" tone="secondary">{won(common)} / {minutes % 60 === 0 ? `${minutes / 60}시간` : `${minutes}분`}</Txt> : null}
          </Row>
        </Touchable>
        {expanded ? (
          <>
            <Divider />
            {!sorted.length ? (
              <Row justify="space-between" style={{ paddingVertical: space.sm }}>
                <Txt variant="small" tone="tertiary">이 날짜에 슬롯이 없어요.</Txt>
                <Button kind="ghost" size="sm" label="슬롯 만들기" onPress={onCreate} />
              </Row>
            ) : (
              blocks.map((b, idx) =>
                b.kind === "group" ? (
                  <View key={`g${idx}`} style={{ paddingVertical: space.xs }}>
                    <Toggle title={`${localTime(b.items[0].startsAt, tz)} – ${localTime(b.items[b.items.length - 1].endsAt, tz)} · ${b.k === "AVAILABLE" ? "예약 가능" : "지난 빈 시간"} ${b.items.length}개`}>
                      {b.items.map((s, i) => (
                        <SlotRow key={s.slotId} s={s} tz={tz} onPress={b.k === "AVAILABLE" ? () => onSlot(s) : undefined} divider={i < b.items.length - 1} />
                      ))}
                    </Toggle>
                  </View>
                ) : (
                  <SlotRow key={b.item.slotId} s={b.item} tz={tz} onPress={b.item.booking || b.item.requests?.length || ["AVAILABLE", "NO_PRICE", "BLOCKED"].includes(b.item.availability) ? () => onSlot(b.item) : undefined} divider={idx < blocks.length - 1} />
                ),
              )
            )}
          </>
        ) : null}
      </View>
    </Card>
  )
}

function SlotRow({ s, tz, onPress, divider }: { s: OwnerSlotView; tz: string; onPress?: () => void; divider?: boolean }) {
  const b = s.booking
  const reqs = s.requests ?? []
  const shared = s.pricingUnit === "PER_PERSON" && s.parties.length > 0
  const reqNote = reqs.length ? ` · 신청 ${reqs.length}건` : ""
  const title = shared
    ? `${s.parties.length}팀 · ${s.occupiedPartySize}/${s.capacity}명${s.remainingCapacity > 0 ? ` · 남은 ${s.remainingCapacity}명` : ""}${reqNote}`
    : b
    ? `${b.userDisplayName} · ${b.partySize}명${reqNote}`
    : reqs.length
    ? `신청 ${reqs.length}건 · 먼저 ${reqs[0]!.userDisplayName} ${reqs[0]!.partySize}명`
    : s.availability === "AVAILABLE"
      ? `빈 시간 · ${won(s.currentPrice)}`
      : s.availability === "BLOCKED"
        ? `차단${s.blockReason ? ` · ${s.blockReason}` : ""}`
        : SLOT_AVAILABILITY_TAG[s.availability].label
  return (
    <TimeRow
      time={localTime(s.startsAt, tz)}
      title={title}
      muted={!b && !reqs.length && (s.availability === "PAST" || s.availability === "CLOSED")}
      right={b ? <OwnerStatusBadge label={BOOKING_STATUS_TAG[b.status].label} tone={bookingTone(b.status)} /> : reqs.length ? <OwnerStatusBadge label={BOOKING_STATUS_TAG.REQUESTED.label} tone="warning" /> : <OwnerStatusBadge label={SLOT_AVAILABILITY_TAG[s.availability].label} tone={slotTone(s.availability)} />}
      onPress={onPress}
      divider={divider}
    />
  )
}

function bookingTone(status: string): OwnerTone {
  if (status === "COMPLETED") return "success"
  if (status === "CONFIRMED") return "info"
  if (status === "REQUESTED" || status === "PENDING_PAYMENT") return "warning"
  if (status === "PAYMENT_FAILED" || status === "REJECTED") return "danger"
  return "neutral"
}
function slotTone(status: string): OwnerTone {
  if (status === "AVAILABLE" || status === "BOOKED") return "success"
  if (status === "NO_PRICE" || status === "HELD") return "warning"
  if (status === "BLOCKED") return "danger"
  return "neutral"
}

function BookingListRow({ b, tz, onPress }: { b: BookingDetail; tz: string; onPress: () => void }) {
  const p = localParts(b.booking.slotStartsAt, tz)
  const statusLabel = BOOKING_STATUS_TAG[b.booking.status].label
  return (
    <Card onPress={onPress} style={{ marginBottom: space.sm }}>
      <View style={{ gap: space.sm }}>
        <Row justify="space-between" align="center">
          <Txt variant="smallStrong">{`${shortDate(p.date)} · ${p.time}`}</Txt>
          <OwnerStatusBadge label={statusLabel} tone={bookingTone(b.booking.status)} />
        </Row>
        <Divider />
        <Row justify="space-between" align="center" gap={space.sm}>
          <View style={{ flex: 1, gap: space.xxs }}>
            <Txt variant="bodyStrong" numberOfLines={1}>{b.space.name}</Txt>
            <Txt variant="small" tone="secondary" numberOfLines={1}>{`${b.userDisplayName ?? "○○"} · ${b.booking.partySize}명`}</Txt>
          </View>
          <Txt variant="smallStrong">{won(b.booking.totalAmount)}</Txt>
        </Row>
        {b.displayStatus !== statusLabel ? <Txt variant="caption" tone="tertiary">{b.displayStatus}</Txt> : null}
      </View>
    </Card>
  )
}

/** 한 시간대의 확정 팀(1인 가격은 여러 팀)과 승인 대기 신청(신청 순서) → 예약 페이지에서 승인·거절 */
function PartiesSheet({ slot, tz, onClose }: { slot: OwnerSlotView | null; tz: string; onClose: () => void }) {
  const router = useRouter()
  const open = (bookingId: string) => {
    onClose()
    router.push({ pathname: "/booking/[id]", params: { id: bookingId } })
  }
  const reqs = slot?.requests ?? []
  const shared = slot?.pricingUnit === "PER_PERSON"
  return (
    <Sheet visible={!!slot} onClose={onClose} title={slot ? `${localTime(slot.startsAt, tz)} · 확정 ${slot.parties.length}팀${reqs.length ? ` · 신청 ${reqs.length}건` : ""}` : ""}>
      {slot ? (
        <>
          <Txt variant="small" tone="secondary" style={{ marginBottom: space.sm }}>
            {shared ? `정원 ${slot.capacity}명 중 ${slot.occupiedPartySize}명 확정 · 남은 ${slot.remainingCapacity}명 (1인 가격 · 여러 팀)` : `대관 · 한 팀만 확정할 수 있어요`}
          </Txt>
          {slot.parties.map((p) => (
            <ListRow key={p.bookingId} title={`${p.userDisplayName} · ${p.partySize}명`} subtitle={won(p.totalAmount)} right={<OwnerStatusBadge label={BOOKING_STATUS_TAG[p.status].label} tone={bookingTone(p.status)} />} chevron onPress={() => open(p.bookingId)} />
          ))}
          {reqs.length ? (
            <>
              <Txt variant="smallStrong" style={{ marginTop: space.md, marginBottom: space.xs }}>
                승인 대기 · 먼저 신청한 순서
              </Txt>
              {reqs.map((p, i) => (
                <ListRow
                  key={p.bookingId}
                  title={`${i + 1}. ${p.userDisplayName} · ${p.partySize}명`}
                  subtitle={`${won(p.totalAmount)}${shared && p.partySize > slot.remainingCapacity ? " · 남은 정원보다 많아요" : ""}`}
                  right={<OwnerStatusBadge label={BOOKING_STATUS_TAG[p.status].label} tone={bookingTone(p.status)} />}
                  chevron
                  onPress={() => open(p.bookingId)}
                />
              ))}
              <Txt variant="caption" tone="tertiary" style={{ marginTop: space.xs }}>
                {shared ? "승인하면 남은 정원보다 인원이 많은 신청은 자동으로 마감돼요." : "한 팀을 승인하면 나머지 신청은 자동으로 마감돼요."}
              </Txt>
            </>
          ) : null}
        </>
      ) : null}
    </Sheet>
  )
}
