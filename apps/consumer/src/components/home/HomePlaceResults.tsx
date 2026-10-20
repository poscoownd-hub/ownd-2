// 홈 검색 결과 상자: 검색창과 같은 가로 길이, 모서리가 둥근 흰 상자 안에 장소 목록.
// 기본 순서는 탐색과 같고(오운디·공공 시설 먼저, 그다음 카카오 장소), 대화형 검색 조건이 있으면 서버 재정렬 순서로 다시 줄 세운다.
// 조건 자체는 보여 주지 않는다. 순서가 바뀌면 행이 다시 차례로 나타나 재정렬을 눈으로 알 수 있게 한다.
// 행 모양은 홈 전용의 작은 글씨 행(아이콘 없음, 공용 PlaceRow·ListRow는 그대로).
// 재정렬이 적용된 결과는 실제로 보인 행만 노출 이벤트(facility_impression)로 남긴다(화면 모양 변화 없음).
import { type ReactNode, useEffect, useState } from "react"
import { ActivityIndicator, Animated, Easing, type LayoutChangeEvent, Platform, Pressable, ScrollView, View } from "react-native"
import { X } from "lucide-react-native"
import type { PlaceSummary } from "@ownd/core/contract"
import { sportLabel } from "@ownd/core/contract"
import { FontText as Text, type KakaoPlaceResult } from "@ownd/ui"
import { errorMessage } from "../../lib/api"
import { dateTimeLabel, money } from "../../lib/format"
import { CONNECTION_TAG, FRESHNESS_TAG } from "../../lib/labels"
import { trackOnce, useScrollImpressions } from "../../analytics/hooks"
import { kakaoPlaceSector, storedPlaceSector, type HomePlaceEntry } from "./homeJev"
import type { HomeSearchTracking, PlaceSearch } from "./usePlaceSearch"

const INK = "#000000"
const SUB = "#555555"
const FAINT = "#8C8C8C"
const LINE = "#E8ECF1"

