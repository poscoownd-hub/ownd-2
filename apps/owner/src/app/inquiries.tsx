// (D5) 문의함: 현재 시설로 온 이용자 문의(답변 대기/전체). 문의는 이 화면에만 산다 — 오늘 탭은 개수만 링크한다.
import { useState } from "react"
import { View } from "react-native"
import { useRouter } from "../lib/navigation"
import { MessageSquare, ChevronLeft } from "lucide-react-native"
import { Callout, Card, ErrorState, Icon, INQUIRY_STATUS_TAG, ListRow, LoadingState, Row, Screen, TopBar, Txt, ViewTabs, space } from "@ownd/ui"
import { OwnerStatusBadge } from "../components/OwnerStatusBadge"
import { api, errorMessage, isUnreachable } from "../lib/api"
import { useFacilities } from "../lib/facilities"
import { dateTime } from "../lib/format"
import { useApi } from "../lib/useApi"

type V = "open" | "all"

export default function OwnerInquiries() {
  const router = useRouter()
  const { current } = useFacilities()
  const fid = current?.facilityId ?? null
  const tz = current?.timezone ?? "Asia/Seoul"
  const [view, setView] = useState<V>("open")
  const q = useApi(fid ? () => api.owner.inquiries(fid, view === "open" ? "OPEN" : undefined) : null, ["owner-inquiries", fid, view])
  const items = q.data?.items ?? []
  return (
    <Screen header={<TopBar onBack={() => (router.canGoBack() ? router.back() : router.replace("/"))} backIcon={ChevronLeft} title="문의함" />} onRefresh={q.refresh} refreshing={q.refreshing}>
      <Row gap={space.xs} align="center" style={{ marginTop: space.lg, marginBottom: space.xs }}>
        <Icon as={MessageSquare} size={16} tone="secondary" />
        <Txt variant="pageTitle">문의</Txt>
      </Row>
      {current ? <Txt variant="small" tone="secondary" style={{ marginBottom: space.md }}>{`${current.name}에 온 이용자 문의`}</Txt> : null}
      <ViewTabs views={[{ key: "open", label: `답변 대기${q.data ? ` ${q.data.openCount}` : ""}` }, { key: "all", label: "전체" }]} value={view} onChange={setView} />
      <Callout style={{ marginVertical: space.md }}>
        새 문의가 오면 알림으로 알려드려요. 앱을 완전히 종료했다면 다시 열었을 때 알림 화면에서 확인할 수 있어요.
      </Callout>
      {!fid || q.loading ? (
        <LoadingState />
      ) : q.error ? (
        <ErrorState offline={isUnreachable(q.error)} message={errorMessage(q.error)} onRetry={q.reload} />
      ) : items.length === 0 ? (
        <View style={{ paddingVertical: space.xl }}>
          <Txt variant="bodyStrong">{view === "open" ? "답변을 기다리는 문의가 없어요" : "아직 받은 문의가 없어요"}</Txt>
        </View>
      ) : (
        items.map((it) => (
          <Card key={it.inquiry.inquiryId} style={{ marginBottom: space.sm }}>
            <ListRow
              title={`${it.userDisplayName} · ${it.inquiry.subject}`}
              subtitle={it.lastMessage ? `${it.lastMessage.authorType === "OPERATOR" ? "내 답변: " : ""}${it.lastMessage.body}` : undefined}
              meta={dateTime(it.inquiry.lastMessageAt, tz)}
              right={<OwnerStatusBadge label={INQUIRY_STATUS_TAG[it.inquiry.status].label} tone={it.inquiry.status === "OPEN" ? "warning" : it.inquiry.status === "ANSWERED" ? "success" : "neutral"} />}
              chevron
              onPress={() => router.push({ pathname: "/inquiry/[id]", params: { id: it.inquiry.inquiryId } })}
            />
          </Card>
        ))
      )}
    </Screen>
  )
}
