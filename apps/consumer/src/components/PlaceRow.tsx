// 통합 검색 결과 1행: 오운디 자체 시설(예약 가능) 또는 외부 자원(예약 경로 안내).
// 외부 자원에는 평점·후기를 붙이지 않는다(오운디 방문 인증이 없음). 출처·데이터 성격·신선도를 같이 보여 준다.
import { View } from "react-native"
import type { PlaceSummary } from "@ownd/core/contract"
import { sportLabel } from "@ownd/core/contract"
import { ListRow, Row, Tag, Txt, space } from "@ownd/ui"
import { media } from "../lib/api"
import { money, dateTimeLabel } from "../lib/format"
import { CONNECTION_TAG, FRESHNESS_TAG, sportEmoji } from "../lib/labels"

export function PlaceRow({ place, onPress }: { place: PlaceSummary; onPress: () => void }) {
  const conn = CONNECTION_TAG[place.connectionLevel]
  const dist = place.distanceKm !== null ? `${place.distanceKm.toFixed(1)}km` : null
  if (place.kind === "OWND_FACILITY") {
    const sub = [place.minPriceKrw !== null ? `${money({ amount: place.minPriceKrw, currency: "KRW" })}부터` : "가격 미정", place.regionLabel, dist].filter(Boolean).join(" · ")
    return (
      <ListRow
        thumbnail={media(place.imageUrl)}
        emoji={place.imageUrl ? undefined : sportEmoji(place.sportCodes)}
        title={place.name}
        subtitle={sub}
        meta={
          <Row wrap gap={space.xs}>
            <Tag label={conn.label} tone={conn.tone} dot />
            {place.nextAvailableStartsAt ? <Tag label={`다음 ${dateTimeLabel(place.nextAvailableStartsAt)}`} tone="green" /> : <Tag label="예약 가능 시간 없음" tone="gray" />}
            <Tag label={place.reviewCount ? `★ ${place.ratingAvg?.toFixed(1)} · 후기 ${place.reviewCount}` : "후기 없음"} tone="default" />
          </Row>
        }
        chevron
        onPress={onPress}
      />
    )
  }
  const fresh = FRESHNESS_TAG[place.freshness]
  const kindLabel = place.listingKind === "PROGRAM" ? "운동 강좌" : place.listingKind === "PARKING" ? "공유 주차장" : null
  const sub = [place.sportCodes.map(sportLabel).join("·") || null, kindLabel, place.operatorName ?? place.regionLabel, dist].filter(Boolean).join(" · ")
  return (
    <ListRow
      emoji={place.listingKind === "PARKING" ? "🅿️" : sportEmoji(place.sportCodes)}
      title={place.name}
      subtitle={sub}
      meta={
        <View style={{ gap: space.xxs }}>
          <Row wrap gap={space.xs}>
            <Tag label={conn.label} tone={conn.tone} dot />
            <Tag label={fresh.label} tone={fresh.tone} />
          </Row>
          <Txt variant="caption" tone="tertiary" numberOfLines={1}>
            {place.sourceLabel}
          </Txt>
        </View>
      }
      chevron
      onPress={onPress}
    />
  )
}
