// 앱 알림(@ownd/app createNotifications): /api/owner/notifications 알림함 + 기기 알림.
import { createNotifications } from "@ownd/app"
import { api } from "./api"
import { useSession } from "./session"
import { useSync } from "./sync"
import { useRouter } from "./navigation"

export const { NotificationsProvider, useNotifications } = createNotifications({
  useRecipientId: () => useSession()?.operatorId ?? null,
  useTick: () => useSync().tick,
  useNavigation: useRouter,
  useDeviceAlertsEnabled: () => useSession()?.authKind !== "sample",
  list: () => api.owner.notifications(),
  markRead: (ids) => api.owner.markNotificationsRead(ids),
  seenKey: "ownd.owner.notifications.seen",
  channelName: "예약 신청·문의 알림",
})
