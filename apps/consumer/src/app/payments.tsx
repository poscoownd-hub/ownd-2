// 결제 내역(MY → 스택): 예약 레코드의 결제·환불에서 파생(별도 저장 없음). 상태 태그는 ui 매핑.
import { useMemo } from "react"
import { View } from "react-native"
import { router } from "expo-router"
import { ChevronLeft } from "lucide-react-native"
import type { Payment, Refund } from "@ownd/core/contract"
import { Divider, EmptyState, ErrorState, ListRow, LoadingState, PAYMENT_STATUS_TAG, PageHeader, REFUND_STATUS_TAG, Row, Screen, StatusTag, TopBar, Txt, space } from "@ownd/ui"
import { openBooking } from "../components/nav"
import { api, errorMessage, isUnreachable } from "../lib/api"
import { dateTimeLabel, money } from "../lib/format"
import { useApi } from "../lib/useApi"

type Entry = { kind: "payment"; p: Payment; at: string; bookingId: string; name: string } | { kind: "refund"; r: Refund; at: string; bookingId: string; name: string }

export default function Payments() {
  const list = useApi(() => api.myBookings(), ["my-bookings"])
  const entries = useMemo(() => {
    const out: Entry[] = []
    for (const b of list.data?.items ?? []) {
      for (const p of b.payments) out.push({ kind: "payment", p, at: p.createdAt, bookingId: b.booking.bookingId, name: b.facility.name })
      for (const r of b.refunds) out.push({ kind: "refund", r, at: r.completedAt ?? r.requestedAt, bookingId: b.booking.bookingId, name: b.facility.name })
    }
    return out.sort((a, b) => b.at.localeCompare(a.at))
  }, [list.data])
  return (
    <Screen header={<TopBar onBack={() => (router.canGoBack() ? router.back() : router.replace("/my"))} backIcon={ChevronLeft} title="결제 내역" />} onRefresh={list.refresh} refreshing={list.refreshing}>
      <PageHeader title="결제 내역" description="예약의 결제·환불 기록이에요. 모두 테스트 PG 결제라 실제 돈은 오가지 않았어요." />
      {list.loading ? <LoadingState /> : null}
      {list.error ? <ErrorState offline={isUnreachable(list.error)} message={errorMessage(list.error)} onRetry={list.reload} /> : null}
      {list.data && !entries.length ? <EmptyState title="결제 내역이 없어요" /> : null}
      {entries.map((e, i) => (
        <View key={e.kind === "payment" ? e.p.paymentId : e.r.refundId}>
          {i > 0 ? <Divider /> : null}
          <ListRow
            title={e.kind === "payment" ? `${money(e.p.requestedAmount)} 결제` : `${money(e.r.amount)} 환불`}
            subtitle={`${e.name} · ${dateTimeLabel(e.at)}`}
            chevron
            onPress={() => openBooking(e.bookingId)}
            meta={
              <Row gap={space.xs}>
                {e.kind === "payment" ? <StatusTag map={PAYMENT_STATUS_TAG} value={e.p.status} /> : <StatusTag map={REFUND_STATUS_TAG} value={e.r.status} />}
                {e.kind === "payment" && e.p.providerMode === "TEST" ? <Txt variant="caption" tone="tertiary">테스트</Txt> : null}
              </Row>
            }
          />
        </View>
      ))}
    </Screen>
  )
}
