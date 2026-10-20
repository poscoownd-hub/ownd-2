import type { ReactNode } from "react"
import { ActivityIndicator, Image, Pressable, ScrollView, View } from "react-native"
import { ArrowRight } from "lucide-react-native"
import { FontText as Text, type KakaoPlaceResult } from "@ownd/ui"

const INK = "#000000"
const SUB = "#666666"
const TILE = "#ECEAE5"
const EXERCISE_IMAGES: { keywords: string[]; source: number }[] = [
  { keywords: ["풋살", "futsal", "미니축구"], source: require("../../../../../image/exercise image/9765ca932641b02242b78a55f8eeb515.jpg") },
  { keywords: ["축구", "soccer"], source: require("../../../../../image/exercise image/bddfe97ce367341b3a5b663bb6b7171b.jpg") },
  { keywords: ["야구", "베이스볼", "스크린야구"], source: require("../../../../../image/exercise image/10e845c088d1677ef83439ce45d9e046.jpg") },
  { keywords: ["스케이트", "빙상", "아이스링크", "롤러"], source: require("../../../../../image/exercise image/37e40045cb5d8db898316db0e2fce76e.jpg") },
  { keywords: ["당구", "포켓볼"], source: require("../../../../../image/exercise image/3bedf78fae55e395cd0e06bf2627f761.jpg") },
  { keywords: ["수영", "수영장"], source: require("../../../../../image/exercise image/419bb7ec6aec9b6bac1943b0ad0d421f.jpg") },
  { keywords: ["태권도", "검도", "유도", "합기도", "주짓수", "복싱", "권투", "무에타이", "무도"], source: require("../../../../../image/exercise image/65644c1b8c430139b9d6c409bfba0acb.jpg") },
  { keywords: ["탁구"], source: require("../../../../../image/exercise image/7a468188b71faa96159529f85536cbe7.jpg") },
  { keywords: ["농구"], source: require("../../../../../image/exercise image/97436528eb8a81edee771e162d105b7d.jpg") },
  { keywords: ["헬스", "웨이트", "피트니스", "휘트니스", "퍼스널트레이닝"], source: require("../../../../../image/exercise image/9994620c47e426ff36428431634aee92.jpg") },
  { keywords: ["러닝", "달리기", "육상", "트랙"], source: require("../../../../../image/exercise image/b433cd2954536b42c3cfd6e135779352.jpg") },
  { keywords: ["클라이밍", "볼더링", "암벽"], source: require("../../../../../image/exercise image/ba99a99e49d8cbf4a48eed4073bfab75.jpg") },
  { keywords: ["볼링"], source: require("../../../../../image/exercise image/c168e878ba537cf27c3a2215d5275dc2.jpg") },
  { keywords: ["배드민턴", "배민턴"], source: require("../../../../../image/exercise image/c4fe44611251c341bc316baed1685d28.jpg") },
  { keywords: ["테니스"], source: require("../../../../../image/exercise image/c646839e8b15561316db9c5714f6e64f.jpg") },
  { keywords: ["요가", "필라테스", "에어로빅", "줌바"], source: require("../../../../../image/exercise image/ef7064a1d07685a202709752baf3735b.jpg") },
]

function exerciseRuleFor(place: KakaoPlaceResult) {
  const text = `${place.name} ${place.category}`.toLowerCase()
  return EXERCISE_IMAGES.find(({ keywords }) => keywords.some((keyword) => text.includes(keyword)))
}

function exerciseImageFor(place: KakaoPlaceResult): number | null {
  return exerciseRuleFor(place)?.source ?? null
}

function diversePlaces(places: KakaoPlaceResult[]): KakaoPlaceResult[] {
  const seenTypes = new Set<string>()
  return places.filter((place) => {
    const categoryParts = place.category.split(" > ")
    const category = categoryParts[categoryParts.length - 1]?.trim().toLowerCase()
    const type = exerciseRuleFor(place)?.keywords[0] ?? (category || "other")
    if (seenTypes.has(type)) return false
    seenTypes.add(type)
    return true
  }).slice(0, 8)
}

