// (D5) 문의 스레드(사장님): 이용자 이름 마스킹, 답변 → 답변 완료, 닫기. 관련 예약이 있으면 예약 페이지로.
import { useState } from "react"
import { useLocalSearchParams } from "expo-router"
import { useRouter } from "../../lib/navigation"
import { ChevronLeft } from "lucide-react-native"
import { Button, ErrorState, INQUIRY_STATUS_TAG, ListRow, LoadingState, MessageThread, Property, PropertyList, Screen, Section, StatusTag, ThreadComposer, TopBar, space, useToast } from "@ownd/ui"
import { api, errorMessage, isUnreachable, newKey } from "../../lib/api"
import { useFacilities } from "../../lib/facilities"
import { OwnerPageHeader } from "../../components/OwnerInlineContent"
import { dateTime } from "../../lib/format"
import { useApi } from "../../lib/useApi"

export default function OwnerInquiry() {
  const p = useLocalSearchParams<{ id: string }>()
  const id = Array.isArray(p.id) ? p.id[0]! : (p.id ?? "")
  const router = useRouter()
  const toast = useToast()
  const { current } = useFacilities()
  const tz = current?.timezone ?? "Asia/Seoul"
  const q = useApi(() => api.owner.getInquiry(id), ["owner-inquiry", id])
  const [busy, setBusy] = useState(false)
  const header = <TopBar onBack={() => (router.canGoBack() ? router.back() : router.replace("/inquiries"))} backIcon={ChevronLeft} title="문의" />
  const d = q.data
  if (!d) return <Screen header={header}>{q.error ? <ErrorState offline={isUnreachable(q.error)} message={errorMessage(q.error)} onRetry={q.reload} /> : <LoadingState />}</Screen>
  const reply = async (body: string) => {
    setBusy(true)
    try {
      await api.owner.replyInquiry(id, body, newKey())
      q.reload()
      toast("답변을 보냈어요")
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
      await api.owner.closeInquiry(id)
      q.reload()
    } catch (e) {
      toast(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Screen header={header} onRefresh={q.refresh} refreshing={q.refreshing}>
      <OwnerPageHeader emoji="💬" title={d.inquiry.subject} description={`${d.userDisplayName} · ${d.facility.name}`} />
      <PropertyList style={{ marginBottom: space.lg }}>
        <Property label="상태">
          <StatusTag map={INQUIRY_STATUS_TAG} value={d.inquiry.status} />
        </Property>
        <Property label="받은 시각">{dateTime(d.inquiry.createdAt, tz)}</Property>
      </PropertyList>
      {d.booking ? (
        <Section title="관련 예약">
          <ListRow emoji="📅" title={dateTime(d.booking.slotStartsAt, tz)} chevron onPress={() => router.push({ pathname: "/booking/[id]", params: { id: d.booking!.bookingId } })} />
        </Section>
      ) : null}
      <Section title={`메시지 ${d.messages.length}개`}>
        <MessageThread messages={d.messages.map((m) => ({ id: m.messageId, mine: m.authorType === "OPERATOR", author: m.authorType === "OPERATOR" ? "나(사장님)" : d.userDisplayName, body: m.body, at: dateTime(m.createdAt, tz) }))} />
      </Section>
      <ThreadComposer onSend={reply} busy={busy} closed={d.inquiry.status === "CLOSED"} placeholder="답변을 적어주세요" closedText="닫힌 문의예요. 이용자가 새 문의를 보내면 문의함에 다시 보여요." />
      {d.inquiry.status !== "CLOSED" ? <Button kind="ghost" size="sm" label="문의 닫기" disabled={busy} onPress={() => void close()} style={{ marginTop: space.md }} /> : null}
    </Screen>
  )
}