export function HomePlaceResults({ place, entries, order, searching, searchFailure, onRetrySearch, reduceMotion, centerLabel, onClose, onOpenStored, onOpenKakao, tracking }: {
  place: PlaceSearch
  /** 보여 줄 순서(재정렬 반영) */
  entries: HomePlaceEntry[]
  /** 순서 서명: 바뀌면 행이 다시 차례로 나타난다 */
  order: string
  /** 대화형 검색 턴·재정렬 진행 중 */
  searching: boolean
  searchFailure: string | null
  onRetrySearch: () => void
  reduceMotion: boolean
  centerLabel: string
  onClose: () => void
  onOpenStored: (p: PlaceSummary) => void
  onOpenKakao: (p: KakaoPlaceResult) => void
  /** 재정렬이 적용된 검색 실행·후보(없으면 이벤트를 보내지 않음) */
  tracking: HomeSearchTracking | null
}) {
  const total = entries.length
  const anyLoading = searching || place.stored.loading || place.kakaoLoading
  const query = place.request?.text ?? ""
  const executionId = tracking?.executionId ?? null
  const impressions = useScrollImpressions((key, layoutTag) => {
    const c = tracking?.candidateOf(key)
    // 지금 순서로 잰 위치만 믿는다(재정렬 직전 순서의 위치로 판정하지 않음)
    if (!tracking || !c || layoutTag !== order) return null
    return { executionId: tracking.executionId, candidateId: c.candidateId, facilityId: c.facilityId, position: entries.findIndex((e) => e.key === key) + 1, props: { surface: "HOME", source: c.source } }
  })
  // 재정렬된 결과 목록이 화면에 나타난 실행: 실행당 1회
  useEffect(() => {
    if (executionId) trackOnce(executionId, "search_results_viewed", { executionId, props: { surface: "HOME", resultCount: total } })
  }, [executionId, total])
  return (
    <View style={{ flex: 1, borderRadius: 22, borderWidth: 2, borderColor: INK, backgroundColor: "#FFFFFF", overflow: "hidden" }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 14, paddingRight: 8, paddingTop: 10, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: LINE }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ color: INK, fontSize: 14, fontWeight: "800" }}>
            {anyLoading && total === 0 ? "장소 찾는 중" : `장소 ${total}곳`}
            {query ? <Text style={{ color: SUB, fontWeight: "600" }}>{`  ·  ‘${query}’`}</Text> : null}
          </Text>
          <Text numberOfLines={1} style={{ color: SUB, fontSize: 11, marginTop: 1 }}>{`${centerLabel} 기준 · 반경 ${place.request?.radiusKm.toFixed(0) ?? 5}km`}</Text>
        </View>
        {anyLoading ? <ActivityIndicator size="small" color={INK} accessibilityLabel="장소 검색 중" /> : null}
        <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="검색 결과 닫기" hitSlop={8} style={{ width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: "#F1F3F7" }}>
          <X size={16} color={INK} />
        </Pressable>
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 12 }} keyboardShouldPersistTaps="handled" onLayout={impressions.onViewportLayout} onScroll={impressions.onScroll} onContentSizeChange={impressions.onContentSizeChange} scrollEventThrottle={100}>
        {searchFailure ? <Notice text={searchFailure} action="다시 시도" onAction={onRetrySearch} /> : null}
        {place.stored.error ? <Notice text={`공공·오운디 시설을 불러오지 못했어요 · ${errorMessage(place.stored.error)}`} action="다시 시도" onAction={place.stored.reload} /> : null}
        {place.external.error ? <Notice text={`카카오 장소를 불러오지 못했어요 · ${errorMessage(place.external.error)}`} action="다시 시도" onAction={place.external.reload} /> : null}
        {!place.kakaoUsable ? <Notice text={`카카오 장소는 표시할 수 없어요${place.kakaoReason ? ` · ${place.kakaoReason}` : ""}. 공공·오운디 시설만 보여드려요.`} /> : null}
        <View key={order} onLayout={impressions.onListLayout}>
          {entries.map((e, i) => (
            <Reveal key={e.key} index={i} reduceMotion={reduceMotion} onLayout={impressions.onRowLayout(e.key, order)}>
              {e.kind === "stored" ? (
                <StoredRow place={e.place} first={i === 0} onPress={() => onOpenStored(e.place)} />
              ) : (
                <Row
                  first={i === 0}
                  title={e.place.name}
                  subtitle={[e.place.address, e.place.distanceKm !== null ? `${e.place.distanceKm.toFixed(1)}km` : null].filter(Boolean).join(" · ")}
                  meta={`${kakaoPlaceSector(e.place)} · ${e.place.category.split(" > ").at(-1) || "운동 시설"}`}
                  label={`${e.place.name} 장소 정보`}
                  onPress={() => onOpenKakao(e.place)}
                />
              )}
            </Reveal>
          ))}
        </View>
        {place.kakaoLoading && total > 0 ? <Text style={{ color: SUB, fontSize: 11, paddingVertical: 10 }}>카카오 장소를 더 불러오는 중이에요…</Text> : null}
        {!anyLoading && !searchFailure && total === 0 && !place.stored.error && !place.external.error ? (
          <View style={{ alignItems: "center", paddingVertical: 28, gap: 4 }}>
            <Text style={{ color: INK, fontSize: 13, fontWeight: "700" }}>주변에 검색된 시설이 없어요</Text>
            <Text style={{ color: SUB, fontSize: 11 }}>검색어나 지역을 바꿔보세요.</Text>
          </View>
        ) : null}
        {total > 0 ? <Text style={{ color: FAINT, fontSize: 10, lineHeight: 14, marginTop: 10 }}>공공 데이터와 카카오 장소를 함께 보여줘요. 같은 시설이 출처별로 보일 수 있고, 카카오 장소는 오운디 예약 시설이 아니에요.</Text> : null}
      </ScrollView>
    </View>
  )
}

