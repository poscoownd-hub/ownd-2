// 테스트 결제(모달, 개발용): 화면 전체 노란 띠 "테스트 결제 · 실제 결제 아님" + 금액 + 승인/실패 버튼(테스트 PG 동작 흉내).
// 앱이 결제를 확정하지 않는다: 버튼 → 테스트 PG가 서버 웹훅 호출 → 서버가 서명·금액 검증 후 확정 → 앱은 getBooking으로 서버 상태를 확인한다.
import { useEffect, useState } from "react"
import { View } from "react-native"
import { router, useLocalSearchParams } from "expo-router"
import { FlaskConical, X } from "lucide-react-native"
import type { BookingDetail, DevPgCheckout } from "@ownd/core/contract"
import { BOOKING_STATUS_TAG, Banner, Button, Callout, ErrorState, LoadingState, NOTION_COLORS, PAGE_PADDING, Property, PropertyList, Row, Screen, StatusTag, TopBar, Txt, space } from "@ownd/ui"
import { param } from "../../components/nav"
import { api, errorMessage, isUnreachable } from "../../lib/api"
import { money } from "../../lib/format"

export default function DevPg() {
  const p = useLocalSearchParams<{ ref: string; b?: string }>()
  const ref = param(p.ref) ?? ""
  const [info, setInfo] = useState<DevPgCheckout | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState<"" | "approve" | "fail">("")
  const [result, setResult] = useState<BookingDetail | null>(null)
  const [waiting, setWaiting] = useState(false)
  // 결제창 정보(테스트 PG). 늦게 온 이전 ref 응답은 버린다
  const [attempt, setAttempt] = useState(0)
  const load = () => {
    setError(null)
    setAttempt((n) => n + 1)
  }
  useEffect(() => {
    let alive = true
    api.devPgCheckout(ref).then(
      (i) => {
        if (!alive) return
        setInfo(i)
        setError(null)
      },
      (e: unknown) => alive && setError(e),
    )
    return () => {
      alive = false
    }
  }, [ref, attempt])
  const bookingId = info?.bookingId ?? param(p.b)

  // 승인/실패 후 서버 확정 상태 폴링(웹훅 처리 결과)
  useEffect(() => {
    if (!waiting || !bookingId) return
    let n = 0
    const tick = async () => {
      n += 1
      try {
        const b = await api.getBooking(bookingId)
        const last = b.payments[b.payments.length - 1]
        if (b.booking.status !== "PENDING_PAYMENT" || (last && last.status !== "REQUESTED") || n > 20) {
          setResult(b)
          setWaiting(false)
        }
      } catch (e) {
        setError(e)
        setWaiting(false)
      }
    }
    void tick()
    const t = setInterval(() => void tick(), 1000)
    return () => clearInterval(t)
  }, [waiting, bookingId])

  const act = async (kind: "approve" | "fail") => {
    setBusy(kind)
    setError(null)
    try {
      if (kind === "approve") await api.devPgApprove(ref)
      else await api.devPgFail(ref)
      setWaiting(true)
      load()
    } catch (e) {
      setError(e)
    } finally {
      setBusy("")
    }
  }
  const close = () => (router.canGoBack() ? router.back() : bookingId ? router.replace({ pathname: "/checkout/[bookingId]", params: { bookingId } }) : router.replace("/"))
  const y = NOTION_COLORS.yellow

  return (
    <Screen header={<TopBar title="테스트 결제" onBack={close} backIcon={X} />} contentStyle={{ backgroundColor: y.bg, flexGrow: 1 }}>
      <View style={{ marginHorizontal: -PAGE_PADDING, marginTop: -space.lg, marginBottom: space.lg }}>
        <Banner icon={FlaskConical} text={info?.notice || "테스트 결제 · 실제 결제가 이루어지지 않습니다"} />
      </View>
      <Txt style={{ fontSize: 40, lineHeight: 48 }}>🧪</Txt>
      <Txt variant="pageTitle" color={y.text}>
        테스트 결제 · 실제 결제 아님
      </Txt>
      <Txt variant="small" tone="secondary" style={{ marginTop: space.xs }}>
        개발용 테스트 PG(dev-test-pg) 결제창이에요. 돈이 오가지 않아요.
      </Txt>
      {!info && !error ? (
        <LoadingState />
      ) : info ? (
        <View style={{ marginTop: space.xl }}>
          <Txt variant="caption" tone="secondary">결제 금액</Txt>
          <Txt variant="metric">{money(info.amount)}</Txt>
          <PropertyList style={{ marginTop: space.md }}>
            <Property label="PG 참조">{info.pgReference}</Property>
            <Property label="예약 번호">{info.bookingId}</Property>
            <Property label="결제창 상태">{info.status === "READY" ? "대기" : info.status === "APPROVED" ? "승인 처리됨" : "실패 처리됨"}</Property>
            {result ? (
              <Property label="서버 예약 상태">
                <StatusTag map={BOOKING_STATUS_TAG} value={result.booking.status} />
              </Property>
            ) : null}
          </PropertyList>
          {info.status === "READY" && !waiting ? (
            <Row gap={space.sm}>
              <Button kind="secondary" label="테스트 실패" busy={busy === "fail"} disabled={!!busy} onPress={() => void act("fail")} style={{ flex: 1 }} />
              <Button label="테스트 승인" busy={busy === "approve"} disabled={!!busy} onPress={() => void act("approve")} style={{ flex: 1 }} />
            </Row>
          ) : waiting ? (
            <LoadingState label="서버가 결제 결과를 확인하는 중" />
          ) : (
            <View style={{ gap: space.sm }}>
              {result ? (
                <Callout emoji={result.booking.status === "CONFIRMED" ? "✅" : "⚠️"} tone={result.booking.status === "CONFIRMED" ? "green" : "red"} title={`서버 확인 결과 · ${result.displayStatus}`}>
                  {result.booking.status === "CONFIRMED" ? "예약이 확정됐어요." : result.booking.status === "PENDING_PAYMENT" ? "결제가 완료되지 않았어요. 예약 확인 화면에서 다시 결제할 수 있어요." : "결제가 완료되지 않아 예약이 끝났어요. 같은 시간이 비어 있다면 다시 예약할 수 있어요."}
                </Callout>
              ) : null}
              <Button full label="ownd!로 돌아가기" onPress={close} />
            </View>
          )}
        </View>
      ) : null}
      {error ? (
        <View style={{ marginTop: space.md }}>
          <ErrorState offline={isUnreachable(error)} message={errorMessage(error)} onRetry={load} />
          <Button kind="ghost" size="sm" label="예약 확인으로 돌아가기" onPress={close} />
        </View>
      ) : null}
      <Txt variant="caption" tone="secondary" style={{ marginTop: space.xl }}>
        이 버튼은 테스트 PG의 승인/실패 동작을 흉내 내요. 결제 확정은 앱이 아니라 서버가 PG 웹훅의 서명과 금액을 검증한 뒤 결정하고, 앱은 그 결과를 조회해 보여줘요.
      </Txt>
    </Screen>
  )
}
