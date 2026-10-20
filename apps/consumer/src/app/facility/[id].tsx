// 시설 상세: 커버 사진 → 겹친 종목 이모지 → 제목 → 속성표 → 취소 규정 콜아웃 → 날짜 칩 + 시간 행(서버 가용성 태그)
// → 공간 토글 → 후기(피드 아이템 재사용) → 항목별 경험(개발용 판단 배너) · 하단 고정 예약 바.
// 검색에서 왔으면 x(실행)/c(후보)를 이벤트·예약 출처로 이어 붙인다.
import { useEffect, useMemo, useRef, useState } from "react"
import { Image, ScrollView, View } from "react-native"
import { router, useLocalSearchParams } from "expo-router"
import { Bookmark, BookmarkCheck, Building2, CalendarClock, Car, ChevronLeft, MapPin, MessageCircle, Minus, Plus, Star, Trophy, Users, Wrench } from "lucide-react-native"
import type { BookingChannel, Money, SlotListRes } from "@ownd/core/contract"
import { AMENITY_LABELS, REVIEW_ASPECT_LABELS, sportLabel } from "@ownd/core/contract"
import {
  Banner, Button, Callout, Chip, Divider, EmptyState, ErrorState, IconButton, LoadingState, PAGE_PADDING, Property, PropertyList, Row, SLOT_AVAILABILITY_TAG, Screen, Section, StatusTag, Tag,
  Toggle, TopBar, Touchable, Txt, color, radius, space, useToast, type NotionColor,
} from "@ownd/ui"
import { track } from "../../analytics/queue"
import { DateStrip } from "../../components/DateStrip"
import { FeedItemView } from "../../components/FeedItemView"
import { ratingLabel } from "../../components/FacilityRow"
import { param } from "../../components/nav"
import { StateSheet, type StateSheetKind } from "../../components/StateSheet"
import { partyAmount } from "@ownd/core/client"
import { api, errorCode, errorDetails, errorMessage, isUnreachable, media, newKey } from "../../lib/api"
import { dateLabel, localDateOf, money, nextDates, timeHM, weekdayLabel, weekdayOf } from "../../lib/format"
import { sportEmoji } from "../../lib/labels"
import { useApi } from "../../lib/useApi"
import { useBookingFlow } from "../../lib/bookingFlow"
import { findCondition, useSearch } from "../../search/SearchContext"

type SlotItem = SlotListRes["slots"][number]
const AMENITY_TONE: NotionColor[] = ["blue", "green", "yellow", "purple", "orange", "pink", "brown", "gray"]

