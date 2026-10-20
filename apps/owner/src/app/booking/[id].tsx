// 예약 페이지(스택). 📅 → 마스킹된 예약자·인원 → 속성표 → 이용 확인 버튼 → 결제·환불 이력 토글 → 하단 취소.
// 상태·환불 예정액·취소 가능 여부는 서버 값(cancelQuote·displayStatus)만 표시한다.
import { useState } from "react"
import { View } from "react-native"
import { useLocalSearchParams } from "expo-router"
import { useRouter } from "../../lib/navigation"
import { Banknote, CalendarClock, ChevronLeft, CircleDot, CreditCard, Footprints, MapPin, ScrollText, Share2 } from "lucide-react-native"
import type { BookingDetail, UsageStatus } from "@ownd/core/contract"
import {
  BOOKING_STATUS_TAG,
  Button,
  Callout,
  Divider,
  ListRow,
  PAYMENT_STATUS_TAG,
  REFUND_STATUS_TAG,
  PAGE_PADDING,
  Property,
  PropertyList,
  Row,
  Screen,
  Section,
  Sheet,
  StatusTag,
  TextField,
  Toggle,
  TopBar,
  Txt,
  USAGE_STATUS_TAG,
  space,
  useToast,
} from "@ownd/ui"
import { QueryState } from "../../components/QueryState"
import { OwnerPageHeader } from "../../components/OwnerInlineContent"
import { RescheduleSheet } from "../../components/RescheduleSheet"
import { api, errorMessage, newKey } from "../../lib/api"
import { dateTime, slotRange, won } from "../../lib/format"
import { CHANNEL_LABEL } from "../../lib/labels"
import { useApi } from "../../lib/useApi"

/** 승인제(앱 결제 없음) 예약: 결제 기록이 없는 예약 */
const isPaymentless = (d: BookingDetail) => d.payments.length === 0 && d.booking.status !== "PENDING_PAYMENT"

export default function BookingPage() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const router = useRouter()
  const toast = useToast()
  const q = useApi(id ? () => api.owner.booking(id) : null, ["owner-booking", id])
  const [cancelOpen, setCancelOpen] = useState(false)
  const [rejectOpen, setRejectOpen] = useState(false)
  const [approving, setApproving] = useState(false)
  const d = q.data
  const approve = async () => {
    if (!d) return
    setApproving(true)
    try {
      await api.owner.approveBooking(d.booking.bookingId)
      toast("승인했어요. 예약이 확정됐어요.")
      q.reload()
    } catch (e) {
      toast(errorMessage(e))
      q.reload()
    } finally {
      setApproving(false)
    }
  }
  const pending = d?.booking.status === "REQUESTED" && d.displayStatus === "승인 대기"
  const footer = pending ? (
    <Row gap={space.sm} style={{ paddingHorizontal: PAGE_PADDING, paddingTop: space.sm }}>
      <View style={{ flex: 1 }}>
        <Button full kind="secondary" label="거절" disabled={approving} onPress={() => setRejectOpen(true)} />
      </View>
      <View style={{ flex: 2 }}>
        <Button full label="승인하고 확정" busy={approving} onPress={() => void approve()} />
      </View>
    </Row>
  ) : d?.cancelQuote && (d.booking.status === "CONFIRMED" || d.booking.status === "PENDING_PAYMENT") ? (
      <View style={{ paddingHorizontal: PAGE_PADDING, paddingTop: space.sm }}>
        <Button full kind="danger" label={d.booking.status === "CONFIRMED" && !isPaymentless(d) ? `예약 취소 · 환불 ${won(d.cancelQuote.refundAmount)}` : "예약 취소"} onPress={() => setCancelOpen(true)} />
      </View>
    ) : undefined
  return (
    <Screen header={<TopBar title="예약" onBack={() => (router.canGoBack() ? router.back() : router.replace("/bookings"))} backIcon={ChevronLeft} />} footer={footer} onRefresh={q.refresh} refreshing={q.refreshing}>
      <QueryState q={q}>{(b) => <Body d={b} reload={q.reload} />}</QueryState>
      {d ? <CancelSheet visible={cancelOpen} d={d} onClose={() => setCancelOpen(false)} onDone={q.reload} /> : null}
      {d ? <RejectSheet visible={rejectOpen} d={d} onClose={() => setRejectOpen(false)} onDone={q.reload} /> : null}
    </Screen>
  )
}

