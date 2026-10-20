// 예약 확인: 노란 테스트 결제 띠 → 이모지·시설명 → 속성표(공간·날짜·시간·인원·상태) → 점유 남은 시간 콜아웃
// → 금액(시설 이용료·수수료·합계 = 서버 예약 스냅샷) → 결제 수단 → 하단 결제 버튼.
// "결제하기"는 결제 요청(startPayment)만 만든다. 확정은 서버(테스트 PG 웹훅 검증) — 앱은 getBooking으로 상태를 확인한다.
import { useEffect, useRef, useState } from "react"
import { View } from "react-native"
import { router, useLocalSearchParams } from "expo-router"
import { CalendarDays, ChevronLeft, CircleDot, Clock3, FlaskConical, LayoutGrid, Users } from "lucide-react-native"
import {
  BOOKING_STATUS_TAG, Banner, Button, Callout, Divider, ErrorState, LoadingState, OptionList, PAGE_PADDING, PAYMENT_STATUS_TAG, Property, PropertyList, Row, Screen, Section, StatusTag, TopBar, Txt, space, useToast,
 useNow } from "@ownd/ui"
import { trackOnce } from "../../analytics/hooks"
import { param } from "../../components/nav"
import { StateSheet, type StateSheetKind } from "../../components/StateSheet"
import { api, errorCode, errorMessage, isUnreachable, newKey } from "../../lib/api"
import { dateLabel, durationLabel, money, remaining, timeHM } from "../../lib/format"
import { sportEmoji } from "../../lib/labels"
import { useApi } from "../../lib/useApi"
import { useFocused } from "../../lib/useFocused"

export const PAYMENT_METHODS = [
  { value: "카드 간편결제", label: "카드 간편결제" },
  { value: "카카오페이", label: "카카오페이" },
  { value: "토스페이", label: "토스페이" },
]

function AmountRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <Row justify="space-between" style={{ minHeight: 32, paddingVertical: space.xs }}>
      <Txt variant={strong ? "smallStrong" : "small"} tone={strong ? "default" : "secondary"}>
        {label}
      </Txt>
      <Txt variant={strong ? "bodyStrong" : "small"}>{value}</Txt>
    </Row>
  )
}

