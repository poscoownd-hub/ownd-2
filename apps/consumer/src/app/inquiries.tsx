// (D5) 내 문의 목록: 시설별 스레드(최근 메시지 순). 새 답변은 동기화 폴링으로 갱신되고 앱 알림(lib/notifications)으로도 알린다.
import { View } from "react-native"
import { router } from "expo-router"
import { ChevronLeft } from "lucide-react-native"
import { Callout, Divider, EmptyState, ErrorState, INQUIRY_STATUS_TAG, ListRow, LoadingState, PageHeader, Screen, StatusTag, TopBar, space } from "@ownd/ui"
import { api, errorMessage, isUnreachable } from "../lib/api"
import { ago } from "../lib/format"
import { useApi } from "../lib/useApi"

export default function Inquiries() {
  const list = useApi(() => api.myInquiries(), ["my-inquiries"])
  const items = list.data?.items ?? []
  return (
    <Screen header={<TopBar onBack={() => (router.canGoBack() ? router.back() : router.replace("/my"))} backIcon={ChevronLeft} title="문의" />} onRefresh={list.refresh} refreshing={list.refreshing}>
      <PageHeader title="문의" description="시설에 보낸 문의와 사장님 답변" />
      <Callout style={{ marginBottom: space.lg }}>
        사장님이 답변하면 알림으로 알려드려요. 앱을 완전히 종료했다면 다시 열었을 때 알림 화면에서 확인할 수 있어요.
      </Callout>
      {list.loading ? (
        <LoadingState />
      ) : list.error ? (
        <ErrorState offline={isUnreachable(list.error)} message={errorMessage(list.error)} onRetry={list.reload} />
      ) : items.length === 0 ? (
        <EmptyState title="아직 보낸 문의가 없어요" description="시설 상세나 예약 화면에서 문의할 수 있어요." />
      ) : (
        items.map((q, i) => (
          <View key={q.inquiry.inquiryId}>
            {i > 0 ? <Divider /> : null}
            <ListRow
              title={`${q.facility.name} · ${q.inquiry.subject}`}
              subtitle={q.lastMessage ? `${q.lastMessage.authorType === "OPERATOR" ? "사장님: " : "나: "}${q.lastMessage.body}` : undefined}
              meta={ago(q.inquiry.lastMessageAt)}
              right={<StatusTag map={INQUIRY_STATUS_TAG} value={q.inquiry.status} />}
              chevron
              onPress={() => router.push({ pathname: "/inquiry/[id]", params: { id: q.inquiry.inquiryId } })}
            />
          </View>
        ))
      )}
    </Screen>
  )
}