/** 순서가 정해질 때마다 행이 위에서부터 차례로 떠오른다(앞쪽 12개까지만 지연) */
function Reveal({ index, reduceMotion, onLayout, children }: { index: number; reduceMotion: boolean; onLayout: (e: LayoutChangeEvent) => void; children: ReactNode }) {
  const [v] = useState(() => new Animated.Value(reduceMotion ? 1 : 0))
  useEffect(() => {
    if (reduceMotion) return
    Animated.timing(v, { toValue: 1, duration: 260, delay: Math.min(index, 12) * 35, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== "web" }).start()
  }, [v, index, reduceMotion])
  return <Animated.View onLayout={onLayout} style={{ opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }] }}>{children}</Animated.View>
}

/** 오운디·공공 시설 행: 탐색 PlaceRow와 같은 정보(연결 방식·가격·다음 시간·출처)를 작은 글씨로 */
function StoredRow({ place, first, onPress }: { place: PlaceSummary; first: boolean; onPress: () => void }) {
  const dist = place.distanceKm !== null ? `${place.distanceKm.toFixed(1)}km` : null
  const conn = CONNECTION_TAG[place.connectionLevel].label
  if (place.kind === "OWND_FACILITY") {
    const sub = [place.minPriceKrw !== null ? `${money({ amount: place.minPriceKrw, currency: "KRW" })}부터` : "가격 미정", place.regionLabel, dist].filter(Boolean).join(" · ")
    const next = place.nextAvailableStartsAt ? `다음 ${dateTimeLabel(place.nextAvailableStartsAt)}` : "예약 가능 시간 없음"
    const review = place.reviewCount ? `★ ${place.ratingAvg?.toFixed(1)} · 후기 ${place.reviewCount}` : "후기 없음"
    return <Row first={first} title={place.name} subtitle={sub} meta={`${storedPlaceSector(place)} · ${conn} · ${next} · ${review}`} accent label={`${place.name} 시설 보기`} onPress={onPress} />
  }
  const kindLabel = place.listingKind === "PROGRAM" ? "운동 강좌" : place.listingKind === "PARKING" ? "공유 주차장" : null
  const sub = [place.sportCodes.map(sportLabel).join("·") || null, kindLabel, place.operatorName ?? place.regionLabel, dist].filter(Boolean).join(" · ")
  return (
    <Row
      first={first}
      title={place.name}
      subtitle={sub}
      meta={`${storedPlaceSector(place)} · ${conn} · ${FRESHNESS_TAG[place.freshness].label} · ${place.sourceLabel}`}
      label={`${place.name} 시설 보기`}
      onPress={onPress}
    />
  )
}

function Row({ first, title, subtitle, meta, accent, label, onPress }: {
  first: boolean
  title: string
  subtitle: string
  meta: string
  accent?: boolean
  label: string
  onPress: () => void
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => ({ paddingVertical: 9, paddingHorizontal: 2, borderTopWidth: first ? 0 : 1, borderTopColor: LINE, backgroundColor: pressed ? "#F5F7FA" : "transparent" })}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: INK, fontSize: 13, fontWeight: "700" }}>{title}</Text>
        <Text numberOfLines={1} style={{ color: SUB, fontSize: 11, marginTop: 1 }}>{subtitle}</Text>
        <Text numberOfLines={1} style={{ color: accent ? "#222222" : FAINT, fontSize: 10, marginTop: 2 }}>{meta}</Text>
      </View>
    </Pressable>
  )
}

function Notice({ text, action, onAction }: { text: string; action?: string; onAction?: () => void }) {
  return (
    <View style={{ marginTop: 10, padding: 10, borderRadius: 12, backgroundColor: "#F1F3F7", gap: 4 }}>
      <Text style={{ color: "#333333", fontSize: 11, lineHeight: 16 }}>{text}</Text>
      {action && onAction ? (
        <Pressable onPress={onAction} accessibilityRole="button" accessibilityLabel={action} style={{ alignSelf: "flex-start" }}>
          <Text style={{ color: INK, fontSize: 11, fontWeight: "800" }}>{action}</Text>
        </Pressable>
      ) : null}
    </View>
  )
}
