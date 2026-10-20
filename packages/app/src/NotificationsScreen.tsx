// 받은 알림 화면(두 앱 공용). 누르면 해당 예약·문의 화면으로 가고 읽음 처리한다.
import { View } from "react-native"
import { router } from "expo-router"
import { CheckCheck, ChevronLeft } from "lucide-react-native"
import type { AppNotification } from "@ownd/core/contract"
import { Callout, Divider, EmptyState, ErrorState, IconButton, ListRow, LoadingState, PageHeader, Screen, Tag, TopBar, space } from "@ownd/ui"
import { errorMessage, isUnreachable } from "./errors"
import { ago } from "./format"
import type { NotificationsState } from "./notifications"

const EMOJI: Record<AppNotification["kind"], string> = {
  BOOKING_REQUESTED: "📝",
  BOOKING_APPROVED: "✅",
  BOOKING_REJECTED: "🙅",
  BOOKING_EXPIRED: "⌛",
  BOOKING_CANCELLED: "🚫",
  INQUIRY_MESSAGE: "💬",
}

export function NotificationsScreen({ n, description, emptyDescription }: { n: NotificationsState; description: string; emptyDescription: string }) {
  return (
    <Screen
      header={
        <TopBar
          onBack={() => (router.canGoBack() ? router.back() : router.replace("/"))}
          backIcon={ChevronLeft}
          title="알림"
          right={n.unreadCount ? <IconButton icon={CheckCheck} label="모두 읽음" onPress={() => void n.markRead()} /> : null}
        />
      }
      onRefresh={n.refresh}
      refreshing={false}
    >
      <PageHeader emoji="🔔" title="알림" description={description} />
      {!n.loaded ? (
        <LoadingState />
      ) : n.error && !n.items.length ? (
        <ErrorState offline={isUnreachable(n.error)} message={errorMessage(n.error)} onRetry={() => void n.refresh()} />
      ) : n.items.length === 0 ? (
        <EmptyState emoji="🔔" title="아직 알림이 없어요" description={emptyDescription} />
      ) : (
        n.items.map((x, i) => (
          <View key={x.notificationId}>
            {i > 0 ? <Divider /> : null}
            <ListRow
              emoji={EMOJI[x.kind] ?? "🔔"}
              title={x.title}
              subtitle={x.body}
              numberOfLines={2}
              meta={ago(x.createdAt)}
              right={x.readAt ? undefined : <Tag label="새 알림" tone="red" dot />}
              chevron
              onPress={() => n.open(x)}
            />
          </View>
        ))
      )}
      <Callout emoji="ℹ️" style={{ marginTop: space.lg }}>
        앱이 켜져 있거나 백그라운드에 있을 때 휴대폰 알림으로도 알려드려요. 앱을 완전히 종료하면 다시 열었을 때 이 화면에서 확인할 수 있어요.
      </Callout>
    </Screen>
  )
}
