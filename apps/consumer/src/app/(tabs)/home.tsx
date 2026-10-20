import { useEffect, useState } from "react"
import { AccessibilityInfo, ActivityIndicator, Animated, BackHandler, Easing, Image, Keyboard, Platform, Pressable, TextInput, View } from "react-native"
import { ArrowRight, Bell, Search } from "lucide-react-native"
import type { GeoPoint, PlaceSummary } from "@ownd/core/contract"
import { REGIONS } from "@ownd/core/contract"
import { KakaoMap, FontText as Text, fontFamily, type KakaoPlaceResult, OptionList, Sheet } from "@ownd/ui"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { router } from "expo-router"
import { locateMe } from "../../lib/location"
import { regionCenter, useActivityRegion, setActivityRegion } from "../../lib/region"
import { useNotifications } from "../../lib/notifications"
import { HomePlaceResults } from "../../components/home/HomePlaceResults"
import { HomeRecommendations } from "../../components/home/HomeRecommendations"
import { HomeCommunityPosts } from "../../components/home/HomeCommunityPosts"
import { SEARCH_BLOCKS_HEIGHT, SearchBlocks } from "../../components/home/SearchBlocks"
import { usePlaceRanking, usePlaceSearch } from "../../components/home/usePlaceSearch"
import { homePlaceDetailMode } from "../../components/home/homeJev"
import { KakaoPlaceSheet } from "../../components/KakaoPlaceSheet"
import { PublicPlaceSheet } from "../../components/home/PublicPlaceSheet"
import { openFacility } from "../../components/nav"

const HOME_SEARCH_MAX_WIDTH = 608

