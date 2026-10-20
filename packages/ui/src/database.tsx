// 노션 데이터베이스 표 뷰 + 상태 표기(두 앱 공통 색 매핑)
import type { ReactNode } from "react"
import { ScrollView, View } from "react-native"
import type { LucideIcon } from "lucide-react-native"
import type { BookingStatus, FacilityStatus, InquiryStatus, PaymentStatus, RefundStatus, ReviewStance, ReviewStatus, SlotAvailability, SpaceStatus, UsageStatus } from "@ownd/core/contract"
import { Tag } from "./blocks"
import { Icon, Row, Touchable, Txt } from "./primitives"
import { color, space, type NotionColor } from "./tokens"

export interface Column<T> {
  key: string
  label: string
  icon?: LucideIcon
  width: number
  render: (row: T) => ReactNode
}
/** 표 뷰: 가로 스크롤, 얇은 격자선, 첫 열은 제목(굵게) */
export function DataTable<T>({ columns, rows, rowKey, onRowPress, empty }: { columns: Column<T>[]; rows: T[]; rowKey: (r: T) => string; onRowPress?: (r: T) => void; empty?: ReactNode }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -space.xl }} contentContainerStyle={{ paddingHorizontal: space.xl }}>
      <View style={{ borderTopWidth: 1, borderTopColor: color.border }}>
        <Row gap={0} style={{ borderBottomWidth: 1, borderBottomColor: color.border }}>
          {columns.map((c, i) => (
            <Row key={c.key} gap={space.xs} style={{ width: c.width, paddingVertical: space.sm, paddingHorizontal: space.sm, borderLeftWidth: i ? 1 : 0, borderLeftColor: color.border }}>
              {c.icon ? <Icon as={c.icon} size={14} tone="tertiary" /> : null}
              <Txt variant="caption" tone="secondary" numberOfLines={1}>
                {c.label}
              </Txt>
            </Row>
          ))}
        </Row>
        {rows.length === 0 && empty ? <View style={{ paddingVertical: space.md }}>{empty}</View> : null}
        {rows.map((r) => (
          <Touchable key={rowKey(r)} onPress={onRowPress ? () => onRowPress(r) : undefined} disabled={!onRowPress} style={{ flexDirection: "row", borderBottomWidth: 1, borderBottomColor: color.border }}>
            {columns.map((c, i) => (
              <View key={c.key} style={{ width: c.width, minHeight: 40, justifyContent: "center", paddingVertical: space.xs + 2, paddingHorizontal: space.sm, borderLeftWidth: i ? 1 : 0, borderLeftColor: color.border }}>
                {c.render(r)}
              </View>
            ))}
          </Touchable>
        ))}
      </View>
    </ScrollView>
  )
}

/**
 * 상태 → 노션 색. 서버가 정한 상태값만 받아 표시만 한다(앱에서 상태를 계산하지 않음).
 * 라벨은 두 앱이 같은 한국어를 쓰도록 여기 한 곳에 둔다.
 */