export function HomeRecommendations({
  top,
  width,
  places,
  loading,
  unavailable,
  error,
  onRetry,
  onSeeAll,
  onSeeLatestPosts,
  onSelect,
  footer,
}: {
  top: number
  width: number
  places: KakaoPlaceResult[]
  loading: boolean
  unavailable: boolean
  error: boolean
  onRetry: () => void
  onSeeAll: () => void
  onSeeLatestPosts: () => void
  onSelect: (place: KakaoPlaceResult) => void
  /** 상자 아래에 이어 붙일 내용(홈 게시판 최신글) */
  footer?: ReactNode
}) {
  return (
    <View style={{ position: "absolute", alignSelf: "center", width, top, zIndex: 2 }}>
      <View style={{ width: "100%", backgroundColor: "#FFFFFF", borderRadius: 18, borderWidth: 2, borderColor: "#000000", paddingTop: 12, paddingBottom: footer ? 12 : 66 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, marginBottom: 0, transform: [{ translateY: -6 }] }}>
          <Text style={{ color: INK, fontSize: 15, fontWeight: "800" }}>근처 운동 장소 둘러보기</Text>
          <Pressable onPress={onSeeAll} accessibilityRole="button" accessibilityLabel="주변 운동 장소 모두 보기" hitSlop={8} style={{ width: 30, height: 30, borderRadius: 15, backgroundColor: "#F1F1F1", alignItems: "center", justifyContent: "center" }}>
            <ArrowRight size={16} color={INK} />
          </Pressable>
        </View>
        {unavailable ? (
          <Text style={{ marginHorizontal: 12, color: SUB, fontSize: 12 }}>추천 장소를 불러올 수 없어요.</Text>
        ) : error ? (
          <Pressable onPress={onRetry} accessibilityRole="button" accessibilityLabel="추천 장소 다시 불러오기" style={{ marginHorizontal: 12, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 14, backgroundColor: "#F7F7F7" }}>
            <Text style={{ color: INK, fontSize: 12 }}>추천 장소를 불러오지 못했어요 · 다시 시도</Text>
          </Pressable>
        ) : loading && places.length === 0 ? (
          <View style={{ height: 130, alignItems: "center", justifyContent: "center", gap: 8 }}>
            <ActivityIndicator color={INK} accessibilityLabel="주변 운동 장소 불러오는 중" />
            <Text style={{ color: SUB, fontSize: 11 }}>주변 운동 장소를 찾고 있어요</Text>
          </View>
        ) : places.length === 0 ? (
          <Text style={{ marginHorizontal: 12, color: SUB, fontSize: 12 }}>주변에서 추천할 운동 장소를 찾지 못했어요.</Text>
        ) : (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: -4 }} contentContainerStyle={{ gap: 10, paddingHorizontal: 12, paddingBottom: 3 }}>
            {diversePlaces(places).map((place) => {
              const categoryParts = place.category.split(" > ")
              const category = categoryParts[categoryParts.length - 1]?.trim() || "운동 시설"
              const distance = place.distanceKm === null ? null : `${place.distanceKm.toFixed(1)}km`
              const image = exerciseImageFor(place)
              return (
                <Pressable
                  key={place.id}
                  onPress={() => onSelect(place)}
                  accessibilityRole="button"
                  accessibilityLabel={`${place.name}, ${category}${distance ? `, ${distance}` : ""}`}
                  style={({ pressed }) => ({ width: 128, opacity: pressed ? 0.82 : 1 })}
                >
                  <View style={{ width: 128, height: 128, borderRadius: 14, padding: 12, backgroundColor: TILE, overflow: "hidden" }}>
                    {image !== null ? <Image source={image} resizeMode="cover" style={{ position: "absolute", left: 0, top: 0, width: 128, height: 128 }} /> : null}
                    {image !== null ? <View pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, width: 128, height: 128, backgroundColor: "rgba(0, 0, 0, 0.28)" }} /> : null}
                    <View style={{ flex: 1, justifyContent: "space-between" }}>
                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6 }}>
                        {distance ? <Text style={{ color: image !== null ? "#FFFFFF" : INK, fontSize: 10, fontWeight: "700" }}>{distance}</Text> : null}
                      </View>
                      <Text numberOfLines={2} style={{ color: image !== null ? "#FFFFFF" : INK, fontSize: 17, lineHeight: 20, fontWeight: "800" }}>{category}</Text>
                    </View>
                  </View>
                  <Text numberOfLines={1} style={{ color: INK, fontSize: 12, fontWeight: "700", marginTop: 7 }}>{place.name}</Text>
                  <Text numberOfLines={1} style={{ color: SUB, fontSize: 10, marginTop: 2 }}>{place.address || "주소 정보 없음"}</Text>
                </Pressable>
              )
            })}
          </ScrollView>
        )}
        <Pressable onPress={onSeeLatestPosts} accessibilityRole="button" accessibilityLabel="최신 게시글 보러가기" style={{ height: 44, marginTop: 12, marginHorizontal: 12, flexDirection: "row", alignItems: "center", gap: 8, transform: [{ translateY: -6 }] }}>
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: INK, fontSize: 15, fontWeight: "800" }}>최신 게시글 보러가기</Text>
          <View style={{ width: 30, height: 30, flexShrink: 0, borderRadius: 15, backgroundColor: "#F1F1F1", alignItems: "center", justifyContent: "center" }}>
            <ArrowRight size={16} color={INK} />
          </View>
        </Pressable>
        {footer}
      </View>
    </View>
  )
}