export default function Home() {
  const region = useActivityRegion()
  const [myPoint, setMyPoint] = useState<GeoPoint | null>(null)
  // 검색창 기능 = 탐색의 장소 검색(공공·오운디 시설 + 카카오 장소). 엔터 → 검색창이 위로 올라가고 아래에 검색 블록·결과 상자
  // 엔터마다 입력은 검색창에서 비워지고 블록 하나가 된다. 블록이 쌓일수록 Jev가 전체 입력으로 다시 정렬하고, 블록의 X로 그 입력을 뺀다
  const place = usePlaceSearch(myPoint ?? regionCenter(region))
  const ranked = usePlaceRanking(place)
  const busy = place.stored.loading || place.kakaoLoading || ranked.ranking
  const [kakaoSelected, setKakaoSelected] = useState<KakaoPlaceResult | null>(null)
  const [publicSelected, setPublicSelected] = useState<string | null>(null)
  const [dock] = useState(() => new Animated.Value(0))
  const [searchActive, setSearchActive] = useState(false)
  const [barBox, setBarBox] = useState({ y: 0, height: 64 })
  const { unreadCount } = useNotifications()
  const insets = useSafeAreaInsets()
  const [regionOpen, setRegionOpen] = useState(false)
  const [locating, setLocating] = useState(false)
  const [locationError, setLocationError] = useState<string | null>(null)
  const [locationMapError, setLocationMapError] = useState<string | null>(null)
  const [query, setQuery] = useState("")
  const [viewport, setViewport] = useState({ width: 0, height: 0 })
  const [reduceMotion, setReduceMotion] = useState(false)
  useEffect(() => {
    let active = true
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => { if (active) setReduceMotion(enabled) })
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduceMotion)
    return () => { active = false; subscription.remove() }
  }, [])
  const moveDock = (to: 0 | 1, done?: () => void) => {
    if (reduceMotion) {
      dock.setValue(to)
      done?.()
      return
    }
    Animated.timing(dock, { toValue: to, duration: to ? 420 : 300, easing: to ? Easing.out(Easing.cubic) : Easing.in(Easing.cubic), useNativeDriver: Platform.OS !== "web" }).start(() => done?.())
  }
  const submit = (searchText = query) => {
    const text = searchText.trim()
    if (!text || busy) return
    Keyboard.dismiss()
    setKakaoSelected(null)
    place.search(text, myPoint ?? regionCenter(region))
    setQuery("")
    moveDock(1)
  }
  const showAllRecommendations = () => {
    void submit("체육관")
  }
  // 검색 블록 X: 남은 블록으로 다시 정렬. 마지막 블록이면 결과 상자를 닫는다(처음 화면으로)
  const removeBlock = (turnKey: string) => {
    if (busy) return
    if ((place.request?.blocks.length ?? 0) <= 1) closeResults()
    else place.withdraw(turnKey)
  }
  const closeResults = () => {
    setKakaoSelected(null)
    moveDock(0, () => {
      setSearchActive(false)
      place.clear()
    })
  }
  // 결과 상자를 닫아도 대화(쌓인 조건)는 유지한다
  // Android 뒤로 가기: 검색 중(검색창이 올라가 있거나 결과 상자가 열림)이면 앱을 나가지 않고 처음 홈 화면으로 돌아간다.
  // 키보드가 떠 있으면 첫 번째 뒤로 가기는 시스템이 키보드만 닫으므로, 두 번째 뒤로 가기가 여기로 온다.
  const resultsOpen = !!place.request
  const searchMode = searchActive || resultsOpen
  const homeContentOpacity = dock.interpolate({ inputRange: [0, 1], outputRange: [1, 0] })
  useEffect(() => {
    if (!searchMode || Platform.OS !== "android") return
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      Keyboard.dismiss()
      setQuery("")
      closeResults()
      return true
    })
    return () => sub.remove()
  })
  const openStored = (p: PlaceSummary) => {
    if (homePlaceDetailMode(p.kind) === "facility") openFacility(p.id, { channel: "SEARCH", ...ranked.sourceOf(`stored:${p.id}`) })
    else setPublicSelected(p.id)
  }
  const chooseLocation = async (code: string) => {
    if (locating) return
    setLocationError(null)
    if (code !== "MY_LOCATION") {
      setMyPoint(null)
      setActivityRegion(code)
      setRegionOpen(false)
      place.recenter(regionCenter(code))
      return
    }
    setLocating(true)
    try {
      const result = await locateMe()
      if (!result.ok) { setLocationError(result.reason); return }
      setMyPoint(result.point)
      place.recenter(result.point)
      setLocationMapError(null)
    } finally {
      setLocating(false)
    }
  }
  const locationMapCenter = myPoint ?? regionCenter(region)
  // 결과가 열리면 검색창을 위쪽 버튼(장소·알림) 바로 아래까지 올리고, 그 아래에 검색 블록 줄 → 결과 상자(화면 아래쪽까지)를 붙인다.
  const HOME_SEARCH_RAISE = 40
  const RESULTS_GAP = 12
  const BLOCKS_GAP = 8
  // 검색 결과가 열리면 검색창·결과 상자를 화면 가로에 꽉 차게(양옆 여백 FULL_EDGE) 넓힌다
  const FULL_EDGE = 8
  const SCHOOL_LINK_HEIGHT = 36
  const SCHOOL_LINK_SLOT_HEIGHT = 44
  const headerBottom = Math.max(insets.top, 16) + 36 + 18
  const dockedTop = headerBottom
  const schoolBookingTop = dockedTop + barBox.height + BLOCKS_GAP
  const blocksTop = schoolBookingTop + SCHOOL_LINK_SLOT_HEIGHT
  const resultsTop = blocksTop + SEARCH_BLOCKS_HEIGHT + RESULTS_GAP
  const resultsFullHeight = Math.max(0, viewport.height - 16 - resultsTop)
  const dockShift = dockedTop - barBox.y
  const barTranslate = dock.interpolate({ inputRange: [0, 1], outputRange: [-162, dockShift] })
  const searchWidth = viewport.width > 16 ? Math.min(viewport.width - 16, HOME_SEARCH_MAX_WIDTH) : undefined
  const recommendationsTop = barBox.y + barBox.height - HOME_SEARCH_RAISE + 16 - 125

  return (
    <View onLayout={(event) => setViewport({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })} style={{ flex: 1, overflow: "hidden", backgroundColor: "#FFFFFF", justifyContent: "center", paddingHorizontal: 24 }}>
      {place.engine}
      <View style={{ position: "absolute", top: Math.max(insets.top, 16), left: 20, right: 20, flexDirection: "row", alignItems: "center", justifyContent: "space-between", zIndex: 1 }}>
        <Pressable
          onPress={() => {
            setLocationError(null)
            setLocationMapError(null)
            setRegionOpen(true)
          }}
          accessibilityRole="button"
          accessibilityLabel={`장소 선택 · ${myPoint ? "내 위치" : REGIONS[region]?.label ?? "인천 연수구"}`}
          style={{ minHeight: 36, flexDirection: "row", alignItems: "center", paddingHorizontal: 11, borderRadius: 18, backgroundColor: "#000000", borderWidth: 1, borderColor: "rgba(255,255,255,0.65)" }}
        >
          <Text style={{ color: "#FFFFFF", fontSize: 12, fontWeight: "700" }}>{myPoint ? "내 위치" : REGIONS[region]?.label ?? "인천 연수구"}</Text>
        </Pressable>
        <Pressable
          onPress={() => router.push("/notifications")}
          accessibilityRole="button"
          accessibilityLabel={unreadCount ? `알림 ${unreadCount}개` : "알림"}
          style={{ width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: "#000000", borderWidth: 1, borderColor: "rgba(255,255,255,0.65)" }}
        >
          <Bell size={16} color="#FFFFFF" />
          {unreadCount > 0 ? <View style={{ position: "absolute", right: 4, top: 4, width: 7, height: 7, borderRadius: 3.5, backgroundColor: "#FFFFFF" }} /> : null}
        </Pressable>
      </View>
      <Animated.View pointerEvents="none" style={{ width: Math.max(viewport.width - 16, 0), height: Math.max(viewport.width - 16, 0) * 941 / 1672, alignSelf: "center", marginBottom: 16, transform: [{ translateX: -4 }, { translateY: -144 }], opacity: homeContentOpacity }}>
        <Image
          source={require("../../../../../image/background/a7fb82bc-8ed8-4db1-ac73-61c57fc76bf7.jpg")}
          resizeMode="contain"
          style={{ width: "100%", height: "100%" }}
        />
      </Animated.View>
      <Animated.View onLayout={(event) => setBarBox({ y: event.nativeEvent.layout.y, height: event.nativeEvent.layout.height })} style={{ transform: [{ translateY: barTranslate }], zIndex: 2, ...(resultsOpen ? { alignSelf: "stretch" as const, marginHorizontal: -(24 - FULL_EDGE) } : { width: searchWidth ?? "100%", maxWidth: HOME_SEARCH_MAX_WIDTH, alignSelf: "center" as const }), minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 14, paddingRight: 4, borderRadius: 24, borderWidth: 2, borderColor: "#000000", backgroundColor: "#FFFFFF" }}>
        <Search size={18} color="#000000" />
        <TextInput
          value={query}
          onChangeText={setQuery}
          onSubmitEditing={() => void submit()}
          // 검색창을 누르면 바로 위로 올린다. 아무것도 입력하지 않고 벗어나면(결과가 없을 때) 제자리로
          onFocus={() => { setSearchActive(true); if (!resultsOpen) moveDock(1) }}
          onBlur={() => { if (!resultsOpen && !query.trim()) moveDock(0, () => setSearchActive(false)) }}
          returnKeyType="search"
          accessibilityLabel="운동 장소 검색"
          placeholder="Keep Challenging"
          placeholderTextColor="#777777"
          style={[{ fontFamily, flex: 1, minWidth: 0, paddingVertical: 8, fontSize: 13, color: "#111111" }, Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null]}
        />
        <Pressable
          onPress={() => void submit()}
          disabled={!query.trim()}
          accessibilityRole="button"
          accessibilityLabel="검색"
          accessibilityState={{ disabled: !query.trim(), busy }}
          style={{ width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center", backgroundColor: "#000000" }}
        >
          {busy ? <ActivityIndicator color="#FFFFFF" /> : <ArrowRight size={17} color="#FFFFFF" />}
        </Pressable>
      </Animated.View>
      {resultsOpen ? (
        <Pressable
          onPress={() => router.push("/school-booking")}
          accessibilityRole="button"
          accessibilityLabel="학교 예약하기"
          style={({ pressed }) => ({
            position: "absolute",
            left: FULL_EDGE,
            right: FULL_EDGE,
            top: schoolBookingTop + (SCHOOL_LINK_SLOT_HEIGHT - SCHOOL_LINK_HEIGHT) / 2,
            height: SCHOOL_LINK_HEIGHT,
            borderRadius: 18,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            borderWidth: 2,
            borderColor: "#000000",
            backgroundColor: "#FFFFFF",
            opacity: pressed ? 0.82 : 1,
            zIndex: 3,
          })}
        >
          <Text style={{ color: "#000000", fontSize: 13, fontWeight: "700" }}>학교 예약하기</Text>
          <ArrowRight size={16} color="#000000" />
        </Pressable>
      ) : null}
      {!resultsOpen && barBox.y > 0 && searchWidth !== undefined ? (
        <Animated.View pointerEvents={searchMode ? "none" : "box-none"} style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, zIndex: 2, opacity: homeContentOpacity }}>
          <HomeRecommendations
            top={recommendationsTop}
            width={searchWidth}
            places={place.recommendationItems}
            loading={place.recommendationLoading}
            unavailable={!place.kakaoUsable}
            error={place.recommendationError}
            onRetry={place.retryRecommendations}
            onSeeAll={showAllRecommendations}
            onSeeLatestPosts={() => router.push({ pathname: "/community", params: { view: "board" } })}
            onSelect={setKakaoSelected}
            footer={<HomeCommunityPosts compact />}
          />
        </Animated.View>
      ) : null}
      {resultsOpen && place.request ? (
        <Animated.View style={{ position: "absolute", left: FULL_EDGE, right: FULL_EDGE, top: blocksTop, height: SEARCH_BLOCKS_HEIGHT, zIndex: 2, opacity: dock }}>
          <SearchBlocks blocks={place.request.blocks} locked={busy} onRemove={removeBlock} />
        </Animated.View>
      ) : null}
      {resultsOpen ? (
        <Animated.View
          style={{
            position: "absolute",
            left: FULL_EDGE,
            right: FULL_EDGE,
            top: resultsTop,
            height: resultsFullHeight,
            zIndex: 2,
            alignItems: "center",
            opacity: dock,
            transform: [{ translateY: dock.interpolate({ inputRange: [0, 1], outputRange: [28, 0] }) }],
          }}
        >
          <View style={{ flex: 1, width: "100%" }}>
            <HomePlaceResults
              place={place}
              entries={ranked.entries}
              order={ranked.order}
              searching={ranked.ranking}
              searchFailure={ranked.error ? "검색 결과를 다시 정렬하지 못했어요. 다시 시도해 주세요." : null}
              onRetrySearch={ranked.retry}
              reduceMotion={reduceMotion}
              centerLabel={myPoint ? "내 위치" : REGIONS[region]?.label ?? "인천 연수구"}
              onClose={closeResults}
              onOpenStored={openStored}
              onOpenKakao={setKakaoSelected}
              tracking={ranked.tracking}
            />
          </View>
        </Animated.View>
      ) : null}
      <KakaoPlaceSheet place={kakaoSelected} onClose={() => setKakaoSelected(null)} mapConfig={place.mapConfig} />
      <PublicPlaceSheet listingId={publicSelected} onClose={() => setPublicSelected(null)} mapConfig={place.mapConfig} />
      <Sheet visible={regionOpen} onClose={() => setRegionOpen(false)} title="장소 선택">
        {locationMapError ? (
          <Text style={{ minHeight: 220, textAlign: "center", textAlignVertical: "center", color: "#333333" }}>{locationMapError}</Text>
        ) : !place.kakaoUsable ? (
          <Text style={{ minHeight: 220, textAlign: "center", textAlignVertical: "center", color: "#333333" }}>{place.kakaoReason ?? "지도를 열 수 없어요."}</Text>
        ) : place.mapConfig ? (
          <View style={{ overflow: "hidden", borderRadius: 16, marginBottom: 8 }}>
            <KakaoMap
              key={`${locationMapCenter.lat}:${locationMapCenter.lng}`}
              apiKey={place.mapConfig.apiKey}
              origin={place.mapConfig.origin}
              center={locationMapCenter}
              me={myPoint}
              autoFit={false}
              level={6}
              height={220}
              onReady={() => setLocationMapError(null)}
              onError={setLocationMapError}
            />
          </View>
        ) : (
          <View style={{ height: 220, alignItems: "center", justifyContent: "center" }}>
            <ActivityIndicator accessibilityLabel="지도 연결 중" />
          </View>
        )}
        {myPoint && !locationMapError ? <Text style={{ color: "#555555", fontSize: 12, marginBottom: 8 }}>파란 점이 현재 위치예요.</Text> : null}
        {locating ? <ActivityIndicator accessibilityLabel="내 위치 확인 중" style={{ marginBottom: 12 }} /> : null}
        {locationError ? <Text style={{ color: "#333333", marginBottom: 12 }}>{locationError}</Text> : null}
        <OptionList
          options={[{ value: "MY_LOCATION", label: "내 위치", description: "선택하면 지도와 검색 중심을 현재 위치로 옮겨요" }, ...Object.entries(REGIONS).map(([code, item]) => ({ value: code, label: item.label }))]}
          value={myPoint ? "MY_LOCATION" : region}
          onChange={(code) => void chooseLocation(code)}
        />
      </Sheet>
    </View>
  )
}