function Body({ d, reload }: { d: BookingDetail; reload: () => void }) {
  const toast = useToast()
  const router = useRouter()
  const [busy, setBusy] = useState<UsageStatus | null>(null)
  const [moveOpen, setMoveOpen] = useState(false)
  const tz = d.facility.timezone
  const b = d.booking
  const pay = d.payments[d.payments.length - 1]
  const record = async (status: UsageStatus) => {
    setBusy(status)
    try {
      await api.owner.recordUsage(b.bookingId, status)
      toast(status === "COMPLETED" ? "이용 완료로 기록했어요" : status === "NO_SHOW" ? "노쇼로 기록했어요" : "입장을 확인했어요")
      reload()
    } catch (e) {
      toast(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }
  const usage = d.usage?.status ?? "UNCONFIRMED"
  const usageOpen = b.status === "CONFIRMED" && usage !== "NO_SHOW"
  const paymentless = isPaymentless(d)
  return (
    <>
      <OwnerPageHeader emoji="📅" title={`${d.userDisplayName ?? "○○"} · ${b.partySize}명`} description="예약자 이름은 일부 가려서 보여요" />
      {b.status === "REQUESTED" && d.displayStatus === "승인 대기" ? (
        <Callout emoji="🙋" tone="yellow" title="승인을 기다리는 신청이에요" style={{ marginBottom: space.md }}>
          {`승인 마감: ${b.holdExpiresAt ? dateTime(b.holdExpiresAt, tz) : "—"} (이용 시작 + 30분). 지나면 자동으로 만료돼요.\n같은 시간의 다른 신청은 시간표에서 신청 순서대로 볼 수 있어요. 승인하면 대관은 나머지 신청이 자동 마감되고, 1인 가격은 남은 정원보다 인원이 많은 신청만 마감돼요.`}
        </Callout>
      ) : b.status === "REJECTED" ? (
        <Callout emoji="🙅" tone="gray" style={{ marginBottom: space.md }}>{`거절된 신청 · ${b.failureReason ?? ""}`}</Callout>
      ) : null}
      <PropertyList>
        <Property icon={CircleDot} label="상태">
          <Row gap={space.xs} wrap>
            <StatusTag map={BOOKING_STATUS_TAG} value={b.status} />
            {d.displayStatus !== BOOKING_STATUS_TAG[b.status].label ? <Txt variant="small" tone="secondary">{d.displayStatus}</Txt> : null}
          </Row>
        </Property>
        <Property icon={MapPin} label="공간">{d.space.name}</Property>
        <Property icon={CalendarClock} label="일시">{slotRange(b.slotStartsAt, b.slotEndsAt, tz)}</Property>
        <Property icon={Banknote} label="금액">
          <Row gap={space.xs} wrap>
            <Txt variant="small">{won(b.totalAmount)}</Txt>
            <Txt variant="caption" tone="tertiary">
              예약 당시 가격{d.pricing.unit === "PER_PERSON" ? ` · 1인 ${won(d.pricing.unitAmount)} × ${b.partySize}명` : ""}{b.platformFee.amount ? ` · 시설 ${won(b.facilityAmount)} + 수수료 ${won(b.platformFee)}` : ""}
            </Txt>
          </Row>
        </Property>
        <Property icon={CreditCard} label="결제">
          {paymentless ? (
            <Txt variant="small" tone="secondary">앱 결제 없음 · 시설 안내에 따라 현장에서</Txt>
          ) : pay ? (
            <Row gap={space.xs} wrap>
              <StatusTag map={PAYMENT_STATUS_TAG} value={pay.status} />
            </Row>
          ) : (
            <Txt variant="small" tone="tertiary">결제 요청 전</Txt>
          )}
        </Property>
        <Property icon={Footprints} label="이용">
          <StatusTag map={USAGE_STATUS_TAG} value={usage} />
        </Property>
        <Property icon={ScrollText} label={paymentless ? "이용 안내" : "취소 정책"}>{paymentless ? `v${b.cancellationPolicyVersion} · 신청 당시 시설 안내` : `v${b.cancellationPolicyVersion} · ${d.cancelQuote ? d.cancelQuote.policyDescription : "예약 당시 버전"}`}</Property>
        <Property icon={Share2} label="유입 경로">{b.sourceExecutionId ? "검색 결과" : CHANNEL_LABEL[b.channel]}</Property>
      </PropertyList>

      {b.status === "CONFIRMED" || b.status === "COMPLETED" ? (
        <Section title="이용 확인">
          {usageOpen ? (
            <Row gap={space.sm} wrap>
              <Button kind="secondary" label="입장 확인" busy={busy === "CHECKED_IN"} disabled={!!busy || usage === "CHECKED_IN"} onPress={() => record("CHECKED_IN")} />
              <Button label="이용 완료" busy={busy === "COMPLETED"} disabled={!!busy} onPress={() => record("COMPLETED")} />
              <Button kind="secondary" label="노쇼" busy={busy === "NO_SHOW"} disabled={!!busy} onPress={() => record("NO_SHOW")} />
            </Row>
          ) : (
            <Txt variant="small" tone="secondary">
              {usage === "COMPLETED" ? `이용 완료 · ${d.usage?.completedAt ? dateTime(d.usage.completedAt, tz) : ""}` : "노쇼로 기록됐어요."}
            </Txt>
          )}
          <Txt variant="caption" tone="tertiary" style={{ marginTop: space.sm }}>
            {paymentless ? "예약 확정과 이용 완료는 달라요." : "결제 완료와 이용 완료는 달라요."} 이용 완료·노쇼는 시작 시각 이후에 기록할 수 있어요.
          </Txt>
        </Section>
      ) : null}

      {b.status === "CONFIRMED" ? (
        <Section title="일정 변경" caption={d.reschedule.allowed ? "같은 종목·같은 금액의 빈 시간으로 옮겨요" : (d.reschedule.reason ?? undefined)}>
          {d.reschedule.allowed ? <Button kind="secondary" label="다른 시간으로 옮기기" icon={CalendarClock} onPress={() => setMoveOpen(true)} /> : null}
        </Section>
      ) : null}
      {d.reschedules.length ? (
        <Section title={`일정 변경 이력 ${d.reschedules.length}건`}>
          {d.reschedules.map((r) => (
            <ListRow
              key={r.rescheduleId}
              emoji="🔁"
              title={`${slotRange(r.fromStartsAt, r.fromEndsAt, tz)} → ${slotRange(r.toStartsAt, r.toEndsAt, tz)}`}
              subtitle={`${r.requestedBy === "OPERATOR" ? "사업자" : "이용자"} · ${dateTime(r.createdAt, tz)}${r.reason ? ` · ${r.reason}` : ""}`}
              numberOfLines={2}
            />
          ))}
        </Section>
      ) : null}
      {d.reschedule.allowed ? <RescheduleSheet visible={moveOpen} d={d} onClose={() => setMoveOpen(false)} onDone={() => (toast("일정을 옮겼어요"), reload())} /> : null}

      {d.review ? (
        <ListRow emoji="💬" title="이 예약의 후기" subtitle={`★ ${d.review.rating} · 리뷰 탭에서 답변해요`} chevron onPress={() => router.push({ pathname: "/review/[id]", params: { id: d.review!.reviewId } })} />
      ) : null}

      <Toggle title={paymentless ? "취소 이력" : "결제·환불 이력"}>
        {d.payments.length || d.cancellations.length || d.refunds.length ? (
          <View>
            {d.payments.map((p) => (
              <ListRow
                key={p.paymentId}
                icon={CreditCard}
                title={`결제 ${won(p.approvedAmount ?? p.requestedAmount)}`}
                subtitle={`${dateTime(p.approvedAt ?? p.createdAt, tz)}${p.failureReason ? ` · ${p.failureReason}` : ""}`}
                right={<StatusTag map={PAYMENT_STATUS_TAG} value={p.status} />}
              />
            ))}
            {d.cancellations.map((c) => (
              <ListRow
                key={c.cancellationId}
                emoji="✖️"
                title={`취소 · ${c.requestedBy === "OPERATOR" ? "사업자" : "이용자"}`}
                subtitle={`${dateTime(c.requestedAt, tz)} · 환불 예정 ${won(c.expectedRefund)} (${Math.round(c.refundRate * 100)}%)${c.reason ? ` · ${c.reason}` : ""}`}
              />
            ))}
            {d.refunds.map((r) => (
              <ListRow key={r.refundId} emoji="↩️" title={`환불 ${won(r.amount)}`} subtitle={dateTime(r.completedAt ?? r.requestedAt, tz)} right={<StatusTag map={REFUND_STATUS_TAG} value={r.status} />} />
            ))}
          </View>
        ) : (
          <Txt variant="small" tone="tertiary">아직 결제 기록이 없어요.</Txt>
        )}
      </Toggle>
      <Divider style={{ marginVertical: space.lg }} />
      <Txt variant="caption" tone="tertiary">
        예약 {b.bookingId} · 생성 {dateTime(b.createdAt, tz)}
      </Txt>
    </>
  )
}

function RejectSheet({ visible, d, onClose, onDone }: { visible: boolean; d: BookingDetail; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [reason, setReason] = useState("")
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    setBusy(true)
    try {
      await api.owner.rejectBooking(d.booking.bookingId, reason.trim() || null)
      toast("신청을 거절했어요")
      onDone()
      onClose()
    } catch (e) {
      toast(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet visible={visible} onClose={onClose} title="신청 거절" footer={<Button full kind="danger" label="거절하기" busy={busy} onPress={submit} />}>
      <PropertyList>
        <Property label="신청자">{`${d.userDisplayName ?? "○○"} · ${d.booking.partySize}명`}</Property>
        <Property label="일시">{slotRange(d.booking.slotStartsAt, d.booking.slotEndsAt, d.facility.timezone)}</Property>
      </PropertyList>
      <View style={{ marginTop: space.md }}>
        <TextField label="거절 사유(선택 · 신청자에게 보여요)" value={reason} onChangeText={setReason} placeholder="예: 그 시간은 단체 대관이 있어요" />
      </View>
    </Sheet>
  )
}

function CancelSheet({ visible, d, onClose, onDone }: { visible: boolean; d: BookingDetail; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [reason, setReason] = useState("")
  const [busy, setBusy] = useState(false)
  const [key] = useState(newKey())
  const submit = async () => {
    setBusy(true)
    try {
      await api.owner.cancelBooking(d.booking.bookingId, reason.trim(), key)
      toast("예약을 취소했어요")
      onDone()
      onClose()
    } catch (e) {
      toast(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet visible={visible} onClose={onClose} title="예약 취소" footer={<Button full kind="danger" label="취소하기" busy={busy} disabled={!reason.trim()} onPress={submit} />}>
      <PropertyList>
        <Property label="예약자">{`${d.userDisplayName ?? "○○"} · ${d.booking.partySize}명`}</Property>
        <Property label="일시">{slotRange(d.booking.slotStartsAt, d.booking.slotEndsAt, d.facility.timezone)}</Property>
        <Property label="환불 예정">{isPaymentless(d) ? "앱 결제 없음" : d.cancelQuote ? won(d.cancelQuote.refundAmount) : "–"}</Property>
      </PropertyList>
      {d.cancelQuote ? <Callout emoji="💳">{d.cancelQuote.policyDescription}</Callout> : null}
      <View style={{ marginTop: space.md }}>
        <TextField label="취소 사유" value={reason} onChangeText={setReason} placeholder="예: 구장 사정으로 운영 불가" />
      </View>
    </Sheet>
  )
}
