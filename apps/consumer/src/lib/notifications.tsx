// 앱 알림(@ownd/app createNotifications): /api/me/notifications 알림함 + 기기 알림.
import { createNotifications } from "@ownd/app"
import { api } from "./api"
import { useSession } from "./session"
import { useSync } from "./sync"

export const { NotificationsProvider, useNotifications } = createNotifications({
  useRecipientId: () => useSession()?.user.userId ?? null,
  useTick: () => useSync().tick,
  list: () => api.notifications(),
  markRead: (ids) => api.markNotificationsRead(ids),
  seenKey: "ownd.consumer.notifications.seen",
  channelName: "예약·문의 알림",
})
