// 예약 페이지: 속성표(상태·결제·이용 태그는 ui 매핑) → 안내 콜아웃 → 결제·환불 이력 토글 → 취소 시트(서버 환불 예정액) → 이용 완료 시 "후기 쓰기".
// 결제 확정·환불·이용 완료는 앱이 만들지 않는다. 서버 상태를 표시하고 요청(취소)만 보낸다.
import { useState } from "react"
import { View } from "react-native"
import { router, useLocalSearchParams } from "expo-router"
import { CalendarClock, CalendarDays, ChevronLeft, CircleDot, Clock3, CreditCard, Hash, LayoutGrid, MapPin, MessageCircle, Receipt, Users, Wallet } from "lucide-react-native"
import {
  BOOKING_STATUS_TAG, Button, Callout, Divider, ErrorState, ListRow, LoadingState, OptionList, PAGE_PADDING, PAYMENT_STATUS_TAG, Property, PropertyList, REFUND_STATUS_TAG, REVIEW_STATUS_TAG, Row, Screen, Section, Sheet, StatusTag, Toggle, TopBar, Txt,
  USAGE_STATUS_TAG, space, useToast,
} from "@ownd/ui"
import { openFacility, param } from "../../components/nav"
import { RescheduleSheet } from "../../components/RescheduleSheet"
import { Stars } from "../../components/Stars"
import { api, errorMessage, isUnreachable, newKey } from "../../lib/api"
import { dateLabel, dateTimeLabel, durationLabel, money, timeHM } from "../../lib/format"
import { CHANNEL_LABEL, sportEmoji } from "../../lib/labels"
import { useApi } from "../../lib/useApi"

const REASONS = [
  { value: "일정이 바뀌었어요", label: "일정이 바뀌었어요" },
  { value: "다른 시설을 이용할게요", label: "다른 시설을 이용할게요" },
  { value: "인원이 모이지 않았어요", label: "인원이 모이지 않았어요" },
  { value: "기타", label: "기타" },
]