export const BOOKING_STATUS_TAG: Record<BookingStatus, { label: string; tone: NotionColor }> = {
  REQUESTED: { label: "승인 대기", tone: "yellow" },
  REJECTED: { label: "거절됨", tone: "red" },
  PENDING_PAYMENT: { label: "결제 대기", tone: "yellow" },
  CONFIRMED: { label: "예약 확정", tone: "blue" },
  COMPLETED: { label: "이용 완료", tone: "green" },
  PAYMENT_FAILED: { label: "결제 실패", tone: "red" },
  EXPIRED: { label: "시간 만료", tone: "gray" },
  CANCELLED: { label: "취소", tone: "gray" },
}
export const PAYMENT_STATUS_TAG: Record<PaymentStatus, { label: string; tone: NotionColor }> = {
  REQUESTED: { label: "결제 요청", tone: "yellow" },
  APPROVED: { label: "결제 완료", tone: "green" },
  FAILED: { label: "결제 실패", tone: "red" },
  CANCELLED: { label: "결제 취소", tone: "gray" },
  PARTIALLY_REFUNDED: { label: "부분 환불", tone: "orange" },
  REFUNDED: { label: "환불 완료", tone: "purple" },
}
/** (추가, A) 환불 상태. 색은 PAYMENT_STATUS_TAG의 환불 완료(보라)와 맞춘다 */
export const REFUND_STATUS_TAG: Record<RefundStatus, { label: string; tone: NotionColor }> = {
  REQUESTED: { label: "환불 처리 중", tone: "yellow" },
  SUCCEEDED: { label: "환불 완료", tone: "purple" },
  FAILED: { label: "환불 실패", tone: "red" },
}
export const USAGE_STATUS_TAG: Record<UsageStatus, { label: string; tone: NotionColor }> = {
  CHECKED_IN: { label: "입장 확인", tone: "blue" },
  COMPLETED: { label: "이용 완료", tone: "green" },
  NO_SHOW: { label: "노쇼", tone: "red" },
  UNCONFIRMED: { label: "미확인", tone: "gray" },
}
export const SLOT_AVAILABILITY_TAG: Record<SlotAvailability, { label: string; tone: NotionColor }> = {
  AVAILABLE: { label: "예약 가능", tone: "green" },
  HELD: { label: "결제 대기", tone: "yellow" },
  BOOKED: { label: "예약됨", tone: "blue" },
  BLOCKED: { label: "차단", tone: "red" },
  NO_PRICE: { label: "가격 없음", tone: "orange" },
  PAST: { label: "지난 시간", tone: "gray" },
  CLOSED: { label: "운영 안 함", tone: "gray" },
}

// (v2 추가, B) 시설·공간·리뷰·리뷰 판단 상태
export const FACILITY_STATUS_TAG: Record<FacilityStatus, { label: string; tone: NotionColor }> = {
  DRAFT: { label: "준비 중", tone: "gray" },
  ACTIVE: { label: "운영 중", tone: "green" },
  SUSPENDED: { label: "일시 중지", tone: "orange" },
  CLOSED: { label: "운영 종료", tone: "gray" },
}
export const SPACE_STATUS_TAG: Record<SpaceStatus, { label: string; tone: NotionColor }> = {
  ACTIVE: { label: "운영 중", tone: "green" },
  INACTIVE: { label: "운영 안 함", tone: "gray" },
}
export const REVIEW_STATUS_TAG: Record<ReviewStatus, { label: string; tone: NotionColor }> = {
  PUBLISHED: { label: "게시됨", tone: "green" },
  IN_REVIEW: { label: "검토 대기", tone: "yellow" },
  REJECTED: { label: "게시 안 함", tone: "gray" },
}
export const REVIEW_STANCE_TAG: Record<ReviewStance, { label: string; tone: NotionColor }> = {
  POSITIVE: { label: "긍정", tone: "green" },
  NEGATIVE: { label: "부정", tone: "red" },
  MIXED: { label: "복합", tone: "orange" },
  NOT_RELATED: { label: "언급 없음", tone: "gray" },
  UNDETERMINED: { label: "판단 보류", tone: "gray" },
}

/** (v2 추가, B) 사장님 답변 여부(리뷰.reply 유무) */
export const REVIEW_REPLY_TAG: Record<"REPLIED" | "WAITING", { label: string; tone: NotionColor }> = {
  REPLIED: { label: "답변 완료", tone: "green" },
  WAITING: { label: "답변 대기", tone: "yellow" },
}

/** (v6 D5) 시설 문의 상태 */
export const INQUIRY_STATUS_TAG: Record<InquiryStatus, { label: string; tone: NotionColor }> = {
  OPEN: { label: "답변 대기", tone: "yellow" },
  ANSWERED: { label: "답변 완료", tone: "green" },
  CLOSED: { label: "닫힘", tone: "gray" },
}

export function StatusTag<K extends string>({ map, value }: { map: Record<K, { label: string; tone: NotionColor }>; value: K }) {
  const s = map[value]
  return <Tag label={s?.label ?? value} tone={s?.tone ?? "default"} dot />
}
