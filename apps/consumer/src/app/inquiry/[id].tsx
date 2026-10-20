// (D5) 문의 스레드: 메시지(오래된 순) + 추가 질문 + 닫기. 사장님 답변은 동기화 폴링으로 반영된다.
import { useState } from "react"
import { router, useLocalSearchParams } from "expo-router"
import { ChevronLeft } from "lucide-react-native"
import { Button, ErrorState, INQUIRY_STATUS_TAG, LoadingState, MessageThread, PageHeader, Property, PropertyList, Screen, Section, StatusTag, ThreadComposer, TopBar, space, useToast } from "@ownd/ui"
import { param } from "../../components/nav"
import { api, errorMessage, isUnreachable, newKey } from "../../lib/api"
import { dateLabel, dateTimeLabel, timeHM } from "../../lib/format"
import { useApi } from "../../lib/useApi"

export default function InquiryThreadPage() {
  const p = useLocalSearchParams<{ id: string }>()
  const id = param(p.id) ?? ""
  const toast = useToast()
  const q = useApi(() => api.getInquiry(id), ["inquiry", id])
  const [busy, setBusy] = useState(false)
  const header = <TopBar onBack={() => (router.canGoBack() ? router.back() : router.replace("/inquiries"))} backIcon={ChevronLeft} title="문의" />
  const d = q.data
  if (!d) return <Screen header={header}>{q.error ? <ErrorState offline={isUnreachable(q.error)} message={errorMessage(q.error)} onRetry={q.reload} /> : <LoadingState />}</Screen>
  const tz = "Asia/Seoul"
  const send = async (body: string) => {
    setBusy(true)
    try {
      const res = await api.sendInquiryMessage(id, body, newKey())
      q.setData(() => res)
      return true
    } catch (e) {
      toast(errorMessage(e))
      return false
    } finally {
      setBusy(false)
    }
  }
  const close = async () => {
    setBusy(true)
    try {
      q.setData(await api.closeInquiry(id).then((r) => () => r))
      toast("문의를 닫았어요")
    } catch (e) {
      toast(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Screen header={header} onRefresh={q.refresh} refreshing={q.refreshing}>
      <PageHeader title={d.inquiry.subject} description={d.facility.name} />
      <PropertyList style={{ marginBottom: space.lg }}>
        <Property label="상태">
          <StatusTag map={INQUIRY_STATUS_TAG} value={d.inquiry.status} />
        </Property>
        {d.booking ? <Property label="관련 예약">{`${dateLabel(d.booking.slotStartsAt, tz)} ${timeHM(d.booking.slotStartsAt, tz)}`}</Property> : null}
      </PropertyList>
      <Section title={`메시지 ${d.messages.length}개`}>
        <MessageThread messages={d.messages.map((m) => ({ id: m.messageId, mine: m.authorType === "USER", author: m.authorType === "USER" ? "나" : "사장님", body: m.body, at: dateTimeLabel(m.createdAt, tz) }))} />
      </Section>
      <ThreadComposer onSend={send} busy={busy} closed={d.inquiry.status === "CLOSED"} placeholder="추가로 궁금한 점" closedText="닫힌 문의예요. 더 궁금한 점은 새 문의로 보내주세요." />
      {d.inquiry.status !== "CLOSED" ? <Button kind="ghost" size="sm" label="문의 닫기" disabled={busy} onPress={() => void close()} style={{ marginTop: space.md }} /> : null}
    </Screen>
  )
}