export default function BookingPage() {
  const p = useLocalSearchParams<{ id: string }>()
  const id = param(p.id) ?? ""
  const toast = useToast()
  const b = useApi(() => api.getBooking(id), ["booking", id])
  const [cancelOpen, setCancelOpen] = useState(false)
  const [moveOpen, setMoveOpen] = useState(false)
  const [reason, setReason] = useState(REASONS[0].value)
  const [busy, setBusy] = useState(false)
  const [cancelError, setCancelError] = useState<string | null>(null)
  const header = <TopBar onBack={() => (router.canGoBack() ? router.back() : router.replace("/bookings"))} backIcon={ChevronLeft} title="예약" />
  const d = b.data
  if (!d)
    return <Screen header={header}>{b.error ? <ErrorState offline={isUnreachable(b.error)} message={errorMessage(b.error)} onRetry={b.reload} /> : <LoadingState />}</Screen>

  const tz = d.facility.timezone
  const st = d.booking.status
  const latest = d.payments.length ? d.payments[d.payments.length - 1] : null
  const canReview = st === "COMPLETED" && d.usage?.status === "COMPLETED" && !d.review
  // 승인제(앱 결제 없음): 결제 기록이 없는 예약. 금액은 현장에서 시설 안내대로
  const paymentless = d.payments.length === 0 && st !== "PENDING_PAYMENT"
  const canCancel = (st === "CONFIRMED" || st === "PENDING_PAYMENT" || st === "REQUESTED") && !!d.cancelQuote
  const refunded = d.refunds.filter((r) => r.status === "SUCCEEDED").reduce((s, r) => s + r.amount.amount, 0)

  const cancel = async () => {
    setBusy(true)
    setCancelError(null)
    try {
      const res = await api.cancelBooking(id, reason, newKey())
      b.setData(() => res)
      setCancelOpen(false)
      toast(st === "REQUESTED" ? "예약 신청을 취소했어요" : `예약을 취소했어요 · ${res.displayStatus}`)
    } catch (e) {
      setCancelError(errorMessage(e))
      b.reload()
    } finally {
      setBusy(false)
    }
  }

  const footer = canReview ? (
    <View style={{ paddingHorizontal: PAGE_PADDING, paddingTop: space.md }}>
      <Button full label="후기 쓰기" onPress={() => router.push({ pathname: "/review/[bookingId]", params: { bookingId: id } })} />
    </View>
  ) : st === "PENDING_PAYMENT" ? (
    <View style={{ paddingHorizontal: PAGE_PADDING, paddingTop: space.md }}>
      <Button full label="결제 계속하기" onPress={() => router.push({ pathname: "/checkout/[bookingId]", params: { bookingId: id } })} />
    </View>
  ) : null

  return (
    <Screen header={header} footer={footer} onRefresh={b.refresh} refreshing={b.refreshing}>
      <Txt style={{ fontSize: 40, lineHeight: 48 }}>{sportEmoji(d.space.sport)}</Txt>
      <Txt variant="pageTitle" style={{ marginTop: space.xs }}>
        {d.facility.name}
      </Txt>
      <Txt variant="small" tone="secondary" style={{ marginTop: space.xs }}>
        {d.displayStatus}
      </Txt>
      <PropertyList style={{ marginTop: space.md }}>
        <Property icon={CircleDot} label="예약 상태">
          <StatusTag map={BOOKING_STATUS_TAG} value={st} />
        </Property>
        {latest ? (
          <Property icon={CreditCard} label="결제">
            <StatusTag map={PAYMENT_STATUS_TAG} value={latest.status} />
          </Property>
        ) : null}
        {d.usage ? (
          <Property icon={CircleDot} label="이용">
            <StatusTag map={USAGE_STATUS_TAG} value={d.usage.status} />
          </Property>
        ) : null}
        <Property icon={CalendarDays} label="날짜">{dateLabel(d.booking.slotStartsAt, tz)}</Property>
        <Property icon={Clock3} label="시간">{`${timeHM(d.booking.slotStartsAt, tz)} – ${timeHM(d.booking.slotEndsAt, tz)} (${durationLabel(d.booking.slotStartsAt, d.booking.slotEndsAt)})`}</Property>
        <Property icon={LayoutGrid} label="공간">{d.space.name}</Property>
        <Property icon={Users} label="인원">{`${d.booking.partySize}명`}</Property>
        <Property icon={Wallet} label={paymentless ? "이용 금액" : "결제 금액"}>{`${money(d.booking.totalAmount)}${paymentless ? " · 현장 결제" : ""}${d.pricing.unit === "PER_PERSON" ? ` (1인 ${money(d.pricing.unitAmount)} × ${d.booking.partySize}명)` : ""}${refunded ? ` · 환불 ${money(refunded)}` : ""}`}</Property>
        <Property icon={MapPin} label="예약 경로">{CHANNEL_LABEL[d.booking.channel]}</Property>
        <Property icon={Hash} label="예약 번호">
          <Txt variant="caption" tone="secondary">
            {d.booking.bookingId}
          </Txt>
        </Property>
      </PropertyList>

      {st === "REQUESTED" ? (
        <Callout emoji="⏳" tone="yellow" title="사장님 승인을 기다리고 있어요">
          {`승인되면 예약이 확정돼요. 승인 마감: ${d.booking.holdExpiresAt ? `${dateLabel(d.booking.holdExpiresAt, tz)} ${timeHM(d.booking.holdExpiresAt, tz)}` : "—"}\n같은 시간에 다른 팀도 신청할 수 있고, 사장님이 신청 순서를 보고 정해요. 앱에서는 결제하지 않아요.`}
        </Callout>
      ) : st === "REJECTED" ? (
        <Callout emoji="🙅" tone="red" title="신청이 거절됐어요">
          {`${d.booking.failureReason ?? "사장님이 신청을 거절했어요."} 다른 시간으로 다시 신청해주세요.`}
        </Callout>
      ) : st === "CONFIRMED" && paymentless ? (
        <Callout emoji="📌" title="예약이 확정됐어요">
          {d.cancelQuote ? d.cancelQuote.policyDescription : "이용 30분 전이 지나 앱에서 취소할 수 없어요. 시설에 직접 연락해주세요."}
        </Callout>
      ) : st === "CONFIRMED" ? (
        <Callout emoji="📌" title="이용 전에 확인해주세요">
          {d.cancelQuote ? `지금 취소하면 ${money(d.cancelQuote.refundAmount)} 환불돼요 (${d.cancelQuote.policyDescription}).` : "이용 시작 이후에는 취소할 수 없어요."}
        </Callout>
      ) : st === "COMPLETED" && !canReview && !d.review ? (
        <Callout emoji="⏳">사장님이 이용 완료를 확인하면 후기를 쓸 수 있어요.</Callout>
      ) : st === "COMPLETED" ? null : st === "CANCELLED" ? (
        <Callout emoji="↩️" tone="gray" title="취소된 예약">
          {paymentless ? "앱 결제가 없던 예약이라 환불할 금액이 없어요." : refunded ? `${money(refunded)} 환불됐어요.` : d.refunds.length ? "환불을 처리하고 있어요." : "환불할 결제가 없었거나 환불 대상이 아니에요(정책 기준)."}
        </Callout>
      ) : st === "PAYMENT_FAILED" ? (
        <Callout emoji="💳" tone="red">결제가 완료되지 않아 예약이 확정되지 않았어요.</Callout>
      ) : st === "EXPIRED" ? (
        <Callout emoji="⏱️" tone="yellow">{d.displayStatus === "승인 시간 만료" ? "승인 마감(이용 시작 + 30분)까지 사장님이 확인하지 않아 신청이 만료됐어요." : "결제 대기 시간이 지나 예약이 풀렸어요."}</Callout>
      ) : null}

      <Section title="시설" style={{ marginTop: space.xl }}>
        <ListRow emoji={sportEmoji(d.space.sport)} title={d.facility.name} subtitle={d.facility.regionLabel} chevron onPress={() => openFacility(d.booking.facilityId, { channel: "DIRECT" })} />
        <ListRow
          icon={MessageCircle}
          title="이 예약으로 시설에 문의"
          subtitle="답변은 내 정보 › 문의에서 확인해요"
          chevron
          onPress={() => router.push({ pathname: "/inquiry/new", params: { facilityId: d.booking.facilityId, bookingId: id } })}
        />
      </Section>

      {d.reschedules.length ? (
        <Section title={`일정 변경 이력 ${d.reschedules.length}건`}>
          {d.reschedules.map((r) => (
            <View key={r.rescheduleId} style={{ paddingVertical: space.xs }}>
              <Txt variant="small">
                {`${dateLabel(r.fromStartsAt, tz)} ${timeHM(r.fromStartsAt, tz)} → ${dateLabel(r.toStartsAt, tz)} ${timeHM(r.toStartsAt, tz)}`}
              </Txt>
              <Txt variant="caption" tone="tertiary">
                {`${r.requestedBy === "USER" ? "내가 변경" : "사장님 변경"} · ${dateTimeLabel(r.createdAt, tz)}${r.reason ? ` · ${r.reason}` : ""}`}
              </Txt>
            </View>
          ))}
        </Section>
      ) : null}

      {d.review ? (
        <Section title="내 후기">
          <Row gap={space.sm}>
            <Stars value={d.review.rating} />
            <StatusTag map={REVIEW_STATUS_TAG} value={d.review.status} />
          </Row>
          {d.review.body ? <Txt variant="small" style={{ marginTop: space.xs }}>{d.review.body}</Txt> : null}
        </Section>
      ) : null}

      <Section>
        <Toggle title={`${paymentless ? "취소 이력" : "결제·환불 이력"} ${d.payments.length + d.refunds.length + d.cancellations.length}건`}>
          {d.payments.length + d.refunds.length + d.cancellations.length === 0 ? <Txt variant="small" tone="tertiary">아직 이력이 없어요</Txt> : null}
          {d.payments.map((pmt) => (
            <View key={pmt.paymentId} style={{ paddingVertical: space.xs }}>
              <Row justify="space-between">
                <Txt variant="small">결제 {money(pmt.requestedAmount)}{pmt.providerMode === "TEST" ? " · 테스트" : ""}</Txt>
                <StatusTag map={PAYMENT_STATUS_TAG} value={pmt.status} />
              </Row>
              <Txt variant="caption" tone="tertiary">
                {dateTimeLabel(pmt.createdAt, tz)}
                {pmt.failureReason ? ` · ${pmt.failureReason}` : ""}
              </Txt>
            </View>
          ))}
          {d.cancellations.map((c) => (
            <View key={c.cancellationId} style={{ paddingVertical: space.xs }}>
              <Txt variant="small">
                취소 요청 · {c.requestedBy === "USER" ? "내가 취소" : c.requestedBy === "OPERATOR" ? "사장님 취소" : "시스템"} · 환불률 {Math.round(c.refundRate * 100)}%
              </Txt>
              <Txt variant="caption" tone="tertiary">
                {dateTimeLabel(c.requestedAt, tz)} · {c.reason} · 정책 v{c.policyVersion}
              </Txt>
            </View>
          ))}
          {d.refunds.map((r) => (
            <View key={r.refundId} style={{ paddingVertical: space.xs }}>
              <Row justify="space-between">
                <Txt variant="small">환불 {money(r.amount)}</Txt>
                <StatusTag map={REFUND_STATUS_TAG} value={r.status} />
              </Row>
              <Txt variant="caption" tone="tertiary">{dateTimeLabel(r.completedAt ?? r.requestedAt, tz)}</Txt>
            </View>
          ))}
        </Toggle>
      </Section>

      {st === "CONFIRMED" ? (
        d.reschedule.allowed ? (
          <Button kind="secondary" label="일정 변경" icon={CalendarClock} onPress={() => setMoveOpen(true)} style={{ marginBottom: space.sm }} />
        ) : d.reschedule.reason ? (
          <Txt variant="caption" tone="tertiary" style={{ marginBottom: space.sm }}>
            {d.reschedule.reason}
          </Txt>
        ) : null
      ) : null}
      {d.reschedule.allowed ? (
        <RescheduleSheet
          open={moveOpen}
          onClose={() => setMoveOpen(false)}
          detail={d}
          onDone={(res) => {
            b.setData(() => res)
            toast(`일정을 ${dateLabel(res.booking.slotStartsAt, tz)} ${timeHM(res.booking.slotStartsAt, tz)}로 바꿨어요`)
          }}
        />
      ) : null}
      {canCancel ? (
        <>
          <Divider style={{ marginBottom: space.lg }} />
          <Button kind="danger" label={st === "PENDING_PAYMENT" || st === "REQUESTED" ? "예약 신청 취소" : "예약 취소"} icon={Receipt} onPress={() => setCancelOpen(true)} />
        </>
      ) : null}

      <Sheet
        visible={cancelOpen}
        onClose={() => setCancelOpen(false)}
        title="예약을 취소할까요?"
        footer={<Button full kind="danger" label="예약 취소하기" busy={busy} onPress={() => void cancel()} />}
      >
        {d.cancelQuote && paymentless ? (
          <Txt variant="small" style={{ marginBottom: space.sm }}>{d.cancelQuote.policyDescription}</Txt>
        ) : d.cancelQuote ? (
          <PropertyList>
            <Property label="환불 예정액">
              <Txt variant="bodyStrong">{money(d.cancelQuote.refundAmount)}</Txt>
            </Property>
            <Property label="환불률">{`${Math.round(d.cancelQuote.refundRate * 100)}%`}</Property>
            <Property label="규정">{d.cancelQuote.policyDescription}</Property>
          </PropertyList>
        ) : null}
        {paymentless ? null : (
          <Txt variant="caption" tone="tertiary" style={{ marginBottom: space.sm }}>
            환불 예정액은 지금 시각 기준 서버 계산이에요. 실제 환불은 서버가 정책으로 다시 확인해요.
          </Txt>
        )}
        <Txt variant="smallStrong" style={{ marginBottom: space.xs }}>취소 사유</Txt>
        <OptionList options={REASONS} value={reason} onChange={setReason} />
        {cancelError ? <Callout emoji="⚠️" tone="red" style={{ marginTop: space.sm }}>{cancelError}</Callout> : null}
      </Sheet>
    </Screen>
  )
}