export default function FacilityDetail() {
  const p = useLocalSearchParams<{ id: string; x?: string; c?: string; ch?: string }>()
  const id = param(p.id) ?? ""
  const executionId = param(p.x)
  const candidateId = param(p.c)
  const channel = (param(p.ch) as BookingChannel | null) ?? (executionId ? "SEARCH" : "DIRECT")
  const toast = useToast()
  const flow = useBookingFlow()
  const search = useSearch()
  const detail = useApi(() => api.getFacility(id), ["facility", id])
  const reviews = useApi(() => api.facilityReviews(id), ["facility-reviews", id])
  const saved = useApi(() => api.savedFacilities(), ["saved"])
  const tz = detail.data?.facility.timezone ?? "Asia/Seoul"
  const dates = useMemo(() => nextDates(tz, 14), [tz])
  const candidate = search.execution?.candidates.find((c) => c.candidateId === candidateId)
  const [date, setDate] = useState<string>(() => (candidate ? localDateOf(candidate.representativeSlot.startsAt, tz) : nextDates(tz, 1)[0]))
  const [slotId, setSlotId] = useState<string | null>(candidate?.slotId ?? null)
  const partyCond = findCondition(search.conditions, "party_size")?.version.payload.value
  const [party, setParty] = useState<number>(typeof partyCond === "number" ? partyCond : 2)
  const slots = useApi(() => api.getSlots(id, date), ["slots", id, date])
  const [spaceId, setSpaceId] = useState<string | null>(candidate?.spaceId ?? null)
  const [busy, setBusy] = useState(false)
  const [sheet, setSheet] = useState<{ kind: StateSheetKind; message?: string; newPrice?: Money } | null>(null)
  const keys = useRef(new Map<string, string>())
  const isSaved = !!saved.data?.items.some((f) => f.facilityId === id)

  // facility_viewed: 상세 진입 1회
  const viewed = useRef(false)
  useEffect(() => {
    if (!detail.data || viewed.current) return
    viewed.current = true
    track("facility_viewed", { executionId, candidateId, facilityId: id, props: { channel } })
  }, [detail.data, executionId, candidateId, id, channel])

  // slot_viewed: 날짜별 슬롯 목록 표시(이 화면 방문 중 날짜당 1회)
  const viewedDates = useRef(new Set<string>())
  useEffect(() => {
    if (!slots.data || slots.data.date !== date || viewedDates.current.has(date)) return
    viewedDates.current.add(date)
    track("slot_viewed", { executionId, candidateId, facilityId: id, props: { date, slotCount: slots.data.slots.length } })
  }, [slots.data, date, executionId, candidateId, id])

  // 동기화로 다시 받은 슬롯이 더는 예약 가능하지 않으면 선택을 해제한다(렌더 중 상태 조정) — 안내 토스트는 효과에서
  const picked = slots.data?.slots.find((s) => s.slotId === slotId) ?? null
  const [lostSlot, setLostSlot] = useState<{ startsAt: string; availability: SlotItem["availability"] } | null>(null)
  if (picked && picked.availability !== "AVAILABLE") {
    setLostSlot({ startsAt: picked.startsAt, availability: picked.availability })
    setSlotId(null)
  }
  const selected = picked && picked.availability === "AVAILABLE" ? picked : null
  useEffect(() => {
    if (!lostSlot) return
    toast(`선택한 ${timeHM(lostSlot.startsAt, tz)} 시간이 ‘${SLOT_AVAILABILITY_TAG[lostSlot.availability].label}’ 상태가 됐어요`)
  }, [lostSlot, toast, tz])

  const pick = (s: SlotItem) => {
    if (s.availability !== "AVAILABLE") return
    setSlotId(s.slotId)
    // 1인 가격 슬롯은 남은 인원까지(여러 팀이 정원을 나눠 씀), 1회 대관 슬롯은 정원까지
    const limit = s.pricingUnit === "PER_PERSON" ? s.remainingCapacity : s.capacity
    if (party > limit) setParty(Math.max(1, limit))
    track("slot_selected", { executionId, candidateId, facilityId: id, spaceId: s.spaceId, slotId: s.slotId, props: { date, price: s.currentPrice?.amount ?? null } })
  }

  const toggleSave = async () => {
    try {
      const r = isSaved ? await api.unsaveFacility(id) : await api.saveFacility(id)
      saved.reload()
      toast(r.saved ? "저장한 장소에 추가했어요" : "저장을 취소했어요")
    } catch (e) {
      toast(errorMessage(e))
    }
  }

  const book = async (expected: Money) => {
    if (!selected) return
    // 같은 슬롯·인원·가격의 재시도(네트워크 오류 등)는 같은 멱등키 → 서버가 기존 예약을 돌려준다
    const k = `${selected.slotId}:${party}:${expected.amount}`
    const key = keys.current.get(k) ?? newKey()
    keys.current.set(k, key)
    setBusy(true)
    try {
      const res = await api.createBooking({ slotId: selected.slotId, partySize: party, expectedPrice: expected, sourceExecutionId: executionId, sourceCandidateId: candidateId, channel, idempotencyKey: key })
      keys.current.delete(k)
      if (res.booking.status === "PENDING_PAYMENT") router.push({ pathname: "/checkout/[bookingId]", params: { bookingId: res.booking.bookingId } })
      else {
        // 승인제: 결제 없이 신청 완료 → 예약 화면에서 승인 대기 상태를 본다
        toast("예약을 신청했어요. 사장님이 승인하면 확정돼요.")
        router.push({ pathname: "/booking/[id]", params: { id: res.booking.bookingId } })
      }
    } catch (e) {
      const code = errorCode(e)
      if (code === "SLOT_UNAVAILABLE" || code === "DUPLICATE_BOOKING") {
        keys.current.delete(k)
        setSheet({ kind: "booking-error", message: errorMessage(e) })
        setSlotId(null)
        slots.reload()
      } else if (code === "PRICE_CHANGED") {
        keys.current.delete(k)
        const cur = errorDetails(e)?.currentPrice as Money | undefined
        setSheet({ kind: "price-changed", message: errorMessage(e), newPrice: cur })
        slots.reload()
      } else if (code === "NETWORK") {
        setSheet({ kind: "network-error", message: errorMessage(e) })
      } else {
        keys.current.delete(k)
        setSheet({ kind: "generic", message: errorMessage(e) })
      }
    } finally {
      setBusy(false)
    }
  }

  const back = () => (router.canGoBack() ? router.back() : router.replace("/"))
  const header = (
    <TopBar
      onBack={back}
      backIcon={ChevronLeft}
      title={detail.data?.facility.name}
      right={<IconButton icon={isSaved ? BookmarkCheck : Bookmark} label={isSaved ? "저장 취소" : "저장"} onPress={() => void toggleSave()} />}
    />
  )

  if (detail.loading)
    return (
      <Screen header={header}>
        <LoadingState />
      </Screen>
    )
  if (detail.error || !detail.data)
    return (
      <Screen header={header}>
        <ErrorState offline={isUnreachable(detail.error)} message={errorMessage(detail.error)} onRetry={detail.reload} />
      </Screen>
    )

  const { facility, imageUrls, spaces, cancellationPolicy, ratingAvg, reviewCount, aspectSummary } = detail.data
  const external = !!facility.externalBookingUrl
  const cover = media(imageUrls[0])
  const hours = facility.operatingHours[String(weekdayOf(date)) as keyof typeof facility.operatingHours]
  const all = slots.data?.date === date ? slots.data.slots : []
  const spaceIds = [...new Set(all.map((s) => s.spaceId))]
  const multiSpace = spaceIds.length > 1
  // 공간이 여러 개면 한 공간씩 본다(예: "하드코트 A · 4명")
  const shownSpace = multiSpace ? (spaceId && spaceIds.includes(spaceId) ? spaceId : spaceIds[0]) : (spaceIds[0] ?? null)
  const list = multiSpace ? all.filter((s) => s.spaceId === shownSpace) : all
  const shownSpaceName = all.find((s) => s.spaceId === shownSpace)?.spaceName
  const availableCount = list.filter((s) => s.availability === "AVAILABLE").length
  const distance = candidate?.distanceKm ?? null
  const maxParty = selected ? Math.max(1, selected.pricingUnit === "PER_PERSON" ? selected.remainingCapacity : selected.capacity) : Math.max(1, ...spaces.map((s) => s.capacity))
  const devJudge = aspectSummary.some((a) => a.isDevelopmentJudge)
  const nextDate = () => {
    const i = dates.indexOf(date)
    if (i < dates.length - 1) {
      setDate(dates[i + 1])
      setSlotId(null)
    }
  }

  const footer = external ? null : (
    <Row gap={space.sm} style={{ paddingHorizontal: PAGE_PADDING, paddingTop: space.md }}>
      <View style={{ flex: 1 }}>
        <Txt variant="small" tone="secondary">
          {selected ? `${dateLabel(selected.startsAt, tz)} ${timeHM(selected.startsAt, tz)} · ${party}명` : "시간을 선택해주세요"}
        </Txt>
        <Txt variant="bodyStrong">{selected?.currentPrice ? money(partyAmount(selected.currentPrice, selected.pricingUnit, party)) : "—"}</Txt>
        {selected?.currentPrice && selected.pricingUnit === "PER_PERSON" ? (
          <Txt variant="caption" tone="tertiary">{`1인 ${money(selected.currentPrice)} × ${party}명`}</Txt>
        ) : null}
        {flow === "approval" ? <Txt variant="caption" tone="tertiary">사장님 승인 후 확정 · 결제는 현장에서</Txt> : null}
      </View>
      <Button label={flow === "approval" ? "예약 신청" : "예약하기"} busy={busy} disabled={!selected || !selected.currentPrice} onPress={() => selected?.currentPrice && void book(selected.currentPrice)} />
    </Row>
  )

  return (
    <Screen header={header} footer={footer} onRefresh={() => (detail.refresh(), slots.refresh(), reviews.refresh())} refreshing={detail.refreshing}>
      {cover ? <Image source={{ uri: cover }} accessibilityLabel={`${facility.name} 전경`} style={{ height: 132, marginHorizontal: -PAGE_PADDING, marginTop: -space.lg, backgroundColor: color.bgSubtle }} /> : null}
      <Txt style={{ fontSize: 40, lineHeight: 48, marginTop: cover ? -26 : 0 }}>{sportEmoji(facility.sports)}</Txt>
      <Txt variant="pageTitle" style={{ marginTop: space.xs }}>
        {facility.name}
      </Txt>
      {executionId ? (
        <Txt variant="caption" tone="tertiary" style={{ marginTop: space.xs }}>
          검색 결과에서 왔어요{candidate ? ` · 추천 ${candidate.rank}위 · 검색 당시 ${money(candidate.displayPrice)}` : ""}
        </Txt>
      ) : null}
      <PropertyList style={{ marginTop: space.md }}>
        <Property icon={MapPin} label="지역">{`${facility.regionLabel}${distance !== null ? ` · ${distance.toFixed(1)}km` : ""}`}</Property>
        <Property icon={Trophy} label="종목">{facility.sports.map(sportLabel).join(" · ")}</Property>
        <Property icon={Building2} label="유형">
          <Tag label={facility.ownership === "PUBLIC" ? "공공시설" : "민간시설"} tone="gray" />
        </Property>
        <Property icon={Star} label="평점">
          <Txt variant="small" tone={reviewCount ? "default" : "tertiary"}>
            {ratingLabel(ratingAvg, reviewCount)}
          </Txt>
        </Property>
        {facility.amenities.length ? (
          <Property icon={Wrench} label="설비">
            <Row wrap gap={space.xs}>
              {facility.amenities.map((a, i) => (
                <Tag key={a} label={AMENITY_LABELS[a]} tone={AMENITY_TONE[i % AMENITY_TONE.length]} />
              ))}
            </Row>
          </Property>
        ) : null}
        {facility.parkingInfo ? <Property icon={Car} label="주차">{facility.parkingInfo}</Property> : null}
        <Property icon={CalendarClock} label="운영 시간">{hours ? `${weekdayLabel(date)}요일 ${hours.open} – ${hours.close}` : `${weekdayLabel(date)}요일 휴무`}</Property>
      </PropertyList>

      {external ? (
        <Callout emoji="🔗" tone="blue" title="외부 예약 시설">
          {`공공 예약 사이트에서 예약해요. 오운디는 이 시설의 시간·결제를 다루지 않아요.\n${facility.externalBookingUrl}`}
        </Callout>
      ) : (
        <Callout emoji="💡" title={flow === "approval" ? "이용·결제·취소 안내" : `취소 규정 v${cancellationPolicy.version}`}>
          {flow === "approval"
            ? `${cancellationPolicy.description}\n앱에서는 결제하지 않아요. 사장님이 승인하면 예약이 확정되고, 이용 30분 전까지 앱에서 취소할 수 있어요.`
            : `${cancellationPolicy.description}${cancellationPolicy.rules.length ? `\n${cancellationPolicy.rules.map((r) => `이용 ${r.hoursBeforeStart}시간 전까지 ${Math.round(r.refundRate * 100)}% 환불`).join(" · ")}` : ""}`}
        </Callout>
      )}

      <Button
        kind="secondary"
        size="sm"
        icon={MessageCircle}
        label="시설에 문의하기"
        onPress={() => router.push({ pathname: "/inquiry/new", params: { facilityId: id } })}
        style={{ alignSelf: "flex-start", marginTop: space.sm }}
      />

      {!external ? (
        <Section title="예약 가능한 시간" caption={shownSpaceName ? `${shownSpaceName} · ${party}명` : undefined} style={{ marginTop: space.xl }}>
          <DateStrip
            dates={dates}
            value={date}
            onChange={(d) => {
              setDate(d)
              setSlotId(null)
            }}
          />
          <Property icon={Users} label="인원">
            <Row gap={space.sm}>
              <Touchable onPress={() => setParty((n) => Math.max(1, n - 1))} accessibilityLabel="인원 줄이기" style={{ width: 32, height: 32, borderRadius: radius.control, borderWidth: 1, borderColor: color.borderStrong, alignItems: "center", justifyContent: "center" }}>
                <Minus size={14} color={color.text} />
              </Touchable>
              <Txt variant="smallStrong">{party}명</Txt>
              <Touchable onPress={() => setParty((n) => Math.min(maxParty, n + 1))} accessibilityLabel="인원 늘리기" style={{ width: 32, height: 32, borderRadius: radius.control, borderWidth: 1, borderColor: color.borderStrong, alignItems: "center", justifyContent: "center" }}>
                <Plus size={14} color={color.text} />
              </Touchable>
              <Txt variant="caption" tone="tertiary">최대 {maxParty}명</Txt>
            </Row>
          </Property>
          {multiSpace ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -PAGE_PADDING, marginBottom: space.xs }} contentContainerStyle={{ gap: space.xs + 2, paddingHorizontal: PAGE_PADDING }}>
              {spaceIds.map((sid) => (
                <Chip key={sid} label={all.find((x) => x.spaceId === sid)?.spaceName ?? sid} selected={sid === shownSpace} onPress={() => setSpaceId(sid)} />
              ))}
            </ScrollView>
          ) : null}
          {slots.loading && !list.length ? (
            <LoadingState />
          ) : slots.error ? (
            <ErrorState offline={isUnreachable(slots.error)} message={errorMessage(slots.error)} onRetry={slots.reload} />
          ) : list.length === 0 ? (
            <EmptyState emoji="📅" title="이 날은 열린 시간이 없어요" description="다른 날짜를 선택해주세요." action={{ label: "다음 날 보기", onPress: nextDate }} />
          ) : (
            <View>
              {availableCount === 0 ? <Callout emoji="⛔" tone="red" style={{ marginVertical: space.sm }}>이 날은 예약이 모두 마감됐어요. 다른 날짜를 선택해주세요.</Callout> : null}
              {list.map((s, i) => {
                const ok = s.availability === "AVAILABLE"
                const on = s.slotId === slotId
                return (
                  <View key={s.slotId}>
                    {i > 0 ? <Divider /> : null}
                    <Touchable
                      onPress={() => pick(s)}
                      disabled={!ok}
                      accessibilityRole="button"
                      accessibilityState={{ selected: on, disabled: !ok }}
                      style={{ minHeight: 44, paddingVertical: space.xs, paddingHorizontal: space.sm, marginHorizontal: -space.sm, borderRadius: radius.block, flexDirection: "row", alignItems: "center", gap: space.md, backgroundColor: on ? color.accentSoft : "transparent" }}
                    >
                      <Txt variant="bodyStrong" color={on ? color.accent : ok ? color.text : color.textTertiary} style={{ width: 64, fontSize: 15 }}>
                        {timeHM(s.startsAt, tz)}
                      </Txt>
                      <Txt variant="small" tone="secondary" style={{ flex: 1 }} numberOfLines={1}>
                        {s.currentPrice ? `${money(s.currentPrice)}${s.pricingUnit === "PER_PERSON" ? ` / 1인${ok ? ` · 남은 ${s.remainingCapacity}명` : ""}` : ""}` : "가격 미정"}
                      </Txt>
                      <StatusTag map={SLOT_AVAILABILITY_TAG} value={s.availability} />
                    </Touchable>
                  </View>
                )
              })}
            </View>
          )}
        </Section>
      ) : null}

      <Section title="공간">
        <Toggle title={`공간 ${spaces.filter((s) => s.status === "ACTIVE").length}곳`}>
          {spaces
            .filter((s) => s.status === "ACTIVE")
            .map((s) => (
              <View key={s.spaceId} style={{ paddingVertical: space.xs }}>
                <Txt variant="smallStrong">{s.name}</Txt>
                <Txt variant="caption" tone="secondary">
                  {sportLabel(s.sport)} · {s.indoor ? "실내" : "실외"} · 최대 {s.capacity}명
                  {Object.keys(s.attributes).length ? ` · ${Object.entries(s.attributes).map(([k, v]) => `${k}: ${String(v)}`).join(" · ")}` : ""}
                </Txt>
              </View>
            ))}
        </Toggle>
      </Section>

      <Section title={`후기${reviewCount ? ` ${reviewCount}` : ""}`} caption="예약하고 이용을 마친 사람만 남길 수 있어요">
        {reviews.loading ? (
          <LoadingState />
        ) : reviews.error ? (
          <ErrorState offline={isUnreachable(reviews.error)} message={errorMessage(reviews.error)} onRetry={reviews.reload} />
        ) : !reviews.data?.items.length ? (
          <EmptyState emoji="✍️" title="아직 후기가 없어요" description="이용을 마친 분이 첫 후기를 남기면 여기에 보여요." />
        ) : (
          reviews.data.items.slice(0, 5).map((r, i) => (
            <View key={r.review.reviewId}>
              {i > 0 ? <Divider /> : null}
              <FeedItemView item={r} hideFacility />
            </View>
          ))
        )}
      </Section>

      {aspectSummary.length ? (
        <Section title="항목별 경험" caption="후기 본문에서 항목별 긍정·부정을 판단한 집계예요">
          {devJudge ? (
            <View style={{ marginHorizontal: -PAGE_PADDING, marginBottom: space.sm }}>
              <Banner text="개발용 판단기 결과 · 실제 Jev 판단이 아니에요" />
            </View>
          ) : null}
          {aspectSummary.map((a) => (
            <Property key={a.aspect} label={REVIEW_ASPECT_LABELS[a.aspect] ?? a.aspect}>
              {a.sample < 5 ? <Txt variant="small" tone="tertiary">{`데이터 부족 · 표본 ${a.sample}건`}</Txt> : `긍정 ${a.positive} · 부정 ${a.negative} · 복합 ${a.mixed} / ${a.sample}건`}
            </Property>
          ))}
        </Section>
      ) : null}

      <StateSheet
        kind={sheet?.kind ?? "generic"}
        open={!!sheet}
        message={sheet?.message}
        onClose={() => setSheet(null)}
        extra={
          sheet?.kind === "price-changed" && sheet.newPrice ? (
            <Property label="현재 가격">
              <Txt variant="smallStrong">
                {selected?.currentPrice && selected.currentPrice.amount !== sheet.newPrice.amount ? `${money(selected.currentPrice)} → ` : ""}
                {money(sheet.newPrice)}
              </Txt>
            </Property>
          ) : undefined
        }
        primaryLabel={sheet?.kind === "price-changed" && sheet.newPrice ? `${money(sheet.newPrice)}로 예약하기` : sheet?.kind === "booking-error" ? "다른 시간 선택하기" : undefined}
        secondaryLabel={sheet?.kind === "price-changed" ? "다른 시간 선택하기" : undefined}
        onSecondary={() => {
          setSheet(null)
          setSlotId(null)
        }}
        onPrimary={() => {
          const s = sheet
          setSheet(null)
          if (s?.kind === "price-changed" && s.newPrice) void book(s.newPrice)
          else if (s?.kind === "network-error" && selected?.currentPrice) void book(selected.currentPrice)
        }}
      />
    </Screen>
  )
}
