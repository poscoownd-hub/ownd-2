// 받은 알림(@ownd/app NotificationsScreen).
import { NotificationsScreen } from "@ownd/app"
import { useNotifications } from "../lib/notifications"

export default function Notifications() {
  return <NotificationsScreen n={useNotifications()} description="새 예약 신청, 이용자 취소, 새 문의를 알려드려요" emptyDescription="이용자가 예약을 신청하면 여기서 알려드려요." />
}
