// 받은 알림(@ownd/app NotificationsScreen).
import { NotificationsScreen } from "@ownd/app"
import { useNotifications } from "../lib/notifications"

export default function Notifications() {
  return <NotificationsScreen n={useNotifications()} description="예약 확정·거절·만료와 문의 답변을 알려드려요" emptyDescription="예약을 신청하면 사장님 승인 결과를 여기서 알려드려요." />
}