export default function Checkout() {
  const p = useLocalSearchParams<{ bookingId: string }>()
  const bookingId = param(p.bookingId) ?? ""
  const toast = useToast()
  const focused = useFocused()
  const b = useApi(() => api.getBooking(bookingId), ["booking", bookingId])
  const [method, setMethod] = useState("카드 간편결제")
  const [busy, setBusy] = useState(false)
  const [sheet, setSheet] = useState<{ kind: StateSheetKind; message?: string } | null>(null)
  const now = useNow(1000)
  const payKey = useRef<string | null>(null)
  // 서버 상태(실패·만료) 안내는 상태에서 바로 계산하고, 사용자가 닫은 상태 키만 기억한다(같은 실패를 다시 띄우지 않음)
  const [dismissedFailure, setDismissedFailure] = useState<string | null>(null)
  const { reload } = b
  const d = b.data
  const status = d?.booking.status
  const latest = d?.payments.length ? d.payments[d.payments.length - 1] : null

  // booking_started: 결제 화면 진입 1회/예약
  useEffect(() => {
    if (!d) return
    trackOnce(bookingId, "booking_started", {
      executionId: d.booking.sourceExecutionId,
      candidateId: d.booking.sourceCandidateId,
      facilityId: d.booking.facilityId,
      spaceId: d.booking.spaceId,
      slotId: d.booking.slotId,
      props: { channel: d.booking.channel, partySize: d.booking.partySize, price: d.booking.facilityAmount.amount },
    })
  }, [d, bookingId])

  // PG 결과를 기다리는 동안 서버 상태 폴링
  const polling = status === "PENDING_PAYMENT" && latest?.status === "REQUESTED"
  useEffect(() => {
    if (!polling) return
    const t = setInterval(() => reload(), 1500)
    return () => clearInterval(t)
  }, [polling, reload])

  // 서버 상태에 따른 안내(실패·만료)
  const failKey = d ? `${status}:${latest?.paymentId ?? ""}:${latest?.status ?? ""}` : null
  const failure: { kind: StateSheetKind; message?: string } | null = !d
    ? null
    : status === "PAYMENT_FAILED" || (status === "PENDING_PAYMENT" && latest?.status === "FAILED")
      ? { kind: "payment-error", message: latest?.failureReason ?? d.booking.failureReason ?? undefined }
      : status === "EXPIRED"
        ? { kind: "hold-expired" }
        : null
  const shown = sheet ?? (failure && dismissedFailure !== failKey ? failure : null)
  const closeSheet = () => {
    if (!sheet && failure) setDismissedFailure(failKey)
    setSheet(null)
  }

  // 점유 만료 시각이 지나면 서버 상태를 다시 확인(만료 판정은 서버)
  const holdMs = d?.booking.holdExpiresAt ? new Date(d.booking.holdExpiresAt).getTime() - now : null
  const holdOver = holdMs !== null && holdMs <= 0
  useEffect(() => {
    if (holdOver && status === "PENDING_PAYMENT") reload()
  }, [holdOver, status, reload])

  const pay = async () => {
    if (!d) return
    if (!payKey.current) payKey.current = newKey()
    setBusy(true)
    try {
      const res = await api.startPayment(bookingId, { method, idempotencyKey: payKey.current })
      payKey.current = null
      const ref = res.payment.pgReference
      if (!ref) {
        setSheet({ kind: "generic", message: "결제 요청에 PG 참조 번호가 없어요." })
        return
      }
      b.reload()
      router.push({ pathname: "/pay/[ref]", params: { ref, b: bookingId } })
    } catch (e) {
      const code = errorCode(e)
      if (code === "HOLD_EXPIRED") setSheet({ kind: "hold-expired", message: errorMessage(e) })
      else if (code === "NETWORK") setSheet({ kind: "network-error", message: errorMessage(e) })
      else {
        payKey.current = null
        setSheet({ kind: "generic", message: errorMessage(e) })
      }
      b.reload()
    } finally {
      setBusy(false)
    }
  }

  const cancelHold = async () => {
    setBusy(true)
    try {
      const res = await api.cancelBooking(bookingId, "결제 전 사용자 취소", newKey())
      b.setData(() => res)
      toast(`예약 요청을 취소했어요 · ${res.displayStatus}`)
    } catch (e) {
      toast(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const backToFacility = () =>
    router.replace({
      pathname: "/facility/[id]",
      params: { id: d?.booking.facilityId ?? "", ...(d?.booking.sourceExecutionId ? { x: d.booking.sourceExecutionId } : {}), ...(d?.booking.sourceCandidateId ? { c: d.booking.sourceCandidateId } : {}), ch: d?.booking.channel ?? "DIRECT" },
    })

  const header = (
    <>
      <TopBar onBack={() => (router.canGoBack() ? router.back() : router.replace("/"))} backIcon={ChevronLeft} title="예약 확인" />
      <Banner icon={FlaskConical} text="테스트 결제 · 실제 결제가 이루어지지 않습니다" />
    </>
  )
  if (!d)
    return (
      <Screen header={header}>{b.error ? <ErrorState offline={isUnreachable(b.error)} message={errorMessage(b.error)} onRetry={b.reload} /> : <LoadingState />}</Screen>
    )

  const tz = d.facility.timezone
  const pendingPg = status === "PENDING_PAYMENT" && latest?.status === "REQUESTED" && latest.pgReference
  const payable = status === "PENDING_PAYMENT" && !pendingPg && !holdOver
  const footer =
    status === "PENDING_PAYMENT" ? (
      <View style={{ paddingHorizontal: PAGE_PADDING, paddingTop: space.md, gap: space.xs }}>
        {pendingPg ? (
          <Button full label="테스트 결제창 다시 열기" onPress={() => router.push({ pathname: "/pay/[ref]", params: { ref: latest!.pgReference!, b: bookingId } })} />
        ) : (
          <Button full label={`${money(d.booking.totalAmount)} 결제하기`} busy={busy} disabled={!payable} onPress={() => void pay()} />
        )}
        <Button full kind="ghost" size="sm" label="예약 요청 취소하기" disabled={busy} onPress={() => void cancelHold()} />
      </View>
    ) : status === "CONFIRMED" || status === "COMPLETED" ? (
      <View style={{ paddingHorizontal: PAGE_PADDING, paddingTop: space.md }}>
        <Button full label="예약 페이지 보기" onPress={() => router.replace({ pathname: "/booking/[id]", params: { id: bookingId } })} />
      </View>
    ) : (
      <View style={{ paddingHorizontal: PAGE_PADDING, paddingTop: space.md }}>
        <Button full kind="secondary" label="다른 시간 선택하기" onPress={backToFacility} />
      </View>
    )

  return (
    <Screen header={header} footer={footer} onRefresh={b.refresh} refreshing={b.refreshing}>
      <Txt style={{ fontSize: 40, lineHeight: 48 }}>{sportEmoji(d.space.sport)}</Txt>
      <Txt variant="pageTitle" style={{ marginTop: space.xs }}>
        {d.facility.name}
      </Txt>
      <PropertyList style={{ marginTop: space.md }}>
        <Property icon={LayoutGrid} label="공간">{d.space.name}</Property>
        <Property icon={CalendarDays} label="날짜">{dateLabel(d.booking.slotStartsAt, tz)}</Property>
        <Property icon={Clock3} label="시간">{`${timeHM(d.booking.slotStartsAt, tz)} – ${timeHM(d.booking.slotEndsAt, tz)} (${durationLabel(d.booking.slotStartsAt, d.booking.slotEndsAt)})`}</Property>
        <Property icon={Users} label="인원">{`${d.booking.partySize}명`}</Property>
        <Property icon={CircleDot} label="상태">
          <StatusTag map={BOOKING_STATUS_TAG} value={d.booking.status} />
        </Property>
      </PropertyList>

      {status === "PENDING_PAYMENT" && holdMs !== null ? (
        <Callout emoji="⏳" tone="yellow" title={holdMs > 0 ? `${remaining(holdMs)} 동안 이 시간을 잡아둘게요` : "확보 시간이 지났어요"}>
          {holdMs > 0 ? "결제하지 않으면 다른 사람이 예약할 수 있어요." : "서버 상태를 확인하는 중이에요."}
        </Callout>
      ) : null}
      {polling ? (
        <Callout emoji="🔄" tone="blue" style={{ marginTop: space.sm }}>
          결제 결과를 서버에서 확인하고 있어요. 테스트 PG가 서버에 결과를 알리면 자동으로 바뀌어요.
        </Callout>
      ) : null}
      {status === "CONFIRMED" || status === "COMPLETED" ? (
        <Callout emoji="✅" tone="green" title="예약이 확정됐어요">
          서버가 테스트 PG의 결제 승인을 확인했어요. 예약 탭에서 언제든 다시 볼 수 있어요.
        </Callout>
      ) : null}
      {status === "CANCELLED" || status === "EXPIRED" || status === "PAYMENT_FAILED" ? (
        <Callout emoji="⛔" tone="red" title={`이 예약은 ‘${d.displayStatus}’ 상태로 끝났어요`}>
          같은 시간이 아직 비어 있다면 다시 예약할 수 있어요.
        </Callout>
      ) : null}

      <Section title="금액" style={{ marginTop: space.xl }}>
        <AmountRow label="시설 이용료" value={money(d.booking.facilityAmount)} />
        <AmountRow label="플랫폼 수수료" value={money(d.booking.platformFee)} />
        <Divider style={{ marginVertical: space.xs }} />
        <AmountRow label="합계" value={money(d.booking.totalAmount)} strong />
      </Section>

      {status === "PENDING_PAYMENT" ? (
        <Section title="결제 수단" caption="로컬 개발에서는 모든 결제 수단이 테스트 PG로 연결돼요(표시용)">
          <OptionList options={PAYMENT_METHODS} value={method} onChange={setMethod} />
        </Section>
      ) : null}

      {d.payments.length ? (
        <Section title="결제 시도">
          {d.payments.map((pmt) => (
            <Property key={pmt.paymentId} label={`${pmt.provider}${pmt.providerMode === "TEST" ? " (테스트)" : ""}`}>
              <Row gap={space.sm}>
                <Txt variant="small">{money(pmt.requestedAmount)}</Txt>
                <StatusTag map={PAYMENT_STATUS_TAG} value={pmt.status} />
              </Row>
            </Property>
          ))}
        </Section>
      ) : null}

      <StateSheet
        kind={shown?.kind ?? "generic"}
        open={!!shown && focused}
        message={shown?.message}
        onClose={closeSheet}
        primaryLabel={shown?.kind === "payment-error" && status === "PENDING_PAYMENT" ? "다시 결제하기" : shown?.kind === "hold-expired" || shown?.kind === "payment-error" ? "다른 시간 선택하기" : undefined}
        onPrimary={() => {
          const k = shown?.kind
          closeSheet()
          if (k === "network-error") void pay()
          else if (k === "payment-error" && status === "PENDING_PAYMENT") void pay()
          else if (k === "hold-expired" || k === "payment-error") backToFacility()
        }}
      />
    </Screen>
  )
}
