// (D4) 일정 변경 시트: 같은 시설의 날짜별 빈 시간 → 같은 종목·같은 금액인 시간만 고를 수 있다(서버가 다시 확인).
// 금액이 다른 시간은 이유와 함께 비활성으로 보여 준다(차액 결제·환불은 아직 지원하지 않음).
import { useMemo, useRef, useState } from "react"
import { View } from "react-native"
import type { BookingDetail, Money, SlotListRes } from "@ownd/core/contract"
import { partyAmount } from "@ownd/core/client"
import { Button, Callout, Divider, EmptyState, ErrorState, LoadingState, Row, SLOT_AVAILABILITY_TAG, Sheet, StatusTag, Touchable, Txt, color, radius, space } from "@ownd/ui"
import { DateStrip } from "./DateStrip"
import { api, errorMessage, isUnreachable, newKey } from "../lib/api"
import { dateLabel, localDateOf, money, nextDates, timeHM } from "../lib/format"
import { useApi } from "../lib/useApi"

type SlotItem = SlotListRes["slots"][number]

export function RescheduleSheet({ open, onClose, detail, onDone }: { open: boolean; onClose: () => void; detail: BookingDetail; onDone: (d: BookingDetail) => void }) {
  const tz = detail.facility.timezone
  const dates = useMemo(() => nextDates(tz, 14), [tz])
  const [date, setDate] = useState(() => localDateOf(detail.booking.slotStartsAt, tz))
  const [slotId, setSlotId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const keys = useRef(new Map<string, string>())
  const slots = useApi(open ? () => api.getSlots(detail.booking.facilityId, date) : null, ["reschedule-slots", detail.booking.facilityId, date, open])
  const booked = detail.booking.facilityAmount
  const party = detail.booking.partySize

  const reasonOf = (s: SlotItem): string | null => {
    if (s.slotId === detail.booking.slotId) return "지금 예약"
    if (s.availability !== "AVAILABLE") return null
    if (s.capacity < party) return `최대 ${s.capacity}명`
    if (s.pricingUnit === "PER_PERSON" && s.remainingCapacity < party) return `남은 ${s.remainingCapacity}명`
    if (!s.currentPrice) return "가격 미정"
    const amount = partyAmount(s.currentPrice, s.pricingUnit, party)
    if (amount.amount !== booked.amount) return `금액 다름 · ${money(amount)}`
    return null
  }
  const list = slots.data?.date === date ? slots.data.slots : []
  const selected = list.find((s) => s.slotId === slotId) ?? null

  const submit = async () => {
    if (!selected?.currentPrice) return
    const k = `${selected.slotId}:${selected.currentPrice.amount}`
    const key = keys.current.get(k) ?? newKey()
    keys.current.set(k, key)
    setBusy(true)
    setError(null)
    try {
      const res = await api.rescheduleBooking(detail.booking.bookingId, { toSlotId: selected.slotId, expectedPrice: selected.currentPrice as Money, idempotencyKey: key })
      keys.current.delete(k)
      onDone(res)
      onClose()
    } catch (e) {
      if (!isUnreachable(e)) keys.current.delete(k)
      setError(errorMessage(e))
      setSlotId(null)
      slots.reload()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet
      visible={open}
      onClose={onClose}
      title="일정 변경"
      footer={<Button full label={selected ? `${dateLabel(selected.startsAt, tz)} ${timeHM(selected.startsAt, tz)}로 변경` : "바꿀 시간을 선택해주세요"} busy={busy} disabled={!selected} onPress={() => void submit()} />}
    >
      <Txt variant="small" tone="secondary">
        {`같은 시설·같은 금액(${money(booked)})인 시간으로만 바꿀 수 있어요. 결제는 그대로 유지돼요.${detail.reschedule.deadline ? `\n변경 가능 기한: ${dateLabel(detail.reschedule.deadline, tz)} ${timeHM(detail.reschedule.deadline, tz)}` : ""}`}
      </Txt>
      <DateStrip
        dates={dates}
        value={date}
        onChange={(d) => {
          setDate(d)
          setSlotId(null)
        }}
      />
      {slots.loading && !list.length ? (
        <LoadingState />
      ) : slots.error ? (
        <ErrorState offline={isUnreachable(slots.error)} message={errorMessage(slots.error)} onRetry={slots.reload} />
      ) : list.length === 0 ? (
        <EmptyState emoji="📅" title="이 날은 열린 시간이 없어요" description="다른 날짜를 선택해주세요." />
      ) : (
        <View>
          {list.map((s, i) => {
            const why = reasonOf(s)
            const ok = s.availability === "AVAILABLE" && !why
            const on = s.slotId === slotId
            return (
              <View key={s.slotId}>
                {i > 0 ? <Divider /> : null}
                <Touchable
                  onPress={() => ok && setSlotId(s.slotId)}
                  disabled={!ok}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on, disabled: !ok }}
                  style={{ minHeight: 44, paddingVertical: space.xs, paddingHorizontal: space.sm, marginHorizontal: -space.sm, borderRadius: radius.block, flexDirection: "row", alignItems: "center", gap: space.md, backgroundColor: on ? color.accentSoft : "transparent" }}
                >
                  <Txt variant="bodyStrong" color={on ? color.accent : ok ? color.text : color.textTertiary} style={{ width: 56, fontSize: 15 }}>
                    {timeHM(s.startsAt, tz)}
                  </Txt>
                  <Txt variant="small" tone="secondary" style={{ flex: 1 }} numberOfLines={1}>
                    {why ?? `${s.spaceName} · ${money(partyAmount(s.currentPrice!, s.pricingUnit, party))}`}
                  </Txt>
                  {why ? null : <StatusTag map={SLOT_AVAILABILITY_TAG} value={s.availability} />}
                </Touchable>
              </View>
            )
          })}
        </View>
      )}
      {error ? (
        <Callout emoji="⚠️" tone="red" style={{ marginTop: space.sm }}>
          {error}
        </Callout>
      ) : null}
      <Row style={{ marginTop: space.sm }}>
        <Txt variant="caption" tone="tertiary">
          금액이 다른 시간으로 바꾸려면 취소 후 다시 예약하거나 시설에 문의해주세요.
        </Txt>
      </Row>
    </Sheet>
  )
}
