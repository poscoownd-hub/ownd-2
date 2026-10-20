// 예약 목록 행: 시설명 / 날짜·시간·공간 / 상태 태그(ui 매핑) · 금액
import type { BookingDetail } from "@ownd/core/contract"
import { BOOKING_STATUS_TAG, ListRow, Row, StatusTag, Tag, Txt, space } from "@ownd/ui"
import { dateLabel, money, timeHM } from "../lib/format"

export function BookingRow({ b, onPress }: { b: BookingDetail; onPress: () => void }) {
  const tz = b.facility.timezone
  const needsReview = b.booking.status === "COMPLETED" && b.usage?.status === "COMPLETED" && !b.review
  return (
    <ListRow
      title={b.facility.name}
      subtitle={`${dateLabel(b.booking.slotStartsAt, tz)} ${timeHM(b.booking.slotStartsAt, tz)} · ${b.space.name}`}
      chevron
      onPress={onPress}
      meta={
        <Row gap={space.xs} wrap>
          <StatusTag map={BOOKING_STATUS_TAG} value={b.booking.status} />
          {b.displayStatus !== BOOKING_STATUS_TAG[b.booking.status].label ? <Tag label={b.displayStatus} tone="gray" /> : null}
          {needsReview ? <Tag label="후기 쓰기" tone="blue" /> : null}
          <Txt variant="caption" tone="secondary">
            {money(b.booking.totalAmount)}
          </Txt>
        </Row>
      }
    />
  )
}
