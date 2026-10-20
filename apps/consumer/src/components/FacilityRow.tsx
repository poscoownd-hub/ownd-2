// 시설 목록 행(노션 데이터베이스 리스트 뷰의 한 페이지):
// 썸네일 | 이름 / "₩12,000 · 1시간 · 1.8km" / [● 오늘 18:00] [리뷰 없음 | ★ 4.5 · 후기 3 | 시원함 근거 부족]
// 가격·슬롯은 서버 값(검색 후보면 실행 당시 스냅샷)을 그대로 표시한다.
import type { CandidateView, FacilitySummary } from "@ownd/core/contract"
import { facetSpec } from "@ownd/core/contract"
import { ListRow, Row, SLOT_AVAILABILITY_TAG, Tag, space } from "@ownd/ui"
import { media } from "../lib/api"
import { durationLabel, money, relDay, timeHM } from "../lib/format"
import { sportEmoji } from "../lib/labels"

export function ratingLabel(avg: number | null, count: number): string {
  return avg === null || count === 0 ? "리뷰 없음" : `★ ${avg.toFixed(1)} · 후기 ${count}`
}

export function FacilityRow({ facility, candidate, onPress, hideSportEmoji = false }: { facility: FacilitySummary; candidate?: CandidateView; onPress: () => void; hideSportEmoji?: boolean }) {
  const thumb = media(facility.imageUrls[0])
  const distance = candidate?.distanceKm ?? facility.distanceKm ?? null
  const price = candidate ? candidate.displayPrice : (facility.nextAvailable?.price ?? facility.minPrice)
  const slotAt = candidate ? candidate.representativeSlot.startsAt : facility.nextAvailable?.startsAt
  const external = !!facility.externalBookingUrl
  const sub = [
    external ? "외부 예약 시설" : price ? money(price) : "가격 정보 없음",
    candidate ? durationLabel(candidate.representativeSlot.startsAt, candidate.representativeSlot.endsAt) : null,
    distance !== null ? `${distance.toFixed(1)}km` : facility.regionLabel,
  ]
    .filter(Boolean)
    .join(" · ")
  const weak = (candidate?.fitsDetail ?? []).filter((f) => f.insufficientEvidence).map((f) => `${facetSpec(f.facet)?.label ?? f.facet} 근거 부족`)
  const avail = SLOT_AVAILABILITY_TAG.AVAILABLE
  return (
    <ListRow
      thumbnail={thumb}
      emoji={thumb || hideSportEmoji ? undefined : sportEmoji(facility.sports)}
      title={facility.name}
      subtitle={sub}
      onPress={onPress}
      chevron
      meta={
        <Row gap={space.xs} wrap>
          {slotAt ? <Tag label={`${relDay(slotAt)} ${timeHM(slotAt)}`} tone={avail.tone} dot /> : !external ? <Tag label="예약 가능한 시간 없음" tone="gray" /> : null}
          {weak.length ? weak.slice(0, 1).map((w) => <Tag key={w} label={w} tone="gray" />) : <Tag label={ratingLabel(facility.ratingAvg, facility.reviewCount)} tone="gray" />}
        </Row>
      }
    />
  )
}
