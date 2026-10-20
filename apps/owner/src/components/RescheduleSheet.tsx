// (D4) 사장님 일정 변경: 시작 전 확정 예약을 같은 시설·같은 종목·같은 금액의 빈 시간으로 옮긴다(서버가 다시 확인).
// 금액이 다른 시간은 비활성 + 이유. 사유는 이용자 예약 화면의 변경 이력에 보인다.
import { useMemo, useRef, useState } from "react"
import { ScrollView, View } from "react-native"
import type { BookingDetail } from "@ownd/core/contract"
import { partyAmount } from "@ownd/core/client"
import { Button, Callout, Chip, Divider, ErrorState, LoadingState, PAGE_PADDING, SLOT_AVAILABILITY_TAG, Sheet, StatusTag, TextField, Touchable, Txt, color, radius, space } from "@ownd/ui"
import { api, errorMessage, isUnreachable, newKey } from "../lib/api"
import { OwnerEmptyState } from "./OwnerInlineContent"
import { addDays, chipDate, localParts, todayIn, won } from "../lib/format"
import { useApi } from "../lib/useApi"

export function RescheduleSheet({ visible, d, onClose, onDone }: { visible: boolean; d: BookingDetail; onClose: () => void; onDone: () => void }) {
  const tz = d.facility.timezone
  const today = todayIn(tz)
  const dates = useMemo(() => Array.from({ length: 21 }, (_, i) => addDays(today, i)), [today])
  const [date, setDate] = useState(() => localParts(d.booking.slotStartsAt, tz).date)
  const [slotId, setSlotId] = useState<string | null>(null)
  const [reason, setReason] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const keys = useRef(new Map<string, string>())
  const q = useApi(visible ? () => api.owner.slots(d.booking.facilityId, { from: date, to: date }) : null, ["owner-reschedule-slots", d.booking.facilityId, date, visible])
  const party = d.booking.partySize
  const booked = d.booking.facilityAmount
  const list = (q.data?.items ?? []).filter((s) => s.slotId !== d.booking.slotId)
  const why = (s: (typeof list)[number]): string | null => {
    if (s.availability !== "AVAILABLE") return null
    if (s.capacity < party) return `최대 ${s.capacity}명`
    if (s.pricingUnit === "PER_PERSON" && s.remainingCapacity < party) return `남은 ${s.remainingCapacity}명`
    if (!s.currentPrice) return "가격 미정"
    const a = partyAmount(s.currentPrice, s.pricingUnit, party)
    return a.amount === booked.amount ? null : `금액 다름 · ${won(a)}`
  }
  const selected = list.find((s) => s.slotId === slotId) ?? null
  const submit = async () => {
    if (!selected?.currentPrice) return
    const k = `${selected.slotId}:${selected.currentPrice.amount}`
    const key = keys.current.get(k) ?? newKey()
    keys.current.set(k, key)
    setBusy(true)
    setError(null)
    try {
      await api.owner.rescheduleBooking(d.booking.bookingId, { toSlotId: selected.slotId, expectedPrice: selected.currentPrice, reason: reason.trim() || undefined, idempotencyKey: key })
      keys.current.delete(k)
      onDone()
      onClose()
    } catch (e) {
      if (!isUnreachable(e)) keys.current.delete(k)
      setError(errorMessage(e))
      setSlotId(null)
      q.reload()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="일정 변경"
      footer={<Button full label={selected ? `${localParts(selected.startsAt, tz).time} ${selected.spaceName}로 변경` : "바꿀 시간을 선택해주세요"} busy={busy} disabled={!selected} onPress={() => void submit()} />}
    >
      <Txt variant="small" tone="secondary">{`같은 종목·같은 금액(${won(booked)}, ${party}명)인 빈 시간으로만 옮길 수 있어요. 결제·환불은 그대로예요.`}</Txt>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -PAGE_PADDING, marginVertical: space.sm }} contentContainerStyle={{ gap: space.xs + 2, paddingHorizontal: PAGE_PADDING }}>
        {dates.map((x) => (
          <Chip
            key={x}
            label={chipDate(x)}
            selected={x === date}
            onPress={() => {
              setDate(x)
              setSlotId(null)
            }}
          />
        ))}
      </ScrollView>
      {q.loading && !q.data ? (
        <LoadingState />
      ) : q.error ? (
        <ErrorState offline={isUnreachable(q.error)} message={errorMessage(q.error)} onRetry={q.reload} />
      ) : list.length === 0 ? (
        <OwnerEmptyState emoji="📅" title="이 날은 다른 시간이 없어요" />
      ) : (
        <View>
          {list.map((s, i) => {
            const w = why(s)
            const ok = s.availability === "AVAILABLE" && !w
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
                    {localParts(s.startsAt, tz).time}
                  </Txt>
                  <Txt variant="small" tone="secondary" style={{ flex: 1 }} numberOfLines={1}>
                    {w ?? `${s.spaceName}${s.currentPrice ? ` · ${won(partyAmount(s.currentPrice, s.pricingUnit, party))}` : ""}`}
                  </Txt>
                  {w ? null : <StatusTag map={SLOT_AVAILABILITY_TAG} value={s.availability} />}
                </Touchable>
              </View>
            )
          })}
        </View>
      )}
      <View style={{ marginTop: space.md }}>
        <TextField label="변경 사유(이용자에게 보여요)" value={reason} onChangeText={setReason} maxLength={200} placeholder="예: 코트 보수로 옆 코트로 옮겨요" />
      </View>
      {error ? (
        <Callout emoji="⚠️" tone="red">
          {error}
        </Callout>
      ) : null}
    </Sheet>
  )
}
